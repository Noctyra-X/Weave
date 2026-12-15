---
name: weave-file
description: Weave（思纬）Vault 的 AI 入库关口。把 Inbox 和 Workbench 里所有 status 为 ready 的内容（外部资料、手写笔记、Agent 产出）去重、规范化、润色、自动填写属性和相关链接，然后移进 Notes；同时把用户标为 learning 的资料移到 Workbench，并自动归类 Assets/Plans/Bookmarks.md 中「待分类」的网址收藏。用户说"入库"、"整理一下"、"归档 ready 的笔记"、"分类一下网址收藏"、"file" 时使用；说"预览入库"或"dry-run"时只出计划不改文件。
---

# weave-file：AI 入库关口

先读仓库根目录的 `AGENTS.md`。命令在仓库根目录运行，下文笔记路径均相对于 `where` 返回的 `<vaultPath>`。

## 0. 准备

1. 运行 `node scripts/vault-index.mjs where` 确认 `<vaultPath>`、`<vaultName>` 与 `isGitRepo`（若 `needsSetup: true` 先走 `weave-setup` 询问并绑定仓库）
2. 读 `<vaultPath>/Assets/System/Memory/preferences.md`，运行 `node scripts/vault-index.mjs config` 与 `node scripts/vault-index.mjs taxonomy`（以 `Config.md` 里的 `notes_categories`、`summary_max_chars`、`related_max`、`daily_ai_log` 等为准）
3. 运行 `node scripts/vault-index.mjs pending`
   - `moveToWorkbench`、`ready` 和 `unclassifiedBookmarks.count` 都为空：告诉用户没有要入库或待分类的内容，顺便报告 `waitingForUser` 的数量，结束
4. **预览模式**（用户说了"预览"、"dry-run"、"先看看"）：按下面的步骤只做判断，输出第 5 步的报告表格，**不改任何文件**，结束
5. **建检查点**（仅当 `isGitRepo: true` 时执行；若未用 Git 如 Fast Note Sync，直接跳过本步）：运行 `git -C "<vaultPath>" status --porcelain`。有未提交的改动就先提交：
   ```powershell
   git -C "<vaultPath>" add -A; git -C "<vaultPath>" commit -m "checkpoint: before weave-file"
   ```
   这样之后 `git -C "<vaultPath>" diff` 看到的就只有本次 AI 的改动。入库完成后**不要提交**，留给用户审阅。
6. **选择移动方式**：运行 `node scripts/vault-index.mjs cli-check`
   - `mode: cli` → **CLI 模式**：移动、改名都用 Obsidian CLI，Obsidian 会自动更新链接
   - `mode: file` → **文件模式**：直接操作文件，链接和附件文件夹要自己处理（见第 2 步 e）。把 `reason` 写进报告
   - **不要跳过 `cli-check` 直接用 `obsidian` 命令**，且每条 CLI 命令必须把 `vault=<vaultName>`（如 `vault=Weave`）放在第一个参数（否则会被忽略，误作用到当前聚焦的另一个库）

## 1. 移动 `learning` 的资料

`moveToWorkbench` 里的文件：从 `Assets/Inbox/` 移到 `Workbench/`，只更新 `updated`，其它不动。
- CLI 模式：`obsidian vault=Weave move path="Assets/Inbox/<文件名>.md" to="Workbench/"`
- 文件模式：直接移动文件

## 2. 逐个处理 `ready` 的文件

### a. 判断类型和处理强度

缺 `type` / `origin` 时先补上：有外部 `source` 链接的是 `source`，否则是 `note` + `origin: human`。

| 内容 | 处理强度 |
| :-- | :-- |
| 用户写的：`origin: human` 的整篇笔记、source 里的「我的笔记」小节 | **轻处理**：只改错别字、标点、Markdown 格式（标题层级、列表、代码块）。**不改写句子，不增删观点，不调整顺序** |
| 外部原文：source 的「正文」 | **只清理**：删掉残留的广告、导航等杂质，修格式，不改写 |
| AI 写的：AI 摘要区块、`origin: agent` 的笔记 | **完整润色**：可以重写得更清楚、更有结构，严格遵循 `vault-index.mjs config` 返回的 `note_style` / `note_style_guide` 与 `preferences.md` |

