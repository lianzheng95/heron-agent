# Source 与 Tools 规格

> 状态：Draft v0.5 · 2026-11-25
> 关联：[`architecture.md`](./architecture.md) §7 · [`plugin-spec.md`](./plugin-spec.md) · [`task-spec.md`](./task-spec.md) · [`capability-catalog.md`](./capability-catalog.md)

**Source 只定义"从哪来 + 能用什么工具"。**
用户想要什么（高引、有开源代码、agent 相关…）来自 **Chat / Memory**，由模型判断并组合 Tools 实现；**没有固定的 Source Task / criteria / prompt**。

**UI 边界**：Source 是内部连接对象，不设独立用户页面或来源开关。用户通过 Monitor 的 `enabled` / `sourceIds` 控制订阅与启停；Source 只在 Monitor 创建/编辑、`sourceIds`、连接错误提示中出现。`SourceConfig.enabled` 若在未来版本保留，只表示连接级/系统级状态（如凭据失效），不是与 Monitor 平级的用户开关；v0.0.1 已移除该字段。

---

## 1. 对象关系

| 层 | 例子 | 职责 |
|---|---|---|
| **Source** | arXiv cs.CL 查询 / Anthropic Blog / ICLR 2027 | 持续观测；把新内容交给 Event Box |
| **Tool** | arxiv.search、citations.lookup、github.search_code、web.fetch | 模型可调用的能力 |
| **Monitor** | Chat 创建的"高引+开源代码"监督任务 | intent + sourceIds + tools + 权限 + 输出 |
| **Task Item** | 某篇论文 → queued → running → done | 一条工作，有状态、结果、相关任务 |
| **Intent** | "我要高引、有开源代码的 agent 论文" | 来自 Monitor/Chat/Memory；不是 Source 配置 |

**Source vs Monitor**：

- Source 是能力提供者（连接、观测、工具）。Source 不知道用户想要什么。
- Monitor 是用户通过 Chat 创建的监督任务；它选择 sourceIds、tools、intent、输出。
- 一个 Source 可被多个 Monitor 订阅（如"全部论文" + "高引+代码"）。
- Source 事件先入 Event Box；active Monitor 把它路由成 Task Item。
- Monitor 由 Chat 的 `monitors.create` 写入；控制面检测到 active 后开始监控。

---

## 2. SourceConfig

```ts
interface SourceConfig {
  schemaVersion: 1;
  id: string;
  pluginId: string;                 // arxiv | rss | openreview | github | huggingface | webhook
  name: string;
  enabled: boolean;
  description?: string;             // 给模型看的来源说明（不是固定任务）

  connection: Record<string, unknown>; // URL / 分类 / venue / topic

  observe: {
    mode: "auto" | "push" | "scan";  // auto: 插件优先 push，否则 scan
    lookbackHours: number;           // 启动/补看窗口，默认 24
    advanced?: {
      scanEveryMinutes?: number;     // scan 内部实现参数，一般不用改
      jitterSec?: number;
    };
  };

  tools: {
    allow: string[];                 // 本 source 的 Task Item 可用的工具
    deny: string[];
    default: "allow" | "ask" | "deny"; // 默认 deny
  };

  permissions: {
    capabilities: {
      network: string[];             // 工具访问的域名
      filesystem: { read: string[]; write: string[] };
      channels: string[];
    };
    secrets: string[];               // 密钥 refs（值在 Keychain）
    budget: {
      maxTurns: number;              // 单条 Task Item 最大轮次
      maxCostUsd: number;            // 单条最大成本
      maxRuntimeSec: number;         // 单条最大时长
    };
  };

  output?: {                         // 可选默认；用户可在 Chat/Memory 覆盖
    language: string;                // "zh-CN"
    maxSummaryChars: number;         // 300
    notify: "all" | "high" | "none";
  };

  priority?: number;                 // 0..10
}
```

**没有** `goal`、`criteria`、`prompt`、`task` 块。Source 只回答"从哪来、怎么观测、能用什么"。

---

## 3. Tools

### 3.1 Tool 目录

Tool 由插件提供，有统一描述：

```ts
interface ToolDefinition {
  id: string;                       // "arxiv.search" / "citations.lookup"
  description: string;              // 给模型看：做什么、何时用
  inputSchema: JsonSchema;
  risk: "read" | "write" | "external" | "dangerous";
  requiredCapabilities: { network?: string[]; secrets?: string[] };
  handler: (input, ctx) => Promise<ToolResult>;
}
```

常见工具：

| Tool | 插件 | 用途 |
|---|---|---|
| `arxiv.search` / `arxiv.get` | arxiv | 搜索/读取论文 |
| `rss.read` | rss | 读取 feed |
| `openreview.search` | openreview | 会议投稿/接收 |
| `github.search_repos` / `github.search_code` | github | 找项目/代码 |
| `citations.lookup` | citations | 引用数/引用关系（Semantic Scholar / OpenAlex） |
| `web.fetch` / `web.search` | web | 抓正文/搜索 |
| `memory.read/write/search` | core | 记忆 |
| `finish_task` / `request_input` | core | 交付/审批 |

