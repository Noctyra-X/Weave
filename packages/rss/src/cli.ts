#!/usr/bin/env node
// weave-rss CLI：对接 RSS Dashboard 本地数据，支持 Agent 筛选（candidates + import）与无人值守 LLM 筛选（auto）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRssDashboard, refreshFeeds } from './source';
import { buildCandidates, collectVaultSourceUrls, loadSeen, saveSeen } from './filter';
import { appendLog, loadPreferences, loadTaxonomy, loadVaultConfig } from './vault-meta';
import { screenWithLlm } from './screen';
import { ingestCandidate } from './ingest';
import { localDate, pad } from '../../web-clipper/src/lib/filename';
import type { CandidateItem, CandidateSummary, ImportPlan, IngestedItemResult } from './types';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnvFile(file: string): void {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(k in process.env)) process.env[k] = v;
  }
}

loadEnvFile(path.join(pkgRoot, '.env'));

// ---------- 参数解析 ----------
const argv = process.argv.slice(2);
const flags: Record<string, string | boolean> = {};
const positional: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  } else {
    positional.push(a);
  }
}

const command = positional[0];
const repoRoot = path.join(pkgRoot, '..', '..');
function readUserVaultPath(): string {
  try {
    const cfgPath = path.join(os.homedir(), '.weave', 'config.json');
    if (!fs.existsSync(cfgPath)) return '';
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return typeof cfg?.vaultPath === 'string' ? cfg.vaultPath.trim() : '';
  } catch {
    return '';
  }
}
const defaultVaultDir = readUserVaultPath()
  || (fs.existsSync(path.join(repoRoot, 'Weave'))
    ? path.join(repoRoot, 'Weave')
    : fs.existsSync(path.join(repoRoot, 'vault'))
      ? path.join(repoRoot, 'vault')
      : path.join(repoRoot, 'Weave'));
const VAULT = path.resolve(String(flags.vault || process.env.WEAVE_VAULT || process.env.PKM_VAULT || defaultVaultDir));
const VAULT_CFG = loadVaultConfig(VAULT);
const LEGACY_SEEN_PATH = path.join(pkgRoot, 'data', 'seen.json');
function resolveSeenPath(): string {
  if (flags.seen) return path.resolve(String(flags.seen));
  if (fs.existsSync(VAULT)) {
    const vaultSystemDir = path.join(VAULT, 'Assets', 'System');
    const vaultSeenPath = path.join(vaultSystemDir, 'rss-seen.json');
    if (!fs.existsSync(vaultSeenPath) && fs.existsSync(LEGACY_SEEN_PATH)) {
      try {
        fs.mkdirSync(vaultSystemDir, { recursive: true });
        fs.copyFileSync(LEGACY_SEEN_PATH, vaultSeenPath);
      } catch {
        // ignore migration error, will write directly on next save
      }
    }
    return vaultSeenPath;
  }
  return LEGACY_SEEN_PATH;
}
const SEEN_PATH = resolveSeenPath();
const DAYS = Number(flags.days ?? process.env.RSS_MAX_AGE_DAYS ?? VAULT_CFG.rss_days);
const LIMIT = Number(flags.limit ?? 50);
const MAX_SELECT = Number(flags.max ?? process.env.RSS_MAX_SELECT ?? VAULT_CFG.rss_max_select);
const DRY_RUN = Boolean(flags['dry-run']);
const REFRESH = Boolean(flags.refresh);
const FEED_FILTER = typeof flags.feed === 'string' ? flags.feed : undefined;

function toSummary(c: CandidateItem): CandidateSummary {
  return {
    key: c.key,
    feed: c.feed,
    ...(c.folder ? { folder: c.folder } : {}),
    title: c.title,
    link: c.link,
    author: c.author,
    published: c.published,
    snippet: c.snippet,
    ...(c.mediaType ? { mediaType: c.mediaType } : {}),
  };
}

async function gatherCandidates() {
  const dash = loadRssDashboard(VAULT);
  let items = dash.items;
  let refreshErrors: Array<{ feed: string; error: string }> = [];

  if (REFRESH) {
    const res = await refreshFeeds(dash.feeds);
    // 刚拉到的新条目放前面，和本地分片合并去重
    items = [...res.items, ...items];
    refreshErrors = res.errors;
  }

  const vaultUrls = collectVaultSourceUrls(VAULT);
  const seen = loadSeen(SEEN_PATH);
  const { candidates, stats } = buildCandidates(items, dash.states, {
    vaultUrls,
    seen,
    maxAgeDays: DAYS,
    limit: LIMIT,
    feedFilter: FEED_FILTER,
  });

  return { dash, seen, candidates, stats, refreshErrors };
}

