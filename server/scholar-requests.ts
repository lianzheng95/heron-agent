// Local to the control plane. Public arXiv reads use one queue, including
// concurrent tools in different conversations. A local pause is not a new 429.
import timers from "node:timers/promises";
export type PaperResult={body:string;error?:boolean};
export type PaperRetry=(args:Record<string,unknown>,signal:AbortSignal)=>Promise<boolean>;

// Only opt in for a fresh, explicit paper selection. A request cap, timing
// condition or recovery policy belongs to the user, not the transport.
export function paperSelection(goal:string){
  return /\barxiv\b/i.test(goal)&&/论文/.test(goal)&&/(?:筛|挑|选|推荐|找出)/.test(goal)&&
    /(?:\d+|[一二三四五六七八九十几]+)\s*篇/.test(goal)&&
    !/限流|重试|重查|再查|再试|重复|等待|超时|立即|马上|立刻|尽快|失败|请求|429|秒|分钟|次|一遍|一轮|单轮|一回|限一|仅查|只查|一个查询|定时|监控|持续|每[天周月日]|retry|once|wait|timeout|request|attempt|single|limit\b/i.test(goal.replaceAll("首次提交日期","提交日期"));
}

// Share a single wait across a follow-up and an exact replay. A public
// provider's cooldown is global, but eligibility belongs to this turn.
export class PaperTurn {
  private throttled=false;
  private done=false;
  private calls=0;
  constructor(private remaining:()=>number,private active:()=>boolean,
    private wait:(ms:number,signal:AbortSignal)=>Promise<void>=(ms,signal)=>timers.setTimeout(ms,undefined,{signal})){}
  observe(error:boolean,body:string){
    this.calls++;
    if(!error)this.done=true;
    else if(/^arXiv HTTP 429(?:，已暂停进一步检索)?$/.test(body))this.throttled=true;
  }
  live(){return this.active()&&(!this.throttled||this.remaining()>0);}
  async recover(delay:number,signal:AbortSignal){
    // Leave time to read the response and produce a deliverable.
    if(this.calls!==1||this.remaining()<delay+45_000)return false;
    return await this.defer(delay,signal)&&this.remaining()>=45_000;
  }
  async defer(delay:number,signal:AbortSignal){
    // Respect longer Retry-After values by letting the normal queue refuse
    // the call. Leave room for the existing 25 s fetch deadline.
    if(this.done||!this.throttled||!(delay>0&&delay<=60_000)||this.remaining()<delay+25_000)return false;
    signal.throwIfAborted();
    if(!this.active())throw Error("检索授权已失效，未联网");
    this.done=true;
    await this.wait(delay,signal);
    signal.throwIfAborted();
    if(!this.active()||this.remaining()<25_000)throw Error("等待限流结束后会话已失效或剩余时间不足，未联网");
    return true;
  }
}

export class PaperQueue {
  private tail:Promise<void>=Promise.resolve();
  private pending=new Map<string,Promise<PaperResult>>();
  private resumeAt=0;
  private nextAt=0;
  cooldownMs(){return Math.max(0,this.resumeAt-this.now());}
  constructor(private now=()=>Date.now(),private wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))){}
  throttle(retryAfter:string|null){
    const now=this.now();
    const delay=retryAfter&&/^\d+$/.test(retryAfter)?Number(retryAfter)*1000:Date.parse(retryAfter??"")-now;
    this.resumeAt=Math.max(this.resumeAt,now+Math.max(60000,Number.isFinite(delay)?delay:0));
  }
  run(key:string,read:()=>Promise<PaperResult>,lookup:()=>string|undefined):Promise<PaperResult>{
    const cached=lookup();
    if(cached)return Promise.resolve({body:cached});
    const existing=this.pending.get(key);
    if(existing)return existing;
    const job=this.tail.then(async()=>{
      const hit=lookup(); // Another search may have populated this exact paper.
      if(hit)return {body:hit};
      const gap=this.nextAt-this.now();
      if(!this.cooldownMs()&&gap>0)await this.wait(gap);
      const remaining=Math.ceil(this.cooldownMs()/1000);
      if(remaining>0)return {body:"arXiv 暂停请求（上次 HTTP 429，剩余 "+remaining+" 秒，本次未联网）。请利用已返回的论文编号获取摘要或如实说明证据缺口。",error:true};
      this.nextAt=this.now()+3100;
      return read();
    }).finally(()=>{this.pending.delete(key);});
    this.tail=job.then(()=>{},()=>{});
    this.pending.set(key,job);
    return job;
  }
}

