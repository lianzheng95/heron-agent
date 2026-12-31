import {parseCsv} from "./apps/sheets/csv.js";
import {digest} from "./quality.js";
import type {Candidate,Verdict} from "./verifier.js";

// A repeated daily run may have nothing new to append. Only accept a
// complete, unchanged read of both ledgers, never a filename or a summary.
function observed(x:Candidate,path:string){
  const text=x.documents[path];
  if(!text||text.length>36000||x.capacityOmissions?.includes(path))return;
  const hash=digest(text),bytes=Buffer.byteLength(text);
  let read=0;
  for(const [i,r] of x.receipts.entries()){
    if(r.path!==path)continue;
    if(r.tool!=="read_file"||r.status!=="ok"||r.redacted||r.clipped||r.staged||
       r.hash!==hash||r.bytes!==bytes||!(r.complete||read&&r.previouslyReturned))return;
    if(r.complete)read=i+1;
  }
  if(!read)return;
  // The shared CSV importer tolerates unfinished input. For proof of an
  // existing entry require well-formed records, unambiguous headers and keys.
  const records=text.replace(/^\uFEFF/,"").replace(/\r?\n$/,"").split(/\r?\n/);
  if(records.some(s=>!s||!/^(?:"(?:[^"\r\n]|"")*"|[^",\r\n]*)(?:,(?:"(?:[^"\r\n]|"")*"|[^",\r\n]*))*$/.test(s)))return;
  const [header,...rows]=parseCsv(text);
  if(!header||header.some(h=>!/^[a-z][a-z0-9_]*$/.test(h))||
    new Set(header).size!==header.length||!rows.length||rows.length!==records.length-1||
    rows.some(r=>r.length!==header.length))return;
  return {read,header,rows:rows.map((r,i)=>({row:i+2,fields:Object.fromEntries(header.map((h,k)=>[h,r[k]])) as Record<string,string>}))};
}

const day=(s:string)=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&
  new Date(s).toISOString().slice(0,10)===s;
function decimal(s:string){
  const raw=s.replace(/^−/,"-");
  if(!/^-?(?:0|[1-9]\d{0,11}|[1-9]\d{0,2}(?:,\d{3}){1,3})(?:\.\d{1,6})?$/.test(raw))return;
  return raw.replaceAll(",","").replace(/(\.\d*?)0+$/,"$1").replace(/\.$/,"");
}

function alertTable(body:string){
  if(/~~~|\x60{3}|<!--|<pre\b|<details\b/i.test(body))return;
  const lines=body.split(/\r?\n/);
  const headers=lines.flatMap((line,i)=>line.replace(/[ \t]/g,"")==="|代码|级别|指标|触发值|阈值|方向|状态|"?[i]:[]);
  if(headers.length!==1||!/^\|(?:\s*:?-{3,}:?\s*\|){7}$/.test(lines[headers[0]+1]?.trim()??""))return;
  const table=new Map<string,{cells:string[];line:number}>();
  for(let i=headers[0]+2;i<lines.length&&lines[i].trim().startsWith("|");i++){
    const cells=lines[i].trim().split("|").map(s=>s.trim());
    if(cells.length!==9||cells[0]||cells.at(-1)||table.has(cells[1])||!cells[3])return;
    table.set(cells[1],{cells,line:i+1});
  }
  return table;
}

