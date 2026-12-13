import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');

const ctx = await esbuild.context({
  entryPoints: [path.join(root, 'src', 'main.ts')],
  bundle: true,
  outfile: path.join(root, 'main.js'),
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  external: ['obsidian', 'electron', '@codemirror/*'],
  sourcemap: false,
  logLevel: 'info',
});

if (watch) {
  await ctx.watch();
  console.log('Watching packages/mindmap-plugin/src ...');
} else {
  await ctx.rebuild();
  await ctx.dispose();
  console.log('✔ 构建完成：packages/mindmap-plugin/main.js');
}
