# Heron

> 本地优先、常驻运行的个人助理，住在你自己的机器上。
> 它盯着你关心的来源，只挑出值得看的几条，并且记得你这个人——以月为单位。

Heron 不是"聊天框 + 定时任务"。它由两部分组成：**常驻的控制面**（应用在跑，它就一直在）和**短命的执行面**（每条任务一个进程，跑完就退出）。控制面负责观测、排队、授权、投递；执行面只负责想清楚一条内容，并且不可能超出自己的预算。

- **常驻的那一半**——持久化收件箱、定时器、租约、崩溃恢复、带重试的投递。关掉窗口它照常工作；重启进程，未完成的工作恰好继续一次。
- **个人的那一半**——五维长期画像、每个关注任务的进展笔记，以及每次对话都带着这两者的系统提示。它知道你的目标、偏好和红线，并且会修正自己的记忆，而不是重复犯错。

全部本地：SQLite（WAL）是唯一真相，服务只监听 `127.0.0.1`，没有遥测。

![Heron 首页](screenshots/heron-home.png)

---

## 它能做什么

| | |
|---|---|
| **观测** | arXiv、RSS/Atom、ICS 日历，以及 webhook 推送（通用、飞书、Slack、邮件入站、企业微信、钉钉、如流）。任何一条内容都先进同一个收件箱，再决定去哪。 |
| **判断** | 「关注任务」（Monitor）就是一段用你自己的话写下的长期指令（`intent`），作用在一个或多个来源上。没有产品级的字数、语气、结构规则——intent 就是规格。 |
| **执行** | 每条内容变成一个任务、一个 worker 进程，带能力清单、步数预算、成本预算和墙钟上限。 |
| **记忆** | `PROFILE.md`（身份、目标、关注、输出偏好、边界）注入每一次运行；每个 Monitor 的 `PROGRESS.md` 负责条目之间的连续性。写入有版本、可回滚。 |
| **交付** | 结果按批次成组展示；outbox 负责聚合、审批与重试；每日摘要、每周报告、markdown/JSON 导出、桌面通知。 |
| **随时做一次 / 按时做** | 用 `create_task` 直接排一次性任务（不需要 Monitor 和来源）；说"每天早上 9 点"就建一条计划，到点按同一套流程执行。 |
| **有边界** | 全局暂停、静默时段（只压通知，不压工作）、每日花费上限（当天提醒一次后停止派发）。 |
| **运维** | 运行台：队列、租约、定时器、Inbox、Outbox、待审批、记忆、运行 trace、工具调用审计、Prometheus 指标、`/api/ready`、备份与保留策略。 |

## 快速开始

环境要求：**Node.js ≥ 24**（使用内置 `node:sqlite`），Windows / macOS / Linux 均可。桌面增强（托盘、开机自启、Windows 服务）目前是 Windows 优先。

```bash
git clone https://github.com/lianzheng95/heron-agent.git heron && cd heron
npm install
cp .env.example .env        # 填 DEEPSEEK_API_KEY 或 ANTHROPIC_API_KEY
npm run dev                 # API :8787，界面 :5173
```

打开 <http://127.0.0.1:5173>。首屏会让你输入一个本地用户名；新用户名会自动创建该用户的数据目录。没有密码——这是单机、单用户的软件（见[安全模型](#安全模型)）。

生产构建：

```bash
npm run build
npm start                   # http://127.0.0.1:8787
```

跟它说一句：

> 帮我盯 arXiv cs.CL 上有开源代码的 agent 论文。没有实验章节的跳过；每篇讲清动机、方法和结果，400 字以内。

对话会把它变成一个 Monitor，并给出默认值（每批 5 条、每天 50 条、每条约 $0.003）和大致成本。这些都能在 Monitor 编辑器里改。

## 架构

