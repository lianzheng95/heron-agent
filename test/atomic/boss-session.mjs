// 38A gets a dedicated local browser. No personal profiles, exported cookies
// or profile paths from tool arguments. Only a random binding ID goes in atomic.json.
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {findLocalChromiumExecutable} from '../../server/plugins/builtin/life/shopping-rush.ts';
import {bossSearchUrl} from '../../server/plugins/builtin/life/kit.ts';
import {loadAccess,privateFile} from './access.mjs';

export const bossOrigin='https://www.zhipin.com';
function profileDir(create=false){
 const root=process.env.LOCALAPPDATA;
 if(!root||!path.isAbsolute(root)||root.startsWith('\\\\'))throw Error('boss_profile_unavailable');
 let dir=fs.realpathSync.native(root);
 for(const part of ['Heron','atomic-browser','boss']){
  dir=path.join(dir,part);
  if(create&&!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});
  if(!fs.lstatSync(dir).isDirectory()||fs.realpathSync.native(dir)!==dir)throw Error('boss_profile_unavailable');
 }
 return dir;
}
function marker(dir){return path.join(dir,'heron-session.json')}
export function bossSessionReady(ref){
 try{
  const dir=profileDir(),file=marker(dir);
  if(!/^[a-f0-9]{64}$/.test(ref)||!fs.lstatSync(file).isFile()||fs.realpathSync.native(file)!==file)return false;
  const meta=JSON.parse(fs.readFileSync(file,'utf8'));
  return meta.platform==='boss'&&meta.ref===ref&&fs.lstatSync(path.join(dir,'Default')).isDirectory();
 }catch{return false}
}
export async function openBossBrowser(ref,visible=false){
 const login=ref===undefined;
 if(!login&&!bossSessionReady(ref))throw Error('boss_login_required');
 const dir=profileDir(login),executablePath=findLocalChromiumExecutable();
 if(!executablePath)throw Error('boss_browser_missing');
 const {chromium}=await import('playwright-core');
 try{
  return await chromium.launchPersistentContext(dir,{
   executablePath,headless:!(login||visible),locale:'zh-CN',viewport:{width:1366,height:850},acceptDownloads:false
  });
 }catch{throw Error('boss_browser_unavailable')}
}

