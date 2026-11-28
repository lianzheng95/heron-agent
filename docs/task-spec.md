# Task List / Event Box / Monitor 规格

> 状态：Draft v0.5 · 2026-11-25
> 关联：[`architecture.md`](./architecture.md) §8/§10 · [`source-spec.md`](./source-spec.md) · [`capability-catalog.md`](./capability-catalog.md)

**Task Item 是工作与输出单元。** Source 事件先进入 **Event Box**；active **Monitor** 把事件路由成 Task Item；Task Runner 由时间 tick 唤起，为每条 Task Item 启动**独立 Execution Worker**，执行完退出。

**没有固定任务规则 / 条数配额 / 定时日报。** 用户意图来自 Monitor.intent + Chat + Memory。

---

## 1. 三个对象

| 对象 | 是什么 | 不是什么 |
|---|---|---|
| **Monitor** | 用户通过 Chat 创建的监督任务：intent + sourceIds + tools + 权限 + 输出 | 不是 Source 配置，不是固定 criteria |
| **Event Box** | Source 发现的事件/条目；按 active Monitors 路由 | 不是任务列表本身 |
| **Task Item** | 一条事件或用户请求，带状态/结果/相关任务 | 不是固定自动化 |

---

## 2. Monitor 数据结构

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
    minIntervalMinutes: number; // rate_limited 两次创建任务的最小间隔
    topK: number;               // 每次最多处理多少条
    maxTasksPerDay: number;     // 硬成本上限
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

- Chat 通过 `monitors.create/update/pause/resume/remove/list/get` 管理。
- active monitor 由控制面订阅 `sourceIds`；source 事件路由成 Task Item。
- 同一 source 可被多个 Monitor 订阅。
- Monitor 的 tools 超出 source allowlist → draft + 提示补 source 工具（审批）。

**v0.0.1 实际实现子集**：`id / name / enabled / sourceIds / intent / volume / createdAt`。除 `id/createdAt` 外均可在 UI 中以 JSON config 查看和编辑；`status/tools/permissions/output/priority` 尚未实现，因此没有放进 config 以免出现“可改但不生效”的假配置。

**高频来源处理（v0.0.1）**：

- `immediate`：每条匹配立即创建 Task Item。
- `rate_limited`：新条目先进入 Monitor 的 `pending` 缓冲；每隔 `minIntervalMinutes`，按排序取至多 `topK` 条创建 Task Item，其余继续排队，等待下一个间隔。
- `maxTasksPerDay` 对两种模式都生效；创建任务前检查过去 24 小时的 task 数。
- arXiv 默认 `rate_limited` 60 分钟 / 每次 1 条 / 每日 20；RSS 默认 `immediate` / 每日 20。
- v0.0.1 的队列排序按 `publishedAt`（缺失时 `discoveredAt`）倒序；语义排序后续加。
- 不需要在创建时判断高频/低频：低流量来源队列几乎不会积压；高流量来源自动受速率限制。Chat 直接采用安全默认并说明可调。

---

## 3. Event Box

```ts
interface SourceItem {
  id: string;
  sourceId: string;
  externalId: string;
  canonicalUrl?: string;
  title: string;
  url: string;
  publishedAt?: string;
  abstract?: string;
  status: "new" | "routed" | "ignored";
  metadata?: unknown;
  fetchedAt: string;
}
```

- Source Watcher 发现条目 → 去重 → `source_items(new)`。
- Monitor Matcher 找到 active 且订阅该 source 的 Monitor：
  - 每个 Monitor 创建一个 Task Item(queued)；
  - `source_items.status = routed`。
- 没有 Monitor → 留在 Event Box（`new`），UI "未监控"；用户可 Chat 创建 Monitor 或手动处理。
- 同一事件可路由到多个 Monitor；各自 Task Item/session。
- Event Box 不做模型判断；相关性由 worker 根据 Monitor.intent 判断。

---

## 4. Task Item 数据结构

```ts
interface TaskItem {
  id: string;
  kind: "source_item" | "user_request";

  monitorId?: string;            // source_item 路由时必填
  sourceItemId?: string;
  sourceId?: string;
  sourceName?: string;

  scope: {
    sourceIds: string[];
    tools: string[];             // CapabilityBundle 的工具子集
    permissionsRef: string;
  };

  intent?: string;               // user_request / monitor intent snapshot
  relatedTaskIds?: string[];     // RelatedTaskResolver 结果

  externalId?: string;
  canonicalUrl?: string;
  url?: string;
  title: string;
  abstract?: string;             // ≤8 KB
  publishedAt?: string;

  status: TaskStatus;
  priority: number;

  summary?: string;              // done 结果（≤300 字默认）
  resultJson?: unknown;
  cancelReason?: string;
  error?: string;

  runId?: string;
  sessionId?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  readAt?: string;
}

type TaskStatus = "queued" | "running" | "waiting_user" | "done" | "cancelled" | "failed";
```

