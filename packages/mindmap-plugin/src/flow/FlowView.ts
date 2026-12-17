import { Menu, Notice, TextFileView, WorkspaceLeaf, debounce, setIcon } from 'obsidian';
import {
  BLADE_COLOR_PALETTE,
  BLADE_CORE_PALETTE,
  CANVAS_BG_PALETTE,
  DEFAULT_MINDMAP_SETTINGS,
  MINDMAP_THEME_PRESETS,
  MindMapThemePreset,
  PaletteColorOption,
  findThemePreset,
} from '../core/types';
import type WeaveMindMapPlugin from '../main';
import { FLOW_COLORS, FlowCanvas, type FlowTool } from './FlowCanvas';
import {
  createDefaultFlowDocument,
  flowToMermaid,
  parseFlowDocument,
  serializeFlowDocument,
} from './model';
import {
  FLOW_SHAPE_CATEGORIES,
  FLOW_SHAPE_DEFAULTS,
  FlowDocument,
  FlowRouting,
  FlowShape,
  isContainerShape,
} from './types';

export const VIEW_TYPE_WEAVE_FLOW = 'weave-flow-view';

type FlowDrawerTab = 'element' | 'style' | 'theme' | 'layout' | 'fx';

export class FlowView extends TextFileView {
  private readonly plugin: WeaveMindMapPlugin;
  private canvas: FlowCanvas | null = null;
  private currentDoc: FlowDocument = createDefaultFlowDocument();

  private undoBtn: HTMLButtonElement | null = null;
  private redoBtn: HTMLButtonElement | null = null;
  private dupBtn: HTMLButtonElement | null = null;
  private deleteBtn: HTMLButtonElement | null = null;
  private toolBtns = new Map<FlowTool, HTMLButtonElement>();
  private libraryTileBtns = new Map<FlowShape, HTMLButtonElement>();

  private leftRailEl: HTMLElement | null = null;
  private shapeDrawerEl: HTMLElement | null = null;
  private shapeDrawerBodyEl: HTMLElement | null = null;
  private shapeLibToggleBtn: HTMLButtonElement | null = null;
  private shapeDrawerOpen = false;
  private shapeSearchQuery = '';

  private railEl: HTMLElement | null = null;
  private drawerEl: HTMLElement | null = null;
  private drawerTitleEl: HTMLElement | null = null;
  private drawerBodyEl: HTMLElement | null = null;
  private zoomLabelEl: HTMLElement | null = null;
  private activeDrawerTab: FlowDrawerTab | null = null;
  private activeThemeCat: 'all' | 'rainbow' | 'minimal' | 'dark' = 'all';
  private railBtns = new Map<FlowDrawerTab, HTMLButtonElement>();

  private isInternalSave = false;
  private scheduleSave = debounce(() => {
    this.isInternalSave = true;
    this.requestSave();
    window.setTimeout(() => {
      this.isInternalSave = false;
    }, 350);
  }, 420, true);

  constructor(leaf: WorkspaceLeaf, plugin: WeaveMindMapPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_WEAVE_FLOW;
  }

  getDisplayText(): string {
    return this.file ? this.file.basename : '流程图';
  }

  getIcon(): string {
    return 'workflow';
  }

  getViewData(): string {
    return serializeFlowDocument(this.canvas ? this.canvas.getDocument() : this.currentDoc);
  }

  setViewData(data: string, clear: boolean): void {
    if (this.isInternalSave && !clear) return;
    this.currentDoc = parseFlowDocument(data);
    if (this.canvas) {
      this.canvas.setDocument(this.currentDoc, { resetHistory: clear, fit: true });
      this.syncToolbarState();
      if (this.activeDrawerTab) this.renderDrawerContent();
    }
  }

  clear(): void {
    this.currentDoc = createDefaultFlowDocument();
  }

  async onOpen(): Promise<void> {
    this.buildShell();
  }

  async onClose(): Promise<void> {
    if (this.canvas) {
      this.currentDoc = this.canvas.getDocument();
    }
    this.activeDrawerTab = null;
    this.shapeDrawerOpen = false;
    this.zoomLabelEl = null;
    this.canvas?.destroy();
    this.canvas = null;
    this.contentEl.empty();
  }

  exportCurrentMermaid(): string {
    return flowToMermaid(this.canvas ? this.canvas.getDocument() : this.currentDoc);
  }

  applySettings(): void {
    const s = this.plugin.settings;
    const preset = findThemePreset(s.themePresetId);
    const effectiveBg = s.canvasBgColor || preset?.canvasBgColor || '';
    this.canvas?.applyBladeSettings({
      enableEffects: s.enableEffects,
      enableSound: s.enableSound,
      enableRightClickCut: s.enableRightClickCut,
      bladeColor: s.bladeColor,
      bladeHitColor: s.bladeHitColor,
      bladeCoreColor: s.bladeCoreColor,
      bladeGlowSize: s.bladeGlowSize,
      edgeGlowSize: s.edgeGlowSize,
      shatterBurstStyle: s.shatterBurstStyle,
      edgeCutBurstStyle: s.edgeCutBurstStyle,
      backgroundGrid: s.backgroundGrid,
      canvasBgColor: effectiveBg,
    });
    if (this.activeDrawerTab) this.renderDrawerContent();
  }

  private buildShell(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('wmm-root');

    const stageWrap = root.createDiv({ cls: 'wmm-stage wf-view-stage-wrap' });
    const canvasHost = stageWrap.createDiv({ cls: 'wf-canvas-host' });

    this.canvas = new FlowCanvas(canvasHost, this.currentDoc, {
      callbacks: {
        onChange: (doc) => {
          this.currentDoc = doc;
          this.syncToolbarState();
          if (this.activeDrawerTab) this.renderDrawerContent();
          this.scheduleSave();
        },
        onSelectionChange: () => {
          this.syncToolbarState();
          if (this.activeDrawerTab === 'element') this.renderDrawerContent();
        },
        onToolChange: (tool) => {
          this.syncToolActive(tool);
        },
        onZoomChange: (zoom) => {
          if (this.zoomLabelEl && this.activeDrawerTab === 'style') {
            this.zoomLabelEl.setText(`当前缩放 ${Math.round(zoom * 100)}%`);
          }
        },
        onRequestContextMenu: (target, cx, cy) => {
          this.openContextMenu(target, cx, cy);
        },
      },
    });
    this.applySettings();

    // 与 MindMapView 统一的 chrome：顶部精简图标条 + 左侧图形工具栏 + 右侧竖排导航与可折叠样式抽屉
    this.buildTopToolbar(stageWrap);
    this.buildLeftShapeRail(stageWrap);
    this.buildRightInspector(stageWrap);

    window.requestAnimationFrame(() => {
      this.canvas?.fitToView();
      this.syncToolbarState();
    });
  }

