// 单元测试：打包 src 为测试模块，用临时 Vault 目录跑全链路验证
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'test', 'output');
fs.mkdirSync(outDir, { recursive: true });

const bundle = path.join(outDir, 'rss.bundle.mjs');
await esbuild.build({
  stdin: {
    contents: `
      export { loadRssDashboard, parseFeedText, itemKey } from './src/source';
      export { normUrl, collectVaultSourceUrls, buildCandidates, loadSeen, saveSeen } from './src/filter';
      export { screenWithLlm } from './src/screen';
      export { ingestCandidate } from './src/ingest';
      export { loadTaxonomy, loadPreferences, appendLog, loadVaultConfig } from './src/vault-meta';
    `,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outfile: bundle,
  logLevel: 'error',
});

const lib = await import(pathToFileURL(bundle).href + `?t=${Date.now()}`);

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

console.log('packages/rss 单元测试');

await test('parseFeedText：RSS 2.0 解析', () => {
  const xml = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel><title>测试博客</title>
  <item><title>文章一</title><link>https://a.com/1</link><guid>g1</guid><dc:creator>张三</dc:creator>
  <pubDate>Tue, 01 Dec 2026 08:00:00 GMT</pubDate><description>简介</description><content:encoded><![CDATA[<p>正文内容</p>]]></content:encoded></item>
  </channel></rss>`;
  const items = lib.parseFeedText(xml, { feedId: 'f1', title: '测试博客', url: 'https://a.com/feed' });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '文章一');
  assert.equal(items[0].author, '张三');
  assert.equal(items[0].content, '<p>正文内容</p>');
});

await test('parseFeedText：Atom 与 JSON Feed 解析', () => {
  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom源</title>
  <entry><id>e1</id><title>Atom文章</title><link rel="alternate" href="https://b.com/p1"/><author><name>Alice</name></author>
  <published>2026-12-01T10:00:00Z</published><summary>摘要</summary><content type="html">&lt;p&gt;全文&lt;/p&gt;</content></entry></feed>`;
  const aItems = lib.parseFeedText(atom, { feedId: 'f2', title: 'Atom源', url: 'https://b.com/atom.xml' });
  assert.equal(aItems.length, 1);
  assert.equal(aItems[0].link, 'https://b.com/p1');
  assert.equal(aItems[0].author, 'Alice');

  const jf = JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    title: 'JF',
    items: [{ id: 'j1', url: 'https://c.com/1', title: 'JSON文章', content_html: '<p>hello</p>', date_published: '2026-12-01T12:00:00Z', authors: [{ name: 'Bob' }] }],
  });
  const jItems = lib.parseFeedText(jf, { feedId: 'f3', title: 'JF', url: 'https://c.com/feed.json' });
  assert.equal(jItems.length, 1);
  assert.equal(jItems[0].author, 'Bob');
  assert.equal(jItems[0].content, '<p>hello</p>');
});

