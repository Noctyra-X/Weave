# Weave 视频 & PDF 提取与归档模块

零本地 GPU 算力：本地 Python 脚本只负责轻量的 PDF 文本/扫描页提取、视频字幕下载清洗和规范化写入，理解与总结全部交由当前 Agent 模型（`weave-pdf` / `weave-video` Skill）完成。

## 依赖（本机均已就绪）
- Python `pymupdf`（PDF 目录、分页纯文本、扫描页渲染 PNG）
- `yt-dlp`（YouTube / B 站等视频元数据、字幕与音轨下载）
- `ffmpeg`（音频切片、内嵌字幕轨提取、16 宫格关键帧拼图）
- `sherpa-onnx` + `SenseVoice-small (int8)`（约 160MB，存放在 `models/` 不进 Git；无字幕时纯 CPU 自动离线转写，免显卡、免登录、免 API Key）

## 用法

在 Antigravity 对话里直接说：
- **PDF**：「总结这个 PDF：`<文件路径>`」「读一下这篇论文（第 1~15 页）」→ 触发 `weave-pdf`
- **视频 / 播客**：「总结这个视频：`<YouTube/B站/小宇宙链接或本地视频>`」「整理这段抖音文案」→ 触发 `weave-video`

命令行单独测试提取：
```powershell
python packages/media/scripts/extract_pdf.py "<pdf路径>" --pages 1-10
python packages/media/scripts/extract_video.py "https://www.bilibili.com/video/BV..." --keyframes
python packages/media/scripts/extract_video.py "D:\Videos\douyin.mp4"
python packages/media/test/run_tests.py
```

## 关于 B 站 Cookie（可选）
YouTube 大多数视频免登录即可拉字幕；B 站拉取 AI 字幕通常需要登录态（默认关闭，不会自动读取你的浏览器数据）。如需开启，复制 `.env.example` 为 `.env`：
- **推荐 `BILI_COOKIES_FILE=packages/media/cookies.txt`**：导出一次 Netscape 格式 cookie 文件，Chrome / Edge 开着也不会锁数据库。
- 备选 `BILI_COOKIE_BROWSER=edge`（或 `chrome`）：Windows 上若浏览器正在运行可能因数据库锁定而失败。

## 归档位置
- 笔记：`Weave/Inbox/<标题>.md`（`origin: pdf` 或 `video`，已填摘要、要点、标签、学习建议）
- PDF 原件：`Weave/Attachments/PDF/<标题>.pdf`（只复制，不删原文件）
- 完整字幕原稿：`Weave/Attachments/Clips/<标题>-transcript.md`
