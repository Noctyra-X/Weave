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

// 极简高阶黑曜石 Squircle + 折叠丝带「W」图标（SDF 抗锯齿 + 纵深微光）
function sdSquircle(x, y, half, power = 4.3) {
  const dx = Math.abs(x - 0.5) / half;
  const dy = Math.abs(y - 0.5) / half;
  const p = Math.pow(dx, power) + Math.pow(dy, power);
  return (Math.pow(p, 1 / power) - 1) * half;
}

function sdSegmentWithT(px, py, ax, ay, bx, by) {
  const pax = px - ax, pay = py - ay;
  const bax = bx - ax, bay = by - ay;
  const t = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return { d: Math.hypot(pax - bax * t, pay - bay * t), t };
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function drawIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const SS = size <= 32 ? 6 : 4;
  const pxW = 1 / size;
  const half = 0.475;

  // 折叠丝带「W」：四段对称几何折带（前白 / 后银交错叠压，自带微弱接触阴影）
  const rStroke = size <= 24 ? 0.058 : 0.052;
  const p0 = [0.20, 0.31]; // 左顶
  const p1 = [0.35, 0.69]; // 左谷
  const p2 = [0.50, 0.38]; // 中峰
  const p3 = [0.65, 0.69]; // 右谷
  const p4 = [0.80, 0.31]; // 右顶

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let accR = 0, accG = 0, accB = 0, accA = 0;

      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) / size;
          const y = (py + (sy + 0.5) / SS) / size;

          const dBg = sdSquircle(x, y, half, 4.3);
          if (dBg > pxW * 0.6) continue;
          const bgAlpha = 1 - smoothstep(-pxW * 0.5, pxW * 0.5, dBg);

          // 缎面黑曜石底面：顶部柔和漫反射 #2b2b30 → 底部纯粹深黑 #0a0a0c
          const radial = Math.hypot((x - 0.5) * 1.15, (y - 0.14) * 0.92);
          const sheen = Math.max(0, 1 - radial * 1.15);
          let r = 10 + sheen * 31;
          let g = 10 + sheen * 32;
          let b = 12 + sheen * 36;

          // 极细 1px 顶部高光内描边（深浅浏览器顶栏下都清晰有质感）
          const rimWidth = Math.max(0.014, pxW * 1.1);
          if (dBg > -rimWidth) {
            const rimT = 1 - Math.abs(dBg + rimWidth * 0.5) / (rimWidth * 0.5);
            const topLight = Math.max(0.16, 1 - y * 1.05);
            const rimBoost = Math.max(0, rimT) * topLight * 54;
            r += rimBoost;
            g += rimBoost;
            b += rimBoost * 1.06;
          }

          // 四条丝带分段（t=0 为起点，t=1 为终点）
          const s1 = sdSegmentWithT(x, y, p0[0], p0[1], p1[0], p1[1]); // 前：左顶 → 左谷
          const s2 = sdSegmentWithT(x, y, p1[0], p1[1], p2[0], p2[1]); // 后：左谷 → 中峰
          const s3 = sdSegmentWithT(x, y, p2[0], p2[1], p3[0], p3[1]); // 前：中峰 → 右谷
          const s4 = sdSegmentWithT(x, y, p3[0], p3[1], p4[0], p4[1]); // 后：右谷 → 右顶

          const dFront = Math.min(s1.d, s3.d);
          const dBack = Math.min(s2.d, s4.d);

          // 1) 先画后层银灰丝带（s2, s4），在靠近前层叠压处带自然接触阴影
          if (dBack < rStroke + pxW) {
            const cov = 1 - smoothstep(rStroke - pxW * 0.45, rStroke + pxW * 0.45, dBack);
            // 接触阴影：离前层丝带越近越深，营造立体折叠层次
            const shadow = smoothstep(rStroke * 0.65, rStroke * 2.15, dFront);
            const tUp = s2.d < s4.d ? s2.t : s4.t;
            // 下端略暗，上端微亮
            const lum = (138 + tUp * 56) * (0.48 + 0.52 * shadow);
            r = r * (1 - cov) + lum * cov;
            g = g * (1 - cov) + (lum + 2) * cov;
            b = b * (1 - cov) + (lum + 8) * cov;
          }

          // 2) 再画前层纯白丝带（s1, s3），顶部极微亮白到底部柔白渐变
          if (dFront < rStroke + pxW) {
            const cov = 1 - smoothstep(rStroke - pxW * 0.45, rStroke + pxW * 0.45, dFront);
            const lum = 255 - Math.max(0, (y - 0.28) * 32);
            r = r * (1 - cov) + lum * cov;
            g = g * (1 - cov) + lum * cov;
            b = b * (1 - cov) + Math.min(255, lum + 3) * cov;
          }

          accR += r * bgAlpha;
          accG += g * bgAlpha;
          accB += b * bgAlpha;
          accA += bgAlpha;
        }
      }

      const n = SS * SS;
      const a = accA / n;
      const i = (py * size + px) * 4;
      if (accA > 0) {
        buf[i] = Math.min(255, Math.round(accR / accA));
        buf[i + 1] = Math.min(255, Math.round(accG / accA));
        buf[i + 2] = Math.min(255, Math.round(accB / accA));
      }
      buf[i + 3] = Math.min(255, Math.round(a * 255));
    }
  }
  return encodePng(size, buf);
}
for (const size of [16, 32, 48, 128]) fs.writeFileSync(path.join(dist, 'icons', `${size}.png`), drawIcon(size));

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
