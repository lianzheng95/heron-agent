# Heron Office Suite — API 与工具契约

> 本文件是三个办公应用（在线文档 / 在线表格 / 在线演示）的**权威接口契约**。
> 服务端实现位于 `server/apps/<app>/`，前端位于 `web/src/apps/office/<app>/`。
> 所有 HTTP 路由挂在每用户 router 下，路径前缀 `/api/office`，身份由既有 `x-user` 头解析。
> 所有响应遵循既有约定：成功 `{ ok: true, ... }`；失败 `{ ok: false, code, error }`（中文 error）。

## 0. 共享（云空间 / 检索 / 能力目录）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/office/capabilities` | 套件 + 每个 app 的 `api` 端点清单与 `tools` 工具清单（Agent 自描述） |
| GET | `/api/office/overview` | 套件首页：每个 app 的 `stats {total, starred, trashed, recent[]}` + `folders`；v0.27.0 起附带跨应用 `recent[]` / `starred[]`（各 ≤5，见 §0.4） |
| GET | `/api/office/search?q=&limit=` | 跨应用搜索，返回 `hits[]`（`OfficeSearchHit`） |
| GET | `/api/search?q=&limit=`（控制面路由，非 `/api/office` 前缀） | 顶栏全局搜索：`results.office[]` 汇总办公套件命中（v0.27.0，见 §0.3） |
| GET/POST | `/api/office/folders` | 文件夹列表 / 新建 `{name, parentId?}` |
| PATCH/DELETE | `/api/office/folders/:id` | 重命名、移动 / 删除（子项移到根，不销毁） |
| GET | `/api/office/workbench-artifacts` | 列出可导入的工作台交付物（Markdown / CSV / XLSX） |
| POST | `/api/office/workbench-import` | `{artifactId, title?, folderId?}` → 把工作台产物转为可编辑的在线文档/表格 |
| GET | `/api/office/trash?app=&limit=&offset=` | 跨应用回收站合并列表 → `{ok, items[], total, counts:{docs,sheets,slides}}`（v0.26.0） |
| POST | `/api/office/trash/restore` | 批量恢复 `{items:[{app,id}]}` 或 `{app,id}` → `{ok, restored, failed[], items[]}` |
| DELETE | `/api/office/trash?app=&id=`、`/api/office/trash/:app/:id` | 彻底删除单项 → `{ok, deleted, failed[], items[]}` |
| DELETE | `/api/office/trash` | 批量彻底删除 `{items:[{app,id}]}`（同上，逐项结果） |

共享模型（`server/apps/types.ts`）：`OfficeItemSummary { id, app, title, icon?, starred, folderId?, createdAt, updatedAt, revision, preview?, meta? }`。

### 0.1 乐观并发（revision，v0.15.0）

- 每个文档 / 工作簿 / 演示都有单调递增的 `revision`（新建为 1，旧数据视为 1）。
  所有列表、搜索、详情响应里的 item 都带 `revision`。
- **所有写端点**接受可选的 `expectedRevision`：JSON body 字段，或 HTTP 头
  `if-match: 3` / `x-office-revision: 3`（DELETE 用头）。成功响应顶层带新 `revision`。
- 若 `expectedRevision` 与当前版本不符，返回 **409**：
  `{ ok:false, code:"revision_conflict", error:"内容已在别处更新（你的版本 X，当前版本 Y）…", revision:Y }`，
  且**不写入任何内容**。
- 不带 `expectedRevision` 的调用保持旧的 last-writer-wins 行为，但仍然递增 revision（兼容旧脚本）。
- Agent 写工具同理接受可选 `expectedRevision`，冲突返回中文 `isError` 提示。
- Phase 1 只做“写入时发现冲突”；没有 SSE 实时推送/合并（见 `COLLABORATION.md`）。

### 0.2 跨应用回收站（v0.26.0）

三个应用各自保留原有的回收站端点/工具（见 §1.2 / §2.2 / §3.2）；套件额外提供一份**合并视图**，
让 UI 与 Agent 不必在三个应用之间切换就能统一清理。

- `GET /api/office/trash` 合并 `office_docs` / `office_sheets` / `office_slides` 中 `trashed = 1` 的行，
  返回 `items[]` 字段 `OfficeTrashItem { app, id, title, icon, trashedAt, updatedAt, preview?, folderId?, meta? }`，
  按 `trashedAt` 倒序（相同时间按 updatedAt、应用、id 稳定排序）；`limit` 默认 50、最大 200，
  `offset` 默认 0。`total` 跟随 `app` 过滤，`counts` 始终是三个应用的全量回收站计数。
- 批量恢复 / 彻底删除接受 `{items:[{app,id}]}` 或单项 `{app,id}`；单次最多 200 条。
  响应 `{ok, restored|deleted, failed:[{app,id,error}], items[]}`：**部分失败不影响其他条目**，
  只要请求体合法整批返回 HTTP 200；`{items:[]}`、非数组、缺 `app`/`id` 等入参返回 400。
- 两个动作都只处理回收站中的行：不存在 / 非回收站状态的条目进入 `failed`（中文错误
  「内容不存在（可能已被彻底删除）」/「不在回收站中」），因此批量彻底删除不会误删活跃内容。
  数据隔离由每用户独立的 `office.db` 继承（与其余办公端点一致），无需额外鉴权。
- 恢复/删除复用各应用自己的服务函数（`restoreDoc` / `restoreSheet` / `restoreDeck`、
  `deleteDoc` / `deleteSheet` / `deleteDeck`），所以 revision 递增、文档子页面提升、
  表格历史版本/评论与演示评论的级联清理语义与单应用端点完全一致。

### 0.3 顶栏全局搜索接入（v0.27.0，Batch 12）

