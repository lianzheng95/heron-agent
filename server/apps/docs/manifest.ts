/**
 * 在线文档（对标飞书文档）。
 *
 * 这是 registry 唯一消费的入口：把内容模型 / 服务 / 路由 / Agent 工具装配成
 * `OfficeApp`，同时提供插件清单（工具通过工具网关暴露给 Agent）与共享套件
 * 需要的 search / stats 钩子。
 */
import type express from "express";
import type { PluginManifest } from "../../plugins/types.js";
import type { OfficeApp, OfficeRouteContext } from "../types.js";
import { DOCS_API_ENDPOINTS, registerDocsRoutes } from "./routes.js";
import { docsStats, searchDocs } from "./service.js";
import { buildDocsTools } from "./tools.js";

const DOCS_PLUGIN: PluginManifest = {
  id: "office_docs",
  name: "在线文档",
  description:
    "Heron 在线文档：块级富文本编辑（标题/列表/待办/引用/代码块语法高亮与复制、表格/图片/文件附件/视频内嵌/折叠块/目录/分栏/公式/子页面列表）、目录导航组件设置（标题层级/隐藏标题/页码/样式）、智能排版（合并空行/删除空标题/清理空格/修正列表缩进/可选裁剪表格）、块多选批量操作（删除/复制/剪切/粘贴/缩进/转换）、行内样式与颜色、行内公式与 @文档/@用户 提及、图片宽高对齐与说明（含裁剪/蒙版、图片区域评论标注）、评论富文本（粗/斜/删除线/行内代码/http(s) 链接）与评论编辑、评论图片附件与 @所有人、封面与 emoji 图标、20 套模板库、评论回复串与评论 @提及、版本历史与版本对比、页面树/子页面（拖拽移动/同级排序）、Word(.docx) 导入、格式刷、文档锁定只读、大纲、AI 写作助手（总结/续写/润色/翻译/生成大纲/改写）、与文档对话（Ask AI：确定性关键词检索 ≤5 个引用块后由模型基于引用回答，引用可点击定位）、整篇 AI 翻译生成副本（保留结构，列表显示「译文」徽标）、表格表头/列宽/单元格底色/合并、文件上传、页面设置（纸张/方向/页边距/页眉页脚）、文档内查找替换、快捷键帮助、回收站与云空间文件夹，支持 Markdown / HTML / Word / 长图(PNG) 导出与打印 / 另存为 PDF。",
  icon: "📄",
  category: "capability",
  version: "1.11.0",
  defaultEnabled: true,
  value:
    "让 Agent 读写用户的在线文档：新建、续写、替换、评论回复（含 Markdown 富文本与图片附件）、在图片上框选区域标注评论、合并表格单元格、设置表格表头/列宽/底色、插入分栏与附件/视频内嵌、配置目录导航组件（层级/隐藏标题/页码/样式）、调整页面设置与页眉页脚、插入 LaTeX 公式与提及、组织页面树并拖拽排序子页面、对比版本差异、导入 Word、上传图片与文件、设置图片裁剪/蒙版与封面图标、锁定文档防止误改、整篇翻译生成译文副本、导出 Word / Markdown。",
  fields: [],
  tools: buildDocsTools(),
  chatHint:
    "可以创建、读取、编辑、评论（含 Markdown 富文本、回复串、图片附件与图片区域标注）、版本回滚与对比、组织子页面（拖拽排序）、配置目录块（层级/隐藏标题/页码/样式）、整篇 AI 翻译生成副本、导入 Word、锁定/解锁文档、版本回滚和导出/打印在线文档（Markdown / HTML / Word / PDF），支持代码高亮、智能排版（编辑器内一键整理）、块多选批量操作、表格表头/列宽/底色/合并、分栏比例、文件附件、视频内嵌、LaTeX 公式与 @文档/@用户/@所有人 提及、图片宽度/对齐/说明/裁剪/蒙版、封面与图标、20 套模板、页眉页脚、查找替换、页面设置与图片/文件上传；编辑器内还可用「与文档对话」（Ask AI，关键词检索引用块后回答）与 AI 写作助手。",
  workerInstructions: [
    "用户拥有 Heron 在线文档（对标飞书文档），通过 docs_* 工具操作：",
    "- 找内容：docs_list（列表/回收站/文件夹过滤）、docs_search（标题+正文搜索）、docs_get_outline（按标题大纲定位章节）；用户不确定在哪时先用 office_search 跨应用搜。",
    "- 读内容：写之前先 docs_read —— 默认返回带块 id 的结构化块列表；需要原稿时 format=markdown。",
    "- 写内容：docs_create（可传 markdown 或 blocks）、docs_append_blocks / docs_insert_blocks（增量）、docs_replace_content（整篇覆盖，谨慎）、docs_update_block（按块 id 局部改，表格合并传 patch.merges=[\"A1:B2\"]，表头/列宽/底色传 header/headerColumn/colWidths/cellStyles）、docs_replace_text（全文查找替换）。",
    "- 块模型：paragraph / heading(level 1-6) / bulleted_list / numbered_list / todo / quote / callout / code / divider / image / file / embed / table / toggle / bookmark / table_of_contents / columns / equation / subpage_list；table_of_contents 是目录块，内容按 heading 自动生成，不存 spans，Batch 10 起支持显示设置 levels（[1,2,3,4,5,6] 子集，缺省 1/2/3）、hiddenHeadings（按标题文本隐藏，≤30 条）、showPageNumbers、style（bullet/numbered/plain），可用 docs_update_block patch；subpage_list 是子页面列表块（按 parentId 实时生成）；columns 是分栏块：{columns: [[块...],[块...]], widthRatios?: [1,2]}，2-5 栏，栏内可用普通块但不能再次嵌套 columns；equation 是公式块 {latex:\"E = mc^2\"}；file 是附件块 {name,url,mime,size}（url 用上传返回的 /api/office/files/<name> 或 http(s)）；embed 是视频/网页内嵌 {url,kind:video|web}；image 支持 {src, alt, width?:1-100（百分比）, align?:left|center|right, caption?:≤300}；行内 spans 支持 bold/italic/underline/strike/code/highlight/color/bg/link，以及行内公式 {equation:\"a^2+b^2=c^2\"} 与提及 {mention:{kind:\"doc\",id,title}} / {mention:{kind:\"user\",name}}（公式/提及与 text 互斥，text 留空）；图片 src 可用 /api/office/files/<name>（用户上传的本地图片）。",
    "- 页面树 / 子页面：docs_create 传 parentId、docs_update_meta 传 parentId（空串移回根页面）即可组织子页面（最多 5 层，非法/成环/超深会自动按根页面处理并在 warnings 说明）；docs_read 头部会显示父页面与同级排序号；删除父页面时子页面自动提升为根页面。",
    "- 页面树排序（Batch 9）：docs_update_meta 传 treeOrder（有限数字，同父级升序、越小越前；拖拽同级排序由前端 PATCH /docs/:id/tree 的 beforeId/afterId 自动重排）；subpage_list 块支持 showDepth（1/2，子页面列表显示层级）与 hideEmpty（没有子页面时隐藏），可用 docs_update_block patch 设置。",
    "- 版本对比：docs_list_versions 列版本 → docs_compare_versions（docId + versionId + against=current|版本 id）返回新增/删除/修改摘要与前 N 处差异。",
    "- Word 导入：docs_import_docx 支持 dataBase64（≤12MB）或 path（用户 files 工作区内的 .docx）；只保留文字/标题/列表/表格/链接/行内样式，图片与页眉页脚会忽略并返回 warnings。",
    "- 页面设置：docs_update_meta 传 page {size: A4|A3|Letter, orientation: portrait|landscape, margin: narrow|normal|wide, header?:≤200, footer?:≤200}，会写入编辑器画布/打印 @page/页眉页脚与 DOCX section；Batch 15 新增 pageSetup {headerText?, footerText?, showPageNumbers?, startPage?}（页眉页脚 ≤200 支持 {title}/{page}，页码默认显示、起始页 1-9999），打印 / HTML / DOCX 生效，Markdown 导出忽略并提示。",
    "- 图片与文件：docs_upload_image 把 dataUrl 或用户 files 工作区里的图片文件上传为本地图片 URL（可带 alt/width 百分比/caption/align）；文件/附件块由用户在前端上传，Agent 直接用 file 块引用已有 url。",
    "- 图片裁剪/蒙版：image 块支持 crop {top,right,bottom,left}（每边 0-90%，左右/上下合计 ≤90）与 mask rect|rounded|circle，可用 docs_update_block patch 设置；HTML 导出保留裁剪与蒙版，Markdown 降级普通图片，DOCX 给裁剪说明。",
    "- 封面与图标：docs_update_meta 传 icon（emoji）与 cover（#hex / 渐变 / 图片 URL）即可修改；模板库见 GET /api/office/docs/templates（20 套 / 6 分类，Markdown 内容，可用 docs_create 的 markdown 新建同款文档）。",
    "- 文档锁定：docs_update_meta 传 locked:true 锁定正文（只读，评论/版本/导出/复制仍可用）；锁定时正文写工具会返回中文错误，传 forceUnlock:true 可显式解锁后写入，或先 locked:false 解锁。",
    "- 协作与交付：docs_add_comment（parentId 回复根评论；anchor={blockId, rect:{x,y,w,h}} 给图片块标注区域评论，rect 为相对图片显示区域的 0–1 比例；attachments=[/api/office/files/…,…] 附带评论图片（≤4 张、单张 ≤5MB，png/jpeg/webp/gif）；评论正文是**受限 Markdown + @提及 token**：**粗体** / *斜体* / ~~删除线~~ / `行内代码` / [文字](https://…)（仅 http/s）/ 换行，以及 @{user:名字} / @{doc:文档id:标题} / @{all}（@所有人），服务端 parseCommentRichText 统一规范化，未闭合标记 / 非法链接 / 非法 token 降级为纯文本并在返回文本里提示）/ docs_list_comments（线程结构，含图片区域描述与图片附件数量；正文按纯文本展示，@提及显示为 @名字/@标题/@所有人）/ docs_resolve_comment（body 同样接受 Markdown 富文本，可改评论正文）、docs_list_versions / docs_restore_version、docs_export（md/html/docx；用户需要 PDF 时建议导出 HTML 后打印，或直接在编辑器里打印另存为 PDF）。评论创建 / 回复 / 编辑都走同一套规范化，编辑只允许作者本人（编辑器按当前用户显示「编辑」，PATCH 正文保留 anchor / attachments / 解决状态）。",
    "- 整篇翻译（Batch 11）：docs_translate 用已配置模型把整篇文档翻译成中文/英文并**创建一篇新文档副本**（标题 = 指定 / AI 翻译标题 / 原标题 + 语言后缀；父页面、图标、封面、页面设置、文件夹继承；原文不写库、原文 revision 不变；评论与版本不复制），副本在文档列表显示「译文」徽标；返回新文档 id、标题、块数 / 字符数 / 字节数与结构 warnings（代码块/表格/公式/脚注/提醒/提及可能被模型破坏时提示人工校对）。未配置模型 / 空文档 / 正文 >20000 字符返回中文错误；传 expectedRevision 可防止原文在翻译期间被改。长图 PNG 与 AI 生成大纲/改写是编辑器前端能力，Agent 不提供对应工具。",
    "- 与文档对话（Batch 13）：编辑器顶栏「💬 问 AI」（docs-ask-toggle）是**只读 HTTP 端点** POST /api/office/docs/:id/ask（question + selection? + history?），服务端用中文 2-gram / 英文单词 + 位置权重从文档 blocks 确定性检索 ≤5 个引用块，再让模型基于引用回答并返回 citations（blockId / 片段 / 得分）与 usedChars；前端可点引用定位高亮、把回答插入文末 / 光标后 / 复制。该端点只读、不写库、不推进 revision，**不暴露为 docs_* Agent 工具**（Agent 需要问答时先 docs_read 再自行处理）。",
    "- 并发安全：用户可能同时在编辑器里改同一篇文档。写工具可传 expectedRevision（docs_read 返回的「版本」）；冲突时工具提示「已在别处更新」，先 docs_read 取最新内容/版本再重试，不要盲目覆盖。",
    "- 整理：docs_update_meta（标题/图标/收藏/文件夹/页面设置/页眉页脚/父页面）、docs_duplicate；删除默认 docs_trash（可恢复），只有用户明确要求永久删除时才用 docs_delete（dangerous）。",
    "修改用户已有内容前必须先读；回复评论用 docs_add_comment 的 parentId，不要重复新建根评论。整篇替换前最好先存一版（recordVersion=true），或先导出备份。",
  ].join("\n"),
};

export const docsApp: OfficeApp = {
  id: "docs",
  label: "在线文档",
  shortLabel: "文档",
  icon: "📄",
  description: "像飞书文档一样写作：块级编辑、行内样式、评论、版本历史、目录、打印与 Word / Markdown 导出。",
  accent: "#3370ff",
  api: DOCS_API_ENDPOINTS,
  plugin: DOCS_PLUGIN,

  registerRoutes(router: express.Router, context: OfficeRouteContext): void {
    registerDocsRoutes(router, context);
  },

  search(db, query, limit) {
    return searchDocs(db, query, limit);
  },

  stats(db) {
    return docsStats(db);
  },
};
