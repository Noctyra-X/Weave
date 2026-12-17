import {
  App,
  FuzzySuggestModal,
  MarkdownPostProcessorContext,
  MarkdownRenderChild,
  Notice,
  setIcon,
  TFile,
} from 'obsidian';
import { Camera } from '../core/camera';
import { EffectEngine } from '../core/effects';
import { ParsedEmbedBlock, parseMindMapEmbedSource } from '../core/embed-parser';
import { computeMindMapLayout } from '../core/layout';
import { Rect, Vec2 } from '../core/math';
import {
  createDefaultDocument,
  importMarkdownOutline,
  MindMapModel,
  parseDocument,
  serializeDocument,
} from '../core/model';
import {
  getFoldButtonRect,
  getNoteLinkRect,
  renderMindMapCanvas,
  RenderOverlayState,
  RenderVisualOptions,
  resolveThemePalette,
} from '../core/renderer';
import {
  MindMapDocument,
  MindMapSettings,
  NodeLayoutBox,
} from '../core/types';
import type WeaveMindMapPlugin from '../main';

class MindMapPickerModal extends FuzzySuggestModal<TFile> {
  private files: TFile[];
  private onPick: (file: TFile) => void;

  constructor(app: App, files: TFile[], onPick: (file: TFile) => void) {
    super(app);
    this.files = files;
    this.onPick = onPick;
    this.setPlaceholder('搜索已有思维导图 (.mindmap)...');
  }

  getItems(): TFile[] {
    return this.files;
  }

  getItemText(item: TFile): string {
    return item.path;
  }

  onChooseItem(item: TFile): void {
    this.onPick(item);
  }
}

export class MindMapEmbedChild extends MarkdownRenderChild {
  private app: App;
  private plugin: WeaveMindMapPlugin;
  private parsed: ParsedEmbedBlock;
  private ctx: MarkdownPostProcessorContext;
  private sourcePath: string;

  private cardEl: HTMLElement | null = null;
  private stageEl: HTMLElement | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private actionsEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private wideBtn: HTMLButtonElement | null = null;
  private sizeBadgeEl: HTMLElement | null = null;
  private cleanupResizerDrag: (() => void) | null = null;

  private camera = new Camera();
  private effects = new EffectEngine();
  private model: MindMapModel | null = null;
  private boxes = new Map<string, NodeLayoutBox>();
  private linkedFile: TFile | null = null;
  private imageCache = new Map<string, HTMLImageElement | 'loading' | 'error'>();
  private resizeObserver: ResizeObserver | null = null;
  private scrollerResizeObserver: ResizeObserver | null = null;

  private panning = false;
  private panLast = Vec2.zero;
  private hoveredId: string | null = null;
  private disposed = false;
  private hasFitted = false;
  private userInteracted = false;
  private wideMode = false;
  /** null 表示按 CSS 比例自动计算；数字表示显式像素宽高 */
  private explicitWidth: number | null = null;
  private explicitHeight: number | null = null;

  constructor(
    containerEl: HTMLElement,
    app: App,
    plugin: WeaveMindMapPlugin,
    source: string,
    ctx: MarkdownPostProcessorContext,
  ) {
    super(containerEl);
    this.app = app;
    this.plugin = plugin;
    this.parsed = parseMindMapEmbedSource(source);
    this.ctx = ctx;
    this.sourcePath = ctx.sourcePath;
    this.explicitWidth = this.parsed.widthOverride ?? null;
    this.explicitHeight = this.resolveDefaultHeight();
    this.wideMode =
      this.explicitWidth === null
        ? (this.parsed.wideOverride ?? (this.plugin.settings.embedWideMode ?? false))
        : false;
    this.effects.enabled = false;
  }

  private resolveDefaultHeight(): number | null {
    if (this.parsed.heightOverride !== undefined) return this.parsed.heightOverride;
    const configured = this.plugin.settings.embedHeight ?? 0;
    return configured > 0 ? configured : null;
  }

  private applyStageHeight(): void {
    if (!this.stageEl) return;
    const ratio = (this.plugin.settings.embedAspectRatio || '16/9').replace('/', ' / ');
    if (this.cardEl?.hasClass('is-empty') || this.explicitHeight === null) {
      this.stageEl.style.height = '';
      this.stageEl.style.aspectRatio = ratio;
      this.stageEl.removeClass('has-fixed-height');
    } else {
      this.stageEl.style.aspectRatio = '';
      this.stageEl.style.height = `${this.explicitHeight}px`;
      this.stageEl.addClass('has-fixed-height');
    }
  }

