# Heron Memory RSI（递归自优化记忆）架构设计

> 状态：已落地实现于 `server/memory-rsi.ts`（SQLite Schema v14 引入，当前 schema v15）并接入 `memoryPack` 与控制面 API。

## 1. 设计目标

个人助理「越用越好」的核心不在堆更大的上下文窗口，而在把**分散的观察、用户的纠偏、长期偏好与硬性边界**按层次沉淀下来，并让检索排序随用户反馈持续自我校准。

Heron 的 Memory RSI 遵循四条原则：
1. **本地优先、零外部依赖**：全部状态保存在单机 SQLite（WAL）与 `memory/USER.md`，离线可用。
2. **硬边界绝不走模糊召回**：红线/约束（`boundaries`）与实体标识符采用**确定性精确匹配**，不被向量相似度漂移淹没。
3. **可审计、可回滚**：冲突记忆不静默删除，而是标记 `status = 'superseded'` 并记录 `superseded_by` 与合并谱系 `merged_from`。
4. **闭环自进化（RSI）**：每次召回记录轨迹，用户反馈（有用 / 无关 / 过时 / 冲突）同时更新条目显著度与全局检索权重。

---

## 2. 四层记忆模型（L0 – L3）

```mermaid
flowchart TB
  L0["L0 工作记忆 (Working)<br/>当前对话轮次 · 任务载荷 · Monitor intent<br/>生命周期：单轮/单次任务"]
  L1["L1 情景记忆 (Episodic · memory_items)<br/>原子观察 · 用户纠偏 · 收藏结论<br/>decay_rate=0.04/天 · 可巩固/衰减"]
  L2["L2 语义记忆 (Semantic · memory_items)<br/>跨事件提炼的稳定事实与实体画像<br/>decay_rate=0.01/天 · 长期复用"]
  L3["L3 核心画像与规则 (Core · USER.md + PROGRESS.md)<br/>五维画像 + 边界红线 + 任务进展<br/>decay_rate=0 · 人工可编辑 · 版本可回滚"]

  L0 -- "写入/提取 (recordMemoryItem)" --> L1
  L1 -- "巩固晋升 (confidence≥0.78 & 复现)" --> L2
  L2 -- "高置信度同步 (confidence≥0.88)" --> L3
  L1 -. "艾宾浩斯衰减 (<0.18)" .-> ARC["归档 (archived)"]
  L3 & L2 & L1 -- "精确+语义混合召回 (recallMemories)" --> L0
```

| 层级 | 存储介质 | 存放内容 | 衰减策略 | 淘汰方式 |
|---|---|---|---|---|
| **L0 Working** | 进程内存 | 当前对话上下文、当前任务正文、Monitor `intent` | 会话结束释放 | 不入长期库 |
| **L1 Episodic** | SQLite `memory_items` (`layer='episodic'`) | 一次对话结论、单次用户纠正、带时间戳的事件观察 | `decay_rate = 0.04` | 有效显著度 `< 0.18` 时归档（`archived`），保留审计 |
| **L2 Semantic** | SQLite `memory_items` (`layer='semantic'`) | 多次验证的稳定偏好、项目/仓库/人物长期实体事实 | `decay_rate = 0.01` | 仅在显式冲突或过时反馈时替换/归档 |
| **L3 Core** | `memory/USER.md` + `PROGRESS.md` + `layer='core'` | 五维画像（身份/目标/关注/输出偏好/边界红线） | `decay_rate = 0`（不衰减） | 按维度配额注入 prompt，每次修改保留 20 份历史快照 |

---

## 3. 精确匹配 vs 语义检索分工

| 检索通道 | 适用对象 | 实现方式 | 为什么这样分工 |
|---|---|---|---|
| **精确匹配（Exact）** | ① `boundaries` 边界红线<br/>② `entityKeys`（如 `repo:owner/name`、`fx:usd/cny`、`ticker:btc`、`monitor:m1`）<br/>③ `#tags` 与 `monitor_id` | SQLite 索引 + 规范化实体集合精确命中；`boundaries` 默认强召回 | 红线与精确实体（仓库名、汇率对、人名 ID）不允许因语义泛化漏召回或张冠李戴 |
| **词法检索（BM25）** | 专有名词、版本号、中英文混合术语 | 跨活跃记忆语料实时计算 IDF + BM25（中文字二/三元组 + 英文词元） | 精准命中特定关键词，避免短语在纯向量空间被稀释 |
| **语义检索（Semantic）** | 模糊意图、同义改写、长句偏好 | 本地零依赖 CJK n-gram + 词元稀疏余弦相似度；支持无缝注入可选 `embedding` 稠密向量余弦（65% 稠密 + 35% 稀疏） | 离线零依赖即可召回语义相近记忆，接入 Embedding 模型后自动增益 |