async function runImport(plan: ImportPlan, candidates: CandidateItem[], seen: ReturnType<typeof loadSeen>, sourceTag: string) {
  const byKey = new Map(candidates.map((c) => [c.key, c]));
  const legalTags = new Set(loadTaxonomy(VAULT).map((t) => t.tag));
  const now = new Date();
  const date = localDate(now);
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const results: IngestedItemResult[] = [];
  const logLines: string[] = [];

  // 逐条导入（序号 + 秒级错开，防止同一秒内多篇带图文章时间戳撞名）
  for (let i = 0; i < (plan.selected || []).length; i++) {
    const itemPlan = plan.selected[i];
    const cand = byKey.get(itemPlan.key);
    if (!cand) {
      results.push({ key: itemPlan.key, ok: false, error: '候选列表中找不到该 key' });
      continue;
    }
    const itemTime = new Date(now.getTime() + i * 1000);
    const res = await ingestCandidate(cand, itemPlan, {
      vaultDir: VAULT,
      legalTags,
      now: itemTime,
      dryRun: DRY_RUN,
    });
    results.push(res);
    if (res.ok && !DRY_RUN) {
      seen.items[cand.key] = {
        url: cand.link,
        title: res.title,
        decision: 'imported',
        at: now.toISOString(),
      };
      const tagStr = (itemPlan.tags || []).filter((t) => legalTags.has(t)).join(', ');
      logLines.push(`[[${path.basename(res.path!, '.md')}]]（${cand.feed}${tagStr ? `，${tagStr}` : ''}，${res.sourceMethod}）`);
    }
  }

  let skippedCount = 0;
  for (const s of plan.skipped || []) {
    const key = typeof s === 'string' ? s : s.key;
    const reason = typeof s === 'string' ? undefined : s.reason;
    const cand = byKey.get(key);
    if (!cand) continue;
    skippedCount++;
    if (!DRY_RUN) {
      seen.items[cand.key] = {
        url: cand.link,
        title: cand.title,
        decision: 'skipped',
        at: now.toISOString(),
        reason,
      };
    }
  }

  if (!DRY_RUN) {
    saveSeen(SEEN_PATH, seen);
    if (logLines.length) appendLog(VAULT, date, time, sourceTag, logLines);
  }

  return { dryRun: DRY_RUN, imported: results, skippedCount };
}

async function main() {
  if (!command || command === 'help' || command === '--help') {
    console.log(
      [
        '用法: node dist/cli.mjs <candidates|import|auto|mark-seen> [选项]',
        '  candidates [--days 7] [--limit 50] [--feed 名称] [--refresh]  列出未筛过的 RSS 候选（JSON）',
        '  import --plan <plan.json> [--days 30] [--dry-run]             按筛选计划本地化写入 Inbox',
        '  auto [--days 7] [--max 5] [--feed 名称] [--refresh] [--dry-run] 使用 .env 里的 LLM 自动筛选并写入 Inbox',
        '  mark-seen --keys k1,k2                                        手动标记为已筛过',
      ].join('\n'),
    );
    return;
  }

  if (command === 'candidates') {
    const { dash, candidates, stats, refreshErrors } = await gatherCandidates();
    console.log(
      JSON.stringify(
        {
          vault: VAULT,
          feeds: dash.feeds.map((f) => ({ title: f.title, folder: f.folder || '', url: f.url })),
          stats,
          ...(refreshErrors.length ? { refreshErrors } : {}),
          candidates: candidates.map(toSummary),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'import') {
    const planFile = typeof flags.plan === 'string' ? flags.plan : '';
    if (!planFile || !fs.existsSync(planFile)) {
      throw new Error('请提供有效的 --plan <json 文件路径>');
    }
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8')) as ImportPlan;
    // import 时放宽时间窗与条数，避免候选刚好跨天找不到 key
    const dash = loadRssDashboard(VAULT);
    let items = dash.items;
    if (REFRESH) items = [...(await refreshFeeds(dash.feeds)).items, ...items];
    const vaultUrls = collectVaultSourceUrls(VAULT);
    const seen = loadSeen(SEEN_PATH);
    const { candidates } = buildCandidates(items, dash.states, {
      vaultUrls,
      seen,
      maxAgeDays: flags.days ? Number(flags.days) : 0,
      limit: 500,
    });
    const out = await runImport(plan, candidates, seen, 'weave-rss');
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (command === 'auto') {
    const { candidates, stats, refreshErrors, seen } = await gatherCandidates();
    if (!candidates.length) {
      console.log(JSON.stringify({ dryRun: DRY_RUN, stats, refreshErrors, message: '没有新的未读候选文章', imported: [], skippedCount: 0 }, null, 2));
      return;
    }
    const prefs = loadPreferences(VAULT);
    const taxonomy = loadTaxonomy(VAULT);
    const plan = await screenWithLlm(candidates.map(toSummary), prefs, taxonomy, {
      baseUrl: process.env.LLM_BASE_URL || '',
      apiKey: process.env.LLM_API_KEY || '',
      model: process.env.LLM_MODEL || '',
      minScore: Number(flags['min-score'] ?? process.env.LLM_MIN_SCORE ?? 4),
      maxSelect: MAX_SELECT,
    });
    const out = await runImport(plan, candidates, seen, 'weave-rss (auto)');
    console.log(JSON.stringify({ ...out, stats, ...(refreshErrors.length ? { refreshErrors } : {}), plan }, null, 2));
    return;
  }

  if (command === 'mark-seen') {
    const rawKeys = typeof flags.keys === 'string' ? flags.keys.split(',').map((k) => k.trim()).filter(Boolean) : [];
    if (!rawKeys.length) throw new Error('请提供 --keys k1,k2');
    const seen = loadSeen(SEEN_PATH);
    const now = new Date().toISOString();
    for (const k of rawKeys) {
      seen.items[k] = { url: '', decision: 'skipped', at: now, reason: 'manual' };
    }
    saveSeen(SEEN_PATH, seen);
    console.log(JSON.stringify({ marked: rawKeys.length }, null, 2));
    return;
  }

  throw new Error(`未知命令：${command}`);
}

main().catch((e) => {
  process.stderr.write(`错误: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
