// 39A uses a single dedicated local profile. The operator handles all input.
// No access to personal browser profiles, cookies, storage or login fields.
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {findLocalChromiumExecutable} from '../../server/plugins/builtin/life/shopping-rush.ts';
import {loadAccess,privateFile} from './access.mjs';

export const origin='https://maimai.cn';
export function searchEntry(keyword,city){
 const url=new URL('/web/search_center',origin);
 url.searchParams.set('type','job');
 url.searchParams.set('highlight','true');
 url.searchParams.set('query',[keyword,city].filter(Boolean).join(' '));
 return url;
}
function directory(create=false){
 const root=process.env.LOCALAPPDATA;
 if(!root||!path.isAbsolute(root)||root.startsWith('\\\\'))throw Error('maimai_profile_unavailable');
 let dir=fs.realpathSync.native(root);
 for(const part of ['Heron','atomic-browser','maimai']){
  dir=path.join(dir,part);
  if(create&&!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});
  if(!fs.lstatSync(dir).isDirectory()||fs.realpathSync.native(dir)!==dir)throw Error('maimai_profile_unavailable');
 }
 return dir;
}
const marker=dir=>path.join(dir,'heron-session.json');
export function maimaiSessionReady(ref){
 try{
  if(typeof ref!=='string'||!/^[a-f0-9]{64}$/.test(ref))return false;
  const dir=directory(),file=marker(dir);
  if(!fs.lstatSync(file).isFile()||fs.realpathSync.native(file)!==file||!fs.lstatSync(path.join(dir,'Default')).isDirectory())return false;
  const meta=JSON.parse(fs.readFileSync(file,'utf8'));
  return meta.platform==='maimai'&&meta.ref===ref;
 }catch{return false}
}
export async function maimaiBrowser(ref){
 const login=ref===undefined;
 if(!login&&!maimaiSessionReady(ref))throw Error('maimai_login_required');
 const executablePath=findLocalChromiumExecutable();
 if(!executablePath)throw Error('maimai_browser_missing');
 const {chromium}=await import('playwright-core');
 try{
  return await chromium.launchPersistentContext(directory(login),{
   executablePath,headless:!login,locale:'zh-CN',acceptDownloads:false,viewport:{width:1350,height:865}
  });
 }catch{throw Error('maimai_browser_unavailable')}
}
// Public job pages also work anonymously. Require access to the gated search
// page, including its rendered UI, before accepting a login or using that list.
export async function maimaiState(page){
 if(!page||page.isClosed())return 'closed';
 const url=new URL(page.url());
 if(url.origin!==origin)return 'outside';
 if(/^\/platform\/login/.test(url.pathname))return 'login';
 if(/verify|captcha|security-check/.test(url.pathname))return 'verification';
 if(!/^\/web\/search_center\/?$/.test(url.pathname))return 'redirect';
 return page.evaluate(()=>{
  if(location.origin!=='https://maimai.cn'||!/^\/web\/search_center\/?$/.test(location.pathname))return 'redirect';
  const visible=s=>[...document.querySelectorAll(s)].some(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden');
  if(/安全验证|访问异常/.test(document.title)||visible('iframe[src*="captcha"],.geetest_panel'))return 'verification';
  if(visible('.p-login,.login-reg-form, .login_btn, header a[href^="/platform/login"]'))return 'login';
  if(visible('input[name="query"],input[placeholder*="搜索"],[class*="search-input"],[class*="searchInput"],[class*="search-box"]')&&document.body.innerText.includes('搜索'))return 'signed_in';
  return 'waiting';
 }).catch(()=>'loading');
}
async function login(){
 const prior=loadAccess().maimai;
 if(!prior||prior.sessionCookie)throw Error('maimai_config_conflict');
 const context=await maimaiBrowser();
 const entry=searchEntry('数据分析','北京');
 try{
  const page=context.pages()[0]??await context.newPage();
  await page.goto(entry.href,{waitUntil:'domcontentloaded',timeout:25000});
  const until=Date.now()+300000;
  let state,stable=0,rechecked=false;
  while(Date.now()<until){
   const next=await maimaiState(page);
   if(state!==next){state=next;console.log('39A',state)}
   if(state==='closed')throw Error('maimai_login_closed');
   stable=state==='signed_in'?stable+1:0;
   if(stable>=4)break;
   if(!rechecked&&state==='redirect'&&Date.now()>until-292000){
    rechecked=true;
    await page.goto(entry.href,{waitUntil:'domcontentloaded',timeout:25000});
   }
   await delay(900);
  }
  if(stable<4)throw Error('maimai_login_unconfirmed');
 }finally{await context.close().catch(()=>{})}
 const before=fs.readFileSync(privateFile,'utf8'),data=loadAccess();
 if(JSON.stringify(data.maimai)!==JSON.stringify(prior)||data.maimai.sessionCookie)throw Error('maimai_config_changed');
 const file=marker(directory()),ref=randomBytes(32).toString('hex');
 const temp=file+'.'+randomBytes(8).toString('hex');
 fs.writeFileSync(temp,JSON.stringify({platform:'maimai',ref}),{flag:'wx',mode:0o600});
 fs.renameSync(temp,file);
 if(!maimaiSessionReady(ref)||fs.readFileSync(privateFile,'utf8')!==before)throw Error('maimai_config_changed');
 data.maimai.heronSession=ref;
 fs.writeFileSync(privateFile,(JSON.stringify(data,null,2)+'\n').replaceAll('\n',before.includes('\r\n')?'\r\n':'\n'));
 if(loadAccess().maimai?.heronSession!==ref)throw Error('maimai_config_changed');
 console.log('39A bound');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.length!==3||process.argv[2]!=='--login')throw Error('请使用 --login 打开脉脉专用登录窗口。');
 try{await login()}catch(e){
  console.error(/^maimai_[a-z_]+$/.test(e.message)?e.message:'maimai_login_error');
  process.exitCode=1;
 }
}
