# AlwaysOn（工作名）

> 本地优先的桌面 Personal Agent：控制面常驻、持续观测来源；Chat 创建 Monitor；任务面由时间唤起，每条 Task Item 一个独立 worker。

**当前状态：v0.4.0 — 首页重做（居中的对话框 + 工作区/模型/运行状态）、对话真正注入长期画像与历史、记忆改写与可回滚、控制面崩溃/休眠恢复加固、`fetch_url` 让对话能读任意网页；`npm test` 243 个测试全绿，`ui-smoke` 覆盖全部视图且无 console error。版本记录见 [`ReleaseNote.md`](ReleaseNote.md)。**

## v0.4.0 做了什么（首页 / 记忆 / 韧性）

| 改动 | 说明 |
|---|---|
| **首页重做** | 空对话不再是一个标签加 650px 空白：品牌、一句话说明、居中的对话框、工作区/模型/运行状态 chips、三个起始提示，以及「最近结果」——打开就知道这段时间发生了什么。有消息后对话框回到习惯的底部。 |
| **画像进入对话** | `chatSystemPrompt` 现在注入本地时间、`PROFILE.md` 渲染结果和最近 12 轮对话，并写明优先级（边界 > 输出偏好 > 任务 intent）。agent 每轮从数据库重建，重启不再失忆，建完任务后提示也不再自相矛盾。 |
| **改写而不是丢弃** | 「不要每周五发日报」过去会被 `includes` 判定为已有条目的重复而静默丢弃；现在识别否定/改写，替换旧条目并说明替换了哪条。每次写入保留 20 份 `memory/history/` 快照，可回滚。 |
| **画像预算按维度分配** | 以前从尾部裁剪会先删掉最新的事实；现在每个维度独立配额、从最旧的开始淘汰，`边界与约束` 不会被一长串「关注领域」挤出去。 |
| **休眠不再重复执行** | `reconcileTasks` 会先确认租约属于本进程且子进程还活着，再决定续租还是重排；笔记本睡眠不再导致同一条内容跑两次、通知两次。 |
| **投递不再丢消息** | outbox 的 `draft → sending` 改成原子抢占，并用 `next_attempt_at` 做发送租约：进程在发送途中被杀，重启后消息回到队列，而不是永远卡在 `sending`。 |
| **队列不再被单个任务饿死** | 可运行性判断改成 SQL（monitor 启用、未达并发上限），不再在前 50 行里 `continue` 跳过，一个任务积压不会饿死其他任务。 |
| **取消真的停** | 取消任务会杀掉子进程，不再继续烧 token、继续调工具。 |
| **对话能读网页** | 新增 `fetch_url` 工具（与后台 worker 同一套 SSRF 防护、8k 截断、去标签），贴链接就能直接问。 |
| **工具补齐（9 → 9+4）** | 后台 worker 新增 `arxiv_search`（按主题查论文，不必建 Monitor）、`web_search`（Tavily/Brave，未配置时明确报错）、`read_file` / `list_files`（只读允许目录，realpath 校验、拒绝穿越与符号链接逃逸）、`remember`（无人值守时也能把稳定事实写进画像）、`notify_user`（任务没结束也能先发一条消息）；对话侧同步获得 `read_file` / `list_files` / `arxiv_search` / `web_search`。 |
| **找回丢失的入口** | 全部结果 / 收件箱 / 今日摘要此前没有 UI 路径（视图存在、props 传了却没人渲染），现在回到侧栏；「新建对话」不再每点一次就产生一个空会话。 |
| **设计基线** | 定义 `--radius`（此前 `var(--radius)` 解析为空，卡片是直角）、全局 `:focus-visible`、正文次级色提到 AA（`--ink-3` 3.2:1 → 4.6:1）、主按钮白字 3.9:1 → 4.8:1、375px 下标题不再一字一行。 |
| **审计留痕** | 审计与设计记录：[`docs/audit/rounds.md`](docs/audit/rounds.md)、[`docs/audit/design-log.md`](docs/audit/design-log.md)、剩余项 [`docs/audit/backlog.md`](docs/audit/backlog.md)。 |

## v0.3.0 做了什么（本地多用户）

