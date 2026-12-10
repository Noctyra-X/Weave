---
name: weave-setup
description: Weave（思纬）首次使用初始化或重新绑定 Obsidian 笔记仓库。询问用户笔记库路径、是否开启独立 Git 备份、以及关注领域与分类偏好，写入 ~/.weave/config.json 并初始化必要目录与配置。用户说"初始化 Weave"、"绑定笔记库"、"换笔记库路径"、"weave-setup"，或任何 weave-* Skill 检测到 needsSetup=true 时使用。
---

# weave-setup：初次使用引导与笔记仓库绑定

当用户第一次使用 Weave，或者把 Obsidian 笔记库移到了新位置（例如桌面 `Desktop\Weave`）时，用本流程完成一次性绑定。配置保存在 `~/.weave/config.json`，之后所有 `weave-*` Skill 与命令行脚本都会自动读取，不再重复询问。

## 步骤

### 1. 检测当前状态
先运行：
```powershell
node scripts/vault-index.mjs where
```
查看返回的 JSON：
- `vaultPath`、`exists`、`isGitRepo`、`hasConfigNote`、`hasPreferences`、`needsSetup`

### 2. 一次性询问必要信息（只问缺失项，不啰嗦）
如果用户尚未指定路径或属于初次配置，简洁地一次性问清楚这 3 件事（已明确的项直接跳过）：
1. **笔记仓库路径**：你的 Obsidian 笔记库在哪里？（例如 `C:\Users\<用户名>\Desktop\Weave`；如果目录还不存在，确认是否由 Agent 新建空库）
2. **独立 Git 保护**：要不要给这个笔记库开启独立 Git 仓库（用于 `/weave-file` 入库前自动建检查点、随时 `git diff` 回滚）？*(如果 `isGitRepo` 已为 true 则跳过)*
3. **关注领域与分类（可选，新库或首次使用才问）**：`Notes/` 默认分为 `Projects / Photography / AI / Dev / Tools / Life`，要不要按你的领域微调，以及顺便记下你的写作/RSS 偏好？

### 3. 执行绑定与初始化
拿到用户确认后运行：
```powershell
# 绑定已有仓库（加上 --init-git 可顺便初始化独立 Git 和 .gitignore）
node scripts/vault-index.mjs setup --vault "<用户确认的路径>" --init-git

# 如需新建空库，额外加 --create
node scripts/vault-index.mjs setup --vault "<用户确认的路径>" --create --init-git
```
- 如果用户调整了分类或偏好，对应更新 `<vaultPath>/Assets/System/Config.md` 和 `<vaultPath>/Assets/System/Memory/preferences.md`（若文件不存在，先按 `AGENTS.md` 规范创建）。
- 如果目标库还没有部署 Weave Obsidian 插件且用户需要，可运行 `npm run deploy`（在 `packages/obsidian-plugin` 下），脚本会自动读 `~/.weave/config.json` 部署到 `<vaultPath>/.obsidian/plugins/weave-workspace/`。

### 4. 验证并交还给原任务
运行：
```powershell
node scripts/vault-index.mjs where
node scripts/vault-index.mjs cli-check
```
向用户确认已绑定的 `vaultPath`、`isGitRepo` 和 Obsidian CLI 命中状态；如果是从其它 `weave-*` Skill 跳转过来的，接着继续执行用户原本的请求。
