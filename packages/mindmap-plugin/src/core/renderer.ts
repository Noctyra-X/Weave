import { Camera } from './camera';
import { drawRoundedRectPath, drawTaperedEnergyBlade, EffectEngine } from './effects';
import { computeEdgeGeometry, EdgeGeometry, MeasuredNodeSize, measureNode } from './layout';
import { Rect, RgbaColor, Vec2 } from './math';
import {
  BackgroundGridStyle,
  BRANCH_ACCENT_COLORS,
  EdgeCurveStyle,
  findThemePreset,
  MindMapDocument,
  MindMapNode,
  NodeLayoutBox,
  ThemePalette,
} from './types';

export interface RenderOverlayState {
  selectedId: string | null;
  hoveredId: string | null;
  editingId: string | null;
  draggingNodeId: string | null;
  zOrderMap?: Map<string, number>;
  reparentTargetId: string | null;
  reparentPreviewFrom: Vec2 | null;
  reparentPreviewTo: Vec2 | null;
  bladeStart: Vec2 | null;
  bladeEnd: Vec2 | null;
  bladeHitEdgeKeys: Set<string>;
  bladeHitNodeIds: Set<string>;
  connectStartNodeId: string | null;
  connectCursorWorld: Vec2 | null;
  connectTargetNodeId: string | null;
}

/** 统一节点层叠权重（渲染由低到高，点击命中由高到低）：选中/编辑/拖拽永远稳居最顶层且不回弹闪烁 */
export function computeNodeZScore(
  box: NodeLayoutBox,
  overlay: Pick<RenderOverlayState, 'selectedId' | 'editingId' | 'draggingNodeId' | 'zOrderMap'>,
): number {
  let score = box.depth * 10 + (overlay.zOrderMap?.get(box.id) ?? 0) * 100;
  if (box.id === overlay.selectedId) score += 1_000_000;
  if (box.id === overlay.editingId) score += 2_000_000;
  if (box.id === overlay.draggingNodeId) score += 3_000_000;
  return score;
}

export function resolveThemePalette(hostEl: HTMLElement): ThemePalette {
  const doc = hostEl.ownerDocument;
  const isDark = doc.body.classList.contains('theme-dark');
  const style = doc.defaultView ? doc.defaultView.getComputedStyle(hostEl) : null;
  const readVar = (name: string, fallback: string): string => {
    const val = style?.getPropertyValue(name)?.trim();
    return val || fallback;
  };

  const accent = readVar('--interactive-accent', isDark ? '#7c6ff7' : '#3b82f6');
  const bg = readVar('--background-primary', isDark ? '#18191d' : '#f8fafc');
  const bgSecondary = readVar('--background-secondary', isDark ? '#22242b' : '#ffffff');
  const textNormal = readVar('--text-normal', isDark ? '#e5e7eb' : '#1e293b');
  const textMuted = readVar('--text-muted', isDark ? '#94a3b8' : '#64748b');
  const border = readVar('--background-modifier-border', isDark ? '#323642' : '#e2e8f0');

  return {
    isDark,
    bg,
    gridDot: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.075)',
    gridLine: isDark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.045)',
    rootFill: isDark ? '#2c3347' : '#1f2937',
    rootText: '#f8fafc',
    rootBorder: isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(15, 23, 42, 0.12)',
    branchFill: isDark ? '#232630' : '#ffffff',
    branchBorder: border,
    leafFill: isDark ? '#1e2028' : bgSecondary,
    leafBorder: isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(15, 23, 42, 0.09)',
    textNormal,
    textMuted,
    edgeDefault: isDark ? '#64748b' : '#94a3b8',
    accent,
    flash: isDark ? '#e0e7ff' : '#ffffff',
    danger: '#ef4444',
    success: '#10b981',
    shadow: isDark ? 'rgba(0, 0, 0, 0.36)' : 'rgba(15, 23, 42, 0.075)',
  };
}

export interface RenderVisualOptions {
  gridStyle: BackgroundGridStyle;
  edgeStyle: EdgeCurveStyle;
  showFoldIndicator: boolean;
  themePresetId?: string;
  canvasBgColor: string;
  rootColor: string;
  rainbowEdges: boolean;
  edgeColor: string;
  edgeWidth: number;
  bladeColor: string;
  bladeHitColor: string;
  bladeGlowSize: number;
  bladeCoreColor: string;
}

