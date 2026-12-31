# Heron — 架构设计

v1.2.0 的设计概览见[架构图](./design/heron-agent-architecture.svg)。[插件与工具发现](./plugins.md)说明 Heron 如何选择工具并按 DSH 执行步骤更新可见范围。[工作台配置](./workbench.md)说明场景、插件选择和任务权限的关系。

> 状态：设计基线（2026-11-25）+ v0.7 实现补充（见 §18）。工具与边界的当前实现见 [`capability-catalog.md`](./capability-catalog.md)；插件清单见 [`sources.md`](./sources.md)。
> 核心模型：**控制面常驻，任务面由时间唤起；独立 worker + CapabilityBundle；Source 只定义来源与工具；Chat 创建 Monitor；Event Box 关联历史任务；L0 用户画像。**
> v0.7 起：**能力全部插件化**（每个插件一个来源/通道/工具集/常驻循环，可热插拔）；worker 只拿到自己那条任务所用插件的工具与提示词；L0 画像文件为 `memory/USER.md`；新增「定时询问」与「自进化（training-free RSI）」。
>
> 说明：§1–§17 是 2026-11-25 的设计基线，其中 Electron / better-sqlite3 / pnpm / Vitest 等选型**未采纳**；当前实现是 Node 24 + Express + `node:sqlite` 的本地 Web 应用（多本地用户），以 §18、README 与 `package.json` 为准。

---

## 0. 一句话

一个**本地优先的桌面 Personal Agent**：

- **控制面常驻**：持续观测 Sources、维护 Event Box、Monitor、工作队列、状态与权限。
- **任务面短命**：Scheduler 按时间 tick 唤起 Task Runner Supervisor，为每条 Task Item 启动**独立 worker**；worker 只带自己的 CapabilityBundle，执行完退出。
- **Source 只定义"从哪来 + 能用哪些工具"**；用户通过 **Chat 创建 Monitor（关注任务）**，由控制面检测到 active monitor 后开始监控。
- **Event Box** 保存 source 事件与历史任务关联；执行时注入相关任务上下文。
- **L0 用户画像**（USER.md）注入所有 session；每次任务后选择性更新。

---

## 1. 产品形态与首个场景

- 本地多用户、本地优先；产品形态是浏览器访问的本地 Web 应用（Node + Express + React/Vite），Windows 托盘与开机自启为可选脚本。
- 应用可常驻托盘；控制面只为至少一个启用 Monitor 订阅的 source 观测，并调度属于启用 Monitor 的任务。
- v1 UX：**Chat + 任务面板 + Sources 勾选/配置页 + Event Box**。
- 每个 arXiv 查询、每个博客、每个会议都是独立 **Source**；Source 上配置可用 **Tools**。
- 首个场景：**AI 信息流**。用户在 Chat 里创建关注任务（Monitor），例如"高引、有开源代码的 agent 论文"；系统持续产出 Task Item 与摘要。
- **v1 只做信息流**：其他领域（邮件、日历、shell…）Chat 明确回复"未接入 source/工具，暂时无法完成"。

---

## 2. 设计原则

1. **控制面常驻，任务面短命。**
   控制面不跑模型任务；它观测、排队、计时、授权、汇总。
2. **独立 worker + 最小能力。**
   每个 Execution Worker 是独立进程，只带本 Task Item 所需的工具、权限、记忆、预算；看不到别的 source、密钥或数据库。
3. **Source 是能力提供者。**
   Source 只定义连接、观测、可用工具；不定义用户意图。
4. **Chat 创建 Monitor。**
   用户通过 Chat 表达意图；Chat 调用 `monitors.create` 写配置；控制面检测到 active monitor 后启动监控。
5. **意图来自 Chat / Memory。**
   Monitor.intent、USER.md、INTERESTS.md 共同决定"要什么"；不是写死在 Source 的 criteria。
6. **Event Box + 相关任务。**
   每个 source 事件先入 Event Box；执行时检索历史任务/记忆，注入相关上下文。
7. **L0 用户画像分层注入。**
   USER.md 注入所有 session；INTERESTS、source 切片、任务上下文分层；深层记忆按需检索。
8. **持续观测，不是定时任务。**
   Source 持续观测（push/scan）；Task Runner 由时间 tick 唤起。
9. **确定性外壳，智能内核。**
   观测、队列、权限、预算、调度由确定性代码执行；LLM 在 worker 内判断、组合工具。
10. **本地优先、速度为王。**

---

## 3. 核心概念