export function dailyLedger(x:Candidate){
  const {goal,outputs,executionDate:date}=x.contract;
  if(x.stage!=="execution"||!date||!day(date)||!goal.includes("告警")||outputs.length!==2||
    x.actions?.some(a=>a.tool==="monitor_event"||a.tool==="silent_log")||x.officeItems?.length||
    !/去重(?:[：:，,]\s*)?键(?:为|是|=|：)\s*[「\x60“]?运行日\s*\|\s*代码/.test(goal)||
    !/同一?天同一代码只记录一次|同日同代码只记(?:录)?一次/.test(goal)||
    /重写|重建|覆盖写|强制更新|必须追加|每次(?:均|都|必须)?(?:写入|追加)|即使重复|允许重复|示例|举例|假设|^\s*>|\x60{3}/m.test(goal))return;
  const path=outputs.find(p=>/\.csv$/.test(p)),report=outputs.find(p=>p.endsWith(".md")&&p.includes(date));
  if(!path||!report||x.contract.listedOutputs?.includes(path)||!goal.includes("写入 "+path))return;
  const declarations=[...goal.matchAll(/追加\s+([\w/-]+\.csv)\s*[（(]每运行日\s*1\s*行[，,）)]/g)];
  if(declarations.length!==1)return;
  const log=declarations[0][1];
  if(log===path||!goal.slice(declarations[0].index!).split(/[。；\n]/)[0].includes(path))return;
  if(x.receipts.some(r=>r.path&&(r.path.toLowerCase()===path.toLowerCase()||r.path.toLowerCase()===log.toLowerCase())&&
     r.path!==path&&r.path!==log))return;
  const alerts=observed(x,path),daily=observed(x,log);
  if(!alerts||!daily||!goal.replace(/[ \t]/g,"").includes(alerts.header.join(","))||
    !["run_date","data_date","code","level","kpi","trigger_value","threshold","direction","status"].every(h=>alerts.header.includes(h)))return;
  const summary=daily.rows.filter(r=>r.fields.run_date===date);
  if(summary.length!==1||daily.rows.some(r=>!day(r.fields.run_date)||r.fields.run_date>date))return;
  const totals=summary[0].fields,dataDate=totals.data_date;
  if(!day(dataDate)||dataDate>date)return;
  const rows=alerts.rows.filter(r=>r.fields.run_date===date);
  if(!rows.length||rows.length>32||alerts.rows.some(r=>!day(r.fields.run_date)||r.fields.run_date>date)||
    new Set(rows.map(r=>r.fields.code)).size!==rows.length)return;
  const body=x.documents[report];
  let write=-1;
  for(const [i,r] of x.receipts.entries())if(r.path===report&&r.tool==="write_file"&&r.status==="ok")write=i;
  const op=x.receipts[write];
  const base=x.pending?.find(p=>p.path===report)?.previous??body;
  const statements=body+"\n"+x.answer;
  if(!body||!body.includes(date)||!body.includes(dataDate)||!op?.staged||!op.complete||
    op.writeMode!=="overwrite"||op.hash!==digest(base)||x.pending?.some(p=>p.path!==report)||
    !/未重复追加|不重复追加|已各存一行|沿用本运行日|同日已登记/.test(statements)||
    /(?:本次|本轮)(?:执行|运行)?(?:已|已成功|重新)?(?:写入|追加|更新|登记)[^。，\n]{0,32}(?:台账|告警|\.csv)/.test(statements))return;
  const table=alertTable(body);
  if(!table||table.size!==rows.length)return;
  for(const level of ["P1","P2"]){
    if(String(rows.filter(r=>r.fields.level===level).length)!==totals["alerts_"+level.toLowerCase()])return;
  }
  const entries=[];
  for(const {fields:r,row} of rows){
    const item=table.get(r.code);
    if(!item||r.data_date!==dataDate||!/^P[12]-\d{1,4}$/.test(r.code)||!r.code.startsWith(r.level+"-")||
       !r.kpi||!/^(新增|持续)$/.test(r.status))return;
    const [,code,level,,value,threshold,direction,status]=item.cells;
    const unit=/[%元张人个笔件单次]$/.exec(value)?.[0]??"";
    if(r.kpi.endsWith("_pct")&&unit!=="%"||r.kpi.endsWith("_cny")&&unit!=="元")return;
    const v=decimal(r.trigger_value),limit=decimal(r.threshold);
    const bound=/^([<≤>≥])\s*([−\d,.-]+)\s*([%元张人个笔件单次]?)(?=$|（| 或 )/.exec(threshold);
    if(v===undefined||limit===undefined||!bound||decimal(bound[2])!==limit||bound[3]!==unit||
       decimal(value.slice(0,value.length-unit.length).trim())!==v||code!==r.code||level!==r.level||status!==r.status)return;
    const below=r.direction==="below";
    if(!below&&r.direction!=="above"||direction.replace(/阈值$/,"")!==(below?"低于":"高于")||
       (below?!/[<≤]/.test(bound[1]):!/[>≥]/.test(bound[1])))return;
    const delta=Number(v)-Number(limit);
    if(below?delta>0:delta<0)return;
    if(!delta&&/[<>]/.test(bound[1]))return;
    if(Object.hasOwn(totals,r.kpi)&&decimal(totals[r.kpi])!==v)return;
    entries.push({code,row,line:item.line});
  }
  return {path,read:alerts.read,log,logRead:daily.read,logRow:summary[0].row,date,dataDate,report,write:write+1,entries};
}

// The structured match only permits an independent review. Never accept
// an approval that omitted the reuse decision or part of the alert set.
export function confirmsDailyLedger(proof:NonNullable<ReturnType<typeof dailyLedger>>,v:Verdict){
  return v.checks?.some(c=>c.matches&&c.target===proof.path&&c.evidence.includes(proof.date)&&
    /沿用|未重写|未追加|未重复|无需重复/.test(c.evidence)&&
    !/不可沿用|不能沿用|未沿用|不应沿用|无法确认|未核实|不能确认|不能核实|未核对|已重复/.test(c.evidence)&&
    proof.entries.every(e=>c.evidence.match(/\bP[12]-\d+\b/g)?.includes(e.code)));
}
