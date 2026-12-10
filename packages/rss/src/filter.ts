import fs from 'node:fs';
import path from 'node:path';
import type { CandidateItem, RssRawItem, RssUserState, SeenStore } from './types';
import { itemKey } from './source';
import { loadVaultConfig } from './vault-meta';

/** 与 scripts/vault-index.mjs 一致的 URL 规范化：去 www、末尾斜杠与跟踪参数 */
export function normUrl(u: string): string {
  if (!u || !/^https?:\/\//i.test(u)) return '';
  try {
    const url = new URL(u);
    for (const k of [...url.searchParams.keys()]) {
      if (/^(utm_|spm|from|share|ref|fbclid|gclid)/i.test(k)) url.searchParams.delete(k);
    }
    return (url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/$/, '') + (url.search || '')).toLowerCase();
  } catch {
    return '';
  }
}

function walkMdFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMdFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

/** 扫描 Vault（Inbox / Workbench / Notes 及其所有子目录）里所有已有的 source 链接 */
export function collectVaultSourceUrls(vaultDir: string): Set<string> {
  const cfg = loadVaultConfig(vaultDir);
  const urls = new Set<string>();
  for (const folder of [cfg.inbox_folder, cfg.workbench_folder, cfg.notes_folder]) {
    for (const filePath of walkMdFiles(path.join(vaultDir, ...folder.split('/')))) {
      const text = fs.readFileSync(filePath, 'utf8');
      if (!text.startsWith('---')) continue;
      const end = text.indexOf('\n---', 3);
      if (end === -1) continue;
      const m = text.slice(0, end).match(/^source:\s*(.+)$/m);
      if (!m) continue;
      const raw = m[1].trim().replace(/^["']|["']$/g, '');
      const n = normUrl(raw);
      if (n) urls.add(n);
    }
  }
  return urls;
}

export function loadSeen(seenPath: string): SeenStore {
  if (!fs.existsSync(seenPath)) return { version: 1, items: {} };
  try {
    const data = JSON.parse(fs.readFileSync(seenPath, 'utf8')) as Partial<SeenStore>;
    return { version: 1, items: data.items || {} };
  } catch {
    return { version: 1, items: {} };
  }
}

export function saveSeen(seenPath: string, store: SeenStore): void {
  fs.mkdirSync(path.dirname(seenPath), { recursive: true });
  fs.writeFileSync(seenPath, JSON.stringify(store, null, 2), 'utf8');
}

export function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function itemTimestamp(it: RssRawItem): number {
  if (it.pubDate) {
    const t = Date.parse(it.pubDate);
    if (!Number.isNaN(t)) return t;
  }
  return it.firstSeenMs || 0;
}

function formatDay(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export interface FilterOptions {
  vaultUrls: Set<string>;
  seen: SeenStore;
  maxAgeDays?: number;
  limit?: number;
  feedFilter?: string;
  nowMs?: number;
}

export function buildCandidates(
  items: RssRawItem[],
  states: Record<string, RssUserState>,
  opts: FilterOptions,
): { candidates: CandidateItem[]; stats: { total: number; skippedReadOrSaved: number; skippedSeen: number; skippedInVault: number; skippedTooOld: number } } {
  const maxAgeDays = opts.maxAgeDays ?? 7;
  const limit = opts.limit ?? 50;
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = maxAgeDays > 0 ? nowMs - maxAgeDays * 86400 * 1000 : 0;
  const feedNeedle = (opts.feedFilter || '').trim().toLowerCase();

  const seenUrls = new Set<string>();
  for (const entry of Object.values(opts.seen.items)) {
    const n = normUrl(entry.url);
    if (n) seenUrls.add(n);
  }

  const batchKeys = new Set<string>();
  const batchUrls = new Set<string>();
  const candidates: CandidateItem[] = [];
  const stats = { total: items.length, skippedReadOrSaved: 0, skippedSeen: 0, skippedInVault: 0, skippedTooOld: 0 };

  for (const raw of items) {
    if (feedNeedle && !raw.feedTitle.toLowerCase().includes(feedNeedle) && !(raw.folder || '').toLowerCase().includes(feedNeedle)) {
      continue;
    }
    const key = itemKey(raw.feedId, raw.guid);
    const nUrl = normUrl(raw.link);

    // 批内去重（例如本地分片与 --refresh 合并时）
    if (batchKeys.has(key) || (nUrl && batchUrls.has(nUrl))) continue;
    batchKeys.add(key);
    if (nUrl) batchUrls.add(nUrl);

    // RSS Dashboard 里已读或已保存的跳过
    const st = states[key];
    if (st?.read || st?.saved) {
      stats.skippedReadOrSaved++;
      continue;
    }
    // 以前筛过的跳过
    if (opts.seen.items[key] || (nUrl && seenUrls.has(nUrl))) {
      stats.skippedSeen++;
      continue;
    }
    // Vault 里已经存在同 URL 的跳过（例如浏览器剪藏过）
    if (nUrl && opts.vaultUrls.has(nUrl)) {
      stats.skippedInVault++;
      continue;
    }
    // 超过时间窗口的跳过
    const ts = itemTimestamp(raw);
    if (cutoff && ts && ts < cutoff) {
      stats.skippedTooOld++;
      continue;
    }

    const snippetSrc = raw.summary || raw.description || raw.content || '';
    candidates.push({
      key,
      feed: raw.feedTitle,
      folder: raw.folder,
      title: raw.title,
      link: raw.link,
      author: raw.author || '',
      published: formatDay(ts),
      snippet: stripHtml(snippetSrc).slice(0, 240),
      mediaType: raw.mediaType,
      raw,
      normUrl: nUrl,
      timestampMs: ts,
    });
  }

  candidates.sort((a, b) => b.timestampMs - a.timestampMs);
  return { candidates: candidates.slice(0, limit), stats };
}