| 改动 | 说明 |
|---|---|
| **登录即注册** | 首次进入显示登录页：输入用户名，合法且不存在就创建，存在就直接进入；无密码、仅本机。用户名支持中文/字母/数字/`_`/`-`，1-32 字符，拒绝路径穿越、Windows 非法字符与保留设备名。 |
| **每用户独立数据目录** | `data/users/<用户名>/` 就是该用户的 `DATA_DIR`（`alwayson.db`、`memory/`、`traces/`、`backups/`、`exports/`）。不同用户的 sources / monitors / tasks / chat 完全隔离；启动时扫描 `data/users/` 自动加载已有用户。 |
| **API 身份** | 前端所有 `/api` 请求带 `x-user: encodeURIComponent(用户名)`，服务端 decode 后委派给该用户的 Store + Runtime。新增 `POST /api/auth/login`、`GET /api/auth/me`、`POST /api/auth/logout`；webhook `/api/hooks/*` 不要求 `x-user`，按 sourceId 在所有已加载实例中查找归属。 |
| **每用户一个实例** | 原 `server/index.ts` 路由整体封装为 `buildUserApp(store, runtime)`；root Express 只负责 auth、静态资源与按 `x-user` 委派。用户实例懒创建、启动时自动恢复；shutdown 时全部 `Runtime.stop()` + `Store.close()`。 |
| **退出登录** | Settings 弹窗显示当前用户并可退出，清除 localStorage 后回到登录页；SSE `/api/chat` 同样携带 `x-user`。 |
| **测试兼容** | 仅测试用 `ALLOW_ANONYMOUS=1` 时，无 `x-user` 的 `/api` 请求映射到 `local` 用户（生产默认关闭）；新增用户名校验/路径穿越拒绝测试。 |

## v0.2.0 做了什么（连续分析 / 画像分层 / 可调试）

| 改动 | 说明 |
|---|---|
| **连续分析，不再每小时一篇** | 高频来源默认 `continuous`：有新内容就分析，**每次最多 `topK` 条（默认 5）**，`maxTasksPerDay` 兜底；每次条数和每日上限都能在 Chat 或关注任务设置里改。旧 Monitor 的 `rate_limited` 保留，不强制迁移。 |
| **成本前置提示** | Chat 创建任务时会说清每次条数、每天上限和大致成本（每篇约 $0.003）；关注任务卡片与编辑面板显示「每次约 $X · 每天上限 $Y」。 |
| **结果按批次成组** | 一次观察产生的多条结果 = 一个 session（一批报告），列表显示这一批的完成/跳过条数、成本和时间；不再把每条结果摊成孤立卡片。 |
| **系统指令去硬约束** | 删掉「300 字」「强制三段式」等写死规则。任务只认用户写下的判断标准与输出要求；用户明确说了字数才设 `maxSummaryChars`（也会从原话里解析），否则不加限制（仅保留 8000 字技术护栏）。 |
| **五维用户画像** | `PROFILE.md` 只存：身份与场景、长期目标与项目、关注领域与信息源、输出偏好、边界与约束。一次任务的字数/频率/某篇结论不进画像；旧的 USER/INTERESTS 不再注入，`PROFILE.md` 在启动时自动创建。 |
| **每次运行落 trace** | `data/traces/<runId>.json` 保存完整 system prompt、用户消息、模型输出/思考、工具调用、token 与结论；运行台新增「运行与 trace」标签可直接查看。Chat 每轮也会记录 token/成本。 |
| **输入框上方统计** | 显示对话轮数、工具调用次数、累计 token 与估算成本，数据来自落库的每轮 usage。 |
| **语气** | 重写对话人格：像同事发消息、先结论、短句、不客套、不复述；思考过程默认折叠。 |


## v0.0.2 做了什么（架构升级）

v0.0.1 是一个能跑通的 Web 原型，但把状态放在一个 JSON 文件里、用进程内 `setInterval` 驱动一切：崩溃后 `running` 任务会永久卡住，定时器不持久，没有记忆，也没有预算。

v0.0.2 把「常驻 daemon + 五个原语」按业界共识重做了一遍：

| 原语 | 实现 |
|---|---|
| **inbox** | `events` 表：`UNIQUE(source_id, dedupe_key)`；push（webhook/飞书/Slack/邮件/企微/钉钉/如流）与 pull（arXiv/RSS/ICS）走同一条入口；事件先落库再路由，未监控的事件也可见（`status=ignored`）；每轮最多路由 5 条，余下留在 inbox 由下一轮消化 |
| **timers** | `timers` 表：per-source `source_poll` + 一次性 `followup`；抖动由 key 哈希决定（确定性）；失败指数退避（上限 1h）；睡醒后**只补一次**，跳过次数记进 `missed_count`，绝不重放 |
| **memory** | `data/memory/PROFILE.md`（五维画像）、`monitor/<id>/PROGRESS.md`；每次 run 按 token 预算注入 system prompt；任务完成自动追加一行进展；空模板不注入 |
| **permissions** | 仍是最小实现：worker 只带预设工具，web 工具已做 SSRF 拦截，source secret 不下发；**没有** Tool Gateway、审批与 deferred tool call |
| **outbox** | `outbox` 表 + 90s 聚合窗口：同一 Monitor 的多条结果折成一条消息；失败重试 3 次后置 `failed`；默认通道写 `data/outbox.log`，外发 IM/邮件仍未接入 |

