import {
  LayoutDirection,
  MindMapDocument,
  MindMapNode,
} from './types';

let idCounter = 0;

export function generateNodeId(): string {
  idCounter += 1;
  const rand = Math.random().toString(36).slice(2, 7);
  return `n_${Date.now().toString(36)}_${idCounter.toString(36)}_${rand}`;
}

export function createDefaultDocument(
  title = '中心主题',
  layout: LayoutDirection = 'both',
  withStarterBranches = true,
): MindMapDocument {
  const rootId = generateNodeId();
  const root: MindMapNode = {
    id: rootId,
    text: title.trim() || '中心主题',
    parentId: null,
    children: [],
    rootX: 0,
    rootY: 0,
  };
  const nodes: Record<string, MindMapNode> = { [rootId]: root };

  if (withStarterBranches) {
    const starter: Array<{ text: string; side: 'left' | 'right' }> = [
      { text: '核心脉络', side: 'right' },
      { text: '关键问题', side: 'right' },
      { text: '灵感延伸', side: 'left' },
    ];
    for (const item of starter) {
      const cid = generateNodeId();
      nodes[cid] = {
        id: cid,
        text: item.text,
        parentId: rootId,
        children: [],
        rootX: 0,
        rootY: 0,
        side: item.side,
      };
      root.children.push(cid);
    }
  }

  return {
    version: 1,
    layout,
    roots: [rootId],
    nodes,
  };
}

export function serializeDocument(doc: MindMapDocument): string {
  return JSON.stringify(doc, null, 2);
}

