import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {root,json} from '../lib/business-plan.mjs';
import {main,stamp,compile,currentSuite,buildIdentity,now,writeNew,hash} from './suite.mjs';
import {allowed,readiness} from './connections.mjs';
import {archive,plan,freeze} from './run.mjs';
import {digest,checkSnapshot,auditEvidence,lines,firstAttempts,aggregate} from './audit.mjs';

const keyOf=m=>hash([m.appHash,m.harnessHash,m.suiteHash,m.node,m.provider,m.model,m.timezone]);
const dirs=kind=>{
 const base=path.join(archive,kind);
 return fs.existsSync(base)?fs.readdirSync(base).sort().filter(d=>/^\d{8}T\d+Z-[a-f0-9]+$/.test(d)).map(d=>path.join(base,d)):[];
};
const readRun=dir=>json(path.join(dir,'manifest.json'));
const labels={insufficient_sample:'原题样本不足',invalid_config:'测试配置格式错误',check_data:'样本待核对',receipt:'有回执',tool_error:'工具报错',prepared:'装配通过',source_isolation:'无法单源执行',
 test_account_or_fixture:'缺测试连接或样本',search_account:'缺独立搜索连接',shopping_session:'缺测试会话',
 disabled_tool:'必需工具禁用',credential:'凭据未就绪',adapter_pending:'未接入',no_query_tool:'无查询工具'};