执行侧：

- **SQLite（WAL）是唯一真相**：`events` / `timers` / `tasks` / `runs` / `outbox` / `source_seen` / `chat_messages` 全部落库；`data/state.json` 会在首次启动时一次性导入并改名为 `state.json.migrated`。
- **队列 + 租约**：`claimNextTask` 原子抢占，`lease_expires_at` + 心跳续租；启动时 `reconcileTasks` 把租约过期的 `running` 任务放回队列，连续 3 次失败才置 `failed`。**每个 Monitor 同时只跑 1 条**，避免一次 5 条通知糊脸。
- **单一调度循环**：`WORKER_TICK_MS` 一个 tick 里做对账 → 建/退定时器 → 到期观测 → 排空 pending → 发队列 → 清 outbox。没有 per-monitor 定时器，没有 cron。
- **每次 run 有硬预算**：步数（默认 8）、成本（默认 $0.05）、墙钟（默认 115s）。预算耗尽后除 `finish_task` 外所有工具拒绝执行；墙钟到期先让 worker 用已有文本写摘要，再由父进程强杀兜底。
- **Chat 串行化**：并发消息排队执行而不是直接报错；demo 模式下的建 Monitor 流程保持不变。

## v0.0.3 做了什么（商用化）

| 能力 | 实现 |
|---|---|
| **Tool Gateway** | 工具执行从 worker 移到控制面：worker 通过 IPC 发 `tool_request`，网关按 Monitor 的 `tools` 白名单执行 `web_fetch` / `citations_lookup` / `github_search_code`，结果回传。worker 不再持有 `GITHUB_TOKEN`（子进程环境按白名单裁剪），每次调用写 `tool_calls` 审计（参数、耗时、输出长度、拒绝原因） |
| **审批（outbox 层）** | Monitor 新增 `output = { channel: "local" \| "webhook", notify: "always" \| "approval", webhookUrl? }`。`approval` 把结果停在 `pending_approval`，在运行台批准后才进入发送队列；外发通道支持 Slack/飞书/钉钉 incoming webhook，失败按 3 次退避重试 |
| **运行台（Ops）** | 顶栏新增 Ops：队列/租约/定时器/Inbox/Outbox/近一小时成本/工具调用，待审批列表，消息与事件明细，五维画像编辑器，每次运行的 trace 查看，一键备份，浏览器桌面通知开关 |
| **可运维** | `/api/metrics`（Prometheus 文本）、`/api/ready`（数据库与记忆目录探测）、`/api/tool-calls`、`/api/admin/backup`；结构化 JSON 日志（`LOG_LEVEL`）+ `x-request-id`；SIGINT/SIGTERM 优雅退出 |
| **数据治理** | 时间维度保留策略（任务 90 天 / 事件 30 天 / 聊天 200 条，可用环境变量调整），每日一次 `VACUUM INTO` 备份并保留 7 份；schema 迁移到 v2（新增 `tool_calls`、`monitors.output_json/tools_json`、outbox 审批字段） |
| **安全** | 写请求 Origin 白名单（拦截外部网页 CSRF）、SSRF 加固（协议 + 字面量 + DNS 解析 + 手动跟随重定向）、worker 环境变量白名单、capability 拒绝可审计 |

## 快速开始

环境要求：**Node.js ≥ 24**（使用内置 `node:sqlite`，以及 `node --test --test-isolation=none`）。

```bash
npm install

cp .env.example .env
# 填 DEEPSEEK_API_KEY（默认 deepseek-flash）或 ANTHROPIC_API_KEY
npm run dev
```

打开 http://127.0.0.1:5173 。首次进入会显示登录页：输入一个本地用户名即可（无密码，未注册会自动创建，同名就回到同一份数据）。首次启动没有 Monitor；先通过 Chat 或 Monitors 创建一个，它会默认启用并开始观测。

生产构建：

```bash
npm run build
npm start            # http://127.0.0.1:8787
```

> 注：`npm run build` 的 Vite 步骤会启动 esbuild 子进程，在受限沙箱里会 `spawn EPERM`；`tsc -p tsconfig.server.json` 单独执行不受影响。若构建失败，请在普通终端里重跑一次。

## 数据与目录

