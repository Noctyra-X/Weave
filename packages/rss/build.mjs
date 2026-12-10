// 打包 packages/rss/src/cli.ts -> dist/cli.mjs（第三方依赖保持 external，源码与 web-clipper 共享模块一并打包）
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });

await esbuild.build({
  entryPoints: ['src/cli.ts'],
  outfile: path.join(dist, 'cli.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  absWorkingDir: root,
  logLevel: 'info',
});
console.log(`✔ 构建完成：${path.join(dist, 'cli.mjs')}`);
