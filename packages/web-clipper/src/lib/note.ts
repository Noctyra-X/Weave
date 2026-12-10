import type { ClipData } from './types';

/** YAML 双引号字符串 */
export function yamlString(s: string): string {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim() + '"';
}

export interface NoteInput {
  clip: ClipData;
  title: string;
  /** 正文 Markdown（图片占位符已替换） */
  body: string;
  thought?: string;
  date: string;
  /** 原档在 Vault 里的路径，不保存原档时为空 */
  originalPath?: string;
}

/** 生成符合 Vault 规范（AGENTS.md 第 2 节、Assets/System/Templates/Source.md）的笔记 */
export function buildNote({ clip, title, body, thought, date, originalPath }: NoteInput): string {
  const fm = [
    '---',
    'type: source',
    `origin: ${clip.origin || 'clip'}`,
    'status: inbox',
    `created: ${date}`,
    `updated: ${date}`,
    `source: ${yamlString(clip.url)}`,
    `author: ${yamlString(clip.author || '')}`,
    `original: ${originalPath ? yamlString(`[[${originalPath}]]`) : '""'}`,
    'tags: []',
    'summary: ""',
    'ai_recommend: ""',
    'ai_reason: ""',
    'related: []',
    '---',
  ].join('\n');

  const thoughtText = (thought || '').trim();
  const parts = [
    fm,
    '',
    '> [!abstract] AI 摘要',
    '> （待 AI 填写）',
    '',
    '## 我的笔记',
    thoughtText ? thoughtText + '\n' : '',
    '## 正文',
    clip.selectionOnly ? '> [!quote] 摘自页面的选中内容\n' : '',
    body.trim(),
    '',
  ];
  return parts.join('\n').replace(/\n{3,}/g, '\n\n');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 原档：一个独立可打开的 HTML 文件 */
export function buildOriginalHtml(clip: ClipData, title: string, clippedAt: string): string {
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="source" content="${escapeHtml(clip.url)}">
<style>body{max-width:760px;margin:2em auto;padding:0 1em;font:16px/1.7 system-ui,sans-serif}img{max-width:100%}pre{overflow:auto;background:#f5f5f5;padding:1em}</style>
</head>
<body>
<header>
<h1>${escapeHtml(title)}</h1>
<p>来源：<a href="${escapeHtml(clip.url)}">${escapeHtml(clip.url)}</a>${clip.author ? ' · ' + escapeHtml(clip.author) : ''} · 剪藏于 ${escapeHtml(clippedAt)}</p>
</header>
<article>
${clip.html}
</article>
</body>
</html>
`;
}
