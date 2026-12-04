# 工作台（Workbench）

> 把「岗位、技能、工具、交付物」预先装进一个空间，然后把完整任务交给 Heron，产物直接落在画布上。

工作台不是第二个 Agent 运行时。它复用 Heron 已有的 **对话 / Worker / 工具网关 / 预算 / 审计 / 溯源**，只在上面增加四样东西：

1. **专业场景目录**：24 个预设工作台，各自带岗位说明、入口任务、推荐技能和工具清单；
2. **工作空间**：每个工作台有独立的画布、产物和运行记录；
3. **产物层**：Markdown / 网页 / CSV / Excel / Word / PowerPoint 六种格式的服务端生成、预览与下载；
4. **交互层**：左侧栏入口、场景目录、工作台详情、执行面板和结果保存。

## 快速使用

1. 左侧栏点击 **工作台**；
2. 在目录中选择一个专业场景，或点击 **创建专属工作台**；
3. 在工作台详情里：
   - 点一个 **快速开始** 入口，或直接在右侧「交给 Heron」里写任务；
   - 选择启用技能，点击 **开始执行**；
   - 执行完成后点 **查看结果**，可保存为 Markdown / Word / 网页 / PPT 等产物；
   - 也可以用 **新建产物** 直接生成一份文档/表格/演示/网页；
4. 产物支持预览、下载、删除；工作台支持置顶、复制、分享配置和持久化。

## 专业场景（24 个）

| 分类 | 工作台 |
|---|---|
| 金融与咨询 | 金融投研、咨询顾问、财务分析 |
| 营销与设计 | 市场营销、创意设计、电商运营 |
| 教育与医疗 | 教学备课、医疗健康、科研学术 |
| 法律与人力 | 法律合规、人力资源、行政办公 |
| 产品与研发 | 产品经理、软件研发、项目管理 |
| 数据与分析 | 数据分析、运营增长 |
| 写作与媒体 | 内容写作、媒体新闻、翻译本地化 |
| 商务与服务 | 销售商务、客户支持、求职招聘 |
| 个人效率 | 个人助理 |

每个场景都包含：

- 岗位设定与输出规范（例如投研要求“数字给口径、缺失写未披露、不编造来源”）；
- 3–5 个入口任务（个股研究、财报解读、教案设计、竞品分析……）；
- 推荐技能组合；
- 推荐工具/交付格式；
- 默认工作台名称与要求，可在设置里覆盖。

## 技能（18 个）

深度调研、数据分析、表格处理、长文档写作、结构化大纲、演示文稿、网页制作、摘要提炼、翻译本地化、审阅与风险、会议纪要、计划与拆解、创意 Brief、商务沟通、技术方案、事实核查、访谈与问卷、模拟演练。

技能不是模型插件，而是**追加到本次执行提示词里的工作方法**。工作台会选择一部分默认技能，用户可以在每次执行前增减。

## 产物格式

| 格式 | 生成方式 | 预览 |
|---|---|---|
| Markdown | 标题、摘要、章节、列表、表格 | 前端渲染 |
| 网页 | 单文件 HTML + 内联 CSS，无脚本 | 沙箱 iframe |
| CSV | UTF-8 BOM，Excel 可直接打开 | 表格预览 |
| Excel `.xlsx` | ExcelJS：表头样式、列宽、冻结首行、筛选 | 首表前 100 行 |
| Word `.docx` | docx：标题、摘要、章节、列表、表格 | 下载后打开 |
| PowerPoint `.pptx` | PptxGenJS：16:9 标题页 + 内容页 | 下载后打开 |

生成过程有严格上限：单产物 25MB、章节 40、表格 2000 行、演示 40 页；超出会返回可读错误而不是写坏文件。

## 架构

```
web/src/WorkbenchWorkspace.tsx
  ├─ 目录 / 我的工作台 / 画布 / 执行面板 / 预览 / 创建与设置
  └─ workbench-api.ts → /api/workbench/*
server/routes/workbench.ts
  ├─ catalog / CRUD / runs / artifacts / download
server/workbench/
  ├─ catalog.ts   24 个场景 + 18 个技能 + 6 种格式
  ├─ service.ts   SQLite 持久化、产物落盘、运行映射
  ├─ artifacts.ts 六种格式生成 + Markdown → 结构化 spec
  └─ prompt.ts    场景 + 技能 + 用户任务 → Worker 指令
```

一次「开始执行」的过程：

