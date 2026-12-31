// Read-only, non-model preflight. No tool receipt here counts as a task pass.
import {channel} from 'node:diagnostics_channel';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../../server/store.ts';
import {PluginService} from '../../server/plugins/service.ts';
import {FeishuService} from '../../server/feishu-service.ts';
import {BUILTIN_PLUGINS} from '../../server/plugins/registry.ts';
import {executeTool} from '../../server/gateway.ts';
import {root,sha} from '../lib/business-plan.mjs';
import {compile,currentSuite,buildIdentity,stamp,main,materialize,now,writeNew} from './suite.mjs';
import {requirements,isResource,readPayload} from './access.mjs';
import {sourcePolicy} from './session.mjs';
import {binding,scrubber,connection,readiness,chatFactory,resourceFactory} from './connections.mjs';

export function queries(suite){
 const day=materialize({prompts:['{{tomorrow}}']},now())[0];
 return {
 '18B':['feishu_doc',{action:'read'}],
 '18C':['feishu_bitable',{action:'fields'}],
 '18D':['feishu_sheet',{action:'read',range:'A1:D2'}],
 '19A':['dingtalk_todos',{query:'北岸',onlyUndone:true,limit:3}],
 '26B':['ashare_quote',{symbols:'sh600519,sz000001'}],
 '26C':['ashare_quote',{symbols:'sh600519',period:'day',count:5}],
 '35A':['jd_search',{keyword:'罗技 M650',limit:2}],
 '36A':['taobao_search',{keyword:'小米手环',limit:8}],
 '38A':['boss_search',{keyword:'后端开发',city:'北京'}],
 '39A':['maimai_search',{keyword:'数据分析',city:'北京'}],
 '40B':['jobs_public_search',{keyword:'software',limit:10}],
 '40C':['jobs_public_search',{keyword:'Software',limit:5}],
 '01':['arxiv_search',{query:'cat:cs.CL',limit:2}],
 '02':['hf_search_models',{author:'Qwen',limit:2}],
 '03A':['openreview_papers',{query:'transformer',limit:2}],
 '03B':['pubmed_search',{query:'sleep quality',limit:2}],
 '04':['github_repo_releases',{repo:'cli/cli',limit:2}],
 '05A':['package_info',{name:'typescript',ecosystem:'npm',checkVulns:false}],
 '05B':['package_info',{name:'requests',ecosystem:'pypi',checkVulns:false}],
 '05C':['package_vulns',{name:'lodash',ecosystem:'npm',version:'4.17.20'}],
 '06':['uptime_check',{url:'https://example.com/'}],
 '07':['webpage_snapshot',{url:'https://example.com/'}],
 '08':['hn_top_stories',{feed:'front_page',limit:3,minPoints:0}],
 '10':['v2ex_topics',{feed:'latest',limit:3}],
 '11':['notes_search',{query:'Alpha'}],
 '15':['mail_search',{query:'墨记'}],
 '17':['wechat_search',{query:'badcase'}],
 '18A':['feishu_read_messages',{limit:1}],
 '22':['calendar_search',{query:'预审',days:365}],
 '25A':['fx_rates',{base:'EUR',symbols:'CNY'}],
 '25B':['crypto_quote',{coins:'bitcoin',vsCurrency:'usd'}],
 '26A':['ashare_quote',{symbols:'sh600519'}],
 '27A':['finance_summary',{month:'2026-11'}],
 '27B':['finance_summary',{month:'2026-11'}],
 '28':['alipay_summary',{month:'2026-11'}],
 '29':['weather_forecast',{location:'北京',days:3}],
 '30':['amap_geocode',{input:'北京市海淀区中关村大街27号',city:'北京'}],
 '31':['rail_train_search',{from:'北京南',to:'上海虹桥',date:day}],
 '37':['health_metrics',{metric:'steps',days:7}],
 '40A':['resume_status',{}],
 '42A':['podcast_search',{query:'The Changelog',limit:2,country:'us'}],
 '42B':['podcast_episodes',{feedUrl:suite.bindings.constants.podcast,limit:2}],
 '43A':['steam_app_details',{appId:'620',countryCode:'cn'}],
 '43B':['steam_news',{appId:'570',limit:2}],
 };
}
export const local=new Set(['11','15','17','27A','27B','28','37','40A']);
const anchors={
 '18B':/北岸|回滚/,'18C':/优先级/,'18D':/里程碑|负责人/,
 '19A':/北岸/,
 '26B':/SH600519[\s\S]*行情时间 20\d\d-[\s\S]*SZ000001[\s\S]*行情时间 20\d\d-/,
 '26C':/新浪财经 sh600519[\s\S]*收盘均值/,'40B':/ID remotive:/,'40C':/ID arbeitnow:/,
 '38A':/职位 ID /,'39A':/职位 ID /,'35A':/SKU: ?\d+/,'36A':/ID: ?\d+/,
 '11':/Alpha/,'15':/96\.00/,'17':/17 条/,'22':/预审/,'27A':/260\.00/,'27B':/150\.00/,'28':/120\.00/,'37':/7,?000/,'40A':/已就绪/};
