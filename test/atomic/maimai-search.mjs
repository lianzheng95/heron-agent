// The web search hub has posts and contacts but no job tab. Request the
// official city list and match only the job title, not the rest of the card.
import {origin,maimaiBrowser,maimaiState,searchEntry} from './maimai-session.mjs';

const tidy=s=>typeof s==='string'?s.replace(/\s+/g,' ').trim().slice(0,120):'';
const compact=s=>tidy(s).replace(/\s+/g,'').toLowerCase();
export function maimaiPostings(cards,keyword,city){
 const jobs=new Map(),needle=compact(keyword);
 if(!needle||!tidy(city))return [];
 for(const card of cards){
  let url;
  try{url=new URL(card.href,origin)}catch{continue}
  if(url.origin!==origin||url.username||url.password)continue;
  const id=/^\/n\/job\/geo\/([\w-]{5,100})$/.exec(url.pathname)?.[1];
  const title=tidy(card.title),company=tidy(card.company),location=tidy(card.location);
  if(!id||jobs.has(id)||!company||!compact(title).includes(needle))continue;
  if(location!==city&&location!==city+'市'&&!location.startsWith(city+'·'))continue;
  jobs.set(id,{id,title,company,location,salary:tidy(card.salary)||undefined,url:origin+url.pathname,source:'maimai',tags:[]});
 }
 return [...jobs.values()];
}
export function readMaimaiList(city){
 const shown=el=>!!el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
 const selected=[...document.querySelectorAll('button[class*="__isSelected"]')].some(el=>shown(el)&&el.innerText.trim()===city);
 const login=[...document.querySelectorAll('header a[href^="/platform/login"]')].some(el=>shown(el)&&/登录/.test(el.innerText));
 const cards=[];
 for(const el of document.querySelectorAll('a[href*="/n/job/geo/"]')){
  if(!shown(el))continue;
  const field=key=>el.querySelector('[class$="__'+key+'"],[class*="__'+key+' "]')?.innerText.trim()||'';
  cards.push({href:el.href,title:field('jobTitle'),salary:field('jobSalary'),company:field('companyName'),location:field('jobMetaItem')});
 }
 const next=[...document.links].find(a=>shown(a)&&a.innerText.trim()==='下一页');
 return {cards,selected,login,next:next?.href};
}
export function maimaiPageMatches(actual,city,number){
 return actual.origin===origin&&actual.pathname==='/n/platform/job-list'&&
  actual.searchParams.get('city')===city&&(actual.searchParams.get('page')??'1')===String(number);
}
// Keep only visible job requirements on the exact listing's own detail page.
export function maimaiRequirements(detail){
 const title=tidy(detail.title),company=tidy(detail.company);
 const tags=[...new Set((detail.tags||[]).map(tidy).filter(s=>s&&s.length<30&&
    /年|经验|本科|学历|硕士|博士|大专|专科|高中|中专/.test(s)&&!/\d{7}/.test(s)))].slice(0,4);
 const raw=String(detail.text??'').replace(/\s+/g,' ');
 const match=/(任职要求|岗位要求|职位要求|任职资格|应聘要求|招聘要求|任职条件|资格要求|岗位资格)[：:\s]*([\s\S]{3,})/.exec(raw);
 const fragment=match?.[0].split(/(?:联系方式|投递方式|职位福利|工作地点|公司介绍|微信|邮箱|手机号|办公地点|公司福利)/)[0].slice(0,240).trim();
 return {title,company,tags,description:fragment&&!/[@<>]|\d{7}|https?:/i.test(fragment)?fragment:undefined};
}
export function readMaimaiDetail(){
 const visible=el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
 const fields=key=>[...document.querySelectorAll('[class$="__'+key+'"],[class*="__'+key+' "]')].filter(visible).map(e=>e.innerText.trim());
 return {title:fields('titleLine')[0],company:fields('companyName')[0],tags:fields('requirement'),text:fields('description')[0],
  blocked:[...document.querySelectorAll('header a[href^="/platform/login"],.captcha,iframe[src*="captcha"]')].some(visible)};
}
export async function searchMaimaiBrowser(ref,keyword,city,record=()=>{}){
 if(!ref)throw Error('maimai_login_required');
 let context,state='loading',matched=false,pages=0,scanned=0;
 const jobs=new Map();
 try{
  context=await maimaiBrowser(ref);
  const page=context.pages()[0]??await context.newPage();
  async function visit(url){
   const res=await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:20000});
   const final=new URL(page.url());
   if([403,429].includes(res?.status())||/verify|captcha|security-check/.test(final.pathname))throw Error('maimai_verification_required');
   if(final.origin!==origin||final.pathname.startsWith('/platform/login'))throw Error('maimai_login_required');
   if(!res?.ok())throw Error('maimai_page_unavailable');
   return final;
  }
  const gate=searchEntry(keyword,city);
  await visit(gate);
  for(let i=0;i<16;i++){
   await page.waitForTimeout(450);
   state=await maimaiState(page);
   if(['signed_in','verification','login'].includes(state))break;
  }
  if(state==='verification')throw Error('maimai_verification_required');
  if(state!=='signed_in'||new URL(page.url()).searchParams.get('query')!==gate.searchParams.get('query'))throw Error('maimai_login_required');
  // A small search sample is enough. Stop once two named employers match.
  for(let n=1;n<=3;n++){
   const url=new URL('/n/platform/job-list',origin);
   url.searchParams.set('city',city);
   if(n>1)url.searchParams.set('page',String(n));
   const actual=await visit(url);
   if(!maimaiPageMatches(actual,city,n))throw Error('maimai_city_mismatch');
   await page.locator('a[href*="/n/job/geo/"]').first().waitFor({state:'visible',timeout:7500}).catch(()=>{});
   const result=await page.evaluate(readMaimaiList,city);
   if(result.login)throw Error('maimai_login_required');
   if(!result.selected||!maimaiPageMatches(new URL(page.url()),city,n))throw Error('maimai_city_mismatch');
   matched=true;
   pages++;
   scanned+=result.cards.length;
   for(const job of maimaiPostings(result.cards,keyword,city))jobs.set(job.id,job);
   if(!result.next||!maimaiPageMatches(new URL(result.next),city,n+1)||[...jobs.values()].filter(j=>j.company!=='某公司').length>=2)break;
  }
  const selected=[...jobs.values()].sort((a,b)=>Number(a.company==='某公司')-Number(b.company==='某公司')).slice(0,2);
  for(const job of selected){
   try{
    if((await visit(new URL(job.url))).href!==job.url){record('detail',{status:'redirect'});break}
    await page.waitForFunction(()=>document.querySelector('[class*="__description"]')?.innerText.trim()&&
      ![...document.querySelectorAll('header a[href^="/platform/login"]')].some(el=>el.getClientRects().length),null,{timeout:6000}).catch(()=>{});
    const detail=await page.evaluate(readMaimaiDetail);
    if(detail.blocked||page.url()!==job.url){record('detail',{status:detail.blocked?'blocked':'redirect'});break}
    const {title,company,tags,description}=maimaiRequirements(detail);
    if(!compact(title).includes(compact(job.title))||company&&compact(company)!==compact(job.company)){
     record('detail',{status:!compact(title).includes(compact(job.title))?'title_mismatch':'company_mismatch'});continue
    }
    record('detail',{status:tags.length||description?'read':'missing'});
    Object.assign(job,{tags,description});
   }catch(e){record('detail',{status:/^maimai_[a-z_]+$/.test(e.message)?e.message:'unavailable'});break} // No retry on a gate. Leave missing details unknown.
  }
  return [...selected,...[...jobs.values()].filter(j=>!selected.includes(j))];
 }catch(e){
  throw Error(/^maimai_[a-z_]+$/.test(e.message)?e.message:'maimai_browser_error');
 }finally{
  await context?.close().catch(()=>{});
  record('browser',{host:'maimai.cn',state,matched,source:'city_list',pages,scanned,found:jobs.size});
 }
}
