import type {
  BookmarkMetaResult,
  BookmarkRequest,
  BookmarkResult,
  ClipData,
  ClipRequest,
  ClipResult,
  ExtractOptions,
  Message,
  PreviewResult,
  Settings,
} from './lib/types';
import { getSettings } from './lib/settings';
import { VaultClient } from './lib/vault';
import { saveClip } from './lib/clip';
import {
  collectCategories,
  DEFAULT_BOOKMARK_CATEGORIES,
  normalizeBookmarkUrl,
  parseBookmarksMarkdown,
  saveBookmarkToVault,
} from './lib/bookmarks';
import { replaceImagePlaceholders } from './lib/images';
import { fetchBilibiliClip, parseBilibiliUrl } from './lib/bilibili';

// ---------- 注入内容脚本并提取 ----------

async function ensureContentScript(tabId: number): Promise<void> {
  const [{ result: ready } = { result: false }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => typeof window.__weaveExtract === 'function',
  });
  if (!ready) await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}

async function extract(tabId: number, opts: ExtractOptions): Promise<ClipData> {
  // B 站视频页（非选中模式）：直接复用浏览器登录态拉取 AI / CC 字幕
  if (!opts.selectionOnly) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.url && parseBilibiliUrl(tab.url)) {
      return await fetchBilibiliClip(tab.url);
    }
  }
  await ensureContentScript(tabId);
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (o: ExtractOptions) => window.__weaveExtract!(o),
    args: [opts],
  });
  if (!res?.result) throw new Error('没能提取到页面内容');
  return res.result as ClipData;
}

async function hasSelection(tabId: number): Promise<boolean> {
  try {
    await ensureContentScript(tabId);
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: () => window.__weaveHasSelection!() });
    return !!res?.result;
  } catch {
    return false;
  }
}

function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/Cannot access|cannot be scripted|chrome:\/\/|extensions gallery|Missing host permission/i.test(msg)) {
    return '这个页面不允许扩展读取（浏览器内置页面、扩展商店等）';
  }
  return msg;
}

// ---------- 剪藏 ----------

async function clipTab(tabId: number, req: ClipRequest): Promise<ClipResult> {
  const settings = await getSettings();
  if (!settings.apiKey) return { ok: false, error: '还没连接 Obsidian，请在扩展设置里填写 API Key' };
  try {
    const clip = await extract(tabId, { selectionOnly: req.selectionOnly });
    const client = new VaultClient(settings.apiUrl, settings.apiKey);
    return await saveClip(clip, req, settings, { client });
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

async function preview(tabId: number, selectionOnly: boolean): Promise<PreviewResult> {
  try {
    const sel = await hasSelection(tabId);
    const clip = await extract(tabId, { selectionOnly: selectionOnly && sel });
    return {
      ok: true,
      title: clip.title,
      excerpt: clip.excerpt,
      length: clip.length,
      images: clip.images.length,
      hasSelection: sel,
      method: clip.method,
      html: clip.html,
      markdown: replaceImagePlaceholders(clip.markdown, clip.images, new Map()),
    };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

async function getBookmarkMeta(url: string): Promise<BookmarkMetaResult> {
  const settings = await getSettings();
  if (!settings.apiKey) {
    return { ok: false, categories: [...DEFAULT_BOOKMARK_CATEGORIES], existing: null };
  }
  try {
    const client = new VaultClient(settings.apiUrl, settings.apiKey);
    const filePath = (settings.bookmarksFile || 'Assets/Plans/Bookmarks.md').replace(/^\/+|\/+$/g, '');
    const raw = (await client.getText(filePath)) || '';
    const items = parseBookmarksMarkdown(raw);
    const norm = normalizeBookmarkUrl(url);
    const existing = norm ? items.find((it) => normalizeBookmarkUrl(it.url) === norm) || null : null;
    return { ok: true, categories: collectCategories(items), existing };
  } catch {
    return { ok: false, categories: [...DEFAULT_BOOKMARK_CATEGORIES], existing: null };
  }
}

async function captureTabThumb(windowId?: number): Promise<string | null> {
  try {
    const rawDataUrl =
      windowId !== undefined
        ? await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 84 })
        : await chrome.tabs.captureVisibleTab({ format: 'jpeg', quality: 84 });
    if (!rawDataUrl) return null;

    // 统一裁切缩放为 640×360（16:9 首屏顶部居中），体积约 25~45KB
    const resp = await fetch(rawDataUrl);
    const blob = await resp.blob();
    const bmp = await createImageBitmap(blob);
    const targetW = 640;
    const targetH = 360;
    const targetRatio = targetW / targetH;
    const srcRatio = bmp.width / bmp.height;

    let sx = 0,
      sy = 0,
      sw = bmp.width,
      sh = bmp.height;
    if (srcRatio > targetRatio) {
      sw = Math.round(bmp.height * targetRatio);
      sx = Math.round((bmp.width - sw) / 2);
    } else {
      sh = Math.round(bmp.width / targetRatio);
      sy = 0; // 优先保留网页首屏顶部视觉区域
    }

    const canvas = new OffscreenCanvas(targetW, targetH);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bmp.close();
      return rawDataUrl;
    }
    ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, targetW, targetH);
    bmp.close();

    const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    const bytes = new Uint8Array(await outBlob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return `data:image/jpeg;base64,${btoa(bin)}`;
  } catch {
    return null;
  }
}

function dataUrlToBytes(dataUrl: string): Uint8Array | null {
  const m = dataUrl.match(/^data:image\/[a-z+.-]+;base64,(.+)$/i);
  if (!m) return null;
  const bin = atob(m[1]);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function makeBookmarkCoverPath(attachmentsFolder: string, now: Date = new Date()): string {
  const base = (attachmentsFolder || 'Assets/Attachments').replace(/^\/+|\/+$/g, '');
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = now.getFullYear();
  const m = pad(now.getMonth() + 1);
  const d = pad(now.getDate());
  const hh = pad(now.getHours());
  const mm = pad(now.getMinutes());
  const ss = pad(now.getSeconds());
  return `${base}/${y}-${m}/bm-${y}${m}${d}-${hh}${mm}${ss}.jpg`;
}

async function extractPageIcon(tabId?: number): Promise<string | undefined> {
  if (!tabId) return undefined;
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel*="icon"]')).filter(
          (el) => !el.rel.toLowerCase().includes('mask-icon'),
        );
        const score = (el: HTMLLinkElement) => {
          const r = el.rel.toLowerCase();
          if (r.includes('shortcut')) return 1;
          if (r.includes('apple-touch-icon')) return 3;
          if (el.getAttribute('sizes') || /\.svg(?:$|\?)/i.test(el.href)) return 4;
          return 2;
        };
        links.sort((a, b) => score(b) - score(a));
        for (const el of links) {
          if (el.href && /^https?:\/\//i.test(el.href)) return el.href;
        }
        return '';
      },
    });
    return typeof result === 'string' && /^https?:\/\//i.test(result) ? result : undefined;
  } catch {
    return undefined;
  }
}

