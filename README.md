# Weave（思纬）

以 Obsidian 为基座的个人知识与规划工作流：**AI 做整理，人做思考。**

架构设计见 [docs/architecture.md](docs/architecture.md)，Agent 协作规范见 [AGENTS.md](AGENTS.md)。

## 核心组成

| 模块 | 路径 | 作用 |
| :-- | :-- | :-- |
| **Agent Skills（8 个）** | `.agents/skills/weave-*` | `/weave-setup`、`/weave-rss`、`/weave-video`、`/weave-pdf`、`/weave-triage`、`/weave-file`、`/weave-agent-note`、`/weave-diagram` |
| **Obsidian 插件（Weave 工作台）** | `packages/obsidian-plugin` | 可自定义 Bento 主页（时钟/日历/热力图）、待办清单、多便签墙与多层嵌套长期规划、收集箱/工作台/知识库流转、可视化配置与排版风格 |
| **Obsidian 插件（Weave MindMap）** | `packages/mindmap-plugin` | 12 种布局思维导图（`.mindmap`）、右键光刃切割/抖动脱落特效与合成音效、多格式导入导出、笔记代码块嵌入（`wmm` / `weave-mindmap`） |
| **浏览器剪藏扩展** | `packages/web-clipper` | Chrome / Edge 一键剪藏网页正文与本地图片到 `Assets/Inbox/`（支持知乎、微信、B 站字幕等） |
| **RSS AI 筛选工具** | `packages/rss` | 读取 Obsidian `RSS Dashboard` 未读订阅，按个人偏好筛选并本地化全文与图片到 `Assets/Inbox/` |
| **音视频 / PDF 处理工具** | `packages/media` | 提取 YouTube / B 站 / 播客字幕与高清截帧、混合/扫描 PDF 视觉解析，写入 `Assets/Inbox/` |
| **Vault 索引与定位工具** | `scripts/vault-index.mjs` | 跨机绑定本地 Vault 路径、读取共享配置、召回相关笔记与查重 |

> 个人笔记仓库（Vault）与本代码仓库**完全解耦**：笔记库可放在本机任意路径（如桌面 `Weave/`），通过本机 `~/.weave/config.json` 绑定；同步可自由选择 Fast Note Sync、Obsidian Sync 或独立 Git。

## 工作流总览

```mermaid
flowchart TD
    subgraph ingest ["外部输入"]
        clip(["剪藏 / RSS / 视频 / PDF"])
    end

    clip --> inbox[("Assets/Inbox/<br/>status: inbox")]
    inbox --> triage("AI 预处理<br/>/weave-triage 补摘要与建议")
    triage --> decide{"值得深入学吗？"}

    decide -->|"学 · learning"| wb("Workbench/<br/>精读与手写笔记")
    decide -->|"不学 · ready"| file_gate("AI 入库关口<br/>/weave-file 去重规范化")
    wb -->|"写完标 ready"| file_gate

    file_gate -->|"主归档"| notes[("Notes/一级分类/<br/>status: filed")]
    file_gate -->|"重复合并"| merged[("Assets/System/Merged/<br/>永不删除原档")]

    classDef entry fill:#e0e7ff,stroke:#6366f1,color:#1e293b,stroke-width:1.5px
    classDef store fill:#f1f5f9,stroke:#64748b,color:#0f172a,stroke-width:1.2px
    classDef proc fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e,stroke-width:1.3px
    classDef decide fill:#fef3c7,stroke:#d97706,color:#1e293b,stroke-width:1.5px
    classDef success fill:#dcfce7,stroke:#16a34a,color:#14532d,stroke-width:1.5px
    classDef muted fill:#f3f4f6,stroke:#9ca3af,color:#374151,stroke-width:1.2px

    class clip entry
    class inbox store
    class triage,wb,file_gate proc
    class decide decide
    class notes success
    class merged muted
    style ingest fill:#f8fafc,stroke:#cbd5e1,stroke-dasharray:4 4,color:#475569
```

## 新电脑一键衔接（多设备无缝同步）

假设你已经在另一台电脑上用同步插件（如 **Fast Note Sync**）同步好了自己的 Obsidian 笔记库：

