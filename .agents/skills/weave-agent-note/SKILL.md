---
name: weave-agent-note
description: 让 Agent 把当前对话或项目里的内容整理成 Weave（思纬）Vault 的规范笔记：项目经验总结（踩坑、解决方案、可复用经验），或用户让 Agent 记下的知识笔记。写入 Workbench 并标记为 ready，然后交给 weave-file 入库。用户说"总结一下这个项目的经验"、"复盘一下"、"把这个记到笔记里"、"记到 Obsidian" 时使用。
---

# weave-agent-note：Agent 产出笔记

## 1. 找到 Vault

按顺序找，找到第一个存在的：
1. 环境变量 `WEAVE_VAULT`（或兼容 `PKM_VAULT`）
2. 用户级绑定配置 `~/.weave/config.json` 里的 `vaultPath`（在 Weave 仓库里可直接跑 `node scripts/vault-index.mjs where`）
3. 当前仓库里的 `Weave/`（如果在 Weave 仓库里）
4. 若以上都没有找到：**询问用户的笔记库路径**，并帮用户写入 `~/.weave/config.json`（走 `weave-setup`）

下文路径相对于 `<vaultPath>`。如果能找到 Weave 代码仓库（`~/.weave/config.json` 的 `repoPath` 或当前目录），先读它根目录的 `AGENTS.md`。

## 2. 判断要写哪种笔记

| 用户想要 | type | 模板 |
| :-- | :-- | :-- |
| 项目 / 任务的经验总结、复盘、踩坑记录 | `experience` | `Assets/System/Templates/Experience.md` |
| 把某个知识点、结论、讨论结果记下来 | `note` | 不用模板，结构清晰即可 |

一次对话里有多个**互不相关**的主题时，拆成多篇，每篇只讲一件事。

## 3. 收集素材

- 当前对话里的问题、尝试过的方案、最后的结论
- 项目经验：可以看 `git log --oneline -20`、README、相关代码和报错信息
- 只写真实发生过的事，不编造。没有验证过的结论要标明"未验证"

## 4. 写笔记

- **具体**：写清楚版本号、命令、报错原文、关键配置、关键代码片段，让半年后的自己能直接照着做
- **踩过的坑**：每个坑按「问题 → 原因 → 解决」写
- **可复用的经验**：抽象成下次遇到类似情况也能用的规则
- **脱敏**：删掉 API Key、密码、Token、内网地址、个人隐私
- **排版风格**：先读 `node scripts/vault-index.mjs config` 返回的 **`note_style` 与 `note_style_guide`**（用户在 Obsidian Weave 设置中选定的风格），并叠加 `Assets/System/Memory/preferences.md` 的补充规则
- 摘要、标题的写法遵循 `Assets/System/Memory/preferences.md` 与 `Assets/System/Config.md`（`summary_max_chars` 等）

frontmatter：
```yaml
type: experience          # 或 note
origin: agent
status: ready
created: <今天>
updated: <今天>
project: "<项目名>"        # experience 才写
tags: []                  # 只用 Assets/System/Taxonomy.md 里的标签，可以留空交给 weave-file
summary: "<一句话>"
source: "<仓库路径或对话主题>"
related: []
```

保存到 `Workbench/<简短中文标题>.md`。重名时加区分词。

## 5. 交给入库

- **当前就在 Weave 仓库里**：接着执行 `weave-file` 技能，把刚写的笔记入库
- **在其它项目里**：告诉用户笔记已放进 Workbench，下次在 Weave 仓库里说"入库"即可

告诉用户笔记的路径和一句话摘要。