拿不准某段是不是用户写的，按轻处理。

### b. 去重
```powershell
node scripts/vault-index.mjs duplicates "<路径>"
```
只看 `Notes/` 里的结果：
- **同一来源**（`same-url`）：合并进已有笔记——把新文件里用户写的内容追加到已有笔记的「我的笔记」末尾（前面加一行 `**<今天> 补充**`），合并标签，更新 `updated`；然后把新文件移到 `Assets/System/Merged/`（CLI 模式用 `obsidian vault=Weave move path="<路径>" to="Assets/System/Merged/"`），不再执行后面的步骤
- **内容高度相似但来源不同**：不合并，放进 `related`，在报告里提醒用户
- 拿不准就不合并，在报告里列出来让用户决定

### c. 规范化与确定目标分类
- **文件名**：如果是"未命名"、"Untitled"、纯日期、超过 30 个字，或者看不出主题，按 preferences 里的规则起一个简短的中文标题。新名字和 `Notes/`（含所有分类子目录）里已有文件重名时，加一个区分词。**这一步只决定新名字，真正改名放到 e 步**
- **目标分类目录**：严格以 `Config.md`（`vault-index.mjs config` 输出的 `notes_categories` 与 `notes_category_rules`）为准（**绝不新建二级目录，也不擅自新增不在 `notes_categories` 里的分类**；跨主题靠 `tags` 关联）：
  1. 若笔记 frontmatter 中用户手动指定了合法的 `category`（在 `notes_categories` 内），优先按该值归入 `Notes/<category>/`
  2. 否则按 `notes_category_rules` 表格从上到下的优先级与边界说明，选出最核心的 1 个分类目录
  3. 若目标分类目录在磁盘上尚未创建（例如用户刚在 `Config.md` 新增了分类），自动创建该目录后再移入
- **标题层级**：正文不写一级标题 `#`（Obsidian 顶部已显示文件名），统一从二级标题 `##` 开始排；如原笔记开头有与文件名重复的 `# 标题` 行，入库时顺手删掉
- **结构**：按 `Assets/System/Templates/` 里对应类型的模板补齐缺少的小节（source：AI 摘要 / 我的笔记 / 正文；experience：背景 / 做了什么 / 踩过的坑 / 可复用的经验 / 下次可以改进）。不要为了套模板而挪动用户写的内容
- **frontmatter**：按 `AGENTS.md` 第 2 节的字段顺序重写；删除只在 Inbox/入库前阶段用的 `ai_recommend`、`ai_reason`、`category`；删掉空的可选字段（`author`、`original`、`project`）

### d. 自动填属性
- `summary`：为空、或内容和摘要已经对不上时重新写（≤ 80 字）。手写笔记的摘要要忠实概括用户的观点
- `tags`：1~4 个，只能来自 taxonomy。需要新标签就在报告里提议
- `related`：
  ```powershell
  node scripts/vault-index.mjs related "<路径>" --top 8
  ```
  这只是关键词召回的候选，要逐个看候选的 `summary` 判断是否**真的相关**（讲同一个问题、互相支撑或反驳、是前置知识），最多选 5 个，写成 `["[[笔记名]]"]`。只改当前笔记，**不要去改候选笔记**，反向链接 Obsidian 会自动显示
- `status: filed`，`filed` 和 `updated` 写今天

### e. 改名、归位

先把 a~d 的内容改动都写进文件（还在原位置），**等 2 秒**让 Obsidian 重新索引，再改名、移动。

**CLI 模式**（`vault=Weave` **必须放在第一个参数**；`rename` 的 `name=` **必须带 `.md`** 防止版本号小数点被误判为后缀；执行后**必须检查 stdout 输出**出现 `Renamed:` / `Moved:` 而不能只看退出码 0）：
```powershell
obsidian vault=Weave rename path="Workbench/未命名.md" name="新标题.md"    # 需要改名时
obsidian vault=Weave move path="Workbench/新标题.md" to="Notes/<分类>/"
```
改名时 Obsidian 会自动更新所有指向它的链接；图片按年月存在 `Assets/Attachments/YYYY-MM/`，笔记改名无需移动或改名附件。**不要用 `obsidian delete`。**