1. **拉取笔记库**
   - 在 Obsidian 新建/打开本地空库 `Weave`，安装并登录同步插件，将所有笔记、附件与插件配置同步下来。
   - 在 Obsidian「设置 → 第三方插件」中启用 **Weave 工作台**、**Local REST API** 等插件。
2. **克隆本仓库并一键装机**
   ```powershell
   git clone https://github.com/Noctyra-X/Weave.git
   cd Weave
   node scripts/bootstrap.mjs --vault "<本机 Obsidian 笔记库绝对路径>"
   ```
   脚本会自动完成：绑定 `~/.weave/config.json` → 安装依赖并构建 `obsidian-plugin`、`rss`、`web-clipper` → 部署最新插件到你的笔记库。
3. **加载浏览器剪藏扩展**
   - Chrome / Edge 打开扩展管理页 → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `packages/web-clipper/dist`。
   - 在扩展设置里粘贴**本机** Obsidian `Local REST API` 的 API Key（每台设备独立）。
4. **（可选）音视频 / PDF 环境**
   - 如需使用 `/weave-video`（截帧/离线语音转写）与 `/weave-pdf`，按 [packages/media/README.md](packages/media/README.md) 安装 Python 依赖与 `ffmpeg`。

## 常用 Agent 指令

在本仓库打开支持 Agent Skill 的工具（Antigravity / Codex / Claude Code 等），直接输入斜杠命令或自然语言：

| 指令 | 作用 |
| :-- | :-- |
| `/weave-setup` | 首次绑定或切换本地 Obsidian 笔记库路径 |
| `/weave-rss` | 从 RSS Dashboard 未读订阅里筛选高价值文章，抓全文与图片入 `Assets/Inbox/` |
| `/weave-video <链接>` | 提取视频/播客字幕与关键截图，生成带时间戳总结入 `Assets/Inbox/` |
| `/weave-pdf <路径>` | 解析文字/扫描 PDF，按章节与页码生成总结并归档原 PDF 入 `Assets/Inbox/` |
| `/weave-triage` | 给 `Assets/Inbox/` 中缺摘要的新资料写摘要、标签与「学 / 不学」建议 |
| `/weave-file` | 将所有 `status: ready` 的笔记去重、按所选排版风格规范化、补全关联链接并归入 `Notes/<分类>/` |
| `/weave-agent-note` | 把当前对话或项目复盘沉淀为规范笔记并交由 `/weave-file` 入库 |
| `/weave-diagram` | 生成适配 Obsidian 亮暗主题与正文列宽的规范 Mermaid 流程图 / 架构图 / 时序图 / 状态图 |

## Vault 目录约定

```text
<Vault>/
├── Home/Home.md                  # Markdown 备份主页（日常直接用 Weave 工作台插件视图）
├── Workbench/                    # 正在学习的资料 & 手写草稿
├── Notes/<一级分类>/             # 正式入库知识库（分类与归类指导在插件设置里可视化管理）
└── Assets/
    ├── Inbox/                    # 外部资料收集箱（剪藏 / RSS / 视频 / PDF）
    ├── Attachments/              # 图片按 YYYY-MM/ 时间戳分桶；PDF/ 原始 PDF
    ├── Clips/                    # 剪藏原档 HTML 与视频字幕原稿
    ├── MindMaps/                 # Weave MindMap 思维导图文件（.mindmap）
    ├── Plans/                    # 纯手写区：Tasks.md（待办）、Memo.md（便签）与长期规划笔记（AI 不修改）
    └── System/                   # Config.md、Taxonomy.md、Templates/、Memory/preferences.md、Logs/、Merged/
```

## 日常更新与诊断命令

```powershell
node scripts/bootstrap.mjs --update                # 一键拉取 GitHub 最新代码并按需重建/部署插件
node scripts/vault-index.mjs update-check          # 立即检查 GitHub 远端与本地插件是否有更新
node scripts/vault-index.mjs where                 # 查看当前绑定的笔记库、环境与更新状态
node scripts/vault-index.mjs cli-check             # 检查 Obsidian CLI 是否可用
node scripts/vault-index.mjs config                # 查看合并后的共享配置与排版风格
node scripts/vault-index.mjs pending               # 待摘要 / 待移入 / 待入库清单
node scripts/vault-index.mjs tags                  # 标签统计与词表校验
```
