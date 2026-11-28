# UI / UX 设计

> 状态：Draft v0.5 · 2026-11-25
> 关联：[`architecture.md`](./architecture.md) · [`source-spec.md`](./source-spec.md) · [`task-spec.md`](./task-spec.md) · [`capability-catalog.md`](./capability-catalog.md)

v1 UX 刻意简单：**Chat + 任务面板（含 Event Box）+ Monitors 配置 + Settings**。
没有 Today 日报、没有固定任务页、没有条数配额，也**没有独立的 Sources 页面**：Source 是内部连接对象，用户通过 Monitor 决定订阅和启停。

目标气质：**Quiet Instrument**——温暖、精确、留白。像一张安静的桌面，而不是仪表盘。

---

## 1. 信息架构

```
AlwaysOn
├─ Chat            主界面：表达意图 / 创建 Monitor / 添加任务 / 审批
├─ Tasks           任务面板：任务状态 + Event Box（未监控）
├─ Monitors        唯一后台控制单元：intent / sourceIds / tools / enabled / 状态
└─ Settings        模型与密钥 / Memory（L0/L1） / 通知 / 数据

（内部对象：Source = 连接 / 持续观测 / 可用 Tools / 权限；不作为一级页面）
```

- **Chat 是开启监督任务的方式**：用户说需求 → Chat 生成 MonitorConfig → 审批 → 控制面检测 active → 开始监控。
- **Monitor 是唯一的后台启停单位**；`sourceIds` 是唯一的订阅关系。用户不需要理解或单独开关 Source。
- **Source 是内部连接对象**：只配置"从哪来 + 能用什么工具"，不写固定任务/criteria/prompt；来源选择出现在 Monitor 创建/编辑中，连接高级配置仅在需要时作为高级项出现。
- **Tasks** 是输出；**Event Box** 是未路由的 source 事件（可从 Tasks 筛选进入）。
- **Memory**：L0 USER.md（用户画像）+ L1 INTERESTS.md（关注偏好）在 Settings 内可查看/编辑。

---

## 2. 窗口布局

```
┌──────────────────────────────────────────────────────────────────────────┐
│  ● AlwaysOn     [Monitors 2] [Settings]       ⌘K               ─ □ × │
├──────────────────────────────────────────────────┬───────────────────────┤
│                                                  │  Tasks   12           │
│  Chat                                            │  [全部][排队][执行中]  │
│                                                  │  [完成][已取消][Event Box]│
│  ┌─ 你 ──────────────────────────────────────┐   │                       │
│  │ 帮我监控 arXiv cs.CL，只要高引、有开源代码  │   │  ● Agentic RAG...     │
│  │ 的 agent 论文，中文 300 字。                │   │    arXiv · done       │
│  └────────────────────────────────────────────┘   │    引用 128 · 有代码   │
│                                                  │    [原文] [已读]      │
│  ┌─ Agent ────────────────────────────────────┐   │                       │
│  │ 需要启用 citations / GitHub code 工具       │   │  ◐ 新论文 A...        │
│  │ [查看 diff] [允许] [拒绝]                   │   │    arXiv · running    │
│  └────────────────────────────────────────────┘   │                       │
│                                                  │  ○ 博客文章 B...      │
│  ┌─ Agent ────────────────────────────────────┐   │    Anthropic · queued │
│  │ 已创建 Monitor「高引+开源代码」，开始监控。 │   │                       │
│  └────────────────────────────────────────────┘   │  ✕ 不相关 C...        │
│                                                  │    cancelled          │
│  ┌────────────────────────────────────────────┐   │                       │
│  │ 输入消息… 说需求 / 粘贴 URL   ⌘↵           │   │                       │
│  └────────────────────────────────────────────┘   │                       │
├──────────────────────────────────────────────────┴───────────────────────┤
│ ● 2 个 Monitor 运行中 · 队列 8 · 今日 $0.42                        ⌘K      │
└──────────────────────────────────────────────────────────────────────────┘
```

