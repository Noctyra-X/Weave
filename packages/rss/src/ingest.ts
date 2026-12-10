import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { extractClip } from '../../web-clipper/src/content/extract';
import { preprocess, removeAll } from '../../web-clipper/src/content/preprocess';
import { GENERIC_REMOVE } from '../../web-clipper/src/content/rules';
import { htmlToMarkdown } from '../../web-clipper/src/content/markdown';
import { downloadImages, imageFileName, replaceImagePlaceholders, type DownloadOptions } from '../../web-clipper/src/lib/images';
import { fallbackName, localDate, localStamp, sanitizeFilename } from '../../web-clipper/src/lib/filename';
import { buildOriginalHtml, yamlString } from '../../web-clipper/src/lib/note';
import type { ClipData } from '../../web-clipper/src/lib/types';
import type { CandidateItem, IngestedItemResult, SelectedPlanItem } from './types';
import { stripHtml } from './filter';
import { loadVaultConfig, type VaultConfig } from './vault-meta';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TRUNCATION_RE = /(?:阅读全文|继续阅读|查看原文|查看全文|continue reading|read more|\[\.{3}\]|\[…\])\s*$/i;

export interface IngestOptions {
  vaultDir: string;
  legalTags?: Set<string>;
  downloadImages?: boolean;
  saveOriginal?: boolean;
  minRssChars?: number;
  fetchPage?: typeof fetch;
  download?: DownloadOptions;
  now?: Date;
  dryRun?: boolean;
}

function existsInNotes(vaultDir: string, notesFolder: string, fileName: string): boolean {
  const notesDir = path.join(vaultDir, ...notesFolder.split('/'));
  if (!fs.existsSync(notesDir)) return false;
  const stack = [notesDir];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name === fileName) return true;
    }
  }
  return false;
}

function uniqueNoteName(vaultDir: string, cfg: VaultConfig, base: string): string {
  for (let i = 1; i <= 50; i++) {
    const name = i === 1 ? base : `${base} (${i})`;
    if (fs.existsSync(path.join(vaultDir, ...cfg.inbox_folder.split('/'), `${name}.md`))) continue;
    if (existsInNotes(vaultDir, cfg.notes_folder, `${name}.md`)) continue;
    if (fs.existsSync(path.join(vaultDir, ...cfg.clips_folder.split('/'), `${name}.html`))) continue;
    return name;
  }
  throw new Error(`同名文件过多：${base}`);
}

/** 从 RSS 自带 HTML 生成 ClipData（走与 web-clipper 一致的预处理和 Markdown 转换） */
function clipFromRssHtml(candidate: CandidateItem): ClipData {
  const { raw } = candidate;
  const rawHtml = raw.content || raw.description || raw.summary || '';
  const dom = new JSDOM(`<!doctype html><html><body><article>${rawHtml}</article></body></html>`, { url: raw.link });
  const doc = dom.window.document;
  preprocess(doc, raw.link);
  const article = doc.querySelector('article')!;
  removeAll(article, GENERIC_REMOVE);
  const html = article.innerHTML;
  const { markdown, images } = htmlToMarkdown(html, raw.link);
  const text = article.textContent || '';
  return {
    url: raw.link,
    title: raw.title,
    author: raw.author || raw.feedTitle,
    siteName: raw.feedTitle,
    markdown,
    html,
    images,
    excerpt: text.replace(/\s+/g, ' ').trim().slice(0, 140),
    length: text.replace(/\s+/g, '').length,
    selectionOnly: false,
    method: 'rss',
  };
}

function looksTruncated(rssText: string, minChars: number): boolean {
  if (rssText.length < minChars) return true;
  return TRUNCATION_RE.test(rssText.slice(-40));
}

