#!/usr/bin/env node
// vault-index.mjs — 零依赖的 Vault 扫描工具，给 AI Skill 提供确定性的数据。
// 用法: node scripts/vault-index.mjs <command> [args] [--vault <path>] [--top N]
// 命令: where | setup | update-check | config | pending | index [folder] | tags | taxonomy | related <file> | duplicates <file> | backlinks <file> | cli-check

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; }
    else flags[key] = true;
  } else positional.push(a);
}
const [command, ...rest] = positional;

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const USER_CONFIG_FILE = path.join(os.homedir(), '.weave', 'config.json');
const UPDATE_CACHE_FILE = path.join(os.homedir(), '.weave', 'update-cache.json');
const UPDATE_CACHE_TTL_MS = 30 * 60 * 1000; // 30 分钟内复用远端检查结果，避免每次联网拖慢速度

function readUserConfig() {
  try {
    if (!fs.existsSync(USER_CONFIG_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(USER_CONFIG_FILE, 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function resolveVaultBinding() {
  if (flags.vault) return { vaultPath: path.resolve(String(flags.vault)), source: 'flag', configured: true };
  if (process.env.WEAVE_VAULT) return { vaultPath: path.resolve(process.env.WEAVE_VAULT), source: 'env:WEAVE_VAULT', configured: true };
  if (process.env.PKM_VAULT) return { vaultPath: path.resolve(process.env.PKM_VAULT), source: 'env:PKM_VAULT', configured: true };
  const userCfg = readUserConfig();
  if (userCfg && typeof userCfg.vaultPath === 'string' && userCfg.vaultPath.trim()) {
    return { vaultPath: path.resolve(userCfg.vaultPath.trim()), source: 'user-config', configured: true };
  }
  if (fs.existsSync(path.join(repoRoot, 'Weave'))) {
    return { vaultPath: path.join(repoRoot, 'Weave'), source: 'repo-local', configured: true };
  }
  if (fs.existsSync(path.join(repoRoot, 'vault'))) {
    return { vaultPath: path.join(repoRoot, 'vault'), source: 'repo-legacy', configured: true };
  }
  return { vaultPath: '', source: 'none', configured: false };
}

let binding = resolveVaultBinding();
let VAULT = binding.vaultPath;
const TOP = Number(flags.top || 8);

const DEFAULT_CONFIG = {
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
  notes_categories: ['AI', 'Dev', 'Life', 'Photography', 'Projects', 'Tools'],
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

const NOTE_STYLE_COMMON = '通用细节：正文不写一级标题 `#`（顶部已显示文件名），统一从二级标题 `##` 开始排；严禁擅自添加加粗符号（`**...**`），正文与列表项保持纯文本（仅原文自带或用户明确要求时保留）；中英文与数字间加空格，全角中文标点配直角引号「」；普通专有名词不随意套反引号（反引号仅用于命令/路径/代码）；严禁通篇 `- 小标题：长段` 无序圆点体；去掉「综上所述」「值得一提的是」等 AI 套话；视频时间戳轻放段末括号内。';

const NOTE_STYLE_GUIDES = {
  numbered: {
    name: '编号章节体（中文教程风）',
    guide: `用 \`### 一、...\` / \`### 二、...\` / \`### 三、...\` 编号划分小节，每节以 2~4 行短自然段叙述；步骤用有序数字 \`1. 2. 3.\`，横向对比用表格，核心口诀与避坑用 Obsidian Callout（\`> [!tip]\` / \`> [!warning]\`）。${NOTE_STYLE_COMMON}`,
  },
  editorial: {
    name: '专栏文章体（少数派 / 阮一峰风）',
    guide: `用 \`### 观点型小标题\` 搭配 2~4 行短自然段流畅叙述，完全不用无序圆点写正文，横向参数与对比用表格，整体如一篇精校过的中文专栏文章。${NOTE_STYLE_COMMON}`,
  },
  qa: {
    name: '问答精读体（费曼 / 卡片风）',
    guide: `每个小节用「一个核心问题」作 \`### 小标题\`，首句用一句话直接给出结论，空一行后用 2~3 行短自然段展开原理解释，方便 10 秒快速复习回查。${NOTE_STYLE_COMMON}`,
  },
  magazine: {
    name: 'Minimal 杂志体（信息表 + 避坑块）',
    guide: `开头用 2 列精简表格交代来源、仓库或适用范围，正文用极简短自然段讲清核心思路，避坑清单与调参分别用 \`> [!warning]\` / \`> [!tip]\` Callout 与表格收纳，全程零无序圆点。${NOTE_STYLE_COMMON}`,
  },
};

const normDir = (p, fallback) => {
  const s = String(p ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return s || fallback;
};
const toBool = (v, fallback) => {
  if (typeof v === 'boolean') return v;
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'true' || s === 'yes' || s === '1') return true;
  if (s === 'false' || s === 'no' || s === '0') return false;
  return fallback;
};
const toInt = (v, fallback, min = 1) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
};

function parseCategoryRules(body, legalCategories) {
  const legalSet = new Set(legalCategories);
  const rules = [];
  let inSection = false;
  for (const rawLine of String(body || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^#{2,3}\s+.*分类/.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && /^#{2,3}\s+/.test(line)) {
      break;
    }
    if (!inSection || !line.startsWith('|')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 2) continue;
    if (cells[0] === '分类' || /^:?-{2,}:?$/.test(cells[0])) continue;
    const category = cells[0].replace(/^`|`$/g, '').trim();
    if (!category) continue;
    const guidance = [cells[1], cells[2]].filter(Boolean).join('；');
    rules.push({
      category,
      priority: rules.length + 1,
      guidance,
      legal: legalSet.has(category),
    });
  }
  return rules;
}

let _configCache = null;
function loadConfig() {
  if (_configCache) return _configCache;
  const cfgFile = path.join(VAULT, 'Assets', 'System', 'Config.md');
  let raw = {};
  let body = '';
  if (fs.existsSync(cfgFile)) {
    const parsed = parseFrontmatter(fs.readFileSync(cfgFile, 'utf8'));
    if (parsed.data) raw = parsed.data;
    body = parsed.body || '';
  }
  const cats = Array.isArray(raw.notes_categories)
    ? raw.notes_categories.map((x) => String(x).trim()).filter(Boolean)
    : [];
  const finalCats = cats.length ? cats : DEFAULT_CONFIG.notes_categories;
  const categoryRules = parseCategoryRules(body, finalCats);
  const ruledSet = new Set(categoryRules.map((r) => r.category));
  const bucket = String(raw.attachment_bucket ?? '').trim().toLowerCase();
  const rawStyle = String(raw.note_style ?? '').trim().toLowerCase();
  const noteStyle = Object.prototype.hasOwnProperty.call(NOTE_STYLE_GUIDES, rawStyle)
    ? rawStyle
    : DEFAULT_CONFIG.note_style;
  _configCache = {
    home_path: String(raw.home_path ?? '').trim() || DEFAULT_CONFIG.home_path,
    inbox_folder: normDir(raw.inbox_folder, DEFAULT_CONFIG.inbox_folder),
    workbench_folder: normDir(raw.workbench_folder, DEFAULT_CONFIG.workbench_folder),
    notes_folder: normDir(raw.notes_folder, DEFAULT_CONFIG.notes_folder),
    plans_folder: normDir(raw.plans_folder, DEFAULT_CONFIG.plans_folder),
    tasks_file: String(raw.tasks_file ?? '').trim() || DEFAULT_CONFIG.tasks_file,
    memo_file: String(raw.memo_file ?? '').trim() || DEFAULT_CONFIG.memo_file,
    bookmarks_file: String(raw.bookmarks_file ?? '').trim() || DEFAULT_CONFIG.bookmarks_file,
    countdowns_file: String(raw.countdowns_file ?? '').trim() || DEFAULT_CONFIG.countdowns_file,
    attachments_folder: normDir(raw.attachments_folder, DEFAULT_CONFIG.attachments_folder),
    clips_folder: normDir(raw.clips_folder, DEFAULT_CONFIG.clips_folder),
    pdf_folder: normDir(raw.pdf_folder, DEFAULT_CONFIG.pdf_folder),
    daily_folder: normDir(raw.daily_folder, DEFAULT_CONFIG.daily_folder),
    templates_folder: normDir(raw.templates_folder, DEFAULT_CONFIG.templates_folder),
    logs_folder: normDir(raw.logs_folder, DEFAULT_CONFIG.logs_folder),
    merged_folder: normDir(raw.merged_folder, DEFAULT_CONFIG.merged_folder),
    notes_categories: finalCats,
    notes_category_rules: categoryRules,
    categories_without_rules: finalCats.filter((c) => !ruledSet.has(c)),
    auto_move_to_workbench: toBool(raw.auto_move_to_workbench, DEFAULT_CONFIG.auto_move_to_workbench),
    attachment_bucket: bucket === 'flat' || bucket === 'month' ? bucket : DEFAULT_CONFIG.attachment_bucket,
    daily_ai_log: toBool(raw.daily_ai_log, DEFAULT_CONFIG.daily_ai_log),
    summary_max_chars: toInt(raw.summary_max_chars, DEFAULT_CONFIG.summary_max_chars, 20),
    related_max: toInt(raw.related_max, DEFAULT_CONFIG.related_max, 1),
    rss_days: toInt(raw.rss_days, DEFAULT_CONFIG.rss_days, 1),
    rss_max_select: toInt(raw.rss_max_select, DEFAULT_CONFIG.rss_max_select, 1),
    video_auto_screenshots: toBool(raw.video_auto_screenshots, DEFAULT_CONFIG.video_auto_screenshots),
    video_max_screenshots: toInt(raw.video_max_screenshots, DEFAULT_CONFIG.video_max_screenshots, 1),
    note_style: noteStyle,
    note_style_name: NOTE_STYLE_GUIDES[noteStyle].name,
    note_style_guide: NOTE_STYLE_GUIDES[noteStyle].guide,
  };
  return _configCache;
}

// 不参与知识检索的目录（backlinks 仍会扫描它们）
const getContentExclude = () => {
  const cfg = loadConfig();
  return ['Assets/System/', cfg.attachments_folder + '/'];
};

// ---------- 文件与 frontmatter ----------
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue; // .obsidian, .trash, .git
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

const rel = (full) => path.relative(VAULT, full).split(path.sep).join('/');

function unquote(s) {
  s = s.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  return s;
}

function parseInlineArray(s) {
  const inner = s.trim().slice(1, -1);
  const items = [];
  let cur = '', quote = null, depth = 0;
  for (const ch of inner) {
    if (quote) { if (ch === quote) quote = null; cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '[') depth++;
    if (ch === ']') depth--;
    if (ch === ',' && depth === 0) { items.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) items.push(cur);
  return items.map(unquote).filter((x) => x !== '');
}

function parseValue(raw) {
  const v = raw.trim();
  if (v === '') return '';
  if (v.startsWith('[') && v.endsWith(']') && !v.startsWith('[[')) return parseInlineArray(v);
  return unquote(v);
}

// 只支持本项目用到的 YAML 子集：标量、行内数组、块数组、一层嵌套对象
function parseFrontmatter(text) {
  if (!text.startsWith('---')) return { data: null, body: text };
  const end = text.indexOf('\n---', 3);
  if (end === -1) return { data: null, body: text };
  const yaml = text.slice(text.indexOf('\n') + 1, end);
  const body = text.slice(text.indexOf('\n', end + 1) + 1);
  const data = {};
  let lastKey = null;
  for (const line of yaml.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const listItem = line.match(/^\s+-\s+(.*)$/) || line.match(/^-\s+(.*)$/);
    if (listItem && lastKey) {
      if (!Array.isArray(data[lastKey])) data[lastKey] = [];
      data[lastKey].push(unquote(listItem[1]));
      continue;
    }
    const nested = line.match(/^\s+([\w-]+):\s*(.*)$/);
    if (nested && lastKey) {
      if (typeof data[lastKey] !== 'object' || Array.isArray(data[lastKey])) data[lastKey] = {};
      data[lastKey][nested[1]] = parseValue(nested[2]);
      continue;
    }
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) { lastKey = kv[1]; data[lastKey] = parseValue(kv[2]); }
  }
  return { data, body };
}

const asArray = (v) => (Array.isArray(v) ? v : v ? [v] : []);

function inlineTags(body) {
  const tags = new Set();
  const cleaned = body.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
  for (const m of cleaned.matchAll(/(?:^|\s)#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu)) tags.add(m[1]);
  return [...tags];
}

function loadNote(full) {
  const text = fs.readFileSync(full, 'utf8');
  const { data, body } = parseFrontmatter(text);
  const fm = data || {};
  const fmTags = asArray(fm.tags).map((t) => String(t).replace(/^#/, ''));
  return {
    path: rel(full),
    name: path.basename(full, '.md'),
    hasFrontmatter: data !== null,
    fm,
    tags: [...new Set([...fmTags, ...inlineTags(body)])],
    body,
  };
}

let _all;
function allNotes() {
  if (!_all) _all = walk(VAULT).map(loadNote);
  return _all;
}
const contentNotes = () => {
  const cfg = loadConfig();
  const exclude = getContentExclude();
  return allNotes().filter((n) => !exclude.some((p) => n.path.startsWith(p)) && n.path !== cfg.home_path);
};

function findNote(ref) {
  if (!ref) fail('缺少文件参数');
  const norm = ref.replace(/\\/g, '/').replace(/^vault\//, '').replace(/\.md$/, '');
  const abs = path.resolve(ref);
  const byAbs = allNotes().find((n) => path.join(VAULT, n.path) === abs || path.join(VAULT, n.path) === abs + '.md');
  return byAbs
    || allNotes().find((n) => n.path.replace(/\.md$/, '') === norm)
    || allNotes().find((n) => n.name === path.basename(norm))
    || fail(`找不到笔记: ${ref}`);
}

function summaryOf(n) {
  const { fm } = n;
  return {
    path: n.path, name: n.name,
    type: fm.type || '', origin: fm.origin || '', status: fm.status || '',
    tags: n.tags, summary: fm.summary || '', source: fm.source || '',
  };
}

// ---------- 分词与相似度 ----------
const STOP = new Set('the a an and or of to in on for is are was be with that this it as at by from you your we our can will not but have has had what how why which when'.split(' '));
// 高频但没有主题区分度的中文二元组
const CJK_STOP = new Set('一个 一些 一种 可以 所有 不是 我们 你们 他们 这个 那个 这些 那些 就是 没有 什么 因为 所以 如果 但是 而且 然后 已经 这样 那样 还是 自己 时候 进行 通过 需要 容易 不要 以后 今天 更多 非常 比较 其实 只是 或者 还有 之后 之前 现在 时间 问题 东西 怎么 为什么 这么 那么 一下 起来 出来 知道 觉得 用另'.split(' '));

function tokenize(text) {
  const out = [];
  const lower = text.toLowerCase()
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[\[([^\]|#]+)[^\]]*\]\]/g, ' $1 ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  for (const w of lower.match(/[a-z][a-z0-9+#.-]{1,}/g) || []) {
    const t = w.replace(/[.-]+$/, '');
    if (t.length > 1 && !STOP.has(t)) out.push(t);
  }
  // 中文：连续汉字切成二元组
  for (const run of lower.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) || []) {
    if (run.length === 1) continue;
    for (let i = 0; i < run.length - 1; i++) {
      const g = run.slice(i, i + 2);
      if (!CJK_STOP.has(g)) out.push(g);
    }
  }
  return out;
}

function features(n) {
  const tf = new Map();
  const add = (tokens, w) => { for (const t of tokens) tf.set(t, (tf.get(t) || 0) + w); };
  add(tokenize(n.name), 3);
  add(tokenize(String(n.fm.summary || '')), 2);
  add(n.tags.flatMap((t) => t.split('/').filter((s) => s !== 'topic')).flatMap(tokenize), 3);
  add(tokenize(n.body.slice(0, 4000)), 1);
  return tf;
}

function buildTfidf(notes) {
  const tfs = notes.map(features);
  const df = new Map();
  for (const tf of tfs) for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const N = notes.length;
  return tfs.map((tf) => {
    const vec = new Map();
    let norm = 0;
    for (const [t, c] of tf) {
      const w = (1 + Math.log(c)) * Math.log(1 + N / (df.get(t) || 1));
      vec.set(t, w); norm += w * w;
    }
    return { vec, norm: Math.sqrt(norm) || 1 };
  });
}

function cosine(a, b) {
  let dot = 0;
  const shared = [];
  const [small, big] = a.vec.size < b.vec.size ? [a, b] : [b, a];
  for (const [t, w] of small.vec) {
    const w2 = big.vec.get(t);
    if (w2) { dot += w * w2; shared.push([t, w * w2]); }
  }
  shared.sort((x, y) => y[1] - x[1]);
  return { score: dot / (a.norm * b.norm), shared: shared.slice(0, 6).map((s) => s[0]) };
}

function bigramJaccard(a, b) {
  const grams = (s) => { const g = new Set(); const t = s.toLowerCase().replace(/\s+/g, ''); for (let i = 0; i < t.length - 1; i++) g.add(t.slice(i, i + 2)); return g; };
  const A = grams(a), B = grams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter);
}

function normUrl(u) {
  if (!u || !/^https?:\/\//i.test(u)) return '';
  try {
    const url = new URL(u);
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|spm|from|share|ref)/i.test(k)) url.searchParams.delete(k);
    return (url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/$/, '') + (url.search || '')).toLowerCase();
  } catch { return ''; }
}

// ---------- 命令 ----------
function cmdConfig() {
  return {
    configPath: 'Assets/System/Config.md',
    exists: fs.existsSync(path.join(VAULT, 'Assets', 'System', 'Config.md')),
    ...loadConfig(),
  };
}

function parseUnclassifiedBookmarks(bookmarksRelPath) {
  const full = path.join(VAULT, bookmarksRelPath);
  if (!fs.existsSync(full)) return { file: bookmarksRelPath, count: 0, categories: [], items: [] };
  const raw = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
  const body = raw.replace(/^---\n[\s\S]*?\n---\n?/, '');
  let curCat = '待分类';
  const categories = [];
  const items = [];
  for (const line of body.split('\n')) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      curCat = h[1].trim() || '待分类';
      if (curCat !== '待分类' && curCat !== '未分类' && !categories.includes(curCat)) {
        categories.push(curCat);
      }
      continue;
    }
    if (curCat !== '待分类' && curCat !== '未分类') continue;
    const m = line.match(/^-\s+\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)(.*)$/i);
    if (!m) continue;
    let rest = (m[3] || '').trim().replace(/\s*<!--\s*bm:[^>]+?\s*-->\s*$/i, '').trim();
    let added = '';
    const dm = rest.match(/`(\d{4}-\d{2}-\d{2})`\s*$/);
    if (dm) {
      added = dm[1];
      rest = rest.slice(0, dm.index).trim();
    }
    const note = rest.replace(/^(?:—|--|-|:|：)\s*/, '').trim();
    items.push({ title: m[1].trim(), url: m[2].trim(), note, added });
  }
  return { file: bookmarksRelPath, count: items.length, categories, items };
}

function cmdPending() {
  const cfg = loadConfig();
  const notes = allNotes();
  const inFolder = (n, f) => n.path.startsWith(f + '/');
  const s = (n) => String(n.fm.status || '');
  return {
    vault: VAULT,
    triage: notes.filter((n) => inFolder(n, cfg.inbox_folder) && (!n.hasFrontmatter || s(n) === 'inbox' || !s(n)) && (!n.fm.summary || !n.fm.ai_recommend)).map(summaryOf),
    moveToWorkbench: notes.filter((n) => inFolder(n, cfg.inbox_folder) && s(n) === 'learning').map(summaryOf),
    ready: notes.filter((n) => (inFolder(n, cfg.inbox_folder) || inFolder(n, cfg.workbench_folder)) && s(n) === 'ready').map(summaryOf),
    unclassifiedBookmarks: parseUnclassifiedBookmarks(cfg.bookmarks_file),
    waitingForUser: {
      inboxDecided: notes.filter((n) => inFolder(n, cfg.inbox_folder) && s(n) === 'inbox' && n.fm.summary && n.fm.ai_recommend).length,
      learning: notes.filter((n) => inFolder(n, cfg.workbench_folder) && s(n) === 'learning').length,
      draft: notes.filter((n) => inFolder(n, cfg.workbench_folder) && (s(n) === 'draft' || !n.hasFrontmatter)).length,
    },
    misplaced: notes.filter((n) => inFolder(n, cfg.notes_folder) && s(n) && s(n) !== 'filed').map((n) => ({ path: n.path, status: s(n) })),
  };
}

function cmdIndex(folder) {
  const notes = folder ? allNotes().filter((n) => n.path.startsWith(folder.replace(/\/$/, '') + '/')) : contentNotes();
  return notes.map(summaryOf);
}

function cmdTaxonomy() {
  const file = path.join(VAULT, 'Assets', 'System', 'Taxonomy.md');
  if (!fs.existsSync(file)) return [];
  const tags = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*-\s+`([^`]+)`\s*(?:[—–-]\s*(.*))?$/);
    if (m) tags.push({ tag: m[1], description: (m[2] || '').trim() });
  }
  return tags;
}

function cmdTags() {
  const legal = new Set(cmdTaxonomy().map((t) => t.tag));
  const count = new Map();
  const where = new Map();
  for (const n of contentNotes()) {
    if (n.fm.type === 'daily') continue;
    for (const t of n.tags) {
      count.set(t, (count.get(t) || 0) + 1);
      if (!where.has(t)) where.set(t, []);
      where.get(t).push(n.path);
    }
  }
  const usage = [...count].sort((a, b) => b[1] - a[1]).map(([tag, c]) => ({ tag, count: c, legal: legal.has(tag) }));
  return {
    usage,
    unknown: usage.filter((u) => !u.legal).map((u) => ({ ...u, files: where.get(u.tag) })),
    unused: [...legal].filter((t) => !count.has(t)),
  };
}

function cmdRelated(ref) {
  const target = findNote(ref);
  const pool = contentNotes().filter((n) => n.fm.type !== 'daily');
  if (!pool.some((n) => n.path === target.path)) pool.push(target);
  const vecs = buildTfidf(pool);
  const ti = pool.findIndex((n) => n.path === target.path);
  const notesPrefix = loadConfig().notes_folder + '/';
  // 候选只取已入库的 Notes：related 只应该链接到正式笔记
  const results = pool
    .map((n, i) => {
      if (i === ti || !n.path.startsWith(notesPrefix)) return null;
      const { score, shared } = cosine(vecs[ti], vecs[i]);
      const sharedTags = n.tags.filter((t) => target.tags.includes(t));
      return { ...summaryOf(n), score: +(score + 0.05 * sharedTags.length).toFixed(4), sharedTerms: shared, sharedTags };
    })
    .filter((r) => r && r.score > 0.02)
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP);
  return { target: summaryOf(target), candidates: results };
}

function cmdDuplicates(ref) {
  const target = findNote(ref);
  const pool = contentNotes().filter((n) => n.fm.type !== 'daily');
  if (!pool.some((n) => n.path === target.path)) pool.push(target);
  const vecs = buildTfidf(pool);
  const ti = pool.findIndex((n) => n.path === target.path);
  const url = normUrl(String(target.fm.source || ''));
  const out = [];
  pool.forEach((n, i) => {
    if (i === ti) return;
    const reasons = [];
    if (url && normUrl(String(n.fm.source || '')) === url) reasons.push('same-url');
    const titleSim = bigramJaccard(target.name, n.name);
    if (titleSim >= 0.6) reasons.push(`similar-title:${titleSim.toFixed(2)}`);
    const { score } = cosine(vecs[ti], vecs[i]);
    if (score >= 0.6) reasons.push(`similar-content:${score.toFixed(2)}`);
    if (reasons.length) out.push({ ...summaryOf(n), reasons });
  });
  return { target: summaryOf(target), duplicates: out };
}

function cmdBacklinks(ref) {
  const target = findNote(ref);
  const targetNoExt = target.path.replace(/\.md$/, '');
  const out = [];
  for (const n of allNotes()) {
    if (n.path === target.path) continue;
    const text = fs.readFileSync(path.join(VAULT, n.path), 'utf8');
    const hits = [];
    for (const m of text.matchAll(/!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
      const link = m[1].trim().replace(/\.md$/, '');
      if (link === target.name || link === targetNoExt || targetNoExt.endsWith('/' + link)) hits.push(m[0]);
    }
    if (hits.length) out.push({ path: n.path, links: hits });
  }
  const sameName = allNotes().filter((n) => n.name === target.name && n.path !== target.path).map((n) => n.path);
  return { target: target.path, backlinks: out, nameConflicts: sameName };
}

function cmdCliCheck() {
  // 1. Obsidian 进程不在：CLI 依赖运行中的 Obsidian，直接回退文件模式
  const tasks = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Obsidian.exe', '/NH'], { encoding: 'utf8' });
  if (!/Obsidian\.exe/i.test(tasks.stdout || '')) {
    return { mode: 'file', reason: 'Obsidian 没在运行' };
  }
  // 2. 确认 CLI 实际操作的就是这个 Vault（vault=<name> 必须放在第一个参数，否则会被忽略并落到当前聚焦的库）
  const name = path.basename(VAULT);
  const res = spawnSync('obsidian', [`vault=${name}`, 'vault'], { encoding: 'utf8', shell: true, timeout: 15000 });
  const out = (res.stdout || '') + (res.stderr || '');
  const m = out.match(/^path\t(.+)$/m);
  const actual = m ? path.resolve(m[1].trim()) : '';
  if (actual && actual.toLowerCase() === VAULT.toLowerCase()) {
    return { mode: 'cli', vaultName: name, path: actual };
  }
  return {
    mode: 'file',
    reason: actual ? `Obsidian 当前打开的是别的库（${actual}），Weave 的库没打开` : `无法确认 CLI 的目标库：${out.trim().slice(0, 200)}`,
  };
}

function isInsideGitRepo(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return false;
  if (fs.existsSync(path.join(dirPath, '.git'))) return true;
  const res = spawnSync('git', ['-C', dirPath, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
  return res.status === 0 && (res.stdout || '').trim() === 'true';
}

function getNewestMtime(dirPath) {
  let newest = 0;
  if (!fs.existsSync(dirPath)) return newest;
  for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, ent.name);
    if (ent.isDirectory()) {
      newest = Math.max(newest, getNewestMtime(full));
    } else {
      try {
        newest = Math.max(newest, fs.statSync(full).mtimeMs);
      } catch {
        // ignore stat errors
      }
    }
  }
  return newest;
}

function checkLocalPluginDrift(vaultExists) {
  if (!vaultExists) return { pluginNeedsDeploy: false, pluginReason: 'vault-missing' };
  const srcDir = path.join(repoRoot, 'packages', 'obsidian-plugin');
  const dstDir = path.join(VAULT, '.obsidian', 'plugins', 'weave-workspace');
  if (!fs.existsSync(srcDir)) return { pluginNeedsDeploy: false, pluginReason: 'no-source' };

  const dstMain = path.join(dstDir, 'main.js');
  const dstManifest = path.join(dstDir, 'manifest.json');
  const dstStyles = path.join(dstDir, 'styles.css');
  if (!fs.existsSync(dstMain) || !fs.existsSync(dstManifest) || !fs.existsSync(dstStyles)) {
    return { pluginNeedsDeploy: true, pluginReason: 'not-deployed' };
  }

  for (const name of ['manifest.json', 'styles.css']) {
    const a = fs.readFileSync(path.join(srcDir, name));
    const b = fs.readFileSync(path.join(dstDir, name));
    if (!a.equals(b)) return { pluginNeedsDeploy: true, pluginReason: `${name}-differs` };
  }

  const srcBuiltMain = path.join(srcDir, 'main.js');
  if (fs.existsSync(srcBuiltMain)) {
    const a = fs.readFileSync(srcBuiltMain);
    const b = fs.readFileSync(dstMain);
    if (!a.equals(b)) return { pluginNeedsDeploy: true, pluginReason: 'bundle-differs' };
  }

  const deployedMtime = fs.statSync(dstMain).mtimeMs;
  const newestSrcMtime = getNewestMtime(path.join(srcDir, 'src'));
  if (newestSrcMtime > deployedMtime + 1500) {
    return { pluginNeedsDeploy: true, pluginReason: 'source-newer' };
  }

  return { pluginNeedsDeploy: false, pluginReason: 'up-to-date' };
}

function readUpdateCache() {
  try {
    if (!fs.existsSync(UPDATE_CACHE_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(UPDATE_CACHE_FILE, 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function writeUpdateCache(data) {
  try {
    fs.mkdirSync(path.dirname(UPDATE_CACHE_FILE), { recursive: true });
    fs.writeFileSync(UPDATE_CACHE_FILE, JSON.stringify(data, null, 2) + '\n', 'utf8');
  } catch {
    // ignore cache write failure
  }
}

function checkUpdateStatus({ forceRemote = false, skipRemote = false } = {}) {
  const vaultExists = Boolean(VAULT && fs.existsSync(VAULT));
  const localPlugin = checkLocalPluginDrift(vaultExists);

  const headRes = spawnSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 2000 });
  const localHead = headRes.status === 0 ? headRes.stdout.trim() : '';
  const remoteUrlRes = spawnSync('git', ['-C', repoRoot, 'remote', 'get-url', 'origin'], {
    encoding: 'utf8',
    timeout: 2000,
  });
  const hasRemote = remoteUrlRes.status === 0 && Boolean(remoteUrlRes.stdout.trim());

  let remoteBehind = 0;
  let remoteLatestSummary = '';
  let remoteCheckedAt = '';
  let fromCache = false;
  let remoteOffline = false;

  if (hasRemote && localHead && !skipRemote) {
    const cache = readUpdateCache();
    const cacheFresh =
      !forceRemote &&
      cache &&
      cache.repoRoot === repoRoot &&
      cache.localHead === localHead &&
      typeof cache.checkedAtMs === 'number' &&
      Date.now() - cache.checkedAtMs < UPDATE_CACHE_TTL_MS;

    if (cacheFresh) {
      remoteBehind = Number(cache.remoteBehind || 0);
      remoteLatestSummary = String(cache.remoteLatestSummary || '');
      remoteCheckedAt = String(cache.checkedAt || '');
      fromCache = true;
    } else {
      const fetchRes = spawnSync('git', ['-C', repoRoot, 'fetch', 'origin', '--quiet'], {
        encoding: 'utf8',
        timeout: 3500,
      });
      if (fetchRes.status === 0) {
        const upRes = spawnSync(
          'git',
          ['-C', repoRoot, 'rev-parse', '--abbrev-ref', '@{u}'],
          { encoding: 'utf8', timeout: 2000 },
        );
        const upstream = upRes.status === 0 && upRes.stdout.trim() ? upRes.stdout.trim() : 'origin/main';
        const cntRes = spawnSync(
          'git',
          ['-C', repoRoot, 'rev-list', '--count', `HEAD..${upstream}`],
          { encoding: 'utf8', timeout: 2000 },
        );
        if (cntRes.status === 0) {
          remoteBehind = Number(cntRes.stdout.trim()) || 0;
          if (remoteBehind > 0) {
            const logRes = spawnSync(
              'git',
              ['-C', repoRoot, 'log', '-1', '--format=%h %s', upstream],
              { encoding: 'utf8', timeout: 2000 },
            );
            if (logRes.status === 0) remoteLatestSummary = logRes.stdout.trim();
          }
        }
        const now = new Date();
        remoteCheckedAt = now.toISOString();
        writeUpdateCache({
          repoRoot,
          localHead,
          remoteBehind,
          remoteLatestSummary,
          checkedAt: remoteCheckedAt,
          checkedAtMs: now.getTime(),
        });
      } else {
        remoteOffline = true;
      }
    }
  }

  const hasUpdate = remoteBehind > 0 || localPlugin.pluginNeedsDeploy;
  return {
    hasUpdate,
    remoteBehind,
    remoteLatestSummary,
    remoteCheckedAt,
    fromCache,
    remoteOffline,
    pluginNeedsDeploy: localPlugin.pluginNeedsDeploy,
    pluginReason: localPlugin.pluginReason,
    updateCommand: remoteBehind > 0
      ? 'node scripts/bootstrap.mjs --update'
      : localPlugin.pluginNeedsDeploy
        ? 'node scripts/bootstrap.mjs --skip-install'
        : '',
  };
}

function readRecentLogs(maxEntries = 5, maxItemsPerEntry = 5) {
  if (!VAULT || !fs.existsSync(VAULT)) return [];
  const cfg = loadConfig();
  const logsDir = path.join(VAULT, ...cfg.logs_folder.split('/'));
  if (!fs.existsSync(logsDir)) return [];

  const files = fs
    .readdirSync(logsDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort()
    .reverse();

  const entries = [];
  for (const file of files) {
    const date = file.slice(0, 10);
    const lines = fs.readFileSync(path.join(logsDir, file), 'utf8').split(/\r?\n/);
    const dayEntries = [];
    let current = null;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      const hm = line.match(/^##\s+(\d{2}:\d{2})\s+(.+)$/);
      if (hm) {
        current = { date, time: hm[1], action: hm[2].trim(), items: [] };
        dayEntries.push(current);
        continue;
      }
      if (current && line.startsWith('- ')) {
        current.items.push(line.slice(2).trim());
      }
    }
    // 同一天里最新的操作排在最前面
    for (let i = dayEntries.length - 1; i >= 0; i--) {
      const e = dayEntries[i];
      entries.push({
        date: e.date,
        time: e.time,
        action: e.action,
        itemCount: e.items.length,
        items: e.items.slice(0, maxItemsPerEntry),
      });
      if (entries.length >= maxEntries) return entries;
    }
  }
  return entries;
}

function cmdWhere() {
  const exists = Boolean(VAULT && fs.existsSync(VAULT));
  const hasConfigNote = exists && fs.existsSync(path.join(VAULT, 'Assets', 'System', 'Config.md'));
  const hasPreferences = exists && fs.existsSync(path.join(VAULT, 'Assets', 'System', 'Memory', 'preferences.md'));
  const hasTaxonomy = exists && fs.existsSync(path.join(VAULT, 'Assets', 'System', 'Taxonomy.md'));
  const isGitRepo = isInsideGitRepo(VAULT);
  const needsSetup = !binding.configured || !exists;
  const update = checkUpdateStatus({
    forceRemote: Boolean(flags.force),
    skipRemote: Boolean(flags['no-update-check']),
  });
  const recentLogs = exists ? readRecentLogs(5, 5) : [];
  return {
    configured: binding.configured,
    source: binding.source,
    vaultPath: VAULT,
    vaultName: VAULT ? path.basename(VAULT) : '',
    exists,
    isGitRepo,
    hasConfigNote,
    hasPreferences,
    hasTaxonomy,
    needsSetup,
    configFile: USER_CONFIG_FILE,
    repoPath: repoRoot,
    update,
    recentLogs,
  };
}

function cmdUpdateCheck() {
  return checkUpdateStatus({ forceRemote: true, skipRemote: false });
}

const VAULT_GITIGNORE = `# Obsidian per-device state & plugins (binaries, API keys, certs)
.obsidian/workspace.json
.obsidian/workspace-mobile.json
.obsidian/cache
.obsidian/plugins/
.trash/

# OS
.DS_Store
Thumbs.db
`;

function cmdSetup() {
  const rawTarget = String(flags.vault || rest[0] || '').trim();
  if (!rawTarget) fail('请提供笔记库路径：node scripts/vault-index.mjs setup --vault "<路径>" [--create] [--init-git]');
  const target = path.resolve(rawTarget);

  if (!fs.existsSync(target)) {
    if (flags.create) {
      fs.mkdirSync(target, { recursive: true });
    } else {
      fail(`目标目录不存在: ${target}（如要新建空库请加 --create）`);
    }
  }

  if (flags.create) {
    for (const rel of [
      'Home',
      'Workbench',
      'Notes/AI',
      'Notes/Dev',
      'Notes/Life',
      'Notes/Photography',
      'Notes/Projects',
      'Notes/Tools',
      'Assets/Inbox',
      'Assets/Plans',
      'Assets/Clips',
      'Assets/MindMaps',
      'Assets/Attachments/PDF',
      'Assets/System/Logs',
      'Assets/System/Merged',
      'Assets/System/Memory',
      'Assets/System/Templates',
    ]) {
      fs.mkdirSync(path.join(target, rel), { recursive: true });
    }
  }

  let gitInitialized = false;
  if (flags['init-git']) {
    const giPath = path.join(target, '.gitignore');
    if (!fs.existsSync(giPath)) fs.writeFileSync(giPath, VAULT_GITIGNORE, 'utf8');
    if (!fs.existsSync(path.join(target, '.git'))) {
      const r = spawnSync('git', ['-C', target, 'init'], { encoding: 'utf8' });
      if (r.status === 0) gitInitialized = true;
    }
  }

  const prev = readUserConfig() || {};
  const nextCfg = {
    ...prev,
    vaultPath: target,
    repoPath: repoRoot,
    updatedAt: new Date().toISOString().slice(0, 10),
  };
  fs.mkdirSync(path.dirname(USER_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(USER_CONFIG_FILE, JSON.stringify(nextCfg, null, 2) + '\n', 'utf8');

  binding = { vaultPath: target, source: 'user-config', configured: true };
  VAULT = target;
  return { ...cmdWhere(), saved: true, gitInitialized };
}

function fail(msg) {
  process.stderr.write(`错误: ${msg}\n`);
  process.exit(1);
}

// ---------- 入口 ----------
const bootstrapCommands = {
  where: cmdWhere,
  setup: cmdSetup,
  'update-check': cmdUpdateCheck,
};
const vaultCommands = {
  config: cmdConfig,
  pending: cmdPending,
  index: () => cmdIndex(rest[0]),
  tags: cmdTags,
  taxonomy: cmdTaxonomy,
  related: () => cmdRelated(rest[0]),
  duplicates: () => cmdDuplicates(rest[0]),
  backlinks: () => cmdBacklinks(rest[0]),
  'cli-check': cmdCliCheck,
};
const allCommandNames = [...Object.keys(bootstrapCommands), ...Object.keys(vaultCommands)];

if (!bootstrapCommands[command] && !vaultCommands[command]) {
  process.stdout.write(`用法: node scripts/vault-index.mjs <${allCommandNames.join('|')}> [file|folder] [--top N] [--vault path]\n`);
  process.exit(command ? 1 : 0);
}

let result;
if (bootstrapCommands[command]) {
  result = bootstrapCommands[command]();
} else {
  if (!VAULT || !fs.existsSync(VAULT)) {
    fail(`未找到 Weave 笔记库（${VAULT || '尚未配置'}）。请先运行 node scripts/vault-index.mjs setup --vault "<你的笔记库路径>"`);
  }
  result = vaultCommands[command]();
}
const json = JSON.stringify(result, null, 2);
if (flags.out) fs.writeFileSync(flags.out, json, 'utf8');
else process.stdout.write(json + '\n');