| 概念 | 是什么 | 不是什么 |
|---|---|---|
| **Control Plane** | 常驻：Source Registry/Watcher、Monitor Registry、Event Box、Scheduler、Work Queue、Capability Catalog、State、Chat Gateway | 不跑模型任务 |
| **Task Plane** | 时间唤起的 Task Runner Supervisor + 独立 Execution Workers | 不是常驻 worker |
| **Task Runner Supervisor** | 被 tick 唤醒，领取队列、启动 worker、收集结果后退出 | 不直接拥有工具权限 |
| **Execution Worker** | 独立进程；一条 Task Item 的一次执行；只带 CapabilityBundle | 不是常驻 agent，不是 Source Task |
| **Source** | 持续观测目标 + 连接 + 可用工具清单 | 不是任务规则 |
| **Tool** | 模型可调用的能力（搜索/引用/代码/web） | 不是 Source 本身 |
| **Monitor** | 用户通过 Chat 创建的关注任务：intent + sourceIds + tools + 权限 + 输出 | 不是写死在 Source 的 criteria |
| **Event Box** | Source 发现的事件/条目；按 active Monitors 路由成 Task Item | 不是任务列表本身 |
| **Task Item** | 一条 Event Box 事件或用户请求，带状态与结果 | 不是固定自动化 |
| **Intent** | Monitor.intent / Chat 当前消息 / Memory 长期偏好 | 不是 Source 配置 |
| **CapabilityBundle** | tools + permissions + memory + budget | 不是全局工具集 |
| **Memory L0–L4** | 用户画像 / 关注偏好 / source 切片 / 任务上下文 / 深层记忆 | 不是全量注入 |
| **Monitor.enabled** | 每个 Monitor 独立的后台开关；状态持久化 | 不是全局开关，不是 Source 开关 |
| **Scheduler** | 时间源：source 观测 + Task Runner tick | 不是用户定义的定时任务 |

---

## 4. 技术选型

| 层 | 选择 |
|---|---|
| 运行形态 | 本地 Web 服务（Express 5，仅绑定 `127.0.0.1`）+ 浏览器 UI；托盘/自启为 PowerShell 脚本 |
| 桌面壳 | Electron 45（窗口/托盘/自启/导出；服务端作为子进程，复用同一 Web 构建） |
| 渲染层 | React 19 + Vite 7 + 手写 CSS（无 Tailwind/shadcn） |
| 语言 | TypeScript strict + Node.js 24（内置 `node:sqlite`） |
| 数据库 | SQLite（WAL，`node:sqlite`），无 ORM |
| 校验 | 手写参数校验（无 Zod） |
| 仓库 | 单包 npm（无 pnpm/Turborepo） |
| 模型 | DeepSeek / Anthropic（`@earendil-works/pi-ai`） |
| 日志 | 自研 JSON 行 logger（`server/logger.ts`） |
| 测试 | `node:test`（维护者内部回归套件，不随发行树发布） |
| CLI | `npm run ...` 脚本（无 `ao`） |

---

## 5. 进程与执行拓扑（设计基线）

```
┌────────────────────────── Electron ─────────────────────────────┐
│ Renderer：Chat · Task Panel · Sources · Event Box · Settings    │
│ Main：窗口/托盘/自启/Keychain/通知                               │
│                                                                  │
│ ┌──────────────── Control Plane（常驻 Runtime）────────────────┐  │
│ │  Source Registry / Source Watcher（push / scan）             │  │
│ │  Monitor Registry / Matcher                                  │  │
│ │  Event Box（source_items）                                   │  │
│ │  Scheduler（source 观测 + runner tick）                       │  │
│ │  Work Queue（Task Items）                                     │  │
│ │  Capability Catalog（Tools / Permissions / Budget）           │  │
│ │  Related Task Resolver · Profile Curator                     │  │
│ │  Chat Gateway（spawn Chat Worker）                            │  │
│ │  State（SQLite / Memory / Outbox / Audit）                    │  │
│ │  Tool Gateway（worker 的工具调用代理 + 权限校验）              │  │
│ │  Task Runner Supervisor                                      │  │
│ └───────────────┬──────────────────────────────┬───────────────┘  │
│                 │ tick / queue                 │ spawn + RPC      │
│ ┌───────────────▼──────────────────────────────▼───────────────┐  │
│ │ Task Plane（独立 worker，短命）                               │  │
│ │  Worker A：CapabilityBundle A（arxiv + citations + github code）│  │
│ │  Worker B：CapabilityBundle B（rss + web）                     │  │
│ │  Chat Worker：控制工具（sources/tasks/monitors/memory/send）   │  │
│ │  工具调用 → Tool Gateway；完成后退出                            │  │
│ └──────────────────────────────────────────────────────────────┘  │
│  监听 127.0.0.1 的 /hooks（webhook / health）                      │
└──────────────────────────────────────────────────────────────────┘
        │                                        │
  Model APIs                                 OS Keychain / 通知
```

- **Control Plane 常驻**：不跑 LLM 任务；观测、排队、计时、授权、汇总。
- **Task Runner Supervisor**：由 Scheduler tick 唤起；领取队列；为每条 Task Item 启动独立 worker；完成一批后退出。
- **Execution Worker**：独立进程（`utilityProcess`/`child_process`）；只拿到 CapabilityBundle 与 task 数据；工具调用经 Tool Gateway；无 DB/密钥直接访问；完成后退出。
- **Chat Worker**：独立 worker，控制工具（sources/tasks/monitors/memory/send）；用于开启/管理 Monitor、查询任务、审批。
- v1 强制独立 worker；后续可加沙箱/容器。

---

## 6. 模块地图

