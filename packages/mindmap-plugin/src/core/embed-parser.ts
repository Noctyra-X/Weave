import { LayoutDirection } from './types';

export interface ParsedEmbedBlock {
  mode: 'file' | 'inline';
  fileRef?: string;
  inlineMarkdown?: string;
  layoutOverride?: LayoutDirection;
  height: number;
  heightOverride?: number;
  widthOverride?: number;
  wideOverride?: boolean;
}

const VALID_LAYOUT_SET = new Set<string>([
  'both',
  'right',
  'left',
  'down',
  'catalog',
  'timeline-down',
  'timeline',
  'timeline-v-right',
  'timeline-v',
  'fishbone',
  'fishbone-left',
  'tree-table',
]);

/**
 * 解析 ```weave-mindmap / ```mindmap 代码块内容：
 * - 模式 1：引用已有 .mindmap 文件（支持 [[导图名.mindmap]] / [[导图名]] / 相对路径，可选 height:/layout:）
 * - 模式 2：直接内联写 Markdown 标题与列表大纲，零额外文件实时渲染
 */
export function parseMindMapEmbedSource(source: string): ParsedEmbedBlock {
  const rawLines = String(source || '').split(/\r?\n/);
  let height = 400;
  let heightOverride: number | undefined;
  let widthOverride: number | undefined;
  let layoutOverride: LayoutDirection | undefined;
  let wideOverride: boolean | undefined;
  let explicitFile: string | undefined;
  const bodyLines: string[] = [];

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (bodyLines.length > 0) bodyLines.push(line);
      continue;
    }

    // 顶部元选项（仅在正文开始前生效）
    if (bodyLines.length === 0) {
      const hMatch = trimmed.match(/^height\s*:\s*(\d{2,4})(?:px)?$/i);
      if (hMatch) {
        height = Math.max(200, Math.min(1000, Number(hMatch[1])));
        heightOverride = height;
        continue;
      }
      const wNumMatch = trimmed.match(/^width\s*:\s*(\d{3,4})(?:px)?$/i);
      if (wNumMatch) {
        widthOverride = Math.max(260, Math.min(1400, Number(wNumMatch[1])));
        continue;
      }
      const lMatch = trimmed.match(/^layout\s*:\s*([a-z\-]+)$/i);
      if (lMatch && VALID_LAYOUT_SET.has(lMatch[1].toLowerCase())) {
        layoutOverride = lMatch[1].toLowerCase() as LayoutDirection;
        continue;
      }
      const wMatch = trimmed.match(/^(?:wide|width)\s*:\s*(true|false|wide|full|normal|fit)$/i);
      if (wMatch) {
        const v = wMatch[1].toLowerCase();
        wideOverride = v === 'true' || v === 'wide' || v === 'full';
        continue;
      }
      const fMatch = trimmed.match(/^(?:file|src)\s*:\s*(.+)$/i);
      if (fMatch) {
        explicitFile = fMatch[1]
          .trim()
          .replace(/^!?\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/, '$1')
          .trim();
        continue;
      }
    }

    bodyLines.push(line);
  }

  if (explicitFile) {
    return {
      mode: 'file',
      fileRef: explicitFile,
      layoutOverride,
      height,
      heightOverride,
      widthOverride,
      wideOverride,
    };
  }

  const nonEmptyBody = bodyLines.map((l) => l.trim()).filter(Boolean);
  if (nonEmptyBody.length === 1) {
    const single = nonEmptyBody[0];
    const wiki = single.match(/^!?\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/);
    if (wiki) {
      return {
        mode: 'file',
        fileRef: wiki[1].trim(),
        layoutOverride,
        height,
        heightOverride,
        widthOverride,
        wideOverride,
      };
    }
    if (/\.mindmap$/i.test(single) && !/^[#\-*+]/.test(single)) {
      return {
        mode: 'file',
        fileRef: single,
        layoutOverride,
        height,
        heightOverride,
        widthOverride,
        wideOverride,
      };
    }
  }

  return {
    mode: 'inline',
    inlineMarkdown: bodyLines.join('\n').trim(),
    layoutOverride,
    height,
    heightOverride,
    widthOverride,
    wideOverride,
  };
}
