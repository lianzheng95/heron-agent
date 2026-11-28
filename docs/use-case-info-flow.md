# 首个场景：AI 信息流（Information Flow）

> 状态：Draft v0.5 · 2026-11-25
> 关联：[`architecture.md`](./architecture.md) · [`source-spec.md`](./source-spec.md) · [`task-spec.md`](./task-spec.md) · [`capability-catalog.md`](./capability-catalog.md)

**一句话**：控制面持续观测 AI Sources；用户在 Chat 里说"帮我监控 arXiv cs.CL，只要高引、有开源代码的 agent 论文"，Chat 创建 **Monitor**；控制面检测到 active 后开始监控；Source 事件进入 **Event Box**，按 Monitor 路由成 Task Item；独立 worker 按时间 tick 处理，产出 **≤300 字中文摘要 + 原文链接**，并关联历史任务。

没有固定任务规则，没有条数配额，没有定时日报。v1 只做信息流；其他能力明确回复未接入。

---

## 1. 用户故事

> 我关注 AI 的论文、大厂博客、顶会、GitHub、HF 榜单。
> 我不想每天刷网站；我只要高引、有开源代码的 agent/LLM 论文。
> 我直接跟 agent 说"帮我监控这个"，它自己组合引用查询、代码搜索、网页抓取来筛。
> 三天前看过的论文如果又有新进展，我能看到相关上下文。

---

## 2. 对象

| 对象 | 作用 |
|---|---|
| **Source** | arXiv 查询 / 博客 / 会议；只定义连接、持续观测、可用工具、权限 |
| **Tool** | arxiv.search、citations.lookup、github.search_code、web.fetch… |
| **Monitor** | Chat 创建的监督任务：intent + sourceIds + tools + 权限 + 输出 |
| **Event Box** | Source 事件；按 active Monitor 路由成 Task Item；未监控可见 |
| **Task Item** | 一条论文/博客/请求；一个 source、一个问题、一个 session、一个独立 worker |
| **L0 USER.md** | 用户画像；注入所有 session；任务后选择性更新 |
| **L1 INTERESTS.md** | 关注偏好（领域/质量标准/语言/长度）；注入所有 session |

---

## 3. 一个完整监控

### 3.1 用户

> "帮我监控 arXiv cs.CL，只要高引、有开源代码的 agent 论文，中文 300 字。"

### 3.2 Chat 创建 Monitor

```
Chat Worker 检查 sources/tools：
  arXiv source 是否存在？tools 是否含 citations.lookup + github.search_code？
  ├─ 缺 source → sources.add（审批）
  ├─ 缺工具 → sources.update 增加工具（审批）
  └─ 齐全
→ monitors.create({
    name: "高引 + 开源代码 · agent 论文",
    intent: "只关注高引、有开源代码的 agent/LLM/reasoning 论文；中文 ≤300 字；不相关就取消。",
    sourceIds: ["arxiv-cs-cl-agents"],
    tools: ["arxiv.search","arxiv.get","citations.lookup","github.search_code","web.fetch","memory.read","memory.write","finish_task","request_input"],
    output: { language: "zh-CN", maxSummaryChars: 300, notify: "high" },
    priority: 7
  })
→ 审批卡 → 允许 → monitor(status=active)
→ 控制面检测 active → 订阅 arXiv source → 开始监控
```

### 3.3 Monitor 配置

见 [`capability-catalog.md`](./capability-catalog.md) §6。Monitor 不写进 Source；Source 仍是通用能力提供者。

---

## 4. Source + Tools

### 4.1 arXiv source

```yaml
id: arxiv-cs-cl-agents
pluginId: arxiv
connection: { categories: [cs.CL], keywords: [agent, LLM, reasoning] }
observe: { mode: auto, lookbackHours: 24 }
tools:
  allow: [arxiv.search, arxiv.get, citations.lookup, github.search_code, web.fetch, memory.read, memory.write, finish_task, request_input]
  default: deny
permissions:
  network: [arxiv.org, export.arxiv.org, api.semanticscholar.org, api.github.com, github.com]
  budget: { maxTurns: 10, maxCostUsd: 0.15, maxRuntimeSec: 240 }
output: { language: zh-CN, maxSummaryChars: 300, notify: high }
priority: 7
```

**没有 "高引/开源代码" 的 criteria/prompt。** 这些在 Monitor.intent 里；模型看到 tools 后自行组合。

### 4.2 其他 source

| Source | 默认 tools |
|---|---|
| Anthropic Blog（rss） | rss.read、web.fetch、web.search、memory、finish_task |
| ICLR 2027（openreview） | openreview.search、citations.lookup、github.search_code、web.fetch、memory、finish_task |
| GitHub（github） | github.search_repos、github.search_code、web.fetch、memory、finish_task |
| HF（huggingface） | huggingface.trending、web.fetch、memory、finish_task |

完整目录见 [`capability-catalog.md`](./capability-catalog.md)。

---

## 5. Event Box + 相关任务

### 5.1 事件流

```
Source Watcher 持续观测
→ 新条目 → source_items(new)
→ Monitor Matcher：
   active monitors 订阅该 source → 每个 Monitor 建 Task Item(queued)
   → source_items.status=routed
→ 无 Monitor → 留在 Event Box（未监控）
```

- 同一 source 可被多个 Monitor 订阅（"全部论文" + "高引+代码"）。
- Event Box 不做模型判断；相关性由 worker 按 Monitor.intent 判断。

### 5.2 3 天前的任务再次出现

