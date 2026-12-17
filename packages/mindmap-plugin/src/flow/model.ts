import { pickBestPorts } from './routing';
import {
  FLOW_COLOR_MAP,
  FLOW_SHAPE_DEFAULTS,
  FlowColor,
  FlowDocument,
  FlowEdge,
  FlowNode,
  FlowPort,
  FlowRect,
  FlowRouting,
  FlowShape,
  SnapGuide,
  isContainerShape,
} from './types';

let seqCounter = 0;
export function genFlowId(prefix = 'n'): string {
  seqCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${seqCounter.toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
}

const VALID_SHAPES = new Set<FlowShape>(Object.keys(FLOW_SHAPE_DEFAULTS) as FlowShape[]);
const VALID_PORTS = new Set<FlowPort>(['top', 'right', 'bottom', 'left']);
const VALID_ROUTINGS = new Set<FlowRouting>(['ortho', 'bezier', 'straight']);

export function createFlowNode(
  shape: FlowShape,
  centerX: number,
  centerY: number,
  text?: string,
  color?: FlowColor,
): FlowNode {
  const def = FLOW_SHAPE_DEFAULTS[shape] || FLOW_SHAPE_DEFAULTS.rect;
  return {
    id: genFlowId(isContainerShape(shape) ? 'g' : 'n'),
    shape,
    x: Math.round(centerX - def.w / 2),
    y: Math.round(centerY - def.h / 2),
    w: def.w,
    h: def.h,
    text: text !== undefined ? text : def.defaultText,
    color: color || def.defaultColor,
  };
}

/** 创建一个干净的 Figma 风格默认流程图模板（展示起止、步骤、菱形分支与流动连线） */
export function createDefaultFlowDocument(title = '核心流程'): FlowDocument {
  const n1: FlowNode = {
    id: 'n_start',
    shape: 'pill',
    x: 240,
    y: 40,
    w: 140,
    h: 46,
    text: title || '开始',
    color: 'slate',
  };
  const n2: FlowNode = {
    id: 'n_step1',
    shape: 'rect',
    x: 228,
    y: 144,
    w: 164,
    h: 52,
    text: '方案拆解与实现',
    color: 'blue',
  };
  const n3: FlowNode = {
    id: 'n_check',
    shape: 'diamond',
    x: 234,
    y: 254,
    w: 152,
    h: 86,
    text: '验收通过？',
    color: 'amber',
  };
  const n4: FlowNode = {
    id: 'n_done',
    shape: 'pill',
    x: 240,
    y: 402,
    w: 140,
    h: 46,
    text: '发布上线',
    color: 'emerald',
  };
  const n5: FlowNode = {
    id: 'n_fix',
    shape: 'rect',
    x: 472,
    y: 271,
    w: 150,
    h: 52,
    text: '定位并修复',
    color: 'rose',
  };

  const edges: FlowEdge[] = [
    { id: 'e_1', from: 'n_start', fromPort: 'bottom', to: 'n_step1', toPort: 'top' },
    { id: 'e_2', from: 'n_step1', fromPort: 'bottom', to: 'n_check', toPort: 'top' },
    { id: 'e_3', from: 'n_check', fromPort: 'bottom', to: 'n_done', toPort: 'top', label: '通过', color: 'emerald', animate: true },
    { id: 'e_4', from: 'n_check', fromPort: 'right', to: 'n_fix', toPort: 'left', label: '驳回', color: 'rose', dashed: true },
    { id: 'e_5', from: 'n_fix', fromPort: 'top', to: 'n_step1', toPort: 'right', dashed: true },
  ];

  return {
    version: 1,
    defaultRouting: 'ortho',
    nodes: [n1, n2, n3, n4, n5],
    edges,
  };
}

export function cloneFlowDocument(doc: FlowDocument): FlowDocument {
  return {
    version: 1,
    defaultRouting: doc.defaultRouting,
    nodes: doc.nodes.map((n) => ({ ...n })),
    edges: doc.edges.map((e) => ({ ...e })),
  };
}

export function serializeFlowDocument(doc: FlowDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function parseFlowDocument(raw: string): FlowDocument {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return createDefaultFlowDocument();
  try {
    const obj = JSON.parse(trimmed) as Partial<FlowDocument>;
    const defaultRouting: FlowRouting = VALID_ROUTINGS.has(obj.defaultRouting as FlowRouting)
      ? (obj.defaultRouting as FlowRouting)
      : 'ortho';

    const seenIds = new Set<string>();
    const nodes: FlowNode[] = [];
    if (Array.isArray(obj.nodes)) {
      for (const rawNode of obj.nodes) {
        if (!rawNode || typeof rawNode !== 'object') continue;
        const id = String(rawNode.id || '').trim() || genFlowId('n');
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const shape: FlowShape = VALID_SHAPES.has(rawNode.shape as FlowShape) ? (rawNode.shape as FlowShape) : 'rect';
        const def = FLOW_SHAPE_DEFAULTS[shape];
        const color: FlowColor =
          typeof rawNode.color === 'string' && rawNode.color in FLOW_COLOR_MAP
            ? (rawNode.color as FlowColor)
            : def.defaultColor;
        nodes.push({
          id,
          shape,
          x: Number.isFinite(Number(rawNode.x)) ? Number(rawNode.x) : 0,
          y: Number.isFinite(Number(rawNode.y)) ? Number(rawNode.y) : 0,
          w: Math.max(72, Math.min(1200, Number.isFinite(Number(rawNode.w)) ? Number(rawNode.w) : def.w)),
          h: Math.max(36, Math.min(900, Number.isFinite(Number(rawNode.h)) ? Number(rawNode.h) : def.h)),
          text: typeof rawNode.text === 'string' ? rawNode.text : '',
          color,
        });
      }
    }

    const nodeIds = new Set(nodes.map((n) => n.id));
    const seenEdges = new Set<string>();
    const edges: FlowEdge[] = [];
    if (Array.isArray(obj.edges)) {
      for (const rawEdge of obj.edges) {
        if (!rawEdge || typeof rawEdge !== 'object') continue;
        const from = String(rawEdge.from || '').trim();
        const to = String(rawEdge.to || '').trim();
        if (!from || !to || !nodeIds.has(from) || !nodeIds.has(to)) continue;
        const id = String(rawEdge.id || '').trim() || genFlowId('e');
        if (seenEdges.has(id)) continue;
        seenEdges.add(id);
        const fromPort: FlowPort = VALID_PORTS.has(rawEdge.fromPort as FlowPort) ? (rawEdge.fromPort as FlowPort) : 'bottom';
        const toPort: FlowPort = VALID_PORTS.has(rawEdge.toPort as FlowPort) ? (rawEdge.toPort as FlowPort) : 'top';
        const routing = VALID_ROUTINGS.has(rawEdge.routing as FlowRouting) ? (rawEdge.routing as FlowRouting) : undefined;
        const color =
          typeof rawEdge.color === 'string' && rawEdge.color in FLOW_COLOR_MAP ? (rawEdge.color as FlowColor) : undefined;
        const bendOffset = Number.isFinite(Number(rawEdge.bendOffset)) && Math.abs(Number(rawEdge.bendOffset)) >= 1
          ? Math.round(Number(rawEdge.bendOffset))
          : undefined;
        edges.push({
          id,
          from,
          fromPort,
          to,
          toPort,
          ...(typeof rawEdge.label === 'string' && rawEdge.label.trim() ? { label: rawEdge.label.trim() } : {}),
          ...(routing ? { routing } : {}),
          ...(rawEdge.dashed ? { dashed: true } : {}),
          ...(rawEdge.animate ? { animate: true } : {}),
          ...(color ? { color } : {}),
          ...(bendOffset !== undefined ? { bendOffset } : {}),
        });
      }
    }

    return { version: 1, defaultRouting, nodes, edges };
  } catch {
    return createDefaultFlowDocument();
  }
}

/** Figma 风格磁吸对齐计算：对齐任意静止节点的左/中/右与上/中/下边线 */
export function computeSnapGuides(
  moving: FlowRect,
  targets: FlowNode[],
  threshold = 7,
): { dx: number; dy: number; guides: SnapGuide[] } {
  const mXs = [moving.x, moving.x + moving.w / 2, moving.x + moving.w];
  const mYs = [moving.y, moving.y + moving.h / 2, moving.y + moving.h];

  let bestDx = 0;
  let minAbsDx = threshold + 1;
  let snapX: number | null = null;

  let bestDy = 0;
  let minAbsDy = threshold + 1;
  let snapY: number | null = null;

  for (const t of targets) {
    const tXs = [t.x, t.x + t.w / 2, t.x + t.w];
    const tYs = [t.y, t.y + t.h / 2, t.y + t.h];
    for (const mx of mXs) {
      for (const tx of tXs) {
        const diff = tx - mx;
        if (Math.abs(diff) < minAbsDx) {
          minAbsDx = Math.abs(diff);
          bestDx = diff;
          snapX = tx;
        }
      }
    }
    for (const my of mYs) {
      for (const ty of tYs) {
        const diff = ty - my;
        if (Math.abs(diff) < minAbsDy) {
          minAbsDy = Math.abs(diff);
          bestDy = diff;
          snapY = ty;
        }
      }
    }
  }

  const guides: SnapGuide[] = [];
  const nextX = moving.x + bestDx;
  const nextY = moving.y + bestDy;

  if (snapX !== null && minAbsDx <= threshold) {
    let minY = nextY;
    let maxY = nextY + moving.h;
    for (const t of targets) {
      const tXs = [t.x, t.x + t.w / 2, t.x + t.w];
      if (tXs.some((tx) => Math.abs(tx - snapX!) < 0.8)) {
        minY = Math.min(minY, t.y);
        maxY = Math.max(maxY, t.y + t.h);
      }
    }
    guides.push({ axis: 'x', pos: snapX, from: minY - 18, to: maxY + 18 });
  } else {
    bestDx = 0;
  }

  if (snapY !== null && minAbsDy <= threshold) {
    let minX = nextX;
    let maxX = nextX + moving.w;
    for (const t of targets) {
      const tYs = [t.y, t.y + t.h / 2, t.y + t.h];
      if (tYs.some((ty) => Math.abs(ty - snapY!) < 0.8)) {
        minX = Math.min(minX, t.x);
        maxX = Math.max(maxX, t.x + t.w);
      }
    }
    guides.push({ axis: 'y', pos: snapY, from: minX - 18, to: maxX + 18 });
  } else {
    bestDy = 0;
  }

  return { dx: bestDx, dy: bestDy, guides };
}

/** 计算整个流程图的世界包围盒 */
export function computeFlowBounds(doc: FlowDocument): FlowRect {
  if (doc.nodes.length === 0) return { x: 0, y: 0, w: 600, h: 400 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of doc.nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  return { x: minX, y: minY, w: Math.max(120, maxX - minX), h: Math.max(80, maxY - minY) };
}

/** 一键分层自动排版（拓扑分级 + 环路安全处理，同时自动刷新最佳连接锚点） */
export function autoLayoutFlow(doc: FlowDocument): FlowDocument {
  const next = cloneFlowDocument(doc);
  const regular = next.nodes.filter((n) => !isContainerShape(n.shape));
  if (regular.length === 0) return next;

  const adj = new Map<string, string[]>();
  const inDeg = new Map<string, number>();
  for (const n of regular) {
    adj.set(n.id, []);
    inDeg.set(n.id, 0);
  }
  for (const e of next.edges) {
    if (!adj.has(e.from) || !adj.has(e.to) || e.from === e.to) continue;
    adj.get(e.from)!.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
  }

  // BFS 分层（带访问集合避免环路死循环）
  const level = new Map<string, number>();
  const queue: string[] = [];
  for (const n of regular) {
    if ((inDeg.get(n.id) || 0) === 0) {
      level.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (queue.length === 0) {
    level.set(regular[0].id, 0);
    queue.push(regular[0].id);
  }

  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const lv = level.get(u) || 0;
    for (const v of adj.get(u) || []) {
      if (!level.has(v)) {
        level.set(v, lv + 1);
        queue.push(v);
      }
    }
  }
  // 孤立节点或环内未达节点补齐层级
  for (const n of regular) {
    if (!level.has(n.id)) level.set(n.id, 0);
  }

  const layers = new Map<number, FlowNode[]>();
  for (const n of regular) {
    const lv = level.get(n.id) || 0;
    const list = layers.get(lv) || [];
    list.push(n);
    layers.set(lv, list);
  }

  const GAP_X = 64;
  const GAP_Y = 66;
  const sortedLevels = [...layers.keys()].sort((a, b) => a - b);
  let curY = 48;

  for (const lv of sortedLevels) {
    const row = layers.get(lv)!;
    const totalW = row.reduce((sum, n) => sum + n.w, 0) + GAP_X * Math.max(0, row.length - 1);
    const maxH = Math.max(...row.map((n) => n.h));
    let curX = Math.round(360 - totalW / 2);
    for (const n of row) {
      n.x = curX;
      n.y = Math.round(curY + (maxH - n.h) / 2);
      curX += n.w + GAP_X;
    }
    curY += maxH + GAP_Y;
  }

  // 根据新坐标自动选择最顺滑的出入锚点（回流边走侧边绕行，绝不穿越中间层级）
  const byId = new Map(next.nodes.map((n) => [n.id, n]));
  for (const e of next.edges) {
    const f = byId.get(e.from);
    const t = byId.get(e.to);
    if (!f || !t) continue;
    const lvF = level.get(f.id) ?? 0;
    const lvT = level.get(t.id) ?? 0;
    if (lvF > lvT) {
      // 回流到上一层：从右侧绕回目标右侧（若源在目标左侧则走左侧）
      delete e.bendOffset;
      const goRight = f.x + f.w / 2 >= t.x + t.w / 2;
      e.fromPort = goRight ? 'right' : 'left';
      e.toPort = goRight ? 'right' : 'left';
    } else if (lvF === lvT) {
      delete e.bendOffset;
      e.fromPort = f.x <= t.x ? 'right' : 'left';
      e.toPort = f.x <= t.x ? 'left' : 'right';
    } else {
      delete e.bendOffset;
      const best = pickBestPorts(f, t);
      e.fromPort = best.fromPort;
      e.toPort = best.toPort;
    }
  }

  return next;
}

function escapeMermaidLabel(text: string): string {
  return String(text || '')
    .replace(/\r?\n/g, '<br/>')
    .replace(/"/g, "'")
    .trim();
}

/** 一键导出为符合 Weave 规范的 Mermaid flowchart 代码块 */
export function flowToMermaid(doc: FlowDocument): string {
  const lines: string[] = ['```mermaid', 'flowchart TD'];
  const idMap = new Map<string, string>();
  let idx = 0;

  for (const n of doc.nodes) {
    if (isContainerShape(n.shape)) continue;
    idx += 1;
    const mid = `N${idx}`;
    idMap.set(n.id, mid);
    const label = escapeMermaidLabel(n.text) || `节点 ${idx}`;
    if (n.shape === 'pill') lines.push(`    ${mid}(["${label}"])`);
    else if (n.shape === 'diamond') lines.push(`    ${mid}{"${label}"}`);
    else if (n.shape === 'subprocess') lines.push(`    ${mid}[["${label}"]]`);
    else if (n.shape === 'parallelogram') lines.push(`    ${mid}[/"${label}"/]`);
    else if (n.shape === 'trapezoid') lines.push(`    ${mid}[/"${label}"\\]`);
    else if (n.shape === 'manual') lines.push(`    ${mid}[\\"${label}"/]`);
    else if (n.shape === 'hexagon') lines.push(`    ${mid}{{"${label}"}}`);
    else if (n.shape === 'cylinder') lines.push(`    ${mid}[("${label}")]`);
    else if (n.shape === 'circle') lines.push(`    ${mid}(("${label}"))`);
    else if (n.shape === 'doublecircle') lines.push(`    ${mid}((("${label}")))`);
    else lines.push(`    ${mid}["${label}"]`);
  }

  let eIdx = 0;
  const animEdges: string[] = [];
  for (const e of doc.edges) {
    const f = idMap.get(e.from);
    const t = idMap.get(e.to);
    if (!f || !t) continue;
    eIdx += 1;
    const eid = `e${eIdx}`;
    const arrow = e.dashed ? '-.->' : '-->';
    const labelPart = e.label?.trim() ? `|"${escapeMermaidLabel(e.label)}"|` : '';
    const prefix = e.animate ? `${eid}@` : '';
    lines.push(`    ${f} ${prefix}${arrow}${labelPart} ${t}`);
    if (e.animate) animEdges.push(eid);
  }

  for (const eid of animEdges) {
    lines.push(`    ${eid}@{ animate: true }`);
  }

  lines.push('```');
  return lines.join('\n');
}
