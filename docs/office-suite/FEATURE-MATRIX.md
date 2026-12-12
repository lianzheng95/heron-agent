# Heron Office Suite — 功能 / API / Agent 工具 / 测试对齐矩阵

> 目的：证明「人工在 UI 里能完成的操作，Agent 都能通过工具完成」，并让后续每一轮新增能力时
> 有明确的补全清单。**权威能力目录以 `GET /api/office/capabilities` 的实时返回为准**；本文件是
> 人工维护的对照表（Feishu 对标 Batch 16 / v0.32.0 最终验收快照）。

图例：✅ 已提供；🧩 由前端本地完成（无需服务端/工具）；🚫 明确不支持（受本地单用户架构或
文件格式限制，见各应用文档的「已知限制」）。

## 0. 共享能力（插件 `office_core`，7 个工具）

| 能力 | HTTP API | Agent 工具 | 测试 |
|---|---|---|---|
| 套件能力目录（端点 + 工具 schema 自描述） | `GET /api/office/capabilities` | `office_capabilities` | foundation / 各 app 测试 |
| 套件首页统计（各 app total/starred/trashed/recent） | `GET /api/office/overview` | —（工具可直接 list 各 app） | foundation |
| 办公首页跨应用聚合（最近打开 / 收藏，各 ≤5 条） | `GET /api/office/overview`（新增 `recent[]` / `starred[]`，v0.27.0） | — | office-search-integration |
| 跨应用全文搜索（套件内） | `GET /api/office/search?q=` | `office_search` | foundation、agent-workflow |
| 顶栏全局搜索命中在线文档 / 表格 / 演示 | `GET /api/search?q=`（`results.office[]`，≤8 条，v0.27.0） | —（Agent 侧仍用 `office_search`；本批不新增工具） | office-search-integration、search 回归 |
| 云空间文件夹树 | `GET/POST /api/office/folders`、`PATCH/DELETE /api/office/folders/:id` | `office_list_folders`、`office_create_folder` | foundation |
| 把内容移入文件夹 | 各 app 的 `PATCH :id {folderId}` | `office_move_to_folder` | foundation、agent-workflow |
| 工作台产物 → 在线文档/表格 | `GET /api/office/workbench-artifacts`、`POST /api/office/workbench-import` | `office_import_workbench` | workbench-bridge |
| 跨应用回收站（合并列表 / 计数 / 批量恢复 / 批量彻底删除） | `GET /api/office/trash?app=&limit=&offset=`、`POST /api/office/trash/restore`、`DELETE /api/office/trash` / `?app=&id=` / `/:app/:id` | `office_trash`（list / restore / delete） | office-trash |
| 套件外壳无障碍：`?` 快捷键总览 / 焦点陷阱 / aria-live 播报 / skip link / Tab ARIA（v0.31.0） | 🧩 前端（无新增端点） | —（本批不新增工具） | office-shell-a11y |
| 打印 / 另存为 PDF（三应用通用路径） | 无（浏览器/Electron 打印对话框） | 🧩（非服务端能力） | UI E2E（打印按钮 → window.print） |
| 乐观并发 / 冲突检测（多窗口、Agent 覆盖） | 所有写端点可选 `expectedRevision`（body / `if-match` / `x-office-revision`），过期 409 且不写入 | 所有写工具可选 `expectedRevision`，冲突返回中文 isError | office-revision、三应用测试、UI E2E 冲突流程 |

## 1. 在线文档（`office_docs`，27 个工具）

