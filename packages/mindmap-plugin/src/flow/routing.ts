import { FlowEdge, FlowNode, FlowPort, FlowRouting, isContainerShape } from './types';

export interface Point {
  x: number;
  y: number;
}

export interface FlowEdgeGeometry {
  d: string;
  points: Point[];
  labelPos: Point;
  endAngle: number;
  routing: FlowRouting;
  bezier?: { p1: Point; c1: Point; c2: Point; p2: Point };
  bendHandle?: { x: number; y: number; axis: 'x' | 'y' };
  /** 渲染时写入的标签胶囊真实世界矩形（供精准点击与刀光单切标签使用） */
  labelRect?: { x: number; y: number; w: number; h: number };
}

export const ALL_PORTS: FlowPort[] = ['top', 'right', 'bottom', 'left'];

export function getPortPoint(node: FlowNode, port: FlowPort): Point {
  switch (port) {
    case 'top':
      return { x: node.x + node.w / 2, y: node.y };
    case 'right':
      return { x: node.x + node.w, y: node.y + node.h / 2 };
    case 'bottom':
      return { x: node.x + node.w / 2, y: node.y + node.h };
    case 'left':
      return { x: node.x, y: node.y + node.h / 2 };
  }
}

export function getPortNormal(port: FlowPort): Point {
  switch (port) {
    case 'top':
      return { x: 0, y: -1 };
    case 'right':
      return { x: 1, y: 0 };
    case 'bottom':
      return { x: 0, y: 1 };
    case 'left':
      return { x: -1, y: 0 };
  }
}

export function oppositePort(port: FlowPort): FlowPort {
  if (port === 'top') return 'bottom';
  if (port === 'bottom') return 'top';
  if (port === 'left') return 'right';
  return 'left';
}

export function pickBestPorts(from: FlowNode, to: FlowNode): { fromPort: FlowPort; toPort: FlowPort } {
  const cx1 = from.x + from.w / 2;
  const cy1 = from.y + from.h / 2;
  const cx2 = to.x + to.w / 2;
  const cy2 = to.y + to.h / 2;
  const dx = cx2 - cx1;
  const dy = cy2 - cy1;

  if (Math.abs(dx) > Math.abs(dy) * 1.15) {
    return dx >= 0 ? { fromPort: 'right', toPort: 'left' } : { fromPort: 'left', toPort: 'right' };
  }
  return dy >= 0 ? { fromPort: 'bottom', toPort: 'top' } : { fromPort: 'top', toPort: 'bottom' };
}

/** 清理共线与重合点，保证折线转角干净 */
function simplifyOrthoPoints(pts: Point[]): Point[] {
  const dedup: Point[] = [];
  for (const p of pts) {
    const last = dedup[dedup.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 0.5) {
      dedup.push({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });
    }
  }
  if (dedup.length <= 2) return dedup;
  const out: Point[] = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i++) {
    const a = out[out.length - 1];
    const b = dedup[i];
    const c = dedup[i + 1];
    const sameX = Math.abs(a.x - b.x) < 0.8 && Math.abs(b.x - c.x) < 0.8;
    const sameY = Math.abs(a.y - b.y) < 0.8 && Math.abs(b.y - c.y) < 0.8;
    if (!sameX && !sameY) out.push(b);
  }
  out.push(dedup[dedup.length - 1]);
  return out;
}