```
data/
└─ users/
   └─ <用户名>/            # 一个用户一个独立 DATA_DIR；登录页输入即创建
      ├─ alwayson.db        # SQLite(WAL)：events / timers / tasks / runs / outbox / chat
      ├─ alwayson.db-wal    # 预写日志
      ├─ config.json        # 该用户的 API Key、provider、model（已 gitignore）
      ├─ memory/
      │  ├─ PROFILE.md      # 五维长期画像（身份/目标/关注/输出/边界）
      │  └─ monitor/<id>/PROGRESS.md   # 该 Monitor 的执行进展
      ├─ traces/<runId>.json # 每次后台运行的完整 trace（默认保留 30 天，TRACE_KEEP_DAYS）
      ├─ backups/           # VACUUM INTO 备份
      ├─ exports/           # 每日导出归档
      └─ outbox.log         # 本地通知通道（JSONL）
```

`data/users/<用户名>/` 整个删掉即可重置该用户；`data/users/` 清空即回到“没有任何用户”。v0.3 起服务只读取 `data/users/<用户名>/`，根目录下旧的 `data/alwayson.db` 等文件不再被使用（升级前的数据已整体归档到 `data-archive-20261128-pre-multiuser/`）。`/api/memory` 读写当前用户的 PROFILE.md。全局 `.env` 中的模型 Key 仍作为所有用户的默认值；用户在 Settings 里填的 Key 写进各自的 `config.json`。

## 已实现

- **Provider**：DeepSeek（`deepseek-flash`）与 Anthropic；Settings 可切换。
- **Chat（SSE）**：Pi Agent 驱动，可调用 `list_connectors` / `add_source` / `add_webhook_source` / `add_calendar_source` / `create_monitor` / `list_monitors` / `list_tasks`；Thinking 可折叠，工具调用逐行展示（运行中橙、完成绿、失败红），trace 随消息持久化；并发消息串行排队。
- **来源观测**：arXiv cs.AI/cs.CL、OpenAI Blog RSS、任意 RSS/Atom、ICS 日历；push 连接器：Generic Webhook、Feishu、Slack Events、Email inbound、WeCom、DingTalk、Ruliu。统一 token 鉴权、challenge 回显、消息归一化；webhook secret 不会下发到 worker。
- **Monitor**：Chat 或 UI 创建；`intent` + `sourceIds` + `volume`；**唯一的后台启停单位**，状态持久化；卡片直接展示可编辑 JSON；`id`/`createdAt` 只读，未知字段/未知 source 拒绝。
- **volume 节奏**：`continuous`（默认，高频源）有新内容就分析、每批最多 `topK` 条；`immediate` 每条处理；`rate_limited` 老式滴灌（每 `minIntervalMinutes` 取 `topK`）。三种模式都受 `maxTasksPerDay` 日上限约束，超限事件留在 inbox 等下一天，不丢。
- **Task List**：queued/running/done/cancelled/failed；摘要长度由用户要求决定（可选 `maxSummaryChars`，仅保留 8000 字技术护栏）；按批次 session 分组；原文链接；取消/重试；失败原因可见。
- **独立 worker**：每个 Task Item 一个 child process，跑完退出；崩溃/超时只影响该任务，租约到期后自动重排；每次运行落 `data/traces/<runId>.json`。
- **模型工具**：`finish_task`（worker 内）+ `citations_lookup` / `github_search_code` / `web_fetch`（经 Tool Gateway 在控制面执行，按 Monitor 的 `tools` 授权，`GITHUB_TOKEN` 不下发 worker）。
- **观测面**：运行台（Ops）+ `/api/system` / `/api/events` / `/api/outbox` / `/api/tool-calls` / `/api/metrics` / `/api/ready`；结构化日志、请求 id、SIGINT/SIGTERM 优雅退出。
- **测试**：243 个测试，覆盖存储/迁移、inbox 路由去重与日上限、定时器语义、租约与崩溃恢复、预算与工具守卫、**Tool Gateway 能力边界与 SSRF**、审批/webhook 通道、五维画像、outbox 聚合重试、保留策略与备份、Origin 守卫、metrics、Monitor config、Pi loop、Chat 工具、session 分组、端到端 HTTP、**本地多用户目录隔离与用户名安全校验**。

## 未实现（下一步）

