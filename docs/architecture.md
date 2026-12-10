# Weave（思纬）系统架构

> 以 Obsidian 为基座、AI Agent 自动化、人负责学习与决策的个人知识 / 日常 / 任务管理系统。

## 1. 设计原则

1. **Markdown 即数据库**：所有数据都是 Vault 里的纯文本 + YAML frontmatter，Obsidian、Agent、脚本都能读写
2. **AI 做整理，人做思考**：AI 负责本地化、摘要、去重、规范化、填属性、关联；人负责决定学什么、阅读、用自己的话写
3. **一个入库关口**：所有内容都经过同一个 AI 入库流程（`weave-file`），保证 Notes 里的格式一致
4. **分清谁写的**：每篇笔记用 `origin` 记录来源；用户写的内容只做轻处理，不改意思
5. **一切可回滚**：Vault 用 Git 管理，AI 入库前自动建检查点，只移动不删除

## 2. 流程

```mermaid
flowchart LR
    subgraph EXT["① 外部资料"]
        W["浏览器剪藏"]
        R["RSS 订阅"]
        V["视频 AI 总结"]
        P["PDF 读取总结"]
    end
    W & R & V & P --> LOC["本地化 + 去杂质"]
    LOC -. "图片、原档" .-> ATT["Attachments/"]
    LOC --> INBOX["Inbox/ 待决定"]
    INBOX -- "weave-triage 写摘要和建议" --> Q{"是否进一步学习"}
    Q -- "学 learning" --> WB["Workbench/ 资料 + 手写笔记"]
    Q -- "不学 ready" --> GATE
    WB -- "学完 ready" --> GATE

    H["② 手写笔记"] --> GATE

    subgraph AG["③ Agent 产出"]
        A1["项目经验总结"]
        A2["Agent 控制的笔记"]
    end
    A1 & A2 --> SK["weave-agent-note"] --> GATE

    GATE{"weave-file 入库关口"} --> NOTES["Notes/"]
    GATE -. "日志" .-> SYS["System/Logs + 当天日记"]
```

### 状态流转

```mermaid
stateDiagram-v2
    [*] --> inbox: 外部资料采集
    [*] --> draft: 用户开始写
    [*] --> ready: Agent 产出
    inbox --> learning: 用户选择学
    inbox --> ready: 用户选择不学
    learning --> ready: 用户写完
    draft --> ready: 用户写完
    ready --> filed: weave-file 入库
    filed --> [*]
```

只有用户能把状态改成 `learning` / `ready`；Agent 只写 `inbox`（新资料）和 `filed`（入库）。

## 3. 仓库结构

```
Weave/
├─ AGENTS.md                  # Agent 规则：目录、frontmatter、安全
├─ .agents/skills/
│   ├─ weave-rss/             # RSS Dashboard 未读文章 AI 筛选 → 全文本地化入 Inbox
│   ├─ weave-video/           # 视频 / 播客字幕提取与带时间戳总结 → Inbox
│   ├─ weave-pdf/             # PDF（文字版/扫描版）提取与带页码总结 → Inbox
│   ├─ weave-triage/          # Inbox 资料：原档、清理、摘要、标签、学习建议
│   ├─ weave-file/            # 入库关口：去重、规范化、润色、属性、关联、归位
│   └─ weave-agent-note/      # Agent 产出项目经验 / 知识笔记
├─ scripts/vault-index.mjs    # 零依赖扫描工具
├─ packages/
│   ├─ obsidian-plugin/       # Weave Obsidian 插件（工作台主页、状态条、设置页）
│   ├─ media/                 # PDF（pymupdf）与视频字幕（yt-dlp / ffmpeg）提取脚本
│   ├─ rss/                   # 对接 RSS Dashboard 的 AI 筛选与全文本地化模块
│   └─ web-clipper/           # Weave Clipper 浏览器剪藏扩展（Chrome / Edge）
├─ docs/
└─ Weave/                     # 用 Obsidian 打开这个目录
    ├─ Home.md                # 主页，嵌入 Bases 视图
    ├─ Inbox/                 # 外部资料，等用户决定学不学
    ├─ Workbench/             # 正在学的资料 + 手写笔记草稿（新建笔记默认放这里）
    ├─ Notes/                 # 入库后的笔记，不分子文件夹
    ├─ Daily/YYYY/            # 日记和当天待办
    ├─ Attachments/           # 图片、PDF；Clips/ 放剪藏原档
    └─ System/
        ├─ Templates/         # Daily / Source / Note / Experience
        ├─ Bases/Home.base    # 主页的视图
        ├─ Taxonomy.md        # 标签词表
        ├─ Memory/            # AI 记忆：用户偏好和纠正记录
        ├─ Logs/              # AI 操作日志
        └─ Merged/            # 去重时被合并掉的原文件
```

## 4. 数据规范

完整定义见 [AGENTS.md](../AGENTS.md) 第 2 节。

| 字段 | 取值 |
| :-- | :-- |
| `type` | `source` 外部资料 / `note` 笔记 / `experience` 经验 / `daily` 日记 |
| `origin` | `clip` / `rss` / `video` / `pdf` / `human` / `agent` |
| `status` | `inbox` / `learning` / `draft` / `ready` / `filed` |
| `tags` | 只能来自 `System/Taxonomy.md`，只表达主题 |

### 处理强度

| 内容 | 处理 |
| :-- | :-- |
| 用户写的（`origin: human`、source 的「我的笔记」） | 只改错别字、标点、格式 |
| 外部原文（source 的「正文」） | 只清理杂质和格式 |
| AI 写的（摘要区块、`origin: agent`） | 可以完整润色 |

## 5. AI 层分工

| 组件 | 负责 |
| :-- | :-- |
| LLM（Agent 当前模型） | 理解、摘要、判断相关性、润色、起标题 |
| `vault-index.mjs` | 列出待处理文件、关键词召回相关候选、URL / 标题查重、标签统计、反向链接 |
| `AGENTS.md` | 共享规则 |
| `System/Memory/preferences.md` | 用户偏好，用户纠正时 AI 追加 |

**模型切换**：现阶段所有 AI 工作都由 Agent 完成，换模型 = 换 Agent 的模型。后续无人值守的后台任务（RSS 筛选、视频 / PDF 总结）统一走 **OpenAI 兼容接口**，用 `baseURL` 切换云端或本地（Ollama `http://localhost:11434/v1`、LM Studio）。

## 6. 路线图

| 阶段 | 内容 | 状态 |
| :-- | :-- | :-- |
| Phase 1 | 目录、模板、Home（Bases）、规则、`weave-triage` / `weave-file` / `weave-agent-note`、索引脚本；跑通 ② 手写和 ③ Agent 两条通道 | ✅ 已完成并实测 |
| Phase 2 | RSS AI 筛选 `packages/rss` + `weave-rss`（对接 RSS Dashboard）；视频/PDF 总结 `packages/media` + `weave-video` / `weave-pdf` | ✅ 已完成并实测 |
| Phase 3 | 浏览器剪藏扩展 `packages/web-clipper`（Weave Clipper，MV3，站点规则 + Readability 提取正文、下载图片、保存原档，通过 Local REST API 写入 Inbox） | ✅ 已完成并实测 |
| Phase 4 | Obsidian 插件 `packages/obsidian-plugin`（Weave）：Bento 工作台主页、一键"学 / 不学 / 入库"、可视化配置同步 `Config.md` | ✅ 已完成并实测 |
| Phase 5 | 旧 Vault 迁移：批量补 frontmatter、规范标签 | |
| 待定 | 日常 / 任务：日计划、没完成的待办自动挪到第二天、周回顾 | |