### 多信号融合打分公式

$$\text{Score}(m, q) = w_{\text{exact}} E + w_{\text{bm25}} B + w_{\text{sem}} S + w_{\text{recency}} e^{-0.05 \Delta t} + w_{\text{salience}} \tilde{s}(m) + w_{\text{reinforce}} \frac{\ln(1 + c_{\text{hit}} + c_{\text{ev}})}{\ln(21)} + \beta_{\text{layer}}$$

其中：
- 有效显著度 $\tilde{s}(m) = s(m) \cdot e^{-\lambda_m \Delta t}$（`pinned` 与 `boundaries` 免疫衰减）；
- 层级偏置 $\beta_{\text{core}} = 0.06,\ \beta_{\text{semantic}} = 0.03,\ \beta_{\text{episodic}} = 0$。

---

## 4. 写入、合并与冲突消解流水线

每次调用 `recordMemoryItem` 严格执行四步状态机：

1. **规范化哈希精确去重（Reinforce）**：对 `(dimension, NFKC+lowercase+去标点)` 计算 `content_hash`。若活跃库已存在，**不新增重复行**，而是强化：`access_count + 1`、`evidence_count + 1`、`confidence + 0.06`、`salience + 0.06` 并合并实体键与标签。
2. **冲突与纠偏覆盖（Supersede）**：当来源为 `user_correction`、显式 `contradicts: true` 或文本包含修正信号（“不再 / 改为 / 换成 / instead of / no longer”），且与同维度活跃记忆存在重叠 `entityKeys` 时，写入新记忆并将旧记忆标记 `status = 'superseded'`、`superseded_by = newId`。
3. **近重复语义合并（Merge）**：同维度下若 `max(0.6 * sparseCosine + 0.4 * jaccard, denseCosine) >= 0.72`，保留信息更完整的表述，合并 `entityKeys` / `tags`，将旧指纹写入 `merged_from` 并提升置信度（`+0.08`）。
4. **全新写入（Insert）**：写入 L1/L2 活跃条目并建立实体与标签索引。

---

## 5. RSI 闭环自优化（越用越好）

1. **召回追踪**：每次 `recallMemories` 写入 `memory_retrievals`（查询词、命中 ID 列表、策略、耗时 ms）并刷新命中条目的 `access_count` 与 `last_accessed_at`。
2. **反馈调优（`recordMemoryFeedback`）**：
   - `helpful`：提升该条目置信度/显著度，并按命中通道微调对应权重（步长 `0.025`）。
   - `irrelevant`：降低条目显著度，下调误召回通道权重、上调精确匹配权重。
   - `outdated`：归档未固定条目并上调 `recency` 权重。
   - `contradicted`：标记冲突覆盖并上调 `exact` 与 `recency` 权重。
   - 所有权重经 `[0.03, 0.55]` 安全钳制并归一化，防止过拟合漂移。
3. **周期巩固（`consolidateMemoryRsi`）**：
   - 清理残余近重复对（`>= 0.78`）；
   - 将高置信（`>= 0.78`）且被多次验证（`evidenceCount >= 2` 或 `accessCount >= 3`）的 L1 情景记忆晋升为 L2 语义记忆；
   - 可选将超高置信（`>= 0.88`）的 L2 记忆同步写入 L3 `USER.md`（自动生成历史版本快照）；
   - 对长期未访问且有效显著度低于 `0.18` 的未固定 L1 条目执行艾宾浩斯遗忘归档。

---

## 6. 控制面 HTTP 接口

| 方法与路径 | 用途 |
|---|---|
| `GET /api/memory/rsi` | 查看 Memory RSI 统计（分层计数、反馈统计、当前自适应权重）与活跃条目列表 |
| `POST /api/memory/rsi/record` | 写入一条记忆（自动执行强化 / 合并 / 冲突覆盖） |
| `POST /api/memory/rsi/recall` | 执行精确+语义混合召回并返回各信号分数拆解 |
| `POST /api/memory/rsi/feedback` | 提交 `helpful` / `irrelevant` / `outdated` / `contradicted` 反馈并自适应调权 |
| `POST /api/memory/rsi/consolidate` | 手动触发一次巩固、晋升与衰减归档周期 |
