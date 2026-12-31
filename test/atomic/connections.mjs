import 'dotenv/config';
import {retiredIds} from './scope.mjs';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {root,json,sha} from '../lib/business-plan.mjs';
import {privateCalendarUrl,compareFixture} from '../lib/business-calendar.mjs';
import {safeFetchText} from '../../server/net.ts';
import {redactSecrets} from '../../server/redact.ts';
import {FeishuClient} from '../../server/feishu.ts';
import {bindJdSearchProfile} from '../../server/plugins/builtin/jd.ts';
import {bindTaobaoSearchProfile} from '../../server/plugins/builtin/taobao.ts';
import {bindMaimaiSearch} from '../../server/plugins/builtin/maimai.ts';
import {maimaiSessionReady} from './maimai-session.mjs';
import {searchMaimaiBrowser} from './maimai-search.mjs';
import {bindBossSearch} from '../../server/plugins/builtin/boss.ts';
import {bossSessionReady} from './boss-session.mjs';
import {searchBossBrowser} from './boss-search.mjs';
import {shoppingSessionDir} from './shopping-session.mjs';
import {walk,rel} from './suite.mjs';

import {requirements,accessFor,loadAccess,isResource,permitted} from './access.mjs';
const known=path.join(root,'test/.private/credentials/global.json');
function credentials(){
 if(!fs.existsSync(known))return {};
 assert(fs.lstatSync(known).isFile()&&fs.realpathSync(known)===known);
 return json(known);
}
export function scrubber(){
 const secret=new Set(Object.entries(process.env).filter(([k])=>/key|token|secret|password/i.test(k)).map(([,v])=>v).filter(v=>v&&v.length>5));
 const protect=s=>{if(typeof s==='string'&&s.length>4)secret.add(s)};
 const collect=o=>{for(const v of Object.values(o))if(v&&typeof v==='object')collect(v);else protect(v)};
 collect(credentials());
 collect(loadAccess());
 const url=credentials().calendar?.s07IcsUrl;
 if(url&&privateCalendarUrl(url)){protect(decodeURIComponent(url));protect(url.split('/').at(-2));}
 const hidden=/^(apiKey|api_key|accessToken|secret|token|password|cookie|cookieHeader|appSecret|thinking|reasoning|thinkingSignature|authorization|signature|webhookUrl|webhookToken|privateKey|reasoning_content|encrypted_content)$/i;
 const clean=s=>redactSecrets(s,[...secret]).replace(/([?&](?:key|token|auth)=)[^&\s"]+/gi,'$1[redacted]').replace(/\b(?:oc_|ou_)[A-Za-z0-9_-]{8,}/g,'[id]');
 const encode=obj=>JSON.stringify(obj,(k,v)=>hidden.test(k)||['thinking','redacted_thinking'].includes(v?.type)?undefined:typeof v==='string'?clean(v):v);
 return {protect,clean,encode};
}
export function binding(id){
 const result=accessFor(id,credentials());
 if(result.browserSession&&!result.invalid.length){
  const status={'38A':bossSessionReady,'39A':maimaiSessionReady}[id];
  const ready=status?status(result.browserSession):shoppingSessionDir(result.key,result.browserSession);
  if(!ready)result.missing.push(result.key+'.heronSession');
 }
 return result;
}
export function readiness(suite,row){
 if(retiredIds.has(row.id))return "retired";
 if(row.scope==='excluded')return 'non_source';
 if(row.scope==='inlet')return 'no_query_tool';
 if(row.scope==='proposal')return 'adapter_pending';
 if(suite.bindings.gaps[row.id])return 'source_isolation';
 if(requirements[row.id]){
  const {missing,invalid}=binding(row.id);
  return invalid.length?'invalid_config':missing.length?'credential':null;
 }
 const access=suite.bindings.access[row.id];
 if(!access)return null;
 const c=credentials();
 switch(row.id){
  case '04':return c.github?.token?.trim()?null:'credential';
  case '22':return privateCalendarUrl(c.calendar?.s07IcsUrl)?null:'credential';
  case '30':return c.amap?.key?.trim()?null:'credential';
  case '18A':return c.feishu?.appId&&c.feishu.appSecret&&/^oc_[\w-]+$/.test(c.feishu.groups?.s05Eng??'')&&c.feishu.groups.s07Test===c.feishu.groups.s05Eng?null:'credential';
  default:return 'test_account_or_fixture';
 }
}
// The sole previously authorized internal group. No other tenants or writes.
export function chatFactory(c){
 const {appId,appSecret,groups}=credentials().feishu;
 const group=groups.s05Eng;
 if(!group||groups.s07Test!==group||c.appId!==appId||c.appSecret!==appSecret)throw Error('feishu_binding');
 return new FeishuClient(c,{fetchImpl:async(address,init)=>{
  const u=new URL(address),r=u.pathname;
  const login=init.method==='POST'&&r==='/open-apis/auth/v3/tenant_access_token/internal';
  const get=init.method==='GET'&&(['/open-apis/im/v1/chats','/open-apis/bot/v3/info'].includes(r)
   ||r==='/open-apis/im/v1/messages'&&u.searchParams.get('container_id')===group&&u.searchParams.get('container_id_type')==='chat');
  if(u.origin!=='https://open.feishu.cn'||(!get&&!login))throw Error('forbidden_feishu_request');
  return fetch(u,{...init,redirect:'error'});
 }});
}
export function resourceFactory(id){
 assert(isResource(id));
 const {config,missing,invalid}=binding(id);
 assert(!missing.length&&!invalid.length);
 return c=>{
  if(c.appId!==config.appId||c.appSecret!==config.appSecret)throw Error('feishu_binding');
  return new FeishuClient(c,{fetchImpl:async(address,init)=>{
   if(!permitted(id,config,new URL(address),init?.method??'GET'))throw Error('forbidden_feishu_resource');
   return fetch(address,{...init,redirect:'error'});
  }});
 };
}
export function allowed(row){
 if(retiredIds.has(row.id))return [];
 const omit=new Set(['notify_user','remember','list_activities','write_file','jd_rush_cart','taobao_rush_cart','jd_browser_login','taobao_browser_login',
 'jd_purchase_handoff','taobao_purchase_handoff','resume_save','feishu_send_message','dingtalk_create_todo']);
 return row.registryTools.filter(t=>!omit.has(t)&&!(row.id==='05C'&&t==='package_info'));
}
export function mount(suite,row,storeDir){
 const dir=suite.bindings.fixtures[row.id];
 if(!dir||row.id==='22')return;
 const from=path.resolve(root,dir);
 const to=path.join(storeDir,row.id==='40A'?'memory':'input');
 fs.mkdirSync(to,{recursive:true});
 const folder=fs.statSync(from).isDirectory();
 for(const f of walk(from)){
  assert.equal(sha(fs.readFileSync(f)),suite.fixtures[row.id][rel(f)]);
  const out=path.join(to,folder?path.relative(from,f):path.basename(f));
  fs.mkdirSync(path.dirname(out),{recursive:true});
  fs.copyFileSync(f,out,fs.constants.COPYFILE_EXCL);
  const mt=/2026-12-(\d\d)/.exec(path.basename(f))?.[1]??'10';
  const fixed=new Date('2026-12-'+mt+'T00:00:00.000Z');
  fs.utimesSync(out,fixed,fixed);
 }
 return folder||row.id==='28'?to:path.join(to,path.basename(from));
}
export async function connection(suite,row,storeDir,record,store){
 const reason=readiness(suite,row);
 if(reason)throw Error(reason);
 const input=mount(suite,row,storeDir);
 const vars=credentials();
 const fields={'11':'vaultPath','15':'archivePath','17':'archiveDir','27A':'dataPath','27B':'dataPath','28':'billsDir','37':'exportPath'};
 const id=row.id;
 const config=fields[id]?{[row.modules[0]]:{[fields[id]]:input}}:{};
 if(requirements[id]){
  const b=binding(id);
  if(b.browserSession){
   assert(({ '35A':'jd','36A':'taobao','38A':'boss','39A':'maimai' })[id]===b.key&&store?.dir===storeDir&&!b.missing.length&&!b.invalid.length,'browser_session_unavailable');
   const selected=()=>{
    const app=loadAccess()[b.key];
    return app?.heronSession===b.browserSession&&!app[requirements[id][1]];
   };
   if(id==='38A'||id==='39A'){
    const bind=id==='38A'?bindBossSearch:bindMaimaiSearch;
    const search=id==='38A'?searchBossBrowser:searchMaimaiBrowser;
    bind(store,async(keyword,city)=>{
     if(!selected())throw Error(b.key+'_login_required');
     return search(b.browserSession,keyword,city,record);
    });
   }else{
    const bind=b.key==='jd'?bindJdSearchProfile:bindTaobaoSearchProfile;
    bind(store,()=>selected()?shoppingSessionDir(b.key,b.browserSession)||'':'');
   }
   record('setup',{type:'heron_'+b.key+'_search'});
  }
  config[b.key]=b.config;
 }
 if(id==='04')config.github={token:vars.github.token,defaultRepo:'cli/cli'};
 if(id==='30')config.amap={apiKey:vars.amap.key};
 if(id==='18A'){
  const {appId,appSecret,groups}=vars.feishu;
  const client=chatFactory({appId,appSecret});
  const chats=await client.listChats();
  if(chats.length!==1||chats[0].chatId!==groups.s05Eng||chats[0].external||chats[0].chatMode==='p2p')throw Error('feishu_group_mismatch');
  config.feishu={appId,appSecret,defaultChatId:groups.s05Eng,watchEnabled:false,watchChats:[groups.s05Eng],mode:'poll'};
 }
 if(id==='22'){
  const url=vars.calendar.s07IcsUrl;
  const check=compareFixture((await safeFetchText(url)).text);
  record('setup',{type:'calendar_match',...check});
  if(!check.ok)throw Error('calendar_mismatch');
  config.calendar={icsUrl:url};
 }
 const tools=allowed(row);
 const patches=suite.catalog.find(p=>p.id===id).modules.map(k=>({key:k,config:config[k]??{}}));
 return {tools,patches};
}
export async function configure(suite,row,store,record,api){
 const {tools,patches}=await connection(suite,row,store.dir,record,store);
 const views=(await api('/api/plugins')).plugins;
 for(const p of views){
  const choose=patches.find(q=>p.id===q.key);
  if(!choose&&!p.enabled&&!p.locked)continue;
  const enabled=!!choose||p.locked;
  const selected=Object.fromEntries(p.tools.map(t=>[t.name,tools.includes(t.name)]));
  await api('/api/plugins/'+p.id,{method:'PATCH',body:JSON.stringify({enabled,tools:selected,...(choose?{config:choose.config}:{})})});
 }
 const active=(await api('/api/plugins')).plugins.filter(p=>p.enabled);
 const actual=active.flatMap(p=>p.tools.filter(t=>t.enabled).map(t=>t.name)).sort();
 record('setup',{type:'scope',id:row.id,modules:active.map(p=>p.id),tools:actual});
 assert.deepEqual(actual,[...tools].sort(),'unexpected tool permissions');
 return tools;
}
