import type { ClipResult, Message, PreviewResult } from '../lib/types';
import { getSettings } from '../lib/settings';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const send = <T>(msg: Message) => chrome.runtime.sendMessage(msg) as Promise<T>;

const METHOD_LABEL: Record<string, string> = {
  readability: '通用',
  selection: '选中内容',
  body: '整页',
  wechat: '微信公众号',
  zhihu: '知乎',
  'zhihu-zhuanlan': '知乎专栏',
  bilibili: 'B 站字幕',
  juejin: '掘金',
  csdn: 'CSDN',
  sspai: '少数派',
};

let tabId = 0;
let titleEdited = false;
let configured = false;

function showError(text: string) {
  const el = $('error');
  el.textContent = text;
  el.hidden = !text;
}

/** 把正文 HTML 安全地放进小窗：去掉脚本、事件属性；图片不带 Referer（绕开防盗链） */
function renderHtml(container: HTMLElement, html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style, iframe, object, embed, link, meta, form').forEach((n) => n.remove());
  for (const el of Array.from(doc.body.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith('on') || attr.name === 'style' || /^\s*javascript:/i.test(attr.value)) el.removeAttribute(attr.name);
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

function showTab(which: 'rendered' | 'source') {
  $('preview-rendered').hidden = which !== 'rendered';
  $('preview-source').hidden = which !== 'source';
  $('tab-rendered').classList.toggle('active', which === 'rendered');
  $('tab-source').classList.toggle('active', which === 'source');
}

function chip(text: string) {
  const s = document.createElement('span');
  s.className = 'chip';
  s.textContent = text;
  return s;
}

function render(p: PreviewResult) {
  $('loading').hidden = true;
  $('form').hidden = false;
  if (!p.ok) {
    showError(p.error || '提取失败');
    $('save').setAttribute('disabled', '');
    $('preview-rendered').innerHTML = '<div class="empty">无法读取这个页面</div>';
    return;
  }
  if (!titleEdited) $<HTMLInputElement>('title').value = p.title || '';

  if (p.html && p.length) renderHtml($('preview-rendered'), p.html);
  else $('preview-rendered').innerHTML = '<div class="empty">没有提取到正文</div>';
  $('preview-source').textContent = p.markdown || '';

  const chips = [METHOD_LABEL[p.method || ''] || p.method || '', `${p.length ?? 0} 字`];
  if (p.images) chips.push(`${p.images} 图`);
  $('chips').replaceChildren(...chips.filter(Boolean).map(chip));
  $('selection-row').hidden = !p.hasSelection;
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

  configured = !!(await getSettings()).apiKey;
  $('setup').hidden = configured;
  $<HTMLButtonElement>('save').disabled = !configured;

  if (!tab?.id) {
    render({ ok: false, error: '找不到当前标签页' });
    return;
  }
  tabId = tab.id;

  $('title').addEventListener('input', () => (titleEdited = true));
  $('tab-rendered').addEventListener('click', () => showTab('rendered'));
  $('tab-source').addEventListener('click', () => showTab('source'));

  const selectionOnly = $<HTMLInputElement>('selection-only');
  selectionOnly.addEventListener('change', async () => {
    render(await send<PreviewResult>({ type: 'preview', tabId, selectionOnly: selectionOnly.checked }));
  });

  const save = $<HTMLButtonElement>('save');
  save.addEventListener('click', async () => {
    save.disabled = true;
    save.textContent = '保存中…';
    showError('');
    const result = await send<ClipResult>({
      type: 'clip',
      tabId,
      request: {
        title: $<HTMLInputElement>('title').value,
        thought: $<HTMLTextAreaElement>('thought').value,
        selectionOnly: selectionOnly.checked,
      },
    });
    if (result.ok) {
      $('form').hidden = true;
      $('done').hidden = false;
      $('done-path').textContent = result.path + (result.imagesFailed ? `\n${result.imagesFailed} 张图片下载失败，保留了原链接` : '');
      setTimeout(() => window.close(), result.imagesFailed ? 2500 : 1200);
    } else {
      showError(result.error || '保存失败');
      save.disabled = false;
      save.textContent = '保存';
    }
  });

  // 有选中内容时默认只保存选中的部分
  const first = await send<PreviewResult>({ type: 'preview', tabId, selectionOnly: true });
  if (first.ok && first.hasSelection) selectionOnly.checked = true;
  render(first);
  if (first.ok) $<HTMLTextAreaElement>('thought').focus();
}

main();
