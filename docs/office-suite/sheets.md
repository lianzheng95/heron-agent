# 在线表格（Heron Sheets）

> 2026-12-21 开发版的 `sheets_export` 可在 `format=xlsx` 时指定 `filename` 保存本地副本。例如 `对账.xlsx`，不含路径。同名时自动追加序号。请以回执中的 `office-exports/` 路径为准。未指定文件名时仅提供下载接口。核验方须有 `sheets_read_range` 权限才能从导出字节确认公式数量、位置及条件格式规则数。公式内容与计算结果仍需另行核实。
>
> 43 个工具的定义通过两项现有回归检查。早期用例实测 27663 字符（预算 32200），Batch 16 用例实测 27663 字符（预算 34400）。下文批次记录保留各版本原值。

> 对标飞书表格：多工作表（**复制/隐藏**）、稀疏单元格模型、真正的公式引擎（**UNIQUE / SORT /
> FILTER / SEQUENCE 动态数组 + 自动 spill**）、格式化、行列/合并/排序、
> 冻结、条件格式（值比较/文本/重复值 + **数据条（方向/样式/边框/负值色）/色阶/7 种图标集/
> 排名百分比/自定义公式**）、
> 数据验证、单元格备注、**单元格/区域评论线程（回复/解决/级联删除）+ 评论图片附件（Batch 13）**、
> 筛选持久化与**命名筛选视图**、
> **Batch 12：多列筛选叠加（conditions + AND/OR、表头下拉「添加到筛选」与条件列表）**、
> **Batch 12：AI 条件格式建议（结构化规则预览 + 全部/逐条应用、无模型确定性兜底）**、
> **Batch 13：透视字段高级设置（行/列字段排序、值筛选、Top N、刷新按钮与最后刷新时间）**、
> **隐藏行列 + 分组折叠**、**迷你图**、图表（**15 种类型 + 编辑面板 + 数据表/趋势线**）、数据透视表（**含计算字段 + 字段高级设置**）、
> 查找替换、自动填充序列、**单元格图片 / 浮动图片**、**工作表结构/区域保护 + 密码解锁（scrypt）**、
> **分列 / 删除重复项 / 选择性粘贴**、**套用表格格式（5 套预设）**、
> **历史版本（自动快照 + 手动存版 + 预览/恢复）**、**112 → 116 个公式函数 + 公式校验面板**、
> **表格 AI 助手（接 Heron 已配置模型：数据摘要/解释公式/生成公式/清洗建议/图表推荐/条件格式建议）**、
> **Batch 10：AI 执行动作（确定性清洗 `sheets_clean`、一键生成图表）与表头筛选按钮（自动筛选下拉）**、
> **Batch 11：原生 XLSX 透视表写入（`xlsx-pivots.ts`：pivotCacheDefinition/pivotCacheRecords/
> pivotTable OOXML 后处理，每张透视表一个新工作表，`refreshOnLoad=1`）**、
> **Batch 12：`sheets_ai_format` 工具（条件格式建议批量应用）+ 服务端多列筛选引擎（readRange 返回隐藏行）**、
> **Batch 13：`office_sheet_comments.attachments_json` 评论图片附件（≤4 张 / 单张 ≤5MB）与透视
> `fieldOptions` + `POST /pivot-tables/:pid/refresh` 刷新端点**、
> **Batch 14：趋势线扩展（多项式 2–3 阶 / 指数 / 对数 + R² + 退化退回线性）与透视行层级
> 展开/折叠（`PivotTableDef.expanded` + `hierarchy` + 父级聚合行，默认全部展开）**、
> **Batch 16：打印设置（`SheetTab.printSetup`：打印区域 / 顶端标题行 / 左端标题列 / 页边距 /
> 纸张 / 方向 / 缩放 fit 或 50–200% / 彩色·灰阶·深色主题 / 网格线·行列标题·页码开关）+
> 分页预览（`buildPrintPages` 估算每页行列、重复标题、页码与总页数；`GET /:id/print?sheetId=`）+
> 打印面板（`sheet-print-panel`，多页缩略图 / 当前页高亮 / 键盘翻页）与 `@media print` 分页符**、
> **自定义数字格式（16 种预设 + 任意格式串）**、XLSX / CSV / TSV / HTML / JSON 导入导出
> （**XLSX 导入样式保真 + 中文 warnings**、**Batch 8 导出原生 Excel 图表**：chart/drawing/rels/
> Content-Types 后处理，数据引用落到单元格区域可刷新；**Batch 9 气泡图原生 `c:bubbleChart`**，
> 瀑布/子弹/热力图降级并给中文 warnings；**Batch 11 透视表写成 Excel 原生
> pivotCache/pivotTable（Excel 打开即刷新）**）、复制粘贴与填充柄的公式相对引用重写、
> 打印 / 另存为 PDF、revision 乐观并发控制，以及浅/深色自适应的虚拟滚动网格。
> 所有能力同时以 HTTP API 与 43 个 `sheets_*` Agent 工具暴露（AI 建议类能力是 HTTP + 前端能力，
> 不新增 Agent 工具；Batch 10 的确定性清洗新增 `sheets_clean`；Batch 12 的「应用 AI 条件格式建议」
> 新增 `sheets_ai_format`；Batch 13 只扩展 `sheets_pivot_table` 的 `fieldOptions` / `refresh` 与
> `sheets_comment` 的 `attachments`；Batch 14 只扩展图表趋势线参数与 `sheets_pivot_table.expanded`；
> Batch 16 只扩展 `sheets_update_sheet.printSetup`，均不新增工具）。
> 权威契约见 [API.md](./API.md) §2，
> 实施计划见 [PLAN.md](./PLAN.md)。当前为 **Feishu 对标 Batch 16（v0.31.0）**：打印设置模型与分页预览
> （`normalizePrintSetup` / `buildPrintPages`）、`PATCH /tabs/:sheetId {printSetup}` 与
> `GET /:id/print?sheetId=`、打印面板 / 分页缩略图 / 主题打印 CSS；查找替换正则与隐藏行列分级见 Batch 15。

## 1. 能力概览

| 维度 | 能力 |
|---|---|
| 工作簿 | 多工作表（最多 50）、tab 增删改名排序、**复制工作表（Batch 5）**、**隐藏/显示工作表（Batch 5）**、冻结行/列、列宽/行高、命名区域 `definedNames`；每张表可设置 **结构/区域保护 + 保护密码**（Batch 2 / Batch 5） |
| 单元格 | 稀疏 JSON 存储；值 / 公式 / 样式 / 备注 / **单元格图片**（Batch 2）；数字、文本、布尔、空；自动扩容（上限 50000 行 × 200 列） |
| 公式 | 自研词法/语法分析 + AST + 按需依赖求值 + 循环引用检测（`#CIRC!`）；**116 个函数**（Batch 3 新增查找/日期/文本/数学/逻辑 32 个，Batch 5 新增 UNIQUE/SORT/FILTER/SEQUENCE 4 个动态数组函数）；区域、跨表引用、整列 `A:A` |
| 动态数组 | **Batch 5**：`UNIQUE` / `SORT` / `FILTER` / `SEQUENCE` 与裸区域引用（`=A1:B3`）返回矩阵，自动 spill 到锚点右侧/下方（只读溢出值）；被占用时锚点 `#SPILL!`；spill 不落库、随重算变化；下游引用 spill 单元格按值计算；`readRange`/网格/CSV/TSV/HTML/XLSX/JSON 导出都包含 spill 值 |
| 引用平移 | 行/列增删时公式引用按 Excel 语义联动：插入扩张、删除收缩、整段删除 `#REF!`；相对/绝对引用、区域、整列 `A:A`、跨表与命名区域、图表/条件格式/验证/筛选区域一起平移 |
| 复制/填充 | 内部复制粘贴与填充柄拖拽按偏移重写公式相对引用（`$` 锁定不动、区域/整列/整行/跨表、越界 `#REF!`）；外部 TSV 粘贴保持原样 |
| 格式化 | 粗/斜/下划线/删除线、字号、字体颜色、背景色、水平/垂直对齐、自动换行、**数字格式（16 种预设 + 自定义格式串：千分位/百分比/货币/日期/时间/文本前后缀/多段正负）**、四边框 |
| 条件格式 | 8 种规则：`cellIs`（大于/小于/等于/介于/不介于）、`textContains`、`duplicate`、**`dataBar` 数据条（min/max 自动/数值/百分比，正/负色；**Batch 9：`direction` 左右方向、`barStyle` 渐变/实心、`border` 边框**）、`colorScale` 2/3 色色阶、`iconSet`（**Batch 9 扩到 7 种：3 箭头/3 交通灯/4 箭头/5 箭头/5 星/3 旗标/4 交通灯**，百分比或数值阈值、缺省阈值随图标数自动生成）、`rank` 前/后 N 项（**Batch 9：`percent:true` = 前/后 N%**）、`custom` 自定义公式**；每表 100 组 × 每组 20 条；样式白名单；按优先级逐属性叠加，网格实时渲染（数据条渐变/实心/边框/方向镜像、色阶插值、SVG/emoji 图标）；自定义公式由服务端公式引擎逐格求值；**dataBar（含 x14 方向/边框/负值色）、colorScale、7 种 iconSet、rank（含 percent）与 custom 全部写入 XLSX**；**Batch 12：AI 条件格式建议（`POST /ai action=suggestConditionalFormat` 返回结构化规则）可预览后「全部应用 / 逐条应用」（`POST /conditional-formats/apply` + `sheets_ai_format` 工具，≤10 条、保护校验/expectedRevision）** |
| 迷你图 | 单元格内折线 / 柱形 / 胜负图（`SheetTab.sparklines`），数据源限本表单行/单列（2–200 点），宿主单元格内 SVG 渲染、随网格滚动；HTTP CRUD + Agent 工具 + 工具栏/右键插入与删除；XLSX 不支持时导出 warnings |
| 单元格图片 / 浮动图片 | `SheetTab.cellImages`（≤200/表，图片显示在单元格内，有内容时右下角小图，可点击预览）+ `SheetTab.floatingImages`（≤50/表，像素坐标悬浮于网格，可拖拽/缩放/删除）；HTTP CRUD + `sheets_image` 工具 + 工具栏「图片」对话框（URL / 本地文件上传复用 `POST /api/office/uploads`）；行列增删时锚点像素平移；XLSX 写浮动图片（data URL / 本地上传）并给单元格图片 warnings |
| 工作表保护 | `SheetTab.protection`：`structure`（禁止行列增删、合并、重命名/重排/删除工作表）与 `range`（仅允许编辑指定区域，其余只读）；服务端在每个写入口校验（403 `protected`，可 `unlockProtection` 显式绕过或先解除）；**Batch 5：可设置保护密码**（scrypt 加盐哈希 `salt:hash` 落库，4–64 字），设置密码后所有写操作必须先 `POST /tabs/:sheetId/unlock` 解锁（返回一次性 token，`X-Sheet-Unlock` 头，10 分钟会话窗口），`unlockProtection` 不再能绕过密码；HTTP `PATCH /tabs/:sheetId` + `sheets_protect` 工具 + 工具栏锁按钮 + 只读高亮 + 编辑拦截提示 + 解锁对话框；乐观并发不变 |
| 数据工具 | **分列**（逗号 / 制表 / 分号 / 竖线 / 自定义分隔符或固定宽度，单列拆多列，数值段自动转数字）、**删除重复项**（按列组合保留首行并整体上移，返回删除行数与结果区域）；`POST /transform` + `sheets_transform` 工具 + 工具栏「数据」菜单；**选择性粘贴**（仅值 / 仅格式 / 仅公式 / 转置）前端纯函数 + 现有写入端点 |
| 套用表格格式 | `SheetTab.tableRanges`（≤20/表、区域两两不重叠）：5 套预设（blue / green / orange / gray / dark），可选 `headerRow` / `headerColumn` / `bandedRows` / `bandedColumns`；渲染表头底色+加粗、隔行/隔列底色与整块边框；XLSX 导出等价单元格样式；`PATCH /tabs/:sheetId`（`tableRanges`，null 清除）+ `sheets_update_sheet` 参数 + 工具栏「表格格式」菜单应用/移除 |
| 历史版本 | `office_sheet_versions`（sheets 模块内幂等建表，每工作簿保留 ≤50 条）：每次成功保存按「首存 / 距上一快照 ≥5 分钟 / 内容 digest 变化显著」自动快照，支持手动存版、预览与恢复（恢复前自动备份、revision+1、支持 expectedRevision）；`GET/POST /versions`、`GET /versions/:id`、`POST /versions/:id/restore` + `sheets_history` 工具 + 工具栏「版本」面板 |
| 公式校验 | **112 个函数**（Batch 3 新增 32 个）；`GET /:id/validate` 扫描所有非空公式，返回语法错误 / 未知函数 / 不存在的工作表 / `#REF!` `#DIV/0!` 等错误值问题清单（中文），前端「公式校验」面板可点击定位并高亮单元格；`sheets_formula_audit` 工具 |
| 筛选 | 按列值多选 + 隐藏空值 + **Batch 10 文本条件（包含/不包含/开头/结尾）**；**Batch 12 多列条件叠加：`conditions[]`（≤10）+ `logic: "and"|"or"`，服务端筛选引擎写入 `readRange.filterHiddenRows`，向后兼容旧单列 `column/values/text`**；筛选状态保存进工作表模型（视图行为，不改数据），重开自动恢复、可清除；**表头筛选区域 `autoFilter`** 存在时区域内首行各列显示 ▾ 自动筛选按钮（升序/降序/按值/文本/清除） |
| 表头筛选按钮 | **Batch 10**：`SheetTab.autoFilter` 持久化筛选区域；区域内表头单元格右侧显示 `sheet-filter-button`（已筛选列高亮），点击打开 `sheet-filter-dropdown`：升序/降序（复用排序端点）、唯一值多选（≤50 + 搜索）、文本筛选（包含/不包含/开头是/结尾是）、隐藏空值、清除筛选、关闭表头筛选；直接更新现有 `sheet.filter`（单表筛选）；活动筛选视图存在时提示先退出视图；受保护工作表排序按钮禁用并提示。**Batch 12：下拉新增「筛选条件」列表（列名 + 摘要 + 删除）、AND/OR 切换、「添加到筛选」（保留其它列条件只替换本列）、「清除全部」；多列时所有带条件的表头按钮同时高亮** |
| 筛选视图 | 最多 30 个命名筛选视图/表；应用视图 = 视图级筛选（**不改 `sheet.filter`**），横幅显示当前视图并可一键退出恢复；支持另存为、重命名、删除、切换；**Batch 12：视图内筛选同样支持多列 conditions + logic（创建/更新/应用/退出全链路）**；HTTP CRUD + `sheets_filter_view` 工具 |
| 隐藏行列 / 分组 | `hiddenRows` / `hiddenCols` + 行/列分组（≤100 组）；分组表头显示 +/− 折叠按钮，折叠时隐藏组内成员；行列增删时索引与分组区间一起平移；XLSX 导出 `hidden` / `outlineLevel` |
| 自动填充 | 填充柄识别数字等差、日期（天/工作日/月）、中文星期/月份循环、文本后缀数字（"项目1"→"项目2"，保留前导零），无规律时循环复制；公式仍走相对引用重写 |
| 数据验证 | `list` 下拉列表、`number` 数值范围、`textLength` 文本长度；编辑提交即时拦截并提示；列表类型单元格带下拉箭头；**写入 XLSX** |
| 单元格备注 | 每格最多 2000 字；API/UI/Agent 三套入口；单元格右上角三角标记、悬停/点击查看；**写入 XLSX 批注** |
| 单元格/区域评论 | **Batch 6**：`office_sheet_comments` 独立表（不写工作簿 JSON、不推进 revision）；根评论 + 回复线程、解决/重新打开、级联删除；`ref` 支持 A1 / A1:C3（归一化 `$`/小写/表前缀，锚定单元格引用，筛选隐藏行列不漂移）；每张工作表 ≤200 条（含回复）、正文 ≤4000 字；HTTP CRUD + `sheets_comment` 工具 + 工具栏「评论」/「评论列表」+ 右键「评论…」+ 评论面板（按 ref 分组、定位闪烁、未解决徽标）；评论是独立标注，不受工作表保护拦截；删除工作表/彻底删除工作簿级联清理；**Batch 13：评论/回复图片附件（`attachments_json` 可空列）——≤4 张、单张 ≤5MB、png/jpeg/webp/gif，URL 仅 `/api/office/files/…`（data URL 由服务端落盘），评论面板可多选上传/缩略图/删除/大图预览，旧评论兼容** |
| 数据透视表 | 数据源首行表头；行字段 1-3 / 列字段 0-2 / 值字段 1-6（求和/计数/平均值/最小值/最大值）、最多 5 个过滤条件；**Batch 4：计算字段 ≤10 个**（按「行/列聚合后的值」做 `+ - * / ( )` 四则运算，作为额外值列输出，支持引用值字段来源/别名与行/列字段的数值来源、`SUM(字段)` 包装）；行/列/总计与总计行；行/列键自然排序（数字优先、文本按 Unicode、空白最后）；定义随工作簿持久化、预览实时计算、结果 CSV 导出（含计算字段列）；每表 ≤20 个；**Batch 11：XLSX 导出写成 Excel 原生透视表（每表新工作表 + pivotCacheDefinition/Records/pivotTable，`refreshOnLoad=1`；计算字段/超 10 个/超 5000 行缓存给中文 warnings）**；**Batch 13：`fieldOptions`（≤20 个行/列字段）——排序 asc/desc（按首个值字段聚合值，中文自然排序兜底）、值筛选（≤100 个显示值）、Top N（1–100，按首个值字段聚合值）；`POST /pivot-tables/:pid/refresh` 只读重算返回 `refreshedAt`，面板显示最后刷新时间与结果行数** |
| 表格操作 | 合并/取消合并（只保留左上角）、插入/删除行列（值、公式引用、合并区域、行高列宽、图表、条件格式、验证、筛选一起平移）、排序、清除内容/格式、查找替换 |
| 视图 | 虚拟滚动（可见窗口渲染，3000 行顺畅）、名称框、公式栏、区域选择/拖拽/Shift 扩选、键盘导航、TSV 复制粘贴、填充柄（自动序列）、右键菜单（含迷你图/隐藏/分组）、列宽行高拖拽与双击自适应、冻结行列渲染、合并单元格渲染、条件样式/数据条/色阶/图标渲染、迷你图渲染、隐藏行列与分组折叠按钮、数据验证下拉、备注标记、溢出文本省略 + tooltip |
| 图表 | **15 种类型**：条形图（横向 `bar`）、柱状图（`column`）、折线、面积、饼图、散点、雷达、组合图（柱+线）、**漏斗图 `funnel`（按值递减宽度）、仪表盘 `gauge`（半圆刻度 + 指针）、树状图 `treemap`（按值切分矩形面积）、气泡图 `bubble`（3 列 X/Y/大小，半径按大小开方缩放）、瀑布图 `waterfall`（首值起点 + 正负增减累加 + 合计柱）、子弹图 `bullet`（实际条 + 目标标记）、热力图 `heatmap`（二维矩阵按值着色，`colorScale` 可配 2/3 色）**；支持标题 / 图例 / 数据标签 / 自定义配色 / 轴标题 / 堆叠，SVG 自绘、浮于网格；**Batch 7：图表下方数据表（分类 + 各系列值，紧凑 SVG 表格）+ 趋势线（线性最小二乘虚线 / 移动平均 2–20 期折线 + 图例项，可配颜色）**；点击图表打开 `sheets-chart-editor` 编辑面板（改类型/区域/标题/颜色/图例/数据标签/轴标题/堆叠/数据表/趋势线/热力色阶），可删除；`sheets_add_chart` / `sheets_update_chart` 工具支持 `showDataTable` / `trendline` / `colorScale`；**Batch 8：XLSX 导出写成 Excel 原生图表（`c:barChart`/`c:lineChart`/`c:areaChart`/`c:pieChart`/`c:scatterChart`/`c:radarChart`，combo 同 plotArea 组合），数据引用为单元格区域可直接在 Excel 刷新；Batch 9：气泡图写原生 `c:bubbleChart`（`c:xVal`/`c:yVal`/`c:bubbleSize` 三个区域引用），瀑布/子弹/热力图降级为柱/条并给中文 warnings** |
| 表格 AI 助手 | **Batch 7**：接 Heron 已配置模型（`getModels` / `resolveModel`，未配置 → 400 `ai_unavailable` 中文提示）；`POST /api/office/sheets/:id/ai` + 工具栏「✨ AI」面板（`sheets-ai-toggle` / `sheets-ai`）；**Batch 10 起 5 个动作**：数据摘要 summarize / 解释公式 explainFormula / 生成公式 suggestFormula / 清洗建议 cleanData / **图表推荐 suggestChart（结构化 `{type,title,range,xAxis,yAxis}`，无模型或 AI 失败自动回退确定性规则，HTTP 200）**；区域矩阵 ≤500 行 × 20 列（超出截断并说明）、输入 ≤20k 字符、temperature 0.2、30s 超时；AI 建议类动作**只读**：不写工作簿、不推进 revision；结果 Markdown 预览 + 复制 + 「生成公式」可插入当前单元格 |
| AI 执行动作 | **Batch 10**：面板新增「执行清洗」（`sheets-ai-clean-execute`）与「生成图表」（`sheets-ai-chart`）。清洗走 `POST /:id/clean`（确定性规则、不调用模型、写工作簿带 expectedRevision/保护校验，返回 `cellsChanged/operations/preview/revision`，前端可一键撤销；>200 条变更提示用版本恢复）；生成图表先调 `/ai action=suggestChart` 再调用既有 `POST /:id/charts`，报告 AI/规则来源；Agent 工具 `sheets_clean` |
| 打印 | **Batch 16：打印设置** —— `SheetTab.printSetup`（打印区域 / 顶端标题行 1–20 / 左端标题列 1–10 / 页边距 常规·窄·宽 / 纸张 A4·Letter·A3 / 方向 / 缩放 fit 或 50–200% / 主题 彩色·灰阶·深色 / 网格线·行列标题·页码开关）；工具栏「打印」打开打印面板（`sheet-print-panel`），「打印预览」调用 `GET /:id/print?sheetId=` 展示多页缩略图（当前页高亮、页码、键盘 ←/→/PageUp/PageDown/Home/End 翻页），「打印」保存设置后调用 `window.print()`；`@media print` 每页一张表、分页符、顶端标题行/左端标题列重复、空网格线开关、灰阶过滤、深色主题白底深字；打印对话框可「另存为 PDF」。旧版本仍是整张表 A4 横向单页打印（设置缺省时行为接近） |
| 管理 | 收藏、云空间文件夹（共享 `office_folders`）、回收站（恢复 / 彻底删除）、复制、列表搜索、四种新建模板（空白 / 预算 / 项目管理 / 数据透视素材） |
| 导入导出 | 导出 XLSX（保留公式缓存值、样式、合并、冻结、宽高、**自定义数字格式 numberFormat**、条件格式（值比较/文本/重复值/**数据条（Batch 9：方向/边框/负值色写入 x14 扩展）/色阶/7 种图标集/排名（Batch 9：百分比）/自定义公式**）、数据验证、备注批注、隐藏行列与分组大纲、**浮动图片**、**原生 Excel 图表（Batch 8：chart/drawing/rels/Content-Types 后处理，数据引用为单元格区域；Batch 9：气泡图原生 `c:bubbleChart`，瀑布/子弹/热力降级 + warning）**；迷你图/筛选视图/单元格图片、趋势线/数据表、图表降级与 50 个上限截断通过 `X-Export-Warnings` 响应头返回）、CSV/TSV（显示值 + UTF-8 BOM）、HTML（自包含可打印）、JSON（含计算值、条件格式/验证/备注/筛选/筛选视图/迷你图/隐藏行列/分组/图片/保护）；导入 CSV（自动识别 TSV）与 xlsxBase64；**Batch 4：XLSX 导入保真样式（字体/颜色/字号/对齐/换行/边框/数字格式）、列宽行高、合并、冻结窗格、工作表顺序与名称、公式原文，不支持的图表/图片/条件格式/数据验证返回中文 warnings**；**Batch 11：透视表导出为 Excel 原生透视表（新工作表承载，`refreshOnLoad=1`），计算字段/超限给中文 warnings** |
| 并发安全 | 乐观并发控制（Round 5）：每份工作簿有单调递增 `revision`，读取端点返回 `revision`；写请求可带 `expectedRevision`（body 或 `if-match` / `x-office-revision` 头），过期返回 **409 `revision_conflict`** 且**内容不落地**；不带 expected 的调用保持 LWW 但仍递增版本；前端自动保存冲突时自动重新拉取并提示「内容已在别处更新，已加载最新版本」，保存状态显示「已刷新」；Batch 2 的图片/保护/数据工具写操作同样支持 |
| Agent | 插件 `office_sheets`：43 个 `sheets_*` 工具，含中文说明、参数 Schema、risk 级别；高风险写工具支持可选 `expectedRevision`；工具规格 JSON 合计 **25982 字符（预算 32200）**（Batch 4 给 `sheets_pivot_table` 增加 `calculated`、图表类型扩到 11 种、`sheets_format_range` 支持自定义 `numberFormat`；Batch 5 新增 `sheets_sheet_copy`，并给 `sheets_protect` 增加 password/currentPassword/unlock、`sheets_update_sheet` 增加 hidden；**Batch 6 新增 `sheets_comment`**；**Batch 7 给 `sheets_add_chart` / `sheets_update_chart` 增加 `showDataTable` / `trendline`，不新增工具**；**Batch 8 不新增工具，只更新 `sheets_export` 说明（原生 Excel 图表）**；**Batch 9 不新增工具，图表枚举扩到 15 种并增加 `colorScale`，条件格式增加 `iconSet` 7 种/`thresholds`/`thresholdType`/`direction`/`barStyle`/`border`/`negativeColor`/`percent` 参数**；**Batch 10 新增 `sheets_clean`（确定性清洗），预算 28200 → 29800；Batch 11 更新 `sheets_export` 说明（XLSX 含原生 Excel 透视表），预算 29800 → 31000；Batch 12 新增 `sheets_ai_format`（条件格式建议批量应用）并给 `sheets_filter_view` 增加 `conditions`/`logic`，预算 31000 → 32200；Batch 13 给 `sheets_pivot_table` 增加 `fieldOptions` 与 `refresh` action、给 `sheets_comment` 增加 `attachments`，工具数不变，预算 32200（实测 25982）；Batch 14 给 `sheets_add_chart`/`sheets_update_chart` 的 `trendline` 增加 polynomial/exponential/logarithmic 与 order、给 `sheets_pivot_table` 增加 `expanded`，工具数仍 43，预算 32200（实测 25982）；Batch 16 给 `sheets_update_sheet` 增加 `printSetup`（打印区域/重复标题/页边距/纸张/方向/缩放/主题/网格线·行列标题·页码），工具数仍 43，实测 **27593 字符（预算 32200）**，阈值放宽到 **34400**）**） |

### 前端交互速查

| 操作 | 快捷键 / 方式 |
|---|---|
| 编辑单元格 | 双击 / `F2` / 直接输入字符；公式栏也可编辑 |
| 提交并下移 / 右移 | `Enter` / `Tab`（`Shift` 反向）；数据验证失败会拒绝提交并提示 |
| 取消编辑 | `Esc` |
| 移动选区 | 方向键；`Shift + 方向键` 扩选 |
| 全选 | `Ctrl/⌘ + A` |
| 复制 / 剪切 / 粘贴 | `Ctrl/⌘ + C / X / V`（TSV，可跨应用粘贴）；表格内部复制粘贴会自动按偏移重写公式引用，外部粘贴保持原样 |
| 右键菜单 | 单元格上右键：复制 / 粘贴 / 备注… / 清除备注 |
| 填充柄 | 拖拽选区右下角小方块：数字等差 / 日期（天/工作日/月）/ 中文星期月份 / 文本后缀数字自动续写，无规律或含公式时循环填充（公式按相对引用重写；跨冻结区域同样可用） |
| 清空选中内容 | `Delete` / `Backspace` |
| 撤销 / 重做 | `Ctrl/⌘ + Z` / `Ctrl/⌘ + Shift + Z`（或 `Ctrl/⌘ + Y`） |
| 加粗 / 斜体 / 下划线 | `Ctrl/⌘ + B / I / U` |
| 查找替换 | `Ctrl/⌘ + F`；`Enter` 下一个，`Shift + Enter` 上一个，`Esc` 关闭 |
| 条件格式 | 工具栏「条件格式」→ 选类型（值比较/文本/重复值/数据条/色阶/图标集/排名/自定义公式）与参数/样式 → 添加；面板内可删除已有规则，网格即时预览 |
| 迷你图 | 工具栏「迷你图」或单元格右键「插入迷你图…」→ 填宿主单元格与数据源（本表单行/单列）→ 保存；右键「删除迷你图」可移除 |
| 插入图片 | 工具栏「📷 图片」→ 选「单元格图片 / 浮动图片」→ 填 URL 或选择本地文件（自动上传）→ 插入；单元格图片点击可放大预览，浮动图片可拖动/右下角缩放/右上角 ✕ 删除 |
| 表格 AI 助手 | 工具栏「✨ AI」→ 选区域与动作（数据摘要/解释公式/生成公式/清洗建议）→ 结果预览/复制；「生成公式」可插入当前单元格；**Batch 10：「执行清洗」按确定性规则写回并展示前后预览（可撤销/用版本恢复）；「生成图表」AI 推荐一键创建图表（无模型时确定性推荐）** |
| 图表编辑 | 点击（或双击）图表打开编辑面板：改类型/数据区域/标题/颜色/图例/数据标签/轴标题/堆叠，保存即更新；面板内可删除图表 |
| 数据工具 | 工具栏「数据」菜单 → 分列…（选分隔符/自定义分隔符/输出位置，带前 5 行预览）或删除重复项…（选区域与依据列，带保留/删除行数预览）；复制后同菜单「选择性粘贴：仅值 / 仅格式 / 仅公式 / 转置」 |
| 工作表保护 | 工具栏「🔒 保护」→ 选结构保护或区域保护（填可编辑区域）→ 可设置 4–64 字密码（`sheet-protect-password`）→ 保存；保护后区域外单元格显示斜纹只读、尝试编辑会被拒绝；顶部横幅可一键解除保护；**设置密码后**编辑会弹出解锁对话框（`sheets-unlock-dialog`），输入密码后 10 分钟会话内可编辑 |
| 表格格式 | 选中区域（单格时自动扩为已用区域）→ 工具栏「表格格式」→ 选蓝/绿/橙/灰/深色预设即套用（表头底色+加粗、隔行底色、边框）；同菜单「移除选区表格格式」恢复普通单元格样式 |
| 历史版本 | 工具栏「版本」→ 面板列出自动/手动快照（时间、标签、行列与单元格统计）；「手动存版」可打标签；「预览」查看快照内容矩阵；「恢复」先确认，当前内容自动备份为「恢复前备份」后回滚 |
| 公式校验 | 工具栏「公式校验」→ 面板「运行校验」列出问题（类型/单元格/公式/原因），点击问题跳转并选中对应单元格；无问题时显示「✅ 公式校验通过」 |
| 数据验证 | 工具栏「数据验证」→ 选类型/参数 → 添加；列表类型单元格右侧出现下拉箭头 |
| 单元格备注 | 工具栏「备注」或单元格右键「备注…」；保存后单元格右上角出现橙色三角，悬停显示全文、点击可编辑 |
| 评论 | 选中单元格/区域后点工具栏「💬 评论」（`sheet-comment-add`）或右键「评论…」，在弹层（`sheet-comment-dialog`）里输入并发表；评论以红色三角指示器 `sheet-comment-indicator` 显示在区域右上角单元格，未解决数显示为徽标（点击打开评论面板）；**Batch 13：输入区「🖼 图片」按钮可多选上传图片附件（≤4 张、单张 ≤5MB），发表/回复都支持，评论列表缩略图点击可看大图（Esc 关闭）** |
| 评论面板 | 工具栏「评论列表」（`sheets-comments`）打开评论面板 `sheet-comments-panel`：按单元格/区域分组列出线程（作者/时间/正文/回复），可回复、解决/重新打开、删除线程；点击区域标签定位并闪烁高亮对应单元格/区域；切换工作表自动按 tab 过滤 |
| 筛选 | 工具栏「筛选」→ 选列与候选值 / 隐藏空值 → 应用；横幅显示隐藏行数，可一键清除；**Batch 10：面板顶部「表头筛选按钮」区可显示/关闭区域内的 ▾ 自动筛选下拉** |
| 表头筛选按钮 | 启用筛选区域后，区域表头行各列右侧出现 ▾ 按钮：点击打开下拉 → 升序/降序、按值多选（搜索/全选）、文本筛选（包含/不包含/开头是/结尾是）、隐藏空值、清除筛选/关闭表头筛选；已筛选列按钮高亮；活动筛选视图存在时先退出视图再操作 |
| 筛选视图 | 筛选面板顶部选择/应用已有视图；填写名称 →「另存为视图」并自动应用；活动视图可重命名 / 删除 / 退出（退出后恢复工作表原筛选） |
| 隐藏行列 / 分组 | 单元格右键「隐藏本行 / 隐藏本列」；「取消隐藏行/列」恢复；选中多行/多列后右键「组合选中行/列」，行号/列头出现 +/− 折叠按钮，点击折叠/展开 |
| 数据透视表 | 工具栏「透视表」→ 选数据源工作表与区域（默认当前已用区域）→「读取表头」→ 点表头旁「行 / 列 / 值」或手动输入 → 创建；左侧列表可预览 / 编辑 / 导出 CSV / 删除；**Batch 13：表单「字段设置」区可为行/列字段选排序、多选值筛选、填 Top N（1–100）；预览区「刷新」按钮重新计算并显示「最后刷新时间 · 结果行数」，顶部摘要显示排序/Top N/筛选设置** |
| 打印 / 另存 PDF | 工具栏「打印」或 `Ctrl/⌘ + P`；浏览器打印对话框选择「另存为 PDF」即可 |
| 立即保存 | 自动保存（600ms 防抖）；`Ctrl/⌘ + S` 立刻保存 |
| 调整列宽 / 行高 | 拖拽列头/行号边缘；双击列头边缘自适应宽度 |
| 工作表 | 底部 `＋` 新增；双击 tab 重命名；右键菜单（**复制工作表 / 隐藏工作表 / 显示隐藏工作表…** / 重命名/冻结/删除）；标签栏右侧「隐藏表」按钮打开隐藏工作表管理（`sheets-hidden-sheets`） |
| 关闭面板 | `Esc` |

## 2. 目录与模块

```
server/apps/sheets/
  model.ts     工作簿模型、区域语法解析（A1/A1:D20/$A$1/A:A/1:5/Sheet1!A1:B2）、
               归一化与上限保护、单元格位移、样式合并、单元格备注规范化、
               条件格式（8 种规则；**Batch 9：7 种图标集 + 缺省/自定义阈值、数据条方向/样式/
               边框/负值色、排名百分比**）/数据验证/筛选的规范化与样式白名单、迷你图/筛选视图/
               隐藏行列/分组折叠规范化、数据透视表定义规范化、**单元格图片/浮动图片/工作表保护
               的规范化与保护判定**、**套用表格格式区域规范化（≤20、去重叠）与命中检测**、
               图表扩展字段（**Batch 9：15 种类型** + 图例/数据标签/配色/轴标题/堆叠 +
               **Batch 7 数据表 `showDataTable` / 趋势线 `trendline`（linear/movingAverage，周期 2–20、颜色白名单）** +
               **Batch 9 热力色阶 `colorScale`（2/3 色）**）、
               **Batch 14：趋势线类型扩展 `polynomial`（order 2–3）/`exponential`/`logarithmic` 归一化、
               行层级展开路径 `PivotTableDef.expanded` 归一化（≤200 个、单路径 ≤600 字、单行字段丢弃）**、
               数据透视表计算字段规范化（≤10、label 去重、公式去 = / ≤200 字）、可搜索摘要；
               **Batch 13：透视字段高级设置 `fieldOptions` 归一化（≤20 个行/列字段、sort
               asc/desc/none、filter 去重 ≤100、topN 1–100）与评论图片附件纯函数
               （URL 白名单 / data URL 解析 / MIME+size 校验 / attachments_json 容错解析）**；
               **Batch 10：筛选文本条件 `filter.text {operator,value}` 与表头筛选区域 `autoFilter` 的归一化**；
               **Batch 12：多列筛选条件 `filter.conditions`（≤10）与 `logic` 的归一化、读取时
               `sheetFilterConditions()` 归一化（旧单列兼容）、筛选引擎 `sheetFilterHiddenRows()`
               纯函数、`describeSheetFilter()` 中文摘要、条件格式建议 `normalizeConditionalFormatSuggestion()`**；
               **Batch 16：打印设置 `PrintSetup` / `SheetTab.printSetup` 归一化
               `normalizePrintSetup(raw, sheet)`（区域必须是本表矩形、titles ≤20 行 / ≤10 列、
               缩放 `normalizePrintScale` fit 或 50–200 裁剪、页边距/纸张/方向/主题白名单、
               网格线/行列标题/页码布尔；空对象返回 undefined = 默认设置，旧表完全兼容）**
  clean.ts     **Batch 10：确定性数据清洗纯函数**——不可见字符/全角转半角/首尾空格/连续空格/
               空字符串置空/数字文本（含千分位；可选百分比转小数）/文本日期统一 YYYY-MM-DD；
               公式、错误值、spill 与非文本跳过；输出 `{cellsChanged, operations[], preview, changes}`
  ai.ts        **Batch 7：表格 AI 助手**——惰性加载 `pi.js` / `providers.js`（避免 connectors↔registry
               循环）、解析 Heron 已配置模型、动作系统/用户提示词构造、区域矩阵归一化
               （≤500 行 × 20 列截断并说明）、输出清洗（去围栏/寒暄）、从结果提取公式；
               temperature 0.2 / 30s 超时 / 输入输出 ≤20k 字符；可注入 runner 供测试（不触网）；
               **Batch 10：`suggestChart` 图表推荐（JSON 解析容错 + 中文类型名 + 确定性规则回退
               `recommendChartFromMatrix`，返回结构化 `{type,title,range,xAxis,yAxis,source}`）**；
               **Batch 12：`suggestConditionalFormat` 条件格式建议（JSON 容错解析
               `parseSuggestedConditionalFormatsOutput`、确定性回退
               `recommendConditionalFormatsFromMatrix`、结构化 `{rules:[{range,rule,reason}]}`）**；
               建议类动作**只读：不写数据库、不推进 revision**
  formula.ts   公式引擎：tokenizer + 递归下降 parser + AST + 依赖求值/循环检测、
               **116 个函数**（Batch 3 新增查找/日期/文本/数学/逻辑 32 个：LOOKUP/XMATCH/
               DATEDIF/DAYS/WEEKNUM/DATEVALUE/TIME/NETWORKDAYS/WORKDAY/TEXTBEFORE/TEXTAFTER…；
               **Batch 5 新增动态数组 UNIQUE/SORT/FILTER/SEQUENCE + spill 索引/元素级区域运算**）、
               语法诊断（校验面板用）、数字格式输出、行列增删时的公式引用平移（区间插入扩张/
               删除收缩/#REF!、整列、跨表、命名区域）、复制/填充/条件格式公式的相对平移
  validate.ts   公式校验引擎：扫描所有非空公式，检查语法错误/未知函数/不存在的工作表/
                求值错误值（#REF!/#DIV/0!/#VALUE!/#N/A/#NUM!/#CIRC!/#SPILL!），返回中文问题清单
  pivot.ts     数据透视表纯计算引擎：读取数据源（公式现算/空值/错误值）、过滤、
               行分组/列展开、5 种聚合、行/列/总计、自然排序、结果 CSV；
               **Batch 4：计算字段（递归下降解析 + - * / ( ) / 数字 / 字段名 / SUM(字段)，
               按聚合值计算，额外值列 + 行/列/总计；错误公式抛中文 PivotError）**；
               **Batch 13：字段高级设置——值筛选（明细行显示值命中，空白用 «(空白)»）、
               Top N（按首个值字段聚合值降序取前 N，行/列字段都生效，多个取交集）、
               行/列字段排序（sort=asc/desc 按同一聚合值排序，无聚合值排最后；缺省按
               显示值自然排序，中文数字段优先），与计算字段/过滤条件组合；全被过滤时给 warning**；
               **Batch 14：行层级 `hierarchy`（先序父级节点 / 路径 / parentPath / leafCount /
               collapsible / expanded / visible / 父级聚合 cells+rowTotals+计算字段）、
               `expanded` 过滤（缺省全展开、[] 全折叠；可见叶子行只返回祖先全展开的行）、
               `pivotHierarchyPath()` / `pivotDisplayEntries()` 纯函数（预览/CSV 共用显示序列）**
  service.ts   工作簿 CRUD、区域读写、格式、行列增删（含视图区域/表格区域/图片锚点平移）、合并、排序、
               清除、查找替换、条件格式 CRUD（含自定义公式逐格求值命中；**Batch 9：图标集/
               数据条增强/排名百分比的参数归一化、平铺局部更新、中文摘要**）、数据验证 CRUD +
               校验、单元格备注 CRUD、筛选保存、筛选视图 CRUD/应用/退出、迷你图 CRUD、
               隐藏行列/分组 PATCH、工作表 tab（含 protection/tableRanges）、图表 CRUD/列表、
               **图片 CRUD（单元格/浮动）**、**工作表保护设置/解除/状态与所有写入口校验
               （含整本 content PATCH 的逐格差异校验）**、**分列/删除重复项 transform**、
               **历史版本：office_sheet_versions 幂等建表 + 自动快照策略（首存/≥5 分钟/显著变化，
               ≤50 条裁剪）+ 手动存版/预览/恢复（恢复前备份）**、
               **Batch 5：工作表复制（深拷贝 + 子元素 id 重映射 + 透视表源重映射）、隐藏/显示、
               保护密码 scrypt 哈希 + 解锁 token/会话窗口（10 分钟）**、
               **Batch 6：评论线程（office_sheet_comments 幂等建表 + 索引、ref 归一化与坐标解析、
               根评论/回复 CRUD、仅根评论可解决、级联删除、删除工作表/彻底删除工作簿级联清理；
               评论独立于工作簿 JSON 与 revision，写请求仍校验 expectedRevision 与保护状态）**、
               数据透视表 CRUD/预览/CSV、回收站、复制、导入建表、检索与统计；每个写操作在
               同一事务里校验 expectedRevision、写入内容并 revision +1（共享 `server/apps/revision.ts`）；
               **Batch 13：`previewPivotTable` 返回 `refreshedAt` / `fieldOptions` / `revision`，
               新增 `refreshPivotTable`（只读重算，expectedRevision 过期 → 409，不写库）；
               `office_sheet_comments.attachments_json` 幂等 ALTER 迁移 + 评论附件规范化
               （`normalizeSheetCommentAttachments`：≤4 张 / 单张 ≤5MB / MIME 白名单 /
               `/api/office/files/…` 或 data URL 落盘，400 `bad_comment_attachment`）**；
               **Batch 14：图表趋势线新类型（polynomial/exponential/logarithmic + order）校验与
               `updateChart` 的 expanded 局部更新（null 清除、[] 全折叠、数组整体替换；先归一化再校验），
               `previewPivotTable` 矩阵返回 `hierarchy` / `meta.visibleRows`**；
               **Batch 7：`readRangeForAi`（读 AI 分析区域，缺省已用区域，返回真实行列数用于截断提示，
               只读不推进 revision）**；
               **Batch 10：`cleanRangeOp`（确定性清洗写操作：range 保护校验 + expectedRevision，
               无变更不写库；返回变更/操作汇总/逐格 preview）+ `updateTab` 的 `autoFilter` 与
               文本条件筛选**；
               **Batch 12：`readRange` 服务端多列筛选引擎（`filterHiddenRows`/`filterConditionCount`）、
               行/列增删时多条件列平移、`applyConditionalFormatSuggestions`（条件格式建议批量应用：
               ≤10 条、规则/区域校验、非法跳过、保护校验、expectedRevision、一次 revision+1）**；
               **Batch 16：`updateTab` 支持 `printSetup`（PATCH 严格校验：非法区域 → 400
               `invalid_range`、非法枚举/缩放/布尔 → 400 `bad_request`；null 清除；视图级设置不受
               结构保护拦截但遵守 expectedRevision）、只读 `getPrintPreview(db, id, sheetRef)`
               返回 `buildPrintPages` 分页结果 + revision、`sheetSummary` 透出 printSetup**
  print.ts     **Batch 16：打印设置与分页预览纯函数（不依赖数据库 / Express）**——
               `buildPrintPages(workbook, sheet, printSetup)`：解析打印区域（缺省 = 已用区域，
               上限 2000 行 × 200 列）、重复标题（顶端标题行 / 左端标题列）、按纸张
               （A4 210×297 / Letter 215.9×279.4 / A3 297×420 mm）、方向、页边距
               （常规 19/17.8、窄 6.4、宽 25.4 mm）与缩放百分比估算每页行列数
               （默认列宽 26.46mm、行高 6.88mm；fit 按页宽缩放到 50–100%），输出
               `pages[]`（pageIndex / rowStart-rowEnd / colStart-colEnd / range /
               titleRows / titleCols / headerRange / pageLabel「第 n / N 页」）、
               rowPages × colPages = pageCount（≤200 页，超出截断 + warning）、
               effective 纸张/方向/缩放/主题/三个开关，以及中文 warnings；
               `resolvePrintArea` / `printColumnLabels` / `printRowNumbers` 辅助导出；
               与 `GET /:id/print?sheetId=`、前端打印面板共用同一套口径
  export.ts    XLSX / CSV / TSV / HTML / JSON 导出（XLSX 写条件格式（含数据条/色阶/图标集/
               排名/自定义公式；**Batch 9：7 种图标集与阈值口径、数据条方向/边框/负值色写入
               x14 扩展、排名 percent**）、数据验证、批注、隐藏行列与分组大纲、**浮动图片（exceljs
               addImage：data URL 直接写，本地上传图片经 resolveImage 解析）**、
               **套用表格格式（表头底色/加粗、隔行底色、边框）**、**自定义数字格式 numFmt**、
               **Batch 5：动态数组 spill 溢出值（范围内扩边界 + 写 XLSX 值/数字格式）、
               隐藏工作表写 XLSX `state=hidden`、JSON values 带 spilled/spillHost**，
               warnings：迷你图、筛选/筛选视图、单元格图片、图表降级/趋势线/数据表；
               **Batch 8：exceljs 产出 buffer 后调用 `xlsx-charts.ts#postProcessXlsxCharts`
               写原生 Excel 图表，失败自动回退原 buffer**；
               **Batch 11：再调用 `xlsx-pivots.ts#postProcessXlsxPivots` 写 Excel 原生透视表
               （每表新工作表 + pivotCacheDefinition/Records/pivotTable），失败回退 + warning**；
               CSV 导入入口在本文件 re-export（实现见 import.ts）
  xlsx-charts.ts
               **Batch 8：原生 XLSX 图表写入（零依赖 ZIP 后处理）**——`openXlsxZip` /
               `writeXlsxZip`（stored/deflate、CRC32、中央目录重写，未修改条目逐字节保留）、
               `postProcessXlsxCharts(buffer, workbook)`：用 workbook.xml + rels 定位工作表，
               逐图表生成 `xl/charts/chartN.xml`（chartSpace/plotArea/系列名/分类/值、标题/图例/
               数据标签/轴标题/颜色，cat+val 用单元格区域引用并带 numCache）、按像素位置生成
               `xl/drawings/drawingN.xml` 的 `xdr:twoCellAnchor`（默认列宽 100px / 行高 26px，
               支持自定义宽高；与 exceljs 图片 drawing 合并，不写第二个 drawing）、补
               sheet/drawing rels 与 `[Content_Types].xml` override；类型映射与降级、≤50 图表上限、
               趋势线/数据表 warning、异常回退；不依赖数据库/Express，便于单测；
               **Batch 14：趋势线 warning 的类型标签扩到多项式/指数/对数（仍提示可在 Excel
               右键添加原生趋势线）**；
               **Batch 9：气泡图原生 `c:bubbleChart`（`c:xVal`/`c:yVal`/`c:bubbleSize` 三个区域引用 +
               numCache、首行表头判定、堆叠 warning），瀑布/子弹/热力分别降级为
               `c:barChart`(col)/`c:barChart`(bar)/`c:barChart`(col) 并给中文 warning**
  xlsx-zip.ts  **Batch 11：从 xlsx-charts.ts 抽出的共享 ZIP / OOXML 工具**——`openXlsxZip` /
               `writeXlsxZip`（stored/deflate、CRC32、中央目录重写，未修改条目逐字节保留）、
               `escapeXml`/`readRelationships`/`nextRelationshipId`/`resolvePart`/
               `relationshipsPartOf`/`readWorkbookSheetParts`/`insertBefore` /
               `relationshipsDocument`/`maxPartNumber`/`addContentTypeOverrides`；
               图表（Batch 8/9）与透视表（Batch 11）后处理共用，避免两份实现漂移
  xlsx-pivots.ts
               **Batch 11：原生 XLSX 透视表写入（零依赖 OOXML 后处理）**——
               `postProcessXlsxPivots(buffer, workbook)`：对 exceljs 产物逐透视表生成
               `xl/pivotCache/pivotCacheDefinitionN.xml`（worksheetSource ref/sheet、
               cacheFields 共享项、recordCount、`refreshOnLoad=1`）、
               `pivotCacheRecordsN.xml`（≤5000 行逐行记录：x/n/b/e/m）、
               `pivotTables/pivotTableN.xml`（location/pivotFields 轴与 items/rowFields/
               colFields(-2 数据轴)/rowItems（父级小计行）/colItems（小计列+grand）/
               pageFields（单值 item、多值 h=1）/dataFields（5 种聚合 subtotal）/样式）；
               新工作表 + worksheet/pivotTable/cacheDefinition/workbook 六类 rels、
               workbook `<pivotCaches>`、Content-Types override；≤10 个透视表、计算字段
               降级 warning、空源/字段冲突/列轴过大跳过、异常回退、无透视表字节级一致；
               **Batch 14：带 `expanded`（行层级折叠）的透视表按全部展开写入并给中文 warning**
  import.ts    Batch 4：CSV / XLSX 导入实现——exceljs 读取样式（字体/颜色/字号/对齐/换行/边框）、
               数字格式（numFmt → numberFormat，含自定义格式串 / 会计格式清洗）、列宽行高、
               合并单元格、冻结窗格、工作表顺序与名称、公式原文；不支持的图表/图片/条件格式/
               数据验证写入 `ImportedSheet.warnings`（中文，HTTP 与 Agent 工具透出）
  routes.ts    /api/office/sheets 全部 HTTP 端点（中文错误、RFC5987 下载文件名、
               X-Export-Warnings 响应头、迷你图/筛选视图端点、数据透视表端点、
               **图片/transform 端点、保护校验 403 protected、unlockProtection、
               历史版本端点、公式校验端点、revision 冲突 409、
               Batch 5：`POST /tabs/:sheetId/copy`、`POST /tabs/:sheetId/unlock`、
               `GET /tabs/:sheetId/protection`、`X-Sheet-Unlock` 头中间件**、
               **Batch 6：`GET/POST /:id/comments`、`PATCH/DELETE /:id/comments/:commentId`
               （tab/ref/unresolved 过滤、回复、解决、级联删除，评论写不推进 revision）**、
               **Batch 7：`POST /:id/ai`（AI 助手，只读；未配置模型 400 ai_unavailable，
               非法 action/区域/公式 400，上游失败/超时 502）**；
               **Batch 10：`POST /:id/clean`（确定性清洗写端点）、`/ai action=suggestChart`
               返回结构化图表推荐（未配置模型/解析失败回退确定性推荐仍 200）、
               `PATCH /tabs/:sheetId {autoFilter}` 表头筛选区域**；
               **Batch 12：`/ai action=suggestConditionalFormat` 返回结构化条件格式建议
               （含已有条件格式上下文；无模型/失败回退确定性建议仍 200）、
               `POST /:id/sheets/:sheetId/conditional-formats/apply`（批量应用建议，≤10 条）**、
               **Batch 13：`POST /:id/pivot-tables/:pid/refresh`（只读重算，返回 preview +
               refreshedAt，可带 expectedRevision 过期 409）、评论 POST 透传 store 以支持
               data URL 附件落盘**；
               **Batch 16：`PATCH /:id/tabs/:sheetId {printSetup}` 写打印设置（revision +1、
               expectedRevision / 409、非法值 400）、`GET /:id/print?sheetId=` 只读分页预览
               （sheetId 也可用 `?sheet=` 或省略取第一张表）**）
  tools.ts     43 个 sheets_* Agent 工具（精简 spec，进入每次 prompt，实测 25982 字符；
               Batch 4 扩展 `sheets_pivot_table.calculated`、11 种图表类型、
               自定义 numberFormat 参数；**Batch 5 新增 `sheets_sheet_copy`（copy/hide/show）**，
               `sheets_protect` 支持 password/currentPassword/unlock，`sheets_update_sheet` 支持 hidden；
               **Batch 6 新增 `sheets_comment`（list/create/reply/resolve/delete）**；
               **Batch 7 给 `sheets_add_chart` / `sheets_update_chart` 增加 `showDataTable` 与
               `trendline {type, period, color}` 参数（不新增工具）**；
               **Batch 8 不新增工具，只把 `sheets_export` 说明更新为「XLSX 含原生 Excel 图表」**；
               **Batch 9 不新增工具：图表枚举 15 种 + `colorScale`，条件格式工具增加
               iconSet（7 种）/thresholds/thresholdType/direction/barStyle/border/negativeColor/percent**；
               **Batch 10 新增 `sheets_clean`（确定性清洗，写操作带 expectedRevision）**；
               **Batch 11 不新增工具，只把 `sheets_export` 说明更新为「XLSX 含原生 Excel
               图表与透视表」**；
               **Batch 12 新增 `sheets_ai_format`（条件格式建议批量应用，≤10 条、写操作带
               protection/expectedRevision），并给 `sheets_filter_view` 增加 `conditions`/`logic`**；
               **Batch 13 不新增工具：`sheets_pivot_table` 增加 `fieldOptions` 参数与
               `action=refresh`，`sheets_comment` 增加 `attachments`（图片 URL ≤4 张）**；
               **Batch 14 不新增工具：图表工具 `trendline` 增加 polynomial/exponential/
               logarithmic 与 `order`（2–3 阶），`sheets_pivot_table` 增加 `expanded`（≤200 路径）**；
               **Batch 15 不新增工具：`sheets_update_sheet` 增加 `outline`，查找/替换工具增加
               regex/range/caseSensitive/wholeCell/ref**；
               **Batch 16 不新增工具（仍 43 个）：`sheets_update_sheet` 增加 `printSetup`
               参数（打印区域 / 重复标题 rows+cols / 页边距 / 纸张 / 方向 / 缩放 / 主题 /
               网格线·行列标题·页码开关；null 清除），返回摘要含打印设置；工具数仍 **43**，
               spec 实测 **27593 字符（预算 32200）**，Batch 16 起测试阈值放宽到 **34400**；
               高风险写工具支持可选 expectedRevision，冲突返回中文 isError）
  manifest.ts  sheetsApp（OfficeApp 接口）+ office_sheets 插件清单
```

web/src/apps/office/sheets/
```
  index.tsx        导出 OfficeHome / OfficeEditor（套件外壳 lazy 加载）
  Home.tsx         列表页（视图、文件夹、搜索、模板新建、行操作；行操作写请求带 revision）
  Editor.tsx       编辑器外壳（保存引擎（revision 乐观并发与 409 冲突刷新）、撤销重做、查找替换、条件格式/验证/筛选/筛选视图面板、
                    迷你图、隐藏行列与分组、透视表、图表编辑面板（**Batch 4：11 种类型；Batch 9：15 种类型 +
                    热力图 `sheet-chart-colorscale` 色阶输入**）、备注对话框、打印区、标题/导出、
                    **图片对话框/分列/删除重复项/选择性粘贴/保护面板与保护拦截、
                    套用表格格式、历史版本面板（列表/手动存版/预览/恢复）、公式校验面板与问题定位**、
                    **Batch 5：工作表复制/隐藏/显示、隐藏工作表管理弹层、保护密码设置/清除、
                    密码解锁对话框（成功后重试编辑）**、
                    **Batch 6：评论线程状态与加载、新建评论弹层、评论面板（按 ref 分组、回复/解决/
                    删除、定位闪烁高亮）、工具栏/右键入口与未解决徽标**、
                    **Batch 7：表格 AI 助手面板（`sheets-ai`：四个动作、区域/公式/指令输入、
                    结果 Markdown 预览、复制、生成公式可插入当前单元格、loading/中文错误提示）**、
                    **Batch 10：AI 面板「执行清洗」（报告/预览/撤销）与「生成图表」按钮、
                    表头筛选下拉（`sheet-filter-dropdown`）与筛选区域启停、筛选面板「表头筛选按钮」区**、
                    **Batch 12：AI 面板「🎨 条件格式建议」预览（全部/逐条应用）与多列筛选面板
                    （条件列表/AND-OR/清除全部）**、
                    **Batch 13：评论/回复图片附件草稿（`CommentDraft.attachments`）、图片上传/删除、
                    评论面板传入 notify 与附件回复参数**、
                    **Batch 14：图表编辑面板趋势线类型扩到 6 种（无/线性/移动平均/多项式/指数/对数）、
                    多项式阶数下拉（`sheet-chart-trendline-order`）与趋势线中文提示
                    （`sheet-chart-trendline-hint`）；`chartTrendlineOf` 归一化 new 类型参数**、
                    **Batch 16：打印设置状态/草稿（`resolvePrintSetup`/`setPrintDraft`）、
                    `savePrintSetup`（PATCH `printSetup` + expectedRevision）、打开面板预取分页预览、
                    `previewPrint`（保存 + `getSheetPrintPreview`）、`printSheet`
                    （保存 → 等打印区按新设置渲染一帧 → `window.print()`）、Ctrl/⌘+P 打开面板 /
                    预览键盘翻页（←/→/PageUp/PageDown/Home/End，Shift 一次 5 页）、
                    分页打印区（每页重复标题行/标题列 + 行列标题 + 页码 + 主题/网格线 class +
                    动态 `@page` CSS）、切表关闭打印面板**）
  print.ts         **Batch 16：打印面板 / 打印预览前端纯逻辑（可单测，不依赖 React）**——
                    `resolvePrintSetup`/`compactPrintSetup`（默认值合并与稀疏落库）、
                    `normalizePrintScale`、纸张/页边距/方向/主题/缩放中文标签与
                    `printSetupSummary`/`printTitlesSummary`/`printAreaLabel`、
                    `printAreaFromSelection`、`parsePrintAreaInput`（空 = 整表、非法给中文错误）、
                    `printPageRows`/`printPageCols`/`printPageThumbnail`（缩略图 ≤8 行 × 6 列 +
                    moreRows/moreCols）、`nextPrintPageIndex`（键盘翻页）、
                    `buildPrintPageCss`（`@page { size: A4 landscape; margin: … }`）、
                    `printAreaClassNames`/`printAreaStyle`（主题 + 网格线/行列标题 class + 缩放变量）、
                    `printPreviewSummary`/`printPreviewWarnings`、`printSetupIsCustomised`、
                    `printScaleSelectValue`/`printScaleFromSelect`
  PrintPanel.tsx   **Batch 16：打印设置面板 + 分页打印预览**（`sheet-print-panel`）——
                    打印区域（整表 / 当前选区 / 自定义 range `sheet-print-area`）、
                    顶端标题行 `sheet-print-title-rows` / 左端标题列 `sheet-print-title-cols`、
                    页边距/纸张/方向/缩放（`sheet-print-margins` / `sheet-print-paper` /
                    `sheet-print-orientation` / `sheet-print-scale` + `sheet-print-scale-value`）、
                    主题 `sheet-print-theme`、网格线/行列标题/页码开关、重置/预览/打印按钮
                    （`sheet-print-reset` / `sheet-print-preview` / `sheet-print-run`）；
                    预览区多页缩略图（`sheet-print-thumbnails` / `sheet-print-thumbnail`，
                    当前页 `data-active` 高亮 + 页码 `sheet-print-page-label`）、上一页/下一页、
                    摘要与 warnings（`sheet-print-summary` / `sheet-print-error` /
                    `sheet-print-warnings`）、loading（`sheet-print-loading`）
  ai.ts            **Batch 7：表格 AI 助手前端纯逻辑**（`SHEETS_AI_ACTION_OPTIONS` 四动作、
                    `buildSheetAiRequest` 请求体收敛、`renderAiMarkdownHtml` 安全 Markdown 预览、
                    `extractSuggestedFormula` 从结果提取公式；**Batch 10：`suggestChart` 动作、
                    `SUGGESTED_CHART_TYPE_LABELS`、`buildSheetChartInput` 转图表创建请求**；
                    **Batch 12：`SUGGEST_CONDITIONAL_FORMAT_ACTION`、
                    `conditionalFormatRuleSummaryText`、`conditionalFormatStyleSummary`、
                    `buildConditionalFormatApplyRequest`**；可单测，不依赖 React）
  FilterDropdown.tsx
                   **Batch 10：表头筛选下拉**（升序/降序、唯一值 ≤50 + 搜索、文本筛选、
                    隐藏空值、应用/清除/关闭筛选区域、活动筛选视图提示、保护只读提示；
                    条件收敛复用 `utils.buildSheetFilter`，持久化由 Editor 的 PATCH filter 完成）；
                    **Batch 12：条件列表（列名+摘要+删除）、AND/OR 切换、「添加到筛选」保留其它列、
                    「清除全部」、多列按钮高亮（`sheet-filter-conditions` / `sheet-filter-logic` /
                    `sheet-filter-add` / `sheet-filter-clear-all` / `sheet-filter-remove-condition`）**
  Grid.tsx         虚拟滚动网格（四象限：列头/行号/主画布/冻结覆盖层、选区、编辑、拖拽、
                    填充柄、右键菜单、条件格式叠加渲染（数据条/色阶/图标）、迷你图渲染、
                    隐藏行列、分组折叠按钮、备注标记、数据验证下拉箭头与浮层、
                    **单元格图片渲染与预览、浮动图片拖拽/缩放/删除、只读高亮、点击图表打开编辑面板、
                    套用表格格式的表格样式叠加（表头底色/加粗、隔行底色、边框，`data-table`）、
                    Batch 5：spill 溢出单元格渲染（`data-spilled`/`data-spill-host`，只读+略淡）**、
                    **Batch 6：评论指示器（区域右上角红色三角 + 未解决数徽标，`sheet-comment-indicator`）、
                    定位闪烁高亮（`comment-flash`）、右键「评论…」**、
                    **Batch 9：7 种图标集字形（`data-icon-set`/`data-level`/`data-levels`）、
                    数据条方向/实心/边框（`sheet-databar` 的 `data-direction`/`data-solid`/`data-border`，
                    rtl 镜像到右侧）**）
  Toolbar.tsx      格式工具栏（字体、颜色、对齐、数字格式（**Batch 4：16 种预设 + 自定义格式输入**）、边框、行列、冻结、排序、筛选、
                    条件格式、迷你图、验证、透视表、备注、打印、**数据菜单、插入图片、保护、
                    表格格式菜单、版本、公式校验**…；**Batch 6：「💬 评论」`sheet-comment-add` /
                    「评论列表」`sheets-comments`**；**Batch 7：「✨ AI」`sheets-ai-toggle`**；
                    **Batch 16：「🖨 打印」`sheets-print` 打开打印设置面板（区域/标题/纸张/缩放/
                    主题 + 分页预览 + 浏览器打印）**）
  FormulaBar.tsx   名称框 + 公式栏
  SheetTabs.tsx    工作表标签 + 状态栏（保存状态、服务端 revision、求和/平均/计数）；
                   **Batch 5：隐藏表不进标签栏、右侧「隐藏表」管理入口（`sheets-hidden-menu`）**
  FindReplace.tsx  查找替换面板
  CommentsPanel.tsx **Batch 6**：单元格/区域评论面板（按 ref 分组、线程/回复、解决/删除、
                    刷新、定位闪烁）与新建评论弹层（`sheet-comments-panel` / `sheet-comment-dialog`）；
                    纯逻辑（分组/指示器/排序）在 utils.ts，HTTP 读写由 Editor 统一走 revision 路径；
                    **Batch 13：`CommentAttachmentPicker`（`sheet-comment-attach` 多选上传 →
                    `/api/office/uploads` → 缩略图/删除）、`CommentAttachmentsView`
                    （`sheet-comment-attachment` 缩略图）与 `CommentImageViewer`
                    （`sheet-comment-image-viewer`，Esc / 遮罩 / 关闭按钮），评论与回复都支持附件**
  ChartSvg.tsx     图表 SVG 渲染（**Batch 4：11 种类型（Batch 9 起共 15 种）**——条形/柱状/折线/面积/饼/散点/雷达/组合 +
                   漏斗（按值递减梯形）/仪表盘（半圆刻度 + 指针）/树状（按值切分矩形）；
                   标题/图例/数据标签/配色/轴标题/堆叠；**Batch 7：下方数据表（`chart-data-table`，
                   标签 + 各系列值，紧凑 SVG 表格，最多 6 行 + 截断标记）与趋势线
                   （线性最小二乘虚线 / 移动平均折线，虚线图例项 `sh-chart-trendline`；
                   饼图/雷达/漏斗/仪表盘/树状不绘制趋势线，散点图只绘制线性趋势线）**；
                   **Batch 14：趋势线改用 `fitTrendline` 拟合（多项式 2–3 阶曲线 / 指数 / 对数，
                   曲线采样 33 点；散点图也支持新类型）；图右上角提示 R²
                   （`chart-trendline-r2`）与「数据不足/退化已退回线性」中文 warning
                   （`chart-trendline-warning`，`.sh-chart-trendline-note`）**；
                   **Batch 9：气泡（`chart-bubble`，半径按大小开方）/瀑布（`chart-waterfall`，
                   正负增减配色 + 合计柱）/子弹（`chart-bullet` + `chart-bullet-actual`/`chart-bullet-target`）/
                   热力（`chart-heatmap` + `chart-heatmap-cell`，矩阵色阶）**）
  PivotPanel.tsx   数据透视表面板（已有列表、创建/编辑表单、字段候选、**Batch 4 计算字段增删改**、结果预览（额外计算列）、CSV 导出）；
                    **Batch 13：字段设置区（行/列字段排序下拉 `sheets-pivot-field-sort`、
                    值筛选多选 `sheets-pivot-field-filter`、Top N `sheets-pivot-field-topn`）、
                    预览「刷新」按钮（`sheets-pivot-refresh` → `POST .../refresh`）显示最后刷新
                    时间（`sheets-pivot-refreshed-at`）与结果行数、排序/TopN 摘要
                    `sheets-pivot-field-options-summary`、中文错误提示**；
                    **Batch 14：多行字段行层级预览——父级聚合行（`sheet-pivot-group-row`）+
                    缩进叶子行、行头「▸/▾」按钮（`sheet-pivot-hierarchy-toggle`，data-path/data-expanded）、
                    层级摘要 `sheets-pivot-hierarchy-summary`、「全部展开/全部折叠」
                    （`sheets-pivot-expand-all` / `sheets-pivot-collapse-all`）；展开状态通过
                    `updatePivotTable({expanded})` PATCH 持久化并重新预览（expectedRevision/409）**
  utils.ts         区域/地址、数字格式（**Batch 4：自定义格式串 + 字面量/多段解析，与服务端同规则；
                   `formatNumber` 纯函数**）、TSV、选区统计、图表数据提取与
                    **图表几何纯函数（nice 刻度/雷达顶点/组合角色/调色板/漏斗分段/仪表盘几何/树状布局）**、
                    条件格式匹配（含数据条/色阶/图标集/排名/自定义公式视觉）、数据验证校验、
                    筛选隐藏行计算、隐藏行列与分组折叠索引、迷你图数据与 SVG 几何、
                    自动填充序列（buildFillSeries）、公式相对引用重写（复制/粘贴/填充柄）、
                    **图片/保护纯函数、分列/去重预览、转置与选择性粘贴矩阵**、打印区域计算、
                    **表格样式纯函数（5 套预设/命中/样式派生/选区相交）、版本时间与统计文本、
                    公式校验摘要与问题类别标签**、
                    **Batch 5：隐藏/可见工作表列表、复制默认命名、隐藏后目标表、保护密码与解锁判断、
                    spill 单元格判断/提示（visibleSheetList / copySheetDefaultName / sheetAfterHide /
                    protectionHasPassword / sheetUnlocked / isSpilledCell / spillCellTitle）**、
                    **Batch 6：评论纯函数（commentRect / commentRefLabel / commentIndicatorCell /
                    sortCommentThreads / groupCommentThreads / commentIndicatorMarks /
                    unresolvedCommentCount / commentThreadSummary）**、
                    **Batch 7：图表数据表与趋势线纯函数（`chartDataTable` 标签+系列值、
                    `linearRegression` 最小二乘、`movingAverage` 周期 2–20、`chartTrendlineLabel`、
                    `CHART_TRENDLINE_OPTIONS`）**、
                    **Batch 9：图表纯函数（`bubbleLayout` 气泡布局、`waterfallBars` 瀑布分段 +
                    合计柱、`bulletRows` 子弹行比例、`heatmapGrid` 热力矩阵与色阶插值）、
                    `CHART_TYPE_OPTIONS_BATCH9` / `ALL_CHART_TYPE_OPTIONS`（15 种）、
                    `CF_ICON_SET_OPTIONS` / `cfIconSetLevels` / `cfIconSetDefaultThresholds` /
                    `cfIconSetLabel`、数据条 `direction`/`solid`/`border` 视觉与排名百分比命中**、
                    **Batch 12：多列筛选纯函数（`filterConditionList` / `filterConditionCount` /
                    `filterLogicOf` / `filterConditionLabel` / `filterConditionKeepsValue` /
                    `buildSheetFilterCondition` / `buildFilterFromConditions` /
                    `upsertSheetFilterCondition` / `removeSheetFilterCondition` /
                    `setSheetFilterLogic`）、`filterHiddenRows` 多列 AND/OR、`filterHeaderRegion.activeColumns`**、
                    **Batch 13：`pivotFieldOptionsSummaryText`（排序/TopN/筛选中文摘要）、
                    `formatPivotRefreshedAt`（HH:MM:SS）、评论附件纯函数
                    （`validateCommentAttachmentFile` / `mergeCommentAttachments` /
                    `commentAttachmentName` / `commentAttachmentSizeLabel`）**、
                    **Batch 14：`fitTrendline`（linear/polynomial 2–3 阶/exponential/logarithmic/
                    movingAverage 拟合，返回 `{fn, points, r2, warning, fallback}`；指数忽略 y≤0、
                    对数忽略 x≤0，数据不足/退化回退线性）、`TRENDLINE_ORDER_OPTIONS` /
                    `MIN_TRENDLINE_ORDER` / `MAX_TRENDLINE_ORDER` / `DEFAULT_TRENDLINE_ORDER`；
                    透视层级纯函数 `pivotDisplayRows` / `pivotToggleExpandedPath` /
                    `pivotExpandAllPaths` / `pivotHierarchySummaryText`**
  api.ts           表格 HTTP 客户端（复用共享 request；含条件格式/验证/筛选/备注/
                    数据透视表/**图片/transform/保护/历史版本/公式校验**端点、导出警告读取、
                    写请求 expectedRevision 与 409 冲突；**Batch 5：copySheetTab / unlockSheetTab /
                    getSheetProtectionStatus / setSheetUnlockToken（写请求带 `X-Sheet-Unlock`）**；
                    **Batch 6：listSheetComments / addSheetComment / updateSheetComment /
                    deleteSheetComment**；**Batch 7：runSheetAi（POST `/:id/ai`，只读）**；
                    **Batch 12：applyConditionalFormats（批量应用建议）、
                    suggestSheetConditionalFormats（AI 建议，只读）**；
                    **Batch 13：`refreshPivotTable`（POST `/:id/pivot-tables/:pid/refresh`，只读）、
                    `uploadSheetImage` 返回 `kind`（评论附件按真实图片类型规范化）、
                    `CreateCommentInput.attachments`**；
                    **Batch 14：`PivotTableInput.expanded` / `PivotTablePatch.expanded`（数组替换、
                    `null` 清除回缺省展开）**）
  revision.ts      revision 前端纯逻辑（409 冲突判定、写响应 revision 合并、保存状态文案）
  types.ts         与后端一致的载荷类型（含 SheetItem.revision / WorkbookPayload.revision /
                    **CellImage / FloatingImage / SheetProtection（passwordHash）/ ChartDef 扩展字段 /
                    SheetTableRange / SheetVersionSummary / SheetVersionPreview / FormulaAuditPayload；
                    Batch 5：SheetTab.hidden、ComputedCellValue.spilled/spillHost、
                    RangeCellPayload.spilled/spillHost；Batch 6：SheetComment / SheetCommentThread /
                    SheetCommentsPayload / CommentMutationPayload / DeleteCommentPayload**；
                    **Batch 7：SheetAiAction / SheetAiRequest / SheetAiResponse、ChartTrendline、
                    ChartDef.showDataTable / trendline**；
                    **Batch 9：ChartType 扩到 15 种、ChartDef.colorScale、CFIconSetId 扩到 7 种、
                    ConditionalFormatRule 的 direction/barStyle/border/negativeColor/thresholds/
                    thresholdType/percent**；
                    **Batch 12：SheetFilterCondition / SheetFilterLogic、SheetFilter.conditions/logic、
                    RangePayload.filterHiddenRows/filterConditionCount、SheetAiAction 增加
                    suggestConditionalFormat、SuggestedConditionalFormatRule /
                    ApplyConditionalFormatsPayload**；
                    **Batch 13：PivotFieldSort / PivotFieldOption / PivotTableDef.fieldOptions、
                    PivotPreviewPayload.refreshedAt/fieldOptions/revision、
                    SheetCommentAttachment 与 SheetComment.attachments**；
                    **Batch 14：ChartTrendlineType 扩到 6 种 + ChartTrendline.order、
                    PivotTableDef.expanded、PivotHierarchyNode / PivotHierarchy /
                    PivotMatrix.hierarchy、PivotResultRow.level/path/parentPath、
                    PivotMatrixMeta.visibleRows**；
                    **Batch 16：PrintSetup / PrintTitles / PrintScale / PrintMargins /
                    PrintPaper / PrintOrientation / PrintTheme、SheetTab.printSetup、
                    PrintPageSlice / PrintPreviewPayload（分页预览载荷含 pages/rowPages/
                    colPages/pageCount/scalePercent/warnings/revision）**）
  sheets.css       表格应用样式（仅使用设计 token，适配浅色/深色 + 打印样式 +
                    **图片/保护/图表编辑/数据工具/表格格式/历史版本/公式校验样式；
                    Batch 5：`.sh-cell.spilled` / `.sh-tab-hidden` / `.sh-hidden-item` / `.sh-unlock-error`；
                    Batch 6：`.sh-comment-indicator` / `.sh-comment-badge` / `.sh-comments-panel` /
                    `.sh-comment-group` / `.sh-comment-thread` / `.sh-cell.comment-flash`；
                    Batch 7：`.sh-ai-modal` / `.sh-ai-actions` / `.sh-ai-action` / `.sh-ai-fields` /
                    `.sh-ai-loading` / `.sh-ai-error` / `.sh-ai-result*` / `.sh-chart-datatable*` /
                    `.sh-chart-trendline`**、
                    **Batch 9：`.sh-bullet-track` / `.sh-bullet-target`（子弹图轨道与目标标记）、
                    `.sh-databar.solid` / `.sh-databar.bordered`（实心/边框数据条）**、
                    **Batch 12：`.sh-filter-conditions*` / `.sh-filter-condition*` / `.sh-filter-logic` /
                    `.sh-filter-draft-conditions` / `.sh-ai-format-*`**、
                    **Batch 13：`.sh-pivot-field-option-row` / `.sh-pivot-field-name` /
                    `.sh-pivot-field-filter` / `.sh-pivot-field-topn` /
                    `.sh-pivot-fieldoptions-hint`、`.sh-comment-attachments*` /
                    `.sh-comment-attach-*` / `.sh-comment-attachment` /
                    `.sh-comment-image-viewer*`**、
                    **Batch 14：`.sh-chart-trendline-note`（R²/退回线性提示）、
                    `.sh-pivot-hierarchy-summary` / `.sh-pivot-hierarchy-actions` /
                    `.sh-pivot-group-row` / `.sh-pivot-group-head` /
                    `.sh-pivot-hierarchy-toggle` / `.sh-pivot-group-label` /
                    `.sh-pivot-group-count` / `.sh-pivot-subtotal`（行层级折叠样式）**、
                    **Batch 16：`.sh-print-panel` / `.sh-print-body` / `.sh-print-grid-form` /
                    `.sh-print-area-row` / `.sh-print-scale-row` / `.sh-print-toggles` /
                    `.sh-print-actions` / `.sh-print-error`（面板样式）、
                    `.sh-print-preview*` / `.sh-print-thumb*`（多页缩略图）、
                    `.sh-print-page`（`break-after: page` 分页符）/ `.sh-print-page-number`、
                    `.sh-print-grid` / `.sh-print-no-grid` / `.sh-print-headers` /
                    `.sh-print-no-headers`、`.sh-print-theme-color` / `.sh-print-theme-gray` /
                    `.sh-print-theme-dark`（灰阶过滤 / 深色表头白底深字可读）、
                    `.sh-print-title-row` / `.sh-print-title-col` / `.sh-print-rownum` /
                    `.sh-print-corner`（重复标题与行列标题）**）
```

## 3. 数据模型

```ts
interface WorkbookContent {
  schema: 1;
  sheets: SheetTab[];                    // 顺序即 tab 顺序
  definedNames?: Record<string, string>; // "营收" -> "数据!A1:A12"
}

interface SheetTab {
  id: string; name: string;
  rowCount: number;                      // 默认 200（20..50000）
  colCount: number;                      // 默认 26（5..200）
  frozenRows?: number; frozenCols?: number;     // 0..50
  colWidths?: Record<string, number>;    // "0" -> px（16..800）
  rowHeights?: Record<string, number>;   // "0" -> px（12..400）
  cells: Record<string, Cell>;           // "A1" -> Cell（稀疏）
  merges?: string[];                     // ["A1:B2"]
  charts?: ChartDef[];
  conditionalFormats?: ConditionalFormat[];     // Round 2 / Batch 1（8 种规则）
  validations?: DataValidation[];               // Round 2
  filter?: SheetFilter;                         // Round 2（视图状态）
  filterViews?: FilterView[];                   // Batch 1：命名筛选视图（≤30）
  activeFilterViewId?: string;                  // Batch 1：当前应用的筛选视图
  sparklines?: SparklineDef[];                  // Batch 1：单元格内迷你图（≤100）
  hiddenRows?: number[]; hiddenCols?: number[]; // Batch 1：隐藏行列（0-based，≤2000）
  groups?: SheetGroup[];                        // Batch 1：行/列分组折叠（≤100）
  pivotTables?: PivotTableDef[];                // Round 4
  cellImages?: CellImage[];                     // Batch 2：单元格内图片（≤200/表）
  floatingImages?: FloatingImage[];             // Batch 2：浮动图片（≤50/表）
  protection?: SheetProtection;                 // Batch 2：结构/区域保护（Batch 5 可带密码哈希）
  hidden?: boolean;                             // Batch 5：隐藏工作表（仍在公式/导出中）
  tableRanges?: SheetTableRange[];              // Batch 3：套用表格格式（≤20/表，互不重叠）
  printSetup?: PrintSetup;                      // Batch 16：打印设置（区域/标题/纸张/缩放/主题）
}

// Batch 16：打印设置（稀疏存储；旧工作簿没有 printSetup = 默认 A4 横向、100%、彩色、
// 网格线/行列标题/页码都开，完全向后兼容）。打印设置只影响打印/预览，不写入 XLSX/CSV 导出。
type PrintMargins = "normal" | "narrow" | "wide";        // 常规 19/17.8mm · 窄 6.4mm · 宽 25.4mm
type PrintPaper = "a4" | "letter" | "a3";                 // 210×297 · 215.9×279.4 · 297×420 mm
type PrintOrientation = "portrait" | "landscape";
type PrintTheme = "color" | "gray" | "dark";              // 灰阶过滤 / 深色表头 + 白底深字
type PrintScale = "fit" | number;                         // fit 按页宽（50–100%）或 50–200 百分比
interface PrintTitles { rows?: number; cols?: number }    // 顶端标题行 ≤20 / 左端标题列 ≤10
interface PrintSetup {
  area?: string;                    // 打印区域（本表矩形，如 A1:D20；缺省 = 已用区域）
  titles?: PrintTitles;             // 每页重复的标题行 / 标题列
  margins?: PrintMargins; paper?: PrintPaper; orientation?: PrintOrientation;
  scale?: PrintScale; theme?: PrintTheme;
  gridlines?: boolean; headers?: boolean; pageNumbers?: boolean;  // 缺省都开
}
// `buildPrintPages` 的分页切片（GET /:id/print?sheetId= 返回）：
// interface PrintPageSlice {
//   pageIndex: number;                         // 1 起，与 pageLabel「第 n / N 页」一致
//   rowStart: number; rowEnd: number;          // 主体数据绝对行（不含重复标题）
//   colStart: number; colEnd: number;
//   range: string;                             // 主体区域，如 B2:H20
//   titleRows: number[]; titleCols: number[];  // 本页重复的标题行/列（绝对索引）
//   headerRange?: string; pageLabel: string;
// }
// interface PrintPages {
//   printSetup: PrintSetup; area: string; paper/orientation/margins/theme; scale; scalePercent;
//   gridlines/headers/pageNumbers; titleRowCount/titleColCount; bodyRows/bodyCols;
//   rowsPerPage/colsPerPage; rowPages/colPages; pageCount; pages: PrintPageSlice[];
//   truncated: boolean; warnings: string[];
// }

// Batch 2：图片。cellImages 的 ref 是单格宿主；floatingImages 的坐标/尺寸为像素。
type SheetImageMode = "cover" | "contain";
interface CellImage {
  id: string; ref: string;
  url: string;                                  // data:image/...;base64 或 /api/office/files/...
  width?: number; height?: number; mode: SheetImageMode;
}
interface FloatingImage { id: string; url: string; x: number; y: number; w: number; h: number; }

// Batch 2：工作表保护。structure=禁改行列/表结构；range=仅允许编辑 ranges 内的单元格；
// locked=false 表示已保存但暂不生效；message 为自定义提示。
// Batch 5：passwordHash 是 scrypt 加盐哈希（`salt:hash`，salt 16 字节 / hash 32 字节 hex）；
// 明文密码永不落库；设置密码后所有写操作需要先解锁（10 分钟会话窗口 / token）。
type SheetProtectionMode = "structure" | "range";
interface SheetProtection {
  mode: SheetProtectionMode;
  passwordHash?: string;                        // Batch 5：scrypt(salt:hash)，≤200 字
  ranges?: string[];                            // range 模式可编辑区域（≤30）
  locked?: boolean; message?: string;
}

// Batch 5：动态数组公式的 spill 结果（不进入持久化 JSON，读取/导出时由引擎现算）。
//   - 公式单元格值是矩阵时，矩阵左上角留在锚点，其余元素 spill 到右侧/下方；
//   - 溢出单元格只读，input 为 null，readRange / computed 里带 spilled + spillHost；
//   - 目标单元格已有内容 / 多个动态数组重叠 / 超出工作表范围 → 锚点 #SPILL!；
//   - 单表最多 spill 10000 个单元格，矩阵列数上限 20，SEQUENCE/元素运算 ≤100000 格。
interface SpillCellInfo { ref: string; row: number; col: number; host: string; value: FormulaValue; numberFormat?: string; }
interface SpillAnchorInfo { ref: string; row: number; col: number; rows: number; cols: number; error?: "#SPILL!"; }

// Batch 3：套用表格格式。区域在本表内、矩形、互不重叠；headerRow/bandedRows 默认 true，
// headerColumn/bandedColumns 默认 false。视觉在渲染与 XLSX 导出时派生，不写入单元格 style。
type SheetTableStyleId = "blue" | "green" | "orange" | "gray" | "dark";
interface SheetTableRange {
  id: string;
  range: string;                                // 如 A1:D10
  style: SheetTableStyleId;
  headerRow?: boolean; headerColumn?: boolean;
  bandedRows?: boolean; bandedColumns?: boolean;
}

// Batch 3：历史版本保存在 sheets 模块自己的表（不进入工作簿 JSON）：
//   office_sheet_versions (id TEXT PK, sheet_id TEXT, title TEXT, content_json TEXT,
//                          label TEXT, created_at TEXT)
// 幂等 CREATE + (sheet_id, created_at DESC) 索引；每工作簿 ≤50 条，超出裁剪最旧。
// 自动快照策略：首次保存必存；距上一快照 ≥5 分钟必存；内容 digest 显著变化
// （结构/视图变化，或 ≥20% 非空单元格差异）必存；其余节流。手动存版不递增 revision，
// 恢复是写操作（revision+1）且恢复前自动备份当前内容。

// Batch 6：单元格/区域评论线程也保存在 sheets 模块自己的表（不进入工作簿 JSON）：
//   office_sheet_comments (id TEXT PK, sheet_id TEXT, tab_id TEXT, ref TEXT, author TEXT,
//                          body TEXT, parent_id TEXT, resolved INTEGER DEFAULT 0,
//                          attachments_json TEXT, created_at TEXT, updated_at TEXT)
// 幂等 CREATE + (sheet_id, tab_id, ref) 索引；根评论 parent_id 为空、resolved 控制线程，
// 回复挂根评论（parent_id = 根 id，继承其 tab_id/ref，不支持多级回复/单独解决）。
// ref 为归一化后的 A1 / A1:C3（复用 parseSheetRange，$ / 小写 / Sheet! 前缀归一化）；
// 每张工作表 ≤200 条（含回复）、正文 ≤4000 字；评论是独立标注：不写工作簿 JSON、不推进
// revision、不进 text_content 搜索；删除工作表 / 彻底删除工作簿级联清理，回收站保留。
// Batch 13：attachments_json 是可空 JSON 列（Batch 6 旧表由模块内 PRAGMA + 幂等 ALTER 补齐），
// 存 [{url, mime, size, name}]：≤4 张、单张 ≤5MB、仅 png/jpeg/webp/gif；url 只允许本应用
// /api/office/files/<name>.<ext>（data URL 由服务层复用上传校验落盘后规范化）；旧评论 NULL 兼容。
interface SheetCommentAttachment {
  url: string;
  mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  size: number;                          // 1–5MB（真实文件字节数）
  name: string;                          // 展示名（≤200，不参与 URL）
}

// Batch 2/4：图表扩展（ChartType 11 种）：
//   bar（横向条形）/ column（柱状）/ line / area / pie / scatter / radar / combo（柱+线）/
//   funnel（漏斗，按值递减宽度）/ gauge（仪表盘，半圆刻度 + 指针）/ treemap（树状，按值切分面积）
// Batch 7：showDataTable 在图表下方渲染数据表（纯前端视图）；trendline 支持线性最小二乘
//   （虚线 + 图例项）与移动平均（周期 2–20，缺省 3），color 缺省沿用系列配色；
//   {type:"none"} / null 表示清除趋势线，不写入工作簿数据。
// Batch 14：趋势线再扩展 3 种回归曲线（前端 SVG 拟合；XLSX 仍写 warning）：
//   polynomial —— y = c0 + c1·x + …（order 2–3 阶，缺省 2）；
//   exponential —— y = a·e^(b·x)（忽略 y≤0 的点；退化时回退线性并提示）；
//   logarithmic —— y = a + b·ln(x)（忽略 x≤0 的点；退化时回退线性并提示）。
type ChartTrendlineType = "linear" | "movingAverage" | "polynomial" | "exponential" | "logarithmic" | "none";
interface ChartTrendline {
  type: ChartTrendlineType;
  period?: number;                       // movingAverage 周期（2–20，缺省 3）
  order?: number;                        // Batch 14：polynomial 阶数（2–3，缺省 2）
  color?: string;                        // 趋势线颜色（缺省沿用系列配色）
}
interface ChartDef {
  id: string; type: ChartType; range: string; title?: string;
  x: number; y: number; w: number; h: number;
  legend?: boolean; dataLabels?: boolean; colors?: string[];
  xAxisTitle?: string; yAxisTitle?: string; stacked?: boolean;
  showDataTable?: boolean;               // Batch 7：图表下方数据表
  trendline?: ChartTrendline;            // Batch 7：趋势线（缺省无）
}

interface Cell {
  input?: string | number | boolean | null;
  style?: CellStyle;
  note?: string;                         // Round 3：单元格备注（≤2000 字，去除 NUL/控制字符）
}

// 条件格式（Batch 1 扩展为 8 种）：
//   cellIs / textContains / duplicate —— 值比较 / 文本 / 重复值（style 必填）；
//   dataBar / colorScale / iconSet    —— 数据条 / 色阶 / 图标集（视觉由图形表达，style 可省略）；
//   rank / custom                     —— 前/后 N 项 / 自定义公式（style 必填）。
// 样式白名单：bold/italic/underline/strike/color/bg/border*，numberFormat 等非视觉字段丢弃。
type CFThreshold = { type: "auto" | "min" | "max" | "number" | "percent" | "percentile"; value?: number };
interface ConditionalFormat {
  id: string;
  range: string;
  rules: Array<{
    type: "cellIs" | "textContains" | "duplicate" | "dataBar" | "colorScale" | "iconSet" | "rank" | "custom";
    operator?: "greaterThan" | "lessThan" | "equal" | "between" | "notBetween";
    value1?: number | string; value2?: number | string; text?: string;
    style?: CellStyle;
    // dataBar
    min?: CFThreshold; max?: CFThreshold; positiveColor?: string; negativeColor?: string;
    // colorScale（2 或 3 个颜色，从 min → max；mid 缺省 50%）
    colors?: string[]; mid?: CFThreshold;
    // iconSet（阈值长度 = 图标数 - 1，升序；口径 percent 0-100 / number）
    iconSet?: "arrows3" | "traffic3" | "arrows4"; thresholds?: number[]; thresholdType?: "percent" | "number";
    // rank / custom
    rank?: number; rankDirection?: "top" | "bottom";
    formula?: string;   // 以 = 开头；按应用区域左上角相对引用逐格求值
  }>;
}

// Batch 1：迷你图（宿主单元格 + 本表单行/单列数据源，2–200 个点）
interface SparklineDef {
  id: string; ref: string;                        // 宿主单元格，如 "A10"
  sourceRange: string;                            // 如 "B2:B10"（不可包含宿主单元格）
  type: "line" | "column" | "winloss";
  color?: string; showMarkers?: boolean;
}

// Batch 1：命名筛选视图。应用视图只写 activeFilterViewId，不改 sheet.filter。
interface FilterView { id: string; name: string; filter: SheetFilter; }

// Batch 1：行/列分组（0-based 闭区间，至少 2 行/列；折叠时保留首行/首列作为按钮落点）
interface SheetGroup {
  id: string; orientation: "row" | "col";
  start: number; end: number; collapsed: boolean;
}

// 数据验证：空白输入始终允许；list 命中选项、number/textLength 按 operator 校验。
interface DataValidation {
  id: string;
  range: string;
  type: "list" | "number" | "textLength";
  values?: string[];                     // list 必填（去重、≤200 项）
  operator?: "greaterThan" | "lessThan" | "equal" | "between" | "notBetween";
  value1?: number; value2?: number;      // between/notBetween 需要两个值
  message?: string;                      // 非法输入提示，缺省按类型生成
}

// 筛选：column 是 0-based 列号；values 是允许显示的「显示值」集合；
// hideEmpty 控制空单元格行是否隐藏。没有条件视为清除。
// Batch 12：多列条件叠加 —— conditions（≤10 个）与 logic（and/or）；旧单列字段完全兼容，
// 读取时由 sheetFilterConditions() 归一化成条件列表；单条件写入仍落旧单列形态。
interface SheetFilterCondition {
  column: number;                        // 0-based
  values?: string[];                     // 显示值多选（≤200）
  hideEmpty?: boolean;
  text?: { operator: "contains" | "notContains" | "beginsWith" | "endsWith"; value: string };
}
interface SheetFilter {
  range: string;
  column: number;                        // 首条件列的兼容镜像
  values?: string[];
  hideEmpty?: boolean;
  text?: { operator: "contains" | "notContains" | "beginsWith" | "endsWith"; value: string };
  conditions?: SheetFilterCondition[];
  logic?: "and" | "or";                  // 缺省 and
}

// 数据透视表（Round 4 / Batch 4）：source.range 首行是表头，定义随工作簿持久化；
// 计算矩阵不落库，预览/导出时由 pivot.ts 现算（改数据源后刷新即可）。
interface PivotTableDef {
  id: string;
  name: string;
  source: { sheetId: string; range: string };
  rows: string[];                              // 行字段（表头名，1-3 个）
  columns?: string[];                          // 列字段（0-2 个）
  values: Array<{                              // 值字段与聚合（1-6 个）
    field: string;
    aggregate: "sum" | "count" | "average" | "min" | "max";
    label?: string;                            // 缺省显示「字段（聚合名）」
  }>;
  filters?: Array<{ field: string; values: string[] }>; // 只保留显示值命中的明细行
  // Batch 4：计算字段（≤10 个）。公式引用「值字段的数据源表头 / 显式 label」或
  // 「行/列字段的数据源表头」（按求和参与计算）；支持 + - * / ( )、数字、SUM(字段)。
  // 语义是「按行/列聚合后的值计算」，结果作为额外值列输出，不参与基础值字段。
  calculated?: Array<{ id: string; label: string; formula: string }>;
  // Batch 13：行/列字段高级设置（键为数据源表头名，≤20 个；未知字段/非法值归一化时丢弃）。
  //   sort：asc/desc 按「第一个值字段」的聚合值排序（无聚合值成员排最后，中文自然排序兜底）；
  //         缺省/ none 按显示值自然排序；
  //   filter：只保留该字段这些显示值的明细行（≤100 个；空白用 (空白)，值去重）；
  //   topN：按第一个值字段聚合值降序取前 N 个成员（1–100；行/列字段都生效，多个取交集）。
  // 这些设置不落计算结果，每次预览/刷新/导出 CSV 现算；XLSX 原生透视表无法复现 → warning。
  fieldOptions?: Record<string, { sort?: "asc" | "desc" | "none"; filter?: string[]; topN?: number }>;
  // Batch 14：行层级已展开的父级路径（JSON 数组文本，如 ["2024","华东"]）。
  // 缺省（undefined）= 全部展开；[] = 全部折叠；≤200 个路径、单个 ≤600 字；
  // 行字段只有 1 个时没有层级（归一化丢弃）。展开/折叠只影响预览/CSV/前端显示，
  // 不改变聚合口径（行/列/总计仍按全部明细行计算）；XLSX 原生透视表按全部展开写入 → warning。
  expanded?: string[];
}

// Batch 14：透视矩阵的行层级信息（只有多行字段时出现；结果不落库）。
//   nodes：先序父级节点（level 0..行字段数-2；同层顺序与 matrix.rows 的叶子行一致）；
//   expanded：当前生效的展开路径（缺省全展开时 = 全部父级路径）；visibleRowCount：可见叶子行数。
interface PivotHierarchyNode {
  path: string;                          // JSON 数组文本（唯一）
  parts: string[]; label: string; level: number; field: string;
  parentPath: string | null;
  collapsible: boolean; expanded: boolean; visible: boolean;
  leafCount: number;                     // 子树叶子行数
  cells: PivotResultValue[][];           // 父级聚合值（展开/折叠都返回，供父级行显示）
  rowTotals: PivotResultValue[];
  calculatedCells?: PivotResultValue[][];
  calculatedRowTotals?: PivotResultValue[];
}
interface PivotHierarchy {
  fieldCount: number; nodes: PivotHierarchyNode[]; expanded: string[];
  defaultExpanded: boolean; visibleRowCount: number; collapsedCount: number;
}
// PivotMatrix 新增 hierarchy?、meta.visibleRows?；PivotResultRow 新增 level/path/parentPath?。
```

- `input` 是用户原始输入，公式以 `=` 开头；**计算值不落库**，读取时用
  `formula.ts` 现算（写操作后依赖自然更新，因此不存在缓存失效问题）。
- `note` 是单元格备注（批注）：只是展示文本，不参与公式计算；随 Cell 一起存进
  工作簿 JSON、随行/列插入删除一起平移、删除整行时一起删除。只有备注没有值/样式的
  单元格也会保留（不会在归一化时被丢弃）。超长截断到 2000 字，NUL 与非法控制字符被移除。
- 写入越界自动扩容（上限 50000 行 / 200 列，超限报「超出最大行列数」）。
- `pivotTables` 是数据透视表定义（Round 4）：每个定义只保存数据源与字段配置，
  不含计算结果；结果由 `pivot.ts` 在预览/导出时从工作簿现算，因此数据源变化后
  刷新即得到最新结果，也不会把「缓存值」写坏。旧工作簿没有该字段，归一化时保持
  `undefined`（完全向后兼容）。Batch 13 的 `fieldOptions` 同理：只保存视图设置，
  计算结果不落库，旧定义没有该字段完全兼容。Batch 14 的 `expanded` 也是视图状态：
  只保存展开路径、计算结果与父级聚合值都由 `pivot.ts` 现算；缺省没有该字段 = 全部展开。
- **Batch 1 视图字段**：`sparklines` / `filterViews` / `activeFilterViewId` /
  `hiddenRows` / `hiddenCols` / `groups`。归一化时逐项校验（迷你图宿主与数据源必须
  在本表内且不重叠、数据源必须是单行/单列；筛选视图名称去重；隐藏索引去重排序并
  最多保留 `count-1` 个，避免整表隐藏；分组范围裁剪到表内且至少 2 行/列）；旧工作簿
  没有这些字段时保持 `undefined`，读写完全向后兼容。行/列增删时隐藏索引、分组区间、
  迷你图宿主/数据源、筛选视图区域一起平移（整段被删除的项被丢弃）。
- `text_content` 由所有工作表名 + 单元格文本/公式 + 备注（前 200 字）生成，供跨应用搜索与列表预览。
- 所有写操作在单个 SQLite 事务中完成（内容 JSON + 索引列 + `updated_at` + revision 校验/递增）。
- **revision 不在 JSON 里**：它是 `office_sheets` 表的一个整数列（Round 5 / office.db schema v2），
  由服务端在每次写操作时 +1；读取端点把它输出到 `item.revision` / `summary.revision` /
  `WorkbookPayload.revision` / `ReadRangePayload.revision`。旧工作簿迁移后 `revision = 1`。

## 4. HTTP API

所有端点挂在 `/api/office/sheets` 下，成功 `{ ok: true, ... }`，失败
`{ ok: false, code, error }`（中文）。错误码：`not_found` / `invalid_range` /
`invalid_sheet` / `too_large` / `bad_request` / `duplicate_sheet` /
`duplicate_filter_view` / `bad_format` / `invalid_folder` / **`protected`（403，工作表保护拦截）** /
**`bad_comment`（400，评论正文/解决状态非法）/ `too_many_comments`（400，该工作表超过 200 条评论）/
`comment_not_found`（404，评论不存在）/ `bad_comment_attachment`（400，评论图片附件非法：数量/大小/MIME/URL）** /
**`ai_unavailable`（400，未配置可用模型）/ `ai_bad_action`（400，未知 AI 动作）/
`ai_bad_formula`（400，解释公式时公式为空）/ `ai_empty`（400，区域无数据）/ `ai_failed`、`ai_timeout`（502，上游失败/超时）** /
`sheets_internal`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/office/sheets?trashed=&folder=&starred=&q=&limit=` | 列表（回收站/文件夹/收藏/搜索） |
| POST | `/api/office/sheets` | 新建 `{title?, folderId?, icon?, sheets?: [{name}], template?}` → `{id, item}` |
| GET | `/api/office/sheets/:id?sheet=&range=` | `{item, workbook, computed}`（可只取一个 sheet/区域；computed 为计算值缓存） |
| PATCH | `/api/office/sheets/:id` | 元信息（title/icon/starred/folderId/trashed）或整本 `content` 替换 |
| DELETE | `/api/office/sheets/:id?force=1` | 默认移入回收站；`force` 彻底删除 |
| POST | `/api/office/sheets/:id/restore` · `/duplicate` | 从回收站恢复 / 复制副本 |
| GET | `/api/office/sheets/:id/sheets/:sheetId/range?range=A1:D20` | 区域数据 `{cells:[{ref,input,formula,value,display,style,note?}], merges, charts, conditionalFormats, validations, filter?, activeFilter?, filterViews, activeFilterViewId?, sparklines, tableRanges, hiddenRows, hiddenCols, groups, conditionalMatches}`（条件格式/验证/表格格式只返回与本区域相交的规则；`conditionalMatches` 是自定义公式条件格式的服务端逐格求值命中 `[{cfId,ruleIndex,ref}]`） |
| POST | `.../values` | `{range\|start, values: [][], mode?: set\|paste}` 写入值（含公式文本） |
| POST | `.../formulas` | `{range\|start, formulas: [][]}` 批量公式（自动补 `=`） |
| POST | `.../format` | `{range, style?: CellStylePatch \| null, clear?: true}` 格式（null+clear 清样式） |
| POST | `.../rows` | `{op:"insert"\|"delete", at, count}`（1 起；公式引用/合并/行高一起平移） |
| POST | `.../cols` | 同上（列方向） |
| POST | `.../merge` | `{range, merge: boolean}` |
| POST | `.../sort` | `{range, column(区域内 1 起), ascending}`（含合并区域时报错） |
| POST | `.../clear` | `{range, what?: all\|values\|formats}` |
| GET | `.../conditional-formats` | 条件格式列表 `{sheetId, sheetName, conditionalFormats}` |
| POST | `.../conditional-formats` | `{range, rules?: Rule[] \| type/operator/value1/value2/text/style/min/max/colors/iconSet/thresholds/rank/formula…}` → `{conditionalFormat, conditionalFormats}`（201）；支持 8 种规则类型 |
| PATCH | `.../conditional-formats/:cfId` | 局部更新（`range` / `rules` / 单条规则平铺字段，如只传 `formula` 会合并到第一条规则） |
| DELETE | `.../conditional-formats/:cfId` | 删除（不存在 → 404） |
| GET | `.../sparklines` | 迷你图列表 `{sheetId, sheetName, sparklines}` |
| POST | `.../sparklines` | `{ref, sourceRange, type?, color?, showMarkers?}`（同一宿主/同一 id 视为更新）→ `{sparkline, sparklines, updated, revision}`（201） |
| DELETE | `.../sparklines/:sparklineId` | 按 id 或宿主单元格（如 `A10`）删除（不存在 → 404） |
| GET | `.../filter-views` | 筛选视图列表 `{filterViews, activeFilterViewId?, activeFilter?}` |
| POST | `.../filter-views` | 新建 `{name, filter: SheetFilter}` → `{filterView, filterViews, revision}`（201；重名 → 409） |
| PATCH | `.../filter-views/:viewId` | 重命名 / 修改视图内筛选 `{name?, filter?}` |
| DELETE | `.../filter-views/:viewId` | 删除（若正被应用则同时退出视图） |
| POST | `.../filter-views/:viewId/apply` | 应用视图：只写 `activeFilterViewId`，**不修改 `sheet.filter`** → `{activeFilterViewId, activeFilter}` |
| POST | `.../filter-views/clear` | 退出视图，恢复 `sheet.filter` → `{cleared, activeFilter?}` |
| GET | `.../validations` | 数据验证列表 `{sheetId, sheetName, validations}` |
| POST | `.../validations` | `{range, type, values?, operator?, value1?, value2?, message?}` → `{validation, validations}`（201） |
| PATCH | `.../validations/:validationId` | 局部更新验证字段 |
| DELETE | `.../validations/:validationId` | 删除验证（不存在 → 404） |
| GET | `.../notes` | 单元格备注列表 `{sheetId, sheetName, notes:[{ref,text}]}`（按行列排序） |
| PUT | `.../notes/:ref` | 设置备注 `{text}`（≤2000 字；text 为空/纯空白 = 删除备注）→ `{ref, note?, cleared, notes}` |
| DELETE | `.../notes/:ref` | 删除指定单元格备注（没有备注 → 404「单元格 A1 没有备注」） |
| GET | `.../comments?tab=&ref=&unresolved=1&resolved=0` | Batch 6：评论线程列表 `{tabId?, tabName?, ref?, comments:[{...根评论, replies:[...]}], total, threads, unresolved, replies, max, revision, protection?}`；根评论带 `row/col/endRow/endCol` 坐标；按工作表顺序→行→列→时间排序；`tab` 可传工作表 id/名称，`ref` 精确过滤（需同时带 tab），`unresolved=1`/`resolved=0` 只返回未解决线程 |
| POST | `.../comments` | Batch 6：新建评论/回复 `{sheetId, ref, body, parentId?, author?, expectedRevision?}` → 201 `{comment, thread, total, unresolved, revision}`；根评论要 `sheetId`+`ref`，回复用 `parentId`（继承工作表/区域）；正文空/超 4000 字 → 400 `bad_comment`，ref 非法 → 400 `invalid_range`，该工作表超 200 条 → 400 `too_many_comments`，父评论不存在 → 404 `comment_not_found`；**评论不推进 revision**。**Batch 13**：可选 `attachments: [{url, mime, size, name} | string]`（≤4 张、单张 ≤5MB、png/jpeg/webp/gif；`/api/office/files/…` 或 data URL，data URL 服务端落盘），创建评论/回复都支持；非法 → 400 `bad_comment_attachment`。GET 返回每条评论的 `attachments`（旧评论无该字段） |
| PATCH | `.../comments/:commentId` | Batch 6：解决/重新打开线程 `{resolved, expectedRevision?}`（仅根评论；回复 → 400 `bad_comment`）→ `{comment, thread, total, unresolved, revision}` |
| DELETE | `.../comments/:commentId` | Batch 6：删除评论（根评论级联删除回复，删除回复只删自己）→ `{deleted, deletedReplies, threadId, total, unresolved, revision}`；不存在 → 404 `comment_not_found` |
| GET | `.../images` | Batch 2：图片列表 `{sheetId, sheetName, cellImages, floatingImages, revision}` |
| POST | `.../images/cells` | Batch 2：设置单元格图片 `{ref, url, width?, height?, mode?}`（同一 ref/id 视为更新）→ 201 `{cellImage, cellImages, floatingImages, updated, revision}`；非法 URL/宿主 → 400 |
| DELETE | `.../images/cells/:imageId` | Batch 2：按 id 或宿主单元格删除单元格图片（不存在 → 404） |
| POST | `.../images/floating` | Batch 2：新增/更新浮动图片 `{id?, url, x?, y?, w?, h?}` → 201；≤50/表 |
| PATCH | `.../images/floating/:imageId` | Batch 2：移动/缩放/换图 `{x?, y?, w?, h?, url?}`（不存在 → 404） |
| DELETE | `.../images/floating/:imageId` | Batch 2：删除浮动图片（不存在 → 404） |
| POST | `.../transform` | Batch 2：数据工具 `{action:"split"\|"dedupe", range, ...}`。split：`delimiter`（`,`/`\t`/`;`/`|`/自定义字面量）或 `widths:[3,5]` 固定宽度、`target?`、`trim?`；dedupe：`columns?: number[]`（1 起）、`header?` → `{action, range, rows, columns, written, deleted, preview, revision}` |
| GET | `.../versions` | Batch 3：历史版本列表（新→旧）`{versions:[{id,title,label,createdAt,sheetCount,cellCount,rowCount,colCount,size}], revision, max}` |
| POST | `.../versions` | Batch 3：手动存版 `{label?, expectedRevision?}` → 201 `{version, revision}`（不改内容、不递增 revision；过期 expectedRevision → 409） |
| GET | `.../versions/:versionId` | Batch 3：版本预览 `{...versionSummary, workbook, preview: string[][], previewSheet}`（第一张表前 20×12 显示值；不存在 → 404） |
| POST | `.../versions/:versionId/restore` | Batch 3：恢复到该版本 → `{restored:true, version, revision, backupId}`（revision+1，支持 expectedRevision；恢复前内容自动存为「恢复前备份」快照） |
| GET | `.../validate` | Batch 3：公式校验 `{issues:[{sheetId,sheetName,ref,formula,code,message}], checked, formulaCount}`；`code` ∈ syntax / unknown_function / missing_sheet / error_value，`message` 为中文 |
| POST | `/api/office/sheets/:id/ai` | **Batch 7：表格 AI 助手（只读）** body `{action, sheetId?, range?, formula?, instruction?}`：`action` ∈ `summarize`（数据摘要）/ `explainFormula`（逐段解释公式）/ `suggestFormula`（自然语言→Excel 公式）/ `cleanData`（清洗建议）；服务端按 `range`（缺省已用区域）读取数据并截断到 500 行 × 20 列，解释公式只要求 `formula`（区域可选作上下文）；成功 → `{ok:true, action, text, model, sheetName, range, truncated}`；未配置模型 → 400 `ai_unavailable`，非法动作 → `ai_bad_action`，缺公式 → `ai_bad_formula`，区域为空 → `ai_empty`，上游失败/超时 → 502；**不写工作簿、不推进 revision** |
| POST | `/api/office/sheets/:id/tabs` | `{name, after?}` 新增工作表 |
| POST | `/api/office/sheets/:id/tabs/:sheetId/copy` | Batch 5：复制工作表 `{name?, after?}` → 201 `{sheet, sheets, sourceSheetId, revision}`（深拷贝单元格/样式/合并/条件格式/验证/备注/迷你图/图表/透视表/图片/保护设置；子元素 id 重映射，透视表以本表为源时 source.sheetId 指向副本；密码哈希不复制；重名 409、超 50 表 400） |
| PATCH | `/api/office/sheets/:id/tabs/:sheetId` | 重命名/冻结/宽高/顺序（`index` 0 起）/**隐藏/显示工作表**（`hidden: boolean`，Batch 5）/筛选（`filter: SheetFilter \| null`，null 清除）/**隐藏行列**（`hiddenRows` / `hiddenCols: number[] \| null`）/**分组**（`groups: SheetGroup[] \| null`）/**应用筛选视图**（`activeFilterViewId: string \| null`）/**工作表保护**（`protection: SheetProtection \| null`，null 解除；`password`/`currentPassword`/`unlockProtection` 控制密码设置/修改/清除）/**套用表格格式**（`tableRanges: SheetTableRange[] \| null`，null 清除；非法/重叠/超 20 → 400）/**Batch 16 打印设置**（`printSetup: PrintSetup \| null`，null 清除；区域非本表矩形 → 400 `invalid_range`，非法枚举/缩放/布尔 → 400 `bad_request`；写工作簿 revision、支持 `expectedRevision` 409；视图级设置与筛选一样不受结构保护拦截） |
| DELETE | `/api/office/sheets/:id/tabs/:sheetId` | 删除（至少保留一个；structure 保护下 403，可先用保护面板解除或 `?unlock=1`） |
| POST | `/api/office/sheets/:id/tabs/:sheetId/unlock` | Batch 5：密码解锁 `{password}` → `{unlocked, passwordRequired, token?, expiresAt?, revision}`；密码错误 403 `invalid_password`，无密码保护返回 `passwordRequired:false`；token 10 分钟有效，写请求可带 `X-Sheet-Unlock: token` |
| GET | `/api/office/sheets/:id/tabs/:sheetId/protection` | Batch 5：保护状态 `{protection?, unlocked, revision}`；`protection.passwordHash` 对外脱敏为 `"***"` |
| GET | `/api/office/sheets/:id/print?sheetId=` | **Batch 16：打印分页预览（只读）**。按工作表已保存的 `printSetup` 用 `buildPrintPages` 估算分页 → `{sheetId, sheetName, printSetup, area, paper, orientation, margins, theme, scale, scalePercent, gridlines, headers, pageNumbers, titleRowCount, titleColCount, bodyRows, bodyCols, rowsPerPage, colsPerPage, rowPages, colPages, pageCount, pages:[{pageIndex,rowStart,rowEnd,colStart,colEnd,range,titleRows,titleCols,headerRange?,pageLabel}], truncated, warnings, revision}`；`sheetId` 可传工作表 id/名称，也可用 `?sheet=` 或省略取第一张表；**不写工作簿、不推进 revision** |
| POST | `/api/office/sheets/:id/charts` | `{sheetId, type, range, title?, legend?, dataLabels?, colors?, xAxisTitle?, yAxisTitle?, stacked?, showDataTable?, trendline?, position:{x,y,w,h}}`（type 支持 15 种；**Batch 7**：`showDataTable` 显示数据表、`trendline: {type:"linear"|"movingAverage"|"none", period?, color?}`，`movingAverage` 周期收敛到 2–20；**Batch 14**：趋势线类型再支持 `polynomial`（`order` 2–3，缺省 2）/`exponential`/`logarithmic`；非法类型 400 `bad_chart`） |
| PATCH | `/api/office/sheets/:id/charts/:chartId` | 修改类型/区域/标题/**图例/数据标签/配色/轴标题/堆叠/数据表/趋势线**/位置（局部更新；`trendline: null` 或 `{type:"none"}` 清除趋势线；**Batch 14 支持新趋势线类型与 `order`**） |
| DELETE | `/api/office/sheets/:id/charts/:chartId` | 删除图表 |
| GET | `/api/office/sheets/:id/pivot-tables?sheet=` | 数据透视表列表 `{pivotTables:[{sheetId,sheetName,pivotTable}], total}`（可按宿主工作表过滤） |
| POST | `/api/office/sheets/:id/pivot-tables` | 新建 `{sheetId?, name?, source:{sheetId,range}, rows, columns?, values, filters?, calculated?, fieldOptions?, expanded?}` → `{sheetId, sheetName, pivotTable}`（201）。**Batch 4**：`calculated` 为 `[{label, formula}]`（≤10；公式如 `预算-已用`、`SUM(已用)/SUM(预算)`，可带或不带 `=` 前缀；引用非法/语法错误 → 400 `invalid_calculated`）。**Batch 14**：`expanded` 为行层级已展开父级路径数组（≤200，[] = 全部折叠；缺省全部展开） |
| PATCH | `/api/office/sheets/:id/pivot-tables/:pid` | 局部更新 name/source/rows/columns/values/filters/**calculated**/**fieldOptions**/**expanded**；传 `calculated: []` 清除计算字段、`fieldOptions: {}` 清除字段设置、`expanded: null` 清除展开状态（回到缺省全部展开）、`expanded: []` 全部折叠；`sheetId` 可把透视表移到另一张工作表 |
| DELETE | `/api/office/sheets/:id/pivot-tables/:pid` | 删除（不存在 → 404） |
| GET | `/api/office/sheets/:id/pivot-tables/:pid/preview` | 现算矩阵 `{sheetId, sheetName, pivotTable, matrix, refreshedAt, fieldOptions, revision}`（行/列/值/合计 + meta + 行层级 `matrix.hierarchy`；有计算字段时 `matrix.calculated = {fields, cells, rowTotals, colTotals, grandTotal}`；**Batch 13：`refreshedAt` 为本次计算的服务器时间、`fieldOptions` 为字段高级设置、`revision` 为当前工作簿版本，均不落库**；**Batch 14：多行字段时 `matrix.hierarchy = {fieldCount, nodes[], expanded[], defaultExpanded, visibleRowCount, collapsedCount}`，`matrix.rows` 只含祖先全展开的叶子行（折叠父级聚合值在 node.cells/rowTotals 中），`meta.visibleRows` 为可见叶子数**） |
| POST | `/api/office/sheets/:id/pivot-tables/:pid/refresh` | **Batch 13**：刷新透视表（只读重算）→ `{...preview, refreshedAt}`；**不写工作簿、不推进 revision**；可带 `expectedRevision`（body 或 `if-match` 头），过期 → 409 `revision_conflict`，用于面板「刷新」按钮在并发编辑后提示重新加载 |
| GET | `/api/office/sheets/:id/pivot-tables/:pid/export?format=csv` | 透视结果 CSV 下载（UTF-8 BOM + RFC5987 文件名；含计算字段列；其它格式 → 400） |
| GET | `/api/office/sheets/:id/find?q=&sheetId=` | 查找（原始输入 + 显示值，最多 200 条） |
| POST | `/api/office/sheets/:id/replace` | `{find, replace, all?, sheetId?}`（不替换公式） |
| GET | `/api/office/sheets/:id/export?format=xlsx\|csv\|tsv\|html\|json&sheet=` | 导出下载（`Content-Disposition` 同时带 ASCII fallback 与 RFC5987 中文名）。XLSX 会写入条件格式、数据验证与备注批注；无法写入的内容（图表、筛选、非法规则等）会放进 `X-Export-Warnings` 响应头（`encodeURIComponent(JSON.stringify(string[]))`），没有警告时不带该头。 |
| POST | `/api/office/sheets/import` | 导入 CSV / XLSX：`{title?, csv?, xlsxBase64?, sheetName?, folderId?}` → `{id, item, revision, sheets, warnings}` 新建工作簿。**Batch 4**：XLSX 保留样式（字体/颜色/字号/对齐/换行/边框）、数字格式、列宽行高、合并、冻结窗格、工作表顺序与名称、公式原文；不支持的图表/图片/条件格式/数据验证返回中文 `warnings: string[]`（导入成功，不中断） |

共享端点（`/api/office/capabilities`、`/overview`、`/search`、`/folders`）会自动
收录本应用：`search`/`stats` 在 `manifest.ts` 中实现，文件夹复用 `office_folders`。

### 4.1 revision 乐观并发（Round 5）

- **读取**：列表/详情/搜索/统计/区域读取都返回 `revision`（`item.revision`；
  `GET /:id` 与 `GET .../range` 另有顶层 `revision`）。
- **写入**：所有 mutating 端点接受可选 `expectedRevision`，来源优先级：
  1. JSON body 字段 `expectedRevision`；
  2. HTTP 头 `if-match` 或 `x-office-revision`（形如 `3`、`"3"`、`W/"3"` 都可）。
- **语义**：服务端在同一 SQLite 事务里先校验 `expectedRevision`，一致才写内容并把
  `revision + 1`；成功响应带**顶层 `revision`** 与 `item.revision`（新值，便于链式写入）。
- **冲突**：`409` + `{ ok:false, code:"revision_conflict", error, revision:<当前版本> }`，
  本次写入**完全不落地**（内容/索引时间都不变）。`error` 为中文并包含你的版本与当前版本，
  客户端应重新 `GET` 后基于新版本重写。
- **兼容**：不带 `expectedRevision` 的调用保持 last-writer-wins，但仍会 `revision + 1`；
  `duplicate`/新建/导入不修改原表，从 `revision = 1` 开始；彻底删除没有「新 revision」
  （事务内校验后删除）。
- 前端编辑器（`Editor.tsx`）在加载/每次写响应后记录 revision，600ms 防抖的整本 PATCH
  content 自动带 `expectedRevision`；遇到 409 自动重新拉取工作簿（尽量保留选区与活动
  工作表）、更新 revision、停止用旧版本重试，并提示「内容已在别处更新，已加载最新版本」，
  状态栏保存状态显示「已刷新」；状态栏 `data-testid="sheets-revision"` 显示当前版本。

## 5. Agent 工具（插件 `office_sheets`）

43 个工具全部带完整 JSON Schema、中文说明（描述 ≤ 90 字，字段说明 ≤ 30 字）与
risk；写操作返回受影响区域与关键计算结果。规格 JSON 合计 **25982 字符（预算 32200）**。
Batch 7 起 AI 建议类能力只经 HTTP + 前端暴露（避免把大段数据塞进工具调用），
图表工具只扩展 `showDataTable` / `trendline` 两个参数；Batch 8/9 同样不新增工具，
Batch 9 只扩展图表类型枚举/热力色阶与条件格式增强参数；Batch 10 新增 1 个
`sheets_clean`（确定性清洗，不调用模型；AI 建议/图表推荐仍不暴露为工具）；
Batch 12 新增 1 个 `sheets_ai_format`（批量应用条件格式建议，≤10 条、写操作带
protection/expectedRevision），并给 `sheets_filter_view` 增加 `conditions` / `logic`
参数（工具总数 42 → 43，spec 预算 31000 → 32200）；Batch 13 **不新增工具**，只给
`sheets_pivot_table` 增加 `fieldOptions` 参数与 `action=refresh`、给 `sheets_comment`
增加 `attachments` 参数（实测 25982 字符，预算 32200 不变）。Batch 14 **不新增工具**
（仍 43 个），给 `sheets_add_chart` / `sheets_update_chart` 的 `trendline` 增加
`polynomial` / `exponential` / `logarithmic` 与 `order`（2–3 阶），给
`sheets_pivot_table` 增加 `expanded`（行层级展开路径 ≤200 个）参数，spec 预算仍 32200
（实测 25982 字符）。Batch 15 **不新增工具**（仍 43 个），给 `sheets_update_sheet` 增加
`outline` 分组分级写法、给查找/替换工具增加正则/区域/大小写/整格参数。Batch 16
**不新增工具**（仍 43 个），只给 `sheets_update_sheet` 增加 `printSetup` 参数（打印区域、
顶端标题行/左端标题列、页边距、纸张、方向、缩放 fit 或 50–200%、主题、网格线/行列标题/
页码开关；null 清除），spec 实测 **27593 字符（预算 32200）**，Batch 16 起测试阈值按 **34400** 守护。

Round 5 起，**高风险写工具**（`sheets_write_range` / `sheets_write_formulas` /
`sheets_clear_range` / `sheets_format_range` / `sheets_sort_range` / `sheets_replace` /
`sheets_insert_rows` / `sheets_delete_rows` / `sheets_insert_cols` / `sheets_delete_cols` /
`sheets_merge_cells` / `sheets_update_sheet` / `sheets_delete_sheet` / `sheets_add_chart` /
`sheets_update_chart` / `sheets_conditional_format` / `sheets_set_validation` / `sheets_cell_note` /
`sheets_comment` / `sheets_pivot_table` / `sheets_sparkline` / `sheets_filter_view` / `sheets_image` /
`sheets_protect` / `sheets_transform` / `sheets_trash` / `sheets_restore` / `sheets_delete` /
`sheets_history` / `sheets_sheet_copy` / `sheets_clean` / `sheets_ai_format`）
都支持可选 `expectedRevision` 参数。读工具
（`sheets_list` / `sheets_search` / `sheets_get_workbook` / `sheets_read_range` /
`sheets_find`）在返回文本中给出 `revision=N`，Agent 可在写前先读、写时回传；版本过期时
工具返回 `isError` 的中文文本（含「已在别处更新」与当前版本号），不会静默覆盖用户或
其他窗口刚写入的内容。写成功时返回文本也包含新 `revision=N`，便于链式写入。

| 工具 | risk | 用途 |
|---|---|---|
| `sheets_list` | read | 列出表格（可按收藏/回收站/文件夹过滤） |
| `sheets_search` | read | 按标题与单元格内容搜索表格 |
| `sheets_create` | write | 新建表格（可选模板/工作表） |
| `sheets_import` | write | 把 CSV / xlsxBase64 导入为新的在线表格 |
| `sheets_get_workbook` | read | 读取工作表结构、行列用量、公式错误摘要 |
| `sheets_read_range` | read | 读取区域的输入/公式/计算值 |
| `sheets_write_range` | write | 批量写入值（`=` 开头为公式，null 清空） |
| `sheets_write_formulas` | write | 批量写入公式 |
| `sheets_format_range` | write | 设置字体/颜色/对齐/**数字格式（预设或自定义格式串）**/边框 |
| `sheets_clear_range` | write | 清除区域内容或格式 |
| `sheets_add_sheet` | write | 新增工作表 |
| `sheets_update_sheet` | write | 重命名/冻结/宽高/顺序/**隐藏行列/分组折叠/套用表格格式（tableRanges）/隐藏或显示工作表（hidden）/打印设置（printSetup：区域、顶端标题行/左端标题列、页边距、纸张、方向、缩放 fit 或 50–200、主题、网格线/行列标题/页码；null 清除）** |
| `sheets_sheet_copy` | write | **Batch 5**：复制工作表（copy，含内容/样式/图表/透视表，返回新表 id）或隐藏/显示工作表（hide / show） |
| `sheets_delete_sheet` | write | 删除工作表（至少保留一个） |
| `sheets_insert_rows` / `sheets_delete_rows` | write | 插入 / 删除行 |
| `sheets_insert_cols` / `sheets_delete_cols` | write | 插入 / 删除列 |
| `sheets_merge_cells` | write | 合并 / 取消合并 |
| `sheets_sort_range` | write | 按区域内某列排序 |
| `sheets_find` | read | 查找文本或公式 |
| `sheets_replace` | write | 查找替换文本（不改公式） |
| `sheets_add_chart` | write | 添加图表（**Batch 9：15 种类型**：条形/柱状/折线/面积/饼/散点/雷达/组合/**漏斗/仪表盘/树状/气泡/瀑布/子弹/热力**；**Batch 7 支持 `showDataTable` 数据表与 `trendline {type,period,color}` 趋势线**；**Batch 9 支持热力 `colorScale`**；**Batch 14 趋势线增加 `polynomial`（`order` 2–3）/`exponential`/`logarithmic`**） |
| `sheets_update_chart` | write | **Batch 2**：修改已有图表类型（含 Batch 4/9 的新类型）/数据区域/标题/图例/数据标签/配色/数据表/趋势线/热力色阶（局部更新，不改其它配置；**Batch 14 支持新趋势线类型与 `order`**） |
| `sheets_image` | write | **Batch 2**：单元格图片/浮动图片列表、设置单元格图片、删除、新增浮动图片、删除浮动图片 |
| `sheets_protect` | write | **Batch 2**：工作表保护设置/解除/查看（structure / range + ranges/locked/message）；**Batch 5：密码（password / currentPassword）与解锁（action: unlock）** |
| `sheets_transform` | write | **Batch 2**：数据工具——分列（分隔符/固定宽度 widths）与删除重复项（按列组合，返回删除数/结果区域/预览） |
| `sheets_clean` | write | **Batch 10**：确定性清洗区域文本（去首尾空格/合并空格/不可见字符/全角转半角/数字文本/日期统一；可选 `percent` 百分比转小数），不调用模型；返回变更统计、操作计数与前后预览，支持 expectedRevision |
| `sheets_ai_format` | write | **Batch 12**：批量应用条件格式建议（`rules: [{range, rule, reason?}]`，≤10 条；规则 8 种类型走白名单校验，非法建议跳过；一次写入、一次 revision+1；区域保护校验 + `expectedRevision`）。AI 建议本身走 `POST /ai action=suggestConditionalFormat`（只读） |
| `sheets_history` | write | **Batch 3**：历史版本——列表 / 手动存版 / 预览 / 恢复（action: list / create / preview / restore；恢复递增 revision，支持 expectedRevision） |
| `sheets_formula_audit` | read | **Batch 3**：公式校验——扫描所有公式，返回语法错误/未知函数/不存在的工作表/#REF! 等错误值的中文问题清单 |
| `sheets_conditional_format` | write | 条件格式增删改查：8 种规则（cellIs / textContains / duplicate / **dataBar（Batch 9：direction/barStyle/border/negativeColor）/ colorScale / iconSet（Batch 9：7 种图标集 + thresholds/thresholdType）/ rank（Batch 9：percent 前/后 N%）/ custom**） |
| `sheets_sparkline` | write | 迷你图列表/设置/删除（action: list / set / delete；line / column / winloss） |
| `sheets_filter_view` | write | 命名筛选视图列表/创建/更新/删除/应用/退出（action: list / create / update / delete / apply / clear；apply 不改原筛选）；**Batch 12：`conditions`（多列条件，列号 1 起）+ `logic`（and/or）参数** |
| `sheets_set_validation` | write | 数据验证设置/清除/查看（list / number / textLength） |
| `sheets_cell_note` | write | 单元格备注设置/清除/查看（action: set / clear / list） |
| `sheets_comment` | write | **Batch 6**：单元格/区域评论线程列表/新建/回复/解决/删除（action: list / create / reply / resolve / delete；支持 tab/ref/未解决筛选与 author；评论不推进 revision，写前读 revision 可择机传 expectedRevision）；**Batch 13：`attachments` 图片 URL 数组（≤4 张、单张 ≤5MB，png/jpeg/webp/gif；创建评论/回复都支持，返回与列表文本带图片数量）** |
| `sheets_pivot_table` | write | 数据透视表列表/新建/修改/删除/预览/**刷新**/导出 CSV（action: list / create / update / delete / preview / refresh / export；**Batch 4 支持 `calculated: [{label, formula}]` 计算字段**；**Batch 13：`fieldOptions` 字段高级设置（行/列字段 sort/filter/topN），refresh 只读重算返回计算时间与结果行数、可带 expectedRevision**；**Batch 14：`expanded` 行层级展开路径（≤200；create/update 透传，[] 全部折叠），预览文本含行层级摘要与父级聚合行**；返回行列数、聚合字段、计算字段与前几行示例；结果 CSV 导出；整本 XLSX 导出会用原生透视表承载） |
| `sheets_export` | write | 导出为 xlsx/csv/tsv/html/json 并返回下载接口地址（XLSX 含原生 Excel 图表与透视表） |
| `sheets_duplicate` | write | 复制表格 |
| `sheets_trash` | write | 移入回收站 |
| `sheets_restore` | write | 从回收站恢复 |
| `sheets_delete` | dangerous | 彻底删除（不可恢复） |

工具经既有工具网关执行：插件页可单独开关 `office_sheets` 或单个工具，
调用会写入 `tool_calls` 审计表并受既有权限/预算约束。

> **Batch 3 新增 2 个工具**（`sheets_history` / `sheets_formula_audit`），并给
> `sheets_update_sheet` 增加 `tableRanges` 参数；工具总数 37 → 39，spec 预算 19600 → 22000
> （当时实测 20598 字符（预算 22000），仍保持精简）。
>
> **Batch 4 不新增工具**（仍 39 个），只扩展既有参数：`sheets_pivot_table` 增加
> `calculated: [{label, formula}]`（≤10 个）；`sheets_add_chart` / `sheets_update_chart`
> 的 `type` 枚举扩到 11 种（新增 `funnel` / `gauge` / `treemap`）；`sheets_format_range`
> 的 `style.numberFormat` 支持自定义格式串（如 `#,##0.00`、`0.00%`、`¥#,##0`、`0.0"万"`）。
> `sheets_import` 的返回文本会追加「导入提示」列出 XLSX 无法保真的内容（图表/图片/
> 条件格式/数据验证）。spec 预算 22000 → **23600**，实测 **20920 字符（预算 23600）**，
> 测试阈值按「实测 + 400」守护（`SHEET_TOOLS` 39 个，工具名不变）。
>
> **Batch 5 新增 1 个工具**（`sheets_sheet_copy`：copy / hide / show），并给
> `sheets_protect` 增加 `password` / `currentPassword` / `action=unlock`，给
> `sheets_update_sheet` 增加 `hidden`；工具总数 39 → **40**，spec 预算 21320 → **22800**，
> 实测 **21588 字符**（测试阈值按 22800 守护；工具名全局唯一）。
>
> **Batch 6 新增 1 个工具**（`sheets_comment`：list / create / reply / resolve / delete），
> 含单元格/区域 ref 校验（`ref` 走服务端 `parseSheetRange` 归一化并校验工作表范围），
> 评论正文为纯文本（图片附件/框选标注不在本轮）；
> 工具总数 40 → **41**，spec 预算 22800 → **24200**，实测 **22406 字符**（测试阈值按
> 24200 守护；工具名全局唯一）。评论工具与 HTTP 端点共用同一服务实现，写操作不递增
> revision，但同样校验工作簿/工作表存在与 `expectedRevision`（过期返回中文 isError）。
>
> **Batch 7 不新增工具**（仍 41 个），只扩展 `sheets_add_chart` / `sheets_update_chart`：
> 新增 `showDataTable: boolean` 与 `trendline: {type: "linear"|"movingAverage"|"none", period?: 2–20, color?}`
> 参数（`none` / null 清除趋势线）；工具返回文本会带「含数据表 / 线性趋势线 / 移动平均趋势线（N 期）」摘要。
> spec 预算 24200 → **25600**，实测 **23125 字符（预算 25600）**，测试阈值按 25600 守护。
> AI 助手**不暴露为 Agent 工具**：它需要把最多 500×20 的单元格数据作为上下文，走
> `POST /api/office/sheets/:id/ai`（只读、不推进 revision）更合适，也避免 prompt 预算失控。
>
> **Batch 8 不新增工具**（仍 41 个），只更新 `sheets_export` 的中文说明：「导出为
> xlsx/csv/tsv/html/json 并返回下载接口；XLSX 含原生 Excel 图表」。工具规格 JSON 合计
> 23134 字符（预算 26600）；导出参数（id / format / sheetId）与 HTTP 端点完全不变，
> 图表/趋势线/截断信息仍走原有 `X-Export-Warnings` 响应头与工具返回文本的「未写入」段落。
>
> **Batch 9 不新增工具**（仍 41 个），扩展既有参数：`sheets_add_chart` / `sheets_update_chart`
> 的 `type` 枚举扩到 **15 种**（新增 `bubble` / `waterfall` / `bullet` / `heatmap`），并新增
> `colorScale: string[]`（热力图 2/3 色，传 null 清除；非法颜色丢弃）；`sheets_conditional_format`
> 新增 `iconSet`（7 种）、`thresholds`、`thresholdType`、`direction`、`barStyle`、`border`、
> `negativeColor`、`percent` 参数，`sheets_update_chart` 同样支持 `colorScale`。
> spec 预算 26600 → **28200**，实测 **23697 字符（预算 28200）**，测试阈值按 28200 守护。
> 工具返回摘要会带「15 种图表 / 热力色阶 / 数据条从右向左·实心·带边框 / 图标集 5 箭头
> （百分比 10/20/30/40）/ 前 20%」等中文说明；气泡图需要 3 列数据（X/Y/大小），
> 数据区域不足时工具返回中文 isError。
>
> **Batch 10 新增 1 个工具**（`sheets_clean`：确定性文本清洗，不调用模型），工具总数
> 41 → **42**，spec 预算 28200 → 29800；**Batch 11 再放宽到 31000**，实测
> **24131 字符（预算 31000）**，测试阈值按 **31000** 守护。AI 建议类动作（含新增的 `suggestChart` 图表推荐）与「执行清洗」按钮里的
> HTTP 端点仍不进入工具列表：模型推荐需要区域上下文、清洗执行需要前端确认/撤销，
> 走 HTTP + 前端更合适；Agent 侧的清洗用 `sheets_clean`（与 `/clean` 端点共用
> `service.cleanRangeOp`）。
>
> **Batch 11 不新增工具**（仍 **42** 个），只更新 `sheets_export` 的中文说明：「导出为
> xlsx/csv/tsv/html/json 并返回下载接口；XLSX 含原生 Excel 图表与透视表」。spec 预算
> 29800 → **31000**，实测 **24131 字符（预算 31000）**，测试阈值按 31000 守护。透视表写入
> 由导出后处理自动完成（无新参数）；计算字段无法原生映射、超过 10 个透视表、
> `pivotCacheRecords` 超 5000 行都会通过 `X-Export-Warnings` 与工具返回文本的「未写入」
> 段落透出；`expectedRevision` 语义不变（导出仍是只读操作）。

## 6. 公式引擎

### 6.1 语法

- 字面量：数字、字符串（`"a""b"` 转义）、布尔 `TRUE/FALSE`、错误字面量、空参数；
- 引用：`A1`、`$A$1`、区域 `A1:D20`、整列 `A:A` （按工作表实际行数展开）、
  跨表 `Sheet1!A1` / `'我的 表格'!A1:B2`、命名区域；
- 运算符（优先级从高到低）：`%`（后缀）、一元 `+ -`、`^`、`* /`、`+ -`、`&`、
  比较 `= <> < <= > >=`；括号；`^` 与 Excel 一样左结合，`-2^2 = 4`；
- 函数调用 `NAME(args…)`，支持省略参数。

### 6.2 错误值

`#DIV/0!`（除零）、`#VALUE!`（类型/语法错误）、`#REF!`（无效引用/被删除的引用）、
`#NAME?`（未知函数或名称）、`#N/A`（查找未命中）、`#NUM!`（数值溢出/参数非法）、
`#NULL!`（保留）、`#CIRC!`（**本引擎的循环引用错误**，沿依赖链向上传播）、
`#SPILL!`（**Batch 5：动态数组 spill 目标被占用/多个数组重叠/超出工作表范围**）。
错误值在算术/比较/文本连接中会向上传播；`IFERROR` / `IFNA` 可拦截。

### 6.3 函数表（116 个）

| 类别 | 函数 |
|---|---|
| 动态数组（Batch 5） | `UNIQUE SORT FILTER SEQUENCE`（返回矩阵并自动 spill；裸区域 `=A1:B3` 也返回矩阵） |
| 数学与聚合 | `SUM AVERAGE MIN MAX COUNT COUNTA COUNTBLANK MEDIAN LARGE SMALL RANK SUMPRODUCT PRODUCT` |
| 数学 | `ROUND ROUNDUP ROUNDDOWN ABS SQRT POWER MOD INT CEILING FLOOR SIGN TRUNC QUOTIENT LOG LN EXP PI` |
| 逻辑 | `IF IFERROR IFNA AND OR NOT XOR TRUE FALSE ISBLANK ISNUMBER ISTEXT ISERROR ISERR ISNA ISLOGICAL ISEVEN ISODD NA IFS SWITCH` |
| 文本 | `CONCAT CONCATENATE TEXTJOIN LEFT RIGHT MID LEN TRIM UPPER LOWER PROPER SUBSTITUTE REPLACE FIND SEARCH TEXT VALUE REPT TEXTBEFORE TEXTAFTER EXACT CHAR CODE CLEAN` |
| 日期时间 | `TODAY NOW DATE YEAR MONTH DAY HOUR MINUTE SECOND WEEKDAY EDATE EOMONTH DATEDIF DAYS WEEKNUM DATEVALUE TIME NETWORKDAYS WORKDAY` |
| 查找引用 | `VLOOKUP HLOOKUP XLOOKUP INDEX MATCH CHOOSE ROW COLUMN ROWS COLUMNS LOOKUP XMATCH` |
| 条件聚合 | `SUMIF SUMIFS COUNTIF COUNTIFS AVERAGEIF AVERAGEIFS` |

**Batch 3 新增 32 个函数**（与 Excel 语义对齐；文本/空值/错误值按 Excel 规则处理）：- 查找：`LOOKUP`（向量/数组形式，升序近似匹配）、`XMATCH`（精确/精确或更小/精确或更大，线性正/反向搜索）；
- 日期：`DATEDIF`（Y/M/D，start > end 返回 `#NUM!`）、`DAYS`、`WEEKNUM`（mode 1/2）、
  `DATEVALUE`（`YYYY-MM-DD` / `YYYY/M/D` / 8 位数字）、`TIME`（24h 取模，负值 `#NUM!`）、
  `NETWORKDAYS` / `WORKDAY`（周一~周五 + 可选节假日区域/日期文本）；
- 文本：`TEXTBEFORE` / `TEXTAFTER`（instance 从 1 起，未命中 `#N/A`）、`EXACT`（区分大小写）、
  `CHAR` / `CODE`（1–255）、`CLEAN`（去控制字符）；
- 数学：`PRODUCT`、`SIGN`、`TRUNC`、`QUOTIENT`（除零 `#DIV/0!`）、`LOG` / `LN` / `EXP` / `PI`；
- 逻辑：`ISERROR` / `ISERR` / `ISNA` / `ISLOGICAL` / `ISEVEN` / `ISODD` / `NA`、
  `IFS`（懒求值，奇数参数 `#VALUE!`）、`SWITCH`（懒求值，可带默认值）。
- `TEXTJOIN` 的分隔符后可跟任意数量标量/区域参数（区域会被展开并可用 `ignore_empty` 跳过空串）；
  `IFERROR` / `IFNA` 仍可拦截所有新增函数的错误值。

条件聚合支持比较运算符（`">150"`、`"<>"`、`"<=3"`）与通配符（`*`、`?`、`~` 转义），
文本比较不区分大小写；日期使用 Excel 1900 序列号（`DATE(2024,1,31) = 45322`），
可通过数字格式 `date` / `yyyy-mm-dd` / `hh:mm:ss` 展示。

**Batch 5 新增 4 个动态数组函数**（函数总数 112 → **116**；返回矩阵并自动 spill，
详见 §7.23）：
- `UNIQUE(range)`：按首次出现顺序对**行**去重（单列区域即按值去重；多列时整行比较）；
- `SORT(range, index?, ascending?)`：按区域内第 `index` 列排序（1 起，≤矩阵列数且 ≤20），
  缺省第 1 列升序；`ascending=false` 降序；空白值始终排最后；稳定排序；
- `FILTER(range, conditionRange, ifEmpty?)`：`conditionRange` 行数必须与 `range` 一致，
  列数为 1 或与 `range` 相同；按行过滤（多列条件取 AND）；条件单元格里的错误值向上传播；
  无匹配时返回 `ifEmpty`（标量），没有 `ifEmpty` 返回 `#N/A`（Excel 的 `#CALC!` 不在本引擎错误码集合内）；
- `SEQUENCE(rows, cols?, start?, step?)`：生成 `rows × cols` 等差矩阵（缺省 1×1、start=1、step=1；
  rows≤50000、cols≤20、总格数 ≤100000，否则 `#NUM!`）。
- 裸区域引用作为值：`=A1:B3` 返回 3×2 矩阵并 spill；区域参与四则/连接/比较运算时按元素展开
  （标量广播，如 `=A1:A3>2` 得到布尔矩阵），可直接作为 `FILTER` 的条件参数。

### 6.4 依赖与循环引用

求值采用**按需递归 + 单次求值内缓存**：读取某个单元格时只展开它的依赖闭包，
memoize 结果；`visiting` 集合检测循环引用并返回 `#CIRC!`。区域（含整列 `A:A`）
按工作表实际行数展开，取数只遍历稀疏 `cells`，所以大表读取仍很快。
写操作不保留跨请求缓存，因此依赖失效自动发生。

### 6.5 行/列增删时的引用平移

`insertDeleteRows` / `insertDeleteCols` 会在一次写事务内对**整本工作簿**做引用平移：

- **单元格引用**：插入点及之后的引用右移/下移；删除区间内的引用变成 `#REF!`。
  例：在第 2 行插入一行，`=A2` → `=A3`，`=A1` 不变；删除第 2 行，`=A2` → `=#REF!`。
- **`$` 绝对引用**：保留 `$` 标记；但行列增删是「物理移动单元格」，被引用的单元格
  移动时坐标仍会一起更新（与 Excel 完全一致）。`$` 只在复制/填充时阻止相对偏移
  （见 §7.5）。
- **区域引用**：按区间语义联动——插入点落在区间内部时区间扩张（`A1:A3` 在第 2 行
  插入 → `A1:A4`）；删除与区间部分重叠时收缩（`A2:A5` 删第 2~3 行 → `A2:A3`）；
  整段被删除时输出 `#REF!`（并丢掉工作表前缀，如 `=SUM(数据!A2:A2)` → `=SUM(#REF!)`）。
- **整列引用**：`A:A` / `A:C` 随列增删整体平移（插入 B 列时 `A:A` 不变、`A:C` → `A:D`；
  删除 A 列时 `A:A` → `#REF!`）；行增删不影响整列引用。
- **跨表引用**：指向被编辑工作表的引用（`数据!A1:A3`、`'我的 表格'!A2`）同步平移，
  指向其它工作表的引用保持不变；工作表前缀只作用于紧随其后的引用
  （`=其他!A1+A2` 中的 `A2` 仍按本表平移）。
- **连带平移**：命名区域 `definedNames`、图表数据区域、条件格式区域、数据验证区域、
  持久化筛选区域（`range` 与 `column`）一起平移；区域整段被删除的条件格式/验证
  会被丢弃，筛选被清除。字符串字面量（`"A2"`）与错误字面量绝不被改写。

### 6.6 数字格式

单元格 `style.numberFormat` 支持三类写法（前后端共用同一套规则 `formatNumberValue` /
前端 `formatNumber`，导出与网格显示一致，`TEXT()` 函数复用该格式化器）：

1. **预设名**：`general`（常规）、`number`（千分位 2 位）、`percent`（百分比 2 位）、
   `currency`（人民币 2 位）、`date`（yyyy-mm-dd）、`text`，以及 Batch 4 别名
   `integer` / `decimal1` / `decimal2` / `thousands` / `thousands2` / `percent1` /
   `percent2` / `rmb` / `rmb2` / `shortDate` / `datetime` / `time` / `wan`
   （见 `formula.ts` 的 `NUMBER_FORMAT_PRESETS`，共 16 项）。
2. **常用格式串（≥12 种）**：`0`、`0.0`、`0.00`、`#,##0`、`#,##0.00`、`#,##0.000`、
   `0%`、`0.0%`、`0.00%`、`¥#,##0`、`¥#,##0.00`、`$#,##0.00`、`yyyy-mm-dd`、
   `m/d/yyyy`、`yyyy-mm-dd hh:mm`、`hh:mm:ss`、`0.0"万"`、`0 "次"`、`"¥"#,##0`。
3. **Excel 原生格式串**：多段「正;负;零;文本」取第一段；引号内文本（`"万"` / `"次"`）
   作为前缀/后缀字面量原样保留；`[Red]` 等颜色/条件段被忽略；`[$¥-804]` 货币段取符号；
   会计格式的 `_(` / `* ` 填充占位在导入时清洗。

语义：小数位由 `.` 后的 `0` 个数决定；`#,##` / `,` 触发千分位；`%` 把值 ×100 并追加 `%`；
货币符号（¥/￥/$/€/£）保留在数字前；日期/时间类格式按 1900 日期系统序列号渲染；
数字格式不影响计算，只影响显示与导出（XLSX 写入 `numFmt`）。
`cleanNumberFormat` 会去控制字符、归一空白、拒绝未闭合引号，并最多保留 120 字。

## 7. 条件格式、数据验证与筛选

### 7.1 条件格式

- **规则类型**（8 种）：
  - `cellIs`（`greaterThan` / `lessThan` / `equal` / `between` / `notBetween`）、
    `textContains`（包含文本，大小写不敏感）、`duplicate`（区域内非空显示值 ≥2 次）；
  - `dataBar`：数据条。`min` / `max` 阈值支持 `{type:"auto"|"min"|"max"|"number"|"percent"|"percentile", value?}`，
    缺省 auto；`positiveColor` / `negativeColor` 控制正负值颜色；**Batch 9：`direction`
    （`ltr` 左→右 / `rtl` 右→左）、`barStyle`（`gradient` 渐变 / `solid` 实心）、`border`
    （true 时画边框）**（`style` 仍用于命中单元格的 CellStyle 叠加，数据条样式读 `barStyle`；
    兼容旧数据把 `style` 写成字符串 `"gradient"/"solid"`）。前端用渐变/实心 div 从 0 点
    （负值向左、正值向右；`rtl` 整体镜像到右侧）绘制，比例按区域内数值 min/max 归一化；
  - `colorScale`：2 或 3 色色阶（`colors`），可选 `min` / `mid`（缺省 50 百分位）/ `max`
    阈值；前端按位置在颜色之间线性插值出背景色；
  - `iconSet`：**Batch 9 扩到 7 种**——`arrows3`（3 箭头）/ `traffic3`（3 交通灯）/
    `arrows4`（4 箭头）/ **`arrows5`（5 箭头）/ `ratings5`（5 星）/ `flags3`（3 旗标）/
    `traffic4`（4 交通灯）**；
    `thresholds` 长度 = 图标数 - 1 且必须升序，`thresholdType` 为 `percent`（0-100，
    相对区域 min/max）或 `number`（绝对值）；缺省阈值按图标数生成：3 图标 33/67、
    4 图标 25/50/75、5 图标 20/40/60/80；长度不符时回退缺省，非升序/百分比越界整条丢弃；
  - `rank`：前/后 N 项（`rank` 1-100、`rankDirection: top|bottom`）；**Batch 9：`percent:true`
    表示前/后 N%（名额 = max(1, ceil(非空数值个数 × N / 100))）**，按区域内数值排序着色；
  - `custom`：自定义公式（以 `=` 开头，≤200 字）。语义与 Excel 一致：公式写在应用区域
    左上角，按单元格相对偏移平移后逐格求值（`=A1>100` 表示「同行相对 A 列 > 100」）；
    `$` 锁定方向不动；**求值使用服务端公式引擎**（`translateFormulaRelative` +
    `createEvaluator`），结果 true / 非零数字视为命中并写入 `readRange.conditionalMatches`。
- **样式白名单**：只接受视觉属性 `bold` / `italic` / `underline` / `strike` /
  `color` / `bg` / `borderTop|Right|Bottom|Left`；`numberFormat`、对齐等非视觉
  字段在保存时被静默丢弃。dataBar/colorScale/iconSet 的视觉由图形表达，`style` 可省略。
- **优先级叠加**：条件格式数组顺序即优先级（越靠前越高）；同一区域内第一条命中
  的规则生效；多个条件格式重叠时，每个样式属性由优先级最高的命中规则决定，
  低优先级规则只补空缺属性。基准单元格样式在下，条件格式在上。
- **渲染**：前端 `Grid` 解析条件格式并预统计重复值/区域数值分布，逐格输出
  `visualFor()`（`style` / `dataBar` / `colorScale` / `iconSet` / `matched`），
  数据条用 `.sh-databar`（`data-testid="sheet-databar"`，**Batch 9：`data-direction`
  （ltr/rtl）、`data-solid`、`data-border` 与 `.sh-databar.solid`/`.sh-databar.bordered`
  样式**）、色阶用 `data-testid="sheet-colorscale"`、图标用 `data-testid="sheet-icon-set"`
  （**Batch 9：`data-icon-set` 图标集 id、`data-level`/`data-levels` 档位**）；不写回
  单元格 `style`，因此清除条件格式后手动格式原样恢复。
- **坐标平移**：行/列增删时区域随公式引用一起平移；整段被删除的规则自动丢弃。
- **上限**：每表 100 组、每组 20 条规则；区域会被裁剪到工作表范围内；自定义公式
  一次读取最多逐格求值 5000 个单元格（超出部分不返回命中，避免拖慢大表读取）。
- **UI**：工具栏「条件格式」（`data-testid="sheets-conditional-format"`）打开面板
  `data-testid="sheets-conditional-format-panel"`；规则类型下拉 `data-testid="sheet-cf-rule-type"`
  支持 8 种类型，参数区分别有 `sheet-cf-databar-fields` / `sheet-cf-colorscale-fields` /
  `sheet-cf-iconset-fields` / `sheet-cf-rank-fields` / `sheet-cf-custom-fields`；
  **Batch 9 控件**：`sheet-cf-databar-direction` / `sheet-cf-databar-style` /
  `sheet-cf-databar-border` / `sheet-cf-databar-negative-color`、
  `sheet-cf-iconset-type` / `sheet-cf-iconset-threshold-type` / `sheet-cf-iconset-thresholds`、
  `sheet-cf-rank-percent`（按百分比 N%）；列表展示已设置规则的摘要（含方向/实心/边框/
  图标集档位文案与前/后 N%）并可删除。
- **XLSX**：`cellIs` → cellIs、`textContains` → containsText、`duplicate` →
  `COUNTIF(...)>1` 表达式、`dataBar` / `colorScale` / `iconSet` → Excel 原生规则、
  `rank` → top10、`custom` → expression；**Batch 9：7 种图标集映射为 Excel 经典
  `3Arrows` / `3TrafficLights1` / `4Arrows` / `5Arrows` / `5Rating` / `3Flags` /
  `4TrafficLights`（阈值按 percent/number 写成 cfvo），数据条方向/边框/负值色写进
  `x14:dataBar` 扩展（`direction`/`border`/`gradient`/`negativeFillColor`），
  `rank.percent` → `top10 percent="1"`**；ExcelJS 写不了的细节（例如未显式实心但需要
  x14 的数据条）会在 `X-Export-Warnings` 中说明。

### 7.2 数据验证

- **类型**：`list`（下拉列表，`values` 去重、≤200 项）、`number`（数值范围）、
  `textLength`（按字符数，Unicode 计数）。
- **编辑拦截**：前端在单元格 / 公式栏提交时校验；非法值拒绝提交并显示
  `message`（缺省按类型生成中文提示），编辑态保留让用户修改。空白输入始终允许
  （与 Excel 的「忽略空值」一致）；公式输入放行（前端无法求值，结果由服务端计算）。
- **下拉箭头**：`list` 类型覆盖的单元格右侧渲染下拉箭头，点击后从候选值中选择
  并直接写入单元格。
- **服务端校验**：`service.checkCellValidation(sheet, ref, value)` 与
  `checkValidationValue(validation, value)` 是同一套规则的服务端实现（Agent/测试
  可复用）；`readRange` 返回与本区域相交的验证规则。
- **上限**：每表 200 条；区域裁剪到工作表范围；多条重叠时按定义顺序取第一条。

### 7.3 筛选持久化

- 模型：`SheetFilter { range, column(0-based), values?: string[], hideEmpty?: boolean }`，
  按「显示值」多选 + 可选隐藏空单元格行；`values` 去重、≤200 个。
- **多列条件叠加（Batch 12）**：
  - 新写法 `conditions?: Array<{column, values?, text?, hideEmpty?}>`（≤10 个）+
    `logic?: "and" | "or"`（缺省 and；AND = 全部条件满足才显示该行，OR = 任一满足即显示）；
  - 旧单列 `column / values / hideEmpty / text` **完全向后兼容**：读取时由
    `sheetFilterConditions()` 归一化成条件列表，单条件写入仍落旧单列形态；
  - 同一列允许出现多个条件：AND 时逐条同时满足（等价于条件合并），OR 时任一满足即可；
    完全相同的条件在归一化时去重；非法条件（空条件/非法文本操作符/越界列）被丢弃，
    全部非法视为清除；
  - 筛选引擎 `sheetFilterHiddenRows()` 是纯函数（服务端 `model.ts` 与前端 `utils.ts` 同语义）：
    按条件列表逐行判断，`hideEmpty`/`values`/`text` 同时满足才算可见；有 `autoFilter`
    时区域首行是表头、不参与隐藏；服务端 `readRange` 额外返回
    `filterHiddenRows: number[]`（0-based，服务端当前生效筛选的隐藏行，单次最多检查 5000 行）
    与 `filterConditionCount`，便于 Agent / 局部加载直接使用；
  - 行/列增删时条件列号与区域一起平移；被删除列的条件整条丢弃。
- 保存/清除：`PATCH /api/office/sheets/:id/tabs/:sheetId` 传 `filter` 保存、传
  `filter: null` 清除；没有任何条件视为无效（400）。
- 恢复：筛选取自工作簿 JSON，重新打开工作簿后自动恢复；`readRange` 的载荷也会
  带上当前 `filter`（便于局部加载）。
- 纯视图行为：筛选只隐藏行，不修改数据、不影响公式/导出/搜索；行/列增删时区域
  与列号随引用平移；XLSX 导出不写筛选状态，多列筛选会通过 `X-Export-Warnings`
  给出「最多 N 个条件，AND/OR 叠加」中文提示。
- 上限：一次最多记住 200 个候选值；一份筛选最多 10 个列条件。
- **筛选视图（Batch 1）**：见 §7.9；应用视图时 `readRange` 的 `activeFilter`
  是视图内筛选，`filter` 仍是工作表原本的持久化筛选；**Batch 12 起视图内筛选也支持
  多列 conditions + logic**。

### 7.4 单元格备注

- **模型**：`Cell.note?: string`（≤ 2000 字，NUL/控制字符被移除、首尾空白被裁剪；空备注等价于
  删除字段）。备注不参与公式/条件格式/数据验证，只影响展示与导出。
- **HTTP**：`GET .../notes`、`PUT .../notes/:ref`（`{text}`）、`DELETE .../notes/:ref`；
  地址支持 `$A$1` 写法并归一化成 `A1`。清空 text 与 DELETE 等价，都会删除备注；
  DELETE 一个没有备注的单元格返回 404。
- **UI**：工具栏「备注」或单元格右键「备注…」打开对话框（`data-testid="sheets-note"`），
  保存/清空；有备注的单元格右上角渲染橙色三角标记（`data-testid="sheet-note-indicator"`），
  `title` 显示备注全文，点击标记可再次编辑。
- **XLSX**：导出为 Excel 批注（`cell.note = { texts, author }`，落盘为 `xl/comments*.xml` +
  VML）；CSV/TSV/HTML 不含备注（纯文本格式没有批注概念），JSON 导出天然包含。
- **搜索**：备注文本进入 `text_content`，跨应用搜索可命中。
- **上限**：每格 2000 字；备注数量没有单独上限（受单元格数与 JSON 大小约束）。

### 7.5 复制粘贴与填充柄的公式相对引用重写

- **纯函数**（`web/.../utils.ts` 的 `translateFormula(formula, dRow, dCol)`）：
  - 相对引用平移：`=A1` 下移 1 行 → `=A2`；`$` 锁定的行/列不动（`$A1` / `A$1` / `$A$1`）；
  - 区域两端一起平移：`=SUM(A1:B2)` → `=SUM(B2:C3)`；整列 `A:C`、整行 `1:5` 只按对应方向平移；
  - 跨表引用不改表名，只平移后面的引用：`=Sheet2!A1` → `=Sheet2!A2`、
    `='我的 表'!B2` → `='我的 表'!C3`；带表名前缀且越界时丢掉前缀直接给 `#REF!`；
  - 字符串字面量（`"A1"`）、错误值（`#REF!`/`#N/A`）、函数名/命名区域绝不被改写；
  - 平移后行/列越界（<1 行、<0 列、超过 50000 行 / 200 列）变成 `#REF!`；
  - 非公式输入、零偏移原样返回。
- **内部复制/粘贴**：`Ctrl+C/X` 与右键「复制」会记录剪切板文本和来源左上角；粘贴到
  其它位置时若剪贴板文本与记录一致，就按「目标 - 来源」偏移对整块 TSV 的每个公式做
  `translatePasteMatrix` 重写（多单元格复制保持相对偏移）；外部应用粘贴的 TSV 保持原样。
- **填充柄**：选区右下角小方块（`data-testid="sheet-fill-handle"`）拖拽后按行/列方向扩展。
  纯函数 `buildFillSeries(sourceValues, direction, count)`（`utils.ts`）识别自动序列：
  数字等差（两个值即定步长）、日期（天步长 / 跨周末的工作日 / 月步长）、中文星期
  （`周一…` / `星期一…`）与月份（`一月…` / `1月…`）循环、文本后缀数字
  （`项目1` → `项目2`，保留 `A01` 的前导零）；识别不出规律或源含公式时按 Excel 循环
  平铺（`fillSourceFor`），公式用同一 `translateFormula` 重写；同时复制源单元格样式；
  **不复制备注**（与 Excel「批注不随填充复制」一致）。
- **与行列增删的区别**：复制/填充按 `$` 语义只调整相对部分；行/列插入删除是物理移动
  单元格，连 `$` 引用也会跟随（见 §6.5），两者互不冲突。

### 7.6 打印 / 另存为 PDF

- **Batch 16 起**：工具栏「打印」（`data-testid="sheets-print"`）打开**打印设置面板**
  （`sheet-print-panel`）：打印区域（整表 / 当前选区 / 自定义 range）、顶端标题行 / 左端标题列、
  页边距、纸张、方向、缩放（fit 或 50–200%）、主题（彩色/灰阶/深色）、网格线/行列标题/页码开关；
  「打印预览」先保存设置再 `GET /:id/print?sheetId=` 拿到分页切片，渲染多页缩略图
  （`sheet-print-thumbnail`，当前页高亮 + 页码；键盘 ←/→/PageUp/PageDown/Home/End 翻页，
  Shift 一次 5 页；Esc 关闭）；「打印」保存设置、等打印区按新设置渲染一帧后调用
  `window.print()`，浏览器/Electron 的系统打印对话框里选择「另存为 PDF」即可导出 PDF。
- **分页估算**（`print.ts#buildPrintPages`，纯函数）：打印区域缺省 = 已用区域（上限 2000 行 ×
  200 列，超出给中文 warning）；按纸张（A4 210×297 / Letter 215.9×279.4 / A3 297×420 mm）、
  方向、页边距（常规 19/17.8、窄 6.4、宽 25.4 mm）与缩放百分比，用默认列宽 26.46mm /
  行高 6.88mm 估算每页行列数；`titles.rows` / `titles.cols` 为每页重复的顶端标题行 / 左端标题列；
  `pages[]` 带 `pageIndex` / 主体行列区间 / `range` / 重复标题行列 / `pageLabel`（第 n / N 页），
  `rowPages × colPages = pageCount`（≤200 页，超出截断 + warning）；`fit` 按页宽缩放到
  50–100%（内容仍超宽时提示会分多页）。
- 网格是虚拟滚动的（屏幕 DOM 只有可见单元格），因此打印使用编辑器内独立的隐藏
  `.sh-print-area` 静态 `<table>`：每页一个 `.sh-print-page`，渲染该页主体 + 重复标题行/列，
  可选行列标题（A/B/C 与 1/2/3）与页码；未拿到分页预览时退化为整张已用区域单页
  （带标题：表格标题 + 工作表名 + 行列数）。
- `@media print` 只输出标题与表格：隐藏顶部应用 tab、编辑器头部/工具栏/公式栏/工作表
  标签/弹层/横幅/网格；**动态 `@page`** 由打印设置生成 `size` 与 `margin`（静态
  `@page A4 landscape` 作为降级默认）；`.sh-print-page { break-after: page }` 强制分页符；
  `thead` 使用 `display: table-header-group` 让重复标题行每页出现；
  `tr { page-break-inside: avoid }` 避免行被拆到两页；合并单元格在同一 section 内保留
  `rowspan/colspan`（跨标题/主体的合并退化为不合并）。
- 主题打印 CSS 保证可读：彩色 = 原样；**灰阶** = 表格与标题整体 `filter: grayscale(1)`；
  **深色** = 行列标题/重复标题用深色底 + 白字或深色字（正文保持白底深字），黑白打印机也清晰。
  网格线开关去掉单元格边框；行列标题开关隐藏 A/B/C 与 1/2/3；页码开关控制页脚「第 n / N 页」。
- 备注不打印全文，只在屏幕上以三角标记提示（保持纸张干净）；打印设置只影响打印/预览，
  **不写入 XLSX/CSV/TSV/HTML 导出**（JSON 是「工作簿定义快照」，与其他视图定义一样保留
  `printSetup` 字段）。
### 7.7 数据透视表（Round 4）

- **模型**：`SheetTab.pivotTables?: PivotTableDef[]`；数据源 `source: {sheetId, range}` 的首行必须是表头。
  行字段 1-3、列字段 0-2、值字段 1-6、过滤字段 0-5，每表 ≤20 个，id/名称自动去重；
  旧工作簿没有该字段，读取/保存完全兼容。
- **归一化**：跨表数据源支持工作表 id 或名称，也识别 `数据!A1:D100` 前缀；区域会裁剪到数据源
  工作表边界，并按「首行最后一个非空表头」裁掉尾随空列；行/列字段去重（大小写不敏感），
  值字段按「字段 + 聚合」去重；非法聚合/空字段被丢弃；找不到数据源、非法区域、没有行字段或
  值字段的定义被丢弃（服务层创建/更新时返回中文 400 而不是静默失败）。
- **计算引擎**（`pivot.ts`，纯函数、可独立测试）：`readPivotSource(workbook, source)` 读取首行表头
  与明细行（公式单元格用 `formula.ts` 现算，空单元格保持 null，错误值保留错误码）；
  `computePivot(sourceData, def)` 完成过滤 → 行分组 → 列展开 → 聚合 → 行列/总计。
  - 空表头命名成「列B」，重复表头追加「 (2)」并写入 `meta.warnings`；全空明细行跳过；
  - `sum` 忽略文本/布尔（全组无数值时 0）；`count` 计非空（错误值也算非空）；
    `average/min/max` 只统计数值、无数值时为空；数值聚合遇到错误值传播为 `#VALUE!`；
  - 过滤按单元格「显示值」匹配，空白用 `(空白)` 表示；未知字段丢弃并写 warning，
    行/值字段全部失效时抛中文错误；数值结果保留 10 位小数，避免浮点噪声出现在预览/导出；
  - 行/列键按显示值自然排序：数字优先、数字段按数值比较、文本按 Unicode 码点、`(空白)` 最后；
  - 输出 `{rowFields, colFields, valueFields, rowKeys, colKeys, rows, rowTotals, colTotals,
    grandTotal, meta}`；`meta` 含数据源、明细行数、分组数、跳过空行数与 warnings；
    10k 行计算通常 < 100ms（测试上限 2s）。
- **计算字段（Batch 4）**：`PivotTableDef.calculated?: [{id, label, formula}]`，每表 ≤10 个。
  - **语义：按聚合值计算**——先完成过滤 → 行分组 → 列展开 → 值聚合，再在**同一单元格的聚合值**
    上做四则运算，结果作为额外值列输出（不参与基础值字段、不改变 `meta.valueCount`）。
    行合计/列合计/总计分别用自己的聚合值计算。
  - **公式语法**：`+ - * / ( )`、数字、字段名、可选 `SUM(字段)` 包装、一元负号；公式可带或
    不带开头的 `=`（入库时去掉）。引用的字段必须是：该透视表 **值字段的数据源表头或显式
    label**（取对应聚合值），或 **行/列字段的数据源表头**（按求和参与计算）。
  - **空值/错误**：空聚合值按 0 参与四则运算；引用的聚合值带错误码时原样传播；
    除零返回 `#DIV/0!`；最终数值保留 10 位小数（中间结果不提前舍入）。
  - **校验**：保存/预览时解析公式；语法错误、引用不存在或不可引用的字段都会抛
    **中文 400 `invalid_calculated`**（不落库）：如「计算字段「结余」的公式无效：公式不完整」。
  - **归一化**：label/formula 必填、label 大小写不敏感去重、与值字段来源/别名重名的计算字段
    被丢弃（避免引用歧义）、id 去重、公式截断到 200 字；旧工作簿没有该字段完全兼容。
  - **输出**：`matrix.calculated = {fields, cells, rowTotals, colTotals, grandTotal}`，
    `cells[行][列][计算字段]`；CSV 导出在每列组合的值字段之后追加计算字段列与合计列；
    JSON 导出天然包含定义（**Batch 11 起 XLSX 会写成 Excel 原生透视表，但计算字段无法原生映射**，见 §7.33）。
  - **UI/工具**：`PivotPanel` 的「计算字段」区（`data-testid="sheets-pivot-calculated"`，
    输入框 `sheet-pivot-calculated-label` / `sheet-pivot-calculated-formula`）可增删改；
    `sheets_pivot_table` 的 `calculated` 参数在 create/update 时透传，预览文本包含计算字段与结果。
- **字段高级设置与刷新（Batch 13）**：`PivotTableDef.fieldOptions?: Record<字段名, {sort?, filter?, topN?}>`
  （键必须是行/列字段的数据源表头，≤20 个；未知字段/非法值归一化时丢弃，旧定义没有该字段完全兼容）。
  - `sort: "asc" | "desc"`：按**第一个值字段的聚合值**排序行/列成员（sum/count 恒有值，
    average/min/max 无数值时该成员排在最后）；聚合值并列时按显示值中文自然排序兜底；
    `sort:"none"`/缺省 = 按显示值自然排序（数字优先）。列字段排序影响 `colKeys` 顺序。
  - `filter: string[]`：只保留该字段这些显示值的明细行（≤100 个、去重；空白用 `(空白)` 匹配），
    与既有 `filters`（页筛选）是 AND 关系。
  - `topN: number`（1–100）：按第一个值字段的聚合值**降序**取前 N 个成员；行/列字段都生效，
    多个字段的 Top N 取交集；并列时按显示值自然排序，无聚合值成员排最后。
  - 顺序：页筛选 → `filter` 值筛选 → `topN` → 分组/聚合 → 排序；计算字段仍按最终聚合值计算，
    因此**排序 / 筛选 / Top N / 计算字段可组合**。全部明细行被过滤掉时 `meta.warnings` 给中文提示。
  - **刷新**：`POST /:id/pivot-tables/:pid/refresh` 只读重算，返回 `{...preview, refreshedAt}`；
    不写工作簿、不推进 revision；可带 `expectedRevision`（过期 → 409）。`preview` 响应也带
    `refreshedAt` / `fieldOptions` / `revision`。面板「刷新」按钮显示「最后刷新 HH:MM:SS · 结果 N 行」。
  - **UI**：`PivotPanel` 字段设置区（`data-testid="sheets-pivot-field-options"`）为每个行/列字段
    渲染排序下拉（`sheets-pivot-field-sort`）、值筛选多选（`sheets-pivot-field-filter`，
    候选为数据源前 100 个不同显示值，可 Ctrl/⌘ 多选、不选=全部）、Top N 数字
    （`sheets-pivot-field-topn`，1–100，非法值中文报错）；预览头显示排序/Top N 摘要
    （`sheets-pivot-field-options-summary`）与最后刷新时间（`sheets-pivot-refreshed-at`）。
  - **Agent**：`sheets_pivot_table` 的 `fieldOptions` 参数在 create/update 透传；新增
    `action=refresh`（返回计算时间、结果行数与 revision，支持 `expectedRevision`）。
  - **XLSX**：字段高级设置是在线预览的派生视图，Excel 原生透视表无法复现（只写原始缓存），
    导出时给中文 warning；透视结果 CSV 按设置计算。
- **HTTP**：`GET/POST /:id/pivot-tables`、`PATCH/DELETE /:id/pivot-tables/:pid`、
  `GET /:id/pivot-tables/:pid/preview`、`POST /:id/pivot-tables/:pid/refresh`、
  `GET /:id/pivot-tables/:pid/export?format=csv`。
  创建/更新会先计算一次做校验（字段/表头不合法直接中文 400，不落库）。
- **CSV 导出**：行字段 + 每个列组合 × 每个值字段（有列字段时再加行「总计」列），末尾「总计」行；
  单元格按 CSV 规则转义（引号/逗号/换行），UTF-8 BOM 保证 Excel 打开中文不乱码，
  文件名 `表格标题-透视表名.csv`。
- **UI**：工具栏「透视表」（`data-testid="sheets-pivot"`）打开面板；左侧已有透视表列表
  （名称 / 源区域 / 行 / 列 / 值摘要，预览 / 编辑 / 导出 CSV / 删除），右侧创建/编辑表单
  （数据源工作表与区域、读取表头后的字段候选、行/列输入、值字段与聚合、可选过滤条件）
  与结果预览表格（行头/列头/行合计/列合计/总计，数字右对齐，错误值红色）。
  `data-testid="sheets-pivot-panel"` / `"sheets-pivot-form"` / `"sheets-pivot-preview"`。
- **Agent**：`sheets_pivot_table`（action: list / create / update / delete / preview / export），
  返回行列数、聚合字段与矩阵前几行示例；export 返回下载接口地址。
- **XLSX（Batch 11）**：导出时由 `xlsx-pivots.ts` 后处理写成 **Excel 原生数据透视表**——
  每张透视表一个新工作表（pivotCacheDefinition/pivotCacheRecords/pivotTable 部件 + rels/
  Content-Types + workbook `<pivotCaches>`，`refreshOnLoad=1`，Excel 打开即按数据源区域
  刷新渲染）。行/列字段、5 种聚合、行列总计、父子级小计布局、单值/多值页筛选都会映射；
  **计算字段无法原生映射 → 跳过并中文 warning**（在线预览与透视结果 CSV 仍包含），
  详见 §7.33 与 §9 已知限制。

### 7.8 迷你图（Batch 1）

- **模型**：`SheetTab.sparklines?: SparklineDef[]`，每个迷你图有宿主单元格 `ref`（单格，
  如 `A10`）、数据源 `sourceRange`（同一工作表的单行或单列，2–200 个点，且不能包含
  宿主单元格）、类型 `line`（折线）/ `column`（柱形）/ `winloss`（胜负，以 0 为基线）、
  可选 `color` 与 `showMarkers`；每表 ≤100 个，id 与宿主单元格自动去重。
- **归一化**：非法 ref / 跨表数据源 / 多行多列 / 少于 2 点 / 宿主落在数据源内 → 丢弃；
  旧工作簿没有该字段时完全兼容。
- **HTTP**：`GET/POST /:id/sheets/:sheetId/sparklines`、`DELETE .../sparklines/:sparklineId`
  （按 id 或宿主单元格删除）；POST 同一宿主或同一 id 视为更新，返回 `updated`。
- **渲染**：`Grid` 在宿主单元格内渲染 SVG（`data-testid="sheet-sparkline"`，带
  `data-type` / `data-source`），折线用 path、柱形/胜负用 rect（负数红色），尺寸随
  单元格宽高缩放，随网格滚动；数据源数值由 `sparklineValues()` 从当前计算值提取。
- **UI**：工具栏「迷你图」（`data-testid="sheets-sparkline"`）或单元格右键「插入迷你图…」
  打开对话框（宿主/数据源/类型/颜色/数据点）；右键「删除迷你图」移除；对话框
  `data-testid="sheets-sparkline-panel"`、保存按钮 `data-testid="sheet-save-sparkline"`。
- **Agent**：`sheets_sparkline`（action: list / set / delete），返回宿主与数据源摘要。
- **XLSX**：Excel 迷你图需要扩展 XML，ExcelJS 不支持写入；导出时保留数据并在
  `X-Export-Warnings` 提示，JSON 导出保留完整定义。

### 7.9 筛选视图（Batch 1）

- **模型**：`SheetTab.filterViews?: FilterView[]`（≤30/表，名称去重）+ 可选
  `activeFilterViewId`。每个视图持有独立的 `SheetFilter`（区域/列/显示值/隐藏空值）。
- **语义**：`apply` 只写 `activeFilterViewId`，**不改动 `sheet.filter`**；前端/`readRange`
  在存在活动视图时使用视图筛选，退出视图（`clear`）后自动恢复工作表原筛选。
  删除正被应用的视图会同时退出视图；行/列结构变化使视图区域失效时自动删除该视图
  并退出。
- **HTTP**：`GET/POST /:id/sheets/:sheetId/filter-views`、
  `PATCH/DELETE .../filter-views/:viewId`、`POST .../filter-views/:viewId/apply`、
  `POST .../filter-views/clear`；重名 → 409 `duplicate_filter_view`，不存在 → 404。
- **UI**：筛选面板顶部「筛选视图」下拉（选中即应用）+ 名称输入 +「另存为视图」
  （创建并立即应用）+ 活动视图的「重命名 / 删除视图 / 退出视图」；横幅显示当前视图名，
  右侧按钮为「退出视图」；`data-testid="sheets-filter-views"` / `"sheet-save-filter-view"` /
  `"sheet-rename-filter-view"` / `"sheet-delete-filter-view"` / `"sheet-exit-filter-view"` /
  `"sheets-filter-view-exit"`。
- **Agent**：`sheets_filter_view`（action: list / create / update / delete / apply / clear）。

### 7.10 隐藏行列 + 分组折叠（Batch 1）

- **模型**：`hiddenRows?` / `hiddenCols?`（0-based 索引数组，去重排序，最多保留
  `count-1` 个，避免整表隐藏）+ `groups?`（`{orientation: row|col, start, end, collapsed}`，
  0-based 闭区间，至少 2 行/列，≤100 组/表）。
- **PATCH**：`PATCH /:id/tabs/:sheetId` 传 `hiddenRows` / `hiddenCols` / `groups`
  （数组或 `null` 清除）；非法分组（不足 2 行/列）与非法隐藏索引 → 400 中文错误。
- **渲染**：隐藏行按 0 高度、隐藏列按 0 宽度处理（与筛选隐藏行合并），表头跳过；
  分组在起始行号/列头上渲染 +/− 按钮（`data-testid="sheet-group-toggle-row"` /
  `"sheet-group-toggle-col"`，带 `data-collapsed`），折叠时隐藏组内成员、保留首行/首列
  作为「+」落点；右键菜单提供「隐藏本行 / 隐藏本列 / 取消隐藏行/列 / 组合选中行 /
  组合选中列 / 取消全部分组」。
- **平移**：插入/删除行列时隐藏索引、分组区间（以及迷你图、筛选视图区域）一起平移，
  被删除的隐藏项/整体被删除的分组自动移除。
- **XLSX**：隐藏行列写入原生 `hidden` 属性；分组写入 `outlineLevel` 并折叠隐藏组内行/列。

### 7.11 自动填充序列（Batch 1）

- **纯函数**：`buildFillSeries(sourceValues, direction, count)`，`direction` 为
  `down` / `up` / `right` / `left`，返回目标区域按屏幕顺序排列的值；识别规则：
  数字等差、日期（天/工作日/月）、中文星期/月份循环、文本后缀数字，其余循环复制；
  公式原样返回，由填充柄用 `translateFormula` 按相对引用重写。
- **日期口径**：日期间隔恒定为 1 天时按天续写；日期模式含周末跳跃（如周五→周一）
  且全部为工作日时按工作日续写；所有日期「日号相同、月份间隔恒定」时按月续写
  （月末日期按目标月最后一天裁剪，如 1/31 → 2/29）；格式（分隔符与前导零）沿用源值。
- **与填充柄集成**：`Editor.fillSelection` 逐行/逐列调用该纯函数，数字/日期/文本
  序列不再按选区循环平铺；含公式的行仍逐格 `translateFormula`，并立即保存一次以
  回填服务端计算结果。

### 7.12 单元格图片与浮动图片（Batch 2）

- **模型**：`SheetTab.cellImages?: CellImage[]`（≤200/表，每个宿主单元格最多一张）与
  `SheetTab.floatingImages?: FloatingImage[]`（≤50/表）。图片 `url` 支持
  `data:image/(png|jpeg|gif|webp);base64,...`（≤1,000,000 字符）、`http(s)://` 远程地址与
  `/api/office/files/<name>` 本地上传地址；单元格图片可选 `width`/`height`（8–4000px，缺省铺满
  单元格）与 `mode`（`cover` 裁剪填充 / `contain` 完整显示）；浮动图片坐标/尺寸为像素
  （x 0–100000、y 0–200000、w/h 16–4000）。
- **归一化**：非法宿主/越界 ref、非法 URL、重复宿主（保留第一张）、非法 id 一律丢弃；
  `floatingImages` 的负坐标收敛到 0、尺寸裁剪到合法区间。旧工作簿没有这些字段时完全兼容。
- **HTTP**：`GET/POST .../images/cells`、`DELETE .../images/cells/:imageId`（按 id 或宿主 ref）、
  `POST .../images/floating`、`PATCH .../images/floating/:imageId`、`DELETE .../images/floating/:imageId`；
  所有写操作支持 `expectedRevision`，返回新 `revision` 与当前图片列表。
- **行列增删锚点平移**：插入/删除行列时，单元格图片宿主 ref 随单元格移动，落在被删除行/列内的
  图片自动丢弃；浮动图片按「锚点像素边界」平移（行默认 26px、列默认 100px，自定义行高列宽生效），
  删除区间内的浮动图片贴到删除起点。
- **UI**：工具栏「📷 图片」打开对话框 `data-testid="sheets-image-panel"`：可选单元格图片/浮动图片、
  填 URL 或用文件选择器上传（`FileReader → data URL → POST /api/office/uploads`，得到可导出
  XLSX 的 URL），设置尺寸/填充方式/坐标；已有图片列表可删除。网格内单元格图片渲染为
  `data-testid="sheet-cell-image"`（有文本时右下角 22px 小图），点击打开图片预览
  `data-testid="sheets-image-preview"`；浮动图片渲染为 `data-testid="sheet-floating-image"`，
  可拖动移动、右下角 `sheet-resize-floating-image` 缩放、右上角 `sheet-delete-floating-image`
  删除（松手后一次性写回并自动保存）。
- **Agent**：`sheets_image`（action: list / set-cell / delete-cell / set-floating / delete-floating）。
- **XLSX**：data URL / 本地上传（经 `resolveImage` 读取 `files/office-uploads/`）的浮动图片用
  exceljs `addImage` 写入（锚点按像素近似映射到行列）；远程 URL、无法解析的图片与**单元格图片**
  （ExcelJS 不支持嵌入式图片）写入 `X-Export-Warnings`，JSON 导出保留完整定义。

### 7.13 工作表保护（Batch 2）

- **模型**：`SheetTab.protection?: { mode:"structure"|"range"; ranges?: string[]; locked?: boolean; message?: string }`。
  - `structure`：禁止插入/删除行列、合并单元格、重命名/重排/删除工作表（单元格编辑不受限）；
  - `range`：仅允许编辑 `ranges` 覆盖的单元格（≤30 个区域，空数组=整表只读）；
  - `locked:false` 表示保存保护设置但暂不生效；`message` 为命中保护时的自定义提示（≤200 字）。
- **服务端校验（每个写入口）**：`writeValues` / `writeFormulas` / `formatRangeOp` /
  `clearRangeOp` / `sortRangeOp` / `mergeCellsOp` / `insertDeleteRows` / `insertDeleteCols` /
  `updateTab`（改名/重排）/ `deleteTab` / `splitColumnOp` / `dedupeRowsOp` 都会先判定保护，
  命中时抛 **403 `protected`**（中文错误，含可编辑区域提示）；单次写操作可显式传
  `unlockProtection: true` 绕过，否则必须先通过 `PATCH /tabs/:sheetId {protection:null}` 解除。
  整本 `PATCH /:id {content}` 自动保存路径会**逐格对比**旧内容：range 保护下区域外的值/样式/
  备注变化、structure 保护下行列数/合并/表名变化都会被拒绝（同样可 `unlockProtection`）。
- **HTTP**：`PATCH /tabs/:sheetId` 传 `protection` 设置、传 `protection:null` 解除；
  `DELETE /tabs/:sheetId?unlock=1` 可显式绕过结构保护；写端点 body 均接受 `unlockProtection`。
- **Agent**：`sheets_protect`（action: set / clear / status；set 支持 mode/ranges/locked/message），
  所有写工具在保护下会返回中文 isError，Agent 应先 `status` 判断、必要时 `clear` 后再写。
- **UI**：工具栏「🔒 保护」打开面板 `data-testid="sheets-protect-panel"`（模式/可编辑区域/立即锁定/
  提示文案，可解除保护）；顶部横幅 `data-testid="sheets-protection-banner"` 显示状态并可一键解除；
  区域保护下区域外单元格渲染斜纹只读样式（`.sh-cell.readonly`、`data-readonly="1"`），双击/键入/
  粘贴/格式/删除/行列增删等入口都会先本地拦截并提示，保护下结构按钮同样被阻止。
- **并发**：保护状态是工作簿 JSON 的一部分，随 revision 一起持久化；乐观并发语义不变
  （带过期 expectedRevision 的写仍优先返回 409，且内容不落地）。

### 7.14 图表类型扩展与编辑面板（Batch 2）

- **类型（11 种）**：`bar` 横向条形图、`column` 纵向柱状图（旧 `bar` 的语义）、`line` 折线、
  `area` 面积、`pie` 饼图、`scatter` 散点、`radar` 雷达、`combo` 组合图（首个系列画柱、
  其余画线）；**Batch 4 新增** `funnel` 漏斗图（按值降序、顶宽 = 值/最大值、底宽接下一段，
  梯形自绘）、`gauge` 仪表盘（半圆刻度 π→2π、首值相对 [0, niceMax] 的比例驱动指针）、
  `treemap` 树状图（按值降序递归对半切分矩形，面积与值成正比、互不重叠）。
- **配置字段**：`ChartDef` 新增 `legend?`（缺省 true）、`dataLabels?`、`colors?`（≤10 个自定义
  系列色，覆盖默认调色板）、`xAxisTitle?` / `yAxisTitle?`、`stacked?`（柱/条/面积堆叠）。
  归一化时清洗颜色/标题长度/布尔值；旧工作簿的图表字段保持可用。
- **HTTP/服务**：`POST /charts` 与 `PATCH /charts/:chartId` 接受全部新字段（PATCH 为局部更新：
  未传字段保持原值）；新增 `listCharts`（服务层/工具摘要用）；`type` 非法 → 400。
- **渲染（`ChartSvg.tsx`）**：条形图（横向分类轴）、柱状图（纵向，支持堆叠）、折线/面积、
  饼图（数据标签百分比）、散点（首系列 X + 其余 Y）、雷达（环形网格 + 多边形系列）、组合
  （柱+线）、漏斗（递减梯形 + 行内标签）、仪表盘（圆弧底轨 + 刻度线 + 指针 + 中心值）、
  树状（矩形块 + 标签/数值，小矩形自动省略文字）；统一支持标题、图例、数据标签、自定义配色、
  轴标题与空数据占位。纯几何函数（`chartAxisScale` / `radarPoints` / `comboSeriesRoles` /
  `chartPalette` / `chartLabelText` / **`funnelSegments` / `gaugeGeometry` / `treemapRects`**）
  放在 `utils.ts`，可单独测试。
- **UI**：点击/双击网格中的图表打开编辑面板 `data-testid="sheets-chart-editor"`：类型
  `sheet-chart-type`、数据区域 `sheet-chart-range`、标题 `sheet-chart-title`、图例
  `sheet-chart-legend`、数据标签 `sheet-chart-datalabels`、堆叠 `sheet-chart-stacked`、颜色
  `sheet-chart-colors`、轴标题 `sheet-chart-xaxis` / `sheet-chart-yaxis`；保存 `sheet-chart-save`、
  删除 `sheet-chart-delete`。
- **Agent**：`sheets_update_chart`（id/chartId + type/range/title/legend/dataLabels/colors 等，
  局部更新，支持 expectedRevision）；`sheets_add_chart` 的 type 枚举为 11 种。
- **XLSX**：**Batch 8 起写入 Excel 原生图表**——柱/条 → `c:barChart`（barDir col/bar）、折线 →
  `c:lineChart`、面积 → `c:areaChart`、饼 → `c:pieChart`、散点 → `c:scatterChart`（xVal 数值）、
  雷达 → `c:radarChart`、组合 → 同一 plotArea 内 `c:barChart` + `c:lineChart`；标题/图例/数据标签/
  系列色/轴标题按 ChartDef 映射，数据引用为单元格区域可在 Excel 刷新。漏斗/仪表盘/树状图在
  Excel 经典图表空间没有对应类型，分别降级为条形/饼/柱状并给中文 warning；趋势线/数据表与
  超过 50 个图表的截断同样进 `X-Export-Warnings`（详见 §7.29）。

### 7.15 数据工具：分列 / 删除重复项 / 选择性粘贴（Batch 2）

- **分列（split）**：
  - 输入单列区域（如 `A2:A20` 或 `B:B`），`delimiter` 支持逗号/制表符/分号/竖线/任意自定义
    字面量，或传 `widths:[3,5,…]` 使用固定宽度模式；`target` 可指定输出起始单元格（缺省源位
    置），`trim` 控制是否去首尾空格；
  - 逐行按分隔符拆段（固定宽度按字符切片），数值段（无前导零）、`TRUE`/`FALSE` 自动转换类型；
    结果写入源列右侧并自动扩容工作表；返回 `{range, rows, columns, written, preview}`；
  - 上限：单次最多 100 列、行数受工作表上限约束；区域保护下输出区域必须可编辑（否则 403）。
- **删除重复项（dedupe）**：
  - 输入矩形区域与依据列（`columns` 为区域内 1 起的列号，缺省全部列），`header` 缺省 true；
    按依据列显示值组合识别重复，保留首行、删除其余行并把结果整体上移，尾部空行清除；
  - 返回 `{range(结果区域), rows(保留行数), written(保留数据行), deleted(删除行数), preview}`；
    区域外的数据/公式不受影响，区域保护下整块区域必须可编辑。
- **HTTP/Agent**：`POST .../transform` 与 `sheets_transform`（action: split / dedupe）共用同一服务
  实现；写操作支持 `expectedRevision`，保护下返回 403 `protected`。
- **选择性粘贴（纯前端）**：复制后从工具栏「数据」菜单或单元格右键菜单选择「仅值 / 仅格式 /
  仅公式 / 转置」，目标为当前选区左上角；纯函数 `transposeMatrix` / `valueMatrixFromCells` /
  `formulaMatrixFromCells` / `styleMatrixFromCells` 生成矩阵后写入本地工作簿并自动保存
  （公式文本照原样写入，不重写相对引用；需要公式偏移时用普通复制粘贴）。
- **UI**：工具栏「数据」菜单 `data-testid="sheets-data-menu"` → 分列对话框
  `data-testid="sheets-split-dialog"`（分隔符/自定义分隔符/输出起始单元格/trim + 前 5 行预览
  `sheet-split-preview-line`）、删除重复项对话框 `data-testid="sheets-dedupe-dialog"`（区域/依据
  列/表头 + 保留与删除行数预览）、选择性粘贴菜单容器 `data-testid="sheet-paste-special"` 与四项
  `sheet-paste-special-values|formats|formulas|transpose`（右键菜单同样提供）。
- **已知限制**：分列直接覆盖源列右侧内容（与 Excel 一致）；固定宽度按 Unicode 字符切片（不按
  像素）；删除重复项按「显示值」比较且不移动区域外公式引用；选择性粘贴不携带备注。

### 7.16 套用表格格式（Batch 3）

- **模型**：`SheetTab.tableRanges?: SheetTableRange[]`（每表 ≤20、区域两两不重叠）。每条包含
  `id` / `range`（本表矩形区域，如 `A1:D10`）、`style`（`blue` / `green` / `orange` / `gray` /
  `dark`）与 4 个开关：`headerRow`（默认 true）、`headerColumn`（默认 false）、
  `bandedRows`（默认 true）、`bandedColumns`（默认 false）。归一化时丢弃非法区域/非法 style/
  非矩形/整行整列引用/与已有区域重叠的条目，并做 id 去重；旧工作簿没有该字段完全兼容。
- **视觉规则**（渲染与 XLSX 导出共用 `tableRangeCellStyle`）：表头行/列 → 预设深色底 + 白色加粗字；
  正文按隔行/隔列交替使用浅色底（dark 预设使用深色底 + 浅色文字）；整个区域四边使用预设边框色。
  条件格式仍叠加在表格格式之上（优先级更高）；单元格自身 `style.bg` 会被表格格式覆盖，
  但表格格式不写入 `Cell.style`（只保存区域定义，便于随时移除/换预设）。
- **服务/HTTP**：`PATCH /api/office/sheets/:id/tabs/:sheetId` 传 `tableRanges` 整体替换、
  传 `tableRanges: null` 清除；非法/重叠/超过 20 个 → 400 中文错误。整本 `PATCH /:id {content}`
  自动保存路径同样归一化。`readRange` 只返回与本区域相交的表格格式。
- **行列结构变化**：插入/删除行列时表格区域跟随平移；区域被整段删除时该表格格式被丢弃。
- **XLSX**：导出为等价的单元格样式（表头底色/加粗、隔行底色、边框），不产生 warning。
- **Agent**：`sheets_update_sheet` 增加可选 `tableRanges` 参数（`[{range, style, headerRow?, bandedRows?}]`）。
- **UI**：工具栏「表格格式」菜单 `data-testid="sheets-table-style-menu"`，5 个预设项
  `data-testid="sheet-table-style-blue|green|orange|gray|dark"` 应用到当前选区（单格时自动
  扩为已用区域，与已有区域重叠时替换）、`data-testid="sheet-remove-table-style"` 移除与选区
  相交的表格格式；网格单元格带 `data-table="1"` 与 `data-table-style` 便于 E2E 断言。

### 7.17 历史版本：快照策略与回滚（Batch 3）

- **存储**：sheets 模块内幂等创建 `office_sheet_versions` 表（`id / sheet_id / title /
  content_json / label / created_at` + `(sheet_id, created_at DESC)` 索引），不依赖共享
  `db.ts` 的 schema 版本，因此旧 `office.db` 打开后即可使用。每份工作簿保留 **≤50 条**，
  超出按 `created_at, rowid` 裁剪最旧；彻底删除工作簿时一并清理其版本。
- **自动快照策略**（每次内容保存成功后在同一事务内判定）：
  1. 还没有任何快照 → 存「初始快照」；
  2. 内容 digest 与最新快照相同 → 跳过；
  3. 距上一快照 **≥5 分钟** → 存「自动快照」；
  4. 内容变化**显著**（工作表结构/合并/图表/条件格式/验证/表格格式/保护等视图状态变化，
     或非空单元格差异 ≥20%）→ 存「自动快照（内容变化较大）」；
  5. 其余情况节流（普通键入不会每次自动保存都存版本）。
  判定逻辑是纯函数 `decideAutoSnapshot` / `isSignificantWorkbookChange`，可单独测试。
- **HTTP**：`GET /:id/versions`（列表，含每版本的工作表数/最大行列/单元格数/大小）、
  `POST /:id/versions`（手动存版，body `{label?}`；不改内容、不递增 revision，但支持
  `expectedRevision` 校验）、`GET /:id/versions/:versionId`（预览：快照内容 + 第一张表前
  20×12 显示值矩阵）、`POST /:id/versions/:versionId/restore`（恢复：整本内容替换为快照内容，
  **revision+1**，支持 `expectedRevision`；恢复前把当前内容另存为「恢复前备份」快照，
  受保护工作表按整本保存规则校验，命中 → 403 `protected`）。
- **Agent**：`sheets_history`（action: list / create / preview / restore；restore 为高风险写工具，
  支持 `expectedRevision`，过期返回中文 isError）。
- **UI**：工具栏「版本」按钮 `data-testid="sheets-history"` 打开面板
  `data-testid="sheets-history-panel"`：版本列表 `sheet-version-item`（标签/时间/行列统计）、
  标签输入 `sheet-version-label` + 手动存版 `sheet-version-create`、预览
  `sheet-version-preview`（`sheet-version-preview-content` / `sheet-version-preview-line`）、
  恢复 `sheet-version-restore`（`window.confirm` 二次确认），恢复后编辑器重新拉取工作簿。
- **并发**：手动存版不修改内容；恢复与其它写操作一样在事务内校验 revision，冲突返回 409。

### 7.18 公式能力扩展与公式校验（Batch 3）

- **函数扩展**：新增 32 个函数（见 §6.3），公式总数 112。重点语义：
  - `DATEDIF(start, end, "Y"|"M"|"D")`：按整年/整月/天数差；`start > end` 或未知单位 → `#NUM!`；
  - `LOOKUP` / `XMATCH`：向量/数组近似匹配、精确/更小/更大模式与反向搜索；未命中 `#N/A`；
  - `TEXTJOIN` 支持区域分隔符（分隔符参数在前，后续可跟区域）；`CLEAN` / `TRIM` 处理控制字符；
  - 数学/逻辑函数处理文本数字、空值与错误值传播（`ISERROR` / `ISERR` / `ISNA` / `IFERROR` 可分类拦截）。
- **校验引擎**（`server/apps/sheets/validate.ts`）：`GET /api/office/sheets/:id/validate`
  扫描工作簿全部非空公式单元格，返回
  `{issues:[{sheetId,sheetName,ref,formula,code,message}], checked, formulaCount}`：
  - `syntax`：语法错误（缺括号/引号、非法字符、嵌套过深等，中文原因）；
  - `unknown_function`：未知函数（如 `=FOO(1)`）；
  - `missing_sheet`：引用了不存在的工作表（如 `=不存在!A1`）；
  - `error_value`：求值得到 `#REF!` / `#DIV/0!` / `#VALUE!` / `#N/A` / `#NUM!` / `#CIRC!` 等错误值。
  `formulaCount` 为工作簿公式总数，`checked` 为实际求值检查数（单次最多 20000 条，超出只做
  静态检查）；问题按工作表顺序与单元格行列排序。语法/静态问题不参与求值。
- **Agent**：`sheets_formula_audit`（action: run；返回摘要 + 最多 30 条问题 `工作表!单元格 公式 → 原因`）。
- **UI**：工具栏「公式校验」按钮 `data-testid="sheets-formula-audit"` 打开面板
  `data-testid="sheets-formula-audit-panel"`：运行按钮 `sheet-audit-run`、摘要 `sheet-audit-summary`、
  问题列表 `sheet-audit-issue`（类型标签/`工作表!单元格`/公式/中文原因）、点击问题切换到对应
  工作表并选中（高亮）该单元格；无问题时显示通过 `sheet-audit-pass`。

### 7.19 计算字段：按聚合值计算（Batch 4）

- **模型**：`PivotTableDef.calculated?: Array<{ id, label, formula }>`（每表 ≤10 个）。
  `label` 是列标题，也是公式里可引用的别名（≤60 字）；`formula` 可带或不带开头的 `=`（≤200 字）。
  id/label 去重（大小写不敏感）；label 与值字段来源/别名重名的计算字段会被丢弃（避免歧义）；
  旧工作簿没有 `calculated` 时完全兼容。
- **语义（文档化选择「按聚合值计算」）**：先过滤 → 行分组 → 列展开 → 聚合，再在**同一单元格的
  聚合值**上做四则运算，作为额外值列输出；不改变基础值字段数量（`meta.valueCount` 不变，
  `meta.calculatedCount` 记录计算字段数）。行合计 / 列合计 / 总计分别用各自的聚合结果计算。
- **公式语法**：`+ - * / ( )`、数字、负号、字段名、可选 `SUM(字段)` 包装。字段引用规则：
  1. 值字段的**数据源表头**或显式 `label`（取该值字段的聚合值）；
  2. 行/列字段的**数据源表头**（对该段明细求和后参与计算；例如行字段「年份」为数字时
     `=年份` 等于该行组内年份之和）；其它数据源表头不可引用。
- **空值/错误**：空聚合值按 0 参与四则运算；聚合值带错误码时向上传播；除零 → `#DIV/0!`；
  最终结果保留 10 位小数（中间结果不舍入，避免连续运算精度丢失）。
- **校验与错误**：create/update/preview 时解析并求值一次；语法错误 / 引用不存在或不可引用字段
  抛 **中文 400 `invalid_calculated`**（不落库），如
  「计算字段「结余」的公式无效：公式不完整（公式：预算+…）」。
- **输出**：`matrix.calculated = { fields, cells, rowTotals, colTotals, grandTotal }`，
  `cells[行][列][计算字段]`；CSV 导出在每个列组合的值字段之后追加计算列、行总计追加计算列；
  JSON 导出保留定义；**Batch 11 起 XLSX 会写成 Excel 原生透视表，但计算字段被跳过 + 中文 warning**（见 §7.33 / §9 第 18 条）。
- **HTTP**：`POST /:id/pivot-tables` 与 `PATCH /:id/pivot-tables/:pid` 接受 `calculated`
  （PATCH 传 `calculated: []` 清除）；`GET .../:pid/preview` 返回 `matrix.calculated`。
- **UI**：透视表表单新增「计算字段（可选，≤10 个）」区块
  `data-testid="sheets-pivot-calculated"`，每行 `sheet-pivot-calculated-label`（标题）+
  `sheet-pivot-calculated-formula`（公式）+ 删除；预览表头/单元格/合计列用
  `.sh-pivot-calculated` 高亮；已有透视表的编辑表单自动回填计算字段。
- **Agent**：`sheets_pivot_table` 的 `calculated` 参数（label + formula）在 create/update 时透传；
  摘要行与预览文本会列出计算字段及其结果；非法公式返回中文 `isError`。

### 7.20 图表类型再扩充：漏斗 / 仪表盘 / 树状（Batch 4）

- **类型**：`ChartType` 扩到 11 种，新增 `funnel`（漏斗图）、`gauge`（仪表盘）、
  `treemap`（树状图）；`ChartDef` 复用现有 `title / legend / dataLabels / colors` 配置。
- **渲染**（`ChartSvg.tsx` 纯 SVG 自绘 + `utils.ts` 纯几何函数，可单测）：
  - `funnelSegments(labels, values)`：按值降序排序，过滤非正/非有限值；返回每段
    `ratio = 值/最大值`、`bottomRatio = 下一段 ratio`（最后一段收窄到 60%，最小 0.06）；
    SVG 用四点多边形画梯形，段内显示「标签 + 数值」。
  - `gaugeGeometry(value, min, max, cx, cy, radius, tickCount)`：半圆角度 π→2π（左 → 上 → 右），
    `ratio` 收敛到 0–1，返回指针线段、圆弧端点与 `tickCount+1` 个刻度（含文本坐标）；
    仪表盘用首值相对 `[0, niceMax]` 绘制，中心显示数值。
  - `treemapRects(items, width, height)`：按值降序做递归「对半切分」，水平/垂直交替，
    面积与值成正比、矩形互不重叠；小矩形自动省略标签；返回 `{x,y,w,h,ratio,colorIndex}`。
- **服务/HTTP**：`POST /charts` 与 `PATCH /charts/:chartId` 的 `type` 接受 11 种（非法 → 400）；
  归一化保留新类型并复用配置字段。
- **UI**：图表编辑面板 `sheets-chart-editor` 的类型下拉来自 `ALL_CHART_TYPE_OPTIONS`（11 种），
  提示文案说明三种新图的几何语义。
- **XLSX**：Excel 经典图表空间没有漏斗/仪表盘/树状类型：**Batch 8 起**分别降级为条形图 /
  饼图 / 柱状图写入原生图表并给中文 warning；JSON/HTML 导出保留原始类型与数据。
- **Agent**：`sheets_add_chart` / `sheets_update_chart` 的 `type` 枚举扩到 11 种。

### 7.21 XLSX 导入样式保真（Batch 4）

- **实现**：导入逻辑独立到 `server/apps/sheets/import.ts`（`export.ts` 保留同名 re-export，
  既有调用方/工具路径不变），`importXlsxSheets` 用 exceljs 逐格读取。
- **保真范围**：
  1. 单元格样式：加粗 / 斜体 / 下划线 / 删除线 / 文字色（argb）/ 底色（pattern fgColor）/
     字体名 / 字号 / 水平与垂直对齐 / 自动换行 / 四边框颜色；
  2. 数字格式：`numFmt` → `CellStyle.numberFormat`（`General` 视为无格式、`@` → `text`、
     自定义格式串原样保留，如 `#,##0.00` / `0.00%` / `yyyy-mm-dd` / `0.0"万"`；
     会计格式的 `_(`、`* ` 填充占位会被清洗）；
  3. 列宽（Excel 字符宽 → px，约 ×8）与行高（磅 → px，约 ÷0.75）；
  4. 合并单元格（A1 区域数组）、冻结窗格（`xSplit`/`ySplit` → `frozenCols`/`frozenRows`）；
  5. 工作表顺序与名称（首个工作表可用 `sheetName` 覆盖；重名由归一化自动去重）；
  6. 公式原文（`=B2*2`，计算值不落库，读取时由公式引擎现算）；日期单元格转成 Excel 序列号
     并保留数字格式。
- **不支持的（中文 warnings）**：图表（best-effort 检测 zip 内 `xl/charts/chart*`）、图片
  （`xl/media` + ExcelJS images）、条件格式、数据验证；提示形如
  「工作表「S」的 1 组条件格式未导入（暂只支持在 Heron 内新建）」，导入本身成功。
  HTTP `POST /api/office/sheets/import` 返回 `warnings: string[]`；
  `sheets_import` 工具在返回文本追加「导入提示」。
- **不导入**：批注、超链接、主题色/渐变填充、富文本内联样式、图表/图片二进制、
  条件格式与数据验证规则；复杂主题色的近似会丢失（详见 §9 第 12 条）。
- **测试**：用 exceljs 构造含加粗/底色/数字格式/列宽/合并/冻结/公式的 xlsx，断言导入后的
  `CellStyle`/`Cell`/`merges`/`frozenRows|Cols`/公式；另构造图片+条件格式+数据验证的 xlsx
  断言中文 warnings 与 HTTP/工具透出。

### 7.22 自定义数字格式（Batch 4）

- **模型**：`CellStyle.numberFormat` 为字符串（≤120 字）。支持预设名 + 自定义格式串：
  `#,##0.00`、`0.00%`、`¥#,##0`、`yyyy-mm-dd`、`m/d/yyyy`、`0.0"万"`、`$#,##0.00`、
  `#,##0`、`0%`、`0.0%`、`hh:mm:ss`、`0.00`、`0.0` 等 ≥12 种；`NUMBER_FORMAT_PRESETS`
  定义 16 种标准预设（含 `integer` / `decimal1` / `decimal2` / `thousands` /
  `thousands2` / `percent1` / `percent2` / `rmb` / `rmb2` / `shortDate` / `datetime` /
  `time` / `wan` 别名）。
- **格式化器**：服务端 `formula.ts#formatNumberValue`、前端 `utils.ts#formatNumber`
  （前端纯函数可直接单测）同规则：
  - 取多段「正;负;零;文本」的第一段；`[Red]` 等颜色/条件段忽略；
  - 引号内文本作为前后缀字面量（`0.0"万"` → `1234.5万`、`0 "次"` → `7 次`）；
  - `.` 后 `0` 个数决定小数位；`,` 触发千分位；`%` 值 ×100 并追加 `%`；
  - 货币符号 ¥/￥/$/€/£ 保留在数字前；`[$¥-804]` 货币段取符号；
  - 日期/时间格式按 Excel 1900 日期序列号渲染；
  - 非数值（文本/布尔/空值/错误值）不走数字格式（错误值原样显示错误码，空值显示空）。
- **HTTP/工具**：`POST .../format` 的 `style.numberFormat` 接受预设或自定义串（未闭合引号 →
  400「格式内容无效」）；`sheets_format_range` 的 `style.numberFormat` 同样生效；
  `readRange` 的 `display` 按格式渲染，`style.numberFormat` 原样返回。
- **XLSX**：导出写入 `numFmt`（预设名映射为 Excel 格式码：`integer`→`0`、`rmb2`→`¥#,##0.00`、
  `wan`→`0.0"万"` 等；自定义格式串原样透传），Excel 打开后格式生效；导入时再反向映射回
  `numberFormat`（见 §7.21）。
- **UI**：工具栏数字格式下拉扩充到 16 种预设 + 「自定义格式」输入框
  `data-testid="sheet-number-format-custom"` 与「应用」按钮
  `data-testid="sheet-number-format-apply"`（回车也可应用）；当前单元格的未知自定义格式会
  作为下拉的临时选项显示。

### 7.23 动态数组公式与 spill（Batch 5）

- **函数**：`UNIQUE(range)` / `SORT(range, index?, ascending?)` / `FILTER(range, conditionRange, ifEmpty?)` /
  `SEQUENCE(rows, cols?, start?, step?)`（见 §6.3），外加**裸区域引用作为值**（如 `=A1:B3`）。
  函数可嵌套（如 `=SORT(UNIQUE(A1:A6))`、`=FILTER(A1:B9, C1:C9>10)`）。
- **求值模型**：公式单元格的值为矩阵时，左上角留在锚点单元格，其余元素 spill 到锚点
  **右侧/下方**相邻单元格；`FormulaEvaluator.getSpillIndex(sheetId)` 返回
  `{ anchors, cells, maxRow, maxCol }`（每张表懒构建，两轮求值让跨 spill 引用收敛）。
- **占用与冲突**：溢出目标单元格已有持久化内容（值/公式/备注）、落在合并区域内、超出工作表
  行列范围，或**多个动态数组的目标重叠** → 相关锚点显示 **`#SPILL!`** 且不溢出。
- **只读且不落库**：spill 单元格 `input = null`，不写入工作簿 JSON，随重算自动变化；
  用 `readRange` 读取时返回 `spilled: true` + `spillHost`，工作簿 `computed` 里同样带这两个字段。
- **依赖兼容**：下游公式引用 spill 单元格时按溢出值参与计算（如 `=SUM(D1:D3)` 引用
  `=SEQUENCE(3)` 溢出的 D1:D3）；`evaluateSource` 对裸区域仍取左上角（保持单格语义），
  `evaluateSourceResult` 可拿到完整矩阵（引擎测试用）。
- **显示与导出**：网格把 spill 单元格渲染为只读略淡样式（`data-spilled="1"`、`data-spill-host`）；
  锚点 `#SPILL!` 用错误样式显示。CSV/TSV/HTML/XLSX 导出包含 spill 值（导出边界按 spill 区域扩大，
  XLSX 写溢出值并继承锚点数字格式）；JSON 导出 values 带 `spilled`/`spillHost` 标记。
- **上限**：单表最多 spill 10000 个单元格；矩阵列数 ≤20；SEQUENCE/元素级运算 ≤100000 格；
  列数/尺寸超限返回 `#VALUE!` / `#NUM!`。动态数组无法把工作表自动扩容，超出当前行列范围按 `#SPILL!` 处理。
- **HTTP**：无独立端点——spill 是读取/求值时现算的派生结果，随 `GET /:id`、
  `GET .../range`、`GET .../export` 返回。

### 7.24 工作表复制与隐藏（Batch 5）

- **复制**：`POST /api/office/sheets/:id/tabs/:sheetId/copy`（body `{name?, after?}`，支持
  `expectedRevision`）→ 201 `{sheet, sheets, sourceSheetId, revision}`。
  - 深拷贝：单元格值/公式/样式/备注、合并、条件格式、数据验证、筛选/筛选视图（含
    `activeFilterViewId` 重映射）、迷你图、图表、透视表、单元格图片/浮动图片、保护设置、
    冻结/宽高/隐藏行列/分组；
  - **id 重映射**：新工作表 id + 图表/条件格式/验证/迷你图/表格格式/图片/筛选视图/透视表的 id 全部重新生成；
    透视表若以本表为数据源，`source.sheetId` 自动重映射到副本；
  - 新表默认名「源表名 副本」，重名自动加序号（≤60 字）；重名请求 409 `duplicate_sheet`；
    最多 50 个工作表；复制是写操作（**revision +1**），不修改源表；**密码哈希不复制**
    （副本保留保护设置但没有密码，避免继承调用方不知道的密码）。
- **隐藏/显示**：`PATCH /tabs/:sheetId {hidden:true|false}` 持久化 `SheetTab.hidden`。
  隐藏表不出现在前端标签栏，通过标签栏右侧「隐藏表」按钮 / 右键「显示隐藏工作表…」打开的
  管理弹层恢复；隐藏表**仍参与公式计算、搜索与导出**（XLSX 中写 `state=hidden`）；
  至少保留一个可见工作表（隐藏最后一个时前端会拦截）。
- **HTTP/工具**：`POST .../tabs/:sheetId/copy`、`PATCH .../tabs/:sheetId`（hidden）；
  `sheets_sheet_copy` 工具（action: copy / hide / show，支持 expectedRevision）+
  `sheets_update_sheet` 的 `hidden` 参数。
- **UI**：工作表标签右键菜单新增「复制工作表」（`sheet-menu-copy`）、「隐藏工作表」
  （`sheet-menu-hide`）、「显示隐藏工作表…」（`sheet-menu-show-hidden`）；标签栏右侧
  「隐藏表」按钮（`sheets-hidden-menu`，有隐藏表时高亮并显示数量）；隐藏工作表管理弹层
  `sheets-hidden-sheets`（`sheet-hidden-item` 列表 + `sheet-unhide` 取消隐藏）。

### 7.25 工作表保护密码（Batch 5）

- **模型**：`SheetProtection.passwordHash?: string` —— `scryptSync(password, salt, 32)` 的
  `salt:hash`（均 hex，salt 16 字节），明文永不落库；哈希格式非法时归一化阶段直接丢弃
  （旧工作簿完全兼容）。密码长度 **4–64** 个字符。
- **设置/修改/清除**：`PATCH /tabs/:sheetId` 的 `password` 字段（字符串=设置/修改，
  `null`/`""`=清除密码但保留保护设置，不传=保持）；已有密码时修改/清除需要先解锁或提供
  `currentPassword`，否则 403 `locked`。`sheets_protect` action=set 同样支持 `password` /
  `currentPassword`。
- **解锁**：`POST /api/office/sheets/:id/tabs/:sheetId/unlock {password}` → 校验成功签发
  一次性 `token`（48 hex）并授予该工作表 **10 分钟会话解锁窗口**；错误密码 403
  `invalid_password`，缺密码 400；无密码保护返回 `{unlocked:false, passwordRequired:false}`。
  写请求可带 **`X-Sheet-Unlock: <token>`** 头（路由中间件校验并续期），前端解锁后由
  `setSheetUnlockToken` 自动附加到整本保存请求。
- **未解锁时的写校验**：所有写入口（值/公式/格式/清除/排序/合并/行列增删/结构变更/整本
  content PATCH/数据工具/版本恢复/备注…）返回 **403 `locked`**（中文提示含解锁方式）；
  **带密码的保护不再接受裸 `unlockProtection: true` 绕过**（必须解锁或提供密码）。
  无密码保护保持 Batch 2 行为（`unlockProtection` 可绕过）。
- **状态查询**：`GET /tabs/:sheetId/protection` 返回保护与 `unlocked` 状态，
  `protection.passwordHash` 对外脱敏为 `"***"`；`sheetSummary` 带 `passwordProtected: true`。
- **UI**：保护面板新增密码输入 `sheet-protect-password`、清除密码勾选
  `sheet-protect-remove-password`、当前密码 `sheet-protect-current-password`；设置密码后编辑受保护
  单元格会弹出解锁对话框 `sheets-unlock-dialog`（`sheet-unlock-password` / `sheet-unlock-submit`），
  解锁成功后自动重试编辑并在 10 分钟内跳过本地保护拦截；顶部横幅显示「已设密码」与
  「输入密码解锁」（`sheet-unlock-open`）。
- **工具**：`sheets_protect`（action: set / clear / status / unlock；set 支持 password/currentPassword）；
  Agent 写工具在密码保护下返回中文 isError，先 `action=unlock` 解锁（会话窗口 10 分钟）再写。
- **并发与安全**：保护设置与密码哈希属于工作簿 JSON，随 revision 一起持久化；乐观并发语义不变
  （过期 expectedRevision 仍优先 409 且内容不落地）。token/会话授予保存在服务进程内存中，
  重启后需重新解锁（这是本地单用户架构下「协作约定 + 服务端校验」的合理边界）。

### 7.26 单元格/区域评论线程（Batch 6）

- **模型**：评论保存在 sheets 模块自己的 `office_sheet_comments` 表，幂等 `CREATE TABLE` +
  `(sheet_id, tab_id, ref)` 索引（不依赖共享 `db.ts` schema，旧 `office.db` 打开即用）：
  ```sql
  office_sheet_comments(id TEXT PRIMARY KEY, sheet_id TEXT NOT NULL, tab_id TEXT NOT NULL,
    ref TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, parent_id TEXT,
    resolved INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)
  ```
  `sheet_id` 是工作簿 id、`tab_id` 是工作表 id；`ref` 是归一化后的 `A1` / `A1:C3`
  （复用 `parseSheetRange`：`$A$1` / 小写 / `Sheet1!A1` 前缀全部归一化，**不接受整行整列**，
  并校验落在工作表行列范围内）；`parent_id` 为空是根评论，否则指向根评论（不支持多级回复）。
- **语义**：`resolved` 只属于根评论，控制整个线程；**回复不能单独解决**（400 `bad_comment`），
  PATCH 非布尔 → 400。删除根评论**级联删除**其回复；删除回复只删自己；不存在 → 404
  `comment_not_found`。
- **上限**：每张工作表 ≤ **200 条**（含回复，超出 400 `too_many_comments`）；正文 ≤ **4000 字**
  （超长直接 400 `bad_comment`，不静默截断；NUL/控制字符被清理、保留换行，首尾空白裁剪）；
  `author` ≤60 字（缺省「我」）。一个 ref 可以有多条线程（按时间排序）。
- **独立性**：评论**不写工作簿 JSON、不推进 revision、不进 `text_content` 搜索索引**，
  也不出现在 XLSX/CSV 导出中（Excel 批注仍走单元格备注）。写请求仍会校验工作簿存在、
  工作表存在与 `expectedRevision`（过期 → 409 且不落库），并在列表载荷返回
  `protection: {active, mode}`；**评论是无副作用的标注操作，不受工作表保护拦截**
  （保护只限制单元格内容/结构写入——评论模式只读，不影响保护语义）。
- **HTTP**（`GET/POST /:id/comments`、`PATCH/DELETE /:id/comments/:commentId`）：
  - GET：`?tab=<工作表 id/名称>&ref=<A1 或 A1:C3>&unresolved=1`（`resolved=0` 等价），
    根评论带 `replies[]` 与 0-based 坐标 `row/col/endRow/endCol`，`total/threads/unresolved/
    replies/max/revision` 齐全；不传 `tab` 返回整个工作簿（按工作表顺序→行→列→时间排序）；
    `ref` 过滤必须同时传 `tab`（否则 400）。
  - POST：`{sheetId, ref, body, parentId?, author?, expectedRevision?}`；根评论需 `sheetId`+`ref`，
    回复只需 `parentId`（继承父评论的工作表/区域；同时传 `ref` 必须一致，否则 400）。
  - PATCH：`{resolved, expectedRevision?}` 仅根评论。
  - DELETE：根评论级联回复，返回 `deletedReplies`。
- **级联清理**：`deleteTab`（删除工作表）清理该 `tab_id` 的评论；彻底删除工作簿（`?force=1`）
  清理整本评论；移入回收站保留（恢复后评论仍在）。整本 `content` PATCH（前端删除工作表走
  「本地 mutate + 整本保存」）与历史版本恢复会对比前后工作表，对被删除的表同样级联清理评论。
  复制工作表 / 复制工作簿 / 导入不复制评论（评论是源对象上的独立标注）。
- **Agent**：`sheets_comment`（action: list / create / reply / resolve / delete），列表返回
  `id=... 工作表!区域 [未解决/已解决] 作者（时间）正文`（便于链式 reply/resolve/delete）；
  失败返回中文 isError；支持可选 `expectedRevision`。**Batch 13：create/reply 支持
  `attachments`（图片 URL 数组，≤4 张、单张 ≤5MB），返回文本带「图片附件 N 张」**。
- **图片附件（Batch 13）**：`office_sheet_comments.attachments_json` 可空 JSON 列
  （Batch 6 旧表由模块内 PRAGMA + 幂等 `ALTER TABLE` 补列；旧评论 NULL 兼容，列表返回时
  没有 `attachments` 字段）；元素 `{url, mime, size, name}`，每条评论/回复 ≤ **4 张**、
  单张 ≤ **5MB**，仅 `image/png|jpeg|webp|gif`：
  - `url` 只允许本应用上传地址 `/api/office/files/<name>.<ext>`；传 `data:image/…;base64,…`
    时服务层复用图片上传校验先落盘再规范化成本地 URL（有文件存储时按磁盘真实文件校验
    MIME/大小/存在性，不信任客户端声明）；HTTP/Agent 工具都支持。
  - 非法（超数量/超大小/MIME 与扩展名不一致/非法 URL）→ **400 `bad_comment_attachment`**
    （带序号的中文错误）；PATCH 仅解决状态，不改附件。
  - 前端：评论/回复输入区「🖼 图片」按钮（`data-testid="sheet-comment-attach"`）多选本地图片
    → 复用 `POST /api/office/uploads` 上传 → 缩略图预览（`sheet-comment-attach-preview`）/
    删除（`sheet-comment-attach-remove`）/上传中与失败中文提示；评论列表缩略图
    （`data-testid="sheet-comment-attachment"`）点击打开大图预览层
    `data-testid="sheet-comment-image-viewer"`（Esc / 点遮罩 / 右上角关闭按钮）；
    评论与回复都可带附件，提交成功后清空草稿。
- **前端**：
  - 工具栏「💬 评论」（`data-testid="sheet-comment-add"`）或单元格右键「评论…」
    （`data-testid="sheet-menu-comment"`）打开新建评论弹层
    `data-testid="sheet-comment-dialog"`（输入 `sheet-comment-input`、发表
    `sheet-comment-submit`；工具栏「评论列表」`sheets-comments` 打开面板）。
  - 有评论的单元格在**区域右上角**显示红色三角指示器 `data-testid="sheet-comment-indicator"`
    （`data-count` / `data-unresolved`），未解决数渲染为徽标，点击打开评论面板；纯函数
    `commentIndicatorCell` 负责“区域右上角”的定位规则（`A1:C3` → `C1`）。
  - 评论面板 `data-testid="sheet-comments-panel"`：`groupCommentThreads` 按 ref 分组
    （组按行列、组内按时间排序），显示作者/时间/正文/回复列表、回复输入
    `sheet-comment-reply-input`/`sheet-comment-reply-submit`、解决/重新打开
    `sheet-comment-resolve`、删除 `sheet-comment-delete`、刷新/关闭；点击区域标签
    `sheet-comment-locate` 或线程「定位」按钮（`sheet-comment-goto`）定位到对应单元格/区域并
    **闪烁高亮**（`.sh-cell.comment-flash`，约 1.8s 后消失）。
  - 工作表切换时评论按 `tab` 重新加载（只显示当前表线程）；筛选/隐藏行列不影响评论位置
    （锚定单元格引用）；评论计数徽标由 `commentIndicatorMarks` / `unresolvedCommentCount`
    纯函数计算。

### 7.27 表格 AI 助手（Batch 7）

表格 AI 助手复用 Heron 已配置的模型（与文档 AI 同一套解析方式：`getModels` /
`resolveModel` / `store.hasApiKey` / `hasProviderEnv`），把「选中区域的数据」或「一个公式」
交给模型，返回中文 Markdown。设计原则是**只读**：不写工作簿 JSON、不推进 revision、
不产生审计写调用。

- **四个动作**（`server/apps/sheets/ai.ts` 的 `SHEETS_AI_ACTIONS`）：

  | 动作 | 中文名 | 输入 | 输出 |
  |---|---|---|---|
  | `summarize` | 数据摘要 | 区域矩阵 + 表头 + 可选指令 | 3–6 条要点：规模与结构、关键数值/极值、趋势、异常 |
  | `explainFormula` | 解释公式 | `formula`（必填，可带区域作上下文） | 「整体作用 / 逐段拆解 / 注意事项」 |
  | `suggestFormula` | 生成公式 | 区域矩阵 + 自然语言需求（`instruction`） | 第一行一个 `=…` 公式 + 1–3 句说明 |
  | `cleanData` | 清洗建议 | 区域矩阵 + 表头 + 可选指令 | 中文清洗建议列表（重复/空值/格式混排/分列/单位/异常值） |

- **输入区域**：服务端用 `service.readRangeForAi` 读取（`sheetId` 缺省第一张表，
  `range` 缺省「A1 → 已用区域右下角」），区域最多 **500 行 × 20 列**，超出按行列截断，
  并在提示词里写明「原始区域共 X 行 × Y 列，已截断…」；空白区域 → 400 `ai_empty`。
  矩阵本身是纯函数 `matrixFromRangeCells` / `normalizeAiMatrix` 的产物（`display` 优先，
  保留数字格式与公式计算值）。输入合计 ≤20,000 字符，矩阵文本超过 18,000 字符再截断。
- **提示词与清洗**（纯函数，可单测）：`buildSheetsAiPrompt`（system + user，含工作表名/区域/
  表头/数据/需求/截断说明）、`cleanAiOutput`（去 BOM/CRLF、剥整体代码围栏、去「好的，以下是…」、
  折叠空行、截断 20k）、`extractSuggestedFormula`（从「生成公式」结果里提取 `=…`，供插入单元格）。
- **运行时**：temperature **0.2**、超时 **30s**、输出 ≤20,000 字符；`pi.js` / `providers.js`
  惰性 `await import()`（避免 connectors↔registry 静态循环）；模型调用通过可注入 `runner`
  隔离，测试用 fake runner 覆盖成功/失败/超时，不触网。
- **HTTP**：`POST /api/office/sheets/:id/ai`
  body `{action, sheetId?, range?, formula?, instruction?}` →
  `{ok:true, action, text, model, sheetName, range, truncated}`；
  失败：未配置模型 **400 `ai_unavailable`**（中文「请先在设置 → 模型里配置」）、非法动作
  `ai_bad_action`、解释公式缺公式 `ai_bad_formula`、空白区域 `ai_empty`、上游失败
  `ai_failed` / 超时 `ai_timeout`（502）。**不写工作簿、不推进 revision**。
- **前端**：工具栏「✨ AI」（`data-testid="sheets-ai-toggle"`）打开面板
  `data-testid="sheets-ai"`：
  - 四个动作按钮（`data-testid="sheets-ai-summarize|explainFormula|suggestFormula|cleanData"`）；
  - 区域输入 `sheets-ai-range`、公式输入 `sheets-ai-formula`、指令输入
    `sheets-ai-instruction`（≤500 字）、loading `sheets-ai-loading`、
    中文错误 `sheets-ai-error`、结果 `sheets-ai-result` + Markdown 预览 `sheets-ai-preview`；
  - 「复制」`sheets-ai-copy`；「插入公式到当前单元格」`sheets-ai-insert` **仅在
    `suggestFormula` 结果时可用**（把识别到的 `=…` 写入当前选区左上角，自动保存后由服务端求值）；
  - 面板提示「AI 只读取数据、最多 500×20」；区域越限时结果显示「区域已截断到 500×20」。
- **不暴露为 Agent 工具**：AI 需要大段单元格数据，走 HTTP + 前端更合适，也避免工具 prompt
  预算失控（工具总数维持 41）。
- **测试覆盖**：矩阵换算/截断/表头识别、四个动作的提示词、输出清洗、公式提取、
  fake runner 成功/失败/超时/空输出、未配置模型文案、HTTP 400/404 错误路径与
  revision 不变、前端纯逻辑与 UI 装配、文档同步。

### 7.28 图表数据表与趋势线（Batch 7）

图表新增两个配置（`ChartDef.showDataTable` / `ChartDef.trendline`），全部由前端 SVG 渲染，
不改变工作簿单元格数据（数据表只是已有数据的紧凑展示）。

- **数据表 `showDataTable`**：为 `true` 时在图表下方渲染紧凑数据表（`data-testid="chart-data-table"`，
  SVG 内 `<rect>` + `<text>`）：列为「分类 + 各系列名」，行为分类标签与格式化后的数值，
  最多 **6 行**（超出显示 `…` 截断标记，完整数据仍可从单元格查看）。绘图区自动上移，
  饼图/雷达图等按可用高度重新布局。
- **趋势线 `trendline`**：
  - `linear`：按最小二乘拟合 `y = intercept + slope·x`（分类图 x 为序号，散点图 x 为第一个
    系列值），绘制为**虚线**（`stroke-dasharray: 6 4`）并追加图例项「趋势线（线性）」；
  - `movingAverage`：按周期（**2–20**，缺省 3）计算移动平均折线，前 `period-1` 个点无值；
    图例项「趋势线（N 期移动平均）」；
  - `none` / `null` 表示清除；`color` 缺省沿用对应系列配色，也可单独指定；
  - **支持范围**：条形/柱状/折线/面积/组合图绘制每个系列的趋势线；散点图只绘制**线性**
    趋势线（x 轴取第一个系列，移动平均不适用）；饼图/雷达图/漏斗图/仪表盘/树状图不绘制
    趋势线（配置仍会保存，便于切换类型后复用）；
  - **限制**：只支持线性与移动平均，没有 R² 标注、多项式/指数/对数趋势线；`movingAverage`
    的 `period` 由服务端 `normalizeChartTrendline` 收敛到 2–20；趋势线不参与数据标签。
- **纯函数（可单测）**：`linearRegression`（最小二乘，忽略非有限值，x 缺省下标）、
  `movingAverage`（周期收敛 2–20，返回 `(number|null)[]`）、`chartDataTable`
  （headers / rows / truncated）、`chartTrendlineLabel`、`CHART_TRENDLINE_OPTIONS`。
- **编辑面板**：`sheet-chart-datatable`（显示数据表复选框）、`sheet-chart-trendline`
  （无/线性/移动平均）、`sheet-chart-trendline-period`（移动平均 2–20）、
  `sheet-chart-trendline-color`（可选颜色）；保存时 `showDataTable:false` / 趋势线「无」
  会**显式清除**旧字段；提示文案说明支持范围与 XLSX 限制。
- **XLSX 导出**：**Batch 8 起图表本身写成 Excel 原生图表**；趋势线与数据表仍无法写入 →
  `X-Export-Warnings` 追加中文 warning（「N 个图表设置了趋势线（线性/移动平均）…」
  与「数据表是 Heron 内的可视化辅助，不写入 XLSX」）；JSON 导出保留
  `showDataTable` / `trendline` 配置（详见 §7.29）。
- **Agent 工具**：`sheets_add_chart` / `sheets_update_chart` 新增 `showDataTable` 与
  `trendline` 参数；工具返回文本带「含数据表 / 线性趋势线 / 移动平均趋势线（N 期）」摘要。

### 7.29 原生 XLSX 图表写入（Batch 8）

此前 XLSX 导出只能对图表给 warning（ExcelJS 4.x 没有图表写入能力）。Batch 8 在
`server/apps/sheets/xlsx-charts.ts` 中新增 **零依赖 ZIP + OOXML 后处理**：`export.ts` 用
exceljs 正常生成工作簿后，把 buffer 交给 `postProcessXlsxCharts(buffer, workbook)`，在
不破坏其它内容的前提下写入 Excel 原生图表部件，Excel 打开后图表可选中、可「选择数据」
刷新、可继续编辑。

- **写出的部件**：
  - `xl/charts/chartN.xml`（每个图表一个）：`c:chartSpace` → `c:chart` → `c:plotArea`；
    系列写 `c:tx`（系列名，优先引用表头单元格）、`c:cat`（分类；文本 `c:strRef` +
    `c:strCache`，数值 `c:numRef` / `c:numCache`，没有分类列时写 `c:numLit` 1..N 序号）、
    `c:val`（`c:numRef` + `c:numCache` 快照值）、`c:spPr`（自定义系列色）、`c:dLbls`
    （数据标签）、`c:title` / `c:legend` / `c:catAx` / `c:valAx`（标题/图例/轴标题）；
    **所有数据引用都是单元格区域**（如 `'销售数据'!$A$2:$A$4`），Excel 刷新数据后图表自动更新；
  - `xl/drawings/drawingN.xml`：每张有图表的工作表一个 drawing 部件，图表按 ChartDef 的
    `position.x/y/w/h` 像素生成 `xdr:twoCellAnchor`；像素 → 行列/EMU 近似换算使用
    **默认列宽 100px、行高 26px**（`SheetTab.colWidths` / `rowHeights` 自定义时按实际像素），
    两张表/多个图表分别落在各自 drawing 的 anchor 中；
  - 关联：`xl/worksheets/_rels/sheetN.xml.rels` 增加 drawing 关系（工作表原先没有
    `<drawing>` 时新建部件并把 `<drawing r:id="…"/>` 插到 worksheet XML 的正确位置）、
    `xl/drawings/_rels/drawingN.xml.rels` 指向各 chart 部件、`[Content_Types].xml` 增加
    chart/drawing override。**exceljs 因浮动图片已经写过 drawing 时，图表 anchor 合并进同一个
    drawing**（OOXML 每张表只允许一个 drawing），图片关系与 anchor 逐字节保留。
- **类型映射（Excel 经典图表空间）**：

  | 在线图表 | XLSX 图表组 | 映射 |
  |---|---|---|
  | `column` | `c:barChart` + `<c:barDir val="col"/>` | 精确 |
  | `bar` | `c:barChart` + `<c:barDir val="bar"/>` | 精确（横向） |
  | `line` | `c:lineChart` | 精确 |
  | `area` | `c:areaChart` | 精确（`stacked` → `c:grouping stacked`） |
  | `pie` | `c:pieChart` | 精确；多系列时只写第一个系列（warning） |
  | `scatter` | `c:scatterChart` | 精确；`c:xVal` 为数值区域/序号 |
  | `radar` | `c:radarChart` | 精确 |
  | `combo` | 同一 plotArea 内 `c:barChart` + `c:lineChart` | 简化：首个系列柱状、其余折线（与在线预览一致，warning） |
  | `funnel` | 降级 `c:barChart`（barDir=bar） | Excel 无漏斗图，warning |
  | `gauge` | 降级 `c:pieChart` | Excel 无仪表盘，warning |
  | `treemap` | 降级 `c:barChart`（barDir=col） | Excel 无树状图，warning |

- **数据布局**：与前端 `chartDataFor()` 同一套首行/首列判定——首行非数值或含文本 → 表头行
  （系列名），首列非数值或含文本 → 分类列；**散点图单独判定**：首列数据全为数值时作为
  X 轴数值区域（`c:xVal` + `c:numRef`），没有数值 X 列时用 1..N 序号作 X 轴（warning 说明）。
  数据区域跨表时引用对应工作表名；区域超过 **5000 个单元格**不逐格求值，该图表跳过并 warning。
- **上限与降级（warnings，走 `X-Export-Warnings` / 工具返回文本）**：
  1. 单次导出最多写 **50 个图表**（多工作表共享额度），超出部分截断并 warning；
  2. 趋势线（线性/移动平均）、图表数据表不写入 XLSX，保留中文 warning（图表本身已写入）；
  3. 漏斗/仪表盘/树状降级、组合图简化、饼图多系列裁剪、堆叠不适用、散点无数值 X 列
     均给中文 warning；
  4. 图表区域无效 / 没有可绘制的数值系列 / 区域过大 → 跳过该图并 warning；
  5. 后处理任何异常 → **回退为 exceljs 原始 buffer** + 中文 warning，导出绝不被破坏；
  6. **没有图表的工作簿完全不重写 ZIP**（输出与 exceljs 原始 buffer 字节级一致）。
- **端点 / 工具**：导出参数不变（`GET /api/office/sheets/:id/export?format=xlsx`；
  `sheets_export` 仍是 id / format / sheetId 三个参数），工具总数仍 41 个；图表/降级/截断
  信息继续通过 `X-Export-Warnings` 与工具返回文本的「未写入」段落透出。
- **测试覆盖**（`tests/office-sheets.test.ts` Batch 8 测试）：用 exceljs 现造 xlsx 作为后处理输入，
  用自写 `openXlsxZip` 断言 chartN.xml 的图表类型/系列 `c:f` 范围字符串/numCache、
  drawing 的 from/to 锚点与 cNvPr、sheet/drawing rels 与 `[Content_Types].xml` override；
  覆盖多工作表（含跨表数据引用）、浮动图片 drawing 合并、combo 双图表组共享坐标轴、
  散点 xVal 数值区域、无图表字节级一致、exceljs 重新打开导出文件数据完整、50 图表截断、
  漏斗/仪表盘/树状降级、趋势线/数据表 warning、坏输入回退；另从 HTTP 下载导出的 xlsx
  断言原生图表部件与 `X-Export-Warnings` 头，并守护工具 spec 预算与文档同步。

### 7.30 图表类型再扩充与条件格式增强（Batch 9）

Batch 9 把图表类型从 11 种扩到 **15 种**，并把条件格式的图标集 / 数据条 / 排名能力补齐
到与飞书/Excel 常用形态一致；本轮**不新增 Agent 工具**，只扩展既有工具参数。

- **图表 11 → 15**：
  - `bubble` 气泡图：数据区域需 **3 列 X / Y / 大小**（首行为文本时作表头），气泡半径按
    大小值开方缩放（面积与值成正比）；模型字段 `ChartDef.type="bubble"`，服务层校验
    区域至少 3 列（不足返回 400 `bad_chart` 中文提示）；
  - `waterfall` 瀑布图：首值从 0 画起的起点柱，后续按正负增减累加（increase / decrease
    配色），末尾自动追加「合计」柱；
  - `bullet` 子弹图：系列 1 = 实际值横向条，系列 2 = 目标值竖线标记（缺第二系列时不画
    目标），统一刻度上限；
  - `heatmap` 热力图：二维矩阵（行 = 分类，列 = 系列）按矩阵内 min/max 着色，支持
    `ChartDef.colorScale`（2 或 3 色，缺省红-黄-绿；非法颜色丢弃）。
  - 服务端模型 `isChartType` / `normalizeCharts` 接受 15 种类型；`ChartSvg` 新增四个渲染分支
    （见 data-testid 列表）；图表编辑面板类型下拉为 `ALL_CHART_TYPE_OPTIONS`（15 种），
    选中热力图时显示 `sheet-chart-colorscale` 色阶输入。
- **XLSX 映射（`xlsx-charts.ts`）**：
  - `bubble` → **原生 `c:bubbleChart`**：`c:xVal` / `c:yVal` / `c:bubbleSize` 三个单元格区域
    引用（`c:numRef` + `c:numCache` 快照），`c:bubble3D val="0"`，Excel 中可直接刷新数据；
  - `waterfall` → 降级 `c:barChart`（barDir=col）+ warning「首值起点与增减累加不写入」；
  - `bullet` → 降级 `c:barChart`（barDir=bar）+ warning「目标标记不写入」；
  - `heatmap` → 降级 `c:barChart`（barDir=col）+ warning「二维矩阵色阶未写入」；
  - 气泡图数据区域不足 3 列 / 没有可绘制数值 → 跳过该图并给中文 warning；
    `postProcessXlsxCharts` 的 `stats.degraded` 统计降级数量。
- **条件格式增强**：
  - **图标集 7 种**：在原有 `arrows3` / `traffic3` / `arrows4` 基础上新增
    `arrows5`（5 箭头）/ `ratings5`（5 星）/ `flags3`（3 旗标）/ `traffic4`（4 交通灯）；
    `thresholds` 长度必须 = 图标数 - 1 且升序（长度不符回退缺省），`thresholdType`
    支持 `percent`（0-100 相对区域 min/max）与 `number`（绝对值）；缺省阈值随图标数
    生成（3 图标 33/67、4 图标 25/50/75、5 图标 20/40/60/80）；非升序 / 百分比越界整条丢弃。
  - **数据条**：新增 `direction`（`ltr` / `rtl`，前端 rtl 镜像到右侧）、`barStyle`
    （`gradient` 渐变 / `solid` 实心，也可用 `style:"gradient"|"solid"` 兼容旧数据）、
    `border`（true 画边框）；正/负值颜色仍由 `positiveColor` / `negativeColor` 控制。
    前端 `DataBarVisual` 输出 `direction` / `solid` / `border`，`Grid` 渲染
    `.sh-databar.solid` / `.sh-databar.bordered` 与 `data-direction` / `data-solid` /
    `data-border` 属性。
  - **排名百分比**：`rank.percent=true` 时表示「前/后 N%」（`rank` 仍取 1-100 的百分比），
    前端命中名额 = `max(1, ceil(非空数值个数 × N / 100))`；`rankDirection` 决定前/后。
  - **XLSX 映射**：
    - 7 种图标集 → Excel 经典图标集 `3Arrows` / `3TrafficLights1` / `4Arrows` /
      `5Arrows` / `5Rating` / `3Flags` / `4TrafficLights`，阈值写 `cfvo type="percent|num"`；
    - 数据条方向 / 边框 / 负值色 → `x14:dataBar` 扩展（`direction="rightToLeft"`、
      `border="1"`、`gradient="0"`、`x14:negativeFillColor`）；未显式实心但需要 x14 的
      数据条会按实心写入并给中文 warning；
    - 排名百分比 → `<cfRule type="top10" percent="1" rank="N">`。
- **Agent 工具参数**：`sheets_add_chart` / `sheets_update_chart` 的 `type` 枚举 15 种并新增
  `colorScale`；`sheets_conditional_format` 新增 `iconSet`（7 种）、`thresholds`、
  `thresholdType`、`direction`、`barStyle`、`border`、`negativeColor`、`percent` 参数；
  工具摘要输出中文（如「图标集 5 箭头（百分比 10/20/30/40）」「数据条（从右向左/实心/带边框）」
  「前 20%」）。工具总数仍 **41** 个（Batch 10 新增 `sheets_clean` 后为 **42** 个），spec 实测
  **24131 字符（预算 31000）**。
- **测试覆盖**（`tests/office-sheets.test.ts` Batch 9 测试）：模型（15 种图表类型归一化、
  7 种图标集与缺省/自定义阈值、数据条方向/样式/边框/负值色、排名百分比的合法/非法边界）、
  前端纯函数（`bubbleLayout` / `waterfallBars` / `bulletRows` / `heatmapGrid` 的坐标/半径/
  累加/比例/色阶矩阵）、前端条件格式视觉（7 种图标集分档、数据条 rtl/solid/border、
  前/后 N% 命中名额）、服务层与 HTTP（4 种新图表 + 气泡 3 列校验、条件格式增强 CRUD 与
  平铺更新、非法图标集/阈值 400）、XLSX（`c:bubbleChart` + xVal/yVal/bubbleSize 区域引用、
  三种降级 warning、7 种图标集 cfvo、x14 数据条、top10 percent）、Agent 工具枚举/中文摘要/
  spec 预算，以及 UI 装配与文档同步。

### 7.31 AI 执行动作：确定性清洗 + 一键生成图表（Batch 10）

Batch 7 的 AI 助手只给建议（只读）；Batch 10 在同一个面板上增加两个**可执行**动作：
「执行清洗」（`sheets-ai-clean-execute`）走确定性规则直接写工作簿，「生成图表」
（`sheets-ai-chart`）把 AI/规则推荐的结构化图表配置交给既有图表创建端点。

- **确定性清洗（不调用模型）**：服务端 `server/apps/sheets/clean.ts` 的纯函数
  `cleanCellText` / `cleanCells` 按固定顺序处理字符串输入：
  1. `removeInvisible` 去除零宽/软连字符/BOM/控制字符；
  2. `fullwidth` 全角数字/字母与常用全角标点（`，．％＋－（）` 等）转半角，全角空格转普通空格；
  3. `trim` 去首尾空格；
  4. `collapseSpaces` 连续空格合并为一个；
  5. `emptyToNull` 清洗后为空 → 空值（删除单元格内容，保留样式）；
  6. `dateText` 文本日期统一为 `YYYY-MM-DD`（支持 `YYYY/M/D`、`YYYY.M.D`、`YYYY年M月D日`，
     校验真实日期；非法日期保持原文本）；
  7. `numberText` 数字文本 → 数值（`"1,200"` → `1200`；保留前导零文本如 `"007"`，
     超出 `Number.MAX_SAFE_INTEGER` 的整数保持文本）；
  8. `percentText`（可选，`percent:true` / 面板「百分比文本转小数」勾选）`"12.5%"` → `0.125`。
  **跳过**：公式（`=` 开头）、错误值单元格、spill 只读单元格、数字/布尔/空值、note-only 单元格。
- **HTTP**：`POST /api/office/sheets/:id/clean`，body `{sheetId, range, percent?, unlockProtection?}`
  → `{ok:true, sheetId, sheetName, range, revision, cellsChanged, operations:[{type,label,count,refs}],
  preview:[{ref,before,after,operations}], skipped, percent, previewTruncated}`。
  写操作语义与其它写入一致：`expectedRevision`（body / `If-Match` / `X-Office-Revision`）过期返回
  **409 `revision_conflict`**；range 保护下 403 `protected`（`unlockProtection` 可绕过，密码保护需先解锁）；
  缺少 `sheetId` → 400，缺少/非法 `range` → 400 `invalid_range`；**没有可清洗内容时不写库、不推进 revision**；
  预览最多 200 条（`previewTruncated` 给出剩余数量）。
- **前端**：AI 面板新增「🧼 执行清洗」与「📊 生成图表」按钮、`sheets-ai-clean-percent` 复选框；
  清洗结果区 `sheets-ai-clean-report`（`sheets-ai-clean-ops` 操作汇总、`sheets-ai-clean-preview`
  前后值预览）与「撤销清洗」`sheets-ai-clean-undo`（用预览里的前值写回并自动保存；
  变更 >200 条时禁用并提示用「版本」面板恢复）；区域默认取当前选区，单格选区时自动扩为已用区域。
- **一键生成图表**：`POST /api/office/sheets/:id/ai` 的 `action=suggestChart` 返回
  `{chart:{type,title,range,xAxis?,yAxis?,source:"ai"|"deterministic"}, fromAi, note?}`；
  AI 输出要求严格 JSON（`{type,title,xAxis,yAxis}`），解析容忍代码围栏/前后说明/中文字段名/
  中文类型名（`柱状图`→column、`折线图`→line 等）；**未配置模型、AI 失败/超时、输出无法解析
  都不返回 4xx/5xx**，而是回退到确定性推荐并在 `note` 说明原因（`text` 仍可读）。
  前端把推荐配置用 `buildSheetChartInput` 转成 `POST /:id/charts` 请求（带 expectedRevision），
  成功后重新拉取工作簿；报告区 `sheets-ai-chart-result` / `sheets-ai-chart-note` 标明「AI 推荐 /
  确定性规则推荐」与区域。
- **确定性推荐规则**（`recommendChartFromMatrix`，纯函数）：首行表头 + 数值列（≥60% 单元格可解析）；
  首个文本列作分类轴；**≥2 个数值系列 → 柱状图**；单系列且分类值像日期/月份/季度 → 折线图；
  其它 → 柱状图；标题由「数值轴按分类轴」生成（如「销售按月份」），轴标题来自表头；
  区域固定为请求区域（含表头行），保证图表端点可直接创建。
- **Agent 工具 `sheets_clean`**：写入 `id/sheetId/range/percent?/expectedRevision`，返回中文
  变更统计、操作计数、前后预览（前 8 条）与 revision；与 HTTP 端点共用 `service.cleanRangeOp`。
  AI 图表推荐**不暴露为工具**（需要大段区域数据且创建图表可复用 `sheets_add_chart`）。
- **限制**：清洗只处理字符串输入（公式/错误值/spill 跳过），不删除重复行、不分列；
  百分比转小数是可选行为；前导零文本不会被转成数字；日期只统一「年在前」的文本格式
  （`M/D/YYYY`、Excel 日期序列号不转换）；图表推荐只覆盖 8 种经典类型（气泡/瀑布等可在
  图表编辑面板继续修改），推荐不创建图表直到前端调用创建端点。

### 7.32 表头筛选按钮：自动筛选下拉（Batch 10）

- **数据模型**：
  - `SheetTab.autoFilter?: string`：表头筛选区域（A1 文本，持久化；存在时表头行渲染筛选按钮）。
    `PATCH /tabs/:sheetId {autoFilter:"A1:D20"}` 设置（设置新区域会清除旧筛选条件）、
    `{autoFilter:null}` 关闭并清除筛选条件；非法区域 400；是视图状态，不受 range 保护拦截。
  - `SheetFilter.text?: {operator:"contains"|"notContains"|"beginsWith"|"endsWith", value:string}`：
    文本条件；与 `values`/`hideEmpty` 同时满足才显示（AND 语义），值去空白、≤200 字。
  - 旧工作簿没有 `autoFilter` 时，若已有 `filter`/活动筛选视图，按钮按该筛选区域渲染（向后兼容）。
- **交互**：筛选区域首行（表头行）每个列单元格右侧显示 `sheet-filter-button`（`data-filtered="1"`
  高亮已筛选列）；点击打开 `sheet-filter-dropdown`：
  - 升序 / 降序：调用既有 `POST /:id/sheets/:sheetId/sort`；`filterSortPayload` 把排序区域
    调整为**表头行以下的数据行**（表头不参与排序）并把绝对列换算成区域内 1-based 列。
    排序会实际修改数据，受保护/未解锁时按钮禁用并提示「排序会修改数据」；
  - 按值多选：唯一显示值（自然排序，最多 50 个 + `sheet-filter-search` 搜索；`sheet-filter-select-all`
    全选/反选；`sheet-filter-value` 复选；超出 50 个提示搜索后选择）；
  - 文本筛选：`sheet-filter-text-op`（包含/不包含/开头是/结尾是）+ `sheet-filter-text-value`
    + `sheet-filter-text-apply`；
  - `sheet-filter-hide-empty` 隐藏空值；`sheet-filter-apply-values` 应用；`sheet-filter-clear` 清除
    条件（保留筛选区域）；`sheet-filter-disable` 关闭表头筛选区域（同时清除条件）；
  - 活动筛选视图存在时显示 `sheet-filter-view-notice` 与「退出筛选视图」`sheet-filter-exit-view`，
    下拉不直接修改视图条件（先退出再改工作表普通筛选）；
  - 受保护/未解锁时 `sheet-filter-hint` 提示；下拉错误 `sheet-filter-error`、忙碌 `sheet-filter-busy`。
- **持久化与 revision**：所有操作通过 `PATCH /tabs/:sheetId {filter|autoFilter}`（带
  `expectedRevision`），冲突 409 后前端刷新并保留下拉错误提示；筛选是视图状态，与数据 revision
  共享同一版本号但不会修改单元格。
- **前端纯函数（`utils.ts`，可单测）**：`filterTextMatches`（大小写不敏感）、
  `filterKeepsDisplayValue`、`filterHasConditions`、`filterHeaderRegion`（autoFilter → filter 回退）、
  `headerFilterValues`（只取表头行以下的数据行、去重/自然排序/≤50/搜索/截断标记）、
  `buildSheetFilter`（空值去重、文本校验、
  无条件下返回 undefined）、`filterConditionSummary`、`filterSortPayload`、`filterDropdownPosition`
  （视口内定位）；`filterHiddenRows` 已扩展文本条件（与值/hideEmpty AND），并在存在
  `autoFilter` 时跳过区域首行（表头不会被筛掉）。
- **共存**：下拉修改的是 `sheet.filter`（单表普通筛选），与筛选面板/筛选视图共用同一份条件模型；
  筛选面板新增「表头筛选按钮」区（`sheet-header-filter-enable` / `sheet-header-filter-disable`）
  用于为草稿区域启用/关闭 `autoFilter`；面板保存时会保留同区域/同列的文本条件。
- **限制**：筛选仍是**单列条件**（`sheet.filter` 只记录一列；下拉在另一列应用会替换当前条件），
  不是 Excel 多列 AutoFilter 叠加；值列表最多 50 个（服务端候选上限 200）；筛选不写入 XLSX
  （导出仍为完整数据 + warning）；排序会实际修改数据（不是视图排序），受保护时会被拦截。

### 7.33 原生 XLSX 透视表写入（Batch 11）

此前 XLSX 导出对数据透视表只能给 warning（ExcelJS 4.x 不能写 pivotTable/pivotCache）。Batch 11
新增 `server/apps/sheets/xlsx-pivots.ts`（ZIP/OOXML 工具从 `xlsx-charts.ts` 抽到
`server/apps/sheets/xlsx-zip.ts` 复用）：`export.ts` 在图表后处理之后调用
`postProcessXlsxPivots(buffer, workbook)`，把每张在线透视表写成 **Excel 原生数据透视表**，
Excel 打开后是可选中、可刷新、可继续编辑的真实 pivot。

- **写出的部件（每张透视表一套，落在各自的新工作表）**：
  - `xl/worksheets/sheetN.xml`（承载透视表的新工作表，名称取透视表名，冲突自动 `(2)`）+
    `xl/worksheets/_rels/sheetN.xml.rels`（`pivotTable` 关系）；工作表 XML 本身不需要
    pivot 标记（与 Excel 16 实际产物一致，关系挂在 rels 上）；
  - `xl/pivotTables/pivotTableN.xml`：`pivotTableDefinition`（`name` / `cacheId` /
    `location ref` / `pivotFields`（axisRow/axisCol/axisPage + items）/ `rowFields` /
    `colFields`（多值字段追加 `-2` 数据轴）/ `rowItems`（多行字段父级小计行 + 叶子行 +
    grand）/ `colItems`（多列字段 `t="default"` 小计列 + grand，多值字段每个数据字段一列）/
    `pageFields` / `dataFields`（sum/count/average/min/max → `subtotal`）/
    `pivotTableStyleInfo`）；
  - `xl/pivotCache/pivotCacheDefinitionN.xml`：`cacheSource/worksheetSource` 指向源工作表与
    区域（如 `ref="A1:E10" sheet="数据"`）、`cacheFields` 共享项（维度字段枚举文本/数值/
    布尔/空白；纯数值值字段写 min/max 区间；文本值字段写空 sharedItems + 记录字面量）、
    `recordCount`、**`refreshOnLoad="1"`**（Excel 打开时按源区域刷新，值与在线计算一致）；
  - `xl/pivotCache/pivotCacheRecordsN.xml`：数据源逐行记录（`<x>` 共享项下标 / `<n>` 数值 /
    `<b>` 布尔 / `<e>` 错误 / `<m>` 空白）；
  - `xl/pivotTables/_rels/pivotTableN.xml.rels` → pivotCacheDefinition、
    `xl/pivotCache/_rels/…/pivotCacheDefinitionN.xml.rels` → pivotCacheRecords、
    `xl/_rels/workbook.xml.rels` 增加 `pivotCacheDefinition` 与承载工作表关系、
    `xl/workbook.xml` 增加 `<sheets>` 条目与 `<pivotCaches><pivotCache cacheId r:id>`、
    `[Content_Types].xml` 补 worksheet / pivotCacheDefinition / pivotCacheRecords /
    pivotTable override。
- **映射语义**：
  - `rows`（行字段，1–3）→ `rowFields` + `axisRow`；多行字段按在线矩阵的层级生成父级小计行
    （简化 outline 布局：`outline="1" outlineData="1" indent="0"`）；
  - `columns`（列字段，0–2）→ `colFields` + `axisCol`；多列字段生成 `t="default"` 小计列；
  - `values`（1–6 个，sum/count/average/min/max）→ `dataFields` 的 `fld` + `subtotal`；
    超过 1 个值字段时列轴追加 `<field x="-2"/>`（Excel 的多值字段布局）；
  - `filters`（页筛选，0–5）→ `pageFields` + `axisPage`：**单值筛选**写
    `pageField item="共享项下标"`；**多值筛选**把未选中的共享项标 `h="1"`（Excel 原生多选页
    筛选），`(空白)` 同样可筛选；
  - 行/列总计（`rowGrandTotals/colGrandTotals` 默认 true）与总计行始终写入；
  - **计算字段（calculated）无法原生映射**（Excel 计算字段需要计算项/公式缓存）→ 跳过并给
    中文 warning（在线预览/透视结果 CSV 仍包含）；源区域无明细行、同一字段同时用于行/列
    （或行/列与页筛选）、列轴组合过多（>64 列）时跳过该透视表并 warning；
  - `refreshOnLoad=1` 让 Excel 打开时按 `worksheetSource` 重新读取导出的数据表（含 exceljs
    写出的公式缓存值）刷新缓存；因此即使 5000 行缓存截断，Excel 仍会渲染完整数据。
- **上限与回退**：单次导出最多 **10 个透视表**（多工作表共享，超出截断 + warning）；
  `pivotCacheRecords` 每表最多 **5000 行**（超出截断 + warning）；**没有透视表时完全不重写
  ZIP**（与 exceljs 原始 buffer 字节级一致）；后处理任何异常回退为图表后处理产物 + 中文
  warning，导出本身绝不失败；未修改的条目（样式/共享字符串/原工作表…）逐字节保留。
- **端点 / 工具**：导出端点与参数不变（`GET /api/office/sheets/:id/export?format=xlsx`）；
  `sheets_export` 仍是 id / format / sheetId 三个参数，说明更新为「XLSX 含原生 Excel 图表与
  透视表」；工具总数仍 **42** 个，spec 预算 29800 → **31000**。
- **测试覆盖（`tests/office-sheets.test.ts` Batch 11 测试）**：exceljs 现造含数据的工作簿 →
  `postProcessXlsxPivots` → 自写 `openXlsxZip` 断言 pivotCacheDefinition/Records/pivotTable
  部件、`cacheSource` 区域与 `cacheFields`/`sharedItems` 口径、记录数值、`[Content_Types].xml`
  override、worksheet/pivotTable/cacheDefinition/workbook 六类 rels、`workbook.xml` 的 sheets
  与 pivotCaches、`pivotTable.cacheId` 与 cacheId 一致、多行/多列/多值/页筛选布局、混合与
  空白字段、计算字段 warning、10 个上限、5000 行截断、无透视表字节级一致、坏输入回退、
  ExcelJS 重新打开数据完整；另有导出管线 + HTTP `X-Export-Warnings` 头 + Agent 工具说明与
  spec 预算守护、文档同步断言。
- **真机复核**：导出文件已用本机 **Excel 16（COM）** 打开验证——多行字段/多列字段/多值字段/
  单值·多值页筛选/混合维度/空白维度/3 行 2 值/2 列小计等场景均能正常打开并渲染，pivot 对象
  可选中、数值与在线透视一致（如华东 2024 年 A 品类金额 190）；图表与透视表可同工作簿共存
  （先图表后处理、再透视后处理）。

### 7.34 多列筛选叠加：AND/OR 条件（Batch 12）

- **模型**：`SheetFilter.conditions?: Array<{column, values?, text?, hideEmpty?}>`（≤10 个）+
  `logic?: "and" | "or"`（缺省 and）。旧单列 `column / values / hideEmpty / text` 完全兼容：
  读取时 `sheetFilterConditions()` 归一化成条件列表，单条件写入仍落旧单列形态；多条件时
  `column` 保留首条件列的兼容镜像，`logic` 始终显式记录。同一列允许出现多个条件
  （AND 时逐条同时满足、OR 时任一满足），完全相同的条件归一化时去重。
- **筛选引擎**：`server/apps/sheets/model.ts#sheetFilterHiddenRows()` 纯函数（前端
  `utils.ts#filterHiddenRows` 同语义）：
  - 逐行取每个条件列的显示值（含公式计算值 / 数字格式），`values` / `text` / `hideEmpty`
    同时满足才算该条件命中；AND = 全部条件命中才显示，OR = 任一命中即显示；
  - 存在 `autoFilter` 时区域首行是表头、不参与隐藏；没有有效条件时返回空（不隐藏任何行）；
  - 服务端 `readRange` 额外返回 `filterHiddenRows: number[]`（0-based）与
    `filterConditionCount`，单次最多检查 `MAX_FILTER_EVAL_ROWS = 5000` 行；
  - 行/列增删时 `conditions[].column` 与区域一起平移，被删除列的条件整条丢弃。
- **HTTP**：`PATCH /tabs/:sheetId {filter}` 与筛选视图 CRUD / apply / clear 全部接受
  `conditions + logic`；`GET .../range` 返回的 `filter` / `activeFilter` 保留多列条件，
  并给出服务端算好的 `filterHiddenRows` / `filterConditionCount`；非法条件 → 400 中文。
- **表头筛选下拉（`FilterDropdown.tsx`）**：
  - 顶部「筛选条件（N）」列表（`sheet-filter-conditions` / `sheet-filter-condition`
    / `sheet-filter-condition-label`）逐条展示「第 X 列：条件摘要」，可逐条删除
    （`sheet-filter-remove-condition`）；
  - AND / OR 切换 `sheet-filter-logic`（<2 条条件时禁用并提示）；「添加到筛选」
    `sheet-filter-add` 保留其它列条件、只替换本列条件；「清除全部」`sheet-filter-clear-all`；
  - 「应用筛选 / 清除本列筛选 / 关闭表头筛选」仍复用同一持久化路径（expectedRevision）；
    多列时所有带条件的表头 `sheet-filter-button` 同时高亮（`data-filtered="1"`）。
- **筛选面板（`Editor.tsx`）**：面板同步展示多条件（`sheet-filter-panel-conditions` /
  `sheet-filter-panel-condition` / `sheet-filter-panel-remove`）、逻辑切换
  `sheet-filter-panel-logic` 与「清除全部」`sheet-filter-panel-clear-all`；
  「编辑列」定位后勾选该列值/隐藏空值，应用时把当前列草稿与其它列已确认条件合并。
- **筛选视图**：视图内筛选同样支持多列条件（创建/更新/应用/退出全链路），
  应用视图时 `readRange.activeFilter` 返回视图级多列条件。
- **XLSX**：筛选仍是视图状态、不写入 XLSX；多列筛选在 `X-Export-Warnings` 给出
  「多列筛选（最多 N 个条件，AND/OR 叠加）未写入 XLSX（视图状态）」中文提示。
- **Agent**：`sheets_filter_view` 增加 `conditions`（列号 1 起）与 `logic` 参数；
  list / apply 返回文本用 `describeSheetFilter()` 展示「AND/OR（第 X 列 …；第 Y 列 …）」。
- **测试覆盖**：模型归一化/旧单列兼容/条件去重与上限/AND-OR-空值-文本+值-跨列矩阵；
  服务/HTTP/工具链路（PATCH、readRange 隐藏行、筛选视图、409/400、XLSX warnings）；
  前端纯函数矩阵与 UI/API/类型/CSS/文档静态装配。

### 7.35 AI 条件格式建议与一键应用（Batch 12）

- **动作**：`POST /api/office/sheets/:id/ai` 新增 `action=suggestConditionalFormat`（只读，
  不写工作簿、不推进 revision）。服务端按 `range`（缺省已用区域）读取数据矩阵（≤500×20），
  并把当前工作表已有条件格式作为上下文（提示词里避免重复建议）；返回结构化：
  `{ rules: [{range, rule: {type, operator?, value1?, style, …}, reason}], fromAi, note? }`。
- **AI 输出容错**：只要求模型输出 `{"rules":[…]}` JSON；解析支持代码围栏 / 前后说明文字 /
  裸数组 / rule 平铺在建议项上 / 中文字段；每条规则走 `normalizeConditionalRule` 全量校验
  （8 种类型、样式白名单、between 双值、图标集阈值升序、rank 1-100、custom 公式补 `=`）；
  非法区域（越界/跨表）与非法规则跳过、完全重复规则去重，最多采纳 10 条；全部无效时回退
  确定性建议并给中文 `note`（HTTP 仍 200）。
- **确定性回退**：`recommendConditionalFormatsFromMatrix()`（纯函数）按矩阵特征给建议——
  数值列（≥60% 数字且 ≥2 个值）给「高值（>75% 分位）红底 / 低值（<25% 分位）绿底 / 数据条」
  三条，文本列存在重复值时给「重复值黄底」，最多 5 条；无规律时给一条整区域重复值规则。
  未配置模型 / AI 失败 / 超时 / 输出无法解析都走该回退（`fromAi:false` + `note`），
  与 Batch 10 图表推荐一致。
- **批量应用**：新增 `POST /api/office/sheets/:id/sheets/:sheetId/conditional-formats/apply`
  body `{rules:[{range, rule, reason?}], expectedRevision?, unlockProtection?}`：
  - 每条建议 = 一个条件格式组（range + 单条规则），一次写入、一次 `revision+1`；
  - 最多 10 条；规则合法性/区域裁剪走 `normalizeConditionalFormatSuggestion`；非法建议跳过
    （返回 `skipped`），全部非法 → 400；每表 100 组上限继续生效；
  - 写操作支持 `expectedRevision`（过期 409 且不落地）；受保护工作表按每个应用区域做
    range 保护校验（structure 保护不阻挡条件格式；`unlockProtection` 语义与其它写操作一致）；
  - 响应 `{applied: ConditionalFormat[], skipped, conditionalFormats, revision}`。
- **Agent**：新增工具 `sheets_ai_format`（risk=write）——入参 `rules`（≤10 条
  `{range, rule, reason?}`）+ 可选 `expectedRevision`；成功后返回应用条数/区域摘要/剩余总数/
  新 revision，过期 revision 返回中文 isError。工具总数 42 → **43**，spec 预算
  31000 → **32200**（实测 25300 字符）。
- **前端（`Editor.tsx` + `ai.ts`）**：AI 面板新增「🎨 条件格式建议」
  （`sheets-ai-format-suggest`，loading `sheets-ai-format-loading`）→ 预览
  `sheets-ai-format-result` / `sheets-ai-format-list` / `sheets-ai-format-item`
  （区域 `code` + 类型/参数摘要 + 样式摘要 + 原因 `sheets-ai-format-reason`）+
  来源 `sheets-ai-format-source`（AI 建议 / 确定性规则建议）+ `note` 回退说明；
  「全部应用」`sheets-ai-format-apply-all` 与逐条「应用此条」`sheets-ai-format-apply-one`；
  应用成功后刷新工作簿（`adoptPayload`）并自动打开条件格式面板（`sheets-conditional-format-panel`），
  新规则立即可见；前端纯函数 `conditionalFormatRuleSummaryText` /
  `conditionalFormatStyleSummary` / `buildConditionalFormatApplyRequest` 可单测。
- **测试覆盖**：AI JSON 容错解析（纯 JSON / 代码围栏 / 裸数组 / 平铺 rule / 越界与非法规则
  跳过 / 10 条上限 / 去重 / 失败回退 note）、确定性回退矩阵、fake runner 成功与失败/超时
  回退、HTTP `/ai` 结构化响应且 revision 不变、apply 服务/HTTP/工具（保护 403、
  expectedRevision 409/中文冲突、≤10 条与非法规则 400）、UI 装配与 spec/文档同步。

### 7.36 透视字段高级设置与刷新（Batch 13）

- **模型**：`PivotTableDef.fieldOptions?: Record<string, PivotFieldOption>`（键为行/列字段的
  数据源表头，≤20 个）。`PivotFieldOption = {sort?: "asc"|"desc"|"none"; filter?: string[];
  topN?: number}`：
  - 只接受行/列字段（大小写不敏感匹配，输出用数据源表头的规范写法）；`sort:"none"` 且没有
    其它选项、空 filter、非法 topN（非 1–100 整数）都不落库；
  - `filter` 去控制字符/去重后 ≤100 个；`topN` 必须是 1–100 的整数；旧定义没有该字段完全兼容，
    往返归一化稳定（字段顺序按「行字段 → 列字段」）。
- **引擎语义**（`pivot.ts`）：页筛选（`PivotTableDef.filters`）→ 字段 `filter`（明细行显示值
  命中，空白用 `(空白)`/空串匹配）→ `topN`（按**第一个值字段**聚合值降序取前 N，并列按显示值
  自然排序，多个字段取交集）→ 行分组/列展开/聚合 → 排序：
  - `sort: asc/desc` 按第一个值字段的聚合值（count/sum 恒有值；average/min/max 无数值时该成员
    排在最后），聚合值并列时按显示值中文自然排序兜底；未配置 sort 的字段沿用显示值自然排序
    （数字优先、中文 Unicode、空白最后）；列字段排序影响 `colKeys`。
  - 计算字段仍按**最终行/列聚合值**计算，因此排序/筛选/Top N/计算字段可组合；全部明细行被过滤
    掉时 `meta.warnings` 给中文提示；未知字段的选项在模型层已被过滤。
  - `meta.filteredRows` 反映字段筛选/Top N 之后的明细行数。
- **服务/HTTP**：`preview` 响应增加 `refreshedAt`（服务器计算时间 ISO）、`fieldOptions`、
  `revision`；新增 `POST /:id/pivot-tables/:pid/refresh`（只读重算，**不写工作簿、不推进
  revision**；可带 `expectedRevision`，过期 → 409 `revision_conflict`）。创建/更新时
  `fieldOptions` 与其它字段一样走归一化，并先计算一次校验。
- **Agent**：`sheets_pivot_table` 增加 `fieldOptions` 参数（create/update 透传）与
  `action=refresh`（返回计算时间、结果行数与 revision，支持 `expectedRevision`，过期中文 isError）；
  工具数量仍 43，spec 预算 32200 不变。
- **前端**：`PivotPanel` 字段设置区（`data-testid="sheets-pivot-field-options"`）为每个行/列字段
  渲染排序下拉（`sheets-pivot-field-sort`：不排序/升序/降序）、值筛选多选
  （`sheets-pivot-field-filter`，候选值取数据源前 100 个不同显示值 + 已选值，可 Ctrl/⌘ 多选，
  不选=全部）、Top N 数字（`sheets-pivot-field-topn`，1–100，非法值中文报错不提交）；
  保存时只提交非空选项。预览头新增「最后刷新 HH:MM:SS · 结果 N 行」
  （`sheets-pivot-refreshed-at`）与刷新按钮（`sheets-pivot-refresh` → `POST .../refresh`，
  409 走统一冲突刷新流程），以及排序/Top N/筛选摘要（`sheets-pivot-field-options-summary`）；
  错误统一显示在 `sheets-pivot-error`。
- **XLSX**：字段高级设置是在线预览的派生视图，Excel 原生透视表无法写入（只写原始缓存 +
  轴字段），导出时 `X-Export-Warnings` 给中文 warning；透视结果 CSV 按设置计算。
- **测试覆盖**：模型归一化（字段白名单/排序白名单/filter 上限/TopN 边界/≤20/旧定义/往返）、
  引擎矩阵（行/列聚合值排序、值筛选、TopN sum/count/列字段、计算字段组合、无聚合值成员、
  空白筛选、并列自然排序、全过滤 warning、`computePivotForWorkbook` 入口）、服务/HTTP
  （创建/更新/清除 fieldOptions、preview 字段、refresh 只读与 expectedRevision 409、
  数据源变化后刷新生效、404）、Agent 工具 create/refresh/过期 revision、XLSX warning、
  前端纯函数与 UI 装配。

### 7.37 单元格评论图片附件（Batch 13）

- **模型/表**：`office_sheet_comments` 新增可空 JSON 列 `attachments_json`（Batch 6 旧表在
  模块内按 `PRAGMA table_info` 检查后 `ALTER TABLE ADD COLUMN`，幂等、只在首次访问评论时迁移）；
  附件 `{url, mime, size, name}`：每条评论/回复 ≤ **4 张**、单张 ≤ **5MB**、仅
  `image/png|jpeg|webp|gif`；`url` 只允许本应用上传地址 `/api/office/files/<name>.<ext>`，
  传 `data:image/…;base64,…` 时服务层复用图片上传校验先落盘再规范化成本地 URL（有 store 时按
  磁盘真实文件校验 MIME/大小/存在性）。`parseSheetCommentAttachments` 对坏 JSON/非法条目逐条
  容错，旧评论 NULL 返回时没有 `attachments` 字段。
- **服务**：`addSheetComment` 增加可选第 5 参数 `store`（HTTP/Agent 工具传入），
  `normalizeSheetCommentAttachments(store, raw)` 校验数量/大小/MIME/URL；元素既可以是对象也可以是
  纯 URL 字符串；创建评论与回复都支持；PATCH（解决状态）不改附件。错误统一
  **400 `bad_comment_attachment`**（带序号中文提示：第 N 个图片附件…）。
- **HTTP**：`POST /:id/comments` 的 body 增加 `attachments`；GET 列表/新建/回复响应中原样返回
  `attachments`（评论与回复都有）；评论仍不推进 revision、不写工作簿 JSON。
- **Agent**：`sheets_comment` 增加 `attachments` 参数（图片 URL 数组，≤4 张）；create/reply
  返回文本带「图片附件 N 张」，list 文本每条线程带「图片 N 张」。
- **前端**：评论/回复输入区「🖼 图片」按钮（`data-testid="sheet-comment-attach"`）→ 隐藏多选
  file input（`sheet-comment-attach-input`，accept png/jpeg/webp/gif）→ 本地校验
  （`validateCommentAttachmentFile`：数量/类型/大小，中文提示）→ FileReader data URL →
  `POST /api/office/uploads`（复用图片上传）→ `mergeCommentAttachments` 去重/上限 →
  缩略图预览（`sheet-comment-attach-preview`）+ 删除（`sheet-comment-attach-remove`）+ 上传中
  `sheet-comment-attach-status`；评论列表缩略图（`sheet-comment-attachment`）点击打开大图
  预览层 `sheet-comment-image-viewer`（Esc / 点遮罩 / 右上角关闭按钮）；新建评论弹层与回复
  输入区共用同一选择器，提交成功清空草稿，失败保留并中文提示。
- **测试覆盖**：模型纯函数（URL 白名单/data URL 大小/MIME+size/坏 JSON）、表迁移（旧表
  ALTER）、服务 CRUD（评论与回复附件、data URL 落盘、旧评论兼容、坏 JSON、数量/大小/MIME/
  URL 失败 400、不推进 revision）、HTTP（201 带 attachments、GET 返回、400
  `bad_comment_attachment`）、Agent 工具（create/list、schema、非法附件 isError）、
  前端纯函数与 UI/API/类型/CSS/文档装配。

### 7.38 趋势线扩展：多项式 / 指数 / 对数（Batch 14）

- **模型**：`ChartTrendlineType` 扩到 6 种：`linear` / `movingAverage` /
  **`polynomial`** / **`exponential`** / **`logarithmic`** / `none`；`ChartTrendline`
  新增 `order?: number`。`normalizeChartTrendline` 规则：
  - `polynomial` 的 `order` 收敛到 **2–3**（缺省 2，`MIN/MAX/DEFAULT_TRENDLINE_ORDER`）；
  - `exponential` / `logarithmic` 不携带 period/order；`linear` 忽略两者，
    `movingAverage` 周期仍收敛到 2–20；`none` / 非法类型 → 不落库（清除）；
  - 颜色仍走样式白名单（≤40 字、非法色丢弃但保留趋势线）。
- **拟合纯函数**（`web/.../utils.ts#fitTrendline(points, type, order?)`，可单测）：
  - 输入支持 `{x,y}` 数组或纯 y 数组（x = 下标）；输出
    `{type, requested, fn?, points, r2?, warning?, fallback}`；
  - `linear`：最小二乘直线（首尾两点 + `fn`）；`polynomial`：2–3 阶最小二乘多项式
    （高斯消元解正规方程，曲线按 33 点采样）；`exponential`：对 `(x, ln y)` 做线性回归后
    `y = a·e^(b·x)`（**忽略 y≤0 的点**）；`logarithmic`：`y = a + b·ln(x)`
    （**忽略 x≤0 的点**）；`movingAverage`：按 x 顺序的移动平均折线；
  - **R² = 1 - SSres/SStot**（有效点 <2、y 方差为 0 或预测非有限值 → undefined）；
  - **退化/数据不足回退线性**并给中文 `warning`：多项式点数 ≤ 阶数、指数有效点 <2 或
    x 方差为 0、对数有效点 <2 或 ln x 方差为 0；此时 `type:"linear"`、`fallback:true`，
    标签显示「趋势线（已退回线性）」；linear 也无法拟合（无点）时 `points: []`。
- **前端 SVG（`ChartSvg.tsx`）**：分类轴图表（bar/column/line/area/combo）每个系列独立
  拟合：回归曲线虚线（`stroke-dasharray 6 4`）、移动平均实线；散点图以第一个系列为 x，
  linear/多项式/指数/对数都可绘制（移动平均不适用）；图例项来自
  `chartTrendlineLabel()`（「趋势线（2 阶多项式）」「趋势线（指数）」「趋势线（对数）」）；
  图右上角显示 R²（`data-testid="chart-trendline-r2"`）与退化/忽略点的中文提示
  （`chart-trendline-warning`，样式 `.sh-chart-trendline-note`）。
- **图表面板（Editor）**：趋势线下拉扩到 6 项；`polynomial` 时出现阶数下拉
  `sheet-chart-trendline-order`（2/3 阶）；非「无」时显示提示
  `sheet-chart-trendline-hint`（指数忽略 y≤0、对数忽略 x≤0、数据不足自动退回线性）；
  `ChartDraft.trendlineOrder` 参与新增/编辑保存，`chartTrendlineOf()` 负责收敛参数。
- **HTTP/Agent**：`POST/PATCH /charts` 接受新类型与 `order`（非法类型 400 `bad_chart`，
  中文错误列出 6 种类型）；`sheets_add_chart` / `sheets_update_chart` 的 `trendline`
  参数枚举与 `order` 同步，返回摘要「多项式趋势线（3 阶）/指数趋势线/对数趋势线」。
- **XLSX**：图表本身仍写原生 Excel 图表，但趋势线（含新类型）不写入 →
  `X-Export-Warnings` 中文 warning 列出「多项式/指数/对数」并提示可在 Excel 中右键添加
  原生趋势线；JSON 导出保留完整 type/order/color。
- **限制**：多项式 2–3 阶（更高阶易过拟合，不提供）；指数要求 y>0、对数要求 x>0
  （非正点被忽略并提示）；R² 仅展示不参与计算；移动平均仍不适用于散点图；
  饼/雷达/漏斗/仪表盘/树状/气泡/瀑布/子弹/热力不绘制趋势线（配置会保存）。

### 7.39 透视行层级展开与折叠（Batch 14）

- **模型**：`PivotTableDef.expanded?: string[]` —— 行层级已展开的父级路径（JSON 数组文本，
  如 `["2024","华东"]`，与 `matrix.hierarchy.nodes[].path` 同格式）。
  - **缺省（undefined）= 全部展开**；`[]` = 全部折叠；数组 = 只有列出的父级展开；
  - 归一化 `normalizePivotExpanded()`：字符串去控制字符/首尾空白、长度 1–600、
    去重、**≤200 个**（超出截断）、非法输入忽略；行字段只有 1 个时归一化丢弃（没有层级）；
  - PATCH 语义：传数组整体替换、传 `null` 清除（回到缺省全部展开）；旧工作簿没有该字段完全兼容。
- **计算引擎（`pivot.ts`）**：
  - 行字段 ≥2 个时按前缀构建父级节点树（先序：父节点在子节点之前，同层顺序与叶子行一致）；
    `matrix.hierarchy = {fieldCount, nodes[], expanded[], defaultExpanded, visibleRowCount,
    collapsedCount}`；
  - 每个节点包含 `path / parts / label / level / field / parentPath / collapsible /
    expanded / visible / leafCount / cells / rowTotals`（有计算字段时再加
    `calculatedCells / calculatedRowTotals`）；**父级聚合值 = 子树叶子的聚合累加器合并**
    （sum/count 累加、average 用 sum/numericCount、min/max 取极值、错误传播），
    展开/折叠都返回，折叠时直接用于显示父级聚合值；
  - `matrix.rows` 只返回**祖先全部展开的叶子行**（新增 `level/path/parentPath`）；
    `meta.rowGroups` 仍是数据叶子组数，`meta.visibleRows` 为可见叶子数；
    行列总计/总计仍按全部明细行计算，**折叠不改变任何聚合口径**；
  - 纯函数 `pivotHierarchyPath(parts)`（JSON 数组文本，避免字段值含 " / " 歧义）与
    `pivotDisplayEntries(matrix)`（父级行 + 可见叶子行的显示序列，预览与 CSV 共用）。
- **CSV**：多行字段时按显示序列输出——先父级聚合行（行字段列按层级填值、其余留空），
  再其可见叶子行；折叠父级的子行不出现；末尾总计行不变（仍按全部明细）。
  单行字段 CSV 与旧版完全一致。
- **前端（`PivotPanel`）**：
  - 预览表用 `pivotDisplayRows(matrix)`：父级行（`sheet-pivot-group-row`，带层级缩进与
    「N 项」叶子计数）+ 叶子行（`sheet-pivot-row-head`，按 level 缩进）；
  - 行头「▸/▾」按钮 `sheet-pivot-hierarchy-toggle`（`data-path` / `data-expanded` /
    `aria-label`），点击调用 `pivotToggleExpandedPath(hierarchy, path)` 计算新的展开列表并
    `PATCH pivot {expanded}`（带 expectedRevision；409 走统一冲突刷新流程），成功后刷新预览；
  - 预览头显示层级摘要 `sheets-pivot-hierarchy-summary`（`pivotHierarchySummaryText`：
    层数/父级数/已折叠数/可见行数）与「全部展开」「全部折叠」按钮
    （`sheets-pivot-expand-all` / `sheets-pivot-collapse-all`，分别 PATCH `null` / `[]`）；
  - 展开/折叠状态随透视表定义持久化（PATCH pivot），重开工作簿后恢复；预览底部提示
    最后刷新时间与可见行数。
- **HTTP/Agent**：`POST/PATCH /pivot-tables` 接受 `expanded`；`preview`/`refresh` 响应矩阵
  带 `hierarchy` 与 `visibleRows`；`sheets_pivot_table` 增加 `expanded` 参数
  （create/update 透传，≤200），工具摘要显示「行层级默认全部展开 / 全部折叠 /
  已展开 N 个父级」，预览文本含「行层级：N 层 · M 个父级 · 已折叠 K 个」并输出父级聚合行。
- **XLSX**：Excel 原生透视表按全部展开写入（无法表达折叠视图）→ 中文 warning；
  在线预览与透视结果 CSV 按折叠状态显示。
- **测试覆盖**：模型归一化（上限/去重/单行字段丢弃/null 清除/往返）、引擎
  （2–3 级层级、先序节点、parentPath、父级聚合、默认全展开、部分/全部折叠、可见行过滤、
  display entries、CSV 父级行、单行字段无 hierarchy）、服务/HTTP（创建带 expanded、
  PATCH 持久化 + 重载、null 清除、[] 全折叠、expectedRevision 409、404）、
  Agent 工具（参数/摘要/预览文本）、前端纯函数与 UI/API/类型/CSS/文档装配、XLSX warning。

| 限制 | 值 |
|---|---|
| 行数 / 列数 | 50000 / 200（默认 200 / 26；自动扩容，超限报错） |
| 工作表数 | 50 |
| 合并区域数 | 10000 / 表 |
| 图表数 | 100 / 表；类型 15 种（bar/column/line/area/pie/scatter/radar/combo/**funnel/gauge/treemap/bubble/waterfall/bullet/heatmap**），自定义配色 ≤10；热力色阶 2/3 色；**气泡图区域必须 ≥3 列（X/Y/大小）**；**Batch 14：趋势线 5 种拟合（linear/movingAverage/polynomial 2–3 阶/exponential/logarithmic）+ none，颜色 ≤40 字** |
| 数字格式 | 预设名或格式串，≤120 字；引号必须成对；无限制定义数量（受单元格数约束） |
| 单元格图片 / 浮动图片 | 单元格图片 200 / 表（每个宿主单元格最多一张）；浮动图片 50 / 表；单张图片 URL ≤1,000,000 字符（data URL 约 750KB）；显示尺寸 8–4000px |
| 工作表保护 | 每表 1 份保护设置；range 模式可编辑区域 ≤30 个；提示文案 ≤200 字；**Batch 5 密码 4–64 字（scrypt 哈希 ≤200 字）、解锁 token/会话窗口 10 分钟** |
| 动态数组 spill | 单表最多 10000 个溢出单元格；矩阵列数 ≤20；SEQUENCE ≤100000 格；spill 目标被占用/重叠/超表范围 → `#SPILL!` |
| 工作表复制 / 隐藏 | 复制不改变源表，副本子元素 id 重新生成；工作簿 ≤50 表；隐藏表至少保留 1 个可见表 |
| 数据工具 | 分列最多 100 列、单次处理行数受工作表上限约束；删除重复项按依据列组合去重（区域行数受工作表上限约束） |
| 套用表格格式 | 20 个区域 / 表；区域必须为合法矩形且两两不重叠 |
| 历史版本 | 50 条 / 工作簿（超出裁剪最旧）；快照内容与工作簿 JSON 同构，受单元格/行列上限约束 |
| 公式校验 | 单次最多求值检查 20000 条公式（其余只做语法/静态检查）；问题清单最多 30 条进 Agent 文本 |
| 条件格式 | 100 组 / 表，20 条规则 / 组；自定义公式 ≤200 字、单次读取最多逐格求值 5000 格；**Batch 9：图标集 7 种、阈值数 = 图标数 - 1 且升序（百分比 0-100 / 数值），数据条 direction ltr|rtl / barStyle gradient|solid / border，排名 rank 1-100（percent 时表示前/后 N%）** |
| 迷你图 | 100 个 / 表；数据源 2–200 个点、本表单行/单列 |
| 筛选视图 | 30 个 / 表；名称 ≤60 字 |
| 表头筛选（Batch 10） | `autoFilter` 必须是本表内矩形区域；唯一值下拉最多显示 50 个（服务端候选上限 200）；文本条件 ≤200 字；Batch 12 起 `sheet.filter` 支持最多 **10 个列条件**（`conditions`）与 AND/OR，旧单列字段仍兼容 |
| 多列筛选（Batch 12） | 每份筛选 ≤10 个条件、每个值条件 ≤200 个候选值、文本 ≤200 字；服务端筛选引擎 `readRange.filterHiddenRows` 单次最多检查 **5000 行**（超出部分不返回隐藏行）；同一列允许重复条件（AND 合并语义） |
| AI 条件格式建议（Batch 12） | 区域 ≤500 行 × 20 列（超出截断提示）；建议最多采纳/应用 **10 条**；规则必须通过 8 种条件格式校验（非法建议跳过，全部非法 400）；建议本身只读，应用为写操作（expectedRevision + 区域保护校验） |
| AI 执行清洗（Batch 10） | 单次清洗区域 ≤200000 格；只处理字符串输入（公式/错误值/spill/非文本跳过）；预览最多 200 条（`previewTruncated` 给出剩余数量）；无变更不写库、不推进 revision |
| AI 图表推荐（Batch 10） | 只推荐 8 种经典类型（column/bar/line/area/pie/scatter/radar/combo）；区域 ≤500 行 × 20 列（超出截断提示）；未配置模型/AI 失败/输出无法解析时回退确定性规则并返回 200（`note` 说明） |
| 隐藏行列 / 分组（Batch 15） | 隐藏索引最多 **500** 个（`MAX_HIDDEN_INDICES`，且至少保留 1 行/列可见）；分组 **100 组 / 表**、每组至少 2 行/列、层级 **1–7**（同方向同层级重叠区间自动合并，不同层级可嵌套）；`outline` 写法与 `groups` 等价 |
| 数据验证 | 200 条 / 表，列表选项 200 个 / 条 |
| 数据透视表 | 20 个 / 表；行字段 3 / 列字段 2 / 值字段 6 / 过滤字段 5；**计算字段 10 个 / 表（label ≤60 字、公式 ≤200 字、引用仅限值字段来源/别名与行/列字段数据源）**；过滤值 200 个 / 字段；**Batch 13：字段高级设置 ≤20 个行/列字段、值筛选 ≤100 个值、Top N 1–100、排序 asc/desc/none**；**Batch 14：行层级展开路径 `expanded` ≤200 个、单路径 ≤600 字（行字段 ≥2 个才生效）；折叠只影响预览/CSV/XLSX warning，总计仍按全部明细** |
| 单元格备注 | 2000 字 / 格（NUL/控制字符与首尾空白被清理） |
| 单元格/区域评论 | 200 条 / 工作表（含回复）；正文 4000 字 / 条；author ≤60 字；ref 必须是表内 A1 或矩形区域（不支持整行整列）；一个 ref 可有多条线程；**Batch 13：图片附件 4 张 / 条、单张 5MB、仅 png/jpeg/webp/gif、url 仅 `/api/office/files/…` 或 data URL** |
| 表格 AI 助手（Batch 7） | 区域 ≤500 行 × 20 列（超出截断并在提示词/响应说明）；输入 ≤20000 字符、矩阵文本 ≤18000 字符；输出 ≤20000 字符；指令 ≤500 字、公式 ≤1000 字；单次 30s 超时；AI 不写库、不推进 revision |
| 图表数据表 / 趋势线（Batch 7/14） | 数据表最多显示 6 行（超出 `…` 标记，完整数据仍在单元格）；移动平均周期 2–20（缺省 3）；**多项式阶数 2–3（缺省 2）**；趋势线颜色 ≤40 字；指数趋势线要求 y>0、对数趋势线要求 x>0（非正点忽略并提示），数据不足/退化自动退回线性；R² 见图表右上角（不参与计算）；饼/雷达/漏斗/仪表盘/树状/气泡/瀑布/子弹/热力不绘制趋势线，散点图不绘制移动平均 |
| 一次筛选候选值 | 200 |
| 单元格文本 | 32000 字符 |
| 冻结行列 | 50 |
| 一次格式化 | ≤ 200000 个单元格 |
| 查找命中 | 200（HTTP）/ 500（前端面板） |
| 导入 | CSV 行/列超限直接报错；最多 50 个 sheet |
| 打印 | 最多 2000 行 × 200 列（超出时页脚提示，完整数据请导出 XLSX） |
| XLSX 数据验证 | 单区域 ≤ 5000 格逐格写入；更大区域用范围 key 一次写入 sqref |
| 原生 XLSX 图表（Batch 8/9/14） | 单次导出最多 **50 个图表**（多工作表共享，超出截断 + warning）；每张表一个 drawing（与浮动图片合并）；单图表数据区域 ≤5000 格逐格求值；漏斗/仪表盘/树状降级，趋势线/数据表不写入，饼图只写第一个系列；**Batch 9：气泡图原生 `c:bubbleChart`，瀑布/子弹/热力降级为柱/条 + 中文 warning（气泡区域 <3 列跳过）**；**Batch 14：趋势线 warning 类型标签含多项式/指数/对数** |
| 原生 XLSX 透视表（Batch 11） | 单次导出最多 **10 个透视表**（多工作表共享，超出截断 + warning）；每表一个 pivotCache，`pivotCacheRecords` ≤**5000 行**（超出截断 + warning，Excel 打开按源区域刷新为完整数据）；源区域必须有表头且至少 1 行明细；同一字段不能同时用于行/列（或行/列与页筛选）；列轴组合 >64 列跳过；计算字段不写入（中文 warning）；行字段 ≤3 / 列字段 ≤2 / 值字段 ≤6 / 页筛选 ≤5；**Batch 14：行层级折叠不写入（按全部展开），`expanded` 存在时给中文 warning** |

## 9. 已知限制

1. **内部复制/粘贴靠剪贴板文本匹配识别**：只有当粘贴内容与「上次在表格里复制」的 TSV
   完全一致时才按相对引用重写；如果期间在其它应用改过剪贴板再粘贴回来，会当作外部
   粘贴保持原样（与 Excel 的跨应用行为一致）。填充柄不复制备注。
2. **`$` 绝对引用在行/列增删时仍会跟随被引用的单元格**：这是 Excel 的真实语义
   （`$` 只锁定复制/填充时的相对偏移）。若期望「`$` 引用完全不动」，应在插入/删除
   前固定区域或改用命名区域。
3. **XLSX 原生图表是「后处理写 OOXML」而不是 ExcelJS 能力**：Batch 8 起导出时由
   `xlsx-charts.ts` 在 exceljs 产出 buffer 后再写 chart/drawing/rels/Content-Types，
   条形/柱/折线/面积/饼/散点/雷达/组合为精确映射；漏斗/仪表盘/树状图降级为条形/饼/柱状；
   组合图按「首个系列柱状 + 其余折线」写入（与在线预览一致）。**Batch 9：气泡图为原生
   `c:bubbleChart`（X/Y/大小三个区域引用）；瀑布/子弹/热力图降级为柱/条并给中文 warning
   （首值累加、目标标记、矩阵色阶不写入 XLSX）**。趋势线、数据表不写入
   （中文 warning）；一次最多写 **50 个图表**（超出截断 + warning）；饼图只写第一个系列。
   后处理失败会回退为 ExcelJS 原始文件（图表数据仍在单元格中，导出不失败）。
4. **筛选不写入 XLSX**：筛选是视图状态（不是 Excel 的 AutoFilter），导出 XLSX 时只导出
   完整数据并给出 warning（含 Batch 10 的 `autoFilter` 表头筛选区域）；需要完整往返请用 JSON 导出（包含 `conditionalFormats` /
   `validations` / `notes` / `filter` / `filterViews` / `sparklines` / `hiddenRows` /
   `hiddenCols` / `groups`）。条件格式（含数据条/色阶/图标集/排名/自定义公式）与数据验证
   已写入 XLSX；**Batch 9 起数据条方向/边框/负值色写入 x14 扩展、7 种图标集与排名百分比
   均写入；未显式实心但需要 x14 的数据条会按实心写入并给 warning**。
5. **筛选是视图级**：按列隐藏不匹配行，不修改数据；状态会持久化并在重新打开后恢复，
   但导出/搜索/公式计算都基于完整数据。**筛选视图**同样是视图状态：应用视图不改
   `sheet.filter`、不写单元格，退出后立即恢复原筛选；视图之间不叠加（一次只应用一个）。
6. **数据验证只拦截前端手工编辑**：Agent / API 批量写入与复制粘贴不受验证限制
   （作为批量数据导入通道），公式结果也不做二次校验；空白值始终允许。
7. **条件格式只影响显示**：不写入单元格 `style`；规则区域最多裁剪到当前工作表范围，
   删除整段区域时规则被丢弃。写入 XLSX 时 `duplicate` 会展开成
   `COUNTIF(区域,左上角)>1` 的表达式规则，Excel 中重新编辑会显示为「公式」规则；
   自定义公式条件格式由**服务端**公式引擎逐格求值（结果随读取返回），因此本地正在
   编辑、尚未保存的单元格需要等自动保存回填计算值后才会更新命中状态；单次读取最多
   求值 5000 格（超出部分不返回命中，避免大表读取变慢）。
   数据条负值颜色、图标集自定义显示等 ExcelJS 无法写入的细节只在 Heron 内生效，
   **Batch 9 起数据条方向/实心/边框/负值色、7 种图标集与排名百分比在 Heron 内与 XLSX
   中都有表达**（x14 数据条 / 经典图标集 / top10 percent）；仅剩「未显式实心的 x14 数据条
   按实心写入」「图标集图标外观由 Excel 版本决定」等表现层差异，导出时相关 warning 会在
   `X-Export-Warnings` 说明。
8. **排序不移动图表**：图表位置是像素坐标，排序/行列增删后不会自动跟随（数据区域
   是引用，会随行列平移）。
9. **INDEX/MATCH 的数组语义不完整**：`INDEX(...,0,n)` 这类返回整行/整列的用法暂不支持
   （返回 `#VALUE!`）；`XLOOKUP` 只支持一维查找数组。
10. **公式的整行引用（`1:5`）不在公式语法内**：区域 API 支持整行，公式里请用
    `A1:Z5` 形式；整列 `A:A` 支持。复制/填充的引用重写器同样能识别整行，但请以公式
    引擎实际支持为准。
11. **并发保护是乐观锁，不是实时协作**：Round 5 起前端自动保存与 Agent 高风险写工具
    都可带 `expectedRevision`，过期返回 409 并刷新，不再静默覆盖；但保存粒度仍是整本
    JSON PATCH（没有 OT/CRDT/协作光标/实时推送），冲突时本地未保存改动会被最新版本
    替换（前端提示「内容已在别处更新，已加载最新版本」并尽量保留选区/活动工作表）。
    不带 `expectedRevision` 的老脚本/工具仍是最后写入者获胜（但 revision 照样递增）。
12. **XLSX 导入的样式映射是有损的**：Batch 4 起会尽量保真导入字体/颜色/字号/对齐/换行/边框/
    数字格式（含自定义格式串）/列宽行高/合并/冻结窗格/工作表顺序与名称/公式原文；但**批注、
    超链接、主题色与渐变填充、富文本内联样式、条件格式、数据验证、图片、图表不会导入**，
    其中可检测到的图表/图片/条件格式/数据验证会以中文 warnings 返回；主题色可能退化为
    近似 RGB，Excel 内置的复杂会计格式会被清洗为近似格式串。
13. **CSV 导出的是显示值**：货币/百分比/日期会带格式文本；需要原始数值请用 JSON 导出
    或 XLSX。CSV/TSV/HTML 不包含备注（纯文本格式没有批注概念）。
14. **公式结果不持久化**：`GET` 每次按需重算（简单工作簿毫秒级）；极端大表（数万
    公式单元格）首次读取会变慢，可用 `?sheet=&range=` 缩小计算范围。
15. **打印是浏览器打印**：分页/页边距由浏览器打印对话框决定，`@page A4 landscape` 与
    `thead` 重复是建议值；超长表格打印区截断到 2000 行（页脚提示），超大表请导出 XLSX。
    **Batch 16 的分页预览是估算**：按纸张/方向/边距与默认列宽 26.46mm / 行高 6.88mm 估算
    每页行列数，与实际字体、列宽（`colWidths` 自定义）、换行后的真实占位可能有 ±1–
    2 行偏差；最终换行/缩放由浏览器打印对话框决定（可在系统对话框里再选缩放）。打印
    预览一次最多返回 200 页（`MAX_PRINT_PAGES`，超出截断并在 warnings 说明）；打印区域
    上限 2000 行 × 200 列；标题行/列上限 20 行 / 10 列；缩放 50–200%（`fit` 按页宽
    缩放到 50–100%）。分页结果**不写入导出文件**（XLSX/CSV 行为不变）。
16. **备注不打印全文**：打印页只输出网格（含备注标记的单元格本身），备注文本不进入
    纸张；需要带批注的文档请导出 XLSX。
17. **透视表结果不落库**：每次预览/导出都从数据源现算（公式也现算），数据源变化后刷新
    即最新；结果不会写入单元格，也不参与工作簿搜索/公式。透视表定义本身随工作簿 JSON
    持久化，JSON 导出包含 `pivotTables`。
18. **原生 XLSX 透视表是后处理写入的「Excel 快照」，不是往返能力（Batch 11）**：导出时由
    `xlsx-pivots.ts` 在 exceljs 产物后写 pivotCacheDefinition/pivotCacheRecords/pivotTable 与
    承载新工作表（`refreshOnLoad=1`，Excel 打开时按源区域刷新渲染）；每份工作簿最多
    **10 个**透视表、每个缓存最多 **5000 行**（超出截断 + warning），**计算字段无法原生映射**
    （跳过 + warning，在线预览/CSV 仍包含）。Excel 里改透视表不会回写 Heron；Heron 改定义后
    需重新导出。Excel 的排序口径可能与在线引擎的自然排序不同（刷新后以 Excel 本地化排序
    为准）；透视结果 CSV 仍适合快速结果快照，定义往返请用工作簿 JSON 导出。
19. **透视表数据源区域不随行列增删自动平移**：`source.range` 是用户定义的文本区域，在
    数据源内部插入/删除行列可能改变区域覆盖范围，需打开透视表面板确认/修正后刷新；
    未知字段被丢弃并在 `meta.warnings` 提示；数值聚合遇到错误值统一显示 `#VALUE!`
    （`count` 例外，错误值仍计为非空）。
20. **迷你图不写入 XLSX**：Excel 迷你图需要 x14 扩展 XML，ExcelJS 不支持写入；导出时
    在 `X-Export-Warnings` 给出提示，JSON 导出保留定义。迷你图数据源必须是本表**单行
    或单列**（2–200 点），不支持整块区域或跨表引用。
21. **分组折叠保留首行/首列作为按钮落点**：与飞书/Excel「折叠后整组隐藏」不同，Heron
    的折叠按钮渲染在分组起始行/列上，因此折叠时隐藏 `start+1..end`；组内首行/首列始终
    可见。按筛选隐藏行与手动隐藏行最终都按 0 高度处理，行号保持原编号。
22. **自动填充序列是启发式识别**：只识别数字等差、ISO 风格日期文本（`YYYY-MM-DD` 等
    三种分隔符）、中文星期/月份、末尾数字文本；Excel 日期序列号（带 date 数字格式的
    数字）会按普通数字递增，复杂自定义列表需手动输入。跨周末的工作日序列要求源日期中
    出现 ≥3 天跳跃且源全部为工作日；月步长要求源日期「日号相同」。
23. **Agent 工具预算**：Batch 1 新增 2 个工具（`sheets_sparkline` / `sheets_filter_view`）
    并扩展条件格式参数，spec 合计 17368 字符（预算 17400）；工具参数说明做过程度压缩
    （部分枚举提示写在描述而非 Schema enum 中），行为不变。

24. **单元格图片不写入 XLSX**：ExcelJS 4.x 不支持「嵌入单元格」图片（x14 扩展），导出时给出
    warning；浮动图片支持 data URL 与本地上传图片（`/api/office/files/` 由服务端读取），远程
    URL 不会联网下载，导出时记 warning。浮动图片在 XLSX 中的行列锚点按「行 26px / 列 100px +
    自定义宽高」近似换算，与 Heron 内像素布局可能有轻微偏差。
25. **图片地址体积**：data URL 会随工作簿 JSON 一起持久化并计入 revision 内容，建议用工具栏的
    本地上传（落盘后只存短 URL）；单张 data URL 超过 1,000,000 字符会被拒绝。
26. **保护是「协作约定 + 服务端校验」而非加密**：本地单用户/Agent 架构下没有密码学保护；
    调用方可以通过显式 `unlockProtection:true` 或先解除保护再写入（这是给管理员/Agent 的
    正当通道）。备注/筛选/条件格式/图表/图片等标注与视图操作不受 range 保护限制；结构保护
    覆盖行列增删、合并、重命名/重排/删除工作表，但不覆盖冻结、隐藏行列、筛选等视图状态。
    **Batch 5 的密码保护**把「能否写」提升为需密码校验：哈希落库、明文不出服务端，解锁 token/
    会话在进程内存中（重启后需重新解锁）；但工作簿 JSON 仍包含 `passwordHash`，拥有文件
    读取权限的人可以离线暴力破解 4–64 字密码（scrypt 有成本，仍非加密）。
27. **XLSX 原生图表是单次导出的快照式后处理**：图表部件按导出时的 ChartDef 与单元格区域
    生成，Excel 里改图表配置不会回写 Heron；Heron 里改图表后需重新导出。图表位置按
    「行 26px / 列 100px + 自定义宽高」近似换算为行列/EMU 锚点，与浏览器内像素布局可能
    有轻微偏差；图表数与工作表 drawing 共用 OOXML 约束（每张表一个 drawing，与浮动图片
    合并写入）；Excel 2016 之前的版本对 combo 组合图支持有限。
28. **数据工具与选择性粘贴的边界**：分列覆盖源列右侧内容且不移动其它公式引用；固定宽度按
    Unicode 字符而非像素切片；删除重复项按「显示值」比较、区域外公式引用不随行删除重写；
    选择性粘贴不复制备注、仅公式粘贴保留原始公式文本（不按偏移重写相对引用，需要偏移请用
    普通复制粘贴）。这些写操作在 `range` 保护下与普通写入一样会被拒绝。
29. **Agent 工具预算**：Batch 2 新增 4 个工具（`sheets_image` / `sheets_protect` /
    `sheets_update_chart` / `sheets_transform`）并把图表类型扩到 8 种，spec 合计 19524 字符
    （预算 19600）；为控制预算，新工具只暴露高频参数（如 `sheets_update_chart` 不暴露轴标题/
    堆叠/位置参数，这些可在前端编辑面板设置；`sheets_transform` 的固定宽度通过 `widths` 触发，
    自定义分隔符直接放 `delimiter`），行为不变、文档已说明。

30. **套用表格格式是「样式区域」而非 Excel ListObject**：`tableRanges` 只保存区域与视觉预设，
    不产生结构化表格（无自动扩展、无结构化引用、无表格筛选按钮）；XLSX 导出写成等价单元格样式
    而非原生 Table，因此 Excel 中无法按「表格」编辑。表格格式不写入单元格 `style`，移除后恢复
    单元格原样式；区域重叠/超过 20 个会被拒绝，行列增删时区域跟随平移、整段删除时丢弃。
31. **历史版本是整本 JSON 快照而不是逐操作 diff**：自动快照按「首存 / ≥5 分钟 / 显著变化」
    节流，因此两次快照之间的细小改动不会单独成版；每工作簿 ≤50 条，超出裁剪最旧版本；
    手动存版不递增 revision，恢复是写操作（revision+1）且恢复前会自动备份当前内容。版本表
    随工作簿彻底删除一起清理，回收站阶段保留。
32. **公式校验是静态+求值诊断，不是 Excel 兼容性证明**：未知函数检查基于本引擎已实现的 112 个
    函数；`#REF!` 等错误值来自按需求值，编辑器里尚未保存的单元格以服务端内容为准；单次最多
    求值 20000 条公式，超出部分只做语法/静态检查（`checked < formulaCount` 时 Agent/前端摘要
    会如实展示总数）。
33. **计算字段是「按聚合值计算」而不是逐行明细再聚合**：公式只作用于已聚合的单元格值，
    因此不能表达「先逐行判断再汇总」的语义（如 `SUM(IF(地区="华东",预算,0))`）；引用字段
    仅限该透视表的值字段来源/别名与行/列字段的数据源表头，不能引用其它计算字段或普通列；
    空聚合值按 0 参与运算、错误值传播、除零 `#DIV/0!`。每表 ≤10 个、公式 ≤200 字、
    label 与值字段来源/别名重名会被丢弃（避免引用歧义）。
34. **漏斗/仪表盘/树状图是 SVG 自绘的视觉近似**：漏斗按值降序且忽略非正值，最后一段
    保留 60% 宽度避免尖角消失；仪表盘只显示首值、范围从 0 到数据绝对值 nice 上限
    （负值收敛到 0），不做多指针/多区间；树状图用递归对半切分的「块状树」，不是严格
    squarified treemap（同级块大小稳定但不保证最方正）；**Batch 8 起三者在 XLSX 中分别
    降级为条形图 / 饼图 / 柱状图**（Excel 经典图表空间没有这些类型，导出 warning 说明），
    JSON/HTML 保留原始类型与数据。
35. **自定义数字格式不是完整 Excel 格式引擎**：取多段格式的第一段（负数不会自动套用
    第二段的 `[Red]` 配色/括号），不支持科学计数 `E+00`、分数、条件段 `[>100]`、文本占位
    `@` 的复杂组合与区域相关格式；引号字面量/货币符号/千分位/小数位/百分比/日期时间/
    `[$¥-804]` 货币段可用；未闭合引号会被拒绝（HTTP 400「格式内容无效」）。前后端各有一份
    等价实现（`formula.ts#formatNumberValue` / `utils.ts#formatNumber`），测试矩阵保证一致。
36. **XLSX 图表检测是 best-effort**：ExcelJS 不解析图表，导入时通过 zip 目录里的
    `xl/charts/chart*` 字节判断并给出中文 warning；极端压缩/分卷等异常文件可能检测不到，
    但不会影响其它内容导入。
37. **动态数组 spill 的边界**：只有**顶层**是动态数组函数（UNIQUE/SORT/FILTER/SEQUENCE）、
    或顶层是裸区域引用时才 spill；`=IF(TRUE, UNIQUE(A1:A3), "")` 这类把数组包在 IF/CHOOSE/
    IFERROR 里的写法只取左上角值（不 spill）。溢出目标只要有持久化内容（含仅样式之外的
    值/公式/备注）就冲突；两个数组重叠时相关锚点都显示 `#SPILL!`；超出当前工作表行列范围
    不会自动扩容（按 `#SPILL!`）；单表溢出上限 10000 格。spill 是读取时现算的派生值，
    `writeValues` 写入溢出单元格会覆盖/触发新的 `#SPILL!`，不会写「矩阵缓存」。
    另：`=A1:A3>2` 等元素级运算只在函数参数/嵌套场景有意义，直接写在单元格里只显示左上角。
38. **spill 与保护/版本/搜索的交互**：spill 结果不落库，因此历史版本快照、工作簿搜索
    （text_content）、revision 内容都不包含溢出值（读取/导出时现算）；保护校验针对锚点
    单元格的写入，不把溢出区域视为「已有内容」（但写入溢出区域会占用它并让锚点变为 `#SPILL!`）。
39. **工作表复制是快照式深拷贝**：复制后副本与源表互相独立，公式里的跨表引用**不会**自动
    改指向副本（仍引用源表；只有透视表的本表数据源被重映射）；密码哈希不复制；副本子元素
    id 全部重新生成（外部若保存了旧的图表/条件格式 id 需重新读取）；复制本身受 50 表上限约束，
    但不检查源表的保护状态（只读快照）。
40. **隐藏工作表是工作簿级视图状态**：隐藏表仍参与公式、搜索与导出；「至少保留一个可见表」
    只在 PATCH hidden 时前端拦截，服务端不强制（可把全部表隐藏，恢复需通过接口或
    「显示隐藏工作表」弹层）；隐藏状态不是保护，任何有写权限的调用都可以 `hidden:false` 恢复。
41. **Agent 工具预算（Batch 5）**：新增 `sheets_sheet_copy` 并扩展 `sheets_protect` /
    `sheets_update_sheet` 参数，工具总数 39 → **40**，spec 实测 **21588 字符（预算 22800）**，
    测试阈值按 22800 守护；为控制预算，解锁 token 没有做成所有写工具的显式参数——Agent 在
    `sheets_protect action=unlock` 后 10 分钟会话窗口内可直接写，HTTP 客户端则可把 token 放
    `X-Sheet-Unlock` 头。
42. **评论是独立标注，不是工作簿内容**：评论保存在 `office_sheet_comments` 独立表，不进入
    工作簿 JSON / revision / `text_content` 搜索 / XLSX·CSV 导出（Excel 批注请用单元格备注）；
    删除工作表/彻底删除工作簿会级联清理，回收站保留，复制/导入不复制评论；每张工作表 ≤200 条
    （含回复）、正文 ≤4000 字，不支持富文本、@提及、图片框选标注与多级回复（回复只能挂根评论）；
    评论不受工作表保护拦截（不修改单元格），但写操作仍校验 `expectedRevision` 与工作簿/工作表存在。
43. **Agent 工具预算（Batch 6）**：新增 `sheets_comment`，工具总数 40 → **41**，
    spec 实测 **22406 字符（预算 24200）**，测试阈值按 24200 守护；评论工具只暴露高频参数
    （作者/未解决筛选/expectedRevision），不支持在工具里编辑评论正文（PATCH 仅解决状态）。
44. **表格 AI 助手依赖已配置模型，且输出质量受模型能力影响**：未配置服务商/API Key 时
    统一返回 400 `ai_unavailable`（中文提示去「设置 → 模型」配置），前端面板展示该错误；
    AI **不写工作簿、不推进 revision、不进入工具审计**，结果只是文本建议（公式需用户点
    「插入公式到当前单元格」才写入）；区域超过 500 行 × 20 列会被截断（提示词与响应都会
    说明），因此摘要/清洗建议只覆盖截断后的数据；模型没有表格结构感知能力，生成公式可能
    引用不存在的列，请粘贴前自行核对；AI 请求走一次 `flushSave` 保证分析的是最新已保存数据，
    保存冲突（409）时按自动保存流程刷新，AI 结果可能基于刷新后的内容。
45. **图表数据表 / 趋势线是只读可视化，不是数据变更**：数据表最多 6 行、数值按
    `chartLabelText` 保留 ≤2 位小数，不写回单元格；趋势线只支持线性（最小二乘）与
    移动平均，没有多项式/指数/对数/R² 标注；移动平均前 `period-1` 个点没有值；散点图
    只绘制线性趋势线（x 轴取第一个系列），饼/雷达/漏斗/仪表盘/树状图不绘制趋势线但配置
    会随工作簿保存；**Batch 8 起 XLSX 写出图表但趋势线与数据表仍不写入**（中文 warning），
    JSON 导出保留 `showDataTable` / `trendline`。
46. **Agent 工具预算（Batch 7）**：不新增工具（仍 **41** 个），只给
    `sheets_add_chart` / `sheets_update_chart` 增加 `showDataTable` 与
    `trendline {type, period, color}` 参数；spec 预算 24200 → **25600**，实测
    **23125 字符（预算 25600）**，测试阈值按 25600 守护；AI 助手刻意**不暴露为工具**，
    避免把大段区域数据塞进工具调用与 prompt 预算。
47. **Agent 工具预算（Batch 8）**：不新增工具（仍 **41** 个），只更新 `sheets_export`
    的中文说明（XLSX 含原生 Excel 图表）；spec 预算 25600 → **26600**，实测
    **23134 字符（预算 26600）**，测试阈值按 26600 守护；工具参数（id/format/sheetId）
    与导出端点不变，`expectedRevision` 语义不变（导出是只读操作）。
48. **Batch 9 图表新类型是「在线完整渲染 + XLSX 有限映射」**：气泡图（3 列 X/Y/大小，
    半径按大小开方）、瀑布图（首值起点 + 正负增减累加 + 合计柱）、子弹图（实际条 +
    目标标记）、热力图（矩阵色阶，`colorScale` 2/3 色）在 Heron 内是完整语义；XLSX 只有
    气泡图能写成原生 `c:bubbleChart`（X/Y/大小三个区域引用），瀑布/子弹/热力降级为
    柱/条并给中文 warning，首值累加、目标标记、矩阵色阶不写入 XLSX；气泡图要求数据区域
    至少 3 列（服务端 400 `bad_chart`，XLSX 后处理缺列时跳过 + warning）。趋势线/数据表
    仍不写入 XLSX；JSON 导出保留 `colorScale`。
49. **Batch 9 条件格式增强的 XLSX 表达边界**：7 种图标集映射到 Excel 经典图标集
    （阈值按 percent/num 写成 cfvo）；数据条方向/边框/负值色写 `x14:dataBar` 扩展
    （未显式实心但需要 x14 的数据条会按实心写入并把渐变改纯色，导出时给 warning）；
    排名百分比写 `top10 percent="1"`。Excel 重新编辑 x14 数据条时部分属性显示为扩展
    属性；图标集的图标外观由 Excel 版本/主题决定，Heron 内用 SVG/emoji 字形预览。
50. **Agent 工具预算（Batch 9）**：不新增工具（仍 **41** 个），只扩展既有参数
    （图表枚举 15 种 + `colorScale`、条件格式 iconSet/thresholds/thresholdType/direction/
    barStyle/border/negativeColor/percent）；spec 预算 26600 → **28200**，实测
    **23697 字符（预算 28200）**，测试阈值按 28200 守护；**Batch 10 再新增 `sheets_clean`，
    预算 28200 → 29800；**Batch 11 再放宽到 31000，实测 24131 字符（预算 31000）**。
51. **Agent 工具预算（Batch 10）**：新增 `sheets_clean`，工具总数 41 → **42**，spec 预算
    28200 → **29800**（Batch 11 再放宽到 **31000**），实测 **24131 字符（预算 31000）**，
    测试阈值按 **31000** 守护；AI 的
    `suggestChart` 图表推荐与 `/clean` 端点不进入工具列表（推荐需要大段区域上下文、
    清洗执行需要前端确认/撤销），Agent 侧清洗用 `sheets_clean`（与 HTTP 共用
    `service.cleanRangeOp`）。
52. **AI 执行清洗是确定性规则，不是「智能清洗」**：只处理字符串输入，规则固定为去空格/
    合并空格/去不可见字符/全角转半角/空字符串置空/数字文本（可选百分比转小数）/年在前
    日期文本统一；不删除重复行、不分列、不推断单位、不修正错别字；公式、错误值、spill
    与非文本跳过。前导零文本（如 `"007"`）不会被转成数字；`M/D/YYYY` 与 Excel 日期序列号
    不转换。没有可清洗内容时不写库、不推进 revision；变更 >200 条时前端撤销按钮禁用，
    请用「版本」面板恢复。
53. **AI 图表推荐受模型能力影响，且有确定性回退**：模型只需输出 `{type,title,xAxis,yAxis}`
    JSON（容忍代码围栏/说明文字/中文类型名），`range` 始终取请求区域；未配置模型、上游
    失败/超时、输出无法解析时**返回 200 + 确定性推荐**（`source:"deterministic"`、`note`
    说明原因），前端据此仍可一键创建图表。推荐只覆盖 8 种经典类型，气泡/瀑布/子弹/热力
    等需在图表编辑面板继续修改；推荐本身不写工作簿，创建由前端调用 `POST /:id/charts`
    （带 expectedRevision）完成。图表创建端点失败/409 时前端提示并刷新工作簿。
54. **表头筛选是「单列条件 + 视觉按钮」而非 Excel 多列 AutoFilter**：`sheet.filter` 模型
    只记录一列（`column` + `values`/`text`/`hideEmpty`），在不同列应用会**替换**当前条件；
    筛选区域（`autoFilter`）是视图状态，不受 range 保护拦截，但排序（升序/降序）会实际
    修改数据，受保护/未解锁时按钮禁用并提示。活动筛选视图存在时下拉只提示退出视图，
    不直接修改视图条件；筛选不写入 XLSX（导出完整数据 + warning）；唯一值下拉最多
    50 个（超出需搜索缩小范围），服务端候选上限 200。

55. **原生透视表映射的边界（Batch 11）**：行/列字段、页筛选（单值 `item`、多值 `h="1"`）、
    5 种聚合、行列总计与父子级小计布局都会写入；但计算字段（Excel 计算项/公式缓存）不支持，
    同一字段不能同时作为行/列字段或页筛选，列轴组合过多（>64 列）整表跳过；空白维度项由
    Excel 显示为「(空白)」，数字/文本维度按 Excel 本地化排序显示；`pivotCacheRecords` 超过
    5000 行被截断（Excel 打开会按源区域刷新成完整数据，不刷新缓存的其它阅读器看到的是截断
    快照）；透视表所在新工作表在 Excel 之外（ExcelJS / 部分在线预览器）只会看到空表，原生
    pivot 渲染依赖 Excel。
56. **Agent 工具预算（Batch 11）**：不新增工具（仍 **42** 个），只更新 `sheets_export` 说明
    （XLSX 含原生 Excel 图表与透视表）；spec 预算 29800 → **31000**，实测 **24131 字符
    （预算 31000）**，测试阈值按 31000 守护；导出参数（id/format/sheetId）与 `expectedRevision`
    语义不变（导出只读）。
57. **透视字段高级设置是「视图派生」，不是 Excel 数据透视表字段设置（Batch 13）**：
    `fieldOptions` 只在 Heron 在线预览/刷新/透视结果 CSV 中生效；排序按「第一个值字段」的聚合值
    （没有单独的「按显示值降序」开关，缺省即按显示值自然升序；并列与无聚合值成员按显示值排序），
    Top N 也只用第一个值字段的聚合值（多值字段场景请调整值字段顺序或先建多个透视表）；值筛选按
    显示值精确匹配（不做文本包含/通配符，文本筛选请用既有页筛选 `filters`）；XLSX 原生透视表
    无法写入这些设置（导出 warning，Excel 打开刷新后显示完整维度项）；`refresh` 是只读重算，
    `refreshedAt` 不落库（重开工作簿后以首次预览时间为准）。
58. **评论图片附件只支持本地上传图，不是飞书评论的富内容（Batch 13）**：每条评论/回复 ≤4 张、
    单张 ≤5MB、仅 png/jpeg/webp/gif；url 只允许本应用 `/api/office/files/…`（远程 URL 会被拒绝；
    data URL 由服务端落盘，落盘文件不回滚，删除评论不会清理磁盘文件）；附件是评论标注的一部分，
    不进工作簿 JSON / revision / 搜索 / XLSX·CSV 导出；PATCH 只改解决状态，不能编辑附件；
    评论/回复正文仍是纯文本（无 @提及与富文本）。
59. **Agent 工具预算（Batch 13）**：不新增工具（仍 **43** 个），只给 `sheets_pivot_table` 增加
    `fieldOptions` 参数与 `action=refresh`、给 `sheets_comment` 增加 `attachments` 参数；
    spec 预算保持 **32200**，实测 **25982 字符（预算 32200）**，测试阈值按 32200 守护；
    工具总数、工具名与写工具 `expectedRevision` 语义不变。
60. **趋势线扩展是前端拟合 + 只读可视化（Batch 14）**：`polynomial` 只支持 2–3 阶（更高阶
    容易过拟合且图例难读）；`exponential` 要求 y>0、`logarithmic` 要求 x>0，非正点会被
    忽略并在图表右上角提示（拟合基于剩余点）；数据点不足/拟合退化自动退回线性并提示，
    此时图例显示「趋势线（已退回线性）」但配置仍保留请求的类型（切回有数据的区域可恢复）；
    R² 只在图表右上角展示、不写入单元格、不参与排序/导出计算；移动平均仍不适用于散点图；
    趋势线不写 XLSX（原生 Excel 趋势线需在 Excel 内右键添加）。
61. **透视行层级折叠是「视图状态」，不是数据过滤（Batch 14）**：`expanded` 只保存已展开
    父级路径（JSON 数组文本，≤200 个），缺省全部展开、`[]` 全部折叠；折叠只影响预览 /
    透视结果 CSV / 前端显示，**行列总计与聚合口径仍按全部明细行计算**，也不改变
    `fieldOptions`（排序/值筛选/TopN）的语义；父级聚合值由子树叶子的聚合累加器合并得到
    （average 用 sum/count、min/max 取极值），与逐明细重新聚合结果一致；行字段改成 1 个时
    `expanded` 自动丢弃；Excel 原生透视表按全部展开写入（warning）；层级路径最多 200 个，
    超出截断（超大维度树可能出现「折叠不彻底」），单路径最长 600 字。

`tests/office-sheets.test.ts`（**140 个测试 / 全部通过**；Batch 13 时为 135 个测试，Batch 12 时为 131 个测试，Batch 11 时为 126 个测试，Batch 10 时为 122 个测试，Batch 9 时为 116 个测试，Batch 8 时为 108 个测试，Batch 7 时为 105 个测试，Batch 6 时为 99 个测试，Batch 5 时为 95 个测试，Batch 4 时为 90 个测试，Batch 3 收尾时为 81 个测试全部通过）：

- 单元：地址与区域解析（含 `$`、跨表、整行整列、非法输入）、工作簿归一化、
  公式引擎 80+ 断言（四则/幂/连接/比较/文本/日期/查找/条件聚合/错误传播/循环引用/
  跨表/命名区域）、**引用平移矩阵 40+ 断言**（插入/删除行/列、混合 `$`、区域扩张收缩、
  整列 `A:A`、跨表/引号表名/前缀作用域、边界 `#REF!`、图表/命名区域区域平移）、数字格式；
  条件格式（8 种规则）与数据验证的模型规范化（区域裁剪、阈值/颜色/图标阈值校验、
  样式白名单、上限、id 去重、非法规则丢弃）与数据验证校验语义（合法/非法/空白）；
  **单元格备注模型**（去 NUL、截断 2000 字、只有备注的单元格保留、已用区域/搜索摘要、
  行插入删除时随单元格移动、旧工作簿兼容）；**迷你图模型**（单行/单列、2–200 点、
  宿主不在数据源内、同表限制、上限、与隐藏行列/分组/筛选视图的往返归一化）；
  **筛选视图模型**（名称去重、上限 30、应用/退出语义）；**隐藏行列与分组模型**
  （去重排序、至少 2 行/列、范围裁剪、行列增删后索引/区间平移）；
  **数据透视表模型**（上限/去重/跨表数据源解析/表头裁剪/id 与名称去重/旧工作簿兼容/
  往返稳定）与**计算引擎矩阵**（5 种聚合、多行多列展开、行/列/总计、过滤、空值/文本/
  错误值传播、自然排序、重复/空表头、空结果、单行单列、未知字段 warning、10k 行 <2s）；
- 服务：CRUD、模板、区域读写与重算、格式、合并、清除、查找替换、行列增删与公式平移、
  排序、图表、整本 PATCH、回收站、文件夹、导入导出往返（XLSX zip magic、CSV BOM）、
  条件格式 CRUD（含 5 种新规则的持久化、自定义公式逐格求值命中、平铺字段更新、400 校验）、
  数据验证 CRUD + 单元格校验、筛选保存→重开→清除、**迷你图 CRUD/readRange/404/400**、
  **筛选视图 CRUD/应用不改 sheet.filter/退出恢复/删除活动视图/409 重名**、
  **隐藏行列/分组 PATCH/readRange/非法参数 400**、**备注 CRUD/readRange/清空删除/404**、
  结构性操作连带平移跨表公式/图表/命名区域/条件格式/验证/筛选/迷你图/视图区域；
  **数据透视表 CRUD/预览（公式值聚合）/持久化/上限/过滤/CSV 导出/中文错误路径**；
- HTTP：API §2.2 全部端点与新增补充端点的成功 + 失败路径（错误码 / 中文错误）、
  下载 header 与文件魔数、**备注端点 PUT/GET/DELETE 与 `X-Export-Warnings` 响应头**、
  **数据透视表列表/新建/修改/预览/CSV 下载/删除与非法请求（400/404）**、
  **迷你图与筛选视图全部端点（含 409 重名/404/400 与 expectedRevision 过期 409）**、
  **tabs PATCH 隐藏行列/分组与 readRange 载荷**；
- 前端纯函数（`web/.../utils.ts`）：条件格式匹配/多规则优先级叠加、**数据条比例与
  负值原点、色阶插值、图标集分档、排名命中、自定义公式命中集合、视觉上下文**、
  数据验证校验、筛选隐藏行与候选值、**隐藏行列/分组折叠索引与折叠按钮**、
  **迷你图数值提取与 SVG 几何**、**自动填充序列矩阵 40+ 断言**（数字等差/日期天与
  工作日与月/中文星期月份/文本后缀/循环复制/公式原样/上下左右方向）、
  **公式相对引用重写矩阵 30+ 断言**（相对/绝对/混合/区域/整列整行/跨表/引号表名/
  字符串/错误值/函数名/越界 `#REF!`）、**内部粘贴偏移**、**填充柄循环取源**、
  **打印区域与重复表头行**；
- 打印/备注/透视表/Batch 1 UI 装配：`@media print` / `@page A4 landscape` / `thead` 重复 /
  工具栏 `sheets-print` / `Editor` 调 `window.print()` / `sheets-note` / `sheet-note-input` /
  `sheet-note-indicator` / `sheet-fill-handle` / `sheets-cell-menu` / `sheets-pivot` /
  `sheets-pivot-panel` / `sheets-pivot-form` / `sheets-pivot-preview` /
  `sheets-sparkline-panel` / `sheet-save-sparkline` / `sheets-filter-views` /
  `sheet-save-filter-view` / `sheet-exit-filter-view` / `sheet-delete-filter-view` /
  `sheet-databar` / `sheet-colorscale` / `sheet-icon-set` / `sheet-sparkline` /
  `sheet-group-toggle-row|col` / `sheet-menu-insert-sparkline` / 条件格式 8 种类型选项 /
  `.sh-databar` / `.sh-colorscale` / `.sh-sparkline` / `.sh-group-toggle` / `.sh-filter-views` CSS；
- Agent：43 个 `sheets_*` 工具全部执行成功（含 Batch 2 的图片/保护/图表更新/数据工具链路与
  Batch 3 的历史版本/公式校验链路、Batch 4 的计算字段/自定义数字格式/导入 warnings 链路、
  Batch 5 的工作表复制/隐藏/密码保护链路、Batch 6 的评论 list/create/reply/resolve/delete
  链路、**Batch 10 的 `sheets_clean` 清洗链路**）+ 失败路径 + 审计记录、插件注册与工具名唯一性、
  工具 spec 体积约束（描述 ≤ 90 字、字段说明 ≤ 30 字、JSON 合计 ≤ 32200＝Batch 12 预算）、
  所有高风险写工具（含 Batch 2 新增 4 个、Batch 3 的 `sheets_history`、Batch 5 的
  `sheets_sheet_copy`、Batch 6 的 `sheets_comment`）都声明可选 `expectedRevision`；
- **XLSX 导出映射（Batch 1）**：exceljs 读回 dataBar（autoMin/autoMax + 正值色 ARGB）、
  colorScale（3 cfvo + 3 色）、iconSet（3TrafficLights1 + 0/33/67 百分比阈值）、
  top10（前 2 项）、expression（自定义公式原文与样式）、隐藏行列 `hidden`、
  分组 `outlineLevel` 与折叠隐藏；迷你图/筛选视图/数据条负值色 warning；
- **revision 乐观并发（Round 5）**：读取（item/detail/list/search/stats/range/find）返回
  revision；无 expected 写入 +1（values/format/tabs/图表/条件格式/验证/备注/透视表/元信息/
  整本 PATCH/行列/回收站/恢复全覆盖）；带正确 expected 成功 +1；过期 expected 在
  values / format / tabs(patch) / pivot / content PATCH / trash / force delete 等写路径返回
  409 `revision_conflict` 且内容不落地（并断言 HTTP 层 body 里的 `code` 与当前 `revision`、
  `if-match` / `x-office-revision` 头两种来源）；Agent 工具带过期 expectedRevision 返回
  中文 isError（含「已在别处更新」与当前版本）且冲突写入不落地；前端 pure 逻辑
  （`revision.ts`：409 判定、响应 revision 合并、保存状态文案）与静态装配断言
  （自动保存带 expectedRevision、409 重新拉取 +「已刷新」、`sheets-revision` testid）。

- **Batch 2 图片/保护/图表/数据工具**：模型（单元格图片/浮动图片归一化与上限、非法 URL/宿主丢弃、
  保护区域裁剪与 `locked` 语义、structure/range 判定）；服务（图片 CRUD、更新语义、404/400、
  readRange 载荷、行列增删锚点像素平移、图片数量上限；图表 8 种类型与扩展配置局部更新；
  保护在结构/range/整本 content PATCH/格式/清除/排序入口的 403、`unlockProtection` 绕过、
  解除后恢复、过期 expectedRevision 仍 409；分列分隔符/固定宽度/数值转换、删除重复项保留首行
  与上移、保护下 transform 403）；HTTP（图片端点 201/200/400/404、transform 分列/去重、
  tabs PATCH protection、写入口 403 `protected`、`unlockProtection`、409 优先级、解除保护后改名）；
  导出（XLSX 读回浮动图片、单元格图片/新图表类型 warnings、`resolveImage` 本地上传图片、
  远程 URL 降级 warning）；前端纯函数（图表类型目录/配色/刻度/雷达顶点/组合角色/数据标签、
  转置、分列预览、删除重复项预览、选择性粘贴矩阵、保护判定与摘要）；Agent（4 个新工具
  图片/保护/图表更新/数据工具链路、过期 revision 中文冲突、审计记录）；UI 装配
  （图片/分列/去重/保护对话框、图表编辑面板 8 种类型与配置字段、浮动图片拖拽/缩放/删除、
  只读高亮、数据菜单与选择性粘贴、CSS 与文档同步）。

- **Batch 3 套用表格格式 / 历史版本 / 公式能力**：模型（5 套预设归一化、非法 style/区域/整列
  引用丢弃、重叠去重、≤20 上限、默认表头/隔行语义、表格区域命中偏移、序列化往返）；服务
  （`PATCH /tabs` 整体替换/清除/非法 400/超 20 → 400、`readRange` 只返回相交区域、行列增删
  平移与整段删除丢弃、整本 content PATCH 归一化、`sheetSummary` 计数）；XLSX（`export.ts` 纯函数
  表头/隔行/边框/深色正文，读回 header fill ARGB、白色加粗字、隔行底色、无底色行、边框色）；
  历史版本（自动快照策略：首存 / 1 分钟小改节流 / 2 分钟大改显著快照 / 6 分钟间隔快照、
  手动存版不递增 revision、label 清洗、预览矩阵、恢复 revision+1 + 恢复前备份、过期
  expectedRevision 409、≤50 裁剪、彻底删除清理版本表、`decideAutoSnapshot` /
  `isSignificantWorkbookChange` 纯函数矩阵）；公式（32 个新函数逐条断言 + 错误语义、
  `supportedFunctions().length >= 110`）；HTTP（versions 列表/手动存版/预览/恢复、409/404、
  validate 四类问题 + checked/formulaCount、恢复后内容与备份断言）；前端纯函数（表格样式派生/
  命中/选区相交/摘要、版本时间与统计文本、校验摘要与类别标签）；Agent（`sheets_history`
  list/create/preview/restore + 过期 revision 中文冲突 + 非法 action、`sheets_formula_audit`
  run/无公式通过）；UI 装配（表格格式菜单、版本面板、公式校验面板、`data-table` 属性、
  API 客户端路径、CSS 与文档同步）。

- **Batch 4 计算字段 / 新图表 / XLSX 导入 / 自定义数字格式**：
  - 计算字段：模型归一化（≤10、label 去重、公式去 `=`/≤200 字、与值字段重名丢弃、旧工作簿兼容、
    往返稳定）；引擎（按聚合值语义、`+ - * / ( )` 与 `SUM(字段)`、行/列字段数值来源、
    列展开/行合计/列合计/总计各自计算、空值按 0、错误传播、除零 `#DIV/0!`、中间结果不舍入、
    CSV 计算列）；中文错误（语法错误/不可引用字段均 `invalid_calculated` 400 且不落库）；
    服务 CRUD + 更新保留/替换/清空 + 过期 revision 409；HTTP POST/PATCH/preview/CSV；
    Agent `sheets_pivot_table.calculated` create/update 链路与中文 isError。
  - 图表：`funnel` / `gauge` / `treemap` 三者服务新增/局部改类型/非法类型 400；HTTP 新增与
    PATCH；XLSX warnings（漏斗/仪表盘/树状）且 JSON 保留定义；前端纯函数
    （`funnelSegments` 排序/宽度/边界、`gaugeGeometry` 角度/指针/刻度/clamp、`treemapRects`
    面积守恒/不重叠/过滤非正值）；`ALL_CHART_TYPE_OPTIONS` 11 种（`CHART_TYPE_OPTIONS`
    保持 8 种向后兼容）；ChartSvg 分支 + Editor 用完整列表 + CSS/文档静态断言。
  - XLSX 导入：exceljs 构造含加粗/斜体/下划线/删除线/字号/字体/文字色/底色/对齐/换行/
    四边框、数字格式（`#,##0.00`/`0.00%`/`yyyy-mm-dd`/`0.0"万"`）、列宽行高、合并、冻结、
    工作表顺序与名称、公式原文的 xlsx → 断言 `Cell`/`CellStyle`/`merges`/`frozenRows|Cols`/
    公式/日期序列号；`importNumberFormat`（General/@/自定义/会计格式清洗）；图片+条件格式+
    数据验证 → 中文 warnings 且样式/值仍导入；HTTP `/import` 返回 warnings、纯数据 warnings 为空；
    图表检测纯函数；Agent `sheets_import` 文本追加「导入提示」。
  - 自定义数字格式：`formatNumberValue` 矩阵（≥12 种格式：千分位/小数/百分比/货币/日期/时间/
    文本后缀/引号前缀/多段正负/货币段/预设别名/NaN/文本/空值/错误值）；`NUMBER_FORMAT_PRESETS`
    ≥12；`cleanNumberFormat` 成对引号/裁剪/空白归一；前后端 `formatNumber` 一致性；
    HTTP 写 `numberFormat` → `readRange.display` 生效、未闭合引号 400；XLSX 导出读回 `numFmt`
    （自定义串 + 预设别名映射）；Agent `sheets_format_range` 自定义格式链路。
  - UI 装配：`sheets-pivot-calculated` / `sheet-pivot-calculated-label|formula` /
    `sheet-number-format-custom` / `sheet-number-format-apply` / `sheets-chart-editor` 11 种类型 /
    `.sh-pivot-calculated*` / `.sh-format-custom` CSS，以及文档同步（Batch 4 章节、
    测试数量 90、spec 实测 20920 与预算 23600）。

**Batch 4 新增 data-testid**：`sheets-pivot-calculated`、`sheet-pivot-calculated-label`、
`sheet-pivot-calculated-formula`、`sheet-number-format-custom`、`sheet-number-format-apply`。

- **Batch 5 动态数组 spill / 工作表复制与隐藏 / 保护密码**：
  - 动态数组引擎：`UNIQUE` 顺序去重、`SORT` 多列/指定列/升序与降序/越界错误、`FILTER`
    条件区域（行数匹配、内联比较、多列 AND、ifEmpty、空结果 `#N/A`、维度不匹配 `#VALUE!`）、
    `SEQUENCE` 参数与上限、裸区域引用 `=A1:B2`、嵌套 `SORT(UNIQUE(...))`、
    spill 索引（锚点尺寸/溢出单元格/边界扩增）、目标被占用与两个数组重叠时的 `#SPILL!`、
    溢出值不落库、下游引用 spill 单元格按值计算（`SUM`/`=A2*10`）、溢出值继承锚点数字格式；
  - 读取与导出：`readRange` 的 `spilled`/`spillHost`/`input=null`、工作簿 `computed` 包含
    spill 值、CSV 文本含溢出值、JSON values 带 `spilled`/`spillHost`、XLSX 读回溢出单元格值、
    隐藏工作表 `hidden` 标记 + XLSX `state=hidden` + 公式仍可引用隐藏表；
  - 复制/隐藏：默认命名/显式命名/重名 409、revision+1、单元格/样式/备注/条件格式/验证/
    迷你图/图表/单元格图片/透视表深拷贝、子元素 id 重映射、透视表本表数据源重映射、
    保护设置复制但不复制密码哈希、隐藏/显示 PATCH 与 `sheetSummary.hidden`、HTTP
    copy 201 / hidden PATCH / detail / 409 / 404、Agent `sheets_sheet_copy` copy/hide/show
    与 `sheets_update_sheet.hidden`；
  - 保护密码：模型哈希格式校验（合法保留/非法丢弃）、scrypt `salt:hash` 落库且无明文、
    错误密码 403 `invalid_password`、未解锁所有写操作 403 `locked`（`unlockProtection` 不再绕过）、
    unlock 返回 token 并授予会话窗口、token 校验/过期（ttl=0）、修改密码需解锁或当前密码、
    清除密码保留保护、无密码保护行为不变、`GET /protection` 脱敏 `***`、
    HTTP `X-Sheet-Unlock` 头写链路、Agent set → 写被拒 → unlock → 写成功、
    过期 expectedRevision 仍 409；
  - 前端纯函数/装配：`visibleSheetList` / `hiddenSheetList` / `copySheetDefaultName` /
    `sheetAfterHide` / `protectionHasPassword` / `sheetUnlocked` / `isSpilledCell` /
    `spillCellTitle`；`sheets-unlock-dialog` / `sheet-unlock-password` / `sheet-unlock-submit` /
    `sheet-unlock-open` / `sheets-hidden-sheets` / `sheet-hidden-item` / `sheet-unhide` /
    `sheet-menu-copy|hide|show-hidden` / `sheet-protect-password|remove-password` /
    `sheets-hidden-menu` / Grid `data-spilled` / api `x-sheet-unlock` / CSS 类
    与文档同步。

**Batch 5 新增 data-testid**：`sheets-unlock-dialog`、`sheet-unlock-password`、
`sheet-unlock-submit`、`sheet-unlock-error`、`sheet-unlock-open`、`sheets-hidden-sheets`、
`sheet-hidden-item`、`sheet-unhide`、`sheet-hidden-empty`、`sheets-hidden-menu`、
`sheet-menu-copy`、`sheet-menu-hide`、`sheet-menu-show-hidden`、`sheet-protect-password`、
`sheet-protect-remove-password`、`sheet-protect-current-password`、`sheet-protect-unlock`
以及 Grid 的 `data-spilled` / `data-spill-host` 属性。

- **Batch 6 单元格/区域评论线程**：
  - 表与规范化：`ensureCommentTable` 幂等建表 + `(sheet_id, tab_id, ref)` 索引；`ref`
    归一化（`$B$2:C3` → `B2:C3`、`数据!$d$1` → `D1`、区域顺序修正），非法/整行整列/越界/
    跨表前缀拒绝；根评论坐标 `row/col/endRow/endCol`；回复继承父评论工作表与 ref，
    多级回复/错位 ref/父评论不存在 → 中文 400/404。
  - 服务：根评论 + 回复 CRUD、作者缺省「我」、正文空/4001 字拒绝/4000 字通过/NUL 与
    控制字符清理、`resolved` 仅根评论（回复/非布尔 → 400）、删除回复只删自己/根评论级联
    回复、`too_many_comments`（第 201 条）、评论不写工作簿 JSON 且 revision 不变、
    过期 `expectedRevision` 409 且不落库（add/update/delete 三条路径）、保护表可评论且
    列表返回 `protection`、删除工作表/彻底删除工作簿级联清理、回收站保留。
  - HTTP：POST 201（坐标/不推进 revision）、GET tab/ref/unresolved 过滤（ref 无 tab → 400）、
    回复 201、PATCH 根评论解决/回复 400、DELETE 级联 `deletedReplies`、404/400 错误码、
    body/if-match 两种过期 expectedRevision → 409、删除 tab 与 `?force=1` 后 DB 行清零。
  - Agent：`sheets_comment` create → list（带 id）→ reply → list unresolved → resolve →
    重新打开 → delete（级联回复）；非法 action/缺 ref/非法 ref/缺 body/父评论不存在/
    重复删除的中文 isError；schema action 枚举与 expectedRevision 参数。
  - 前端：`commentRect` / `commentRefLabel` / `commentIndicatorCell`（区域右上角）/
    `sortCommentThreads` / `groupCommentThreads`（按 ref 分组 + 未解决/回复计数）/
    `commentIndicatorMarks` / `unresolvedCommentCount` / `commentThreadSummary` 纯函数矩阵；
    静态装配 `sheet-comment-add` / `sheets-comments` / `sheet-comment-indicator` /
    `sheet-menu-comment` / `sheet-comments-panel` / `sheet-comment-dialog` /
    `sheet-comment-resolve|delete|reply-*` 与 `.sh-comment-indicator` / `.sh-comments-panel` /
    `.sh-cell.comment-flash` CSS、API 客户端与类型；文档同步（§7.26、工具/端点/测试数/
    spec 实测 22406 与预算 24200）。

**Batch 6 新增 data-testid**：`sheet-comment-add`、`sheets-comments`、`sheet-comments-panel`、
`sheet-comments-count`、`sheet-comments-refresh`、`sheet-comments-close`、`sheet-comments-empty`、
`sheet-comment-group`、`sheet-comment-locate`、`sheet-comment-goto`、`sheet-comment-thread`、
`sheet-comment-replies`、
`sheet-comment-reply`、`sheet-comment-reply-input`、`sheet-comment-reply-submit`、
`sheet-comment-resolve`、`sheet-comment-delete`、`sheet-comment-dialog`、`sheet-comment-input`、
`sheet-comment-submit`、`sheet-comment-cancel`、`sheet-comment-error`、`sheet-menu-comment`、
`sheet-comment-indicator`，以及 Grid 单元格的 `data-comment` / `data-comment-highlight` 属性。

- **Batch 7 表格 AI 助手**：
  - 服务层 `ai.ts`：四个动作的 system/user 提示词（含工作表/区域/表头/数据/需求/截断说明）、
    矩阵换算（`matrixFromRangeCells`：display 优先、错误值、空值）、矩阵归一化与
    500×20 截断（`normalizeAiMatrix` 的 sourceRows/sourceCols/truncated）、表头识别
    （`splitAiHeaderRow`）、公式归一化（补 `=`、去反引号、≤1000 字）、输出清洗
    （去围栏/寒暄/折叠空行/≤20k）、`extractSuggestedFormula`（首行/列表项/「公式：」前缀/
    代码块内提取）；
  - runner 注入：成功（temperature 0.2、prompt 含数据、输出清洗）、上游失败 `ai_failed`、
    超时哨兵 `ai_timeout`、空输出、非法动作 `ai_bad_action`、空矩阵 `ai_empty`、
    缺公式 `ai_bad_formula`；无 runner 且 `hasApiKey=false` → `ai_unavailable` +
    固定中文文案；
  - 读取：`readRangeForAi` 默认已用区域/指定区域/真实行列数/非法区域/不存在工作表，
    且**不推进 revision**；
  - HTTP：`POST /:id/ai` 的 400 `ai_bad_action` / `invalid_range` / `ai_empty` /
    `ai_bad_formula` / `ai_unavailable`、404 `invalid_sheet` / 表格不存在、能力目录收录端点、
    AI 全程 revision 不变；
  - 前端纯函数：`SHEETS_AI_ACTION_OPTIONS`（四动作顺序）、`buildSheetAiRequest`
    （动作校验、限长、空字段省略）、`renderAiMarkdownHtml`（标题/列表/引用/代码块/行内样式、
    原始 HTML 转义防 XSS）、`extractSuggestedFormula`；UI 装配 `sheets-ai-toggle` /
    `sheets-ai` 面板与四个动作按钮、区域/公式/指令输入、loading/错误/结果/预览/复制/插入、
    API `runSheetAi`、类型 `SheetAiRequest/SheetAiResponse` 与 `.sh-ai-*` CSS；
  - 文档同步（§7.27、端点、错误码、测试数 105、spec 实测 23125 与预算 25600）。

- **Batch 7 图表数据表 / 趋势线**：
  - 模型：`normalizeCharts` 保留 `showDataTable:true`（false 不落库）、`trendline` 类型白名单
    与 `movingAverage` 周期收敛 2–20（缺省 3）、linear 不带 period、`none`/非法类型丢弃、
    颜色走白名单、往返稳定；
  - 服务：`addChart` 保存数据表/趋势线、`updateChart` 局部更新/清除（`trendline:null` 或
    `{type:"none"}`）、非法趋势线类型 400 `bad_chart`、重新加载后配置仍在；
  - XLSX：图表 warning 之外追加趋势线 warning（线性/移动平均），JSON 导出保留
    `showDataTable` / `trendline`；
  - HTTP：POST/PATCH 新参数与非法趋势线 400；Agent：`sheets_add_chart` /
    `sheets_update_chart` 的 schema 含 `showDataTable` / `trendline`，执行返回
    「含数据表 / 线性趋势线 / 移动平均趋势线（N 期）」；
  - 前端纯函数：`linearRegression`（最小二乘/指定 x/忽略非有限值/单点/零方差）、
    `movingAverage`（周期 2–20、前 period-1 个 null）、`chartDataTable`
    （headers/rows/truncated/最多系列）、`chartTrendlineLabel`、`CHART_TRENDLINE_OPTIONS`；
  - 渲染/装配：ChartSvg 数据表（`chart-data-table`）与趋势线（`sh-chart-trendline`）分支、
    编辑面板 `sheet-chart-datatable` / `sheet-chart-trendline` /
    `sheet-chart-trendline-period` / `sheet-chart-trendline-color`、工具栏 AI 入口、
    `.sh-chart-datatable*` / `.sh-chart-trendline` CSS 与文档同步（§7.28）。

**Batch 7 新增 data-testid**：`sheets-ai-toggle`、`sheets-ai`、`sheets-ai-close`、
`sheets-ai-summarize`、`sheets-ai-explainFormula`、`sheets-ai-suggestFormula`、
`sheets-ai-cleanData`、`sheets-ai-range`、`sheets-ai-formula`、`sheets-ai-instruction`、
`sheets-ai-loading`、`sheets-ai-error`、`sheets-ai-result`、`sheets-ai-preview`、
`sheets-ai-insert`、`sheets-ai-copy`、`sheet-chart-datatable`、`sheet-chart-trendline`、
`sheet-chart-trendline-period`、`sheet-chart-trendline-color`、`chart-data-table`。

- **Batch 8 原生 XLSX 图表写入**：
  - 后处理入口：exceljs 现造含数据/浮动图片的 xlsx → `postProcessXlsxCharts(buffer, workbook)` →
    自写 `openXlsxZip` 断言 `xl/charts/chartN.xml`（`c:chartSpace` / `c:plotArea` / 图表组类型 /
    `c:f` 单元格区域字符串 / `c:numCache` 快照值 / 标题 / 图例开关 / 数据标签 / 系列色 /
    轴标题）、`xl/drawings/drawingN.xml`（`xdr:twoCellAnchor` 的 from/to 行列与 EMU 偏移、
    `xdr:cNvPr`）、sheet/drawing rels、`[Content_Types].xml` override；
  - 覆盖：多工作表图表 + 跨表数据引用（`'销售数据'!$A$2:$A$4`）、与 exceljs 浮动图片
    drawing 合并（oneCellAnchor 保留 + 图表 anchor 追加）、combo 同 plotArea
    `barChart + lineChart` 且共享 axId、散点 `xVal` 数值区域、图表轮询编号 1..N；
  - 无图表工作簿 **完全不重写 ZIP**（同一 buffer 引用 + 无 warning）、exceljs 重新打开
    导出文件数据/图片完整（图表部件被忽略但文件可解析）；
  - 限制与降级：55 个图表 → 写 50 + `stats.truncated=5` + warning；漏斗/仪表盘/树状
    分别降级为 bar/pie/bar 且 `stats.degraded=3`；趋势线/数据表 only-warning；坏输入 /
    空数据区域回退原 buffer + 中文 warning；HTTP 下载文件含 chart 部件且
    `X-Export-Warnings` 透出组合图/趋势线 warning；Agent `sheets_export` 说明含
    「原生 Excel 图表」、参数不变、spec 实测 ≤26600；文档 §7.29 与限制同步。
  - 验证补充：导出文件已用本机 Excel 打开验证——7 个图表对象类型正确
    （column / line / combo / pie / scatterLines / radarMarkers / barClustered），
    `SERIES()` 公式指向 `数据表!$B$1`（名称）、`$A$2:$A$4`（分类）、`$B$2:$B$4`（值），
    数值可读（100,120,90）；组合图被 Excel 识别为内置组合图表类型。

**Batch 8 新增 data-testid**：无（纯后端导出能力，前端图表编辑面板/图表渲染沿用 Batch 2/7 的
`sheets-chart-editor` / `sheet-chart-*`；未新增 UI）。

- **Batch 9 图表 11 → 15 与条件格式增强**：
  - 模型：15 种图表类型归一化（未知类型丢弃、气泡/瀑布/子弹/热力保留、热力 `colorScale`
    2/3 色白名单、颜色去重）、7 种图标集数量与缺省阈值（3 图标 33/67、4 图标 25/50/75、
    5 图标 20/40/60/80）、iconSet 自定义阈值/数值口径/长度回退/非升序与百分比越界丢弃、
    数据条 direction/barStyle/border/negativeColor 与 `style:"solid"` 兼容、
    排名 percent 前后 N% 与 1-100 边界；
  - 前端纯函数：`bubbleLayout`（min/max 映射、半径开方、画布偏移、缺大小列/空数据）、
    `waterfallBars`（start/increase/decrease/total 与累计值）、`bulletRows`（actual/target
    比例与统一上限）、`heatmapGrid`（行列/极值/三色与两色插值/单点 0.5）、
    `CF_ICON_SET_OPTIONS` 7 种与 `cfIconSet*` helpers、数据条视觉 `direction/solid/border`、
    排名百分比名额（前/后 20% 在前 10 个值中命中 2 个）；
  - 服务 / HTTP：4 种新图表 CRUD（气泡 3 列校验 400 中文、热力 colorScale 持久化）、
    条件格式增强 CRUD（图标集/数据条/排名百分比、平铺更新、非法图标集/非升序阈值 400）；
  - XLSX：`c:bubbleChart` + `c:xVal`/`c:yVal`/`c:bubbleSize` 区域引用与 numCache、
    瀑布/子弹/热力降级 barDir 与 3 条中文 warning、气泡区域 <3 列跳过；
    7 种图标集 cfvo（percent/num）、x14 dataBar（direction/border/gradient/negativeFillColor）、
    top10 percent + bottom、未显式实心数据条的 x14 warning、ExcelJS round-trip 图标集名称；
  - Agent：`sheets_add_chart` / `sheets_update_chart` 的 type 枚举 15 种与 `colorScale`、
    `sheets_conditional_format` 新参数枚举、执行返回中文摘要（气泡/热力色阶、5 箭头百分比、
    数据条从右向左/实心/带边框、前 20%）、气泡 2 列/未知类型/非法图标集 isError；
  - 渲染与装配：ChartSvg 四个新分支与 `chart-bubble|waterfall|bullet|bullet-actual|
    bullet-target|heatmap|heatmap-cell` testid、Editor `sheet-chart-colorscale` 与 8 个
    条件格式增强控件 testid、Grid 7 图标集字形与数据条方向/实心/边框属性、CSS
    `.sh-bullet-track` / `.sh-bullet-target` / `.sh-databar.solid` / `.sh-databar.bordered`。

**Batch 9 新增 data-testid**：`sheet-chart-colorscale`、`sheet-cf-iconset-type`、
`sheet-cf-iconset-threshold-type`、`sheet-cf-iconset-thresholds`、`sheet-cf-databar-direction`、
`sheet-cf-databar-style`、`sheet-cf-databar-border`、`sheet-cf-databar-negative-color`、
`sheet-cf-rank-percent`、`chart-bubble`、`chart-waterfall`、`chart-bullet`、
`chart-bullet-actual`、`chart-bullet-target`、`chart-heatmap`、`chart-heatmap-cell`；
并给既有 `sheet-databar` 增加 `data-direction` / `data-solid` / `data-border`，给
`sheet-icon-set` 增加 `data-icon-set` / `data-level` / `data-levels`。

- **Batch 10 AI 执行动作 + 表头筛选按钮**：
  - 清洗纯函数（`server/apps/sheets/clean.ts`）：`cleanCellText` 逐项断言（不可见字符/全角
    数字字母标点/首尾空格/连续空格/空字符串置空/数字文本千分位/前导零保留/百分比转小数
    可选/日期 `YYYY-MM-DD` 与非法日期保留/公式与非文本跳过）；`cleanCells` 汇总
    `cellsChanged/operations/preview/skipped/percent/previewTruncated`、每格操作顺序与
    refs 上限、`cleanReportSummary` 中文摘要；
  - 服务/HTTP/工具：`cleanRangeOp` 写库与 revision+1、无变更不写库、`expectedRevision`
    过期 409 且不落地、range 保护 403 / `unlockProtection` 绕过 / 密码保护需解锁、
    非法/缺失 range 400、`POST /:id/clean` 响应结构、能力目录收录 clean 端点、
    `sheets_clean` 工具成功/无变更/冲突/保护失败中文 isError、工具 schema 与 spec 预算；
  - 图表推荐：`recommendChartFromMatrix` 确定性矩阵（时间分类→折线、多系列→柱状、
    标题/轴标题/区域、空矩阵 undefined、无表头/纯数值区域）、`normalizeSuggestedChartType`
    （英文/中文别名/非法）、`parseSuggestedChartOutput` 容错（纯 JSON/代码围栏/前后说明/
    中文字段名/非法 JSON/缺类型回退）、fake runner 成功与失败/超时回退 `source:deterministic`
    且 `note` 中文说明、未配置模型也返回 200 + 确定性推荐、HTTP `action=suggestChart`
    结构化响应且 revision 不变、`buildSheetChartInput` 与前端「生成图表」装配；
  - 表头筛选：模型（`SheetFilter.text` 归一化/非法操作符与空文本丢弃/与 values+hideEmpty
    并存、`autoFilter` 归一化/裁剪/非法 400、旧工作簿回退 filter 区域）、服务/HTTP
    （`PATCH tabs {autoFilter}` 设置/清除/换区域清条件、`filter.text` 持久化与 readRange、
    非法区域 400、revision+1）、前端纯函数矩阵（`filterTextMatches` 四种操作符/
    `filterKeepsDisplayValue`/`filterHasConditions`/`filterHeaderRegion`/`headerFilterValues`
    去重排序搜索与 ≤50 截断/`buildSheetFilter` 去重与无条件下 undefined/
    `filterConditionSummary`/`filterSortPayload` 表头行以下排序/`filterDropdownPosition`
    视口钳制）、Grid/Editor/FilterDropdown 装配与 CSS（`sheet-filter-button` /
    `sheet-filter-dropdown` / 各子控件 testid、`filterHeader` 属性、`.sh-filter-*` 类）；
  - 文档同步（§7.31 / §7.32、端点/工具/预算/测试数/data-testid/限制）。

**Batch 10 新增 data-testid**：`sheets-ai-clean-execute`、`sheets-ai-clean-percent`、
`sheets-ai-clean-loading`、`sheets-ai-clean-report`、`sheets-ai-clean-ops`、
`sheets-ai-clean-preview`、`sheets-ai-clean-undo`、`sheets-ai-chart`、
`sheets-ai-chart-loading`、`sheets-ai-chart-result`、`sheets-ai-chart-note`、
`sheet-filter-button`（含 `data-filtered`）、`sheet-filter-dropdown`、
`sheet-filter-view-notice`、`sheet-filter-exit-view`、`sheet-filter-sort-asc`、
`sheet-filter-sort-desc`、`sheet-filter-hint`、`sheet-filter-text-op`、
`sheet-filter-text-value`、`sheet-filter-text-apply`、`sheet-filter-search`、
`sheet-filter-select-all`、`sheet-filter-value-list`、`sheet-filter-value`、
`sheet-filter-hide-empty`、`sheet-filter-apply-values`、`sheet-filter-clear`、
`sheet-filter-disable`、`sheet-filter-error`、`sheet-filter-busy`、
`sheet-header-filter-toggle`、`sheet-header-filter-enable`、`sheet-header-filter-disable`、
`sheets-filter-clear-banner`。

- **Batch 11 原生 XLSX 透视表写入**：
  - `xlsx-pivots.ts`：`planCacheField`（维度字段枚举 sharedItems / 纯数值值字段 min-max 区间 /
    文本值字段空 sharedItems + 字面量记录）、行轴层级 item（多行字段父级小计行）、列轴
    小计/grand item、多值页筛选 hidden item、location 与首行/首列布局计算；
  - OOXML：`pivotCacheDefinition`（worksheetSource/refreshOnLoad/cacheFields/sharedItems）、
    `pivotCacheRecords`（x/n/b/e/m 记录）、`pivotTableDefinition`（pivotFields/rowFields/
    colFields(-2 数据轴)/rowItems/colItems/pageFields/dataFields）、workbook `pivotCaches`、
    worksheet→pivotTable→pivotCacheDefinition→pivotCacheRecords 六类 rels、Content-Types
    override；未修改条目逐字节保留、无透视表字节级一致；
  - 上限与降级：12 个透视表 → 写 10 + 截断 warning；5001 行数据源 → 5000 条记录 + warning；
    计算字段跳过 + 中文 warning；空数据源/字段冲突/列轴过大/数据源工作表缺失跳过；
    坏输入回退原始 buffer + 中文 warning；
  - 导出管线 / HTTP / Agent：`exportWorkbookFile` 产出 2 个 pivotCacheDefinition 且
    warnings 含计算字段降级、不再出现「透视表未写入」；HTTP 下载文件含 pivotTable 部件且
    `X-Export-Warnings` 透出计算字段 warning；`sheets_export` 说明含「原生 Excel 图表与
    透视表」、参数不变、spec 实测 24131 ≤ 31000；文档 §7.33 / 限制 / 预算 / 测试数同步；
  - 真机 Excel 16 COM 复核：7 类布局场景全部打开并渲染（含多行/多列/多值/页筛选/混合/
    空白/图表共存），数值与在线透视一致。

**Batch 11 新增 data-testid：无**（纯后端导出能力，前端透视面板沿用 Batch 4 的
`sheets-pivot-panel` / `sheets-pivot-form` / `sheets-pivot-preview` / `sheets-pivot-calculated`；
本轮未新增 UI / testid）。

- **Batch 12 多列筛选叠加 + AI 条件格式建议**：
  - 筛选模型：`SheetFilter.conditions`（≤10）与 `logic: "and" | "or"` 归一化、旧单列
    `column/values/text/hideEmpty` 完全兼容（读取时归一化为条件列表）、同列条件允许
    （AND 合并语义）、完全相同条件去重、非法条件丢弃/全部非法视为清除；`sheetFilterConditions()` /
    `sheetFilterLogic()` / `describeSheetFilter()` / `sheetFilterHiddenRows()` 纯函数矩阵；
  - 服务/HTTP：`updateTab` 多列条件与行列增删平移；`readRange` 服务端筛选引擎返回
    `filterHiddenRows` / `filterConditionCount`；筛选视图形同查改与应用；`PATCH tabs` 过期
    expectedRevision 409、非法条件 400；XLSX 多列筛选 `X-Export-Warnings` 中文提示；
  - 表头筛选下拉：条件列表（列名 + 摘要 + 删除）、AND/OR 切换、「添加到筛选」保留其它列、
    「清除全部」、多列按钮同时高亮；筛选面板同步展示多条件（current-column 编辑 + 条件合并）；
  - AI 条件格式建议：`suggestConditionalFormat` 动作（区域矩阵 + 已有条件格式上下文、JSON 容错
    解析、`normalizeConditionalRule` 逐条校验、越界/重复跳过、≤10 条、无模型/失败/超时确定性
    回退并给 `note`，HTTP 200 且 revision 不变）；确定性规则（数值列高/低值/数据条、文本列
    重复值、无规律整区域重复值）；
  - 批量应用：`POST .../conditional-formats/apply` + `sheets_ai_format` 工具（≤10 条、一次
    revision+1、非法建议跳过/全部非法 400、区域保护 403、expectedRevision 409）；
  - 前端：AI 面板「🎨 条件格式建议」预览（区域/类型/样式/原因/来源）→「全部应用 / 应用此条」
    → 刷新工作簿并打开条件格式面板；纯函数 `conditionalFormatRuleSummaryText` /
    `conditionalFormatStyleSummary` / `buildConditionalFormatApplyRequest`；
  - 工具与预算：工具总数 42 → **43**，spec 预算 31000 → **32200**（实测 **25300 字符**）；
    文档 §7.34 / §7.35、限制表与模块清单同步；测试 126 → **131** 全绿。

**Batch 12 新增 data-testid**：`sheet-filter-conditions`、`sheet-filter-condition`、
`sheet-filter-condition-label`、`sheet-filter-remove-condition`、`sheet-filter-logic`、
`sheet-filter-add`、`sheet-filter-clear-all`、`sheet-filter-panel-conditions`、
`sheet-filter-panel-condition`、`sheet-filter-panel-remove`、`sheet-filter-panel-logic`、
`sheet-filter-panel-clear-all`、`sheets-ai-format-suggest`、`sheets-ai-format-loading`、
`sheets-ai-format-applying`、`sheets-ai-format-result`、`sheets-ai-format-source`、
`sheets-ai-format-note`、`sheets-ai-format-list`、`sheets-ai-format-item`、
`sheets-ai-format-reason`、`sheets-ai-format-apply-one`、`sheets-ai-format-apply-all`；
以及 Grid `sheet-filter-button` 的多列高亮（`data-filtered="1"`，由 `activeColumns` 决定）。

- **Batch 13 透视字段高级设置与刷新**：
  - 模型：`PivotTableDef.fieldOptions` 归一化（只允许行/列字段、≤20 个字段、sort 白名单、
    filter 去重 ≤100、topN 1–100 整数、空选项丢弃、旧定义兼容、往返稳定）；
    `normalizePivotFieldOptions()` 纯函数可单测；
  - 引擎：`PivotComputeInput.fieldOptions` 支持值筛选（明细行显示值命中，空白用 `(空白)`）、
    Top N（首个值字段聚合值降序、行/列字段、交集、并列自然排序）、行/列排序
    （asc/desc 按首个值字段聚合值，无聚合值成员排最后，中文自然排序兜底）、与计算字段/页筛选
    组合；全过滤时 warning；`computePivotForWorkbook` 入口透传；
  - 服务/HTTP：`preview` 增加 `refreshedAt` / `fieldOptions` / `revision`；新增
    `POST /:id/pivot-tables/:pid/refresh`（只读、不写工作簿/不推进 revision、expectedRevision
    过期 409）；create/update 透传 fieldOptions（`{}` 清除）；更新 `SHEET` 数据后 refresh 生效；
  - Agent：`sheets_pivot_table` 增加 `fieldOptions` 参数与 `refresh` action，工具返回「字段设置」
    摘要与刷新时间，过期 revision 中文 isError；工具总数仍 43、spec 预算 32200；
  - XLSX：`xlsx-pivots.ts` 对带 fieldOptions 的透视表给「字段高级设置无法写入 Excel 原生透视表」
    中文 warning；
  - 前端：`PivotPanel` 字段设置区（排序下拉/值筛选多选/Top N 数字）、预览刷新按钮显示
    「最后刷新 HH:MM:SS · 结果 N 行」、排序/Top N 摘要、中文错误；纯函数
    `pivotFieldOptionsSummaryText` / `formatPivotRefreshedAt`；
  - 文档 §7.36 / 限制表 / 模块清单同步；测试 131 → **135** 全绿。
- **Batch 13 单元格评论图片附件**：
  - 模型：`attachments_json` 可空列 + 评论附件纯函数（URL 白名单 / data URL 解析 / MIME+size
    校验 / 坏 JSON 逐条容错 / 中文摘要）；`office_sheet_comments` 旧表 PRAGMA 检查 + 幂等 ALTER；
  - 服务：`addSheetComment` 第 5 个可选参数 `store`，`normalizeSheetCommentAttachments` 校验
    数量/大小/MIME/URL（data URL 落盘复用 `docs/uploads`），创建评论/回复都支持；非法
    400 `bad_comment_attachment`；评论仍不推进 revision；
  - HTTP：POST comments body 支持 `attachments`，GET/新建/回复返回 `attachments`；
  - Agent：`sheets_comment` 增加 `attachments` 参数，返回/列表文本带图片数量；
  - 前端：评论与回复输入区图片选择器（本地校验 → `/api/office/uploads` → 缩略图/删除）、
    评论列表缩略图、大图预览层（Esc/遮罩/关闭）、上传失败中文提示；纯函数
    `validateCommentAttachmentFile` / `mergeCommentAttachments` / `commentAttachmentName` /
    `commentAttachmentSizeLabel`；
  - 文档 §7.37 / 限制表 / 模块清单同步；测试 131 → **135** 全绿。

**Batch 13 新增 data-testid**：`sheets-pivot-field-options`、`sheets-pivot-field-sort`、
`sheets-pivot-field-filter`、`sheets-pivot-field-topn`、`sheets-pivot-refresh`、
`sheets-pivot-refreshed-at`、`sheets-pivot-field-options-summary`、`sheet-comment-attach`、
`sheet-comment-attach-strip`、`sheet-comment-attach-preview`、`sheet-comment-attach-remove`、
`sheet-comment-attach-input`、`sheet-comment-attach-status`、`sheet-comment-attachment`、
`sheet-comment-image-viewer`、`sheet-comment-image-viewer-close`。

- **Batch 14 趋势线扩展**：
  - 模型：`ChartTrendlineType` 扩到 6 种、`ChartTrendline.order`、`normalizeChartTrendline`
    归一化（polynomial 阶数 2–3、指数/对数无参数、none/非法清除）、`isChartTrendlineType`
    白名单、旧工作簿完全兼容；
  - 服务/HTTP：`addChart`/`updateChart` 接受新类型与 order，非法类型 400 `bad_chart`
    （中文列出 6 种），局部更新/清除语义不变，重新加载持久化；
  - XLSX：`xlsx-charts.ts` 趋势线 warning 类型标签扩到多项式/指数/对数（提示可右键添加
    原生趋势线），图表本身仍写原生 Excel 图表；JSON 导出保留 type/order/color；
  - 前端纯函数：`fitTrendline`（linear/polynomial/exponential/logarithmic/movingAverage、
    R²、忽略点与退化回退线性的中文 warning、采样点）、`chartTrendlineLabel` 新文案、
    `TRENDLINE_ORDER_OPTIONS`；
  - 前端渲染/面板：`ChartSvg` 用拟合结果绘制（曲线虚线、散点图支持新类型）、R² 与 warning
    提示；`Editor` 趋势线下拉 6 项 + 阶数下拉 + 中文提示；
  - Agent：`sheets_add_chart` / `sheets_update_chart` 的 `trendline` 枚举与 order，
    返回「多项式趋势线（3 阶）/指数/对数」摘要；工具总数仍 43，spec 预算 32200。
- **Batch 14 透视行层级展开与折叠**：
  - 模型：`PivotTableDef.expanded` 归一化（≤200 路径、单路径 ≤600 字、去重、单行字段丢弃、
    null 清除、[] 全折叠、旧定义兼容）；
  - 引擎：`hierarchy`（先序父级节点 / path / parentPath / level / leafCount /
    collapsible / expanded / visible / 父级聚合 cells+rowTotals+计算字段）、`expanded`
    可见行过滤、`meta.visibleRows`、`pivotHierarchyPath` / `pivotDisplayEntries` 纯函数、
    CSV 父级聚合行 + 可见叶子行（单行字段 CSV 不变）、总计口径不变；
  - 服务/HTTP：create/update 接受 expanded（null 清除、[] 全折叠、数组替换）、
    preview/refresh 返回 hierarchy；expectedRevision/409 与保护校验沿用；
  - Agent：`sheets_pivot_table` 增加 `expanded` 参数（create/update 透传），摘要与预览文本
    含行层级信息与父级聚合行；
  - XLSX：带 expanded 的透视表按全部展开写入并给中文 warning；
  - 前端：`PivotPanel` 父级聚合行 + 缩进子行、行头 ▸/▾ 按钮（PATCH expanded 持久化 +
    重新预览）、层级摘要、全部展开/全部折叠；纯函数 `pivotDisplayRows` /
    `pivotToggleExpandedPath` / `pivotExpandAllPaths` / `pivotHierarchySummaryText`；
  - 文档 §7.38 / §7.39 / 限制表 / 模块清单同步；测试 135 → **140** 全绿。

**Batch 14 新增 data-testid**：`chart-trendline-warning`、`chart-trendline-r2`、
`sheet-chart-trendline-order`、`sheet-chart-trendline-hint`、
`sheets-pivot-hierarchy-summary`、`sheets-pivot-expand-all`、
`sheets-pivot-collapse-all`、`sheet-pivot-group-row`、`sheet-pivot-hierarchy-toggle`、
`sheet-pivot-row-head`。

运行方式：

```bash
node --import tsx --test tests/office-sheets.test.ts
npx tsc --noEmit -p tsconfig.server.json
npx tsc --noEmit -p tsconfig.json
```



---

### 7.40 查找替换增强：正则 / 区域 / 大小写 / 整格（Batch 15）

- 纯逻辑模块 `find.ts`：`findMatches(workbook, query, options)` 只读，返回
  `{matches,total,occurrences,truncated,options}`；`replaceMatches(workbook, query, replacement, options)`
  返回**新工作簿**（不修改入参）+ `{replacedCells,replacedOccurrences,skippedFormulas,cells}`；两者都不依赖
  数据库 / Express，可直接单测。
- 选项 `FindQueryOptions`：`regex`（非法正则返回 400 `invalid_find`，中文「正则表达式无效：…」）、
  `caseSensitive`（缺省 false，保持旧行为）、`wholeCell`、`range`（`A1:D20` / `Sheet1!A1:D20` / `A:A` / `1:5`）、`sheetId`。
- 上限：500 个命中单元格（`FIND_MATCH_LIMIT`）、一次最多扫描 60000 个单元格、单格最多统计 1000 次出现；
  命中可来自原始输入或公式计算显示值，但**替换跳过公式**（计入 `skippedFormulas`）。
- 替换逐个：`POST /replace {all:false}` 只替换第一处，或 `{ref:"B2"}` 只替换指定单元格；正则替换支持
  `$1`/`$2` 捕获组，字面量替换不解释 `$`（按原文写入）。
- HTTP：`GET /:id/find?q=&regex=1&caseSensitive=1&wholeCell=1&range=A1:D20&sheetId=` 返回
  `{hits,total,matchCount,truncated,options,optionsText}`；`POST /:id/replace` 体新增
  `regex/caseSensitive/wholeCell/range/ref`，写操作支持 `expectedRevision`（409；无命中不递增 revision）。
- Agent：`sheets_find` / `sheets_replace` 增加 `regex`、`caseSensitive`、`wholeCell`、`range`（替换再加
  `ref`），**不新增工具**（仍 43 个）。
- 前端：查找面板新增「正则 / 整格 / 限定区域」开关与匹配计数
  （`sheet-find-regex` / `sheet-find-whole-cell` / `sheet-find-range` / `sheet-find-count` /
  `sheet-find-error`），逐个/全部替换按选项执行；纯函数 `findWorkbookMatches` / `replaceTextMatches` /
  `describeFindOptions` 在 `utils.ts`（语义与服务端一致，可单测）。

### 7.41 隐藏行列分级与复制子表完善（Batch 15）

- `SheetGroup.level?: number`（1–7，缺省 1，`MAX_GROUP_LEVEL = 7`）：`normalizeGroup` 裁剪层级；
  `normalizeGroups` 对「同方向 + 同层级」的重叠区间合并（折叠状态取并集），输出按行→列、层级、起点稳定
  排序，仍 ≤100 组。
- 新增 `outline` 风格输入：`PATCH /tabs/:sheetId {outline:{rowGroups:[{start,end,level?}],colGroups:[…]}}`
  （工具 `sheets_update_sheet.outline`；`null` 清除），落库仍统一为 `groups`；服务层用
  `normalizeOutline(raw, sheet)` 归一化（等价 `normalizeGroups`），`sheets_update_sheet.groups`
  也支持 `level`。
- `sheetVisibilitySummary(sheet)` 与 `readRange` 新增 `hiddenRowCount` / `hiddenColCount` /
  `collapsedRowCount` / `collapsedColCount` / `visibleRowCount` / `visibleColCount`
  （手动隐藏 ∪ 折叠分组隐藏，去重）。
- 隐藏行列上限 **500**（`MAX_HIDDEN_INDICES`），仍不允许隐藏整张表；XLSX 按 `level` 写
  `outlineLevel`（多层覆盖取最大层级），折叠分组成员隐藏。
- CSV/TSV 导出默认**不导出隐藏行/列**（手动 + 折叠分组），并通过 `X-Export-Warnings` 给中文
  warning；XLSX/JSON 保留隐藏行列与分组，HTML/打印保持原样。
- 前端：分组按钮显示 1–7 级层级条（`sheet-group-level-row` / `sheet-group-level-col` + `data-level`），
  顶部隐藏提示条 `sheet-hidden-notice` + 一键「显示全部」（`sheet-unhide-all`）；筛选面板在存在隐藏行列时
  显示提示（`sheet-filter-hidden-hint`，说明筛选只隐藏数据行、CSV/TSV 会跳过隐藏行列而 XLSX 保留）；
  新分组按嵌套关系自动取层级（`nextGroupLevel`，上限 7）。
- 复制子表：`POST /tabs/:sheetId/copy {name?}` / `sheets_sheet_copy action=copy` 深拷贝单元格/样式/合并/
  宽高/冻结/条件格式/筛选/图表（新 id，单元格区域锚点不变）/透视表（源为本表时重映射 `sheetId`）/
  隐藏行列/分组（含 level）；名称去重（409）且工作簿 revision +1；前端工作表右键「复制工作表」沿用
  Batch 5，本批补测隐藏行列/分组 level/折叠状态的复制。
- 测试：Batch 15 新增 4 个测试（纯函数矩阵、服务/HTTP/工具、导出/前端/文档），
  `tests/office-sheets.test.ts` 共 **144 个测试**全部通过；工具仍 **43 个**，spec JSON 实测
  **26763 字符（预算 32200）**，本轮阈值按 **33600** 守护。

### 7.42 打印设置与分页预览（Batch 16）

- **数据模型**：`SheetTab.printSetup?: PrintSetup`（全部字段可选、稀疏存储；旧工作簿没有该字段
  = 默认 A4 横向 / 100% / 彩色 / 网格线·行列标题·页码都开，完全向后兼容）。
  `PrintSetup` 字段：`area`（打印区域，本表矩形如 A1:D20；缺省 = 已用区域）、
  `titles {rows?, cols?}`（顶端标题行 ≤20 / 左端标题列 ≤10，每页重复）、
  `margins normal|narrow|wide`、`paper a4|letter|a3`、`orientation portrait|landscape`、
  `scale "fit"|number(50–200)`、`theme color|gray|dark`、
  `gridlines/headers/pageNumbers` 布尔开关。
- **归一化**（`model.ts#normalizePrintSetup` / `#normalizePrintScale`）：区域必须是本表内矩形
  （支持 Sheet! 前缀但必须指向本表；非法丢弃）、titles 裁剪到上限 0 = 不重复、
  缩放数字越界裁剪到 50/200（数字字符串也接受，方便 Agent 传 "120"）、
  页边距/纸张/方向/主题白名单、布尔只接受 true/false；空对象 → undefined（清除）。
- **分页预览**（`print.ts#buildPrintPages(workbook, sheet, printSetup)`，纯函数、不触库）：
  解析打印区域（缺省已用区域，上限 2000 行 × 200 列、超出给中文 warning）；按纸张
  （A4 210×297 / Letter 215.9×279.4 / A3 297×420 mm）、方向、页边距（常规 19/17.8、
  窄 6.4、宽 25.4 mm）与缩放百分比，用默认列宽 26.46mm / 行高 6.88mm 估算
  `rowsPerPage` / `colsPerPage`；`fit` = 按页宽缩放到 50–100%（超宽给 warning）；
  `pages[]` 每页含 `pageIndex`、主体 `rowStart/rowEnd/colStart/colEnd`、`range`、
  重复 `titleRows/titleCols`、`headerRange`、`pageLabel`（第 n / N 页）；
  `rowPages × colPages = pageCount`，最多返回 200 页（`MAX_PRINT_PAGES`，超出 `truncated` +
  warning）；另外导出 `resolvePrintArea` / `printColumnLabels` / `printRowNumbers`。
- **HTTP**：`PATCH /api/office/sheets/:id/tabs/:sheetId {printSetup}`（写工作簿 revision、
  支持 `expectedRevision` / `If-Match`，过期 409；`printSetup:null` 清除；非法区域 400
  `invalid_range`，非法枚举/缩放/布尔 400 `bad_request`；视图级设置与筛选一样不受结构保护
  拦截——`protection` 语义与既有视图设置一致，密码保护仍按既有视图设置口径）；
  `GET /api/office/sheets/:id/print?sheetId=`（只读分页预览，返回 `pages` 的
  `range`/`titleRows`/`titleCols`/`pageIndex`/`pageLabel` + 纸张方向缩放摘要 + `revision`，
  **不写工作簿、不推进 revision**）。
- **Agent**：不新增工具（仍 **43** 个），`sheets_update_sheet` 增加 `printSetup` 参数
  （打印区域 / 重复标题 rows+cols / 页边距 / 纸张 / 方向 / 缩放 / 主题 / 网格线·行列标题·
  页码开关；null 清除），返回摘要带打印设置；spec JSON 实测 **27593 字符（预算 34400）**。
- **前端**：
  - 工具栏「🖨 打印」（`sheets-print`）打开打印设置面板（`sheet-print-panel`）：
    打印区域（整表 `sheet-print-area-whole` / 当前选区 `sheet-print-area-selection` /
    自定义 `sheet-print-area`，非法给 `sheet-print-area-error`）、
    顶端标题行 `sheet-print-title-rows` / 左端标题列 `sheet-print-title-cols`、
    页边距 `sheet-print-margins` / 纸张 `sheet-print-paper` / 方向 `sheet-print-orientation` /
    缩放 `sheet-print-scale` + 数字 `sheet-print-scale-value`、主题 `sheet-print-theme`、
    网格线 `sheet-print-gridlines` / 行列标题 `sheet-print-headers` / 页码 `sheet-print-page-numbers`、
    重置 `sheet-print-reset` / 预览 `sheet-print-preview` / 打印 `sheet-print-run`；
  - 「打印预览」保存设置后拉 `GET /:id/print`，多页缩略图 `sheet-print-thumbnails` /
    `sheet-print-thumbnail`（当前页 `data-active` 高亮、`sheet-print-page-label` 页码、
    `sheet-print-summary` 摘要、`sheet-print-warnings` 警告、`sheet-print-error` 错误、
    `sheet-print-loading` 加载），上一页/下一页 `sheet-print-page-prev` / `sheet-print-page-next`；
    键盘 ←/→/PageUp/PageDown/Home/End 翻页（Shift 一次 5 页），Esc 关闭；Ctrl/⌘+P 打开面板
    （面板内再按 = 直接打印）；
  - 打印区按服务端分页切片渲染每页 `<section class="sh-print-page">`（重复标题行/列 +
    可选行列标题 + 页码），主题/网格线/行列标题 class 与动态 `@page` CSS 由 `print.ts` 纯函数
    （`printAreaClassNames` / `printAreaStyle` / `buildPrintPageCss`）生成；`@media print`
    强制分页符、灰阶过滤、深色主题白底深字、隐藏工具栏/网格/弹层；
    纯函数还有 `resolvePrintSetup` / `compactPrintSetup` / `printAreaFromSelection` /
    `parsePrintAreaInput` / `printPageThumbnail` / `nextPrintPageIndex` /
    `printPreviewSummary` / `printSetupIsCustomised`（可单测，不依赖 React）。
- **兼容**：XLSX/CSV/TSV/HTML 导出行为不变（打印设置不写入文件；JSON 定义快照保留
  `printSetup`）；原 144 个测试不退化；写操作继续支持 expectedRevision；新增 5 个测试后
  `tests/office-sheets.test.ts` 共 **149 个测试**全部通过；工具仍 **43 个**，spec JSON 实测
  **27593 字符（预算 34400）**。

**Batch 16 新增 data-testid**：`sheet-print-panel`、`sheet-print-close`、`sheet-print-summary`、
`sheet-print-area-whole`、`sheet-print-area-selection`、`sheet-print-area`、
`sheet-print-area-error`、`sheet-print-title-rows`、`sheet-print-title-cols`、
`sheet-print-margins`、`sheet-print-paper`、`sheet-print-orientation`、`sheet-print-scale`、
`sheet-print-scale-value`、`sheet-print-theme`、`sheet-print-gridlines`、`sheet-print-headers`、
`sheet-print-page-numbers`、`sheet-print-reset`、`sheet-print-preview`、`sheet-print-run`、
`sheet-print-preview-panel`、`sheet-print-thumbnails`、`sheet-print-thumbnail`、
`sheet-print-page-label`、`sheet-print-page-prev`、`sheet-print-page-next`、
`sheet-print-warnings`、`sheet-print-error`、`sheet-print-loading`、`sheets-print-area`（沿用）。

**Batch 16 打印限制**：分页是估算（默认列宽 26.46mm / 行高 6.88mm，±1–2 行误差；
最终换行/缩放由浏览器打印对话框决定）；预览最多 200 页、区域 2000 行 × 200 列、
标题 20 行 / 10 列、缩放 50–200%（fit 50–100%）；设置只影响打印/预览，不写入
XLSX/CSV/TSV/HTML 导出文件（JSON 定义快照保留）。