顶栏搜索框使用的 `GET /api/search?q=&limit=` 是**跨能力**搜索（对话 / 结果 / 收件箱 / 办公套件）。
v0.27.0 在**不改动既有字段**的前提下新增办公块，属于向后兼容的增量契约：

- 响应：`{ ok:true, results:{ query, tasks[], events[], messages[], office[] } }`。
  `tasks` / `events` / `messages` 的字段与行为与 v0.26.0 完全一致（既有测试未改动）；`office` 是新增字段，
  旧客户端可安全忽略。空查询返回 `office: []`。
- `office[]` 元素是精简投影 `SearchOfficeHit`：
  `{ app:"docs"|"sheets"|"slides", id, title, icon, preview?, snippet?, updatedAt, starred, trashed:false }`。
  `app` + `id` 可直接构造前端深链 `#/office/<app>/<id>`；`trashed` 恒为 `false`（只检索活跃内容）。
- 数据来源：`server/apps/registry.ts` 的 `searchOffice(store, query, limit)` 复用三个应用已有的
  `OfficeApp.search(db, query, limit)` 钩子，跨应用合并后按 `updatedAt` 倒序，**最多 8 条**
  （固定上限，与 `/api/search` 的 `limit` 参数无关）。
- 降级契约：空 query、用户从未使用过办公套件（`office.db` 不存在）、`office.db` 无法打开 / 损坏、
  单个应用抛错，都会让 `office` 变为空数组且 HTTP 仍为 200，`tasks/events/messages` 不受影响。
- 副作用：**全局搜索不会为从未打开过办公套件的用户创建 `office.db`**；只有该文件已存在时才惰性连接查询。
- 既有 `GET /api/office/search?q=&limit=`（套件内跨应用搜索 / `office_search` 工具）保持不变；
  Agent 侧继续使用 `office_search`，本批**不新增任何 Agent 工具**，office 工具数不变。
- 前端：`SearchWorkspace` 在结果页渲染「办公套件」分区（`data-testid="search-office-section"`，
  每行 `data-testid="search-office-row"`），展示应用图标 / 标题 / 应用名 / 更新时间 / 摘要；
  点击复用 App.tsx 既有 office 打开路径（`officeApp` + `officeItemId` + `view="office"`），
  hash 路由自动同步 `#/office/<app>/<id>` 并关闭搜索页。
- 测试：`tests/office-search-integration.test.ts`（HTTP 与 `searchAll` 双路径、降级、前端纯函数、静态装配）。

### 0.4 办公首页聚合（v0.27.0）

`GET /api/office/overview` 在既有 `apps[].stats`（各应用 `total/starred/trashed/recent`）与 `folders`
之外新增两个顶层数组，供套件外壳首页展示跨应用聚合：

- `recent[]`：三个应用 `stats.recent` 合并后按 `updatedAt` 倒序的**前 5 条**（跨应用「最近打开」）；
- `starred[]`：同样合并后筛选 `starred = true` 的**前 5 条**（跨应用「收藏」）。

两个数组复用各应用已有的 `stats()` 钩子（不新增 `OfficeApp` 契约、不额外扫描内容表），元素为
`OfficeItemSummary`（`app/id/title/icon/starred/updatedAt/…`）。旧客户端只读 `apps/folders` 不受影响；
前端 `OfficeWorkspace` 在套件首页（未打开具体内容、未切换回收站时）渲染该聚合条，
点击条目走既有 `onNavigate(app, id)`。聚合只是增强信息：请求失败时静默隐藏。


**Agent 共享工具**（插件 `office_core`）：`office_search`、`office_list_folders`、`office_create_folder`、`office_move_to_folder`、`office_import_workbench`、`office_trash`、`office_capabilities`。

`office_trash`（risk `dangerous`，因为同一工具可执行不可逆的彻底删除）参数：
`action` = `list | restore | delete`；`list` 支持 `app` / `limit` / `offset` 过滤分页；
`restore` / `delete` 支持 `items=[{app,id}]` 批量或 `app` + `id` 单项；返回中文摘要与逐项失败原因。

**工作台 → 办公套件桥**（`server/apps/bridge.ts`）：只读消费既有 `workbench_artifacts` 表，把一次性的
Markdown / CSV / XLSX 交付物沉淀为可继续编辑、可被 Agent 修改的在线内容；导入不会修改或删除工作台产物。
HTML / Word / PowerPoint 产物暂不支持导入（在应用文档中说明）。

---

## 1. 在线文档（`server/apps/docs/`）

### 1.1 内容模型

```ts
interface DocContent {
  schema: 1;
  blocks: DocBlock[];
  page?: { size: "A4"|"A3"|"Letter"; orientation: "portrait"|"landscape"; margin: "narrow"|"normal"|"wide" };
}

interface InlineSpan {
  text: string;
  bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean;
  code?: boolean; highlight?: boolean;          // 行内代码 / 高亮
  color?: string; bg?: string;                   // 文本色 / 背景色（CSS 颜色）
  link?: string;
}

type DocBlock = { id: string; type: string; align?: "left"|"center"|"right"|"justify"; indent?: number; children?: DocBlock[]; spans?: InlineSpan[]; [k: string]: unknown }
// columns 块：{ type:"columns", columns: DocBlock[][] }（2–4 栏，栏内可嵌套普通块）

// type 取值：
// paragraph | heading {level:1|2|3|4} | bulleted_list | numbered_list | todo {checked}
// quote | callout {emoji?, tone?} | code {language, text} | divider
// image {src, alt?, width?}（src 可为 https URL 或 /api/office/files/... 本地上传）
// table {header?:boolean, rows: string[][], colWidths?:number[], merges?: string[]}（merges 如 "A1:B1"）
// toggle {expanded?:boolean}（spans = 摘要，children = 展开内容）
// bookmark {url, title?, description?} | table_of_contents（自动目录块，无 spans）
```

