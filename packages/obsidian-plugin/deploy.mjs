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

const vaultPluginsDir = path.resolve(resolveVaultRoot(), '.obsidian', 'plugins', 'weave-workspace');

fs.mkdirSync(vaultPluginsDir, { recursive: true });
for (const file of ['main.js', 'manifest.json', 'styles.css']) {
  const src = path.join(root, file);
  if (!fs.existsSync(src)) {
    throw new Error(`缺少构建产物：${src}，请先运行 npm run build`);
  }
  fs.copyFileSync(src, path.join(vaultPluginsDir, file));
}

console.log(`✔ 已部署到 ${vaultPluginsDir}`);
