# Weave 剪藏（浏览器扩展）

一键提取网页正文、把图片下载到本地，存进 Vault 的 `Inbox/`，格式符合 [AGENTS.md](../../AGENTS.md) 的规范。摘要、标签交给 `weave-triage`。

## 安装（一次性）

1. **Obsidian**：安装并启用社区插件 **Local REST API**，在插件设置里打开 *Enable Non-encrypted (HTTP) Server*，复制 API Key
2. **构建**：`cd packages/web-clipper && npm install && npm run build`
3. **加载**：`chrome://extensions`（Edge 是 `edge://extensions`）→ 打开开发者模式 → 加载已解压的扩展程序 → 选 `dist/`
4. **设置**：点扩展图标 → 右上角齿轮，粘贴 API Key，点「测试连接」

> [!NOTE]
> 想用 HTTPS：接口地址填 `https://127.0.0.1:27124`，并把插件设置里下载的证书安装到「受信任的根证书颁发机构」，然后重启浏览器。

改了代码后重新 `npm run build`，再到扩展页点刷新按钮。

## 使用

| 操作 | 效果 |
| :-- | :-- |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> | 直接保存当前页，右下角弹出提示 |
| 点扩展图标 | 小窗：改标题、写一句想法、选择只存选中内容 → 保存 |
| 右键 →「剪藏此页」/「剪藏选中内容」 | 同快捷键 |

保存时 Obsidian 要开着。每次剪藏会写入：

```
Inbox/<标题>.md                  笔记（status: inbox，等 weave-triage 处理；B 站视频为 origin: video）
Attachments/<标题>/20261202-153835-01.jpg …  图片（带时间戳防撞名）
Attachments/Clips/<标题>.html    原档（正文 HTML；B 站视频存为 <标题>-transcript.md）
```

> 在已登录 B 站的浏览器里打开 B 站视频页，直接按 <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> 或点图标即可复用当前登录态提取 AI/CC 字幕并带可点击时间戳存进 `Inbox/`。

## 开发

```powershell
npm run typecheck        # 类型检查
npm test                 # 单元测试 + 真实网页样本
npm run fetch-fixtures   # 重新下载真实网页样本到 test/fixtures/（不提交到 Git）
npm run watch            # 改代码自动重新构建
```

| 文件 | 作用 |
| :-- | :-- |
| `src/content/rules.ts` | **站点规则**：哪个网站提取得不好，在这里加一条（正文选择器、标题、作者、要删除的元素） |
| `src/content/preprocess.ts` | 懒加载图片、代码块（语言、行号、逐行 `<code>`）、数学公式、相对链接 |
| `src/content/extract.ts` | 选择正文：选中内容 → 站点规则 → Readability → 整页 |
| `src/content/markdown.ts` | Turndown 转 Markdown，图片换成占位符 |
| `src/lib/clip.ts` | 保存流程：查重名 → 下载图片 → 原档 → 笔记 |
| `src/lib/vault.ts` | Local REST API 客户端 |
| `src/background.ts` | 快捷键、右键菜单、注入内容脚本、页面提示 |

### 已测试的网站
- 真实网页：Paul Graham、阮一峰的网络日志、MDN、少数派、CSDN
- 构造的样本：微信公众号（懒加载图片、逐行代码块、防盗链）、知乎公式、KaTeX、MathJax
- 知乎、掘金、微信公众号还没有用真实页面测试过，需要你在浏览器里试；提取得不好就把网址发给 Agent，加一条站点规则
