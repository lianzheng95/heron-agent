/**
 * 在线表格前端入口。
 *
 * 套件外壳（OfficeWorkspace）只依赖本模块导出的两个组件：
 *   - `OfficeHome`   : 表格列表 / 模板 / 云空间视图；
 *   - `OfficeEditor` : 单个工作簿的完整编辑器。
 * 样式集中在 sheets.css，复用 office.css 与全局设计 token（自动适配浅/深色）。
 */
import "./sheets.css";

export { OfficeHome } from "./Home";
export { OfficeEditor } from "./Editor";