**文件模式**：
1. 改名前运行 `node scripts/vault-index.mjs backlinks "<路径>"`，把指向它的链接改成新名字
2. 把文件移到 `Notes/<分类>/<文件名>.md`

只放入固定的 6 个一级分类目录，不建二级子目录。剪藏原档 `Assets/Clips/*.html` 和年月图片目录都不用改名，链接照样有效。

## 2.5 归类「待分类」网址收藏（如有）

当 `pending` 返回 `unclassifiedBookmarks.count > 0`（或用户明确要求整理网址收藏）时，读取 `Assets/Plans/Bookmarks.md`：
- **只移动 `## 待分类`（和 `## 未分类`）下的条目**，用户已经归类好的条目**原样保留、绝不改动或删除**。
- 根据网址标题、域名与用户备注，优先归入 `Bookmarks.md` 已有分类（如 `AI`、`工具`、`设计`、`学习`、`灵感`、`开发`、`摄影` 等简洁中文分类）；仅当所有已有分类都不合适时才新增简洁分类。
- 严格保持单行 Markdown 格式 `- [标题](URL) — 备注 \`YYYY-MM-DD\``（保留原日期、原备注及行尾隐藏的 `<!-- bm:... -->` 封面/图标元数据，**绝不删改**；仅在备注为空且能从标题/域名准确判断用途时可选补一句 ≤ 20 字的极简说明，不编造），更新 frontmatter 的 `updated`；若 `## 待分类` 已清空则移除该空标题。
- 归类结果在日志和第 5 步报告中列出。

## 3. 记日志

**`Assets/System/Logs/<今天>.md`**（不存在就新建，标题 `# AI 日志 <今天>`）：
```markdown
## HH:mm weave-file
- 移到 Workbench：[[A]]
- 入库：[[B]]（source，topic/ai/agent）← Assets/Inbox/原文件名.md
- 合并：Assets/Inbox/C.md → [[已有笔记]]
- 提议新标签：topic/xxx（用于 [[B]]）
```

**当天日记**（仅当 `Config.md` 中 `daily_ai_log: true` 时执行）：在 `Assets/Daily/<YYYY>/<YYYY-MM-DD>.md` 的 `## 🤖 AI 日志` 末尾追加 `- 入库 [[B]]`。日记不存在就按 `Assets/System/Templates/Daily.md` 新建（把 `{{date:...}}` 换成今天的日期）；若 `daily_ai_log: false` 则跳过。

## 4. 检查

再运行一次 `node scripts/vault-index.mjs pending`，确认 `ready` 为空、`misplaced` 为空；运行 `node scripts/vault-index.mjs tags`，确认 `unknown` 里没有本次新引入的标签。

CLI 模式下再运行 `obsidian vault=Weave unresolved verbose`，确认没有本次处理的笔记出现在断链里。有的话（比如改名时 Obsidian 还没索引完），手动把链接改对，并在报告里说明。

## 5. 报告

| 原文件 | 处理 | 新位置 | 类型 | 标签 | 相关 |
| :-- | :-- | :-- | :-- | :-- | :-- |

然后单独列出：
- 需要用户决定的：疑似重复、提议的新标签
- 改过名的文件
- 一句提示：若 `isGitRepo: true`，提示可运行 `git -C "<vaultPath>" diff` 审阅或回滚；若未用 Git，提示已记录到 `Assets/System/Logs/<今天>.md`（未删除任何文件，也可通过同步插件历史回溯）

## 6. 用户纠正时

用户指出处理得不对（标签、标题、改了不该改的句子……），修正之后，把这条规则用一句话追加到 `Assets/System/Memory/preferences.md` 的「纠正记录」：`- <今天>：<规则>`。
