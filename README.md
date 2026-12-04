<div align="center">

<img src="assets/brand/heron-logo.svg" alt="Heron" width="96" height="96" />

<h1>Heron</h1>

<p><strong>一直在，只关于你 —— 运行在本地的常驻个人 AI Agent</strong></p>

<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-0f766e?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.9-0d9488?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" /></a>
  <a href="docs/sources.md"><img src="https://img.shields.io/badge/%E5%86%85%E7%BD%AE%E6%8F%92%E4%BB%B6-46%20%E4%B8%AA%20%C2%B7%2095%20%E5%B7%A5%E5%85%B7-14b8a6?style=flat-square" alt="46 Plugins 95 Tools" /></a>
  <a href="docs/memory-rsi.md"><img src="https://img.shields.io/badge/Memory%20RSI-4%E5%B1%82%E6%B7%B7%E5%90%88%E8%AE%B0%E5%BF%86-0369a1?style=flat-square" alt="Memory RSI" /></a>
  <a href="https://github.com/lianzheng95/heron-agent/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/lianzheng95/heron-agent/ci.yml?branch=main&amp;style=flat-square" alt="CI" /></a>
  <a href="docs/CHANGELOG.md"><img src="https://img.shields.io/badge/version-0.9.0-0f766e?style=flat-square" alt="v0.9.0" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-334155?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
  &nbsp;|&nbsp;
  <a href="#项目简介">项目简介</a> ·
  <a href="#heron-agent-设计">Agent 设计</a> ·
  <a href="#如何安装及启动">快速启动</a> ·
  <a href="#使用样例">使用样例</a> ·
  <a href="#许可证">许可证</a>
</p>

</div>

---

## 项目简介

**Heron** 是一个 **本地优先（Local-First）、7×24 常驻运行（Always-On）** 的个人 AI Agent 开源框架。

它不是一次性问答聊天框，也不是脆弱的定时脚本，而是驻留在你电脑里的专属数字助理：实时响应你的对话提问，持续替你盯紧几十个信息源，挑出真正值得看的内容，自动沉淀为**日报 / 周报**，并在长期协作中越用越懂你。

- **常驻编排 + 独立 Worker**：对话编排器实时响应问答与派发；监控、定时与一次性任务交由隔离的短生命周期 Worker 进程在后台稳健执行，关闭网页照常运行。
- **46 个热插拔信息源与工具插件**：覆盖邮箱、飞书、钉钉、企微、GitHub、Obsidian、Notion、语雀、高德地图、arXiv、账单与健康数据，界面内一键启停与连接测试，**零脆弱爬虫、零封号风险**。
- **34 个专业工作台，每个工作台一段独立对话**：金融、咨询、营销、设计、教育、医疗、法律、产品、研发、数据、写作、媒体、生活服务等场景预置岗位说明、入口任务和技能。**Agent 能力** 区新增与插件并列的 **工作台** 按钮；进入目录选择场景、配置要求和技能后点「开启对话」，这段对话会合并进左侧「对话」列表，标题下面带小图标和「工作台 · 场景」提示，消息、上下文和产物独立保存，结果可保存为 Markdown / Word / Excel / PPT / 网页。
- **越用越懂你的 4 层 Memory RSI**：融合精确规则匹配与双语语义检索，自动去重合并、纠错覆写、艾宾浩斯遗忘与权重自调优。
- **全链路溯源与简报沉淀**：严格遵循 `对话 → 任务（收件箱 / 处理结果）→ 简报（日报 / 周报）→ 收藏` 闭环，每条任务、结果与记忆均持久化来源标签，一键回溯上游。
- **完全本地优先**：单机 SQLite（WAL）存储，服务仅绑定 `127.0.0.1`，密钥仅留存本地 `data/users/<name>/config.json`，支持预算上限、静音时段与外发前人工审批。

---

## Heron Agent 设计

Heron 采用 **控制面（Control Plane）与任务面（Task Plane）解耦** 的双平面架构：

