import {digest,type Receipt} from "./quality.js";
import {pageLimits} from "./page-limits.js";

// The caller must have received this status on the original request. Bind
// just an explicit package/repository and version that the user supplied.
// Never put URLs, response bodies or redirects into an error receipt.
export function releaseFailure(goal:string,url:unknown,status:number){
  if(typeof url!=="string"||url.length>240||!Number.isInteger(status)||status<400||status>599)return;
  const pkg=/^https:\/\/pypi\.org\/pypi\/([A-Za-z0-9][\w.-]{0,63})\/([^/]+)\/json$/.exec(url);
  const repo=/^https:\/\/api\.github\.com\/repos\/([\w.-]{1,64}\/[\w.-]{1,64})\/releases\/tags\/([^/]+)$/.exec(url);
  const parts=pkg??repo;
  if(!parts||!new RegExp(pkg?"PyPI":"GitHub","i").test(goal))return;
  const [,name,version]=parts;
  if(!/^v?\d{1,5}(?:\.\d{1,5}){1,3}(?:-?(?:rc|dev|a|b|alpha|beta)\.?\d{1,4})?$/i.test(version)||
     /secret|token|password|credential|api[-_]?key|cookie|private|\.\.|(?:^|\/)\.(?:\/|$)/i.test(name))return;
  const labels=goal.match(/[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)?/g)??[];
  if(!labels.some(v=>v.toLowerCase()===name.toLowerCase())||
     !labels.some(v=>v===version||pkg&&v==="v"+version))return;
  return (pkg?"PyPI 版本查询 ":"GitHub 发布标签查询 ")+name+" "+version+" 返回 HTTP "+status+"，未取得正文，不能据此断言版本不存在。";
}

type Page={row:Receipt;source:string;start:number;end:number;key:string;label?:string;issue:boolean;limits:Receipt["pageLimits"]};
const navStart="Skip to content Navigation Menu Sign in ";
const navEnd="to refresh your session. Dismiss alert {{ message }}";

// Only consider the original gateway text. Limit to the release/issue
// templates of a single repository. No HTML parsing or new fetches here.
function page(row:Receipt):Page|undefined{
  const source=row.excerpt;
  if(row.tool!=="web_fetch"||row.status!=="ok"||!source||source.length>12000||row.redacted||row.clipped||
    row.passages||!source.startsWith("URL: https://github.com/"))return;
  const path=/^URL: https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:releases(?:\/tag\/([\w.-]{1,96})(?:\?expanded=true)?)?|issues(?:\/(\d{1,12})|\?q=[\w%+.-]{1,240})?)\n\n/.exec(source);
  if(!path||digest(source)!==row.outputHash)return;
  const start=source.indexOf(navStart,path[0].length);
  if(start<path[0].length||start>640||!source.slice(path[0].length,start).endsWith(" · GitHub "))return;
  const pos=source.indexOf(navEnd,start);
  if(pos<start+640||pos>start+3200)return;
  const end=pos+navEnd.length;
  if(!source.slice(end,end+256).includes(" Repository navigation Code Issues "))return;
  const key=path[1]+"\n"+source.slice(start,end);
  return {row,source,start,end,key,issue:!!path[3],label:path[3]?"#"+path[3]:path[2],limits:pageLimits(row)};
}