export function resolveBranchColor(
  node: MindMapNode,
  box: NodeLayoutBox,
  theme: ThemePalette,
  visual?: Pick<RenderVisualOptions, 'rootColor' | 'rainbowEdges' | 'edgeColor' | 'themePresetId'>,
): string {
  if (node.color) return node.color;
  if (box.depth === 0) return visual?.rootColor || theme.rootFill;
  if (visual && !visual.rainbowEdges) {
    return visual.edgeColor || theme.edgeDefault;
  }
  const presetColors = findThemePreset(visual?.themePresetId)?.branchColors;
  const palette = presetColors && presetColors.length > 0 ? presetColors : BRANCH_ACCENT_COLORS;
  const idx = box.branchIndex >= 0 ? box.branchIndex : 0;
  return palette[idx % palette.length];
}

/** 折叠徽章的世界坐标矩形（用于点击命中检测与渲染一致） */
export function getFoldButtonRect(box: NodeLayoutBox, layoutDown: boolean): Rect {
  const w = box.hiddenDescendantCount > 0 ? Math.max(22, 16 + String(box.hiddenDescendantCount).length * 7) : 18;
  const h = 18;
  if (layoutDown || box.side === 'down') {
    return new Rect(box.x + box.width / 2 - w / 2, box.y + box.height + 4, w, h);
  }
  if (box.side === 'left') {
    return new Rect(box.x - w - 5, box.y + box.height / 2 - h / 2, w, h);
  }
  return new Rect(box.x + box.width + 5, box.y + box.height / 2 - h / 2, w, h);
}

/** 节点内嵌图片的世界坐标矩形 */
export function getNodeImageRect(box: NodeLayoutBox, measured: MeasuredNodeSize): Rect | null {
  if (measured.imageWidth <= 0 || measured.imageHeight <= 0) return null;
  const imgX = box.x + (box.width - measured.imageWidth) / 2;
  const imgY = box.y + measured.padY;
  return new Rect(imgX, imgY, measured.imageWidth, measured.imageHeight);
}

/** 笔记双链/附件徽章的世界坐标矩形 */
export function getNoteLinkRect(box: NodeLayoutBox, hasImage = false): Rect {
  const size = 18;
  const y = hasImage ? box.y + box.height - size - 8 : box.y + box.height / 2 - size / 2;
  return new Rect(box.x + box.width - size - 7, y, size, size);
}

/** 图片右上角放大预览小图标的世界坐标矩形 */
export function getImageZoomBadgeRect(imgRect: Rect): Rect {
  const size = 22;
  return new Rect(imgRect.right - size - 6, imgRect.top + 6, size, size);
}

/** 图片节点右下角缩放拖拽手柄的世界坐标矩形 */
export function getImageResizeHandleRect(box: NodeLayoutBox): Rect {
  const size = 16;
  return new Rect(box.x + box.width - size - 2, box.y + box.height - size - 2, size, size);
}

