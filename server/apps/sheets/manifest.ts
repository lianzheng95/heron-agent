/**
 * 在线表格（对标飞书表格）— OfficeApp 注册入口。
 *
 * registry.ts 只从这个文件拿 `sheetsApp`：路由在 routes.ts、Agent 工具在
 * tools.ts、检索/统计在本文件底部。插件 `office_sheets` 里的 43 个工具就是
 * Agent 面向表格的完整 API，可被插件页单独开关与审计。
 */
import type { OfficeApp } from "../types.js";
import type { OfficeDb } from "../db.js";
import { registerSheetRoutes } from "./routes.js";
import { searchSheetItems, sheetStats } from "./service.js";
import { SHEET_TOOLS } from "./tools.js";

export const sheetsApp: OfficeApp = {
  id: "sheets",
  label: "在线表格",
  shortLabel: "表格",
  icon: "📊",
  description: "多工作表、公式引擎、格式化、图表、数据透视表与 Excel 兼容导入导出。",
  accent: "#00b96b",
  api: [
    "GET /api/office/sheets?trashed=&folder=&starred=&q=",
    "POST /api/office/sheets",
    "GET /api/office/sheets/:id?sheet=&range=",
    "PATCH /api/office/sheets/:id",
    "DELETE /api/office/sheets/:id?force=1",
    "POST /api/office/sheets/:id/restore",
    "POST /api/office/sheets/:id/duplicate",
    "GET /api/office/sheets/:id/sheets/:sheetId/range?range=A1:D20",
    "POST /api/office/sheets/:id/sheets/:sheetId/values",
    "POST /api/office/sheets/:id/sheets/:sheetId/formulas",
    "POST /api/office/sheets/:id/sheets/:sheetId/format",
    "POST /api/office/sheets/:id/sheets/:sheetId/rows",
    "POST /api/office/sheets/:id/sheets/:sheetId/cols",
    "POST /api/office/sheets/:id/sheets/:sheetId/merge",
    "POST /api/office/sheets/:id/sheets/:sheetId/sort",
    "POST /api/office/sheets/:id/sheets/:sheetId/clear",
    "GET /api/office/sheets/:id/sheets/:sheetId/conditional-formats",
    "POST /api/office/sheets/:id/sheets/:sheetId/conditional-formats",
    "POST /api/office/sheets/:id/sheets/:sheetId/conditional-formats/apply",
    "PATCH /api/office/sheets/:id/sheets/:sheetId/conditional-formats/:cfId",
    "DELETE /api/office/sheets/:id/sheets/:sheetId/conditional-formats/:cfId",
    "GET /api/office/sheets/:id/sheets/:sheetId/sparklines",
    "POST /api/office/sheets/:id/sheets/:sheetId/sparklines",
    "DELETE /api/office/sheets/:id/sheets/:sheetId/sparklines/:sparklineId",
    "GET /api/office/sheets/:id/sheets/:sheetId/filter-views",
    "POST /api/office/sheets/:id/sheets/:sheetId/filter-views",
    "PATCH /api/office/sheets/:id/sheets/:sheetId/filter-views/:viewId",
    "DELETE /api/office/sheets/:id/sheets/:sheetId/filter-views/:viewId",
    "POST /api/office/sheets/:id/sheets/:sheetId/filter-views/:viewId/apply",
    "POST /api/office/sheets/:id/sheets/:sheetId/filter-views/clear",
    "GET /api/office/sheets/:id/sheets/:sheetId/validations",
    "POST /api/office/sheets/:id/sheets/:sheetId/validations",
    "PATCH /api/office/sheets/:id/sheets/:sheetId/validations/:validationId",
    "DELETE /api/office/sheets/:id/sheets/:sheetId/validations/:validationId",
    "GET /api/office/sheets/:id/sheets/:sheetId/notes",
    "PUT /api/office/sheets/:id/sheets/:sheetId/notes/:ref",
    "DELETE /api/office/sheets/:id/sheets/:sheetId/notes/:ref",
    "GET /api/office/sheets/:id/sheets/:sheetId/images",
    "POST /api/office/sheets/:id/sheets/:sheetId/images/cells",
    "DELETE /api/office/sheets/:id/sheets/:sheetId/images/cells/:imageId",
    "POST /api/office/sheets/:id/sheets/:sheetId/images/floating",
    "PATCH /api/office/sheets/:id/sheets/:sheetId/images/floating/:imageId",
    "DELETE /api/office/sheets/:id/sheets/:sheetId/images/floating/:imageId",
    "POST /api/office/sheets/:id/sheets/:sheetId/transform",
    "POST /api/office/sheets/:id/tabs",
    "POST /api/office/sheets/:id/tabs/:sheetId/copy",
    "PATCH /api/office/sheets/:id/tabs/:sheetId",
    "DELETE /api/office/sheets/:id/tabs/:sheetId",
    "POST /api/office/sheets/:id/tabs/:sheetId/unlock",
    "GET /api/office/sheets/:id/tabs/:sheetId/protection",
    "POST /api/office/sheets/:id/charts",
    "PATCH /api/office/sheets/:id/charts/:chartId",
    "DELETE /api/office/sheets/:id/charts/:chartId",
    "GET /api/office/sheets/:id/pivot-tables",
    "POST /api/office/sheets/:id/pivot-tables",
    "PATCH /api/office/sheets/:id/pivot-tables/:pid",
    "DELETE /api/office/sheets/:id/pivot-tables/:pid",
    "GET /api/office/sheets/:id/pivot-tables/:pid/preview",
    "GET /api/office/sheets/:id/pivot-tables/:pid/export?format=csv",
    "GET /api/office/sheets/:id/find?q=&sheetId=",
    "POST /api/office/sheets/:id/replace",
    "GET /api/office/sheets/:id/versions",
    "POST /api/office/sheets/:id/versions",
    "GET /api/office/sheets/:id/versions/:versionId",
    "POST /api/office/sheets/:id/versions/:versionId/restore",
    "GET /api/office/sheets/:id/validate",
    "POST /api/office/sheets/:id/ai",
    "POST /api/office/sheets/:id/clean",
    "GET /api/office/sheets/:id/comments?tab=&ref=&unresolved=",
    "POST /api/office/sheets/:id/comments",
    "PATCH /api/office/sheets/:id/comments/:commentId",
    "DELETE /api/office/sheets/:id/comments/:commentId",
    "GET /api/office/sheets/:id/export?format=xlsx|csv|tsv|html|json",
    "POST /api/office/sheets/import",
  ],
  registerRoutes(router, context) {
    registerSheetRoutes(router, context);
  },
  plugin: {
    id: "office_sheets",
    name: "在线表格",
    description:
      "创建和编辑 Heron 在线表格：工作表（复制/隐藏）、单元格与公式（动态数组）、条件格式（数据条/色阶/图标集/排名/公式 + AI 建议一键应用）、迷你图、筛选（多列 AND/OR 条件叠加/筛选视图）、隐藏行列与分组、数据验证、单元格备注、单元格/区域评论线程（回复/解决）、行列/合并/排序、图表（条形/柱状/散点/雷达/组合/漏斗/仪表盘/树状 + 数据表/趋势线）、AI 助手（数据摘要/公式解释/公式生成/清洗建议/图表推荐/条件格式建议）与确定性清洗、表头筛选按钮、单元格图片与浮动图片、带密码的工作表保护、分列与删除重复项，支持 XLSX / CSV 导入导出。",
    icon: "📊",
    category: "capability",
    version: "1.10.0",
    value: "让 Agent 能直接读写、计算和导出用户的在线表格。",
    defaultEnabled: true,
    fields: [],
    tools: SHEET_TOOLS,
    chatHint:
      "可以创建、读取和批量修改在线表格，用公式（含 UNIQUE/SORT/FILTER/SEQUENCE 动态数组）计算，复制/隐藏工作表，设置数据条/色阶/图标集等条件格式（也可用 sheets_ai_format 批量应用 AI 建议）、迷你图、多列 AND/OR 筛选与筛选视图、隐藏行列与分组，给单元格/区域加评论线程并回复/解决，插入图片/图表并编辑，确定性清洗文本数据，设置带密码的工作表保护并解锁，做分列/去重与数据透视表汇总，并导出 Excel / CSV。",
    workerInstructions:
      "你可以使用 sheets_* 工具读写用户的 Heron 在线表格。先 sheets_get_workbook 或 sheets_read_range 读现状，再批量写入；单元格用 A1 / A1:D20 定位，公式以 = 开头（支持 SUM、IF、VLOOKUP 等常用函数，以及 UNIQUE/SORT/FILTER/SEQUENCE 动态数组公式，结果会自动 spill 到相邻单元格）。条件格式用 sheets_conditional_format（type 支持 cellIs/textContains/duplicate/dataBar/colorScale/iconSet/rank/custom），批量应用条件格式建议用 sheets_ai_format（≤10 条，带 expectedRevision），迷你图用 sheets_sparkline，命名筛选视图（支持 conditions 多列 AND/OR 条件）用 sheets_filter_view，表头筛选用 PATCH tabs 的 autoFilter + filter（filter.conditions 支持多列叠加），隐藏行列/分组/隐藏工作表用 sheets_update_sheet，复制工作表用 sheets_sheet_copy，数据验证/下拉列表用 sheets_set_validation，批注用 sheets_cell_note，单元格/区域评论线程用 sheets_comment（action: list/create/reply/resolve/delete），图表用 sheets_add_chart / sheets_update_chart，图片用 sheets_image，确定性清洗文本用 sheets_clean（不调用模型），带密码的保护用 sheets_protect（写前 action=unlock 解锁），分列/去重用 sheets_transform，多维汇总用 sheets_pivot_table。改动数据前避免覆盖用户已有内容；用户要文件时用 sheets_export 或 sheets_pivot_table 的 export。",
  },
  search(db: OfficeDb, query: string, limit: number) {
    return searchSheetItems(db, query, limit);
  },
  stats(db: OfficeDb) {
    return sheetStats(db);
  },
};