文档 meta：`title`、`icon`（emoji）、`cover`（颜色/渐变/图片 URL）、`folderId`、`starred`、回收站。

### 1.2 HTTP

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/office/docs?trashed=&folder=&starred=` | 列表 |
| POST | `/api/office/docs` | 新建 `{title?, folderId?, icon?, cover?, blocks?, markdown?}` → `{item}` |
| GET | `/api/office/docs/:id` | `{item, content}` |
| PATCH | `/api/office/docs/:id` | `{title?, icon?, cover?, starred?, folderId?, content?, page?, recordVersion?}`（`page:null` 清除页面设置） |
| DELETE | `/api/office/docs/:id?force=1` | 默认移入回收站；`force` 彻底删除 |
| POST | `/api/office/docs/:id/restore` | 从回收站恢复 |
| POST | `/api/office/docs/:id/duplicate` | 复制为副本 |
| POST | `/api/office/docs/:id/blocks` | `{blocks[], after?: blockId, index?: number}` 追加/插入 |
| PATCH | `/api/office/docs/:id/blocks/:blockId` | 局部更新（`{patch}` 深合并 或 `{block}` 全量替换） |
| DELETE | `/api/office/docs/:id/blocks/:blockId` | 删除块（含子树） |
| POST | `/api/office/docs/:id/blocks/:blockId/move` | `{after?: blockId, parent?: blockId}` |
| POST | `/api/office/docs/:id/blocks/:blockId/duplicate` | 复制块 |
| POST | `/api/office/docs/:id/replace-text` | `{find, replace, all?}` → `{replaced}` |
| GET/POST | `/api/office/docs/:id/comments` | 评论线程列表（根评论含 `replies[]`）/ 新建，根评论 `{body, blockId?, anchorText?, author?}`，回复加 `parentId` |
| PATCH/DELETE | `/api/office/docs/:id/comments/:cid` | `{body?, resolved?}` / 删除（删根级联回复；回复不可单独解决） |
| GET | `/api/office/docs/:id/versions` | 版本列表（meta） |
| POST | `/api/office/docs/:id/versions` | `{label?}` 手动存版本 |
| GET | `/api/office/docs/:id/versions/:vid` | 版本内容 |
| POST | `/api/office/docs/:id/versions/:vid/restore` | 恢复该版本 |
| GET | `/api/office/docs/:id/stats` | `{words, chars, blocks, readingMinutes}` |
| GET | `/api/office/docs/:id/export?format=md\|html\|docx` | 导出（文件下载） |
| POST | `/api/office/docs/import` | `{title?, markdown}` → `{item}` |
| POST | `/api/office/uploads` | 图片上传 `{name, dataUrl}`（png/jpeg/webp/gif ≤8MB）→ `{name,url,mime,size}` |
| POST | `/api/office/uploads/file` | 通用附件上传（pdf/docx/xlsx/pptx/zip/txt/csv/md/png/jpg…，≤20MB）→ `{name,url,mime,size}` |
| GET | `/api/office/files/:name` | 鉴权读取图片/附件（防路径穿越；inline/attachment + nosniff） |

自动版本策略：`PATCH content` 后若距上次版本 > 5 分钟或 `recordVersion: true` 则存一版；仅保留最近 50 版。

**打印 / 另存为 PDF**：三个应用都在编辑器顶栏提供「打印」按钮，调用系统/浏览器打印对话框，目标选择「另存为 PDF」
即可得到 PDF；每个应用都有专用 `@media print` 样式（隐藏侧栏/工具栏，正文或网格/幻灯片按纸张分页）。

### 1.3 Agent 工具（插件 `office_docs`）

`docs_list`, `docs_search`, `docs_create`, `docs_read`, `docs_update_meta`, `docs_replace_content`,
`docs_append_blocks`, `docs_insert_blocks`, `docs_update_block`, `docs_delete_block`, `docs_move_block`,
`docs_duplicate_block`, `docs_replace_text`, `docs_add_comment`, `docs_list_comments`, `docs_resolve_comment`,
`docs_delete_comment`, `docs_list_versions`, `docs_restore_version`, `docs_export`, `docs_duplicate`, `docs_trash`,
`docs_restore`, `docs_delete`, `docs_get_stats`, `docs_get_outline`, `docs_upload_image`（共 27 个）。

**Batch 1（v0.16.0）块字段**：`file`（附件）、`embed`（视频/内嵌网页）、`code`（语法高亮渲染 + 语言切换）、
`table`（`headerColumn` / `colWidths` / `cellStyles`）、`columns`（2–5 栏 + `widthRatios`）。

**Batch 2（v0.17.0）块/行内字段**：`equation` 块（KaTeX `latex`）、行内 `equation` span、`mention` span（@文档/@用户）、
`image` 增加 `width`(1–100%)/`align`/`caption`；`DocPage` 增加 `header`/`footer`（支持 `{title}`/`{page}`，
PATCH `page` 为局部补丁）。

**Batch 16（v0.31.0）**：新增块类型 `quote_container`（多段落引用容器，`children` 1–20，style 4 种）；
阅读态为纯前端能力（`?read=1` 只读预览，无新端点）。

**Batch 15（v0.30.0）**：标题层级扩到 H1–H6（含编辑器折叠，会话级）；`PATCH /docs/:id {pageSetup}`
（页眉/页脚/页码/起始页，打印/HTML/DOCX 生效）。

**Batch 14（v0.29.0）**：评论正文支持受限 Markdown 富文本（`**粗体**`/`*斜体*`/`~~删除线~~`/`` `代码` ``/`[文字](http…)` + 换行，
与 @提及 token 共存；存储保持原文，读取返回 `segments`；评论可 PATCH 编辑正文。

**Batch 13（v0.28.0）**：`POST /docs/:id/ask`（与文档对话：确定性检索引用 + 模型回答，多轮历史 ≤6 轮；
只读不推进 revision）；工具仍 30 个。

**Batch 12（v0.27.0）**：文档演示模式为纯前端（分页/全屏/自动播放），无新端点；

**Batch 11（v0.26.0）**：`POST /docs/:id/translate {target, title?}` 整篇 AI 翻译生成新文档（原文不变，
新文档 `meta.translatedFrom` 记录来源；未配置模型 400 / 超长 400 / 失败 502）；工具新增 `docs_translate`（共 30 个）。

**Batch 10（v0.25.0）**：`table_of_contents` 块新增 `levels/hiddenHeadings/showPageNumbers/style` 配置；
文档智能排版为前端确定性能力（一次 content PATCH，无新端点）。

**Batch 9（v0.24.0）**：`DocContent.treeOrder`（同级排序）+ `PATCH /docs/:id/tree {parentId,treeOrder}`；
`subpage_list` 块支持 `showDepth`(1|2)/`hideEmpty`；块多选/批量操作全部走既有块端点。

**Batch 8（v0.23.0）**：评论支持 `attachments`（≤4 张图片，png/jpeg/webp/gif，单张 ≤5MB，URL 仅 `/api/office/files/…`，
data URL 自动落盘）；`@{all}` 新增「@所有人」胶囊；AI 新增 `outline` / `rewrite` 动作。

**Batch 7（v0.22.0）**：评论正文支持 @提及 token：`@{user:名字}` / `@{doc:文档id:标题}`（转义 `\ {} 空格 ()`，
非法 token 降级纯文本）；导出长图为前端 PNG 能力（无端点）。

**Batch 6（v0.21.0）**：评论支持图片区域锚点 `anchor:{blockId,rect:{x,y,w,h}}`（相对图片显示区域 0–1）；
`docs_add_comment` 新增 `anchor`；无新端点。

**Batch 5（v0.20.0）**：`POST /docs/:id/ai`（summarize/continue/polish/translate，需配置模型，未配置 400 `ai_unavailable`）；
行内 `footnote`（脚注，文末自动编号区）与 `reminder`（日期提醒，本地时间）；

**Batch 4（v0.19.0）**：`GET /docs/templates`（20 套 / 6 分类）；`image` 块 `crop`/`mask`；
`PATCH /docs/:id {locked}` 文档锁定（正文写返回 403 `locked`，`forceUnlock:true` 显式解锁）；
封面/图标偏好存 `content.meta.iconSize/iconPosition`。

**Batch 3（v0.18.0）**：`DocContent.parentId`（页面树，防环/深度 5）、`subpage_list` 块；
`GET /docs/:id/versions/:versionId/diff` 版本对比；`POST /docs/import-docx` 导入 Word；工具
`docs_compare_versions`、`docs_import_docx`（共 29 个）。

工具返回人类可读文本（含 docId / 块 id / 摘要），写操作必须返回更新后的关键信息，`risk` 用 `read` / `write` / `dangerous`（彻底删除）。

---

## 2. 在线表格（`server/apps/sheets/`）

### 2.1 内容模型

```ts
interface WorkbookContent {
  schema: 1;
  sheets: SheetTab[];                    // 顺序即 tab 顺序
  definedNames?: Record<string, string>; // 命名区域 name → "Sheet1!A1:B2"
}