export function renderMindMapCanvas(
  ctx: CanvasRenderingContext2D,
  doc: MindMapDocument,
  boxes: Map<string, NodeLayoutBox>,
  camera: Camera,
  theme: ThemePalette,
  effects: EffectEngine,
  overlay: RenderOverlayState,
  visual: RenderVisualOptions,
  imageLookup?: (path: string) => HTMLImageElement | null,
): EdgeGeometry[] {
  const { width, height } = camera.getViewport();
  const effectiveBg = visual.canvasBgColor || theme.bg;
  const bgRgba = RgbaColor.parse(effectiveBg, RgbaColor.parse(theme.bg));
  const bgLuma = (0.299 * bgRgba.r + 0.587 * bgRgba.g + 0.114 * bgRgba.b) / 255;
  const effectiveIsDark = visual.canvasBgColor ? bgLuma < 0.45 : theme.isDark;
  const effectiveTheme: ThemePalette = {
    ...theme,
    isDark: effectiveIsDark,
    bg: effectiveBg,
    rootFill: visual.rootColor || (effectiveIsDark ? '#2c3347' : '#1f2937'),
    rootText: '#f8fafc',
    branchFill: effectiveIsDark ? '#222634' : '#ffffff',
    leafFill: effectiveIsDark ? '#1c202b' : '#ffffff',
    leafBorder: effectiveIsDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.09)',
    textNormal: effectiveIsDark ? '#e5e7eb' : '#1e293b',
    textMuted: effectiveIsDark ? '#94a3b8' : '#64748b',
    shadow: effectiveIsDark ? 'rgba(0, 0, 0, 0.42)' : 'rgba(15, 23, 42, 0.075)',
    danger: visual.bladeHitColor || theme.danger,
    gridDot: effectiveIsDark ? 'rgba(255, 255, 255, 0.095)' : 'rgba(15, 23, 42, 0.08)',
    gridLine: effectiveIsDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(15, 23, 42, 0.045)',
  };

  // 1. 画布背景
  ctx.save();
  ctx.fillStyle = effectiveTheme.bg;
  ctx.fillRect(0, 0, width, height);
  renderBackgroundPattern(ctx, camera, effectiveTheme, visual.gridStyle);

  // 2. 连线层
  const edges: EdgeGeometry[] = [];
  for (const node of Object.values(doc.nodes)) {
    if (!node.parentId) continue;
    const parentBox = boxes.get(node.parentId);
    const childBox = boxes.get(node.id);
    if (!parentBox || !childBox || !parentBox.visible || !childBox.visible) continue;

    const edge = computeEdgeGeometry(parentBox, childBox, visual.edgeStyle, doc.layout);
    edges.push(edge);

    const edgeKey = `${node.parentId}->${node.id}`;
    const isHitByBlade = overlay.bladeHitEdgeKeys.has(edgeKey);
    const branchHex = resolveBranchColor(node, childBox, effectiveTheme, visual);
    const baseColor = isHitByBlade
      ? RgbaColor.parse(effectiveTheme.danger)
      : RgbaColor.parse(branchHex, RgbaColor.parse(effectiveTheme.edgeDefault));

    drawMindMapEdge(
      ctx,
      edge,
      camera,
      baseColor,
      childBox.depth,
      isHitByBlade,
      effectiveTheme.isDark,
      visual.edgeWidth,
    );
  }

  // 3. 拖拽磁吸重挂载 / 右键拉线预览
  if (overlay.reparentPreviewFrom && overlay.reparentPreviewTo) {
    drawPreviewConnector(
      ctx,
      camera,
      overlay.reparentPreviewFrom,
      overlay.reparentPreviewTo,
      RgbaColor.parse(effectiveTheme.accent),
      true,
    );
  }
  if (overlay.connectStartNodeId && overlay.connectCursorWorld) {
    const startBox = boxes.get(overlay.connectStartNodeId);
    if (startBox) {
      const startCenter = new Vec2(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2);
      const targetBox = overlay.connectTargetNodeId ? boxes.get(overlay.connectTargetNodeId) : undefined;
      const endPt = targetBox
        ? new Vec2(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2)
        : overlay.connectCursorWorld;
      drawPreviewConnector(ctx, camera, startCenter, endPt, RgbaColor.parse(effectiveTheme.success), true);
    }
  }

  // 4. 节点层（按统一层叠权重排序：最近操作/选中/编辑/拖拽稳居最上层）
  const visibleBoxes = Array.from(boxes.values()).filter((b) => b.visible);
  visibleBoxes.sort((a, b) => computeNodeZScore(a, overlay) - computeNodeZScore(b, overlay));

  for (const box of visibleBoxes) {
    const node = doc.nodes[box.id];
    if (!node) continue;
    const isSelected = overlay.selectedId === box.id;
    const isHovered = overlay.hoveredId === box.id;
    const isEditing = overlay.editingId === box.id;
    const isReparentTarget =
      overlay.reparentTargetId === box.id || overlay.connectTargetNodeId === box.id;
    const isHitByBlade = overlay.bladeHitNodeIds.has(box.id);
    const isDragging = overlay.draggingNodeId === box.id;

    drawMindMapNode(
      ctx,
      node,
      box,
      camera,
      effectiveTheme,
      visual,
      isSelected,
      isHovered,
      isEditing,
      isReparentTarget,
      isHitByBlade,
      isDragging,
      doc.layout === 'down',
      visual.showFoldIndicator,
      imageLookup,
    );
  }

  // 5. 右键切割刀实时光刃预览
  if (overlay.bladeStart && overlay.bladeEnd) {
    drawBladePreview(
      ctx,
      camera,
      overlay.bladeStart,
      overlay.bladeEnd,
      overlay.bladeHitEdgeKeys.size > 0 || overlay.bladeHitNodeIds.size > 0,
      effectiveTheme,
      visual.bladeColor,
      visual.bladeHitColor,
      visual.bladeGlowSize,
      visual.bladeCoreColor,
    );
  }

  // 6. 粒子与动画特效层
  effects.render(ctx, camera, effectiveTheme);

  ctx.restore();
  return edges;
}

