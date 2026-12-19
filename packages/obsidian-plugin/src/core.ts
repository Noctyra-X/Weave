export type WeaveZone = 'inbox' | 'workbench';
export type WeaveStatus = 'inbox' | 'learning' | 'draft' | 'ready' | 'filed' | '';
export type WeaveAction = 'start-learning' | 'move-to-workbench' | 'mark-ready' | 'revert';

export interface HomeWidgetsConfig {
  clockCalendar: boolean;
  heatmap: boolean;
  countdowns: boolean;
  tasks: boolean;
  plans: boolean;
  memo: boolean;
  bookmarks: boolean;
  workbench: boolean;
  inbox: boolean;
  commands: boolean;
  categories: boolean;
  recent: boolean;
}

export const DEFAULT_HOME_WIDGETS: HomeWidgetsConfig = {
  clockCalendar: true,
  heatmap: true,
  countdowns: true,
  tasks: true,
  plans: true,
  memo: true,
  bookmarks: true,
  workbench: true,
  inbox: true,
  commands: true,
  categories: true,
  recent: true,
};

export interface WeaveSettings {
  configNotePath: string;
  inboxFolder: string;
  workbenchFolder: string;
  notesFolder: string;
  plansFolder: string;
  tasksFile: string;
  memoFile: string;
  bookmarksFile: string;
  countdownsFile: string;
  homePath: string;
  noteTemplatePath: string;
  planTemplatePath: string;
  autoMoveToWorkbench: boolean;
  showBanner: boolean;
  showStatusBar: boolean;
  homeWidgets: HomeWidgetsConfig;
}

export const DEFAULT_SETTINGS: WeaveSettings = {
  configNotePath: 'Assets/System/Config.md',
  inboxFolder: 'Assets/Inbox',
  workbenchFolder: 'Workbench',
  notesFolder: 'Notes',
  plansFolder: 'Assets/Plans',
  tasksFile: 'Assets/Plans/Tasks.md',
  memoFile: 'Assets/Plans/Memo.md',
  bookmarksFile: 'Assets/Plans/Bookmarks.md',
  countdownsFile: 'Assets/Plans/Countdowns.md',
  homePath: 'Home/Home.md',
  noteTemplatePath: 'Assets/System/Templates/Note.md',
  planTemplatePath: 'Assets/System/Templates/Plan.md',
  autoMoveToWorkbench: true,
  showBanner: true,
  showStatusBar: false,
  homeWidgets: { ...DEFAULT_HOME_WIDGETS },
};

export interface FrontmatterLike {
  type?: unknown;
  origin?: unknown;
  status?: unknown;
  summary?: unknown;
  ai_recommend?: unknown;
  ai_reason?: unknown;
  [key: string]: unknown;
}

export interface NoteContext {
  path: string;
  zone: WeaveZone;
  status: WeaveStatus;
  type: string;
  origin: string;
  aiRecommend: 'learn' | 'skip' | '';
  aiReason: string;
  needsTriage: boolean;
  actions: WeaveAction[];
}

export interface TransitionPlan {
  nextStatus: 'inbox' | 'learning' | 'draft' | 'ready';
  updated: string;
  moveToFolder: string | null;
  jumpToHeading: string | null;
  noticeText: string;
}

export interface NoteMetaRecord {
  path: string;
  basename?: string;
  mtime?: number;
  ctime?: number;
  cover?: string;
  fm?: FrontmatterLike | null;
}

export interface HomeItem {
  path: string;
  basename: string;
  zone: 'inbox' | 'workbench' | 'notes';
  category: string;
  status: WeaveStatus;
  type: string;
  origin: string;
  summary: string;
  aiRecommend: 'learn' | 'skip' | '';
  aiReason: string;
  tags: string[];
  needsTriage: boolean;
  cover: string;
  created: string;
  updated: string;
  filed: string;
  mtime: number;
  ctime: number;
}

export interface HomeModel {
  inbox: HomeItem[];
  workbench: HomeItem[];
  ready: HomeItem[];
  filed: HomeItem[];
  triageCount: number;
}

export interface VaultCounts {
  inboxTotal: number;
  inboxTriage: number;
  inboxDecided: number;
  inboxLearningPendingMove: number;
  workbenchActive: number;
  readyTotal: number;
}

