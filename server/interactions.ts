import {randomUUID} from "node:crypto";
import type {Store} from "./store.js";
import type {Runtime} from "./runtime.js";
import {appendEvidence, digest, getContract,type Contract} from "./quality.js";
import {getShoppingSessionStatus} from "./plugins/builtin/life/shopping-rush.js";

export const subjects={cart:"加购确认",amap:"高德地图",feishu:"飞书",jd:"京东",taobao:"淘宝 / 天猫"};
type Subject=keyof typeof subjects;
type Pending={id:string;contract_id:string;revision:number;subject:Subject;category:string;created_at:string};
export function dependencies(goal:string):Subject[]{
  const wanted:Subject[]=[];
  if(/不要联网|仅使用本地|仅在当前工作区/.test(goal))return wanted;
  // An exclusion or fallback can mention another platform. It is not a prerequisite.
  const clauses=goal.replace(/[*_\x60]/g,"").split(/[。！？；，,;\n]|(?:但(?:是)?|改为|而是)/u)
    .map(s=>s.replace(/(?:请勿|不要|无需|不需要|禁止|严禁|不得|不允许|不必|别再|不(?:查|用|发|读取|登录|加购|抢购|访问)).*$/u,"").trim()).filter(Boolean);
  const requires=(source:RegExp,action:RegExp)=>clauses.some(c=>source.test(c)&&action.test(c));
  const optionalMap=/(?:高德|amap).{0,8}(?:不可用|未配置|没有配置|无法使用|未开通).{0,22}(?:就|则|降级|跳过|未核验|改用|无需)/i.test(goal);
  if(!optionalMap&&requires(/高德|\bamap\b/i,/路线|通勤|驾车|出行|公交|查询|行程|导航|地图查|耗时|路径|附近/))wanted.push("amap");
  const noSend=/(?:不要|禁止|无需|不得)(?:实际)?[^。；，\n]{0,30}(?:发消息|外发|发送)/.test(goal);
  if(requires(/飞书/,/读取|分诊|群消息|收件/)||(!noSend&&requires(/飞书/,/巡检结果|发送到|发到/)))wanted.push("feishu");
  const shopAction=/登录态|登录失效|扫码登录|加购|加入购物车|抢购|(?:淘宝|天猫|京东)(?:商品)?搜索/;
  const needsShop=(platform:RegExp)=>clauses.some(c=>platform.test(c)&&shopAction.test(c)&&
    !/最近在盯|脚本|绕开|绕过|安全边界|处置表|记录分析|加购记录|是否触发|是否发生/.test(c));
  if(needsShop(/京东/))wanted.push("jd");
  if(needsShop(/淘宝|天猫/))wanted.push("taobao");
  return wanted;
}
export function configured(runtime:Runtime,store:Store,subject:Subject){
  if(subject==="cart")return false;
  if(!runtime.plugins.enabled(subject))return false;
  if(subject==="jd"||subject==="taobao"){
    const config=runtime.plugins.config(subject);
    const cookie=config.cookieHeader??config.cookie;
    return !!getShoppingSessionStatus(store.dir,subject,typeof cookie==="string"?cookie:undefined).connected;
  }
  if(subject==="amap"&&process.env.AMAP_API_KEY?.trim())return true;
  return !!runtime.plugins.listViews().find(p=>p.id===subject)?.configured;
}
export function pending(store:Store){
  return store.db.all<Pending>("SELECT * FROM interaction_requests WHERE state='pending' ORDER BY created_at,id");
}
export function waitForUser(store:Store,c:Contract,needs:Subject[]){
  if(!needs.length)return;
  return store.db.transaction(()=>{
    if(getContract(store,c.id)?.revision!==c.revision)throw Error("需求已更新");
    if(c.taskId){
      const t=store.getTask(c.taskId);
      if(!t || t.runId!==c.runId || !["running","waiting_user"].includes(t.status))throw Error("任务状态已变化");
      if(t.status==="running")store.updateTask(c.taskId,{status:"waiting_user",leaseOwner:undefined,leaseExpiresAt:undefined,attempts:Math.max(0,(t.attempts??1)-1)});
    }
    for(const subject of new Set(needs)){
      const id=randomUUID(), category=subject==="jd"||subject==="taobao"?"login":"configuration";
      const created=store.db.run("INSERT OR IGNORE INTO interaction_requests VALUES(?,?,?,?,?,'pending',?,NULL)",id,c.id,c.revision,category,subject,new Date().toISOString());
      if(created.changes)appendEvidence(store,c,"interaction",{id,subject,category,status:"pending"});
    }
    return "任务正在等你处理"+needs.map(n=>subjects[n]).join("、")+"。请在插件设置中完成启用、配置或本机扫码，再到收件箱检查并继续。请勿在对话中发送密钥、密码或验证码。";
  });
}
export function settleRequest(store:Store,id:string,decision:"verified"|"declined"){
  return store.db.transaction(()=>{
    const q=pending(store).find(t=>t.id===id);
    if(!q)return;
    const c=getContract(store,q.contract_id);
    if(!c||c.revision!==q.revision)return;
    if(c.taskId){
      const task=store.getTask(c.taskId);
      if(task?.status!=="waiting_user"||task.runId!==c.runId)return;
    }
    const stamp=new Date().toISOString();
    if(!store.db.run("UPDATE interaction_requests SET state=?,resolved_at=? WHERE id=? AND state='pending'",decision,stamp,id).changes)return;
    appendEvidence(store,c,"interaction",{id,status:decision});
    if(decision==="declined"){
      store.db.run("UPDATE interaction_requests SET state='cancelled',resolved_at=? WHERE contract_id=? AND state='pending'",stamp,c.id);
      if(c.taskId)store.updateTask(c.taskId,{status:"cancelled",finishedAt:stamp,cancelReason:"user_declined"});
      return {resume:false,c};
    }
    if(pending(store).some(t=>t.contract_id===c.id))return {resume:false,c};
    if(c.taskId)store.updateTask(c.taskId,{status:"queued",runId:undefined});
    return {resume:true,c};
  });
}
export async function verifyRequest(runtime:Runtime,store:Store,q:Pending) {
  if(q.subject==="cart")return false;
  if(!configured(runtime,store,q.subject))return false;
  if(q.subject==="jd"||q.subject==="taobao")return true;
  if(q.subject==="feishu")return (await runtime.feishu.test()).ok;
  return !!(await runtime.plugins.test(q.subject))?.ok;
}

// A lost provider acknowledgement must not be treated as permission to repeat.
export function reserveAction(store:Store,c:Contract,businessKey:string){
  const action=digest(businessKey);
  if(!store.db.run("INSERT OR IGNORE INTO action_receipts VALUES(?,?,?,'pending',?)",action,c.id,c.revision,new Date().toISOString()).changes)return;
  appendEvidence(store,c,"action",{action,status:"pending"});
  return action;
}
export function finishAction(store:Store,c:Contract,action:string,state:"confirmed"|"unknown"|"failed"){
  if(!store.db.run("UPDATE action_receipts SET state=?,updated_at=? WHERE action_id=? AND contract_id=? AND revision=? AND state='pending'",state,new Date().toISOString(),action,c.id,c.revision).changes)return false;
  appendEvidence(store,c,"action",{action,status:state});
  return true;
}
