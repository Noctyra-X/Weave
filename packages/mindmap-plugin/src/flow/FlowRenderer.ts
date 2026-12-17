import { Camera } from '../core/camera';
import { drawRoundedRectPath, drawTaperedEnergyBlade, EffectEngine } from '../core/effects';
import { RgbaColor, Vec2 } from '../core/math';
import { BackgroundGridStyle, ThemePalette } from '../core/types';
import {
  ALL_PORTS,
  buildEdgeGeometry,
  buildOrthoPoints,
  getPortNormal,
  getPortPoint,
  oppositePort,
  type FlowEdgeGeometry,
  type Point,
} from './routing';
import {
  FLOW_SHAPE_DEFAULTS,
  FlowColor,
  FlowDocument,
  FlowEdge,
  FlowNode,
  FlowPort,
  FlowRouting,
  FlowShape,
  SnapGuide,
  getFlowPalette,
  isContainerShape,
} from './types';

export const EDGE_STROKES_LIGHT: Record<FlowColor, string> = {
  default: '#94a3b8',
  blue: '#3b82f6',
  violet: '#8b5cf6',
  emerald: '#10b981',
  amber: '#f59e0b',
  rose: '#f43f5e',
  slate: '#3f3f46',
};

export const EDGE_STROKES_DARK: Record<FlowColor, string> = {
  default: '#71717a',
  blue: '#60a5fa',
  violet: '#a78bfa',
  emerald: '#34d399',
  amber: '#fbbf24',
  rose: '#fb7185',
  slate: '#a1a1aa',
};

export interface FlowQuickHandle {
  nodeId: string;
  port: FlowPort;
  wx: number;
  wy: number;
}

export interface FlowRenderState {
  doc: FlowDocument;
  camera: Camera;
  theme: ThemePalette;
  isDark: boolean;
  canvasBgColor: string;
  backgroundGrid: BackgroundGridStyle;
  readOnly: boolean;
  nowSec: number;

  selectedNodeIds: Set<string>;
  selectedEdgeId: string | null;
  hoveredNodeId: string | null;
  hoveredEdgeId: string | null;
  hoveredPort: { nodeId: string; port: FlowPort } | null;
  hoveredBendEdgeId: string | null;
  editingNodeId: string | null;
  editingEdgeId: string | null;

  snapGuides: SnapGuide[];

  connectPreview: {
    fromNodeId: string;
    fromPort: FlowPort;
    cursorX: number;
    cursorY: number;
    hoverTarget: { nodeId: string; port: FlowPort } | null;
  } | null;

  blade: {
    startWorld: Point;
    curWorld: Point;
    hitEdgeIds: Set<string>;
    hitLabelEdgeIds: Set<string>;
    hitNodeIds: Set<string>;
    bladeColor: string;
    bladeHitColor: string;
    bladeGlowSize: number;
    bladeCoreColor: string;
  } | null;

  marquee: {
    startWorldX: number;
    startWorldY: number;
    curWorldX: number;
    curWorldY: number;
  } | null;

  ghostShape: {
    shape: FlowShape;
    x: number;
    y: number;
    w: number;
    h: number;
    text: string;
    color: FlowColor;
  } | null;

  effects: EffectEngine;
}

const FONT_FAMILY = 'var(--font-interface, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif)';

/** 计算节点四向快捷连接/新增把手的世界坐标（略微外置，不遮挡文字和四角缩放把手） */
export function getQuickHandleWorldPos(node: FlowNode, port: FlowPort, scale: number): Point {
  const pt = getPortPoint(node, port);
  const n = getPortNormal(port);
  const offset = 15 / Math.max(0.55, Math.min(1.3, scale));
  return { x: pt.x + n.x * offset, y: pt.y + n.y * offset };
}

/** 计算节点四角缩放把手的世界坐标 */
export function getResizeHandleWorldPos(node: FlowNode, corner: 'nw' | 'ne' | 'sw' | 'se'): Point {
  return {
    x: corner === 'nw' || corner === 'sw' ? node.x : node.x + node.w,
    y: corner === 'nw' || corner === 'ne' ? node.y : node.y + node.h,
  };
}

