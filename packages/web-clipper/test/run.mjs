// 测试入口：用 esbuild 把 src 打包成 Node 模块，再用 jsdom 跑
//   node test/run.mjs            单元测试 + fixtures（如果有）
// fixtures 由 test/fetch-fixtures.mjs 下载到 test/fixtures/，输出写到 test/output/ 供人工检查
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'test', 'output');
fs.mkdirSync(outDir, { recursive: true });

// ---------- 打包被测代码 ----------
const bundle = path.join(outDir, 'lib.bundle.mjs');
await esbuild.build({
  stdin: {
    contents: `
      export { extractClip } from './src/content/extract';
      export { saveClip } from './src/lib/clip';
      export { VaultClient } from './src/lib/vault';
      export { sanitizeFilename, encodeVaultPath } from './src/lib/filename';
      export { replaceImagePlaceholders, guessExtension, downloadImages } from './src/lib/images';
      export { buildNote } from './src/lib/note';
      export { DEFAULT_SETTINGS } from './src/lib/types';
      export { md5, signWbi, parseBilibiliUrl, mergeBilibiliSubtitles, fetchBilibiliClip } from './src/lib/bilibili';
      export {
        DEFAULT_BOOKMARK_CATEGORIES,
        normalizeBookmarkUrl,
        parseBookmarksMarkdown,
        serializeBookmarksMarkdown,
        upsertBookmarkMarkdown,
        collectCategories,
        saveBookmarkToVault,
      } from './src/lib/bookmarks';
    `,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: bundle,
  logLevel: 'error',
});
const lib = await import(pathToFileURL(bundle).href + `?t=${Date.now()}`);

function dom(html, url) {
  return new JSDOM(html, { url }).window.document;
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✔ ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ✘ ${name}\n    ${e.message.split('\n').join('\n    ')}`);
  }
}

// ---------- 单元测试 ----------
console.log('单元测试');

await test('文件名去掉非法字符并截断', () => {
  assert.equal(lib.sanitizeFilename('a/b:c*?"<>|#^[x]  标题. '), 'a b c x 标题');
  assert.equal(lib.sanitizeFilename('长'.repeat(80)).length, 60);
});

await test('Vault 路径编码保留斜杠，文件夹保留结尾斜杠', () => {
  assert.equal(lib.encodeVaultPath('Inbox/a b#.md'), 'Inbox/a%20b%23.md');
  assert.equal(lib.encodeVaultPath('Inbox/'), 'Inbox/');
});

await test('图片扩展名：content-type、微信 wx_fmt、路径', () => {
  assert.equal(lib.guessExtension('https://x.com/a', 'image/png'), 'png');
  assert.equal(lib.guessExtension('https://mmbiz.qpic.cn/a/640?wx_fmt=jpeg', null), 'jpg');
  assert.equal(lib.guessExtension('https://x.com/a.webp?x=1', 'application/octet-stream'), 'webp');
});

const wechatHtml = `<!doctype html><html><head><title>t</title>
<meta property="og:title" content="微信文章标题"></head><body>
<h1 id="activity-name"> 微信文章标题 </h1>
<a id="js_name">某公众号</a>
<div id="js_content" style="visibility:hidden">
  <p>第一段正文，介绍背景，价格是 $100 和 $200。</p>
  <p><img data-src="https://mmbiz.qpic.cn/abc/640?wx_fmt=png" src="data:image/gif;base64,R0lGOD" alt="图一"></p>
  <section class="code-snippet__fix"><ul class="code-snippet__line-index"><li></li><li></li></ul>
  <pre class="code-snippet__js" data-lang="javascript"><code><span>const a = 1;</span></code><code><span>console.log(a);</span></code></pre></section>
  <p><a href="https://example.com/big.png"><img data-src="https://mmbiz.qpic.cn/def/640?wx_fmt=jpeg"></a></p>
  <p><img src="https://track.example.com/p.gif" width="1" height="1"></p>
  <p><a href="javascript:void(0)">点我</a> <a href="/relative">相对链接</a></p>
  <div id="js_pc_qr_code">扫码关注</div>
</div>
<div class="rich_media_tool">阅读 1000</div>
</body></html>`;

await test('微信：标题、作者、正文、懒加载图片、逐行代码、$ 转义', () => {
  const clip = lib.extractClip(dom(wechatHtml, 'https://mp.weixin.qq.com/s/abc'), 'https://mp.weixin.qq.com/s/abc');
  assert.equal(clip.method, 'wechat');
  assert.equal(clip.title, '微信文章标题');
  assert.equal(clip.author, '某公众号');
  assert.match(clip.markdown, /```javascript\nconst a = 1;\nconsole\.log\(a\);\n```/);
  assert.match(clip.markdown, /\\\$100 和 \\\$200/);
  assert.equal(clip.images.length, 2, JSON.stringify(clip.images));
  assert.equal(clip.images[0].url, 'https://mmbiz.qpic.cn/abc/640?wx_fmt=png');
  assert.match(clip.markdown, /^!\[\]\(weave-img:\/\/1\)$/m, '链接里的单张图片只保留图片');
  assert.doesNotMatch(clip.markdown, /扫码关注|阅读 1000|track\.example/);
  assert.doesNotMatch(clip.markdown, /javascript:/);
  assert.match(clip.markdown, /\[相对链接\]\(https:\/\/mp\.weixin\.qq\.com\/relative\)/);
});

await test('数学公式：KaTeX、MathJax、知乎 data-tex', () => {
  const html = `<html><body><article>
    <p>${'正文内容，'.repeat(40)}</p>
    <p>行内 <span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">E=mc^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">E=mc2</span></span> 结束</p>
    <p><script type="math/tex; mode=display">\\int_0^1 x\\,dx</script></p>
    <p>知乎 <span class="ztext-math" data-tex="a^2+b^2">a^2+b^2</span></p>
  </article></body></html>`;
  const clip = lib.extractClip(dom(html, 'https://example.com/post'), 'https://example.com/post');
  assert.match(clip.markdown, /\$E=mc\^2\$/);
  assert.match(clip.markdown, /\$\$\n\\int_0\^1 x\\,dx\n\$\$/);
  assert.match(clip.markdown, /\$a\^2\+b\^2\$/);
});

await test('通用页面走 Readability，去掉导航和推荐', () => {
  const para = '这是一段很长的正文，用来让 Readability 识别出文章主体。'.repeat(6);
  const html = `<html><head><title>文章标题 - 某博客</title><meta name="author" content="张三"></head><body>
    <nav><a href="/">首页</a><a href="/about">关于</a></nav>
    <article><h1>文章标题</h1><p>${para}</p><p>${para}</p>
      <pre><code class="language-python">print("hi")\n</code></pre><p>${para}</p></article>
    <aside class="related"><h3>相关推荐</h3><ul><li><a href="/x">别的文章</a></li></ul></aside>
    <footer>© 2026 版权所有</footer></body></html>`;
  const clip = lib.extractClip(dom(html, 'https://blog.example.com/p/1'), 'https://blog.example.com/p/1');
  assert.equal(clip.method, 'readability');
  assert.equal(clip.author, '张三');
  assert.match(clip.markdown, /```python\nprint\("hi"\)\n```/);
  assert.doesNotMatch(clip.markdown, /首页|相关推荐|版权所有/);
});

await test('标题去掉消息计数前缀', () => {
  const html = `<html><head><title>(46 封私信 / 52 条消息) 某个问题的标题 - 知乎</title></head><body><article><p>${'正文内容足够长。'.repeat(40)}</p></article></body></html>`;
  const clip = lib.extractClip(dom(html, 'https://www.zhihu.com/question/1'), 'https://www.zhihu.com/question/1');
  assert.equal(clip.title, '某个问题的标题');
});

await test('知乎信息流：取正在看的那一篇，用它自己的标题、作者、链接', () => {
  const item = (n, focus) => `
    <div class="Card TopstoryItem"><div class="ContentItem AnswerItem" ${focus ? 'data-weave-focus="1"' : ''}
      data-zop='{"authorName":"作者${n}","itemId":${n},"title":"问题${n}的标题","type":"answer"}'>
      <h2 class="ContentItem-title"><a href="//www.zhihu.com/question/10${n}/answer/20${n}">问题${n}的标题</a></h2>
      <meta itemprop="url" content="https://www.zhihu.com/question/10${n}/answer/20${n}">
      <div class="RichContent"><div class="RichContent-inner"><span class="RichText ztext">${`第${n}篇回答的正文。`.repeat(30)}</span></div>
      <div class="ContentItem-actions">赞同 100 · 评论</div></div>
    </div></div>`;
  const html = `<html><head><title>(3 封私信) 首页 - 知乎</title></head><body><main>${item(1, false)}${item(2, true)}</main></body></html>`;
  const clip = lib.extractClip(dom(html, 'https://www.zhihu.com/'), 'https://www.zhihu.com/');
  assert.equal(clip.method, 'zhihu');
  assert.equal(clip.title, '问题2的标题');
  assert.equal(clip.author, '作者2');
  assert.equal(clip.url, 'https://www.zhihu.com/question/102/answer/202');
  assert.match(clip.markdown, /第2篇回答/);
  assert.doesNotMatch(clip.markdown, /第1篇回答|赞同 100/);
});

await test('选中内容模式', () => {
  const clip = lib.extractClip(dom('<html><head><title>页面</title></head><body><p>全文</p></body></html>', 'https://e.com/'), 'https://e.com/', {
    selectionOnly: true,
    selectionHtml: '<p onclick="alert(1)">只要<strong>这一段</strong></p><img src="/a.png" onerror="evil()">',
  });
  assert.equal(clip.method, 'selection');
  assert.equal(clip.selectionOnly, true);
  assert.match(clip.markdown, /只要\*\*这一段\*\*/);
  assert.equal(clip.images[0].url, 'https://e.com/a.png');
  assert.doesNotMatch(clip.html, /\bon(?:click|error)\s*=/i, '预览 HTML 不应残留内联事件属性');
});

await test('占位符替换：成功的用本地嵌入，失败的还原链接', () => {
  const md = '![a](weave-img://0)\n![b](weave-img://1)';
  const images = [
    { index: 0, url: 'https://x.com/0.png', alt: 'a' },
    { index: 1, url: 'https://x.com/1 (2).png', alt: 'b' },
  ];
  const out = lib.replaceImagePlaceholders(md, images, new Map([[0, 'Attachments/标题/01.png']]));
  assert.equal(out, '![[Attachments/标题/01.png]]\n![b](https://x.com/1%20%282%29.png)');
});

await test('saveClip：查重名、写图片、原档、笔记（模拟 Local REST API）', async () => {
  const files = new Map([['Assets/Inbox/微信文章标题.md', 'old']]);
  const calls = [];
  const apiFetch = async (url, init = {}) => {
    const u = new URL(url);
    const p = decodeURIComponent(u.pathname.replace(/^\/vault\//, ''));
    calls.push(`${init.method} ${p}`);
    assert.equal(init.headers.Authorization, 'Bearer KEY');
    if (init.method === 'GET') return new Response(files.has(p) ? 'x' : 'nf', { status: files.has(p) ? 200 : 404 });
    if (init.method === 'PUT') {
      files.set(p, init.body);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 405 });
  };
  const imgFetch = async (url) =>
    url.includes('abc')
      ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })
      : new Response('nope', { status: 403 });

  const clip = lib.extractClip(dom(wechatHtml, 'https://mp.weixin.qq.com/s/abc'), 'https://mp.weixin.qq.com/s/abc');
  const client = new lib.VaultClient('https://127.0.0.1:27124/', 'KEY', apiFetch);
  const res = await lib.saveClip(clip, { thought: '值得一读' }, lib.DEFAULT_SETTINGS, {
    client,
    download: { fetchImpl: imgFetch },
    now: new Date(2026, 10, 30, 9, 5, 12),
  });

  assert.equal(res.ok, true);
  assert.equal(res.path, 'Assets/Inbox/微信文章标题 (2).md');
  assert.equal(res.imagesSaved, 1);
  assert.equal(res.imagesFailed, 1);
  assert.ok(files.has('Assets/Attachments/2026-11/20261130-090512-01.png'));
  assert.ok(files.has('Assets/Clips/微信文章标题 (2).html'));
  const note = files.get('Assets/Inbox/微信文章标题 (2).md');
  assert.match(note, /^---\ntype: source\norigin: clip\nstatus: inbox\ncreated: 2026-11-30\n/);
  assert.match(note, /source: "https:\/\/mp\.weixin\.qq\.com\/s\/abc"/);
  assert.match(note, /author: "某公众号"/);
  assert.match(note, /original: "\[\[Assets\/Clips\/微信文章标题 \(2\)\.html\]\]"/);
  assert.match(note, /## 我的笔记\n值得一读\n/);
  assert.match(note, /!\[\[Assets\/Attachments\/2026-11\/20261130-090512-01\.png\]\]/);
  assert.match(note, /!\[\]\(https:\/\/mmbiz\.qpic\.cn\/def\/640\?wx_fmt=jpeg\)/);
  // 笔记最后写
  assert.equal(calls.at(-1), 'PUT Assets/Inbox/微信文章标题 (2).md');
  fs.writeFileSync(path.join(outDir, 'unit-wechat-note.md'), note);
});

await test('图片下载：无 Referer 返回 403 时自动带源站 Referer 重试', async () => {
  let calls = 0;
  const mockFetch = async (_url, init = {}) => {
    calls++;
    const ref = init.headers?.Referer;
    if (!ref) return new Response('forbidden', { status: 403, headers: { 'content-type': 'text/html' } });
    assert.equal(ref, 'https://sspai.com/');
    return new Response(new Uint8Array([9, 8, 7]), { headers: { 'content-type': 'image/jpeg' } });
  };
  const res = await lib.downloadImages([{ index: 0, url: 'https://cdnfile.sspai.com/a.jpg', alt: '' }], {
    referer: 'https://sspai.com/',
    fetchImpl: mockFetch,
  });
  assert.equal(calls, 2);
  assert.equal(res[0].ext, 'jpg');
  assert.equal(res[0].data.byteLength, 3);
});

await test('B 站字幕：MD5 / WBI 签名 / URL 解析 / 字幕合并与 video 归档', async () => {
  // RFC 1321 标准向量
  assert.equal(lib.md5(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(lib.md5('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(lib.md5('message digest'), 'f96b697d7cb7938d525a2f31aaf161d0');

  assert.deepEqual(lib.parseBilibiliUrl('https://www.bilibili.com/video/BV1464y1U735/?p=2&vd_source=abc'), {
    bvid: 'BV1464y1U735',
    page: 2,
  });
  assert.equal(lib.parseBilibiliUrl('https://example.com/video/BV1464y1U735/'), null);

  const signed = lib.signWbi({ bvid: 'BV1464y1U735', cid: 12345 }, '7cd084941338484aae1ad9425b84077c', '4932caff0ff746eab6f01bf08b70ac45', 1700000000);
  assert.match(signed, /^bvid=BV1464y1U735&cid=12345&wts=1700000000&w_rid=[0-9a-f]{32}$/);

  const mockBiliFetch = async (url) => {
    if (url.includes('/x/web-interface/view')) {
      return new Response(JSON.stringify({ code: 0, data: { title: '曝光三要素教程', desc: '摄影入门', duration: 567, cid: 999, owner: { name: '摄影师泰罗' }, pages: [{ page: 1, cid: 999, part: 'P1', duration: 567 }] } }));
    }
    if (url.includes('/x/web-interface/nav')) {
      return new Response(JSON.stringify({ data: { isLogin: true, wbi_img: { img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png', sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png' } } }));
    }
    if (url.includes('/x/player/wbi/v2')) {
      assert.match(url, /w_rid=[0-9a-f]{32}/);
      return new Response(JSON.stringify({ code: 0, data: { subtitle: { subtitles: [{ lan: 'ai-zh', subtitle_url: '//aisubtitle.hdslb.com/sub.json' }] } } }));
    }
    if (url.includes('aisubtitle.hdslb.com/sub.json')) {
      return new Response(JSON.stringify({ body: [{ from: 0, to: 4, content: '大家好，这期讲曝光三要素' }, { from: 35, to: 40, content: '先看光圈对景深的影响' }] }));
    }
    return new Response('not found', { status: 404 });
  };

  const clip = await lib.fetchBilibiliClip('https://www.bilibili.com/video/BV1464y1U735/?vd_source=xyz', mockBiliFetch);
  assert.equal(clip.method, 'bilibili');
  assert.equal(clip.origin, 'video');
  assert.equal(clip.author, '摄影师泰罗');
  assert.match(clip.markdown, /\[00:00\]\(https:\/\/www\.bilibili\.com\/video\/BV1464y1U735\/\?t=0\)/);
  assert.match(clip.markdown, /\[00:35\]\(https:\/\/www\.bilibili\.com\/video\/BV1464y1U735\/\?t=35\)/);

  // 验证 saveClip 写入 origin: video 和 -transcript.md 原档
  const files = new Map();
  const apiFetch = async (url, init = {}) => {
    const p = decodeURIComponent(new URL(url).pathname.replace(/^\/vault\//, ''));
    if (init.method === 'GET') return new Response('nf', { status: files.has(p) ? 200 : 404 });
    if (init.method === 'PUT') { files.set(p, init.body); return new Response(null, { status: 204 }); }
    return new Response(null, { status: 405 });
  };
  const client = new lib.VaultClient('http://127.0.0.1:27123', 'K', apiFetch);
  const saved = await lib.saveClip(clip, {}, lib.DEFAULT_SETTINGS, { client, now: new Date(2026, 11, 3, 14, 0, 0) });
  assert.equal(saved.ok, true);
  assert.ok(files.has('Assets/Clips/曝光三要素教程-transcript.md'));
  const note = files.get('Assets/Inbox/曝光三要素教程.md');
  assert.match(note, /origin: video\nstatus: inbox/);
  assert.match(note, /original: "\[\[Assets\/Clips\/曝光三要素教程-transcript\.md\]\]"/);
});

await test('API Key 错误时给出明确提示', async () => {
  const client = new lib.VaultClient('http://127.0.0.1:27123', 'BAD', async () => new Response('', { status: 401 }));
  await assert.rejects(client.status(), /API Key 不对/);
});

await test('连不上时给出明确提示', async () => {
  const client = new lib.VaultClient('https://127.0.0.1:27124', 'K', async () => {
    throw new TypeError('Failed to fetch');
  });
  await assert.rejects(client.status(), /连不上 Obsidian/);
});

await test('网址收藏：解析、规范化、去重更新与 Vault 写入', async () => {
  assert.equal(lib.normalizeBookmarkUrl('https://EXAMPLE.com/docs/'), 'https://example.com/docs');
  assert.equal(lib.normalizeBookmarkUrl('https://linear.app/'), 'https://linear.app');

  const first = lib.upsertBookmarkMarkdown(
    '',
    { url: 'https://linear.app/', title: '[Linear] Issue Tracker', category: '工具', note: '极简交互参考' },
    '2026-12-15',
  );
  assert.equal(first.updated, false);
  assert.match(first.markdown, /^---\ntype: bookmarks\nupdated: 2026-12-15\n---\n/);
  assert.match(first.markdown, /## 工具\n- \[【Linear】 Issue Tracker\]\(https:\/\/linear\.app\/\) — 极简交互参考 `2026-12-15`/);

  const second = lib.upsertBookmarkMarkdown(
    first.markdown,
    { url: 'https://raycast.com', title: 'Raycast', category: 'AI', note: '' },
    '2026-12-15',
  );
  const parsed = lib.parseBookmarksMarkdown(second.markdown);
  assert.equal(parsed.length, 2);
  assert.deepEqual(
    parsed.map((x) => [x.category, x.title]),
    [
      ['AI', 'Raycast'],
      ['工具', '【Linear】 Issue Tracker'],
    ],
  );

  // 同 URL（大小写与末尾斜杠不同）触发更新而不是重复插入
  const dup = lib.upsertBookmarkMarkdown(
    second.markdown,
    { url: 'https://LINEAR.app', title: 'Linear App', category: '设计', note: '已更新备注' },
    '2026-12-16',
  );
  assert.equal(dup.updated, true);
  const afterDup = lib.parseBookmarksMarkdown(dup.markdown);
  assert.equal(afterDup.length, 2);
  assert.equal(afterDup[0].category, '设计');
  assert.equal(afterDup[0].note, '已更新备注');

  const cats = lib.collectCategories(afterDup);
  assert.equal(cats[0], '设计');
  assert.ok(cats.includes('AI') && cats.includes('灵感'));

  // saveBookmarkToVault 集成模拟 Local REST API
  const files = new Map();
  const apiFetch = async (url, init = {}) => {
    const p = decodeURIComponent(new URL(url).pathname.replace(/^\/vault\//, ''));
    if (init.method === 'GET') {
      return files.has(p) ? new Response(files.get(p), { status: 200 }) : new Response('nf', { status: 404 });
    }
    if (init.method === 'PUT') {
      files.set(p, init.body);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 405 });
  };
  const client = new lib.VaultClient('http://127.0.0.1:27123', 'K', apiFetch);
  const saved = await lib.saveBookmarkToVault(
    {
      url: 'https://obsidian.md',
      title: 'Obsidian',
      category: '',
      note: '本地知识库',
      cover: 'Assets/Attachments/2026-12/bm-20261215-161500.jpg',
      icon: 'https://obsidian.md/favicon.ico',
    },
    lib.DEFAULT_SETTINGS,
    client,
    '2026-12-15',
  );
  assert.equal(saved.ok, true);
  assert.equal(saved.updated, false);
  assert.equal(saved.category, '待分类');
  assert.equal(saved.path, 'Assets/Plans/Bookmarks.md');
  assert.match(
    files.get('Assets/Plans/Bookmarks.md'),
    /## 待分类\n- \[Obsidian\].*<!-- bm:cover=Assets\/Attachments\/2026-12\/bm-20261215-161500\.jpg icon=https:\/\/obsidian\.md\/favicon\.ico -->/,
  );
  const parsedWithMeta = lib.parseBookmarksMarkdown(files.get('Assets/Plans/Bookmarks.md'));
  assert.equal(parsedWithMeta[0].cover, 'Assets/Attachments/2026-12/bm-20261215-161500.jpg');
  assert.equal(parsedWithMeta[0].icon, 'https://obsidian.md/favicon.ico');

  const bad = await lib.saveBookmarkToVault(
    { url: 'chrome://extensions', title: 'Extensions', category: '工具' },
    lib.DEFAULT_SETTINGS,
    client,
  );
  assert.equal(bad.ok, false);
});

// ---------- fixtures：真实网页 ----------
const fixturesDir = path.join(root, 'test', 'fixtures');
const manifestFile = path.join(fixturesDir, 'manifest.json');
if (fs.existsSync(manifestFile)) {
  console.log('\n真实网页（输出在 test/output/，请人工检查）');
  const fixtures = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  for (const f of fixtures) {
    await test(`${f.name}  ${f.url}`, () => {
      const html = fs.readFileSync(path.join(fixturesDir, `${f.name}.html`), 'utf8');
      const clip = lib.extractClip(dom(html, f.url), f.url);
      const md = `<!-- method=${clip.method} title=${clip.title} author=${clip.author} length=${clip.length} images=${clip.images.length} -->\n\n${clip.markdown}\n`;
      fs.writeFileSync(path.join(outDir, `${f.name}.md`), md);
      if (f.method) assert.equal(clip.method, f.method, '提取方式');
      if (f.title) assert.equal(clip.title, f.title, '标题');
      assert.ok(clip.title, '标题为空');
      assert.ok(clip.length >= (f.minLength || 300), `正文太短：${clip.length} 字`);
      for (const must of f.contains || []) assert.ok(clip.markdown.includes(must), `缺少：${must}`);
      for (const bad of f.excludes || []) assert.ok(!clip.markdown.includes(bad), `不应包含：${bad}`);
      console.log(`    → ${clip.method} · ${clip.title} · ${clip.author || '无作者'} · ${clip.length} 字 · ${clip.images.length} 图`);
    });
  }
}

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
