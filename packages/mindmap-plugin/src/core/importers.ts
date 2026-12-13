import { createDefaultDocument, generateNodeId, importMarkdownOutline } from './model';
import { LayoutDirection, MindMapDocument, MindMapNode } from './types';

/**
 * 零依赖多格式导入 / 导出引擎：
 * - XMind (.xmind，通过原生 DecompressionStream 解压 ZIP 内 content.json)
 * - OPML (.opml，幕布 / MindNode / WorkFlowy 通用格式)
 * - FreeMind (.mm)
 * - Markdown (.md，保留 [[双链]] 与 ![[图片]])
 */

interface GenericTreeNode {
  text: string;
  noteLink?: string;
  imagePath?: string;
  children: GenericTreeNode[];
}

function buildDocumentFromTrees(
  trees: GenericTreeNode[],
  layout: LayoutDirection = 'both',
): MindMapDocument {
  const doc: MindMapDocument = {
    version: 1,
    layout,
    roots: [],
    nodes: {},
  };

  const addNode = (
    item: GenericTreeNode,
    parentId: string | null,
    rootIndex: number,
    childIdx: number,
  ): string => {
    const id = generateNodeId();
    const isRootChild = parentId !== null && doc.nodes[parentId]?.parentId === null;
    const node: MindMapNode = {
      id,
      text: item.text.trim() || '未命名节点',
      parentId,
      children: [],
      rootX: 0,
      rootY: parentId === null ? rootIndex * 340 : 0,
      side: isRootChild ? (childIdx % 2 === 0 ? 'right' : 'left') : undefined,
      noteLink: item.noteLink,
      image: item.imagePath ? { path: item.imagePath, width: 180, height: 112 } : undefined,
    };
    doc.nodes[id] = node;
    if (parentId === null) {
      doc.roots.push(id);
    } else {
      doc.nodes[parentId].children.push(id);
    }
    item.children.forEach((child, idx) => {
      addNode(child, id, rootIndex, idx);
    });
    return id;
  };

  trees.forEach((t, idx) => addNode(t, null, idx, 0));

  if (doc.roots.length === 0) {
    return createDefaultDocument('中心主题', layout, true);
  }
  return doc;
}

// --- 1. OPML (.opml) 导入与导出 ---

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function encodeXmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 轻量级纯 JS XML 标签栈解析（兼容 Node 单元测试与浏览器环境） */
function parseXmlOutlines(xml: string, tagName: 'outline' | 'node'): GenericTreeNode[] {
  const roots: GenericTreeNode[] = [];
  const stack: GenericTreeNode[] = [];
  const tagRegex = new RegExp(`<(\\/)?${tagName}\\b([^>]*?)(\\/)?>`, 'gi');

  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(xml)) !== null) {
    const isClose = Boolean(match[1]);
    const attrStr = match[2] || '';
    const isSelfClosing = Boolean(match[3]) || attrStr.trimEnd().endsWith('/');

    if (isClose) {
      stack.pop();
      continue;
    }

    const attrs: Record<string, string> = {};
    const attrRe = /([a-zA-Z0-9_:\-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrStr)) !== null) {
      attrs[am[1].toLowerCase()] = decodeXmlEntities(am[2] ?? am[3] ?? '');
    }

    const rawText = attrs.text || attrs.title || attrs.name || '';
    const item: GenericTreeNode = {
      text: rawText.trim() || '未命名节点',
      children: [],
    };

    if (stack.length === 0) {
      roots.push(item);
    } else {
      stack[stack.length - 1].children.push(item);
    }

    if (!isSelfClosing) {
      stack.push(item);
    }
  }

  return roots;
}

export function importOpml(xml: string, layout: LayoutDirection = 'both'): MindMapDocument {
  const trees = parseXmlOutlines(xml, 'outline');
  return buildDocumentFromTrees(trees, layout);
}

export function exportOpml(doc: MindMapDocument, title = 'Weave MindMap'): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    `  <head><title>${encodeXmlAttr(title)}</title></head>`,
    '  <body>',
  ];

  const walk = (nodeId: string, indent: string): void => {
    const node = doc.nodes[nodeId];
    if (!node) return;
    const textAttr = encodeXmlAttr(node.text);
    if (node.children.length === 0) {
      lines.push(`${indent}<outline text="${textAttr}" />`);
    } else {
      lines.push(`${indent}<outline text="${textAttr}">`);
      for (const cid of node.children) {
        walk(cid, indent + '  ');
      }
      lines.push(`${indent}</outline>`);
    }
  };

  for (const rid of doc.roots) {
    walk(rid, '    ');
  }

  lines.push('  </body>', '</opml>');
  return lines.join('\n') + '\n';
}

