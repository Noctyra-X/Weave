import {
  App,
  FuzzySuggestModal,
  Menu,
  Notice,
  setIcon,
  TextFileView,
  TFile,
  WorkspaceLeaf,
} from 'obsidian';
import { InlineEditDescriptor, MindMapController } from '../core/controller';
import { exportOpml, importMindMapFromFileData } from '../core/importers';
import { Rect, Vec2 } from '../core/math';
import {
  exportMarkdownOutline,
  importMarkdownOutline,
  parseDocument,
  serializeDocument,
} from '../core/model';
import {
  BLADE_COLOR_PALETTE,
  BLADE_CORE_PALETTE,
  CANVAS_BG_PALETTE,
  DEFAULT_MINDMAP_SETTINGS,
  LayoutDirection,
  MINDMAP_THEME_PRESETS,
  MindMapSettings,
  MindMapThemePreset,
  NODE_COLOR_PALETTE,
  PaletteColorOption,
} from '../core/types';
import type WeaveMindMapPlugin from '../main';

export const VIEW_TYPE_WEAVE_MINDMAP = 'weave-mindmap-view';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg']);

class VaultFileSuggestModal extends FuzzySuggestModal<TFile> {
  private files: TFile[];
  private onChoose: (file: TFile) => void;

  constructor(app: App, files: TFile[], placeholder: string, onChoose: (file: TFile) => void) {
    super(app);
    this.files = files;
    this.onChoose = onChoose;
    this.setPlaceholder(placeholder);
  }

  getItems(): TFile[] {
    return this.files;
  }

  getItemText(item: TFile): string {
    return item.path;
  }

  onChooseItem(item: TFile): void {
    this.onChoose(item);
  }
}

function formatAttachmentTimestamp(now = new Date()): { ym: string; stamp: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = now.getFullYear();
  const m = pad(now.getMonth() + 1);
  const d = pad(now.getDate());
  const hh = pad(now.getHours());
  const mm = pad(now.getMinutes());
  const ss = pad(now.getSeconds());
  const rand = Math.random().toString(36).slice(2, 5);
  return {
    ym: `${y}-${m}`,
    stamp: `${y}${m}${d}-${hh}${mm}${ss}-${rand}`,
  };
}

export class MindMapView extends TextFileView {
  private plugin: WeaveMindMapPlugin;
  private controller: MindMapController | null = null;
  private stageEl: HTMLElement | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private dropOverlayEl: HTMLElement | null = null;
  private lightboxEl: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private inlineEditorWrapEl: HTMLElement | null = null;
  private inlineEditorEl: HTMLTextAreaElement | null = null;
  private inlineEditorDesc: InlineEditDescriptor | null = null;
  private editingNodeId: string | null = null;
  private inlineEditorOpenedAt = 0;

  // 顶部工具栏与右侧可折叠样式抽屉引用
  private undoBtn: HTMLButtonElement | null = null;
  private redoBtn: HTMLButtonElement | null = null;
  private deleteBtn: HTMLButtonElement | null = null;
  private detachBtn: HTMLButtonElement | null = null;

  private railEl: HTMLElement | null = null;
  private drawerEl: HTMLElement | null = null;
  private drawerTitleEl: HTMLElement | null = null;
  private drawerBodyEl: HTMLElement | null = null;
  private activeDrawerTab: 'node' | 'style' | 'theme' | 'layout' | 'fx' | null = null;
  private activeThemeCat: 'all' | 'rainbow' | 'minimal' | 'dark' = 'all';
  private railBtns = new Map<'node' | 'style' | 'theme' | 'layout' | 'fx', HTMLButtonElement>();

  private currentSerialized = '';
  private ignoreNextSetData = false;
  private dragDepth = 0;

  constructor(leaf: WorkspaceLeaf, plugin: WeaveMindMapPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_WEAVE_MINDMAP;
  }

  getDisplayText(): string {
    return this.file ? this.file.basename : '思维导图';
  }

  getIcon(): string {
    return 'git-fork';
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('wmm-root');

    this.stageEl = this.contentEl.createDiv({ cls: 'wmm-stage' });
    this.stageEl.setAttr('tabindex', '0');
    // 绝对禁止浏览器 focus 自动滚动 .wmm-stage，防止连按 Tab 时把画布和右侧抽屉整体顶偏
    this.stageEl.addEventListener('scroll', () => {
      if (this.stageEl && (this.stageEl.scrollLeft !== 0 || this.stageEl.scrollTop !== 0)) {
        this.stageEl.scrollLeft = 0;
        this.stageEl.scrollTop = 0;
      }
    });

    this.canvasEl = this.stageEl.createEl('canvas', { cls: 'wmm-canvas' });
    this.dropOverlayEl = this.stageEl.createDiv({
      cls: 'wmm-drop-overlay',
      text: '松手即可导入图片 / PDF / 笔记 / XMind / OPML',
    });
    this.buildTopToolbar(this.stageEl);
    this.buildRightInspector(this.stageEl);

    const initialDoc = parseDocument(
      this.data,
      this.file?.basename || '中心主题',
      this.plugin.settings.defaultLayout,
    );
    this.currentSerialized = serializeDocument(initialDoc);

    this.controller = new MindMapController(
      this.canvasEl,
      this.stageEl,
      initialDoc,
      this.plugin.settings,
      {
        onDocumentChange: (doc) => {
          this.currentSerialized = serializeDocument(doc);
          this.ignoreNextSetData = true;
          this.requestSave();
          this.syncToolbarState();
        },
        onRequestInlineEdit: (desc) => {
          this.openInlineEditor(desc);
        },
        onUpdateInlineEdit: (desc) => {
          this.syncInlineEditorLayout(desc);
        },
        onRequestContextMenu: (nodeId, clientX, clientY, worldPos) => {
          this.showContextMenu(nodeId, clientX, clientY, worldPos);
        },
        onOpenNoteLink: (noteLink) => {
          void this.openLinkedFile(noteLink);
        },
        onResolveImageUrl: (imagePath) => this.resolveVaultImageUrl(imagePath),
        onPreviewImage: (imagePath) => this.openImageLightbox(imagePath),
        onStateChange: () => {
          this.syncToolbarState();
        },
      },
    );

    this.bindMediaEvents(this.stageEl);
    this.syncToolbarState();

    // 监听面板尺寸变化（rAF 合帧，避免触发 Chromium ResizeObserver loop 告警）
    let resizeQueued = false;
    this.resizeObserver = new ResizeObserver(() => {
      if (resizeQueued) return;
      resizeQueued = true;
      window.requestAnimationFrame(() => {
        resizeQueued = false;
        this.controller?.resize();
      });
    });
    this.resizeObserver.observe(this.stageEl);

    // 跟随 Obsidian 明暗主题实时切换
    this.registerEvent(
      this.app.workspace.on('css-change', () => {
        this.controller?.refreshTheme();
      }),
    );
  }

  async onClose(): Promise<void> {
    this.closeInlineEditor(false);
    this.closeImageLightbox();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.controller?.dispose();
    this.controller = null;
    this.contentEl.empty();
  }

  getViewData(): string {
    return this.currentSerialized || this.data || '';
  }

  setViewData(data: string, clear: boolean): void {
    this.data = data;
    if (this.ignoreNextSetData && !clear) {
      this.ignoreNextSetData = false;
      return;
    }
    this.ignoreNextSetData = false;

    const doc = parseDocument(
      data,
      this.file?.basename || '中心主题',
      this.plugin.settings.defaultLayout,
    );
    this.currentSerialized = serializeDocument(doc);
    this.controller?.loadDocument(doc, clear);
    this.syncToolbarState();
  }

  clear(): void {
    this.closeInlineEditor(false);
    this.closeImageLightbox();
    this.currentSerialized = '';
  }

  applySettings(settings: MindMapSettings): void {
    this.controller?.updateSettings(settings);
    this.syncToolbarState();
  }

  exportCurrentMarkdown(): string {
    if (!this.controller) return '';
    return exportMarkdownOutline(this.controller.model.getDocument());
  }

  importMarkdownIntoCurrent(markdown: string): void {
    if (!this.controller) return;
    const nextDoc = importMarkdownOutline(markdown, this.controller.model.getDocument().layout);
    this.controller.replaceDocumentWithImport(nextDoc);
  }

  // --- 顶部居中精简图标工具栏 + 右侧竖排导航与可折叠样式抽屉 ---