interface SheetTab {
  id: string; name: string;
  rowCount: number;                      // 默认 200
  colCount: number;                      // 默认 26
  frozenRows?: number; frozenCols?: number;
  colWidths?: Record<string, number>;    // "0".."n" → px
  rowHeights?: Record<string, number>;
  cells: Record<string, Cell>;           // "A1" → Cell（稀疏存储）
  merges?: string[];                     // ["A1:B2"]
  charts?: ChartDef[];
  pivotTables?: PivotTableDef[];   // 数据透视表定义（结果按需计算，不落库）
  conditionalFormats?: unknown[];  // 条件格式
  validations?: unknown[];         // 数据验证
  filter?: unknown;                // 视图筛选（持久化）
}

interface Cell {
  input?: string | number | boolean | null; // 用户原始输入；公式以 "=" 开头
  style?: CellStyle;
  note?: string;                          // 单元格备注（≤2000 字），写入 XLSX 批注
}

interface CellStyle {
  bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean;
  color?: string; bg?: string; fontFamily?: string; fontSize?: number;
  align?: "left"|"center"|"right"; valign?: "top"|"middle"|"bottom";
  wrap?: boolean; numberFormat?: string;    // "general"|"number"|"percent"|"currency"|"date"|"text"|"0.00" 等
  borderTop?: string; borderRight?: string; borderBottom?: string; borderLeft?: string; // CSS 颜色
}

interface ChartDef { id: string; type: "bar"|"line"|"pie"|"area"|"scatter"; range: string; title?: string; x: number; y: number; w: number; h: number }
```

公式引擎（`formula.ts`）要求：词法/语法分析（数字、字符串、布尔、错误字面量、引用、区域、函数、运算符
`+ - * / ^ & = <> < <= > >=`、一元负号、百分号、括号），依赖解析与循环引用检测，错误值
`#DIV/0! #VALUE! #REF! #NAME? #N/A #NUM!`。函数库至少覆盖：