const VALID_LAYOUTS = new Set<LayoutDirection>([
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

export function parseDocument(
  raw: string,
  fallbackTitle = '中心主题',
  defaultLayout: LayoutDirection = 'both',
): MindMapDocument {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return createDefaultDocument(fallbackTitle, defaultLayout, true);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // 兼容把 Markdown 大纲直接粘贴进 .mindmap 的场景
    if (/^[#*\-\d]/m.test(trimmed)) {
      return importMarkdownOutline(trimmed, defaultLayout);
    }
    return createDefaultDocument(fallbackTitle, defaultLayout, true);
  }

  if (!parsed || typeof parsed !== 'object') {
    return createDefaultDocument(fallbackTitle, defaultLayout, true);
  }

  const obj = parsed as Partial<MindMapDocument>;
  const layout: LayoutDirection =
    obj.layout && VALID_LAYOUTS.has(obj.layout) ? obj.layout : defaultLayout;

  const rawNodes = obj.nodes && typeof obj.nodes === 'object' ? obj.nodes : {};
  const nodes: Record<string, MindMapNode> = {};

  for (const [id, rawNode] of Object.entries(rawNodes)) {
    if (!rawNode || typeof rawNode !== 'object') continue;
    const rn = rawNode as Partial<MindMapNode>;
    const nodeId = typeof rn.id === 'string' && rn.id ? rn.id : id;
    nodes[nodeId] = {
      id: nodeId,
      text: typeof rn.text === 'string' ? rn.text : '未命名节点',
      parentId: typeof rn.parentId === 'string' && rn.parentId ? rn.parentId : null,
      children: Array.isArray(rn.children)
        ? rn.children.filter((c): c is string => typeof c === 'string')
        : [],
      rootX: typeof rn.rootX === 'number' && Number.isFinite(rn.rootX) ? rn.rootX : 0,
      rootY: typeof rn.rootY === 'number' && Number.isFinite(rn.rootY) ? rn.rootY : 0,
      side: rn.side === 'left' || rn.side === 'right' ? rn.side : undefined,
      collapsed: Boolean(rn.collapsed),
      color: typeof rn.color === 'string' ? rn.color : undefined,
      textColor: typeof rn.textColor === 'string' && rn.textColor.trim() ? rn.textColor.trim() : undefined,
      noteLink: typeof rn.noteLink === 'string' && rn.noteLink.trim() ? rn.noteLink.trim() : undefined,
      image:
        rn.image && typeof rn.image === 'object' && typeof rn.image.path === 'string' && rn.image.path.trim()
          ? {
              path: rn.image.path.trim(),
              width: typeof rn.image.width === 'number' && rn.image.width > 0 ? rn.image.width : undefined,
              height: typeof rn.image.height === 'number' && rn.image.height > 0 ? rn.image.height : undefined,
            }
          : undefined,
    };
  }

  if (Object.keys(nodes).length === 0) {
    return createDefaultDocument(fallbackTitle, layout, true);
  }

  // 修复 parentId / children 双向一致性与去重，并打破潜在环
  const seenChild = new Set<string>();
  for (const node of Object.values(nodes)) {
    if (node.parentId && !nodes[node.parentId]) {
      node.parentId = null;
    }
    const cleanChildren: string[] = [];
    for (const cid of node.children) {
      if (cid === node.id) continue;
      if (!nodes[cid]) continue;
      if (seenChild.has(cid)) continue;
      seenChild.add(cid);
      nodes[cid].parentId = node.id;
      cleanChildren.push(cid);
    }
    node.children = cleanChildren;
  }

  const roots: string[] = [];
  const rootSet = new Set<string>();
  if (Array.isArray(obj.roots)) {
    for (const rid of obj.roots) {
      if (typeof rid === 'string' && nodes[rid] && !nodes[rid].parentId && !rootSet.has(rid)) {
        roots.push(rid);
        rootSet.add(rid);
      }
    }
  }
  for (const node of Object.values(nodes)) {
    if (!node.parentId && !rootSet.has(node.id)) {
      roots.push(node.id);
      rootSet.add(node.id);
    }
  }

  if (roots.length === 0) {
    const firstId = Object.keys(nodes)[0];
    nodes[firstId].parentId = null;
    roots.push(firstId);
  }

  return {
    version: 1,
    layout,
    roots,
    nodes,
  };
}

export function exportMarkdownOutline(doc: MindMapDocument): string {
  const lines: string[] = [];

  const formatNodeText = (node: MindMapNode): string => {
    let out = node.text.replace(/\r?\n/g, ' ').trim() || '未命名节点';
    if (node.image?.path) {
      const img = node.image.path.trim();
      if (img && !out.includes(img)) {
        out += /^https?:\/\//i.test(img) ? ` ![](${img})` : ` ![[${img}]]`;
      }
    }
    if (node.noteLink) {
      const target = node.noteLink.replace(/^\[\[|\]\]$/g, '').trim();
      if (target && !out.includes(`[[${target}]]`)) {
        out += ` [[${target}]]`;
      }
    }
    return out;
  };

  const walkChildren = (nodeId: string, depth: number): void => {
    const node = doc.nodes[nodeId];
    if (!node) return;
    const indent = '  '.repeat(Math.max(0, depth - 1));
    lines.push(`${indent}- ${formatNodeText(node)}`);
    for (const cid of node.children) {
      walkChildren(cid, depth + 1);
    }
  };

  doc.roots.forEach((rootId, idx) => {
    const root = doc.nodes[rootId];
    if (!root) return;
    if (idx > 0) lines.push('');
    lines.push(`# ${formatNodeText(root)}`);
    for (const cid of root.children) {
      walkChildren(cid, 1);
    }
  });

  return lines.join('\n') + '\n';
}

export function importMarkdownOutline(
  markdown: string,
  layout: LayoutDirection = 'both',
): MindMapDocument {
  const rawLines = String(markdown || '').split(/\r?\n/);
  const doc: MindMapDocument = {
    version: 1,
    layout,
    roots: [],
    nodes: {},
  };

  interface StackItem {
    level: number;
    id: string;
  }

  const stack: StackItem[] = [];
  let rootOffsetIndex = 0;

  const extractLinkAndText = (
    raw: string,
  ): { text: string; noteLink?: string; imagePath?: string } => {
    let rest = raw.trim();
    let imagePath: string | undefined;
    let noteLink: string | undefined;

    // 1. 提取 Obsidian 图片嵌入 ![[path/to/img.png|width]]
    const wikiImg = rest.match(/!\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/);
    if (wikiImg) {
      imagePath = wikiImg[1].trim();
      rest = rest.replace(wikiImg[0], '').trim();
    } else {
      // 2. 提取 Markdown 图片 ![alt](url)
      const mdImg = rest.match(/!\[[^\]]*\]\(([^)]+)\)/);
      if (mdImg) {
        imagePath = mdImg[1].trim();
        rest = rest.replace(mdImg[0], '').trim();
      }
    }

    // 3. 提取双链 [[笔记]]
    const wikiLink = rest.match(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/);
    if (wikiLink) {
      noteLink = wikiLink[1].trim();
      rest = rest.replace(wikiLink[0], '').trim();
    }

    const fallbackName = noteLink || (imagePath ? imagePath.split('/').pop() || '图片' : '');
    return {
      text: rest || fallbackName,
      noteLink,
      imagePath,
    };
  };

  const pushNode = (level: number, rawText: string): void => {
    const { text, noteLink, imagePath } = extractLinkAndText(rawText);
    if (!text && !imagePath) return;

    while (stack.length > 0 && stack[stack.length - 1].level >= level) {
      stack.pop();
    }

    const id = generateNodeId();
    const image = imagePath ? { path: imagePath, width: 180, height: 112 } : undefined;
    if (stack.length === 0) {
      const rootNode: MindMapNode = {
        id,
        text: text || '图片',
        parentId: null,
        children: [],
        rootX: 0,
        rootY: rootOffsetIndex * 320,
        noteLink,
        image,
      };
      rootOffsetIndex += 1;
      doc.nodes[id] = rootNode;
      doc.roots.push(id);
      stack.push({ level, id });
      return;
    }

    const parent = doc.nodes[stack[stack.length - 1].id];
    const side: 'left' | 'right' | undefined =
      parent.parentId === null
        ? parent.children.length % 2 === 0
          ? 'right'
          : 'left'
        : undefined;

    doc.nodes[id] = {
      id,
      text: text || '图片',
      parentId: parent.id,
      children: [],
      rootX: 0,
      rootY: 0,
      side,
      noteLink,
      image,
    };
    parent.children.push(id);
    stack.push({ level, id });
  };

  let lastHeadingLevel = 0;

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) continue;

    // 标题行：# / ## / ### ...
    const headingMatch = rawLine.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      lastHeadingLevel = level;
      pushNode(level, headingMatch[2]);
      continue;
    }

    // 列表行：- / * / 1.
    const listMatch = rawLine.match(/^(\s*)(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?(.+)$/);
    if (listMatch) {
      const spaces = listMatch[1].replace(/\t/g, '  ').length;
      const indentDepth = Math.floor(spaces / 2) + 1;
      const baseLevel = lastHeadingLevel > 0 ? lastHeadingLevel : 0;
      pushNode(baseLevel + indentDepth, listMatch[2]);
      continue;
    }

    // 普通首行（如果没有任何节点，作为根节点）
    if (doc.roots.length === 0) {
      pushNode(1, rawLine.trim());
    }
  }

  if (doc.roots.length === 0) {
    return createDefaultDocument('中心主题', layout, true);
  }

  return doc;
}

