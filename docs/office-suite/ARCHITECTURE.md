# Heron 办公套件架构（可扩展应用层）

## 1. 为什么是「应用层」而不是再加几个插件

Heron 原有两套扩展点：

- `server/plugins/builtin/**`：**能力单元**。一个插件 = 一个关注点（一个来源、一个通道、一组工具），
  有 manifest、配置字段、工具 schema、权限开关与提示词片段，由工具网关统一审计。
- `server/workbench/**`：**交付物工作台**，负责用 Agent 生成 Word/Excel/PPT 等一次性产物。

在线文档 / 在线表格 / 在线演示比一个插件重得多：它们有**自己的数据库、HTTP API、前端编辑器、
导出器、评论与版本**，而且未来还会继续加（白板、思维导图、表单……）。如果塞进 `plugins/builtin`，
插件目录会被产品功能淹没，插件 SDK 也会被迫长出路由/UI 概念，破坏「一个插件 = 一个关注点」。

因此新增一层：

```
server/apps/                    ← 第一方「生产力应用」层（可扩展）
  types.ts                      OfficeApp 契约
  db.ts                         每用户 office.db（SQLite, WAL）
  util.ts                       校验/JSON/文件名等通用工具
  folders.ts                    共享云空间文件夹树
  trash.ts                      跨应用回收站：合并列表 / 批量恢复 / 批量彻底删除
  core-plugin.ts                套件共享 Agent 工具（office_core 插件）
  registry.ts                   OFFICE_APPS 注册表 + 共享路由 + 能力目录
  docs/                         在线文档应用（后端）
  sheets/                       在线表格应用（后端）
  slides/                       在线演示应用（后端）
web/src/apps/office/            ← 对应前端应用层
  api.ts / types.ts / surface.ts / OfficeWorkspace.tsx / office.css
  office-a11y.ts                外壳无障碍：焦点陷阱 / 快捷键分组 / aria-live 纯函数与 hook
  trash.ts / TrashPanel.tsx     套件级回收站（纯函数 + 面板：筛选/多选/批量操作）
  docs/  sheets/  slides/       每个应用导出 OfficeHome + OfficeEditor
```

`server/apps/trash.ts` 是共享层里唯一新增的「跨应用」业务模块：它只读取三张同构表的
`trashed = 1` 行来做合并视图，写操作（恢复/彻底删除）复用各应用自己的服务函数，
因此不会出现第二套删除语义；每用户 `office.db` 让隔离与备份继续按用户目录生效。

**边界规则**：应用层可以依赖插件 SDK 的类型（`PluginManifest`）与既有基础设施（Store、net、fs-tools），
但插件 SDK / 控制面**不反向依赖**应用层；唯一入口是 `server/plugins/registry.ts` 里
`...OFFICE_APP_PLUGINS` 的一行注册。

## 2. 数据模型与隔离

- 每个用户一个 SQLite 文件：`<workspace-root>/<user>/.heron/office.db`。
  与 `alwayson.db`（控制面）分离，避免办公功能的快速 schema 演进影响 Agent 生命周期。
- 文档/表格/演示正文以 JSON 文档列存储（块树 / 工作簿 / deck），
  旁边是索引列：`title / starred / trashed / folder_id / updated_at / text_content`，
  用于列表、搜索、回收站与云空间。
- 所有写操作同步 + 事务化；服务端单进程，请求不会观察到半写状态。
- 路由挂在每用户 router（`buildUserApp`）的 `/api/office/**` 下，
  身份解析（`x-user` + 用户目录）与错误结构直接复用控制面，天然多用户隔离。
- 用户删除 / 备份 / 迁移 = 复制 `<user>/` 目录，`office.db` 随之带走。

## 3. Agent 如何拿到完整 API

三层同时暴露，互为补充：

1. **HTTP API**：`/api/office/capabilities` 返回套件自描述目录（每个应用的端点清单 + 工具清单与参数 schema），
   任意外部客户端或 Agent 都可通过它发现能力。
2. **工具网关插件**：每个应用一个插件（`office_docs` / `office_sheets` / `office_slides`）+
   套件共享插件（`office_core`）。注册进 `BUILTIN_PLUGINS` 后自动获得：
   - 插件页热开关与逐工具权限开关；
   - `tool_calls` 审计（参数脱敏、耗时、输出字符数）；
   - 任务 CapabilityBundle 过滤与预算护栏；
   - `chatHint` / `workerInstructions` 注入聊天与 worker 提示词。
3. **前端**：套件外壳读取 `/api/capabilities` 渲染 tab 与「Agent 工具 N」徽标；
   用户点和 Agent 调工具走同一套服务层，行为一致。

