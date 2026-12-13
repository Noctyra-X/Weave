import { sampleCubicBezier, Vec2 } from './math';
import {
  BranchSide,
  EdgeCurveStyle,
  LayoutDirection,
  MindMapDocument,
  MindMapNode,
  NodeLayoutBox,
} from './types';

export interface MeasuredNodeSize {
  width: number;
  height: number;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  padX: number;
  padY: number;
  imageWidth: number;
  imageHeight: number;
  imageGap: number;
}

export interface EdgeGeometry {
  parentId: string;
  childId: string;
  start: Vec2;
  end: Vec2;
  cp1: Vec2;
  cp2: Vec2;
  polyline: Vec2[];
  style: EdgeCurveStyle;
}

const MAX_TEXT_WIDTH = 236;
const HORIZONTAL_GAP = 78;
const VERTICAL_GAP = 20;
const DOWN_VERTICAL_GAP = 60;
const DOWN_HORIZONTAL_GAP = 26;

function estimateCharWidth(ch: string, fontSize: number): number {
  const code = ch.charCodeAt(0);
  // 中日韩全角字符与全角标点
  if (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x3000 && code <= 0x303f)
  ) {
    return fontSize * 1.02;
  }
  if (ch === ' ') return fontSize * 0.32;
  if (/[ilI1.,;:'!|]/.test(ch)) return fontSize * 0.36;
  if (/[mwMW@]/.test(ch)) return fontSize * 0.85;
  return fontSize * 0.58;
}

export function wrapNodeText(
  text: string,
  fontSize: number,
  maxWidth = MAX_TEXT_WIDTH,
  measureFn?: (s: string) => number,
): { lines: string[]; maxLineWidth: number } {
  const measure =
    measureFn ??
    ((s: string) => {
      let w = 0;
      for (const ch of s) w += estimateCharWidth(ch, fontSize);
      return w;
    });

  const paragraphs = (text || '未命名节点').split(/\r?\n/);
  const lines: string[] = [];
  let maxLineWidth = 0;

  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    let current = '';
    let currentW = 0;
    for (const ch of para) {
      const next = current + ch;
      const nextW = measure(next);
      if (current && nextW > maxWidth) {
        lines.push(current);
        maxLineWidth = Math.max(maxLineWidth, currentW);
        current = ch;
        currentW = measure(ch);
      } else {
        current = next;
        currentW = nextW;
      }
    }
    if (current) {
      lines.push(current);
      maxLineWidth = Math.max(maxLineWidth, currentW);
    }
  }

  if (lines.length === 0) lines.push('未命名节点');
  return { lines, maxLineWidth: Math.max(maxLineWidth, fontSize * 2) };
}

