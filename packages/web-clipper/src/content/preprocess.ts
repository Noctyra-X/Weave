/**
 * 在克隆出来的文档上做的预处理（不改动真实页面）：
 * 懒加载图片、代码块、数学公式、相对链接
 */

const PRIORITY_LAZY = ['data-original', 'data-actualsrc']; // 知乎等：原图，优先级最高
const LAZY_ATTRS = ['data-src', 'data-lazy-src', 'data-lazyload', 'data-url', 'data-echo', 'data-croporisrc', 'data-original-src'];

function isPlaceholder(src: string): boolean {
  if (!src) return true;
  if (src.startsWith('data:')) return src.length < 3000;
  return /(?:blank|placeholder|loading|spacer|grey|transparent)[^/]*\.(?:gif|png|svg)(?:\?|$)/i.test(src);
}

function largestFromSrcset(srcset: string): string {
  let best = '';
  let bestScore = -1;
  for (const part of srcset.split(',')) {
    const [url, size = '1x'] = part.trim().split(/\s+/);
    if (!url) continue;
    const score = parseFloat(size) * (size.endsWith('w') ? 1 : 1000);
    if (score > bestScore) {
      best = url;
      bestScore = score;
    }
  }
  return best;
}

export function absolutize(url: string, base: string): string {
  if (!url) return url;
  if (/^(?:data|blob|javascript|mailto|tel):/i.test(url)) return url;
  try {
    return new URL(url, base).href;
  } catch {
    return url;
  }
}

export function fixImages(root: ParentNode, base: string): void {
  for (const img of Array.from(root.querySelectorAll('img'))) {
    let src = img.getAttribute('src') || '';
    const priority = PRIORITY_LAZY.map((a) => img.getAttribute(a)).find((v) => v && !v.startsWith('data:'));
    if (priority) src = priority;
    else if (isPlaceholder(src)) {
      const lazy = LAZY_ATTRS.map((a) => img.getAttribute(a)).find((v) => v && !v.startsWith('data:'));
      if (lazy) src = lazy;
    }
    if (isPlaceholder(src)) {
      const srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset') || img.closest('picture')?.querySelector('source[srcset]')?.getAttribute('srcset') || '';
      const best = srcset && largestFromSrcset(srcset);
      if (best) src = best;
    }
    if (src) img.setAttribute('src', absolutize(src.trim(), base));
    img.removeAttribute('srcset');
    img.removeAttribute('data-srcset');
    img.removeAttribute('loading');
  }
  // <picture> 里的 <source> 已经用不到了
  for (const s of Array.from(root.querySelectorAll('picture source'))) s.remove();
}

export function fixLinks(root: ParentNode, base: string): void {
  for (const a of Array.from(root.querySelectorAll('a[href]'))) {
    const href = a.getAttribute('href') || '';
    if (/^javascript:/i.test(href)) a.removeAttribute('href');
    else a.setAttribute('href', absolutize(href, base));
  }
}

// ---------- 代码块 ----------