| 功能（UI 可完成） | HTTP API | Agent 工具 | 测试 |
|---|---|---|---|
| 列表 / 搜索 / 排序 / 文件夹筛选 / 收藏过滤 / 回收站 | `GET /api/office/docs?q=&sort=&folder=&starred=&trashed=` | `docs_list`、`docs_search` | docs.test |
| 新建（空白/模板/Markdown） | `POST /api/office/docs`、`POST /api/office/docs/import` | `docs_create` | docs.test、agent-workflow |
| 读取正文（JSON/Markdown/块列表） | `GET /api/office/docs/:id` | `docs_read` | docs.test |
| 修改标题 / 图标 / 封面 / 收藏 / 文件夹 | `PATCH /api/office/docs/:id` | `docs_update_meta` | docs.test |
| 整篇替换（blocks/Markdown） | `PATCH /api/office/docs/:id {content}` | `docs_replace_content` | docs.test |
| 追加块 / 指定位置插入块 | `POST /api/office/docs/:id/blocks` | `docs_append_blocks`、`docs_insert_blocks` | docs.test |
| 修改块 / 删除块 / 移动块 / 复制块 | `PATCH/DELETE /:id/blocks/:blockId`、`POST .../move`、`.../duplicate` | `docs_update_block`、`docs_delete_block`、`docs_move_block`、`docs_duplicate_block` | docs.test |
| 全文查找替换 | `POST /:id/replace-text` | `docs_replace_text` | docs.test |
| 评论（含回复串） | `GET/POST /:id/comments`、`PATCH/DELETE /:id/comments/:cid` | `docs_add_comment`（parentId）、`docs_list_comments`、`docs_resolve_comment`、`docs_delete_comment` | docs.test |
| 版本历史 / 恢复 | `GET/POST /:id/versions`、`GET .../:vid`、`POST .../:vid/restore` | `docs_list_versions`、`docs_restore_version` | docs.test |
| 导出 Markdown / HTML / Word | `GET /:id/export?format=md\|html\|docx` | `docs_export` | docs.test、agent-workflow、UI E2E |
| 复制为副本 / 回收站 / 恢复 / 彻底删除 | `POST /:id/duplicate`、`DELETE /:id`、`POST /:id/restore`、`DELETE ?force=1` | `docs_duplicate`、`docs_trash`、`docs_restore`、`docs_delete` | docs.test |
| 统计（字数/块数/阅读时长） | `GET /:id/stats` | `docs_get_stats` | docs.test、agent-workflow |
| 大纲（heading 层级） | 🧩 前端从 blocks 计算 | `docs_get_outline` | docs.test、UI E2E |
| 目录块（TOC，自动生成 + 跳转） | 🧩 块数据 + 导出时生成 | `docs_append_blocks {type:"table_of_contents"}`、`docs_update_block` | docs.test、UI E2E |
| 分栏块（2–5 栏 + 宽度比例） | `PATCH /api/office/docs/:id {content}` / blocks 端点 | `docs_append_blocks`/`docs_update_block`（columns block） | docs.test、UI E2E |
| 代码块语法高亮 + 语言切换 + 复制 | 🧩 前端渲染 + 语言字段 | `docs_update_block`（language） | docs.test |
| 文件/附件块、视频/内嵌网页块 | `POST /api/office/uploads/file`、`GET /api/office/files/:name` | `docs_append_blocks`/`docs_update_block`（file/embed block） | docs.test |
| 表格块表头行/列、列宽、单元格底色/对齐 | 块数据（`headerColumn`/`colWidths`/`cellStyles`） | `docs_update_block` | docs.test |
| 文档内查找替换 / 快捷键帮助面板 | 🧩 前端 | 🧩 | docs.test、UI E2E |
| 行内/块公式（KaTeX） | 块数据（`equation` 块 / 行内 span） | `docs_append_blocks`/`docs_update_block` | docs.test、UI E2E |
| @文档 / @用户 提及 | 行内 `mention` span | 同上 | docs.test |
| 图片宽高/对齐/说明文字 | 块数据（`width`/`align`/`caption`） | `docs_update_block`/`docs_upload_image` | docs.test |
| 页眉页脚（打印/HTML/DOCX） | `PATCH /docs/:id {page:{header,footer}}` | `docs_update_meta` | docs.test |
| 版本对比（结构化 diff + 双栏视图） | `GET /docs/:id/versions/:vid/diff?against=` | `docs_compare_versions` | docs.test |
| 导入 Word（.docx，标题/样式/列表/表格） | `POST /docs/import-docx` | `docs_import_docx` | docs.test |
| 格式刷（块/行内样式快照与应用） | 🧩 前端 + 块更新端点 | 🧩 | docs.test |
| 页面树 / 子页面（parentId + subpage_list） | `GET /docs/tree`、`GET /docs/:id/subpages` | 块工具 | docs.test、UI E2E |
| 图片裁剪/圆角蒙版 | 块数据（`crop`/`mask`） | `docs_update_block` | docs.test |
| 封面/图标选择器（9 封面 + 144 emoji） | `PATCH /docs/:id {icon,cover}` | `docs_update_meta` | docs.test |
| 文档模板库 20 套 / 6 分类 | `GET /docs/templates` | 🧩 | docs.test、UI E2E |
| 文档锁定（只读防误改） | `PATCH /docs/:id {locked}`（403 locked） | `docs_update_meta` | docs.test、UI E2E |
| AI 写作助手（摘要/续写/润色/翻译） | `POST /docs/:id/ai` | 🧩（Agent 自身即模型） | docs.test、UI E2E |
| 脚注（上标编号 + 文末脚注区） | 行内 `footnote` span | 块工具 | docs.test |
| 日期提醒（胶囊/完成状态） | 行内 `reminder` span | 块工具 | docs.test |
| 图片区域评论标注（框选矩形/编号标记） | `POST /docs/:id/comments`（`anchor`） | `docs_add_comment`（anchor） | docs.test、UI E2E |
| 评论 @提及（@用户/@文档/@所有人 胶囊） | 评论正文 token 格式 | `docs_add_comment` | docs.test |
| 评论图片附件（缩略图/大图预览） | `POST /docs/:id/comments`（`attachments`） | `docs_add_comment`（attachments） | docs.test、UI E2E |
| 评论富文本（粗/斜/删除线/代码/链接/编辑） | 评论正文 Markdown 子集（`segments`） | 评论工具 | docs.test、UI E2E |
| 标题 H1–H6 + 标题折叠 | 块 `level` 1–6（折叠会话级） | `docs_update_block` | docs.test、UI E2E |
| 页面设置（页眉/页脚/页码/起始页） | `pageSetup`（打印/HTML/DOCX） | `docs_update_meta` | docs.test |
| 多段落引用容器（4 种语气） | 块 `quote_container`（children 1–20） | `docs_update_block` | docs.test、UI E2E |
| 阅读态（只读预览 / `?read=1`） | 🧩 前端 | 🧩 | docs.test、UI E2E |
| AI 生成大纲 / 改写选中 | `POST /docs/:id/ai`（outline/rewrite） | 🧩 | docs.test、UI E2E |
| 导出长图 PNG（foreignObject 光栅化/分页） | 🧩 前端 | 🧩 | docs.test、UI E2E |
| 块多选与批量操作（复制/剪切/粘贴/缩进/转换） | 🧩 前端 + 块端点 | 🧩 | docs.test、UI E2E |
| 与文档对话 Ask AI（检索引用/多轮/插入） | `POST /docs/:id/ask` | 🧩（Agent 自身即模型） | docs.test、UI E2E |
| 页面树拖拽移动 / 同级排序 / 子页面设置 | `PATCH /docs/:id/tree` | `docs_update_meta`（treeOrder） | docs.test、UI E2E |
| 目录导航组件设置（层级/隐藏标题/页码/样式） | 块数据（TOC 配置） | `docs_update_block` | docs.test、UI E2E |
| 智能排版（空行/空标题/空格/缩进一键整理） | 🧩 前端 + `PATCH /docs/:id` | 🧩 | docs.test、UI E2E |
| 页面设置（纸张/方向/页边距） | `PATCH /api/office/docs/:id {page}` | `docs_update_meta {page}` | docs.test、UI E2E |
| 图片上传（本地文件/dataUrl）并插入 | `POST /api/office/uploads`、`GET /api/office/files/:name` | `docs_upload_image` | docs.test、UI E2E（插入图片块） |
| 编辑器手势（块拖拽、拖选、悬浮工具栏） | 🧩 | 无需工具：等价语义由 `docs_move_block` 等覆盖 | UI E2E |
| 打印 / 另存为 PDF | 🧩 `window.print()` + `@media print` | 🧩 | UI E2E（stub window.print） |
| 多人实时协同光标 | 🚫 本地单用户架构 | 🚫 | 文档已说明 |

