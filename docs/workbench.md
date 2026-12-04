# 工作台（Workbench）

> 每个工作台，就是一段只为这个岗位存在的对话。

工作台把「岗位设定、技能、工具、交付格式」预先装进一个独立空间，并给它绑定一段**专属对话**：

- **Agent 能力** 区有与 **插件 / 自进化并列** 的 **工作台** 按钮；
- 点击后进入主界面目录，选择场景 → 配置名称、工作要求和技能 → 点 **开启对话**；
- 生成的专属对话会**合并进左侧「对话」列表**，标题下带场景小图标和「工作台 · 场景」提示，点开就是该工作台的对话和交付物画布；
- 这段对话只属于该工作台：场景角色、工作要求、技能和交付物不会串到首页对话或其他工作台；
- 对话旁边是交付物画布，回复可保存为 Markdown / 网页 / CSV / Excel / Word / PowerPoint。

工作台不是第二个 Agent 运行时。它复用 Heron 的 **对话 / Worker / 工具网关 / 预算 / 审计 / 溯源**，只增加工作台目录、专属会话、产物生成和画布。

## 快速使用

1. 在左侧 **Agent 能力** 区点击 **工作台** 按钮（与插件并列）；
2. 在主界面目录里选择一个专业场景，点击 **选择并配置**；
3. 在配置弹窗里调整名称、工作要求和启用技能，点 **开启对话**；
4. 服务端会创建（或复用）该工作台的专属会话，**合并进左侧「对话」列表**，标题下带场景小图标和「工作台 · 场景」提示；
5. 进入对话后：
   - 点快速开始入口，或直接描述任务；
   - Heron 以该岗位的设定回复，消息会写入这段专属会话；
   - 回复下方点 **保存为产物**，选择格式，产物出现在右侧画布；
   - 也可以在画布上 **新建产物** 直接生成文档/表格/演示/网页；
6. 切到「工作台对话」里的另一个工作台，就是另一段对话；消息、上下文和产物互相隔离。

已创建的工作台再次点击「配置 / 继续」可以调整配置；工作台支持改名、改要求、置顶、复制、分享配置和删除。删除工作台会一并删除它的专属对话、运行记录和产物目录。

## 专业场景（34 个）

| 分类 | 工作台 |
|---|---|
| 金融与咨询 | 金融投研、咨询顾问、财务分析、会计 |
| 营销与设计 | 市场营销、创意设计、电商运营 |
| 教育与医疗 | 教学备课、医疗健康、科研学术、高校学生 |
| 法律与人力 | 法律合规、人力资源、行政办公 |
| 产品与研发 | 产品经理、软件研发、编程开发、项目管理、游戏制作 |
| 数据与分析 | 数据分析、运营增长 |
| 写作与媒体 | 内容写作、媒体新闻、翻译本地化、新媒体创作、剧情创作、视频组装 |
| 商务与服务 | 销售商务、正式材料、客户支持、求职招聘 |
| 个人效率 | 个人助理 |
| 生活服务 | 出行规划、家居装修 |

其中高校学生、新媒体创作、剧情创作、视频组装、游戏制作、出行规划、家居装修、正式材料、编程开发、会计参照豆包工作工作台方向补齐；财务行政、产品项目仍保留 Heron 更细的拆分（财务分析/行政办公、产品经理/项目管理）。豆包 22 个工作台的逐一对照见 [`doubao-workbench-coverage.md`](./doubao-workbench-coverage.md)。

每个场景都包含：

- 岗位设定与输出规范（例如投研要求“数字给口径、缺失写未披露、不编造来源”）；
- 3–5 个快速开始入口（个股研究、财报解读、教案设计、竞品分析……）；
- 推荐技能组合；
- 推荐工具/交付格式；
- 默认工作台名称与要求，可在设置里覆盖。

## 技能（18 个）

深度调研、数据分析、表格处理、长文档写作、结构化大纲、演示文稿、网页制作、摘要提炼、翻译本地化、审阅与风险、会议纪要、计划与拆解、创意 Brief、商务沟通、技术方案、事实核查、访谈与问卷、模拟演练。

技能不是模型插件，而是**注入本次工作台对话系统提示词的工作方法**。工作台会选择一部分默认技能，用户可以在设置里调整。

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
  ├─ Agent 能力 → 工作台按钮（与插件并列）
  ├─ 工作台目录 → 选择场景 → 配置 → 开启对话
  ├─ 专属对话：消息流 + 快速开始 + composer + 保存为产物
  └─ 交付物画布：预览 / 下载 / 删除 / 新建
server/routes/workbench.ts
  ├─ catalog / CRUD / artifacts / download
server/routes/chat-tasks.ts
  └─ POST /api/chat 接受 workbenchId → 注入工作台上下文 + 固定 session
server/workbench/
  ├─ catalog.ts   34 个场景 + 18 个技能 + 6 种格式
  ├─ service.ts   SQLite 持久化、专属会话、产物落盘
  ├─ artifacts.ts 六种格式生成 + Markdown → 结构化 spec
  └─ prompt.ts    场景/技能/交付要求 → 系统提示词上下文
