import {
  App,
  FuzzySuggestModal,
  MarkdownPostProcessorContext,
  MarkdownRenderChild,
  Notice,
  TFile,
  setIcon,
} from 'obsidian';
import { findThemePreset } from '../core/types';
import type WeaveMindMapPlugin from '../main';
import { FlowCanvas } from './FlowCanvas';
import { createDefaultFlowDocument, parseFlowDocument, serializeFlowDocument } from './model';

class FlowPickerModal extends FuzzySuggestModal<TFile> {
  private readonly files: TFile[];
  private readonly onPick: (file: TFile) => void;

  constructor(app: App, files: TFile[], onPick: (file: TFile) => void) {
    super(app);
    this.files = files;
    this.onPick = onPick;
    this.setPlaceholder('搜索已有流程图 (.flow)...');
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

interface ParsedFlowEmbed {
  fileRef: string;
  width?: number;
  height?: number;
}

export function parseFlowEmbedSource(source: string): ParsedFlowEmbed {
  const lines = String(source || '').split(/\r?\n/);
  let fileRef = '';
  let width: number | undefined;
  let height: number | undefined;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const wm = line.match(/^width\s*[:=]\s*(\d+)$/i);
    if (wm) {
      width = Math.max(240, Math.min(2000, Number(wm[1])));
      continue;
    }
    const hm = line.match(/^height\s*[:=]\s*(\d+)$/i);
    if (hm) {
      height = Math.max(180, Math.min(1600, Number(hm[1])));
      continue;
    }
    const wl = line.match(/^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/);
    if (wl && !fileRef) {
      fileRef = wl[1].trim();
      continue;
    }
    if (!fileRef && /\.flow$/i.test(line)) {
      fileRef = line;
    }
  }
  return { fileRef, width, height };
}

export class FlowEmbedChild extends MarkdownRenderChild {
  private readonly app: App;
  private readonly plugin: WeaveMindMapPlugin;
  private readonly source: string;
  private readonly ctx: MarkdownPostProcessorContext;

  private parsed: ParsedFlowEmbed;
  private linkedFile: TFile | null = null;
  private canvas: FlowCanvas | null = null;
  private cardEl: HTMLElement | null = null;
  private cleanupResize: (() => void) | null = null;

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
    this.source = source;
    this.ctx = ctx;
    this.parsed = parseFlowEmbedSource(source);
  }