// --- 2. FreeMind (.mm) 导入 ---

export function importFreeMind(xml: string, layout: LayoutDirection = 'both'): MindMapDocument {
  const trees = parseXmlOutlines(xml, 'node');
  return buildDocumentFromTrees(trees, layout);
}

// --- 3. XMind (.xmind) 零依赖 ZIP 解压与 content.json 解析 ---

interface XMindTopic {
  title?: string;
  children?: {
    attached?: XMindTopic[];
    detached?: XMindTopic[];
  };
}

interface XMindSheet {
  rootTopic?: XMindTopic;
}

function convertXMindTopic(topic: XMindTopic): GenericTreeNode {
  const attached = Array.isArray(topic.children?.attached) ? topic.children!.attached! : [];
  return {
    text: typeof topic.title === 'string' && topic.title.trim() ? topic.title.trim() : '未命名主题',
    children: attached.map(convertXMindTopic),
  };
}

export function parseXMindContentJson(
  jsonText: string,
  layout: LayoutDirection = 'both',
): MindMapDocument {
  const data = JSON.parse(jsonText) as unknown;
  const sheets: XMindSheet[] = Array.isArray(data)
    ? (data as XMindSheet[])
    : data && typeof data === 'object'
      ? [data as XMindSheet]
      : [];

  const trees: GenericTreeNode[] = [];
  for (const sheet of sheets) {
    if (!sheet?.rootTopic) continue;
    trees.push(convertXMindTopic(sheet.rootTopic));
    const detached = sheet.rootTopic.children?.detached;
    if (Array.isArray(detached)) {
      for (const dt of detached) {
        trees.push(convertXMindTopic(dt));
      }
    }
  }

  return buildDocumentFromTrees(trees, layout);
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'undefined') {
    const stream = new DecompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    void writer.write(copy);
    void writer.close();
    const out = await new Response(stream.readable).arrayBuffer();
    return new Uint8Array(out);
  }
  throw new Error('当前环境不支持 deflate-raw 解压');
}

/** 从 ZIP 二进制里提取指定文件名（支持 Store=0 与 Deflate=8） */
export async function extractZipTextFile(
  buffer: ArrayBuffer | Uint8Array,
  targetFilename: string,
): Promise<string | null> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // 寻找 End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65558);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const entryCount = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');

  for (let i = 0; i < entryCount; i++) {
    if (cdOffset + 46 > bytes.length) break;
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;

    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);

    const name = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (name !== targetFilename) continue;

    if (localHeaderOffset + 30 > bytes.length) return null;
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      return decoder.decode(rawSlice);
    }
    if (method === 8) {
      const inflated = await inflateRawBytes(rawSlice);
      return decoder.decode(inflated);
    }
    return null;
  }

  return null;
}

export async function importXMindBuffer(
  buffer: ArrayBuffer | Uint8Array,
  layout: LayoutDirection = 'both',
): Promise<MindMapDocument> {
  const contentJson = await extractZipTextFile(buffer, 'content.json');
  if (contentJson) {
    return parseXMindContentJson(contentJson, layout);
  }
  throw new Error('未在 .xmind 中找到 content.json（仅支持 XMind 8+/2020+ 标准格式）');
}

/** 通用文件格式识别导入（.md / .opml / .mm / .xmind / .mindmap） */
export async function importMindMapFromFileData(
  filename: string,
  buffer: ArrayBuffer,
  layout: LayoutDirection = 'both',
): Promise<MindMapDocument> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xmind')) {
    return importXMindBuffer(buffer, layout);
  }
  const text = new TextDecoder('utf-8').decode(buffer);
  if (lower.endsWith('.opml') || /<opml\b/i.test(text)) {
    return importOpml(text, layout);
  }
  if (lower.endsWith('.mm') || /<map\b[^>]*version=/i.test(text)) {
    return importFreeMind(text, layout);
  }
  return importMarkdownOutline(text, layout);
}