const ILLEGAL_FILENAME_CHARS = /[\\/:*?"<>|#^[\]\x00-\x1f]/g;

export function normalizeFolder(folder: string): string {
  return folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

export function isInFolder(filePath: string, folder: string): boolean {
  const normFile = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const normDir = normalizeFolder(folder);
  if (!normDir) return false;
  return normFile.startsWith(normDir + '/');
}

export function localDate(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function sanitizeTitle(raw: string, maxLen = 60): string {
  return raw
    .replace(ILLEGAL_FILENAME_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, maxLen)
    .trim();
}

function str(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function normalizeStatus(raw: unknown): WeaveStatus {
  const s = str(raw).toLowerCase();
  if (s === 'inbox' || s === 'learning' || s === 'draft' || s === 'ready' || s === 'filed') {
    return s;
  }
  return '';
}

/** 识别处于 Inbox 或 Workbench 的笔记上下文；Notes / Home / Assets 下返回 null（不打扰） */
export function classifyNote(
  filePath: string,
  fm: FrontmatterLike | null | undefined,
  settings: WeaveSettings = DEFAULT_SETTINGS,
): NoteContext | null {
  if (!filePath.endsWith('.md')) return null;

  let zone: WeaveZone | null = null;
  if (isInFolder(filePath, settings.inboxFolder)) zone = 'inbox';
  else if (isInFolder(filePath, settings.workbenchFolder)) zone = 'workbench';
  if (!zone) return null;

  const status = normalizeStatus(fm?.status);
  const type = str(fm?.type);
  const origin = str(fm?.origin);
  const summary = str(fm?.summary);
  const rawRec = str(fm?.ai_recommend).toLowerCase();
  const aiRecommend = rawRec === 'learn' || rawRec === 'skip' ? rawRec : '';
  const aiReason = str(fm?.ai_reason);
  const needsTriage = zone === 'inbox' && (!summary || !aiRecommend);

  let actions: WeaveAction[] = [];
  if (zone === 'inbox') {
    if (status === 'ready') {
      actions = ['revert'];
    } else if (status === 'learning') {
      actions = ['move-to-workbench', 'mark-ready', 'revert'];
    } else {
      actions = ['start-learning', 'mark-ready'];
    }
  } else {
    if (status === 'ready') {
      actions = ['revert'];
    } else {
      actions = ['mark-ready'];
    }
  }

  return {
    path: filePath,
    zone,
    status,
    type,
    origin,
    aiRecommend,
    aiReason,
    needsTriage,
    actions,
  };
}

/** 计算某个状态流转动作对应的变更计划 */
export function computeTransition(
  ctx: NoteContext,
  action: WeaveAction,
  settings: WeaveSettings = DEFAULT_SETTINGS,
  now: Date = new Date(),
): TransitionPlan | null {
  const updated = localDate(now);

  if (action === 'start-learning') {
    if (ctx.zone !== 'inbox') return null;
    const moveDir = settings.autoMoveToWorkbench ? normalizeFolder(settings.workbenchFolder) : null;
    return {
      nextStatus: 'learning',
      updated,
      moveToFolder: moveDir,
      jumpToHeading: '## 我的笔记',
      noticeText: moveDir ? '已设为 learning 并移入 Workbench' : '已设为 learning（待入库时自动移入 Workbench）',
    };
  }

  if (action === 'move-to-workbench') {
    if (ctx.zone !== 'inbox') return null;
    return {
      nextStatus: 'learning',
      updated,
      moveToFolder: normalizeFolder(settings.workbenchFolder),
      jumpToHeading: '## 我的笔记',
      noticeText: '已移入 Workbench',
    };
  }

  if (action === 'mark-ready') {
    if (ctx.status === 'ready') return null;
    return {
      nextStatus: 'ready',
      updated,
      moveToFolder: null,
      jumpToHeading: null,
      noticeText: '已标记为 ready，下次运行 /weave-file 将自动入库',
    };
  }

  if (action === 'revert') {
    if (ctx.zone === 'inbox') {
      return {
        nextStatus: 'inbox',
        updated,
        moveToFolder: null,
        jumpToHeading: null,
        noticeText: '已撤回为 inbox（待决定）',
      };
    }
    const backStatus = ctx.type === 'source' ? 'learning' : 'draft';
    return {
      nextStatus: backStatus,
      updated,
      moveToFolder: null,
      jumpToHeading: null,
      noticeText: `已撤回为 ${backStatus}，可继续编辑`,
    };
  }

  return null;
}

/** 防重名目标路径计算（例如 Workbench/标题.md → Workbench/标题 (2).md） */
export function resolveTargetPath(folder: string, fileName: string, exists: (candidate: string) => boolean): string {
  const dir = normalizeFolder(folder);
  const extIdx = fileName.lastIndexOf('.');
  const stem = extIdx > 0 ? fileName.slice(0, extIdx) : fileName;
  const ext = extIdx > 0 ? fileName.slice(extIdx) : '.md';

  for (let i = 1; i <= 50; i++) {
    const candidateName = i === 1 ? `${stem}${ext}` : `${stem} (${i})${ext}`;
    const candidatePath = dir ? `${dir}/${candidateName}` : candidateName;
    if (!exists(candidatePath)) return candidatePath;
  }
  throw new Error(`目标目录同名文件过多：${fileName}`);
}

/** 统计全库待处理计数（用于状态栏显示） */
export function countVaultStatus(records: NoteMetaRecord[], settings: WeaveSettings = DEFAULT_SETTINGS): VaultCounts {
  const counts: VaultCounts = {
    inboxTotal: 0,
    inboxTriage: 0,
    inboxDecided: 0,
    inboxLearningPendingMove: 0,
    workbenchActive: 0,
    readyTotal: 0,
  };

  for (const rec of records) {
    const ctx = classifyNote(rec.path, rec.fm, settings);
    if (!ctx) continue;

    if (ctx.status === 'ready') {
      counts.readyTotal++;
      continue;
    }

    if (ctx.zone === 'inbox') {
      if (ctx.status === 'learning') {
        counts.inboxLearningPendingMove++;
      } else if (ctx.status === 'inbox' || ctx.status === '') {
        counts.inboxTotal++;
        if (ctx.needsTriage) counts.inboxTriage++;
        else counts.inboxDecided++;
      }
    } else if (ctx.zone === 'workbench') {
      if (ctx.status === 'learning' || ctx.status === 'draft' || ctx.status === '') {
        counts.workbenchActive++;
      }
    }
  }

  return counts;
}

const FALLBACK_NOTE_TEMPLATE = `---
type: note
origin: human
status: draft
created: {{date:YYYY-MM-DD}}
updated: {{date:YYYY-MM-DD}}
tags: []
summary: ""
related: []
---

`;

/** 渲染关联原资料的新建学习笔记（无多余 H1、无擅自加粗、双向链接原笔记、继承合法标签） */
export function renderStudyNoteTemplate(
  sourceBasename: string,
  sourceTags: string[],
  date: string,
): string {
  const cleanTags = sourceTags.map((t) => String(t || '').trim().replace(/^#/, '')).filter(Boolean);
  const tagsYaml = cleanTags.length
    ? `\n${cleanTags.map((t) => `  - ${t}`).join('\n')}`
    : ' []';
  const safeSource = sourceBasename.replace(/"/g, '\\"');
  return [
    '---',
    'type: note',
    'origin: human',
    'status: draft',
    `created: ${date}`,
    `updated: ${date}`,
    `tags:${tagsYaml}`,
    'summary: ""',
    'related:',
    `  - "[[${safeSource}]]"`,
    '---',
    '',
    '> [!note] 来源资料',
    `> [[${sourceBasename}]]`,
    '',
    '## 核心理解',
    '',
    '',
  ].join('\n');
}

/** 向 frontmatter 的 related 数组追加一条 wikilink（自动去重） */
export function appendRelatedLink(existing: unknown, linkTitle: string): string[] {
  const clean = linkTitle.trim();
  const list = Array.isArray(existing)
    ? existing.map((x) => String(x || '').trim()).filter(Boolean)
    : typeof existing === 'string' && existing.trim()
      ? [existing.trim()]
      : [];
  if (!clean) return list;
  const target = `[[${clean}]]`;
  const hasSame = list.some((item) => item.replace(/^\[\[|\]\]$/g, '').split('|')[0].trim() === clean);
  return hasSame ? list : [...list, target];
}

export interface CategoryRule {
  category: string;
  guidance: string;
}

export type NoteStyleId = 'numbered' | 'editorial' | 'qa' | 'magazine';

export interface NoteStylePreset {
  id: NoteStyleId;
  label: string;
  desc: string;
}

export const NOTE_STYLE_PRESETS: NoteStylePreset[] = [
  {
    id: 'numbered',
    label: '编号章节体（中文教程风）',
    desc: '一、二、三章节 + 短自然段，步骤用 1. 2. 3.，口诀/避坑用 Callout，对比用表格',
  },
  {
    id: 'editorial',
    label: '专栏文章体（少数派 / 阮一峰风）',
    desc: '观点型小标题 + 流畅短自然段，零无序圆点正文，时间戳轻放段末',
  },
  {
    id: 'qa',
    label: '问答精读体（费曼 / 卡片风）',
    desc: '核心问题作小标题，首句直给结论，再展开原理解释，适合快速复习',
  },
  {
    id: 'magazine',
    label: 'Minimal 杂志体（信息表 + 避坑块）',
    desc: '顶部精简信息表 + 极简短段 + Callout 避坑块与参数表，全程零圆点',
  },
];

export interface SharedConfig {
  home_path: string;
  inbox_folder: string;
  workbench_folder: string;
  notes_folder: string;
  plans_folder: string;
  tasks_file: string;
  memo_file: string;
  bookmarks_file: string;
  countdowns_file: string;
  attachments_folder: string;
  clips_folder: string;
  pdf_folder: string;
  daily_folder: string;
  templates_folder: string;
  logs_folder: string;
  merged_folder: string;
  notes_categories: string[];
  category_rules: CategoryRule[];
  auto_move_to_workbench: boolean;
  attachment_bucket: 'month' | 'flat';
  daily_ai_log: boolean;
  summary_max_chars: number;
  related_max: number;
  rss_days: number;
  rss_max_select: number;
  video_auto_screenshots: boolean;
  video_max_screenshots: number;
  note_style: NoteStyleId;
}

export const DEFAULT_CATEGORY_RULES: CategoryRule[] = [
  { category: 'Projects', guidance: '`type: experience` 或具体项目的复盘、踩坑与架构记录（即使和 AI/编程相关，只要是个人项目复盘优先进这里）' },
  { category: 'Photography', guidance: '摄影用光、构图、后期调色、器材评测、题材赏析（`topic/photography/*`；AI 辅助修图若核心讲后期流程也放这里）' },
  { category: 'AI', guidance: '大模型原理、Agent/Skill 架构、生图/视频生成、AI 行业动态（`topic/ai/*`；偏个人知识管理工作流的优先看 `Tools`）' },
  { category: 'Dev', guidance: '编程、图形渲染、软件工程、系统架构与开发转行经验（`topic/programming`；AI 编程偏软件工程能力放这里，偏 Agent 框架放 `AI`）' },
  { category: 'Tools', guidance: 'PKM 知识管理、效率方法、软件/Obsidian 插件配置与个人工作流（`topic/productivity`，强调工具与方法论本身）' },
  { category: 'Life', guidance: '生活、阅读感悟、思维方式、游戏/影音等泛兴趣（`topic/life` 及其他，兜底分类）' },
];

export const DEFAULT_SHARED_CONFIG: SharedConfig = {
  home_path: 'Home/Home.md',
  inbox_folder: 'Assets/Inbox',
  workbench_folder: 'Workbench',
  notes_folder: 'Notes',
  plans_folder: 'Assets/Plans',
  tasks_file: 'Assets/Plans/Tasks.md',
  memo_file: 'Assets/Plans/Memo.md',
  bookmarks_file: 'Assets/Plans/Bookmarks.md',
  countdowns_file: 'Assets/Plans/Countdowns.md',
  attachments_folder: 'Assets/Attachments',
  clips_folder: 'Assets/Clips',
  pdf_folder: 'Assets/Attachments/PDF',
  daily_folder: 'Assets/Daily',
  templates_folder: 'Assets/System/Templates',
  logs_folder: 'Assets/System/Logs',
  merged_folder: 'Assets/System/Merged',
  notes_categories: DEFAULT_CATEGORY_RULES.map((r) => r.category),
  category_rules: DEFAULT_CATEGORY_RULES.map((r) => ({ ...r })),
  auto_move_to_workbench: true,
  attachment_bucket: 'month',
  daily_ai_log: false,
  summary_max_chars: 80,
  related_max: 5,
  rss_days: 7,
  rss_max_select: 5,
  video_auto_screenshots: true,
  video_max_screenshots: 5,
  note_style: 'numbered',
};

function toBool(v: unknown, fallback: boolean): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const low = v.trim().toLowerCase();
    if (low === 'true' || low === 'yes' || low === '1') return true;
    if (low === 'false' || low === 'no' || low === '0') return false;
  }
  return fallback;
}

function toInt(v: unknown, fallback: number, min = 1): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
}

/** 从 Config.md 正文解析「分类归档指导」Markdown 表格 */
export function parseCategoryRulesFromMarkdown(md: string): CategoryRule[] {
  const rules: CategoryRule[] = [];
  let inSection = false;
  for (const rawLine of String(md || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^#{2,3}\s+.*分类/.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && /^#{2,3}\s+/.test(line)) break;
    if (!inSection || !line.startsWith('|')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 2) continue;
    if (cells[0] === '分类' || /^:?-{2,}:?$/.test(cells[0])) continue;
    const category = cells[0].replace(/^`|`$/g, '').trim();
    if (!category) continue;
    rules.push({
      category,
      guidance: [cells[1], cells[2]].filter(Boolean).join('；'),
    });
  }
  return rules;
}

function escapeTableCell(s: string): string {
  return String(s || '').replace(/\r?\n+/g, ' ').replace(/\|/g, '｜').trim();
}

export function formatCategoryRulesTable(rules: CategoryRule[]): string {
  const lines = ['| 分类 | 归档指导 |', '| :-- | :-- |'];
  for (const r of rules) {
    const cat = escapeTableCell(r.category).replace(/`/g, '');
    if (!cat) continue;
    lines.push(`| \`${cat}\` | ${escapeTableCell(r.guidance)} |`);
  }
  return lines.join('\n');
}

/** 仅替换 Config.md 正文里「分类归档指导」表格，保留其它内容不变 */
export function replaceCategoryRulesInMarkdown(md: string, rules: CategoryRule[]): string {
  const tableText = formatCategoryRulesTable(rules);
  const lines = md.split(/\r?\n/);
  let inSection = false;
  let tableStart = -1;
  let tableEnd = -1;
  let sectionEnd = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^#{2,3}\s+.*分类/.test(trimmed)) {
      inSection = true;
      continue;
    }
    if (inSection && /^#{2,3}\s+/.test(trimmed)) {
      sectionEnd = i;
      break;
    }
    if (inSection && trimmed.startsWith('|')) {
      if (tableStart === -1) tableStart = i;
      tableEnd = i + 1;
    } else if (inSection && tableStart !== -1) {
      break;
    }
  }

  if (tableStart !== -1) {
    const next = [...lines.slice(0, tableStart), tableText, ...lines.slice(tableEnd)];
    return next.join('\n');
  }
  if (inSection) {
    const next = [...lines.slice(0, sectionEnd), '', tableText, '', ...lines.slice(sectionEnd)];
    return next.join('\n');
  }
  return `${md.trimEnd()}\n\n### 知识分类与归档指导\n\n${tableText}\n`;
}

/** 合并 Config.md 的 frontmatter 与正文表格为完整 SharedConfig */
export function parseSharedConfig(fm: FrontmatterLike | null | undefined, mdBody = ''): SharedConfig {
  const cfg: SharedConfig = {
    ...DEFAULT_SHARED_CONFIG,
    notes_categories: [...DEFAULT_SHARED_CONFIG.notes_categories],
    category_rules: DEFAULT_CATEGORY_RULES.map((r) => ({ ...r })),
  };
  if (fm && typeof fm === 'object') {
    const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const dir = (v: unknown, fb: string) => normalizeFolder(s(v)) || fb;
    cfg.home_path = s(fm.home_path) || cfg.home_path;
    cfg.inbox_folder = dir(fm.inbox_folder, cfg.inbox_folder);
    cfg.workbench_folder = dir(fm.workbench_folder, cfg.workbench_folder);
    cfg.notes_folder = dir(fm.notes_folder, cfg.notes_folder);
    cfg.plans_folder = dir(fm.plans_folder, cfg.plans_folder);
    cfg.tasks_file = s(fm.tasks_file) || cfg.tasks_file;
    cfg.memo_file = s(fm.memo_file) || cfg.memo_file;
    cfg.bookmarks_file = s(fm.bookmarks_file) || cfg.bookmarks_file;
    cfg.countdowns_file = s(fm.countdowns_file) || cfg.countdowns_file;
    cfg.attachments_folder = dir(fm.attachments_folder, cfg.attachments_folder);
    cfg.clips_folder = dir(fm.clips_folder, cfg.clips_folder);
    cfg.pdf_folder = dir(fm.pdf_folder, cfg.pdf_folder);
    cfg.daily_folder = dir(fm.daily_folder, cfg.daily_folder);
    cfg.templates_folder = dir(fm.templates_folder, cfg.templates_folder);
    cfg.logs_folder = dir(fm.logs_folder, cfg.logs_folder);
    cfg.merged_folder = dir(fm.merged_folder, cfg.merged_folder);

    if (Array.isArray(fm.notes_categories)) {
      const cats = fm.notes_categories.map((x) => String(x).trim()).filter(Boolean);
      if (cats.length) cfg.notes_categories = cats;
    }

    cfg.auto_move_to_workbench = toBool(fm.auto_move_to_workbench, cfg.auto_move_to_workbench);
    const bucket = s(fm.attachment_bucket).toLowerCase();
    if (bucket === 'month' || bucket === 'flat') cfg.attachment_bucket = bucket;
    cfg.daily_ai_log = toBool(fm.daily_ai_log, cfg.daily_ai_log);
    cfg.summary_max_chars = toInt(fm.summary_max_chars, cfg.summary_max_chars, 20);
    cfg.related_max = toInt(fm.related_max, cfg.related_max, 1);
    cfg.rss_days = toInt(fm.rss_days, cfg.rss_days, 1);
    cfg.rss_max_select = toInt(fm.rss_max_select, cfg.rss_max_select, 1);
    cfg.video_auto_screenshots = toBool(fm.video_auto_screenshots, cfg.video_auto_screenshots);
    cfg.video_max_screenshots = toInt(fm.video_max_screenshots, cfg.video_max_screenshots, 1);
    const style = s(fm.note_style).toLowerCase();
    if (style === 'numbered' || style === 'editorial' || style === 'qa' || style === 'magazine') {
      cfg.note_style = style;
    }
  }

  const parsedRules = parseCategoryRulesFromMarkdown(mdBody);
  if (parsedRules.length) {
    // 补全 notes_categories 里有但表格里还没写的分类
    const existing = new Set(parsedRules.map((r) => r.category));
    for (const c of cfg.notes_categories) {
      if (!existing.has(c)) parsedRules.push({ category: c, guidance: '' });
    }
    cfg.category_rules = parsedRules;
  }
  return cfg;
}

/** 从 Assets/System/Config.md 的 frontmatter 合并共享配置（缺失或非法字段回退到 base） */
export function mergeConfigFromFrontmatter(
  base: WeaveSettings,
  fm: FrontmatterLike | null | undefined,
): WeaveSettings {
  if (!fm || typeof fm !== 'object') return { ...base };
  const next: WeaveSettings = { ...base };

  const strField = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const inbox = normalizeFolder(strField(fm.inbox_folder));
  if (inbox) next.inboxFolder = inbox;
  const wb = normalizeFolder(strField(fm.workbench_folder));
  if (wb) next.workbenchFolder = wb;
  const notes = normalizeFolder(strField(fm.notes_folder));
  if (notes) next.notesFolder = notes;
  const plans = normalizeFolder(strField(fm.plans_folder));
  if (plans) next.plansFolder = plans;
  const tasks = strField(fm.tasks_file);
  if (tasks) next.tasksFile = tasks;
  const memo = strField(fm.memo_file);
  if (memo) next.memoFile = memo;
  const bookmarks = strField(fm.bookmarks_file);
  if (bookmarks) next.bookmarksFile = bookmarks;
  const countdowns = strField(fm.countdowns_file);
  if (countdowns) next.countdownsFile = countdowns;
  const home = strField(fm.home_path);
  if (home) next.homePath = home;

  const tplDir = normalizeFolder(strField(fm.templates_folder));
  if (tplDir) {
    next.noteTemplatePath = `${tplDir}/Note.md`;
    next.planTemplatePath = `${tplDir}/Plan.md`;
  }

  const autoMove = fm.auto_move_to_workbench;
  if (typeof autoMove === 'boolean') {
    next.autoMoveToWorkbench = autoMove;
  } else if (typeof autoMove === 'string') {
    const low = autoMove.trim().toLowerCase();
    if (low === 'true') next.autoMoveToWorkbench = true;
    else if (low === 'false') next.autoMoveToWorkbench = false;
  }

  return next;
}

/** 渲染新建手写笔记模板 */
export function renderNoteTemplate(template: string | null | undefined, title: string, date: string): string {
  const tpl = template && template.trim() ? template : FALLBACK_NOTE_TEMPLATE;
  return tpl
    .replace(/\{\{title\}\}/g, title)
    .replace(/\{\{date(?::[^}]*)?\}\}/g, date);
}

function normalizeTags(raw: unknown): string[] {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr
    .map((x) => String(x || '').trim().replace(/^#/, ''))
    .filter(Boolean);
}

function basenameOf(filePath: string): string {
  const slash = filePath.lastIndexOf('/');
  const name = slash >= 0 ? filePath.slice(slash + 1) : filePath;
  return name.endsWith('.md') ? name.slice(0, -3) : name;
}

/** 从 Notes/<Category>/... 提取一级分类目录名 */
export function extractNotesCategory(filePath: string, notesFolder: string): string {
  const dir = normalizeFolder(notesFolder);
  const norm = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!dir || !norm.startsWith(dir + '/')) return '';
  const rest = norm.slice(dir.length + 1);
  const slash = rest.indexOf('/');
  return slash > 0 ? rest.slice(0, slash) : '';
}

/** 构造 Weave 工作台主页数据模型（纯函数，便于单测） */
export function buildHomeModel(records: NoteMetaRecord[], settings: WeaveSettings = DEFAULT_SETTINGS): HomeModel {
  const inbox: HomeItem[] = [];
  const workbench: HomeItem[] = [];
  const ready: HomeItem[] = [];
  const filed: HomeItem[] = [];
  let triageCount = 0;

  for (const rec of records) {
    if (!rec.path.endsWith('.md')) continue;
    const fm = rec.fm || {};
    const status = normalizeStatus(fm.status);
    const type = str(fm.type);
    const origin = str(fm.origin);
    const summary = str(fm.summary);
    const rawRec = str(fm.ai_recommend).toLowerCase();
    const aiRecommend = rawRec === 'learn' || rawRec === 'skip' ? rawRec : '';
    const aiReason = str(fm.ai_reason);
    const tags = normalizeTags(fm.tags);
    const created = str(fm.created);
    const updated = str(fm.updated);
    const filedDate = str(fm.filed);
    const basename = rec.basename || basenameOf(rec.path);
    const mtime = rec.mtime ?? 0;
    const ctime = rec.ctime ?? 0;
    const cover = str(rec.cover);

    if (isInFolder(rec.path, settings.inboxFolder)) {
      const needsTriage = !summary || !aiRecommend;
      const item: HomeItem = {
        path: rec.path,
        basename,
        zone: 'inbox',
        category: '',
        status,
        type,
        origin,
        summary,
        aiRecommend,
        aiReason,
        tags,
        needsTriage,
        cover,
        created,
        updated,
        filed: filedDate,
        mtime,
        ctime,
      };
      if (status === 'ready') {
        ready.push(item);
      } else {
        inbox.push(item);
        if ((status === 'inbox' || status === '') && needsTriage) triageCount++;
      }
    } else if (isInFolder(rec.path, settings.workbenchFolder)) {
      const item: HomeItem = {
        path: rec.path,
        basename,
        zone: 'workbench',
        category: '',
        status,
        type,
        origin,
        summary,
        aiRecommend,
        aiReason,
        tags,
        needsTriage: false,
        cover,
        created,
        updated,
        filed: filedDate,
        mtime,
        ctime,
      };
      if (status === 'ready') ready.push(item);
      else workbench.push(item);
    } else if (isInFolder(rec.path, settings.notesFolder)) {
      filed.push({
        path: rec.path,
        basename,
        zone: 'notes',
        category: extractNotesCategory(rec.path, settings.notesFolder),
        status: status || 'filed',
        type,
        origin,
        summary,
        aiRecommend,
        aiReason,
        tags,
        needsTriage: false,
        cover,
        created,
        updated,
        filed: filedDate,
        mtime,
        ctime,
      });
    }
  }

  // 排序：Inbox 按创建时间倒序，Workbench 按修改时间倒序，Ready 按更新时间/修改时间倒序，Notes 按入库日期倒序
  inbox.sort((a, b) => (b.created.localeCompare(a.created)) || (b.ctime - a.ctime) || (b.mtime - a.mtime));
  workbench.sort((a, b) => (b.mtime - a.mtime) || b.updated.localeCompare(a.updated));
  ready.sort((a, b) => (b.mtime - a.mtime) || b.updated.localeCompare(a.updated));
  filed.sort((a, b) => b.filed.localeCompare(a.filed) || (b.mtime - a.mtime));

  return { inbox, workbench, ready, filed, triageCount };
}

/** 知识库列表筛选（支持分类芯片、我写的、以及关键词搜索） */
export function filterFiledItems(items: HomeItem[], filter: string, query: string): HomeItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter === 'HUMAN') {
      if (item.origin !== 'human') return false;
    } else if (filter && filter !== 'ALL') {
      if (item.category !== filter) return false;
    }
    if (!q) return true;
    const hay = `${item.basename} ${item.summary} ${item.category} ${item.tags.join(' ')}`.toLowerCase();
    return hay.includes(q);
  });
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i;

