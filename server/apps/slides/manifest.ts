/**
 * 在线演示（对标飞书演示）——应用装配入口。
 *
 * 这是 `server/apps/registry.ts` 唯一消费的导出：一个完整的 `OfficeApp`，
 * 包含 HTTP 路由、Agent 插件（27 个 slides_* 工具）、跨应用搜索与套件统计。
 * 具体实现拆分在：
 *
 *   model.ts    内容模型 / 规范化 / 纯文本提取
 *   layouts.ts  版式引擎 + 六套主题 + 元素自动排布
 *   templates.ts 内置演示模板
 *   service.ts  SQLite 读写、事务、幻灯片/元素操作、PPTX 导入落库
 *   routes.ts   `/api/office/slides/*` HTTP 接口
 *   tools.ts    Agent 工具
 *   export.ts   PPTX / HTML 导出
 *   print.ts    打印主题枚举与校验（Batch 16；与前端打印参数同一套规则）
 *   import.ts   最小 ZIP 读取器 + PPTX 导入（Batch 7 起含切换 / 动画 / 分节还原）
 */
import type express from "express";
import type { OfficeApp, OfficeRouteContext } from "../types.js";
import { registerSlidesRoutes } from "./routes.js";
import { SLIDES_TOOLS } from "./tools.js";
import { deckStats, searchDecks } from "./service.js";
import { LAYOUT_LABELS } from "./layouts.js";
import { templateSummaries } from "./templates.js";

export const SLIDES_API: string[] = [
  "GET /api/office/slides?trashed=&folder=&starred=",
  "POST /api/office/slides（title/folderId/theme/template/slides/size）",
  "GET /api/office/slides/themes（themes/layouts/transitions/sizes）",
  "GET /api/office/slides/templates",
  "GET /api/office/slides/:id",
  "PATCH /api/office/slides/:id（meta/theme/size/deck；deck 可带 showSlideNumbers / slideNumberStart / autoPlay）",
  "PATCH /api/office/slides/:id/layouts/:layoutId（母版：background/titleStyle/bodyStyle/accentColor/placeholders/footerText，null 清除；layoutId 可为内置版式或 custom:<slug>，自定义版式支持 name 重命名）",
  "POST /api/office/slides/:id/layouts（创建自定义版式 {key?,name,base}：从 base 克隆样式/占位符，≤20 个）",
  "DELETE /api/office/slides/:id/layouts/:layoutId（内置版式 = 重置母版样式；custom:<slug> = 删除自定义版式，使用页回退 base）",
  "DELETE /api/office/slides/:id?force=",
  "POST /api/office/slides/:id/trash",
  "POST /api/office/slides/:id/restore",
  "POST /api/office/slides/:id/duplicate",
  "POST /api/office/slides/:id/slides",
  "PATCH /api/office/slides/:id/slides/:sid",
  "DELETE /api/office/slides/:id/slides/:sid",
  "POST /api/office/slides/:id/slides/reorder",
  "POST /api/office/slides/:id/slides/:sid/duplicate",
  "POST /api/office/slides/:id/slides/:sid/elements",
  "PATCH /api/office/slides/:id/slides/:sid/elements/:eid（几何/文本/样式/link/locked，锁定元素只允许改 locked）",
  "DELETE /api/office/slides/:id/slides/:sid/elements/:eid（锁定元素 403 element_locked）",
  "POST /api/office/slides/:id/slides/:sid/elements/:eid/animation（{animation:{type,direction,durationMs,delayMs,order,startMode}} 或直接动画对象）",
  "DELETE /api/office/slides/:id/slides/:sid/elements/:eid/animation（清除动画）",
  "POST /api/office/slides/:id/slides/:sid/elements/group",
  "POST /api/office/slides/:id/slides/:sid/elements/ungroup",
  "POST /api/office/slides/:id/replace-text",
  "GET /api/office/slides/:id/comments?slideId=&resolved=（评论线程，按页序/时间，根评论带 replies，含图片附件 attachments）",
  "POST /api/office/slides/:id/comments（{slideId,elementId?,body,parentId?,attachments?}，parentId 为回复；附件 ≤4 张 / 单张 ≤5MB）",
  "PATCH /api/office/slides/:id/comments/:commentId（{resolved:true|false}，仅根评论）",
  "DELETE /api/office/slides/:id/comments/:commentId（删根评论级联删除回复）",
  "POST /api/office/slides/:id/ai（{action:outline|notes|designTips|summary,topic?,pages?,maxPages?,slideId?,instruction?}，只读不推进 revision）",
  "GET /api/office/slides/:id/export?format=pptx|html&animations=0&sections=0&includeHidden=0|1&printTheme=color|gray|dark（HTML 打印主题；非法回退 color，响应头 x-office-print-theme）",
  "POST /api/office/slides/import（JSON {pptxBase64,title?} 或 application/octet-stream 二进制；返回 stats：slides/transitions/animations/sections）",
];

