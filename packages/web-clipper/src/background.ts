import type { ClipData, ClipRequest, ClipResult, ExtractOptions, Message, PreviewResult, Settings } from './lib/types';
import { getSettings } from './lib/settings';
import { VaultClient } from './lib/vault';
import { saveClip } from './lib/clip';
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
    chrome.contextMenus.create({ id: 'clip-page', title: '剪藏此页', contexts: ['page', 'image', 'link'] });
    chrome.contextMenus.create({ id: 'clip-selection', title: '剪藏选中内容', contexts: ['selection'] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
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
      case 'test-connection':
        return testConnection(msg.settings);
    }
  })().then(sendResponse);
  return true; // 异步响应
});
