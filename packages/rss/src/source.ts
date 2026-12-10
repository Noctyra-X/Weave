import fs from 'node:fs';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import type { RssFeedConfig, RssRawItem, RssUserState } from './types';

export interface LoadedDashboard {
  feeds: RssFeedConfig[];
  items: RssRawItem[];
  states: Record<string, RssUserState>;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  parseTagValue: false,
});

function pluginDir(vaultDir: string): string {
  return path.join(vaultDir, '.obsidian', 'plugins', 'rss-dashboard');
}

function asArray<T>(v: T | T[] | undefined | null): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function textOf(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    if (typeof obj['#text'] === 'string') return obj['#text'];
    if (typeof obj['#cdata'] === 'string') return obj['#cdata'];
  }
  return '';
}

function atomLink(linkField: unknown): string {
  const links = asArray(linkField);
  for (const l of links) {
    if (typeof l === 'string') return l;
    if (l && typeof l === 'object') {
      const o = l as Record<string, unknown>;
      const rel = String(o['@_rel'] || 'alternate');
      if (rel === 'alternate' && typeof o['@_href'] === 'string') return o['@_href'];
    }
  }
  for (const l of links) {
    if (l && typeof l === 'object' && typeof (l as Record<string, unknown>)['@_href'] === 'string') {
      return String((l as Record<string, unknown>)['@_href']);
    }
  }
  return '';
}

/** 生成与 RSS Dashboard 一致的文章唯一 key */
export function itemKey(feedId: string, guid: string): string {
  return `${feedId}:${guid}`;
}

/** 读取 RSS Dashboard 插件保存在本地的订阅配置、文章分片和已读状态（只读，不改任何插件文件） */
export function loadRssDashboard(vaultDir: string): LoadedDashboard {
  const dir = pluginDir(vaultDir);
  const dataFile = path.join(dir, 'data.json');
  if (!fs.existsSync(dataFile)) {
    throw new Error(`找不到 RSS Dashboard 数据文件：${dataFile}。请确认已在 Vault 中安装并启用 RSS Dashboard 插件`);
  }

  const data = JSON.parse(fs.readFileSync(dataFile, 'utf8')) as {
    feeds?: RssFeedConfig[];
    storageFolder?: string;
  };
  const feeds = data.feeds || [];
  const feedById = new Map(feeds.map((f) => [f.feedId, f]));

  // 读取用户状态（已读 / 星标 / 已保存）
  let states: Record<string, RssUserState> = {};
  const userStateFile = path.join(dir, 'data', 'user-state.json');
  if (fs.existsSync(userStateFile)) {
    try {
      const us = JSON.parse(fs.readFileSync(userStateFile, 'utf8')) as { states?: Record<string, RssUserState> };
      states = us.states || {};
    } catch {
      /* ignore corrupt/empty user-state */
    }
  }

  // 读取文章分片（vault-shards-v2）
  const items: RssRawItem[] = [];
  const shardsDir = data.storageFolder
    ? path.join(vaultDir, data.storageFolder)
    : path.join(dir, 'data', 'feeds');

  if (fs.existsSync(shardsDir)) {
    for (const file of fs.readdirSync(shardsDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const shard = JSON.parse(fs.readFileSync(path.join(shardsDir, file), 'utf8')) as {
          feedId?: string;
          feedUrl?: string;
          items?: Array<Partial<RssRawItem>>;
        };
        const feedId = shard.feedId || path.basename(file, '.json');
        const cfg = feedById.get(feedId);
        for (const it of shard.items || []) {
          const link = String(it.link || '').trim();
          const guid = String(it.guid || link || it.title || '').trim();
          if (!guid || !link) continue;
          items.push({
            feedId,
            feedTitle: String(it.feedTitle || cfg?.title || ''),
            feedUrl: String(it.feedUrl || shard.feedUrl || cfg?.url || ''),
            folder: cfg?.folder,
            guid,
            title: String(it.title || '').trim(),
            link,
            author: it.author ? String(it.author).trim() : '',
            pubDate: it.pubDate ? String(it.pubDate) : '',
            firstSeenMs: typeof it.firstSeenMs === 'number' ? it.firstSeenMs : undefined,
            summary: it.summary ? String(it.summary) : '',
            description: it.description ? String(it.description) : '',
            content: it.content ? String(it.content) : '',
            coverImage: it.coverImage ? String(it.coverImage) : '',
            image: it.image ? String(it.image) : '',
            mediaType: it.mediaType ? String(it.mediaType) : cfg?.mediaType,
          });
        }
      } catch {
        /* skip unreadable shard */
      }
    }
  }

  // 兼容旧版：文章直接存在 data.json 的 feed.items 里
  for (const cfg of feeds) {
    if (!cfg.items?.length) continue;
    for (const it of cfg.items) {
      const link = String(it.link || '').trim();
      const guid = String(it.guid || link || it.title || '').trim();
      if (!guid || !link) continue;
      items.push({
        ...it,
        feedId: cfg.feedId,
        feedTitle: it.feedTitle || cfg.title,
        feedUrl: it.feedUrl || cfg.url,
        folder: cfg.folder,
        guid,
        link,
      });
    }
  }

  return { feeds, items, states };
}