function renderBackgroundPattern(
  ctx: CanvasRenderingContext2D,
  camera: Camera,
  theme: ThemePalette,
  gridStyle: BackgroundGridStyle,
): void {
  if (gridStyle === 'none') return;

  const { width, height } = camera.getViewport();
  let stepWorld = 32;
  while (stepWorld * camera.currentScale < 18) stepWorld *= 2;
  while (stepWorld * camera.currentScale > 72) stepWorld /= 2;

  const topLeft = camera.screenToWorld(new Vec2(0, 0));
  const bottomRight = camera.screenToWorld(new Vec2(width, height));
  const startX = Math.floor(topLeft.x / stepWorld) * stepWorld;
  const startY = Math.floor(topLeft.y / stepWorld) * stepWorld;

  ctx.save();
  if (gridStyle === 'dots') {
    ctx.fillStyle = theme.gridDot;
    const dotR = Math.max(0.85, Math.min(1.6, 1.15 * camera.currentScale));
    for (let x = startX; x <= bottomRight.x; x += stepWorld) {
      for (let y = startY; y <= bottomRight.y; y += stepWorld) {
        const sp = camera.worldToScreen(new Vec2(x, y));
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (gridStyle === 'grid') {
    ctx.strokeStyle = theme.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x <= bottomRight.x; x += stepWorld) {
      const sx = Math.round(camera.worldToScreen(new Vec2(x, 0)).x) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
    }
    for (let y = startY; y <= bottomRight.y; y += stepWorld) {
      const sy = Math.round(camera.worldToScreen(new Vec2(0, y)).y) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawMindMapEdge(
  ctx: CanvasRenderingContext2D,
  edge: EdgeGeometry,
  camera: Camera,
  color: RgbaColor,
  childDepth: number,
  isHitByBlade: boolean,
  isDark: boolean,
  edgeWidthBase = 2.2,
): void {
  const s = camera.worldToScreen(edge.start);
  const e = camera.worldToScreen(edge.end);
  const w1 = Math.max(1.2, Math.min(4.5, edgeWidthBase || 2.2));
  const baseWidth = childDepth === 1 ? w1 : childDepth === 2 ? Math.max(1.2, w1 * 0.82) : Math.max(1, w1 * 0.7);

  ctx.save();
  ctx.strokeStyle = color.withAlpha(isHitByBlade ? 0.95 : isDark ? 0.78 : 0.66).toCss();
  ctx.lineWidth = Math.max(1.2, (isHitByBlade ? baseWidth + 1.4 : baseWidth) * camera.currentScale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (isHitByBlade) {
    ctx.shadowColor = color.withAlpha(0.8).toCss();
    ctx.shadowBlur = 10;
    ctx.setLineDash([6, 4]);
  }

  ctx.beginPath();
  if (edge.style === 'bezier') {
    const c1 = camera.worldToScreen(edge.cp1);
    const c2 = camera.worldToScreen(edge.cp2);
    ctx.moveTo(s.x, s.y);
    ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, e.x, e.y);
  } else {
    edge.polyline.forEach((pt, idx) => {
      const sp = camera.worldToScreen(pt);
      if (idx === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
  }
  ctx.stroke();
  ctx.restore();
}

function drawPreviewConnector(
  ctx: CanvasRenderingContext2D,
  camera: Camera,
  fromWorld: Vec2,
  toWorld: Vec2,
  color: RgbaColor,
  dashed: boolean,
): void {
  const s = camera.worldToScreen(fromWorld);
  const e = camera.worldToScreen(toWorld);
  const dx = (e.x - s.x) * 0.45;

  ctx.save();
  ctx.strokeStyle = color.withAlpha(0.88).toCss();
  ctx.lineWidth = Math.max(2, 2.5 * camera.currentScale);
  ctx.shadowColor = color.withAlpha(0.55).toCss();
  ctx.shadowBlur = 10;
  if (dashed) ctx.setLineDash([7, 5]);
  ctx.beginPath();
  ctx.moveTo(s.x, s.y);
  ctx.bezierCurveTo(s.x + dx, s.y, e.x - dx, e.y, e.x, e.y);
  ctx.stroke();

  // 末端小圆点
  ctx.setLineDash([]);
  ctx.fillStyle = color.toCss();
  ctx.beginPath();
  ctx.arc(e.x, e.y, Math.max(3.5, 4.5 * camera.currentScale), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawMindMapNode(
  ctx: CanvasRenderingContext2D,
  node: MindMapNode,
  box: NodeLayoutBox,
  camera: Camera,
  theme: ThemePalette,
  visual: RenderVisualOptions,
  isSelected: boolean,
  isHovered: boolean,
  isEditing: boolean,
  isReparentTarget: boolean,
  isHitByBlade: boolean,
  isDragging: boolean,
  layoutDown: boolean,
  showFoldIndicator: boolean,
  imageLookup?: (path: string) => HTMLImageElement | null,
): void {
  const sr = camera.worldRectToScreen(new Rect(box.x, box.y, box.width, box.height));
  const scale = camera.currentScale;
  const hasImage = Boolean(node.image?.path);
  // 纯文字节点在编辑态下由 DOM 原位编辑框全权接管渲染，避免画布底层边框露边形成双层错位边框
  if (isEditing && !hasImage) {
    return;
  }
  // 带图片的根节点按干净图片卡片样式渲染，不套巨型主题色大框
  const isTextRoot = box.depth === 0 && !hasImage;
  const isBranch = box.depth === 1;
  const radius = Math.min(sr.h / 2, (hasImage ? 12 : isTextRoot ? 12 : isBranch ? 10 : 8) * scale);
  const branchColorHex = resolveBranchColor(node, box, theme, visual);
  const branchRgba = RgbaColor.parse(branchColorHex, RgbaColor.parse(theme.accent));

  ctx.save();
  if (isDragging) {
    ctx.globalAlpha = 0.88;
  }

  // 柔和弥散阴影
  ctx.shadowColor = isHitByBlade
    ? 'rgba(239, 68, 68, 0.42)'
    : isReparentTarget
      ? branchRgba.withAlpha(0.38).toCss()
      : isSelected
        ? branchRgba.withAlpha(theme.isDark ? 0.34 : 0.2).toCss()
        : theme.shadow;
  ctx.shadowBlur = hasImage ? 16 * scale : isTextRoot ? 16 * scale : isSelected || isDragging ? 14 * scale : 8 * scale;
  ctx.shadowOffsetY = hasImage ? 4 * scale : isTextRoot ? 4 * scale : 2 * scale;

  // 节点背景填充
  if (hasImage) {
    ctx.fillStyle = node.color
      ? RgbaColor.parse(node.color).withAlpha(theme.isDark ? 0.18 : 0.08).toCss()
      : theme.branchFill;
  } else if (isTextRoot) {
    ctx.fillStyle = node.color || theme.rootFill;
  } else if (isBranch) {
    const tint = node.color ? RgbaColor.parse(node.color) : branchRgba;
    ctx.fillStyle = theme.isDark
      ? tint.mix(RgbaColor.parse(theme.branchFill), 0.84).toCss()
      : tint.mix(RgbaColor.parse('#ffffff'), 0.93).toCss();
  } else {
    ctx.fillStyle = node.color
      ? RgbaColor.parse(node.color).withAlpha(theme.isDark ? 0.16 : 0.08).toCss()
      : theme.leafFill;
  }

  drawRoundedRectPath(ctx, sr.x, sr.y, sr.w, sr.h, radius);
  ctx.fill();

  // 清除阴影再画边框与文字，保持清晰锐利
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  // 节点边框（简洁极简线条，去掉生硬侧条）
  let borderColor = hasImage
    ? (theme.isDark ? 'rgba(255, 255, 255, 0.13)' : 'rgba(15, 23, 42, 0.11)')
    : isTextRoot
      ? theme.rootBorder
      : isBranch
        ? branchRgba.withAlpha(theme.isDark ? 0.45 : 0.34).toCss()
        : theme.leafBorder;
  let borderWidth = hasImage ? 1.1 : isTextRoot ? 1.1 : isBranch ? 1.4 : 1.15;

  if (isHovered && !isSelected) {
    borderColor = hasImage ? RgbaColor.parse(theme.accent).withAlpha(0.65).toCss() : branchRgba.withAlpha(0.7).toCss();
    borderWidth = 1.5;
  }
  if (isSelected) {
    borderColor = isTextRoot ? RgbaColor.parse(theme.accent).toCss() : hasImage ? theme.accent : branchRgba.toCss();
    borderWidth = 2;
  }
  if (isReparentTarget) {
    borderColor = theme.success;
    borderWidth = 2.4;
  }
  if (isHitByBlade) {
    borderColor = theme.danger;
    borderWidth = 2.4;
  }

  ctx.strokeStyle = borderColor;
  ctx.lineWidth = Math.max(1, borderWidth * scale);
  drawRoundedRectPath(ctx, sr.x, sr.y, sr.w, sr.h, radius);
  ctx.stroke();

  // 选中 / 磁吸目标外环微光
  if (isSelected || isReparentTarget) {
    const ringColor = isReparentTarget
      ? RgbaColor.parse(theme.success)
      : hasImage || isTextRoot
        ? RgbaColor.parse(theme.accent)
        : branchRgba;
    ctx.strokeStyle = ringColor.withAlpha(0.22).toCss();
    ctx.lineWidth = Math.max(2, 3.5 * scale);
    drawRoundedRectPath(ctx, sr.x - 2 * scale, sr.y - 2 * scale, sr.w + 4 * scale, sr.h + 4 * scale, radius + 2 * scale);
    ctx.stroke();
  }

  const measured = measureNode(node, box.depth, ctx);
  const imgWorld = getNodeImageRect(box, measured);

  // 节点内嵌图片渲染（完整无裁切等比显示 + 优雅圆角）
  if (imgWorld && node.image?.path) {
    const ir = camera.worldRectToScreen(imgWorld);
    const imgRadius = Math.min(8 * scale, ir.w / 4, ir.h / 4);
    const imgEl = imageLookup?.(node.image.path) ?? null;

    ctx.save();
    drawRoundedRectPath(ctx, ir.x, ir.y, ir.w, ir.h, imgRadius);
    ctx.clip();

    if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
      // 等比完整显示（contain 居中，彻底杜绝截掉截图左右边缘）
      const srcRatio = imgEl.naturalWidth / imgEl.naturalHeight;
      const dstRatio = ir.w / ir.h;
      let drawW = ir.w;
      let drawH = ir.h;
      let drawX = ir.x;
      let drawY = ir.y;
      if (Math.abs(srcRatio - dstRatio) > 0.02) {
        if (srcRatio > dstRatio) {
          drawH = ir.w / srcRatio;
          drawY = ir.y + (ir.h - drawH) / 2;
        } else {
          drawW = ir.h * srcRatio;
          drawX = ir.x + (ir.w - drawW) / 2;
        }
      }
      ctx.drawImage(imgEl, drawX, drawY, drawW, drawH);
    } else {
      ctx.fillStyle = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)';
      ctx.fillRect(ir.x, ir.y, ir.w, ir.h);
      ctx.fillStyle = theme.textMuted;
      ctx.font = `500 ${Math.max(9, 11 * scale)}px -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('图片加载中...', ir.x + ir.w / 2, ir.y + ir.h / 2);
    }
    ctx.restore();

    // 悬停或选中时显示右上角大图预览按钮 + 右下角缩放拖拽手柄
    if (isHovered || isSelected) {
      const zoomWorld = getImageZoomBadgeRect(imgWorld);
      const zr = camera.worldRectToScreen(zoomWorld);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.56)';
      drawRoundedRectPath(ctx, zr.x, zr.y, zr.w, zr.h, 6 * scale);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `600 ${Math.max(8, 11 * scale)}px -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⤢', zr.x + zr.w / 2, zr.y + zr.h / 2 + 0.5 * scale);

      // 右下角优雅微斜杠缩放手柄
      const handleWorld = getImageResizeHandleRect(box);
      const hr = camera.worldRectToScreen(handleWorld);
      ctx.strokeStyle = RgbaColor.parse(theme.accent).withAlpha(0.85).toCss();
      ctx.lineWidth = Math.max(1.2, 1.8 * scale);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(hr.right - 3 * scale, hr.bottom - 9 * scale);
      ctx.lineTo(hr.right - 9 * scale, hr.bottom - 3 * scale);
      ctx.moveTo(hr.right - 3 * scale, hr.bottom - 5 * scale);
      ctx.lineTo(hr.right - 5 * scale, hr.bottom - 3 * scale);
      ctx.stroke();
    }
  }

  // 文字渲染（纯图无文字时不渲染；正在行内编辑时隐藏避免重影）
  if (!isEditing && measured.lines.length > 0) {
    const fontWeight = isTextRoot ? 600 : isBranch ? 500 : 400;
    const scaledFont = measured.fontSize * scale;
    const scaledLineH = measured.lineHeight * scale;

    ctx.fillStyle = node.textColor || (isTextRoot ? theme.rootText : theme.textNormal);
    ctx.font = `${fontWeight} ${scaledFont}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.textBaseline = 'middle';

    const textBlockH = measured.lines.length * scaledLineH;
    const textAreaTop = imgWorld
      ? sr.y + (measured.padY + measured.imageHeight + measured.imageGap) * scale
      : sr.y + (sr.h - textBlockH) / 2;
    const startY = textAreaTop + scaledLineH / 2;

    if (hasImage || (measured.lines.length === 1 && !node.noteLink)) {
      ctx.textAlign = 'center';
      const centerX = sr.x + sr.w / 2;
      measured.lines.forEach((line, idx) => {
        ctx.fillText(line, centerX, startY + idx * scaledLineH);
      });
    } else {
      ctx.textAlign = 'left';
      const textX = sr.x + measured.padX * scale;
      measured.lines.forEach((line, idx) => {
        ctx.fillText(line, textX, startY + idx * scaledLineH);
      });
    }
  }

  // 关联笔记 / PDF / 附件双链小图标（点击直接打开）
  if (node.noteLink && !isEditing) {
    const linkWorld = getNoteLinkRect(box, Boolean(imgWorld));
    const lr = camera.worldRectToScreen(linkWorld);
    const isPdf = /\.pdf$/i.test(node.noteLink);
    ctx.fillStyle = isTextRoot
      ? 'rgba(255, 255, 255, 0.2)'
      : isPdf
        ? 'rgba(239, 68, 68, 0.14)'
        : branchRgba.withAlpha(theme.isDark ? 0.26 : 0.14).toCss();
    drawRoundedRectPath(ctx, lr.x, lr.y, lr.w, lr.h, 5 * scale);
    ctx.fill();

    ctx.fillStyle = isTextRoot ? '#ffffff' : isPdf ? '#ef4444' : branchRgba.toCss();
    ctx.font = `600 ${Math.max(8, (isPdf ? 8.5 : 11) * scale)}px -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(isPdf ? 'PDF' : '↗', lr.x + lr.w / 2, lr.y + lr.h / 2 + 0.5 * scale);
  }

  // 折叠徽章（折叠时常显 +N；展开时仅非根节点在悬停/选中时显示 -，保持中心根左右连线对称干净）
  if (
    showFoldIndicator &&
    node.children.length > 0 &&
    (node.collapsed || (box.depth > 0 && (isHovered || isSelected)))
  ) {
    const foldWorld = getFoldButtonRect(box, layoutDown);
    const fr = camera.worldRectToScreen(foldWorld);
    const isCollapsed = Boolean(node.collapsed);

    ctx.fillStyle = isCollapsed ? branchRgba.toCss() : theme.branchFill;
    ctx.strokeStyle = branchRgba.withAlpha(isCollapsed ? 1 : 0.7).toCss();
    ctx.lineWidth = Math.max(1, 1.3 * scale);
    drawRoundedRectPath(ctx, fr.x, fr.y, fr.w, fr.h, fr.h / 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isCollapsed ? '#ffffff' : branchRgba.toCss();
    ctx.font = `600 ${Math.max(8, 10.5 * scale)}px -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = isCollapsed ? `+${box.hiddenDescendantCount}` : '−';
    ctx.fillText(label, fr.x + fr.w / 2, fr.y + fr.h / 2 + 0.4 * scale);
  }

  ctx.restore();
}

function drawBladePreview(
  ctx: CanvasRenderingContext2D,
  camera: Camera,
  fromWorld: Vec2,
  toWorld: Vec2,
  hasHit: boolean,
  theme: ThemePalette,
  bladeColorHex = '#ef4444',
  bladeHitHex = '#ef4444',
  bladeGlowSize = 8,
  bladeCoreColor = '#ffffff',
): void {
  const s = camera.worldToScreen(fromWorld);
  const e = camera.worldToScreen(toWorld);
  if (e.sub(s).len < 4) return;

  const halfW = hasHit ? 4.8 : 3.4;
  const color = RgbaColor.parse(hasHit ? bladeHitHex || theme.danger : bladeColorHex || '#ef4444');
  drawTaperedEnergyBlade(ctx, s, e, color, halfW, 1, bladeGlowSize, bladeCoreColor);
}

/** 导出整张思维导图为 2x 高清 PNG Data URL（自动框选全部可见节点） */
export function renderMindMapToPngDataUrl(
  ownerDoc: Document,
  doc: MindMapDocument,
  boxes: Map<string, NodeLayoutBox>,
  theme: ThemePalette,
  visual: RenderVisualOptions,
  imageLookup?: (path: string) => HTMLImageElement | null,
  scale = 2,
): string | null {
  const visible = Array.from(boxes.values()).filter((b) => b.visible);
  if (visible.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of visible) {
    if (b.targetX < minX) minX = b.targetX;
    if (b.targetY < minY) minY = b.targetY;
    if (b.targetX + b.width > maxX) maxX = b.targetX + b.width;
    if (b.targetY + b.height > maxY) maxY = b.targetY + b.height;
  }

  const pad = 64;
  const width = Math.max(320, Math.ceil(maxX - minX + pad * 2));
  const height = Math.max(240, Math.ceil(maxY - minY + pad * 2));

  const offCanvas = ownerDoc.createElement('canvas');
  offCanvas.width = Math.ceil(width * scale);
  offCanvas.height = Math.ceil(height * scale);
  const ctx = offCanvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  const exportCam = new Camera();
  exportCam.setViewport(width, height);
  exportCam.location = new Vec2((minX + maxX) / 2, (minY + maxY) / 2);
  exportCam.targetLocation = exportCam.location.clone();
  exportCam.currentScale = 1;
  exportCam.targetScale = 1;

  // 快照一份对齐到 targetX/targetY 的盒模型用于静态高清导出
  const snapBoxes = new Map<string, NodeLayoutBox>();
  for (const [id, b] of boxes.entries()) {
    snapBoxes.set(id, { ...b, x: b.targetX, y: b.targetY });
  }

  const emptyEffects = new EffectEngine();
  const emptyOverlay: RenderOverlayState = {
    selectedId: null,
    hoveredId: null,
    editingId: null,
    draggingNodeId: null,
    reparentTargetId: null,
    reparentPreviewFrom: null,
    reparentPreviewTo: null,
    bladeStart: null,
    bladeEnd: null,
    bladeHitEdgeKeys: new Set(),
    bladeHitNodeIds: new Set(),
    connectStartNodeId: null,
    connectCursorWorld: null,
    connectTargetNodeId: null,
  };

  renderMindMapCanvas(
    ctx,
    doc,
    snapBoxes,
    exportCam,
    theme,
    emptyEffects,
    emptyOverlay,
    visual,
    imageLookup,
  );

  try {
    return offCanvas.toDataURL('image/png');
  } catch {
    return null;
  }
}
