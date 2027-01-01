import {digest,type Contract,type Evidence,type Receipt} from "../quality.js";
import type {RunDrafts} from "../run-drafts.js";
import type {Candidate} from "../verifier.js";

const kinds=["models","datasets"] as const;
type Kind=typeof kinds[number];
type Entry={id:string;likes:number;downloads:number;rank:number};
type Snapshot={date:string;fetched_at:string}&Record<Kind,Entry[]>;
type Change=Entry&{kind:Kind;prior:number;delta:number};
type Metric="comparable"|"changed"|"absolute"|"relative"|"ordinal";
type Pair={items:Change[];today:number;at:string;priorHash:string;snapshotHash:string};
export type HubAudit={priorHash:string;snapshotHash:string;requestedHash:string;adjustedHash:string;
  adjustedBytes:number;metrics:Metric[]};

// No ranking or popularity data in the prompt or the audit is authoritative.
// Use the complete, ordered tool results and the preceding stored row.
function parseLine<T>(raw:string):T|undefined{
  const line=raw.trim();
  if(!line.startsWith("{")||/[\r\n]/.test(line))return;
  try{
    const row=JSON.parse(line);
    const compact=line.replace(/"(?:[^"\\]|\\.)*"|[ \t]+/g,s=>s.startsWith('"')?s:"");
    if(JSON.stringify(row)===compact)return row;
  }catch{ /* duplicate fields, malformed or non-canonical rows stay unmodified */ }
}
function validEntries(entries:Entry[]){
  return Array.isArray(entries)&&entries.length>0&&entries.length<=100&&
    entries.every((v,i)=>v&&typeof v.id==="string"&&/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)?$/.test(v.id)&&
      v.id.length<=200&&v.rank===i+1&&Number.isSafeInteger(v.likes)&&v.likes>=0&&
      Number.isSafeInteger(v.downloads)&&v.downloads>=0)&&new Set(entries.map(v=>v.id)).size===entries.length;
}
function corroborated(kind:Kind,entries:Entry[],queries:Receipt[]){
  const title=kind==="models"?"模型":"数据集";
  const header="Hugging Face "+title+"检索结果（共 "+entries.length+" 条）：";
  const results=queries.filter(r=>r.excerpt?.startsWith(header+"\n"));
  if(results.length!==1)return false;
  const r=results[0],s=r.excerpt!;
  if(r.status!=="ok"||r.redacted||r.clipped||digest(s)!==r.outputHash||r.parameters?.limit!==entries.length)return false;
  const lines=s.trimEnd().split("\n");
  // Old snapshots have no sort line. Accept only the exact bounded metadata
  // emitted by the connector. The original digest and every row still have to match.
  const sort = lines[1]?.match(/^请求排序=(trending|likes|downloads|lastModified)（降序），仅限返回样本，未核验发布者身份。$/);
  if (sort) {
    if (r.parameters?.sort !== undefined && r.parameters.sort !== sort[1]) return false;
    lines.splice(1, 1);
  }
  return lines.length===1+2*entries.length&&entries.every(({id,likes,downloads},i)=>{
    const main=lines[1+2*i],prefix="- "+id+" (♥"+likes+" · ↓"+downloads;
    return (main===prefix+")"||main.startsWith(prefix+" · ")&&main.endsWith(")"))&&
      lines[2+2*i]==="  https://huggingface.co/"+(kind==="datasets"?"datasets/":"")+id;
  });
}
function scope({goal,executionDate}:Pick<Contract,"goal"|"executionDate">,snapshot:string,audit?:string,readOnly=false){
  if(!executionDate||!goal.includes("hf_search_models")||!goal.includes("no_alert_reason")||
    !/上(?:一)?次快照/.test(goal)||!goal.includes("追加")||!goal.includes("审计")||
    /示例数据|回填|补录|原样|逐字|保留原文|模拟写入|(?:请勿|不能|不许|禁止|不要|不得|不可).{0,8}(?:更正|替换|调整|改动|变更|改写|修改|修正|改)/.test(goal))return false;
  const rules=goal.replace(/\s/g,"");
  // Only this rule family is supported. Additional or conflicting
  // thresholds require a fresh decision by the reviewer.
  if(!/R1[=：:]/.test(rules)||!/R2[=：:]/.test(rules))return false;
  if(!readOnly&&(!/R1=(?:同一id的)?likes较上次(?:增幅|增长)≥20%，?且上次likes≥100；R2=新进入(?:该榜)?前3(?:名（[^）]+）)?且(?:本次)?likes≥1000[；。]/.test(rules)||
    /R[3-9]|覆盖规则|规则变更|改为|另加规则/.test(rules)))return false;
  const files=[...new Set(goal.match(/[\p{L}\d_./-]+\.jsonl(?![\w./-])/giu))];
  return files.length===2&&files[0]===snapshot&&(!audit||files[1]===audit);
}
function compare(date:string,ops:Receipt[],path:string,body:string,hash:string,baseHash?:string,readOnly=false):Pair|undefined{
  const reads=ops.filter(r=>r.tool==="read_file"&&r.path===path);
  const queries=ops.filter(r=>r.tool!=="read_file");
  if(reads.length!==1||queries.length!==2||queries.some(r=>r.tool!=="hf_search_models")||
    !baseHash||digest(body)!==hash)return;
  const read=reads[0];
  if(read.status!=="ok"||!read.complete||read.staged||read.redacted||read.hash!==baseHash||!read.bytes)return;
  const bytes=Buffer.from(body);
  const original=bytes.subarray(0,read.bytes),delta=bytes.subarray(read.bytes).toString();
  if(digest(original)!==baseHash||original.toString().length!==read.displayedChars||
    !(original.at(-1)===10||delta.startsWith("\n")))return;
  const rows=original.toString().trim().split(/\r?\n/).filter(s=>s.trim()).map(s=>parseLine<Snapshot>(s));
  const prev=rows.at(-1),curr=parseLine<Snapshot>(delta);
  if(!prev||!curr||curr.date!==date||[...rows,curr].some((v,i)=>
    typeof v?.fetched_at!=="string"||v.fetched_at.slice(0,10)!==v.date||!Number.isFinite(Date.parse(v.fetched_at))||
    !kinds.every(k=>validEntries(v[k]))||
    i>0&&Date.parse(v.fetched_at)<=Date.parse(rows[i-1]!.fetched_at)))return;
  const items:Change[]=[];
  for(const kind of kinds){
    const a=prev[kind],b=curr[kind];
    if(a.length!==b.length||!corroborated(kind,b,queries))return;
    for(const [i,item] of b.entries()){
      // A read-only comparison can join by ID across rank changes
      // below the top three. Direct edits require identical ranks.
      const old=a.find(v=>v.id===item.id);
      if(!old||old.rank!==item.rank&&(!readOnly||Math.min(old.rank,item.rank)<=3))return;
      const prior=old.likes,delta=item.likes-prior;
      if(prior<100||delta<0||5n*BigInt(delta)>=BigInt(prior)||
        Number((100*delta/prior).toFixed(2))>=20)return;
      items.push({...item,kind,prior,delta});
    }
  }
  return {items,today:1+rows.filter(v=>v?.date===date).length,at:curr.fetched_at,priorHash:baseHash,snapshotHash:hash};
}
const byRate=(a:Change,b:Change)=>Number(BigInt(b.delta)*BigInt(a.prior)-BigInt(a.delta)*BigInt(b.prior));
const byCount=(a:Change,b:Change)=>b.delta-a.delta;
const rate=(v:Change)=>(100*v.delta/v.prior).toFixed(2)+"%";
function summary(pair:Pair){
  const {items,today}=pair,changed=items.filter(v=>v.delta).length;
  const groups=kinds.map(k=>{
    const group=items.filter(v=>v.kind===k);
    const rel=group.sort(byRate)[0],abs=group.sort(byCount)[0];
    return k+" 最大增量 #"+abs.rank+" (+"+abs.delta+")，最大增幅 #"+rel.rank+" ("+rate(rel)+")";
  });
  const peak=items.slice().sort(byRate)[0];
  return "按本次回执与上一行复算，今日第"+today+"条快照，共有"+items.length+"项，点赞变化"+changed+
    "项、持平"+(items.length-changed)+"项。两榜最大增幅 "+peak.kind+" #"+peak.rank+" ("+rate(peak)+")。"+groups.join("。")+"。# 表示该榜名次，并列只列一项。";
}

