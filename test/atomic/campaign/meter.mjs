import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {SpendLedger,ledgerFile,cnyPolicy,requestPolicy} from '../../../server/test-spend.ts';
import {root,json} from '../../lib/business-plan.mjs';
import {main,now,stamp,writeNew,compile,buildIdentity} from '../suite.mjs';
import {selected} from './current-scope.mjs';
import {readiness} from '../connections.mjs';

const cohort=process.env.HERON_ATOMIC_COHORT??'baseline';
export const hourly=/^hour-[a-z0-9]{2,20}$/.test(cohort);
export const cohorts=['baseline','receipt01','history02','context03','scope04','mail05','claims06'];
const index=cohorts.indexOf(cohort);
assert(index>=0||hourly);
export const variant=cohort!=='baseline';
export const privacy=cohort==='mail05';
export const repaired=index>=4;
export const history=index>=2;
export const stagePrefix=history?'h'+index+'-':'';
export const account=hourly?'atomic-'+cohort:variant?'atomic-20261228-receipt01':'atomic-20261228-30',budget=30;
export const label=history?account+'-'+cohort:account;
export const base=path.join(root,'test/.private/atomic/campaigns',label);
export const file=ledgerFile(account);
export const runs=path.join(root,'test/.private/atomic/runs');
export function totals(){
 const db=new DatabaseSync(file,{readOnly:true});
 try{
  db.exec('PRAGMA busy_timeout=8000');
  const summary=db.prepare('SELECT stage,state,count(*) as n,sum(cost) as cost,sum(miss) as miss,sum(hit) as hit,sum(output) as output FROM calls GROUP BY stage,state ORDER BY stage,state').all();
  const cap=db.prepare('SELECT cap,version FROM budget').get();
  assert(cap.version===cnyPolicy.version&&cap.cap===(hourly?baseline().budget:budget)*cnyPolicy.units);
  const billed=summary.filter(x=>x.state==='billed').reduce((a,x)=>a+x.cost,0);
  const committed=summary.reduce((a,x)=>a+x.cost,0);
  return {billed,committed,held:committed-billed,summary};
 }finally{db.close()}
}
export async function snapshot(label){
 assert(/^[a-z0-9-]+$/.test(label));
 assert(process.env.DEEPSEEK_API_KEY?.trim(),'no active model credential');
 const res=await fetch('https://api.deepseek.com/user/balance',{headers:{Authorization:'Bearer '+process.env.DEEPSEEK_API_KEY},redirect:'error',signal:AbortSignal.timeout(20000)});
 assert.equal(res.status,200);
 const out=await res.json(),balance=out.balance_infos.find(r=>r.currency==='CNY');
 assert(balance&&Number.isFinite(Number(balance.total_balance))&&Number(balance.total_balance)>=0);
 const units=Math.round(Number(balance.total_balance)*cnyPolicy.units);
 const data={at:now(),label,available:out.is_available,units,...(fs.existsSync(file)?totals():{})};
 writeNew(path.join(base,'balances',stamp()+'-'+label+'.json'),data);
 return data;
}
export function baseline(){return json(path.join(base,'plan.json'))}
export async function open(){
 assert(!hourly,'Use the gated hourly runner');
 assert(!history,'history02 must share the optimization ledger');
 assert(!fs.existsSync(file)&&!fs.existsSync(path.join(base,'plan.json')),'campaign already opened');
 const suite=compile('v1.0.2'),build=buildIdentity(suite);
 const rows=suite.catalog.filter(r=>r.scope==='atomic'&&selected.includes(r.id)&&!readiness(suite,r));
 const ids=suite.tasks.filter(t=>rows.some(r=>r.id===t.plugin)).map(t=>t.id);
 assert(rows.length===selected.length&&ids.length===selected.length*5);
 const start=await snapshot('start');
 assert(start.available&&start.units>=cnyPolicy.hold,'insufficient available balance');
 const current=new SpendLedger(file,budget);current.close();
 writeNew(path.join(base,'plan.json'),{account,budget,units:cnyPolicy.units,start,provider:build.provider,model:build.model,
  appHash:build.appHash,harnessHash:build.harnessHash,suiteHash:build.suiteHash,version:suite.version,plugins:rows.map(r=>r.id),ids});
 return {at:start.at,account,budget,ready:true,plans:ids.length,availableForBudget:start.units>=budget*cnyPolicy.units};
}
export function extendVersion(){
 assert(history&&fs.existsSync(file)&&!fs.existsSync(path.join(base,'plan.json')));
 const old=json(path.join(path.dirname(base),account+(index>2?'-'+cohorts[index-1]:''),'plan.json'));
 const build=buildIdentity(compile('v1.0.2'));
 for(const k of ['provider','model','suiteHash'])assert.equal(build[k],old[k]);
 if(repaired){
  assert.equal(requestPolicy().maxOutput,32768);
  const ref=fs.readdirSync(runs).map(d=>path.join(runs,d,'manifest.json')).filter(f=>fs.existsSync(f))
    .map(json).find(m=>m.appHash===old.appHash&&m.harnessHash===old.harnessHash);
  assert(ref);
  const changed=[...new Set([...Object.keys(ref.files),...Object.keys(build.files)])]
    .filter(k=>(privacy||!k.startsWith('server/'))&&build.files[k]!==ref.files[k]).sort();
  assert.deepEqual(changed,privacy?['server/plugins/builtin/mail-archive.ts']:index===4?
    ['test/atomic/audit.mjs','test/atomic/chat-receipts.mjs','test/atomic/check.test.mjs']:[]);
 }else assert.equal(build.harnessHash,old.harnessHash);
 assert.notEqual(old.appHash,build.appHash);
 assert.equal(old.account,account);
 const known=totals();
 assert(known.committed<=old.budget*old.units);
 writeNew(path.join(base,'plan.json'),{...old,parent:old.appHash,appHash:build.appHash,harnessHash:build.harnessHash,
   ...requestPolicy(),parentHarness:old.harnessHash,created:now(),cohort,priorMeasured:known.billed});
 console.log(cohort,account,build.appHash.slice(0,12),cny(known.billed));
}
export const cny=units=>Number((units/cnyPolicy.units).toFixed(8));
if(main(import.meta.url)){
 const label=process.argv[2];
 if(label==='open')console.log(await open());
 else if(label==='version')extendVersion();
 else{
  const row=label==='ledger'?totals():await snapshot(label);
  console.log(JSON.stringify({at:row.at,delta:row.units!==undefined?cny(baseline().start.units-row.units):undefined,
      billed:cny(row.billed),held:cny(row.held),summary:row.summary}));
 }
}
