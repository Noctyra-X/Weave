---
name: weave-diagram
description: 为 Obsidian / Weave（思纬）笔记生成高颜值、零语法报错、明暗双主题兼容的 Mermaid 流程图、架构图、时序图、状态图与 ER 图（支持现代极简、手绘白板 look:handDrawn、直角架构、流动连线动画 animate:true）；也支持把已有杂乱 Mermaid 重新梳理美化或直接插入指定笔记。用户说"画个流程图"、"画个架构图"、"用 Mermaid 画一下"、"画个手绘风流程图"、"加流动动画"、"美化这个 Mermaid"、"给这篇笔记配张图"时使用。
---

# weave-diagram：Obsidian 规范 Mermaid 绘图

目标是产出**结构清晰、语法零报错、在 Obsidian 亮/暗主题与默认正文列宽下都美观易读**的 Mermaid 图表，彻底避免“线条乱穿、括号报错、暗色模式字看不清、横向压成蚂蚁字”。

## 1. 图表类型选择

| 场景 | 图表类型 | 默认方向 / 建议 |
| :-- | :-- | :-- |
| 业务流程、决策分支、算法逻辑、系统架构 | `flowchart` | 节点 > 4 个优先 `TD`（适配 Obsidian 640–700px 正文列宽）；3–5 步短主链可用 `LR` |
| 多角色/前后端/API 调用交互 | `sequenceDiagram` | 开启 `autonumber`，参与者用 `participant A as 中文名` |
| 状态流转、订单/文档生命周期 | `stateDiagram-v2` | 标注清晰触发事件，起止用 `[*]` |
| 数据库表 / 领域模型关系 | `erDiagram` | 只列关键字段，避免把整张表 30 列全塞进去 |
| 代码模块 / 类继承与依赖 | `classDiagram` | 只展示核心类与关键方法 |

> 若用户要画的是**发散型思维导图**且在 Weave 笔记库里使用，可顺带提示：用 ` ```wmm `（Weave MindMap 内嵌代码块）支持拖拽/折叠/点击双链，体验比 Mermaid `mindmap` 更好。

## 2. 构图与可读性规范

1. **克制节点数**：单张图控制在 **5–14 个核心节点**。逻辑超过 15 步时，主动拆为「总览图 + 关键子流程」，或用 2–3 个 `subgraph` 分层归组（避免深层嵌套）。
2. **文案精炼**：节点正文控制在 **4–14 个汉字**，需要补充说明时用 `<br/>` 分成两行（第一行主标题、第二行短补充），不要把整段话塞进节点。
3. **语义形状一致**（`flowchart`）：
   - 起止 / 外部入口：圆角胶囊 `(["开始"])`
   - 普通处理步骤：圆角矩形 `("处理步骤")`
   - 条件判断：菱形 `{"是否通过？"}`
   - 数据存储 / 文件 / 数据库：圆柱 `[("PostgreSQL")]`
   - 子系统 / 外部服务：双边框 `[["外部 API"]]`
   - **Mermaid v11 扩展形状**（Obsidian 1.7+ 原生支持，按需选用）：
     - 单文档 / 多文档：`A@{ shape: doc, label: "规范文档" }` / `docs`
     - 微服务 / 预处理：`B@{ shape: hex, label: "鉴权服务" }`
     - 等待 / 队列：`C@{ shape: delay, label: "消息队列" }`
4. **减少交叉连线**：按主流程从上到下（主干居中/靠左，异常分支统一收拢到右侧），相同流向的节点先定义再连线。

## 2.5 风格预设与流动连线动画（Mermaid v11 / Obsidian 原生）

按用户需求在代码块顶部用 `--- config ---` 切换风格，不指定时默认用**现代极简**：

| 风格 | 适用场景 | 顶部配置 / 关键语法 |
| :-- | :-- | :-- |
| **现代极简（默认）** | 日常笔记、常规业务流程 | `look: classic` + `curve: basis` + 柔和语义 `classDef` |
| **手绘白板风** | 思路草图、头脑风暴、概念图 | `look: handDrawn`（类似 Excalidraw 手绘质感） |
| **动态数据流风** | 数据管道、请求链路、主干强调 | 给主路径连线命名并开动画：`A e1@==> B` + `e1@{ animate: true }`（可选 `animation: fast` / `slow`） |
| **正式架构直角风** | 系统架构、分层拓扑、多分支 | `curve: stepAfter`（规整直角折线），节点多或交叉多时加 `layout: elk` |

**动画与兼容性规则**：
- **克制使用动画**：只给**主干路径 / 数据流向**加 `animate: true`，分支与异常回退保持静止，避免整张图闪烁刺眼。
- **边 ID 命名**：边 ID 统一用 `e1, e2, e3...`，绝不与节点 ID 重名。
- **平台兼容**：写入 Obsidian 笔记可放心用 `look: handDrawn` 与 `animate: true`；若目标文件是 GitHub `README.md` 等对外文档，优先省略 `animate: true` 以确保各平台渲染一致。

手绘风 + 流动动画头部写法示例：
```mermaid
---
config:
  look: handDrawn
  flowchart:
    curve: basis
