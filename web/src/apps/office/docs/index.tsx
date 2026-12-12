/**
 * 在线文档 frontend surface：套件外壳 lazy 加载这里导出的具名组件
 * （OfficeHome / OfficeEditor），样式统一在 docs.css。
 *
 * Batch 2：KaTeX 官方样式表（`katex/dist/katex.min.css`）在文档应用入口引入，
 * 由 Vite 打包字体与样式（公式渲染见 katex.ts）；这样其它 office 应用不会
 * 因为 KaTeX 增大自己的 chunk，但打开在线文档时会加载 KaTeX 字体与 CSS。
 */
import "katex/dist/katex.min.css";
import "./docs.css";

export { OfficeHome } from "./Home";
export { OfficeEditor } from "./Editor";