export const slidesApp: OfficeApp = {
  id: "slides",
  label: "在线演示",
  shortLabel: "演示",
  icon: "🖼️",
  description: "像飞书演示一样做 PPT：16:9 / 4:3 / 16:10 / 自定义画布、八种内置版式 + 自定义版式（从内置版式克隆）、母版布局编辑、六套主题、元素拖拽缩放旋转、元素组合、进入/强调/退出动画、自动放映（可调停留秒数/循环）、幻灯片编号（起始页码可自定义、页脚 {page} 变量）、演讲者视图（计时重置 / 备注字号 / 备注滚动同步 / 可折叠）、放映与演讲者视图无障碍（焦点陷阱 / aria-live 播报 / 快捷键总览）、AI 演示助手（大纲/演讲备注/设计建议/整稿摘要）、图片裁剪与蒙版、幻灯片/元素评论线程与评论图片附件、元素锁定（仅编辑保护，放映/导出不受影响）、录像摄像头画中画、PPTX 导入（还原切换/动画/分节）、讲义打印（备注页字号可调 + 打印主题 彩色/灰度/深色）与 PPTX 导出。",
  accent: "#f5733a",
  api: SLIDES_API,

  registerRoutes(router: express.Router, context: OfficeRouteContext): void {
    registerSlidesRoutes(router, context);
  },

  search(db, query, limit) {
    return searchDecks(db, query, limit);
  },

  stats(db) {
    return deckStats(db);
  },

  plugin: {
    id: "office_slides",
    name: "在线演示",
    description:
      "创建和编辑 Heron 在线演示文稿：16:9 / 4:3 / 16:10 / 自定义画布、8 种内置版式 + 自定义版式（从内置版式克隆并独立编辑样式/占位符）、6 套主题、文本/形状/图片（裁剪/蒙版）/表格/图表元素、元素组合、进入/强调/退出动画、演讲者备注与演讲者视图（计时重置、备注字号/折叠、打印备注页字号）、页面切换（fade/slide/zoom/push/wipe/cover）与放映（自动放映可调停留秒数/循环）、幻灯片编号（起始页码可自定义、页脚 {page} 变量）、AI 演示助手（大纲/演讲备注/设计建议/整稿摘要）、幻灯片/元素评论线程（发表/回复/解决/删除，独立表不占 revision）、屏幕录制（纯前端 WebM，可选摄像头画中画），PPTX 导入（还原切换/动画/分节）、讲义打印与写入动画/切换/分节的 PPTX / HTML 导出。",
    icon: "🖼️",
    category: "capability",
    version: "1.10.0",
    defaultEnabled: true,
    value: "让 Agent 直接帮你做出一份可放映、可编辑、可导出的演示文稿。",
    fields: [],
    tools: SLIDES_TOOLS,
    chatHint: "可以新建演示文稿、按模板生成多页内容、逐页增删图文元素、编辑母版布局、组合元素、给元素设置进入/强调/退出动画、按页/元素发表与解决评论、切换主题与画布比例、导入现成 PPTX（还原切换/动画/分节），并导出写入动画/切换/分节的 PPTX 或 HTML；自动放映（停留秒数/循环）与幻灯片编号（含页脚 {page} 变量）是 deck 级设置，在编辑器里配置后放映/导出生效；演示 AI 助手与录屏是编辑器里的前端能力，不经过 Agent。",
    workerInstructions:
      "你可以使用 slides_* 工具读写用户的 Heron 在线演示（画布默认 16:9 960×540，也支持 4:3 960×720、16:10 960×600 与自定义尺寸；元素坐标单位为画布像素）。" +
      "修改已有内容前先用 slides_get_deck 读取 slideId / elementId，避免误改；用户给出现成 PPTX 的 base64 时可用 slides_import_pptx 导入为可编辑演示（还原切换/动画/分节，返回 stats 与 warnings 说明图表等跳过项）；" +
      "新建演示可直接用内置模板（18 套，覆盖商务 / 科技 / 教育 / 创意 / 极简 / 数据汇报六类：project-report、annual-report、sales-proposal、product-launch、tech-roadmap、ai-product、system-architecture、training、course-lecture、exam-review、team-intro、brand-story、event-plan、minimal-report、minimal-pitch、quarterly-review、growth-review、kpi-dashboard），" +
      `可用版式：${Object.values(LAYOUT_LABELS).join(" / ")}；多选元素可用 slides_group_elements 组合、slides_ungroup_elements 取消组合；` +
      "幻灯片动画用 slides_set_animation（进入 fade/slideIn/zoomIn/flyIn、强调 pulse/grow/turn/color、退出 exitFade/exitSlide/exitZoom，按「进入→强调→退出」播放，传 null 清除；组合只作用于组本身）；" +
      "版式母版（背景/标题/正文样式/强调色）用 slides_update_layout 设置（footerText 支持 {page} 页码变量）；自定义版式用 slides_manage_layout（action=list/create/delete，create 从内置 base 克隆样式/占位符，最多 20 个；key 形如 custom:<slug>），删除后使用它的页面回退 base 版式；slides_update_layout 的 layoutId 也接受 custom:<slug>（只能改 titleStyle/bodyStyle/placeholders/footerText，背景与强调色跟随 base）；" +
      "自动放映（默认开启 / 每页停留秒数 / 循环或仅播一次）与幻灯片编号（显示开关 / 起始页码）是 deck 级设置，由编辑器「放映与页码」面板走整稿 PATCH 维护，slides_get_deck 会输出摘要，放映时 HUD 的临时调整不写库；" +
      "评论用 slides_comment（action=list/create/reply/resolve/delete，按页/元素定位；回复只能挂在根评论下，解决状态属于整个线程，评论不推进演示 revision；create/reply 可带最多 4 张图片附件 attachments，单张 ≤5MB，先用「🖼 图片」上传或传 data URL）；" +
      "元素可用 slides_update_element 的 locked 参数（或 patch.locked）锁定 / 解锁：锁定后画布上不可拖动/缩放/旋转/删除，但放映与导出不受影响、内容仍可读取；" +
      "导出用 slides_export（pptx 或 html）：PPTX 会把页面切换写成 <p:transition>、元素动画写成 <p:timing> 时间树、幻灯片分节写成 p14:sectionLst（includeAnimations/includeSections 可关闭），导出的 HTML 会真实播放切换与元素动画；演示 AI 助手（生成大纲/演讲备注/设计建议/整稿摘要）与录屏（可选摄像头画中画）是编辑器里的纯前端功能，不经过工具，需要时提示用户在编辑器顶栏「✨ AI」「⏺ 录制」使用。写操作返回 slideId / elementId / 页数，需要时转述给用户。" +
      "所有读工具都会返回「版本 N」：写工具可带可选 expectedRevision=N（先 slides_get_deck 读取）做乐观并发保护，若内容已被别的窗口/Agent 更新会返回中文冲突提示与当前版本，先重新读取再重试，避免整份覆盖丢数据。",
  },
};

// 让模板摘要可以被能力目录/其他模块复用（也避免 tree-shaking 掉模板模块的初始化）。
export const SLIDES_TEMPLATE_SUMMARIES = templateSummaries();
