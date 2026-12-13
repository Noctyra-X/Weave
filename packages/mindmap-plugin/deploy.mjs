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
  return path.join(repoRoot, 'Weave');
}

const vaultRoot = resolveVaultRoot();
const vaultName = path.basename(vaultRoot);
const vaultPluginsDir = path.resolve(vaultRoot, '.obsidian', 'plugins', 'weave-mindmap');

fs.mkdirSync(vaultPluginsDir, { recursive: true });
for (const file of ['main.js', 'manifest.json', 'styles.css']) {
  const src = path.join(root, file);
  if (!fs.existsSync(src)) {
    throw new Error(`缺少构建产物：${src}，请先运行 npm run build`);
  }
  fs.copyFileSync(src, path.join(vaultPluginsDir, file));
}

console.log(`✔ 已部署到 ${vaultPluginsDir}`);

if (!process.argv.includes('--no-reload')) {
  try {
    const res = spawnSync('obsidian', [`vault=${vaultName}`, 'plugin:reload', 'id=weave-mindmap'], {
      encoding: 'utf8',
      timeout: 4000,
    });
    const out = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    if (res.status === 0 && /Reloaded:\s*weave-mindmap/i.test(out)) {
      console.log(`✔ 已在 Obsidian（${vaultName}）自动热重载 weave-mindmap`);
    } else {
      console.log('ℹ 如已启用插件，可在 Obsidian 按 Ctrl+R 加载；首次使用请先在「第三方插件」中启用 Weave MindMap。');
    }
  } catch {
    console.log('ℹ 跳过自动热重载，稍后在 Obsidian 启用或按 Ctrl+R 即可。');
  }
}