```mermaid
flowchart LR
  subgraph Sources["46 个热插拔插件（拉取 / 推送）"]
    S1["消息与邮件<br/>IMAP · 飞书 · 钉钉 · 企微 · Telegram · Slack"]
    S2["知识与效率<br/>Obsidian · Notion · 语雀 · Todoist · 滴答 · CalDAV"]
    S3["研发与生活<br/>GitHub · GitLab · Sentry · arXiv · 高德 · 汇率 · 天气"]
  end

  subgraph CP["常驻控制面（127.0.0.1 · SQLite WAL）"]
    CHAT["对话编排器<br/>实时问答 · 创建任务/计划"]
    INBOX["统一收件箱<br/>去重事件 · 手动/自动分派"]
    QUEUE["持久化调度队列<br/>租约恢复 · 限流 · 预算守卫"]
    MEM["4 层 Memory RSI & 历史日志<br/>USER.md · 情景/语义记忆 · 来源标签落盘"]
    GW["受控工具网关<br/>SSRF 防护 · 路径隔离 · 审计日志"]
    OUT["简报与外发层<br/>日报/周报 · 收藏 · 审批外发"]
  end

  subgraph TP["隔离任务面"]
    W["独立 Worker 进程<br/>按插件最小工具集 + 步数/费用/时长预算"]
  end

  Sources --> INBOX --> QUEUE --> W
  CHAT --> QUEUE
  MEM <--> CHAT
  MEM <--> W
  W <--> GW
  CHAT <--> GW
  W --> OUT
```

### 核心设计原则

1. **插件化与最小上下文隔离** — 每个插件独立声明配置表单（密钥自动脱敏）、信息源适配器、工具集与专属提示词。Worker 执行任务时只注入所属插件的能力与说明，互不污染上下文。
2. **持久化可靠运行** — 统一收件箱（`UNIQUE(source_id, dedupe_key)`）、带抖动与指数退避的持久化定时器、租约自动恢复、每日花费上限与静音时段，断电或休眠唤醒后无重复风暴。
3. **4 层 Memory RSI（自进化记忆）** —
   - `L0 工作上下文`：当前会话与任务判断标准
   - `L1 情景记忆`：带来源标签的观察、纠错、任务产出与收藏信号
   - `L2 语义记忆`：跨情景归并沉淀的稳定事实与实体偏好
   - `L3 核心画像`：人类可直接编辑与回滚的 `USER.md` + `PROGRESS.md` + 每日溯源日志 `memory/journal/YYYY-MM-DD.md`
4. **全链路血缘（Provenance）** — 从对话创建的关注任务、定时计划、一次性任务，到收件箱事件、处理结果、日报/周报与收藏夹，全链路写入 `originChatSessionId / monitorId / scheduleId / eventId / provenanceTags`，支持界面双向一键回溯。

### 内置插件生态速览（46 个插件 · 95 个工具）

| 分类 | 代表内置插件 |
|---|---|
| **通讯与邮件** | 实时 IMAP 邮箱（内置网易 163/126/Yeah、QQ、Gmail、Outlook）、飞书长连接、钉钉、企业微信、Telegram、Slack、通用 Webhook、本地邮件/微信归档 |
| **知识与效率** | Obsidian 本地库、Notion、语雀、Todoist、滴答清单、Linear、Raindrop 书签、Readwise、CalDAV / ICS 日历 |
| **研发与运维** | GitHub、GitLab、npm / PyPI + OSV 漏洞、站点可用性与 TLS 证书巡检、Sentry、Jira、网页变更监测、Hacker News、V2EX |
| **学术与生活** | arXiv、Hugging Face、OpenReview & PubMed、YouTube、Reddit、播客、RSS、高德通勤、天气、汇率/加密行情、Steam、支付宝/微信/Beancount 账单、Apple 健康 |

> 完整插件与工具清单见 [`docs/sources.md`](docs/sources.md)，自定义插件开发见 [`docs/plugins.md`](docs/plugins.md)。

---

## 如何安装及启动

### 环境要求

- **Node.js ≥ 24**（内置 `node:sqlite`，无需额外安装数据库或原生编译工具）

### 1. 克隆与安装