/** 生成 Figma / ProcessOn 风格的 90° 正交折线点列（支持中段手动偏移 bendOffset） */
export function buildOrthoPoints(
  p1: Point,
  port1: FlowPort,
  p2: Point,
  port2: FlowPort,
  stub = 26,
  bendOffset = 0,
): Point[] {
  const n1 = getPortNormal(port1);
  const n2 = getPortNormal(port2);
  const s1: Point = { x: p1.x + n1.x * stub, y: p1.y + n1.y * stub };
  const s2: Point = { x: p2.x + n2.x * stub, y: p2.y + n2.y * stub };

  const horiz1 = port1 === 'left' || port1 === 'right';
  const horiz2 = port2 === 'left' || port2 === 'right';

  const pts: Point[] = [p1, s1];

  if (horiz1 && horiz2) {
    const facing = (port1 === 'right' && s1.x <= s2.x) || (port1 === 'left' && s1.x >= s2.x);
    if (facing && port1 !== port2) {
      const midX = (s1.x + s2.x) / 2 + bendOffset;
      pts.push({ x: midX, y: s1.y }, { x: midX, y: s2.y });
    } else if (port1 === port2) {
      const outerX = (port1 === 'right' ? Math.max(s1.x, s2.x) : Math.min(s1.x, s2.x)) + bendOffset;
      pts.push({ x: outerX, y: s1.y }, { x: outerX, y: s2.y });
    } else {
      const midY = (s1.y + s2.y) / 2 + bendOffset;
      pts.push({ x: s1.x, y: midY }, { x: s2.x, y: midY });
    }
  } else if (!horiz1 && !horiz2) {
    const facing = (port1 === 'bottom' && s1.y <= s2.y) || (port1 === 'top' && s1.y >= s2.y);
    if (facing && port1 !== port2) {
      const midY = (s1.y + s2.y) / 2 + bendOffset;
      pts.push({ x: s1.x, y: midY }, { x: s2.x, y: midY });
    } else if (port1 === port2) {
      const outerY = (port1 === 'bottom' ? Math.max(s1.y, s2.y) : Math.min(s1.y, s2.y)) + bendOffset;
      pts.push({ x: s1.x, y: outerY }, { x: s2.x, y: outerY });
    } else {
      const midX = (s1.x + s2.x) / 2 + bendOffset;
      pts.push({ x: midX, y: s1.y }, { x: midX, y: s2.y });
    }
  } else if (horiz1 && !horiz2) {
    const clearX = (port1 === 'right' && s2.x >= s1.x) || (port1 === 'left' && s2.x <= s1.x);
    const clearY = (port2 === 'top' && s1.y <= s2.y) || (port2 === 'bottom' && s1.y >= s2.y);
    if (clearX && clearY && Math.abs(bendOffset) < 1) {
      pts.push({ x: s2.x, y: s1.y });
    } else {
      const midY = (s1.y + s2.y) / 2 + bendOffset;
      pts.push({ x: s1.x, y: midY }, { x: s2.x, y: midY });
    }
  } else {
    const clearY = (port1 === 'bottom' && s2.y >= s1.y) || (port1 === 'top' && s2.y <= s1.y);
    const clearX = (port2 === 'left' && s1.x <= s2.x) || (port2 === 'right' && s1.x >= s2.x);
    if (clearY && clearX && Math.abs(bendOffset) < 1) {
      pts.push({ x: s1.x, y: s2.y });
    } else {
      const midX = (s1.x + s2.x) / 2 + bendOffset;
      pts.push({ x: midX, y: s1.y }, { x: midX, y: s2.y });
    }
  }

  pts.push(s2, p2);
  return simplifyOrthoPoints(pts);
}