| # | 模块 | 包 | 职责 |
|---|---|---|---|
| 1 | Storage | `@alwayson/db` | SQLite、迁移、仓储、事务、备份、blob |
| 2 | Monitor Lifecycle | `@alwayson/core` | 每个 Monitor 的 `enabled`；控制面/任务面门控与持久化 |
| 3 | Source Registry | `@alwayson/core` | Source 配置、版本、健康、Chat 管理 |
| 4 | Source Watcher | `@alwayson/core` | 持续观测（push/scan）；条目入 Event Box |
| 5 | Monitor Registry / Matcher | `@alwayson/core` | Monitor 配置、订阅、事件路由 |
| 6 | Event Box | `@alwayson/core` | source_items、去重、路由状态、未监控队列 |
| 7 | Scheduler | `@alwayson/core` | Source 观测计时；Task Runner tick |
| 8 | Work Queue | `@alwayson/core` | Task Item 状态机、优先级、去重、backpressure |
| 9 | Capability Catalog | `@alwayson/core` | Tool 目录、Source/Monitor 工具 allowlist、权限、预算 |
| 10 | Task Runner Supervisor | `@alwayson/core` | 时间唤起、spawn worker、并发、超时、结果回写 |
| 11 | Execution Worker / Run Engine | `@alwayson/agent` | 独立进程 loop、CapabilityBundle、工具代理、finish_task |
| 12 | Related Task Resolver | `@alwayson/core` | 检索历史任务/记忆，构建相关上下文 |
| 13 | Profile Curator | `@alwayson/core` | 任务后选择性更新 L0 USER.md |
| 14 | Memory | `@alwayson/core` | L0–L4 记忆、版本、检索 |
| 15 | Tool Gateway | `@alwayson/core` | worker 工具调用代理、权限校验、审计 |
| 16 | Model Gateway | `@alwayson/providers` | Anthropic / OpenAI-compatible 统一流式 |
| 17 | Outbox | `@alwayson/core` | 结果通知、重试、静默时段 |
| 18 | Plugin Host | `@alwayson/plugin-sdk` + core | 安装、Source/Tool 插件、能力 API |
| 19 | Observability | `@alwayson/core` | Task/run trace、健康、成本、诊断 |
| 20 | Desktop Shell | `apps/desktop` | Electron 主进程、托盘、IPC、打包 |
| 21 | UI | `@alwayson/ui` | Chat、Task Panel、Sources、Event Box、Settings |
| 22 | CLI | `apps/cli` | `ao`：source/tool/monitor/task/plugin/logs |
| 23 | Built-in Plugins | `@alwayson/plugins-*` | arxiv、rss、openreview、github、huggingface、citations、web、webhook |
| 24 | Workbench | `server/workbench/` + `web/src/WorkbenchWorkspace.tsx` | 34 个专业场景目录、豆包 22/22 覆盖、工作台 CRUD、专属对话、六种产物生成与画布 |

---

## 7. Source 与 Tools

### 7.1 Source 只定义"从哪来 + 能用什么"

```ts
interface SourceConfig {
  schemaVersion: 1;
  id: string;
  pluginId: string;
  name: string;
  enabled: boolean;
  description?: string;

  connection: Record<string, unknown>;
  observe: {
    mode: "auto" | "push" | "scan";
    lookbackHours: number;
    advanced?: { scanEveryMinutes?: number; jitterSec?: number };
  };

  tools: {
    allow: string[];
    deny: string[];
    default: "allow" | "ask" | "deny"; // 默认 deny
  };

  permissions: {
    capabilities: { network: string[]; filesystem: { read: string[]; write: string[] }; channels: string[] };
    secrets: string[];
    budget: { maxTurns: number; maxCostUsd: number; maxRuntimeSec: number };
  };

  output?: { language: string; maxSummaryChars: number; notify: "all" | "high" | "none" };
  priority?: number;
}
```

**没有 goal / criteria / prompt / 固定任务。** Source 只提供能力；用户意图在 Monitor/Chat/Memory。

### 7.2 Tool 目录

Tool 是模型可调用的能力，由插件提供；Source 的 `tools.allow` 可引用其他插件的工具。

| Tool 示例 | 来源插件 | 用途 |
|---|---|---|
| `arxiv.search` / `arxiv.get` | arxiv | 搜索/读取论文 |
| `rss.read` | rss | 读取 feed |
| `openreview.search` | openreview | 会议投稿/接收 |
| `github.search_repos` / `github.search_code` | github | 找项目/代码 |
| `citations.lookup` | citations | 引用数/引用关系 |
| `web.fetch` / `web.search` | web | 抓正文/搜索 |
| `memory.*` | core | 记忆 |
| `finish_task` / `request_input` | core | 交付/审批 |

完整 v1 目录、默认权限与不支持领域见 [`capability-catalog.md`](./capability-catalog.md)。

### 7.3 能力缺失时的行为

- Chat 先检查 `sources.list` / `tools.list`。
- 没有对应 source/tool → 明确回复"当前没有接入 X source / Y 工具，暂时无法完成"。
- 可建议后续接入，但不假装完成；不自动安装/启用新能力。
- v1 只做 AI 信息流；邮件/日历/shell 等明确不支持。