```
┌──────────────────────────── 控制面（常驻） ───────────────────────────────────┐
│ 来源观测 ──► 收件箱 ──► Monitor 匹配 ──► 队列 ──► 派发                        │
│     ▲                                  │              │                      │
│  定时器（轮询 / 跟进）                    │              ▼                      │
│                                     批次 / session   worker：一条任务一个      │
│ 记忆（画像 + 进展）◄──────────────────────┘              │                      │
│ outbox（聚合 · 审批 · 重试）◄── 结果 ◄───────────────────┘                      │
│ 工具网关（SSRF 防护 · 能力清单 · 审计）◄── IPC ──┘                            │
└───────────────────────────────────────────────────────────────────────────────┘
```

**控制面**——唯一接触数据库和凭据的进程。它拥有调度器、队列、租约、outbox、记忆文件和工具网关，并且从不在两次运行之间保持模型会话。

**执行面**——supervisor 为每条任务 fork 一个 worker。worker 拿到任务、来源、Monitor 的 intent、记忆包和能力清单，返回一段成稿（或带理由的取消），然后退出。它卡住就到墙钟上限被父进程杀掉；机器睡眠时，租约会被续期，或者任务恰好被重新排队一次。

**五个原语**（与 Anthropic 在 [Building always-on agents](https://claude.com/resources/articles/building-always-on-agents) 里描述的一致）：

| 原语 | 实现 |
|---|---|
| **收件箱** | `events` 表，`UNIQUE(source_id, dedupe_key)`；推送与拉取走同一入口；未分派的事件也可见 |
| **定时器** | `timers` 表，确定性抖动、指数退避、错过的周期只计数、绝不重放 |
| **记忆** | `PROFILE.md`（五维、按维度分配提示预算、从最旧淘汰、保留修订历史）与 `monitor/<id>/PROGRESS.md` |
| **权限** | 每个 Monitor 一份能力清单；每次工具调用都过网关并记账；外发消息可选择先审批 |
| **outbox** | 聚合窗口、原子抢占、发送租约、退避重试，本地与 webhook 两个通道 |

### 领域模型

`Source`（从哪来 + 能用什么工具）→ `Event`（收件箱里的一条）→ `Monitor`（你的 intent + 来源 + 节奏 + 工具 + 交付方式）→ `Task`（一条内容，一个 worker）→ `Session`（一批任务，展示成一份报告）→ `Run`（provider、模型、token、成本、trace）。对话是独立的 `ChatSession`/`ChatMessage` 流，每轮带工具轨迹与用量。

### 工具

worker 和对话共用同一个网关，因此共享同一套防护与审计：

`web_fetch`、`citations_lookup`、`github_search_code`、`arxiv_search`、`web_search`（Tavily 或 Brave，额度用完自动换另一个）、`read_file`、`list_files`（限定在 `FILES_ROOT`）、`remember`（无人值守时写长期记忆）、`notify_user`（任务没结束也能先发消息），以及 worker 内的 `finish_task`。

Monitor 的 `tools` 就是它的能力清单。清单之外的调用会被拒绝**并记账**为 `denied`。默认清单是只读、仅网络的三个：`web_fetch`、`citations_lookup`、`github_search_code`。

## 安全模型

Heron 的假设是**一台可信的机器、一个可信的人**。它是本地软件，不是多租户服务。

- 服务只监听 `127.0.0.1`；写请求要过 Origin 白名单。
- 本地用户名决定数据目录，**它不是密码**：任何本机进程知道用户名就能读该用户的数据。不要把端口暴露到网络。
- 模型的 API Key 存在 `data/users/<name>/config.json`（已 gitignore），不进数据库。系统钥匙串集成尚未实现。
- 所有对外 HTTP 走同一个守卫：协议白名单、字面量与 DNS 解析后的私网检查、手动跟随重定向并逐跳复验。`web_fetch`、`web_search`、webhook 投递、来源轮询都走它。
- 本地文件访问限定在 `FILES_ROOT`（默认 `<DATA_DIR>/files`）：`realpath` 归属校验、拒绝穿越与符号链接逃逸、文本扩展名白名单、256KB 上限、二进制探测。
- 运行 trace 会把完整提示词（含画像）和模型输出写到 `data/users/<name>/traces/`，默认保留 30 天。这是刻意的可调试性——不想要就删掉这个目录。
- Heron 自身不发送任何遥测。需要知道的是：依赖的 Pi 默认会给模型请求加一个 attribution 头；想完全中性可以设 `identity: { attribution: null }`。

完整威胁模型与漏洞上报流程见 [`SECURITY.md`](SECURITY.md)。

## 配置

`.env`（见 [`.env.example`](.env.example)）：

| 变量 | 作用 |
|---|---|
| `DEEPSEEK_API_KEY` / `ANTHROPIC_API_KEY` | 模型 key（也可以在设置里按用户填） |
| `PORT`、`DATA_DIR` | 端口与数据根目录（默认 `./data`） |
| `POLL_INTERVAL_MS`、`WORKER_TICK_MS` | 调度节奏 |
| `GITHUB_TOKEN` | 提高 `github_search_code` 的限额 |
| `TAVILY_API_KEY` / `BRAVE_API_KEY` | 联网搜索；都没有时 `web_search` 会明确说没配，而不是编结果 |
| `FILES_ROOT` | 唯一允许 agent 读取本地文件的目录 |

用户级设置（provider、模型、key）在界面里改；画像是纯 markdown 文件，可以手改。

## 数据目录

```
data/users/<name>/
├─ alwayson.db              # SQLite（WAL）：来源、关注任务、事件、任务、运行、outbox、对话
├─ config.json              # provider / model / key（已 gitignore）
├─ memory/PROFILE.md        # 长期画像（五维，可手改）
├─ memory/history/          # 最近 20 份画像修订（可回滚）
├─ memory/monitor/<id>/PROGRESS.md
├─ traces/<runId>.json      # 每次运行的完整提示/输出/工具轨迹
├─ backups/  exports/  outbox.log
```

> 数据库文件名仍沿用项目的工作名。改名会强制一次数据迁移，已列入 1.0 的清理项。

## 测试

```bash
npm test            # 258 个测试（node:test），先 tsc 编译
npm run typecheck   # web + server + tests
npm run build       # 生产构建
npm run ui:smoke    # Playwright 走遍所有视图，console error 即失败
```

覆盖范围：存储与迁移、收件箱去重与日上限、定时器语义、租约过期与崩溃恢复、预算与工具守卫、网关能力边界与 SSRF、外发审批与重试、画像改写与历史、队列饥饿、session 分组、本地多用户隔离、端到端 HTTP。

## 状态与路线

`0.6.0`——信息流场景可以天天用，也能做个人助理最需要的另外两件事：一次性任务和"按时"。也诚实地标出它还不是什么：

- **还没有打包成桌面应用。** 目前的「桌面」只是浏览器应用窗口；托盘/自启是 Windows 脚本。Electron 打包、睡眠唤醒、钥匙串都还没做。
- **没有网页变化/文件夹监控。** 来源仍是 feed、日历或 webhook；"这页变了告诉我"目前需要它自带 feed。
- **没有写文件、shell、发邮件、日历写入。** 副作用类能力在审批流程就绪前只做只读。
- **读不了 PDF / Office。** 只处理 HTML 与纯文本。
- **检索仍是 `LIKE`。** 多词、近义词、中文分词都还不行。

带证据的完整清单在 [`docs/audit/backlog.md`](docs/audit/backlog.md)，已修的在 [`docs/audit/rounds.md`](docs/audit/rounds.md)。

## 参与贡献

欢迎 issue 和 PR——见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。安全问题请按 [`SECURITY.md`](SECURITY.md) 私下上报，不要开公开 issue。

## 致谢

- [Pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-agent-core`、`pi-ai`，MIT）——agent 循环与模型网关。
- Anthropic 的 [Building always-on agents](https://claude.com/resources/articles/building-always-on-agents)——本架构围绕的五个原语。

## 变更记录

每个版本的改动：[`CHANGELOG.md`](CHANGELOG.md)（权威清单）· 中文详细发布记录：[`docs/releases.zh.md`](docs/releases.zh.md)。

## 许可证

MIT——见 [`LICENSE`](LICENSE)。

English: [`README.md`](README.md)
