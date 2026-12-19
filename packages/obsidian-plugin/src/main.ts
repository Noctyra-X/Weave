import { MarkdownView, Menu, Notice, Plugin, TAbstractFile, TFile, debounce, requestUrl } from 'obsidian';
import {
  DEFAULT_HOME_WIDGETS,
  DEFAULT_SETTINGS,
  addMilestoneToMarkdown,
  addSubtaskToMarkdown,
  addTaskToMarkdown,
  appendRelatedLink,
  buildEmptyTasksMarkdown,
  classifyNote,
  computeTransition,
  isValidCountdownDate,
  localDate,
  mergeConfigFromFrontmatter,
  moveMilestoneBlockInMarkdown,
  moveTaskLineInMarkdown,
  moveTaskSectionInMarkdown,
  normalizeFolder,
  parseSharedConfig,
  removeBookmarkFromMarkdown,
  removeCountdownFromMarkdown,
  removeTaskLineFromMarkdown,
  renameTaskLineInMarkdown,
  renewCountdownInMarkdown,
  renderNoteTemplate,
  renderPlanTemplate,
  renderStudyNoteTemplate,
  replaceCategoryRulesInMarkdown,
  resolveTargetPath,
  sanitizeTitle,
  serializeBookmarksMarkdown,
  serializeCountdownsMarkdown,
  serializeMemoItems,
  serializeMemoMarkdown,
  type BookmarkInput,
  type CountdownCycle,
  type CountdownInput,
  type CountdownItem,
  type MemoItem,
  toggleMilestoneFocusInMarkdown,
  toggleMilestoneInMarkdown,
  toggleTaskInMarkdown,
  upsertBookmarkInMarkdown,
  upsertCountdownInMarkdown,
  type CategoryRule,
  type NoteContext,
  type PlanHorizon,
  type PlanStatus,
  type WeaveAction,
  type WeaveSettings,
  type SharedConfig,
} from './core';
import { removeBanner, renderBanner } from './banner';
import { WeaveHomeView, VIEW_TYPE_WEAVE_HOME } from './home-view';
import { CountdownEditModal } from './countdown-modal';
import { NewNoteModal } from './new-note-modal';
import { NewPlanModal, type NewPlanInput } from './new-plan-modal';
import { WeaveSettingTab } from './settings';

export default class WeavePlugin extends Plugin {
  settings: WeaveSettings = { ...DEFAULT_SETTINGS, homeWidgets: { ...DEFAULT_HOME_WIDGETS } };
  private localSettings: WeaveSettings = { ...DEFAULT_SETTINGS, homeWidgets: { ...DEFAULT_HOME_WIDGETS } };
  private recentSelfWrites = new Map<string, number>();
  private scheduleRefresh = debounce(() => {
    this.syncSettingsFromConfigNote();
    this.refreshAllBanners();
    this.refreshHomeViews();
  }, 150, true);

  private markSelfWrite(filePath: string): void {
    this.recentSelfWrites.set(filePath, Date.now());
  }

  private isRecentSelfWrite(filePath: string): boolean {
    const ts = this.recentSelfWrites.get(filePath);
    if (!ts) return false;
    if (Date.now() - ts < 650) return true;
    this.recentSelfWrites.delete(filePath);
    return false;
  }

  async onload(): Promise<void> {
    await this.loadSettings();

    this.registerView(VIEW_TYPE_WEAVE_HOME, (leaf) => new WeaveHomeView(leaf, this));
    this.addRibbonIcon('home', '打开 Weave 工作台', () => {
      void this.activateHomeView();
    });

    this.addSettingTab(new WeaveSettingTab(this.app, this));
    this.registerCommands();
    this.registerContextMenu();
    this.registerEvents();

    this.app.workspace.onLayoutReady(() => {
      this.syncSettingsFromConfigNote();
      this.refreshAllBanners();
      this.refreshHomeViews();
    });
  }