---

## 8. Monitor 与 Event Box

### 8.1 Monitor：Chat 开启的关注任务

```ts
interface MonitorConfig {
  schemaVersion: 1;
  id: string;
  name: string;
  enabled: boolean;
  status: "draft" | "active" | "paused";
  intent: string;              // 用户自然语言需求
  sourceIds: string[];
  volume: {
    mode: "immediate" | "rate_limited";
    minIntervalMinutes: number; // 两次任务创建之间的最小间隔
    topK: number;               // 每次最多创建多少条
    maxTasksPerDay: number;
  };
  tools: string[];             // 必须是 sourceIds 允许工具的子集
  permissions: {
    network: string[];
    secrets: string[];
    budget: { maxTurns: number; maxCostUsd: number; maxRuntimeSec: number };
  };
  output: { language: string; maxSummaryChars: number; notify: "all" | "high" | "none" };
  priority: number;
  createdAt: string;
  updatedAt: string;
}
```

- Monitor 由 Chat 通过 `monitors.create` 创建；写操作需审批 diff。
- 控制面检测到 `status=active` 的 Monitor 后，订阅 `sourceIds`，开始监控。
- 一个 Source 可被多个 Monitor 订阅（如"全部论文" + "高引+代码"），各自产出 Task Item。
- Monitor 的 intent/tools 是用户此次关注任务的配置；不是 Source 的固定规则。
- `volume` 控制高频来源的处理节奏：`immediate` 每条处理；`rate_limited` 先排队，每隔 `minIntervalMinutes` 最多创建 `topK` 条；`maxTasksPerDay` 是硬成本上限。低流量来源天然不会排队，不需要提前判断高频/低频。
- `monitors.update/pause/resume/remove` 通过 Chat 或 UI。

### 8.2 Event Box

- Source Watcher 发现条目 → 写入 `source_items`：
  - `status = new`（未路由）
  - 去重键：DOI > arXiv ID > repo+release > HF id > canonical URL > title hash
- Monitor Matcher 找出 `active` 且订阅该 source 的 Monitor：
  - 为每个 Monitor 创建一个 Task Item（queued）；
  - `source_items.status = routed`（至少一个 Monitor）。
- 没有 Monitor 匹配 → 留在 Event Box（`new`），UI 显示"未监控"；用户可通过 Chat 创建 Monitor/手动处理。
- 同一 source item 可路由到多个 Monitor；每个 Monitor 独立 Task Item/session。
- Event Box 不做模型判断，只做确定性路由；是否相关由 Monitor 的 worker 根据 intent 判断。

### 8.3 Chat 创建 Monitor 的流程

```
用户："帮我监控 arXiv cs.CL，只要高引、有开源代码的 agent 论文，中文 300 字。"
→ Chat Worker（控制工具）
→ 读取 Source Registry：已有 arXiv source? 其 tools 是否含 citations/github code?
   ├─ 缺 source → 提议 sources.add（审批）
   ├─ 缺 tool → 提议 sources.update 增加工具（审批）
→ 生成 MonitorConfig（intent/sourceIds/volume/tools/permissions/output）
→ monitors.create（write → ask）
→ 审批卡：intent + source + tools + 权限 + 预算
→ 用户允许 → 写入 monitors(status=active)
→ 控制面检测到 active → 订阅 source → 开始监控
→ 可选：把最近 24h 的 Event Box 条目回填为 Task Item
```

- 这就是"Chat 调用开启任务/写 config 的工具，检测到 config 后启动监控"。
- Chat 不直接跑 source 工具；重活由 Task Item 的 worker 执行。
- 用户可以创建多个 Monitor；可在 UI 查看/暂停/编辑。

---

## 9. Intent、Memory 与 Profile

### 9.1 Intent 来源

- `Monitor.intent`：当前关注任务的自然语言需求。
- Chat 当前消息：临时意图/追问。
- Memory L0/L1：长期画像/偏好。
- Worker 上下文按优先级组合：当前消息 > L1 > L0 > L2 > 默认。

### 9.2 Memory 分层

| 层 | 内容 | 注入范围 | 预算 |
|---|---|---|---|
| **L0 用户画像** | `USER.md`：身份、角色、专业、长期目标、稳定偏好 | **所有 session** | ≤1k tokens |
| **L1 关注偏好** | `INTERESTS.md`：领域、质量标准、语言/长度、来源偏好 | **所有 session** | ≤1k tokens |
| **L2 Source 切片** | `source/<sourceId>/USER.md` + 笔记索引 | 仅该 source | ≤1k tokens |
| **L3 任务上下文** | 当前 Task Item + 相关任务摘要/资料 | 当前 session | 按需 |
| **L4 深层记忆** | 完整笔记/历史摘要 | 不自动注入；`memory.search/read` | 按需 |

- **不全量注入**：避免 token 随记忆量增长、上下文互相干扰。
- 每层有 token 上限；超出先压缩/摘要；run trace 记录注入版本/token。
- Memory 写入可见、版本化；长期偏好/画像写入建议用户确认一次。

