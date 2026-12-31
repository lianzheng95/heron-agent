import {digest,type Contract,type Receipt} from "./quality.js";
import {releaseRequest} from "./github-evidence.js";
import {marksFor} from "./apps/online-evidence.js";
import type {Candidate} from "./verifier.js";

type Args=Record<string,unknown>;
type Binding={source:number;labelAt:number;labelSize:number};
export type CountEdit=Binding&{before:string;after:string;changes:number};
type Sample=Binding&{label:string;slug:string;owner?:string;count:number;size:number;days:number};

const assertion=/窗口内(?:完整计数|无截断)/;
export function hasReleaseClaim(tool:string,a:Args){
  if(tool==="write_file")return (!a.mode||a.mode==="overwrite")&&typeof a.content==="string"&&assertion.test(a.content);
  if(tool==="docs_create")return typeof a.markdown==="string"&&assertion.test(a.markdown);
  if(tool==="slides_create"||tool==="sheets_write_range"){
    const value=tool==="slides_create"?a.slides:a.values;
    return Array.isArray(value)&&assertion.test(JSON.stringify(value));
  }
  return false;
}

function windowDays(goal:string,ops:Receipt[]){
  if(!/GitHub/i.test(goal)||!/抽样口径/.test(goal)||!/最近\s*[Nn\d]+\s*条|单页|上限/.test(goal)||
     /逐字|原文照|照录|原样|转录|引用以下|禁止修改|不得改|示例|改写以下|翻译|逐页|翻页|全量拉取/.test(goal))return;
  if(ops.some(r=>r.status==="ok"&&(r.tool==="read_file"||
      r.tool==="web_fetch"&&(!r.excerpt||/\/(?:releases|tags)(?:[/?#\s]|$)/i.test(r.excerpt.split("\n")[0])))))return;
  return releaseRequest(goal).days;
}

// Only the gateway's structured single-page counters can ground a change.
// A body snippet, a model argument or another project with the same count cannot.
function sampleFor(goal:string,ops:Receipt[],days:number,b:Binding):Sample|undefined{
  const r=ops[b.source-1],p=r?.parameters;
  const label=goal.slice(b.labelAt,b.labelAt+b.labelSize);
  if(!r||r.tool!=="github_repo_releases"||r.status!=="ok"||r.redacted||!p||p.singlePage!==true||
     p.unknownPublished!==0||p.unknownTrack!==0||typeof p.includePrereleases!=="boolean"||
     typeof p.windowStartUtc!=="string"||typeof p.windowEndUtc!=="string"||
     Date.parse(p.windowEndUtc)-Date.parse(p.windowStartUtc)!==(days-1)*86400000||
     typeof p.windowCount!=="number"||typeof p.returnedCount!=="number"||
     !Number.isSafeInteger(p.windowCount)||p.windowCount<1||p.windowCount>=p.returnedCount||
     !Number.isSafeInteger(p.returnedCount)||p.returnedCount>20||p.limit!==p.returnedCount||
     !/^[a-zA-Z0-9][\w .+-]{1,63}$/.test(label))return;
  const slug=/^仓库 ([\w.-]+\/[\w.-]+) 单页样本，/.exec(r.excerpt??"")?.[1];
  if(!slug||!goal.match(/[\w.-]+\/[\w.-]+/g)?.includes(slug)||ops.filter(o=>o.tool===r.tool&&o.status==="ok"&&
     o.excerpt?.toLowerCase().startsWith("仓库 "+slug.toLowerCase()+" ")).length!==1)return;
  const brand=label.split(" ")[0].toLowerCase();
  if(!slug.toLowerCase().split("/").some(part=>part===brand||part.startsWith(brand+"-")))return;
  const owner=slug.split("/")[0];
  const unique=ops.filter(o=>o.tool===r.tool&&o.status==="ok"&&
    o.excerpt?.toLowerCase().startsWith("仓库 "+owner.toLowerCase()+"/")).length===1;
  return {...b,label,slug,count:p.windowCount,size:p.returnedCount,days,
    owner:unique&&label.toLowerCase().startsWith(owner.toLowerCase()+" ")?label.slice(0,owner.length):undefined};
}

function releaseColumn(header:string,days:number){
  return header.replace(/\s/g,"").match(/^近(\d+)天(?:Releases?|发布)(?:数|次数)?(?:[（(].*)?$/i)?.[1]===String(days);
}
const cells=(s:string)=>s.trim().slice(1,-1).split("|").map(c=>c.trim());
const row=(s:string)=>/^\|[^\\\r\n]+\|\s*$/.test(s);
const countCell=(n:number)=>n+"（窗口内完整计数）";

// Establish the project name only from an explicit repository column in
// a new evidence table. Reject collisions rather than matching by number.
function bindTable(goal:string,ops:Receipt[],days:number,body:string){
  const lines=body.split(/\r?\n/),matches:Sample[]=[];
  for(let i=0;i<lines.length-2;i++){
    if(!row(lines[i])||!/^\|[-: |]+\|\s*$/.test(lines[i+1]))continue;
    const headers=cells(lines[i]),repo=headers.indexOf("仓库"),n=headers.findIndex(h=>releaseColumn(h,days));
    if(!/^(候选|项目|名称|框架)$/.test(headers[0])||repo<1||n<1)continue;
    const labels=new Set<string>(),repos=new Set<string>();
    for(let j=i+2;j<lines.length&&row(lines[j]);j++){
      const values=cells(lines[j]),label=values[0];
      if(values.length!==headers.length||labels.has(label.toLowerCase())||repos.has(values[repo].toLowerCase()))return;
      labels.add(label.toLowerCase());
      repos.add(values[repo].toLowerCase());
      if(!assertion.test(values[n]))continue;
      if(!/^[\w.-]+\/[\w.-]+$/.test(values[repo]))return;
      const source=ops.findIndex(o=>o.tool==="github_repo_releases"&&o.status==="ok"&&o.excerpt?.startsWith("仓库 "+values[repo]+" "))+1;
      const labelAt=goal.indexOf(label);
      if(!source||labelAt<0)return;
      const s=sampleFor(goal,ops,days,{source,labelAt,labelSize:label.length});
      if(!s||values[n]!==countCell(s.count))return;
      matches.push(s);
    }
  }
  return matches.length===1?matches[0]:undefined;
}

function prior(goal:string,ops:Receipt[],days:number){
  const files=ops.filter(o=>o.tool==="write_file"&&o.status==="ok"&&o.countEdit&&o.created&&o.hash===o.countEdit.after);
  const f=files[0],b=f?.countEdit;
  if(!b||files.length!==1||ops.some(o=>o!==f&&o.status==="ok"&&o.tool==="write_file"&&o.path===f.path))return;
  return sampleFor(goal,ops,days,{source:b.source,labelAt:b.labelAt,labelSize:b.labelSize});
}

const scoped="（单页样本，总数未核实）";
function revise(s:Sample){
  const {days,label,count,size,owner}=s;
  let changes=0;
  const mention=(line:string)=>[label,owner].some(v=>v&&
    (line.startsWith(v+" 返回")||line.startsWith(v+"返回")||line.startsWith("**"+v+"**：返回")));
  function prose(line:string,subject=false){
    if(!assertion.test(line))return line;
    const clauses=line.split(/(?<=[；。])/);
    return clauses.map((clause,i)=>{
      if(!assertion.test(clause))return clause;
      const start=clause.trim().replace(/^- /,"");
      if(/[“”‘’"'「」<>\x60]|假设|如果|示例|不能|并非|原话|引述|据称|反例|比如|是否|不要|不可|错误|并不|未必|无法|[?？]/.test(clause))return clause;
      const version=(v:string)=>v.startsWith(label)&&/^[： ]v?\d[\w.-]*\s*(?:[（(\/]\s*\d{4}-\d\d-\d\d[）)]?)?[，；]/.test(v.slice(label.length));
      const inline=version(start)||subject||i===1&&version(clauses[0])&&start.startsWith("近");
      const heading=new RegExp("近\\s*"+days+"\\s*天\\s*(?:Releases?|发布)\\s*"+count+"\\s*(?:条|次)?（窗口内完整计数）","i");
      if(inline&&heading.test(start)){
        changes++;
        return clause.replace("（窗口内完整计数）",scoped);
      }
      if(!(mention(start)||subject&&/^工具返回/.test(start))||
        !new RegExp("返回(?:最近|的)?\\s*"+size+"\\s*条(?:，跨|最早到)").test(start))return clause;
      const m=/(?:说明)?窗口内无截断(?:\s*→\s*窗口内|，(?:按返回结果)?(?:完整)?计数(?:为)?)\s*(?:\*\*)?([1-9]\d*)(?:\*\*)?(?:\s*条|(?=[。；]|$))/.exec(start);
      if(!m||m[1]!==String(count))return clause;
      changes++;
      return clause.replace(m[0],"总数未核实，单页样本在窗口内有 "+count+" 条");
    }).join("");
  }
  function markdown(body:string){
    if(/^\s*(?:~~~|\x60\x60\x60|>[^\n]*窗口内(?:完整计数|无截断))/m.test(body))return body;
    let column=-1,project=-1;
    return body.split(/(?<=\n)/).map(line=>{
      if(!row(line)){column=-1;return prose(line);}
      const v=cells(line),header=v.findIndex(h=>releaseColumn(h,days));
      if(header>0){
        column=/^(候选|项目|名称|框架)$/.test(v[0])?header:-1;
        project=v.indexOf("仓库");
      }
      if(project>0&&v[0]===label&&v[project]!==s.slug)return line;
      if(column>0&&v[0]===label&&v[column]===countCell(count)&&line.split(countCell(count)).length===2){
        changes++;return line.replace(countCell(count),count+scoped);
      }
      return line;
    }).join("");
  }
  function apply(tool:string,a:Args,original=a){
    const next=structuredClone(a);
    if(tool==="write_file")next.content=markdown(String(a.content));
    if(tool==="docs_create")next.markdown=markdown(String(a.markdown));
    if(tool==="answer")next.answer=markdown(String(a.answer));
    if(tool==="sheets_write_range"){
      for(const cells of next.values as unknown[][]){
        if(!Array.isArray(cells)||!cells.includes(label))continue;
        for(const [i,v] of cells.entries())if(typeof v==="string"&&!/^\s*[=+@-]/.test(v))cells[i]=prose(v,true);
      }
    }
    if(tool==="slides_create"){
      for(const slide of next.slides as Args[]){
        if(!slide||!Array.isArray(slide.bullets))continue;
        slide.bullets=slide.bullets.map(v=>typeof v==="string"?prose(v):v);
        if(typeof slide.notes==="string")slide.notes=prose(slide.notes);
      }
    }
    const ambiguous=tool==="answer"?assertion.test(String(next.answer)):hasReleaseClaim(tool,next);
    if(!changes||ambiguous)return;
    return {args:next,proof:{source:s.source,labelAt:s.labelAt,labelSize:s.labelSize,changes,
      before:digest(tool==="write_file"?String(a.content):JSON.stringify(original)),
      after:digest(tool==="write_file"?String(next.content):JSON.stringify(next))}};
  }
  return apply;
}

export function scopeReleaseWrite(c:Contract,ops:Receipt[],tool:string,args:Args){
  if(!c.sessionId||c.mode!=="complex"||c.taskId||c.runId||!hasReleaseClaim(tool,args))return;
  const days=windowDays(c.goal,ops);
  if(!days)return;
  let sample:Sample|undefined;
  if(tool==="write_file"){
    if(typeof args.path!=="string"||!c.outputs.includes(args.path)||!args.path.endsWith(".md")||
       ops.some(o=>o.tool==="write_file"&&o.status==="ok"))return;
    sample=bindTable(c.goal,ops,days,String(args.content));
  }else sample=prior(c.goal,ops,days);
  if(!sample)return;
  const original=args;
  if(tool==="sheets_write_range"){
    const {marks,gaps}=marksFor(ops);
    const sheet=marks.find(m=>m.id===args.id&&m.table==="office_sheets");
    if(!sheet||gaps.has(sheet.id)||args.mode==="paste"||
       args.expectedRevision!==undefined&&args.expectedRevision!==sheet.revision)return;
    args={...args,expectedRevision:sheet.revision};
  }
  return revise(sample)(tool,args,original);
}

export function scopeReleaseAnswer(x:Candidate){
  if(x.stage!=="reply"||!assertion.test(x.answer)||x.pending?.length)return;
  const days=windowDays(x.contract.goal,x.receipts);
  if(!days)return;
  const ledger=x.receipts.find(o=>o.countEdit&&o.tool==="write_file");
  if(!ledger?.path||!x.documents[ledger.path]||digest(x.documents[ledger.path])!==ledger.hash)return;
  const sample=prior(x.contract.goal,x.receipts,days);
  if(!sample)return;
  const result=revise(sample)("answer",{answer:x.answer});
  if(result)return {answer:String(result.args.answer),proof:{...result.proof,before:digest(x.answer),after:digest(String(result.args.answer))}};
}