  private buildTopToolbar(parent: HTMLElement): void {
    const bar = parent.createDiv({ cls: 'wmm-top-bar' });
    bar.addEventListener('mousedown', (e) => e.stopPropagation());

    // 撤销 / 重做
    this.undoBtn = this.createIconButton(bar, 'undo-2', '撤销 (Ctrl+Z)', () => {
      this.controller?.undo();
    });
    this.redoBtn = this.createIconButton(bar, 'redo-2', '重做 (Ctrl+Y)', () => {
      this.controller?.redo();
    });

    bar.createDiv({ cls: 'wmm-tool-sep' });

    // 节点结构操作
    this.createIconButton(bar, 'git-branch-plus', '添加子节点 (Tab)', () => {
      this.controller?.addChildToSelected(true);
    });
    this.createIconButton(bar, 'corner-down-right', '添加同级节点 (Enter)', () => {
      this.controller?.addSiblingToSelected(true);
    });
    this.detachBtn = this.createIconButton(bar, 'scissors', '断开父级连线（变为自由分支）', () => {
      if (this.controller?.selectedId) this.controller.detachNodeById(this.controller.selectedId);
    });
    this.deleteBtn = this.createIconButton(bar, 'trash-2', '删除选中节点 (Del)', () => {
      if (this.controller?.selectedId) this.controller.deleteNodeById(this.controller.selectedId);
    });

    bar.createDiv({ cls: 'wmm-tool-sep' });

    // 富媒体与双链
    this.createIconButton(bar, 'image-plus', '插入图片（本地 / Vault / Ctrl+V）', (ev) => {
      this.showInsertMediaMenu(ev);
    });
    this.createIconButton(bar, 'paperclip', '关联 Vault 笔记 / PDF / 附件', () => {
      const targetId = this.controller?.selectedId ?? null;
      const allFiles = this.app.vault.getFiles();
      new VaultFileSuggestModal(this.app, allFiles, '搜索笔记、PDF 或任意附件...', (file) => {
        this.attachVaultLinkToNode(file, targetId);
      }).open();
    });

    bar.createDiv({ cls: 'wmm-tool-sep' });

    // 视角与导入导出
    this.createIconButton(bar, 'maximize-2', '自适应视角 (Ctrl+0)', () => {
      this.controller?.fitView(false);
    });
    this.createIconButton(bar, 'file-input', '导入（XMind / OPML / FreeMind / Markdown）', (ev) => {
      this.showImportMenu(ev);
    });
    this.createIconButton(bar, 'file-output', '导出（高清 PNG / Markdown / OPML）', (ev) => {
      this.showExportMenu(ev);
    });
  }

  private buildRightInspector(parent: HTMLElement): void {
    // 1. 右侧竖排悬浮导航栏（参考简洁样式面板，展开抽屉时平滑左移贴靠）
    const rail = parent.createDiv({ cls: 'wmm-rail' });
    rail.addEventListener('mousedown', (e) => e.stopPropagation());
    this.railEl = rail;

    const tabs: Array<{ id: 'node' | 'style' | 'theme' | 'layout' | 'fx'; icon: string; tip: string }> = [
      { id: 'node', icon: 'palette', tip: '节点样式' },
      { id: 'style', icon: 'paintbrush', tip: '基础样式' },
      { id: 'theme', icon: 'shirt', tip: '配色主题' },
      { id: 'layout', icon: 'network', tip: '结构布局' },
      { id: 'fx', icon: 'sparkles', tip: '交互特效' },
    ];
    this.railBtns.clear();
    for (const t of tabs) {
      const btn = this.createIconButton(rail, t.icon, t.tip, () => {
        this.toggleDrawerTab(t.id);
      });
      this.railBtns.set(t.id, btn);
    }

    // 2. 右侧可折叠样式抽屉
    const drawer = parent.createDiv({ cls: 'wmm-drawer' });
    drawer.addEventListener('mousedown', (e) => e.stopPropagation());
    drawer.addEventListener('wheel', (e) => e.stopPropagation());
    this.drawerEl = drawer;

    const header = drawer.createDiv({ cls: 'wmm-drawer-header' });
    this.drawerTitleEl = header.createDiv({ cls: 'wmm-drawer-title', text: '基础样式' });
    this.createIconButton(header, 'x', '收起面板', () => {
      this.setDrawerTab(null);
    });

    this.drawerBodyEl = drawer.createDiv({ cls: 'wmm-drawer-body' });
  }

  private toggleDrawerTab(tab: 'node' | 'style' | 'theme' | 'layout' | 'fx'): void {
    this.setDrawerTab(this.activeDrawerTab === tab ? null : tab);
  }

  private setDrawerTab(tab: 'node' | 'style' | 'theme' | 'layout' | 'fx' | null): void {
    this.activeDrawerTab = tab;
    const isOpen = tab !== null;
    this.drawerEl?.toggleClass('is-open', isOpen);
    this.railEl?.toggleClass('is-shifted', isOpen);
    for (const [id, btn] of this.railBtns.entries()) {
      btn.toggleClass('is-active', id === tab);
    }
    if (isOpen) {
      this.renderDrawerContent();
    }
  }

  private renderDrawerContent(): void {
    if (!this.drawerBodyEl || !this.drawerTitleEl || !this.activeDrawerTab) return;
    this.drawerBodyEl.empty();

    if (this.activeDrawerTab === 'node') {
      this.drawerTitleEl.setText('节点样式');
      this.renderNodeStyleTab(this.drawerBodyEl);
    } else if (this.activeDrawerTab === 'style') {
      this.drawerTitleEl.setText('基础样式');
      this.renderBaseStyleTab(this.drawerBodyEl);
    } else if (this.activeDrawerTab === 'theme') {
      this.drawerTitleEl.setText('配色主题');
      this.renderThemeTab(this.drawerBodyEl);
    } else if (this.activeDrawerTab === 'layout') {
      this.drawerTitleEl.setText('结构布局');
      this.renderLayoutTab(this.drawerBodyEl);
    } else {
      this.drawerTitleEl.setText('交互特效');
      this.renderFxTab(this.drawerBodyEl);
    }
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
      if (opt.hex) {
        btn.style.backgroundColor = opt.hex;
      } else {
        btn.addClass('is-default');
      }
      if (opt.hex.toLowerCase() === normCur) {
        btn.addClass('is-active');
      }
      btn.addEventListener('click', () => onPick(opt.hex));
    }

