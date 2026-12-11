import fs from 'node:fs';
import path from 'node:path';

export interface TaxonomyTag {
  tag: string;
  description: string;
}

export interface VaultConfig {
  inbox_folder: string;
  workbench_folder: string;
  notes_folder: string;
  attachments_folder: string;
  clips_folder: string;
  logs_folder: string;
  attachment_bucket: 'month' | 'flat';
  summary_max_chars: number;
  rss_days: number;
  rss_max_select: number;
}

export const DEFAULT_VAULT_CONFIG: VaultConfig = {
  inbox_folder: 'Assets/Inbox',
  workbench_folder: 'Workbench',
  notes_folder: 'Notes',
  attachments_folder: 'Assets/Attachments',
  clips_folder: 'Assets/Attachments/Clips',
  logs_folder: 'Assets/System/Logs',
  attachment_bucket: 'month',
  summary_max_chars: 80,
  rss_days: 7,
  rss_max_select: 5,
};

function normDir(val: string | undefined, fallback: string): string {
  const s = (val || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return s || fallback;
}

function toInt(val: string | undefined, fallback: number, min = 1): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
}

export function loadVaultConfig(vaultDir: string): VaultConfig {
  const file = path.join(vaultDir, 'Assets', 'System', 'Config.md');
  if (!fs.existsSync(file)) return { ...DEFAULT_VAULT_CONFIG };
  const text = fs.readFileSync(file, 'utf8');
  if (!text.startsWith('---')) return { ...DEFAULT_VAULT_CONFIG };
  const end = text.indexOf('\n---', 3);
  if (end === -1) return { ...DEFAULT_VAULT_CONFIG };

  const raw: Record<string, string> = {};
  for (const line of text.slice(text.indexOf('\n') + 1, end).split(/\r?\n/)) {
    const m = line.match(/^([a-zA-Z0-9_]+)\s*:\s*(.+)$/);
    if (!m) continue;
    raw[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }

  const bucket = (raw.attachment_bucket || '').toLowerCase();
  return {
    inbox_folder: normDir(raw.inbox_folder, DEFAULT_VAULT_CONFIG.inbox_folder),
    workbench_folder: normDir(raw.workbench_folder, DEFAULT_VAULT_CONFIG.workbench_folder),
    notes_folder: normDir(raw.notes_folder, DEFAULT_VAULT_CONFIG.notes_folder),
    attachments_folder: normDir(raw.attachments_folder, DEFAULT_VAULT_CONFIG.attachments_folder),
    clips_folder: normDir(raw.clips_folder, DEFAULT_VAULT_CONFIG.clips_folder),
    logs_folder: normDir(raw.logs_folder, DEFAULT_VAULT_CONFIG.logs_folder),
    attachment_bucket: bucket === 'flat' || bucket === 'month' ? bucket : DEFAULT_VAULT_CONFIG.attachment_bucket,
    summary_max_chars: toInt(raw.summary_max_chars, DEFAULT_VAULT_CONFIG.summary_max_chars, 20),
    rss_days: toInt(raw.rss_days, DEFAULT_VAULT_CONFIG.rss_days, 1),
    rss_max_select: toInt(raw.rss_max_select, DEFAULT_VAULT_CONFIG.rss_max_select, 1),
  };
}

export function loadTaxonomy(vaultDir: string): TaxonomyTag[] {
  const file = path.join(vaultDir, 'Assets', 'System', 'Taxonomy.md');
  if (!fs.existsSync(file)) return [];
  const tags: TaxonomyTag[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*-\s+`([^`]+)`\s*(?:[—–-]\s*(.*))?$/);
    if (m) tags.push({ tag: m[1].trim(), description: (m[2] || '').trim() });
  }
  return tags;
}

export function loadPreferences(vaultDir: string): string {
  const file = path.join(vaultDir, 'Assets', 'System', 'Memory', 'preferences.md');
  if (!fs.existsSync(file)) return '';
  return fs.readFileSync(file, 'utf8').trim();
}

export function appendLog(vaultDir: string, date: string, time: string, heading: string, lines: string[]): void {
  if (!lines.length) return;
  const cfg = loadVaultConfig(vaultDir);
  const logDir = path.join(vaultDir, ...cfg.logs_folder.split('/'));
  fs.mkdirSync(logDir, { recursive: true });
  const file = path.join(logDir, `${date}.md`);
  const block = `\n## ${time} ${heading}\n${lines.map((l) => `- ${l}`).join('\n')}\n`;
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, `# AI 日志 ${date}\n${block}`, 'utf8');
  } else {
    fs.appendFileSync(file, block, 'utf8');
  }
}
