---
name: weave-triage
description: 为 Weave（思纬）Vault 的 Inbox 中新进来的外部资料（剪藏、RSS、视频总结、PDF 总结）做预处理：保存原档、清理杂质、写摘要和要点、打标签，并给出"学 / 不学"的建议，帮用户决定是否进一步学习。用户说"看看收件箱"、"处理新资料"、"给新资料写摘要"、"triage" 时使用。不移动文件、不改 status。
---

# weave-triage：给 Inbox 资料写摘要和学习建议

先读仓库根目录的 `AGENTS.md`（目录、frontmatter 规范、安全规则）。

## 步骤

### 1. 准备
```powershell
node scripts/vault-index.mjs where        # 确认笔记库路径；若 needsSetup=true 先走 weave-setup 引导绑定
node scripts/vault-index.mjs config       # 共享配置（目录、summary_max_chars、attachment_bucket）
node scripts/vault-index.mjs pending      # 看 triage 列表
node scripts/vault-index.mjs taxonomy     # 合法标签
```
下文路径均相对于 `where` 返回的 `vaultPath`。再读 `<vaultPath>/Assets/System/Memory/preferences.md`。如果 `triage` 为空，告诉用户没有需要处理的资料，结束。

### 2. 逐条处理 `triage` 里的文件

**a. 补 frontmatter**（用户手动丢进来、没有 frontmatter 的文件）
参照 `Assets/System/Templates/Source.md` 补齐：`type: source`、`status: inbox`、`created` 用今天；`origin` 按内容判断（网页 → clip，订阅 → rss，视频 → video，PDF → pdf，判断不了用 clip）；能找到原始链接就写进 `source`。

**b. 保存原档**（`original` 为空且正文是外部内容时）
用剪藏扩展存进来的资料已经有 `original`、图片也已经在本地，**跳过 b 和 c**，直接从 d 开始。
把当前完整内容原样复制到 `Assets/Attachments/Clips/<文件名>.md`，在 `original` 写 `"[[Assets/Attachments/Clips/<文件名>.md]]"`。之后的清理都只改 Inbox 里的副本。

**c. 资源本地化、清理杂质**
- 正文里的远程图片 `![...](https://...)`：按时间戳命名（`YYYYMMDD-HHmmss-01.ext`）下载到 `Assets/Attachments/YYYY-MM/`，改成 `![[Assets/Attachments/YYYY-MM/<图片名>]]`。下载失败就保留原链接，并在报告里列出
- 删除和正文无关的内容：导航、广告、"相关推荐"、分享按钮、评论区、订阅提示、版权声明模板
- **不改写正文的句子**，只清理杂质和修 Markdown 格式

**d. 写 AI 摘要**（替换文件顶部 `> [!abstract] AI 摘要` 区块里的占位文字，比如"（待 AI 填写）"；没有这个区块就按模板加上）
- 第一行：一句话摘要，同时写进 frontmatter 的 `summary`（≤ 80 字，直接说结论）
- 补充 **2~3 条极简要点**（用有序编号 `1. 2. 3.`，每条一句话，只依据原文，避免长篇无序圆点）
- 如需展开落地做法或数据，保持短自然段，不要擅自添加加粗符号 `**...**`（遵循 `preferences.md` 写作风格）

**e. 打标签**：从 taxonomy 里选 1~4 个最具体的标签。没有合适的就留空，并在报告里提议新标签，**不要自己加进词表**。

**f. 给出学习建议**
先查重和相关：
```powershell
node scripts/vault-index.mjs duplicates "Assets/Inbox/<文件名>.md"
node scripts/vault-index.mjs related "Assets/Inbox/<文件名>.md" --top 5
```
- `ai_recommend: learn`：和用户关注的主题相关（看 taxonomy 和 preferences），有深度或新观点，或者能直接用上
- `ai_recommend: skip`：浅层资讯、和已有笔记重复、和用户主题无关；直接入库留作参考即可
- `ai_reason`：≤ 50 字，说清楚为什么。重复的写"与 [[已有笔记]] 重复"

**g.** 写入 `updated: <今天>`。**不要改 `status`，不要移动文件**——学不学由用户决定。

### 3. 记日志
追加到 `Assets/System/Logs/<今天>.md`（不存在就新建，标题 `# AI 日志 <今天>`）：
```markdown
## HH:mm weave-triage
- [[文件名]]：learn / skip，标签 topic/xxx
```

### 4. 报告
用表格告诉用户：

| 资料 | 建议 | 理由 | 标签 |
| :-- | :-- | :-- | :-- |

最后提示：在 Home 的「待决定」里把状态改成 `learning`（要学）或 `ready`（不学，直接入库），然后说"入库"。如果有提议的新标签、下载失败的图片，单独列出来。