### 3.2 Source 的 tools.allow

- Source 配置只列出该 source 的 Task Item 允许使用的工具。
- 可以引用其他插件的工具。例如 arXiv source：

```yaml
tools:
  allow:
    - arxiv.search
    - arxiv.get
    - citations.lookup
    - github.search_code
    - web.fetch
    - memory.read
    - memory.write
    - finish_task
    - request_input
  deny: []
  default: deny
```

- 模型只看到这些工具的描述；它根据用户意图决定调用顺序/组合。
- 不需要的工具不要勾选；`default: deny` 保证最小能力。
- Source 插件 manifest 提供 `defaultTools`（推荐 allowlist），用户可增删。

### 3.3 Tool 执行

- 每次调用校验 inputSchema；host 检查 permissions（网络/密钥）和审批模式。
- 高风险（write/external/dangerous）默认 ask 或 deny；用户可以按 source 调整。
- 工具输出 ≤256 KB；超出存 blob，只回摘要 + 引用。
- 工具异常作为 `is_error` 回给模型；不导致 Task Runner 崩溃。

---

## 4. 意图来自 Chat / Memory（不在 Source 配置里）

### 4.1 短期意图

用户在 Chat 里说：

> 我只要高质量、有开源代码的 agent/LLM/reasoning 论文，中文 300 字。

- Chat 执行单元理解需求，判断需要 `arxiv.search` + `citations.lookup` + `github.search_code` + `web.fetch`。
- 若当前 arXiv source 的 allowlist 缺少某个工具，Chat 提议启用（审批）。
- Chat 自身只负责理解/规划/权限检查；**不直接调用 source 工具**。
- 需要 source 工具时，创建 foreground Task Item（`intent` = 用户需求，scope = 相关 source/tools，priority=high），由 Execution Unit 执行，结果流回 Chat。
- 不把需求写进 Source 配置。

### 4.2 长期偏好

- Chat 可把"我只看高引/有代码/中文 300 字"写入 Memory：
  - `USER.md`：全局用户指令
  - `INTERESTS.md`：关注领域/质量标准/偏好
- 用户可在 Memory 页或 Chat 修改/删除。
- 后续 Execution Unit 读取 Memory 作为长期偏好；模型自行判断是否满足。
- 这不是固定任务：偏好可变、模型可解释；工具组合也由模型决定。

### 4.3 模型如何判断"高引 + 开源代码"

- 工具提供事实：`citations.lookup` 返回引用数；`github.search_code` / `web.fetch` 找代码链接。
- 模型根据 Memory/Chat 中的标准判断（例如"近 2 年引用 >100，顶会/顶实验室"）。
- 标准可以模糊、可随对话调整；不需要在 Source 里写 criteria。
- 不满足 → `finish_task(cancelled, reason)`；满足 → 摘要 + 链接。

---

## 5. 持续观测

| 模式 | 适用 | 机制 |
|---|---|---|
| `push` | Webhook、WebSocket/SSE、IMAP IDLE | 长连接，实时 emit |
| `scan` | arXiv、RSS、榜单（无推送） | 增量扫描（cursor + lookback），内部实现 |
| `auto` | 默认 | 插件优先 push，否则 scan |

- 当至少一个启用 Monitor 订阅该 source：push 连接；scan 先补看一次（`lookbackHours`），然后持续观测。
- scan 间隔是内部实现参数；UI 只显示"持续观测"。
- 停止 ■：断开/暂停观测；cursor 与队列保留。
- 状态：`starting → watching ⇄ paused`；连续失败 → `error`。

---

## 6. Source 生命周期

```
draft → active ⇄ paused
           └→ error（连续观测失败）
```

- 修改 connection/observe/tools/permissions 生成新版本（`source_versions`），可 diff / 回滚。
- 删除 source：停止观测；已生成 Task Item 保留（source 名称快照）。
- Source 禁用：不新建 Task Item；queued 的仍可处理，用户可取消。

---

## 7. 通过 Chat 配置

Chat 中的 agent 拥有 `sources.*` 工具：

| 工具 | 风险 | 说明 |
|---|---|---|
| `sources.list` / `sources.get` | read | 读取 source 配置与工具清单 |
| `sources.add` / `sources.update` / `sources.remove` | write | 连接/观测/工具/权限 |
| `sources.test` | read | 试连接 / 试观测（不建 Task Item） |
| `sources.pause` / `resume` | write | 暂停/恢复观测 |
| `tools.list` / `tools.get` | read | 查看可用工具目录 |

**流程**：

1. 用户："加一个 arXiv cs.CL 的 source；我要高引、有开源代码的 agent 论文。"
2. Agent 建议 SourceConfig：connection、observe、tools（arxiv.search + citations.lookup + github.search_code + web.fetch）、permissions。
3. `sources.add` 判定 ask → 审批卡展示：连接/观测/工具清单/权限变化/预算。
4. 用户允许 → 创建 → 可选试观测（只读预览 3 条）。
5. 结果回填 Chat。
6. 用户意图可同时写入 Memory（如用户确认）；后续 Task Item 由模型按意图组合工具。

