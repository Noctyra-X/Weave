#!/usr/bin/env node
/**
 * Weave（思纬）一键装机 / 多机衔接脚本
 *
 * 用法：
 *   node scripts/bootstrap.mjs --vault "C:\Users\<你>\Desktop\Weave"
 *   node scripts/bootstrap.mjs                  # 若已绑定 ~/.weave/config.json 则沿用现有路径
 *   node scripts/bootstrap.mjs --skip-install   # 跳过 npm ci，仅重新构建与部署
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(__filename), '..');
const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

const args = process.argv.slice(2);
let vaultArg = '';
let skipInstall = false;
let createVault = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--vault' && args[i + 1]) {
    vaultArg = args[++i];
  } else if (a === '--skip-install') {
    skipInstall = true;
  } else if (a === '--create') {
    createVault = true;
  } else if (a === '-h' || a === '--help') {
    console.log(`Weave 一键装机脚本

用法：
  node scripts/bootstrap.mjs [--vault <笔记库路径>] [--create] [--skip-install]

选项：
  --vault <路径>   绑定本地 Obsidian 笔记库路径到 ~/.weave/config.json
  --create         若目标笔记库目录尚不存在，自动创建基础目录与模板
  --skip-install   跳过 npm 依赖安装，仅执行构建与插件部署`);
    process.exit(0);
  }
}

function run(cmd, cmdArgs, cwd) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd,
    stdio: 'inherit',
    shell: isWin && cmd.endsWith('.cmd'),
  });
  if (res.status !== 0) {
    throw new Error(`命令执行失败：${cmd} ${cmdArgs.join(' ')}（退出码 ${res.status}）`);
  }
}

function readConfiguredVault() {
  try {
    const cfgPath = path.join(os.homedir(), '.weave', 'config.json');
    if (!fs.existsSync(cfgPath)) return '';
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return typeof cfg?.vaultPath === 'string' ? cfg.vaultPath.trim() : '';
  } catch {
    return '';
  }
}

function main() {
  console.log('=== Weave（思纬）多机环境初始化 ===\n');

  // 1. 绑定 Vault 路径（若传入 --vault）
  if (vaultArg) {
    const setupArgs = [path.join(repoRoot, 'scripts', 'vault-index.mjs'), 'setup', '--vault', vaultArg];
    if (createVault) setupArgs.push('--create');
    console.log(`[1/4] 绑定笔记库路径：${vaultArg}`);
    const out = execFileSync(process.execPath, setupArgs, { cwd: repoRoot, encoding: 'utf8' });
    console.log(out.trim());
  } else {
    const existing = readConfiguredVault();
    if (existing) {
      console.log(`[1/4] 沿用已绑定笔记库：${existing}`);
    } else {
      console.log('[1/4] 暂未绑定笔记库（稍后可运行 /weave-setup 或 node scripts/vault-index.mjs setup --vault "<路径>"）');
    }
  }

  const resolvedVault = vaultArg ? path.resolve(vaultArg) : readConfiguredVault();
  const vaultReady = Boolean(resolvedVault && fs.existsSync(resolvedVault));

  // 2. 构建 Obsidian 插件并部署到 Vault
  const pluginDir = path.join(repoRoot, 'packages', 'obsidian-plugin');
  console.log('\n[2/4] 安装并构建 Obsidian 插件（weave-workspace）...');
  if (!skipInstall) {
    run(npmCmd, [fs.existsSync(path.join(pluginDir, 'package-lock.json')) ? 'ci' : 'install'], pluginDir);
  }
  run(npmCmd, ['run', 'build'], pluginDir);
  if (vaultReady) {
    run(process.execPath, ['deploy.mjs'], pluginDir);
  } else {
    console.log('ℹ 尚未检测到本地笔记库目录，已跳过自动部署；同步笔记库后在 packages/obsidian-plugin 下运行 npm run deploy 即可。');
  }

  // 3. 构建 RSS 工具
  const rssDir = path.join(repoRoot, 'packages', 'rss');
  console.log('\n[3/4] 安装并构建 RSS 筛选工具...');
  if (!skipInstall) {
    run(npmCmd, [fs.existsSync(path.join(rssDir, 'package-lock.json')) ? 'ci' : 'install'], rssDir);
  }
  run(npmCmd, ['run', 'build'], rssDir);

  // 4. 构建浏览器剪藏扩展
  const clipperDir = path.join(repoRoot, 'packages', 'web-clipper');
  console.log('\n[4/4] 安装并构建浏览器剪藏扩展...');
  if (!skipInstall) {
    run(npmCmd, [fs.existsSync(path.join(clipperDir, 'package-lock.json')) ? 'ci' : 'install'], clipperDir);
  }
  run(npmCmd, ['run', 'build'], clipperDir);

  console.log('\n✔ Weave 初始化完成！接下来只需完成以下本机配置：');
  let step = 1;
  console.log(`  ${step++}. Obsidian → 设置 → 第三方插件：启用「Weave 工作台」（以及 Local REST API / Fast Note Sync 等）。`);
  console.log(`  ${step++}. Chrome / Edge → 扩展程序 → 开启开发者模式 → 加载已解压的扩展程序：`);
  console.log(`     ${path.join(clipperDir, 'dist')}`);
  console.log('     打开扩展设置，填入本机 Obsidian Local REST API 的 API Key。');
  if (!vaultReady) {
    console.log(`  ${step++}. 同步好笔记库后，运行：node scripts/vault-index.mjs setup --vault "<你的笔记库路径>"`);
  }
  console.log(`  ${step++}.（可选）如需使用 /weave-video 截帧与 /weave-pdf，请确保已安装 Python 3 与 ffmpeg，参考 packages/media/README.md。`);
}

try {
  main();
} catch (err) {
  console.error('\n✖ 初始化中断：', err instanceof Error ? err.message : String(err));
  process.exit(1);
}