const fmt=x=>x==null?'—':(x*100).toFixed(2)+'%';
const cell=s=>String(s??'').replaceAll('|','&#124;').replaceAll('\n',' ');
const tools=items=>items.join(' · ')||'—';
function probeLog(build){
 const entries=[];
 for(const dir of dirs('probes')){
  const m=readRun(dir),index=path.join(dir,'index.jsonl');
  if(!fs.existsSync(index)||m.appHash!==build.appHash||m.kind!=='gateway_preflight')continue;
  for(const r of lines(index)){
   const trace=path.join(dir,r.id,'trace.jsonl');
   assert(m.ids.includes(r.id)&&r.traceSha256===digest(trace));
   const log=lines(trace);
   assert.equal(log.at(-1).data.status,r.status);
   const rejected=m.key==='20261228T041249829Z-eb9fa3'||r.requests.some(q=>q.hostname==='api.deepseek.com');
   const msg=log.find(e=>e.kind==='gateway')?.data?.content?.[0]?.text??'';
   const note=rejected?'试运行混入后台请求，整批排除':
    r.id==='30'&&r.status==='tool_error'?'预检地址参数需修正':
    r.id==='18A'&&r.status==='tool_error'?'预检未向服务同步配置':
    /HTTP 429/.test(msg)?'HTTP 429':/HTTP 403/.test(msg)?'HTTP 403':
    msg.includes('非 JSON')?'非 JSON 响应':r.id==='31'&&msg.includes('→ 上海 ')?'含上海站，需逐条核对到达站':'';
   entries.push({key:m.key,appHash:m.appHash,harnessHash:m.harnessHash,suiteHash:m.suiteHash,id:r.id,
    status:r.status,started:r.started,tool:r.name,traceHash:r.traceSha256,excluded:rejected,note});
  }
 }
 return entries;
}
export function summarize(suite,build){
 const attempts=[],preps=[],runs=[],partial=[];
 for(const dir of dirs('runs')){
  const m=readRun(dir);
  if(m.appHash!==build.appHash)continue;
  const matched=keyOf(m)===keyOf(build);
  if(!matched&&m.phase!=='prepare')continue;
  const snapshot=checkSnapshot(dir,m);
  runs.push({runId:m.runId,phase:m.phase,appHash:m.appHash,harnessHash:m.harnessHash,suiteHash:m.suiteHash,
   versionKey:keyOf(m),exact:matched,closed:fs.existsSync(path.join(dir,'closed.json')),manifestHash:digest(path.join(dir,'manifest.json'))});
  for(const id of m.ids){
   const folder=path.join(dir,id);
   if(!fs.existsSync(path.join(folder,'result.json'))){
    const trace=path.join(folder,'trace.jsonl');
    if(fs.existsSync(trace)){
     const raw=fs.readFileSync(trace,'utf8').split(/\r?\n/);
     const submitted=raw.some(l=>l.includes('"kind":"submit"'));
     partial.push({id,runId:m.runId,phase:m.phase,submitted});
     if(m.phase==='run'&&submitted)attempts.push({id,runId:m.runId,started:m.started,submitted,status:'interrupted'});
    }
    continue;
   }
   const t=snapshot.tasks.find(x=>x.id===id);
   const a=auditEvidence(folder,t,m);
   if(m.phase==='prepare')preps.push({...a,matched});
   else attempts.push(a);
  }
 }
 const first=firstAttempts(attempts),probes=probeLog(build),latest=new Map(probes.filter(p=>!p.excluded).map(p=>[p.id,p]));
 const roster=plan(suite),tasks=suite.tasks.filter(t=>t.scope==='atomic');
 const rows=roster.map(({id,reason})=>{
  const r=suite.catalog.find(p=>p.id===id),cases=tasks.filter(t=>t.plugin===id);
  const prepared=preps.filter(a=>a.matched&&a.id===cases[0].id).at(-1)?.status;
  const probe=latest.get(id);
  return {...r,availableTools:allowed(r),reason,detail:suite.bindings.gaps[id]??(reason?suite.bindings.access[id]:''),
   prepared,probe:probe?.status,noteProbe:probe?.note,metrics:aggregate(cases,first)};
 });
 const groups={};
 for(const key of ['format','difficulty','mode','scope']){
  for(const v of new Set(tasks.map(t=>t[key])))groups[v]=aggregate(tasks.filter(t=>t[key]===v),first);
 }
 return {versionKey:keyOf(build),metrics:aggregate(tasks,first),groups,rows,runs,partial,probes,preps,attempts,
   first:Object.fromEntries(first),tasks:tasks.map(t=>({id:t.id,taskHash:t.taskHash,first:first.get(t.id)??null}))};
}
function renderTasks(suite){
 const out=['# 原子测试题库 '+suite.version,'','每项按 01 至 05 排列。第三题分轮提交，第四题复核论据，第五题在真实时间内连续观察。点击结果表中的编号可直达本页。','',
  '所有题均遵守以下要求。','',...suite.tasks[0].criteria.slice(1,4).map(s=>'- '+s),'',
  ...[2,3,4].map(i=>'- '+suite.tasks[i].criteria.at(-1)),'',
  '动态参数在提交时生成。tomorrow 取提交时上海日期的次日，跨午夜不改。固定频道和订阅地址见本目录 suite.json。',''];
 for(const r of suite.catalog.filter(p=>p.scope!=='excluded')){
  out.push('## P'+r.id,'','**'+r.title+'**　'+r.source+'　'+({atomic:'主测',inlet:'入口预备',proposal:'待接入'})[r.scope],'',
   '配套能力为'+r.tools+'。','');
  for(const t of suite.tasks.filter(t=>t.plugin===r.id)){
   out.push('### '+t.id+'　'+t.format+' · '+t.difficulty,'',
    ...t.prompts.flatMap((p,i)=>['> '+(i?'追问　':'')+p,'']),
    '**逐题验收**　'+t.criteria[0],'','必需工具　'+(t.required.length?tools(t.required):'待接入或拆分，暂不可执行'),'');
  }
 }
 return out.join('\n');
}
function render(suite,build,data){
 const {metrics:m,groups,rows}=data;
 const ready=rows.filter(r=>!r.reason),prepared=rows.filter(r=>r.prepared==='prepared'),probed=rows.filter(r=>r.probe);
 const receipts=probed.filter(r=>r.probe==='receipt');
 const out=['# Heron 原子插件测试','',
  '| 首次任务成功率 | 计划 | 首次已提交 | 已独立判分 | 通过 | 未提交 | 已判样本成功率 |',
  '|---|---:|---:|---:|---:|---:|---:|',
  '| '+fmt(m.successRate)+' | '+[m.total,m.submitted,m.judged,m.pass,m.unsubmitted,fmt(m.judgedRate)].join(' | ')+' |','',
  m.submitted?'首次结果按最早提交锁定。重试单列。':'**目前没有端到端提交，成功率未知。** 仅开展只读连接、工具回执与隔离配置核对。','',
  '项目版本 '+build.version+'，提交 '+build.commit.slice(0,12)+'。应用 '+build.appHash.slice(0,12)+'，测试框架 '+build.harnessHash.slice(0,12)+'，题库 '+suite.version+' / '+build.suiteHash.slice(0,12)+'。模型配置 '+build.model+'。','',
  '[逐题提示与验收](TASKS.md) · [任务定义](suite.json) · [版本及文件指纹](manifest.json) · [明细与证据索引](results.json) · [运行和判分约定](../../../atomic/README.md)','',
  '## 分母和覆盖','',
  '核对 '+suite.stats.modules+' 个已注册模块、'+suite.stats.tools+' 个工具名。按单源边界划出 '+rows.length+' 个主测候选，各自独立计分。相同工具在不同来源可重复出现。','',
  '可装配 '+ready.length+' 个，本版本已隔离装配 '+prepared.length+' 个。独立网关预检 '+probed.length+' 个，其中 '+receipts.length+' 个有回执。网关按相同应用版本的最近一次有效预检展示，保留每次预检的框架和题库指纹。','',
  '入口预备 '+suite.tasks.filter(t=>t.scope==='inlet').length+' 题，待接入 '+suite.tasks.filter(t=>t.scope==='proposal').length+' 题。两类均不计入主测。','',
  '|类型|计划|提交|已判|通过|全部题成功率|已判成功率|','|---|---:|---:|---:|---:|---:|---:|'];
 for(const [key,x] of Object.entries(groups))if(key!=='atomic')out.push('|'+({['one-off']:'一次性',['always-on']:'常驻'}[key]??key)+'|'+
    [x.total,x.submitted,x.judged,x.pass,fmt(x.successRate),fmt(x.judgedRate)].join('|')+'|');
 out.push('','## 插件、数据源、工具与首测结果','',
  '编号链接到五道题。表中工具为此次单源只读范围，完整注册名及未启用的写入工具见后表。提交与通过按题计，空白成功率用 — 表示。','');
 for(const group of new Set(rows.map(r=>r.group))){
  out.push('### '+group,'','|编号|插件|唯一来源|只读工具|配置及网关|提交 / 计划|通过|成功率|','|---|---|---|---|---|---:|---:|---:|');
  for(const r of rows.filter(r=>r.group===group)){
   const x=r.metrics;
   const parts=[labels[r.reason]||labels[r.prepared]||'未装配',labels[r.probe]||(!r.reason?'未探测':''),r.noteProbe].filter(Boolean);
   out.push('|[P'+r.id+'](TASKS.md#p'+r.id.toLowerCase()+')|'+[r.title,r.source,tools(r.availableTools),parts.join('，'),x.submitted+' / '+x.total,x.pass,fmt(x.successRate)].map(cell).join('|')+'|');
  }
  out.push('');
 }
 out.push('## 未就绪项','','|编号|插件|需要补齐|','|---|---|---|');
 for(const r of rows.filter(r=>r.reason))out.push('|'+r.id+'|'+r.title+'|'+cell(r.detail||labels[r.reason])+'|');
 out.push('','## 预备题与范围外能力','','|编号|名称|来源|处理方式|说明|','|---|---|---|---|---|');
 for(const r of suite.catalog.filter(r=>r.scope!=='atomic')){
  const id=r.scope==='excluded'?r.id:'[P'+r.id+'](TASKS.md#p'+r.id.toLowerCase()+')';
  out.push('|'+[id,r.title,r.source,r.state,r.note||r.tools].map(cell).join('|')+'|');
 }
 out.push('','## 现有模块和完整工具对照','','每行以代码注册表为准。拆分方案不会改变当前产品注册表。','',
  '|原模块|分配到编号|工具名和标签|','|---|---|---|');
 for(const mod of json(suite.files.find(x=>path.basename(x)==='registry.json'))){
  out.push('|'+mod.title+' · '+mod.id+'|'+suite.catalog.filter(r=>r.modules.includes(mod.id)).map(r=>r.id).join('、')+'|'+
   (mod.tools.map(([k,v])=>cell(k+' '+v)).join('<br>')||'—')+'|');
 }
 out.push('','## 证据及判分','',
 '完整成功率按首次独立通过题数除以计划题数计算。未全部判完时只列已判样本率，未提交、等待判分、失败、无法核验和阻塞分别记录。实际重跑不会替换首次提交。','',
 '结果文件中的 runs、preps、probes、attempts 分别保存版本、装配、网关预检和实测证据摘要。原始脱敏文件位于本机 test/.private/atomic，按 runId 或 key、题号或插件编号回溯。','',
 '预检首批受后台自进化请求干扰，整批排除。后续改用直接工具网关。预检内所有重试都会保留，预检不调用聊天来获取答案。');
 return out.join('\n');
}
if(main(import.meta.url)){
 const suite=compile(process.env.HERON_ATOMIC_SUITE??currentSuite),build=buildIdentity(suite);
 const data=summarize(suite,build);
 const key=stamp()+'-'+randomUUID().slice(0,6),dir=path.join(root,'test/reports/atomic',key);
 const dossier=path.join(archive,'reports',key);
 freeze(suite,dossier,{phase:'report',key,created:now()});
 const {files,...bundle}=suite;
 writeNew(path.join(dir,'suite.json'),bundle);
 writeNew(path.join(dir,'results.json'),data);
 writeNew(path.join(dir,'TASKS.md'),renderTasks(suite));
 writeNew(path.join(dir,'RESULTS.md'),render(suite,build,data));
 const artifacts=Object.fromEntries(fs.readdirSync(dir).sort().map(k=>[k,digest(path.join(dir,k))]));
 writeNew(path.join(dir,'manifest.json'),{...build,key,versionKey:data.versionKey,artifacts,created:now()});
 console.log(key,JSON.stringify(data.metrics),data.rows.filter(r=>r.prepared==='prepared').length,data.rows.filter(r=>r.probe==='receipt').length);
}
