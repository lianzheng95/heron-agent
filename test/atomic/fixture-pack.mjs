// Synthetic import inputs only. No external writes or platform calls.
import fs from 'node:fs';
import path from 'node:path';
import {here,main} from './suite.mjs';
export function makePack(now=new Date()){
 const start=new Date(new Date(now.getTime()+8*3600000).toISOString().slice(0,10)+'T00:00:00Z');
 const date=n=>new Date(+start+n*86400000).toISOString().slice(0,10);
 const out={};
 const csv=(name,lines)=>{out[name+'.csv']='\uFEFF'+lines.join('\r\n')+'\r\n'};
 csv('北岸待办',['工单,标题,负责人,截止时间（北京时间）,优先级,状态',
  ...[[-2,'09:00','高','联调','林一'],[-1,'14:30','高','回退','赵二'],[0,'10:30','低','文档','林一'],[0,'19:00','高','备份','周三'],[1,'11:00','中','联调','林一'],[2,'11:30','中','验收','赵二'],[3,'16:00','低','清点','林一'],[null,'','中','复盘','周三']].map(([n,time,priority,title,owner],i)=>['T-'+(i+1),'北岸'+title,owner,n==null?'':date(n)+' '+time,priority,'未完成'].join(','))]);
 return {asOf:date(0),files:out};
}
if(main(import.meta.url)){
 const {asOf,files}=makePack();
 const dir=path.join(here,'sample-packs',asOf);
 fs.mkdirSync(dir,{recursive:true});
 for(const [name,text] of Object.entries(files)){
  const target=path.join(dir,name);
  if(fs.existsSync(target)){
   if(fs.readFileSync(target,'utf8')!==text)throw Error('已有不同内容，未覆盖 '+name);
  }else fs.writeFileSync(target,text,{flag:'wx'});
 }
 console.log(asOf,Object.keys(files).length);
}
