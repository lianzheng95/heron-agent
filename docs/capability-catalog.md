# v1 能力目录（Capability Catalog）

> 状态：v0.5 规划基线 + v0.7 实现补充（见 §8）。
> 范围：**只做 AI 信息流**。其他领域/工具在 v1 明确回复"未接入，暂时无法完成"。
>
> **v0.7 起**：能力以**插件**交付（左侧「插件」页开关/配置/授权），当前 11 个插件、11 种来源类型、21 个插件工具。来源与工具的完整现状见 [`sources.md`](./sources.md)，插件 SDK 见 [`plugins.md`](./plugins.md)。下文 §1–§7 保留为历史规划，§8 是当前实现对照。

本文件把 v1 的 Source、Tool、Permission 定义完整，作为实现与评审的基线。

---

## 0. 已实现的工具（v0.4.0，事实为准）

下面的表格是本文件其余部分（v1 规划，使用 `web.fetch` 这类点号命名）的**当前实现对照**。代码里叫 snake_case；后台 worker 与对话共用同一套网关和执行边界。

| 工具 id | 谁能用 | 作用 | 边界 |
|---|---|---|---|
| `web_fetch` | worker + 对话 | 读一个公网 http(s) 页面 | SSRF（逐跳重定向）、8k 截断、去标签 |
| `citations_lookup` | worker | Semantic Scholar 查引用/venue/年份 | 仅 arXiv id |
| `github_search_code` | worker | 搜 GitHub 代码 | 需 `GITHUB_TOKEN`，10 条上限 |
| `arxiv_search` | worker + 对话 | 按主题查最新论文（不必建 Monitor） | 官方 export API，20 条上限 |
| `web_search` | worker + 对话 | 公网搜索 | 需 `TAVILY_API_KEY` 或 `BRAVE_API_KEY`；未配置时明确报错，不编结果 |
| `read_file` | worker + 对话 | 读允许目录里的文本文件 | `realpath` + 根目录校验、拒绝绝对路径/穿越/符号链接逃逸、只读文本扩展名、256KB 上限、二进制探测 |
| `list_files` | worker + 对话 | 列出允许目录 | 同上；单层 60 项上限 |
| `remember` | worker | 把稳定事实写入画像 | 五维枚举、300 字上限；与对话共用「改写替换 / 去重」逻辑 |
| `notify_user` | worker | 任务没结束也能先发一条消息 | 进 outbox（本地通道、可审批），不绕过聚合与重试 |
| `finish_task` | worker | 结束并交付 | 唯一能在预算耗尽后执行的工具 |

对话侧另有管理类工具（`list_monitors`、`create_monitor`、`list_tasks`、`route_inbox_item`、`update_profile` 等），不经过网关，因为它们只读写本实例的状态。v0.6.0 起还包括 `create_task`（一次性任务）、`schedule_task` / `list_schedules` / `cancel_schedule`（定时任务），以及 `POST /api/tasks`、`/api/schedules`、`/api/controls` 三个接口；对应的边界是：一次性/定时任务只会变成普通 Task，走同一套 worker 预算与工具白名单，不额外获得能力。

Monitor 的 `tools` 白名单从上面这张表里选；**没有主动收窄的 Monitor（以及所有一次性/定时任务）默认拿到整张表**，未在 bundle 里的调用会被拒绝并写入 `tool_calls` 审计。

---

## 1. 设计口径

- **Source**：持续观测目标 + 连接配置。
- **Tool**：模型可调用的能力；由插件提供，可被任意 Source 的 allowlist 引用。
- **Monitor**：用户通过 Chat 创建的监督任务（intent + sourceIds + tools + 权限 + 输出）；控制面检测到 active monitor 后开始监控。
- **Task Item**：source 事件或用户请求进入队列后的一条工作；一个 source、一个问题、一个 session。
- **Permission**：默认 deny；Source/Monitor 只能收紧，不能超过插件 manifest/全局策略。

---

## 2. v1 Sources