  onload(): void {
    this.containerEl.empty();

    const card = this.containerEl.createDiv({ cls: 'wmm-embed-card' });
    card.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });
    this.cardEl = card;

    const stage = card.createDiv({ cls: 'wmm-embed-stage' });
    this.stageEl = stage;
    this.applyStageHeight();

    const canvas = stage.createEl('canvas', { cls: 'wmm-embed-canvas' });
    this.canvasEl = canvas;

    // 悬停右下角极简操作条（适应视图 / 恢复原比例 / 宽屏切换 / 打开或转为导图）
    const actions = stage.createDiv({ cls: 'wmm-embed-actions' });
    this.actionsEl = actions;
    this.createActionBtn(actions, 'maximize-2', '适应视图', () => {
      this.userInteracted = false;
      this.fitView();
      this.render();
    });

    this.createActionBtn(actions, 'rotate-ccw', '恢复原比例', () => {
      void this.resetToDefaultDimensions();
    });

    this.wideBtn = this.createActionBtn(
      actions,
      this.wideMode ? 'fold-horizontal' : 'unfold-horizontal',
      this.wideMode ? '恢复正文宽度' : '宽屏展开',
      () => {
        this.explicitWidth = null;
        this.wideMode = !this.wideMode;
        this.syncWideBtn();
        this.userInteracted = false;
        this.applyCardWidth();
        this.resizeCanvas(true);
      },
    );

    if (this.parsed.mode === 'file') {
      this.createActionBtn(actions, 'external-link', '打开导图', () => {
        if (this.linkedFile) {
          void this.app.workspace.getLeaf(false).openFile(this.linkedFile);
        } else {
          new Notice(`未找到导图文件：${this.parsed.fileRef}`);
        }
      });
    } else {
      this.createActionBtn(actions, 'file-plus', '转为 .mindmap 文件', () => {
        void this.promoteInlineToFile();
      });
    }

    this.statusEl = stage.createDiv({ cls: 'wmm-embed-status' });

    // 拖拽缩放实时宽高提示徽章
    this.sizeBadgeEl = stage.createDiv({ cls: 'wmm-embed-size-badge' });

    // Obsidian 原生图片同款右下角 ┘ 拖拽缩放手柄（按步进调整宽高并自动保存到代码块）
    const resizer = card.createDiv({ cls: 'wmm-embed-corner-resizer' });
    resizer.setAttr('aria-label', '拖拽调整宽高（双击恢复默认）');
    this.bindCornerResizer(resizer);

    this.bindInteraction(canvas);
    let stageResizeQueued = false;
    this.resizeObserver = new ResizeObserver(() => {
      if (stageResizeQueued || this.disposed) return;
      stageResizeQueued = true;
      window.requestAnimationFrame(() => {
        stageResizeQueued = false;
        if (this.disposed) return;
        this.resizeCanvas(false);
      });
    });
    this.resizeObserver.observe(stage);

    // 挂载完成后再绑定外层滚动视口宽度监听，确保初次即可宽屏且满幅适配
    requestAnimationFrame(() => {
      if (this.disposed) return;
      this.observeScroller();
      this.applyCardWidth();
      this.resizeCanvas(false);
    });

    // 跟随 Obsidian 主题切换重绘
    this.registerEvent(
      this.app.workspace.on('css-change', () => {
        this.render();
      }),
    );

    // 引用 .mindmap 文件时，监听原文件修改实时刷新内嵌视图
    if (this.parsed.mode === 'file') {
      this.registerEvent(
        this.app.vault.on('modify', (file) => {
          if (this.linkedFile && file.path === this.linkedFile.path) {
            void this.loadContent(false);
          }
        }),
      );
      this.registerEvent(
        this.app.vault.on('rename', (file) => {
          if (this.linkedFile && file.path === this.linkedFile.path) {
            void this.loadContent(false);
          }
        }),
      );
    }

    this.plugin.registerEmbed(this);
    void this.loadContent(true);
  }

  onunload(): void {
    this.disposed = true;
    this.cleanupResizerDrag?.();
    this.cleanupResizerDrag = null;
    const blockEl = this.cardEl?.closest('.cm-preview-code-block') as HTMLElement | null;
    blockEl?.style.removeProperty('--wmm-card-w');
    this.plugin.unregisterEmbed(this);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.scrollerResizeObserver?.disconnect();
    this.scrollerResizeObserver = null;
    this.imageCache.clear();
  }

  refreshForSettings(): void {
    if (this.disposed) return;
    if (this.explicitWidth === null && this.parsed.wideOverride === undefined) {
      this.wideMode = this.plugin.settings.embedWideMode ?? false;
      this.syncWideBtn();
      this.applyCardWidth();
    }
    if (this.parsed.heightOverride === undefined && this.explicitHeight === null) {
      this.applyStageHeight();
    }
    this.resizeCanvas(false);
  }

  private syncWideBtn(): void {
    if (!this.wideBtn) return;
    this.wideBtn.empty();
    setIcon(this.wideBtn, this.wideMode ? 'fold-horizontal' : 'unfold-horizontal');
    this.wideBtn.setAttr('aria-label', this.wideMode ? '恢复正文宽度' : '宽屏展开');
  }

  private observeScroller(): void {
    if (!this.cardEl || this.scrollerResizeObserver) return;
    const scroller = this.cardEl.closest('.cm-scroller, .markdown-preview-view') as HTMLElement | null;
    if (!scroller) return;
    let scrollerResizeQueued = false;
    this.scrollerResizeObserver = new ResizeObserver(() => {
      if (scrollerResizeQueued || this.disposed) return;
      scrollerResizeQueued = true;
      window.requestAnimationFrame(() => {
        scrollerResizeQueued = false;
        if (this.disposed) return;
        this.applyCardWidth();
        this.resizeCanvas(false);
      });
    });
    this.scrollerResizeObserver.observe(scroller);
  }

  /** 同步卡片宽度：显式宽度严格限制在笔记限定区域内左对齐（与 Obsidian 图片一致） */
  private applyCardWidth(): void {
    if (!this.cardEl) return;
    const blockEl = this.cardEl.closest('.cm-preview-code-block') as HTMLElement | null;

    if (this.cardEl.hasClass('is-empty')) {
      this.cardEl.style.width = '';
      this.cardEl.style.maxWidth = '';
      this.cardEl.style.marginLeft = '';
      this.cardEl.removeClass('is-wide');
      blockEl?.style.removeProperty('--wmm-card-w');
      return;
    }

    // 1. 显式拖拽/配置的像素宽度：左对齐且绝不超出当前笔记限定区域（100%）
    if (this.explicitWidth !== null) {
      this.cardEl.removeClass('is-wide');
      this.cardEl.style.width = `${this.explicitWidth}px`;
      this.cardEl.style.maxWidth = '100%';
      this.cardEl.style.marginLeft = '';
      blockEl?.style.setProperty('--wmm-card-w', `${this.explicitWidth}px`);
      return;
    }

    this.cardEl.style.maxWidth = '';
    blockEl?.style.removeProperty('--wmm-card-w');

    // 2. 默认对齐正文宽度
    if (!this.wideMode) {
      this.cardEl.style.width = '';
      this.cardEl.style.marginLeft = '';
      this.cardEl.removeClass('is-wide');
      return;
    }

    // 3. 宽屏模式（仅用户手动点击宽屏展开时生效）
    this.cardEl.addClass('is-wide');
    if (blockEl) {
      this.cardEl.style.width = '';
      this.cardEl.style.marginLeft = '';
      return;
    }

    const scroller = this.cardEl.closest('.markdown-preview-view') as HTMLElement | null;
    const hostRect = this.containerEl.getBoundingClientRect();
    if (!scroller || hostRect.width < 40) return;

    const scrollerRect = scroller.getBoundingClientRect();
    const availLeft = Math.max(0, hostRect.left - scrollerRect.left - 24);
    const availRight = Math.max(0, scrollerRect.right - hostRect.right - 24);
    const symExtra = Math.min(availLeft, availRight);
    const maxDesired = Math.min(1080, Math.floor(hostRect.width + symExtra * 2));

    if (maxDesired > hostRect.width + 24) {
      const expand = Math.floor((maxDesired - hostRect.width) / 2);
      this.cardEl.style.width = `${Math.floor(hostRect.width) + expand * 2}px`;
      this.cardEl.style.marginLeft = `${-expand}px`;
    } else {
      this.cardEl.style.width = '';
      this.cardEl.style.marginLeft = '';
    }
  }

  private async resetToDefaultDimensions(): Promise<void> {
    this.explicitWidth = null;
    this.explicitHeight = null;
    this.wideMode = this.plugin.settings.embedWideMode ?? false;
    this.syncWideBtn();
    this.applyStageHeight();
    this.applyCardWidth();
    this.userInteracted = false;
    this.resizeCanvas(true);
    await this.updateBlockDimensions(null, null);
  }

  private bindCornerResizer(resizer: HTMLElement): void {
    resizer.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !this.stageEl || !this.cardEl) return;
      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const startY = e.clientY;
      const stageRect = this.stageEl.getBoundingClientRect();
      const startW = Math.round(stageRect.width);
      const startH = Math.round(stageRect.height);
      const step = Math.max(1, Math.round(this.plugin.settings.embedResizeStep ?? 50));
      // 严格限制在笔记当前限定列宽内（与 Obsidian 原生图片拖拽缩放边界一致）
      const containerW = Math.floor(this.containerEl.getBoundingClientRect().width);
      const maxW = Math.max(260, containerW || startW);
      const doc = resizer.ownerDocument;

      let changed = false;
      let latestW = startW;
      let latestH = startH;

      resizer.addClass('is-dragging');
      this.sizeBadgeEl?.addClass('is-visible');
      this.sizeBadgeEl?.setText(`${startW} × ${startH}`);

      const clamp = (val: number, min: number, max: number): number =>
        Math.max(min, Math.min(max, Math.round(val)));

      const snapToStep = (val: number, min: number, max: number): number => {
        if (val >= max - step * 0.35) return max;
        const snapped = Math.round(val / step) * step;
        return Math.max(min, Math.min(max, snapped));
      };

      const onMove = (me: MouseEvent): void => {
        if (!this.stageEl) return;
        const dx = me.clientX - startX;
        const dy = me.clientY - startY;
        // 拖拽过程中 1:1 丝滑跟手，不做顿挫跳格
        const nextW = clamp(startW + dx, 260, maxW);
        const nextH = clamp(startH + dy, 200, 1000);

        if (nextW === latestW && nextH === latestH) return;
        changed = true;
        latestW = nextW;
        latestH = nextH;

        this.explicitWidth = nextW >= maxW ? null : nextW;
        this.explicitHeight = nextH;
        this.wideMode = false;
        this.syncWideBtn();
        this.applyCardWidth();
        this.applyStageHeight();
        this.sizeBadgeEl?.setText(`${nextW} × ${nextH}`);
        this.resizeCanvas(false);
      };

      const onUp = (): void => {
        resizer.removeClass('is-dragging');
        this.sizeBadgeEl?.removeClass('is-visible');
        doc.removeEventListener('mousemove', onMove);
        doc.removeEventListener('mouseup', onUp);
        this.cleanupResizerDrag = null;
        if (changed) {
          // 松手瞬间吸附到最近的步进整数倍（默认 50px），宽接近满列宽时自动吸附满宽
          const finalW = snapToStep(latestW, 260, maxW);
          const finalH = snapToStep(latestH, 200, 1000);
          this.explicitWidth = finalW >= maxW ? null : finalW;
          this.explicitHeight = finalH;
          this.applyCardWidth();
          this.applyStageHeight();
          this.resizeCanvas(false);
          void this.updateBlockDimensions(this.explicitWidth, finalH);
        }
      };

      this.cleanupResizerDrag = onUp;
      doc.addEventListener('mousemove', onMove);
      doc.addEventListener('mouseup', onUp);
    });

    resizer.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.resetToDefaultDimensions();
    });
  }

  /** 将拖拽后的 width / height 持久化回代码块顶部元选项（传入 null 则清除并恢复默认设置） */
  private async updateBlockDimensions(width: number | null, height: number | null): Promise<void> {
    const sourceFile = this.app.vault.getAbstractFileByPath(this.sourcePath);
    if (!(sourceFile instanceof TFile)) return;
    const sec = this.ctx.getSectionInfo(this.containerEl);
    if (!sec) return;

    await this.app.vault.process(sourceFile, (data) => {
      const eol = data.includes('\r\n') ? '\r\n' : '\n';
      const lines = data.split(/\r?\n/);
      if (sec.lineStart < 0 || sec.lineEnd >= lines.length) return data;

      const open = lines[sec.lineStart]?.trim() ?? '';
      const close = lines[sec.lineEnd]?.trim() ?? '';
      if (
        !/^(`{3,}|~{3,})\s*(?:weave-mindmap|wmm|mindmap)\b/i.test(open) ||
        !/^(`{3,}|~{3,})$/.test(close)
      ) {
        return data;
      }

      const innerLines = lines.slice(sec.lineStart + 1, sec.lineEnd);
      const otherMeta: string[] = [];
      let bodyStart = 0;

      for (let i = 0; i < innerLines.length; i++) {
        const t = innerLines[i].trim();
        if (!t) {
          bodyStart = i + 1;
          continue;
        }
        if (/^(?:width|height|wide)\s*:/i.test(t)) {
          bodyStart = i + 1;
          continue;
        }
        if (/^layout\s*:/i.test(t)) {
          otherMeta.push(innerLines[i]);
          bodyStart = i + 1;
          continue;
        }
        break;
      }

      const body = innerLines.slice(bodyStart);
      const nextMeta: string[] = [...otherMeta];
      if (width !== null) nextMeta.push(`width: ${width}`);
      if (height !== null) nextMeta.push(`height: ${height}`);

      const nextInner = [...nextMeta, ...body];
      lines.splice(sec.lineStart + 1, sec.lineEnd - sec.lineStart - 1, ...nextInner);
      return lines.join(eol);
    });
  }

  private createActionBtn(
    parent: HTMLElement,
    icon: string,
    tip: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = parent.createEl('button', { cls: 'clickable-icon wmm-embed-btn' });
    btn.setAttr('type', 'button');
    btn.setAttr('aria-label', tip);
    setIcon(btn, icon);
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  private resolveTargetMindMapFile(ref: string): TFile | null {
    const clean = ref.replace(/^!?\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/, '$1').trim();
    if (!clean) return null;

    const candidates = clean.toLowerCase().endsWith('.mindmap')
      ? [clean]
      : [`${clean}.mindmap`, clean];

    for (const c of candidates) {
      const direct = this.app.vault.getAbstractFileByPath(c);
      if (direct instanceof TFile) return direct;
      const byMeta = this.app.metadataCache.getFirstLinkpathDest(c, this.sourcePath);
      if (byMeta instanceof TFile) return byMeta;
    }

    // 兜底按 basename 精确匹配 Vault 中的 .mindmap 文件
    const targetName = clean.replace(/\.mindmap$/i, '').toLowerCase();
    for (const f of this.app.vault.getFiles()) {
      if (f.extension.toLowerCase() === 'mindmap' && f.basename.toLowerCase() === targetName) {
        return f;
      }
    }
    return null;
  }

  private async loadContent(fitAfter: boolean): Promise<void> {
    if (this.disposed) return;

    let doc: MindMapDocument | null = null;

    if (this.parsed.mode === 'file' && this.parsed.fileRef) {
      const file = this.resolveTargetMindMapFile(this.parsed.fileRef);
      this.linkedFile = file;
      if (!file) {
        this.model = null;
        this.renderMissingPanel(this.parsed.fileRef);
        return;
      }
      const raw = await this.app.vault.cachedRead(file);
      if (this.disposed) return;
      doc = parseDocument(raw, file.basename, this.plugin.settings.defaultLayout);
      if (this.parsed.layoutOverride) {
        doc.layout = this.parsed.layoutOverride;
      }
    } else {
      const md = this.parsed.inlineMarkdown || '';
      if (!md) {
        this.model = null;
        this.renderEmptyActionsPanel();
        return;
      }
      doc = importMarkdownOutline(
        md,
        this.parsed.layoutOverride ?? this.plugin.settings.defaultLayout,
      );
    }

    this.hideStatus();
    this.model = new MindMapModel(doc);
    this.recomputeLayout();
    this.resizeCanvas(fitAfter);
  }

  private renderEmptyActionsPanel(): void {
    if (!this.statusEl || !this.stageEl) return;
    this.cardEl?.addClass('is-empty');
    this.applyStageHeight();
    this.actionsEl?.addClass('is-hidden');
    this.statusEl.empty();
    this.statusEl.addClass('is-visible');

    // 以真实思维导图分支形态呈现空态：中心主题节点 -> 贝塞尔曲线 -> 3 个可点击分支节点
    const diagram = this.statusEl.createDiv({ cls: 'wmm-embed-diagram' });

    const rootNode = diagram.createDiv({ cls: 'wmm-embed-root-node' });
    const rootIcon = rootNode.createSpan({ cls: 'wmm-embed-root-icon' });
    setIcon(rootIcon, 'git-fork');
    rootNode.createSpan({ text: '思维导图' });

    // 3 条平滑贝塞尔连线（对应 3 个分支节点中线：y = 22 / 82 / 142，总高 164）
    const svg = diagram.createSvg('svg', {
      cls: 'wmm-embed-curves',
      attr: { viewBox: '0 0 88 164', width: '88', height: '164', fill: 'none' },
    });
    const branches: Array<{
      id: string;
      icon: string;
      label: string;
      cls: string;
      pathD: string;
      onClick: () => void;
    }> = [
      {
        id: 'pick',
        icon: 'folder-search',
        label: '选择已有导图',
        cls: 'is-blue',
        pathD: 'M 0 82 C 44 82, 44 22, 88 22',
        onClick: () => this.openExistingMindMapPicker(),
      },
      {
        id: 'create',
        icon: 'file-plus',
        label: '新建导图',
        cls: 'is-teal',
        pathD: 'M 0 82 C 44 82, 44 82, 88 82',
        onClick: () => void this.createAndEmbedNewMindMap(),
      },
      {
        id: 'outline',
        icon: 'list-tree',
        label: '插入大纲',
        cls: 'is-violet',
        pathD: 'M 0 82 C 44 82, 44 142, 88 142',
        onClick: () => void this.insertStarterOutline(),
      },
    ];

    const pathEls = new Map<string, SVGPathElement>();
    for (const b of branches) {
      const p = svg.createSvg('path', {
        cls: ['wmm-embed-curve', b.cls],
        attr: { d: b.pathD },
      });
      pathEls.set(b.id, p);
    }

    const col = diagram.createDiv({ cls: 'wmm-embed-branches' });
    for (const b of branches) {
      const btn = col.createEl('button', {
        cls: `wmm-embed-branch-node ${b.cls}`,
      });
      btn.setAttr('type', 'button');
      const ic = btn.createSpan({ cls: 'wmm-embed-branch-icon' });
      setIcon(ic, b.icon);
      btn.createSpan({ cls: 'wmm-embed-branch-label', text: b.label });

      const curveEl = pathEls.get(b.id);
      btn.addEventListener('mouseenter', () => curveEl?.classList.add('is-active'));
      btn.addEventListener('mouseleave', () => curveEl?.classList.remove('is-active'));
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        b.onClick();
      });
    }
  }

  private renderMissingPanel(ref: string): void {
    if (!this.statusEl || !this.stageEl) return;
    this.cardEl?.addClass('is-empty');
    this.applyStageHeight();
    this.actionsEl?.addClass('is-hidden');
    this.statusEl.empty();
    this.statusEl.addClass('is-visible');

    const wrap = this.statusEl.createDiv({ cls: 'wmm-embed-missing' });
    wrap.createDiv({ cls: 'wmm-embed-missing-title', text: `未找到导图：${ref}` });
    const group = wrap.createDiv({ cls: 'wmm-embed-launcher' });
    this.createLauncherBtn(group, 'folder-search', '重新选择', true, () => {
      this.openExistingMindMapPicker();
    });
    this.createLauncherBtn(group, 'file-plus', '新建此导图', false, () => {
      void this.createAndEmbedNewMindMap(ref.replace(/\.mindmap$/i, '').split('/').pop());
    });
  }

  private createLauncherBtn(
    parent: HTMLElement,
    icon: string,
    label: string,
    primary: boolean,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = parent.createEl('button', {
      cls: primary ? 'wmm-embed-launch-btn is-primary' : 'wmm-embed-launch-btn',
    });
    btn.setAttr('type', 'button');
    const iconSpan = btn.createSpan({ cls: 'wmm-embed-launch-icon' });
    setIcon(iconSpan, icon);
    btn.createSpan({ text: label });
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  private hideStatus(): void {
    if (!this.statusEl || !this.stageEl) return;
    this.cardEl?.removeClass('is-empty');
    this.applyStageHeight();
    this.actionsEl?.removeClass('is-hidden');
    this.statusEl.removeClass('is-visible');
    this.statusEl.empty();
    this.applyCardWidth();
  }

  private formatWikiLink(file: TFile): string {
    const sameNameCount = this.app.vault
      .getFiles()
      .filter((f) => f.extension.toLowerCase() === 'mindmap' && f.basename === file.basename).length;
    return sameNameCount > 1 ? `[[${file.path}]]` : `[[${file.basename}.mindmap]]`;
  }

  private openExistingMindMapPicker(): void {
    const files = this.app.vault
      .getFiles()
      .filter((f) => f.extension.toLowerCase() === 'mindmap')
      .sort((a, b) => b.stat.mtime - a.stat.mtime);

    if (files.length === 0) {
      new Notice('库里还没有 .mindmap 文件，可直接点「新建导图」');
      return;
    }

    new MindMapPickerModal(this.app, files, (picked) => {
      void this.writeBlockContent(this.formatWikiLink(picked));
    }).open();
  }

  private async createAndEmbedNewMindMap(preferredTitle?: string): Promise<void> {
    const dir = this.plugin.resolveDefaultMindMapFolder();
    await this.plugin.ensureFolderExists(dir);
    const noteBase = this.sourcePath
      .replace(/^.*\//, '')
      .replace(/\.md$/i, '')
      .replace(/[\\/:*?"<>|]/g, '')
      .trim();
    const baseName =
      preferredTitle?.replace(/[\\/:*?"<>|]/g, '').trim() ||
      (noteBase ? `${noteBase}-导图` : '未命名思维导图');

    const prefix = dir ? `${dir}/` : '';
    let candidate = `${prefix}${baseName}.mindmap`;
    let idx = 1;
    while (this.app.vault.getAbstractFileByPath(candidate)) {
      idx += 1;
      candidate = `${prefix}${baseName} ${idx}.mindmap`;
    }

    const title = idx === 1 ? baseName : `${baseName} ${idx}`;
    const doc = createDefaultDocument(title, this.plugin.settings.defaultLayout, true);
    const created = await this.app.vault.create(candidate, serializeDocument(doc));
    await this.writeBlockContent(this.formatWikiLink(created));
    await this.app.workspace.getLeaf('tab').openFile(created);
  }

  private async insertStarterOutline(): Promise<void> {
    const starter = ['# 中心主题', '- 分支 1', '  - 子节点 1', '  - 子节点 2', '- 分支 2'].join('\n');
    await this.writeBlockContent(starter);
  }

  /** 将用户选择/新建的结果写回当前 Markdown 笔记对应的代码块内（保留 height/layout 元选项） */
  private async writeBlockContent(newBody: string): Promise<void> {
    const sourceFile = this.app.vault.getAbstractFileByPath(this.sourcePath);
    if (!(sourceFile instanceof TFile)) {
      new Notice('无法定位当前笔记文件');
      return;
    }

    const sec = this.ctx.getSectionInfo(this.containerEl);
    let written = false;

    await this.app.vault.process(sourceFile, (data) => {
      const eol = data.includes('\r\n') ? '\r\n' : '\n';
      const lines = data.split(/\r?\n/);

      let start = -1;
      let end = -1;

      if (sec && sec.lineStart >= 0 && sec.lineEnd < lines.length) {
        const open = lines[sec.lineStart]?.trim() ?? '';
        const close = lines[sec.lineEnd]?.trim() ?? '';
        if (/^(`{3,}|~{3,})\s*(?:weave-mindmap|wmm|mindmap)\b/i.test(open) && /^(`{3,}|~{3,})$/.test(close)) {
          start = sec.lineStart;
          end = sec.lineEnd;
        }
      }

      // 兜底：若 getSectionInfo 未命中，查找首个空的导图代码块
      if (start < 0) {
        for (let i = 0; i < lines.length; i++) {
          const m = lines[i].trim().match(/^(`{3,}|~{3,})\s*(?:weave-mindmap|wmm|mindmap)\b/i);
          if (!m) continue;
          const fenceChar = m[1][0];
          for (let j = i + 1; j < lines.length; j++) {
            if (lines[j].trim().startsWith(fenceChar.repeat(3))) {
              const inner = lines.slice(i + 1, j).join('\n').trim();
              if (!inner) {
                start = i;
                end = j;
              }
              break;
            }
          }
          if (start >= 0) break;
        }
      }

      if (start < 0 || end <= start) return data;

      // 保留原有的 height / layout / wide / width 顶部元选项
      const keptMeta: string[] = [];
      for (let i = start + 1; i < end; i++) {
        const t = lines[i].trim();
        if (/^(?:height|layout|wide|width)\s*:/i.test(t)) {
          keptMeta.push(lines[i]);
        } else if (t) {
          break;
        }
      }

      const bodyLines = newBody.split(/\r?\n/);
      const replacement = [...keptMeta, ...bodyLines];
      lines.splice(start + 1, end - start - 1, ...replacement);
      written = true;
      return lines.join(eol);
    });

    if (!written) {
      new Notice('未能自动写入代码块，请手动粘贴');
    }
  }

  private recomputeLayout(): void {
    if (!this.model || !this.canvasEl) return;
    const ctx = this.canvasEl.getContext('2d');
    this.boxes = computeMindMapLayout(this.model.getDocument(), undefined, ctx);
  }

  private resizeCanvas(fitAfter: boolean): void {
    if (!this.stageEl || !this.canvasEl || !this.model) return;
    if (this.cardEl?.hasClass('is-empty')) return;
    const rect = this.stageEl.getBoundingClientRect();
    // 尚未挂载到 DOM 或尺寸未完成排版时不执行 fitView，避免锁死在最小缩放 0.2x
    if (rect.width < 40 || rect.height < 40) return;

    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);

    this.canvasEl.width = Math.floor(w * dpr);
    this.canvasEl.height = Math.floor(h * dpr);

    const ctx = this.canvasEl.getContext('2d');
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.camera.setViewport(w, h);
    if (fitAfter || !this.hasFitted || !this.userInteracted) {
      this.fitView();
      this.hasFitted = true;
    }
    this.render();
  }

  private fitView(): void {
    const rects: Rect[] = [];
    for (const box of this.boxes.values()) {
      if (!box.visible) continue;
      rects.push(new Rect(box.targetX, box.targetY, box.width, box.height));
    }
    this.camera.fitToRects(rects, 36, true);
  }

  private getVisualOptions(s: MindMapSettings): RenderVisualOptions {
    return {
      gridStyle: s.backgroundGrid,
      edgeStyle: s.edgeStyle,
      showFoldIndicator: s.autoFoldIndicator,
      themePresetId: s.themePresetId || 'weave-default',
      canvasBgColor: s.canvasBgColor,
      rootColor: s.rootColor,
      rainbowEdges: s.rainbowEdges,
      edgeColor: s.edgeColor,
      edgeWidth: s.edgeWidth,
      bladeColor: s.bladeColor,
      bladeHitColor: s.bladeHitColor,
      bladeGlowSize: s.bladeGlowSize ?? 8,
      bladeCoreColor: s.bladeCoreColor ?? '#ffffff',
    };
  }

  private lookupImage(imagePath: string): HTMLImageElement | null {
    const key = imagePath.trim();
    if (!key) return null;
    const cached = this.imageCache.get(key);
    if (cached && cached !== 'loading' && cached !== 'error') return cached;
    if (cached === 'loading' || cached === 'error') return null;

    let url: string | null = null;
    if (/^https?:\/\//i.test(key)) {
      url = key;
    } else {
      const clean = key.replace(/^\[\[|\]\]$/g, '').trim();
      const direct = this.app.vault.getAbstractFileByPath(clean);
      if (direct instanceof TFile) {
        url = this.app.vault.getResourcePath(direct);
      } else {
        const dest = this.app.metadataCache.getFirstLinkpathDest(
          clean,
          this.linkedFile?.path || this.sourcePath,
        );
        if (dest) url = this.app.vault.getResourcePath(dest);
      }
    }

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
      this.render();
    };
    img.onerror = () => {
      if (this.disposed) return;
      this.imageCache.set(key, 'error');
    };
    img.src = url;
    return null;
  }

  private render(): void {
    if (!this.canvasEl || !this.stageEl || !this.model) return;
    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;

    const theme = resolveThemePalette(this.stageEl);
    const visual = this.getVisualOptions(this.plugin.settings);
    const overlay: RenderOverlayState = {
      selectedId: null,
      hoveredId: this.hoveredId,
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
      this.model.getDocument(),
      this.boxes,
      this.camera,
      theme,
      this.effects,
      overlay,
      visual,
      (p) => this.lookupImage(p),
    );
  }

  private clientToScreen(canvas: HTMLCanvasElement, clientX: number, clientY: number): Vec2 {
    const r = canvas.getBoundingClientRect();
    return new Vec2(clientX - r.left, clientY - r.top);
  }

  private bindInteraction(canvas: HTMLCanvasElement): void {
    // 拖拽平移画布 + 点击折叠徽章 / 笔记双链
    canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !this.model) return;
      e.stopPropagation();
      const screen = this.clientToScreen(canvas, e.clientX, e.clientY);
      const world = this.camera.screenToWorld(screen);

      // 1. 命中折叠徽章：就地展开/折叠
      const doc = this.model.getDocument();
      for (const box of this.boxes.values()) {
        if (!box.visible) continue;
        const node = doc.nodes[box.id];
        if (!node || node.children.length === 0) continue;
        if (!node.collapsed && this.hoveredId !== box.id) continue;
        if (getFoldButtonRect(box, doc.layout === 'down').contains(world, 4)) {
          e.preventDefault();
          this.model.toggleCollapse(box.id);
          this.recomputeLayout();
          this.render();
          return;
        }
      }

      // 2. 命中节点关联的双链 / PDF 徽章：直接打开
      for (const box of this.boxes.values()) {
        if (!box.visible) continue;
        const node = doc.nodes[box.id];
        if (!node?.noteLink) continue;
        if (getNoteLinkRect(box, Boolean(node.image?.path)).contains(world, 4)) {
          e.preventDefault();
          const clean = node.noteLink.replace(/^\[\[|\]\]$/g, '').trim();
          void this.app.workspace.openLinkText(clean, this.linkedFile?.path || this.sourcePath, true);
          return;
        }
      }

      // 3. 拖拽平移
      this.panning = true;
      this.panLast = screen;
      canvas.style.cursor = 'grabbing';
    });

    canvas.addEventListener('mousemove', (e) => {
      if (!this.model) return;
      const screen = this.clientToScreen(canvas, e.clientX, e.clientY);
      if (this.panning) {
        const delta = screen.sub(this.panLast);
        this.panLast = screen;
        if (delta.len > 1.5) this.userInteracted = true;
        this.camera.panByScreenDelta(delta.x, delta.y);
        this.render();
        return;
      }

      const world = this.camera.screenToWorld(screen);
      const doc = this.model.getDocument();
      let hover: string | null = null;
      for (const box of this.boxes.values()) {
        if (!box.visible) continue;
        if (new Rect(box.x, box.y, box.width, box.height).contains(world, 2)) {
          hover = box.id;
          break;
        }
        const node = doc.nodes[box.id];
        if (
          node &&
          node.children.length > 0 &&
          (node.collapsed || this.hoveredId === box.id) &&
          getFoldButtonRect(box, doc.layout === 'down').contains(world, 6)
        ) {
          hover = box.id;
          break;
        }
      }
      if (hover !== this.hoveredId) {
        this.hoveredId = hover;
        this.render();
      }
      canvas.style.cursor = hover ? 'pointer' : 'grab';
    });

    const stopPan = (): void => {
      if (!this.panning) return;
      this.panning = false;
      canvas.style.cursor = 'grab';
    };
    canvas.addEventListener('mouseup', stopPan);
    canvas.addEventListener('mouseleave', () => {
      stopPan();
      if (this.hoveredId) {
        this.hoveredId = null;
        this.render();
      }
    });

    // Ctrl + 滚轮缩放内嵌导图（普通滚轮留给笔记页面正常上下滚动，绝不抢滚动）
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        this.userInteracted = true;
        const screen = this.clientToScreen(canvas, e.clientX, e.clientY);
        const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
        const nextScale = Math.max(
          this.camera.minScale,
          Math.min(this.camera.maxScale, this.camera.currentScale * factor),
        );
        const anchorWorld = this.camera.screenToWorld(screen);
        this.camera.currentScale = nextScale;
        this.camera.targetScale = nextScale;
        const { width, height } = this.camera.getViewport();
        this.camera.location = new Vec2(
          anchorWorld.x - (screen.x - width / 2) / nextScale,
          anchorWorld.y - (screen.y - height / 2) / nextScale,
        );
        this.camera.targetLocation = this.camera.location.clone();
        this.render();
      },
      { passive: false },
    );

    // 双击引用型内嵌卡片直接打开原 .mindmap 编辑
    canvas.addEventListener('dblclick', () => {
      if (this.linkedFile) {
        void this.app.workspace.getLeaf(false).openFile(this.linkedFile);
      }
    });
  }

  private async promoteInlineToFile(): Promise<void> {
    if (!this.model) return;
    const doc = this.model.getDocument();
    const rootText = doc.nodes[doc.roots[0]]?.text?.replace(/[\\/:*?"<>|]/g, '').trim() || '内嵌思维导图';
    const dir = this.plugin.resolveDefaultMindMapFolder();
    await this.plugin.ensureFolderExists(dir);
    const prefix = dir ? `${dir}/` : '';
    let candidate = `${prefix}${rootText}.mindmap`;
    let idx = 1;
    while (this.app.vault.getAbstractFileByPath(candidate)) {
      idx += 1;
      candidate = `${prefix}${rootText} ${idx}.mindmap`;
    }
    const created = await this.app.vault.create(candidate, serializeDocument(doc));
    await this.writeBlockContent(this.formatWikiLink(created));
    new Notice(`已保存为 ${created.path}`);
    await this.app.workspace.getLeaf('tab').openFile(created);
  }
}