/** 构造单个图形的 Canvas 2D 路径（覆盖全部 23 种流程图与架构图形） */
export function traceFlowShapePath(ctx: CanvasRenderingContext2D, shape: FlowShape, x: number, y: number, w: number, h: number): void {
  if (shape === 'pill') {
    drawRoundedRectPath(ctx, x, y, w, h, h / 2);
    return;
  }
  if (shape === 'circle' || shape === 'doublecircle') {
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.closePath();
    return;
  }
  if (shape === 'diamond') {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const pts: Point[] = [
      { x: cx, y },
      { x: x + w, y: cy },
      { x: cx, y: y + h },
      { x, y: cy },
    ];
    traceRoundedPolygon(ctx, pts, Math.min(6, w * 0.06, h * 0.08));
    return;
  }
  if (shape === 'parallelogram') {
    const skew = Math.min(26, w * 0.14);
    const pts: Point[] = [
      { x: x + skew, y },
      { x: x + w, y },
      { x: x + w - skew, y: y + h },
      { x, y: y + h },
    ];
    traceRoundedPolygon(ctx, pts, 5);
    return;
  }
  if (shape === 'manual') {
    // 人工操作：上宽下窄倒梯形
    const inset = Math.min(24, w * 0.14);
    const pts: Point[] = [
      { x, y },
      { x: x + w, y },
      { x: x + w - inset, y: y + h },
      { x: x + inset, y: y + h },
    ];
    traceRoundedPolygon(ctx, pts, 5);
    return;
  }
  if (shape === 'trapezoid') {
    // 汇总 / 循环上限：上窄下宽正梯形
    const inset = Math.min(24, w * 0.14);
    const pts: Point[] = [
      { x: x + inset, y },
      { x: x + w - inset, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ];
    traceRoundedPolygon(ctx, pts, 5);
    return;
  }
  if (shape === 'hexagon') {
    // 准备 / 预处理：水平六边形
    const tip = Math.min(22, w * 0.15);
    const cy = y + h / 2;
    const pts: Point[] = [
      { x: x + tip, y },
      { x: x + w - tip, y },
      { x: x + w, y: cy },
      { x: x + w - tip, y: y + h },
      { x: x + tip, y: y + h },
      { x, y: cy },
    ];
    traceRoundedPolygon(ctx, pts, 5);
    return;
  }
  if (shape === 'triangle') {
    // 合并 / 提取：等腰三角形
    const pts: Point[] = [
      { x: x + w / 2, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ];
    traceRoundedPolygon(ctx, pts, 6);
    return;
  }
  if (shape === 'delay') {
    // 等待 / 延迟：左直右半圆 D 形
    const r = Math.min(h / 2, w * 0.38);
    const lr = 7;
    ctx.beginPath();
    ctx.moveTo(x + lr, y);
    ctx.lineTo(x + w - r, y);
    ctx.arc(x + w - r, y + h / 2, h / 2, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(x + lr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - lr);
    ctx.lineTo(x, y + lr);
    ctx.quadraticCurveTo(x, y, x + lr, y);
    ctx.closePath();
    return;
  }
  if (shape === 'document' || shape === 'multidoc') {
    // 单文档 / 多文档主卡（底边柔和波浪线）
    const ox = shape === 'multidoc' ? 0 : 0;
    const dw = shape === 'multidoc' ? w - 8 : w;
    const dh = shape === 'multidoc' ? h - 8 : h;
    const oy = shape === 'multidoc' ? y + 8 : y;
    const wave = Math.min(11, dh * 0.18);
    const r = 7;
    ctx.beginPath();
    ctx.moveTo(x + ox + r, oy);
    ctx.lineTo(x + ox + dw - r, oy);
    ctx.quadraticCurveTo(x + ox + dw, oy, x + ox + dw, oy + r);
    ctx.lineTo(x + ox + dw, oy + dh - wave);
    ctx.bezierCurveTo(
      x + ox + dw * 0.72,
      oy + dh - wave * 2.1,
      x + ox + dw * 0.28,
      oy + dh + wave * 0.9,
      x + ox,
      oy + dh - wave * 0.7,
    );
    ctx.lineTo(x + ox, oy + r);
    ctx.quadraticCurveTo(x + ox, oy, x + ox + r, oy);
    ctx.closePath();
    return;
  }
  if (shape === 'cylinder') {
    const rx = w / 2;
    const ry = Math.min(13, h * 0.2);
    const topY = y + ry;
    const botY = y + h - ry;
    ctx.beginPath();
    ctx.ellipse(x + rx, topY, rx, ry, 0, Math.PI, Math.PI * 2);
    ctx.lineTo(x + w, botY);
    ctx.ellipse(x + rx, botY, rx, ry, 0, 0, Math.PI);
    ctx.closePath();
    return;
  }
  if (shape === 'queue') {
    // 横向消息队列管道（右端立体椭圆开口）
    const rx = Math.min(12, w * 0.11);
    const ry = h / 2;
    ctx.beginPath();
    ctx.ellipse(x + rx, y + ry, rx, ry, 0, Math.PI / 2, (Math.PI * 3) / 2);
    ctx.lineTo(x + w - rx, y);
    ctx.ellipse(x + w - rx, y + ry, rx, ry, 0, -Math.PI / 2, Math.PI / 2);
    ctx.closePath();
    return;
  }
  if (shape === 'cloud') {
    // 柔和对称云朵轮廓（外部服务 / 云平台）
    ctx.beginPath();
    ctx.moveTo(x + w * 0.24, y + h * 0.84);
    ctx.bezierCurveTo(x + w * 0.04, y + h * 0.84, x + w * 0.02, y + h * 0.48, x + w * 0.18, y + h * 0.42);
    ctx.bezierCurveTo(x + w * 0.16, y + h * 0.16, x + w * 0.42, y + h * 0.06, x + w * 0.56, y + h * 0.2);
    ctx.bezierCurveTo(x + w * 0.68, y + h * 0.08, x + w * 0.88, y + h * 0.18, x + w * 0.86, y + h * 0.4);
    ctx.bezierCurveTo(x + w * 0.99, y + h * 0.46, x + w * 0.98, y + h * 0.84, x + w * 0.78, y + h * 0.84);
    ctx.closePath();
    return;
  }
  if (shape === 'note') {
    const fold = Math.min(16, w * 0.12, h * 0.24);
    const r = 7;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - fold, y);
    ctx.lineTo(x + w, y + fold);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    return;
  }
  if (shape === 'group' || shape === 'swimlane') {
    drawRoundedRectPath(ctx, x, y, w, h, shape === 'swimlane' ? 10 : 14);
    return;
  }
  drawRoundedRectPath(ctx, x, y, w, h, shape === 'card' || shape === 'actor' ? 12 : 10);
}

function traceRoundedPolygon(ctx: CanvasRenderingContext2D, pts: Point[], radius: number): void {
  const n = pts.length;
  if (n < 3) return;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(radius, d1 * 0.4, d2 * 0.4);
    const pIn = { x: curr.x - ((curr.x - prev.x) / d1) * r, y: curr.y - ((curr.y - prev.y) / d1) * r };
    const pOut = { x: curr.x + ((next.x - curr.x) / d2) * r, y: curr.y + ((next.y - curr.y) / d2) * r };
    if (i === 0) ctx.moveTo(pIn.x, pIn.y);
    else ctx.lineTo(pIn.x, pIn.y);
    ctx.quadraticCurveTo(curr.x, curr.y, pOut.x, pOut.y);
  }
  ctx.closePath();
}

function traceRoundedPolyline(ctx: CanvasRenderingContext2D, pts: Point[], radius = 10): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(radius, d1 * 0.45, d2 * 0.45);
    if (r < 0.8) {
      ctx.lineTo(curr.x, curr.y);
      continue;
    }
    const pIn = { x: curr.x - ((curr.x - prev.x) / d1) * r, y: curr.y - ((curr.y - prev.y) / d1) * r };
    const pOut = { x: curr.x + ((next.x - curr.x) / d2) * r, y: curr.y + ((next.y - curr.y) / d2) * r };
    ctx.lineTo(pIn.x, pIn.y);
    ctx.quadraticCurveTo(curr.x, curr.y, pOut.x, pOut.y);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const rawLines = (text || '').split(/\r?\n/);
  const out: string[] = [];
  const safeMax = Math.max(24, maxWidth);
  for (const raw of rawLines) {
    if (!raw) {
      out.push('');
      continue;
    }
    let cur = '';
    for (const ch of raw) {
      const next = cur + ch;
      if (cur && ctx.measureText(next).width > safeMax) {
        out.push(cur);
        cur = ch;
      } else {
        cur = next;
      }
    }
    if (cur) out.push(cur);
  }
  return out.length > 0 ? out : [''];
}