```bash
git clone <repository-url>
cd heron-agent
npm install
```

### 2. 启动服务

**开发模式**（前后端热重载）：

```bash
npm run dev
```

**生产模式**（编译并启动本地服务）：

```bash
npm run build
npm start
```

启动后在浏览器打开 **http://127.0.0.1:8787**：

1. 输入一个本地用户名即可开始（多用户本地目录隔离，无云端账号依赖）。
2. 在左侧栏 **系统 → 设置** 中填写你的模型 API Key（支持 DeepSeek 与 Anthropic；也可先开启「演示模式」零成本体验）。
3. 在左侧栏 **Agent 能力 → 插件** 中按需启用信息源或工具，点击「测试连接」即刻生效。

### 3. 7×24 后台常驻运行（可选）

```bash
# 带崩溃自动拉起与指数退避的本地守护进程
npm run daemon

# 停止守护进程
npm run daemon:stop

# Windows 开机自启 / 桌面托盘（可选）
npm run autostart:install
npm run tray
```

### 4. 桌面应用（Desktop APP）

桌面版与 Web 版共用同一份服务端与前端构建，Electron 只负责窗口、托盘与本地服务生命周期：

```bash
npm run desktop        # 构建并打开桌面应用
npm run desktop:pack   # 免安装目录 release/win-unpacked/
npm run desktop:dist   # Windows 安装包 + 便携版，输出到 release/
```

- 安装版数据在 `%APPDATA%\Heron\data`；开发模式沿用仓库 `data/`。
- 关闭窗口会隐藏到托盘，本地服务继续运行；托盘可打开数据/日志目录、切换开机启动、退出。
- 导出 Markdown/JSON 直接保存到系统下载目录并弹出通知；对话、关注任务、简报、插件、自进化、设置、工作台全部与 Web 版一致。
- 构建未签名，Windows SmartScreen 可能提示；国内网络可用 `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` 镜像加速。
- 详细说明见 [`docs/desktop.md`](docs/desktop.md)。

### 5. 工作台（Workbench）

「Agent 能力」区新增 **工作台** 按钮（与插件、自进化并列）。点击进入工作台目录，选择场景 → 配置名称、工作要求和技能 → 点 **开启对话**。这段对话会直接合并进左侧「对话」列表，标题下带场景小图标和「工作台 · 场景」提示；点开就是这段对话加交付物画布。

- 34 个专业场景：金融投研、咨询顾问、财务分析、会计、市场营销、创意设计、电商运营、教学备课、医疗健康、科研学术、法律合规、人力资源、行政办公、产品经理、软件研发、编程开发、项目管理、数据分析、运营增长、内容写作、媒体新闻、翻译本地化、销售商务、正式材料、客户支持、求职招聘、个人助理、高校学生、新媒体创作、剧情创作、视频组装、游戏制作、出行规划、家居装修。
- 选择场景后先配置：名称、工作要求、启用技能都可以改；已创建的工作台再次点「配置 / 继续」可以调整，不会丢失已有对话和产物。
- 18 个可组合技能：深度调研、数据分析、表格处理、长文档、演示文稿、网页制作、摘要、翻译、审阅、会议纪要、计划拆解、创意 Brief、商务沟通、技术方案、事实核查、访谈问卷、模拟演练等。
- **豆包工作 22 个工作台覆盖率 22/22**：其中正式材料、编程开发、会计是 11 月 23 日官方 22 个工作台截图里新增核对到的三个独立场景；其余方向由同名或更细的 Heron 场景承接，完整对照见 [`docs/doubao-workbench-coverage.md`](docs/doubao-workbench-coverage.md)。
- 其中高校学生、新媒体创作、剧情创作、视频组装、游戏制作、出行规划、家居装修是参照豆包工作首批工作台方向补齐的场景；财务行政、产品项目等仍保留 Heron 更细的拆分（财务分析/行政办公、产品经理/项目管理）。
- 对话旁是交付物画布：6 种交付格式 Markdown、网页、CSV、Excel、Word、PowerPoint，支持预览、下载、删除；回复可一键“保存为产物”。
- 每个工作台对话是独立会话，普通对话和不同工作台之间消息隔离；首页普通聊天的兜底逻辑不会接到工作台会话。
- 每个工作台可独立改名、改要求、置顶、复制、分享配置和删除；删除时会一并删除其专属对话与产物。
- 详细说明见 [`docs/workbench.md`](docs/workbench.md)。