> 验收标准：任何人工能在 UI 里完成的操作，都有对应的工具可完成（详见 `API.md` 的工具清单）。

## 4. 新增一个应用（checklist）

1. `server/apps/<id>/manifest.ts` 导出 `xxxApp: OfficeApp`：
   - `registerRoutes(router, ctx)`：在 `/api/office/<id>` 下注册 HTTP 路由；
   - `plugin`：`PluginManifest`（`category: "capability"`、`defaultEnabled: true`、完整 tools）；
   - `search(db, query, limit)` / `stats(db)`：供套件首页与跨应用搜索使用；
   - `api: string[]`：端点自描述，进入 `/api/office/capabilities`。
2. 在 `server/apps/registry.ts` 的 `OFFICE_APPS` 增加一项（它的插件自动进入执行注册表）。
3. 在 `web/src/apps/office/<id>/index.tsx` 导出 `OfficeHome` / `OfficeEditor` 两个组件
   （契约见 `web/src/apps/office/surface.ts`），外壳会自动 lazy 加载并出现在 tab 栏。
4. 写测试：`tests/office-<id>.test.ts`（单元 + HTTP + 工具链路）。
5. 写文档：`docs/office-suite/<id>.md`。

不需要改 `App.tsx` / `Sidebar.tsx` / 工具网关 / 插件页：这些都是数据驱动的。

## 5. 前端外壳

- `OfficeWorkspace.tsx` 是唯一常驻的套件组件：tab 切换、URL 状态（`#/office/<app>/<id>`）、toast、
  lazy 加载各应用编辑器。打开聊天时不会加载任何编辑器代码。
- 套件级入口与 app tab 并列：顶部「回收站」（`data-testid="office-trash"`）打开跨应用合并回收站，
  面板本身也 lazy 加载；筛选/排序/多选/批量操作逻辑在 `trash.ts` 纯函数里，组件只编排请求。
- `office.css` 是共享 UI kit（按钮/输入/列表/空状态/弹窗/编辑器栅格），
  各应用样式写在各自目录并复用设计 token，自动适配 light/dark；回收站样式同样只用 token + `color-mix`。
- 导航：左侧栏「创作」分区提供 在线文档 / 在线表格 / 在线演示 三个入口，
  hash 路由支持刷新与前进后退。

### 5.1 顶栏主搜索接入（Batch 12 / v0.27.0）

办公套件不是独立孤岛：顶栏搜索框必须能直接搜到在线文档 / 表格 / 演示。接入点刻意保持在
「控制面搜索 + 一个注入钩子」的最小耦合面：

```
GET /api/search?q=
  └─ server/user-app.ts（HTTP 层负责接线）
       └─ searchAll(store, q, limit, { office, officeLimit: 8 })   ← server/search.ts
            └─ searchOffice(store, q, limit)                        ← server/apps/registry.ts
                 └─ lazyOfficeDb(store) + OFFICE_APPS[i].search(db, q, limit)
```

- `server/search.ts` 仍只负责控制面（对话 / 结果 / 收件箱）；office 检索以**可选注入函数**
  `SearchAllOptions.office` 传入。不注入时返回结构与 v0.26.0 逐字节一致（既有 `search.test.ts`
  的 `deepEqual` 与 `search-escape.test.ts` 未改动）；注入且抛错 / 返回非数组时降级为 `office: []`。
- `registry.searchOffice` 复用三个应用已有的 `search` 钩子，合并后按 `updatedAt` 倒序取前 8 条，
  每条投影为精简 `SearchOfficeHit`（`app/id/title/icon/preview/updatedAt/starred/trashed:false`）。
  先 `fs.existsSync(office.db)` 再惰性连接：**全局搜索不会为从未打开过办公套件的用户创建数据库**；
  单个应用抛错或 `office.db` 无法打开时只丢弃办公块，HTTP 仍 200、其余分区不受影响。
- 前端 `SearchWorkspace` 新增「办公套件」分区：数据整理抽成纯函数
  `searchOfficeRows(results)`（过滤坏数据、按 `app:id` 去重、补应用名/兜底图标/摘要）与
  `officeSearchTarget(row)`（→ `{officeApp, officeItemId}`），点击后由 App.tsx 复用既有 office
  状态与 hash 路由打开 `#/office/<app>/<id>`；搜索页随视图切换自然关闭。
- 办公首页聚合走同一份数据源：`GET /api/office/overview` 新增跨应用 `recent[]` / `starred[]`
  （各 ≤5，复用 `OfficeApp.stats()`），`OfficeWorkspace` 在首页渲染一条「最近打开 / 收藏」聚合条；
  不新增 `OfficeApp` 契约、不新增 Agent 工具（Agent 侧仍用 `office_search`）。

