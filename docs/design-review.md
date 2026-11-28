# AlwaysOn 框架设计评审（v0.5）

> 状态：待评审 · 2026-11-25
> 详细设计：[`architecture.md`](./architecture.md) · [`source-spec.md`](./source-spec.md) · [`task-spec.md`](./task-spec.md) · [`plugin-spec.md`](./plugin-spec.md) · [`capability-catalog.md`](./capability-catalog.md) · [`ui-design.md`](./ui-design.md) · [`use-case-info-flow.md`](./use-case-info-flow.md)

---

## 1. 产品定义

本地优先的桌面 Personal Agent。**控制面常驻**，持续观测 Sources；**任务面由时间 tick 唤起**，为每条 Task Item 启动独立 Execution Worker，只带自己的 CapabilityBundle。Source 只定义"从哪来 + 能用哪些工具"；用户通过 **Chat 创建 Monitor（监督任务）**；Event Box 保存事件并关联历史任务；L0 用户画像注入所有 session。

**v1 只做 AI 信息流。** 其他领域明确回复"未接入 source/工具，暂时无法完成"。

---

## 2. 核心模型（请重点评审）

| 概念 | 是什么 |
|---|---|
| **Control Plane** | 常驻：Source Registry/Watcher、Monitor Registry、Event Box、Scheduler、Work Queue、Capability Catalog、State、Tool Gateway |
| **Task Plane** | 时间唤起的 Task Runner Supervisor + 独立 Execution Workers |
| **Execution Worker** | 独立进程；一条 Task Item；只带 CapabilityBundle；执行完退出 |
| **Source** | 连接 + 观测 + 可用工具；不知道用户意图 |
| **Tool** | 模型可调用的能力（搜索/引用/代码/web） |
| **Monitor** | Chat 创建的监督任务：intent + sourceIds + volume + tools + 权限 + 输出 |
| **Event Box** | Source 事件；按 active Monitors 路由成 Task Item；未监控可见 |
| **Task Item** | 一条事件/请求；状态、结果、相关任务、独立 session |
| **Memory L0–L4** | 用户画像 / 关注偏好 / source 切片 / 任务上下文+相关任务 / 深层记忆 |

---

## 3. 系统架构

```
Control Plane（常驻）
├─ Source Registry / Watcher（push / scan）
├─ Monitor Registry / Matcher
├─ Event Box（source_items）
├─ Scheduler（source 观测 + runner tick）
├─ Work Queue（Task Items）
├─ Capability Catalog（Tools / Permissions / Budget）
├─ Related Task Resolver · Profile Curator
├─ Chat Gateway
├─ Tool Gateway（worker 工具调用代理 + 权限）
├─ State（SQLite / Memory / Outbox / Audit）
└─ Task Runner Supervisor
        │ tick / queue
Task Plane（独立 worker，短命）
├─ Worker A：CapabilityBundle A（arxiv + citations + github code）
├─ Worker B：CapabilityBundle B（rss + web）
└─ Chat Worker：控制工具（sources/tasks/monitors/memory/send）
```

- 控制面不跑模型任务；worker 不直连 DB/密钥。
- worker 工具调用经 Tool Gateway；越权拒绝；完成后退出。

---

## 4. Source 与 Tools

```ts
interface SourceConfig {
  connection; observe;
  tools: { allow: string[]; deny: string[]; default: "deny" };
  permissions; output?; priority?;
}
```

- Source 没有 goal/criteria/prompt。
- Source 工具可以跨插件：arXiv source 允许 `arxiv.search` + `citations.lookup` + `github.search_code` + `web.fetch`。
- 完整 v1 目录（source/tool/权限/不支持领域）见 [`capability-catalog.md`](./capability-catalog.md)。

---

## 5. Chat 创建 Monitor（你提的"写 config 后启动监控"）