- 主界面：Chat + 右侧任务面板（340px，可折叠；小窗口可切全页）。
- 顶部 Monitors 按钮 → 监督任务与 JSON config；没有全局运行开关，也没有独立 Sources 入口。
- 自定义标题栏；底部状态栏常驻。

---

## 3. Monitor 独立启停（无全局开关）

**每个 Monitor 的 `enabled` 是唯一的后台开关。** 控制面只为启用中的 Monitor 观测其 `sourceIds`、调度 Task Item；没有全局 ▶/■。

- 新建 Monitor 默认 `enabled: true`；在 Monitor 卡片或 JSON config 中切换。
- `enabled` 持久化到本地状态：**应用重启后自动沿用上次状态**。启动时立即补看一次启用 Monitor 的来源，然后按轮询间隔继续。
- 停用一个 Monitor：不删除历史；它订阅的 source 如果没有其他启用 Monitor，就停止观测；属于它的 queued 任务暂停，重新启用后继续；运行中的当前任务可以完成。
- 删除 Monitor：同时取消它的 queued/running Task Item，避免孤儿任务。
- 没有全局"停止"状态；Chat 始终可用。状态栏只显示"N 个 Monitor 运行中 / 没有启用的 Monitor"，不提供开关。
- 状态视觉：启用 Monitor 用绿色点/`运行中`；暂停用灰色/`已暂停`。界面顶部 Orb 呼吸仅表示"至少一个 Monitor 启用"。

---

## 4. Chat（主界面）

- Agent 消息编辑式排版；用户消息右对齐浅色气泡。
- **过程可见（Claude Code 式）**：
  - Thinking 内容在助手消息内以可折叠块展示，默认展开，文字弱化。
  - 每次工具调用单独一行，显示工具名、状态、耗时；可展开查看输入/输出。
  - 状态颜色：**运行中橙色**（`warning`）、**完成绿色**（`success`）、**失败红色**（`danger`）。
  - 运行中的工具行默认展开；完成后收起；失败保持可查看。
  - trace 随 ChatMessage 持久化，刷新后仍可见。
- **Chat 是开启 Monitor 的方式**：
  - "帮我监控 arXiv cs.CL，只要高引、有开源代码的 agent 论文，中文 300 字。"
  - 高频来源（如 arXiv）：Chat 不询问用户，直接创建 `rate_limited` 安全默认（每 60 分钟最多 1 条、每日 ≤20），并提醒"这可能是高频来源，我会按这个频率触发；可在 config 调整"。
  - Chat 检查 source/tools；缺 source/tool 时提议启用（审批）。
  - 生成 MonitorConfig；`monitors.create` 审批卡（intent/source/volume/tools/权限/预算）。
  - 允许后控制面检测 active → 开始监控 → Chat 回复"已创建 Monitor，开始监控"。
- **Chat 不直接跑 source 工具**：它只做理解/规划/权限检查；需要 source 工具时创建 foreground Task Item，立即启动独立 worker，结果流回 Chat。
- **写操作审批**：工具启用、source 配置、Monitor 创建/修改都显示 diff + 权限变化。
- **不支持的能力**：查 `sources.list`/`tools.list`；没有就明确回复"当前没有接入 X source/工具，暂时无法完成"，不编造。
- **没有全局启停提示**：Chat 始终可用；如果用户问"开始/停止"，回答"每个 Monitor 独立启停，请在对应 Monitor 上操作"。
- 输入框：多行自适应、粘贴 URL、附件、`⌘↵` 发送。

---

## 5. 任务面板（Tasks + Event Box）