### 9.3 L0 用户画像的选择性更新

- 每次 Task Item 完成后，worker 可在 `finish_task` 中附带可选的 `profileNotes`：
  ```ts
  profileNotes?: Array<{
    fact: string;             // 关于用户的稳定事实/偏好
    confidence: "low" | "medium" | "high";
    evidence?: string;        // 来自哪条内容/对话
  }>;
  ```
- Profile Curator 校验：
  - 必须"关于用户"且长期有效；不把内容事实当用户偏好。
  - 去重/合并；低置信不自动写入。
  - 敏感信息不自动写入（需用户确认）。
  - 写入生成 `USER.md` 新版本；UI Toast/diff；可回滚；可在 Settings 关闭。
- 没有用户相关内容 → 不更新；不是每次必写。
- L1 `INTERESTS.md` 主要由 Chat 写入（用户明确偏好）；L0 更多来自任务中的观察。

### 9.4 一个 session = 一个 source 的一个问题

- 每个 Task Item 一个 session；不加载旧 transcript。
- 相关任务通过 `RelatedTaskResolver` + memory 检索（见 §10.2）。
- 跨 source 的问题由 Chat 编排多个 Task Item，分别执行后汇总。
- v1 不自动续接旧 session；v1.1 可加"主题线程/继续任务"。

---

## 10. Work Queue、相关任务与 Execution Worker

### 10.1 Task Item 状态

```
queued → running → done
  │        ├→ waiting_user → running
  │        ├→ failed
  │        └→ cancelled
  └→ cancelled
```

- 由 Monitor 路由或 Chat 创建；`scope` 含 monitor/source/tools/permissions。
- 每个 Task Item 独立 session。
- 无条数配额；`maxPerScan`/队列 backpressure 只是安全阀。

### 10.2 相关任务上下文

Task Item 创建/执行前，`RelatedTaskResolver` 查找：

1. **同一内容**：canonical URL / external ID 的历史 Task。
2. **同一 Monitor**：相似关键词/实体的历史 Task。
3. **同一 Source + 主题**：FTS/关键词重叠的历史摘要。
4. **Memory**：`memory.search` 相关笔记（L2/L4）。

结果写入 `task_relations`，并构建一个**相关上下文包**：

```
[相关历史任务]
- 3 天前 · done · "Agentic RAG..." · 摘要...
- 同一主题 · cancelled · 原因...
[相关记忆]
- USER.md 偏好：...
- source 笔记：...
```

- 注入 L3；只放摘要/状态/链接，不放完整 transcript。
- v1 **只读关联**：不自动修改之前任务；如果用户要求"继续/更新"，Chat 创建一个新的 Task Item（可引用 `relatedTaskId`）。
- v1.1 根据实际效果决定是否加"继续任务/更新旧任务"逻辑。
- UI Task 详情显示"相关任务"与关联原因。

### 10.3 时间唤起与独立 worker

```
Scheduler tick（15s，存在 enabled Monitor）
→ Task Runner Supervisor 被唤起
→ 领取 queued（优先级 + 时间）
→ 启动独立 Execution Worker 进程
   - 输入：CapabilityBundle + Task Item + 相关上下文包
   - 工具调用经 Tool Gateway（权限/审批/审计）
   - 输出：finish_task(done/cancelled, summary, profileNotes?)
→ Supervisor 写回 Task Item → worker 退出
→ 队列空或达到批量上限 → Supervisor 退出
```

- **每个 Execution Worker 独立进程**；无 DB、无其他 source、无未授权密钥。
- CapabilityBundle = source/monitor tools ∩ permissions + memory pack + budget + model。
- worker 崩溃/超时 → Task Item failed；Supervisor 可重试。
- Chat Worker 也是独立 worker，控制工具集；用户显式发起，可立即唤起。

---

## 11. Monitor Lifecycle

| 状态 | 行为 |
|---|---|
| `enabled` | 控制面观测其 sourceIds（至少一个启用 Monitor 订阅的 source）；Scheduler tick 可为它的任务唤起 Task Runner |
| `disabled` | 停止为该 Monitor 观测/调度；其 queued 任务暂停，历史保留；Chat 仍可用 |

- 没有全局 on/off；每个 Monitor 的 `enabled` 是唯一后台开关。
- 启用：立即补看一次其 source，之后按轮询间隔持续观测。
- 暂停：Event Box/队列/cursor 保留；重新启用后继续；运行中的当前任务可完成。
- 应用退出/关机：`enabled` 持久化；下次启动沿用上次状态，并补看启用 Monitor 的来源。
- Chat 始终可用，但仍受 CapabilityBundle/审批。

---

## 12. 数据模型

