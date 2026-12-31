# 在线演示（Heron Slides）— 应用文档

> 2026-12-21 开发版的 `slides_export` 可在导出 PPTX 时指定 `filename` 保存本地副本。例如 `复盘.pptx`，不含路径。同名时自动追加序号，回执列出实际相对路径。未指定文件名时仅提供下载地址。本地副本和在线演示的归档分别核对。核验方须有 `slides_get_deck` 权限才能从生成文件中核对有演讲者备注的页数。
>
> 27 个工具的定义实测 16689 字符，预算仍为 26,600。下文批次数据保留各版本原值。

> 对标飞书演示：多比例画布（16:9 / 4:3 / 16:10 / 自定义）、版式化页面、母版 / 布局编辑、
> **母版占位符内容继承（标题 / 正文位置尺寸 + 样式继承）**、多元素编辑、元素组合、
> 进入 / 强调 / 退出动画、主题、切换动画（含 push/wipe/cover）、**元素超链接 / 动作**、
> 演讲者备注与演讲者视图、图片裁剪与蒙版、放映、PPTX 导入（还原切换 / 动画 / 分节 /
> 占位符 / 超链接）、AI 演示助手（大纲 / 演讲备注 / 设计建议 / 整稿摘要）、录制（可选摄像头画中画）、
> 讲义打印（**（Batch 16）** 打印主题：彩色 / 灰度 / 深色）与 PPTX / HTML 导出、
> **放映 / 演讲者视图无障碍**（焦点陷阱 / aria-live 播报 / `?` 快捷键总览）。
> 服务端 `server/apps/slides/`，前端 `web/src/apps/office/slides/`，
> 数据存放在每个用户自己的 `<user>/.heron/office.db`（表 `office_slides`）。
>
> 权威接口契约见 [API.md](./API.md) §3；本文记录 **Round 4（v0.14.0）** 的实现细节、
> 扩展端点/字段与已知限制。API.md §3 未列出的 `size` / 组合 / 元素动画 / 母版 / 导入 / 打印等能力属于
> 向后兼容扩展，以本文为准。
> **Round 5（v0.15.0）** 起接入乐观并发（revision）：每个演示行带单调递增版本号，写请求可带
> `expectedRevision`，过期返回 409 而不是静默覆盖；详见 §3、§5、§6 与 §8。
> **Round 6** 新增母版 / 布局编辑、演讲者视图、强调/退出动画 + 三种页面切换、图片裁剪与蒙版
> （拆分为 8 个自包含模块，见 §2、§4、§6、§7 的 Round 6 小节）。
> **Batch 2（飞书对标）** 新增：32 种形状库（SVG / clip-path 渲染 + PPTX 原生映射）、
> 表格编辑 UI（画布内单元格编辑器 / 行列增删 / 列宽 / 对齐 / 底色）、图表类型补充
> （散点 / 雷达 / 组合图 + 标题/图例/数据标签/调色板/轴标题配置）、PPTX 母版导出
> （`defineSlideMaster` 每版式母版 + `masterName` 引用）。见 §2.12–§2.15 与 §7.1。
> **Batch 3（v0.18.0）** 新增：动画时间轴（按顺序重排 / 行内时长延迟 / 批量应用 / 清除）、
> 放映控制增强（B 黑屏、L 激光笔轨迹、计时与暂停、Esc 清理、演讲者视图状态同步）、
> 智能参考线（画布 / 元素吸附，蓝色画布线 + 红色元素线，拖动结束只保存一次）、
> 模板库扩充到 **18 套 / 6 个分类**。时间轴 / 放映 / 参考线均为前端能力 + 既有元素端点，
> **Agent 工具仍为 25 个**；工具 spec 预算上调为 **≤15,200** 字符（模板 id 枚举小幅增长）。
> **Batch 4（v0.19.0）** 新增：**PPTX 图表导入**（`ppt/charts/chart*.xml` → chart 元素，
> 含 series/categories/values/title/7 种类型与 combo 识别，无法解析降级占位矩形 + 中文警告）、
> **幻灯片分节**（`DeckContent.sections`、整稿 PATCH 严格校验、左侧按节分组/折叠/重命名/
> 拖拽分配/节内上移下移、HTML 导出按节分组、PPTX 忽略分节并告警）、
> **表格合并单元格**（`merges` 数据 + 边界/重叠校验、画布/缩略图/HTML 原生 colspan/rowspan、
> PPTX rowspan/colspan 往返、表格编辑器框选合并 + 属性面板简化控件）、
> **讲义 / 备注页打印增强**（每页 1/2/4/6 张讲义、可选备注、备注页版式 + 打印 CSS）。
> 分节 / 合并 / 打印均为数据与前端能力，**Agent 工具仍为 25 个**；工具 spec 预算上调为
> **≤16,400** 字符（元素 schema 新增表格 `merges` 字段，实测 13,526）。
> **Batch 5（v0.20.0）** 新增：**PPTX 动画 / 切换写入**（`pptx-post.ts`：零依赖 ZIP 读写 +
> OOXML 后处理，`<p:transition>` 六种切换、`<p:timing>` 11 种动画的 PowerPoint 原生时间树，
> 失败自动回退原文并写 warnings）、**PPTX 分节写入**（`p14:sectionLst` 写入
> `presentation.xml` 的 extLst，PowerPoint 中可见分节）、**演示录制**（前端
> `getDisplayMedia + MediaRecorder` 录屏，开始/暂停/停止 + 计时 + 下载带标题的 `.webm`，
> 纯前端不改变服务端数据）。**Agent 工具仍为 25 个**（动画/切换/分节导出走 `slides_export`，
> 录制纯前端）；工具 spec 预算上调为 **≤17,600** 字符（导出新增
> `includeAnimations` / `includeSections` 参数与说明，实测 **13,695**）。
> **Batch 6（v0.21.0）** 新增：**幻灯片 / 元素评论线程**（独立表
> `office_slide_comments`，slides 模块内幂等 CREATE、**不写 deck、不推进 revision**；
> 根评论 + 一级回复、解决状态属于线程、正文 ≤4000 字、单份演示 ≤300 条；删除页 /
> 元素 / 整稿移除内容时服务端级联清理）、**HTTP 4 个评论端点**
> （`GET/POST /comments`、`PATCH/DELETE /comments/:commentId`）、**Agent 工具
> `slides_comment`**（action list/create/reply/resolve/delete，工具 25 → **26**，spec 预算
> 17,600 → **18,800**，实测 **14,395**）、**前端评论抽屉 / 缩略图未解决角标 / 画布元素
> 评论标记（解决后变灰）/ 快捷发表**（见 §2.27、§6、§9）。
> **Batch 7（v0.22.0）** 新增：**PPTX 切换 / 元素动画 / 分节导入还原**——纯函数
> `parseTransitionXml`（6 种切换预设 + `spd`/`advClick`/`advTm`）、`parseTimingXml`
> （`<p:timing>` 时间树 → 11 种动画，含 `p:spTgt` 目标映射 / `autoRev` / delay-dur 重建）、
> `parseSectionsXml`（`p14:sectionLst` → `deck.sections`）；导入响应新增
> `stats {slides,transitions,animations,sections}`，`slides_import_pptx` 工具与前端导入提示
> 显示「切换 n 处 / 动画 n 个 / 分节 n 个」；导出 → 导入可往返还原切换 / 动画 / 分节
> （见 §2.28）。**Agent 工具仍为 26 个**（导入走既有 `slides_import_pptx`），spec 预算上调为
> **≤19,600** 字符（实测 **14,389**）。
> **Batch 8（v0.23.0）** 新增：**演示 AI 助手**（`server/apps/slides/ai.ts` +
> `POST /api/office/slides/:id/ai`：outline 主题/页数 → 结构化大纲 JSON（服务端容错解析）、
> notes 当前页 → 3–5 句演讲备注、designTips 元素摘要 → 3–6 条设计改进、summary 整稿页标题 →
> 摘要 + 三条建议；只读、不写 deck、不推进 revision；未配置模型 400 `ai_unavailable`、
> 畸形大纲 502 `ai_bad_output`；前端「✨ AI」面板可追加为新页面 / 填入备注 / 复制，见 §2.29）
> 与**录制摄像头画中画**（可选 `getUserMedia` 摄像头流 + canvas 合成圆形小窗 +
> `captureStream(30)` + 麦克风音频 → MediaRecorder WebM，四角 / 三档大小可切换，摄像头不可用
> 自动退回只录屏幕，见 §2.30）。**Agent 工具仍为 26 个**（AI 不暴露工具、录制是前端能力），
> 工具 spec 预算上调为 **≤20,600** 字符（实测 **14,389**）。
> **Batch 9（v0.24.0）** 新增：**演讲者多屏**（`presenter.ts` 纯函数
> `screensFromWindowScreen` / `normalizeAudienceScreens` / `chooseAudienceScreen` /
> `nextScreenIndex` / `audienceWindowFeatures` / `audienceScreenStatus`；检测
> `window.screen.isExtended`、`availLeft/availTop` 与 Window Management API 的
> `screenDetails`，演讲者控制台选择「观众窗口屏幕」（主屏/副屏/自动）`data-testid="slides-audience-screen"`
> 并用 `window.open` features + `moveTo/resizeTo` 定位、用户手势内 `requestFullscreen` 尽量全屏；
> `F` 切换观众窗口全屏、`M` 移到下一屏，popup 被拦截时退回同窗口演示者布局，Esc 退出关闭观众窗口
> 并清理，跨窗口页码/黑屏/激光/计时同步保持不变，见 §2.31）与**拖拽排序**
> （缩略图 HTML5 DnD 组内重排 / 跨节移入目标节、动画时间轴行拖拽且跨组拒绝、
> 行内高亮拖拽指示与失败回滚中文提示；纯函数 `reorderSlides` / `moveSlideToSection` /
> `dragSlideTo` / `reorderTimelineRows`，同节重排走既有 `POST /slides/reorder`、跨节移动走整稿
> PATCH，均带 `expectedRevision`，见 §2.32）。**Agent 工具仍为 26 个**（多屏与拖拽都是前端能力，
> 不新增端点 / 工具），工具 spec 预算上调为 **≤21,200** 字符（实测 **14,389**）。
> **Batch 10（v0.25.0）** 新增：**母版占位符内容继承**（`DeckContent.layouts[layout].placeholders`
> 保存 title/body/footer 的位置尺寸，坐标以 960×540 设计画布 px 存储、应用时按当前画布等比缩放；
> `DEFAULT_LAYOUT_PLACEHOLDERS` 为 8 个版式内置默认占位符；新建页 / 切换版式自动创建或更新
> 带 `placeholder` 标记的 title/body 文本元素，**切换版式保留内容**、编辑占位符文本时重新继承
> 布局 titleStyle/bodyStyle（用户显式改样式后移除标记解除继承，删除占位符不自动重建）；
> PPTX 导出把占位符元素映射到母版 title/body 占位符形状（`<p:ph>`），导入识别 `p:ph` 还原标记，
> 见 §2.33）与**元素超链接 / 动作**（`SlideElement.link`：`{kind:"slide", slideId}` 或
> `{kind:"url", url}`，url 仅 http(s)；每页 ≤20 / 全稿 ≤200；属性面板「链接」区、画布 🔗 角标、
> 放映点击跳页 / `window.open`、HTML 导出 `<a>` 页锚点、PPTX 文本/形状/图片写
> `hyperlink`（跳页为 `ppaction://hlinksldjump`，表格/图表/组合给 warning），导入解析
> `a:hlinkClick` 往返，见 §2.34）。**Agent 工具仍为 26 个**（链接走既有 `slides_update_element` /
> `slides_add_elements`，占位符走 `slides_update_layout` / 新建切换页），工具 spec 预算上调为
> **≤22,400** 字符（实测 **15,541**）。
> **Batch 11（v0.26.0）** 新增：**隐藏幻灯片**（`Slide.hidden`；单页眼睛按钮与 Ctrl/Shift
> 多选缩略图批量隐藏 / 显示、`slide-hidden-badge` 斜纹眼睛角标、「显示全部隐藏页」；
> 放映**进入时过滤**隐藏页、演讲者视图下一页与页码 / 进度按可见页计算；打印 / 讲义 /
> 备注页跳过隐藏页；HTML 导出默认跳过（`includeHidden` 包含并标记 `data-hidden`）；
> PPTX 导出后处理写 `<p:sld show="0">`，导入识别 `show="0"` 还原 `hidden`，见 §2.35）、
> **分节拖拽排序**（左侧分节列表 `⋮⋮` 手柄拖拽重排 `deck.sections` 数组顺序，整稿 PATCH
> 严格校验 + `expectedRevision`，失败回滚并中文提示；折叠 / 重命名保留，见 §2.36）与
> **母版页脚占位符**（布局新增 `footerText` + `placeholders.footer`，新建该版式页面自动创建
> `placeholder:"footer"` 文本元素（默认页脚框 `DEFAULT_FOOTER_PLACEHOLDER`）；Web 画布 /
> HTML 按普通文本渲染、PPTX 导出按普通文本框 + 中文 warning（pptxgenjs 无 ftr 占位符）、
> 导入识别 `<p:ph type="ftr">`，布局面板可编辑页脚文本与页脚占位符位置，见 §2.37；
> 导出 `/export?format=html&includeHidden=1`，见 §3）。**Agent 工具仍为 26 个**
> （隐藏走 `slides_update_slide {hidden}`、HTML 导出走 `slides_export {includeHidden}`、
> 页脚走 `slides_update_layout {footerText}`，不新增工具），工具 spec 预算上调为
> **≤23,600** 字符（实测 **15,733**）。
> **Batch 12（v0.27.0）** 新增：**自动放映**（Kiosk / auto-play：deck 级
> `DeckContent.autoPlay {enabledByDefault, intervalSec, loop}`；放映 HUD 按钮 + `A` 键开关，
> 每页停留 `3/5/10/20` 秒或自定义 1–120、循环播放 / 仅播一次；计时按页自动翻页（进入放映前已
> 过滤隐藏页）、手动翻页或空格暂停自动计时、HUD 显示进度条；最后一页按循环回首页或停止；
> 演讲者视图同步开关 / 秒数 / 循环 / 暂停 / 进度；放映时的临时调整**不写库**，
> 默认值在编辑器「放映与页码」面板设置；状态机纯函数 `autoPlayState` / `nextAutoPlayIndex` /
> `autoPlayIntervalOptions` / `formatAutoPlayProgress` 可单测，见 §2.38）与
> **幻灯片编号**（deck 级 `showSlideNumbers` 默认 false + `slideNumberStart` 起始编号 1–999；
> 放映 / 打印 / 讲义 / HTML 导出 / 编辑器画布可选显示右下角页码
> `data-testid="slide-number"`；布局 `footerText` 支持 `{page}` 变量，放映 / 打印 / HTML / PPTX
> 导出时替换成当前页码；属性面板「放映与页码」开关；PPTX 导出用普通文本写页码 + 中文 warning、
> 导入忽略 `<p:ph type="sldNum">` 并告警，见 §2.39）。**Agent 工具仍为 26 个**
> （自动放映与编号都是 deck 级字段，走既有整稿 PATCH；`slides_get_deck` 输出摘要、
> `slides_update_layout.footerText` 文档补 `{page}`），工具 spec 预算上调为
> **≤24,400** 字符（实测 **15,754**）。
> **Batch 13（v0.28.0）** 新增：**幻灯片 / 元素评论图片附件**（评论表新增可空 JSON 列
> `attachments_json`，模块内 PRAGMA 检查 + 幂等 `ALTER TABLE ADD COLUMN` 迁移；附件
> `{url,mime,size,name}`：单条评论 ≤**4 张**、单张 ≤**5MB**、仅 png / jpeg / webp / gif，
> URL 只允许本应用上传地址 `/api/office/files/…`（data URL 先落盘再规范化成本地 URL）；
> 创建评论与回复都支持；评论抽屉「🖼 图片」按钮多选上传（复用 `POST /api/office/uploads`）
> → 缩略图预览 / 删除，列表缩略图点击打开大图预览层（`slide-comment-image-viewer`，
> Esc / 点击遮罩关闭），旧评论为 NULL 完全兼容，见 §2.40）与
> **元素锁定**（`SlideElement.locked?: boolean`，旧 deck 兼容；锁定后画布不可拖动 / 缩放 /
> 旋转 / 双击编辑 / 删除，属性面板修改项禁用（可解锁），画布显示 🔒 角标
> `slide-lock-badge`；层叠 / 对齐 / 分布 / 方向键 / 删除等批量操作跳过锁定元素并提示跳过数量；
> 复制页 / 复制元素 / 复制整稿保留锁定；**放映 / 打印 / HTML / PPTX 导出不受影响**（锁定仅
> 编辑保护）；属性面板「锁定 / 解锁」`slide-lock-toggle`、快捷键 `L`、多选批量锁定；服务端
> 元素 PATCH 支持 locked 布尔校验，锁定元素的内容修改 / 删除返回 403 `element_locked`，
> 见 §2.41）。**Agent 工具仍为 26 个**（`slides_comment` 新增 `attachments` 参数、
> `slides_update_element` 新增 `locked` 参数），工具 spec 预算保持
> **≤24,400** 字符（实测 **15,966**）。

> **Batch 14（v0.29.0）** 新增：**动画「同时 / 之后」编排**（`ElementAnimation.startMode`：
> 缺省 `after` 保持旧语义 = 上一动画结束 + `delayMs`；`with` = 与上一动画**同时开始**
> 即上一动画开始 + `delayMs`，支持同组内重叠播放；服务端统一纯函数
> `animationPlaybackPlan` 输出每项绝对开始时间，HTML 导出 `animation-delay`、PPTX
> `<p:timing>` 的 `p:cond delay` 都按最终绝对时间写入，PPTX 导入按绝对时间识别并还原
> `with`；时间轴面板每行新增「之后 / 同时」切换（`slide-timeline-start-mode`），切换后
> 行开始时间重排走既有 800ms 整稿 PATCH + `expectedRevision`）与**录制剪辑**（录制停止后
> 进入 `trim` 态：`<video>` 预览可播放 / 暂停、起止滑杆 0.1s 步进且最少保留 0.5s、当前
> 选区时长显示、重置；确认后用 canvas 逐帧回放 + `canvas.captureStream(30)` +
> `MediaRecorder` 重新编码为裁剪后的 WebM 下载，纯前端不依赖服务端；取消 / 无能力时回退
> 下载原始录制）。工具仍为 26 个（`slides_set_animation` 的 animation schema 新增
> `startMode` 字段），工具 spec 预算 24,400 → **25,200** 字符（实测 **16,048**），
> 见 §2.42 / §2.43 / §8.13。

> **Batch 15（v0.30.0）** 新增：**自定义版式**（`DeckContent.customLayouts`：8 个内置版式之外
> 最多 **20** 个自定义版式，key 形如 `custom:<slug>`、`base` 必须是内置版式、名称 ≤40 字；
> `POST /api/office/slides/:id/layouts {key?,name,base}` 从 base **克隆样式 / 占位符 / 页脚文本**，
> `DELETE /api/office/slides/:id/layouts/:key` 删除自定义版式（内置版式仍是「重置母版样式」且
> **不可删除**；使用该版式的页面一次事务内**回退 base 版式**并保留内容），PATCH 布局端点支持
> `custom:<slug>`（只能改 `titleStyle/bodyStyle/placeholders/footerText`，背景 / 强调色跟随
> base）；`Slide.layout` 可为自定义 key，新建 / 切换版式按 base 生成占位符 + 自定义样式；
> 布局面板有自定义版式列表（名称 / 基于版式 / 使用页数）、「从当前版式复制」新建、使用中删除
> 二次确认；PPTX 导出把自定义版式映射回 base 版式并返回中文 warning，导入仍是 base 版式；
> 整稿 PATCH 对 `customLayouts` 做严格校验（非法 400 `bad_custom_layouts`））与**备注视图增强**
> （演讲者控制台：计时器「重置」+ 开始 / 暂停继续按钮状态、备注字号小 / 中 / 大
> `data-testid="slides-notes-font"`、换页时备注滚动同步当前页、备注可折叠；打印备注页支持
> `notesFontSize: "small"|"medium"|"large"`（默认 `medium`）打印参数，纯前端打印选项 +
> `validatePrintOptions` 校验，不写库）。工具 26 → **27**（新增 `slides_manage_layout`：
> list / create / delete），spec 预算 25,200 → **26,000** 字符（27 个工具实测 **16,522**），测试 125 → **132**，
> 见 §2.44 / §2.45 / §8.14。

> **Batch 16（v0.31.0）** 新增：**打印主题**（打印参数 `theme?: "color" | "gray" | "dark"`，
> 默认 `color`；非法值回退 `color`。前端 `print.ts` + 服务端 `server/apps/slides/print.ts` 的
> `validatePrintOptions` 同一套枚举与回退语义；编辑器顶栏 `data-testid="slides-print-theme"`
> 下拉、打印层根节点 `data-print-theme` + `slides-print-theme-*`；`slides.css` 的 `@media print`
> 对灰度主题做 `filter: grayscale(1)` + 白底、去掉背景色强调，对深色主题使用深色纸面 +
> 高对比文字且**不给幻灯片画布加滤镜 / 反相**（元素颜色保持可读）；HTML 导出支持
> `?format=html&printTheme=…` 与 `slides_export.printTheme`，非法值回退并以
> `x-office-print-theme` 响应头回传规范化主题）与**放映 / 演讲者视图无障碍**
> （`a11y.ts` 纯函数：`focusTrapIndex` 焦点陷阱 / Tab 循环、`elementAriaLabel` 元素标签、
> `elementFocusOrder` / `nextElementFocusId` 元素 Tab 顺序、`pageLiveText` /
> `presentationLiveText` aria-live 播报文本；放映 HUD 增加 `role="toolbar"`、按钮
> `aria-pressed`、Tab 焦点陷阱限制在 HUD 控件内、live region（`slides-present-live` /
> `slides-presenter-live`）、`:focus-visible` 可见焦点；Esc / 关闭后焦点还给放映入口；
> **快捷键总览弹层**（`?` 打开，`data-testid="slides-shortcuts-overlay"`，放映 + 编辑快捷键
> 合并清单、Esc 关闭、焦点陷阱与焦点归还；顶栏 / 放映 HUD 另有
> `slides-shortcuts-toggle` / `slides-present-shortcuts` 入口）；画布元素补 `role="button"`、
> `tabIndex`、`aria-label` 与 Tab 在元素间循环聚焦）。工具仍为 **27 个**
> （`slides_export` 新增 `printTheme` 参数），工具 spec 预算 26,000 → **26,600** 字符
> （27 个工具实测 **16,619**），**修订 132 → 139 个测试**（139/139 全绿），
> 见 §2.46 / §2.47 / §8.15。

## 1. 能力总览

| 能力 | 说明 |
|---|---|
| 演示管理 | 新建（**Batch 3：18 套内置模板 / 6 个分类** / 逐页定义 / 空白）、列表、搜索、收藏、文件夹、回收站、恢复、复制、彻底删除 |
| 画布尺寸 | 16:9（960×540）、4:3（960×720）、16:10（960×600）三档预设 + 自定义宽高（宽 480–1920、高 360–1200、宽高比 0.8–2.4）；版式引擎按画布尺寸等比自适应，PPTX / HTML / 画布 / 放映 / 缩略图全部使用实际尺寸 |
| 幻灯片 | 8 种版式（封面 / 标题和内容 / 章节 / 双栏 / 空白 / 引用 / 图文 / 对比）、新增、复制、删除、排序、背景、切换效果、演讲者备注；**（Round 6）** 切换版式时继承该版式的母版默认样式；**（Batch 4）** 分节：左侧缩略图按节分组（可折叠 / 重命名 / 拖拽分配 / 节内上移下移 / 删除节释放页），数据存 `sections` 并随整稿 PATCH 校验（见 §2.20）；**（Batch 5）** 分节会写入 PPTX `p14:sectionLst`（PowerPoint 中可见，见 §2.25）；**（Batch 7）** PPTX 导入会反向还原分节（见 §2.28）；**（Batch 10）** 新建 / 切换版式按母版占位符创建或更新 title/body 占位符元素，切换保留内容（见 §2.33）；**（Batch 11）** 新增**隐藏幻灯片**（`hidden`，放映 / 打印 / HTML 导出跳过，见 §2.35）与**分节拖拽排序**（⋮⋮ 手柄重排 `deck.sections`，整稿 PATCH + revision，见 §2.36） |
| **隐藏幻灯片** | **（Batch 11）** `Slide.hidden?: boolean`（旧 deck 兼容）；缩略图眼睛按钮单页切换、Ctrl/Shift+点击多选后批量隐藏 / 显示、「显示全部隐藏页」（`slides-show-all-hidden`）；隐藏页缩略图显示斜纹 + 眼睛角标（`slide-hidden-badge`）；**放映进入时过滤隐藏页**（页码 / 进度 / 演讲者视图下一页按可见页计算）、打印 / 讲义 / 备注页跳过、HTML 导出默认跳过（`includeHidden` 包含并标记 `data-hidden`）、PPTX 导出写 `<p:sld show="0">` 且导入识别，见 §2.35 |
| **母版 / 布局编辑** | **（Round 6）** 每个内置版式可配置默认背景（纯色/渐变/图片）、标题/正文文字样式（字号/颜色/加粗/对齐/行高）、强调色；新建页继承默认样式、切换版式继承新样式、页面 / 元素显式属性优先；支持「应用到本页 / 同版式页 / 全部」把样式物化；PPTX / HTML 导出把布局背景写入每页 |
| **自定义版式** | **（Batch 15）** `DeckContent.customLayouts`：从 8 个内置版式之一（base）克隆样式 / 占位符 / 页脚文本，最多 20 个，key `custom:<slug>`、名称 ≤40 字；`POST /:id/layouts` 创建、`DELETE /:id/layouts/:key` 删除（内置版式不可删，使用页回退 base 并保留内容）、PATCH 布局端点支持自定义 key（背景 / 强调色跟随 base）；`Slide.layout` 可为自定义 key；布局面板自定义版式列表 / 从当前版式复制 / 使用中删除二次确认；PPTX 导出映射 base 版式 + warning（见 §2.44） |
| **母版占位符内容继承** | **（Batch 10）** `DeckContent.layouts[layout].placeholders` 保存 `title/body/footer` 占位符的 `{x,y,w,h,textStyle?}`（960×540 设计画布 px，按当前画布等比缩放），8 个版式均有内置默认占位符；新建页 / 切换版式自动创建带 `placeholder` 标记的 title/body 文本元素并继承布局位置与样式；编辑占位符文本保持布局样式、显式改样式后解除继承；删除占位符元素不会自动重建；布局面板可编辑 title/body 占位符开关与 x/y/w/h（见 §2.33）；**（Batch 11）** 布局新增 `footerText` + `placeholders.footer`：新建该版式页面自动创建 `placeholder:"footer"` 页脚文本元素（默认页脚框 `DEFAULT_FOOTER_PLACEHOLDER`），布局面板可编辑页脚文本与页脚位置，PPTX 导出按普通文本框 + warning、导入识别 `<p:ph type="ftr">`（见 §2.37） |
| 元素 | 文本（paragraphs → runs 富文本）、图片（http(s) / data:image；**（Round 6）** 四边裁剪 + 矩形/圆角/圆形蒙版）、形状（**（Batch 2）** 32 种：基础/星形/箭头/流程图，见 §2.12）、表格（**（Batch 2）** 行列/列宽/表头/对齐/底色 + 画布内编辑器，**（Batch 4）** 合并单元格，见 §2.13 / §2.21）、图表（**（Batch 2）** 柱/折线/饼/面积/散点/雷达/组合，见 §2.14）；x/y/w/h/rotation/z 几何与层级；**（Batch 10）** 元素级超链接 / 动作（见 §2.34） |
| **元素超链接 / 动作** | **（Batch 10）** `SlideElement.link` 支持 `{kind:"slide", slideId}` 跳转到同稿某页与 `{kind:"url", url}` 打开 http(s) 网址；上限每页 ≤20 / 全稿 ≤200；属性面板「链接」区（无 / 跳转到某页 / 打开网址，`data-testid="slide-link"`）、画布元素 🔗 角标（`slide-link-badge`）、放映时点击元素跳页或 `window.open`（stopPropagation，不影响键盘翻页）、HTML 导出 `<a>`（页锚点 / URL）、PPTX 文本/形状/图片原生 hyperlink 往返；表格/图表/组合导出时给 warning（见 §2.34） |
| 元素组合 | 多选元素 → 组合成一个整体（组内子元素保留绝对坐标），可整体拖拽 / 缩放 / 旋转 / 删除；取消组合把子元素还原为独立元素；最多 3 层嵌套、每层 100 个子元素；删除组合级联删除子元素；**PPTX 导出时组合整体旋转保真**（子元素坐标绕组合中心旋转并叠加旋转角） |
| **元素动画** | **（Round 6）** 进入 `fade/slideIn/zoomIn/flyIn`、强调 `pulse/grow/turn/color`、退出 `exitFade/exitSlide/exitZoom` 三组；放映按「进入 → 强调 → 退出」顺序播放（组内 order、delay/duration 可调）；**（Batch 14）** `startMode:"after"｜"with"`（之后 / 同时）编排：with = 与上一动画同时开始（上一项开始 + delay，可重叠），时间轴面板每行「之后 / 同时」切换、HTML / PPTX 按绝对开始时间导出、PPTX 导入还原（见 §2.42）；HTML 导出为各类动画生成 CSS keyframes；组合只对整个组合生效，组内子元素不单独动画；**（Batch 3）** 编辑器新增动画时间轴面板（顺序 / 分组 / 时长 / 延迟 / 重排 / 批量应用 / 清除，见 §2.16）；**（Batch 5）** PPTX 导出把动画写成 PowerPoint 原生 `<p:timing>` 时间树（见 §2.24）；**（Batch 7）** PPTX 导入会从 `<p:timing>` 反向还原动画（见 §2.28）；**（Batch 9）** 动画时间轴支持整行拖拽重排（只在同分组内），跨组落点标红拒绝（见 §2.32） |
| **放映控制** | **（Batch 3）** 放映模式（含演讲者视图）新增：`B` 黑屏遮罩、`L` 激光笔（鼠标移动的红色圆点轨迹、自动淡出）、角落累计计时（`T` 显示/隐藏）、`S` 暂停/继续计时；`Esc` 退出并清理全部状态；黑屏 / 激光 / 计时状态通过 `state` 消息同步到演讲者控制台与独立观众窗口（见 §2.17）；**（Batch 12）** `A` 键 / HUD 按钮开关**自动放映**，见下表与 §2.38 |
| **自动放映（Kiosk）** | **（Batch 12）** deck 级 `autoPlay {enabledByDefault, intervalSec, loop}`（旧 deck 兼容）；放映 HUD（`slides-present-autoplay`）可开关（`A`）、选每页停留 `3/5/10/20` 秒或自定义 1–120（`slides-present-autoplay-interval` / `-custom`）、切换循环 / 仅播一次（`-loop`）、显示进度条（`-progress` / `-progress-text`）；计时器按页自动翻页（跳过隐藏页；最后一页循环回首页或停止）；手动翻页 / 空格 / 观众窗口翻页会暂停自动计时；演讲者控制台同步状态（`slides-presenter-autoplay`）；放映时临时调整不写库，默认值在属性面板「放映与页码」区设置（`slides-autoplay-*`），走既有整稿 PATCH。纯函数 `autoPlayState` / `nextAutoPlayIndex` / `autoPlayIntervalOptions` / `formatAutoPlayProgress` 见 §2.38 |
| **幻灯片编号** | **（Batch 12）** deck 级 `showSlideNumbers`（默认 false）+ `slideNumberStart`（1–999，默认 1）；放映 / 打印 / 讲义 / HTML 导出 / 编辑器画布可选显示右下角页码（`data-testid="slide-number"`，页码按实际输出页序连续）；布局 `footerText` 中的 `{page}` 在放映 / 打印 / HTML / PPTX 导出时替换为当前页码；属性面板「放映与页码」区（`slides-number-toggle` / `slides-number-start`）；PPTX 导出用普通文本写每页页码并给中文 warning（不是自动域），导入忽略 `<p:ph type="sldNum">` 并告警，见 §2.39 |
| **演示录制** | **（Batch 5）** 编辑器顶栏「⏺ 录制」（`slides-record`）与放映 HUD 入口：`navigator.mediaDevices.getDisplayMedia` + `MediaRecorder` 录制屏幕/窗口，开始 / 暂停 / 继续 / 停止，提示条实时计时（`slides-record-banner`），停止后进入**剪辑**态并下载带演示标题的 `.webm`；权限被拒 / 环境不支持给中文提示（Electron 与浏览器差异说明）；**（Batch 8）** 可选**摄像头画中画**：开关（`slides-record-camera-toggle`）+ 四角 / 三档大小，录制时用 canvas 把摄像头圆形小窗合成到画面角落（`captureStream(30)` + 麦克风音频 → WebM），摄像头不可用自动退回只录屏幕；**（Batch 14）** 停止后**录制剪辑**：`<video>` 预览、起止滑杆（0.1s 步进、最少 0.5s）、选区时长、重置，确认后用 canvas 逐帧回放 + `captureStream` + `MediaRecorder` 重新编码裁剪后的 WebM 下载，取消 / 无能力回退下载原始录制（见 §2.43）；纯前端能力，不改变服务端数据、不新增工具（见 §2.26 / §2.30） |
| **演示 AI 助手** | **（Batch 8）** 编辑器顶栏「✨ AI」（`slides-ai-toggle`）打开面板（`slides-ai`）：**生成大纲**（主题 / 页数 → 结构化预览，可「追加为新页面」逐页调用现有新增页面端点）、**演讲备注**（当前页 → 「填入当前页备注」）、**设计建议 / 整稿摘要**（只展示 / 复制）；请求只读 `POST /:id/ai`，**不写 deck、不推进 revision**；未配置模型 / 非法动作 / 畸形大纲给中文提示（见 §2.29） |
| **评论线程** | **（Batch 6）** 幻灯片 / 元素评论：顶栏「💬 评论」（`slides-comments-toggle`）打开右侧抽屉（`slides-comments-panel`），按页分组显示作者 / 时间 / 正文 / 回复 / 解决状态，可发表、回复、解决 / 重新打开、删除（删根评论级联回复）；点击线程跳转到对应页并选中元素；当前页 / 选中元素快捷发表（`slides-comment-add`）；缩略图右上角未解决数角标（`slides-comment-badge`）；画布中带评论的元素显示标记（`slide-comment-marker`，线程全部解决后变灰）；评论存独立表 `office_slide_comments`，**不写 deck、不推进 revision**，删除页 / 元素 / 整稿移除内容时服务端级联清理（见 §2.27）；**（Batch 13）** 评论 / 回复支持图片附件（≤4 张、单张 ≤5MB），见下行与 §2.40 |
| **评论图片附件** | **（Batch 13）** 评论表新增可空 JSON 列 `attachments_json`（`ensureSlideCommentSchema` 内 PRAGMA + 幂等 `ALTER TABLE`，旧评论 NULL 兼容）；附件 `{url,mime,size,name}`：单条 ≤4 张、单张 ≤5MB、仅 png/jpeg/webp/gif，URL 只接受 `/api/office/files/…`（data URL 先落盘）；创建评论 / 回复都支持；抽屉输入区「🖼 图片」按钮（`slide-comment-attach`）多选上传（复用 `POST /api/office/uploads`）→ 缩略图预览（`slide-comment-attach-preview`）/ 删除（`slide-comment-attach-remove`），列表缩略图（`slide-comment-attachment`）点击打开大图预览层（`slide-comment-image-viewer`，Esc / 点击遮罩关闭）；上传中 / 失败中文提示；`slides_comment` 工具新增 `attachments`；**不写 deck、不推进 revision**，见 §2.40 |
| **元素锁定** | **（Batch 13）** `SlideElement.locked?: boolean`（旧 deck 兼容；只有显式 true 算锁定）；锁定后画布不可拖动 / 缩放 / 旋转 / 双击编辑，删除、方向键微调、对齐 / 分布 / 层叠 / 组合等批量操作**跳过锁定元素并提示跳过数量**；属性面板修改项禁用、只保留「锁定 / 解锁」按钮（`slide-lock-toggle`）与状态（`slide-lock-state`），快捷键 `L` 切换、多选批量锁定；画布显示 🔒 角标（`slide-lock-badge`），选中框无缩放手柄（`slide-lock-selection-hint`）；复制页 / 复制元素 / 复制整稿保留锁定；**放映 / 打印 / HTML / PPTX 导出不受影响**（锁定仅编辑保护）；服务端元素 PATCH 支持 `locked` 布尔校验（非法 400 `bad_locked`），锁定元素的内容修改 / 删除返回 403 `element_locked`（整稿 PATCH 保存链路不拦截），`slides_update_element` 工具支持 `locked`，见 §2.41 |
| 主题 | 晴空 / 墨黑 / 商务蓝 / 暖橙 / 森林 / 极简，7 个字段齐全，可传主题对象完全自定义 |
| 编辑体验 | 缩略图、按画布尺寸等比缩放、点击选中、拖拽、8 向缩放、旋转、Shift 多选、对齐/分布/层级、键盘微调、复制粘贴、撤销重做、原位富文本编辑、网格、`Ctrl+G` 组合 / `Ctrl+Shift+G` 取消组合；**（Batch 3）** 智能参考线与吸附（画布蓝线 / 元素红线，阈值 6px），拖动过程只改本地、**拖动结束只保存一次**（见 §2.18）；**（Batch 9）** 左侧缩略图支持拖拽重排（同节内重排 / 跨节移入目标节，带落点指示与失败回滚，见 §2.32）；**（Batch 16）** 画布元素补 `role="button"` / `tabIndex` / `aria-label`（`elementAriaLabel`：类型 + 文本摘要 + 锁定状态），Tab / Shift+Tab 按 z 轴在元素间循环聚焦、Enter / 空格选中、Esc 退出元素循环；`:focus-visible` 描边可见（见 §2.47） |
| 切换动画 | 每页可设 `none / fade / slide / zoom` 并持久化；**（Round 6）** 新增 `push / wipe / cover`；HTML 导出用 CSS + IntersectionObserver 真实播放全部六种切换效果；**（Batch 5）** PPTX 导出写入 `<p:transition>`（fade/slide→cover/zoom/push/wipe/cover，`spd="med"` + `advClick="1"`，见 §2.24 / §7.2）；**（Batch 7）** PPTX 导入按反向映射还原切换（见 §2.28） |
| **备注 / 演讲者视图** | 每页演讲者备注；PPTX 写入 notes slide；HTML 导出提供「备注视图」开关并参与打印；**（Round 6）** 放映时按 `P` 打开演讲者视图：当前页备注、计时器（开始/暂停/重置）、下一页预览、进度（第 X / N 页）；优先 `window.open` 独立观众窗口（全屏只显示幻灯片），被拦截时退化为同窗口演示者布局；两个窗口用 BroadcastChannel / postMessage 同步页码，退出联动；**（Batch 9）** 检测多屏（`screen.isExtended` / `availLeft` / `screenDetails`），控制台可选择观众窗口屏幕（主屏/副屏/自动），`window.open` features + `moveTo` 定位并尽量全屏，`F` 切换全屏、`M` 移到下一屏（见 §2.31）；**（Batch 11）** 放映 / 演讲者视图使用过滤后的可见页 deck：隐藏页整体跳过，下一页 / 进度都按可见页计算（见 §2.35）；**（Batch 15）** 演讲者控制台计时器重置 + 开始 / 暂停继续按钮状态、备注字号小 / 中 / 大（`slides-notes-font`）、换页备注滚动同步、备注可折叠；打印备注页支持字号选项 `notesFontSize`（见 §2.45）；**（Batch 16）** **放映 / 演讲者视图无障碍**：HUD `role="toolbar"` + 按钮 `aria-pressed`、Tab 焦点陷阱限制在 HUD 控件内、live region（`slides-present-live` / `slides-presenter-live`，aria-live="polite"）播报当前页与自动放映状态；Esc / 关闭后焦点还给放映入口；`?` 快捷键总览弹层（`slides-shortcuts-overlay`，放映 + 编辑快捷键合并清单，Esc 关闭、焦点陷阱与归还）；`:focus-visible` 可见焦点（见 §2.47） |
| PPTX 导入 | **（Round 3）** 手写最小 ZIP 读取器 + OOXML 解析（零新增依赖）：画布尺寸、文本 runs（粗/斜/下划线/字号/颜色）、形状、图片（data URL）、背景色、演讲者备注；**（Batch 2）** 表格（`a:tbl` 行/表头/列宽）、32 种形状 prst 映射、slideLayout/slideMaster 继承背景也会还原；**（Batch 4）** 图表（`ppt/charts/chart*.xml` 的 series/categories/values/title/chartType，见 §2.22）与表格合并单元格（`gridSpan` / `rowSpan` / `hMerge` / `vMerge`，见 §2.21）；**（Batch 7）页面切换（`<p:transition>`）、元素动画（`<p:timing>` 时间树，11 种类型 / 时长 / 延迟 / 方向 / 顺序）与 PowerPoint 分节（`p14:sectionLst`）也会真实还原**（见 §2.28），并返回 `stats` 统计；**（Batch 10）** `p:ph` → 元素 `placeholder` 标记、`a:hlinkClick` → 元素 `link`（URL 关系 / `ppaction://hlinksldjump` 经 rId→页序映射，见 §2.33 / §2.34）；SmartArt / OLE / 渐变填充（降级纯色）等仍跳过或降级并返回 `warnings`；单文件 ≤15MB、≤60 页、每页 ≤100 元素、单图 ≤1.5MB、图片总量 ≤8MB |
| 打印 / 讲义 | **（Round 3）** 编辑器顶栏「打印」按钮：每页幻灯片一张纸、按画布尺寸等比缩放到 A4 横向可打印区域，可选附演讲者备注小字（默认显示）；**（Batch 4）** 顶栏打印模式下拉：每页一张 / 讲义（每页 1/2/4/6 张，可选含备注）/ 备注页（每页一张 + 备注全文），打印 CSS 支持网格与备注页版式（见 §2.23）；**（Batch 11）** 打印 / 讲义 / 备注页只输出**可见页**（`printableSlides` 过滤隐藏页，页码按可见页重算），打印层顶部提示已跳过的隐藏页数（见 §2.35）；浏览器打印对话框里「另存为 PDF」即可导出 PDF；**（Batch 16）** 打印主题 `theme`：彩色（默认）/ 灰度 / 深色（`data-testid="slides-print-theme"`，非法回退 color），打印层根节点 `data-print-theme` + `slides-print-theme-*`；灰度 = `filter: grayscale(1)` + 白底去掉背景色强调，深色 = 深色纸面 + 高对比文字且幻灯片画布不加滤镜/反相（元素颜色保持可读）；HTML 导出 `printTheme` 参数 / `slides_export.printTheme` 与 `x-office-print-theme` 响应头（见 §2.46） |
| 导出 | PPTX（pptxgenjs 真实对象：文本/形状/图片/表格/图表/备注/主题色/背景，画布尺寸=实际尺寸，组合展开为独立元素且保留组合整体旋转，**布局背景写入每页、图片裁剪写入 `<a:srcRect>`、圆形蒙版用椭圆近似**；**（Batch 2）** 每个被使用的版式 `defineSlideMaster` 母版 + 幻灯片 `masterName` 引用，见 §7.1；**（Batch 4）** 表格合并用 `rowspan/colspan`、图表导入可往返；**（Batch 5）** 页面切换写 `<p:transition>`、元素动画写 `<p:timing>`、分节写 `p14:sectionLst`（失败自动回退并返回 warnings；`includeAnimations` / `includeSections` 可关闭），见 §2.24 / §2.25 / §7.2；**（Batch 10）** 占位符元素写 `<p:ph type="title|body">`、元素链接写 `hyperlink`（跳页 `ppaction://hlinksldjump` / URL 外部关系），见 §2.33 / §2.34 / §7.1；**（Batch 11）** 隐藏页写 `<p:sld show="0">`（见 §2.35）、页脚占位符按普通文本框导出 + warning（见 §2.37））、HTML（自包含单文件：响应式等比缩放 + 切换动画 + **元素动画时间轴（进入/强调/退出）** + **布局背景** + **图片裁剪/蒙版 CSS** + **（Batch 2）32 种形状 SVG/clip-path + 7 种图表 SVG** + **（Batch 4）按分节分组 + 表格 colspan/rowspan** + **（Batch 10）占位符文本仍按元素渲染、链接元素包 `<a>` 页锚点 / URL** + **（Batch 11）默认跳过隐藏页，`includeHidden` 包含并标记 `data-hidden`** + 备注视图 + 打印，前端脚本零外部依赖） |
| **乐观并发** | **（Round 5）** `office_slides.revision`（DB v2）：所有写操作在同一 SQLite 事务内校验可选 `expectedRevision` → 写内容 → `revision+1`；写响应顶层与 item 都带新 `revision`，过期返回 409 `revision_conflict`；编辑器自动保存/结构性写操作都带 expected，冲突时自动重新加载并提示（见 §5、§6） |
| Agent | 插件 `office_slides`，**27 个** `slides_*` 工具全部带 JSON Schema、中文说明与 risk；Round 4 新增 `slides_set_animation`；Round 5 18 个写工具新增可选 `expectedRevision`；**Round 6** 新增 `slides_update_layout`（母版样式，支持 reset），动画类型枚举扩展到 11 种，读工具输出「版本 N」；**Batch 4** 元素 schema 新增 `merges`（表格合并），图表导入走既有 `slides_import_pptx`，分节 / 打印为数据与前端能力（`slides_get_deck` 额外输出分节摘要）；**Batch 5** 动画/切换/分节导出都走 `slides_export`（新增 `includeAnimations` / `includeSections` 开关），录屏是前端能力；**Batch 6** 新增 `slides_comment`（评论 list/create/reply/resolve/delete，评论是独立表、不参与 revision，因此**不接受 expectedRevision**），工具数 **26**；**Batch 7** 导入的切换 / 动画 / 分节还原走既有 `slides_import_pptx`（返回 `stats` 与 warnings），工具数仍为 26；**Batch 8** 演示 AI 助手与录制摄像头画中画都是编辑器前端能力（AI 走只读 HTTP 端点、录制纯前端），**工具数仍为 26**；**Batch 9** 演讲者多屏与拖拽排序都是前端能力（不新增端点 / 工具），spec 预算 **≤21,200**；**Batch 10** 占位符位置走 `slides_update_layout.placeholders`、元素链接走 `slides_update_element.patch.link` / `slides_add_elements.link`（元素 schema 扩展），`slides_get_deck` 输出占位符与 🔗 链接摘要，工具数仍为 **26**，spec 预算 **≤22,400**；**Batch 11** 隐藏页走 `slides_update_slide {hidden}`、HTML 导出 `includeHidden` 走 `slides_export`、母版页脚走 `slides_update_layout {footerText}`，`slides_get_deck` 输出「隐藏页（N 页）」摘要与〔页脚占位符〕标记，工具数保持 **26**，spec 预算 **≤23,600**（实测 15,733）；**Batch 12** 自动放映（`DeckContent.autoPlay`）与幻灯片编号（`showSlideNumbers` / `slideNumberStart`）走既有整稿 PATCH（无专用工具），`slides_get_deck` 新增「页码 / 自动放映」摘要、`slides_update_layout.footerText` 说明补 `{page}`，工具数保持 **26**，spec 预算 **≤24,400**（实测 15,754）；**Batch 13** 评论图片附件走 `slides_comment {attachments}`、元素锁定走 `slides_update_element {locked}`（均为既有工具参数扩展，工具数仍 **26**），spec 预算保持 **≤24,400**（实测 15,966）；**Batch 14** 动画「同时 / 之后」走 `slides_set_animation {animation.startMode}`（工具数仍 **26**），spec 预算 **≤25,200**（实测 16,048）；**Batch 15** 自定义版式新增 `slides_manage_layout`（list/create/delete，工具数 26 → **27**），`slides_update_layout.layoutId` 接受 `custom:<slug>`，spec 预算 **≤26,000**；**Batch 16** 打印主题走 `slides_export.printTheme`（color / gray / dark，HTML 打印生效；非法回退 color），工具数仍为 **27**，spec 预算 26,000 → **26,600**（实测 16,619） |

## 2. 内容模型

画布尺寸可配置，元素坐标单位 = 画布像素。导出 PPTX 时 1px = 1pt（÷72 = 英寸），
因此编辑器所见即导出所得；默认 960×540 恰好等于 PowerPoint `LAYOUT_WIDE`。

```ts
interface DeckContent {
  schema: 1;
  size: DeckSize;                  // 默认 { width: 960, height: 540 }
  theme: { name; background; textColor; accent; accent2; fontFamily; surface };
  layouts?: DeckLayouts;           // Round 6：按版式 id 的母版默认样式；Batch 10：含 placeholders
  sections?: DeckSection[];        // Batch 4：幻灯片分节（旧 deck 可缺省）
  showSlideNumbers?: boolean;      // Batch 12：显示幻灯片编号（默认 false）
  slideNumberStart?: number;       // Batch 12：页码起始编号 1–999（默认 1）
  autoPlay?: DeckAutoPlay;         // Batch 12：自动放映默认设置（旧 deck 可缺省）
  slides: Slide[];
}

/** Batch 12：自动放映（Kiosk / auto-play）默认设置；放映 HUD 的临时调整不写库。 */
interface DeckAutoPlay {
  enabledByDefault?: boolean;      // 进入放映时是否默认开启自动放映（默认 false）
  intervalSec?: number;            // 每页停留秒数 1–120（默认 5）
  loop?: boolean;                  // 循环播放（false = 仅播一次，最后一页播完停止）
}

interface DeckSize { width: number; height: number }

/** Batch 4：分节。slideIds 有序、每页最多属于一节；不在任何节里的页视为「未分节」。 */
interface DeckSection {
  id: string;                      // 1–64 位字母/数字/_/-，最多 50 节
  name: string;                    // 1–80 字
  slideIds: string[];
}

interface Slide {
  id: string;
  layout: "title" | "title_content" | "section" | "two_column" | "blank" | "quote" | "image_title" | "comparison";
  background?: { type: "color" | "gradient" | "image"; value: string };
  notes: string;
  transition: "none" | "fade" | "slide" | "zoom" | "push" | "wipe" | "cover";
  hidden?: boolean;                // Batch 11：隐藏幻灯片（放映 / 打印 / HTML 导出跳过）
  elements: SlideElement[];
}

type SlideElement = {
  id; x; y; w; h; rotation; z;
  animation?: ElementAnimation;                        // Round 4：入场/强调/退出动画
  placeholder?: "title" | "body" | "footer";           // Batch 10：母版占位符标记（顶层文本）
  link?: ElementLink;                                  // Batch 10：元素超链接 / 动作（见 §2.34）
  locked?: boolean;                                    // Batch 13：元素锁定（仅编辑保护，见 §2.41）
} & (
  | { type: "text"; paragraphs: TextParagraph[]; style?: { fill?; padding?; valign? } }
  | { type: "image"; src; fit: "cover" | "contain"; radius; opacity;
      mask: "rect" | "rounded" | "circle";                // Round 6：蒙版
      crop?: { top; right; bottom; left } }               // Round 6：四边裁剪百分比 0–90
  | { type: "shape"; shape: ShapeKind; fill?; stroke?; strokeWidth; radius }  // Batch 2：32 种形状，见 §2.12
  | { type: "table"; rows: string[][]; header: boolean; colWidths?: number[];
      merges?: Array<{ r; c; rowspan; colspan }>;   // Batch 4：合并单元格（锚点左上角）
      style?: { fontSize?; headerBg?; borderColor?; align?; cellBg? } }
  | { type: "chart"; chartType: "bar" | "line" | "pie" | "area" | "scatter" | "radar" | "combo";
      data: { labels; series: { name; values; color? }[] }; title?;
      legend?; dataLabels?; colors?: string[]; xAxisTitle?; yAxisTitle? }  // Batch 2：配置见 §2.14
  | { type: "group"; children: SlideElement[] }        // Round 2：组合元素
);

/** Batch 10：元素级链接 / 动作。 */
type ElementLink =
  | { kind: "slide"; slideId: string }   // 跳转到同稿真实存在的某页
  | { kind: "url"; url: string };        // 仅 http(s)，≤2000 字符

/** Round 4/6：元素动画（只有顶层元素生效；组合作用于整个组合）。Batch 14：startMode。 */
interface ElementAnimation {
  type:
    | "fade" | "slideIn" | "zoomIn" | "flyIn"                // 进入
    | "pulse" | "grow" | "turn" | "color"                   // 强调（Round 6）
    | "exitFade" | "exitSlide" | "exitZoom";                // 退出（Round 6）
  direction?: "left" | "right" | "up" | "down";             // 仅滑入/飞入/滑出
  durationMs: number;                              // 100–5000，默认 600
  delayMs: number;                                 // 0–10000，默认 0
  order: number;                                   // 0–200；缺省按数组顺序补齐
  startMode?: "after" | "with";                    // Batch 14：之后（默认，不写）/ 与上一动画同时
}

/** Batch 10：母版占位符（960×540 设计画布 px；应用时按当前画布等比缩放）。 */
interface LayoutPlaceholder {
  x: number; y: number; w: number; h: number;
  textStyle?: { fontSize?; color?; bold?; align?; lineHeight? };  // 可选文字样式覆盖
}

interface SlideLayoutPlaceholders {
  title?: LayoutPlaceholder;
  body?: LayoutPlaceholder;
  footer?: LayoutPlaceholder;   // Batch 11：页脚占位符（配置 footerText 时新建页自动创建页脚元素）
}

/** Batch 11：内置默认页脚框（960×540 设计 px；8 个版式共用，不写进 DEFAULT_LAYOUT_PLACEHOLDERS）。 */
const DEFAULT_FOOTER_PLACEHOLDER = { x: 72, y: 492, w: 816, h: 32 };

/** Round 6：母版 / 布局默认样式。 */
interface DeckLayouts {
  [layoutId in Slide["layout"]]?: {
    background?: { type: "color" | "gradient" | "image"; value: string };
    titleStyle?: { fontSize?: number; color?: string; bold?: boolean; align?: "left" | "center" | "right" };
    bodyStyle?: { fontSize?: number; color?: string; align?: "left" | "center" | "right"; lineHeight?: number };
    accentColor?: string;
    placeholders?: SlideLayoutPlaceholders;   // Batch 10：占位符位置尺寸（缺省用内置默认）
    footerText?: string;                      // Batch 11：母版页脚文本（≤200 字；空串 = 不创建页脚）
  };
}

interface TextParagraph {
  runs: { text; bold?; italic?; underline?; strike?; color?; size?; font?; link? }[];
  align?: "left" | "center" | "right";
  level?: number; bullet?: boolean; spaceBefore?; spaceAfter?; lineHeight?;
}
```

### 2.1 画布尺寸（Round 2）

- 预设：`16:9` → 960×540、`4:3` → 960×720、`16:10` → 960×600；
  自定义宽 480–1920、高 360–1200，宽高比需在 **0.8–2.4** 之间（过于极端的长宽比会被拒绝）。
- 模型层 `normalizeSize()`：合法 `{width,height}` 取整保留，也接受预设 id / 中文标签；
  **非法、缺失或旧数据一律回退默认 960×540**，因此第一轮存档（没有 `size` 字段）可以正常打开。
- 显式写入口（`POST /slides`、`PATCH /slides/:id` 的 `size`）使用 `validateSize()` 严格校验，
  非法时返回 400 `{ code: "bad_size", error: "画布尺寸无效…" }`，不会悄悄改小画布。
- 几何钳制随画布：`x ∈ [0, width]`、`y ∈ [0, height]`、`w/h ∈ [16, 2×宽/高]`。
- 切换比例时编辑器把整份 deck 的元素几何按新尺寸等比缩放（`w/h` 按轴缩放，字号按两个比例中
  较小者缩放），因此 16:9 → 4:3 的内容不会全部挤在顶部。

### 2.2 组合元素（Round 2）

- `type: "group"` 自身也有 `x/y/w/h/rotation/z`（子元素包围盒）；`children` 里的元素仍使用
  **绝对画布坐标**（不是相对坐标），因此删除组合、展开导出、单独复用子元素都不需要坐标换算。
- 规范化：`children` 递归规范化、共享 id 集合（组内 id 全局唯一）、每层最多 **100** 个子元素；
  嵌套超过 **3 层**时把更深一层的组合自动展开成同级元素（内容不丢），不会把库写坏。
- 移动 / 缩放组合时服务层同步变换子元素：位移按 `(dx,dy)` 平移，缩放以组合旧框为锚点按
  `sx/sy` 缩放子元素几何，并同步字号 / 描边宽度 / 表格字号（前端拖拽时同样实时同步）。
- 删除组合会级联删除组内子元素；复制整稿 / 复制单页 / 前端复制粘贴会递归分配新的元素 id。
- 纯文本提取、`replace-text`、`deckText`、标题推断与元素计数都递归进入组合。

### 2.3 规范化与上限

所有写入都先经过 `model.ts` 规范化，不合法输入不会把库写坏：

- 幻灯片 ≤ **300** 页，每页顶层元素 ≤ **200**；`layout`/`transition`/元素类型/形状/图表类型
  非法时收敛到默认值；重复或非法 id 自动重新生成。
- 组合：嵌套 ≤ **3** 层、每层 ≤ **100** 个子元素；组合自身几何缺省时取子元素包围盒。
- **元素动画（Round 4）**：类型白名单 `fade / slideIn / zoomIn / flyIn`（未知类型整段丢弃）、
  `durationMs` 100–5000、`delayMs` 0–10000、`order` 0–200；缺省 order 按元素在页面数组中的
  顺序依次补齐（显式 order 会推进补齐游标）；**组合子元素的 `animation` 在规范化时剥离**，
  因此组合只作为整体播放动画。显式 PATCH/专用端点传入非法动画返回 400（`bad_animation`），
  读旧档/整稿保存则宽松丢弃非法值，旧 deck（无 animation 字段）完全兼容。
- 文本：单 run ≤ 2000 字、单段 ≤ 20000 字、单元素 ≤ 60000 字、备注 ≤ 4000 字；
  段落 ≤ 80、每段 run ≤ 60；表格 ≤ 60 行 × 20 列，单元格 ≤ 800 字；图表 ≤ 80 标签 × 12 系列。
- 几何：位置在画布内、尺寸 16..2×画布、rotation 归一到 [0,360)、z ∈ [0,10000]；
  NaN/字符串数字一律忽略回退。
- 图片只接受 `http(s)://` 或 `data:image/*;base64,...`，**不落盘**；非法地址清空为占位。
  单个 data URL 上限 **2_200_000 字符**（约 1.5MB 图片；PPTX 导入单图上限与之对齐）。
- `text_content` 由 `deckText()` 维护（标题外的全部正文 + 备注，组合递归），
  用于列表预览、跨应用搜索与 Agent 搜索。

### 2.4 版式引擎（layouts.ts）

版式以 **960×540 设计画布**编写，输出时按实际画布等比缩放：`x/w × 宽比`、`y/h × 高比`、
字号/描边取两个比例中较小者。因此 4:3 / 16:10 / 自定义尺寸下版式仍然铺满内容区且不会越界。
每个版式按内容区（左右约 7.5% 边距）自动生成初始元素，例如：

- `title`：强调色短条 + 52px 标题 + 副标题；
- `title_content`：标题 + 分隔条 + 项目符号正文；
- `two_column`：标题 + 左右两栏 + 中缝；
- `section`：竖条 + 44px 章节标题 + 说明；
- `quote`：竖线 + 斜体引用 + 右对齐署名；
- `image_title`：标题/正文 + 右侧圆角卡片与图片；
- `comparison`：标题 + 左右两张卡片（标题色分别使用 accent / accent2）；
- `blank`：无元素。

插入元素缺少坐标时由 `nextElementBox()` 自动排布：边距/间距/默认尺寸随画布比例缩放，
优先在内容区寻找不重叠的网格位置，页面排满后按底部网格错位。

### 2.5 内置模板（Batch 3：18 套 / 6 个分类）

`GET /api/office/slides/templates` 返回 18 套模板摘要与 6 个分类元数据（Batch 3）：

```jsonc
{
  "templates": [
    { "id": "project-report", "name": "项目汇报", "category": "business", "categoryLabel": "商务",
      "theme": "商务蓝", "slideCount": 8, "tagline": "汇报项目进展", "layouts": ["封面", "标题和内容", "…"] }
  ],
  "categories": [
    { "id": "business", "label": "商务", "description": "汇报、提案与经营分析", "templateCount": 3 }
  ]
}
```

| 分类 | 模板（id · 页数 · 默认主题） |
|---|---|
| 商务 `business` | `project-report` 项目汇报（8 · 商务蓝）、`annual-report` 年度经营汇报（8 · 墨黑）、`sales-proposal` 客户合作提案（8 · 商务蓝） |
| 科技 `tech` | `product-launch` 产品发布（8 · 墨黑）、`tech-roadmap` 技术路线图（8 · 森林）、`ai-product` AI 产品介绍（7 · 墨黑）、`system-architecture` 系统架构说明（7 · 晴空） |
| 教育 `education` | `training` 培训课件（8 · 晴空）、`course-lecture` 课程讲义（8 · 暖橙）、`exam-review` 期末冲刺复习（8 · 极简） |
| 创意 `creative` | `team-intro` 团队介绍（6 · 森林）、`brand-story` 品牌故事（7 · 暖橙）、`event-plan` 活动策划（7 · 暖橙） |
| 极简 `minimal` | `minimal-report` 极简汇报（6 · 极简）、`minimal-pitch` 极简路演（7 · 极简） |
| 数据汇报 `data` | `quarterly-review` 季度总结（7 · 暖橙）、`growth-review` 增长复盘（8 · 商务蓝）、`kpi-dashboard` 经营看板汇报（7 · 晴空） |

- 每套模板 **6–10 页**，带版式（封面 / 标题和内容 / 章节 / 双栏 / 空白 / 引用 / 图文 / 对比）、
  默认主题与示例内容；16 套含图表（柱/折线/面积/饼/散点/雷达/组合）、7 套含表格、
  2 套含形状示意图、2 套带头部淡入动画示例，部分页面预置切换效果（fade/slide/zoom/push/wipe/cover）。
- 前端新建弹窗按分类分组展示（`data-testid="slides-template-category-<id>"`，
  卡片 `slides-template-<id>`），分组规则在纯函数 `web/src/apps/office/slides/template-catalog.ts`：
  `groupTemplates()` / `templateGroupTitle()`；没有分类字段的旧模板回退到「其他」分组。
- 分类元数据只用于列表页展示，**模板正文不进入 Agent 工具 spec**；`slides_create` 的
  `template` enum 仍由 `TEMPLATE_IDS` 生成（只随 id 数量小幅增长）。
- 新建后默认 16:9 画布，可使用 `size` 参数指定其它尺寸；模板创建链路与手写 `slides[]` 完全同构，
  `POST /api/office/slides {template}` 与 Agent `slides_create` 共用同一份定义。

### 2.6 PPTX 导入（Round 3 起；Batch 7 补齐动画 / 切换 / 分节）

`server/apps/slides/import.ts` 用 **零新增依赖** 的方式解析 PPTX（OOXML 本质是 ZIP + XML）：

1. **最小 ZIP 读取器**：解析 EOCD / 中央目录 / local file header，支持 stored(0) 与
   deflate(8)（`node:zlib.inflateRawSync`）；跳过目录条目，part 名大小写不敏感；
   ZIP64、加密条目、压缩炸弹（解压总量 >160MB 或单条目 >64MB）直接中文报错。
2. **画布尺寸**：`ppt/presentation.xml` 的 `<p:sldSz cx cy>`，EMU ÷ **9525** = 96dpi 像素，
   再映射进本应用允许范围：宽 480–1920、高 360–1200、宽高比 0.8–2.4；超范围按比例
   缩放到边界，比例过于极端则回退 960×540 并写入 warning。因此标准 4:3（10×7.5in）
   → 960×720 正好命中预设；pptxgenjs 默认 16:9（10×5.625in）→ 960×540；
   PowerPoint 标准 16:9（13.333×7.5in）→ 1280×720（合法的自定义尺寸）。
3. **幻灯片顺序**：优先读 `<p:sldIdLst>` + `ppt/_rels/presentation.xml.rels`，失败时按
   `ppt/slides/slideN.xml` 序号兜底。
4. **每页元素**（按 `p:spTree` 顶层扫描，组合 `p:grpSp` 递归展开）：
   - `<p:sp>`：`a:xfrm` 位置尺寸/旋转（EMU→px、rot 1/60000°）；`p:txBody` 段落 →
     `a:rPr` 的 `sz`（pt × 4/3 = 画布 px）/`b`/`i`/`u`/`strike`/`solidFill` 颜色；
     段落对齐/级别/项目符号/段前段后/行距；占位符 `title/ctrTitle/body/subTitle` 参与
     版式判断。无文本的 `<p:sp>` 读 `a:prstGeom` 映射形状：
     rect / roundRect / ellipse / line（含 straightConnector）/ triangle /
     rightArrow 等箭头；未知形状降级成矩形并给 warning。填充读 `solidFill`（先剔除
     `<a:ln>` 避免把描边当填充），描边读 `<a:ln w>`。
   - `<p:pic>`：`a:blip r:embed` → slide rels → `ppt/media/*`，按扩展名识别
     png/jpeg/gif/webp 并转 `data:` URL；外链图片、EMF/SVG 等跳过并告警。
   - `<p:cxnSp>` → 线条；`<p:grpSp>` → 解析 `off/ext/chOff/chExt/rot` 组成仿射矩阵，
     把子元素坐标/尺寸/旋转映射到画布坐标（组合整体旋转在导入时同样保真）。
   - `<p:graphicFrame>`：按 `a:graphicData uri` 识别；**（Batch 2）** 表格解析
     `a:tbl` 的行/单元格文本、`a:gridCol w` 列宽（EMU→px）、首行加粗识别为表头
     （合并单元格展开告警），其余图表 / SmartArt / OLE 继续计数告警。
   - `<p:bg>`：`p:bgPr` 纯色背景导入；渐变背景降级为第一个颜色并告警。
   - 备注：slide rels 里的 `notesSlide` → notes body 占位符文本；忽略页码等占位符。
5. **限制与降级**（全部返回 `warnings: string[]`，中文、按页聚合）：
   单文件 **≤15MB**、**≤60 页**、每页 **≤100 元素**、单图 **≤1.5MB**、图片总量 **≤8MB**；
   **（Batch 7）** 页面切换、元素动画与 PowerPoint 分节已能真实还原（best-effort，
   见 §2.28）；SmartArt / OLE 对象 / 渐变填充（降级纯色）/ 翻转效果仍不完整还原；
   表格合并单元格自 Batch 4 起真实导入（不再展开告警）；版式推断只区分
   「标题 / 标题和内容 / 空白」，没有占位符信息时按契约
   用 `blank`（元素本身仍是绝对坐标，视觉不受影响）；**（Batch 10）** `p:ph` 会保留为元素
   `placeholder` 标记、`a:hlinkClick` 还原元素链接，但导入不会重建 `deck.layouts` 母版样式
   （版式推断仍按既有规则）；**（Batch 11）** `<p:ph type="ftr">`（或 `type="footer"`）→
   元素 `placeholder:"footer"`（默认字号 14）、幻灯片根标签 `<p:sld show="0">` →
   `slide.hidden`（PowerPoint 隐藏页），与导出器形成往返（见 §2.35 / §2.37）；
   导入稿统一使用默认「晴空」主题（每页背景色保留），字体按 run 记录。
6. 导入生成的 deck 与手工新建完全同构（`schema:1` + 规范化后的 slides/elements），
   因此可直接编辑、放映、再次导出 PPTX/HTML。**（Batch 7）** 导入结果带
   `stats {slides,transitions,animations,sections}`，HTTP 响应、Agent 工具文本与前端
   导入提示都会显示还原数量。

### 2.7 元素入场动画（Round 4，Round 6 扩展到进入/强调/退出三组，见 §2.10）

飞书演示式「元素入场动画」：每个**顶层元素**可以配置一段入场效果，放映 / 编辑器预览 /
HTML 导出共用同一套时间轴语义。数据只是 deck JSON 上的 `animation` 字段，不需要新表。

- **类型**：`fade`（淡入）、`slideIn`（滑入）、`zoomIn`（缩放进入）、`flyIn`（飞入）；
  方向 `left / right / up / down` 只对 `slideIn` / `flyIn` 有意义，缺省方向分别为
  左（`slideIn`）与上（`flyIn`），切到 `fade` / `zoomIn` 时方向字段自动移除。
- **时间轴**：同一页内按 `order` 升序播放；`start = 上一项结束时间 + delayMs`、
  `end = start + durationMs`。因此 `delayMs` 是「等上一项播完后再停多久」，
  整页总时长 = 最后一项的 `end`。无动画元素始终立即可见，不参与时间轴。
  **（Batch 14）「同时 / 之后」**：`animation.startMode` 为 `after`（缺省，旧 deck 兼容）时
  就是上面的语义；为 `with` 时改为 `start = 上一项开始时间 + delayMs`（与上一动画同时开始，
  可重叠，可链式；整页总时长取所有步骤最晚 `end`）。每个分组的第一项没有前序动画，
  固定从分组起点 + delay 开始，「同时」不会跨越进入 → 强调 → 退出 的分组屏障。
- **组合语义**：组合元素只作用于**组本身**（组容器整体播放），组内子元素不单独动画；
  组合/取消组合会保留组合自身的动画（子元素原有动画在进入组合时被剥离）。
- **纯函数**（`web/src/apps/office/slides/animation.ts`，无 React/DOM 依赖，可直接单测）：
  - `sortAnimations(elements)`：取出带动画的顶层元素，按 `order` → `z` → 数组下标稳定排序；
  - `playbackPlan(slide)`：返回 `{ steps: AnimationStep[], totalMs }`，每个 step 含
    `elementId / type / direction / group / order / startMode / delayMs / durationMs / startMs / endMs`；
  - `planAnimationSpans(items)`：通用时间轴计算（元素动画 / 时间轴行共用）；
    `scheduleAfterStep(steps, index)`：放映中手动播放下一项后的剩余步骤重新排程
    （按绝对时间差，同时项会立即跟上）；
  - `nextAnimationOrder(elements, exceptId?)`、`createAnimation()`、`patchAnimation()`、
    `clampAnimation()`、`animationStartModeOf()`、`animationCssClass()`、`animationSummary()`、`animationBadge()`。
- **前端渲染**：动画作用在元素**内层**，外层继续负责定位与自身旋转，因此旋转过的元素滑入 /
  飞入时不会丢旋转角；keyframes 在 `slides.css`（`.slide-anim-*`）。
- **编辑器**：属性面板「动画」区（`data-testid="slide-animation"`）可设置类型/方向/时长/延迟/
  顺序、一键移除；画布对已设动画的元素显示 `⚡顺序` 徽标；顶栏「⚡ 预览动画」
  （`data-testid="slides-animation-preview"`）在当前页按时间轴重播一次。
- **放映**：进入一页后自动按时间轴依次播放；若还有未开始的动画，`→ / 空格` 先播放下一个，
  全部开始后才翻页；`←` 返回上一页并重新开始该页动画；退出/切页清理定时器与状态。
- **持久化**：整稿 `PATCH deck`、`PATCH 元素`、专用端点三种写入方式都走同一套规范化，
  所有写操作仍在单个 SQLite 事务内完成。

### 2.8 母版 / 布局编辑（Round 6）

母版（飞书称「母版 / 布局」）在本应用里是**按版式 id 的一组默认样式**，存储在
`DeckContent.layouts`（deck JSON 的一部分，旧 deck 没有该字段也完全兼容）：

```ts
layouts: {
  title: {
    background: { type: "color", value: "#112233" },
    titleStyle: { fontSize: 48, color: "#ffffff", bold: true, align: "center" },
    bodyStyle: { fontSize: 24, color: "#eeeeee", align: "left", lineHeight: 1.4 },
    accentColor: "#ff8800",
  },
}
```

- **继承规则**：新建页（`POST …/slides`、新建 deck 时的 `slides[]`、切换版式）从
  `deck.layouts[layoutId]` 取默认样式；`server/apps/slides/layouts.ts` 的
  `applyLayoutStyleToElements` 把 titleStyle 套到页面第一个有文字的顶层 text 元素、
  bodyStyle 套到其余 text 元素，`accentColor` 替换由主题强调色生成的短条/竖线/署名色。
  **页面 / 元素显式属性优先**：只覆盖布局样式里出现的字段，其它保持原值。
- **背景是渲染期默认值**：`resolveSlideBackground(deck, slide)` = 页面自己的 `background`
  → 布局 `background` → 主题背景。因此编辑布局背景会即时影响所有未自定义背景的同版式页面，
  PPTX / HTML 导出也会把布局背景真正写到每一页（见 §7）。
- **物化（应用到本页 / 同版式页 / 全部）**：编辑器布局面板的「应用范围」按钮会把布局样式
  写进页面的 `background` 与元素的 runs/paras 上（之后即使重置布局也不影响这些页面）；
  纯函数在 `web/src/apps/office/slides/layout-editor.ts`。
- **CRUD**：`PATCH /api/office/slides/:id/layouts/:layoutId` 局部合并字段（`null` 清除，
  嵌套样式局部字段更新），`DELETE` 重置；两者都走 revision 事务。Agent 用 `slides_update_layout`。
- 严格校验：版式 id 必须是 8 种之一；`fontSize` 6–200、`lineHeight` 0.6–4、颜色必须合法
  CSS 颜色/渐变；非法请求返回 400 `bad_layout` / `bad_layout_field`，不会写坏库。

### 2.9 演讲者视图（Round 6）

放映时按 `P`（或编辑器顶栏「🎤 演讲者视图」按钮）打开，纯前端实现，不新增服务端数据：

- **独立观众窗口**：在用户手势内同步 `window.open` 一个 popup，通过 `createRoot` 把
  `AudienceApp` 挂到 popup 的 DOM 上，复制主窗口样式；观众窗口**全屏只显示当前页幻灯片**
  （无工具条/备注/进度）。
- **同窗口兜底**：`window.open` 被拦截（返回 null）时，主窗口退化为「幻灯片 + 演讲者控制台」
  的演示者布局，功能一致。
- **控制台**：当前页备注、计时器（开始 / 暂停 / 重置，`MM:SS`，超过 1 小时 `H:MM:SS`）、
  下一页预览（缩略图 + 「已是最后一页」）、进度（第 X / N 页）、上一页 / 下一页 / 退出。
- **跨窗口同步**：优先 `BroadcastChannel("heron-slides-presenter")`，同时用
  `window.postMessage` 兜底；消息协议 `{channel,type:hello|goto|state|exit,index,total,source,ts}`
  在 `presenter.ts` 中统一校验（非法消息忽略、页码收敛、忽略自己发的消息）。演讲者翻页广播
  `goto`，观众窗口方向键翻页回传 `goto`；任一方 Esc 发 `exit` 并联动关闭窗口。
- **退出联动**：演讲者退出 → 关闭观众窗口；观众窗口被用户关闭 → 控制台自动退化为同窗口布局，
  放映继续（不会凭空结束）。
- **（Batch 9）多屏**：`window.screen.isExtended` / `availLeft/availTop` 同步估计屏幕，
  Window Management API 的 `screenDetails.screens` 可用时换成真实屏幕列表并监听
  `screenschange`；演讲者控制台「观众窗口」区可选择主屏 / 副屏 / 自动，打开时用
  `window.open` features（left/top/width/height）定位、随后 `moveTo/resizeTo` 校正，
  `F` 切换观众窗口全屏、`M` 循环移到下一块屏；popup 被拦截时退化为同窗口演示者布局。
  详见 §2.31，限制见 §8.8。

### 2.10 动画扩展与页面切换（Round 6）

- 动画类型扩展为三组共 11 种：
  - 进入：`fade / slideIn / zoomIn / flyIn`（保留 Round 4 语义）；
  - 强调：`pulse`（脉冲）、`grow`（放大并保持）、`turn`（旋转 360°）、`color`（色相/饱和脉冲）；
  - 退出：`exitFade`（淡出）、`exitSlide`（滑出，方向默认向右）、`exitZoom`（放大淡出）。
- **播放计划**：`playbackPlan(slide)` 先按语义分组（进入 → 强调 → 退出），组内按 `order`
  升序；缺省 `startMode:"after"` 时 `start = 上一项结束 + delayMs`、`end = start + durationMs`。
  **（Batch 14）** `startMode:"with"` 时 `start = 上一项开始 + delayMs`（与上一动画同时，
  允许重叠；分组第一项固定从分组起点开始）。进入动画元素在播放前隐藏；
  强调动画始终可见、播放时做强调效果；退出动画播放前可见、播放后保持最终隐藏
  （放映/编辑器预览用 `animation-fill-mode: both`，HTML 导出同理；打印时退出动画保持隐藏）。
- 组合只作用于整个组合（组内子元素 animation 在规范化时被剥离）。
- 页面切换增加 `push`（平移推入）、`wipe`（擦除）、`cover`（覆盖），与 `none/fade/slide/zoom`
  一起在 HTML 导出中真实播放；**（Batch 5）** PPTX 导出也会写入原生 `<p:transition>`
  （pptxgenjs 本身无 transition API，由 `pptx-post.ts` 后处理写入，见 §2.24）。
- 属性面板按「进入 / 强调 / 退出」分组（`<optgroup>`）选择动画；方向仅对滑入/飞入/滑出显示。
- 纯函数：服务端 `server/apps/slides/model.ts`（`ANIMATION_TYPES` / `ANIMATION_GROUPS` /
  `animationGroupOf`），前端 `web/src/apps/office/slides/animation.ts`（`playbackPlan` /
  `animationVisibility` / `animationTypesByGroup` / `animationCssClass`）。

### 2.11 图片裁剪与蒙版（Round 6）

- `image` 元素新增 `crop?: { top, right, bottom, left }`（四边百分比，每边 0–90；
  左右 / 上下合计 ≤ 90，即至少保留 10% 可见），以及 `mask: "rect" | "rounded" | "circle"`。
  规范化函数 `normalizeImageCrop` / `IMAGE_MASKS`；四边全 0 时不保存 crop，非法蒙版回退 rect。
- **前端渲染**（`element-view.tsx`）：外层 `overflow:hidden` + 蒙版 CSS（矩形圆角 / 圆角 18px /
  圆形 `clip-path:circle(50% at 50% 50%)`）；有裁剪时内层图片按
  `width=100/(1-left-right)%、left=-left/(1-left-right)%` 放大偏移，等效「裁剪区域铺满元素框」。
- **属性面板**（`inspector.tsx`）：四边数字/滑杆（`slide-image-crop-top|right|bottom|left`）、
  重置裁剪、矩形/圆角/圆形蒙版快捷按钮、替换图片（输入新地址）。
- **导出**：HTML 与画布同一套 CSS；PPTX 用 pptxgenjs `sizing:{type:"crop",x,y,w,h}` 反推
  `<a:srcRect>`（百分比与 crop 完全一致，图片块尺寸不变），圆形蒙版用 `rounding:true` 的椭圆
  `prstGeom` 近似，圆角矩形蒙版无原生对象、降级为直角矩形（见 §8）。

### 2.12 形状库扩充（Batch 2）

形状从 6 种扩充到 **32 种**（`server/apps/slides/model.ts` 的 `SHAPE_KINDS`），按飞书演示常见的
四组组织（`SHAPE_GROUPS`，前端选择器与属性面板共用同一套顺序）：

| 分组 | 形状 |
|---|---|
| 基础 | `rect` 矩形、`roundRect` 圆角矩形、`ellipse` 椭圆、`triangle` 三角形、`rightTriangle` 直角三角形、`diamond` 菱形、`parallelogram` 平行四边形、`trapezoid` 梯形、`pentagon` 五边形、`hexagon` 六边形、`octagon` 八边形 |
| 星形与装饰 | `star5` 五角星、`star6` 六角星、`star8` 八角星、`heart` 心形、`cloud` 云、`plus` 加号、`minus` 减号、`donut` 圆环 |
| 箭头 | `line` 线条、`arrow` 右箭头、`leftArrow` 左箭头、`upArrow` 上箭头、`downArrow` 下箭头、`doubleArrow` 双向箭头、`chevron` V 形箭头 |
| 流程图 | `flowProcess` 处理、`flowDecision` 判断、`flowData` 数据、`flowTerminator` 开始/结束、`flowDocument` 文档、`flowPredefined` 预定义 |

- **规范化**：`normalizeShapeKind()` 接受 32 种合法值；同时把旧版 / OOXML 常见写法归一
  （`rightArrow → arrow`、`rtTriangle → rightTriangle`、`mathMinus → minus`、`circle → ellipse`、
  `leftRightArrow → doubleArrow`、`flowChartProcess → flowProcess`、`flowChartInputOutput → flowData`、
  `flowChartPredefinedProcess → flowPredefined`、`star → star5` 等，完整表见 `SHAPE_ALIASES`）；
  未知形状回退 `rect`（旧 deck 与非法输入都不会写坏库）。
- **前端渲染纯函数**（`web/src/apps/office/slides/shapes.ts`，无 React 依赖，可单测）：
  `shapeRenderSpec(kind, radius)` 返回渲染描述——矩形/椭圆/圆角矩形/结束符用 CSS
  （`border-radius`），多边形（三角形/菱形/五边形/箭头/星形/加号…）用 `clip-path: polygon(...)`，
  曲线/复合形状（心形/云/圆环/流程-文档/流程-预定义）用 100×100 `viewBox` 的 SVG path
  （`preserveAspectRatio="none"` 随元素框拉伸，圆环用 `fill-rule="evenodd"` 挖洞）。
  另导出 `SHAPE_GROUPS` / `SHAPE_LABELS` / `SHAPE_CLIP_PATHS` / `SHAPE_SVG_PATHS` /
  `starClipPath()` / `defaultShapeColors()` / `isShapeKind()`。
- **形状选择器**：插入栏「▦ 形状」按钮（`data-testid="slides-shape-picker-toggle"`）打开分组网格
  `data-testid="slides-shape-picker"`，每个形状一个按钮 `data-testid="slides-shape-<kind>"`，
  缩略图直接用 `shapeRenderSpec` 渲染（选择器里看到的形状 = 插入后的形状）；
  属性面板形状下拉按四组 `<optgroup>` 展示（`data-testid="slide-shape-select"`）。
- **PPTX 映射**：32 种形状全部映射到 pptxgenjs `ShapeType`（`export.ts` 的 `SHAPE_MAP`），
  如 `arrow → rightArrow`、`rightTriangle → rtTriangle`、`doubleArrow → leftRightArrow`、
  `minus → mathMinus`、`flowData → flowChartInputOutput`、`flowPredefined → flowChartPredefinedProcess`；
  PPTX 导入按 `a:prstGeom prst` 反向映射回本应用形状（未知 prst 仍降级矩形并告警）。
- **HTML 导出**：同一套几何在 `export.ts` 中有一份服务端渲染（`SHAPE_CLIP_PATHS` /
  `SHAPE_SVG_PATHS`），因此 HTML 导出里 32 种形状都能正确显示。

### 2.13 表格元素与编辑 UI（Batch 2）

`table` 元素的数据形状（历史契约与 Batch 2 契约并存，写入统一为顶层字段）：

```ts
interface TableElement {
  type: "table";
  rows: string[][];          // 也接受 { data: { rows, header, colWidths } } 的写入形式
  header: boolean;           // 首行表头，默认 true
  colWidths?: number[];      // 列宽权重（正数；PPTX 导出按比例换算成实际列宽）
  style?: { fontSize?; headerBg?; borderColor?; align?: "left"|"center"|"right"; cellBg?: string };
}
```

- **规范化**：行列上限 60×20、单元格 ≤ 800 字；`data:{rows,header,colWidths}` 与顶层字段都接受、
  输出统一为顶层字段；`colWidths` 只保留正数（全非法时丢弃）、`align` 非法回退未设置、
  `cellBg` 走颜色白名单；表头默认 `true`（旧 deck 兼容）。
- **纯函数**（`web/src/apps/office/slides/table-editor.ts`）：`normalizeTableData` / `padRows` /
  `insertTableRow` / `removeTableRow`（至少 1 行）/ `insertTableColumn` / `removeTableColumn`
  （至少 1 列）/ `setTableCell` / `setTableColumnWidth` / `sanitizeColWidths` /
  `toggleTableHeader` / `nextTableCell`（Tab 换行/换行后新增行）/ `enterTableCell` /
  `tableDataOf` / `tableDataPatch`。
- **画布内表格编辑器**：双击画布上的表格（或属性面板「✎ 编辑表格」）打开
  `data-testid="slide-table-editor"`；单元格是 `contentEditable`（`data-testid="slide-table-cell-<row>-<col>"`），
  **Tab / Shift+Tab 在单元格间移动（行末自动换行）**、**Enter 单元格内换行**、
  **Ctrl/Cmd+Enter 在当前行下方新增一行**、Esc 关闭；编辑即时写回 deck 并走 800ms 自动保存。
- **属性面板「表格」区**：`slide-table-add-row|remove-row|add-col|remove-col` 增删行列、
  `slide-table-header` 表头开关、`slide-table-col-width-<n>` 列宽权重、
  `slide-table-align` 单元格对齐、`slide-table-cell-bg`（ColorField）单元格底色、
  字号/表头背景/边框颜色，以及 `slide-table-edit` 打开编辑器。
- **PPTX 导出**：`addTable` 原生表格对象——表头加粗 + `headerBg` 背景、单元格对齐、
  `cellBg` 底色、`colWidths` 按比例换算列宽、边框颜色；**导入**从 `p:graphicFrame/a:tbl`
  读取行文本、`a:gridCol w` 列宽（EMU→px）、首行加粗识别为表头，合并单元格降级告警。

### 2.14 图表类型与配置（Batch 2）

图表类型在 `bar / line / pie / area` 基础上新增 **`scatter`（散点）、`radar`（雷达）、
`combo`（组合图：第一系列柱 + 其余系列折线）**，共 7 种；配置字段：

```ts
chartType: "bar" | "line" | "pie" | "area" | "scatter" | "radar" | "combo";
title?: string;
legend?: boolean;        // 缺省 = 多系列自动显示
dataLabels?: boolean;    // 数据点数值标签
colors?: string[];       // 调色板（按系列顺序覆盖 series.color / 主题色）
xAxisTitle?: string;
yAxisTitle?: string;
```

- **规范化**：`CHART_TYPES` / `CHART_TYPE_LABELS`；`colors` 最多 12 个、非法颜色丢弃；
  `legend` / `dataLabels` 只接受布尔；轴标题 ≤ 60 字；旧 chart（只有 bar/line/pie/area）
  完全兼容（新字段缺省不写入）。
- **前端渲染纯函数**（`web/src/apps/office/slides/chart.ts`）：`chartRenderPlan(element, theme, width, height)`
  输出与框架无关的绘制计划（`bars` / `lineSeries` / `dots` / `pieSlices` / `radar` / `gridLines` /
  `valueLabels` / `axisLabels` / `legend`），`element-view.tsx` 的 `<ChartSvg>` 只负责映射成 JSX；
  散点按数据点画圆、雷达按系列画多边形 + 环形网格 + 轴标签、组合图第一系列画柱其余画折线。
  另导出 `chartColors` / `chartAreaPath` / `radarPoint` / `pieSlicePath` / `linePath` / `chartSummary`。
- **属性面板「图表」区**：类型（`slide-chart-type`）、标题（`slide-chart-title`）、
  图例开关（`slide-chart-legend`）、数据标签（`slide-chart-datalabels`）、
  调色板（`slide-chart-colors`，逗号分隔）、X/Y 轴标题（`slide-chart-xaxis-title` /
  `slide-chart-yaxis-title`）、数据表格（每行「标签,数值」）。
- **HTML 导出**：`chartSvgMarkup()` 为 7 种图表输出内联 SVG（散点圆点 / 雷达多边形 /
  组合柱+线 / 数据标签），并输出图例与轴标题。
- **PPTX 导出**：`scatter/radar` 使用 pptxgenjs 原生 `ChartType`；**`combo` 没有 PowerPoint
  原生组合图对象，降级为柱状图**，并通过导出警告返回中文说明（见 §7.1 与 §8）。

### 2.15 PPTX 母版导出（Batch 2）

`export.ts` 的 `buildPptx()` 在导出前用 `pptxMasterPlan(deck)` 计算需要生成母版的版式
（**只要 deck 配置了任意布局样式，就为每个被使用的版式生成母版**；未单独配置的版式
使用主题默认的占位符样式），再用 pptxgenjs `defineSlideMaster` 为每个版式生成
一个母版（PowerPoint 内部是 `ppt/slideLayouts/slideLayoutN.xml` + 共享 slideMaster），
幻灯片用 `pptx.addSlide({ masterName })` 引用：

- **母版内容**：布局背景（纯色；渐变取第一个颜色、图片背景转为 data URL）、
  **标题占位符**（`type="title"`，字号/颜色/加粗/对齐来自 `titleStyle`）、
  **正文占位符**（`type="body"`，字号/颜色/对齐来自 `bodyStyle`）、
  **强调色**（`accentColor` 作为标题占位符文字颜色的兜底，并写入母版 XML）；
  占位符几何默认按画布等比（`masterPlaceholderBoxes`）；**（Batch 10）** 版式配置了
  `layouts[layout].placeholders` 时改用自定义占位符框（与页面占位符元素几何一致），
  页面上的占位符文本以 `placeholder` 选项映射到 `HERON_TITLE` / `HERON_BODY` 形状，
  pptxgenjs 会写出 `<p:ph type="title|body">` 并让文本继承母版占位符位置（见 §2.33）。
- **兼容兜底**：没有任何布局自定义、也没有占位符元素的旧 deck `pptxMasterPlan()` 返回空数组，
  `buildPptx` 完全退回旧的逐页背景写法（不生成自定义母版）。
- **每页背景仍写入**：母版提供布局背景的同时，页面仍写入自己的有效背景
  （页面背景 → 布局背景 → 主题背景）。PowerPoint 的页面背景优先，这样第三方工具 /
  旧版回读与导入都能还原正确颜色（见 §8 限制）。
- **导入回读**：`import.ts` 在页面自身没有 `<p:bg>` 时，依次从 `slideLayout` →
  `slideMaster` 继承背景（`resolveInheritedBackground`），因此母版导出的 PPTX 再导入时
  布局背景可还原，也能正确读取真实 PowerPoint 文件里设在版式/母版上的背景。
- **纯函数**：`pptxMasterPlan` / `pptxMasterDefinition` / `masterPlaceholderBoxes` 均无副作用，
  PPTX 测试通过解压 XML 断言母版存在、背景与占位符样式写入、幻灯片 rels 引用对应母版。

### 2.16 动画时间轴（Batch 3）

编辑器顶栏「⏱ 时间轴」（`data-testid="slides-timeline-open"`）打开右侧抽屉
（`data-testid="slides-timeline"`），把当前页的元素动画从「属性面板逐项编辑」升级为可整体编排：

- **按播放顺序列出**：进入 → 强调 → 退出分组、组内按 order 升序（与 `playbackPlan` 完全一致）；
  每行显示序号、元素摘要（文本前 24 字 / 表格尺寸 / 形状中文名 / 图表类型 / 组合子元素数）、
  分组标签、动画类型、开始时间、时长、延迟。
- **上移 / 下移重排**：同分组内交换顺序后把 order **重写为全局连续 0..n-1**（组内相对顺序保留，
  因此播放顺序与面板显示一致）；跨分组移动不会改变播放顺序，按钮在分组边界禁用。
- **（Batch 9）拖拽重排**：整行可拖拽（HTML5 DnD），同分组内任意重排，落点用上 / 下高亮
  指示线；跨组落点标红且不生效（`blocked` + 中文提示），播放语义保持不变；重排后
  order 重写为 0..n-1，与上移 / 下移完全同一条「整稿自动保存 + expectedRevision」链路
  （见 §2.32）。
- **行内修改时长 / 延迟**：数字输入直接写元素 `animation.durationMs` / `delayMs`（100–5000 /
  0–10000 钳制）。
- **（Batch 14）「之后 / 同时」切换**：每行新增 `slide-timeline-start-mode` 按钮（当前值文本
  「之后 / 同时」+ `data-start-mode` + `aria-pressed`），点击在 `after` / `with` 之间切换并
  **重算整页时间轴**（with 从上一动画开始 + delay，行内「开始时间」即时更新），随后走与其它
  编辑完全相同的「本地即时修改 + 800ms 整稿 PATCH + expectedRevision」保存链路；分组第一项
  没有前序动画，按钮禁用（固定从分组起点开始）。
- **批量选择元素应用动画**：面板底部勾选任意元素（默认沿用画布当前选择）→ 选择动画类型 →
  「应用动画」：已有动画只替换类型（保留时长/延迟），没有动画的追加到组内末尾，最后统一
  order 归一；「清除动画」只清所选，「清除本页全部动画」清空整页。
- **保存语义不变**：所有修改都走编辑器既有的「本地即时修改 + 800ms 整稿 PATCH」链路，
  `expectedRevision` 与 revision 递增规则完全复用（一次时间轴重排 = 一次整稿 PATCH = revision +1）；
  没有新增 HTTP 端点，Agent 仍用 `slides_set_animation` / `slides_update_element` 设置动画。
- **纯函数**（`web/src/apps/office/slides/timeline.ts`，无 React 依赖）：
  `timelineRows(slide)`（行含 `startMode` / `startModeLabel` / `startMs` / `endMs`）、
  `timelineSummary(slide)`、`timelineTotalMs(slide)`、
  `reorderAnimation(slide, elementId, "up"|"down")`、`normalizeAnimationOrder(slide)`、
  `applyAnimationToElements(slide, ids, type, options)`、`clearAnimations(slide, ids?)`、
  `patchTimelineAnimation(slide, id, {durationMs?, delayMs?, startMode?})`、`timelineElementLabel(element)`。
  拖拽重排后同样用 `planAnimationSpans` 按「之后 / 同时」重算开始时间（`drag-reorder.ts`）。
- **UI / 测试锚点**：`slides-timeline`、`slides-timeline-open`、`slides-timeline-summary`、
  `slide-timeline-row`（`data-element-id` / `data-animation-group` / `data-order` /
  `data-start-mode` / `data-start-ms`）、
  `slide-timeline-start-mode`、`slide-timeline-start-ms`、
  `slide-timeline-duration`、`slide-timeline-delay`、`slide-timeline-up`、`slide-timeline-down`、
  `slide-timeline-clear`、`slide-timeline-candidate`、`slide-timeline-batch-type`、
  `slide-timeline-batch-apply`、`slide-timeline-batch-clear`、`slide-timeline-clear-all`。

### 2.17 放映控制增强（Batch 3）

放映模式（普通放映与演讲者视图）新增键盘 + 按钮双通道控制，纯前端状态、不写服务端数据：

| 操作 | 快捷键 | 按钮 / 显示 | 说明 |
|---|---|---|---|
| 黑屏 | `B` | `slides-present-black` / 遮罩 `slides-black-screen` | 黑色遮罩盖住当前页；再按 `B` 或点击遮罩恢复；同步到独立观众窗口（`slides-audience-black`） |
| 激光笔 | `L` | `slides-present-laser` / `slides-laser-pointer` | 开启后鼠标移动绘制红色圆点轨迹（`slides-laser-dot`，最多 32 点、700ms 自动淡出）；轨迹坐标归一化 0–1，独立观众窗口同步显示（`slides-audience-laser`） |
| 计时 | `T` | `slides-present-timer` / `slides-present-timer-toggle` | 放映角落累计时间（MM:SS / 超过 1 小时 H:MM:SS），默认显示，`T` 可隐藏 |
| 暂停 | `S` | `slides-present-pause` | 冻结计时显示；再按继续累计（不影响页码/动画） |
| 演讲者视图 | `P` | `slides-presenter-toggle` | 打开/关闭；控制台新增「放映控制」区（`slides-presenter-presentation`），同步显示黑屏/激光/计时/暂停状态（`slides-presenter-controls-state`），按钮 `slides-presenter-black|laser|timer-toggle|pause`，计时文本 `slides-presenter-present-timer` |
| 观众窗口全屏 | `F` | `slides-audience-fullscreen` | **（Batch 9）** 在用户手势内对观众窗口 `requestFullscreen()`，再按退出全屏；被浏览器策略拒绝时给中文提示（可在观众窗口内按 `F` / `F11` 重试）；见 §2.31 |
| 移到下一屏 | `M` | `slides-audience-screen-next` | **（Batch 9）** 多屏时循环把观众窗口移到下一块屏幕（`moveTo/resizeTo`）；单屏时提示「未检测到多块屏幕」并且不动作；见 §2.31 |
| 退出 | `Esc` | `slides-presenter ×` | 退出放映并清理黑屏、激光轨迹、计时状态（`createPresentationControls()` / `setLaserTrail([])`） |

- 键盘映射纯函数 `resolvePresentationKey()`：字母大小写不敏感；带 Ctrl/Cmd/Alt 的组合键一律忽略；
  翻页键（←/→/空格/Home/End 等）行为与之前完全一致（有未播放动画时先播放下一个）。
- 跨窗口同步：`presenter.ts` 的 `state` 消息新增可选 `presentation` 载荷
  （`blackScreen / laser / timerVisible / timerRunning / laserTrail`），旧消息没有该字段仍完全兼容；
  观众窗口用 `sanitizePresentationSync()` 校验后渲染黑屏遮罩与激光轨迹。
- **纯函数**（`web/src/apps/office/slides/presentation.ts`）：`PRESENTATION_KEYS`、
  `PRESENTATION_SHORTCUT_HINT`、`resolvePresentationKey`、`createPresentationControls`、
  `toggleBlackScreen / toggleLaserPointer / toggleTimerVisible / togglePaused`、
  `applyPresentationAction`、`addLaserPoint`、`pruneLaserTrail`、`laserTrailOpacity`、
  `createPresentationTimer`、`togglePresentationTimer`、`presentationTimerText`、
  `presentationSyncState`、`sanitizePresentationSync`。
- **已知限制**：放映计时为本次放映会话内的前端计时（不持久化、不写入备注/演示数据）；
  独立观众窗口只同步页码 + 黑屏/激光/计时状态，不做元素动画的跨窗口重播；
  激光轨迹是鼠标轨迹的视觉提示，不写入导出文件。

### 2.18 智能参考线 / 吸附（Batch 3）

画布拖动 / 缩放元素时显示对齐参考线并吸附（阈值 **6px**，含边界），实现拆成纯函数
`web/src/apps/office/slides/snap.ts`：

- **对齐目标**：画布左边 / 水平中心 / 右边、上边 / 垂直中心 / 下边（**蓝色**参考线）；
  其它元素的左/中/右、上/中/下（**红色**参考线，附带来源 `elementId`）。
- **吸附规则**：移动框的左/中/右、上/中/下六条边分别与目标比较，取阈值内**最近**的对齐，
  整框平移；同一轴可能同时命中多条参考线（例如左边贴画布、右边贴另一元素），全部返回。
  已经恰好对齐时也返回参考线（位移 0），方便拖动时确认。平局时画布目标优先。
- **缩放吸附**：未旋转元素在 8 向缩放时按手柄方向吸收吸附位移（旋转元素不做缩放吸附）。
- **拖动结束只保存一次**：拖动 / 缩放 / 旋转过程 `onTransientPatches(updates, { save: false })` 只更新
  本地 deck；`onInteractionEnd` 回调里（仅当本次交互真的改动了元素时）调用一次
  `scheduleSave(deckRef.current)`，800ms debounce 后整稿 PATCH 一次（此前拖动超过 800ms
  会中途多次保存；单击选中不触发保存）。文本 / 表格编辑仍按原逻辑自动保存。
- **纯函数**：`computeSnapGuides(movingRect, others, canvas, threshold)` 返回
  `{x,y,dx,dy,snappedX,snappedY,guides}`；`guides[]` 每项
  `{orientation:"vertical"|"horizontal", position, kind:"canvas"|"element", color:"blue"|"red", elementId?}`。
  另导出 `SNAP_THRESHOLD_PX`、`hasSnap`、`guidesOfColor`。
- **UI 锚点**：参考线容器 `data-testid="slide-guides"`，每条线带
  `data-orientation` / `data-color` / `data-kind` / `data-element-id`；
  CSS `.slide-guide-blue` / `.slide-guide-red`。

### 2.19 模板库扩充（Batch 3）

模板从 6 套扩充到 **18 套 / 6 个分类**（商务、科技、教育、创意、极简、数据汇报），
每套 6–10 页，包含版式、主题与示例内容（图表 / 表格 / 形状 / 动画 / 切换按模板需要出现），
详细清单与分类元数据见 §2.5。实现要点：

- `server/apps/slides/templates.ts` 导出 `TEMPLATE_CATEGORIES`（分类 id/中文名/说明）、
  `templateCategories()`（带 `templateCount`）、`TEMPLATE_IDS`、`templateSummaries()`（摘要带
  `category` / `categoryLabel`）；`GET /api/office/slides/templates` 同时返回
  `{templates, categories}`（新增字段，旧客户端忽略即可）。
- 分类只影响展示：`slides_create` 的 `template` enum 使用 `TEMPLATE_IDS`，模板正文/分类说明
  不进入工具 spec；工具数仍为 **25**（Batch 3 时 spec 预算 ≤15,200 字符、实测 13,450；
  Batch 4 上调为 ≤16,400；Batch 5 起 ≤17,600、Batch 6 为 18,800，Batch 7 为 ≤19,600，
  **Batch 8 为 ≤20,600、Batch 9 为 ≤21,200、Batch 10 为 ≤22,400、实测 15,541**，见 §4）。
- 前端新建弹窗按分类分组（`data-testid="slides-template-catalog"`，分组
  `slides-template-category-<id>`，卡片 `slides-template-<id>`），分组纯函数在
  `web/src/apps/office/slides/template-catalog.ts`。
- 旧 deck 兼容：模板只是新建时的初始内容，已保存的演示不受模板库变化影响；旧模板 id 全部保留。

### 2.20 幻灯片分节（Batch 4）

分节是演示级的**分组元数据**（不需要存储迁移、不新增表、不新增工具），存在 `DeckContent.sections`：

```jsonc
{
  "sections": [
    { "id": "sec_open", "name": "开场", "slideIds": ["sl_a", "sl_b"] },
    { "id": "sec_body", "name": "正文", "slideIds": ["sl_c"] }
  ]
}
```

- **规范化（`server/apps/slides/model.ts`）**：最多 `MAX_SECTIONS = 50` 节、节名 ≤ 80 字；
  非法 / 重复节 id 自动重新生成；`slideIds` 里未知页 id 与跨节重复页丢弃，节内按 **deck 页序**排序；
  空节保留（用户可能刚新建）。旧 deck 没有 `sections` 完全兼容；非法 `sections` 整体丢弃。
- **严格校验（整稿 PATCH）**：服务层 `updateDeck()` 在写入前用 `sectionsError()` 校验——
  ≤50 节、节 id 合法且唯一、节名 1–80 字、`slideIds` 必须是真实存在的页且全局不重复；
  不合法返回 **400 `bad_sections`**，不写库、不递增 revision。整稿 PATCH 里**没有** `sections`
  字段等价于清除全部分节（整稿保存语义）。
- **与页操作联动**：`deleteSlide` 从分节里移除被删页（空节保留）；`reorderSlides` 后节内
  `slideIds` 跟随新页序；`duplicateDeck` 复制时把分节引用重映射到新页 id；`duplicateSlide`
  产生的新页不属于任何节（默认节）；新增页同样默认未分节。
- **前端纯函数**（`web/src/apps/office/slides/sections.ts`，无 React 依赖）：
  `sectionGroups(deck)`（分节顺序 + 最后的「未分节」默认组，`DEFAULT_SECTION_ID = "default"`）、
  `sectionIdOf` / `sortSectionSlideIds` / `normalizeSectionList` / `nextSectionName` /
  `createSection` / `renameSection` / `deleteSection`（释放页，不删页）/
  `assignSlideToSection`（拖拽进节/移出节）/
  `moveSlideInSection`（节内上移下移，同步整稿页序；无同节相邻页返回 null）/
  `sectionSummary`。
- **编辑器 UI**：左侧缩略图列表按节分组；节头 `data-testid="slides-section-header"`
  （可折叠 `slides-section-collapse`、重命名输入 `slides-section-name`、删除
  `slides-section-delete`、页数），空节显示可拖入提示；「＋ 节 / ＋ 新建节」
  （`slides-section-add` / `slides-add-section`）把当前页移入新节；缩略图可拖拽
  （`draggable`），拖到任意节容器（`slides-section-slides`）即改归属；未分节组
  `slides-section-default` 不可重命名/删除；摘要 `slides-section-summary`。
  所有修改走既有「本地即时修改 + 800ms 整稿 PATCH」链路，revision 语义不变。
- **HTML 导出按节分组**：`htmlSectionBlocks(deck)` 把页下标按节顺序分组，HTML 输出
  `<section class="deck-section" data-section-id data-section-name><h2 class="deck-section-title">`
  包裹；没有分节时保持旧的平铺结构（完全向后兼容）；不属于任何节的页输出「未分节」组，
  打印 CSS 隐藏节标题、不改变每页一张的分页。
- **PPTX 分节写入（Batch 5）**：导出时后处理在 `ppt/presentation.xml` 的 `p:extLst` 写入
  `p14:sectionLst`（节名 + `p14:sldId` 列表，未分页补「未分节」节，空节跳过并 warning，
  见 §2.25）；**（Batch 7）导入会反向还原分节**：解析 `p14:sectionLst` 的节名 + `sldId`，
  按 `p:sldIdLst` 映射成导入页序后写入 `deck.sections`（见 §2.28）。

### 2.21 表格合并单元格（Batch 4）

`table` 元素新增 `merges?: Array<{ r, c, rowspan, colspan }>`（锚点左上角，`rowspan/colspan ≥ 1`
且至少一个 > 1），与既有 `rows/header/colWidths/style` 平级，也接受 `data.merges` 嵌套写法：

- **规范化（宽松）**：`normalizeTableMerges(value, rows, cols)` 按表格实际行×列校验边界，
  越界、1×1、与已接受区域重叠的条目直接丢弃（读旧档 / 整稿保存不会写坏库）；最多
  `MAX_TABLE_MERGES = 120` 个合并区域。
- **严格校验（PATCH / 新增表格元素）**：`tableMergesError()` 对非整数、负 r/c、越界、1×1、
  重叠、超过 120 个都返回中文原因；服务层据此返回 **400 `bad_merges`**，不写库；
  `merges: null` 表示清除全部合并。
- **渲染**：`tableRenderGrid(data)` 生成「锚点带 rowspan/colspan + 覆盖格 null」的渲染网格；
  画布 / 缩略图 / 放映（`element-view.tsx`）用原生 `rowSpan` / `colSpan` 渲染，
  被覆盖格不再输出。
- **表格编辑器**：点击单元格 + Shift+点击对角单元格框选区域 → 「合并选区」
  （`slides-table-merge`）/「取消合并」（`slide-table-unmerge`），选区高亮、摘要
  `slide-table-merge-summary`；属性面板提供简化输入 `行/列/跨行/跨列`
  （`slide-table-merge-r|c|rowspan|colspan`）+ 「合并」`slide-table-merge-apply` /
  「取消合并」`slide-table-unmerge-apply` / 错误提示 `slide-table-merge-error`。
- **纯函数**（`web/src/apps/office/slides/table-editor.ts`）：`normalizeTableMerges` /
  `tableMergeError` / `tableMergeAt` / `tableCoveredCells` / `tableRenderGrid` /
  `tableSelectionRect` / `mergeSelection` / `unmergeSelection` / `mergeTableRect` /
  `unmergeTableCell` / `tableMergeSummary`；行列增删时 `reconcileMerges` 平移锚点并在
  合并区域内扩展 / 收缩跨度，收缩成 1×1 时丢弃。
- **PPTX 导出**：`tableExportPlan(rows, merges)` 生成锚点 + null 覆盖格，pptxgenjs 用
  `cell.options.rowspan/colspan` 写原生合并（被覆盖格从行数组省略）；**导入**读取
  `<a:tc>` 的 `gridSpan` / `rowSpan` / `hMerge` / `vMerge` 属性还原 merges（覆盖格以空字符串
  占位保持矩形），不再展开告警。
- **HTML 导出**：同一份 `tableExportPlan` 输出原生 `colspan` / `rowspan`，并带
  `data-merges="N"` 供测试 / 调试。

### 2.22 PPTX 图表导入（Batch 4）

`import.ts` 解析 `ppt/slides/slideN.xml` 里 `<p:graphicFrame>` 的 `<c:chart r:id>`，
经 slide rels 找到 `ppt/charts/chartN.xml`，解析 `c:chartSpace/c:chart/c:plotArea`：

- **类型**：`c:barChart` → `bar`、`c:lineChart` → `line`、`c:pieChart` → `pie`、
  `c:areaChart` → `area`、`c:scatterChart` → `scatter`、`c:radarChart` → `radar`；
  barChart + lineChart 混合 → `combo`（先柱后线）；3D 变体（`bar3DChart` 等）降级为平面图表
  并计 warning；饼图 3D / 环形图映射为 `pie`。
- **数据**：每个 `c:ser` 读系列名（`c:tx`）、分类（`c:cat` / 散点 `c:xVal`）、数值
  （`c:val` / 散点 `c:yVal`）、系列颜色（`c:spPr` 的 solidFill）；标签/系列数与 deck 上限
  （80 标签 × 12 系列）对齐。
- **标题 / 图例 / 数据标签**：`c:title` 的富文本 → `title`；`c:legend` 存在 → `legend: true`；
  `c:dLbls` 且 `c:showVal val="1"` → `dataLabels: true`（生成器默认写入的 `showVal=0` 不误判）。
- **位置尺寸**：`p:xfrm`（EMU→px、旋转、组合矩阵）与表格一致。
- **降级**：缺 rels、外链、缺 chart part、XML 无法识别、图表无 series → 生成同位置尺寸的
  **占位矩形**（`shape: rect`，主题 surface 填充 / accent2 描边）并写入按页聚合的中文
  warnings（如「第 2 页：图表关系缺失（已降级为占位矩形） 1 处」）；不会中断整份导入。
- **导出**：`scatter` 导出时按 pptxgenjs 要求把数据转换为「X 轴数值 + Y 系列」，修复旧版
  散点图导出 PPTX 内没有 `c:ser` 的问题；导出→导入往返可还原 7 种图表的数据/类型/标题
  （`combo` 仍降级为柱状图并警告，见 §8）。

### 2.23 讲义 / 备注页打印增强（Batch 4）

`web/src/apps/office/slides/print.ts` 在既有「每页一张幻灯片」之外新增两种打印版式，
顶栏打印按钮前的下拉选择 `data-testid="slides-print-mode"`（`PRINT_MODES`）切换：

| 模式 | 说明 | 额外控件 |
|---|---|---|
| `slides`（默认） | 每页一张幻灯片，缩放规则与 Round 3 **完全一致**（`printPageMetrics`） | 备注勾选 `slides-print-notes` |
| `handout` | 讲义：每页 1 / 2 / 4 / 6 张网格，可选每张下方附备注小字 | 每页张数 `slides-print-per-page`（1/2/4/6）+ 备注勾选 |
| `notes` | 备注页：每页一张幻灯片缩略图（≤55% 纸高）+ 备注全文占满剩余纸面 | —（备注固定显示） |

- **纯函数**：`handoutGrid(perPage)`（1→1×1、2→1×2、4→2×2、6→2×3）、
  `handoutPageMetrics(size, perPage, { includeNotes })`（网格单元尺寸 / 缩放 / 备注预留
  `HANDOUT_NOTES_RESERVE_PX`）、`planHandoutPages(slideCount, size, perPage, { includeNotes })`
  （分页 + 每张纸张坐标，左上角居中于网格单元）、`notesPageMetrics(size)`（缩略图 +
  备注区）、`printPlan(slideCount, size, { mode, perPage, includeNotes })` 统一返回
  `{ pageNumber, mode, cells, showNotes, handout?, notes? }[]`（编辑器打印层唯一布局数据源）、
  `printModeHint()`。
- **打印层**：`slides-print-mode` 决定结构——`slides` 保持旧 DOM（`slides-print-page` /
  `slides-print-notes-block`）；讲义输出 `slides-print-handout-page`（`data-per-page`）+
  `slides-print-handout-cell` + 可选 `slides-print-handout-notes`；备注页输出
  `slides-print-notes-page` + `slides-print-notes-page-notes`。打印层仍通过
  `createPortal` 渲染到 `document.body`，`window.print()` 后自动移除。
- **打印 CSS**（`slides.css` `@media print`）：`.slides-print-handout-per-2|4|6`
  网格（2/4 张两列、6 张三列两行）、`.slides-print-handout-cell` 居中定位、
  `.slides-print-notes-page` / `.slides-print-notes-page-notes` 备注页版式；
  每页 `break-after: page`、A4 横向、10mm 页边距不变。
- **HTML 导出不变**：仍输出 `data-notes` 备注区 + 「备注视图」工具栏开关 + `beforeprint`
  自动显示备注，Batch 3 行为完全保留（`buildHtml` 未改动该逻辑）。

### 2.24 PPTX 动画 / 切换写入（Batch 5，`pptx-post.ts`）

`server/apps/slides/pptx-post.ts` 是**零依赖 OOXML 后处理器**：在 pptxgenjs 产出 buffer 之后
自己解析 ZIP、改 XML、再重写 ZIP 中央目录，把 deck JSON 里的切换与元素动画真正写进 `.pptx`
（PowerPoint / WPS / Keynote 播放时会生效，元素仍是可继续编辑的原生对象）。

**零依赖 ZIP 读写**（`node:zlib` 的 `inflateRawSync` / `deflateRawSync`，无新增 npm 包）：

1. **读取** `openPptxZip()`：解析 EOCD / 中央目录 / local file header，支持 stored(0) 与
   deflate(8)，条目名大小写不敏感；ZIP64 / 加密条目中文报错；单条目与总量都有解压上限。
2. **重写** `writePptxZip()`：按原顺序重新生成 local header + 中央目录 + EOCD；
   **未修改的二进制条目逐字节保留原始压缩数据与 CRC**（图片/媒体不重新编码），
   **修改过的 XML 用 stored(0) 写入**（与 pptxgenjs 默认输出一致，导出文件仍可直接用文本
   工具/测试检查 XML）；新增条目计算标准 CRC32。
3. 写完后用同一读取器重新打开产物自检；任何异常（不是 ZIP、缺
   `ppt/presentation.xml`、XML 结构不符合预期…）都**回退为原始 buffer** 并返回中文
   warning（HTTP `x-office-warnings` / Agent 返回文本），导出本身不会失败。

**页面切换**（`transitionXml()`）：`none` 不写入；六种切换映射 OOXML 原生预设，统一带
`spd="med"` 与 `advClick="1"`（点击翻页）：

| deck `transition` | OOXML | 说明 |
|---|---|---|
| `fade` | `<p:fade/>` | 交叉淡入淡出 |
| `slide` | `<p:cover dir="l"/>` | 新页从右侧滑入覆盖旧页（近似 HTML `deck-slide`） |
| `zoom` | `<p:zoom dir="in"/>` | 放大进入 |
| `push` | `<p:push dir="l"/>` | 新页从右侧推入 |
| `wipe` | `<p:wipe dir="r"/>` | 从左向右擦除显示 |
| `cover` | `<p:cover dir="d"/>` | 从上方滑入覆盖（对应 HTML `deck-cover` 的向下位移） |

**元素动画**（`pptxAnimationPlan()` / `animationTimingXml()`）：时间轴语义与 HTML 导出完全一致
（进入 → 强调 → 退出，组内 order，`start = 上一项结束 + delay`），一页只写**一条**
PowerPoint 标准时间树：

```
p:timing > p:tnLst > p:par > p:cTn(tmRoot)
  > p:seq > p:cTn(mainSeq)
    > p:par > p:cTn(自动触发：delay=indefinite + onBegin/主序列)
      > 每个动画：p:par > p:cTn(delay=startMs) > p:par > 动画行(presetID/presetClass/...)
```

所有动画行都在幻灯片开始放映时**按时间轴自动播放**（无需逐次点击），与编辑器放映 /
演讲者视图 / HTML 导出行为一致。`delayMs` / `durationMs` 分别映射到时间节点的 `delay` / `dur`；
一页内 `cTn@id` 全局唯一。11 种 deck 动画 → PowerPoint 原生预设：

| deck `animation.type` | PowerPoint 预设（presetID / class） | 说明 |
|---|---|---|
| `fade` | Fade 10 / `entr` | 淡入 |
| `slideIn` / `flyIn` | Fly In 2 / `entr`（subtype 按 direction：上 1 / 右 2 / 下 4 / 左 8） | 从画布外飞入 |
| `zoomIn` | Zoom 23 / `entr` | 从 0 放大进入 |
| `pulse` | Grow/Shrink 6 / `emph` + `autoRev="1"` | 放大 14% 后自动回弹（近似脉冲） |
| `grow` | Grow/Shrink 6 / `emph` | 放大到 118% 并保持 |
| `turn` | Spin 8 / `emph` | 旋转 360° |
| `color` | Change Fill Color 1 / `emph`（文字元素用 Change Font Color 3） | 变到主题 accent2 再回弹 |
| `exitFade` | Fade 10 / `exit` | 淡出并隐藏 |
| `exitSlide` | Fly Out 2 / `exit`（方向同上） | 飞出画布外并隐藏 |
| `exitZoom` | Zoom 23 / `exit` | 放大到 4 倍后消失 |

形状与动画的对应关系靠**对象名**：导出时所有 pptxgenjs 形状都带 `objectName = 元素 id`，
后处理据此把 `p:spTgt@spid` 指向正确形状（pptxgenjs 的表格 `cNvPr id` 可能与其它形状重复，
后处理会为被动画引用的重复 id 分配唯一值）。**组合元素的动画不写入 PPTX**（组合导出时会
展开为独立元素，没有单一形状可承载组合动画），导出 warning 会提示取消组合后为子元素设置动画。
**（Batch 7）** 导入按同一套 `presetID` / `presetClass` / `spTgt@spid` 结构反向还原动画
（时间树解析、目标映射与 best-effort 规则见 §2.28）。

### 2.25 PPTX 分节写入（Batch 5）

导出时按 `DeckContent.sections` 在 `ppt/presentation.xml` 的 `p:extLst` 中写入 PowerPoint 2010
分节扩展（[MS-PPTX] 3.3）：

```xml
<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}">
  <p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">
    <p14:section name="开场" id="{…GUID…}"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section>
  </p14:sectionLst>
</p:ext></p:extLst>
```

- `p14:sldId@id` 取 `presentation.xml` 的 `p:sldIdLst` 顺序编号（256 起，与 deck 页序一一对应，
  由 `readSldIds()` 解析；幻灯片 part 路径通过 `ppt/_rels/presentation.xml.rels` 解析，
  不假设 `slideN.xml` 的编号 = 页序）；
- 节顺序 = `deck.sections` 顺序；节内页按 deck 页序；`id` 由 `sectionGuid()` 生成**确定性 GUID**
  （同一节名 + 序号稳定，满足 GUID 语法与文件内唯一）；
- **不属于任何节的页**自动补到末尾的「未分节」节，保证 PowerPoint 中所有页都有归属；
- **空节不写**（PowerPoint 分节至少需要一页），导出 warning 说明跳过了几个空节；
- 没有 `sections`（旧 deck）时不写 `sectionLst`，presentation.xml 与旧版本完全一致；
  重复写入检测：presentation.xml 已含 sectionLst 时抛错并由外层回退（不破坏文件）。

PPTX **导入自 Batch 7 起会反向还原分节**：`parseSectionsXml()` 解析 `p14:sectionLst` 的
节名与 `p14:sldId` 列表，按 `p:sldIdLst` 映射成导入页序后写入 `deck.sections`
（未知页 / 重复页 / 空节降级并 warning，见 §2.28）；`DeckContent.sections` 仍可随整稿 PATCH
在上传 / 编辑器链路维护。

### 2.26 演示录制（Batch 5，前端）

录屏是**纯前端能力**（不改服务端数据、不新增 HTTP 端点 / Agent 工具），拆成纯逻辑与 UI 两层：

- **纯函数** `web/src/apps/office/slides/recording.ts`（无 React / DOM，可 node:test 直接加载）：
  - 状态机：`idle → requesting → recording ⇄ paused → saving → idle`，任意阶段失败 →
    `error`，环境不支持 → `unsupported`；`requestRecording` / `beginRecording` /
    `pauseRecording` / `resumeRecording` / `stopRecording` / `completeRecording` /
    `failRecording` / `markRecordingUnsupported` / `tickRecording` 全部是幂等纯函数；
  - 计时：`recordingElapsedMs()` 由「已累计毫秒 + 当前片段起点」计算，暂停冻结、继续累计；
    `formatRecordingDuration()` 输出 `mm:ss` / `h:mm:ss`（非法/负值归零）；
  - 文件名：`sanitizeRecordingTitle()` 清洗 Windows/POSIX 非法字符、截断 80 字符，
    `recordingFileName()` 生成 `<标题>-演示录制-YYYYMMDD-HHmmss.webm`（文件名带演示标题）；
  - 编码：`RECORDING_MIME_CANDIDATES`（VP9+opus → VP8+opus → vp9 → vp8 → webm）+
    `pickRecordingMimeType()` 按浏览器支持挑选；
  - 兼容性：`recordingSupport()` 判断 Chromium 内核 / 安全上下文 / `MediaRecorder`，
    `recordingErrorMessage()` 把 `NotAllowedError` / `NotFoundError` / `NotReadableError` /
    `AbortError` / `TypeError` 翻译成可操作的中文（含 macOS/Windows 系统权限与 Electron 差异）。
- **React 装配** `recording-controls.tsx`：`useScreenRecorder(title)` 封装
  `getDisplayMedia({video,audio})` + `MediaRecorder`（`ondataavailable` 收集 chunk、`onstop`
  生成 Blob 并下载），录制中每 500ms 刷新计时；用户点浏览器「停止共享」等同点击停止。
  `RecordingControls` 两种形态：编辑器顶栏按钮（`data-testid="slides-record"`，空闲时开始、
  录制中点击停止）与放映 HUD 里的紧凑入口（`slides-record-hud`，与顶栏共用同一个录制会话）；
  提示条通过 `createPortal` 渲染到 `document.body`（`slides-record-banner`，z-index 盖过
  放映层），含状态文案 / 计时（`slides-record-timer`）/ 暂停继续（`slides-record-pause`）/
  停止保存（`slides-record-stop`）/ 错误与关闭（`slides-record-error` / `slides-record-dismiss`）。
- 录制的是**屏幕/窗口像素**：先点「录制」授权共享内容，再进入放映即可录下幻灯片与
  黑屏/激光笔等放映效果；停止后浏览器下载 WebM 视频（Electron 桌面端走同一浏览器下载链路）。
  录制文件不包含 PPTX 的切换/动画元数据（它是一段视频，不是可编辑演示）。
- **（Batch 8）** 在录屏基础上新增可选**摄像头画中画**（`getUserMedia` + canvas 合成 +
  `canvas.captureStream` + 麦克风音频），四角 / 三档大小可切换，摄像头不可用自动退回只录屏幕；
  不开启摄像头时完全保持本节的旧行为，详见 §2.30。
- **（Batch 14）录制剪辑**：停止录制后不再直接下载，而是进入 `trim` 剪辑态（原 Blob + 预览
  URL 保留在内存），支持 `<video>` 预览播放 / 暂停、起止滑杆（0.1s 步进、最少保留 0.5s）、
  当前选区时长、重置；确认后用 canvas 逐帧回放 + `captureStream(30)` + `MediaRecorder`
  重新编码成裁剪后的 WebM 下载（纯前端，不依赖服务端），取消 / 无能力时回退下载原始录制。
  详见 §2.43。

### 2.27 幻灯片 / 元素评论线程（Batch 6）

对标飞书演示的「幻灯片评论 / 元素评论」：评论以**独立表**保存，不进入 deck JSON、
**不写 deck、不推进 revision**（评论不会让演示变成「未保存」或触发 409），因此多人/Agent
评论与编辑器自动保存互不干扰。

**数据表**（`server/apps/slides/service.ts` 的 `ensureSlideCommentSchema`，slides 模块内
幂等 `CREATE TABLE IF NOT EXISTS`，不修改共享 `db.ts`；首次涉及评论的读写 / 删除时
惰性建表，同一连接只建一次）：

```sql
CREATE TABLE office_slide_comments (
  id         TEXT PRIMARY KEY,
  deck_id    TEXT NOT NULL,
  slide_id   TEXT NOT NULL,
  element_id TEXT,
  author     TEXT NOT NULL,
  body       TEXT NOT NULL,
  parent_id  TEXT,
  resolved   INTEGER NOT NULL DEFAULT 0,
  attachments_json TEXT,           -- Batch 13：评论图片附件 JSON（旧库由幂等 ALTER 补列）
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX office_slide_comments_deck ON office_slide_comments (deck_id, slide_id);
```

> Batch 13 起该表还有可空列 `attachments_json`（评论图片附件，见 §2.40）：旧库在
> `ensureSlideCommentSchema` 内按 `PRAGMA table_info` 检查后幂等 `ALTER TABLE ADD COLUMN`，
> 旧评论保持 NULL = 无附件。

- **线程语义**：根评论（`parent_id` 为空）承载整条线程的 `resolved`；回复只能挂在根评论下
  （不支持多级回复），自动继承父评论的 `slide_id` / `element_id`；回复**不支持单独 resolve**
  （返回 400 `bad_comment`）。
- **校验**：演示必须存在（404 `not_found`）、页必须属于该演示（404）、元素可选且必须存在于
  该页元素树（组合子元素也算，400 `element_not_found`）、正文 trim 后 1–**4000** 字
  （空 400 `bad_comment`、超长 400）、作者 ≤60 字（缺省「我」）、单份演示最多 **300 条**
  （含回复，400 `too_many_comments`）。
- **列表**：`GET /:id/comments` 只返回根评论线程（`replies[]` 按时间升序），线程按
  **deck 页序 → 创建时间 → id** 排序（历史孤儿页排在最后，不丢数据）；可选
  `?slideId=` 只看一页、`?resolved=0|1` 只看未解决/已解决线程。响应
  `{comments, total, unresolvedRoots, replies}`。
- **级联清理（服务端，与内容写入同一事务）**：
  - 删除页 → 该页全部评论（线程 + 回复）；
  - 删除元素（组合则含整棵子树 id）→ 这些元素的评论；
  - 彻底删除演示（`force`）→ 该演示全部评论；移入回收站**保留**评论（恢复后仍在）；
  - 整稿 PATCH（编辑器本地删页/删元素/撤销走整稿保存）→ 写入后清理指向已不存在
    页/元素的孤儿评论（删根评论连带回复）。
- **纯函数**（`web/src/apps/office/slides/comments.ts`，无 React / DOM 依赖，可单测）：
  `sortCommentThreads` / `groupCommentsBySlide`（按页分组 + 页标签 + 未解决数）/
  `unresolvedCountBySlide`（缩略图角标）/ `unresolvedRootCount` / `commentCount` /
  `slideCommentBadge` / `elementCommentMarkers`（元素标记，全部解决 → `resolved:true`）/
  `visibleCommentThreads`（本地过滤已删页/元素，保存前 UI 不显示孤儿线程）/
  `commentBadgeText` / `formatCommentTime`（今天 / 本年 / 跨年）/ `commentLocationLabel` /
  `slideElementIds` / `commentThreadTitle`。

**前端 UI（Batch 6）**：

| 锚点 | 说明 |
|---|---|
| `slides-comments-toggle` | 顶栏「💬 评论」按钮（带全部未解决数），打开/关闭右侧抽屉 |
| `slides-comments-panel` | 评论抽屉（`role="dialog"`）：`slides-comments-summary` 摘要、`slides-comments-refresh` 刷新、`slides-comments-close` 关闭、`slides-comments-list` 列表、`slides-comments-empty` 空态、`slides-comments-error` 错误 |
| `slides-comment-input` / `slides-comment-add` / `slides-comment-target` | 快捷发表：文本框 + 「发表评论」（Ctrl/Cmd+Enter），目标显示当前页 / 选中元素 |
| `slides-comment-group` / `slides-comment-group-jump` | 按页分组的容器（`data-slide-id`）与「跳到这一页」 |
| `slide-comment-thread`（`data-comment-id` / `data-resolved`） | 线程卡片：作者 / 时间 / 正文 / 状态 |
| `slides-comment-jump` | 点击正文跳转到对应页并选中元素（有 `elementId` 时） |
| `slides-comment-resolve` | 解决 / 重新打开线程（根评论） |
| `slides-comment-reply-toggle` / `slides-comment-reply-input` / `slides-comment-reply` | 回复入口、输入框与提交按钮 |
| `slides-comment-delete` | 删除评论（根评论级联回复；回复卡片上也有） |
| `slide-comment-reply` | 已发布的回复行 |
| `slides-comment-badge` | 缩略图右上角**未解决数**角标（`data-slide-id` / `data-count`） |
| `slide-comment-marker` | 画布元素评论标记（`data-element-id` / `data-resolved`；全部解决后 `class="… resolved"` 变灰） |

- 编辑器加载时并行拉取评论；每次发表 / 回复 / 解决 / 删除后重新 GET 列表并 toast；
  评论请求**不带 `expectedRevision`**，也不更新顶栏版本号。
- 状态与 revision 解耦：评论失败（网络/校验）只 toast，不影响 deck 的「已保存」状态。

### 2.28 PPTX 切换 / 元素动画 / 分节导入还原（Batch 7）

导入器在 `server/apps/slides/import.ts` 里补齐三类 OOXML 信息的**反向解析**（与
`pptx-post.ts` 的写入规则一一对应），全部是纯函数 + 逐页应用，零新增依赖：

- **页面切换**（`parseTransitionXml(slideXml)`）：读取 `<p:transition spd advClick advTm>`
  与第一个预设子元素，反向映射 6 种切换：

  | OOXML 预设 | deck `transition` | 说明 |
  |---|---|---|
  | `<p:fade/>` | `fade` | 交叉淡入淡出 |
  | `<p:cover dir="l"\|"r"/>` | `slide` | 滑动（新页覆盖旧页） |
  | `<p:cover dir="d"\|"u"/>` | `cover` | 从上方滑入覆盖 |
  | `<p:zoom dir="in"/>` | `zoom` | 放大进入 |
  | `<p:push dir="…"/>` | `push` | 推入（模型不保存方向） |
  | `<p:wipe dir="…"/>` | `wipe` | 擦除（模型不保存方向） |

  `spd` 解析返回但模型不保存（导出统一 `med`）；`advClick` 缺省 true；`advTm` 以毫秒返回。
  无法识别的预设（`split` / `circle` / `zoom out`…）→ 该页 `transition:"none"` + 中文 warning。

- **元素动画**（`parseTimingXml(slideXml)`）：深度配对扫描时间树里所有带
  `presetID/presetClass/presetSubtype` 的 `<p:cTn>` 动画行（忽略自闭合行为 cTn），读取
  `p:spTgt@spid`、外层包裹 cTn 的 `delay` 累加（绝对开始时间）、行为 cTn 的 `dur`、
  `autoRev` 与 Fly In/Out 坐标方向，反向映射 11 种动画：
  - 进入：Fade 10 → `fade`；Fly In 2 → `slideIn`（左右方向）/ `flyIn`（上下方向）；
    Zoom 23 → `zoomIn`；
  - 强调：Grow/Shrink 6（`autoRev="1"` → `pulse`，否则 `grow`）、Spin 8 → `turn`、
    Change Fill/Font Color 1/3 → `color`；
  - 退出：Fade 10 → `exitFade`、Fly Out 2 → `exitSlide`、Zoom 23 → `exitZoom`；
  - 未知预设保留解析结果但 `type=undefined`，聚合成中文 warning 后忽略；单页时间树超过
    `PPTX_MAX_TIMING_ANIMATIONS = 500` 条时只解析前 500 条并 warning。

- **时间轴重建**：一页动画按时间树出现顺序重新编号 `order = 0..n-1`；
  `delayMs = max(0, 本次绝对开始 − 上一项结束)`、`durationMs = 行为 dur`
  （`autoRev` 动画 ×2 折算回总时长，如 pulse/color），因此导出 → 导入 → 再导出保持同一
  时间轴（串行模型；PowerPoint 的「与上一项同时」并行编排会退化为串行）。
- **目标映射（best-effort）**：导出时 `pptx-post` 把 `p:spTgt@spid` 指向元素对应形状，
  导入先读 slide XML 顶层形状 `p:cNvPr@id` 的文档顺序，按「spid 顺序 ↔ 导入元素顺序」
  一一映射。形状数与导入元素数一致时精确（组合在导出 / 导入两侧都展开为叶子元素，因此
  同样成立）；不一致（SmartArt / OLE 被跳过、第三方组合等）时按顺序尽力匹配前 N 个并写
  中文 warning。同一元素有多段动画时模型只存单段，按 **进入 > 强调 > 退出** 保留一个，
  其余计入 warning。
- **分节**（`parseSectionsXml(presentationXml)`）：解析 extLst 里的 `p14:sectionLst`
  （节名 XML 实体还原 + `p14:sldId@id` 列表），再经 `p:sldIdLst` + presentation rels 把
  `sldId` 换算成导入页序，挂到 `deck.sections`（`normalizeSections` 校验 / 补 id / 按页序
  排序）。未知 sldId、跨节重复页、空节、缺名节、超过 50 节都会降级并聚合中文 warning；
  导出器补在末尾的「未分节」节会还原为「页不属于任何节」（保证导出→导入 round-trip）；
  没有分节扩展的旧 PPTX 完全不产生 warning。
- **与导出的 round-trip**：`buildPptx`（默认开启后处理）→ `parsePptx` 可还原
  `transition`、11 种 `animation`（类型 / 方向 / 时长 / 延迟 / 顺序）与 `sections`
  （名称 + 页归属）。切换速度（spd）与 PowerPoint 里逐次点击的复杂时间树不在模型内，
  按 best-effort 处理（见 §8.6）。
- **工具 / API / 前端**：`POST /api/office/slides/import` 响应新增
  `stats {slides,transitions,animations,sections}`；`slides_import_pptx` 返回文本补充
  「已还原：切换 n 处 / 动画 n 个 / 分节 n 个」；前端 `importStatsSummary()` 在 toast 与
  警告弹窗中显示同一摘要（`data-testid="slides-import-stats"`）。

### 2.29 演示 AI 助手（Batch 8）

接 Heron 已配置模型（与文档 AI / 表格 AI 同一套解析：`getModels` / `resolveModel` /
`store.hasApiKey` / `hasProviderEnv`；`pi.ts` / `providers.js` 一律**惰性 import**，避免
connector / plugin registry 的循环依赖）。AI 只读取当前 deck 的**已保存内容**，生成结果先在
前端预览，用户确认后才通过正常的编辑端点落库，因此 **AI 请求本身不写 deck、不推进 revision**。

**端点** `POST /api/office/slides/:id/ai`：

```jsonc
// 请求
{
  "action": "outline",           // outline | notes | designTips | summary
  "topic": "Q4 经营复盘",          // outline 必填（≤200 字）
  "pages": 8,                    // outline 期望页数（1–20，缺省 8）
  "maxPages": 12,                // 可选上限（与 pages 取较小值）
  "slideId": "sl_xxx",           // notes / designTips：当前页（缺省第一页）
  "instruction": "面向管理层"       // 可选额外要求（≤500 字）
}
// outline 成功响应
{
  "ok": true, "action": "outline", "model": "deepseek-chat",
  "text": "1. 封面（封面）\n2. 现状（标题和内容）\n   - 营收增长…",
  "slides": [
    { "title": "封面", "bullets": [], "layout": "title" },
    { "title": "现状", "bullets": ["营收增长", "成本下降"], "layout": "title_content" }
  ],
  "slideId": "sl_xxx"
}
// notes / designTips / summary：{ ok:true, action, text, model, slideId }
// 失败：{ ok:false, code, error }（中文）
```

| 动作 | 生成内容 | 失败/边界 |
|---|---|---|
| `outline` | 主题 + 期望页数 → JSON 大纲（标题 / 要点 / 版式） | 空主题 400 `ai_empty`；模型输出无法解析出 JSON 数组 502 `ai_bad_output` |
| `notes` | 当前页标题 / 要点 / 已有备注 → 3–5 句演讲备注（纯文本 ≤400 字） | 无当前页 400 `ai_empty` |
| `designTips` | 当前页元素摘要（类型 / 文本摘要 / 位置尺寸）→ 3–6 条设计改进建议（Markdown 列表） | 无当前页 400 `ai_empty` |
| `summary` | 整稿页标题列表（最多 60 页）→ 一段摘要 + 三条改进建议 | 空演示 400 `ai_empty` |

- **输入 / 输出上限**：提示词用户消息合计 **≤20,000 字符**（超长截断）；`temperature 0.2`；
  单次超时 **30 秒**（超时 502 `ai_timeout`）；输出清洗后 ≤20,000 字符；大纲最多 **20 页**，
  每页标题 ≤200 字、要点 ≤10 条 / 每条 ≤200 字。
- **状态码**：未配置模型 / 无 API Key → **400 `ai_unavailable`**（「请先在设置 → 模型…」）；
  非法动作 → 400 `ai_bad_action`；`slideId` 不属于该演示 → 400 `ai_bad_slide`；演示不存在 → 404；
  上游失败 → 502 `ai_failed`；超时 → 502 `ai_timeout`；大纲畸形 → 502 `ai_bad_output`。
- **大纲容错解析（`parseSlidesOutline`，服务端纯函数）**：
  1. 直接解析 JSON 数组，或 `{slides:[…]}` / `{pages:[…]}` / `{outline:[…]}` / `{items:[…]}` 对象；
  2. 失败时从文本中提取**第一个括号配平的 JSON 数组**（跳过字符串里的括号/转义），
     因此「好的，以下是大纲：```json […] ```」这类前后带解释文字、代码围栏的输出也能解析；
  3. 再失败尝试逐行 JSON 对象（JSON Lines）；
  4. 仍失败返回 `undefined` → HTTP 502 `ai_bad_output`。
  逐页清洗：标题去空白/截断，要点丢弃非字符串与空项，版式解析为 8 种合法 id
  （显式 id / 中文名都接受；缺省或非法时第一页补 `title`、其余补 `title_content`）；
  标题与要点都为空的条目跳过；超过 20 页截断。
- **服务端上下文纯函数**（`server/apps/slides/ai.ts`）：`slideContextForAi(deck, index)`
  （页序 / 总页数 / 版式 / 标题 / 要点 / 备注 / 元素统计与元素摘要行）、
  `deckSlidesForAi(deck)`（整稿页标题 + 最多 3 条要点）、`slideElementLines` / `slideTitleOf` /
  `slideBulletsOf`；提示词构造 `buildSlidesAiPrompt`、输出清洗 `cleanAiOutput`、
  页数归一 `resolveOutlinePageCount`、大纲格式化 `formatOutlineText` 全部可单测。
- **可注入 runner**：`runSlidesAi(store, input, runner?)` 的第三参数与模块级
  `setSlidesAiRunner(runner)`（**仅供测试**）都可以替换模型调用；fake runner 覆盖成功 /
  上游失败 / 超时哨兵 / 畸形 JSON，测试不触网。
- **前端面板**（`web/src/apps/office/slides/ai.ts` 纯逻辑 + `ai-panel.tsx` 展示 +
  `editor.tsx` 状态）：

  | 锚点 | 说明 |
  |---|---|
  | `slides-ai-toggle` | 顶栏「✨ AI」按钮（`aria-expanded`），打开 / 关闭面板 |
  | `slides-ai` | 右侧 AI 面板（`role="dialog"`，`slides-ai-close` 关闭） |
  | `slides-ai-actions` / `slides-ai-action-<action>` | 四个动作按钮（outline / notes / designTips / summary） |
  | `slides-ai-context` | 当前页说明「第 X / N 页 · 版式」 |
  | `slides-ai-topic` / `slides-ai-pages` | 大纲主题（≤200 字）与期望页数（1–20） |
  | `slides-ai-instruction` | 可选额外要求（≤500 字） |
  | `slides-ai-run` / `slides-ai-loading` / `slides-ai-error` | 生成按钮 / 加载态 / 中文错误（含未配置模型提示） |
  | `slides-ai-result` / `slides-ai-preview` / `slides-ai-model` | 结果区 / Markdown 预览（先转义再渲染）/ 模型名 |
  | `slides-ai-outline` / `slides-ai-outline-page` | 结构化大纲列表（每页标题 + 要点） |
  | `slides-ai-append` | 「追加为新页面」：**逐页**调用现有 `POST /:id/slides`（版式 + 标题 + 要点），每页正常 revision +1，按当前页之后顺序插入；中途失败保留已追加页并提示 |
  | `slides-ai-apply-notes` | notes 结果「填入当前页备注」（本地修改 + 自动保存，备注 ≤4000 字） |
  | `slides-ai-copy` | 复制结果（大纲复制结构化文本；建议/摘要复制纯文本） |

- 打开面板 / 执行动作前会先 `flushSave` 未保存的编辑，保证服务端上下文与用户看到的内容一致；
  AI 失败只 toast / 面板报错，不影响 deck 的「已保存」状态与 revision。
- **演示 AI 不暴露 Agent 工具**：Agent 如果需要生成演示内容，仍走 `slides_create` /
  `slides_add_slide` / `slides_add_elements` 等既有工具；AI 面板是编辑器内的人类交互能力。

### 2.30 录制摄像头画中画（Batch 8）

在 Batch 5 录屏基础上增加可选的**摄像头画中画（PiP）**：不开启摄像头时完全走旧链路
（`getDisplayMedia` 屏幕流直接交给 `MediaRecorder`），行为与 Batch 5 一致；开启后录制链路为：

```text
getDisplayMedia 屏幕流 ─┐
getUserMedia 摄像头流 ──┼→ 隐藏 <video> 解码 → <canvas> 每帧绘制（屏幕铺满 + 圆形摄像头小窗）
getUserMedia 麦克风 ────┘                                   ↓
                              canvas.captureStream(30) + 音频轨 → MediaRecorder → .webm 下载
```

- **纯函数**（`web/src/apps/office/slides/recording.ts`，无 React / DOM，可 node:test 直接加载）：
  - `pipLayout(canvasW, canvasH, corner, size)`：计算摄像头小窗矩形。宽度 = 画布宽 × 档位比例
    （小 0.18 / 中 0.24 / 大 0.30），高度按 **4:3** 推导，超过画布高 **42%** 时等比缩小；
    四角留边 = 画布短边 2%（至少 8px）；非法画布尺寸回退 1280×720，返回非负整数矩形；
  - `composeFrame(canvasW, canvasH, corner, size)`：返回合成帧目标（屏幕铺满 + 摄像头小窗 +
    圆形半径 + 白色描边宽度），只做几何计算、不真正绘制；
  - `cameraConstraints(options?)`：`getUserMedia` 约束（默认 1280×720 / 30fps / 不请求音频）；
  - `recordingMime(isSupported, {hasAudio})`：按有无音频选择 WebM MIME（无麦克风时跳过 opus 候选）；
  - `normalizePipCorner` / `normalizePipSize` / `normalizeCameraSettings` / `cameraErrorMessage`；
  - 常量：`PIP_CORNERS`（右下/左下/右上/左上）、`PIP_SIZES`（小/中/大）、`PIP_CORNER_LABELS`、
    `PIP_SIZE_LABELS`、`PIP_SIZE_RATIOS`、`PIP_ASPECT`、`PIP_MAX_HEIGHT_RATIO`、`PIP_MIN_MARGIN`、
    `DEFAULT_CAMERA_SETTINGS`（默认关闭 / 右下 / 中）、`CAMERA_FALLBACK_MESSAGE`、
    `MICROPHONE_FALLBACK_MESSAGE`。
- **React 装配**（`recording-controls.tsx`）：`startPipComposition()` 用两个隐藏 `<video>`
  解码屏幕与摄像头流，`requestAnimationFrame` 每帧把屏幕画面铺满 canvas，再把摄像头按
  `composeFrame` 计算的圆形区域 `clip()` + `object-fit: cover` 绘制到角落，并在小窗外画
  白色描边；`canvas.captureStream(30)` 产出视频轨，音频优先取麦克风、没有麦克风时保留屏幕音频，
  最后 `new MediaRecorder(composedStream)`。停止时同时关闭 canvas 轨道、原始屏幕/摄像头/麦克风流与
  rAF 循环，避免采集指示灯常亮。
- **降级与中文提示**：摄像头权限被拒 / 无摄像头 / 被其它程序占用 → 提示 `cameraErrorMessage`
  并**自动退回只录屏幕继续录制**（不阻断）；麦克风不可用 → 提示「录制视频将没有声音」后继续；
  画布不支持 2D → 提示后退回只录屏幕。
- **控件**（data-testid 细化）：

  | 锚点 | 说明 |
  |---|---|
  | `slides-record-camera` | 摄像头控件容器（`data-enabled="1|0"`） |
  | `slides-record-camera-toggle` | 摄像头画中画开关（录制中禁用修改） |
  | `slides-record-camera-options` | 位置 / 大小选项容器（开启且未录制时显示） |
  | `slides-record-camera-corner-<corner>` | 四角按钮（`bottomRight` / `bottomLeft` / `topRight` / `topLeft`） |
  | `slides-record-camera-size-<size>` | 三档大小按钮（`small` / `medium` / `large`） |
  | `slides-record-camera-live` | 提示条上的「📷 画中画」徽标（只有真实合成成功时显示） |
  | `slides-record-banner` / `slides-record-timer` / `slides-record-pause` / `slides-record-stop` | 沿用 Batch 5 的全局提示条与暂停 / 停止控件 |

- 录制中隐藏位置/大小选项（避免录制中途切换导致画面跳变），只保留提示条 + 暂停/停止；
  放映 HUD 里提供紧凑开关，与顶栏共用同一个录制会话。录制产物仍是**像素级 WebM**，
  不包含 deck 的切换/动画元数据，也不写入服务端（见 §8.7 限制）。

### 2.31 演讲者多屏（Batch 9，前端）

演讲者视图的**观众窗口**从「跟随当前屏」升级为「放到指定屏幕」：全部是浏览器
Window Management / Screen API 的前端能力，不新增 HTTP 端点、不写任何数据、不推进 revision。

- **屏幕检测**（纯函数在 `web/src/apps/office/slides/presenter.ts`，无 React / DOM）：
  - `screensFromWindowScreen(window.screen, { extended? })`：不依赖权限的同步估计——
    `isExtended = true` 时返回「主屏（0,0）+ 当前屏（`availLeft/availTop`）」两块，
    当前在主屏时估计副屏在右侧；未扩展时只返回一块（宽高默认 1920×1080）；
  - `normalizeAudienceScreens(screenDetails.screens)`：解析 Window Management API 的
    真实屏幕列表（`label` / `isPrimary` / `left` / `top` / `width` / `height` / `avail*`），
    过滤宽高非法的项、缺 `avail*` 时用 `left/top/width/height` 兜底、没有主屏标记时
    把第一块视为主屏、最多保留 8 块；
  - `presenter-view.tsx` 先用 `window.screen` 给出即时结果；`window.screenDetails`
    可用（用户已授权）时异步 `getScreenDetails()` 换成真实列表，并监听 `screenschange`
    实时刷新（权限被拒绝时保留估计值，功能不中断）。
- **屏幕选择**：`chooseAudienceScreen(screens, preference)`——`auto` 优先副屏（观众窗口
  不与演讲者控制台挤在同一块屏）、`primary` 主屏、`secondary` 第一块非主屏（单屏时回退
  主屏）；`nextScreenIndex(current, count)` 供 `M` 键循环切换。
- **窗口定位**：`audienceWindowFeatures(screen, extra?)` 生成 `window.open` features
  （`popup=yes` + `width/height` + 目标屏 `left/top`，屏幕尺寸下限 320×240，可覆盖尺寸 /
  追加 `fullscreen=yes`）；popup 打开后 `placeAudienceWindow()` 再 `moveTo/resizeTo`
  校正（部分浏览器忽略跨屏 `moveTo`，此时 features 已经把它开在目标屏上），并尝试直写
  `outerWidth/outerHeight` 兜底（标准里两者是只读属性，写入失败静默忽略）。
- **全屏**：控制台按钮 / `F` 在真实用户手势内对观众窗口的 `documentElement`
  调用 `requestFullscreen()`，再按一次 `exitFullscreen()`；跨窗口请求可能被浏览器策略
  拒绝，此时给中文提示，可在观众窗口内按 `F` 或 `F11` 重试；观众窗口自己按 `F`
  也能切换（这里的按键是真实用户手势，成功率最高）。
- **控制台状态**：演讲者控制台「观众窗口」区（`.slides-presenter-audience-screen`）显示
  屏幕状态文本 `data-testid="slides-audience-screen"`（带 `data-screen-mode` /
  `data-screen-count` / `data-screen-index` / `data-screen-fullscreen` 便于测试）、
  屏幕下拉 `data-testid="slides-audience-screen-select"`（自动 / 主屏 / 副屏）、
  全屏按钮 `slides-audience-fullscreen`、移到下一屏 `slides-audience-screen-next`、
  提示 `slides-audience-screen-hint`；`M` 键与按钮共用同一逻辑（单屏时提示不动作）。
- **与既有同步 / 清理集成**：跨窗口页码 / 黑屏 / 激光 / 计时仍走
  `BroadcastChannel("heron-slides-presenter")` + `window.postMessage`；Esc 或「退出放映」
  关闭观众窗口、卸载 `createRoot`、广播 `exit` 并清理黑屏 / 激光 / 计时状态；
  popup 被拦截（`window.open` 返回 null）时自动退化为同窗口演示者布局
  （`.slides-presenter-inline`）。
- **纯函数 / 常量**：`AUDIENCE_SCREEN_PREFERENCES`、`AUDIENCE_SCREEN_PREFERENCE_LABELS`、
  `AudienceScreenPreference`、`AudienceScreen`、`normalizeAudienceScreens`、
  `screensFromWindowScreen`、`chooseAudienceScreen`、`nextScreenIndex`、
  `audienceWindowFeatures`、`audienceScreenLabel`、`audienceScreenStatus`；
  快捷键 `F`（`toggle-audience-fullscreen`）/ `M`（`move-audience-screen`）定义在
  `presentation.ts` 的 `PRESENTATION_KEYS` / `resolvePresentationKey` 中。
- **限制**（见 §8.8）：`screenDetails` 需要用户授权与安全上下文；部分浏览器禁止脚本
  跨屏移动或跨窗口全屏；坐标以浏览器上报的 CSS 像素为准。

### 2.32 拖拽排序（Batch 9，前端）

左侧缩略图列表与动画时间轴面板都支持**拖拽重排**。纯函数集中在
`web/src/apps/office/slides/drag-reorder.ts`（无 React / DOM，可 node:test 直接加载）：

- **缩略图（HTML5 DnD）**：
  - 同节内拖拽只调整整稿页序；拖到别的分节 = 移入目标节（可指定节内位置），
    拖到分节标题 / 空白区域 = 追加到该节末尾；没有分节时等价于一个「未分节」列表；
  - 拖拽中的缩略图半透明（`.slide-thumb.dragging`），落点显示上 / 下高亮指示线
    （`data-drop-position="before|after"`），分节容器高亮落点，`data-dragging` 标记
    拖拽子项；原有上移 / 下移按钮保留；
  - `reorderSlides(list, from, to)`：把 `list[from]` 移到最终下标 `to`（越界钳制；
    非法 / 原地下标返回新数组的 no-op）；`moveSlideToSection(sections, slideId,
    targetSectionId, targetIndex)`：从所有节移除后插入目标节（`null` = 移出分节、
    回到「未分节」，不记录节内顺序）；
  - `dragSlideTo(deck, slideId, target)`：返回 `{ deck, changed, fromSectionId,
    toSectionId, crossSection, order }`——同节内重排只改页序（`crossSection = false`），
    跨节移动同时改分节成员与整稿页序（`crossSection = true`）；目标节为空时追加到
    整稿末尾；非法目标返回 `changed: false`。
- **保存链路（revision 语义不变）**：
  - 拖拽前先落盘未保存的编辑（`flushSave()`），本地**乐观应用**新顺序（`pushHistory()`），
    再按类型写服务端：同节重排 → 既有 `POST /api/office/slides/:id/slides/reorder`
    （服务端 `reconcileSections` 跟随新页序，分组成员关系不变）；跨节移动 → 整稿
    `PATCH /:id`（分节存在 deck JSON 里）；两者都带 `expectedRevision`，
    **一次拖拽 = 一次写请求 = revision +1**；
  - 失败**回滚**：非 409 失败恢复拖拽前的 deck、保存状态置 `error`，toast 中文
    「幻灯片重排失败，已恢复原顺序」；409 走统一冲突重载（原顺序不会被旧 revision
    覆盖）；`slideDragBusyRef` 防止连续放下触发并发写。
- **动画时间轴**：整行可拖拽，`reorderTimelineRows(rows, from, to)` 只在
  「进入 / 强调 / 退出」**同一分组内**接受重排；跨组落点标红（`drop-blocked`）并给
  中文提示（跨组会破坏「分组优先」的播放语义，因此返回 `blocked: true`）；接受后把
  order 重写为连续 0..n-1、重算 `sequence` / `groupPosition` / `startMs`，交给
  `applyTimelineOrder` 走与上移 / 下移完全相同的「整稿自动保存 + expectedRevision」链路。
- **失败回滚 / 兼容**：纯函数不修改入参（全部返回新对象）；没有分节的旧 deck、
  order 稀疏的手工数据都能直接拖拽；数据格式与 Batch 4 分节、Batch 3 时间轴完全一致，
  不新增端点 / 工具（工具数仍 26，工具 spec 预算见 §4）。

### 2.33 母版占位符内容继承（Batch 10）

母版（布局）从「只有样式」升级为「有占位符区域」：`DeckContent.layouts[layout].placeholders`
保存 `title` / `body` / `footer` 三类占位符的 `{x,y,w,h,textStyle?}`，坐标统一以
**960×540 设计画布 px** 存储，应用 / 导出时按当前画布尺寸等比缩放（`scalePlaceholderBox`）。

- **内置默认**：`DEFAULT_LAYOUT_PLACEHOLDERS` 为 8 个版式都给出 title/body 默认框，几何与
  版式引擎生成的标题/正文文本框完全一致（因此内置页面视觉不变）；`footer` 只在数据模型里保留，
  新建页 / 切换版式只自动创建 title/body（后续版本再扩展页脚元素）。
- **新建页（含模板 / AI 追加页）**：`createSlide` → `createLayoutElements` 给标题与正文文本框
  打上 `placeholder:"title" | "body"` 标记，并用该版式的有效占位符框覆盖几何；
  `titleStyle` / `bodyStyle` 照旧继承，占位符 `textStyle` 可再覆盖字号/颜色/加粗/对齐/行高。
- **切换版式（保留内容）**：`switchLayoutPlaceholders(slide, layout, style, size)`：
  已有占位符元素的**文字不动**，只更新为新版式占位符的位置尺寸与样式；旧 deck（无标记）会把
  第一个有文字的文本元素认作 title、下一个认作 body；仍缺少的角色（空白页切内容版式）自动创建
  一个空占位符文本元素；装饰条 / 图片 / 表格 / 图表等其它元素完全不动；服务端 `updateSlide`
  与编辑器 `patchSlide` 都调用同一套语义。
- **样式继承与解除**：整稿读取 / 保存时（`normalizeDeck` → `applyPlaceholderInheritance`）
  带标记的文本元素重新套用布局 `titleStyle/bodyStyle` + 占位符 `textStyle` ——
  因此**编辑占位符文本时保持布局样式**（编辑器保存的 paragraphs 即使不带样式也会被重新物化）；
  用户在属性面板显式修改文字样式 / 段落样式时，编辑器移除 `placeholder` 标记（解除继承），
  之后保存的显式样式不会被覆盖。
- **删除不重建**：删除占位符元素后，读取 / 整稿保存 / 自动保存都不会自动重建
  （只有「新建页 / 切换版式」会补缺失角色；切换版式时该角色缺失才会补一个空占位符）。
- **布局编辑面板**：`slides-layout-editor` 新增「占位符位置与尺寸」区
  （`data-testid="slides-layout-placeholders"`）：title/body 开关
  （`slides-layout-placeholder-title` / `slides-layout-placeholder-body`）与
  x/y/w/h 数字输入（`slides-layout-placeholder-title-x|y|w|h`、`slides-layout-placeholder-body-x|y|w|h`）；
  关闭某角色 = 使用内置默认位置。PATCH 布局端点的 `placeholders` 支持局部合并、
  角色传 `null` 移除、字段传 `null` 恢复默认、越界数值返回 400 `bad_layout_field`。
- **PPTX 导出 / 导入**：导出时占位符文本元素设置 pptxgenjs `placeholder` 选项
  （`HERON_TITLE` / `HERON_BODY`，同时母版用自定义占位符框定义 `p:ph type="title|body"`），
  PowerPoint 中文本会继承版式占位符位置；导入时 `p:ph`（title/ctrTitle/body/subTitle）
  反向映射为元素 `placeholder` 标记。旧 deck 没有占位符标记时保持 Batch 9 及之前的绝对文本框行为。

### 2.34 元素超链接 / 动作（Batch 10）

`SlideElement.link` 支持两种动作（顶层元素生效；组合子元素上的链接在规范化时剥离）：

```ts
type ElementLink =
  | { kind: "slide"; slideId: string }   // 跳转到同一份演示的另一页（slideId 必须真实存在）
  | { kind: "url"; url: string };        // 仅 http(s)://，≤2000 字符
```

- **上限 / 校验**：每页 ≤ **20** 个带链接元素（`MAX_LINKED_ELEMENTS_PER_SLIDE`）、
  全 deck ≤ **200** 个（`MAX_LINKS_PER_DECK`）、URL ≤ **2000** 字符（`MAX_LINK_URL`）；
  宽松规范化（读取旧档 / 整稿保存）会丢弃指向不存在页的跳转链接、非 http(s) 网址与超限链接；
  显式写入（新增元素 / PATCH 元素 / Agent 工具）则严格校验：非法链接 **400 `bad_link`**、
  超限 **400 `too_many_links`**，中文错误信息包含目标页 / URL 原因。
- **数据兼容**：旧 deck 没有 `link` 字段完全兼容；链接只是 `content_json` 中元素上的字段，
  **无 schema 迁移**，不影响 revision 语义（写链接与其它元素写入一样 revision +1）。
- **属性面板**：单元素选中时显示「链接」区 `data-testid="slide-link"`：
  `slide-link-kind`（无 / 跳转到某页 / 打开网址）、`slide-link-slide`（deck 页下拉）、
  `slide-link-url`（失焦 / 回车提交，非法 URL 给 `slide-link-error` 中文提示）、
  `slide-link-summary`（中文摘要）；占位符元素额外显示 `slide-placeholder-hint`。
- **画布 / 放映**：画布元素显示 `slide-link-badge`（🔗 角标，title 显示链接摘要）；
  放映模式（含演讲者视图 / 独立观众窗口）点击命中带链接元素 → 跳页链接直接切页
  （观众窗口广播回演讲者窗口），URL 链接 `window.open(..., "_blank", "noopener,noreferrer")`；
  点击处理 `stopPropagation`，不影响键盘翻页 / 黑屏 / 激光笔等既有行为（纯逻辑
  `hitTestElementLink` 在 `links.ts`，按 z 从高到低命中）。
- **HTML 导出**：带链接的顶层元素包 `<a class="slide-link" data-link-kind="slide|url">`；
  跳页链接 `href="#slide-N"`（每页 `<section id="slide-N">` 锚点），URL 链接原样输出并带
  `target="_blank" rel="noopener noreferrer"`；`resolveHtmlLinkHref` 保证失效目标不生成链接。
- **PPTX 导出 / 导入**：pptxgenjs 原生 `hyperlink` 写入文本（每个 run）/形状/图片：
  URL 用 `{url}`（外部 hyperlink 关系）、跳页用 `{slide:n}`（`ppaction://hlinksldjump`）；
  表格 / 图表 / 组合的元素级链接无法写入，导出时通过 `x-office-warnings` 给中文 warning
  （链接仍保留在在线演示中）。导入时解析 `p:cNvPr` / `a:rPr` 上的 `a:hlinkClick`：
  `rId → slide part → 导入页序 → 真实 slideId`（整稿规范化后回填），URL 关系直接还原。

### 2.35 隐藏幻灯片（Batch 11）

`Slide.hidden?: boolean` 是页面级布尔字段（旧 deck 没有该字段完全兼容，缺省 = 显示）。
隐藏页在编辑器里**仍然显示、可编辑、可排序**（缩略图变灰 + 斜纹 + 眼睛角标），
但在**放映 / 打印 / 讲义 / 备注页 / HTML 导出**里会被跳过；PPTX 导出会写成
PowerPoint 原生隐藏页。

- **规范化**：只有显式 `hidden: true` 才写字段；`false` / 缺失 / 非布尔值都不写
  （规范形状保持「缺省即显示」，撤销与整稿 PATCH 语义简单：删字段 = 显示）。
  隐藏状态随 `cloneDeck` / 复制页 / 复制整稿保留，重排 / 删除页不会串页。
- **服务 / HTTP**：`PATCH /api/office/slides/:id/slides/:sid {hidden:true|false}`
  （非布尔值 400 `bad_hidden`，不写库、不推进 revision）；批量隐藏走**整稿 PATCH**
  `{deck}`（一次写多页，revision 只 +1）；`reorder` / 复制 / 导入的 hidden 语义不变。
  `GET /:id` 与列表的 `meta.hidden` 会给出隐藏页数量。
- **Agent 工具**：`slides_update_slide` 新增 `hidden` 参数（`true` 隐藏、`false` 显示），
  `slides_get_deck` 输出「隐藏页（N 页）：第 x、y 页」摘要并在页行标「已隐藏」；
  `slides_reorder_slides` 不变。
- **前端**（`web/src/apps/office/slides/hidden.ts` 纯函数，无 React / DOM 依赖）：
  `isHiddenSlide` / `visibleSlides` / `hiddenSlides` / `hiddenSlideCount` /
  `visibleSlideCount` / `toggleSlidesHidden` / `showAllHiddenSlides` /
  `presentationStartIndex` / `hiddenBadgeLabel` / `hiddenEyeIcon` / `hiddenDataAttr`。
  - 缩略图：每个缩略图右上角眼睛按钮（`slide-hidden-toggle`，`data-hidden`）单页切换；
    隐藏页显示斜纹遮罩 + `slide-hidden-badge`（`🚫 隐藏`），缩略图整体变灰；
  - **多选批量**：Ctrl/Cmd+点击切换多选、Shift+点击按 deck 页序范围选择，出现批量区
    `slides-hidden-batch`（`slides-hide-selected` / `slides-show-selected`）；
    工具栏「显示全部隐藏页（N）」（`slides-show-all-hidden`）一次取消全部隐藏；
  - 当前页被隐藏时状态栏提示 `slides-hidden-active-hint`；「N 隐藏」计数在缩略图栏标题；
  - 所有隐藏操作都走「本地即时修改 + 800ms 整稿 PATCH」，revision 语义不变。
- **放映 / 演讲者视图**：`beginPresent` 用 `presentationStartIndex(current.slides, activeId)`
  计算可见页起点，并把 `{...deck, slides: visibleSlides(deck.slides)}` 交给 `Presenter`，
  因此页码 / 进度 / 演讲者视图「下一页」都按可见页计算（隐藏页整体跳过）；
  当前页被隐藏时从第一张可见页开始；全部隐藏时拒绝进入放映并给中文提示。
  链接目标页被隐藏时在放映中不可达（见 §8.10）。
- **打印 / 讲义 / 备注页**：`printableSlides(deck.slides)` 过滤隐藏页，三种打印模式的
  页数 / 页码都按可见页重算，打印层顶部提示「已跳过 N 页隐藏幻灯片」（打印样式隐藏该提示）。
- **HTML 导出**：默认跳过隐藏页（页码 / 进度 / 分节分组都按实际输出的页重算，
  只有隐藏页的节不会输出空标题）；`includeHidden` 参数（HTTP `?includeHidden=1` /
  Agent `slides_export {includeHidden:true}`）把隐藏页也输出，并加
  `data-hidden="1"`、`.deck-hidden-badge`「隐藏页」徽标与 `data-hidden-included` 计数；
  跳过时工具栏显示 `data-hidden-skipped`；全部隐藏且未 includeHidden 时输出空稿提示。
- **PPTX 导出 / 导入**：pptxgenjs 没有隐藏页 API，由 `pptx-post.ts` 后处理在
  `ppt/slides/slideN.xml` 根标签写 `<p:sld show="0">`（`hiddenSlideXml`，
  已带 `show` 会规范化，缺标签报错回退原始文件 + warning）；`PptxPostStats.hiddenSlides`
  统计写入数量；`includeHidden` 不影响 PPTX（隐藏页始终包含，只是标记隐藏）。
  导入用 `parseSlideHiddenXml` 只读根标签 `show="0"` / `show="false"` → `slide.hidden`，
  因此「导出 → 导入」可往返（PowerPoint 里手动隐藏的页也会被识别）。

### 2.36 分节拖拽排序（Batch 11）

左侧分节列表的节顺序 = `DeckContent.sections` 的**数组顺序**（也是 HTML 分组与
PowerPoint `p14:sectionLst` 的节顺序），因此「拖拽分节」只需要重排这个数组。

- **纯函数**（`web/src/apps/office/slides/drag-reorder.ts`，无 React / DOM 依赖）：
  - `moveSectionTo(sections, fromSectionId, toIndex)`：把某节移到「移除被拖节之后」的
    最终下标（越界钳制，0..length-1）；
  - `reorderSections(sections, fromSectionId, toSectionId)`：拖到目标节的位置（插到目标节
    之前），id 相同 / 未知 id 时原样返回；
  - `sameSectionOrder(left, right)`：编辑器判断是否需要保存；
  - 全部函数返回新数组（不可变），不修改任何页 / `slideIds`。
- **保存链路**：编辑器 `reorderSectionDragAction` 先落盘未保存编辑 → 本地乐观应用新节序 →
  **整稿 PATCH**（`{deck, expectedRevision}`）→ 采用服务端返回的 deck / revision；
  失败时**回滚**到拖拽前的 deck 并给中文提示，409 走统一「已刷新」重载逻辑；
  一次拖拽 = revision +1。服务端整稿 PATCH 用 `sectionsError` 严格校验（≤50 节、
  节 id 唯一合法、节名 1–80 字、`slideIds` 真实页且全局不重复），非法 400 `bad_sections`，
  不写库、不递增 revision。
- **前端 UI**：节头新增 `⋮⋮` 拖拽手柄（`slides-section-drag`，只有真实分节可拖；
  未分节默认组固定排最后），拖到其它节头 / 节内容区即重排（落点高亮
  `section-drop-target`），拖拽中的节半透明（`section-dragging`）；原有折叠 / 重命名 /
  删除 / 页拖拽分配 / 节内上移下移全部保留（互不冲突：拖手柄 = 重排节，拖缩略图 = 改页归属）。

### 2.37 母版页脚占位符（Batch 11）

Batch 10 已建模 `placeholders.footer`，Batch 11 把它接到「内容 + 导出」：

- **数据**：`SlideLayoutStyle.footerText?: string`（≤200 字，trim 后存储，空串 = 不配置）
  + `placeholders.footer`（960×540 设计画布 px，缺省用内置
  `DEFAULT_FOOTER_PLACEHOLDER = {x:72,y:492,w:816,h:32}`）。宽松规范化
  (`normalizeLayoutStyle`) 截断文本 / 保留页脚框；严格 PATCH
  （`slides_update_layout {footerText}` / `PATCH /layouts/:layoutId`）超长 / 非字符串
  返回 400 `bad_layout_field`，`null` / 空串清除。
- **新建页自动创建 footer 占位符元素**：`createLayoutElements` 在该版式配置了
  `footerText` 时调用 `createFooterPlaceholderElement` 追加一个
  `placeholder:"footer"` 文本元素（文字 = footerText，字号默认 14 / 居中 /
  `placeholders.footer.textStyle` 可覆盖字号/颜色/加粗/对齐/行高；
  `layoutFooterPlaceholder` 给出有效页脚框），随画布等比缩放。因此
  **新建演示 / `POST /slides` / Agent `slides_add_slide` / AI 追加页**都会自动带页脚。
  没有页脚不等于错误：未配置 `footerText` 的版式保持旧行为（不创建元素）。
- **切换版式**：已有 footer 占位符元素跟随新版式的页脚框移动（`switchLayoutPlaceholders`），
  **文字内容保留**（不在切换时改写）；不自动创建 / 删除页脚元素。
- **样式继承**：整稿读取 / 保存时 footer 只继承 `placeholders.footer.textStyle`，
  **不套用 `bodyStyle`**（否则页脚会被放大成正文）；显式改样式后照旧解除继承。
- **前端**：布局面板新增「页脚文本」区（`slides-layout-footer`、
  `slides-layout-footer-text`）与页脚占位符位置编辑
  （`slides-layout-placeholder-footer` / `slides-layout-placeholder-footer-x|y|w|h`，
  关闭 = 内置默认位置）；Web 画布 / 缩略图 / 放映 / HTML 导出都按普通文本元素渲染
  （页脚内容是元素的 paragraphs，所见即所得）；`placeholder.ts` 暴露
  `DEFAULT_FOOTER_PLACEHOLDER` / `layoutFooterPlaceholder` / `layoutFooterText` 与服务端同语义。
- **导出 / 导入**：HTML 导出把页脚当普通文本元素输出；PPTX 导出因为
  **pptxgenjs 没有通用 footer 占位符**（`PLACEHOLDER_TYPES` 只有 title/body/pic/chart/tbl/media），
  页脚按**普通文本框**写入并在 `x-office-warnings` 给中文说明
  （「布局页脚占位符无法写入 PowerPoint 母版页脚占位符（pptxgenjs 不支持 ftr 占位符）…」）；
  导入识别 `<p:ph type="ftr">` / `type="footer"` → 元素 `placeholder:"footer"`
  （默认字号 14），因此第三方 PPTX 的母版页脚能保留为页脚占位符元素。
  **Batch 12 起**页脚文本里的 `{page}` 在放映 / 打印 / HTML / PPTX 导出时替换成当前页码（见 §2.39）。

### 2.38 自动放映（Kiosk / auto-play，Batch 12）

飞书式「自动放映」：进入放映后按固定停留秒数自动翻页，适合展台循环播放。数据只是
deck JSON 上的 `autoPlay` 字段（不需要新表 / 新端点 / 新工具）：

```ts
autoPlay: { enabledByDefault: true, intervalSec: 8, loop: true }
```

- **deck 级设置**：`DeckContent.autoPlay?: { enabledByDefault?, intervalSec?, loop? }`。
  宽松规范化：`intervalSec` 钳制到 **1–120**（取整）、布尔字段只接受布尔值、
  没有任何合法字段时**不写空对象**（旧 deck 完全兼容，缺省 = 关闭 / 5 秒/页 / 循环）。
  默认值由属性面板「放映与页码」区设置（`slides-autoplay-enabled` / `-interval` / `-loop`），
  只改本地 deck 并走既有 800ms **整稿 PATCH** 自动保存；revision 语义不变。
- **进入放映**：`beginPresent` 过滤隐藏页后把 `{...current, slides: visibleSlides}` 交给
  `Presenter`，Presenter 用 `autoPlayState(deck.autoPlay)` 初始化运行时状态；因此
  **隐藏页在自动翻页里被整体跳过**，循环 / 停止都以可见页数为准。
- **HUD（`presenter-view.tsx`，临时调整不写库）**：
  - `A` 键 / HUD 按钮（`slides-present-autoplay`，`aria-pressed`）开关自动放映（快捷键提示
    「A 自动放映」）；
  - 每页停留秒数下拉 `slides-present-autoplay-interval`（3 / 5 / 10 / 20 / 自定义）+
    数字输入 `slides-present-autoplay-custom`（1–120，越界钳制）；
  - 循环 / 仅播一次切换 `slides-present-autoplay-loop`；
  - 进度条 `slides-present-autoplay-progress`（0–100 `aria-valuenow`）与文案
    `slides-present-autoplay-progress-text`（`2.4 / 5 秒（48%）`，暂停时前缀「已暂停」，
    仅播一次播完显示「自动放映结束」）。
- **计时 / 翻页**：`AUTO_PLAY_TICK_MS = 100` 的 interval 累计当前页停留毫秒，
  达到 `intervalSec * 1000` 后调用 `nextAutoPlayIndex(index, total, loop)`：
  正常前进 / 最后一页循环回第一页 / `loop=false` 时停止并标记 `finished`。
  手动翻页、空格（放映里的下一页）、`Home` / `End`、观众窗口翻页、点击跳页链接都会
  **暂停自动计时**（HUD 显示暂停标记与冻结进度）；`A` 重新开启会重置进度。
- **演讲者视图同步**：`PresenterConsole` 的「放映控制」区新增 `slides-presenter-autoplay`
  （状态摘要 `autoPlaySummary`、进度条 `slides-presenter-autoplay-progress`、
  `slides-presenter-autoplay-text`、开关 `slides-presenter-autoplay-toggle`；
  开启时还可调秒数 `slides-presenter-autoplay-interval` 与循环 / 仅播一次
  `slides-presenter-autoplay-loop`），与主窗口 HUD / `A` 键实时同步；
  独立观众窗口仍只显示幻灯片（不显示自动放映 UI）。
- **纯函数**（`web/src/apps/office/slides/autoplay.ts`，无 React / DOM 依赖）：
  - `autoPlayState(config?)`：由 deck 设置初始化运行时状态
    `{enabled, intervalSec, loop, paused, elapsedMs, finished}`；
  - `nextAutoPlayIndex(currentIndex, total, loop)`：下一页下标；最后一页按 `loop`
    返回 0 或 `null`（调用方停止）；空稿 / 越界安全；
  - `autoPlayIntervalOptions()`：`[3,5,10,20]`（HUD 下拉）；
  - `formatAutoPlayProgress(state)`：`2.5 / 5 秒（50%）`；
  - 其余：`clampAutoPlayInterval` / `toggleAutoPlay` / `setAutoPlayInterval` /
    `toggleAutoPlayLoop` / `pauseAutoPlay` / `resumeAutoPlay` / `resetAutoPlayPage` /
    `tickAutoPlay` / `stopAutoPlay` / `autoPlayProgress` / `autoPlaySummary` /
    `isAutoPlayIntervalPreset`。
- **限制**：HUD 调整只对当前放映会话有效（退出重进回到 deck 默认值）；自动翻页不等待
  本页动画时间轴播完（动画进入页面即自动播放，停留时间由用户设置的秒数决定）；
  隐藏页的页序在自动放映里不占位（见 §8.11）。

### 2.39 幻灯片编号（Batch 12）

deck 级编号显示 + 起始编号 + 页脚 `{page}` 变量，覆盖「放映 / 打印 / 讲义 / HTML 导出 /
编辑器画布」五个渲染面：

- **数据**：`DeckContent.showSlideNumbers?: boolean`（默认 false，旧 deck 兼容）与
  `DeckContent.slideNumberStart?: number`（1–999，默认 1）。宽松规范化（读取旧档 / 整稿 PATCH）
  只写 `showSlideNumbers: true`、起始编号取整钳制；没有字段时不凭空写入（规范形状）。
- **页码口径**：`页码 = slideNumberStart + 实际输出页序`。
  放映 / 打印 / 讲义 / HTML 默认跳过隐藏页，因此页码按**可见页连续**；PPTX 导出包含隐藏页，
  页码按 deck 页序；编辑器画布按 deck 页序（隐藏页仍占位，见 §8.11）。
- **渲染（`data-testid="slide-number"`）**：
  - 放映（含独立观众窗口）与打印 / 讲义 / 备注页通过 `SlideSurface` 的
    `pageNumber` / `showPageNumber` 在右下角显示；`SlideSurface` 同时负责把 footer 占位符里的
    `{page}` 替换成当前页码；
  - 编辑器画布：`SlideCanvas` 新增 `pageNumber`，开启页码时画布右下角显示同一标记；
  - HTML 导出：`deckShowSlideNumbers(deck)` 为 true 时输出
    `<span class="page-no" data-testid="slide-number" data-page-number="N">N</span>`，
    关闭时完全不输出（与旧版本「总是显示页码」相比行为变化，需显式开启）。
- **属性面板**：新增「放映与页码」区 —— 显示编号开关 `slides-number-toggle`、
  起始编号 `slides-number-start`（1–999）、提示 `slides-number-hint`；
  修改走本地 deck + 700ms 级联的整稿 PATCH，revision / 撤销语义不变。
- **布局页脚 `{page}`**：`layouts[layout].footerText` 里的 `{page}` 在**放映 / 打印 / 讲义 /
  HTML / PPTX 导出**时替换成当前页码（编辑器画布保留原文方便继续编辑；正文里的字面量
  `{page}` 不替换）。PPTX 导出的页脚仍是普通文本框（见 §2.37 限制），
  替换后的文字不随增删页自动更新。
- **PPTX 导出 / 导入**：
  - 导出：pptxgenjs 没有自动页码域 API，`addPageNumberText` 把当前页码作为**普通文本框**
    （对象名 `heron-slide-number`，右下角 / 右对齐 / 12pt）写到每页；同时
    `collectPptxWarnings` 给中文 warning「PowerPoint 不支持通过导出写入自动页码域…」。
    页脚里的 `{page}` 会被替换并在有替换时追加 warning；
  - 导入：`<p:ph type="sldNum">`（PowerPoint 页码占位符 / 页码域）**忽略**并聚合为中文 warning
    （「幻灯片编号占位符（已忽略）」），不会把页码当普通文本元素导入，也不会自动打开
    `showSlideNumbers`（导入统一按默认关闭，用户在属性面板开启）。
- **兼容**：两个字段都是 `content_json` 内字段，**无 DB 迁移**；旧 deck / 旧客户端读写与导出
  行为不变（没有字段 = 不显示页码、起始 1）；工具数保持 **26**，自动放映 / 编号通过既有
  整稿 PATCH 保存，`slides_get_deck` 输出「页码 / 自动放映」摘要，`slides_update_layout.footerText`
  字段说明补充 `{page}`。

### 2.40 评论图片附件（Batch 13）

对标飞书演示的「评论发图」：在 Batch 6 评论线程基础上，评论 / 回复都可带 **≤4 张图片**
（单张 ≤5MB，png / jpeg / webp / gif）。附件仍存独立表，**不写 deck、不推进 revision**，
与编辑器自动保存完全解耦。

**数据表**（`server/apps/slides/service.ts` 的 `ensureSlideCommentSchema`）：在 Batch 6 的
`office_slide_comments` 上新增**可空 JSON 列** `attachments_json`：

```sql
-- 新库：CREATE TABLE ... 直接带该列；旧库（Batch 6 建表）在 PRAGMA 检查后幂等补列：
ALTER TABLE office_slide_comments ADD COLUMN attachments_json TEXT;
```

- 迁移策略与 docs 评论一致：模块内 `PRAGMA table_info` 检查 + `ALTER TABLE ADD COLUMN`，
  同一连接只执行一次；**旧评论 `attachments_json` 为 NULL = 无附件**，列表返回时该评论不带
  `attachments` 字段，旧客户端 / 旧数据完全兼容。
- **附件结构**：`{url, mime, size, name}`（`CommentAttachment`，`server/apps/slides/model.ts`）。
  `url` 只允许本应用上传地址 `/api/office/files/<name>.<png|jpg|jpeg|webp|gif>`；`mime` 必须
  与扩展名一致；`size` 是解码后的字节数（1–5MB 整数）；`name` 清洗后 ≤200 字（仅用于展示）。
- **上限**：`MAX_COMMENT_ATTACHMENTS = 4`、`MAX_COMMENT_ATTACHMENT_SIZE = 5MB`、
  `COMMENT_ATTACHMENT_MIMES = png/jpeg/webp/gif`；超过返回 400 `bad_comment_attachment`
  （错误信息带「第 N 个图片附件」序号与中文原因）。
- **服务端规范化** `normalizeSlideCommentAttachments(store, raw)`：创建评论与回复都走同一
  校验；有 store（HTTP / Agent 工具）时按磁盘真实文件读取 MIME / 大小 / 存在性，避免只信任
  客户端声明；元素既可以是 `{url,mime,size,name}` 对象，也可以是纯 URL 字符串（Agent 工具）；
  `data:image/…;base64,…` 会先复用图片上传校验落盘到 `<user>/files/office-uploads/`，再规范化成
  本地 URL。无 store（直接调用服务层 / 单测）时退化为按声明字段校验。
- **读取容错**：`parseCommentAttachments` 对坏 JSON / 非法条目逐条丢弃，**一条坏数据不会
  打挂整个评论列表**；超过 4 张截断。
- **纯函数**（`web/src/apps/office/slides/comments.ts`，无 React / DOM 依赖）：`validateCommentAttachmentFile`
  （类型 / 大小 / 数量前端预校验，失败给中文提示）、`mergeCommentAttachments`（按选择顺序去重
  合并、≤4 张）、`commentAttachmentName`、`commentAttachmentSizeLabel`、`commentAttachmentCount`，
  以及与服务端一致的 `MAX_COMMENT_ATTACHMENTS` / `MAX_COMMENT_ATTACHMENT_SIZE` /
  `COMMENT_ATTACHMENT_MIMES` 常量。

**前端 UI（Batch 13）**：

| 锚点 | 说明 |
|---|---|
| `slide-comment-attach` | 评论 / 回复输入区的「🖼 图片」按钮（达到 4 张后禁用） |
| `slide-comment-attach-input` | 隐藏的多选 `input[type=file]`（accept png/jpeg/webp/gif） |
| `slide-comment-attach-strip` / `slide-comment-attach-preview` | 已选附件缩略图条 / 单张缩略图（52×52） |
| `slide-comment-attach-remove` | 删除已选附件 |
| `slide-comment-attach-status` | 上传中状态文案（「正在上传图片…」） |
| `slide-comment-attachment` | 评论 / 回复卡片里的附件缩略图（64×64，点击打开大图预览） |
| `slide-comment-image-viewer` / `slide-comment-image-viewer-close` | 大图预览层（`role="dialog"`；Esc / 点击遮罩 / 右上角关闭） |

- 上传复用共享端点 `POST /api/office/uploads`（docs 应用注册），前端 `api.ts` 新增
  `uploadSlideCommentImage(name, dataUrl)`；FileReader 读 data URL 后上传，服务端落盘返回
  `/api/office/files/…`，提交评论时再把附件数组交给 `POST /comments`。
- 上传中 / 失败都有中文 toast（`notify`），失败不会阻塞评论正文发送；Esc 关闭预览层时
  在 capture 阶段拦截，避免同时关闭整个评论抽屉。
- 评论面板新增 `notify` prop（编辑器注入）与 `onReply(parentId, body, attachments?)` /
  `onCreate({...,attachments?})` 参数；`createCommentAction` / `replyCommentAction` 成功后
  toast 会带「含 N 张图片」。

**Agent 工具**：`slides_comment` 新增可选 `attachments` 参数（图片 URL 字符串数组，≤4；
也接受 data URL，服务层会落盘），`action:"list"` 输出在线程 / 回复后追加「（附件：N 张图片（…））」，
创建 / 回复结果回显「图片附件 N 张图片」。工具数仍为 **26**。

### 2.41 元素锁定（Batch 13）

对标飞书演示的「锁定元素」：锁定是**仅编辑保护**——放映、打印、HTML / PPTX 导出完全不看
`locked`，导出内容与未锁定时一致；编辑器里锁定元素不可被误改。

- **模型**：`SlideElement.locked?: boolean`（`ElementBase`）。只有显式 `true` 写字段，`false` /
  缺失 / 垃圾值都不写（旧 deck 完全兼容）。`normalizeElement` 在顶层元素与组合子元素上都保留
  `locked`；`cloneElementDeep` / `cloneSlide` / `cloneDeck` 是 JSON 深拷贝，因此**复制页 /
  复制元素 / 复制整稿 / 复制演示都保留锁定**。
- **服务端守卫**（`server/apps/slides/service.ts`）：
  - `PATCH .../elements/:eid` 支持 `locked`：只接受布尔值（`true` 锁定 / `false` 解锁），其它类型
    返回 **400 `bad_locked`**；
  - 已锁定元素只允许「仅改 `locked`」的 PATCH（解锁 / 重复加锁），任何其它字段修改返回
    **403 `element_locked`**（含动画专用端点，因为动画走同一个 `updateElement`）；
  - `DELETE .../elements/:eid` 对锁定元素返回 **403 `element_locked`**；
  - **整稿 PATCH（编辑器自动保存 / 撤销链路）不经过锁定守卫**——否则锁定会让正常保存失败；
    锁定状态随整稿保存持久化；
  - 锁定元素仍可被 `slides_get_deck` / 导出 / 放映正常读取；复制页 / 复制演示保留锁定。
- **前端纯函数**（`web/src/apps/office/slides/locking.ts`，无 React / DOM 依赖）：
  `isElementLocked` / `canEditElement` / `canTransformElement` / `canDeleteElement` /
  `canEditElementContent`、`selectionLockState`（none / unlocked / locked / mixed）、
  `nextLockValue`（全部锁定 → 解锁，否则锁定）、`editableElements` / `lockedElements` /
  `skippedLockedCount`、`lockedSkipNotice`（中文「已跳过 N 个锁定元素」）、`lockPatch` /
  `lockToggleLabel` / `batchLockLabel` / `lockedHint` / `lockActionNotice` / `copiedElementLock`。
- **画布**（`canvas.tsx`）：锁定元素显示 🔒 角标 `slide-lock-badge`（`data-locked="1"`），
  仍可单击选中（为了解锁）但**不进入拖动**；多选拖动只移动未锁定元素；缩放 / 旋转手柄在
  锁定选中时不渲染（选中框改为琥珀色虚线 + `slide-lock-selection-hint`「🔒 已锁定（按 L 解锁）」）；
  双击锁定元素只选中、不进入文本 / 表格编辑。
- **编辑器**（`editor.tsx`）：
  - 删除、方向键微调、批量对齐 / 等距分布 / 层叠调整 / 组合均**跳过锁定元素**并中文提示
    跳过数量（全部锁定则拒绝并提示先按 `L` 解锁）；取消锁定组合同样被拒绝；
  - 快捷键 **`L`** 切换选中元素锁定状态，多选时「全部锁定 / 全部解锁」；
  - 锁定 / 解锁只改本地 deck 的 `locked` 字段并走既有 800ms 整稿自动保存，撤销 / revision
    语义不变；复制元素 / 粘贴 / 复制页保留锁定。
- **属性面板**（`inspector.tsx`）：新增「锁定」区 —— `slide-lock-toggle`（单元素「🔒 锁定 /
  🔓 解锁」，多选「全部锁定 / 全部解锁」）、`slide-lock-state`（已全部锁定 / 部分锁定 N / M /
  未锁定）、`slide-lock-hint`（锁定语义说明）；锁定后其余元素编辑区包在
  `<fieldset class="slides-inspector-element-fields" disabled>` 里整体禁用（可解锁），
  页面级「幻灯片 / 放映与页码」设置不受影响。
- **Agent 工具**：`slides_update_element` 新增顶层 `locked` 布尔参数（与 `patch.locked` 等价；
  `patch` 里也可直接传 `locked`），返回文本回显「已锁定」说明；`slides_add_elements` 的元素
  schema 也接受 `locked`（导入 / 新建可直接带锁定）。工具数仍为 **26**。

### 2.42 动画「同时 / 之后」编排（Batch 14）

在原有「进入 → 强调 → 退出 + 组内 order」时间轴之上，增加飞书 / PowerPoint 动画窗格里
最常见的「开始方式」：**之后（after）** 与**同时（with）**。

- **模型**：`ElementAnimation.startMode?: "after" | "with"`（`ANIMATION_START_MODES`）。
  缺省 / 旧 deck / 垃圾值一律按 **`after`** 处理且**不写字段**（旧 JSON 保持干净）；只有
  `with` 才持久化 `startMode:"with"`。规范化（`normalizeAnimation`）宽松丢弃非法值，
  严格校验（`validateAnimation`）遇到非法 startMode 返回 `undefined` → HTTP / 工具 400
  `bad_animation`（错误文案包含 `startMode`）。
- **时间轴语义**（服务端 `animationPlaybackPlan` 是唯一实现，HTML / PPTX / 测试共用）：
  - 先按分组「进入 → 强调 → 退出」，组内按 `order` 升序（同 order 再按 z / 数组顺序）；
  - 分组第一项：`start = 分组起点 + delayMs`（分组起点 = 上一组最晚结束时间；第一组为 0）；
  - `after`：`start = 紧邻上一项结束 + delayMs`（即 PowerPoint「上一动画之后」）；
  - `with`：`start = 紧邻上一项开始 + delayMs`（可与上一项重叠，可链式；
    上一项是 with 时继续往它的开始时间算）；
  - `end = start + durationMs`，整页总时长 = 所有 step 最晚 `end`（with 后接短动画时总时长
    取最长者而不是最后一项）。「同时」不能跨分组屏障：强调组第一项仍从进入组最晚结束开始。
- **前端**（`animation.ts`）：`playbackPlan` 使用同一语义（`planAnimationSpans` 通用计算），
  `AnimationStep` 新增 `startMode`；放映手动点「下一个动画」后用 `scheduleAfterStep` 按
  绝对时间差重排剩余步骤（with 项立即跟上）；编辑器预览 / 放映自动播放 / 演讲者视图共用。
- **时间轴面板**：每行新增「之后 / 同时」按钮（`slide-timeline-start-mode`），点击切换并
  立即重算该页 `startMs`，然后走既有「本地即时修改 + 800ms 整稿 PATCH + expectedRevision」
  保存链路（没有新端点，一次切换 = 一次整稿 PATCH）；分组第一项的按钮禁用（无前序动画）。
- **导出 / 导入**：
  - HTML 导出：`data-animation-start-mode="after|with"` 标记 + CSS `animation-delay` 使用
    **最终绝对开始时间**（混合模式也正确）；
  - PPTX 导出：`<p:timing>` 中每个动画的 `p:cond delay` 写入**绝对开始时间**（with 的
    多个动画得到相同 / 相近 delay，在 PowerPoint 中并行开始）；
  - PPTX 导入：按时间树的绝对开始时间反向识别——同组内早于上一项结束（≥1ms）判定为
    `with`，否则 `after`；分组切换按上一组最晚结束重建 delay，导出 → 导入可往返。
- **测试**：`animationPlaybackPlan` 矩阵（全 after / 全 with / 混合 / order 重排 / delay 边界 /
  分组屏障 / totalMs）、服务 HTTP / Agent 工具链路、HTML `data-animation-delay` 与 PPTX
  `p:cond delay` 绝对时间断言、PPTX 往返还原 with、时间轴行 / 切换 / 拖拽重排重算、UI 装配。

### 2.43 录制剪辑（Batch 14，前端）

录制（含摄像头画中画）停止后进入**剪辑态**，在下载前裁掉开头 / 结尾不要的片段；全部在
前端完成，不写服务端数据、不新增 HTTP 端点 / Agent 工具。

- **状态机**（`recording.ts` 纯函数）：`idle → requesting → recording ⇄ paused → saving →
  trim → idle`；`beginTrimming(state, durationMs?)` 由 `saving` 进入（时长缺省用录制计时），
  `moveTrimStart` / `moveTrimEnd` / `resetTrimRange` / `syncTrimDuration` 维护选区，
  `completeRecording`（确认后）或 `cancelTrim`（取消 / 兜底）回到 `idle` 并清空 `trim`。
  `isTrimming()` / `canStartRecording()` 保证剪辑中不能再次开始录制、不覆盖内存中的原视频。
- **区间规则**（`RecordingTrimState {durationMs,startMs,endMs}`）：滑杆 0–时长、步进
  **0.1s**（`TRIM_STEP_MS`），选区最少保留 **0.5s**（`MIN_TRIM_DURATION_MS`；原片不足 0.5s
  时保留整段）；起止越界 / 颠倒 / NaN 都被钳制；`trimSelectionMs` / `formatTrimTime`
  （`m:ss.s`）/ `trimPlaybackProgress` / `trimSeekMs` / `trimPlaybackFinished` 可单测。
- **预览**：`<video>` 用原录制 Blob 的 object URL 播放 / 暂停，播放到选区终点自动暂停并回到
  起点；拖动起止滑杆即时 seek；「重置」恢复完整视频；底部进度条显示选区回放进度。
- **导出**：确认后用隐藏 `<video>` 从 `startMs` 开始播放 → `requestAnimationFrame` 每帧
  `drawImage` 到 canvas → `canvas.captureStream(30)`（+ 尽力保留音轨：AudioContext
  `createMediaElementSource` → `MediaStreamDestination`）→ `MediaRecorder` 录到 `endMs`
  自动停止 → 下载 `<原文件名>-剪辑.webm`。重新编码是**实时**的（片段多长就等多久）。
- **降级**：缺少 MediaRecorder / Canvas / `captureStream` 或编码失败时给中文提示
  （`trimSupport` / `trimErrorMessage`）并**回退下载原始录制**；取消剪辑同样下载原始文件，
  用户数据不丢。
- **data-testid**：`slides-record-trim`（面板，`data-status="trim"`）、`-preview`（video）、
  `-play`、`-current`、`-duration`（当前选区时长）、`-progress`、
  `slides-record-trim-start` / `slides-record-trim-end`（起止滑杆）、
  `slides-record-trim-reset`、`slides-record-trim-confirm`、`slides-record-trim-cancel`；
  编辑器顶栏 / 放映 HUD 的录制按钮在剪辑中禁用并显示「✂ 剪辑中」。
- **限制**：剪辑只做时间裁剪（不做转场 / 滤镜 / 字幕 / 拼接）；重新编码为 WebM（Safari
  不支持）；音轨保留取决于浏览器对 `MediaElementAudioSourceNode` 的支持；原始录制 Blob
  只存在内存中（页面刷新 / 关闭即丢失，需重新录制）。

### 2.44 自定义版式（Batch 15）

在 8 个内置版式之外，允许用户从某个内置版式（**base**）克隆出可独立编辑的**自定义版式**。
数据只存在 deck JSON 里（不新增表、不新增列），旧 deck 没有 `customLayouts` 字段完全兼容。

- **模型**（`server/apps/slides/model.ts`）：
  - `DeckContent.customLayouts?: Record<string, {name, base, titleStyle?, bodyStyle?,
    placeholders?, footerText?}>`，key 形如 `custom:<slug>`（`custom:` + 1–48 位小写字母 /
    数字 / `_` / `-`），**≤20 个**，`base` 必须是 8 个内置版式之一，`name` 1–40 字且不重复；
  - `Slide.layout` 类型扩展为 `SlideLayoutId = SlideLayout | custom:<slug>`；未知自定义 key
    在宽松规范化时回退内置版式（`title_content`），不会把库写坏；
  - `layoutBaseOf(customLayouts, layoutId)` 把自定义版式映射回 base（未知 custom 兜底
    `title_content`）；`resolveLayoutStyle(deck, layoutId)` 计算**有效样式**：
    base 版式的背景 / 强调色 + 自定义版式的 `titleStyle/bodyStyle/placeholders/footerText`
    （未设置的字段回退 base），编辑器预览 / 服务端占位符继承 / 导出共用这一个函数；
  - `normalizeCustomLayouts`（宽松：读旧档 / 整稿保存）与 `customLayoutsError`（严格：
    整稿 PATCH 校验，非法 400 `bad_custom_layouts`）。
- **服务 / HTTP**（`service.ts` / `routes.ts`）：
  - `POST /api/office/slides/:id/layouts`：`{key?, name, base}`，key 缺省时服务端生成
    `custom:lay_…`；从 `deck.layouts[base]` **克隆** titleStyle / bodyStyle / placeholders /
    footerText（背景与强调色不复制到自定义版式，渲染时始终读 base 的布局样式）；
    上限 20 → 400 `too_many_custom_layouts`，key / 名称重复 → 400 `duplicate_custom_layout`，
    base 非法 / key 非法 / 名称为空 → 400 `bad_custom_layout`；写操作支持
    `expectedRevision`，成功 201 `{ok, layoutId, customLayout, layoutSummary, item, deck, revision}`。
  - `PATCH /api/office/slides/:id/layouts/custom:<slug>`：局部更新
    `name`（重命名 / 改名：key / base 不变，使用该版式的页面不受影响）与
    `titleStyle/bodyStyle/placeholders/footerText`（字段 `null` 清除）；传 `background` /
    `accentColor` 会给中文 400 `bad_layout_field` 并提示「请编辑基础版式」；响应额外带
    `customLayout` / `baseLayout`，`layout` 返回有效样式。内置版式 PATCH 语义不变。
  - `DELETE /api/office/slides/:id/layouts/:key`：`custom:<slug>` → **删除自定义版式**，
    使用该版式的页面在同一事务内回退到 base 版式（`slide.layout = base`，占位符位置与样式
    切换、页面内容保留），返回 `{deleted:true, name, baseLayout, fallbackSlideIds, ...}`；
    内置版式不可删除（服务层 400 `builtin_layout`），对内置版式的 DELETE 仍是 Round 6 的
    「重置母版样式」（响应里没有 `deleted`）。
  - 新建页 / 切换版式：`POST /:id/slides` / `PATCH /:id/slides/:sid` 的 `layout` 接受
    `custom:<slug>`（按 base 生成版式元素，应用自定义样式 + base 占位符），未知值沿用旧行为
    回退内置版式；`deck.customLayouts` 随整稿 PATCH 保存 / 复制整稿 / 撤销重做。
- **前端**（`custom-layouts.ts` 纯函数 + `layout-panel.tsx` / `editor.tsx`）：
  - 版式下拉 / 布局面板目标版式 = 内置 8 + 自定义（optgroup 分组）；
  - 布局面板「自定义版式」区（`slides-custom-layouts`）：列表显示名称 / 基于版式 / 使用页数
    （`slides-custom-layout-list`，行 `slides-custom-layout-<slug>`）、名称输入
    `slides-custom-layout-name` + 「从当前版式复制」`slides-custom-layout-create`；
    删除 `slides-custom-layout-delete-<slug>`，使用中的版式第一下变成
    「确认删除 / 取消」（`slides-custom-layout-delete-confirm` / `-cancel`）；
    每行「改名」按钮 `slides-custom-layout-rename-<slug>`（重命名，key 不变、页面不受影响）；
  - 选中自定义版式时背景 / 强调色控件禁用并提示「跟随基础版式」，其余样式 / 占位符 /
    页脚文本可独立编辑；「重置该版式」仅对内置版式可用；
  - 编辑器的创建 / 删除走 `POST` / `DELETE /:id/layouts` 服务端事务（不用整稿 PATCH 伪造），
    成功后采用服务端返回的 deck + revision；样式编辑仍走既有本地即时修改 + 800ms 整稿 PATCH。
- **PPTX / HTML 导出**：`pptxMasterPlan` 把使用自定义版式的页面映射到 **base 版式**的母版
  （PowerPoint 母版不保留自定义版式），`collectPptxWarnings` 返回中文 warning
  （「自定义版式在 PPTX 中会映射为基础版式导出：…」）；HTML 导出按自定义版式有效样式解析
  背景（来自 base）；PPTX 导入永远生成 base 版式（不产生 `customLayouts`）。
- **限制**：自定义版式不单独覆盖背景 / 强调色（跟随 base）；最多 20 个；PPTX 里没有自定义
  版式（已用 warning 说明）；删除后页面回退 base 版式、不保留回退前的布局样式覆盖。

### 2.45 备注视图增强（Batch 15，前端 + 打印参数）

在既有演讲者视图（备注 / 计时器 / 下一页 / 进度 / 观众窗口）基础上增强备注阅读体验；
**不改 deck 数据、不新增服务端持久化字段、不新增 HTTP 端点**。

- **计时器重置 + 按钮状态**（`presenter.ts` 纯函数 `timerButtonState`）：
  - 重置按钮 `data-testid="slides-presenter-timer-reset"`（「↺ 重置」，暂停并归零）；
  - `canStart / canPause / canReset` 与文案：未开始「开始」、暂停后「继续」、计时中「计时中」；
    暂停按钮在暂停后禁用、重置在计时器全零且未开始时禁用；控制台显示状态
    `data-testid="slides-presenter-timer-state"`（未开始 / 计时中 / 已暂停），
    计时显示仍是 `MM:SS`（>1h 为 `H:MM:SS`）。
- **备注字号**：演讲者控制台备注区新增字号下拉 `data-testid="slides-notes-font"`（小 / 中 / 大，
  默认中），映射 CSS 类 `slides-notes-font-small|medium|large`；`notes.ts` 提供
  `NOTES_FONT_SIZES` / `normalizeNotesFontSize` / `notesFontClass` / `notesFontLabel` /
  `notesFontPx` 纯函数（非法值回退 medium）。
- **备注滚动同步当前页**：换页时备注滚动区回到顶部、同页内保留用户滚动位置
  （`notesScrollTopOnSlideChange` / `notesScrollSync`；控制台备注体 `slides-presenter-notes-body`）。
- **备注可折叠**：控制台备注区标题行「收起 / 展开」（`data-testid="slides-presenter-notes-toggle"`，
  `aria-expanded`，折叠时 `data-collapsed="1"` 且隐藏备注体；`toggleNotesCollapsed` 纯函数）。
- **打印备注页字号**：编辑器打印模式选「备注页」时出现字号下拉
  `data-testid="slides-print-notes-font"`（小 / 中 / 大，默认中，仅打印参数不写库）；
  `print.ts` 新增 `PRINT_NOTES_FONT_SIZES` / `normalizePrintNotesFont` /
  `printNotesFontClass` / `validatePrintOptions`，`printPlan` 每页携带 `notesFontSize`、
  `printModeHint` 说明当前字号；打印层 `<div data-testid="slides-print-view" data-notes-font>`、
  备注块 `slides-print-notes-font-*` 类；非法模式 / 张数 / 布尔 / 字号组合由
  `validatePrintOptions` 返回中文错误并在打印前提示。
- **限制**：字号 / 折叠 / 滚动位置是本次放映的本地偏好（刷新后回到默认「中 / 展开」）；
  打印字号选项只影响备注文字（不改变幻灯片缩放）；不改变 HTML 导出的备注视图。

### 2.46 打印主题（Batch 16）

打印参数在 Batch 15 的「模式 / 每页张数 / 备注 / 备注字号」之外新增**打印主题**，
用于黑白打印机 / 省墨 / 高对比场景；**只影响打印层视觉，不写 deck、不改变 PPTX 导出**：

| `theme` | 标签 | 视觉处理（`@media print`） |
|---|---|---|
| `color`（默认） | 彩色 | 与 Batch 15 之前的打印结果完全一致 |
| `gray` | 灰度 | 幻灯片 `.slide-surface` 加 `filter: grayscale(1) contrast(1.06)`；纸张 / 画布 / 讲义单元 / 备注页强制白底，去掉背景色强调（省墨、黑白打印机友好） |
| `dark` | 深色 | 打印纸面 / 画布 / 备注区使用深色底（`#0f141a` / `#0b0f14`）+ 浅色高对比文字；**幻灯片画布不加滤镜、不反相**，元素颜色保持原样可读 |

- **前端参数**（`web/src/apps/office/slides/print.ts`）：`PRINT_THEMES` / `PrintTheme` /
  `PRINT_THEME_DEFAULT` / `PRINT_THEME_LABELS` / `PRINT_THEME_HINTS` /
  `normalizePrintTheme` / `printThemeClass` / `printThemeHint`；`PrintOptionsInput` 与
  `NormalizedPrintOptions` 新增 `theme`；`validatePrintOptions` 对非法主题记录中文错误
  （「打印主题无效：…」）并回退 `color`；`printPlan` 每页携带规范化后的 `theme`
  （slides / handout / notes 三种模式一致）。
- **服务端同步校验**（`server/apps/slides/print.ts`）：同一套 `PRINT_THEMES` /
  `PRINT_THEME_DEFAULT` / `PRINT_THEME_LABELS` 与 `validatePrintOptions`（theme-only），
  供 HTML 导出查询参数与 Agent 工具使用；非法值回退 `color`，**不会让导出失败**。
- **编辑器 UI**：顶栏打印按钮前新增主题下拉 `data-testid="slides-print-theme"`
  （彩色 / 灰度 / 深色，`aria-label="打印主题"`；这是打印预览唯一可见的主题选项）；
  `PRINT_THEME_HINTS` 作为下拉 title 说明当前主题的打印效果，打印按钮 title 与
  `printModeHint` 也显示当前主题；打印层根节点
  `<div data-testid="slides-print-view" class="slides-print-theme-*">` 带 `data-print-theme` +
  `data-print-mode` + `data-notes-font`，每页（`slides-print-page` / `slides-print-handout-page` /
  `slides-print-notes-page`）也带 `data-print-theme`，浏览器打印预览按主题 class 渲染。
- **打印 CSS**（`slides.css` 末尾的 Batch 16 `@media print` 段）：
  `.slides-print-root.slides-print-theme-gray|dark` 系列规则覆盖画布 / 备注 / 页码 /
  备注标签颜色；`:focus-visible` / `.slides-sr-only` / 快捷键弹层样式与打印主题同批加入。
- **HTML 导出**：`GET /:id/export?format=html&printTheme=color|gray|dark`
  （缺省 color，非法回退 color），响应头 `x-office-print-theme` 回传规范化主题；
  `buildHtml` 输出 `<body class="print-theme-*" data-print-theme="*">`，工具栏显示
  「打印主题：灰度 / 深色」提示，并在 `@media print` 内置同套规则（gray 的
  `body.print-theme-gray .canvas { filter: grayscale(1) … }`、dark 的
  `body.print-theme-dark { background:#0f141a !important; … }`，且不给 `.canvas` 加滤镜）。
  前端编辑器「导出 HTML」时把当前打印主题一并带上（`downloadDeck(..., { printTheme })`）。
- **Agent 工具**：`slides_export` 新增可选参数 `printTheme`（enum `color` / `gray` /
  `dark`，默认 color）；导出 HTML 时写入同一主题并在返回文本里说明
  「打印主题：灰度 / 深色」；下载地址带 `printTheme=…`。工具数保持 **27**。
- **限制**：打印主题只影响浏览器打印 / HTML 导出的打印 CSS，**不影响 PPTX 导出与放映**；
  dark 主题依赖打印机 `print-color-adjust: exact`（深色纸面会消耗较多墨水）；
  gray 用全局 `filter` 去色，个别图片会失去色彩层次；非法主题静默回退 `color`
  （编辑器在打印前由 `validatePrintOptions` 给中文提示）。

### 2.47 放映 / 演讲者视图无障碍（Batch 16）

在既有放映控制（Round 6 / Batch 3 / Batch 9 / Batch 12 / Batch 15）之上补齐键盘与屏幕阅读器
支持；纯前端能力，**不改 deck 数据、不新增端点 / 工具、revision 语义不变**：

- **纯函数模块** `web/src/apps/office/slides/a11y.ts`（无 React / DOM，可单测）：
  - `FOCUSABLE_SELECTOR`：HUD / 弹层 / 画布共用的可聚焦控件选择器（排除 disabled 与
    `tabindex="-1"`）；
  - `focusTrapIndex(current, count, shift)`：焦点陷阱 / Tab 循环下标（-1 → 第一个，
    Shift+Tab 反向，越界钳制，空列表 -1）；
  - `elementAriaLabel(element)`：画布元素 `aria-label`（文本摘要 / 图片 / 形状名 /
    表格行列 / 图表类型 / 组合子元素数 + 锁定 / 占位符后缀，文本摘要截断
    `ELEMENT_ARIA_TEXT_MAX` 32 字）；
  - `elementFocusOrder` / `nextElementFocusId`：按 z 轴（视觉前后）排序与 Tab 循环；
  - `canvasElementKeyAction`：Tab / Shift+Tab / Enter / 空格 / 其它（组合键忽略）；
  - `pageLiveText` / `presentationLiveText`：aria-live 播报文本
    （「第 X / N 页」+ 自动放映状态「自动放映：开 · 5 秒/页 · 循环 · 计时中」）。
- **放映 HUD**（`presenter-view.tsx`）：容器 `role="toolbar"` + `ref={hudRef}`；
  黑屏 / 激光笔 / 计时 / 暂停 / 循环 / 自动放映按钮补 `aria-pressed`；
  **Tab / Shift+Tab 焦点陷阱限制在 HUD 控件内循环**（焦点不在 HUD 时先拉回第一个控件；
  焦点在演讲者控制台内时保留原生 Tab 顺序，避免控制台控件被 HUD 陷阱吞掉），
  进入放映自动聚焦 HUD 第一个控件；`aria-live="polite"` live region
  `data-testid="slides-present-live"` 播报当前页 + 自动放映状态；
  HUD 新增「⌨ 快捷键」入口 `data-testid="slides-present-shortcuts"`；
  关闭演讲者视图后焦点回到 HUD，Esc / 退出后编辑器把焦点还给「放映 / 演讲者视图」入口
  （`presentEntryRef`），键盘用户不会丢焦点。
- **演讲者控制台**：黑屏 / 激光 / 计时 / 暂停 / 观众全屏 / 自动放映 / 循环按钮补
  `aria-pressed`；`aria-live="polite"` live region `data-testid="slides-presenter-live"`
  （当前页 + 自动放映摘要）；打开演讲者视图后焦点进入控制台第一个控件。
- **`:focus-visible` 可见焦点**（`slides.css`）：HUD / 演讲者控制台 / 放映底栏 /
  快捷键弹层按钮、画布元素均使用 3px 高对比描边 + 外发光；鼠标点击不出现描边。
- **快捷键总览弹层**（`shortcuts.ts` + `shortcut-overlay.tsx`）：`?`（Shift+/）打开
  `data-testid="slides-shortcuts-overlay"` 弹层，列出**放映快捷键 + 编辑器快捷键合并清单**
  （翻页 / B 黑屏 / L 激光 / T 计时 / S 暂停 / A 自动放映 / P 演讲者视图 / N 备注 /
  F 观众窗口全屏 / M 下一屏 / ? 快捷键 / Esc，以及撤销 / 保存 / 组合 / 方向键微调 /
  删除 / 锁定 / Tab 元素循环等），分组 `slides-shortcuts-group` 带 `data-scope`；
  `role="dialog" aria-modal="true"`，打开后焦点进入弹层，Tab / Shift+Tab 在弹层内循环
  （`focusTrapIndex`），Esc 关闭并把焦点还给触发按钮；编辑器顶栏 `⌨ 快捷键`
  `data-testid="slides-shortcuts-toggle"`、放映 HUD / 底栏也有入口；
  `isShortcutsOverlayKey` 匹配 `?` 与 Shift+/（输入态由调用方排除）；
  `shortcutSummary()` 生成纯文本清单（测试 / 无障碍描述）。
- **画布元素键盘可用性**（`canvas.tsx`）：每个元素 `role="button"` + `tabIndex={0}` +
  `aria-label={elementAriaLabel(element)}` + `aria-pressed={selected}`；Tab / Shift+Tab
  按 z 轴在元素之间循环聚焦并同步选中，Enter / 空格选中，Esc 清空选择并把焦点交回画布；
  文本 / 表格编辑态保持原生输入行为。
- **测试**：`a11y.ts` / `shortcuts.ts` 纯函数矩阵 + 放映 / 编辑器 / 画布 / CSS 静态装配 +
  打印主题校验 / 打印计划 / HTML 导出 / HTTP / Agent 工具；测试 132 → **139**。

## 3. HTTP 端点

所有路由位于 `/api/office/slides`，成功 `{ ok: true, ... }`，失败
`{ ok: false, code, error }`（中文）。写操作在单个 SQLite 事务内完成。

**乐观并发（Round 5）**：

- 列表/详情/搜索返回的 `item` 都带 `revision`（旧档为 1）；`GET /:id` 的 `item.revision` 即当前版本。
- **所有写端点**接受可选的 `expectedRevision`：JSON 请求放 body 字段，或放在
  `if-match` / `x-office-revision` 头（支持 `3`、`"3"`、`W/"3"` 形式）；DELETE 没有 body，用头。
  不带时保持 last-writer-wins 兼容，但仍会递增 revision。
- 版本过期 → `409 { ok:false, code:"revision_conflict", error, revision: <当前版本>, expected }`，
  错误信息含「内容已在别处更新；先重新读取最新内容再修改」；**冲突时不会写入任何内容、也不会递增 revision**。
- 写成功响应顶层带新的 `revision`（`item.revision` 同值），客户端据此链式发起下一次写入。
- 新建 / 复制 / PPTX 导入产生的新演示从 `revision: 1` 开始；复制不会递增源文档；文本替换没有命中时是
  no-op，不递增 revision（但仍校验传入的 expected）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/office/slides?trashed=&folder=&starred=` | 列表（含 `meta.slides` / `meta.theme` / `meta.width` / `meta.height` 与预览） |
| POST | `/api/office/slides` | 新建 `{title?, folderId?, icon?, theme?, template?, slides?, starred?, size?}`；`size` 支持 `{width,height}`、`"16:9"`、`"4:3"`、`"16:10"`；非法尺寸 400 |
| **POST** | **`/api/office/slides/import`** | **（Round 3 / Batch 7）** 导入 PPTX：`{pptxBase64, title?, folderId?}` → 201 `{ok, id, item, deck, warnings, bytes, stats:{slides,transitions,animations,sections}, revision:1}`；**Batch 7 起切换 / 元素动画 / 分节会真实还原**；失败 400 中文（`bad_base64` / `bad_zip` / `bad_pptx` / `too_large` / `bad_folder`）。同一端点也接受 `Content-Type: application/octet-stream` 的二进制体（`?title=&folderId=`），供前端大文件直传 |
| GET | `/api/office/slides/themes` | 内置主题 + 版式/切换选项 + **画布尺寸预设 `sizes[]`**（扩展端点，供前端动态渲染） |
| GET | `/api/office/slides/templates` | 内置模板摘要 + **分类元数据**（扩展端点；Batch 3 起返回 `{templates, categories}`，18 套模板 / 6 个分类） |
| GET | `/api/office/slides/:id` | `{item（含 revision）, deck}` |
| PATCH | `/api/office/slides/:id` | `{title?, starred?, folderId?, icon?, theme?, size?, deck?, expectedRevision?}`；`deck` 为整稿保存（编辑器自动保存/撤销用，扩展字段）；**（Batch 4）** `deck.sections` 严格校验（非法 400 `bad_sections`）；**（Batch 12）** `deck` 可带 `showSlideNumbers` / `slideNumberStart` / `autoPlay`（宽松规范化：起始编号钳制 1–999、停留秒数 1–120，非法字段丢弃）；**（Batch 15）** `deck.customLayouts` 严格校验（≤20 个、key `custom:<slug>`、base 内置版式、名称唯一 ≤40 字；非法 400 `bad_custom_layouts`，不带该字段 = 清除全部自定义版式）；`size` 非法时 400 |
| **POST** | **`/api/office/slides/:id/layouts`** | **（Batch 15）** 创建自定义版式：`{key?, name, base}`（key 缺省生成 `custom:lay_…`；base 必须是 8 个内置版式之一）；从 base 克隆样式 / 占位符 / 页脚文本，≤20 个、名称唯一 ≤40 字 → 201 `{ok, layoutId, customLayout, layoutSummary, item, deck, revision}`；超限 400 `too_many_custom_layouts`、重复 400 `duplicate_custom_layout`、非法 base / key / 名称 400 `bad_custom_layout`（见 §2.44） |
| **PATCH** | **`/api/office/slides/:id/layouts/:layoutId`** | **（Round 6）** 更新版式母版默认样式：body 支持 `background`（颜色/渐变/图片对象或字符串）、`titleStyle`、`bodyStyle`、`accentColor`，字段 `null` 清除、嵌套样式局部合并；**（Batch 10）** 新增 `placeholders: {title?,body?,footer?}`（角色为 `{x,y,w,h,textStyle?}`，坐标 960×540 设计 px；角色 `null` 移除、字段 `null` 恢复默认、越界 400 `bad_layout_field`）；**（Batch 15）** `layoutId` 可以是内置版式或 `custom:<slug>`（自定义版式可改 `name`（重命名，key / base 不变、页面不受影响）与 `titleStyle/bodyStyle/placeholders/footerText`，背景 / 强调色跟随 base，传了 400 `bad_layout_field`；响应额外带 `customLayout` / `baseLayout`，`layout` 为有效样式）；→ `{ok, layoutId, layout, layoutSummary, item, deck, revision}` |
| **DELETE** | **`/api/office/slides/:id/layouts/:layoutId`** | **（Round 6）** 对内置版式：重置该版式的全部布局样式（未设置时幂等 no-op，不递增 revision）→ `{ok, layoutId, layout:null, layoutSummary, item, deck, revision}`；**（Batch 15）** 对 `custom:<slug>`：**删除自定义版式**，使用该版式的页面在同一事务内回退到 base 版式 → `{ok, layoutId, deleted:true, name, baseLayout, fallbackSlideIds, item, deck, revision}`；内置版式不可删除（400 `builtin_layout`），不存在的自定义版式 404 `layout_not_found` |
| DELETE | `/api/office/slides/:id?force=1` | 默认移入回收站；`force` 彻底删除；可用 `x-office-revision` 头做并发保护 |
| POST | `/api/office/slides/:id/trash` | 移入回收站（兼容套件通用前端调用） |
| POST | `/api/office/slides/:id/restore` | 恢复 |
| POST | `/api/office/slides/:id/duplicate` | 复制为副本（深拷贝，重新分配 slide/element/组合子元素 id） |
| POST | `/api/office/slides/:id/slides` | 新增页 `{layout?, title?, bullets?, notes?, background?, index?, copyFrom?, elements?}`（按当前画布尺寸生成元素） |
| PATCH | `/api/office/slides/:id/slides/:sid` | `{layout?, background?, notes?, transition?, index?, hidden?}`；**（Batch 11）** `hidden:true` 隐藏该页 / `false` 显示（非布尔值 400 `bad_hidden`，见 §2.35） |
| DELETE | `/api/office/slides/:id/slides/:sid` | 删除页（至少保留一页） |
| POST | `/api/office/slides/:id/slides/reorder` | `{order: slideId[]}`（必须包含全部页） |
| POST | `/api/office/slides/:id/slides/:sid/duplicate` | 单页复制（扩展端点） |
| POST | `/api/office/slides/:id/slides/:sid/elements` | `{element}` 或 `{elements: []}`；缺坐标自动排布；支持 `type:"group"`（一般用组合端点）；**（Batch 10）** 元素可带 `link`（严格校验目标页存在 / http(s) URL，非法 400 `bad_link`，超限 400 `too_many_links`） |
| PATCH | `/api/office/slides/:id/slides/:sid/elements/:eid` | `{patch}` 或直接字段；组合的 `x/y/w/h` 变化会同步子元素；越界几何会被钳制；**（Round 4）** 也可直接传 `animation` 对象（局部字段会与已有动画合并；`null` 清除；非法动画 400 `bad_animation`）；**（Round 6）** 可传 `crop`（四边百分比，`null` 清除）与 `mask`（rect/rounded/circle）；**（Batch 4）** 表格可传 `merges`（边界/重叠校验，非法 400 `bad_merges`，`null` 清除）；**（Batch 10）** 可传 `link`（`{kind:"slide",slideId}` / `{kind:"url",url}`，`null` 清除；目标页不存在 / 非 http(s) → 400 `bad_link`，超限 → 400 `too_many_links`）；**（Batch 13）** 可传 `locked`（布尔；非布尔 400 `bad_locked`；已锁定元素只允许改 `locked`，其它修改 403 `element_locked`） |
| DELETE | `/api/office/slides/:id/slides/:sid/elements/:eid` | 删除元素（组合级联删除子元素）；**（Batch 13）** 锁定元素返回 403 `element_locked`（请先解锁） |
| **POST** | **`/api/office/slides/:id/slides/:sid/elements/:eid/animation`** | **（Round 4/6）** 设置元素动画。body 可为 `{animation:{type,direction?,durationMs?,delayMs?,order?,startMode?}}` 或直接 `{type,…}`；`type` 支持进入 4 种 + 强调 4 种 + 退出 3 种；**（Batch 14）** `startMode:"after"｜"with"`（之后 / 同时，缺省 after；非法值 400 且文案含 `startMode`）；缺省 `order` 自动排到本页最后一个动画之后 → `{ok, element, animation, animationSummary, item, deck, slideId}`；非法动画 400、元素/演示不存在 404 |
| **DELETE** | **`/api/office/slides/:id/slides/:sid/elements/:eid/animation`** | **（Round 4）** 清除元素入场动画（幂等，元素本来无动画也返回 200）→ `{ok, element, animation: null, animationSummary:"无动画", item, deck, slideId}` |
| POST | `/api/office/slides/:id/slides/:sid/elements/group` | **（Round 2）** `{elementIds: string[]}`（≥2 个、同一页顶层元素）→ `{group, deck, slideId, item}`；404 元素不存在、400 少于 2 个 / 嵌套超限 |
| POST | `/api/office/slides/:id/slides/:sid/elements/ungroup` | **（Round 2）** `{groupId}` → `{elements[], deck, slideId, item}`；400 不是组合、404 元素不存在 |
| POST | `/api/office/slides/:id/replace-text` | `{find, replace}` → `{replaced}`（组合内文本一并替换） |
| **GET** | **`/api/office/slides/:id/comments?slideId=&resolved=`** | **（Batch 6）** 评论线程列表：只返回根评论（带 `replies[]`），按 deck 页序 → 创建时间排序；可选 `slideId`（页必须存在，否则 404）与 `resolved=0\|1` 过滤 → `{ok, comments, total, unresolvedRoots, replies}`；**（Batch 13）** 根评论与回复都带 `attachments`（旧评论没有该字段） |
| **POST** | **`/api/office/slides/:id/comments`** | **（Batch 6）** 发表评论 `{slideId, elementId?, body, parentId?, author?}`；传 `parentId` 即回复根评论（继承页/元素，`slideId` 可省略；不一致 400）；**（Batch 13）** 可选 `attachments`（`{url,mime,size,name}` 数组或纯 URL 字符串，≤4 张 / 单张 ≤5MB；data URL 会落盘），非法 400 `bad_comment_attachment`；201 → `{ok, comment（含 attachments）, threadId}` |
| **PATCH** | **`/api/office/slides/:id/comments/:commentId`** | **（Batch 6）** `{resolved:true\|false}` 解决 / 重新打开线程（仅根评论；回复单独 resolve → 400 `bad_comment`）→ `{ok, comment}` |
| **DELETE** | **`/api/office/slides/:id/comments/:commentId`** | **（Batch 6）** 删除评论：删根评论级联删除其回复 → `{ok, deleted, repliesDeleted, wasRoot}` |
| **POST** | **`/api/office/slides/:id/ai`** | **（Batch 8）** AI 演示助手（只读）：`{action:"outline"\|"notes"\|"designTips"\|"summary", topic?, pages?, maxPages?, slideId?, instruction?}`；outline → `{ok, action, text, model, slides:[{title,bullets,layout}]}`，其余 → `{ok, action, text, model, slideId}`；**不写 deck、不推进 revision**；未配置模型 400 `ai_unavailable`、非法动作/页 400、畸形大纲 / 上游失败 / 超时 502（见 §2.29） |
| **GET** | **`/api/office/slides/:id/export?format=pptx\|html&animations=0\|1&sections=0\|1&includeHidden=0\|1&printTheme=color\|gray\|dark`** | 文件下载；PPTX 使用实际画布尺寸，**（Batch 5）** 默认写入切换/元素动画/分节，`animations=0` / `sections=0` 可关闭对应后处理；**（Batch 11）** HTML 默认跳过隐藏页，`includeHidden=1` 包含并标记隐藏页（PPTX 始终包含隐藏页并写 `<p:sld show="0">`）；**（Batch 12）** 开启 `showSlideNumbers` 时 HTML 输出 `data-testid="slide-number"` 页码、PPTX 用普通文本写页码并返回 `x-office-warnings`；**（Batch 16）** HTML 打印主题 `printTheme`（缺省 `color`，非法回退 `color`；`buildHtml` 输出 `<body class="print-theme-*">` 与 `@media print` 主题规则），响应头 `x-office-print-theme` 返回规范化主题；`{page}` 页脚变量在两种导出里都会替换；HTML 含切换动画、备注视图、打印开关与响应式缩放脚本 |

**（Batch 2）元素字段扩展**：PATCH 元素 / 添加元素支持 `shape`（32 种枚举，见 §2.12）、
`colWidths`（表格列宽权重，`null` 清除）、`style.align` / `style.cellBg`（表格单元格对齐/底色）、
`chartType`（7 种，见 §2.14）、`legend` / `dataLabels` / `colors` / `xAxisTitle` / `yAxisTitle`
（图表配置，`colors` 传 `null` 恢复默认）。表格元素也接受 `data:{rows,header,colWidths}` 写入形式。
PPTX 导出接口在存在降级项（当前只有组合图 → 柱状图）时额外返回
`x-office-warnings`（URL 编码的中文说明，`；` 分隔）与 `x-office-warning-count` 响应头，
文件流本身不变，旧客户端忽略该头即可。

**（Batch 4）HTTP 契约扩展**：

- `PATCH /:id` 的整稿 `deck` 可带 `sections`：严格校验（≤50 节、节 id 合法唯一、名称 1–80 字、
  `slideIds` 都是真实页且全局不重复），非法 → **400 `bad_sections`** 且不写库；
  整稿里不带 `sections` 视为清除全部分节；`DELETE /:id/slides/:sid` 自动从分节移除该页、
  `POST /:id/slides/reorder` 后节内顺序跟随新页序。
- `PATCH .../elements/:eid` / `POST .../elements` 的表格元素可带 `merges`：边界与重叠严格校验，
  非法 → **400 `bad_merges`**；`merges: null` 清除；`data.merges` 嵌套写法同样接受。
- `POST /import` 现在把图表与表格合并单元格导入为真实元素（不再计入 warnings）；
  无法解析的图表降级为占位矩形并返回按页聚合的中文警告；**（Batch 7 起）** PPTX 内置分节
  （`sectionLst`）会真实导入为 `deck.sections`，不再警告忽略（见 §2.28）。
- `GET /:id/export?format=pptx` 的分节警告加入既有 `x-office-warnings` 响应头。

**（Batch 5）HTTP 契约扩展（向后兼容）**：

- `GET /:id/export` 新增可选查询参数 `animations` / `sections`（`0`/`1`、`false`/`true`；
  默认都为 1）：控制 PPTX 后处理是否写入页面切换 + 元素动画 / PowerPoint 分节；
- `x-office-warnings` 现在还会包含后处理产生的动态警告：组合元素动画无法写入、
  空分节未写入、部分动画元素找不到对应形状、后处理失败已回退原始文件等；
  正常写入动画/切换/分节不产生警告；响应头最多去重后返回；
- 导入端点（Batch 5 时）行为不变：PPTX 动画/切换/分节不导入（中文 warnings），仅导出会写入；
  **（Batch 7 起）导入会反向还原动画/切换/分节**，见 §2.28 与下方 Batch 7 HTTP 扩展；
- 录制为**纯前端能力**：不新增 HTTP 端点，不改变任何服务端数据与 revision 语义。

**（Batch 6）HTTP 契约扩展（评论线程）**：

- 新增 4 个评论端点（见上表）：`GET/POST /api/office/slides/:id/comments`、
  `PATCH/DELETE /api/office/slides/:id/comments/:commentId`；
- 评论存独立表 `office_slide_comments`：**不写 deck、不推进 revision**，因此评论请求
  **不接受 `expectedRevision`**，写成功响应也不带 `revision`；deck 的 `GET/PATCH` 语义不变；
- 校验失败：演示 404 `not_found`、页 404 `not_found`、父评论 404 `comment_not_found`、
  元素不存在 400 `element_not_found`、空/超长正文 400 `bad_comment`、单份演示超过
  300 条 400 `too_many_comments`；
- `DELETE /:id?force=1` 彻底删除演示时在同一事务内清空该演示评论；软删除（回收站）
  保留评论；删除页 / 删除元素 / 整稿 PATCH 移除页或元素时级联清理对应评论。

**（Batch 7）HTTP 契约扩展（向后兼容）**：

- `POST /import` 响应新增 `stats: {slides, transitions, animations, sections}`，
  `warnings` 语义不变（无法识别的切换 / 动画预设、目标形状数量不匹配、被跳过的
  SmartArt 等都会以中文 warning 返回）；
- 导入的 deck 现在会带 `transition`（六种）、元素 `animation`（11 种）与 `sections`
  （节名 + 页归属），与手工编辑的数据完全同构；旧客户端忽略 `stats` 即可；
- 端点路径、请求体、错误码与 `revision:1` 语义全部不变（零迁移，旧 PPTX 仍按旧行为导入
  并返回空 stats / 原有 warnings）。

**（Batch 8）HTTP 契约扩展（AI 演示助手，向后兼容）**：

- 新增只读端点 `POST /api/office/slides/:id/ai`（见 §2.29）：成功
  `{ok:true, action, text, model, slides?, slideId}`，失败 `{ok:false, code, error}`；
  请求体不包含 deck 正文——服务端从**已保存的 deck** 现算当前页 / 页标题列表 / 元素摘要，
  因此 AI 调用**不写 deck、不推进 revision**，也不接受 `expectedRevision`；
- 错误码：400 `ai_unavailable` / `ai_bad_action` / `ai_bad_slide` / `ai_empty`，
  502 `ai_bad_output` / `ai_failed` / `ai_timeout`；
- 录制摄像头画中画是**纯前端能力**：不新增 HTTP 端点、不改变服务端数据与 revision 语义
  （见 §2.30）。

**（Batch 10）HTTP 契约扩展（向后兼容）**：

- `PATCH /:id/layouts/:layoutId` 的 body 新增可选 `placeholders`（title/body/footer 的 `{x,y,w,h,textStyle?}`，
  局部合并 / 角色 `null` 移除 / 字段 `null` 恢复默认；坐标按 960×540 设计画布校验，越界 400 `bad_layout_field`）；
- `POST …/elements` 与 `PATCH …/elements/:eid` 的元素字段新增 `link`：`{kind:"slide",slideId}`
  （目标页必须存在）或 `{kind:"url",url}`（仅 http(s)、≤2000 字符）；`null` 清除；
  非法 → 400 `bad_link`，每页 >20 / 全稿 >200 → 400 `too_many_links`；
- 整稿 `PATCH /:id` 的 `deck` 仍按宽松规范化：指向不存在页 / 非 http(s) / 超限的链接会被丢弃
  （不写坏数据），占位符文本按布局样式重新物化；`PATCH /:id/slides/:sid` 切换版式会保留占位符内容；
- 端点路径、其余请求字段、错误码与 revision 语义全部不变（零迁移，旧 deck / 旧客户端不受影响）。

**（Batch 11）HTTP 契约扩展（向后兼容）**：

- `PATCH /:id/slides/:sid` 新增可选 `hidden: true|false`：隐藏 / 显示该页（`false` 删除字段，
  缺省即显示）；非布尔值 → 400 `bad_hidden`，不写库、不推进 revision。批量隐藏用整稿
  `PATCH /:id {deck}`（一次写多页，revision 只 +1）；`reorder` / 复制 / 导入的 hidden 语义不变；
- `PATCH /:id/layouts/:layoutId` 新增 `footerText: string|null`（母版页脚文本，≤200 字，
  trim 后存储；`null` / 空串清除；超长 / 非字符串 → 400 `bad_layout_field`）；
  `placeholders.footer` 的严格校验与 Batch 10 相同（角色 `null` 移除、字段 `null` 恢复默认）；
- `GET /:id/export?format=html` 新增可选 `includeHidden=0|1`（默认 0：跳过隐藏页；
  `1` 包含隐藏页并加 `data-hidden="1"` / `deck-hidden-badge` 标记）。PPTX 导出**始终包含**隐藏页，
  由后处理写 `<p:sld show="0">`（`PptxPostStats.hiddenSlides` 统计写入数量）；
- `GET /:id` 与列表的 `item.meta.hidden` 暴露隐藏页数量；整稿 `PATCH /:id` 的 `deck`
  宽松规范化：`hidden` 只保留显式 true、`footerText` 截断 / 空串丢弃，不会写坏数据；
- 端点路径、其余请求字段、错误码与 revision 语义全部不变（零迁移，旧 deck / 旧客户端不受影响）。

**（Batch 13）HTTP 契约扩展（向后兼容）**：

- `POST /:id/comments` 新增可选 `attachments`（`{url,mime,size,name}` 数组或纯 URL 字符串数组）：
  ≤4 张、单张 ≤5MB、仅 png/jpeg/webp/gif；`url` 只接受 `/api/office/files/…` 或图片 data URL
  （有 store 时先落盘再规范化，并按磁盘真实文件校验 MIME / 大小）；非法 → 400
  `bad_comment_attachment`（带「第 N 个图片附件」序号中文说明）；创建与回复都支持；
  `GET /:id/comments` 的根评论与回复都返回 `attachments`，旧评论（列 NULL）没有该字段；
- `PATCH …/elements/:eid` 新增 `locked: true|false`：非布尔 → 400 `bad_locked`；已锁定元素只允许
  「仅改 `locked`」的 PATCH，其它字段修改 / 动画设置 → 403 `element_locked`；
  `DELETE …/elements/:eid` 对锁定元素 → 403 `element_locked`；`POST …/elements` 的元素也接受
  `locked`（新建即可锁定）；整稿 `PATCH /:id {deck}` 不经过锁定守卫（保存 / 撤销链路不受影响），
  `locked` 随整稿持久化；
- 评论附件**不写 deck、不推进 revision**（评论链路口径与 Batch 6 相同）；元素锁定走既有元素
  PATCH / 整稿 PATCH，revision 语义不变；
- 评论图片上传复用共享端点 `POST /api/office/uploads`（docs 应用注册），无新增端点；
- 端点路径、其余请求字段、错误码与 revision 语义全部不变（唯一 DB 变化是评论表新增可空列
  `attachments_json`，由 slides 模块惰性幂等迁移，旧评论 / 旧客户端不受影响）。

其它套件共享路由（`/api/office/overview|search|folders|capabilities`）由
`server/apps/registry.ts` 提供，`slidesApp.stats()/search()` 已接入。

> 导入传输说明：JSON `{pptxBase64}` 契约受服务端全局 `express.json({limit:"6mb"})` 约束
> （base64 膨胀约 4/3，可传原始文件约 4.4MB）；编辑器对 >3.5MB 的文件自动改用
> `application/octet-stream` 直传，因此 UI 上 15MB 以内的 PPTX 都能导入。

## 4. Agent 工具（插件 `office_slides`）

**27 个工具**，全部在工具网关中可开关、审计；`slides_delete` 为 `dangerous`，其余读工具
`read`、写工具 `write`。工具 spec 总量受 prompt 预算约束：**≤ 26,600 JSON 字符**
（Batch 16：`slides_export` 新增 `printTheme`（color/gray/dark，HTML 打印主题），工具数仍 27，
spec 预算 26,000 → 26,600，27 个工具实测 **16,619** 字符；
Batch 15：新增 `slides_manage_layout`（自定义版式 list / create / delete），工具数 26 → 27，
`slides_update_layout.layoutId` 从内置 enum 改为 string（同时接受 `custom:<slug>`），
27 个工具实测 **16,522** 字符；
Batch 14：工具数 26；`slides_set_animation` 的 animation schema 新增 `startMode`
枚举（after/with）与说明，实测 26 个工具共 **16,048** 字符；Batch 13 为 24,400 预算 / 15,966 实测；
Batch 10 为 22,400 预算 / 15,541 实测，
Batch 9 为 21,200 / 14,389，Batch 8 为 20,600 / 14,389，Batch 7 为 19,600 / 14,389，
Batch 6 为 18,800 / 14,395，Batch 5 为 13,695，Batch 4 为 13,526，Batch 3 为 13,450，
Batch 2 为 13,261、Round 6 为 12,431）。
**Batch 16 的打印主题是无障碍 / 打印能力**：不新增工具（`slides_export.printTheme` 走既有
导出工具），放映 / 演讲者视图无障碍与快捷键总览是纯前端能力（`a11y.ts` / `shortcuts.ts`），
不新增端点、不改 revision 语义。
**Batch 3 的时间轴 / 放映控制 / 智能参考线均为前端能力**：不新增工具、不新增端点，
复用既有元素动画端点（`slides_set_animation` / `slides_update_element`）与整稿 PATCH；
模板分类只出现在 `GET /templates` 的展示字段里。
**Batch 4 的图表导入 / 分节 / 表格合并 / 讲义打印同样不新增工具**：图表导入走既有
`slides_import_pptx`，分节与打印是数据 / 前端能力（分节通过整稿 PATCH 由编辑器维护，
Agent 只能通过 `slides_get_deck` 读到分节摘要），表格合并走
`slides_add_elements` / `slides_update_element` 的 `merges` 字段（新增到元素 schema）。
**Batch 5 的动画/切换/分节导出都走既有 `slides_export`**（新增两个可选开关注入 spec：
`includeAnimations` 默认 true——把切换写 `<p:transition>`、元素动画写 `<p:timing>`；
`includeSections` 默认 true——把分节写 `p14:sectionLst`）；**演示录制是纯前端能力**，
不新增工具。
**Batch 6 新增评论工具 `slides_comment`**：一个工具覆盖 `action: list / create / reply /
resolve / delete`（评论是独立表，不写 deck、不推进 revision，因此**不接受
`expectedRevision`**；回复只能挂根评论、解决状态属于线程）；工具数 25 → **26**，
spec 预算 17,600 → **18,800**。
**Batch 7 的切换 / 动画 / 分节导入还原走既有 `slides_import_pptx`**：不新增工具、不新增
端点；工具返回文本补充「切换 n 处 / 动画 n 个 / 分节 n 个」，spec 预算 18,800 → **19,600**
（实测 14,389）。
**Batch 8 的演示 AI 助手与录制摄像头画中画都不新增工具**：AI 是编辑器内的只读 HTTP 能力
（`POST /:id/ai`，不写 deck、不推进 revision），录制是纯前端 `getDisplayMedia` +
`getUserMedia` + canvas 合成；工具数保持 **26**，spec 预算 19,600 → **20,600**（实测 14,389）。
**Batch 9 的演讲者多屏与拖拽排序同样不新增工具 / 端点**：多屏检测、屏幕选择、
`window.open` 定位与全屏、缩略图 / 时间轴拖拽都是前端能力，写操作复用既有
`POST /:id/slides/reorder` 与整稿 PATCH（均带 `expectedRevision`）；工具数保持 **26**，
spec 预算 20,600 → **21,200**（实测 14,389）。
**Batch 10 的母版占位符与元素超链接同样不新增工具**：占位符位置走
`slides_update_layout.placeholders`（元素 schema 之外的布局字段，新增 `placeholders` 参数与说明），
元素链接走 `slides_update_element.patch.link` / `slides_add_elements[].link`（元素 schema 新增
`link` 字段，跳页 / 网址二选一），新建页与切换版式由既有 `slides_add_slide` /
`slides_update_slide` 自动应用占位符；`slides_get_deck` 输出占位符标记与 🔗 链接摘要；
工具数保持 **26**，spec 预算 21,200 → **22,400**（实测 15,541）。

**Batch 11 的隐藏幻灯片 / 分节拖拽 / 页脚占位符同样不新增工具**：隐藏页走
`slides_update_slide {hidden:true|false}`（批量隐藏由编辑器走整稿 PATCH）、HTML 导出
`includeHidden` 走 `slides_export`、母版页脚走 `slides_update_layout {footerText}`
（`placeholders.footer` 沿用 Batch 10 参数）；新建页自动创建页脚元素由 `slides_add_slide`
服务端完成；`slides_get_deck` 输出「隐藏页（N 页）」摘要并在页行标「已隐藏」、
页脚元素标〔页脚占位符〕；分节拖拽是纯前端能力（整稿 PATCH 保存）**没有专用工具**。
工具数保持 **26**，spec 预算 22,400 → **23,600**（实测 15,733）。

**Batch 12 的自动放映 / 幻灯片编号同样不新增工具**：两者都是 deck 级字段
（`autoPlay` / `showSlideNumbers` / `slideNumberStart`），由编辑器「放映与页码」面板或
整稿 PATCH 维护（Agent 工具没有整稿写入入口，但可通过 `slides_get_deck` 读到摘要）；
`slides_update_layout {footerText}` 的字段说明补充 `{page}` 页码变量；
`slides_get_deck` 新增「页码：显示（起始 N）· 自动放映：默认开启 · N 秒/页 · 循环」摘要行；
放映 HUD / 演讲稿同步 / 画布页码 / 打印页码都是纯前端能力。
工具数保持 **26**，spec 预算 23,600 → **24,400**（实测 15,754）。

**Batch 13 的评论图片附件 / 元素锁定同样只扩展现有工具**：`slides_comment` 新增可选
`attachments`（≤4 张）、`slides_update_element` 新增顶层 `locked` 布尔参数、
`slides_add_elements` 的元素 schema 接受 `locked`；工具数保持 **26**，spec 预算保持
**24,400**（实测 15,966）。

**Batch 14 的「同时 / 之后」与录制剪辑**：动画起始方式走既有 `slides_set_animation`
（animation schema 新增 `startMode` 枚举 after/with，说明「之后/同时播放」），也支持
`slides_update_element.patch.animation.startMode`；时间轴面板切换与录制剪辑都是纯前端
能力（剪辑不写服务端、不新增工具）。工具数保持 **26**，spec 预算 24,400 → **25,200**
（实测 16,048）。

**Batch 15 新增自定义版式管理工具 `slides_manage_layout`**（工具 26 → 27，spec 预算
25,200 → **26,000**）：`{deckId, action: list|create|delete, key?, name?, base?}`——
`list` 列出自定义版式（名称 / key / 基于版式 / 使用页数），`create` 从 base 内置版式克隆
样式与占位符（key 缺省自动生成），`delete` 删除自定义版式（使用它的页面回退 base，
内置版式不可删除）；同时 `slides_update_layout.layoutId` 接受 `custom:<slug>`（只允许
titleStyle / bodyStyle / placeholders / footerText），`slides_add_slide` / `slides_update_slide`
的 `layout` 也接受自定义 key；`slides_get_deck` 输出「自定义版式（N 个）」摘要；
备注视图增强（字号 / 折叠 / 计时器重置 / 打印备注页字号）都是纯前端能力，不进入工具 spec。

**乐观并发（Round 5/6）**：`slides_list` / `slides_search` 的行与 `slides_get_deck` 的标题行都输出「版本 N」；20 个写工具（`slides_add_slide`、`slides_update_slide`、`slides_update_layout`、
`slides_manage_layout`、`slides_delete_slide`、`slides_reorder_slides`、`slides_add_elements`、`slides_update_element`、
`slides_delete_element`、`slides_set_animation`、`slides_group_elements`、`slides_ungroup_elements`、
`slides_set_theme`、`slides_set_notes`、`slides_replace_text`、`slides_duplicate_slide`、
`slides_duplicate`、`slides_trash`、`slides_restore`、`slides_delete`）都有可选 `expectedRevision`
（number，说明「期望版本号，防覆盖」）。
成功结果末尾返回「新版本 N，可作下次写入的 expectedRevision」；过期时 tool 返回 `isError: true` 的中文
提示（含「已在别处更新」、你的版本与当前版本），Agent 应先 `slides_get_deck` 重新读取再重试。

| 工具 | risk | 说明 |
|---|---|---|
| `slides_list` | read | 列出演示（回收站/收藏/文件夹过滤） |
| `slides_search` | read | 按标题/正文搜索，返回片段 |
| `slides_create` | write | 新建（模板或 `slides[]` 逐页定义） |
| `slides_import_pptx` | write | **（Round 3/Batch 7）** `{pptxBase64, title?, folderId?}` 导入 PPTX，返回 id、页数、画布尺寸、`stats {slides,transitions,animations,sections}` 与警告清单；**（Batch 4）** 图表 / 表格合并单元格真实导入，无法解析的图表降级占位矩形并给中文警告；**（Batch 7）** 页面切换 / 元素动画 / 分节真实还原，无法识别项降级为中文 warning |
| `slides_get_deck` | read | 读取画布尺寸、主题、每页 slideId、元素 elementId/坐标/文本、备注；组合显示子元素数量；**（Round 4）** 带动画的元素追加 `⚡类型#顺序` 标记；**（Batch 4）** 有分节时额外输出「分节（N 个）：名称（页数）」摘要；**（Batch 10）** 占位符元素追加「〔标题占位符〕/〔正文占位符〕」标记、带链接元素追加 `🔗跳转到第 N 页 / 🔗打开网址：…` 摘要；**（Batch 11）** 额外输出「隐藏页（N 页）：第 x、y 页」摘要、页行标「已隐藏」、页脚元素追加〔页脚占位符〕 |
| `slides_add_slide` | write | 新增页（版式/物料/备注/复制已有页）；**（Batch 10）** 按版式母版占位符自动创建/定位 title/body 占位符元素；**（Batch 11）** 版式配置了 `footerText` 时自动创建页脚占位符元素 |
| `slides_update_slide` | write | 修改版式/背景/备注/切换/顺序或隐藏状态；**（Batch 10）** 切换版式保留占位符内容，只更新位置尺寸与样式；**（Batch 11）** `hidden:true|false` 隐藏 / 显示该页（放映 / 打印 / HTML 导出跳过，PPTX 写隐藏页） |
| `slides_update_layout` | write | **（Round 6）** 编辑版式母版的背景/标题样式/正文样式/强调色（`{deckId, layoutId, background?, titleStyle?, bodyStyle?, accentColor?, reset?}`）；同版式页自动继承；`reset:true` 重置该版式；**（Batch 10）** 新增 `placeholders: {title?,body?,footer?}`（`{x,y,w,h,textStyle?}`，角色 / 字段 `null` 清除，越界 400）；**（Batch 11）** 新增 `footerText`（母版页脚文本，≤200 字，`null` 清除；新建页自动创建页脚元素）；**（Batch 15）** `layoutId` 接受 `custom:<slug>`（自定义版式可改 titleStyle/bodyStyle/placeholders/footerText，或用 `name` 重命名；背景 / 强调色跟随 base） |
| `slides_manage_layout` | write | **（Batch 15）** 自定义版式管理：`{deckId, action: "list"\|"create"\|"delete", key?, name?, base?}`；create 从 base 内置版式克隆样式/占位符（key 缺省 `custom:lay_…`，≤20 个）、delete 删除并让使用页回退 base（内置版式不可删）、list 返回名称 / key / 基础版式 / 使用页数；写操作支持 `expectedRevision` |
| `slides_delete_slide` | write | 删除页（至少保留一页） |
| `slides_reorder_slides` | write | 按 slideId 数组重排 |
| `slides_add_elements` | write | 添加文本/形状/图片/表格/图表，缺坐标自动排布；可顺带带 `animation`；**（Batch 4）** 表格可带 `merges`（非法返回中文错误）；**（Batch 10）** 元素可带 `link`（跳页 / 网址，非法 / 超限返回中文错误）；**（Batch 13）** 元素可带 `locked:true` 新建即锁定 |
| `slides_update_element` | write | 修改元素几何/文本/样式/数据；组合几何变化同步子元素；`patch.animation` 也可设置动画；**（Batch 4）** `patch.merges` 设置/清除表格合并；**（Batch 10）** `patch.link` 设置/清除元素链接（`null` 清除，返回链接中文摘要）；**（Batch 13）** 顶层 `locked` 或 `patch.locked` 锁定/解锁（锁定元素再改其它字段返回中文「已锁定」错误，需先解锁） |
| `slides_set_animation` | write | **（Round 4/6）** 设置/清除元素动画：`{deckId, slideId, elementId, animation}`，`animation` 为 `{type,direction?,durationMs?,delayMs?,order?}` 或 `null`（清除）；type 进入 4 种 + 强调 4 种 + 退出 3 种；返回元素 id 与中文动画摘要 |
| `slides_group_elements` | write | **（Round 2）** 组合同一页多个元素，返回 groupId |
| `slides_ungroup_elements` | write | **（Round 2）** 取消组合，子元素还原为独立元素 |
| `slides_delete_element` | write | 删除元素（组合级联删除） |
| `slides_set_theme` | write | 切换内置主题或自定义主题对象 |
| `slides_set_notes` | write | 设置/清空演讲者备注 |
| `slides_replace_text` | write | 全文替换（正文/表格/图表/备注/组合内） |
| `slides_comment` | write | **（Batch 6）** 幻灯片 / 元素评论：`{deckId, action, slideId?, elementId?, body?, parentId?, commentId?, resolved?, author?}`；`action:list` 按页序返回线程（含回复 / 未解决数）、`create` 按页/元素发表、`reply` 回复根评论、`resolve` 解决 / 重新打开、`delete` 删除（根评论级联回复）；评论独立表，不占用 revision；**（Batch 13）** 新增 `attachments`（≤4 张图片 URL / data URL，创建与回复都支持；list 输出「（附件：N 张图片（…））」） |
| `slides_export` | write | 生成 PPTX/HTML 并返回下载地址与大小；**（Batch 5）** `includeAnimations`（默认 true，写入切换 + 元素动画）/ `includeSections`（默认 true，写入分节）可关闭后处理；**（Batch 11）** `includeHidden`（默认 false，HTML 包含并标记隐藏页；PPTX 始终包含隐藏页）可开启隐藏页导出；**（Batch 16）** `printTheme`（`color` / `gray` / `dark`，默认 color，HTML 打印主题；非法回退 color）可控制打印视觉；返回文本说明写了哪些内容、打印主题、隐藏页处理与 warnings |
| `slides_duplicate` | write | 复制整份演示 |
| `slides_duplicate_slide` | write | 复制指定页 |
| `slides_trash` | write | 移入回收站 |
| `slides_restore` | write | 从回收站恢复 |
| `slides_delete` | dangerous | 彻底删除（默认 force=true） |

工具共享能力目录：`GET /api/office/capabilities` 会返回 `pluginId: "office_slides"`
与全部工具 schema（Batch 2 起 `shape` 枚举 32 种、`chartType` 枚举 7 种，并新增
`colWidths` / `style` / `legend` / `dataLabels` / `colors` / `xAxisTitle` / `yAxisTitle`
字段说明）。**27 个工具**（Batch 6 新增 `slides_comment`、Batch 15 新增
`slides_manage_layout`），旧工具名 / 参数向后兼容。画布尺寸目前通过 `PATCH /api/office/slides/:id` 的 `size` 或整稿
`deck` 保存，Agent 需要改比例时可先 `slides_get_deck` 读取 `deck.size`，再用其它 UI/HTTP 路径修改。

## 5. 数据与事务

- 表 `office_slides`（Foundation 已建）：`content_json` 存整份演示 JSON，索引列为
  `title/starred/trashed/folder_id/updated_at/text_content`。
  **（Batch 6）** 评论使用独立表 `office_slide_comments`（见 §2.27），由 slides 模块
  `ensureSlideCommentSchema()` **幂等 CREATE**（不改共享 `server/apps/db.ts`，首次涉及评论的
  读写 / 删除时惰性建表），`(deck_id, slide_id)` 索引；评论**不写 deck、不推进 revision**，
  删除页 / 元素 / 彻底删除演示 / 整稿移除内容时在同一事务内级联清理。
  **（Batch 13）** 评论表新增可空 JSON 列 `attachments_json`：`ensureSlideCommentSchema()`
  在 `CREATE TABLE IF NOT EXISTS` 后用 `PRAGMA table_info` 检查，旧库缺失时幂等
  `ALTER TABLE ADD COLUMN`（旧评论保持 NULL = 无附件）；元素锁定是图片 / 文本等元素上的
  `locked` 字段（`content_json` 的一部分），**无 schema 迁移**，旧 deck 完全兼容。
  元素动画只是 `content_json` 里元素上的 `animation` 字段（Round 4），
  **（Round 6）** 母版样式是 `DeckContent.layouts`、图片裁剪/蒙版是 image 元素的
  `crop` / `mask` 字段——都无需迁移。
  **（Batch 10）** 占位符位置是 `DeckContent.layouts[layout].placeholders`、
  占位符标记是文本元素的 `placeholder`、元素链接是元素的 `link`——同样只是 `content_json`
  的一部分，**无 schema 迁移**，旧 deck 不带这些字段完全兼容；链接的数量上限与
  目标页校验在服务层写入路径 / 整稿规范化中完成。
  **（Batch 4）** 幻灯片分节是 `DeckContent.sections`、表格合并是 table 元素的
  `merges` 字段——同样只是 `content_json` 的一部分，**无 schema 迁移**；旧 deck 不带
  这两个字段完全兼容。分节校验（`bad_sections`）与合并校验（`bad_merges`）都在写事务内
  先于内容写入完成，非法请求不会改变 `content_json` / `revision`。
  **（Batch 11）** 隐藏页是 `Slide.hidden`、母版页脚是 `layouts[layout].footerText`
  （页脚占位符元素只是带 `placeholder:"footer"` 的普通文本元素）——同样只是 `content_json`
  的一部分，**无 schema 迁移**；隐藏状态与页脚文本都随整稿规范化 / 事务写入，revision 语义不变。
  **（Round 5）** schema v2 为三个办公应用统一新增 `revision INTEGER NOT NULL DEFAULT 1`
  （`server/apps/db.ts` 迁移，旧档自动为 1）。
- 每次写入：`db.transaction(() => { 读 row → 修改 JSON → UPDATE content_json + text_content + updated_at })`，
  事务内异常整体回滚；`text_content` 与内容始终同步。
- **revision 提交协议（Round 5）**：服务层所有演示写操作统一走 `commitDeck()` →
  `withRevisionWrite(db, "office_slides", id, expected, write)`（共享 `server/apps/revision.ts`）：
  同一事务内先 `assertExpectedRevision`（不匹配抛 `RevisionConflictError`，HTTP 409 / 工具 isError），
  再写内容，最后 `revision = revision + 1`。因此「校验 + 内容 + 版本」要么全部生效、要么全部回滚；
  冲突请求不会写内容也不会消耗 revision。回收站/恢复/彻底删除用同一事务内的
  `assertExpectedRevision` + `bumpRevision`。整稿 PATCH、页面/元素/动画/组合/备注/主题/替换文本
  全部覆盖。不带 `expectedRevision` 的调用保持向后兼容的 last-writer-wins（仍递增）。
- 所有时间戳来自 `server/clock.ts`，id 形如 `sld_… / sl_… / el_… / scmt_…`（评论）；
  评论写操作是独立 `INSERT/UPDATE/DELETE`（不经过 `withRevisionWrite`），因此
  **评论不改变演示 revision，也不会触发 409**。

## 6. 前端实现要点

- 列表页：搜索（标题/预览/主题）、全部/收藏/回收站、文件夹筛选、模板新建、行操作
  （收藏/重命名/复制/移动/回收/恢复/彻底删除），空状态与 toast。
- 编辑器：左缩略图（按当前画布比例缩放，新增/复制/删除/上移/下移）、中间按 `deck.size`
  等比的画布（选中、多选、拖拽、8 向缩放、旋转、对齐吸附与参考线、原位 contentEditable
  富文本编辑、组合整体拖拽/缩放）、右侧属性面板（几何/层级/文本/形状/图片/表格/图表/
  背景/备注/切换/组合/**（Batch 10）链接区与占位符提示**）。
- **（Batch 10）母版占位符 UI**：布局面板「占位符位置与尺寸」（`slides-layout-placeholders`）
  可开关 / 编辑 title、body 的 x/y/w/h（`slides-layout-placeholder-<role>-x|y|w|h`）；
  切换版式时编辑器本地调用 `switchLayoutPlaceholders`（保留内容、补缺失占位符），
  改布局标题/正文样式时 `applyPlaceholderInheritance` 即时同步占位符文本样式；
  属性面板改文字/段落样式时 `detachPlaceholder` 解除继承。画布元素显示 🔗 角标
  （`slide-link-badge`），放映时点击带链接元素跳页 / 开网址（`hitTestElementLink`，
  按画布坐标命中、stopPropagation）。
- **画布尺寸 UI**：顶部「画布」下拉提供 16:9 / 4:3 / 16:10 / 自定义；
  自定义时出现宽高输入与「应用」按钮（`data-testid="slides-canvas-size"`，
  宽高输入 `data-testid="slides-canvas-width"` / `data-testid="slides-canvas-height"`）。
  切换比例会按新尺寸等比缩放整份 deck，并触发 800ms debounce 自动保存。
- **组合 UI**：多选后属性面板「组合」按钮（`data-testid="slides-group"`）调用
  `POST …/elements/group`，选中组合后「取消组合」（`data-testid="slides-ungroup"`）调用
  `POST …/elements/ungroup`；组合可整体拖拽/缩放/删除，组合信息显示
  `data-testid="slides-group-info"`。快捷键 `Ctrl+G` / `Ctrl+Shift+G`。
- **PPTX 导入 UI（Round 3）**：列表页「📥 导入 PPTX」按钮（`data-testid="slides-import"`）
  打开隐藏的 `<input type="file" accept=".pptx">`（`data-testid="slides-import-input"`），
  读取本地文件 → 校验后缀/空文件/≤15MB → 调 `POST /api/office/slides/import`。
  ≤3.5MB 的文件按契约发 base64 JSON；更大的文件改发 `application/octet-stream` 二进制
  （避开服务端全局 JSON 6MB 上限）。导入中显示进度条提示
  （`data-testid="slides-import-status"`，含文件名与「本地解析，不会上传到第三方」）；
  无警告时直接打开编辑器；有跳过项时弹出警告清单
  （`data-testid="slides-import-warnings"`，每条 `data-testid="slides-import-warning"`），
  可「留在列表」或「打开演示」。**（Batch 7）** 后端返回 `stats` 时，toast 与警告弹窗会显示
  「切换 n 处 / 动画 n 个 / 分节 n 个」摘要（`importStatsSummary()`，弹窗
  `data-testid="slides-import-stats"`）。
- **打印 / 讲义 UI（Round 3）**：编辑器顶栏「🖨 打印」按钮（`data-testid="slides-print"`）
  与「备注」勾选框（`data-testid="slides-print-notes"`，默认勾选）。点击后用 React Portal
  把打印层渲染到 `document.body`（`data-testid="slides-print-view"`），每页一个
  `.slides-print-page`，待排版后调用 `window.print()`；`@media print` 隐藏 `#root`
  应用外壳、只显示讲义层，每页 `break-after: page`，A4 横向 + 10mm 页边距，按
  `printPageMetrics()` 等比缩放画布，可选在页面下方渲染演讲者备注小字（无备注显示
  「（本页无备注）」）。打印结束自动移除打印层并恢复页面标题。
  **导出 PDF 路径**：点「打印」→ 浏览器/Electron 打印对话框 → 目标「另存为 PDF」→ 保存
  （Chromium 会保留每页一张幻灯片的讲义分页）。
- **元素动画 UI（Round 4 / 6）**：属性面板「动画」区（`data-testid="slide-animation"`）：
  类型下拉 `slide-animation-type` 按「进入 / 强调 / 退出」用 `<optgroup>` 分组
  （无 / 淡入 / 滑入 / 缩放进入 / 飞入 / 脉冲 / 放大 / 旋转 / 变色 / 淡出 / 滑出 / 缩放退出）、
  方向下拉 `slide-animation-direction`（滑入/飞入/滑出显示）、时长 `slide-animation-duration`、
  延迟 `slide-animation-delay`、顺序 `slide-animation-order`、摘要 `slide-animation-summary`、
  移除按钮 `slide-animation-remove`。修改走本地即时 deck + 800ms 自动保存；新建动画的
  order 自动取当前页 `max+1`。画布上带 `data-animation` 的元素显示 `⚡顺序` 徽标
  （`data-testid="slide-animation-badge"`）。顶栏「⚡ 预览动画」
  （`data-testid="slides-animation-preview"`）在当前页用 CSS 时间轴重播（无动画时禁用）。
- **动画时间轴 UI（Batch 3）**：顶栏「⏱ 时间轴」（`data-testid="slides-timeline-open"`）
  打开右侧抽屉 `data-testid="slides-timeline"`：行容器 `slides-timeline-rows`，每行
  `slide-timeline-row`（含序号 / 元素摘要 / 分组 / 类型 / 开始时间 / 时长 / 延迟），
  行内输入 `slide-timeline-duration` / `slide-timeline-delay`，上移/下移
  `slide-timeline-up|down`（分组边界禁用）、清除 `slide-timeline-clear`；
  底部批量区 `slide-timeline-batch`：候选元素复选框 `slide-timeline-candidate`、
  类型下拉 `slide-timeline-batch-type`、应用 `slide-timeline-batch-apply`、
  清除所选 `slide-timeline-batch-clear`、清除本页全部 `slide-timeline-clear-all`。
  面板只调用编辑器回调（本地即时修改 + 800ms 整稿自动保存），不直接发请求。
- **拖拽排序 UI（Batch 9）**：左侧缩略图 `slide-thumb` 原生 `draggable`，拖拽中
  `data-dragging="1"`，目标缩略图 `data-drop-position="before|after"`（CSS 上 / 下高亮线），
  分节容器 / 节标题接收跨节拖拽（拖到节标题或空白区 = 追加到该节末尾），原有上移 / 下移
  按钮保留；动画时间轴 `slide-timeline-row` 整行 `draggable`，用
  `data-drop-allowed="1|0"` + `drop-target` / `drop-blocked` / `drop-before|after`
  给出落点反馈，跨组拒绝并给中文提示；纯函数 `reorderSlides` / `moveSlideToSection` /
  `dragSlideTo` / `reorderTimelineRows` 在 `drag-reorder.ts`，保存链路见 §2.32。
- **演讲者多屏 UI（Batch 9）**：演讲者控制台「观众窗口」区（`.slides-presenter-audience-screen`）
  显示 `slides-audience-screen` 状态（`data-screen-mode|count|index|fullscreen`）、
  屏幕下拉 `slides-audience-screen-select`、全屏 `slides-audience-fullscreen`、
  移到下一屏 `slides-audience-screen-next`、提示 `slides-audience-screen-hint`；
  `F` / `M` 键与控制台按钮共用同一套 `Presenter` 状态（见 §2.31）。
- **母版 / 布局编辑 UI（Round 6）**：顶栏「布局」按钮（`data-testid="slides-layout-open"`）
  打开面板 `data-testid="slides-layout-editor"`：目标版式 `slides-layout-target`、背景类型
  `slides-layout-background-type`（跟随主题/纯色/渐变/图片）、背景值
  `slides-layout-background-value` / `slides-layout-background-image`、标题
  `slides-layout-title-size|color|bold|align`、正文
  `slides-layout-body-size|color|align|lineheight`、强调色 `slides-layout-accent`、
  应用范围 `slides-layout-apply-page|apply-layout|apply-all`、重置 `slides-layout-reset`。
  修改写入本地 `deck.layouts` 并自动保存；应用范围把样式物化到页面（`layout-editor.ts` 纯函数）。
- **演讲者视图 UI（Round 6）**：编辑器顶栏「🎤 演讲者视图」（`data-testid="slides-presenter"`）
  在用户手势内同步 `window.open` 观众窗口并以演讲者模式进入放映；放映中按 `P` 切换。
  控制台 `data-testid="slides-presenter-console"` 含备注 `slides-presenter-notes`、计时器
  `slides-presenter-timer` + `slides-presenter-timer-start|pause|reset`、下一页
  `slides-presenter-next`、进度 `slides-presenter-progress`；观众窗口内容
  `data-testid="slides-audience"`；同窗口兜底时为 `.slides-presenter-inline` 演示者布局。
- **放映控制 UI（Batch 3）**：放映角落 HUD（`data-testid="slides-present-hud"`）提供
  计时 `slides-present-timer`、显示/隐藏 `slides-present-timer-toggle`、暂停/继续
  `slides-present-pause`、黑屏 `slides-present-black`、激光笔 `slides-present-laser`
  （对应键盘 B/L/T/S）；黑屏遮罩 `slides-black-screen`、激光轨迹容器
  `slides-laser-pointer`（点 `slides-laser-dot`）；独立观众窗口同步渲染
  `slides-audience-black` / `slides-audience-laser`；演讲者控制台「放映控制」区
  `slides-presenter-presentation` + 状态文本 `slides-presenter-controls-state`
  + 按钮 `slides-presenter-black|laser|timer-toggle|pause` + 计时
  `slides-presenter-present-timer`。退出（Esc / 退出按钮）时清理黑屏、激光与计时状态。
- **智能参考线 / 吸附 UI（Batch 3）**：拖动 / 缩放元素时画布渲染
  `data-testid="slide-guides"`（每条线 `data-orientation` / `data-color` / `data-kind` /
  `data-element-id`），蓝色为画布边/中心、红色为其它元素边/中心；纯函数在 `snap.ts`，
  画布只在 `onInteractionEnd` 时安排一次自动保存。
- **新建模板分类 UI（Batch 3）**：新建弹窗模板目录 `slides-template-catalog` 按分类分组
  （`slides-template-category-<id>`），卡片 `slides-template-<id>`（`data-category`），
  显示页数与主题；`groupTemplates()` 纯函数处理旧模板（无分类）的「其他」回退。
- **图片裁剪 / 蒙版 UI（Round 6）**：属性面板图片区新增四边裁剪数字框
  `slide-image-crop-top|right|bottom|left`、重置 `slide-image-crop-reset`、蒙版按钮
  `slide-image-mask-rect|rounded|circle` 与替换图片 `slide-image-replace`；
  画布/缩略图/放映/HTML 导出共用 `element-view.tsx` 的裁剪 + 蒙版渲染。
- **形状库 / 表格编辑器 / 图表配置 UI（Batch 2）**：插入栏「▦ 形状」按钮
  （`data-testid="slides-shape-picker-toggle"`）打开分组网格 `slides-shape-picker`，
  每个形状按钮 `slides-shape-<kind>`；属性面板形状下拉 `slide-shape-select` 按四组 optgroup。
  双击画布表格或属性面板「✎ 编辑表格」（`slide-table-edit`）打开
  `slide-table-editor`：单元格 `contentEditable`（`slide-table-cell-<r>-<c>`）、
  Tab 移动、Enter 换行、Ctrl+Enter 新增行、Esc 关闭；属性面板「表格」区
  `slide-table-add-row|remove-row|add-col|remove-col`、`slide-table-header`、
  `slide-table-col-width-<n>`、`slide-table-align`、单元格底色；「图表」区
  `slide-chart-type|title|legend|datalabels|colors|xaxis-title|yaxis-title`。
  形状/表格/图表渲染统一走 `shapes.ts` / `chart.ts` / `table-editor.ts` 纯函数，
  画布、缩略图、放映、HTML 导出共用同一套几何。
- **幻灯片分节 UI（Batch 4）**：左侧缩略图列表按 `sectionGroups(deck)` 分组；
  节头 `slides-section-header` 含折叠 `slides-section-collapse`、重命名输入
  `slides-section-name`、删除 `slides-section-delete`、页数；未分节组
  `slides-section-default`；「＋ 节」`slides-section-add`（底部也有 `slides-add-section`）
  把当前页移入新节；缩略图 `draggable`，拖到 `slides-section-slides` 即改归属
  （unassigned 组拖回 = 移出分节）；节内上移/下移按钮在分节存在时按「同节相邻页」移动；
  摘要 `slides-section-summary`。修改走本地即时 deck + 800ms 整稿 PATCH。
  **（Batch 11）分节拖拽排序**：节头左侧新增 `⋮⋮` 手柄（`slides-section-drag`，仅真实分节可拖），
  拖到其它节头 / 节内容区即重排 `deck.sections` 顺序（落点高亮 `.section-drop-target`，
  被拖节 `.section-dragging`）；编辑器 `reorderSectionDragAction` 走整稿 PATCH（带
  `expectedRevision`），失败回滚并提示「分节重排失败，已恢复原顺序」；折叠 / 重命名 /
  删除 / 页拖拽分配保留且互不冲突（拖手柄 = 重排节，拖缩略图 = 改页归属，见 §2.36）。
- **隐藏幻灯片 UI（Batch 11）**：每个缩略图右上角眼睛按钮（`slides-hidden-toggle`，
  `aria-pressed`、`data-hidden`）单页隐藏 / 显示；隐藏页缩略图变灰 + 斜纹遮罩 +
  `slide-hidden-badge`（`🚫 隐藏`）；Ctrl/Cmd+点击切换多选、Shift+点击按 deck 页序范围选择
  （多选缩略图加 `multi-selected`），rail 出现批量区 `slides-hidden-batch`
  （`slides-hide-selected` / `slides-show-selected`）；隐藏页数量显示在缩略图栏标题
  （`N · M 隐藏`），有隐藏页时出现「👁 显示全部隐藏页（N）」（`slides-show-all-hidden`）；
  当前页被隐藏时状态栏显示 `slides-hidden-active-hint`；所有切换只改本地 deck 的
  `hidden` 字段并走既有 800ms 整稿 PATCH（revision 语义不变，见 §2.35）。
- **母版页脚 UI（Batch 11）**：布局面板新增「页脚文本」区（`slides-layout-footer`）：
  输入框 `slides-layout-footer-text`（≤200 字，空值 = 清除），说明「新建该版式页面会自动创建
  页脚占位符元素」；「占位符位置与尺寸」区新增页脚行
  （`slides-layout-placeholder-footer` 开关、`slides-layout-placeholder-footer-x|y|w|h`
  数字输入，关闭 = 内置默认页脚框 `DEFAULT_FOOTER_PLACEHOLDER`）。页脚元素在画布 /
  缩略图 / 放映 / HTML 导出中按普通文本元素渲染（见 §2.37）。
- **表格合并 UI（Batch 4）**：表格编辑器（`slide-table-editor`）点击单元格后
  Shift+点击对角单元格框选（选中格高亮），工具栏「⛶ 合并选区」
  `slide-table-merge` /「⿴ 取消合并」`slide-table-unmerge`、摘要
  `slide-table-merge-summary`；属性面板「合并单元格」区提供
  `slide-table-merge-r|c|rowspan|colspan` 数字输入 + `slide-table-merge-apply` /
  `slide-table-unmerge-apply` / 错误提示 `slide-table-merge-error`。
  画布、缩略图、放映、HTML 导出都通过 `tableRenderGrid` 输出原生 rowSpan/colSpan。
- **打印模式 UI（Batch 4）**：顶栏「打印」模式下拉 `slides-print-mode`
  （每页一张幻灯片 / 讲义 / 备注页），讲义模式显示每页张数下拉
  `slides-print-per-page`（1/2/4/6 张），`slides-print-notes` 控制讲义/单页是否附备注
  （备注页固定显示）；打印层按 `printPlan()` 输出 `slides-print-page`（旧单页版式）/
  `slides-print-handout-page` + `slides-print-handout-cell` + `slides-print-handout-notes` /
  `slides-print-notes-page` + `slides-print-notes-page-notes`。
- **演示录制 UI（Batch 5）**：编辑器顶栏「⏺ 录制」按钮（`data-testid="slides-record"`）
  调用 `recording-controls.tsx` 的 `useScreenRecorder`；录制/暂停时按钮显示计时，点击停止。
  录制会话**跨编辑器与放映共用**：进入放映后 HUD 里出现紧凑录制入口
  （`data-testid="slides-record-hud"`，同样带 `slides-record`）；提示条
  `data-testid="slides-record-banner"` 通过 Portal 渲染到 `document.body`（`data-status`
  标注状态，z-index 高于放映层），含计时 `slides-record-timer`、暂停/继续
  `slides-record-pause`、停止并保存 `slides-record-stop`、错误提示 `slides-record-error`
  与关闭 `slides-record-dismiss`；停止后自动下载 `<标题>-演示录制-时间戳.webm`。
  纯函数（状态机 / 时长格式化 / 文件名 / MIME 选择 / 权限提示）在 `recording.ts`，
  单测覆盖；权限被拒 / 非 Chromium / 非安全上下文 / 缺 MediaRecorder 都给中文提示。
- **评论 UI（Batch 6）**：编辑器顶栏「💬 评论」按钮（`slides-comments-toggle`，带全部
  未解决数）开关右侧抽屉 `slides-comments-panel`；抽屉内容见 §2.27 的锚点表：
  按页分组线程（`slide-comment-thread`，作者/时间/正文/回复/解决状态）、点击线程
  `slides-comment-jump` 跳转到对应页并选中元素（`jumpToComment`）、快捷发表
  （`slides-comment-input` + `slides-comment-add`，目标为当前页/选中元素）、回复
  （`slides-comment-reply-toggle|input|reply`）、解决/重新打开（`slides-comment-resolve`）、
  删除（`slides-comment-delete`）；缩略图右上角未解决数角标 `slides-comment-badge`；
  画布元素评论标记 `slide-comment-marker`（`data-resolved`，全部解决后加 `resolved` class
  变灰）。数据来自独立表：编辑器加载时并行 `fetchSlideComments`，写操作后重新拉取；
  评论**不参与** 800ms 整稿自动保存与 revision，评论失败只 toast 不影响保存状态；
  本地用 `visibleCommentThreads` 先过滤已删页/元素（服务端在保存/删除时级联清理）。
- **评论图片附件 + 元素锁定 UI（Batch 13）**：
  - 评论抽屉输入区（发表 / 回复共用 `CommentAttachmentPicker`）新增「🖼 图片」按钮
    （`slide-comment-attach`）→ 隐藏多选 `input[type=file]`（`slide-comment-attach-input`，
    accept png/jpeg/webp/gif）→ FileReader 读 data URL → `uploadSlideCommentImage` 上传
    （共享 `POST /api/office/uploads`）→ `mergeCommentAttachments` 合并缩略图
    （`slide-comment-attach-preview` / 删除 `slide-comment-attach-remove` / 上传中
    `slide-comment-attach-status`）；上传 / 失败中文 toast；提交时把附件数组交给
    `onCreate` / `onReply`，编辑器写入 `addSlideComment` 的 `attachments`；
  - 评论 / 回复卡片显示 `slide-comment-attachment` 缩略图，点击打开大图预览层
    `slide-comment-image-viewer`（`role="dialog"`，Esc / 点击遮罩 / 右上角关闭
    `slide-comment-image-viewer-close`；Esc 在 capture 阶段拦截，避免同时关闭抽屉）；
  - 元素锁定：画布锁定元素显示 `slide-lock-badge`，选中框无手柄并显示
    `slide-lock-selection-hint`；属性面板「锁定」区 `slide-lock-toggle` /
    `slide-lock-state` / `slide-lock-hint`，锁定后其余元素编辑区整体 disabled；
    快捷键 `L` 切换锁定；删除 / 方向键 / 对齐 / 分布 / 层叠 / 组合跳过锁定元素并提示；
    锁定只改本地 deck 的 `locked` 并走 800ms 整稿自动保存（revision 语义不变）。
- 保存：本地即时修改 + 800ms debounce 整稿 PATCH，显示「已保存 / 未保存 / 保存中 /
  保存失败」；新增页/元素、组合/取消组合等结构性操作走服务端，拿到返回的 deck 后替换本地 deck。
- **乐观并发 UX（Round 5）**：编辑器加载后记录 `item.revision`（顶栏显示 `vN`，
  `data-testid="slides-revision"`），自动保存整稿 PATCH 带 `expectedRevision`，收藏/主题/画布
  尺寸/新增页/复制页/删页/新增元素/组合/取消组合等所有写请求也带当前版本；每次写成功都用响应里的
  `revision` 更新本地记录。若服务端返回 **409**（另一个窗口或 Agent 已更新）：立即重新
  `GET /:id` 拉取最新 deck / item / revision，清空过期撤销栈与待保存旧快照（停止用旧 revision 重试），
  保存状态显示「已刷新」（`SAVE_STATE_LABEL.refreshed`，约 4s 后回落为「已保存」），并 toast
  「内容已在别处更新，已加载最新版本」。列表页的行操作同样带 `item.revision`，冲突时刷新列表并提示。
  相关纯函数在 `web/src/apps/office/slides/revision.ts`（`isRevisionConflict` /
  `revisionFromResponse` / `normalizeRevision` / `SAVE_STATE_LABEL`），便于单测。
- 撤销栈保存整份 deck 快照（上限 80），撤销/重做后用整稿保存恢复；快捷键
  Ctrl/Cmd+Z、Shift+Z、Ctrl+Y、Ctrl+S、Ctrl+G、Delete、方向键、Ctrl+C/V/D、
  L（锁定 / 解锁选中元素）、Esc。
- 放映：全屏按 `deck.size` 等比缩放、→/空格/Home/End、N 备注、Esc 退出；**（Round 4/6）**
  进入页面按动画时间轴（进入→强调→退出）自动依次播放，有未开始动画时 →/空格 先播放下一个，
  全部开始后才翻页，← 返回上一页重新播放；页脚显示 `动画 n / m` 进度
  （`data-testid="slides-presenter-animation"`）；**（Round 6）** 按 `P` 或顶栏
  `slides-presenter` 按钮打开演讲者视图（观众窗口 + 备注/计时器/下一页预览/进度，见 §2.9）；
  **（Batch 3）** `B` 黑屏、`L` 激光笔、`T` 计时显隐、`S` 暂停计时、Esc 退出清理（见 §2.17），
  控制台与观众窗口同步黑屏/激光/计时状态。
- light/dark 主题完全走设计 token；画布区使用深色中性底（与飞书演示一致）。
- 可访问性：所有按钮带 `title`/`aria-label`，属性面板 Esc 关闭，弹窗 `role="dialog"`。
- E2E 锚点：`slides-home`、`slides-new`、`slides-row`（`data-id`）、`slides-editor`、
  `slide-canvas`、`slide-thumb`（`data-slide-id`）、`slide-element`（`data-element-id`）、
  `slides-canvas-size`、`slides-canvas-width`、`slides-canvas-height`、`slides-group`、
  `slides-ungroup`、`slides-group-info`、`slides-add-slide`、`slides-present`、
  `slides-save-state`、`slide-notes`、`slides-import`、`slides-import-input`、
  `slides-import-status`、`slides-import-warnings`、`slides-import-warning`、
  `slides-import-stats`、
  `slides-print`、`slides-print-notes`、`slides-print-view`、`slides-print-notes-block`、
  **`slides-animation-preview`、`slide-animation`、`slide-animation-type`、
  `slide-animation-direction`、`slide-animation-duration`、`slide-animation-delay`、
  `slide-animation-order`、`slide-animation-remove`、`slide-animation-summary`、
  `slide-animation-badge`、`slides-presenter`、`slides-presenter-animation`**、
  **`slides-layout-open`、`slides-layout-editor`、`slides-layout-target`、
  `slides-layout-background-type`、`slides-layout-background-value`、
  `slides-layout-background-image`、`slides-layout-title-size|color|bold|align`、
  `slides-layout-body-size|color|align|lineheight`、`slides-layout-accent`、
  `slides-layout-apply-page|apply-layout|apply-all`、`slides-layout-reset`**、
  **`slides-presenter`（顶栏按钮）、`slides-presenter-toggle`、`slides-presenter-view`、
  `slides-presenter-console`、`slides-presenter-notes`、`slides-presenter-timer`、
  `slides-presenter-timer-start|pause|reset`、`slides-presenter-next`、
  `slides-presenter-progress`、`slides-audience`**、
  **`slide-image-crop-top|right|bottom|left`、`slide-image-crop-reset`、
  `slide-image-mask-rect|rounded|circle`、`slide-image-replace`**、
  **`slides-revision`（Round 5 版本号）**、
  **`slides-shape-picker-toggle`、`slides-shape-picker`、`slides-shape-<kind>`、
  `slide-shape-select`、`slide-shape-summary`、
  `slide-table-editor`、`slide-table-cell-<row>-<col>`、`slide-table-add-row`、
  `slide-table-add-col`、`slide-table-header`、`slide-table-edit`、
  `slide-table-remove-row`、`slide-table-remove-col`、`slide-table-col-width-<n>`、
  `slide-table-align`、`slide-table-summary`、
  `slide-chart-type`、`slide-chart-title`、`slide-chart-legend`、`slide-chart-datalabels`、
  `slide-chart-colors`、`slide-chart-xaxis-title`、`slide-chart-yaxis-title`、
  `slide-chart-summary`**、
  **`slides-timeline-open`、`slides-timeline`、`slides-timeline-summary`、
  `slide-timeline-row`、`slide-timeline-duration`、`slide-timeline-delay`、
  `slide-timeline-up|down`、`slide-timeline-clear`、`slide-timeline-candidate`、
  `slide-timeline-batch-type`、`slide-timeline-batch-apply|clear`、`slide-timeline-clear-all`**、
  **`slide-guides`（参考线容器，线带 `data-color` / `data-kind`）；
  `slides-present-hud`、`slides-present-timer`、`slides-present-timer-toggle`、
  `slides-present-pause`、`slides-present-black`、`slides-present-laser`、
  `slides-black-screen`、`slides-laser-pointer`、`slides-laser-dot`、
  `slides-audience-black`、`slides-audience-laser`、
  `slides-presenter-presentation`、`slides-presenter-controls-state`、
  `slides-presenter-black|laser|timer-toggle|pause`、`slides-presenter-present-timer`**、
  **`slides-template-catalog`、`slides-template-category-<id>`、`slides-template-<id>`**、
  **`slides-section`（`data-section-id` / `data-section-name`）、`slides-section-header`、
  `slides-section-collapse`、`slides-section-name`、`slides-section-delete`、
  `slides-section-add`、`slides-add-section`、`slides-section-default`、
  `slides-section-slides`、`slides-section-summary`**、
  **`slide-table-merge`、`slide-table-unmerge`、`slide-table-merge-summary`、
  `slide-table-merge-r`、`slide-table-merge-c`、`slide-table-merge-rowspan`、
  `slide-table-merge-colspan`、`slide-table-merge-apply`、`slide-table-unmerge-apply`、
  `slide-table-merge-error`**、
  **`slides-print-mode`、`slides-print-per-page`、`slides-print-handout-page`（`data-per-page`）、
  `slides-print-handout-cell`、`slides-print-handout-notes`、`slides-print-notes-page`、
  `slides-print-notes-page-notes`**、
  **`slides-record`、`slides-record-hud`、`slides-record-banner`（`data-status`）、
  `slides-record-timer`、`slides-record-pause`、`slides-record-stop`、`slides-record-error`、
  `slides-record-dismiss`**、
  **`slides-comments-toggle`、`slides-comments-panel`、`slides-comments-summary`、
  `slides-comments-refresh`、`slides-comments-close`、`slides-comments-list`、
  `slides-comments-empty`、`slides-comments-error`、`slides-comment-input`、
  `slides-comment-add`、`slides-comment-target`、`slides-comment-group`
  （`data-slide-id`）、`slides-comment-group-jump`、`slide-comment-thread`
  （`data-comment-id` / `data-resolved`）、`slides-comment-jump`、
  `slides-comment-resolve`、`slides-comment-reply-toggle|input|reply`、
  `slides-comment-delete`、`slide-comment-reply`、`slides-comment-badge`
  （`data-slide-id` / `data-count`）、`slide-comment-marker`（`data-element-id` /
  `data-resolved`，`class="resolved"` 为灰态）**、
  **`slides-audience-screen`（`data-screen-mode|count|index|fullscreen`）、
  `slides-audience-screen-select`、`slides-audience-fullscreen`、
  `slides-audience-screen-next`、`slides-audience-screen-hint`；
  拖拽落点 `slide-thumb[data-drop-position]` / `[data-dragging]`、
  `slide-timeline-row[data-drop-position]`（`data-drop-allowed`）**、
  **（Batch 11）`slide-hidden-badge`、`slide-hidden-toggle`（`data-slide-id` / `data-hidden`）、
  `slides-hidden-batch`、`slides-hide-selected`、`slides-show-selected`、
  `slides-show-all-hidden`、`slides-hidden-active-hint`、
  `slides-section-drag`（`data-section-id`）与 `.section-drop-target` / `.section-dragging`、
  `slides-layout-footer`、`slides-layout-footer-text`、
  `slides-layout-placeholder-footer`、`slides-layout-placeholder-footer-x|y|w|h`**、
  **（Batch 13）`slide-comment-attach`、`slide-comment-attach-input`、
  `slide-comment-attach-strip|preview|remove|status`、`slide-comment-attachment`、
  `slide-comment-image-viewer`、`slide-comment-image-viewer-close`、
  `slide-lock-badge`、`slide-lock-selection-hint`、`slide-lock-toggle`、
  `slide-lock-state`、`slide-lock-hint`（`slide-element[data-locked]` /
  `slide-selection[data-locked]`）**、
  **（Batch 16）`slides-print-theme`、`slides-print-view`
  （`data-print-theme` / `data-print-mode` / `data-notes-font`）、
  `slides-print-page|handout-page|notes-page`（`data-print-theme`）、
  `slides-present-live`、`slides-presenter-live`、`slides-present-shortcuts`、
  `slides-presenter-shortcuts`、`slides-shortcuts-toggle`、`slides-shortcuts-overlay`、
  `slides-shortcuts-close`、`slides-shortcuts-groups`、`slides-shortcuts-group`
  （`data-scope`）、`.slide-element[role="button"][aria-label]` / `[tabindex="0"]`**。

## 7. 导出

### 7.1 PPTX

- 使用 pptxgenjs 自定义版式：`defineLayout({ width: deck.size.width / 72, height: deck.size.height / 72 })`，
  因此 4:3 = 12192000×9144000 EMU、16:10 = 12192000×7620000、1280×720 = 16256000×9144000，
  与画布像素一一对应（960px = 13.333in = 12192000 EMU）。
- 组合元素按 z 顺序展开成独立元素导出（保持视觉一致）。**（Round 3）组合整体旋转保真**：
  展开时把子元素中心按「从内到外」的组合中心做旋转坐标变换，并把组合旋转角叠加到子元素
  `rotation` 上；无旋转组合的展开结果与旧版本完全一致。HTML / 画布仍由组合容器整体
  `rotate()` 渲染，行为不变。
- 演讲者备注写入 PowerPoint notes slide；主题色、背景、文本 runs、表格、图表、图片均为原生对象。
- **（Batch 2）形状库**：32 种形状全部写入 pptxgenjs `ShapeType` 原生 `prstGeom`，
  导出的 .pptx 在 PowerPoint / WPS 中仍是可继续编辑的形状对象；导入按 prst 反向还原。
- **（Batch 2）表格**：`addTable` 原生表格对象，表头加粗 + 表头底色、单元格对齐 / 底色、
  `colWidths` 按比例换算列宽；导入从 `a:tbl` 还原行文本 / 表头 / 列宽。
  **（Batch 4）合并单元格**：`tableExportPlan` 把锚点格写 `cell.options.rowspan/colspan`、
  被覆盖格从行数组省略（pptxgenjs 自动生成 `gridSpan` / `rowSpan` / `vMerge` / `hMerge`），
  导入按 `<a:tc>` 属性还原 merges，不再展开告警。
- **（Batch 2）图表**：`scatter` / `radar` 使用 pptxgenjs 原生散点图 / 雷达图；
  `combo`（柱 + 线）没有 PowerPoint 原生组合图对象，**降级为柱状图**并通过导出警告返回
  「组合图（柱+线）没有 PowerPoint 原生对象，已降级为柱状图…」；导出接口同时返回
  `x-office-warnings` / `x-office-warning-count` 响应头（文件流不变，旧客户端可忽略）。
  **（Batch 4）图表导入**：见 §2.22——`ppt/charts/chart*.xml` 的 7 种类型 / 数据 / 标题还原；
  `scatter` 导出按 pptxgenjs 数据格式（X 轴数值 + Y 系列）写入，修复旧版散点图导出空图表；
  导出→导入往返的数据 / 类型 / 标题均有测试覆盖。
- **（Batch 4）分节**：**（Batch 5）起真正写入 PPTX**——后处理在 `ppt/presentation.xml`
  的 `p:extLst` 写 `p14:sectionLst`（节名 + `p14:sldId` 列表；未分页补「未分节」；
  空节跳过并 warning），PowerPoint 的「节」面板中可见（见 §2.25）。
- **（Batch 2）PPTX 母版**：见 §2.15——每个被使用且配置了布局样式（或含占位符元素）的版式
  生成母版（背景 + 标题/正文占位符样式 + 强调色），幻灯片通过 `masterName` 引用；没有布局自定义
  也没有占位符元素的 deck 完全退回逐页背景写法。渐变母版背景仍退化为第一个颜色。
  **（Batch 10）占位符内容继承**：带 `placeholder` 标记的文本元素用 pptxgenjs `placeholder`
  选项映射到母版 title/body 占位符，PPTX 中生成 `<p:ph type="title|body">` 并由 PowerPoint
  继承母版占位符位置；母版占位符框可用 `layouts[layout].placeholders` 自定义（见 §2.33）。
  **（Round 6）母版背景**：页面没有自己的 `background` 时使用同版式布局背景，并写入每页
  `<p:bg>`（渐变仍退化为第一个颜色）。
- **（Batch 10）元素超链接**：文本（每个 run）/ 形状 / 图片的元素链接用 pptxgenjs `hyperlink`
  写入——URL 为外部 hyperlink 关系、跳页为 `{slide:n}` + `ppaction://hlinksldjump`；
  表格 / 图表 / 组合无法表达元素级链接，导出 warnings 中文说明（见 §2.34）。
- **（Batch 11）隐藏页与页脚**：隐藏页由后处理在幻灯片根标签写 `<p:sld show="0">`
  （PowerPoint 原生隐藏页；`PptxPostOptions.hidden=false` 可关闭，`PptxPostStats.hiddenSlides`
  统计写入数量；即使没有动画 / 切换 / 分节，只要存在隐藏页也会触发重写；读取失败回退原始文件 +
  warning），导入用 `parseSlideHiddenXml` 识别 `show="0"`。布局 `footerText` 生成的
  `placeholder:"footer"` 文本元素在 PPTX 中**按普通文本框导出**（pptxgenjs 的
  `PLACEHOLDER_TYPES` 没有 footer/`ftr`），`collectPptxWarnings` 给中文警告；
  页脚占位符在 HTML / 画布 / 放映里仍是普通文本，所见即所得（见 §2.37）。
- **（Batch 12）幻灯片编号**：开启 `deck.showSlideNumbers` 时，`buildPptx` 在每页右下角用
  **普通文本框**写当前页码（对象名 `heron-slide-number`、右对齐 / 12pt），
  `collectPptxWarnings` 返回「PowerPoint 不支持自动页码域」中文 warning（增删页后需重新导出）；
  `footerText` 里的 `{page}` 在写文本前替换成该页页码（有替换时追加 warning）；
  页码按 deck 页序（隐藏页仍占号）；导入 `<p:ph type="sldNum">` 忽略并累计 warning
  （见 §2.39）。
- **（Round 6）图片裁剪 / 蒙版**：裁剪通过 pptxgenjs `sizing:{type:"crop",x,y,w,h}` 反推
  `<a:srcRect>`，裁剪百分比与 deck 中完全一致且图片块尺寸不变；圆形蒙版用 `rounding:true`
  的椭圆 `prstGeom` 近似，圆角矩形蒙版无原生对象、降级为直角矩形。
- 图片预处理：data URL 直接内联（需要完整 `image/png;base64,…` 头）；http(s) 先抓成 base64，
  失败则退化为占位块。
- **（Batch 5）页面切换与元素动画写入 PPTX**（`pptx-post.ts` OOXML 后处理）：pptxgenjs
  本身没有 transition / entrance animation API，但导出的 `.pptx` 会在生成后被重新打开、
  写入 `<p:transition>` 与 `<p:timing>` 并重写 ZIP；写入失败时自动回退为原始文件并返回
  warning（不破坏导出）；没有动画/切换/分节的旧 deck 完全跳过重写。映射表与时间树结构
  见 §2.24。
- **（Batch 7）导入往返**：导出后的切换 / 元素动画 / 分节会在再次导入时还原（见 §2.28 /
  §7.2）；`transition`、11 种 `animation` 与 `sections` 均可 round-trip，切换速度（spd）
  与复杂点击时间树按 best-effort 简化。

### 7.2 切换动画与元素动画：PPTX 写入 + HTML 播放

**（Batch 5）** PPTX 现在会写入两类动画（详见 §2.24）：
- **页面切换**：`transition` 映射 OOXML 原生 `<p:transition>`（fade / slide→cover / zoom /
  push / wipe / cover，`spd="med"` + `advClick="1"`）；`none` 不写；
- **元素动画**：`animation` 按「进入 → 强调 → 退出」+ order 写成**一条** PowerPoint 标准
  `<p:timing>` 时间树（`tmRoot → mainSeq → 自动触发 click 组 → 每个动画一个 delay 包裹 +
  动画行`），元素按时间轴**自动依次播放**；**（Batch 14）** 时间树里的 `delay` 是模型算出的
  **绝对开始时间**（不是「上一项结束 + delay」）：`startMode:"with"` 的动画会与上一动画
  同时开始（相同 / 相近 delay 的并行节点），`durationMs` → `dur`；
  11 种类型映射到 Fade / Fly In / Zoom / Grow-Shrink / Spin / Change Fill Color 等原生预设；
  组合元素的动画不写入（组合展开为独立元素，warning 提示取消组合后设置）；
- **导出开关**：HTTP `?animations=0` / Agent `includeAnimations:false` 可跳过切换+动画
  （`?sections=0` / `includeSections:false` 跳过分节），便于回退旧行为；
- **（Batch 7）导入会反向还原**：`parseTransitionXml` / `parseTimingXml` 读取
  `<p:transition>` / `<p:timing>` 并映射回 deck 的切换与元素动画，因此导出 → 导入往返
  能保留切换、11 种动画（类型 / 方向 / 时长 / 延迟 / 顺序）与分节（见 §2.28）；
  切换速度与 PowerPoint 逐次点击的复杂时间树按 best-effort 处理（见 §8.6）。

HTML 导出继续真实播放两类动画：页面切换 `fade / slide / zoom / push / wipe / cover`
（进入视口触发，CSS keyframes `deck-fade` / `deck-slide` / `deck-zoom` / `deck-push` /
`deck-wipe` / `deck-cover`），元素动画按「进入 → 强调 → 退出」时间轴播放：
进入 `fade/slideIn/zoomIn/flyIn`、强调 `pulse/grow/turn/color`、退出
`exitFade/exitSlide/exitZoom`（keyframes `deck-el-*`），由 CSS + IntersectionObserver 实现；
打印时进入/强调停在最终可见状态，退出动画保持隐藏。

### 7.3 HTML

自包含单文件（内联 CSS + 内联脚本、零外部资源），可直接分享/打印：

- 按实际画布尺寸输出每页，并带响应式等比缩放脚本（窗口变化时重新 fit）；
- 顶部工具栏：「备注视图」开关（每页备注显示/隐藏）与「打印」按钮；
- **（Round 4/6）元素动画**：动画元素输出 `class="anim anim-*"` 与
  `data-animation / data-animation-group / data-animation-order / data-animation-start-mode /
  data-animation-duration / data-animation-delay` 标记，CSS keyframes 按时间轴
  `start = 上一项结束 + delay` 播放（**Batch 14**：`data-animation-delay` 是已按
  「之后 / 同时」算好的**最终绝对时间**，CSS `animation-delay` 同值；with 动画会与上一动画
  同时开始）；
  进入视口（IntersectionObserver）或点击「‹ 上一页 / 下一页 ›」（滚动到该页）时触发；
  工具栏「重播动画」可整体重播。进入动画在延迟期间隐藏（`fill-mode: both`）、
  强调动画始终可见、退出动画播放后保持最终隐藏；无动画元素不带任何动画 class，始终立即可见；
  带旋转的元素用 CSS 变量 `--anim-rot` 在 keyframes 中保持自身旋转角。
  **（Round 6）裁剪图片**：有 crop 时输出外层 `overflow:hidden` + 内层百分比放大定位的 `<img>`，
  蒙版用 `border-radius` / `clip-path`；布局背景写到每页 `.canvas` 的 `background` 上。
  **打印时** `@media print` 强制 `animation: none` 并按上述语义显示最终状态；
- **（Batch 4）分节分组**：deck 有 `sections` 时输出
  `<section class="deck-section" data-section-id data-section-name>` 分组（节标题
  `deck-section-title` + 页数），不属于任何节的页归入「未分节」组；没有分节时保持旧的
  平铺结构。打印 CSS 隐藏节标题、保持每页一张分页；
- **（Batch 4）表格合并**：`<td colspan/rowspan>` 原生输出，被覆盖格不渲染；
- **（Batch 10）元素超链接**：带链接的顶层元素包 `<a class="slide-link" data-link-kind="slide|url">`；
  跳页链接指向页锚点 `<section id="slide-N">`，URL 链接带 `target="_blank" rel="noopener noreferrer"`；
  失效目标由 `resolveHtmlLinkHref` 过滤，不会输出死链；占位符元素仍按普通文本元素渲染
  （HTML 是静态网页，不承载「占位符继承」交互，但内容与最终样式已物化）；
- **（Batch 11）隐藏页**：`buildHtml(deck, title, {includeHidden})` / HTTP `?includeHidden=1`
  控制是否包含隐藏页；默认跳过（页码 / 进度 / 分节分组都按实际输出的页重算，只有隐藏页的
  节不输出空标题），工具栏显示 `data-hidden-skipped`；`includeHidden` 时隐藏页照常输出并加
  `data-hidden="1"`、`.deck-hidden-badge`「隐藏页」与 `data-hidden-included` 计数；
  全部隐藏且未 includeHidden 时输出 `.deck-empty-hint` 空稿提示。页脚占位符元素与普通
  文本元素一样渲染（`.slide` 内的绝对定位文本）；
- **（Batch 12）幻灯片编号 / `{page}`**：`deck.showSlideNumbers` 为 true 时每页 `.canvas`
  右下角输出 `<span class="page-no" data-testid="slide-number" data-page-number="N">N</span>`
  （页码 = `slideNumberStart + 实际输出页序`；默认跳过隐藏页时按可见页连续，`includeHidden`
  时隐藏页也占号）；关闭时完全不输出（不再像旧版本那样总是显示页码）。布局 `footerText` 里的
  `{page}` 在输出前替换成该页页码，正文里的字面量不替换（`.page-no` CSS 见 §2.39）；
- `@media print`：隐藏工具栏、每页强制整页尺寸、备注强制显示、按页分页；
- 备注文本做 HTML 转义（防止备注里的 `<img onerror>` 之类注入）。

### 7.4 打印 / 讲义 / 备注页视图（Round 3 起，Batch 4 扩展）

不依赖 HTML 导出，直接在编辑器里打印当前整份演示；顶栏 `slides-print-mode` 选择三种版式
（布局纯函数见 §2.23）：

- **每页一张幻灯片（默认）**：按 `printPageMetrics(deck.size)` 把画布等比缩放到 A4 横向
  可打印区域（默认 10mm 页边距 → 1047×718 CSS px）；显示备注时从可用高度里预留 100px，
  4:3 画布缩放到约 824×618、16:9 画布约 1047×589，确保「幻灯片 + 备注」不会溢出到
  第二张纸；页码绝对定位，不占打印高度；
- **讲义**：`planHandoutPages()` 按每页 1/2/4/6 张分页（1→1×1、2→1×2、4→2×2、6→2×3），
  每个网格单元内等比缩放画布（含备注时预留 46px 备注小字区）；打印 CSS
  `.slides-print-handout-per-1|2|4|6` 网格 + `.slides-print-handout-notes`；
- **备注页**：每页一张幻灯片缩略图（≤55% 纸高，水平居中）+ 备注全文占满剩余纸面
  （`notesPageMetrics` / `.slides-print-notes-page-notes`）；空备注显示「（本页无备注）」；
- **（Batch 11）隐藏页**：三种打印模式都先 `printableSlides(deck.slides)` 过滤隐藏页，
  页数 / 页码 / 讲义分页都按可见页计算；打印层顶部显示「已跳过 N 页隐藏幻灯片」
  （`.slides-print-hidden-hint`，`@media print` 隐藏该提示）；
- **（Batch 12）幻灯片编号**：开启 `deck.showSlideNumbers` 时打印层每张幻灯片右下角也渲染
  `data-testid="slide-number"`（起始编号 / 可见页序与放映一致），页脚 `{page}` 同步替换；
  打印页脚原有的 `N / 总数` 是打印页序，与幻灯片编号相互独立；
- **可选备注**：单页 / 讲义模式下顶栏「备注」勾选控制（默认显示），备注以 9pt 小字排在
  幻灯片下方，超长备注在打印时截断；
- **（Batch 16）打印主题**：顶栏 `slides-print-theme` 下拉选择彩色 / 灰度 / 深色，打印层根节点
  带 `data-print-theme` + `slides-print-theme-*`；灰度加 `filter: grayscale(1)` + 白底去掉背景色
  强调，深色使用深色纸面 + 高对比文字且不给幻灯片画布加滤镜（元素颜色保持可读）；
  主题只影响打印层视觉（见 §2.46），非法主题回退彩色；
- **导出 PDF**：点击「打印」→ 打印对话框选择「另存为 PDF」→ 保存。Chromium/Electron
  默认按 `@page` 分页，因此 PDF 与打印视图完全一致（不额外安装依赖）；
- 打印层通过 `createPortal` 渲染到 `document.body`，`@media print` 隐藏 `#root` 应用外壳，
  只保留打印内容；打印完成自动移除，不影响编辑状态。

### 7.5 元素动画的运行时行为（编辑 / 放映 / HTML 对照）

| 场景 | 触发 | 行为 |
|---|---|---|
| 编辑器画布 | 顶栏「⚡ 预览动画」 | 当前页所有动画按「进入→强调→退出」时间轴整体重播一次；无动画元素保持可见；带 `⚡顺序` 徽标 |
| 放映模式 | 进入页面 | 自动按时间轴依次播放；→/空格 有未开始动画时先播放下一个，全部开始后翻页；← 回到上一页重新播放；Esc/切页清理定时器 |
| 演讲者视图（Round 6） | 顶栏「演讲者视图」/ 按 P | 观众窗口（或同窗口兜底）跟随演讲者翻页；控制台备注/计时器/下一页/进度；退出联动 |
| HTML 导出 | 进入视口 / 点击翻页 / 重播动画 | 纯 CSS keyframes 播放同一时间轴（含强调/退出）；打印时按最终状态 |
| PPTX 导出（Batch 5） | 幻灯片开始放映时自动播放 | 写入原生 `<p:transition>` / `<p:timing>`：切换按页、元素动画按同一时间轴自动依次播放；无动画/切换的页不写；失败回退原始文件（见 §2.24 / §7.2） |
| 演示录制（Batch 5 / Batch 14） | 编辑器顶栏「⏺ 录制」/ 放映 HUD | 录屏幕/窗口像素（含放映状态）；停止后进入**剪辑**态（预览 / 起止滑杆 / 最少 0.5s / 取消下载原始），确认后 canvas 重新编码裁剪后的 WebM 下载；录制文件是视频，不含可编辑动画/切换元数据（见 §2.26 / §2.43） |

## 8. 已知限制

- 组合整体旋转已能在 PPTX 展开时保真（见 §7.1）；但嵌套组合的旋转按仿射近似合成，
  极端「非等比缩放 + 旋转」的组合可能出现亚像素偏差。
- 组合内子元素只能整体操作，暂不支持「双击进入组内单独编辑」（取消组合后可单独编辑）。
- 组合嵌套上限 3 层，超过上限的数据在规范化时自动展开（不丢内容，但结构会变浅）。
- **（Batch 5）** 页面切换与元素动画已写入 PPTX（见 §2.24 / §7.2）；HTML 只在滚动进入视口时
  播放一次，不做自动放映。
- 渐变背景在 PPTX 中退化为第一种颜色（PowerPoint 渐变背景需要直接写 OOXML）；
  前端与 HTML 导出保留完整渐变。
- 自由旋转元素的 8 向缩放按元素本地坐标近似处理（未做旋转锚点补偿）。
- 表格合并单元格自 Batch 4 起支持（数据 `merges` + 编辑器框选/属性面板简化控件 +
  PPTX/HTML 往返，见 §2.21）；但画布内**不支持鼠标拖拽框选**，表格编辑器用「点击 + Shift+点击」
  选对角单元格，属性面板可输入行/列/跨行/跨列。
- 富文本原位编辑保留行内样式（粗/斜/下划线/颜色/字号），但不支持在编辑区内选中
  局部文字再加粗（局部格式通过属性面板整体应用）。
- 图片不落盘：单个 data URL 超过 **2_200_000 字符（约 1.5MB）** 会被拒绝；远程图片
  导出在抓取失败时退化为占位块。
- **PPTX 导入为「基础导入 + 切换 / 动画 / 分节还原」**：**（Batch 7）** 页面切换、元素动画
  （11 种）与 PowerPoint 分节会真实还原（best-effort，见 §2.28 / §8.6）；SmartArt、OLE
  对象、渐变填充（降级纯色）仍不会完整还原；版式只推断「标题 / 标题和内容 / 空白」，无占位符
  时用 `blank`；**（Batch 10）** 带 `p:ph` 的文本框会保留 `placeholder` 标记、`a:hlinkClick`
  还原元素链接（见 §2.33 / §2.34）；导入稿统一使用默认「晴空」主题（每页背景色保留），
  字号按 1pt=4/3px 转换。
  **（Batch 4）** 图表（其 `<c:chart>` 数据）与表格合并单元格会真实导入；无法解析的图表
  降级为占位矩形并给中文警告；无法识别的切换 / 动画预设降级并 warning。
- **（Batch 7）PPTX 动画 / 切换 / 分节导入为 best-effort**（详见 §8.6）：`slideIn` 与
  `flyIn` 在 PPTX 里同为 Fly In，导入按方向近似区分；同一元素多段动画只保留
  「进入 > 强调 > 退出」中的一段；复杂点击时间树、切换速度（spd）不进入模型。
- 导入的图片会以 data URL 存入 deck；由于服务端全局 JSON 请求体上限 6MB，若整份导入稿
  图片总量较大，后续整稿自动保存可能失败（HTTP 导入本身走二进制直传不受影响）。建议
  导入后先压缩图片，或把大图放在单独页面分批编辑。
- 打印 / 讲义使用浏览器打印能力：分页尺寸由 `@page A4 landscape` 决定，若打印机纸张
  非 A4，可在打印对话框里选择「适应页面」；超长备注在打印时截断。
- **（Batch 5）元素动画写入 PPTX 为简化映射**（见 §2.24 / §8.4）：pptxgenjs 没有
  transition / animation API，由 `pptx-post.ts` 后处理写 OOXML；PowerPoint / WPS 会播放，
  但语义是「进入 → 强调 → 退出自动串联」，不支持并行编排；组合动画不写入（warning）。
  **（Batch 7）PPTX 导入会反向还原这些切换 / 动画**（见 §2.28），无法识别的预设仍计入 warnings。
- 元素动画按「进入 → 强调 → 退出」**串行播放**，暂不支持「与上一项同时」/「上一项之后自动」
  的并行编排、循环播放或时间轴缩放；同组内拖拽重排自 **Batch 9** 起支持（见 §2.32）；
  组合子元素不单独动画（组合/取消组合时子元素原有动画会被剥离）。
- **演讲者视图（Round 6）**：观众窗口依赖浏览器 `window.open` 权限，被拦截时退化为同窗口
  演示者布局（功能一致、只是没有独立全屏窗口）；跨窗口同步依赖 `BroadcastChannel` /
  `window.postMessage`，被浏览器策略禁用时两个窗口不再联动（同一窗口内的演示者布局不受影响）；
  观众窗口只跟随页码，不独立重放元素动画时间轴（切页时按已播放状态展示当前页）；
  Electron 桌面端可直接使用。
- **母版 / 布局（Round 6 + Batch 10/11）**：布局样式覆盖「背景 + 标题/正文文字样式 + 强调色 +
  占位符位置尺寸 + 页脚文本」；`titleStyle` / `bodyStyle` 也照旧套在页面文本元素上，占位符元素按
  `placeholder` 标记精确套用；**（Batch 11）** 配置 `footerText` 后新建页会自动创建页脚占位符
  元素（见 §2.37），但仍不是完整的 Office 母版（页码 / 日期等母版元素仍未实现）；占位符位置只在
  新建页 / 切换版式时写入页面元素，之后在布局面板改占位符位置不会自动搬动已有页面（与
  PowerPoint 的版式位置继承语义不同，可重新切换版式或使用「应用范围」）；布局背景在 PPTX 中
  渐变仍退化为第一个颜色。
- **图片裁剪 / 蒙版（Round 6）**：裁剪百分比相对「元素框内的图片显示区域」（cover 之后），
  PPTX 的 `<a:srcRect>` 直接裁源图，两者在 `fit: contain` 或图片宽高比与元素框差异很大时
  是近似关系；圆角矩形蒙版在 PPTX 中无原生对象，导出为直角矩形；圆形蒙版用椭圆近似
  （元素框非正方形时是椭圆）；PPTX 导入不会识别 `a:srcRect` 裁剪（按完整图片导入）。
- **乐观并发（Round 5）只做冲突检测，不做合并**：409 后编辑器自动重载最新版本，会丢弃本窗口
  尚未保存的那一笔改动（普通 OCC 取舍；撤销栈同时清空，避免把过期快照写回去），没有 diff / 手动
  合并视图。多设备 LAN 同步、实时协作（见 COLLABORATION.md 选项 B/C）仍未实现。
- 不带 `expectedRevision` 的调用（旧脚本 / 旧工具 / 部分通用套件入口）仍是 last-writer-wins，
  只是会递增 revision；要真正防覆盖，写方必须传 expected。
- revision 校验依赖单进程内同步 SQLite 事务（`BEGIN IMMEDIATE`）；若用户在外部进程直接改
  `office.db`，只能依赖 SQLite 的 `busy_timeout` 与文件锁，不提供跨进程 CAS。
- 多人实时协同未实现（单用户单进程 SQLite 模型）。

### 8.1 Batch 2 已知限制

- **形状**：SVG / clip-path 渲染的描边会跟随元素外框（polygon 形状的 CSS 边框被裁剪），
  与 PPTX 原生形状的描边存在视觉差异；`clip-path` 在极老浏览器（无 clip-path 支持）会退化为矩形。
- **表格**：Batch 2 时尚不支持合并单元格，Batch 4 已支持（数据 `merges` + 画布/PPTX/HTML
  往返 + 编辑器框选，见 §2.21）；画布内编辑器只编辑单元格文本，行列增删 / 列宽 / 对齐 /
  底色在属性面板完成；`Enter` 换行依赖 `contentEditable` 的浏览器默认行为（不同浏览器插入
  的换行节点可能不同，但文本值一致）。
- **图表**：`combo` 在 PPTX 中降级为柱状图（见 §7.1）；scatter 的横坐标使用标签索引
  （不是数值型 X 轴），radar 需要至少 3 个标签才有意义；Batch 2 时 PPTX 导入跳过图表，
  **Batch 4 起图表数据真实导入**（见 §2.22 / §8.3）。
- **PPTX 母版**：pptxgenjs 的 `defineSlideMaster` 支持背景 + 文本/形状对象 + 占位符样式；
  **Batch 10 起**带 `placeholder` 标记的文本会映射到母版的 title/body 占位符形状并把内容写进
  `<p:sp>`（不是把文字塞进母版定义里），PowerPoint 中可继续继承版式占位符位置；未标记的旧页面
  文本仍是绝对定位文本框。每页仍写入自己的背景（PowerPoint 页面背景优先），因此母版背景主要是
  给 PowerPoint 版式面板 / 其它工具使用；渐变母版背景退化为第一个颜色。
- **兼容**：旧 deck（无 `layouts` / 无新形状 / 无表格/图表新字段）读写与导出行为不变；
  32 种形状之外的值一律回退矩形；`data:{rows,...}` 与顶层 rows 两种表格写法都接受，
  写入统一为顶层字段。

### 8.2 Batch 3 已知限制

- **动画时间轴**：Batch 3 只支持同分组内上移/下移（跨「进入/强调/退出」分组移动不会改变
  播放顺序，按钮禁用）；**Batch 9 起同组内可直接拖拽重排**（见 §2.32），仍不支持并行
  「与上一项同时」、循环播放或时间轴缩放；
  重排会把整页 order 重写为连续 0..n-1（会让手工设置的稀疏 order 归一）；
  PPTX 从 Batch 5 起也会写动画（见 §2.24），时间轴影响编辑器 / 放映 / HTML / PPTX 导出。
- **放映控制**：计时为本次放映会话内的前端计时（从进入放映开始累计，不持久化、不写入任何数据）；
  独立观众窗口只同步页码 + 黑屏/激光/计时状态（`state` 消息），不做跨窗口动画重播；
  激光轨迹为 UI 视觉提示（最多 32 点、700ms 淡出），不进入导出文件；**（Batch 5）**
  录制放映已实现（前端 `getDisplayMedia + MediaRecorder`，见 §2.26）。
- **智能参考线 / 吸附**：阈值固定 6px、只做边/中心对齐（无等距分布参考线、无角度吸附）；
  旋转元素的缩放不做吸附（自由旋转下的对齐轴不稳定）；参考线颜色语义固定为
  「蓝 = 画布、红 = 其它元素」；吸附只在拖动/缩放过程中生效，键盘微调不吸附。
- **模板库**：模板只是新建时的初始内容，已保存演示不随模板更新；模板里的图片位使用
  空图片占位（不内置二进制图片），图表/表格/形状/动画均为可编辑的真实元素；
  分类元数据只影响列表页展示与 `GET /templates` 响应，不改变 deck 数据模型。

### 8.3 Batch 4 已知限制

- **PPTX 图表导入**：只解析 `c:chartSpace/c:chart` 的常见元素（系列/分类/数值/标题/图例/
  数据标签/系列颜色）；**不支持**数据点级别的颜色覆盖（`c:dPt`）、多级分类（多层 `c:cat`
  只取扁平文本）、`c:dateAx` 日期轴、trendline / error bars / data table、组合图多轴
  （bar+line 混合按「先柱后线」导入为 `combo`，不保留次坐标轴）；3D / 环形等映射到平面
  类型并警告；图表位置几何与其它元素一样按「px = pt」导出，重新导入时 deck 尺寸与坐标会
  ×4/3（960×540 → 1280×720，历史行为，所有元素一致，不影响相对布局）。
- **图表导出格式**：`scatter` 需按 pptxgenjs 专属数据格式（第一组值为 X 轴）写入，
  因此导出 PPTX 中散点的 X 轴是标签转成的数值（非数值标签回退为序号），与 deck 内
  「标签即分类」的语义是近似关系；`combo` 仍降级柱状图并警告。
- **分节**：分节只保存「节名 + 页归属」；**（Batch 5）导出会写入 PowerPoint
  `p14:sectionLst`（PowerPoint 的「节」面板可见）**，**（Batch 7）导入会反向还原为
  `deck.sections`**（见 §2.28）；节顺序固定为 `sections[]` 顺序、暂不支持节的拖拽排序；
  分节通过整稿 PATCH 维护，**没有专用 HTTP 端点 / Agent 工具**；空节允许存在（删除页后自动
  保留空节，需用户手动删除；导出时空节跳过并 warning）；每页最多属于一节，跨节拖拽是
  「改归属」而不是复制页。
- **表格合并**：画布内编辑器用「点击 + Shift+点击对角格」框选，**不支持鼠标拖拽框选**；
  合并区域文本以锚点格为准，被覆盖格保留原文本但渲染/导出不输出（取消合并后文本恢复）；
  行列增删时合并区域按插入/删除位置扩展或收缩，收缩成 1×1 时静默丢弃；PPTX 侧的
  `gridSpan` / `rowSpan` / `hMerge` / `vMerge` 兼容 pptxgenjs 与 PowerPoint 两种写法，
  但极端第三方生成器的「省略续格」写法可能丢弃部分合并（降级为普通单元格 + 告警）。
- **讲义 / 备注页打印**：讲义/备注页布局按 A4 横向 10mm 页边距的 1047×718 CSS px 计算，
  打印机纸张不同需在打印对话框选「适应页面」；讲义「含备注」的备注区固定 46px、超长备注
  截断；备注页备注全文占满剩余纸面，若备注极长会溢到下一张纸（不做自动缩放）；打印模式
  只影响编辑器打印层，HTML 导出的备注/打印行为保持不变。
- **兼容**：旧 deck（无 `sections` / 表格无 `merges`）读写、导出、打印完全不变；非法分节
  在整稿 PATCH 返回 400 且不写库，读旧档时宽松丢弃；非法合并同理。

### 8.4 Batch 5 已知限制

- **PPTX 动画 / 切换**：所有动画都是**简化映射**到 PowerPoint 原生预设（见 §2.24 表格），
  例如 `slideIn` / `flyIn` 都映射为 Fly In（只按 direction 选 subtype）、`pulse` 是
  Grow/Shrink + 自动反转的近似、`color` 是变到主题 accent2 再回弹（不是逐帧调色）；
  `pulse` / `color` 的总时长按两段（正向 + 自动反转）折算，单段 `dur = durationMs / 2`；
  - 时间树是「自动串联」：所有动画在幻灯片开始放映时按 `start = 上一项结束 + delay`
    自动播放，**不支持** PowerPoint 的逐次点击 / 与上一项同时 / 循环，也不写
    `p:bldLst` 的段落级构建（每个形状作为一个整体对象动画）；
  - 组合的元素动画不写入（组合展开为独立元素），导出 warning 提示；表格/图表动画
    按整体对象播放（不拆行/数据点）；
  - 后处理是**文本级 OOXML 注入**（正则定位 `<p:sld>` / `p:presentation` 结构），
    只对 pptxgenjs 生成的 PPTX 与标准 OOXML 结构做保证；被第三方工具改写过的 PPTX
    不保证后处理成功——失败会回退原始文件并给 warning（导出本身仍可用）；
  - 重写 ZIP 时未修改的二进制条目保留原始压缩数据，**修改过的 XML 以 stored(0) 写入**
    （文件会比全 deflate 略大，但保持可直接检查 XML、与 pptxgenjs 默认输出一致）；
  - 动画/切换**导入自 Batch 7 起会反向还原**（见 §2.28）；无法识别的预设、目标形状数量
    不一致、同元素多动画会降级并 warning；
- **分节**：`p14:sectionLst` 的节顺序 = `sections[]` 顺序，暂不支持在 PowerPoint 里编辑后的
  双向同步；空节不写入（warning）；不属于任何节的页自动补为「未分节」节；**（Batch 7）
  分节导入会反向还原**（见 §2.28 / §8.6）；后处理失败时整份文件回退（动画/切换/分节都不会写入）；
- **演示录制**：需要 Chromium 内核（Chrome / Edge / Heron 桌面端）与安全上下文
  （https / localhost / Electron）；Safari / 部分 Firefox 没有 `getDisplayMedia` 或
  `MediaRecorder` 支持 WebM 的编码器；权限被拒 / 系统权限未开 / 其它录屏软件占用时给
  中文提示（见 `recording.ts` 的 `recordingSupport` / `recordingErrorMessage`）；
  - 录制的是**屏幕/窗口像素**：录不到「PPTX 动画元数据」，也不做摄像头/麦克风画中画、
    剪辑、转码（输出 WebM，可用其它工具转 MP4）；暂停期间的时间会被计入提示条已用时长，
    但暂停区间不会产生画面；
  - 录制文件只通过浏览器下载（Electron 复用同一链路）；**不写入服务端**、不进入
    deck JSON、不随演示同步到其它设备；
  - 录屏画面取决于用户选择的共享内容与窗口尺寸，不做分辨率/帧率设置 UI（固定请求
    `frameRate: 30`，实际以浏览器协商结果为准）；录制期间切后台/锁屏可能导致画面冻结；
- **兼容**：工具仍为 25 个（录制纯前端、动画/切换/分节走 `slides_export`），工具 spec 预算
  17,600 字符（实测 13,695）；旧 deck（无动画/切换/分节）导出跳过 ZIP 重写，只有形状的
  对象名改为元素 id（供动画定位；不影响内容/导入）；revision 并发约定不变（导出/录制都不修改 deck）。

### 8.5 Batch 6 已知限制

- **评论线程是单级结构**：根评论 + 一级回复，不支持多级回复（回复的回复返回 400）、
  不支持 @提及 / 图片标注 / 富文本（正文为纯文本，保留换行）、不支持评论编辑（只支持
  解决/重新打开与删除）；解决状态属于整个线程，回复不能单独解决；
- **评论为独立表**：不写 deck、不推进 revision，因此**没有评论级乐观并发**（两个窗口同时
  删同一条评论时后到者收到 404，这是可接受的幂等语义）；评论也不会出现在
  `slides_get_deck` 的文本里，Agent 需用 `slides_comment` 的 `action:"list"` 读取；
- **级联清理是「物理删除」**：删除页 / 元素 / 整稿移除内容 / 彻底删除演示都会永久删除
  相关评论（撤销 deck 不会恢复评论）；软删除（回收站）保留评论；
- **上限**：正文 ≤ 4000 字（超出 400）、作者名 ≤ 60 字（截断）、单份演示 ≤ 300 条评论
  （含回复，超出 400 `too_many_comments`）；评论按页序 / 时间排序，暂不支持按作者过滤、
  未解决优先排序或分页（300 条上限内一次返回）；
- **前端**：评论抽屉与时间轴同为右侧浮层（z-index 低于放映 / 录制提示条），两者可同时
  打开但可能重叠；画布评论标记只显示**顶层元素**（组合子元素的评论在面板可见、点击线程
  会跳到所在页；画布不单独标注子元素，选中组合本身需手动）；评论时间以浏览器本地时区显示
  （今天 / MM-DD HH:mm / 跨年 YYYY-MM-DD HH:mm）；
- **导入 / 导出 / 复制**：评论不进入 PPTX / HTML 导出（导出物是演示内容而不是审阅数据），
  PPTX 导入也不产生评论；`slides_duplicate` / 单页复制只复制演示内容，**不复制评论**
  （副本是全新审阅会话，避免拖动旧线程）；
- **兼容**：工具 25 → 26（新增 `slides_comment`，不接受 expectedRevision），工具 spec
  预算 17,600 → 18,800（实测 14,395）；旧 deck / 旧数据完全兼容（评论表惰性创建，
  没有评论时 GET 返回空数组）；revision 并发约定不变（评论不写 deck、不推进 revision）。

### 8.6 Batch 7 已知限制

- **切换导入**：只反向映射导出器写出的 6 种预设；PowerPoint 的其它切换（split / circle /
  dissolve / wheel / random…）会降级为 `none` 并给中文 warning。`spd`（slow/med/fast）、
  `advTm` 与切换方向只解析返回，模型不保存，再次导出统一为 `spd="med"` + `advClick="1"`；
  zoom out 视为不支持的退出型切换。
- **动画导入是反向近似**：`slideIn` 与 `flyIn` 在 PPTX 中都是 Fly In（presetID 2），
  导入按 Fly In/Out 坐标方向区分——左右方向归为 `slideIn`、上下方向归为 `flyIn`，
  因此跨方向组合时类型可能与原 deck 不同（时长 / 延迟 / 顺序不受影响）；
  pulse / color 的 autoRev 时长按行为 dur ×2 复原（奇数毫秒会有 ±1ms 误差）。
- **动画时间树**：只识别带 `presetID/presetClass` 的 `p:cTn` 动画行；PowerPoint 的逐次点击
  编排（多个 click 组）、与上一项同时 / 循环、段落级 `p:bldLst` 构建不进入模型，导入后统一
  为「进入 → 强调 → 退出」串行自动播放；单页超过 `PPTX_MAX_TIMING_ANIMATIONS = 500` 条
  动画只取前 500 条（warning）。
- **目标映射是 best-effort**：导出文件里 `spid` 与元素一一对应（含组合展开的叶子元素），
  往返精确；第三方 PPTX 里若存在导入时被跳过的形状（SmartArt / OLE 等）或含组合，形状数
  与导入元素数不一致，按文档顺序匹配前 N 个并 warning；找不到目标形状的动画忽略并 warning。
  同一元素多段动画只保留优先级最高的一段（进入 > 强调 > 退出），其余计入 warning。
- **分节导入**：只读取 `p14:sectionLst`（[MS-PPTX] 3.3）；未知 `sldId`、跨节重复页、空节、
  缺名节与超过 50 节会降级并聚合 warning。导出器补在末尾的「未分节」节在再导入时还原为
  「页不属于任何节」，因此导出→导入的 `deck.sections` 完全一致；PowerPoint 里真实名为
  「未分节」的**末尾**节也会按无归属处理（best-effort，避免与合成节混淆）。
- **兼容**：工具仍为 26 个（导入走既有 `slides_import_pptx`，新增 `stats` 字段与返回文本），
  spec 预算 18,800 → 19,600（实测 14,389）；旧 deck / 旧 PPTX（无动画/切换/分节）导入行为
  不变（stats 为 0、warnings 不变）；revision 并发约定不变（导入仍创建 revision 1 的新演示，
  不改写任何已有内容）。

### 8.7 Batch 8 已知限制

- **演示 AI 助手**：需要先在「设置 → 模型」配置可用的服务商与 API Key，否则面板提示
  `ai_unavailable`；生成质量取决于所选模型，结果需人工确认后再追加页面 / 填入备注
  （AI 不自动落库，也不提供流式输出 / 多轮对话 / 局部重写）；
  - **outline 只产出「标题 + 要点 + 版式」的页面骨架**：不生成图片、图表、表格、演讲备注或
    动画/切换；追加时逐页调用现有新增页面端点，套用当前主题的版式引擎（版式元素由服务端生成），
    因此复杂版式细节需追加后在编辑器里继续调整；每页都是独立 revision +1（一次追加 N 页 =
    N 次写请求，中途失败保留已追加页并提示）；
  - **notes / designTips / summary 基于已保存内容**：打开面板 / 点击生成前会先保存未落盘的编辑；
    summary 只送页标题 + 每页最多 3 条要点（整稿最多 60 页），不是全文摘要；
  - 输入上限 20,000 字符、temperature 0.2、单次超时 30 秒、大纲最多 20 页；模型输出无法解析
    出 JSON 数组时返回 502 `ai_bad_output`（不会把半截 JSON 写进演示）；AI **不暴露 Agent 工具**，
    Agent 仍使用 `slides_create` / `slides_add_slide` / `slides_add_elements` 等既有能力；
  - **兼容**：AI 端点为只读，不写 deck、不推进 revision，旧客户端 / 旧数据完全不受影响；
    未配置模型时面板显示中文提示，不发起任何网络请求以外的副作用。
- **录制摄像头画中画**：需要 Chromium 内核（Chrome / Edge / Heron 桌面端）与安全上下文；
  摄像头 / 麦克风权限在浏览器弹窗里分别申请，权限被拒 / 无摄像头 / 设备被占用时给中文提示并
  **自动退回只录屏幕继续录制**（麦克风不可用时录制无声音）；
  - 画中画是 **canvas 像素合成**：摄像头小窗固定为**圆形** + 白色描边，位置只有四角
    （右下/左下/右上/左上）、大小只有三档（小/中/大）；不做背景虚化 / 美颜 / 多摄像头切换 /
    拖拽自定义位置；合成帧率 `captureStream(30)`，分辨率取屏幕流实际尺寸（超出时由浏览器缩放），
    canvas 合成会带来额外 CPU 占用；
  - 录制中**隐藏**位置/大小选项，停止后才能修改；摄像头设置只保存在本次页面内存中，刷新后回到
    默认「关闭 / 右下 / 中」；不开启摄像头时完全走 Batch 5 旧链路（直接录屏幕流），行为不变；
  - 录制产物是**像素级 WebM**：不包含 PPTX 的切换/动画元数据，不写入服务端、不进入 deck JSON、
    不随演示同步到其它设备；暂停区间不产生画面但提示条计时仍累计；画中画开关不影响
    revision 并发约定（录制完全在前端，不调用任何写端点）。

### 8.8 Batch 9 已知限制

- **演讲者多屏**：
  - Window Management API（`window.screenDetails` / `getScreenDetails()`）需要安全上下文
    （HTTPS / localhost / Electron）且用户授权 `window-management` 权限；未授权时只能用
    `window.screen` 的**估计值**（最多两块屏，副屏位置按 `availLeft/availTop` 推断），
    多屏位置 / 系统缩放可能与真实布局有偏差，真实列表以浏览器上报为准；
  - 观众窗口必须由**用户手势**同步 `window.open`（编辑器「🎤 演讲者视图」按钮或放映中
    按 `P`），弹窗被拦截 / 非用户手势时会退化为同窗口演示者布局（功能一致但没有独立窗口）；
  - `moveTo/resizeTo` 与跨窗口 `requestFullscreen()` 可能被浏览器策略（跨屏 / 跨窗口 /
    未授权）拒绝，失败时给中文提示，可在观众窗口内按 `F` 或 `F11` 重试；
    部分浏览器不支持 `fullscreen=yes` feature，`F` 键仍是主要手段；
  - 屏幕选择（自动 / 主屏 / 副屏）只在本次放映会话内生效，不持久化到 deck，关闭演讲者
    视图后回到「自动」；自动只是「优先副屏」，不做内容窗口避让或拖拽自定义位置；
  - 观众窗口仍只同步页码 / 黑屏 / 激光 / 计时，不独立重播元素动画时间轴；`M` 只移动
    观众窗口、不改变演讲者控制台所在屏幕，单屏时给提示且不动作。
- **拖拽排序**：
  - 缩略图拖拽是 HTML5 DnD（`draggable`）：触屏设备 / 不支持 DnD 的环境仍可用原有
    上移 / 下移按钮；只支持单页拖动，不支持框选多页批量拖拽或跨窗口拖拽；
  - 同节内重排走 reorder 端点、跨节移入走整稿 PATCH，两者都带 `expectedRevision`，
    失败回滚并给中文提示（见 §2.32）；拖拽不进撤销栈的中间态——回滚后撤销历史里会留
    一条与拖拽前相同的快照（可接受的噪声）；
  - 时间轴拖拽**只允许同一动画分组内**（进入 / 强调 / 退出）；跨组落点标红并拒绝，
    不支持「与上一项同时」/「上一项之后自动」的并行编排、循环或时间轴缩放；
    重排会把整页 order 重写为连续 0..n-1（手工稀疏 order 会被归一）；
  - 分节本身（`sections[]` 顺序）仍不支持拖拽重排；页面跨节拖拽只改归属、不复制页。
  - **兼容**：多屏 / 拖拽都是**纯前端能力**，不新增 HTTP 端点 / Agent 工具，工具数仍 26，
    旧 deck、旧客户端不受影响；工具 spec 预算 20,600 → 21,200（实测 14,389，见 §4）。

### 8.9 Batch 10 已知限制

- **母版占位符**：
  - 占位符位置以 **960×540 设计画布 px** 存储，应用到 4:3 / 16:10 / 自定义画布时按轴等比缩放；
    数值只支持 4 个数字（x/y/w/h），不支持百分比 / 相对边距；
  - 只有文本元素能成为占位符（`title` / `body` / `footer` 三类）；Batch 10 时 `footer` 只有数据
    模型与 PPTX 导入映射，不会自动创建页脚元素；**Batch 11 起**布局 `footerText` 让新建页
    自动创建页脚占位符元素（见 §2.37）；页码 / 日期等其它母版元素仍未实现；
  - **位置继承是「创建时物化」**：在布局面板修改占位符位置尺寸只影响之后新建 / 切换版式的页面，
    已有页面不会自动搬动（需要重新切换版式或「应用范围」物化）；而标题/正文**样式**继承是
    读取/保存时动态重算的，改布局样式会同步到未解除继承的占位符元素；
  - 删除占位符元素不会自动重建；切换版式时若该角色缺失才会补一个空占位符；
  - 旧 deck 没有占位符标记时行为与 Batch 9 完全一致（纯绝对定位文本框）。
- **元素超链接 / 动作**：
  - 链接只支持「跳转到本稿某页」与「打开 http(s) 网址」两种动作，不支持运行程序 / 邮件 /
    file: / 相对路径；URL 不校验可达性（导出 PPTX 时也不抓取网址）；
  - 每页 ≤20 / 全稿 ≤200 是**链接元素数量**上限（不是点击次数）；整稿宽松保存超限会静默丢弃
    超出部分（显式元素 PATCH / 新增返回 400 `too_many_links`）；
  - 组合子元素不能单独带链接（规范化剥离），组合本身的链接在 HTML/画布可用，但 PPTX 导出会
    展开组合、无法表达元素级链接（warning）；表格 / 图表元素级链接同样只保留在在线演示；
  - 放映点击按元素矩形命中，不做旋转后的精确多边形命中（旋转元素的点击区域仍是轴对齐外框）；
    URL 链接依赖浏览器弹窗权限，被拦截时无提示（不影响跳页链接）；
  - PPTX 导入的行内超链接：一致的 run 级链接升级为元素级 `link`（URL / 跳页），混合 run 链接
    保留为 `TextRun.link`（仅 URL）；导入不会还原 `deck.layouts` 母版占位符位置（只保留元素
    自身的 `placeholder` 标记与几何）；
  - 占位符 / 链接都是 `content_json` 字段，**无 DB 迁移**；旧客户端忽略即可，
    链接与占位符写入都走既有 revision 语义（每次写 revision +1）。

### 8.10 Batch 11 已知限制

- **隐藏幻灯片**：
  - 隐藏页只影响「放映 / 打印 / 讲义 / 备注页 / HTML 导出」；编辑器里仍显示、可编辑、可排序，
    PPTX 导出仍包含页面（PowerPoint 隐藏页，内容保留）。**HTML 导出后分享出去的静态文件**
    若用 `includeHidden` 导出，隐藏页会真实出现在文件里（仅加标记），按展示范围决定是否包含；
  - 放映使用**进入时的可见页快照**：放映过程中若另一个窗口把某页隐藏，本次放映不会即时重排
    （退出重进后生效）。链接目标页被隐藏时在放映 / HTML 默认导出中不可达（HTML 默认不输出
    页锚点，PPTX 里仍保留链接目标）；多选批量隐藏依赖 Ctrl/Shift 点击，触屏设备仍可逐页切换；
  - 隐藏状态不改变评论 / 动画 / 切换等其它数据；`slides_get_deck` 会给出隐藏页摘要，
    但 `slides_comment` 等工具不额外过滤隐藏页；
- **分节拖拽排序**：
  - 只支持**单个分节**拖动（HTML5 DnD），触屏 / 不支持 DnD 的环境仍可删除重建分节调整顺序；
    未分节默认组固定在最后，不可拖动、也不作为拖拽落点；节内页顺序与分节顺序是两套数据
    （拖手柄 = 重排节，拖缩略图 = 改页归属 / 节内顺序，见 §2.36）；
  - 重排走整稿 PATCH，一次拖拽 = revision +1；失败回滚到拖拽前的 deck，撤销栈会多一条与
    拖拽前相同的快照（与 Batch 9 拖拽一致的可接受噪声）；
  - 节顺序不会自动同步到「已导出」的 PPTX / HTML —— 需要重新导出；
- **母版页脚占位符**：
  - **PPTX 没有通用 ftr 占位符映射**：pptxgenjs 的 `PLACEHOLDER_TYPES` 只有
    title/body/pic/chart/tbl/media，页脚按普通文本框导出并给中文 warning（不是 PowerPoint
    母版页脚，编辑时不会跟随「插入 → 页眉和页脚」）；导入仅识别第三方 PPTX 的
    `<p:ph type="ftr">`（元素级 footer 标记），导出→导入会丢失页脚**占位符标记**
    （文字 / 位置作为普通文本框保留）；
  - 页脚只在**新建页**时按 `footerText` 创建：先配置 footerText、后新建的页面才有页脚；
    修改 footerText **不会改写已有页面的页脚文字**（避免覆盖用户手动编辑），删除页脚元素
    后新建页会重新带上；切换版式只移动已有页脚位置、不创建 / 删除 / 改写文字；
  - 页脚文本 ≤200 字，不支持日期域 / 每页自动编号域（**Batch 12 起**页脚文本里可写 `{page}`
    变量，放映 / 打印 / HTML / PPTX 导出会替换成当前页码，见 §2.39；PPTX 中仍是普通文本，
    增删页后需重新导出）；`placeholders.footer` 位置以 960×540 设计 px 存储，与 Batch 10 占位符一致；
  - 页脚样式只继承 `placeholders.footer.textStyle`（不套 bodyStyle），颜色 / 字号以元素自身
    runs 为准（HTML / 画布所见即所得）；旧 deck 无 footerText / footer 元素时行为与 Batch 10 一致；
- **兼容**：`hidden` / `footerText` 都是 `content_json` 字段，**无 DB 迁移**；旧 deck / 旧客户端
  读写与导出行为不变（没有 hidden 即显示、没有 footerText 不创建页脚）。工具数保持 **26**，
  spec 预算 22,400 → **23,600**（实测 15,733）；隐藏 / 分节重排 / 页脚写入都走既有 revision
  语义（每次写 revision +1，分节重排失败不写库）。

### 8.11 Batch 12 已知限制

- **自动放映**：
  - HUD 的开关 / 秒数 / 循环只对当前放映会话有效（`Presenter` 本地状态），退出重进回到
    deck 默认设置；要改默认值请在编辑器属性面板「放映与页码」区保存（整稿 PATCH）；
  - 自动翻页**不等待本页动画时间轴播完**（元素动画在进入页面时自动播放，停留时长由用户设置
    的秒数决定；动画较长时可把停留秒数调大）；手动翻页 / 空格暂停后，再按 `A`（或 HUD /
    演讲者控制台的自动放映按钮）会从冻结进度**继续计时**，再按一次才关闭自动放映；
  - 空格在放映里同时是「下一页」与「暂停自动计时」：按空格先播放下一个动画 / 翻页并暂停
    自动计时，不会直接恢复自动放映；
  - 自动翻页跳过隐藏页（放映进入时已过滤），因此**页码 / 进度 / 循环边界都按可见页**；
    自动放映结束（仅播一次）后不会自动退出放映，按 Esc 退出；
- **幻灯片编号**：
  - 页码按「实际输出页序 + 起始编号」计算：放映 / 打印 / 讲义 / HTML 默认跳过隐藏页，
    页码按可见页连续；PPTX 导出包含隐藏页、页码按 deck 页序；编辑器画布也按 deck 页序，
    因此**有隐藏页时编辑器页码与放映/导出页码可能不同**（隐藏页不展示，属预期差异）；
  - **PPTX 没有自动页码域**：导出用普通文本框写死当前页码，增删页 / 调整页序后需要重新导出，
    否则页码会过期；导入忽略 PPTX 的 `<p:ph type="sldNum">` 页码占位符（不还原为元素，
    也不会自动打开 `showSlideNumbers`），只给中文 warning；
  - `footerText` 里的 `{page}` 只在**放映 / 打印 / 讲义 / HTML / PPTX 导出**时替换；
    编辑器画布保留原文（方便继续编辑），正文里的字面量 `{page}` 不替换；
    页脚是普通文本元素，替换后的页码不会随增删页自动更新（PPTX / 打印稿需重新导出）；
  - HTML 导出行为变化：旧版本**总是**输出 `1 / N` 页码，Batch 12 起必须显式开启
    `showSlideNumbers` 才输出页码（与「默认关闭」契约一致）；
  - 页码显示开关 / 起始编号都是 deck 级设置（不是每页独立），目前不支持「首页不显示页码」等
    更细粒度规则；
- **兼容**：`showSlideNumbers` / `slideNumberStart` / `autoPlay` 都是 `content_json` 字段，
  **无 DB 迁移**；旧 deck / 旧客户端读写与导出行为不变（没有字段 = 不显示页码 / 默认关闭自动放映）；
  自动放映与编号都走既有整稿 PATCH，每次写 revision +1；工具数保持 **26**，
  spec 预算 23,600 → **24,400**（实测 15,754）。

### 8.12 Batch 13 已知限制

- **评论图片附件**：
  - 附件只能引用本应用上传文件（`/api/office/files/…`）；外部图片 URL 不会自动抓取 / 转存，
    需要用户先上传（编辑器按钮或 `POST /api/office/uploads`）；data URL 在服务端会落盘，
    因此同一张图在评论里最终是本地副本 URL；
  - `POST /api/office/uploads` 的 JSON 体积仍受全局 `express.json` 限制（约 4MB 原始文件），
    评论图片最终上限 5MB 但客户端应优先走「先上传再传 URL」路径；前端在评论提交前按
    png/jpeg/webp/gif 与 ≤5MB 做一次本地预校验，服务端仍按真实文件再校验；
  - 附件缩略图不做裁剪 / 标注 / 排序（按选择顺序展示）；评论图片不能像文档图片那样框选区域评论；
  - 旧评论（`attachments_json` 为 NULL）没有 `attachments` 字段，UI 不显示缩略图；
    `PATCH /comments/:commentId` 只改 resolve 状态、**不支持替换附件**（如需换图请删除后重发）；
  - 评论附件**不写 deck、不推进 revision**；删除评论（根评论级联回复）不会删除已上传文件
    （上传文件由用户 files 目录管理）；
- **元素锁定**：
  - 锁定是**仅编辑保护**，不是权限控制：`GET /:id` / 导出 / 放映 / 打印都能看到锁定元素；
    整稿 `PATCH /:id {deck}`（编辑器自动保存 / 撤销）**不经过锁定守卫**，因此直接构造整稿
    PATCH 仍可修改锁定元素内容（客户端编辑器的画布 / 属性面板会阻止；服务端仅保护
    元素级 PATCH / 动画端点 / 元素删除端点）；
  - 锁定元素**可以选中**（为了解锁）与复制；复制出来的元素同样保留锁定（需手动解锁）；
    删除整页 / 删除演示不受元素锁定影响（锁定只保护单个元素）；
  - 锁定组合时整组不可拖动 / 缩放 / 取消组合，组内子元素锁定状态互相独立（导出不受影响）；
  - 目前不支持「锁定整页 / 锁定演示」或锁定密码；`L` 快捷键在输入框聚焦时不生效（正常打字）；
- **兼容**：`attachments_json` 是评论表新增可空列，由 slides 模块 `ensureSlideCommentSchema`
  惰性幂等迁移；`locked` 是 `content_json` 内元素字段，**无 deck 迁移**；旧 deck / 旧评论 /
  旧客户端完全兼容；工具数保持 **26**，spec 预算保持 **24,400**（实测 15,966）。

### 8.13 Batch 14 已知限制

- **动画「同时 / 之后」**：
  - 「同时」只在**同一动画分组内**生效：每个分组（进入 / 强调 / 退出）的第一项没有前序动画，
    固定从分组起点 + delay 开始；时间轴面板对分组首项禁用「同时」按钮。跨分组仍按
    「进入 → 强调 → 退出」顺序，不能通过 startMode 让强调动画与进入动画重叠；
  - `after` 的「上一项」是**紧邻上一项**（PowerPoint「上一动画之后」语义），不是组内所有
    动画的最晚结束；因此「同时 + 短动画 + 之后」的链可能出现与更早长动画重叠的情况（预期）；
  - 整页总时长取所有步骤最晚 `end`：with 后接更短 after 动画时，页总时长仍按最长者计算；
  - PPTX 侧写的是**绝对开始时间**，PowerPoint 动画窗格会显示为「与上一动画同时」的并行节点，
    但 PowerPoint 自身可能把并行项归到「单击时」分组里，复杂手工时间树导入仍按 best-effort
    （见 §8.6）；HTML 导出用 CSS `animation-delay` 表达绝对时间，不能表达「分组屏障」的
    编辑期依赖，导出文件按最终时间点播放；
  - `startMode` 是 `content_json` 内元素字段（无 DB 迁移），旧 deck / 旧客户端读写兼容；
    工具仍 26 个、spec 预算 24,400 → 25,200（实测 16,048）；
- **录制剪辑**：
  - 剪辑是**实时重新编码**：导出耗时约等于选区时长（片段多长就要等多久），长视频建议先
    在录制时控制时长；canvas 重编码可能降低清晰度（受 `captureStream(30)` 帧率与
    MediaRecorder 编码影响）；
  - 重新编码输出 WebM（与录制一致），Safari 不支持；音轨依赖 `AudioContext` 捕获
    `HTMLMediaElement` 音轨（浏览器策略差异），捕获失败时只保留画面，不会报错；
  - 原始录制 Blob 只保存在**内存**里：剪辑态刷新 / 关闭页面会丢失，只能重新录制；
    取消剪辑 / 编码失败会回退下载原始录制（不丢数据）；
  - 剪辑只做时间裁剪，不支持转场、滤镜、字幕、拼接、音量调整；滑杆步进固定 0.1s、
    最少保留 0.5s（原片不足 0.5s 时保留整段）；
  - 需要 Chromium 内核 + 安全上下文 + `MediaRecorder` + `canvas.captureStream`；缺少能力
    时给中文提示并直接下载原始录制；剪辑不写服务端、不推进 revision、不新增工具。

### 8.14 Batch 15 已知限制

- **自定义版式不单独覆盖背景 / 强调色**：它们始终跟随 base 版式的布局样式（PATCH 传
  `background` / `accentColor` 返回中文 400）；如需不同背景请先物化到页面背景，或换 base 版式。
- **最多 20 个自定义版式、名称唯一**（1–40 字），key 只能是 `custom:<小写 slug>`；PPTX 导出
  把自定义版式**映射回 base 版式**（已用 `x-office-warnings` / 工具 warnings 说明，PPTX 里
  不再有版式差异）；PPTX 导入永远生成 8 个内置版式（不还原自定义版式）。
- **删除自定义版式不可撤销**：使用它的页面回退 base 版式（占位符位置 / 样式随之切换，
  内容保留）；若删除前该页还带自定义版式的显式元素样式，这些元素样式会保留（不会自动清除）。
- 整稿 PATCH 是**全量替换**语义：请求里的 `deck` 不带 `customLayouts` 时等价于清除全部
  自定义版式（旧客户端覆盖新字段时会丢版式定义，页面随之回退内置版式）；编辑器自动保存
  会带回完整 `customLayouts`。
- **备注视图增强是本地偏好**：字号 / 折叠 / 滚动位置不持久化（刷新后回到「中 / 展开」）；
  打印备注页字号只影响备注文字，不改变幻灯片缩放，也不写入 deck / HTML 导出。
- 打印参数 `notesFontSize` 仅前端使用（服务端导出没有对应参数）；`validatePrintOptions`
  对非法模式 / 张数 / 布尔 / 字号返回中文错误并回退默认值。

### 8.15 Batch 16 已知限制

- **打印主题只影响浏览器打印 / HTML 导出的打印 CSS**：PPTX 导出与放映、编辑器画布都不受
  `theme` 影响；dark 主题依赖 `print-color-adjust: exact` 才能打印深色纸面（会消耗较多墨水），
  gray 主题用全局 `filter: grayscale(1)` 去色，个别图片会失去色彩层次；深色主题下若原 deck
  本身是深色背景，纸张边缘（页边距）仍是白色。
- **打印主题是打印参数**：不写库、不推进 revision；非法主题回退 `color`（编辑器在打印前由
  `validatePrintOptions` 给中文提示；HTTP / Agent 导出静默回退，响应头
  `x-office-print-theme` 给出实际生效值）。
- **无障碍为键盘 / 屏幕阅读器增强，不改变鼠标交互**：HUD 焦点陷阱让 Tab 只在 HUD 控件内循环，
  想离开 HUD 请先退出放映（Esc）；演讲者视图（独立窗口模式）没有 HUD 时 Tab 按浏览器默认顺序；
  快捷键总览弹层的焦点陷阱只在弹层打开期间生效。
- **画布元素 Tab 循环**依赖元素 DOM 顺序（按 z 轴排序）；元素很多（>100）时 Tab 遍历较长，
  可用 Esc 退出元素循环；文本 / 表格编辑态保持原生 Tab 行为（插入制表符 / 单元格移动），
  不会被元素循环拦截。
- **aria-live 播报**只在放映 / 演讲者控制台内更新（当前页 + 自动放映状态），不朗读幻灯片正文；
  激光笔轨迹、计时数字不进入 live region（避免高频打扰）。
- 打印主题 / 无障碍都是**前端 + 导出参数校验**能力，**无新增工具**（slides 仍 27 个）；
  工具 spec 预算上调为 ≤26,600 字符（27 个工具实测 16,619）。

## 9. 测试与质量门

```bash
# 单元 + 服务 + HTTP + Agent 工具链路（139 个测试：Round 3 的 29 个 + Round 4 的 5 个 + Round 5 的 5 个 + Round 6 的 6 个 + Batch 2 的 4 个 + Batch 3 的 7 个 + Batch 4 的 4 个 + Batch 5 的 5 个 + Batch 6 的 5 个 + Batch 7 的 6 个 + Batch 8 的 6 个 + Batch 9 的 7 个 + Batch 10 的 8 个 + Batch 11 的 8 个 + Batch 12 的 6 个 + Batch 13 的 7 个 + Batch 14 的 7 个 + Batch 15 的 7 个 + Batch 16 的 7 个；Batch 10 的 8 个测试全部保留，Batch 11 时共 105 个测试，Batch 12 时共 111 个测试，Batch 13 时共 118 个测试，Batch 14 时共 125 个测试，Batch 15 时共 132 个测试，Batch 16 时共 139 个测试）
node --import tsx --test tests/office-slides.test.ts

# 类型检查（本应用文件）
npx tsc --noEmit -p tsconfig.server.json
npx tsc --noEmit -p tsconfig.json
```

Batch 16 实测：`office-slides` **139/139 通过**，`tsconfig.server.json` 0 错误，
`tsconfig.json`（web）0 错误；Batch 15 实测 **132/132** 通过，
Batch 14 实测为 125 个测试 / **125/125** 通过，
Batch 13 实测为 118 个测试 / **118/118** 通过，
Batch 12 时为 111 个测试 / **111/111** 通过，
Batch 11 时为 105 个测试 / **105/105** 通过，Batch 10 时为 97 个测试 / **97/97**，Batch 9 实测为 89/89，
Batch 8 为 82/82，Batch 7 为 76/76，Batch 6 为 70/70，Batch 5 为 65/65，Batch 4 为 60/60，
Batch 3 为 56/56，Batch 2 为 49/49，Round 6 为 45/45，Round 5 为 39/39，Round 4 为 34/34。
Batch 16 工具 spec 预算实测见上方 §4（27 个工具 ≤ 26,600 JSON 字符，实测 16,619，即无千分位的 `16619`，仍留余量）。
测试覆盖：

- **（Batch 16）打印主题 / 无障碍**：前后端打印主题枚举（`PRINT_THEMES` / 默认 color /
  中文标签 / `normalizePrintTheme` 大小写与空白容错 / 非法回退）、`printThemeClass` /
  `printThemeHint`、`validatePrintOptions` 前后端同名校验（合法 / 非法主题中文错误与回退 /
  多字段错误累积）、`printPlan` 三种模式每页携带主题与非法回退、`printModeHint` 主题说明；
  `buildHtml` `<body class="print-theme-*">` / `data-print-theme` / 工具栏主题提示 /
  gray `filter: grayscale(1)` / dark 深色纸面且不给画布加滤镜；HTTP 导出 `?printTheme=`
  的 `x-office-print-theme` 响应头与非法值回退、`slides_export.printTheme` 工具返回文本、
  编辑器打印主题下拉 / 打印层 data 属性 / 打印计划 / HTML 导出带主题、CSS 打印主题锚点；
  `a11y.ts` `focusTrapIndex` 矩阵 / `FOCUSABLE_SELECTOR` / `elementAriaLabel`（文本摘要截断 /
  空文本 / 图片 / 形状 / 表格 / 图表 / 锁定后缀）/ `elementFocusOrder` /
  `nextElementFocusId` 循环 / `canvasElementKeyAction` / `pageLiveText` / `presentationLiveText`；
  `shortcuts.ts` 合并清单覆盖 `PRESENTATION_KEYS` 全部动作、编辑快捷键、`PRESENTATION_SHORTCUT_HINT`
  一致性、`isShortcutsOverlayKey`（? / Shift+/ / 组合键）、`resolvePresentationKey("?")`、
  `shortcutSummary`；放映 HUD / 控制台 / 弹层 / 编辑器 / 画布 / CSS 的 aria、焦点陷阱、
  live region、`aria-pressed`、`:focus-visible`、焦点归还与快捷键入口静态装配。
- **（Batch 15）自定义版式**：模型常量（`MAX_CUSTOM_LAYOUTS=20` / `MAX_CUSTOM_LAYOUT_NAME=40` /
  `CUSTOM_LAYOUT_KEY_PATTERN` / `CUSTOM_LAYOUT_STYLE_KEYS`）、`normalizeCustomLayout` 宽松规范化
  （名称截断 / base 必须是内置版式 / 样式与占位符钳制 / footerText）、`normalizeCustomLayouts`
  （非法 key / base 丢弃、最多 20 个）、`customLayoutsError` 严格校验（key / 名称 / base / 数量 /
  重名）、`normalizeDeck` 未知 custom key 回退内置版式 + 旧 deck 不凭空多字段、
  `layoutBaseOf` / `resolveLayoutStyle`（背景与强调色继承 base、其余字段自定义优先）、
  占位符继承、`customLayoutFromBase` / `customLayoutSummary` / `layoutLabelOf` /
  `layoutOptionsOf`；服务层 `createCustomLayout`（克隆 base 样式 / 占位符 / 页脚、上限、重复
  key / 名称、非法 base / key、自动 key、revision）、`updateLayout` 自定义 key（局部合并 /
  背景与强调色 400 / reset 拒绝）、`deleteCustomLayout`（使用页回退 base、内置版式不可删 /
  404、revision）、新建页与切换页使用自定义版式、整稿 PATCH 严格校验与合法保存；
  HTTP POST / PATCH / DELETE 自定义版式（201 / 200 / 400 / 404 / 409、内置 DELETE 仍为重置）；
  `slides_manage_layout` 工具链路（create / list / delete / 失败路径、base enum 8 个、
  update_layout layoutId 不再限定 enum）；PPTX 导出映射 base 母版 + 中文 warning、
  HTML 背景来自 base；前端纯函数（`custom-layouts.ts`：isCustomLayoutId / layoutBase /
  resolveLayoutStyle / usage / nameError / createError / mergeCustomLayoutStyle / fallbackSlides）
  与布局面板 / 编辑器 / API / CSS 装配。
- **（Batch 15）备注视图增强**：`notes.ts` 字号枚举 / 标签 / CSS 类 / 基准像素 / 非法回退、
  `notesScrollTopOnSlideChange` / `notesScrollSync`（换页归零、同页保留、坏值归零）、
  `toggleNotesCollapsed` / `notesPanelSummary`；`presenter.ts` `timerButtonState`
  （未开始 / 计时中 / 已暂停的 canStart / canPause / canReset 与文案）、计时格式化；
  `print.ts` `PRINT_NOTES_FONT_*` / `normalizePrintNotesFont` / `printNotesFontClass` /
  `validatePrintOptions`（合法 / 非法模式 / 张数 / includeNotes / 字号 / 默认值回退）/
  `printPlan` 每页携带 `notesFontSize` / `printModeHint` 字号说明；演讲者控制台
  `slides-notes-font` / `slides-presenter-notes-toggle` / `slides-presenter-notes-body` /
  `slides-presenter-timer-reset` / `slides-presenter-timer-state` 装配，编辑器打印备注字号
  `slides-print-notes-font` 与打印层 `data-notes-font`、CSS 三档字号 / 折叠样式。
- **（Batch 13）评论图片附件**：`CommentAttachment` 常量（`MAX_COMMENT_ATTACHMENTS=4` /
  `MAX_COMMENT_ATTACHMENT_SIZE=5MB` / `COMMENT_ATTACHMENT_MIMES`）、本地 URL 白名单
  （大小写扩展名 / 路径穿越 / svg / 超长拒绝）、data URL 解析（MIME + 精确字节数 / 空内容 /
  非图片拒绝）、`sanitizeCommentAttachment`（MIME 与扩展名一致 / size 1–5MB 整数 / name 清洗与
  文件名兜底）、`parseCommentAttachments` 坏 JSON / 非法条目逐条容错与 4 张截断、
  `commentAttachmentsLabel`；服务层 `normalizeSlideCommentAttachments`（本地 URL 按真实文件
  校验、data URL 落盘、超 4 张 / 非法 URL / 文件不存在 / data URL 无 store / 声明超限 → 400
  `bad_comment_attachment`）、创建与回复都带附件、列表返回 attachments、旧评论 NULL 兼容、
  旧库无 `attachments_json` 列时 PRAGMA + 幂等 ALTER 迁移且旧评论可读、评论附件不写 deck /
  不推进 revision；HTTP 创建 / 回复（本地 URL + data URL）、列表回读、失败路径不写库；
  `slides_comment` 工具 `attachments`（URL + data URL、list 附件摘要、失败 isError）；
  前端纯函数 `validateCommentAttachmentFile` / `mergeCommentAttachments` / `commentAttachmentName` /
  `commentAttachmentSizeLabel` / `commentAttachmentCount` 与评论面板附件选择 / 缩略图 / 大图
  预览装配、`api.ts` 的 `uploadSlideCommentImage`、CSS 锚点；
- **（Batch 14）动画「同时 / 之后」**：`ElementAnimation.startMode` 宽松规范化（缺省 / after /
  垃圾值不写字段，只有 with 持久化）与严格校验（非法值 undefined → HTTP / 工具 400）、
  `animationSummary` 增加「与上一动画同时」、旧 deck / cloneDeck 兼容；服务端唯一时间轴
  `animationPlaybackPlan` 矩阵（全 after / 全 with / 混合 / order 重排 / delay 边界 / 分组屏障 /
  总时长取最晚 end）、前端 `playbackPlan` / `planAnimationSpans` / `scheduleAfterStep` 与服务端
  一致；服务层 with 持久化 / 局部 PATCH after 清字段 / 非法 400、HTTP POST / PATCH / 摘要、
  `slides_set_animation` 工具 startMode 链路；HTML 导出 `data-animation-start-mode` +
  `data-animation-delay` / `animation-delay` 绝对时间（with 不再串行）、PPTX `<p:cond delay>`
  绝对开始时间（不写成「上一项结束 + delay」）、导出→导入按绝对时间还原 with + 跨分组 delay；
  时间轴 `timelineRows` 的 `startMode` / `startMs` / `endMs`、`patchTimelineAnimation`
  切换与行开始时间重算、`applyTimelineOrder` 保留 startMode、拖拽重排按新顺序重算、
  `timelineSummary` 总时长；时间轴面板 `slide-timeline-start-mode` / 分组首项禁用 /
  编辑器保存链路 / 放映 `scheduleAfterStep` / CSS 锚点；
- **（Batch 14）录制剪辑**：状态机 `saving → trim → idle`（`beginTrimming` / `moveTrimStart` /
  `moveTrimEnd` / `resetTrimRange` / `syncTrimDuration` / `completeRecording` / `cancelTrim` /
  `isTrimming` / `canStartRecording`）、`RecordingTrimState` 区间矩阵（0.1s 步进 / 最少 0.5s /
  起止颠倒 / 越界 / NaN / 原片不足 0.5s / Infinity duration 不覆盖录制计时）、
  `minTrimDurationMs` / `trimSelectionMs` / `formatTrimTime`（`m:ss.s` / `h:mm:ss.s`）/
  `trimPlaybackProgress` / `trimSeekMs` / `trimPlaybackFinished`、`trimSupport` /
  `trimErrorMessage` / `TRIM_HINTS` / `trimmedRecordingFileName`；UI 装配（预览 `<video>` /
  播放暂停 / 起止滑杆 / 选区时长 / 进度 / 重置 / 确认导出 / 取消下载原始、`encodeTrimmedRecording`
  的 canvas 逐帧 `drawImage` + `captureStream(30)` + `MediaRecorder` + AudioContext 音轨、
  剪辑中禁止再次录制、Portal 面板 `slides-record-trim*` data-testid、CSS / z-index）；
- **（Batch 14）文档同步**：`slides.md` Batch 14 能力锚点、§2.42 / §2.43 / §8.13、
  spec 预算 ≤25,200（实测 16,048）与 125 个测试；源码保留 Batch 14 注释；
- **（Batch 13）元素锁定**：`SlideElement.locked` 宽松规范化（只有 true 写字段 / false 与垃圾值
  不写）、组合子元素保留、`cloneDeck` / 复制页 / 复制整稿保留锁定、旧 deck 兼容；
  服务层 `updateElement {locked}`（非布尔 400 `bad_locked`、锁定元素其它字段修改 / 动画 /
  删除 403 `element_locked`、解锁后可改 / 可删、整稿 PATCH 不拦截且持久化）、HTTP 同语义；
  `slides_update_element` 顶层 `locked` 与 `patch.locked`、`slides_add_elements` 新建锁定元素；
  Web 纯函数 `isElementLocked` / `canEditElement` / `canTransformElement` / `canDeleteElement` /
  `canEditElementContent` / `selectionLockState` / `nextLockValue` / `editableElements` /
  `lockedElements` / `skippedLockedCount` / `lockedSkipNotice` / `lockPatch` / 标签与提示文案 /
  `copiedElementLock`；画布角标 `slide-lock-badge` / 无手柄选中框 / 双击不编辑、属性面板
  `slide-lock-toggle` + 禁用 fieldset、编辑器 L 快捷键 / 批量跳过 / 复制保留锁定装配、CSS 锚点；
- **（Batch 13）文档同步**：`slides.md` Batch 13 能力锚点、§2.40 / §2.41 / §8.12、
  spec 预算 ≤24,400（实测 15,966）与 118 个测试；源码保留 Batch 13 注释；

- **（Batch 11）隐藏幻灯片**：`Slide.hidden` 宽松规范化（只有 true 写字段 / false 与垃圾值不写）、
  `deckMeta.hidden`、`cloneDeck` 深拷贝；服务层 `updateSlide {hidden}`（非法 400 `bad_hidden`、
  不推进 revision）、整稿 PATCH 批量隐藏（一次 revision）、重排后 hidden 跟随页、删除 hidden 字段；
  HTTP PATCH 页 / 整稿批量 / 非法 400 不写库；工具 `slides_update_slide {hidden}` 与
  `slides_get_deck` 「隐藏页（N 页）」摘要、`slides_export {includeHidden}` 文本；
  `visibleSlides` / `hiddenSlides` / `hiddenSlideCount` / `toggleSlidesHidden`（affected 与
  不可变）/ `showAllHiddenSlides` / `presentationStartIndex`（隐藏页不占页码 / 全隐藏 -1）/
  `printableSlides`；编辑器件（`slide-hidden-toggle` / `slide-hidden-badge` /
  `slides-hidden-batch` / `slides-show-all-hidden` / `slides-hidden-active-hint`）、放映进入时
  `visibleSlides` 过滤 + filtered deck、打印过滤、CSS 斜纹 / 眼睛样式；HTML 默认跳过 /
  `includeHidden` 标记（`data-hidden` / `deck-hidden-badge` / 计数）、分节按可见页重算、
  全隐藏空稿提示；PPTX `show="0"` 写入 + `PptxPostStats.hiddenSlides` + 关闭后处理原样返回 +
  `parseSlideHiddenXml` 矩阵 + 导出→导入往返；
- **（Batch 11）分节拖拽排序**：`reorderSections` / `moveSectionTo`（插到目标之前 / 越界钳制 /
  未知 id / 原地 no-op / 不可变）、`sameSectionOrder`；服务层整稿 PATCH 保存节顺序（revision +1、
  持久化读回）、非法分节 400 `bad_sections` 不写库 / 不推进 revision；HTTP 整稿 PATCH 节顺序 +
  400 失败路径；编辑器 `⋮⋮` 手柄（`slides-section-drag`）/ 乐观应用 / 整稿 PATCH /
  失败回滚中文提示 / `.section-drop-target` CSS；
- **（Batch 11）母版页脚占位符**：`DEFAULT_FOOTER_PLACEHOLDER`（8 版式共用）、
  `layoutFooterPlaceholder` / `layoutFooterText` / `createFooterPlaceholderElement`；
  `normalizeLayoutStyle.footerText` trim / 200 字截断 / 空串丢弃、`normalizeLayouts` 保留；
  新建页自动创建 footer 元素（位置 / 文字 / 默认字号 14 / 居中 / textStyle 覆盖 / 4:3 缩放 /
  未配置不创建）；整稿继承只套 `placeholders.footer.textStyle`（不套 bodyStyle）；
  服务层 `updateLayout {footerText, placeholders.footer}` + `addSlide` 自动页脚 + 切换版式移动页脚
  （文字保留）+ 超长 / 非字符串 400 `bad_layout_field` 不推进 revision + `footerText:null` 清除；
  HTTP PATCH 布局 / POST 新增页 / 400；工具 `slides_update_layout {footerText}` /
  `slides_add_slide` 自动页脚 / `slides_get_deck`〔页脚占位符〕；HTML 渲染页脚、PPTX 普通文本框 +
  「ftr 占位符」warning + 无 `type="ftr"`、合成 PPTX `<p:ph type="ftr">` 导入为 footer 元素；
  前端 `placeholder.ts` 默认页脚框 / 切换版式页脚几何 / 布局面板 `slides-layout-footer*` /
  `slides-layout-placeholder-footer*` 装配；
- **（Batch 11）文档同步**：`slides.md` Batch 11 能力锚点、§2.35 / §2.36 / §2.37 / §8.10、
  spec 预算 ≤23,600（实测 15,733）与 105 个测试；源码保留 Batch 11 注释；

- **（Batch 12）自动放映**：`DeckContent.autoPlay` 宽松规范化（`intervalSec` 1–120 钳制 /
  `loop` 布尔 / 空对象丢弃 / 旧 deck 无字段兼容）、`autoPlayState` 初始化（默认关闭 / 5 秒 /
  循环，deck 设置覆盖）、`toggleAutoPlay` / `setAutoPlayInterval` / `toggleAutoPlayLoop` /
  `pauseAutoPlay` / `resumeAutoPlay` / `resetAutoPlayPage` / `tickAutoPlay`（累计 / 封顶 /
  暂停冻结 / 关闭不累计）/ `stopAutoPlay`、`autoPlayProgress` / `formatAutoPlayProgress`
  （`2.5 / 5 秒（50%）`）/ `autoPlaySummary` / `clampAutoPlayInterval` /
  `autoPlayIntervalOptions`（3/5/10/20）/ `isAutoPlayIntervalPreset`、
  `nextAutoPlayIndex` 矩阵（前进 / 循环回首页 / 仅播一次 null / 单页 / 空稿 / 越界）、
  隐藏页过滤后自动翻页跳过隐藏页；放映 HUD 装配（`slides-present-autoplay*` 开关 / 下拉 /
  自定义 1–120 输入 / 循环 / 进度条 / 文案 / 暂停标记）、`A` 键映射、
  演讲者控制台同步（`slides-presenter-autoplay*`）、手动翻页 / 空格 / 观众窗口翻页暂停自动计时、
  CSS 进度条 / 暂停 / 结束样式；HUD 调整不写库（Presenter 没有整稿保存链路）；
- **（Batch 12）幻灯片编号**：`normalizeDeck` 的 `showSlideNumbers` / `slideNumberStart`
  （只写 true、起始编号 1–999 钳制、非法丢弃、旧 deck 无字段）、`deckShowSlideNumbers` /
  `deckSlideNumberStart` / `slidePageNumber` / `replacePageToken` / `slideWithPageTokens`
  （只替换 footer 占位符里的 `{page}`、无变量返回原对象、不修改入参）、`deckMeta` 暴露
  页码 / 起始 / 自动放映、整稿 PATCH 保存与清除字段（服务 / HTTP / revision）、复制整稿保留、
  `slides_get_deck` 「页码 / 自动放映」摘要；HTML 导出（默认跳过隐藏页后的页码序列 /
  起始偏移 / `data-testid="slide-number"` / `includeHidden` / 关闭时不输出页码 /
  footer `{page}` 替换）；PPTX 导出（`heron-slide-number` 普通文本页码 + 「自动页码域」
  warning + `{page}` 替换 warning + 未开启无页码）+ 导入 `<p:ph type="sldNum">` 忽略与
  「幻灯片编号占位符」warning；Web `numbering.ts` 纯函数（`showSlideNumbers` /
  `slideNumberStart` / `pageNumberAt` / `replacePageToken` / `withPageTokens` /
  `applyDeckSettings` 局部合并与钳制 / `slideNumberSummary`）与 `SlideSurface` /
  `SlideCanvas` / 放映 / 观众窗口 / 打印三模式的页码渲染装配；属性面板
  `slides-number-toggle` / `slides-number-start` / `slides-autoplay-*`、
  布局面板 `{page}` 提示、CSS `.slide-number`；
- **（Batch 12）文档同步**：`slides.md` Batch 12 能力锚点、§2.38 / §2.39 / §8.11、
  spec 预算 ≤24,400（实测 15,754）与 111 个测试；源码保留 Batch 12 注释；

- **（Batch 10）母版占位符**：`DEFAULT_LAYOUT_PLACEHOLDERS` 8 版式 title/body 完整性、
  `effectiveLayoutPlaceholders` 自定义覆盖（title 局部 / body 回退默认 / footer 可选）、
  `normalizeLayoutPlaceholders` 越界钳制与空角色丢弃、`scalePlaceholderBox` 4:3 缩放、
  整稿读取时 titleStyle/bodyStyle/placeholder.textStyle 的物化与「无标记不覆盖」；
  新建演示 / 新增页自动创建占位符与位置、切换版式保留文本并更新几何、空白页切内容版式
  自动创建、整稿保存后重新继承样式、显式解除继承后保留自定义样式、删除占位符元素
  读取/保存均不重建、布局面板占位符位置编辑 UI 装配、PPTX `<p:ph>` 导出与导入识别；
- **（Batch 10）元素超链接 / 动作**：`normalizeElementLink` / `elementLinkError`
  合法 / 非法（非 http(s)、超长、非法 slideId、不存在页、未知 kind）、每页 ≤20 / 全稿 ≤200
  上限与失效目标丢弃、组合子元素链接剥离、服务层新增 / 修改 / 清除链接与严格 400
  `bad_link` / `too_many_links`、HTTP 元素 PATCH 与 revision 递增、Agent
  `slides_update_element.link` / `slides_get_deck` 🔗 摘要、HTML `<a>` 页锚点与 URL、
  PPTX `hyperlink` / `ppaction://hlinksldjump` 写入与 `a:hlinkClick` 导入往返、
  表格链接 warning、属性面板 / 画布角标 / 放映点击命中测试 / CSS 装配；
- **（Batch 10）文档同步**：`slides.md` Batch 10 能力锚点、§2.33 / §2.34 / §8.9、
  spec 预算 ≤22,400（实测 15,541）与 97 个测试；源码保留 Batch 10 注释；

- **（Batch 5）PPTX 动画 / 切换后处理**：切换映射（六种 + none 不写 + spd/advClick）、
  11 种动画 → presetID/presetClass/subtype（含文字 vs 非文字的 `color` 映射）、
  Fly In/Out 方向坐标、动画时间轴（进入→强调→退出 + start 累计）、timing 树结构
  （tmRoot/mainSeq/onBegin 自动触发/afterEffect/autoRev/cTn id 唯一）、
  端到端 `buildPptx`（transition + timing + spid 反查形状 + 文本保留）、
  `includeAnimations:false` 关闭后处理、无动画 deck 不重写（changed=false / 同 buffer 引用）、
  非法 ZIP 回退原始 buffer + 中文 warning、自写 ZIP 读写（stored/deflate、CRC、
  未修改二进制条目逐字节保留、替换文本回读、损坏输入报错）；
- **（Batch 5）PPTX 分节写入**：`sectionPlan`（未分页补「未分节」/空节过滤/无分节空计划）、
  `sectionGuid` GUID 格式与确定性、`sectionExtensionXml`（p14 命名空间/名称转义/
  sldId 映射）、`readSldIds` / `readPresentationSlideParts` / `injectSectionExtension`
  （无 extLst 新建 / 已有 extLst 追加 / 重复写入报错）、端到端 `buildPptx`
  （presentation.xml 含 sectionLst + 正确节名与页 id；空节跳过 + warning；无分节不写）、
  **（Batch 7）导入分节真实还原**；
- **（Batch 5）演示录制纯函数**：状态机全量流转（idle→requesting→recording⇄paused→saving→idle、
  失败/不支持/非法流转幂等）、计时（累计/暂停冻结/继续累计/停止冻结）、
  `formatRecordingDuration`（mm:ss / h:mm:ss / 非法归零）、文件名清洗（Windows 非法字符/
  截断/默认标题/时间戳/扩展名）、MIME 候选与 `pickRecordingMimeType`（VP9→VP8→webm→
  默认 + 抛异常回退）、`recordingSupport`（非 Chromium / 非安全上下文 / 缺 MediaRecorder /
  Electron 系统权限提示）、`recordingErrorMessage`（NotAllowed/NotFound/NotReadable/Abort/
  TypeError/未知错误中文翻译）；
- **（Batch 5）录制 UI 装配**：编辑器 `useScreenRecorder` + 顶栏 `slides-record` +
  放映 HUD `recordControls`（与顶栏共用会话）、`getDisplayMedia` / `MediaRecorder` /
  暂停恢复停止 / `downloadBlob` / `.webm`、Portal 提示条 `slides-record-banner` 与
  计时/暂停/停止/错误/关闭 testid、CSS `.slides-record-banner` / 红点动画 / z-index 10070、
  `recording.ts` 保持无 React/DOM 依赖；
- **（Batch 5）预算与 HTTP 链路**：25 个工具、spec ≤17,600 字符、`slides_export` 暴露
  `includeAnimations` / `includeSections`；HTTP `GET /:id/export` 默认写入
  transition/timing/sectionLst、`?animations=0&sections=0` 关闭后回到旧行为、
  组合动画 warning 编码进 `x-office-warnings` 响应头且文件仍可下载；
- **（Batch 6）评论服务**：惰性建表 + 空列表、演示/页/元素/父评论校验（404 / 400）、
  空正文与超长正文、缺 slideId、作者缺省、根评论 + 回复继承页/元素、多级回复拒绝、
  跨页回复拒绝、回复单独 resolve 拒绝、解决/重新打开、`resolved` / `slideId` 过滤、
  按 deck 页序排序（不是创建顺序）、删回复 / 删根级联、≤300 条上限（含回复）、
  **评论不写 deck / 不推进 revision**；
- **（Batch 6）评论级联**：整稿 PATCH 移除元素 → 线程（含回复）清理、服务层
  `deleteElement` / `deleteSlide` 级联、整稿移除整页清理、回收站保留 / 恢复保留、
  彻底删除演示清空、其它演示评论不受影响；
- **（Batch 6）评论 HTTP**：GET/POST/PATCH/DELETE 成功路径、`?slideId=` / `?resolved=0|1`
  过滤、回复继承、级联删除计数、404/400 失败路径、评论写操作后 deck 与 revision 不变；
- **（Batch 6）评论纯函数 + 装配**：`sortCommentThreads` / `groupCommentsBySlide`
  （页标签/未解决数/未知页排最后）/ `unresolvedCountBySlide` / `unresolvedRootCount` /
  `commentCount` / `slideCommentBadge` / `elementCommentMarkers`（全解决才 resolved）/
  `visibleCommentThreads`（孤儿过滤）/ `commentBadgeText` / `formatCommentTime`
  （今天/本年/跨年/非法）/ `commentLocationLabel` / `slideElementIds`；
  编辑器顶栏开关、抽屉 testid、缩略图角标、画布标记 `data-resolved`、api.ts 四个评论函数、
  CSS 抽屉/角标/灰色标记锚点、`comments.ts` 无 React/DOM 依赖；
- **（Batch 6）工具与预算**：26 个工具（新增 `slides_comment` action 枚举与参数、
  不接受 expectedRevision）、spec ≤18,800（实测 14,395）、`slides_comment`
  list/create/reply/resolve/delete 工具链路与失败路径、评论不改变 revision 链路；
- **（Batch 7）切换 / 动画 / 分节解析纯函数**：`parseTransitionXml` 六种预设（fade /
  cover→slide、cover→cover / zoom / push / wipe）往返、`spd`/`advClick`/`advTm`、方向近似、
  未知预设（split / zoom out）与缺效果定义 → `none` + 中文 warning、截断 XML 不抛错；
  `parseTimingXml` 11 种动画的 presetID/presetClass/autoRev/方向/行为 dur 反向映射、
  绝对开始时间（外层 delay 累加）、未知预设 / 缺 spTgt / 截断 / 空时间树、单页 500 条上限；
  `parseSectionsXml` 节名实体还原、多节、空 sldIdLst、损坏扩展 → 空结果；
- **（Batch 7）导出→导入往返**：`buildPptx` 生成含 3 种切换 + 11 种动画 + 2 个分节的 deck
  → `parsePptx` 后逐页断言 `transition`、逐元素断言动画类型 / 方向 / 时长 / 延迟 / 顺序、
  分节名称与页归属、`stats {slides,transitions,animations,sections}`；`warnings` 为空；
- **（Batch 7）best-effort 降级**：合成 PPTX 的 spid 顺序映射（动画在非首元素上也精确）、
  SmartArt 跳过导致形状数 / 元素数不一致 → 中文 warning、同一元素多动画按进入优先保留、
  未知 presetID 99 / 不存在 spTgt → warning、未知切换 → `none` + warning；
- **（Batch 7）API / 工具 / 前端**：`POST /import` 响应 `stats`、Agent
  `slides_import_pptx` 文本「已还原：切换 n 处 / 动画 n 个 / 分节 n 个」、纯文本 PPTX
  stats 全 0；`importStatsSummary()` 纯函数 / 导入 UI `data-testid="slides-import-stats"`、
  spec 预算 ≤19,600（实测 14,389）；
- **（Batch 8）演示 AI 助手**：四个动作与中文名、动作大小写敏感、输入 20k / temperature 0.2 /
  30s 超时常量、页数归一（默认 8 / maxPages 封顶 / 1–20 钳制）、`slideContextForAi` /
  `deckSlidesForAi`（标题、要点、备注、元素统计与摘要行）、outline / notes / designTips /
  summary 提示词构造（版式枚举、3–5 句备注、3–6 条建议、页标题列表、指令与 20k 硬截断）、
  `parseSlidesOutline` 容错（纯 JSON 数组 / 代码围栏 + 前后解释 / `{slides|pages}` 对象 /
  JSON Lines / 标题-要点-版式清洗 / 20 页与 10 条要点上限 / 非法输入 undefined）、
  `cleanAiOutput` 与 `formatOutlineText`；fake runner 成功 / 畸形输出 `ai_bad_output` /
  上游失败 `ai_failed` / 超时哨兵 `ai_timeout` / 空输出 / 非法动作 / 空主题 / 未配置模型
  `ai_unavailable`；HTTP `POST /:id/ai` 成功与 400/404/502 全链路、`slideId` 定位与
  默认第一页、**AI 前后 deck 与 revision 完全不变**；前端请求体构造 / 大纲归一与追加入参 /
  Markdown 转义防 XSS / 面板与编辑器装配 / api 客户端 `runSlideAi` / CSS 与文档锚点；
- **（Batch 8）录制摄像头画中画**：`PIP_CORNERS` / `PIP_SIZES` / 比例与标签、
  `pipLayout` 四角精确坐标 / 三档大小 / 4:3 比例 / 42% 高度上限 / 非法画布回退；
  `composeFrame` 屏幕与摄像头目标、半径与描边；`cameraConstraints` 默认与自定义约束；
  `recordingMime` 有无音频的 MIME 选择；`cameraErrorMessage` 中文权限/设备提示；
  React 装配源码锚点（`getUserMedia` + `startPipComposition` + `canvas.captureStream(30)` +
  `getContext("2d")` + `drawImage` + `requestAnimationFrame` + 摄像头失败退回只录屏幕 +
  不请求摄像头时保持旧 MIME 链路）、`slides-record-camera*` 全部 testid、CSS 锚点；
  纯模块保持无 React / DOM / MediaRecorder 依赖；
- **（Batch 9）演讲者多屏**：`screensFromWindowScreen` 0/1/2 屏矩阵（无 `screen` 兜底 /
  未扩展单屏 / 当前在副屏 / 当前在主屏 / `avail*` 缺省）、`normalizeAudienceScreens`
  非法项过滤 / `avail*` 兜底 / 主屏标记兜底 / 最多 8 块、`chooseAudienceScreen`
  自动优先副屏 / 主屏 / 副屏 / 单屏回退、`nextScreenIndex` 循环与非法输入、
  `audienceWindowFeatures` 默认窗口 / 目标屏 left/top / 覆盖尺寸 / 最小 320×240 /
  `fullscreen=yes`、`audienceScreenLabel` 与 `audienceScreenStatus` 文案矩阵；
  UI 装配（`screenDetails` / `getScreenDetails()` / `screenschange` 监听、
  `window.open` features + `moveTo/resizeTo`、`requestFullscreen` / `exitFullscreen`、
  `slides-audience-screen*` 全部 testid、F/M 键、BroadcastChannel 同步与退出清理、
  popup 被拦截退化为 `.slides-presenter-inline`）；
- **（Batch 9）拖拽排序**：`reorderSlides` 不可变 / 越界钳制 / 原地下标 no-op、
  `moveSlideToSection` 移入目标节 / 移出分节 / 未知节 no-op / 未分节页移入、
  `dragSlideTo` 跨节 `changed` / `crossSection` / `fromSectionId` / `toSectionId` /
  `order` / 分节成员与整稿页序同步、`reorderTimelineRows` 组内重排 / order 重写 /
  `startMs` 重算 / 跨组 `blocked` / 非法下标；HTTP 保存链路（同节重排走
  `/slides/reorder`、跨节移动走整稿 PATCH、一次拖拽 = revision +1、过期 409 不写库 +
  重试、非法 order 400 不推进 revision）、编辑器乐观应用 + 失败回滚 + 中文提示、
  缩略图 / 分节头 / 时间轴 DnD 装配与 CSS 落点指示、工具 spec ≤21,200 与文档锚点；

- 模型规范化/上限/几何钳制、8 种版式、6 套主题、自动排布、文本提取、replace-text、深拷贝；
- 画布尺寸：预设/自定义合法值、越界与极端比例回退默认、旧数据（无 `size`）兼容、
  自定义画布下的几何钳制、4:3 / 16:10 / 1280×720 的版式元素不越界、字号随画布缩放；
- 组合：嵌套规范化、层级上限、子元素数量上限、深拷贝 id 重分配、文本提取/替换、
  包围盒、移动/缩放同步、越界钳制、级联删除、服务层组合/取消组合与嵌套超限报错；
- 导出：PPTX 实际尺寸 EMU、组合展开为独立元素、备注写入；HTML 切换动画（Round 6 扩展到六种）、
  备注视图/打印开关、HTML 转义、实际画布尺寸；
- **（Round 3）组合整体旋转**：`flattenElementsForExport` 90° 坐标变换断言、嵌套组合旋转
  叠加（45+30+10=85°）、无旋转组合与旧展开逐字段一致、PPTX 烟测、HTML 组合容器保留
  `rotate(90deg)`；
- **（Round 3）PPTX 导入**：手写 ZIP 读取器 stored/deflate/目录条目/大小写/非 zip/
  截断/deflate 损坏；真实 pptxgenjs 文件（画布尺寸、文本 runs 粗斜下划线与字号颜色、
  形状几何与填充描边、图片 data URL、备注、背景色、图表跳过警告、表格导入（表头/列宽）、标题回退）；
  EMU→px 与尺寸映射（4:3、标准 16:9、超大缩放、极端比例回退、0 尺寸）；合成 PPTX 的
  组合旋转展开、单图 >1.5MB 跳过、图片总量 >8MB 跳过；版式推断（标题 / 标题和内容 /
  空白）；空/非法 base64、空二进制、非 zip、缺
  `presentation.xml`、>15MB、文件夹不存在等失败路径且**不写库**；导入成功后的落库、
  标题覆盖、检索、`meta.slides`；
- **（Round 3）打印 / 讲义**：`PRINT_PAGE` / `PRINT_NOTES_RESERVE_PX` 常量、
  `printPageMetrics` 16:9 与 4:3 缩放（含/不含备注）、Node 环境 `printDocument()` 安全返回、
  前端源码锚点（`slides-print` / `slides-print-notes` / `createPortal` / `@media print` /
  `@page A4 landscape` / `break-after: page` / `#root` 隐藏 / 导入 UI 的 4 个 testid）；
- **（Round 4）元素动画模型**：类型白名单/未知类型丢弃、时长/延迟/顺序越界钳制、
  `order` 缺省按数组顺序补齐、`slideIn/flyIn` 默认方向与方向剥离、严格校验的 null/非法分支、
  组合子元素动画剥离、旧 deck 无 animation 兼容、`cloneDeck` 保留动画；
- **（Round 4）动画服务与 HTTP**：`setElementAnimation` / `clearElementAnimation`（幂等）、
  无 order 自动排到 max+1、PATCH `animation` 局部合并、非法动画 400 `bad_animation`、
  元素/演示 404、持久化读回、`POST/DELETE …/animation` 两种 body 形式 + 失败路径、
  PATCH 契约端点动画字段、HTTP 导出 HTML 含新动画；
- **（Round 4）前端纯函数**：`sortAnimations` 排序、`playbackPlan` 时间轴
  （start = 上一项结束 + delay，totalMs）、空计划、`nextAnimationOrder`、`createAnimation` /
  `patchAnimation` 钳制与方向补/去、CSS class、中文摘要、前端源码锚点（编辑器/属性面板/
  画布/放映/CSS/api 的 data-testid 与 keyframes）；
- **（Round 4）HTML 动画导出**：`data-animation*` 标记与时间轴毫秒、6 组 keyframes、
  `--anim-rot` 保持旋转、进入视口/翻页/重播按钮、打印关闭动画、无动画元素无标记、
  组合只输出组容器动画；PPTX 文件仍为合法 zip 且文本完整、导出不丢 deck 动画数据；
  带动画的演示打印/导出烟测；
- 演示与幻灯片/元素 CRUD、`PATCH size` 成功/失败、组合/取消组合 HTTP 成功与失败路径；
- 26 个 `slides_*` 工具逐一出网关执行（含 `slides_set_animation` 设置/`null` 清除/缺参失败、
  `slides_update_layout` 设置/局部清除/reset/缺参失败与
  `slides_import_pptx` 成功 + 缺参失败）、插件注册与工具名全局唯一、
  工具 spec 预算（Batch 4 时 ≤16,400、实测 13,526；Batch 5 起 ≤17,600、实测 13,695；
  Batch 6 为 ≤18,800、实测 14,395；Batch 7 为 ≤19,600、实测 14,389；
  **Batch 8 为 ≤20,600、Batch 9 为 ≤21,200、Batch 10 为 ≤22,400、实测 15,541、
  Batch 11 为 ≤23,600、实测 15,733**；Batch 3 为 13,450，模板 id 枚举增长）；
- **（Round 5）乐观并发**：GET/list/search 输出 revision（旧档=1、`readRevision` 容错）；
  元信息/幻灯片/元素/动画/组合/备注/替换/回收站/恢复/删除/复制每条写路径各 +1；
  `expectedRevision` 正确时成功 +1、过期时抛 `RevisionConflictError`（409 / code /
  expected / actual / 中文「已在别处更新」）且**内容不被覆盖、revision 不递增**（覆盖整稿
  PATCH、元素更新/动画、幻灯片增删、组合、回收站、彻底删除、`withRevisionWrite`）；
  HTTP 层 body `expectedRevision`、`if-match`、`x-office-revision` 三种传法、409 payload
  `{ok,code,revision}`、LWW 兼容路径、PPTX 导入 revision=1；Agent 18 个写工具的冲突
  isError 中文提示与成功「新版本 N」链路；前端 `revision.ts` 纯函数与编辑器/列表页/
  API 客户端的静态装配断言（expectedRevision、409 重载、「已刷新」、`slides-revision`）；
- API.md §3.2 全部端点成功与失败路径 + Round 3 导入端点 + Round 4 元素动画端点
  （JSON base64 201 / 二进制直传 201 / 400 失败路径 / 失败不写库）；
- **（Round 6）母版 / 布局**：`normalizeLayouts` 只保留合法版式 id + 非空样式、字号/行高钳制、
  渐变字符串识别、旧 deck 无 layouts 兼容、`slideLayoutStyle` / `resolveSlideBackground`
  页面背景优先；新建页继承标题/正文/强调色、切换版式 `inheritLayoutStyle` 同步现有元素、
  元素级字段只覆盖显式给出的部分；服务层 `updateLayout` 局部合并 / null 清除 / 严格校验 /
  revision 冲突 / `resetLayout` 幂等；HTTP PATCH/DELETE 布局端点成功与 400/404/409；
  PPTX 每页 `<p:bg>` 写入布局背景（页面自定义背景优先、渐变降级首色）+ HTML 布局背景；
  布局面板纯函数（合并/物化/作用域）与编辑器/面板 testid 装配；`slides_update_layout` 工具链路；
- **（Round 6）演讲者视图**：`formatTimer`（MM:SS / H:MM:SS / 非法值归零）、
  `startTimer` / `pauseTimer` / `resetTimer` / `timerElapsedMs` 累计语义、翻页边界与
  `progressLabel`、跨窗口消息 `createPresenterMessage` / `validatePresenterMessage` /
  `encode` / `decode` / `resolvePresenterMessage`（非法消息、时间戳、页码钳制、忽略自己）、
  `audienceWindowClosed`；源码装配（BroadcastChannel/postMessage/window.open/观众视图只显示幻灯片/
  控制台 testid/同窗口兜底/CSS 锚点）；
- **（Round 6）动画扩展**：11 种类型与三组分组、`exitSlide` 默认方向、非方向类型剥离方向、
  `validateAnimation` 新类型、`push/wipe/cover` 切换持久化与非法回退；三类动画按
  「进入 → 强调 → 退出」排序的时间轴（含 start/end）、`animationVisibility`、CSS class、
  中文摘要；HTML 导出 11 组 keyframes + 三类切换 + data-animation-group + 退出动画打印隐藏；
  PPTX 可导出（Batch 5 起还会把动画/切换写入 PPTX）；服务/HTTP/工具对强调/退出动画的持久化；
- **（Round 6）图片裁剪 / 蒙版**：`normalizeImageCrop` 四边钳制与 10% 可见约束、四边全 0 不保存、
  非法蒙版回退 rect、旧图片默认 rect；`imageCropFrame` / `imageMaskStyle` / `pptxCropSizing`
  纯函数、HTML 内层百分比定位 + circle clip-path、PPTX `<a:srcRect>` 与椭圆 prstGeom；
  服务层 / HTTP PATCH crop/mask 持久化与越界钳制、null 清除；属性面板 testid 装配；
- **（Round 6）布局编辑面板**：局部合并 / null 清除 / 空样式、物化到页面（背景 + 标题/正文 runs）、
  page/layout/all 三种作用域；面板与编辑器、API 客户端、类型、CSS 的静态装配断言；
- **（Batch 2）形状库**：32 种形状枚举 / 分组 / 中文名 / 别名归一（`rightArrow → arrow` 等）/
  未知回退矩形、32 种 `SHAPE_MAP` 均能在 pptxgenjs `ShapeType` 中找到；真实 PPTX 往返
  （导出 32 形状再导入逐一对齐）、HTML 导出 clip-path + SVG path + 圆环 evenodd + 结束符圆角；
  前端 `shapeRenderSpec` / `starClipPath` / `defaultShapeColors` / 分组网格与编辑器、属性面板装配；
- **（Batch 2）表格**：`data:{rows,header,colWidths}` 新契约与顶层旧写法兼容、表头默认 true、
  对齐/底色规范化与非法回退、列宽正数过滤与列上限；`table-editor.ts` 增删行列（至少 1 行/列）、
  矩形补齐、单元格截断 800 字、列宽均值补齐、Tab/Enter 单元格导航与新增行；
  PPTX 导出 `a:tbl` + 表头/底色/2:1 列宽、再导入还原行/表头/列宽；服务层元素新增与
  PATCH 局部样式合并、HTTP 导入端点还原 table；画布双击 + 表格编辑器 + 属性面板 testid 装配；
- **（Batch 2）图表**：7 种类型与中文名、`legend/dataLabels/colors/xAxisTitle/yAxisTitle`
  规范化与非法值丢弃、旧 chart 兼容；`chartRenderPlan` 散点点数/雷达环与多边形/组合柱+线/
  饼图扇区/空计划、调色板优先级；HTML 导出 data-chart-type + circle/polygon/rect/path +
  轴标题；PPTX `scatter/radar` 原生、`combo` 降级柱状图 + 警告去重、
  `x-office-warnings` 响应头；属性面板与 `chart.ts` 纯函数装配；
- **（Batch 2）PPTX 母版**：`pptxMasterPlan` 在存在布局样式时为每个被使用版式生成母版
  （未配置版式使用主题默认）、无布局自定义返回空；`pptxMasterDefinition` 背景/占位符样式/
  强调色、`masterPlaceholderBoxes` 几何；
  真实 PPTX 解压断言 `ppt/slideLayouts/*` 出现 `HERON_MASTER_*`、母版 `<p:bg>` 背景色、
  `type="title|body"` 占位符与样式颜色、每页 rels 引用对应母版、页面 `<p:bg>` 仍写入；
  导出后再导入布局背景可还原；合成 PPTX 从 slideLayout 继承背景；旧 deck 不生成自定义母版；
- **（Batch 3）动画时间轴**：`timelineRows` 分组/排序/开始时间/摘要、`timelineSummary`、
  `timelineElementLabel`；`reorderAnimation` 同组上移/下移、跨组与边界 no-op、order 重写为
  连续 0..n-1、`normalizeAnimationOrder` 幂等；`applyAnimationToElements` 批量应用
  （已有动画换类型保留时长/延迟、新动画追加、order 归一）、`clearAnimations` 单选/全部/
  no-op、`patchTimelineAnimation` 钳制；HTTP 整稿 PATCH 保存链路（revision +1、持久化顺序、
  409 不覆盖）；时间轴面板与编辑器 testid 装配；
- **（Batch 3）放映控制**：`resolvePresentationKey` 键盘矩阵（B/L/T/S/P/N/Esc/翻页/组合键/
  大小写）、控制状态切换与 `applyPresentationAction`、`PRESENTATION_SHORTCUT_HINT`；
  激光轨迹 `addLaserPoint`（归一化/钳制/上限）、`pruneLaserTrail`（TTL）、`laserTrailOpacity`；
  放映计时 `createPresentationTimer` / `togglePresentationTimer` / `presentationTimerText`
  （暂停冻结、继续累计）；跨窗口 `presentationSyncState` / `sanitizePresentationSync` 与
  `state` 消息 `presentation` 载荷（旧消息兼容）；presenter-view 黑屏/激光/计时/HUD/
  演讲者控制台/观众窗口 testid 与 CSS 静态装配；
- **（Batch 3）智能参考线 / 吸附**：`computeSnapGuides` 画布左/中/右、上/中/下，
  其它元素左/中/右、上边，阈值 6px 含边界与 6.1px 不吸附、多目标取最近、多参考线收集、
  已对齐返回位移 0、蓝/红颜色与 `elementId`、非法画布/空 others 容错；`hasSnap` /
  `guidesOfColor`；画布 `slide-guides` 渲染、参考线颜色 CSS、拖动过程 `save:false` 与
  `onInteractionEnd` 只保存一次的静态装配；
- **（Batch 3）模板库**：18 套模板 / 6 个分类、id 唯一、每套 6–10 页 / 版式合法 / 主题存在、
  图表/表格/形状/动画/切换/备注示例数量下限、摘要与 `groupTemplates` 分类分组（旧模板
  「其他」回退）、逐模板 `createDeck` 页数/主题/版式顺序、HTTP 模板目录 `{templates,categories}`
  与按模板新建、模板数据不进工具 spec、工具 spec 预算、文档锚点。
- **（Batch 4）PPTX 图表导入**：真实导出→导入往返覆盖 bar/line/pie/area/scatter/radar
  的数据 / 类型 / 标题 / 系列名与颜色；合成 `chartSpace` 的 combo（柱+线）识别、3D 降级警告、
  无 plotArea 返回 undefined；缺 rels / 缺 chart part / 损坏 XML / 无 r:id 的四种降级路径
  均生成占位矩形 + 中文 warning（不写坏 deck）；`parseChartXml` 标题/分类/系列解析；
- **（Batch 4）分节**：模型宽松规范化（≤50 节、未知页/重复归属丢弃、非法 id 重生成、
  按 deck 页序排序、旧档兼容）、`sectionsError` 严格校验矩阵（重叠/未知页/非法 id/空名/
  超长/上限）、服务层整稿 PATCH 保存（revision +1）与非法 400 `bad_sections` 不写库、
  删页清理归属/重排同步/复制重映射、HTML 分组（含「未分节」组）/ **（Batch 5）PPTX 分节
  真实写入 + 导入 `sectionLst` 忽略警告**；前端 `sectionGroups` / 新建 / 重命名 / 删除释放 /
  拖拽分配 / 节内上移下移 / 规范化；编辑器分组、折叠、拖拽 testid 装配；
- **（Batch 4）表格合并**：`normalizeTableMerges` 宽松丢弃（越界/重叠/1×1/垃圾）、
  `tableMergesError` 严格拒绝（负值/非整数/越界/重叠/1×1/上限）、`tableExportPlan` 锚点 +
  null 覆盖格、HTML `colspan/rowspan` + `data-merges`、PPTX 导出→导入 merges 还原、
  合成 `a:tbl`（rowSpan/vMerge/gridSpan/hMerge）导入、服务层新增/ PATCH 非法 400
  `bad_merges` 不写库、null 清除、HTTP 端点；前端 `tableRenderGrid` / 选区合并 / 取消合并 /
  行列增删同步 / `tableMergeSummary` / 编辑器框选与属性面板简化控件装配；
- **（Batch 4）讲义 / 备注页打印**：模式常量与默认值、`handoutGrid` 1/2/4/6 网格、
  `handoutPageMetrics`（缩放 / 备注预留 / 边界）、`planHandoutPages` 分页与纸张坐标、
  `notesPageMetrics` 缩略图 + 备注区、`printPlan` 三种模式统一计划（与旧
  `printPageMetrics` 对齐）、`printModeHint`；打印层三种版式 testid、打印 CSS
  2/4/6 网格与备注页版式、HTML 备注视图行为不回归；**（Batch 5）** 工具 spec 预算
  ≤17,600（实测 13,695）、`slides_export` 的 `includeAnimations` / `includeSections`
  参数与文档锚点。