/** 解析 RSS 2.0 / Atom / JSON Feed 文本（用于 --refresh 无人值守直拉） */
export function parseFeedText(text: string, feed: Pick<RssFeedConfig, 'feedId' | 'title' | 'url' | 'folder' | 'mediaType'>): RssRawItem[] {
  const trimmed = text.trim();
  const now = Date.now();

  // JSON Feed (https://www.jsonfeed.org/)
  if (trimmed.startsWith('{')) {
    const jf = JSON.parse(trimmed) as {
      title?: string;
      items?: Array<{
        id?: string;
        url?: string;
        external_url?: string;
        title?: string;
        content_html?: string;
        content_text?: string;
        summary?: string;
        image?: string;
        date_published?: string;
        date_modified?: string;
        authors?: Array<{ name?: string }>;
        author?: { name?: string };
      }>;
    };
    const feedTitle = feed.title || jf.title || '';
    const out: RssRawItem[] = [];
    for (const it of jf.items || []) {
      const link = (it.url || it.external_url || '').trim();
      const guid = String(it.id || link).trim();
      if (!link || !guid) continue;
      const author = it.authors?.map((a) => a.name).filter(Boolean).join(', ') || it.author?.name || '';
      out.push({
        feedId: feed.feedId,
        feedTitle,
        feedUrl: feed.url,
        folder: feed.folder,
        guid,
        title: (it.title || '').trim(),
        link,
        author,
        pubDate: it.date_published || it.date_modified || '',
        firstSeenMs: now,
        summary: it.summary || '',
        description: it.content_text || it.summary || '',
        content: it.content_html || it.content_text || '',
        coverImage: it.image || '',
        mediaType: feed.mediaType,
      });
    }
    return out;
  }

  const parsed = xmlParser.parse(trimmed) as Record<string, unknown>;
  const out: RssRawItem[] = [];

  // RSS 2.0: <rss><channel><item>
  const rss = parsed.rss as Record<string, unknown> | undefined;
  const channel = (rss?.channel || (parsed['rdf:RDF'] as Record<string, unknown> | undefined)?.channel) as Record<string, unknown> | undefined;
  const rssItems = asArray<Record<string, unknown>>(
    (channel?.item || (parsed['rdf:RDF'] as Record<string, unknown> | undefined)?.item) as Record<string, unknown> | Record<string, unknown>[] | undefined,
  );
  if (rssItems.length) {
    const feedTitle = feed.title || textOf(channel?.title);
    for (const it of rssItems) {
      const link = textOf(it.link).trim();
      const guid = (textOf(it.guid) || link).trim();
      if (!link || !guid) continue;
      const content = textOf(it['content:encoded']) || textOf(it.content);
      const description = textOf(it.description);
      out.push({
        feedId: feed.feedId,
        feedTitle,
        feedUrl: feed.url,
        folder: feed.folder,
        guid,
        title: textOf(it.title).trim(),
        link,
        author: (textOf(it['dc:creator']) || textOf(it.author)).trim(),
        pubDate: textOf(it.pubDate) || textOf(it['dc:date']) || '',
        firstSeenMs: now,
        summary: '',
        description,
        content: content || description,
        mediaType: feed.mediaType,
      });
    }
    return out;
  }

  // Atom: <feed><entry>
  const atom = parsed.feed as Record<string, unknown> | undefined;
  const entries = asArray<Record<string, unknown>>(atom?.entry as Record<string, unknown> | Record<string, unknown>[] | undefined);
  if (entries.length) {
    const feedTitle = feed.title || textOf(atom?.title);
    for (const it of entries) {
      const link = atomLink(it.link).trim();
      const guid = (textOf(it.id) || link).trim();
      if (!link || !guid) continue;
      const authorObj = it.author as Record<string, unknown> | undefined;
      const author = typeof it.author === 'string' ? it.author : textOf(authorObj?.name);
      const content = textOf(it.content);
      const summary = textOf(it.summary);
      out.push({
        feedId: feed.feedId,
        feedTitle,
        feedUrl: feed.url,
        folder: feed.folder,
        guid,
        title: textOf(it.title).trim(),
        link,
        author: author.trim(),
        pubDate: textOf(it.published) || textOf(it.updated) || '',
        firstSeenMs: now,
        summary,
        description: summary || content,
        content: content || summary,
        mediaType: feed.mediaType,
      });
    }
  }
  return out;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export async function refreshFeeds(
  feeds: RssFeedConfig[],
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<{ items: RssRawItem[]; errors: Array<{ feed: string; error: string }> }> {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const fetchImpl = opts.fetchImpl || fetch.bind(globalThis);
  const active = feeds.filter((f) => f.url && !f.excludeFromRefresh);
  const items: RssRawItem[] = [];
  const errors: Array<{ feed: string; error: string }> = [];

  let next = 0;
  async function worker() {
    while (next < active.length) {
      const feed = active[next++];
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetchImpl(feed.url, {
          headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml, */*' },
          redirect: 'follow',
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        items.push(...parseFeedText(text, feed));
      } catch (e) {
        errors.push({ feed: feed.title || feed.url, error: e instanceof Error ? e.message : String(e) });
      } finally {
        clearTimeout(timer);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, active.length) }, worker));
  return { items, errors };
}