export class FlowRenderer {
  private fontFamily = 'sans-serif';

  setFontFamily(font: string): void {
    if (font && font.trim()) this.fontFamily = font;
  }

  /** 绘制完整 60fps 单帧：背景纹理 → 分组 → 连线与标签 → 节点 → 快捷把手/缩放点 → 预览/对齐线/框选 → 刀光与粒子特效 */
  render(ctx: CanvasRenderingContext2D, state: FlowRenderState, dpr: number): Map<string, FlowEdgeGeometry> {
    const { camera, theme } = state;
    const { width: vw, height: vh } = camera.getViewport();

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh);

    // 1. 背景纹理（屏幕空间直接绘制，随阻尼相机丝滑缩放无锯齿）
    this.drawBackgroundGrid(ctx, state, vw, vh);

    // 2. 进入世界坐标系绘制所有矢量图形
    ctx.save();
    ctx.translate(vw / 2, vh / 2);
    ctx.scale(camera.currentScale, camera.currentScale);
    ctx.translate(-camera.location.x, -camera.location.y);

    const byId = new Map<string, FlowNode>();
    const groups: FlowNode[] = [];
    const normals: FlowNode[] = [];
    for (const n of state.doc.nodes) {
      byId.set(n.id, n);
      if (isContainerShape(n.shape)) groups.push(n);
      else normals.push(n);
    }

    // 2a. 分组容器（最底层）
    for (const g of groups) {
      this.drawGroup(ctx, g, state);
    }

    // 2b. 连线与分支标签
    const edgeGeomMap = new Map<string, FlowEdgeGeometry>();
    for (const edge of state.doc.edges) {
      const fn = byId.get(edge.from);
      const tn = byId.get(edge.to);
      if (!fn || !tn) continue;
      const geom = buildEdgeGeometry(fn, tn, edge, state.doc.defaultRouting);
      edgeGeomMap.set(edge.id, geom);
      this.drawEdge(ctx, edge, geom, state);
    }

    // 2c. 所有普通节点
    for (const n of normals) {
      this.drawNode(ctx, n, state);
    }

    // 2d. 节点交互把手（四向 FigJam `+` 快捷连接点 + 四角 Figma 缩放点）
    if (!state.readOnly) {
      this.drawNodeAffordances(ctx, normals, groups, state);
    }

    // 2e. 左侧图形栏拖入时的真实图形半透明预览
    if (state.ghostShape) {
      this.drawGhostShape(ctx, state.ghostShape, state.isDark);
    }

    // 2f. Figma 品红磁吸对齐线
    this.drawSnapGuides(ctx, state.snapGuides, camera.currentScale);

    // 2g. 连线拖拽实时预览线 + 目标端口吸附环
    if (state.connectPreview) {
      this.drawConnectPreview(ctx, state, byId);
    }

    // 2h. Shift 框选矩形
    if (state.marquee) {
      this.drawMarquee(ctx, state.marquee, camera.currentScale);
    }

    ctx.restore();

