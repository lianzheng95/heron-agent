// Opt-in, isolated benchmark transport. One persistent account-wide envelope
// across runners, verifiers and task workers. Never store requests or keys.
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { StreamFunction, StreamOptions } from "@earendil-works/pi-ai";

// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/  2026-12-21.
// 1 unit = 1e-8 CNY. Always price at peak, even off-peak. Round up one
// full context (1 Mi) + max completion (384 Ki) to a 5.30 CNY hold.
export const cnyPolicy = Object.freeze({version:"flash-20261221-peak",model:"deepseek-flash",
  units:100_000_000, hit:4, miss:200, output:800, hold:530_000_000});
const rate=cnyPolicy;
// Opt-in only for new, explicitly bounded benchmark requests. Do not change
// previous reservations. The API's max_tokens includes reasoning. Reserve
// the full 1 Mi input at the miss rate PLUS the entire capped completion,
// rounded upwards to the nearest 0.10 CNY. Existing clients still use 5.30.
// https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/
const maxOutput=32768;
const bounded=Object.freeze({maxOutput,hold:Math.ceil((1048576*rate.miss+maxOutput*rate.output)/(rate.units/10))*(rate.units/10)});
const standard=Object.freeze({maxOutput:undefined,hold:rate.hold});
export function requestPolicy(){
  const opt=process.env.HERON_TEST_OUTPUT_LIMIT;
  if(opt===undefined)return standard;
  if(opt!==String(maxOutput))throw Error("未知的测试输出限制，未请求模型");
  return bounded;
}
// This private capability can only be used by the metered transport that
// enforces the limit on the outgoing JSON body.
const boundedRequest=Symbol("bounded completion");
export function limitCompletion(raw:string){
  const body=JSON.parse(raw);
  if(body?.model!==rate.model||body.n!==undefined&&body.n!==1||
    (body.tools!==undefined&&(!Array.isArray(body.tools)||body.tools.some((t:{type?:string})=>t?.type!=="function"))))
    throw Error("限定输出的计费请求只允许单个普通对话结果及本地函数工具");
  let limit=maxOutput;
  for(const value of [body.max_tokens,body.max_completion_tokens]){
    if(value==null)continue;
    if(!Number.isSafeInteger(value)||value<1)throw Error("无效的输出限制");
    limit=Math.min(limit,value);
  }
  delete body.max_completion_tokens;
  body.max_tokens=limit;
  return JSON.stringify(body);
}
type Bill={input:number;output:number;cacheWrite:number;cacheRead:number;totalTokens:number};
export function peakCost(u:Bill){
  if(![u.input,u.output,u.cacheWrite,u.cacheRead,u.totalTokens].every(x=>Number.isSafeInteger(x)&&x>=0)||
    u.output<1 || u.input+u.cacheRead+u.cacheWrite<1 ||
    u.input+u.output+u.cacheRead+u.cacheWrite!==u.totalTokens)return;
  const cost=(u.input+u.cacheWrite)*rate.miss+u.cacheRead*rate.hit+u.output*rate.output;
  return Number.isSafeInteger(cost)?cost:undefined;
}
export function ledgerFile(id:string){
  if(!/^[a-z0-9][a-z0-9-]{2,48}$/.test(id))throw Error("测试预算编号无效");
  return path.resolve("test/.private","budget-"+id+".sqlite");
}
export class SpendLedger {
  private db:DatabaseSync;
  readonly cap:number;
  constructor(file:string,createCny?:number|"meter-only"){
    if(createCny!==undefined&&createCny!=="meter-only"&&(!Number.isSafeInteger(createCny)||createCny<1||createCny>1_000_000))
      throw Error("测试预算无效");
    this.db=new DatabaseSync(file);
    try{
      this.db.exec("PRAGMA busy_timeout=4000");
      if(createCny!==undefined){
        this.db.exec("BEGIN IMMEDIATE; CREATE TABLE budget(version TEXT,cap INTEGER); "+
          "CREATE TABLE calls(id TEXT PRIMARY KEY,at INTEGER,stage TEXT,state TEXT,cost INTEGER,miss INTEGER,hit INTEGER,output INTEGER);");
        this.db.prepare("INSERT INTO budget VALUES(?,?)").run(rate.version,createCny==="meter-only"?0:createCny*rate.units);
        this.db.exec("COMMIT");
      }
      const budget=this.db.prepare("SELECT * FROM budget").get();
      if(budget?.version!==rate.version||!Number.isSafeInteger(budget.cap)||Number(budget.cap)<0)throw Error("测试预算版本不匹配");
      this.cap=Number(budget.cap);
    }catch(err){this.db.close();throw err;}
  }
  close(){this.db.close();}
  // Apply to all connections, including workers already running older snapshots.
  // This is a one-way restriction. An empty list seals the campaign.
  finishOnly(stages:string[]){
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const allowed=this.finishStages();
      const existing=new Set(this.summary().stages.map(row=>row.stage));
      if(stages.some(s=>!existing.has(s)||allowed&&!allowed.includes(s)))throw Error("仅可保留已经使用且尚未关闭的测试阶段");
      this.db.exec("CREATE TABLE IF NOT EXISTS finishing(stage TEXT PRIMARY KEY); DELETE FROM finishing;");
      const insert=this.db.prepare("INSERT INTO finishing(stage) VALUES(?)");
      for(const stage of stages)insert.run(stage);
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS finish_only BEFORE INSERT ON calls
        WHEN NOT EXISTS(SELECT 1 FROM finishing WHERE stage=NEW.stage)
        BEGIN SELECT RAISE(ABORT,'本轮已停止新增测试，未请求模型'); END;
        COMMIT;`);
    }catch(err){this.db.exec("ROLLBACK");throw err;}
  }
  finishStages():string[]|undefined{
    if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finishing'").get())
      return this.db.prepare("SELECT stage FROM finishing ORDER BY stage").all().map(row=>String(row.stage));
  }
  canReserve(){
    return this.cap===0||Number(this.summary().all!.committed)<=this.cap-requestPolicy().hold;
  }
  assertNewBatch(){
    if(this.finishStages())throw Error("本轮只允许已启动的任务收尾，未请求模型");
    if(!this.canReserve())
      throw Error("本轮人民币预算不足以预留下一次调用，未请求模型");
  }
  // While expansion is stopped, the same ledger may cover one controlled
  // comparison per decision. Claim atomically before any paid side effects.
  claimComparison(key:string){
    if(!/^[0-9a-f]{64}$/.test(key))throw Error("配对证据编号无效");
    this.db.exec("BEGIN IMMEDIATE");
    try{
      this.assertNewBatch();
      this.db.exec("CREATE TABLE IF NOT EXISTS comparisons(proof TEXT PRIMARY KEY)");
      if(!this.db.prepare("INSERT OR IGNORE INTO comparisons VALUES(?)").run(key).changes)
        throw Error("本轮已启动同一组对照，请先复核该轮结果，未请求模型");
      this.db.exec("COMMIT");
    }catch(error){this.db.exec("ROLLBACK");throw error;}
  }
  reserve(stage:string,mode?:typeof boundedRequest){
    if(!/^[a-z0-9-]{1,48}$/.test(stage))throw Error("测试阶段无效");
    const id=randomUUID(),hold=mode===boundedRequest?bounded.hold:rate.hold;
    // Zero is an explicitly created metering-only ledger. Keep outstanding
    // calls visible for reconciliation without blocking unrelated work.
    if(this.cap===0){
      this.db.prepare("INSERT INTO calls(id,at,stage,state,cost) VALUES(?,?,?,\x27held\x27,?)").run(id,Date.now(),stage,hold);
      return id;
    }
    // Conditional insert in one SQLite write statement. Holds never expire:
    // crash, disconnect and unknown usage all keep the maximum charge.
    const inserted=this.db.prepare("INSERT INTO calls(id,at,stage,state,cost) "+
      "SELECT ?,?,?,'held',? WHERE (SELECT coalesce(sum(cost),0) FROM calls)<=?")
      .run(id,Date.now(),stage,hold,this.cap-hold);
    if(!inserted.changes)throw Error("本轮人民币预算不足以预留下一次调用，未请求模型");
    return id;
  }
  settle(id:string,status:number|undefined,u?:Bill){
    const rejected=status===400||status===401||status===402||status===403||status===429;
    const cost=rejected&&!u?0:status===200&&u?peakCost(u):undefined;
    if(cost===undefined)return false;
    return this.db.prepare("UPDATE calls SET state=?,cost=?,miss=?,hit=?,output=? WHERE id=? AND state='held'")
      .run(rejected?"rejected":"billed",cost,u?u.input+u.cacheWrite:0,u?.cacheRead??0,u?.output??0,id).changes===1;
  }
  summary(){
    const sql="count(*) AS requests,sum(state='held') AS held,sum(state='rejected') AS rejected,"+
      "coalesce(sum(case when state='billed' then cost else 0 end),0) AS measured,"+
      "coalesce(sum(cost),0) AS committed,sum(miss) AS miss,sum(hit) AS hit,sum(output) AS output";
    return {policy:rate,cap:this.cap,all:this.db.prepare("SELECT "+sql+" FROM calls").get(),
      stages:this.db.prepare("SELECT stage,"+sql+" FROM calls GROUP BY stage ORDER BY stage").all()};
  }
}

let active:SpendLedger|undefined;
let activeFile:string|undefined;
export function testLedger(){
  const name=process.env.HERON_TEST_CNY_LEDGER;
  if(name===undefined&&!active)return;
  const file=name===undefined?undefined:ledgerFile(name);
  if(active&&activeFile!==file)throw Error("运行期间测试账本发生变化，未请求模型");
  if(!file||!existsSync(file))throw Error("指定测试账本不存在，未请求模型");
  activeFile=file;
  return active??=new SpendLedger(file);
}

// Only paid evaluation runners require a meter. Ordinary Heron sessions
// and offline inventory retain their existing unmetered local code paths.
export function requirePaidBatch(){
  const ledger=testLedger();
  if(!ledger)throw Error("付费测试必须指定 HERON_TEST_CNY_LEDGER，未请求模型");
  const stage=process.env.HERON_TEST_CNY_STAGE??"main";
  if(!/^[a-z0-9-]{1,41}$/.test(stage))throw Error("测试阶段或后台阶段无效，未请求模型");
  ledger.assertNewBatch();
  return ledger;
}

export function metered<T extends StreamOptions>(start:StreamFunction<"openai-completions",T>,
  ledger:SpendLedger,stage:string):StreamFunction<"openai-completions",T>{
  return (model,context,options)=>{
    if(model.provider!=="deepseek"||model.id!==rate.model||new URL(model.baseUrl).origin!=="https://api.deepseek.com")
      throw Error("本轮预算只支持指定 DeepSeek Flash 模型");
    const policy=requestPolicy();
    const id=ledger.reserve(stage,policy===bounded?boundedRequest:undefined);
    let sent=false,status:number|undefined;
    const transport:typeof fetch=async(input,init)=>{
      const url=new URL(input instanceof Request?input.url:String(input));
      if(sent||url.origin!=="https://api.deepseek.com"||!/^\/(?:v1\/)?chat\/completions$/.test(url.pathname)||
        typeof init?.body!=="string"||JSON.parse(init.body).model!==rate.model)throw Error("测试计费拒绝未知请求或重复发送");
      if(policy===bounded){
        const headers=new Headers(init.headers);
        headers.delete("content-length");
        init={...init,headers,body:limitCompletion(init.body)};
      }
      sent=true;
      const response=await fetch(input,{...init,redirect:"error"});
      status=response.status;
      return response;
    };
    const result=start(model,context,{...options,fetch:transport,maxRetries:0} as T);
    void result.result().then(m=>{
      const usage=m.stopReason==="error"||m.stopReason==="aborted"?undefined:m.usage;
      ledger.settle(id,status,usage);
    }).catch(()=>{ /* keep the hold if settlement fails */ });
    return result;
  };
}
