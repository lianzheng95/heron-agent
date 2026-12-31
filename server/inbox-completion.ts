import type {ControlEventBus} from "./sse.js";
import type {Task} from "./types.js";

// A normal progress inquiry must stay immediate. Only a turn requesting
// completion of its own inbox routing may wait on a local state transition.
export function needsInboxCompletion(goal:string){
  return /收件箱|\binbox\b/i.test(goal)&&/分派|路由|\broute\b/i.test(goal)&&
    /(?:确认|核实|核对|等待|等到|确保)[^。；\n]{0,56}(?:处理完成|全部完成|任务完成|任务均已完成|执行完毕|处理完毕)|\b(?:wait|verify|confirm)\b[^.\n]{0,70}\b(?:completed?|finished|done)\b/i.test(goal)&&
    !/(?:不必|无需|不用|不需要|不要|别|禁止|请勿|不得)[^。，；\n]{0,8}(?:等待|等到|确认|核实|核对)|只(?:需|要)?(?:看|查|返回|分派)|立即返回|(?:no need to|do not|don't)\s+(?:wait|verify|confirm)/i.test(goal);
}

export function wantsInboxEvidence(goal:string){
  return /收件箱|\binbox\b/i.test(goal)&&/引用原文|证据原文|逐条引用|引用正文|\bquote\b/i.test(goal)&&
    !/(?:不必|无需|不用|不需要|不要|别|禁止|请勿|不得|不可|不允许)[^。；\n]{0,20}(?:读|引用|显示|包含|摘录|原文|正文|摘要)|仅(?:看|列|显示)标题|只看标题|(?:do not|don't)\s+(?:quote|read)/i.test(goal);
}

interface Route {taskId:string;eventId:string;monitorId:string;sessionId:string}
export function matchesRoute(task:Task|undefined,route:Route):task is Task{
  return !!task&&task.triggerKind==="inbox_route"&&task.id===route.taskId&&
    task.originChatSessionId===route.sessionId&&task.eventId===route.eventId&&task.monitorId===route.monitorId;
}

export const inboxWaitMs=60_000;
export function waitAllowance(remaining:number){
  // Keep at least 15 seconds and a third of the remaining turn for preparing
  // artifacts and their independent review. One shared allowance per turn.
  return Math.floor(Math.max(0,Math.min(inboxWaitMs,remaining-15000,remaining*2/3)));
}

type Options={
  getTask:(id:string)=>Task|undefined;
  bus:ControlEventBus;
  active:()=>boolean;
  deferred:(monitorId:string)=>boolean;
  remaining:()=>number;
  stop:AbortSignal;
};

export class InboxCompletion {
  private readonly routes=new Map<string,Route>();
  private left=inboxWaitMs;
  private waiting=false;
  constructor(private readonly options:Options){}

  track(route:Route){
    if(this.routes.size>=30||!matchesRoute(this.options.getTask(route.taskId),route))return false;
    this.routes.set(route.taskId,route);
    return true;
  }

  listed(id:string,status?:string){
    const route=this.routes.get(id);
    if(!route||!this.options.active())return;
    const t=this.options.getTask(id);
    if(matchesRoute(t,route)&&t.status===status)return t;
  }

  async observe(signal?:AbortSignal){
    const {active,deferred,getTask,bus,stop,remaining}=this.options;
    if(!this.routes.size)return;
    const checkSignal=()=>{stop.throwIfAborted();signal?.throwIfAborted();};
    checkSignal();
    const batch=[...this.routes.values()];
    const relevant=new Set(batch.map(r=>r.taskId));
    const status=()=>{
      if(!active())throw Error("本轮分派已失效，请重新查询");
      let pending=0,blocked=0,other=0;
      for(const r of batch){
        const task=getTask(r.taskId);
        if(!matchesRoute(task,r))other++;
        else if(task.status==="queued"||task.status==="running"){
          if(deferred(r.monitorId))blocked++;
          else pending++;
        }else if(task.status!=="done")other++;
      }
      return {pending,blocked,other};
    };
    const cap=Math.min(this.left,waitAllowance(remaining()));
    if(!this.waiting&&cap>0&&status().pending){
      const started=Date.now();
      this.waiting=true;
      try{
        await new Promise<void>((resolve,reject)=>{
          const finish=(e?:unknown)=>{
            unsubscribe();
            clearTimeout(deadline);
            clearInterval(refresh);
            stop.removeEventListener("abort",onAbort);
            signal?.removeEventListener("abort",onAbort);
            if(e)reject(e);else resolve();
          };
          const check=()=>{
            try{checkSignal();if(!status().pending)finish();}
            catch(error){finish(error);}
          };
          const onAbort=()=>finish(Error("已停止等待分派结果"));
          const unsubscribe=bus.subscribe(e=>{
            if(e.type==="task_updated"&&relevant.has(String(e.data?.taskId))&&e.data?.status)check();
          });
          const deadline=setTimeout(()=>finish(),cap);
          // A task may be finished by another control process.
          const refresh=setInterval(check,2000);
          signal?.addEventListener("abort",onAbort,{once:true});
          stop.addEventListener("abort",onAbort,{once:true});
          check();
        });
      }finally{
        this.waiting=false;
        this.left=Math.max(0,this.left-Math.max(0,Date.now()-started));
      }
    }
    checkSignal();
    const {pending,blocked,other}=status();
    return {tracked:batch.length,pending,blocked,other};
  }
}
