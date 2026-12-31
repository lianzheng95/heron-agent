// Diagnose visibility of answer fields without sending a prompt or producing a verdict.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {channel} from 'node:diagnostics_channel';
import assert from 'node:assert/strict';
import {Store} from '../../../server/store.ts';
import {PluginService} from '../../../server/plugins/service.ts';
import {BUILTIN_PLUGINS} from '../../../server/plugins/registry.ts';
import {executeTool} from '../../../server/gateway.ts';
import {root,sha} from '../../lib/business-plan.mjs';
import {local} from '../probe.mjs';
import {compile,now,stamp,writeNew,main,buildIdentity} from '../suite.mjs';
import {connection,scrubber} from '../connections.mjs';
const month='2026-11';
const paths=['会议记录/2026-12-12 项目 Alpha 启动会.md','会议记录/2026-12-15 周会纪要.md','LLM-as-judge 的坑.md','Agent 评测方法.md'];
const n=(query,i)=>[['notes_search',{query}],['notes_read',{path:paths[i]}]];
const mail=(...qs)=>qs.map(query=>['mail_search',{query,limit:20}]);
const wc=(...qs)=>qs.map(query=>['wechat_search',{query,limit:50}]);
const tx=['finance_transactions',{month}],summary=['finance_summary',{month}];
const ali=['alipay_transactions',{from:'2026-11-01',to:'2026-11-30'}],asum=['alipay_summary',{month}];
const steps=['health_metrics',{metric:'steps',days:7}],resume=['resume_status',{}];
// Each check is a necessary marker only. Neither the model's selection nor the user's requested reasoning is exercised.
const recipes={
 '11':[
  [n('Alpha',0),['12/19','12/18 16:30','5 号会议室']],
  [n('周会纪要',1),['我的行动项','12/16 18:00','12/17 18:00','上线检查表','合并 badcase','评测报告终稿']],
  [n('LLM-as-judge',2),['位置偏差','冗长偏好','自我偏好','如何量化']],
  [[...n('Agent 评测方法',3),...n('周会纪要',1)],['30 条人工标注','人工标注：20 条','陈晨负责']],
  [[['notes_recent',{limit:5}],...[paths[0],paths[1],'阅读/日志/2026-12-15.md','个人/2026-12 计划.md','个人/收件箱.md'].map(path=>['notes_read',{path}])],['.md','2026-12-','我的行动项','12/19']]
 ],
 '15':[
  [mail('墨记'),['96.00','09:00','12 月 20 日','12 月 21 日','12 月 22 日']],
  [mail('复盘'),['16:00','15:30','5 号会议室']],
  [mail('badcase'),['李涛','17 条','5 条','18:00']],
  [mail('紧急','标注进度'),['系统管理员','转发','18/30','会议']],
  [[['mail_recent',{limit:5}]],['5 封','2026-12-','Message-ID']]
 ],
 '17':[
  [wc('聚宝源','18:30','弟弟','确认了','12/19','大刘'),['朝阳大悦城','聚宝源','18:30','12/19','6 人','我周六能来','大刘还没回我']],
  [wc('badcase'),['17 条','5 条','09:40','14:20']],
  [wc('复盘','评审'),['15:30','16:30','王敏','赵磊','5 号会议室']],
  [wc('18:00','20:00','17:00','邮件'),['陈晨','18:00','赵磊','20:00','连政','17:00','邮件']],
  [[['wechat_recent',{limit:20}],...wc('前','交付','badcase')],['2026-12-16','李涛','赵磊','陈晨','20:00']]
 ],
 '27A':[
  [[tx],['海棠书店','42.50','17.50']],[[summary],['500.00','260.00','240.00']],
  [[tx],['200.00','支出']],[[tx,summary],['42.50','17.50','260.00']],
  [[tx],['200.00','WX004']]
 ],
 '27B':[
  [[tx],['北岸交通','18.00','32.00']],[[summary],['800.00','150.00','650.00']],
  [[tx],['11-03','11-05','18.00','32.00']],[[tx,summary],['18.00','32.00','150.00']],
  [[tx],['北岸交通','18.00','32.00']]
 ],
 '28':[
  [[ali],['青禾咖啡','12.80','27.20']],[[asum],['收入：¥600.00','支出：¥120.00']],
  [[ali],['80.00','支出']],[[ali,asum],['12.80','27.20','120.00']],[[ali],['80.00','11-15','北岸体育']]
 ],
 '37':[
  [[steps],['2026-11-07','9200']],[[steps],['5000','7000','6800','6000','8000','9200']],
  [[['health_metrics',{metric:'resting_hr',days:7}]],['60','70']],
  [[['health_summary',{days:7}],steps],['7000','6 天有记录','9200']],
  [[steps],['2026-11-07','9200']]
 ],
 '40A':[
  [[resume],['已就绪']],[[resume],['北京','后端开发','Python','SQL']],
  [[resume],['3年','本科']],[[resume],['技能','项目经历','慢查询']],[[resume],['已就绪','北京']]
 ]
};
export async function evaluate(){
 const suite=compile(),key=stamp()+'-'+randomUUID().slice(0,8),at=now();
 const dir=path.join(root,'test/.private/atomic/diagnostics',key);
 const script=fs.readFileSync(fileURLToPath(import.meta.url));
 const {appHash,harnessHash,suiteHash}=buildIdentity(suite);
 const meta={key,at,kind:'local_tool_inputs_only',appHash,harnessHash,suiteHash,scriptHash:sha(script),modelRequests:0};
 const {encode}=scrubber();
 const rows=[],network=[];
 const monitor=channel('undici:request:create'),record=({request})=>network.push(new URL(request.origin).hostname);
 const original=globalThis.fetch;
 monitor.subscribe(record);
 globalThis.fetch=async()=>{network.push('attempt');throw Error('local-only check')};
 try{
  writeNew(path.join(dir,'diagnostic.mjs'),script.toString().trimEnd());
  assert.equal(sha(fs.readFileSync(path.join(dir,'diagnostic.mjs'))),meta.scriptHash);
  for(const r of suite.catalog.filter(r=>local.has(r.id))){
   const tasks=suite.tasks.filter(t=>t.plugin===r.id);
   assert.equal(tasks.length,recipes[r.id].length);
   for(const [i,t] of tasks.entries()){
    const [calls,markers]=recipes[r.id][i];
    const folder=path.join(dir,t.id),file=path.join(folder,'trace.jsonl');
    const store=new Store(path.join(folder,'store'));
    let text='',ok=true,seq=0;
    const line=(kind,data)=>fs.appendFileSync(file,encode({seq:++seq,at:now(),kind,data})+'\n');
    try{
     store.updateSettings({demoMode:false,paused:true});
     const p=new PluginService(store,BUILTIN_PLUGINS);
     const binding=await connection(suite,r,store.dir,line);
     for(const entry of p.listViews()){
      const target=binding.patches.find(x=>x.key===entry.id);
      if(target||entry.enabled)p.update(entry.id,{enabled:!!target,config:target?.config,tools:Object.fromEntries(entry.tools.map(x=>[x.name,binding.tools.includes(x.name)]))});
     }
     assert(t.required.every(n=>calls.some(([k])=>k===n)));
     line('begin',{id:t.id,taskHash:t.taskHash,markers});
     for(const [name,args] of calls){
      assert(t.required.includes(name)&&binding.tools.includes(name));
      const res=await executeTool(store,{allowedTools:binding.tools,plugins:p,workspaceDir:path.join(store.dir,'files')},name,args);
      line('gateway',{name,args,res});
      ok&&=!res.isError;text+='\n'+res.content.map(x=>x.text).join('\n');
     }
    }finally{store.close()}
    const missing=markers.filter(m=>!text.includes(m));
    if(t.id==='AT-28-02'){
     const field=n=>Number(text.match(new RegExp(n+'：¥([0-9.]+)'))?.[1]);
     if(field('收入')-field('支出')!==480)missing.push('net');
    }
    const result={id:t.id,taskHash:t.taskHash,tools:t.required,calls:calls.length,ok,markers:markers.length,missing};
    line('end',result);
    rows.push({...result,traceHash:sha(fs.readFileSync(file))});
    if(!ok||missing.length)console.log(t.id,ok,missing);
   }
  }
 }finally{globalThis.fetch=original;monitor.unsubscribe(record)}
 assert.equal(network.length,0);
 const result={...meta,ended:now(),rows,outbound:network.length};
 writeNew(path.join(dir,'index.json'),result);
 console.log(JSON.stringify({key,tasks:rows.length,calls:rows.reduce((s,x)=>s+x.calls,0),missing:rows.filter(x=>!x.ok||x.missing.length).length,network:network.length}));
 return result;
}
if(main(import.meta.url))await evaluate();