## 2. 在线表格（`office_sheets`，30 个工具）

| 功能（UI 可完成） | HTTP API | Agent 工具 | 测试 |
|---|---|---|---|
| 列表 / 搜索 / 收藏 / 文件夹 / 回收站 | `GET /api/office/sheets?…` | `sheets_list`、`sheets_search` | sheets.test |
| 新建（空白/模板/从 CSV/XLSX 导入） | `POST /api/office/sheets`、`POST /api/office/sheets/import` | `sheets_create`、`sheets_import` | sheets.test、tools-extra、agent-workflow |
| 读取工作簿结构 / 区域值+公式+样式+备注 | `GET /:id`、`GET /:id/sheets/:sid/range` | `sheets_get_workbook`、`sheets_read_range` | sheets.test、agent-workflow |
| 写入值 / 公式 | `POST .../values`、`POST .../formulas` | `sheets_write_range`、`sheets_write_formulas` | sheets.test、agent-workflow |
| 单元格格式（字体/颜色/数字格式/边框/对齐/换行） | `POST .../format` | `sheets_format_range` | sheets.test、UI E2E |
| 清除区域 | `POST .../clear` | `sheets_clear_range` | sheets.test |
| 工作表 tab 增删改 | `POST /:id/tabs`、`PATCH/DELETE /:id/tabs/:sid` | `sheets_add_sheet`、`sheets_update_sheet`、`sheets_delete_sheet` | sheets.test |
| 行列增删（公式引用平移） | `POST .../rows`、`POST .../cols` | `sheets_insert_rows`、`sheets_delete_rows`、`sheets_insert_cols`、`sheets_delete_cols` | sheets.test（40+ 断言） |
| 合并 / 取消合并单元格 | `POST .../merge` | `sheets_merge_cells` | sheets.test、UI E2E |
| 排序 | `POST .../sort` | `sheets_sort_range` | sheets.test |
| 查找 / 替换 | `GET /:id/find`、`POST /:id/replace` | `sheets_find`、`sheets_replace` | sheets.test |
| 条件格式 | `GET/POST .../conditional-formats`、`PATCH/DELETE .../:cfId` | `sheets_conditional_format` | sheets.test、UI E2E |
| 数据验证 | `GET/POST .../validations`、`PATCH/DELETE .../:valId` | `sheets_set_validation` | sheets.test、UI E2E |
| 单元格备注 | `GET/PUT/DELETE .../notes` | `sheets_cell_note` | sheets.test |
| 筛选（视图持久化） | `PATCH /:id/tabs/:sid {filter}` | `sheets_update_sheet` | sheets.test、UI E2E |
| 图表（柱/折线/面积/饼） | `POST/PATCH/DELETE /:id/charts` | `sheets_add_chart` | sheets.test、agent-workflow |
| 数据透视表（行列字段/5 聚合/过滤/合计/CSV） | `GET/POST /:id/pivot-tables`、`PATCH/DELETE /:pid`、`GET /:pid/preview`、`GET /:pid/export?format=csv` | `sheets_pivot_table` | sheets.test、UI E2E |
| 条件格式扩展（数据条/色阶/图标集/排名/自定义公式） | `.../conditional-formats`（类型扩展） | `sheets_conditional_format` | sheets.test |
| 迷你图（单元格内折线/柱形/胜负） | `GET/POST .../sparklines`、`DELETE .../:sid` | `sheets_sparkline` | sheets.test |
| 筛选视图（多份命名筛选） | `GET/POST .../filter-views`、`PATCH/DELETE .../:vid`、`apply`/`clear` | `sheets_filter_view` | sheets.test |
| 隐藏行列 / 分组折叠 | `PATCH /:id/tabs/:sheetId {hiddenRows,hiddenCols,groups}` | `sheets_update_sheet` | sheets.test |
| 自动填充序列（数字/日期/星期/文本） | 🧩 前端纯函数（填充柄） | 🧩 | sheets.test |
| 单元格图片 / 浮动图片 | `GET/POST .../images`、`.../images/cells`、`.../images/floating` | `sheets_image` | sheets.test |
| 工作表/区域保护 | `PATCH .../tabs/:sheetId {protection}`（服务端 403） | `sheets_protect` | sheets.test |
| 图表 8 类 + 编辑面板 | `.../charts`（类型与配置扩展） | `sheets_add_chart`/`sheets_update_chart` | sheets.test |
| 分列 / 删除重复项 / 选择性粘贴 | `POST .../transform` | `sheets_transform` | sheets.test |
| 历史版本回滚（自动+手动+预览+恢复） | `GET/POST .../versions`、`.../restore` | `sheets_history` | sheets.test |
| 套用表格格式（5 套预设/斑马纹/表头/边框） | `PATCH .../tabs/:sheetId {tableRanges}` | `sheets_update_sheet` | sheets.test |
| 公式能力扩展（112 函数）+ 公式校验面板 | `GET .../validate` | `sheets_formula_audit` | sheets.test |
| 透视计算字段（按聚合值 + - * /） | `POST/PATCH .../pivot-tables`（`calculated`） | `sheets_pivot_table` | sheets.test |
| 图表 11 类（+漏斗/仪表盘/树状图） | `POST/PATCH .../charts` | `sheets_add_chart`/`sheets_update_chart` | sheets.test |
| XLSX 导入样式保真（样式/列宽/合并/冻结/公式） | `POST /sheets/import`（`warnings[]`） | `sheets_import` | sheets.test |
| 自定义数字格式（16 预设 + 任意格式串） | `POST .../format`（`numberFormat`） | `sheets_format_range` | sheets.test |
| 动态数组（UNIQUE/SORT/FILTER/SEQUENCE + spill） | 🧩 公式引擎 | 🧩 | sheets.test、UI E2E |
| 工作表复制 / 隐藏 | `POST .../tabs/:sheetId/copy`、`PATCH ... {hidden}` | `sheets_sheet_copy` | sheets.test、UI E2E |
| 保护密码（scrypt + 解锁 token） | `POST .../unlock {password}`、`X-Sheet-Unlock` | `sheets_protect` | sheets.test |
| 单元格/区域评论线程（回复/解决/定位） | `GET/POST .../comments`、`PATCH/DELETE .../:cid` | `sheets_comment` | sheets.test、UI E2E |
| 表格 AI（摘要/解释公式/生成公式/清洗建议） | `POST /sheets/:id/ai` | 🧩（Agent 自身即模型） | sheets.test、UI E2E |
| 图表数据表与趋势线（线性/移动平均） | 图表配置 `showDataTable`/`trendline` | `sheets_add_chart`/`sheets_update_chart` | sheets.test、UI E2E |
| 原生 XLSX 图表导出（OOXML chart/drawing） | `GET .../export?format=xlsx` | `sheets_export` | sheets.test |
| 图表 15 类（气泡/瀑布/子弹/热力） | `.../charts`（类型扩展） | `sheets_add_chart`/`sheets_update_chart` | sheets.test |
| 条件格式图标集 7 种 / 数据条方向实心边框负值色 / 排名百分比 | `.../conditional-formats` | `sheets_conditional_format` | sheets.test |
| AI 执行：确定性清洗 / 按选区生成图表 | `POST .../clean`、`POST .../ai {suggestChart}` | `sheets_clean` | sheets.test、UI E2E |
| 表头筛选按钮（排序/唯一值/文本筛选） | `PATCH .../tabs/:sheetId {autoFilter}`、`filter.text` | 🧩 前端 | sheets.test、UI E2E |
| 多列筛选叠加（AND/OR） | `filter.conditions[]` + `logic` | 🧩 | sheets.test |
| AI 条件格式建议并一键应用 | `POST .../ai {suggestConditionalFormat}`、`POST .../conditional-formats/apply` | `sheets_ai_format` | sheets.test、UI E2E |
| 透视字段高级设置与刷新（排序/筛选/TopN） | `PATCH .../pivot-tables/:pid`、`POST .../:pid/refresh` | `sheets_pivot_table` | sheets.test |
| 透视行层级展开/折叠 | `expanded[]` + preview `hierarchy` | `sheets_pivot_table` | sheets.test、UI E2E |
| 趋势线（多项式/指数/对数） | 图表配置 `trendline.order` | `sheets_add_chart`/`sheets_update_chart` | sheets.test |
| 隐藏行列/分组折叠、查找替换（正则/范围） | `outline`、`find/replace` 选项 | `sheets_find`/`sheets_replace`/`sheets_update_sheet` | sheets.test、UI E2E |
| 打印设置（区域/分页/标题行/纸张/主题） | `printSetup` + `GET /print` | `sheets_update_sheet` | sheets.test、UI E2E |
| 单元格评论图片附件 | `POST .../comments`（`attachments`） | `sheets_comment` | sheets.test |
| 导出 XLSX/CSV/TSV/HTML/JSON（含条件格式/验证/备注） | `GET /:id/export?format=` | `sheets_export` | sheets.test、UI E2E |
| 复制为副本 / 回收站 / 恢复 / 彻底删除 | 同文档模式 | `sheets_duplicate`、`sheets_trash`、`sheets_restore`、`sheets_delete` | sheets.test |
| 复制粘贴 / 填充柄公式相对重写 | 🧩 前端纯函数（内部粘贴与填充柄） | 🧩 语义等价路径：`sheets_write_formulas` 可写任意公式 | sheets.test（30+ 断言）、UI E2E |
| 打印 / 另存为 PDF | 🧩 `window.print()` + 打印网格 | 🧩 | UI E2E |
| 冻结窗格 / 列宽行高拖拽 / 虚拟滚动 | `PATCH tabs {frozenRows,frozenCols,colWidths,rowHeights}` / 🧩 | `sheets_update_sheet` | sheets.test、UI E2E |
| 透视表 / 数据验证公式 / 数组公式 | 🚫 当前范围外 | 🚫 | 文档已说明 |

