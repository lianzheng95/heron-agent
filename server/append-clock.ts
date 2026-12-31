import {digest,type Contract,type Evidence,type Receipt} from "./quality.js";
import {localISO} from "./observation-time.js";

// This is only used on a new, unpublished append. No model-supplied
// timestamp, route description or payload is a source of clock authority.
type Fix={row:number;field:"observed_at"|"fetched_at";from:string;to:string;
  basis:"query"|"batch"|"event"|"query_error";operations:number[]};
export type AppendClock={requestedHash:string;appendedHash:string;addedBytes:number;changes:Fix[]};
type Row=Record<string,unknown>;
type Op={r:Receipt;index:number};
type Stamp={basis:Fix["basis"];time:string;operations:number[]};
const canonical=(s:unknown)=>typeof s==="string"?localISO(s):undefined;
const whole=(r:Receipt)=>r.status==="ok"&&!r.redacted&&!r.clipped&&r.excerpt&&
  digest(r.excerpt)===r.outputHash&&!!canonical(r.observedAt);

// Short labels are taken from the current contract, not from the log row.
// Store no additional address, URL or coordinate value in the receipt.
export function routeBinding(goal:string,args:Record<string,unknown>){
  const {origin,destination,mode}=args;
  if(!goal.includes("amap_route")||!goal.includes("observed_at")||
    typeof origin!=="string"||typeof destination!=="string"||origin===destination)return;
  const display=mode==="driving"?"驾车":mode==="transit"?"公共交通":undefined;
  if(!display)return;
  const labels=new Set<string>();
  for(const [,a,b] of goal.matchAll(/([\p{L}\d]{3,40})\s*→\s*([\p{L}\d]{3,40})/gu))
    if(a!==b&&origin.includes(a)&&destination.includes(b))labels.add(a+"→"+b);
  if(labels.size===1)return digest(JSON.stringify([display,[...labels][0]]));
}
function routeTime(row:Row,queries:Op[]):Stamp|undefined{
  if(row.status==="error"&&row.source==="amap_route"&&row.duration_min===null&&row.distance_km===null&&
    typeof row.route==="string"&&typeof row.mode==="string"){
    const key=digest(JSON.stringify([row.mode,row.route]));
    const routes=queries.filter(({r})=>r.tool==="amap_route");
    if(routes.some(({r})=>!r.routeBinding))return;
    const hits=routes.filter(({r})=>r.routeBinding===key);
    if(!hits.length||hits.some(({r})=>r.status!=="error"||!canonical(r.observedAt)||
      !/^高德地图 API 10021(?:（QPS 超限）)?$/.test(r.excerpt??"")))return;
    const last=hits.at(-1)!;
    if(hits.some(({r})=>r.observedAt!>last.r.observedAt!))return;
    return {basis:"query_error",time:last.r.observedAt!,operations:[last.index]};
  }
  if(row.source!=="amap_route"||!["驾车","公共交通","步行","骑行"].includes(String(row.mode))||
    typeof row.route!=="string"||row.status==="error"||typeof row.duration_min!=="number"||typeof row.distance_km!=="number")return;
  const points=row.route.split("→").map(v=>v.trim());
  if(points.length!==2||points.some(s=>s.length<3)||points[0]===points[1])return;
  const hits=queries.filter(({r})=>{
    if(r.tool!=="amap_route"||!whole(r))return false;
    const match=/^高德(驾车|公共交通|步行|骑行)路线：([^\n→]+) → ([^\n→]+)\n- 预计耗时：(\d+) 分钟\n- 距离：(\d+(?:\.\d+)?) km(?:\n|$)/.exec(r.excerpt!);
    return match&&match[1]===row.mode&&match[2].includes(points[0])&&match[3].includes(points[1])&&
      Number(match[4])===row.duration_min&&Number(match[5])===row.distance_km;
  });
  if(hits.length===1)return {basis:"query",time:hits[0].r.observedAt!,operations:[hits[0].index]};
}

function eventTime(row:Row,events:Row[],c:Contract,monitorId:string|undefined,queries:Op[]):Stamp|undefined{
  if(events.length!==1||!monitorId||queries.some(({r})=>!["meituan_search_links","dianping_search_links"].includes(r.tool)||!whole(r)))return;
  const e=events[0];
  if(e.monitorId!==monitorId||e.taskId!==c.taskId||!e.sourceId||typeof e.url!=="string"||
     !/^https:\/\/[^\s]+$/.test(e.url)||row.url!==e.url||!canonical(e.receivedAt)||!canonical(e.publishedAt)||
     Date.parse(String(e.publishedAt))>Date.parse(String(e.receivedAt))||
     Date.parse(String(row.observed_at))>=Date.parse(String(e.publishedAt)))return;
  return {basis:"event",time:String(e.receivedAt),operations:[]};
}