await test('loadRssDashboard + buildCandidates：分片读取、已读/已筛/Vault去重与时间窗口', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-rss-'));
  try {
    const plugin = path.join(tmp, '.obsidian', 'plugins', 'rss-dashboard');
    fs.mkdirSync(path.join(plugin, 'data', 'feeds'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'Notes'), { recursive: true });

    fs.writeFileSync(
      path.join(plugin, 'data.json'),
      JSON.stringify({
        storageFolder: '.obsidian/plugins/rss-dashboard/data/feeds',
        feeds: [{ feedId: 'f1', title: 'AI Blog', url: 'https://ai.example/feed', folder: 'AI' }],
      }),
    );
    fs.writeFileSync(
      path.join(plugin, 'data', 'feeds', 'f1.json'),
      JSON.stringify({
        feedId: 'f1',
        items: [
          { guid: '1', title: '新好文', link: 'https://ai.example/new', pubDate: '2026-12-01T10:00:00Z', description: '<p>关于 <b>Agent</b> 架构</p>' },
          { guid: '2', title: '已读', link: 'https://ai.example/read', pubDate: '2026-12-01T09:00:00Z' },
          { guid: '3', title: 'Vault已有', link: 'https://www.ai.example/clipped/?utm_source=rss', pubDate: '2026-12-01T08:00:00Z' },
          { guid: '4', title: '以前筛过', link: 'https://ai.example/seen', pubDate: '2026-12-01T07:00:00Z' },
          { guid: '5', title: '太旧了', link: 'https://ai.example/old', pubDate: '2026-10-01T07:00:00Z' },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(plugin, 'data', 'user-state.json'),
      JSON.stringify({ states: { 'f1:2': { read: true } } }),
    );
    fs.writeFileSync(
      path.join(tmp, 'Notes', '已剪藏.md'),
      '---\ntype: source\nsource: "https://ai.example/clipped"\n---\n# 已剪藏\n',
    );

    const dash = lib.loadRssDashboard(tmp);
    const vaultUrls = lib.collectVaultSourceUrls(tmp);
    const seen = { version: 1, items: { 'f1:4': { url: 'https://ai.example/seen', decision: 'skipped', at: '2026-12-01' } } };
    const { candidates, stats } = lib.buildCandidates(dash.items, dash.states, {
      vaultUrls,
      seen,
      maxAgeDays: 7,
      nowMs: Date.parse('2026-12-02T12:00:00Z'),
    });

    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].key, 'f1:1');
    assert.equal(candidates[0].snippet, '关于 Agent 架构');
    assert.equal(stats.skippedReadOrSaved, 1);
    assert.equal(stats.skippedInVault, 1);
    assert.equal(stats.skippedSeen, 1);
    assert.equal(stats.skippedTooOld, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('screenWithLlm：模拟 OpenAI 兼容接口打分、过滤非法标签与数量上限', async () => {
  const candidates = [
    { key: 'f1:a', feed: 'AI Blog', title: 'Agent 工程实战', link: 'https://a', author: 'A', published: '2026-12-01', snippet: '深度文章' },
    { key: 'f1:b', feed: 'News', title: '某公司融资快讯', link: 'https://b', author: 'B', published: '2026-12-01', snippet: '简短通稿' },
  ];
  const taxonomy = [
    { tag: 'topic/ai/agent', description: 'Agent' },
    { tag: 'topic/photography/post', description: '后期' },
  ];
  const mockFetch = async (url, init) => {
    assert.equal(url, 'http://localhost:11434/v1/chat/completions');
    assert.equal(init.headers.Authorization, 'Bearer ollama');
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: '```json\n{"items":[{"idx":0,"score":5,"keep":true,"tags":["topic/ai/agent","illegal/tag"],"summary":"总结了 Agent 的工程实践。","highlights":["要点A","要点B"],"ai_recommend":"learn","ai_reason":"与 Agent 主题强相关"},{"idx":1,"score":2,"keep":false,"skip_reason":"融资快讯"}]}\n```',
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const plan = await lib.screenWithLlm(candidates, '想看 Agent，不看快讯', taxonomy, {
    baseUrl: 'http://localhost:11434/v1/',
    apiKey: 'ollama',
    model: 'qwen3:8b',
    minScore: 4,
    maxSelect: 5,
    fetchImpl: mockFetch,
  });

  assert.equal(plan.selected.length, 1);
  assert.equal(plan.selected[0].key, 'f1:a');
  assert.deepEqual(plan.selected[0].tags, ['topic/ai/agent']);
  assert.equal(plan.selected[0].ai_recommend, 'learn');
  assert.equal(plan.skipped.length, 1);
  assert.equal(plan.skipped[0].key, 'f1:b');
  assert.equal(plan.skipped[0].reason, '融资快讯');
});

await test('ingestCandidate：全文 RSS 本地化图片（时间戳命名）+ 原档 + Inbox 笔记 + 防重名', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-rss-ingest-'));
  try {
    fs.mkdirSync(path.join(tmp, 'Assets', 'Inbox'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'Notes', 'AI'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'Notes', 'AI', 'Agent 架构笔记.md'), '---\nsource: "https://already.example/in-subfolder"\n---\nexisting');
    assert.ok(lib.collectVaultSourceUrls(tmp).has('already.example/in-subfolder'));

    const longBody = '<p>' + '这是足够长的全文内容，用来直接走 rss-html 路径。'.repeat(35) + '</p><p><img src="https://img.example/a.png" alt="架构图"></p>';
    const candidate = {
      key: 'f1:full',
      feed: 'AI Blog',
      title: 'Agent Architecture',
      link: 'https://ai.example/full',
      author: 'Simon',
      published: '2026-12-02',
      snippet: '...',
      normUrl: 'ai.example/full',
      timestampMs: Date.now(),
      raw: { feedId: 'f1', feedTitle: 'AI Blog', feedUrl: 'https://ai.example/feed', guid: 'full', title: 'Agent Architecture', link: 'https://ai.example/full', author: 'Simon', content: longBody },
    };

    const res = await lib.ingestCandidate(
      candidate,
      {
        key: 'f1:full',
        title: 'Agent 架构笔记',
        tags: ['topic/ai/agent', 'bad/tag'],
        summary: '总结了 Agent 架构设计的核心原则。',
        highlights: ['要点 1', '要点 2'],
        ai_recommend: 'learn',
        ai_reason: '与当前重点强相关',
      },
      {
        vaultDir: tmp,
        legalTags: new Set(['topic/ai/agent']),
        now: new Date(2026, 11, 2, 17, 30, 5),
        download: {
          fetchImpl: async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }),
        },
      },
    );

    assert.equal(res.ok, true);
    assert.equal(res.sourceMethod, 'rss-html');
    assert.equal(res.path, 'Assets/Inbox/Agent 架构笔记 (2).md');
    assert.equal(res.imagesSaved, 1);
    assert.ok(fs.existsSync(path.join(tmp, 'Assets', 'Attachments', '2026-12', '20261202-173005-01.png')));
    assert.ok(fs.existsSync(path.join(tmp, 'Assets', 'Attachments', 'Clips', 'Agent 架构笔记 (2).html')));

    const note = fs.readFileSync(path.join(tmp, res.path), 'utf8');
    assert.match(note, /origin: rss\nstatus: inbox\ncreated: 2026-12-02\n/);
    assert.match(note, /tags: \[topic\/ai\/agent\]/);
    assert.match(note, /ai_recommend: learn/);
    assert.match(note, /> 1\. 要点 1/);
    assert.match(note, /!\[\[Assets\/Attachments\/2026-12\/20261202-173005-01\.png\]\]/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('ingestCandidate：摘要源自动抓取网页全文 + 失败时回退 RSS', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-rss-web-'));
  try {
    const candidate = {
      key: 'f1:short',
      feed: 'Tech',
      title: '摘要源文章',
      link: 'https://tech.example/post/1',
      author: '',
      published: '2026-12-02',
      snippet: '短简介',
      normUrl: 'tech.example/post/1',
      timestampMs: Date.now(),
      raw: { feedId: 'f1', feedTitle: 'Tech', feedUrl: 'https://tech.example/feed', guid: 'short', title: '摘要源文章', link: 'https://tech.example/post/1', description: '<p>简短摘要…阅读全文</p>' },
    };

    const fullHtml = `<html><head><title>摘要源文章</title></head><body><article><h1>摘要源文章</h1><p>${'完整网页正文内容段落。'.repeat(40)}</p></article></body></html>`;
    const res1 = await lib.ingestCandidate(candidate, { key: 'f1:short' }, {
      vaultDir: tmp,
      fetchPage: async () => new Response(fullHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.sourceMethod, 'web-fulltext');
    assert.match(fs.readFileSync(path.join(tmp, res1.path), 'utf8'), /完整网页正文内容段落/);

    const res2 = await lib.ingestCandidate(candidate, { key: 'f1:short', title: '回退测试' }, {
      vaultDir: tmp,
      fetchPage: async () => new Response('Forbidden', { status: 403 }),
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.sourceMethod, 'rss-fallback');
    assert.match(fs.readFileSync(path.join(tmp, res2.path), 'utf8'), /简短摘要/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('loadVaultConfig：读取 Config.md 覆盖分桶方式与筛选上限', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-rss-cfg-'));
  try {
    fs.mkdirSync(path.join(tmp, 'Assets', 'System'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'Assets', 'System', 'Config.md'),
      '---\nattachment_bucket: flat\nrss_days: 14\nrss_max_select: 3\n---\n',
      'utf8',
    );
    const cfg = lib.loadVaultConfig(tmp);
    assert.equal(cfg.attachment_bucket, 'flat');
    assert.equal(cfg.rss_days, 14);
    assert.equal(cfg.rss_max_select, 3);
    assert.equal(cfg.inbox_folder, 'Assets/Inbox');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\n${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
