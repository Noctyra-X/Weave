import type {
  BookmarkMetaResult,
  BookmarkResult,
  ClipResult,
  Message,
  PreviewResult,
} from '../lib/types';
import { getSettings } from '../lib/settings';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const send = <T>(msg: Message) => chrome.runtime.sendMessage(msg) as Promise<T>;

const METHOD_LABEL: Record<string, string> = {
  readability: '正文',
  selection: '选中',
  body: '整页',
  wechat: '微信',
  zhihu: '知乎',
  'zhihu-zhuanlan': '知乎专栏',
  bilibili: 'B 站字幕',
  juejin: '掘金',
  csdn: 'CSDN',
  sspai: '少数派',
};

let tabId = 0;
let tabWindowId: number | undefined;
let tabUrl = '';
let tabTitle = '';
let tabFavIconUrl = '';
let thumbDataUrl = '';
let configured = false;
let titleEdited = false;
let clipReady = false;
let busy = false;
let existingCategory = '';

function setError(text: string) {
  const el = $('error');
  el.textContent = text;
  el.hidden = !text;
}

/** 在送入 DOMParser 之前剥离内联事件与脚本标签，避免 MV3 CSP 在解析阶段就报 violation */
function sanitizeHtmlBeforeParse(raw: string): string {
  return raw
    .replace(/<(script|style|iframe|object|embed|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<([a-z][a-z0-9:-]*)\b([^>]*)>/gi, (_full, tag: string, attrs: string) => {
      const cleaned = attrs
        .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/\s+style\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/\s+(?:href|src|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '');
      return `<${tag}${cleaned}>`;
    });
}

function renderHtml(container: HTMLElement, html: string) {
  const doc = new DOMParser().parseFromString(sanitizeHtmlBeforeParse(html), 'text/html');
  doc.querySelectorAll('script, style, iframe, object, embed, link, meta, form, template').forEach((n) => n.remove());
  for (const el of Array.from(doc.body.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'style' || /^\s*javascript:/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }
  doc.querySelectorAll('img').forEach((img) => {
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.setAttribute('loading', 'lazy');
  });
  doc.querySelectorAll('a').forEach((a) => a.setAttribute('target', '_blank'));
  container.replaceChildren(...Array.from(doc.body.childNodes));
  container.scrollTop = 0;
}

function showPreviewTab(which: 'rendered' | 'source') {
  $('preview-rendered').hidden = which !== 'rendered';
  $('preview-source').hidden = which !== 'source';
  $('tab-rendered').classList.toggle('active', which === 'rendered');
  $('tab-source').classList.toggle('active', which === 'source');
}

function renderEmptyPreview(text: string) {
  const box = document.createElement('div');
  box.className = 'empty';
  box.textContent = text;
  $('preview-rendered').replaceChildren(box);
}

function renderSiteIcon(favIconUrl?: string) {
  if (!favIconUrl || !/^https?:\/\//i.test(favIconUrl)) return;
  const box = $('bm-icon-box');
  const img = document.createElement('img');
  img.src = favIconUrl;
  img.alt = '';
  img.onerror = () => img.remove();
  img.onload = () => box.replaceChildren(img);
}

function renderClipPreview(p: PreviewResult) {
  const clipBtn = $<HTMLButtonElement>('btn-clip');
  if (!p.ok) {
    clipReady = false;
    clipBtn.disabled = true;
    $('clip-stats').textContent = '当前页不支持正文提取';
    renderEmptyPreview(p.error || '无法读取这个页面');
    return;
  }

  clipReady = true;
  clipBtn.disabled = !configured;

  if (p.html && p.length) renderHtml($('preview-rendered'), p.html);
  else renderEmptyPreview('未提取到正文内容');
  $('preview-source').textContent = p.markdown || '';

  const parts: string[] = [];
  const m = METHOD_LABEL[p.method || ''] || p.method || '';
  if (m) parts.push(m);
  parts.push(`${(p.length ?? 0).toLocaleString()} 字`);
  if (p.images) parts.push(`${p.images} 图`);
  $('clip-stats').textContent = parts.join(' · ');
  $('selection-row').hidden = !p.hasSelection;
}

const DEFAULT_POPUP_HEIGHT = 560;
const MIN_POPUP_HEIGHT = 460;
const MAX_POPUP_HEIGHT = 600;

function applyPopupHeight(h: number) {
  const clamped = Math.max(MIN_POPUP_HEIGHT, Math.min(MAX_POPUP_HEIGHT, Math.round(h)));
  document.documentElement.style.height = `${clamped}px`;
  document.body.style.height = `${clamped}px`;
  return clamped;
}

function initPopupResize() {
  const handle = $('resize-handle');
  const expandBtn = $('btn-expand-preview');
  let savedHeight = DEFAULT_POPUP_HEIGHT;
  let expanded = false;

  const setExpanded = (next: boolean) => {
    expanded = next;
    document.documentElement.classList.toggle('is-preview-expanded', next);
    document.body.classList.toggle('is-preview-expanded', next);
    expandBtn.classList.toggle('active', next);
    expandBtn.title = next ? '收起预览（恢复默认）' : '展开正文预览';
  };

  expandBtn.addEventListener('click', () => setExpanded(!expanded));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && expanded) {
      e.preventDefault();
      setExpanded(false);
    }
  });

  // 底部把手拖拽调高（Chrome 扩展弹窗最高 600px），双击恢复默认 560px
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (expanded) setExpanded(false);
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('is-resizing');
    const startY = e.clientY;
    const startH = document.body.getBoundingClientRect().height || savedHeight;

    const onMove = (ev: PointerEvent) => {
      savedHeight = applyPopupHeight(startH + (ev.clientY - startY));
    };
    const onUp = () => {
      document.body.classList.remove('is-resizing');
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  });

  handle.addEventListener('dblclick', () => {
    if (expanded) setExpanded(false);
    savedHeight = applyPopupHeight(DEFAULT_POPUP_HEIGHT);
  });
}