---

## 使用样例

在 **对话** 中直接用自然语言指挥 Heron，它会自动配置信息源、创建常驻任务或定时计划，并把所有产出沉淀到对应任务与简报中：

### 样例 1：搭建个人 AI 论文与开源雷达
> **你**：「帮我长期盯 arXiv 上的 Agent 和 Memory 相关新论文，以及 `owner/repo` 的新 Release，只保留有开源代码或明显方法创新的，用中文 200 字内讲清动机和结论。」
>
> **Heron**：自动创建信息源与关注任务并开始持续轮询；新内容先进入该任务的 **收件箱**，经 Worker 筛选后写入 **处理结果**，并附上 `来自对话`、`任务`、`来源` 标签。

### 样例 2：每日通勤与邮箱待办汇总
> **你**：「每天早上 8:30 帮我查一下高德通勤路况，并结合 IMAP 邮箱和滴答清单里今天到期的事项，整理一份简洁晨报。」
>
> **Heron**：自动创建每日 `08:30` 的定时计划，并关联当前对话血缘；到点自动执行并将结果沉淀到 **定时与一次性任务** 与 **日报**。

### 样例 3：临时派发一次性调研任务
> **你**：「帮我读一下这篇技术文章 `https://example.com/post`，提炼 3 条对我们架构有启发的设计点，跑完放进结果里。」
>
> **Heron**：立即派发高优先级一次性 Worker 在后台执行，无需阻塞当前对话；完成后可直接点 **★ 收藏** 或点击 **问 Agent** 继续追问。

### 样例 4：按天 / 按周复盘（简报工作区）
- 打开左侧栏 **简报 → 日报**，查看今日各任务的完成与跳过记录，一键导出 Markdown。
- 打开左侧栏 **简报 → 周报**（或直接在对话中说「给我一份本周周报」），查看周一～周日产出分布、近 4 周趋势对比、来源占比、花费统计与本周收藏精选。

---

## 隐私与安全

- **仅本地监听**：默认绑定 `127.0.0.1:8787`，无遥测上报、无第三方云端托管。
- **密钥隔离**：API Key 与插件凭证仅存于本地 `data/users/<name>/config.json`（已纳入 `.gitignore`），永不写入 SQLite，也不会下发给隔离 Worker 进程。
- **多层边界防护**：内置公网 SSRF 防护（`server/net.ts`）、本地目录 `realpathSync` 越界阻断、单次运行步数/费用/时长预算守卫，以及外发前人工审批机制。

---

## 相关文档

| 文档 | 内容 |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | 架构设计与控制面 / 任务面详解 |
| [`docs/sources.md`](docs/sources.md) | 46 个内置插件与 95 个工具完整清单 |
| [`docs/plugins.md`](docs/plugins.md) | 插件 SDK 与自定义插件开发指南 |
| [`docs/desktop.md`](docs/desktop.md) | 桌面应用架构、托盘/自启、打包与测试 |
| [`docs/workbench.md`](docs/workbench.md) | 34 个专业工作台、技能、产物格式与 API |
| [`docs/doubao-workbench-coverage.md`](docs/doubao-workbench-coverage.md) | 豆包工作 22 个工作台与 Heron 的逐一对照 |
| [`docs/memory-rsi.md`](docs/memory-rsi.md) | 4 层 Memory RSI 记忆引擎设计规范 |
| [`.github/SECURITY.md`](.github/SECURITY.md) | 安全模型与漏洞反馈说明 |
| [`docs/CHANGELOG.md`](docs/CHANGELOG.md) | 版本演进与更新日志 |

---

## 许可证

本项目基于 **[MIT License](LICENSE)** 开源，欢迎自由使用、修改与贡献 PR / Issue。