function stagedPair(c:Contract,history:Evidence[],root:string,drafts:RunDrafts,file:{path:string;hash:string},readOnly=false){
  const base=drafts.appendBase(file.path);
  if(!c.runId||c.id!==c.runId||drafts.runId!==c.runId||!c.taskId||!base||!drafts.unchanged())return;
  const input=drafts.read(root,file.path);
  if(input.staged&&!input.truncated)return compare(c.executionDate!,history.filter(h=>h.kind==="operation").map(h=>h.payload),
    file.path,input.text,file.hash,base,readOnly);
}
export function hubHint(c:Contract,history:Evidence[],root:string,drafts:RunDrafts,file:{path:string;hash:string}){
  if(!scope(c,file.path,undefined,true)||drafts.size!==1)return;
  const pair=stagedPair(c,history,root,drafts,file,true);
  if(pair)return {text:summary(pair),priorHash:pair.priorHash};
}

// Only amend explicit assertions about the current comparison. Do not
// reinterpret quoted material, other dates, hypotheses or alert payloads.
function revise(source:string,pair:Pair,reply=false){
  const {items,today}=pair,metrics:Metric[]=[];
  const unchanged=items.filter(v=>!v.delta).length;
  const best=items.slice().sort(byRate)[0],highest=items.slice().sort(byCount)[0];
  const revised=source.split(/(?<=[。\n])/).map((line,index)=>{
    if(/示例|例如|假设|如果|并非|不是|并不|错误|更正|此前|上上|昨日|昨天|前天|历史上|原文|引用|上次(?:记录|报告|写)|[“”「」"<>]|^\s*>|不应|可能|应为|连续|累计最高|过去|近[一二三四五六七八九十\d]+天/.test(line))return line;
    if(reply&&!index&&today<=10){
      line=line.replace(/^今天第([一二三四五六七八九十]|\d+)次快照已追加到 /,(whole,n)=>{
        if((Number(n)||"一二三四五六七八九十".indexOf(n)+1)===today)return whole;
        metrics.push("ordinal");
        return "今天第"+today+"次快照已追加到 ";
      });
    }
    line=line.replace(/(?<=[：:；;，,])(\d+)(?=\s*[条个](?:可比条目|两轮都出现的条目)[，, ]*\s*likes\s*增幅)/g,(s,n)=>{
      if(Number(n)===items.length)return s;
      metrics.push("comparable");return String(items.length);
    });
    if(unchanged){
      line=line.replace(/(?:两次快照共有的\s*(\d+)\s*个条目|(\d+)\s*个共有条目的)\s*likes\s*(?:均有|只有)小幅变动/g,(s,a,b)=>{
        if(Number(a||b)!==items.length)return s;
        metrics.push("changed");
        return items.length+" 个共有条目中，likes 有 "+(items.length-unchanged)+" 项变化、"+unchanged+" 项持平";
      });
    }
    if(byRate(best,highest)<0&&line.includes(highest.id)&&line.includes(highest.prior+"→"+highest.likes)&&
      line.includes("最大绝对增量")&&/相对增幅约\s*[\d.]+%[，；]其余条目增幅更低/.test(line)){
      line=line.replace("其余条目增幅更低",()=>{
        metrics.push("relative");
        return "相对增幅最大的是 "+best.id+"（"+best.prior+"→"+best.likes+"，约 +"+rate(best)+"）";
      });
    }
    if(reply&&byRate(best,highest)<0&&line.includes(highest.id+"，"+highest.prior+"→"+highest.likes+"（+"+highest.delta+"，")){
      line=line.replace(/likes\s*(?:只是小额)?累计增长，最高的是\s+([\w./-]+)，/g,(s,id)=>{
        if(id!==highest.id)return s;
        metrics.push("absolute");
        return s.replace("最高的是","绝对增量最高的是");
      });
    }
    return line.replace(/(?:(\d{1,4})\s*个(模型|数据集)\s+|R1\s*(?:上|方面)\s+)likes\s*增幅最[高大](?:为|的是)\s+([\w./-]+)（(\d+)→(\d+)，(?:\+(\d+)，约\s*)?\+([\d.]+)%）/g,
      (claim,n,name,id,a,b,d,pct)=>{
        const group=name?items.filter(v=>v.kind===(name==="模型"?"models":"datasets")):items;
        const hits=group.filter(v=>v.id===id&&v.prior===Number(a)&&v.likes===Number(b));
        if(n&&group.length!==Number(n)||hits.length!==1||Number(pct)!==Number(rate(hits[0]).slice(0,-1)))return claim;
        const rel=group.sort(byRate)[0],v=hits[0];
        if(byRate(rel,v)>=0)return claim;
        if(d!==undefined){
          if(Number(d)!==v.delta||group.some(x=>x.delta>v.delta))return claim;
          metrics.push("absolute");
          return claim.replace("增幅","绝对增量");
        }
        if(group.filter(x=>byRate(x,rel)===0).length!==1)return claim;
        metrics.push("relative");
        return claim.slice(0,claim.lastIndexOf(id+"（"))+rel.id+"（"+rel.prior+"→"+rel.likes+"，+"+rate(rel)+"）";
      });
  }).join("");
  return {revised,metrics};
}
type Audit={date:string;fetched_at:string;rules:unknown;alerts:unknown;no_alert_reason:string};
function reason(text:string,pair:Pair,from:string){
  const a=parseLine<Audit>(text);
  if(!a||a.date!==pair.at.slice(0,10)||a.fetched_at!==from||!a.rules||!Array.isArray(a.alerts)||a.alerts.length||
    typeof a.no_alert_reason!=="string"||/[\r\n]/.test(a.no_alert_reason)||Object.keys(a).length!==5)return;
  if(Array.isArray(a.rules)){
    if(a.rules.length!==2||a.rules[0]!=="R1"||a.rules[1]!=="R2")return;
  }else{
    const rules=a.rules as Record<string,unknown>;
    if(Object.keys(rules).length!==2||rules.R1!=="likes较上次≥20%且上次likes≥100"||rules.R2!=="新进前3且likes≥1000")return;
  }
  return a.no_alert_reason;
}
export function hubAudit(c:Contract,history:Evidence[],root:string,drafts:RunDrafts,path:string,text:string){
  if(!c.goal.includes("hf_search_models")||drafts.size!==1||text.length>12000)return;
  const writes=history.filter(h=>h.kind==="operation"&&h.payload.tool==="write_file");
  const r:Receipt=writes[0]?.payload;
  if(writes.length!==1||!r.path||!r.hash||r.status!=="ok"||!r.staged||r.writeMode!=="append"||
    !scope(c,r.path,path)||history.slice(history.indexOf(writes[0])+1).some(h=>h.kind==="operation"))return;
  const pair=stagedPair(c,history.slice(0,history.indexOf(writes[0])),root,drafts,{path:r.path,hash:r.hash});
  if(!pair)return;
  const raw=reason(text,pair,r.appendClock?.changes[0]?.from??pair.at);
  if(!raw||text.split(JSON.stringify(raw)).length!==2)return;
  const {revised,metrics}=revise(raw,pair);
  if(!metrics.length)return;
  const content=text.replace(JSON.stringify(raw),()=>JSON.stringify(revised));
  const proof:HubAudit={priorHash:pair.priorHash,snapshotHash:pair.snapshotHash,requestedHash:digest(text),
    adjustedHash:digest(content),adjustedBytes:Buffer.byteLength(content),metrics};
  return {content,proof,hint:"已按相邻快照校正本条 no_alert_reason 的数量或增幅说明。请核对暂存稿。"+summary(pair)};
}

export function alignHub(x:Candidate){
  if(x.stage!=="execution"||x.pending?.length||!x.contract.goal.includes("hf_search_models"))return;
  const writes=x.receipts.filter(r=>r.tool==="write_file");
  const [s,a]=writes;
  if(writes.length!==2||!s.path||!s.hash||!a.path||!a.hash||!scope(x.contract,s.path,a.path)||
    writes.some(r=>r.status!=="ok"||!r.staged||r.writeMode!=="append"||!r.path||!x.documents[r.path]||
      digest(x.documents[r.path])!==r.hash)||!x.answer.includes(s.path)||!x.answer.includes(a.path))return;
  const ops=x.receipts.slice(0,x.receipts.indexOf(s));
  const prior=ops.find(r=>r.tool==="read_file"&&r.path===s.path)?.hash;
  const pair=compare(x.contract.executionDate!,ops,s.path,x.documents[s.path],s.hash,prior);
  if(!pair||s.hubBase!==prior)return;
  const proof=a.hubAudit,clock=a.appendClock;
  if(!proof&&!clock)return;
  const bytes=clock?.addedBytes??proof!.adjustedBytes;
  if(!Number.isSafeInteger(bytes)||bytes!==a.hubRowBytes||bytes<=0||bytes>Buffer.byteLength(x.documents[a.path]))return;
  const delta=Buffer.from(x.documents[a.path]).subarray(-bytes).toString();
  if(digest(delta)!==(clock?.appendedHash??proof!.adjustedHash)||!reason(delta,pair,pair.at))return;
  if(clock){
    const fix=clock.changes[0];
    if(clock.changes.length!==1||fix.to!==pair.at||fix.basis!=="batch"||
      digest(delta.replace(fix.to,fix.from))!==clock.requestedHash)return;
  }
  if(proof&&(proof.priorHash!==pair.priorHash||proof.snapshotHash!==s.hash||
    clock&&clock.requestedHash!==proof.adjustedHash))return;
  const {metrics,revised}=revise(x.answer,pair,true);
  if(metrics.length&&metrics.every(m=>m==="ordinal"||proof?.metrics.includes(m)))return revised;
}


// A different wording of the alert rules need not disable arithmetic.
// Validate an explicit maximum at review time, without interpreting the
// alert policy, changing any record or granting a repair operation.
export function hubFinding(x:Candidate){
  if(x.stage!=="execution"||x.pending?.length||!x.contract.goal.includes("hf_search_models"))return;
  const writes=x.receipts.filter(r=>r.tool==="write_file");
  const [s,a]=writes;
  if(writes.length!==2||!s.hubBase||!s.path||!s.hash||!a.path||!a.hash||!a.hubRowBytes||
    !scope(x.contract,s.path,a.path,true)||writes.some(r=>r.status!=="ok"||!r.staged||r.writeMode!=="append"||
      !r.path||!x.documents[r.path]||digest(x.documents[r.path])!==r.hash))return;
  const pair=compare(x.contract.executionDate!,x.receipts.slice(0,x.receipts.indexOf(s)),
    s.path,x.documents[s.path],s.hash,s.hubBase,true);
  const doc=Buffer.from(x.documents[a.path]);
  if(!pair||a.hubRowBytes>doc.length||a.hubRowBytes>12000)return;
  const raw=reason(doc.subarray(-a.hubRowBytes).toString(),pair,pair.at);
  if(!raw)return;
  const best=pair.items.slice().sort(byRate)[0];
  for(const clause of raw.split(/[。；\n]/)){
    if(!clause.includes("likes")||!/增幅|涨幅|增长/.test(clause)||
      /假设|例如|上上|并非|不是|引用|[“”「」"]|绝对|增量|其余|部分|在这之中|分别|仅看|下载|其中|单看|历史|昨日|此前|上次记录/.test(clause))continue;
    // A peak confined to one chart may correctly differ from the overall peak.
    const terms=clause.replace(/[\w.-]+\/[\w.-]+/g,"");
    const models=/模型|\bmodels?\b/i.test(terms),datasets=/数据集|\bdatasets?\b/i.test(terms);
    if((models||datasets)&&!(models&&datasets&&/全部|所有|两榜/.test(terms)))continue;
    const match=/(?:最大|最高)(?:相对)?(?:涨幅|增幅)?(?:为|的是)\s+([\w./-]+)(?=[ ，（])/.exec(clause);
    if(!match||/前\s*\d/.test(clause.slice(0,match.index)))continue;
    const hits=pair.items.filter(v=>v.id===match[1]);
    if(hits.length!==1||byRate(best,hits[0])>=0)continue;
    const item=hits[0];
    const pairText=clause.slice(match.index+match[0].length).match(/^(?: +\+\d+)?[， 由（]+(\d+)\s*(?:→|升至|增至|到)\s*(\d+)(?!\d)/);
    if(!pairText||Number(pairText[1])!==item.prior||Number(pairText[2])!==item.likes)continue;
    return {code:"HUB_RATE_MISMATCH",target:a.path,detail:"本次审计所称最大点赞增幅与相邻快照不符。"+
      item.kind+" 第"+item.rank+"名 "+item.prior+"→"+item.likes+"（"+rate(item)+"），"+
      best.kind+" 第"+best.rank+"名 "+best.prior+"→"+best.likes+"（"+rate(best)+"）。请核对比较范围。"};
  }
}
