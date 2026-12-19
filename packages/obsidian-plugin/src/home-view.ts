import { App, ItemView, Modal, Notice, TFile, WorkspaceLeaf, setIcon } from 'obsidian';
import {
  buildActivityCounts,
  buildCalendarMonth,
  buildHeatmapWeeks,
  buildHomeModel,
  collectBookmarkCategories,
  computeCountdownStatus,
  computeReorderedPlanPaths,
  extractBookmarkHost,
  filterFiledItems,
  getRecentItems,
  isInFolder,
  localDate,
  parseBookmarksMarkdown,
  parseCountdownsMarkdown,
  parseMemoItems,
  parsePlanNote,
  parseTasksMarkdown,
  pickFirstImageEmbed,
  searchHomeItems,
  sortCountdowns,
  sortPlanItems,
  UNCLASSIFIED_BOOKMARK_CATEGORY,
  type BookmarkInput,
  type BookmarkItem,
  type CategoryRule,
  type CountdownCycle,
  type CountdownItem,
  type HomeItem,
  type HomeModel,
  type MemoColor,
  type MemoItem,
  type PlanHorizon,
  type PlanItem,
  type PlanMilestone,
  type PlanStatus,
  type TaskItem,
  type TasksModel,
  type WeaveAction,
} from './core';
import type WeavePlugin from './main';

export const VIEW_TYPE_WEAVE_HOME = 'weave-home-view';

type HomeTab = 'overview' | 'plans' | 'memo' | 'bookmarks' | 'inbox' | 'workbench' | 'ready' | 'notes';
type InboxSubFilter = 'all' | 'learn' | 'skip' | 'triage';
type PlanFilter = 'active' | 'paused' | 'done' | 'all';
type MemoColorFilter = 'all' | MemoColor;
type ViewLayout = 'cards' | 'list';

const HORIZON_LABELS: Record<PlanHorizon, string> = {
  quarter: '季度',
  year: '年度',
  long: '长期',
};

const PLAN_STATUS_LABELS: Record<PlanStatus, string> = {
  active: '进行中',
  paused: '暂停',
  done: '已完成',
};

const WEEKDAYS_SHORT = ['一', '二', '三', '四', '五', '六', '日'];
const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const ORIGIN_META: Record<string, { label: string; icon: string; tone: string }> = {
  clip: { label: '剪藏', icon: 'globe', tone: 'blue' },
  rss: { label: 'RSS', icon: 'rss', tone: 'orange' },
  video: { label: '视频', icon: 'play-circle', tone: 'pink' },
  pdf: { label: 'PDF', icon: 'file-text', tone: 'red' },
  human: { label: '手写', icon: 'pen-line', tone: 'purple' },
  agent: { label: 'Agent', icon: 'sparkles', tone: 'teal' },
};

const CATEGORY_META: Record<string, { icon: string; tone: string }> = {
  ai: { icon: 'sparkles', tone: 'purple' },
  dev: { icon: 'code-2', tone: 'blue' },
  photography: { icon: 'camera', tone: 'orange' },
  projects: { icon: 'folder-kanban', tone: 'green' },
  tools: { icon: 'wrench', tone: 'teal' },
  life: { icon: 'coffee', tone: 'pink' },
  game: { icon: 'gamepad-2', tone: 'red' },
};

function getOriginMeta(origin: string): { label: string; icon: string; tone: string } {
  return ORIGIN_META[origin.toLowerCase()] || { label: origin || '笔记', icon: 'file-text', tone: 'neutral' };
}

function getCategoryMeta(category: string): { icon: string; tone: string } {
  return CATEGORY_META[category.toLowerCase()] || { icon: 'folder', tone: 'neutral' };
}

function formatTagShort(tag: string): string {
  return tag.startsWith('topic/') ? tag.slice(6) : tag;
}