// Called before bounding, applied afterwards. Every retained body span
// and quote keeps its source and offsets. One verbatim copy of identical
// navigation survives. No room from another site or another repo is used.
export function releaseSources(receipts:Receipt[],claims:string){
  const groups=new Map<string,Page[]>();
  for(const row of receipts){
    const item=page(row);
    if(!item)continue;
    const group=groups.get(item.key)??[];
    group.push(item);
    groups.set(item.key,group);
  }
  if(!groups.size)return;
  const mentions=new Set(claims.slice(0,72000).match(/#\d{1,12}\b|\bv?\d+(?:\.\d+){1,3}(?:[-.]?[a-z]+\d*)?\b/gi)??[]);
  return ()=>{
    for(const group of groups.values()){
      const eligible=group.filter(({row,end})=>row.clipped&&row.excerpt!.length>end+32&&
        !row.passages?.some(p=>p.offset<end));
      if(eligible.length<2)continue;
      const cited=eligible.filter(p=>p.label&&mentions.has(p.label));
      if(!cited.length)continue;
      const anchor=eligible.find(p=>!cited.includes(p))??eligible[0];
      const saved=new Map<Page,Receipt>();
      const cost=(row:Receipt)=>{
        const body=JSON.stringify(row);
        return Math.max(body.length,Buffer.byteLength(body));
      };
      // Account for both character and wire-byte deltas. Include the
      // passage instructions even if another receipt already paid for them.
      let room=-320;
      const size=(r:Receipt)=>r.excerpt!.length+(r.passages??[]).reduce((n,p)=>n+p.text.length,0);
      for(const p of eligible){
        const row=p.row;
        if(p===anchor){saved.set(p,row);continue;}
        const proposal={...row,excerpt:p.source.slice(0,p.start),
          passages:[{offset:p.end,text:row.excerpt!.slice(p.end)},...row.passages??[]],
          ...(p.limits?{pageLimits:p.limits}:{})};
        const gain=Math.min(size(row)-size(proposal),cost(row)-cost(proposal),
          JSON.stringify(row).length-JSON.stringify(proposal).length);
        if(gain<=0)continue;
        room+=gain;
        saved.set(p,proposal);
      }
      if(room<128)continue;
      const score=(p:Page)=>{
        const tail=p.source.slice(p.row.excerpt!.length);
        const refs=new Set((tail.match(/#\d{1,12}\b/g)??[]).filter(x=>mentions.has(x)));
        return tail.length<=1024?10000:Math.min(500,refs.size)+(p.issue?1:0);
      };
      const covered=new Set<string>();
      let gained=0;
      for(const p of cited.map(p=>({p,rank:score(p)})).sort((a,b)=>b.rank-a.rank).map(r=>r.p)){
        const prior=saved.get(p);
        if(!prior||room<128)continue;
        const body=p.source.slice(p.end);
        if(covered.has(body))continue;
        const begin=p===anchor?0:p.end,cut=p.row.excerpt!.length;
        // Grow the old prefix in the original coordinate space. Merge
        // overlapping passages instead of attributing them to another page.
        function extend(stop:number):Receipt{
          if(stop<p.source.length&&/[\uD800-\uDBFF]/.test(p.source[stop-1]))stop--;
          const rest=[];
          for(const span of [...p.row.passages??[]].sort((a,b)=>a.offset-b.offset)){
            if(span.offset<=stop)stop=Math.max(stop,span.offset+span.text.length);
            else rest.push(span);
          }
          const next={...prior!,excerpt:p.source.slice(0,begin?p.start:stop)};
          if(begin)rest.unshift({offset:begin,text:p.source.slice(begin,stop)});
          if(rest.length)next.passages=rest;
          else delete next.passages;
          return next;
        }
        const price=(next:Receipt)=>Math.max(size(next)-size(prior),cost(next)-cost(prior),
          JSON.stringify(next).length-JSON.stringify(prior).length);
        let lo=cut,hi=p.source.length;
        while(lo<hi){
          const mid=Math.ceil((lo+hi)/2);
          if(price(extend(mid))<=room)lo=mid;
          else hi=mid-1;
        }
        const next=extend(lo);
        const extra=size(next)-size(prior);
        if(extra<64||price(next)>room)continue;
        room-=price(next);
        saved.set(p,next);
        covered.add(body);
        gained+=extra;
      }
      if(!gained)continue;
      for(const [p,row] of saved){
        if(!row.passages)delete p.row.passages;
        Object.assign(p.row,row);
      }
    }
  };
}
