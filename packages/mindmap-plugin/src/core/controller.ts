import { Camera } from './camera';
import {
  EffectEngine,
  ExplodeDashEffect,
  LineCuttingEffect,
  NodeMoveShadowEffect,
  ShatterBurstEffect,
  SparkBurstEffect,
  ViewOutlineFlashEffect,
} from './effects';
import {
  computeMindMapLayout,
  EdgeGeometry,
  measureNode,
  stepLayoutAnimation,
} from './layout';
import {
  Rect,
  RgbaColor,
  segmentPolylineHit,
  segmentRectCutPoints,
  Vec2,
} from './math';
import { MindMapModel } from './model';
import {
  computeNodeZScore,
  getFoldButtonRect,
  getImageResizeHandleRect,
  getImageZoomBadgeRect,
  getNodeImageRect,
  getNoteLinkRect,
  renderMindMapCanvas,
  renderMindMapToPngDataUrl,
  RenderOverlayState,
  RenderVisualOptions,
  resolveBranchColor,
  resolveThemePalette,
} from './renderer';
import { ShakeDetector } from './shake';
import { SoundService } from './sound';
import {
  LayoutDirection,
  MindMapDocument,
  MindMapSettings,
  NodeLayoutBox,
  ShatterBurstStyle,
  ThemePalette,
} from './types';

export interface InlineEditDescriptor {
  nodeId: string;
  screenRect: Rect;
  currentText: string;
  initialChar?: string;
  fontSize: number;
  lineHeight: number;
  fontWeight: number;
  padX: number;
  padY: number;
  borderRadius: number;
  bgColor: string;
  textColor: string;
  accentColor: string;
  textAlign: 'left' | 'center';
  maxWidth: number;
}

export interface ControllerCallbacks {
  onDocumentChange: (doc: MindMapDocument) => void;
  onRequestInlineEdit: (desc: InlineEditDescriptor) => void;
  onUpdateInlineEdit?: (desc: InlineEditDescriptor) => void;
  onRequestContextMenu: (
    nodeId: string | null,
    clientX: number,
    clientY: number,
    worldPos: Vec2,
  ) => void;
  onOpenNoteLink: (noteLink: string) => void;
  onResolveImageUrl?: (imagePath: string) => string | null;
  onPreviewImage?: (imagePath: string) => void;
  onStateChange?: () => void;
}

type PointerMode =
  | 'idle'
  | 'pan'
  | 'drag-node'
  | 'resize-image'
  | 'right-blade'
  | 'right-connect';

export class MindMapController {
  public readonly model: MindMapModel;
  public readonly camera = new Camera();
  public readonly effects = new EffectEngine();
  public readonly sound = new SoundService();
  private readonly shake = new ShakeDetector();

  private boxes = new Map<string, NodeLayoutBox>();
  private lastEdges: EdgeGeometry[] = [];
  private settings: MindMapSettings;
  private theme: ThemePalette;

  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private hostEl: HTMLElement;
  private callbacks: ControllerCallbacks;

  private rafId: number | null = null;
  private lastFrameTime = 0;
  private needsRender = true;
  private disposed = false;

  // 交互状态
  public selectedId: string | null = null;
  public hoveredId: string | null = null;
  public editingId: string | null = null;
  private zOrderMap = new Map<string, number>();
  private zOrderTick = 0;

  private pointerMode: PointerMode = 'idle';
  private pointerDownScreen = Vec2.zero;
  private pointerLastScreen = Vec2.zero;
  private pointerMoved = false;
  private pointerWasInside = true;
  private spaceHeld = false;
  private prevLeftDown: { x: number; y: number; time: number; moved: boolean } | null = null;
  private lastLeftDown: { x: number; y: number; time: number; moved: boolean } | null = null;

  // 左键节点拖拽状态
  private dragNodeId: string | null = null;
  private dragNodeStartBoxPos = Vec2.zero;
  private dragNodeInitialRootPos = Vec2.zero;
  private dragDetachedByShake = false;
  private dragMoveShadowTick = 0;
  private dragReparentTargetId: string | null = null;
  private dragSubtreeOffsets = new Map<string, Vec2>();

  // 右键光刃 / 连线状态
  private rightDownClient = Vec2.zero;
  private rightDownWorld = Vec2.zero;
  private rightDownNodeId: string | null = null;
  private suppressGlobalContextMenuUntil = 0;
  private bladeStart: Vec2 | null = null;
  private bladeEnd: Vec2 | null = null;
  private bladeHitEdgeKeys = new Set<string>();
  private bladeHitNodeIds = new Set<string>();
  private connectTargetNodeId: string | null = null;
  private connectCursorWorld: Vec2 | null = null;

  private imageCache = new Map<string, HTMLImageElement | 'loading' | 'error'>();
  private resizeNodeId: string | null = null;
  private resizeStartImgW = 240;
  private resizeAspectRatio = 1.6;

  constructor(
    canvas: HTMLCanvasElement,
    hostEl: HTMLElement,
    doc: MindMapDocument,
    settings: MindMapSettings,
    callbacks: ControllerCallbacks,
  ) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    this.hostEl = hostEl;
    this.callbacks = callbacks;
    this.settings = { ...settings };
    this.model = new MindMapModel(doc, settings.historyLimit);
    this.effects.enabled = settings.enableEffects;
    this.sound.enabled = settings.enableSound;
    this.theme = resolveThemePalette(hostEl);

    this.recomputeLayout(true);
    this.selectedId = doc.roots[0] ?? null;

