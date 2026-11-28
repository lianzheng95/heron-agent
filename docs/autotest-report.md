# 自动化端到端测试报告（30 次）

日期：2026-11-28 · 模型：`deepseek-flash` · 数据：`data-autotest`（从实时数据克隆） · 服务端口：8788

## 方法

- 每次任务启动一个**独立服务实例**（同一份 `dist/server`、同一 `.env` 里的模型与 Key、同一份克隆数据），跑 6 轮真实 `/api/chat` 对话，然后等后台队列清空、采集 DB/`runs`/`data/traces` 产物、跑规则检测器、最后把 Monitor 配置与 `memory/` 恢复到基线。
- 场景共 6 类 × 5 次：现状盘点、源与内容、节奏与成本、收件箱与流转、成本与运行、记忆与偏好；全部围绕当前已有来源（arXiv 办公智能体 / 评测源、arXiv cs.AI、OpenAI Blog），不构造任何助手输出或运行结果。
- 每次运行保留：`logs/autotest/iter-XX/summary.md`、`turn-N.json`（原始 SSE 事件）、`trace-<runId>.json`、`report.json`、`server.log`。
- 检测器只做规则判断（内部术语/泄漏 id、无依据数字、声称完成但未调用工具、任务/批次/运行异常、摘要超限、trace 缺字段等），不生成内容。

## 结果（最终代码）

| 指标 | 值 |
|---|---|
| 次数 | 30 |
| 总轮数 | 180（每次 6 轮） |
| 工具调用 | 116 次 |
| 对话成本 | $0.1046 |
| 后台任务 | 1 条（手工分派触发）· 1 个批次 |
| 最大单轮延迟 | 6.8s |
| high / medium 标记 | **0 / 0** |
| low 标记 | 81（主要是 `no_tool_call` 41、`unverified_number` 40，见「局限」） |

> 说明：第 1–18 次暴露了真实缺陷并修复；第 19–30 次及修复后回归重跑的 1/11/14/16/20/24 次均为 0 high / 0 medium。

## 发现并修复的问题

1. **Chat 看不到收件箱、也不能分派**（第 4、10 次）
   - 现象：模型只能说“我这边看不到未分派队列”“单条内容没法分派”。
   - 修复：新增 `list_inbox`、`route_inbox_item` 工具；手工分派生成独立 session 并立即处理；工具描述写清“不等下一批”。
2. **Chat 拿不到真实成本/运行数据**（第 5、11 次）
   - 现象：模型用“条数 × 单价”估算 $0.03，并明确说“准确账单拿不到”。
   - 修复：新增 `usage_report`（今日 runs/失败/token/成本 + 最近运行成本与错误）；`list_tasks` 支持 `day` 并标注“默认不限日期”，避免与日报口径混淆。
3. **向用户泄漏内部 id**（第 1 次）
   - 现象：回复中出现 `mon_...`。
   - 修复：人格规则明确禁止展示内部 id；检测器增加 `leaked_id`。
4. **画像重复/没有“移动”语义**（第 12、18、24 次）
   - 现象：同一事实同时写进身份与关注领域；模型口头说“合并了”但实际没写。
   - 修复：跨维度相似检测 + 移动；写入后全局去重；`update_profile` 只在没有近似条目时写入；新增“未调用工具不得声称已完成”规则与 `claimed_action_without_tool` 检测。
5. **`get_task` 被猜 id 打空**（第 14、20 次）
   - 现象：模型拿 arXiv id 或猜测 id 调 `get_task`，报“找不到”。
   - 修复：允许用 arXiv id / URL / 标题回退匹配；工具描述强调“id 必须来自 list_tasks 或用户”。
6. **对轮询与分派时机的错误描述**（第 9、16 次）
   - 现象：说“不是定时轮询”“分派后排在下一批”。
   - 修复：prompt 写明“来源约 45 秒轮询一次”“手工分派作为独立任务立即处理”。

## 局限与未修的 low 项

- `no_tool_call`（41）：多数是模型复用上一轮工具结果，不是错误。
- `unverified_number`（40）：检测器只对照工具输出文本，模型复述自己上一轮结论时会误报；已把时间窗口与“百分点”排除，但仍是启发式。
- 场景只有 6 类，未覆盖 webhook 投递、审批、导出、日报/周报；这些由单元/集成测试覆盖。
- 测试实例使用数据克隆，未直接污染实时库。

## 如何重跑

```bash
node scripts/autotest/clone-data.mjs          # 从 data/ 克隆到 data-autotest/
node scripts/autotest/run.mjs --start=1 --count=6
node scripts/autotest/aggregate.mjs
```

单次产物在 `logs/autotest/iter-XX/`，汇总在 `logs/autotest/aggregate.md`。
