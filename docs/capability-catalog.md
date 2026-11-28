# v1 能力目录（Capability Catalog）

> 状态：Draft v0.5 · 2026-11-25
> 范围：**只做 AI 信息流**。其他领域/工具在 v1 明确回复"未接入，暂时无法完成"。

本文件把 v1 的 Source、Tool、Permission 定义完整，作为实现与评审的基线。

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