## 3. 在线演示（`office_slides`，23 个工具）

| 功能（UI 可完成） | HTTP API | Agent 工具 | 测试 |
|---|---|---|---|
| 列表 / 搜索 / 收藏 / 文件夹 / 回收站 | `GET /api/office/slides?…` | `slides_list`、`slides_search` | slides.test |
| 新建（模板/空白/指定画布） | `POST /api/office/slides` | `slides_create` | slides.test、agent-workflow |
| 导入 PPTX（文本/形状/图片/尺寸/备注/组合） | `POST /api/office/slides/import` | `slides_import_pptx` | slides.test、UI E2E |
| 读取整稿 / 主题 / 尺寸 | `GET /:id`、`GET /themes` | `slides_get_deck`、`slides_set_theme` | slides.test |
| 幻灯片增删改序 / 复制页 | `POST/PATCH/DELETE .../slides`、`POST .../reorder`、`POST .../:sid/duplicate` | `slides_add_slide`、`slides_update_slide`、`slides_delete_slide`、`slides_reorder_slides`、`slides_duplicate_slide` | slides.test |
| 元素增删改（文本/形状/图片/表格/图表） | `POST/PATCH/DELETE .../elements` | `slides_add_elements`、`slides_update_element`、`slides_delete_element` | slides.test、agent-workflow |
| 元素组合 / 取消组合（含整体旋转保真导出） | `POST .../elements/group`、`POST .../elements/ungroup` | `slides_group_elements`、`slides_ungroup_elements` | slides.test、UI E2E |
| 元素动画（进入/强调/退出共 11 种，放映与 HTML 播放） | `POST/DELETE .../elements/:eid/animation`、`PATCH .../elements/:eid` | `slides_set_animation` | slides.test、UI E2E |
| 页面切换效果（none/fade/slide/zoom/push/wipe/cover） | `PATCH .../slides/:sid` | `slides_update_slide` | slides.test |
| 母版/布局编辑（背景/标题/正文样式/强调色） | `PATCH/DELETE /:id/layouts/:layoutId` | `slides_update_layout` | slides.test |
| 演讲者视图（备注/计时/下一页/观众窗口） | 🧩 前端双窗口 + BroadcastChannel | 🧩 | slides.test、UI E2E |
| 图片裁剪与蒙版（rect/rounded/circle） | 元素数据（`crop`/`mask`）+ PPTX srcRect | `slides_update_element` | slides.test |
| 形状库 32 种（含流程图形状） | 元素数据 `shape` + PPTX ShapeType 映射 | `slides_add_elements`/`slides_update_element` | slides.test |
| 表格元素编辑（行列/列宽/表头/底色） | 元素数据 `{rows,colWidths,header,style}` | `slides_update_element` | slides.test |
| 图表 7 类（含散点/雷达/组合） | 元素数据 `chartType` + 配置 | `slides_update_element` | slides.test |
| PPTX 母版导出（defineSlideMaster + 往返） | 🧩 导出器（`x-office-warnings` 降级头） | 🧩 | slides.test |
| 动画时间轴（分组/重排/批量应用） | 🧩 前端 + 整稿保存 | 🧩 | slides.test |
| 放映控制（B 黑屏/L 激光/T 计时/S 暂停） | 🧩 前端 | 🧩 | slides.test |
| 智能参考线与 6px 吸附 | 🧩 前端 | 🧩 | slides.test |
| 模板库 18 套 / 6 分类 | `GET /templates`（categories） | 🧩 | slides.test |
| PPTX 图表导入（7 类型/标题/图例/标签） | 🧩 `POST /import` | `slides_import_pptx` | slides.test |
| 幻灯片分节（最多 50 节） | `PATCH /slides/:id {deck.sections}` | 🧩（整稿） | slides.test、UI E2E |
| 表格合并单元格（PPTX colspan/rowspan 往返） | 元素数据 `merges` | `slides_update_element` | slides.test |
| 讲义 / 备注页打印（1/2/4/6 张） | 🧩 前端打印 | 🧩 | slides.test |
| PPTX 动画/切换写入（OOXML 后处理） | 🧩 `slides_export`（includeAnimations） | 🧩 | slides.test |
| PPTX 分节写入（p14:sectionLst） | 🧩 `slides_export`（includeSections） | 🧩 | slides.test |
| 演示录制（MediaRecorder → webm） | 🧩 前端 | 🧩 | slides.test、UI E2E |
| 幻灯片/元素评论线程（回复/解决/跳转） | `GET/POST .../comments`、`PATCH/DELETE .../:cid` | `slides_comment` | slides.test、UI E2E |
| PPTX 切换/动画/分节导入还原 | 🧩 `POST /import`（`stats`） | `slides_import_pptx` | slides.test |
| 演示 AI（大纲/备注/设计建议/摘要） | `POST /slides/:id/ai` | 🧩 | slides.test、UI E2E |
| 录制摄像头画中画（四角/三档） | 🧩 前端 canvas 合成 | 🧩 | slides.test、UI E2E |
| 演讲者多屏（观众窗口屏幕/全屏） | 🧩 前端 | 🧩 | slides.test |
| 幻灯片缩略图 / 动画时间轴拖拽排序 | 🧩 前端 + reorder 端点 | 🧩 | slides.test |
| 母版占位符内容继承（新建/切版式/PPTX） | 布局 `placeholders` | `slides_update_layout` | slides.test |
| 自动放映（每页秒数/循环/暂停）与幻灯片编号 | `PATCH /slides/:id {deck.autoPlay,showSlideNumbers}` | 🧩 | slides.test、UI E2E |
| 幻灯片评论图片附件 | `POST .../comments`（`attachments`） | `slides_comment` | slides.test |
| 元素锁定（编辑保护） | 元素 `locked` | `slides_update_element` | slides.test、UI E2E |
| 动画「同时/之后」编排 | 动画 `startMode`（PPTX 绝对时间往返） | `slides_set_animation` | slides.test |
| 自定义版式（≤20，基于内置） | `customLayouts` + `POST/PATCH/DELETE /layouts` | `slides_manage_layout` | slides.test、UI E2E |
| 打印主题（彩色/灰阶/深色） | `printTheme`（打印/HTML 导出） | `slides_export` | slides.test |
| 放映/演讲者无障碍（ARIA/焦点/live/快捷键） | 🧩 前端 | 🧩 | slides.test |
| 录制剪辑（起止/预览/重新导出） | 🧩 前端 | 🧩 | slides.test |
| 元素超链接（跳页/URL，放映/HTML/PPTX） | 元素 `link` | `slides_update_element`/`slides_add_elements` | slides.test |
| 主题切换 / 画布尺寸 | `PATCH /:id {theme,size}` | `slides_set_theme` / `slides_update_slide`（size 走 PATCH） | slides.test、UI E2E |
| 演讲者备注 | `PATCH .../slides/:sid {notes}` | `slides_set_notes` | slides.test、agent-workflow、UI E2E |
| 替换文本 | `POST /:id/replace-text` | `slides_replace_text` | slides.test |
| 导出 PPTX / HTML（含备注视图与切换动画） | `GET /:id/export?format=pptx\|html` | `slides_export` | slides.test、UI E2E |
| 复制整稿 / 回收站 / 恢复 / 彻底删除 | 同文档模式 | `slides_duplicate`、`slides_trash`、`slides_restore`、`slides_delete` | slides.test |
| 画布拖拽 / 缩放 / 旋转 / 对齐吸附 / 快捷键 | 🧩 | 等价语义由 `slides_update_element` 覆盖 | UI E2E |
| 放映模式 | 🧩 前端全屏 | 🚫（无投影服务端语义） | UI E2E |
| 打印 / 讲义视图 / 另存为 PDF | 🧩 `window.print()` + 打印层（含备注开关） | 🧩 | UI E2E |
| PPTX 内切换动画写入文件 | 🚫 pptxgenjs 不支持写 transition（HTML 支持） | 🚫 | slides.test、文档说明 |
| 图表/SmartArt 导入、动画导入、表格导入 | 🚫 返回 warnings | 🚫 | slides.test（warnings） |