---

## 5. 状态机

```
queued → running → done
  │        ├→ waiting_user → running
  │        ├→ failed → (retry) → queued
  │        └→ cancelled
  └→ cancelled
```

- `readAt` 独立字段，不是状态。
- 取消原因：`not_relevant` / `no_open_source_code` / `user_cancelled` / `low_quality` / `duplicate` 等。

---

## 6. 创建

### 6.1 Source 事件 → Monitor → Task Item

```
Source Watcher → source_items(new)
→ Monitor Matcher（active + sourceIds）
→ 每个匹配 Monitor → Task Item(queued)
   scope = monitor.tools ∩ source.tools + permissions
   intent = monitor.intent snapshot
→ source_items.status=routed
```

### 6.2 Chat 创建 foreground Task Item

```
用户："找高引、有代码的 agent 论文"
→ Chat Worker 检查 source/tools；缺则提议启用（审批）
→ tasks.add({ kind:"user_request", intent, scope, priority:"high" })
→ Task Item(queued)
→ Supervisor 立即 spawn worker（交互路径）
→ 结果流回 Chat/Task Panel
```

- Chat 自身不调用 source 工具；只做理解/规划/权限检查。
- 新工具/权限需审批；scope 不能超过 source/monitor 允许。

---

## 7. 相关任务（历史关联）

### 7.1 何时检索

Task Item 创建时 + worker 启动前，`RelatedTaskResolver` 查找：

1. 同一内容：canonical URL / external ID 的历史 Task。
2. 同一 Monitor：相似关键词/实体的历史 Task。
3. 同一 Source + 主题：FTS/关键词重叠的历史摘要。
4. Memory：`memory.search`（L2/L4）。

### 7.2 注入什么

- 最多 3 条相关任务；每条：标题、状态、完成时间、≤200 字摘要、链接。
- 只注入摘要/状态/链接；**不注入旧 transcript**。
- 写入 `task_relations(task_id, related_task_id, relation_type, score)`。
- UI Task 详情显示"相关任务"与原因（同一 URL / 同主题 / 同 Monitor）。

### 7.3 是否修改旧任务

- **v1 只读关联**：不自动修改之前 Task Item。
- 用户要求"继续/更新"→ Chat 创建新的 Task Item，带 `relatedTaskId` 和明确 intent。
- v1.1 根据实际效果决定是否加自动更新/续接逻辑。

---

## 8. 执行

### 8.1 时间唤起

- Scheduler tick（默认 15s）→ queued 且所属 Monitor 为 enabled → Task Runner Supervisor。
- Supervisor 领取 Task Item；每条 Task Item 启动**独立 Execution Worker 进程**，进程不复用。
- 默认并发 2（`WORKER_CONCURRENCY`）；每个任务独立 runId，完成/失败/超时互不影响。
- Worker 完成后写回；Supervisor 批量结束退出。

### 8.2 Worker 上下文

```
[核心系统提示]
[L0 USER.md]                      # 用户画像，所有 session
[L1 INTERESTS.md]                 # 关注偏好，所有 session
[L2 source/<sourceId>/]           # 仅该 source
[Monitor.intent]
[Source description]
[本 bundle 允许的 Tool 描述]
[Task Item]
[L3 相关任务上下文]               # 相关任务摘要 + memory
```

- 每个 Task Item 一个 session；不加载旧 transcript。
- L4 深层记忆通过 `memory.search/read` 按需。
- Worker 无 DB/密钥直连；工具调用走 Tool Gateway。

### 8.3 完成

```ts
finish_task({
  status: "done",
  summary: string,               // ≤ output.maxSummaryChars（默认 300）
  result?: unknown,
  profileNotes?: Array<{ fact: string; confidence: "low"|"medium"|"high"; evidence?: string }>
})
finish_task({ status: "cancelled", reason: string })
```

- Host 校验 summary 长度；链接来自 Task Item。
- `profileNotes` 交给 Profile Curator；不是每次都有。
- 通知按 `monitor.output.notify` / 用户偏好。

### 8.4 审批 / 失败

- 高风险工具 → `waiting_user`；保存快照；worker 退出；用户答复恢复。
- 失败/超时 → `failed`；指数退避重试；可手动重试。
- worker 崩溃 → Supervisor 标记 failed/重试；不拖垮控制面。

---

## 9. L0 用户画像更新

- `finish_task.profileNotes` 是可选字段；worker 只在发现"关于用户的稳定事实/偏好"时提供。
- Profile Curator：
  - 过滤非用户内容、低置信、重复、敏感；
  - 生成 `USER.md` 新版本；
  - UI Toast/diff；可回滚；可在 Settings 关闭。