```
今天的事件 → Task B(queued)
→ RelatedTaskResolver：
   - same canonical URL / external ID → 3 天前 Task A(done)
   - same Monitor + 关键词/主题 → Task A
→ 注入 L3：Task A 标题/状态/≤200 字摘要/链接（最多 3 条）
→ worker 判断：是新进展？还是旧问题？是否引用旧结论？
→ finish_task(done, 新摘要)
→ 不修改 Task A；UI 显示"相关任务"
```

- v1 只读关联；不自动续接旧 session、不自动改旧任务。
- 若用户要"继续/更新"→ Chat 创建新 Task Item，带 `relatedTaskId` 和明确 intent。
- v1.1 根据实际效果决定是否加自动更新/续接。

---

## 6. L0 用户画像

- `USER.md`：身份/角色/专业/长期目标/稳定偏好；注入所有 session。
- 任务完成后，worker 可带 `profileNotes`（仅在发现用户相关内容时）：
  - Profile Curator 过滤：是否关于用户、是否长期、置信、重复、敏感；
  - 生成 USER.md 新版本；UI Toast/diff；可回滚；可关闭。
- L1 `INTERESTS.md` 主要由 Chat 写入：关注领域、质量标准、语言/长度。
- 注入顺序：L0 + L1（所有 session）+ L2 source（对应 source）+ L3 任务/相关 + L4 按需。

---

## 7. 流水线

```
启用 Monitor
→ 其 source 的 Watcher 启动（push/scan）；补看一次；持续观测
→ 新事件 → Event Box → Monitor Matcher
→ immediate：直接 Task Item(queued)
→ rate_limited：进入 Monitor pending；间隔到期取 TopK → Task Item(queued)，其余继续排队
→ 创建任务前检查 maxTasksPerDay
→ Scheduler tick（15s）→ Task Runner Supervisor
→ RelatedTaskResolver 构建相关上下文（最多 3 条）
→ 启动独立 Execution Worker（CapabilityBundle + L0/L1/L2/L3）
→ 模型按 Monitor.intent 组合工具：
   citations.lookup（引用数）→ github.search_code（代码）→ web.fetch（详情）
→ 满足 → 中文 ≤300 字摘要 → finish_task(done, profileNotes?)
→ 不满足 → finish_task(cancelled, reason)
→ Profile Curator 选择性更新 L0
→ 任务面板实时更新
```

---

## 8. 连续输出 vs 条数

- 没有固定条数；Monitor 认为满足 intent 的持续输出。
- `maxPerScan` / 队列 backpressure 只是安全阀。
- 队列 >200：降低低优先级 source 观测频率、UI 告警；不丢弃。
- Event Box 未监控条目可保留/清理（可配）。

---

## 9. 摘要规范

- ≤300 字（Monitor.output / 用户偏好；host 硬校验）。
- 中文（默认，可覆盖）。
- 结构：是什么 → 为什么值得看（与意图的关系）→ 可选局限。
- 不复制 abstract；不编造数据。
- 原文链接由 Task Item 自动带上。
- 示例：

> **Agentic RAG: Iterative Retrieval with Self-Correction**
> arXiv · 2026-11-25 · [原文](https://arxiv.org/abs/2611.xxxxx) · 引用 128 · 有代码
> 提出在 RAG 中加入"检索—验证—再检索"循环，让模型自己判断证据是否足够。5 个多跳问答数据集平均提升 7.4 分，检索次数只增加 1.8 次。适合多跳推理；单跳场景收益有限。

---

## 10. 不支持的 v1 能力

- 邮件、聊天软件、日历、文件、shell、浏览器自动化、购买/支付。
- Chat 回复："当前没有接入 X source/工具，暂时无法完成；后续可扩展。"
- 不自动安装/启用；不编造能力。

---

## 11. 评估

| 指标 | 目标 |
|---|---|
| 链接有效率 | 100% |
| 摘要长度 | 100% ≤300 字 |
| 重复率 | < 2% |
| 相关性（人工 1–5） | 平均 ≥ 4 |
| 高引判断准确率 | 抽样 ≥ 95% |
| 有开源代码准确率 | 抽样 ≥ 95% |
| 相关任务命中率 | 同类任务 ≥ 80% |
| 单条成本 | ≤ $0.03 |
| 单条处理时长 | ≤ 30 秒 |
| L0/L1 注入 token | 平均 ≤ 2k |
| 队列延迟 | 正常 < 2 分钟 |

评估集：3 天真实 source 快照 + 人工标注「满足 intent / 不满足 / 值得细读」；按 Monitor/source 调整。

---

## 12. 迭代路线

- **v1**：Chat + Monitor + Event Box + Tasks；arxiv/rss；citations/github code；独立 worker；相关任务；L0 Profile Curator。
- **v1.1**：openreview/huggingface；Monitor 版本/diff 与完整 tools/permissions 编辑；Source JSON 编辑器；已读/稍后读；自动续接旧 session/任务（视效果）。
- **v1.2**：通知策略；批量操作；周回顾；跨 source 汇总更顺。
- **v2**：更多 source/tool；个性化排序；多语言；导出。

---

## 13. 已定与开放问题

**已定**：控制面常驻 + 任务面时间唤起；独立 worker；Source 只定义连接/观测/tools；Chat 创建 Monitor；Event Box + 相关任务；L0/L1 全 session 注入 + L2/L3/L4 分层；每 Task Item 一个 session；无固定任务/无条数配额；中文 ≤300 字；原文链接必填；v1 只做信息流。

**开放问题**：

1. Monitor 是否允许多个 source（建议允许；Task Item 按 source 拆分）。
2. Task Runner tick 15s / 并发 worker 2 是否合适。
3. 相关任务注入 3 条 / 检索策略（URL/ID + FTS）是否够。
4. L0 profileNotes 自动写入阈值/确认策略。
5. v1 首批 source/tool：arxiv + rss + citations + github code；openreview/hf 后续？
