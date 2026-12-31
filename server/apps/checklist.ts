import {parseCellRef,type WorkbookContent} from "./sheets/model.js";

export type ChecklistNote={sheet:number;line:number;priority:string};

// A missing literal label is a review cue, not proof of a contradiction.
// The scope may be defined in prose, by a mapping, or in another format.
export function checklistNote(book:WorkbookContent,markdown:string,safe:(text:string)=>boolean):ChecklistNote|undefined{
  if(markdown.length>100000||!/清单/.test(markdown)||!/\bP[0-3]\b/i.test(markdown))return;
  const tabs=book.sheets.filter(t=>/检查清单|核对清单|验收清单|检查表/.test(t.name));
  if(tabs.length!==1)return;
  const tab=tabs[0],sheet=book.sheets.indexOf(tab)+1;
  const cells=Object.entries(tab.cells).filter(([,cell])=>cell.input!=null&&cell.input!=="");
  if(cells.length>10000||!safe(tab.name))return;
  const headers=cells.filter(([key,c])=>parseCellRef(key)?.row===0&&/^(?:检查项|检查项目|核对项|验收项)$/.test(String(c.input)));
  if(headers.length!==1)return;
  const col=parseCellRef(headers[0][0])!.col;
  if(!cells.some(([key])=>{const pos=parseCellRef(key);return pos&&pos.row>0&&pos.col===col}))return;
  const labels=new Set<string>();
  for(const [,c] of cells){
    if(typeof c.input!=="string")continue;
    if(c.input.trimStart().startsWith("=")||!safe(c.input))return;
    for(const m of c.input.matchAll(/\bP\s*([0-3])\b/gi))labels.add("P"+m[1]);
  }
  for(const [index,line] of markdown.split("\n").entries()){
    if(line.length>1500||/假设|示例|尚未定义|不要求|不采用|不适用|无需|待定义|如有/.test(line)||!safe(line))continue;
    const m=/(?:检查|核对|验收)(?:清单|表)(?:中|内|的|上|里|全部|所有|[ *「」]){0,8}\b(P[0-3])\b[ *「」]*(?:项|检查项)(?:全部|均|必须|都|需|应|[ *]){0,8}通过/i.exec(line);
    if(m&&!labels.has(m[1].toUpperCase()))return {sheet,line:index+1,priority:m[1].toUpperCase()};
  }
}