function showDone(title: string, pathText: string, closeDelay: number) {
  $('setup-wrap').hidden = true;
  $('panel-main').hidden = true;
  $('resize-handle').hidden = true;
  $('done').hidden = false;
  $('done-title').textContent = title;
  $('done-path').textContent = pathText;
  setTimeout(() => window.close(), closeDelay);
}

async function doClipSave(selectionOnly: HTMLInputElement) {
  const clipBtn = $<HTMLButtonElement>('btn-clip');
  const bmBtn = $<HTMLButtonElement>('btn-bookmark');
  if (busy || clipBtn.disabled || !clipReady) return;
  busy = true;
  clipBtn.disabled = true;
  bmBtn.disabled = true;
  $('btn-clip-label').textContent = '剪藏中…';
  setError('');

  const result = await send<ClipResult>({
    type: 'clip',
    tabId,
    request: {
      title: titleEdited ? $<HTMLInputElement>('title').value : undefined,
      thought: $<HTMLTextAreaElement>('note').value,
      selectionOnly: selectionOnly.checked,
    },
  });

  if (result.ok) {
    const extra = result.imagesFailed ? `\n${result.imagesFailed} 张图片下载失败，已保留原链接` : '';
    showDone('已存入收集箱', `${result.path || ''}${extra}`, result.imagesFailed ? 2400 : 1000);
  } else {
    busy = false;
    setError(result.error || '剪藏失败');
    clipBtn.disabled = false;
    bmBtn.disabled = !configured || !/^https?:\/\//i.test(tabUrl);
    $('btn-clip-label').textContent = '剪藏正文';
  }
}