  private buildTopToolbar(parent: HTMLElement): void {
    const bar = parent.createDiv({ cls: 'wmm-top-bar' });
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());
    bar.addEventListener('mousedown', (e) => e.stopPropagation());

    // 撤销 / 重做
    this.undoBtn = this.createIconButton(bar, 'undo-2', '撤销 (Ctrl+Z)', () => {
      this.canvas?.undo();
    });
    this.redoBtn = this.createIconButton(bar, 'redo-2', '重做 (Ctrl+Y)', () => {
      this.canvas?.redo();
    });

    bar.createDiv({ cls: 'wmm-tool-sep' });

    // 复制 / 删除
    this.dupBtn = this.createIconButton(bar, 'copy', '复制选中节点 (Ctrl+D)', () => {
      this.canvas?.duplicateSelection();
    });
    this.deleteBtn = this.createIconButton(bar, 'trash-2', '删除选中 (Del)', () => {
      this.canvas?.deleteSelection();
    });

    bar.createDiv({ cls: 'wmm-tool-sep' });

    // 排版 / 视角 / 导出菜单
    this.createIconButton(bar, 'layout-dashboard', '一键分层整齐排版', () => {
      this.canvas?.runAutoLayout();
    });
    this.createIconButton(bar, 'maximize-2', '自适应视角 (Ctrl+0)', () => {
      this.canvas?.fitToView();
    });
    this.createIconButton(bar, 'file-output', '导出（Mermaid / 笔记嵌入码）', (ev) => {
      this.showExportMenu(ev);
    });
  }

  /** 左侧悬浮快捷图形栏 + 可展开分类图形库抽屉（23 种标准流程图/架构/泳道图形，支持直接拖入画布） */
  private buildLeftShapeRail(parent: HTMLElement): void {
    const rail = parent.createDiv({ cls: 'wf-left-rail' });
    rail.addEventListener('pointerdown', (e) => e.stopPropagation());
    rail.addEventListener('mousedown', (e) => e.stopPropagation());
    this.leftRailEl = rail;

    this.toolBtns.clear();
    const selectBtn = this.createIconButton(rail, 'mouse-pointer-2', '选择与拖拽 (V)', () => {
      this.canvas?.setTool('select');
    });
    selectBtn.addClass('is-active');
    this.toolBtns.set('select', selectBtn);

    rail.createDiv({ cls: 'wf-rail-sep' });

    // 高频快捷图形（直接单击放置 / 拖入画布 / 双击居中插入）
    const quickShapes: Array<{ id: FlowShape; tip: string }> = [
      { id: 'rect', tip: '步骤矩形 (R · 拖入画布或点击)' },
      { id: 'diamond', tip: '条件菱形 (D · 拖入画布或点击)' },
      { id: 'pill', tip: '起止胶囊 (O · 拖入画布或点击)' },
      { id: 'cylinder', tip: '数据库 (C · 拖入画布或点击)' },
      { id: 'group', tip: '分组容器 (G · 拖入画布或点击)' },
      { id: 'note', tip: '注释便签 (N · 拖入画布或点击)' },
    ];

    for (const item of quickShapes) {
      const btn = rail.createEl('button', { cls: 'clickable-icon wmm-icon-btn' });
      btn.setAttr('type', 'button');
      btn.setAttr('aria-label', item.tip);
      this.renderShapeIcon(btn, item.id, true);
      this.bindShapeTrigger(btn, item.id, parent);
      this.toolBtns.set(item.id, btn);
    }

    rail.createDiv({ cls: 'wf-rail-sep' });

    // 展开/收起「更多图形库」抽屉
    this.shapeLibToggleBtn = this.createIconButton(rail, 'layout-grid', '展开全部图形库（23 种）', () => {
      this.setShapeDrawerOpen(!this.shapeDrawerOpen);
    });

    // 左侧可折叠分类图形库抽屉（与右侧 .wmm-drawer 对称同款毛玻璃风格）
    const drawer = parent.createDiv({ cls: 'wf-shape-drawer' });
    drawer.addEventListener('pointerdown', (e) => e.stopPropagation());
    drawer.addEventListener('mousedown', (e) => e.stopPropagation());
    drawer.addEventListener('wheel', (e) => e.stopPropagation());
    this.shapeDrawerEl = drawer;

    const header = drawer.createDiv({ cls: 'wmm-drawer-header' });
    header.createDiv({ cls: 'wmm-drawer-title', text: '图形库' });
    this.createIconButton(header, 'x', '收起图形库', () => {
      this.setShapeDrawerOpen(false);
    });

    const searchWrap = drawer.createDiv({ cls: 'wf-shape-search-wrap' });
    const searchInput = searchWrap.createEl('input', {
      type: 'text',
      cls: 'wf-shape-search',
      attr: { placeholder: '搜索图形（如 泳道 / 云服务 / 文档…）' },
    });
    searchInput.addEventListener('input', () => {
      this.shapeSearchQuery = searchInput.value.trim().toLowerCase();
      this.renderShapeLibraryBody(parent);
    });
    searchInput.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') {
        searchInput.value = '';
        this.shapeSearchQuery = '';
        this.renderShapeLibraryBody(parent);
      }
    });

    this.shapeDrawerBodyEl = drawer.createDiv({ cls: 'wmm-drawer-body wf-shape-drawer-body' });
    this.renderShapeLibraryBody(parent);
  }

  private setShapeDrawerOpen(open: boolean): void {
    this.shapeDrawerOpen = open;
    this.shapeDrawerEl?.toggleClass('is-open', open);
    this.leftRailEl?.toggleClass('is-shifted', open);
    this.shapeLibToggleBtn?.toggleClass('is-active', open);
  }

  private renderShapeLibraryBody(stageParent: HTMLElement): void {
    const body = this.shapeDrawerBodyEl;
    if (!body) return;
    body.empty();
    this.libraryTileBtns.clear();

    const q = this.shapeSearchQuery;
    const curTool = this.canvas?.getTool() || 'select';
    let totalMatched = 0;

    for (const cat of FLOW_SHAPE_CATEGORIES) {
      const shapes = cat.shapes.filter((sid) => {
        if (!q) return true;
        const meta = FLOW_SHAPE_DEFAULTS[sid];
        const hay = `${sid} ${meta.label} ${meta.defaultText} ${meta.keywords || ''}`.toLowerCase();
        return hay.includes(q);
      });
      if (shapes.length === 0) continue;
      totalMatched += shapes.length;

      const sec = body.createDiv({ cls: 'wf-lib-cat' });
      const head = sec.createDiv({ cls: 'wf-lib-cat-head' });
      head.createSpan({ text: cat.label });
      head.createSpan({ cls: 'wf-lib-cat-count', text: String(shapes.length) });

      const grid = sec.createDiv({ cls: 'wf-lib-grid' });
      for (const sid of shapes) {
        const meta = FLOW_SHAPE_DEFAULTS[sid];
        const tile = grid.createEl('button', {
          cls: `wf-shape-tile${curTool === sid ? ' is-active' : ''}`,
          attr: { type: 'button', 'aria-label': `${meta.label}（拖入画布 / 点击放置 / 双击居中插入）` },
        });
        const preview = tile.createDiv({ cls: 'wf-shape-tile-ico' });
        this.renderShapeIcon(preview, sid, false);
        tile.createDiv({ cls: 'wf-shape-tile-label', text: meta.label });
        this.bindShapeTrigger(tile, sid, stageParent);
        this.libraryTileBtns.set(sid, tile);
      }
    }

    if (totalMatched === 0) {
      body.createDiv({ cls: 'wf-lib-empty', text: '未找到匹配的图形' });
    }
  }

  /** 为任意图形按钮绑定统一 3 手势：拖入画布 1:1 预览落点 / 单击放置 / 双击居中插入 */
  private bindShapeTrigger(btn: HTMLElement, shape: FlowShape, stageParent: HTMLElement): void {
    let suppressClick = false;
    btn.addEventListener('pointerdown', (downEv) => {
      if (downEv.button !== 0) return;
      downEv.stopPropagation();
      const startX = downEv.clientX;
      const startY = downEv.clientY;
      const doc = stageParent.ownerDocument;
      const win = doc.defaultView || window;
      let dragging = false;

      const onMove = (moveEv: PointerEvent) => {
        if (!dragging && Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) >= 8) {
          dragging = true;
          suppressClick = true;
        }
        if (dragging) {
          this.canvas?.previewExternalShape(shape, moveEv.clientX, moveEv.clientY);
        }
      };

      const cleanup = () => {
        win.removeEventListener('pointermove', onMove);
        win.removeEventListener('pointerup', onUp);
        win.removeEventListener('pointercancel', onCancel);
      };

      const onUp = (upEv: PointerEvent) => {
        const wasDragging = dragging;
        cleanup();
        if (wasDragging) {
          this.canvas?.setTool('select');
          this.canvas?.commitExternalShape(shape, upEv.clientX, upEv.clientY);
          window.setTimeout(() => {
            suppressClick = false;
          }, 80);
        }
      };

      const onCancel = () => {
        cleanup();
        this.canvas?.cancelExternalShape();
        suppressClick = false;
      };

      win.addEventListener('pointermove', onMove);
      win.addEventListener('pointerup', onUp);
      win.addEventListener('pointercancel', onCancel);
    });

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (suppressClick) return;
      const cur = this.canvas?.getTool();
      this.canvas?.setTool(cur === shape ? 'select' : shape);
    });

    btn.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      this.canvas?.setTool('select');
      this.canvas?.addShapeAtCenter(shape);
    });
  }

  /** 绘制 23 种流程图图形的纯矢量 SVG 缩略图标（零 innerHTML） */
  private renderShapeIcon(parent: HTMLElement, shape: FlowShape, compact: boolean): void {
    const svg = parent.createSvg('svg', {
      cls: [compact ? 'svg-icon' : 'wf-mini-svg'],
      attr: {
        viewBox: '0 0 28 22',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': compact ? '1.9' : '1.6',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    });
    switch (shape) {
      case 'rect':
        svg.createSvg('rect', { attr: { x: '3', y: '4', width: '22', height: '14', rx: '3' } });
        break;
      case 'pill':
        svg.createSvg('rect', { attr: { x: '3', y: '5', width: '22', height: '12', rx: '6' } });
        break;
      case 'diamond':
        svg.createSvg('polygon', { attr: { points: '14,2 25,11 14,20 3,11' } });
        break;
      case 'subprocess':
        svg.createSvg('rect', { attr: { x: '3', y: '4', width: '22', height: '14', rx: '2.5' } });
        svg.createSvg('line', { attr: { x1: '7', y1: '4', x2: '7', y2: '18' } });
        svg.createSvg('line', { attr: { x1: '21', y1: '4', x2: '21', y2: '18' } });
        break;
      case 'parallelogram':
        svg.createSvg('polygon', { attr: { points: '7,4 25,4 21,18 3,18' } });
        break;
      case 'document':
        svg.createSvg('path', { attr: { d: 'M4 4 H24 V16 C19 13 12 20 4 17 Z' } });
        break;
      case 'multidoc':
        svg.createSvg('path', { attr: { d: 'M7 3 H25 V14' } });
        svg.createSvg('path', { attr: { d: 'M3 6 H22 V17 C17 14 11 21 3 18 Z' } });
        break;
      case 'manual':
        svg.createSvg('polygon', { attr: { points: '3,4 25,4 22,18 6,18' } });
        break;
      case 'hexagon':
        svg.createSvg('polygon', { attr: { points: '8,4 20,4 25,11 20,18 8,18 3,11' } });
        break;
      case 'delay':
        svg.createSvg('path', { attr: { d: 'M4 4 H17 A7 7 0 0 1 17 18 H4 Z' } });
        break;
      case 'circle':
        svg.createSvg('circle', { attr: { cx: '14', cy: '11', r: '7.5' } });
        break;
      case 'doublecircle':
        svg.createSvg('circle', { attr: { cx: '14', cy: '11', r: '7.8' } });
        svg.createSvg('circle', { attr: { cx: '14', cy: '11', r: '4.8' } });
        break;
      case 'trapezoid':
        svg.createSvg('polygon', { attr: { points: '6,4 22,4 25,18 3,18' } });
        break;
      case 'triangle':
        svg.createSvg('polygon', { attr: { points: '14,3 25,19 3,19' } });
        break;
      case 'cylinder':
        svg.createSvg('ellipse', { attr: { cx: '14', cy: '6', rx: '9', ry: '3' } });
        svg.createSvg('path', { attr: { d: 'M5 6 V16 A9 3 0 0 0 23 16 V6' } });
        break;
      case 'cloud':
        svg.createSvg('path', {
          attr: { d: 'M8 18 H21 A4.5 4.5 0 0 0 21.5 9.2 A5.8 5.8 0 0 0 10.5 7.5 A4.6 4.6 0 0 0 8 18 Z' },
        });
        break;
      case 'queue':
        svg.createSvg('path', { attr: { d: 'M7 5 H21 A3.2 6 0 0 1 21 17 H7 A3.2 6 0 0 1 7 5 Z' } });
        svg.createSvg('ellipse', { attr: { cx: '21', cy: '11', rx: '3.2', ry: '6' } });
        break;
      case 'actor':
        svg.createSvg('circle', { attr: { cx: '14', cy: '7', r: '3.5' } });
        svg.createSvg('path', { attr: { d: 'M7 19 C7.5 14.5 10.5 13 14 13 C17.5 13 20.5 14.5 21 19' } });
        break;
      case 'card':
        svg.createSvg('rect', { attr: { x: '3', y: '4', width: '22', height: '14', rx: '2.5' } });
        svg.createSvg('line', { attr: { x1: '3', y1: '8.5', x2: '25', y2: '8.5' } });
        break;
      case 'group':
        svg.createSvg('rect', {
          attr: { x: '3', y: '3', width: '22', height: '16', rx: '3', 'stroke-dasharray': '3 2' },
        });
        svg.createSvg('rect', { attr: { x: '6', y: '5.5', width: '8', height: '3.2', rx: '1' } });
        break;
      case 'swimlane':
        svg.createSvg('rect', { attr: { x: '3', y: '3', width: '22', height: '16', rx: '2.5' } });
        svg.createSvg('line', { attr: { x1: '3', y1: '8', x2: '25', y2: '8' } });
        break;
      case 'note':
        svg.createSvg('path', { attr: { d: 'M4 4 H19 L24 9 V18 H4 Z' } });
        svg.createSvg('path', { attr: { d: 'M19 4 V9 H24' } });
        break;
      case 'text':
        svg.createSvg('path', { attr: { d: 'M6 6 H22 M14 6 V18 M10 18 H18' } });
        break;
    }
  }

  private buildRightInspector(parent: HTMLElement): void {
    const rail = parent.createDiv({ cls: 'wmm-rail' });
    rail.addEventListener('pointerdown', (e) => e.stopPropagation());
    rail.addEventListener('mousedown', (e) => e.stopPropagation());
    this.railEl = rail;

    const tabs: Array<{ id: FlowDrawerTab; icon: string; tip: string }> = [
      { id: 'element', icon: 'palette', tip: '节点样式' },
      { id: 'style', icon: 'paintbrush', tip: '基础样式' },
      { id: 'theme', icon: 'shirt', tip: '配色主题' },
      { id: 'layout', icon: 'network', tip: '排版与导出' },
      { id: 'fx', icon: 'sparkles', tip: '交互特效' },
    ];
    this.railBtns.clear();
    for (const t of tabs) {
      const btn = this.createIconButton(rail, t.icon, t.tip, () => {
        this.toggleDrawerTab(t.id);
      });
      this.railBtns.set(t.id, btn);
    }

    const drawer = parent.createDiv({ cls: 'wmm-drawer' });
    drawer.addEventListener('pointerdown', (e) => e.stopPropagation());
    drawer.addEventListener('mousedown', (e) => e.stopPropagation());
    drawer.addEventListener('wheel', (e) => e.stopPropagation());
    this.drawerEl = drawer;

    const header = drawer.createDiv({ cls: 'wmm-drawer-header' });
    this.drawerTitleEl = header.createDiv({ cls: 'wmm-drawer-title', text: '元素样式' });
    this.createIconButton(header, 'x', '收起面板', () => {
      this.setDrawerTab(null);
    });

    this.drawerBodyEl = drawer.createDiv({ cls: 'wmm-drawer-body' });
  }

  private toggleDrawerTab(tab: FlowDrawerTab): void {
    this.setDrawerTab(this.activeDrawerTab === tab ? null : tab);
  }

  private setDrawerTab(tab: FlowDrawerTab | null): void {
    this.activeDrawerTab = tab;
    const isOpen = tab !== null;
    this.drawerEl?.toggleClass('is-open', isOpen);
    this.railEl?.toggleClass('is-shifted', isOpen);
    for (const [id, btn] of this.railBtns.entries()) {
      btn.toggleClass('is-active', id === tab);
    }
    if (isOpen) this.renderDrawerContent();
  }

  private renderDrawerContent(): void {
    if (!this.drawerBodyEl || !this.drawerTitleEl || !this.activeDrawerTab) return;
    this.drawerBodyEl.empty();

    if (this.activeDrawerTab === 'element') {
      this.drawerTitleEl.setText('节点样式');
      this.renderElementTab(this.drawerBodyEl);
    } else if (this.activeDrawerTab === 'style') {
      this.drawerTitleEl.setText('基础样式');
      this.renderCanvasStyleTab(this.drawerBodyEl);
    } else if (this.activeDrawerTab === 'theme') {
      this.drawerTitleEl.setText('配色主题');
      this.renderThemeTab(this.drawerBodyEl);
    } else if (this.activeDrawerTab === 'layout') {
      this.drawerTitleEl.setText('排版与导出');
      this.renderLayoutExportTab(this.drawerBodyEl);
    } else {
      this.drawerTitleEl.setText('交互特效');
      this.renderFxTab(this.drawerBodyEl);
    }
  }

  private renderElementTab(body: HTMLElement): void {
    const sel = this.canvas?.getSelection();
    if (!sel || (sel.nodes.length === 0 && !sel.edge)) {
      const hint = body.createDiv({ cls: 'wmm-pop-section' });
      hint.createDiv({
        cls: 'wmm-pop-label',
        text: '点击画布上的节点或连线即可调整形状、配色与动效。',
      });
      return;
    }

    if (sel.nodes.length > 0) {
      const first = sel.nodes[0];

      const shapeSec = body.createDiv({ cls: 'wmm-pop-section' });
      shapeSec.createDiv({ cls: 'wmm-pop-label', text: '切换图形' });
      const shapeGrid = shapeSec.createDiv({ cls: 'wf-inspector-shape-grid' });
      const candidateShapes: FlowShape[] = isContainerShape(first.shape)
        ? ['group', 'swimlane']
        : (FLOW_SHAPE_CATEGORIES.flatMap((c) => c.shapes).filter((s) => !isContainerShape(s)) as FlowShape[]);
      for (const sid of candidateShapes) {
        const meta = FLOW_SHAPE_DEFAULTS[sid];
        const btn = shapeGrid.createEl('button', {
          cls: `wf-inspector-shape-btn${sel.nodes.length === 1 && first.shape === sid ? ' is-active' : ''}`,
          attr: { type: 'button', 'aria-label': meta.label },
        });
        this.renderShapeIcon(btn, sid, false);
        btn.addEventListener('click', () => {
          this.canvas?.updateSelectedNodes({ shape: sid });
          this.renderDrawerContent();
        });
      }

      const colorSec = body.createDiv({ cls: 'wmm-pop-section' });
      colorSec.createDiv({ cls: 'wmm-pop-label', text: '节点配色' });
      const grid = colorSec.createDiv({ cls: 'wmm-swatch-grid' });
      for (const c of FLOW_COLORS) {
        const dot = grid.createEl('button', {
          cls: `wmm-swatch-btn${first.color === c.id ? ' is-active' : ''}`,
          attr: { type: 'button', 'aria-label': c.label },
        });
        dot.style.backgroundColor = c.swatch;
        dot.addEventListener('click', () => {
          this.canvas?.updateSelectedNodes({ color: c.id });
          this.renderDrawerContent();
        });
      }

      body.createDiv({ cls: 'wmm-pop-divider' });

      const quick = body.createDiv({ cls: 'wmm-quick-actions' });
      if (sel.nodes.length === 1) {
        this.createPopoverActionBtn(quick, 'pencil', '编辑文字', () => {
          this.canvas?.editNodeById(first.id);
        });
      }
      this.createPopoverActionBtn(quick, 'copy', '复制节点', () => {
        this.canvas?.duplicateSelection();
      });
      this.createPopoverActionBtn(quick, 'trash-2', '删除节点', () => {
        this.canvas?.deleteSelection();
      });
      return;
    }

    if (sel.edge) {
      const edge = sel.edge;
      const curRouting: FlowRouting = edge.routing || this.currentDoc.defaultRouting || 'ortho';

      const routeSec = body.createDiv({ cls: 'wmm-pop-section' });
      routeSec.createDiv({ cls: 'wmm-pop-label', text: '连线走向' });
      const routeSeg = routeSec.createDiv({ cls: 'wmm-pop-seg' });
      for (const item of [
        { id: 'ortho' as const, label: '折线' },
        { id: 'bezier' as const, label: '曲线' },
        { id: 'straight' as const, label: '直线' },
      ]) {
        const btn = routeSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: item.label });
        btn.setAttr('type', 'button');
        btn.toggleClass('is-active', curRouting === item.id);
        btn.addEventListener('click', () => {
          this.canvas?.updateSelectedEdge({ routing: item.id });
          this.renderDrawerContent();
        });
      }

      const styleSec = body.createDiv({ cls: 'wmm-pop-section' });
      styleSec.createDiv({ cls: 'wmm-pop-label', text: '线条样式' });
      const styleSeg = styleSec.createDiv({ cls: 'wmm-pop-seg' });
      const solidBtn = styleSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: '实线' });
      solidBtn.setAttr('type', 'button');
      solidBtn.toggleClass('is-active', !edge.dashed && !edge.animate);
      solidBtn.addEventListener('click', () => {
        this.canvas?.updateSelectedEdge({ dashed: false, animate: false });
        this.renderDrawerContent();
      });

      const dashBtn = styleSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: '虚线' });
      dashBtn.setAttr('type', 'button');
      dashBtn.toggleClass('is-active', Boolean(edge.dashed) && !edge.animate);
      dashBtn.addEventListener('click', () => {
        this.canvas?.updateSelectedEdge({ dashed: true, animate: false });
        this.renderDrawerContent();
      });

      const animBtn = styleSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: '流动动画' });
      animBtn.setAttr('type', 'button');
      animBtn.toggleClass('is-active', Boolean(edge.animate));
      animBtn.addEventListener('click', () => {
        this.canvas?.updateSelectedEdge({ animate: !edge.animate });
        this.renderDrawerContent();
      });

      const colorSec = body.createDiv({ cls: 'wmm-pop-section' });
      colorSec.createDiv({ cls: 'wmm-pop-label', text: '连线颜色' });
      const grid = colorSec.createDiv({ cls: 'wmm-swatch-grid' });
      for (const c of FLOW_COLORS) {
        const dot = grid.createEl('button', {
          cls: `wmm-swatch-btn${(edge.color || 'default') === c.id ? ' is-active' : ''}`,
          attr: { type: 'button', 'aria-label': c.label },
        });
        dot.style.backgroundColor = c.swatch;
        dot.addEventListener('click', () => {
          this.canvas?.updateSelectedEdge({ color: c.id });
          this.renderDrawerContent();
        });
      }

      body.createDiv({ cls: 'wmm-pop-divider' });

      const quick = body.createDiv({ cls: 'wmm-quick-actions' });
      this.createPopoverActionBtn(quick, 'type', edge.label ? '编辑分支文字' : '添加分支文字', () => {
        this.canvas?.startEditSelectedEdgeLabel();
      });
      if (edge.label) {
        this.createPopoverActionBtn(quick, 'eraser', '移除分支文字', () => {
          this.canvas?.updateSelectedEdge({ label: '' });
          this.renderDrawerContent();
        });
      }
      this.createPopoverActionBtn(quick, 'trash-2', '删除连线', () => {
        this.canvas?.deleteSelection();
      });
    }
  }

  private renderCanvasStyleTab(body: HTMLElement): void {
    const s = this.plugin.settings;

    const bgSec = body.createDiv({ cls: 'wmm-pop-section' });
    bgSec.createDiv({ cls: 'wmm-pop-label', text: '背景纹理' });
    const gridSeg = bgSec.createDiv({ cls: 'wmm-pop-seg' });
    for (const item of [
      { id: 'dots' as const, label: '点阵' },
      { id: 'grid' as const, label: '网格' },
      { id: 'none' as const, label: '纯净' },
    ]) {
      const btn = gridSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: item.label });
      btn.setAttr('type', 'button');
      btn.toggleClass('is-active', s.backgroundGrid === item.id);
      btn.addEventListener('click', () => {
        this.plugin.settings.backgroundGrid = item.id;
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      });
    }

    const bgColorSec = body.createDiv({ cls: 'wmm-pop-section' });
    bgColorSec.createDiv({ cls: 'wmm-pop-label', text: '画布底色' });
    this.renderColorGrid(
      bgColorSec,
      CANVAS_BG_PALETTE,
      s.canvasBgColor || '',
      (hex) => {
        this.plugin.settings.canvasBgColor = hex;
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      },
      '#ffffff',
    );

    body.createDiv({ cls: 'wmm-pop-divider' });

    const edgeSec = body.createDiv({ cls: 'wmm-pop-section' });
    edgeSec.createDiv({ cls: 'wmm-pop-label', text: '全图默认连线' });
    const edgeSeg = edgeSec.createDiv({ cls: 'wmm-pop-seg' });
    for (const item of [
      { id: 'ortho' as const, label: '折线' },
      { id: 'bezier' as const, label: '曲线' },
      { id: 'straight' as const, label: '直线' },
    ]) {
      const btn = edgeSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: item.label });
      btn.setAttr('type', 'button');
      btn.toggleClass('is-active', this.currentDoc.defaultRouting === item.id);
      btn.addEventListener('click', () => {
        this.canvas?.setDefaultRouting(item.id);
        this.renderDrawerContent();
      });
    }

    body.createDiv({ cls: 'wmm-pop-divider' });

    const zoomSec = body.createDiv({ cls: 'wmm-pop-section' });
    this.zoomLabelEl = zoomSec.createDiv({
      cls: 'wmm-pop-label',
      text: `当前缩放 ${Math.round((this.canvas?.getZoom() || 1) * 100)}%`,
    });
    const zoomSeg = zoomSec.createDiv({ cls: 'wmm-pop-seg' });
    for (const act of [
      { label: '缩小', run: () => this.canvas?.setZoomCentered((this.canvas?.getZoom() || 1) / 1.15) },
      { label: '100%', run: () => this.canvas?.setZoomCentered(1) },
      { label: '放大', run: () => this.canvas?.setZoomCentered((this.canvas?.getZoom() || 1) * 1.15) },
      { label: '适应', run: () => this.canvas?.fitToView() },
    ]) {
      const btn = zoomSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: act.label });
      btn.setAttr('type', 'button');
      btn.addEventListener('click', () => {
        act.run();
        this.renderDrawerContent();
      });
    }

    body.createDiv({ cls: 'wmm-pop-divider' });

    const resetBtn = body.createEl('button', { cls: 'wmm-pop-reset-btn', text: '恢复默认' });
    resetBtn.setAttr('type', 'button');
    resetBtn.addEventListener('click', () => {
      this.plugin.settings.themePresetId = DEFAULT_MINDMAP_SETTINGS.themePresetId;
      this.plugin.settings.backgroundGrid = DEFAULT_MINDMAP_SETTINGS.backgroundGrid;
      this.plugin.settings.canvasBgColor = DEFAULT_MINDMAP_SETTINGS.canvasBgColor;
      void this.plugin.saveSettings();
      this.renderDrawerContent();
      new Notice('已恢复默认样式');
    });
  }

  private renderThemeTab(body: HTMLElement): void {
    const seg = body.createDiv({ cls: 'wmm-pop-seg' });
    const cats: Array<{ id: 'all' | 'rainbow' | 'minimal' | 'dark'; label: string }> = [
      { id: 'all', label: '全部' },
      { id: 'rainbow', label: '彩虹' },
      { id: 'minimal', label: '朴素' },
      { id: 'dark', label: '深色' },
    ];
    for (const c of cats) {
      const btn = seg.createEl('button', { cls: 'wmm-pop-seg-btn', text: c.label });
      btn.setAttr('type', 'button');
      btn.toggleClass('is-active', this.activeThemeCat === c.id);
      btn.addEventListener('click', () => {
        this.activeThemeCat = c.id;
        this.renderDrawerContent();
      });
    }

    const list = body.createDiv({ cls: 'wmm-theme-list' });
    const activeId = this.plugin.settings.themePresetId || 'weave-default';
    const filtered = MINDMAP_THEME_PRESETS.filter(
      (p) => this.activeThemeCat === 'all' || p.category === this.activeThemeCat,
    );

    for (const preset of filtered) {
      const card = list.createEl('button', { cls: 'wmm-theme-card' });
      card.setAttr('type', 'button');
      card.toggleClass('is-active', activeId === preset.id);
      card.style.backgroundColor = preset.previewBg;
      this.renderThemePreviewSvg(card, preset);

      const footer = card.createDiv({ cls: 'wmm-theme-card-footer' });
      footer.createSpan({ cls: 'wmm-theme-card-name', text: preset.name });
      const tagText = preset.category === 'dark' ? '深色' : preset.category === 'minimal' ? '朴素' : '彩虹';
      footer.createSpan({ cls: 'wmm-theme-card-tag', text: tagText });

      card.addEventListener('click', () => {
        this.plugin.settings.themePresetId = preset.id;
        this.plugin.settings.canvasBgColor = preset.canvasBgColor;
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      });
    }
  }

  private renderThemePreviewSvg(parent: HTMLElement, preset: MindMapThemePreset): void {
    const svg = parent.createSvg('svg', {
      cls: ['wmm-theme-svg'],
      attr: { viewBox: '0 0 210 72', fill: 'none' },
    });
    const branches = preset.branchColors;
    const stroke0 = branches[0] || preset.previewLine || '#4f7df3';
    const stroke1 = branches[1] || stroke0;
    const stroke2 = branches[2] || stroke0;

    svg.createSvg('path', { attr: { d: 'M 105 18 V 28 H 58 V 36', stroke: stroke0, 'stroke-width': '1.8', 'stroke-linecap': 'round' } });
    svg.createSvg('path', { attr: { d: 'M 105 18 V 36', stroke: stroke1, 'stroke-width': '1.8', 'stroke-linecap': 'round' } });
    svg.createSvg('path', { attr: { d: 'M 105 18 V 28 H 152 V 36', stroke: stroke2, 'stroke-width': '1.8', 'stroke-linecap': 'round' } });

    svg.createSvg('rect', { attr: { x: '78', y: '8', width: '54', height: '14', rx: '7', fill: preset.previewRoot } });
    svg.createSvg('rect', { attr: { x: '36', y: '38', width: '44', height: '16', rx: '4', fill: preset.previewBranchBg, stroke: stroke0, 'stroke-width': '1.4' } });
    svg.createSvg('polygon', { attr: { points: '105,36 125,46 105,56 85,46', fill: preset.previewBranchBg, stroke: stroke1, 'stroke-width': '1.4' } });
    svg.createSvg('rect', { attr: { x: '130', y: '38', width: '44', height: '16', rx: '8', fill: preset.previewBranchBg, stroke: stroke2, 'stroke-width': '1.4' } });
  }

  private renderFxTab(body: HTMLElement): void {
    const s = this.plugin.settings;
    const toggles: Array<{
      key: 'enableEffects' | 'enableSound' | 'enableRightClickCut';
      label: string;
    }> = [
      { key: 'enableEffects', label: '粒子特效' },
      { key: 'enableSound', label: '交互音效' },
      { key: 'enableRightClickCut', label: '右键划刀' },
    ];
    for (const item of toggles) {
      this.createToggleRow(body, item.label, s[item.key], (checked) => {
        this.plugin.settings[item.key] = checked;
        void this.plugin.saveSettings();
      });
    }

    body.createDiv({ cls: 'wmm-pop-divider' });

    const burstModes: Array<{
      id: 'cross' | 'ring' | 'diamond' | 'fracture' | 'circle';
      label: string;
    }> = [
      { id: 'cross', label: '星芒' },
      { id: 'ring', label: '波环' },
      { id: 'diamond', label: '菱形' },
      { id: 'fracture', label: '裂口' },
      { id: 'circle', label: '圆环' },
    ];

    const burstSec = body.createDiv({ cls: 'wmm-pop-section' });
    burstSec.createDiv({ cls: 'wmm-pop-label', text: '节点爆点' });
    const burstSeg = burstSec.createDiv({ cls: 'wmm-pop-seg' });
    const currentBurst = s.shatterBurstStyle || 'cross';
    for (const mode of burstModes) {
      const btn = burstSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: mode.label });
      btn.setAttr('type', 'button');
      btn.toggleClass('is-active', currentBurst === mode.id);
      btn.addEventListener('click', () => {
        this.plugin.settings.shatterBurstStyle = mode.id;
        void this.plugin.saveSettings();
        this.canvas?.previewShatterBurst(mode.id, 52);
        this.renderDrawerContent();
      });
    }

    const edgeBurstSec = body.createDiv({ cls: 'wmm-pop-section' });
    edgeBurstSec.createDiv({ cls: 'wmm-pop-label', text: '连线爆点' });
    const edgeBurstSeg = edgeBurstSec.createDiv({ cls: 'wmm-pop-seg' });
    const currentEdgeBurst = s.edgeCutBurstStyle || 'cross';
    for (const mode of burstModes) {
      const btn = edgeBurstSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: mode.label });
      btn.setAttr('type', 'button');
      btn.toggleClass('is-active', currentEdgeBurst === mode.id);
      btn.addEventListener('click', () => {
        this.plugin.settings.edgeCutBurstStyle = mode.id;
        void this.plugin.saveSettings();
        this.canvas?.previewShatterBurst(mode.id, 34);
        this.renderDrawerContent();
      });
    }

    const glowSec = body.createDiv({ cls: 'wmm-pop-section' });
    glowSec.createDiv({ cls: 'wmm-pop-label', text: '边缘闪光' });
    const glowSeg = glowSec.createDiv({ cls: 'wmm-pop-seg' });
    const glowModes: Array<{ id: 'auto' | 'thin' | 'medium' | 'wide'; label: string }> = [
      { id: 'auto', label: '自动' },
      { id: 'thin', label: '极细' },
      { id: 'medium', label: '适中' },
      { id: 'wide', label: '醒目' },
    ];
    const currentGlow = s.edgeGlowSize || 'auto';
    for (const mode of glowModes) {
      const btn = glowSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: mode.label });
      btn.setAttr('type', 'button');
      btn.toggleClass('is-active', currentGlow === mode.id);
      btn.addEventListener('click', () => {
        this.plugin.settings.edgeGlowSize = mode.id;
        void this.plugin.saveSettings();
        this.canvas?.previewEdgeGlow();
        this.renderDrawerContent();
      });
    }

    body.createDiv({ cls: 'wmm-pop-divider' });

    const bladeSec = body.createDiv({ cls: 'wmm-pop-section' });
    bladeSec.createDiv({ cls: 'wmm-pop-label', text: '刀光颜色' });
    this.renderColorGrid(
      bladeSec,
      BLADE_COLOR_PALETTE,
      s.bladeColor || '#ef4444',
      (hex) => {
        this.plugin.settings.bladeColor = hex || '#ef4444';
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      },
      '#ef4444',
    );

    const hitSec = body.createDiv({ cls: 'wmm-pop-section' });
    hitSec.createDiv({ cls: 'wmm-pop-label', text: '命中颜色' });
    this.renderColorGrid(
      hitSec,
      BLADE_COLOR_PALETTE,
      s.bladeHitColor || '#ef4444',
      (hex) => {
        this.plugin.settings.bladeHitColor = hex || '#ef4444';
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      },
      '#ef4444',
    );

    const coreSec = body.createDiv({ cls: 'wmm-pop-section' });
    coreSec.createDiv({ cls: 'wmm-pop-label', text: '刀芯颜色' });
    this.renderColorGrid(
      coreSec,
      BLADE_CORE_PALETTE,
      s.bladeCoreColor ?? '#ffffff',
      (hex) => {
        this.plugin.settings.bladeCoreColor = hex;
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      },
      '#ffffff',
    );

    const glowRangeSec = body.createDiv({ cls: 'wmm-pop-section' });
    const glowHeader = glowRangeSec.createDiv({ cls: 'wmm-pop-range-header' });
    glowHeader.createSpan({ cls: 'wmm-pop-label', text: '光晕范围' });
    const glowVal = Math.round(s.bladeGlowSize ?? 8);
    const glowValSpan = glowHeader.createSpan({
      cls: 'wmm-pop-range-val',
      text: glowVal === 0 ? '关闭' : `${glowVal}px`,
    });
    const glowSlider = glowRangeSec.createEl('input', {
      cls: 'wmm-pop-slider',
      type: 'range',
      attr: { min: '0', max: '20', step: '1' },
    });
    glowSlider.value = String(glowVal);
    glowSlider.addEventListener('input', () => {
      const next = Number(glowSlider.value) || 0;
      glowValSpan.setText(next === 0 ? '关闭' : `${next}px`);
      this.plugin.settings.bladeGlowSize = next;
      void this.plugin.saveSettings();
    });

    body.createDiv({ cls: 'wmm-pop-divider' });

    const resetBtn = body.createEl('button', { cls: 'wmm-pop-reset-btn', text: '恢复默认' });
    resetBtn.setAttr('type', 'button');
    resetBtn.addEventListener('click', () => {
      this.plugin.settings.bladeColor = DEFAULT_MINDMAP_SETTINGS.bladeColor;
      this.plugin.settings.bladeHitColor = DEFAULT_MINDMAP_SETTINGS.bladeHitColor;
      this.plugin.settings.bladeGlowSize = DEFAULT_MINDMAP_SETTINGS.bladeGlowSize;
      this.plugin.settings.bladeCoreColor = DEFAULT_MINDMAP_SETTINGS.bladeCoreColor;
      this.plugin.settings.edgeGlowSize = DEFAULT_MINDMAP_SETTINGS.edgeGlowSize;
      this.plugin.settings.shatterBurstStyle = DEFAULT_MINDMAP_SETTINGS.shatterBurstStyle;
      this.plugin.settings.edgeCutBurstStyle = DEFAULT_MINDMAP_SETTINGS.edgeCutBurstStyle;
      void this.plugin.saveSettings();
      this.renderDrawerContent();
      new Notice('已恢复默认特效');
    });
  }

  private renderColorGrid(
    parent: HTMLElement,
    palette: PaletteColorOption[],
    currentHex: string,
    onPick: (hex: string) => void,
    fallbackPickerHex = '#4f7df3',
  ): void {
    const grid = parent.createDiv({ cls: 'wmm-swatch-grid' });
    const normCur = (currentHex || '').toLowerCase();

    for (const opt of palette) {
      const btn = grid.createEl('button', { cls: 'wmm-swatch-btn' });
      btn.setAttr('type', 'button');
      btn.setAttr('aria-label', opt.label);
      if (opt.hex) btn.style.backgroundColor = opt.hex;
      else btn.addClass('is-default');
      if (opt.hex.toLowerCase() === normCur) btn.addClass('is-active');
      btn.addEventListener('click', () => onPick(opt.hex));
    }

    const customWrap = grid.createEl('label', { cls: 'wmm-swatch-custom' });
    customWrap.setAttr('aria-label', '自定义颜色');
    const picker = customWrap.createEl('input', { type: 'color' });
    picker.value = /^#[0-9a-f]{6}$/i.test(currentHex) ? currentHex : fallbackPickerHex;
    picker.addEventListener('input', () => onPick(picker.value));
  }

  private createToggleRow(
    parent: HTMLElement,
    label: string,
    checked: boolean,
    onChange: (next: boolean) => void,
  ): void {
    const row = parent.createDiv({ cls: 'wmm-pop-toggle' });
    row.createSpan({ cls: 'wmm-pop-toggle-label', text: label });

    const toggle = row.createDiv({ cls: 'wmm-switch' });
    toggle.toggleClass('is-enabled', checked);
    toggle.createDiv({ cls: 'wmm-switch-thumb' });

    row.addEventListener('click', () => {
      const next = !toggle.hasClass('is-enabled');
      toggle.toggleClass('is-enabled', next);
      onChange(next);
    });
  }

  private renderLayoutExportTab(body: HTMLElement): void {
    const quick = body.createDiv({ cls: 'wmm-quick-actions' });
    this.createPopoverActionBtn(quick, 'layout-dashboard', '一键分层整齐排版', () => {
      this.canvas?.runAutoLayout();
    });
    this.createPopoverActionBtn(quick, 'sparkles', '复制为 Mermaid 代码块', () => {
      const mmd = this.exportCurrentMermaid();
      void navigator.clipboard
        .writeText(mmd)
        .then(() => new Notice('已复制为 Mermaid 代码块'))
        .catch(() => new Notice('剪贴板写入失败'));
    });
    this.createPopoverActionBtn(quick, 'code-2', '复制笔记嵌入代码块', () => {
      if (this.file) void this.plugin.copyFlowEmbedBlockForFile(this.file);
    });
  }

  private showExportMenu(ev: MouseEvent): void {
    const menu = new Menu();
    menu.addItem((it) =>
      it
        .setTitle('复制为 Mermaid 流程图')
        .setIcon('sparkles')
        .onClick(() => {
          const mmd = this.exportCurrentMermaid();
          void navigator.clipboard
            .writeText(mmd)
            .then(() => new Notice('已复制为 Mermaid 代码块'))
            .catch(() => new Notice('剪贴板写入失败'));
        }),
    );
    menu.addItem((it) =>
      it
        .setTitle('复制笔记嵌入代码块 (```weave-flow)')
        .setIcon('code-2')
        .onClick(() => {
          if (this.file) void this.plugin.copyFlowEmbedBlockForFile(this.file);
        }),
    );
    menu.showAtMouseEvent(ev);
  }

  private openContextMenu(
    target:
      | { kind: 'canvas'; worldX: number; worldY: number }
      | { kind: 'node'; nodeId: string }
      | { kind: 'edge'; edgeId: string },
    clientX: number,
    clientY: number,
  ): void {
    const menu = new Menu();

    if (target.kind === 'canvas') {
      const shapes: Array<{ id: FlowShape; label: string; icon: string }> = [
        { id: 'rect', label: '新建步骤', icon: 'square' },
        { id: 'diamond', label: '新建判断', icon: 'diamond' },
        { id: 'pill', label: '新建起止', icon: 'circle-dot' },
        { id: 'parallelogram', label: '新建数据 (输入/输出)', icon: 'file-input' },
        { id: 'cylinder', label: '新建数据库', icon: 'database' },
        { id: 'group', label: '新建分组', icon: 'group' },
        { id: 'note', label: '新建便签', icon: 'sticky-note' },
      ];
      for (const s of shapes) {
        menu.addItem((it) =>
          it
            .setTitle(s.label)
            .setIcon(s.icon)
            .onClick(() => this.canvas?.addShapeAtWorld(s.id, target.worldX, target.worldY)),
        );
      }
      menu.addSeparator();
      menu.addItem((it) =>
        it
          .setTitle('整齐排版')
          .setIcon('layout-dashboard')
          .onClick(() => this.canvas?.runAutoLayout()),
      );
      menu.addItem((it) =>
        it
          .setTitle('适应画布')
          .setIcon('maximize-2')
          .onClick(() => this.canvas?.fitToView()),
      );
    } else if (target.kind === 'node') {
      menu.addItem((it) =>
        it
          .setTitle('编辑文字')
          .setIcon('pencil')
          .onClick(() => this.canvas?.editNodeById(target.nodeId)),
      );
      menu.addItem((it) =>
        it
          .setTitle('复制节点')
          .setIcon('copy')
          .onClick(() => this.canvas?.duplicateSelection()),
      );
      menu.addSeparator();
      menu.addItem((it) =>
        it
          .setTitle('删除')
          .setIcon('trash-2')
          .onClick(() => this.canvas?.deleteSelection()),
      );
    } else {
      const targetEdge = this.currentDoc.edges.find((e) => e.id === target.edgeId);
      menu.addItem((it) =>
        it
          .setTitle(targetEdge?.label ? '编辑分支文字' : '添加分支文字')
          .setIcon('type')
          .onClick(() => this.canvas?.editEdgeById(target.edgeId)),
      );
      if (targetEdge?.label) {
        menu.addItem((it) =>
          it
            .setTitle('移除分支文字')
            .setIcon('eraser')
            .onClick(() => {
              this.canvas?.updateSelectedEdge({ label: '' });
              if (this.activeDrawerTab === 'element') this.renderDrawerContent();
            }),
        );
      }
      menu.addSeparator();
      menu.addItem((it) =>
        it
          .setTitle('删除连线')
          .setIcon('trash-2')
          .onClick(() => this.canvas?.deleteSelection()),
      );
    }

    menu.showAtPosition({ x: clientX, y: clientY });
  }

  private syncToolActive(tool: FlowTool): void {
    for (const [id, btn] of this.toolBtns.entries()) {
      btn.toggleClass('is-active', id === tool);
    }
    for (const [sid, tile] of this.libraryTileBtns.entries()) {
      tile.toggleClass('is-active', sid === tool);
    }
  }

  private syncToolbarState(): void {
    const sel = this.canvas?.getSelection();
    const hasNodes = Boolean(sel && sel.nodes.length > 0);
    const hasAny = Boolean(sel && (sel.nodes.length > 0 || sel.edge));
    if (this.undoBtn) this.undoBtn.disabled = !this.canvas?.canUndo();
    if (this.redoBtn) this.redoBtn.disabled = !this.canvas?.canRedo();
    if (this.dupBtn) this.dupBtn.disabled = !hasNodes;
    if (this.deleteBtn) this.deleteBtn.disabled = !hasAny;
  }

  private createIconButton(
    parent: HTMLElement,
    icon: string,
    tooltip: string,
    onClick: (ev: MouseEvent) => void,
  ): HTMLButtonElement {
    const btn = parent.createEl('button', { cls: 'clickable-icon wmm-icon-btn' });
    btn.setAttr('type', 'button');
    btn.setAttr('aria-label', tooltip);
    setIcon(btn, icon);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
    return btn;
  }

  private createPopoverActionBtn(
    parent: HTMLElement,
    icon: string,
    label: string,
    onClick: (ev: MouseEvent) => void,
  ): HTMLButtonElement {
    const btn = parent.createEl('button', { cls: 'wmm-pop-action-btn' });
    btn.setAttr('type', 'button');
    const iconSpan = btn.createSpan({ cls: 'wmm-pop-action-icon' });
    setIcon(iconSpan, icon);
    btn.createSpan({ text: label });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
    return btn;
  }
}
