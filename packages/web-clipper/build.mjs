// 构建：esbuild 打包到 dist/，复制 manifest / html / css，生成图标
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const watch = process.argv.includes('--watch');

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'icons'), { recursive: true });

// ---------- 静态文件 ----------
function copyStatic() {
  fs.copyFileSync(path.join(root, 'manifest.json'), path.join(dist, 'manifest.json'));
  for (const f of ['popup.html', 'options.html', 'common.css']) {
    fs.copyFileSync(path.join(root, 'src/ui', f), path.join(dist, f));
  }
}

// ---------- 图标（零依赖 PNG 编码） ----------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// 紫色圆角方块 + 白色"下箭头放进托盘"
function inRoundRect(x, y, r) {
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function inTriangle(x, y, [ax, ay], [bx, by], [cx, cy]) {
  const s = (p1x, p1y, p2x, p2y) => (x - p2x) * (p1y - p2y) - (p1x - p2x) * (y - p2y);
  const d1 = s(ax, ay, bx, by), d2 = s(bx, by, cx, cy), d3 = s(cx, cy, ax, ay);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}
const box = (x, y, x0, x1, y0, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
function isGlyph(x, y) {
  return (
    box(x, y, 0.44, 0.56, 0.18, 0.5) ||
    inTriangle(x, y, [0.27, 0.44], [0.73, 0.44], [0.5, 0.67]) ||
    box(x, y, 0.2, 0.8, 0.74, 0.83) ||
    box(x, y, 0.2, 0.29, 0.56, 0.83) ||
    box(x, y, 0.71, 0.8, 0.56, 0.83)
  );
}
function drawIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const SS = 4;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let bg = 0, fg = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) / size;
          const y = (py + (sy + 0.5) / SS) / size;
          if (inRoundRect(x, y, 0.22)) {
            bg++;
            if (isGlyph(x, y)) fg++;
          }
        }
      }
      const n = SS * SS;
      const a = bg / n, f = bg ? fg / bg : 0;
      const i = (py * size + px) * 4;
      buf[i] = Math.round(0x7c + (255 - 0x7c) * f);
      buf[i + 1] = Math.round(0x3a + (255 - 0x3a) * f);
      buf[i + 2] = Math.round(0xed + (255 - 0xed) * f);
      buf[i + 3] = Math.round(255 * a);
    }
  }
  return encodePng(size, buf);
}
for (const size of [16, 48, 128]) fs.writeFileSync(path.join(dist, 'icons', `${size}.png`), drawIcon(size));

// ---------- 打包 ----------
const options = {
  entryPoints: {
    background: 'src/background.ts',
    content: 'src/content/index.ts',
    popup: 'src/ui/popup.ts',
    options: 'src/ui/options.ts',
  },
  outdir: dist,
  bundle: true,
  format: 'iife',
  target: 'chrome110',
  charset: 'utf8',
  logLevel: 'info',
  absWorkingDir: root,
};

copyStatic();
if (watch) {
  const ctx = await esbuild.context({ ...options, plugins: [{ name: 'static', setup: (b) => b.onEnd(copyStatic) }] });
  await ctx.watch();
  console.log('watching…');
} else {
  await esbuild.build(options);
  console.log(`✔ 构建完成：${dist}`);
}
