import {parseFormula,translateFormulaRelative,type AstNode} from "./formula.js";
import {compareLiteral,decimalText,filterFor,isoDay,type Literal} from "./evidence-criteria.js";
import {cellKey,parseCellRef} from "./model.js";
import {decodeXmlText,readAttrs,type XlsxZip,readWorkbookSheetParts} from "./xlsx-zip.js";

// Only Heron's *generated* XLSX files reach this reader. It does not open
// links, resolve external names, or execute macros. Cache values are targets
// for comparison, never inputs to the calculation of another formula.
type Scalar=Literal;
type Cell={key:string;row:number;col:number;value?:number;text?:string;formula?:string};
type Tab={name:string;cells:Map<string,Cell>;formulas:number;conditionalRules:number;visible:boolean;fallback:string[];complete:boolean};
type Block=[area:string,formula:string,cache:number[]];
type Inputs=[area:string,values:number[]];
type Summary={
  name:string;formulas:number;refs:string[];partial:boolean;conditionalRules:number;
  checked?:number;mismatches?:number;differences?:[cell:string,stored:number,computed:number][];
  textChecked?:number;invalidText?:string[];
  blocks?:Block[];inputs?:Inputs[];
};
const maxCells=25000;
const maxDetails=3900;
const numeric=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function sharedText(xml:string|undefined){
  const strings:(string|undefined)[]=[];
  if(!xml||xml.length>8_000_000)return strings;
  for(const m of xml.matchAll(/<si\b[^>]*?\/>|<si\b[^>]*>([\s\S]*?)<\/si>/g)){
    if(strings.length>=maxCells)break;
    const t=m[1]&&/^<t(?:\s[^>]*)?>([^<>]{0,512})<\/t>$/.exec(m[1])?.[1];
    strings.push(t===undefined?undefined:decodeXmlText(t));
  }
  return strings;
}
function tabFromXml(xml:string,name:string,visible:boolean,remaining:{cells:number},strings:(string|undefined)[]):Tab{
  const cells=new Map<string,Cell>();
  const tab:Tab={name,visible,formulas:0,cells,fallback:[],complete:xml.includes("</sheetData>"),conditionalRules:Array.from(xml.matchAll(/<cfRule(?:\s|>)/g)).length};
  for(const match of xml.matchAll(/<c\b([^>]*)(?<!\/)>([\s\S]*?)<\/c>/g)){
    const body=match[2],isFormula=/<f(?:\s|>|\/)/.test(body);
    if(isFormula){
      tab.formulas++;
      const address=/\br="([A-Z]{1,3}\d+)"/.exec(match[1])?.[1];
      if(address&&tab.fallback.length<80)tab.fallback.push(address);
    }
    if(remaining.cells<=0){tab.complete=false;continue;}
    const {r,t}=readAttrs(match[1]);
    const ref=r&&parseCellRef(r);
    if(!ref||cellKey(ref.row,ref.col)!==r){tab.complete=false;continue;}
    if(cells.has(r))throw Error("duplicate cell address");
    const raw=(!t||t==="n")?/<v>([^<>]{1,56})<\/v>/.exec(body)?.[1]:undefined;
    const value=raw&&numeric.test(raw)&&Number.isFinite(Number(raw))?Number(raw):undefined;
    const stored=t==="s"||t==="str"?/<v>([^<>]{1,512})<\/v>/.exec(body)?.[1]:undefined;
    const text=stored===undefined?undefined:t==="str"?decodeXmlText(stored):/^\d+$/.test(stored)?strings[Number(stored)]:undefined;
    // Keep an opaque cell in the map for an unsupported value. Only an
    // absent coordinate in a fully scanned sheet can be treated as blank.
    // Shared, array and unrecognized formulas still count as positions.
    // A missing expression must never turn a cached result into a constant.
    const expr=isFormula?/<f>([^<>]{1,512})<\/f>/.exec(body)?.[1]:undefined;
    cells.set(r,{key:r,row:ref.row,col:ref.col,value,text,formula:isFormula?decodeXmlText(expr??""):undefined});
    remaining.cells--;
  }
  return tab;
}