    // 3. 屏幕空间绘制右键能量光刃 + 全套 MindMap 粒子/碎裂/SDF 视口内发光特效（与 MindMap 粗细、颜色完全一致）
    if (state.blade) {
      const hasHit =
        state.blade.hitEdgeIds.size > 0 ||
        state.blade.hitLabelEdgeIds.size > 0 ||
        state.blade.hitNodeIds.size > 0;
      const tail = camera.worldToScreen(new Vec2(state.blade.startWorld.x, state.blade.startWorld.y));
      const head = camera.worldToScreen(new Vec2(state.blade.curWorld.x, state.blade.curWorld.y));
      const color = RgbaColor.parse(hasHit ? state.blade.bladeHitColor || '#ef4444' : state.blade.bladeColor || '#ef4444');
      const halfW = hasHit ? 4.8 : 3.4;
      drawTaperedEnergyBlade(
        ctx,
        tail,
        head,
        color,
        halfW,
        1,
        state.blade.bladeGlowSize,
        state.blade.bladeCoreColor,
      );
    }

    state.effects.render(ctx, camera, theme);

    ctx.restore();
    return edgeGeomMap;
  }

  private drawBackgroundGrid(ctx: CanvasRenderingContext2D, state: FlowRenderState, vw: number, vh: number): void {
    if (state.canvasBgColor) {
      ctx.save();
      ctx.fillStyle = state.canvasBgColor;
      ctx.fillRect(0, 0, vw, vh);
      ctx.restore();
    }
    if (state.backgroundGrid === 'none') return;
    const { camera, isDark } = state;
    const scale = camera.currentScale;
    let step = 24;
    while (step * scale < 14) step *= 2;
    while (step * scale > 56) step /= 2;

    const tl = camera.screenToWorld(new Vec2(0, 0));
    const br = camera.screenToWorld(new Vec2(vw, vh));
    const startX = Math.floor(tl.x / step) * step;
    const startY = Math.floor(tl.y / step) * step;

    ctx.save();
    if (state.backgroundGrid === 'grid') {
      ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.055)' : 'rgba(15, 23, 42, 0.055)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let wx = startX; wx <= br.x; wx += step) {
        const sx = Math.round(camera.worldToScreen(new Vec2(wx, 0)).x) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, vh);
      }
      for (let wy = startY; wy <= br.y; wy += step) {
        const sy = Math.round(camera.worldToScreen(new Vec2(0, wy)).y) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(vw, sy);
      }
      ctx.stroke();
    } else {
      ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.14)';
      const r = Math.max(0.85, Math.min(1.5, 1.15 * Math.sqrt(scale)));
      for (let wx = startX; wx <= br.x; wx += step) {
        const sx = camera.worldToScreen(new Vec2(wx, 0)).x;
        for (let wy = startY; wy <= br.y; wy += step) {
          const sy = camera.worldToScreen(new Vec2(0, wy)).y;
          ctx.fillRect(sx - r * 0.5, sy - r * 0.5, r, r);
        }
      }
    }
    ctx.restore();
  }

  private drawGroup(ctx: CanvasRenderingContext2D, g: FlowNode, state: FlowRenderState): void {
    const pal = getFlowPalette(g.color, state.isDark);
    const selected = state.selectedNodeIds.has(g.id);
    const hovered = state.hoveredNodeId === g.id;

    ctx.save();
    if (g.shape === 'swimlane') {
      // 泳道容器：顶部实心标题条 + 清晰分隔线
      const headH = 38;
      traceFlowShapePath(ctx, 'swimlane', g.x, g.y, g.w, g.h);
      ctx.fillStyle = state.isDark ? 'rgba(24, 24, 27, 0.34)' : 'rgba(248, 250, 252, 0.56)';
      ctx.fill();

      ctx.save();
      ctx.clip();
      ctx.fillStyle = pal.groupFill;
      ctx.fillRect(g.x, g.y, g.w, headH);
      ctx.beginPath();
      ctx.moveTo(g.x, g.y + headH);
      ctx.lineTo(g.x + g.w, g.y + headH);
      ctx.strokeStyle = selected ? '#2563eb' : pal.stroke;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();

      traceFlowShapePath(ctx, 'swimlane', g.x, g.y, g.w, g.h);
      ctx.strokeStyle = selected ? '#2563eb' : pal.stroke;
      ctx.lineWidth = selected ? 2 : hovered ? 1.8 : 1.4;
      ctx.stroke();

      if (state.editingNodeId !== g.id) {
        const label = g.text || '未命名泳道';
        ctx.font = `600 13px ${this.fontFamily}`;
        ctx.fillStyle = pal.text;
        ctx.globalAlpha = g.text ? 0.94 : 0.45;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, g.x + g.w / 2, g.y + headH / 2 + 0.5, g.w - 24);
      }
      ctx.restore();
      return;
    }

    traceFlowShapePath(ctx, 'group', g.x, g.y, g.w, g.h);
    ctx.fillStyle = pal.groupFill;
    ctx.fill();

    ctx.setLineDash(selected ? [] : [6, 4]);
    ctx.strokeStyle = selected ? '#2563eb' : hovered ? pal.stroke : pal.stroke;
    ctx.lineWidth = selected ? 2 : 1.5;
    ctx.stroke();
    ctx.setLineDash([]);

    // FigJam Section 风格左上角标题胶囊
    if (state.editingNodeId !== g.id) {
      const label = g.text || '未命名分组';
      ctx.font = `600 12px ${this.fontFamily}`;
      const tw = ctx.measureText(label).width;
      const pillW = Math.min(g.w - 24, tw + 18);
      const pillH = 24;
      const px = g.x + 10;
      const py = g.y + 8;

      drawRoundedRectPath(ctx, px, py, pillW, pillH, 7);
      ctx.fillStyle = state.isDark ? 'rgba(24, 24, 27, 0.72)' : 'rgba(255, 255, 255, 0.85)';
      ctx.fill();
      ctx.strokeStyle = selected ? 'rgba(37, 99, 235, 0.45)' : 'rgba(148, 163, 184, 0.28)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = pal.text;
      ctx.globalAlpha = g.text ? 0.92 : 0.45;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + 9, py + pillH / 2 + 0.5, pillW - 14);
    }
    ctx.restore();
  }

  private drawNode(ctx: CanvasRenderingContext2D, n: FlowNode, state: FlowRenderState): void {
    const pal = getFlowPalette(n.color, state.isDark);
    const selected = state.selectedNodeIds.has(n.id);
    const hovered = state.hoveredNodeId === n.id;
    const bladeHit = Boolean(state.blade?.hitNodeIds.has(n.id));

    ctx.save();

    const strokeColor = bladeHit
      ? state.blade!.bladeHitColor
      : selected
        ? '#2563eb'
        : hovered
          ? n.color === 'default'
            ? '#60a5fa'
            : pal.stroke
          : pal.stroke;

    // 0. 纯文本标题节点：无底色边框，悬停/选中/受击时显示轻虚线框
    if (n.shape === 'text') {
      if (selected || hovered || bladeHit) {
        drawRoundedRectPath(ctx, n.x, n.y, n.w, n.h, 8);
        ctx.setLineDash(selected || bladeHit ? [] : [4, 3]);
        ctx.strokeStyle = bladeHit ? state.blade!.bladeHitColor : selected ? '#2563eb' : 'rgba(148, 163, 184, 0.55)';
        ctx.lineWidth = bladeHit ? 2 : 1.3;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (state.editingNodeId !== n.id) {
        const displayText = n.text || '双击输入文字';
        ctx.font = `600 15px ${this.fontFamily}`;
        ctx.fillStyle = pal.text;
        ctx.globalAlpha = n.text ? 1 : 0.4;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const lines = wrapTextLines(ctx, displayText, n.w - 16);
        const lh = 21;
        const sy = n.y + n.h / 2 - (lines.length * lh) / 2 + lh / 2;
        for (let i = 0; i < lines.length; i++) {
          ctx.fillText(lines[i], n.x + n.w / 2, sy + i * lh);
        }
      }
      ctx.restore();
      return;
    }

    // 0.5 多文档背景层叠页
    if (n.shape === 'multidoc') {
      for (const offset of [8, 4]) {
        drawRoundedRectPath(ctx, n.x + offset, n.y + (8 - offset), n.w - 8, n.h - 12, 7);
        ctx.fillStyle = pal.fill;
        ctx.fill();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    }

    // 1. 柔和投影 + 实体填充
    traceFlowShapePath(ctx, n.shape, n.x, n.y, n.w, n.h);
    if (bladeHit) {
      ctx.shadowColor = RgbaColor.parse(state.blade!.bladeHitColor).withAlpha(0.42).toCss();
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 0;
    } else if (selected) {
      ctx.shadowColor = 'rgba(37, 99, 235, 0.22)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 4;
    } else if (hovered) {
      ctx.shadowColor = state.isDark ? 'rgba(0, 0, 0, 0.42)' : 'rgba(15, 23, 42, 0.11)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 4;
    } else {
      ctx.shadowColor = state.isDark ? 'rgba(0, 0, 0, 0.32)' : 'rgba(15, 23, 42, 0.06)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;
    }
    ctx.fillStyle = pal.fill;
    ctx.fill();

    // 关闭阴影再描边，保证边缘锐利
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    if (n.shape === 'note') {
      ctx.setLineDash([5, 3]);
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = bladeHit ? 2.6 : selected ? 2.2 : 1.7;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.setLineDash([]);

    // 2. 特殊图形细节（子流程双竖线 / 双环圆内环 / 数据库顶盖 / 队列右口 / 服务卡片顶色条 / 人物图标 / 便签折耳）
    if (n.shape === 'subprocess') {
      const inset = Math.min(16, n.w * 0.1);
      ctx.beginPath();
      ctx.moveTo(n.x + inset, n.y + 1);
      ctx.lineTo(n.x + inset, n.y + n.h - 1);
      ctx.moveTo(n.x + n.w - inset, n.y + 1);
      ctx.lineTo(n.x + n.w - inset, n.y + n.h - 1);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else if (n.shape === 'doublecircle') {
      const gap = 5.5;
      ctx.beginPath();
      ctx.ellipse(n.x + n.w / 2, n.y + n.h / 2, Math.max(4, n.w / 2 - gap), Math.max(4, n.h / 2 - gap), 0, 0, Math.PI * 2);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (n.shape === 'cylinder') {
      const rx = n.w / 2;
      const ry = Math.min(13, n.h * 0.2);
      ctx.beginPath();
      ctx.ellipse(n.x + rx, n.y + ry, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = state.isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.48)';
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(n.x + rx, n.y + ry, rx, ry, 0, 0, Math.PI);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = bladeHit ? 2.2 : 1.5;
      ctx.stroke();
    } else if (n.shape === 'queue') {
      const rx = Math.min(12, n.w * 0.11);
      const ry = n.h / 2;
      ctx.beginPath();
      ctx.ellipse(n.x + n.w - rx, n.y + ry, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = state.isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(255, 255, 255, 0.55)';
      ctx.fill();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (n.shape === 'card') {
      // 顶部 6px 主题强调色条（架构图微服务卡片风格）
      ctx.save();
      traceFlowShapePath(ctx, 'card', n.x, n.y, n.w, n.h);
      ctx.clip();
      ctx.fillStyle = n.color === 'default' ? '#3b82f6' : pal.stroke;
      ctx.fillRect(n.x, n.y, n.w, 6);
      ctx.restore();
    } else if (n.shape === 'actor') {
      // 极简人物头像图标（上半区）
      const cx = n.x + n.w / 2;
      const headY = n.y + Math.min(24, n.h * 0.27);
      const headR = Math.min(9, n.h * 0.1);
      ctx.beginPath();
      ctx.arc(cx, headY, headR, 0, Math.PI * 2);
      ctx.strokeStyle = pal.text;
      ctx.lineWidth = 1.7;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, headY + headR + 15, 14, Math.PI * 1.18, Math.PI * 1.82);
      ctx.stroke();
    } else if (n.shape === 'note') {
      const fold = Math.min(16, n.w * 0.12, n.h * 0.24);
      ctx.beginPath();
      ctx.moveTo(n.x + n.w - fold, n.y);
      ctx.lineTo(n.x + n.w - fold, n.y + fold);
      ctx.lineTo(n.x + n.w, n.y + fold);
      ctx.closePath();
      ctx.fillStyle = state.isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.06)';
      ctx.fill();
    }

    // 3. 节点居中换行文字（正在编辑该节点时不重复画底字）
    if (state.editingNodeId !== n.id) {
      const displayText = n.text || '双击输入';
      const fontSize = n.shape === 'diamond' || n.shape === 'circle' || n.shape === 'doublecircle' ? 12.5 : 13.5;
      const lineHeight = fontSize * 1.42;
      ctx.font = `500 ${fontSize}px ${this.fontFamily}`;
      ctx.fillStyle = pal.text;
      ctx.globalAlpha = n.text ? 1 : 0.42;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const padX =
        n.shape === 'diamond'
          ? n.w * 0.24
          : n.shape === 'parallelogram' || n.shape === 'hexagon' || n.shape === 'manual' || n.shape === 'trapezoid'
            ? n.w * 0.18
            : n.shape === 'subprocess'
              ? 22
              : n.shape === 'queue'
                ? 24
                : 14;
      const topOffset =
        n.shape === 'cylinder'
          ? Math.min(12, n.h * 0.18)
          : n.shape === 'actor'
            ? Math.min(48, n.h * 0.54)
            : n.shape === 'triangle'
              ? n.h * 0.28
              : n.shape === 'card'
                ? 6
                : 0;
      const botOffset = n.shape === 'document' || n.shape === 'multidoc' ? 10 : n.shape === 'cloud' ? 8 : 0;
      const lines = wrapTextLines(ctx, displayText, n.w - padX * 2);
      const totalH = lines.length * lineHeight;
      const availH = Math.max(18, n.h - topOffset - botOffset);
      const startY = n.y + topOffset + availH / 2 - totalH / 2 + lineHeight / 2;

      for (let i = 0; i < lines.length; i++) {
        ctx.fillText(lines[i], n.x + n.w / 2, startY + i * lineHeight);
      }
    }

    ctx.restore();
  }

  private drawEdge(ctx: CanvasRenderingContext2D, edge: FlowEdge, geom: FlowEdgeGeometry, state: FlowRenderState): void {
    const paletteMap = state.isDark ? EDGE_STROKES_DARK : EDGE_STROKES_LIGHT;
    const selected = state.selectedEdgeId === edge.id;
    const hovered = state.hoveredEdgeId === edge.id;
    const bladeHit = Boolean(state.blade?.hitEdgeIds.has(edge.id));
    const stroke = bladeHit
      ? state.blade!.bladeHitColor
      : selected
        ? '#2563eb'
        : hovered
          ? '#3b82f6'
          : paletteMap[edge.color || 'default'] || paletteMap.default;

    ctx.save();

    // 1. 路径描边（支持圆角正交 / 贝塞尔 / 直线，以及流动虚线动画）
    if (geom.routing === 'bezier' && geom.bezier) {
      const { p1, c1, c2, p2 } = geom.bezier;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p2.x, p2.y);
    } else {
      traceRoundedPolyline(ctx, geom.points, 10);
    }

    if (bladeHit) {
      ctx.shadowColor = RgbaColor.parse(stroke).withAlpha(0.55).toCss();
      ctx.shadowBlur = 10;
    } else if (selected) {
      ctx.shadowColor = 'rgba(37, 99, 235, 0.25)';
      ctx.shadowBlur = 8;
    }

    ctx.strokeStyle = stroke;
    ctx.lineWidth = bladeHit ? 2.8 : selected ? 2.5 : hovered ? 2.2 : 1.85;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (edge.animate) {
      ctx.setLineDash([7, 5]);
      ctx.lineDashOffset = -(state.nowSec * 28);
    } else if (edge.dashed) {
      ctx.setLineDash([6, 4]);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.shadowBlur = 0;

    // 2. 切线对齐实心箭头
    const endPt = geom.points[geom.points.length - 1];
    if (endPt) {
      ctx.save();
      ctx.translate(endPt.x, endPt.y);
      ctx.rotate(geom.endAngle);
      ctx.beginPath();
      ctx.moveTo(-9.5, -4.6);
      ctx.lineTo(0.5, 0);
      ctx.lineTo(-9.5, 4.6);
      ctx.closePath();
      ctx.fillStyle = stroke;
      ctx.fill();
      ctx.restore();
    }

    // 3. ProcessOn 风格可拖拽折线中段调整柄（选中或悬停该正交连线时显示）
    if (!state.readOnly && (selected || hovered) && geom.bendHandle && !edge.label) {
      const bh = geom.bendHandle;
      const isHandleHot = state.hoveredBendEdgeId === edge.id;
      const hw = bh.axis === 'x' ? 7 : 18;
      const hh = bh.axis === 'x' ? 18 : 7;
      drawRoundedRectPath(ctx, bh.x - hw / 2, bh.y - hh / 2, hw, hh, 4);
      ctx.fillStyle = isHandleHot ? '#2563eb' : state.isDark ? '#27272a' : '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 4. 分支文字标签胶囊
    if (edge.label && state.editingEdgeId !== edge.id) {
      ctx.font = `500 11.5px ${this.fontFamily}`;
      const tw = ctx.measureText(edge.label).width;
      const pw = Math.max(34, tw + 18);
      const ph = 22;
      const lx = geom.labelPos.x - pw / 2;
      const ly = geom.labelPos.y - ph / 2;
      geom.labelRect = { x: lx, y: ly, w: pw, h: ph };

      const labelBladeHit = Boolean(state.blade && (bladeHit || state.blade.hitLabelEdgeIds.has(edge.id)));

      ctx.save();
      drawRoundedRectPath(ctx, lx, ly, pw, ph, ph / 2);
      if (labelBladeHit) {
        ctx.shadowColor = RgbaColor.parse(state.blade!.bladeHitColor).withAlpha(0.55).toCss();
        ctx.shadowBlur = 10;
      }
      ctx.fillStyle = labelBladeHit
        ? state.isDark
          ? '#3b1118'
          : '#fff1f2'
        : state.isDark
          ? '#1f1f24'
          : '#ffffff';
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.strokeStyle = labelBladeHit
        ? state.blade!.bladeHitColor
        : selected
          ? '#2563eb'
          : edge.color && edge.color !== 'default'
            ? stroke
            : state.isDark
              ? '#3f3f46'
              : '#d4d4d8';
      ctx.lineWidth = labelBladeHit ? 2.1 : selected ? 1.6 : 1.1;
      ctx.stroke();

      ctx.fillStyle = labelBladeHit
        ? state.blade!.bladeHitColor
        : edge.color && edge.color !== 'default'
          ? stroke
          : state.isDark
            ? '#e4e4e7'
            : '#27272a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(edge.label, geom.labelPos.x, geom.labelPos.y + 0.5);
      ctx.restore();
    }

    ctx.restore();
  }

  private drawNodeAffordances(
    ctx: CanvasRenderingContext2D,
    normals: FlowNode[],
    groups: FlowNode[],
    state: FlowRenderState,
  ): void {
    const scale = state.camera.currentScale;

    // 1. 悬停或单选节点时，在四周显示 FigJam / ProcessOn 风格 `+` 快捷连接/延展点
    const showPortsForIds = new Set<string>();
    if (state.hoveredNodeId) showPortsForIds.add(state.hoveredNodeId);
    if (state.selectedNodeIds.size === 1) {
      for (const id of state.selectedNodeIds) showPortsForIds.add(id);
    }
    if (state.hoveredPort) showPortsForIds.add(state.hoveredPort.nodeId);

    for (const n of normals) {
      if (!showPortsForIds.has(n.id) || state.editingNodeId === n.id) continue;
      for (const port of ALL_PORTS) {
        const pos = getQuickHandleWorldPos(n, port, scale);
        const isHot = state.hoveredPort?.nodeId === n.id && state.hoveredPort.port === port;
        const r = (isHot ? 9 : 7) / Math.max(0.65, Math.min(1.25, scale));

        ctx.save();
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
        ctx.fillStyle = isHot ? '#2563eb' : state.isDark ? '#1e293b' : '#ffffff';
        ctx.shadowColor = isHot ? 'rgba(37, 99, 235, 0.38)' : 'rgba(15, 23, 42, 0.14)';
        ctx.shadowBlur = isHot ? 8 : 4;
        ctx.fill();
        ctx.shadowBlur = 0;

        ctx.strokeStyle = isHot ? '#2563eb' : 'rgba(37, 99, 235, 0.72)';
        ctx.lineWidth = 1.5 / Math.max(0.7, Math.min(1.2, scale));
        ctx.stroke();

        // 中心精巧 `+` 号（提示点击即可快速生成下一步，拖拽则自由拉线）
        const arm = r * 0.46;
        ctx.beginPath();
        ctx.moveTo(pos.x - arm, pos.y);
        ctx.lineTo(pos.x + arm, pos.y);
        ctx.moveTo(pos.x, pos.y - arm);
        ctx.lineTo(pos.x, pos.y + arm);
        ctx.strokeStyle = isHot ? '#ffffff' : '#2563eb';
        ctx.lineWidth = 1.5 / Math.max(0.7, Math.min(1.2, scale));
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();
      }
    }

    // 2. 单选任意节点（含分组）时，在四角绘制 Figma 白色方形缩放把手
    if (state.selectedNodeIds.size === 1) {
      const [onlyId] = [...state.selectedNodeIds];
      const target = normals.find((x) => x.id === onlyId) || groups.find((x) => x.id === onlyId);
      if (target && state.editingNodeId !== target.id) {
        const hs = 8 / Math.max(0.65, Math.min(1.3, scale));
        ctx.save();
        for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
          const hp = getResizeHandleWorldPos(target, corner);
          drawRoundedRectPath(ctx, hp.x - hs / 2, hp.y - hs / 2, hs, hs, 2 / scale);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 1.6 / Math.max(0.7, Math.min(1.25, scale));
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }

  private drawGhostShape(
    ctx: CanvasRenderingContext2D,
    ghost: NonNullable<FlowRenderState['ghostShape']>,
    isDark: boolean,
  ): void {
    const pal = getFlowPalette(ghost.color, isDark);
    ctx.save();
    ctx.globalAlpha = 0.72;
    traceFlowShapePath(ctx, ghost.shape, ghost.x, ghost.y, ghost.w, ghost.h);
    ctx.fillStyle = isContainerShape(ghost.shape) ? pal.groupFill : ghost.shape === 'text' ? 'transparent' : pal.fill;
    ctx.fill();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = `500 13px ${this.fontFamily}`;
    ctx.fillStyle = pal.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ghost.text, ghost.x + ghost.w / 2, ghost.y + ghost.h / 2);
    ctx.restore();
  }

  private drawSnapGuides(ctx: CanvasRenderingContext2D, guides: SnapGuide[], scale: number): void {
    if (guides.length === 0) return;
    ctx.save();
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 1.1 / Math.max(0.5, scale);
    ctx.setLineDash([4 / scale, 3 / scale]);
    for (const g of guides) {
      ctx.beginPath();
      if (g.axis === 'x') {
        ctx.moveTo(g.pos, g.from);
        ctx.lineTo(g.pos, g.to);
      } else {
        ctx.moveTo(g.from, g.pos);
        ctx.lineTo(g.to, g.pos);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawConnectPreview(
    ctx: CanvasRenderingContext2D,
    state: FlowRenderState,
    byId: Map<string, FlowNode>,
  ): void {
    const cp = state.connectPreview;
    if (!cp) return;
    const fromNode = byId.get(cp.fromNodeId);
    if (!fromNode) return;

    const p1 = getPortPoint(fromNode, cp.fromPort);
    let tx = cp.cursorX;
    let ty = cp.cursorY;
    let targetPort: FlowPort = oppositePort(cp.fromPort);

    if (cp.hoverTarget) {
      const tn = byId.get(cp.hoverTarget.nodeId);
      if (tn) {
        const tp = getPortPoint(tn, cp.hoverTarget.port);
        tx = tp.x;
        ty = tp.y;
        targetPort = cp.hoverTarget.port;
      }
    }

    const routing: FlowRouting = state.doc.defaultRouting;
    ctx.save();
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.setLineDash([6, 4]);
    ctx.lineDashOffset = -(state.nowSec * 24);

    if (routing === 'straight') {
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(tx, ty);
      ctx.stroke();
    } else if (routing === 'bezier') {
      const n1 = getPortNormal(cp.fromPort);
      const n2 = getPortNormal(targetPort);
      const dist = Math.hypot(tx - p1.x, ty - p1.y);
      const h = Math.max(36, Math.min(120, dist * 0.4));
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.bezierCurveTo(p1.x + n1.x * h, p1.y + n1.y * h, tx + n2.x * h, ty + n2.y * h, tx, ty);
      ctx.stroke();
    } else {
      const pts = buildOrthoPoints(p1, cp.fromPort, { x: tx, y: ty }, targetPort, 22);
      traceRoundedPolyline(ctx, pts, 9);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 吸附到目标端口时的蓝光磁吸环；或拖到空白时显示虚线幽灵新节点预览
    if (cp.hoverTarget) {
      ctx.beginPath();
      ctx.arc(tx, ty, 8.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(37, 99, 235, 0.2)';
      ctx.fill();
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (Math.hypot(tx - p1.x, ty - p1.y) >= 38) {
      const def = FLOW_SHAPE_DEFAULTS.rect;
      let cx = tx;
      let cy = ty;
      if (targetPort === 'top') cy += def.h / 2;
      else if (targetPort === 'bottom') cy -= def.h / 2;
      else if (targetPort === 'left') cx += def.w / 2;
      else if (targetPort === 'right') cx -= def.w / 2;
      ctx.globalAlpha = 0.48;
      drawRoundedRectPath(ctx, cx - def.w / 2, cy - def.h / 2, def.w, def.h, 10);
      ctx.fillStyle = state.isDark ? '#27272a' : '#eff6ff';
      ctx.fill();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawMarquee(
    ctx: CanvasRenderingContext2D,
    m: NonNullable<FlowRenderState['marquee']>,
    scale: number,
  ): void {
    const x = Math.min(m.startWorldX, m.curWorldX);
    const y = Math.min(m.startWorldY, m.curWorldY);
    const w = Math.abs(m.curWorldX - m.startWorldX);
    const h = Math.abs(m.curWorldY - m.startWorldY);
    ctx.save();
    drawRoundedRectPath(ctx, x, y, w, h, 4 / scale);
    ctx.fillStyle = 'rgba(37, 99, 235, 0.09)';
    ctx.fill();
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.2 / scale;
    ctx.stroke();
    ctx.restore();
  }
}
