import { EditorView } from '@codemirror/view';
import { Notice, Plugin, TFile, TFolder } from 'obsidian';
import { createDefaultDocument, serializeDocument } from './core/model';
import { DEFAULT_MINDMAP_SETTINGS, MindMapSettings } from './core/types';
import { FlowEmbedChild, createDefaultFlowDocument, serializeFlowDocument } from './flow/FlowEmbed';
import { FlowView, VIEW_TYPE_WEAVE_FLOW } from './flow/FlowView';
import { WeaveMindMapSettingTab } from './settings';
import { MindMapEmbedChild } from './view/MindMapEmbed';
import { MindMapView, VIEW_TYPE_WEAVE_MINDMAP } from './view/MindMapView';

export default class WeaveMindMapPlugin extends Plugin {
  settings: MindMapSettings = { ...DEFAULT_MINDMAP_SETTINGS };
  private activeEmbeds = new Set<MindMapEmbedChild>();
  private activeFlowEmbeds = new Set<FlowEmbedChild>();
  private mindmapAliasRegistered = false;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.registerView(VIEW_TYPE_WEAVE_MINDMAP, (leaf) => new MindMapView(leaf, this));
    this.registerExtensions(['mindmap'], VIEW_TYPE_WEAVE_MINDMAP);

    this.registerView(VIEW_TYPE_WEAVE_FLOW, (leaf) => new FlowView(leaf, this));
    this.registerExtensions(['flow'], VIEW_TYPE_WEAVE_FLOW);

    // 笔记内嵌思维导图代码块：专属标识 ```weave-mindmap 与超短别名 ```wmm（零冲突）
    this.registerEmbedBlockLanguage('weave-mindmap');
    this.registerEmbedBlockLanguage('wmm');
    // 笔记内嵌流程图代码块：```weave-flow 与超短别名 ```wf
    this.registerFlowEmbedBlockLanguage('weave-flow');
    this.registerFlowEmbedBlockLanguage('wf');
    // 通用 ```mindmap 简写按设置开关按需注册，方便与其他导图插件和平共存
    if (this.settings.enableMindmapAlias) {
      this.registerEmbedBlockLanguage('mindmap');
      this.mindmapAliasRegistered = true;
    }

    // 实时预览交互保护：点击卡片本身或卡片左右空白区时不展开源码，仅点击右上角 </> 按钮才进入源码编辑（与 Obsidian 图片一致）
    this.registerEditorExtension(
      EditorView.domEventHandlers({
        mousedown: (event, view) => {
          if (event.button !== 0) return false;
          const target = event.target as HTMLElement | null;
          if (!target) return false;

          // 允许右上角 </> 编辑按钮与正常文本行照常工作
          if (target.closest('.embed-actions, .edit-block-button, .cm-line, .cm-gutters')) {
            return false;
          }

          // 点击在导图卡片内部：由卡片自身接管交互，不让编辑器移动光标展开源码
          if (target.closest('.wmm-embed-card')) {
            return true;
          }

          // 点击在导图卡片左/右两侧的空白留白区：屏蔽 CM6 将光标落入代码块的行为
          const blocks = view.contentDOM.querySelectorAll('.cm-preview-code-block');
          for (let i = 0; i < blocks.length; i++) {
            const block = blocks[i];
            if (!block.querySelector('.wmm-embed-card')) continue;
            const rect = block.getBoundingClientRect();
            if (rect.height > 0 && event.clientY >= rect.top - 4 && event.clientY <= rect.bottom + 4) {
              event.preventDefault();
              return true;
            }
          }
          return false;
        },
      }),
    );

    this.addRibbonIcon('git-fork', '新建思维导图', () => {
      void this.createNewMindMapFile();
    });

    this.addRibbonIcon('workflow', '新建流程图', () => {
      void this.createNewFlowFile();
    });

    this.addCommand({
      id: 'create-mindmap',
      name: '新建思维导图',
      callback: () => {
        void this.createNewMindMapFile();
      },
    });

    this.addCommand({
      id: 'create-flow',
      name: '新建流程图（Figma 风格画布）',
      callback: () => {
        void this.createNewFlowFile();
      },
    });