  onunload(): void {
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView) {
        removeBanner(leaf.view);
      }
    });
  }

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<WeaveSettings> | null;
    this.localSettings = {
      ...DEFAULT_SETTINGS,
      ...(stored || {}),
      homeWidgets: {
        ...DEFAULT_HOME_WIDGETS,
        ...(stored?.homeWidgets || {}),
      },
    };
    if (this.localSettings.noteTemplatePath === 'System/Templates/Note.md') {
      this.localSettings.noteTemplatePath = DEFAULT_SETTINGS.noteTemplatePath;
    }
    this.settings = { ...this.localSettings, homeWidgets: { ...this.localSettings.homeWidgets } };
  }

  /** 从 Vault 的 Assets/System/Config.md 热读取共享配置，覆盖目录和工作流开关 */
  syncSettingsFromConfigNote(): void {
    const cfgFile = this.app.vault.getAbstractFileByPath(this.localSettings.configNotePath);
    if (!(cfgFile instanceof TFile)) {
      this.settings = { ...this.localSettings };
      return;
    }
    const fm = this.app.metadataCache.getFileCache(cfgFile)?.frontmatter;
    this.settings = mergeConfigFromFrontmatter(this.localSettings, fm);
  }

  hasConfigNote(): boolean {
    return this.app.vault.getAbstractFileByPath(this.localSettings.configNotePath) instanceof TFile;
  }

  async openConfigNote(): Promise<void> {
    const cfgFile = this.app.vault.getAbstractFileByPath(this.localSettings.configNotePath);
    if (!(cfgFile instanceof TFile)) {
      new Notice(`找不到配置笔记：${this.localSettings.configNotePath}`);
      return;
    }
    await this.app.workspace.getLeaf(false).openFile(cfgFile);
  }

  async loadSharedConfig(): Promise<SharedConfig> {
    const cfgFile = this.app.vault.getAbstractFileByPath(this.localSettings.configNotePath);
    if (!(cfgFile instanceof TFile)) {
      return parseSharedConfig(null, '');
    }
    const fm = this.app.metadataCache.getFileCache(cfgFile)?.frontmatter;
    const content = await this.app.vault.read(cfgFile);
    return parseSharedConfig(fm, content);
  }

  async updateSharedConfig(key: string, value: unknown): Promise<void> {
    const cfgFile = this.app.vault.getAbstractFileByPath(this.localSettings.configNotePath);
    if (cfgFile instanceof TFile) {
      await this.app.fileManager.processFrontMatter(cfgFile, (fm) => {
        fm[key] = value;
      });
      this.syncSettingsFromConfigNote();
      this.refreshAllBanners();
    }
  }

  async saveCategoryRules(rules: CategoryRule[]): Promise<void> {
    const cleaned = rules
      .map((r) => ({
        category: sanitizeTitle(r.category, 30),
        guidance: r.guidance.trim(),
      }))
      .filter((r) => r.category.length > 0);
    if (!cleaned.length) {
      new Notice('至少需要保留 1 个 Notes 分类');
      return;
    }

    const cfgFile = this.app.vault.getAbstractFileByPath(this.localSettings.configNotePath);
    if (!(cfgFile instanceof TFile)) {
      new Notice(`找不到配置笔记：${this.localSettings.configNotePath}`);
      return;
    }

    // 去重分类名，保持优先级顺序
    const seen = new Set<string>();
    const uniqueRules: CategoryRule[] = [];
    for (const r of cleaned) {
      if (seen.has(r.category)) continue;
      seen.add(r.category);
      uniqueRules.push(r);
    }

    // 1. 更新正文里的分类归档指导表
    await this.app.vault.process(cfgFile, (content) => replaceCategoryRulesInMarkdown(content, uniqueRules));
    // 2. 同步更新 frontmatter 的 notes_categories 列表
    await this.app.fileManager.processFrontMatter(cfgFile, (fm) => {
      fm.notes_categories = uniqueRules.map((r) => r.category);
    });
    // 3. 如新增了尚不存在的一级分类目录，自动帮建（不删旧目录）
    const notesRoot = normalizeFolder(this.settings.notesFolder) || 'Notes';
    await this.ensureFolderExists(notesRoot);
    for (const r of uniqueRules) {
      await this.ensureFolderExists(`${notesRoot}/${r.category}`);
    }

    this.syncSettingsFromConfigNote();
    new Notice(`已保存 ${uniqueRules.length} 条分类归档指导到 Config.md`);
  }

  async saveSettings(): Promise<void> {
    this.localSettings = { ...this.settings, homeWidgets: { ...this.settings.homeWidgets } };
    await this.saveData(this.localSettings);
    this.syncSettingsFromConfigNote();
    this.refreshAllBanners();
    this.refreshHomeViews();
  }

  private getNoteContext(file: TFile | null): NoteContext | null {
    if (!file) return null;
    const cache = this.app.metadataCache.getFileCache(file);
    return classifyNote(file.path, cache?.frontmatter, this.settings);
  }

  private registerEvents(): void {
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.refreshAllBanners()));
    this.registerEvent(this.app.workspace.on('layout-change', () => this.refreshAllBanners()));
    this.registerEvent(
      this.app.metadataCache.on('changed', (file) => {
        if (file && this.isRecentSelfWrite(file.path)) return;
        this.scheduleRefresh();
      }),
    );
    this.registerEvent(
      this.app.vault.on('create', (file) => {
        if (file && this.isRecentSelfWrite(file.path)) return;
        this.scheduleRefresh();
      }),
    );
    this.registerEvent(
      this.app.vault.on('delete', (file) => {
        if (file && this.isRecentSelfWrite(file.path)) return;
        this.scheduleRefresh();
      }),
    );
    this.registerEvent(this.app.vault.on('rename', () => this.scheduleRefresh()));
  }

  private registerCommands(): void {
    this.addCommand({
      id: 'start-learning',
      name: '开始学习（设为 learning 并移入 Workbench）',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        const file = view?.file ?? null;
        const ctx = this.getNoteContext(file);
        const ok = !!ctx && (ctx.actions.includes('start-learning') || ctx.actions.includes('move-to-workbench'));
        if (!ok || !file) return false;
        if (!checking) {
          const action: WeaveAction = ctx.actions.includes('start-learning') ? 'start-learning' : 'move-to-workbench';
          void this.performAction(file, action, view ?? undefined);
        }
        return true;
      },
    });

    this.addCommand({
      id: 'mark-ready',
      name: '标记待入库（设为 ready）',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        const file = view?.file ?? null;
        const ctx = this.getNoteContext(file);
        if (!ctx || !file || !ctx.actions.includes('mark-ready')) return false;
        if (!checking) {
          void this.performAction(file, 'mark-ready', view ?? undefined);
        }
        return true;
      },
    });

    this.addCommand({
      id: 'revert-status',
      name: '撤回待入库状态',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        const file = view?.file ?? null;
        const ctx = this.getNoteContext(file);
        if (!ctx || !file || !ctx.actions.includes('revert')) return false;
        if (!checking) {
          void this.performAction(file, 'revert', view ?? undefined);
        }
        return true;
      },
    });

    this.addCommand({
      id: 'new-workbench-note',
      name: '新建手写笔记（Workbench）',
      callback: () => this.openNewNoteModal(),
    });

    this.addCommand({
      id: 'new-study-note-from-active',
      name: '基于当前笔记新建关联学习笔记',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        const file = view?.file ?? null;
        if (!file) return false;
        if (!checking) {
          void this.createStudyNoteForSource(file);
        }
        return true;
      },
    });

    this.addCommand({
      id: 'new-plan-note',
      name: '新建长期规划（Assets/Plans）',
      callback: () => this.openNewPlanModal(),
    });

    this.addCommand({
      id: 'open-tasks',
      name: '打开待办清单（Tasks.md）',
      callback: () => {
        void this.openTasksFile();
      },
    });

    this.addCommand({
      id: 'open-memo',
      name: '打开随手便签（Memo.md）',
      callback: () => {
        void this.openMemoFile();
      },
    });

    this.addCommand({
      id: 'open-bookmarks',
      name: '打开网址收藏（Bookmarks.md）',
      callback: () => {
        void this.openBookmarksFile();
      },
    });

    this.addCommand({
      id: 'new-countdown',
      name: '新建到期倒计时',
      callback: () => this.openCountdownModal(),
    });

    this.addCommand({
      id: 'open-countdowns',
      name: '打开到期倒计时（Countdowns.md）',
      callback: () => {
        void this.openCountdownsFile();
      },
    });

    this.addCommand({
      id: 'open-dashboard',
      name: '打开工作台主页',
      callback: () => {
        void this.activateHomeView();
      },
    });

    this.addCommand({
      id: 'open-home',
      name: '打开 Home.md',
      callback: () => {
        void this.openMarkdownHome();
      },
    });
  }

  private registerContextMenu(): void {
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu: Menu, abstractFile: TAbstractFile) => {
        if (!(abstractFile instanceof TFile)) return;
        const ctx = this.getNoteContext(abstractFile);
        if (!ctx) return;

        menu.addSeparator();
        if (ctx.actions.includes('start-learning')) {
          menu.addItem((item) =>
            item
              .setTitle('Weave: 开始学习')
              .setIcon('book-open')
              .onClick(() => void this.performAction(abstractFile, 'start-learning')),
          );
        } else if (ctx.actions.includes('move-to-workbench')) {
          menu.addItem((item) =>
            item
              .setTitle('Weave: 移入 Workbench')
              .setIcon('folder-input')
              .onClick(() => void this.performAction(abstractFile, 'move-to-workbench')),
          );
        }
        if (ctx.actions.includes('mark-ready')) {
          menu.addItem((item) =>
            item
              .setTitle(ctx.zone === 'inbox' ? 'Weave: 不学，直接待入库' : 'Weave: 标记待入库（ready）')
              .setIcon('check-circle')
              .onClick(() => void this.performAction(abstractFile, 'mark-ready')),
          );
        }
        if (ctx.actions.includes('revert')) {
          menu.addItem((item) =>
            item
              .setTitle(ctx.zone === 'inbox' ? 'Weave: 撤回待决定' : 'Weave: 撤回，继续编辑')
              .setIcon('undo')
              .onClick(() => void this.performAction(abstractFile, 'revert')),
          );
        }
      }),
    );
  }

  private async ensureFolderExists(folderPath: string): Promise<void> {
    const clean = normalizeFolder(folderPath);
    if (!clean) return;
    if (!this.app.vault.getAbstractFileByPath(clean)) {
      await this.app.vault.createFolder(clean);
    }
  }

  async performAction(file: TFile, action: WeaveAction, view?: MarkdownView): Promise<void> {
    const ctx = this.getNoteContext(file);
    if (!ctx) return;

    const plan = computeTransition(ctx, action, this.settings);
    if (!plan) return;

    try {
      await this.app.fileManager.processFrontMatter(file, (fm) => {
        fm.status = plan.nextStatus;
        fm.updated = plan.updated;
      });

      if (plan.moveToFolder) {
        await this.ensureFolderExists(plan.moveToFolder);
        const targetPath = resolveTargetPath(
          plan.moveToFolder,
          file.name,
          (candidate) => !!this.app.vault.getAbstractFileByPath(candidate),
        );
        if (targetPath !== file.path) {
          await this.app.fileManager.renameFile(file, targetPath);
        }
      }

      if (plan.jumpToHeading && view) {
        this.jumpToHeading(view, plan.jumpToHeading);
      }

      new Notice(plan.noticeText);
      this.scheduleRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`Weave 操作失败：${msg}`);
    }
  }

  private jumpToHeading(view: MarkdownView, heading: string): void {
    const editor = view.editor;
    if (!editor) return;
    const total = editor.lineCount();
    for (let i = 0; i < total; i++) {
      if (editor.getLine(i).trim() === heading) {
        let targetLine = Math.min(i + 1, total - 1);
        if (editor.getLine(targetLine).trim().startsWith('<!--')) {
          targetLine = Math.min(targetLine + 1, total - 1);
        }
        editor.setCursor({ line: targetLine, ch: 0 });
        editor.scrollIntoView({ from: { line: targetLine, ch: 0 }, to: { line: targetLine, ch: 0 } }, true);
        return;
      }
    }
  }

  async createWorkbenchNote(rawTitle: string): Promise<void> {
    const cleanTitle = sanitizeTitle(rawTitle);
    if (!cleanTitle) {
      new Notice('标题不能为空或只含非法字符');
      return;
    }

    const wb = normalizeFolder(this.settings.workbenchFolder) || 'Workbench';
    await this.ensureFolderExists(wb);

    let tplContent: string | null = null;
    const tplFile = this.app.vault.getAbstractFileByPath(this.settings.noteTemplatePath);
    if (tplFile instanceof TFile) {
      tplContent = await this.app.vault.read(tplFile);
    }

    const content = renderNoteTemplate(tplContent, cleanTitle, localDate());
    const targetPath = resolveTargetPath(
      wb,
      `${cleanTitle}.md`,
      (candidate) => !!this.app.vault.getAbstractFileByPath(candidate),
    );
    const created = await this.app.vault.create(targetPath, content);
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(created);

    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.editor) {
      const lastLine = Math.max(0, view.editor.lineCount() - 1);
      view.editor.setCursor({ line: lastLine, ch: view.editor.getLine(lastLine).length });
      view.editor.focus();
    }
    new Notice(`已新建手写笔记：${created.basename}`);
    this.scheduleRefresh();
  }

  async createStudyNoteForSource(sourceFile: TFile): Promise<void> {
    const wb = normalizeFolder(this.settings.workbenchFolder) || 'Workbench';
    await this.ensureFolderExists(wb);

    const cache = this.app.metadataCache.getFileCache(sourceFile);
    const rawTags = cache?.frontmatter?.tags;
    const sourceTags = Array.isArray(rawTags)
      ? rawTags.map((t) => String(t || '').trim()).filter(Boolean)
      : typeof rawTags === 'string' && rawTags.trim()
        ? [rawTags.trim()]
        : [];

    const today = localDate();
    const baseName = sanitizeTitle(`${sourceFile.basename} - 学习笔记`) || `学习笔记 ${today}`;
    const targetPath = resolveTargetPath(
      wb,
      `${baseName}.md`,
      (candidate) => !!this.app.vault.getAbstractFileByPath(candidate),
    );
    const content = renderStudyNoteTemplate(sourceFile.basename, sourceTags, today);
    const created = await this.app.vault.create(targetPath, content);

    // 反向在原笔记 frontmatter 的 related 中补上双向链接
    try {
      await this.app.fileManager.processFrontMatter(sourceFile, (fm) => {
        fm.related = appendRelatedLink(fm.related, created.basename);
        fm.updated = today;
      });
    } catch {
      // ignore if source frontmatter is non-standard
    }

    // 右侧分屏打开，方便对照原资料直接写学习笔记
    const leaf = this.app.workspace.getLeaf('split', 'vertical');
    await leaf.openFile(created);
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.editor) {
      const lastLine = Math.max(0, view.editor.lineCount() - 1);
      view.editor.setCursor({ line: lastLine, ch: view.editor.getLine(lastLine).length });
      view.editor.focus();
    }
    new Notice(`已新建关联学习笔记：${created.basename}`);
    this.scheduleRefresh();
  }

  openNewNoteModal(): void {
    new NewNoteModal(this.app, (title) => this.createWorkbenchNote(title)).open();
  }

  openNewPlanModal(): void {
    new NewPlanModal(this.app, (input) => this.createPlanNote(input)).open();
  }

  async ensureTasksFile(): Promise<TFile> {
    const tasksPath = this.settings.tasksFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Tasks.md';
    const existing = this.app.vault.getAbstractFileByPath(tasksPath);
    if (existing instanceof TFile) return existing;

    const slash = tasksPath.lastIndexOf('/');
    if (slash > 0) await this.ensureFolderExists(tasksPath.slice(0, slash));
    return await this.app.vault.create(tasksPath, buildEmptyTasksMarkdown(localDate()));
  }

  async openTasksFile(): Promise<void> {
    const file = await this.ensureTasksFile();
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.openFile(file);
  }

  async ensureMemoFile(): Promise<TFile> {
    const memoPath = this.settings.memoFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Memo.md';
    const existing = this.app.vault.getAbstractFileByPath(memoPath);
    if (existing instanceof TFile) return existing;

    const slash = memoPath.lastIndexOf('/');
    if (slash > 0) await this.ensureFolderExists(memoPath.slice(0, slash));
    this.markSelfWrite(memoPath);
    const created = await this.app.vault.create(memoPath, serializeMemoMarkdown('', localDate()));
    this.markSelfWrite(created.path);
    return created;
  }

  async openMemoFile(): Promise<void> {
    const file = await this.ensureMemoFile();
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.openFile(file);
  }

  async saveMemoItems(items: MemoItem[]): Promise<void> {
    const file = await this.ensureMemoFile();
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, () => serializeMemoItems(items, localDate()));
    this.markSelfWrite(file.path);
  }

  async saveMemoContent(body: string): Promise<void> {
    const file = await this.ensureMemoFile();
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, () => serializeMemoMarkdown(body, localDate()));
    this.markSelfWrite(file.path);
  }

  async ensureBookmarksFile(): Promise<TFile> {
    const bmPath =
      this.settings.bookmarksFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Bookmarks.md';
    const existing = this.app.vault.getAbstractFileByPath(bmPath);
    if (existing instanceof TFile) return existing;

    const slash = bmPath.lastIndexOf('/');
    if (slash > 0) await this.ensureFolderExists(bmPath.slice(0, slash));
    this.markSelfWrite(bmPath);
    const created = await this.app.vault.create(bmPath, serializeBookmarksMarkdown([], localDate()));
    this.markSelfWrite(created.path);
    return created;
  }

  async openBookmarksFile(): Promise<void> {
    const file = await this.ensureBookmarksFile();
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.openFile(file);
  }

  async saveBookmark(input: BookmarkInput): Promise<boolean> {
    const cleanUrl = String(input.url || '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      new Notice('请输入以 http:// 或 https:// 开头的有效网址');
      return false;
    }
    const file = await this.ensureBookmarksFile();
    let isUpdated = false;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) => {
      const res = upsertBookmarkInMarkdown(content, { ...input, url: cleanUrl }, localDate());
      isUpdated = res.updated;
      return res.markdown;
    });
    this.markSelfWrite(file.path);
    new Notice(isUpdated ? '已更新网址收藏' : '已收藏网址');
    await this.refreshHomeViewsNow();
    return true;
  }

  async fetchBookmarkPageMeta(url: string): Promise<{ title?: string; cover?: string; icon?: string }> {
    const cleanUrl = String(url || '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) return {};
    try {
      const resp = await requestUrl({
        url: cleanUrl,
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
        throw: false,
      });
      if (resp.status < 200 || resp.status >= 400 || !resp.text) return {};
      const headEnd = resp.text.search(/<\/head>/i);
      const html = headEnd > 0 ? resp.text.slice(0, headEnd + 7) : resp.text.slice(0, 300_000);
      const resolveUrl = (raw: string): string => {
        const s = raw.trim().replace(/&amp;/g, '&');
        if (!s || /^data:/i.test(s)) return '';
        try {
          const u = new URL(s, cleanUrl);
          return /^https?:$/i.test(u.protocol) ? u.href : '';
        } catch {
          return '';
        }
      };

      const pickMeta = (attrName: string, attrVal: string): string => {
        const re1 = new RegExp(
          `<meta[^>]+${attrName}=["']${attrVal}["'][^>]+content=["']([^"']+)["']`,
          'i',
        );
        const re2 = new RegExp(
          `<meta[^>]+content=["']([^"']+)["'][^>]+${attrName}=["']${attrVal}["']`,
          'i',
        );
        return (html.match(re1)?.[1] || html.match(re2)?.[1] || '').trim();
      };

      const ogTitle = pickMeta('property', 'og:title') || pickMeta('name', 'twitter:title');
      const rawTitle = ogTitle || (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
      const title = rawTitle.replace(/\s+/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim();

      const rawCover =
        pickMeta('property', 'og:image') ||
        pickMeta('property', 'og:image:secure_url') ||
        pickMeta('name', 'twitter:image') ||
        pickMeta('name', 'twitter:image:src');
      const cover = resolveUrl(rawCover);

      const linkTags = html.match(/<link\b[^>]*>/gi) || [];
      let bestIcon = '';
      let bestScore = 0;
      for (const tag of linkTags) {
        const rel = (tag.match(/\brel=["']([^"']+)["']/i)?.[1] || '').toLowerCase();
        if (!rel.includes('icon') || rel.includes('mask-icon')) continue;
        const href = tag.match(/\bhref=["']([^"']+)["']/i)?.[1] || '';
        const resolved = resolveUrl(href);
        if (!resolved) continue;
        const hasSizes = /\bsizes=["'][^"']+["']/i.test(tag);
        const isSvg = /\.svg(?:$|\?)/i.test(resolved);
        const sc = rel.includes('shortcut')
          ? 1
          : rel.includes('apple-touch-icon')
            ? 3
            : hasSizes || isSvg
              ? 4
              : 2;
        if (sc >= bestScore) {
          bestScore = sc;
          bestIcon = resolved;
        }
      }
      const icon = bestIcon;

      return {
        ...(title ? { title } : {}),
        ...(cover ? { cover } : {}),
        ...(icon ? { icon } : {}),
      };
    } catch {
      return {};
    }
  }

  async enrichBookmarkVisual(item: {
    url: string;
    title: string;
    category: string;
    note: string;
  }): Promise<boolean> {
    const meta = await this.fetchBookmarkPageMeta(item.url);
    if (!meta.cover && !meta.icon) {
      new Notice('该网页未提供公开封面图，保留默认图标样式');
      return false;
    }
    const file = await this.ensureBookmarksFile();
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) => {
      const res = upsertBookmarkInMarkdown(
        content,
        {
          url: item.url,
          title: item.title,
          category: item.category,
          note: item.note,
          ...(meta.cover ? { cover: meta.cover } : {}),
          ...(meta.icon ? { icon: meta.icon } : {}),
        },
        localDate(),
      );
      return res.markdown;
    });
    this.markSelfWrite(file.path);
    new Notice(meta.cover ? '已自动抓取网页封面图' : '已更新网站图标');
    await this.refreshHomeViewsNow();
    return true;
  }

  async removeBookmark(url: string): Promise<void> {
    const bmPath =
      this.settings.bookmarksFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Bookmarks.md';
    const file = this.app.vault.getAbstractFileByPath(bmPath);
    if (!(file instanceof TFile)) return;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) => removeBookmarkFromMarkdown(content, url, localDate()));
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async ensureCountdownsFile(): Promise<TFile> {
    const cdPath =
      this.settings.countdownsFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Countdowns.md';
    const existing = this.app.vault.getAbstractFileByPath(cdPath);
    if (existing instanceof TFile) return existing;

    const slash = cdPath.lastIndexOf('/');
    if (slash > 0) await this.ensureFolderExists(cdPath.slice(0, slash));
    this.markSelfWrite(cdPath);
    const created = await this.app.vault.create(cdPath, serializeCountdownsMarkdown([], localDate()));
    this.markSelfWrite(created.path);
    return created;
  }

  async openCountdownsFile(): Promise<void> {
    const file = await this.ensureCountdownsFile();
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.openFile(file);
  }

  openCountdownModal(initial?: CountdownItem | null): void {
    new CountdownEditModal(this.app, {
      initial: initial ?? null,
      onSubmit: (input) => this.saveCountdown(input),
      onDelete: initial ? (id) => this.removeCountdown(id) : undefined,
    }).open();
  }

  async saveCountdown(input: CountdownInput): Promise<boolean> {
    const cleanTitle = String(input.title || '').trim();
    const cleanDate = String(input.date || '').trim();
    if (!cleanTitle) {
      new Notice('请输入提醒名称');
      return false;
    }
    if (!isValidCountdownDate(cleanDate)) {
      new Notice('请选择有效的到期日期（YYYY-MM-DD）');
      return false;
    }
    const file = await this.ensureCountdownsFile();
    let isUpdated = false;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) => {
      const res = upsertCountdownInMarkdown(content, { ...input, title: cleanTitle, date: cleanDate }, localDate());
      isUpdated = res.updated;
      return res.markdown;
    });
    this.markSelfWrite(file.path);
    new Notice(isUpdated ? `已更新倒计时：${cleanTitle}` : `已添加倒计时：${cleanTitle}`);
    await this.refreshHomeViewsNow();
    return true;
  }

  async removeCountdown(id: string): Promise<void> {
    const cdPath =
      this.settings.countdownsFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Countdowns.md';
    const file = this.app.vault.getAbstractFileByPath(cdPath);
    if (!(file instanceof TFile)) return;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) => removeCountdownFromMarkdown(content, id, localDate()));
    this.markSelfWrite(file.path);
    new Notice('已删除倒计时');
    await this.refreshHomeViewsNow();
  }

  async renewCountdown(id: string, cycleOverride?: CountdownCycle): Promise<void> {
    const cdPath =
      this.settings.countdownsFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Countdowns.md';
    const file = this.app.vault.getAbstractFileByPath(cdPath);
    if (!(file instanceof TFile)) return;
    let nextDate = '';
    let itemTitle = '';
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) => {
      const res = renewCountdownInMarkdown(content, id, cycleOverride, localDate());
      if (res.item) {
        nextDate = res.item.date;
        itemTitle = res.item.title;
      }
      return res.markdown;
    });
    this.markSelfWrite(file.path);
    if (nextDate) {
      new Notice(`已续期「${itemTitle}」至 ${nextDate}`);
    }
    await this.refreshHomeViewsNow();
  }

  async promoteMemoItemToNote(item: MemoItem, remainingItems: MemoItem[]): Promise<void> {
    const body = item.body.trim();
    const titleSeed =
      item.title.trim() ||
      body
        .split(/\r?\n/)
        .map((l) => l.replace(/^#+\s*/, '').replace(/^[-*]\s*(?:\[[ xX]\]\s*)?/, '').trim())
        .find(Boolean) ||
      '';
    if (!titleSeed && !body) return;

    const rawTitle = titleSeed.slice(0, 36) || `便签 ${localDate()}`;
    const cleanTitle = sanitizeTitle(rawTitle) || `便签 ${localDate()}`;

    const wb = normalizeFolder(this.settings.workbenchFolder) || 'Workbench';
    await this.ensureFolderExists(wb);

    let tplContent: string | null = null;
    const tplFile = this.app.vault.getAbstractFileByPath(this.settings.noteTemplatePath);
    if (tplFile instanceof TFile) {
      tplContent = await this.app.vault.read(tplFile);
    }

    const baseContent = renderNoteTemplate(tplContent, cleanTitle, localDate()).trimEnd();
    const fullContent = body ? `${baseContent}\n\n${body}\n` : `${baseContent}\n`;
    const targetPath = resolveTargetPath(
      wb,
      `${cleanTitle}.md`,
      (candidate) => !!this.app.vault.getAbstractFileByPath(candidate),
    );
    const created = await this.app.vault.create(targetPath, fullContent);
    await this.saveMemoItems(remainingItems);
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.openFile(created);
    new Notice(`已将便签转为工作台草稿：${created.basename}`);
    await this.refreshHomeViewsNow();
  }

  async addTaskItem(text: string, section: 'today' | 'next' = 'next', dueDate = ''): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    const file = await this.ensureTasksFile();
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) =>
      addTaskToMarkdown(content, clean, section, dueDate, localDate()),
    );
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async toggleTaskItem(lineIndex: number): Promise<void> {
    const file = await this.ensureTasksFile();
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) => toggleTaskInMarkdown(content, lineIndex, localDate()));
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async moveTaskItemSection(lineIndex: number, targetSection: 'today' | 'next'): Promise<void> {
    const file = await this.ensureTasksFile();
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) =>
      moveTaskSectionInMarkdown(content, lineIndex, targetSection, localDate()),
    );
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async removeTaskItem(lineIndex: number): Promise<void> {
    const file = await this.ensureTasksFile();
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) =>
      removeTaskLineFromMarkdown(content, lineIndex, localDate()),
    );
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async renameTaskItem(lineIndex: number, newText: string): Promise<void> {
    const clean = newText.trim();
    if (!clean) return;
    const file = await this.ensureTasksFile();
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) =>
      renameTaskLineInMarkdown(content, lineIndex, clean, localDate()),
    );
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async reorderTaskItem(
    fromLineIndex: number,
    targetLineIndex: number,
    position: 'before' | 'after',
  ): Promise<void> {
    const file = await this.ensureTasksFile();
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) =>
      moveTaskLineInMarkdown(content, fromLineIndex, targetLineIndex, position, localDate()),
    );
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async togglePlanMilestone(filePath: string, lineIndex: number): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) =>
      toggleMilestoneInMarkdown(content, lineIndex, localDate()),
    );
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async togglePlanMilestoneFocus(filePath: string, lineIndex: number): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) =>
      toggleMilestoneFocusInMarkdown(content, lineIndex, localDate()),
    );
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async addPlanMilestone(filePath: string, text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) => addMilestoneToMarkdown(content, clean, localDate()));
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async addPlanSubtask(filePath: string, parentLineIndex: number, text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) =>
      addSubtaskToMarkdown(content, parentLineIndex, clean, localDate()),
    );
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async removePlanMilestone(filePath: string, lineIndex: number): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) => removeTaskLineFromMarkdown(content, lineIndex, localDate()));
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async renamePlanMilestone(filePath: string, lineIndex: number, newText: string): Promise<void> {
    const clean = newText.trim();
    if (!clean) return;
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) =>
      renameTaskLineInMarkdown(content, lineIndex, clean, localDate()),
    );
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async reorderPlanMilestone(
    filePath: string,
    fromLineIndex: number,
    targetLineIndex: number,
    position: 'before' | 'after',
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    this.markSelfWrite(file.path);
    await this.app.vault.process(file, (content) =>
      moveMilestoneBlockInMarkdown(content, fromLineIndex, targetLineIndex, position, localDate()),
    );
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async updatePlanMeta(
    filePath: string,
    patch: { status?: PlanStatus; horizon?: PlanHorizon; target_date?: string },
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    this.markSelfWrite(file.path);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (patch.status !== undefined) fm.status = patch.status;
      if (patch.horizon !== undefined) fm.horizon = patch.horizon;
      if (patch.target_date !== undefined) fm.target_date = patch.target_date;
      fm.updated = localDate();
    });
    this.markSelfWrite(file.path);
    await this.refreshHomeViewsNow();
  }

  async reorderPlans(orderedPaths: string[]): Promise<void> {
    for (let i = 0; i < orderedPaths.length; i++) {
      const file = this.app.vault.getAbstractFileByPath(orderedPaths[i]);
      if (!(file instanceof TFile)) continue;
      const nextOrder = i + 1;
      const curOrder = this.app.metadataCache.getFileCache(file)?.frontmatter?.order;
      if (curOrder === nextOrder) continue;
      this.markSelfWrite(file.path);
      await this.app.fileManager.processFrontMatter(file, (fm) => {
        fm.order = nextOrder;
      });
      this.markSelfWrite(file.path);
    }
    await this.refreshHomeViewsNow();
  }

  async deletePlanNote(filePath: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) return;
    const name = file.basename;
    this.markSelfWrite(file.path);
    await this.app.fileManager.trashFile(file);
    new Notice(`已将规划「${name}」移入回收站`);
    await this.refreshHomeViewsNow();
  }

  async createPlanNote(input: NewPlanInput): Promise<void> {
    const cleanTitle = sanitizeTitle(input.title);
    if (!cleanTitle) {
      new Notice('规划名称不能为空或只含非法字符');
      return;
    }

    const plansDir = normalizeFolder(this.settings.plansFolder) || 'Assets/Plans';
    await this.ensureFolderExists(plansDir);

    let tplContent: string | null = null;
    const tplFile = this.app.vault.getAbstractFileByPath(this.settings.planTemplatePath);
    if (tplFile instanceof TFile) {
      tplContent = await this.app.vault.read(tplFile);
    }

    const horizon: PlanHorizon = input.horizon || 'quarter';
    const content = renderPlanTemplate(
      tplContent,
      horizon,
      input.targetDate || '',
      localDate(),
      input.goal || '',
      input.milestones || [],
    );
    const targetPath = resolveTargetPath(
      plansDir,
      `${cleanTitle}.md`,
      (candidate) => !!this.app.vault.getAbstractFileByPath(candidate),
    );
    this.markSelfWrite(targetPath);
    const created = await this.app.vault.create(targetPath, content);
    this.markSelfWrite(created.path);
    new Notice(`已创建规划：${created.basename}`);
    await this.refreshHomeViewsNow();
  }

  openPluginSettings(): void {
    const setting = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
    if (!setting) return;
    setting.open();
    setting.openTabById(this.manifest.id);
  }

  async activateHomeView(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_WEAVE_HOME);
    if (existing.length > 0) {
      this.app.workspace.setActiveLeaf(existing[0], { focus: true });
      if (existing[0].view instanceof WeaveHomeView) {
        await existing[0].view.refresh();
      }
      return;
    }
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.setViewState({ type: VIEW_TYPE_WEAVE_HOME, active: true });
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  async openMarkdownHome(): Promise<void> {
    const home = this.app.vault.getAbstractFileByPath(this.settings.homePath);
    if (!(home instanceof TFile)) {
      new Notice(`找不到主页文件：${this.settings.homePath}`);
      return;
    }
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.openFile(home);
  }

  private refreshHomeViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WEAVE_HOME)) {
      if (leaf.view instanceof WeaveHomeView) {
        void leaf.view.refresh();
      }
    }
  }

  private async refreshHomeViewsNow(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WEAVE_HOME)) {
      if (leaf.view instanceof WeaveHomeView) {
        tasks.push(leaf.view.refresh());
      }
    }
    await Promise.all(tasks);
  }

  private refreshAllBanners(): void {
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (!(leaf.view instanceof MarkdownView)) return;
      if (!this.settings.showBanner) {
        removeBanner(leaf.view);
        return;
      }
      const file = leaf.view.file;
      const ctx = this.getNoteContext(file);
      renderBanner(
        leaf.view,
        file,
        ctx,
        (f, act, v) => this.performAction(f, act, v),
        (f) => this.createStudyNoteForSource(f),
      );
    });
  }
}