`SUM AVERAGE MIN MAX COUNT COUNTA COUNTBLANK ROUND ROUNDUP ROUNDDOWN ABS SQRT POWER MOD INT CEILING FLOOR
IF IFERROR IFNA AND OR NOT XOR TRUE FALSE ISBLANK ISNUMBER ISTEXT
CONCAT CONCATENATE TEXTJOIN LEFT RIGHT MID LEN TRIM UPPER LOWER PROPER SUBSTITUTE REPLACE FIND SEARCH TEXT VALUE REPT
TODAY NOW DATE YEAR MONTH DAY HOUR MINUTE SECOND WEEKDAY EDATE EOMONTH
VLOOKUP HLOOKUP XLOOKUP INDEX MATCH CHOOSE ROW COLUMN ROWS COLUMNS
SUMIF SUMIFS COUNTIF COUNTIFS AVERAGEIF AVERAGEIFS SUMPRODUCT MEDIAN LARGE SMALL RANK`

### 2.2 HTTP

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST | `/api/office/sheets` | 列表 / 新建 `{title?, folderId?, sheets?: [{name}]}` |
| GET | `/api/office/sheets/:id?sheet=&range=` | `{item, workbook}`（可只取一个 sheet；始终返回计算后的 value 缓存） |
| PATCH/DELETE | `/api/office/sheets/:id` | meta / 回收站（`?force` 彻底删除） |
| POST | `/api/office/sheets/:id/restore` · `/duplicate` | |
| GET | `/api/office/sheets/:id/sheets/:sheetId/range?range=A1:D20` | 区域数据 `{cells:[{ref, input, formula, value, style}], merges}` |
| POST | `/api/office/sheets/:id/sheets/:sheetId/values` | `{range\|start, values: [][] , mode?: set\|paste}` |
| POST | `/api/office/sheets/:id/sheets/:sheetId/formulas` | `{range\|start, formulas: [][]}` |
| POST | `/api/office/sheets/:id/sheets/:sheetId/format` | `{range, style: CellStylePatch \| null, clear?: true}` |
| POST | `/api/office/sheets/:id/sheets/:sheetId/rows` | `{op:"insert"\|"delete", at, count}` |
| POST | `/api/office/sheets/:id/sheets/:sheetId/cols` | 同上 |
| POST | `/api/office/sheets/:id/sheets/:sheetId/merge` | `{range, merge: boolean}` |
| POST | `/api/office/sheets/:id/sheets/:sheetId/sort` | `{range, column(1-based), ascending}` |
| POST | `/api/office/sheets/:id/sheets/:sheetId/clear` | `{range}` |
| POST | `/api/office/sheets/:id/tabs` | 新增工作表 `{name, after?}` |
| PATCH/DELETE | `/api/office/sheets/:id/tabs/:sheetId` | 重命名/冻结/宽高/顺序/筛选（`filter` 持久化） / 删除 |
| GET/POST | `/api/office/sheets/:id/sheets/:sheetId/conditional-formats` | 条件格式列表 / 新建（cellIs / textContains / duplicate） |
| PATCH/DELETE | `/api/office/sheets/:id/sheets/:sheetId/conditional-formats/:cfId` | 修改 / 删除规则 |
| GET/POST | `/api/office/sheets/:id/sheets/:sheetId/validations` | 数据验证列表 / 新建（list / number / textLength） |
| PATCH/DELETE | `/api/office/sheets/:id/sheets/:sheetId/validations/:validationId` | 修改 / 删除验证 |
| POST | `/api/office/sheets/:id/charts` | `{sheetId, type, range, title?, position:{x,y,w,h}}` |
| PATCH/DELETE | `/api/office/sheets/:id/charts/:chartId` | |
| GET | `/api/office/sheets/:id/find?q=&sheetId=` | 查找（返回命中单元格） |
| POST | `/api/office/sheets/:id/replace` | `{find, replace, all?, sheetId?}` |
| GET | `/api/office/sheets/:id/export?format=xlsx\|csv\|tsv\|html\|json` | 导出；XLSX 含条件格式/数据验证/备注，`X-Export-Warnings` 响应头返回降级告警 |
| GET/PUT/DELETE | `/api/office/sheets/:id/sheets/:sheetId/notes` · `/notes/:ref` | 单元格备注列表 / 设置 / 清除（空文本=删除） |
| GET/POST | `/api/office/sheets/:id/pivot-tables` | 数据透视表列表（`?sheet=`）/ 新建（`{source,rows,columns?,values,filters?}`） |
| PATCH/DELETE | `/api/office/sheets/:id/pivot-tables/:pid` | 更新 / 删除透视表定义 |
| GET | `/api/office/sheets/:id/pivot-tables/:pid/preview` | 计算并返回透视矩阵（行/列/合计） |
| GET | `/api/office/sheets/:id/pivot-tables/:pid/export?format=csv` | 透视结果 CSV 下载 |
| GET/POST | `/api/office/sheets/:id/sheets/:sheetId/sparklines`、`DELETE .../sparklines/:sid` | 迷你图列表/创建或更新/删除 |
| GET/POST | `/api/office/sheets/:id/filter-views`、`PATCH/DELETE .../filter-views/:vid`、`POST .../:vid/apply`、`POST .../clear` | 筛选视图 CRUD / 应用 / 退出 |
| GET/POST | `/api/office/sheets/:id/sheets/:sheetId/images`、`POST .../images/cells`、`DELETE .../images/cells/:iid`、`POST .../images/floating`、`PATCH/DELETE .../images/floating/:iid` | 单元格图片 / 浮动图片 CRUD |
| POST | `/api/office/sheets/:id/sheets/:sheetId/transform` | 数据工具：分列（`split`）/ 删除重复项（`dedupe`） |
| GET/POST | `/api/office/sheets/:id/versions`、`GET .../:versionId`、`POST .../:versionId/restore` | 历史版本列表 / 手动存版 / 预览 / 恢复 |
| GET | `/api/office/sheets/:id/validate` | 公式校验（语法/未知函数/错误值/缺失工作表） |