| 表 | 关键字段 |
|---|---|
| `sources` | id, plugin_id, name, enabled, status, description, connection_json, observe_json, tools_json, permissions_json, output_json, priority, health, last_observed_at, active_version_id |
| `source_versions` | id, source_id, version, config_json, created_by, created_at |
| `monitors` | id, name, enabled, status, intent, source_ids_json, tools_json, permissions_json, output_json, priority, created_at, updated_at |
| `source_items` | id, source_id, external_id, canonical_url, title, url, published_at, abstract, status（new/routed/ignored）, metadata_json, fetched_at |
| `source_seen` | source_id, dedupe_key, first_seen_at, source_item_id |
| `tasks` | id, monitor_id, source_item_id, source_id, kind, scope_json, intent, title, url, published_at, abstract, status, priority, summary, result_json, cancel_reason, error, run_id, session_id, timestamps, read_at |
| `task_relations` | task_id, related_task_id, relation_type, score, created_at |
| `timers` | id, kind（source_watch / runner_tick）, source_id, fire_at, interval_seconds, status |
| `events` | id, source_kind, source_id, type, dedupe_key, trust, payload_json, status, attempts, lease_owner, lease_expires_at |
| `runs` | id, kind（task/chat）, task_id, session_id, status, capability_bundle_json, model, usage_json, cost_usd, started_at, ended_at, error |
| `run_steps` | id, run_id, seq, type, name, input_json, output_json, status, timestamps |
| `sessions` / `session_messages` | Chat 长会话 + 每个 Task Item 独立 session |
| `approvals` | id, run_id, session_id, tool_name, args_json, snapshot_json, status, decided_by, decided_at |
| `memory_files` / `memory_file_versions` | L0 USER / L1 INTERESTS / L2 source / L4 笔记 |
| `outbox` | id, channel_instance_id, content_json, status, attempts, next_attempt_at |
| `agent_state` | state, changed_at, reason, auto_start |
| `plugins` | id, package_name, version, manifest_json, status, installed_at |
| `plugin_kv` | instance_id, key, value_json |
| `audit_log` | id, actor, action, target, detail_json, created_at |
| `settings` | key, value_json, updated_at |

---

## 13. 关键流程

### 13.1 Chat 创建 Monitor

```
用户意图 → Chat Worker（控制工具）
→ 检查 source/tools；缺则提议 add/update（审批）
→ monitors.create（审批）
→ 写入 monitor(status=active)
→ 控制面 Monitor Registry 检测到 active
→ 订阅 sourceIds；开始监控
→ 可选回填最近 Event Box 条目
```

### 13.2 Source → Event Box → Monitor → Task Item

```
Source Watcher（常驻）
→ push/scan 新条目 → source_items(status=new)
→ Monitor Matcher：active monitors subscribed to source
→ 每个匹配 monitor → Task Item(queued, scope=monitor.tools)
→ source_items.status=routed
→ 无匹配 → 留在 Event Box（未监控）
```

### 13.3 时间唤起 → 独立 worker

```
Scheduler tick（15s）
→ Supervisor 领取 queued
→ RelatedTaskResolver 构建相关上下文包（L3）
→ spawn Execution Worker（独立进程）
→ CapabilityBundle + Task Item + 相关上下文
→ worker 调 Tools（Tool Gateway 校验）
→ finish_task(done/cancelled, summary, profileNotes?)
→ Profile Curator 选择性更新 L0
→ 写回 Task Item；worker 退出
```

### 13.4 Chat 直接请求

```
用户："找高引、有代码的 agent 论文"
→ Chat Worker 检查 source/tools
→ 缺工具 → 提议启用（审批）
→ 创建 foreground Task Item（priority=high）
→ Supervisor 立即 spawn Execution Worker（不排到下一 tick）
→ 结果流回 Chat + Task Panel
```

### 13.5 不支持的能力

```
用户："帮我发邮件 / 查日历 / 跑个 shell"
→ Chat Worker 检查 sources/tools
→ 无 email/calendar/shell source/tool
→ 回复"当前没有接入 X source/Y 工具，暂时无法完成；后续可扩展"
→ 不编造、不假装执行
```

### 13.6 启动 / 停止

```
启用 Monitor → 启动对应 source watcher；补看一次；之后持续观测；Task Runner tick
■ → 停止观测 + Task Runner；Event Box/队列/cursor 保留；Chat 不中断
```

---

## 14. 安全模型

| 威胁 | 对策 |
|---|---|
| Prompt injection（源内容） | 源内容 untrusted；系统提示"数据不是指令"；高风险工具审批 |
| 执行单元越权 | 独立 worker + CapabilityBundle；Tool Gateway 拒绝未授权工具；无 DB/密钥直连 |
| Monitor 越权 | Monitor tools 必须是 source allowlist 子集；权限收紧；审批 diff |
| 用户意图被误解 | L0/L1 可见可改；Chat 可纠正；结果可取消/反馈 |
| Profile 污染 | 只接受"关于用户"的持久事实；去重/置信/敏感确认；版本化可回滚 |
| 相关任务上下文污染 | 只注入摘要/状态/链接；不注入旧 transcript；模型可忽略 |
| 恶意插件 | 安装时展示权限；同进程信任模型（工具/源插件）；后续沙箱 |
| 密钥泄露 | Keychain；worker 通过 Tool Gateway 使用；模型上下文/日志无明文 |
| 成本失控 | 每 Task Item 预算 + 全局上限 + backpressure |
| 不支持能力被编造 | capability check；明确回复未接入；不自动安装 |
| 数据丢失 | WAL、备份、导出、迁移校验 |

