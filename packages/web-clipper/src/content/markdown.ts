import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import type { ClipImage } from '../lib/types';

export interface MarkdownResult {
  markdown: string;
  images: ClipImage[];
}

function cleanAlt(alt: string | null): string {
  return (alt || '').replace(/[\[\]\r\n]+/g, ' ').trim().slice(0, 100);
}

function isTrackingPixel(img: HTMLImageElement): boolean {
  const w = Number(img.getAttribute('width'));
  const h = Number(img.getAttribute('height'));
  return (w > 0 && w <= 2) || (h > 0 && h <= 2);
}

export function htmlToMarkdown(html: string, pageUrl = ''): MarkdownResult {
  const images: ClipImage[] = [];
  const indexByUrl = new Map<string, number>();

  const td = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
  });
  td.use(gfm);

  // 正文里的 $ 要转义，否则 Obsidian 会把 "$100 和 $200" 当成公式
  const baseEscape = td.escape.bind(td);
  td.escape = (text: string) => baseEscape(text).replace(/\$/g, '\\$');

  // 图片：换成占位符，后台下载后再替换成本地路径
  td.addRule('weave-image', {
    filter: 'img',
    replacement(_content, node) {
      const img = node as HTMLImageElement;
      const src = img.getAttribute('src') || '';
      if (!src || isTrackingPixel(img)) return '';
      if (src.startsWith('data:') && src.length < 3000) return '';
      let index = indexByUrl.get(src);
      if (index === undefined) {
        index = images.length;
        indexByUrl.set(src, index);
        images.push({ index, url: src, alt: cleanAlt(img.getAttribute('alt')) });
      }
      return `![${cleanAlt(img.getAttribute('alt'))}](weave-img://${index})`;
    },
  });

  // 只包着一张图片的链接：只保留图片（避免 [![[x]]](url) 这种 Obsidian 渲染不了的写法）
  td.addRule('weave-image-link', {
    filter(node) {
      if (node.nodeName !== 'A') return false;
      const imgs = node.querySelectorAll('img');
      return imgs.length === 1 && (node.textContent || '').trim() === '';
    },
    replacement(content) {
      return content;
    },
  });

  // 代码块：预处理时已经统一成 <pre data-weave-lang><code>纯文本</code></pre>
  td.addRule('weave-code', {
    filter(node) {
      return node.nodeName === 'PRE';
    },
    replacement(_content, node) {
      const el = node as HTMLElement;
      const lang = el.getAttribute('data-weave-lang') || '';
      const code = (el.textContent || '').replace(/\n+$/, '');
      const fence = code.includes('```') ? '~~~~' : '```';
      return `\n\n${fence}${lang}\n${code}\n${fence}\n\n`;
    },
  });

  // 数学公式
  td.addRule('weave-math', {
    filter(node) {
      return node.nodeName === 'SPAN' && (node as HTMLElement).hasAttribute('data-weave-math');
    },
    replacement(_content, node) {
      const el = node as HTMLElement;
      const tex = el.getAttribute('data-weave-math') || '';
      return el.hasAttribute('data-weave-display') ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`;
    },
  });

  // 空链接、页内锚点链接（包括标题自带的 "#xxx" 链接）只留文字
  const pageNoHash = pageUrl.split('#')[0];
  td.addRule('weave-plain-link', {
    filter(node) {
      if (node.nodeName !== 'A') return false;
      const href = (node as HTMLElement).getAttribute('href') || '';
      return !href || href.startsWith('#') || (!!pageNoHash && href.startsWith(pageNoHash + '#'));
    },
    replacement(content) {
      return content;
    },
  });

  td.remove(['script', 'style', 'noscript', 'button', 'iframe']);

  const markdown = postprocess(td.turndown(html));
  return { markdown, images };
}

export function postprocess(md: string): string {
  return md
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    // 只有空白或只有强调符号的行
    .replace(/^(?:\*\*|__|\*|_)\s*(?:\*\*|__|\*|_)?$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