## 4. 工具数量与预算（Batch 16 / v0.32.0 实测）

| 插件 | 工具数 | spec 字符 | 预算 |
|---|---|---|---|
| `office_docs` | 30 | 19,224 | ≤23,000 |
| `office_sheets` | 43 | 27,593 | ≤34,400 |
| `office_slides` | 27 | 16,619 | ≤26,600 |
| `office_core` | 7 | 2,527 | — |
| **合计** | **107** | **65,963** | ≤68,000（foundation 守护） |

内置插件总数 50，工具总数 203（107 个办公工具）；所有工具名全局唯一，预算护栏随新能力上调。

本批共享层只给 `office_core` 增加 `office_trash` 一个工具：**6 → 7**，办公工具从 v0.25.0 的
103 → 104（套件共享工具基线）；同批文档 / 表格 / 演示各自新增的能力计入上表合计，因此当前
办公工具为 105。foundation 的 64,000 字符办公 spec 预算保持不变，实测 60,953（余量 3,047）。

Batch 16 / v0.31.0 是**纯前端无障碍批次**：只新增 `web/src/apps/office/office-a11y.ts`
（焦点陷阱 / 快捷键分组 / 键帽格式化纯函数与共享 dialog hook）、改造套件外壳与回收站确认弹层的
ARIA / 键盘行为；**不新增 Agent 工具、不新增 HTTP 端点、不新增 npm 依赖**，因此工具数量与
spec 预算与上表完全一致。

