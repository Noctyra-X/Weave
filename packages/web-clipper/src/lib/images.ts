import type { ClipImage } from './types';
import { pad } from './filename';

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
};

const KNOWN_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg', 'bmp']);

export function guessExtension(url: string, contentType: string | null): string {
  const mime = (contentType || '').split(';')[0].trim().toLowerCase();
  if (MIME_EXT[mime]) return MIME_EXT[mime];
  try {
    const u = new URL(url);
    // 微信图片：https://mmbiz.qpic.cn/...?wx_fmt=png
    const fmt = u.searchParams.get('wx_fmt') || u.searchParams.get('format') || u.searchParams.get('fm');
    if (fmt && KNOWN_EXT.has(fmt.toLowerCase())) return fmt.toLowerCase().replace('jpeg', 'jpg');
    const m = u.pathname.toLowerCase().match(/\.([a-z0-9]{3,4})$/);
    if (m && KNOWN_EXT.has(m[1])) return m[1].replace('jpeg', 'jpg');
  } catch {
    /* data: 等 */
  }
  return 'jpg';
}

export interface DownloadedImage {
  index: number;
  data?: ArrayBuffer;
  ext?: string;
  error?: string;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface DownloadOptions {
  concurrency?: number;
  timeoutMs?: number;
  maxBytes?: number;
  /** 无 Referer 被 403 拒绝时（如少数派 CDN），自动带该源站 Referer 重试 */
  referer?: string;
  fetchImpl?: typeof fetch;
}

function isImageType(type: string | null): boolean {
  return !type || type.startsWith('image/') || type.startsWith('application/octet-stream');
}

export async function downloadImages(images: ClipImage[], opts: DownloadOptions = {}): Promise<DownloadedImage[]> {
  const { concurrency = 4, timeoutMs = 20000, maxBytes = 15 * 1024 * 1024, referer } = opts;
  const fetchImpl = opts.fetchImpl || fetch.bind(globalThis);
  const results: DownloadedImage[] = new Array(images.length);
  let next = 0;

  async function worker() {
    while (next < images.length) {
      const i = next++;
      const img = images[i];
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        // 优先不带 Referer：微信、CSDN 等网站的防盗链在无 Referer 时放行
        let res = await fetchImpl(img.url, { referrerPolicy: 'no-referrer', credentials: 'omit', signal: ctrl.signal });
        let type = res.headers.get('content-type');
        // 若返回 403/401 或非图片响应（如少数派 CDN 校验源站 Referer），自动带 Referer 重试一次
        if (referer && (!res.ok || !isImageType(type))) {
          res = await fetchImpl(img.url, {
            credentials: 'omit',
            headers: { Referer: referer, 'User-Agent': UA },
            signal: ctrl.signal,
          });
          type = res.headers.get('content-type');
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (!isImageType(type)) throw new Error(`不是图片：${type}`);
        const data = await res.arrayBuffer();
        if (data.byteLength === 0) throw new Error('空文件');
        if (data.byteLength > maxBytes) throw new Error('图片太大');
        results[i] = { index: img.index, data, ext: guessExtension(img.url, type) };
      } catch (e) {
        results[i] = { index: img.index, error: e instanceof Error ? e.message : String(e) };
      } finally {
        clearTimeout(timer);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, images.length) }, worker));
  return results;
}

export function imageFileName(position: number, ext: string, stamp: string): string {
  return `${stamp}-${pad(position)}.${ext}`;
}

/**
 * 把 ![alt](weave-img://n) 占位符换成本地路径的嵌入；没下载成功的还原成原链接
 */
export function replaceImagePlaceholders(markdown: string, images: ClipImage[], localPaths: Map<number, string>): string {
  const byIndex = new Map(images.map((img) => [img.index, img]));
  return markdown.replace(/!\[([^\]]*)\]\(weave-img:\/\/(\d+)\)/g, (_m, alt: string, idx: string) => {
    const index = Number(idx);
    const local = localPaths.get(index);
    if (local) return `![[${local}]]`;
    const img = byIndex.get(index);
    return img ? `![${alt}](${encodeMarkdownUrl(img.url)})` : '';
  });
}

export function encodeMarkdownUrl(url: string): string {
  return url.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}