/** 从 Obsidian metadataCache.embeds 中挑出第一张嵌入式图片路径 */
export function pickFirstImageEmbed(embeds: Array<{ link?: string }> | null | undefined): string {
  if (!Array.isArray(embeds)) return '';
  for (const emb of embeds) {
    const raw = typeof emb?.link === 'string' ? emb.link.trim() : '';
    if (!raw) continue;
    const clean = raw.split('#')[0].split('|')[0].trim();
    if (IMAGE_EXT_RE.test(clean)) return clean;
  }
  return '';
}

const WEEKDAYS_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

/** 顶部问候语与日期标签 */
export function getTimeGreeting(now: Date = new Date()): { greeting: string; dateLabel: string } {
  const h = now.getHours();
  let greeting = '你好';
  if (h >= 5 && h < 12) greeting = '早上好';
  else if (h >= 12 && h < 14) greeting = '中午好';
  else if (h >= 14 && h < 18) greeting = '下午好';
  else if (h >= 18 && h < 23) greeting = '晚上好';
  else greeting = '夜深了';

  const dateLabel = `${now.getMonth() + 1}月${now.getDate()}日 · ${WEEKDAYS_ZH[now.getDay()]}`;
  return { greeting, dateLabel };
}

/** 跨全库（工作台、收件箱、待入库、知识库）实时搜索 */
export function searchHomeItems(model: HomeModel, query: string): HomeItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const all = [...model.workbench, ...model.inbox, ...model.ready, ...model.filed];
  const seen = new Set<string>();
  const matched: HomeItem[] = [];
  for (const item of all) {
    if (seen.has(item.path)) continue;
    seen.add(item.path);
    const hay = `${item.basename} ${item.summary} ${item.aiReason} ${item.category} ${item.tags.join(' ')}`.toLowerCase();
    if (hay.includes(q)) matched.push(item);
  }
  matched.sort((a, b) => {
    const aTitle = a.basename.toLowerCase().includes(q) ? 1 : 0;
    const bTitle = b.basename.toLowerCase().includes(q) ? 1 : 0;
    return bTitle - aTitle || b.mtime - a.mtime;
  });
  return matched;
}

/** 获取最近更新的若干篇笔记 */
export function getRecentItems(model: HomeModel, limit = 5): HomeItem[] {
  const all = [...model.workbench, ...model.inbox, ...model.ready, ...model.filed];
  const seen = new Set<string>();
  const unique: HomeItem[] = [];
  for (const item of all) {
    if (seen.has(item.path)) continue;
    seen.add(item.path);
    unique.push(item);
  }
  unique.sort((a, b) => b.mtime - a.mtime || (b.updated || b.created).localeCompare(a.updated || a.created));
  return unique.slice(0, limit);
}

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 统计每日笔记活跃次数（排除系统文件与 Home.md） */
export function buildActivityCounts(
  records: NoteMetaRecord[],
  settings: WeaveSettings = DEFAULT_SETTINGS,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const rec of records) {
    if (!rec.path.endsWith('.md')) continue;
    const inContentZone =
      isInFolder(rec.path, settings.inboxFolder) ||
      isInFolder(rec.path, settings.workbenchFolder) ||
      isInFolder(rec.path, settings.notesFolder);
    if (!inContentZone) continue;

    const fm = rec.fm || {};
    const days = new Set<string>();
    for (const k of ['created', 'updated', 'filed'] as const) {
      const val = str(fm[k]).slice(0, 10);
      if (ISO_DAY_RE.test(val)) days.add(val);
    }
    if (!days.size && rec.mtime && rec.mtime > 0) {
      days.add(localDate(new Date(rec.mtime)));
    }
    for (const d of days) {
      counts[d] = (counts[d] || 0) + 1;
    }
  }
  return counts;
}

