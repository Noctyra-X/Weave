// 下载真实网页作为测试样本：node test/fetch-fixtures.mjs
// 被网站拦截（403、验证页）的直接跳过，不做任何绕过
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
fs.mkdirSync(dir, { recursive: true });

/** name / url / 期望 */
export const FIXTURES = [
  { name: 'paulgraham', url: 'https://paulgraham.com/greatwork.html', method: 'readability', contains: ['curiosity'] },
  { name: 'ruanyifeng', url: 'https://www.ruanyifeng.com/blog/2018/07/web-worker.html', method: 'readability', title: 'Web Worker 使用教程', contains: ["> ```javascript\n> var worker"] },
  { name: 'mdn-fetch', url: 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch', method: 'readability', title: 'Using the Fetch API', contains: ['```js', '## Making a request'], excludes: ['\njs\n'] },
  { name: 'wikipedia-math', url: 'https://en.wikipedia.org/wiki/Mass%E2%80%93energy_equivalence', method: 'readability', contains: ['$'] },
  { name: 'sspai', url: 'https://sspai.com/post/119766', method: 'readability' },
  { name: 'sspai2', url: 'https://sspai.com/post/119533', method: 'readability' },
  { name: 'csdn', url: 'https://blog.csdn.net/qq_38628970/article/details/171215508', method: 'csdn', contains: ['```'] },
  ...JSON.parse(process.env.EXTRA_FIXTURES || '[]'),
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const manifest = [];

for (const f of FIXTURES) {
  try {
    const res = await fetch(f.url, { headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' }, redirect: 'follow' });
    const html = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (/captcha|验证码|环境异常|安全验证/i.test(html.slice(0, 5000)) && html.length < 20000) throw new Error('遇到验证页，跳过');
    fs.writeFileSync(path.join(dir, `${f.name}.html`), html);
    manifest.push({ ...f, url: res.url || f.url });
    console.log(`✔ ${f.name}  ${res.url}  ${(html.length / 1024).toFixed(0)} KB`);
  } catch (e) {
    console.log(`✘ ${f.name}  ${f.url}  ${e.message}`);
  }
}

fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`\n已保存 ${manifest.length} 个样本到 ${dir}`);