```

一次对话回合：

1. 前端 `POST /api/chat` 携带 `message`、`sessionId`、`workbenchId`；
2. 服务端校验工作台归属，取（或惰性创建）它的 `chat_session_id`；
3. `buildWorkbenchChatContext()` 生成岗位、要求和技能块，追加进 Heron 聊天系统提示词；
4. 消息写入该工作台的 `chat_session_id`，SSE 流式返回；
5. 回复完成后可调用 `/api/workbench/:id/artifacts` 带 `markdown` 保存成产物。

工作台会话会和普通对话合并显示在同一个「对话」列表里，但服务端仍保持边界：`latestChatSession()`（无 sessionId 时的兜底）会排除被 `workbenches.chat_session_id` 引用的会话，避免首页普通聊天误接到工作台；工作台会话也始终由 `workbenchId` 显式选择。

## 数据与存储

每个用户的数据目录下：

```
data/users/<name>/
  alwayson.db                       # workbenches / workbench_artifacts / chat_sessions / chat_messages
  workbench-files/<workbenchId>/    # 实际产物文件（按 artifact id 命名）
```

- `workbenches.chat_session_id` 指向专属会话；
- 工作台、产物元数据存 SQLite（schema v17）；
- 文件路径落库时保存为相对路径，下载时做前缀校验，拒绝跨工作台/跨用户读取；
- 删除工作台会删除其专属 `chat_sessions`、`chat_messages` 和产物目录。

## API

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/chat` | 普通对话；带 `workbenchId` 时进入该工作台专属对话 |
| GET | `/api/chat/sessions/:id/messages` | 读取工作台对话消息（专属会话也可直接读取） |
| GET | `/api/workbench/catalog` | 场景、技能、格式目录 |
| GET | `/api/workbench` | 我的工作台（含专属会话 id、产物/运行计数） |
| POST | `/api/workbench` | 从场景创建，同时创建专属会话 |
| GET | `/api/workbench/:id` | 工作台详情 + 专属会话 + 产物 |
| PATCH | `/api/workbench/:id` | 改名、说明、技能、置顶（同步改名专属会话） |
| DELETE | `/api/workbench/:id` | 删除工作台、专属对话与产物 |
| POST | `/api/workbench/:id/duplicate` | 复制配置并创建新会话 |
| POST | `/api/workbench/:id/artifacts` | 生成产物；支持结构化 `spec` 或对话 Markdown |
| GET | `/api/workbench/:id/artifacts/:artifactId` | 元数据 + 预览 |
| GET | `/api/workbench/:id/artifacts/:artifactId/download` | 下载（RFC 5987 文件名） |
| DELETE | `/api/workbench/:id/artifacts/:artifactId` | 删除产物 |

> `workbench_runs` / `/runs` 接口保留用于兼容早期任务式工作台，当前界面使用专属对话。

所有路由都挂在用户自己的 Router 下，身份由 `x-user` 解析；产物目录按用户隔离。

## 安全边界

- 工作台归属在服务端校验；不能通过 `workbenchId` 读取其他用户的工作台或会话；
- 工作台会话和普通对话合并在同一个对话列表，但带场景图标和「工作台」提示；普通聊天的兜底会话不会自动接到工作台，工作台也不会误用普通对话的上下文；
- 产物生成只接受结构化 spec 或纯 Markdown，字符串统一转义；HTML 预览使用无脚本沙箱 iframe；
- 下载头使用 ASCII fallback + `filename*=UTF-8''`，中文文件名不会破坏 HTTP 头；
- 文件路径由 artifact id 生成，不接受用户输入路径；读取时校验目录前缀；
- 工作台对话复用普通聊天的工具网关、SSRF 防护、路径隔离、预算、审批和审计。

## 已知限制

- 场景里的「工具」是能力说明和推荐清单；实际可用工具仍由插件启用状态、Worker 工具集和网关权限决定，不会因为选择工作台而扩大权限。
- 数据源连接器（万得、同花顺等）没有内置；需要先通过插件/连接器配置。
- Word/PPT 预览只显示元信息，完整内容需下载后用 Office/WPS 打开；HTML 预览不执行脚本。
- 工作台对话与首页对话共用同一个模型与工具配置；不同工作台之间的隔离是会话/提示词级别，不是独立模型实例。
- 分享通过「分享配置」复制 JSON，可交给其他 Heron 用户手动创建；不是云端多人实时协作。

## 测试

私有 QA 套件覆盖：

- 目录完整性：34 个场景、入口点、技能引用、格式引用；豆包 22 个工作台覆盖映射；
- 六种格式生成：Markdown/HTML/CSV/XLSX/DOCX/PPTX 的文件头、大小、HTML 无脚本、CSV BOM；
- Markdown → 结构化 spec：标题、章节、列表、表格；
- Store/Service：CRUD、专属会话创建/改名/删除、会话隔离、产物落盘、预览、删除；
- HTTP API：catalog、创建、会话、产物、预览、下载头、删除；
- Electron UI E2E：Agent 能力 → 工作台按钮 → 选择场景 → 配置弹窗 → 开启对话 → 对话合并进「对话」列表并带工作台提示 → 发送消息 → 保存为 Word → 刷新后消息持久化 → 第二个工作台消息为空 → 无控制台错误。

运行方式（私有 QA checkout）：

```bash
npx tsc -p tsconfig.test.json
node --test --test-isolation=none "dist-test/tests/workbench.test.js"
node tests/workbench-ui.e2e.mjs
```