**Batch 16（v0.31.0）**：`PATCH .../tabs/:sheetId {printSetup}`（打印区域/标题行列/纸张方向/缩放/主题等）；
`GET /:id/print?sheetId=` 只读分页预览（pages/rowsPerPage/colsPerPage/warnings，不推进 revision）。

**Batch 15（v0.30.0）**：`GET /:id/find` 与 `POST /:id/replace` 支持 regex/caseSensitive/wholeCell/range；
`PATCH .../tabs/:sheetId {outline}`（分组 level 1–7）；隐藏行列不导出 CSV/TSV + warning。

**Batch 14（v0.29.0）**：趋势线新增 `polynomial`（2–3 阶）/`exponential`/`logarithmic`（退化退回线性）；
透视 `expanded[]` 行层级展开折叠（preview 返回 `hierarchy`）。

**Batch 13（v0.28.0）**：透视 `fieldOptions`（行/列字段排序/值筛选/TopN）与 `POST .../pivot-tables/:pid/refresh`
（只读重算）；评论支持图片 `attachments`（≤4 张）。

**Batch 12（v0.27.0）**：`SheetFilter.conditions[]` + `logic`（多列 AND/OR，旧单列兼容）；
`POST .../conditional-formats/apply` 批量应用条件格式（≤10 条，expectedRevision/保护校验）；
AI `suggestConditionalFormat`；工具新增 `sheets_ai_format`（共 43 个）。

**Batch 11（v0.26.0）**：XLSX 导出写入**原生 Excel 数据透视表**（pivotCacheDefinition/Records + pivotTable 部件，
rows/columns/values/pages 映射；计算字段跳过 + warning）；工具仍 42 个。

**Batch 10（v0.25.0）**：`POST /sheets/:id/clean` 确定性清洗（写操作，expectedRevision/保护校验）；
`POST /sheets/:id/ai` 新增 `suggestChart`（AI 或确定性推荐，返回结构化 chart）；
`PATCH .../tabs/:sheetId {autoFilter}` + `filter.text`（表头筛选按钮）；工具新增 `sheets_clean`（共 42 个）。

**Batch 9（v0.24.0）**：图表类型 11 → **15**（bubble 原生 `c:bubbleChart`；waterfall/bullet/heatmap 降级经典图表并 warning）；
条件格式图标集扩到 7 种、数据条方向/实心/边框/负值色、排名百分比。

**Batch 8（v0.23.0）**：XLSX 导出写入**原生 Excel 图表**（OOXML `xl/charts/chartN.xml` + drawing 锚点，
column/bar/line/area/pie/scatter/radar 精确、combo 简化、漏斗/仪表盘/树状降级；≤50 图表、趋势线/数据表仍 warning）。

**Batch 7（v0.22.0）**：`POST /sheets/:id/ai`（summarize/explainFormula/suggestFormula/cleanData，未配置 400
`ai_unavailable`，只读不推进 revision）；图表新增 `showDataTable` 与 `trendline {type,period,color}`。

**Batch 6（v0.21.0）**：单元格/区域评论线程（独立表，不推进 revision）：`GET/POST /sheets/:id/comments`、
`PATCH/DELETE /sheets/:id/comments/:commentId`；工具新增 `sheets_comment`（共 41 个）。

**Batch 5（v0.20.0）**：动态数组 `UNIQUE/SORT/FILTER/SEQUENCE` 与 spill（只读溢出单元格 `#SPILL!`）；
`POST /tabs/:sheetId/copy` 复制工作表、`PATCH /tabs/:sheetId {hidden}` 隐藏；保护密码（scrypt）与
`POST /tabs/:sheetId/unlock {password}` 解锁 token（`X-Sheet-Unlock` 头）；工具新增 `sheets_sheet_copy`（共 40 个）。

**Batch 4（v0.19.0）**：透视表 `calculated` 计算字段（按聚合值 + - * /、`SUM(字段)`）；图表扩到 **11 种**
（新增 funnel/gauge/treemap）；`POST /import` 保真样式/列宽/合并/冻结/公式并返回 `warnings[]`；
`numberFormat` 支持 16 种预设与任意自定义格式串。
| PATCH | `/api/office/sheets/:id/sheets/:sheetId/tabs/:sheetId` | 增加 `protection`（structure/range，服务端 403 拦截写入） |
| POST | `/api/office/sheets/import` | `{title?, csv?\|\|xlsxBase64?, sheetName?}` |

### 2.3 Agent 工具（插件 `office_sheets`）

`sheets_list`, `sheets_search`, `sheets_create`, `sheets_get_workbook`, `sheets_read_range`,
`sheets_write_range`, `sheets_write_formulas`, `sheets_format_range`, `sheets_clear_range`,
`sheets_add_sheet`, `sheets_update_sheet`, `sheets_delete_sheet`, `sheets_insert_rows`, `sheets_delete_rows`,
`sheets_insert_cols`, `sheets_delete_cols`, `sheets_merge_cells`, `sheets_sort_range`, `sheets_find`,
`sheets_replace`, `sheets_add_chart`, `sheets_import`, `sheets_export`, `sheets_duplicate`, `sheets_trash`, `sheets_restore`,
`sheets_delete`, `sheets_conditional_format`, `sheets_set_validation`, `sheets_cell_note`, `sheets_pivot_table`,
`sheets_sparkline`, `sheets_filter_view`, `sheets_image`, `sheets_protect`, `sheets_update_chart`, `sheets_transform`,
`sheets_history`（版本回滚）、`sheets_formula_audit`（公式校验）（共 39 个）。

---

## 3. 在线演示（`server/apps/slides/`）

### 3.1 内容模型