async function fetchWebClip(url: string, fetchImpl: typeof fetch): Promise<ClipData | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') || '';
    if (!type.includes('text/html') && !type.includes('application/xhtml')) return null;
    const html = await res.text();
    // 遇到验证码或安全验证页直接放弃，不做任何绕过
    if (/captcha|验证码|环境异常|安全验证|just a moment/i.test(html.slice(0, 5000)) && html.length < 25000) return null;
    const dom = new JSDOM(html, { url: res.url || url });
    return extractClip(dom.window.document, res.url || url);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildRssNote(input: {
  clip: ClipData;
  title: string;
  body: string;
  date: string;
  originalPath?: string;
  plan: SelectedPlanItem;
  legalTags?: Set<string>;
}): string {
  const { clip, title, body, date, originalPath, plan, legalTags } = input;
  const tags = (plan.tags || [])
    .map((t) => String(t).replace(/^#/, '').trim())
    .filter((t) => t && (!legalTags || legalTags.has(t)))
    .slice(0, 4);
  const summary = (plan.summary || '').trim().slice(0, 80);
  const aiRecommend = plan.ai_recommend === 'learn' || plan.ai_recommend === 'skip' ? plan.ai_recommend : '';
  const aiReason = (plan.ai_reason || '').trim().slice(0, 50);

  const fm = [
    '---',
    'type: source',
    'origin: rss',
    'status: inbox',
    `created: ${date}`,
    `updated: ${date}`,
    `tags: [${tags.join(', ')}]`,
    `summary: ${yamlString(summary)}`,
    `source: ${yamlString(clip.url)}`,
    `author: ${yamlString(clip.author || '')}`,
    `original: ${originalPath ? yamlString(`[[${originalPath}]]`) : '""'}`,
    'related: []',
    `ai_recommend: ${aiRecommend ? aiRecommend : '""'}`,
    `ai_reason: ${yamlString(aiReason)}`,
    '---',
  ].join('\n');

  const abstractLines = ['> [!abstract] AI 摘要'];
  if (summary) {
    abstractLines.push(`> ${summary}`);
    const bullets = (plan.highlights || []).map((h) => h.trim()).filter(Boolean);
    if (bullets.length) {
      abstractLines.push('>', '> 要点：');
      bullets.forEach((b, idx) => abstractLines.push(`> ${idx + 1}. ${b}`));
    }
  } else {
    abstractLines.push('> （待 AI 填写）');
  }

  return [
    fm,
    '',
    abstractLines.join('\n'),
    '',
    '## 我的笔记',
    '',
    '## 正文',
    '',
    body.trim(),
    '',
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

/** 将一条入选的 RSS 文章本地化并写入 vault/Inbox/（图片用 YYYYMMDD-HHmmss-01.ext，原档存 Assets/Attachments/Clips/） */
export async function ingestCandidate(
  candidate: CandidateItem,
  plan: SelectedPlanItem,
  opts: IngestOptions,
): Promise<IngestedItemResult> {
  const now = opts.now || new Date();
  const date = localDate(now);
  const imgStamp = localStamp(now);
  const minRssChars = opts.minRssChars ?? 600;
  const fetchPage = opts.fetchPage || fetch.bind(globalThis);

  try {
    const rssClip = clipFromRssHtml(candidate);
    const rssText = stripHtml(candidate.raw.content || candidate.raw.description || '');
    let clip = rssClip;
    let sourceMethod: 'rss-html' | 'web-fulltext' | 'rss-fallback' = 'rss-html';

    if (looksTruncated(rssText, minRssChars)) {
      const webClip = await fetchWebClip(candidate.link, fetchPage);
      if (webClip && webClip.length > Math.max(rssClip.length, 150)) {
        clip = {
          ...webClip,
          url: candidate.link,
          title: candidate.title || webClip.title,
          author: webClip.author || candidate.author || candidate.feed,
        };
        sourceMethod = 'web-fulltext';
      } else {
        sourceMethod = 'rss-fallback';
      }
    }

    const cfg = loadVaultConfig(opts.vaultDir);
    const title = (plan.title || '').trim() || candidate.title.trim() || clip.title.trim() || fallbackName(now);
    const name = uniqueNoteName(opts.vaultDir, cfg, sanitizeFilename(title) || fallbackName(now));
    const noteRel = `${cfg.inbox_folder}/${name}.md`;

    if (opts.dryRun) {
      return {
        key: candidate.key,
        ok: true,
        path: noteRel,
        title,
        sourceMethod,
        imagesSaved: 0,
        imagesFailed: 0,
      };
    }

    // 1. 下载图片（默认按 YYYY-MM 分桶，Config.md 设 attachment_bucket: flat 时直接平铺）
    const month = date.slice(0, 7);
    const imgRelDir = cfg.attachment_bucket === 'flat' ? cfg.attachments_folder : `${cfg.attachments_folder}/${month}`;
    const localPaths = new Map<number, string>();
    let imagesFailed = 0;
    const shouldDownload = opts.downloadImages !== false;
    if (shouldDownload && clip.images.length) {
      let referer: string | undefined;
      try {
        referer = new URL(candidate.link).origin + '/';
      } catch {
        /* ignore */
      }
      const downloaded = await downloadImages(clip.images, { referer, ...opts.download });
      let pos = 0;
      const imgDir = path.join(opts.vaultDir, ...imgRelDir.split('/'));
      for (const img of downloaded) {
        if (!img.data || !img.ext) {
          imagesFailed++;
          continue;
        }
        const fileName = imageFileName(++pos, img.ext, imgStamp);
        fs.mkdirSync(imgDir, { recursive: true });
        fs.writeFileSync(path.join(imgDir, fileName), Buffer.from(img.data));
        localPaths.set(img.index, `${imgRelDir}/${fileName}`);
      }
    }
    const body = replaceImagePlaceholders(clip.markdown, clip.images, localPaths);

    // 2. 保存原档 HTML 到 clips_folder/<name>.html
    let originalPath: string | undefined;
    if (opts.saveOriginal !== false) {
      originalPath = `${cfg.clips_folder}/${name}.html`;
      const clipsDir = path.join(opts.vaultDir, ...cfg.clips_folder.split('/'));
      fs.mkdirSync(clipsDir, { recursive: true });
      const clippedAt = `${date} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      fs.writeFileSync(path.join(clipsDir, `${name}.html`), buildOriginalHtml(clip, title, clippedAt), 'utf8');
    }

    // 3. 写入 inbox_folder/<name>.md
    const inboxDir = path.join(opts.vaultDir, ...cfg.inbox_folder.split('/'));
    fs.mkdirSync(inboxDir, { recursive: true });
    const noteContent = buildRssNote({
      clip,
      title,
      body,
      date,
      originalPath,
      plan: { ...plan, summary: (plan.summary || '').trim().slice(0, cfg.summary_max_chars) },
      legalTags: opts.legalTags,
    });
    fs.writeFileSync(path.join(inboxDir, `${name}.md`), noteContent, 'utf8');

    return {
      key: candidate.key,
      ok: true,
      path: noteRel,
      title,
      sourceMethod,
      imagesSaved: localPaths.size,
      imagesFailed: shouldDownload ? imagesFailed : 0,
    };
  } catch (e) {
    return {
      key: candidate.key,
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