// Each rectangle consists exclusively of present cells. When encoding
// formulas, verify every translated expression against literal XML text.
function rectangles(cells:Cell[],copy=false) {
  const pending=new Map(cells.map(c=>[c.key,c]));
  const blocks:{area:string;members:Cell[]}[]=[];
  for(const first of cells){
    if(!pending.has(first.key))continue;
    function fits(row:number,col:number){
      const target=pending.get(cellKey(row,col));
      return target&&(!copy||translateFormulaRelative("="+first.formula,row-first.row,col-first.col)==="="+target.formula);
    }
    let right=first.col;
    while(fits(first.row,right+1))right++;
    const members:Cell[]=[];
    for(let row=first.row;;row++){
      let col=first.col;
      while(col<=right&&fits(row,col))col++;
      if(col<=right)break;
      for(col=first.col;col<=right;col++){
        const id=cellKey(row,col);
        members.push(pending.get(id)!);pending.delete(id);
      }
    }
    blocks.push({area:first.key+(members.length===1?"":":"+members.at(-1)!.key),members});
  }
  return blocks;
}

function order(a:Cell,b:Cell){return a.row-b.row||a.col-b.col;}

// Share the syntax parser with Sheets, but perform the calculation here
// without the workbook evaluator or its cached results. Fail closed on
// ambiguous blanks, unsupported functions, excessive work, or cycles. Shared strings
// are used for exact comparisons only and never copied to the report.
function checker(tabs:Tab[]){
  const byName=new Map(tabs.map(t=>[t.name,t]));
  const memo=new Map<Cell,Scalar|undefined>();
  const referenced=new Set<Cell>();
  let budget=350000;
  function cell(tab:Tab|undefined,row:number,col:number,depth:number):Scalar|undefined{
    if(!tab?.visible||depth>80||--budget<0||row<0||col<0||row>=1048576||col>=16384)return;
    const c=tab.cells.get(cellKey(row,col));
    if(!c)return tab.complete?null:undefined;
    if(c.formula===undefined){referenced.add(c);return c.value??c.text;}
    if(memo.has(c))return memo.get(c);
    memo.set(c,undefined);
    if(!c.formula)return;
    const parsed=parseFormula(c.formula);
    if(!parsed.ok)return;
    const v=scalar(tab,parsed.ast,depth+1);
    if(v===undefined||v===null||(typeof v==="number"&&!Number.isFinite(v)))return;
    memo.set(c,v);
    return v;
  }
  function values(tab:Tab,node:AstNode,depth:number){
    if(node.kind!=="range"||node.wholeColumn)return;
    const source=node.sheet===undefined?tab:byName.get(node.sheet);
    const rows=node.endRow-node.startRow+1,cols=node.endCol-node.startCol+1;
    if(rows<1||cols<1||rows*cols>maxCells||rows*cols>budget)return;
    const data:Scalar[]=[];
    for(let i=node.startRow;i<=node.endRow;i++){
      for(let j=node.startCol;j<=node.endCol;j++){
        const n=cell(source,i,j,depth+1);
        if(n===undefined)return;
        data.push(n);
      }
    }
    return {rows,cols,data};
  }
  function range(tab:Tab,node:AstNode,depth:number,allowBlank=false){
    const v=values(tab,node,depth);
    if(v&&v.data.every(n=>(allowBlank&&n===null)||typeof n==="number"))
      return {rows:v.rows,cols:v.cols,numbers:v.data.map(n=>typeof n==="number"?n:0)};
  }
  function condition(tab:Tab,node:AstNode,depth:number):boolean|undefined{
    if(depth>80||--budget<0)return;
    if(node.kind==="binary"){
      const x=scalar(tab,node.left,depth+1),y=scalar(tab,node.right,depth+1);
      if(x===undefined||y===undefined)return;
      return compareLiteral(x,y,node.op);
    }
    if(node.kind==="call"&&(node.name==="OR"||node.name==="AND")&&node.args.length){
      const flags=node.args.map(arg=>condition(tab,arg,depth+1));
      if(flags.includes(undefined))return;
      return node.name==="OR"?flags.some(Boolean):flags.every(Boolean);
    }
  }
  function scalar(tab:Tab,node:AstNode,depth:number):Scalar|undefined{
    if(depth>80||--budget<0)return;
    if(node.kind==="ref")return cell(node.sheet===undefined?tab:byName.get(node.sheet),node.row,node.col,depth+1);
    if(node.kind==="string")return node.value;
    if(node.kind==="binary"&&node.op==="&"){
      const x=scalar(tab,node.left,depth+1),y=scalar(tab,node.right,depth+1);
      if((typeof x!=="string"&&!Number.isSafeInteger(x))||(typeof y!=="string"&&!Number.isSafeInteger(y)))return;
      const text=String(x)+String(y);
      return text.length<=512?text:undefined;
    }
    if(node.kind==="call"){
      const [a,b,c]=node.args;
      if(node.name==="TEXT"&&node.args.length===2)
        return decimalText(scalar(tab,a,depth+1),scalar(tab,b,depth+1));
      if(node.name==="DATEVALUE"&&node.args.length===1)return isoDay(scalar(tab,a,depth+1));
      if(node.name==="IFERROR"&&node.args.length===2){
        const first=scalar(tab,a,depth+1);
        if(first!==undefined)return first;
        // Unknown expressions are not errors. Only accept a fallback for
        // text-date subtraction when both interpretations agree exactly.
        if(a.kind!=="binary"||a.op!=="-")return;
        const start=isoDay(scalar(tab,a.right,depth+1)),end=isoDay(scalar(tab,a.left,depth+1));
        if(start===undefined||end===undefined)return;
        const alternative=scalar(tab,b,depth+1);
        return alternative===end-start?alternative:undefined;
      }
      if(node.name==="LEFT"&&node.args.length===2&&b.kind==="number"&&Number.isInteger(b.value)&&b.value>=0){
        const text=scalar(tab,a,depth+1);
        if(typeof text==="string"&&!/[\uD800-\uDFFF]/.test(text))return text.slice(0,b.value);
        return;
      }
      if(node.name==="IF"&&node.args.length===3){
        const match=condition(tab,a,depth+1);
        if(match===undefined)return;
        return scalar(tab,match?b:c,depth+1);
      }
    }
    return calc(tab,node,depth);
  }
  function calc(tab:Tab,node:AstNode,depth:number):number|undefined{
    if(depth>80||--budget<0)return;
    const val=(n:AstNode)=>{
      const v=scalar(tab,n,depth+1);
      return typeof v==="number"&&Number.isFinite(v)?v:undefined;
    };
    switch(node.kind){
      case "number":return node.value;
      case "unary":{
        const n=val(node.operand);
        return n===undefined?undefined:node.op==="-"?-n:n;
      }
      case "binary":{
        const a=val(node.left),b=val(node.right);
        if(a===undefined||b===undefined)return;
        if(node.op==="+")return a+b;
        if(node.op==="-")return a-b;
        if(node.op==="*")return a*b;
        if(node.op==="/"&&b!==0)return a/b;
        return;
      }
      case "call":{
        const [a,b,c]=node.args;
        if(node.name==="SUMIF"&&(node.args.length===2||node.args.length===3)){
          return calc(tab,{kind:"call",name:"SUMIFS",args:[c??a,a,b]},depth+1);
        }
        if(["SUMIFS","AVERAGEIFS","COUNTIFS","COUNTIF"].includes(node.name)){
          const counting=node.name.startsWith("COUNT");
          if(node.args.length<(counting?2:3))return;
          const target=counting?undefined:range(tab,a,depth,node.name==="SUMIFS");
          if(!counting&&!target)return;
          const offset=counting?0:1;
          if(node.args.length<=offset||(node.args.length-offset)%2!==0||
            (node.name==="COUNTIF"&&node.args.length!==2))return;
          let mask:boolean[]|undefined;
          let shape=target?[target.rows,target.cols]:undefined;
          for(let i=offset;i<node.args.length;i+=2){
            const field=values(tab,node.args[i],depth),criterion=scalar(tab,node.args[i+1],depth+1);
            if(!field||criterion===undefined)return;
            shape??=[field.rows,field.cols];
            if(field.rows!==shape[0]||field.cols!==shape[1])return;
            const matches=filterFor(criterion);
            if(!matches)return;
            mask??=Array<boolean>(field.data.length).fill(true);
            for(const [j,v] of field.data.entries()){
              const keep=matches(v);
              if(keep===undefined)return;
              if(!keep)mask[j]=false;
            }
          }
          if(!mask)return;
          const count=mask.filter(Boolean).length;
          if(!target)return count;
          const total=mask.reduce((s,yes,i)=>s+(yes?target.numbers[i]:0),0);
          return node.name==="SUMIFS"?total:count?total/count:undefined;
        }
        if(node.args.length===1&&["COUNT","COUNTA","COUNTBLANK","SUM","MIN","MAX","MEDIAN","AVERAGE"].includes(node.name)){
          const data=values(tab,a,depth)?.data;
          if(!data)return;
          if(node.name==="COUNTA")return data.filter(x=>x!==null).length;
          if(node.name==="COUNTBLANK")return data.filter(x=>x===null||x==="").length;
          const numbers=data.filter((x):x is number=>typeof x==="number");
          if(node.name==="COUNT")return numbers.length;
          if(!numbers.length)return;
          if(node.name==="MIN")return Math.min(...numbers);
          if(node.name==="MAX")return Math.max(...numbers);
          if(node.name==="MEDIAN"){
            const sorted=numbers.sort((x,y)=>x-y),mid=Math.floor(sorted.length/2);
            return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
          }
          const sum=numbers.reduce((s,n)=>s+n,0);
          return node.name==="SUM"?sum:sum/numbers.length;
        }
        if(node.name==="SUMPRODUCT"&&node.args.length===2){
          const x=range(tab,a,depth),y=range(tab,b,depth);
          if(!x||!y||x.rows!==y.rows||x.cols!==y.cols)return;
          return x.numbers.reduce((s,n,i)=>s+n*y.numbers[i],0);
        }
        if((node.name==="RANK"||node.name==="RANK.EQ")&&(node.args.length===2||node.args.length===3)){
          const x=val(a),values=range(tab,b,depth)?.numbers,mode=c?val(c):0;
          if(x===undefined||!values?.includes(x)||(mode!==0&&mode!==1))return;
          return 1+values.filter(n=>mode===1?n<x:n>x).length;
        }
        if(node.name==="ROUND"&&node.args.length===2){
          const x=val(a),digits=val(b);
          if(x===undefined||digits===undefined||!Number.isInteger(digits)||Math.abs(digits)>10)return;
          const scale=10**digits,n=Math.abs(x)*scale;
          if(n>1e12||!Number.isFinite(n))return;
          return Math.sign(x)*Math.round(n+Number.EPSILON*n)/scale;
        }
      }
    }
  }
  return {cell,referenced};
}
export function workbookFacts(zip:XlsxZip){
  const limit={cells:maxCells};
  const strings=sharedText(zip.text("xl/sharedStrings.xml"));
  const tabs=readWorkbookSheetParts(zip).map(({name,part,state})=>{
    const xml=zip.text(part);
    if(!xml)throw Error("missing worksheet part");
    return tabFromXml(xml,name,state==="visible",limit,strings);
  });
  const {cell,referenced}=checker(tabs);
  const verified=new Set<Cell>();
  const sheets:Summary[]=tabs.map(tab=>{
    const formulas=[...tab.cells.values()].filter(c=>c.formula!==undefined).sort(order);
    const groups=rectangles(formulas);
    // Preserve the old address list if the numeric scan hit its memory
    // limit before reaching formulas in a later part of the workbook.
    const fallback=formulas.length<tab.fallback.length;
    const refs=fallback?tab.fallback:groups.slice(0,80).map(b=>b.area);
    const {name,conditionalRules}=tab;
    const summary:Summary={name,formulas:tab.formulas,refs,
      partial:fallback?refs.length!==tab.formulas:groups.length>refs.length||tab.formulas!==formulas.length,conditionalRules};
    if(!tab.formulas||!tab.visible)return summary;
    let checked=0,mismatches=0,textChecked=0;
    for(const c of formulas){
      if(c.value===undefined&&c.text===undefined)continue;
      const v=cell(tab,c.row,c.col,0);
      if(typeof v==="string"&&c.text!==undefined){
        checked++;textChecked++;
        if(v!==c.text&&mismatches++<4)(summary.invalidText??=[]).push(c.key);
        continue;
      }
      if(typeof v!=="number"||c.value===undefined)continue;
      checked++;
      if(Math.abs(v-c.value)>16*Number.EPSILON*Math.max(1,Math.abs(v),Math.abs(c.value))){
        if(mismatches++<4)(summary.differences??=[]).push([c.key,c.value,v]);
      }else verified.add(c);
    }
    return {...summary,checked,mismatches,...(textChecked?{textChecked}:{})};
  });
  const formulas=tabs.reduce((n,t)=>n+t.formulas,0);
  // Emit self-contained numeric evidence when it fits. For larger workbooks
  // preserve position coverage, comparison counts and discrepancies first.
  if(formulas>0&&formulas<=500&&verified.size===formulas&&referenced.size<=450&&
      [...referenced].every(c=>c.value!==undefined)&&[...verified].every(c=>!c.formula?.includes('"'))){
    const details=tabs.map(tab=>{
      const cells=[...tab.cells.values()].sort(order);
      const blocks:Block[]=rectangles(cells.filter(c=>verified.has(c)),true)
        .map(({area,members})=>[area,members[0].formula!,members.map(m=>m.value!)]);
      const inputs:Inputs[]=rectangles(cells.filter(c=>referenced.has(c)))
        .map(({area,members})=>[area,members.map(m=>m.value!)]);
      return {...(blocks.length?{blocks}:{}),...(inputs.length?{inputs}:{})};
    });
    if(JSON.stringify(details).length<=maxDetails&&JSON.stringify(sheets).length<3000)
      for(const [i,d] of details.entries())Object.assign(sheets[i],d);
  }
  return {formulas,sheets};
}