```
用户："帮我监控 arXiv cs.CL，只要高引、有开源代码的 agent 论文。"
→ Chat Worker 检查 source/tools
   ├─ 缺 source → sources.add（审批）
   ├─ 缺工具 → sources.update 增加 citations/github code（审批）
→ monitors.create（审批 diff）
→ 写入 monitor(status=active)
→ 控制面检测到 active → 订阅 source → 开始监控
→ Event Box 事件 → Task Item → worker
```

Monitor 字段：`intent / sourceIds / tools / permissions / output / priority / status`。
同一 source 可创建多个 Monitor（"全部论文" + "高引+代码"）。

---

## 6. Event Box 与相关任务

- Source 事件先入 Event Box（`source_items`，status new/routed/ignored）。
- active Monitor 路由成 Task Item；没有 Monitor → 留在"未监控"。
- Task Item 创建/执行前，`RelatedTaskResolver` 查找：
  - 同一 URL/ID 的历史任务
  - 同一 Monitor 的相似任务
  - 同 source + 主题（FTS/关键词）
  - Memory 相关笔记
- 注入最多 3 条历史任务摘要/状态/链接；**不注入旧 transcript**。
- v1 **只读关联**，不自动修改旧任务；用户要"继续/更新"→ 新 Task Item 带 relatedTaskId。

---

## 7. Memory L0–L4（含 L0 用户画像）

| 层 | 内容 | 注入 | 预算 |
|---|---|---|---|
| **L0 用户画像** | USER.md：身份/角色/专业/长期目标/稳定偏好 | **所有 session** | ≤1k tokens |
| **L1 关注偏好** | INTERESTS.md：领域/质量标准/语言/长度 | **所有 session** | ≤1k tokens |
| **L2 Source 切片** | source/<sourceId>/ profile + 索引 | 仅该 source | ≤1k tokens |
| **L3 任务上下文** | 当前 Task Item + 相关任务摘要 | 当前 session | 按需 |
| **L4 深层记忆** | 完整笔记/历史 | 不自动注入；memory.search | 按需 |

- L0 选择性更新：`finish_task.profileNotes` → Profile Curator 过滤（是否关于用户/置信/重复/敏感）→ USER.md 新版本 → UI diff/回滚。
- 没有用户相关内容 → 不更新。
- 不全量注入；run trace 记录注入版本/token。

---

## 8. Session

- 每个 Task Item 一个 session；一个 source 的一个问题；不加载旧 transcript。
- 相关任务靠 Event Box/RelatedTaskResolver + Memory；v1 不自动续接。
- 跨 source 的问题由 Chat 编排多个 Task Item，分别执行后汇总。
- 好处：prompt 简单、token 少、上下文隔离、能力最小。

---

## 9. Monitor 独立启停

- 没有全局 ▶/■；每个 Monitor 的 `enabled` 是唯一后台开关。
- `enabled` 持久化：应用重启后沿用上次状态，启动时立即补看一次启用 Monitor 的来源。
- 控制面只为至少一个启用 Monitor 订阅的 source 观测；worker 只为启用 Monitor 的 queued 任务执行。
- `volume` 控制触发频率：`immediate` 每条处理；`rate_limited` 先排队，每 `minIntervalMinutes` 最多创建 `topK` 条，`maxTasksPerDay` 兜底。arXiv 默认 1 条/小时、每日 20；Chat 提醒但不询问。
- 暂停 Monitor：历史保留；queued 任务暂停，重新启用后继续；运行中的当前任务可完成。
- 删除 Monitor：取消其 queued/running 任务，避免孤儿任务。

---

## 10. UI v1

