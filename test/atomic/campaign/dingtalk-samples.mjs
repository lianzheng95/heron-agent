// Separate fixture setup, never imported by the read-only campaign or gateway.
// No account / destination override. The default action only queries the bound user.
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {binding} from '../connections.mjs';
import {getDingtalkAccessToken} from '../../../server/plugins/builtin/dingtalk-app.ts';

const {config,invalid,missing}=binding('19A');
assert(!invalid.length&&!missing.length&&config.unionId,'missing DingTalk binding');
const {unionId}=config;
const [mode='--check',date]=process.argv.slice(2);
assert(['--check','--create-eight'].includes(mode)&&process.argv.length<=4);
const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const day=date??today;
assert(/^\d{4}-\d\d-\d\d$/.test(day)&&!isNaN(Date.parse(day)));
const items=[
 ['北岸联调',-2,'09:00',30],['北岸回退',-1,'14:30',30],
 ['北岸文档',0,'10:30',10],['北岸备份',0,'23:50',30],
 ['北岸联调',1,'11:00',20],['北岸验收',2,'11:30',20],
 ['北岸清点',3,'16:00',10],['北岸复盘',0,null,20]
].map(([subject,offset,hm,priority],i)=>{
 const sourceId='heron-test-'+day+'-'+(i+1);
 const dueTime=hm?Date.parse(day+'T'+hm+':00+08:00')+offset*86400000:undefined;
 const url='https://todo.dingtalk.com/';
 return {sourceId,subject,priority,dueTime,creatorId:unionId,executorIds:[unionId],isOnlyShowExecutor:true,
   description:'Heron 测试样本 '+sourceId,detailUrl:{appUrl:url,pcUrl:url},notifyConfigs:{dingNotify:'0'}};
});
async function post(read,body){
 const token=await getDingtalkAccessToken(config);
 const base='https://api.dingtalk.com/v1.0/todo/users/'+encodeURIComponent(unionId);
 const url=base+(read?'/org/tasks/query':'/tasks?operatorId='+encodeURIComponent(unionId));
 const resp=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),
  headers:{'content-type':'application/json','x-acs-dingtalk-access-token':token},body:JSON.stringify(body)});
 const r=await resp.json();
 if(!resp.ok||r.code&&String(r.code)!=='0'){
   const code=/^[a-zA-Z.0-9_]{1,55}$/.test(r.code??'')?r.code:'API_error';
   const scope=r.accessdenieddetail?.requiredScopes??r.accessDeniedDetail?.requiredScopes;
   console.error('DingTalk',resp.status,code,Array.isArray(scope)?scope.filter(x=>/^[a-z.]+$/i.test(x)):[]);
   throw Error('request rejected');
 }
 return r;
}
async function list(){
 const r=await post(true,{isDone:false});
 assert(Array.isArray(r.todoCards));
 return {rows:r.todoCards,total:r.totalCount};
}
const same=(r,t)=>r.subject===t.subject&&(!r.isDone)&&(r.sourceId===t.sourceId||
  (t.dueTime?(Number(r.dueTime)===t.dueTime):!Number(r.dueTime)));
function status({rows,total}){
 const hits=items.map(t=>rows.find(r=>same(r,t)));
 const found=hits.filter(Boolean);
 const known=rows.filter(r=>items.some(t=>t.subject===r.subject));
 console.log(JSON.stringify({day,returned:rows.length,total,known:known.length,matched:found.length,
  unique:new Set(found.map(r=>r.taskId??r.id).filter(Boolean)).size,
  assigned:found.filter(r=>r.executorIds?.includes(unionId)).length,
  declaredPriority:hits.filter((r,i)=>r&&r.priority===items[i].priority).length,
  missing:hits.flatMap((r,i)=>r?[]:[i+1])}));
}
try{
 const before=await list();
 status(before);
 if(mode==='--create-eight'){
   assert(day===today&&date===today,'explicit local day required for writes');
   assert(before.total<=before.rows.length,'partial page');
   for(const [i,item] of items.entries()){
     if(before.rows.some(r=>same(r,item)))continue;
     const result=await post(false,item);
     assert(result.id||result.taskId,'missing receipt');
     console.log('created',i+1);
     await delay(650);
   }
   await delay(1200);
   status(await list());
 }
}catch(e){
 console.error('Stopped safely. Check account, access, receipts and date before continuing.',e.name);
 process.exitCode=1;
}