| Source | 连接 | 观测 | 默认 Tools | 网络域 | 密钥 |
|---|---|---|---|---|---|
| **arxiv** | 分类、关键词 | scan（增量） | arxiv.search、arxiv.get、citations.lookup、github.search_code、web.fetch、memory.*、finish_task、request_input | arxiv.org、export.arxiv.org、api.semanticscholar.org、api.github.com、github.com | 无 |
| **rss** | Feed URL | scan（增量） | rss.read、web.fetch、web.search、memory.*、finish_task、request_input | 配置 URL 的 host（networkFromConfig）；搜素 provider | 无 |
| **openreview** | venue（会议） | scan | openreview.search、citations.lookup、github.search_code、web.fetch、memory.*、finish_task、request_input | api2.openreview.net、api.semanticscholar.org、api.github.com | 无 |
| **github** | topics、stars、时间窗 | scan | github.search_repos、github.search_code、web.fetch、memory.*、finish_task、request_input | api.github.com、github.com | 可选 GITHUB_TOKEN（提高限额） |
| **huggingface** | task、榜单 | scan | huggingface.trending、web.fetch、memory.*、finish_task、request_input | huggingface.co | 无 |
| **webhook** | 每实例路径 + token | push | web.fetch、memory.*、finish_task、request_input | 配置 URL 的 host | 实例 token |

> 每个具体博客 = 一个 `rss` source 实例；每个 arXiv 查询 = 一个 `arxiv` source 实例；每个会议 = 一个 `openreview` source 实例。

---

## 3. v1 Tools

| Tool | 插件 | 风险 | 用途 | 依赖 |
|---|---|---|---|---|
| `arxiv.search` | arxiv | read | 按分类/关键词/时间搜索论文 | export.arxiv.org |
| `arxiv.get` | arxiv | read | 读取论文标题/摘要/作者/链接 | export.arxiv.org |
| `rss.read` | rss | read | 读取 feed 条目 | 配置 URL |
| `openreview.search` | openreview | read | 会议投稿/接收 | api2.openreview.net |
| `github.search_repos` | github | read | 按 topic/stars/时间找仓库 | api.github.com |
| `github.search_code` | github | read | 找代码/仓库中的实现 | api.github.com |
| `citations.lookup` | citations | read | 引用数、引用关系 | api.semanticscholar.org 或 api.openalex.org |
| `web.fetch` | web | read | 抓取网页正文 | 目标 host（SSRF 防护 + allowlist） |
| `web.search` | web | read | 通用搜索（v1 可选） | 搜索 provider API |
| `huggingface.trending` | huggingface | read | trending models / leaderboard | huggingface.co |
| `memory.read/write/search/list` | core | read/write | 记忆读写 | 无 |
| `finish_task` | core | write | 交付结果/取消 | 无 |
| `request_input` | core | write | 向用户提问/审批 | 无 |

**Chat 控制工具**（不是 source 工具）：

| Tool | 风险 | 用途 |
|---|---|---|
| `sources.list/get` | read | 查看 source 配置/工具 |
| `sources.add/update/remove/test/pause/resume` | write | 配置 source |
| `tools.list/get` | read | 查看工具目录 |
| `monitors.create/update/pause/resume/remove/list/get` | write | 开启/管理监督任务 |
| `tasks.list/get/add/cancel/retry` | read/write | 任务列表 |
| `memory.read/write/search` | read/write | 用户偏好/画像 |
| `send_message` | write | 回复用户 |

---

## 4. 权限模型

### 4.1 层

```
全局策略 ∩ Source tools/permissions ∩ Monitor tools/permissions
```

- `tools.default = "deny"`；只允许显式列出的工具。
- Monitor 的 `tools` 必须是其 sourceIds 允许工具的子集；否则保存为 draft 并提示。
- 工具所需网络/密钥必须被 Source/Monitor 的 permissions 覆盖。
- 审批不能扩大权限；只能对单次调用放行。

### 4.2 风险与默认审批

| 风险 | 例子 | 默认 |
|---|---|---|
| read | arxiv.search、citations.lookup、web.fetch | allow |
| write | memory.write、finish_task | allow（内部）/ ask（敏感） |
| external | web.search 到外部 provider、webhook 外发 | ask |
| dangerous | 文件写、shell、购买 | deny（v1 未接入） |

### 4.3 预算

- 每个 Task Item：`maxTurns`（默认 10）、`maxCostUsd`（默认 0.15）、`maxRuntimeSec`（默认 240）。
- 每个 Monitor/Source 可收紧。
- 全局每日上限；超限暂停 Task Runner 并通知。

