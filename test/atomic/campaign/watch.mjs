import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {DatabaseSync} from 'node:sqlite';
const root='test/.private/atomic',dir=path.join(root,'runs');
const accounts=['atomic-20261228-30','atomic-20261228-receipt01'];
const bjs=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const pool=fs.readdirSync(dir).map(d=>[path.join(dir,d),path.join(dir,d,'manifest.json')]).filter(([d,p])=>fs.existsSync(p)).map(([d,p])=>[d,bjs(p)]).filter(([d,m])=>accounts.includes(m.ledger));
const at=Date.now(),BJ=s=>new Date((typeof s==='number'?s:Date.parse(s))+28800000).toISOString().slice(11,19);
console.log(BJ(at),Math.round(os.freemem()/2**20)+' MiB');
for(const id of accounts){
 const db=new DatabaseSync(path.join(root,'..','budget-'+id+'.sqlite'),{readOnly:true});
 db.exec('PRAGMA busy_timeout=5000');
 const {n,paid}=db.prepare("select count(*) as n,sum(case when state='billed' then cost else 0 end)/1e8 as paid from calls").get();
 const holds=db.prepare("select stage,cast((? - at)/1000 as integer) as age from calls where state='held'").all(at);
 console.log(id,n,paid,'held',holds.length,holds.map(x=>x.stage+'@'+x.age).join(' '));db.close();
}
const groups={},windows=[];
for(const [d,m] of pool){
 const key=(m.ledger===accounts[0]?'A':String.fromCharCode(65+Number(m.stage.match(/-h(\d+)-/)?.[1]??1)))+m.stage.slice(2,3);
 const group=groups[key]??={n:0,finished:0,pass:0,judged:0,waiting:[],pending:[],issues:[]};
 for(const id of m.ids){
  const folder=path.join(d,id),r=path.join(folder,'result.json'),j=path.join(folder,'judge.json'),f=path.join(folder,'trace.jsonl');
  const name=id.split('-')[1];
  if(!fs.existsSync(f))continue;
  group.n++;
  if(fs.existsSync(r)){
   const row=bjs(r);group.finished++;
   if(row.status!=='pending_judge')group.issues.push(name+' '+row.status);
   if(fs.existsSync(j)){
    group.judged++;
    if(bjs(j).verdict==='PASS')group.pass++;
   }else group.waiting.push(name);
  }else if(!id.endsWith('-05'))group.pending.push(name);
  else{
   const fd=fs.openSync(f,'r'),size=fs.fstatSync(fd).size;
   const buffer=Buffer.alloc(Math.min(1200000,size));
   fs.readSync(fd,buffer,0,buffer.length,size-buffer.length);fs.closeSync(fd);
   const lines=buffer.toString('utf8').split('\n').slice(size>buffer.length?1:0,-1);
   const window=lines.findLast(x=>x.includes('"kind":"window"'));
   if(!window){group.pending.push(name);continue}
   const w=JSON.parse(window).data;
   const worker=path.join(folder,'workers');
   const archived=fs.existsSync(worker)?fs.readdirSync(worker).length:0;
   windows.push({id:key+'-'+name,deadline:BJ(w.deadline),ok:w.autonomous,failed:w.failedExecutions,archived,age:Math.floor((Date.now()-Date.parse(JSON.parse(window).at))/1000)});
  }
 }
}
for(const [k,v] of Object.entries(groups).sort(([a],[b])=>a.localeCompare(b)))console.log(k,v.pass+'/'+v.judged,'ended',v.finished+'/'+v.n,'judge',v.waiting.join(' '),'started',v.pending.join(' '),v.issues.join(' '));
const dates=windows.map(x=>x.deadline).sort();
console.log('observing',windows.length,dates.at(0),dates.at(-1),'done/failed',windows.reduce((s,r)=>s+r.ok,0),windows.reduce((s,r)=>s+r.failed,0));
if(process.argv.includes('--detail'))console.log(windows.map(x=>x.id+':'+x.ok+'/'+x.failed+'/'+x.archived+'@'+x.deadline).join(' '));
