# 在线文档（Heron Docs）

> 2026-12-21 开发版的 `docs_export` 支持在 `format=docx` 时指定 `filename`，例如 `底稿.docx`。仅接受文件名。实际副本在用户的 `files/office-exports/` 目录，同名时追加序号，返回实际路径。文件无法保存时工具明确报告失败。仅当调用者同时有 `docs_read` 权限时，交付核验才能读取文件正文。
>
> 30 个工具的定义实测 **19,289** 字符，预算仍为 23,000。下文批次数据记录各版本当时的测量值。

> 对标飞书文档：块级编辑、行内富文本与颜色、评论回复串、版本历史、大纲面板、表格合并、
> 图片本地上传、目录块、分栏块（columns，2–5 栏 + 宽度比例）、页面设置（纸张/方向/页边距）、
> 打印 / 另存为 PDF、回收站与云空间文件夹；**Batch 1** 新增代码块语法高亮 + 复制、
> 文件/附件块、视频/内嵌网页块、表格表头列/列宽/单元格底色、文档内查找替换、快捷键帮助面板，
> 支持 Markdown / HTML / Word（DOCX）导出；**Batch 2** 新增 LaTeX 行内公式 + 公式块
> （KaTeX 0.16.22 渲染）、@文档 / @用户 提及、图片宽度百分比 / 对齐 / 说明文字、页眉页脚
> （{title} / {page} 变量，打印 / HTML / DOCX 三端）；**Batch 3** 新增版本历史对比
> （任意两版本 / 当前正文，块级 + 行内 diff，可从对比视图恢复）、Word（.docx）导入、
> 页面树 / 子页面（`parentId` + `subpage_list` 块 + 首页树视图）、格式刷；
> **Batch 4（v0.19.0）** 新增图片裁剪 / 圆角 / 圆形蒙版与替换增强、封面库（9 个预设 +
> 图片 URL / 上传）与分类 emoji 图标选择器（144 个 / 6 类 + 搜索 + 大小 / 位置）、
> 模板库 8 → **20 套 / 6 分类**（Markdown 内容 + 分类弹窗 + `GET /docs/templates`）、
> 文档锁定只读态（服务端 403 `locked` + `forceUnlock` + 编辑器只读 + 顶栏锁按钮）；
> **Batch 5（v0.20.0）** 新增 **AI 写作助手**（接 Heron 已配置模型：总结要点 /
> 继续写作 / 润色 / 翻译，`POST /docs/:id/ai` 只读不写库，未配置模型返回 400
> `ai_unavailable`）、**脚注**（行内 `footnote` span，正文上标 + 文末自动编号脚注区，
> Markdown `[^n]` / HTML 上标链接 / DOCX 上标 + 文末列表）、**日期提醒**（行内
> `reminder` span 胶囊，过期标红、单击切换完成 / Shift+点击编辑，Markdown `@reminder(...)` 往返）；
> 不新增 Agent 工具（AI 不暴露工具避免重复调用模型，脚注/提醒是块数据），
> 继续以 **29** 个 `docs_*` 工具表达。
> **Batch 6（本轮，v0.21.0）** 新增**图片区域评论标注**：`office_doc_comments` 新增可空
> JSON 列 `anchor_json`（模块内 PRAGMA 检查 + 幂等 `ALTER TABLE ADD COLUMN`），
> `ImageCommentAnchor { blockId, rect: {x,y,w,h} }`（四值都是相对图片**显示区域**的 0–1 比例，
> w/h ≥2%，越界收敛）；图片工具条「框选评论」→ 图片上拖拽框选 → 轻量输入框发表（Esc 取消），
> 图片上按线程顺序渲染 1..n 编号标记（已解决显示 ✓ 置灰）、右上角未解决数量徽标，
> 评论面板显示「图片区域 n」标签 + 缩略矩形并可点击定位（滚动到图片 + 闪烁高亮矩形）；
> `docs_add_comment` 新增可选 `anchor` 参数（Agent 可指出图片问题），**不新增 Agent 工具**
> （仍 **29** 个，spec 预算 17,200 → **17,800**）。
> **Batch 7（本轮，v0.22.0）** 新增**评论 @提及**：评论正文按「纯文本 + 占位 token」存储，
> token 语法 `@{user:名字}` / `@{doc:文档id:标题}`（内部转义空格 / 圆括号 / 反斜杠），
> 服务端纯函数 `parseCommentMentions(body)` 统一规范化（合法 token 重新序列化、非法 token
> 降级为纯文本、正文 ≤ **4000**）；评论面板输入 `@` 弹出菜单（当前本地用户 + 最近文档，
> 复用 docs 列表 API；`data-testid="doc-comment-mention-menu"`），渲染为
> `doc-comment-mention-user` / `doc-comment-mention-doc` 胶囊，@文档 胶囊点击先 flush 保存
> 再在套件内打开目标文档（回复输入框同样支持）；提及**不触发通知**（本地单机无通知中心）。
> 同时新增**导出长图（PNG）**：顶栏导出菜单「导出长图（PNG）」（`docs-export-image`）把当前正文的
> 只读渲染节点序列化为 SVG `foreignObject` → 白色背景 `<canvas>` → PNG 下载（文件名
> `<标题>-长图.png`）；正文高度按 **4000px** 分页，超过一页时连续下载多张
> `<标题>-长图-1.png`…；图片尝试 fetch 转 data URL（跨域 / 读取失败退化为占位符并在完成
> 提示说明），内嵌网页 / 视频不进入长图；导出中显示 loading，纯函数
> `buildLongImageFilename` / `imageExportPlan` / `svgDataUrl` / `buildLongImageSvg` /
> `longImageCss` 可单测（jsdom 不烤图）。
> **Batch 8（本轮，v0.23.0）** 新增**评论图片附件**：`office_doc_comments` 新增可空 JSON 列
> `attachments_json`（模块内 PRAGMA 检查 + 幂等 `ALTER TABLE ADD COLUMN`），评论（含回复）可带
> **≤4 张**图片（单张 **≤5MB**，仅 png/jpeg/webp/gif，字段 `{url, mime, size, name}`；url 只允许
> `/api/office/files/…` 本地上传地址，data URL 先落盘再规范化成本地 URL）；评论输入区「图片」按钮
> （`data-testid="doc-comment-attach"`）多选上传并显示缩略图 / 删除，评论列表显示缩略图
> （`doc-comment-attachment`）并可点击打开大图预览层（`doc-comment-image-viewer`，Esc 关闭）；
> `docs_add_comment` 新增可选 `attachments`（数组 URL）。同时新增**@所有人**（token `@{all}` →
> 「@所有人」胶囊 `doc-comment-mention-all`，输入 `@` 菜单新增 `doc-comment-mention-all-option`）
> 与 **AI 生成大纲 / 改写**：`action=outline` 由整篇正文生成 Markdown 章节大纲（只保留标题行），
> `action=rewrite` 按额外指令改写**≤2000 字**的选中文本（缺选区 / 超长返回 400 `ai_bad_selection`）；
> AI 面板扩为 **6** 个动作按钮（新增 `docs-ai-outline` / `docs-ai-rewrite`，改写需有选区），
> **不新增 Agent 工具**（仍 **29** 个，spec 预算 18,400 → **19,400**）。
> **Batch 9（v0.24.0）** 新增**块多选与批量操作**：非输入态下 **Shift+点击**区间选择、
> **Ctrl/⌘+点击**切换、**Ctrl/⌘+A** 全选（输入框内保留原生全选文字）、**Esc** 取消；多选块高亮
> （`.doc-block.selected` / `data-selected="true"`），底部批量工具条
> （`data-testid="docs-block-selection-bar"`：复制 / 剪切 / 粘贴 / 缩进 ±1 / 转正文 / 转无序列表 /
> 转待办 / 转高亮块 / 删除 / 取消）与快捷键（**Ctrl/⌘+C / X / V、Delete / Backspace、Tab / Shift+Tab**）；
> 内部剪贴板保留结构样式、复制生成全新块 id、剪切保留原 id（粘贴回同一文档 = 原地移动，评论锚点不断链），
> 全部批量操作只做**一次**模型变更（一次撤销快照 + 一次 800ms 自动保存，带 expectedRevision）。
> 同时新增**页面树增强**：`DocContent.treeOrder`（同父级排序号，缺省按更新时间倒序，旧文档无需迁移）、
> 文档首页页面树**拖拽移动 / 同级排序**（落在节点中间 = 成为子页面、上/下边缘 = 前/后插入、拖到根投放区 =
> 移到根页面；防环 / 深度 5 / 非自身子树校验，乐观更新 + 失败回滚，`PATCH /docs/:id/tree`）、
> `subpage_list` 块设置 **`showDepth`（1/2 层）** 与 **`hideEmpty`（无子页面时隐藏）**
> （弹层 `data-testid="doc-subpages-settings"`，HTML 导出遵循设置）；`PATCH /docs/:id` 与
> `docs_update_meta` 支持 `treeOrder`，`docs_update_block` 支持 `showDepth` / `hideEmpty`；
> **不新增 Agent 工具**（仍 **29** 个，spec 预算 19,400 → **20,000**）。
> **Batch 10（本轮，v0.25.0）** 新增**目录导航组件设置**与**文档智能排版**：
> `table_of_contents` 块新增显示设置 `levels?`（[1,2,3,4] 子集，缺省 **[1,2,3]**）、
> `hiddenHeadings?`（按标题文本隐藏，≤**30** 条、单条 ≤**200** 字符）、`showPageNumbers?`
> （HTML / 打印导出显示页码，前端预览显示序号）、`style?`（bullet 缺省 / numbered / plain）；
> 旧目录块无配置 = 原行为，设置随块树**复制 / 移动 / 文档复制**保留，前端预览与 Markdown /
> HTML / DOCX 导出共用 `extractToc` + `filterTocEntries` 过滤（Markdown 降级为链接列表并遵循
> 层级 / 隐藏；DOCX 无法预知分页不写页码；HTML 打印用 CSS `target-counter()` 显示真实页码）。
> 编辑器点击目录块标题或齿轮（`doc-toc-settings-toggle`）打开设置弹层
> `data-testid="doc-toc-settings"`：层级多选 `doc-toc-level-1..4`、隐藏标题列表
> `doc-toc-hidden-option` + 手动添加 `doc-toc-hidden-input` / `doc-toc-hidden-add`、页码
> `doc-toc-page-numbers`、样式 `doc-toc-style-bullet|numbered|plain`、实时预览
> `doc-toc-settings-preview`、恢复默认 `doc-toc-settings-reset`。
> 同时新增**智能排版**（前端确定性纯函数 `planSmartFormat(blocks)`，**不调用模型**）：格式栏
> 「排版」（`data-testid="docs-smart-format"`）打开排版报告 `docs-smart-format-report`（统计
> 空段落 / 空标题 / 空格 / 列表项等 + 变更预览）→「应用排版」`docs-smart-format-apply`
> 做一次本地 transform + 一次内容 PATCH + 一次撤销快照（`docs-smart-format-undo` 撤销），
> 默认不裁剪表格，勾选 `docs-smart-format-trim-tables` 才裁剪表格末尾空行 / 空列；
> **不新增 Agent 工具**（仍 **29** 个，spec 预算 20,000 → **20,800**，实测 **18,204** 字符）。
> **Batch 11（本轮，v0.26.0）** 新增**整篇 AI 翻译生成副本**：`POST /docs/:id/translate`
> （body `{target?:"en"|"zh", title?}`）读取当前正文 Markdown → 已配置模型整篇翻译（保留标题层级 /
> 列表 / 表格 / 代码块 / 链接，公式 / 脚注 / 提醒 / 提及 token 要求原样保留）→ **创建一篇新文档副本**
> （标题 = 显式 `title` > AI 翻译标题 > 原标题 +（英文/中文）；父页面 / 图标 / 封面 / 页面设置 / 文件夹继承；
> 新文档 revision=1，原文不写库、评论与版本不复制），副本 `content.meta.translatedFrom` 记录
> `{sourceDocId, target, translatedAt}`，文档列表按 `meta.translatedFrom` 显示「译文」徽标
> （`doc-translated-badge`）；AI 面板新增「整篇翻译」区块（`data-testid="docs-translate"`，
> 目标语言 `docs-translate-target` / 可选标题 `docs-translate-title` / loading `docs-translate-loading` /
> 错误 `docs-translate-error`），成功后 toast 并直接打开新文档；输入正文 ≤**20,000** 字符、超时 **60s**，
> 未配置模型 400 `ai_unavailable`、空/超长 400 `ai_empty` / `ai_too_long`、失败/超时 502
> `ai_failed` / `ai_timeout`，所有写端点继续支持 `expectedRevision`（原文过期 409）。
> Agent 新增 **1 个**工具 `docs_translate`（共 **30** 个，spec 预算 20,800 → **21,600**，实测 **18,562** 字符）。
> **Batch 12（v0.27.0）** 新增**文档演示模式**：编辑器顶栏「演示」（`data-testid="docs-present"`）
> 先 flush 保存当前文档 → 再进入全屏分页放映（优先 `requestFullscreen`，被浏览器 / Electron
> 拒绝时自动保持固定全屏遮罩，不改数据、不弹错误）。分页 / 缩放 / 键盘 / 自动播放全部是前端
> 纯函数（`web/src/apps/office/docs/present.ts`，Node 可直接单测）：`buildDocSlides` 支持
> **按标题分页**（H1 必分页、可选同时按 H2 分页；超长章节继续按块数 / 估算高度分页）与
> **自动分页**（只按单页最多 **10** 块 / 估算高度 **624px** 切分）；代码块 / 表格 / 图片 / 分栏
> 等大块**不拆分**，超过单页高度时单独成页并按比例缩放；`fitScale` 把 **1280 × 720** 设计页
> 等比缩放到窗口；`presentKeyAction` 映射 → / 空格 / PageDown、← / PageUp、Home / End、Esc、
> F（全屏）、?（帮助浮层）、P（自动播放）；`tickAutoplay` 是纯状态机（间隔 5 / 10 / 20 秒，
> 最后一页停止）。放映用 `StaticBlocks` 只读渲染（无编辑控件 / 评论标记；目录块按**全文档**
> 标题生成；脚注区只显示**当前页**引用到的脚注并重新编号），HUD 显示标题、页码、分页模式、
> 帮助与进度条。**不新增 HTTP 端点 / Agent 工具 / 数据字段**（仍 **30** 个工具，spec 预算
> **21,600**、实测 **18,562** 字符不变），测试 87 → **90** 个。
> **Batch 13（v0.28.0）** 新增**与文档对话（Ask AI）**：`POST /docs/:id/ask`
> （body `{question, selection?, history?: [{role:"user"|"assistant", text}], insert?: false}`）是
> **只读**问答端点——服务端按阅读顺序从当前文档 blocks 提取文本（正文 / 标题 / 列表 / 表格 / 代码 /
> 引用 / 高亮块 / 折叠块 / **分栏栏内块** / **脚注** / **日期提醒** / 图片说明），对问题做
> **中文 2-gram + 英文单词**分词并忽略中英文停用词，再按「关键词命中次数 ×100 + 位置权重（0–20）」
> 确定性检索出 **≤5 个引用块**（每块 **≤800** 字符）拼入提示词，模型**只依据引用内容**回答；
> 返回 `{ok, answer, model, citations:[{blockId,text,score}], usedChars}`（回答清洗去寒暄 / 围栏、
> ≤**20,000** 字符）。限制：问题 **1–2000** 字、文档文本 ≤**20,000** 字符（空 / 超长 400
> `ai_empty` / `ai_too_long`）、多轮历史最近 **6 轮（≤12 条）** 且每条 ≤**4000** 字（拼入提示词
> 总预算 12,000 字符，超出从最早丢弃）、未配置模型 400 `ai_unavailable`、问题非法 400
> `ai_bad_question`、上游失败 / 超时（30s）502 `ai_failed` / `ai_timeout`；**不写库、不推进 revision**
> （`insert` 仅为协议占位，插入由前端走块写入 + expectedRevision）。前端顶栏「💬 问 AI」
> （`data-testid="docs-ask-toggle"`）或 AI 面板「与文档对话」入口（`docs-ai-open-ask`）打开聊天式面板
> （`data-testid="docs-ask"`）：消息气泡 / 输入框（Enter 发送、Shift+Enter 换行、输入法组合不拦截）/
> 发送中 loading / 中文错误 / 清空对话；有选区时自动带入并显示「基于选中内容」标签
> （`docs-ask-selection-tag`，可清除改整篇）；回答下方列出引用块（`docs-ask-citation`：序号 + 片段，
> 点击滚动定位并高亮正文块）；回答可「插入文末 / 插入到光标后 / 复制」（`docs-ask-insert-end` /
> `docs-ask-insert-after` / `docs-ask-copy`），插入走**一次**块 append / 光标后插入（一次撤销快照 +
> 一次 800ms 自动保存，保存带 expectedRevision）并给出 `docs-ask-inserted` 提示。
> **不新增 Agent 工具 / 数据字段**（仍 **30** 个工具，spec 预算 **21,600**、实测 **18,562** 字符不变），
> 只新增 1 个 HTTP 端点，测试 90 → **92** 个。
> **Batch 14（v0.29.0，本轮）** 新增**评论富文本 + 评论编辑**：评论正文从「纯文本 + @提及 token」升级为
> **受限 Markdown 子集**——加粗 `**文字**`、斜体 `*文字*`、删除线 `~~文字~~`、行内代码 `` `文字` ``、
> 链接 `[文字](https://…)`（**仅 http/https**、≤ **2048** 字符）、段落换行，与
> `@{user:名字}` / `@{doc:文档id:标题}` / `@{all}` 提及 token **共存**；支持反斜杠转义（`\*` 等）。
> 服务端纯函数 **`parseCommentRichText(body)`** 返回 `{text, segments, mentions, invalid}`：
> `text` 是规范化后的 Markdown 原文（**存储保持 Markdown**，旧纯文本评论照常解析为单个 text 片段）；
> `segments` 为 `text / bold / italic / strike / code / link / mention` 片段（前端按片段渲染）；
> 长度按**纯文本可见字符** ≤ **4000**（Markdown 标记 / URL 不占可见长度，超长按可见字符截断），
> 原始输入 > **8000** 字符（`MAX_COMMENT_RAW`）直接 400「评论正文过长」；未闭合标记（含跨行）/
> 非法链接 / 非法提及 token 按**纯文本**显示并计入 `invalid`（评论写响应返回中文 `warnings`）；
> 不做深层嵌套（格式内容里的其它标记按字面量保留，提及拆成独立胶囊）。评论创建 / 回复 / 编辑共用
> 同一套规范化：**`PATCH /docs/:id/comments/:commentId {body}`** 可改正文（`expectedRevision` 与其它
> 评论写一致），`GET /comments` 与评论写响应每条评论额外返回 `segments`（旧客户端忽略即可）。
> 前端评论气泡按片段生成 React 节点渲染（`<strong>` / `<em>` / `<s>` / `<code>` /
> `<a target="_blank" rel="noopener noreferrer">` / 提及胶囊 / `<br />`，**不使用 innerHTML**，XSS 安全）；
> 评论输入框新增格式工具条（`doc-comment-format-bar`：B / I / S / 代码 / 链接，**作用于 textarea 选区**，
> 再点一次取消、空选区插入占位并选中）与字数 / 格式统计（`doc-comment-stats`）；**作者 = 当前用户**
> （旧数据缺省作者「我」视为本人）的评论 / 回复显示「编辑」（`doc-comment-edit`）：编辑态
> （`doc-comment-edit-form`）预填已存储的 Markdown 原文，输入框 `doc-comment-edit-input`、保存
> `doc-comment-edit-save`、取消 `doc-comment-edit-cancel`。**不新增 Agent 工具 / HTTP 端点**（仍 **30** 个；
> `docs_add_comment` / `docs_list_comments` 描述补充富文本规则，工具输出把正文按纯文本展示、非法格式
> 回显中文提示），spec 预算 **21,600 → 22,400**、实测 **18,599** 字符，测试 92 → **97** 个。
> **Batch 15（v0.30.0）** 标题层级从 H1–H4 扩到 **H1–H6**（服务端 / 前端规范化、工具 block schema、
> 文档大纲 / 锚点 / TOC 层级过滤、HTML / DOCX / Markdown 导出与打印 H5 / H6 样式全部同步），并新增
> **标题折叠**：编辑器标题块左侧折叠按钮（`data-testid="doc-heading-fold"`，折叠后显示隐藏块数
> `doc-heading-fold-count`），只隐藏「到下一个同级或更高级标题之前、层级更深」的块
> （`headingFoldRange` / `foldVisibleBlocks` 纯函数，同一块列表内生效，根列表 / 折叠块子块 / 分栏栏内各自独立）；
> 折叠状态是**会话级 UI 状态，不写库**，切换文档 / 刷新后重置；被折叠隐藏的块仍参与多选 / 复制 / 剪切 /
> 移动（这些操作基于完整 content 模型，折叠只影响渲染）。新增**页面设置（页眉 / 页脚 / 页码）**：
> `DocContent.pageSetup {headerText?, footerText?, showPageNumbers?, startPage?}`（文本 ≤200 字、支持
> `{title}` / `{page}` 变量；页码默认显示、起始页 1–9999；旧文档回退 `page.header/footer`），编辑器
> 「页面设置」弹层新增页眉 `docs-page-header` / 页脚 `docs-page-footer` / 页码开关 `docs-page-numbers` /
> 起始页 `docs-page-start`，随正文 800ms 自动保存（PATCH 带 expectedRevision）；打印 / HTML 导出用 `@page`
> 页码边距盒 + `@page:first` 起始偏移 + 固定页眉页脚容器，DOCX 写 Header/Footer 文本 + PAGE 页码域 +
> `w:pgNumType` 起始页，Markdown 导出忽略并提示（工具文本 + 下载响应头 `X-Office-Docs-Notice`），长图导出
> 默认不含页眉页脚。**不新增 Agent 工具 / HTTP 端点**（页面设置走既有 `PATCH /docs/:id` 与
> `docs_update_meta.pageSetup`；H1–H6 与折叠是数据 / 前端能力），30 个工具 spec **预算 22,400 保持**、
> 实测 **18,828** 字符；上一轮（Batch 14）共 **97** 个测试，本轮测试 97 → **100** 个。
> **Batch 16（v0.31.0，本轮）** 新增**多段落引用容器**与**阅读态（只读预览）**：
> 块类型 `quote_container`（`children: DocBlock[]` **1–20** 个，仅允许段落 / 无序列表 / 有序列表 /
> 待办 / 代码块，不允许嵌套容器；`style?: "default"|"note"|"warning"|"tip"` 缺省 default 不写回；
> `expanded?` 折叠子块），服务端 `normalizeDocContent` **递归校验**（非空、类型白名单、上限 20、
> 内层容器/标题等拒绝、id 生成），`findBlock` / `walkBlocks` / `blockCount` / `cloneBlockTree` /
> `insertBlockList` / `moveBlockInTree` 全部深入容器（插入 / 移动拒绝把结构块放进容器）；编辑器
> 左侧竖线 + 背景渲染（`.doc-quote-container.style-{default,note,warning,tip}`），容器内回车新增段落、
> 行首 Backspace **拆掉容器保留内容**、拖拽 / 复制 / 折叠、Slash 菜单「引用容器」、块菜单切换 4 种样式；
> 导出 HTML `<blockquote class="quote-container style-…">` 多子块、DOCX 左侧竖线 + 多段 + 语气底色、
> Markdown 每行 `> ` 前缀（样式不保留），目录 / 大纲 / 演示 / 长图 / 整篇翻译降级提示同步。
> 同时新增**阅读态**：顶栏「阅读态」（`data-testid="docs-read-mode"`）切换只读预览——隐藏格式栏 /
> 块控件 / 拖拽手柄 / 评论与版本面板 / 评论输入框 / 保存状态，正文用 `StaticBlocks` 只读渲染
> （评论标记只读展示），保留「返回编辑 / 导出 / 打印 / 演示 / 目录」入口；`Esc` 退出，
> URL `?read=1` 刷新后保持阅读态、返回编辑移除参数；锁定文档显示「只读」徽标
> （`docs-readonly-badge`）与无权限编辑提示（`docs-read-notice`）。阅读态是**纯前端 UI 状态**
> （不写库 / 不发 PATCH / 不新增 HTTP 端点 / Agent 工具 / 数据字段），30 个工具 spec
> **预算 22,400 → 23,000**、实测 **19,224** 字符；上一轮共 **100** 个测试，本轮测试 100 → **104** 个。
> 权威契约见 [API.md](./API.md) §1，实施计划见 [PLAN.md](./PLAN.md)，飞书对标清单见 [FEISHU-PARITY.md](./FEISHU-PARITY.md)。

## 1. 能力概览

| 维度 | 能力 |
|---|---|
| 块类型 | 正文、标题（**1-6 级，Batch 15 从 1-4 扩展，可折叠**）、无序列表、有序列表、待办、引用、**引用容器（quote_container，Batch 16：左侧竖线 + 背景 + 4 种语气）**、高亮块（callout）、**代码块（14 种语言语法高亮 + 复制）**、**公式块（equation，LaTeX + KaTeX 渲染）**、分割线、图片（URL 或本地上传，**宽度百分比/对齐/说明文字**，**裁剪/蒙版**）、**文件/附件块（file）**、**视频/内嵌网页块（embed，沙箱 iframe）**、表格（增删行列、**首行/首列表头**、**列宽拖拽**、**单元格底色/文字色/对齐**、合并单元格）、折叠块（toggle，可嵌套）、书签、目录块（table_of_contents）、分栏块（columns，**2–5 栏 + 宽度比例**） |
| 行内样式 | 加粗、斜体、下划线、删除线、行内代码、高亮、文字颜色、背景色、链接、**行内公式（$…$）**、**@文档 / @用户 提及**、**脚注上标（Batch 5）**、**日期提醒胶囊（Batch 5）** |
| 编辑体验 | 每块独立 contentEditable + 纯模型状态；`/` 斜杠菜单；`#` / `-` / `1.` / `[]` / `>` / ` ``` ` / `---` Markdown 快捷输入（`#`~`######` 对应 H1–H6）；`+` 块类型菜单（含附件、内嵌、目录块、分栏、公式）；**标题块左侧折叠按钮（`doc-heading-fold`，会话级、显示隐藏块数）**；块拖拽排序与上下移动；表格/代码/折叠块子块；分栏内逐块编辑、2/3/4/5 栏切换、比例预设、增删栏；**`@` 提及菜单（文档列表 + 当前用户 + 「提醒」入口）**；**格式栏 Σ 插入行内公式、¹ 插入脚注、✨ AI 写作助手、点击公式/提及/脚注/提醒胶囊交互**；撤销重做；自动保存（800ms 防抖，保存状态可见）；字数统计；**Ctrl/⌘+F 文档内查找替换**；**`?` 快捷键帮助面板**；**Batch 9 块多选（Shift+点击区间 / Ctrl/⌘+点击切换 / Ctrl/⌘+A 全选 / Esc 取消）与批量操作工具条 + 内部剪贴板（Ctrl/⌘+C / X / V、Delete、Tab / Shift+Tab）** |
| 代码块 | 零依赖轻量高亮：typescript/javascript/json/python/bash/sql/html/css/go/rust/java/c/cpp/yaml/markdown/xml（含 `ts`/`py`/`yml`/`md` 等别名）；token 分类关键字/字符串/注释/数字/函数名/符号；HTML 转义安全；顶部工具条语言下拉 + 复制按钮；深浅主题配色；编辑器用「透明 textarea + 高亮 pre」叠加实现可编辑高亮；HTML 导出输出内联样式 span（`var(--hl-*, fallback)`，单文件离线也有颜色）；Markdown 保留 ```` ```lang ````；DOCX 纯文本 |
| 文件 / 附件 | 块字段 `{name, url, mime, size}`；上传 `POST /api/office/uploads/file`（JSON data URL，pdf/docx/xlsx/pptx/zip/txt/csv/md/png/jpg，≤20MB，文件名安全、magic 宽松校验、拒绝可执行/HTML）；落盘 `<user>/files/office-uploads/`；编辑器支持图片内联预览、文本文件预览、其它下载；导出 Markdown `[name](url)`、HTML 卡片链接、DOCX 可读替代文本 + 链接 |
| 视频 / 内嵌网页 | 块字段 `{url, title?, kind:"video"\|"web"}`；URL 仅允许 http(s)（拒绝 `javascript:`/`data:`/`file:`、超 2000 字符、协议相对地址）；编辑器 16:9 沙箱 iframe（`sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"`）；B 站/YouTube/优酷等视频页或任意可嵌入网页直接粘贴 URL；HTML 导出 iframe、Markdown 链接、DOCX 链接提示 |
| 查找替换 | Ctrl/⌘+F 打开查找条（`data-testid="docs-find"`）：不区分大小写，命中高亮层（DOM Range 矩形，不改写正文模型）、当前命中滚动 + 选区定位、上一个/下一个、替换当前/全部替换；覆盖行内文本（**跨 span 保留样式**）、代码块、表格单元格、图片说明、附件名、内嵌标题、书签、折叠块与分栏内块；替换后走自动保存（服务端另有 `POST /replace-text` 供 Agent 使用） |
| 快捷键帮助 | 顶栏 ⌨ 或正文中按 `?` 打开（`data-testid="docs-shortcuts"`）；按「基础编辑 / 行内样式 / 查找、保存与面板 / 块操作 / Markdown 快捷输入」分组列出全部已实现快捷键（Enter、Shift+Enter、Backspace、Tab、方向键、Ctrl/⌘+Z / Shift+Z / Y、Ctrl/⌘+B/I/U、Ctrl/⌘+Shift+H、Ctrl/⌘+F、Ctrl/⌘+S、Esc、`/`、`?` 等） |
| 大纲 | 从 heading 块（H1–H6）提取层级大纲（**含分栏/折叠块内标题**），右侧面板点击滚动定位，滚动时高亮当前章节，无标题显示空态；目录块不会被算进大纲 |
| 标题折叠（Batch 15） | 标题块左侧按钮（`data-testid="doc-heading-fold"`，`aria-expanded` / `data-collapsed` / `data-fold-count`）折叠「其下所有层级更深的块，直到下一个同级或更高级标题」，折叠后按钮显示隐藏块数 `doc-heading-fold-count`；折叠范围纯函数 `headingFoldRange(blocks, index)`（返回 end / count / hiddenIds）与折叠感知渲染 `foldVisibleBlocks(blocks, foldedIds)` 在同一块列表内生效（根列表 / 折叠块子块 / 分栏栏内各自独立），被隐藏块**不进入渲染但仍在 content 模型里**，因此多选 / 复制 / 剪切 / 移动 / 导出全部包含它们；折叠状态是**会话级 UI 状态（不写库、不发 PATCH）**，切换文档 / 刷新重置；打印 / 只读渲染不显示折叠按钮；按钮是原生 `button`，键盘 Enter / 空格可折叠 / 展开 |
| 块多选与批量操作（Batch 9） | 非输入态下 **Shift+点击** 按阅读顺序区间选择（含折叠子块 / 分栏栏内块）、**Ctrl/⌘+点击** 切换、**Ctrl/⌘+A** 全选、**Esc / 普通点击** 取消；多选块高亮 `.doc-block.selected` + `data-selected="true"`；底部工具条 `data-testid="docs-block-selection-bar"`（复制 / 剪切 / 粘贴 / 缩进 ±1 / 转正文 / 转无序列表 / 转待办 / 转高亮块 / 删除 / 取消，`docs-block-selection-*`），快捷键 **Ctrl/⌘+C / X / V、Delete / Backspace、Tab / Shift+Tab**；内部剪贴板保存块树深拷贝：复制生成全新 id、剪切保留原 id（粘贴回同一文档 = 原地移动，评论 / 提及等按块 id 记锚点的数据不断链），连续粘贴自动重编号；缩进 0–8、只作用于段落 / 列表 / 待办 / 引用 / 高亮块，转换只作用于有文字的块（图片 / 表格 / 分栏等结构块保持原样）；所有批量操作只做 **一次** `mutateContent`（一次撤销快照 + 一次自动保存），输入框内 Ctrl+A/C/V 保留原生行为 |
| 目录导航组件（Batch 10） | `table_of_contents` 块从当前文档 heading 实时生成「本文目录」（层级缩进、重复标题 anchor 去重）；点击条目滚动到对应标题；空文档显示提示；**显示设置**：`levels`（**[1,2,3,4,5,6] 子集**，缺省 [1,2,3]）、`hiddenHeadings`（按标题文本隐藏，≤30 条 / 单条 ≤200；未知文本忽略）、`showPageNumbers`（HTML / 打印导出显示页码，前端预览显示序号）、`style`（bullet 项目符号缺省 / numbered 数字编号 / plain 无符号）；旧块无配置 = 原行为；前端预览、Markdown（降级链接列表）、HTML（`<nav class="toc">` + 打印 `target-counter()` 页码）、DOCX（普通段落列表，无页码）四端过滤一致；块树复制 / 移动 / 文档复制保留配置 |
| 智能排版（Batch 10） | 格式栏「排版」（`data-testid="docs-smart-format"`）对当前文档做确定性整理（**不调用模型**）：连续空段落合并为 1、文首 / 文末空段落移除、删除无文本标题、标题 / 段落 / 列表 / 引用 / 高亮块首尾空白清理、全角空格折叠、列表缩进 0–8 且相邻跳跃 >1 收敛到上一项 +1、删除空引用 / 空高亮块；可选裁剪表格末尾空行 / 空列（默认关闭）；折叠块子块与分栏栏内块递归处理、清空的分栏补空段落占位；先打开排版报告 `docs-smart-format-report` 预览统计与变更，「应用排版」只做一次本地 transform + 一次内容 PATCH（带 expectedRevision）+ 一次撤销快照，可 `docs-smart-format-undo` 撤销；纯函数 `planSmartFormat(blocks)` 幂等（应用两次第二次无变化）且不修改入参 |
| 演示模式（Batch 12） | 顶栏「演示」（`data-testid="docs-present"`）**先 flush 保存**当前文档，再进入全屏分页放映：优先 `requestFullscreen()`，被浏览器 / Electron 拒绝时保持固定全屏遮罩（Esc / ✕ 退出，不改正文、不发新请求）；页面按 **1280 × 720** 设计尺寸渲染，`fitScale` 按可用宽高计算 `transform: scale` 居中适配。分页纯函数 `buildDocSlides(content, options)`：**按标题分页**（H1 必分页、`docs-present-split-h2` 可选 H2 也分页，超长章节继续按块数 / 估算高度分页、子页沿用章节标题）与**自动分页**（`docs-present-mode-heading` / `docs-present-mode-auto` 切换，只按单页最多 **10** 块 / 估算高度 **624px**）；代码块 / 表格 / 图片 / 分栏 / 文件 / 内嵌等大块**不拆分**，单块超过单页高度时单独成页并按 `presentContentScale`（≥30%）等比缩放。放映用 `StaticBlocks` 只读渲染（无编辑控件、不传评论标记；目录块按**全文档**标题动态生成；脚注区只显示**当前页**引用到的脚注并 1..n 重新编号）；HUD 显示文档 / 章节标题、页码（`docs-present-counter`）、分页模式、进度条（`docs-present-progress`）与帮助按钮；快捷键 **→ / 空格 / PageDown** 下一页、**← / PageUp** 上一页、**Home / End** 首尾、**Esc** 先关帮助再退出、**F** 全屏切换、**?** 帮助浮层（`docs-present-help-panel`）、**P** 自动播放开关；自动播放默认关闭，间隔可选 **5 / 10 / 20 秒**（动作条 `docs-present-autoplay-toggle` / `docs-present-autoplay-interval`），最后一页自动停止；**不新增 HTTP 端点 / Agent 工具 / 字段**（纯前端只读放映） |
| 分栏块 | **2–5 栏**并排布局；每栏可放正文/标题/列表/待办/引用/代码/图片/文件/表格/折叠块等任意普通块（不允许再嵌套分栏）；栏数切换、比例预设（等宽 / 1:2 / 2:1 / 1:1:2，`widthRatios` 归一化总和 100）、`+ 新增列` / `− 删除列`；HTML 用 flex + 每栏 `flex-grow`、DOCX 用无边框表格（单元格百分比宽度）导出，Markdown 按栏分段 |
| 引用容器（Batch 16） | 块类型 `quote_container`：`children` **1–20** 个（仅段落 / 无序列表 / 有序列表 / 待办 / 代码块，不允许嵌套容器），`style` default / note / warning / tip（缺省 default 不写回），`expanded` 折叠子块；渲染为左侧竖线 + 背景（`.doc-quote-container`，`data-testid="doc-quote-container"`），容器内回车新增段落、行首 Backspace 拆容器保留内容、拖拽 / 复制 / 折叠（`doc-quote-container-fold`）、斜杠菜单「引用容器」、块菜单切换样式（`docs-quote-style-*`）；HTML `<blockquote class="quote-container style-…">` 多子块、DOCX 左侧竖线 + 多段 + 语气底色、Markdown 每行 `> ` 前缀；容器子块不含标题，因此**不进入大纲 / 目录** |
| 阅读态（Batch 16） | 顶栏「阅读态」（`data-testid="docs-read-mode"`）切换只读预览：隐藏格式栏 / 块控件 / 拖拽手柄 / 评论与版本面板 / 评论输入框 / 保存状态，正文用 `StaticBlocks` 只读渲染（评论标记只读展示），保留「返回编辑（`docs-read-mode-exit`）/ 导出 / 打印 / 演示 / 目录」入口，标题区只读（`docs-read-title`）；`Esc` 退出，URL `?read=1`（刷新后保持、返回编辑移除）；锁定文档显示「只读」徽标（`docs-readonly-badge`）与无权限编辑提示（`docs-read-notice`）；纯前端状态，不写库 / 不新增 HTTP 端点 / Agent 工具 / 数据字段 |
| 页面设置 | 纸张 A4 / A3 / Letter、方向纵向 / 横向、页边距窄 / 常规 / 宽、**页眉 / 页脚（≤200 字符，支持 `{title}` `{page}` 变量）**；编辑器画布内容宽度、打印 `@page`（纸张/方向/页边距）与 DOCX section（`pgSz` / `pgMar`）同步生效；页眉页脚写入打印固定元素、HTML 导出 @page/固定 div 与 DOCX Header/Footer（页码域）；旧文档缺省 A4 纵向常规、无页眉页脚 |
| 页眉页脚 / 页码（Batch 15） | `DocContent.pageSetup?: {headerText?, footerText?, showPageNumbers?, startPage?}`：页眉 / 页脚纯文本 ≤**200**（去控制字符 / 换行折叠 / trim，空串丢弃），支持 `{title}` / `{page}` 变量；`showPageNumbers` 缺省 **true**（与 Batch 2 打印行为一致）、`startPage` 1–9999（缺省 1）；旧文档没有 `pageSetup` 时回退 `page.header/footer`，一旦写入以 pageSetup 为准。编辑器「页面设置」弹层（`docs-page-setup`）页眉 `docs-page-header` / 页脚 `docs-page-footer` / 页码开关 `docs-page-numbers` / 起始页 `docs-page-start`，随 800ms 自动保存 PATCH（带 expectedRevision）；打印注入 `pagePrintCss` + `pageSetupPrintCss`（关闭页码用 `@page { @bottom-center { content: none } }`，起始页 >1 用 `@page:first { counter-reset }`）；HTML 导出 `@page` 页码边距盒（关闭页码不输出）+ 固定页眉页脚容器 + `data-page-numbers` / `data-start-page`；DOCX 写 Header/Footer 文本 + PAGE 页码域 + `w:pgNumType w:start`；Markdown 导出忽略并提示（`MARKDOWN_PAGE_SETUP_NOTICE` + `X-Office-Docs-Notice` 响应头）；长图导出默认不含页眉页脚 |
| 协作 | 按块评论 + 回复串（parentId，一层）、根评论解决/重新打开（回复不可单独解决）、级联删除；**图片区域评论标注（Batch 6）：图片上框选矩形 → 编号标记 / 未解决徽标 / 评论面板「图片区域 n」定位闪烁**；**评论 @提及（Batch 7）：输入 `@` 菜单（当前用户 + 最近文档）→ `@{user:名字}` / `@{doc:id:标题}` token，面板渲染用户 / 文档胶囊，@文档 点击在套件内打开（先 flush 保存），回复同样支持**；**评论图片附件与 @所有人（Batch 8）：每条评论 ≤4 张图片（单张 ≤5MB）缩略图 / 大图预览，`@{all}` 渲染「@所有人」胶囊**；**评论富文本与编辑（Batch 14）：正文 = 受限 Markdown（粗 / 斜 / 删除线 / 行内代码 / http(s) 链接 / 换行）+ @提及 token，输入框格式工具条 + 字数统计，气泡按 segments 用 React 节点渲染（无 innerHTML），作者 = 当前用户的评论 / 回复可编辑（PATCH 正文）**；版本历史（自动 + 手动，预览与恢复） |
| 公式（Batch 2） | 块类型 `equation` `{latex}`（≤2000 字符）与行内 span `{equation}`；编辑器用 KaTeX 0.16.22 渲染（`katex/dist/katex.min.css` 打包进文档应用 chunk）；点公式打开编辑弹层（`data-testid="doc-equation-edit"`，LaTeX 输入 + 实时预览 + 语法提示）；`/` 菜单插入公式块、格式栏 Σ 插入行内公式；HTML 导出用 `katex.renderToString` 内联 HTML 并内联 KaTeX 官方样式表（离线可看，字体回退）；Markdown 导出块级 `$$…$$` / 行内 `$…$` 并可往返导入；DOCX 降级为纯文本 LaTeX；搜索 / 字数统计包含 LaTeX 源码 |
| 提及（Batch 2） | 行内 span `mention`：`{kind:"doc", id, title}` 或 `{kind:"user", name}`；输入 `@` 弹出菜单（现有 docs 列表 API 最多 8 条文档 + 当前本地用户），选中插入胶囊；@文档 点击在套件内打开对应文档（切换编辑器文档 id），@用户 仅提示展示；HTML 导出 @文档 为链接胶囊（`mention:doc:<id>`）、@用户 为胶囊；Markdown 导出 `[@title](mention:doc:id)` / `@name`（@文档可往返）；DOCX 纯文本 + 文档链接；大纲 / 字数 / 搜索排除提及文本（title/name 保留在数据里） |
| 图片增强（Batch 2） | `image` 块字段 `width?: 1–100`（百分比）、`align?: left\|center\|right`、`caption?: ≤300`；编辑器图片下方说明可编辑、宽度拖拽手柄 + 25/50/75/100 预设、左/中/右对齐按钮（`data-testid="doc-image-toolbar"` 等）；HTML 导出宽度百分比 + 对齐 + figcaption；Markdown 说明转为下一行斜体；DOCX 段落对齐 + 宽度提示 + 说明段落；旧文档的 px 宽度会收敛到 100% |
| 图片裁剪 / 蒙版（Batch 4） | `image` 块新增 `crop?: {top,right,bottom,left}`（每边 0–90 整数百分比，左右 / 上下合计 ≤90，超限收敛、全 0 丢弃）与 `mask?: "rect"\|"rounded"\|"circle"`；编辑器图片工具条「裁剪」按钮打开裁剪弹层（`data-testid="doc-image-crop-dialog"`，四边滑杆 + 数字输入 + 实时预览 + 蒙版快捷按钮 + 重置），工具条另有蒙版 rect/rounded/circle 快捷按钮与「重置裁剪」；HTML 导出用「容器 + `overflow:hidden` + 内层百分比放大 / 负偏移 + `clip-path`」保留裁剪与蒙版（无裁剪时保持 Batch 2 普通图片输出）；Markdown 降级为普通图片；DOCX 保留宽度/对齐/说明并输出中文裁剪降级说明；旧文档无该字段照常工作 |
| 封面与图标（Batch 4） | 编辑器标题区「添加 / 更换封面」按钮打开封面库（`data-testid="doc-cover-picker"`）：**9 个**内置渐变 / 纯色预设 + 图片 URL + 上传（复用 `POST /api/office/uploads`）+ 移除封面；标题左侧图标按钮打开分类 emoji 选择器（`data-testid="doc-icon-picker"`）：**144 个常用 emoji / 6 个分类**、搜索框、大小（小 / 中 / 大，默认中）、位置（标题左侧默认 / 标题上方）、移除图标；`PATCH /docs/:id {icon, cover}` 复用既有 meta 保存，`content.meta {iconSize, iconPosition}` 随正文保存；HTML 导出封面横幅 + 图标，Markdown 导出 `# {emoji} {标题}` 前缀 + `<!-- 封面：… -->` 注释 |
| 模板库（Batch 4） | 文档模板从 8 套扩充到 **20 套 / 6 分类**（商务 / 项目管理 / 产品 / 写作 / 教育 / 个人），每套为 Markdown 内容（标题 / 章节 / 表格 / 待办 / 引用等）；`GET /api/office/docs/templates` 返回 `{categories, total, templates}`，`DOC_TEMPLATE_CATEGORIES` 为分类元数据；「新建文档」弹窗按分类分组展示（`data-testid="docs-template-catalog"`，分类区块 `docs-template-category-<id>`、模板卡片 `docs-template-card`、空白文档 `docs-template-blank`），选中模板走 `POST /docs {markdown}` 同一条块解析链路 |
| 文档锁定（Batch 4） | `DocContent.meta.lock`（旧文档缺省未锁定）：顶栏锁按钮（`data-testid="docs-lock-toggle"`）一键锁定，解锁需确认（`docs-unlock` / 确认弹窗）；编辑器锁定时标题只读、正文用 `StaticBlocks` 只读渲染（禁止编辑 / 拖动 / 删除，评论、版本、导出、复制、解锁仍可用）；服务端锁定时拒绝正文写操作（HTTP **403** `{code:"locked"}`，中文提示），评论 / 版本列表 / 存版 / 导出 / 复制 / 元信息不受影响；`PATCH /docs/:id {locked}` 走元信息通道（锁定时也可解锁），内容写工具可传 `forceUnlock:true` 显式解锁后写入 |
| AI 写作助手（Batch 5 / 8） | `POST /api/office/docs/:id/ai`（body `{action, selection?, instruction?, target?}`）：`action` ∈ `summarize`（整篇 → 要点摘要）/ `continue`（按上下文续写）/ `polish`（润色选中文本）/ `translate`（中↔英，`target` 可选）/ **`outline`（Batch 8：整篇正文 → Markdown 章节大纲，输出清洗为纯标题行）** / **`rewrite`（Batch 8：按 `instruction` 改写选中文本，选区 ≤2000 字，必须带选区）**；服务端复用 Heron 已配置模型（`getModels` / `resolveModel` / `store.hasApiKey` / `hasProviderEnv`，与 onboarding-llm 同一套），正文由服务端从当前文档生成 Markdown，**不写库**；输入 ≤ **20k** 字符、temperature **0.2**、30s 超时；返回 `{ok:true, action, text, model}`（纯文本，允许 Markdown）；未配置模型 → **400** `{code:"ai_unavailable", error:"未配置可用的模型…"}`，非法 action → 400 `ai_bad_action`，**改写缺选区 / 选区超长 → 400 `ai_bad_selection`（中文提示）**，空内容 → 400 `ai_empty`，上游失败/超时 → 502 `ai_failed` / `ai_timeout`（中文 error）。前端格式栏「✨ AI」（`docs-ai-toggle`）打开面板（`data-testid="docs-ai"`）：**六个动作按钮（`docs-ai-summarize` / `docs-ai-continue` / `docs-ai-polish` / `docs-ai-translate` / `docs-ai-outline` / `docs-ai-rewrite`，改写无选区时禁用并提示）**、可选指令、Markdown 结果预览、「插入到文末 / 替换选中内容 / 复制」、loading 与错误提示；打开面板时自动带入选区文本（润色 / 翻译 / 改写使用），Esc / 关闭按钮关闭；文档锁定时禁用插入/替换 |
| 整篇翻译生成副本（Batch 11） | `POST /api/office/docs/:id/translate`（body `{target?:"en"\|"zh", title?}`）：读取当前正文 Markdown（`contentToMarkdown`）交给已配置模型整篇翻译，**创建新文档副本**而不是写回原文。标题优先级：显式 `title` > AI 返回的首行 `# 译文标题` > 「原标题 +（英文/中文）」；`parentId` / 文件夹 / 图标 / 封面 / 页面设置继承原文；新文档 `revision=1`，`content.meta.translatedFrom {sourceDocId,target,translatedAt}` 记录来源；原文不改、不推进 revision、评论与版本历史不复制。提示词要求模型保留标题层级 / 列表 / 表格 / 代码块 / 链接，公式 `$…$`/`$$…$$`、脚注 `[^n]`、`@reminder(...)`、`@文档` 提及 token、代码/图片 URL 原样保留；输出清洗会剥掉整体代码围栏与寒暄、补齐未闭合的 ``` / `$$`，并对比原文结构 token（代码块 / 表格 / 公式 / 脚注 / 提醒 / 提及 / 标题）缺失时返回中文 `warnings`；Markdown 表达不了的块（分栏 / 合并表格 / 附件 / 内嵌 / 图片裁剪 / 目录 / 子页面列表）也给出降级 warnings。输入正文 ≤ **20,000** 字符、temperature **0.2**、超时 **60s**；未配置模型 400 `ai_unavailable`、空文档 400 `ai_empty`、超长 400 `ai_too_long`、上游失败 / 超时 502 `ai_failed` / `ai_timeout`；`expectedRevision` 过期 409。前端 AI 面板「整篇翻译生成副本」区块：目标语言（自动 / 英文 / 中文，`docs-translate-target`）、可选译文标题（`docs-translate-title`）、「整篇翻译」按钮（`data-testid="docs-translate"`）、loading（`docs-translate-loading`）与错误（`docs-translate-error`）；成功后先 flush 当前文档、toast 提示并**直接打开新文档**；文档列表 / 编辑器标题区的「译文」徽标（`doc-translated-badge` / `doc-translated-chip`）基于 `meta.translatedFrom`，点击编辑器徽标回到原文 |
| 与文档对话（Ask AI，Batch 13） | `POST /api/office/docs/:id/ask`（body `{question, selection?, history?: [{role,text}], insert?: false}`，**只读**）：服务端从当前文档 blocks 提取文本并做**确定性检索**（中文 **2-gram** + 英文单词分词、忽略中英文停用词；按「关键词命中次数 ×100 + 位置权重 0–20」排序，取 **≤5 个引用块**、每块 **≤800** 字符，**不依赖向量库 / 外部检索**），把引用块拼入提示词，模型**只依据引用内容**回答并标注 `[n]`；返回 `{ok, answer, model, citations:[{blockId,text,score}], usedChars}`（answer 去寒暄 / 围栏，≤**20,000** 字符；`usedChars` = 实际拼入提示词的字符数）。限制：问题 **1–2000** 字（空 / 超长 400 `ai_bad_question`）、文档文本 ≤**20,000** 字符（空 400 `ai_empty` / 超长 400 `ai_too_long`）、历史最近 **6 轮（≤12 条）** 且每条 ≤**4000** 字（提示词总预算 12,000，超出从最早丢弃）、选区 ≤**4000** 字；未配置模型 400 `ai_unavailable`、上游失败 / 超时 **30s** → 502 `ai_failed` / `ai_timeout`；**不写库、不推进 revision**（`insert` 仅为协议占位，插入由前端走块写入 + expectedRevision）。前端顶栏「💬 问 AI」（`data-testid="docs-ask-toggle"`）或 AI 面板「与文档对话」（`docs-ai-open-ask`）打开聊天面板（`data-testid="docs-ask"`）：用户 / 助手气泡、输入框（**Enter 发送 / Shift+Enter 换行**、输入法组合中不拦截）、发送中 loading（`docs-ask-loading`）、中文错误（`docs-ask-error`）、清空对话（`docs-ask-clear`）；有选区自动带入并显示「基于选中内容」标签（`docs-ask-selection-tag`，可清除改整篇）；回答下方引用块（`docs-ask-citation`，序号 + 片段，点击滚动定位 + `doc-block-cite-flash` 高亮正文块）；回答可**插入文末 / 插入到光标后 / 复制**（`docs-ask-insert-end` / `docs-ask-insert-after` / `docs-ask-copy`），插入走**一次**块 append / 光标后插入（一次撤销快照 + 一次 800ms 自动保存，带 expectedRevision）并显示 `docs-ask-inserted` 提示 |
| 脚注（Batch 5） | 行内 `InlineSpan.footnote?: {id, text}`（text ≤**500**，与 text 互斥；单文档 ≤**500** 条编号）；格式栏 `¹`（`data-testid="doc-footnote"`）或 `/脚注` 在光标处插入编号脚注，正文显示上标序号，点击打开编辑弹层（`doc-footnote-dialog`：正文 textarea `doc-footnote-text`、保存 `doc-footnote-submit`、删除 `doc-footnote-delete`）；文档末尾自动渲染只读「脚注」区（`docs-footnotes` / `docs-footnote-item`，按正文出现顺序编号、同一 id 只编号一次）；导出：Markdown 正文 `[^n]` + 文末 `[^n]: 正文` 定义（可往返导入，标签重复指向同一脚注），HTML `sup.footnote-ref` 上标链接 + 文末编号列表（`#fn-n` / `#fnref-n`），DOCX 上标数字 + 文末编号列表（降级注明）；**脚注正文不进入纯文本 / 字数 / 搜索统计** |
| 日期提醒（Batch 5） | 行内 `InlineSpan.reminder?: {at, text?, done?}`：`at` 为本地墙钟 ISO 分钟串 `YYYY-MM-DDTHH:mm`（与 `<input type="datetime-local">` 一致），`text` ≤**200**，`done` 可更新；范围校验：可解析、年份 ≥2000、不得晚于「当前 + **10 年**」（过去时间允许，用于过期提醒展示）；`@` 菜单「提醒」（`data-testid="doc-reminder"`）或 `/提醒` 打开弹层（`doc-reminder-dialog`：`doc-reminder-at` datetime-local、`doc-reminder-text`、`doc-reminder-submit` / `doc-reminder-delete`）；正文胶囊显示「⏰ 时间 · 文本」，过期未完成标红（`.overdue`），**单击切换完成**（`.done` 置灰删除线，走块 PATCH 更新 `done`）、**Shift+点击打开编辑弹层修改 / 删除**；导出：Markdown `@reminder(2026-01-01T09:00\|文本)`（`\|` / `)` / `\\` 转义，可往返；`done` 不进 Markdown，见已知限制），HTML 胶囊 `span.reminder[data-reminder-at]`，DOCX 纯文本胶囊降级 |
| 图片区域评论标注（Batch 6） | `DocComment.anchor?: { blockId, rect: {x,y,w,h} }`：`rect` 四值为相对图片**显示区域**的 0–1 比例（x/y 左上角、w/h 宽高，w/h ≥ **2%**，越界收敛到图片内）；仅 image 块可标注（blockId 不存在 → 400 `block_not_found`，非图片块 → 400 `block_not_image`，rect 非法 → 400 `bad_comment_anchor`），回复自动继承根评论锚点（回复不能单独指定 anchor）；图片工具条「框选评论」（`data-testid="doc-image-comment"`）进入框选模式（遮罩 + 拖拽矩形 `doc-image-comment-selection` + 提示，Esc 取消），松开后在图片上弹轻量输入框（`doc-image-comment-composer` / `doc-image-comment-input` / `doc-image-comment-submit` / `doc-image-comment-cancel`，Ctrl/⌘+Enter 发表）创建带 anchor 的评论；图片上按该图线程顺序渲染 1..n 编号标记（`doc-image-comment-pin`，已解决显示 ✓ 且置灰）、右上角未解决数量徽标（`doc-image-comment-count`），hover 显示正文摘要、点击打开评论面板并高亮对应评论 + 闪烁区域（`doc-image-comment-flash`）；评论面板中带锚点的评论显示「图片区域 n」标签 + 缩略矩形 + 区域描述（`doc-comment-anchor-tag`，点击定位到图片并闪烁，另有 `doc-comment-anchor-locate`），回复 / 解决 / 删除行为不变；旧评论（无 anchor_json / 坏 JSON）照常显示且无标记 |
| 版本对比（Batch 3） | `GET /docs/:id/versions/:vid/diff?against=current\|<versionId>` 返回 `{from, to, blocks, summary}`：块级 `added/removed/modified/same`（含折叠块子块与分栏栏内块），modified 块带行内 `textDiff`（token 级 LCS：`same/removed/added` 片段）与变化字段；`summary {added,removed,modified}`。编辑器版本面板每条版本新增「对比」（`data-testid="docs-version-compare"`）→ 对比视图（`data-testid="docs-version-diff"`）：左右两栏、删除红 / 新增绿 / 修改高亮、统计摘要、对比目标可切「当前正文 / 任意另一版本」、可从对比视图直接恢复该版本（`docs-version-diff-restore`）；Agent 工具 `docs_compare_versions` 返回摘要与前 N 处差异 |
| 评论 @提及（Batch 7 / 8） | 评论正文 = **纯文本 + @提及 token**（不进入正文块模型）：`@{user:名字}` / `@{doc:文档id:标题}` / **`@{all}`（Batch 8：@所有人，无参数）**，token 内转义 `\` `}` `{` 空格与圆括号（`@{user:张\ 三\ \(设计\)}`），解析兼容手输的未转义空格；服务端纯函数 `parseCommentMentions(body)` 返回 `{text, mentions, invalid}`（合法 token 重新序列化、未知 kind / 空名字 / 非法文档 id / 空标题 / 未闭合 / 超长 token 降级为纯文本并计入 `invalid`、最多识别 **50** 个提及、正文 ≤ **4000**）；评论 POST / PATCH / Agent 工具都走同一套规范化，GET 原样返回；评论面板输入 `@` 弹出菜单（当前本地用户 + 最近文档列表，复用 docs 列表 API，最多 8 条；`doc-comment-mention-menu`；**Batch 8 新增「@所有人」项 `doc-comment-mention-all-option`**），选中插入 token；正文渲染用户 / 文档胶囊（`doc-comment-mention-user` / `doc-comment-mention-doc`）与 **@所有人 胶囊（`doc-comment-mention-all`）**，@文档 胶囊点击先 flush 保存再在套件内切换文档，@用户 胶囊仅提示；回复输入框同样支持；提及**不触发通知**（单机版本没有通知中心） |
| 评论图片附件（Batch 8） | `office_doc_comments` 新增可空 JSON 列 `attachments_json`（PRAGMA 检查 + 幂等 `ALTER TABLE ADD COLUMN`，旧评论 NULL 兼容）；`DocComment.attachments?: [{url, mime, size, name}]`：每条评论（含回复）≤ **4 张**、单张 ≤ **5MB**、仅 png/jpeg/webp/gif；`url` 只允许 `/api/office/files/<name>.<ext>` 本地上传地址（`data:image/…;base64,…` 先解码落盘再规范化成本地 URL，复用图片上传的 magic 校验）；服务端有 store 时按磁盘真实文件校验存在性 / MIME / 大小，非法返回 400 `bad_comment_attachment`（中文、带「第 N 个图片附件」）；`PATCH` 不改附件；评论输入区「图片」按钮（`doc-comment-attach`）→ 多选上传（`doc-comment-attach-input`，上传中 `doc-comment-attach-status`）→ 缩略图预览（`doc-comment-attach-preview`）/ 移除（`doc-comment-attach-remove`）；评论列表显示缩略图（`doc-comment-attachment`），点击打开大图预览层（`doc-comment-image-viewer`，Esc / 遮罩 / 关闭按钮关闭）；`docs_add_comment` 新增可选 `attachments`（数组 URL），工具返回「图片附件 N 个」，`docs_list_comments` 显示「图片附件 N 张」 |
| 导出长图（Batch 7） | 顶栏导出菜单「导出长图（PNG）」（`data-testid="docs-export-image"`）：把当前正文的只读渲染节点（`StaticBlocks` + 标题 + 脚注）序列化为 SVG `foreignObject` → `<img>` → 白色背景 `<canvas>` → `canvas.toBlob("image/png")` 下载；文件名 `buildLongImageFilename` → `<标题>-长图.png`（清洗文件名非法字符 / 控制字符、标题 ≤80）；正文高度按 **4000px** 分页（`imageExportPlan`），单页下载 `<标题>-长图.png`，多页连续下载 `<标题>-长图-1.png`、`-2.png`…；缩放默认 2×（devicePixelRatio 上限 2），按画布边长 16384 / 像素 4800 万收敛并给 warning；白色背景；图片先 `fetch(credentials:"same-origin")` → data URL 内联（跨域 / 读取失败退化为占位文字并在完成提示说明），iframe 内嵌网页 / 视频替换为占位条；导出中浮动 loading（`docs-export-image-loading`），失败中文提示；纯函数 `buildLongImageFilename` / `imageExportPlan` / `svgDataUrl` / `buildLongImageSvg` / `longImageCss` / `toXhtml` 可单测（jsdom 不烤图） |
| 页面树 / 子页面（Batch 3 / Batch 9） | `DocContent.parentId?: string`（校验：存在、非自身、无环、最大 **5 层**；无效按根页面处理并写入 `warnings`）与 `DocContent.treeOrder?: number`（同父级排序号：有限数字、±1e9 收敛、保留 3 位小数；有排序号的按升序、无排序号的旧页面保持更新时间倒序并排在最前，旧文档无需迁移）；块类型 `subpage_list`（无自有数据，渲染当前文档子页面：标题 / 图标 / 更新时间、点击打开、空态 + 「新建子页面」按钮；**Batch 9 支持 `showDepth`（1 直接子页面缺省 / 2 再列一层孙页面）与 `hideEmpty`（无子页面时隐藏整个块；隐藏后画布底部有恢复条 `doc-subpages-hidden`）**，齿轮按钮打开设置弹层 `data-testid="doc-subpages-settings"`）；编辑器顶栏「新建子页面」（`docs-new-subpage`，创建 doc + parentId 并自动插入 / 刷新 subpage_list 块）；文档首页「页面树」区块（`docs-tree`，按 parentId 递归、折叠 / 展开、点击打开；**Batch 9 拖拽：节点中间 = 成为子页面、上 / 下边缘 = 同级前 / 后插入、根投放区 = 移到根页面（`data-testid="docs-tree-root-drop"`），防环 / 深度 5 / 非自身子树校验，乐观更新 + 失败回滚**）；服务端 `GET /docs/tree`、`GET /docs/:id/subpages?depth=1|2`、`PATCH /docs/:id/tree`（严格中文 400 + expectedRevision 409），列表项带 `parentId` / `treeOrder`（根页面为空）；删除 / 回收父页面时子页面提升为根页面（不级联删除） |
| 导入 Word（.docx，Batch 3） | `POST /docs/import-docx`（`{dataBase64, title?}`，解码后 ≤ **12MB**，仅 .docx zip）与 Agent 工具 `docs_import_docx`（`dataBase64` 或用户 `files/` 工作区 `path`）：自写 ZIP 读取（`inflateRawSync`）+ XML 解析 `word/document.xml`；段落 / 标题（`pStyle Heading1-6`、`outlineLvl`，**Batch 15 起 H5/H6 原样保留为 H5/H6，超过 6 级收敛到 H6**）、行内粗 / 斜 / 下划线 / 删除线 / 行内代码样式、超链接（`document.xml.rels`）、无序 / 有序列表（`numPr` + `numbering.xml`，至少 1 级缩进）、表格（首行表头）、软换行（拆为多个块）、水平线（段落下边框）；忽略图片 / 页眉页脚 / 脚注并返回中文 `warnings` |
| 格式刷（Batch 3） | 编辑器格式栏 🖌（`data-testid="docs-format-painter"`）：选中块 / 行内文字后点击复制格式（块级 type/align/indent/标题级别/代码语言；行内取所选 span 的 mark 集合），再点击目标块应用；连续应用直到 `Esc` 或再次点击取消（启用态 `data-testid="docs-format-painter-active"`）；纯前端 `format-painter.ts` 纯函数（`captureFormat` / `applyBlockFormat` / `applyInlineMarks`）跨类型安全（只在文本类块间复制块类型，非文本块保留类型仅同步对齐/缩进；公式 / 提及 span 不变），最终随 800ms 自动保存写回 |
| 表格增强 | `headerColumn?: boolean`（首列表头）、`colWidths?: number[]`（24–800px，拖拽调整）、`cellStyles?: Record<"r,c",{bg?,color?,align?}>`（选中单元格后工具栏设置）；HTML 导出 `colgroup`/`th`/单元格内联样式，DOCX 导出列宽（px→twips）与单元格底色/对齐，Markdown 降级为普通表格（样式/列宽不保留） |
| 图片 | 编辑器「上传图片」（png/jpeg/webp/gif，≤ 8MB）或粘贴 URL；上传落盘 `<user>/files/office-uploads/`，通过鉴权端点 `/api/office/files/:name` 读取；**Batch 2 增加宽度百分比（拖拽/预设）、左/中/右对齐、图片下方说明文字与替代文本（alt）**；**Agent 可用 `docs_upload_image` 从 dataUrl 或用户工作区文件上传并插入图片块（可带 alt/width/caption/align）**；HTML 导出内联可读本地图片 |
| 管理 | 收藏、云空间文件夹（共享 office_folders）、回收站（恢复 / 彻底删除）、复制文档、按分类选择的标题 emoji 图标（144 个 / 6 类）与封面（9 个预设 + 图片 URL / 上传）、文档锁定 / 解锁、列表搜索与排序 |
| 导出 | Markdown（颜色/背景/高亮以内联 HTML 往返保真；分栏降级为按栏分段；附件/内嵌降级为链接；代码保留围栏语言；**公式块 `$$…$$` / 行内 `$…$`；@文档 `[@title](mention:doc:id)`、@用户 `@name`；图片说明为下一行斜体；Batch 4：标题带 emoji 图标前缀、封面写入 `<!-- 封面：… -->` 注释、图片裁剪降级为普通图片；Batch 5：脚注 `[^n]` + 文末定义、日期提醒 `@reminder(...)`**）、HTML（独立可打印、自适应深浅色、**代码内联高亮**、本地图片内联、分栏 flex 比例 + 页面设置 `@page`、附件链接卡片、内嵌 iframe、表格 `colgroup`/单元格样式、**KaTeX 内联 HTML + 内联 KaTeX 样式表、提及胶囊、图片宽度/对齐/说明、打印页眉页脚固定 div + 页码边距盒**；Batch 4：**封面横幅 + 图标、图片裁剪容器 + `clip-path` 蒙版**；Batch 5：**脚注上标链接 + 文末编号列表、日期提醒胶囊（过期红 / 完成灰）**）、DOCX（`docx` 依赖，OOXML；代码纯文本、附件/内嵌链接、表格列宽/底色/对齐、分栏无边框表格 + section 页面设置；**公式纯文本 LaTeX、提及纯文本/链接、图片对齐/宽度提示/说明、Header/Footer 文本 + PAGE 页码域**；Batch 4：**图片裁剪 / 蒙版给出中文降级说明**；Batch 5：**脚注上标数字 + 文末编号列表（降级注明）、日期提醒纯文本胶囊**）；**Batch 9：HTML 导出的 `subpage_list` 块按块上的 `showDepth`（1/2 层）与 `hideEmpty`（无子页面时不输出）渲染，容器带 `data-subpages="1"` / `data-depth` 属性** |
| 打印 / PDF | 顶栏「打印」按钮调用浏览器/Electron 打印对话框，目标选「另存为 PDF」即可保存 PDF；专用 `@media print` 样式隐藏聊天侧栏、套件 tab、工具栏、大纲/评论面板、查找条与悬浮控件，正文全宽居中，块不跨页截断，代码块/表格换行不裁切，页脚显示文档标题与页码；**Batch 2 页眉 / 页脚用 `position: fixed` 元素在每页重复显示（变量已替换），页码由 `@page` 边距盒 `counter(page)` 生成**；打印纸张/方向/页边距/页眉页脚跟随页面设置 |
| Agent | 插件 `office_docs`（v1.11.0）：**30** 个 `docs_*` 工具（Batch 3 新增 `docs_compare_versions` / `docs_import_docx`；Batch 4–10 均不新增工具；**Batch 11 新增 `docs_translate`**），含参数 JSON Schema、中文说明与风险级别；块与页面树 / 版本对比 / Word 导入 / 整篇翻译生成副本均可由工具完成（公式/提及/图片裁剪蒙版/封面图标/模板/锁定/脚注/日期提醒仍用块数据与 `docs_update_meta` 表达；**Batch 6 图片区域评论复用 `docs_add_comment` 的可选 `anchor` 与 `docs_list_comments` 的区域描述**；**Batch 7 评论 @提及复用 `docs_add_comment` / `docs_resolve_comment` 的 `body`（token 由服务端规范化），`docs_list_comments` 输出 @名字/@标题 纯文本**；**Batch 8 评论图片附件复用 `docs_add_comment` 的可选 `attachments`（数组 URL），@所有人用 `@{all}` token，AI 生成大纲 / 改写仍只走 HTTP 不在工具侧暴露**；**Batch 9 页面树同级排序用 `docs_update_meta.treeOrder`，subpage_list 显示层级 / 空态隐藏用 `docs_update_block` 的 `showDepth` / `hideEmpty` patch，块多选批量操作与页面树拖拽是纯前端交互**；**Batch 10 目录块显示设置用 `docs_update_block` patch 的 `levels` / `hiddenHeadings` / `showPageNumbers` / `style`，智能排版是编辑器前端纯函数（不调模型、不写 Agent 工具）**；**Batch 11 整篇 AI 翻译用 `docs_translate`（docId/target/title/expectedRevision，生成新文档副本并返回 id/标题/字节统计），AI 生成大纲 / 改写与长图 PNG 仍是前端能力、不暴露工具**）；**Batch 14 评论富文本复用 `docs_add_comment` / `docs_resolve_comment` 的 `body`（Markdown 子集 + @提及由服务端 `parseCommentRichText` 规范化），`docs_list_comments` 按纯文本展示正文与 @名字/@标题**；**Batch 15 标题层级扩到 H1–H6（block schema `level` 描述）与页面设置 `pageSetup`（页眉 / 页脚 / 页码）复用 `docs_update_meta`，不新增工具**；30 个工具 spec 合计约 **18.8k 字符**（实测 **18,828**，上限 **22,400**） |

### 前端交互速查

| 操作 | 快捷键 / 方式 |
|---|---|
| 新建块 | `Enter`；块左侧 `+` 菜单 |
| 软换行 | `Shift + Enter` |
| 合并 / 退回列表 | 行首 `Backspace` |
| 列表缩进 | `Tab` / `Shift + Tab` |
| 撤销 / 重做 | `Ctrl/⌘ + Z` / `Ctrl/⌘ + Shift + Z`（或 `Ctrl/⌘ + Y`） |
| 加粗 / 斜体 / 下划线 | `Ctrl/⌘ + B / I / U`（删除线用格式栏按钮；`Ctrl/⌘ + S` 是保存） |
| 高亮 | `Ctrl/⌘ + Shift + H` |
| 保存 | 自动；`Ctrl/⌘ + S` 立即保存 |
| 插入任意块 | 在空段落输入 `/`（输入 `/目录` 插入目录块、`/分栏` 插入分栏块、`/附件` 上传文件、`/视频` 插入内嵌块） |
| 块操作 | 块悬浮左侧 `⠿` 打开菜单（上移/下移/复制/转换/删除/评论） |
| 块多选 / 批量操作 | **Shift+点击**区间选择、**Ctrl/⌘+点击**切换、**Ctrl/⌘+A** 全选（非输入态）、**Esc / 普通点击**取消；底部工具条（`data-testid="docs-block-selection-bar"`，`docs-block-selection-copy/cut/paste/indent/outdent/convert-*/delete/clear`）；快捷键 **Ctrl/⌘+C / X / V**、**Delete / Backspace** 删除、**Tab / Shift+Tab** 批量缩进；复制生成新块 id、剪切保留原 id（粘贴回同一文档即原地移动） |
| 大纲 | 顶栏 `📑` 打开右侧大纲面板，点击标题滚动定位（`data-testid="docs-outline"`） |
| 目录导航组件 | `/` 菜单或 `+` 菜单插入「目录」（`data-testid="doc-toc"`）；点击目录项跳转到标题；**点击目录块标题区域或齿轮（`doc-toc-settings-toggle`）打开设置弹层 `data-testid="doc-toc-settings"`：标题层级 H1-H6 多选（`doc-toc-level-1..6`）、隐藏标题（从当前标题勾选 `doc-toc-hidden-option` 或手动添加 `doc-toc-hidden-input` + `doc-toc-hidden-add`，已隐藏的自定义文本用 `doc-toc-hidden-remove` 移除）、页码开关 `doc-toc-page-numbers`、样式 `doc-toc-style-bullet|numbered|plain`、实时预览 `doc-toc-settings-preview`、恢复默认 `doc-toc-settings-reset`；设置随 800ms 自动保存写回块数据** |
| 智能排版 | 格式栏「排版」（`data-testid="docs-smart-format"`）打开排版报告（`data-testid="docs-smart-format-report"`）：空段落 / 空标题 / 空格 / 列表项等统计（`docs-smart-format-stat-*`）与变更预览；勾选 `docs-smart-format-trim-tables` 可同时裁剪表格末尾空行 / 空列（默认关闭）；「应用排版」（`docs-smart-format-apply`）一次写回正文，应用后可用「撤销本次排版」（`docs-smart-format-undo`）恢复；「关闭」（`docs-smart-format-close`）不修改正文 |
| 页面树 / 子页面 | 首页「页面树」区块（`data-testid="docs-tree"`）按 parentId 递归展示，`docs-tree-toggle` 折叠/展开、`docs-tree-node` 点击打开；**Batch 9 拖拽节点（`data-testid="docs-tree-row"`）：落在节点中间 = 成为子页面、上 / 下边缘 = 同级前 / 后插入、拖到根投放区（`docs-tree-root-drop`）= 移到根页面；防环 / 深度 5 / 非自身子树校验，乐观更新 + 失败回滚**；编辑器顶栏 🗂＋（`data-testid="docs-new-subpage"`）新建子页面，当前文档没有子页面块时会自动插入并刷新（列表块 `data-testid="docs-subpage-list"`，条目 `docs-subpage-item`，空态 `docs-subpage-empty` + `docs-subpage-create`）；**subpage_list 块齿轮（`data-testid="doc-subpages-settings-toggle"`）打开设置弹层（`data-testid="doc-subpages-settings"`：显示层级 1/2 层 `doc-subpages-depth-1/2`、无子页面时隐藏 `doc-subpages-hide-empty`）；若块因 hideEmpty 被隐藏，画布底部显示恢复条 `doc-subpages-hidden`（`doc-subpages-hidden-restore`）** |
| 版本对比 | 顶栏 🕘 版本历史 → 每条版本「对比」（`data-testid="docs-version-compare"`）打开对比视图（`docs-version-diff`）：左右两栏、删除红 / 新增绿 / 修改高亮、统计摘要（`docs-diff-summary`）、对比目标下拉（`docs-diff-against`，当前正文或任意另一版本）、「恢复此版本」（`docs-version-diff-restore`） |
| 格式刷 | 选中文字/块 → 格式栏 🖌（`data-testid="docs-format-painter"`）复制格式 → 点击目标块应用（可连续应用）；启用态显示 `data-testid="docs-format-painter-active"`；`Esc` 或再次点击 🖌 取消 |
| 代码块 | `/代码` 或 `+` 菜单插入；顶部下拉切换语言（`data-testid="doc-code-language"`）、「复制」按钮（`data-testid="doc-code-copy"`）；代码块内可直接编辑（高亮实时更新） |
| 附件 / 文件 | `/附件`、`+` 菜单或块菜单转换为附件（`data-testid="doc-file"`）；选择文件后上传，图片内联预览、文本文件可点「预览」，其它显示「下载」 |
| 视频 / 内嵌网页 | `/视频`、`+` 菜单或块菜单转换（`data-testid="doc-embed"`）；填 http(s) 链接（B 站/YouTube/优酷等视频页或任意可嵌入网页），16:9 沙箱 iframe 播放 |
| 表格增强 | 工具栏（`data-testid="doc-table-toolbar"`）切换首行/首列表头、拖拽列宽；点选或 Shift 框选单元格后，在样式面板（`data-testid="doc-table-style"`）设置底色/文字色/对齐 |
| 表格合并 | 点选单元格，再 `Shift + 点击` 另一个单元格框选区域，点「合并」；「拆分」移除与选区相交的合并 |
| 分栏块 | `/分栏`、`+` 菜单或块菜单「转换为分栏」插入，默认 2 栏；栏底部工具条切换 2/3/4/5 栏、比例预设「等宽 / 1:2 / 2:1 / 1:1:2」（`data-testid="doc-columns-preset-*"`）、`+ 新增列`（`data-testid="doc-columns-add"`）、`− 删除列`（`data-testid="doc-columns-remove"`）；点击栏内空白聚焦该栏第一个块（`data-testid="doc-columns"`） |
| 引用容器（Batch 16） | `/引用容器` 或 `+` 菜单插入（默认一个空段落子块，`data-testid="doc-quote-container"`）；容器内 `Enter` 新增段落、行首 `Backspace` 拆掉容器保留内容；头部折叠按钮 `doc-quote-container-fold` 折叠 / 展开子块，`+ 添加段落`（`doc-quote-container-add`）；块菜单（左侧 `⠿`）「引用容器样式」切换 `docs-quote-style-default|note|warning|tip`；容器内只允许段落 / 列表 / 待办 / 代码块，插入其它块或转换会被拒绝并提示 |
| 阅读态（Batch 16） | 顶栏「阅读态」（`data-testid="docs-read-mode"`）进入只读预览：隐藏格式栏 / 块控件 / 评论与版本面板 / 评论输入框，正文只读渲染（评论标记只读展示），保留「返回编辑（`docs-read-mode` 文案变化 / `docs-read-mode-exit`）/ 导出 / 打印 / 演示 / 目录（`docs-outline-toggle`）」；`Esc` 退出；URL `?read=1` 刷新后仍为阅读态，返回编辑时移除参数；锁定文档徽标显示「🔒 只读」（`docs-readonly-badge`）并提示解锁后才能编辑 |
| 查找 / 替换 | `Ctrl/⌘ + F` 或格式栏 🔍（`data-testid="docs-find-toggle"`）打开查找条（`data-testid="docs-find"`）；Enter / Shift+Enter 跳转，输入替换文字后「替换」/「全部替换」，Esc 关闭 |
| 快捷键帮助 | 顶栏 ⌨（`data-testid="docs-shortcuts-toggle"`）或在正文中按 `?` 打开面板（`data-testid="docs-shortcuts"`） |
| 页面设置 | 顶栏 `📐`（`data-testid="docs-page-setup"`）选择纸张（`docs-page-size`）/ 方向（`docs-page-orientation`）/ 页边距（`docs-page-margin`），画布宽度与打印 `@page` 即时更新 |
| 打印 / 另存为 PDF | 顶栏 `🖨`（`data-testid="docs-print"`）→ 打印对话框「目标 / 打印机」选「另存为 PDF」 |
| 演示模式 | 顶栏「▶ 演示」（`data-testid="docs-present"`）先保存当前文档后进入全屏；顶栏 HUD（`docs-present-hud`）可切换**按标题分页 / 自动分页**（`docs-present-mode-heading` / `docs-present-mode-auto`）、勾选 **H2 分页**（`docs-present-split-h2`）、帮助（`docs-present-help`，浮层 `docs-present-help-panel`）、全屏（`docs-present-fullscreen`）、退出（`docs-present-close`）；底栏进度条（`docs-present-progress`）、上一页 / 下一页（`docs-present-prev` / `docs-present-next`）、自动播放开关（`docs-present-autoplay-toggle`）与间隔 5/10/20 秒（`docs-present-autoplay-interval`）；快捷键 **→ / 空格 / PageDown** 下一页、**← / PageUp** 上一页、**Home / End** 首尾、**Esc** 关帮助 / 退出、**F** 全屏、**?** 帮助、**P** 播放暂停 |
| 与文档对话（Ask AI，Batch 13） | 顶栏「💬 问 AI」（`data-testid="docs-ask-toggle"`）或 AI 面板「与文档对话」（`docs-ai-open-ask`）打开聊天式面板（`data-testid="docs-ask"`）：消息气泡（`docs-ask-message`，用户 / 助手）、输入框（`docs-ask-input`，**Enter 发送、Shift+Enter 换行**、输入法组合中不拦截）、发送（`docs-ask-send`）、发送中 loading（`docs-ask-loading`）、中文错误（`docs-ask-error`）、清空对话（`docs-ask-clear`）、关闭（`docs-ask-close`）；有选区时自动带入并显示「基于选中内容」标签（`docs-ask-selection-tag`，`docs-ask-selection-clear` 清除 = 改整篇问答）；回答下方引用块（`docs-ask-citations` / `docs-ask-citation`：序号 + 片段 `docs-ask-citation-text`，点击滚动定位正文并高亮引用块）；回答操作「插入文末」（`docs-ask-insert-end`）/「插入到光标后」（`docs-ask-insert-after`）/「复制」（`docs-ask-copy`），插入后显示 `docs-ask-inserted` 提示；助手回答按 Markdown 预览（`docs-ask-answer`），显示所用模型（`docs-ask-model`） |
| 插入/替换图片 | `/` 菜单、块菜单选「图片」或图片块「换图 / 上传」，弹窗内可上传本地文件或填 URL |
| 图片增强 | 图片下方输入说明文字（`data-testid="doc-image-caption"`）；悬停图片底部工具条（`data-testid="doc-image-toolbar"`）切换宽度 25/50/75/100%（`doc-image-width-*`）与左/中/右对齐（`doc-image-align-*`）；拖拽图片右边缘手柄（`data-testid="doc-image-resize"`）连续调整宽度百分比 |
| 图片裁剪 / 蒙版 | 图片工具条「裁剪」（`data-testid="doc-image-crop"`）打开裁剪弹层（`doc-image-crop-dialog`）：上/右/下/左四边滑杆（`doc-image-crop-<边>`）+ 数字输入 + 实时预览 + 蒙版按钮（`doc-image-crop-mask-rect/rounded/circle`）+ 重置（`doc-image-crop-reset-dialog`）+ 应用（`doc-image-crop-apply`）；工具条另有蒙版快捷按钮（`doc-image-mask-rect/rounded/circle`）与「重置裁剪」（`doc-image-crop-reset`） |
| 图片区域评论 | 悬停图片 → 工具条「框选评论」（`data-testid="doc-image-comment"`）→ 在图片上拖拽矩形（`doc-image-comment-selection`，Esc / 再点按钮取消）→ 松开后弹输入框（`doc-image-comment-composer`：`doc-image-comment-input` / `doc-image-comment-submit` / `doc-image-comment-cancel`，Ctrl/⌘+Enter 发表）→ 图片出现编号标记（`doc-image-comment-pin`，按该图评论顺序 1..n，已解决 ✓ 置灰），右上角徽标 `doc-image-comment-count` 显示未解决数量；点击标记打开评论面板并高亮该评论 / 闪烁区域；评论面板中「图片区域 n」标签（`doc-comment-anchor-tag`）可点击定位（滚动到图片 + 闪烁矩形 `doc-image-comment-flash`） |
| 评论 @提及 | 评论面板底部输入框 / 回复输入框输入 `@` 弹出菜单（`data-testid="doc-comment-mention-menu"`：当前用户项 `doc-comment-mention-user-option`、**@所有人项 `doc-comment-mention-all-option`（Batch 8）**、文档项 `doc-comment-mention-doc-option`，最多 8 篇最近文档），选中插入 `@{user:名字}` / `@{doc:id:标题}` / `@{all}` 占位 token；评论正文渲染为胶囊（用户 `doc-comment-mention-user`、文档 `doc-comment-mention-doc`、@所有人 `doc-comment-mention-all`），点击 @文档 胶囊先 flush 保存再在套件内打开目标文档，点击 @用户 胶囊仅提示；Esc 关闭菜单 |
| 评论图片附件（Batch 8） | 评论 / 回复输入区「🖼 图片」按钮（`data-testid="doc-comment-attach"`）→ 选择图片（`doc-comment-attach-input`，多选 ≤4 张、单张 ≤5MB、png/jpeg/webp/gif）→ 上传中显示 `doc-comment-attach-status`「正在上传图片…」→ 缩略图预览（`doc-comment-attach-preview`，可移除 `doc-comment-attach-remove`）；评论列表附件缩略图（`doc-comment-attachment`）点击打开大图预览层（`doc-comment-image-viewer`，Esc / 点击遮罩 / 关闭按钮 `doc-comment-image-viewer-close` 关闭） |
| 评论富文本 / 编辑（Batch 14） | 评论正文支持受限 Markdown：`**粗体**` / `*斜体*` / `~~删除线~~` / `` `行内代码` `` / `[文字](https://…)`（仅 http(s)、≤2048）/ 段落换行，与 @提及 token 共存；输入框格式工具条（`doc-comment-format-bar`：`doc-comment-fmt-bold` / `-italic` / `-strike` / `-code` / `-link`，**作用于选区**、再点一次取消、空选区插入占位并选中）+ 字数统计（`doc-comment-stats`）；气泡按 `segments` 用 React 节点渲染（`doc-comment-rich-bold` / `-italic` / `-strike` / `-code` / `-link`，链接 `target="_blank" rel="noopener noreferrer"`），**不使用 innerHTML**；作者 = 当前用户（旧数据「我」视为本人）的评论 / 回复可「编辑」（`doc-comment-edit`）：编辑态 `doc-comment-edit-form` 预填 Markdown 原文，`doc-comment-edit-input` / `doc-comment-edit-save` / `doc-comment-edit-cancel`，保存走 `PATCH /docs/:id/comments/:commentId {body}` |
| 导出长图 | 顶栏导出菜单 ▾ →「导出长图（PNG）」（`data-testid="docs-export-image"`）；导出中底部浮动提示（`docs-export-image-loading`「正在生成长图…」），成功后浏览器下载 `<标题>-长图.png`（超过 4000px 正文高度会分页为 `<标题>-长图-1.png` / `-2.png`…），图片跨域 / 读取失败会退化为占位符并在提示里说明 |
| 封面 / 图标 | 标题区「添加 / 更换封面」（`data-testid="docs-cover-toggle"`）打开封面库（`doc-cover-picker`：9 个预设 `doc-cover-preset`、图片 URL `doc-cover-url` + 应用 `doc-cover-apply`、上传 `doc-cover-upload`、移除 `doc-cover-remove`）；图标按钮（`docs-icon-toggle`）打开图标选择器（`doc-icon-picker`：分类 `doc-icon-category-*`、搜索 `doc-icon-search`、大小 `doc-icon-size-*`、位置 `doc-icon-position-*`、移除 `doc-icon-remove`，默认标题左侧） |
| 文档锁定 | 顶栏锁按钮（`data-testid="docs-lock-toggle"`）锁定 / 解锁；锁定后显示只读横幅（`docs-locked-banner`）与「解锁」（`docs-unlock`，确认弹窗），正文只读，评论 / 版本 / 导出 / 复制 / 打印仍可用 |
| 模板库 | 首页「新建文档」打开弹窗（`data-testid="docs-template-catalog"`）：按 6 个分类分组（`docs-template-category-<id>`），每类显示模板卡片（`docs-template-card`），另有空白文档（`docs-template-blank`）；点击模板按 Markdown 初始化 20 套模板之一 |
| 公式块 | `/公式`、`+` 菜单或块菜单转换插入（`data-testid="doc-equation-block"`）；点击渲染区或「编辑公式」打开弹层（`data-testid="doc-equation-edit"`），输入 LaTeX（`doc-equation-input`）实时预览（`doc-equation-preview`），保存/删除 |
| 行内公式 | 格式栏 Σ（`data-testid="doc-inline-equation"`）在光标处插入行内公式；点击正文中的公式胶囊打开同一编辑弹层 |
| 提及 | 在段落/标题输入 `@` 弹出菜单（用户项 `data-testid="doc-mention-user"`、文档项 `data-testid="doc-mention-doc"`、提醒项 `doc-reminder`，最多 8 篇文档），选择后插入胶囊；@文档 点击在办公套件内打开该文档，@用户 仅提示 |
| 脚注 | 格式栏 `¹`（`data-testid="doc-footnote"`）或 `/脚注` 在光标处插入；正文显示上标序号，点击打开编辑弹层（`doc-footnote-dialog`：`doc-footnote-text` / `doc-footnote-submit` / `doc-footnote-delete`）；文档末尾自动生成只读脚注区（`docs-footnotes`、条目 `docs-footnote-item`） |
| 日期提醒 | 输入 `@` 后选「提醒」（`data-testid="doc-reminder"`）或空段落输入 `/提醒` 打开弹层（`doc-reminder-dialog`：`doc-reminder-at` 日期时间、`doc-reminder-text` 说明、`doc-reminder-submit` / `doc-reminder-delete`）；正文显示胶囊「⏰ 时间 · 文本」，过期未完成标红，**单击切换完成**（已完成置灰删除线）、**Shift+点击打开编辑弹层修改 / 删除** |
| AI 写作助手 | 格式栏「✨ AI」（`data-testid="docs-ai-toggle"`）打开面板（`docs-ai`）：**六个动作按钮（`docs-ai-summarize` / `docs-ai-continue` / `docs-ai-polish` / `docs-ai-translate` / `docs-ai-outline` / `docs-ai-rewrite`，按共享选项列表生成；改写无选区时禁用并提示「改写需要先在正文选中文字」）**、可选指令（`docs-ai-instruction`）、Markdown 结果预览（`docs-ai-result`）、「插入到文末」（`docs-ai-insert`，生成大纲后常用）/「替换选中内容」（`docs-ai-replace`，需打开面板前有选区）/「复制」（`docs-ai-copy`）；请求中 loading（`docs-ai-loading`）、错误提示（`docs-ai-error`）、关闭（`docs-ai-close`）；润色 / 翻译 / 改写自动带入打开面板时选中的文本（改写选区 ≤2000 字） |
| 整篇翻译 | 格式栏「✨ AI」面板底部「整篇翻译生成副本」区块（`data-testid="docs-translate-panel"`）：目标语言下拉（自动判断 / 英文 / 中文，`docs-translate-target`）、可选译文标题（`docs-translate-title`，≤200，留空用 AI 翻译标题或原标题 + 语言后缀）、「整篇翻译」按钮（`data-testid="docs-translate"`）；翻译中显示 `docs-translate-loading`，错误显示 `docs-translate-error`（中文）；成功后先 flush 保存当前文档、toast 提示并**直接打开新文档**，文档列表显示「译文」徽标（`doc-translated-badge`），编辑器标题区显示「译文 · 英文/中文」徽标（`doc-translated-chip`，点击回到原文） |
| 页眉 / 页脚 | 顶栏 `📐` 页面设置（`docs-page-setup`）里填写页眉（`docs-page-header`）/ 页脚（`docs-page-footer`），支持 `{title}` `{page}` 变量；屏幕编辑态不显示，打印 / 导出时生效 |
| 关闭面板 | `Esc` |


## 2. 目录与模块

```
server/apps/docs/
  model.ts     内容模型、规范化与上限保护（表格 merges/headerColumn/colWidths/cellStyles、文件与内嵌块、目录块、子页面列表块、`DocContent.parentId`、分栏 2–5 栏 + widthRatios、页面设置与页眉页脚、公式块/行内公式、提及、图片宽度/对齐/说明、**图片 crop / mask、`DocContent.meta {lock, iconSize, iconPosition}` 与 `isDocLocked` / `clearDocLock`**；**Batch 5：行内脚注 `footnote` / 日期提醒 `reminder` 规范化（文本上限、时间范围校验 `sanitizeReminderAt`、`formatReminderAt`、`reminderOverdue` / `reminderLabel`）、`collectFootnotes` 按阅读顺序编号**；**Batch 6：图片区域评论锚点 `ImageCommentRect` / `ImageCommentAnchor` 与规范化 `sanitizeImageCommentRect`（0–1 收敛、w/h ≥2%）、`sanitizeImageCommentAnchor` / `parseImageCommentAnchor`（坏 JSON 容错）与 `imageCommentAnchorLabel` 中文描述**；**Batch 7：评论 @提及 token `CommentMention` / `CommentBodyPart` 与 `serializeCommentMention`（转义 `\` `}` `{` 空格 / 圆括号）、`parseCommentMentionToken` / `parseCommentMentions`（规范化 + 非法降级 + 数量上限）、`splitCommentBodyParts` / `commentMentionsToPlainText`；评论正文上限 `MAX_COMMENT` 2,000 → 4,000**；**Batch 8：评论图片附件 `CommentAttachment {url, mime, size, name}` 与 `MAX_COMMENT_ATTACHMENTS`（4）/ `MAX_COMMENT_ATTACHMENT_SIZE`（5MB）/ `COMMENT_ATTACHMENT_MIMES`、`sanitizeCommentAttachment`（本地 URL + MIME + size 校验）、`sanitizeCommentAttachmentUrl` / `commentAttachmentMimeFromUrl`、`parseCommentAttachmentDataUrl`（data URL → 精确字节数）、`parseCommentAttachments`（坏 JSON / 坏条目容错）、`commentAttachmentsLabel`；`CommentMention` 增加 `{kind:"all"}`（@所有人 token `@{all}`，`parseCommentMentionToken` / `serializeCommentMention` / `commentMentionLabel` 同步）**）、大纲/目录提取、纯文本/字数统计、页眉页脚变量替换、块树操作；**Batch 10：目录块显示设置 `TocConfig` / `tocConfigOf` / `filterTocEntries` / `TOC_LEVELS` / `TOC_STYLES` / `normalizeTocLevels` / `normalizeTocHiddenHeadings`（≤30 条 / 单条 ≤200）/ `normalizeTocStyle` / `tocFieldsFromConfig`（缺省值不写回，旧块零配置兼容），`cloneBlockTree` 深拷贝 levels / hiddenHeadings 数组**；**Batch 14：评论富文本 `CommentRichTextSegment` / `CommentRichTextParse` 类型与纯函数 `parseCommentRichText`（受限 Markdown 子集：粗 / 斜 / 删除线 / 行内代码 / http(s) 链接 / 换行 + @提及共存，反斜杠转义、同行闭合、不做深层嵌套、非法链接与未闭合标记降级纯文本）、`commentRichTextLength`（可见长度）、`commentRichTextToPlainText`、`isCommentLinkUrl` 与上限 `MAX_COMMENT_LINK_URL`（2048）/ `MAX_COMMENT_RAW`（8000）；`DocComment.body` 存储 Markdown 原文，旧纯文本评论兼容**；**Batch 15：`MAX_HEADING_LEVEL`（6）/ `HEADING_LEVELS` / `clampHeadingLevel`、heading `level` 1–6 规范化、`TOC_LEVELS` 扩到 1–6、`DocPageSetup` / `normalizePageSetup` / `effectivePageSetup`（旧 `page.header/footer` 回退）/ `sanitizeStartPage` / `pageSetupLabel` / `hasPageSetupContent`、`normalizeDocContent` 保留 `pageSetup`**
  ai.ts        **AI 写作助手（Batch 5 / 8）**：`runDocsAi(store, input, runner?)` 复用 Heron 已配置模型（`getModels` / `resolveModel` / `hasApiKey` / `hasProviderEnv`）；纯函数 `buildDocsAiPrompt`（summarize / continue / polish / translate，输入 ≤20k、低 temperature、target 语言推断；**Batch 8 增加 outline（整篇 → 大纲）与 rewrite（只使用选区、≤2000 字）**）与 `cleanAiOutput`（去围栏 / 寒暄 / 折叠空行）、**`cleanOutlineOutput`（大纲输出清洗：只保留标题行，纯列表转 `## 标题`，兜底原样）**、**`MAX_AI_REWRITE_CHARS` / `DOCS_AI_REWRITE_EMPTY_MESSAGE` / `DOCS_AI_REWRITE_TOO_LONG_MESSAGE` 与 `ai_bad_selection`**；未配置模型 / 非法 action / 改写缺选区或超长 / 超时 / 上游失败都返回中文错误；测试可注入 fake `runner` 避免真实网络调用；**Batch 11：`createDocsAiRunner(store, {timeoutMs})` 复用同一套模型解析并支持自定义超时（整篇翻译 60s），`createAgentRunner` 超时参数化**
  ask.ts       **与文档对话（Ask AI，Batch 13）**：`runDocsAsk(store, db, docId, {question, selection?, history?, insert?}, runner?)`（只读，不写库 / 不推进 revision）→ `extractAskChunks`（按阅读顺序提取正文 / 标题 / 表格 / 代码 / 引用 / 高亮块 / 折叠块 / **分栏栏内块** / 脚注 / 提醒 / 图片说明为可引用文本块，`blockId` 可映射回块）→ `tokenizeAskQuestion`（中文 2-gram + 英文单词、NFKC / 小写、中英文停用词过滤、≤48 个）→ `rankAskCitations`（关键词命中次数 ×100 + 位置权重 0–20，取 ≤5 个引用块、每块 `truncateAskCitation` ≤800 字符；无命中退回开头块）→ `buildDocsAskPrompt`（引用块编号 `[n] 块 blk_x`、选区、最近 6 轮历史 / 总预算 12,000）→ `cleanAskAnswer`（复用 `cleanAiOutput`，去围栏 / 寒暄、≤20k）；`normalizeAskQuestion` / `normalizeAskHistory`（最近 6 轮 / 每条 ≤4000）/ `normalizeAskSelection`（≤4000）；`MAX_ASK_QUESTION_CHARS` / `MAX_ASK_CONTEXT_CHARS`（20,000）/ `MAX_ASK_CITATIONS`（5）/ `MAX_ASK_CITATION_CHARS`（800）/ `MAX_ASK_HISTORY_*` / `DOCS_ASK_TIMEOUT_MS`（30s）与中文错误文案；`setDocsAskRunner(store, runner)` 提供不触网的测试注入
  translate.ts **整篇 AI 翻译生成副本（Batch 11）**：`runDocsTranslate(store, db, docId, {target,title,expectedRevision}, runner?)` 读取 `contentToMarkdown` → `buildDocsTranslatePrompt`（保留标题层级 / 列表 / 表格 / 代码块 / 链接，公式 / 脚注 / 提醒 / 提及 token 原样保留，首行输出 `# 译文标题`）→ `cleanTranslatedMarkdown`（去围栏 / 寒暄 / CRLF、补齐未闭合 ``` 与 `$$`、输出上限 60k 不截断 20k）→ `splitTranslatedTitle` → `markdownToBlocks` → `createDoc` 创建副本（标题优先级显式 > AI 标题 > 原标题+（英文/中文），parentId / 文件夹 / 图标 / 封面 / 页面设置继承，`content.meta.translatedFrom` 记录来源，revision=1，原文不写库）；`collectTranslationStructure` / `translationWarnings`（结构 token 丢失提示）、`collectTranslateDowngradeWarnings`（分栏 / 合并表格 / 附件 / 内嵌 / 图片裁剪 / 目录 / 子页面列表降级提示）、`resolveTranslatedTitle` / `resolveTranslateTarget` / `translateTitleSuffix`；输入 ≤20k（400 `ai_too_long`）、空文档 400 `ai_empty`、未配置模型 400 `ai_unavailable`、失败 / 超时 502 `ai_failed` / `ai_timeout`；`setDocsTranslateRunner(store, runner)` 提供不触网的测试注入、`expectedRevision` 过期抛 409（不创建副本）
  diff.ts      版本对比纯函数：块树拍平（含折叠子块 / 分栏栏内块）→ 按块 id 做 LCS 配对 → same/modified/added/removed；modified 块的行内 token 级文本 diff（公共前后缀裁剪 + LCS，超长自动降级为整段替换）
  tree.ts      页面树纯函数：parentId → 森林（孤儿 / 自引用 / 环 / 超深自动提升为根，深度上限 5）、祖先链 / 层级 / 子树高度（供服务层写入校验与首页树视图共用）
  templates.ts **模板库（Batch 4）**：`DOC_TEMPLATE_CATEGORIES`（6 分类）+ `DOC_TEMPLATES`（20 套 Markdown 模板，含标题/章节/表格/待办/引用）+ `templatesByCategory` / `findDocTemplate`，供 `GET /docs/templates` 与前端分类弹窗共用
  import-docx.ts  Word（.docx）导入：自写 ZIP 读取（中央目录 + `inflateRawSync`）、base64 / 用户工作区路径读取（防穿越）、`document.xml` / `numbering.xml` / `document.xml.rels` / `core.xml` 解析为块模型 + 中文 warnings
  highlight.ts 零依赖代码高亮：14 种语言的轻量词法扫描（token 分类 + HTML 转义 + 内联样式导出 CSS）
  markdown.ts  blocks ⇄ Markdown 双向转换（颜色/背景/高亮用内联 HTML 保真，目录导出为带 anchor 的链接列表，分栏降级为按栏分段，附件/内嵌降级为链接，公式 `$$…$$`/`$…$` 往返，@文档 mention 链接往返；图片裁剪不写入 Markdown；**Batch 5：脚注 `[^n]` 标记 + 文末定义（重复标签指向同一脚注、嵌套折叠块里也能还原）、日期提醒 `@reminder(at\|文本)`（`\\` / `\|` / `)` 转义往返）**；**Batch 10：目录块导出按块设置过滤层级 / 隐藏标题，`docToMarkdown` 把正文标题整体降一级时向目录传入原始标题层级（`options.toc`），样式统一降级为嵌套链接列表**）
  service.ts   CRUD、块级操作、replace-text、评论线程（parent_id 幂等迁移）、**图片区域评论锚点（Batch 6：`anchor_json` 列幂等迁移、创建时校验 image 块 / rect 规范化 / 回复继承根锚点 / 读取容错旧数据与坏 JSON）**、**Batch 7 评论 @提及规范化（`parseCommentMentions` 统一处理创建 / 修改：合法 token 重新序列化、非法 token 降级纯文本、正文 ≤4000）**、**Batch 8 评论图片附件（`attachments_json` 列幂等迁移；`normalizeCommentAttachments(store, raw)` 校验数量 / 大小 / MIME / URL，data URL 经 `saveImageUpload` 落盘后规范化，有 store 时读取磁盘真实文件（存在性 / MIME / size）；非法返回 400 `bad_comment_attachment`；创建与回复都可带，PATCH 不改附件）**、版本与**版本对比**、**页面树 parentId 校验 / 子页面 / tree**、回收站（删除父页面时子页面提升为根）、统计、搜索、页面设置 PATCH、**Word 导入**、**文档锁定（`locked` 元信息 + 正文写 403 `locked` 守卫 + `forceUnlock` 显式解锁；评论/版本/元信息不受影响）与图标偏好 meta**；所有写操作在同一事务内校验并推进 revision（乐观并发）；**Batch 14：评论创建 / 回复 / 编辑统一走 `prepareCommentRichBody`（原始 >8000 字符 400「评论正文过长」、`parseCommentRichText` 规范化、非法格式 / 非法链接中文 `warnings[]`）；`toComment` 读取时附带 `segments`（`CommentRichTextSegment[]`），`addComment` / `updateComment` 返回 `warnings`；`DocComment.body` 存储 Markdown 原文，旧纯文本评论兼容**；**Batch 15：`PATCH /docs/:id {pageSetup}` 局部补丁（首次写入带入旧 `page.header/footer`、`pageSetup:null` 清除、expectedRevision 409），`createDoc` / `duplicateDoc` / 翻译副本保留 `pageSetup`**
  export.ts    Markdown / HTML / DOCX 生成与落盘（高亮内联 span、合并单元格、表头/列宽/单元格样式、目录锚点、分栏比例并排、附件/内嵌、页面设置、本地图片内联/降级；公式 KaTeX HTML + 内联 KaTeX CSS、提及胶囊、图片宽度/对齐/说明、**图片裁剪 / 蒙版容器 HTML、封面横幅与图标、Markdown emoji 标题前缀 + 封面注释、DOCX 裁剪降级说明**、HTML 打印页眉页脚与 @page 页码；DOCX Header/Footer + PAGE 页码域、公式纯文本、提及链接；**Batch 5：HTML 脚注上标链接 + 文末编号列表（`#fn-n` / `#fnref-n`）、提醒胶囊（过期/完成样式）、DOCX 上标数字 + 文末脚注列表（降级注明）与提醒纯文本**）；**Batch 10：目录块按块上的 levels / hiddenHeadings 过滤条目并渲染 style（bullet `<ul>` / numbered + plain `<ol>` + CSS 计数）与 showPageNumbers（`data-page-numbers="1"` + 打印 `target-counter(attr(href), page)` 真实页码）；DOCX 目录按设置过滤并用数字编号前缀，不写页码域**）；**Batch 15：heading 导出 HTML `h2`~`h6`（H5/H6 样式 + `toc-level-5/6`）、DOCX `Heading1`–`Heading6`、Markdown 标题降级后最高 H6；`pageSetup` 页眉 / 页脚 / 页码（`@page` 页码边距盒按 showPageNumbers 条件输出、`@page:first` startPage 偏移、固定页眉页脚容器、DOCX Header/Footer + PAGE 域 + `w:pgNumType`）、`MARKDOWN_PAGE_SETUP_NOTICE` / `pageSetupExportNotice`**
  uploads.ts   图片上传（data URL / 用户工作区文件）与**通用文件上传**（20MB、白名单扩展名、magic/HTML/可执行内容校验、文件名安全）→ files/office-uploads；鉴权读取（白名单 + 目录逃逸校验）
  routes.ts    /api/office/docs 全部 HTTP 端点 + /api/office/uploads、/api/office/uploads/file、/api/office/files/:name（Batch 3 增加 `/docs/tree`、`/:id/subpages`、`/:id/versions/:vid/diff`、`/docs/import-docx`；**Batch 4 增加 `/docs/templates`，块删除/复制与版本恢复支持 body `forceUnlock`；Batch 5 增加 `POST /docs/:id/ai`（AI 只读、不写库；未配置 400 `ai_unavailable`、非法 action 400、上游失败 502）**；**Batch 6 评论端点 `POST` 接受可选 `anchor`（图片区域），`GET` 每条评论返回 `anchor`（旧评论无该字段）**；**Batch 7 评论 `POST` / `PATCH` 正文支持 @提及 token（服务层规范化后存储），GET 原样返回规范正文；无新增端点**；**Batch 8 评论 `POST` 接受可选 `attachments`（≤4 张图片，单张 ≤5MB；对象或本地 URL / data URL 字符串），GET 每条评论返回 `attachments`（旧评论无该字段），PATCH 不改附件；AI 端点 action 增加 `outline` / `rewrite`，`ai_bad_selection` 映射 400；无新增端点**；**Batch 9 增加 `PATCH /docs/:id/tree`（页面树拖拽移动 / 同级排序，严格中文 400，复用 expectedRevision 409），`GET /docs/:id/subpages` 支持 `?depth=2` 返回一层孙页面，`PATCH /docs/:id` 与 `docs_update_meta` 支持 `treeOrder`；无新表 / 无新列**）；**Batch 11 增加 `POST /docs/:id/translate`（整篇翻译生成副本：成功 201 返回 `{item, warnings, sourceDocId, translatedTitle, stats, model}`，未配置 / 空 / 超长 400，AI 失败 / 超时 502，expectedRevision 过期 409，原文不写库）**；**Batch 13 增加 `POST /docs/:id/ask`（与文档对话 / Ask AI：只读检索 + 模型回答，body `{question, selection?, history?, insert?}`，成功 200 返回 `{answer, model, citations, usedChars}`；问题非法 / 未配置 400，空 / 超长文档 400，失败 / 超时 502，不写库 / 不推进 revision）**）；写端点读取 expectedRevision 并把 409 / 403 原样返回前端；**Batch 15：`PATCH /docs/:id` 支持可选 `pageSetup`（局部补丁 / null 清除），`GET /docs/:id/export?format=md` 在有页面设置时返回 `X-Office-Docs-Notice`（URL 编码中文提示），同端点 DOCX/HTML 不新增端点****Batch 14：评论 GET / POST / PATCH 返回每条评论的 `segments`（`parseCommentRichText` 解析），评论写响应顶层带中文 `warnings[]`（非法格式 / 非法链接降级提示），PATCH 正文编辑沿用 `revisionBody` 的 expectedRevision 409；无新增端点（`GET/POST /comments`、`PATCH/DELETE /comments/:commentId` 保持不变）**
  tools.ts     30 个 docs_* Agent 工具（Batch 3 新增 docs_compare_versions / docs_import_docx；**Batch 4 不新增工具：block schema 增加 image `crop` / `mask`，`docs_update_meta` 增加 `locked`，10 个内容写工具增加可选 `forceUnlock`，docs_read 汇报锁定状态**；**Batch 5 不新增工具：SPAN_SCHEMA 增加 `footnote` / `reminder` 行内字段，docs_read 以 `[脚注]` / `⏰…` 展示**；**Batch 6 不新增工具：docs_add_comment 增加可选 `anchor {blockId, rect}`，docs_list_comments 展示图片区域描述**；**Batch 7 不新增工具：docs_add_comment 正文接受 @提及 token（工具返回「@提及 N 处」），docs_list_comments 把 token 转成 @名字/@标题 纯文本展示**；**Batch 8 不新增工具：docs_add_comment 增加可选 `attachments`（图片 URL 数组，≤4 张；data URL 由服务层落盘），工具返回「图片附件 N 个」，docs_list_comments 显示「图片附件 N 张」；docs_add_comment 描述补充 `@{all}`（@所有人）；AI 生成大纲 / 改写仍只走 HTTP 不暴露工具**；18 个写工具支持可选 expectedRevision（Batch 11 起 19 个，新增 `docs_translate`）；**Batch 10 不新增工具：BLOCK_SCHEMA 增加目录块 `levels`（number[]）/ `hiddenHeadings`（string[]）/ `showPageNumbers`（boolean）/ `style`（bullet/numbered/plain），docs_read 的目录块详情汇报「层级 / 隐藏 N 项 / 显示页码 / 样式」**；**Batch 11 新增 `docs_translate`（`docId` / `target` / `title` / `expectedRevision`：整篇翻译并生成新文档副本，返回新文档 id、标题、块数 / 字符数 / 字节统计与结构 warnings；未配置模型 / 空文档 / 超长返回中文 isError，版本冲突返回中文 isError），写工具统一走 expectedRevision 守卫**；**Batch 13 不新增工具：与文档对话（Ask AI）只走 `POST /docs/:id/ask` HTTP 端点（只读、检索引用后让模型回答），30 个工具与 spec 预算（实测 18,562 ≤ 21,600）不变**）；**Batch 14 不新增工具：`docs_add_comment` / `docs_list_comments` 描述与 `body` 参数补充评论富文本规则，`docs_list_comments` 用 `commentRichTextToPlainText` 按纯文本展示、`docs_add_comment` 用 `parseCommentRichText` 统计提及并回显服务层中文 `warnings`；30 个工具、spec 实测 18,599 ≤ 22,400**；**Batch 15 不新增工具：BLOCK_SCHEMA 的 `level` 描述改为「标题层级 1-6」、`levels` 描述改为 1-6 子集，`docs_get_outline` / `docs_read` 描述改为 H1-H6，`docs_update_meta` 增加可选 `pageSetup`（页眉 / 页脚 / 页码）并在摘要中用 `pageSetupLabel`，`docs_export` 的 Markdown 导出追加 `pageSetupExportNotice` 中文提示；30 个工具、spec 实测 18,828 ≤ 22,400**
  manifest.ts  docsApp（OfficeApp 接口）+ office_docs 插件清单（**v1.11.0**，30 个工具；Batch 6 描述补充图片区域评论标注；Batch 7 描述补充评论 @提及与长图（PNG）导出、worker 指令补充评论 token 格式；Batch 8 描述补充评论图片附件与 @所有人、worker 指令补充 `attachments` / `@{all}` 用法；Batch 9 描述补充块多选批量操作与页面树拖拽排序、worker 指令补充 `treeOrder` / `showDepth` / `hideEmpty` 用法；Batch 10 描述补充目录导航组件设置与智能排版、worker 指令补充 `levels` / `hiddenHeadings` / `showPageNumbers` / `style` 用法；Batch 11 描述补充整篇 AI 翻译生成副本，worker 指令补充 `docs_translate` 用法与译文限制；**Batch 13 描述补充与文档对话（Ask AI：确定性关键词检索 ≤5 个引用块后由模型基于引用回答），worker 指令补充「Ask AI 是只读 HTTP 端点、不暴露 Agent 工具」**；**Batch 15 描述补充 H1-H6 标题与标题折叠、`pageSetup` 页眉页脚页码，worker 指令补充 `pageSetup` 用法与 Markdown 导出限制**）

web/src/apps/office/docs/
  index.tsx    导出 OfficeHome / OfficeEditor（套件外壳 lazy 加载）并引入 KaTeX 官方样式表（`katex/dist/katex.min.css`）
  Home.tsx     列表页（文件夹、视图、搜索、行内操作、**页面树区块**：按 parentId 递归 / 折叠 / 点击打开；**新建文档弹窗从 `GET /docs/templates` 拉取 20 套模板并按 6 分类分组渲染**；**Batch 11：文档行按 `meta.translatedFrom` 显示「译文」徽标 `data-testid="doc-translated-badge"`，tooltip 显示「译自 doc_xxx（英文/中文）」**）
  Editor.tsx   编辑器外壳（内部 DocEditor 以文档 id 为 key，@文档 提及可在套件内切换文档；标题/图标/封面、格式栏含 Σ 行内公式与**格式刷**、菜单、评论/版本（含对比视图）/大纲面板、自动保存、撤销、打印、页面设置含页眉页脚、分栏操作、附件上传、内嵌弹窗、查找替换条、快捷键面板、公式编辑弹层、@提及菜单、**新建子页面**；**Batch 4：分类 emoji 图标选择器 + 封面库（预设 / URL / 上传 / 移除）、图片裁剪弹层（四边滑杆 / 数字 / 实时预览 / 蒙版 / 重置）、文档锁定顶栏按钮 + 只读横幅 + 解锁确认 + StaticBlocks 只读渲染 + 本地 meta 同步**；**Batch 5：格式栏 ¹ 脚注按钮 + ✨ AI 面板（动作 / 指令 / Markdown 预览 / 插入文末 / 替换选区 / 复制）、脚注编辑弹层、提醒弹层（@ 菜单与 `/提醒` 入口）、点击脚注上标编辑、点击提醒胶囊切换完成、文末脚注区、文档级脚注编号 memo**；**Batch 6：图片区域评论状态（`comments` / `imageCommentPins` memo / `addImageComment` / `openImageComment` / `locateImageComment` / `imageFlash` 闪烁矩形 / `commentHighlight` 面板高亮）与 bridge 桥接、锁定时 StaticBlocks 也传 `commentBridge` 显示标记**；**Batch 7：导出长图状态（`imageExporting` / `imageSourceWidth` / 隐藏只读渲染源 `doc-long-image-source` / `startLongImageExport` / 导出 effect：flush 保存 → `exportLongImage` → 中文成功 / 失败提示 / loading 覆盖层）、`katex/dist/katex.min.css?raw` 供 SVG 内联公式样式、CommentsPanel 传入 `onOpenDoc={openMentionDoc}`**；**Batch 8：AI 面板六动作（`docs-ai-outline` / `docs-ai-rewrite` 由共享选项列表生成，改写无选区时禁用并提示）、`runAi` 发送前 `validateDocAiRequest` 校验、结果区与「插入到文末 / 替换选中内容」行为不变**；自动保存带 expectedRevision，409 时自动刷新；**Batch 10：目录块设置弹层 `TocSettingsMenu`（`doc-toc-settings`：层级多选 / 隐藏标题选择 + 手动添加 / 页码 / 样式 / 实时预览 / 恢复默认，`openTocSettings` / `applyTocSettings` / `withTocSettings`）、格式栏「排版」按钮（`docs-smart-format`）与排版报告 `SmartFormatReport`（`docs-smart-format-report`：统计 `docs-smart-format-stat-*` / 变更预览 / 表格裁剪开关 `docs-smart-format-trim-tables` / 应用 `docs-smart-format-apply` / 撤销 `docs-smart-format-undo`），应用只做一次 `mutateContent`（一次撤销快照 + 一次自动保存 PATCH）**；**Batch 11：整篇翻译状态（`translateTarget` / `translateTitle` / `translateLoading` / `translateError`）与 `runWholeDocTranslate`（先 flush 保存 → `docApi.translateDoc` → toast 后 `onOpenDoc` 直接打开新文档；失败中文提示）、AI 面板「整篇翻译生成副本」区块（`docs-translate-panel` / `docs-translate-target` / `docs-translate-title` / `docs-translate` / `docs-translate-loading` / `docs-translate-error`）、标题区「译文 · 英文/中文」徽标（`doc-translated-chip`，点击打开原文）**）；**Batch 12：顶栏「▶ 演示」入口（`docs-present`）与 `openPresent`（先清浮层 / 取消格式刷与块多选 → `await flushSave(true)` → 打开 `DocPresenter`）、`presentOpen` 状态与退出回调；演示组件用 createPortal 挂到 body，不改编辑器正文**）；**Batch 15：`foldedHeadingIds` / `toggleHeadingFold`（会话级折叠状态，不写库）、`heading-fold` 按钮桥接、H1–H6 菜单（`HEADING_LEVELS`）、`changePageSetup`（写 `content.pageSetup`，随自动保存 PATCH 带 expectedRevision）与页面设置浮层页眉 / 页脚 / 页码开关 / 起始页 `docs-page-header` / `docs-page-footer` / `docs-page-numbers` / `docs-page-start`、打印注入 `pageSetupPrintCss(setup)`、`katex…` 提示**）
  ai.ts        **AI 面板前端纯逻辑（Batch 5 / 8）**：`DOCS_AI_ACTION_OPTIONS`（**六个动作按钮元数据，Batch 8 增加生成大纲 / 改写，`requiresSelection: true` 标记改写**）、`buildDocAiRequest`（限长 / 去空 / 目标语言，接受 6 个动作）、**`validateDocAiRequest`（改写必须有选区且 ≤2000 字，返回中文提示）**、**`MAX_AI_REWRITE_CHARS = 2000`**、`renderAiMarkdownHtml`（先转义再加标签的轻量 Markdown 预览，防 XSS）、`aiMarkdownToBlocks`（结果按 Markdown 解析成块，供「插入到文末」）
  translate.ts **整篇翻译前端纯逻辑（Batch 11）**：`TRANSLATE_TARGET_OPTIONS`（自动判断 / 英文 / 中文）、`detectTranslateTarget`（按是否含中文推断方向）、`buildTranslateRequest`（auto 不传 target、标题 trim / ≤200）、`translatedFromOf` / `translatedDocBadge` / `translatedFromDescription`（解析 `meta.translatedFrom` 并容错坏数据，供列表「译文」徽标与来源 tooltip）、`translateTargetLabel` / `MAX_TRANSLATE_TITLE` / `TRANSLATED_BADGE_LABEL` / `formatTranslateBytes`
  ask.ts       **与文档对话前端纯逻辑（Batch 13）**：`normalizeAskQuestion` / `validateAskQuestion`（空 / >2000 字中文提示）、`normalizeAskHistory`（最近 6 轮 / ≤12 条 / 每条 ≤4000）、`historyFromAskMessages`（错误气泡不进入历史）、`buildDocsAskRequest`（问题 trim、空选区 / 空历史不发送、`insert:false` 只读语义）、`citationSnippet`（引用片段 ≤160 字）、`citationIndexLabel`（「引用 n」）与 `MAX_ASK_*` 常量（与服务端一致）；Editor 接线：顶栏 `docs-ask-toggle`（💬 问 AI）与 AI 面板入口 `docs-ai-open-ask` 打开面板，打开时捕获选区、发送前 `await flushSave(true)`（服务端从最新 blocks 检索）、插入回答走一次 `mutateContent`（一次撤销快照 + 一次自动保存带 expectedRevision），引用点击用 `scrollToBlock` + `.doc-block-cite-flash` 定位高亮
  AskPanel.tsx **与文档对话面板（Batch 13）**：复用共享 `Modal` 的聊天式界面（消息列表 / 用户与助手气泡 / 空态 `docs-ask-empty` / 输入框 Enter 发送与 Shift+Enter 换行 + 输入法组合不拦截 / 发送中 loading / 错误 / 清空对话 / 选区标签 / 引用块列表 / 插入文末与光标后 / 复制）；状态由 Editor 持有，本组件只做展示与回调，不发 HTTP
  InlineEditor.tsx  单块 contentEditable 富文本（DOM ⇄ spans 序列化；公式/提及/脚注/提醒特殊元素点击与 @ 触发上报；偏移计算把公式按 LaTeX 长度、提及/脚注/提醒按 0 计入；脚注编号由 `footnoteNumbers` 传入；**`readOnly` 支持锁定时只读**）
  blocks.tsx   块渲染与只读预览（StaticBlocks）、代码高亮 + 复制、附件卡片、内嵌 iframe、公式块渲染与编辑入口、图片宽度/对齐/说明工具条与拖拽、**图片裁剪 / 蒙版渲染（容器 + clip-path + 内层偏移）与工具条裁剪 / 蒙版 / 重置按钮、图片裁剪弹层入口**、拖拽、表格增删行列/表头/列宽/单元格样式/合并框选、折叠块、目录块、**子页面列表块**、分栏比例等；**Batch 5：脚注上标 / 提醒胶囊点击上报、StaticBlocks 内部计算脚注编号并透传到嵌套块**；**Batch 6：图片区域评论层（工具条「框选评论」、拖拽框选遮罩、松开弹轻量评论输入框、编号标记 1..n / 已解决 ✓、未解决数量徽标、定位闪烁矩形）与 `StaticCommentBridge` 只读渲染**；**Batch 10：目录块按 `tocConfigOf` + `filterTocEntries` 过滤渲染（`data-style` / `data-levels` / `data-page-numbers`、`doc-toc-marker` 序号 / 项目符号、`doc-toc-settings-toggle` 齿轮、点击标题区域打开设置、`doc-toc-hidden-tag` 隐藏计数），只读渲染 `tocStaticBlock(block, toc)` 同样遵循设置**；**Batch 12：`StaticBlocks` 新增可选 `tocEntries`（全文档目录条目覆盖），演示分页后目录块仍按整篇标题生成；演示时不传 `commentBridge`（不渲染评论标记）**；**Batch 15：标题块折叠按钮 `doc-heading-fold`（`aria-expanded` / `data-collapsed` / 隐藏计数 `doc-heading-fold-count`）、`BlockList` 用 `foldVisibleBlocks` 渲染可见行、`clampHeadingLevel` 渲染 H1–H6；`StaticBlocks` 静态标题支持 H5/H6 样式**
  katex.ts     前端 KaTeX 渲染与 LaTeX 语法校验（`renderEquationHtml` / `validateLatex`，只 import JS 便于 Node 测试；CSS 在 index.tsx 引入）
  highlight.ts 前端版代码高亮（与服务端 highlight.ts 同一套 token 规则；编辑器用 class span，导出用内联样式）
  find.ts      查找/替换纯函数：命中收集（含表格/分栏/代码/附件名）、跨 span 安全替换、全部/单个替换
  image-export.ts **导出长图（Batch 7）**：纯函数 `buildLongImageFilename`（`<标题>-长图.png`，多页带序号，文件名清洗 / 截断 80）、`normalizeLongImageWidth`（360–1600）、`imageExportPlan`（4000px 分页 / 1–2× 缩放 / 画布边长 16384 与 4800 万像素上限 / warning）、`escapeXmlText` / `toXhtml`（XML 兼容：空元素自闭合、`&nbsp;` 归一、去 script / 内联事件）、`longImageCss`（白底深字 + 块 / 表格 / 图片 / 代码高亮样式，按根选择器生成）、`buildLongImageSvg`（foreignObject + viewBox 分页切片）、`svgDataUrl`；浏览器函数 `exportLongImage`（强制加载图片 → 图片 fetch 转 data URL（跨域失败占位）→ iframe 占位 → XMLSerializer → 分段 SVG → `<canvas>` → `toBlob("image/png")` → 连续下载）；不依赖应用主题 CSS 变量、可在 Node 单测纯函数
  format-painter.ts 格式刷纯逻辑：块级格式快照（type/align/indent/level/language）、行内 mark 快照、应用（文本类块间复制类型，非安全类型安全跳过）、选区拆分与精确 mark 覆盖
  smart-format.ts **智能排版（Batch 10）**：纯函数 `planSmartFormat(blocks, {trimTables?})` 返回 `{blocks, changes, stats}`；规则：连续空段落合并 / 文首文末空段落移除、空标题与空引用 / 空高亮块删除、标题 / 段落 / 列表 / 引用 / 高亮块首尾空白清理 + 全角空格折叠、列表缩进收敛（跳跃 >1 → 上一项 +1；0–8）、可选表格末尾空行 / 空列裁剪（同步 colWidths / cellStyles / merges）、折叠块与分栏递归且分栏清空补占位；`normalizeSmartFormatSpans` / `cloneBlockForFormat` 可单测，幂等且不修改入参
  present.ts   **文档演示模式纯逻辑（Batch 12）**：`buildDocSlides(content, {mode, splitLevels, maxBlocksPerSlide, maxSlideHeight})` 分页（按标题 H1/H2 / 自动分页、单页最多块数、估算高度、大块不拆分单独成页并按 `presentContentScale` 缩放、空文档 1 页空页、`subpage_list` 不参与放映、不修改入参）、`DocSlide { blocks, title?, anchorBlockId?, estimatedHeight, scale, oversize? }`；**Batch 15：`normalizePresentSplitLevels` 扩到 1–6、`headingLevelOf` / `HEADING_HEIGHTS` 覆盖 H5/H6**；`estimateBlockHeight` / `estimateSlideHeight` / `isPresentLargeBlock`（`PRESENT_LARGE_BLOCK_TYPES`）/ `presentHeadingText` / `presentBlockText` 估算；`fitScale({availableWidth, availableHeight, designWidth, designHeight, padding, min, max})` 整页等比缩放（1280 × 720 设计页 / 非法输入收敛 min）；`clampSlideIndex` / `moveSlideIndex` / `slideProgress` / `formatPresentCounter` 页码与进度；`presentKeyAction` 键盘映射（→ / 空格 / PageDown、← / PageUp、Home / End、Esc 先关帮助再退出、F、?、P，带修饰键 / 输入态不拦截）；`createAutoplayState` / `startAutoplay` / `pauseAutoplay` / `toggleAutoplay` / `seekAutoplay` / `setAutoplayInterval` / `tickAutoplay`（假时间 tick 纯状态机，5/10/20 秒，最后一页停止）与 `AutoplayState`；`slideFootnotes`（当前页脚注按页内顺序 1..n 重新编号）、`presentTocEntries`（全文档目录）、`PRESENT_HELP_ITEMS` / `PRESENT_MODES` / `PRESENT_MODE_LABELS` / `AUTOPLAY_INTERVALS` 常量
  present-view.tsx **演示组件（Batch 12）**：`DocPresenter({title, content, onClose})` 通过 `createPortal` 挂到 `document.body` 的全屏遮罩（`data-testid="docs-present-overlay"`，`requestFullscreen` 失败时固定遮罩兜底）；顶部 HUD（标题 / 页码 / 分页模式切换 / H2 开关 / 帮助 / 全屏 / 退出）、1280 × 720 设计页 + `fitScale` 缩放（页面 `data-testid="docs-present-page"`）、`StaticBlocks` 只读渲染 + `tocEntries={tocEntries}`、本页脚注区（`docs-present-footnotes`）、底部进度条（`docs-present-progress`）与自动播放开关 / 间隔（`docs-present-autoplay-toggle` / `docs-present-autoplay-interval`）、帮助浮层（`docs-present-help-panel`，`PRESENT_HELP_ITEMS`）；window 捕获层键盘监听在组件卸载时移除，自动播放用 250ms 真实计时器驱动 `tickAutoplay`（逻辑本身可单测）；**Batch 15：分页层级勾选 H2 / H3（`docs-present-split-h2` / `docs-present-split-h3`），`data-split-levels` 输出当前层级组合**
  shortcuts.ts 快捷键帮助面板数据（按分类列出真实实现的快捷键）
  ImageDialog.tsx   插入图片对话框（本地上传 + URL 两种方式，`data-testid="doc-image-upload"`）
  panels.tsx   评论面板（线程/回复）、版本历史面板 + **版本对比视图**（左右两栏 / diff 高亮 / 统计 / 从对比恢复）、大纲面板（写操作成功后回传新 revision）；**Batch 6：图片区域评论「图片区域 n」标签 + 缩略矩形（`doc-comment-anchor-tag`）/ 定位按钮（`doc-comment-anchor-locate`）/ `highlightId` 自动滚动高亮（`.highlighted`）/ `refreshToken` 外部新增后重拉列表**；**Batch 7：评论 @提及（`CommentComposer` 输入 `@` 触发 `CommentMentionMenu`（当前用户 + `listDocs` 拉取的最近文档，最多 8 条）、`findCommentMentionTrigger` / `insertCommentMention` 插入 token、`CommentBody` 把正文拆成纯文本 + `doc-comment-mention-user` / `doc-comment-mention-doc` 胶囊、@文档 点击回调 `onOpenDoc`、根评论与回复共用 composer）**；**Batch 8：评论图片附件（`CommentAttachmentPicker`：`doc-comment-attach` 选择 / `doc-comment-attach-input` 上传 / `doc-comment-attach-preview` 缩略图 / `doc-comment-attach-remove` 删除 / 上传中状态；`CommentAttachmentsView` 列表缩略图 `doc-comment-attachment` + 大图预览层 `doc-comment-image-viewer`（Esc / 遮罩 / 关闭按钮）、根评论与回复各自的附件草稿状态、`uploadImage` 上传）；@所有人 菜单项 `doc-comment-mention-all-option` 与胶囊 `doc-comment-mention-all`**；**Batch 14：评论富文本渲染（`CommentBody` 按 `segments` 生成 `<strong>` / `<em>` / `<s>` / `<code>` / `<a target="_blank" rel="noopener noreferrer">` / 提及胶囊 / `<br />`，`data-testid="doc-comment-rich-bold|italic|strike|code|link"`，**不使用 innerHTML**）、格式工具条 `CommentComposer`（`doc-comment-format-bar` + `doc-comment-fmt-bold|italic|strike|code|link`，`applyCommentFormat` 作用于选区、再点取消、空选区占位）、统计 `doc-comment-stats`（`commentRichTextStats`）、评论 / 回复编辑态（`canEditComment`、`doc-comment-edit`、`doc-comment-edit-form` / `doc-comment-edit-input` / `doc-comment-edit-save` / `doc-comment-edit-cancel`，保存走 `updateComment` PATCH 正文，预填 Markdown 原文），新评论记录当前登录用户 author**
  model.ts     前端块树/spans 工具、表格合并网格/列宽/单元格样式、分栏比例、图片宽度收敛/对齐、公式与提及 span 插入/替换/删除、大纲/目录提取（anchor 规则与服务端一致）、字数、HTML 序列化、文件大小/类型、复制文本、**图片裁剪 / 蒙版规范化与渲染样式（`normalizeImageCrop` / `imageCropStyles` / `cropEdgeMax`）、文档 meta 工具（`isContentLocked` / `iconSizeOf` / `iconPositionOf` / `withDocLock`）**；**Batch 5：脚注 / 提醒规范化与编号（`normalizeFootnote` / `normalizeReminder` / `footnoteNumbering` / `reminderOverdue` / `reminderLabel` / `sanitizeReminderAt` / `formatReminderAt`）、插入 / 更新 / 删除 / 完成切换 / `replaceRangeWithTextInSpans`（AI 替换选区）、`spansToHtml(…, footnoteNumbers)` 与 DOM 还原**；**Batch 6：图片区域评论纯函数（像素 ↔ 0–1 换算 `anchorRectFromPixels` / `anchorRectFromClient`、`normalizeAnchorRect`、`anchorRectToStyle` / `anchorRectCenterStyle`、`anchorRectLabel` / `anchorRegionLabel`、`imageCommentPins` / `imageCommentPinMap` 按图片分组编号）**；**Batch 7：评论 @提及纯函数（`MAX_COMMENT` / `MAX_COMMENT_MENTIONS`、`escapeCommentMentionValue` / `serializeCommentMention` / `parseCommentMentionToken` / `parseCommentMentions` / `commentBodyParts` / `commentMentionsToPlainText` / `commentMentionLabel`，与服务端逐条同规则；`findCommentMentionTrigger` / `insertCommentMention` 供输入菜单使用）**；**Batch 8：评论图片附件纯函数（`MAX_COMMENT_ATTACHMENTS` / `MAX_COMMENT_ATTACHMENT_SIZE` / `COMMENT_ATTACHMENT_MIMES` 与服务端一致、`validateCommentAttachmentFile` 文件校验中文提示、`mergeCommentAttachments` 按上传顺序追加 / 去重 / ≤4 上限、`commentAttachmentName` / `commentAttachmentSizeLabel`）与 `@所有人` 胶囊文本（`commentMentionLabel` → `@所有人`，token `@{all}`）**；**Batch 10：目录块设置纯函数（`TOC_LEVELS` / `TOC_STYLES` / `TOC_STYLE_LABELS` / `DEFAULT_TOC_LEVELS` / `DEFAULT_TOC_STYLE` / `MAX_TOC_HIDDEN_HEADINGS` / `MAX_TOC_HIDDEN_HEADING_TEXT`、`normalizeTocLevels` / `normalizeTocHiddenHeadings` / `normalizeTocStyle` / `tocConfigOf` / `filterTocEntries` / `withTocSettings`，与服务端逐条同规则；`cloneBlockDeep` 深拷贝 levels / hiddenHeadings）**；**Batch 14：评论富文本前端纯函数 `parseCommentRichText` / `commentRichTextLength` / `commentRichTextToPlainText` / `isCommentLinkUrl` 与服务端逐条同规则，`COMMENT_FORMAT_ACTIONS` / `applyCommentFormat`（选区插入标记、再点取消、空选区占位、链接 URL 占位、原始输入 8000 上限）与 `commentRichTextStats`（可见字数 / 片段 / 粗斜删代码链接提及统计）、`canEditComment`（作者 = 当前用户，旧数据「我」视为本人）**；**Batch 15：`MAX_HEADING_LEVEL` / `HEADING_LEVELS` / `clampHeadingLevel`、`headingFoldRange` / `foldVisibleBlocks` / `isBlockHiddenByFold`（折叠纯函数）、`TOC_LEVELS` 扩到 1–6、`extractOutline` / `normalizeTocLevels` 支持 H5/H6，`createBlock` / `convertBlock` 收敛标题层级**
  page.ts      页面设置纯函数（纸张/页边距 mm → CSS px、画布 CSS 变量、打印 @page、页眉页脚文本规范化与变量替换，与服务端 export.ts / model.ts 同一套数值与规则）；**Batch 15：`normalizePageSetup` / `effectivePageSetup`（`pageSetup` 优先 / 旧 `page.header/footer` 回退）/ `sanitizeStartPage` / `pageSetupLabel` / `pageSetupPrintCss`（关闭页码 `@page { @bottom-center { content:none } }` / `@page:first { counter-reset }`）/ `MAX_START_PAGE` / `DEFAULT_SHOW_PAGE_NUMBERS`**
  revision.ts  乐观并发纯逻辑：409 识别、响应 revision 归一化、冲突提示文案（可被 node --test 直接导入）
  api.ts       在线文档 HTTP 客户端（复用共享 request / downloadFile；写请求支持 expectedRevision；图片/文件上传；页面树 / 子页面 / 版本对比；**模板库 `fetchTemplates`、PATCH 支持 locked / iconSize / iconPosition / forceUnlock；Batch 5 `runDocAi`；Batch 6 `addComment` 支持 `anchor` 图片区域**；Batch 7 评论面板复用既有 `listDocs` 拉取 @提及候选、长图导出不新增端点；**Batch 8 `addComment` 支持 `attachments: DocCommentAttachment[]`，复用 `uploadImage` 上传图片；AI 请求体接受 outline / rewrite**；**Batch 11 `translateDoc(id, {target?, title?})` → `POST /docs/:id/translate` 返回 `{item, warnings, sourceDocId, translatedTitle, stats, model}`**）；**Batch 13 `askDoc(id, {question, selection?, history?})` → `POST /docs/:id/ask`，返回 `{answer, model, citations, usedChars}`（只读）**）；**Batch 14 无新端点：`addComment` / `updateComment` 的 `body` 支持评论富文本（Markdown 子集 + @提及，服务端解析），`DocComment` 类型增加可选 `segments`，`updateComment` 继续走 `PATCH /docs/:id/comments/:commentId`**；**Batch 15：`PatchDocBody` 增加可选 `pageSetup`（对象局部补丁 / null 清除），`DocPageSetup` 类型与 `DocContent.pageSetup`**
  types.ts     与后端一致的载荷类型（DocsItem 必带 revision + parentId + **locked**；file/embed/表格样式/分栏比例/公式/提及/图片说明/页眉页脚字段；**图片 crop/mask、DocMeta、模板目录类型；Batch 5 脚注 / 提醒 / AI 请求响应类型；Batch 6 `ImageCommentRect` / `ImageCommentAnchor` 与 `DocComment.anchor`**；**Batch 7 `CommentMention` / `CommentBodyPart` / `CommentMentionParse`**；**Batch 8 `DocCommentAttachment` / `DocComment.attachments`、`CommentMention` 增加 `{kind:"all"}`、`DocsAiAction` 增加 `outline` / `rewrite`**；DocTreeNode / DocVersionDiff；**Batch 10：`TocStyle` 与 `DocBlock.levels` / `hiddenHeadings` / `showPageNumbers` / `style`**；**Batch 11：`DocTranslationTarget` / `DocTranslationMeta` / `DocMeta.translatedFrom`、`DocTranslateRequest` / `DocTranslateResponse` / `DocTranslateStats`**；**Batch 13：`DocAskHistoryMessage` / `DocAskCitation {blockId,text,score}` / `DocAskRequest {question, selection?, history?, insert?}` / `DocAskResponse {answer, model, citations, usedChars}`**）；**Batch 14：`DocCommentRichSegmentKind` / `DocCommentRichSegment {kind,text,url?,mention?}` / `CommentRichTextParse {text,segments,mentions,invalid}` 与 `DocComment.segments?`（旧数据 / 旧客户端忽略即可）**；**Batch 15：`DocPageSetup {headerText?, footerText?, showPageNumbers?, startPage?}` 与 `DocContent.pageSetup?`、heading `level` 1–6、`TOC_LEVELS` 1–6**）
  templates.ts **模板分类元数据（Batch 4）**：`DOC_TEMPLATE_CATEGORIES`（与服务端一致的 6 分类）+ `groupTemplatesByCategory` 分组函数；模板正文由服务端接口下发，不在前端包里重复
  ui.tsx       模态框 / 确认框 / 输入框 + **分类 emoji 选择器（144 个 / 6 类、搜索、大小、位置、移除）与封面库（9 个预设 + URL + 上传 + 移除）**
  docs.css     文档应用样式（仅使用设计 token，适配浅色/深色；含代码高亮 token 配色、附件/内嵌、表格列宽拖拽与样式面板、公式块/行内公式、提及胶囊、图片工具栏与拖拽手柄、页眉页脚打印样式、查找高亮层、快捷键面板、页面树 / 子页面列表 / 版本对比 diff / 格式刷、**图片裁剪 / 蒙版、图标 / 封面选择器、裁剪弹层、文档锁定横幅、模板分类弹窗、Batch 5 脚注上标 / 脚注区 / 提醒胶囊（过期 / 完成）/ AI 面板、Batch 6 图片区域评论（框选遮罩 / 编号标记 / 未解决徽标 / 定位闪烁 / 评论面板锚点标签与缩略矩形）、Batch 7 评论 @提及（胶囊 / 候选菜单 / 输入框布局）与导出长图（隐藏渲染源 / 浮动 loading / spinner / 打印隐藏）、**Batch 8 评论图片附件（输入区缩略图 / 删除按钮 / 上传状态、列表缩略图、大图预览层、@所有人 胶囊）**与 `@media print` 打印样式；**Batch 10：目录设置弹层 / 隐藏标题列表 / 层级与样式按钮 / 实时预览、目录块样式标签与序号 marker、智能排版报告与统计卡片**；**Batch 11：`.doc-translate-panel` / `.doc-translate-controls` / `.doc-translate-loading` / `.doc-translate-error` 与 `.doc-translated-badge` / `.doc-translated-chip`**；**Batch 12：`.doc-present-overlay`（固定全屏遮罩 / z-index 300）与 `.doc-present-hud` / `.doc-present-page`（1280 × 720 设计页 + `transform: scale` 缩放）/ `.doc-present-page-body` / `.doc-present-scaler` / `.doc-present-footnotes` / `.doc-present-progress` / `.doc-present-help` / `.doc-present-btn` 等演示样式（遮罩在 body 下，单独声明深色代码高亮 token，`@media print` 隐藏）**；**Batch 13：`.doc-ask-panel` / `.doc-ask-head` / `.doc-ask-selection-tag` / `.doc-ask-messages` / `.doc-ask-message.user|assistant` / `.doc-ask-bubble` / `.doc-ask-answer` / `.doc-ask-citations` / `.doc-ask-citation` / `.doc-ask-loading` / `.doc-ask-error` / `.doc-ask-notice` / `.doc-ask-input` 与引用定位高亮 `.doc-block-cite-flash` + `@keyframes doc-block-cite-flash`（打印隐藏）**）；**Batch 14：`.doc-comment-format-bar` / `.doc-comment-format-btn`（B / I / S / 代码 / 链接工具条）、`.doc-comment-stats`（输入区字数）、`.doc-comment-rich-bold|italic|strike|code|link`（评论气泡富文本片段）与 `.doc-comment-edit-form`（编辑态，`@media print` 隐藏格式条 / 编辑态 / 统计）**
```

## 3. 数据模型

正文以单列 JSON 存入每用户 SQLite 的 `office_docs.content_json`，索引列
`title / starred / trashed / folder_id / updated_at / text_content / word_count`
用于列表、搜索、回收站。**Round 5 新增 `revision INTEGER NOT NULL DEFAULT 1`**（office.db schema v2）：
每次写操作在同一 SQLite 事务内 +1，是乐观并发的版本令牌；旧数据自动取默认值 1。
版本与评论分别在 `office_doc_versions`、
`office_doc_comments`（Foundation 已建表，应用不新增表）。评论回复串所需的
`office_doc_comments.parent_id`、**Batch 6 图片区域评论所需的 `anchor_json TEXT`（可空 JSON）** 与
**Batch 8 评论图片附件所需的 `attachments_json TEXT`（可空 JSON）**
由本模块在首次访问评论时用 `PRAGMA table_info` 检查列存在后**幂等迁移**
（`ensureCommentThreadSchema`：判列存在 → `ALTER TABLE ... ADD COLUMN`，
并建 `(doc_id, parent_id, created_at)` 索引）——不需要改动 Foundation 的建表 SQL，
旧 `office.db` 也能平滑升级；`anchor_json` / `attachments_json` 为 NULL 或坏 JSON 的旧评论
照常返回（无 `anchor` / `attachments` 字段）。

```ts
interface DocContent {
  schema: 1;
  blocks: DocBlock[];
  page?: DocPage;                   // Round 4：缺省 A4 / 纵向 / normal（旧文档无此字段照常工作）
  parentId?: string;                // Batch 3：父页面 id（页面树；缺省 = 根页面，旧文档无需迁移）
  meta?: DocMeta;                   // Batch 4：锁定 / 图标偏好（旧文档无此字段 = 未锁定 + 默认图标展示）
}

interface DocMeta {
  lock?: boolean;                   // true = 正文只读（服务端拒绝内容写，评论/版本/导出/复制仍可用）
  iconSize?: "sm" | "md" | "lg";   // 标题区图标大小（默认 md）
  iconPosition?: "left" | "top";   // 标题区图标位置（默认 left = 标题左侧）
}

interface DocPage {
  size: "A4" | "A3" | "Letter";
  orientation: "portrait" | "landscape";
  margin: "narrow" | "normal" | "wide";   // 12.7mm / 25.4mm / 38.1mm
  header?: string;                        // Batch 2：≤200，支持 {title} / {page}
  footer?: string;                        // Batch 2：≤200，支持 {title} / {page}
}

interface InlineSpan {
  text: string;
  bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean;
  code?: boolean; highlight?: boolean;
  color?: string; bg?: string;      // CSS 颜色（服务端白名单校验）
  link?: string;                    // http(s) / mailto / #锚点
  equation?: string;                // Batch 2：行内公式 LaTeX（≤2000，与 text 互斥）
  mention?:                          // Batch 2：行内提及（与 text 互斥）
    | { kind: "doc"; id: string; title: string }
    | { kind: "user"; name: string };
  footnote?: { id: string; text: string };                  // Batch 5：行内脚注（text ≤500，与 text 互斥）
  reminder?: { at: string; text?: string; done?: boolean }; // Batch 5：日期提醒（at 本地 ISO 分钟串，text ≤200）
}

type DocBlock = {
  id: string;
  type: "paragraph" | "heading" | "bulleted_list" | "numbered_list" | "todo"
      | "quote" | "callout" | "code" | "divider" | "image" | "file" | "embed"
      | "table" | "toggle" | "bookmark" | "table_of_contents" | "columns"
      | "equation" | "subpage_list" | "quote_container";
  align?: "left" | "center" | "right" | "justify";
  indent?: number;                  // 0-8，列表/引用缩进
  spans?: InlineSpan[];             // 文本类块
  children?: DocBlock[];            // toggle 子块；Batch 16：quote_container 子块（1-20）
  columns?: DocBlock[][];           // 仅 columns 使用：2-5 栏，每栏是一组普通块
  widthRatios?: number[];           // 仅 columns：每栏宽度比例（整数，总和 100）
  level?: number;                   // heading 1-6（Batch 15 从 1-4 扩展）
  checked?: boolean;                // todo
  language?: string; text?: string; // code（language 支持 14 种高亮语言 + text）
  latex?: string;                   // Batch 2：equation 块 LaTeX（≤2000）
  emoji?: string; tone?: string;    // callout
  src?: string; alt?: string;
  width?: number;                   // Batch 2：image 显示宽度百分比 1-100
  caption?: string;                 // Batch 2：image 说明文字 ≤300
  crop?: { top: number; right: number; bottom: number; left: number }; // Batch 4：四边裁剪 0-90%，左右/上下合计 ≤90
  mask?: "rect" | "rounded" | "circle";   // Batch 4：矩形（默认）/ 圆角 / 圆形蒙版
  name?: string; mime?: string; size?: number;     // file（附件：本地上传 URL 或 http(s)）
  kind?: "video" | "web";                          // embed（视频 / 内嵌网页，仅 http(s)）
  header?: boolean; headerColumn?: boolean;        // table：首行 / 首列表头
  rows?: string[][]; colWidths?: number[];         // table（列宽 24-800px）
  cellStyles?: Record<string, { bg?: string; color?: string; align?: Align }>;
  merges?: string[];                // table 合并单元格："A1:B2"（左上:右下，1 基）
  expanded?: boolean;               // toggle 展开；Batch 16：quote_container 折叠子块（缺省展开）
  style?: "bullet" | "numbered" | "plain" | "default" | "note" | "warning" | "tip";
                                    // table_of_contents 条目样式 / Batch 16 quote_container 风格
  url?: string; title?: string; description?: string;        // bookmark / embed / file
}
```

### 评论线程模型

```ts
interface DocComment {
  id: string; docId: string;
  parentId?: string;      // 为空 = 根评论；回复指向根评论（只支持一层回复）
  blockId?: string; anchorText?: string;
  anchor?: ImageCommentAnchor; // Batch 6：图片区域评论锚点（旧评论无该字段）
  attachments?: CommentAttachment[]; // Batch 8：评论图片附件（≤4 张、单张 ≤5MB；旧评论无该字段）
  author: string;
  body: string;           // Batch 14：受限 Markdown 子集 + @提及 token（存储保持 Markdown 原文）
  segments?: CommentRichTextSegment[]; // Batch 14：服务端解析好的渲染片段（GET / 写响应返回；旧客户端忽略）
  resolved: boolean;      // 解决状态属于线程根；回复恒为 false
  createdAt: string; updatedAt: string;
  replies?: DocComment[]; // 列表接口返回：根评论携带全部回复（时间升序）
}

// Batch 6：rect 四值都是相对图片「显示区域」的 0–1 比例（x/y 左上角，w/h 宽高）
interface ImageCommentAnchor {
  blockId: string;                 // 必须是当前文档里存在的 image 块
  rect: { x: number; y: number; w: number; h: number };
}

// Batch 8：评论图片附件（存 office_doc_comments.attachments_json）
interface CommentAttachment {
  url: string;   // 只允许 /api/office/files/<name>.<png|jpg|jpeg|webp|gif>
  mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  size: number;  // 解码后的字节数，1–5MB
  name: string;  // 展示名（≤200，仅用于 alt / title）
}

// Batch 14：评论富文本片段（parseCommentRichText(body).segments 的元素）
type CommentRichTextSegment = {
  kind: "text" | "bold" | "italic" | "strike" | "code" | "link" | "mention";
  text: string;               // mention 是 `@名字` / `@标题` / `@所有人`；link 是显示文字
  url?: string;               // 仅 link：已校验为 http/https
  mention?: CommentMention;   // 仅 mention：结构化提及
};
```

- `POST /comments` 传 `parentId` 即回复根评论；回复自动继承父评论的 `blockId / anchorText / anchor`。
- **Batch 7：评论正文支持 @提及 token**（`@{user:名字}` / `@{doc:文档id:标题}` / `@{all}`，规则见下节）；
  **Batch 14：评论正文升级为受限 Markdown 富文本**（粗 / 斜 / 删除线 / 行内代码 / http(s) 链接 / 换行，
  规则见「评论富文本规则」一节）；`POST` / `PATCH` 写入前由服务层 `parseCommentRichText` 统一规范化，
  `GET` 原样返回规范化后的 Markdown 正文并附带 `segments`；可见正文上限 **4000** 字符
  （Markdown 标记不占可见长度；原始输入 >8000 字符 400）。
- **Batch 8：评论图片附件**（规则见「评论图片附件规则」一节）：`POST` 可传
  `attachments: [{url, mime, size, name}]`（或本地 URL / data URL 字符串数组，≤4 个）；服务端校验后
  写入 `attachments_json`，`GET` 每条评论带 `attachments`（旧评论无该字段）；回复也可带附件，
  `PATCH` 只改正文 / 解决状态、**不修改附件**。
- 图片区域评论（Batch 6）：`POST /comments` 可传 `{anchor:{blockId, rect}}`（也可同时传一致的
  `blockId`；二者不一致返回 400 `bad_comment_anchor`）。`anchor.blockId` **必须指向当前文档存在的
  image 块**：块不存在 → 400 `block_not_found`，存在但不是 image 块 → 400 `block_not_image`；
  「块被删除 / 不再是图片」不做降级，创建时拒绝；读取历史评论时只做格式解析（不因块被删除丢评论）。
  rect 规范化：`x/y` 收敛到 0–1（贴边时预留最小边长）、`w/h` 收敛到 **≥0.02** 且 `x+w ≤1`、
  `y+h ≤1`（超界收敛，坐标保留 4 位小数）；非法（缺字段 / 非数字 / 非对象）→ 400 `bad_comment_anchor`。
- 回复不能单独指定 `anchor`（400 `bad_comment_anchor`，解决状态与区域都属于根评论线程）。
- 回复的回复会被拒绝（400）；父评论不存在或属于其他文档返回 404。
- `PATCH` 对回复有效（可改正文），但回复不能单独 `resolved`（400，需解决根评论）；改正文 / 解决不会丢失 `anchor`。
- `DELETE` 根评论**级联删除**全部回复，响应 `{deleted, wasRoot, repliesDeleted}`。
- 列表默认返回「根评论 + replies」；`?resolved=0|1` 过滤的是根评论的线程状态。

### 图片区域评论规则（`anchor`，Batch 6）

- **数据**：`DocComment.anchor?: { blockId, rect: {x,y,w,h} }` 存在 `office_doc_comments.anchor_json`
  （可空 JSON 列，模块内 PRAGMA 检查 + 幂等 `ALTER TABLE ADD COLUMN`）；`rect` 四值都是相对图片
  **显示区域**的 0–1 比例（x/y 左上角，w/h 宽高），不是相对原图像素。
- **规范化（服务端 `sanitizeImageCommentRect`，前端 `normalizeAnchorRect` 同规则）**：x/y 收敛到 0–1，
  贴边时预留最小边长；w/h 收敛到 **≥0.02**；`x+w ≤1`、`y+h ≤1`（超界收敛而非报错）；坐标保留 4 位小数；
  缺字段 / 非有限数字 / 非对象 → 无效（服务端 400 `bad_comment_anchor`）。
- **校验**：`anchor.blockId` 必须是**当前文档存在的 image 块**（不存在 → 400 `block_not_found`，
  非 image 块 → 400 `block_not_image`）；`anchor` 与 `blockId` 都传时必须一致（否则 400
  `bad_comment_anchor`）；回复不能单独指定 `anchor`（自动继承根评论的图片区域）。
- **读取兼容**：旧评论 `anchor_json` 为 NULL 或坏 JSON 时按「无锚点」返回，不影响评论列表 / 解决 / 删除；
  评论写入会推进 revision（与其它评论 CRUD 一样支持 `expectedRevision`）。
- **编辑器**：图片工具条「框选评论」（`doc-image-comment`）进入框选模式（遮罩 + 拖拽矩形，Esc 取消），
  松开后用 `anchorRectFromClient` 按图片显示区域换算成 0–1 比例并弹轻量输入框发表；图片上按该图线程顺序
  渲染 1..n 编号标记（矩形中心，已解决显示 ✓ 且置灰）、右上角未解决数量徽标；点击标记打开评论面板并
  高亮对应评论 + 闪烁区域；评论面板显示「图片区域 n」标签 + 缩略矩形 + 区域描述，可点击定位。
- **Agent**：`docs_add_comment` 传 `anchor` 即可（工具返回带区域描述），`docs_list_comments` 输出
  「图片区域 区域 x,y · w×h」；不新增工具、不新增 HTTP 端点。
- **已知取舍**：锚点不跟随图片裁剪区域 / 换图；删除 image 块不级联删除评论（标记不再渲染，数据保留）；
  复制文档 / 版本恢复不会迁移锚点；没有实时协同推送（重新打开评论面板即刷新）。

### 评论 @提及规则（Batch 7 / Batch 8）

- **数据模型**：评论正文（`DocComment.body`）是**纯文本 + 占位 token**，不引入行内 span：
  `@{user:名字}`（提及本地用户）/ `@{doc:文档id:标题}`（提及文档，id 1–80 位 `[A-Za-z0-9_-]`，
  标题 ≤200）/ **`@{all}`（Batch 8：@所有人，无参数；`@{all:}` 的空尾随冒号也接受，
  其它参数如 `@{all:x}` 视为非法）**。token 不是评论的结构化字段，读取时由同一套解析规则还原，
  因此**无需数据迁移**。
- **转义**：`serializeCommentMention` 把 token 内的 `\` `}` `{` 空格与圆括号转义成 `\x`
  （如 `@{user:张\ 三\ \(设计\)}`）；解析侧兼容手动输入的未转义空格，`\` 一律作为下一字符的转义，
  第一个未转义的 `}` 作为 token 结束；文档标题内允许未转义冒号（按第一个冒号切 kind、第二个切 id）。
- **规范化（服务端纯函数 `parseCommentMentions(body)`，返回 `{text, mentions, invalid}`）**：
  合法 token 重新序列化为标准形式并计入 `mentions`（按出现顺序，重复保留；`@{all}` 的
  `mentions[i] = {kind:"all"}`）；以下降级为**纯文本原样保留**并计入 `invalid`：未知 kind、
  @所有人 带参数、@用户 空名字、@文档 id 格式非法、标题为空、未闭合 token、token 内容 >**600**
  字符；单条评论最多识别 **50** 个提及（超出降级为纯文本）；规范化后正文仍然 ≤ **4000** 字符
  （超出截断，截断处若破坏 token 则前端按字面量显示）。
- **共享规则**：前端 `web/src/apps/office/docs/model.ts` 的 `parseCommentMentions` /
  `commentBodyParts` / `serializeCommentMention` / `commentMentionLabel` /
  `findCommentMentionTrigger` / `insertCommentMention` 与服务端逐条同规则
  （测试用同一组输入比对两边输出；`commentMentionLabel({kind:"all"})` 统一为 `@所有人`）。
- **编辑器**：评论面板底部输入框与回复输入框输入 `@` 弹出菜单（`doc-comment-mention-menu`：
  当前本地用户 + **「@所有人」项（`doc-comment-mention-all-option`，插入 `@{all}`）** + 最近文档列表，
  复用 `listDocs`，排除当前文档、按标题过滤、最多 8 条），选中替换 `@查询词` 区间为 token
  并在其后补空格；菜单可用 Esc 关闭。评论 / 回复正文渲染纯文本 + 用户胶囊
  （`doc-comment-mention-user`，点击仅提示「仅展示、不触发通知」）+ 文档胶囊
  （`doc-comment-mention-doc`，点击先 flush 保存当前文档，再通过编辑器外壳的 `onOpenDoc` 在办公套件内
  切换文档）+ **@所有人 胶囊（`doc-comment-mention-all`，仅展示）**。
- **Agent**：`docs_add_comment` / `docs_resolve_comment` 的 `body` 直接接受 token（服务端规范化后落库），
  工具回显「@提及 N 处」；`docs_list_comments` 把 token 转成 `@名字` / `@标题` / `@所有人` 纯文本展示；
  不新增 Agent 工具、不新增 HTTP 端点。
- **通知**：提及**不触发通知**（本地单机版本没有通知中心 / 用户账号体系；@用户 仅保存展示名，
  @文档 只负责胶囊跳转，**@所有人 只是语义胶囊，不会向任何人推送**）；提及不改变评论线程的解决状态 /
  计数，也不进入 Markdown / HTML / DOCX / 打印导出（评论本身不导出）。
- **已知取舍**：@文档 保存的是插入时的标题快照，目标文档改名不会自动更新；@用户 / @所有人 不是真实账号
  （本地用户名为当前登录名），跨用户没有权限校验；Markdown / 纯文本导出不包含评论，因此不涉及 token 转义；
  @提及不进入正文 `text_content` / 字数统计（评论本来就不计入）。

### 评论图片附件规则（`attachments`，Batch 8）

- **数据**：`DocComment.attachments?: [{url, mime, size, name}]` 存在 `office_doc_comments.attachments_json`
  （可空 JSON 列，模块内 PRAGMA 检查 + 幂等 `ALTER TABLE ADD COLUMN`）；`url` 只允许本应用上传读取地址
  `/api/office/files/<name>.<png|jpg|jpeg|webp|gif>`；`mime` 只允许 png/jpeg/webp/gif，`size` 为
  解码后字节数（1–5MB），`name` 只作展示（≤200）。
- **入参与校验（服务端 `normalizeCommentAttachments(store, raw)`）**：
  - `attachments` 必须是数组且 ≤ **4** 个（否则 400），元素可以是
    `{url, mime, size, name}` 对象，也可以是纯 URL 字符串（Agent 工具形态）；
  - `data:image/…;base64,…` 先经 `saveImageUpload` 解码落盘（复用图片上传的格式白名单 + magic 校验 +
    8MB 上限），然后用返回的本地 URL 规范化；单张 >5MB 直接 400；
  - 有 `store` 时按磁盘**真实文件**读取存在性 / MIME / 大小（不信任客户端声明），文件不存在、类型不在
    白名单、超过 5MB 都返回中文 400；无 `store`（直接调用服务层 / 单测）时退化为按声明字段校验；
  - 所有错误都是 HTTP **400** `{code:"bad_comment_attachment", error:"第 N 个图片附件…"}`（中文、带序号）。
- **写入语义**：创建评论与回复都可以带 `attachments`（回复不继承根评论附件）；`PATCH` 只改
  `body` / `resolved`，**不修改附件**（附件与评论一起创建 / 删除）；`DELETE` 删除评论不影响磁盘图片文件
  （与正文图片一致，上传文件是用户目录里的共享资源）。
- **读取兼容**：旧评论 `attachments_json` 为 NULL 时没有 `attachments` 字段；坏 JSON / 非法条目逐条容错
  （`parseCommentAttachments` 丢弃坏条目），不会让整个评论列表 500。
- **编辑器**：输入区「🖼 图片」按钮（`doc-comment-attach`）打开多选文件框
  （accept png/jpeg/webp/gif），前端先做数量 / 类型 / ≤5MB 的本地校验（`validateCommentAttachmentFile`，
  中文提示），再 `FileReader` → `POST /api/office/uploads` 上传；上传中显示「正在上传图片…」
  （`doc-comment-attach-status`），失败中文 toast；已上传缩略图按选择顺序排列
  （`mergeCommentAttachments`：去重、≤4），可逐个移除（`doc-comment-attach-remove`），
  提交评论时随 `attachments` 一起发送。
- **展示**：根评论 / 回复正文下方显示缩略图（`doc-comment-attachment`，`alt` / `title` 带文件名与大小），
  点击打开大图预览层（`doc-comment-image-viewer`：`role="dialog"`，点击遮罩 / Esc / 关闭按钮
  `doc-comment-image-viewer-close` 关闭）；评论面板的 Esc 先关预览层、再关面板。
- **Agent**：`docs_add_comment` 新增可选 `attachments`（数组 URL，≤4 张，单张 ≤5MB；
  data URL 也接受，由服务端落盘）；工具返回「图片附件 N 个」，`docs_list_comments` 输出
  「图片附件 N 张」；不新增工具、不新增 HTTP 端点。
- **已知取舍**：附件是「评论里的图片」而不是正文图片块——不进入 Markdown / HTML / DOCX / 打印导出；
  没有缩略图生成（直接使用原图 URL 由浏览器缩放显示），没有评论附件删除后的磁盘清理（上传目录共享）；
  附件不参与版本历史（评论本来就不进版本）。

### 评论富文本规则（Batch 14，`parseCommentRichText`）

- **语法（受限 Markdown 子集，全部行内、同一行内闭合）**：
  - 加粗 `**文字**`、斜体 `*文字*`、删除线 `~~文字~~`、行内代码 `` `文字` ``；
  - 链接 `[显示文字](https://example.com)`：URL **只允许 http/https**（≤ **2048** 字符，`MAX_COMMENT_LINK_URL`；
    不允许空白 / 控制字符 / `<>"'`），非法 URL / 空显示文字 / 未闭合 `](` 整段**降级为纯文本**；
  - 段落换行：`\n` 保留（气泡渲染为 `<br />`）；
  - 反斜杠转义：`\*` `\~` `` \` `` `\[` `\]` `\(` `\)` `\{` `\}` `\\` 显示为字面字符；
  - 与 @提及 token 共存：`@{user:名字}` / `@{doc:文档id:标题}` / `@{all}`（规则见上节）；
  - **不做深层嵌套**：加粗 / 斜体 / 删除线的内容里不再解析其它标记（内层标记按字面量保留）；
    提及在格式内部会拆成**独立胶囊片段**（格式不包裹提及）；行内代码与链接文字里**不解析**提及 / 标记；
  - **未闭合 / 空内容标记**（含跨行）按纯文本原样显示并计入 `invalid`；斜体后面紧跟空白时视为普通星号
    （`2 * 3` 不会被误判为斜体）。
- **纯函数**：服务端 `server/apps/docs/model.ts` 的 `parseCommentRichText(body)` 返回
  `{text, segments, mentions, invalid}`：`text` 为规范化后的 Markdown 原文（**存储保持 Markdown**）；
  `segments` 为 `text / bold / italic / strike / code / link / mention`，mention 片段带 `mention`、
  link 片段带已校验的 `url`；`mentions` 按出现顺序；`invalid` = 非法提及 token + 未闭合/非法格式 +
  非法链接数。辅助纯函数：`commentRichTextLength(segments)`（可见长度）、
  `commentRichTextToPlainText(body)`（剥掉格式标记、提及转 `@名字`）、`isCommentLinkUrl(url)`。
  前端 `web/src/apps/office/docs/model.ts` 的 `parseCommentRichText` / `commentRichTextLength` /
  `commentRichTextToPlainText` / `isCommentLinkUrl` 与服务端**逐条同规则**（测试同一组输入 deepEqual 两侧输出）。
- **长度与上限**：可见纯文本长度 ≤ **4000**（`MAX_COMMENT`；Markdown 标记、链接 URL **不占**可见长度，
  超长按可见字符截断）；原始输入 > **8000** 字符（`MAX_COMMENT_RAW`）直接 HTTP **400**
  `{code:"bad_comment", error:"评论正文过长（最多 4000 字；Markdown 格式标记与链接也计入预算，当前 N 字符）"}`；
  空正文 400「评论内容不能为空」。
- **写入 / 读取**：创建、回复、编辑（`PATCH /docs/:id/comments/:commentId {body}`）都走同一套规范化；
  存储仍写 `office_doc_comments.body`（Markdown 原文，无新表 / 无新列），旧纯文本评论照常解析为单个
  `text` 片段；`GET /comments`、`POST`、`PATCH` 响应里每条评论额外返回 `segments`（旧客户端忽略即可），
  写响应顶层带 `warnings[]`（有降级构造时给中文提示「N 处评论格式未生效（未闭合标记 / 非法链接 /
  非法提及），已按纯文本显示」）。`expectedRevision` / 锁定 / 权限规则与其它评论写完全一致；
  作者字段仍不可改（`author` 创建时记录，前端新评论写当前登录用户，旧数据缺省「我」）。
- **前端渲染（XSS 安全）**：评论气泡 `CommentBody` 按 `segments` 生成 React 节点——
  `<strong>`（`doc-comment-rich-bold`）/ `<em>`（`doc-comment-rich-italic`）/ `<s>`（`doc-comment-rich-strike`）/
  `<code>`（`doc-comment-rich-code`）/ `<a target="_blank" rel="noopener noreferrer">`
  （`doc-comment-rich-link`）/ 提及胶囊 / `<br />`；正文容器 `doc-comment-body`。
  **不使用 `dangerouslySetInnerHTML`**，链接 URL 已在服务端校验为 http(s)。
- **前端编辑**：评论输入框格式工具条 `doc-comment-format-bar`（`doc-comment-fmt-bold` / `-italic` /
  `-strike` / `-code` / `-link`）作用于 textarea 选区：有选区时用标记包裹、空选区插入
  「标记 + 占位文字 + 标记」并选中占位、再点一次取消（去标记）；链接生成 `[选区](https://)` 并选中
  URL 占位。纯函数 `applyCommentFormat(text, start, end, action)` 返回新正文与新选区
  （原始输入上限 8000、可见长度由 `commentRichTextStats` 按 4000 提示，textarea 的 maxLength 为 8000）；
  `commentRichTextStats(text)` 统计可见字数 / 片段 / 粗斜删代码链接提及数 / 段落数 / 降级数，
  输入区底部显示 `doc-comment-stats`。**编辑**：`canEditComment(comment, currentUser)` 判定
  作者 = 当前用户（旧数据作者「我」视为本人），评论 / 回复操作栏显示「编辑」（`doc-comment-edit`），
  编辑态容器 `doc-comment-edit-form`、输入框 `doc-comment-edit-input`（预填已存储 Markdown 原文）、
  保存 `doc-comment-edit-save`（PATCH body）、取消 `doc-comment-edit-cancel`；附件 PATCH 不可改
  （编辑态隐藏「图片」选择器，已有附件仅展示）。
- **Agent**：`docs_add_comment` / `docs_resolve_comment` 的 `body` 直接接受 Markdown + @提及 token
  （服务端规范化，返回「@提及 N 处」，降级时在返回文本里带中文提示）；`docs_list_comments` 把正文按
  **纯文本**展示（剥掉 `**` / 链接语法、`@token` 转 `@名字` / `@标题` / `@所有人`、图片附件数量）；
  不新增 Agent 工具 / HTTP 端点（仍 30 个工具，spec 预算 21,600 → **22,400**、实测 **18,599**）。
  Batch 15 起同一套评论正文规则不变。
- **已知取舍**：只支持行内标记（无标题 / 列表 / 引用块 / 图片 / 表格等块级 Markdown）；格式标记必须
  同行闭合、不支持嵌套；链接 URL 里的 `)` 需要用 `\)` 转义；正文里的 `*` / `~` / 反引号 / `[` 若想按
  字面显示需用反斜杠转义；截断可能切断未闭合标记（截断处按纯文本显示）；评论不进入正文的
  Markdown / HTML / DOCX / 打印导出（评论本来就不导出）。

### 导出长图规则（PNG，Batch 7）

- **入口**：顶栏导出菜单 ▾ →「导出长图（PNG）」（`data-testid="docs-export-image"`），不是 HTTP 端点、
  不是 Agent 工具（纯前端导出，不改文档、不推进 revision）。
- **渲染链路**：导出时渲染一份**隐藏的只读正文节点**（`doc-long-image-source`：文档标题 + 图标 +
  `StaticBlocks` 只读块 + 文末脚注区；无编辑控件 / 拖拽手柄 / 工具栏）→ 克隆并处理图片与 iframe →
  `XMLSerializer` 序列化为 XHTML → 嵌入 SVG `<foreignObject>`（白底、内联长图样式 + KaTeX 官方 CSS）→
  以 `<img>` 载入 SVG data URL → 画到 `<canvas>`（白色背景填充）→ `canvas.toBlob("image/png")` 下载。
- **尺寸与分页**：内容宽度取编辑器画布宽度并收敛到 **360–1600px**；高度按 **4000px** 分页
  （`imageExportPlan`；高度上限 40000px，超出截断并提示）；缩放默认 **2×**（不超过 devicePixelRatio 上限 2），
  按单张画布边长 **16384** 与像素总量 **4800 万** 收敛（收敛时给 warning）。**分页策略选择「多张下载」**：
  单页文件名 `<标题>-长图.png`，多页连续下载 `<标题>-长图-1.png`、`<标题>-长图-2.png`…（每张都是完整 PNG，
  不是把多段拼回一张）；浏览器可能对连续自动下载弹出「是否允许下载多个文件」提示。
- **文件名（纯函数 `buildLongImageFilename`）**：`<标题>-长图.png` / 多页加 `-序号`；标题去控制字符、
  文件名非法字符 `\ / : * ? " < > |` 替换为 `-`、首尾点/空格清洗、长度截断 **80**，空标题回退「未命名文档」。
- **图片跨域**：逐张 `fetch(src, {credentials:"same-origin"})` → `blob` → `FileReader` data URL 内联；
  跨域未放行 CORS / 404 / 非图片响应会退化为占位文字（`doc-long-image-image-placeholder`），不中断导出，
  完成提示会给「N 张图片无法内联」的中文说明。若内联后 canvas 仍被污染，`toBlob` 抛错 → 中文失败提示。
- **内嵌网页 / 视频**：`<iframe>` 在静态长图中无法渲染，统一替换为占位条
  （`doc-long-image-embed-placeholder`），完成提示说明数量。
- **交互**：导出中底部浮动 loading（`docs-export-image-loading`「正在生成长图…」）、导出菜单项显示「正在生成长图…」；
  成功 / 失败 / 降级都用中文 toast；长文档（多页）导出耗时随页数线性增加。
- **纯函数与测试**：`buildLongImageFilename` / `normalizeLongImageWidth` / `imageExportPlan` /
  `escapeXmlText` / `toXhtml` / `longImageCss` / `buildLongImageSvg` / `svgDataUrl` 全部可在 Node 单测；
  测试只断言计划矩阵与装配（jsdom 没有 canvas，不做真实光栅化）。
- **兼容性**：依赖 SVG `foreignObject` 光栅化，支持 Chromium 内核（Chrome / Edge / 本项目 Electron 运行时）；
  Firefox / Safari 的 foreignObject + canvas 行为不稳定，不作为支持目标。KaTeX 公式通过内联官方 CSS
  保持排版（不内联 woff2 字体，导出图里公式字体回退系统衬线体）。
- **已知取舍**：导出的是「只读渲染快照」，不含评论标记 / 编辑态控件 / 光标；深色主题下长图仍是白底
  （PNG 观感固定）；超高 / 超宽文档受限并提示；不把长图写入 `files/office-exports/`（浏览器直接下载，
  与 Markdown / HTML / DOCX 的服务端导出不同）。

### 表格合并规则

- 坐标格式 `"A1:B2"`：`A1` 是左上角、`B2` 是右下角（行列都从 1 开始，含端点），
  大小写不敏感，规范化后输出大写。
- 合法要求：行列在表格范围内、至少 2 个单元格、区域之间互不重叠；不满足的合并在
  规范化时被丢弃并在 `warnings` 里说明（Agent 工具会转述给用户）。
- 表格行宽在规范化时补齐为矩形（以最宽行为准），保证坐标稳定。
- 合并后只有左上角单元格显示内容；被覆盖单元格的数据仍保留在 `rows` 里
  （Markdown 导出会按普通表格完整输出，HTML/DOCX 不重复渲染被覆盖内容）。
- 行列增删后越界的合并自动丢弃（前端编辑器和后端规范化都会做）。

### 表格增强规则（`headerColumn` / `colWidths` / `cellStyles`，Batch 1）

- `headerColumn?: boolean`：首列渲染为 `<th>`（表头行开启时首行本来就是表头），HTML/DOCX 同步加粗/底色。
- `colWidths?: number[]`：列宽 px，规范化时长度对齐列数、单列收敛到 **24–800px**（缺省 120px）；
  编辑器用 pointer 拖拽表头分隔线调整（按下时本地预览、松开后一次写回模型），
  HTML 导出 `colgroup` + `table-layout: fixed`，DOCX 按 1px = 15 twips 写入 `<w:tcW>`。
- `cellStyles?: Record<"r,c", {bg?, color?, align?}>`：键是 1 基行列（左上角 `"1,1"`），
  越界/非法键/不安全的颜色值会被丢弃；条目上限 **400**。编辑器在点选/框选单元格后，
  底部样式面板设置底色、文字色与对齐（左/中/右）；HTML 导出为单元格内联样式，
  DOCX 导出为底色 `<w:shd>` + 段落对齐 `<w:jc>`。
- 表格行列上限 **50 行 × 20 列**（Batch 1 从 200×30 收敛），超限截断；Markdown 标准无表头列/列宽/底色语法，
  导出为普通表格（内容全部保留，样式信息只在在线文档 / HTML / DOCX 中生效）。

### 文件 / 附件块规则（`file`，Batch 1）

- 字段 `{name, url, mime, size}`：`url` 仅允许 http(s) 或本应用上传端点 `/api/office/files/<name>`；
  `name` 取原始文件名的 basename（去路径分隔符/控制字符，≤200 字符）；`size` 收敛到 0–20MB；
  `mime` 只接受 `type/subtype` 形式（非法回退 `application/octet-stream`）。
- 上传端点：`POST /api/office/uploads/file` 接受 JSON `{name, mime, dataUrl}`（data URL base64）。
  白名单扩展名：pdf / docx / xlsx / pptx / zip / txt / csv / md / png / jpg / jpeg / gif / webp；
  单文件解码后 ≤ **20MB**；落盘文件名随机 id + 扩展名（原始文件名只用于展示），
  存储目录与其他 office 上传一致：`<user>/files/office-uploads/`。
- 校验：扩展名 → data URL 格式/声明 MIME 与扩展名一致 → base64 大小 → 解码大小 →
  **拒绝可执行/HTML**（PE/ELF/Mach-O/Java class、`#!`、`<html`/`<script` 等）→ 按扩展名校验宽松 magic
  （图片识别真实类型、PDF 校验 `%PDF-`、zip 系校验 `PK`、文本文件拒绝 NUL）。
- 鉴权读取沿用 `GET /api/office/files/:name`：先按图片白名单尝试（保持既有 `image/*` 响应头），
  失败再按通用文件白名单读取；图片/PDF/文本 `inline`，其余 `attachment`，一律 `X-Content-Type-Options: nosniff`。
- 导出：Markdown `[name](url)`；HTML 附件卡片链接（含大小/MIME）；DOCX 可读替代文本 + 远程链接（本地附件给出可读提示）。

### 视频 / 内嵌网页块规则（`embed`，Batch 1）

- 字段 `{url, title?, kind: "video"|"web"}`：`url` 必须是显式 `http(s)://`（长度 ≤2000），
  拒绝 `javascript:` / `data:` / `file:` / `mailto:` / 协议相对 `//host` 与包含空白/引号/尖括号的注入尝试；
  `kind` 非法时回退 `web`，`title` ≤300 字符。
- 在线渲染：16:9 容器 + 沙箱 iframe（`sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"`），
  B 站 / YouTube / 优酷等视频页或任意可嵌入网页可直接粘贴 URL（不做平台专用转换；部分站点禁止 iframe 时会显示空白，
  属于站点自身 `X-Frame-Options` 限制）。
- 导出：HTML 输出同样的沙箱 iframe；Markdown 降级为 `[title](url)` 链接；DOCX 输出「内嵌视频/内嵌网页 + 链接」。

### 分栏块规则（`columns`，Batch 1 增强）

- 结构：`{ type: "columns", columns: DocBlock[][], widthRatios?: number[] }`，**2–5 栏**；每栏是一个普通块数组，
  可放正文/标题/列表/待办/引用/高亮块/代码/图片/文件/表格/折叠块等现有块类型。
- `widthRatios`：每项 1–99，按栏数截断/补齐后归一化为**总和 100** 的整数比例（如 `[1,2] → [33,67]`、
  `[1,1,2] → [25,25,50]`）；缺省等宽。编辑器提供预设比例（等宽 / 1:2 / 2:1 / 1:1:2）与 2/3/4/5 栏切换。
- **不允许嵌套**：栏内（含折叠块子块）再出现 `columns` 时，规范化会把内层分栏降级为一段正文
  （文字不丢）并追加 warning；分栏块也不能作为 `move` 的 `parent`，要把块放进某一栏请用
  `after` 指向该栏内已有的块。
- **深度上限 4**：栏内直接子块为第 1 层，折叠块子块依次递增；超过 4 层的深层子块被截断并 warning。
- **空栏补空段落**：每栏至少一个块，保证编辑器/导出永远有可编辑、可渲染的内容；少于 2 栏时补到 2 栏。
- **超限裁剪**：超过 5 栏时只保留前 5 栏并 warning；未知字段（含误传的 `spans`/`rows`）全部丢弃。
- **块数与统计**：分栏块自身与栏内全部子块都计入 2000 块上限、`blockCount`、`text_content` 与字数；
  栏内 heading 照常进入大纲/目录（分栏本身不进入大纲）。
- **导出**：HTML 用 flex 并排（每栏内联 `flex: <ratio> 1 0`，并写 `data-ratios`）；DOCX 用一个**无边框表格**
  （每栏一个单元格，`widthRatios` 写成单元格百分比宽度）实现并排；Markdown 标准没有并排语法，降级为「按栏分段」输出，
  并在开头写 `<!-- 分栏（N 栏）：Markdown 不支持并排布局，以下按栏分段输出 -->` 注释说明。
- **块级操作**：`findBlock` / 插入 / 移动 / 复制 / 删除都会深入栏内块；`POST .../blocks {after}`
  可以定位到栏内块，插入结果留在该栏；复制分栏块会为所有栏内子块重新生成 id。

### 多段落引用容器规则（`quote_container`，Batch 16）

- **数据模型**：`{ type: "quote_container", children: DocBlock[], style?, expanded? }`。
  `children` **1–20** 个，只允许 `paragraph` / `bulleted_list` / `numbered_list` / `todo` / `code`；
  `style` 为 `default`（缺省，不写回）| `note` | `warning` | `tip`；`expanded:false` 折叠子块（缺省展开）。
  旧文档没有该块类型，无需迁移；未知字段丢弃。
- **规范化（服务端 / 前端同规则）**：`normalizeDocContent` 递归规范化子块并计入 2000 块上限；
  空容器 / 全部子块被拒 → 整块丢弃并写中文 warning；内层 `quote_container` 一律拒绝（不支持嵌套）；
  标题 / 图片 / 表格 / 分栏等非白名单子块丢弃并 warning；超过 20 个子块截断并 warning；
  `default` 样式不写回字段。`newBlock("quote_container")` 默认带一个空段落子块。
  纯函数常量 / 辅助：`QUOTE_CONTAINER_STYLES`、`DEFAULT_QUOTE_CONTAINER_STYLE`、
  `QUOTE_CONTAINER_STYLE_LABELS`、`MAX_QUOTE_CONTAINER_CHILDREN = 20`、
  `QUOTE_CONTAINER_CHILD_TYPES`、`isQuoteContainerChildType`、`normalizeQuoteContainerStyle`、
  `quoteContainerStyleOf`、`quoteContainerLabel`（服务端与前端各一份，同规则）。
- **块树操作**：`findBlock` / `walkBlocks` / `blockCount` / `extractText` / `cloneBlockTree` 深入子块；
  复制容器会为容器与全部子块生成新 id；`moveBlockInTree` 的 `parentId` 可以为容器（追加子块），
  `afterId` 落在容器子块后也会进入容器——两条路径都校验「子块类型白名单 + 最多 20 个」；
  `insertBlockList` 的 `after` 指向容器子块时同样校验（否则 400 `bad_block_position` 中文错误）。
- **编辑器**：左侧竖线 + 背景的引用容器；子块走普通 BlockList（回车新增段落、行首 Backspace
  拆掉容器保留内容、Shift/Ctrl 多选 / 拖拽 / 复制粘贴沿用）；头部折叠按钮 `doc-quote-container-fold`、
  样式标签、子块数、`+ 添加段落`（`doc-quote-container-add`，超过 20 个时提示）；Slash / `+` 菜单
  「引用容器」，块菜单 `docs-quote-style-default|note|warning|tip` 切换样式；锁定 / 阅读态 /
  版本预览 / 演示 / 长图用 `StaticBlocks` 同一套样式（只读渲染不显示头部按钮）。
- **导出**：HTML `<blockquote class="quote-container style-…" data-style="…">` 内按序渲染子块
  （段落 / 列表 / 待办 / 代码块保留各自 HTML），并内联四种语气配色 + 深色模式；DOCX 每个子块一段，
  左侧 `w:pBdr/w:left` 竖线 + 语气底色（`note` 蓝 / `warning` 橙 / `tip` 绿 / `default` 灰），
  列表 / 待办带标记、代码块用等宽字体；Markdown 每个子块的每一行前缀 `> `（样式与容器边界不保留，
  重新导入会变成普通引用）。目录 / 大纲忽略容器（子块不含标题）；整篇翻译对引用容器给出降级 warning。
- **统计**：容器自身没有行内文本，`extractText` / 字数只统计子块（容器块与子块都计入块数）；
  搜索 / Ask AI 按子块文本命中（引用落在子块 id 上）。

### 阅读态规则（只读预览，Batch 16）

- **纯前端状态**：阅读态只存在于编辑器实例（`DocEditor` 的 `readMode`），不写库、不发 PATCH、
  不改变 revision，不新增 HTTP 端点 / Agent 工具 / 数据字段；纯逻辑在
  `web/src/apps/office/docs/read-mode.ts`（`parseReadMode` / `withReadMode` / `readModeHref` /
  `nextReadMode` / `readModeBadge` / `readModeNotice`，Node 可直接单测）。
- **入口与退出**：顶栏「阅读态」按钮 `data-testid="docs-read-mode"`（阅读态下文案变为「✏ 返回编辑」，
  另有 `docs-read-mode-exit`）；阅读态下按 `Esc` 退出（root 捕获 + window 捕获双保险，演示打开时让位）。
- **URL**：`?read=1`（hash 路由之前的查询串，例如 `/?read=1#/office/docs/<id>`；`read` 参数值为
  1 / true / yes / on 均视为阅读态）；刷新后保持阅读态；进入编辑态 / 返回文档列表时用
  `history.replaceState` **移除该参数**（保留其它查询串与 hash）。
- **渲染**：正文用 `StaticBlocks` 只读渲染（无 contentEditable / gutter / 拖拽手柄 / 块菜单 /
  斜杠菜单 / 块多选 / 查找替换 / 撤销重做）；标题区改为只读标题（`docs-read-title`，封面保持展示、
  图标与标题不可编辑）；隐藏格式栏、评论 / 版本面板、评论输入框、保存状态、
  收藏 / 新建子页面 / 页面设置 / 锁定 / 快捷键 / 回收站等编辑按钮；保留「← 返回（列表）/
  返回编辑 / 导出（MD 与 HTML / Word）/ 打印 / 演示 / 目录（大纲面板）」。
  阅读态顶部提示条 `docs-read-notice` 说明只读；评论标记仍按 `StaticBlocks` 的图片区域 pins 只读展示，
  点击只提示 `READ_MODE_COMMENT_NOTICE`，不打开可写评论输入框。
- **锁定文档**：阅读态下徽标显示「只读」（`docs-readonly-badge`，`data-locked="1"`），
  并显示「文档已锁定（只读）… 解锁后返回编辑态即可继续修改」的自动提示；未锁定时徽标为「阅读态」。
- **边界**：阅读态与文档锁定是两种独立只读态（锁定是服务端 403 守卫 + 内容元信息，阅读态只是
  UI 预览）；阅读态不改变任何内容，退出后回到编辑态继续自动保存；打印 / 导出始终基于当前内容模型
  （不套用折叠 / 阅读态的 UI 状态）。

### 页面设置规则（`page`，Round 4）

- 取值范围：`size: A4 | A3 | Letter`、`orientation: portrait | landscape`、
  `margin: narrow(12.7mm) | normal(25.4mm) | wide(38.1mm)`；全部字段可选，缺省补默认值。
- 规范化：大小写/别名（`a4` → `A4`）会收敛，非法枚举值回退默认值，未知字段丢弃；
  `PATCH /docs/:id` 支持两种写法：`{ page: {...} }`（只改页面设置）或 `{ content: { ..., page } }`
  （整篇保存）；`page: null` 清除页面设置（回到默认 A4 纵向常规）。
- 旧文档没有 `page` 字段时按 A4 / 纵向 / normal 处理，无需数据迁移；版本快照与复制文档会保留页面设置。
- **编辑器**：顶栏 `📐` 页面设置浮层切换纸张/方向/页边距；`.doc-canvas > *` 宽度取自 CSS 变量
  `--doc-page-width`（= 纸张宽度 - 2×页边距，按 96dpi 换算），编辑器注入
  `@page { size: <纸张> <方向>; margin: ... }`，打印/另存为 PDF 时生效（底部额外留 8mm 给打印页脚）。
- **导出**：DOCX section 写入 `pgSz`（宽高按纸张 + `w:orient`）与 `pgMar`（四边页边距）；
  HTML 导出同样写入 `@page` 并按内容宽度设置 `main { max-width }`；Markdown 无页面概念，不写入。
- 数值一致性由测试守护：前端 `page.ts` 与服务端 `export.ts` 使用同一套纸张/页边距常量与换算。

### 标题层级与折叠规则（H1–H6，Batch 15）

- **层级范围**：heading 块 `level` 为 **1–6** 的整数（`MAX_HEADING_LEVEL = 6`）；超过 6 收敛到 6、
  小于 1 / 非数字收敛到 1，旧 H1–H4 文档无需迁移。服务端 `model.ts`（`clampHeadingLevel` /
  `normalizeBlock` / `extractOutline` / `normalizeTocLevels`）与前端 `model.ts`
  使用同一套规则；Slash / `+` / 块菜单「标题级别」快捷菜单列出 H1–H6，Markdown 段首快捷输入
  `#` ~ `######` 同样生效。
- **折叠范围（纯函数）**：`headingFoldRange(blocks, index)` 返回 `{index, level, end, count, hiddenIds}`——
  从该标题的下一个块开始，隐藏所有块直到遇到**同级或更高级**标题（或列表结尾）；非标题返回 undefined。
  `foldVisibleBlocks(blocks, foldedIds)` 返回折叠感知的可见行（`block/index/folded/foldCount`），
  `isBlockHiddenByFold` 可判断单个块是否被折叠隐藏。折叠只在**同一个块列表**内生效（根列表 / 折叠块子块 /
  分栏栏内块各自独立，不跨容器），前端 `blocks.tsx` 的 `BlockList` 用可见行渲染。
- **折叠状态**：编辑器 `DocEditor` 的 `Set<string>`（标题块 id），**会话级、不写库、不发 PATCH**；
  以文档 id 为 key 的 DocEditor 重新挂载即重置。折叠按钮 `data-testid="doc-heading-fold"`
  （`aria-expanded` / `data-heading-level` / `data-collapsed` / `data-fold-count`），折叠后显示
  隐藏块数 `doc-heading-fold-count`；按钮是原生 `button`，键盘 Enter / 空格可折叠 / 展开；
  打印时隐藏（`@media print .doc-heading-fold { display:none }`）。
- **数据操作不受影响**：折叠只过滤渲染，`content.blocks` 不变；Shift/Ctrl 多选、全选、复制 / 剪切 /
  移动 / 删除、导出、大纲 / 目录 / 演示分页全部基于完整模型，因此被隐藏块仍参与这些操作
  （`rangeBlocks` 通过 DOM 上的块 id 在完整模型上计算区间）。
- **导出**：Markdown 标题 `#`~`######`（`docToMarkdown` 整体降一级后最高 H6，不产生非法 7 个 `#`）、
  HTML `<h2>`~`<h6>`（文档标题为 h1，正文标题降一级并收敛到 h6；h5/h6 样式与目录 5/6 级缩进已补齐）、
  DOCX 原生 `Heading1`–`Heading6` 样式；打印 CSS 的 `.doc-h5` / `.doc-h6` 与演示字号同步；
  TOC `levels` 过滤扩到 1–6；演示模式 `normalizePresentSplitLevels` 支持 1–6，
  H5/H6 高度估算与分页与 H1–H4 同一套规则（HUD 可勾选 H2 / H3 分页）。

### 页眉页脚 / 页码规则（`pageSetup`，Batch 15）

- **数据模型**：`DocContent.pageSetup?: {headerText?, footerText?, showPageNumbers?, startPage?}`。
  `headerText` / `footerText` 纯文本 ≤ **200**（去控制字符、换行折叠为空格、`trim()`，空串丢弃），
  支持 `{title}` / `{page}` 变量；`showPageNumbers` 缺省 **true**（与打印默认页码行为一致，显式 `false` 关闭）；
  `startPage` 为 **1–9999** 的整数（缺省 1，等于 1 不写入）。全部字段为空 / 非法时 `pageSetup` 被丢弃
  （旧文档保持无该字段）。未知字段丢弃；旧文档没有 `pageSetup` 时页眉 / 页脚回退
  `page.header` / `page.footer`，一旦写入 `pageSetup` 就以它为准（编辑器首次编辑会把旧值带入）。
- **PATCH 语义**：`PATCH /docs/:id {pageSetup}` 为**局部补丁**（只覆盖传入字段，首次写入自动带入旧
  `page.header/footer`）；`pageSetup:null` 清除整份 `pageSetup`（旧 `page.*` 不受影响）；
  `content: { ..., pageSetup }` 整篇保存走 `normalizeDocContent`；与其它写操作一样推进 revision、
  支持 `expectedRevision`（过期 409）。
- **编辑器**：顶栏 `📐` 页面设置浮层（`docs-page-setup`）内页眉 `docs-page-header` / 页脚
  `docs-page-footer` / 页码开关 `docs-page-numbers` / 起始页 `docs-page-start`；修改走一次
  `mutateContent`（一次撤销快照 + 一次 800ms 自动保存 PATCH，带 expectedRevision）。
  打印注入 `pagePrintCss(page)` + `pageSetupPrintCss(setup)`：关闭页码时
  `@page { @bottom-center { content: none; } }`，起始页 >1 时
  `@page:first { counter-reset: page N-1; }`；页眉 / 页脚仍用打印固定元素（变量在打印时替换）。
- **导出**：HTML 写 `@page` 页码边距盒（`counter(page)` / `counter(pages)`；`showPageNumbers=false` 不输出）、
  `@page:first` 起始页偏移、`<header class="doc-page-header">` / `<footer class="doc-page-footer">`
  固定容器与 `body[data-page-numbers]` / `data-start-page`；DOCX 写 Header / Footer 文本 +
  `PageNumber.CURRENT` 页码域（showPageNumbers 时页脚自动附「第 N 页」域）+ section
  `w:pgNumType w:start`（startPage >1 时）；Markdown 无分页概念，**忽略并提示**
  （`MARKDOWN_PAGE_SETUP_NOTICE`，`docs_export` 文本追加「注意：…」，HTTP 下载附
  `X-Office-Docs-Notice` 响应头）；长图导出默认不含页眉页脚（只读渲染不含打印固定元素）。
- **工具**：复用 `docs_update_meta` 的可选 `pageSetup` 参数（不新增工具），`docs_read` 头部汇报
  「页眉 / 页脚 / 页码显示（起始 N）/ 页码隐藏」，工具摘要使用 `pageSetupLabel`。

### 公式规则（`equation` 块 + 行内 `equation`，Batch 2）

- **数据模型**：块类型 `equation` 只保存 `{latex}`；行内公式是 `InlineSpan.equation`（与 `text` 互斥，公式 span 的 `text` 恒为空串）。
- **规范化**：LaTeX 去不可打印控制字符、换行折叠为空格、`trim()` 后 **≤2000 字符**；空 / 非法块直接丢弃并写 warning（不阻断其它块）；行内空 LaTeX 被丢弃；不校验 LaTeX 语义，非法语法由 KaTeX 渲染为红色错误提示，导出不会 500。
- **在线渲染**：前端 `katex.ts` 用 **KaTeX 0.16.22** `renderToString`（`throwOnError:false` / `trust:false` / `strict:"ignore"`）渲染；`katex/dist/katex.min.css` 在 `web/src/apps/office/docs/index.tsx` 引入，随文档应用 chunk 打包。
- **编辑**：`/公式`、`+` 菜单或块菜单转换插入公式块；点击渲染区/「编辑公式」打开弹层（`data-testid="doc-equation-edit"`，输入 `doc-equation-input`、实时预览 `doc-equation-preview`、语法错误 `doc-equation-error`）；格式栏 **Σ**（`doc-inline-equation`）在光标处插入行内公式；点击行内公式胶囊可再次编辑或删除。
- **HTML 导出**：`katex.renderToString` 生成内联 HTML（块级 displayMode），并把 KaTeX 官方样式表内联进 `<style>`（离线也能看到公式排版；`url(fonts/…)` 字体不随导出文件带走，缺失时回退系统衬线字体）。
- **Markdown**：块级导出 `$$` + LaTeX + `$$`（也支持单行 `$$…$$` 导入）；行内导出 `$latex$`、导入时识别 `$…$`（要求内容非空、首尾非空白、不跨行，`$5 与 $6` 这类金额不会被误判）。
- **DOCX**：公式降级为纯文本 LaTeX（Cambria Math 斜体段落），不嵌入渲染图片。
- **搜索 / 字数**：`text_content` 与字数统计包含 LaTeX 源码（`textOfSpans` 把公式按 LaTeX 计入），跨应用搜索可命中公式内容；行内提及不计入。

### @文档 / @用户 提及规则（`mention`，Batch 2）

- **数据模型**：`InlineSpan.mention` 三选一：`{kind:"doc", id, title}` 或 `{kind:"user", name}`（与 `text` 互斥，`text` 恒为空串）。
- **规范化**：`doc.id` 必须匹配 `^[A-Za-z0-9_-]{1,80}$`（文档 id 格式，只校验格式不查存在性）；`title` ≤200、`name` ≤100；空名 / 非法 kind 丢弃；**非法 doc 提及降级为文本 `@标题`**（信息不丢），警告随规范化返回。@用户 仅保存展示名。
- **编辑器**：输入 `@` 弹出提及菜单（`doc-mention-user` / `doc-mention-doc`），文档候选来自现有 docs 列表 API（最多 **8** 条、过滤当前文档）并按输入过滤；用户项为当前本地用户名（`getCurrentUser()`）。选中后用 mention span 替换 `@查询词` 区间，正文以胶囊渲染（@文档 蓝色、@用户 灰色）。
- **跳转**：@文档 点击 → 先 flush 当前自动保存，再由编辑器外壳切换 activeId 在办公套件内打开对应文档（共享 `surface.ts` 没有 URL 路由能力，因此是套件内切换而非浏览器地址跳转）；@用户 仅 toast 提示。
- **导出**：HTML `@文档` 为链接胶囊（`href="mention:doc:<id>"` + `data-doc-id`）、@用户 为胶囊 `<span>`，并内联胶囊样式；Markdown `@文档` 为 `[@title](mention:doc:<id>)`（可往返），@用户 为 `@name`（导入不还原为 mention）；DOCX @文档 为可点击 ExternalHyperlink + 纯文本，@用户 纯文本。
- **统计**：大纲 / 字数 / `text_content` / 搜索结果**排除提及文本**（标题与名称仍保存在 mention 数据里用于展示与导出）。

### 脚注规则（`footnote`，Batch 5）

- **数据模型**：`InlineSpan.footnote?: {id: string; text: string}`（text ≤ **500**，与 `text` 互斥，`text` 恒为空串）；`id` 为 1–80 位 `[A-Za-z0-9_-]`，缺失/非法时生成 `fn_…`；脚注正文为空 / 非对象 → 丢弃 span（不落库）。
- **编号**：`collectFootnotes(content)` 按阅读顺序（块内 spans → 折叠块子块 → 分栏栏内块）编号，**同一 id 只编号一次**（重复标记指向同一脚注），最多 **500** 条；服务端与前端各有一份同规则实现（`server/apps/docs/model.ts` / `web/src/apps/office/docs/model.ts`），正文上标与文末脚注区编号一致。
- **编辑器**：格式栏 `¹`（`doc-footnote`）或 `/脚注` 在光标处插入；正文显示上标序号（`sup.doc-footnote-ref`），点击打开编辑弹层（`doc-footnote-dialog`）修改 / 删除；文末自动渲染只读脚注区（`docs-footnotes`，条目 `docs-footnote-item`，按编号排序）；锁定态同样渲染只读脚注区。
- **统计**：脚注正文**不进入** `text_content` / 字数 / 搜索（与提及同一口径，span.text 为空串）。
- **导出**：Markdown 正文 `[^n]` + 文末 `[^n]: 正文` 定义（导入时把定义收集后统一还原标记，折叠块内标记也能还原；重复标签指向同一脚注）；HTML `sup.footnote-ref > a[href="#fn-n"]` + 文末 `<section class="doc-footnotes">` 编号列表（带 `#fnref-n` 回跳）；DOCX 正文上标数字 run + 文末「脚注」编号列表，并用灰字注明「Word 导出降级：非原生脚注」。
- **兼容**：旧文档无 `footnote` 字段照常读写；Markdown 导入无定义的 `[^n]` 降级为字面量文本，不丢信息。

### 日期提醒规则（`reminder`，Batch 5）

- **数据模型**：`InlineSpan.reminder?: {at: string; text?: string; done?: boolean}`（与 `text` 互斥）：`at` 为**本地墙钟 ISO 分钟串** `YYYY-MM-DDTHH:mm`（与 `<input type="datetime-local">`、Markdown 导出格式一致，不做时区换算）；`text` ≤ **200**（折叠空白）；`done` 表示已完成。
- **校验**：`sanitizeReminderAt` 要求可解析、年份 ≥ **2000**、不得晚于「当前 + **10 年**」；**过去时间允许**（用于过期提醒展示）。非法 at / 超范围 → 丢弃该 span；文本超限截断；未知字段丢弃。`normalizeReminder(raw, nowMs)` 支持注入当前时间便于测试。
- **编辑器**：`@` 菜单「提醒」（`doc-reminder`）或 `/提醒` 打开弹层（`doc-reminder-dialog`：`doc-reminder-at` datetime-local + `doc-reminder-text` + `doc-reminder-submit` / `doc-reminder-delete`），选择后替换 `@查询词` / `/提醒` 文本插入胶囊；胶囊显示「⏰ 时间 · 文本」，**过期未完成标红**（`.overdue`），**单击切换完成**（`.done` 置灰 + 删除线，完成后不再算过期）、**Shift+点击打开编辑弹层修改 / 删除**；`done` 更新走块 PATCH（服务端深合并 / 全量 spans 均可，revision 正常递增）。
- **导出**：Markdown `@reminder(2026-01-01T09:00|文本)`（文本内 `\` / `|` / `)` 转义；无文本时 `@reminder(2026-01-01T09:00)`；可往返导入，**`done` 不写入 Markdown**）；HTML `span.reminder` 胶囊（`data-reminder-at` / `data-reminder-text` / `data-reminder-done`，过期 `overdue`、完成 `done` 样式）；DOCX 纯文本胶囊降级（过期红 / 完成灰删除线）。
- **兼容**：旧文档无 `reminder` 字段照常读写；Markdown 提醒的 `done` 状态在往返中丢失（见已知限制）。

### 图片增强规则（`width` / `align` / `caption`，Batch 2）

- **数据模型**：`image` 块 `width?: number`（**1–100 的整数百分比**，缺省 100%）、`align?: "left"|"center"|"right"`（缺省居中；`justify` 等非法值丢弃）、`caption?: string`（≤300，图片下方说明；`alt` 仍是替代文本，二者可同时存在）。
- **规范化**：非数字 / ≤0 / 非法宽度丢弃；>100 收敛到 100；`caption` 去控制字符并截断 300；未知字段丢弃。旧文档的 px 宽度（如 320）按同名字段收敛到 100%（语义已从 px 改为百分比）。
- **编辑器**：图片下方说明输入（`doc-image-caption`）；悬停工具条（`doc-image-toolbar`）提供宽度 25/50/75/100% 预设（`doc-image-width-*`）、左/中/右对齐（`doc-image-align-*`）、替代文本（`doc-image-alt`）与换图；拖拽右边缘手柄（`doc-image-resize`）按画布宽度实时预览、pointerup 一次写回百分比。
- **导出**：HTML `figure` 内联 `text-align` + `img width:<n>%` + `<figcaption>`（优先显示 caption，没有时回退 alt）；Markdown 图片行下一行输出 `*说明*`（导入不会自动还原为 caption，见限制）；DOCX 段落对齐 + 「宽度 n%」可读提示 + 说明斜体段落（DOCX 不嵌入本地图片，宽度无法真实作用在图片上）。
- **图片说明参与搜索/纯文本**：`blockToPlainText` 把 alt 与 caption 都纳入 `text_content`。

### 图片裁剪 / 蒙版规则（`crop` / `mask`，Batch 4）

- **数据模型**：`image` 块新增 `crop?: {top, right, bottom, left}` 与 `mask?: "rect"|"rounded"|"circle"`；
  四边均为 **0–90 的整数百分比**，`left+right ≤ 90`、`top+bottom ≤ 90`（避免把图片裁到不可见）。
- **规范化**：负数收敛到 0、>90 收敛到 90；左右 / 上下合计超限时收缩后一侧（先右 / 下）；
  四边全 0 视为未裁剪（`crop` 不落库）；非法 / 未知 `mask` 丢弃（默认矩形）；未知字段丢弃。
  裁剪 / 蒙版与宽度、对齐、说明可同时存在；`cloneBlockTree` 深拷贝 `crop`。
- **编辑器**：图片工具条「裁剪」（`doc-image-crop`）打开裁剪弹层（`doc-image-crop-dialog`）：
  上/右/下/左四边滑杆（`doc-image-crop-<边>`，上限动态扣除对边占用）+ 数字输入 + 实时预览
  （容器 + clip-path + 内层百分比放大偏移）+ 蒙版按钮（`doc-image-crop-mask-*`）+ 重置
  （`doc-image-crop-reset-dialog`）+ 应用（`doc-image-crop-apply`）；工具条蒙版快捷按钮
  `doc-image-mask-rect/rounded/circle`、重置 `doc-image-crop-reset`；在线渲染与只读渲染使用
  同一套 `imageCropStyles` 纯函数（`web/src/apps/office/docs/model.ts`）。
- **HTML 导出**：无裁剪且矩形蒙版时保持 Batch 2 普通图片输出；有裁剪 / 蒙版时输出
  `<figure class="image-cropped">` + `<div class="img-crop">`（`overflow:hidden`、圆角 / 圆形
  `clip-path`）+ 内层 `<div class="img-crop-inner">`（左右裁剪用 `width: 100/(100-左右合计)` 百分比放大 +
  负 `margin-left` 偏移）+ `img { clip-path: inset(上% 0 下% 0) }`（上下裁剪）。
  不读取图片内在尺寸，因此上下裁剪是百分比近似（导出件保留正确的裁剪比例数据，极端非对称裁剪
  可能留下少量留白，见已知限制）。
- **Markdown**：降级为普通图片（`![alt](src)`），不写裁剪 / 蒙版语法。
- **DOCX**：不嵌入图片，保留宽度 / 对齐 / 说明，并追加中文降级说明
  （`裁剪：上 X% 右 Y% 下 Z% 左 W%`、`蒙版：圆角 / 圆形`、`DOCX 不支持图片裁剪`）。
- **Agent**：不新增工具；`docs_append_blocks` / `docs_update_block` 的 block JSON 可直接带
  `crop` / `mask`（`block schema` 已暴露），`docs_read` 的图片块描述会显示裁剪与蒙版摘要。

### 封面与图标规则（Batch 4）

- **存储**：图标 emoji 与封面沿用既有 `office_docs.icon / cover` 列（`PATCH /docs/:id {icon, cover}`）；
  图标大小 / 位置存 `DocContent.meta.iconSize / iconPosition`（随正文 content 一起保存，旧文档缺省
  `md` + `left`）。两者都是「展示元信息」，不进入评论 / 版本正文语义。
- **封面库**：编辑器标题区「添加 / 更换封面」（`docs-cover-toggle`）打开 `doc-cover-picker`：
  9 个内置渐变 / 纯色预设（`COVER_PRESETS`，`doc-cover-preset`）、图片 URL 输入（`doc-cover-url` +
  `doc-cover-apply`，仅 http(s)）、上传（`doc-cover-upload`，复用 `POST /api/office/uploads` 的同一套
  校验与落盘，返回的 `/api/office/files/<name>` 也可作为封面值）、移除封面（`doc-cover-remove`）。
  服务端 `sanitizeCover` 只接受 `#hex` / 渐变 / http(s) URL / 本应用上传读取地址
  （其它值按“移除封面”处理）。
- **图标选择器**：`DOC_EMOJI_CATEGORIES` 提供 **6 类 × 24 = 144 个**常用 emoji（≥120），
  `doc-icon-picker` 内含搜索框（`doc-icon-search`）、分类切换（`doc-icon-category-*`）、
  emoji 网格（`doc-icon-emoji`）、大小（`doc-icon-size-sm/md/lg`）、位置
  （`doc-icon-position-left/top`）与移除图标（`doc-icon-remove`，PATCH `icon:null`）。
- **导出**：HTML 输出封面横幅（渐变 / 纯色 = `background`，http(s) 图片 = `<img>`，上传的本地封面能读到
  文件时内联为 data URL）+ 带尺寸 class 的图标 `<span class="doc-icon">`；Markdown 标题写成
  `# {emoji} {标题}`，封面写成 `<!-- 封面：{值} -->` 注释（不污染正文渲染）。

### 文档模板库规则（Batch 4）

- **数据**：`server/apps/docs/templates.ts` 定义 `DOC_TEMPLATE_CATEGORIES`（6 个分类：
  商务 / 项目管理 / 产品 / 写作 / 教育 / 个人）与 `DOC_TEMPLATES`（**20 套**），每套含
  `id / name / description / icon / title / category / markdown`；模板正文是 Markdown
  （标题 / 章节 / 表格 / 待办 / 引用等），新建时走既有 `markdownToBlocks` 解析链路，不新增块类型。
- **接口**：`GET /api/office/docs/templates` 返回 `{ok, categories, total, templates}`；
  该路由注册在 `GET /docs/:id` 之前（与 `/docs/tree` 同一处理），不会把 `templates` 当成文档 id。
- **前端**：`web/src/apps/office/docs/templates.ts` 只镜像分类顺序与 `groupTemplatesByCategory`
  分组函数（分类 id / label 与服务端一致，测试守护）；首页「新建文档」弹窗首次打开时拉取模板库，
  按分类分组渲染（`docs-template-catalog` / `docs-template-category-<id>` / `docs-template-card`，
  另有 `docs-template-blank` 空白文档）；点击模板调用 `POST /docs {title, icon, markdown}`。
- **失败降级**：模板接口失败时弹窗显示 `docs-template-error` + 重试按钮，空白文档始终可用。

### 文档锁定规则（`meta.lock`，Batch 4）

- **数据模型**：`DocContent.meta.lock === true` 表示锁定（旧文档无 meta → 未锁定）；
  `PATCH /docs/:id {locked:true|false}` 走元信息通道（读当前 content → 写 meta → 正常推进 revision），
  锁定时也允许解锁 / 再加锁；`normalizeDocMeta` 只保留 `lock:true`（false / 缺省不落库）。
- **服务端拦截**：锁定文档的**正文写操作**统一返回 HTTP **403**
  `{ok:false, code:"locked", error:"文档已锁定（只读），无法修改正文；请先解锁…"}`，覆盖：
  `PATCH content/blocks/markdown/page/parentId`、块增 / 删 / 改 / 移 / 复制、`replace-text`、
  **版本恢复**。显式 `forceUnlock:true`（body / 工具参数）会先清除锁定再继续本次写入。
- **仍可操作**：评论 CRUD、手动存版 / 版本列表 / 版本查看 / 版本对比、导出、复制文档、
  回收站 / 恢复 / 彻底删除、标题 / 图标 / 封面 / 收藏 / 文件夹 / 锁定本身等元信息写；
  `PATCH {locked:false}` 是推荐的解锁方式（编辑器解锁按钮走这条路径并在解锁后立即落库）。
- **编辑器**：顶栏锁按钮（`docs-lock-toggle`，🔒 / 🔓）切换；锁定时显示只读横幅
  （`docs-locked-banner` + `docs-unlock`），标题输入只读、正文改用 `StaticBlocks` 只读渲染
  （无 gutter / 拖拽 / 块菜单 / 表格编辑 / 图片工具条），`mutateContent` 额外兜底拦截；
  评论 / 版本 / 大纲面板、导出、打印、复制、返回列表保持可用；解锁需要确认弹窗。
- **本地 meta 同步**：编辑器在锁定 / 图标偏好变更时同步更新本地 content 快照，避免后续正文自动保存
  用旧 meta 覆盖刚改的锁定 / 图标状态（服务端 content 写入也保留 meta 字段）。
- **Agent**：`docs_update_meta {locked}` 锁定 / 解锁，`docs_read` 头部显示「已锁定（只读，正文写需先解锁）」；
  10 个内容写工具（`docs_replace_content` / `docs_append_blocks` / `docs_insert_blocks` /
  `docs_update_block` / `docs_delete_block` / `docs_move_block` / `docs_duplicate_block` /
  `docs_replace_text` / `docs_restore_version` / `docs_upload_image`）支持可选 `forceUnlock:true`。

### 整篇翻译来源规则（`meta.translatedFrom`，Batch 11）

- **数据模型**：`DocContent.meta.translatedFrom?: { sourceDocId, target, translatedAt }`，
  `target` ∈ `zh` / `en`，`translatedAt` 为 ISO 时间串。只有「整篇 AI 翻译生成副本」会写入该字段，
  原文与普通文档没有它（旧文档无需迁移）。`normalizeDocMeta` 做严格校验：`sourceDocId` 必须是合法文档 id、
  `target` 必须是 zh/en、`translatedAt` 必须可解析，任一项非法则整体丢弃（不写半份元信息）。
- **生成方式**：`POST /docs/:id/translate` / `docs_translate` 调用 `runDocsTranslate`：读取原文 Markdown →
  模型翻译（首行 `# 译文标题`）→ 清洗并解析为块 → `createDoc` 创建**新文档**（一次 INSERT，revision = 1）。
  新文档标题 = 显式 `title` > AI 翻译标题 >「原标题 +（英文/中文）」；`parentId` / 文件夹 / 图标 / 封面 /
  页面设置继承原文；原文只读、不写库、不推进 revision、评论与版本历史不复制。
- **列表展示**：`toDocsItem` 把 `content.meta.translatedFrom` 透传到 `item.meta.translatedFrom`，
  文档首页据此显示「译文」徽标（`data-testid="doc-translated-badge"`，tooltip「译自 doc_xxx（英文/中文）」）；
  编辑器标题区显示「译文 · 英文/中文」徽标（`data-testid="doc-translated-chip"`，点击打开原文）。
- **乐观并发**：请求可带 `expectedRevision`（原文版本）；翻译只读原文，但创建副本前会在事务内
  `assertExpectedRevision`，原文在翻译期间被改则返回 **409**，不创建副本、不改原文。
- **上限**：原文 Markdown ≤ **20,000** 字符（超过 400 `ai_too_long`）；空文档 400 `ai_empty`；
  译文输出清洗上限 **60,000** 字符（中↔英转换会改变长度，不套用 AI 助手的 20k 输出上限）；
  单次模型调用超时 **60 秒**（`DOCS_TRANSLATE_TIMEOUT_MS`），失败 / 超时 502 `ai_failed` / `ai_timeout`。

### 与文档对话检索规则（Ask AI，Batch 13）

`POST /docs/:id/ask` 是**只读**端点：不新增表 / 列 / 块字段，不写库、不推进 revision；
检索完全在内存中确定性完成（**不依赖向量库 / embedding / 外部检索服务**）。

- **文本提取（`extractAskChunks`）**：按阅读顺序遍历 `content.blocks`，把有文字的块转成可引用文本块：
  - 正文 / 标题 / 列表 / 待办 / 引用 / 高亮块：`spans` 正文 + 行内公式 LaTeX + 提及标题 / 名字 +
    `[脚注] 正文` + 提醒文案（`⏰ 时间 · 文本`）；表格按行 `单元格 | 单元格` 拼接；
    代码块取 `text`、公式块取 `latex`、图片取 alt / caption / src、附件取文件名、内嵌 / 书签取标题；
  - **分栏块展开为栏内块**（引用落在栏内块自己的 `blockId` 上）、折叠块摘要与子块分别成块；
    目录 / 子页面列表 / 分割线是派生内容，不参与检索；
  - 每个块记录 `blockId` / `order` / `position`（0 文首 → 1 文末），**引用块的 `blockId` 一定能在块树中定位**
    （前端点击引用据此滚动）。
- **问题分词（`tokenizeAskQuestion`）**：NFKC + 小写；连续汉字段切 **2-gram**（单字段保留单字），
  英文 / 数字按单词切分；过滤中英文停用词（的 / 了 / 什么 / 文档 / 内容 / the / what / document …）、
  去重、最多 **48** 个关键词。
- **打分排序（`rankAskCitations`）**：每个块得分 = Σ 关键词出现次数（同一关键词最多计 3 次）× **100**
  \+ 位置权重（`round((1 - position) × 20)`，0–20）。只保留命中块，按得分降序、阅读顺序升序取
  **≤5** 个；每个引用块 `truncateAskCitation` 清洗为单段文本并截断到 **≤800** 字符（末尾 `…`）。
  问题没有任何关键词命中时（如「总结一下」全是停用词）退回**开头 ≤5 个文本块**，保证宽泛问题也有上下文。
- **提示词（`buildDocsAskPrompt`）**：系统提示要求「只依据引用内容回答、不要编造、引用不足时明确说
  文档中没有找到相关信息、引用时用 `[n]` 标注、优先围绕选区回答」；用户消息包含文档标题、问题、
  可选选区（≤4000 字符）、最近对话（从最近一条往前拼，总预算 **12,000** 字符）与引用块列表
  （`[n] 块 blk_x` + 截断文本）。
- **回答（`cleanAskAnswer`）**：复用 AI 助手清洗（去 BOM / CRLF、剥掉整体代码围栏、去掉「好的，以下是…：」
  寒暄、折叠空行），截断到 **20,000** 字符；返回 `{answer, model, citations, usedChars}`，
  `usedChars` = 实际拼入提示词的 `system + user` 字符数。
- **限制**：问题 **1–2000** 字（空 / 超长 400 `ai_bad_question`）；文档文本 ≤ **20,000** 字符
  （空 400 `ai_empty`、超长 400 `ai_too_long`）；历史最近 **6 轮（≤12 条）**、每条 ≤**4000** 字符，
  超出从最早丢弃；选区 ≤**4000** 字符；未配置模型 400 `ai_unavailable`；上游失败 / 超时
  （**30 秒**，`DOCS_ASK_TIMEOUT_MS`）502 `ai_failed` / `ai_timeout`。`insert` 字段仅为协议占位：
  端点永远不写正文，前端插入走块写入（一次 `mutateContent` + 自动保存，带 `expectedRevision`）。

### 页眉页脚规则（`page.header` / `page.footer`，Batch 2）

- **数据模型**：`DocPage.header?: string`、`footer?: string`，各 **≤200 字符纯文本**；去控制字符、换行折叠为空格、`trim()`；空串不写入 `page`（旧文档无该字段照常工作）。
- **变量**：`{title}` → 文档标题；`{page}` → 页码。纯函数 `replacePageVars(template, {title, page})`（服务端 `model.ts` 与前端 `page.ts` 同一实现，测试守护一致）：缺省 `page` 时 `{page}` 替换为空串，未知 `{…}` 原样保留。
- **编辑器**：页面设置浮层（`docs-page-setup`）新增页眉（`docs-page-header`）/ 页脚（`docs-page-footer`）输入，随正文自动保存；**屏幕编辑态不显示页眉页脚**。
- **打印 / PDF**：`.doc-print-header`（存在页眉时）与 `.doc-print-footer` 使用 `position: fixed` + `@media print` 在每页重复显示，文本已做 `{title}` 替换；`{page}` 的实际页码由 `@page` 边距盒（`@bottom-center` + `counter(page)/counter(pages)`）生成（Chromium 131+ / 新版 Electron 支持；旧运行时可用浏览器自带页眉页脚显示页码）。
- **HTML 导出**：`@page` 写入纸张/方向/页边距与页码边距盒；页眉/页脚写成打印时固定定位的 `<header class="doc-page-header">` / `<footer class="doc-page-footer">`（`{title}` 已替换），并在 `@media print` 下为正文增加上下留白。
- **DOCX**：用 `docx` 包的 `Header` / `Footer` 写入文本；`{page}` 写成 Word 页码域（`PAGE`），Word 中显示真实页码；无页眉页脚的文档不生成 header/footer part。
- **PATCH 语义**：`PATCH /docs/:id` 的 `page` 为对象时是**局部补丁**，只覆盖传入字段（size/orientation/margin/header/footer），未传字段保持原值；`page:null` 清除整份页面设置。

### 目录块规则（`table_of_contents`）

- 目录块**不保存条目内容**：没有 `spans` / `rows`，条目在读取时从当前文档 heading 块实时生成，因此修改标题后目录自动更新；Batch 10 起块上只保存**显示设置** `{levels?, hiddenHeadings?, showPageNumbers?, style?}`，**缺省值不写回**（旧目录块 = 零配置 = 原有行为，无需迁移）。
- 条目来源与右侧大纲一致：只统计 heading 块（H1-H6，含折叠块内标题），**目录块本身不算进大纲**；
  文档没有标题时编辑器显示空态提示，Markdown 导出生空列表，HTML/DOCX 导出显示「暂无标题」提示。
- **显示设置规则（Batch 10，服务端 / 前端同一套纯函数）**：
  - `levels?: number[]`：只显示这些标题层级，取值是 `[1,2,3,4,5,6]` 的非空子集（Batch 15 起支持 H5/H6）；去重、升序，非法 / 空数组回退缺省 **`[1,2,3]`**（H4–H6 默认不进目录）。
  - `hiddenHeadings?: string[]`：按**标题文本**隐藏条目（trim 后精确匹配），≤**30** 条、单条 ≤**200** 字符，自动去重 / 去控制字符；不存在的隐藏文本忽略。
  - `showPageNumbers?: boolean`：缺省 `false`。HTML / 打印导出在目录链接后显示目标标题所在页码（打印样式里的 CSS `target-counter(attr(href), page)`，分页媒体渲染器生效；不支持该 CSS 的浏览器只是不显示页码）；编辑器前端预览显示**序号**；DOCX 无法预知分页，不写页码。
  - `style?: "bullet" | "numbered" | "plain"`：缺省 `"bullet"`；`numbered` 输出数字编号，`plain` 无符号。
  - 设置只影响目录渲染，不影响正文标题、大纲、字数与搜索；**块树复制 / 移动 / 文档复制**都会保留配置（`cloneBlockTree` 深拷贝数组）。
- 单例只是 UI 建议：模型允许多个目录块（各自渲染同一份目录），数量计入文档总块数上限 2000。
- 目录条目上限 **200**（`MAX_TOC_ENTRIES`）；超出部分不进入目录，在线渲染 / Markdown / HTML / DOCX 一致。
- anchor 规则（Markdown 链接与 HTML `id` 完全一致）：标题文本转小写，字母 / 数字 / CJK 之外的字符
  折叠为 `-`，去首尾 `-`、截断 60 字符，空标题用 `section`；重复标题依次追加 `-2`、`-3`…
  保证同文档内 `id` 唯一（`extractToc` / 前端 `buildTocEntries` 是同一套纯函数）。
- Markdown 导出为嵌套链接列表（如 `- [总览](#总览)` / `  - [细节](#细节)`），缩进按目录最浅标题归一；
  Batch 10 起遵循 `levels` / `hiddenHeadings` 过滤（样式统一降级为链接列表；正文标题整体降一级，但目录过滤仍按原文 1–6 级标题）。
  HTML 导出为可点击的 `<nav class="toc">` 锚点列表（非缺省样式带 `data-style` / `data-levels` / `data-page-numbers`），正文 heading 带对应 `id`；
  DOCX 导出为带标题文字的普通段落列表（按层级缩进 + `styles` 对应的 `• ` / `n. ` 前缀，遵循过滤，不写 Word 域，打开时不会提示「更新域」）。
- 从 Markdown 重新导入时，目录会变成普通链接列表（Markdown 标准没有「目录块」语法）；
  需要目录块时在编辑器中用 `/目录` 或 `+` 菜单插入。

### 智能排版规则（Batch 10，`web/src/apps/office/docs/smart-format.ts`）

- **纯前端确定性能力**：`planSmartFormat(blocks, {trimTables?})` 返回 `{blocks, changes, stats}`，不调用模型、不新增 Agent 工具、不写库；报告先预览，确认后编辑器和普通编辑一样走「一次 `mutateContent`（一次撤销快照）+ 一次 800ms 防抖内容 PATCH（带 expectedRevision）」。
- 规则：连续空段落合并为 1、文首 / 文末空段落移除；删除无可见文本的标题；标题 / 段落 / 列表 / 待办 / 引用 / 高亮块首尾空白清理；全角空格（U+3000）折叠为普通空格；列表缩进收敛到 0–8，相邻列表项缩进跳跃 >1 时收敛到「上一项 +1」；删除空引用 / 空高亮块；折叠块子块与分栏栏内块**递归**处理（分栏清空后补一个空段落占位）。
- 表格裁剪是**可选**（默认关闭，避免误删有意的空行 / 空列）：勾选后裁剪末尾空行 / 空列，并同步 `colWidths` / `cellStyles` / `merges`。
- **幂等**：应用两次时第二次 `changes=[]`、所有 `stats=0`；不修改入参；只去首尾空白 / 清理全角空格，不改写文字内容、不重排块顺序、不动代码块 / 公式 / 表格单元格文字 / 图片说明。
- 统计 `stats {emptyParagraphs, emptyHeadings, spaces, listItems, emptyContainers, tableRows, tableColumns}` 在排版报告（`docs-smart-format-report`）中展示，可「应用排版」「撤销本次排版」。

### 上限与安全（`model.ts`）

- 单文档块数 ≤ **2000**（含嵌套块与分栏内块），超限截断并返回 `warnings`；块级写接口超限返回 400。
- 嵌套深度 ≤ **6**（顶层为 0）；分栏内子块另有 **4 层**上限（栏内直接子块为 1），且分栏不能嵌套。
- 分栏块 **2–5 栏**（`MIN_COLUMNS`/`MAX_COLUMNS`），空栏补空段落、超限裁剪并 warning；`widthRatios` 归一化为总和 100。
- 单块文本 ≤ **20000** 字符（行内 spans 合计 / 代码块），表格 ≤ **50 行 × 20 列**、单元格 ≤ 5000 字符，
  单表格合并区域 ≤ **400** 个、单元格样式条目 ≤ **400** 个；列宽 24–800px。
- 文件 / 附件：显示名 ≤200 字符、MIME ≤120 字符、单文件 ≤ **20MB**（服务层上限）；
  内嵌块 URL ≤ **2000** 字符且仅 http(s)。代码高亮对超过 20000 字符的代码截断并追加省略号。
- **Batch 2**：公式 LaTeX ≤ **2000** 字符；提及 @文档 id 1–80 位 `[A-Za-z0-9_-]`、title ≤200、@用户 name ≤100；
  图片宽度 1–100（百分比整数）、说明 ≤300；页眉/页脚各 ≤200 字符纯文本。
- **Batch 4**：图片裁剪四边各 0–90 的整数百分比，左右 / 上下合计各 ≤90（超限收敛、全 0 丢弃）；
  `DocContent.meta` 只保留白名单字段（`lock` 布尔、`iconSize` sm/md/lg、`iconPosition` left/top），未知字段丢弃；
  封面只接受 `#hex` / 渐变 / http(s) URL（≤300 字符）。
- **Batch 6**：图片区域评论锚点 `blockId` 1–80 字符；`rect` 四值为 0–1 数字，`w/h` 最小 **0.02**，
  `x+w ≤1` / `y+h ≤1`（超界收敛，保留 4 位小数）；评论正文沿用 ≤2000 字符、author ≤60 字符；
  `anchor_json` 允许旧评论为 NULL，坏 JSON 按无锚点解析（不抛错）。
- **Batch 7**：评论正文上限 2000 → **4000** 字符（`MAX_COMMENT`），author ≤60 不变；
  评论 @提及 @用户 展示名 ≤**100**、@文档 id 1–80 位 `[A-Za-z0-9_-]`、@文档 标题 ≤**200**、
  单个 token 原始内容 ≤**600** 字符、单条评论最多识别 **50** 个提及（超出降级为纯文本）；
  长图导出：内容宽度 **360–1600px**、高度 ≤**40000px**、分页 **4000px**、缩放 **1–2×**、
  单张画布边长 ≤**16384**、像素总量 ≤**4800 万**，长图标题截断 **80** 字符。
- **Batch 8**：评论图片附件单条评论 ≤**4** 张（`MAX_COMMENT_ATTACHMENTS`）、单张 ≤**5MB**
  （`MAX_COMMENT_ATTACHMENT_SIZE`，与图片上传端点的 8MB 上限独立）、仅 png/jpeg/webp/gif
  （`COMMENT_ATTACHMENT_MIMES`）；附件 `url` 只允许 `/api/office/files/<name>.<ext>`，
  远程 http(s) / 其它路径一律 400；附件展示名 ≤200；评论正文上限仍 4000；
  `@所有人` token `@{all}` 不接收参数（带参数按非法 token 降级为纯文本）；
  AI 改写（rewrite）选中文本 ≤**2000** 字符（`MAX_AI_REWRITE_CHARS`），超出 400 `ai_bad_selection`。
- **Batch 14**：评论富文本可见纯文本长度 ≤**4000**（`MAX_COMMENT`，Markdown 标记与链接 URL 不占
  可见长度）；原始输入 ≤**8000** 字符（`MAX_COMMENT_RAW`，超出 400 `bad_comment`）；
  链接 URL ≤**2048** 字符（`MAX_COMMENT_LINK_URL`）且仅 http/https（无空白 / 控制字符 / `<>"'`），
  非法链接 / 未闭合标记 / 非法提及按纯文本降级并计入 `invalid`（写响应 `warnings` 中文提示）；
  鉴权 / 长度 / `expectedRevision` / 锁定规则与其它评论写一致；不做深层嵌套。
- **Batch 16**：引用容器子块 **1–20** 个（`MAX_QUOTE_CONTAINER_CHILDREN`），只允许
  `paragraph` / `bulleted_list` / `numbered_list` / `todo` / `code`（`QUOTE_CONTAINER_CHILD_TYPES`）；
  内层 `quote_container` / 标题 / 表格 / 分栏 / 图片等一律丢弃并写中文 warning，空容器整块丢弃；
  `style` 只接受 `default` / `note` / `warning` / `tip`（非法回退 default，default 不写回块数据）；
  子块计入 2000 块上限与嵌套深度 6 层限制；`moveBlockInTree` / `insertBlockList` 把块放进容器时
  同样校验类型与数量（HTTP 400 `bad_block_position` 中文错误）。阅读态（只读预览）是**纯前端状态**：
  不新增数据字段 / 端点 / 工具，无服务端长度或权限变化。
- `text_content` 提取上限 200000 字符；标题 ≤ 200 字符。
- 颜色仅接受 `#hex` / `rgb()` / `rgba()` / `hsl()` / 安全颜色名；链接仅 http(s)/mailto/#；
  图片仅 http(s)、本地绝对路径（含上传 URL）与受支持 data URL（拒绝 `//` 协议相对地址）；
  HTML 导出对全部文本转义。
- 页面设置只接受枚举白名单（A4/A3/Letter、portrait/landscape、narrow/normal/wide），
  非法值收敛到默认值；不引入任意 CSS/尺寸注入。
- 数据库里的历史 JSON 解析失败时回退为空文档（`readDocContent`），不会让接口 500。

## 4. HTTP API

前缀 `/api/office/docs`，挂在每用户 router 上，继承既有 `x-user` 隔离；成功
`{ ok: true, ... }`，失败 `{ ok: false, code, error }`（中文 error）。
上传/文件端点位于同一 per-user router 的 `/api/office` 下。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/docs?trashed=&folder=&starred=&q=&sort=&limit=` | 列表；`sort=updated\|created\|title`；`q` 同时匹配标题与正文 |
| POST | `/docs` | 新建 `{title?, folderId?, icon?, cover?, blocks?, markdown?}`；Markdown 首个 `#` 标题作为文档标题且不重复进入正文 |
| GET | `/docs/:id` | `{item, content}`，item 额外带 `words/blockCount/versionCount/commentCount/trashed/cover/locked` |
| GET | `/docs/templates` | **模板库（Batch 4）**：`{ok, categories, total, templates}`，20 套 / 6 分类，模板内容是 Markdown（注册在 `/:id` 之前） |
| PATCH | `/docs/:id` | `{title?, icon?, cover?, starred?, folderId?, content?, blocks?, markdown?, page?, pageSetup?, locked?, iconSize?, iconPosition?, forceUnlock?, recordVersion?}`；`page` 为 `{size?, orientation?, margin?, header?, footer?}`（只改页面设置，对象形式为局部补丁），`page:null` 清除；**Batch 15 `pageSetup` 为 `{headerText?, footerText?, showPageNumbers?, startPage?}`（对象形式为局部补丁，首次写入会把旧 `page.header/footer` 带入；`pageSetup:null` 清除）**；`locked` / `iconSize` / `iconPosition` 走元信息通道（锁定时也可写），`forceUnlock:true` 显式解锁后再写正文 |
| DELETE | `/docs/:id` | 默认移入回收站；`?force=1` 彻底删除（含评论与版本） |
| POST | `/docs/:id/restore` | 从回收站恢复（非回收站文档返回 400） |
| POST | `/docs/:id/trash` | 兼容别名（等价于 DELETE 不带 force） |
| POST | `/docs/:id/duplicate` | 复制 `{title?}`；块 id 全部重新生成，不复制评论/版本 |
| POST | `/docs/:id/blocks` | `{blocks[] \| markdown, after?: blockId, index?: number}` 追加/插入 |
| PATCH | `/docs/:id/blocks/:blockId` | `{patch}`（深合并）或 `{block}`（全量替换），保留块 id；表格合并用 `patch.merges` |
| DELETE | `/docs/:id/blocks/:blockId` | 删除块（含子块）；body 可选 `forceUnlock:true`（锁定文档显式解锁后删除） |
| POST | `/docs/:id/blocks/:blockId/move` | `{after? \| parent?}`；禁止移入自身子树 |
| POST | `/docs/:id/blocks/:blockId/duplicate` | 复制块（含子块）到原块之后；body 可选 `forceUnlock:true` |
| POST | `/docs/:id/replace-text` | `{find, replace, all?}` → `{replaced}`（不区分大小写，覆盖 spans/代码/表格/图片说明/书签） |
| GET/POST | `/docs/:id/comments` | 评论线程列表（根评论含 `replies[]`，每条评论带可选 `anchor`、`attachments` 与 **Batch 14 `segments`**，另带 `total/unresolvedRoots/replies`）/ 新建 `{body, blockId?, anchor?: {blockId, rect:{x,y,w,h}}, anchorText?, author?, parentId?, attachments?}`（**Batch 6**：`anchor` 图片区域评论，rect 为相对图片显示区域的 0–1 比例、w/h ≥0.02；块不存在 400 `block_not_found`、非图片块 400 `block_not_image`、区域/blockId 不一致或非法 400 `bad_comment_anchor`；回复自动继承根锚点；**Batch 7**：`body` 支持 @提及 token（`@{user:名字}` / `@{doc:文档id:标题}` / `@{all}`），服务端规范化后存储 / 原样返回，非法 token 降级为纯文本，空正文仍 400 `bad_comment`；**Batch 14**：`body` 是**受限 Markdown 子集**（`**粗体**` / `*斜体*` / `~~删除线~~` / `` `代码` `` / `[文字](https://…)` / 换行 + @提及），可见长度 ≤4000、原始输入 >8000 400 `bad_comment`「评论正文过长」，未闭合标记 / 非法链接按纯文本并在响应顶层给出中文 `warnings[]`，每条评论返回 `segments`；**Batch 8**：`attachments` 为 ≤4 张评论图片（`[{url, mime, size, name}]` 或本地 URL / data URL 字符串，单张 ≤5MB、仅 png/jpeg/webp/gif），data URL 落盘为本地 URL，非法 400 `bad_comment_attachment`（中文带序号）；回复同样支持附件，旧评论无该字段） |
| PATCH/DELETE | `/docs/:id/comments/:commentId` | `{body?, resolved?}`（回复不可单独 resolved；改正文 / 解决保留 `anchor` 与 `attachments`，**Batch 8 起 PATCH 不修改附件**；**Batch 14：`body` 走评论富文本规范化**（Markdown 子集 + @提及，语义同 POST），写响应返回 `comment.segments` 与中文 `warnings[]`，并继续支持 `expectedRevision` 409）/ 删除（根评论级联回复） |
| GET/POST | `/docs/:id/versions` | 版本列表（meta）/ 手动存版 `{label?}` |
| GET | `/docs/:id/versions/:versionId` | 版本内容 `{version, content}` |
| POST | `/docs/:id/versions/:versionId/restore` | 恢复版本（恢复前自动备份当前内容）；body 可选 `forceUnlock:true`（锁定文档显式解锁后恢复） |
| GET | `/docs/:id/stats` | `{stats:{words, chars, blocks, readingMinutes}, comments, resolvedComments, versions}` |
| POST | `/docs/:id/ai` | **AI 写作助手（Batch 5 / 8）**：`{action, selection?, instruction?, target?}` → `{ok:true, action, text, model}`；`action` 六个（summarize / continue / polish / translate / **outline / rewrite**）；正文由服务端从当前文档生成 Markdown，**不写库**、不推进 revision；未配置模型 → **400** `ai_unavailable`，非法 action → 400 `ai_bad_action`，**改写缺选区 / 选区 >2000 字 → 400 `ai_bad_selection`**，空内容 → 400 `ai_empty`，上游失败 / 超时 → **502** `ai_failed` / `ai_timeout`（中文 error） |
| POST | `/docs/:id/ask` | **与文档对话（Ask AI，Batch 13）**：`{question, selection?, history?: [{role:"user"\|"assistant", text}], insert?: false}` → `{ok:true, answer, model, citations:[{blockId, text, score}], usedChars}`；服务端从当前文档 blocks 做**确定性检索**（中文 2-gram + 英文单词分词、忽略停用词；关键词命中 ×100 + 位置权重 0–20；≤5 个引用块 / 每块 ≤800 字符），拼入提示词后交给已配置模型**只依据引用内容**回答；answer 清洗去寒暄 / 围栏、≤20,000 字符；**不写库、不推进 revision**（`insert` 仅为协议占位）。问题 1–2000 字（400 `ai_bad_question`）、文档文本空 / >20,000 字符 → **400** `ai_empty` / `ai_too_long`、未配置模型 → **400** `ai_unavailable`、上游失败 / 超时（30s）→ **502** `ai_failed` / `ai_timeout`；历史最近 6 轮 / 每条 ≤4000 字 |
| POST | `/docs/:id/translate` | **整篇 AI 翻译生成副本（Batch 11）**：`{target?:"en"\|"zh", title?}` → **201** `{ok:true, item（新文档）, warnings, sourceDocId, translatedTitle, stats:{blocks,chars,words,bytes}, model}`；读取当前正文生成 Markdown 后交给模型整篇翻译，**创建新文档副本**（标题 = 显式 `title` > AI 翻译标题 > 原标题 +（英文/中文）；parentId / 文件夹 / 图标 / 封面 / 页面设置继承；新文档 revision=1；`content.meta.translatedFrom` 记录 `{sourceDocId,target,translatedAt}`）；原文不写库、不推进 revision、评论与版本不复制；正文 ≤**20,000** 字符、超时 **60s**；未配置模型 → **400** `ai_unavailable`，空文档 / 超长 → **400** `ai_empty` / `ai_too_long`，上游失败 / 超时 → **502** `ai_failed` / `ai_timeout`，`expectedRevision` 过期 → **409**（不创建副本） |
| GET | `/docs/:id/export?format=md\|html\|docx` | 文件下载；`Content-Disposition` 使用 RFC 5987 中文文件名 + ASCII 回退；**Batch 15：Markdown 导出忽略页眉 / 页脚 / 页码，若文档有页面设置则响应头 `X-Office-Docs-Notice`（URL 编码的中文提示）** |
| POST | `/docs/import` | `{title?, markdown, folderId?, icon?}` 导入 Markdown |
| POST | `/api/office/uploads` | 图片上传 `{name, dataUrl}`（`data:image/png\|jpeg\|webp\|gif;base64,...`，解码后 ≤ 8MB）→ `{name, url, mime, size, kind}`（201） |
| POST | `/api/office/uploads/file` | **通用文件上传** `{name, mime?, dataUrl}`（白名单 pdf/docx/xlsx/pptx/zip/txt/csv/md/png/jpg/…，解码后 ≤ 20MB，拒绝可执行/HTML）→ `{name, displayName, url, mime, size, ext}`（201） |
| GET | `/api/office/files/:name` | 鉴权读取上传文件：白名单文件名 + 防目录穿越；图片返回 `image/*`，通用文件按扩展名返回 MIME（图片/PDF/文本 inline，其它 attachment），带 `private, no-store` 与 `nosniff` |

**乐观并发（Round 5）**：除 `GET`、`POST /docs`（新建）、`POST /docs/import`（新建）、
`/api/office/uploads` 之外，上表所有写端点都接受可选的 `expectedRevision`
（JSON body 字段，或 `If-Match` / `x-office-revision` 头；路径型 DELETE 端点用 body 传）。
过期返回 **409** `{ok:false, code:"revision_conflict", error, revision}`；成功响应的顶层
`revision` 与 `item.revision` 是新版本。不传时行为与旧版一致（last-writer-wins，但仍会 +1）。

**文档锁定（Batch 4）**：锁定文档的正文写端点（PATCH content/blocks/markdown/page/parentId、块增删改移复制、
replace-text、版本恢复）在 `content.meta.lock === true` 时返回 HTTP **403**
`{ok:false, code:"locked", error:"文档已锁定（只读）…"}`；请求 body 或工具参数带 `forceUnlock:true`
时先清除锁定再执行本次写入。评论 / 版本列表 / 存版 / 导出 / 复制 / 回收站 / 元信息写不受影响；
`PATCH /docs/:id {locked:true|false}` 本身走元信息通道，锁定时也可解锁。列表 / 详情 item 带 `locked`。

**引用容器 / 阅读态（Batch 16）**：`quote_container` 块走既有 `PATCH /docs/:id {content|blocks}`
与块级端点（新增 / 更新 / 移动 / 复制都会校验子块类型与数量，失败返回 400 `bad_block_position`
中文错误），**没有新增 HTTP 端点**；阅读态（`?read=1`）是**纯前端 UI 状态**，
不产生任何请求、不写库、不推进 revision（`docs-editor` 根节点带 `data-read-mode="1"`，
URL 用 `history.replaceState` 增删 `read` 参数）。

**AI 写作助手（Batch 5 / 8）**：`POST /docs/:id/ai` 只读（不写库、不推进 revision）：
服务端用 `contentToMarkdown` 把当前正文转成 Markdown 后交给已配置模型；`action` **六种**
（`summarize` / `continue` / `polish` / `translate` / **`outline`（Batch 8：整篇正文 → Markdown
章节大纲，输出只保留标题行；模型返回纯列表时把列表项转成 `## 标题`）** / **`rewrite`（Batch 8：
按 `instruction` 改写选中的文字，只使用 `selection`、不退回整篇正文）**），`selection` 可选
（润色 / 翻译 / 改写优先使用；改写必须有选区且 ≤**2000** 字），`instruction` ≤500 字符、
`target` 为 `zh` / `en`（翻译缺省按源文本是否含中文反向推断）；
输入内容合计 ≤ **20k** 字符、temperature **0.2**、超时 30s。未配置模型（无 Key / 无可用模型）
返回 400 `ai_unavailable`（中文提示先去设置页配置）；改写缺选区 / 超长返回 **400
`{code:"ai_bad_selection", error:"改写需要先选中文字…" / "改写最多支持 2000 字…"}`**（先于模型解析，
未配置模型时也先报选区问题）；上游失败 502；成功返回纯文本（允许 Markdown）与所用 `model`，
前端负责插入 / 替换 / 复制（`outline` 结果常用「插入到文末」，`rewrite` 结果常用「替换选中内容」）。

**与文档对话（Ask AI，Batch 13）**：`POST /docs/:id/ask` 是**只读**端点（不写库、不推进 revision）：
服务端从当前文档的 blocks 提取文本块（含分栏栏内块 / 表格 / 代码 / 脚注 / 提醒），用
**中文 2-gram + 英文单词**分词（忽略中英文停用词）后按「关键词命中次数 ×100 + 位置权重」确定性
检索出 **≤5 个引用块**（每个 ≤**800** 字符，`blockId` 可映射回正文块），把引用块编号后拼入提示词，
要求模型**只依据引用内容**回答（引用不足时明确说明「文档中没有找到相关信息」），返回
`{answer, model, citations, usedChars}`；answer 清洗去寒暄 / 代码围栏并截断到 **20,000** 字符，
`usedChars` 是实际拼入提示词的字符数。请求可带 `selection`（选区问答，≤4000 字符）与
`history`（最近 **6 轮 / ≤12 条**，每条 ≤4000 字符，拼入提示词总预算 12,000 字符），前端点击
「清空对话」只清 UI、不影响文档。问题 **1–2000** 字（空 / 超长 400 `ai_bad_question`）；
文档文本为空 400 `ai_empty`、> **20,000** 字符 400 `ai_too_long`；未配置模型 400 `ai_unavailable`；
上游失败 / 超时（**30s**）502 `ai_failed` / `ai_timeout`。`insert` 字段仅为协议占位——端点永远
不写正文；前端「插入文末 / 插入到光标后」走块写入（一次 `mutateContent` = 一次撤销快照 +
一次 800ms 自动保存 PATCH，带 `expectedRevision`），插入后 toast + `docs-ask-inserted` 提示。
该能力**不暴露 Agent 工具**（Ask AI 依赖「文档 + 对话」交互，Agent 侧应先用 `docs_read` 取内容
自行处理）。

**整篇 AI 翻译生成副本（Batch 11）**：`POST /docs/:id/translate` 是**写端点**（创建新文档），
但**原文只读**：服务端用 `contentToMarkdown` 把当前正文转成 Markdown 交给已配置模型整篇翻译，
清洗后按 Markdown 解析成块，再用 `createDoc` 创建一篇新文档（revision = 1）。翻译提示词要求模型
保留标题层级 / 列表 / 表格 / 代码块 / 链接，并把公式 `$…$`/`$$…$$`、脚注 `[^n]`、`@reminder(…)`、
`[@标题](mention:doc:id)` 提及 token、代码 / 图片 URL 原样保留；输出清洗会剥掉整体代码围栏与寒暄、
补齐未闭合的 ``` / `$$`。服务端还会对比原文与译文的**结构 token 数量**（代码块 / 表格 / 公式 / 脚注 /
提醒 / 提及 / 标题），缺失时返回中文 `warnings`，并列出 Markdown 表达不了的降级项（分栏 / 合并表格 /
附件 / 内嵌 / 图片裁剪 / 目录 / 子页面列表）与「评论与版本历史不复制」提示。
新文档标题优先级：显式 `title` > AI 返回的首行 `# 译文标题` >「原标题 +（英文/中文）」；
`parentId` / 文件夹 / 图标 / 封面 / 页面设置继承原文；`content.meta.translatedFrom` 记录
`{sourceDocId, target, translatedAt}`，文档列表据此显示「译文」徽标。输入正文 ≤ **20,000** 字符、
temperature **0.2**、超时 **60s**；未配置模型 400 `ai_unavailable`、空 / 超长 400 `ai_empty` /
`ai_too_long`、上游失败 / 超时 502 `ai_failed` / `ai_timeout`；`expectedRevision` 只用于校验原文
（过期 409，不创建副本）。该能力**同时暴露为 Agent 工具 `docs_translate`**（整篇翻译是「生成新文档」
的原子操作，与只读的 AI 写作助手不同）；AI 写作助手（summarize / continue / polish / translate /
outline / rewrite）仍只走 HTTP、不暴露工具。

### 版本策略

- 任意内容写入（PATCH content / 块操作 / replace-text）后：若该文档还没有版本，
  或距最近一版 **> 5 分钟**，自动保存一版（label「自动保存」）；
- `recordVersion: true` 强制保存；
- 每个文档只保留最近 **50** 版；
- 恢复版本前会先把当前内容存为「恢复前自动备份」，恢复操作可再回滚；
- 手动存版与版本恢复也会推进 `revision`（它们同样有 `expectedRevision` 校验）。

### 自动保存与一致性

- 每次写操作都在一个 SQLite `BEGIN IMMEDIATE` 事务内完成，同时更新
  `updated_at / content_json / text_content / word_count`，列表/搜索不会读到半份文档。
- 每个写操作结果都返回更新后的 `item`（块数、字数、版本状态）与顶层 `revision`，Agent 不需要重复读全文。
- 前端编辑器加载/保存后记录 `revision`；800ms 防抖自动保存的 `PATCH content` 带
  `expectedRevision`，标题/图标/封面/收藏的 PATCH 同样带当前版本；写响应里的新
  `revision` 会回写本地状态。顶栏在保存状态旁显示 `data-testid="docs-revision"` 小字
  `vN`。
- 其他窗口/Agent 修改后，本窗口下一次输入触发保存时会拿到 409：前端自动重新拉取
  文档（保留画布滚动位置）、更新 `revision` 与内容，显示「已刷新」并 toast
  「内容已在别处更新，已加载最新版本」（错误样式），不会继续用旧版本反复覆盖。
  Phase 1 不做实时推送/SSE 广播，冲突在写入时发现。

### 并发控制（revision，Round 5）

- **读取**：`GET /docs/:id`、`GET /docs`、`GET /api/office/search`、`/api/office/overview`
  的 item 都带 `revision`（旧数据默认 1），客户端据此发起第一次带期望版本的写。
- **写入**：PATCH meta/content/page、块增删改移复制、replace-text、评论 CRUD、手动存版、
  版本恢复、回收站/恢复/彻底删除、duplicate、上传图片并插入、整篇翻译生成副本 —— 全部先在同一事务里
  `assertExpectedRevision`（客户端给了期望版本时）再写内容并 `bumpRevision`，响应顶层带
  新 `revision`，返回的 `item` 也带 `revision`。**不带 expectedRevision 的旧客户端保持
  last-writer-wins，但仍然推进 revision**（向后兼容）。
- **期望版本来源**：请求体 `expectedRevision`，或 HTTP 头 `If-Match` / `x-office-revision`
  （支持裸数字、`"3"`、`W/"3"` 形式；body 优先）。非法/≤0 的值视为未提供。
- **冲突响应**：过期期望返回 HTTP **409**，body
  `{ ok:false, code:"revision_conflict", error:"内容已在别处更新（你的版本 X，当前版本 Y）…", revision: actual, expected }`
  —— 不走通用 fail，保证前端能拿到 `actual` 后立即刷新。冲突写入整体回滚，内容不被覆盖、
  revision 不变。彻底删除的文档行已消失，因此成功后不再返回 revision，但删除前仍会校验期望版本。
- 模块边界：通用逻辑在 `server/apps/revision.ts`（只能由应用层调用，不直接依赖控制面）；
  文档服务层的统一入口是 `withRevisionWrite(db, "office_docs", id, expected, write)`
  （`saveContent` / updateDoc / 评论 / 版本 / 回收站等共用）。
- **同一窗口不自撞版本**：编辑器的正文自动保存、标题/属性 PATCH、收藏 PATCH 都带
  expectedRevision，因此前端在发送前会串行等待另一类写在途完成（最多 3s）；只有真正的
  其他窗口/Agent 写入才会触发 409 刷新，避免「自己和自己冲突」的假提示。

### 图片 / 文件上传与鉴权读取

- 上传走 JSON data URL（现有 HTTP 层统一 `express.json`，不新增 multipart 依赖）：
  前端 `FileReader.readAsDataURL` → 图片 `POST /api/office/uploads` / 文件 `POST /api/office/uploads/file`
  → 服务端解码校验后写入 `<user>/files/office-uploads/`。
- 图片校验顺序：data URL 格式 → 声明类型白名单 → base64 理论大小（> 8MB 直接 413）→
  解码大小 → **文件头 magic** 与声明类型一致（防止任意文件伪装成图片）。
- 文件校验顺序（Batch 1）：扩展名白名单 → data URL 格式 → 声明 MIME 与扩展名一致 → base64 大小
  → 解码大小（> 20MB 413）→ 拒绝可执行/HTML 内容 → 宽松 magic（图片/PDF/ZIP 系）+ 文本类拒绝 NUL。
  落盘名是随机 id + 扩展名，原始文件名只作为块字段（展示用），不会进入文件路径。
- 读取端点挂在每用户 router 上，天然继承 `x-user` 隔离；文件名只允许
  `[A-Za-z0-9_-]{1,80}.(png|jpg|jpeg|gif|webp|pdf|docx|xlsx|pptx|zip|txt|csv|md)`，并校验 resolve 后仍在
  `office-uploads/` 目录内；非法文件名 400、不存在 404。
- 图片和文件均使用 `Cache-Control: private, no-store`，避免浏览器在用户切换后复用附件。通用文件额外带 `X-Content-Type-Options: nosniff`。
- 已知传输限制：入口 `express.json({ limit: "6mb" })`，base64 约膨胀 1.33 倍，
  实际单张图片约 **≤ 4.5MB**、单文件约 **≤ 4.5MB** 才能通过 HTTP 上传（服务层上限分别是 8MB / 20MB）；
  更大文件需要提高入口 JSON 限制（共享文件，本轮不允许修改）。

### 导出

| 格式 | 内容 | 说明 |
|---|---|---|
| `md` | 文档标题作为 `#`，正文标题整体降一级 | 标题/列表/待办/引用/代码（保留围栏语言）/表格/分割线/图片/折叠块 `<details>`/行内样式/附件与内嵌链接/目录；颜色/背景/高亮用内联 HTML；**公式块 `$$…$$`、行内 `$…$`；@文档 `[@title](mention:doc:id)`、@用户 `@name`；图片说明为下一行斜体**；**表格合并降级为普通表格**（表头列/列宽/底色不保留）；**分栏降级为按栏分段**（HTML 注释说明 + `**第 N 栏**` 小标题） |
| `html` | 独立 HTML：内联样式、自适应浅色/深色、可打印 | 所有文本转义；`<script>` 不会被执行；**代码块输出内联样式高亮 span**（`var(--hl-*, fallback)`，单文件离线也有颜色，含深色主题变量）；表格合并输出 `colspan/rowspan`，并写 `colgroup` 列宽、`th` 表头列、单元格底色/文字色/对齐；**分栏用 flex 并排（每栏 flex-grow 比例）且保留栏内结构**；附件卡片链接、内嵌块 16:9 沙箱 iframe；写入页面设置 `@page`（纸张/方向/页边距 + 页码边距盒 `counter(page)`）；**公式用 `katex.renderToString` 内联 HTML，并把 KaTeX 官方 CSS 内联进 `<style>`（离线可看，字体回退）**；**@文档/@用户 胶囊（@文档 为链接）**；**图片宽度百分比 / 对齐 / figcaption**；**页眉页脚写成打印固定 div（`{title}` 已替换）**；可读的本地图片内联为 data URL，读不到时降级为链接 + 替代文本 |
| `docx` | OOXML（`docx` 依赖） | 标题/列表/待办/引用/高亮块/代码（纯文本）/表格/折叠块/书签/附件/内嵌；表格合并用 `gridSpan`（横向）与 `vMerge`（纵向），列宽（px→twips）、表头列、单元格底色 `<w:shd>` 与对齐 `<w:jc>`；**分栏用无边框表格实现并排**；**section 写入纸张尺寸/方向/页边距（`pgSz`/`pgMar`）**；**公式纯文本 LaTeX、@文档 链接 / @用户 纯文本、图片对齐 + 宽度提示 + 说明段落**；**页眉页脚写入 Header/Footer 文本与 `PAGE` 页码域**；本地图片/附件给出可读提示（不嵌入用户文件），远程图片/附件以链接呈现 |

导出文件同时写入 `<user>/files/office-exports/`（保留最近 200 个），HTTP 下载
直接返回字节；Agent 工具返回该目录下的**相对路径**，绝不泄漏服务器绝对路径。

### 打印 / 另存为 PDF

- 编辑器顶栏「打印」按钮（`data-testid="docs-print"`）调用 `window.print()`；
  浏览器与 Electron 的打印对话框都可以在「目标 / 打印机」中选择**「另存为 PDF」**，
  即可把当前文档保存为 PDF，不需要额外后端端点或依赖。
- **打印纸张跟随页面设置**：编辑器把当前 `page` 渲染成
  `@page { size: <A4|A3|Letter> <portrait|landscape>; margin: ...mm; }`（内联 `<style>`，位于
  docs.css 之后因此覆盖默认 `@page` 的 16mm/14mm/20mm）；页边距取 narrow/normal/wide 对应 mm，
  底部额外 +8mm 留给 `.doc-print-footer`。切换页面设置后重新点打印即可看到新的纸张与方向。
- 专用 `@media print` 样式（`docs.css`）只保留正文：
  - 隐藏聊天侧栏（`.rail`）、套件 tab（`.office-tabs`）、编辑器顶栏 / 格式栏、
    大纲 / 评论 / 版本面板、块 gutter、悬浮菜单与提示、回收站横幅；
  - 正文全宽居中，取消画布内边距与固定高度/滚动容器；
  - 块级 `break-inside: avoid` 避免内容块被跨页截断，标题后避免紧跟分页；
  - 代码块、表格在打印时换行显示完整内容（`white-space: pre-wrap` / `word-break`），不横向裁切；
  - `@page` 设置页边距，并通过分页媒体边距盒（`@bottom-center` + `counter(page)` /
    `counter(pages)`）输出「第 X 页 / 共 Y 页」；
  - `.doc-print-footer` 打印时固定在页脚，显示文档标题与「Heron 在线文档」标识。
  - **Batch 2**：页面设置里的页眉 / 页脚文本（`{title}` 已替换）由 `.doc-print-header` /
    `.doc-print-footer` 以 `position: fixed` 在每页重复显示；`{page}` 的真实页码由 @page 边距盒
    生成（固定元素里无法逐页变化，屏幕编辑态一律隐藏）。
- 手动验收步骤：
  1. 打开任意文档（带标题、代码块、表格与图片），点顶栏 🖨；
  2. 在打印对话框里确认预览：无侧栏 / tab / 工具栏 / 面板，正文全宽，页脚有文档标题；
  3. 目标选择「另存为 PDF」保存，打开 PDF 检查标题、代码块、表格与分页是否完整；
  4. Chromium 131+ / 新版 Electron 支持 `@page` 边距盒，预览页脚会显示页码；
     更旧的运行环境若看不到页码，可在打印对话框开启浏览器自带「页眉和页脚」显示页码。

### Markdown 颜色 / 背景 / 高亮往返规则

Markdown 标准没有颜色与背景语法，因此在导出时用**内联 HTML 保真**，导入时解析回来：

| 模型字段 | Markdown 导出 | 导入识别 |
|---|---|---|
| `highlight: true` | `<mark>文字</mark>` | `<mark>` → `highlight`；兼容旧格式 `==文字==`（只读兼容，不再导出） |
| `color: "#d93026"` | `<span style="color:#d93026">文字</span>` | `<span style="color:…">` → `color`（服务端颜色白名单校验） |
| `bg: "#fff3b0"` | `<span style="background-color:#fff3b0">文字</span>` | `<span style="background-color:…">` / `background:…` → `bg` |
| 同时有 `color` + `bg` | `<span style="color:…;background-color:…">…</span>`（一个 span） | 两个属性同时解析 |
| `highlight` + `color`/`bg` | `<span style="…"><mark>文字</mark></span>`（嵌套） | 嵌套解析，两个标记都保留 |
| 其它行内样式 | `**粗**` `*斜*` `~~删~~` `<u>下划线</u>` `` `代码` `` `[链接](url)` | 同左（原有规则不变） |

映射规则明确：`highlight` 是**语义高亮**（始终以 `<mark>` 表达，不带具体颜色），
`bg` 是**显式背景色**（按 CSS 值原样保留，即使它是黄色也不会被自动折叠成
`highlight`）；`==…==` 仅作为历史兼容的导入别名。非法颜色在入库规范化阶段就被丢弃，
不会进入 Markdown 导出。

### Markdown 兼容范围

- 导入：ATX 标题（#~######，映射 1-4 级）、无序/有序列表（≥2 空格缩进识别为嵌套）、
  待办 `- [x]`、引用 `>`、围栏代码块（语言标记）、GFM 表格、分割线、图片、
  `<details><summary>` 折叠块、行内 `**粗** *斜* ~~删~~ ==高亮== \`代码\` <u>下划线</u>
  [链接](url)`，以及上面颜色规则里的 `<mark>` / `<span style>` 内联 HTML。
- 导出：以上全部（callout 以 `> 💡` 引用形式导出，重新导入会成为引用而非 callout）。
- 颜色/背景/高亮通过内联 HTML 完成往返（见上表）；合并单元格导出为普通表格（合并信息只在在线文档 / HTML / DOCX 中保留）。

## 5. Agent 工具（插件 `office_docs`）

插件清单：`id=office_docs`、`category=capability`、`defaultEnabled=true`、图标 📄、版本 **1.11.0**。
工具统一返回中文可读文本（含 docId / 块 id / 摘要），写操作返回更新后的关键信息；
风险级别 `read` / `write` / `dangerous`（仅彻底删除）。共 **30** 个工具（Batch 2 / Batch 4 / Batch 5 /
Batch 6 / Batch 7 / Batch 8 均不新增工具：
公式 / 提及 / 图片增强 / 页眉页脚、图片裁剪蒙版 / 封面图标 / 模板 / 锁定全部用块数据、`docs_update_meta`
与 `content.meta` 表达；脚注 / 提醒用 span 数据；图片区域评论复用 `docs_add_comment` 的可选 `anchor`；
评论 @提及复用 `docs_add_comment` / `docs_resolve_comment` 的 `body`（token 由服务端规范化）；
**评论图片附件复用 `docs_add_comment` 的可选 `attachments`（数组 URL）；@所有人用 `@{all}` token**；
长图 PNG 与 AI 生成大纲 / 改写是前端 / HTTP 能力；`docs_read` 头部会汇报当前页面设置、页眉页脚、
锁定状态与当前 `revision`；**Batch 11 新增 `docs_translate`（整篇 AI 翻译生成新文档副本，见下文）；
Batch 13 不新增工具：与文档对话（Ask AI）走只读 HTTP 端点 `POST /docs/:id/ask`，Agent 需要问答时
先用 `docs_read` 取内容自行处理；Batch 14 / Batch 15 / Batch 16 同样不新增工具**：
评论富文本走评论 `body`，H1–H6 与页面设置走 block schema / `docs_update_meta.pageSetup`，
引用容器（`quote_container`）走 block schema 的 `type` / `children` / `style` 字段，
阅读态是纯前端只读 UI 状态（Agent 看不到、也不需要看到）。

**块模型（Batch 2 / Batch 4 / Batch 16 扩展，Agent 可经 blocks 参数表达）**：
`paragraph / heading / bulleted_list / numbered_list / todo / quote / callout / code / divider /
image / file / embed / table / toggle / bookmark / table_of_contents / columns / equation /
subpage_list / quote_container`。
- `equation`：`{type:"equation", latex:"E = mc^2"}`（LaTeX ≤2000 字符）。
- 行内公式：`{text:"...", spans:[{text:"质量 "},{equation:"E = mc^2"}]}`（公式 span 的 text 留空）。
- 提及：`{mention:{kind:"doc",id:"doc_xxx",title:"需求文档"}}` / `{mention:{kind:"user",name:"张三"}}`（text 留空）。
- `image`：`{type:"image", src:"...", alt:"图", width:60, align:"center", caption:"说明",
  crop:{top:10,right:5,bottom:20,left:15}, mask:"rounded"}`（width 为 1–100 百分比；
  crop 四边 0–90、左右/上下合计 ≤90，mask 为 rect / rounded / circle）。
- `page`（`docs_update_meta`）：`{size, orientation, margin, header?, footer?}`，header/footer 支持 `{title}` `{page}`。
- `locked`（`docs_update_meta`）：`{locked:true|false}` 锁定 / 解锁文档（锁定后正文只读）。
- `anchor`（`docs_add_comment`，Batch 6）：`{anchor:{blockId:"blk_img", rect:{x:0.1, y:0.2, w:0.3, h:0.25}}}`
  给图片块标注区域评论（rect 为相对图片显示区域的 0–1 比例；`blockId` 必须是 image 块，
  与 `blockId` 参数二选一或一致；回复自动继承根评论锚点）。
- 评论 `body`（`docs_add_comment` / `docs_resolve_comment`，Batch 7 / 8）：纯文本 + @提及 token
  （`@{user:张三}` / `@{doc:doc_xxx:需求文档}` / **`@{all}`（@所有人）**，每个 token 内容 ≤600 字符、
  单条 ≤50 个、正文 ≤4000）；服务端会规范化（非法 token 降级为纯文本），Agent 不需要也不应该自己转义
  token；工具返回 `已添加评论（…，@提及 N 处）`，`docs_list_comments` 输出 `@张三` / `@需求文档` /
  `@所有人` 纯文本。
- **评论富文本（Batch 14）**：`body` 支持受限 Markdown 子集——`**粗体**`、`*斜体*`、`~~删除线~~`、
  `` `行内代码` ``、`[显示文字](https://…)`（仅 http/s，≤2048 字符）、换行，与上述 @提及 token 共存；
  服务端 `parseCommentRichText` 统一规范化（未闭合标记 / 非法链接 / 非法提及降级为纯文本，可见长度
  ≤4000，原始输入 >8000 返回中文 `isError`「评论正文过长」），合法标记原样存 Markdown；
  `docs_add_comment` 返回「@提及 N 处」、有降级格式时在返回文本里带中文提示；`docs_list_comments`
  把正文**按纯文本展示**（剥掉 `**` / 链接语法、`@token` 转 `@名字` / `@标题` / `@所有人`）；
  `docs_resolve_comment` 的 `body` 同样接受 Markdown 编辑。不新增工具 / 参数。
- `attachments`（`docs_add_comment`，Batch 8）：`{attachments:["/api/office/files/upl_xxx.png", ...]}`
  —— 评论图片附件（≤4 张，单张 ≤5MB，仅 png/jpeg/webp/gif）；元素可传本地 URL 字符串（推荐，
  由编辑器 / `docs_upload_image` 上传得到）或图片 data URL（服务端落盘后规范化）；返回
  `已添加评论（…，图片附件 N 个）`，`docs_list_comments` 输出「图片附件 N 张」；不新增工具。
- `code`：`{type:"code", language:"typescript", text:"..."}`（14 种语言 + text）。
- `file`：`{type:"file", name:"spec.pdf", url:"/api/office/files/<name>", mime:"application/pdf", size:1234}`。
- `embed`：`{type:"embed", url:"https://...", kind:"video"|"web", title:"..."}`（仅 http(s)）。
- `table`：`{type:"table", rows:[["a","b"]], headerColumn:true, colWidths:[120,200],
  cellStyles:{"1,1":{bg:"#fff3b0",color:"#0e1116",align:"center"}}, merges:["A1:B2"]}`。
- `columns`：`{type:"columns", columns:[[块...],[块...]], widthRatios:[1,2]}`（2–5 栏，比例归一化总和 100）。
- `quote_container`（Batch 16）：`{type:"quote_container", style:"note",
  children:[{type:"paragraph", spans:[{text:"引用段落"}]}, {type:"todo", checked:false, spans:[{text:"待办"}]}]}`——
  `children` 1–20 个，只允许段落 / 列表 / 待办 / 代码块；`style` 为 default / note / warning / tip；
  内层容器 / 标题等非法子块会被丢弃并返回中文 warnings，空容器整块丢弃；
  `docs_update_block` 可用 `patch.style` 切换容器样式、`patch.children` 整组替换子块。
Block JSON Schema 在 `parameters.blocks` 中同步暴露 `latex/caption/align/width/crop/mask`、
`children`（子块：折叠块 / 引用容器）与 `style`（目录 / 引用容器样式），以及 span 的
`equation`、`mention` 字段。

**乐观并发（Round 5）**：18 个写工具支持可选 `expectedRevision: number`
（`docs_update_meta`、`docs_replace_content`、`docs_append_blocks`、`docs_insert_blocks`、
`docs_update_block`、`docs_delete_block`、`docs_move_block`、`docs_duplicate_block`、
`docs_replace_text`、`docs_add_comment`、`docs_resolve_comment`、`docs_delete_comment`、
`docs_restore_version`、`docs_duplicate`、`docs_trash`、`docs_restore`、`docs_delete`、
`docs_upload_image`（带 docId 插入图片时））。Agent 从 `docs_read` 头部的「版本：N」
（或列表返回的 revision）取值回传；版本过期时工具返回 `isError=true` 的中文提示，
包含「已在别处更新」与当前版本，Agent 应先 `docs_read` 再重试。不带该参数时保持旧的
last-writer-wins 行为。

**文档锁定（Batch 4）**：10 个内容写工具（`docs_replace_content`、`docs_append_blocks`、
`docs_insert_blocks`、`docs_update_block`、`docs_delete_block`、`docs_move_block`、
`docs_duplicate_block`、`docs_replace_text`、`docs_restore_version`、`docs_upload_image`）
支持可选 `forceUnlock: boolean`：锁定文档里默认返回中文 `isError`（含「已锁定」与解锁提示），
传 `forceUnlock:true` 会先解锁再执行本次写入；用 `docs_update_meta {locked:false}` 解锁后，
后续写工具恢复正常。评论 / 版本列表 / 存版 / 导出 / 复制类工具不受锁定影响。

**图片区域评论（Batch 6）**：`docs_add_comment` 新增可选 `anchor:{blockId, rect:{x,y,w,h}}`
（rect 为相对图片显示区域的 0–1 比例，w/h ≥0.02）；传 `anchor` 时 `blockId` 可省略（与 `anchor.blockId`
一致时也可同时传），块不存在 / 非 image 块 / 区域非法返回中文 `isError`，工具返回
`已添加评论（…，图片区域：区域 60%,10% · 30%×30%）`；`docs_list_comments` 对带锚点的线程
额外输出「图片区域 区域 x,y · w×h」描述。回复（`parentId`）自动继承根评论的图片区域，
不需要也不允许单独指定 `anchor`。

**评论图片附件（Batch 8）**：`docs_add_comment` 新增可选 `attachments`（字符串数组，≤4 个）：
数组元素是 `/api/office/files/<name>.<ext>` 本地图片 URL（编辑器上传 / `docs_upload_image` 的返回地址）
或图片 data URL；服务端按数量 / 大小（≤5MB）/ MIME（png/jpeg/webp/gif）/ URL 白名单校验，
data URL 落盘后规范化成本地 URL，非法返回中文 `isError`（「第 N 个图片附件…」）；工具返回
`已添加评论（…，图片附件 N 个）`，`docs_list_comments` 输出「图片附件 N 张」。
评论正文同时支持 `@{all}`（@所有人）token，无需额外参数。

| 工具 | 风险 | 说明 |
|---|---|---|
| `docs_list` | read | 列出文档（回收站/文件夹/收藏/关键词过滤） |
| `docs_search` | read | 搜索标题与正文 |
| `docs_create` | write | 新建（markdown 或 blocks） |
| `docs_read` | read | 读取元信息（含页面设置、**页眉页脚 / 页码（`pageSetup`，旧文档回退 `page.header/footer`）**、**锁定状态**）+ 带块 id 的块列表（标题 H1-H6，分栏按「第 N 栏」缩进展开，公式显示 LaTeX，**图片显示裁剪 / 蒙版摘要，脚注显示 `[脚注]`，提醒显示 `⏰时间`，Batch 10 目录块显示「层级 / 隐藏 N 项 / 显示页码 / 样式」摘要，Batch 16 引用容器显示「样式 · N 段」并按子块缩进展开**）；`format=markdown/json` |
| `docs_get_outline` | read | 提取 H1-H6 大纲（含块 id 与嵌套层级，含分栏/折叠块内标题），用于定位章节 |
| `docs_update_meta` | write | 标题/图标/封面/收藏/文件夹/**页面设置 `page {size, orientation, margin, header, footer}`**（对象形式局部补丁）/**页眉页脚页码 `pageSetup {headerText, footerText, showPageNumbers, startPage}`（Batch 15，局部补丁 / null 清除）**/**锁定 `locked`**/**父页面 `parentId`（空串移到根页面）**/**同级排序 `treeOrder`（Batch 9：有限数字，越小越前）** |
| `docs_replace_content` | write | 整篇替换正文 |
| `docs_append_blocks` | write | 末尾追加块 |
| `docs_insert_blocks` | write | 指定块后 / 根级下标插入 |
| `docs_update_block` | write | 按块 id patch 深合并或整块替换；表格合并 `patch.merges=["A1:B2"]`，表头/列宽/底色 `patch.headerColumn/colWidths/cellStyles`，分栏比例 `patch.widthRatios`，**`subpage_list` 显示设置 `patch.showDepth`（1/2）/ `patch.hideEmpty`（Batch 9）**，**目录块显示设置 `patch.levels` / `patch.hiddenHeadings` / `patch.showPageNumbers` / `patch.style`（Batch 10）**，**引用容器样式 `patch.style`（default/note/warning/tip）与子块 `patch.children`（Batch 16，非法子块会被规范化丢弃并返回中文 warnings）** |
| `docs_delete_block` | write | 删除块（含子块） |
| `docs_move_block` | write | 移动到块后 / 折叠块下 |
| `docs_duplicate_block` | write | 复制块 |
| `docs_replace_text` | write | 全文查找替换 |
| `docs_add_comment` | write | 添加评论；传 `parentId` 即回复根评论；**Batch 6 可传 `anchor:{blockId, rect:{x,y,w,h}}` 在图片上标注区域（rect 为相对图片显示区域的 0–1 比例，w/h ≥0.02，越界收敛）**；**Batch 7 `body` 可带 @提及 token（`@{user:名字}` / `@{doc:文档id:标题}` / `@{all}`，服务端规范化，返回「@提及 N 处」）**；**Batch 8 可传 `attachments`（图片 URL 数组，≤4 张、单张 ≤5MB，返回「图片附件 N 个」）**；**Batch 14 `body` 支持受限 Markdown（粗 / 斜 / 删除线 / 行内代码 / http(s) 链接 / 换行 + @提及），服务端 `parseCommentRichText` 规范化并在有降级格式时中文提示** |
| `docs_list_comments` | read | 按线程列出评论（根评论 + replies，含回复数/未解决数）；**图片区域评论额外显示「图片区域 区域 x,y · w×h」描述；@提及 token 输出为 @名字/@标题/@所有人 纯文本；评论富文本按纯文本展示（剥掉 `**` / 链接语法，Batch 14）；带图片附件的评论显示「图片附件 N 张」** |
| `docs_resolve_comment` | write | 解决 / 重新打开根评论（`body` 同样接受 @提及 token 与 Markdown 富文本，改正文走同一套规范化） |
| `docs_delete_comment` | write | 删除评论；删根评论级联删除其回复（返回回复数） |
| `docs_list_versions` | read | 列出版本历史 |
| `docs_restore_version` | write | 恢复历史版本（锁定文档需 `forceUnlock:true` 或先解锁） |
| `docs_export` | write | 导出 md/html/docx 到 `files/office-exports/`；**Markdown 不保留页眉 / 页脚 / 页码，导出文本会附中文提示（Batch 15）** |
| `docs_duplicate` | write | 复制文档 |
| `docs_trash` | write | 移入回收站 |
| `docs_restore` | write | 从回收站恢复 |
| `docs_delete` | **dangerous** | 彻底删除（不可恢复） |
| `docs_get_stats` | read | 字数/块数/阅读时长/评论与版本数 |
| `docs_upload_image` | write | 上传图片：`dataUrl`（png/jpeg/webp/gif，magic 校验、≤8MB）或 `path`（用户 `files/` 工作区内的文件，防路径穿越）；给 `docId` 时按 `afterBlockId` 或末尾插入图片块（可带 `alt` / `width` 百分比 / `caption` / `align`），返回 url/mime/size 与 blockId；锁定文档需 `forceUnlock:true` |
| `docs_translate` | write | **Batch 11 整篇翻译生成副本**：`{docId, target?:"zh"\|"en", title?, expectedRevision?}` → 用已配置模型把整篇文档翻译成中文/英文并创建新文档副本（标题 = 指定 / AI 翻译标题 / 原标题 + 语言后缀；父页面 / 图标 / 封面 / 页面设置 / 文件夹继承；原文不写库、revision 不变；评论与版本不复制），返回新文档 id、标题、块数 / 字符数 / 字节统计与结构 warnings；未配置模型 / 空文档 / 正文 >20000 字符返回中文 `isError`；版本冲突返回中文 `isError` |

`docs_upload_image` 的路径规则：

- `dataUrl` 与 `path` **二选一**（都给或都不给返回中文错误）；`dataUrl` 复用 HTTP 上传的同一套校验
  （声明类型白名单 → base64 大小 → magic 一致）。
- `path` 只允许用户工作区 `<user>/files/`（`store.defaultFilesDir()`）内的文件：
  相对路径按该目录解析、绝对路径越界拒绝、任何 `..` 路径段 / URL / 绝对路径越出工作区都拒绝，
  解析后再做一次 realpath 校验（防符号链接逃逸）；文件按 magic 识别类型，非图片 / 空文件 / 超 8MB 拒绝。
- 上传成功后图片落盘 `<user>/files/office-uploads/`，返回的 `url` 为 `/api/office/files/<name>`，
  与编辑器上传的图片完全一致；`docId` 可选，`afterBlockId` 可选（缺省追加到文档末尾）。
- 返回文本包含 `url / mime / size`（以及插入时的 `blockId / docId`），Agent 可据 blockId 继续
  `docs_update_block`（改 alt/width）或 `docs_delete_block`。

`docs_translate` 的整篇翻译规则（Batch 11）：

- 复用 HTTP 端点同一套实现（`runDocsTranslate`）：正文由服务端 `contentToMarkdown` 生成，输入 ≤ **20,000** 字符，
  超时 **60s**；未配置模型返回 400 `ai_unavailable`、空文档 400 `ai_empty`、超长 400 `ai_too_long`、
  上游失败 / 超时 502 `ai_failed` / `ai_timeout`，工具层都转成中文 `isError`。
- 只创建新文档副本，**原文不变**（不推进 revision）；`expectedRevision` 过期时返回中文 `isError`
  （含「已在别处更新」与当前版本），不会创建副本。
- 新文档标题优先级：显式 `title` > AI 翻译标题 >「原标题 +（英文/中文）」；`parentId` / 文件夹 / 图标 /
  封面 / 页面设置继承原文；`content.meta.translatedFrom` 记录来源，文档列表显示「译文」徽标。
- 结构 token（代码块 / 表格 / 公式 / 脚注 / 提醒 / 提及 / 标题）数量与原文不一致、或 Markdown 表达不了
  的块（分栏 / 合并表格 / 附件 / 内嵌 / 图片裁剪 / 目录 / 子页面列表）会在返回文本「注意：…」里提示人工校对。
- AI 生成大纲 / 改写仍只走 HTTP（`POST /docs/:id/ai`），不暴露工具；`docs_translate` 是唯一的 AI 类工具。

工具参数 JSON Schema 见 `GET /api/office/capabilities`（`apps[docs].tools`）。
为了控制聊天/worker prompt 体积，30 个工具 spec 合计约 **19.2k 字符**（实测 **19,224**，上限 **23,000**；
Batch 1 为 block schema 增加 file/embed/表格增强/分栏比例字段，spec 预算从 11600 放宽到 12800；
Batch 2 再为公式 / 提及 / 图片说明 / 页眉页脚增加 block/span 字段，预算放宽到 13600；
Batch 3 新增 `docs_compare_versions` / `docs_import_docx`，预算放宽到 15000；
Batch 4 为 block schema 增加 image `crop`/`mask`、`docs_update_meta` 增加 `locked`、10 个写工具增加
`forceUnlock`，预算放宽到 16200；**Batch 5 为 span schema 增加 `footnote` / `reminder` 行内字段，
预算放宽到 17200（不新增工具：AI 不暴露工具、脚注/提醒走块数据）**；
**Batch 6 为 `docs_add_comment` 增加可选 `anchor {blockId, rect{x,y,w,h}}`（不新增工具：复用既有评论线程），
预算放宽到 17800；Batch 7 为 `docs_add_comment` / `docs_list_comments` 描述补充评论 @提及 token 规则
（评论正文格式，不新增工具；长图 PNG 是前端导出），预算放宽到 18400；Batch 8 为 `docs_add_comment`
增加可选 `attachments`（图片 URL 数组）参数并在描述中补充 `@{all}`（评论图片附件 / @所有人 /
AI 生成大纲与改写都是既有接口扩展，不新增工具），预算放宽到 19400；Batch 9 为 `docs_update_meta`
增加 `treeOrder`、`subpage_list` 块 schema 增加 `showDepth` / `hideEmpty`、描述补充页面树拖拽与块多选
批量操作（纯前端交互 + 既有块数据/元信息通道，不新增工具），预算放宽到 20000；Batch 10 为 block schema
增加目录块 `levels` / `hiddenHeadings` / `showPageNumbers` / `style` 显示设置（智能排版是纯前端确定性纯函数，
不新增工具），预算放宽到 20800；Batch 11 新增 `docs_translate` 工具（整篇翻译生成副本，docId / target /
title / expectedRevision 四个参数），预算放宽到 21600；Batch 13 不新增工具（与文档对话走只读 HTTP
端点 `POST /docs/:id/ask`），工具数仍 30、spec 实测 18,562 ≤ 21,600 不变**；**Batch 14 为
`docs_add_comment` / `docs_list_comments` 描述与 `body` 参数补充评论富文本规则（Markdown 子集 +
@提及，不新增工具 / 参数），预算放宽到 22400、实测 18599**；**Batch 15 为 block schema 的 `level`
补充「标题层级 1-6」说明、`docs_get_outline` / `docs_read` 描述改为 H1-H6、`docs_update_meta` 增加可选
`pageSetup`（页眉 / 页脚 / 页码，不新增工具 / 端点），预算保持 22400、实测 18828**；**Batch 16 为
block schema 的 `type` 枚举增加 `quote_container`、`children` 增加「子块（折叠块 / 引用容器：段落/列表/
待办/代码）」说明、`style` 枚举扩到 7 值（目录 3 + 引用容器 4）并在 `docs_read` / `docs_update_block`
描述中补引用容器摘要 / patch 说明（阅读态是纯前端，不新增工具 / 端点），预算 22400 → **23000**、
实测 **19224** 字符**），
工具描述只保留「何时用 + 返回什么」。

## 6. 测试

```bash
node --import tsx --test tests/office-docs.test.ts
npx tsc --noEmit -p tsconfig.server.json
npx tsc --noEmit -p tsconfig.json
```

`tests/office-docs.test.ts` 共 **104** 个测试（单元 + HTTP 集成 + 工具链路 + 前端纯逻辑/静态装配；
Batch 1 新增 9 个、Batch 2 新增 4 个、Batch 3 新增 13 个、Batch 4 新增 4 个、Batch 5 新增 3 个、
**Batch 6 新增 2 个、Batch 7 新增 2 个、Batch 8 新增 2 个、Batch 9 新增 4 个、Batch 10 新增 3 个、Batch 11 新增 1 个、
Batch 12 新增 3 个、Batch 13 新增 2 个、Batch 14 新增 5 个、Batch 15 新增 3 个、Batch 16 新增 4 个**，此前测试全部保留并随
上限 / 语义 / 预算调整同步更新）：

- **Batch 1**：
  - 代码高亮：14 种语言 token 分类、token 拼接回源码、前端/服务端 token 流逐项一致、未知语言回退、
    空/超长截断、HTML 转义安全、HTML 导出内联高亮 span、Markdown 围栏语言、DOCX 纯文本、复制按钮/语言下拉装配；
  - 附件：块字段规范化（URL 白名单/名称安全/MIME/大小收敛）、通用上传成功（md/pdf/docx）、
    类型/HTML/可执行/伪造 magic/超 20MB/路径穿越/非法文件名读取拒绝、三种导出、
    服务层保存读取、HTTP 上传 + 鉴权读取 + 导出 + 能力目录；
  - 内嵌：http(s) 白名单与长度限制、kind 回退、三种导出（HTML 沙箱 iframe + 16:9、Markdown 链接、DOCX 链接提示）；
  - 表格增强：50×20 行列表头、列宽 24–800 收敛对齐、cellStyles 键/颜色/对齐校验与条目上限、
    HTML colgroup/表头列/单元格样式、DOCX twips 列宽 + 底色 + 对齐、Markdown 降级；
  - 分栏增强：2–5 栏、widthRatios 归一化（[1,2]→[33,67]）、预设比例、前端/服务端一致、
    HTML flex 比例 + data-ratios、DOCX 百分比宽度、块 patch 持久化；
  - 查找替换：跨 span 命中/样式保留、大小写不敏感、表格/代码/图片说明/分栏全部替换、
    单次替换只改目标命中、查找条/高亮层/快捷键静态装配；
  - 快捷键面板：分组数据完整性、与实际 keydown 实现一致性（Ctrl/⌘+F、Esc、Ctrl/⌘+B/I/U、Shift+Enter 等）、
    顶栏按钮与 `?` 入口装配；
  - Agent 工具链路：`docs_append_blocks` 表达 file/embed/表格增强/分栏比例块、`docs_update_block`
    patch 修改 `headerColumn/colWidths/cellStyles/widthRatios`、`docs_read` 回读增强字段（不新增工具）。
- **Batch 2**：
  - 公式：块/行内 LaTeX 规范化（trim、≤2000、空块丢弃 + warning）、纯文本/字数包含 LaTeX、
    newBlock/insertBlockList/findBlock/cloneBlockTree 块树操作、Markdown `$$…$$` / `$…$` 双向、
    金额不被误判为公式、HTML 导出 KaTeX HTML + 内联 KaTeX CSS、`katexCss()` 可读、KaTeX 版本前后端一致、
    DOCX 纯文本 LaTeX、前端 `insertEquationInSpans/replaceInlineEquation/removeInlineEquation/spansToHtml`、
    `docs_create`/`docs_append_blocks`/`docs_update_block`/`docs_read` 公式工具链路；
  - 提及：doc/user 规范化（id 格式、title/name 长度、非法 doc 降级 `@标题`、空用户丢弃）、
    大纲/字数/搜索排除提及文本、Markdown `[@title](mention:doc:id)` 往返、HTML 胶囊/链接、
    DOCX 纯文本 + `document.xml.rels` 链接、DOM 序列化 `data-mention*`、提及替换区间，
    以及 InlineEditor→blocks→Editor 的「点击 @文档 打开文档」静态装配（`onSpecialClick` / `openMentionDoc` / `onOpenDoc` / 列表 API 8 条）；
  - 图片增强：width 百分比收敛（150→100、≤0 丢弃）、align 白名单（justify 丢弃）、caption trim/≤300、
    HTML 宽度/对齐/说明、Markdown 斜体说明、DOCX 对齐/宽度提示/说明、前端 `clampImageWidth/imageAlignOf/IMAGE_WIDTH_PRESETS/createBlock`、
    工具条/预设/对齐/说明/拖拽手柄与 CSS 静态装配；
  - 页眉页脚：header/footer 规范化（trim、≤200、空串移除、旧文档兼容）、变量替换纯函数前后端一致
    （`{title}`/`{page}`/未知占位符/缺省 page）、HTML `@page` 页码边距盒 + 固定页眉页脚 div、
    服务层局部 page 补丁合并（header 不重置纸张）+ footer 置空清除、DOCX Header/Footer 文本 + PAGE 页码域 +
    无页眉文档不生成 header part、打印 CSS（`.doc-print-header` / position fixed / `@media print`）与 Editor 静态装配。
- **Batch 4**：
  - 图片裁剪 / 蒙版：四边 0–90 规范化、左右 / 上下合计 ≤90 收敛（右 / 下先缩）、全 0 丢弃、非法 mask 丢弃、
    `newBlock` / `cloneBlockTree` 深拷贝；HTML 导出容器 + `overflow:hidden` + 内层 125% 放大 / 负 offset +
    `clip-path`（无裁剪时保持 Batch 2 普通图片输出、仅蒙版时输出容器）、Markdown 降级普通图片、
    DOCX 宽度 / 对齐 / 说明 + 中文裁剪降级说明；前端 `normalizeImageCrop` / `imageCropStyles` /
    `cropEdgeMax` 与服务端一致；`docs_update_block` / `docs_append_blocks` / `docs_read` 裁剪工具链路；
    工具条裁剪 / 蒙版 / 重置按钮、裁剪弹层、CSS 静态装配；
  - 封面与图标：144 个 emoji / 6 分类 / 无重复、9 个封面预设、`coverBackgroundStyle`（渐变 vs 图片 URL）；
    服务层 PATCH icon/cover 保存链路、http(s) 封面 HTML `<img>`、Markdown emoji 标题前缀 + 封面注释、
    非法封面丢弃、移除图标、`content.meta {iconSize, iconPosition}` 保存与非法值丢弃；HTTP PATCH + HTML 导出；
    图标选择器（分类 / 搜索 / 移除 / 大小 / 位置）与封面库（预设 / URL / 上传 / 移除）静态装配；
  - 模板库：20 套 / 6 分类元数据完整、id 唯一、分类合法且每类 ≥2 套、每套 Markdown 可解析为块且含标题、
    库级覆盖表格 / 待办 / 引用 / 列表；`templatesByCategory` / `findDocTemplate`；前端分类元数据与分组函数
    与服务端一致；`GET /docs/templates` 契约 + 模板 Markdown 新建文档 HTTP 链路；Home 弹窗
    `docs-template-catalog` / 分类分组 / 空白文档 / 加载态 / `fetchTemplates` 静态装配；
  - 文档锁定：`normalizeDocMeta` / `isDocLocked` / 旧文档兼容；服务层锁定后 content/markdown/page/
    块增删改移复制 / replace-text / 版本恢复全部 403 `locked`（评论 / 存版 / 版本列表 / 元信息写仍可用）、
    解锁后恢复、`forceUnlock` 正文写与块级写自动解锁；HTTP 403 body + 评论仍 201 + 解锁恢复 +
    forceUnlock；Agent `docs_update_meta {locked}` / `docs_read` 锁定提示 / 写工具中文 isError / forceUnlock；
    Editor 锁按钮 / 只读横幅 / 解锁确认 / `StaticBlocks` 只读渲染 / 本地 meta 同步 / InlineEditor readOnly 与 CSS 静态装配。
- **Batch 5**：
  - AI 写作助手：动作 / 目标语言规范化、`buildDocsAiPrompt`（summary/polish/continue 取用规则、选区优先、
    指令注入、20k 截断、continue 取尾部上下文）、`cleanAiOutput`（围栏 / 寒暄 / CRLF / 空行清洗）；
    注入 fake runner 的成功 / 失败 / 超时 / 非法 action，未配置模型（mock `hasApiKey=false`）返回
    `ai_unavailable`；HTTP 400 `ai_unavailable` / 400 `ai_bad_action` / 404 文档不存在 / **AI 不写库
    （revision 不变）**、capabilities 含 AI 端点；前端 `DOCS_AI_ACTION_OPTIONS` / `buildDocAiRequest` /
    `renderAiMarkdownHtml`（XSS 转义）/ `aiMarkdownToBlocks` 与 Editor 面板、api `runDocAi` 静态装配；
  - 脚注：规范化（text 非空 / id 生成 / 非法丢弃 / ≤500）、按阅读顺序编号（分栏 / 折叠块内、重复 id 只编号一次）、
    纯文本 / 字数 / 搜索排除脚注正文、Markdown `[^n]` + 文末定义往返（折叠块内标记、重复标签指向同一脚注、二次导出稳定）、
    HTML 上标链接 + 文末列表 + CSS、DOCX 上标 + 文末列表、`docs_create` / `docs_read` / `docs_update_block`
    工具链路、前端编号与服务端一致 + 插入 / 更新 / 删除 + 上标 HTML、Editor / InlineEditor / blocks / CSS 静态装配；
  - 日期提醒：规范化与 10 年范围校验（过远 / 1999 年拒绝、过去允许、文本截断）、过期判定（done 不算过期）、
    展示文案、模型规范化丢弃超范围、Markdown `@reminder(at|文本)` 往返（无文本 / 特殊字符转义 / 二次导出稳定）、
    HTML 胶囊（过期 overdue / done 属性）+ CSS、DOCX 纯文本降级、服务层 `done` 可更新 + revision 递增 +
    `docToMarkdown` 导出、`docs_create` / `docs_read`（⏰）工具链路、前端 sanitize / normalize / overdue / label /
    插入 / 完成切换 / 编辑 / 删除 / `replaceRangeWithTextInSpans` / 胶囊 HTML 与 Editor / InlineEditor / CSS 静态装配。

- **Batch 6**：
  - 图片区域评论锚点：`sanitizeImageCommentRect`（正常值 / 右下越界收敛 / 左上越界贴边预留最小边长 /
    w/h <2% 收敛 / 非数字与缺字段丢弃）、`sanitizeImageCommentAnchor`（blockId trim）与
    `parseImageCommentAnchor`（JSON 往返、坏 JSON / NULL / 空 blockId 容错）、`imageCommentAnchorLabel`
    中文描述；前端 `normalizeAnchorRect` 与服务端同值断言、`MIN_IMAGE_COMMENT_SIZE` 前后端一致；
  - 服务层：`anchor_json` 列在首次评论访问时幂等迁移（PRAGMA 检查）、带 anchor 创建 / 列表返回 anchor /
    回复继承根锚点（回复单独指定 anchor 400 `bad_comment_anchor`）、块不存在 400 `block_not_found` /
    非图片块 400 `block_not_image` / rect 非法 400 `bad_comment_anchor` / blockId 与 anchor 不一致 400、
    越界 rect 服务层收敛、解决与改正文保留 anchor、删根级联回复、旧评论（NULL / 坏 JSON）兼容；
  - HTTP：`POST /comments` 带 anchor 201 且响应 / 列表返回 anchor、回复继承、非图片块 400
    `block_not_image`、PATCH resolved 后 anchor 保留；
  - Agent：`docs_add_comment` 的 `anchor` schema（blockId + rect x/y/w/h）、工具返回「图片区域 区域 …」、
    `docs_list_comments` 输出区域描述、非图片块返回中文 `isError`、仍 29 个工具（spec 预算 ≤17800）；
  - 前端：像素 ↔ 0–1 换算（正反向拖拽同框 / <2% 误触返回 undefined / 画布 0 尺寸防御 /
    client 坐标偏移）、`anchorRectToStyle` / `anchorRectCenterStyle` 百分比、
    `anchorRectLabel` / `anchorRegionLabel`、`imageCommentPins` 按图片分组编号（根评论 1..n、
    回复不编号、已解决保留编号与 flag、越界 rect 收敛）、`imageCommentPinMap`；
    blocks / panels / Editor / api / types / CSS 的框选按钮、遮罩、编号标记、未解决徽标、
    评论输入框、面板锚点标签 / 定位按钮 / 高亮、`StaticCommentBridge` 与打印隐藏等静态装配。

- **Batch 7**：
  - 评论 @提及（服务端纯函数）：`serializeCommentMention` 的转义（空格 / 圆括号 / 反斜杠 /
    `}` / `{`）、`parseCommentMentionToken`（转义写法 / 手输未转义空格 / 标题含冒号 / 空名字 /
    非法 kind / 非法文档 id / 空标题）、`parseCommentMentions`（合法 token 规范化、
    非法 / 未闭合 / 超长 token 降级纯文本并计数、提及数量上限 50、正文 ≤4000 截断）、
    `splitCommentBodyParts` / `commentMentionLabel` / `commentMentionsToPlainText`；
    前端 `parseCommentMentions` / `commentBodyParts` / `serializeCommentMention` 与服务端
    逐输入一致、`findCommentMentionTrigger` / `insertCommentMention`（光标定位、空格去重、
    上限截断）与服务端 token 输出一致；
  - 评论 @提及（服务层 / HTTP / Agent）：`addComment` / `updateComment` 写入规范化（含回复）、
    列表原样返回规范正文、空正文 400、超长正文收敛 4000、revision 递增；HTTP POST 带 token 201
    且 GET 原样、expectedRevision 409 仍生效；`docs_add_comment` 工具接受 token 并返回
    「@提及 N 处」、`docs_list_comments` 输出 @名字/@标题 纯文本；评论面板 @ 菜单 / 胶囊 /
    @文档 跳转回调（`onOpenDoc={openMentionDoc}`）与 CSS 静态装配；
  - 导出长图：`buildLongImageFilename`（`.png` 后缀 / 多页序号 / 非法字符与空标题 / 80 字符截断）、
    `normalizeLongImageWidth`（360–1600）、`imageExportPlan`（单页 1600×2400、10000px → 4000/4000/2000
    三段文件名、自定义分页高度、超宽 / 超高 / 高 scale 收敛与 warning、非法输入兜底 1 页）、
    `buildLongImageSvg`（白底 rect + foreignObject + 分页 viewBox + XML 转义 + 空元素自闭合）、
    `escapeXmlText` / `toXhtml`（script / 内联事件剔除、`&nbsp;` 归一、已有实体保留）、
    `longImageCss`（作用域可替换 + 代码 token 配色）、`svgDataUrl`（UTF-8 编码）；
    Editor 导出菜单入口 / 隐藏只读渲染源 / loading / KaTeX `?raw` / `exportLongImage` 与
    docs.css 的 `.doc-long-image-*` 静态装配。

- **Batch 8**：
  - 评论图片附件（模型 / 服务层）：`commentAttachmentMimeFromUrl`（png/jpg/jpeg/webp/gif 扩展名）、
    `sanitizeCommentAttachmentUrl`（只接受 `/api/office/files/…`，拒绝远程 URL 与路径穿越）、
    `parseCommentAttachmentDataUrl`（精确 base64 字节数、非法 / 空数据拒绝）、
    `sanitizeCommentAttachment`（MIME 与扩展名一致、size 1–5MB、name 清洗 / 兜底文件名）、
    `parseCommentAttachments`（JSON 往返、NULL / 坏 JSON / 坏条目容错）、`commentAttachmentsLabel`；
    `normalizeCommentAttachments(store, raw)`：数量 >4 → 400、单张 >5MB → 400、非白名单 MIME → 400、
    远程 URL → 400、data URL → 落盘后规范化本地 URL、有 store 时读取磁盘真实文件（不存在 → 400）、
    纯 URL 数组形态；服务层 `addComment` 创建 / 回复带附件落库、列表返回 `attachments`、
    PATCH 解决 / 改正文保留附件、旧评论（NULL）无 `attachments` 字段兼容；
  - 评论图片附件（HTTP / Agent / 前端）：HTTP POST data URL 附件 → 201 本地 URL + 鉴权端点可读
    PNG 字节、GET 原样返回、5 张 / 远程 URL / 非图片 data URL → 400 `bad_comment_attachment`、
    expectedRevision 409 仍生效；`docs_add_comment` 的 `attachments` schema（array of string）与
    本地 URL / data URL 两种用法（工具返回「图片附件 N 个」、列表「图片附件 N 张」）；
    前端 `validateCommentAttachmentFile`（数量 / 类型 / 大小中文提示）、`mergeCommentAttachments`
    （按选择顺序、去重、≤4）、`commentAttachmentName` / `commentAttachmentSizeLabel`，
    以及评论面板「图片」按钮 / 多选上传 / 缩略图预览与删除 / 列表缩略图 / 大图预览层 /
    api `attachments` 字段 / types `DocCommentAttachment` / CSS 静态装配；
  - @所有人：`serializeCommentMention({kind:"all"}) === "@{all}"`、`parseCommentMentionToken("all")` /
    `all:`（带参数非法）、`commentMentionsToPlainText` → `@所有人`、前后端逐输入一致；
    服务层 / HTTP / Agent 工具落库与展示（`docs_list_comments` 输出 @所有人）；
    评论输入 `@` 菜单新增「@所有人」项（`doc-comment-mention-all-option`）与胶囊
    （`doc-comment-mention-all`）静态装配；
  - AI 生成大纲 / 改写：`DOCS_AI_ACTIONS` 六动作与中文名、`MAX_AI_REWRITE_CHARS = 2000`、
    `buildDocsAiPrompt`（outline 用整篇正文 / rewrite 只用选区且 ≤2000、instruction 注入、
    选区超长截断）、`cleanOutlineOutput`（只保留标题行 / 纯列表转 `##` / 纯文本兜底 / 空输入）、
    fake runner 的 outline / rewrite 成功输出、rewrite 缺选区 / 超长 → `ai_bad_selection` 中文提示、
    上游失败 `ai_failed`；HTTP 未配置模型 outline → 400 `ai_unavailable`、rewrite 缺选区 / 超长 →
    400 `ai_bad_selection`、AI 不写库（revision 不变）；前端六动作选项（rewrite `requiresSelection`）、
    `buildDocAiRequest` / `validateDocAiRequest`、Editor 改写按钮禁用与中文提示、docs.md 文档断言。

- **Batch 9**：
  - 块多选 / 批量操作纯函数：`rangeBlocks`（按阅读顺序含折叠子块 / 分栏栏内块、反向区间一致、
    缺 id 容错）、`selectedBlockIds`（去重 / 文档顺序 / 父块覆盖子块）、`selectedTopBlocks`；
    `copyBlocks`（只取最外层、全部新 id、深拷贝保留 spans / children / columns 结构样式、原树不变）、
    `cutBlocks`（移除但保留原 id，粘贴回同一文档即原地移动）、`pasteBlocks`（指定块后 / 缺省文末、
    冲突 id 自动重编号、连续粘贴 id 唯一）、内部剪贴板 JSON 序列化往返；
    `indentBlocks`（±1、0–8 收敛、非可缩进块保持原样、不改入参）、`convertBlocks`（转正文 / 无序列表 /
    待办 / 高亮块、保留 id / 文本 / 缩进、行内 spans 按新块类型重建（与单块转换行为一致）、结构块不变、
    同类型跳过）、`isBatchIndentable` / `isBatchConvertible` 类型矩阵；
  - 页面树增强：`sanitizeTreeOrder`（非法值 / ±1e9 收敛 / 3 位小数）、`normalizeDocContent` 保留 /
    丢弃 treeOrder、`normalizeSubpageShowDepth` / `subpageShowDepthOf` / `subpageHideEmptyOf`、
    `normalizeDocContent` 对 `showDepth=1` / `hideEmpty=false` 回退不落库；`sortTreeSiblings` /
    `buildDocTree` 同父级排序（有排序号升序、旧页面保持更新时间顺序在前、depth）；`checkPageMove`
    的自身 / 子页面防环 / 目标不存在 / 深度 5、`nextTreeOrder` 追加末尾；服务层 `updateDoc {treeOrder}`
    （非法值 warning + 保留旧值）、`moveDocInTree`（beforeId / afterId 同级重排为连续整数、显式小数
    treeOrder、同级页面 revision +1）、中文 400（cycle / bad_tree_order / parent_not_found / 空参数）与
    404；HTTP `PATCH /docs/:id/tree` 成功 + `GET /docs/tree` 排序 + 防环 400 + 404 + treeOrder 落库；
  - 子页面显示设置：前端 `withSubpageSettings`（不改入参、重置缺省删除字段）/ `SUBPAGE_DEPTH_LABELS`、
    `docToHtml(..., {subpages})` 按 `showDepth` 渲染 1/2 层（`data-depth`）与 `hideEmpty` 无子页面不输出、
    缺省空态提示；服务层 `updateDocBlock {patch:{showDepth, hideEmpty}}` 持久化 / 回退删除、
    `listSubpages(depth=2)` 返回一层孙页面并按 treeOrder 排序（缺省 depth=1 保持平铺）、
    HTTP 导出 HTML 遵循块设置；
  - UI 静态装配：Editor 的多选状态 / ref / 纯逻辑导入 / `onMouseDownCapture` / 批量工具条
    `docs-block-selection-*` / 快捷键分支（Ctrl+A/C/X/V、Tab、Delete、Esc）/ 子页面设置弹层
    `doc-subpages-settings`（depth / hide-empty / close）与 hideEmpty 恢复条 `doc-subpages-hidden`
    （`doc-subpages-hidden-restore`）；blocks 的多选高亮 `data-selected` /
    `selectedBlockIds` / 设置齿轮与 `data-show-depth` / `data-hide-empty`；Home 的 `treeDropPlan` /
    `patchDocTree` / 拖拽事件 / 乐观更新 + `setTree(previousTree)` 回滚 / `docs-tree-root-drop`；
    page-tree 纯逻辑（放置区域判定、防环 / 深度 / 根投放、不改入参）；api `patchDocTree`、types
    `treeOrder` / `showDepth` / `hideEmpty` / `DocSubpageNode`、CSS 与快捷键面板、docs.md 断言。

- **Batch 10**：
  - 目录导航组件设置：`normalizeTocLevels`（子集 / 去重 / 升序 / 非法与空回退缺省）、
    `normalizeTocHiddenHeadings`（trim / 去重 / 控制字符 / 单条 200 截断 / ≤30 条）、
    `normalizeTocStyle`；`normalizeDocContent` 保留非缺省配置、缺省值不写回、旧块零配置、
    未知字段丢弃；`tocConfigOf` / `tocFieldsFromConfig` / `filterTocEntries`（层级 + 隐藏精确匹配、
    保持顺序、未知隐藏项忽略）前后端逐输入一致；`cloneBlockTree` 深拷贝 levels / hiddenHeadings；
    `withTocSettings` 不改入参 / 重置删除字段；三端导出：Markdown（层级过滤 + 隐藏，标题降级不影响
    目录层级语义）、HTML（`data-style` / `data-levels` / `data-page-numbers`、`target-counter` 打印页码、
    缺省旧标记保持）、DOCX（编号前缀 + 过滤，不写页码域）；服务层块 PATCH / 复制块 / 复制文档 /
    移动块保留配置；HTTP PATCH 块设置 200 + expectedRevision 409 + HTML 导出过滤；Agent block schema
    `levels/hiddenHeadings/showPageNumbers/style` + `docs_update_block` 写回 + `docs_read` 汇总；
  - 智能排版：`planSmartFormat` 空段落（文首 / 文末移除、连续合并）、空标题、空引用 / 空高亮块、
    首尾空白 + 全角空格、列表缩进跳跃收敛（0–8）、折叠块 / 分栏递归、可选表格末尾空行 / 空列裁剪
    （colWidths / cellStyles / merges 同步）、统计与变更列表、幂等（二次排版零变更 / 零统计）、
    不修改入参；`normalizeSmartFormatSpans` 跨 span trim / 保留 marks / 实体 span 边界；
    `cloneBlockForFormat` 深拷贝；服务层一次内容 PATCH 保存链路（revision +1、二次排版无变化）；
    HTTP PATCH 排版结果 200 + 过期 expectedRevision 409 不覆盖；UI 静态装配（排版入口 / 报告统计 /
    应用 / 撤销 / 表格裁剪开关 / 目录设置弹层与层级 / 隐藏标题 / 页码 / 样式 / 预览 / 关闭 / 重置、
    CSS 与 docs.md 断言）。

- **Batch 11**：
  - 整篇翻译纯函数矩阵：`MAX_TRANSLATE_CHARS = 20,000` / `DOCS_TRANSLATE_TIMEOUT_MS = 60,000` /
    `MAX_TRANSLATE_OUTPUT_CHARS`，目标语言推断（显式 en/zh/中文写法、缺省按 CJK 反向）、`translateTitleSuffix`；
    `buildDocsTranslatePrompt` 的 system 必须包含保留规则（代码块 / 表格 / 公式 / 脚注 / @reminder /
    mention token / 首行标题）且 user 带文档标题 + 目标语言 + 正文；`cleanTranslatedMarkdown` 去整体围栏 /
    寒暄 / BOM / CRLF、补齐未闭合 ``` 与 `$$`、输出上限，代码块 / 表格 / 公式 / 脚注标记 / 提醒 / 提及 token
    清洗前后逐项保留（`collectTranslationStructure` 计数一致）；`splitTranslatedTitle` 拆出首行 H1；
    `translationWarnings` 在译文缺少代码块 / 表格等结构 token 时给中文提示、结构一致时为空；
    `collectTranslateDowngradeWarnings` 覆盖分栏 / 合并表格 / 图片裁剪 / 附件 / 目录降级；
    `resolveTranslatedTitle` 的显式 > AI > 原标题+语言后缀优先级与 200 字截断；
  - 服务层 fake runner（不触网）成功：新文档标题 / `parentId` / 图标 / 封面 / 页面设置继承、`revision=1`、
    `content.meta.translatedFrom` 记录 `{sourceDocId,target,translatedAt}` 且 `item.meta.translatedFrom`
    下发给列表、译文块含代码 / 表格 / 公式 / 脚注 / 提醒，原文 revision / 标题 / meta 不变；
    显式标题与「原标题 +（英文）」回退；空文档 400 `ai_empty`（不调用模型）、超长 400 `ai_too_long`、
    超时 502 `ai_timeout`、上游失败 502 `ai_failed`、空译文 502 `ai_failed`、未配置模型 400
    `ai_unavailable`（不创建副本）；过期 `expectedRevision` 抛 `RevisionConflictError` 且不创建副本；
  - HTTP：注入 runner 后 `POST /docs/:id/translate` → **201**（`item` / `warnings` / `sourceDocId` /
    `translatedTitle` / `stats` / `model`），新文档 `meta.translatedFrom` 可读、原文 revision 不变；
    capabilities 含端点与 `docs_translate`；未配置 400 / 空 400 / 超长 400 / 404 / 409 映射；
  - Agent：`docs_translate` 的 schema（docId / target enum / title / expectedRevision）、经网关注入 runner
    成功返回「已整篇翻译并生成副本」+ 新文档 id 与 `译文`，版本冲突中文 `isError`，未配置模型中文 `isError`；
  - 前端：`TRANSLATE_TARGET_OPTIONS` / `detectTranslateTarget` / `buildTranslateRequest`（auto 不传 target、
    标题 trim/截断）/ `translatedFromOf` / `translatedDocBadge` / `translatedFromDescription` /
    `formatTranslateBytes`，坏 `meta.translatedFrom` 容错；Editor 面板区块（`docs-translate-panel` /
    `docs-translate-target` / `docs-translate-title` / `docs-translate` / `docs-translate-loading` /
    `docs-translate-error`）、flush 后请求并 `onOpenDoc` 打开新文档、标题区 `doc-translated-chip`；
    Home 列表 `doc-translated-badge`；api `translateDoc`、types `DocTranslateRequest/Response`、
    docs.css 样式与 docs.md 同步断言。

- **Batch 12**：
  - 分页纯函数矩阵：`buildDocSlides` 空文档 / `null` / 只有 `subpage_list` → 1 页空页（1 页而不是 0 页）、
    缺省按 H1 分页（每页块组成 / 标题 / `anchorBlockId`）、H2 可选分页（`splitLevels` 缺省 `[1]`，`[1,2]` 时
    H2 另起一页、H3 不分页）、`normalizePresentSplitLevels`（子集 / 去重 / 升序 / 非法回退）；自动分页
    忽略标题只按 `maxBlocksPerSlide` 切分（5 段 → 2/2/1）；按标题分页时超长章节仍在块边界分页且子页
    沿用章节标题；估算高度阈值分页（maxSlideHeight 200 → 4/1）；大块不拆分（图片 348 在 624 页内可顺序
    排版、maxSlideHeight 300 时单独成页 `oversize` 且 `scale === presentContentScale(...)`、40 行代码块
    只出现在一页）、`PRESENT_LARGE_BLOCK_TYPES` / `isPresentLargeBlock`；目录块按全文档目录条目估算高度；
    `subpage_list` 不参与放映；分页不修改入参；`normalizePresentBuildOptions` 的 mode / splitLevels /
    块数 1–30 / 高度 200–2000 收敛；
  - 缩放 / 键盘 / 翻页 / 自动播放纯函数：`fitScale` 边界（1280×720 → 1、640×360 → 0.5、高度受限 0.5、
    padding 40 → 0.8889、极小收敛 min 0.2、极大收敛 max 2、NaN / 0 收敛 min、自定义设计尺寸 / min / max）；
    `presentContentScale`（0 / 624 → 1、1248 → 0.5、超大 → 30% 下限）；`presentKeyAction` 全映射
    （→ / 空格 / PageDown / Spacebar → next，← / PageUp → prev，Home / End / Esc（帮助打开时先关闭）/
    F / ? / Shift+/ / P，Ctrl / ⌘ / Alt 修饰与输入态返回 none）；`clampSlideIndex` / `moveSlideIndex` /
    `slideProgress` / `formatPresentCounter`（NaN / 空文档 / 越界收敛，25% / 100% 进度）；自动播放
    `normalizeAutoplayInterval`（5/10/20 白名单、非法回退）、`createAutoplayState` / `startAutoplay`
    （最后一页按播放从第一页重开）/ `tickAutoplay`（未到点不前进、到点前进并重新计时、最后一页
    `finished` 且 `playing=false`、停止后不再前进）/ `pauseAutoplay` / `toggleAutoplay` /
    `seekAutoplay`（手动翻页重新计时、暂停时不重置）/ `setAutoplayInterval`、空文档不播放；
    脚注 `slideFootnotes` 按当前页重新 1..n 编号（同 id 跨页各从 1 开始）；`presentTocEntries` 全文档目录；
  - UI 静态装配：Editor 顶栏 `docs-present` 入口 / `openPresent`（先 `await flushSave(true)` 再
    `setPresentOpen(true)`，并清理格式刷 / 块多选）/ `DocPresenter` 退出回调；present-view 的
    `createPortal` / `requestFullscreen` / `exitFullscreen` / `fullscreenchange` / `StaticBlocks` +
    `tocEntries={tocEntries}` / `slideFootnotes` / `tickAutoplay` / `presentKeyAction` / `fitScale`、
    遮罩 `docs-present-overlay` / HUD `docs-present-hud` / 标题 `docs-present-title` / 页码
    `docs-present-counter` / 页面 `docs-present-page` / 本页脚注 `docs-present-footnotes` /
    分页模式按钮 `docs-present-mode-${value}` / H2 `docs-present-split-h2` / 自动播放开关与间隔
    `docs-present-autoplay-toggle` / `docs-present-autoplay-interval` / 进度 `docs-present-progress` /
    上一页 / 下一页 / 帮助面板 / 全屏 / 退出 testid；不传 `commentBridge`、不引用 `InlineEditor` / `docApi`
    （纯前端只读放映）；`StaticBlocks` 的 `tocEntries` 覆盖签名；docs.css 的 `.doc-present-*` 样式与
    深色 token / 打印隐藏；无新增 Agent 工具（仍 **30** 个、30 个工具 spec 实测仍 **18,562** ≤ **21,600**）
    与 docs.md 同步断言。

- **Batch 13**：
  - 分词纯函数矩阵：中文 2-gram（「文档的营收增长了多少」→ 含营收 / 增长、排除文档 / 多少等停用词）、
    英文单词（What is the revenue growth in Q3 → revenue / growth / q3）、中英混排、重复去重、
    单汉字保留、空串 / null / 纯标点返回空、≤48 个关键词上限；
  - 检索块提取：正文 / 标题 / 表格（`单元格 | 单元格`）/ 代码 / **分栏栏内块（引用落在栏内块 id）** /
    **脚注 `[脚注]`** / **提醒 `⏰`** / 图片说明全部进入检索；目录 / 子页面列表 / 分割线被排除；
    `blockId` 全部可通过 `findBlock` 映射回块树；`position` 单调 0→1；空文档返回空数组；
  - 引用排序：关键词命中优先于位置（更靠前的命中块得分更高）、得分降序 + 阅读顺序升序、
    ≤5 个上限、单块 ≤800 字符截断、同一关键词最多计 3 次、无关键词命中退回开头 ≤5 个块、
    空 chunks / 空 tokens 边界；
  - 校验 / 提示词 / 清洗：问题空 / 超长 400 文案、选区 ≤4000 截断、历史非法条目丢弃 / 最近 12 条保留 /
    每条 ≤4000 截断 / 6 轮 12 条从最早丢弃、提示词包含标题 / 问题 / 选区 / 最近对话 / 引用块编号
    `[1] 块 blk_a`、历史总预算 12,000（保留最新、丢弃最早）、`cleanAskAnswer` 去围栏 / 寒暄 / 20k 截断；
  - 服务层 fake runner（不触网）：成功返回 answer / model / citations（blockId 对应营收块）/ usedChars，
    prompt 含问题 / 选区 / 历史，**文档 revision 不变**；空问题 / 超长问题 400 `ai_bad_question`；
    空文档 400 `ai_empty` 且**不调用模型**；>20,000 字符文档 400 `ai_too_long`；超时 502 `ai_timeout`、
    上游失败 / 空回答 502 `ai_failed`；未配置模型 400 `ai_unavailable`；文档不存在 404；
  - HTTP：注入 runner 后 `POST /docs/:id/ask` → **200** `{answer, model, citations, usedChars}`、
    `insert:true` 也**不写库 / revision 不变**、capabilities 含端点；400（空问题 / 超长问题 / 空文档 /
    超长文档 / 未配置模型）、502（超时 / 上游失败）、404 映射；
  - UI 静态装配：Editor 顶栏 `docs-ask-toggle` + AI 面板 `docs-ai-open-ask` 入口 / `openAskPanel`
    捕获选区 / `sendAskQuestion` 先 `await flushSave(true)` 再 `docApi.askDoc` / 历史走
    `historyFromAskMessages` / `insertAskAnswer` 一次 `mutateContent`（支持 `mode === "after"`）/
    `locateAskCitation` + `doc-block-cite-flash`；AskPanel 的聊天 testid 矩阵
    （`docs-ask` / `docs-ask-messages` / `docs-ask-message` / `docs-ask-input` / `docs-ask-send` /
    `docs-ask-loading` / `docs-ask-error` / `docs-ask-clear` / `docs-ask-close` / `docs-ask-empty` /
    `docs-ask-selection-tag` / `docs-ask-selection-clear` / `docs-ask-citation` / `docs-ask-citation-text` /
    `docs-ask-insert-end` / `docs-ask-insert-after` / `docs-ask-copy` / `docs-ask-inserted` /
    `docs-ask-answer` / `docs-ask-model`）、Enter 发送 / Shift+Enter 换行 / `isComposing` 不拦截、
    `renderAiMarkdownHtml`、不直接发 HTTP；ask.ts 纯函数导出与前端 `askDoc` / 类型；
    服务端 ask.ts 纯函数 / 路由 / 能力端点清单；docs.css `.doc-ask-*` 与 `.doc-block-cite-flash`；
    无新增 Agent 工具（仍 **30** 个、spec 实测仍 **18,562** ≤ **21,600**）与 docs.md 同步断言。

- **乐观并发（Round 5）**：读取路径（detail/list/search/stats）返回 revision；
  无 expected 写入 revision+1（last-writer-wins 兼容）；带正确 expected 成功且 +1；
  过期 expected 抛 `RevisionConflictError`（status 409 / code / expected / actual）且内容、
  版本、评论均未被覆盖；块增删改移复制、replace-text、评论 CRUD、手动存版/版本恢复、
  回收站/恢复/复制/彻底删除等服务层多路径冲突；HTTP 层 409 body（`code/revision/error`）、
  body 与 `If-Match`/`x-office-revision` 头两种期望版本来源、DELETE 请求 body 传版本、
  冲突不推进 revision；Agent 工具 `expectedRevision` 冲突返回中文 `isError`（含
  「已在别处更新」与当前版本）；工具 spec 预算（≤21600，Batch 4 从 15000 放宽到 16200、Batch 5 放宽到 17200、Batch 6 放宽到 17800、Batch 7 放宽到 18400、Batch 8 放宽到 19400、Batch 9 放宽到 20000、Batch 10 放宽到 20800、Batch 11 放宽到 21600）与 19 个写工具的 schema（Batch 11 新增 `docs_translate`）；
  前端 `revision.ts` 纯逻辑（409 识别 / revision 归一化 / 文案）与 Editor/api/panels/css
  的静态装配断言（expectedRevision、409 刷新、docs-revision、已刷新）；

- 模型规范化/上限/文本提取/字数/块树操作；
- **分栏块（columns）**：2–5 栏规范化、widthRatios 归一化、空栏补空段落、超限裁剪、未知字段丢弃、子块计入 2000 块上限、
  text_content/字数包含分栏文字、栏内 heading 进入大纲/目录、嵌套分栏降级正文、分栏内 4 层深度截断、
  分栏内块 find/insert/move/duplicate/clone、分栏块不能作为 move parent；
- **页面设置（page）**：默认值、别名/非法值规范化、旧文档无 page 兼容、`page:null` 清除、
  `PATCH /docs/:id {page}` 持久化、DOCX `pgSz`（A4/A3/Letter × 方向）与 `pgMar`（窄/常规/宽）参数、
  HTML `@page` 与 `max-width`、前端 `page.ts` 与服务端常量一致；
- 表格合并：合法化/大写规范化、越界与重叠拒绝、参差行补齐、覆盖网格、克隆保留；
- 大纲：标题层级/嵌套折叠块/空文档；
- 目录块：类型规范化（不保存 spans/rows/未知字段）、多目录块、计入块数上限、不进大纲/字数，
  目录条目层级/重复标题 anchor 去重/空标题/特殊字符/200 条上限，前端 `buildTocEntries` 与服务端
  `extractToc` 逐项一致，打印按钮 / `doc-toc` / `@media print` 的静态装配断言；
- Markdown ↔ blocks 双向（含边界：空串、围栏代码、转义表格、`<details>`、行内样式、
  颜色/背景/高亮内联 HTML 往返、旧 `==` 兼容、合并表格降级为普通表格、**分栏按栏分段 + 说明注释**）；
- 服务层：自动版本 5 分钟策略与 50 版上限、replace-text、块级 CRUD/移动/复制错误路径、目录块增删改、
  **分栏内块插入/更新/移动/复制分栏块、页面设置 PATCH 与正文互不影响**、
  评论线程（回复/继承锚点/不可二级回复/跨文档 404/回复不可单独解决/级联删除/幂等迁移列存在）、
  版本恢复、回收站/复制/搜索/文件夹；
- 上传：合法 PNG 落盘与读回、路径穿越与非法文件名/类型/magic/8MB 上限、用户隔离；
  **目录块导出（Markdown 链接/anchor、HTML 锚点 id、DOCX 目录列表、空目录降级）**；
- 导出：md/html/docx（docx 校验 zip magic `PK`、HTML 转义）、表格合并 `colspan/rowspan`
  与 DOCX `gridSpan/vMerge`（解压 `word/document.xml` 断言）、**分栏 HTML flex / DOCX 无边框表格 /
  Markdown 按栏分段**、本地图片内联与不可读降级；
- `docs_upload_image`：dataUrl 成功（url/mime/size）、非法类型/坏 base64/8MB 超限、
  path 成功（相对/反斜杠/工作区内绝对路径）、`..`/越界绝对路径/URL/目录/非图片/空文件/不存在拒绝、
  带 docId 插入（afterBlockId 定位与末尾追加）后文档内容含 image 且 src 为上传 URL；
- HTTP：API 契约每个端点成功路径 + 404/400 失败路径、下载头 RFC 5987、回收站语义、
  评论线程端点、上传/文件端点（鉴权隔离、缓存头、路径穿越拒绝）、
  **分栏/页面设置 PATCH 成功与失败路径、DOCX 页面参数**、能力目录端点与工具清单；
- 前端：目录 TOC 数据与服务端一致、**分栏块菜单/默认 2 栏/转换/大纲/字数、页面设置纯函数与
  `docs-page-setup` / `doc-columns*` / CSS 变量静态装配**；
- 工具：30 个 `docs_*` 全部经 `executeTool` 网关跑通（含回复/级联删除/大纲/目录块/图片上传/
  **分栏块追加与栏内块更新、`docs_update_meta.page` 页面设置、图片裁剪工具链路、文档锁定 / forceUnlock、
  整篇翻译生成副本（注入 fake runner）**），
  插件注册/全局唯一性/prompt 预算（≤21600 字符，实测 18,562）、`GET /api/office/capabilities` 列出 30 个工具；
  **代码高亮/附件上传/内嵌/表格增强/分栏比例/查找替换/快捷键/图片裁剪/封面图标/模板库/文档锁定/
  AI 写作助手/脚注/日期提醒/图片区域评论/评论 @提及/导出长图/评论图片附件/@所有人/AI 生成大纲与改写/
  整篇 AI 翻译生成副本/文档演示模式（纯前端分页 / 缩放 / 键盘 / 自动播放纯函数）/
  与文档对话（Ask AI：分词 / 检索块 / 引用排序 / 提示词 / fake runner / HTTP 契约 / 面板静态装配）**
  均有对应单元、导出、HTTP 与静态装配断言
  （图片区域评论为 Batch 6 新增：`anchor_json` 迁移 / 规范化 / 服务层 / HTTP / 工具 / 前端纯函数与静态装配；
  评论 @提及与导出长图为 Batch 7 新增：token 解析矩阵 / 服务层与 HTTP 规范化 / 工具链路 / 评论面板装配 /
  长图计划与 SVG 纯函数 / Editor 入口与 loading 装配；评论图片附件与 @所有人 / AI 生成大纲与改写为
  Batch 8 新增：附件纯函数矩阵 / 服务层与 HTTP / 工具链路 / 前端校验与缩略图排序、
  `@all` token 前后端一致、outline/rewrite prompt 与输出清洗、fake runner 与 HTTP 400 路径、UI 静态装配；
  整篇 AI 翻译为 Batch 11 新增：prompt / 输出清洗 / 结构 token 保留矩阵、服务层与 HTTP（201 / 400 / 404 / 409）、
  工具链路与译文徽标 UI 静态装配；文档演示模式为 Batch 12 新增：分页 / 缩放 / 键盘 / 自动播放 / 脚注纯函数矩阵、
  全屏遮罩与 HUD 静态装配、无新工具 / 端点 / spec 预算不变的护栏断言；与文档对话为 Batch 13 新增：
  中文 2-gram / 英文单词分词、分栏 / 表格 / 代码 / 脚注 / 提醒检索块与 blockId 映射、关键词 + 位置打分与
  ≤5 / ≤800 截断、问题 / 文档 / 历史上限、fake runner 与 HTTP 200 / 400 / 404 / 502、聊天面板与引用定位
  静态装配、无新 Agent 工具 / spec 预算不变的护栏断言；评论富文本与编辑为 Batch 14 新增：
  `parseCommentRichText` 矩阵（粗 / 斜 / 删除线 / 行内代码 / 合法与非法链接 / 转义 / 未闭合 / 跨行 /
  嵌套简化 / 提及共存 / 代码与链接文字不解析提及 / 非法提及 / 空正文 / 可见长度 4000 与标记不计数）、
  前端解析逐输入 deepEqual 服务端 + 可见长度 / 纯文本一致、服务层与 HTTP（创建 / 回复 / PATCH 编辑 /
  `segments` 返回 / 中文 `warnings` / 原始 >8000 400 / 空正文 400 / expectedRevision 409 / 404）、
  工具链路（Markdown body / 纯文本列表输出 / 降级中文提示 / resolve 改正文 / 超长中文 isError）、
  前端纯函数（格式工具条插入 / 取消 / 空选区占位 / 链接 URL 占位 / 统计 / 可编辑判定）与
  评论气泡 / 编辑态 / data-testid / CSS / docs.md / spec 预算（22,400、实测 18,599）静态装配）。
- **Batch 15**：
  - 标题层级：`MAX_HEADING_LEVEL = 6` / `HEADING_LEVELS` 前后端一致、`normalizeDocContent` 对 1–6 保留、
    0/9/非数字收敛到 1/6、`extractOutline` / `normalizeTocLevels` / `filterTocEntries` 支持 H5/H6、
    `clampHeadingLevel` 前端与服务端同值、`createBlock("heading")` 与 `convertBlock` 收敛、
    Markdown 导出 `#`~`######`（标题整体降一级不产生 7 个 `#`）、HTML `<h2>`~`<h6>` + H5/H6 样式与
    `toc-level-5/6`、DOCX `Heading5` / `Heading6`、`.doc-h5` / `.doc-h6`（编辑器 / 打印 / 演示 / 长图）
    与 TOC 设置层级按钮 `doc-toc-level-1..6`、演示分页 `splitLevels 1–6` 与 H5/H6 高度估算；
  - 标题折叠：`headingFoldRange` 矩阵（同级 / 更高级结束、更深隐藏、末尾标题 count=0、非标题 undefined、
    H1→H2→H3→H2 混合层级、hiddenIds 顺序）、`foldVisibleBlocks`（折叠标题保留 + 计数、嵌套列表独立、
    foldedIds 无命中时逐块返回）、`isBlockHiddenByFold`；折叠不修改 content、`rangeBlocks` / `copyBlocks`
    仍包含被隐藏块（多选 / 复制 / 移动参与）；UI 静态装配（`doc-heading-fold` / `doc-heading-fold-count` /
    `foldedHeadingIds` / `toggleHeadingFold` / `foldVisibleBlocks` / CSS `.doc-heading-fold` 与打印隐藏）；
  - 页面设置：`normalizePageSetup`（trim / 控制字符 / ≤200 / 空串丢弃 / showPageNumbers boolean /
    startPage 1–9999 收敛 / 非法整体丢弃）、`effectivePageSetup`（pageSetup 优先、旧 page.header/footer
    回退、页码默认 true）、`sanitizeStartPage`、`pageSetupLabel`、`hasPageSetupContent` / 
    `pageSetupExportNotice`（Markdown 提示）；服务层 PATCH（首次写入带入旧页眉页脚、局部补丁、
    `pageSetup:null` 清除、expectedRevision 409、revision 推进）与 HTTP GET/PATCH 回读；
    工具链路 `docs_update_meta {pageSetup}` 返回摘要、`docs_read` 汇报页眉页脚页码、`docs_export` 的
    Markdown 提示；HTML 导出（`@page` 页码边距盒 / `showPageNumbers=false` 不输出 / `@page:first`
    起始偏移 / 固定页眉页脚容器 / `data-page-numbers` / `data-start-page`）、DOCX（Header/Footer 文本 +
    PAGE 域 + `w:pgNumType w:start`、无设置时无 header part、关闭页码无 footer part）、
    打印 CSS（`pagePrintCss` 精确串、`pageSetupPrintCss` 关闭页码 / 起始页规则）、UI 静态装配
    （`docs-page-setup` / `docs-page-header` / `docs-page-footer` / `docs-page-numbers` / `docs-page-start` /
    `changePageSetup` / `pageSetupPrintCss` / CSS）与 docs.md 同步断言。
- **Batch 16**：
  - 引用容器模型 / 导出：`QUOTE_CONTAINER_STYLES` / `DEFAULT_QUOTE_CONTAINER_STYLE` /
    `MAX_QUOTE_CONTAINER_CHILDREN = 20` / `QUOTE_CONTAINER_CHILD_TYPES` 常量与前后端一致性；
    规范化矩阵（合法段落/列表/待办/代码保留、`heading`/`image`/`table`/嵌套容器丢弃并 warning、
    空容器丢弃、>20 子块截断、`style` 缺省不写回 / note 保留、`expanded:false` 保留、旧文档兼容）；
    `newBlock` 默认一个子段落、`cloneBlockTree` 为容器与子块生成新 id、`walkBlocks` / `blockCount` /
    `extractText` 深入子块、`moveBlockInTree`（parentId 追加 / after 子块 / 拒绝标题 / 拒绝嵌套容器 /
    20 上限）、`insertBlockList` after 子块的类型校验；HTML（`blockquote.quote-container.style-*` 多子块、
    四种语气 CSS、深色模式）、DOCX（`w:pBdr/w:left` 竖线 + 语气底色 + 多段 + 代码块等宽）、
    Markdown（每个子块每行 `> ` 前缀）、整篇翻译降级 warning；
  - 引用容器服务 / HTTP / 工具 / UI：`createDoc` / `updateDoc` / `getDoc` / `duplicateDoc` /
    `updateDocBlock`（patch `style` / `children`）/ `insertDocBlocks`（after 子块）/ `moveDocBlock`
    （parent 容器）/ expectedRevision 409 与锁定 403；HTTP `POST /docs` + `GET` + `PATCH` + `export`
    回读；`docs_create` / `docs_read`（「样式 · N 段」）/ `docs_update_block` / `docs_move_block` /
    `docs_append_blocks` 工具链路与中文 isError；块 schema `type` 枚举包含 `quote_container`、
    `style` 枚举 7 值、`children` 说明；前端 UI 静态装配（`doc-quote-container` /
    `doc-quote-container-fold` / `doc-quote-container-add` / `docs-quote-style-*` / Slash / 块菜单）；
  - 阅读态：`read-mode.ts` 纯函数矩阵（`parseReadMode` 的 1/true/yes/on 与非法值、`withReadMode`
    增删参数 / 保留其它参数、`readModeHref` 保留 pathname 与 hash、`nextReadMode` 显式 / 取反、
    `readModeToggleLabel` / `readModeBadge(locked)` / `readModeNotice(locked)` 文案）；
    UI 静态装配（`docs-read-mode` / `docs-readonly-badge` / `docs-read-notice` / `docs-read-title` /
    `docs-read-mode-exit` / `readModeHref` + `replaceState` / Esc 监听 / `StaticBlocks` 只读渲染 /
    评论标记只读提示）与 docs.md 同步断言；
  - 预算 / 文档：30 个工具 spec 预算 **23,000**、实测 **19,224**；无新增 HTTP 端点 / Agent 工具 /
    数据字段（阅读态纯前端、引用容器走块 schema），docs.md 能力 / 数据模型 / 规则 / 限制 /
    data-testid / 测试数 / 预算实测同步。

## 7. 已知限制

1. **实时协同**：当前是单用户单进程模型（与 Heron 整体一致），没有多人光标/OT/CRDT；
   评论与版本历史是协作能力的等价实现。Round 5 只做**乐观并发冲突检测**（revision + 409 +
   自动刷新），不做实时推送：另一个窗口/Agent 的修改不会自动出现在当前页面，用户下一次
   输入触发保存时才会刷新并提示「内容已在别处更新」。
2. **评论只支持一层回复**：回复的回复被拒绝；解决状态属于线程根，回复不可单独解决。
3. **callout 往返**：Markdown 导出为引用块，重新导入会还原成引用；`emoji/tone` 仅在线内容保留。
4. **合并单元格只在在线编辑 / HTML / DOCX 保留**：Markdown 标准无合并语法，导出降级为普通表格；
   DOCX 纵向合并依赖 Word 的 `vMerge`，复杂交叉合并建议在在线编辑器中确认效果。
5. **分栏只在在线编辑 / HTML / DOCX 保留**：Markdown 标准没有并排布局，导出降级为「按栏分段」+
   HTML 注释说明，重新导入会变成普通段落（不再还原为分栏块）；DOCX 用无边框表格模拟并排，
   Word 里不是真正的「分节分栏」；分栏不能嵌套，栏内嵌套深度上限 4 层；`widthRatios` 只影响
   HTML/DOCX 的栏宽，Markdown 不保留。
6. **图片 / 文件上传**：图片解码上限 8MB、通用文件解码上限 20MB，但入口全局 JSON 限制 6MB
   （base64 膨胀后实际约 ≤4.5MB）；Gif 动图按原样保存与内联，编辑器不做压缩（Batch 4 的图片裁剪是
   模型层百分比裁剪，不重写图片像素）；通用文件只做宽松 magic 校验，不解析 docx/xlsx/pptx 内部结构
   （不做病毒扫描，仅拒绝可执行/HTML 外壳）。
7. **DOCX 图片 / 附件**：不下载远程图片、也不把本地图片/附件嵌入导出包（避免把用户文件写进导出件），
   本地图片/附件以「本地图片/附件路径提示」呈现；HTML 导出会内联可读的本地图片，附件以链接呈现。
8. **块拖拽**：支持同层级拖拽排序与上/下移；跨折叠块/分栏层级的拖拽目前通过块菜单「转换/删除 + 新增」完成。
9. **表格单元格**：单元格为纯文本（行内样式在表格内不生效），但 Batch 1 起支持首行/首列表头、
   列宽（24–800px，指针拖拽）与整格底色/文字色/对齐；不支持单元格内多块内容/图片。
10. **页面设置是「单页尺寸 + 页边距 + 页眉页脚 + 页码」**：Round 4 的 `page` 负责纸张 / 方向 / 页边距
    （窄 / 常规 / 宽三档，不支持自定义纸张尺寸、仍是「一节到底」没有分节符）；Batch 15 的 `pageSetup`
    负责页眉 / 页脚文本（≤200，`{title}` / `{page}` 变量）、页码开关与起始页。页眉 / 页脚由固定定位元素
    在每页重复显示（DOM 无法逐页变化，`{page}` 在固定元素里替换为空串，真实页码由 `@page` 边距盒 /
    DOCX `PAGE` 域提供）；`startPage` 在 HTML 打印里用 `@page:first { counter-reset }` 实现，
    依赖分页媒体计数器支持（Chromium 新版 / 新版 Electron；旧运行时可能从 1 开始），DOCX 用
    `w:pgNumType/@w:start`（Word 打开即生效）。打印/PDF 的实际分页仍由浏览器排版决定。
11. **导入富文本 DOCX/HTML**：当前仅支持 Markdown 导入（在线文档 / `docs_import` 端点均以 Markdown 为输入）。
12. **版本自动保存粒度**：以「内容写入 + 5 分钟」为触发条件，不按每个块历史记录；需要精确节点可手动「保存当前版本」。
13. **大纲只在有 heading 块时出现**：普通段落/加粗文字不会进入大纲；折叠块/分栏内的标题会按嵌套层级缩进显示；
    标题层级为 **H1–H6**（Batch 15），超过 6 级的内容收敛到 H6。
14. **打印 / PDF 是浏览器能力**：没有服务端 PDF 渲染；PDF 由浏览器 / Electron 打印对话框「另存为 PDF」生成。
    页码依赖 CSS 分页媒体边距盒（Chromium 131+ / 新版 Electron 支持）；更旧运行时可用浏览器自带页眉页脚显示页码。
    打印时无法交互（表单输入按当前值输出），标题/目录等交互按钮会被隐藏。
15. **目录块不进 Markdown 往返**：Markdown 标准无目录块语法；导出为链接列表，重新导入会变成普通链接列表，
    需要在编辑器中用 `/目录` 重新插入。DOCX 目录是普通段落列表（非 Word 自动目录域），
    不支持「更新域/点击跳转」，HTML / Markdown 导出则提供可点击锚点。Batch 10 的目录显示设置
    （`levels` / `hiddenHeadings` / `showPageNumbers` / `style`）只随块数据保存在在线文档里，
    Markdown 导出仅保留层级 / 隐藏过滤（降级为链接列表），重新导入不会还原目录块与设置。
16. **`docs_upload_image` 只读用户工作区**：`path` 限制在 `<user>/files/` 内（相对路径按该目录解析，
    绝对路径越界与 `..` 一律拒绝）；不接受远程 URL 直接下载后上传（远程图片可直接作为 image block 的 src）。
    该能力只有 Agent 工具，没有新增 HTTP 端点；编辑器的交互式上传仍走 `POST /api/office/uploads`。
17. **`API.md` / `FEATURE-MATRIX.md` / `FEISHU-PARITY.md` 未同步 Batch 1–16 细节**：本轮只允许修改 `server/apps/docs/**`、
    `web/src/apps/office/docs/**`、`tests/office-docs.test.ts` 与本文件；`API.md` 仍描述了
    Round 3 的块类型/工具说明（未包含 `columns`、`page`、revision/expectedRevision、Batch 1 的
    file/embed/表格增强/分栏比例字段、Batch 2 的公式/提及/图片说明/页眉页脚字段、Batch 3 的页面树/版本对比/
    Word 导入、Batch 4 的图片裁剪蒙版/封面图标/模板库/文档锁定、Batch 5 的 AI 端点/脚注/提醒、
    Batch 6 的评论 anchor、Batch 7 的评论 @提及 token 与长图导出、Batch 8 的评论图片附件 / @所有人 /
    AI 生成大纲与改写、Batch 9 的页面树拖拽 / 子页面显示设置、Batch 10 的目录块显示设置、
    Batch 11 的整篇翻译端点 / `docs_translate` / `meta.translatedFrom`、
    Batch 12 的演示模式（纯前端分页放映，无端点 / 工具 / 字段变化）、
    Batch 13 的与文档对话端点 `POST /docs/:id/ask`（只读、无工具 / 字段变化）、
    Batch 14 的评论富文本（Markdown 子集 + @提及 + 编辑，无端点 / 工具变化）、
    Batch 15 的 H1–H6 / 标题折叠（纯前端 + 数据扩展）与 `pageSetup` 页眉页脚页码，
    Markdown 导出的 `X-Office-Docs-Notice` 响应头、Batch 16 的 `quote_container` 块与阅读态
    （纯前端 `?read=1`，无端点 / 工具 / 字段变化）），
    `FEATURE-MATRIX.md` / `FEISHU-PARITY.md` 的 spec 预算与 Batch 进度仍是旧值（H1–H4 / 页眉页脚 🟡 行
    需由整合方同步）；
    以本文档与 `GET /api/office/capabilities` 的实时返回为准。
18. **冲突 UX 是「后写发现」而非实时**：Phase 1 不接 SSE 广播，多窗口同时编辑时后保存者
    会在 409 后自动丢弃本地未保存快照并载入服务端最新内容（编辑器的选择是「不覆盖别人」，
    而不是合并两边内容；评论/版本等外部写操作只同步 revision，不做冲突弹窗）。
19. **所有写操作都会推进 revision**：包括评论 CRUD、手动存版、duplicate（推进源文档）等
    非正文修改，因此另一窗口在评论/存版后保存会收到一次 409（刷新一次即可，不会丢数据）；
    这是「宁可多提醒一次、也不静默覆盖」的取舍。
20. **彻底删除没有新 revision 可返回**：文档行删除后不存在版本号，成功响应只返回
    `{deleted, title}`；删除前仍会按 expectedRevision 校验（过期 409，文档保留）。
21. **多标签页共用同一浏览器身份**：编辑器实例各自持有 revision，互不感知；Phase 2 若接
    SSE `office:changed` 广播可把「下一次保存才发现」升级为「立即提示」。
22. **代码高亮是轻量词法扫描**：不是编译器级解析，复杂模板字符串/嵌套注释/宏等边界可能着色不完美；
    只覆盖 14 种语言 + `text`（其它语言名回退纯文本）；超过 20000 字符截断并追加省略号；
    导出 HTML 的高亮颜色使用 `var(--hl-*, fallback)` 内联变量，离线可用，但不会随用户自定义主题变化。
23. **内嵌块仅做前端 iframe**：不抓取/代理目标网页（避免 SSRF），也不做平台专用 URL 转换；
    目标站点若设置 `X-Frame-Options`/CSP 禁止 iframe，会显示空白/被拒绝，属于站点限制；
    B 站/YouTube 的「普通视频页 URL」是否可嵌入取决于站点策略，建议使用官方 embed URL。
24. **查找替换作用于本地模型**：替换后通过 800ms 自动保存 PATCH content 回服务端（带 expectedRevision），
    不是实时协同；服务端 `/replace-text` 端点仍供 Agent 使用，两套实现都保持「不区分大小写 + 字面量替换」；
    查找范围不含文档标题、评论与代码块以外的不可见元数据（URL 本身不参与替换）。
25. **附件上传的 HTTP 入口限制**：服务层允许 20MB，但全局 `express.json` 限制 6MB，实际 HTTP 上传约 ≤4.5MB；
    更大的附件需要提高入口限制（共享文件，本轮不修改）。
26. **快捷键约定的取舍**：`Ctrl/⌘+S` 统一为「立即保存」（编辑器的删除线不再占用该组合快捷键，
    删除线使用格式栏按钮）；快捷键面板只列真实实现的组合，未实现的可配置快捷键不展示。
27. **FEATURE-MATRIX.md 未由本轮更新**：按任务边界禁止修改，`office_docs` 行的 spec 字符数与工具说明
    需由整合方在后续轮次同步。
28. **图片宽度的语义在 Batch 2 变了**：`image.width` 从「px（40–1200）」改为「百分比（1–100）」，
    旧文档或旧 Agent 传入的 px 宽度会收敛到 100%（视觉上可能变大/变小）；Markdown 不保留宽度与对齐
    （说明文字导出为下一行斜体，重新导入不会还原为 caption）；DOCX 不嵌入本地图片，宽度只以
    「宽度 n%」提示呈现，对齐通过段落对齐近似。
29. **KaTeX 体积与渲染**：`katex` 0.16.22 的 JS + `katex/dist/katex.min.css` + woff2 字体只进入
    **在线文档应用**的懒加载 chunk（其它 office 应用不受影响），首次打开文档会多加载约几百 KB；
    HTML 导出内联 KaTeX CSS 但**不内联 woff2 字体**（导出文件脱离应用后回退系统衬线字体，
    公式结构/上下标仍可见）；非法 LaTeX 渲染为 KaTeX 错误提示而不是保存报错；公式在 DOCX 中降级为纯文本。
    行内公式混排时 contentEditable 的字符偏移按 LaTeX 源码长度近似，复杂公式内部的鼠标选区会落到公式边界。
30. **提及的边界**：`@用户` 仅展示、不可点击；`@用户` 在 Markdown 中导出 `@name`、重新导入是普通文本
    （只有 `@文档` 的 `mention:doc:<id>` 链接可往返）；`@文档` 点击是**办公套件内切换文档**（共享 `surface.ts`
    没有 URL 路由，不是浏览器地址跳转）；提及保存的是插入时的文档标题快照，源文档改名后不会自动更新；
    提及不计入字数 / 大纲 / `text_content` / 搜索。
31. **页眉页脚的页码变量**：固定定位的页眉/页脚 DOM 无法逐页变化，`{page}` 在固定元素里被替换为空串，
    真实页码由 `@page` 边距盒（`counter(page)` / `counter(pages)`）或 DOCX `PAGE` 域提供；
    分页媒体边距盒需要 Chromium 131+ / 新版 Electron，旧运行时固定页眉页脚仍显示但页码可能缺失
    （可在打印对话框开启浏览器自带页眉页脚）；DOCX 只写 default 页眉页脚（不区分首页/奇偶页）。
    **Batch 15**：`pageSetup.showPageNumbers=false` 在 HTML 打印时用 `@page { @bottom-center { content:none } }`
    关闭页码、DOCX 不生成 footer 页码域；`startPage` 在 HTML 打印里用 `@page:first { counter-reset: page N-1 }`
    偏移（依赖分页媒体计数器支持），DOCX 用 `w:pgNumType/@w:start`（Word 打开即生效）。
32. **新能力尽量不新增 HTTP 端点/工具**：公式 / 提及 / 图片增强 / 页眉页脚通过现有块数据与
    `docs_update_meta.page` 表达（27 个工具不变，spec 预算 13600）；Batch 3 新增版本对比与 Word 导入
    两个工具（29 个），Batch 4 增加 `/docs/templates` 端点但工具数仍为 29（图片裁剪蒙版 / 封面图标 /
    模板 / 锁定通过块数据、`docs_update_meta` 与 `content.meta` 表达，spec 预算 16200）；Batch 5 增加
    `POST /docs/:id/ai` 只读端点、脚注 / 提醒两个行内 span 字段，工具数仍为 29（spec 预算 17200）；
    Batch 6 增加评论表 `anchor_json` 列（无新表 / 无新端点 / 无新工具，`docs_add_comment` 增加可选 `anchor`），
    工具数仍为 29（spec 预算 17800）；Batch 7 评论 @提及复用评论正文（无列 / 无端点 / 无新工具，
    正文上限 2000 → 4000），长图 PNG 是纯前端导出，工具数仍为 29（spec 预算 18400）；
    Batch 8 增加评论表 `attachments_json` 列（无新表 / 无新端点 / 无新工具，`docs_add_comment` 增加可选
    `attachments`；@所有人复用评论正文 token；AI outline / rewrite 是 `POST /docs/:id/ai` 的动作扩展），
    工具数仍为 29（spec 预算 19400）；Batch 9 页面树拖拽 / 同级排序走 `PATCH /docs/:id/tree` 端点，
    `treeOrder` 存 `content_json`、块多选批量操作是纯前端（无新工具 / 无新列 / 无新表），`subpage_list`
    显示设置是块数据，工具数仍为 29（spec 预算 20800）；Batch 10 目录块 `levels` / `hiddenHeadings` /
    `showPageNumbers` / `style` 也是块数据（`docs_update_block` patch），智能排版是编辑器前端确定性纯函数
    （一次本地 transform + 一次内容 PATCH），工具数仍为 29（spec 预算 20800）；Batch 11 新增
    `POST /docs/:id/translate` 端点与 `docs_translate` 工具（整篇 AI 翻译生成新文档副本），
    工具数 29 → **30**（spec 预算 21600，实测 18,562），副本文档只新增 `content.meta.translatedFrom`
    （无新表 / 无新列）；Batch 12 文档演示模式是**纯前端只读放映**（分页 / 缩放 / 键盘 / 自动播放都在
    `present.ts`，无新端点 / 无新工具 / 无新字段 / 无新表），工具数仍为 **30**（spec 预算 21600、实测
    18,562 不变）；Batch 14 评论富文本复用评论 `body`（无新端点 / 无新工具 / 无新列）；
    **Batch 15 标题层级 H1–H6 与标题折叠不新增端点 / 工具**（`level` 规范化 + 纯前端折叠状态），
    页眉 / 页脚 / 页码走 `content_json` 的 `pageSetup` 与 `PATCH /docs/:id` / `docs_update_meta.pageSetup`
    （不新增列 / 表 / 工具，30 个工具 spec 预算 22400 保持、实测 18828）；**Batch 16 的 `quote_container`
    是块数据（`children` 1–20 + `style` + `expanded`，无新表 / 新列 / 新端点 / 新工具，走既有块
    schema 与块级端点），阅读态是纯前端只读 UI 状态（无任何持久化 / 端点 / 工具），工具数仍 **30**、
    spec 预算 22400 → **23000**、实测 **19224**；
    `page` 对象形式的 PATCH 现在是局部补丁（只覆盖传入字段），未知字段仍被丢弃，`page:null` 仍清除整份页面设置。
33. **公式 / 提及在查找替换中的范围**：编辑器内查找替换（`find.ts`）按行内 span 的 `text` 匹配，
    公式 LaTeX 与提及标题不参与替换；服务端 `/replace-text` 同样只改文本 span。
    搜索（标题 + `text_content`）则包含公式 LaTeX、不包含提及文本。
34. **HTML 导出的图片裁剪是百分比近似**：导出不读取图片内在尺寸（远程图片尤其拿不到），左右裁剪通过
    内层放大 + 负偏移精确生效，上下裁剪用 `clip-path` 近似；非对称裁剪（左右与上下裁剪量差异大）时
    导出件可能保留少量留白，但 HTML 节点保留了完整的裁剪 / 蒙版数据；在线编辑器与 DOCX 说明不受影响。
    GIF 动图裁剪后仍按原图保存，导出 HTML 内联原图。
35. **模板库是「Markdown 初始内容」而不是独立模板引擎**：20 套模板只有标题 / 分类 / 图标 / Markdown 正文，
    没有变量占位符、条件区块或样式模板；新建后就是普通文档，后续修改不会回写模板；空白文档不属于
    模板库（弹窗中单独提供），模板分类固定为 6 类（`DOC_TEMPLATE_CATEGORIES`）。
36. **文档锁定是「防误改」而非权限系统**：锁定时只拦截正文写（服务端 403 `locked`），评论 / 版本 /
    导出 / 复制 / 回收站 / 元信息写仍可用；`forceUnlock:true` 允许任何具备文档写权限的调用方绕过锁定
    直接写入并解锁，因此它不是多用户权限控制（本地版仍是单用户模型）。编辑器在锁定时用只读渲染，
    查找替换 / 拖拽 / 撤销重做等交互不生效；评论锚点定位仍可用。锁定状态保存在 `content_json`
    的 `meta.lock`（不是独立列），因此引用旧版本快照恢复时可能带回快照里的锁定状态（显式
    `forceUnlock:true` 或恢复后再解锁即可）。
37. **图标大小 / 位置只在编辑器标题区生效**：`meta.iconSize / iconPosition` 只影响在线编辑器的标题区
    展示（默认 md + 标题左侧），HTML / Markdown / DOCX 导出只包含 emoji 图标本身；该两项没有独立的
    HTTP 端点（复用 `PATCH /docs/:id` 元信息通道），也不在 `docs_update_meta` 的 Agent 参数里
    （Agent 可以设置 icon / cover，但大小 / 位置属于人工排版偏好）。
38. **封面只做展示与导出**：封面支持 `#hex` / 渐变 / http(s) 图片 URL（或编辑器上传后的本地图片 URL），
    不做裁切编辑、不写进 DOCX；HTML 导出对渐变 / 纯色用 `background`、图片 URL 用 `<img>` 铺满，
    Markdown 导出为 `<!-- 封面：… -->` 注释（重新导入不还原为封面）。
39. **AI 写作助手依赖用户已配置模型**：未配置 Key / 没有可用模型时返回 400 `ai_unavailable` 并提示去
    「设置 → 模型」配置，不会自动降级为本地规则；真实调用的质量与语言能力取决于所选模型；单次输入
    上限 20k 字符（整篇长文只取首段 / 续写取尾部 20k），超时 30s；`temperature` 通过请求体注入
    （Gemini 等使用 `generationConfig` 的服务商跳过该字段，不保证低温度）；AI 结果只在前端「插入到文末 /
    替换选中内容」时落库，服务端 AI 端点本身**不写库**；AI 写作助手（总结 / 续写 / 润色 / 翻译选中 /
    生成大纲 / 改写）不暴露 Agent 工具，因此 Agent 不能直接调用这六个动作；**整篇翻译是例外**（Batch 11 的
    `docs_translate`，它创建新文档副本，不是对原文的局部改写）。
    **Batch 8 的生成大纲（outline）**输出经 `cleanOutlineOutput` 只保留标题行（模型返回纯列表时转成
    `## 标题`），不是精确的文档结构分析——它会按模型理解重写 / 合并标题；**改写（rewrite）**只处理选中
    的 ≤2000 字文本（不读整篇正文的其它部分），选区过长 / 缺选区在前端与服务端都会拒绝。两者都不写库，
    结果仍需用户点「插入到文末 / 替换选中内容」才落盘。
40. **脚注的边界**：脚注是「行内标记 + 文末只读列表」实现，**不是 Word 原生脚注**（DOCX 降级为上标数字 +
    文末编号列表，页脚 / 分页联动不精确）；表格单元格是纯文本，不能在单元格内插入脚注；脚注正文不进入
    字数 / 搜索；Markdown 导入时重复 `[^n]` 标签指向同一脚注，但重复标记在**在线内容**里保留两个 span
    （导出仍是同一个 `[^n]`）；脚本 / 非规范导入的无定义标记降级为字面量。
41. **日期提醒的边界**：提醒只是文档内的日期胶囊，**没有后台定时通知 / 推送**（到点后仅显示「已过期」，
    不会主动弹系统通知）；`at` 存本地墙钟时间（跨时区打开文档会按本地时间重新解释）；最远只能设到
    未来 10 年；`done` 不写入 Markdown（`@reminder` 往返后完成状态丢失），也没有「一键全部完成」批量操作。
42. **AI 写作助手 / 脚注 / 提醒都不新增 Agent 工具（整篇翻译除外）**：脚注与提醒用块数据（`docs_update_block` / `docs_append_blocks`）
    表达，AI 写作助手（含 Batch 8 的生成大纲 / 改写）只走 HTTP 端点（避免 Agent 侧重复调用模型）；因此 Agent 无法
    直接「总结当前文档 / 生成大纲 / 改写选中文字」，但可以读取 Markdown 后自行处理；**Batch 11 的整篇翻译
    `docs_translate` 是唯一 AI 类工具**（它只创建新文档副本、不改原文，不会把 AI 结果静默写进现有文档）。
    `docs_read` 对脚注显示 `[脚注]`、提醒显示 `⏰时间`（不含正文全文）。
43. **提醒 / 脚注的编辑交互仍是单机模型**：胶囊 / 上标的点击切换与编辑只改本地模型，随后走 800ms 自动保存；
    多窗口同时修改同一段时会按 revision 409 刷新（同其它内容），没有实时协同。
44. **`API.md` / `FEATURE-MATRIX.md` 仍未同步 Batch 5 / Batch 6 / Batch 7 / Batch 8 / Batch 9 / Batch 10 / Batch 11 / Batch 12 / Batch 13 / Batch 14 / Batch 15 / Batch 16**：按本轮任务边界只能修改
    `server/apps/docs/**`、`web/src/apps/office/docs/**`、`tests/office-docs.test.ts` 与本文件；
    `API.md` §1.3 的工具预算与 Batch 5 AI 端点 / Batch 6 评论 anchor 字段 / Batch 7 评论 @提及与长图导出 /
    Batch 8 评论图片附件 `attachments`、@所有人 token 与 AI outline / rewrite 动作 / Batch 9 页面树拖拽与
    子页面显示设置 / Batch 10 目录块显示设置 `levels` / `hiddenHeadings` / `showPageNumbers` / `style` 与
    智能排版（纯前端）/ Batch 11 的 `POST /docs/:id/translate` 端点、`docs_translate` 工具（30 个 / 预算 21,600）
    与 `meta.translatedFrom` / Batch 12 的演示模式（`docs-present`、分页 / 缩放 / 键盘 / 自动播放纯前端，
    无端点 / 工具 / 字段变化）/ Batch 13 的与文档对话端点 `POST /docs/:id/ask`（只读问答，无工具 / 字段变化）/
    Batch 14 评论富文本（存储仍是 Markdown 原文 + `segments` 返回，无端点 / 工具变化）/ Batch 15 的 H1–H6
    与标题折叠（数据扩展 + 纯前端会话态）、`pageSetup` 页眉页脚页码与 Markdown 导出的
    `X-Office-Docs-Notice` 响应头 / Batch 16 的 `quote_container` 块结构（`children` / `style` /
    `expanded`，走既有块端点）与阅读态（纯前端 `?read=1`，无端点 / 工具 / 字段变化）
    均未同步，`FEATURE-MATRIX.md` 的 spec 字符数需由整合方后续同步，
    以本文档与 `GET /api/office/capabilities` 的实时返回为准。
45. **图片区域锚点是「相对显示区域」的比例**：rect 相对于图片块的显示区域（`width` 百分比、当前列宽 /
    窗口宽度算出的实际显示框），不是相对原图像素；图片换宽度、页面缩放、分栏 / 移动端重排后标记仍对齐，
    但**不会跟随图片裁剪区域**（crop 只影响画面内容，标记覆盖的是整个显示框）；原图比例变化（换图）后
    旧标记位置会变。rect 四值保留 4 位小数，前端像素换算有 0.01% 级取整误差。
46. **图片区域评论的生命周期**：评论只保存 `anchor.blockId + rect`，不随块复制 / 版本恢复自动迁移；
    删除 image 块不会级联删除评论（评论保留、数据不丢，但该标记不再渲染，评论面板仍能看到该线程并提示
    无法定位——块不存在时「定位图片区域」按钮不可用，普通「定位块」也只会滚动失败）；复制文档不复制评论
    （与既有行为一致），因此副本里的旧标记自然不存在。回复继承根锚点但**不单独编号**，编号只在根评论上。
47. **图片区域评论没有实时协同**：标记与评论面板依赖打开评论面板时拉取的列表，多窗口下另一个
    窗口新增的标记要刷新（重新打开面板 / 重新加载文档）后才出现；没有区域级别的「已读」状态，
    解决状态仍属于整个线程（一根线程一个区域）。只读（锁定 / 版本预览）时标记可点击打开评论面板并闪烁定位，
    但不能再框选新区域（没有可写输入层）。评论（含图片区域标记）**不进入 Markdown / HTML / DOCX / 打印导出**，
    与 Batch 6 之前的评论行为一致——导出只包含正文内容，评论只在在线编辑器 / 评论面板中可见。
    Batch 7 起评论正文可以 @提及用户 / 文档，但**仍然不触发任何通知**（本地单机没有通知中心）。
48. **评论 @提及是「文本 token」而不是结构化数据**：token 随评论正文一起存储，读取时重新解析，
    因此：
    - 没有 `mentions` 列 / 通知表 / 未读状态；@文档 保存插入时的标题快照（源文档改名不更新），@用户 只是
      本地用户名的展示名（没有真实账号 / 权限校验），跨用户协作时无法校验对方是否存在；**@所有人
      （Batch 8）只是语义胶囊 `@{all}`，不展开成员、不推送、不校验权限**；
    - 非法 token（未知 kind / 空名字 / 非法文档 id / 空标题 / @所有人带参数 / 未闭合 / 超过 600 字符）会降级为
      纯文本原样保留，不会被静默删除；单条评论最多识别 50 个提及，超出部分同样降级；正文超过 4000 字符截断时
      可能截断 token（前端按字面量显示）；
    - 编辑器只在评论面板的根评论 / 回复输入框提供 `@` 菜单；图片区域评论的轻量输入框不弹菜单（可以手输 token，
      面板里同样渲染胶囊）；Markdown / 纯文本导出不包含评论，所以 token 不会出现在导出的正文里。
49. **导出长图是前端能力（PNG）**：依赖 SVG `foreignObject` + `canvas.toBlob`，只在 Chromium 内核
    （Chrome / Edge / Electron 运行时）验证；Firefox / Safari 不保证（foreignObject 光栅化行为不稳定）；
    没有服务端渲染 / PDF / 图片压缩；长图固定白底（不跟随深色主题），不包含评论标记、编辑控件与内嵌网页；
    图片必须能被 `fetch` 读取后内联（跨域未放行 CORS 时退化为占位文字并提示），超大文档按 4000px 分页
    **连续下载多张** PNG（浏览器可能弹出「是否允许下载多个文件」），单张画布超过 16384 边长 / 4800 万像素时
    自动降低缩放；长图不会写入 `files/office-exports/`（浏览器直接下载，与 md/html/docx 的服务端导出不同）；
    `katex/dist/katex.min.css` 通过 `?raw` 打包进文档应用 chunk，仅长图导出时使用（公式字体 woff2 不内联，
    导出图里回退系统衬线字体）。
50. **评论正文上限提升到 4000 的兼容影响**：旧客户端 / 脚本按 2000 截断时行为不变（服务端接受 ≤4000），
    但**旧评论正文不会超过 2000**，无需迁移；HTTP 入口 `express.json` 6MB 限制对评论无影响；
    @提及 token 的转义会让「带提及的长评论」规范化后变长（空格 / 括号各 +1 字符），极端情况会触及 4000 截断。
51. **评论图片附件是「评论里的图片」而不是正文内容**：附件只随评论展示 / 不进入 Markdown / HTML / DOCX /
    打印导出，也不参与全文搜索 / 字数；没有服务端缩略图生成（前端用原图 URL 由 `<img>` CSS 缩放显示，
    大图预览也是原图）；删除评论不删除磁盘上的上传文件（与正文图片一致，`office-uploads/` 里是共享资源，
    目前没有孤儿文件清理）；图片只允许 png/jpeg/webp/gif 且单张 ≤5MB —— 5MB 是**评论附件**上限，
    不是上传端点上限（端点允许 8MB，故 data URL 附件可能先被端点接受再被评论校验拒绝，此时文件已落盘）。
    附件不跟随版本历史（评论本来就不进版本），复制文档也不复制评论与附件关联。
52. **@所有人没有成员 / 通知语义**：本地单机版没有组织架构与通知中心，`@{all}` 只是把 token 渲染成
    「@所有人」胶囊并计入 mentions；不会展开成用户列表、不会向任何人推送、也没有权限控制。它和 @用户 一样
    是展示性提及，可被写入 `docs_list_comments` 的纯文本输出。
53. **AI 生成大纲 / 改写的边界**：大纲由模型根据 Markdown 生成（不是解析 heading 树），输出清洗只保留标题行 /
    把列表转成 `##`，因此层级与原文可能不完全一致；改写只读取选中的文字（≤2000 字），不会带入上下文段落，
    指令（`instruction` ≤500 字符）质量决定改写效果；两者都依赖已配置模型（未配置时 400 `ai_unavailable`，
    改写缺选区 / 超长先报 400 `ai_bad_selection`），每次都重新调用模型（没有缓存 / 撤销栈），
    结果仍需用户确认插入或替换后才落库（AI 端点不写库、不推进 revision）。
54. **块多选 / 批量操作是「前端交互」，剪贴板不跨文档**：多选状态只存在于当前编辑器实例（切换文档 /
    刷新页面即清空），内部剪贴板只在本文档内使用（不写系统剪贴板、不跨文档粘贴、不跨窗口共享）；
    复制粘贴的块树会深拷贝并重编号，评论 / 图片区域锚点按块 id 记录，复制出的新块不会带走原块的评论
    （与单块复制一致）；剪切保留原 id，但如果在剪切后撤销 / 重新编辑再粘贴，冲突 id 会被重新编号
    （此时等价于复制）；批量缩进只作用于段落 / 列表 / 待办 / 引用 / 高亮块，图片 / 表格 / 分栏等结构块
    不缩进；批量转换只转换有文字的块，结构块保持原样（不会丢内容）；锁定文档 / 输入框内不触发多选，
    输入框里的 Ctrl+A/C/V 保留原生文本行为；批量操作是一次撤销快照（撤销可整体回退），但不是服务端事务
    （整篇 content 一次 PATCH，冲突仍走 409 刷新）。
55. **页面树拖拽只在文档首页**：编辑器内没有完整的页面树视图（只有当前文档的子页面列表），拖拽移动 /
    同级排序的入口是首页「页面树」区块；拖拽请求走 `PATCH /docs/:id/tree`，服务端严格校验防环 / 深度 5 /
    目标父页面存在，同级排序会把该父级下所有页面 `treeOrder` 重排为连续整数（兄弟页面 revision +1），
    因此多窗口拖拽后会按 revision 409 刷新；乐观更新失败会回滚到拖动前的树，但若刷新接口失败（网络抖动）
    则保留乐观结果（服务端已保存成功）；不支持跨文档首页的多选拖拽。
56. **`subpage_list` 显示设置只影响渲染**：`showDepth`（1/2）只控制块内是否再列出一层孙页面，不是无限
    递归（子页面列表块不会超过 2 层，更深处需要通过页面树或逐级打开）；`hideEmpty=true` 且没有子页面时
    整个块在编辑器与 HTML 导出中都不渲染（数据仍在文档里）；隐藏后画布底部会显示「N 个子页面列表块因
    『没有子页面时隐藏』未显示」的恢复条（`data-testid="doc-subpages-hidden"`，点「恢复显示」
    `doc-subpages-hidden-restore` 打开设置把 hideEmpty 关掉，或为文档新建子页面后块自动恢复显示）；
    Markdown / DOCX 导出不包含子页面列表块（Markdown 无此语义、DOCX 不渲染
    子页面列表），只有在线编辑与 HTML 导出遵循设置；子页面列表按 `treeOrder` 排序，旧页面无排序号时按
    更新时间倒序。
57. **目录块设置是「显示设置」而不是内容**：`levels` / `hiddenHeadings` / `showPageNumbers` / `style`
    存在块数据里，不进入纯文本 / 字数 / 搜索；**缺省值不写回**（旧块保持零配置）。层级过滤只认
    标题级别（**H1–H6**），`hiddenHeadings` 是标题文本 **trim 后精确匹配** —— 标题改名后旧隐藏项不再命中、
    需要重新选择；单条隐藏文本超过 200 字符会被截断（超长标题实际无法被隐藏），最多 30 条，超出部分忽略。
    `showPageNumbers` 的 HTML 页码依赖分页媒体 CSS `target-counter()`（Chromium / Paged.js 等支持；
    不支持时只是不显示页码），编辑器屏幕预览与 DOCX 显示的是序号 / 无页码（DOCX 无法预知分页），
    Markdown 导出统一降级为链接列表（不保留 `style`）。目录设置变化与正文标题变化都会让目录内容实时变化，
    但没有「锁定目录快照」能力；多个目录块各自保存独立设置、各自渲染同一份标题。
58. **智能排版是确定性整理，不是 AI 改写**：`planSmartFormat` 只做空行 / 空标题 / 空格 / 列表缩进 /
    空引用 / 空高亮块 / 可选表格裁剪，**不会改写措辞、不合并不同标题、不调整块顺序、不动代码块 /
    公式 / 表格单元格文字 / 图片说明**；首尾空白清理只去 `\s` 与全角空格（U+3000）折叠，不做中英文
    空格增删；列表缩进规则是「当前块列表内上一项 +1」的收敛（连续异常缩进会逐级收敛，非列表块后重置
    基线），不改变层级语义的块内容。应用时是一次本地 transform + 一次整篇 content PATCH，因此与
    乐观并发一致（409 会刷新并丢弃本次未保存的排版结果）；撤销依赖编辑器撤销栈（一次快照），刷新页面
    后只能通过版本历史恢复。表格裁剪默认关闭（`trimTables=false`），开启后裁剪的是**末尾**空行 / 空列，
    不会删除中间空行；被裁剪区域里的合并 / 单元格样式会同步失效（超出新尺寸的合并被丢弃）。
59. **目录设置 / 智能排版都不新增 Agent 工具、不新增 HTTP 端点**：两者都通过既有块数据与
    `PATCH /docs/:id/blocks/:blockId`（目录设置）或 `PATCH /docs/:id`（智能排版结果）表达，
    Agent 侧只扩展了 block schema 的四个字段；目录设置写入仍受文档锁定（403 `locked`）与
    expectedRevision（409）约束，智能排版在锁定文档中禁用。`docs_read` 会显示目录块设置摘要，
    但不会替 Agent 执行排版。
60. **目录设置前端预览与 HTML 导出的「页码」语义不同**：前端预览显示 1..n 序号（无法在屏幕布局里
    计算打印页码），HTML 导出在**打印 / 另存为 PDF** 时由分页媒体计算真实页码；浏览器普通屏幕视图
    不显示页码。前端「条目样式」是视觉样式（项目符号 / 数字 / 无符号），Markdown 导出统一为链接列表，
    因此样式不会出现在 Markdown 里。
61. **智能排版不处理这些内容**：表格单元格首尾空格（避免误改数据）、代码块内容、公式 LaTeX、
    图片说明 / 附件名 / 书签标题 / 内嵌标题、TOC 的隐藏标题列表、评论与版本；空段落指「没有任何文本
    与公式 / 提及 / 脚注 / 提醒 span」的 `paragraph`，空标题 / 空引用 / 空高亮块同理；文首 / 文末空段落
    在**每个块列表**（根 / 折叠块子块 / 分栏栏内）都按同一规则移除，分栏清空后补一个空段落占位
    （因此再次排版不会重复计数）。
62. **整篇 AI 翻译是「模型 + Markdown 往返」能力，不保证逐块还原**：翻译质量取决于所选模型；副本由
    原文 Markdown 解析成块，因此 Markdown 表达不了的块会降级——**分栏按栏分段、合并单元格 / 列宽 /
    单元格底色降级为普通表格、附件 / 视频内嵌变成链接、图片裁剪 / 蒙版 / 宽度 / 对齐丢失、目录块按译文
    标题重新生成、子页面列表块不写入副本、@用户 提及降级为文本、提醒的完成状态丢失**；代码块 / 表格 /
    公式 / 脚注 / `@reminder(...)` / `@文档` 提及 token 通过提示词要求模型原样保留，但模型仍可能改写，
    服务端只做数量对比并在 `warnings` 里提示（不会自动修复 / 回滚模型输出）。副本是**独立新文档**：
    不复制评论与版本历史，也没有「译文 ↔ 原文」双向同步（原文后续修改不会自动更新译文）；新文档
    revision 从 1 开始，锁定状态不继承（译文默认可编辑）。标题若模型没有按约定输出 `# 译文标题`，
    回退为「原标题 +（英文/中文）」，可能不是纯目标语言标题。输入正文 > 20,000 字符直接拒绝（不自动分段
    翻译），单次超时 60 秒；前端成功后立即打开新文档，不提供「先预览再决定是否创建」的确认步骤（想重翻
    需要再点一次并生成另一篇副本）。`meta.translatedFrom` 只用于展示来源与徽标，源文档被删除 / 改名后
    徽标不会更新（副本仍可正常使用）。
63. **演示模式是「只读分页放映」，不是第二套排版引擎**：
    - 分页基于**估算高度**（文本按 26px 行高 / 每行约 44 字符、图片 / 代码 / 表格等按固定公式估算），
      不是浏览器真实排版，不同字体 / 图片加载前后可能略有偏差；估算偏高只会提前换页，页面内还有
      `presentContentScale` 兜底等比缩放（最小 **30%**），超出部分会被页面裁切而不是溢出到屏幕外。
    - **大块不拆分**：代码块 / 表格 / 图片 / 分栏 / 文件 / 内嵌块始终整块放在一页；单个块就超过单页
      高度时单独成页并按比例缩小（可能显著变小，代码块建议控制在 ~30 行内）。
    - 放映中**不能编辑 / 评论 / 拖拽 / 查找**；正文链接被禁用（`pointer-events:none`，防止误点离开放映）；
      评论标记、编辑控件、表格拖拽手柄不渲染；`subpage_list` 块不显示（子页面数据在运行时接口里，不在
      正文块里）。
    - 目录块按**全文档**标题生成（不是当前页）；脚注区只显示**当前页**引用到的脚注并从 1 重新编号，
      与编辑器里整篇连续编号不同。
    - 分页模式 / H2 与 H3 开关 / 自动播放间隔是**会话级 UI 状态**：不写入文档、刷新页面不保留；进入演示前会
      先 flush 保存当前正文，演示本身**不修改正文、不产生 PATCH / revision**（纯前端只读放映）。
      `splitLevels` 纯函数支持 1–6（H4–H6 也可作为分页层级传给 `buildDocSlides`），HUD 目前提供 H2 / H3 勾选。
    - 全屏依赖浏览器 Fullscreen API：Electron / Chromium 正常；不支持或被拒绝时退化为固定遮罩
      （仍铺满窗口、Esc 可退出）。没有服务端渲染 / 演讲者视图 / 计时器 / 导出 PDF / 录制能力。
    - 自动播放由前端计时器驱动（`tickAutoplay` 是纯状态机，真实计时器 250ms tick）；浏览器在后台标签页
      会节流计时器，实际间隔可能略长；最后一页停止、不循环。
    - 深浅主题沿用设计 token（遮罩内单独声明深色代码高亮变量），但放映页固定为「纸面」背景，不跟随
      文档页面设置的纸张尺寸（设计页恒为 1280 × 720 16:9）。
64. **与文档对话的检索是「确定性词面匹配」而不是语义检索**：中文按连续汉字段切 **2-gram**、英文按单词，
    过滤停用词后做子串命中计数；**没有 embedding / 向量库 / 同义改写 / 指代消解**，所以「盈利能力如何」
    不会命中只写了「利润率」的段落（除非字面包含）；引用块最多 **5** 个、每块只取前 **800** 字符，
    长表格 / 长代码块 / 超长段落会被截断（完整内容仍在正文里，点击引用可定位）；位置权重只用于
    同命中数的排序；问题全是停用词（如「总结一下」）时退化为开头 ≤5 个块；回答质量取决于所选模型，
    服务端只负责「引用内容 + 提示词约束」，**不校验答案是否真的来自引用**（模型仍可能编造，需要用户判断）；
    `citations` 是块级粒度，不提供「第 n 句引用」的精确高亮。
65. **与文档对话是只读、非流式、无持久记忆的会话**：对话消息只存在当前编辑器会话里（关闭面板 / 刷新页面 /
    切换文档即清空），不落库、没有「对话列表 / 分享 / 导出」；多轮上下文只发送最近 **6 轮**，且拼入提示词的
    总预算 **12,000** 字符——超出时从最早的消息开始丢弃，所以长对话的早期信息不再进入提示词；模型回答是
    一次性返回（没有流式输出），超时 **30 秒**；回答必须先点「插入文末 / 插入到光标后」才写正文——插入走
    一次正文 PATCH（带 `expectedRevision`），期间遇到 409 会刷新并丢弃本次未保存的插入；`insert` 请求字段
    在服务端被忽略（端点永远只读）；与文档对话**不暴露为 Agent 工具**，Agent 要做问答时先 `docs_read` 取
    内容再自行处理（或调用 `POST /docs/:id/ask` 走 HTTP）。
66. **标题层级扩到 H1–H6 的兼容影响（Batch 15）**：旧文档 / 旧 Agent 写 H1–H4 的行为不变；H5/H6 是新增合法值，
    Word 导入从「H5/H6 → H4」改为**原样保留**（本轮起不再给映射 warning，只有超过 6 级才收敛并 warning）。
    Markdown 导出时正文标题整体降一级，H6 保持 H6（不会产生非法的 7 个 `#`，H5/H6 都导出为 `######`，
    H5 会与 H6 同层）；HTML 导出中文档标题占 `h1`，正文标题整体降一级并收敛到 `h6`（H5/H6 都输出 `h6`，
    目录层级仍按 5/6 区分缩进）；DOCX 用原生 Heading5 / Heading6。旧前端不认识 H5/H6 时会按 H1–H4
    的兜底逻辑渲染（不会丢内容）。目录块 `levels` 默认仍是 `[1,2,3]`，旧目录不会突然多出 H5/H6 条目。
67. **标题折叠是会话级 UI 状态（Batch 15）**：折叠集合不写库、不随文档保存、不发 PATCH，切换文档 / 刷新页面 /
    重开应用即重置；同一标题的折叠状态在多个窗口之间不同步。折叠范围只作用于**同一个块列表**
    （根列表 / 折叠块子块 / 分栏栏内块各自独立，不跨容器向上/向下延伸），因此「折叠 H1」不会隐藏
    位于折叠块或分栏内部的更深标题（它们本来就在另一层容器里）。被折叠隐藏的块只是不渲染，
    仍在 content 模型里，因此**复制 / 剪切 / 移动 / 导出 / 打印 / 演示 / 字数统计都包含它们**
    （打印与导出不套用折叠视图，输出完整文档）；折叠不会改变块的 id / revision，也不影响评论锚点。
    折叠按钮与 `doc-heading-fold-count` 只在可编辑态渲染（锁定 / 版本预览 / 演示 / 长图不显示）。
68. **`pageSetup` 的兼容与边界（Batch 15）**：旧文档的 `page.header/footer` 仍被读取（没有 `pageSetup` 时回退），
    一旦文档写入 `pageSetup` 就以它为准；`PATCH pageSetup` 首次写入会自动带入旧 `page.header/footer`，
    `pageSetup:null` 只清除新字段（旧 `page.header/footer` 会重新生效，如需彻底清空要同时 PATCH `page`）。
    Markdown 导出不含页眉 / 页脚 / 页码（工具文本与 `X-Office-Docs-Notice` 响应头提示）；长图 PNG 默认不含
    页眉页脚；评论 / 版本快照 / 复制 / 翻译副本都会保留 `pageSetup`（与 `page` 一致）。页码的
    `startPage` 在 HTML 打印依赖 `@page:first { counter-reset }`（旧浏览器可能不生效），DOCX 用 Word
    原生起始页域；DOCX 只写 default 页眉页脚（首页 / 奇偶页不区分），`showPageNumbers` 默认 **true**
    （旧文档导出 DOCX 会附带页码页脚）。页眉 / 页脚文本仍是单行纯文本（换行折叠为空格，不支持图片 / 多行）。
69. **多段落引用容器是「受限子块容器」，不是第二套块编辑器（Batch 16）**：`quote_container` 只允许
    段落 / 无序列表 / 有序列表 / 待办 / 代码块（**1–20** 个），不支持嵌套容器、标题、图片、表格、
    分栏、折叠块等结构块——在容器内通过 Slash / `+` 菜单 / 块菜单插入或转换这些类型会被前端拒绝
    （中文提示），Agent / 脚本直接写入的非法子块会被服务端规范化丢弃并返回 `warnings`；
    容器内列表缩进、评论锚点、行内公式 / 提及 / 脚注 / 提醒与普通块完全一致（评论按子块 id 挂载）。
    导出是有损的：Markdown 每行 `> ` 前缀但**不保留容器边界与 style**（重新导入变成普通引用块）；
    DOCX 用「左侧竖线 + 底色」的多个普通段落模拟（不是 Word 的 `Quote` 样式，也没有真正的容器框）；
    HTML 保留 `<blockquote class="quote-container style-…">` 容器与四个语气配色（深色模式同样配色）；
    长图 / 演示 / 版本预览 / 锁定 / 阅读态复用 `StaticBlocks` 的容器样式，但不显示折叠按钮与样式标签。
    容器自身不计入正文纯文本（子块文本照常计入字数 / 搜索 / Ask AI 引用），子块不含标题因此容器
    永远不会进入大纲 / 目录；引用容器不能被拖进另一个引用容器（防嵌套），折叠状态 `expanded`
    是**块数据**（与标题折叠的会话级状态不同，刷新后保留）。
70. **阅读态是 UI 预览，不是分享 / 权限能力（Batch 16）**：阅读态（顶栏「阅读态」/ `?read=1`）
    只影响**当前浏览器里的渲染**——隐藏编辑工具条、块控件、拖拽手柄、评论与版本面板、评论输入框与
    保存状态，正文用 `StaticBlocks` 只读渲染；它**没有服务端强制**（同一个人仍可通过编辑态或
    Agent 工具改文档），也不是「只读分享链接」（本地单机没有分享链接 / 匿名访问 / 权限系统）。
    阅读态不写库、不发 PATCH、不推进 revision，刷新后由 URL 参数恢复；返回编辑态 / 返回文档列表时
    移除 `?read=1`（保留其它查询参数与 hash）。锁定的文档在阅读态显示「只读」徽标与解锁提示，
    但阅读态本身不会解锁；图片区域评论标记只读展示，点击仅提示返回编辑后查看，不打开可写评论输入框。
    阅读态下的打印 / 导出仍基于当前内容模型（不套用折叠 / 阅读态 UI 状态），格式栏快捷键（Ctrl/⌘+F、
    Ctrl/⌘+A 等）全部停用，只有 Esc 退出；多个标签页的阅读态互不影响（各自是独立 UI 状态）。