function formatRelativeDate(item: HomeItem, now: Date = new Date()): string {
  if (item.mtime > 0) {
    const diffDays = Math.floor((now.getTime() - item.mtime) / 86_400_000);
    if (diffDays <= 0) return '今天';
    if (diffDays === 1) return '昨天';
    if (diffDays < 7) return `${diffDays} 天前`;
  }
  const d = item.filed || item.updated || item.created;
  if (d && d.length >= 10) return d.slice(5);
  return d || '';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function iconEl(parent: HTMLElement, name: string, cls = 'weave-ico'): HTMLElement {
  const span = parent.createSpan({ cls });
  setIcon(span, name);
  return span;
}

class ConfirmDeletePlanModal extends Modal {
  private readonly planName: string;
  private readonly milestoneCount: number;
  private readonly onConfirm: () => Promise<void>;

  constructor(app: App, planName: string, milestoneCount: number, onConfirm: () => Promise<void>) {
    super(app);
    this.planName = planName;
    this.milestoneCount = milestoneCount;
    this.onConfirm = onConfirm;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('weave-new-note-modal');
    contentEl.createEl('h3', { text: `删除规划「${this.planName}」？` });
    contentEl.createEl('p', {
      text: this.milestoneCount > 0
        ? `该规划文件（含 ${this.milestoneCount} 条里程碑）将被移入回收站，可随时恢复。`
        : '该规划文件将被移入回收站，可随时恢复。',
      cls: 'weave-muted-note',
    });

    const footer = contentEl.createDiv({ cls: 'weave-modal-footer' });
    const cancelBtn = footer.createEl('button', { type: 'button', text: '取消' });
    const confirmBtn = footer.createEl('button', { type: 'button', text: '移入回收站', cls: 'mod-warning' });

    cancelBtn.addEventListener('click', () => this.close());
    confirmBtn.addEventListener('click', () => {
      confirmBtn.disabled = true;
      void this.onConfirm().finally(() => this.close());
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

const BOOKMARK_TONES = ['indigo', 'teal', 'amber', 'rose', 'sky', 'violet'] as const;

function getBookmarkTone(host: string): string {
  let h = 0;
  for (let i = 0; i < host.length; i++) {
    h = (h * 31 + host.charCodeAt(i)) >>> 0;
  }
  return BOOKMARK_TONES[h % BOOKMARK_TONES.length];
}

function getBookmarkFaviconSources(item: BookmarkItem): string[] {
  const out: string[] = [];
  if (item.icon && /^https?:\/\//i.test(item.icon)) out.push(item.icon);
  try {
    const u = new URL(item.url);
    out.push(`${u.origin}/favicon.ico`);
  } catch {
    // ignore invalid url
  }
  return out;
}

class BookmarkEditModal extends Modal {
  private readonly initial: Partial<BookmarkItem> | null;
  private readonly categories: string[];
  private readonly onFetchMeta: (url: string) => Promise<{ title?: string; cover?: string; icon?: string }>;
  private readonly onSubmit: (input: BookmarkInput) => Promise<boolean>;

  constructor(
    app: App,
    categories: string[],
    initial: Partial<BookmarkItem> | null,
    onFetchMeta: (url: string) => Promise<{ title?: string; cover?: string; icon?: string }>,
    onSubmit: (input: BookmarkInput) => Promise<boolean>,
  ) {
    super(app);
    this.categories = categories;
    this.initial = initial;
    this.onFetchMeta = onFetchMeta;
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('weave-bm-modal');

    const isEdit = Boolean(this.initial?.url);
    contentEl.createEl('h3', { text: isEdit ? '编辑网址收藏' : '收藏网址' });

    const form = contentEl.createDiv({ cls: 'weave-bm-form' });
    let fetchedIcon: string | undefined = this.initial?.icon;

    const urlField = form.createDiv({ cls: 'weave-bm-field' });
    urlField.createEl('label', { text: '网址 URL', cls: 'weave-bm-label' });
    const urlRow = urlField.createDiv({ cls: 'weave-bm-url-row' });
    const urlInput = urlRow.createEl('input', {
      type: 'url',
      cls: 'weave-bm-input',
      attr: { placeholder: 'https://example.com' },
    });
    urlInput.value = this.initial?.url || '';
    const fetchBtn = urlRow.createEl('button', {
      type: 'button',
      text: '自动抓取',
      cls: 'weave-bm-fetch-btn',
      attr: { title: '自动读取网页标题、图标与封面图' },
    });

    const titleField = form.createDiv({ cls: 'weave-bm-field' });
    titleField.createEl('label', { text: '标题', cls: 'weave-bm-label' });
    const titleInput = titleField.createEl('input', {
      type: 'text',
      cls: 'weave-bm-input',
      attr: { placeholder: '网页名称（留空则使用域名）' },
    });
    titleInput.value = this.initial?.title || '';

    const coverField = form.createDiv({ cls: 'weave-bm-field' });
    coverField.createEl('label', { text: '封面图（可选，支持本地路径或图片链接）', cls: 'weave-bm-label' });
    const coverInput = coverField.createEl('input', {
      type: 'text',
      cls: 'weave-bm-input',
      attr: { placeholder: '浏览器插件收藏会自动截首屏封面，或点上方「自动抓取」' },
    });
    coverInput.value = this.initial?.cover || '';

    fetchBtn.addEventListener('click', () => {
      const rawUrl = urlInput.value.trim();
      const normalized = rawUrl && !/^https?:\/\//i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
      if (!/^https?:\/\//i.test(normalized)) {
        new Notice('请先输入有效网址');
        return;
      }
      fetchBtn.disabled = true;
      fetchBtn.setText('抓取中…');
      void this.onFetchMeta(normalized)
        .then((meta) => {
          if (meta.title && !titleInput.value.trim()) titleInput.value = meta.title;
          if (meta.cover) coverInput.value = meta.cover;
          if (meta.icon) fetchedIcon = meta.icon;
          if (meta.cover || meta.title) new Notice('已抓取网页信息');
          else new Notice('未识别到公开封面图，将使用网站图标样式');
        })
        .finally(() => {
          fetchBtn.disabled = false;
          fetchBtn.setText('自动抓取');
        });
    });

    const catField = form.createDiv({ cls: 'weave-bm-field' });
    catField.createEl('label', { text: '分类（可选）', cls: 'weave-bm-label' });
    const catList = [...this.categories];
    const initCat = this.initial?.category || '';
    let selectedCat =
      initCat && initCat !== UNCLASSIFIED_BOOKMARK_CATEGORY && initCat !== '未分类' ? initCat : '';
    if (selectedCat && !catList.includes(selectedCat)) catList.unshift(selectedCat);

    const pillWrap = catField.createDiv({ cls: 'weave-bm-cat-pills' });
    const customCatInput = catField.createEl('input', {
      type: 'text',
      cls: 'weave-bm-input weave-bm-cat-custom',
      attr: { placeholder: '或输入新分类名…' },
    });
    const renderPills = () => {
      pillWrap.empty();
      for (const c of catList) {
        const btn = pillWrap.createEl('button', {
          type: 'button',
          text: c,
          cls: `weave-chip${selectedCat === c ? ' is-active' : ''}`,
        });
        btn.addEventListener('click', () => {
          selectedCat = selectedCat === c ? '' : c;
          customCatInput.value = '';
          renderPills();
        });
      }
    };
    renderPills();
    customCatInput.addEventListener('input', () => {
      const v = customCatInput.value.trim();
      if (v) {
        selectedCat = v;
        pillWrap.querySelectorAll('.weave-chip.is-active').forEach((el) => el.removeClass('is-active'));
      }
    });

    const noteField = form.createDiv({ cls: 'weave-bm-field' });
    noteField.createEl('label', { text: '备注（可选）', cls: 'weave-bm-label' });
    const noteInput = noteField.createEl('input', {
      type: 'text',
      cls: 'weave-bm-input',
      attr: { placeholder: '一句话说明为什么收藏…' },
    });
    noteInput.value = this.initial?.note || '';

    const footer = contentEl.createDiv({ cls: 'weave-modal-footer' });
    const cancelBtn = footer.createEl('button', { type: 'button', text: '取消' });
    const saveBtn = footer.createEl('button', {
      type: 'button',
      text: isEdit ? '保存修改' : '收藏',
      cls: 'mod-cta',
    });

    const doSubmit = async () => {
      const rawUrl = urlInput.value.trim();
      const normalized = rawUrl && !/^https?:\/\//i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
      const title = titleInput.value.trim() || extractBookmarkHost(normalized);
      const category = customCatInput.value.trim() || selectedCat;
      const cover = coverInput.value.trim();
      saveBtn.disabled = true;
      const ok = await this.onSubmit({
        url: normalized,
        title,
        category,
        note: noteInput.value.trim(),
        cover,
        ...(fetchedIcon !== undefined ? { icon: fetchedIcon } : {}),
        previousUrl: this.initial?.url,
      });
      saveBtn.disabled = false;
      if (ok) this.close();
    };

    cancelBtn.addEventListener('click', () => this.close());
    saveBtn.addEventListener('click', () => void doSubmit());
    contentEl.addEventListener('keydown', (evt) => {
      if ((evt.ctrlKey || evt.metaKey) && evt.key === 'Enter') {
        evt.preventDefault();
        void doSubmit();
      }
    });

    window.requestAnimationFrame(() => {
      if (isEdit) titleInput.focus();
      else urlInput.focus();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class WeaveHomeView extends ItemView {
  private readonly plugin: WeavePlugin;
  private activeTab: HomeTab = 'overview';
  private inboxFilter: InboxSubFilter = 'all';
  private notesFilter = 'ALL';
  private globalQuery = '';
  private inboxLayout: ViewLayout = 'list';
  private workbenchLayout: ViewLayout = 'cards';
  private notesLayout: ViewLayout = 'cards';
  private planFilter: PlanFilter = 'active';
  private newTaskDueDate = '';
  private activeSubtaskParent: { planPath: string; parentLineIndex: number } | null = null;
  private pendingFocusKey: string | null = null;
  private collapsedMilestones = new Set<string>();
  private dragState:
    | { kind: 'task'; lineIndex: number }
    | { kind: 'milestone'; planPath: string; lineIndex: number }
    | { kind: 'plan'; planPath: string }
    | null = null;
  private calYear = new Date().getFullYear();
  private calMonth = new Date().getMonth();

  private notesCategories: string[] = [];
  private categoryRules: CategoryRule[] = [];
  private currentModel: HomeModel = { inbox: [], workbench: [], ready: [], filed: [], triageCount: 0 };
  private tasksModel: TasksModel = { today: [], next: [], done: [] };
  private plansList: PlanItem[] = [];
  private memoItems: MemoItem[] = [];
  private activeMemoId: string | null = null;
  private memoColorFilter: MemoColorFilter = 'all';
  private memoSaveTimer: number | null = null;
  private memoOutsideCleanup: (() => void) | null = null;
  private bookmarkItems: BookmarkItem[] = [];
  private bookmarkCatFilter = 'ALL';
  private countdownItems: CountdownItem[] = [];
  private countdownsByDate: Record<string, string[]> = {};
  private countdownsExpanded = false;
  private resolvedIconCache = new Map<string, string>();
  private iconFetchInflight = new Map<string, Promise<string>>();
  private dueCountsByDate: Record<string, number> = {};
  private activityCounts: Record<string, number> = {};
  private renderToken = 0;

  private navEl: HTMLElement | null = null;
  private bodyEl: HTMLElement | null = null;
  private searchInputEl: HTMLInputElement | null = null;
  private searchClearEl: HTMLButtonElement | null = null;
  private clockTimeEl: HTMLElement | null = null;
  private clockSecEl: HTMLElement | null = null;
  private clockDateEl: HTMLElement | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: WeavePlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_WEAVE_HOME;
  }

  getDisplayText(): string {
    return 'Weave 工作台';
  }

  getIcon(): string {
    return 'home';
  }

  async onOpen(): Promise<void> {
    this.buildShell();
    this.registerInterval(
      window.setInterval(() => {
        this.updateClockDisplay();
      }, 1000),
    );
    await this.refresh();
  }

  async onClose(): Promise<void> {
    this.clearMemoOutsideCollapse();
    if (this.memoSaveTimer !== null) {
      window.clearTimeout(this.memoSaveTimer);
      this.memoSaveTimer = null;
    }
    this.contentEl.empty();
    this.navEl = null;
    this.bodyEl = null;
    this.searchInputEl = null;
    this.searchClearEl = null;
    this.clockTimeEl = null;
    this.clockSecEl = null;
    this.clockDateEl = null;
  }

  async refresh(): Promise<void> {
    const token = ++this.renderToken;
    const shared = await this.plugin.loadSharedConfig();
    if (token !== this.renderToken) return;

    this.notesCategories = shared.notes_categories;
    this.categoryRules = shared.category_rules;

    const files = this.app.vault.getMarkdownFiles();
    const records = files.map((f) => {
      const cache = this.app.metadataCache.getFileCache(f);
      const fm = cache?.frontmatter;
      const cover = this.resolveCoverUrl(f, fm, cache?.embeds);
      return {
        path: f.path,
        basename: f.basename,
        mtime: f.stat.mtime,
        ctime: f.stat.ctime,
        cover,
        fm,
      };
    });
    this.currentModel = buildHomeModel(records, this.plugin.settings);
    this.activityCounts = buildActivityCounts(records, this.plugin.settings);

    // 读取 Plans/Tasks.md 与 Plans/*.md 长期规划
    const tasksPath = this.plugin.settings.tasksFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Tasks.md';
    const tasksFile = this.app.vault.getAbstractFileByPath(tasksPath);
    if (tasksFile instanceof TFile) {
      const md = await this.app.vault.read(tasksFile);
      if (token !== this.renderToken) return;
      this.tasksModel = parseTasksMarkdown(md);
    } else {
      this.tasksModel = { today: [], next: [], done: [] };
    }

    const dueMap: Record<string, number> = {};
    for (const t of [...this.tasksModel.today, ...this.tasksModel.next]) {
      if (t.dueDate) dueMap[t.dueDate] = (dueMap[t.dueDate] || 0) + 1;
    }
    this.dueCountsByDate = dueMap;

    const memoPath = this.plugin.settings.memoFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Memo.md';
    const memoFile = this.app.vault.getAbstractFileByPath(memoPath);
    if (memoFile instanceof TFile) {
      const md = await this.app.vault.read(memoFile);
      if (token !== this.renderToken) return;
      this.memoItems = parseMemoItems(md, localDate());
    } else {
      this.memoItems = [];
    }
    if (this.activeMemoId && !this.memoItems.some((m) => m.id === this.activeMemoId)) {
      this.activeMemoId = null;
    }

    const bookmarksPath =
      this.plugin.settings.bookmarksFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Bookmarks.md';
    const bookmarksFile = this.app.vault.getAbstractFileByPath(bookmarksPath);
    if (bookmarksFile instanceof TFile) {
      const md = await this.app.vault.read(bookmarksFile);
      if (token !== this.renderToken) return;
      this.bookmarkItems = parseBookmarksMarkdown(md);
    } else {
      this.bookmarkItems = [];
    }
    if (
      this.bookmarkCatFilter !== 'ALL' &&
      !this.bookmarkItems.some((b) => b.category === this.bookmarkCatFilter)
    ) {
      this.bookmarkCatFilter = 'ALL';
    }

    const countdownsPath =
      this.plugin.settings.countdownsFile.replace(/\\/g, '/').replace(/^\/+/, '') || 'Assets/Plans/Countdowns.md';
    const countdownsFile = this.app.vault.getAbstractFileByPath(countdownsPath);
    if (countdownsFile instanceof TFile) {
      const md = await this.app.vault.read(countdownsFile);
      if (token !== this.renderToken) return;
      this.countdownItems = sortCountdowns(parseCountdownsMarkdown(md), localDate());
    } else {
      this.countdownItems = [];
    }

    const cdByDate: Record<string, string[]> = {};
    for (const cd of this.countdownItems) {
      dueMap[cd.date] = (dueMap[cd.date] || 0) + 1;
      if (!cdByDate[cd.date]) cdByDate[cd.date] = [];
      cdByDate[cd.date].push(cd.title);
    }
    this.countdownsByDate = cdByDate;
    this.dueCountsByDate = dueMap;

    const plansFolder = this.plugin.settings.plansFolder;
    const planFiles = files.filter(
      (f) =>
        isInFolder(f.path, plansFolder) &&
        f.path !== tasksPath &&
        f.path !== memoPath &&
        f.path !== bookmarksPath &&
        f.path !== countdownsPath,
    );
    const loadedPlans: PlanItem[] = [];
    for (const pf of planFiles) {
      const cache = this.app.metadataCache.getFileCache(pf);
      const md = await this.app.vault.read(pf);
      if (token !== this.renderToken) return;
      loadedPlans.push(parsePlanNote(pf.path, pf.basename, cache?.frontmatter, md, pf.stat.mtime, pf.stat.ctime));
    }
    this.plansList = sortPlanItems(loadedPlans);

    if (
      this.notesFilter !== 'ALL' &&
      this.notesFilter !== 'HUMAN' &&
      !this.notesCategories.includes(this.notesFilter)
    ) {
      this.notesFilter = 'ALL';
    }

    if (!this.bodyEl) this.buildShell();
    this.renderDynamic();
  }

  private resolveCoverUrl(
    file: TFile,
    fm: Record<string, unknown> | undefined,
    embeds: Array<{ link?: string }> | undefined,
  ): string {
    const fmCover = typeof fm?.cover === 'string'
      ? fm.cover.trim()
      : typeof fm?.banner === 'string'
        ? fm.banner.trim()
        : '';
    let link = fmCover.replace(/^\[\[|\]\]$/g, '').split('|')[0].trim();
    if (link && /^https?:\/\//i.test(link)) return link;
    if (!link) link = pickFirstImageEmbed(embeds);
    if (!link) return '';

    const target = this.app.metadataCache.getFirstLinkpathDest(link, file.path);
    if (target instanceof TFile) {
      return this.app.vault.getResourcePath(target);
    }
    return '';
  }

  /** 极简单行顶栏外壳（零废话文案，不丢搜索焦点） */
  private buildShell(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('weave-home');

    const wrap = root.createDiv({ cls: 'weave-home-wrap' });

    // 单行顶栏：左分段导航 · 右搜索 + 精简动作
    const topBar = wrap.createDiv({ cls: 'weave-topbar' });
    this.navEl = topBar.createDiv({ cls: 'weave-nav-slot' });

    const rightBox = topBar.createDiv({ cls: 'weave-topbar-right' });

    const searchBox = rightBox.createDiv({ cls: 'weave-global-search' });
    iconEl(searchBox, 'search', 'weave-search-ico');
    const searchInput = searchBox.createEl('input', {
      type: 'text',
      cls: 'weave-global-search-input',
      value: this.globalQuery,
      attr: { placeholder: '搜索…' },
    });
    const clearBtn = searchBox.createEl('button', {
      type: 'button',
      cls: 'weave-search-clear',
      attr: { 'aria-label': '清空搜索' },
    });
    setIcon(clearBtn, 'x');
    clearBtn.style.display = this.globalQuery ? 'inline-flex' : 'none';

    searchInput.addEventListener('input', () => {
      this.globalQuery = searchInput.value;
      clearBtn.style.display = this.globalQuery ? 'inline-flex' : 'none';
      this.renderBody();
    });
    clearBtn.addEventListener('click', () => {
      this.globalQuery = '';
      searchInput.value = '';
      clearBtn.style.display = 'none';
      searchInput.focus();
      this.renderBody();
    });
    this.searchInputEl = searchInput;
    this.searchClearEl = clearBtn;

    const actions = rightBox.createDiv({ cls: 'weave-topbar-actions' });
    const newBtn = actions.createEl('button', {
      type: 'button',
      cls: 'weave-cta-btn',
      attr: { title: '新建手写笔记（Workbench）' },
    });
    iconEl(newBtn, 'plus', 'weave-btn-ico');
    newBtn.createSpan({ text: '新建' });
    newBtn.addEventListener('click', () => this.plugin.openNewNoteModal());

    this.createIconAction(actions, 'settings', 'Weave 设置', () => {
      this.plugin.openPluginSettings();
    });

    // 主内容区
    this.bodyEl = wrap.createDiv({ cls: 'weave-home-body' });
  }

  private createIconAction(parent: HTMLElement, iconName: string, title: string, onClick: () => void): void {
    const btn = parent.createEl('button', {
      type: 'button',
      cls: 'weave-square-btn',
      attr: { title, 'aria-label': title },
    });
    setIcon(btn, iconName);
    btn.addEventListener('click', onClick);
  }

  private renderDynamic(): void {
    this.renderNav();
    this.renderBody();
  }

  private renderNav(): void {
    if (!this.navEl) return;
    this.navEl.empty();
    const m = this.currentModel;

    const openTaskCount =
      this.tasksModel.today.length + this.getFocusedPlanMilestones().length + this.tasksModel.next.length;
    const memoCount = this.memoItems.filter((it) => it.title.trim() || it.body.trim()).length;
    const segGroup = this.navEl.createDiv({ cls: 'weave-seg-group' });
    const tabs: Array<{ id: HomeTab; label: string; icon: string; count?: number; accent?: boolean }> = [
      { id: 'overview', label: '总览', icon: 'layout-grid' },
      { id: 'plans', label: '规划', icon: 'target', count: openTaskCount },
      { id: 'memo', label: '便签', icon: 'sticky-note', count: memoCount },
      { id: 'bookmarks', label: '收藏', icon: 'bookmark', count: this.bookmarkItems.length },
      { id: 'inbox', label: '收集箱', icon: 'inbox', count: m.inbox.length },
      { id: 'workbench', label: '工作台', icon: 'book-open', count: m.workbench.length },
      { id: 'ready', label: '待入库', icon: 'rocket', count: m.ready.length, accent: m.ready.length > 0 },
      { id: 'notes', label: '知识库', icon: 'library', count: m.filed.length },
    ];

    for (const t of tabs) {
      const btn = segGroup.createEl('button', {
        type: 'button',
        cls: `weave-seg-btn${this.activeTab === t.id ? ' is-active' : ''}`,
      });
      iconEl(btn, t.icon, 'weave-seg-ico');
      btn.createSpan({ text: t.label });
      if (typeof t.count === 'number' && t.count > 0) {
        btn.createSpan({
          text: String(t.count),
          cls: `weave-seg-badge${t.accent ? ' is-accent' : ''}`,
        });
      }
      btn.addEventListener('click', () => {
        if (this.activeTab === t.id) return;
        this.activeTab = t.id;
        this.renderNav();
        this.renderBody();
      });
    }
  }

  private clearMemoOutsideCollapse(): void {
    this.memoOutsideCleanup?.();
    this.memoOutsideCleanup = null;
  }

  private bindMemoOutsideCollapse(onCollapse: () => void): void {
    this.clearMemoOutsideCollapse();
    if (!this.activeMemoId) return;
    const doc = this.contentEl.ownerDocument;
    const handler = (evt: MouseEvent) => {
      if (!this.activeMemoId) {
        this.clearMemoOutsideCollapse();
        return;
      }
      const target = evt.target as HTMLElement | null;
      if (!target) return;
      // 点在当前正在编辑的卡片内部、其它便签卡片（交由其自身切换）或新建按钮上时不拦截
      if (
        target.closest(
          '.weave-memo-item.is-editing, .weave-memo-gallery-card.is-editing, .weave-memo-item, .weave-memo-gallery-card, .weave-memo-add-trigger',
        )
      ) {
        return;
      }
      this.clearMemoOutsideCollapse();
      onCollapse();
    };
    doc.addEventListener('mousedown', handler);
    this.memoOutsideCleanup = () => doc.removeEventListener('mousedown', handler);
  }

  private renderBody(): void {
    if (!this.bodyEl) return;
    this.clearMemoOutsideCollapse();

    // 保留滚动位置与正在输入的草稿/焦点，避免刷新跳动或吞字
    const savedScroll = this.contentEl.scrollTop;
    let activeInputSnapshot: {
      key: string;
      value: string;
      start: number | null;
      end: number | null;
    } | null = null;
    const activeEl = document.activeElement;
    if (
      (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement) &&
      this.bodyEl.contains(activeEl) &&
      activeEl.dataset.weaveFocusKey
    ) {
      activeInputSnapshot = {
        key: activeEl.dataset.weaveFocusKey,
        value: activeEl.value,
        start: activeEl.selectionStart,
        end: activeEl.selectionEnd,
      };
    }

    this.bodyEl.empty();
    this.clockTimeEl = null;
    this.clockSecEl = null;
    this.clockDateEl = null;

    const q = this.globalQuery.trim();
    if (q && this.activeTab === 'overview') {
      this.renderGlobalSearchResults(this.bodyEl, q);
    } else if (this.activeTab === 'overview') {
      this.renderOverviewBento(this.bodyEl);
    } else if (this.activeTab === 'plans') {
      this.renderPlansTab(this.bodyEl);
    } else if (this.activeTab === 'memo') {
      this.renderMemoTab(this.bodyEl);
    } else if (this.activeTab === 'bookmarks') {
      this.renderBookmarksTab(this.bodyEl);
    } else if (this.activeTab === 'inbox') {
      this.renderInboxPanel(this.bodyEl);
    } else if (this.activeTab === 'workbench') {
      this.renderWorkbenchPanel(this.bodyEl);
    } else if (this.activeTab === 'ready') {
      this.renderReadyPanel(this.bodyEl);
    } else {
      this.renderNotesPanel(this.bodyEl);
    }

    this.contentEl.scrollTop = savedScroll;

    const targetFocusKey = this.pendingFocusKey;
    this.pendingFocusKey = null;
    if (targetFocusKey) {
      const nextInput = this.findInputByFocusKey(targetFocusKey);
      if (nextInput) nextInput.focus({ preventScroll: true });
    } else if (activeInputSnapshot) {
      const sameInput = this.findInputByFocusKey(activeInputSnapshot.key);
      if (sameInput) {
        sameInput.value = activeInputSnapshot.value;
        sameInput.focus({ preventScroll: true });
        if (activeInputSnapshot.start !== null && activeInputSnapshot.end !== null) {
          sameInput.setSelectionRange(activeInputSnapshot.start, activeInputSnapshot.end);
        }
      }
    }
  }

  private findInputByFocusKey(key: string): HTMLInputElement | HTMLTextAreaElement | null {
    if (!this.bodyEl) return null;
    const inputs = this.bodyEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input[data-weave-focus-key], textarea[data-weave-focus-key]',
    );
    for (let i = 0; i < inputs.length; i++) {
      if (inputs[i].dataset.weaveFocusKey === key) return inputs[i];
    }
    return null;
  }

  private switchTab(tab: HomeTab, opts?: { notesFilter?: string }): void {
    this.activeTab = tab;
    if (opts?.notesFilter) this.notesFilter = opts.notesFilter;
    this.renderNav();
    this.renderBody();
  }

  // ══════════════════════════════════════════════════
  // 1. 总览 Bento（极简 · 可自定义 · 时钟/日历/热力图）
  // ══════════════════════════════════════════════════
  private renderOverviewBento(el: HTMLElement): void {
    const w = this.plugin.settings.homeWidgets;

    // 1.1 顶部小组件行：时钟日历 + 活跃热力图
    if (w.clockCalendar || w.heatmap) {
      const widgetRow = el.createDiv({
        cls: `weave-widget-row${w.clockCalendar && w.heatmap ? '' : ' is-single'}`,
      });
      if (w.clockCalendar) this.renderClockCalendarCard(widgetRow);
      if (w.heatmap) this.renderHeatmapCard(widgetRow);
    }

    // 1.2 主内容非对称 Bento 网格（按勾选动态排布）
    const hasMain = w.workbench || w.inbox;
    const hasSide = w.countdowns || w.tasks || w.plans || w.memo || w.bookmarks || w.commands || w.categories || w.recent;

    if (hasMain || hasSide) {
      const bento = el.createDiv({
        cls: `weave-bento-grid${hasMain && hasSide ? '' : ' is-single'}`,
      });
      if (hasMain) {
        const mainCol = bento.createDiv({ cls: 'weave-bento-main' });
        if (w.workbench) this.renderBentoWorkbenchCard(mainCol);
        if (w.inbox) this.renderBentoInboxCard(mainCol);
      }
      if (hasSide) {
        const sideCol = bento.createDiv({ cls: 'weave-bento-side' });
        if (w.countdowns) this.renderBentoCountdownsCard(sideCol);
        if (w.tasks) this.renderBentoTasksCard(sideCol);
        if (w.plans) this.renderBentoPlansCard(sideCol);
        if (w.memo) this.renderBentoMemoCard(sideCol);
        if (w.bookmarks) this.renderBentoBookmarksCard(sideCol);
        if (w.commands) this.renderBentoCommandsCard(sideCol);
        if (w.categories) this.renderBentoCategoriesCard(sideCol);
        if (w.recent) this.renderBentoRecentCard(sideCol);
      }
    }

    if (!w.clockCalendar && !w.heatmap && !hasMain && !hasSide) {
      this.renderEmptyState(el, 'settings', '当前未开启任何主页模块，可在右上角设置里勾选显示。');
    }
  }

  /** 时钟 + 迷你月历卡片 */
  private renderClockCalendarCard(parent: HTMLElement): void {
    const card = parent.createDiv({ cls: 'weave-bento-card weave-clock-cal-card' });

    // 左：极简数字时钟
    const clockSide = card.createDiv({ cls: 'weave-clock-side' });
    const timeLine = clockSide.createDiv({ cls: 'weave-clock-time-line' });
    this.clockTimeEl = timeLine.createSpan({ cls: 'weave-clock-hm' });
    this.clockSecEl = timeLine.createSpan({ cls: 'weave-clock-sec' });
    this.clockDateEl = clockSide.createDiv({ cls: 'weave-clock-date' });
    this.updateClockDisplay();

    // 右：紧凑迷你月历
    const calSide = card.createDiv({ cls: 'weave-cal-side' });
    const calHead = calSide.createDiv({ cls: 'weave-cal-head' });

    const monthBtn = calHead.createEl('button', {
      type: 'button',
      text: `${this.calYear}年${this.calMonth + 1}月`,
      cls: 'weave-cal-month-btn',
      attr: { title: '回到本月' },
    });
    monthBtn.addEventListener('click', () => {
      const now = new Date();
      this.calYear = now.getFullYear();
      this.calMonth = now.getMonth();
      this.renderBody();
    });

    const navBtns = calHead.createDiv({ cls: 'weave-cal-nav' });
    const prevBtn = navBtns.createEl('button', { type: 'button', cls: 'weave-cal-arrow', attr: { 'aria-label': '上月' } });
    setIcon(prevBtn, 'chevron-left');
    prevBtn.addEventListener('click', () => {
      this.calMonth -= 1;
      if (this.calMonth < 0) {
        this.calMonth = 11;
        this.calYear -= 1;
      }
      this.renderBody();
    });

    const nextBtn = navBtns.createEl('button', { type: 'button', cls: 'weave-cal-arrow', attr: { 'aria-label': '下月' } });
    setIcon(nextBtn, 'chevron-right');
    nextBtn.addEventListener('click', () => {
      this.calMonth += 1;
      if (this.calMonth > 11) {
        this.calMonth = 0;
        this.calYear += 1;
      }
      this.renderBody();
    });

    const grid = calSide.createDiv({ cls: 'weave-cal-grid' });
    for (const wd of WEEKDAYS_SHORT) {
      grid.createDiv({ text: wd, cls: 'weave-cal-wd' });
    }
    const cells = buildCalendarMonth(this.calYear, this.calMonth, this.activityCounts);
    for (const c of cells) {
      const dueCnt = this.dueCountsByDate[c.date] || 0;
      const cdNames = this.countdownsByDate[c.date] || [];
      const tipParts = [c.date];
      if (c.count > 0) tipParts.push(`${c.count} 篇笔记`);
      if (cdNames.length > 0) tipParts.push(`到期：${cdNames.join('、')}`);
      const taskDueCnt = Math.max(0, dueCnt - cdNames.length);
      if (taskDueCnt > 0) tipParts.push(`${taskDueCnt} 项待办到期`);
      const cell = grid.createDiv({
        cls: `weave-cal-day${c.inMonth ? '' : ' is-out'}${c.isToday ? ' is-today' : ''}${c.count > 0 ? ' has-activity' : ''}${dueCnt > 0 ? ' has-due' : ''}`,
        attr: { title: tipParts.join(' · ') },
      });
      cell.createSpan({ text: String(c.day) });
      if (c.count > 0 || dueCnt > 0) {
        cell.createSpan({ cls: `weave-cal-dot${dueCnt > 0 ? ' is-due' : ''}` });
      }
    }
  }

  private updateClockDisplay(): void {
    if (!this.clockTimeEl || !this.clockSecEl || !this.clockDateEl) return;
    const now = new Date();
    this.clockTimeEl.setText(`${pad2(now.getHours())}:${pad2(now.getMinutes())}`);
    this.clockSecEl.setText(pad2(now.getSeconds()));
    this.clockDateEl.setText(`${now.getMonth() + 1}月${now.getDate()}日 · ${WEEKDAYS_ZH[now.getDay()]}`);
  }

  /** 近 16 周笔记活跃热力图 */
  private renderHeatmapCard(parent: HTMLElement): void {
    const hm = buildHeatmapWeeks(this.activityCounts, 16);
    const card = parent.createDiv({ cls: 'weave-bento-card weave-heatmap-card' });

    const head = card.createDiv({ cls: 'weave-hm-head' });
    head.createSpan({ text: '笔记活跃度', cls: 'weave-card-title' });
    head.createSpan({
      text: `${hm.activeDays} 天 · ${hm.totalCount} 次`,
      cls: 'weave-hm-stat',
    });

    const body = card.createDiv({ cls: 'weave-hm-body' });

    // 月份标签行（过滤间距过窄的重叠标签，避免末列裁切）
    const monthRow = body.createDiv({ cls: 'weave-hm-months' });
    const filteredLabels = new Map<number, string>();
    let lastShownCol = -3;
    for (const m of hm.monthLabels) {
      if (m.col - lastShownCol < 2) continue;
      filteredLabels.set(m.col, m.label);
      lastShownCol = m.col;
    }
    for (let i = 0; i < hm.weeks.length; i++) {
      const lbl = filteredLabels.get(i) || '';
      const span = monthRow.createSpan({ text: lbl, cls: `weave-hm-month${i >= hm.weeks.length - 2 ? ' is-end' : ''}` });
      if (!lbl) span.setAttr('aria-hidden', 'true');
    }

    // 16 列 × 7 行方块
    const grid = body.createDiv({ cls: 'weave-hm-grid' });
    for (const week of hm.weeks) {
      const col = grid.createDiv({ cls: 'weave-hm-col' });
      for (const cell of week) {
        col.createDiv({
          cls: `weave-hm-cell is-lv-${cell.level}${cell.isToday ? ' is-today' : ''}${cell.isFuture ? ' is-future' : ''}`,
          attr: {
            title: cell.isFuture ? '' : `${cell.date} · ${cell.count > 0 ? `${cell.count} 篇活动` : '无记录'}`,
          },
        });
      }
    }

    // 底部图例
    const foot = card.createDiv({ cls: 'weave-hm-foot' });
    foot.createSpan({ text: '近 16 周', cls: 'weave-hm-range' });
    const legend = foot.createDiv({ cls: 'weave-hm-legend' });
    legend.createSpan({ text: '少' });
    for (const lv of [0, 1, 2, 3, 4]) {
      legend.createSpan({ cls: `weave-hm-cell is-lv-${lv} is-legend` });
    }
    legend.createSpan({ text: '多' });
  }

  private renderBentoWorkbenchCard(parent: HTMLElement): void {
    const items = this.currentModel.workbench;
    const card = parent.createDiv({ cls: 'weave-bento-card' });

    const head = card.createDiv({ cls: 'weave-card-head' });
    const headLeft = head.createDiv({ cls: 'weave-card-head-left' });
    iconEl(headLeft, 'book-open', 'weave-card-ico is-tone-orange');
    headLeft.createSpan({ text: '正在学习', cls: 'weave-card-title' });
    if (items.length > 0) headLeft.createSpan({ text: String(items.length), cls: 'weave-card-count' });

    const headRight = head.createDiv({ cls: 'weave-card-head-right' });
    if (items.length > 0) {
      const more = headRight.createEl('button', { type: 'button', cls: 'weave-link-btn' });
      more.createSpan({ text: '全部' });
      more.addEventListener('click', () => this.switchTab('workbench'));
    }

    if (!items.length) {
      const empty = card.createDiv({ cls: 'weave-mini-empty' });
      empty.createSpan({ text: '暂无进行中的笔记 · ' });
      const newLink = empty.createEl('a', { text: '新建草稿', href: '#', cls: 'weave-inline-link' });
      newLink.addEventListener('click', (e) => {
        e.preventDefault();
        this.plugin.openNewNoteModal();
      });
      return;
    }

    const grid = card.createDiv({ cls: 'weave-wb-mini-grid' });
    for (const item of items.slice(0, 4)) {
      this.renderGalleryCard(grid, item, 'workbench', true);
    }
  }

  private renderBentoInboxCard(parent: HTMLElement): void {
    const all = this.currentModel.inbox;
    const card = parent.createDiv({ cls: 'weave-bento-card' });

    const head = card.createDiv({ cls: 'weave-card-head' });
    const headLeft = head.createDiv({ cls: 'weave-card-head-left' });
    iconEl(headLeft, 'inbox', 'weave-card-ico is-tone-blue');
    headLeft.createSpan({ text: '收集箱', cls: 'weave-card-title' });
    if (all.length > 0) headLeft.createSpan({ text: String(all.length), cls: 'weave-card-count' });

    const headRight = head.createDiv({ cls: 'weave-card-head-right' });
    const more = headRight.createEl('button', { type: 'button', cls: 'weave-link-btn' });
    more.createSpan({ text: '全部' });
    more.addEventListener('click', () => this.switchTab('inbox'));

    if (!all.length) {
      this.renderEmptyState(card, 'sparkles', '收集箱已清空');
      return;
    }

    const stream = card.createDiv({ cls: 'weave-media-list' });
    for (const item of all.slice(0, 6)) {
      this.renderMediaRow(stream, item, 'inbox');
    }

    if (all.length > 6) {
      const foot = card.createDiv({ cls: 'weave-card-foot' });
      const showAll = foot.createEl('button', { type: 'button', cls: 'weave-link-btn' });
      showAll.createSpan({ text: `查看全部 ${all.length} 篇` });
      showAll.addEventListener('click', () => this.switchTab('inbox'));
    }
  }

  /** 收集所有未完成规划中已加入「今日聚焦」（⭐）的子任务 */
  private getFocusedPlanMilestones(): Array<{ plan: PlanItem; milestone: PlanMilestone }> {
    const out: Array<{ plan: PlanItem; milestone: PlanMilestone }> = [];
    for (const plan of this.plansList) {
      if (plan.status === 'done') continue;
      for (const ms of plan.milestones) {
        if (!ms.done && ms.focused) out.push({ plan, milestone: ms });
      }
    }
    return out;
  }

  /** 总览右侧：紧凑待办卡片（新建默认入清单，星标加入今日聚焦，联动规划子任务） */
  private renderBentoTasksCard(parent: HTMLElement): void {
    const focusedMs = this.getFocusedPlanMilestones();
    const totalOpen = this.tasksModel.today.length + focusedMs.length + this.tasksModel.next.length;
    const card = parent.createDiv({ cls: 'weave-bento-card' });

    const head = card.createDiv({ cls: 'weave-card-head' });
    const headLeft = head.createDiv({ cls: 'weave-card-head-left' });
    iconEl(headLeft, 'check-square', 'weave-card-ico is-tone-blue');
    headLeft.createSpan({ text: '待办', cls: 'weave-card-title' });
    if (totalOpen > 0) headLeft.createSpan({ text: String(totalOpen), cls: 'weave-card-count' });

    const headRight = head.createDiv({ cls: 'weave-card-head-right' });
    const fileBtn = headRight.createEl('button', {
      type: 'button',
      cls: 'weave-link-btn',
      attr: { title: '打开 Tasks.md 手写编辑' },
    });
    iconEl(fileBtn, 'file-text', 'weave-link-ico');
    fileBtn.addEventListener('click', () => void this.plugin.openTasksFile());

    const more = headRight.createEl('button', { type: 'button', cls: 'weave-link-btn' });
    more.createSpan({ text: '全部' });
    more.addEventListener('click', () => this.switchTab('plans'));

    // 极简回车秒加输入框（默认放入「近期清单」，点太阳图标再加入「今日聚焦」）
    const addRow = card.createDiv({ cls: 'weave-task-quick-add' });
    const addInput = addRow.createEl('input', {
      type: 'text',
      cls: 'weave-task-add-input',
      attr: { placeholder: '+ 添加待办到清单，回车保存…', 'data-weave-focus-key': 'overview-task-add' },
    });
    addInput.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' && !evt.isComposing) {
        evt.preventDefault();
        const val = addInput.value.trim();
        if (!val) return;
        addInput.value = '';
        this.pendingFocusKey = 'overview-task-add';
        void this.plugin.addTaskItem(val, 'next');
      }
    });

    if (!totalOpen) {
      card.createDiv({ text: '暂无待办，上方输入回车即可加入清单', cls: 'weave-mini-empty' });
      return;
    }

    const list = card.createDiv({ cls: 'weave-task-list' });
    let shown = 0;
    const limit = 8;
    for (const t of this.tasksModel.today) {
      if (shown >= limit) break;
      this.renderTaskRow(list, t);
      shown++;
    }
    for (const fm of focusedMs) {
      if (shown >= limit) break;
      this.renderFocusedMilestoneRow(list, fm.plan, fm.milestone);
      shown++;
    }
    for (const t of this.tasksModel.next) {
      if (shown >= limit) break;
      this.renderTaskRow(list, t);
      shown++;
    }
  }

  /** 总览右侧：长期规划进度卡片 */
  private renderBentoPlansCard(parent: HTMLElement): void {
    const activePlans = this.plansList.filter((p) => p.status === 'active');
    const card = parent.createDiv({ cls: 'weave-bento-card' });

    const head = card.createDiv({ cls: 'weave-card-head' });
    const headLeft = head.createDiv({ cls: 'weave-card-head-left' });
    iconEl(headLeft, 'target', 'weave-card-ico is-tone-purple');
    headLeft.createSpan({ text: '长期规划', cls: 'weave-card-title' });
    if (activePlans.length > 0) headLeft.createSpan({ text: String(activePlans.length), cls: 'weave-card-count' });

    const headRight = head.createDiv({ cls: 'weave-card-head-right' });
    const newBtn = headRight.createEl('button', {
      type: 'button',
      cls: 'weave-link-btn',
      attr: { title: '新建长期规划' },
    });
    iconEl(newBtn, 'plus', 'weave-link-ico');
    newBtn.addEventListener('click', () => this.plugin.openNewPlanModal());

    const more = headRight.createEl('button', { type: 'button', cls: 'weave-link-btn' });
    more.createSpan({ text: '全部' });
    more.addEventListener('click', () => this.switchTab('plans'));

    if (!activePlans.length) {
      const empty = card.createDiv({ cls: 'weave-mini-empty' });
      empty.createSpan({ text: '暂无进行中的长期规划 · ' });
      const link = empty.createEl('a', { text: '新建一条', href: '#', cls: 'weave-inline-link' });
      link.addEventListener('click', (e) => {
        e.preventDefault();
        this.plugin.openNewPlanModal();
      });
      return;
    }

    const list = card.createDiv({ cls: 'weave-plan-mini-list' });
    for (const plan of activePlans.slice(0, 4)) {
      const row = list.createDiv({ cls: 'weave-plan-mini-item' });
      row.addEventListener('click', () => {
        this.planFilter = 'active';
        this.switchTab('plans');
      });

      const top = row.createDiv({ cls: 'weave-plan-mini-top' });
      const titleLink = top.createEl('a', {
        text: plan.basename,
        href: plan.path,
        cls: 'weave-plan-mini-name',
        attr: { title: '打开规划笔记' },
      });
      titleLink.addEventListener('click', (evt) => {
        evt.preventDefault();
        evt.stopPropagation();
        void this.openNote(plan.path, evt.ctrlKey || evt.metaKey);
      });
      top.createSpan({
        text: plan.totalCount > 0 ? `${plan.doneCount}/${plan.totalCount}` : HORIZON_LABELS[plan.horizon],
        cls: 'weave-plan-mini-pct',
      });

      const track = row.createDiv({ cls: 'weave-progress-track' });
      const bar = track.createDiv({ cls: 'weave-progress-fill' });
      bar.style.width = `${plan.percent}%`;

      const nextMs = plan.milestones.find((m) => !m.done && !m.hasChildren) || plan.milestones.find((m) => !m.done);
      if (nextMs) {
        const nextRow = row.createDiv({ cls: 'weave-plan-mini-next-row' });
        const cb = nextRow.createEl('button', {
          type: 'button',
          cls: 'weave-task-check',
          attr: { title: '完成这项里程碑' },
        });
        cb.addEventListener('click', (evt) => {
          evt.stopPropagation();
          void this.plugin.togglePlanMilestone(plan.path, nextMs.lineIndex);
        });
        nextRow.createSpan({ text: nextMs.text, cls: 'weave-plan-mini-next' });
        const starBtn = nextRow.createEl('button', {
          type: 'button',
          cls: `weave-task-star${nextMs.focused ? ' is-active' : ''}`,
          attr: { title: nextMs.focused ? '移出今日聚焦' : '加入今日聚焦' },
        });
        setIcon(starBtn, 'sun');
        starBtn.addEventListener('click', (evt) => {
          evt.stopPropagation();
          void this.plugin.togglePlanMilestoneFocus(plan.path, nextMs.lineIndex);
        });
      }
    }
  }

  /** 总览右侧：到期倒计时提醒卡片（会员到期 / 账单 / 重要截止日，保存在 Assets/Plans/Countdowns.md） */
  private renderBentoCountdownsCard(parent: HTMLElement): void {
    const today = localDate();
    const todayYear = today.slice(0, 4);
    const items = sortCountdowns(this.countdownItems, today);
    const computed = items.map((item) => ({ item, status: computeCountdownStatus(item, today) }));

    const expiredCount = computed.filter((x) => x.status.urgency === 'expired').length;
    const alertCount = computed.filter((x) => x.status.isAlert).length;

    const card = parent.createDiv({
      cls: `weave-bento-card weave-cd-card${alertCount > 0 ? ' has-alert' : ''}`,
    });

    const head = card.createDiv({ cls: 'weave-card-head' });
    const headLeft = head.createDiv({ cls: 'weave-card-head-left' });
    iconEl(headLeft, 'hourglass', `weave-card-ico ${alertCount > 0 ? 'is-tone-red' : 'is-tone-purple'}`);
    headLeft.createSpan({ text: '到期倒计时', cls: 'weave-card-title' });

    if (expiredCount > 0) {
      headLeft.createSpan({ text: `${expiredCount} 项已过期`, cls: 'weave-cd-alert-pill is-expired' });
    } else if (alertCount > 0) {
      headLeft.createSpan({ text: `${alertCount} 项临期`, cls: 'weave-cd-alert-pill is-urgent' });
    } else if (items.length > 0) {
      headLeft.createSpan({ text: String(items.length), cls: 'weave-card-count' });
    }

    const headRight = head.createDiv({ cls: 'weave-card-head-right' });

    const addBtn = headRight.createEl('button', {
      type: 'button',
      cls: 'weave-link-btn',
      attr: { title: '添加到期提醒' },
    });
    iconEl(addBtn, 'plus', 'weave-link-ico');
    addBtn.addEventListener('click', () => this.plugin.openCountdownModal());

    const fileBtn = headRight.createEl('button', {
      type: 'button',
      cls: 'weave-link-btn',
      attr: { title: '打开 Countdowns.md' },
    });
    iconEl(fileBtn, 'file-text', 'weave-link-ico');
    fileBtn.addEventListener('click', () => void this.plugin.openCountdownsFile());

    if (computed.length === 0) {
      const empty = card.createDiv({ cls: 'weave-cd-empty' });
      empty.createSpan({ text: '记下会员到期、账单缴费、截止日期… 点此添加' });
      empty.addEventListener('click', () => this.plugin.openCountdownModal());
      return;
    }

    const CYCLE_SHORT: Record<CountdownCycle, string> = {
      none: '',
      monthly: '按月',
      quarterly: '按季',
      yearly: '按年',
    };
    const CYCLE_RENEW_TIP: Record<CountdownCycle, string> = {
      none: '',
      monthly: '一键续期（+1个月）',
      quarterly: '一键续期（+3个月）',
      yearly: '一键续期（+1年）',
    };

    const MAX_COLLAPSED = 5;
    const visible = this.countdownsExpanded ? computed : computed.slice(0, MAX_COLLAPSED);

    const list = card.createDiv({ cls: 'weave-cd-list' });
    for (const { item, status } of visible) {
      const row = list.createDiv({ cls: `weave-cd-row is-${status.urgency}` });
      row.setAttr('title', item.note ? `${item.title} · ${item.date}\n${item.note}` : `${item.title} · ${item.date}`);

      row.createSpan({ cls: `weave-cd-dot is-${status.urgency}` });

      const main = row.createDiv({ cls: 'weave-cd-main' });
      const titleLine = main.createDiv({ cls: 'weave-cd-title-line' });
      titleLine.createSpan({ text: item.title, cls: 'weave-cd-title' });
      if (item.category) {
        titleLine.createSpan({ text: item.category, cls: 'weave-cd-cat' });
      }
      if (item.cycle !== 'none') {
        titleLine.createSpan({ text: CYCLE_SHORT[item.cycle], cls: 'weave-cd-cycle' });
      }

      const metaLine = main.createDiv({ cls: 'weave-cd-meta' });
      const dateDisplay = item.date.startsWith(`${todayYear}-`) ? item.date.slice(5) : item.date;
      metaLine.createSpan({ text: `${dateDisplay} 到期`, cls: 'weave-cd-date' });
      if (item.note) {
        metaLine.createSpan({ text: `· ${item.note}`, cls: 'weave-cd-note' });
      }

      const right = row.createDiv({ cls: 'weave-cd-right' });

      const ops = right.createDiv({ cls: 'weave-cd-ops' });
      if (item.cycle !== 'none') {
        const renewBtn = ops.createEl('button', {
          type: 'button',
          cls: 'weave-cd-op-btn is-renew',
          attr: { title: CYCLE_RENEW_TIP[item.cycle], 'aria-label': CYCLE_RENEW_TIP[item.cycle] },
        });
        iconEl(renewBtn, 'refresh-cw', 'weave-cd-op-ico');
        renewBtn.addEventListener('click', (evt) => {
          evt.stopPropagation();
          void this.plugin.renewCountdown(item.id);
        });
      }

      const delBtn = ops.createEl('button', {
        type: 'button',
        cls: 'weave-cd-op-btn is-danger',
        attr: { title: '删除提醒', 'aria-label': '删除提醒' },
      });
      iconEl(delBtn, 'trash-2', 'weave-cd-op-ico');
      delBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        void this.plugin.removeCountdown(item.id);
      });

      right.createSpan({
        text: status.badgeText,
        cls: `weave-cd-badge is-${status.urgency}`,
      });

      row.addEventListener('click', () => {
        this.plugin.openCountdownModal(item);
      });
    }

    if (computed.length > MAX_COLLAPSED) {
      const toggleBtn = card.createEl('button', {
        type: 'button',
        cls: 'weave-cd-more-btn',
        text: this.countdownsExpanded ? '收起列表' : `展开全部 (${computed.length})`,
      });
      toggleBtn.addEventListener('click', () => {
        this.countdownsExpanded = !this.countdownsExpanded;
        this.renderBody();
      });
    }
  }

  /** 总览右侧：多条随手便签卡片（全部保存在 Assets/Plans/Memo.md，支持新建、换色、折叠与一键转草稿） */
  private renderBentoMemoCard(parent: HTMLElement): void {
    const card = parent.createDiv({ cls: 'weave-bento-card weave-memo-card' });

    const head = card.createDiv({ cls: 'weave-card-head' });
    const headLeft = head.createDiv({ cls: 'weave-card-head-left' });
    iconEl(headLeft, 'sticky-note', 'weave-card-ico is-tone-orange');
    headLeft.createSpan({ text: '便签', cls: 'weave-card-title' });
    const countEl = headLeft.createSpan({ text: '', cls: 'weave-card-count' });

    const headRight = head.createDiv({ cls: 'weave-card-head-right' });

    const addBtn = headRight.createEl('button', {
      type: 'button',
      cls: 'weave-link-btn weave-memo-add-trigger',
      attr: { title: '新建便签' },
    });
    iconEl(addBtn, 'plus', 'weave-link-ico');

    const allBtn = headRight.createEl('button', {
      type: 'button',
      cls: 'weave-link-btn',
      text: '全部',
    });
    allBtn.addEventListener('click', () => this.switchTab('memo'));

    const listEl = card.createDiv({ cls: 'weave-memo-list' });

    const MEMO_COLORS: Array<{ id: MemoColor; label: string }> = [
      { id: 'amber', label: '暖黄' },
      { id: 'blue', label: '晴蓝' },
      { id: 'green', label: '薄荷' },
      { id: 'purple', label: '淡紫' },
      { id: 'rose', label: '樱粉' },
    ];

    const syncCount = () => {
      const n = this.memoItems.filter((m) => m.title.trim() || m.body.trim()).length;
      countEl.setText(n > 0 ? String(n) : '');
      countEl.style.display = n > 0 ? '' : 'none';
    };

    const flushSave = async () => {
      if (this.memoSaveTimer !== null) {
        window.clearTimeout(this.memoSaveTimer);
        this.memoSaveTimer = null;
      }
      await this.plugin.saveMemoItems(this.memoItems);
      this.renderNav();
    };

    const scheduleSave = () => {
      syncCount();
      if (this.memoSaveTimer !== null) window.clearTimeout(this.memoSaveTimer);
      this.memoSaveTimer = window.setTimeout(() => {
        this.memoSaveTimer = null;
        void flushSave();
      }, 400);
    };

    const cleanupBlankInactive = () => {
      this.memoItems = this.memoItems.filter(
        (m) => m.id === this.activeMemoId || Boolean(m.title.trim() || m.body.trim()),
      );
    };

    const createNewMemo = () => {
      const today = localDate();
      const newItem: MemoItem = {
        id: `memo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: '',
        body: '',
        color: 'amber',
        updated: today,
      };
      this.memoItems.unshift(newItem);
      this.activeMemoId = newItem.id;
      cleanupBlankInactive();
      renderList(true);
    };

    const removeMemo = async (id: string) => {
      if (this.memoSaveTimer !== null) {
        window.clearTimeout(this.memoSaveTimer);
        this.memoSaveTimer = null;
      }
      this.memoItems = this.memoItems.filter((m) => m.id !== id);
      if (this.activeMemoId === id) this.activeMemoId = null;
      renderList(false);
      await flushSave();
    };

    const renderList = (focusActive: boolean) => {
      listEl.empty();
      syncCount();
      if (this.activeMemoId) {
        this.bindMemoOutsideCollapse(() => {
          this.activeMemoId = null;
          cleanupBlankInactive();
          renderList(false);
          void flushSave();
        });
      } else {
        this.clearMemoOutsideCollapse();
      }

      if (this.memoItems.length === 0) {
        const empty = listEl.createDiv({ cls: 'weave-memo-empty' });
        empty.createSpan({ text: '随手记点灵感、临时片段… 点此新建便签' });
        empty.addEventListener('click', () => createNewMemo());
        return;
      }

      for (const item of this.memoItems) {
        const isEditing = this.activeMemoId === item.id;
        const box = listEl.createDiv({
          cls: `weave-memo-item is-tone-${item.color}${isEditing ? ' is-editing' : ''}`,
        });

        if (isEditing) {
          const titleInput = box.createEl('input', {
            type: 'text',
            cls: 'weave-memo-title-input',
            attr: { placeholder: '标题（可选）', value: item.title },
          });
          titleInput.value = item.title;

          const textarea = box.createEl('textarea', {
            cls: 'weave-memo-textarea',
            attr: { placeholder: '写点什么…', rows: '3' },
          });
          textarea.value = item.body;

          const autoResize = () => {
            textarea.style.height = 'auto';
            textarea.style.height = `${Math.max(72, Math.min(240, textarea.scrollHeight))}px`;
          };

          titleInput.addEventListener('input', () => {
            item.title = titleInput.value;
            item.updated = localDate();
            scheduleSave();
          });
          titleInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              textarea.focus();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              this.activeMemoId = null;
              cleanupBlankInactive();
              renderList(false);
              void flushSave();
            }
          });

          textarea.addEventListener('input', () => {
            item.body = textarea.value;
            item.updated = localDate();
            autoResize();
            scheduleSave();
          });
          textarea.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              this.activeMemoId = null;
              cleanupBlankInactive();
              renderList(false);
              void flushSave();
            }
          });

          const foot = box.createDiv({ cls: 'weave-memo-foot' });
          const swatches = foot.createDiv({ cls: 'weave-memo-swatches' });
          for (const c of MEMO_COLORS) {
            const dot = swatches.createEl('button', {
              type: 'button',
              cls: `weave-memo-dot is-tone-${c.id}${item.color === c.id ? ' is-active' : ''}`,
              attr: { title: c.label },
            });
            dot.addEventListener('click', (e) => {
              e.stopPropagation();
              item.color = c.id;
              item.updated = localDate();
              renderList(false);
              scheduleSave();
            });
          }

          const ops = foot.createDiv({ cls: 'weave-memo-ops' });
          const hasText = Boolean(item.title.trim() || item.body.trim());
          if (hasText) {
            const promoteBtn = ops.createEl('button', {
              type: 'button',
              cls: 'weave-memo-op-btn',
              attr: { title: '转为工作台草稿笔记' },
            });
            iconEl(promoteBtn, 'file-plus-2', 'weave-memo-op-ico');
            promoteBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              if (this.memoSaveTimer !== null) {
                window.clearTimeout(this.memoSaveTimer);
                this.memoSaveTimer = null;
              }
              const remaining = this.memoItems.filter((m) => m.id !== item.id);
              this.memoItems = remaining;
              this.activeMemoId = null;
              void this.plugin.promoteMemoItemToNote(item, remaining);
            });
          }

          const delBtn = ops.createEl('button', {
            type: 'button',
            cls: 'weave-memo-op-btn is-danger',
            attr: { title: '删除便签' },
          });
          iconEl(delBtn, 'trash-2', 'weave-memo-op-ico');
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            void removeMemo(item.id);
          });

          const doneBtn = ops.createEl('button', {
            type: 'button',
            cls: 'weave-memo-op-btn is-done',
            attr: { title: '完成并收起' },
          });
          iconEl(doneBtn, 'check', 'weave-memo-op-ico');
          doneBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.activeMemoId = null;
            cleanupBlankInactive();
            renderList(false);
            void flushSave();
          });

          window.requestAnimationFrame(() => {
            autoResize();
            if (focusActive) textarea.focus();
          });
        } else {
          // 折叠卡片视图：标题/首行 + 最多 3 行预览 + 悬停快捷操作
          const topRow = box.createDiv({ cls: 'weave-memo-preview-top' });
          if (item.title.trim()) {
            topRow.createDiv({ text: item.title.trim(), cls: 'weave-memo-preview-title' });
          }

          const hoverOps = topRow.createDiv({ cls: 'weave-memo-hover-ops' });
          const promoteBtn = hoverOps.createEl('button', {
            type: 'button',
            cls: 'weave-memo-op-btn',
            attr: { title: '转为工作台草稿笔记' },
          });
          iconEl(promoteBtn, 'file-plus-2', 'weave-memo-op-ico');
          promoteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const remaining = this.memoItems.filter((m) => m.id !== item.id);
            this.memoItems = remaining;
            void this.plugin.promoteMemoItemToNote(item, remaining);
          });

          const delBtn = hoverOps.createEl('button', {
            type: 'button',
            cls: 'weave-memo-op-btn is-danger',
            attr: { title: '删除便签' },
          });
          iconEl(delBtn, 'trash-2', 'weave-memo-op-ico');
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            void removeMemo(item.id);
          });

          if (item.body.trim()) {
            box.createDiv({ text: item.body.trim(), cls: 'weave-memo-preview-body' });
          }
          if (item.updated) {
            box.createDiv({ text: item.updated.slice(5), cls: 'weave-memo-preview-date' });
          }

          box.addEventListener('click', () => {
            if (this.activeMemoId && this.activeMemoId !== item.id) {
              cleanupBlankInactive();
              void flushSave();
            }
            this.activeMemoId = item.id;
            renderList(true);
          });
        }
      }
    };

    addBtn.addEventListener('click', () => createNewMemo());
    renderList(false);
  }

  /** 独立「便签」视图：与收集箱/工作台/知识库完全统一的工具栏与画廊卡片墙 */
  private renderMemoTab(el: HTMLElement): void {
    const MEMO_COLORS: Array<{ id: MemoColor; label: string }> = [
      { id: 'amber', label: '暖黄' },
      { id: 'blue', label: '晴蓝' },
      { id: 'green', label: '薄荷' },
      { id: 'purple', label: '淡紫' },
      { id: 'rose', label: '樱粉' },
    ];

    const countByColor = new Map<MemoColor, number>();
    let totalCount = 0;
    for (const item of this.memoItems) {
      if (!item.title.trim() && !item.body.trim()) continue;
      totalCount++;
      countByColor.set(item.color, (countByColor.get(item.color) || 0) + 1);
    }

    // 复用统一 .weave-toolbar + .weave-chips + .weave-chip（与收集箱/知识库完全一致）
    const toolbar = el.createDiv({ cls: 'weave-toolbar' });
    const chips = toolbar.createDiv({ cls: 'weave-chips' });

    const allChip = chips.createEl('button', {
      type: 'button',
      cls: `weave-chip${this.memoColorFilter === 'all' ? ' is-active' : ''}`,
      text: totalCount > 0 ? `全部 ${totalCount}` : '全部',
    });
    allChip.addEventListener('click', () => {
      this.memoColorFilter = 'all';
      this.renderBody();
    });

    for (const c of MEMO_COLORS) {
      const cnt = countByColor.get(c.id) || 0;
      const chip = chips.createEl('button', {
        type: 'button',
        cls: `weave-chip weave-memo-chip${this.memoColorFilter === c.id ? ' is-active' : ''}`,
      });
      chip.createSpan({ cls: `weave-memo-filter-dot is-tone-${c.id}` });
      chip.createSpan({ text: cnt > 0 ? `${c.label} ${cnt}` : c.label });
      chip.addEventListener('click', () => {
        this.memoColorFilter = this.memoColorFilter === c.id ? 'all' : c.id;
        this.renderBody();
      });
    }

    const rightTools = toolbar.createDiv({ cls: 'weave-toolbar-right' });

    const fileBtn = rightTools.createEl('button', { type: 'button', cls: 'weave-subtle-btn' });
    iconEl(fileBtn, 'file-text', 'weave-btn-ico');
    fileBtn.createSpan({ text: 'Memo.md' });
    fileBtn.addEventListener('click', () => void this.plugin.openMemoFile());

    const addBtn = rightTools.createEl('button', { type: 'button', cls: 'weave-cta-btn weave-memo-add-trigger' });
    iconEl(addBtn, 'plus', 'weave-btn-ico');
    addBtn.createSpan({ text: '新建便签' });

    const wallHost = el.createDiv({ cls: 'weave-memo-wall-host' });

    const flushSave = async () => {
      if (this.memoSaveTimer !== null) {
        window.clearTimeout(this.memoSaveTimer);
        this.memoSaveTimer = null;
      }
      await this.plugin.saveMemoItems(this.memoItems);
      this.renderNav();
    };

    const scheduleSave = () => {
      if (this.memoSaveTimer !== null) window.clearTimeout(this.memoSaveTimer);
      this.memoSaveTimer = window.setTimeout(() => {
        this.memoSaveTimer = null;
        void flushSave();
      }, 400);
    };

    const cleanupBlankInactive = () => {
      this.memoItems = this.memoItems.filter(
        (m) => m.id === this.activeMemoId || Boolean(m.title.trim() || m.body.trim()),
      );
    };

    const createNewMemo = () => {
      const color: MemoColor = this.memoColorFilter === 'all' ? 'amber' : this.memoColorFilter;
      const newItem: MemoItem = {
        id: `memo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: '',
        body: '',
        color,
        updated: localDate(),
      };
      this.memoItems.unshift(newItem);
      this.activeMemoId = newItem.id;
      cleanupBlankInactive();
      renderWall(true);
    };

    const removeMemo = async (id: string) => {
      if (this.memoSaveTimer !== null) {
        window.clearTimeout(this.memoSaveTimer);
        this.memoSaveTimer = null;
      }
      this.memoItems = this.memoItems.filter((m) => m.id !== id);
      if (this.activeMemoId === id) this.activeMemoId = null;
      renderWall(false);
      await flushSave();
    };

    const renderWall = (focusActive: boolean) => {
      wallHost.empty();
      if (this.activeMemoId) {
        this.bindMemoOutsideCollapse(() => {
          this.activeMemoId = null;
          cleanupBlankInactive();
          renderWall(false);
          void flushSave();
        });
      } else {
        this.clearMemoOutsideCollapse();
      }
      const q = this.globalQuery.trim().toLowerCase();
      const filtered = this.memoItems.filter((item) => {
        if (item.id === this.activeMemoId) return true;
        if (this.memoColorFilter !== 'all' && item.color !== this.memoColorFilter) return false;
        if (q) {
          return item.title.toLowerCase().includes(q) || item.body.toLowerCase().includes(q);
        }
        return true;
      });

      if (filtered.length === 0) {
        this.renderEmptyState(
          wallHost,
          'sticky-note',
          this.memoItems.length === 0 ? '暂无便签，点击右上角「新建便签」开始记录' : '没有匹配的便签',
        );
        return;
      }

      const gridEl = wallHost.createDiv({ cls: 'weave-gallery-grid' });

      for (const item of filtered) {
        const isEditing = this.activeMemoId === item.id;
        const box = gridEl.createDiv({
          cls: `weave-note-card is-text-only weave-memo-gallery-card is-tone-${item.color}${isEditing ? ' is-editing' : ''}`,
        });

        if (isEditing) {
          const body = box.createDiv({ cls: 'weave-note-card-body weave-memo-edit-body' });
          const titleInput = body.createEl('input', {
            type: 'text',
            cls: 'weave-memo-title-input',
            attr: { placeholder: '标题（可选）', value: item.title },
          });
          titleInput.value = item.title;

          const textarea = body.createEl('textarea', {
            cls: 'weave-memo-textarea is-wall',
            attr: { placeholder: '随手记点灵感、临时片段…', rows: '5' },
          });
          textarea.value = item.body;

          const autoResize = () => {
            textarea.style.height = 'auto';
            textarea.style.height = `${Math.max(110, Math.min(340, textarea.scrollHeight))}px`;
          };

          titleInput.addEventListener('input', () => {
            item.title = titleInput.value;
            item.updated = localDate();
            scheduleSave();
          });
          titleInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              textarea.focus();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              this.activeMemoId = null;
              cleanupBlankInactive();
              renderWall(false);
              void flushSave();
            }
          });

          textarea.addEventListener('input', () => {
            item.body = textarea.value;
            item.updated = localDate();
            autoResize();
            scheduleSave();
          });
          textarea.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              this.activeMemoId = null;
              cleanupBlankInactive();
              renderWall(false);
              void flushSave();
            }
          });

          const footer = box.createDiv({ cls: 'weave-note-card-foot' });
          const swatches = footer.createDiv({ cls: 'weave-memo-swatches' });
          for (const c of MEMO_COLORS) {
            const dot = swatches.createEl('button', {
              type: 'button',
              cls: `weave-memo-dot is-tone-${c.id}${item.color === c.id ? ' is-active' : ''}`,
              attr: { title: c.label },
            });
            dot.addEventListener('click', (e) => {
              e.stopPropagation();
              item.color = c.id;
              item.updated = localDate();
              renderWall(false);
              scheduleSave();
            });
          }

          const ops = footer.createDiv({ cls: 'weave-card-foot-ops' });
          if (item.title.trim() || item.body.trim()) {
            const promoteBtn = ops.createEl('button', {
              type: 'button',
              cls: 'weave-memo-op-btn',
              attr: { title: '转为工作台草稿笔记' },
            });
            iconEl(promoteBtn, 'file-plus-2', 'weave-memo-op-ico');
            promoteBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              if (this.memoSaveTimer !== null) {
                window.clearTimeout(this.memoSaveTimer);
                this.memoSaveTimer = null;
              }
              const remaining = this.memoItems.filter((m) => m.id !== item.id);
              this.memoItems = remaining;
              this.activeMemoId = null;
              void this.plugin.promoteMemoItemToNote(item, remaining);
            });
          }

          const delBtn = ops.createEl('button', {
            type: 'button',
            cls: 'weave-memo-op-btn is-danger',
            attr: { title: '删除便签' },
          });
          iconEl(delBtn, 'trash-2', 'weave-memo-op-ico');
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            void removeMemo(item.id);
          });

          const doneBtn = ops.createEl('button', {
            type: 'button',
            cls: 'weave-memo-op-btn is-done',
            attr: { title: '完成并收起' },
          });
          iconEl(doneBtn, 'check', 'weave-memo-op-ico');
          doneBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.activeMemoId = null;
            cleanupBlankInactive();
            renderWall(false);
            void flushSave();
          });

          window.requestAnimationFrame(() => {
            autoResize();
            if (focusActive) textarea.focus();
          });
        } else {
          const body = box.createDiv({ cls: 'weave-note-card-body' });
          const topTag = body.createDiv({ cls: 'weave-text-card-top' });
          const colorLabel = MEMO_COLORS.find((c) => c.id === item.color)?.label || '便签';
          const pill = topTag.createSpan({ cls: `weave-memo-gallery-pill is-tone-${item.color}` });
          pill.createSpan({ cls: `weave-memo-filter-dot is-tone-${item.color}` });
          pill.createSpan({ text: colorLabel });

          if (item.title.trim()) {
            body.createDiv({ text: item.title.trim(), cls: 'weave-note-card-title' });
          }

          if (item.body.trim()) {
            body.createDiv({ text: item.body.trim(), cls: 'weave-note-card-desc weave-memo-gallery-body' });
          }

          const footer = box.createDiv({ cls: 'weave-note-card-foot' });
          const meta = footer.createDiv({ cls: 'weave-card-foot-meta' });
          meta.createSpan({ text: item.updated || '' });

          const ops = footer.createDiv({ cls: 'weave-card-foot-ops' });
          const promoteBtn = ops.createEl('button', {
            type: 'button',
            cls: 'weave-memo-op-btn',
            attr: { title: '转为工作台草稿笔记' },
          });
          iconEl(promoteBtn, 'file-plus-2', 'weave-memo-op-ico');
          promoteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const remaining = this.memoItems.filter((m) => m.id !== item.id);
            this.memoItems = remaining;
            void this.plugin.promoteMemoItemToNote(item, remaining);
          });

          const delBtn = ops.createEl('button', {
            type: 'button',
            cls: 'weave-memo-op-btn is-danger',
            attr: { title: '删除便签' },
          });
          iconEl(delBtn, 'trash-2', 'weave-memo-op-ico');
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            void removeMemo(item.id);
          });

          box.addEventListener('click', () => {
            if (this.activeMemoId && this.activeMemoId !== item.id) {
              cleanupBlankInactive();
              void flushSave();
            }
            this.activeMemoId = item.id;
            renderWall(true);
          });
        }
      }
    };

    addBtn.addEventListener('click', () => createNewMemo());
    renderWall(false);
  }

  private openBookmarkModal(initial: Partial<BookmarkItem> | null = null): void {
    const categories = collectBookmarkCategories(this.bookmarkItems);
    new BookmarkEditModal(
      this.app,
      categories,
      initial,
      (url) => this.plugin.fetchBookmarkPageMeta(url),
      (input) => this.plugin.saveBookmark(input),
    ).open();
  }

  private resolveBookmarkCoverSrc(cover?: string): string {
    const raw = String(cover || '').trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    const clean = raw.replace(/\\/g, '/').replace(/^\/+/, '');
    const file = this.app.vault.getAbstractFileByPath(clean);
    if (file instanceof TFile) return this.app.vault.getResourcePath(file);
    return '';
  }

  private fetchRealIconOnce(url: string): Promise<string> {
    const cached = this.resolvedIconCache.get(url);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = this.iconFetchInflight.get(url);
    if (pending) return pending;
    const task = this.plugin
      .fetchBookmarkPageMeta(url)
      .then((meta) => {
        const icon = meta.icon || '';
        this.resolvedIconCache.set(url, icon);
        this.iconFetchInflight.delete(url);
        return icon;
      })
      .catch(() => {
        this.resolvedIconCache.set(url, '');
        this.iconFetchInflight.delete(url);
        return '';
      });
    this.iconFetchInflight.set(url, task);
    return task;
  }

  private renderFaviconImage(parent: HTMLElement, item: BookmarkItem, cls: string, fallbackLetter: string): void {
    const cached = this.resolvedIconCache.get(item.url);
    const sources = getBookmarkFaviconSources(
      cached && !item.icon ? { ...item, icon: cached } : item,
    );
    const letter = (fallbackLetter || 'W').slice(0, 1).toUpperCase();
    parent.empty();
    // 先展示优雅首字母徽章，待真实图标加载成功再无缝显示，杜绝空白方块与二次拉取
    const mono = parent.createSpan({ text: letter, cls: 'weave-bm-monogram' });

    const tryLoadUrl = (src: string, onFail: () => void) => {
      const img = parent.createEl('img', {
        cls,
        attr: { src, alt: '', referrerpolicy: 'no-referrer' },
      });
      img.style.display = 'none';
      img.addEventListener('load', () => {
        if (!parent.isConnected) return;
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          mono.remove();
          img.style.display = '';
        } else {
          img.remove();
          onFail();
        }
      });
      img.addEventListener('error', () => {
        img.remove();
        onFail();
      });
    };

    if (sources.length === 0) return;

    let idx = 0;
    const tryNext = () => {
      idx++;
      if (idx < sources.length) {
        tryLoadUrl(sources[idx], tryNext);
      } else if (!item.icon && !this.resolvedIconCache.has(item.url)) {
        // 当直连 /favicon.ico 失败（如图标放在外部 CDN 的网站），静默读取页面 <link rel="icon">
        void this.fetchRealIconOnce(item.url).then((realIcon) => {
          if (realIcon && parent.isConnected) {
            tryLoadUrl(realIcon, () => {});
          }
        });
      }
    };
    tryLoadUrl(sources[0], tryNext);
  }

  private renderBookmarkCoverFallback(coverEl: HTMLElement, item: BookmarkItem, host: string): void {
    coverEl.addClass(`is-fallback`, `is-tone-${getBookmarkTone(host)}`);
    const center = coverEl.createDiv({ cls: 'weave-bm-fallback-center' });
    const badge = center.createDiv({ cls: 'weave-bm-fallback-badge' });
    this.renderFaviconImage(badge, item, 'weave-bm-fallback-ico', host || item.title);
    center.createDiv({ text: host, cls: 'weave-bm-fallback-host' });
  }

  private async copyBookmarkUrl(url: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      new Notice('已复制链接');
    } catch {
      new Notice(url);
    }
  }

  /** 总览 Bento 卡片：网址收藏（最近 6 条 + 快捷添加 + 跳转全部） */
  private renderBentoBookmarksCard(parent: HTMLElement): void {
    const card = parent.createDiv({ cls: 'weave-bento-card' });

    const head = card.createDiv({ cls: 'weave-card-head' });
    const headLeft = head.createDiv({ cls: 'weave-card-head-left' });
    iconEl(headLeft, 'bookmark', 'weave-card-ico is-tone-teal');
    headLeft.createSpan({ text: '网址收藏', cls: 'weave-card-title' });
    if (this.bookmarkItems.length > 0) {
      headLeft.createSpan({ text: String(this.bookmarkItems.length), cls: 'weave-card-count' });
    }

    const headRight = head.createDiv({ cls: 'weave-card-head-right' });
    const addBtn = headRight.createEl('button', {
      type: 'button',
      cls: 'weave-memo-op-btn',
      attr: { title: '收藏新网址' },
    });
    iconEl(addBtn, 'plus', 'weave-memo-op-ico');
    addBtn.addEventListener('click', () => this.openBookmarkModal());

    const allBtn = headRight.createEl('button', { type: 'button', cls: 'weave-link-btn', text: '全部' });
    allBtn.addEventListener('click', () => this.switchTab('bookmarks'));

    if (this.bookmarkItems.length === 0) {
      const empty = card.createEl('button', {
        type: 'button',
        cls: 'weave-memo-empty weave-bm-bento-empty',
      });
      empty.createSpan({ text: '暂无收藏网址，点此添加或用浏览器插件一键收藏' });
      empty.addEventListener('click', () => this.openBookmarkModal());
      return;
    }

    const list = card.createDiv({ cls: 'weave-bm-bento-list' });
    for (const item of this.bookmarkItems.slice(0, 6)) {
      const host = extractBookmarkHost(item.url);
      const row = list.createEl('a', {
        cls: 'weave-bm-bento-row',
        attr: { href: item.url, target: '_blank', rel: 'noopener noreferrer', title: item.note || item.url },
      });
      const icoBox = row.createDiv({ cls: `weave-bm-bento-ico is-tone-${getBookmarkTone(host)}` });
      this.renderFaviconImage(icoBox, item, 'weave-bm-bento-fav', host || item.title);

      const main = row.createDiv({ cls: 'weave-bm-bento-main' });
      main.createSpan({ text: item.title, cls: 'weave-bm-bento-title' });
      main.createSpan({ text: host, cls: 'weave-bm-bento-host' });
      row.createSpan({ text: item.category, cls: 'weave-bm-bento-cat' });
    }
  }

  /** 独立「收藏」视图：与便签 / 收集箱 / 知识库完全统一的工具栏与卡片网格 */
  private renderBookmarksTab(el: HTMLElement): void {
    const all = this.bookmarkItems;
    const countByCat = new Map<string, number>();
    const orderedCats: string[] = [];
    for (const item of all) {
      const cat = item.category || UNCLASSIFIED_BOOKMARK_CATEGORY;
      if (!countByCat.has(cat)) orderedCats.push(cat);
      countByCat.set(cat, (countByCat.get(cat) || 0) + 1);
    }
    // 「待分类」排在最前面，方便一眼看到待 AI 整理的网址
    orderedCats.sort((a, b) => {
      if (a === UNCLASSIFIED_BOOKMARK_CATEGORY) return -1;
      if (b === UNCLASSIFIED_BOOKMARK_CATEGORY) return 1;
      return 0;
    });

    const toolbar = el.createDiv({ cls: 'weave-toolbar' });
    const chips = toolbar.createDiv({ cls: 'weave-chips' });

    const allChip = chips.createEl('button', {
      type: 'button',
      cls: `weave-chip${this.bookmarkCatFilter === 'ALL' ? ' is-active' : ''}`,
      text: all.length > 0 ? `全部 ${all.length}` : '全部',
    });
    allChip.addEventListener('click', () => {
      this.bookmarkCatFilter = 'ALL';
      this.renderBody();
    });

    for (const cat of orderedCats) {
      const cnt = countByCat.get(cat) || 0;
      const chip = chips.createEl('button', {
        type: 'button',
        cls: `weave-chip${this.bookmarkCatFilter === cat ? ' is-active' : ''}`,
        text: `${cat} ${cnt}`,
      });
      chip.addEventListener('click', () => {
        this.bookmarkCatFilter = this.bookmarkCatFilter === cat ? 'ALL' : cat;
        this.renderBody();
      });
    }

    const rightTools = toolbar.createDiv({ cls: 'weave-toolbar-right' });

    const unclassifiedCount =
      (countByCat.get(UNCLASSIFIED_BOOKMARK_CATEGORY) || 0) + (countByCat.get('未分类') || 0);
    if (unclassifiedCount > 0) {
      const aiBtn = rightTools.createEl('button', {
        type: 'button',
        cls: 'weave-subtle-btn',
        attr: { title: '复制 AI 分类指令，让 Agent 自动归类待分类网址' },
      });
      iconEl(aiBtn, 'sparkles', 'weave-btn-ico');
      aiBtn.createSpan({ text: `AI 分类 ${unclassifiedCount}` });
      aiBtn.addEventListener('click', () => void this.copyCommand('帮我整理一下待分类的网址收藏'));
    }

    const fileBtn = rightTools.createEl('button', { type: 'button', cls: 'weave-subtle-btn' });
    iconEl(fileBtn, 'file-text', 'weave-btn-ico');
    fileBtn.createSpan({ text: 'Bookmarks.md' });
    fileBtn.addEventListener('click', () => void this.plugin.openBookmarksFile());

    const addBtn = rightTools.createEl('button', { type: 'button', cls: 'weave-cta-btn' });
    iconEl(addBtn, 'plus', 'weave-btn-ico');
    addBtn.createSpan({ text: '收藏网址' });
    addBtn.addEventListener('click', () =>
      this.openBookmarkModal(this.bookmarkCatFilter !== 'ALL' ? { category: this.bookmarkCatFilter } : null),
    );

    const q = this.globalQuery.trim().toLowerCase();
    const filtered = all.filter((item) => {
      if (this.bookmarkCatFilter !== 'ALL' && item.category !== this.bookmarkCatFilter) return false;
      if (q) {
        return (
          item.title.toLowerCase().includes(q) ||
          item.url.toLowerCase().includes(q) ||
          item.note.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
        );
      }
      return true;
    });

    if (filtered.length === 0) {
      this.renderEmptyState(
        el,
        'bookmark',
        all.length === 0 ? '暂无网址收藏，点击右上角「收藏网址」或使用浏览器插件一键收藏' : '没有匹配的收藏网址',
      );
      return;
    }

    const gridEl = el.createDiv({ cls: 'weave-gallery-grid' });
    for (const item of filtered) {
      const host = extractBookmarkHost(item.url);
      const coverSrc = this.resolveBookmarkCoverSrc(item.cover);
      const card = gridEl.createDiv({ cls: 'weave-note-card weave-bm-card' });
      card.addEventListener('click', () => {
        window.open(item.url, '_blank', 'noopener,noreferrer');
      });

      // 顶部 16:9 封面区（实景缩略图 / og:image，缺失时自动呈现柔光玻璃 + 高清网站图标）
      const coverEl = card.createDiv({ cls: 'weave-note-cover weave-bm-cover' });
      if (coverSrc) {
        const img = coverEl.createEl('img', {
          cls: 'weave-bm-cover-img',
          attr: { src: coverSrc, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' },
        });
        img.addEventListener('error', () => {
          img.remove();
          this.renderBookmarkCoverFallback(coverEl, item, host);
        });
      } else {
        this.renderBookmarkCoverFallback(coverEl, item, host);
      }

      const overlay = coverEl.createDiv({ cls: 'weave-bm-cover-overlay' });
      overlay.createSpan({ text: item.category, cls: 'weave-bm-cover-pill' });
      const extIco = overlay.createSpan({ cls: 'weave-bm-cover-ext' });
      setIcon(extIco, 'arrow-up-right');

      const body = card.createDiv({ cls: 'weave-note-card-body weave-bm-body' });
      body.createDiv({ text: item.title, cls: 'weave-note-card-title' });
      if (item.note) {
        body.createDiv({ text: item.note, cls: 'weave-note-card-desc' });
      }

      const footer = card.createDiv({ cls: 'weave-note-card-foot' });
      const meta = footer.createDiv({ cls: 'weave-card-foot-meta weave-bm-foot-meta' });
      const favSlot = meta.createSpan({ cls: 'weave-bm-foot-fav' });
      this.renderFaviconImage(favSlot, item, 'weave-bm-foot-fav-img', host || item.title);
      meta.createSpan({ text: host, cls: 'weave-bm-host' });
      if (item.added) {
        meta.createSpan({ text: item.added.slice(5), cls: 'weave-bm-date' });
      }

      const ops = footer.createDiv({ cls: 'weave-card-foot-ops' });

      if (!coverSrc) {
        const fetchCoverBtn = ops.createEl('button', {
          type: 'button',
          cls: 'weave-memo-op-btn',
          attr: { title: '自动抓取网页封面图' },
        });
        iconEl(fetchCoverBtn, 'image-plus', 'weave-memo-op-ico');
        fetchCoverBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          fetchCoverBtn.disabled = true;
          void this.plugin.enrichBookmarkVisual(item).finally(() => {
            fetchCoverBtn.disabled = false;
          });
        });
      }

      const copyBtn = ops.createEl('button', {
        type: 'button',
        cls: 'weave-memo-op-btn',
        attr: { title: '复制链接' },
      });
      iconEl(copyBtn, 'copy', 'weave-memo-op-ico');
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void this.copyBookmarkUrl(item.url);
      });

      const editBtn = ops.createEl('button', {
        type: 'button',
        cls: 'weave-memo-op-btn',
        attr: { title: '编辑收藏' },
      });
      iconEl(editBtn, 'pencil', 'weave-memo-op-ico');
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openBookmarkModal(item);
      });

      const delBtn = ops.createEl('button', {
        type: 'button',
        cls: 'weave-memo-op-btn is-danger',
        attr: { title: '删除收藏' },
      });
      iconEl(delBtn, 'trash-2', 'weave-memo-op-ico');
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void this.plugin.removeBookmark(item.url);
      });
    }
  }

  /** 独立「规划」视图：左栏完整待办清单 · 右栏长期规划卡片墙 */
  private renderPlansTab(el: HTMLElement): void {
    const grid = el.createDiv({ cls: 'weave-plans-workspace' });
    const focusedMs = this.getFocusedPlanMilestones();

    // 左栏：待办清单
    const leftCard = grid.createDiv({ cls: 'weave-bento-card' });
    const lHead = leftCard.createDiv({ cls: 'weave-card-head' });
    const lLeft = lHead.createDiv({ cls: 'weave-card-head-left' });
    iconEl(lLeft, 'check-square', 'weave-card-ico is-tone-blue');
    lLeft.createSpan({ text: '日常待办', cls: 'weave-card-title' });
    const openCnt = this.tasksModel.today.length + focusedMs.length + this.tasksModel.next.length;
    if (openCnt > 0) lLeft.createSpan({ text: String(openCnt), cls: 'weave-card-count' });

    const editBtn = lHead.createEl('button', { type: 'button', cls: 'weave-link-btn' });
    iconEl(editBtn, 'file-text', 'weave-link-ico');
    editBtn.createSpan({ text: '编辑 Tasks.md' });
    editBtn.addEventListener('click', () => void this.plugin.openTasksFile());

    // 添加待办输入栏（新建统一放入「近期清单」，点太阳图标再加入「今日聚焦」）
    const composer = leftCard.createDiv({ cls: 'weave-task-composer' });
    const input = composer.createEl('input', {
      type: 'text',
      cls: 'weave-task-add-input',
      attr: { placeholder: '写下待办事项，回车放入近期清单…', 'data-weave-focus-key': 'plans-task-add' },
    });
    const tools = composer.createDiv({ cls: 'weave-task-composer-tools' });

    const dateWrap = tools.createDiv({ cls: 'weave-date-pill-wrap' });
    const dateInput = dateWrap.createEl('input', {
      type: 'date',
      cls: 'weave-date-native-hidden',
      attr: { tabindex: '-1', 'aria-hidden': 'true' },
    });
    dateInput.value = this.newTaskDueDate;

    const dateBtn = dateWrap.createEl('button', {
      type: 'button',
      cls: `weave-date-pill-btn${this.newTaskDueDate ? ' has-value' : ''}`,
      attr: { title: '设置可选截止日期' },
    });
    iconEl(dateBtn, 'calendar', 'weave-act-ico');
    const dateLabel = dateBtn.createSpan({
      text: this.newTaskDueDate ? this.newTaskDueDate.slice(5) : '截止日期',
    });

    const clearDateBtn = dateWrap.createEl('button', {
      type: 'button',
      cls: 'weave-date-clear-btn',
      attr: { title: '清除截止日期', 'aria-label': '清除截止日期' },
    });
    setIcon(clearDateBtn, 'x');
    clearDateBtn.style.display = this.newTaskDueDate ? '' : 'none';

    const syncDateUi = () => {
      dateLabel.setText(this.newTaskDueDate ? this.newTaskDueDate.slice(5) : '截止日期');
      dateBtn.toggleClass('has-value', Boolean(this.newTaskDueDate));
      clearDateBtn.style.display = this.newTaskDueDate ? '' : 'none';
    };

    dateBtn.addEventListener('click', () => {
      const pickerInput = dateInput as HTMLInputElement & { showPicker?: () => void };
      if (typeof pickerInput.showPicker === 'function') {
        try {
          pickerInput.showPicker();
          return;
        } catch {
          // fallback below
        }
      }
      dateInput.focus();
      dateInput.click();
    });

    dateInput.addEventListener('change', () => {
      this.newTaskDueDate = dateInput.value.trim();
      syncDateUi();
    });

    clearDateBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      this.newTaskDueDate = '';
      dateInput.value = '';
      syncDateUi();
    });

    const submitTask = () => {
      const val = input.value.trim();
      if (!val) return;
      const due = this.newTaskDueDate;
      input.value = '';
      this.newTaskDueDate = '';
      dateInput.value = '';
      syncDateUi();
      this.pendingFocusKey = 'plans-task-add';
      void this.plugin.addTaskItem(val, 'next', due);
    };

    const addBtn = tools.createEl('button', { type: 'button', text: '加入清单', cls: 'weave-act-btn is-primary' });
    addBtn.addEventListener('click', submitTask);
    input.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' && !evt.isComposing) {
        evt.preventDefault();
        submitTask();
      }
    });

    const body = leftCard.createDiv({ cls: 'weave-tasks-sections' });

    // 今日聚焦（合并日常置顶待办 + 长期规划星标子任务）
    this.renderTodayFocusSection(body, this.tasksModel.today, focusedMs);
    // 近期清单
    this.renderTaskSectionBlock(body, '近期清单', this.tasksModel.next, '近期清单为空，在上方输入回车即可添加');

    // 已完成（默认折叠）
    if (this.tasksModel.done.length > 0) {
      const doneDetails = body.createEl('details', { cls: 'weave-done-details' });
      doneDetails.createEl('summary', { text: `已完成（${this.tasksModel.done.length}）` });
      const doneList = doneDetails.createDiv({ cls: 'weave-task-list' });
      for (const t of this.tasksModel.done.slice(0, 30)) {
        this.renderTaskRow(doneList, t);
      }
    }

    // 右栏：长期规划卡片墙
    const rightCol = grid.createDiv({ cls: 'weave-plans-col' });
    const rToolbar = rightCol.createDiv({ cls: 'weave-toolbar' });
    const chips = rToolbar.createDiv({ cls: 'weave-chips' });

    const counts: Record<PlanFilter, number> = {
      active: this.plansList.filter((p) => p.status === 'active').length,
      paused: this.plansList.filter((p) => p.status === 'paused').length,
      done: this.plansList.filter((p) => p.status === 'done').length,
      all: this.plansList.length,
    };
    const filterSpecs: Array<{ id: PlanFilter; label: string }> = [
      { id: 'active', label: `进行中 ${counts.active}` },
      { id: 'paused', label: `暂停 ${counts.paused}` },
      { id: 'done', label: `已完成 ${counts.done}` },
      { id: 'all', label: `全部 ${counts.all}` },
    ];
    for (const sp of filterSpecs) {
      const btn = chips.createEl('button', {
        type: 'button',
        text: sp.label,
        cls: `weave-chip${this.planFilter === sp.id ? ' is-active' : ''}`,
      });
      btn.addEventListener('click', () => {
        this.planFilter = sp.id;
        this.renderBody();
      });
    }

    const newPlanBtn = rToolbar.createEl('button', { type: 'button', cls: 'weave-cta-btn' });
    iconEl(newPlanBtn, 'plus', 'weave-btn-ico');
    newPlanBtn.createSpan({ text: '新建规划' });
    newPlanBtn.addEventListener('click', () => this.plugin.openNewPlanModal());

    const q = this.globalQuery.trim().toLowerCase();
    const visiblePlans = this.plansList.filter((p) => {
      if (this.planFilter !== 'all' && p.status !== this.planFilter) return false;
      if (!q) return true;
      const msText = p.milestones.map((m) => m.text).join(' ');
      return `${p.basename} ${msText}`.toLowerCase().includes(q);
    });

    if (!visiblePlans.length) {
      this.renderEmptyState(
        rightCol,
        'target',
        this.plansList.length ? '当前筛选下没有规划' : '还没有长期规划，点右上角「新建规划」手写第一份目标。',
      );
      return;
    }

    const wall = rightCol.createDiv({ cls: 'weave-plan-wall' });
    const orderedPlanPaths = this.plansList.map((p) => p.path);
    for (const plan of visiblePlans) {
      this.renderPlanCard(wall, plan, orderedPlanPaths);
    }
  }

  private renderTodayFocusSection(
    parent: HTMLElement,
    todayTasks: TaskItem[],
    focusedMs: Array<{ plan: PlanItem; milestone: PlanMilestone }>,
  ): void {
    const total = todayTasks.length + focusedMs.length;
    const sec = parent.createDiv({ cls: 'weave-task-sec' });
    const hdr = sec.createDiv({ cls: 'weave-task-sec-head' });
    hdr.createSpan({ text: '今日聚焦', cls: 'weave-task-sec-title' });
    if (total > 0) hdr.createSpan({ text: String(total), cls: 'weave-card-count' });

    if (!total) {
      sec.createDiv({ text: '点下方清单或右侧规划里的太阳图标即可加入今日聚焦', cls: 'weave-task-empty' });
      return;
    }
    const list = sec.createDiv({ cls: 'weave-task-list' });
    for (const t of todayTasks) this.renderTaskRow(list, t);
    for (const fm of focusedMs) this.renderFocusedMilestoneRow(list, fm.plan, fm.milestone);
  }

  private renderFocusedMilestoneRow(parent: HTMLElement, plan: PlanItem, ms: PlanMilestone): void {
    const row = parent.createDiv({ cls: 'weave-task-row' });

    const cb = row.createEl('button', {
      type: 'button',
      cls: 'weave-task-check',
      attr: { 'aria-label': '完成这项规划子任务' },
    });
    cb.addEventListener('click', (evt) => {
      evt.stopPropagation();
      void this.plugin.togglePlanMilestone(plan.path, ms.lineIndex);
    });

    const content = row.createDiv({ cls: 'weave-task-content' });
    const textEl = content.createSpan({ text: ms.text, cls: 'weave-task-text' });
    this.attachInlineEdit(textEl, ms.text, (next) => {
      void this.plugin.renamePlanMilestone(plan.path, ms.lineIndex, next);
    });

    const planTag = content.createEl('a', {
      text: plan.basename,
      href: plan.path,
      cls: 'weave-task-plan-badge',
      attr: { title: `来自规划「${plan.basename}」，点击打开笔记` },
    });
    planTag.addEventListener('click', (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      void this.openNote(plan.path, evt.ctrlKey || evt.metaKey);
    });

    const starBtn = row.createEl('button', {
      type: 'button',
      cls: 'weave-task-star is-active',
      attr: { title: '移出今日聚焦（保留在规划中）' },
    });
    setIcon(starBtn, 'sun');
    starBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      void this.plugin.togglePlanMilestoneFocus(plan.path, ms.lineIndex);
    });
  }

  private renderTaskSectionBlock(
    parent: HTMLElement,
    title: string,
    items: TaskItem[],
    emptyText: string,
  ): void {
    const sec = parent.createDiv({ cls: 'weave-task-sec' });
    const hdr = sec.createDiv({ cls: 'weave-task-sec-head' });
    hdr.createSpan({ text: title, cls: 'weave-task-sec-title' });
    if (items.length > 0) hdr.createSpan({ text: String(items.length), cls: 'weave-card-count' });

    if (!items.length) {
      sec.createDiv({ text: emptyText, cls: 'weave-task-empty' });
      return;
    }
    const list = sec.createDiv({ cls: 'weave-task-list' });
    for (const t of items) this.renderTaskRow(list, t);
  }

  private renderTaskRow(parent: HTMLElement, task: TaskItem): void {
    const todayStr = localDate();
    const isOverdue = !task.done && Boolean(task.dueDate) && task.dueDate < todayStr;
    const row = parent.createDiv({ cls: `weave-task-row${task.done ? ' is-done' : ''}` });

    if (!task.done) {
      const grip = row.createSpan({ cls: 'weave-drag-handle', attr: { title: '拖动排序' } });
      setIcon(grip, 'grip-vertical');
      this.attachRowDragDrop(
        row,
        { kind: 'task', lineIndex: task.lineIndex },
        (st) => st.kind === 'task' && st.lineIndex !== task.lineIndex,
        (st, pos) => {
          if (st.kind === 'task') {
            void this.plugin.reorderTaskItem(st.lineIndex, task.lineIndex, pos);
          }
        },
      );
    }

    const cb = row.createEl('button', {
      type: 'button',
      cls: `weave-task-check${task.done ? ' is-checked' : ''}`,
      attr: { 'aria-label': task.done ? '取消完成' : '标记完成' },
    });
    if (task.done) setIcon(cb, 'check');
    cb.addEventListener('click', (evt) => {
      evt.stopPropagation();
      void this.plugin.toggleTaskItem(task.lineIndex);
    });

    const content = row.createDiv({ cls: 'weave-task-content' });
    const textEl = content.createSpan({ text: task.text, cls: 'weave-task-text' });
    this.attachInlineEdit(textEl, task.text, (next) => {
      void this.plugin.renameTaskItem(task.lineIndex, next);
    });

    if (task.dueDate) {
      content.createSpan({
        text: task.dueDate.slice(5),
        cls: `weave-task-due${isOverdue ? ' is-overdue' : ''}`,
        attr: { title: `截止日期：${task.dueDate}` },
      });
    } else if (task.done && task.completedDate) {
      content.createSpan({ text: task.completedDate.slice(5), cls: 'weave-task-due' });
    }

    if (!task.done) {
      const isToday = task.section === 'today';
      const starBtn = row.createEl('button', {
        type: 'button',
        cls: `weave-task-star${isToday ? ' is-active' : ''}`,
        attr: { title: isToday ? '移回近期清单' : '置顶到今日聚焦' },
      });
      setIcon(starBtn, 'sun');
      starBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        void this.plugin.moveTaskItemSection(task.lineIndex, isToday ? 'next' : 'today');
      });
    }

    const delBtn = row.createEl('button', {
      type: 'button',
      cls: 'weave-task-del',
      attr: { title: '删除这条待办' },
    });
    setIcon(delBtn, 'x');
    delBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      void this.plugin.removeTaskItem(task.lineIndex);
    });
  }

  private renderPlanCard(parent: HTMLElement, plan: PlanItem, orderedPlanPaths: string[]): void {
    const card = parent.createDiv({ cls: 'weave-bento-card weave-plan-card' });

    const head = card.createDiv({ cls: 'weave-plan-card-head' });
    head.draggable = true;
    head.addEventListener('dragstart', (evt) => {
      this.dragState = { kind: 'plan', planPath: plan.path };
      card.addClass('is-dragging');
      if (evt.dataTransfer) {
        evt.dataTransfer.effectAllowed = 'move';
        evt.dataTransfer.setData('text/plain', plan.path);
        evt.dataTransfer.setDragImage(card, 24, 20);
      }
    });
    head.addEventListener('dragend', () => {
      this.dragState = null;
      card.removeClass('is-dragging');
      this.bodyEl?.querySelectorAll('.weave-plan-card.is-drop-before, .weave-plan-card.is-drop-after').forEach((el) => {
        el.removeClass('is-drop-before');
        el.removeClass('is-drop-after');
      });
    });

    card.addEventListener('dragover', (evt) => {
      if (this.dragState?.kind !== 'plan' || this.dragState.planPath === plan.path) return;
      evt.preventDefault();
      if (evt.dataTransfer) evt.dataTransfer.dropEffect = 'move';
      const rect = card.getBoundingClientRect();
      const isBefore = evt.clientY < rect.top + rect.height / 2;
      card.toggleClass('is-drop-before', isBefore);
      card.toggleClass('is-drop-after', !isBefore);
    });
    card.addEventListener('dragleave', (evt) => {
      const related = evt.relatedTarget as Node | null;
      if (related && card.contains(related)) return;
      card.removeClass('is-drop-before');
      card.removeClass('is-drop-after');
    });
    card.addEventListener('drop', (evt) => {
      if (this.dragState?.kind !== 'plan' || this.dragState.planPath === plan.path) return;
      evt.preventDefault();
      const fromPath = this.dragState.planPath;
      this.dragState = null;
      const rect = card.getBoundingClientRect();
      const pos: 'before' | 'after' = evt.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      card.removeClass('is-drop-before');
      card.removeClass('is-drop-after');
      const nextPaths = computeReorderedPlanPaths(orderedPlanPaths, fromPath, plan.path, pos);
      void this.plugin.reorderPlans(nextPaths);
    });

    const headLeft = head.createDiv({ cls: 'weave-plan-card-head-left' });
    const grip = headLeft.createSpan({
      cls: 'weave-plan-card-grip',
      attr: { title: '拖动标题栏调整规划顺序' },
    });
    setIcon(grip, 'grip-vertical');

    const titleLink = headLeft.createEl('a', {
      text: plan.basename,
      href: plan.path,
      cls: 'weave-plan-card-title',
      attr: { title: '打开规划笔记' },
    });
    titleLink.addEventListener('click', (evt) => {
      evt.preventDefault();
      void this.openNote(plan.path, evt.ctrlKey || evt.metaKey);
    });

    const badges = head.createDiv({ cls: 'weave-plan-badges' });

    // 点击周期胶囊直接循环切换：季度 → 年度 → 长期
    const nextHorizonMap: Record<PlanHorizon, PlanHorizon> = {
      quarter: 'year',
      year: 'long',
      long: 'quarter',
    };
    const horizonBtn = badges.createEl('button', {
      type: 'button',
      text: HORIZON_LABELS[plan.horizon],
      cls: 'weave-plan-pill is-purple',
      attr: { title: '点击切换周期（季度 / 年度 / 长期）' },
    });
    horizonBtn.addEventListener('click', () => {
      void this.plugin.updatePlanMeta(plan.path, { horizon: nextHorizonMap[plan.horizon] });
    });

    // 点击状态胶囊直接切换：进行中 → 暂停 → 已完成
    const nextStatusMap: Record<PlanStatus, PlanStatus> = {
      active: 'paused',
      paused: 'done',
      done: 'active',
    };
    const statusCls = plan.status === 'done' ? 'is-green' : plan.status === 'paused' ? 'is-muted' : 'is-learn';
    const statusBtn = badges.createEl('button', {
      type: 'button',
      text: PLAN_STATUS_LABELS[plan.status],
      cls: `weave-plan-pill ${statusCls}`,
      attr: { title: '点击切换状态（进行中 / 暂停 / 已完成）' },
    });
    statusBtn.addEventListener('click', () => {
      void this.plugin.updatePlanMeta(plan.path, { status: nextStatusMap[plan.status] });
    });

    if (plan.targetDate) {
      badges.createSpan({ text: plan.targetDate, cls: 'weave-plan-target' });
    }

    const delPlanBtn = badges.createEl('button', {
      type: 'button',
      cls: 'weave-plan-del-btn',
      attr: { title: '删除规划（移入回收站）' },
    });
    setIcon(delPlanBtn, 'trash-2');
    delPlanBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      new ConfirmDeletePlanModal(this.app, plan.basename, plan.milestones.length, () =>
        this.plugin.deletePlanNote(plan.path),
      ).open();
    });

    if (plan.goal) {
      card.createDiv({ text: plan.goal, cls: 'weave-plan-goal' });
    }

    // 进度条
    const progRow = card.createDiv({ cls: 'weave-plan-prog-row' });
    const track = progRow.createDiv({ cls: 'weave-progress-track' });
    const fill = track.createDiv({ cls: 'weave-progress-fill' });
    fill.style.width = `${plan.percent}%`;
    progRow.createSpan({
      text: plan.totalCount > 0 ? `${plan.doneCount}/${plan.totalCount} · ${plan.percent}%` : '0 项里程碑',
      cls: 'weave-plan-prog-txt',
    });

    // 按顶层里程碑分组（保留嵌套子任务树结构）
    const groups: Array<{ root: PlanMilestone; items: PlanMilestone[] }> = [];
    for (const ms of plan.milestones) {
      if (ms.depth === 0 || groups.length === 0) {
        groups.push({ root: ms, items: [ms] });
      } else {
        groups[groups.length - 1].items.push(ms);
      }
    }
    const activeGroups = groups.filter((g) => !g.root.done || g.items.some((x) => !x.done));
    const doneGroups = groups.filter((g) => g.root.done && g.items.every((x) => x.done));

    // 若当前正在给某条里程碑连续输入子任务，算出该父节点的最后一个后代行号，把输入框紧跟在其子树末尾
    const activeSub =
      this.activeSubtaskParent?.planPath === plan.path ? this.activeSubtaskParent : null;
    let subInputAfterLine = -1;
    let subInputParent: PlanMilestone | null = null;
    if (activeSub) {
      const idx = plan.milestones.findIndex((m) => m.lineIndex === activeSub.parentLineIndex);
      if (idx !== -1) {
        subInputParent = plan.milestones[idx];
        let lastIdx = idx;
        for (let k = idx + 1; k < plan.milestones.length; k++) {
          if (plan.milestones[k].depth <= subInputParent.depth) break;
          lastIdx = k;
        }
        subInputAfterLine = plan.milestones[lastIdx].lineIndex;
      }
    }

    if (activeGroups.length > 0) {
      const msList = card.createDiv({ cls: 'weave-plan-ms-list' });
      for (const g of activeGroups) {
        let collapsedDepth: number | null = null;
        for (const ms of g.items) {
          if (collapsedDepth !== null) {
            if (ms.depth > collapsedDepth) continue;
            collapsedDepth = null;
          }
          this.renderPlanMilestoneRow(msList, plan.path, ms);
          const isCollapsed = ms.hasChildren && this.collapsedMilestones.has(`${plan.path}::${ms.depth}::${ms.text}`);
          if (isCollapsed) collapsedDepth = ms.depth;
          if (!isCollapsed && subInputParent && ms.lineIndex === subInputAfterLine) {
            this.renderSubtaskInlineInput(msList, plan.path, subInputParent);
          }
        }
      }
    }

    // 已完成里程碑折叠区（按整棵完成的顶层里程碑归档）
    if (doneGroups.length > 0) {
      const doneBox = card.createEl('details', { cls: 'weave-plan-done-box' });
      doneBox.createEl('summary', { text: `已完成 ${doneGroups.length} 项` });
      const msList = doneBox.createDiv({ cls: 'weave-plan-ms-list' });
      for (const g of doneGroups) {
        for (const ms of g.items) {
          this.renderPlanMilestoneRow(msList, plan.path, ms);
        }
      }
    }

    // 原地回车新增顶层里程碑输入框（连续回车不丢焦点）
    const rootFocusKey = `plan-root:${plan.path}`;
    const addRow = card.createDiv({ cls: 'weave-plan-add-row' });
    const addInput = addRow.createEl('input', {
      type: 'text',
      cls: 'weave-plan-add-input',
      attr: { placeholder: '+ 添加里程碑，回车保存…', 'data-weave-focus-key': rootFocusKey },
    });
    addInput.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' && !evt.isComposing) {
        evt.preventDefault();
        const val = addInput.value.trim();
        if (!val) return;
        addInput.value = '';
        this.activeSubtaskParent = null;
        this.pendingFocusKey = rootFocusKey;
        void this.plugin.addPlanMilestone(plan.path, val);
      }
    });
  }

  private renderSubtaskInlineInput(parent: HTMLElement, planPath: string, parentMs: PlanMilestone): void {
    const focusKey = `plan-sub:${planPath}:${parentMs.lineIndex}`;
    const wrap = parent.createDiv({ cls: 'weave-plan-sub-add-row' });
    const level = Math.min(parentMs.depth + 1, 3);
    wrap.style.marginLeft = `${level * 22}px`;

    const input = wrap.createEl('input', {
      type: 'text',
      cls: 'weave-plan-sub-input',
      attr: {
        placeholder: `+ 添加「${parentMs.text}」的子任务，回车继续，Esc 结束…`,
        'data-weave-focus-key': focusKey,
      },
    });

    let skipBlur = false;

    const cancelBtn = wrap.createEl('button', {
      type: 'button',
      cls: 'weave-plan-sub-cancel',
      attr: { title: '关闭子任务输入' },
    });
    setIcon(cancelBtn, 'x');
    cancelBtn.addEventListener('mousedown', (evt) => {
      evt.preventDefault();
      skipBlur = true;
      this.activeSubtaskParent = null;
      this.renderBody();
    });

    input.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape') {
        evt.preventDefault();
        skipBlur = true;
        this.activeSubtaskParent = null;
        this.renderBody();
        return;
      }
      if (evt.key === 'Enter' && !evt.isComposing) {
        evt.preventDefault();
        skipBlur = true;
        const val = input.value.trim();
        if (!val) {
          this.activeSubtaskParent = null;
          this.renderBody();
          return;
        }
        input.value = '';
        this.activeSubtaskParent = { planPath, parentLineIndex: parentMs.lineIndex };
        this.pendingFocusKey = focusKey;
        void this.plugin.addPlanSubtask(planPath, parentMs.lineIndex, val);
      }
    });

    input.addEventListener('blur', () => {
      if (skipBlur) return;
      if (
        this.activeSubtaskParent?.planPath !== planPath ||
        this.activeSubtaskParent.parentLineIndex !== parentMs.lineIndex
      ) {
        return;
      }
      const val = input.value.trim();
      this.activeSubtaskParent = null;
      this.pendingFocusKey = null;
      if (val) {
        void this.plugin.addPlanSubtask(planPath, parentMs.lineIndex, val);
      } else {
        this.renderBody();
      }
    });
  }

  private attachRowDragDrop(
    row: HTMLElement,
    dragInfo: { kind: 'task'; lineIndex: number } | { kind: 'milestone'; planPath: string; lineIndex: number },
    canDrop: (
      state:
        | { kind: 'task'; lineIndex: number }
        | { kind: 'milestone'; planPath: string; lineIndex: number }
        | { kind: 'plan'; planPath: string },
    ) => boolean,
    onDrop: (
      state:
        | { kind: 'task'; lineIndex: number }
        | { kind: 'milestone'; planPath: string; lineIndex: number }
        | { kind: 'plan'; planPath: string },
      position: 'before' | 'after',
    ) => void,
  ): void {
    row.draggable = true;

    row.addEventListener('dragstart', (evt) => {
      if (row.querySelector('input')) {
        evt.preventDefault();
        return;
      }
      this.dragState = dragInfo;
      row.addClass('is-dragging');
      if (evt.dataTransfer) {
        evt.dataTransfer.effectAllowed = 'move';
        evt.dataTransfer.setData('text/plain', String(dragInfo.lineIndex));
      }
    });

    row.addEventListener('dragend', () => {
      this.dragState = null;
      row.removeClass('is-dragging');
      this.bodyEl?.querySelectorAll('.is-drop-before, .is-drop-after').forEach((el) => {
        el.removeClass('is-drop-before');
        el.removeClass('is-drop-after');
      });
    });

    row.addEventListener('dragover', (evt) => {
      if (!this.dragState || !canDrop(this.dragState)) return;
      evt.preventDefault();
      if (evt.dataTransfer) evt.dataTransfer.dropEffect = 'move';
      const rect = row.getBoundingClientRect();
      const isBefore = evt.clientY < rect.top + rect.height / 2;
      row.toggleClass('is-drop-before', isBefore);
      row.toggleClass('is-drop-after', !isBefore);
    });

    row.addEventListener('dragleave', (evt) => {
      const related = evt.relatedTarget as Node | null;
      if (related && row.contains(related)) return;
      row.removeClass('is-drop-before');
      row.removeClass('is-drop-after');
    });

    row.addEventListener('drop', (evt) => {
      if (!this.dragState || !canDrop(this.dragState)) return;
      evt.preventDefault();
      const st = this.dragState;
      this.dragState = null;
      const rect = row.getBoundingClientRect();
      const pos: 'before' | 'after' = evt.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      row.removeClass('is-drop-before');
      row.removeClass('is-drop-after');
      onDrop(st, pos);
    });
  }

  private attachInlineEdit(
    textEl: HTMLElement,
    currentText: string,
    onSave: (nextText: string) => void,
  ): void {
    textEl.setAttr('title', '双击修改文字');
    textEl.addEventListener('dblclick', (evt) => {
      evt.stopPropagation();
      const parent = textEl.parentElement;
      if (!parent) return;

      const dragRow = textEl.closest<HTMLElement>('.weave-task-row, .weave-plan-ms-row');
      const wasDraggable = dragRow?.draggable ?? false;
      if (dragRow) dragRow.draggable = false;

      const input = parent.doc.createElement('input');
      input.type = 'text';
      input.value = currentText;
      input.className = 'weave-inline-edit-input';
      parent.replaceChild(input, textEl);
      input.focus();
      input.select();

      let finished = false;
      const finish = (commit: boolean) => {
        if (finished) return;
        finished = true;
        if (dragRow) dragRow.draggable = wasDraggable;
        const next = input.value.trim();
        if (commit && next && next !== currentText) {
          onSave(next);
          return;
        }
        if (input.parentElement === parent) {
          parent.replaceChild(textEl, input);
        }
      };

      input.addEventListener('keydown', (ke) => {
        if (ke.key === 'Enter' && !ke.isComposing) {
          ke.preventDefault();
          finish(true);
        } else if (ke.key === 'Escape') {
          ke.preventDefault();
          finish(false);
        }
      });
      input.addEventListener('blur', () => finish(true));
    });
  }

  private renderPlanMilestoneRow(
    parent: HTMLElement,
    planPath: string,
    ms: PlanMilestone,
  ): void {
    const row = parent.createDiv({
      cls: `weave-plan-ms-row${ms.done ? ' is-done' : ''}${ms.depth > 0 ? ' is-subtask' : ''}${ms.hasChildren ? ' is-parent' : ''}`,
    });
    if (ms.depth > 0) {
      row.style.marginLeft = `${Math.min(ms.depth, 3) * 22}px`;
    }

    if (!ms.done) {
      const grip = row.createSpan({ cls: 'weave-drag-handle', attr: { title: '拖动排序（可连同子任务一起拖动）' } });
      setIcon(grip, 'grip-vertical');
      this.attachRowDragDrop(
        row,
        { kind: 'milestone', planPath, lineIndex: ms.lineIndex },
        (st) => st.kind === 'milestone' && st.planPath === planPath && st.lineIndex !== ms.lineIndex,
        (st, pos) => {
          if (st.kind === 'milestone') {
            this.activeSubtaskParent = null;
            void this.plugin.reorderPlanMilestone(planPath, st.lineIndex, ms.lineIndex, pos);
          }
        },
      );
    }

    const cb = row.createEl('button', {
      type: 'button',
      cls: `weave-task-check${ms.done ? ' is-checked' : ''}`,
    });
    if (ms.done) setIcon(cb, 'check');
    cb.addEventListener('click', (evt) => {
      evt.stopPropagation();
      void this.plugin.togglePlanMilestone(planPath, ms.lineIndex);
    });

    const textEl = row.createSpan({ text: ms.text, cls: 'weave-task-text' });
    this.attachInlineEdit(textEl, ms.text, (next) => {
      void this.plugin.renamePlanMilestone(planPath, ms.lineIndex, next);
    });

    // 把折叠开关合并到子任务进度胶囊（▾ 0/2）里，左侧无需留空槽，同级复选框自然齐平
    if (ms.hasChildren && ms.childTotalCount > 0) {
      const foldKey = `${planPath}::${ms.depth}::${ms.text}`;
      const isCollapsed = this.collapsedMilestones.has(foldKey);
      const foldPill = row.createEl('button', {
        type: 'button',
        cls: `weave-plan-sub-pill${isCollapsed ? ' is-collapsed' : ''}`,
        attr: { title: isCollapsed ? '点击展开子任务' : '点击收起子任务' },
      });
      iconEl(foldPill, isCollapsed ? 'chevron-right' : 'chevron-down', 'weave-plan-sub-pill-ico');
      foldPill.createSpan({ text: `${ms.childDoneCount}/${ms.childTotalCount}` });
      foldPill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        if (isCollapsed) this.collapsedMilestones.delete(foldKey);
        else this.collapsedMilestones.add(foldKey);
        this.renderBody();
      });
    }

    if (!ms.done && ms.depth < 3) {
      const isAdding =
        this.activeSubtaskParent?.planPath === planPath &&
        this.activeSubtaskParent.parentLineIndex === ms.lineIndex;
      const addSubBtn = row.createEl('button', {
        type: 'button',
        cls: `weave-task-sub-add${isAdding ? ' is-active' : ''}`,
        attr: { title: '添加子任务' },
      });
      setIcon(addSubBtn, 'plus');
      addSubBtn.addEventListener('mousedown', (evt) => {
        // 阻止先触发旧子任务输入框 blur 造成二次重绘，直接平滑切换或收起
        evt.preventDefault();
      });
      addSubBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        if (isAdding) {
          this.activeSubtaskParent = null;
        } else {
          this.collapsedMilestones.delete(`${planPath}::${ms.depth}::${ms.text}`);
          this.activeSubtaskParent = { planPath, parentLineIndex: ms.lineIndex };
          this.pendingFocusKey = `plan-sub:${planPath}:${ms.lineIndex}`;
        }
        this.renderBody();
      });
    }

    if (!ms.done) {
      const starBtn = row.createEl('button', {
        type: 'button',
        cls: `weave-task-star${ms.focused ? ' is-active' : ''}`,
        attr: { title: ms.focused ? '移出今日聚焦' : '加入今日聚焦' },
      });
      setIcon(starBtn, 'sun');
      starBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        void this.plugin.togglePlanMilestoneFocus(planPath, ms.lineIndex);
      });
    }

    const delBtn = row.createEl('button', {
      type: 'button',
      cls: 'weave-task-del',
      attr: { title: ms.hasChildren ? '删除这条里程碑及其全部子任务' : '删除这条里程碑' },
    });
    setIcon(delBtn, 'x');
    delBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      if (
        this.activeSubtaskParent?.planPath === planPath &&
        this.activeSubtaskParent.parentLineIndex === ms.lineIndex
      ) {
        this.activeSubtaskParent = null;
      }
      void this.plugin.removePlanMilestone(planPath, ms.lineIndex);
    });
  }

  /** 极简单行 AI 快捷指令条（无多余标题框，紧凑利落） */
  private renderBentoCommandsCard(parent: HTMLElement): void {
    const m = this.currentModel;
    const card = parent.createDiv({ cls: 'weave-bento-card weave-cmd-card' });

    const cmdRow = card.createDiv({ cls: 'weave-cmd-grid' });
    const cmds = [
      { cmd: '/weave-rss', label: '筛 RSS', icon: 'rss', count: 0, accent: false },
      { cmd: '/weave-triage', label: '补摘要', icon: 'sparkles', count: m.triageCount, accent: m.triageCount > 0 },
      { cmd: '/weave-file', label: '入库', icon: 'rocket', count: m.ready.length, accent: m.ready.length > 0 },
    ];
    for (const c of cmds) {
      const pill = cmdRow.createEl('button', {
        type: 'button',
        cls: `weave-cmd-pill${c.accent ? ' is-accent' : ''}`,
        attr: { title: `点击复制 ${c.cmd}` },
      });
      iconEl(pill, c.icon, 'weave-cmd-ico');
      pill.createSpan({ text: c.label });
      if (c.count > 0) {
        pill.createSpan({ text: String(c.count), cls: 'weave-cmd-badge' });
      }
      pill.addEventListener('click', () => void this.copyCommand(c.cmd));
    }
  }

  private renderBentoCategoriesCard(parent: HTMLElement): void {
    const card = parent.createDiv({ cls: 'weave-bento-card' });

    const head = card.createDiv({ cls: 'weave-card-head' });
    const headLeft = head.createDiv({ cls: 'weave-card-head-left' });
    iconEl(headLeft, 'folder-tree', 'weave-card-ico is-tone-green');
    headLeft.createSpan({ text: '分类', cls: 'weave-card-title' });

    const headRight = head.createDiv({ cls: 'weave-card-head-right' });
    const cfgBtn = headRight.createEl('button', {
      type: 'button',
      cls: 'weave-link-btn',
      attr: { title: '编辑分类指导' },
    });
    cfgBtn.createSpan({ text: '编辑' });
    cfgBtn.addEventListener('click', () => this.plugin.openPluginSettings());

    const countByCat = new Map<string, number>();
    for (const item of this.currentModel.filed) {
      if (item.category) countByCat.set(item.category, (countByCat.get(item.category) || 0) + 1);
    }
    const guidanceMap = new Map<string, string>();
    for (const r of this.categoryRules) guidanceMap.set(r.category, r.guidance);

    const grid = card.createDiv({ cls: 'weave-cat-bento' });
    for (const cat of this.notesCategories) {
      const meta = getCategoryMeta(cat);
      const cnt = countByCat.get(cat) || 0;
      const tile = grid.createEl('button', {
        type: 'button',
        cls: 'weave-cat-tile',
        attr: { title: guidanceMap.get(cat) || cat },
      });
      const icoWrap = tile.createDiv({ cls: `weave-cat-tile-ico is-tone-${meta.tone}` });
      setIcon(icoWrap, meta.icon);

      tile.createSpan({ text: cat, cls: 'weave-cat-tile-name' });
      tile.createSpan({ text: String(cnt), cls: 'weave-cat-tile-cnt' });

      tile.addEventListener('click', () => this.switchTab('notes', { notesFilter: cat }));
    }
  }

  private renderBentoRecentCard(parent: HTMLElement): void {
    const recent = getRecentItems(this.currentModel, 5);
    if (!recent.length) return;

    const card = parent.createDiv({ cls: 'weave-bento-card' });
    const head = card.createDiv({ cls: 'weave-card-head' });
    const headLeft = head.createDiv({ cls: 'weave-card-head-left' });
    iconEl(headLeft, 'clock', 'weave-card-ico is-tone-neutral');
    headLeft.createSpan({ text: '最近', cls: 'weave-card-title' });

    const list = card.createDiv({ cls: 'weave-recent-list' });
    for (const item of recent) {
      const row = list.createEl('a', { cls: 'weave-recent-row', href: item.path });
      const dotTone = item.zone === 'workbench' ? 'orange' : item.zone === 'notes' ? 'green' : 'blue';
      row.createSpan({ cls: `weave-recent-dot is-tone-${dotTone}` });
      row.createSpan({ text: item.basename, cls: 'weave-recent-title' });
      row.createSpan({ text: formatRelativeDate(item), cls: 'weave-recent-date' });
      row.addEventListener('click', (evt) => {
        evt.preventDefault();
        void this.openNote(item.path, evt.ctrlKey || evt.metaKey);
      });
    }
  }

  // ══════════════════════════════════════════════════
  // 2. 全局搜索结果
  // ══════════════════════════════════════════════════
  private renderGlobalSearchResults(el: HTMLElement, query: string): void {
    const results = searchHomeItems(this.currentModel, query);
    const qLow = query.toLowerCase();
    const matchedBookmarks = this.bookmarkItems.filter(
      (b) =>
        b.title.toLowerCase().includes(qLow) ||
        b.url.toLowerCase().includes(qLow) ||
        b.note.toLowerCase().includes(qLow) ||
        b.category.toLowerCase().includes(qLow),
    );
    const totalCount = results.length + matchedBookmarks.length;

    const bar = el.createDiv({ cls: 'weave-section-bar' });
    bar.createSpan({ text: `「${query}」· ${totalCount} 条结果`, cls: 'weave-section-label' });
    const clear = bar.createEl('button', { type: 'button', text: '返回', cls: 'weave-link-btn' });
    clear.addEventListener('click', () => {
      this.globalQuery = '';
      if (this.searchInputEl) this.searchInputEl.value = '';
      if (this.searchClearEl) this.searchClearEl.style.display = 'none';
      this.renderBody();
    });

    if (totalCount === 0) {
      this.renderEmptyState(el, 'search', '没有匹配的笔记或网址收藏');
      return;
    }

    if (results.length > 0) {
      const card = el.createDiv({ cls: 'weave-bento-card' });
      const list = card.createDiv({ cls: 'weave-media-list' });
      for (const item of results) {
        const mode: 'inbox' | 'workbench' | 'ready' | 'notes' =
          item.status === 'ready' ? 'ready' : item.zone === 'inbox' ? 'inbox' : item.zone === 'workbench' ? 'workbench' : 'notes';
        this.renderMediaRow(list, item, mode);
      }
    }

    if (matchedBookmarks.length > 0) {
      const bmBar = el.createDiv({ cls: 'weave-section-bar weave-bm-search-head' });
      bmBar.createSpan({ text: `网址收藏 · ${matchedBookmarks.length} 条`, cls: 'weave-section-label' });
      const bmCard = el.createDiv({ cls: 'weave-bento-card' });
      const bmList = bmCard.createDiv({ cls: 'weave-bm-bento-list' });
      for (const item of matchedBookmarks) {
        const host = extractBookmarkHost(item.url);
        const row = bmList.createEl('a', {
          cls: 'weave-bm-bento-row',
          attr: { href: item.url, target: '_blank', rel: 'noopener noreferrer', title: item.note || item.url },
        });
        const icoBox = row.createDiv({ cls: `weave-bm-bento-ico is-tone-${getBookmarkTone(host)}` });
        this.renderFaviconImage(icoBox, item, 'weave-bm-bento-fav', host || item.title);
        const main = row.createDiv({ cls: 'weave-bm-bento-main' });
        main.createSpan({ text: item.title, cls: 'weave-bm-bento-title' });
        main.createSpan({ text: host, cls: 'weave-bm-bento-host' });
        row.createSpan({ text: item.category, cls: 'weave-bm-bento-cat' });
      }
    }
  }

  // ══════════════════════════════════════════════════
  // 3. 独立视图：收集箱 / 工作台 / 待入库 / 知识库
  // ══════════════════════════════════════════════════
  private renderInboxPanel(el: HTMLElement): void {
    const all = this.currentModel.inbox;
    const toolbar = el.createDiv({ cls: 'weave-toolbar' });
    const chips = toolbar.createDiv({ cls: 'weave-chips' });

    const learnCount = all.filter((i) => i.aiRecommend === 'learn').length;
    const skipCount = all.filter((i) => i.aiRecommend === 'skip').length;
    const triageCount = all.filter((i) => i.needsTriage).length;

    const specs: Array<{ id: InboxSubFilter; label: string }> = [
      { id: 'all', label: `全部 ${all.length}` },
      { id: 'learn', label: `推荐 ${learnCount}` },
      { id: 'skip', label: `跳过 ${skipCount}` },
    ];
    if (triageCount > 0) specs.push({ id: 'triage', label: `待摘要 ${triageCount}` });

    for (const sp of specs) {
      const btn = chips.createEl('button', {
        text: sp.label,
        type: 'button',
        cls: `weave-chip${this.inboxFilter === sp.id ? ' is-active' : ''}`,
      });
      btn.addEventListener('click', () => {
        this.inboxFilter = sp.id;
        this.renderBody();
      });
    }

    const rightTools = toolbar.createDiv({ cls: 'weave-toolbar-right' });
    if (triageCount > 0) {
      const copyBtn = rightTools.createEl('button', { type: 'button', cls: 'weave-subtle-btn' });
      iconEl(copyBtn, 'copy', 'weave-btn-ico');
      copyBtn.createSpan({ text: '/weave-triage' });
      copyBtn.addEventListener('click', () => void this.copyCommand('/weave-triage'));
    }
    this.renderLayoutToggle(rightTools, this.inboxLayout, (next) => {
      this.inboxLayout = next;
      this.renderBody();
    });

    const q = this.globalQuery.trim().toLowerCase();
    const filtered = all.filter((item) => {
      if (this.inboxFilter === 'learn' && item.aiRecommend !== 'learn') return false;
      if (this.inboxFilter === 'skip' && item.aiRecommend !== 'skip') return false;
      if (this.inboxFilter === 'triage' && !item.needsTriage) return false;
      if (!q) return true;
      return `${item.basename} ${item.summary} ${item.aiReason} ${item.tags.join(' ')}`.toLowerCase().includes(q);
    });

    if (!filtered.length) {
      this.renderEmptyState(el, 'inbox', all.length ? '无匹配资料' : '收集箱已清空');
      return;
    }

    if (this.inboxLayout === 'cards') {
      const grid = el.createDiv({ cls: 'weave-gallery-grid' });
      for (const item of filtered) this.renderGalleryCard(grid, item, 'inbox');
    } else {
      const card = el.createDiv({ cls: 'weave-bento-card' });
      const list = card.createDiv({ cls: 'weave-media-list' });
      for (const item of filtered) this.renderMediaRow(list, item, 'inbox');
    }
  }

  private renderWorkbenchPanel(el: HTMLElement): void {
    const q = this.globalQuery.trim().toLowerCase();
    const items = this.currentModel.workbench.filter((item) => {
      if (!q) return true;
      return `${item.basename} ${item.summary} ${item.tags.join(' ')}`.toLowerCase().includes(q);
    });

    const toolbar = el.createDiv({ cls: 'weave-toolbar' });
    toolbar.createSpan({ text: `${items.length} 篇`, cls: 'weave-section-label' });
    const rightTools = toolbar.createDiv({ cls: 'weave-toolbar-right' });
    this.renderLayoutToggle(rightTools, this.workbenchLayout, (next) => {
      this.workbenchLayout = next;
      this.renderBody();
    });

    if (!items.length) {
      this.renderEmptyState(el, 'book-open', '工作台为空');
      return;
    }

    if (this.workbenchLayout === 'cards') {
      const grid = el.createDiv({ cls: 'weave-gallery-grid' });
      for (const item of items) this.renderGalleryCard(grid, item, 'workbench');
    } else {
      const card = el.createDiv({ cls: 'weave-bento-card' });
      const list = card.createDiv({ cls: 'weave-media-list' });
      for (const item of items) this.renderMediaRow(list, item, 'workbench');
    }
  }

  private renderReadyPanel(el: HTMLElement): void {
    const items = this.currentModel.ready;
    if (!items.length) {
      this.renderEmptyState(el, 'rocket', '暂无待入库笔记');
      return;
    }

    const toolbar = el.createDiv({ cls: 'weave-toolbar' });
    toolbar.createSpan({ text: `${items.length} 篇待入库`, cls: 'weave-section-label' });
    const copyBtn = toolbar.createEl('button', { type: 'button', cls: 'weave-cta-btn' });
    iconEl(copyBtn, 'copy', 'weave-btn-ico');
    copyBtn.createSpan({ text: '复制 /weave-file' });
    copyBtn.addEventListener('click', () => void this.copyCommand('/weave-file'));

    const card = el.createDiv({ cls: 'weave-bento-card' });
    const list = card.createDiv({ cls: 'weave-media-list' });
    for (const item of items) this.renderMediaRow(list, item, 'ready');
  }

  private renderNotesPanel(el: HTMLElement): void {
    const all = this.currentModel.filed;
    const toolbar = el.createDiv({ cls: 'weave-toolbar' });
    const chips = toolbar.createDiv({ cls: 'weave-chips' });

    const countByCat = new Map<string, number>();
    let humanCount = 0;
    for (const item of all) {
      if (item.origin === 'human') humanCount++;
      if (item.category) countByCat.set(item.category, (countByCat.get(item.category) || 0) + 1);
    }

    const chipDefs: Array<{ id: string; label: string }> = [
      { id: 'ALL', label: `全部 ${all.length}` },
      { id: 'HUMAN', label: `手写 ${humanCount}` },
      ...this.notesCategories.map((c) => ({
        id: c,
        label: countByCat.get(c) ? `${c} ${countByCat.get(c)}` : c,
      })),
    ];

    for (const cd of chipDefs) {
      const btn = chips.createEl('button', {
        text: cd.label,
        type: 'button',
        cls: `weave-chip${this.notesFilter === cd.id ? ' is-active' : ''}`,
      });
      btn.addEventListener('click', () => {
        this.notesFilter = cd.id;
        this.renderBody();
      });
    }

    const rightTools = toolbar.createDiv({ cls: 'weave-toolbar-right' });
    this.renderLayoutToggle(rightTools, this.notesLayout, (next) => {
      this.notesLayout = next;
      this.renderBody();
    });

    const filtered = filterFiledItems(all, this.notesFilter, this.globalQuery);
    if (!filtered.length) {
      this.renderEmptyState(el, 'library', all.length ? '无匹配笔记' : '知识库为空');
      return;
    }

    if (this.notesLayout === 'cards') {
      const grid = el.createDiv({ cls: 'weave-gallery-grid' });
      for (const item of filtered) this.renderGalleryCard(grid, item, 'notes');
    } else {
      const card = el.createDiv({ cls: 'weave-bento-card' });
      const list = card.createDiv({ cls: 'weave-media-list' });
      for (const item of filtered) this.renderMediaRow(list, item, 'notes');
    }
  }

  private renderLayoutToggle(parent: HTMLElement, current: ViewLayout, onChange: (next: ViewLayout) => void): void {
    const group = parent.createDiv({ cls: 'weave-layout-toggle' });
    const cardBtn = group.createEl('button', {
      type: 'button',
      cls: `weave-layout-btn${current === 'cards' ? ' is-active' : ''}`,
      attr: { title: '卡片视图' },
    });
    setIcon(cardBtn, 'layout-grid');
    cardBtn.addEventListener('click', () => {
      if (current !== 'cards') onChange('cards');
    });

    const listBtn = group.createEl('button', {
      type: 'button',
      cls: `weave-layout-btn${current === 'list' ? ' is-active' : ''}`,
      attr: { title: '列表视图' },
    });
    setIcon(listBtn, 'list');
    listBtn.addEventListener('click', () => {
      if (current !== 'list') onChange('list');
    });
  }

  // ══════════════════════════════════════════════════
  // 4. 极简卡片 & 列表行（无图时不硬塞大灰框）
  // ══════════════════════════════════════════════════
  private renderGalleryCard(
    parent: HTMLElement,
    item: HomeItem,
    mode: 'inbox' | 'workbench' | 'notes',
    compact = false,
  ): void {
    const origin = getOriginMeta(item.origin);
    const hasCover = Boolean(item.cover);
    const card = parent.createDiv({
      cls: `weave-note-card${compact ? ' is-compact' : ''}${hasCover ? ' has-cover' : ' is-text-only'}`,
    });
    card.addEventListener('click', (evt) => {
      void this.openNote(item.path, evt.ctrlKey || evt.metaKey);
    });

    const badge = this.getCardBadge(item, mode);

    if (hasCover) {
      const coverBox = card.createDiv({ cls: `weave-card-cover is-tone-${origin.tone}` });
      const img = coverBox.createEl('img', {
        cls: 'weave-card-cover-img',
        attr: { src: item.cover, alt: item.basename, loading: 'lazy' },
      });
      img.addEventListener('error', () => {
        coverBox.remove();
        card.removeClass('has-cover');
        card.addClass('is-text-only');
      });
      if (badge) {
        coverBox.createSpan({ text: badge.label, cls: `weave-cover-badge ${badge.cls}` });
      }
    }

    const body = card.createDiv({ cls: 'weave-note-card-body' });

    // 无图卡用极简顶部小标签行，绝不占大块灰面积
    if (!hasCover && badge) {
      const topTag = body.createDiv({ cls: 'weave-text-card-top' });
      topTag.createSpan({ text: badge.label, cls: `weave-tag-pill ${badge.cls}` });
    }

    body.createDiv({ text: item.basename, cls: 'weave-note-card-title' });

    const desc = mode === 'inbox' ? (item.aiReason || item.summary) : item.summary;
    if (desc) {
      body.createDiv({ text: desc, cls: 'weave-note-card-desc' });
    }

    if (item.tags.length > 0) {
      const tagRow = body.createDiv({ cls: 'weave-card-tags' });
      for (const tag of item.tags.slice(0, 2)) {
        tagRow.createSpan({ text: `#${formatTagShort(tag)}`, cls: 'weave-card-tag' });
      }
    }

    const footer = card.createDiv({ cls: 'weave-note-card-foot' });
    const meta = footer.createDiv({ cls: 'weave-card-foot-meta' });
    meta.createSpan({ text: formatRelativeDate(item) || origin.label });

    const ops = footer.createDiv({ cls: 'weave-card-foot-ops' });
    if (mode === 'inbox') {
      if (item.status === 'learning') {
        this.renderActionBtn(ops, item, 'move-to-workbench', '移入', 'folder-input', true);
      } else {
        this.renderActionBtn(ops, item, 'start-learning', '学习', 'book-open', item.aiRecommend !== 'skip');
        this.renderActionBtn(ops, item, 'mark-ready', '入库', 'archive', item.aiRecommend === 'skip');
      }
    } else if (mode === 'workbench') {
      this.renderActionBtn(ops, item, 'mark-ready', '待入库', 'check', true);
    }
  }

  private getCardBadge(
    item: HomeItem,
    mode: 'inbox' | 'workbench' | 'notes',
  ): { label: string; cls: string } | null {
    if (mode === 'inbox') {
      if (item.aiRecommend === 'learn') return { label: '推荐学', cls: 'is-learn' };
      if (item.aiRecommend === 'skip') return { label: '跳过', cls: 'is-muted' };
      if (item.needsTriage) return { label: '待摘要', cls: 'is-warn' };
      return null;
    }
    if (mode === 'workbench') {
      const isLearning = item.status === 'learning' || item.type === 'source';
      return { label: isLearning ? '学习中' : '草稿', cls: isLearning ? 'is-warn' : 'is-purple' };
    }
    if (item.category) return { label: item.category, cls: 'is-green' };
    return null;
  }

  private renderMediaRow(
    parent: HTMLElement,
    item: HomeItem,
    mode: 'inbox' | 'workbench' | 'ready' | 'notes',
  ): void {
    const origin = getOriginMeta(item.origin);
    const row = parent.createDiv({ cls: 'weave-media-row' });
    row.addEventListener('click', (evt) => {
      void this.openNote(item.path, evt.ctrlKey || evt.metaKey);
    });

    if (item.cover) {
      const thumb = row.createDiv({ cls: 'weave-row-thumb' });
      const img = thumb.createEl('img', {
        cls: 'weave-row-thumb-img',
        attr: { src: item.cover, alt: '', loading: 'lazy' },
      });
      img.addEventListener('error', () => {
        thumb.empty();
        thumb.className = `weave-row-ico is-tone-${origin.tone}`;
        setIcon(thumb, origin.icon);
      });
    } else {
      const ico = row.createDiv({ cls: `weave-row-ico is-tone-${origin.tone}` });
      setIcon(ico, origin.icon);
    }

    const main = row.createDiv({ cls: 'weave-row-main' });
    const titleLine = main.createDiv({ cls: 'weave-row-title-line' });
    titleLine.createSpan({ text: item.basename, cls: 'weave-row-title' });

    if (mode === 'inbox') {
      if (item.aiRecommend === 'learn') titleLine.createSpan({ text: '推荐', cls: 'weave-tag-pill is-learn' });
      else if (item.aiRecommend === 'skip') titleLine.createSpan({ text: '跳过', cls: 'weave-tag-pill is-muted' });
      else if (item.needsTriage) titleLine.createSpan({ text: '待摘要', cls: 'weave-tag-pill is-warn' });
    } else if (mode === 'workbench') {
      const isLearning = item.status === 'learning' || item.type === 'source';
      titleLine.createSpan({ text: isLearning ? '学习中' : '草稿', cls: `weave-tag-pill ${isLearning ? 'is-warn' : 'is-purple'}` });
    } else if (mode === 'ready') {
      titleLine.createSpan({ text: item.zone === 'inbox' ? '收集箱' : '工作台', cls: 'weave-tag-pill is-muted' });
    } else if (item.category) {
      titleLine.createSpan({ text: item.category, cls: 'weave-tag-pill is-green' });
    }

    const desc = mode === 'inbox' ? (item.aiReason || item.summary) : item.summary;
    if (desc) {
      main.createDiv({ text: desc, cls: 'weave-row-desc' });
    }

    const meta = main.createDiv({ cls: 'weave-row-meta' });
    meta.createSpan({ text: formatRelativeDate(item) || origin.label });
    for (const tag of item.tags.slice(0, 2)) {
      meta.createSpan({ text: `#${formatTagShort(tag)}`, cls: 'weave-row-tag' });
    }

    if (mode !== 'notes') {
      const ops = row.createDiv({ cls: 'weave-row-ops' });
      if (mode === 'inbox') {
        if (item.status === 'learning') {
          this.renderActionBtn(ops, item, 'move-to-workbench', '移入', 'folder-input', true);
          this.renderActionBtn(ops, item, 'mark-ready', '入库', 'archive', false);
        } else {
          this.renderActionBtn(ops, item, 'start-learning', '学习', 'book-open', item.aiRecommend !== 'skip');
          this.renderActionBtn(ops, item, 'mark-ready', '入库', 'archive', item.aiRecommend === 'skip');
        }
      } else if (mode === 'workbench') {
        this.renderActionBtn(ops, item, 'mark-ready', '待入库', 'check', true);
      } else if (mode === 'ready') {
        this.renderActionBtn(ops, item, 'revert', '撤回', 'rotate-ccw', false);
      }
    }
  }

  private renderActionBtn(
    parent: HTMLElement,
    item: HomeItem,
    action: WeaveAction,
    label: string,
    iconName: string,
    primary: boolean,
  ): void {
    const btn = parent.createEl('button', {
      type: 'button',
      cls: primary ? 'weave-act-btn is-primary' : 'weave-act-btn',
    });
    iconEl(btn, iconName, 'weave-act-ico');
    btn.createSpan({ text: label });
    btn.addEventListener('click', (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      const file = this.app.vault.getAbstractFileByPath(item.path);
      if (!(file instanceof TFile)) {
        new Notice(`找不到文件：${item.path}`);
        return;
      }
      btn.disabled = true;
      void this.plugin.performAction(file, action).finally(() => {
        btn.disabled = false;
      });
    });
  }

  private renderEmptyState(parent: HTMLElement, iconName: string, text: string): void {
    const box = parent.createDiv({ cls: 'weave-empty-state' });
    const ico = box.createDiv({ cls: 'weave-empty-ico' });
    setIcon(ico, iconName);
    box.createDiv({ text, cls: 'weave-empty-text' });
  }

  private async openNote(filePath: string, forceNewTab: boolean): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) {
      new Notice(`找不到笔记：${filePath}`);
      return;
    }
    if (!forceNewTab) {
      const existing = this.app.workspace.getLeavesOfType('markdown').find((l) => {
        const v = l.view as { file?: TFile };
        return v.file?.path === file.path;
      });
      if (existing) {
        this.app.workspace.setActiveLeaf(existing, { focus: true });
        return;
      }
    }
    const leaf = this.app.workspace.getLeaf('tab');
    await leaf.openFile(file);
  }

  private async copyCommand(cmd: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(cmd);
      new Notice(`已复制 ${cmd}`);
    } catch {
      new Notice(`请发送：${cmd}`);
    }
  }
}