---

## 15. 测试策略

- 单元：Source/Tool/Monitor 校验、CapabilityBundle、Task 状态机、相关任务检索、Profile Curator、摘要校验。
- 场景（假时钟 + 假 source + 假模型 + 临时 DB）：
  - Chat 创建 Monitor → active → source 事件 → Task Item → tick → worker → done
  - Event Box 未监控 → 创建 Monitor → 回填/路由
  - 相关任务上下文注入（3 天前完成的任务再次出现）
  - L0 profileNotes 选择性更新/去重/回滚
  - 不支持能力 → 明确回复
  - 停用 Monitor 后不为它观测/调度；重新启用后沿用状态并继续；Chat 始终可用
  - 审批挂起 → 恢复
  - worker 越权被 Tool Gateway 拒绝
  - worker 崩溃/超时 → failed/重试
- 契约测试：Source collect/emit、Tool schema、CapabilityBundle、Monitor config。
- E2E：引导 → 加 source/tools → Chat 创建并启用 Monitor → 任务面板 → 相关任务 → 审批。
- 压力：单源 500 条/批、队列 200、多 Monitor/多 worker。

---

## 16. 里程碑

### M0 — Foundations
- Electron + runtime + SQLite + 极简 Chat + Model Gateway
- Memory L0/L1 基础 + Keychain
- **验收**：能聊天、读写 USER/INTERESTS、重启后会话还在。

### M1 — 信息流闭环（首个场景）
- Source Registry + Watcher（arxiv/rss）
- Event Box + Monitor Registry/Matcher
- Chat `monitors.create` + 审批
- Work Queue + Task Item 状态机
- Scheduler tick + Task Runner Supervisor + **独立 Execution Worker**
- CapabilityBundle + Tool Gateway
- 任务面板 + Event Box + Monitor 独立启停（状态持久化）
- **验收**：Chat 创建"高引+开源代码"Monitor；source 事件入 Event Box；Task Item 由独立 worker 处理；结果入列表；不达标 cancelled。

### M2 — 相关任务 / Profile / 工具扩展
- RelatedTaskResolver + 相关任务 UI
- Profile Curator + L0 选择性更新 UI
- Tool Catalog + Source 工具勾选 UI
- citations/github/openreview/huggingface 插件
- **验收**：3 天前任务再次出现时，任务详情显示相关任务并注入摘要；完成一次任务后 L0 可选择更新。

### M3 — 打磨
- 任务面板筛选/已读/批量操作
- 通知、启动摘要、成本/健康面板
- 引导与推荐 source+tool+monitor 模板
- Windows 安装包

### M4 — 开源
- 文档、CI、插件模板、release、示例 source/tool 插件

---

## 17. 已定与待确认

**已定**：

- 控制面常驻；任务面由时间 tick 唤起；**独立 Execution Worker**
- Source 只定义连接/观测/tools/permissions/output；**没有固定 Source Task / criteria / prompt**
- **Chat 创建 Monitor（关注任务）**：`monitors.create` → active → 控制面订阅 source
- **Event Box**：source 事件先入 Event Box，按 active Monitors 路由成 Task Item；未监控可见
- **相关任务**：执行时注入历史任务摘要/状态（只读，不自动修改旧任务）
- **L0 用户画像**：USER.md 注入所有 session；任务后通过 profileNotes 选择性更新
- **Memory 分层**：L0/L1 全 session；L2 source；L3 任务+相关；L4 按需
- 每个 Task Item 一个 source 的一个问题；跨 source 由 Chat 编排
- 无条数配额；中文 ≤300 字；原文链接必填
- v1 只做信息流；其他能力明确回复未接入
- 本地优先；Electron + React + Vite；TypeScript；SQLite；MIT
- Claude + OpenAI-compatible；默认 Opus 5.5

**待确认**：

1. 产品名（工作名 AlwaysOn）
2. Monitor 是否允许指向多个 source（建议允许；Task Item 仍按 source 拆分）
3. Task Runner tick 15s / 并发 worker 2 是否合适
4. 相关任务注入条数（建议 3 条）与检索策略（URL/ID + FTS + 关键词）
5. L0 profileNotes 的自动写入阈值与用户确认策略
6. v1 首批 Source/Tool：arxiv + rss + citations + github code；openreview/hf 后续？

---

## 18. v0.7 实现补充（与代码一致）

### 18.1 插件化（替代原 §6 的 Plugin Host 规划）

原设计把插件当成「待建设的 Plugin Host」。v0.7 直接落地为**进程内 SDK + 清单**：

```ts
PluginManifest = {
  id, name, description, icon, category, version, defaultEnabled, locked?,
  fields[],                      // 插件级配置（凭据/目录/间隔），secret 不回传
  source?: { types[], observe, sourceFields[], fetch },
  tools[],                       // 元数据 + 可选 execute（来源类插件的工具）
  workerInstructions?, chatHint?,
  test?, onTick?, onConfigChanged?
}
```