function langFromElement(el: Element | null): string {
  if (!el) return '';
  const attr = el.getAttribute('data-lang') || el.getAttribute('data-language') || el.getAttribute('lang');
  if (attr && /^[\w#+.-]{1,20}$/.test(attr)) return attr.toLowerCase();
  const cls = el.getAttribute('class') || '';
  const m =
    cls.match(/(?:^|\s)(?:language|lang)-([\w#+.-]+)/i) ||
    cls.match(/(?:^|\s)brush:\s*([\w#+.-]+)/i) ||
    cls.match(/(?:^|\s)highlight-(?:source-)?([\w#+.-]+)/i) ||
    cls.match(/(?:^|\s)code-snippet__([\w#+.-]+)/i);
  if (m && !['fix', 'line', 'js_'].includes(m[1])) return m[1].toLowerCase();
  return '';
}

export function detectLanguage(pre: Element): string {
  return (
    langFromElement(pre.querySelector('code')) ||
    langFromElement(pre) ||
    langFromElement(pre.parentElement) ||
    langFromElement(pre.parentElement?.parentElement || null)
  );
}

const LINE_NUMBER_SELECTORS = '.line-numbers-rows, .pre-numbering, .code-snippet__line-index, .hljs-ln-numbers, .linenodiv, .line-number, .lineno';

export function normalizeCodeBlocks(root: ParentNode): void {
  const doc = (root as Node).ownerDocument || (root as Document);
  for (const pre of Array.from(root.querySelectorAll('pre'))) {
    const lang = detectLanguage(pre);
    pre.querySelectorAll(LINE_NUMBER_SELECTORS).forEach((n) => n.remove());

    let text: string;
    const lnCells = pre.querySelectorAll('td.hljs-ln-code');
    if (lnCells.length) {
      text = Array.from(lnCells).map((td) => td.textContent || '').join('\n');
    } else {
      pre.querySelectorAll('br').forEach((br) => br.replaceWith(doc.createTextNode('\n')));
      const codeChildren = Array.from(pre.children).filter((c) => c.tagName === 'CODE');
      // 微信：每一行是一个单独的 <code>
      text = codeChildren.length > 1 ? codeChildren.map((c) => c.textContent || '').join('\n') : pre.textContent || '';
    }

    const code = doc.createElement('code');
    code.textContent = text.replace(/\u00a0/g, ' ').replace(/^\s*\n/, '').replace(/\s+$/, '');
    pre.replaceChildren(code);
    if (lang) pre.setAttribute('data-weave-lang', lang);
  }
}

// ---------- 数学公式 ----------

function mathSpan(doc: Document, tex: string, display: boolean): HTMLElement {
  const span = doc.createElement('span');
  span.setAttribute('data-weave-math', tex.trim());
  if (display) span.setAttribute('data-weave-display', '1');
  span.textContent = tex.trim();
  return span;
}

export function normalizeMath(root: ParentNode): void {
  const doc = (root as Node).ownerDocument || (root as Document);

  // KaTeX / MathML（维基百科等）：<annotation encoding="application/x-tex">
  for (const ann of Array.from(root.querySelectorAll('annotation[encoding="application/x-tex"]'))) {
    const host = ann.closest('.katex-display, .katex, .mwe-math-element, math');
    if (!host || !host.isConnected) continue;
    const display = host.classList.contains('katex-display') || host.getAttribute('display') === 'block' || !!host.closest('.mwe-math-element dl, dd');
    host.replaceWith(mathSpan(doc, ann.textContent || '', display));
  }

  // MathJax v2：<script type="math/tex; mode=display">
  for (const s of Array.from(root.querySelectorAll('script[type^="math/tex"]'))) {
    const display = /mode=display/.test(s.getAttribute('type') || '');
    s.parentElement?.querySelectorAll('.MathJax_Preview, .MathJax, .MathJax_Display, .MathJax_SVG, .MathJax_CHTML').forEach((n) => n.remove());
    s.replaceWith(mathSpan(doc, s.textContent || '', display));
  }

  // 知乎：<span class="ztext-math" data-tex="...">，旧版是 <img data-formula>
  for (const el of Array.from(root.querySelectorAll('[data-tex], img[data-formula]'))) {
    const tex = el.getAttribute('data-tex') || el.getAttribute('data-formula') || '';
    if (!tex) continue;
    const display = el.closest('p')?.textContent?.trim() === (el.textContent || '').trim() && tex.length > 20;
    el.replaceWith(mathSpan(doc, tex, display));
  }
}

export function removeAll(root: ParentNode, selectors: string[]): void {
  if (!selectors.length) return;
  root.querySelectorAll(selectors.join(',')).forEach((n) => n.remove());
}

export function preprocess(doc: Document, base: string): void {
  normalizeMath(doc); // 要在删除 <script> 之前
  normalizeCodeBlocks(doc);
  fixImages(doc, base);
  fixLinks(doc, base);
}