---

## 5. v1 不支持的领域（明确回复）

以下请求在 v1 由 Chat 明确回复"当前没有接入对应 source/工具，暂时无法完成"：

| 领域 | 回复要点 |
|---|---|
| 邮件 | 未接入 email source；后续版本 |
| 聊天软件（Telegram/飞书/微信） | 未接入对应 source；后续版本 |
| 日历/日程 | 未接入 calendar source/tool |
| 文件读写/本地搜索 | 未接入 filesystem tool；v1 只读信息流 |
| Shell/代码执行/浏览器自动化 | 未接入；安全风险，后续以插件提供 |
| 购买/支付/表单提交 | 未接入；默认禁止 |
| 其他非 AI 信息流 | 无对应 source/tool；可提议后续扩展 |

**行为规则**：

- Chat 先检查 `sources.list` / `tools.list`；没有就直说，不编造能力。
- 可以给出"需要接入什么"的建议，但不假装已完成。
- 不自动安装/启用新工具；需用户明确要求 + 审批。

---

## 6. 示例 Monitor（Chat 生成，不作为默认）

默认状态没有 Monitor。下面是 Chat 基于用户意图生成的示例，不是预置任务：

```ts
{
  name: "高引 + 开源代码的 agent 论文",
  intent: "只关注 AI 领域高引、有开源代码的 agent/LLM/reasoning 论文；中文 ≤300 字摘要；不相关就取消。",
  sourceIds: ["arxiv-cs-cl-agents"],
  volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
  tools: ["arxiv.search", "arxiv.get", "citations.lookup", "github.search_code", "web.fetch", "memory.read", "memory.write", "finish_task", "request_input"],
  permissions: {
    network: ["arxiv.org", "export.arxiv.org", "api.semanticscholar.org", "api.github.com", "github.com"],
    secrets: [],
    budget: { maxTurns: 10, maxCostUsd: 0.15, maxRuntimeSec: 240 }
  },
  output: { language: "zh-CN", maxSummaryChars: 300, notify: "high" },
  priority: 7
}
```

- Monitor 由 Chat 通过 `monitors.create` 写入；控制面检测到 active 后订阅 sourceIds。
- 不把 intent 写进 Source；Source 仍是通用能力提供者。
- 用户可以创建多个 Monitor 指向同一 source（如"全部论文" + "高引+代码"），分别产出 Task Item。

---

## 7. 待确认

1. `web.search` 的 provider（Brave/Tavily/Exa/自填）与是否默认启用。
2. `citations.lookup` 用 Semantic Scholar 还是 OpenAlex；是否需要 API key。
3. `github` 默认是否需要 GITHUB_TOKEN；未配置时的限额。
4. v1 是否包含 `openreview` / `huggingface`，还是先 arxiv + rss。
5. Monitor 是否允许指向多个 source（建议允许；Task Item 仍按 source 拆分）。

---

## 8. v0.7 当前实现（事实为准）

完整清单与统计见 [`sources.md`](./sources.md)。要点：

- **来源（插件）**：arXiv、RSS/Atom、日历 ICS、微信/企业微信（本地归档或推送）、支付宝账单 CSV；推送入口支持 webhook / Slack / 邮件入站 / 企业微信 / 钉钉 / 如流 / 飞书事件。
- **工具（21 个）**：core 4（`remember` `notify_user` `read_file` `list_files`）、arXiv 1、日历 2、微信 2、支付宝 2、飞书 6、网页 2、引用/GitHub 2；外加 worker 内置 `finish_task`。
- **权限**：插件开关 + 工具级开关 + Monitor 收窄，三层取交集；所有调用经同一网关审计，被拒绝记为 `denied`。
- **上下文隔离**：worker 只收到自己任务所属插件的工具 schema 与提示词片段。
- **画像**：`memory/USER.md`；onboarding 与定时询问都写这里。
- **常驻**：自进化（training-free RSI），默认开启，提案需用户确认。
- **明确不支持**：个人微信/QQ 官方 API、IMAP 邮箱轮询、shell、通用日历写入、浏览器自动化、PDF/Office 解析。
