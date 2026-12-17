import { Readability } from '@mozilla/readability';
import type { ClipData, ExtractOptions } from '../lib/types';
import { findRule, GENERIC_REMOVE, type SiteRule } from './rules';
import { absolutize, fixImages, fixLinks, normalizeCodeBlocks, normalizeMath, preprocess, removeAll } from './preprocess';
import { htmlToMarkdown } from './markdown';
import { FOCUS_ATTR } from './focus';

const MIN_ARTICLE_CHARS = 140;

function textOf(doc: Document, selectors: string[] | undefined): string {
  for (const sel of selectors || []) {
    const el = doc.querySelector(sel);
    if (!el) continue;
    const v = (el.tagName === 'META' ? el.getAttribute('content') : el.textContent) || '';
    const t = v.replace(/\s+/g, ' ').trim();
    if (t) return t;
  }
  return '';
}

function meta(doc: Document, ...names: string[]): string {
  for (const n of names) {
    const el = doc.querySelector(`meta[property="${n}"], meta[name="${n}"]`);
    const v = el?.getAttribute('content')?.trim();
    if (v) return v;
  }
  return '';
}

function cleanTitle(title: string, rule: SiteRule | undefined, siteName: string, headings: string[] = []): string {
  let t = title.replace(/\s+/g, ' ').trim();
  // 标题前面的消息计数，比如知乎的 "(46 封私信 / 52 条消息) "、X 的 "(3) "
  t = t.replace(/^[(（]\d+[^)）]{0,30}[)）]\s*/, '');
  if (rule?.titleSuffix) t = t.replace(rule.titleSuffix, '').trim();
  // 页面里有和"标题 - 后缀"前半段完全相同的 h1/h2：去掉后缀
  const m = t.match(/^(.{4,}?)\s+[-|_—–·]\s+[^-|_—–·]+$/);
  if (m && headings.includes(m[1].trim())) return m[1].trim();
  // 去掉 "标题 - 网站名" / "标题 | 网站名" 这类后缀
  const names = [siteName, 'MDN', '知乎', '掘金', '少数派', '博客园'].filter(Boolean);
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\s*(?:[-|_—–·]|::)\\s*(?:[^-|_—–]*\\s*[-|]\\s*)?${escaped}\\s*$`, 'i');
    const stripped = t.replace(re, '').trim();
    if (stripped && stripped.length >= 4) t = stripped;
  }
  return t;
}

function cleanAuthor(author: string): string {
  return author
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:作者|文|撰文|编辑)\s*[：:/|]|by\s)\s*/i, '')
    .trim()
    .slice(0, 60);
}

function countChars(text: string): number {
  return text.replace(/\s+/g, '').length;
}

interface ItemInfo {
  title: string;
  author: string;
  url: string;
}

/** 读取信息流里某一篇的标题、作者、链接 */
function readItem(item: Element, cfg: NonNullable<SiteRule['items']>, pageUrl: string): ItemInfo {
  let json: Record<string, unknown> = {};
  if (cfg.jsonAttr) {
    try {
      json = JSON.parse(item.getAttribute(cfg.jsonAttr) || '{}');
    } catch {
      /* ignore */
    }
  }
  const pick = (selectors: string[] | undefined, attr?: string) => {
    for (const sel of selectors || []) {
      const el = item.querySelector(sel);
      if (!el) continue;
      const v = (el.tagName === 'META' ? el.getAttribute('content') : attr ? el.getAttribute(attr) : el.textContent) || '';
      const t = v.replace(/\s+/g, ' ').trim();
      if (t) return t;
    }
    return '';
  };
  let link = pick(cfg.url, 'href');
  if (link) link = absolutize(link, pageUrl);
  return {
    title: String(json.title || '') || pick(cfg.title),
    author: String(json.authorName || '') || pick(cfg.author),
    url: link,
  };
}

/**
 * 从文档里提取正文。会克隆文档，不改动真实页面。
 * 在浏览器（内容脚本）和 Node（jsdom 测试）里都能跑。
 */
export function extractClip(liveDoc: Document, url: string, opts: ExtractOptions = {}): ClipData {
  const doc = liveDoc.cloneNode(true) as Document;
  const rule = findRule(url);
  const selectionOnly = !!(opts.selectionOnly && opts.selectionHtml && opts.selectionHtml.trim());

  // 元数据要在 Readability 改动文档之前取
  const ruleTitle = textOf(doc, rule?.title);
  const metaTitle = meta(doc, 'og:title', 'twitter:title');
  const ruleAuthor = textOf(doc, rule?.author);
  const metaAuthor = meta(doc, 'author', 'article:author', 'og:article:author');
  const siteName = meta(doc, 'og:site_name', 'application-name');
  const docTitle = doc.title;
  const headings = Array.from(doc.querySelectorAll('h1, h2'))
    .slice(0, 20)
    .map((h) => (h.textContent || '').replace(/\s+/g, ' ').trim());

  let contentEl: Element | null = null;
  let method = '';
  let readabilityTitle = '';
  let byline = '';
  let item_: ItemInfo | null = null;

  if (selectionOnly) {
    const container = doc.createElement('div');
    container.innerHTML = opts.selectionHtml!;
    normalizeMath(container);
    normalizeCodeBlocks(container);
    fixImages(container, url);
    fixLinks(container, url);
    contentEl = container;
    method = 'selection';
  } else {
    preprocess(doc, url);

    // 多篇文章的页面：取正在看的那一篇（focus.ts 在真实页面上做了标记）
    if (rule?.items) {
      const all = Array.from(doc.querySelectorAll(rule.items.selector));
      const item = doc.querySelector(`[${FOCUS_ATTR}]`) || (all.length === 1 ? all[0] : null);
      if (item) {
        const info = readItem(item, rule.items, url);
        const el = rule.items.content.map((sel) => item.querySelector(sel)).find((e) => e && countChars(e.textContent || '') >= 10);
        if (el) {
          contentEl = el;
          method = rule.name;
          item_ = info;
        }
      }
    }

    // 按 class 删除要在 Readability 之前做（Readability 会去掉 class）
    if (doc.body) {
      removeAll(doc.body, [...GENERIC_REMOVE, ...(rule?.remove || [])]);
      // 用内联样式隐藏的元素（弹出卡片、提示框等）
      doc.body.querySelectorAll('[style*="display:none"], [style*="display: none"]').forEach((n) => n.remove());
    }
    if (!contentEl && rule?.content) {
      for (const sel of rule.content) {
        const el = doc.querySelector(sel);
        if (el && countChars(el.textContent || '') >= 20) {
          contentEl = el;
          method = rule.name;
          break;
        }
      }
    }
    if (!contentEl) {
      const article = new Readability(doc.cloneNode(true) as Document, { charThreshold: 300, keepClasses: false }).parse();
      if (article?.content && countChars(article.textContent || '') >= MIN_ARTICLE_CHARS) {
        const container = doc.createElement('div');
        container.innerHTML = article.content;
        contentEl = container;
        method = 'readability';
        readabilityTitle = article.title || '';
        byline = article.byline || '';
      }
    }
    if (!contentEl) {
      contentEl = doc.body || doc.documentElement;
      method = 'body';
    }
  }

  removeAll(contentEl, [...GENERIC_REMOVE, ...(rule?.remove || [])]);
  // 隐藏元素
  contentEl.querySelectorAll('[hidden], [aria-hidden="true"]:not(img)').forEach((n) => {
    if (!n.querySelector('img')) n.remove();
  });
  // 清理残余脚本标签与内联事件（防止 MV3 扩展弹窗解析预览时触发 CSP 报错，也让归档原档更安全）
  contentEl.querySelectorAll('script, iframe, object, embed, template').forEach((n) => n.remove());
  for (const el of Array.from(contentEl.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || /^\s*javascript:/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }

  const html = contentEl.innerHTML;
  const { markdown, images } = htmlToMarkdown(html, url);
  const text = contentEl.textContent || '';

  let hostname = '';
  try {
    hostname = new URL(url).hostname;
  } catch {
    /* ignore */
  }

  return {
    url: item_?.url || url,
    title: cleanTitle(item_?.title || ruleTitle || readabilityTitle || metaTitle || docTitle || '', rule, siteName, headings),
    author: cleanAuthor(item_?.author || ruleAuthor || metaAuthor || byline),
    siteName: siteName || hostname,
    markdown,
    html,
    images,
    excerpt: text.replace(/\s+/g, ' ').trim().slice(0, 140),
    length: countChars(text),
    selectionOnly,
    method,
  };
}