export interface HeatmapCell {
  date: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
  isToday: boolean;
  isFuture: boolean;
}

export interface HeatmapModel {
  weeks: HeatmapCell[][];
  monthLabels: Array<{ col: number; label: string }>;
  totalCount: number;
  activeDays: number;
}

/** 构造近 N 周（默认 16 周，周一为每列起始）的笔记活跃热力图网格 */
export function buildHeatmapWeeks(
  counts: Record<string, number>,
  weeksCount = 16,
  today: Date = new Date(),
): HeatmapModel {
  const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const todayStr = localDate(todayMidnight);
  // 周一=0 .. 周日=6
  const dow = (todayMidnight.getDay() + 6) % 7;
  const endOfThisWeek = new Date(todayMidnight);
  endOfThisWeek.setDate(todayMidnight.getDate() + (6 - dow));

  const startDay = new Date(endOfThisWeek);
  startDay.setDate(endOfThisWeek.getDate() - weeksCount * 7 + 1);

  const weeks: HeatmapCell[][] = [];
  const monthLabels: Array<{ col: number; label: string }> = [];
  let lastMonth = -1;
  let totalCount = 0;
  let activeDays = 0;

  for (let w = 0; w < weeksCount; w++) {
    const col: HeatmapCell[] = [];
    for (let d = 0; d < 7; d++) {
      const cur = new Date(startDay);
      cur.setDate(startDay.getDate() + w * 7 + d);
      const dateStr = localDate(cur);
      const isFuture = cur.getTime() > todayMidnight.getTime();
      const count = isFuture ? 0 : (counts[dateStr] || 0);
      if (!isFuture && count > 0) {
        totalCount += count;
        activeDays++;
      }
      const level: 0 | 1 | 2 | 3 | 4 =
        count <= 0 ? 0 : count === 1 ? 1 : count === 2 ? 2 : count <= 4 ? 3 : 4;
      col.push({
        date: dateStr,
        count,
        level,
        isToday: dateStr === todayStr,
        isFuture,
      });
    }
    const colMonth = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + w * 7).getMonth();
    if (colMonth !== lastMonth) {
      monthLabels.push({ col: w, label: `${colMonth + 1}月` });
      lastMonth = colMonth;
    }
    weeks.push(col);
  }

  return { weeks, monthLabels, totalCount, activeDays };
}

export interface CalendarDayCell {
  date: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  count: number;
}

/** 构造周一为起始的紧凑月历网格（35 或 42 格） */
export function buildCalendarMonth(
  year: number,
  monthIndex: number,
  counts: Record<string, number>,
  today: Date = new Date(),
): CalendarDayCell[] {
  const todayStr = localDate(today);
  const first = new Date(year, monthIndex, 1);
  const startOffset = (first.getDay() + 6) % 7; // 周一=0
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const totalCells = startOffset + daysInMonth > 35 ? 42 : 35;

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < totalCells; i++) {
    const cur = new Date(year, monthIndex, 1 - startOffset + i);
    const dateStr = localDate(cur);
    cells.push({
      date: dateStr,
      day: cur.getDate(),
      inMonth: cur.getMonth() === monthIndex,
      isToday: dateStr === todayStr,
      count: counts[dateStr] || 0,
    });
  }
  return cells;
}

// ══════════════════════════════════════════════════
// 任务待办（Plans/Tasks.md）与长期规划（Plans/*.md）纯逻辑
// ══════════════════════════════════════════════════

export type TaskSection = 'today' | 'next' | 'done';

export interface TaskItem {
  lineIndex: number;
  section: TaskSection;
  done: boolean;
  text: string;
  dueDate: string;
  completedDate: string;
  rawLine: string;
}

export interface TasksModel {
  today: TaskItem[];
  next: TaskItem[];
  done: TaskItem[];
}

export type PlanStatus = 'active' | 'paused' | 'done';
export type PlanHorizon = 'quarter' | 'year' | 'long';

export interface PlanMilestone {
  lineIndex: number;
  done: boolean;
  focused: boolean;
  text: string;
  indent: number;
  depth: number;
  parentLineIndex: number | null;
  hasChildren: boolean;
  childDoneCount: number;
  childTotalCount: number;
}

export interface PlanItem {
  path: string;
  basename: string;
  status: PlanStatus;
  horizon: PlanHorizon;
  targetDate: string;
  order: number | null;
  goal: string;
  doneCount: number;
  totalCount: number;
  percent: number;
  milestones: PlanMilestone[];
  mtime: number;
  ctime: number;
}

const DEFAULT_TASKS_SKELETON = `---
type: tasks
updated: {{date}}
---

## 今日聚焦

## 近期清单

## 已完成
`;

const FALLBACK_PLAN_TEMPLATE = `---
type: plan
status: active
horizon: {{horizon}}
target_date: "{{target_date}}"
created: {{date:YYYY-MM-DD}}
updated: {{date:YYYY-MM-DD}}
tags: []
---

## 目标

## 里程碑

- [ ] 

## 关联笔记
`;

const TASK_LINE_RE = /^(\s*[-*]\s+)\[([ xX])\]\s+(.*)$/;
const DUE_DATE_RE = /(?:📅|@due:|@)\s*(\d{4}-\d{2}-\d{2})/;
const DONE_DATE_RE = /✅\s*(\d{4}-\d{2}-\d{2})/;
const FOCUS_MARK_RE = /(?:^|\s)(?:⭐|#today(?=\s|$))/u;
const FOCUS_MARK_STRIP_RE = /\s*(?:⭐|#today(?=\s|$))/gu;

function detectTaskSection(headingLine: string): TaskSection | null {
  const h = headingLine.trim();
  if (!/^#{2,3}\s+/.test(h)) return null;
  if (/今日|今天|聚焦|today/i.test(h)) return 'today';
  if (/已完成|完成|归档|done|completed/i.test(h)) return 'done';
  if (/近期|下一步|清单|待办|next|inbox|todo/i.test(h)) return 'next';
  return null;
}

/** 解析 Plans/Tasks.md 中的标准 Markdown 复选框任务 */
export function parseTasksMarkdown(md: string): TasksModel {
  const today: TaskItem[] = [];
  const next: TaskItem[] = [];
  const done: TaskItem[] = [];
  const lines = String(md || '').split(/\r?\n/);

  let currentSection: TaskSection = 'next';
  let inFrontmatter = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === '---') inFrontmatter = false;
      continue;
    }

    const sec = detectTaskSection(line);
    if (sec) {
      currentSection = sec;
      continue;
    }

    const m = line.match(TASK_LINE_RE);
    if (!m) continue;

    const isDone = m[2].toLowerCase() === 'x';
    const rawBody = m[3].trim();
    const dueMatch = rawBody.match(DUE_DATE_RE);
    const doneMatch = rawBody.match(DONE_DATE_RE);
    const cleanText = rawBody
      .replace(/\s*(?:📅|@due:|@)\s*\d{4}-\d{2}-\d{2}/g, '')
      .replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/g, '')
      .trim();

    const item: TaskItem = {
      lineIndex: i,
      section: isDone ? 'done' : currentSection,
      done: isDone,
      text: cleanText || rawBody,
      dueDate: dueMatch ? dueMatch[1] : '',
      completedDate: doneMatch ? doneMatch[1] : '',
      rawLine: line,
    };

    if (isDone) done.push(item);
    else if (currentSection === 'today') today.push(item);
    else next.push(item);
  }

  return { today, next, done };
}

export function buildEmptyTasksMarkdown(todayStr: string): string {
  return DEFAULT_TASKS_SKELETON.replace('{{date}}', todayStr);
}

function findSectionInsertIndex(lines: string[], target: TaskSection): number {
  let headingIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (detectTaskSection(lines[i]) === target) {
      headingIdx = i;
      break;
    }
  }
  if (headingIdx === -1) return -1;
  // 插到标题后第一行非空内容前，或空行之后紧跟列表顶部
  let idx = headingIdx + 1;
  while (idx < lines.length && lines[idx].trim() === '') idx++;
  return idx;
}

function ensureSection(lines: string[], target: TaskSection): number {
  const idx = findSectionInsertIndex(lines, target);
  if (idx !== -1) return idx;
  const title = target === 'today' ? '## 今日聚焦' : target === 'done' ? '## 已完成' : '## 近期清单';
  if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
  lines.push(title, '');
  return lines.length;
}

function updateTasksFrontmatterDate(lines: string[], todayStr: string): void {
  if (lines[0]?.trim() !== '---') return;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') break;
    if (/^updated:\s*/.test(lines[i])) {
      lines[i] = `updated: ${todayStr}`;
      return;
    }
  }
}

function insertTaskLine(lines: string[], target: TaskSection, newLine: string): void {
  const insertAt = ensureSection(lines, target);
  const nextIsHeading = insertAt < lines.length && /^#{2,3}\s+/.test(lines[insertAt].trim());
  if (nextIsHeading) {
    lines.splice(insertAt, 0, newLine, '');
  } else {
    lines.splice(insertAt, 0, newLine);
  }
}