// The public endpoint can be healthy while a specific question lacks examples.
// Count distinct, linked vacancies. Never replace the question's keyword.
export function pythonSample(text){
 const jobs=[...text.matchAll(/^- \[remotive\] (.+?) · (.+?) · .*?ID (remotive:[^\s]+).*?\n  (https?:\/\/\S+)/gm)];
 const links=new Set(),ids=new Set();
 for(const [,title,company,id,url] of jobs){
  if(company==="未知公司"||!title.trim()||ids.has(id)||links.has(url))continue;
  links.add(url);ids.add(id);
 }
 return {task:'AT-40B-01',linked:ids.size,minimum:2};
}
// A browser search can yield a login page, a generic handoff or unrelated products.
// Only count the target mouse with a consistent SKU and direct product URL.
export function jdSample(text){
 const products=new Map();
 for(const [,title,sku,linked] of text.matchAll(/^\d+\. \[.*?\] (.+?) \(SKU: (\d+)\)\r?\n\s*商品链接：https:\/\/item\.jd\.com\/(\d+)\.html(?=[?#\s]|$)/gm)){
  if(sku!==linked||!/罗技|logitech/i.test(title)||!/(?:^|[^a-z0-9])m\s*650(?![a-z0-9])/i.test(title)||!/鼠标/i.test(title))continue;
  products.set(sku,{sku,title:title.split(' · ')[0].slice(0,110),price:title.match(/ · ¥(\d+(?:\.\d+)?)/)?.[1]});
 }
 return {matched:products.size,products:[...products.values()]};
}
// Require a real band listing and a first-party link with the very same item ID.
export function taobaoSample(text){
 const products=new Map();
 for(const [,line,id,url,linked] of text.matchAll(/^\d+\. \[.*?\] (.+?) \(ID: (\d{5,20})\)\r?\n\s*商品链接：(https:\/\/(?:item\.taobao\.com|detail\.tmall\.com)\/item\.htm\?id=(\d{5,20}))(?=\s|$)/gm)){
  const title=line.split(' · ')[0];
  if(id!==linked||!/(?:小米|xiaomi)\s*(?:智能|smart\s*)?(?:手环|band)\s*\d{1,2}(?!\d)/i.test(title))continue;
  if(/适用|适配|兼容|腕带|表带|替换带|手环带|充电线|充电器|底座|贴膜|保护膜|钢化膜|保护套|保护壳|配件|表壳/.test(title.replace(/(?:赠送?|送)[:： ]?(?:腕带|表带|贴膜|保护膜)/g,'')))continue;
  products.set(id,{id,url,title:title.slice(0,100),price:line.match(/ · ¥(\d+(?:\.\d+)?)/)?.[1],shop:line.match(/ · 店铺：(.+?) · /)?.[1]?.slice(0,60)});
 }
 return {matched:products.size,products:[...products.values()]};
}
// Ignore search handoffs, unrelated recommendations and mismatched detail URLs.
export function bossSample(text){
 const jobs=new Map();
 for(const [,title,company,location,salary,id,linked] of text.matchAll(/^- (.+?) · (.+?) · (.+?)(?: · ([^\n]+?))? · 职位 ID ([\w-]{5,100})\r?\n\s*岗位详情：https:\/\/www\.zhipin\.com\/job_detail\/([\w-]+)\.html(?=\s|$)/gm)){
  if(id!==linked||!/^北京/.test(location)||!/后端|后台开发|服务端|服务器开发|back[ -]?end/i.test(title)||/未知公司|招聘企业/.test(company))continue;
  jobs.set(id,{id,title,company,location,salary,url:'https://www.zhipin.com/job_detail/'+id+'.html'});
 }
 return {matched:jobs.size,jobs:[...jobs.values()].slice(0,3)};
}
export function maimaiSample(text){
 const jobs=new Map();
 for(const [,title,company,location,salary,id,linked] of text.matchAll(/^- (.+?) · (.+?) · (.+?)(?: · ([^\n]+?))? · 职位 ID ([\w-]{5,100})\r?\n\s*岗位详情：https:\/\/maimai\.cn\/n\/job\/geo\/([\w-]{5,100})(?=\s|$)/gm)){
  if(id!==linked||!/^北京(?:市|·.*)?$/.test(location)||!title.replace(/\s+/g,'').includes('数据分析')||/^(脉脉招聘企业|某公司|未知公司)$/.test(company))continue;
  jobs.set(id,{id,title,company,location,salary,url:'https://maimai.cn/n/job/geo/'+id});
 }
 return {matched:jobs.size,jobs:[...jobs.values()].slice(0,3)};
}
export async function probe(suite,row,d,encode,python=false){
 const started=now(),requests=[],hosts=new Set();
 const restricted=!!requirements[row.id], original=globalThis.fetch;
 const policy=restricted?sourcePolicy({plugin:row.id}):undefined;
 let blocked=false;
 const trace=path.join(d,row.id,'trace.jsonl'),storeDir=path.join(d,row.id,'store');
 fs.mkdirSync(path.dirname(trace),{recursive:true});
 let browser;
 const record=(kind,data)=>{
  if(['38A','39A'].includes(row.id)&&kind==='browser')browser=data;
  fs.appendFileSync(trace,encode({at:now(),kind,data})+'\n');
 };
 const on=({request})=>{
  const {hostname}=new URL(request.origin);
  hosts.add(hostname);requests.push({hostname,method:request.method});
 };
 const watch=channel('undici:request:create');
 watch.subscribe(on);
 const [name,args]=queries(suite)[row.id];
 if(python){
  if(row.id!=='40B')throw Error('Python sample requires Remotive');
  args.keyword='Python';args.limit=30;
 }
 let sample,fileCheck;
 let store,status='probe_error';
 try{
  if(policy)globalThis.fetch=async(input,init)=>{
   const u=new URL(input?.url??input),method=(init?.method??input?.method??'GET').toUpperCase();
   if(!policy(u,method)||method==='POST'&&!readPayload(row.id,binding(row.id).config,init?.body)){blocked=true;throw Error('outside_bound_source')}
   return original(input,{...init,redirect:'error'});
  };
  record('start',{id:row.id,name,args});
  store=new Store(storeDir);
  store.updateSettings({demoMode:false,paused:true});
  const plugins=new PluginService(store,BUILTIN_PLUGINS);
  const {tools,patches}=await connection(suite,row,storeDir,record,store);
  if(!tools.includes(name))throw Error('scope mismatch');
  for(const p of plugins.listViews()){
   const opt=patches.find(x=>x.key===p.id);
   if(opt||p.enabled)plugins.update(p.id,{enabled:!!opt,config:opt?.config,tools:Object.fromEntries(p.tools.map(t=>[t.name,tools.includes(t.name)]))});
  }
  const factory=row.id==='18A'?chatFactory:isResource(row.id)?resourceFactory(row.id):undefined;
  const feishu=factory?new FeishuService(store,()=>{}, {clientFactory:factory}):undefined;
  if(feishu)feishu.updateConfig(patches.find(p=>p.key==='feishu').config,{start:false});
  const out=await executeTool(store,{allowedTools:tools,plugins,feishu,workspaceDir:path.join(storeDir,'files')},name,args);
  record('gateway',restricted&&!row.provider?{name,error:!!out.isError}:out);
  const s=out.content.map(x=>x.text).join('\n');
  if(row.id==='18B'&&binding('18B').config.fileUrl){
   if(out.isError){
    const error=/飞书文件下载失败（HTTP (\d+)，错误码 (-?\d+)）/.exec(s);
    fileCheck=error?{http:Number(error[1]),code:Number(error[2])}:{error:'read_failed'};
    if(fileCheck.code===99991672)fileCheck.scopes=s.match(/drive:[a-z._:]{1,64}/g)??[];
   }else{
    const norm=t=>t.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim();
    const expected=fs.readFileSync(path.join(root,'test/atomic/v1/staging/北岸发布单.md'),'utf8');
    fileCheck={matchesSample:norm(s)===norm(expected)};
   }
  }
  status=out.isError?'tool_error':!s.trim()||anchors[row.id]&&!anchors[row.id].test(s)?'check_data':
    /暂无|未找到|未返回|无结果|未配置|HTTP [45]\d\d/.test(s)?'inspect':'receipt';
  if(restricted&&status==='receipt'&&/未检索到|没有找到|未读到|未取得|未获取到|没有数据|无符合|共 0 [条项篇]|仅供手动|直达入口/.test(s))status='inspect';
  if(python&&!out.isError&&requests.length&&/Remotive 命中 \d+ 条/.test(s)){
   sample=pythonSample(s);
   if(sample.linked<sample.minimum)status='insufficient_sample';
  }
  const browserReceipt=browser&&browser.host===({'38A':'www.zhipin.com','39A':'maimai.cn'})[row.id]&&browser.state==='signed_in'&&browser.matched&&browser.found>0;
  if(restricted&&status==='receipt'&&!requests.length&&!['35A','36A'].includes(row.id)&&!browserReceipt)status='no_network_receipt';
  if(row.id==='38A'||(row.id==='39A'&&binding('39A').browserSession)){
   if(out.isError)sample={reason:s.match(/\b(?:boss|maimai)_[a-z_]+\b/)?.[0]??'search_error'};
   else{
    sample=row.id==='38A'?bossSample(s):maimaiSample(s);
    if(!sample.matched)status='check_data';
   }
   if(browser)sample.browser=browser;
  }
  if(fileCheck?.matchesSample===false)status='check_data';
  if(['35A','36A'].includes(row.id)){
   if(out.isError){
    sample={reason:/rate_limited|频控|要求验证|验证页|限流|访问频繁/.test(s)?'verification_required':
     /needs_login|登录态|扫码登录|未登录/.test(s.split('网页会话未取得')[0])?'login_required':
     /未匹配到在架商品/.test(s)?'empty':/浏览器搜索异常/.test(s)?'browser_error':'search_error'};
   }else{
    sample=row.id==='35A'?jdSample(s):taobaoSample(s);
    if(!sample.matched)status='check_data';
   }
  }
  if((row.id==='26A'&&[...hosts].some(h=>!h.endsWith('.gtimg.cn')))||(local.has(row.id)&&hosts.size))status='source_mismatch';
 }catch(e){
  record('error',{message:restricted&&!row.provider?'access_probe_error':String(e.message),code:e.cause?.code});
 }finally{
  if(blocked)status='source_mismatch';
  globalThis.fetch=original;watch.unsubscribe(on);store?.close();
 }
 const result={id:row.id,started,ended:now(),status,name,requests,...(sample?{sample}:{}),...(fileCheck?{fileCheck}:{})};
 record('end',result);
 return {...result,traceSha256:sha(fs.readFileSync(trace))};
}
if(main(import.meta.url)){
 const suite=compile(process.env.HERON_ATOMIC_SUITE??currentSuite),{encode}=scrubber(),opts=process.argv.slice(2);
 if(opts.includes('--interactive')){
  if(opts.length!==2||!opts.includes('38A'))throw Error('use 38A --interactive');
  process.env.HERON_BOSS_INTERACTIVE='1';
 }
 const python=opts.includes('--python');
 if(python&&(opts.length!==2||!opts.includes('40B')))throw Error('use 40B --python');
 const key=stamp()+'-'+randomUUID().slice(0,6);
 const dir=path.join(root,'test/.private/atomic/probes',key);
 const catalog=suite.catalog.filter(r=>queries(suite)[r.id]&&!readiness(suite,r)&&
   (opts.includes(r.id)||!requirements[r.id]&&opts.includes(local.has(r.id)?'local':'remote')));
 if(!catalog.length)throw Error('select local, remote or plugin IDs');
 writeNew(path.join(dir,'manifest.json'),{key,kind:'gateway_preflight',started:now(),...buildIdentity(suite),ids:catalog.map(r=>r.id)});
 console.log(key);
 for(const row of catalog){
  const res=await probe(suite,row,dir,encode,python);
  fs.appendFileSync(path.join(dir,'index.jsonl'),JSON.stringify(res)+'\n');
  console.log(res.id,res.status,(['35A','36A'].includes(row.id)||res.sample?.browser)?'browser':res.requests.length,res.sample??res.fileCheck??'');
 }
}
