import {digest} from "./quality.js";
import {parseDeliveryJson} from "./delivery-json.js";
import type {Candidate,Finding} from "./verifier.js";

// An edit addresses a string in a newly staged row. There is no model-
// supplied path, replacement document, absolute offset or historical row.
const narrative=["advice","signal_7d","suggestion","summary","note","reason"];
type Edit={row:number;value:string};
type Scope={path:string;field:string;rows:number;priorBytes:number;prior:string;before:string};
export type AppendText=Scope&{edits:Edit[];after:string};

function parseRows(suffix:string){
  const lines=suffix.split(/(?<=\n)/);
  if(!lines.length||lines.length>50||suffix.length>18000)return;
  const rows=[];
  const keys=new Set<string>();
  for(const line of lines){
    const raw=line.replace(/\r?\n$/,"");
    if(!raw.startsWith("{")||!raw.endsWith("}"))return;
    try{
      const object=JSON.parse(raw);
      const key=object.dedupe_key;
      if(typeof key!=="string"||!key.trim()||keys.has(key))return;
      keys.add(key);
      // Accept compact JSON and the common space-after-delimiter form.
      // A byte round trip excludes duplicate keys and numeric reformatting.
      const compact=JSON.stringify(object)===raw;
      const serialize=()=>compact?JSON.stringify(object):
        JSON.stringify(object).replace(/"(?:[^"\\]|\\.)*"|[:,]/g,t=>t.length===1?t+" ":t);
      if(serialize()!==raw)return;
      rows.push({object,text:()=>serialize()+line.slice(raw.length)});
    }catch{return;}
  }
  return rows;
}

function base(x:Candidate){
  if(x.stage!=="execution"||x.pending||x.silentRow||x.plannedMarkdown||x.officeItems||
     !x.actions?.some(a=>a.tool==="monitor_event")||x.actions.some(a=>a.tool==="silent_log"||a.tool==="notify_user"))return;
  const writes=x.receipts.filter(r=>r.tool==="write_file");
  const w=writes[0],path=w?.path;
  if(writes.length!==1||!path||!/^(?:[\p{L}\d_-]+\/)*[\p{L}\d_-]+\.jsonl$/u.test(path)||
     w.status!=="ok"||!w.staged||w.created!==false||w.writeMode!=="append"||!w.hash)return;
  const {goal}=x.contract;
  const named=path.replace(".jsonl","\\.jsonl");
  const explicit=new RegExp("(?:追加(?:写入|到|至)?\\s*"+named+"(?![\\w./-])|(?:向|往)\\s*"+named+"\\s*追加)");
  if(!explicit.test(goal)||!/dedupe_key/.test(goal)||
    /原样|逐字|照录|仅供参考|示例指令|(?:禁止|不可|不要|不允许|不得|不能|请勿|无需)(?:自动)?(?:修改|修订|修正|改写|更改|追加)/.test(goal))return;
  const original=x.documents[path];
  if(!original||original.length>36000||digest(original)!==w.hash||Buffer.byteLength(original)!==w.bytes)return;
  const read=x.receipts.slice(0,x.receipts.indexOf(w)).find(r=>r.path===path&&r.tool==="read_file"&&
    r.status==="ok"&&!r.staged&&r.complete&&r.readBeforeWrite&&!r.redacted);
  const size=read?.bytes;
  if(!read?.hash||size===undefined||!Number.isSafeInteger(size)||size<0||size>=w.bytes)return;
  const bytes=Buffer.from(original),prior=bytes.subarray(0,size);
  if(digest(prior)!==read.hash||(size&&prior.at(-1)!==10))return;
  const records=parseRows(bytes.subarray(size).toString());
  if(!records)return;
  return {info:{path,prior:read.hash,priorBytes:size,rows:records.length,before:w.hash},records,prior:prior.toString()};
}

export function appendTextScope(x:Candidate,issues:Finding[]):Scope|undefined{
  if(x.appendText||!issues.length)return;
  const b=base(x);
  if(!b)return;
  const relevant=issues.filter(i=>i.target.split(/[^a-zA-Z0-9_\p{L}./-]+/u).includes(b.info.path));
  const fields=narrative.filter(f=>new RegExp("\\b"+f+"\\b").test(x.contract.goal)&&
    relevant.some(i=>new RegExp("\\b"+f+"\\b","i").test(i.code+" "+i.target+" "+i.detail)||i.code.toLowerCase().startsWith(f+"_"))&&
    b.records.every(r=>typeof r.object[f]==="string"));
  if(fields.length===1)return {...b.info,field:fields[0]};
}

// Rebuild from the gateway's unchanged draft on every check, including
// immediately before publication. Never trust an edited full document.
export function appendTextView(x:Candidate){
  const p=x.appendText;
  if(!p||!narrative.includes(p.field)||!new RegExp("\\b"+p.field+"\\b").test(x.contract.goal))return;
  const b=base(x);
  if(!b||b.info.before!==p.before||b.info.path!==p.path||b.info.prior!==p.prior||
      b.info.priorBytes!==p.priorBytes||b.info.rows!==p.rows)return;
  const revised=rewrite(b,p.field,p.edits);
  if(revised&&digest(revised)===p.after)return revised;
}

function rewrite(b:NonNullable<ReturnType<typeof base>>,field:string,edits:Edit[]){
  if(!Array.isArray(edits)||!edits.length||edits.length>b.info.rows)return;
  const seen=new Set<number>();
  for(const e of edits){
    if(!e||Object.keys(e).sort().join()!=="row,value"||!Number.isSafeInteger(e.row)||
       e.row<1||e.row>b.info.rows||seen.has(e.row)||typeof e.value!=="string"||!e.value.trim()||
       e.value.length>1500||/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]|https?:\/\//iu.test(e.value))return;
    const item=b.records[e.row-1].object;
    if(typeof item[field]!=="string"||e.value===item[field]||/https?:\/\//i.test(item[field]))return;
    item[field]=e.value;
    seen.add(e.row);
  }
  const text=b.prior+b.records.map(r=>r.text()).join("");
  if(text.length<=36000)return text;
}

export function parseAppendText(raw:string,x:Candidate,scope:Scope){
  const patch=parseDeliveryJson(raw.trim().replace(/^\x60{3}(?:json)?\s*/i,"").replace(/\s*\x60{3}$/,""));
  if(!patch||Object.keys(patch).sort().join()!=="answer,edits"||
     typeof patch.answer!=="string"||!patch.answer.trim())throw Error("仅允许答复和新增记录的说明字段");
  const b=base(x);
  if(!b||scope.path!==b.info.path||scope.before!==b.info.before||!narrative.includes(scope.field))throw Error("暂存版本不符");
  const proposed=rewrite(b,scope.field,patch.edits);
  if(!proposed)throw Error("追加修正范围或内容无效");
  const proof:AppendText={...scope,edits:patch.edits,after:digest(proposed)};
  return {proof,answer:String(patch.answer),proposed};
}
