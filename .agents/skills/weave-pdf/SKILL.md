---
name: weave-pdf
description: 读取本地 PDF（文字版、扫描版、混合版论文/报告/电子书），自动检测扫描页并转为图片交由多模态读取（零本地算力），按章节和页码生成结构化中文总结、复制原 PDF 到 Assets/Attachments/PDF/，并写入 Assets/Inbox/。用户说"总结这个 PDF"、"读一下这篇论文"、"整理这个 PDF"、"把 PDF 存到收件箱"时使用。
---

# weave-pdf：PDF 读取与结构化总结

先读仓库根目录的 `AGENTS.md`（frontmatter 规范、安全规则）。命令在仓库根目录运行。

## 步骤

### 1. 准备
1. 运行 `node scripts/vault-index.mjs where` 确认 `vaultPath`（若 `needsSetup: true` 先走 `weave-setup` 询问并绑定仓库）
2. 读 `<vaultPath>/Assets/System/Memory/preferences.md` 和 `<vaultPath>/Assets/System/Config.md`（或跑 `node scripts/vault-index.mjs config`）
3. 运行：
   ```powershell
   node scripts/vault-index.mjs taxonomy
   python packages/media/scripts/extract_pdf.py "<PDF 路径>"
   ```
   - 若用户指定了页码范围（如"只看第 1~20 页"），加 `--pages "1-20"`
   - 若论文图表密集需要看整页版面，可加 `--render-all`

### 2. 读取内容（不编造）
查看 `extract_pdf.py` 返回的 JSON：
- 若 `needsPageRange: true`（扫描页超过 20 页且未指定范围）：先向用户报告总页数、`mode` 和目录 `toc`，请用户指定先总结哪一章或哪一段页码（`--pages`），不要盲目渲染上百页
- **文字页**：用 `read_file` 读取 `textFile`（长文档分块读 `StartLine` / `EndLine`，不要跳读后编造）
- **扫描页**：用 `read_file` 逐张读取 `renderedImages` 里的 PNG 图片，直接识图提取内容（零本地 OCR 算力）

### 3. 撰写计划并写入 Vault
严格依据原文组织中文总结，把 JSON 计划写入 `packages/media/tmp/plan.json`：
```json
{
  "origin": "pdf",
  "title": "简短中文标题（专有名词保留英文）",
  "source": "原 PDF 文件名或论文出处",
  "author": "作者（不确定则留空）",
  "tags": ["topic/ai/llm"],
  "summary": "一句话结论（≤ 80 字，不要以本文介绍了开头）",
  "highlights": ["核心要点 1", "核心要点 2", "核心要点 3"],
  "ai_recommend": "learn",
  "ai_reason": "推荐理由（≤ 50 字）",
  "body": "### 一、核心结论\n\n用 2~4 行短自然段直陈文档核心发现与适用前提。\n\n### 二、分章节精读\n\n1. 第一章主题（p. 1–5）\n   用自然段概括核心论点与关键数据。\n2. 第二章主题（p. 6–14）\n   讲清方法与主要对比结果。\n\n> [!tip] 值得精读的页码\n> p. 8 核心架构图；p. 12 消融实验对比表。",
  "pdfFile": "<原 PDF 绝对路径>"
}
```
> 排版严格遵循 `node scripts/vault-index.mjs config` 返回的 **`note_style` 与 `note_style_guide`**（用户可在 Obsidian Weave 设置里随时切换），并叠加 `preferences.md` 里的写作偏好（不要擅自添加加粗符号 `**...**`）。对关键图表或核心页，可用 Obsidian 原生页码链接 `[[Assets/Attachments/PDF/<标题>.pdf#page=8|p. 8]]` 或嵌入 `![[Assets/Attachments/PDF/<标题>.pdf#page=8]]` 直达对应页。
运行写入脚本（自动校验标签、防重名、复制原 PDF 到 `Assets/Attachments/PDF/`、写入 `Assets/Inbox/<标题>.md`、记 `Assets/System/Logs/`）：
```powershell
python packages/media/scripts/write_note.py --plan packages/media/tmp/plan.json
```
- 仅预览时加 `--dry-run`。**绝不移动或删除用户的原 PDF 文件**。

### 4. 汇报
给出新笔记链接、原 PDF 归档路径、`tags` 和学习建议，提示用户到 `Home.md` 的「📥 待决定」里把状态改成 `learning` 或 `ready`。
