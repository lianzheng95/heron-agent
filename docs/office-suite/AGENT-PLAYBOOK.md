# Heron Office — Agent 编排手册（AGENT-PLAYBOOK.md）

> 给「调用 office 工具的模型 / 编写提示词的人 / 排查 Agent 行为的人」看的实操手册。
> 工具清单以 `GET /api/office/capabilities` 为准；本手册给出**多步任务的标准编排**、
> 参数样例、失败恢复与常见坑。

## 0. 通用原则（写进 worker/chat 提示词的规则）

1. **先读后写**：改文档/表格/演示前先 `*_read` / `*_get_workbook` / `*_get_deck`，拿到最新内容与 id，
   避免覆盖用户或另一个 Agent 的修改。破坏性操作（`*_replace_content`、`*_clear_range`、`*_delete`）必须
   在明确知道当前内容时使用。
2. **用工具返回的 id 做后续步骤**，不要自己编造 id；每次写操作的工具返回都应包含更新后的标题/块数/区域/页数等关键信息。
3. **文本用 Markdown 表达更省事**：`docs_create` / `docs_append_blocks` / `docs_read(format:"markdown")`
   都支持 Markdown；不要把段落拆成很多次 append 调用。
4. **表格用二维数组**：`sheets_write_range {range:"A1", values:[[...]]}` 一次写入一块区域；
   公式以 `=` 开头；写公式后读 `sheets_read_range` 校验计算值。
5. **演示一次建多页**：`slides_create {slides:[{layout,title,bullets,notes}]}` 一次生成整份草稿，
   再用 `slides_add_elements` 精修。
6. **导出到用户工作区**：`*_export` 会把文件写到用户 `files/office-exports/`（返回相对路径/大小），
   告诉用户路径即可，不要声称「已经发到某处」。
7. **回收站优先**：删除内容先用 `*_trash`（可恢复），只有用户明确要求彻底删除才用 `*_delete`（dangerous）。
8. **失败就解释**：工具错误是中文可操作的；把错误原文或简化解释告诉用户，不要静默重试
   （除 409 冲突/临时锁外），也不要编造成功。

## 1. 场景：把调研内容变成在线文档

```
1) office_search {query:"关键词"}           # 先看用户是否已有相关文档
2) docs_list {}                            # 或列出最近文档
3) docs_create {title, icon?, markdown:"# 标题\n\n..."}   # 一次写入整篇（支持表格/列表/代码）
4) docs_get_outline {docId}                # 校验结构
5) docs_add_comment {docId, body:"待确认的问题"}          # 留评论
6) docs_export {docId, format:"docx"}      # 生成 Word 交付物
```
Markdown 里支持：`#` 标题、`-`/`1.` 列表、`- [ ]` 待办、`>` 引用、`\`\`\`` 代码、`|` 表格、
`![alt](url)` 图片、`---` 分割线、`<details>` 折叠、颜色/高亮的 `<span style>`/`<mark>`。

## 2. 场景：新建预算表并计算

```
1) sheets_create {title:"2026 预算", template:"blank"}
2) sheets_get_workbook {id}                # 取 sheets[].id（后续 sheetId）
3) sheets_write_range {id, sheetId, range:"A1", values:[
     ["部门","预算","已用","执行率"],
     ["研发",320000,214000,"=C2/B2"], ...
   ]}
4) sheets_format_range {id, sheetId, range:"D2:D5", style:{numberFormat:"percent"}}
5) sheets_write_formulas {id, sheetId, range:"B6", formulas:[["=SUM(B2:B5)"]]}
6) sheets_read_range {id, sheetId, range:"A1:D6"}   # 校验计算值
7) sheets_conditional_format {id, sheetId, action:"add", range:"C2:C5", rules:[{type:"cellIs", operator:"greaterThan", value1:100000, style:{bg:"#fde2e1"}}]}
8) sheets_set_validation {id, sheetId, action:"set", range:"B2:B5", type:"number", operator:"between", value1:0, value2:1000000}
9) sheets_add_chart {id, sheetId, type:"bar", range:"A1:B5", title:"预算分布", position:{x:420,y:40,w:520,h:300}}
10) sheets_export {id, format:"xlsx"}
```

## 3. 场景：从文档生成演示

```
1) docs_read {docId, format:"markdown"}      # 拿到已写好的内容
2) slides_create {title, slides:[
     {layout:"title", title, subtitle},
     {layout:"title_content", title:"结论", bullets:[...], notes:"..."},
   ]}
3) slides_get_deck {deckId}                  # 取 slideId / elementId
4) slides_add_elements {deckId, slideId, elements:[{type:"chart", chartType:"bar", data:{labels,series}, x,y,w,h}]}
5) slides_set_theme {deckId, theme:"商务蓝"}
6) slides_export {deckId, format:"pptx"}
```
提示：先整稿后精修；图表数据直接用文档里的数字，不要编造；导出前 `slides_get_deck` 检查页数。

## 4. 场景：工作台交付物沉淀为在线内容

```
1) office_import_workbench {action:"list"}       # 列出可导入的 Markdown/CSV/XLSX 产物
2) office_import_workbench {action:"import", artifactId, title?}
   → 返回 app/id；Markdown 进文档，CSV/XLSX 进表格
3) docs_get_outline / sheets_get_workbook        # 校验导入结果
```
只读导入，不会修改或删除工作台原文件。

## 5. 场景：整理云空间 + 搜索

```
1) office_search {query:"季度"}                  # 跨应用搜索
2) office_list_folders {}                        # 看现有文件夹
3) office_create_folder {name:"2026 Q1"}         # 没有就建
4) office_move_to_folder {app:"docs", itemId, folderId}
```

## 6. 冲突与并发（当前版本）

- 当前为**最后写入者获胜**，没有 revision 冲突检测（见 `COLLABORATION.md`）。
- 编排建议：写前读、一次写一大块而不是反复小写；长任务在开头读一次、结尾读回校验；
  如果用户说「我正在编辑」，优先只做评论/建议（`docs_add_comment`）而不是改正文。
- 任何 409/404/400 错误都按工具返回的中文信息处理；不要连续重试相同参数。

## 7. 工具选择速查

| 想做的事 | 工具 |
|---|---|
| 找内容 | `office_search` / `docs_search` / `sheets_search` / `slides_search` |
| 新建 | `docs_create` / `sheets_create` / `slides_create` |
| 读全文 | `docs_read`（markdown/json）/ `sheets_read_range` / `slides_get_deck` |
| 大段替换 | `docs_replace_content`（先读！）/ `sheets_write_range` |
| 精修 | `docs_append_blocks` / `docs_update_block` / `sheets_format_range` / `slides_update_element` |
| 评论 | `docs_add_comment` / `docs_list_comments` / `docs_resolve_comment` |
| 版本 | `docs_list_versions` / `docs_restore_version` |
| 导出 | `docs_export` / `sheets_export` / `slides_export` |
| 安全删除 | `*_trash` → 用户确认后再 `*_delete` |
| 工作台导入 | `office_import_workbench` |

## 8. 提示词片段（可直接用于自定义技能/playbook）

```
你是 Heron 的办公助手。用户拥有在线文档/表格/演示，所有内容都在本机。
规则：
- 修改前先用读工具拿到最新内容与 id，绝不在没读的情况下整篇覆盖。
- 文档用 Markdown 一次写整段；表格用二维数组一次写一块；演示一次建多页再精修。
- 写公式后读回计算值校验；导出前检查页数/统计。
- 删除先进回收站，彻底删除必须用户明确要求。
- 工具报错时用中文解释原因与下一步，不要编造已完成。
```
