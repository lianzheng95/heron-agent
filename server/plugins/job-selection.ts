import {digest} from "../quality.js";
import type {JobResumeMatchResult} from "../resume.js";
import type {JobRanking} from "./job-request.js";

// Store only positions and a commitment to the exact ordered shortlist.
// Neither the résumé nor job descriptions need another copy in the ledger.
export type JobRow = [label:string,score:number,url:string];
export type JobSelection = {count:number;unmatched:number[];fingerprint:string;sample?:number};

export function selectionId(request:JobRanking,rows:JobRow[],unmatched:number[],outputHash:string,sample?:number){
  return digest(JSON.stringify([request.keyword,request.count,rows,unmatched,outputHash,...(sample===undefined?[]:[sample])]));
}

export function jobSelection(request:JobRanking,
  rows:Pick<JobResumeMatchResult,"job"|"score"|"matchedReasons">[],text:string,poolSize?:number):JobSelection|undefined{
  if(!rows.length||rows.length>request.count||rows.length>30||text.length>12000)return;
  if(poolSize!==undefined&&(!Number.isSafeInteger(poolSize)||poolSize<rows.length))return;
  const sample=poolSize!==undefined&&poolSize>rows.length&&request.count===rows.length?poolSize:undefined;
  const entries:JobRow[]=[],unmatched:number[]=[];
  for(const [i,{job,score,matchedReasons}] of rows.entries()){
    if(!job.title.trim()||!job.company.trim()||!Number.isInteger(score)||score<0||score>100||
       (i>0&&rows[i-1].score<score)||!/^https:\/\/[^\s<>]+$/i.test(job.url)||
       [job.title,job.company,job.location,job.salary??""].some(v=>/[\r\n<>\u202a-\u202e\u2066-\u2069]/u.test(v)))return;
    entries.push([job.title+" — "+job.company,score,job.url]);
    if(!matchedReasons.length)unmatched.push(i+1);
  }
  if(!unmatched.length&&!sample||new Set(entries.map(e=>e[2])).size!==rows.length)return;
  // A partial shortlist can still support the pool / displayed distinction
  // when the same employer advertises one role in several locations.
  const names=entries.map(e=>e[0]);
  if(new Set(names).size!==rows.length){
    if(!sample)return;
    const blocks=text.split("\n\n").slice(1);
    if(blocks.length!==rows.length)return;
    const seen=new Set<string>(),links=new Set<string>();
    for(const [i,{job}] of rows.entries()){
      let url:URL;
      try{url=new URL(job.url);}catch{return;}
      const link=url.origin+url.pathname.replace(/\/+$/,"");
      if(links.has(link))return;
      links.add(link);
      const name=names[i];
      if(names.indexOf(name)===names.lastIndexOf(name))continue;
      const place=job.location.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu," ");
      const id=JSON.stringify([name,place]);
      if(!/\p{L}/u.test(place)||/[\p{Cc}\p{Cf}]/u.test(job.location)||
         /^(?:unknown|n\/?a|not specified|unspecified|remote|worldwide|不限|未知|未提供|不详|远程)$/u.test(place)||
         seen.has(id)||!blocks[i].split("\n",1)[0].endsWith("】"+name+"**（"+job.location+
           (job.salary?" · "+job.salary:"")+" · 来源："+job.source+"）")||
         !blocks[i].endsWith("\n   - **官方投递直达**："+job.url))return;
      seen.add(id);
    }
  }
  return {count:rows.length,unmatched,fingerprint:selectionId(request,entries,unmatched,digest(text),sample),
    ...(sample?{sample}:{})};
}