    this.bindEvents();
    this.resize();
    this.fitView(true);
    this.startLoop();
  }

  updateSettings(next: MindMapSettings): void {
    this.settings = { ...next };
    this.effects.enabled = next.enableEffects;
    this.sound.enabled = next.enableSound;
    this.model.setHistoryLimit(next.historyLimit);
    this.requestRender();
  }

  refreshTheme(): void {
    this.theme = resolveThemePalette(this.hostEl);
    this.requestRender();
  }

  loadDocument(doc: MindMapDocument, fit = false): void {
    this.model.loadDocument(doc, true);
    this.editingId = null;
    this.selectedId = doc.roots[0] ?? null;
    this.recomputeLayout(true);
    if (fit) this.fitView(true);
    this.requestRender();
    this.callbacks.onStateChange?.();
  }

  getSettings(): MindMapSettings {
    return this.settings;
  }

  resize(): void {
    const rect = this.hostEl.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);

    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.camera.setViewport(w, h);
    this.requestRender();
    if (w > 1 && h > 1) {
      this.renderFrame();
      this.needsRender = false;
    }
  }

  recomputeLayout(snap = false): void {
    const prev = snap ? undefined : this.boxes;
    this.boxes = computeMindMapLayout(this.model.getDocument(), prev, this.ctx);
    this.requestRender();
  }

  fitView(instant = false): void {
    const rects: Rect[] = [];
    for (const box of this.boxes.values()) {
      if (!box.visible) continue;
      rects.push(new Rect(box.targetX, box.targetY, box.width, box.height));
    }
    this.camera.fitToRects(rects, 72, instant);
    this.requestRender();
  }

  resetZoom(): void {
    this.camera.setTargetZoom(1);
    this.requestRender();
  }

  zoomStep(factor: number): void {
    const { width, height } = this.camera.getViewport();
    this.camera.zoomAtScreenPoint(new Vec2(width / 2, height / 2), factor);
    this.requestRender();
  }

  getNodeScreenRect(nodeId: string): Rect | null {
    const box = this.boxes.get(nodeId);
    if (!box) return null;
    return this.camera.worldRectToScreen(new Rect(box.x, box.y, box.width, box.height));
  }

  setEditingNode(nodeId: string | null): void {
    this.editingId = nodeId;
    this.requestRender();
  }

  commitInlineEdit(nodeId: string, newText: string): void {
    this.editingId = null;
    if (this.model.updateText(nodeId, newText)) {
      this.recomputeLayout(false);
      this.notifyDocChanged();
    } else {
      this.requestRender();
    }
  }

  // --- 公开命令操作（供键盘、右键菜单与顶部工具栏调用） ---

  addChildToSelected(startEdit = true): void {
    const targetId = this.selectedId ?? this.model.getDocument().roots[0];
    if (!targetId) return;
    const created = this.model.addChild(targetId, '新分支');
    if (!created) return;

    this.selectedId = created.id;
    this.raiseNodeZOrder(created.id);
    this.recomputeLayout(false);
    this.ensureNodeVisible(created.id);
    this.spawnNodeCreateEffect(created.id);
    this.sound.play('create');
    this.notifyDocChanged();

    if (startEdit) {
      this.openInlineEditFor(created.id);
    }
  }

  addSiblingToSelected(startEdit = true): void {
    const targetId = this.selectedId ?? this.model.getDocument().roots[0];
    if (!targetId) return;
    const created = this.model.addSibling(targetId, '新节点');
    if (!created) return;

    this.selectedId = created.id;
    this.raiseNodeZOrder(created.id);
    this.recomputeLayout(false);
    this.ensureNodeVisible(created.id);
    this.spawnNodeCreateEffect(created.id);
    this.sound.play('create');
    this.notifyDocChanged();

    if (startEdit) {
      this.openInlineEditFor(created.id);
    }
  }

  private ensureNodeVisible(nodeId: string): void {
    const box = this.boxes.get(nodeId);
    if (!box) return;
    this.camera.ensureWorldRectVisible(
      new Rect(box.targetX, box.targetY, box.width, box.height),
      150,
      96,
    );
  }

  addFloatingRootAt(worldPos: Vec2, startEdit = true): void {
    const created = this.model.addFloatingRoot(worldPos.x, worldPos.y, '自由主题');
    this.selectedId = created.id;
    this.raiseNodeZOrder(created.id);
    this.recomputeLayout(false);
    this.spawnNodeCreateEffect(created.id);
    this.sound.play('create');
    this.notifyDocChanged();

    if (startEdit) {
      this.openInlineEditFor(created.id);
    }
  }

  deleteNodeById(nodeId: string): void {
    const box = this.boxes.get(nodeId);
    const node = this.model.getNode(nodeId);
    if (!node) return;

    if (box && box.visible) {
      const color = RgbaColor.parse(resolveBranchColor(node, box, this.theme));
      this.effects.add(
        new ExplodeDashEffect(new Rect(box.x, box.y, box.width, box.height), color, 30, 28),
      );
    }

    const { nextFocusId } = this.model.deleteNode(nodeId);
    if (this.selectedId === nodeId) {
      this.selectedId = nextFocusId;
    }
    this.recomputeLayout(false);
    this.sound.play('delete');
    this.notifyDocChanged();
  }

  detachNodeById(nodeId: string): void {
    const node = this.model.getNode(nodeId);
    const box = this.boxes.get(nodeId);
    if (!node || !node.parentId || !box) return;

    const parentBox = this.boxes.get(node.parentId);
    const edge = this.lastEdges.find((e) => e.parentId === node.parentId && e.childId === nodeId);
    const center = new Vec2(box.x + box.width / 2, box.y + box.height / 2);
    const color = RgbaColor.parse(resolveBranchColor(node, box, this.theme));

    const edgeBurst = this.settings.edgeCutBurstStyle || 'cross';
    if (edge) {
      const mid = edge.polyline[Math.floor(edge.polyline.length / 2)] ?? center;
      this.effects.spawnEdgeCut(
        edge.polyline,
        mid,
        color,
        undefined,
        undefined,
        this.settings.bladeGlowSize ?? 8,
        this.settings.bladeCoreColor ?? '#ffffff',
        edgeBurst,
      );
    } else if (parentBox) {
      const pCenter = new Vec2(parentBox.x + parentBox.width / 2, parentBox.y + parentBox.height / 2);
      this.effects.spawnEdgeCut(
        [pCenter, center],
        pCenter.add(center).mul(0.5),
        color,
        undefined,
        undefined,
        this.settings.bladeGlowSize ?? 8,
        this.settings.bladeCoreColor ?? '#ffffff',
        edgeBurst,
      );
    }

    if (this.model.detachNode(nodeId, center.x, center.y)) {
      this.recomputeLayout(false);
      this.sound.play('detach');
      this.notifyDocChanged();
    }
  }

  toggleCollapseById(nodeId: string): void {
    const wasCollapsed = Boolean(this.model.getNode(nodeId)?.collapsed);
    if (this.model.toggleCollapse(nodeId)) {
      this.recomputeLayout(false);
      this.sound.play(wasCollapsed ? 'unfold' : 'fold');
      this.notifyDocChanged();
    }
  }

  setNodeColor(nodeId: string, hex: string): void {
    if (this.model.setColor(nodeId, hex)) {
      this.requestRender();
      this.notifyDocChanged();
    }
  }

  setNodeTextColor(nodeId: string, hex: string): void {
    if (this.model.setTextColor(nodeId, hex)) {
      this.requestRender();
      this.notifyDocChanged();
    }
  }

  private getVisualOptions(): RenderVisualOptions {
    return {
      gridStyle: this.settings.backgroundGrid,
      edgeStyle: this.settings.edgeStyle,
      showFoldIndicator: this.settings.autoFoldIndicator,
      themePresetId: this.settings.themePresetId || 'weave-default',
      canvasBgColor: this.settings.canvasBgColor,
      rootColor: this.settings.rootColor,
      rainbowEdges: this.settings.rainbowEdges,
      edgeColor: this.settings.edgeColor,
      edgeWidth: this.settings.edgeWidth,
      bladeColor: this.settings.bladeColor,
      bladeHitColor: this.settings.bladeHitColor,
      bladeGlowSize: this.settings.bladeGlowSize ?? 8,
      bladeCoreColor: this.settings.bladeCoreColor ?? '#ffffff',
    };
  }

  setNodeNoteLink(nodeId: string, noteLink: string): void {
    if (this.model.setNoteLink(nodeId, noteLink)) {
      this.recomputeLayout(false);
      this.notifyDocChanged();
    }
  }

  setNodeImage(
    nodeId: string,
    image: { path: string; width?: number; height?: number } | undefined,
  ): void {
    if (this.model.setImage(nodeId, image, true)) {
      this.recomputeLayout(false);
      this.notifyDocChanged();
    }
  }

  replaceDocumentWithImport(nextDoc: MindMapDocument): void {
    this.model.replaceDocument(nextDoc);
    this.editingId = null;
    this.selectedId = nextDoc.roots[0] ?? null;
    this.recomputeLayout(true);
    this.fitView(false);
    this.notifyDocChanged();
  }

  exportPngDataUrl(scale = 2): string | null {
    return renderMindMapToPngDataUrl(
      this.canvas.ownerDocument,
      this.model.getDocument(),
      this.boxes,
      this.theme,
      this.getVisualOptions(),
      (p) => this.lookupImage(p),
      scale,
    );
  }

  getWorldPosFromClient(clientX: number, clientY: number): Vec2 {
    return this.camera.screenToWorld(this.clientToScreen(clientX, clientY));
  }

  hitTestNodeAtClient(clientX: number, clientY: number): string | null {
    const world = this.getWorldPosFromClient(clientX, clientY);
    return this.hitTestNode(world, 6);
  }

  private lookupImage(imagePath: string): HTMLImageElement | null {
    const key = imagePath.trim();
    if (!key) return null;
    const cached = this.imageCache.get(key);
    if (cached && cached !== 'loading' && cached !== 'error') {
      return cached;
    }
    if (cached === 'loading' || cached === 'error') return null;

    const url = /^https?:\/\//i.test(key)
      ? key
      : this.callbacks.onResolveImageUrl?.(key) ?? null;
    if (!url) {
      this.imageCache.set(key, 'error');
      return null;
    }

    this.imageCache.set(key, 'loading');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (this.disposed) return;
      this.imageCache.set(key, img);
      // 自动按真实长宽比修正节点图片尺寸，彻底避免截切或变形
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        let resized = false;
        const maxW = 300;
        const maxH = 220;
        const ratio = img.naturalWidth / img.naturalHeight;
        let targetW = Math.min(maxW, Math.max(140, img.naturalWidth));
        let targetH = Math.round(targetW / ratio);
        if (targetH > maxH) {
          targetH = maxH;
          targetW = Math.round(targetH * ratio);
        }
        targetW = Math.max(96, Math.min(520, targetW));
        targetH = Math.max(60, Math.min(420, targetH));

        for (const node of Object.values(this.model.getDocument().nodes)) {
          if (node.image?.path === key) {
            // 只在首次加载默认占位尺寸时自动校正，不覆盖用户手动拖大的尺寸
            const isDefaultPlaceholder =
              (!node.image.width || node.image.width === 180 || node.image.width === 240) &&
              (!node.image.height || node.image.height === 112 || node.image.height === 150);
            if (isDefaultPlaceholder) {
              node.image.width = targetW;
              node.image.height = targetH;
              resized = true;
            }
          }
        }
        if (resized) {
          this.recomputeLayout(false);
        }
      }
      this.requestRender();
      this.renderFrame();
      this.needsRender = false;
    };
    img.onerror = () => {
      if (this.disposed) return;
      this.imageCache.set(key, 'error');
      this.requestRender();
    };
    img.src = url;
    return null;
  }

  setLayout(layout: LayoutDirection): void {
    if (this.model.setLayout(layout)) {
      this.recomputeLayout(false);
      this.notifyDocChanged();
    }
  }

  undo(): void {
    if (!this.model.undo()) return;
    this.editingId = null;
    if (this.selectedId && !this.model.getNode(this.selectedId)) {
      this.selectedId = this.model.getDocument().roots[0] ?? null;
    }
    this.recomputeLayout(false);
    this.effects.add(
      new ViewOutlineFlashEffect(
        RgbaColor.parse(this.theme.accent),
        18,
        0.34,
        this.settings.edgeGlowSize || 'auto',
      ),
    );
    this.sound.play('undo');
    this.notifyDocChanged();
  }

  redo(): void {
    if (!this.model.redo()) return;
    this.editingId = null;
    if (this.selectedId && !this.model.getNode(this.selectedId)) {
      this.selectedId = this.model.getDocument().roots[0] ?? null;
    }
    this.recomputeLayout(false);
    this.effects.add(
      new ViewOutlineFlashEffect(
        RgbaColor.parse(this.theme.success),
        18,
        0.34,
        this.settings.edgeGlowSize || 'auto',
      ),
    );
    this.sound.play('redo');
    this.notifyDocChanged();
  }

  previewEdgeGlow(): void {
    const warnColor = RgbaColor.parse(this.settings.bladeHitColor || this.theme.danger);
    this.effects.add(
      new ViewOutlineFlashEffect(warnColor, 20, 0.42, this.settings.edgeGlowSize || 'auto'),
    );
    this.requestRender();
  }

  previewShatterBurst(overrideStyle?: ShatterBurstStyle, radius = 52): void {
    const style = overrideStyle ?? this.settings.shatterBurstStyle ?? 'cross';
    const color = RgbaColor.parse(this.settings.bladeHitColor || this.theme.accent);
    const center = this.camera.location.clone();
    const angle = -0.42;
    const maxTime = style === 'ring' || style === 'diamond' ? 28 : 22;
    this.effects.add(new ShatterBurstEffect(center, radius, angle, color, style, maxTime));
    this.effects.add(new SparkBurstEffect(center, angle, color, 10, Math.PI * 0.75, 32));
    this.requestRender();
  }

  buildInlineEditDescriptor(
    nodeId: string,
    useTargetPos = false,
    initialChar?: string,
  ): InlineEditDescriptor | null {
    const node = this.model.getNode(nodeId);
    const box = this.boxes.get(nodeId);
    if (!node || !box) return null;

    const scale = this.camera.currentScale;
    const hasImage = Boolean(node.image?.path);
    const isTextRoot = box.depth === 0 && !hasImage;
    const isBranch = box.depth === 1;
    const measured = measureNode(node, box.depth, this.ctx);

    const bx = useTargetPos ? box.targetX : box.x;
    const by = useTargetPos ? box.targetY : box.y;
    const textTopOffset =
      measured.imageHeight > 0 ? measured.padY + measured.imageHeight + measured.imageGap - 2 : 0;
    const screenRect = this.camera.worldRectToScreen(
      new Rect(
        bx,
        by + textTopOffset,
        box.width,
        Math.max(measured.lineHeight + measured.padY * 2, box.height - textTopOffset),
      ),
    );

    const visual = this.getVisualOptions();
    const effectiveBg = visual.canvasBgColor || this.theme.bg;
    const bgRgba = RgbaColor.parse(effectiveBg, RgbaColor.parse(this.theme.bg));
    const bgLuma = (0.299 * bgRgba.r + 0.587 * bgRgba.g + 0.114 * bgRgba.b) / 255;
    const effectiveIsDark = visual.canvasBgColor ? bgLuma < 0.45 : this.theme.isDark;
    const effBranchFill = effectiveIsDark ? '#222634' : '#ffffff';
    const effLeafFill = effectiveIsDark ? '#1c202b' : '#ffffff';
    const effTextNormal = effectiveIsDark ? '#e5e7eb' : '#1e293b';

    const branchHex = resolveBranchColor(node, box, this.theme, visual);
    const branchRgba = RgbaColor.parse(branchHex, RgbaColor.parse(this.theme.accent));
    let bgColor = effLeafFill;
    if (hasImage) {
      bgColor = effBranchFill;
    } else if (isTextRoot) {
      bgColor = node.color || visual.rootColor || (effectiveIsDark ? '#2c3347' : '#1f2937');
    } else if (isBranch) {
      const tint = node.color ? RgbaColor.parse(node.color) : branchRgba;
      bgColor = effectiveIsDark
        ? tint.mix(RgbaColor.parse(effBranchFill), 0.84).toCss()
        : tint.mix(RgbaColor.parse('#ffffff'), 0.93).toCss();
    } else if (node.color) {
      bgColor = RgbaColor.parse(node.color).withAlpha(effectiveIsDark ? 0.16 : 0.08).toCss();
    }

    const baseRadius = hasImage ? 10 : isTextRoot ? 12 : isBranch ? 10 : 8;
    return {
      nodeId,
      screenRect,
      currentText: node.text,
      initialChar,
      fontSize: measured.fontSize * scale,
      lineHeight: measured.lineHeight * scale,
      fontWeight: isTextRoot ? 600 : isBranch ? 500 : 400,
      padX: (hasImage ? 10 : measured.padX) * scale,
      padY: (hasImage ? 6 : measured.padY) * scale,
      borderRadius: Math.min(screenRect.h / 2, baseRadius * scale),
      bgColor,
      textColor: node.textColor || (isTextRoot ? '#f8fafc' : effTextNormal),
      accentColor: isTextRoot || hasImage ? this.theme.accent : branchRgba.toCss(),
      textAlign: hasImage || (measured.lines.length === 1 && !node.noteLink) ? 'center' : 'left',
      maxWidth: Math.max(screenRect.w, (240 + measured.padX * 2) * scale),
    };
  }

  private raiseNodeZOrder(nodeId: string | null): void {
    if (!nodeId) return;
    this.zOrderTick += 1;
    this.zOrderMap.set(nodeId, this.zOrderTick);
  }

  openInlineEditFor(nodeId: string, initialChar?: string): void {
    const desc = this.buildInlineEditDescriptor(nodeId, false, initialChar);
    if (!desc) return;
    this.raiseNodeZOrder(nodeId);
    this.editingId = nodeId;
    this.selectedId = nodeId;
    this.requestRender();
    this.callbacks.onRequestInlineEdit(desc);
  }

  handleWheelEvent(e: WheelEvent): void {
    this.onWheel(e);
  }

  private spawnNodeCreateEffect(nodeId: string): void {
    const node = this.model.getNode(nodeId);
    const box = this.boxes.get(nodeId);
    if (!node || !box) return;
    const color = RgbaColor.parse(resolveBranchColor(node, box, this.theme));
    this.effects.spawnCreateFlash(
      new Rect(box.targetX, box.targetY, box.width, box.height),
      color,
      box.depth === 0 ? 14 : 10,
    );
  }

  private notifyDocChanged(): void {
    this.callbacks.onDocumentChange(this.model.getDocument());
    this.callbacks.onStateChange?.();
    this.requestRender();
  }

  requestRender(): void {
    this.needsRender = true;
  }

  // --- 主渲染循环（按需休眠，动效期间自动 60fps+ 流畅驱动） ---

  private startLoop(): void {
    this.lastFrameTime = performance.now();
    const tick = (now: number): void => {
      if (this.disposed) return;
      try {
        const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
        this.lastFrameTime = now;

        const skipSet = this.buildDragSkipSet();
        const layoutMoving = stepLayoutAnimation(this.boxes, dt, skipSet);
        const cameraMoving = this.camera.tick(dt);
        const effectsMoving = this.effects.tick(dt);

        if (this.needsRender || layoutMoving || cameraMoving || effectsMoving) {
          this.renderFrame();
          this.needsRender = false;
        }
      } finally {
        if (!this.disposed) {
          this.rafId = window.requestAnimationFrame(tick);
        }
      }
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private buildDragSkipSet(): Set<string> | undefined {
    if (this.pointerMode !== 'drag-node' || !this.dragNodeId) return undefined;
    const set = new Set<string>([this.dragNodeId]);
    for (const id of this.dragSubtreeOffsets.keys()) {
      set.add(id);
    }
    return set;
  }

  private renderFrame(): void {
    let reparentFrom: Vec2 | null = null;
    let reparentTo: Vec2 | null = null;
    if (this.pointerMode === 'drag-node' && this.dragNodeId && this.dragReparentTargetId) {
      const targetBox = this.boxes.get(this.dragReparentTargetId);
      const draggedBox = this.boxes.get(this.dragNodeId);
      if (targetBox && draggedBox) {
        reparentFrom = new Vec2(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
        reparentTo = new Vec2(draggedBox.x + draggedBox.width / 2, draggedBox.y + draggedBox.height / 2);
      }
    }

    const overlay: RenderOverlayState = {
      selectedId: this.selectedId,
      hoveredId: this.hoveredId,
      editingId: this.editingId,
      draggingNodeId: this.pointerMode === 'drag-node' ? this.dragNodeId : null,
      zOrderMap: this.zOrderMap,
      reparentTargetId: this.dragReparentTargetId,
      reparentPreviewFrom: reparentFrom,
      reparentPreviewTo: reparentTo,
      bladeStart: this.bladeStart,
      bladeEnd: this.bladeEnd,
      bladeHitEdgeKeys: this.bladeHitEdgeKeys,
      bladeHitNodeIds: this.bladeHitNodeIds,
      connectStartNodeId: this.pointerMode === 'right-connect' ? this.rightDownNodeId : null,
      connectCursorWorld: this.connectCursorWorld,
      connectTargetNodeId: this.connectTargetNodeId,
    };

    this.lastEdges = renderMindMapCanvas(
      this.ctx,
      this.model.getDocument(),
      this.boxes,
      this.camera,
      this.theme,
      this.effects,
      overlay,
      this.getVisualOptions(),
      (p) => this.lookupImage(p),
    );

    // 编辑期间每帧同步输入框坐标、尺寸与字号，缩放/平移/弹簧动画中牢牢贴合节点绝不漂移
    if (this.editingId && this.callbacks.onUpdateInlineEdit) {
      const liveDesc = this.buildInlineEditDescriptor(this.editingId, false);
      if (liveDesc) {
        this.callbacks.onUpdateInlineEdit(liveDesc);
      }
    }
  }

  // --- 命中检测 ---

  private clientToScreen(clientX: number, clientY: number): Vec2 {
    const rect = this.canvas.getBoundingClientRect();
    return new Vec2(clientX - rect.left, clientY - rect.top);
  }

  private hitTestNode(worldPos: Vec2, pad = 0, excludeIds?: Set<string>): string | null {
    const zCtx = {
      selectedId: this.selectedId,
      editingId: this.editingId,
      draggingNodeId: this.pointerMode === 'drag-node' ? this.dragNodeId : null,
      zOrderMap: this.zOrderMap,
    };
    // 严格按渲染层叠的逆序命中：视觉上在最上层的节点永远优先被点中
    const boxes = Array.from(this.boxes.values())
      .filter((b) => b.visible && !excludeIds?.has(b.id))
      .sort((a, b) => computeNodeZScore(b, zCtx) - computeNodeZScore(a, zCtx));

    for (const box of boxes) {
      const r = new Rect(box.x, box.y, box.width, box.height);
      if (r.contains(worldPos, pad)) {
        return box.id;
      }
    }
    return null;
  }

  private hitTestFoldButton(worldPos: Vec2): string | null {
    if (!this.settings.autoFoldIndicator) return null;
    const layoutDown = this.model.getDocument().layout === 'down';
    for (const box of this.boxes.values()) {
      if (!box.visible) continue;
      const node = this.model.getNode(box.id);
      if (!node || node.children.length === 0) continue;
      if (!node.collapsed && this.hoveredId !== box.id && this.selectedId !== box.id) continue;
      const foldRect = getFoldButtonRect(box, layoutDown);
      if (foldRect.contains(worldPos, 4)) return box.id;
    }
    return null;
  }

  private hitTestNoteLink(worldPos: Vec2): { nodeId: string; noteLink: string } | null {
    for (const box of this.boxes.values()) {
      if (!box.visible) continue;
      const node = this.model.getNode(box.id);
      if (!node?.noteLink) continue;
      const linkRect = getNoteLinkRect(box, Boolean(node.image?.path));
      if (linkRect.contains(worldPos, 4)) {
        return { nodeId: box.id, noteLink: node.noteLink };
      }
    }
    return null;
  }

  private hitTestImageZoom(worldPos: Vec2): { nodeId: string; imagePath: string } | null {
    for (const box of this.boxes.values()) {
      if (!box.visible) continue;
      const node = this.model.getNode(box.id);
      if (!node?.image?.path) continue;
      if (this.hoveredId !== box.id && this.selectedId !== box.id) continue;
      const measured = measureNode(node, box.depth, this.ctx);
      const imgRect = getNodeImageRect(box, measured);
      if (!imgRect) continue;
      const zoomRect = getImageZoomBadgeRect(imgRect);
      if (zoomRect.contains(worldPos, 4)) {
        return { nodeId: box.id, imagePath: node.image.path };
      }
    }
    return null;
  }

  private hitTestImageResize(worldPos: Vec2): string | null {
    for (const box of this.boxes.values()) {
      if (!box.visible) continue;
      const node = this.model.getNode(box.id);
      if (!node?.image?.path) continue;
      if (this.hoveredId !== box.id && this.selectedId !== box.id) continue;
      const handleRect = getImageResizeHandleRect(box);
      if (handleRect.contains(worldPos, 5)) {
        return box.id;
      }
    }
    return null;
  }

  // --- 事件监听绑定 ---

  private onMouseDown = (e: MouseEvent): void => {
    if (this.editingId) return;
    this.hostEl.focus({ preventScroll: true });

    const screen = this.clientToScreen(e.clientX, e.clientY);
    const world = this.camera.screenToWorld(screen);
    this.pointerDownScreen = screen;
    this.pointerLastScreen = screen;
    this.pointerMoved = false;
    this.pointerWasInside = true;

    // 中键或 Space + 左键 -> 平移画布
    if (e.button === 1 || (e.button === 0 && this.spaceHeld)) {
      e.preventDefault();
      this.pointerMode = 'pan';
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    // 右键 -> 光刃切割（空白处）或 拉线重挂（节点上）
    if (e.button === 2) {
      e.preventDefault();
      this.rightDownClient = new Vec2(e.clientX, e.clientY);
      this.rightDownWorld = world;
      const hitId = this.hitTestNode(world, 3);
      this.rightDownNodeId = hitId;

      if (hitId) {
        this.pointerMode = 'right-connect';
        this.connectCursorWorld = world;
        this.connectTargetNodeId = null;
      } else if (this.settings.enableRightClickCut) {
        this.pointerMode = 'right-blade';
        this.bladeStart = world;
        this.bladeEnd = world;
        this.bladeHitEdgeKeys.clear();
        this.bladeHitNodeIds.clear();
      } else {
        this.pointerMode = 'idle';
      }
      return;
    }

    // 左键
    if (e.button === 0) {
      this.prevLeftDown = this.lastLeftDown;
      this.lastLeftDown = { x: e.clientX, y: e.clientY, time: performance.now(), moved: false };
      // 1. 优先命中折叠徽章
      const foldNodeId = this.hitTestFoldButton(world);
      if (foldNodeId) {
        this.toggleCollapseById(foldNodeId);
        return;
      }

      // 2. 命中图片放大预览按钮
      const zoomHit = this.hitTestImageZoom(world);
      if (zoomHit) {
        this.callbacks.onPreviewImage?.(zoomHit.imagePath);
        return;
      }

      // 2.5 命中图片右下角缩放手柄
      const resizeId = this.hitTestImageResize(world);
      if (resizeId) {
        const node = this.model.getNode(resizeId);
        if (node?.image) {
          this.selectedId = resizeId;
          this.pointerMode = 'resize-image';
          this.resizeNodeId = resizeId;
          this.resizeStartImgW = node.image.width || 240;
          const imgH = node.image.height || 150;
          this.resizeAspectRatio = Math.max(0.3, this.resizeStartImgW / Math.max(1, imgH));
          this.canvas.style.cursor = 'nwse-resize';
          this.requestRender();
          return;
        }
      }

      // 3. 命中笔记双链 / PDF 附件图标
      const linkHit = this.hitTestNoteLink(world);
      if (linkHit) {
        this.callbacks.onOpenNoteLink(linkHit.noteLink);
        return;
      }

      // 4. 命中节点（单点选中并置顶 + 准备拖拽；双击交由原生 dblclick 事件稳妥开启编辑）
      const hitNodeId = this.hitTestNode(world, 2);
      if (hitNodeId) {
        this.raiseNodeZOrder(hitNodeId);
        this.selectedId = hitNodeId;
        this.pointerMode = 'drag-node';
        this.dragNodeId = hitNodeId;
        this.dragDetachedByShake = false;
        this.dragReparentTargetId = null;
        this.shake.reset();

        const box = this.boxes.get(hitNodeId);
        const node = this.model.getNode(hitNodeId);
        if (box && node) {
          this.dragNodeStartBoxPos = new Vec2(box.x, box.y);
          this.dragNodeInitialRootPos = new Vec2(node.rootX, node.rootY);
          this.captureSubtreeOffsets(hitNodeId, new Vec2(box.x, box.y));
        }

        this.requestRender();
        this.callbacks.onStateChange?.();
        return;
      }

      // 5. 空白处单击拖拽 -> 平移画布
      this.selectedId = null;
      this.pointerMode = 'pan';
      this.canvas.style.cursor = 'grabbing';
      this.requestRender();
      this.callbacks.onStateChange?.();
    }
  };

  private onDblClick = (e: MouseEvent): void => {
    if (this.editingId) return;
    e.preventDefault();
    // 严格校验两次左键点击位置间距 ≤ 12px、时间 ≤ 450ms 且未发生拖拽，杜绝「点一下移开再点」误判双击
    if (
      !this.prevLeftDown ||
      !this.lastLeftDown ||
      this.prevLeftDown.moved ||
      this.lastLeftDown.moved ||
      this.lastLeftDown.time - this.prevLeftDown.time > 450 ||
      Math.hypot(this.lastLeftDown.x - this.prevLeftDown.x, this.lastLeftDown.y - this.prevLeftDown.y) > 12
    ) {
      return;
    }
    const screen = this.clientToScreen(e.clientX, e.clientY);
    const world = this.camera.screenToWorld(screen);

    const hitNodeId = this.hitTestNode(world, 4);
    if (hitNodeId) {
      this.openInlineEditFor(hitNodeId);
      return;
    }

    // 双击空白处新建自由主题并立即进入编辑
    this.addFloatingRootAt(world, true);
  };

  private captureSubtreeOffsets(rootId: string, basePos: Vec2): void {
    this.dragSubtreeOffsets.clear();
    const descendants = this.model.getDescendants(rootId);
    for (const did of descendants) {
      const b = this.boxes.get(did);
      if (!b || !b.visible) continue;
      this.dragSubtreeOffsets.set(did, new Vec2(b.x - basePos.x, b.y - basePos.y));
    }
  }

  private onMouseMove = (e: MouseEvent): void => {
    const screen = this.clientToScreen(e.clientX, e.clientY);
    const world = this.camera.screenToWorld(screen);
    const deltaScreen = screen.sub(this.pointerLastScreen);
    if (screen.dist(this.pointerDownScreen) > 5) {
      this.pointerMoved = true;
      if (this.lastLeftDown) this.lastLeftDown.moved = true;
    }

    // 越界强停受击特效（移植自 Project-Graph mouseMoveOutWindowForcedShutdown）：
    // 手势进行中指针跨出画布边缘时，视口四边红光内发光脉冲闪烁；若在划刀则立即结算斩断
    const { width: vw, height: vh } = this.camera.getViewport();
    const inside = screen.x >= 2 && screen.y >= 2 && screen.x <= vw - 2 && screen.y <= vh - 2;
    if (this.pointerMode !== 'idle' && this.pointerWasInside && !inside) {
      const warnColor = RgbaColor.parse(this.settings.bladeHitColor || this.theme.danger);
      this.effects.add(
        new ViewOutlineFlashEffect(warnColor, 18, 0.42, this.settings.edgeGlowSize || 'auto'),
      );
      this.sound.play('edgeHit');

      if (this.pointerMode === 'right-blade' && this.bladeStart) {
        const clampedScreen = new Vec2(
          Math.max(0, Math.min(vw, screen.x)),
          Math.max(0, Math.min(vh, screen.y)),
        );
        this.bladeEnd = this.camera.screenToWorld(clampedScreen);
        this.updateBladeHits();
        this.pointerMode = 'idle';
        this.pointerWasInside = false;
        this.finishRightBlade(e);
        this.pointerLastScreen = screen;
        return;
      }
    }
    this.pointerWasInside = inside;

    if (this.pointerMode === 'pan') {
      this.camera.panByScreenDelta(deltaScreen.x, deltaScreen.y);
      this.pointerLastScreen = screen;
      this.requestRender();
      return;
    }

    if (this.pointerMode === 'resize-image' && this.resizeNodeId) {
      const node = this.model.getNode(this.resizeNodeId);
      if (node?.image) {
        const dxWorld = (screen.x - this.pointerDownScreen.x) / this.camera.currentScale;
        const nextW = Math.round(Math.max(96, Math.min(520, this.resizeStartImgW + dxWorld)));
        const nextH = Math.round(Math.max(60, Math.min(420, nextW / this.resizeAspectRatio)));
        node.image.width = nextW;
        node.image.height = nextH;
        this.recomputeLayout(true);
      }
      this.pointerLastScreen = screen;
      return;
    }

    if (this.pointerMode === 'drag-node' && this.dragNodeId && this.pointerMoved) {
      this.handleNodeDragMove(screen, deltaScreen, world);
      this.pointerLastScreen = screen;
      return;
    }

    if (this.pointerMode === 'right-blade' && this.bladeStart) {
      this.bladeEnd = world;
      this.updateBladeHits();
      this.pointerLastScreen = screen;
      this.requestRender();
      return;
    }

    if (this.pointerMode === 'right-connect' && this.rightDownNodeId) {
      this.connectCursorWorld = world;
      const candidate = this.hitTestNode(world, 12);
      if (
        candidate &&
        candidate !== this.rightDownNodeId &&
        !this.model.isDescendant(candidate, this.rightDownNodeId)
      ) {
        this.connectTargetNodeId = candidate;
      } else {
        this.connectTargetNodeId = null;
      }
      this.pointerLastScreen = screen;
      this.requestRender();
      return;
    }

    // 空闲悬停高亮与光标反馈
    const resizeHit = this.hitTestImageResize(world);
    const zoomHit = this.hitTestImageZoom(world);
    const foldHit = this.hitTestFoldButton(world);
    const linkHit = this.hitTestNoteLink(world);
    const hoverNode = this.hitTestNode(world, 2);
    if (hoverNode !== this.hoveredId) {
      this.hoveredId = hoverNode;
      this.requestRender();
    }
    if (resizeHit) {
      this.canvas.style.cursor = 'nwse-resize';
    } else if (zoomHit || foldHit || linkHit) {
      this.canvas.style.cursor = 'pointer';
    } else if (this.spaceHeld) {
      this.canvas.style.cursor = 'grab';
    } else if (hoverNode) {
      this.canvas.style.cursor = 'pointer';
    } else {
      this.canvas.style.cursor = 'default';
    }
    this.pointerLastScreen = screen;
  };

  private handleNodeDragMove(screen: Vec2, deltaScreen: Vec2, world: Vec2): void {
    const nodeId = this.dragNodeId;
    if (!nodeId) return;
    const node = this.model.getNode(nodeId);
    const box = this.boxes.get(nodeId);
    if (!node || !box) return;

    const totalDeltaWorld = screen.sub(this.pointerDownScreen).mul(1 / this.camera.currentScale);
    const newX = this.dragNodeStartBoxPos.x + totalDeltaWorld.x;
    const newY = this.dragNodeStartBoxPos.y + totalDeltaWorld.y;
    box.x = newX;
    box.y = newY;
    box.targetX = newX;
    box.targetY = newY;

    // 同步带着整棵子树一起移动，视觉极其跟手
    for (const [did, offset] of this.dragSubtreeOffsets.entries()) {
      const db = this.boxes.get(did);
      if (!db) continue;
      db.x = newX + offset.x;
      db.y = newY + offset.y;
      db.targetX = db.x;
      db.targetY = db.y;
    }

    // 拖拽尾迹粒子
    this.dragMoveShadowTick += 1;
    if (this.dragMoveShadowTick % 2 === 0 && deltaScreen.len > 1.5) {
      const color = RgbaColor.parse(resolveBranchColor(node, box, this.theme));
      this.effects.add(
        new NodeMoveShadowEffect(
          new Rect(box.x, box.y, box.width, box.height),
          deltaScreen.mul(1 / this.camera.currentScale),
          color,
          20,
        ),
      );
    }

    // 核心特效 1：快速抖动脱落（ShakeDetector）
    if (
      this.settings.enableShakeDetach &&
      node.parentId &&
      !this.dragDetachedByShake &&
      this.shake.recordPosition(screen)
    ) {
      this.dragDetachedByShake = true;
      const oldEdge = this.lastEdges.find((ed) => ed.parentId === node.parentId && ed.childId === nodeId);
      const center = new Vec2(box.x + box.width / 2, box.y + box.height / 2);
      const color = RgbaColor.parse(resolveBranchColor(node, box, this.theme));
      if (oldEdge) {
        const mid = oldEdge.polyline[Math.floor(oldEdge.polyline.length / 2)] ?? center;
        this.effects.spawnEdgeCut(
          oldEdge.polyline,
          mid,
          color,
          undefined,
          undefined,
          this.settings.bladeGlowSize ?? 8,
          this.settings.bladeCoreColor ?? '#ffffff',
          this.settings.edgeCutBurstStyle || 'cross',
        );
      }
      this.model.detachNode(nodeId, center.x, center.y);
      this.sound.play('detach');
      this.notifyDocChanged();
    }

    // 磁吸重挂载目标检测（排除自己和自己的子孙）
    const excluded = new Set<string>([nodeId, ...this.model.getDescendants(nodeId)]);
    const candidate = this.hitTestNode(world, 14, excluded);
    this.dragReparentTargetId =
      candidate && candidate !== node.parentId ? candidate : null;

    this.requestRender();
  }

  private updateBladeHits(): void {
    const prevEdges = new Set(this.bladeHitEdgeKeys);
    const prevNodes = new Set(this.bladeHitNodeIds);
    this.bladeHitEdgeKeys.clear();
    this.bladeHitNodeIds.clear();
    if (!this.bladeStart || !this.bladeEnd) return;
    if (this.bladeStart.dist(this.bladeEnd) < 8) return;

    const hitColor = RgbaColor.parse(this.settings.bladeHitColor || this.theme.danger);
    const slashAngle = Math.atan2(
      this.bladeEnd.y - this.bladeStart.y,
      this.bladeEnd.x - this.bladeStart.x,
    );

    // 检测连线相交（首次扫过连线瞬间迸发小火花 + 拨弦轻响，连续扫过逐级升调）
    for (const edge of this.lastEdges) {
      const hitPt = segmentPolylineHit(this.bladeStart, this.bladeEnd, edge.polyline);
      if (hitPt) {
        const key = `${edge.parentId}->${edge.childId}`;
        this.bladeHitEdgeKeys.add(key);
        if (!prevEdges.has(key)) {
          this.effects.add(new SparkBurstEffect(hitPt, slashAngle, hitColor, 6, Math.PI / 2, 22));
          this.sound.play('sweepEdge', this.bladeHitEdgeKeys.size - 1);
        }
      }
    }

    // 检测节点相交（首次扫过节点瞬间迸发火花 + 金属轻擦声，连续扫过逐级升调）
    for (const box of this.boxes.values()) {
      if (!box.visible) continue;
      const rect = new Rect(box.x, box.y, box.width, box.height);
      const cutPts = segmentRectCutPoints(rect, this.bladeStart, this.bladeEnd);
      if (cutPts) {
        this.bladeHitNodeIds.add(box.id);
        if (!prevNodes.has(box.id)) {
          this.effects.add(new SparkBurstEffect(cutPts[0], slashAngle, hitColor, 8, Math.PI / 2, 24));
          this.sound.play('sweepNode', this.bladeHitNodeIds.size - 1);
        }
      }
    }
  }

  private onMouseUp = (e: MouseEvent): void => {
    const mode = this.pointerMode;
    this.pointerMode = 'idle';
    this.canvas.style.cursor = this.spaceHeld ? 'grab' : 'default';

    if (mode === 'resize-image') {
      this.resizeNodeId = null;
      this.notifyDocChanged();
      return;
    }

    if (mode === 'drag-node' && this.dragNodeId) {
      this.finishNodeDrag();
      return;
    }

    if (mode === 'right-blade') {
      this.suppressGlobalContextMenuUntil = performance.now() + 260;
      this.finishRightBlade(e);
      return;
    }

    if (mode === 'right-connect') {
      this.suppressGlobalContextMenuUntil = performance.now() + 260;
      this.finishRightConnect(e);
      return;
    }
  };

  private finishNodeDrag(): void {
    const nodeId = this.dragNodeId;
    const targetParentId = this.dragReparentTargetId;
    const moved = this.pointerMoved;
    this.dragNodeId = null;
    this.dragReparentTargetId = null;
    this.dragSubtreeOffsets.clear();
    this.shake.reset();

    if (!nodeId || !moved) {
      this.requestRender();
      return;
    }

    const node = this.model.getNode(nodeId);
    const box = this.boxes.get(nodeId);
    if (!node || !box) return;

    // 1. 磁吸挂载到目标父节点
    if (targetParentId) {
      const targetBox = this.boxes.get(targetParentId);
      const targetNode = this.model.getNode(targetParentId);
      let side: 'left' | 'right' | undefined;
      if (targetNode && targetNode.parentId === null && targetBox && this.model.getDocument().layout === 'both') {
        const myCenterX = box.x + box.width / 2;
        const targetCenterX = targetBox.x + targetBox.width / 2;
        side = myCenterX < targetCenterX ? 'left' : 'right';
      }

      if (this.model.reparentNode(nodeId, targetParentId, undefined, side)) {
        this.recomputeLayout(false);
        const newBox = this.boxes.get(nodeId);
        if (targetBox && newBox) {
          const from = new Vec2(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
          const to = new Vec2(newBox.targetX + newBox.width / 2, newBox.targetY + newBox.height / 2);
          const color = RgbaColor.parse(resolveBranchColor(node, newBox, this.theme));
          this.effects.spawnConnectBurst(from, to, color, RgbaColor.parse(this.theme.flash));
        }
        this.sound.play('connect');
        this.notifyDocChanged();
        return;
      }
    }

    // 2. 如果是根节点（或刚被抖动甩断成的自由根），更新其世界锚点坐标
    if (node.parentId === null) {
      const nextRootX = box.x + box.width / 2;
      const nextRootY = box.y + box.height / 2;
      const movedEnough =
        Math.hypot(nextRootX - this.dragNodeInitialRootPos.x, nextRootY - this.dragNodeInitialRootPos.y) > 2;
      if (movedEnough || this.dragDetachedByShake) {
        this.model.moveRoot(nodeId, nextRootX, nextRootY, !this.dragDetachedByShake);
        this.recomputeLayout(false);
        this.notifyDocChanged();
        return;
      }
    } else if (this.model.getDocument().layout === 'both') {
      // 3. 双向导图下，直接拖过中心根的左右侧即可顺手换边
      const parent = this.model.getNode(node.parentId);
      const parentBox = this.boxes.get(node.parentId);
      if (parent && parent.parentId === null && parentBox) {
        const desiredSide: 'left' | 'right' =
          box.x + box.width / 2 < parentBox.x + parentBox.width / 2 ? 'left' : 'right';
        if (desiredSide !== (node.side || 'right')) {
          this.model.reparentNode(nodeId, parent.id, undefined, desiredSide);
          this.recomputeLayout(false);
          this.notifyDocChanged();
          return;
        }
      }
    }

    // 未重挂也非根节点：平滑弹回自动排版位置
    this.recomputeLayout(false);
  }

  private finishRightBlade(e: MouseEvent): void {
    const start = this.bladeStart;
    const end = this.bladeEnd;
    const hitEdges = new Set(this.bladeHitEdgeKeys);
    const hitNodes = new Set(this.bladeHitNodeIds);

    this.bladeStart = null;
    this.bladeEnd = null;
    this.bladeHitEdgeKeys.clear();
    this.bladeHitNodeIds.clear();

    if (!start || !end || !this.pointerMoved || start.dist(end) < 12) {
      // 右键轻点空白处 -> 弹出菜单
      this.callbacks.onRequestContextMenu(null, e.clientX, e.clientY, this.rightDownWorld);
      this.requestRender();
      return;
    }

    const slashAngle = Math.atan2(end.y - start.y, end.x - start.x);
    let mutated = false;

    // 1. 先处理被斩中的节点：先为所有被刀划中的节点统一触发劈裂碎片特效，再执行级联删除（解决连斩多节点只碎最后一个的问题）
    const deletedIds = new Set<string>();
    if (hitNodes.size > 0) {
      const visual = this.getVisualOptions();
      // 1a. 收集所有会被级联删除的子孙节点（未被刀直接划到的，给爆裂粉尘特效）
      const cascadeDeleted = new Set<string>();
      for (const nid of hitNodes) {
        const node = this.model.getNode(nid);
        const box = this.boxes.get(nid);
        if (!node || !box || !box.visible) continue;

        const rect = new Rect(box.x, box.y, box.width, box.height);
        const cutPts = segmentRectCutPoints(rect, start, end) ?? [rect.center];
        const branchHex = resolveBranchColor(node, box, this.theme, visual);
        const strokeColor = RgbaColor.parse(branchHex, RgbaColor.parse(this.theme.danger));
        const fillColor =
          box.depth === 0 && !node.image?.path
            ? strokeColor
            : RgbaColor.parse(this.theme.branchFill, new RgbaColor(240, 244, 248, 1));

        this.effects.spawnNodeSplit(
          rect,
          cutPts,
          fillColor,
          strokeColor,
          slashAngle,
          this.settings.shatterBurstStyle || 'cross',
        );
        for (const did of this.model.getDescendants(nid)) {
          if (!hitNodes.has(did)) cascadeDeleted.add(did);
        }
      }

      for (const cid of cascadeDeleted) {
        const cNode = this.model.getNode(cid);
        const cBox = this.boxes.get(cid);
        if (!cNode || !cBox || !cBox.visible) continue;
        const cColor = RgbaColor.parse(resolveBranchColor(cNode, cBox, this.theme, visual));
        this.effects.add(
          new ExplodeDashEffect(new Rect(cBox.x, cBox.y, cBox.width, cBox.height), cColor, 18, 24),
        );
      }

      // 1b. 再执行数据层删除，并区分图片卡片与文字节点播放不同碎裂音效
      let hitTextNodeCount = 0;
      let hitImageNodeCount = 0;
      for (const nid of hitNodes) {
        if (deletedIds.has(nid)) continue;
        const targetNode = this.model.getNode(nid);
        if (!targetNode) continue;
        if (targetNode.image?.path) hitImageNodeCount += 1;
        else hitTextNodeCount += 1;

        const res = this.model.deleteNode(nid);
        res.deletedIds.forEach((id) => deletedIds.add(id));
        if (this.selectedId && deletedIds.has(this.selectedId)) {
          this.selectedId = res.nextFocusId;
        }
        mutated = true;
      }
      if (hitImageNodeCount > 0) {
        this.sound.play('cutImage', hitImageNodeCount - 1);
      }
      if (hitTextNodeCount > 0) {
        this.sound.play('cutNode', hitTextNodeCount - 1);
      }
    }

    // 2. 再处理被斩断的连线（将子节点就地断开晋升为自由分支，保留其整棵子树！）
    if (hitEdges.size > 0) {
      let cutEdgeCount = 0;
      for (const edgeKey of hitEdges) {
        const [parentId, childId] = edgeKey.split('->');
        if (!parentId || !childId) continue;
        if (deletedIds.has(parentId) || deletedIds.has(childId)) continue;

        const childNode = this.model.getNode(childId);
        const childBox = this.boxes.get(childId);
        const edge = this.lastEdges.find((ed) => ed.parentId === parentId && ed.childId === childId);
        if (!childNode || !childBox || !childNode.parentId) continue;

        const hitPt =
          (edge && segmentPolylineHit(start, end, edge.polyline)) ||
          new Vec2(childBox.x + childBox.width / 2, childBox.y + childBox.height / 2);
        const color = RgbaColor.parse(resolveBranchColor(childNode, childBox, this.theme));
        if (edge) {
          this.effects.spawnEdgeCut(
            edge.polyline,
            hitPt,
            color,
            start,
            end,
            this.settings.bladeGlowSize ?? 8,
            this.settings.bladeCoreColor ?? '#ffffff',
            this.settings.edgeCutBurstStyle || 'cross',
          );
        }

        const cx = childBox.x + childBox.width / 2;
        const cy = childBox.y + childBox.height / 2;
        if (this.model.detachNode(childId, cx, cy)) {
          cutEdgeCount += 1;
          mutated = true;
        }
      }
      if (cutEdgeCount > 0) {
        this.sound.play('cutEdge', cutEdgeCount - 1);
      }
    }

    // 3. 即使没命中任何对象，挥刀超过 24px 也留下一道利落的刀光余韵 + 破空风声（同步自定义划动颜色、光晕与刀芯色）
    const glowSz = this.settings.bladeGlowSize ?? 8;
    const coreHex = this.settings.bladeCoreColor ?? '#ffffff';
    if (!mutated) {
      this.effects.add(
        new LineCuttingEffect(
          start,
          end,
          RgbaColor.parse(this.settings.bladeColor || '#ef4444'),
          RgbaColor.parse(this.theme.flash),
          10,
          15,
          glowSz,
          coreHex,
        ),
      );
      this.sound.play('slashAir');
    } else {
      // 命中后也叠加一道命中色刀光
      this.effects.add(
        new LineCuttingEffect(
          start,
          end,
          RgbaColor.parse(this.settings.bladeHitColor || '#ef4444'),
          RgbaColor.parse(this.theme.flash),
          11,
          16,
          glowSz,
          coreHex,
        ),
      );
      this.recomputeLayout(false);
      this.notifyDocChanged();
    }
    this.requestRender();
  }

  private finishRightConnect(e: MouseEvent): void {
    const sourceId = this.rightDownNodeId;
    const targetId = this.connectTargetNodeId;
    this.rightDownNodeId = null;
    this.connectTargetNodeId = null;
    this.connectCursorWorld = null;

    if (!this.pointerMoved || !sourceId) {
      // 右键轻点节点 -> 弹出节点右键菜单
      if (sourceId) this.selectedId = sourceId;
      this.callbacks.onRequestContextMenu(sourceId, e.clientX, e.clientY, this.rightDownWorld);
      this.requestRender();
      return;
    }

    // 从父节点 A 右键拉线到节点 B：把 B 挂载为 A 的子节点
    if (targetId && targetId !== sourceId) {
      const srcBox = this.boxes.get(sourceId);
      const tgtBox = this.boxes.get(targetId);
      const srcNode = this.model.getNode(sourceId);
      let side: 'left' | 'right' | undefined;
      if (srcNode && srcNode.parentId === null && srcBox && tgtBox && this.model.getDocument().layout === 'both') {
        side = tgtBox.x + tgtBox.width / 2 < srcBox.x + srcBox.width / 2 ? 'left' : 'right';
      }

      if (this.model.reparentNode(targetId, sourceId, undefined, side)) {
        this.recomputeLayout(false);
        const newTgtBox = this.boxes.get(targetId);
        const tgtNode = this.model.getNode(targetId);
        if (srcBox && newTgtBox && tgtNode) {
          const from = new Vec2(srcBox.x + srcBox.width / 2, srcBox.y + srcBox.height / 2);
          const to = new Vec2(newTgtBox.targetX + newTgtBox.width / 2, newTgtBox.targetY + newTgtBox.height / 2);
          const color = RgbaColor.parse(resolveBranchColor(tgtNode, newTgtBox, this.theme));
          this.effects.spawnConnectBurst(from, to, color, RgbaColor.parse(this.theme.flash));
        }
        this.sound.play('connect');
        this.notifyDocChanged();
        return;
      }
    }

    this.requestRender();
  }

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  /** 从画布按住右键划出边界并在侧边栏/其它区域松手时，在捕获阶段拦截紧随 mouseup 触发的系统/Obsidian 右键菜单 */
  private onWindowContextMenu = (e: MouseEvent): void => {
    if (
      this.pointerMode === 'right-blade' ||
      this.pointerMode === 'right-connect' ||
      performance.now() <= this.suppressGlobalContextMenuUntil
    ) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const screen = this.clientToScreen(e.clientX, e.clientY);

    // Shift+滚轮：水平平移；普通滚轮 / Ctrl+滚轮：指针定点平滑缩放
    if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
      this.camera.panByScreenDelta(-e.deltaY, -e.deltaX);
      this.requestRender();
      return;
    }

    const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
    this.camera.zoomAtScreenPoint(screen, factor);
    this.requestRender();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.editingId) return;

    const mod = e.ctrlKey || e.metaKey;

    if (e.code === 'Space' && !mod) {
      e.preventDefault();
      this.spaceHeld = true;
      if (this.pointerMode === 'idle') this.canvas.style.cursor = 'grab';
      return;
    }

    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }

    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      this.redo();
      return;
    }

    if (mod && e.key === '0') {
      e.preventDefault();
      this.fitView(false);
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      this.addChildToSelected(true);
      return;
    }

    if (e.key === 'Enter' && !mod) {
      e.preventDefault();
      this.addSiblingToSelected(true);
      return;
    }

    if (e.key === 'F2' && this.selectedId) {
      e.preventDefault();
      this.openInlineEditFor(this.selectedId);
      return;
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedId) {
      e.preventDefault();
      this.deleteNodeById(this.selectedId);
      return;
    }

    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && this.selectedId) {
      e.preventDefault();
      if (this.model.reorderSibling(this.selectedId, e.key === 'ArrowUp' ? -1 : 1)) {
        this.recomputeLayout(false);
        this.notifyDocChanged();
      }
      return;
    }

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      this.navigateByArrow(e.key);
      return;
    }

    if (e.key === 'Escape') {
      this.selectedId = null;
      this.requestRender();
      this.callbacks.onStateChange?.();
      return;
    }

    // XMind 习惯：选中节点后直接打字（英文/数字/中文输入法）立即进入编辑
    if (this.selectedId && !mod && !e.altKey) {
      if (e.key.length === 1 && e.key !== ' ') {
        e.preventDefault();
        this.openInlineEditFor(this.selectedId, e.key);
        return;
      }
      if (e.key === 'Process' || e.isComposing) {
        this.openInlineEditFor(this.selectedId, '');
        return;
      }
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space') {
      this.spaceHeld = false;
      if (this.pointerMode === 'idle') this.canvas.style.cursor = 'default';
    }
  };

  private navigateByArrow(key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void {
    const doc = this.model.getDocument();
    if (!this.selectedId) {
      this.selectedId = doc.roots[0] ?? null;
      this.requestRender();
      return;
    }

    const curBox = this.boxes.get(this.selectedId);
    if (!curBox) return;
    const curCenter = new Vec2(curBox.x + curBox.width / 2, curBox.y + curBox.height / 2);

    // 空间最近邻方向导航（在 4 种布局与多自由根之间都自然直觉）
    const dirVec =
      key === 'ArrowRight'
        ? new Vec2(1, 0)
        : key === 'ArrowLeft'
          ? new Vec2(-1, 0)
          : key === 'ArrowDown'
            ? new Vec2(0, 1)
            : new Vec2(0, -1);

    let bestId: string | null = null;
    let bestScore = Infinity;

    for (const box of this.boxes.values()) {
      if (!box.visible || box.id === this.selectedId) continue;
      const c = new Vec2(box.x + box.width / 2, box.y + box.height / 2);
      const diff = c.sub(curCenter);
      const forward = diff.x * dirVec.x + diff.y * dirVec.y;
      if (forward <= 8) continue;
      const lateral = Math.abs(diff.x * -dirVec.y + diff.y * dirVec.x);
      // 限制在合理扇区内并偏向同轴相邻节点
      if (lateral > forward * 2.4 + 90) continue;
      const score = forward + lateral * 2.2;
      if (score < bestScore) {
        bestScore = score;
        bestId = box.id;
      }
    }

    if (bestId) {
      this.selectedId = bestId;
      this.requestRender();
      this.callbacks.onStateChange?.();
    }
  }

  private bindEvents(): void {
    this.canvas.addEventListener('mousedown', this.onMouseDown);
    this.canvas.addEventListener('dblclick', this.onDblClick);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('contextmenu', this.onWindowContextMenu, true);
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.hostEl.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    this.canvas.removeEventListener('dblclick', this.onDblClick);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('contextmenu', this.onWindowContextMenu, true);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.hostEl.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.sound.dispose();
    this.effects.clear();
    this.imageCache.clear();
  }
}