## 5. 测试映射

| 层 | 文件 | 覆盖 |
|---|---|---|
| 基础/插件 | `tests/office-foundation.test.ts` | 应用注册、工具唯一性、capabilities、文件夹、跨应用搜索、spec 预算、每用户 DB |
| 文档 | `tests/office-docs.test.ts` | 模型/Markdown 颜色/TOC/表格合并/评论线程/上传安全/服务/全 HTTP/导出/27 工具链路 |
| 表格 | `tests/office-sheets.test.ts` | 区域/公式 80+ 断言/引用平移/条件格式/验证/备注/筛选/打印装配/导出 XLSX/全 HTTP/30 工具 |
| 演示 | `tests/office-slides.test.ts` | 模型/版式/主题/画布/组合/PPTX 导入解析/导出/打印装配/全 HTTP/23 工具 |
| 补全工具 | `tests/office-tools-extra.test.ts` | 删除评论 / 导入表格 / 复制页 |
| 跨应用回收站 | `tests/office-trash.test.ts` | 合并列表/计数/排序/分页/应用过滤、批量恢复与彻底删除（含部分失败与活跃内容保护）、用户隔离、`office_trash` 工具链路、前端纯函数、套件装配、UTF-8 |
| 外壳无障碍 | `tests/office-shell-a11y.test.ts` | `getFocusable`/`nextFocusIndex`/`trapFocus`/`shouldIgnoreShortcutTarget`/`formatShortcutKey`/`shortcutGroupsFor` 纯函数矩阵、快捷键总览与 skip link / aria-live / tab ARIA 静态装配、确认弹层取消优先、UTF-8 |
| 工作台桥 | `tests/office-workbench-bridge.test.ts` | Markdown/CSV/XLSX 导入、路径穿越、工具链路 |
| Agent 工作流 | `tests/office-agent-workflow.test.ts` | 文档→表格→演示→导出全链路、错误可读性 |
| 性能 | `tests/office-perf.test.ts` | 400 块文档、600 单元格表格、50 页演示的读写/导出预算 |
| 协作评估 | `COLLABORATION.md` | 实时协作可行性、并发写入风险与演进路线 |
| Agent 编排 | `AGENT-PLAYBOOK.md` | 多步任务标准编排、参数样例、失败恢复 |
| UI E2E | `tests/office-ui.e2e.mjs` | 三应用创建/编辑/保存/深链/导出、TOC、评论、打印、条件格式/验证/筛选、公式粘贴重写、PPTX 导入、工作台导入弹窗、主题 |

## 6. 维护约定

1. 新增 UI 能力时，同步补一行到本矩阵，并确认已有一个 Agent 工具能等价完成；若确实只属于
   手势/视图（如拖拽、放映），在矩阵中标 🧩 并说明等价工具路径。
2. 新增 Agent 工具必须：完整 JSON Schema、中文 description ≤90 字、risk 正确、写操作返回可继续
   操作的关键信息，并补进对应测试的工具链路。
3. 任何预算超限（每个 app 的 spec 字符数、office 总预算）都会让 foundation / 应用测试失败；
   优先合并/精简描述，而不是放宽阈值。