async function saveBookmark(
  req: BookmarkRequest,
  opts: { tabId?: number; windowId?: number; captureIfMissing?: boolean } = {},
): Promise<BookmarkResult> {
  const settings = await getSettings();
  if (!settings.apiKey) return { ok: false, error: '还没连接 Obsidian，请在扩展设置里填写 API Key' };
  try {
    const client = new VaultClient(settings.apiUrl, settings.apiKey);
    let coverPath = req.cover;
    let iconUrl = req.icon;

    if (!iconUrl && opts.tabId) {
      iconUrl = await extractPageIcon(opts.tabId);
    }

    let thumbDataUrl = req.coverDataUrl || '';
    if (!coverPath && !thumbDataUrl && opts.captureIfMissing) {
      thumbDataUrl = (await captureTabThumb(opts.windowId)) || '';
    }
    if (!coverPath && thumbDataUrl) {
      const bytes = dataUrlToBytes(thumbDataUrl);
      if (bytes && bytes.byteLength > 200) {
        const dest = makeBookmarkCoverPath(settings.attachmentsFolder);
        try {
          await client.putBinary(dest, bytes.buffer as ArrayBuffer);
          coverPath = dest;
        } catch {
          // 封面写入失败不影响收藏主流程
        }
      }
    }

    return await saveBookmarkToVault(
      {
        ...req,
        ...(coverPath ? { cover: coverPath } : {}),
        ...(iconUrl ? { icon: iconUrl } : {}),
      },
      settings,
      client,
    );
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

async function testConnection(settings: Settings): Promise<{ ok: boolean; message: string }> {
  try {
    const client = new VaultClient(settings.apiUrl, settings.apiKey);
    await client.status();
    const inboxOk = await client.exists(`${settings.inboxFolder}/`).catch(() => false);
    return { ok: true, message: inboxOk ? '已连接' : `已连接（Vault 里还没有 ${settings.inboxFolder}/，首次保存时创建）` };
  } catch (e) {
    return { ok: false, message: friendlyError(e) };
  }
}

// ---------- 页面提示 ----------

function toast(tabId: number, result: ClipResult): void {
  const title = result.ok ? '已存入 Inbox' : '剪藏失败';
  const detail = result.ok
    ? `${result.title}${result.imagesFailed ? ` · ${result.imagesFailed} 张图片下载失败` : ''}`
    : result.error || '';
  chrome.scripting
    .executeScript({
      target: { tabId },
      args: [title, detail, result.ok],
      func: (heading: string, message: string, ok: boolean) => {
        const id = 'weave-clipper-toast';
        document.getElementById(id)?.remove();
        const host = document.createElement('div');
        host.id = id;
        const root = host.attachShadow({ mode: 'closed' });
        const color = ok ? '#16a34a' : '#dc2626';
        const icon = ok
          ? '<polyline points="20 6 9 17 4 12"/>'
          : '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>';
        root.innerHTML = `<style>
          .t{position:fixed;right:20px;bottom:20px;z-index:2147483647;display:flex;gap:10px;align-items:flex-start;
            max-width:340px;padding:12px 14px;border-radius:12px;background:#18181b;color:#f4f4f5;
            font:13px/1.5 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;
            box-shadow:0 8px 24px rgba(0,0,0,.25);opacity:0;transform:translateY(8px);transition:opacity .2s,transform .2s}
          .t.show{opacity:1;transform:none}
          .i{flex:none;width:20px;height:20px;border-radius:50%;background:${color};display:grid;place-items:center}
          .i svg{width:12px;height:12px}
          b{display:block;font-weight:600}
          span{display:block;color:#a1a1aa;font-size:12px;word-break:break-all}
        </style>
        <div class="t"><div class="i"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">${icon}</svg></div><div><b></b><span></span></div></div>`;
        const box = root.querySelector('.t') as HTMLDivElement;
        (root.querySelector('b') as HTMLElement).textContent = heading;
        (root.querySelector('span') as HTMLElement).textContent = message;
        document.documentElement.appendChild(host);
        requestAnimationFrame(() => box.classList.add('show'));
        setTimeout(() => {
          box.classList.remove('show');
          setTimeout(() => host.remove(), 300);
        }, ok ? 2500 : 6000);
      },
    })
    .catch(() => {
      // 页面不允许注入时，用图标角标提示
      chrome.action.setBadgeBackgroundColor({ color: result.ok ? '#16a34a' : '#dc2626' });
      chrome.action.setBadgeText({ text: result.ok ? '✓' : '!' });
      setTimeout(() => chrome.action.setBadgeText({ text: '' }), 4000);
    });
}

async function clipAndToast(tabId: number, req: ClipRequest) {
  const result = await clipTab(tabId, req);
  toast(tabId, result);
}

// ---------- 入口：快捷键、右键菜单、小窗消息 ----------

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'clip-page', title: '剪藏此页到 Inbox', contexts: ['page', 'image', 'link'] });
    chrome.contextMenus.create({ id: 'clip-selection', title: '剪藏选中内容', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'bookmark-page', title: '收藏此网址', contexts: ['page', 'link'] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === 'bookmark-page') {
    const isLink = Boolean(info.linkUrl);
    const url = info.linkUrl || tab.url || '';
    const title = isLink ? url : tab.title || url;
    const icon = !isLink && tab.favIconUrl && /^https?:\/\//i.test(tab.favIconUrl) ? tab.favIconUrl : undefined;
    void saveBookmark(
      { url, title, category: '', ...(icon ? { icon } : {}) },
      { tabId: isLink ? undefined : tab.id, windowId: tab.windowId, captureIfMissing: !isLink },
    ).then((res) => {
      toast(tab.id!, {
        ok: res.ok,
        title: res.ok ? `${res.updated ? '已更新收藏' : '已收藏网址'} · ${res.title}` : undefined,
        error: res.error,
      });
    });
    return;
  }
  clipAndToast(tab.id, { selectionOnly: info.menuItemId === 'clip-selection' });
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'clip-page' || !tab?.id) return;
  clipAndToast(tab.id, {});
});

chrome.runtime.onMessage.addListener((msg: Message, _sender, sendResponse) => {
  (async () => {
    switch (msg.type) {
      case 'preview':
        return preview(msg.tabId, !!msg.selectionOnly);
      case 'clip':
        return clipTab(msg.tabId, msg.request);
      case 'bookmark-meta':
        return getBookmarkMeta(msg.url);
      case 'bookmark-thumb':
        return { dataUrl: await captureTabThumb(msg.windowId) };
      case 'bookmark-save':
        return saveBookmark(msg.request, { tabId: msg.tabId, windowId: msg.windowId, captureIfMissing: true });
      case 'test-connection':
        return testConnection(msg.settings);
    }
  })().then(sendResponse);
  return true; // 异步响应
});
