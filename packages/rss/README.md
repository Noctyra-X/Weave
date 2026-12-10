# Weave RSS AI 筛选模块

对接 Obsidian 的 **RSS Dashboard** 插件：不重复维护订阅列表、不修改插件文件。直接读取 RSS Dashboard 本地已拉取的未读文章，按 [preferences.md](../../Weave/System/Memory/preferences.md) 里的「RSS 关注偏好」用 AI 筛选，达标的自动抓全文、按 `YYYYMMDD-HHmmss-01.ext` 本地化图片、存原档并写入 `Weave/Inbox/`。

## 两种使用方式

### 方式 1：对话触发（推荐，零 API Key）
在 Antigravity 里直接说：
- 「**预览 RSS**」：只列出 AI 打算选哪些、跳过哪些，不改文件
- 「**筛一下 RSS**」/「**看看新订阅**」：自动筛选并把入选文章本地化写入 `Inbox/`

由 `weave-rss` Skill 驱动，直接使用当前 Agent 的模型，不需要单独配 API Key。

### 方式 2：命令行 / 定时无人值守（云端或本地模型）
复制 `.env.example` 为 `.env`，填入 OpenAI 兼容接口（支持 DeepSeek / OpenAI / 中转网关，或本地 Ollama `http://localhost:11434/v1`、LM Studio）：

```powershell
cd packages/rss
npm run auto -- --dry-run            # 预览筛选结果，不写文件
npm run auto                         # 筛选 RSS Dashboard 本地缓存并写入 Inbox
npm run auto -- --refresh            # 即使 Obsidian 没开，也直接联网刷新所有订阅源再筛选
```

## 常用命令

```powershell
npm run candidates                   # 输出未筛过的未读候选（JSON）
npm run candidates -- --days 14 --feed 少数派
npm run import -- --plan data/last-plan.json
npm run build                        # 修改源码后重新打包 dist/cli.mjs
npm run typecheck                    # TypeScript 类型检查
npm test                             # 单元测试
```

## 关键机制
- **零侵入插件**：只读 `Weave/.obsidian/plugins/rss-dashboard/` 下的 `data.json`、`data/feeds/*.json`、`data/user-state.json`；已筛过的文章记在 `packages/rss/data/seen.json`（不提交 Git）。
- **三层去重**：跳过 RSS Dashboard 已读/已保存 → 跳过 `seen.json` 已筛 → 跳过 `Weave/` 里同 URL 的已有笔记（比如已剪藏过）。
- **复用剪藏提取器**：共享 `packages/web-clipper` 的站点规则、代码块/公式预处理、防盗链图片下载与时间戳命名规则。
