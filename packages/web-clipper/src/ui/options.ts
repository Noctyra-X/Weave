import { getSettings, saveSettings } from '../lib/settings';
import { DEFAULT_SETTINGS, type Message, type Settings } from '../lib/types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const TEXT_FIELDS = ['apiUrl', 'apiKey', 'inboxFolder', 'attachmentsFolder', 'clipsFolder', 'bookmarksFile'] as const;
const CHECK_FIELDS = ['downloadImages', 'saveOriginal'] as const;

function setStatus(text: string, kind: 'ok' | 'err' | 'info') {
  const el = $('status');
  el.textContent = text;
  el.className = `banner ${kind}`;
  el.hidden = !text;
}

function readForm(): Settings {
  const s = { ...DEFAULT_SETTINGS };
  for (const k of TEXT_FIELDS) {
    const v = $<HTMLInputElement>(k).value.trim();
    s[k] = k === 'apiKey' ? v : v.replace(/^\/+|\/+$/g, '') || DEFAULT_SETTINGS[k];
  }
  s.apiUrl = s.apiUrl.replace(/\/+$/, '');
  for (const k of CHECK_FIELDS) s[k] = $<HTMLInputElement>(k).checked;
  return s;
}

function fillForm(s: Settings) {
  for (const k of TEXT_FIELDS) $<HTMLInputElement>(k).value = s[k];
  for (const k of CHECK_FIELDS) $<HTMLInputElement>(k).checked = s[k];
}

let savedTimer = 0;
async function autoSave() {
  await saveSettings(readForm());
  const el = $('saved');
  el.classList.add('show');
  clearTimeout(savedTimer);
  savedTimer = window.setTimeout(() => el.classList.remove('show'), 1200);
}

async function main() {
  fillForm(await getSettings());

  // 改动后自动保存
  for (const k of TEXT_FIELDS) $(k).addEventListener('change', autoSave);
  for (const k of CHECK_FIELDS) $(k).addEventListener('change', autoSave);

  $('toggle-key').addEventListener('click', () => {
    const input = $<HTMLInputElement>('apiKey');
    input.type = input.type === 'password' ? 'text' : 'password';
  });

  $('shortcuts').addEventListener('click', () => {
    const isEdge = navigator.userAgent.includes('Edg/');
    chrome.tabs.create({ url: isEdge ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts' });
  });

  $('test').addEventListener('click', async () => {
    const s = readForm();
    await saveSettings(s);
    setStatus('连接中…', 'info');
    const res = (await chrome.runtime.sendMessage({ type: 'test-connection', settings: s } satisfies Message)) as {
      ok: boolean;
      message: string;
    };
    setStatus(res.message, res.ok ? 'ok' : 'err');
  });
}

main();