export class MindMapModel {
  private doc: MindMapDocument;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private historyLimit: number;

  constructor(doc?: MindMapDocument, historyLimit = 60) {
    this.doc = doc ? this.cloneDoc(doc) : createDefaultDocument();
    this.historyLimit = Math.max(10, historyLimit);
  }

  private cloneDoc(d: MindMapDocument): MindMapDocument {
    return JSON.parse(JSON.stringify(d)) as MindMapDocument;
  }

  private pushHistory(): void {
    this.undoStack.push(serializeDocument(this.doc));
    if (this.undoStack.length > this.historyLimit) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  setHistoryLimit(limit: number): void {
    this.historyLimit = Math.max(10, limit);
    while (this.undoStack.length > this.historyLimit) {
      this.undoStack.shift();
    }
  }

  getDocument(): MindMapDocument {
    return this.doc;
  }

  loadDocument(doc: MindMapDocument, clearHistory = true): void {
    this.doc = this.cloneDoc(doc);
    if (clearHistory) {
      this.undoStack = [];
      this.redoStack = [];
    }
  }

  getNode(id: string): MindMapNode | undefined {
    return this.doc.nodes[id];
  }

  isRoot(id: string): boolean {
    const node = this.doc.nodes[id];
    return Boolean(node && node.parentId === null);
  }

  getRootOf(id: string): MindMapNode | undefined {
    let cur = this.doc.nodes[id];
    const guard = new Set<string>();
    while (cur && cur.parentId && !guard.has(cur.id)) {
      guard.add(cur.id);
      cur = this.doc.nodes[cur.parentId];
    }
    return cur;
  }

  getDepth(id: string): number {
    let depth = 0;
    let cur = this.doc.nodes[id];
    const guard = new Set<string>();
    while (cur && cur.parentId && !guard.has(cur.id)) {
      guard.add(cur.id);
      cur = this.doc.nodes[cur.parentId];
      depth += 1;
    }
    return depth;
  }

  isDescendant(ancestorId: string, candidateId: string): boolean {
    if (ancestorId === candidateId) return true;
    let cur = this.doc.nodes[candidateId];
    const guard = new Set<string>();
    while (cur && cur.parentId && !guard.has(cur.id)) {
      guard.add(cur.id);
      if (cur.parentId === ancestorId) return true;
      cur = this.doc.nodes[cur.parentId];
    }
    return false;
  }

  getDescendants(nodeId: string): string[] {
    const result: string[] = [];
    const visit = (id: string): void => {
      const n = this.doc.nodes[id];
      if (!n) return;
      for (const cid of n.children) {
        result.push(cid);
        visit(cid);
      }
    };
    visit(nodeId);
    return result;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(serializeDocument(this.doc));
    this.doc = parseDocument(prev);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(serializeDocument(this.doc));
    this.doc = parseDocument(next);
    return true;
  }

  private pickBalancedSide(root: MindMapNode): 'left' | 'right' {
    let leftCount = 0;
    let rightCount = 0;
    for (const cid of root.children) {
      const child = this.doc.nodes[cid];
      if (!child) continue;
      if (child.side === 'left') leftCount += 1;
      else rightCount += 1;
    }
    return rightCount <= leftCount ? 'right' : 'left';
  }

  addChild(parentId: string, text = '新分支', side?: 'left' | 'right'): MindMapNode | null {
    const parent = this.doc.nodes[parentId];
    if (!parent) return null;

    this.pushHistory();
    parent.collapsed = false;

    const id = generateNodeId();
    const resolvedSide =
      parent.parentId === null
        ? side ?? this.pickBalancedSide(parent)
        : undefined;

    const child: MindMapNode = {
      id,
      text,
      parentId: parent.id,
      children: [],
      rootX: 0,
      rootY: 0,
      side: resolvedSide,
    };
    this.doc.nodes[id] = child;
    parent.children.push(id);
    return child;
  }

  addSibling(nodeId: string, text = '新节点'): MindMapNode | null {
    const node = this.doc.nodes[nodeId];
    if (!node) return null;

    // 根节点按 Enter 等效于新增一个一级分支（XMind / MindNode 习惯）
    if (!node.parentId) {
      return this.addChild(node.id, text);
    }

    const parent = this.doc.nodes[node.parentId];
    if (!parent) return null;

    this.pushHistory();
    parent.collapsed = false;

    const id = generateNodeId();
    const sibling: MindMapNode = {
      id,
      text,
      parentId: parent.id,
      children: [],
      rootX: 0,
      rootY: 0,
      side: parent.parentId === null ? node.side : undefined,
    };
    this.doc.nodes[id] = sibling;

    const idx = parent.children.indexOf(node.id);
    if (idx >= 0) {
      parent.children.splice(idx + 1, 0, id);
    } else {
      parent.children.push(id);
    }
    return sibling;
  }

  addFloatingRoot(x: number, y: number, text = '自由主题'): MindMapNode {
    this.pushHistory();
    const id = generateNodeId();
    const node: MindMapNode = {
      id,
      text,
      parentId: null,
      children: [],
      rootX: Math.round(x),
      rootY: Math.round(y),
    };
    this.doc.nodes[id] = node;
    this.doc.roots.push(id);
    return node;
  }

  updateText(nodeId: string, text: string): boolean {
    const node = this.doc.nodes[nodeId];
    if (!node) return false;
    const trimmed = text.trim();
    // 图片节点允许文字留空（纯图展示，不强塞丑标题）
    const normalized = trimmed || (node.image?.path ? '' : '未命名节点');
    if (node.text === normalized) return false;
    this.pushHistory();
    node.text = normalized;
    return true;
  }

  setColor(nodeId: string, color: string): boolean {
    const node = this.doc.nodes[nodeId];
    if (!node) return false;
    const next = color.trim() || undefined;
    if (node.color === next) return false;
    this.pushHistory();
    node.color = next;
    return true;
  }

  setTextColor(nodeId: string, textColor: string): boolean {
    const node = this.doc.nodes[nodeId];
    if (!node) return false;
    const next = textColor.trim() || undefined;
    if (node.textColor === next) return false;
    this.pushHistory();
    node.textColor = next;
    return true;
  }

  setNoteLink(nodeId: string, noteLink: string): boolean {
    const node = this.doc.nodes[nodeId];
    if (!node) return false;
    const cleaned = noteLink.replace(/^\[\[|\]\]$/g, '').trim() || undefined;
    if (node.noteLink === cleaned) return false;
    this.pushHistory();
    node.noteLink = cleaned;
    return true;
  }

  setImage(
    nodeId: string,
    image: { path: string; width?: number; height?: number } | undefined,
    recordHistory = true,
  ): boolean {
    const node = this.doc.nodes[nodeId];
    if (!node) return false;
    const next =
      image && image.path.trim()
        ? {
            path: image.path.trim(),
            width: image.width,
            height: image.height,
          }
        : undefined;
    if (
      node.image?.path === next?.path &&
      node.image?.width === next?.width &&
      node.image?.height === next?.height
    ) {
      return false;
    }
    if (recordHistory) this.pushHistory();
    node.image = next;
    return true;
  }

  replaceDocument(nextDoc: MindMapDocument): void {
    this.pushHistory();
    this.doc = this.cloneDoc(nextDoc);
  }

  toggleCollapse(nodeId: string): boolean {
    const node = this.doc.nodes[nodeId];
    if (!node || node.children.length === 0) return false;
    this.pushHistory();
    node.collapsed = !node.collapsed;
    return true;
  }

  setCollapsed(nodeId: string, collapsed: boolean): boolean {
    const node = this.doc.nodes[nodeId];
    if (!node || Boolean(node.collapsed) === collapsed) return false;
    this.pushHistory();
    node.collapsed = collapsed;
    return true;
  }

  /** 将子节点从父节点上断开，原地晋升为自由树根（右键切断 / 拖拽抖动脱落的核心动作） */
  detachNode(nodeId: string, worldX: number, worldY: number): boolean {
    const node = this.doc.nodes[nodeId];
    if (!node || !node.parentId) return false;

    const parent = this.doc.nodes[node.parentId];
    this.pushHistory();

    if (parent) {
      parent.children = parent.children.filter((cid) => cid !== nodeId);
    }
    node.parentId = null;
    node.side = undefined;
    node.rootX = Math.round(worldX);
    node.rootY = Math.round(worldY);

    if (!this.doc.roots.includes(nodeId)) {
      this.doc.roots.push(nodeId);
    }
    return true;
  }

  /** 将节点（含整棵子树）重新挂载到目标父节点下，内置防环校验 */
  reparentNode(
    nodeId: string,
    newParentId: string,
    insertIndex?: number,
    side?: 'left' | 'right',
  ): boolean {
    const node = this.doc.nodes[nodeId];
    const newParent = this.doc.nodes[newParentId];
    if (!node || !newParent) return false;
    if (nodeId === newParentId) return false;
    if (this.isDescendant(nodeId, newParentId)) return false;

    const sameParent = node.parentId === newParentId;
    if (sameParent && insertIndex === undefined && (!side || node.side === side)) {
      return false;
    }

    this.pushHistory();

    if (node.parentId) {
      const oldParent = this.doc.nodes[node.parentId];
      if (oldParent) {
        oldParent.children = oldParent.children.filter((cid) => cid !== nodeId);
      }
    } else {
      this.doc.roots = this.doc.roots.filter((rid) => rid !== nodeId);
    }

    node.parentId = newParentId;
    newParent.collapsed = false;

    if (newParent.parentId === null) {
      node.side = side ?? node.side ?? this.pickBalancedSide(newParent);
    } else {
      node.side = undefined;
    }

    if (insertIndex !== undefined && insertIndex >= 0 && insertIndex <= newParent.children.length) {
      newParent.children.splice(insertIndex, 0, nodeId);
    } else {
      newParent.children.push(nodeId);
    }
    return true;
  }

  moveRoot(rootId: string, worldX: number, worldY: number, recordHistory = true): boolean {
    const node = this.doc.nodes[rootId];
    if (!node || node.parentId !== null) return false;
    const rx = Math.round(worldX);
    const ry = Math.round(worldY);
    if (node.rootX === rx && node.rootY === ry) return false;
    if (recordHistory) this.pushHistory();
    node.rootX = rx;
    node.rootY = ry;
    return true;
  }

  /** 在兄弟列表中上下调整顺序（Alt+↑ / Alt+↓） */
  reorderSibling(nodeId: string, delta: -1 | 1): boolean {
    const node = this.doc.nodes[nodeId];
    if (!node || !node.parentId) return false;
    const parent = this.doc.nodes[node.parentId];
    if (!parent) return false;
    const idx = parent.children.indexOf(nodeId);
    if (idx < 0) return false;

    // 双向导图下，只和同侧兄弟交换
    const isRootParent = parent.parentId === null && this.doc.layout === 'both';
    let targetIdx = idx + delta;
    if (isRootParent) {
      const mySide = node.side || 'right';
      while (targetIdx >= 0 && targetIdx < parent.children.length) {
        const sib = this.doc.nodes[parent.children[targetIdx]];
        if (sib && (sib.side || 'right') === mySide) break;
        targetIdx += delta;
      }
    }

    if (targetIdx < 0 || targetIdx >= parent.children.length) return false;

    this.pushHistory();
    const tmp = parent.children[idx];
    parent.children[idx] = parent.children[targetIdx];
    parent.children[targetIdx] = tmp;
    return true;
  }

  deleteNode(nodeId: string): { deletedIds: string[]; nextFocusId: string | null } {
    const node = this.doc.nodes[nodeId];
    if (!node) return { deletedIds: [], nextFocusId: null };

    this.pushHistory();

    let nextFocusId: string | null = null;
    if (node.parentId) {
      const parent = this.doc.nodes[node.parentId];
      if (parent) {
        const idx = parent.children.indexOf(nodeId);
        const prevSib = idx > 0 ? parent.children[idx - 1] : null;
        const nextSib = idx >= 0 && idx + 1 < parent.children.length ? parent.children[idx + 1] : null;
        nextFocusId = prevSib ?? nextSib ?? parent.id;
        parent.children = parent.children.filter((cid) => cid !== nodeId);
      }
    } else {
      const idx = this.doc.roots.indexOf(nodeId);
      this.doc.roots = this.doc.roots.filter((rid) => rid !== nodeId);
      if (this.doc.roots.length > 0) {
        nextFocusId = this.doc.roots[Math.max(0, idx - 1)] ?? this.doc.roots[0];
      }
    }

    const toDelete = [nodeId, ...this.getDescendants(nodeId)];
    for (const id of toDelete) {
      delete this.doc.nodes[id];
    }

    return { deletedIds: toDelete, nextFocusId };
  }

  setLayout(layout: LayoutDirection): boolean {
    if (!VALID_LAYOUTS.has(layout) || this.doc.layout === layout) return false;
    this.pushHistory();
    this.doc.layout = layout;
    return true;
  }

  replaceWithMarkdown(markdown: string): void {
    this.pushHistory();
    this.doc = importMarkdownOutline(markdown, this.doc.layout);
  }
}
