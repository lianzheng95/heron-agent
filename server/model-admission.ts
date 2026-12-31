import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {testLedger} from "./test-spend.js";

// The business runner owns one private directory shared by all of its
// rounds, their worker processes, and their independent verification calls.
// Store only anonymous leases and cooldowns, never request or account data.
export const admissionPolicy = Object.freeze({
  version:"local-model-queue-3", maxActive:4, leaseMs:60_000, fundingWaitMs:100_000,
  meteredReviewMinMs:20_000,
  throttleMs:5_000, reducedMs:60_000, unavailableMs:120_000,
});
const policy=admissionPolicy;
type State={pause:number;reduced:number;unavailable:number};
export class Admission {
  private readonly db:DatabaseSync;
  constructor(file:string){
    this.db=new DatabaseSync(file);
    this.db.exec("PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS slots(id TEXT PRIMARY KEY, expires INTEGER NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS pressure(id INTEGER PRIMARY KEY,pause INTEGER,reduced INTEGER,unavailable INTEGER);"+
      "INSERT OR IGNORE INTO pressure VALUES(1,0,0,0)");
  }
  close(){this.db.close();}
  unavailable(now=Date.now()){
    return (this.db.prepare("SELECT unavailable FROM pressure WHERE id=1").get() as {unavailable:number}).unavailable>now;
  }
  report(status:402|429,now=Date.now()){
    if(status===402)this.db.prepare("UPDATE pressure SET unavailable=max(unavailable,?) WHERE id=1").run(now+policy.unavailableMs);
    else this.db.prepare("UPDATE pressure SET pause=max(pause,?), reduced=max(reduced,?) WHERE id=1").run(now+policy.throttleMs,now+policy.reducedMs);
  }
  take(id:string,now=Date.now()){
    // A busy queue should not take a writer lock for every polling worker.
    // This read can only defer admission. The transaction rechecks the limit.
    const hint=this.db.prepare("SELECT pause,reduced,unavailable,(SELECT COUNT(*) FROM slots WHERE expires>?) AS used FROM pressure WHERE id=1").get(now) as State & {used:number};
    if(hint.unavailable>now)throw Error("DeepSeek 402 后暂停新请求，尚未再次调用模型");
    if(hint.pause>now||hint.used>=(hint.reduced>now?1:policy.maxActive))return false;
    this.db.exec("BEGIN IMMEDIATE");
    try{
      this.db.prepare("DELETE FROM slots WHERE expires<=?").run(now);
      const state=this.db.prepare("SELECT * FROM pressure WHERE id=1").get() as State;
      if(state.unavailable>now)throw Error("DeepSeek 402 后暂停新请求，尚未再次调用模型");
      const max=state.reduced>now?1:policy.maxActive;
      const ok=state.pause<=now&&Number(this.db.prepare("SELECT count(*) n FROM slots").get()?.n)<max;
      if(ok)this.db.prepare("INSERT INTO slots VALUES(?,?)").run(id,now+policy.leaseMs);
      this.db.exec("COMMIT");
      return ok;
    }catch(e){this.db.exec("ROLLBACK");throw e;}
  }
  renew(id:string,now=Date.now()){
    return this.db.prepare("UPDATE slots SET expires=? WHERE id=? AND expires>?").run(now+policy.leaseMs,id,now).changes===1;
  }
  release(id:string){this.db.prepare("DELETE FROM slots WHERE id=?").run(id);}
  async acquire(signal?:AbortSignal,available?:()=>boolean,meteredReviewDeadline?:number,onWait?:()=>void){
    const id=randomUUID(),start=Date.now();
    let unfundedSince:number|undefined;
    let busySince:number|undefined;
    for(;;){
      signal?.throwIfAborted();
      checkReviewWindow(meteredReviewDeadline);
      const funded=!available||available();
      // Busy slots are renewable. Only an unresolved funding reservation
      // has a separate wait limit, since it might never be released.
      if(funded)unfundedSince=undefined;
      else if(Date.now()-(unfundedSince??=Date.now())>=policy.fundingWaitMs)
        throw Error("等待人民币预算预留超时，未调用模型");
      // A free model slot does not imply that the shared CNY ledger has
      // capacity. Wait here, before opening a stream. reserve() still checks
      // the hard limit atomically, including unresolved historical calls.
      let ready=false;
      try {
        ready=funded&&this.take(id);
        busySince=undefined;
      } catch(error) {
        // Only SQLITE_BUSY before acquiring a lease can be retried. Never
        // replay model traffic or release a charge with an unknown outcome.
        if((error as {errcode?:number})?.errcode!==5 || Date.now()-(busySince??=Date.now())>12_000)throw error;
      }
      if(ready){
        try{signal?.throwIfAborted();checkReviewWindow(meteredReviewDeadline);}
        catch(error){this.release(id);throw error;}
        break;
      }
      onWait?.();
      await delay(220+Math.floor(Math.random()*180),undefined,{signal});
    }
    const controller=new AbortController();
    const timer=setInterval(()=>{
      try{if(this.renew(id))return;}catch{ /* fail closed on a lost lease */ }
      controller.abort(Error("本地模型请求租约已失效"));
    },policy.leaseMs/3);
    timer.unref();
    return {waitMs:Date.now()-start,signal:signal?AbortSignal.any([signal,controller.signal]):controller.signal,
      release:()=>{clearInterval(timer);this.release(id);}};
  }
}
// Benchmark only. A timed-out remote review can leave an unresolved charge
// and stop unrelated observation windows. Do not turn a skipped check into
// acceptance, change the deadline, or release an existing reservation.
export function checkReviewWindow(deadline?:number,now=Date.now()){
  if(deadline!==undefined&&(!Number.isFinite(deadline)||deadline-now<policy.meteredReviewMinMs))
    throw Error("付费测试剩余时间不足以启动独立核验，未请求本次模型，保留未核验状态");
}
let shared:Admission|undefined;
export function testAdmission(provider:string){
  if(provider!=="deepseek"||process.env.HERON_TEST_MODEL_QUEUE!=="1")return;
  const queue=shared??=new Admission(path.resolve("test/.private/model-admission.sqlite"));
  const ledger=testLedger();
  return {
    acquire:(signal?:AbortSignal,deadline?:number,onWait?:()=>void)=>
      queue.acquire(signal,ledger?()=>ledger.canReserve():undefined,ledger?deadline:undefined,onWait),
    report:(status:402|429)=>queue.report(status),
    unavailable:()=>queue.unavailable()
  };
}