- 没有用户相关内容 → 不更新。
- L1 `INTERESTS.md` 主要由 Chat 写入；L0 更多来自任务观察。

---

## 10. 无条数配额

- 不设"每天 10–15 条"或分区配额。
- Source 事件持续进入 Event Box；Monitor 路由后持续处理。
- `maxPerScan` / 队列 backpressure 只是安全阀；不静默丢弃。
- 队列 >200：降低低优先级 source 观测频率、UI 告警；不丢弃已有 Task Item。

---

## 11. 去重与合并

- 去重键：DOI > arXiv ID > repo+release > HF id > canonical URL > title hash。
- Event Box 内去重；同一 source item 路由到多个 Monitor 时，每个 Monitor 各自 Task Item。
- 同一 Monitor 的同一内容不重复创建；已完成可显示"已处理过"。

---

## 12. UI

- 任务面板：全部 / 排队 / 执行中 / 需要你 / 完成 / 已取消 / **未监控（Event Box）**。
- 行：状态、标题、来源、工具、摘要、操作。
- 详情：摘要、原文、Monitor、scope/tools、相关任务、run trace、memory 注入量。
- Event Box：未路由 source 条目；"创建 Monitor"/"加入现有 Monitor"/"忽略"。
- Monitor 管理：Chat 创建/编辑/暂停；UI 可查看 active monitors、source 订阅、最近任务。

---

## 13. 示例

### 13.1 3 天前任务再次出现

```
3 天前：Task A（done）· "Agentic RAG..." · 摘要...
今天：同一 URL / 同主题新事件 → Task B(queued)
→ RelatedTaskResolver：找到 Task A（same_url / same_topic）
→ Worker 上下文注入 Task A 摘要 + 状态
→ 模型判断是否为新进展、是否引用旧结论
→ finish_task(done, 新摘要)（不修改 Task A）
→ UI 显示"相关任务：Task A"
```

### 13.2 Chat 创建 Monitor

```
用户："帮我监控 arXiv cs.CL，只要高引、有开源代码的 agent 论文。"
→ Chat 检查 source/tools；缺 citations/github code → 审批启用
→ monitors.create({ intent, sourceIds, tools, output })
→ active → 控制面订阅 arXiv source
→ source 事件 → Event Box → Task Item → worker
→ 结果入任务面板
```

### 13.3 不支持的能力

```
用户："帮我发邮件"
→ Chat 检查 sources/tools：无 email
→ 回复"当前没有接入 email source/工具，暂时无法完成"
→ 不创建 Monitor/Task Item
```

---

## 14. 边界情况

| 情况 | 处理 |
|---|---|
| Source 连接失败 | 记录 lastError，界面提示；不新建 Task Item；恢复后继续 |
| Monitor 暂停 | 不再路由新事件；其 queued 任务暂停；已有 Task Item/历史保留 |
| Monitor 删除 | 其 queued/running Task Item 取消（原因 monitor_deleted）；历史结果保留 |
| 没有 enabled Monitor | 不观测任何 source、不调度；Chat 始终可用 |
| 重复内容 | Event Box 去重；同 Monitor 不重复 |
| 相关任务太多 | 只注入 top 3；其余在详情可查 |
| L0 profileNotes 低置信 | 不自动写入；可进候选列表 |
| 摘要超 300 字 | finish_task 错误；重写；仍超 → failed |
| worker 崩溃 | failed/重试；不影响其他 worker |
| 需要新工具 | Chat 提议 source/monitor 工具变更（审批） |

---

## 15. 反模式

| 反模式 | 问题 | 正确做法 |
|---|---|---|
| 把 Monitor.intent 写进 Source | 需求变化要改 source | Monitor 独立配置 |
| Source 只勾一个搜索工具 | 无法判断高引/代码 | 允许 citations/github code/web |
| 给 worker 全部工具 | 越权/上下文爆炸 | CapabilityBundle 最小化 |
| 一次 worker 处理多条 | 上下文爆炸 | 一条 Task Item 一个 worker |
| 自动修改旧任务 | 不可控 | v1 只读关联；新 Task Item |
| 全量注入记忆/旧 transcript | token 爆炸/污染 | L0-L4 分层；相关摘要 |
| 定时批量 digest | agent 不是 cron | 持续 Event Box + tick |
| 不支持的能力假装能做 | 用户被骗 | capability check + 明确回复 |

---

## 16. 待确认

1. Monitor 是否允许多个 source（建议允许；Task Item 按 source 拆分）。
2. 相关任务注入 3 条是否合适；检索用 URL/ID + FTS 是否够。
3. L0 profileNotes 自动写入阈值/确认策略。
4. Task Runner tick 15s / 并发 worker 2 是否合适。
5. Event Box 未监控条目的保留时间/清理策略。