// Inspect only sign-in controls. Never return account names, messages or contact details.
export async function bossPageState(page){
 if(!page||page.isClosed())return 'closed';
 if(page.url().startsWith('about:blank'))return 'blank';
 const url=new URL(page.url());
 if(url.origin!==bossOrigin)return 'outside';
 if(/^\/web\/passport\/zp\/(403|429)\.html\/?$/i.test(url.pathname))return 'verification';
 return page.evaluate(()=>{
  if(location.origin!=='https://www.zhipin.com')return 'outside';
  const visible=el=>!!el?.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
  const shown=selector=>[...document.querySelectorAll(selector)].some(visible);
  if(/security-check|captcha|verify/i.test(location.pathname)||/安全验证|访问验证|访问异常/.test(document.title)||
    shown('.geetest_panel, .verify-dialog, .captcha-box, iframe[src*="captcha"]'))return 'verification';
  if(/^\/web\/user(?:\/|$)/.test(location.pathname)||shown('.login-dialog'))return 'login';
  if(/^\/web\/boss\//.test(location.pathname))return 'recruiter';
  if(shown('.nav-figure img, .nav-figure .label-text, .user-nav .user-avatar, .user-nav .avatar, #header .user-info img, .user-nav a[href*="/web/geek/chat"], #header a[href*="/web/geek/resume"]'))return 'signed_in';
  if(shown('.btn-login, .login-register, #header a[href*="/web/user/"]'))return 'login';
  return 'waiting';
 }).catch(()=>'loading');
}
// Count returns to the sign-in page, not repeated samples of a steady QR screen.
export function redirectLoop(){
 let previous='',returns=0;
 return value=>{
  let url;try{url=new URL(value)}catch{return false}
  if(url.origin!==bossOrigin)return false;
  const step=/^\/web\/user(?:\/|$)/.test(url.pathname)?'login':/^\/web\/geek\/jobs?\/?$/.test(url.pathname)?'jobs':'';
  if(step==='login'&&previous==='jobs')returns++;
  if(step)previous=step;
  return returns>=3;
 };
}
async function signIn(){
 const prior=loadAccess().boss;
 if(!prior||prior.sessionCookie)throw Error('boss_config_conflict');
 const context=await openBossBrowser();
 try{
  const page=context.pages()[0]??await context.newPage();
  await page.goto(bossSearchUrl('后端开发','北京'),{waitUntil:'domcontentloaded',timeout:30000}).catch(()=>{});
  await page.bringToFront().catch(()=>{});
  const until=Date.now()+300000;
  let state='',stable=0;
  const looping=redirectLoop();
  while(Date.now()<until){
   const current=context.pages().at(-1);
   const next=await bossPageState(current);
   if(looping(current?.url()))throw Error('boss_redirect_loop');
   if(next!==state){console.log('38A',next);state=next}
   if(state==='closed')throw Error('boss_login_closed');
   if(state==='blank'&&Date.now()>until-285000)throw Error('boss_blank_page');
   stable=state==='signed_in'?stable+1:0;
   if(stable>=3)break;
   await delay(900);
  }
  if(stable<3)throw Error('boss_login_unconfirmed');
 }finally{await context.close().catch(()=>{})}

 const before=fs.readFileSync(privateFile,'utf8'),data=loadAccess();
 if(JSON.stringify(data.boss)!==JSON.stringify(prior)||data.boss.sessionCookie)throw Error('boss_config_changed');
 const dir=profileDir(),file=marker(dir),ref=randomBytes(32).toString('hex');
 if(fs.existsSync(file)&&(!fs.lstatSync(file).isFile()||fs.realpathSync.native(file)!==file))throw Error('boss_profile_unavailable');
 const temp=file+'.'+randomBytes(8).toString('hex');
 fs.writeFileSync(temp,JSON.stringify({platform:'boss',ref}),{flag:'wx',mode:0o600});
 fs.renameSync(temp,file);
 if(!bossSessionReady(ref)||fs.readFileSync(privateFile,'utf8')!==before)throw Error('boss_config_changed');
 data.boss.heronSession=ref;
 fs.writeFileSync(privateFile,(JSON.stringify(data,null,2)+'\n').replaceAll('\n',before.includes('\r\n')?'\r\n':'\n'));
 if(loadAccess().boss?.heronSession!==ref)throw Error('boss_config_changed');
 console.log('38A bound');
}
// Manual handoff for a verification loop. Opening a window never issues a receipt.
async function openForReview(home=false){
 const app=loadAccess().boss;
 if(!app||app.sessionCookie||!bossSessionReady(app.heronSession))throw Error('boss_login_required');
 const executable=findLocalChromiumExecutable();
 if(!executable)throw Error('boss_browser_missing');
 const {spawn}=await import('node:child_process');
 const {once}=await import('node:events');
 const target=new URL(bossSearchUrl('后端开发','北京'));
 target.pathname='/web/geek/jobs';
 const child=spawn(executable,['--user-data-dir='+profileDir(),'--new-window',home?bossOrigin+'/':target.href],{stdio:'ignore',detached:true});
 await once(child,'spawn');
 child.unref();
 console.log('38A review_only');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.length!==3||!['--login','--open','--home'].includes(process.argv[2]))throw Error('请使用 --login 打开 BOSS 直聘专用登录窗口。');
 try{if(process.argv[2]!=='--login')await openForReview(process.argv[2]==='--home');else await signIn()}catch(e){
  console.error(/^boss_[a-z_]+$/.test(e.message)?e.message:'boss_login_error');
  process.exitCode=1;
 }
}
