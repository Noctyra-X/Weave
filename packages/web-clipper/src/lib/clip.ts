import type { ClipData, ClipRequest, ClipResult, Settings } from './types';
import { VaultClient } from './vault';
import { fallbackName, joinPath, localDate, localStamp, sanitizeFilename } from './filename';
import { downloadImages, imageFileName, replaceImagePlaceholders, type DownloadOptions } from './images';
import { buildNote, buildOriginalHtml } from './note';

export interface SaveDeps {
  client: VaultClient;
  download?: DownloadOptions;
  now?: Date;
}

/** 找一个 Inbox 和原档目录里都不冲突的文件名 */
async function uniqueName(base: string, settings: Settings, client: VaultClient, isTranscript: boolean): Promise<string> {
  for (let i = 1; i <= 50; i++) {
    const name = i === 1 ? base : `${base} (${i})`;
    const noteTaken = await client.exists(joinPath(settings.inboxFolder, `${name}.md`));
    if (noteTaken) continue;
    const origExt = isTranscript ? '-transcript.md' : '.html';
    if (settings.saveOriginal && (await client.exists(joinPath(settings.clipsFolder, `${name}${origExt}`)))) continue;
    return name;
  }
  throw new Error('同名文件太多，请修改标题后再试');
}

/**
 * 把提取结果写进 Vault：图片 → 原档 → 笔记（笔记最后写，保证笔记出现时附件已经就位）
 */
export async function saveClip(clip: ClipData, req: ClipRequest, settings: Settings, deps: SaveDeps): Promise<ClipResult> {
  const { client } = deps;
  const now = deps.now || new Date();
  const date = localDate(now);
  const month = date.slice(0, 7);
  const stamp = localStamp(now);
  const isTranscript = clip.origin === 'video' && !!clip.transcriptMarkdown;
  const title = (req.title || '').trim() || clip.title.trim() || fallbackName(now);
  const name = await uniqueName(sanitizeFilename(title) || fallbackName(now), settings, client, isTranscript);

  // 1. 图片（按 YYYY-MM 分桶，时间戳命名防重名，笔记改名无需联动）
  const localPaths = new Map<number, string>();
  let imagesFailed = 0;
  if (settings.downloadImages && clip.images.length) {
    let referer: string | undefined;
    try {
      referer = new URL(clip.url).origin + '/';
    } catch {
      /* ignore */
    }
    const downloaded = await downloadImages(clip.images, { referer, ...deps.download });
    let position = 0;
    for (const img of downloaded) {
      if (!img.data || !img.ext) {
        imagesFailed++;
        continue;
      }
      const path = joinPath(settings.attachmentsFolder, month, imageFileName(++position, img.ext, stamp));
      try {
        await client.putBinary(path, img.data);
        localPaths.set(img.index, path);
      } catch {
        imagesFailed++;
      }
    }
  }
  const body = replaceImagePlaceholders(clip.markdown, clip.images, localPaths);

  // 2. 原档（普通网页存 HTML；B 站视频存完整字幕 Markdown）
  let originalPath: string | undefined;
  if (settings.saveOriginal) {
    if (isTranscript && clip.transcriptMarkdown) {
      originalPath = joinPath(settings.clipsFolder, `${name}-transcript.md`);
      const header = `# ${title}（字幕原稿）\n\n- 来源：${clip.url}\n- 作者：${clip.author || ''}\n- 剪藏日期：${date}\n\n---\n\n`;
      await client.putText(originalPath, header + clip.transcriptMarkdown + '\n');
    } else {
      originalPath = joinPath(settings.clipsFolder, `${name}.html`);
      const clippedAt = `${date} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      await client.putText(originalPath, buildOriginalHtml(clip, title, clippedAt));
    }
  }

  // 3. 笔记
  const notePath = joinPath(settings.inboxFolder, `${name}.md`);
  await client.putText(notePath, buildNote({ clip, title, body, thought: req.thought, date, originalPath }));

  return {
    ok: true,
    path: notePath,
    title,
    imagesSaved: localPaths.size,
    imagesFailed: settings.downloadImages ? imagesFailed : 0,
  };
}
