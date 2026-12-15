<div align="center">

<img src="assets/brand/heron-logo.svg" alt="Heron" width="96" height="96" />

<h1>Heron</h1>

<p><strong>一直在，只关于你 —— 运行在本地的常驻个人 AI Agent</strong></p>

<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-0f766e?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="https://github.com/lianzheng95/heron-agent/releases"><img src="https://img.shields.io/badge/version-1.0.8-0f766e?style=flat-square" alt="v1.0.8" /></a>
  <a href="https://github.com/lianzheng95/heron-agent/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/lianzheng95/heron-agent/ci.yml?branch=main&amp;style=flat-square" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-334155?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
  &nbsp;|&nbsp;
  <a href="#heron-是什么">简介</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#配置">配置</a> ·
  <a href="#文档">文档</a>
</p>

</div>

---

## Heron 是什么

**当前版本 v1.0.8**（v1.0.0 是第一个正式发布版本）。

Heron 是一个跑在你电脑里的常驻个人 AI Agent：它会一直在，替你盯着信息源、执行任务、写日报周报，并在长期相处中记住你。

- **本地优先**：数据、密钥、记忆全部保存在本机 `workspace/<用户名>/`，服务只监听 `127.0.0.1`，无遥测上报。
- **常驻运行**：桌面端常驻托盘，关掉窗口也继续工作；重启、休眠、断网后任务自动续跑。
- **不是聊天框**：对话、任务、收件箱、简报、收藏形成闭环，每条结果都能回溯到来源。

## 核心能力

### Agent 运行时

- **对话编排 + 独立 Worker**：对话实时响应；监控、定时、一次性任务交给隔离的短生命周期 Worker 执行，带步数 / 费用 / 时长预算。
- **可靠调度**：统一收件箱去重、持久化定时器（抖动 + 指数退避）、租约自动恢复、每日花费上限、静音时段。
- **多模型路由、按节点绑定与 Fork**：按服务商配置 API Key 即可解锁该服务商旗下全部模型；支持区分配置**默认编排模型**与**默认执行模型**，并在会话内按会话/消息节点独立切换模型；任意消息位置可 Fork 成新分支并继承该节点模型。
- **全链路溯源**：对话 → 任务 → 收件箱 → 处理结果 → 日报/周报 → 收藏，全程带来源标签，界面一键回溯。

### 信息源与工具（60 个插件 · 230 个工具）

| 分类 | 覆盖 |
|---|---|
| 通讯与邮件 | IMAP 邮箱（163/QQ/Gmail/Outlook 等）、飞书、钉钉、企业微信、Telegram、Slack、Webhook |
| 知识与效率 | Obsidian、Notion、语雀、Todoist、滴答清单、Linear、Readwise、Raindrop、CalDAV |
| 研发与运维 | GitHub、GitLab、npm/PyPI 漏洞、站点与证书巡检、Sentry、Jira、Hacker News、V2EX |
| 金融、学术与生活 | **A 股实时行情与多因子量化盯盘**（免 Key 双源报价/前复权 K 线、技术因子评分与买卖价/仓位提醒，严禁代客下单）、汇率与加密行情、arXiv、Hugging Face、PubMed、YouTube、Reddit、播客、RSS、高德、天气、账单、健康 |
| 抢购与招聘常驻 | **淘宝/京东旗舰店常驻抢购盯加货与自动加购提醒**（本机一键扫码连接登录态、免联盟密钥搜单品、30 秒高频蹲守无货加货，放货瞬间自动加购并推送系统通知，严禁自动结算付款）、**BOSS 直聘/脉脉简历前置交互与五维岗位匹配**（支持上传 PDF/Word/Markdown 简历）、12306、机票酒店、美团、大众点评 |

插件可在界面内一键启停与连接测试，也可按 [插件文档](docs/plugins.md) 自己写。

### 工作台（34 个场景）

金融投研、咨询、财务、会计、营销、设计、电商、教学、医疗、科研、法律、HR、产品、研发、项目管理、数据分析、写作、媒体、翻译、销售、求职、个人助理等。

- 每个工作台是**独立对话**，拥有自己的要求、技能与产物画布。
- 产物可保存为 Markdown / 网页 / CSV / Excel / Word / PowerPoint，并可直接导入在线文档继续编辑。

### 在线文档 / 表格 / 演示

内置严格对标飞书云文档、电子表格、幻灯片的三大办公应用，沉浸式单顶栏与嵌套云空间文件夹树统一串联，同一套能力以 **107 个 Agent 工具**完整暴露给 Heron。

