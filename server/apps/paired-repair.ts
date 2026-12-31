import type {Store} from "../store.js";
import {nowIso,uid} from "../clock.js";
import {clean,appendEvidence,digest,type Contract,type Receipt} from "../quality.js";
import {parseDeliveryJson} from "../delivery-json.js";
import {redactSystemPromptLeak} from "../redact.js";
import {PluginService} from "../plugins/service.js";
import {BUILTIN_PLUGINS} from "../plugins/registry.js";
import type {Candidate,Finding,Verdict} from "../verifier.js";
import {officeDb} from "./db.js";
import {marksFor,officeCurrent,projectOfficeItem,type OfficeEvidence,type ItemRow} from "./online-evidence.js";
import {observeOfficeWrites,type OfficeWrite} from "./revision.js";
import {cellKey,parseCellRef} from "./sheets/model.js";
import {workbookChecks} from "./sheets/text-checks.js";

type Doc={title:string;markdown:string};
type Book={title:string;sheets:{name:string;rows:(string|number|boolean)[][]}[]};
type Pair={doc:Doc;book:Book};
type Change={before:string;after:string;sheet?:string;cell?:string};
export type Proposal={pair:Pair;edits:Change[]};
// A citation can span several minutes and continue with only the clock.
// Use only complete transcripts present in this candidate. Do not infer
// an author from a group name, a quoted body, a range or an ambiguous minute.
export function chatCitations(x:Candidate,pair:Pair){
  const notes:Finding[]=[];
  if(!/微信/.test(x.contract.goal)||!/时间戳/.test(x.contract.goal)||!/核对|核验/.test(x.contract.goal))return notes;
  const times=new Map<string,{speaker:string;day:string;line:number;near:string[];people:Set<string>}[]>();
  for(const [file,text] of Object.entries(x.documents)){
    if(!/(^|[\\/])(?:wechat|微信)(?:[\\/]|[-_])/i.test(file)||!x.receipts.some(r=>r.path===file&&
        r.tool==="read_file"&&r.status==="ok"&&r.complete&&digest(text)===r.hash))continue;
    const lines=text.split(/\r?\n/),people=new Set<string>(),recent:string[]=[];
    for(const [i,line] of lines.entries()){
      const m=/^\[(\d{4}-(\d\d-\d\d)) (\d\d:\d\d):\d\d\] ([\p{L}\d_·-]{1,24})$/u.exec(line);
      if(!m)continue;
      const [,day,md,clock,speaker]=m;
      people.add(speaker);
      const key=md+" "+clock;
      const matches=times.get(key)??[];
      matches.push({speaker,day,line:i+1,near:recent.slice(-2),people});
      times.set(key,matches);
      recent.push(key);
    }
  }
  if(!times.size)return notes;
  for(const sheet of pair.book.sheets){
    const columns=new Set<number>();
    for(const [start,...values] of sheet.rows){
      const loc=parseCellRef(String(start))!;
      for(const [offset,value] of values.entries()){
        if(typeof value!=="string")continue;
        if(loc.row===0&&/^(证据|来源)([（(].+[）)])?$/.test(value))columns.add(loc.col+offset);
        if(!loc.row||!columns.has(loc.col+offset))continue;
        for(const part of value.split(/[;；]/)){
          const m=/^([\p{L}\d_·-]{1,24})微信\s+((?:\d{4}-)?\d\d-\d\d \d\d:\d\d(?:、(?:(?:\d{4}-)?\d\d-\d\d )?\d\d:\d\d)*)$/u.exec(part.trim());
          if(!m)continue;
          let day="";
          for(const time of m[2].split("、")){
            if(time.includes(" "))day=time.split(" ")[0];
            const key=day.slice(-5)+" "+time.slice(-5);
            const matches=times.get(key)?.filter(r=>r.day.endsWith(day));
            if(matches?.length!==1)continue;
            const at=matches[0];
            if(!at.people.has(m[1])||at.speaker===m[1])continue;
            const prior=at.near.length?"。同时核对前文 "+at.near.join("、")+" 有无变更提议，保留旧值及采纳过程":"";
            notes.push({code:"CHAT_ATTRIBUTION",target:sheet.name+"!"+cellKey(loc.row,loc.col+offset),
              detail:key+" 的已读聊天记录第 "+at.line+" 行发言人为 "+at.speaker+"，此处标为 "+m[1]+"。核对发言人与聊天对象"+prior});
            if(notes.length===12)return notes;
          }
        }
      }
    }
  }
  return notes;
}
const tools=["docs_read","docs_replace_text","sheets_read_range","sheets_write_range"];
const limit=26000;
const requireValid=(ok:unknown)=>{if(!ok)throw Error("在线修订不满足范围、原值或版本要求")};