## 6. 测试策略

| 层 | 位置 | 覆盖 |
|---|---|---|
| 单元 | `tests/office-*.test.ts` | 模型校验、Markdown 转换、公式引擎、版式引擎、导出结构 |
| HTTP 集成 | 同上（`buildUserApp` + 临时 Store + http server） | 每个端点成功/失败路径、单应用回收站、跨应用回收站（合并/批量恢复/彻底删除）、文件夹、工具链路 |
| 主搜索集成 | `tests/office-search-integration.test.ts` | `/api/search` 办公块（合并/倒序/上限 8/字段投影）、空库不建库、脏数据/单应用异常/DB 打不开降级、`searchAll` 双路径、overview 聚合、前端纯函数与静态装配 |
| 视觉/交互 | `tests/office-ui.e2e.mjs`（playwright-core） | 列表、创建、编辑、保存、导出、放映、主题、深链 |
| 回归 | 既有 `tests/**` | 控制面能力不受影响 |

## 7. 设计原则回顾

- **不改既有能力**：应用层是新增目录；对既有文件的改动只有两处注册（`user-app.ts` 一行挂载、
  `plugins/registry.ts` 一行展开）与前端导航接线。
- **失败可解释**：所有错误为中文、可操作；数据损坏不崩溃（JSON 列容错解析）。
- **安全默认**：无外网依赖、不新增 npm 依赖；导出文件写入用户工作区；彻底删除标记为 `dangerous`。
- **可演进**：schema 通过 `PRAGMA user_version` 前向迁移；应用之间零耦合，可单独替换或下线。

## 8. 无障碍外壳（Batch 16 / v0.31.0）

办公套件从「能用」推进到「键盘 / 读屏可用」。所有无障碍逻辑收敛在
`web/src/apps/office/office-a11y.ts`（纯函数 + 一个共享 dialog hook），
不改服务端、不改共享文件、不新增 Agent 工具 / HTTP 端点、不新增 npm 依赖：

- **全局快捷键总览**（`data-testid="office-shortcuts-overlay"`）：window 捕获阶段监听
  `?`（Shift+/），输入框 / textarea / contentEditable 内不拦截（`shouldIgnoreShortcutTarget`）；
  已存在其他模态 dialog 时不叠加。`shortcutGroupsFor(...)` 始终聚合「通用 / 文档 / 表格 / 演示」
  四组（从某个应用内打开时把该应用排到「通用」之后），键帽用 `<kbd class="office-kbd">` 渲染。弹层 `role="dialog" aria-modal="true"`
  + `aria-labelledby` / `aria-describedby`；`useFocusTrap` 打开后聚焦关闭按钮、Tab 首尾循环、
  Esc 关闭、遮罩点击关闭，**关闭后焦点返回打开前的触发元素**。
- **共享焦点管理**（`office-a11y.ts`）：`getFocusable` / `nextFocusIndex` / `trapFocus` /
  `useFocusTrap` 可单测；`getFocusable` 过滤 disabled、`hidden`、`aria-hidden`、负 tabindex
  与无布局节点。回收站「彻底删除」确认弹层接入同一 hook：`aria-labelledby` /
  `aria-describedby`、Esc 关闭、**危险操作默认焦点在「取消」**、关闭后焦点回到行内触发按钮。
- **aria-live 通知**：外壳常驻 `role="status" aria-live="polite" aria-atomic="true"` 的
  `data-testid="office-live-region"`，所有 `notify(...)`（恢复 / 彻底删除 / 导入 / 保存失败）
  统一播报；视觉 toast 改为 `aria-hidden`，同一消息不会被读屏播报两次。
- **跳转链接**：套件内首个可聚焦元素是「跳到主内容」skip link
  （`data-testid="office-skip-link"`），聚焦时才可见；内容区 `id="office-main" tabIndex={-1}`，
  跳转后程序化 `focus()` 直达。
- **Tab 语义**：顶部导航 `role="tablist" aria-label="办公应用"`，每个应用 tab
  `role="tab"` + `aria-selected` + `aria-controls="office-main"`；内容区 `role="tabpanel"`，
  由当前 tab 的 `aria-labelledby` 标注。
- **测试**：`tests/office-shell-a11y.test.ts` 覆盖纯函数矩阵（可聚焦过滤 / 焦点索引 /
  分组 / 输入忽略 / 键帽格式化）、shell 静态装配（弹层 / skip link / live region / ARIA /
  焦点返回 / 确认弹层取消优先）与 UTF-8。本批无新增 Agent 工具与端点，工具预算保持不变。