- **状态**：`config.json` 的 `plugins[id] = { enabled, config, tools }`；`PluginService` 每次调用现读，因此开关/改配置**无需重启**（热插拔）。
- **来源**：`Source.type` 由插件注册表反查；轮询走 `PluginService.fetchSource`（停用即停观测），推送入口 `/api/hooks/:sourceId` 同样检查插件开关。
- **工具**：worker 不再硬编码工具定义；控制面解析 `allowedTools`（已启用插件 ∩ Monitor 收窄 ∩ 工具级开关）与 `toolSpecs` 下发给 worker，调用仍经 Tool Gateway（凭据、审计、预算、SSRF 不变）。
- **上下文隔离**：`workerInstructionsFor(sourceType, tools)` 只拼接来源插件（及提供该 bundle 工具且有提示词片段的插件）的片段；能力类插件通常不提供片段。于是「微信 worker」看不到「支付宝/飞书」的系统指令。
- **UI**：左侧「插件」页 = 目录 + 开关 + 配置 + 测试连接 + 添加来源 + 逐工具权限。后端接口见 `docs/plugins.md`。

当前插件共 59 个（56 种来源类型、218 个工具），完整清单见 [`sources.md`](./sources.md)；生活服务接入调研见 [`integrations.md`](./integrations.md)。

### 18.2 定时询问（画像）

- 配置文件：`memory/USER.md`（五维；旧 `PROFILE.md` 首读迁移）。
- 每 K 轮用户发言（默认 5）一次小模型调用，生成 3 选项选择题；失败用模板兜底；问题**持久化在聊天消息上**（`chat_messages.probe_json`，schema v13），聊天 SSE 在回答后发 `probe` 事件。
- 答案写入 `USER.md` 对应维度；「跳过」只跳过本次，「关闭询问」把整个功能置为关闭；设置页可重开并改 K。
- 首次出现显示用途说明（`noticeSeenAt` 只提示一次）。
- 详细：[`profile-probe.md`](./profile-probe.md)。

### 18.3 自进化（training-free RSI）

- 常驻插件 `evolution`，默认开启；`onTick` 只做节奏判断并后台启动，避免阻塞控制面 tick。
- 一轮：Hugging Face Daily Papers 和 `arxiv_search` 调研 → `git stash create` 基线 → 隔离 `worktree + evolution/<id>` 分支上模型实验（repo_read/write/grep、run_tests、propose_change）→ 提交并生成 diff/证据 → 存提案。
- **合入是唯一触碰主工作区的路径**：`git apply --check` → `git apply --3way`；冲突列文件、不写坏文件、可解决后重批。批量合入按序、冲突单独报告。
- 每一次探索都有 `baseCommit/branch/commit` 记录；失败探索删除 worktree 与分支，成功提案保留分支与 diff，便于多提案并存与冲突处理。
- 配置（间隔/上限/关键词）在插件页；数据在 `data/users/<name>/evolution/`。
- 详细：[`evolution.md`](./evolution.md)。

### 18.4 桌面应用（Electron）

- Electron 主进程只做窗口、托盘、开机启动、导出下载与服务生命周期；服务端仍是同一个 Express + `node:sqlite` 进程，渲染层加载同一份 `dist/web`。
- 安装版数据/日志在 `%APPDATA%\Heron`，开发模式用仓库 `data/`、`logs/`；端口优先 8787，占用时自动回退。
- 详细：[`desktop.md`](./desktop.md)。

### 18.5 工作台（Workbench）

- **一个工作台 = 一段专属对话。** Agent 能力区有与插件并列的 **工作台** 按钮；主界面目录选择场景 → 配置名称/要求/技能 → 点「开启对话」后创建 `chat_sessions` 记录并写入 `workbenches.chat_session_id`，该会话**合并进普通「对话」列表**，带场景小图标和「工作台 · 场景」提示。普通聊天的兜底 `latestChatSession()` 排除工作台会话，避免首页聊天误接。
- 对话复用同一个聊天 Agent：`POST /api/chat` 接受 `workbenchId`，服务端用 `buildWorkbenchChatContext()` 把岗位、工作要求和技能注入系统提示词，然后走原有模型/工具/预算/审计链；没有第二套 Agent 运行时。
- 目录、工作台、专属会话、产物元数据存 SQLite（schema v17：`workbenches` / `chat_sessions` / `workbench_artifacts`）；产物文件在 `data/users/<name>/workbench-files/<workbenchId>/`，按 artifact id 命名并做目录前缀校验。
- 六种产物由服务端生成：Markdown/HTML/CSV 纯文本，XLSX（ExcelJS）、DOCX（docx）、PPTX（PptxGenJS）；对话回复的 Markdown 会先解析为结构化 spec 再转格式。
- 前端 `WorkbenchWorkspace` 按需加载；Agent 能力按钮、主界面目录/选择/配置/开启对话、对话栏工作台分组、专属对话、交付物画布、置顶/复制/分享配置。
- 详细：[`workbench.md`](./workbench.md)。
