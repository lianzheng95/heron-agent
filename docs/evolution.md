# 自进化（training-free RSI）循环

> 插件 id：`evolution` · 分类：常驻任务 · **默认开启** · 可在左侧「插件」页随时关闭。
> 入口：左侧栏「自进化」；配置与开关在「插件 → 自进化（RSI）」。

## 1. 它是什么，不是什么

它是一条 **always-on 任务**：定期从互联网调研最新的 **training-free 递归自我改进（RSI）** 方法，判断它们能否提升当前这个 harness（提示词、任务派发、记忆、worker 上下文、调度、评测）的效果或效率；能，就在**隔离的 git 分支**上做实验、验证，最后给你一条**带 diff 和测试证据的改动提案**。

- **不是**模型训练/微调：模型闭源，只考虑 training-free 方法（提示词、上下文、调度、测试时自适应等）。
- **不会**在你确认前改你的工作区：所有实验在独立 worktree + `evolution/<id>` 分支里跑。
- **不会**自动合入：每条提案都要你在「自进化」页点「合入」。
- 借鉴的是公开的 RSI / self-improvement / self-refine / prompt-optimization 文献与工程实践；**没有**证据或实验不通过就不会产出提案。

## 2. 一轮探索做什么

```
tick（控制面每 ~15s 唤起，插件自己判断节奏）
 └─ 到达间隔（默认 24h）且没有超限、没在跑
    1. 调研    web_search（2–4 个查询）→ 不可用时回退 arxiv_search
               raw snippets 落盘 evolution/research/<date>.json（审计）
    2. 基线    git stash create（不改工作区）→ 快照提交；失败回退 HEAD
    3. 实验    git worktree add -b evolution/<id> <path> <baseline>
               一个无 thinking 的模型循环（≤25 步，~4 分钟），工具：
               repo_list / repo_read / repo_grep / repo_write
               run_tests（tsc；若仓库含 tests/ 再跑相关 node --test）
               propose_change（校验改动路径安全 → 再跑一次检查 → 提交）
    4. 提案    存 diff、分支、commit、测试证据、风险等级、来源方法
               （改动路径不得触碰 data/、node_modules/、dist*/、.git/ 等）
    5. 收尾    失败/放弃 → 删除 worktree 与探索分支；成功 → 保留分支与提案
```

节奏与上限：

| 配置 | 默认 | 说明 |
|---|---|---|
| `intervalHours` | 24 | 两次自动探索的最小间隔（1–168h）；「立即探索」不受限 |
| `maxProposals` | 10 | 待确认 + 冲突提案上限，达到后暂停自动探索 |
| `researchQueries` | 3 条默认 | 每行一个搜索词；留空用默认 training-free RSI 关键词 |

前置条件：本机有 `git` 且当前目录是 git 仓库；实验需要已配置模型 API Key（没有 key 会记录明确错误并停下，不编造提案）。

## 3. 提案与合入（冲突处理）

提案卡片显示：标题、摘要、理由、来源方法（链接）、风险、改动文件、**diff**、**类型检查/测试证据**、状态。

状态：`pending` → `approved` / `rejected`；应用失败 → `conflict`（附冲突文件列表）；被更新实验取代 → `superseded`。

- **合入**（唯一会改工作区的路径）：先把存储的 diff 写成临时 patch，`git apply --check` 通过才 `git apply --3way`；失败则**不动任何文件**，标记 `conflict` 并列出冲突文件。成功后改动留在工作区（不自动 commit），由你 review/提交。冲突解决后可再次批准。
- **批量合入**：按顺序逐条应用，成功的记入 `applied`，冲突的单独报告；一条冲突不会中止整批。
- **每一次探索都有 git 记录**（`baseCommit` + `branch` + `commit`），所以：
  - 多条提案同时待确认时，它们各自基于自己的基线，互不污染；
  - 批量合入时按序 apply，能直接看出哪一条与当前工作区冲突；
  - 即使提案被拒绝，diff 与分支仍在 `data/users/<name>/evolution/proposals/` 里可追溯。

## 4. 数据与接口

```
data/users/<name>/evolution/
├─ state.json                # lastRunAt / lastError / 今日探索数
├─ proposals/<id>.json       # 完整提案（含 diff 与证据）
├─ worktrees/<id>/           # 实验 worktree（只保留最新 5 个）
├─ research/<YYYY-MM-DD>.json# 当日调研原文片段（只保留最近 5 次/日）
└─ tmp/<id>.patch            # 临时补丁，apply 后删除
```

HTTP：`GET /api/evolution`（状态 + 提案列表）、`POST /api/evolution/run`（立即探索，异步）、`POST /api/evolution/proposals/:id/approve`、`POST /api/evolution/proposals/:id/reject`、`POST /api/evolution/merge`（批量）。

安全边界：子进程全部用参数数组（无 shell 字符串）；命令有超时；输出截断；实验 worktree 只拿到仓库副本与一个指向 `node_modules` 的 gitignore 链接，不改主工作区；部署前想彻底关掉可关闭插件或删除 `evolution/` 数据目录。