```ts
interface DeckContent {
  schema: 1;
  size: { width: 960; height: 540 };      // 16:9，元素坐标即像素
  theme: { name: string; background: string; textColor: string; accent: string; accent2: string; fontFamily: string; surface: string };
  slides: Slide[];
}

interface Slide {
  id: string;
  layout: "title"|"title_content"|"section"|"two_column"|"blank"|"quote"|"image_title"|"comparison";
  background?: { type: "color"|"gradient"|"image"; value: string };
  notes?: string;
  transition?: "none"|"fade"|"slide"|"zoom";
  elements: SlideElement[];
}

// SlideElement 可带入场动画：
// animation?: { type:"fade"|"slideIn"|"zoomIn"|"flyIn"; direction?:"left"|"right"|"up"|"down"; durationMs:100-5000; delayMs:0-10000; order:0-200 }

type SlideElement = { id: string; type: "text"|"image"|"shape"|"table"|"chart"; x: number; y: number; w: number; h: number; rotation?: number; z?: number } & (
  | { type: "text"; paragraphs: TextParagraph[]; style?: { fill?: string; padding?: number; valign?: "top"|"middle"|"bottom" } }
  | { type: "image"; src: string; fit?: "cover"|"contain"; radius?: number; opacity?: number }
  | { type: "shape"; shape: "rect"|"roundRect"|"ellipse"|"triangle"|"line"|"arrow"; fill?: string; stroke?: string; strokeWidth?: number; radius?: number }
  | { type: "table"; rows: string[][]; header?: boolean; colWidths?: number[]; style?: { fontSize?: number; headerBg?: string; borderColor?: string } }
  | { type: "chart"; chartType: "bar"|"line"|"pie"|"area"; data: { labels: string[]; series: { name: string; values: number[]; color?: string }[] }; title?: string }
);

interface TextParagraph {
  runs: { text: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; color?: string; size?: number; font?: string; link?: string }[];
  align?: "left"|"center"|"right"; level?: number; bullet?: boolean; spaceBefore?: number; spaceAfter?: number; lineHeight?: number;
}
```

### 3.2 HTTP

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST | `/api/office/slides` | 列表 / 新建 `{title?, folderId?, theme?, slides?: [{layout, title?, bullets?, notes?}]}` |
| GET | `/api/office/slides/:id` | `{item, deck}` |
| PATCH/DELETE | `/api/office/slides/:id` | meta（含 theme/size）/ 回收站（`?force`） |
| POST | `/api/office/slides/:id/restore` · `/duplicate` | |
| POST | `/api/office/slides/:id/slides` | 新增一页 `{layout?, index?, title?, bullets?, notes?, background?}` |
| PATCH/DELETE | `/api/office/slides/:id/slides/:sid` | 修改版式/背景/备注/顺序 / 删除 |
| POST | `/api/office/slides/:id/slides/reorder` | `{order: slideId[]}` |
| POST | `/api/office/slides` 的 `size` | 新建时指定画布 `{width,height}`（默认 960×540） |
| PATCH | `/api/office/slides/:id` 的 `size` | 严格校验的画布尺寸（宽 480–1920、高 360–1200、比例 0.8–2.4） |
| POST | `/api/office/slides/:id/slides/:sid/elements` | `{element \| elements[]}`（缺省坐标时按版式自动排布） |
| POST | `/api/office/slides/:id/slides/:sid/elements/group` | `{elementIds}` 组合元素 |
| POST/DELETE | `/api/office/slides/:id/slides/:sid/elements/:eid/animation` | 设置 / 清除元素动画 `{type,direction?,durationMs,delayMs,order}`；type 含进入/强调/退出共 11 种 |
| PATCH/DELETE | `/api/office/slides/:id/layouts/:layoutId` | 更新 / 重置布局（母版）默认样式：`{background?,titleStyle?,bodyStyle?,accentColor?}` |

**Batch 16（v0.31.0）**：导出 HTML 支持 `printTheme=color|gray|dark`（响应头 `x-office-print-theme`）；
放映/演讲者视图无障碍（ARIA/焦点陷阱/live region/快捷键弹层）为前端能力。

**Batch 15（v0.30.0）**：自定义版式 `POST/PATCH/DELETE /:id/layouts`（≤20，基于内置版式，PPTX 映射 base + warning）；
备注打印字号参数；工具新增 `slides_manage_layout`（共 27 个）。

**Batch 14（v0.29.0）**：动画 `startMode:"after"|"with"`（同时/之后起算，PPTX 写绝对时间、导入还原）；
录制停止后可剪辑（起止时间/预览/重新导出 webm，纯前端）。

**Batch 13（v0.28.0）**：评论支持图片 `attachments`（≤4 张）；元素 `locked`（编辑保护，放映/导出不受影响）。

**Batch 12（v0.27.0）**：`DeckContent.autoPlay`（每页秒数 1–120/循环，放映 HUD 控制）与
`showSlideNumbers`/`slideNumberStart`（放映/打印/HTML/PPTX 文本页码）；`footerText` 支持 `{page}`。

**Batch 11（v0.26.0）**：幻灯片 `hidden`（放映/打印/HTML 默认跳过、PPTX `show="0"` 往返）；布局 `footerText` +
`placeholders.footer` 页脚占位符；分节拖拽排序（前端 + 整稿 PATCH）。

**Batch 10（v0.25.0）**：布局 `placeholders`（title/body/footer 位置尺寸）与新页占位符继承；
元素 `link {kind:slide|url}`（放映跳转/HTML 锚点/PPTX hyperlink 往返）。

**Batch 9（v0.24.0）**：演讲者多屏（观众窗口指定屏幕/全屏，`window.open` + moveTo/resizeTo）与缩略图/动画时间轴
拖拽排序均为前端能力；排序走既有 reorder/整稿 PATCH 端点。