**边界**：

- 只有用户明确要求才修改 source/tools；agent 不自主改。
- 工具/权限变更必须审批；新增网络域/密钥单独确认。
- Agent 不能通过 prompt/tool 描述扩大权限。

---

## 8. 示例

### 8.1 arXiv · 高引 + 开源代码

```yaml
id: arxiv-cs-cl-agents
pluginId: arxiv
name: arXiv cs.CL · Agents
enabled: true
description: arXiv cs.CL 上与 agent/LLM/reasoning 相关的新论文
connection:
  categories: [cs.CL]
  keywords: [agent, LLM, reasoning]
observe:
  mode: auto
  lookbackHours: 24
tools:
  allow:
    - arxiv.search
    - arxiv.get
    - citations.lookup
    - github.search_code
    - web.fetch
    - memory.read
    - memory.write
    - finish_task
    - request_input
  deny: []
  default: deny
permissions:
  capabilities:
    network: [arxiv.org, export.arxiv.org, api.semanticscholar.org, github.com, api.github.com]
    channels: [in-app]
  secrets: []
  budget: { maxTurns: 10, maxCostUsd: 0.15, maxRuntimeSec: 240 }
output: { language: zh-CN, maxSummaryChars: 300, notify: high }
priority: 7
```

> 用户意图"高引 + 有代码"不在此配置中；它来自 Chat/Memory。模型看到 tools 后自行组合 citations/github code 查询。

### 8.2 大厂博客

```yaml
id: blog-anthropic
pluginId: rss
name: Anthropic Blog
connection: { url: https://www.anthropic.com/rss.xml }
observe: { mode: auto, lookbackHours: 72 }
tools:
  allow: [rss.read, web.fetch, web.search, memory.read, memory.write, finish_task, request_input]
  deny: []
  default: deny
permissions:
  capabilities:
    network: ["*.anthropic.com"]
    channels: [in-app]
  secrets: []
  budget: { maxTurns: 8, maxCostUsd: 0.10, maxRuntimeSec: 180 }
output: { language: zh-CN, maxSummaryChars: 300, notify: high }
priority: 8
```

### 8.3 GitHub

```yaml
id: github-agents
pluginId: github
name: GitHub · Agents
connection:
  topics: [llm, agents, rag, mcp]
  createdWithinDays: 7
  minStars: 500
observe: { mode: scan, lookbackHours: 24 }
tools:
  allow: [github.search_repos, github.search_code, citations.lookup, web.fetch, memory.read, memory.write, finish_task, request_input]
  deny: []
  default: deny
permissions:
  capabilities:
    network: [api.github.com, github.com, api.semanticscholar.org]
    channels: [in-app]
  secrets: []
  budget: { maxTurns: 8, maxCostUsd: 0.12, maxRuntimeSec: 180 }
output: { language: zh-CN, maxSummaryChars: 300, notify: high }
priority: 7
```

---

## 9. 校验

- `id` 唯一、格式合法、不可修改。
- `pluginId` 已安装且支持 source。
- `connection` 按插件 `connectionSchema` 校验。
- `observe.mode` 合法；`lookbackHours` 1–168；`advanced.scanEveryMinutes` 5–1440。
- `tools.allow/deny` 中的 tool id 必须存在；`default=allow` 需高级模式。
- `tools.allow` 里的工具所需权限必须被 `permissions` 覆盖（否则保存为 draft 并提示）。
- `permissions.capabilities.network` 只能是域名/通配子域；禁止 IP。
- `budget` 在全局上限内；`maxTurns` 1–50。
- `output.language` 合法 BCP-47；`maxSummaryChars` 50–2000。
- `priority` 0–10。

---

## 10. 反模式

| 反模式 | 问题 | 正确做法 |
|---|---|---|
| 把"高引/有代码"写进 Source 配置 | 固定任务，违背模型组合工具 | 放 Chat/Memory；Source 只提供 tools |
| Source 只勾一个搜索工具 | 无法判断高引/代码 | 勾选 citations/github code/web 等工具 |
| 用工具描述授予权限 | 描述不是权限 | 权限放 `permissions`，host 强制 |
| 给 Source 默认 allow 所有工具 | 最小权限失效 | `default: deny` + 显式 allow |
| 设"每天 10–15 条"配额 | 违背持续输出 | 无配额；靠模型判断/backpressure |
| 把所有 source 工具拼进每次 run | 上下文爆炸/越权 | 每个 Execution Unit 只带自己的 CapabilityBundle |

---

## 11. 待确认

1. Source 的默认工具集：arXiv = arxiv.search + arxiv.get + citations.lookup + github.search_code + web.fetch？
2. `citations.lookup` 用 Semantic Scholar 还是 OpenAlex，还是可配？
3. 工具的 `default: allow` 是否只允许高级用户；默认 deny。
4. 用户长期偏好写入 Memory 是否需要显式确认 UI。
5. Chat 创建 Task Item 时，scope 由模型提议 + 用户审批——是否足够？