/** 向 Plans/Tasks.md 的指定分区新增一条任务（默认放入「近期清单」） */
export function addTaskToMarkdown(
  md: string,
  rawText: string,
  section: 'today' | 'next' = 'next',
  dueDate = '',
  todayStr: string = localDate(),
): string {
  const clean = rawText.replace(/\r?\n/g, ' ').trim();
  if (!clean) return md;
  const base = md && md.trim() ? md : buildEmptyTasksMarkdown(todayStr);
  const lines = base.split(/\r?\n/);
  const suffix = ISO_DAY_RE.test(dueDate.trim()) ? ` 📅 ${dueDate.trim()}` : '';
  const newLine = `- [ ] ${clean}${suffix}`;

  insertTaskLine(lines, section, newLine);
  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** 勾选或取消勾选 Tasks.md 中的某行任务，并自动归入「已完成」或回到「近期清单」 */
export function toggleTaskInMarkdown(
  md: string,
  lineIndex: number,
  todayStr: string = localDate(),
): string {
  const lines = String(md || '').split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return md;
  const m = lines[lineIndex].match(TASK_LINE_RE);
  if (!m) return md;

  const wasDone = m[2].toLowerCase() === 'x';
  const bodyNoDone = m[3].replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/g, '').trim();
  const nextLine = wasDone ? `- [ ] ${bodyNoDone}` : `- [x] ${bodyNoDone} ✅ ${todayStr}`;

  lines.splice(lineIndex, 1);
  const targetSec: TaskSection = wasDone ? 'next' : 'done';
  insertTaskLine(lines, targetSec, nextLine);
  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** 在「今日聚焦」与「近期清单」之间切换置顶状态 */
export function moveTaskSectionInMarkdown(
  md: string,
  lineIndex: number,
  targetSection: 'today' | 'next',
  todayStr: string = localDate(),
): string {
  const lines = String(md || '').split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return md;
  const m = lines[lineIndex].match(TASK_LINE_RE);
  if (!m) return md;
  const rawLine = lines[lineIndex];
  lines.splice(lineIndex, 1);
  insertTaskLine(lines, targetSection, rawLine);
  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function measureIndent(line: string): number {
  const m = line.match(/^([ \t]*)/);
  return m ? m[1].replace(/\t/g, '  ').length : 0;
}

function getIndentPrefix(line: string): string {
  const m = line.match(/^([ \t]*)/);
  return m ? m[1] : '';
}

function setTaskLineChecked(line: string, checked: boolean): string {
  const m = line.match(TASK_LINE_RE);
  if (!m) return line;
  const body = checked ? m[3].replace(FOCUS_MARK_STRIP_RE, '').trim() : m[3].trim();
  return `${m[1]}[${checked ? 'x' : ' '}] ${body}`;
}

function findParentTaskLine(lines: string[], lineIndex: number): number {
  const myIndent = measureIndent(lines[lineIndex]);
  if (myIndent === 0) return -1;
  for (let i = lineIndex - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s+/.test(trimmed) || trimmed === '---') return -1;
    if (!TASK_LINE_RE.test(lines[i])) continue;
    if (measureIndent(lines[i]) < myIndent) return i;
  }
  return -1;
}

function syncAncestorsChecked(lines: string[], childIndex: number): void {
  let parentIdx = findParentTaskLine(lines, childIndex);
  while (parentIdx !== -1) {
    const parentIndent = measureIndent(lines[parentIdx]);
    let childCount = 0;
    let doneCount = 0;
    let firstChildIndent = -1;

    for (let i = parentIdx + 1; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      if (/^#{1,6}\s+/.test(trimmed)) break;
      const ind = measureIndent(lines[i]);
      if (ind <= parentIndent) break;
      const m = lines[i].match(TASK_LINE_RE);
      if (!m) continue;
      if (firstChildIndent === -1) firstChildIndent = ind;
      if (ind === firstChildIndent) {
        childCount++;
        if (m[2].toLowerCase() === 'x') doneCount++;
      }
    }

    if (childCount > 0) {
      lines[parentIdx] = setTaskLineChecked(lines[parentIdx], doneCount === childCount);
    }
    parentIdx = findParentTaskLine(lines, parentIdx);
  }
}

/** 原地勾选/取消勾选长期规划笔记中的某一条里程碑或子任务（父子状态自动联动，完成后自动移出今日聚焦） */
export function toggleMilestoneInMarkdown(
  md: string,
  lineIndex: number,
  todayStr: string = localDate(),
): string {
  const lines = String(md || '').split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return md;
  const m = lines[lineIndex].match(TASK_LINE_RE);
  if (!m) return md;
  const nextChecked = m[2].toLowerCase() !== 'x';
  lines[lineIndex] = setTaskLineChecked(lines[lineIndex], nextChecked);

  // 若勾选父任务，级联勾选其所有嵌套子任务（取消父任务时若子任务全已完成也一并取消，方便撤销误点）
  const myIndent = measureIndent(lines[lineIndex]);
  const descendantIdxs: number[] = [];
  for (let i = lineIndex + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s+/.test(trimmed)) break;
    if (measureIndent(lines[i]) <= myIndent) break;
    if (TASK_LINE_RE.test(lines[i])) descendantIdxs.push(i);
  }
  if (descendantIdxs.length > 0) {
    if (nextChecked) {
      for (const idx of descendantIdxs) lines[idx] = setTaskLineChecked(lines[idx], true);
    } else {
      const allDone = descendantIdxs.every((idx) => {
        const dm = lines[idx].match(TASK_LINE_RE);
        return dm && dm[2].toLowerCase() === 'x';
      });
      if (allDone) {
        for (const idx of descendantIdxs) lines[idx] = setTaskLineChecked(lines[idx], false);
      }
    }
  }

  // 若操作的是子任务，向上同步父任务勾选状态
  syncAncestorsChecked(lines, lineIndex);
  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n');
}

/** 在指定父里程碑下新增一条缩进子任务 */
export function addSubtaskToMarkdown(
  md: string,
  parentLineIndex: number,
  rawText: string,
  todayStr: string = localDate(),
): string {
  const clean = rawText.replace(/\r?\n/g, ' ').trim();
  if (!clean) return md;
  const lines = String(md || '').split(/\r?\n/);
  if (parentLineIndex < 0 || parentLineIndex >= lines.length) return md;
  if (!TASK_LINE_RE.test(lines[parentLineIndex])) return md;

  const parentIndent = measureIndent(lines[parentLineIndex]);
  const parentPrefix = getIndentPrefix(lines[parentLineIndex]);
  let lastDescIdx = parentLineIndex;

  for (let i = parentLineIndex + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s+/.test(trimmed)) break;
    if (measureIndent(lines[i]) <= parentIndent) break;
    lastDescIdx = i;
  }

  const newLine = `${parentPrefix}  - [ ] ${clean}`;
  lines.splice(lastDescIdx + 1, 0, newLine);
  // 新增未完成子任务后，若父任务原本已勾选，自动恢复为未完成
  lines[parentLineIndex] = setTaskLineChecked(lines[parentLineIndex], false);
  syncAncestorsChecked(lines, parentLineIndex);
  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** 将长期规划中的某条未完成里程碑加入或移出「今日聚焦」（行尾 ⭐ 标记） */
export function toggleMilestoneFocusInMarkdown(
  md: string,
  lineIndex: number,
  todayStr: string = localDate(),
): string {
  const lines = String(md || '').split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return md;
  const m = lines[lineIndex].match(TASK_LINE_RE);
  if (!m || m[2].toLowerCase() === 'x') return md;

  const isFocused = FOCUS_MARK_RE.test(m[3]);
  const cleanBody = m[3].replace(FOCUS_MARK_STRIP_RE, '').trim();
  if (!cleanBody) return md;
  lines[lineIndex] = isFocused ? `${m[1]}[ ] ${cleanBody}` : `${m[1]}[ ] ${cleanBody} ⭐`;
  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n');
}

/** 向长期规划笔记的「## 里程碑」末尾新增一条里程碑（自动替换空白占位 `- [ ] `） */
export function addMilestoneToMarkdown(
  md: string,
  rawText: string,
  todayStr: string = localDate(),
): string {
  const clean = rawText.replace(/\r?\n/g, ' ').trim();
  if (!clean) return md;
  const lines = String(md || '').split(/\r?\n/);
  const newLine = `- [ ] ${clean}`;

  let secStart = -1;
  let secEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^#{2,3}\s+.*(里程碑|任务|milestone|task)/i.test(t)) {
      secStart = i;
      continue;
    }
    if (secStart !== -1 && /^#{2,3}\s+/.test(t)) {
      secEnd = i;
      break;
    }
  }

  if (secStart !== -1) {
    // 若模板里还留着空白占位 `- [ ]`，直接原地替换掉
    for (let i = secStart + 1; i < secEnd; i++) {
      if (/^\s*[-*]\s+\[\s\]\s*$/.test(lines[i])) {
        lines[i] = newLine;
        updateTasksFrontmatterDate(lines, todayStr);
        return lines.join('\n').trimEnd() + '\n';
      }
    }
    // 插到该小节最后一条任务（或最后一行非空内容）后面
    let insertAt = secStart + 1;
    let lastTaskIdx = -1;
    for (let i = secStart + 1; i < secEnd; i++) {
      if (TASK_LINE_RE.test(lines[i])) lastTaskIdx = i;
    }
    if (lastTaskIdx !== -1) {
      insertAt = lastTaskIdx + 1;
      lines.splice(insertAt, 0, newLine);
    } else {
      while (insertAt < secEnd && lines[insertAt].trim() === '') insertAt++;
      lines.splice(insertAt, 0, newLine, '');
    }
  } else {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
    lines.push('## 里程碑', '', newLine);
  }

  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** 重命名 Tasks.md 或规划笔记中指定行号的待办 / 里程碑（自动保留日期、完成日期与 ⭐ 标记） */
export function renameTaskLineInMarkdown(
  md: string,
  lineIndex: number,
  rawNewText: string,
  todayStr: string = localDate(),
): string {
  const clean = rawNewText.replace(/\r?\n/g, ' ').trim();
  if (!clean) return md;
  const lines = String(md || '').split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return md;
  const m = lines[lineIndex].match(TASK_LINE_RE);
  if (!m) return md;

  const isDone = m[2].toLowerCase() === 'x';
  const rawBody = m[3].trim();
  const dueMatch = rawBody.match(DUE_DATE_RE);
  const doneMatch = rawBody.match(DONE_DATE_RE);
  const hasFocus = !isDone && FOCUS_MARK_RE.test(rawBody);

  const suffixes: string[] = [];
  if (dueMatch) suffixes.push(`📅 ${dueMatch[1]}`);
  if (isDone && doneMatch) suffixes.push(`✅ ${doneMatch[1]}`);
  if (hasFocus) suffixes.push('⭐');

  const suffixStr = suffixes.length ? ` ${suffixes.join(' ')}` : '';
  lines[lineIndex] = `${m[1]}[${m[2]}] ${clean}${suffixStr}`;
  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n');
}

/** 拖动调整 Tasks.md 中单条待办的顺序（也支持在「今日聚焦」与「近期清单」之间拖放） */
export function moveTaskLineInMarkdown(
  md: string,
  fromLineIndex: number,
  targetLineIndex: number,
  position: 'before' | 'after' = 'before',
  todayStr: string = localDate(),
): string {
  const lines = String(md || '').split(/\r?\n/);
  if (
    fromLineIndex === targetLineIndex ||
    fromLineIndex < 0 ||
    fromLineIndex >= lines.length ||
    targetLineIndex < 0 ||
    targetLineIndex >= lines.length
  ) {
    return md;
  }
  if (!TASK_LINE_RE.test(lines[fromLineIndex]) || !TASK_LINE_RE.test(lines[targetLineIndex])) {
    return md;
  }

  const [moved] = lines.splice(fromLineIndex, 1);
  const adjTarget = targetLineIndex > fromLineIndex ? targetLineIndex - 1 : targetLineIndex;
  const insertAt = position === 'after' ? adjTarget + 1 : adjTarget;
  lines.splice(insertAt, 0, moved);

  // 确保任务行若紧贴下方 ## 标题，自动留一个空行
  const nextLine = lines[insertAt + 1];
  if (nextLine !== undefined && /^#{2,3}\s+/.test(nextLine.trim())) {
    lines.splice(insertAt + 1, 0, '');
  }

  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function findTaskBlockEnd(lines: string[], startIndex: number): number {
  const baseIndent = measureIndent(lines[startIndex]);
  let end = startIndex;
  for (let i = startIndex + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) break;
    if (/^#{1,6}\s+/.test(trimmed)) break;
    if (measureIndent(lines[i]) <= baseIndent) break;
    end = i;
  }
  return end;
}

function syncAllParentCheckboxes(lines: string[]): void {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!TASK_LINE_RE.test(lines[i])) continue;
    const parentIndent = measureIndent(lines[i]);
    let childCount = 0;
    let doneCount = 0;
    let firstChildIndent = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const trimmed = lines[j].trim();
      if (!trimmed) continue;
      if (/^#{1,6}\s+/.test(trimmed)) break;
      const ind = measureIndent(lines[j]);
      if (ind <= parentIndent) break;
      const m = lines[j].match(TASK_LINE_RE);
      if (!m) continue;
      if (firstChildIndent === -1) firstChildIndent = ind;
      if (ind === firstChildIndent) {
        childCount++;
        if (m[2].toLowerCase() === 'x') doneCount++;
      }
    }
    if (childCount > 0) {
      lines[i] = setTaskLineChecked(lines[i], doneCount === childCount);
    }
  }
}

