import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(root, '..', '..');

function resolveVaultRoot() {
  if (process.env.WEAVE_VAULT) return path.resolve(process.env.WEAVE_VAULT);
  if (process.env.PKM_VAULT) return path.resolve(process.env.PKM_VAULT);
  try {
    const cfgPath = path.join(os.homedir(), '.weave', 'config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (cfg && typeof cfg.vaultPath === 'string' && cfg.vaultPath.trim()) {
        return path.resolve(cfg.vaultPath.trim());
      }
    }
  } catch {
    // ignore invalid user config
  }
  if (fs.existsSync(path.join(repoRoot, 'Weave'))) return path.join(repoRoot, 'Weave');
  if (fs.existsSync(path.join(repoRoot, 'vault'))) return path.join(repoRoot, 'vault');
  return path.join(repoRoot, 'Weave');
}

const vaultRoot = resolveVaultRoot();
const vaultName = path.basename(vaultRoot);
const vaultPluginsDir = path.resolve(vaultRoot, '.obsidian', 'plugins', 'weave-workspace');

fs.mkdirSync(vaultPluginsDir, { recursive: true });
for (const file of ['main.js', 'manifest.json', 'styles.css']) {
  const src = path.join(root, file);
  if (!fs.existsSync(src)) {
    throw new Error(`缺少构建产物：${src}，请先运行 npm run build`);
  }
  fs.copyFileSync(src, path.join(vaultPluginsDir, file));
}

console.log(`✔ 已部署到 ${vaultPluginsDir}`);

// 若 Obsidian 正在运行且开启了官方 CLI，自动热重载插件（注意：CLI 失败也可能返回 0，必须校验 stdout）
const noReload = process.argv.includes('--no-reload');
if (!noReload) {
  try {
    const res = spawnSync('obsidian', [`vault=${vaultName}`, 'plugin:reload', 'id=weave-workspace'], {
      encoding: 'utf8',
      timeout: 4000,
    });
    const out = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    if (res.status === 0 && /Reloaded:\s*weave-workspace/i.test(out)) {
      console.log(`✔ 已在 Obsidian（${vaultName}）自动热重载 weave-workspace`);
    } else {
      console.log('ℹ Obsidian 未运行或未开启 CLI，稍后在 Obsidian 按 Ctrl+R 即可加载最新插件。');
    }
  } catch {
    console.log('ℹ 跳过自动热重载，稍后在 Obsidian 按 Ctrl+R 即可加载最新插件。');
  }
}