**Batch 8（v0.23.0）**：`POST /slides/:id/ai`（outline/notes/designTips/summary，只读不推进 revision，
outline 返回结构化 slides 并可「追加为新页面」）；录制支持摄像头画中画（前端 canvas 合成，四角/三档大小）。

**Batch 7（v0.22.0）**：PPTX 导入还原 `<p:transition>` / `<p:timing>` / `p14:sectionLst`（切换/动画/分节），
导入响应新增 `stats {slides,transitions,animations,sections}`。

**Batch 6（v0.21.0）**：幻灯片/元素评论线程（独立表，不推进 revision）：`GET/POST /slides/:id/comments`、
`PATCH/DELETE /slides/:id/comments/:commentId`；工具新增 `slides_comment`（共 26 个）。

**Batch 5（v0.20.0）**：PPTX 导出后处理写入动画与切换（`p:timing` / `p:transition`）与分节（`p14:sectionLst`），
`slides_export` 新增 `includeAnimations`/`includeSections`；演示录制为前端 MediaRecorder（webm 下载）。

**Batch 4（v0.19.0）**：PPTX 导入真实解析图表（7 种类型/标题/图例/数据标签）、表格合并单元格（`merges`）；
`DeckContent.sections` 幻灯片分节（整稿 PATCH 严格校验，PPTX 忽略并 warning）；放映/打印新增讲义与备注页模式（前端）。

**Batch 3（v0.18.0）**：模板库 18 套 / 6 分类（`GET /templates` 增加 `categories`）；动画时间轴、放映 B/L/T/S
控制（黑屏/激光笔/计时/暂停）、智能参考线与 6px 吸附均为前端能力，无新端点；

**Batch 2（v0.17.0）**：形状 32 种（`shape`）、表格元素 `{rows,colWidths,header,style.align,style.cellBg}`、
图表 7 种（bar/line/pie/area/scatter/radar/combo，配置含 legend/dataLabels/colors/轴标题）；
PPTX 导出使用 `defineSlideMaster` 写入版式母版，存在降级项时响应头 `x-office-warnings` / `x-office-warning-count`。
| POST | `/api/office/slides/:id/slides/:sid/elements/ungroup` | `{groupId}` 取消组合（展开子元素） |
| PATCH/DELETE | `/api/office/slides/:id/slides/:sid/elements/:eid` | 修改（含 x/y/w/h/z）/ 删除 |
| POST | `/api/office/slides/:id/replace-text` | `{find, replace}` |
| GET | `/api/office/slides/:id/export?format=pptx\|html` | 导出（文件下载） |
| POST | `/api/office/slides/import` | 导入 `.pptx`：`{pptxBase64, title?, folderId?}`（或 octet-stream + query）→ `{item, deck, warnings}` |

### 3.3 Agent 工具（插件 `office_slides`）

`slides_list`, `slides_search`, `slides_create`, `slides_get_deck`, `slides_add_slide`, `slides_update_slide`,
`slides_delete_slide`, `slides_reorder_slides`, `slides_add_elements`, `slides_update_element`,
`slides_delete_element`, `slides_set_theme`, `slides_set_notes`, `slides_replace_text`,
`slides_export`, `slides_duplicate`, `slides_duplicate_slide`, `slides_trash`, `slides_restore`, `slides_delete`,
`slides_group_elements`, `slides_ungroup_elements`, `slides_import_pptx`, `slides_set_animation`, `slides_update_layout`（共 25 个）。

---

## 4. 通用约束

- 所有文本入库前 `cleanText` / `rawText` 截断；JSON 列解析必须容错（`parseJson`）。
- 单用户单进程，SQLite 同步写；一次 PATCH 内的所有变更必须在一个事务内完成。
- 权限：`risk: "dangerous"` 只用于彻底删除；导出、导入为 `write`。
- 每个 app 必须实现 `OfficeApp` 接口（`registerRoutes` / `plugin` / `search` / `stats`），
  并被 `server/apps/registry.ts` 注册。
- 错误必须是中文、可操作的信息（例如「文档不存在」「区域 A1:B2 超出范围」）。

## 5. 实现补充端点（向后兼容扩展）

以下端点在实际实现中提供给 UI 使用，均不破坏上面的契约；Agent 工具也可以使用。

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/office/docs/:id/trash` | `DELETE /:id` 的显式别名（前端回收站按钮使用） |
| GET | `/api/office/docs?q=&sort=&folder=&starred=&trashed=` | 列表支持关键词与排序（`sort=updated\|created\|title`） |
| POST | `/api/office/slides/:id/trash` | `DELETE /:id` 的显式别名 |
| GET | `/api/office/slides/themes` | 内置主题列表（编辑器主题切换） |
| GET | `/api/office/slides/templates` | 内置多页模板列表（新建演示） |
| POST | `/api/office/slides/:id/slides/:sid/duplicate` | 复制单页 |
| POST | `/api/office/slides/:id/slides` 的 `copyFrom` | 复制指定页作为新页 |
| POST | `/api/office/slides` 的 `template` | 用内置模板直接生成多页 deck |
| PATCH | `/api/office/slides/:id` 的 `deck` | 整稿保存（前端撤销/自动保存），其余字段语义不变 |
| POST | `/api/office/sheets` 的 `template` | `blank\|budget\|project\|pivot` 内置模板 |
| GET | `/api/office/sheets/:id?sheet=&range=` | 只返回指定工作表/区域，便于大表按需加载 |
| GET | `/api/office/sheets/:id/export?format=json` | 导出规范化工作簿 JSON |

> 文档与演示提供 `POST /:id/trash` 作为 `DELETE` 的显式别名（回收站按钮使用）；表格使用 `DELETE /:id`。
> Agent 工具使用契约语义：`docs_delete` / `slides_delete` / `sheets_delete` 为彻底删除，`*_trash` 移入回收站。