function project(store:Store,item:OfficeEvidence){
  const row=officeDb(store).get<ItemRow>("SELECT title,folder_id,revision,content_json FROM "+item.table+
    " WHERE id=? AND revision=? AND trashed=0 AND length(CAST(content_json AS BLOB))<=2097152",item.id,item.revision);
  if(!row)return;
  const actual=projectOfficeItem(item,row,s=>clean(store,s));
  if(actual.state!=="observed"||actual.redacted||row.folder_id||
     item.table==="office_sheets"&&workbookChecks(JSON.parse(row.content_json),s=>clean(store,s)===s).length)return;
  return actual;
}

// This scope has no model-supplied paths, IDs, tool names or authority.
// Only a fresh, explicitly requested pair, never an imported or exported item.
export function officePair(store:Store,c:Contract,x:Candidate,issues:Finding[],offered:readonly string[],live:()=>boolean){
  if(x.stage!=="reply"||c.mode!=="complex"||!c.sessionId||c.taskId||c.runId||c.parentId||c.pastedMaterial||
     c.outputs.length||x.officeItems?.length!==2||
     Object.entries(x.documents).some(([path,text])=>!x.receipts.some(r=>r.tool==="read_file"&&r.status==="ok"&&
       r.complete&&r.path===path&&r.hash===digest(text)))||
     !tools.every(n=>offered.includes(n))||!live()||
     !/在线文档《[^》]+》/.test(c.goal)||!/在线表格《[^》]+》/.test(c.goal)||
     !/产出|新建|生成|制作|创建|交付/.test(c.goal)||
     /导出|归档|上传|只读|禁止修改|禁止编辑|保留原样|先讨论|待批准|确认后|授权后|审批后|(?:不要|不得|不许|不再|不可|禁止|无需|勿|不能)[^。；，\n]{0,15}(?:改|编辑|创建|写入|覆盖|更新|写)[^。；，\n]{0,12}(?:文件|两份|在线|文档|表格|报告|产物|工作簿)|(?:创建后|生成后|交付后|文档|表格)[^。；，\n]{0,12}(?:不要|不得|不能|禁止|不可|不再|勿)[^。；，\n]{0,6}(?:改|编辑|写|更新|覆盖)/.test(c.goal)||
     x.receipts.some(r=>r.exported||r.archive||r.officeDownload||r.officeMove||r.tool==="write_file"))return;
  const {marks,gaps}=marksFor(x.receipts);
  if(gaps.size||marks.length!==2||!officeCurrent(store,x.officeItems))return;
  const items=x.officeItems;
  function lookup(table:"office_docs"|"office_sheets"){
    const item=items.find(i=>i.table===table);
    if(!item||item.prior||item.redacted||item.archive||item.budgetSummary||item.sheetChecks?.length||
       !marks.some(m=>m.id===item.id&&m.table===table&&m.revision===item.revision))return;
    const actual=project(store,item);
    if(actual&&actual.sha256===item.sha256)return actual.content;
  }
  // A normal snapshot can omit a complete item for capacity. Re-open only
  // by its observed hash and version, and only after a specific rejection.
  const doc=lookup("office_docs") as Doc|undefined,book=lookup("office_sheets") as Book|undefined;
  if(!doc||!book||!doc.title||!book.title||doc.title===book.title||
     !c.goal.includes("在线文档《"+doc.title+"》")||!c.goal.includes("在线表格《"+book.title+"》")||
     !issues.some(i=>i.target.includes("《"+doc.title+"》"))||!issues.some(i=>i.target.includes("《"+book.title+"》")))return;
  const pair={doc,book};
  if(JSON.stringify(pair).length<=limit&&book.sheets.every(s=>s.rows.every(r=>r.slice(1).every(v=>
      typeof v!=="string"||!v.trimStart().startsWith("=")))))return pair;
}

const exact=(obj:any,keys:string[])=>obj&&typeof obj==="object"&&Object.keys(obj).length===keys.length&&
  keys.every(k=>typeof obj[k]==="string"&&obj[k].trim());