```
Tasks
[全部 12] [排队 6] [执行中 1] [需要你 1] [完成 4] [已取消 0] [Event Box 3]
────────────────────────────────────────────────────────────
◐ 新论文：Agentic RAG...              arXiv · running
  Monitor：高引+开源代码
  工具：citations.lookup · github.search_code
  正在判断引用/代码…                              [取消]
────────────────────────────────────────────────────────────
● 论文：Self-correcting retrieval...   arXiv · done
  引用 128 · 有代码 · 中文摘要…
  相关任务：3 天前的同类论文（查看）
  [原文] [已读] [追问]
────────────────────────────────────────────────────────────
○ 博客：A practical guide...       Anthropic · queued
  Monitor：Anthropic 跟踪 · 优先级 8          [取消] [↑]
────────────────────────────────────────────────────────────
✕ 不相关：LLM for chemistry...        arXiv · cancelled
  原因：不满足 Monitor intent                     [重试] [详情]
```

- **状态色**：queued 灰、running 陶土、waiting_user 琥珀、done 绿、cancelled 灰、failed 红。
- **实时更新**：Event Box 路由、worker 状态、结果都推送。
- **Event Box 筛选**：显示未路由的 source 条目；操作"创建 Monitor / 加入现有 Monitor / 忽略"。
- **行信息**：标题、来源、Monitor、工具、摘要、相关任务、操作。
- **详情**：摘要、原文、Monitor、scope/tools、相关任务（含原因）、run trace、memory 注入量。
- **空状态**：无 Monitor 时显示"先在 Monitors 里创建并启用监督任务"；有启用 Monitor 但暂无任务时显示"正在等待匹配的新内容"；全部 Monitor 暂停时显示"没有启用的 Monitor"。

---

## 6. Monitors（监督任务）

```
Monitors                                        [+ 通过 Chat 创建]
─────────────────────────────────────────────────────────────
[✓] 高引 + 开源代码 · agent 论文      active
    arXiv cs.CL · tools 9 · 最近任务 14 · 健康 ✓    [编辑] [暂停]
─────────────────────────────────────────────────────────────
[✓] Anthropic 博客跟踪                 active
    Anthropic Blog · tools 6 · 最近任务 8            [编辑] [暂停]
─────────────────────────────────────────────────────────────
[ ] 全部 cs.CL 论文（草稿）             paused
    arXiv cs.CL · tools 4                            [编辑] [启用]
─────────────────────────────────────────────────────────────
```

- **默认没有 Monitor**；不预置示例任务。首次打开显示空状态，引导用户通过 Chat 或表单创建。
- Monitor 由 Chat 创建；UI 可查看/编辑/暂停/删除。
- 字段：名称、intent（可展开）、sourceIds、volume、tools、permissions、output、priority、状态。
- 同一 source 可多个 Monitor；显示订阅的 source 与最近任务。
- 编辑 Monitor 生成新版本；可 diff/回滚。

**v0.0.1 已实现（config 视图）**：每张 Monitor 卡片直接显示完整 JSON config，并允许原地编辑保存：

```json
{
  "id": "monitor-arxiv-digest",
  "name": "AI 论文摘要",
  "enabled": true,
  "sourceIds": ["arxiv-ai"],
  "intent": "用中文为每条新论文写不超过 300 字的摘要…",
  "createdAt": "2026-11-25T14:17:24.994Z",
  "volume": {
    "mode": "rate_limited",
    "minIntervalMinutes": 60,
    "topK": 1,
    "maxTasksPerDay": 20
  }
}
```

- `id` / `createdAt` 只读；`name` / `enabled` / `sourceIds` / `intent` / `volume` 可改。
- 未知字段、未知 sourceId、重复 sourceId、非法 JSON、非法 volume 都会被拒绝并显示错误。
- 保存走 `PUT /api/monitors/:id`（整份 config 替换），立即生效。
- 新建表单带 config 预览；未来 v1 再把 `tools` / `permissions` / `output` / `priority` 加进同一份 config，并引入 diff/回滚。

**高频来源策略（v0.0.1）**：

