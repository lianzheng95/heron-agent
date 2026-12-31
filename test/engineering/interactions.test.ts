import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {claimNextTask, reconcileTasks} from "../../server/queue.js";
import {openContract,getContract,evidence} from "../../server/quality.js";
import {dependencies,waitForUser,settleRequest,pending,reserveAction,finishAction} from "../../server/interactions.js";
import {cartCheck} from "../../server/cart-approval.js";
function fixture(t:any){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-wait-"));
 let db=new Store(dir);
 t.after(()=>db.close());
 const task=db.createManualTask({instruction:"使用高德查询通勤路线"});
 const claimed=claimNextTask(db,"test-owner")!;
 const contract=openContract(db,{id:claimed.runId!,taskId:task.id,runId:claimed.runId!,goal:task.instruction!});
 return {db,contract,id:task.id,reopen:()=>{db.close();db=new Store(dir);return db;}};
}
const queries:[string,string[]][]=[
 ["使用高德地图查询驾车路线",["amap"]],["用 AMAP 查看出行路线",["amap"]],["读取 IMAP 邮件及飞书群消息",["feishu"]],
    ["IMAP 收件箱分诊",[]],["读取飞书群消息",["feishu"]],["高德 Web 服务是什么",[]],
 ["淘宝扫码登录",["taobao"]],["京东检查登录态",["jd"]],["天猫抢购",["taobao"]],["淘宝京东加购",["jd","taobao"]],
 ["用京东公开页面比价",[]],["仅使用本地记录分析淘宝加购记录",[]],
 ["不要联网，整理高德路线",[]],["请帮我写一首诗",[]],["公开搜索资料",[]],["京东和淘宝比较",[]],["查看工作区内的销售订单",[]],["解释 IMAP",[]]
];
for(const [i,[goal,keys]] of queries.entries())test("dependency "+i+" "+goal,()=>assert.deepEqual(dependencies(goal),keys));
const scopes:[string,string[]][]=[
 ["读取日期及监控结果，不要发送邮件/飞书/任何站外消息",[]],
    ["读取 IMAP 邮件，不要发送到飞书群",[]],
 ["不要查淘宝，使用京东搜索，只读不要加购",["jd"]],
 ["请用淘宝搜索帮我查询，不要查京东、不要加购或下单",["taobao"]],
 ["请用高德查询路线（高德不可用就写未核验）",[]],
 ["不要实际加购，给出京东抢购安全边界",[]],
 ["把结果发到飞书群，整理安全处置表，不要实际加购/付款/发消息",[]],
 ["若京东/天猫登录失效，提醒我重新扫码",["jd","taobao"]],
 ["不要发邮件/Slack/飞书/webhook，读取巡检结果",[]],
 ["请勿发送消息，但是需要读取飞书群消息",["feishu"]],
 ["请查淘宝/京东搜索，不要加购",["jd","taobao"]],
 ["解释京东加购记录，不要扫码登录淘宝",[]]
];
for(const [i,[goal,keys]] of scopes.entries())test("dependency scope "+i,()=>assert.deepEqual(dependencies(goal),keys));
const item={platform:"jd",title:"test product",price:100,quantity:1,sku:"1"};
for(const [name,change] of Object.entries({price:{price:101},quantity:{quantity:2},sku:{sku:"2"},title:{title:"changed"},platform:{platform:"taobao"},missing:{price:undefined}})){
 test("approval bound to "+name,t=>{
   const {db}=fixture(t);const guard=cartCheck(db);
   assert.equal(guard(item),undefined);
   settleRequest(db,pending(db)[0].id,"verified");
   assert.equal(guard({...item,...change}),undefined);
   assert.equal(typeof guard(item),"function");
 });
}
for(const subject of ["jd","taobao","amap","feishu","cart"] as const) {
 test("durable wait "+subject,t=>{
   const {db,contract:c,id,reopen}=fixture(t);
   waitForUser(db,c,[subject]); waitForUser(db,c,[subject]);
   assert.equal(db.getTask(id)?.attempts,0);
   assert.equal(db.getTask(id)?.leaseOwner,undefined);
   assert.equal(claimNextTask(db,"other"),undefined);
   const live=reopen();assert.equal(pending(live).length,1);
   const q=pending(live)[0];
   assert.ok(settleRequest(live,q.id,"verified")?.resume);
   assert.equal(settleRequest(live,q.id,"verified"),undefined);
   assert.equal(claimNextTask(live,"other")?.attempts,1);
 });
 test("revision invalidates stale approval "+subject,t=>{
   const {db,contract:c}=fixture(t);
   waitForUser(db,c,[subject]);
   const q=pending(db)[0];
   openContract(db,{...c,goal:"用户撤销了要求"});
   assert.equal(settleRequest(db,q.id,"verified"),undefined);
   assert.equal(getContract(db,c.id)?.revision,2);
 });
}
for(const outcome of ["confirmed","unknown","failed"] as const)for(const reopenStore of [true,false])for(const cancel of [true,false]){
 test("action "+outcome+" reopen="+reopenStore+" cancel="+cancel,t=>{
  const {db,contract:c,reopen}=fixture(t);
  const action=reserveAction(db,c,"operation");
  assert.ok(action);
  if(!cancel)assert.ok(finishAction(db,c,action,outcome));
  const live=reopenStore?reopen():db;
  assert.equal(reserveAction(live,c,"operation"),undefined);
  if(!cancel)assert.equal(finishAction(live,c,action,"confirmed"),false);
  assert.equal(evidence(live,c).at(-1)?.payload.status,cancel?"pending":outcome);
 });
}
for(const choice of ["first","second","decline","cancel","expired","changed"] as const)for(const restart of [true,false]){
 test("resume scenario "+choice+" restart="+restart,t=>{
  const {db,id,contract:c,reopen}=fixture(t);
  waitForUser(db,c,["amap","feishu"]);
  const store=restart?reopen():db;
  const [a,b]=pending(store);
  assert.equal(pending(store).length,2);
  if(choice==="cancel"){
    const runtime=new Runtime(store,{autoBackup:false});
    runtime.cancelTask(id);runtime.stop();
  }else if(choice==="decline"){
    settleRequest(store,a.id,"declined");
    assert.equal(store.getTask(id)?.status,"cancelled");
  }else if(choice==="changed"){
    openContract(store,{...c,goal:"不再需要该任务"});
  }else if(choice==="expired"){
    reconcileTasks(store,new Date(Date.now()+86400000));
    assert.equal(store.getTask(id)?.status,"waiting_user");return;
  }else{
    assert.equal(settleRequest(store,choice==="first"?a.id:b.id,"verified")?.resume,false);
    assert.equal(store.getTask(id)?.status,"waiting_user");
    assert.equal(settleRequest(store,choice==="first"?b.id:a.id,"verified")?.resume,true);
    assert.equal(store.getTask(id)?.status,"queued");
  }
  assert.equal(pending(store).length,0);
  assert.equal(settleRequest(store,b.id,"verified"),undefined);
 });
}