function batchTime(row:Row,ops:Op[],queries:Op[],goal:string,path:string):Stamp|undefined{
  // Both collections must be traceable to this run. Timestamp the
  // complete snapshot at the later of the two gateway responses.
  if(!/hf_search_models/.test(goal)||queries.length!==2||
    queries.some(({r})=>r.tool!=="hf_search_models"||!whole(r)))return;
  const operations=queries.map(q=>q.index);
  const time=queries.map(q=>q.r.observedAt!).sort().at(-1)!;
  if("models" in row||"datasets" in row){
    if(!goal.includes("快照"))return;
    for(const [field,name] of [["models","模型"],["datasets","数据集"]] as const){
      const hits=queries.filter(({r})=>r.excerpt!.startsWith("Hugging Face "+name+"检索结果"));
      if(hits.length!==1)return;
      const ids=Array.from(hits[0].r.excerpt!.matchAll(/^- ([\w./-]+) \(/gm),m=>m[1]);
      const records=row[field];
      if(!ids.length||new Set(ids).size!==ids.length||!Array.isArray(records)||records.length!==ids.length||
        records.some((v,i)=>v?.id!==ids[i]))return;
    }
  }else{
    // Only pair the audit row with a snapshot already staged in the same
    // attempt. Neither a prior run nor a second query can supply this time.
    if(!Array.isArray(row.alerts)||!("rules" in row)||!goal.includes("审计"))return;
    const writes=ops.filter(({r})=>r.tool==="write_file");
    if(writes.length!==1)return;
    const {r}=writes[0],prior=r.appendClock?.changes;
    if(!r.staged||r.path===path||r.status!=="ok"||r.writeMode!=="append"||prior?.length!==1||
       prior[0].basis!=="batch"||prior[0].to!==canonical(time)||prior[0].from!==row.fetched_at||
       prior[0].operations.join()!==operations.join())return;
  }
  return {basis:"batch",time,operations};
}

export function appendObservation(c:Contract,history:Evidence[],path:string,text:string,monitorId?:string){
  const goal=c.goal;
  if(!c.runId||c.runId!==c.id||!c.taskId||!c.executionDate||!path.endsWith(".jsonl")||
    !/追加/.test(goal)||!/observed_at|fetched_at/.test(goal)||text.length>36000||
    /示例数据|模拟写入|回填|补录|保留原时间|禁止修改|原样保留|发布时间为准|取整|精确到分钟|按分钟|仅到分钟|占位符|(?:请勿|不能|不许|禁止|不要|不得).{0,12}(?:校准|更正|替换|调整|改动|变更|改写|修改).{0,8}(?:时间|时刻|字段|原文|记录|_at)/.test(goal))return;
  const files=goal.match(/[\p{L}\d_./-]+\.jsonl(?![\w./-])/giu);
  if(!files?.includes(path))return;
  const ops:Op[]=history.filter(h=>h.kind==="operation").map((h,i)=>({r:h.payload,index:i+1}));
  if(ops.some(({r})=>r.tool==="write_file"&&r.path===path))return;
  const queries=ops.filter(({r})=>!["read_file","write_file","list_files"].includes(r.tool));
  const events=history.filter(h=>h.kind==="action"&&h.payload?.tool==="monitor_event").map(h=>h.payload);
  const lines=text.split(/(?<=\n)/);
  if(lines.length>20)return;
  const changes:Fix[]=[];
  const used=new Set<number>();
  for(const [i,line] of lines.entries()){
    const source=line.trim();
    if(!source)continue;
    let row:Row;
    try{row=JSON.parse(source);}catch{return;}
    // Require round-trip identity except whitespace outside strings.
    // Keep the original bytes, including formatting, around the one value.
    const compact=source.replace(/"(?:[^"\\]|\\.)*"|[ \t]+/g,s=>s.startsWith('"')?s:"");
    if(!row||typeof row!=="object"||Array.isArray(row)||JSON.stringify(row)!==compact||
      row.date!==c.executionDate||("observed_at" in row)===("fetched_at" in row))return;
    const field="fetched_at" in row?"fetched_at":"observed_at";
    const from=row[field];
    if(typeof from!=="string"||!/^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::00)?[+-]\d\d:\d\d$/.test(from)||
      from.slice(0,10)!==row.date||line.split(from).length!==2)continue;
    let stamp:Stamp|undefined;
    if(field==="fetched_at"&&lines.length===1&&/fetched_at\s*[=为：]\s*实际(?:采集|抓取|查询)时间/.test(goal))
      stamp=batchTime(row,ops,queries,goal,path);
    if(field==="observed_at"&&/observed_at\s*[=为：]\s*(?:实际)?查询时刻/.test(goal)&&goal.includes("amap_route"))
      stamp=routeTime(row,queries);
    if(field==="observed_at"&&lines.length===1&&/observed_at\s*[（(]ISO\s*时间[）)]/.test(goal)&&
      /每条新信息|每条新事件/.test(goal))
      stamp=eventTime(row,events,c,monitorId,queries);
    if(!stamp)continue;
    const to=canonical(stamp.time);
    if(!to||to.slice(0,10)!==row.date||to.slice(-6)!==from.slice(-6))continue;
    const delta=Date.parse(to)-Date.parse(from);
    if(!Number.isFinite(delta)||Math.abs(delta)>300000||Math.abs(delta)<1000)continue;
    // A minute-only value in the same minute is already correct at its
    // stated precision. Don't rewrite a sensible lower precision report.
    if(from.length===22&&to.slice(0,16)===from.slice(0,16))continue;
    if(stamp.operations.some(n=>used.has(n)))return;
    for(const n of stamp.operations)used.add(n);
    lines[i]=line.replace(from,to);
    changes.push({row:i+1,field,from,to,basis:stamp.basis,operations:stamp.operations});
  }
  if(!changes.length)return;
  const content=lines.join("");
  const proof:AppendClock={requestedHash:digest(text),appendedHash:digest(content),addedBytes:Buffer.byteLength(content),changes};
  const hint=changes.map(f=>"第"+f.row+"行 "+f.field+"="+f.to+"（"+
    (f.basis==="query"?"路线查询返回":f.basis==="query_error"?"该路线末次限流回执":f.basis==="event"?"事件入队":"本批查询全部返回")+"）").join("，");
  return {content,proof,hint:"网关已按本轮回执校准追加内容，"+hint+"。请按暂存版本核对，不要沿用原估计时间。"};
}

