import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../../server/store.ts';
import {PluginService} from '../../server/plugins/service.ts';
import assert from 'node:assert/strict';
import {compile,extendedSuite} from './suite.mjs';
import {retiredIds,publicIds,pendingIds} from './scope.mjs';
import {blankAccess,accessFor,requirements,permitted,readPayload} from './access.mjs';
import {allowed} from './connections.mjs';
import {queries,pythonSample,jdSample,taobaoSample,bossSample,maimaiSample} from './probe.mjs';
import {bindMaimaiSearch,maimaiPlugin} from '../../server/plugins/builtin/maimai.ts';
import {maimaiPostings,maimaiPageMatches} from './maimai-search.mjs';
import {bindBossSearch,bossPlugin} from '../../server/plugins/builtin/boss.ts';
import {bossPostings,bossListMatches,bossListResponse} from './boss-search.mjs';
import {connectedShoppingSessions} from './shopping-session.mjs';
import {bindTaobaoSearchProfile,taobaoPlugin} from '../../server/plugins/builtin/taobao.ts';
import {connectedJdSessions} from './jd-session.mjs';
import {bindJdSearchProfile,jdPlugin} from '../../server/plugins/builtin/jd.ts';
import {BUILTIN_PLUGINS} from '../../server/plugins/registry.ts';
import {feishuReadDefaults} from '../../server/feishu-tools.ts';
import {fetchAshareKlines,fetchAshareQuotes,completedSinaBars} from '../../server/plugins/builtin/ashare.ts';
import {bossSearchUrl,collectPublicJobs,formatJobPostings} from '../../server/plugins/builtin/life/kit.ts';