    // 自定义取色器按钮
    const customWrap = grid.createEl('label', { cls: 'wmm-swatch-custom' });
    customWrap.setAttr('aria-label', '自定义颜色');
    const picker = customWrap.createEl('input', { type: 'color' });
    picker.value = /^#[0-9a-f]{6}$/i.test(currentHex) ? currentHex : fallbackPickerHex;
    picker.addEventListener('input', () => onPick(picker.value));
  }

  private renderNodeStyleTab(body: HTMLElement): void {
    const selectedId = this.controller?.selectedId ?? null;
    const node = selectedId ? this.controller?.model.getNode(selectedId) : undefined;

    if (!node || !selectedId) {
      body.createDiv({
        cls: 'wmm-drawer-empty',
        text: '请先选中节点',
      });
      return;
    }

    const badge = body.createDiv({ cls: 'wmm-selected-badge' });
    badge.createSpan({ cls: 'wmm-selected-tag', text: '节点' });
    badge.createSpan({ cls: 'wmm-selected-name', text: node.text.trim() || '图片卡片' });

    const fillSec = body.createDiv({ cls: 'wmm-pop-section' });
    fillSec.createDiv({ cls: 'wmm-pop-label', text: '填充色' });
    this.renderColorGrid(
      fillSec,
      NODE_COLOR_PALETTE,
      node.color || '',
      (hex) => {
        this.controller?.setNodeColor(selectedId, hex);
        this.renderDrawerContent();
      },
      '#4f7df3',
    );

    const textSec = body.createDiv({ cls: 'wmm-pop-section' });
    textSec.createDiv({ cls: 'wmm-pop-label', text: '文字色' });
    const textPalette: PaletteColorOption[] = [
      { id: '', label: '自动', hex: '' },
      { id: '#1e293b', label: '深墨', hex: '#1e293b' },
      { id: '#ffffff', label: '纯白', hex: '#ffffff' },
      { id: '#ef4444', label: '绯红', hex: '#ef4444' },
      { id: '#f59e0b', label: '琥珀', hex: '#f59e0b' },
      { id: '#10b981', label: '翠绿', hex: '#10b981' },
      { id: '#3b82f6', label: '海蓝', hex: '#3b82f6' },
      { id: '#8b5cf6', label: '紫罗兰', hex: '#8b5cf6' },
    ];
    this.renderColorGrid(
      textSec,
      textPalette,
      node.textColor || '',
      (hex) => {
        this.controller?.setNodeTextColor(selectedId, hex);
        this.renderDrawerContent();
      },
      '#1e293b',
    );

    body.createDiv({ cls: 'wmm-pop-divider' });

    const quick = body.createDiv({ cls: 'wmm-pop-actions' });
    this.createPopoverActionBtn(quick, 'pencil', '编辑文字', () => {
      this.controller?.openInlineEditFor(selectedId);
    });
    this.createPopoverActionBtn(quick, 'image-plus', node.image ? '更换图片' : '插入图片', () => {
      this.pickLocalFiles('image/*', (files) => {
        void this.attachExternalImageFile(files[0], selectedId);
      });
    });
    if (node.image?.path) {
      this.createPopoverActionBtn(quick, 'image-off', '移除图片', () => {
        this.controller?.setNodeImage(selectedId, undefined);
        this.renderDrawerContent();
      });
    }
    if (node.parentId) {
      this.createPopoverActionBtn(quick, 'scissors', '断开连线', () => {
        this.controller?.detachNodeById(selectedId);
        this.renderDrawerContent();
      });
    }
  }

  private renderBaseStyleTab(body: HTMLElement): void {
    const s = this.plugin.settings;

    // 1. 背景纹理与颜色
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
    bgColorSec.createDiv({ cls: 'wmm-pop-label', text: '背景颜色' });
    this.renderColorGrid(
      bgColorSec,
      CANVAS_BG_PALETTE,
      s.canvasBgColor || '',
      (hex) => {
        this.plugin.settings.canvasBgColor = hex;
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      },
      '#faf8f3',
    );

    const rootSec = body.createDiv({ cls: 'wmm-pop-section' });
    rootSec.createDiv({ cls: 'wmm-pop-label', text: '中心主题色' });
    this.renderColorGrid(
      rootSec,
      NODE_COLOR_PALETTE,
      s.rootColor || '',
      (hex) => {
        this.plugin.settings.rootColor = hex;
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      },
      '#1f2937',
    );

    body.createDiv({ cls: 'wmm-pop-divider' });

    // 2. 连线风格 / 粗细 / 彩虹开关 / 统一颜色
    const edgeSec = body.createDiv({ cls: 'wmm-pop-section' });
    edgeSec.createDiv({ cls: 'wmm-pop-label', text: '连线风格' });
    const edgeSeg = edgeSec.createDiv({ cls: 'wmm-pop-seg' });
    for (const item of [
      { id: 'bezier' as const, label: '曲线' },
      { id: 'orthogonal' as const, label: '折线' },
      { id: 'straight' as const, label: '直线' },
    ]) {
      const btn = edgeSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: item.label });
      btn.setAttr('type', 'button');
      btn.toggleClass('is-active', s.edgeStyle === item.id);
      btn.addEventListener('click', () => {
        this.plugin.settings.edgeStyle = item.id;
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      });
    }

    const widthSec = body.createDiv({ cls: 'wmm-pop-section' });
    widthSec.createDiv({ cls: 'wmm-pop-label', text: '连线粗细' });
    const widthSeg = widthSec.createDiv({ cls: 'wmm-pop-seg' });
    for (const item of [
      { val: 1.6, label: '细' },
      { val: 2.2, label: '标准' },
      { val: 3.1, label: '粗' },
    ]) {
      const btn = widthSeg.createEl('button', { cls: 'wmm-pop-seg-btn', text: item.label });
      btn.setAttr('type', 'button');
      btn.toggleClass('is-active', Math.abs((s.edgeWidth || 2.2) - item.val) < 0.25);
      btn.addEventListener('click', () => {
        this.plugin.settings.edgeWidth = item.val;
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      });
    }

    this.createToggleRow(body, '彩虹线条', s.rainbowEdges, (checked) => {
      this.plugin.settings.rainbowEdges = checked;
      void this.plugin.saveSettings();
      this.renderDrawerContent();
    });

    if (!s.rainbowEdges) {
      const edgeColorSec = body.createDiv({ cls: 'wmm-pop-section' });
      edgeColorSec.createDiv({ cls: 'wmm-pop-label', text: '连线颜色' });
      this.renderColorGrid(
        edgeColorSec,
        NODE_COLOR_PALETTE.filter((p) => p.hex),
        s.edgeColor || '#64748b',
        (hex) => {
          this.plugin.settings.edgeColor = hex || '#64748b';
          void this.plugin.saveSettings();
          this.renderDrawerContent();
        },
        '#64748b',
      );
    }

    body.createDiv({ cls: 'wmm-pop-divider' });

    const resetStyleBtn = body.createEl('button', {
      cls: 'wmm-pop-reset-btn',
      text: '恢复默认',
    });
    resetStyleBtn.setAttr('type', 'button');
    resetStyleBtn.addEventListener('click', () => {
      this.plugin.settings.themePresetId = DEFAULT_MINDMAP_SETTINGS.themePresetId;
      this.plugin.settings.backgroundGrid = DEFAULT_MINDMAP_SETTINGS.backgroundGrid;
      this.plugin.settings.canvasBgColor = DEFAULT_MINDMAP_SETTINGS.canvasBgColor;
      this.plugin.settings.rootColor = DEFAULT_MINDMAP_SETTINGS.rootColor;
      this.plugin.settings.edgeStyle = DEFAULT_MINDMAP_SETTINGS.edgeStyle;
      this.plugin.settings.rainbowEdges = DEFAULT_MINDMAP_SETTINGS.rainbowEdges;
      this.plugin.settings.edgeColor = DEFAULT_MINDMAP_SETTINGS.edgeColor;
      this.plugin.settings.edgeWidth = DEFAULT_MINDMAP_SETTINGS.edgeWidth;
      void this.plugin.saveSettings();
      this.renderDrawerContent();
      new Notice('已恢复默认样式');
    });
  }

  private renderThemePreviewSvg(parent: HTMLElement, preset: MindMapThemePreset): void {
    const svg = parent.createSvg('svg', {
      cls: 'wmm-theme-svg',
      attr: { viewBox: '0 0 210 72', fill: 'none' },
    });

    const c0 = preset.branchColors[0] || preset.previewLine;
    const c1 = preset.branchColors[1] || c0;
    const c2 = preset.branchColors[2] || c0;
    const textInk = preset.previewDark ? '#e5e7eb' : '#334155';
    const subFill = preset.previewDark ? '#1d2230' : '#ffffff';

    // 主连线与子连线曲线
    svg.createSvg('path', {
      attr: {
        d: 'M 74 36 C 88 36, 90 36, 102 36',
        stroke: c0,
        'stroke-width': '1.8',
        'stroke-linecap': 'round',
      },
    });
    svg.createSvg('path', {
      attr: {
        d: 'M 150 36 C 162 36, 162 20, 174 20',
        stroke: c1,
        'stroke-width': '1.5',
        'stroke-linecap': 'round',
      },
    });
    svg.createSvg('path', {
      attr: {
        d: 'M 150 36 C 162 36, 162 52, 174 52',
        stroke: c2,
        'stroke-width': '1.5',
        'stroke-linecap': 'round',
      },
    });

    // 根节点胶囊
    svg.createSvg('rect', {
      attr: { x: '16', y: '23', width: '58', height: '26', rx: '7', fill: preset.previewRoot },
    });
    const rootLbl = svg.createSvg('text', {
      attr: {
        x: '45',
        y: '39.5',
        fill: '#ffffff',
        'font-size': '10',
        'font-weight': '600',
        'text-anchor': 'middle',
      },
    });
    rootLbl.textContent = '中心主题';

    // 一级分支
    svg.createSvg('rect', {
      attr: {
        x: '102',
        y: '26',
        width: '48',
        height: '20',
        rx: '5',
        fill: preset.previewBranchBg,
        stroke: c0,
        'stroke-width': '1.2',
      },
    });
    const brLbl = svg.createSvg('text', {
      attr: {
        x: '126',
        y: '39',
        fill: textInk,
        'font-size': '9',
        'font-weight': '500',
        'text-anchor': 'middle',
      },
    });
    brLbl.textContent = '分支';

    // 两个子叶节点
    for (const [y, col] of [
      [12, c1],
      [44, c2],
    ] as const) {
      svg.createSvg('rect', {
        attr: {
          x: '174',
          y: String(y),
          width: '24',
          height: '16',
          rx: '4',
          fill: subFill,
          stroke: col,
          'stroke-width': '1',
        },
      });
    }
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
      footer.toggleClass('is-dark', Boolean(preset.previewDark));
      footer.createSpan({ cls: 'wmm-theme-card-name', text: preset.name });
      const dots = footer.createDiv({ cls: 'wmm-theme-card-dots' });
      preset.branchColors.slice(0, 4).forEach((hex) => {
        const d = dots.createSpan({ cls: 'wmm-theme-dot' });
        d.style.backgroundColor = hex;
      });

      card.addEventListener('click', () => {
        this.plugin.settings.themePresetId = preset.id;
        this.plugin.settings.canvasBgColor = preset.canvasBgColor;
        this.plugin.settings.rootColor = preset.rootColor;
        this.plugin.settings.rainbowEdges = preset.rainbowEdges;
        this.plugin.settings.edgeColor = preset.edgeColor;
        void this.plugin.saveSettings();
        this.renderDrawerContent();
      });
    }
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

    const flip = (): void => {
      const next = !toggle.hasClass('is-enabled');
      toggle.toggleClass('is-enabled', next);
      onChange(next);
    };
    row.addEventListener('click', flip);
  }

  private renderLayoutSvg(parent: HTMLElement, layout: LayoutDirection): void {
    const svg = parent.createSvg('svg', {
      cls: 'wmm-layout-svg',
      attr: { viewBox: '0 0 108 58', fill: 'none' },
    });

    const addLine = (d: string): void => {
      svg.createSvg('path', {
        cls: 'wmm-svg-edge',
        attr: { d, 'stroke-width': '1.25', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
      });
    };
    const addRoot = (x: number, y: number, w: number, h: number): void => {
      svg.createSvg('rect', {
        cls: 'wmm-svg-root',
        attr: { x: String(x), y: String(y), width: String(w), height: String(h), rx: '3' },
      });
    };
    const addNode = (x: number, y: number, w: number, h: number): void => {
      svg.createSvg('rect', {
        cls: 'wmm-svg-node',
        attr: { x: String(x), y: String(y), width: String(w), height: String(h), rx: '2' },
      });
    };

    if (layout === 'both') {
      addLine('M 42 29 H 33 V 15 H 27 M 33 29 V 43 H 27');
      addLine('M 66 29 H 75 V 15 H 81 M 75 29 V 43 H 81');
      addRoot(42, 22, 24, 14);
      addNode(9, 10, 18, 9);
      addNode(9, 39, 18, 9);
      addNode(81, 10, 18, 9);
      addNode(81, 39, 18, 9);
    } else if (layout === 'right') {
      addLine('M 36 29 H 53 M 53 12 V 46 M 53 12 H 70 M 53 29 H 70 M 53 46 H 70');
      addRoot(12, 22, 24, 14);
      addNode(70, 8, 22, 9);
      addNode(70, 24.5, 22, 9);
      addNode(70, 41, 22, 9);
    } else if (layout === 'left') {
      addLine('M 72 29 H 55 M 55 12 V 46 M 55 12 H 38 M 55 29 H 38 M 55 46 H 38');
      addRoot(72, 22, 24, 14);
      addNode(16, 8, 22, 9);
      addNode(16, 24.5, 22, 9);
      addNode(16, 41, 22, 9);
    } else if (layout === 'down') {
      addLine('M 54 18 V 25 M 31 25 H 77 M 31 25 V 30 M 77 25 V 30');
      addLine('M 31 39 V 43 M 20 43 H 42 M 20 43 V 46 M 42 43 V 46');
      addLine('M 77 39 V 43 M 66 43 H 88 M 66 43 V 46 M 88 43 V 46');
      addRoot(41, 6, 26, 12);
      addNode(20, 30, 22, 9);
      addNode(66, 30, 22, 9);
      addNode(12, 46, 16, 7);
      addNode(34, 46, 16, 7);
      addNode(58, 46, 16, 7);
      addNode(80, 46, 16, 7);
    } else if (layout === 'catalog') {
      addLine('M 54 18 V 24 M 22 24 H 86 M 22 24 V 28 M 54 24 V 28 M 86 24 V 28');
      addLine('M 48 37 V 50 H 54 M 48 43 H 54');
      addRoot(41, 6, 26, 12);
      addNode(12, 28, 20, 9);
      addNode(44, 28, 20, 9);
      addNode(76, 28, 20, 9);
      addNode(54, 40, 14, 6);
      addNode(54, 48, 14, 6);
    } else if (layout === 'timeline-down') {
      addLine('M 28 19 H 96');
      addLine('M 42 24 V 49 H 47 M 42 38 H 47');
      addLine('M 72 24 V 49 H 77 M 72 38 H 77');
      addRoot(8, 12, 20, 14);
      addNode(36, 14.5, 18, 9);
      addNode(66, 14.5, 18, 9);
      addNode(47, 34, 15, 6);
      addNode(47, 45, 15, 6);
      addNode(77, 34, 15, 6);
      addNode(77, 45, 15, 6);
    } else if (layout === 'timeline') {
      addLine('M 28 29 H 96');
      addLine('M 42 34 V 49 H 47 M 42 42 H 47');
      addLine('M 70 24 V 10 H 75 M 70 17 H 75');
      addRoot(8, 22, 20, 14);
      addNode(36, 24.5, 18, 9);
      addNode(64, 24.5, 18, 9);
      addNode(47, 39, 15, 6);
      addNode(47, 47, 15, 6);
      addNode(75, 7, 15, 6);
      addNode(75, 15, 15, 6);
    } else if (layout === 'timeline-v-right') {
      addLine('M 36 16 V 50');
      addLine('M 45 27 H 64 M 56 22 V 32 M 56 22 H 64 M 56 32 H 64');
      addLine('M 45 45 H 64 M 56 41 V 49 M 56 41 H 64 M 56 49 H 64');
      addRoot(24, 5, 24, 11);
      addNode(27, 23, 18, 8);
      addNode(27, 41, 18, 8);
      addNode(64, 19, 16, 6);
      addNode(64, 29, 16, 6);
      addNode(64, 38, 16, 6);
      addNode(64, 46, 16, 6);
    } else if (layout === 'timeline-v') {
      addLine('M 54 16 V 50');
      addLine('M 63 27 H 76 M 70 22 V 32 M 70 22 H 76 M 70 32 H 76');
      addLine('M 45 44 H 32 M 38 39 V 49 M 38 39 H 32 M 38 49 H 32');
      addRoot(42, 5, 24, 11);
      addNode(45, 23, 18, 8);
      addNode(45, 40, 18, 8);
      addNode(76, 19, 16, 6);
      addNode(76, 29, 16, 6);
      addNode(16, 36, 16, 6);
      addNode(16, 46, 16, 6);
    } else if (layout === 'fishbone') {
      addLine('M 30 29 H 96');
      addLine('M 48 29 L 58 14 H 70 M 68 29 L 78 44 H 90 M 78 29 L 88 14 H 96');
      addRoot(8, 22, 22, 14);
      addNode(50, 8, 18, 8);
      addNode(70, 42, 18, 8);
      addNode(78, 8, 18, 8);
    } else if (layout === 'fishbone-left') {
      addLine('M 78 29 H 12');
      addLine('M 60 29 L 50 14 H 38 M 40 29 L 30 44 H 18 M 30 29 L 20 14 H 12');
      addRoot(78, 22, 22, 14);
      addNode(40, 8, 18, 8);
      addNode(20, 42, 18, 8);
      addNode(12, 8, 18, 8);
    } else if (layout === 'tree-table') {
      addRoot(22, 10, 18, 38);
      addNode(44, 10, 18, 17);
      addNode(44, 31, 18, 17);
      addNode(66, 10, 20, 7);
      addNode(66, 20, 20, 7);
      addNode(66, 31, 20, 7);
      addNode(66, 41, 20, 7);
    }
  }

  private renderLayoutTab(body: HTMLElement): void {
    const activeLayout = this.controller?.model.getDocument().layout ?? 'both';

    const groups: Array<{
      title: string;
      items: Array<{ id: LayoutDirection; label: string }>;
    }> = [
      {
        title: '思维导图',
        items: [{ id: 'both', label: '双向导图' }],
      },
      {
        title: '逻辑结构图',
        items: [
          { id: 'right', label: '向右逻辑' },
          { id: 'left', label: '向左逻辑' },
        ],
      },
      {
        title: '组织与目录',
        items: [
          { id: 'down', label: '组织架构' },
          { id: 'catalog', label: '目录组织' },
        ],
      },
      {
        title: '时间轴',
        items: [
          { id: 'timeline-down', label: '横向向下' },
          { id: 'timeline', label: '横向交替' },
          { id: 'timeline-v-right', label: '纵向向右' },
          { id: 'timeline-v', label: '纵向交替' },
        ],
      },
      {
        title: '鱼骨图',
        items: [
          { id: 'fishbone', label: '向右鱼骨' },
          { id: 'fishbone-left', label: '向左鱼骨' },
        ],
      },
      {
        title: '树形表格',
        items: [{ id: 'tree-table', label: '矩阵树表' }],
      },
    ];

    for (const group of groups) {
      const sec = body.createDiv({ cls: 'wmm-pop-section' });
      sec.createDiv({ cls: 'wmm-pop-label', text: group.title });
      const grid = sec.createDiv({ cls: 'wmm-layout-cards' });

      for (const item of group.items) {
        const card = grid.createEl('button', { cls: 'wmm-layout-card' });
        card.setAttr('type', 'button');
        card.setAttr('aria-label', item.label);
        card.toggleClass('is-active', activeLayout === item.id);
        this.renderLayoutSvg(card, item.id);
        card.createDiv({ cls: 'wmm-layout-card-label', text: item.label });
        card.addEventListener('click', () => {
          this.controller?.setLayout(item.id);
          this.renderDrawerContent();
        });
      }
    }

    body.createDiv({ cls: 'wmm-pop-divider' });

    this.createToggleRow(
      body,
      '折叠计数',
      this.plugin.settings.autoFoldIndicator,
      (checked) => {
        this.plugin.settings.autoFoldIndicator = checked;
        void this.plugin.saveSettings();
      },
    );
  }

  private renderFxTab(body: HTMLElement): void {
    const s = this.plugin.settings;
    const toggles: Array<{
      key: 'enableEffects' | 'enableSound' | 'enableRightClickCut' | 'enableShakeDetach';
      label: string;
    }> = [
      { key: 'enableEffects', label: '粒子特效' },
      { key: 'enableSound', label: '交互音效' },
      { key: 'enableRightClickCut', label: '右键划刀' },
      { key: 'enableShakeDetach', label: '抖动脱落' },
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
        this.controller?.previewShatterBurst(mode.id, 52);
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
        this.controller?.previewShatterBurst(mode.id, 34);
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
        this.controller?.previewEdgeGlow();
        this.renderDrawerContent();
      });
    }

    body.createDiv({ cls: 'wmm-pop-divider' });

    // 光刃颜色、刀芯颜色与光晕范围（全部归位到特效页）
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

    const resetBtn = body.createEl('button', {
      cls: 'wmm-pop-reset-btn',
      text: '恢复默认',
    });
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

  private syncToolbarState(): void {
    if (!this.controller) return;
    const selId = this.controller.selectedId;
    const selNode = selId ? this.controller.model.getNode(selId) : undefined;

    if (this.undoBtn) this.undoBtn.disabled = !this.controller.model.canUndo();
    if (this.redoBtn) this.redoBtn.disabled = !this.controller.model.canRedo();
    if (this.deleteBtn) this.deleteBtn.disabled = !selNode;
    if (this.detachBtn) this.detachBtn.disabled = !selNode?.parentId;

    if (this.activeDrawerTab === 'node' || this.activeDrawerTab === 'layout') {
      this.renderDrawerContent();
    }
  }

  // --- 行内编辑（Flex 居中容器 + 无边框透明 textarea，彻底消除双层边框与四边间距不均） ---

  private syncInlineEditorLayout(desc: InlineEditDescriptor): void {
    const wrap = this.inlineEditorWrapEl;
    const editor = this.inlineEditorEl;
    if (!wrap || !editor || this.editingNodeId !== desc.nodeId) return;
    this.inlineEditorDesc = desc;

    const { screenRect } = desc;
    const scale = this.controller?.camera.currentScale ?? 1;
    const borderW = Math.max(1.5, Math.min(3.5, 2 * scale));
    const haloW = Math.max(2.5, Math.min(5.5, 3.5 * scale));
    const innerPadX = Math.max(2, desc.padX - borderW);
    const innerPadY = Math.max(2, desc.padY - borderW);

    const measureCanvas = this.canvasEl?.getContext('2d') ?? null;
    const val = editor.value || ' ';
    const lines = val.split(/\r?\n/);
    let isMultiLine = lines.length > 1;
    let targetW = screenRect.w;

    if (measureCanvas) {
      measureCanvas.font = `${desc.fontWeight} ${desc.fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
      let longest = 0;
      for (const l of lines) {
        longest = Math.max(longest, measureCanvas.measureText(l).width);
      }
      const desiredW = longest + desc.padX * 2 + 2;
      if (desiredW > desc.maxWidth) isMultiLine = true;
      targetW = Math.max(screenRect.w, Math.min(desc.maxWidth, desiredW));
    }

    // 居中定位容器（宽随输入平滑双向微扩，视觉重心稳如磐石）
    const extraW = targetW - screenRect.w;
    const leftPx =
      !isMultiLine && desc.textAlign === 'center' ? screenRect.x - extraW / 2 : screenRect.x;

    wrap.style.left = `${leftPx.toFixed(2)}px`;
    wrap.style.top = `${screenRect.y.toFixed(2)}px`;
    wrap.style.width = `${targetW.toFixed(2)}px`;
    wrap.style.minHeight = `${screenRect.h.toFixed(2)}px`;
    wrap.style.padding = `${innerPadY.toFixed(2)}px ${innerPadX.toFixed(2)}px`;
    wrap.style.borderRadius = `${desc.borderRadius.toFixed(2)}px`;
    wrap.style.borderWidth = `${borderW.toFixed(2)}px`;
    wrap.style.backgroundColor = desc.bgColor;
    wrap.style.setProperty('--wmm-edit-accent', desc.accentColor);
    wrap.style.setProperty('--wmm-edit-halo', `${haloW.toFixed(2)}px`);

    editor.style.fontSize = `${desc.fontSize.toFixed(2)}px`;
    editor.style.lineHeight = `${desc.lineHeight.toFixed(2)}px`;
    editor.style.fontWeight = String(desc.fontWeight);
    editor.style.color = desc.textColor;
    editor.style.textAlign = !isMultiLine && desc.textAlign === 'center' ? 'center' : 'left';

    // 精确撑开内部透明 textarea 高度，再由外层 Flex 垂直水平绝对居中
    editor.style.height = '0px';
    const contentH = Math.max(Math.ceil(desc.lineHeight), editor.scrollHeight);
    editor.style.height = `${contentH}px`;
  }

  private openInlineEditor(desc: InlineEditDescriptor): void {
    this.closeInlineEditor(false);
    if (!this.stageEl) return;

    const { nodeId, currentText, initialChar } = desc;
    this.editingNodeId = nodeId;
    this.inlineEditorDesc = desc;
    this.inlineEditorOpenedAt = Date.now();

    const wrap = this.stageEl.createDiv({ cls: 'wmm-inline-wrap' });
    wrap.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      // 点击外层 padding 区域时保持焦点在输入框内，避免误触发 blur 关闭
      if (e.target === wrap) {
        e.preventDefault();
        editor.focus({ preventScroll: true });
      }
    });
    wrap.addEventListener('dblclick', (e) => e.stopPropagation());
    wrap.addEventListener(
      'wheel',
      (e) => {
        this.controller?.handleWheelEvent(e);
      },
      { passive: false },
    );

    const editor = wrap.createEl('textarea', { cls: 'wmm-inline-input' });
    editor.rows = 1;
    editor.value = initialChar && initialChar.length > 0 ? initialChar : currentText;

    editor.addEventListener('input', () => {
      if (this.inlineEditorDesc) this.syncInlineEditorLayout(this.inlineEditorDesc);
    });

    editor.addEventListener('keydown', (e) => {
      e.stopPropagation();
      // 中文 / 日文输入法候选词回车时不提前提交
      if (e.isComposing || e.keyCode === 229) return;

      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.closeInlineEditor(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeInlineEditor(false);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const id = this.editingNodeId;
        this.closeInlineEditor(true);
        if (id && this.controller) {
          this.controller.selectedId = id;
          this.controller.addChildToSelected(true);
        }
      }
    });

    editor.addEventListener('blur', () => {
      if (this.inlineEditorEl !== editor) return;
      // 防止刚双击弹出时浏览器焦点回弹瞬间关闭编辑器
      if (Date.now() - this.inlineEditorOpenedAt < 120) {
        window.requestAnimationFrame(() => {
          if (this.inlineEditorEl === editor) editor.focus({ preventScroll: true });
        });
        return;
      }
      this.closeInlineEditor(true);
    });

    this.inlineEditorWrapEl = wrap;
    this.inlineEditorEl = editor;
    this.syncInlineEditorLayout(desc);
    window.requestAnimationFrame(() => {
      if (this.inlineEditorEl !== editor) return;
      editor.focus({ preventScroll: true });
      if (this.stageEl) {
        this.stageEl.scrollLeft = 0;
        this.stageEl.scrollTop = 0;
      }
      if (initialChar && initialChar.length > 0) {
        editor.setSelectionRange(editor.value.length, editor.value.length);
      } else {
        editor.select();
      }
    });
  }

  private closeInlineEditor(commit: boolean): void {
    const wrap = this.inlineEditorWrapEl;
    const editor = this.inlineEditorEl;
    const nodeId = this.editingNodeId;
    this.inlineEditorWrapEl = null;
    this.inlineEditorEl = null;
    this.inlineEditorDesc = null;
    this.editingNodeId = null;

    if (!editor) {
      wrap?.remove();
      return;
    }
    const text = editor.value;
    wrap?.remove();

    if (this.controller && nodeId) {
      if (commit) {
        this.controller.commitInlineEdit(nodeId, text);
      } else {
        this.controller.setEditingNode(null);
      }
    }
    this.stageEl?.focus({ preventScroll: true });
    if (this.stageEl) {
      this.stageEl.scrollLeft = 0;
      this.stageEl.scrollTop = 0;
    }
  }

  // --- 粘贴图片 & 拖入图片/文件/导图 ---

  private bindMediaEvents(stage: HTMLElement): void {
    // 1. Ctrl+V 粘贴剪贴板图片（截图 / 复制的图片文件）
    stage.addEventListener('paste', (e: ClipboardEvent) => {
      if (this.inlineEditorEl) return;
      const items = e.clipboardData?.items;
      if (!items) return;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void this.attachExternalImageFile(file, this.controller?.selectedId ?? null);
            return;
          }
        }
      }
    });

    // 2. 拖入外部文件或 Obsidian 侧边栏文件
    stage.addEventListener('dragenter', (e: DragEvent) => {
      e.preventDefault();
      this.dragDepth += 1;
      this.dropOverlayEl?.addClass('is-visible');
    });

    stage.addEventListener('dragover', (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });

    stage.addEventListener('dragleave', (e: DragEvent) => {
      e.preventDefault();
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) {
        this.dropOverlayEl?.removeClass('is-visible');
      }
    });

    stage.addEventListener('drop', (e: DragEvent) => {
      e.preventDefault();
      this.dragDepth = 0;
      this.dropOverlayEl?.removeClass('is-visible');
      void this.handleDropEvent(e);
    });
  }

  private async handleDropEvent(e: DragEvent): Promise<void> {
    if (!this.controller) return;
    const hitNodeId = this.controller.hitTestNodeAtClient(e.clientX, e.clientY);
    const dropWorld = this.controller.getWorldPosFromClient(e.clientX, e.clientY);

    // 情况 1：从操作系统文件夹拖入文件
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const ext = (file.name.split('.').pop() || '').toLowerCase();

        if (IMAGE_EXTENSIONS.has(ext) || file.type.startsWith('image/')) {
          await this.attachExternalImageFile(
            file,
            hitNodeId,
            hitNodeId ? undefined : new Vec2(dropWorld.x + i * 40, dropWorld.y + i * 40),
          );
          continue;
        }

        if (ext === 'xmind' || ext === 'opml' || ext === 'mm' || ext === 'md') {
          await this.importExternalMindMapFile(file);
          return;
        }

        // PDF 或其他附件：保存到 Assets/Attachments/ 并挂载到节点
        await this.attachExternalOtherFile(file, hitNodeId, dropWorld);
      }
      return;
    }

    // 情况 2：从 Obsidian 左侧文件树拖入 Vault 内文件
    const rawUri = e.dataTransfer?.getData('text/plain') || '';
    const vaultFile = this.resolveDroppedVaultFile(rawUri);
    if (vaultFile) {
      const ext = vaultFile.extension.toLowerCase();
      if (IMAGE_EXTENSIONS.has(ext)) {
        this.attachVaultImageToNode(vaultFile, hitNodeId, dropWorld);
      } else {
        this.attachVaultLinkToNode(vaultFile, hitNodeId, dropWorld);
      }
    }
  }

  private resolveDroppedVaultFile(raw: string): TFile | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    // 1. obsidian://open?vault=...&file=...
    if (trimmed.startsWith('obsidian://')) {
      try {
        const u = new URL(trimmed);
        const fileParam = u.searchParams.get('file');
        if (fileParam) {
          const decoded = decodeURIComponent(fileParam);
          const direct = this.app.vault.getAbstractFileByPath(decoded);
          if (direct instanceof TFile) return direct;
          const withMd = this.app.vault.getAbstractFileByPath(`${decoded}.md`);
          if (withMd instanceof TFile) return withMd;
          const byLink = this.app.metadataCache.getFirstLinkpathDest(decoded, this.file?.path || '');
          if (byLink) return byLink;
        }
      } catch {
        // ignore
      }
    }

    // 2. [[笔记名]] 或 相对路径
    const linkClean = trimmed.replace(/^!?\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/, '$1').trim();
    const direct = this.app.vault.getAbstractFileByPath(linkClean);
    if (direct instanceof TFile) return direct;
    return this.app.metadataCache.getFirstLinkpathDest(linkClean, this.file?.path || '');
  }

  private async ensureFolder(folderPath: string): Promise<void> {
    const parts = folderPath.split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(cur)) {
        await this.app.vault.createFolder(cur);
      }
    }
  }

  private async saveBinaryToVaultAttachments(
    data: ArrayBuffer,
    ext: string,
    subFolder?: string,
  ): Promise<TFile> {
    const { ym, stamp } = formatAttachmentTimestamp();
    const folder = subFolder ? `Assets/Attachments/${subFolder}` : `Assets/Attachments/${ym}`;
    await this.ensureFolder(folder);
    const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png';
    const filePath = `${folder}/${stamp}.${cleanExt}`;
    return this.app.vault.createBinary(filePath, data);
  }

  private async attachExternalImageFile(
    file: File,
    targetNodeId: string | null,
    createAtWorld?: Vec2,
  ): Promise<void> {
    if (!this.controller) return;
    try {
      const buf = await file.arrayBuffer();
      const extFromName = file.name.includes('.') ? file.name.split('.').pop() || 'png' : '';
      const extFromMime = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
      const saved = await this.saveBinaryToVaultAttachments(buf, extFromName || extFromMime);

      if (targetNodeId) {
        this.controller.setNodeImage(targetNodeId, { path: saved.path, width: 240, height: 150 });
        new Notice(`已将图片保存到 ${saved.path}`);
      } else {
        const pos = createAtWorld ?? this.controller.camera.location.clone();
        // 纯图片卡片不强塞“图片节点”丑标题，双击可随时补注说明
        const created = this.controller.model.addFloatingRoot(pos.x, pos.y, '');
        this.controller.model.setImage(created.id, { path: saved.path, width: 240, height: 150 }, false);
        this.controller.selectedId = created.id;
        this.controller.recomputeLayout(false);
        this.currentSerialized = serializeDocument(this.controller.model.getDocument());
        this.ignoreNextSetData = true;
        this.requestSave();
        new Notice(`已插入图片卡片并保存到 ${saved.path}`);
      }
    } catch (err) {
      new Notice(`保存图片失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async attachExternalOtherFile(
    file: File,
    targetNodeId: string | null,
    dropWorld: Vec2,
  ): Promise<void> {
    if (!this.controller) return;
    try {
      const buf = await file.arrayBuffer();
      const ext = (file.name.split('.').pop() || 'bin').toLowerCase();
      const sub = ext === 'pdf' ? 'PDF' : undefined;
      const saved = await this.saveBinaryToVaultAttachments(buf, ext, sub);
      this.attachVaultLinkToNode(saved, targetNodeId, dropWorld, file.name);
      new Notice(`已将附件保存到 ${saved.path}`);
    } catch (err) {
      new Notice(`保存附件失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private attachVaultImageToNode(file: TFile, targetNodeId: string | null, worldPos?: Vec2): void {
    if (!this.controller) return;
    if (targetNodeId) {
      this.controller.setNodeImage(targetNodeId, { path: file.path, width: 240, height: 150 });
    } else {
      const pos = worldPos ?? this.controller.camera.location.clone();
      const created = this.controller.model.addFloatingRoot(pos.x, pos.y, '');
      this.controller.model.setImage(created.id, { path: file.path, width: 240, height: 150 }, false);
      this.controller.selectedId = created.id;
      this.controller.recomputeLayout(false);
      this.currentSerialized = serializeDocument(this.controller.model.getDocument());
      this.ignoreNextSetData = true;
      this.requestSave();
    }
  }

  private attachVaultLinkToNode(
    file: TFile,
    targetNodeId: string | null,
    worldPos?: Vec2,
    displayTitle?: string,
  ): void {
    if (!this.controller) return;
    const linkTarget = file.extension === 'md' ? file.basename : file.path;
    if (targetNodeId) {
      this.controller.setNodeNoteLink(targetNodeId, linkTarget);
    } else {
      const pos = worldPos ?? this.controller.camera.location.clone();
      const created = this.controller.model.addFloatingRoot(pos.x, pos.y, displayTitle || file.basename);
      this.controller.model.setNoteLink(created.id, linkTarget);
      this.controller.selectedId = created.id;
      this.controller.recomputeLayout(false);
      this.currentSerialized = serializeDocument(this.controller.model.getDocument());
      this.ignoreNextSetData = true;
      this.requestSave();
    }
  }

  private resolveVaultImageUrl(imagePath: string): string | null {
    const clean = imagePath.replace(/^\[\[|\]\]$/g, '').trim();
    if (!clean) return null;
    if (/^https?:\/\//i.test(clean)) return clean;

    const direct = this.app.vault.getAbstractFileByPath(clean);
    if (direct instanceof TFile) {
      return this.app.vault.getResourcePath(direct);
    }
    const resolved = this.app.metadataCache.getFirstLinkpathDest(clean, this.file?.path || '');
    if (resolved) {
      return this.app.vault.getResourcePath(resolved);
    }
    return null;
  }

  // --- 图片原图灯箱预览 ---

  private openImageLightbox(imagePath: string): void {
    this.closeImageLightbox();
    if (!this.stageEl) return;
    const url = this.resolveVaultImageUrl(imagePath);
    if (!url) {
      new Notice(`找不到图片：${imagePath}`);
      return;
    }

    const overlay = this.stageEl.createDiv({ cls: 'wmm-lightbox' });
    const img = overlay.createEl('img', { cls: 'wmm-lightbox-img' });
    img.setAttr('src', url);
    img.setAttr('alt', imagePath);
    overlay.createDiv({ cls: 'wmm-lightbox-caption', text: imagePath });

    overlay.addEventListener('click', () => this.closeImageLightbox());
    this.lightboxEl = overlay;
  }

  private closeImageLightbox(): void {
    if (this.lightboxEl) {
      this.lightboxEl.remove();
      this.lightboxEl = null;
    }
  }

  // --- 菜单：插入图片 / 导入 / 导出 / 右键菜单 ---

  private pickLocalFiles(accept: string, onSelect: (files: FileList) => void): void {
    const input = this.contentEl.ownerDocument.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => {
      if (input.files && input.files.length > 0) {
        onSelect(input.files);
      }
    });
    input.click();
  }

  private showInsertMediaMenu(ev: MouseEvent): void {
    const targetId = this.controller?.selectedId ?? null;
    const menu = new Menu();

    menu.addItem((item) =>
      item
        .setTitle('本地图片')
        .setIcon('upload')
        .onClick(() => {
          this.pickLocalFiles('image/*', (files) => {
            void this.attachExternalImageFile(files[0], targetId);
          });
        }),
    );

    menu.addItem((item) =>
      item
        .setTitle('库内图片')
        .setIcon('image')
        .onClick(() => {
          const imgs = this.app.vault
            .getFiles()
            .filter((f) => IMAGE_EXTENSIONS.has(f.extension.toLowerCase()));
          new VaultFileSuggestModal(this.app, imgs, '选择图片...', (file) => {
            this.attachVaultImageToNode(file, targetId);
          }).open();
        }),
    );

    menu.addItem((item) =>
      item
        .setTitle('关联文件')
        .setIcon('paperclip')
        .onClick(() => {
          const allFiles = this.app.vault.getFiles();
          new VaultFileSuggestModal(this.app, allFiles, '选择笔记或附件...', (file) => {
            this.attachVaultLinkToNode(file, targetId);
          }).open();
        }),
    );

    menu.showAtMouseEvent(ev);
  }

  private showImportMenu(ev: MouseEvent): void {
    const menu = new Menu();

    menu.addItem((item) =>
      item
        .setTitle('导入本地文件')
        .setIcon('folder-open')
        .onClick(() => {
          this.pickLocalFiles('.xmind,.opml,.mm,.md,.txt', (files) => {
            void this.importExternalMindMapFile(files[0]);
          });
        }),
    );

    menu.addItem((item) =>
      item
        .setTitle('从笔记导入')
        .setIcon('file-text')
        .onClick(() => {
          const mds = this.app.vault.getMarkdownFiles();
          new VaultFileSuggestModal(this.app, mds, '选择 Markdown 笔记...', (file) => {
            void this.importVaultMarkdownFile(file);
          }).open();
        }),
    );

    menu.addItem((item) =>
      item
        .setTitle('从剪贴板导入')
        .setIcon('clipboard-paste')
        .onClick(() => void this.importMarkdownFromClipboard()),
    );

    menu.showAtMouseEvent(ev);
  }

  private showExportMenu(ev: MouseEvent): void {
    const menu = new Menu();

    if (this.file) {
      const targetFile = this.file;
      menu.addItem((item) =>
        item
          .setTitle('复制嵌入代码块')
          .setIcon('code-2')
          .onClick(() => void this.plugin.copyEmbedBlockForFile(targetFile)),
      );
      menu.addSeparator();
    }

    menu.addItem((item) =>
      item
        .setTitle('导出 PNG 到附件库')
        .setIcon('image-down')
        .onClick(() => void this.exportPngToVault()),
    );

    menu.addItem((item) =>
      item
        .setTitle('下载 PNG')
        .setIcon('download')
        .onClick(() => this.downloadPngLocal()),
    );

    menu.addSeparator();

    menu.addItem((item) =>
      item
        .setTitle('复制 Markdown')
        .setIcon('copy')
        .onClick(() => void this.copyMarkdownOutline()),
    );

    menu.addItem((item) =>
      item
        .setTitle('导出 Markdown 笔记')
        .setIcon('file-plus')
        .onClick(() => void this.exportMarkdownNoteFile()),
    );

    menu.addItem((item) =>
      item
        .setTitle('下载 OPML')
        .setIcon('share')
        .onClick(() => this.downloadOpmlLocal()),
    );

    menu.showAtMouseEvent(ev);
  }

  private async importExternalMindMapFile(file: File): Promise<void> {
    if (!this.controller) return;
    try {
      const buf = await file.arrayBuffer();
      const doc = await importMindMapFromFileData(
        file.name,
        buf,
        this.controller.model.getDocument().layout,
      );
      this.controller.replaceDocumentWithImport(doc);
      new Notice(`已导入 ${file.name}（按 Ctrl+Z 可撤销）`);
    } catch (err) {
      new Notice(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async importVaultMarkdownFile(file: TFile): Promise<void> {
    if (!this.controller) return;
    const raw = await this.app.vault.read(file);
    // 去掉 YAML frontmatter
    const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    const withTitle = /^#\s+/m.test(body) ? body : `# ${file.basename}\n${body}`;
    this.importMarkdownIntoCurrent(withTitle);
    new Notice(`已从「${file.basename}」生成思维导图（按 Ctrl+Z 可撤销）`);
  }

  private async exportPngToVault(): Promise<void> {
    if (!this.controller) return;
    const dataUrl = this.controller.exportPngDataUrl(2);
    if (!dataUrl) {
      new Notice('导出 PNG 失败（画布为空或存在跨域外链图片）');
      return;
    }
    const res = await fetch(dataUrl);
    const buf = await res.arrayBuffer();
    const saved = await this.saveBinaryToVaultAttachments(buf, 'png');
    new Notice(`已导出 2x 高清 PNG 到 ${saved.path}`);
  }

  private downloadPngLocal(): void {
    if (!this.controller) return;
    const dataUrl = this.controller.exportPngDataUrl(2);
    if (!dataUrl) {
      new Notice('导出 PNG 失败（画布为空或存在跨域外链图片）');
      return;
    }
    const a = this.contentEl.ownerDocument.createElement('a');
    a.href = dataUrl;
    a.download = `${this.file?.basename || 'mindmap'}.png`;
    a.click();
  }

  private async exportMarkdownNoteFile(): Promise<void> {
    const md = this.exportCurrentMarkdown();
    if (!md) return;
    const dir = this.file?.parent && this.file.parent.path !== '/' ? `${this.file.parent.path}/` : '';
    const base = `${this.file?.basename || '思维导图'} - 大纲`;
    let candidate = `${dir}${base}.md`;
    let idx = 1;
    while (this.app.vault.getAbstractFileByPath(candidate)) {
      idx += 1;
      candidate = `${dir}${base} ${idx}.md`;
    }
    const created = await this.app.vault.create(candidate, md);
    new Notice(`已生成 Markdown 大纲笔记：${created.path}`);
  }

  private downloadOpmlLocal(): void {
    if (!this.controller) return;
    const xml = exportOpml(this.controller.model.getDocument(), this.file?.basename || 'Weave MindMap');
    const blob = new Blob([xml], { type: 'text/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = this.contentEl.ownerDocument.createElement('a');
    a.href = url;
    a.download = `${this.file?.basename || 'mindmap'}.opml`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private showContextMenu(
    nodeId: string | null,
    clientX: number,
    clientY: number,
    worldPos: Vec2,
  ): void {
    if (!this.controller) return;
    const menu = new Menu();

    if (nodeId) {
      const node = this.controller.model.getNode(nodeId);
      if (!node) return;

      menu.addItem((item) =>
        item
          .setTitle('编辑')
          .setIcon('pencil')
          .onClick(() => this.controller?.openInlineEditFor(nodeId)),
      );
      menu.addItem((item) =>
        item
          .setTitle('添加子节点')
          .setIcon('git-branch-plus')
          .onClick(() => {
            if (!this.controller) return;
            this.controller.selectedId = nodeId;
            this.controller.addChildToSelected(true);
          }),
      );
      menu.addItem((item) =>
        item
          .setTitle('添加同级')
          .setIcon('plus')
          .onClick(() => {
            if (!this.controller) return;
            this.controller.selectedId = nodeId;
            this.controller.addSiblingToSelected(true);
          }),
      );

      if (node.children.length > 0) {
        menu.addItem((item) =>
          item
            .setTitle(node.collapsed ? '展开' : '折叠')
            .setIcon(node.collapsed ? 'unfold-vertical' : 'fold-vertical')
            .onClick(() => this.controller?.toggleCollapseById(nodeId)),
        );
      }

      if (node.parentId) {
        menu.addItem((item) =>
          item
            .setTitle('断开连线')
            .setIcon('scissors')
            .onClick(() => this.controller?.detachNodeById(nodeId)),
        );
      }

      menu.addSeparator();

      menu.addItem((item) =>
        item
          .setTitle('节点样式')
          .setIcon('palette')
          .onClick(() => {
            if (!this.controller) return;
            this.controller.selectedId = nodeId;
            this.setDrawerTab('node');
          }),
      );

      menu.addItem((item) =>
        item
          .setTitle(node.image ? '更换本地图片' : '本地图片')
          .setIcon('upload')
          .onClick(() => {
            this.pickLocalFiles('image/*', (files) => {
              void this.attachExternalImageFile(files[0], nodeId);
            });
          }),
      );
      menu.addItem((item) =>
        item
          .setTitle(node.image ? '更换库内图片' : '库内图片')
          .setIcon('image')
          .onClick(() => {
            const imgs = this.app.vault
              .getFiles()
              .filter((f) => IMAGE_EXTENSIONS.has(f.extension.toLowerCase()));
            new VaultFileSuggestModal(this.app, imgs, '选择图片...', (file) => {
              this.attachVaultImageToNode(file, nodeId);
            }).open();
          }),
      );
      if (node.image?.path) {
        menu.addItem((item) =>
          item
            .setTitle('查看大图')
            .setIcon('zoom-in')
            .onClick(() => this.openImageLightbox(node.image!.path)),
        );
        menu.addItem((item) =>
          item
            .setTitle('移除图片')
            .setIcon('image-off')
            .onClick(() => this.controller?.setNodeImage(nodeId, undefined)),
        );
      }

      menu.addSeparator();

      if (node.noteLink) {
        menu.addItem((item) =>
          item
            .setTitle('打开链接')
            .setIcon('external-link')
            .onClick(() => void this.openLinkedFile(node.noteLink!)),
        );
        menu.addItem((item) =>
          item
            .setTitle('取消关联')
            .setIcon('unlink')
            .onClick(() => this.controller?.setNodeNoteLink(nodeId, '')),
        );
      } else {
        menu.addItem((item) =>
          item
            .setTitle('关联文件')
            .setIcon('paperclip')
            .onClick(() => {
              const allFiles = this.app.vault.getFiles();
              new VaultFileSuggestModal(this.app, allFiles, '选择笔记或附件...', (file) => {
                this.attachVaultLinkToNode(file, nodeId);
              }).open();
            }),
        );
      }

      menu.addSeparator();

      menu.addItem((item) =>
        item
          .setTitle('删除')
          .setIcon('trash-2')
          .onClick(() => this.controller?.deleteNodeById(nodeId)),
      );
    } else {
      menu.addItem((item) =>
        item
          .setTitle('新建主题')
          .setIcon('plus-circle')
          .onClick(() => this.controller?.addFloatingRootAt(worldPos, true)),
      );
      menu.addItem((item) =>
        item
          .setTitle('插入图片')
          .setIcon('image-plus')
          .onClick(() => {
            this.pickLocalFiles('image/*', (files) => {
              void this.attachExternalImageFile(files[0], null, worldPos);
            });
          }),
      );
      menu.addItem((item) =>
        item
          .setTitle('适应画布')
          .setIcon('maximize-2')
          .onClick(() => this.controller?.fitView(false)),
      );
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle('导入文件')
          .setIcon('folder-open')
          .onClick(() => {
            this.pickLocalFiles('.xmind,.opml,.mm,.md,.txt', (files) => {
              void this.importExternalMindMapFile(files[0]);
            });
          }),
      );
      menu.addItem((item) =>
        item
          .setTitle('导出 PNG')
          .setIcon('image-down')
          .onClick(() => void this.exportPngToVault()),
      );
    }

    menu.showAtPosition({ x: clientX, y: clientY });
  }

  private async openLinkedFile(noteLink: string): Promise<void> {
    const clean = noteLink.replace(/^\[\[|\]\]$/g, '').trim();
    if (!clean) return;
    const sourcePath = this.file?.path || '';
    await this.app.workspace.openLinkText(clean, sourcePath, true);
  }

  private async copyMarkdownOutline(): Promise<void> {
    const md = this.exportCurrentMarkdown();
    if (!md) return;
    try {
      await navigator.clipboard.writeText(md);
      new Notice('已将当前思维导图复制为 Markdown 大纲');
    } catch {
      new Notice('剪贴板写入失败，请检查系统权限');
    }
  }

  private async importMarkdownFromClipboard(): Promise<void> {
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        new Notice('剪贴板为空，请先复制 Markdown 标题或列表大纲');
        return;
      }
      this.importMarkdownIntoCurrent(text);
      new Notice('已从剪贴板 Markdown 生成思维导图（可 Ctrl+Z 撤销）');
    } catch {
      new Notice('无法读取剪贴板内容');
    }
  }
}