- **文档**：块级写作、划词悬浮工具栏、行内独立字号、分类 `/` 斜杠菜单、离线 Mermaid 流程图/思维导图/时序图、14 色高亮块、带引用划词评论、大纲、版本历史、Word / Markdown 导入导出。
- **表格**：多工作表与标签配色、116 个内置函数、智能公式补全与参数提示、点选单元格引用与 `F4` 绝对引用切换、格式刷、条件格式、胶囊下拉验证、透视表与图表、10 套带公式行业模板、Excel / CSV 导入导出。
- **演示**：8 种版式、6 套主题、双击形状内嵌文字、空白框选与多选浮动栏、画布缩放与图片粘贴/拖拽上传、元素动画与页间切换、全屏网格总览与画笔批注放映、PPTX 导入导出。

### 记忆与简报

- **4 层 Memory RSI**：工作上下文 → 情景记忆 → 语义记忆 → 核心画像，自动去重合并、纠错覆写、按遗忘曲线调整权重。
- **全场景操作抓取与无飞书本机文件 Diff 感知**：不仅自动捕获 Heron 内部应用全部用户操作（在线办公、工作台、监控/定时任务、对话指令、收藏、画像与插件），还能在未接入飞书时自动感知本机外部（桌面、文档、系统最近打开 `.lnk` 及绑定工作区）新建或修改的 `.pptx / .docx / .xlsx / .pdf` 与代码文档，生成**类 `git diff` 结构化变更摘要**（如幻灯片页数与标题增删、单元格/公式增量、`+N / -M` 行及 Git 提交统计），按 30 分钟滚动会话合并后供主对话、`list_activities` 工具与后台任务实时感知。
- **核心画像与简历可编辑**：`memory/USER.md` 与 `memory/RESUME.md` 均保存在本地，随时查看、修改、回滚。
- **日报 / 周报**：自动沉淀每天、每周的监控产出、全系统操作与文件 Diff 汇总及花费，支持分类筛选、变更胶囊展示、应用内一键深链回跳与导出 Markdown。

### 桌宠

- **50 个场景动画**：50 个 Seedance 透明视频场景（24fps，含 10 个由第一代逐帧升级），覆盖 Agent 状态、鼠标交互、闲时生活、节日天气。
- 与真实状态联动（思考 / 回复 / 工作 / 订票 / 夜间守夜），支持悬停、点击、拖拽、双击、右键、表扬与批评；支持上传自定义形象并结合视频生成模型 API 一键生成专属桌宠动画。
- 生成资产体积较大不入库，克隆后按 [桌宠动画文档](docs/pet-animations.md) 本地生成；缺失时自动回退静态立绘。

### 桌面端

- Electron 桌面应用：系统托盘、开机自启、原生菜单、无边框标题栏、崩溃自愈。
- **自动更新**：启动与每日检查 GitHub Releases，SHA-256 校验后安装，workspace 数据不随程序升级丢失。

## 快速开始

### 环境要求

- **Node.js ≥ 24**（内置 `node:sqlite`，无需另装数据库）
- npm（随 Node 附带）
- Windows / macOS / Linux

### 源码运行

```bash
git clone https://github.com/lianzheng95/heron-agent.git
cd heron-agent
npm install
npm run desktop        # 编译并启动桌面端
```

> 国内网络下载 Electron 较慢时，可先设置镜像：
> `ELECTRON_MIRROR`、`ELECTRON_BUILDER_BINARIES_MIRROR`（见 [docs/desktop.md](docs/desktop.md)）。

### 打包桌面端

| 命令 | 产物 | 说明 |
|---|---|---|
| `npm run desktop:pack` | `release/win-unpacked/Heron.exe` | 免安装目录，约 1 分钟，适合本机自测 |
| `npm run desktop:dist` | `release/Heron-<version>-Setup.exe` | 正式安装包（Windows NSIS） |

macOS / Linux 分别在对应系统上打包，产出 `.dmg` / `.zip` / `.AppImage` / `.tar.gz`。