- `volume.mode = immediate`：每条匹配即时创建 Task Item。
- `volume.mode = rate_limited`：持续观测，把新内容放进 Monitor 的 pending 缓冲；每隔 `minIntervalMinutes` 取至多 `topK` 条创建任务，其余继续排队。
- 所有模式都受 `maxTasksPerDay` 硬上限约束；v0.0.1 的队列按 `publishedAt`/`discoveredAt` 倒序，语义排序后续加。
- arXiv 默认 `rate_limited` 60 分钟、每次 1 条、每日 20；RSS 默认 `immediate`、每日 20。
- Chat 创建 Monitor 时不询问频率，直接采用安全默认并**提醒**当前触发频率；之后可在 JSON 的 volume 里改。

---

## 7. Sources（内部连接 + Tools，不设独立页面）

**原则**：用户不需要理解或逐个管理 Source。用户控制的是 Monitor：

- `monitor.enabled` = 这个监督任务是否运行；
- `monitor.sourceIds` = 它订阅哪些来源；
- Source 本身没有用户可见的 `enabled` 开关。否则会出现"Monitor 开着，但来源被静默关掉"的双重门控。

Source 只在以下位置露出：

1. 新建/编辑 Monitor 时的来源复选（显示名称与健康状态）；
2. Monitor JSON config 的 `sourceIds`；
3. 来源连接异常时的 warning banner / 红色状态；
4. Monitors 弹窗底部的「添加 RSS / Atom 来源」与「添加 Webhook 来源」高级折叠区。

```
Monitors 弹窗（来源部分）
──────────────────────────────────────────────
订阅来源
[✓] ● arXiv cs.AI / cs.CL     [ ] ● OpenAI Blog
▸ 添加 RSS / Atom 来源
   名称 [________________]  URL [________________] [添加]
▸ 添加 Calendar（ICS）来源
   名称 [________________]  URL [https://…/calendar.ics] [添加]
▸ 添加 Webhook / 应用事件来源
   名称 [________________] 平台 [Generic/Feishu/Slack/Email/WeCom/DingTalk/Ruliu]
   Token [可选] [生成地址]
   POST http://127.0.0.1:8787/api/hooks/src_xxx?token=… [复制]
   来源是底层连接；处理什么由 Monitor 的 sourceIds 决定。
──────────────────────────────────────────────
```

### 7.1 Source 内部配置（未来高级项）

| 分区 | 字段 | v0.0.1 |
|---|---|---|
| **连接** | URL、arXiv 分类/关键词、OpenReview venue、GitHub topic/stars… | 默认 arXiv 查询 + RSS URL + Generic Webhook endpoint |
| **观测** | 持续观测：自动 / 实时（push）/ 增量（scan）；lookback；scan 间隔 | arXiv/RSS 固定轮询；Webhook push |
| **工具** | Tool 目录 checklist：arxiv.search、citations.lookup、github.search_code、web.fetch… | 不在 Source 配置，worker 预置 |
| **权限** | 工具所需网络域、密钥 refs、预算（轮次/成本/时长） | 未实现 |
| **输出默认** | 语言（默认中文）、摘要长度（默认 300）、通知策略 | 固定中文 ≤300 字 |
| **优先级** | 0–10；影响 Task Item 排序 | 未实现 |

- **没有 goal/criteria/prompt 固定任务**；需求在 Monitor/Chat/Memory。
- 未来若需要 Source 级配置，放在「Monitors → 添加来源/高级」或 Settings → Advanced，不恢复独立 Sources 页。
- 工具勾选会显示"启用后模型可以做什么"；缺权限时提示补网络域/密钥。
- 连接失败必须在 Monitor/界面显式提示，不能静默跳过。
- 保存生成新版本；可 diff/回滚（未来）。

### 7.2 Chat 配置审批卡