  onload(): void {
    this.plugin.registerFlowEmbed(this);
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        if (this.linkedFile && file.path === this.linkedFile.path) {
          void this.reloadLinkedFile();
        }
      }),
    );
    void this.mount();
  }

  onunload(): void {
    this.plugin.unregisterFlowEmbed(this);
    this.cleanupResize?.();
    this.cleanupResize = null;
    this.canvas?.destroy();
    this.canvas = null;
  }

  private applyCanvasVisualSettings(): void {
    if (!this.canvas) return;
    const s = this.plugin.settings;
    const preset = findThemePreset(s.themePresetId);
    this.canvas.applyBladeSettings({
      backgroundGrid: s.backgroundGrid,
      canvasBgColor: s.canvasBgColor || preset?.canvasBgColor || '',
    });
  }

  refreshForSettings(): void {
    if (this.cardEl && !this.parsed.height) {
      this.applyAspectStyle(this.cardEl);
    }
    this.applyCanvasVisualSettings();
  }

  private resolveAspectRatio(): string {
    return (this.plugin.settings.embedAspectRatio || '16/9').replace('/', ' / ');
  }

  private applyAspectStyle(card: HTMLElement): void {
    if (this.parsed.width && this.parsed.height) {
      card.style.width = `${this.parsed.width}px`;
      card.style.height = `${this.parsed.height}px`;
      card.style.aspectRatio = 'auto';
    } else if (this.parsed.height) {
      card.style.width = '100%';
      card.style.height = `${this.parsed.height}px`;
      card.style.aspectRatio = 'auto';
    } else {
      card.style.width = '100%';
      card.style.height = '';
      card.style.aspectRatio = this.resolveAspectRatio();
    }
  }

  private resolveLinkedFile(ref: string): TFile | null {
    if (!ref) return null;
    const direct = this.app.vault.getAbstractFileByPath(ref);
    if (direct instanceof TFile) return direct;
    const withExt = ref.endsWith('.flow') ? ref : `${ref}.flow`;
    const viaLink = this.app.metadataCache.getFirstLinkpathDest(withExt, this.ctx.sourcePath);
    if (viaLink instanceof TFile) return viaLink;
    return (
      this.app.vault
        .getFiles()
        .find((f) => f.extension.toLowerCase() === 'flow' && (f.name === withExt || f.basename === ref)) || null
    );
  }

  private async mount(): Promise<void> {
    this.containerEl.empty();
    // 复用 .wmm-embed-card 类名，自动享受 Live Preview 点击外部不误触源码保护
    const card = this.containerEl.createDiv({ cls: 'wmm-embed-card wf-embed-card' });
    this.cardEl = card;
    this.applyAspectStyle(card);

    if (!this.parsed.fileRef) {
      this.renderEmptyStarter(card);
      return;
    }

    const file = this.resolveLinkedFile(this.parsed.fileRef);
    if (!file) {
      const box = card.createDiv({ cls: 'wf-embed-empty' });
      box.createDiv({ text: `找不到流程图文件：${this.parsed.fileRef}`, cls: 'wf-embed-empty-title' });
      const createBtn = box.createEl('button', { type: 'button', text: '创建该流程图', cls: 'wf-embed-cta' });
      createBtn.addEventListener('click', () => void this.createAndBindNewFlow(this.parsed.fileRef));
      return;
    }

    this.linkedFile = file;
    const raw = await this.app.vault.read(file);
    const doc = parseFlowDocument(raw);

    const stageHost = card.createDiv({ cls: 'wf-embed-stage' });
    this.canvas = new FlowCanvas(stageHost, doc, { readOnly: true });
    this.applyCanvasVisualSettings();
    window.requestAnimationFrame(() => this.canvas?.fitToView(28, true));

    // 右下角浮动动作条：打开编辑 / 适应画布 / 恢复原比例
    const ops = card.createDiv({ cls: 'wf-embed-ops' });

    const openBtn = ops.createEl('button', {
      type: 'button',
      cls: 'wf-embed-op-btn',
      attr: { title: `打开编辑 ${file.basename}.flow` },
    });
    setIcon(openBtn, 'external-link');
    openBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.app.workspace.getLeaf('tab').openFile(file);
    });

    const fitBtn = ops.createEl('button', {
      type: 'button',
      cls: 'wf-embed-op-btn',
      attr: { title: '居中适应画布' },
    });
    setIcon(fitBtn, 'maximize-2');
    fitBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.canvas?.fitToView(28);
    });

    if (this.parsed.width || this.parsed.height) {
      const resetBtn = ops.createEl('button', {
        type: 'button',
        cls: 'wf-embed-op-btn',
        attr: { title: '恢复默认比例' },
      });
      setIcon(resetBtn, 'rotate-ccw');
      resetBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void this.persistSize(undefined, undefined);
      });
    }

    this.attachCornerResizer(card);
  }

  private async reloadLinkedFile(): Promise<void> {
    if (!this.linkedFile || !this.canvas) return;
    const raw = await this.app.vault.read(this.linkedFile);
    this.canvas.setDocument(parseFlowDocument(raw), { resetHistory: true, fit: true });
  }

  private renderEmptyStarter(card: HTMLElement): void {
    const wrap = card.createDiv({ cls: 'wf-embed-starter' });
    const head = wrap.createDiv({ cls: 'wf-embed-starter-head' });
    const ico = head.createSpan({ cls: 'wf-embed-starter-ico' });
    setIcon(ico, 'workflow');
    head.createSpan({ text: 'Weave 流程图', cls: 'wf-embed-starter-title' });

    const btns = wrap.createDiv({ cls: 'wf-embed-starter-btns' });

    const pickBtn = btns.createEl('button', { type: 'button', cls: 'wf-embed-starter-btn is-primary' });
    const pickIco = pickBtn.createSpan({ cls: 'wf-btn-ico' });
    setIcon(pickIco, 'folder-search');
    pickBtn.createSpan({ text: '选择已有流程图' });
    pickBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const files = this.app.vault.getFiles().filter((f) => f.extension.toLowerCase() === 'flow');
      if (files.length === 0) {
        new Notice('库里还没有 .flow 流程图，点「新建流程图」创建一个吧');
        return;
      }
      new FlowPickerModal(this.app, files, (picked) => {
        void this.replaceCodeBlockBody(`[[${picked.name}]]`);
      }).open();
    });

    const newBtn = btns.createEl('button', { type: 'button', cls: 'wf-embed-starter-btn' });
    const newIco = newBtn.createSpan({ cls: 'wf-btn-ico' });
    setIcon(newIco, 'file-plus');
    newBtn.createSpan({ text: '新建流程图' });
    newBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.createAndBindNewFlow();
    });
  }

  private async createAndBindNewFlow(customName?: string): Promise<void> {
    const created = await this.plugin.createNewFlowFile(undefined, customName, false);
    await this.replaceCodeBlockBody(`[[${created.name}]]`);
    await this.app.workspace.getLeaf('tab').openFile(created);
  }

  private async replaceCodeBlockBody(newBody: string): Promise<void> {
    const info = this.ctx.getSectionInfo(this.containerEl);
    if (!info) return;
    const noteFile = this.app.vault.getAbstractFileByPath(this.ctx.sourcePath);
    if (!(noteFile instanceof TFile)) return;

    await this.app.vault.process(noteFile, (content) => {
      const lines = content.split('\n');
      const start = info.lineStart;
      const end = info.lineEnd;
      if (start < 0 || end >= lines.length || end <= start) return content;
      const openFence = lines[start];
      const closeFence = lines[end];
      const bodyLines = newBody ? newBody.split('\n') : [];
      return [...lines.slice(0, start), openFence, ...bodyLines, closeFence, ...lines.slice(end + 1)].join('\n');
    });
  }

  private async persistSize(width?: number, height?: number): Promise<void> {
    const lines: string[] = [];
    if (this.parsed.fileRef) lines.push(`[[${this.parsed.fileRef}]]`);
    if (width && height) {
      lines.push(`width: ${width}`);
      lines.push(`height: ${height}`);
    }
    this.parsed.width = width;
    this.parsed.height = height;
    await this.replaceCodeBlockBody(lines.join('\n'));
  }

  private attachCornerResizer(card: HTMLElement): void {
    const handle = card.createDiv({ cls: 'wf-embed-resizer', attr: { title: '拖动调整大小（松手按步进吸附）' } });
    const badge = card.createDiv({ cls: 'wf-embed-size-badge' });
    const win = card.ownerDocument.defaultView || window;

    let cleanupActiveDrag: (() => void) | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = card.getBoundingClientRect();
      const parentRect = (card.parentElement || card).getBoundingClientRect();
      const maxW = Math.max(320, Math.round(parentRect.width));
      let curW = Math.round(rect.width);
      let curH = Math.round(rect.height);

      card.addClass('is-resizing');
      badge.setText(`${curW} × ${curH}`);

      const onMove = (ev: PointerEvent) => {
        curW = Math.max(260, Math.min(maxW, Math.round(rect.width + (ev.clientX - startX))));
        curH = Math.max(180, Math.min(1200, Math.round(rect.height + (ev.clientY - startY))));
        card.style.width = `${curW}px`;
        card.style.height = `${curH}px`;
        card.style.aspectRatio = 'auto';
        badge.setText(`${curW} × ${curH}`);
      };

      const finish = (persist: boolean) => {
        win.removeEventListener('pointermove', onMove);
        win.removeEventListener('pointerup', onUp);
        win.removeEventListener('pointercancel', onCancel);
        cleanupActiveDrag = null;
        card.removeClass('is-resizing');
        if (!persist) return;
        const step = Math.max(1, this.plugin.settings.embedResizeStep || 50);
        const snappedW = Math.max(260, Math.min(maxW, Math.round(curW / step) * step));
        const snappedH = Math.max(180, Math.min(1200, Math.round(curH / step) * step));
        card.style.width = `${snappedW}px`;
        card.style.height = `${snappedH}px`;
        this.canvas?.fitToView(28);
        void this.persistSize(snappedW, snappedH);
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      cleanupActiveDrag = () => finish(false);

      win.addEventListener('pointermove', onMove);
      win.addEventListener('pointerup', onUp);
      win.addEventListener('pointercancel', onCancel);
    };

    handle.addEventListener('pointerdown', onDown);
    this.cleanupResize = () => {
      cleanupActiveDrag?.();
      handle.removeEventListener('pointerdown', onDown);
    };
  }
}

export { createDefaultFlowDocument, serializeFlowDocument };