- **外部邮件 / 桌面推送通道**：outbox 目前有 `local` 与 `webhook`（Slack/飞书/钉钉）两个通道；邮件与系统级 toast 未接（桌面通知通过浏览器 Notification API 实现）。
- **Electron 壳**：托盘、开机自启、`powerMonitor` 睡眠唤醒仍未封装；当前「常驻」是一个前台进程，靠 OS 手工启动。
- **Event Box 独立面板**：事件在运行台的 Inbox 标签里可见，但没有独立的三栏 Event Box 页面；未监控事件不会在创建 Monitor 后回填。
- **RelatedTaskResolver / Profile Curator**：已有五维画像与「从对话选择性更新」的工具，但还没有任务后的自动整理（例如定期合并同一维度的多条事实）；历史任务相关检索已有基础实现。
- **deferred tool call**：当前审批作用于 outbox 消息；如果将来接入写操作类工具，需要在 worker 内挂起并恢复会话。
- **Electron 沙箱与 Keychain**：Key 仍存在本地 `config.json`（已 gitignore），没有 OS Keychain 封装。

## 验证

```bash
npm test          # 编译 server+tests 到 dist-test/，再跑 243 个测试
npm run typecheck # web + server + tests 三份 tsconfig
npm run build     # 生产构建：dist/server + dist/web
npm run ui:smoke  # Playwright 截图冒烟（需一个已启动的 demo 服务；APP_URL 可覆盖）
node scripts/seed-demo.mjs  # 造一份演示数据（三个 Monitor、待审批消息）
```

`npm test` 走 `tsc -p tsconfig.test.json` 再 `node --test --test-isolation=none`，而不是 `tsx --test`：一是让测试文件本身也过类型检查，二是避免测试运行器/tsx 在受限环境里派生子进程。

UI 截图：`screenshots/ui-home.png`（单栏对话 + 输入统计 + 左侧批次）、`screenshots/ui-results.png`（按批次分组）、`screenshots/ui-ops-profile.png`（五维画像）、`screenshots/ui-ops-runs.png`（运行与 trace）、`screenshots/ui-monitor-edit.png`（连续分析设置）。

## 设计文档

| 文档 | 内容 |
|---|---|
| [`docs/design-review.md`](docs/design-review.md) | 一页纸评审入口：控制面/任务面、五原语、Monitor、L0、独立 worker |
| [`docs/architecture.md`](docs/architecture.md) | 总体架构、进程拓扑、数据模型、里程碑 |
| [`docs/v0.0.3-release-notes.md`](docs/v0.0.3-release-notes.md) | **v0.0.3 发布说明**：Tool Gateway、审批与通道、运行台、运维与安全 |
| [`docs/v0.0.2-architecture-upgrade.md`](docs/v0.0.2-architecture-upgrade.md) | v0.0.2 架构升级记录：五原语落地、表结构、恢复语义、测试矩阵 |
| [`docs/v0.0.1-build-log.md`](docs/v0.0.1-build-log.md) | v0.0.1 构建/测试/修复全记录（历史） |
| [`docs/source-spec.md`](docs/source-spec.md) · [`docs/task-spec.md`](docs/task-spec.md) · [`docs/plugin-spec.md`](docs/plugin-spec.md) · [`docs/capability-catalog.md`](docs/capability-catalog.md) · [`docs/ui-design.md`](docs/ui-design.md) · [`docs/use-case-info-flow.md`](docs/use-case-info-flow.md) · [`docs/connector-roadmap.md`](docs/connector-roadmap.md) | 分项设计 |

## 它是什么

- **控制面常驻 / 任务面短命**：控制面负责观测、Event Box、Monitor、队列、调度、授权；Task Runner 由时间 tick 唤起，独立 worker 执行完即退出。
- **Source 只定义"从哪来 + 能用什么工具"**：每个 arXiv 查询、博客、会议都是独立 Source；订阅和启停都通过 Monitor。
- **Chat 创建 Monitor**：用户说"帮我监控 arXiv，只要高引、有开源代码的 agent 论文"；Chat 生成 MonitorConfig（intent + sourceIds + volume）。
- **Event Box + 相关任务**：Source 事件先入 inbox，按 Monitor 路由成 Task Item。
- **每个 Task Item 一个 session**：一个 source 的一个问题；连续性靠记忆文件，不靠活着的上下文。
- **每个 Monitor 独立启停**：没有全局开关；`enabled` 是唯一的后台运行控制，且持久化到 SQLite。
- **本地优先**：SQLite(WAL)、只监听 127.0.0.1、无遥测；Key 只存在本地 `config.json`。
- **v1 只做 AI 信息流**：其他领域明确回复"未接入 source/工具，暂时无法完成"。

## 技术栈

TypeScript（strict）· Express 5 · React 19 + Vite · `node:sqlite`（无原生依赖）· Pi（`@earendil-works/pi-agent-core` / `pi-ai`）· Playwright（UI 冒烟）。

## License

MIT