```
┌──────────────────────────────────────────────┬───────────────┐
│  Chat                                        │  Tasks 12     │
│  你：监控 arXiv，高引+有代码的 agent 论文     │  [全部][排队] │
│  Agent：[启用 citations/github code] 审批     │  ● done …     │
│  Agent：已创建 Monitor，开始监控              │  ◐ running …  │
│                                              │  ✕ cancelled  │
│  ┌────────────────────────────────────────┐  │  [Event Box]  │
│  │ 输入消息… 粘贴 URL / 监控/配置          │  │               │
│  └────────────────────────────────────────┘  │               │
├──────────────────────────────────────────────┴───────────────┤
│ 2 个 Monitor 运行中 | 队列 8 | 今日 $0.42                     │
└──────────────────────────────────────────────────────────────┘
```

- Chat + 右侧任务面板（含 Event Box 筛选）。
- 顶部 Monitors 按钮 → 监督任务/JSON config；Monitor 由 Chat 创建/管理，UI 可查看/暂停。Source 是内部连接对象，不设独立页面或来源开关。
- Task 详情显示：Monitor、scope/tools、相关任务、memory 注入量。
- 没有 Today 日报、没有固定任务页、没有条数配额。

---

## 11. v1 范围

**做**：Electron + SQLite + Chat + Monitor 独立启停 + Source Registry/Watcher + Monitor Registry + Event Box + arxiv/rss + Tool Catalog + CapabilityBundle + 独立 worker + Tool Gateway + Task Queue + 任务面板 + Monitor 配置与 Source 高级项 + citations/github code + 相关任务 + L0 Profile Curator。

**不做**：固定任务规则、条数配额、定时日报、agent 自主加工具/权限、自进化、多租户/云同步/移动端、插件市场后端、shell/文件/邮件/日历、自动续接旧 session（v1.1）、自动修改旧任务（v1.1）。

**里程碑**：

- M0 骨架：Electron + runtime + SQLite + Chat + model gateway
- M1 信息流闭环：Source + Tools + Watcher + Monitor + Event Box + Queue + 独立 worker + 任务面板 + Monitor 独立启停
- M2 相关任务/Profile/工具扩展：RelatedTaskResolver + Profile Curator + citations/github/openreview/hf
- M3 打磨：通知、启动摘要、筛选/已读、引导、打包
- M4 开源：文档、CI、模板、release

---

## 12. 请重点评审

1. **Monitor 由 Chat 创建**：`monitors.create` 写 intent/sourceIds/tools/权限；控制面检测到 active 后启动监控——是否符合你说的"调用开启任务的工具/写 config 后启动监控"？
2. **Source vs Monitor**：Source 只定义连接/观测/tools；Monitor 承载用户意图；同一 source 可多个 Monitor——确认？
3. **Event Box + 相关任务**：事件先入 Event Box，按 Monitor 路由；执行时注入最多 3 条历史任务摘要/状态，v1 不自动修改旧任务——是否够用？
4. **L0 用户画像**：USER.md 注入所有 session；任务后通过 profileNotes 选择性更新；L1–L4 分层——确认？
5. **独立 worker**：每条 Task Item 一个独立 worker 进程，工具经 Tool Gateway；控制面/worker 隔离——确认？
6. **v1 能力边界**：只做信息流（arxiv/rss/openreview/github/hf + citations/web）；其他明确回复未接入——确认？
7. **默认值**：Task Runner tick 15s / 并发 2；相关任务 3 条；L0/L1 各 ≤1k tokens；Monitor 跨 source 允许——是否合理？

---

## 13. 已定

本地优先桌面 · Electron + React + Vite · TypeScript 全栈 · SQLite + Drizzle · 原生统一插件 · Claude + OpenAI-compatible · 默认 Opus 5.5 · MIT · **控制面常驻 + 任务面时间唤起** · **独立 Execution Worker + CapabilityBundle** · **Source + Tools（无固定任务）** · **Chat 创建 Monitor** · **Event Box + 相关任务** · **L0 USER.md + L1–L4 Memory** · **每 Task Item 一个 session** · 持续观测 · **Monitor 独立启停且状态持久化** · 中文 ≤300 字 · 原文链接必填 · 无条数配额 · v1 只做信息流。