/** 将折线点列转为圆角 SVG path（拐角半径自动受限于相邻边长的一半，绝不鼓包） */
export function polylineToRoundedSvgPath(pts: Point[], radius = 10): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  if (pts.length === 2) return `M ${pts[0].x} ${pts[0].y} L ${pts[1].x} ${pts[1].y}`;

  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(radius, d1 * 0.45, d2 * 0.45);
    if (r < 0.8) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }
    const pIn = {
      x: curr.x - ((curr.x - prev.x) / d1) * r,
      y: curr.y - ((curr.y - prev.y) / d1) * r,
    };
    const pOut = {
      x: curr.x + ((next.x - curr.x) / d2) * r,
      y: curr.y + ((next.y - curr.y) / d2) * r,
    };
    d += ` L ${pIn.x.toFixed(1)} ${pIn.y.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${pOut.x.toFixed(1)} ${pOut.y.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

/** 计算折线按弧长 50% 处的中点位置（用于放置连线标签） */
export function polylineMidpoint(pts: Point[]): Point {
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1) return pts[0];
  let total = 0;
  const segs: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    segs.push(len);
    total += len;
  }
  const half = total / 2;
  let acc = 0;
  for (let i = 0; i < segs.length; i++) {
    if (acc + segs[i] >= half || i === segs.length - 1) {
      const t = segs[i] > 0.01 ? (half - acc) / segs[i] : 0.5;
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * t,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * t,
      };
    }
    acc += segs[i];
  }
  return pts[Math.floor(pts.length / 2)];
}

function findOrthoBendHandle(pts: Point[]): { x: number; y: number; axis: 'x' | 'y' } | undefined {
  if (pts.length < 3) return undefined;
  const startIdx = pts.length >= 4 ? 1 : 0;
  const endIdx = pts.length >= 4 ? pts.length - 2 : pts.length - 1;
  let bestIdx = -1;
  let bestLen = 0;
  for (let i = startIdx; i < endIdx; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      bestIdx = i;
    }
  }
  if (bestIdx < 0 || bestLen < 16) return undefined;
  const a = pts[bestIdx];
  const b = pts[bestIdx + 1];
  const isVerticalSeg = Math.abs(b.x - a.x) < Math.abs(b.y - a.y);
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    // 竖直段沿 X 左右推，水平段沿 Y 上下推
    axis: isVerticalSeg ? 'x' : 'y',
  };
}

export function buildEdgeGeometry(
  fromNode: FlowNode,
  toNode: FlowNode,
  edge: Pick<FlowEdge, 'fromPort' | 'toPort' | 'routing' | 'bendOffset'>,
  defaultRouting: FlowRouting = 'ortho',
): FlowEdgeGeometry {
  const p1 = getPortPoint(fromNode, edge.fromPort);
  const p2 = getPortPoint(toNode, edge.toPort);
  const routing: FlowRouting = edge.routing || defaultRouting;

  if (routing === 'straight') {
    const pts = [p1, p2];
    const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
    return {
      d: `M ${p1.x} ${p1.y} L ${p2.x} ${p2.y}`,
      points: pts,
      labelPos: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
      endAngle: angle,
      routing,
    };
  }

  if (routing === 'bezier') {
    const n1 = getPortNormal(edge.fromPort);
    const n2 = getPortNormal(edge.toPort);
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const handle = Math.max(42, Math.min(140, dist * 0.42));
    const c1: Point = { x: p1.x + n1.x * handle, y: p1.y + n1.y * handle };
    const c2: Point = { x: p2.x + n2.x * handle, y: p2.y + n2.y * handle };

    const sample: Point[] = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      const mt = 1 - t;
      sample.push({
        x: mt * mt * mt * p1.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t * t * t * p2.x,
        y: mt * mt * mt * p1.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t * t * t * p2.y,
      });
    }
    const labelPos = sample[8];
    const prev = sample[15];
    return {
      d: `M ${p1.x} ${p1.y} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${p2.x} ${p2.y}`,
      points: sample,
      labelPos,
      endAngle: Math.atan2(p2.y - prev.y, p2.x - prev.x),
      routing,
      bezier: { p1, c1, c2, p2 },
    };
  }

  // 默认：90° 圆角正交折线（支持手动 bendOffset 偏移）
  const pts = buildOrthoPoints(p1, edge.fromPort, p2, edge.toPort, 26, edge.bendOffset || 0);
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2] || p1;
  return {
    d: polylineToRoundedSvgPath(pts, 10),
    points: pts,
    labelPos: polylineMidpoint(pts),
    endAngle: Math.atan2(last.y - prev.y, last.x - prev.x),
    routing,
    bendHandle: findOrthoBendHandle(pts),
  };
}

export function buildPreviewEdgePath(
  p1: Point,
  port1: FlowPort,
  cursorX: number,
  cursorY: number,
  routing: FlowRouting,
  targetPort?: FlowPort,
): string {
  const p2 = { x: cursorX, y: cursorY };
  const inferredTarget: FlowPort = targetPort || oppositePort(port1);
  if (routing === 'straight') {
    return `M ${p1.x} ${p1.y} L ${p2.x} ${p2.y}`;
  }
  if (routing === 'bezier') {
    const n1 = getPortNormal(port1);
    const n2 = getPortNormal(inferredTarget);
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const h = Math.max(36, Math.min(120, dist * 0.4));
    const c1 = { x: p1.x + n1.x * h, y: p1.y + n1.y * h };
    const c2 = { x: p2.x + n2.x * h, y: p2.y + n2.y * h };
    return `M ${p1.x} ${p1.y} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${p2.x} ${p2.y}`;
  }
  const pts = buildOrthoPoints(p1, port1, p2, inferredTarget, 22);
  return polylineToRoundedSvgPath(pts, 9);
}

/** 计算点到折线的最短距离，用于精准点击连线 */
export function distanceToPolyline(px: number, py: number, pts: Point[]): number {
  let min = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i].x;
    const ay = pts[i].y;
    const bx = pts[i + 1].x;
    const by = pts[i + 1].y;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
    const d = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
    if (d < min) min = d;
  }
  return min;
}

/** 按真实几何轮廓做精准命中检测（菱形/平行四边形/圆/三角形不误触空白角；分组与泳道仅标题区与边框可点选） */
export function hitTestNode(node: FlowNode, wx: number, wy: number): boolean {
  if (wx < node.x || wx > node.x + node.w || wy < node.y || wy > node.y + node.h) {
    return false;
  }
  if (node.shape === 'diamond') {
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    return Math.abs(wx - cx) / (node.w / 2) + Math.abs(wy - cy) / (node.h / 2) <= 1.04;
  }
  if (node.shape === 'circle' || node.shape === 'doublecircle') {
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    const rx = node.w / 2;
    const ry = node.h / 2;
    return ((wx - cx) * (wx - cx)) / (rx * rx) + ((wy - cy) * (wy - cy)) / (ry * ry) <= 1.06;
  }
  if (node.shape === 'parallelogram') {
    const skew = Math.min(26, node.w * 0.14);
    const t = (wy - node.y) / Math.max(1, node.h);
    const leftEdge = node.x + skew * (1 - t);
    const rightEdge = node.x + node.w - skew * t;
    return wx >= leftEdge - 2 && wx <= rightEdge + 2;
  }
  if (node.shape === 'triangle') {
    const t = (wy - node.y) / Math.max(1, node.h);
    const halfSpan = (node.w / 2) * Math.max(0.08, t);
    const cx = node.x + node.w / 2;
    return Math.abs(wx - cx) <= halfSpan + 3;
  }
  if (isContainerShape(node.shape)) {
    const headerH = node.shape === 'swimlane' ? 40 : 34;
    const inHeader = wy <= node.y + headerH;
    const onBorder =
      wx <= node.x + 12 ||
      wx >= node.x + node.w - 12 ||
      wy <= node.y + 12 ||
      wy >= node.y + node.h - 12;
    return inHeader || onBorder;
  }
  return true;
}
