import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {root,json} from '../../lib/business-plan.mjs';

const dir=path.resolve(process.argv[2]),publicOnly=process.argv.includes('--public');
const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const index=json(path.join(dir,'sha256.json'));
for(const name of ['RESULTS.md','coverage.md','failures.md','evidence.json',...Array.from({length:6},(_,i)=>'b0'+(i+1)+'.md')])assert(index[name],name);
for(const [name,h] of Object.entries(index)){
  assert(/^[a-zA-Z0-9_-]+\.(md|json)$/.test(name));
  const file=path.join(dir,name);
  assert.equal(digest(file),h,name);
  const s=fs.readFileSync(file,'utf8');
  assert(!/(?:sk-[0-9a-zA-Z_-]{20,}|github_pat_[A-Za-z0-9_]+|ghp_[A-Za-z0-9]{20,}|(?:oc|ou)_[a-z0-9]{25,}|private-[\da-f]{24,}|Bearer [A-Za-z0-9_.-]{20,})/.test(s),'sensitive identifier in '+name);
}
const p=json(path.join(dir,'evidence.json'));
const attempts=p.rows.flatMap(x=>x.attempts);
const sum=(a,k)=>a.reduce((s,x)=>s+x[k],0);
const versions=new Map(p.versions.map(x=>[x.label,x]));
if(p.progression){
  assert(index['history.md']&&index['observations.md']);
  for(const [label,rows] of [['一次性',p.rows.filter(r=>r.batch!=='b06')],['常驻',p.rows.filter(r=>r.batch==='b06')]]){
    const series=p.progression.filter(s=>s.group===label);
    assert.equal(sum(series,'tariff'),sum(rows,'tariff'));
    assert.equal(sum(series,'initial'),rows.filter(r=>r.first!=='OPEN').length);
    assert.equal(series.at(-1).passed,rows.filter(r=>r.latest==='PASS').length);
    assert.equal(series.at(-1).total,rows.filter(r=>!['OPEN','PENDING'].includes(r.latest)).length);
    for(const s of series){
      const next=rows.map(r=>r.attempts.findLast(a=>a.submitted&&a.version<=s.label));
      assert.equal(s.passed,next.filter(t=>t?.verdict==='PASS').length);
      assert.equal(s.total,next.filter(t=>t?.verdict).length);
      assert.equal(s.pending,next.filter(t=>t&&!t.verdict).length);
    }
  }
  const sealed=attempts.filter(a=>a.submitted&&a.window&&a.traceHash);
  assert.equal(p.observations.length,sealed.length);
  assert.equal(new Set(p.observations.map(a=>a.runId+'/'+a.id)).size,sealed.length);
  for(const o of p.observations){
    const a=sealed.find(t=>t.id===o.id&&t.runId===o.runId);
    assert(a&&o.version===a.version);
    const row=p.rows.find(r=>r.id===o.id);
    assert.equal(o.latest,row.attempts.findLast(t=>t.submitted)===a);
    assert.equal(o.runs.filter(t=>t.state==='done'&&!t.assisted).length,a.window.autonomous);
    assert(o.runs.every(t=>t.receipts.every(name=>row.required.includes(name))));
    if(a.verdict==='PASS'){
      const ok=o.runs.filter(t=>t.state==='done'&&!t.assisted&&row.required.every(name=>t.receipts.includes(name)));
      assert(new Set(ok.map(t=>t.runId)).size>=5);
    }
  }
}
assert.equal(p.plugins.length,36);
assert.equal(p.rows.length,180);
assert.equal(new Set(p.rows.map(x=>x.id)).size,p.rows.length);
assert.equal(new Set([...p.plugins,...p.untested].map(x=>x.id)).size,61);
assert.equal(new Set(p.versions.map(v=>v.suiteHash)).size,1);
for(const group of [p,...p.plugins]){
  const rows=group===p?p.rows:p.rows.filter(x=>x.plugin===group.id);
  if(group!==p)assert.equal(rows.length,5);
  for(const k of ['first','latest']){
    const pass=rows.filter(x=>x[k]==='PASS').length;
    assert.equal(pass,group[k].ok);
    assert.equal(rows.filter(x=>!['OPEN','PENDING'].includes(x[k])).length,group[k].n);
  }
}
for(const row of p.rows){
  assert(/^AT-[0-9]{2}[A-Z]?-\d\d$/.test(row.id));
  const submitted=row.attempts.filter(t=>t.submitted).sort((a,b)=>a.runId.localeCompare(b.runId));
  for(const [k,a] of [['first',submitted[0]],['latest',submitted.at(-1)]])
    assert.equal(row[k],a?a.verdict??'PENDING':'OPEN',row.id);
  for(const k of ['amount','held','tariff'])assert.equal(row[k],sum(row.attempts,k));
  assert(new Set(submitted.map(a=>a.taskHash).filter(Boolean)).size<=1);
}
for(const a of p.accounts){
  assert(a.committed===a.billed+a.held&&a.committed<=a.limit&&a.limit===3000000000);
  const subset=attempts.filter(t=>versions.get(t.version).account===a.account);
  if(p.fixed){assert.equal(sum(subset,'amount'),a.billed);assert.equal(sum(subset,'held'),a.held)}
}
assert.equal(sum(p.accounts,'billed'),p.billed);
assert.equal(sum(p.accounts,'held'),p.inFlight);
assert.equal(sum(attempts,'tariff'),p.tariff);
if(process.argv.includes('--final')){
  assert(p.fixed&&p.first.n===180&&p.latest.n===180&&p.latest.submitted===180&&p.first.submitted===180);
  assert.equal(attempts.filter(a=>a.submitted&&!a.verdict).length,0);
}
let traces=0,judgments=0;
if(!publicOnly)for(const a of attempts.filter(t=>t.submitted&&t.verdict)){
  assert(/^\d{8}T\d{9}Z-[0-9a-f]{8}$/.test(a.runId)&&/^AT-\d{2}[A-Z]?-\d\d$/.test(a.id));
  const base=path.join(root,'test/.private/atomic/runs',a.runId);
  const manifest=json(path.join(base,'manifest.json')),v=versions.get(a.version);
  for(const k of ['appHash','harnessHash','suiteHash','model'])assert.equal(manifest[k],v[k]);
  const folder=path.join(base,a.id);
  assert.equal(digest(path.join(folder,'trace.jsonl')),a.traceHash,a.id);
  traces++;
  if(a.verdict==='INTERRUPTED')continue;
  assert.equal(digest(path.join(folder,'result.json')),a.resultHash);
  assert.equal(digest(path.join(folder,'judge.json')),a.judgeHash);
  const j=json(path.join(folder,'judge.json'));
  for(const k of ['appHash','harnessHash','suiteHash','model'])assert.equal(j[k],v[k]);
  for(const k of ['runId','taskHash','evidenceHash','verdict'])assert.equal(j[k],a[k]);
  assert.equal(j.taskId,a.id);
  if(a.verdict==='PASS'){
    assert(j.criteria.every(c=>c.status==='pass'));
    if(a.id.endsWith('-05'))assert(a.window?.full&&a.window.autonomous>=5);
  }
  judgments++;
}
console.log(JSON.stringify({fixed:p.fixed,files:Object.keys(index).length,first:p.first.n,latest:p.latest.n,traces,judgments,attempts:attempts.length,accounts:p.accounts.length}));