function position(book:Book,sheet:string,cell:string){
  const loc=parseCellRef(cell),tabs=book.sheets.filter(s=>s.name===sheet);
  if(!loc||cellKey(loc.row,loc.col)!==cell||tabs.length!==1)throw Error("修订位置不唯一");
  for(const row of tabs[0].rows){
    const start=parseCellRef(String(row[0]))!;
    const i=1+loc.col-start.col;
    if(start.row===loc.row&&i>=1&&i<row.length)return {row,i};
  }
  throw Error("只能修订已有的文本单元格");
}
export function proposePair(store:Store,original:Pair,raw:string){
  const parsed=parseDeliveryJson(raw.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,""));
  requireValid(parsed&&Object.keys(parsed).length===2&&typeof parsed.answer==="string"&&parsed.answer.trim()&&
    Array.isArray(parsed.edits)&&parsed.edits.length>0&&parsed.edits.length<=24&&
    clean(store,parsed.answer)===parsed.answer&&!redactSystemPromptLeak(parsed.answer).leaked);
  const pair=structuredClone(original);
  const edits:Change[]=parsed.edits;
  for(const e of edits){
    requireValid(exact(e,["before","after"])||exact(e,["sheet","cell","before","after"]));
    requireValid(e.before!==e.after&&e.before.length<=500&&e.after.length<=800&&
      !/[\u0000-\u001f\u007f]/.test(e.before+e.after)&&clean(store,e.after)===e.after&&!redactSystemPromptLeak(e.after).leaked);
    if(e.sheet&&e.cell){
      const {row,i}=position(pair.book,e.sheet,e.cell);
      requireValid(row[i]===e.before&&position(original.book,e.sheet,e.cell).row[i]===e.before&&
        !/^[=+\-@]/.test(e.after.trimStart()));
      row[i]=e.after;
    }else{
      const once=(s:string)=>s.indexOf(e.before)>=0&&s.indexOf(e.before)===s.lastIndexOf(e.before);
      requireValid(e.before.trim().length>=4&&once(original.doc.markdown)&&once(pair.doc.markdown));
      pair.doc.markdown=pair.doc.markdown.replace(e.before,()=>e.after);
    }
  }
  const serialized=JSON.stringify(pair);
  requireValid(serialized.length<=limit&&clean(store,serialized)===serialized&&serialized!==JSON.stringify(original));
  return {answer:String(parsed.answer),proposal:{pair,edits}};
}

// Both built-in tools are synchronous. Never await across the Office
// transaction, and never use model-provided tool arguments verbatim.
export function publishPair(store:Store,c:Contract,items:OfficeEvidence[],p:Proposal,verdict:Verdict,live:()=>boolean){
  const db=officeDb(store),service=new PluginService(store,BUILTIN_PLUGINS);
  const allowed=()=>live()&&tools.every(name=>service.isToolAvailable(name));
  const docs=items.find(i=>i.table==="office_docs")!,sheets=items.find(i=>i.table==="office_sheets")!;
  const pending=items.map(i=>({...i}));
  const proof=digest(JSON.stringify(p.pair));
  let phase="review";
  try{
    requireValid(verdict.decision==="PASS"&&[p.pair.doc.title,p.pair.book.title].every(title=>
      verdict.checks?.some(check=>check.matches&&check.target===title)));
    phase="permission";
    store.db.transaction(()=>db.transaction(()=>{
      requireValid(allowed()&&officeCurrent(store,items));
      for(const e of p.edits){
        const source=e.sheet?sheets:docs;
        const item=pending.find(i=>i.id===source.id)!;
        const name=e.sheet?"sheets_write_range":"docs_replace_text";
        phase=name;
        const found=service.findTool(name);
        if(!found?.tool.execute||found.manifest.id!==item.table||!BUILTIN_PLUGINS.includes(found.manifest)||!allowed())
          throw Error("在线修订权限失效");
        const expectedRevision=item.revision;
        const args=e.sheet?{id:item.id,sheetId:e.sheet,range:e.cell,values:[[e.after]],expectedRevision}:
          {docId:item.id,find:e.before,replace:e.after,all:false,expectedRevision};
        const writes:OfficeWrite[]=[];
        const start=Date.now(),call=uid("tool");
        const result=observeOfficeWrites((database,w)=>{if(db===database)writes.push(w)},
          ()=>found.tool.execute!(service.toolContext(item.table),args));
        if(result instanceof Promise||result.isError||writes.length!==1||writes[0].id!==item.id||
           writes[0].table!==item.table||writes[0].revision!==expectedRevision+1)throw Error("在线修订未按预期写入");
        item.revision++;
        const output=result.content.map(b=>b.text).join("\n");
        phase="audit";
        appendEvidence(store,c,"operation",{tool:name,call,status:"ok",officeWrite:writes[0],
          outputHash:digest(output),observedAt:nowIso()} satisfies Receipt);
        store.recordToolCall({id:call,name,args:{id:item.id,expectedRevision,proposal:proof,
          before:digest(e.before),after:digest(e.after),cell:e.cell},status:"ok",durationMs:Date.now()-start,
          outputChars:output.length,createdAt:nowIso()});
      }
      const after=pending.map(item=>{
        phase="readback_"+item.table;
        const actual=project(store,item);
        const expected=item.table==="office_docs"?p.pair.doc:p.pair.book;
        if(!actual||JSON.stringify(actual.content)!==JSON.stringify(expected))throw Error("修订与回读不符");
        return {id:item.id,revision:item.revision,sha256:actual.sha256};
      });
      phase="final_check";
      requireValid(allowed());
      appendEvidence(store,c,"repair",{method:"office_pair",status:"committed",proof,after});
    }));
    return true;
  }catch{
    appendEvidence(store,c,"repair",{method:"office_pair",status:"commit_failed",phase,proof});
    return false;
  }
}