    this.addCommand({
      id: 'export-flow-mermaid',
      name: '导出当前流程图为 Mermaid 代码块',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(FlowView);
        if (!view) return false;
        if (!checking) {
          const mmd = view.exportCurrentMermaid();
          void navigator.clipboard
            .writeText(mmd)
            .then(() => new Notice('已复制当前流程图为 Mermaid 代码块'))
            .catch(() => new Notice('剪贴板写入失败'));
        }
        return true;
      },
    });

    this.addCommand({
      id: 'export-markdown-outline',
      name: '导出当前导图为 Markdown 大纲',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MindMapView);
        if (!view) return false;
        if (!checking) {
          const md = view.exportCurrentMarkdown();
          if (md) {
            void navigator.clipboard
              .writeText(md)
              .then(() => new Notice('已复制当前导图为 Markdown 大纲'))
              .catch(() => new Notice('剪贴板写入失败'));
          }
        }
        return true;
      },
    });

    this.addCommand({
      id: 'import-markdown-clipboard',
      name: '从剪贴板 Markdown 生成导图',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MindMapView);
        if (!view) return false;
        if (!checking) {
          void navigator.clipboard
            .readText()
            .then((text) => {
              if (!text?.trim()) {
                new Notice('剪贴板为空');
                return;
              }
              view.importMarkdownIntoCurrent(text);
              new Notice('已从剪贴板 Markdown 生成导图');
            })
            .catch(() => new Notice('读取剪贴板失败'));
        }
        return true;
      },
    });

    this.addCommand({
      id: 'copy-embed-code',
      name: '复制嵌入代码块',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MindMapView);
        if (!view?.file) return false;
        if (!checking) {
          void this.copyEmbedBlockForFile(view.file);
        }
        return true;
      },
    });

    // 右键文件列表菜单：文件夹新建导图/流程图 / 文件复制嵌入代码块
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (file instanceof TFolder) {
          menu.addItem((item) =>
            item
              .setTitle('新建思维导图')
              .setIcon('git-fork')
              .onClick(() => {
                void this.createNewMindMapFile(file.path);
              }),
          );
          menu.addItem((item) =>
            item
              .setTitle('新建流程图')
              .setIcon('workflow')
              .onClick(() => {
                void this.createNewFlowFile(file.path);
              }),
          );
        } else if (file instanceof TFile && file.extension.toLowerCase() === 'mindmap') {
          menu.addItem((item) =>
            item
              .setTitle('复制嵌入代码块')
              .setIcon('code-2')
              .onClick(() => {
                void this.copyEmbedBlockForFile(file);
              }),
          );
        } else if (file instanceof TFile && file.extension.toLowerCase() === 'flow') {
          menu.addItem((item) =>
            item
              .setTitle('复制流程图嵌入代码块')
              .setIcon('code-2')
              .onClick(() => {
                void this.copyFlowEmbedBlockForFile(file);
              }),
          );
        }
      }),
    );

    this.addSettingTab(new WeaveMindMapSettingTab(this.app, this));

    // 在思维导图 / 流程图画布激活时隐藏无意义的文本字数、反向链接与属性计数（与 Obsidian 原生 Canvas 一致）
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => {
        this.syncDiagramBodyClass();
      }),
    );
    this.registerEvent(
      this.app.workspace.on('layout-change', () => {
        this.syncDiagramBodyClass();
      }),
    );
    this.app.workspace.onLayoutReady(() => {
      this.syncDiagramBodyClass();
    });
  }

  onunload(): void {
    this.app.workspace.containerEl?.ownerDocument?.body?.removeClass('weave-diagram-active');
  }

  private syncDiagramBodyClass(): void {
    const body = this.app.workspace.containerEl?.ownerDocument?.body;
    if (!body) return;
    const viewType = this.app.workspace.getActiveViewOfType(MindMapView)
      ? VIEW_TYPE_WEAVE_MINDMAP
      : this.app.workspace.getActiveViewOfType(FlowView)
        ? VIEW_TYPE_WEAVE_FLOW
        : '';
    body.toggleClass('weave-diagram-active', Boolean(viewType));
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<MindMapSettings> | null;
    this.settings = {
      ...DEFAULT_MINDMAP_SETTINGS,
      ...(saved || {}),
    };
  }

  registerEmbedBlockLanguage(lang: string): void {
    this.registerMarkdownCodeBlockProcessor(lang, (source, el, ctx) => {
      const child = new MindMapEmbedChild(el, this.app, this, source, ctx);
      ctx.addChild(child);
    });
  }

  registerFlowEmbedBlockLanguage(lang: string): void {
    this.registerMarkdownCodeBlockProcessor(lang, (source, el, ctx) => {
      const child = new FlowEmbedChild(el, this.app, this, source, ctx);
      ctx.addChild(child);
    });
  }

  registerFlowEmbed(child: FlowEmbedChild): void {
    this.activeFlowEmbeds.add(child);
  }

  unregisterFlowEmbed(child: FlowEmbedChild): void {
    this.activeFlowEmbeds.delete(child);
  }

  async copyFlowEmbedBlockForFile(file: TFile): Promise<void> {
    const block = `\`\`\`weave-flow\n[[${file.basename}.flow]]\n\`\`\``;
    try {
      await navigator.clipboard.writeText(block);
      new Notice('已复制流程图嵌入代码块，可直接粘贴到笔记');
    } catch {
      new Notice('剪贴板写入失败');
    }
  }

  ensureMindmapAliasIfEnabled(): boolean {
    if (this.settings.enableMindmapAlias && !this.mindmapAliasRegistered) {
      this.registerEmbedBlockLanguage('mindmap');
      this.mindmapAliasRegistered = true;
      return true;
    }
    return false;
  }

  registerEmbed(child: MindMapEmbedChild): void {
    this.activeEmbeds.add(child);
  }

  unregisterEmbed(child: MindMapEmbedChild): void {
    this.activeEmbeds.delete(child);
  }

  async copyEmbedBlockForFile(file: TFile): Promise<void> {
    const block = `\`\`\`weave-mindmap\n[[${file.basename}.mindmap]]\n\`\`\``;
    try {
      await navigator.clipboard.writeText(block);
      new Notice('已复制嵌入代码块，可直接粘贴到笔记');
    } catch {
      new Notice('剪贴板写入失败');
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.app.workspace.getLeavesOfType(VIEW_TYPE_WEAVE_MINDMAP).forEach((leaf) => {
      if (leaf.view instanceof MindMapView) {
        leaf.view.applySettings(this.settings);
      }
    });
    this.app.workspace.getLeavesOfType(VIEW_TYPE_WEAVE_FLOW).forEach((leaf) => {
      if (leaf.view instanceof FlowView) {
        leaf.view.applySettings();
      }
    });
    this.activeEmbeds.forEach((embed) => {
      embed.refreshForSettings();
    });
    this.activeFlowEmbeds.forEach((embed) => {
      embed.refreshForSettings();
    });
  }

  /** 解析新建 .mindmap 文件的保存目录（优先显式参数 -> 用户配置 -> Weave Assets/MindMaps -> MindMaps） */
  resolveDefaultMindMapFolder(explicitFolder?: string): string {
    if (explicitFolder && explicitFolder.trim() && explicitFolder !== '/') {
      return explicitFolder.trim().replace(/^\/+|\/+$/g, '');
    }
    const configured = (this.settings.defaultFolder || '').trim().replace(/^\/+|\/+$/g, '');
    if (configured) {
      return configured;
    }
    const hasWeaveAssets = this.app.vault.getAbstractFileByPath('Assets');
    if (hasWeaveAssets instanceof TFolder) {
      return 'Assets/MindMaps';
    }
    return 'MindMaps';
  }

  /** 逐级确保目标目录存在 */
  async ensureFolderExists(folderPath: string): Promise<void> {
    const clean = folderPath.trim().replace(/^\/+|\/+$/g, '');
    if (!clean) return;
    const parts = clean.split('/');
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (!existing) {
        await this.app.vault.createFolder(current);
      }
    }
  }

  async createNewMindMapFile(folderPath?: string): Promise<TFile> {
    const dir = this.resolveDefaultMindMapFolder(folderPath);
    await this.ensureFolderExists(dir);

    const baseName = '未命名思维导图';
    const prefix = dir ? `${dir}/` : '';
    let candidate = `${prefix}${baseName}.mindmap`;
    let idx = 1;
    while (this.app.vault.getAbstractFileByPath(candidate)) {
      idx += 1;
      candidate = `${prefix}${baseName} ${idx}.mindmap`;
    }

    const title = idx === 1 ? baseName : `${baseName} ${idx}`;
    const doc = createDefaultDocument(title, this.settings.defaultLayout, true);
    const created = await this.app.vault.create(candidate, serializeDocument(doc));
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(created);
    return created;
  }

  resolveDefaultFlowFolder(explicitFolder?: string): string {
    if (explicitFolder && explicitFolder.trim() && explicitFolder !== '/') {
      return explicitFolder.trim().replace(/^\/+|\/+$/g, '');
    }
    const configured = (this.settings.flowDefaultFolder || '').trim().replace(/^\/+|\/+$/g, '');
    if (configured) return configured;
    const hasWeaveAssets = this.app.vault.getAbstractFileByPath('Assets');
    if (hasWeaveAssets instanceof TFolder) return 'Assets/Diagrams';
    return 'Diagrams';
  }

  async createNewFlowFile(folderPath?: string, customName?: string, openFile = true): Promise<TFile> {
    const dir = this.resolveDefaultFlowFolder(folderPath);
    await this.ensureFolderExists(dir);

    const rawBase = (customName || '未命名流程图').replace(/\.flow$/i, '').replace(/[\\/:*?"<>|]/g, '').trim();
    const baseName = rawBase || '未命名流程图';
    const prefix = dir ? `${dir}/` : '';
    let candidate = `${prefix}${baseName}.flow`;
    let idx = 1;
    while (this.app.vault.getAbstractFileByPath(candidate)) {
      idx += 1;
      candidate = `${prefix}${baseName} ${idx}.flow`;
    }

    const title = idx === 1 ? baseName : `${baseName} ${idx}`;
    const doc = createDefaultFlowDocument(title);
    const created = await this.app.vault.create(candidate, serializeFlowDocument(doc));
    if (openFile) {
      const leaf = this.app.workspace.getLeaf(false);
      await leaf.openFile(created);
    }
    return created;
  }
}