```
┌ 配置变更：启用工具 / 创建 Monitor ───────────────────────────┐
│ 用户意图：高引 + 有开源代码的 agent 论文                    │
│                                                             │
│ Source    arXiv cs.CL · Agents                              │
│ 新增工具  citations.lookup（引用数）                         │
│           github.search_code（代码搜索）                     │
│ 新增网络  api.semanticscholar.org, api.github.com            │
│ Monitor   intent / sourceIds / tools / output               │
│ 预算      单条 ≤ $0.15 / 10 turns / 240s                    │
│ 影响      该 Monitor 的 Task Item 可用这些工具；不会获得其他权限│
│                                                             │
│ [允许并试运行]  [允许]  [拒绝]  [修改]                       │
└─────────────────────────────────────────────────────────────┘
```

---

## 8. Memory（Settings 内）

- **L0 用户画像** `USER.md`：身份、角色、专业、长期目标、稳定偏好。
  - 任务完成后由 Profile Curator 选择性更新；UI Toast/diff；可回滚；可关闭。
- **L1 关注偏好** `INTERESTS.md`：关注领域、质量标准、语言/长度。
  - 主要由 Chat 写入；用户可编辑。
- L2 来源切片不单独展示；需要时在任务详情/高级诊断中查看。L4 深层记忆可搜索。
- 说明："L0/L1 注入每个 session；L2 只注入对应 source；L3 是当前任务上下文；L4 按需检索。"
- 版本历史、diff、回滚。

---

## 9. Settings

- **General**：UI 语言、主题、开机自启、关闭窗口行为。Monitor `enabled` 状态自动持久化，无需单独设置。
- **Models & Keys**：provider、API Key、默认模型/effort、连通性、总预算。
- **Autonomy**：Task Runner tick、并发 worker、队列 backpressure、通知默认。
- **Memory**：L0 USER.md / L1 INTERESTS.md、版本、导入导出、Profile 自动更新开关。
- **Notifications**：系统通知、静默时段、按 source/monitor 覆盖。
- **Data & Backup**：数据目录、备份、导出（不含密钥）、导入、清空。
- **Developer**：日志、端口、诊断包、实验特性。
- **About**：版本、License、更新、GitHub。

---

## 10. Onboarding

1. **欢迎**：一句话说明"我会持续观测你选的 source；你用对话告诉我想要什么。"
2. **模型**：Anthropic / OpenAI-compatible；Key；测试。
3. **推荐来源**：选择默认接入的 arXiv 分类 / 大厂博客；它们只是 Monitor 的可选来源，不单独设开关。工具默认由 worker 提供，后续再扩。
4. **偏好**：可选填写关注领域/质量标准（写入 INTERESTS.md）。
5. **创建第一个 Monitor**：进入 Chat，建议"跟我说：监控 arXiv cs.CL 的高引+开源代码论文"；创建后默认启用并立即补看一次。
6. 进入 Chat + 任务面板；没有全局启动按钮，每个 Monitor 在卡片上独立启停。

---

## 11. 设计系统（摘要）

- **Light**：canvas `#F6F3EE` · surface `#FFFFFF` · ink `#191817` · line `#E6E1D8` · accent `#C96442` · success `#3F7A5A` · warning `#A8691F` · danger `#B04A3F`。
- **Dark**：canvas `#131211` · surface `#1B1917` · ink `#F4F0E9` · line `#2E2A25` · accent `#E08A6B`。
- 字体：Geist Sans / Inter / Noto Sans SC；数据用 Geist Mono。
- 字号 11/12/13/14/16/20/24/32；正文 14/1.6。
- 4px 基数；8/12/16/24/32；圆角 8/10/14/20；150ms 动效；呼吸 Orb 2.8s。

---

## 12. 组件清单