export function measureNode(
  node: MindMapNode,
  depth: number,
  ctx?: CanvasRenderingContext2D | null,
): MeasuredNodeSize {
  const hasImage = Boolean(node.image?.path);
  const isPureImageCard = hasImage && !node.text.trim();
  const isRoot = depth === 0 && !hasImage;
  const isBranch = depth === 1;

  const fontSize = isRoot ? 17 : isBranch ? 14 : 13.5;
  const lineHeight = Math.round(fontSize * 1.44);
  // 带图片卡片用极窄优雅内边距（6px），不再套大厚边框
  const padX = hasImage ? 6 : isRoot ? 24 : isBranch ? 16 : 13;
  const padY = hasImage ? 6 : isRoot ? 13 : isBranch ? 9 : 7;
  const minW = hasImage ? 108 : isRoot ? 120 : isBranch ? 82 : 64;
  const minH = hasImage ? 72 : isRoot ? 46 : isBranch ? 36 : 32;

  let measureFn: ((s: string) => number) | undefined;
  if (ctx) {
    const weight = isRoot ? 600 : isBranch ? 500 : 400;
    ctx.font = `${weight} ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
    measureFn = (s: string) => ctx.measureText(s).width;
  }

  let imageWidth = 0;
  let imageHeight = 0;
  let imageGap = 0;
  if (hasImage && node.image) {
    imageWidth = Math.round(Math.max(96, Math.min(520, node.image.width || 240)));
    imageHeight = Math.round(Math.max(60, Math.min(420, node.image.height || 150)));
    imageGap = isPureImageCard ? 0 : 8;
  }

  const trimmedText = node.text.trim();
  let lines: string[] = [];
  let maxLineWidth = 0;
  if (trimmedText || !hasImage) {
    const wrapped = wrapNodeText(
      trimmedText || '未命名节点',
      fontSize,
      Math.max(MAX_TEXT_WIDTH, imageWidth),
      measureFn,
    );
    lines = wrapped.lines;
    maxLineWidth = wrapped.maxLineWidth;
  }

  const linkExtra = node.noteLink ? 24 : 0;
  const textRowW = lines.length > 0 ? maxLineWidth + linkExtra + (hasImage ? 12 : 0) : 0;
  const contentW = Math.max(textRowW, imageWidth);
  const textH = lines.length > 0 ? lines.length * lineHeight + (hasImage ? 4 : 0) : 0;
  const contentH = imageHeight > 0 ? imageHeight + imageGap + textH : textH;

  const width = Math.ceil(Math.max(minW, contentW + padX * 2));
  const height = Math.ceil(Math.max(minH, contentH + padY * 2));

  return {
    width,
    height,
    lines,
    fontSize,
    lineHeight,
    padX,
    padY,
    imageWidth,
    imageHeight,
    imageGap,
  };
}

function countAllDescendants(doc: MindMapDocument, nodeId: string): number {
  const node = doc.nodes[nodeId];
  if (!node) return 0;
  let total = 0;
  for (const cid of node.children) {
    total += 1 + countAllDescendants(doc, cid);
  }
  return total;
}

export function computeMindMapLayout(
  doc: MindMapDocument,
  prevBoxes?: Map<string, NodeLayoutBox>,
  ctx?: CanvasRenderingContext2D | null,
): Map<string, NodeLayoutBox> {
  const boxes = new Map<string, NodeLayoutBox>();
  const sizeCache = new Map<string, MeasuredNodeSize>();

  const getSize = (id: string, depth: number): MeasuredNodeSize => {
    const cached = sizeCache.get(id);
    if (cached) return cached;
    const node = doc.nodes[id];
    const m = measureNode(node, depth, ctx);
    sizeCache.set(id, m);
    return m;
  };

  const makeBox = (
    id: string,
    targetX: number,
    targetY: number,
    width: number,
    height: number,
    depth: number,
    branchIndex: number,
    side: BranchSide,
    visible: boolean,
    hiddenDescendantCount: number,
    spawnFrom?: { x: number; y: number },
  ): NodeLayoutBox => {
    const prev = prevBoxes?.get(id);
    // 首次加载（prevBoxes 为空）直接定格到目标坐标；仅在增量新增/展开节点时从父节点附近平滑滑出
    const startX = !prevBoxes
      ? targetX
      : prev && prev.visible
        ? prev.x
        : spawnFrom
          ? spawnFrom.x
          : targetX;
    const startY = !prevBoxes
      ? targetY
      : prev && prev.visible
        ? prev.y
        : spawnFrom
          ? spawnFrom.y
          : targetY;
    return {
      id,
      x: startX,
      y: startY,
      targetX,
      targetY,
      width,
      height,
      depth,
      branchIndex,
      side,
      visible,
      hiddenDescendantCount,
    };
  };

  const markHiddenSubtree = (
    nodeId: string,
    anchorX: number,
    anchorY: number,
    depth: number,
    branchIndex: number,
    side: BranchSide,
  ): void => {
    const node = doc.nodes[nodeId];
    if (!node) return;
    const size = getSize(nodeId, depth);
    boxes.set(
      nodeId,
      makeBox(
        nodeId,
        anchorX,
        anchorY,
        size.width,
        size.height,
        depth,
        branchIndex,
        side,
        false,
        node.collapsed ? countAllDescendants(doc, nodeId) : 0,
      ),
    );
    for (const cid of node.children) {
      markHiddenSubtree(cid, anchorX, anchorY, depth + 1, branchIndex, side);
    }
  };

  // --- 水平树（right / left / both 的单侧） ---
  const subtreeHeightCache = new Map<string, number>();

  const calcSubtreeHeight = (id: string, depth: number): number => {
    const cached = subtreeHeightCache.get(id);
    if (cached !== undefined) return cached;
    const node = doc.nodes[id];
    const size = getSize(id, depth);
    if (!node || node.collapsed || node.children.length === 0) {
      subtreeHeightCache.set(id, size.height);
      return size.height;
    }
    let sum = 0;
    for (let i = 0; i < node.children.length; i++) {
      if (i > 0) sum += VERTICAL_GAP;
      sum += calcSubtreeHeight(node.children[i], depth + 1);
    }
    const h = Math.max(size.height, sum);
    subtreeHeightCache.set(id, h);
    return h;
  };

  const placeHorizontalBranch = (
    id: string,
    parentAnchorX: number,
    centerY: number,
    dir: 1 | -1,
    depth: number,
    branchIndex: number,
    parentCenter: { x: number; y: number },
  ): void => {
    const node = doc.nodes[id];
    if (!node) return;
    const size = getSize(id, depth);
    const x = dir === 1 ? parentAnchorX : parentAnchorX - size.width;
    const y = centerY - size.height / 2;
    const side: BranchSide = dir === 1 ? 'right' : 'left';
    const hiddenCount = node.collapsed ? countAllDescendants(doc, id) : 0;

    boxes.set(
      id,
      makeBox(
        id,
        x,
        y,
        size.width,
        size.height,
        depth,
        branchIndex,
        side,
        true,
        hiddenCount,
        parentCenter,
      ),
    );

    if (node.children.length === 0) return;
    if (node.collapsed) {
      for (const cid of node.children) {
        markHiddenSubtree(cid, x, y, depth + 1, branchIndex, side);
      }
      return;
    }

    const totalH = node.children.reduce(
      (acc, cid, idx) => acc + calcSubtreeHeight(cid, depth + 1) + (idx > 0 ? VERTICAL_GAP : 0),
      0,
    );
    let cursorY = centerY - totalH / 2;
    const nextAnchorX = dir === 1 ? x + size.width + HORIZONTAL_GAP : x - HORIZONTAL_GAP;
    const myCenter = { x: x + size.width / 2, y: centerY };

    for (const cid of node.children) {
      const ch = calcSubtreeHeight(cid, depth + 1);
      placeHorizontalBranch(cid, nextAnchorX, cursorY + ch / 2, dir, depth + 1, branchIndex, myCenter);
      cursorY += ch + VERTICAL_GAP;
    }
  };

  // --- 垂直向下树（down） ---
  const subtreeWidthCache = new Map<string, number>();

  const calcSubtreeWidth = (id: string, depth: number): number => {
    const cached = subtreeWidthCache.get(id);
    if (cached !== undefined) return cached;
    const node = doc.nodes[id];
    const size = getSize(id, depth);
    if (!node || node.collapsed || node.children.length === 0) {
      subtreeWidthCache.set(id, size.width);
      return size.width;
    }
    let sum = 0;
    for (let i = 0; i < node.children.length; i++) {
      if (i > 0) sum += DOWN_HORIZONTAL_GAP;
      sum += calcSubtreeWidth(node.children[i], depth + 1);
    }
    const w = Math.max(size.width, sum);
    subtreeWidthCache.set(id, w);
    return w;
  };

  const placeDownBranch = (
    id: string,
    centerX: number,
    topY: number,
    depth: number,
    branchIndex: number,
    parentCenter: { x: number; y: number },
  ): void => {
    const node = doc.nodes[id];
    if (!node) return;
    const size = getSize(id, depth);
    const x = centerX - size.width / 2;
    const y = topY;
    const hiddenCount = node.collapsed ? countAllDescendants(doc, id) : 0;

    boxes.set(
      id,
      makeBox(
        id,
        x,
        y,
        size.width,
        size.height,
        depth,
        branchIndex,
        'down',
        true,
        hiddenCount,
        parentCenter,
      ),
    );

    if (node.children.length === 0) return;
    if (node.collapsed) {
      for (const cid of node.children) {
        markHiddenSubtree(cid, x, y, depth + 1, branchIndex, 'down');
      }
      return;
    }

    const totalW = node.children.reduce(
      (acc, cid, idx) => acc + calcSubtreeWidth(cid, depth + 1) + (idx > 0 ? DOWN_HORIZONTAL_GAP : 0),
      0,
    );
    let cursorX = centerX - totalW / 2;
    const nextTopY = y + size.height + DOWN_VERTICAL_GAP;
    const myCenter = { x: centerX, y: y + size.height / 2 };

    for (const cid of node.children) {
      const cw = calcSubtreeWidth(cid, depth + 1);
      placeDownBranch(cid, cursorX + cw / 2, nextTopY, depth + 1, branchIndex, myCenter);
      cursorX += cw + DOWN_HORIZONTAL_GAP;
    }
  };

  // --- 对每个根节点独立排版 ---
  for (const rootId of doc.roots) {
    const root = doc.nodes[rootId];
    if (!root) continue;

    const rootSize = getSize(rootId, 0);
    const rx = root.rootX - rootSize.width / 2;
    const ry = root.rootY - rootSize.height / 2;
    const rootHidden = root.collapsed ? countAllDescendants(doc, rootId) : 0;
    const rootSide: BranchSide = doc.layout === 'down' ? 'down' : doc.layout === 'left' ? 'left' : 'right';

    boxes.set(
      rootId,
      makeBox(rootId, rx, ry, rootSize.width, rootSize.height, 0, -1, rootSide, true, rootHidden),
    );

    if (root.children.length === 0) continue;

    if (root.collapsed) {
      root.children.forEach((cid, idx) => {
        markHiddenSubtree(cid, rx, ry, 1, idx, rootSide);
      });
      continue;
    }

    const rootCenter = { x: root.rootX, y: root.rootY };

    if (doc.layout === 'down') {
      const totalW = root.children.reduce(
        (acc, cid, idx) => acc + calcSubtreeWidth(cid, 1) + (idx > 0 ? DOWN_HORIZONTAL_GAP : 0),
        0,
      );
      let cursorX = root.rootX - totalW / 2;
      const nextTopY = ry + rootSize.height + DOWN_VERTICAL_GAP;
      root.children.forEach((cid, idx) => {
        const cw = calcSubtreeWidth(cid, 1);
        placeDownBranch(cid, cursorX + cw / 2, nextTopY, 1, idx, rootCenter);
        cursorX += cw + DOWN_HORIZONTAL_GAP;
      });
      continue;
    }

    // 目录组织图：一级横向并排，二级及以下纵向缩进目录树
    if (doc.layout === 'catalog') {
      const placeIndentedDown = (
        id: string,
        leftX: number,
        topY: number,
        depth: number,
        branchIndex: number,
        parentAnchor: { x: number; y: number },
      ): number => {
        const n = doc.nodes[id];
        if (!n) return topY;
        const s = getSize(id, depth);
        const hiddenCount = n.collapsed ? countAllDescendants(doc, id) : 0;
        boxes.set(
          id,
          makeBox(id, leftX, topY, s.width, s.height, depth, branchIndex, 'down', true, hiddenCount, parentAnchor),
        );
        if (n.children.length === 0) return topY + s.height;
        if (n.collapsed) {
          for (const cid of n.children) markHiddenSubtree(cid, leftX, topY, depth + 1, branchIndex, 'down');
          return topY + s.height;
        }
        let cursorY = topY + s.height + 14;
        for (const cid of n.children) {
          cursorY = placeIndentedDown(cid, leftX + 24, cursorY, depth + 1, branchIndex, {
            x: leftX + 12,
            y: topY + s.height,
          });
          cursorY += 12;
        }
        return cursorY - 12;
      };

      const measureCatalogColW = (id: string, depth: number): number => {
        const n = doc.nodes[id];
        const s = getSize(id, depth);
        if (!n || n.collapsed || n.children.length === 0) return s.width;
        let maxW = s.width;
        for (const cid of n.children) {
          maxW = Math.max(maxW, 24 + measureCatalogColW(cid, depth + 1));
        }
        return maxW;
      };

      const colWidths = root.children.map((cid) => measureCatalogColW(cid, 1));
      const totalW = colWidths.reduce((a, w, i) => a + w + (i > 0 ? 34 : 0), 0);
      let cursorX = root.rootX - totalW / 2;
      const topRowY = ry + rootSize.height + 54;

      root.children.forEach((cid, idx) => {
        const cw = colWidths[idx];
        placeIndentedDown(cid, cursorX, topRowY, 1, idx, rootCenter);
        cursorX += cw + 34;
      });
      continue;
    }

    // 横向时间轴（向下 / 上下交替）：主干水平向右串联里程碑，子分支纵向展开
    if (doc.layout === 'timeline' || doc.layout === 'timeline-down') {
      const alwaysDown = doc.layout === 'timeline-down';
      const placeVerticalStack = (
        id: string,
        leftX: number,
        startY: number,
        dirY: 1 | -1,
        depth: number,
        branchIndex: number,
        parentAnchor: { x: number; y: number },
      ): number => {
        const n = doc.nodes[id];
        if (!n) return startY;
        const s = getSize(id, depth);
        const y = dirY === 1 ? startY : startY - s.height;
        const side: BranchSide = dirY === 1 ? 'down' : 'up';
        const hiddenCount = n.collapsed ? countAllDescendants(doc, id) : 0;
        boxes.set(
          id,
          makeBox(id, leftX, y, s.width, s.height, depth, branchIndex, side, true, hiddenCount, parentAnchor),
        );
        if (n.children.length === 0) {
          return dirY === 1 ? y + s.height : y;
        }
        if (n.collapsed) {
          for (const cid of n.children) markHiddenSubtree(cid, leftX, y, depth + 1, branchIndex, side);
          return dirY === 1 ? y + s.height : y;
        }
        let cursor = dirY === 1 ? y + s.height + 14 : y - 14;
        const childIndent = leftX + 22;
        for (const cid of n.children) {
          cursor = placeVerticalStack(cid, childIndent, cursor, dirY, depth + 1, branchIndex, {
            x: leftX + 12,
            y: y + s.height / 2,
          });
          cursor += dirY * 12;
        }
        return cursor;
      };

      const measureTimelineSlotWidth = (id: string, depth: number): number => {
        const n = doc.nodes[id];
        const s = getSize(id, depth);
        if (!n || n.collapsed || n.children.length === 0) return s.width;
        let maxW = s.width;
        for (const cid of n.children) {
          maxW = Math.max(maxW, 22 + measureTimelineSlotWidth(cid, depth + 1));
        }
        return maxW;
      };

      let cursorX = rx + rootSize.width + 64;
      root.children.forEach((cid, idx) => {
        const child = doc.nodes[cid];
        if (!child) return;
        const size = getSize(cid, 1);
        const slotW = measureTimelineSlotWidth(cid, 1);
        const cx = cursorX;
        const cy = root.rootY - size.height / 2;
        const dirY: 1 | -1 = alwaysDown ? 1 : idx % 2 === 0 ? 1 : -1;
        const side: BranchSide = dirY === 1 ? 'down' : 'up';
        const hiddenCount = child.collapsed ? countAllDescendants(doc, cid) : 0;

        boxes.set(
          cid,
          makeBox(cid, cx, cy, size.width, size.height, 1, idx, side, true, hiddenCount, rootCenter),
        );

        if (child.children.length > 0) {
          if (child.collapsed) {
            for (const gcid of child.children) markHiddenSubtree(gcid, cx, cy, 2, idx, side);
          } else {
            let subY = dirY === 1 ? cy + size.height + 26 : cy - 26;
            for (const gcid of child.children) {
              subY = placeVerticalStack(gcid, cx + 18, subY, dirY, 2, idx, {
                x: cx + size.width / 2,
                y: root.rootY,
              });
              subY += dirY * 14;
            }
          }
        }
        cursorX += Math.max(size.width, slotW) + 52;
      });
      continue;
    }

    // 纵向时间轴（向右 / 左右交替）：主干向下串联里程碑，子分支在右侧或左右两侧展开
    if (doc.layout === 'timeline-v' || doc.layout === 'timeline-v-right') {
      const alwaysRight = doc.layout === 'timeline-v-right';
      let cursorY = ry + rootSize.height + 54;
      root.children.forEach((cid, idx) => {
        const child = doc.nodes[cid];
        if (!child) return;
        const size = getSize(cid, 1);
        const dirX: 1 | -1 = alwaysRight ? 1 : idx % 2 === 0 ? 1 : -1;
        const side: BranchSide = dirX === 1 ? 'right' : 'left';
        const subH = calcSubtreeHeight(cid, 1);
        const slotH = Math.max(size.height, subH);
        const centerY = cursorY + slotH / 2;
        const cx = root.rootX - size.width / 2;
        const cy = centerY - size.height / 2;
        const hiddenCount = child.collapsed ? countAllDescendants(doc, cid) : 0;

        boxes.set(
          cid,
          makeBox(cid, cx, cy, size.width, size.height, 1, idx, side, true, hiddenCount, rootCenter),
        );

        if (child.children.length > 0) {
          if (child.collapsed) {
            for (const gcid of child.children) markHiddenSubtree(gcid, cx, cy, 2, idx, side);
          } else {
            const totalH = child.children.reduce(
              (acc, gcid, i) => acc + calcSubtreeHeight(gcid, 2) + (i > 0 ? VERTICAL_GAP : 0),
              0,
            );
            let subCursorY = centerY - totalH / 2;
            const anchorX = dirX === 1 ? cx + size.width + 52 : cx - 52;
            for (const gcid of child.children) {
              const ch = calcSubtreeHeight(gcid, 2);
              placeHorizontalBranch(gcid, anchorX, subCursorY + ch / 2, dirX, 2, idx, {
                x: root.rootX,
                y: centerY,
              });
              subCursorY += ch + VERTICAL_GAP;
            }
          }
        }
        cursorY += slotH + 34;
      });
      continue;
    }

    // 鱼骨图（向右 / 向左）：主干水平延伸，一级鱼骨斜向交替上下展开，子原因水平排布
    if (doc.layout === 'fishbone' || doc.layout === 'fishbone-left') {
      const dirX: 1 | -1 = doc.layout === 'fishbone' ? 1 : -1;
      let cursorX = dirX === 1 ? rx + rootSize.width + 78 : rx - 78;
      root.children.forEach((cid, idx) => {
        const child = doc.nodes[cid];
        if (!child) return;
        const size = getSize(cid, 1);
        const dirY: 1 | -1 = idx % 2 === 0 ? -1 : 1;
        const side: BranchSide = dirY === 1 ? 'down' : 'up';
        const subH = calcSubtreeHeight(cid, 1);
        const ribOffsetY = Math.max(82, subH / 2 + 46);
        const cx = dirX === 1 ? cursorX + 34 : cursorX - 34 - size.width;
        const cy = root.rootY + dirY * ribOffsetY - size.height / 2;
        const hiddenCount = child.collapsed ? countAllDescendants(doc, cid) : 0;

        boxes.set(
          cid,
          makeBox(cid, cx, cy, size.width, size.height, 1, idx, side, true, hiddenCount, rootCenter),
        );

        let farEdge = dirX === 1 ? cx + size.width : cx;
        if (child.children.length > 0) {
          if (child.collapsed) {
            for (const gcid of child.children) {
              markHiddenSubtree(gcid, cx, cy, 2, idx, dirX === 1 ? 'right' : 'left');
            }
          } else {
            const totalH = child.children.reduce(
              (acc, gcid, i) => acc + calcSubtreeHeight(gcid, 2) + (i > 0 ? VERTICAL_GAP : 0),
              0,
            );
            let subCursorY = cy + size.height / 2 - totalH / 2;
            const nextAnchorX = dirX === 1 ? cx + size.width + 44 : cx - 44;
            for (const gcid of child.children) {
              const ch = calcSubtreeHeight(gcid, 2);
              placeHorizontalBranch(gcid, nextAnchorX, subCursorY + ch / 2, dirX, 2, idx, {
                x: cx + size.width / 2,
                y: cy + size.height / 2,
              });
              const gb = boxes.get(gcid);
              if (gb) {
                farEdge = dirX === 1 ? Math.max(farEdge, gb.targetX + gb.width) : Math.min(farEdge, gb.targetX);
              }
              subCursorY += ch + VERTICAL_GAP;
            }
          }
        }
        cursorX =
          dirX === 1
            ? Math.max(cursorX + 128, farEdge + 36)
            : Math.min(cursorX - 128, farEdge - 36);
      });
      continue;
    }

    // 树形表格：按深度自动对齐列宽，父单元格纵向跨满子单元格高度，紧凑矩阵排版
    if (doc.layout === 'tree-table') {
      const colGap = 10;
      const rowGap = 6;
      const maxColW = new Map<number, number>();
      const tableHCache = new Map<string, number>();

      const scanCols = (id: string, depth: number): void => {
        const n = doc.nodes[id];
        if (!n) return;
        const s = getSize(id, depth);
        maxColW.set(depth, Math.max(maxColW.get(depth) ?? 0, s.width));
        if (!n.collapsed) {
          for (const cid of n.children) scanCols(cid, depth + 1);
        }
      };
      scanCols(rootId, 0);

      const calcTableH = (id: string, depth: number): number => {
        const cached = tableHCache.get(id);
        if (cached !== undefined) return cached;
        const n = doc.nodes[id];
        const s = getSize(id, depth);
        if (!n || n.collapsed || n.children.length === 0) {
          tableHCache.set(id, s.height);
          return s.height;
        }
        let sum = 0;
        n.children.forEach((cid, i) => {
          if (i > 0) sum += rowGap;
          sum += calcTableH(cid, depth + 1);
        });
        const h = Math.max(s.height, sum);
        tableHCache.set(id, h);
        return h;
      };

      const rootTableH = calcTableH(rootId, 0);
      const rootColW = maxColW.get(0) ?? rootSize.width;
      const rootTopY = root.rootY - rootTableH / 2;
      const rootLeftX = root.rootX - rootColW / 2;

      boxes.set(
        rootId,
        makeBox(rootId, rootLeftX, rootTopY, rootColW, rootTableH, 0, -1, 'right', true, rootHidden),
      );

      const placeTableNode = (
        id: string,
        colX: number,
        topY: number,
        spanH: number,
        depth: number,
        branchIndex: number,
        parentAnchor: { x: number; y: number },
      ): void => {
        const n = doc.nodes[id];
        if (!n) return;
        const colW = maxColW.get(depth) ?? getSize(id, depth).width;
        const hiddenCount = n.collapsed ? countAllDescendants(doc, id) : 0;
        boxes.set(
          id,
          makeBox(id, colX, topY, colW, spanH, depth, branchIndex, 'right', true, hiddenCount, parentAnchor),
        );
        if (n.children.length === 0) return;
        if (n.collapsed) {
          for (const cid of n.children) markHiddenSubtree(cid, colX, topY, depth + 1, branchIndex, 'right');
          return;
        }
        const naturalSum = n.children.reduce(
          (acc, cid, i) => acc + calcTableH(cid, depth + 1) + (i > 0 ? rowGap : 0),
          0,
        );
        const extraEach = Math.max(0, (spanH - naturalSum) / n.children.length);
        let curY = topY;
        const nextColX = colX + colW + colGap;
        for (const cid of n.children) {
          const ch = calcTableH(cid, depth + 1) + extraEach;
          placeTableNode(cid, nextColX, curY, ch, depth + 1, branchIndex, {
            x: colX + colW,
            y: curY + ch / 2,
          });
          curY += ch + rowGap;
        }
      };

      const childrenSum = root.children.reduce(
        (acc, cid, i) => acc + calcTableH(cid, 1) + (i > 0 ? rowGap : 0),
        0,
      );
      const extraEach = Math.max(0, (rootTableH - childrenSum) / Math.max(1, root.children.length));
      let curY = rootTopY;
      const firstColX = rootLeftX + rootColW + colGap;
      root.children.forEach((cid, idx) => {
        const ch = calcTableH(cid, 1) + extraEach;
        placeTableNode(cid, firstColX, curY, ch, 1, idx, rootCenter);
        curY += ch + rowGap;
      });
      continue;
    }

    if (doc.layout === 'right' || doc.layout === 'left') {
      const dir: 1 | -1 = doc.layout === 'right' ? 1 : -1;
      const totalH = root.children.reduce(
        (acc, cid, idx) => acc + calcSubtreeHeight(cid, 1) + (idx > 0 ? VERTICAL_GAP : 0),
        0,
      );
      let cursorY = root.rootY - totalH / 2;
      const anchorX = dir === 1 ? rx + rootSize.width + HORIZONTAL_GAP : rx - HORIZONTAL_GAP;
      root.children.forEach((cid, idx) => {
        const ch = calcSubtreeHeight(cid, 1);
        placeHorizontalBranch(cid, anchorX, cursorY + ch / 2, dir, 1, idx, rootCenter);
        cursorY += ch + VERTICAL_GAP;
      });
      continue;
    }

    // 经典双向导图（both）：左右平衡分布
    const rightChildren: Array<{ id: string; branchIndex: number }> = [];
    const leftChildren: Array<{ id: string; branchIndex: number }> = [];

    root.children.forEach((cid, idx) => {
      const child = doc.nodes[cid];
      if (!child) return;
      const assignedSide = child.side ?? (idx % 2 === 0 ? 'right' : 'left');
      if (assignedSide === 'left') {
        leftChildren.push({ id: cid, branchIndex: idx });
      } else {
        rightChildren.push({ id: cid, branchIndex: idx });
      }
    });

    if (rightChildren.length > 0) {
      const totalH = rightChildren.reduce(
        (acc, item, idx) => acc + calcSubtreeHeight(item.id, 1) + (idx > 0 ? VERTICAL_GAP : 0),
        0,
      );
      let cursorY = root.rootY - totalH / 2;
      const anchorX = rx + rootSize.width + HORIZONTAL_GAP;
      for (const item of rightChildren) {
        const ch = calcSubtreeHeight(item.id, 1);
        placeHorizontalBranch(item.id, anchorX, cursorY + ch / 2, 1, 1, item.branchIndex, rootCenter);
        cursorY += ch + VERTICAL_GAP;
      }
    }

    if (leftChildren.length > 0) {
      const totalH = leftChildren.reduce(
        (acc, item, idx) => acc + calcSubtreeHeight(item.id, 1) + (idx > 0 ? VERTICAL_GAP : 0),
        0,
      );
      let cursorY = root.rootY - totalH / 2;
      const anchorX = rx - HORIZONTAL_GAP;
      for (const item of leftChildren) {
        const ch = calcSubtreeHeight(item.id, 1);
        placeHorizontalBranch(item.id, anchorX, cursorY + ch / 2, -1, 1, item.branchIndex, rootCenter);
        cursorY += ch + VERTICAL_GAP;
      }
    }
  }

  return boxes;
}

/** 弹簧阻尼更新所有节点的当前坐标（60Hz），返回是否仍有未收敛的动画 */
export function stepLayoutAnimation(
  boxes: Map<string, NodeLayoutBox>,
  dtSeconds: number,
  skipIds?: Set<string>,
): boolean {
  const alpha = 1 - Math.exp(-16 * Math.min(0.05, Math.max(0.001, dtSeconds)));
  let moving = false;

  for (const box of boxes.values()) {
    if (skipIds?.has(box.id)) continue;
    const dx = box.targetX - box.x;
    const dy = box.targetY - box.y;
    if (Math.abs(dx) < 0.35 && Math.abs(dy) < 0.35) {
      box.x = box.targetX;
      box.y = box.targetY;
    } else {
      box.x += dx * alpha;
      box.y += dy * alpha;
      moving = true;
    }
  }

  return moving;
}

/** 计算父子节点连线的几何与采样折线（供渲染器与右键切割刀共用） */
export function computeEdgeGeometry(
  parentBox: NodeLayoutBox,
  childBox: NodeLayoutBox,
  style: EdgeCurveStyle,
  layout: LayoutDirection,
): EdgeGeometry {
  let start: Vec2;
  let end: Vec2;
  let cp1: Vec2;
  let cp2: Vec2;

  // 目录组织图：根节点→一级用顶部折线，二级及以下用左侧目录缩进折线
  if (layout === 'catalog') {
    if (parentBox.depth === 0) {
      start = new Vec2(parentBox.x + parentBox.width / 2, parentBox.y + parentBox.height);
      end = new Vec2(childBox.x + childBox.width / 2, childBox.y);
      const midY = (start.y + end.y) / 2;
      return {
        parentId: parentBox.id,
        childId: childBox.id,
        start,
        end,
        cp1: new Vec2(start.x, midY),
        cp2: new Vec2(end.x, midY),
        polyline: [start, new Vec2(start.x, midY), new Vec2(end.x, midY), end],
        style: 'orthogonal',
      };
    }
    start = new Vec2(parentBox.x + 12, parentBox.y + parentBox.height);
    end = new Vec2(childBox.x, childBox.y + childBox.height / 2);
    const corner = new Vec2(start.x, end.y);
    return {
      parentId: parentBox.id,
      childId: childBox.id,
      start,
      end,
      cp1: corner,
      cp2: corner,
      polyline: [start, corner, end],
      style: 'orthogonal',
    };
  }

  // 横向时间轴（向下 / 交替）：根节点→一级里程碑走水平主轴，子项沿主轴垂直折线展开
  if (layout === 'timeline' || layout === 'timeline-down') {
    if (parentBox.depth === 0) {
      start = new Vec2(parentBox.x + parentBox.width, parentBox.y + parentBox.height / 2);
      end = new Vec2(childBox.x, childBox.y + childBox.height / 2);
      return {
        parentId: parentBox.id,
        childId: childBox.id,
        start,
        end,
        cp1: start,
        cp2: end,
        polyline: [start, end],
        style: 'straight',
      };
    }
    const isUp = childBox.side === 'up';
    start = new Vec2(
      parentBox.x + 14,
      isUp ? parentBox.y : parentBox.y + parentBox.height,
    );
    end = new Vec2(childBox.x, childBox.y + childBox.height / 2);
    const corner = new Vec2(start.x, end.y);
    return {
      parentId: parentBox.id,
      childId: childBox.id,
      start,
      end,
      cp1: corner,
      cp2: corner,
      polyline: [start, corner, end],
      style: 'orthogonal',
    };
  }

  // 纵向时间轴（向右 / 交替）：根节点→一级沿竖直主轴向下，子项左右水平展开
  if (layout === 'timeline-v' || layout === 'timeline-v-right') {
    if (parentBox.depth === 0) {
      start = new Vec2(parentBox.x + parentBox.width / 2, parentBox.y + parentBox.height);
      end = new Vec2(childBox.x + childBox.width / 2, childBox.y);
      return {
        parentId: parentBox.id,
        childId: childBox.id,
        start,
        end,
        cp1: start,
        cp2: end,
        polyline: [start, end],
        style: 'straight',
      };
    }
    const isLeft = childBox.side === 'left';
    start = new Vec2(
      isLeft ? parentBox.x : parentBox.x + parentBox.width,
      parentBox.y + parentBox.height / 2,
    );
    end = new Vec2(
      isLeft ? childBox.x + childBox.width : childBox.x,
      childBox.y + childBox.height / 2,
    );
    const midX = (start.x + end.x) / 2;
    return {
      parentId: parentBox.id,
      childId: childBox.id,
      start,
      end,
      cp1: new Vec2(midX, start.y),
      cp2: new Vec2(midX, end.y),
      polyline: [start, new Vec2(midX, start.y), new Vec2(midX, end.y), end],
      style: 'orthogonal',
    };
  }

  // 鱼骨图（向右 / 向左）：主干水平延伸 + 45° 斜向鱼刺骨线
  if ((layout === 'fishbone' || layout === 'fishbone-left') && parentBox.depth === 0) {
    const spineY = parentBox.y + parentBox.height / 2;
    const isUp = childBox.side === 'up';
    const isLeftBone = layout === 'fishbone-left';
    start = new Vec2(isLeftBone ? parentBox.x : parentBox.x + parentBox.width, spineY);
    end = new Vec2(
      childBox.x + childBox.width / 2,
      isUp ? childBox.y + childBox.height : childBox.y,
    );
    const spineJoinX = isLeftBone
      ? Math.min(start.x - 12, end.x + 44)
      : Math.max(start.x + 12, end.x - 44);
    const spineJoin = new Vec2(spineJoinX, spineY);
    return {
      parentId: parentBox.id,
      childId: childBox.id,
      start,
      end,
      cp1: spineJoin,
      cp2: spineJoin,
      polyline: [start, spineJoin, end],
      style: 'orthogonal',
    };
  }

  // 树形表格：紧凑直线桥接相邻单元格（支持右键直接划断）
  if (layout === 'tree-table') {
    const midY = childBox.y + childBox.height / 2;
    start = new Vec2(parentBox.x + parentBox.width, midY);
    end = new Vec2(childBox.x, midY);
    return {
      parentId: parentBox.id,
      childId: childBox.id,
      start,
      end,
      cp1: start,
      cp2: end,
      polyline: [start, end],
      style: 'straight',
    };
  }

  if (layout === 'down' || (childBox.side === 'down' && layout !== 'fishbone' && layout !== 'fishbone-left')) {
    start = new Vec2(parentBox.x + parentBox.width / 2, parentBox.y + parentBox.height);
    end = new Vec2(childBox.x + childBox.width / 2, childBox.y);
    const dy = Math.max(24, Math.abs(end.y - start.y) * 0.52);
    cp1 = new Vec2(start.x, start.y + dy);
    cp2 = new Vec2(end.x, end.y - dy);
  } else {
    const isLeft = childBox.side === 'left' || childBox.x + childBox.width / 2 < parentBox.x + parentBox.width / 2;
    start = isLeft
      ? new Vec2(parentBox.x, parentBox.y + parentBox.height / 2)
      : new Vec2(parentBox.x + parentBox.width, parentBox.y + parentBox.height / 2);
    end = isLeft
      ? new Vec2(childBox.x + childBox.width, childBox.y + childBox.height / 2)
      : new Vec2(childBox.x, childBox.y + childBox.height / 2);

    const dx = Math.max(28, Math.abs(end.x - start.x) * 0.54);
    cp1 = new Vec2(start.x + (isLeft ? -dx : dx), start.y);
    cp2 = new Vec2(end.x + (isLeft ? dx : -dx), end.y);
  }

  let polyline: Vec2[];
  if (style === 'straight') {
    polyline = [start, end];
  } else if (style === 'orthogonal') {
    if (layout === 'down' || childBox.side === 'down') {
      const midY = (start.y + end.y) / 2;
      polyline = [start, new Vec2(start.x, midY), new Vec2(end.x, midY), end];
    } else {
      const midX = (start.x + end.x) / 2;
      polyline = [start, new Vec2(midX, start.y), new Vec2(midX, end.y), end];
    }
  } else {
    polyline = sampleCubicBezier(start, cp1, cp2, end, 16);
  }

  return {
    parentId: parentBox.id,
    childId: childBox.id,
    start,
    end,
    cp1,
    cp2,
    polyline,
    style,
  };
}
