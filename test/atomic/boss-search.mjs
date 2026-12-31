// Read only BOSS search results. A sign-in prompt, an interstitial or a
// page of anonymous recommendations cannot be used as evidence of a search.
import {setTimeout as delay} from 'node:timers/promises';
import {bossJobUrl,bossSearchUrl} from '../../server/plugins/builtin/life/kit.ts';
import {permitted} from './access.mjs';
import {bossOrigin,bossPageState,openBossBrowser,redirectLoop} from './boss-session.mjs';

export function bossPostings(cards){
 const jobs=new Map();
 for(const card of cards){
  let url;
  try{url=new URL(card.href,bossOrigin)}catch{continue}
  if(url.origin!==bossOrigin||url.username||url.password)continue;
  const id=/^\/job_detail\/([\w-]{5,100})\.html$/.exec(url.pathname)?.[1];
  const clean=v=>typeof v==='string'?v.replace(/\s+/g,' ').trim().slice(0,120):'';
  const title=clean(card.title),company=clean(card.company),location=clean(card.location);
  if(!id||!title||!company||!location||jobs.has(id))continue;
  jobs.set(id,{id,title,company,location,salary:clean(card.salary)||undefined,url:bossJobUrl(id),source:'boss',tags:[card.experience,card.degree].map(clean).filter(Boolean)});
 }
 return [...jobs.values()];
}

// The normal BOSS page also renders some cards without a detail anchor.
// Accept only its own successful listing response for the exact requested filters.
export function bossListResponse(url,method,request,payload){
 if(!permitted('38A',{},url,method)||!['query','city'].every(k=>url.searchParams.get(k)===request.searchParams.get(k)))return [];
 const list=payload?.zpData?.jobList;
 if(payload?.code!==0||!Array.isArray(list))return [];
 return bossPostings(list.slice(0,50).filter(v=>typeof v?.encryptJobId==='string').map(v=>({
  href:bossJobUrl(v.encryptJobId),title:v.jobName,company:v.brandName,location:v.cityName,salary:v.salaryDesc,experience:v.jobExperience,degree:v.jobDegree
 })));
}

export function visibleBossCards(){
 const cards=[];
 for(const link of document.querySelectorAll('a[href*="/job_detail/"]')){
  if(!link.getClientRects().length||getComputedStyle(link).visibility==='hidden')continue;
  const root=link.closest('li, .job-card-wrapper, .job-card-box, .job-card-wrap, .job-card, .job-list-item')||link;
  const field=selector=>root.querySelector(selector)?.innerText?.trim()||'';
  cards.push({
   href:link.href,
   title:field('.job-name, .job-title .name, .job-title-text, .job-info .name, a.job-title')||link.innerText.trim().split('\n')[0],
   company:field('.company-name, .boss-name .company, .company-info .name, .company-info .company, .brand-name'),
   location:field('.job-area, .job-location, .company-location, .job-address, .job-area-wrapper, .location'),
   salary:field('.salary, .job-salary, .salary-text'),
   experience:field('.job-info .tag-list li:first-child, .job-info .job-experience'),
   degree:field('.job-info .tag-list li:nth-child(2), .job-info .job-degree'),
  });
  if(cards.length>=50)break;
 }
 return cards;
}