// Only filter a single required range. In a disjunction a paper may qualify
// via a different branch. Keep comparisons in UTC as in Atom published.
export function submittedRange(query:string){
  // A final AND date still applies when a separate group joins several
  // topics with OR. Never promote a date inside an optional branch.
  if(query.includes("\\"))return;
  const syntax=query.replace(/"[^"]*"/g,s=>" ".repeat(s.length));
  if(/"|\b(?:ANDNOT|NOT)\b|[!|]|-submittedDate:/i.test(syntax))return;
  const clauses=Array.from(syntax.matchAll(/\bsubmittedDate:\[(\d{8}(?:\d{4})?)\s+TO\s+(\d{8}(?:\d{4})?)\]/gi));
  if(clauses.length!==1)return;
  let depth=0,atDate=0,choice=false;
  for(const m of syntax.matchAll(/\(|\)|\bOR\b|\bsubmittedDate:/gi)){
    if(m[0]==="(")depth++;
    else if(m[0]===")"){if(--depth<0)return;}
    else if(m[0].toUpperCase()==="OR"){
      if(!depth)return;
      choice=true;
    }else atDate=depth;
  }
  if(depth)return;
  const before=syntax.slice(0,clauses[0].index).trim(),after=syntax.slice(clauses[0].index!+clauses[0][0].length).trim();
  if(choice&&(atDate||(before&&!/\bAND$/i.test(before))||(after&&!/^AND\b/i.test(after))))return;
  const [,from,to]=clauses[0];
  const stamp=(t:string)=>{
    const ms=Date.parse(t.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/,"$1-$2-$3T$4:$5:00Z"));
    if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,16).replace(/\D/g,"")!==t)
      throw Error("arXiv 提交日期范围无效");
    return ms;
  };
  const start=stamp(from.padEnd(12,"0")), end=stamp(to.length===8?to+"2359":to)+60000;
  if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)throw Error("arXiv 提交日期范围无效");
  return (iso:string)=>{const at=Date.parse(iso);return at>=start&&at<end;};
}

export function paperDiagnostic(status:string,name:string,output:string){
  if(status!=="error"||name!=="arxiv_search")return;
  if(/^arXiv HTTP [45]\d\d(?:，已暂停进一步检索)?$/.test(output))return output;
  if(/^arXiv 暂停请求（上次 HTTP 429，剩余 \d+ 秒，本次未联网）。/.test(output))return "arXiv 暂停请求（上次 HTTP 429，本次未联网）";
}

// Derive dates from the returned Atom entries, not from snippets or
// mentions of dates in titles. A full page alone cannot establish recall.
export function paperPageNotice(query:string,published:string[],limit?:number){
  if(!limit||!Number.isSafeInteger(limit)||limit<1||limit>20||published.length!==limit)return;
  const inRange=submittedRange(query);
  if(!inRange)return;
  const dates=published.filter(s=>/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(s)&&
    inRange(s)&&new Date(s).toISOString().slice(0,10)===s.slice(0,10)).map(s=>s.slice(0,10)).sort();
  if(!dates.length)return;
  const found=dates[0]===dates.at(-1)?dates[0]:dates[0]+" 至 "+dates.at(-1);
  return "本页达到 "+limit+" 条上限，范围内可核对的提交日期最早至最晚为 "+found+
    "。不能据此断言已查全。可缩小日期区间补查或说明覆盖限制。实际检索词与阅读筛选条件分开写，摘要截断时按编号查实再评价。";
}
