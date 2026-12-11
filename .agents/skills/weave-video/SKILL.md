---
name: weave-video
description: 提取 YouTube、B 站、播客或本地视频/字幕的元数据与带时间戳文稿（零本地算力，不绕过反爬/验证），生成带可点击时间戳的结构化中文总结，保存完整字幕原稿到 Assets/Attachments/Clips/，并写入 Assets/Inbox/。用户说"总结这个视频"、"看下这个 B 站/YouTube 视频"、"总结这期播客"、"整理这段抖音文案/字幕"时使用。
---

# weave-video：视频 / 播客 AI 总结

先读仓库根目录的 `AGENTS.md`（frontmatter 规范、安全规则）。命令在仓库根目录运行。

## 步骤

### 1. 准备
1. 运行 `node scripts/vault-index.mjs where` 确认 `vaultPath`（若 `needsSetup: true` 先走 `weave-setup` 询问并绑定仓库）
2. 读 `<vaultPath>/Assets/System/Memory/preferences.md`，运行 `node scripts/vault-index.mjs config` 与 `node scripts/vault-index.mjs taxonomy`（按 `Config.md` 的 `video_auto_screenshots`、`video_max_screenshots`、`summary_max_chars` 控制配图与摘要）
3. 判断输入来源：
   - **用户直接粘贴了文案 / 字幕 / 播客文稿**（例如抖音文案或手动导出的逐字稿）：把原稿保存到 `packages/media/tmp/pasted-transcript.md`，直接跳到第 3 步
   - **视频 / 播客链接或本地视频/字幕文件**：运行提取脚本（字幕优先；无字幕时自动用纯 CPU `SenseVoice-small` 离线转写，覆盖未登录 B 站、小宇宙播客、本地抖音视频）：
     ```powershell
     python packages/media/scripts/extract_video.py "<链接或本地路径>"
     ```
     - 若是摄影教学、PPT 演讲、代码演示等需要看画面的视频，加上 `--keyframes` 生成 4×4 关键帧拼图
     - 若已知是**纯 BGM / 无人声硬字幕 / 图文卡片翻页**视频，加 `--no-asr --keyframes --scene-frames`（也可直接默认跑，脚本发现 ASR 语音极少时会自动触发 `keyframes` + `sceneFrames` 视觉兜底）
     - 如仅想拉取平台字幕、不想触发离线转写，加 `--no-asr`

### 2. 检查提取结果并精选配图（不绕过反爬，不编造）
查看 `extract_video.py` 返回的 JSON：
- **`hasTranscript: true` 且 `sparseTranscript` 不为 true**：用 `read_file` 读取 `transcriptPath`（超长字幕分块读），结合 `chapters` 和 `description` 做总结；若有 `keyframesPath`，一并用 `read_file` 看 4×4 拼图把关键画面信息融入总结
- **无人声 / 硬字幕视频（`sparseTranscript: true` 或用户说明无人声）**：用 `read_file` 先看 `keyframesPath` 总览，再逐张读取 `sceneFrames`（按场景切换抓取的高清帧）中含文字/提示词/教程卡片的帧，精准抄录画面字幕、步骤与可复制提示词，并直接选用最清晰的帧作为笔记配图
- **自动配图（摄影教学、PPT 演讲、代码/界面演示类视频默认启用）**：
  1. 根据文稿与 4×4 关键帧拼图，挑选 **3~6 个信息密度最高的画面时间点**（原理图、对比照、核心公式、PPT 总结页）
  2. 运行高清截帧命令（约 4~6 秒）：
     ```powershell
     python packages/media/scripts/extract_video.py "<链接或本地路径>" --capture "01:30,02:47,03:13,05:56"
     ```
  3. 用 `read_file` 检查截出的图片，确认画面清晰且未落在转场帧（若偏移几秒则微调时间点补截）
- **`hasTranscript: false`**：如实把 `note` 告诉用户（例如抖音网页链接有验证限制不做绕过，可让用户提供本地抖音视频路径走 SenseVoice 转写，或直接粘贴文案）；**绝不凭标题脑补视频内容**

### 3. 撰写计划并写入 Vault
把结构化中文总结写成 `packages/media/tmp/plan.json`：
```json
{
  "origin": "video",
  "title": "简短中文标题（专有名词保留英文）",
  "source": "<视频或播客原链接>",
  "author": "<UP 主 / 频道 / 播客名>",
  "tags": ["topic/ai/agent"],
  "summary": "一句话结论（≤ 80 字，不要以本视频介绍了开头）",
  "highlights": ["核心要点 1", "核心要点 2", "核心要点 3"],
  "ai_recommend": "learn",
  "ai_reason": "推荐理由（≤ 50 字）",
  "body": "### 一、要解决什么问题\n\n用 2~4 行短自然段说明背景与核心问题，时间戳轻放段末（[00:00](<带时间戳链接>)）。\n\n{{IMG_1}}\n\n### 二、核心原理与步骤\n\n1. 第一步主题（[01:20](<带时间戳链接>)）\n   用简练自然段讲清原理与细节。\n2. 第二步主题（[03:10](<带时间戳链接>)）\n   说明关键做法与效果。\n\n{{IMG_2}}\n\n> [!tip] 关键口诀 / 注意事项\n> 一两句话提炼可直接复用的判断标准或避坑要点。\n\n### 三、参数与实操用法\n\n横向对比用表格，命令用代码块，避免通篇无序圆点列表。",
  "images": ["<cap_01 绝对路径>", "<cap_02 绝对路径>"],
  "transcriptFile": "<transcriptPath 绝对路径（无字幕则省略）>"
}
```
> 排版严格遵循 `node scripts/vault-index.mjs config` 返回的 **`note_style` 与 `note_style_guide`**（用户可在 Obsidian Weave 设置里随时切换风格），并叠加 `preferences.md` 里的补充偏好；不要擅自添加加粗符号 `**...**`，也严禁通篇 `- 小标题：长段` 无序圆点体。
运行写入脚本（自动校验标签、防重名、按 `YYYYMMDD-HHmmss-01.jpg` 复制配图到 `Assets/Attachments/YYYY-MM/` 并替换正文 `{{IMG_N}}`、保存完整字幕原稿到 `Assets/Attachments/Clips/<标题>-transcript.md`、写入 `Assets/Inbox/<标题>.md`、记 `Assets/System/Logs/`）：
```powershell
python packages/media/scripts/write_note.py --plan packages/media/tmp/plan.json
```

### 4. 汇报
给出新笔记链接、字幕原稿路径、`tags`、时长和学习建议，提示用户到 `Home.md` 的「📥 待决定」里把状态改成 `learning` 或 `ready`。
