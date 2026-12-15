import type { BookmarkEntry, BookmarkRequest, BookmarkResult, Settings } from './types';
import type { VaultClient } from './vault';

export const UNCLASSIFIED_BOOKMARK_CATEGORY = '待分类';
export const DEFAULT_BOOKMARK_CATEGORIES = ['AI', '工具', '设计', '学习', '灵感'];

function localDate(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function normalizeBookmarkUrl(url: string): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const cleanPath = u.pathname.replace(/\/+$/, '') || '';
    return `${u.protocol}//${u.host.toLowerCase()}${cleanPath}${u.search}${u.hash}`;
  } catch {
    return raw.replace(/\/+$/, '');
  }
}

function escapeLinkTitle(title: string): string {
  return String(title || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\[/g, '【')
    .replace(/\]/g, '】')
    .trim();
}

function cleanNote(note: string): string {
  return String(note || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/`/g, "'")
    .trim();
}

function encodeMetaValue(v: string): string {
  return encodeURI(v.trim()).replace(/-->/g, '%2D%2D%3E');
}

function decodeMetaValue(v: string): string {
  try {
    return decodeURI(v.trim());
  } catch {
    return v.trim();
  }
}

function parseMetaComment(raw: string): { cover: string; icon: string } {
  let cover = '';
  let icon = '';
  for (const part of raw.trim().split(/\s+/)) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).toLowerCase();
    const val = decodeMetaValue(part.slice(eq + 1));
    if (key === 'cover') cover = val;
    else if (key === 'icon') icon = val;
  }
  return { cover, icon };
}

/**
 * 解析纯 Markdown 网址收藏文件（Assets/Plans/Bookmarks.md）：
 *   ## 分类名
 *   - [标题](https://example.com) — 简短备注 `2026-12-15` <!-- bm:cover=... icon=... -->
 */
export function parseBookmarksMarkdown(md: string): BookmarkEntry[] {
  const raw = String(md || '').replace(/\r\n/g, '\n');
  const body = raw.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const lines = body.split('\n');

  let currentCat = '未分类';
  const items: BookmarkEntry[] = [];

  for (const line of lines) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      currentCat = h[1].trim() || '未分类';
      continue;
    }

    const m = line.match(/^-\s+\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)(.*)$/i);
    if (!m) continue;

    const title = m[1].trim();
    const url = m[2].trim();
    let rest = (m[3] || '').trim();
    let added = '';
    let cover = '';
    let icon = '';

    const metaMatch = rest.match(/\s*<!--\s*bm:([^>]+?)\s*-->\s*$/i);
    if (metaMatch) {
      const parsed = parseMetaComment(metaMatch[1]);
      cover = parsed.cover;
      icon = parsed.icon;
      rest = rest.slice(0, metaMatch.index).trim();
    }

    const dateMatch = rest.match(/`(\d{4}-\d{2}-\d{2})`\s*$/);
    if (dateMatch) {
      added = dateMatch[1];
      rest = rest.slice(0, dateMatch.index).trim();
    }

    const note = rest.replace(/^(?:—|--|-|:|：)\s*/, '').trim();
    items.push({
      title,
      url,
      category: currentCat,
      note,
      added,
      ...(cover ? { cover } : {}),
      ...(icon ? { icon } : {}),
    });
  }

  return items;
}

export function serializeBookmarksMarkdown(items: BookmarkEntry[], today: string = localDate()): string {
  const header = `---\ntype: bookmarks\nupdated: ${today}\n---\n`;
  if (items.length === 0) return `${header}\n`;

  const groups = new Map<string, BookmarkEntry[]>();
  for (const item of items) {
    const cat = item.category.trim() || '未分类';
    const list = groups.get(cat) || [];
    list.push(item);
    groups.set(cat, list);
  }

  const sections: string[] = [];
  for (const [cat, list] of groups.entries()) {
    const rows = list.map((it) => {
      const title = escapeLinkTitle(it.title) || it.url;
      const note = cleanNote(it.note);
      const dateStr = it.added || today;
      const notePart = note ? ` — ${note}` : '';
      const metaParts: string[] = [];
      if (it.cover && it.cover.trim()) metaParts.push(`cover=${encodeMetaValue(it.cover)}`);
      if (it.icon && it.icon.trim()) metaParts.push(`icon=${encodeMetaValue(it.icon)}`);
      const metaPart = metaParts.length ? ` <!-- bm:${metaParts.join(' ')} -->` : '';
      return `- [${title}](${it.url.trim()})${notePart} \`${dateStr}\`${metaPart}`;
    });
    sections.push(`## ${cat}\n${rows.join('\n')}`);
  }

  return `${header}\n${sections.join('\n\n')}\n`;
}

export function upsertBookmarkMarkdown(
  existingMd: string,
  req: BookmarkRequest,
  today: string = localDate(),
): { markdown: string; updated: boolean; item: BookmarkEntry } {
  const url = String(req.url || '').trim();
  const norm = normalizeBookmarkUrl(url);
  const category = String(req.category || '').trim() || UNCLASSIFIED_BOOKMARK_CATEGORY;
  const title = escapeLinkTitle(req.title || '') || url;
  const note = cleanNote(req.note || '');

  const items = parseBookmarksMarkdown(existingMd);
  const idx = items.findIndex((it) => normalizeBookmarkUrl(it.url) === norm);
  const existingItem = idx >= 0 ? items[idx] : null;

  const cover = req.cover !== undefined ? req.cover.trim() : existingItem?.cover || '';
  const icon = req.icon !== undefined ? req.icon.trim() : existingItem?.icon || '';

  const nextItem: BookmarkEntry = {
    title,
    url,
    category,
    note,
    added: today,
    ...(cover ? { cover } : {}),
    ...(icon ? { icon } : {}),
  };

  let updated = false;
  if (idx >= 0) {
    updated = true;
    items.splice(idx, 1);
  }
  items.unshift(nextItem);

  return {
    markdown: serializeBookmarksMarkdown(items, today),
    updated,
    item: nextItem,
  };
}

export function collectCategories(items: BookmarkEntry[]): string[] {
  const seen = new Set<string>([UNCLASSIFIED_BOOKMARK_CATEGORY, '未分类']);
  const out: string[] = [];
  for (const it of items) {
    const c = it.category.trim();
    if (c && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  for (const c of DEFAULT_BOOKMARK_CATEGORIES) {
    if (!seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  return out;
}

export async function saveBookmarkToVault(
  req: BookmarkRequest,
  settings: Settings,
  client: VaultClient,
  today: string = localDate(),
): Promise<BookmarkResult> {
  const url = String(req.url || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, error: '当前页面不是可收藏的 http/https 网址' };
  }
  const filePath = (settings.bookmarksFile || 'Assets/Plans/Bookmarks.md').replace(/^\/+|\/+$/g, '');
  const existing = (await client.getText(filePath)) || '';
  const { markdown, updated, item } = upsertBookmarkMarkdown(existing, req, today);
  await client.putText(filePath, markdown);
  return {
    ok: true,
    path: filePath,
    updated,
    title: item.title,
    category: item.category,
  };
}
