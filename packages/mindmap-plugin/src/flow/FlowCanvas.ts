import { Camera } from '../core/camera';
import {
  EffectEngine,
  ExplodeDashEffect,
  LineCuttingEffect,
  NodeMoveShadowEffect,
  ShatterBurstEffect,
  SparkBurstEffect,
  ViewOutlineFlashEffect,
} from '../core/effects';
import {
  Rect,
  RgbaColor,
  segmentIntersection,
  segmentPolylineHit,
  segmentRectCutPoints,
  Vec2,
} from '../core/math';
import { SoundService } from '../core/sound';
import {
  BackgroundGridStyle,
  EdgeGlowSize,
  ShatterBurstStyle,
  ThemePalette,
} from '../core/types';
import {
  EDGE_STROKES_DARK,
  EDGE_STROKES_LIGHT,
  FlowRenderer,
  getQuickHandleWorldPos,
  getResizeHandleWorldPos,
} from './FlowRenderer';
import {
  autoLayoutFlow,
  cloneFlowDocument,
  computeFlowBounds,
  computeSnapGuides,
  createFlowNode,
  genFlowId,
} from './model';
import {
  ALL_PORTS,
  buildEdgeGeometry,
  distanceToPolyline,
  getPortNormal,
  getPortPoint,
  hitTestNode,
  oppositePort,
  pickBestPorts,
  type FlowEdgeGeometry,
  type Point,
} from './routing';
import {
  FLOW_COLORS,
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

export type FlowTool = 'select' | FlowShape;

export interface FlowCanvasCallbacks {
  onChange?: (doc: FlowDocument) => void;
  onSelectionChange?: (state: { nodeIds: string[]; edgeId: string | null }) => void;
  onToolChange?: (tool: FlowTool) => void;
  onZoomChange?: (zoom: number) => void;
  onRequestContextMenu?: (
    target: { kind: 'canvas'; worldX: number; worldY: number } | { kind: 'node'; nodeId: string } | { kind: 'edge'; edgeId: string },
    clientX: number,
    clientY: number,
  ) => void;
}

interface ResizeDrag {
  kind: 'resize';
  nodeId: string;
  corner: 'nw' | 'ne' | 'sw' | 'se';
  startClientX: number;
  startClientY: number;
  orig: { x: number; y: number; w: number; h: number };
  changed: boolean;
}

interface MoveDrag {
  kind: 'move';
  nodeIds: string[];
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  lastClientY: number;
  lastShadowAt: number;
  lastEdgeHitAt: number;
  origPos: Map<string, { x: number; y: number }>;
  changed: boolean;
}

interface ConnectDrag {
  kind: 'connect';
  fromNodeId: string;
  fromPort: FlowPort;
  autoPort: boolean;
  fromQuickHandle: boolean;
  startClientX: number;
  startClientY: number;
  cursorX: number;
  cursorY: number;
  hoverTarget: { nodeId: string; port: FlowPort } | null;
  isRightButton: boolean;
}

interface BendDrag {
  kind: 'bend';
  edgeId: string;
  axis: 'x' | 'y';
  startWorldPos: number;
  origBendOffset: number;
  changed: boolean;
}

interface RightBladeDrag {
  kind: 'right-blade';
  startClientX: number;
  startClientY: number;
  startWorld: Point;
  curWorld: Point;
  lastEdgeHitAt: number;
  hitEdgeIds: Set<string>;
  hitLabelEdgeIds: Set<string>;
  hitNodeIds: Set<string>;
  hitEdgeMeta: Map<string, { cutPoint: Vec2; polyline: Vec2[]; color: RgbaColor }>;
  hitLabelMeta: Map<string, { cutPoints: Vec2[]; rect: Rect; fill: RgbaColor; stroke: RgbaColor }>;
  hitNodeMeta: Map<string, { cutPoints: Vec2[]; rect: Rect; fill: RgbaColor; stroke: RgbaColor }>;
}

interface PanDrag {
  kind: 'pan';
  lastClientX: number;
  lastClientY: number;
}

interface MarqueeDrag {
  kind: 'marquee';
  startWorldX: number;
  startWorldY: number;
  curWorldX: number;
  curWorldY: number;
}

interface RightMenuPending {
  kind: 'right-menu';
  target:
    | { kind: 'canvas'; worldX: number; worldY: number }
    | { kind: 'node'; nodeId: string }
    | { kind: 'edge'; edgeId: string };
}

type ActiveDrag =
  | ResizeDrag
  | MoveDrag
  | ConnectDrag
  | BendDrag
  | RightBladeDrag
  | RightMenuPending
  | PanDrag
  | MarqueeDrag
  | null;

export class FlowCanvas {
  private readonly hostEl: HTMLElement;
  private readonly readOnly: boolean;
  private readonly callbacks: FlowCanvasCallbacks;

  private doc: FlowDocument;
  private history: FlowDocument[] = [];
  private redoStack: FlowDocument[] = [];

  private readonly camera = new Camera();
  private readonly renderer = new FlowRenderer();
  private readonly effects = new EffectEngine();
  private readonly sound = new SoundService();

  private activeTool: FlowTool = 'select';
  private spacePressed = false;
  private isDark = false;
  private canvasBgColor = '';
  private backgroundGrid: BackgroundGridStyle = 'dots';
  private enableRightClickCut = true;
  private bladeColor = '#ef4444';
  private bladeHitColor = '#ef4444';
  private bladeCoreColor = '#ffffff';
  private bladeGlowSize = 8;
  private edgeGlowSize: EdgeGlowSize = 'auto';
  private shatterBurstStyle: ShatterBurstStyle = 'cross';
  private edgeCutBurstStyle: ShatterBurstStyle = 'cross';

  private selectedNodeIds = new Set<string>();
  private selectedEdgeId: string | null = null;
  private hoveredNodeId: string | null = null;
  private hoveredEdgeId: string | null = null;
  private hoveredPort: { nodeId: string; port: FlowPort } | null = null;
  private hoveredBendEdgeId: string | null = null;
  private editingNodeId: string | null = null;
  private editingEdgeId: string | null = null;
  private commitInlineEditorFn: (() => void) | null = null;

  private activeDrag: ActiveDrag = null;
  private snapGuides: SnapGuide[] = [];
  private ghostShape: {
    shape: FlowShape;
    x: number;
    y: number;
    w: number;
    h: number;
    text: string;
    color: FlowColor;
  } | null = null;

  private lastEdgeGeoms = new Map<string, FlowEdgeGeometry>();
  private suppressContextMenuUntil = 0;
  private pointerWasInside = true;
  private prevLeftClick: { x: number; y: number; time: number; moved: boolean; closedEditor: boolean } | null = null;
  private lastLeftClick: { x: number; y: number; time: number; moved: boolean; closedEditor: boolean } | null = null;

  private stageEl!: HTMLElement;
  private canvasEl!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private editorOverlayEl!: HTMLElement;

  private dpr = 1;
  private rafId = 0;
  private lastTs = 0;
  private needsDraw = true;
  private pendingInitialFit = true;
  private lastReportedZoom = 1;
  private cleanupFns: Array<() => void> = [];
  private resizeObserver: ResizeObserver | null = null;

  constructor(
    hostEl: HTMLElement,
    initialDoc: FlowDocument,
    opts: { readOnly?: boolean; callbacks?: FlowCanvasCallbacks } = {},
  ) {
    this.hostEl = hostEl;
    this.readOnly = Boolean(opts.readOnly);
    this.callbacks = opts.callbacks || {};
    this.doc = cloneFlowDocument(initialDoc);
    this.camera.minScale = 0.2;
    this.camera.maxScale = 2.6;

    this.detectThemeAndFont();
    this.buildDom();
    this.bindEvents();
    this.resizeCanvas();
    this.requestFrame();
  }

  private detectThemeAndFont(): void {
    const doc = this.hostEl.ownerDocument;
    const body = doc.body;
    this.isDark = body.classList.contains('theme-dark');
    const win = doc.defaultView || window;
    const font = win.getComputedStyle(body).fontFamily;
    if (font) this.renderer.setFontFamily(font);
  }

  private buildDom(): void {
    this.hostEl.empty();
    this.stageEl = this.hostEl.createDiv({
      cls: `wf-stage${this.readOnly ? ' is-readonly' : ''}`,
      attr: { tabindex: '0' },
    });
    this.canvasEl = this.stageEl.createEl('canvas', { cls: 'wf-canvas' });
    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    this.editorOverlayEl = this.stageEl.createDiv({ cls: 'wf-editor-overlay' });
  }

  private bindEvents(): void {
    const doc = this.hostEl.ownerDocument;
    const win = doc.defaultView || window;

    const onPointerDown = (e: PointerEvent) => this.handlePointerDown(e);
    const onDblClick = (e: MouseEvent) => this.handleDblClick(e);
    const onWheel = (e: WheelEvent) => this.handleWheel(e);
    const onStageContextMenu = (e: MouseEvent) => e.preventDefault();
    const onWinContextMenu = (e: MouseEvent) => {
      if (
        this.activeDrag?.kind === 'right-blade' ||
        this.activeDrag?.kind === 'right-menu' ||
        (this.activeDrag?.kind === 'connect' && this.activeDrag.isRightButton) ||
        performance.now() <= this.suppressContextMenuUntil
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onWinPointerMove = (e: PointerEvent) => this.handlePointerMove(e);
    const onWinPointerUp = (e: PointerEvent) => this.handlePointerUp(e);
    const onKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);
    const onKeyUp = (e: KeyboardEvent) => this.handleKeyUp(e);
    const onWinBlur = () => {
      this.spacePressed = false;
      if (this.activeDrag) {
        this.activeDrag = null;
        this.snapGuides = [];
        this.requestFrame();
      }
      this.updateCursor();
    };

    this.canvasEl.addEventListener('pointerdown', onPointerDown);
    this.canvasEl.addEventListener('dblclick', onDblClick);
    this.canvasEl.addEventListener('wheel', onWheel, { passive: false });
    this.stageEl.addEventListener('contextmenu', onStageContextMenu);
    win.addEventListener('contextmenu', onWinContextMenu, true);
    win.addEventListener('pointermove', onWinPointerMove);
    win.addEventListener('pointerup', onWinPointerUp);
    win.addEventListener('pointercancel', onWinPointerUp);
    this.stageEl.addEventListener('keydown', onKeyDown);
    win.addEventListener('keyup', onKeyUp);
    win.addEventListener('blur', onWinBlur);

    let resizeScheduled = false;
    this.resizeObserver = new ResizeObserver(() => {
      if (resizeScheduled) return;
      resizeScheduled = true;
      window.requestAnimationFrame(() => {
        resizeScheduled = false;
        if (!this.canvasEl.isConnected) return;
        this.resizeCanvas();
        if (this.pendingInitialFit) {
          this.fitToView(64, true);
        } else {
          this.requestFrame();
        }
      });
    });
    this.resizeObserver.observe(this.stageEl);

    const obs = new MutationObserver(() => {
      const prev = this.isDark;
      this.detectThemeAndFont();
      if (prev !== this.isDark) this.requestFrame();
    });
    obs.observe(doc.body, { attributes: true, attributeFilter: ['class'] });

    this.cleanupFns.push(
      () => this.canvasEl.removeEventListener('pointerdown', onPointerDown),
      () => this.canvasEl.removeEventListener('dblclick', onDblClick),
      () => this.canvasEl.removeEventListener('wheel', onWheel),
      () => this.stageEl.removeEventListener('contextmenu', onStageContextMenu),
      () => win.removeEventListener('contextmenu', onWinContextMenu, true),
      () => win.removeEventListener('pointermove', onWinPointerMove),
      () => win.removeEventListener('pointerup', onWinPointerUp),
      () => win.removeEventListener('pointercancel', onWinPointerUp),
      () => this.stageEl.removeEventListener('keydown', onKeyDown),
      () => win.removeEventListener('keyup', onKeyUp),
      () => win.removeEventListener('blur', onWinBlur),
      () => this.resizeObserver?.disconnect(),
      () => obs.disconnect(),
    );
  }

  destroy(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.effects.clear();
    this.sound.dispose();
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns = [];
    this.hostEl.empty();
  }

  // ── Public API ──

  getDocument(): FlowDocument {
    return cloneFlowDocument(this.doc);
  }

  setDocument(doc: FlowDocument, opts: { resetHistory?: boolean; fit?: boolean } = {}): void {
    this.doc = cloneFlowDocument(doc);
    if (opts.resetHistory) {
      this.history = [];
      this.redoStack = [];
    }
    this.selectedNodeIds.clear();
    this.selectedEdgeId = null;
    this.closeInlineEditor();
    this.notifySelection();
    if (opts.fit) {
      this.pendingInitialFit = true;
      this.fitToView(64, true);
    } else {
      this.requestFrame();
    }
  }

  setTool(tool: FlowTool): void {
    if (this.readOnly) return;
    this.activeTool = tool;
    this.updateCursor();
    this.callbacks.onToolChange?.(tool);
    this.requestFrame();
  }

  getTool(): FlowTool {
    return this.activeTool;
  }

  getZoom(): number {
    return this.camera.targetScale;
  }

  getSelection(): { nodes: FlowNode[]; edge: FlowEdge | null } {
    const nodes = this.doc.nodes.filter((n) => this.selectedNodeIds.has(n.id));
    const edge = this.selectedEdgeId ? this.doc.edges.find((e) => e.id === this.selectedEdgeId) || null : null;
    return { nodes, edge };
  }

  setZoomCentered(nextZoom: number): void {
    this.camera.setTargetZoom(nextZoom);
    this.requestFrame();
  }

  fitToView(padding = 64, instant = false): void {
    this.resizeCanvas();
    const { width, height } = this.camera.getViewport();
    if (width < 20 || height < 20) return;
    this.pendingInitialFit = false;
    if (this.doc.nodes.length === 0) {
      this.camera.fitToRects([], padding, instant);
    } else {
      const b = computeFlowBounds(this.doc);
      this.camera.fitToRects([new Rect(b.x, b.y, b.w, b.h)], padding, instant);
    }
    this.requestFrame();
  }

  applyBladeSettings(opts: {
    enableEffects?: boolean;
    enableSound?: boolean;
    enableRightClickCut?: boolean;
    bladeColor?: string;
    bladeHitColor?: string;
    bladeCoreColor?: string;
    bladeGlowSize?: number;
    edgeGlowSize?: EdgeGlowSize;
    shatterBurstStyle?: ShatterBurstStyle;
    edgeCutBurstStyle?: ShatterBurstStyle;
    backgroundGrid?: BackgroundGridStyle;
    canvasBgColor?: string;
  }): void {
    if (opts.enableEffects !== undefined) this.effects.enabled = opts.enableEffects;
    if (opts.enableSound !== undefined) this.sound.enabled = opts.enableSound;
    if (opts.enableRightClickCut !== undefined) this.enableRightClickCut = opts.enableRightClickCut;
    if (opts.bladeColor !== undefined) this.bladeColor = opts.bladeColor || '#ef4444';
    if (opts.bladeHitColor !== undefined) this.bladeHitColor = opts.bladeHitColor || '#ef4444';
    if (opts.bladeCoreColor !== undefined) this.bladeCoreColor = opts.bladeCoreColor;
    if (opts.bladeGlowSize !== undefined) this.bladeGlowSize = opts.bladeGlowSize;
    if (opts.edgeGlowSize) this.edgeGlowSize = opts.edgeGlowSize;
    if (opts.shatterBurstStyle) this.shatterBurstStyle = opts.shatterBurstStyle;
    if (opts.edgeCutBurstStyle) this.edgeCutBurstStyle = opts.edgeCutBurstStyle;
    if (opts.backgroundGrid) this.backgroundGrid = opts.backgroundGrid;
    if (opts.canvasBgColor !== undefined) this.canvasBgColor = opts.canvasBgColor;
    this.requestFrame();
  }

  previewEdgeGlow(): void {
    const warnColor = RgbaColor.parse(this.bladeHitColor || '#ef4444');
    this.effects.add(new ViewOutlineFlashEffect(warnColor, 20, 0.42, this.edgeGlowSize || 'auto'));
    this.requestFrame();
  }

  previewShatterBurst(overrideStyle?: ShatterBurstStyle, radius = 52): void {
    const style = overrideStyle ?? this.shatterBurstStyle ?? 'cross';
    const color = RgbaColor.parse(this.bladeHitColor || '#ef4444');
    const center = this.camera.location.clone();
    const angle = -0.42;
    const maxTime = style === 'ring' || style === 'diamond' ? 28 : 22;
    this.effects.add(new ShatterBurstEffect(center, radius, angle, color, style, maxTime));
    this.effects.add(new SparkBurstEffect(center, angle, color, 10, Math.PI * 0.75, 32));
    this.requestFrame();
  }

  /** 左侧图形栏拖入画布时的实时真实图形半透明预览（带 Figma 磁吸对齐线） */
  previewExternalShape(shape: FlowShape, clientX: number, clientY: number): boolean {
    if (this.readOnly) return false;
    const rect = this.canvasEl.getBoundingClientRect();
    const inside = clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
    if (!inside) {
      if (this.ghostShape || this.snapGuides.length > 0) {
        this.ghostShape = null;
        this.snapGuides = [];
        this.requestFrame();
      }
      return false;
    }
    const wpt = this.clientToWorld(clientX, clientY);
    const def = FLOW_SHAPE_DEFAULTS[shape];
    let x = Math.round(wpt.x - def.w / 2);
    let y = Math.round(wpt.y - def.h / 2);
    const stationary = this.doc.nodes.filter((n) => !isContainerShape(n.shape));
    if (stationary.length > 0 && !isContainerShape(shape)) {
      const snap = computeSnapGuides({ x, y, w: def.w, h: def.h }, stationary, 8 / this.camera.currentScale);
      x += snap.dx;
      y += snap.dy;
      this.snapGuides = snap.guides;
    } else {
      this.snapGuides = [];
    }
    this.ghostShape = {
      shape,
      x,
      y,
      w: def.w,
      h: def.h,
      text: def.defaultText,
      color: def.defaultColor,
    };
    this.requestFrame();
    return true;
  }

  commitExternalShape(shape: FlowShape, clientX: number, clientY: number): boolean {
    if (this.readOnly) return false;
    const ghost = this.ghostShape;
    this.ghostShape = null;
    this.snapGuides = [];
    if (ghost && ghost.shape === shape) {
      this.addShapeAtWorld(shape, ghost.x + ghost.w / 2, ghost.y + ghost.h / 2);
      return true;
    }
    return this.addShapeAtClient(shape, clientX, clientY);
  }

  cancelExternalShape(): void {
    if (this.ghostShape || this.snapGuides.length > 0) {
      this.ghostShape = null;
      this.snapGuides = [];
      this.requestFrame();
    }
  }

  addShapeAtClient(shape: FlowShape, clientX: number, clientY: number): boolean {
    if (this.readOnly) return false;
    const rect = this.canvasEl.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
      return false;
    }
    const world = this.clientToWorld(clientX, clientY);
    this.addShapeAtWorld(shape, world.x, world.y);
    return true;
  }

  addShapeAtWorld(shape: FlowShape, worldX: number, worldY: number): void {
    if (this.readOnly) return;
    this.pushHistory();
    const node = createFlowNode(shape, worldX, worldY);
    this.doc.nodes.push(node);
    this.selectOnlyNode(node.id);
    this.spawnCreateFx(node);
    this.sound.play('create');
    this.emitChange();
    this.requestFrame();
    this.startEditNode(node.id);
  }

  addShapeAtCenter(shape: FlowShape): void {
    if (this.readOnly) return;
    const jitter = (this.doc.nodes.length % 5) * 18 - 36;
    this.addShapeAtWorld(shape, this.camera.location.x + jitter, this.camera.location.y + jitter);
  }

  editNodeById(nodeId: string): void {
    if (this.readOnly) return;
    this.selectOnlyNode(nodeId);
    this.startEditNode(nodeId);
  }

  editEdgeById(edgeId: string): void {
    if (this.readOnly) return;
    this.selectedNodeIds.clear();
    this.selectedEdgeId = edgeId;
    this.notifySelection();
    this.startEditEdge(edgeId);
  }

  updateSelectedNodes(patch: Partial<Pick<FlowNode, 'shape' | 'color'>>): void {
    if (this.readOnly || this.selectedNodeIds.size === 0) return;
    this.pushHistory();
    for (const n of this.doc.nodes) {
      if (!this.selectedNodeIds.has(n.id)) continue;
      if (patch.shape && patch.shape !== n.shape) {
        const def = FLOW_SHAPE_DEFAULTS[patch.shape];
        const cx = n.x + n.w / 2;
        const cy = n.y + n.h / 2;
        n.shape = patch.shape;
        n.w = isContainerShape(patch.shape) || patch.shape === 'circle' || patch.shape === 'doublecircle'
          ? def.w
          : Math.max(def.w, n.w);
        n.h = isContainerShape(patch.shape) ||
          patch.shape === 'diamond' ||
          patch.shape === 'cylinder' ||
          patch.shape === 'circle' ||
          patch.shape === 'doublecircle' ||
          patch.shape === 'cloud' ||
          patch.shape === 'actor' ||
          patch.shape === 'triangle'
          ? def.h
          : Math.min(n.h, def.h + 24);
        n.x = Math.round(cx - n.w / 2);
        n.y = Math.round(cy - n.h / 2);
      }
      if (patch.color) n.color = patch.color;
    }
    this.emitChange();
    this.notifySelection();
    this.requestFrame();
  }

  updateSelectedEdge(patch: Partial<Pick<FlowEdge, 'routing' | 'dashed' | 'animate' | 'color' | 'label'>>): void {
    if (this.readOnly || !this.selectedEdgeId) return;
    const edge = this.doc.edges.find((e) => e.id === this.selectedEdgeId);
    if (!edge) return;
    this.pushHistory();
    if (patch.routing !== undefined) {
      edge.routing = patch.routing;
      delete edge.bendOffset;
    }
    if (patch.dashed !== undefined) edge.dashed = patch.dashed;
    if (patch.animate !== undefined) edge.animate = patch.animate;
    if (patch.color !== undefined) edge.color = patch.color;
    if (patch.label !== undefined) edge.label = patch.label.trim() || undefined;
    this.emitChange();
    this.notifySelection();
    this.requestFrame();
  }

  startEditSelectedEdgeLabel(): void {
    if (this.readOnly || !this.selectedEdgeId) return;
    this.startEditEdge(this.selectedEdgeId);
  }

  deleteSelection(): void {
    if (this.readOnly) return;
    if (this.selectedNodeIds.size === 0 && !this.selectedEdgeId) return;
    this.pushHistory();
    if (this.selectedNodeIds.size > 0) {
      const del = this.selectedNodeIds;
      for (const n of this.doc.nodes) {
        if (!del.has(n.id)) continue;
        const pal = getFlowPalette(n.color, this.isDark);
        this.effects.add(
          new ExplodeDashEffect(new Rect(n.x, n.y, n.w, n.h), RgbaColor.parse(pal.stroke), 28, 28),
        );
      }
      this.doc.nodes = this.doc.nodes.filter((n) => !del.has(n.id));
      this.doc.edges = this.doc.edges.filter((e) => !del.has(e.from) && !del.has(e.to));
      this.selectedNodeIds.clear();
    } else if (this.selectedEdgeId) {
      const edge = this.doc.edges.find((e) => e.id === this.selectedEdgeId);
      const geom = edge ? this.lastEdgeGeoms.get(edge.id) : undefined;
      if (edge && geom) {
        const poly = geom.points.map((p) => new Vec2(p.x, p.y));
        const mid = new Vec2(geom.labelPos.x, geom.labelPos.y);
        const stroke = (this.isDark ? EDGE_STROKES_DARK : EDGE_STROKES_LIGHT)[edge.color || 'default'] || '#94a3b8';
        this.effects.spawnEdgeCut(
          poly,
          mid,
          RgbaColor.parse(stroke),
          undefined,
          undefined,
          this.bladeGlowSize,
          this.bladeCoreColor,
          this.edgeCutBurstStyle,
        );
      }
      this.doc.edges = this.doc.edges.filter((e) => e.id !== this.selectedEdgeId);
      this.selectedEdgeId = null;
    }
    this.closeInlineEditor();
    this.sound.play('delete');
    this.emitChange();
    this.notifySelection();
    this.requestFrame();
  }

  duplicateSelection(): void {
    if (this.readOnly || this.selectedNodeIds.size === 0) return;
    this.pushHistory();
    const idMap = new Map<string, string>();
    const newNodes: FlowNode[] = [];
    for (const n of this.doc.nodes) {
      if (!this.selectedNodeIds.has(n.id)) continue;
      const copy: FlowNode = {
        ...n,
        id: genFlowId(isContainerShape(n.shape) ? 'g' : 'n'),
        x: n.x + 28,
        y: n.y + 28,
      };
      idMap.set(n.id, copy.id);
      newNodes.push(copy);
    }
    const newEdges: FlowEdge[] = [];
    for (const e of this.doc.edges) {
      const nf = idMap.get(e.from);
      const nt = idMap.get(e.to);
      if (nf && nt) {
        newEdges.push({ ...e, id: genFlowId('e'), from: nf, to: nt });
      }
    }
    this.doc.nodes.push(...newNodes);
    this.doc.edges.push(...newEdges);
    this.selectedNodeIds = new Set(newNodes.map((n) => n.id));
    this.selectedEdgeId = null;
    for (const n of newNodes) this.spawnCreateFx(n);
    this.sound.play('create');
    this.emitChange();
    this.notifySelection();
    this.requestFrame();
  }

  runAutoLayout(): void {
    if (this.readOnly) return;
    this.pushHistory();
    this.doc = autoLayoutFlow(this.doc);
    this.emitChange();
    this.fitToView(64, false);
  }

  setDefaultRouting(routing: FlowRouting): void {
    if (this.readOnly) return;
    this.pushHistory();
    this.doc.defaultRouting = routing;
    for (const e of this.doc.edges) {
      delete e.routing;
      delete e.bendOffset;
    }
    this.emitChange();
    this.requestFrame();
  }

  undo(): void {
    if (this.readOnly || this.history.length === 0) return;
    this.redoStack.push(cloneFlowDocument(this.doc));
    this.doc = this.history.pop()!;
    this.selectedNodeIds.clear();
    this.selectedEdgeId = null;
    this.closeInlineEditor();
    this.effects.add(new ViewOutlineFlashEffect(RgbaColor.parse('#3b82f6'), 18, 0.34, this.edgeGlowSize));
    this.sound.play('undo');
    this.emitChange();
    this.notifySelection();
    this.requestFrame();
  }

  redo(): void {
    if (this.readOnly || this.redoStack.length === 0) return;
    this.history.push(cloneFlowDocument(this.doc));
    this.doc = this.redoStack.pop()!;
    this.selectedNodeIds.clear();
    this.selectedEdgeId = null;
    this.closeInlineEditor();
    this.effects.add(new ViewOutlineFlashEffect(RgbaColor.parse('#10b981'), 18, 0.34, this.edgeGlowSize));
    this.sound.play('redo');
    this.emitChange();
    this.notifySelection();
    this.requestFrame();
  }

  canUndo(): boolean {
    return this.history.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  // ── 60Hz 阻尼渲染循环 ──

  private resizeCanvas(): void {
    const rect = this.stageEl.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = dpr;
    if (this.canvasEl.width !== Math.round(w * dpr) || this.canvasEl.height !== Math.round(h * dpr)) {
      this.canvasEl.width = Math.round(w * dpr);
      this.canvasEl.height = Math.round(h * dpr);
    }
    this.camera.setViewport(w, h);
  }

  private requestFrame(): void {
    this.needsDraw = true;
    if (this.rafId) return;
    this.lastTs = performance.now();
    this.rafId = window.requestAnimationFrame((ts) => this.tickLoop(ts));
  }

  private tickLoop(ts: number): void {
    this.rafId = 0;
    const dt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
    this.lastTs = ts;

    const camMoving = this.camera.tick(dt);
    const fxMoving = this.effects.tick(dt);
    const hasAnimatedEdges = this.doc.edges.some((e) => e.animate);
    const hasActiveConnect = this.activeDrag?.kind === 'connect';
    const hasActiveBlade = this.activeDrag?.kind === 'right-blade';

    if (Math.abs(this.camera.currentScale - this.lastReportedZoom) > 0.01) {
      this.lastReportedZoom = this.camera.currentScale;
      this.callbacks.onZoomChange?.(this.camera.currentScale);
      this.repositionInlineEditor();
    } else if (camMoving) {
      this.repositionInlineEditor();
    }

    if (this.needsDraw || camMoving || fxMoving || hasAnimatedEdges || hasActiveConnect || hasActiveBlade) {
      this.needsDraw = false;
      this.drawNow(ts / 1000);
    }

    if (camMoving || fxMoving || hasAnimatedEdges || hasActiveConnect || hasActiveBlade) {
      this.rafId = window.requestAnimationFrame((nextTs) => this.tickLoop(nextTs));
    }
  }

  private drawNow(nowSec: number): void {
    const drag = this.activeDrag;
    const effectiveDark = this.resolveEffectiveDark();
    this.lastEdgeGeoms = this.renderer.render(
      this.ctx,
      {
        doc: this.doc,
        camera: this.camera,
        theme: this.getFxTheme(),
        isDark: effectiveDark,
        canvasBgColor: this.canvasBgColor,
        backgroundGrid: this.backgroundGrid,
        readOnly: this.readOnly,
        nowSec,
        selectedNodeIds: this.selectedNodeIds,
        selectedEdgeId: this.selectedEdgeId,
        hoveredNodeId: this.hoveredNodeId,
        hoveredEdgeId: this.hoveredEdgeId,
        hoveredPort: this.hoveredPort,
        hoveredBendEdgeId: this.hoveredBendEdgeId,
        editingNodeId: this.editingNodeId,
        editingEdgeId: this.editingEdgeId,
        snapGuides: this.snapGuides,
        connectPreview:
          drag?.kind === 'connect' &&
          (!drag.isRightButton || Math.hypot(drag.cursorX - this.clientToWorld(drag.startClientX, drag.startClientY).x, drag.cursorY - this.clientToWorld(drag.startClientX, drag.startClientY).y) > 4)
            ? {
                fromNodeId: drag.fromNodeId,
                fromPort: drag.fromPort,
                cursorX: drag.cursorX,
                cursorY: drag.cursorY,
                hoverTarget: drag.hoverTarget,
              }
            : null,
        blade:
          drag?.kind === 'right-blade'
            ? {
                startWorld: drag.startWorld,
                curWorld: drag.curWorld,
                hitEdgeIds: drag.hitEdgeIds,
                hitLabelEdgeIds: drag.hitLabelEdgeIds,
                hitNodeIds: drag.hitNodeIds,
                bladeColor: this.bladeColor,
                bladeHitColor: this.bladeHitColor,
                bladeGlowSize: this.bladeGlowSize,
                bladeCoreColor: this.bladeCoreColor,
              }
            : null,
        marquee:
          drag?.kind === 'marquee'
            ? {
                startWorldX: drag.startWorldX,
                startWorldY: drag.startWorldY,
                curWorldX: drag.curWorldX,
                curWorldY: drag.curWorldY,
              }
            : null,
        ghostShape: this.ghostShape,
        effects: this.effects,
      },
      this.dpr,
    );
  }

  // ── Coordinate & Hit-Test Helpers ──

  private clientToScreen(clientX: number, clientY: number): Vec2 {
    const rect = this.canvasEl.getBoundingClientRect();
    return new Vec2(clientX - rect.left, clientY - rect.top);
  }

  private clientToWorld(clientX: number, clientY: number): Point {
    const w = this.camera.screenToWorld(this.clientToScreen(clientX, clientY));
    return { x: w.x, y: w.y };
  }

  private hitTestResizeHandle(wx: number, wy: number): { nodeId: string; corner: 'nw' | 'ne' | 'sw' | 'se' } | null {
    if (this.readOnly || this.selectedNodeIds.size !== 1) return null;
    const [onlyId] = [...this.selectedNodeIds];
    const node = this.doc.nodes.find((n) => n.id === onlyId);
    if (!node) return null;
    const hitR = 9 / this.camera.currentScale;
    for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
      const hp = getResizeHandleWorldPos(node, corner);
      if (Math.hypot(wx - hp.x, wy - hp.y) <= hitR) {
        return { nodeId: node.id, corner };
      }
    }
    return null;
  }

  private hitTestQuickHandle(wx: number, wy: number): { nodeId: string; port: FlowPort } | null {
    if (this.readOnly) return null;
    const visibleIds = new Set<string>();
    if (this.hoveredNodeId) visibleIds.add(this.hoveredNodeId);
    if (this.selectedNodeIds.size === 1) {
      for (const id of this.selectedNodeIds) visibleIds.add(id);
    }
    if (this.hoveredPort) visibleIds.add(this.hoveredPort.nodeId);

    const hitR = 12 / Math.max(0.6, this.camera.currentScale);
    for (let i = this.doc.nodes.length - 1; i >= 0; i--) {
      const n = this.doc.nodes[i];
      if (isContainerShape(n.shape) || !visibleIds.has(n.id)) continue;
      for (const port of ALL_PORTS) {
        const pos = getQuickHandleWorldPos(n, port, this.camera.currentScale);
        if (Math.hypot(wx - pos.x, wy - pos.y) <= hitR) {
          return { nodeId: n.id, port };
        }
      }
    }
    return null;
  }

  private hitTestBendHandle(wx: number, wy: number): { edgeId: string; axis: 'x' | 'y' } | null {
    if (this.readOnly) return null;
    const checkIds = new Set<string>();
    if (this.selectedEdgeId) checkIds.add(this.selectedEdgeId);
    if (this.hoveredEdgeId) checkIds.add(this.hoveredEdgeId);
    const hitR = 12 / Math.max(0.6, this.camera.currentScale);
    for (const eid of checkIds) {
      const edge = this.doc.edges.find((e) => e.id === eid);
      if (!edge || edge.label) continue;
      const geom = this.lastEdgeGeoms.get(eid);
      if (!geom?.bendHandle) continue;
      if (Math.hypot(wx - geom.bendHandle.x, wy - geom.bendHandle.y) <= hitR) {
        return { edgeId: eid, axis: geom.bendHandle.axis };
      }
    }
    return null;
  }

  private hitTestNodeAt(wx: number, wy: number): FlowNode | null {
    // 优先检测普通节点（逆序命中顶层），再检测分组/泳道边框与标题栏
    for (let i = this.doc.nodes.length - 1; i >= 0; i--) {
      const n = this.doc.nodes[i];
      if (!isContainerShape(n.shape) && hitTestNode(n, wx, wy)) return n;
    }
    for (let i = this.doc.nodes.length - 1; i >= 0; i--) {
      const n = this.doc.nodes[i];
      if (isContainerShape(n.shape) && hitTestNode(n, wx, wy)) return n;
    }
    return null;
  }

  private hitTestEdgeAt(wx: number, wy: number): FlowEdge | null {
    const threshold = 11 / Math.max(0.5, this.camera.currentScale);
    let best: { edge: FlowEdge; dist: number } | null = null;
    for (let i = this.doc.edges.length - 1; i >= 0; i--) {
      const e = this.doc.edges[i];
      const geom = this.lastEdgeGeoms.get(e.id);
      if (!geom) continue;
      // 如果点击在标签胶囊上，直接命中
      if (e.label && Math.abs(wx - geom.labelPos.x) <= Math.max(28, e.label.length * 7 + 12) && Math.abs(wy - geom.labelPos.y) <= 14) {
        return e;
      }
      const d = distanceToPolyline(wx, wy, geom.points);
      if (d <= threshold && (!best || d < best.dist)) {
        best = { edge: e, dist: d };
      }
    }
    return best ? best.edge : null;
  }

  private findNearestTargetPort(
    wx: number,
    wy: number,
    excludeNodeId: string,
  ): { nodeId: string; port: FlowPort } | null {
    let best: { nodeId: string; port: FlowPort; dist: number } | null = null;
    for (const n of this.doc.nodes) {
      if (n.id === excludeNodeId || isContainerShape(n.shape)) continue;
      const inside = wx >= n.x - 22 && wx <= n.x + n.w + 22 && wy >= n.y - 22 && wy <= n.y + n.h + 22;
      for (const port of ALL_PORTS) {
        const pt = getPortPoint(n, port);
        const d = Math.hypot(wx - pt.x, wy - pt.y);
        if ((d <= 28 || inside) && (!best || d < best.dist)) {
          best = { nodeId: n.id, port, dist: d };
        }
      }
    }
    return best ? { nodeId: best.nodeId, port: best.port } : null;
  }

  // ── VFX & State Helpers ──

  private getFxTheme(): ThemePalette {
    return {
      isDark: this.isDark,
      bg: this.isDark ? '#1e1e1e' : '#ffffff',
      gridDot: this.isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)',
      gridLine: this.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)',
      rootFill: '#18181b',
      rootText: '#ffffff',
      rootBorder: '#18181b',
      branchFill: this.isDark ? '#232329' : '#ffffff',
      branchBorder: this.isDark ? '#3f3f46' : '#d4d4d8',
      leafFill: this.isDark ? '#232329' : '#ffffff',
      leafBorder: this.isDark ? '#3f3f46' : '#d4d4d8',
      textNormal: this.isDark ? '#f4f4f5' : '#18181b',
      textMuted: this.isDark ? '#a1a1aa' : '#71717a',
      edgeDefault: this.isDark ? '#71717a' : '#94a3b8',
      accent: '#2563eb',
      flash: this.isDark ? '#ffffff' : '#60a5fa',
      danger: '#ef4444',
      success: '#10b981',
      shadow: this.isDark ? 'rgba(0,0,0,0.4)' : 'rgba(0,0,0,0.08)',
    };
  }

  private spawnCreateFx(node: FlowNode): void {
    const pal = getFlowPalette(node.color, this.isDark);
    const accent = node.color === 'default' ? '#3b82f6' : pal.stroke;
    const radius = node.shape === 'pill' ? node.h / 2 : 10;
    this.effects.spawnCreateFlash(new Rect(node.x, node.y, node.w, node.h), RgbaColor.parse(accent), radius);
    this.requestFrame();
  }

  private spawnConnectFx(fromPt: Point, toPt: Point, colorHex = '#3b82f6'): void {
    const c = RgbaColor.parse(colorHex);
    const flash = RgbaColor.parse(this.isDark ? '#ffffff' : '#93c5fd');
    this.effects.spawnConnectBurst(new Vec2(fromPt.x, fromPt.y), new Vec2(toPt.x, toPt.y), c, flash);
    this.requestFrame();
  }

  private resolveEffectiveDark(): boolean {
    if (!this.canvasBgColor) return this.isDark;
    const c = RgbaColor.parse(this.canvasBgColor, new RgbaColor(255, 255, 255, 1));
    const lum = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
    return lum < 140;
  }

  private pushHistory(): void {
    this.history.push(cloneFlowDocument(this.doc));
    if (this.history.length > 60) this.history.shift();
    this.redoStack = [];
  }

  private emitChange(): void {
    this.callbacks.onChange?.(cloneFlowDocument(this.doc));
  }

  private notifySelection(): void {
    this.callbacks.onSelectionChange?.({
      nodeIds: [...this.selectedNodeIds],
      edgeId: this.selectedEdgeId,
    });
  }

  private selectOnlyNode(id: string): void {
    this.selectedNodeIds = new Set([id]);
    this.selectedEdgeId = null;
    this.notifySelection();
  }

  /** FigJam 风格：沿指定方向立即延展并连接一个新步骤节点 */
  private spawnConnectedInDirection(sourceNode: FlowNode, port: FlowPort): void {
    if (this.readOnly) return;
    this.pushHistory();
    const def = FLOW_SHAPE_DEFAULTS.rect;
    const gap = 72;
    const n = getPortNormal(port);
    const sx = sourceNode.x + sourceNode.w / 2;
    const sy = sourceNode.y + sourceNode.h / 2;
    const cx = sx + n.x * (sourceNode.w / 2 + gap + def.w / 2);
    const cy = sy + n.y * (sourceNode.h / 2 + gap + def.h / 2);

    const newNode = createFlowNode('rect', cx, cy, '下一步', 'default');
    const newEdge: FlowEdge = {
      id: genFlowId('e'),
      from: sourceNode.id,
      fromPort: port,
      to: newNode.id,
      toPort: oppositePort(port),
    };
    this.doc.nodes.push(newNode);
    this.doc.edges.push(newEdge);
    this.selectOnlyNode(newNode.id);
    this.camera.ensureWorldRectVisible(new Rect(newNode.x, newNode.y, newNode.w, newNode.h));
    this.spawnCreateFx(newNode);
    this.spawnConnectFx(getPortPoint(sourceNode, port), getPortPoint(newNode, oppositePort(port)));
    this.sound.play('connect');
    this.emitChange();
    this.requestFrame();
    this.startEditNode(newNode.id);
  }

  // ── 浮动内联编辑器（仅编辑文字时挂载单个输入框，0 常驻 DOM 开销） ──

  private closeInlineEditor(): void {
    this.editingNodeId = null;
    this.editingEdgeId = null;
    this.commitInlineEditorFn = null;
    this.editorOverlayEl.empty();
  }

  private commitInlineEditor(): void {
    const fn = this.commitInlineEditorFn;
    if (fn) fn();
    else this.closeInlineEditor();
  }

  private repositionInlineEditor(): void {
    const wrap = this.editorOverlayEl.firstElementChild as HTMLElement | null;
    if (!wrap) return;
    if (this.editingNodeId) {
      const node = this.doc.nodes.find((n) => n.id === this.editingNodeId);
      if (!node) return;
      const sr = this.camera.worldRectToScreen(new Rect(node.x, node.y, node.w, node.h));
      const scale = this.camera.currentScale;
      const fontSize = Math.max(10, Math.min(20, (node.shape === 'diamond' ? 12.5 : 13.5) * scale));
      if (node.shape === 'group') {
        wrap.style.left = `${sr.x + 10}px`;
        wrap.style.top = `${sr.y + 8}px`;
        wrap.style.width = `${Math.max(120, Math.min(sr.w - 20, 220))}px`;
        wrap.style.height = `${Math.max(24, 24 * scale)}px`;
      } else if (node.shape === 'swimlane') {
        wrap.style.left = `${sr.x + 8}px`;
        wrap.style.top = `${sr.y + 4}px`;
        wrap.style.width = `${Math.max(80, sr.w - 16)}px`;
        wrap.style.height = `${Math.max(26, 32 * scale)}px`;
      } else {
        const padX =
          node.shape === 'diamond'
            ? sr.w * 0.22
            : node.shape === 'parallelogram' || node.shape === 'hexagon' || node.shape === 'manual' || node.shape === 'trapezoid'
              ? sr.w * 0.16
              : Math.max(8, 12 * scale);
        const topOffset =
          node.shape === 'cylinder'
            ? Math.min(12, node.h * 0.18) * scale
            : node.shape === 'actor'
              ? Math.min(48, node.h * 0.54) * scale
              : node.shape === 'triangle'
                ? node.h * 0.28 * scale
                : 0;
        wrap.style.left = `${sr.x + padX}px`;
        wrap.style.top = `${sr.y + topOffset}px`;
        wrap.style.width = `${Math.max(36, sr.w - padX * 2)}px`;
        wrap.style.height = `${Math.max(24, sr.h - topOffset)}px`;
      }
      const ta = wrap.querySelector('textarea');
      if (ta) {
        ta.style.fontSize = `${fontSize}px`;
        ta.style.height = 'auto';
        ta.style.height = `${Math.max(Math.ceil(fontSize * 1.42), ta.scrollHeight)}px`;
      }
    } else if (this.editingEdgeId) {
      let geom = this.lastEdgeGeoms.get(this.editingEdgeId);
      if (!geom) {
        const edge = this.doc.edges.find((e) => e.id === this.editingEdgeId);
        const fn = edge ? this.doc.nodes.find((n) => n.id === edge.from) : undefined;
        const tn = edge ? this.doc.nodes.find((n) => n.id === edge.to) : undefined;
        if (edge && fn && tn) {
          geom = buildEdgeGeometry(fn, tn, edge, this.doc.defaultRouting);
        }
      }
      if (!geom) return;
      const sp = this.camera.worldToScreen(new Vec2(geom.labelPos.x, geom.labelPos.y));
      wrap.style.left = `${sp.x}px`;
      wrap.style.top = `${sp.y}px`;
    }
  }

  private startEditNode(nodeId: string): void {
    if (this.readOnly) return;
    const node = this.doc.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    this.closeInlineEditor();
    this.editingNodeId = nodeId;
    const openedAt = performance.now();
    const pal = getFlowPalette(node.color, this.isDark);

    const wrap = this.editorOverlayEl.createDiv({
      cls: `wf-floating-editor-wrap${node.shape === 'group' ? ' is-group' : ''}`,
    });
    const ta = wrap.createEl('textarea', {
      cls: `wf-floating-editor${node.shape === 'group' ? ' is-group' : ''}`,
      attr: { rows: '1' },
    });
    ta.value = node.text;
    ta.style.color = pal.text;
    const origText = node.text;
    const autoFitHeight = () => {
      ta.style.height = 'auto';
      ta.style.height = `${Math.max(18, ta.scrollHeight)}px`;
    };
    this.repositionInlineEditor();
    this.requestFrame();

    const commit = () => {
      if (this.editingNodeId !== nodeId) return;
      const nextText = ta.value.trim();
      this.closeInlineEditor();
      if (nextText !== origText) {
        this.pushHistory();
        node.text = nextText;
        this.emitChange();
      }
      this.stageEl.focus({ preventScroll: true });
      this.requestFrame();
    };
    this.commitInlineEditorFn = commit;

    ta.addEventListener('input', autoFitHeight);
    ta.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    ta.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') {
        ev.preventDefault();
        this.closeInlineEditor();
        this.stageEl.focus({ preventScroll: true });
        this.requestFrame();
      } else if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        commit();
      }
    });
    ta.addEventListener('blur', () => {
      if (this.editingNodeId !== nodeId) return;
      // 防止刚从右键菜单/双击切入时焦点回弹瞬间关闭编辑器
      if (performance.now() - openedAt < 160) {
        window.requestAnimationFrame(() => {
          if (this.editingNodeId === nodeId) ta.focus({ preventScroll: true });
        });
        return;
      }
      commit();
    });
    window.setTimeout(() => {
      if (this.editingNodeId !== nodeId) return;
      ta.focus({ preventScroll: true });
      this.stageEl.scrollLeft = 0;
      this.stageEl.scrollTop = 0;
      autoFitHeight();
      ta.select();
    }, 15);
  }

  private startEditEdge(edgeId: string): void {
    if (this.readOnly) return;
    const edge = this.doc.edges.find((e) => e.id === edgeId);
    if (!edge) return;
    this.closeInlineEditor();
    this.editingEdgeId = edgeId;
    const openedAt = performance.now();

    const inp = this.editorOverlayEl.createEl('input', {
      type: 'text',
      cls: 'wf-floating-edge-input',
      attr: { placeholder: '分支条件…' },
    });
    inp.value = edge.label || '';
    const orig = edge.label || '';
    this.repositionInlineEditor();
    this.requestFrame();

    const commit = () => {
      if (this.editingEdgeId !== edgeId) return;
      const nextVal = inp.value.trim();
      this.closeInlineEditor();
      if (nextVal !== orig) {
        this.pushHistory();
        edge.label = nextVal || undefined;
        this.emitChange();
      }
      this.stageEl.focus({ preventScroll: true });
      this.requestFrame();
    };
    this.commitInlineEditorFn = commit;

    inp.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    inp.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') {
        ev.preventDefault();
        this.closeInlineEditor();
        this.stageEl.focus({ preventScroll: true });
        this.requestFrame();
      } else if (ev.key === 'Enter' && !ev.isComposing) {
        ev.preventDefault();
        commit();
      }
    });
    inp.addEventListener('blur', () => {
      if (this.editingEdgeId !== edgeId) return;
      if (performance.now() - openedAt < 160) {
        window.requestAnimationFrame(() => {
          if (this.editingEdgeId === edgeId) inp.focus({ preventScroll: true });
        });
        return;
      }
      commit();
    });
    window.setTimeout(() => {
      if (this.editingEdgeId !== edgeId) return;
      inp.focus({ preventScroll: true });
      this.stageEl.scrollLeft = 0;
      this.stageEl.scrollTop = 0;
      inp.select();
    }, 15);
  }

  // ── Pointer & Keyboard Handlers ──

  private updateCursor(): void {
    if (this.readOnly) {
      this.canvasEl.style.cursor = this.activeDrag?.kind === 'pan' ? 'grabbing' : 'grab';
      return;
    }
    if (this.activeDrag?.kind === 'pan' || this.spacePressed) {
      this.canvasEl.style.cursor = this.activeDrag?.kind === 'pan' ? 'grabbing' : 'grab';
      return;
    }
    if (this.activeTool !== 'select' || this.activeDrag?.kind === 'connect') {
      this.canvasEl.style.cursor = 'crosshair';
      return;
    }
    if (this.activeDrag?.kind === 'bend') {
      this.canvasEl.style.cursor = this.activeDrag.axis === 'x' ? 'ew-resize' : 'ns-resize';
      return;
    }
    if (this.hoveredPort) {
      this.canvasEl.style.cursor = 'pointer';
      return;
    }
    if (this.hoveredBendEdgeId) {
      const geom = this.lastEdgeGeoms.get(this.hoveredBendEdgeId);
      this.canvasEl.style.cursor = geom?.bendHandle?.axis === 'x' ? 'ew-resize' : 'ns-resize';
      return;
    }
    if (this.hoveredNodeId) {
      this.canvasEl.style.cursor = 'grab';
      return;
    }
    if (this.hoveredEdgeId) {
      this.canvasEl.style.cursor = 'pointer';
      return;
    }
    this.canvasEl.style.cursor = 'default';
  }

  private raiseNodeZOrder(nodeId: string): void {
    const idx = this.doc.nodes.findIndex((n) => n.id === nodeId);
    if (idx < 0 || idx === this.doc.nodes.length - 1) return;
    const [node] = this.doc.nodes.splice(idx, 1);
    this.doc.nodes.push(node);
  }

  private handleWheel(e: WheelEvent): void {
    e.preventDefault();
    const pt = this.clientToScreen(e.clientX, e.clientY);

    // 与 MindMap 完全一致：Shift + 滚轮平移，直接滚轮阻尼缩放（1.14 步进倍率）
    if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
      this.camera.panByScreenDelta(-e.deltaY, -e.deltaX);
      this.requestFrame();
      return;
    }

    const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
    this.camera.zoomAtScreenPoint(pt, factor);
    this.requestFrame();
  }

  private handlePointerDown(e: PointerEvent): void {
    let closedEditor = false;
    if (this.editingNodeId || this.editingEdgeId) {
      closedEditor = true;
      this.commitInlineEditor();
      this.requestFrame();
    }
    this.pointerWasInside = true;

    if (e.button === 0) {
      this.prevLeftClick = this.lastLeftClick;
      this.lastLeftClick = { x: e.clientX, y: e.clientY, time: performance.now(), moved: false, closedEditor };
    }

    // 中键 / 空格+左键 / 只读模式 → 拖动画布平移
    if (e.button === 1 || this.spacePressed || (this.readOnly && e.button === 0)) {
      e.preventDefault();
      this.activeDrag = { kind: 'pan', lastClientX: e.clientX, lastClientY: e.clientY };
      this.updateCursor();
      return;
    }

    if (this.readOnly) return;
    this.stageEl.focus({ preventScroll: true });
    const world = this.clientToWorld(e.clientX, e.clientY);

    // 右键（完全对齐 MindMap）：节点上拖动拉线，空白处拖动红刃划刀切割，短按弹右键菜单
    if (e.button === 2) {
      e.preventDefault();
      const hitNode = this.hitTestNodeAt(world.x, world.y);
      if (hitNode) {
        if (!isContainerShape(hitNode.shape)) {
          this.activeDrag = {
            kind: 'connect',
            fromNodeId: hitNode.id,
            fromPort: 'bottom',
            autoPort: true,
            fromQuickHandle: false,
            startClientX: e.clientX,
            startClientY: e.clientY,
            cursorX: world.x,
            cursorY: world.y,
            hoverTarget: null,
            isRightButton: true,
          };
          this.requestFrame();
          return;
        }
        this.selectOnlyNode(hitNode.id);
        this.activeDrag = { kind: 'right-menu', target: { kind: 'node', nodeId: hitNode.id } };
        this.requestFrame();
        return;
      }

      const hitEdge = this.hitTestEdgeAt(world.x, world.y);
      if (hitEdge) {
        this.selectedNodeIds.clear();
        this.selectedEdgeId = hitEdge.id;
        this.notifySelection();
        this.activeDrag = { kind: 'right-menu', target: { kind: 'edge', edgeId: hitEdge.id } };
        this.requestFrame();
        return;
      }

      if (this.enableRightClickCut) {
        this.activeDrag = {
          kind: 'right-blade',
          startClientX: e.clientX,
          startClientY: e.clientY,
          startWorld: world,
          curWorld: world,
          lastEdgeHitAt: 0,
          hitEdgeIds: new Set(),
          hitLabelEdgeIds: new Set(),
          hitNodeIds: new Set(),
          hitEdgeMeta: new Map(),
          hitLabelMeta: new Map(),
          hitNodeMeta: new Map(),
        };
        this.requestFrame();
      } else {
        this.activeDrag = { kind: 'right-menu', target: { kind: 'canvas', worldX: world.x, worldY: world.y } };
      }
      return;
    }

    if (e.button !== 0) return;

    // 1. 图形放置模式：左键点击直接落点新建
    if (this.activeTool !== 'select') {
      const shape = this.activeTool;
      this.setTool('select');
      this.addShapeAtWorld(shape, world.x, world.y);
      return;
    }

    // 2. 四角缩放把手
    const resizeHit = this.hitTestResizeHandle(world.x, world.y);
    if (resizeHit) {
      const node = this.doc.nodes.find((n) => n.id === resizeHit.nodeId);
      if (node) {
        this.activeDrag = {
          kind: 'resize',
          nodeId: node.id,
          corner: resizeHit.corner,
          startClientX: e.clientX,
          startClientY: e.clientY,
          orig: { x: node.x, y: node.y, w: node.w, h: node.h },
          changed: false,
        };
        return;
      }
    }

    // 3. FigJam 四向 `+` 快捷连接/延展点（单击快速生成下游，拖动则拉出自由连线）
    const portHit = this.hitTestQuickHandle(world.x, world.y);
    if (portHit) {
      this.activeDrag = {
        kind: 'connect',
        fromNodeId: portHit.nodeId,
        fromPort: portHit.port,
        autoPort: false,
        fromQuickHandle: true,
        startClientX: e.clientX,
        startClientY: e.clientY,
        cursorX: world.x,
        cursorY: world.y,
        hoverTarget: null,
        isRightButton: false,
      };
      this.updateCursor();
      this.requestFrame();
      return;
    }

    // 4. ProcessOn 折线中段拖拽柄
    const bendHit = this.hitTestBendHandle(world.x, world.y);
    if (bendHit) {
      const edge = this.doc.edges.find((ed) => ed.id === bendHit.edgeId);
      if (edge) {
        this.selectedNodeIds.clear();
        this.selectedEdgeId = edge.id;
        this.notifySelection();
        this.activeDrag = {
          kind: 'bend',
          edgeId: edge.id,
          axis: bendHit.axis,
          startWorldPos: bendHit.axis === 'x' ? world.x : world.y,
          origBendOffset: edge.bendOffset || 0,
          changed: false,
        };
        this.updateCursor();
        this.requestFrame();
        return;
      }
    }

    // 5. 命中节点或分组（非容器节点自动置顶 Z-order，与 MindMap 一致）
    const hitNode = this.hitTestNodeAt(world.x, world.y);
    if (hitNode) {
      const nid = hitNode.id;
      if (!isContainerShape(hitNode.shape)) {
        this.raiseNodeZOrder(nid);
      }
      if (e.shiftKey) {
        if (this.selectedNodeIds.has(nid)) this.selectedNodeIds.delete(nid);
        else this.selectedNodeIds.add(nid);
      } else if (!this.selectedNodeIds.has(nid)) {
        this.selectedNodeIds = new Set([nid]);
      }
      this.selectedEdgeId = null;
      this.notifySelection();

      const moveSet = new Set<string>(this.selectedNodeIds);
      for (const sid of this.selectedNodeIds) {
        const grp = this.doc.nodes.find((n) => n.id === sid);
        if (grp && isContainerShape(grp.shape)) {
          for (const child of this.doc.nodes) {
            if (child.id === grp.id || isContainerShape(child.shape)) continue;
            const cx = child.x + child.w / 2;
            const cy = child.y + child.h / 2;
            if (cx >= grp.x && cx <= grp.x + grp.w && cy >= grp.y && cy <= grp.y + grp.h) {
              moveSet.add(child.id);
            }
          }
        }
      }

      const origPos = new Map<string, { x: number; y: number }>();
      for (const id of moveSet) {
        const n = this.doc.nodes.find((x) => x.id === id);
        if (n) origPos.set(id, { x: n.x, y: n.y });
      }
      this.activeDrag = {
        kind: 'move',
        nodeIds: [...moveSet],
        startClientX: e.clientX,
        startClientY: e.clientY,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        lastShadowAt: 0,
        lastEdgeHitAt: 0,
        origPos,
        changed: false,
      };
      this.requestFrame();
      return;
    }

    // 6. 命中连线
    const hitEdge = this.hitTestEdgeAt(world.x, world.y);
    if (hitEdge) {
      this.selectedNodeIds.clear();
      this.selectedEdgeId = hitEdge.id;
      this.notifySelection();
      this.requestFrame();
      return;
    }

    // 7. 空白区域：Shift+左键框选，直接左键拖拽平移画布（与 MindMap 统一）
    if (e.shiftKey) {
      this.activeDrag = {
        kind: 'marquee',
        startWorldX: world.x,
        startWorldY: world.y,
        curWorldX: world.x,
        curWorldY: world.y,
      };
      this.requestFrame();
      return;
    }

    this.selectedNodeIds.clear();
    this.selectedEdgeId = null;
    this.notifySelection();
    this.activeDrag = { kind: 'pan', lastClientX: e.clientX, lastClientY: e.clientY };
    this.updateCursor();
    this.requestFrame();
  }

  private handleDblClick(e: MouseEvent): void {
    if (this.readOnly) return;
    // 严格对齐 MindMap：两次左键点击距离必须 ≤ 12px、间隔 ≤ 450ms、未拖拽且非刚退出编辑态，
    // 杜绝「点一下隔一段距离再点」误判双击新建节点
    if (
      !this.prevLeftClick ||
      !this.lastLeftClick ||
      this.prevLeftClick.moved ||
      this.lastLeftClick.moved ||
      this.prevLeftClick.closedEditor ||
      this.lastLeftClick.closedEditor ||
      this.lastLeftClick.time - this.prevLeftClick.time > 450 ||
      Math.hypot(this.lastLeftClick.x - this.prevLeftClick.x, this.lastLeftClick.y - this.prevLeftClick.y) > 12
    ) {
      return;
    }
    const world = this.clientToWorld(e.clientX, e.clientY);

    // 双击折线中段把手 → 一键恢复自动路由
    const bendHit = this.hitTestBendHandle(world.x, world.y);
    if (bendHit) {
      const edge = this.doc.edges.find((ed) => ed.id === bendHit.edgeId);
      if (edge && edge.bendOffset) {
        this.pushHistory();
        delete edge.bendOffset;
        this.emitChange();
        this.requestFrame();
        return;
      }
    }

    // 双击节点 → 原地编辑文字
    const hitNode = this.hitTestNodeAt(world.x, world.y);
    if (hitNode) {
      this.selectOnlyNode(hitNode.id);
      this.startEditNode(hitNode.id);
      return;
    }

    // 双击连线 → 编辑分支条件文字
    const hitEdge = this.hitTestEdgeAt(world.x, world.y);
    if (hitEdge) {
      this.selectedNodeIds.clear();
      this.selectedEdgeId = hitEdge.id;
      this.notifySelection();
      this.startEditEdge(hitEdge.id);
      return;
    }

    // 双击空白处 → Project-Graph 风格直接原地新建步骤节点并立即打字
    this.addShapeAtWorld('rect', world.x, world.y);
  }

  private handlePointerMove(e: PointerEvent): void {
    const drag = this.activeDrag;

    if (!drag) {
      if (this.readOnly) return;
      const rect = this.canvasEl.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
        return;
      }
      const world = this.clientToWorld(e.clientX, e.clientY);
      const prevNode = this.hoveredNodeId;
      const prevEdge = this.hoveredEdgeId;
      const prevPort = this.hoveredPort;
      const prevBend = this.hoveredBendEdgeId;

      const resizeHit = this.hitTestResizeHandle(world.x, world.y);
      if (resizeHit) {
        this.canvasEl.style.cursor =
          resizeHit.corner === 'nw' || resizeHit.corner === 'se' ? 'nwse-resize' : 'nesw-resize';
        return;
      }

      this.hoveredPort = this.hitTestQuickHandle(world.x, world.y);
      this.hoveredBendEdgeId = this.hoveredPort ? null : this.hitTestBendHandle(world.x, world.y)?.edgeId || null;

      if (this.hoveredPort) {
        this.hoveredNodeId = this.hoveredPort.nodeId;
        this.hoveredEdgeId = null;
      } else {
        const hn = this.hitTestNodeAt(world.x, world.y);
        this.hoveredNodeId = hn?.id || null;
        this.hoveredEdgeId = hn ? null : this.hitTestEdgeAt(world.x, world.y)?.id || null;
      }

      this.updateCursor();
      if (
        prevNode !== this.hoveredNodeId ||
        prevEdge !== this.hoveredEdgeId ||
        prevBend !== this.hoveredBendEdgeId ||
        prevPort?.nodeId !== this.hoveredPort?.nodeId ||
        prevPort?.port !== this.hoveredPort?.port
      ) {
        this.requestFrame();
      }
      return;
    }

    if (this.lastLeftClick && Math.hypot(e.clientX - this.lastLeftClick.x, e.clientY - this.lastLeftClick.y) > 5) {
      this.lastLeftClick.moved = true;
    }

    // 与 MindMap 完全一致的越界强停受击特效（mouseMoveOutWindowForcedShutdown）：
    // 手势进行中指针跨出画布边缘瞬间，视口四边红光内发光闪烁 + 低沉受击音；若在划刀则立即贴边结算斩断
    const screenPt = this.clientToScreen(e.clientX, e.clientY);
    const { width: vw, height: vh } = this.camera.getViewport();
    const inside = screenPt.x >= 2 && screenPt.y >= 2 && screenPt.x <= vw - 2 && screenPt.y <= vh - 2;
    if (this.pointerWasInside && !inside && (drag.kind === 'right-blade' || drag.kind === 'move')) {
      this.effects.add(
        new ViewOutlineFlashEffect(RgbaColor.parse(this.bladeHitColor || '#ef4444'), 18, 0.42, this.edgeGlowSize),
      );
      this.sound.play('edgeHit');
      this.pointerWasInside = false;

      if (drag.kind === 'right-blade') {
        const clamped = this.camera.screenToWorld(
          new Vec2(Math.max(0, Math.min(vw, screenPt.x)), Math.max(0, Math.min(vh, screenPt.y))),
        );
        drag.curWorld = { x: clamped.x, y: clamped.y };
        this.recomputeBladeHits(drag, e.clientX, e.clientY);
        this.finishRightBlade(drag, e.clientX, e.clientY);
        return;
      }
      this.requestFrame();
    } else {
      this.pointerWasInside = inside;
    }

    if (drag.kind === 'pan') {
      const dx = e.clientX - drag.lastClientX;
      const dy = e.clientY - drag.lastClientY;
      drag.lastClientX = e.clientX;
      drag.lastClientY = e.clientY;
      this.camera.panByScreenDelta(dx, dy);
      this.requestFrame();
      return;
    }

    if (drag.kind === 'move') {
      let dx = (e.clientX - drag.startClientX) / this.camera.currentScale;
      let dy = (e.clientY - drag.startClientY) / this.camera.currentScale;
      if (!drag.changed && Math.hypot(dx, dy) < 2) return;
      if (!drag.changed) {
        this.pushHistory();
        drag.changed = true;
      }

      const movingSet = new Set(drag.nodeIds);
      const stationary = this.doc.nodes.filter((n) => !movingSet.has(n.id) && !isContainerShape(n.shape));
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const id of drag.nodeIds) {
        const orig = drag.origPos.get(id);
        const n = this.doc.nodes.find((x) => x.id === id);
        if (!orig || !n) continue;
        minX = Math.min(minX, orig.x + dx);
        minY = Math.min(minY, orig.y + dy);
        maxX = Math.max(maxX, orig.x + dx + n.w);
        maxY = Math.max(maxY, orig.y + dy + n.h);
      }

      if (!e.altKey && stationary.length > 0 && Number.isFinite(minX)) {
        const snap = computeSnapGuides(
          { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
          stationary,
          7 / this.camera.currentScale,
        );
        dx += snap.dx;
        dy += snap.dy;
        this.snapGuides = snap.guides;
      } else {
        this.snapGuides = [];
      }

      for (const id of drag.nodeIds) {
        const orig = drag.origPos.get(id);
        const n = this.doc.nodes.find((x) => x.id === id);
        if (!orig || !n) continue;
        n.x = Math.round(orig.x + dx);
        n.y = Math.round(orig.y + dy);
      }

      // 拖拽尾迹粒子 + 视口边缘碰撞红光反馈
      const vx = (e.clientX - drag.lastClientX) / this.camera.currentScale;
      const vy = (e.clientY - drag.lastClientY) / this.camera.currentScale;
      drag.lastClientX = e.clientX;
      drag.lastClientY = e.clientY;
      const now = performance.now();
      if (Math.hypot(vx, vy) > 3.5 && now - drag.lastShadowAt > 44) {
        drag.lastShadowAt = now;
        const primary = this.doc.nodes.find((x) => x.id === drag.nodeIds[0]);
        if (primary) {
          const pal = getFlowPalette(primary.color, this.isDark);
          const trailColor = RgbaColor.parse(primary.color === 'default' ? '#3b82f6' : pal.stroke);
          this.effects.add(
            new NodeMoveShadowEffect(new Rect(primary.x, primary.y, primary.w, primary.h), new Vec2(vx, vy), trailColor, 20),
          );
        }
      }
      this.requestFrame();
      return;
    }

    if (drag.kind === 'resize') {
      const dx = (e.clientX - drag.startClientX) / this.camera.currentScale;
      const dy = (e.clientY - drag.startClientY) / this.camera.currentScale;
      if (!drag.changed && Math.hypot(dx, dy) < 2) return;
      if (!drag.changed) {
        this.pushHistory();
        drag.changed = true;
      }
      const node = this.doc.nodes.find((n) => n.id === drag.nodeId);
      if (!node) return;
      const minW = isContainerShape(node.shape) ? 180 : node.shape === 'circle' || node.shape === 'doublecircle' ? 48 : 84;
      const minH = isContainerShape(node.shape) ? 120 : 34;
      let { x, y, w, h } = drag.orig;

      if (drag.corner === 'se' || drag.corner === 'ne') {
        w = Math.max(minW, Math.round(drag.orig.w + dx));
      } else {
        const nextW = Math.max(minW, Math.round(drag.orig.w - dx));
        x = Math.round(drag.orig.x + (drag.orig.w - nextW));
        w = nextW;
      }
      if (drag.corner === 'se' || drag.corner === 'sw') {
        h = Math.max(minH, Math.round(drag.orig.h + dy));
      } else {
        const nextH = Math.max(minH, Math.round(drag.orig.h - dy));
        y = Math.round(drag.orig.y + (drag.orig.h - nextH));
        h = nextH;
      }
      node.x = x;
      node.y = y;
      node.w = w;
      node.h = h;
      this.requestFrame();
      return;
    }

    if (drag.kind === 'bend') {
      const world = this.clientToWorld(e.clientX, e.clientY);
      const delta = (drag.axis === 'x' ? world.x : world.y) - drag.startWorldPos;
      if (!drag.changed && Math.abs(delta) < 2) return;
      if (!drag.changed) {
        this.pushHistory();
        drag.changed = true;
      }
      const edge = this.doc.edges.find((ed) => ed.id === drag.edgeId);
      if (edge) {
        const nextOffset = Math.round(drag.origBendOffset + delta);
        edge.bendOffset = Math.abs(nextOffset) < 4 ? undefined : nextOffset;
      }
      this.requestFrame();
      return;
    }

    if (drag.kind === 'connect') {
      const world = this.clientToWorld(e.clientX, e.clientY);
      drag.cursorX = world.x;
      drag.cursorY = world.y;
      drag.hoverTarget = this.findNearestTargetPort(world.x, world.y, drag.fromNodeId);
      if (drag.autoPort) {
        const fromNode = this.doc.nodes.find((n) => n.id === drag.fromNodeId);
        if (fromNode) {
          if (drag.hoverTarget) {
            const toNode = this.doc.nodes.find((n) => n.id === drag.hoverTarget!.nodeId);
            if (toNode) drag.fromPort = pickBestPorts(fromNode, toNode).fromPort;
          } else {
            const dx = world.x - (fromNode.x + fromNode.w / 2);
            const dy = world.y - (fromNode.y + fromNode.h / 2);
            if (Math.abs(dx) > Math.abs(dy)) drag.fromPort = dx >= 0 ? 'right' : 'left';
            else drag.fromPort = dy >= 0 ? 'bottom' : 'top';
          }
        }
      }
      this.requestFrame();
      return;
    }

    if (drag.kind === 'right-blade') {
      const world = this.clientToWorld(e.clientX, e.clientY);
      drag.curWorld = world;
      this.recomputeBladeHits(drag, e.clientX, e.clientY);
      this.requestFrame();
      return;
    }

    if (drag.kind === 'marquee') {
      const world = this.clientToWorld(e.clientX, e.clientY);
      drag.curWorldX = world.x;
      drag.curWorldY = world.y;
      const rx = Math.min(drag.startWorldX, drag.curWorldX);
      const ry = Math.min(drag.startWorldY, drag.curWorldY);
      const rw = Math.abs(drag.curWorldX - drag.startWorldX);
      const rh = Math.abs(drag.curWorldY - drag.startWorldY);
      this.selectedNodeIds.clear();
      for (const n of this.doc.nodes) {
        if (n.x + n.w >= rx && n.x <= rx + rw && n.y + n.h >= ry && n.y <= ry + rh) {
          this.selectedNodeIds.add(n.id);
        }
      }
      this.requestFrame();
    }
  }

  private recomputeBladeHits(drag: RightBladeDrag, clientX: number, clientY: number): void {
    const a = new Vec2(drag.startWorld.x, drag.startWorld.y);
    const b = new Vec2(drag.curWorld.x, drag.curWorld.y);
    const slashAngle = Math.atan2(b.y - a.y, b.x - a.x);
    const hitColor = RgbaColor.parse(this.bladeHitColor || '#ef4444');

    const prevEdges = new Set(drag.hitEdgeIds);
    const prevLabels = new Set(drag.hitLabelEdgeIds);
    const prevNodes = new Set(drag.hitNodeIds);
    drag.hitEdgeIds.clear();
    drag.hitLabelEdgeIds.clear();
    drag.hitNodeIds.clear();
    drag.hitEdgeMeta.clear();
    drag.hitLabelMeta.clear();
    drag.hitNodeMeta.clear();

    if (Math.hypot(clientX - drag.startClientX, clientY - drag.startClientY) < 8) return;

    const effectiveDark = this.resolveEffectiveDark();
    const paletteMap = effectiveDark ? EDGE_STROKES_DARK : EDGE_STROKES_LIGHT;

    for (const edge of this.doc.edges) {
      const geom = this.lastEdgeGeoms.get(edge.id);
      if (!geom) continue;
      const poly = geom.points.map((p) => new Vec2(p.x, p.y));
      const edgeColor =
        !edge.color || edge.color === 'default'
          ? hitColor
          : RgbaColor.parse(paletteMap[edge.color] || this.bladeHitColor || '#ef4444');
      const lr = edge.label && geom.labelRect
        ? new Rect(geom.labelRect.x, geom.labelRect.y, geom.labelRect.w, geom.labelRect.h)
        : null;

      let exposedWireHit: Vec2 | null = null;
      let insideLabelWireHit: Vec2 | null = null;
      if (lr) {
        const safeBox = lr.expand(4);
        for (let i = 0; i < poly.length - 1; i++) {
          const pt = segmentIntersection(a, b, poly[i], poly[i + 1]);
          if (!pt) continue;
          if (safeBox.contains(pt)) insideLabelWireHit = pt;
          else {
            exposedWireHit = pt;
            break;
          }
        }
      } else {
        exposedWireHit = segmentPolylineHit(a, b, poly);
      }

      if (exposedWireHit) {
        drag.hitEdgeIds.add(edge.id);
        drag.hitEdgeMeta.set(edge.id, { cutPoint: exposedWireHit, polyline: poly, color: edgeColor });
        if (!prevEdges.has(edge.id)) {
          this.effects.add(new SparkBurstEffect(exposedWireHit, slashAngle, hitColor, 6, Math.PI / 2, 22));
          this.sound.play('sweepEdge', drag.hitEdgeIds.size - 1);
        }
      } else if (lr) {
        const cutPts = segmentRectCutPoints(lr, a, b) || (insideLabelWireHit ? [insideLabelWireHit] : null);
        if (cutPts && cutPts.length > 0) {
          drag.hitLabelEdgeIds.add(edge.id);
          drag.hitLabelMeta.set(edge.id, {
            cutPoints: cutPts,
            rect: lr,
            fill: RgbaColor.parse(effectiveDark ? '#1f1f24' : '#ffffff'),
            stroke: edgeColor,
          });
          if (!prevLabels.has(edge.id)) {
            this.effects.add(new SparkBurstEffect(cutPts[0], slashAngle, hitColor, 6, Math.PI / 2, 22));
            this.sound.play('sweepNode', drag.hitLabelEdgeIds.size - 1);
          }
        }
      }
    }

    for (const node of this.doc.nodes) {
      if (isContainerShape(node.shape)) continue;
      const rect = new Rect(node.x, node.y, node.w, node.h);
      const cutPts = segmentRectCutPoints(rect, a, b);
      if (cutPts && cutPts.length > 0) {
        drag.hitNodeIds.add(node.id);
        const pal = getFlowPalette(node.color, effectiveDark);
        const fxAccent = node.color === 'default' ? hitColor : RgbaColor.parse(pal.stroke);
        drag.hitNodeMeta.set(node.id, {
          cutPoints: cutPts,
          rect,
          fill: RgbaColor.parse(pal.fill),
          stroke: fxAccent,
        });
        if (!prevNodes.has(node.id)) {
          this.effects.add(new SparkBurstEffect(cutPts[0], slashAngle, hitColor, 8, Math.PI / 2, 24));
          this.sound.play('sweepNode', drag.hitNodeIds.size - 1);
        }
      }
    }
  }

  private finishRightBlade(drag: RightBladeDrag, clientX: number, clientY: number): void {
    this.activeDrag = null;
    this.snapGuides = [];
    this.updateCursor();
    this.suppressContextMenuUntil = performance.now() + 300;
    const moved = Math.hypot(clientX - drag.startClientX, clientY - drag.startClientY);
    if (moved < 6) {
      this.requestFrame();
      const wx = drag.startWorld.x;
      const wy = drag.startWorld.y;
      window.setTimeout(() => {
        this.callbacks.onRequestContextMenu?.({ kind: 'canvas', worldX: wx, worldY: wy }, clientX, clientY);
      }, 0);
      return;
    }

    const slashFrom = new Vec2(drag.startWorld.x, drag.startWorld.y);
    const slashTo = new Vec2(drag.curWorld.x, drag.curWorld.y);
    const slashAngle = Math.atan2(slashTo.y - slashFrom.y, slashTo.x - slashFrom.x);
    const hitColor = RgbaColor.parse(this.bladeHitColor || '#ef4444');
    const bladeColor = RgbaColor.parse(this.bladeColor || '#ef4444');
    const flashColor = RgbaColor.parse(this.getFxTheme().flash);

    if (drag.hitEdgeIds.size > 0 || drag.hitLabelEdgeIds.size > 0 || drag.hitNodeIds.size > 0) {
      this.pushHistory();

      if (drag.hitNodeIds.size > 0) {
        let nodeCombo = 0;
        for (const id of drag.hitNodeIds) {
          const meta = drag.hitNodeMeta.get(id);
          if (meta) {
            this.effects.spawnNodeSplit(
              meta.rect,
              meta.cutPoints,
              meta.fill,
              meta.stroke,
              slashAngle,
              this.shatterBurstStyle,
            );
            nodeCombo += 1;
          }
        }
        if (nodeCombo > 0) this.sound.play('cutNode', nodeCombo - 1);
        this.doc.nodes = this.doc.nodes.filter((n) => !drag.hitNodeIds.has(n.id));
        this.doc.edges = this.doc.edges.filter(
          (ed) => !drag.hitNodeIds.has(ed.from) && !drag.hitNodeIds.has(ed.to),
        );
        for (const id of drag.hitNodeIds) this.selectedNodeIds.delete(id);
      }

      if (drag.hitLabelEdgeIds.size > 0) {
        let labelCombo = 0;
        for (const id of drag.hitLabelEdgeIds) {
          const edge = this.doc.edges.find((ed) => ed.id === id);
          const meta = drag.hitLabelMeta.get(id);
          if (edge && edge.label) {
            delete edge.label;
            if (meta) {
              this.effects.spawnNodeSplit(
                meta.rect,
                meta.cutPoints,
                meta.fill,
                meta.stroke,
                slashAngle,
                this.shatterBurstStyle,
              );
            }
            labelCombo += 1;
          }
        }
        if (labelCombo > 0) this.sound.play('cutNode', labelCombo - 1);
      }

      if (drag.hitEdgeIds.size > 0) {
        let edgeCombo = 0;
        for (const id of drag.hitEdgeIds) {
          const meta = drag.hitEdgeMeta.get(id);
          if (meta) {
            this.effects.spawnEdgeCut(
              meta.polyline,
              meta.cutPoint,
              meta.color,
              slashFrom,
              slashTo,
              this.bladeGlowSize,
              this.bladeCoreColor,
              this.edgeCutBurstStyle,
            );
            edgeCombo += 1;
          }
        }
        if (edgeCombo > 0) this.sound.play('cutEdge', edgeCombo - 1);
        this.doc.edges = this.doc.edges.filter((ed) => !drag.hitEdgeIds.has(ed.id));
        if (this.selectedEdgeId && drag.hitEdgeIds.has(this.selectedEdgeId)) {
          this.selectedEdgeId = null;
        }
      }

      this.effects.add(
        new LineCuttingEffect(
          slashFrom,
          slashTo,
          hitColor,
          flashColor,
          11,
          16,
          this.bladeGlowSize,
          this.bladeCoreColor,
        ),
      );
      this.emitChange();
      this.notifySelection();
    } else if (moved >= 14) {
      this.effects.add(
        new LineCuttingEffect(
          slashFrom,
          slashTo,
          bladeColor,
          flashColor,
          10,
          15,
          this.bladeGlowSize,
          this.bladeCoreColor,
        ),
      );
      this.sound.play('slashAir');
    }
    this.requestFrame();
  }

  private handlePointerUp(e: PointerEvent): void {
    const drag = this.activeDrag;
    if (!drag) return;
    if (drag.kind === 'right-blade') {
      this.finishRightBlade(drag, e.clientX, e.clientY);
      return;
    }

    this.activeDrag = null;
    this.snapGuides = [];
    this.updateCursor();

    if (drag.kind === 'pan') {
      this.requestFrame();
      return;
    }

    if (drag.kind === 'move' || drag.kind === 'resize' || drag.kind === 'bend') {
      if (drag.changed) this.emitChange();
      this.requestFrame();
      return;
    }

    if (drag.kind === 'marquee') {
      this.notifySelection();
      this.requestFrame();
      return;
    }

    if (drag.kind === 'right-menu') {
      this.suppressContextMenuUntil = performance.now() + 300;
      const cx = e.clientX;
      const cy = e.clientY;
      const target = drag.target;
      window.setTimeout(() => {
        this.callbacks.onRequestContextMenu?.(target, cx, cy);
      }, 0);
      return;
    }

    if (drag.kind === 'connect') {
      const moved = Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY);
      const fromNode = this.doc.nodes.find((n) => n.id === drag.fromNodeId);

      if (drag.isRightButton) {
        this.suppressContextMenuUntil = performance.now() + 300;
        if (moved < 6) {
          this.selectOnlyNode(drag.fromNodeId);
          this.requestFrame();
          const cx = e.clientX;
          const cy = e.clientY;
          const nodeId = drag.fromNodeId;
          window.setTimeout(() => {
            this.callbacks.onRequestContextMenu?.({ kind: 'node', nodeId }, cx, cy);
          }, 0);
          return;
        }
      } else if (drag.fromQuickHandle && moved < 8 && fromNode) {
        // 单击节点四周 `+` 点 → 像 FigJam 一样立即沿该方向生成下游相连节点！
        this.spawnConnectedInDirection(fromNode, drag.fromPort);
        return;
      }

      if (fromNode) {
        const startPt = getPortPoint(fromNode, drag.fromPort);
        const dist = Math.hypot(drag.cursorX - startPt.x, drag.cursorY - startPt.y);

        if (drag.hoverTarget) {
          const { nodeId: toId, port: toPort } = drag.hoverTarget;
          const exists = this.doc.edges.some(
            (ed) => ed.from === drag.fromNodeId && ed.to === toId && ed.fromPort === drag.fromPort && ed.toPort === toPort,
          );
          if (!exists) {
            this.pushHistory();
            const newEdge: FlowEdge = {
              id: genFlowId('e'),
              from: drag.fromNodeId,
              fromPort: drag.fromPort,
              to: toId,
              toPort,
            };
            this.doc.edges.push(newEdge);
            this.selectedNodeIds.clear();
            this.selectedEdgeId = newEdge.id;
            const toNode = this.doc.nodes.find((n) => n.id === toId);
            if (toNode) {
              this.spawnConnectFx(getPortPoint(fromNode, drag.fromPort), getPortPoint(toNode, toPort));
            }
            this.sound.play('connect');
            this.emitChange();
            this.notifySelection();
          }
        } else if (dist >= 38) {
          this.pushHistory();
          const toPort = oppositePort(drag.fromPort);
          const def = FLOW_SHAPE_DEFAULTS.rect;
          let cx = drag.cursorX;
          let cy = drag.cursorY;
          if (toPort === 'top') cy += def.h / 2;
          else if (toPort === 'bottom') cy -= def.h / 2;
          else if (toPort === 'left') cx += def.w / 2;
          else if (toPort === 'right') cx -= def.w / 2;

          const newNode = createFlowNode('rect', cx, cy, '新步骤', 'default');
          const newEdge: FlowEdge = {
            id: genFlowId('e'),
            from: drag.fromNodeId,
            fromPort: drag.fromPort,
            to: newNode.id,
            toPort,
          };
          this.doc.nodes.push(newNode);
          this.doc.edges.push(newEdge);
          this.selectOnlyNode(newNode.id);
          this.spawnCreateFx(newNode);
          this.spawnConnectFx(getPortPoint(fromNode, drag.fromPort), getPortPoint(newNode, toPort));
          this.sound.play('connect');
          this.emitChange();
          this.requestFrame();
          this.startEditNode(newNode.id);
          return;
        }
      }
      this.requestFrame();
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.readOnly) return;
    if (this.editingNodeId || this.editingEdgeId) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

    if (e.code === 'Space') {
      e.preventDefault();
      this.spacePressed = true;
      this.updateCursor();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      this.redo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      this.duplicateSelection();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '0') {
      e.preventDefault();
      this.fitToView();
      return;
    }
    if (e.key === 'F2') {
      if (this.selectedNodeIds.size === 1) {
        e.preventDefault();
        const [id] = [...this.selectedNodeIds];
        this.startEditNode(id);
        return;
      }
      if (this.selectedEdgeId) {
        e.preventDefault();
        this.startEditEdge(this.selectedEdgeId);
        return;
      }
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this.deleteSelection();
      return;
    }
    if (e.key === 'Escape') {
      if (this.activeTool !== 'select') {
        this.setTool('select');
      } else {
        this.selectedNodeIds.clear();
        this.selectedEdgeId = null;
        this.notifySelection();
        this.requestFrame();
      }
      return;
    }
    if (e.key === 'Tab' && this.selectedNodeIds.size === 1) {
      e.preventDefault();
      const [id] = [...this.selectedNodeIds];
      const n = this.doc.nodes.find((x) => x.id === id);
      if (n && !isContainerShape(n.shape)) this.spawnConnectedInDirection(n, 'bottom');
      return;
    }
    if (e.key === 'Enter' && this.selectedNodeIds.size === 1) {
      e.preventDefault();
      const [id] = [...this.selectedNodeIds];
      const n = this.doc.nodes.find((x) => x.id === id);
      if (n && !isContainerShape(n.shape)) {
        this.pushHistory();
        const sibling = createFlowNode(n.shape, n.x + n.w + 56 + n.w / 2, n.y + n.h / 2, '同级步骤', n.color);
        this.doc.nodes.push(sibling);
        this.selectOnlyNode(sibling.id);
        this.camera.ensureWorldRectVisible(new Rect(sibling.x, sibling.y, sibling.w, sibling.h));
        this.spawnCreateFx(sibling);
        this.sound.play('create');
        this.emitChange();
        this.requestFrame();
        this.startEditNode(sibling.id);
      }
      return;
    }

    // 方向键微调选中节点位置（Shift 每次 10px，普通 2px）
    if (this.selectedNodeIds.size > 0 && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 2;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      this.pushHistory();
      for (const n of this.doc.nodes) {
        if (!this.selectedNodeIds.has(n.id)) continue;
        n.x += dx;
        n.y += dy;
      }
      this.emitChange();
      this.requestFrame();
      return;
    }

    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'v') this.setTool('select');
      else if (k === 'r') this.setTool('rect');
      else if (k === 'd') this.setTool('diamond');
      else if (k === 'o') this.setTool('pill');
      else if (k === 'p') this.setTool('parallelogram');
      else if (k === 'c') this.setTool('cylinder');
      else if (k === 'g') this.setTool('group');
      else if (k === 'n') this.setTool('note');
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (e.code === 'Space') {
      this.spacePressed = false;
      this.updateCursor();
    }
  }
}

export { FLOW_COLORS };