| 组件 | 说明 |
|---|---|
| `MonitorState` | 每个 Monitor 的 `enabled` 开关，状态持久化；界面顶部只显示汇总状态 |
| `ChatMessage` / `RunCard` | 对话 / 工具步骤折叠 |
| `TaskList` / `TaskRow` | 状态、标题、来源、Monitor、工具、摘要、相关任务 |
| `TaskDetail` | 摘要、原文、Monitor、scope/tools、相关任务、run trace、memory 注入 |
| `EventBox` | 未路由 source 条目、创建/加入 Monitor、忽略 |
| `MonitorList` / `MonitorCard` | intent、sourceIds、tools、enabled、JSON config、最近任务 |
| `SourcePicker` | Monitor 表单内的来源复选，显示名称/健康/错误；没有独立 Source 列表 |
| `SourceAdd` | Monitors 弹窗底部的高级「添加 RSS / Atom 来源」与「添加 Webhook 来源」 |
| `SourceAdvanced`（未来） | 连接/观测/Tools/权限/输出/优先级，作为高级项而非一级页面 |
| `ToolPicker`（未来） | Tool 目录 checklist，含用途/风险/所需权限 |
| `ConfigDiffCard` | Chat 配置/工具启用/Monitor 创建的 diff + 审批 |
| `ApprovalCard` | 任务审批（风险、影响、允许/拒绝） |
| `MemoryEditor` | L0 USER / L1 INTERESTS 版本与 diff |
| `RelatedTasks` | 相关任务列表 + 关联原因 |
| `StatusChip` / `StatusDot` | 任务/健康状态 |
| `EmptyState` / `Toast` / `Kbd` | 空状态、通知、快捷键 |

---

## 13. 交互与状态

- 乐观更新：勾选来源（在 Monitor 表单内）、取消 Task Item、标记已读先本地变更，失败回滚。
- 实时：Event Box 路由、Task 状态、结果、Monitor 状态通过事件流推送。
- 错误：就地显示 + 可操作（重试/日志/诊断）；来源连接错误在顶部 banner 与 Monitor 中显式显示。
- 危险操作：删除 monitor、清空数据需确认；取消 Task Item 不需要。
- 键盘：`⌘↵` 发送；`J/K` 任务上下；`X` 取消。
- 无障碍：键盘可达、焦点环、对比度 AA、aria-label、动效可关。
- i18n：zh-CN / en-US；`Intl` 日期/数字。
- 文案：平静、具体；风险说人话（"将访问 api.github.com 查询代码"）。

---

## 14. 实现映射

| 层 | 方案 |
|---|---|
| 样式 | Tailwind + CSS variables |
| 组件 | shadcn/ui + Radix + Lucide + Motion |
| 数据 | TanStack Query + typed IPC；事件流 invalidate |
| 表单 | React Hook Form + Zod；SourceEditor/Monitor 复用 schema |
| Markdown | react-markdown + Shiki |
| 列表 | TanStack Virtual |
| 状态 | Zustand + Query |
| 桌面 | Electron + Vite；preload 白名单；renderer 无 Node |
| 字体 | Geist / Geist Mono / Noto Sans SC 本地打包 |

**IPC 事件**：`task.created`、`task.updated`、`source.updated`、`monitor.updated`、`eventbox.updated`、`agent.state.changed`、`run.delta`、`approval.created`、`memory.updated`。

---

## 15. 验收标准

- 首次打开到创建第一个 Monitor ≤ 3 分钟（不含模型 Key 申请）。
- Chat 说"帮我监控 arXiv cs.CL 的高引+开源代码论文"→ 缺工具审批 → 创建 Monitor → 开始监控。
- Source 事件进入 Event Box；active Monitor 路由成 Task Item；任务面板实时更新。
- Task Item 从 queued → running → done；摘要 ≤300 字、链接可点；详情显示 Monitor、工具、相关任务、memory 注入量。
- 3 天前同类任务再次出现时，详情显示相关任务与摘要。
- L0 USER.md 可选择更新；L1 可编辑；L0/L1 注入所有 session；L2 只注入对应 source。
- 不支持的能力（邮件/日历/shell）明确回复未接入，不编造。
- `stopped` 时无观测、无 Task Runner、webhook 503；手动 Chat 可用。
- 每个 source 的 tools/权限/输出独立配置；没有固定 task criteria/prompt。