安装包请从 [GitHub Releases](https://github.com/lianzheng95/heron-agent/releases) 下载；本地编译产物未启用商业代码签名，Windows SmartScreen 提示时选择「更多信息 → 仍要运行」。

## 配置

复制 `.env.example` 为 `.env` 后按需填写；大部分配置也可以直接在应用内「设置」里完成。

| 变量 | 说明 |
|---|---|
| `PI_PROVIDER` / `PI_MODEL` | 默认模型服务商与模型 |
| `DEEPSEEK_API_KEY` / `ANTHROPIC_API_KEY` | 对应服务商的 API Key（也可在应用内填写） |
| `PORT` | 本地服务端口，默认 `8787` |
| `DATA_DIR` | 数据目录，默认 `./workspace` |
| `DEMO_MODE` | 设为 `1` 可零成本离线体验 |
| `TAVILY_API_KEY` / `BRAVE_API_KEY` | 可选：联网搜索 |
| `GITHUB_TOKEN` | 可选：提高 GitHub 检索限流、检查更新 |

密钥只保存在本机 `workspace/<用户名>/.heron/config.json`，不会写入数据库或发送给 Worker。

### 首次启动

1. 创建本地用户名，自动建立独立目录 `workspace/<用户名>/`。
2. 选择模型服务商并填写 Key，或开启「离线演示模式」。
3. 桌面端关闭后默认留在托盘继续运行；右键托盘图标可退出。

## 目录结构

```text
server/            常驻服务：调度、Worker、插件、记忆、办公套件（TS）
web/               React 界面与三大办公应用
desktop/           Electron 主进程、预加载与托盘
assets/            品牌与桌宠素材
scripts/           构建、打包、桌宠动画生成管线
docs/              架构、插件、办公套件、桌宠与更新日志
workspace/<用户>/  本机用户数据（已 gitignore）
```

## 常用命令

```bash
npm run desktop         # 编译并启动桌面端
npm run build           # 只编译前后端到 dist/
npm run desktop:pack    # 免安装目录
npm run desktop:dist    # 正式安装包
npm run typecheck       # TypeScript 类型检查
npm run check:secrets   # 扫描被 git 跟踪的文件里是否有密钥
```

## 隐私与安全

- **只在本机**：默认绑定 `127.0.0.1:8787`，无遥测、无云端托管。
- **密钥隔离**：API Key 与插件凭据仅存本地，不写 SQLite、不下发 Worker。
- **边界防护**：SSRF 防护、工作目录越界阻断、工具白名单、外发前人工审批。
- **安全反馈**：见 [.github/SECURITY.md](.github/SECURITY.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [v1.0.8 发布说明](docs/releases/v1.0.8.md) | 电商抢购与加购全链路攻坚：消除浏览器指纹冲突与频控指数退避、淘宝+天猫双域会话级 Cookie 保险库与防 2 秒闪退、官方旗舰店别名与多维 SKU 精准加购、源隔离自愈与跨任务切换确认护栏 |
| [v1.0.7 发布说明](docs/releases/v1.0.7.md) | 常驻抢购任务深度升级：本机浏览器一键扫码连接平台、免联盟 Key 搜单品自动绑链、30 秒无货持续盯加货与放货秒加购提醒 |
| [v1.0.6 发布说明](docs/releases/v1.0.6.md) | 四大常驻旗舰场景（A股量化盯盘、旗舰店自动加购抢购、BOSS/脉脉简历匹配、无飞书本地文件与 PPT 类 git diff 感知）与默认推荐 Tips |
| [v1.0.5 发布说明](docs/releases/v1.0.5.md) | 办公套件全面对标飞书升级（文档/表格/演示）与内部应用操作全链路感知、简报深链闭环 |
| [v1.0.4 发布说明](docs/releases/v1.0.4.md) | 48px 标题栏与框架重做、新人引导、任务与会话重排、单列用户配置与双层模型路由 |
| [v1.0.3 发布说明](docs/releases/v1.0.3.md) | 透明彩色图标、工作区选择器重做 |
| [v1.0.2 发布说明](docs/releases/v1.0.2.md) | 图标、更新提速、侧栏与视觉、模型修正 |
| [v1.0.1 发布说明](docs/releases/v1.0.1.md) | 体验修复、日报周报重做与桌宠动画 50/50 |
| [v1.0.0 发布说明](docs/releases/v1.0.0.md) | 首个正式版本、安装包与校验 |
| [更新日志](docs/CHANGELOG.md) | 1.0.8 ～ 1.0.0 与历史版本变更 |
| [架构设计](docs/architecture.md) | 控制面 / 任务面、数据流 |
| [插件与信息源](docs/sources.md) | 60 个插件、230 个工具清单 |
| [插件开发](docs/plugins.md) | 自定义插件 SDK |
| [工作台](docs/workbench.md) | 34 个场景、技能与产物 |
| [办公套件](docs/office-suite/ARCHITECTURE.md) | 文档 / 表格 / 演示架构与 API |
| [记忆引擎](docs/memory-rsi.md) | 4 层 Memory RSI 规范 |
| [桌面端](docs/desktop.md) | 托盘、自启、打包与升级 |
| [桌宠动画](docs/pet-animations.md) | 50 个场景与生成管线 |
| [多 API 与 Fork](docs/multi-api-and-fork.md) | 连接注册表与对话分支 |

## 许可证

[MIT License](LICENSE) © 2026 Heron contributors