const suite=compile(),probes=queries(suite);
const fixture=blankAccess();
const values={sessionCookie:'demo=example',cookieHeader:'demo=example',fileUrl:''};
Object.assign(fixture.feishu,{appId:'',appSecret:''});
for(const group of Object.values(fixture))for(const k of Object.keys(group))group[k]=values[k]??'demo';
const settings=id=>accessFor(id,{},fixture,{}).config;
test('extended catalog binds only the twenty previously unisolated tasks and preserves signed prompts',()=>{
 const old=compile('v1.1.1'),suite=compile(extendedSuite);
 assert.equal(Object.keys(requirements).length,12);
 assert.deepEqual(suite.bindings.gaps,{});
 assert.deepEqual(suite.tasks.map(t=>t.prompts),old.tasks.map(t=>t.prompts));
 const changed=suite.tasks.filter((t,i)=>t.taskHash!==old.tasks[i].taskHash);
 assert.equal(changed.length,20);
 assert.deepEqual([...new Set(changed.map(t=>t.plugin))],['26B','26C','40B','40C']);
 assert.equal(suite.tasks.filter(t=>t.scope==='atomic'&&t.required.length).length,285);
});
test('live routes, credentials and tasks agree with the product registry',()=>{
 assert.deepEqual(suite.stats,{modules:44,tools:191});
 assert.deepEqual(Object.keys(requirements).sort(),[...pendingIds,...publicIds].sort());
 assert.equal(suite.tasks.filter(t=>t.scope==='atomic').length,220);
 assert.equal(suite.tasks.filter(t=>t.scope==='atomic'&&t.observation).length,44);
 for(const id of retiredIds){
  assert(!suite.catalog.some(r=>r.id===id)&&!suite.tasks.some(t=>t.plugin===id));
  assert(!(id in suite.bindings.access)&&!(id in probes)&&!(id in requirements));
  assert.throws(()=>settings(id),/unsupported/);
 }
 const old=compile(extendedSuite);
 for(const t of suite.tasks.filter(t=>publicIds.includes(t.plugin)))
  assert.deepEqual(t,old.tasks.find(x=>x.id===t.id));
 assert.equal(Object.keys(blankAccess()).length,6);
});
test('12 source bindings, 60 tasks and probes all reference real read tools and plugin fields',()=>{
 for(const id of Object.keys(requirements)){
  const row=suite.catalog.find(c=>c.id===id),p=BUILTIN_PLUGINS.find(p=>p.id===row.modules[0]);
  const {config,key,missing,invalid}=accessFor(id,{},fixture,{});
  assert.equal(key,p.id);
  assert.deepEqual([...missing,...invalid],[],id);
  for(const k of Object.keys(config))assert(p.fields.some(f=>f.key===k),id+' '+k);
  const ts=suite.tasks.filter(t=>t.plugin===id);
  assert.equal(ts.length,5);
  for(const t of ts)assert(t.required.length&&t.required.every(n=>allowed(row).includes(n)));
  const [name,args]=probes[id],tool=p.tools.find(t=>t.name===name);
  assert(allowed(row).includes(name));
  for(const k of tool.parameters.required??[])assert(k in args);
  assert(!Object.keys(args).some(k=>!(k in tool.parameters.properties)));
  if(tool.risk==='write')assert(['fields','read'].includes(args.action));
 }
});
test('isolated plugin settings retain every fixture field after validation, with no network or model',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'heron-access-'));
 try{
  for(const id of Object.keys(requirements)){
   const store=new Store(path.join(root,id));
   try{
    const svc=new PluginService(store,BUILTIN_PLUGINS);
    const {key,config}=accessFor(id,{},fixture,{});
    const row=suite.catalog.find(c=>c.id===id);
    const tools=Object.fromEntries(BUILTIN_PLUGINS.find(p=>p.id===key).tools.map(t=>[t.name,allowed(row).includes(t.name)]));
    svc.update(key,{enabled:true,config,tools});
    const actual=svc.config(key);
    for(const [k,v] of Object.entries(config))assert.deepEqual(actual[k],v,id+' '+k);
    assert.deepEqual(svc.listViews().find(p=>p.id===key).tools.filter(t=>t.enabled).map(t=>t.name).sort(),allowed(row).sort(),id);
   }finally{store.close()}
  }
 }finally{
  if(path.dirname(root)===path.resolve(os.tmpdir())&&path.basename(root).startsWith('heron-access-'))
   fs.rmSync(root,{recursive:true,force:true});
 }
});
test('missing, malformed, shared and provider-specific credentials are separated',()=>{
 assert.equal(Object.keys(requirements).filter(id=>!accessFor(id,{},blankAccess(),{}).missing.length).length,4);
 const fs=accessFor('18B',{feishu:{appId:'dummy',appSecret:'secret'}},blankAccess(),{});
 assert.deepEqual(fs.missing,['feishu.documentId']);
 assert.deepEqual(accessFor('18B',{}, {feishu:{documentId:'other/doc'}},{}).invalid,['feishu.documentId']);
 assert.deepEqual(accessFor('35A',{}, {jd:{cookieHeader:'broken'}},{}).invalid,['jd.cookieHeader']);
 for(const id of ['35A','36A'])assert.deepEqual(Object.keys(settings(id)),['cookieHeader']);
 assert.equal(settings('26B').quoteProvider,'eastmoney');
 assert.equal(settings('40C').publicJobProvider,'arbeitnow');
});
test('39A isolates the Maimai browser and only grants job search',()=>{
 const ref='a'.repeat(64),check=maimai=>accessFor('39A',{}, {maimai});
 const entry=check({heronSession:ref});
 assert.deepEqual(entry.config,{});
 assert.equal(entry.browserSession,ref);
 assert.deepEqual([...entry.invalid,...entry.missing],[]);
 assert.deepEqual(check({heronSession:ref,sessionCookie:'cookie=dummy'}).invalid,['maimai.heronSession']);
 assert.deepEqual(check({heronSession:'../browser/boss'}).invalid,['maimai.heronSession']);
 assert.deepEqual(allowed(suite.catalog.find(r=>r.id==='39A')),['maimai_search']);
});
test('39A requires a matching city, title, named employer and consistent detail link',async()=>{
 const list=new URL('https://maimai.cn/n/platform/job-list?city=北京&page=2');
 assert(maimaiPageMatches(list,'北京',2));
 assert(!maimaiPageMatches(list,'北京',1));
 assert(!maimaiPageMatches(list,'上海',2));
 const card={href:'/n/job/geo/ab-cd_0123?tracking=x',title:'游戏数据分析师',company:'示例公司',location:'北京',salary:'15k-25k·14薪'};
 const jobs=maimaiPostings([card,card,{...card,href:'//other.example/n/job/geo/abc-123'},
  {...card,href:'/n/job/geo/abc-123',location:'上海'},{...card,href:'/n/job/geo/abc-124',title:'数据开发',company:'数据分析集团'},
  {...card,href:'/web/search_center?query=数据分析'}],'数据分析','北京');
 assert.equal(jobs.length,1);
 assert.equal(jobs[0].url,'https://maimai.cn/n/job/geo/ab-cd_0123');
 const search=maimaiPlugin.tools.find(t=>t.name==='maimai_search'),store={};
 bindMaimaiSearch(store,async()=>jobs);
 const query=()=>search.execute({store,config:{}},{keyword:'数据分析',city:'北京'});
 const out=await query();
 assert(!out.isError);
 const line=out.content[0].text;
 assert.equal(maimaiSample(line+'\n'+line).matched,1);
 for(const s of [line.replace('北京','成都'),line.replace('数据分析','数据开发'),line.replace('示例公司','某公司'),
  line.replace('/geo/ab-cd_0123','/geo/abcdef'),line.replace('maimai.cn','example.org'),'职位 ID abc123'])
  assert.equal(maimaiSample(s).matched,0);
 bindMaimaiSearch(store,async()=>{throw Error('maimai_login_required')});
 assert.equal((await query()).isError,true);
});
test('38A keeps the local browser binding out of settings and rejects competing credentials',()=>{
 const ref='2'.repeat(64);
 const check=boss=>accessFor('38A',{}, {boss});
 const entry=check({heronSession:ref});
 assert.deepEqual(entry.config,{});
 assert.equal(entry.browserSession,ref);
 assert.deepEqual([...entry.missing,...entry.invalid],[]);
 assert.deepEqual(check({heronSession:ref,sessionCookie:'a=b'}).invalid,['boss.heronSession']);
 assert.deepEqual(check({heronSession:'../profile'}).invalid,['boss.heronSession']);
 assert.deepEqual(allowed(suite.catalog.find(r=>r.id==='38A')),['boss_search']);
});
test('38A rejects the homepage, nationwide results, a wrong query and unrelated sites',()=>{
 assert.equal(new URL(bossSearchUrl('后端开发','北京')).searchParams.get('city'),'101010100');
 assert.equal(new URL(bossSearchUrl('后端开发','全国')).searchParams.get('city'),'100010000');
 const request=new URL('https://www.zhipin.com/web/geek/jobs?query=后端开发&city=101010100');
 const check=(url,filters={})=>bossListMatches(new URL(url,request),request,filters);
 assert(check(request));
 assert(!check('/web/geek/jobs?city=100010000&query=后端开发',{city:true}));
 assert(check('/web/geek/job',{city:true,query:true}));
 assert(!check('/',{city:true,query:true}));
 assert(!check('https://example.org/web/geek/jobs',{city:true,query:true}));
 assert(!check('/web/geek/jobs?city=101010100'));
 assert(!check('/web/geek/jobs?city=101020100&query=后端开发',{city:true}));
 assert(!check('/web/geek/jobs?city=101010100&query=前端开发',{query:true}));
});
test('38A accepts only the exact successful BOSS job list and strips non-job fields',()=>{
 const request=new URL('https://www.zhipin.com/web/geek/jobs?query=后端开发&city=101010100');
 const url=new URL('/wapi/zpgeek/search/joblist.json'+request.search,request);
 const payload={code:0,zpData:{jobList:[{encryptJobId:'abc-123456',jobName:'后端开发',cityName:'北京',brandName:'示例',bossName:'ignored',securityId:'ignored'}]}};
 const jobs=bossListResponse(url,'GET',request,payload);
 assert.equal(jobs.length,1);
 assert(!JSON.stringify(jobs).includes('ignored'));
 for(const bad of ['https://other.example/'+url.pathname+url.search,'/wapi/zpgeek/search/joblist.json?query=后端开发&city=101020100','/web/geek/jobs'+request.search])
  assert.equal(bossListResponse(new URL(bad,request),'GET',request,payload).length,0);
 assert.equal(bossListResponse(url,'GET',request,{...payload,code:1}).length,0);
 assert.equal(bossListResponse(url,'POST',request,payload).length,0);
});
test('38A verifies an actual Beijing backend job and a first-party job link, without passing tracking IDs',async()=>{
 const card={href:'/job_detail/abc-012345.html?tracking=private',title:'后端开发工程师',company:'示例科技',location:'北京·海淀区',salary:'20-30K'};
 const jobs=bossPostings([card,card,{...card,href:'//other.example/job_detail/abc012345.html'},
  {...card,href:'/web/geek/jobs'},{...card,company:'',href:'/job_detail/123456.html'}]);
 assert.equal(jobs.length,1);
 assert.equal(jobs[0].url,'https://www.zhipin.com/job_detail/abc-012345.html');
 const search=bossPlugin.tools.find(t=>t.name==='boss_search'),store={};
 bindBossSearch(store,async(keyword,city)=>{
  assert.equal(keyword,'后端开发');assert.equal(city,'北京');
  return jobs;
 });
 const query=()=>search.execute({store,config:{}},{keyword:'后端开发',city:'北京'});
 const out=await query();
 assert(!out.isError);
 const line=out.content[0].text;
 const found=bossSample(line+'\n'+line);
 assert.equal(found.matched,1);
 assert.equal(found.jobs[0].salary,card.salary);
 assert.equal(bossSample(line.replace(' · 20-30K','')).matched,1);
 for(const s of [line.replace('后端','前端'),line.replace('北京','苏州'),line.replace('abc-012345.html','xyz12345.html'),
  line.replace('www.zhipin.com','example.org'),'职位 ID abc-012345'])assert.equal(bossSample(s).matched,0);
 bindBossSearch(store,async()=>{throw Error('boss_login_required')});
 assert.equal((await query()).isError,true);
});
test('35A and 36A pin separate QR logins, reject mixed credentials, and expire on re-login',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'heron-jd-test-'));
 try{
  const base=path.join(root,'test-user','.heron','shopping-browser');
  function metadata(platform,connected=true,verifiedAt='2026-12-29T08:00:00Z'){
   const dir=path.join(base,platform);
   fs.mkdirSync(dir,{recursive:true});
   fs.writeFileSync(path.join(dir,'heron-session.json'),JSON.stringify({platform,connected,verifiedAt}));
  }
  metadata('taobao');
  metadata('jd',false);
  assert.equal(connectedJdSessions(root).length,0);
  metadata('jd');
  const [{ref,dir}]=connectedJdSessions(root);
  assert.equal(dir,path.join(fs.realpathSync.native(root),'test-user','.heron','shopping-browser','jd'));
  const result=accessFor('35A',{}, {jd:{heronSession:ref}});
  assert.deepEqual([...result.invalid,...result.missing],[]);
  assert.deepEqual(result.config,{});
  assert.equal(result.browserSession,ref);
  assert(accessFor('35A',{}, {jd:{heronSession:dir}}).invalid.length);
  assert(accessFor('35A',{}, {jd:{heronSession:ref,cookieHeader:'dummy=x'}}).invalid.length);
  const [{ref:tb}]=connectedShoppingSessions(root,'taobao');
  assert.notEqual(tb,ref);
  assert.throws(()=>connectedShoppingSessions(root,'../jd'));
  const shop=accessFor('36A',{}, {taobao:{heronSession:tb}});
  assert.deepEqual([...shop.invalid,...shop.missing],[]);
  assert.deepEqual(shop.config,{});
  assert.equal(shop.browserSession,tb);
  assert(accessFor('36A',{}, {taobao:{heronSession:dir}}).invalid.length);
  assert(accessFor('36A',{}, {taobao:{heronSession:tb,cookieHeader:'dummy=x'}}).invalid.length);
  assert.deepEqual(allowed(suite.catalog.find(r=>r.id==='36A')),['taobao_search']);
  metadata('taobao',true,'2026-12-29T08:01:00Z');
  assert.notEqual(connectedShoppingSessions(root,'taobao')[0].ref,tb);
  metadata('taobao',false);
  assert.equal(connectedShoppingSessions(root,'taobao').length,0);
  assert.deepEqual(allowed(suite.catalog.find(r=>r.id==='35A')),['jd_search']);
  metadata('jd',true,'2026-12-29T08:01:00Z');
  assert.notEqual(connectedJdSessions(root)[0].ref,ref);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
test('a revoked JD binding cannot fall back to anonymous browsing or a supplied path',async()=>{
 const store={};
 bindJdSearchProfile(store,()=>'');
 const search=jdPlugin.tools.find(t=>t.name==='jd_search');
 const res=await search.execute({store,config:{}},{keyword:'罗技 M650',profileDir:'untrusted'});
 assert(res.isError);
 assert.match(res.content[0].text,/会话已失效/);
});
test('36A cannot reuse a revoked login or accept an untrusted path',async()=>{
 const store={};
 bindTaobaoSearchProfile(store,()=>'');
 const search=taobaoPlugin.tools.find(t=>t.name==='taobao_search');
 const res=await search.execute({store,config:{}},{keyword:'小米手环',profileDir:'untrusted'});
 assert(res.isError);
 assert.match(res.content[0].text,/会话已失效/);
});
test('36A counts only matching bands with a consistent Taobao or Tmall link',()=>{
 const line='1. [✓ 店铺与型号精准匹配] 小米手环10 · ¥199 · 店铺：测试旗舰店 · 在架 (ID: 123456)\n   商品链接：https://detail.tmall.com/item.htm?id=123456\n';
 const sample=taobaoSample(line+line);
 assert.equal(sample.matched,1);
 assert.equal(sample.products[0].price,'199');
 assert.equal(sample.products[0].shop,'测试旗舰店');
 assert.equal(taobaoSample(line.replace('detail.tmall.com','item.taobao.com')).matched,1);
 for(const s of [line.replace('小米','华为'),line.replace('小米','适用于小米'),line.replace('10','10腕带'),line.replace('10','10贴膜'),
  line.replace('id=123456','id=987654'),line.replace('detail.tmall.com','example.org'),'ID: 123456'])assert.equal(taobaoSample(s).matched,0);
});
test('35A requires the matching mouse and matching direct SKU links',()=>{
 const line='1. [✓ 店铺与型号精准匹配] 罗技 M650 蓝牙鼠标 · ¥199 · 在架 (SKU: 123456)\n   商品链接：https://item.jd.com/123456.html\n';
 const check=jdSample(line+line);
 assert.equal(check.matched,1);
 assert.equal(check.products[0].price,'199');
 for(const s of [line.replace('M650','M6500'),line.replace('M650','M750'),line.replace('123456.html','456.html'),
  line.replace('item.jd.com','other.example'),line.replace('鼠标','键盘'),'SKU: 123456'])
  assert.equal(jdSample(s).matched,0);
});
test('source policy blocks other hosts, accounts and writes',()=>{
 const ok=(id,u,m='GET')=>permitted(id,settings(id),new URL(u),m);
 for(const id of Object.keys(requirements)){
  assert(!ok(id,'https://other.example.com/'));
  assert(!ok(id,'https://api.telegram.org/botdemo/sendMessage','POST'));
  assert(!ok(id,'https://open.feishu.cn/open-apis/docx/v1/documents/demo/raw_content','DELETE'));
 }
 const bi='https://open.feishu.cn/open-apis/bitable/v1/apps/demo/tables/demo/records/';
 assert(ok('18C',bi+'search','POST'));
 assert(!ok('18C',bi+'batch_create','POST'));
 assert(!ok('18C',bi.replace('tables/demo','tables/wrong')+'search','POST'));
 assert(!ok('18D',bi+'search','POST'));
 assert(!ok('26C','https://push2.eastmoney.com/api/qt/ulist.np/get'));
 assert(!ok('40C','https://remotive.com/api/remote-jobs'));
 for(const id of retiredIds){
  assert(!permitted(id,{},new URL('https://example.org/'),'GET'));
  assert(!readPayload(id,{},'{}'));
 }
});
test('18B Drive links bind a single download and never become a Docx or write target',()=>{
 const fileUrl='https://my.feishu.cn/file/fixture01?from=from_copylink';
 const access=extra=>accessFor('18B',fixture,{feishu:{fileUrl,...extra}});
 const {config,missing,invalid}=access({});
 assert.deepEqual([...missing,...invalid],[]);
 const defaults=args=>feishuReadDefaults('feishu_doc',args,config);
 assert.equal(defaults({action:'read'}).url,fileUrl);
 assert.equal(defaults({action:'blocks'}).url,fileUrl);
 assert.equal(defaults({action:'read',url:'other'}).url,'other');
 assert(!defaults({action:'append'}).url);
 const download='https://open.feishu.cn/open-apis/drive/v1/files/fixture01/download';
 const ok=(u,method='GET')=>permitted('18B',config,new URL(u),method);
 assert(ok(download));
 assert(!ok(download,'POST'));
 assert(!ok(download+'?other=1'));
 assert(!ok(download.replace('fixture01','another')));
 assert(!ok('https://open.feishu.cn/open-apis/docx/v1/documents/fixture01/raw_content'));
 assert(access({documentId:'another'}).invalid.length);
 assert(access({fileUrl:'https://evil.example/file/fixture01'}).invalid.length);
});
test('Feishu defaults only apply to reads of the selected resource',()=>{
 const f=feishuReadDefaults;
 assert.equal(f('feishu_doc',{action:'read'},settings('18B')).documentId,'demo');
 assert.equal(f('feishu_bitable',{action:'fields'},settings('18C')).tableId,'demo');
 assert.equal(f('feishu_sheet',{action:'read',range:'A1:D2'},settings('18D')).range,'demo!A1:D2');
 assert(!f('feishu_doc',{action:'append'},settings('18B')).documentId);
 assert(!f('feishu_bitable',{action:'fields',appToken:'other'},settings('18C')).tableId);
});
test('job sample preflight requires distinct linked vacancies',()=>{
 const line='- [remotive] Python · Example · Remote · ID remotive:101\n  https://example.org/101\n';
 assert.equal(pythonSample(line+line).linked,1);
 assert.equal(pythonSample(line+line.replaceAll('101','102')).linked,2);
 assert.equal(pythonSample('暂无匹配职位').linked,0);
});
test('pinned stock and K-line requests cannot fall back, missing fields and open bars stay unconfirmed',async()=>{
 const seen=[];
 const mock=data=>({skipPublicUrlCheck:true,fetchImpl:async u=>{seen.push(new URL(u).hostname);return Response.json(data)}});
 const eq={f2:11,f3:10,f4:1,f6:999,f12:'600519',f13:1,f15:12,f16:9,f17:10,f18:10,f124:1798525791};
 const quote=async fields=>fetchAshareQuotes(['sh600519'],{eastmoneyOnly:true,...mock({data:{diff:[fields]}})});
 const [q]=await quote(eq);
 assert(q.sourceTimestamp&&q.provider==='eastmoney');
 await assert.rejects(quote({...eq,f18:'-'}));
 await assert.rejects(quote({...eq,f13:0}));
 assert.deepEqual([...new Set(seen)],['push2.eastmoney.com']);
 seen.length=0;
 const row={open:'10',close:'11',high:'12',low:'9',volume:'12345'};
 const bars=await fetchAshareKlines('sh600519',{sinaOnly:true,...mock(['2026-12-28','2026-12-29'].map(day=>({...row,day})))});
 assert.deepEqual(seen,['quotes.sina.cn']);
 assert.equal(bars[0].volumeLots,123.45);
 const when=Date.parse('2026-12-29T14:59:59+08:00');
 assert.equal(completedSinaBars(bars,'day',1,when)[0].date,'2026-12-28');
 const hourly=bars.map((b,i)=>({...b,date:'2026-12-29 '+(i?'15:00:00':'14:00:00')}));
 assert.equal(completedSinaBars(hourly,'60m',1,when)[0].date,'2026-12-29 14:00:00');
 assert.throws(()=>completedSinaBars(hourly,'60m',2,when));
});
test('each public job provider uses its own endpoint, id and remote flag, even on failure',async()=>{
 for(const provider of ['remotive','arbeitnow']){
  const seen=[],item={id:12,slug:'job',title:'Example',remote:false,company_name:'Sample Co'};
  const run=async data=>collectPublicJobs({keyword:'Example',provider,skipPublicUrlCheck:true,
   fetchImpl:async u=>{seen.push(new URL(u).hostname);return Response.json(data)}});
  const pool=await run({jobs:[item],data:[item]});
  assert.deepEqual(pool.sources,[{name:provider,ok:true,matches:1}]);
  assert.equal(pool.jobs.length,1);
  assert(formatJobPostings(pool.jobs).includes('ID '+provider+':'));
  assert.equal(pool.jobs[0].remote,provider==='remotive');
  await assert.rejects(run({error:true}));
  assert.deepEqual([...new Set(seen)],[provider==='remotive'?'remotive.com':'www.arbeitnow.com']);
 }
});

test('BOSS detects interstitials and repeated redirects without assuming a failed login',async()=>{
 const {bossPageState,redirectLoop}=await import('./boss-session.mjs');
 const root='https://www.zhipin.com';
 assert.equal(await bossPageState({isClosed:()=>false,url:()=>root+'/web/passport/zp/403.html'}),'verification');
 const loop=redirectLoop();
 for(let i=0;i<5;i++)assert(!loop(root+'/web/user/'));
 for(let i=0;i<3;i++){
  assert(!loop(root+'/web/geek/jobs'));
  assert.equal(loop(root+'/web/user/'),i===2);
 }
});
test('Maimai requirements are limited to relevant labels and job text',async()=>{
 const {maimaiRequirements}=await import('./maimai-search.mjs');
 const r=maimaiRequirements({title:'后端开发',tags:['本科','北京','3年以上'],text:'工作职责 维护服务。任职资格 熟悉数据库 微信 隐藏'});
 assert.deepEqual(r.tags,['本科','3年以上']);assert.equal(r.description,'任职资格 熟悉数据库');
 assert(!maimaiRequirements({text:'岗位要求 12345678901'}).description);
});
