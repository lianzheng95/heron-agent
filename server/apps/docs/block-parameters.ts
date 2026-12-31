import { isDeepStrictEqual } from "node:util";
import { BLOCK_TYPES } from "./model.js";

// Execution and native registration always use the complete schema.
const SPAN_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    text: { type: "string" },
    bold: { type: "boolean" },
    italic: { type: "boolean" },
    underline: { type: "boolean" },
    strike: { type: "boolean" },
    code: { type: "boolean" },
    highlight: { type: "boolean" },
    link: { type: "string" },
    equation: { type: "string" },
    mention: { type: "object" },
    footnote: { type: "object", description: "脚注：{id,text}" },
    reminder: { type: "object", description: "提醒：{at,text,done}" },
  },
};

const BLOCK_SCHEMA = {
  type: "object",
  description: "文档块",
  required: ["type"],
  properties: {
    type: { type: "string", enum: [...BLOCK_TYPES] },
    spans: { type: "array", items: SPAN_SCHEMA },
    level: { type: "number", description: "标题层级 1-6（仅 heading）" },
    checked: { type: "boolean" },
    text: { type: "string" },
    language: { type: "string" },
    src: { type: "string" },
    url: { type: "string" },
    name: { type: "string" },
    mime: { type: "string" },
    size: { type: "number" },
    kind: { type: "string", enum: ["video", "web"] },
    latex: { type: "string" },
    caption: { type: "string" },
    align: { type: "string", enum: ["left", "center", "right"] },
    width: { type: "number" },
    crop: { type: "object" },
    mask: { type: "string", enum: ["rect", "rounded", "circle"] },
    rows: { type: "array", items: { type: "array", items: { type: "string" } } },
    merges: { type: "array", items: { type: "string" } },
    headerColumn: { type: "boolean" },
    colWidths: { type: "array", items: { type: "number" } },
    cellStyles: { type: "object" },
    widthRatios: { type: "array", items: { type: "number" } },
    /** Batch 9：子页面列表块的显示层级 / 空态隐藏（仅 subpage_list 块有效）。 */
    showDepth: { type: "number", description: "子页面显示层级：1 或 2" },
    hideEmpty: { type: "boolean", description: "没有子页面时隐藏列表块" },
    /** Batch 10：目录块的显示设置（仅 table_of_contents 块有效）。 */
    levels: { type: "array", items: { type: "number" }, description: "目录层级：1-6 子集" },
    hiddenHeadings: { type: "array", items: { type: "string" }, description: "按标题文本隐藏目录项" },
    showPageNumbers: { type: "boolean", description: "目录显示页码（HTML/打印）" },
    style: {
      type: "string",
      enum: ["bullet", "numbered", "plain", "default", "note", "warning", "tip"],
      description: "目录 / 引用容器样式",
    },
    children: {
      type: "array",
      items: { type: "object" },
      description: "子块（折叠块 / 引用容器：段落/列表/待办/代码）",
    },
    columns: { type: "array" },
  },
};

export const BLOCK_ARRAY_PARAM = { type: "array", items: BLOCK_SCHEMA };

const writers=new Set(["docs_create","docs_replace_content","docs_append_blocks","docs_insert_blocks"]);

type Definition={name:string;description:string;parameters:object};
type Properties={properties?:Record<string,unknown>};

// Only share top-level block field help. All constraints and nested hints
// (including the footnote and reminder shapes) stay on every definition.
const fields = Object.fromEntries(Object.entries(BLOCK_SCHEMA.properties).map(([name, field]) => {
  if (!("description" in field)) return [name, field];
  const { description: _help, ...schema } = field;
  return [name, schema];
}));

// Never look up tools from another grant or session. The complete help must
// be visible in this request and no JSON Schema references are needed.
export function modelToolDefinitions(model:{provider:string;api:string},tools:readonly Definition[]):Definition[]{
  const definitions=tools.map(({name,description,parameters})=>({name,description,parameters}));
  if(model.provider!=="deepseek"||model.api!=="openai-completions")return definitions;
  const shared=definitions.filter(t=>writers.has(t.name)&&
    isDeepStrictEqual((t.parameters as Properties).properties?.blocks,BLOCK_ARRAY_PARAM));
  if(shared.length<2||new Set(definitions.map(t=>t.name)).size!==definitions.length)return definitions;

  const [full,...rest]=shared;
  for(const tool of rest){
    const spec=tool.parameters as Properties;
    const blocks={...BLOCK_ARRAY_PARAM,items:{
      ...BLOCK_SCHEMA,
      description:"文档块，字段说明见 "+full.name+".blocks，无需调用。",
      properties:fields,
    }};
    tool.parameters={...spec,properties:{...spec.properties,blocks}};
  }
  return definitions;
}