// A snapshot and its audit can share one explicit current timestamp.
// Check the full staged versions and the raw appended bytes independently.
// Never rewrite a historical comparison, another clock, or general prose.
export function alignSnapshot(x:import("./verifier.js").Candidate){
  if(x.stage!=="execution"||x.pending?.length||!x.answer.includes("fetched_at")||
    !/fetched_at\s*[=为：]\s*实际(?:采集|抓取|查询)时间/.test(x.contract.goal))return;
  const writes=x.receipts.filter(r=>r.tool==="write_file"&&r.status==="ok");
  if(writes.length!==2||writes[0].path===writes[1].path)return;
  const first=writes[0].appendClock?.changes[0];
  if(!first||first.basis!=="batch"||first.field!=="fetched_at")return;
  for(const r of writes){
    const proof=r.appendClock;
    if(!r.path||!r.staged||r.writeMode!=="append"||!proof||proof.changes.length!==1||
      JSON.stringify(proof.changes[0])!==JSON.stringify(first))return;
    const body=x.documents[r.path];
    if(!body||digest(body)!==r.hash||!Number.isSafeInteger(proof.addedBytes)||proof.addedBytes<=0||
      proof.addedBytes>Buffer.byteLength(body))return;
    const delta=Buffer.from(body).subarray(-proof.addedBytes);
    if(digest(delta)!==proof.appendedHash||digest(delta.toString().replace(first.to,first.from))!==proof.requestedHash)return;
  }
  if(x.answer.split(first.from).length!==2||x.answer.split("fetched_at").length!==2)return;
  const line=x.answer.split(/\r?\n/).find(l=>l.includes(first.from));
  if(!line||!line.includes(writes[0].path!)||!line.includes(writes[1].path!)||
     !/快照已追加/.test(line)||/上次|前次|上一|旧版|原先|示例|此前|之前|对比|上轮|历史快照|引用|估计|错误|^\s*>/.test(line)||
     !line.split(first.from)[0].match(/fetched_at\s*(?:[=：:]\s*)?$/))return;
  return x.answer.replace(first.from,first.to);
}
