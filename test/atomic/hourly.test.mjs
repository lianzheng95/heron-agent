import test from 'node:test';
import assert from 'node:assert/strict';
import {compile,hourPolicy} from './suite.mjs';
import {compareSample,observationDecision,trackedSample} from '../../server/observation-delta.ts';
import {windowValid} from './audit.mjs';
import {lease} from './session.mjs';
import {observeCase} from '../lib/business-observation.mjs';

test('one-hour policy changes only the observation duration and cadence',()=>{
 const a=compile('v1.0.2'),b=compile('v1.1.1');
 assert.equal(b.baseHash,a.suiteHash);
 for(const [i,t] of b.tasks.entries()){
  const old=a.tasks[i];
  if(!t.observation)assert.deepEqual(t,old);
  else{
    assert.deepEqual(t.required,old.required);
    assert.equal(t.sourceHash,old.sourceHash);
    assert.deepEqual(t.criteria.slice(0,-1),old.criteria.slice(0,-1));
    assert.equal(t.observation.durationMs,3600000);
    assert.equal(t.observation.minExecutions,5);
    assert.equal(t.prompts[0].replace('9 分钟，连续观察 1 小时','30 分钟，连续观察 3 小时'),old.prompts[0]);
  }
 }
});
test('hourly evaluation counts distinct genuinely completed workers only',()=>{
 const policy=hourPolicy,start=Date.parse("2026-01-01T12:00Z");
 const cadence=lease({observation:policy},()=>{});
 assert.equal(cadence({frequency:'daily'},new Date(start),new Date(start+86400000)).valueOf(),start+540000);
 const probe=observeCase({start,subjects:[{id:'s'}],policy,hasTrace:()=>true});
 assert.equal(probe.deadline-start,3600000);
 const started=new Date(start).toISOString(),deadline=new Date(start+policy.durationMs).toISOString();
 const executed=Array.from({length:5},(_,i)=>({taskId:'t'+i,runId:'r'+i,subjectId:'s',status:'completed',startedAt:started,endedAt:deadline}));
 const workers=new Map(executed.map(x=>[x.runId,{taskId:x.taskId,status:'done',tools:new Set(['read'])}]));
 const w={started,deadline,policy,executed,full:true,autonomousWindow:true,subjects:['s']};
 const ok=patch=>windowValid({...w,...patch},workers,['read'],policy);
 assert(ok({}));assert(!windowValid(w,workers,['read']));
 for(const patch of [{full:false},{policy:{...policy,minExecutions:4}},{deadline:started},
   {executed:[...executed.slice(0,4),executed[0]]},{executed:executed.map((x,i)=>({...x,assisted:!i}))}])assert(!ok(patch));
 workers.get('r4').tools.clear();assert(!ok({}));
});
test('changes outside the requested latest records do not produce false alerts',()=>{
 const s={kind:'version',scope:'topic',items:Array.from({length:20},(_,i)=>({key:String(i),value:'v1'}))};
 const pick=goal=>trackedSample(goal,'arxiv_search',s);
 const first=pick('最新 5 篇');
 assert.equal(first.items.length,5);
 s.items[5]={key:'5',value:'v2'};
 assert.equal(compareSample(pick('最近五篇'),first).status,'unchanged');
 s.items[0]={key:'0',value:'v2'};
 assert.equal(compareSample(pick('前5篇'),first).status,'changed');
 assert.equal(pick('最新 21 篇'),undefined);
 assert.equal(pick('前 3 篇和前 5 篇'),undefined);
 assert.equal(s.items.length,20);
});
test('a ranking is compared by stable ID, excluding new entries from increases',()=>{
 const sample=items=>({kind:'score',scope:'front',items:items.map(([key,value])=>({key,value}))});
 const before=sample([['a',1357],['b',974],['c',593],['d',545],['e',498]]);
 const after=sample([['b',1058],['a',1380],['c',596],['d',549],['e',499]]);
 const delta=compareSample(after,before);
 assert.deepEqual(delta.leaders,['b']);assert.equal(delta.maxIncrease,84);
 assert.equal(observationDecision('得分变化','hn_top_stories',after,delta),'changed');
 assert.equal(compareSample(before,before).status,'unchanged');
 assert.equal(compareSample(before).status,'baseline');
 assert.equal(compareSample(after,{...before,scope:'other'}),undefined);
 assert.equal(compareSample(sample([['a',2],['a',3]])),undefined);
 const replace=compareSample(sample([['x',5000],['c',599]]),before);
 assert.equal(replace.maxIncrease,6);
 assert.deepEqual(replace.left,['a','b','d','e']);
});
test('distinguish content vs metadata changes, and new versions vs identical values',()=>{
 const base={kind:'file',scope:'a',items:[{key:'note',value:'old',stamp:'t'}]};
 const row=base.items[0];
 for(const [change,type] of [[{},'same'],[{stamp:'new'},'timeOnly'],[{value:'new'},'modified']])
   assert.equal(compareSample({...base,items:[{...row,...change}]},base).changes[0].type,type);
 const release={kind:'version',scope:'repo',items:[{key:'stable',value:'v1'}]};
 assert.equal(observationDecision('最新正式版','github_repo_releases',release,compareSample(release,release)),'unchanged');
 const version={...release,items:[{key:'stable',value:'v2'}]};
 assert.equal(observationDecision('最新正式版','github_repo_releases',version,compareSample(version,release)),'changed');
});
