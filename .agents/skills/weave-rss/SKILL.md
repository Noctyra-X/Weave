---
name: weave-rss
description: 从 Obsidian RSS Dashboard 插件已拉取的未读订阅中，按用户的题材偏好用 AI 筛选出高价值文章，自动抓取全文、按时间戳下载图片到本地、保存原档并填好摘要/标签/学习建议，写入 Assets/Inbox/。用户说"筛一下 RSS"、"看看新订阅"、"处理 RSS"、"预览 RSS"、"拉一下订阅"时使用。
---

# weave-rss：筛选 RSS Dashboard 未读文章并写入 Inbox

先读仓库根目录的 `AGENTS.md`（frontmatter 规范、安全规则）。命令在仓库根目录运行。

## 步骤

### 1. 准备
1. 运行 `node scripts/vault-index.mjs where` 确认 `vaultPath`（若 `needsSetup: true` 先走 `weave-setup` 询问并绑定仓库）
2. 读 `<vaultPath>/Assets/System/Memory/preferences.md`（重点看「RSS 关注偏好」和「写作风格」），运行 `node scripts/vault-index.mjs config` 查看 `rss_days`、`rss_max_select`、`summary_max_chars`
3. 运行：
   ```powershell
   node scripts/vault-index.mjs taxonomy
   node packages/rss/dist/cli.mjs candidates
   ```
   - `cli.mjs` 默认读取 `Config.md` 的 `rss_days` 与 `rss_max_select`；如果用户指定了天数、特定源或要求顺便在线刷新，对应加上 `--days <N>`、`--feed "<名称>"`、`--refresh`
   - 如果 `candidates` 为空，告诉用户没有新的未读候选（顺便报一下 `stats` 里跳过了多少已读/已筛/已入库），结束

### 2. AI 按题材筛选
逐条评估 `candidates`（结合 `feed`、`title`、`published`、`snippet`）与用户的「RSS 关注偏好」：
- **入选**（最多按偏好里的单次上限，默认 5 篇，宁缺毋滥）：
  - `title`：英文标题可给一个简短中文标题（专有名词保留英文），中文标题清晰则留空沿用原标题
  - `tags`：1~3 个，**只能来自 `taxonomy`**，选最具体的一级
  - `summary`：中文一句话结论（≤ 80 字，不要"本文介绍了…"）
  - `highlights`：2~4 条要点（**只依据已有标题与简介，不编造**）
  - `ai_recommend`：`learn`（值得精读学习）或 `skip`（值得入库存档参考，但不必精读）
  - `ai_reason`：≤ 45 字，说清入选与建议理由
- **跳过**：其余不符合偏好的条目放入 `skipped`，附一句简短理由（如"器材发布快讯"、"不在关注范围"）

### 3. 预览或执行
- **预览模式**（用户说了"预览"、"先看看"、"dry-run"）：输出第 4 步的入选/跳过清单，**不写入文件、不更新 `seen.json`**，等用户确认后再执行。
- **执行模式**：
  1. 把筛选结果写成 JSON 文件 `packages/rss/data/last-plan.json`：
     ```json
     {
       "selected": [
         {
           "key": "feedId:guid",
           "title": "可选中文标题",
           "tags": ["topic/ai/agent"],
           "summary": "一句话结论",
           "highlights": ["要点1", "要点2"],
           "ai_recommend": "learn",
           "ai_reason": "原因"
         }
       ],
       "skipped": [
         { "key": "feedId:guid", "reason": "快讯" }
       ]
     }
     ```
  2. 运行导入（脚本会自动抓全文、下载图片到 `Assets/Attachments/YYYY-MM/YYYYMMDD-HHmmss-01.ext`、保存原档到 `Assets/Attachments/Clips/`、写入 `Assets/Inbox/`、记录 `Assets/System/rss-seen.json` 并追加 `Assets/System/Logs/`）：
     ```powershell
     node packages/rss/dist/cli.mjs import --plan packages/rss/data/last-plan.json
     ```
  3. 如果入选文章抓取到了比简介丰富得多的全文，顺手读一遍刚写入的 `Assets/Inbox/<标题>.md`，如发现原摘要偏浅或遗漏关键结论，补充完善 `summary` 和 `> [!abstract] AI 摘要` 要点（不要改动 `status: inbox`，不要动正文）。

### 4. 报告
用表格汇报入选文章：

| 资料 | 来源 | 建议 | 理由 | 标签 | 正文 / 图片 |
| :-- | :-- | :-- | :-- | :-- | :-- |

再简短列出跳过了多少篇（以及主要跳过原因），最后提示用户到 `Home.md` 的「📥 待决定」里把状态改成 `learning` 或 `ready`。

### 5. 用户纠正偏好时
用户说"以后这类文章别收 / 多收某类题材"，把规则追加到 `Weave/Assets/System/Memory/preferences.md` 的「RSS 关注偏好」或「纠正记录」里。