// BOSS currently redirects /job to /jobs. Match the requested filters even
// when a verification redirect drops the query string. Never parse the homepage.
export function bossListMatches(actual,expected,filters){
 return actual.origin===bossOrigin&&/^\/web\/geek\/jobs?\/?$/.test(actual.pathname)&&
  ['city','query'].every(k=>actual.searchParams.has(k)
   ?actual.searchParams.get(k)===expected.searchParams.get(k):filters[k]);
}
async function displayedFilters(page,keyword,city){
 return page.evaluate(({keyword,city})=>{
  const shown=el=>!!el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
  const fields=document.querySelectorAll('[class*="search"] input, input[name="query"]');
  const cities=document.querySelectorAll('.city-name, .city-label, .city-text, .city-sel, .city-select, .city-current, .city-selected, [class*="city"] .text');
  return {query:[...fields].some(el=>shown(el)&&el.value.trim()===keyword),
   city:[...cities].some(el=>shown(el)&&el.innerText.trim()===city)};
 },{keyword,city}).catch(()=>({}));
}
export async function searchBossBrowser(ref,keyword,city,record=()=>{}){
 if(!ref)throw Error('boss_login_required');
 const request=new URL(bossSearchUrl(keyword,city));
 request.pathname='/web/geek/jobs';
 const interactive=process.env.HERON_BOSS_INTERACTIVE==='1';
 const results=new WeakMap();
 let source='page',returns=0;
 let context,state='loading',links=0,found=0,previous='',matched=false,checked=0;
 try{
  context=await openBossBrowser(ref,interactive);
  context.on('response',async res=>{
   try{
    const url=new URL(res.url()),method=res.request().method();
    if(!permitted('38A',{},url,method)||!res.ok()||!['query','city'].every(k=>url.searchParams.get(k)===request.searchParams.get(k)))return;
    const frame=res.frame(),page=frame.page();
    if(page.mainFrame()!==frame||!bossListMatches(new URL(page.url()),request,{}))return;
    const jobs=bossListResponse(url,method,request,await res.json());
    if(jobs.length)results.set(page,jobs);
   }catch{ /* An interrupted response cannot verify a job. */ }
  });
  const first=context.pages()[0]??await context.newPage();
  const looping=redirectLoop();
  let loop=false;
  first.on('framenavigated',f=>{if(f===first.mainFrame()&&looping(f.url()))loop=true});
  const response=await first.goto(request.href,{waitUntil:'domcontentloaded',timeout:25000});
  if([403,429].includes(response?.status())){state='verification';throw Error('boss_verification_required')}
  if(!response?.ok())throw Error('boss_page_unavailable');
  const until=Date.now()+(interactive?300000:16000);
  let loginSamples=0;
  do{
   await delay(800);
   const page=context.pages().at(-1);
   state=await bossPageState(page);
   if(loop){state='redirect_loop';throw Error('boss_redirect_loop')}
   if(state==='closed')throw Error('boss_browser_closed');
   if(state==='recruiter')throw Error('boss_wrong_role');
   loginSamples=state==='login'?loginSamples+1:0;
   if(!interactive&&loginSamples>=3)throw Error('boss_login_required');
   if(state==='verification'&&!interactive)throw Error('boss_verification_required');
   const url=new URL(page.url());
   const isList=url.origin===bossOrigin&&/^\/web\/geek\/jobs?\/?$/.test(url.pathname);
   const filters=isList&&state==='signed_in'?await displayedFilters(page,keyword,city):{};
   matched=isList&&bossListMatches(url,request,filters);
   const step=state+' '+(matched?'matching_list':isList?'other_filters':url.origin===bossOrigin&&url.pathname==='/'?'home':'other');
   if(step!==previous){
    if(interactive)console.log('38A',step);
    if(step==='signed_in home'&&++returns>=3)throw Error('boss_redirect_loop');
    previous=step;
   }
   if(state!=='signed_in'||!matched)continue;
   const cards=await page.evaluate(visibleBossCards).catch(()=>[]);
   links=cards.length;
   const jobs=results.get(page)??bossPostings(cards);
   if(results.has(page))source='joblist';
   found=jobs.length;
   if(found)return jobs;
   if(interactive&&links&&checked++===2){
    const fields=await page.evaluate(()=>[...new Set([...document.querySelectorAll('[class]')].filter(e=>e.getClientRects().length).flatMap(e=>[...e.classList]).filter(c=>/^(job-|company-|salary|location|brand-)[a-z-]{1,25}$/.test(c)))].slice(0,45)).catch(()=>[]);
    console.log('38A links',links,'fields',Object.keys(cards[0]).filter(k=>cards[0][k]),'selectors',fields);
   }
  }while(Date.now()<until);
  if(state==='verification')throw Error('boss_verification_required');
  if(state==='login')throw Error('boss_login_required');
  if(state!=='signed_in')throw Error('boss_session_unconfirmed');
  if(!matched)throw Error('boss_search_mismatch');
  throw Error(links?'boss_card_fields_missing':'boss_no_jobs');
 }catch(e){
  throw Error(/^boss_[a-z_]+$/.test(e.message)?e.message:'boss_browser_error');
 }finally{
  await context?.close().catch(()=>{});
  record('browser',{host:'www.zhipin.com',state,matched,source,links,found});
 }
}