---
flowchart TD
    a(["触发输入"]) e1@==> b("核心处理")
    b e2@==> c(["输出结果"])
    e1@{ animate: true }
    e2@{ animate: true, animation: fast }
```

## 3. Obsidian Mermaid 防错铁律（必守）

1. **节点 ID 只用纯 ASCII 字母/数字/下划线**（如 `start_node`, `check_auth`, `save_db`）：
   - 绝不用中文、空格或连字符做 ID。
   - **严禁使用小写 `end` 作为节点 ID**（Mermaid 保留关键字，会直接报错；改用 `finish` / `done`）。
2. **所有含中文、空格或标点的标签一律加双引号**：
   - 正确：`A["用户提交 (JSON)"]`、`B{"校验: 是否有效?"}`、`C["保存至 Assets/Inbox/"]`
   - 节点文本内如需引号，一律使用中文引号 `「」`，绝不在双引号内再写未转义的 `"`。
3. **连线标签同样加双引号**：`B -->|"是"| C`、`B -->|"失败 / 超时"| E`。
4. **禁用危险 HTML**：除 `<br/>` 换行外，不写 `<div>`、`<span>`、`<script>` 等 HTML 标签。
5. **代码块格式**：` ```mermaid ` 前后各留一行空行；若需放进 Obsidian 折叠 Callout 内，每行加 `> ` 前缀。

## 4. 明暗双主题兼容配色模板（`flowchart` 推荐）

不要使用刺眼荧光色，也不要漏写文字颜色（否则在 Obsidian 暗色主题下文字可能发灰看不清）。给有语义区分的节点附上以下柔和 `classDef`（只在需要区分角色/状态时使用，避免整张图花哨）：

```mermaid
flowchart TD
    start(["开始触发"]) --> step1("核心步骤<br/>简短说明")
    step1 --> judge{"条件是否满足？"}
    judge -->|"是"| ok("执行成功")
    judge -->|"否"| err("降级 / 重试")
    ok --> finish(["结束"])
    err --> finish

    classDef entry fill:#e0e7ff,stroke:#6366f1,color:#1e293b,stroke-width:1.5px
    classDef proc fill:#f1f5f9,stroke:#64748b,color:#0f172a,stroke-width:1.2px
    classDef decide fill:#fef3c7,stroke:#d97706,color:#1e293b,stroke-width:1.5px
    classDef success fill:#dcfce7,stroke:#16a34a,color:#14532d,stroke-width:1.5px
    classDef warn fill:#fee2e2,stroke:#dc2626,color:#7f1d1d,stroke-width:1.5px

    class start,finish entry
    class step1 proc
    class judge decide
    class ok success
    class err warn
```

`subgraph` 样式（按需使用）：
```mermaid
style sub_id fill:#f8fafc,stroke:#cbd5e1,stroke-dasharray:4 4,color:#475569
```
> 若用户偏好极简原生风格（完全跟随 Obsidian 主题自带配色），省略 `classDef` 即可。

## 5. 输出前自检清单

输出代码前逐条检查：
- [ ] 无裸 `end` 节点 ID，全部节点 ID 与边 ID（`e1, e2...`）均为 ASCII 且互不重名
- [ ] 所有含中文/括号/冒号/斜杠的节点与连线文字均用双引号包裹
- [ ] `subgraph ... end` 成对闭合，无孤立悬空节点
- [ ] 方向与风格合理（超过 4 节点优先 `TD`；若开 `animate: true` 仅用于主路径，且面向 GitHub README 时已做兼容处理）
- [ ] 只基于用户提供的真实逻辑或代码事实画图，不凭空编造不存在的步骤

## 6. 写入 Weave 笔记（仅当用户要求保存/插入时）

- **默认**：直接在对话里输出可直接复制的 ` ```mermaid ` 代码块 + 1–2 句关键路径说明。
- **用户要求写入指定笔记或存成新笔记时**：
  1. 先运行 `node scripts/vault-index.mjs where` 定位当前绑定的 `<vaultPath>`（遵循 `AGENTS.md` 安全规则，不改 `Assets/Plans/`，不删文件）。
  2. 插入已有笔记时，只做最小局部追加，并在 ` ```mermaid ` 代码块上下各留空行。
  3. 存成新笔记时，按 `weave-agent-note` 规范写入 `Workbench/<标题>.md`。