async function doBookmarkSave() {
  const clipBtn = $<HTMLButtonElement>('btn-clip');
  const bmBtn = $<HTMLButtonElement>('btn-bookmark');
  if (busy || bmBtn.disabled) return;
  const url = tabUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    setError('当前页面不是可收藏的 http/https 网址');
    return;
  }
  busy = true;
  bmBtn.disabled = true;
  clipBtn.disabled = true;
  const prevLabel = $('btn-bookmark-label').textContent || '收藏网址';
  $('btn-bookmark-label').textContent = '收藏中…';
  setError('');

  const res = await send<BookmarkResult>({
    type: 'bookmark-save',
    tabId,
    windowId: tabWindowId,
    request: {
      url,
      title: $<HTMLInputElement>('title').value.trim() || tabTitle || url,
      category: existingCategory,
      note: $<HTMLTextAreaElement>('note').value.trim(),
      ...(tabFavIconUrl && /^https?:\/\//i.test(tabFavIconUrl) ? { icon: tabFavIconUrl } : {}),
      ...(thumbDataUrl ? { coverDataUrl: thumbDataUrl } : {}),
    },
  });

  if (res.ok) {
    showDone(
      res.updated ? '已更新收藏' : '已收藏网址',
      `${res.category || ''} · ${res.path || ''}`,
      950,
    );
  } else {
    busy = false;
    setError(res.error || '收藏失败');
    bmBtn.disabled = false;
    clipBtn.disabled = !configured || !clipReady;
    $('btn-bookmark-label').textContent = prevLabel;
  }
}

async function main() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const openOptions = (e: Event) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
    window.close();
  };
  $('open-options').addEventListener('click', openOptions);
  $('setup-link').addEventListener('click', openOptions);

  const settings = await getSettings();
  configured = !!settings.apiKey;
  $('setup-wrap').hidden = configured;

  tabUrl = tab?.url || '';
  tabTitle = tab?.title || '';
  tabWindowId = tab?.windowId;
  tabFavIconUrl = tab?.favIconUrl || '';

  const isHttp = /^https?:\/\//i.test(tabUrl);
  $<HTMLButtonElement>('btn-bookmark').disabled = !configured || !isHttp;
  $<HTMLButtonElement>('btn-clip').disabled = true;

  $<HTMLInputElement>('title').value = tabTitle;
  $('site-url').textContent = tabUrl || '当前页面不支持收藏';
  renderSiteIcon(tabFavIconUrl);

  $('title').addEventListener('input', () => (titleEdited = true));
  $('tab-rendered').addEventListener('click', () => showPreviewTab('rendered'));
  $('tab-source').addEventListener('click', () => showPreviewTab('source'));
  initPopupResize();

  const selectionOnly = $<HTMLInputElement>('selection-only');
  selectionOnly.addEventListener('change', async () => {
    renderClipPreview(await send<PreviewResult>({ type: 'preview', tabId, selectionOnly: selectionOnly.checked }));
  });

  $('btn-clip').addEventListener('click', () => void doClipSave(selectionOnly));
  $('btn-bookmark').addEventListener('click', () => void doBookmarkSave());

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      void doBookmarkSave();
    }
  });

  // 1) 静默捕获当前页 16:9 首屏缩略图
  if (isHttp) {
    void send<{ dataUrl?: string | null }>({ type: 'bookmark-thumb', windowId: tabWindowId }).then((res) => {
      if (res?.dataUrl) {
        thumbDataUrl = res.dataUrl;
        $<HTMLImageElement>('bm-thumb').src = res.dataUrl;
        $('bm-thumb-wrap').hidden = false;
      }
    });
  }

  // 2) 静默查重（若已收藏则保留原分类与备注）
  if (configured && isHttp) {
    void send<BookmarkMetaResult>({ type: 'bookmark-meta', url: tabUrl }).then((meta) => {
      if (meta?.existing) {
        $('bm-dup').hidden = false;
        $('btn-bookmark-label').textContent = '更新收藏';
        existingCategory = meta.existing.category || '';
        if (!$<HTMLTextAreaElement>('note').value && meta.existing.note) {
          $<HTMLTextAreaElement>('note').value = meta.existing.note;
        }
      }
    });
  }

  // 3) 静默在后台解析正文（不阻塞秒速收藏）
  if (!tab?.id) {
    renderClipPreview({ ok: false, error: '找不到当前标签页' });
    return;
  }
  tabId = tab.id;
  const first = await send<PreviewResult>({ type: 'preview', tabId, selectionOnly: true });
  if (first.ok && first.hasSelection) selectionOnly.checked = true;
  renderClipPreview(first);
}

main();