/** 拖动调整规划里程碑或子任务的顺序（整棵子树一起移动，跨层级拖放自动对齐缩进并同步父勾选状态） */
export function moveMilestoneBlockInMarkdown(
  md: string,
  fromLineIndex: number,
  targetLineIndex: number,
  position: 'before' | 'after' = 'before',
  todayStr: string = localDate(),
): string {
  const lines = String(md || '').split(/\r?\n/);
  if (
    fromLineIndex === targetLineIndex ||
    fromLineIndex < 0 ||
    fromLineIndex >= lines.length ||
    targetLineIndex < 0 ||
    targetLineIndex >= lines.length
  ) {
    return md;
  }
  if (!TASK_LINE_RE.test(lines[fromLineIndex]) || !TASK_LINE_RE.test(lines[targetLineIndex])) {
    return md;
  }

  const fromBlockEnd = findTaskBlockEnd(lines, fromLineIndex);
  // 禁止把父任务拖到自己的后代节点上
  if (targetLineIndex >= fromLineIndex && targetLineIndex <= fromBlockEnd) {
    return md;
  }

  const fromIndent = measureIndent(lines[fromLineIndex]);
  const targetIndent = measureIndent(lines[targetLineIndex]);
  const targetBlockEnd = findTaskBlockEnd(lines, targetLineIndex);
  const rawInsertAt = position === 'after' ? targetBlockEnd + 1 : targetLineIndex;
  const blockLen = fromBlockEnd - fromLineIndex + 1;

  // 若拖拽前后位置和缩进都完全没变，直接跳过
  if (fromIndent === targetIndent && (rawInsertAt === fromLineIndex || rawInsertAt === fromBlockEnd + 1)) {
    return md;
  }

  const indentDelta = targetIndent - fromIndent;
  const extracted = lines.splice(fromLineIndex, blockLen).map((line) => {
    const nextInd = Math.max(0, measureIndent(line) + indentDelta);
    return `${' '.repeat(nextInd)}${line.trimStart()}`;
  });

  const insertAt = rawInsertAt > fromBlockEnd ? rawInsertAt - blockLen : rawInsertAt;
  lines.splice(insertAt, 0, ...extracted);

  const afterLine = lines[insertAt + extracted.length];
  if (afterLine !== undefined && /^#{2,3}\s+/.test(afterLine.trim())) {
    lines.splice(insertAt + extracted.length, 0, '');
  }

  syncAllParentCheckboxes(lines);
  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** 删除 Tasks.md 或规划笔记中指定行号的待办 / 里程碑（若为父任务则连同嵌套子任务一并删除） */
export function removeTaskLineFromMarkdown(
  md: string,
  lineIndex: number,
  todayStr: string = localDate(),
): string {
  const lines = String(md || '').split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return md;
  if (!TASK_LINE_RE.test(lines[lineIndex])) return md;

  const parentIdx = findParentTaskLine(lines, lineIndex);
  const myIndent = measureIndent(lines[lineIndex]);
  let deleteCount = 1;
  for (let i = lineIndex + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) break;
    if (/^#{1,6}\s+/.test(trimmed)) break;
    if (measureIndent(lines[i]) <= myIndent) break;
    deleteCount++;
  }
  lines.splice(lineIndex, deleteCount);

  if (parentIdx !== -1 && parentIdx < lines.length) {
    // 找一个还存活的子任务来刷新父任务勾选状态
    const parentIndent = measureIndent(lines[parentIdx]);
    for (let i = parentIdx + 1; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      if (/^#{1,6}\s+/.test(trimmed)) break;
      if (measureIndent(lines[i]) <= parentIndent) break;
      if (TASK_LINE_RE.test(lines[i])) {
        syncAncestorsChecked(lines, i);
        break;
      }
    }
  }

  updateTasksFrontmatterDate(lines, todayStr);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** 解析单篇长期规划笔记的里程碑树（支持嵌套子任务）与自动进度 */
export function parsePlanNote(
  filePath: string,
  basename: string,
  fm: FrontmatterLike | null | undefined,
  content: string,
  mtime = 0,
  ctime = 0,
): PlanItem {
  const rawStatus = str(fm?.status).toLowerCase();
  const status: PlanStatus = rawStatus === 'paused' || rawStatus === 'done' ? rawStatus : 'active';
  const rawHorizon = str(fm?.horizon).toLowerCase();
  const horizon: PlanHorizon = rawHorizon === 'year' || rawHorizon === 'long' ? rawHorizon : 'quarter';
  const targetDate = str(fm?.target_date);

  const milestones: PlanMilestone[] = [];
  const lines = String(content || '').split(/\r?\n/);
  let inFm = false;
  let inGoalSec = false;
  let goal = '';
  let fmOrderFromText: number | null = null;
  const indentStack: Array<{ indent: number; lineIndex: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === '---') {
      inFm = true;
      continue;
    }
    if (inFm) {
      if (line.trim() === '---') {
        inFm = false;
      } else {
        const om = line.match(/^order:\s*(-?\d+(?:\.\d+)?)\s*$/);
        if (om) fmOrderFromText = Number(om[1]);
      }
      continue;
    }
    const trimmed = line.trim();
    if (/^#{2,3}\s+/.test(trimmed)) {
      inGoalSec = /^#{2,3}\s+.*(目标|愿景|说明|goal)/i.test(trimmed);
      indentStack.length = 0;
      continue;
    }
    if (inGoalSec && !goal && trimmed && !trimmed.startsWith('<!--') && !TASK_LINE_RE.test(line)) {
      goal = trimmed;
    }

    const m = line.match(TASK_LINE_RE);
    if (!m) continue;
    const isDone = m[2].toLowerCase() === 'x';
    const rawBody = m[3].trim();
    const focused = !isDone && FOCUS_MARK_RE.test(rawBody);
    const text = rawBody.replace(FOCUS_MARK_STRIP_RE, '').trim();
    if (!text) continue;

    const indent = measureIndent(line);
    while (indentStack.length > 0 && indentStack[indentStack.length - 1].indent >= indent) {
      indentStack.pop();
    }
    const parentLineIndex = indentStack.length > 0 ? indentStack[indentStack.length - 1].lineIndex : null;
    const depth = indentStack.length;
    indentStack.push({ indent, lineIndex: i });

    milestones.push({
      lineIndex: i,
      done: isDone,
      focused,
      text,
      indent,
      depth,
      parentLineIndex,
      hasChildren: false,
      childDoneCount: 0,
      childTotalCount: 0,
    });
  }

  // 统计每个父节点下的叶子子任务进度，以及整篇规划按叶子任务计算的真实完成度
  const byLine = new Map<number, PlanMilestone>();
  for (const ms of milestones) byLine.set(ms.lineIndex, ms);
  for (const ms of milestones) {
    if (ms.parentLineIndex !== null) {
      const p = byLine.get(ms.parentLineIndex);
      if (p) p.hasChildren = true;
    }
  }
  const leaves = milestones.filter((ms) => !ms.hasChildren);
  for (const leaf of leaves) {
    let pIdx = leaf.parentLineIndex;
    while (pIdx !== null) {
      const p = byLine.get(pIdx);
      if (!p) break;
      p.childTotalCount++;
      if (leaf.done) p.childDoneCount++;
      pIdx = p.parentLineIndex;
    }
  }

  const totalCount = leaves.length;
  const doneCount = leaves.filter((x) => x.done).length;
  const percent = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : status === 'done' ? 100 : 0;

  const rawFmOrder = fm?.order;
  const order =
    fmOrderFromText !== null && Number.isFinite(fmOrderFromText)
      ? fmOrderFromText
      : typeof rawFmOrder === 'number' && Number.isFinite(rawFmOrder)
        ? rawFmOrder
        : typeof rawFmOrder === 'string' && rawFmOrder.trim() !== '' && Number.isFinite(Number(rawFmOrder))
          ? Number(rawFmOrder)
          : null;

  return {
    path: filePath,
    basename,
    status,
    horizon,
    targetDate,
    order,
    goal,
    doneCount,
    totalCount,
    percent,
    milestones,
    mtime,
    ctime,
  };
}

/** 按状态分组，组内优先按 frontmatter 的 order 升序，未设 order 的按创建时间升序固定排列（编辑子任务不会乱跳） */
export function sortPlanItems(plans: PlanItem[]): PlanItem[] {
  const statusOrder: Record<PlanStatus, number> = { active: 0, paused: 1, done: 2 };
  return [...plans].sort((a, b) => {
    const sDiff = statusOrder[a.status] - statusOrder[b.status];
    if (sDiff !== 0) return sDiff;
    const aHas = a.order !== null;
    const bHas = b.order !== null;
    if (aHas && bHas && a.order !== b.order) return (a.order as number) - (b.order as number);
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (a.ctime !== b.ctime) return a.ctime - b.ctime;
    return a.basename.localeCompare(b.basename, 'zh-CN');
  });
}

/** 根据拖拽结果计算新的规划路径顺序列表 */
export function computeReorderedPlanPaths(
  orderedPaths: string[],
  fromPath: string,
  targetPath: string,
  position: 'before' | 'after' = 'before',
): string[] {
  if (fromPath === targetPath) return orderedPaths;
  const fromIdx = orderedPaths.indexOf(fromPath);
  const targetIdx = orderedPaths.indexOf(targetPath);
  if (fromIdx === -1 || targetIdx === -1) return orderedPaths;
  const next = [...orderedPaths];
  const [moved] = next.splice(fromIdx, 1);
  const adjTarget = targetIdx > fromIdx ? targetIdx - 1 : targetIdx;
  const insertAt = position === 'after' ? adjTarget + 1 : adjTarget;
  next.splice(insertAt, 0, moved);
  return next;
}

export type MemoColor = 'amber' | 'blue' | 'green' | 'purple' | 'rose';

export interface MemoItem {
  id: string;
  title: string;
  body: string;
  color: MemoColor;
  updated: string;
}

const VALID_MEMO_COLORS = new Set<string>(['amber', 'blue', 'green', 'purple', 'rose']);

/** 从 Assets/Plans/Memo.md 中提取便签正文（去掉顶部 YAML frontmatter） */
export function parseMemoMarkdown(md: string): string {
  const raw = String(md || '').replace(/\r\n/g, '\n');
  const body = raw.replace(/^---\n[\s\S]*?\n---\n?/, '');
  return body.replace(/^\n+/, '').replace(/\n+$/, '');
}

/** 将便签正文序列化为带 frontmatter 的标准 Markdown 文件 */
export function serializeMemoMarkdown(body: string, todayStr: string = localDate()): string {
  const clean = String(body || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
  const header = `---\ntype: memo\nupdated: ${todayStr}\n---\n`;
  return clean ? `${header}\n${clean}\n` : `${header}\n`;
}

/**
 * 解析多便签 Markdown（Assets/Plans/Memo.md）：
 * - 新格式：每个 `## 标题 <!-- memo:color YYYY-MM-DD -->` 小节对应一张独立便签
 * - 兼容旧格式：无 `## ` 分节的纯正文自动作为第 1 张便签无损读出
 */
export function parseMemoItems(md: string, fallbackDate: string = localDate()): MemoItem[] {
  const raw = String(md || '').replace(/\r\n/g, '\n');
  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  let docDate = fallbackDate;
  if (fmMatch) {
    const upd = fmMatch[1].match(/^updated:\s*(\d{4}-\d{2}-\d{2})/m);
    if (upd) docDate = upd[1];
  }
  const content = (fmMatch ? raw.slice(fmMatch[0].length) : raw).replace(/^\n+/, '').replace(/\n+$/, '');
  if (!content.trim()) return [];

  const lines = content.split('\n');
  const hasHeading = lines.some((l) => /^##(?:\s|$)/.test(l));
  if (!hasHeading) {
    return [
      {
        id: 'memo-0',
        title: '',
        body: content,
        color: 'amber',
        updated: docDate,
      },
    ];
  }

  const items: MemoItem[] = [];
  let cur: { title: string; color: MemoColor; updated: string; lines: string[] } | null = null;
  const leadingLines: string[] = [];

  const pushCur = () => {
    if (!cur) return;
    const body = cur.lines.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
    if (!cur.title && !body) return;
    items.push({
      id: `memo-${items.length}`,
      title: cur.title,
      body,
      color: cur.color,
      updated: cur.updated,
    });
  };

  for (const line of lines) {
    const hm = line.match(/^##(?:\s+(.*))?$/);
    if (hm) {
      pushCur();
      const rawHead = (hm[1] || '').trim();
      let color: MemoColor = 'amber';
      let updated = docDate;
      let title = rawHead;
      const metaMatch = rawHead.match(/^(.*?)\s*<!--\s*memo:([a-z]+)(?:\s+(\d{4}-\d{2}-\d{2}))?\s*-->$/i);
      if (metaMatch) {
        title = metaMatch[1].trim();
        const c = metaMatch[2].toLowerCase();
        if (VALID_MEMO_COLORS.has(c)) color = c as MemoColor;
        if (metaMatch[3]) updated = metaMatch[3];
      }
      cur = { title, color, updated, lines: [] };
    } else if (cur) {
      cur.lines.push(line);
    } else {
      leadingLines.push(line);
    }
  }
  pushCur();

  const leadingBody = leadingLines.join('\n').trim();
  if (leadingBody) {
    items.unshift({
      id: 'memo-lead',
      title: '',
      body: leadingBody,
      color: 'amber',
      updated: docDate,
    });
  }

  return items.map((it, idx) => ({ ...it, id: `memo-${idx}` }));
}

/** 将多便签数组序列化回标准 Markdown（自动忽略标题与正文均为空的空白便签） */
export function serializeMemoItems(items: MemoItem[], todayStr: string = localDate()): string {
  const header = `---\ntype: memo\nupdated: ${todayStr}\n---\n`;
  const valid = items
    .map((it) => ({
      title: String(it.title || '').replace(/[\r\n]+/g, ' ').trim(),
      body: String(it.body || '').replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\s+$/, ''),
      color: VALID_MEMO_COLORS.has(it.color) ? it.color : 'amber',
      updated: it.updated || todayStr,
    }))
    .filter((it) => it.title || it.body);

  if (valid.length === 0) return `${header}\n`;

  const blocks = valid.map((it) => {
    const titlePart = it.title ? `${it.title} ` : '';
    const heading = `## ${titlePart}<!-- memo:${it.color} ${it.updated} -->`;
    return it.body ? `${heading}\n${it.body}` : heading;
  });
  return `${header}\n${blocks.join('\n\n')}\n`;
}

/** 渲染新建长期规划笔记（正文无重复 H1，可选填入目标与初始里程碑） */
export function renderPlanTemplate(
  template: string | null | undefined,
  horizon: PlanHorizon,
  targetDate: string,
  date: string,
  goal = '',
  initialMilestones: string[] = [],
): string {
  const tpl = template && template.trim() ? template : FALLBACK_PLAN_TEMPLATE;
  let out = tpl
    .replace(/horizon:\s*(?:quarter|year|long|\{\{horizon\}\})/g, `horizon: ${horizon}`)
    .replace(/target_date:\s*["']?\{\{target_date\}\}["']?|target_date:\s*""/g, `target_date: "${targetDate.trim()}"`)
    .replace(/\{\{date(?::[^}]*)?\}\}/g, date);

  const cleanGoal = goal.trim();
  if (cleanGoal) {
    out = out.replace(/(^##\s+目标\s*$)/m, `$1\n\n${cleanGoal}`);
  }
  const cleanMs = initialMilestones.map((s) => s.trim()).filter(Boolean);
  if (cleanMs.length) {
    const msBlock = cleanMs.map((m) => `- [ ] ${m}`).join('\n');
    if (/^\s*-\s+\[\s\]\s*$/m.test(out)) {
      out = out.replace(/^\s*-\s+\[\s\]\s*$/m, msBlock);
    } else {
      out = out.replace(/(^##\s+里程碑\s*$)/m, `$1\n\n${msBlock}`);
    }
  }
  return out.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

// ══════════════════════════════════════════════════
// 网址收藏（Assets/Plans/Bookmarks.md，与浏览器插件共用格式）
// ══════════════════════════════════════════════════

export interface BookmarkItem {
  title: string;
  url: string;
  category: string;
  note: string;
  added: string;
  cover?: string;
  icon?: string;
}

export interface BookmarkInput {
  title: string;
  url: string;
  category: string;
  note?: string;
  cover?: string;
  icon?: string;
  previousUrl?: string;
}

export const UNCLASSIFIED_BOOKMARK_CATEGORY = '待分类';
export const DEFAULT_BOOKMARK_CATEGORIES = ['AI', '工具', '设计', '学习', '灵感'];

export function normalizeBookmarkUrl(url: string): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const cleanPath = u.pathname.replace(/\/+$/, '') || '';
    return `${u.protocol}//${u.host.toLowerCase()}${cleanPath}${u.search}${u.hash}`;
  } catch {
    return raw.replace(/\/+$/, '');
  }
}

export function extractBookmarkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

function escapeBookmarkTitle(title: string): string {
  return String(title || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\[/g, '【')
    .replace(/\]/g, '】')
    .trim();
}

function cleanBookmarkNote(note: string): string {
  return String(note || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/`/g, "'")
    .trim();
}

function encodeBookmarkMeta(v: string): string {
  return encodeURI(v.trim()).replace(/-->/g, '%2D%2D%3E');
}

function decodeBookmarkMeta(v: string): string {
  try {
    return decodeURI(v.trim());
  } catch {
    return v.trim();
  }
}

function parseBookmarkMetaComment(raw: string): { cover: string; icon: string } {
  let cover = '';
  let icon = '';
  for (const part of raw.trim().split(/\s+/)) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).toLowerCase();
    const val = decodeBookmarkMeta(part.slice(eq + 1));
    if (key === 'cover') cover = val;
    else if (key === 'icon') icon = val;
  }
  return { cover, icon };
}

/** 解析纯 Markdown 网址收藏文件（## 分类 + - [标题](URL) — 备注 `YYYY-MM-DD` <!-- bm:... -->） */
export function parseBookmarksMarkdown(md: string): BookmarkItem[] {
  const raw = String(md || '').replace(/\r\n/g, '\n');
  const body = raw.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const lines = body.split('\n');

  let currentCat = '未分类';
  const items: BookmarkItem[] = [];

  for (const line of lines) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      currentCat = h[1].trim() || '未分类';
      continue;
    }

    const m = line.match(/^-\s+\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)(.*)$/i);
    if (!m) continue;

    const title = m[1].trim();
    const url = m[2].trim();
    let rest = (m[3] || '').trim();
    let added = '';
    let cover = '';
    let icon = '';

    const metaMatch = rest.match(/\s*<!--\s*bm:([^>]+?)\s*-->\s*$/i);
    if (metaMatch) {
      const parsed = parseBookmarkMetaComment(metaMatch[1]);
      cover = parsed.cover;
      icon = parsed.icon;
      rest = rest.slice(0, metaMatch.index).trim();
    }

    const dateMatch = rest.match(/`(\d{4}-\d{2}-\d{2})`\s*$/);
    if (dateMatch) {
      added = dateMatch[1];
      rest = rest.slice(0, dateMatch.index).trim();
    }

    const note = rest.replace(/^(?:—|--|-|:|：)\s*/, '').trim();
    items.push({
      title,
      url,
      category: currentCat,
      note,
      added,
      ...(cover ? { cover } : {}),
      ...(icon ? { icon } : {}),
    });
  }

  return items;
}

export function serializeBookmarksMarkdown(items: BookmarkItem[], todayStr: string = localDate()): string {
  const header = `---\ntype: bookmarks\nupdated: ${todayStr}\n---\n`;
  if (items.length === 0) return `${header}\n`;

  const groups = new Map<string, BookmarkItem[]>();
  for (const item of items) {
    const cat = item.category.trim() || '未分类';
    const list = groups.get(cat) || [];
    list.push(item);
    groups.set(cat, list);
  }

  const sections: string[] = [];
  for (const [cat, list] of groups.entries()) {
    const rows = list.map((it) => {
      const title = escapeBookmarkTitle(it.title) || it.url;
      const note = cleanBookmarkNote(it.note);
      const dateStr = it.added || todayStr;
      const notePart = note ? ` — ${note}` : '';
      const metaParts: string[] = [];
      if (it.cover && it.cover.trim()) metaParts.push(`cover=${encodeBookmarkMeta(it.cover)}`);
      if (it.icon && it.icon.trim()) metaParts.push(`icon=${encodeBookmarkMeta(it.icon)}`);
      const metaPart = metaParts.length ? ` <!-- bm:${metaParts.join(' ')} -->` : '';
      return `- [${title}](${it.url.trim()})${notePart} \`${dateStr}\`${metaPart}`;
    });
    sections.push(`## ${cat}\n${rows.join('\n')}`);
  }

  return `${header}\n${sections.join('\n\n')}\n`;
}

export function upsertBookmarkInMarkdown(
  existingMd: string,
  input: BookmarkInput,
  todayStr: string = localDate(),
): { markdown: string; updated: boolean; item: BookmarkItem } {
  const url = String(input.url || '').trim();
  const norm = normalizeBookmarkUrl(url);
  const prevNorm = input.previousUrl ? normalizeBookmarkUrl(input.previousUrl) : '';
  const category = String(input.category || '').trim() || UNCLASSIFIED_BOOKMARK_CATEGORY;
  const title = escapeBookmarkTitle(input.title || '') || url;
  const note = cleanBookmarkNote(input.note || '');

  const items = parseBookmarksMarkdown(existingMd);
  let updated = false;
  let preservedCover = '';
  let preservedIcon = '';
  const filtered: BookmarkItem[] = [];
  for (const it of items) {
    const itNorm = normalizeBookmarkUrl(it.url);
    if (itNorm === norm || (prevNorm && itNorm === prevNorm)) {
      updated = true;
      if (!preservedCover && it.cover) preservedCover = it.cover;
      if (!preservedIcon && it.icon) preservedIcon = it.icon;
      continue;
    }
    filtered.push(it);
  }

  const cover = input.cover !== undefined ? input.cover.trim() : preservedCover;
  const icon = input.icon !== undefined ? input.icon.trim() : preservedIcon;

  const nextItem: BookmarkItem = {
    title,
    url,
    category,
    note,
    added: todayStr,
    ...(cover ? { cover } : {}),
    ...(icon ? { icon } : {}),
  };
  filtered.unshift(nextItem);

  return {
    markdown: serializeBookmarksMarkdown(filtered, todayStr),
    updated,
    item: nextItem,
  };
}

export function removeBookmarkFromMarkdown(
  existingMd: string,
  url: string,
  todayStr: string = localDate(),
): string {
  const norm = normalizeBookmarkUrl(url);
  const items = parseBookmarksMarkdown(existingMd).filter((it) => normalizeBookmarkUrl(it.url) !== norm);
  return serializeBookmarksMarkdown(items, todayStr);
}

export function collectBookmarkCategories(items: BookmarkItem[]): string[] {
  const seen = new Set<string>([UNCLASSIFIED_BOOKMARK_CATEGORY, '未分类']);
  const out: string[] = [];
  for (const it of items) {
    const c = it.category.trim();
    if (c && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  for (const c of DEFAULT_BOOKMARK_CATEGORIES) {
    if (!seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  return out;
}

// ══════════════════════════════════════════════════
// 到期倒计时（Assets/Plans/Countdowns.md 纯 Markdown 驱动）
// ══════════════════════════════════════════════════

export type CountdownCycle = 'none' | 'monthly' | 'quarterly' | 'yearly';
export type CountdownUrgency = 'expired' | 'today' | 'urgent' | 'soon' | 'normal';

export interface CountdownItem {
  id: string;
  title: string;
  /** 到期日期 YYYY-MM-DD */
  date: string;
  category: string;
  cycle: CountdownCycle;
  /** 提前提醒天数（剩余天数 <= warnDays 标红提醒） */
  warnDays: number;
  note: string;
}

export interface CountdownInput {
  id?: string;
  title: string;
  date: string;
  category?: string;
  cycle?: CountdownCycle;
  warnDays?: number;
  note?: string;
}

export interface CountdownStatus {
  daysLeft: number;
  urgency: CountdownUrgency;
  badgeText: string;
  isAlert: boolean;
}

export const DEFAULT_COUNTDOWN_CATEGORIES = ['会员', '账单', '截止', '重要日', '其他'] as const;

const COUNTDOWN_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseUtcDate(dateStr: string): number | null {
  if (!COUNTDOWN_DATE_RE.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.getTime();
}

export function isValidCountdownDate(dateStr: string): boolean {
  return parseUtcDate(String(dateStr || '').trim()) !== null;
}

/** 精确计算两个 YYYY-MM-DD 日期的自然日差值（target - today，不受时区/夏令时影响） */
export function diffCalendarDays(targetDate: string, todayStr: string = localDate()): number {
  const a = parseUtcDate(targetDate);
  const b = parseUtcDate(todayStr);
  if (a === null || b === null) return 0;
  return Math.round((a - b) / 86_400_000);
}

/** 按月/季/年续期推进日期，自动处理月末天数（如 1/31 + 1月 -> 2/28，闰年 2/29 + 1年 -> 2/28） */
export function advanceCountdownDate(dateStr: string, cycle: CountdownCycle): string {
  if (cycle === 'none' || !isValidCountdownDate(dateStr)) return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  const addMonths = cycle === 'monthly' ? 1 : cycle === 'quarterly' ? 3 : 12;
  const totalMonths = y * 12 + (m - 1) + addMonths;
  const nextY = Math.floor(totalMonths / 12);
  const nextM = (totalMonths % 12) + 1;
  const lastDayOfMonth = new Date(Date.UTC(nextY, nextM, 0)).getUTCDate();
  const nextD = Math.min(d, lastDayOfMonth);
  return `${String(nextY).padStart(4, '0')}-${String(nextM).padStart(2, '0')}-${String(nextD).padStart(2, '0')}`;
}

export function computeCountdownStatus(
  item: Pick<CountdownItem, 'date' | 'warnDays'>,
  todayStr: string = localDate(),
): CountdownStatus {
  const daysLeft = diffCalendarDays(item.date, todayStr);
  const warn = Math.max(0, Number.isFinite(item.warnDays) ? Math.floor(item.warnDays) : 7);
  if (daysLeft < 0) {
    return {
      daysLeft,
      urgency: 'expired',
      badgeText: `已过期 ${Math.abs(daysLeft)} 天`,
      isAlert: true,
    };
  }
  if (daysLeft === 0) {
    return {
      daysLeft: 0,
      urgency: 'today',
      badgeText: '今天到期',
      isAlert: true,
    };
  }
  if (daysLeft <= warn) {
    return {
      daysLeft,
      urgency: 'urgent',
      badgeText: `剩 ${daysLeft} 天`,
      isAlert: true,
    };
  }
  const soonThreshold = Math.max(warn * 2, 30);
  if (daysLeft <= soonThreshold) {
    return {
      daysLeft,
      urgency: 'soon',
      badgeText: `剩 ${daysLeft} 天`,
      isAlert: false,
    };
  }
  return {
    daysLeft,
    urgency: 'normal',
    badgeText: `剩 ${daysLeft} 天`,
    isAlert: false,
  };
}

export function sortCountdowns(items: CountdownItem[], todayStr: string = localDate()): CountdownItem[] {
  return [...items].sort((a, b) => {
    const da = diffCalendarDays(a.date, todayStr);
    const db = diffCalendarDays(b.date, todayStr);
    if (da !== db) return da - db;
    return a.title.localeCompare(b.title, 'zh-Hans-CN');
  });
}

function normalizeCountdownCycle(raw: string): CountdownCycle {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'monthly' || v === 'quarterly' || v === 'yearly') return v;
  return 'none';
}

function normalizeWarnDays(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 7;
  return Math.min(365, Math.floor(n));
}

function cleanCountdownText(s: string): string {
  return String(s || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
}

function parseCountdownMeta(raw: string): { id?: string; cycle?: CountdownCycle; warnDays?: number } {
  const out: { id?: string; cycle?: CountdownCycle; warnDays?: number } = {};
  for (const token of raw.trim().split(/\s+/)) {
    const eq = token.indexOf('=');
    if (eq <= 0) continue;
    const k = token.slice(0, eq).toLowerCase();
    const v = token.slice(eq + 1).trim();
    if (k === 'id' && v) out.id = v;
    else if (k === 'cycle') out.cycle = normalizeCountdownCycle(v);
    else if (k === 'warn') out.warnDays = normalizeWarnDays(v);
  }
  return out;
}

/**
 * 解析纯 Markdown 倒计时文件（Assets/Plans/Countdowns.md）。
 * 支持标准格式：- `2026-12-25` **B站大会员** [会员] — 自动续费前关闭 <!-- cd:id=... cycle=yearly warn=7 -->
 * 也兼容用户手写简化格式：- 2026-12-25 腾讯视频会员
 */
export function parseCountdownsMarkdown(md: string): CountdownItem[] {
  const raw = String(md || '').replace(/\r\n/g, '\n');
  const body = raw.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const lines = body.split('\n');

  let currentHeadingCat = '';
  const items: CountdownItem[] = [];
  let seq = 0;

  for (const line of lines) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      currentHeadingCat = h[1].trim();
      continue;
    }

    const m = line.match(/^[-*]\s+`?(\d{4}-\d{2}-\d{2})`?\s+(.+)$/);
    if (!m) continue;

    const date = m[1].trim();
    if (!isValidCountdownDate(date)) continue;
    let rest = m[2].trim();

    let id = '';
    let cycle: CountdownCycle = 'none';
    let warnDays = 7;

    const metaMatch = rest.match(/\s*<!--\s*cd:([^>]+?)\s*-->\s*$/i);
    if (metaMatch) {
      const parsed = parseCountdownMeta(metaMatch[1]);
      if (parsed.id) id = parsed.id;
      if (parsed.cycle) cycle = parsed.cycle;
      if (parsed.warnDays !== undefined) warnDays = parsed.warnDays;
      rest = rest.slice(0, metaMatch.index).trim();
    }

    let note = '';
    const noteMatch = rest.match(/\s+(?:—|--)\s+(.*)$/);
    if (noteMatch) {
      note = noteMatch[1].trim();
      rest = rest.slice(0, noteMatch.index).trim();
    }

    let category = currentHeadingCat || '会员';
    const catMatch = rest.match(/\s*\[([^\]]+)\]\s*$/);
    if (catMatch) {
      category = catMatch[1].trim() || category;
      rest = rest.slice(0, catMatch.index).trim();
    }

    const title = rest.replace(/^\*\*(.+)\*\*$/, '$1').trim();
    if (!title) continue;

    seq += 1;
    items.push({
      id: id || `cd-${date}-${seq}`,
      title,
      date,
      category,
      cycle,
      warnDays,
      note,
    });
  }

  return items;
}

export function serializeCountdownsMarkdown(items: CountdownItem[], todayStr: string = localDate()): string {
  const header = `---\ntype: countdowns\nupdated: ${todayStr}\n---\n`;
  if (items.length === 0) return `${header}\n`;

  const sorted = sortCountdowns(items, todayStr);
  const rows = sorted.map((it) => {
    const title = cleanCountdownText(it.title).replace(/\*\*/g, '') || '未命名提醒';
    const cat = cleanCountdownText(it.category).replace(/[\[\]]/g, '') || '会员';
    const note = cleanCountdownText(it.note);
    const id = String(it.id || '').replace(/\s+/g, '') || `cd-${Date.now()}`;
    const cycle = normalizeCountdownCycle(it.cycle);
    const warnDays = normalizeWarnDays(it.warnDays);

    const metaParts = [`id=${id}`];
    if (cycle !== 'none') metaParts.push(`cycle=${cycle}`);
    if (warnDays !== 7) metaParts.push(`warn=${warnDays}`);
    const notePart = note ? ` — ${note}` : '';
    return `- \`${it.date}\` **${title}** [${cat}]${notePart} <!-- cd:${metaParts.join(' ')} -->`;
  });

  return `${header}\n${rows.join('\n')}\n`;
}

export function upsertCountdownInMarkdown(
  existingMd: string,
  input: CountdownInput,
  todayStr: string = localDate(),
): { markdown: string; updated: boolean; item: CountdownItem } {
  const title = cleanCountdownText(input.title).replace(/\*\*/g, '');
  const date = String(input.date || '').trim();
  const category = cleanCountdownText(input.category || '') || '会员';
  const cycle = normalizeCountdownCycle(input.cycle || 'none');
  const warnDays = normalizeWarnDays(input.warnDays ?? 7);
  const note = cleanCountdownText(input.note || '');

  const items = parseCountdownsMarkdown(existingMd);
  let updated = false;
  let targetId = input.id?.trim() || '';

  const filtered = items.filter((it) => {
    if (targetId && it.id === targetId) {
      updated = true;
      return false;
    }
    return true;
  });

  if (!targetId) {
    targetId = `cd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  const nextItem: CountdownItem = {
    id: targetId,
    title,
    date,
    category,
    cycle,
    warnDays,
    note,
  };
  filtered.push(nextItem);

  return {
    markdown: serializeCountdownsMarkdown(filtered, todayStr),
    updated,
    item: nextItem,
  };
}

export function removeCountdownFromMarkdown(
  existingMd: string,
  id: string,
  todayStr: string = localDate(),
): string {
  const items = parseCountdownsMarkdown(existingMd).filter((it) => it.id !== id);
  return serializeCountdownsMarkdown(items, todayStr);
}

export function renewCountdownInMarkdown(
  existingMd: string,
  id: string,
  cycleOverride?: CountdownCycle,
  todayStr: string = localDate(),
): { markdown: string; item: CountdownItem | null } {
  const items = parseCountdownsMarkdown(existingMd);
  let renewed: CountdownItem | null = null;
  const next = items.map((it) => {
    if (it.id !== id) return it;
    const effectiveCycle = cycleOverride && cycleOverride !== 'none' ? cycleOverride : it.cycle;
    if (effectiveCycle === 'none') return it;
    renewed = {
      ...it,
      date: advanceCountdownDate(it.date, effectiveCycle),
    };
    return renewed;
  });
  return {
    markdown: serializeCountdownsMarkdown(next, todayStr),
    item: renewed,
  };
}