1. 路由校验工作台、提示词长度、技能集合与并发上限（5 个运行中任务）；
2. `buildWorkbenchInstruction()` 生成“岗位 + 技能 + 工作台要求 + 用户任务 + 交付规范”；
3. 复用 `Store.createManualTask()` 创建普通 Worker 任务，并打上 `workbench` 溯源标签；
4. `workbench_runs` 只存映射，结果仍由 `tasks`/`runs`/审计链负责；
5. 前端轮询工作台详情，完成后把 Markdown 结果转成结构化 spec，再生成用户选择的产物格式。

这样工作台执行与普通任务共享同一套模型配置、工具网关、预算、静默时段、审批和 trace；工作台没有绕过任何安全边界。

## 数据与存储

每个用户的数据目录下：

```
data/users/<name>/
  alwayson.db                       # workbenches / workbench_runs / workbench_artifacts
  workbench-files/<workbenchId>/    # 实际产物文件（按 artifact id 命名）
```

- 工作台、运行、产物元数据存 SQLite（schema v16）；
- 文件路径落库时保存为相对路径，下载时做前缀校验，拒绝跨工作台/跨用户读取；
- 删除工作台会取消运行中的任务并删除其产物目录；删除单个产物只删对应文件。

## API

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/workbench/catalog` | 场景、技能、格式目录 |
| GET | `/api/workbench` | 我的工作台（含产物/运行计数） |
| POST | `/api/workbench` | 从场景创建，或创建自定义工作台 |
| GET | `/api/workbench/:id` | 工作台详情 + 运行 + 产物 |
| PATCH | `/api/workbench/:id` | 改名、说明、技能、置顶 |
| DELETE | `/api/workbench/:id` | 删除工作台及产物 |
| POST | `/api/workbench/:id/duplicate` | 复制配置 |
| POST | `/api/workbench/:id/runs` | 派发 Agent 任务 |
| POST | `/api/workbench/:id/runs/:runId/cancel` | 取消运行 |
| POST | `/api/workbench/:id/runs/:runId/artifacts` | 把运行结果保存为产物 |
| POST | `/api/workbench/:id/artifacts` | 直接生成产物 |
| GET | `/api/workbench/:id/artifacts/:artifactId` | 元数据 + 预览 |
| GET | `/api/workbench/:id/artifacts/:artifactId/download` | 下载（RFC 5987 文件名） |
| DELETE | `/api/workbench/:id/artifacts/:artifactId` | 删除产物 |

所有路由都挂在用户自己的 Router 下，身份由 `x-user` 解析；产物目录按用户隔离。

## 安全边界

- 产物生成只接受结构化 spec，字符串统一转义；HTML 预览使用无脚本沙箱 iframe；
- 下载头使用 ASCII fallback + `filename*=UTF-8''`，中文文件名不会破坏 HTTP 头；
- 文件路径由 artifact id 生成，不接受用户输入路径；读取时校验目录前缀；
- 工作台执行复用普通 Worker 的工具网关、SSRF 防护、路径隔离、预算、审批和审计；
- 工作台任务带 `provenanceTags: ["workbench", ...]`，侧栏「定时与一次性任务」不会把它们当作普通任务展示。

## 已知限制

- 场景里的「工具」是能力说明和推荐清单；实际可用工具仍由插件启用状态、Worker 工具集和网关权限决定，不会因为选择工作台而扩大权限。
- 数据源连接器（万得、同花顺等）没有内置；需要先通过插件/连接器配置，工作台只负责组织任务和交付物。
- Word/PPT 预览只显示元信息，完整内容需下载后用 Office/WPS 打开；HTML 预览不执行脚本。
- 目前是单机单用户数据隔离，不提供云端多人实时协作；分享通过「分享配置」复制 JSON，可交给其他 Heron 用户手动创建。
- 工作台执行质量取决于所配置的模型与工具；没有 API Key 时只能使用演示模式。

## 测试

私有 QA 套件覆盖：

- 目录完整性：24 个场景、入口点、技能引用、格式引用；
- 六种格式生成：Markdown/HTML/CSV/XLSX/DOCX/PPTX 的文件头、大小、HTML 无脚本、CSV BOM；
- Markdown → 结构化 spec：标题、章节、列表、表格；
- Store/Service：CRUD、置顶、复制、运行映射、产物落盘、预览、删除；
- HTTP API：catalog、创建、产物、预览、下载头、运行、置顶、删除；
- Electron UI E2E：目录 → 创建工作台 → 生成产物 → 预览 → Agent 运行 → 保存为 Word → 刷新后持久化 → 无控制台错误。

运行方式（私有 QA checkout）：

```bash
npx tsc -p tsconfig.test.json
node --test --test-isolation=none "dist-test/tests/workbench.test.js"
node tests/workbench-ui.e2e.mjs
```
