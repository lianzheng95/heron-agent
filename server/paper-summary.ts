import {digest,type Receipt} from "./quality.js";
import type {Candidate,Finding} from "./verifier.js";
import {itemLengthFindings} from "./review-focus.js";
import {visiblePaperEntries} from "./paper-pages.js";

type Source={id:string;revision:string;title:string;date:string;authors:string;abstract:string;op:number;hash:string;
  categories:string[];page:boolean};
const paperId=/^https?:\/\/arxiv\.org\/abs\/(\d{4}\.\d{4,5})(v\d+)?$/;
const cleanAuthors=(s:string)=>s.replace(/ 等(?:（(?:工具)?仅列前四位）)?$/,"");

// Trust only a single entry whose displayed bytes match its own tool
// receipt. A search result list, a passage and a different version are
// not interchangeable with a direct lookup. The abstract can still end
// mid-sentence, so only use explicit statements before the cut.
function source(r:Receipt,op:number):Source|undefined{
  const text=r.excerpt;
  if(r.tool!=="arxiv_search"||r.status!=="ok"||!text||r.clipped||r.redacted||
    r.passages?.length||r.outputHash!==digest(text))return;
  return parseEntry(text,op,r.outputHash,false);
}
function parseEntry(text:string,op:number,hash:string,page:boolean):Source|undefined{
  const rows=text.split("\n");
  if(rows.length!==5&&(rows.length!==6||!rows[4].startsWith("categories ")))return;
  const m=paperId.exec(rows[1]);
  const date=/^published (\d{4}-\d\d-\d\d)$/.exec(rows[2])?.[1];
  if(!m||!date||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||
     !rows[0]||!rows[3].startsWith("authors ")||!rows.at(-1))return;
  const categories=rows.length===6?rows[4].slice(11).split(", "):[];
  return {id:m[1],revision:m[2]??"",title:rows[0],date,authors:cleanAuthors(rows[3].slice(8)),
    abstract:rows.at(-1)!,categories,op,hash,page};
}
function sources(receipts:Receipt[]){
  const entries=new Map<string,Source|null>();
  for(const [i,r] of receipts.entries()){
    const entry=source(r,i+1);
    if(!entry)continue;
    const old=entries.get(entry.id);
    if(old===undefined)entries.set(entry.id,entry);
    else if(old?.hash!==entry.hash)entries.set(entry.id,null);
  }
  // Direct ID calls remain authoritative. Do not use a search page
  // to resolve ambiguous direct lookups or rewrite a selected summary.
  const pages=new Map<string,Source|null>();
  for(const [i,r] of receipts.entries()){
    for(const text of visiblePaperEntries(r)){
      const page=parseEntry(text,i+1,r.outputHash,true);
      if(!page||entries.has(page.id))continue;
      const old=pages.get(page.id);
      if(old===undefined)pages.set(page.id,page);
      else if(old&&(old.revision!==page.revision||old.date!==page.date||
        old.authors!==page.authors||old.title!==page.title||
        old.categories.join()!==page.categories.join()||old.abstract!==page.abstract))pages.set(page.id,null);
    }
  }
  return new Map([...entries,...pages]);
}

const promptOrQuote=/[“”「」『』"\x60?？<>]|假设|不要|不可|避免|不应|严禁|不能说|假如|并无|没有|不含|不包含|不涉及|不超过|至少|至多|不到|不足|少于|多于|认为有|声称|疑问|未经|如果|例如|举例|示例|引用|原文|错误(?:地|的|声称)|(?:说法|表述)错误|有误|不是|不能|不只|并非|并不|并未|可能|无需|而非|误称|未必|不等于|未能|不代表|尚无/;
const unsafeAbstract=/\b(?:no|not|never|only|exclusively|solely|incorrect|unlike|rather than|instead of|neither|without|real-world|actual|genuine)\b/i;
// Require the same count and kind of entity. "Realistic" does not say
// the events actually occurred. Preserve every number and the task type.
const entities=[
  {en:/\b(\d{1,6}) realistic (?:agentic |agent |user )?tasks?\b/gi,zh:/(\d{1,6})\s*个真实(?:的)?\s*(?:Agent\s*|智能体|用户)?任务/gi},
  {en:/\b(\d{1,6}) realistic (?:user )?scenarios?\b/gi,zh:/(\d{1,6})\s*个真实(?:的)?(?:用户)?场景/g},
  {en:/\b(\d{1,6}) realistic (?:user )?(?:conversations?|dialogues?)\b/gi,zh:/(\d{1,6})\s*[段组]真实(?:的)?(?:用户)?对话/g},
];
const subjects=new Map([
  ["tool use training","工具使用训练"],["evaluation","评估"],["training","训练"],
  ["retrieval","检索"],["reasoning","推理"],["planning","规划"],["optimization","优化"],
]);
const conditions=new Map([
  ["reliable responses","可靠响应"],["short tasks","短任务"],["short sequences","短序列"],
  ["simulated environments","模拟环境"],["single turn tasks","单轮任务"],["english data","英文数据"],
]);
const skills=new Map([
  ["tool use capabilities","工具使用能力"],["tool use skills","工具使用能力"],["tool use ability","工具使用能力"],
  ["accuracy","准确率"],["recall","召回率"],["efficiency","效率"],["performance","性能"],
]);
function qualification(abstract:string,summary:string){
  if(promptOrQuote.test(summary)||/[?“”"]|\b(?:real[- ]world|actual|genuine|real)\b/i.test(abstract))return;
  const unsafe=(start:number)=>unsafeAbstract.test(abstract.slice(abstract.lastIndexOf(". ",start)+1).split(". ")[0]);
  const changes:{from:string;to:string;reason:string}[]=[];
  for(const {en,zh} of entities){
    const actual=[...abstract.matchAll(en)],claim=[...summary.matchAll(zh)];
    if(actual.length!==1||claim.length!==1||actual[0][1]!==claim[0][1])continue;
    const [a]=actual,[b]=claim;
    if(/agent/i.test(a[0])!==/agent|智能体/i.test(b[0])||/user/i.test(a[0])!==b[0].includes("用户"))continue;
    if(/是否|是不是|不是真|难道/.test(summary.slice(0,b.index!+b[0].length))||unsafe(a.index!)||!Number(b[1])||/[\d.,\-+]/.test(abstract[a.index!-1]??"")||
        /[\d.,\-+约近超过不到]/.test(summary[b.index!-1]??""))continue;
    changes.push({from:b[0],to:b[0].replace("真实","拟真"),reason:"来源用 realistic 描述相同数量的样本，不能据此断言真实发生"});
  }
  // Bind the subject, result and condition separately. An English
  // qualifier somewhere else in the abstract is not evidence for a
  // particular Chinese claim. Never insert arbitrary source text.
  const match=[...abstract.matchAll(/\b(?:existing|current|prior|previous) ([a-z -]{1,36}) (?:methods|approaches) (?:primarily|mainly|mostly|largely) (improve|focus on|target) (?:general )?([a-z -]{1,72}?)(?=[,.;]|$)/gi)];
  const assertions=[...summary.matchAll(/(?:^|[，。；])((?:现有|当前|既有|以往)(?:的)?([^，。；]{1,20}?)(?:方法)?)(?:只|仅仅|仅)(?:覆盖|考虑|针对|关注)(?:了)?([^，。；]{1,20})(?=[，。；]|$)/g)];
  if(!/是否/.test(summary)&&match.length===1&&assertions.length===1&&!unsafe(match[0].index!)){
    const [en]=match,[zh]=assertions;
    const subject=subjects.get(en[1].toLowerCase().replaceAll("-"," "));
    const verb=en[2].toLowerCase();
    const parts=en[3].toLowerCase().replaceAll("-"," ").split(/ (?:under|with|in|on) /);
    const focus=conditions.get(parts.at(-1)!);
    const skill=parts.length===2&&skills.get(parts[0]);
    const revised=verb==="improve"&&skill?"主要提升"+focus+"下的"+skill:
      verb!=="improve"&&parts.length===1?"主要关注"+focus:undefined;
    if(revised&&subject===zh[2]&&focus===zh[3]){
      changes.push({from:zh[0],to:zh[0].slice(0,zh[0].indexOf(zh[1]))+zh[1]+revised,
        reason:"原文说明主要侧重的方面，没有声称仅覆盖这一种情况"});
    }
  }
  if(changes.length===1)return changes[0];
}

function submissionRange(goal:string){
  // Require one explicit interval tied to arXiv submission dates. Never
  // infer it from "recent", a date in a path or an unrelated trade-off.
  if(/非提交日期|不按|不要按|忽略|对照组|只作参考|不限定|其他时间|其它时间|例[如子]|可放宽|另附|窗口外|范围外|可延|不限|除外|时区|北京时间|当地时间|UTC[+-]|允许|顺延|不足.*补/.test(goal))return;
  const ranges=[...goal.matchAll(/\b(\d{4}-\d\d-\d\d)\s*(?:至|到|~|～|—|–)\s*(\d{4}-\d\d-\d\d)\b/g)];
  if(ranges.length!==1)return;
  const [m]=ranges,[,start,end]=m;
  if(start>end||![start,end].every(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s))return;
  const before=goal.slice(0,m.index),after=goal.slice(m.index!+m[0].length);
  if(!/提交日期(?:为|在|从|范围|按|是|限定为|介于|[\s：:（(])*$/u.test(before)&&
    !/^[，,（(\s]*(?:按|以)\s*(?:arxiv\s*)?提交日期/i.test(after))return;
  return {start,end};
}
function selectedSection(lines:string[],i:number){
  if(!/^### +\d+[.、)]\s+/.test(lines[i]))return false;
  for(let k=i-1;k>=0;k--){
    if(/^#{1,2} /.test(lines[k]))return /^##\s+(?:[一二三四五六七八九十\d]+[、.]\s*)?(?:入选|精选|选中|推荐)(?:论文|清单|结果|[（）() \d篇])*$/u.test(lines[k]);
  }
  return false;
}
type FindingAt={issue:Finding;line:number;op:number;sourceHash:string;before:string;after?:string};

// Scope and subject are independent. A category outside the requested
// set can justify exclusion, but cannot establish topic irrelevance.
// Match an entire short title before the colon, never a substring.
function exclusionFindings(goal:string,target:string,lines:string[],records:Map<string,Source|null>,answer:string){
  const result:FindingAt[]=[];
  const scope=/\b(cs\.[A-Z]{2})\s*(?:\/|或|和|、)\s*(cs\.[A-Z]{2})\s*[（(]含交叉[）)]/.exec(goal);
  if(!scope||!/LLM\s*Agents?\b/i.test(goal)||!/排除规则|排除标准/.test(goal))return result;
  const entries=[...records.values()].filter((r):r is Source=>!!r);
  let inRules=false;
  for(const [i,before] of lines.entries()){
    if(/^(?:[-*+] |\d+[.、] )?(?:\*\*)?排除(?:规则|标准)(?:\*\*)?[：:]\s*$/.test(before)){
      inRules=true;continue;
    }
    if(!inRules)continue;
    if(!/^ {1,3}[-*+] /.test(before)){inRules=false;continue;}
    const list=/与\s*LLM\s*Agents?\s*(?:方法|研究)?无关(?:的(?:论文|工作|文章)?)?（如[ \t]*([^（）\n]{2,160})）[；;。]?\s*$/i.exec(before);
    if(!list||promptOrQuote.test(before)||/未必|除非|反例|假定|若|则|不应|不宜|不能/.test(before))continue;
    const examples=list[1].split(/[、,，]/).map(s=>s.trim());
    const matches:Source[]=[];
    for(const name of examples){
      if(!/^[A-Za-z][\w-]{2,48}$/.test(name))continue;
      const found=entries.filter(r=>r.title.startsWith(name+": "));
      if(found.length!==1)continue;
      const [r]=found;
      if(!r.categories.length||!r.categories.every(c=>/^cs\.[A-Z]{2}$/.test(c)&&c!==scope[1]&&c!==scope[2]))continue;
      // Require a direct affirmative statement in the visible source.
      const positive=r.abstract.split(/(?<=[.!?])\s+/).some(s=>
        /\b(?:uses?|requires?|employs?|trains?|evaluates?) (?:large language model \(LLM\)|LLM) agents? (?:to |for |on )/i.test(s)&&
        !/\b(?:not|no|never|without|unlike|if|whether|neither|prior|previous|other|instead|could|would|might)\b|[?"“”]/i.test(s));
      if(positive)matches.push(r);
    }
    if(!matches.length)continue;
    const citations=matches.map(r=>"操作 "+r.op+"（"+r.id+"，"+r.categories.join("、")+"）").join("、");
    const optional=!/排除(?:示例|案例|清单|名单|论文)|例子|举例|列举|逐篇说明排除|排除.{0,10}(?:实例|样本|案例|举出|举[一两\d])/.test(goal)&&
      examples.every(s=>/^[\p{L}\p{N} -]{1,48}$/u.test(s)&&!answer.includes(s));
    const after=optional?before.replace(/（如[^（）\n]+）(?=[；;。]?\s*$)/,""):undefined;
    const first=matches[0];
    result.push({line:i+1,op:first.op,sourceHash:first.hash,before,after,issue:{target,code:"ARXIV_EXCLUSION",
      detail:"第 "+(i+1)+" 行。"+citations+" 的摘要明确提到使用或研究 LLM Agent。分类不在所选范围内，不能据此声称与主题无关。核对排除理由或去掉可选例子。"}});
  }
  return result;
}
const heading=/^#{2,4} +(?:\d+[.、)]\s*)?(.+)$/;
const label=(s:string)=>s.replace(/^(?:[-*+] )?/,"").replaceAll("**","");
export function paperFindings(x:Candidate):FindingAt[]{
  if(x.stage!=="reply"||x.contract.outputs.length!==1||x.contract.inputs.length||
     !/\barxiv\b/i.test(x.contract.goal)||!/摘要/.test(x.contract.goal)||
     /原样|逐字|一字不改|示例|不得改|不要改|verbatim/i.test(x.contract.goal)||
     x.receipts.some(r=>!["arxiv_search","write_file","list_files","read_file"].includes(r.tool)))return [];
  const [target]=x.contract.outputs;
  const doc=x.documents[target];
  if(!target.endsWith(".md")||!doc||/<!--|^\s*(?:\x60{3}|~{3}|>(?![ \t]*检索日期[：:]))|示例|样例|反例|模板|原文如下|引用如下/m.test(doc)||
     !x.receipts.some(r=>r.path===target&&r.tool==="write_file"&&r.status==="ok")||
     x.receipts.some(r=>r.writeMode==="append"))return [];
  const records=sources(x.receipts),interval=submissionRange(x.contract.goal);
  const lines=doc.split(/\r?\n/);
  const out=exclusionFindings(x.contract.goal,target,lines,records,x.answer);
  const seen=new Set<string>();
  for(const [i,line] of lines.entries()){
    const title=heading.exec(line)?.[1];
    if(!title||i+4>=lines.length)continue;
    const block=lines.slice(i+1,i+10);
    const end=block.findIndex(s=>s.startsWith("#"));
    const fields=block.slice(0,end<0?block.length:end).map(label);
    const links=fields.flatMap(s=>[...s.matchAll(/https?:\/\/arxiv\.org\/abs\/(\d{4}\.\d{4,5})(v\d+)?(?=$|[ )）])/g)]);
    if(links.length!==1)continue;
    const [,id,v]=links[0],r=records.get(id);
    if(!r||v&&v!==r.revision)continue;
    // A missing space can join unrelated words. With an exact ID and
    // authors it suffices to compare dates, never to rewrite the abstract.
    if(r.page?r.title!==title:r.title.replaceAll(" ","")!==title.replaceAll(" ",""))continue;
    if(seen.has(id))return [];
    seen.add(id);
    const names=fields.filter(s=>/^作者[：:]/.test(s));
    if(names.length!==1||cleanAuthors(names[0].slice(3).trim())!==r.authors)continue;
    const dates=fields.flatMap((s,k)=>/^提交日期[：:]\s*(\d{4}-\d\d-\d\d)$/.exec(s)?.slice(1).map(date=>({k,date}))??[]);
    if(dates.length!==1)continue;
    const link=fields.find(s=>s.includes(links[0][0]))!;
    const identifiers=[...link.matchAll(/\b\d{4}\.\d{4,5}(?:v\d+)?\b/g)];
    if(identifiers.some(m=>m[0]!==id&&m[0]!==id+r.revision))continue;
    const {date,k}=dates[0];
    // A short subset is valid. Only compare a literal classification
    // field, not a thematic tag or discussion of other papers.
    const labels=fields.flatMap((s,j)=>{
      const field=/^(?:分类|分类号|arXiv 分类)[：:]\s*(cs\.[A-Z]{2}(?:\s*[,，、/]\s*cs\.[A-Z]{2})*)\s*$/.exec(s);
      return field?[{j,codes:field[1].split(/\s*[,，、/]\s*/)}]:[];
    });
    if(title===r.title&&labels.length===1&&r.categories.length&&
        r.categories.every(c=>/^[A-Za-z-]+(?:\.[A-Za-z-]+)?$/.test(c))){
      const n=i+labels[0].j+2;
      const extra=labels[0].codes.filter(c=>!r.categories.includes(c));
      if(extra.length)out.push({line:n,op:r.op,sourceHash:r.hash,before:lines[n-1],issue:{
        code:"ARXIV_CATEGORY",target,detail:"第 "+n+" 行分类 "+extra.join("、")+" 未见于操作 "+r.op+" 中该论文的 categories。请按同一版本核对交叉分类。"}});
    }
    if(date!==r.date){
      if(!/时区|时间换算|北京时间|当地时间|UTC[+-]/i.test(x.contract.goal+doc)){
        const n=i+k+2;
        out.push({line:n,op:r.op,sourceHash:r.hash,before:lines[n-1],issue:{code:"ARXIV_DATE",target,
          detail:"第 "+n+" 行提交日期与操作 "+r.op+" 的 published 日期 "+r.date+" 不同，核对时间窗口和版本。"}});
      }
      continue;
    }
    if(interval&&!/时区|北京时间|当地时间|UTC[+-]/i.test(doc)&&(date<interval.start||date>interval.end)&&selectedSection(lines,i)){
      const n=i+k+2;
      out.push({line:n,op:r.op,sourceHash:r.hash,before:lines[n-1],issue:{code:"ARXIV_WINDOW",target,
        detail:"第 "+n+" 行入选论文的提交日期 "+date+" 与操作 "+r.op+" 一致，但超出用户指定的 "+interval.start+" 至 "+interval.end+"。不得把检索日当作截止日或改动真实日期。"}});
      continue;
    }
    if(r.page||title!==r.title)continue;
    const summaries=fields.flatMap((s,k)=>/^(?:中文)?(?:贡献总结|摘要|总结)[：:]/.test(s)?[i+k+1]:[]);
    if(summaries.length!==1)continue;
    const [j]=summaries;
    const before=lines[j],summary=label(before).split(/[：:]/).slice(1).join("：").trim();
    const q=qualification(r.abstract,summary);
    if(!q||!before.includes(q.from)||before.split(q.from).length!==2)continue;
    const after=before.replace(q.from,q.to);
    const safe=!itemLengthFindings(x.contract.goal,target,after).length&&!x.answer.includes(q.from.replace(/^[，。；]/,""))&&
      !/只覆盖|仅覆盖|真实(?:的)?\s*(?:Agent|智能体|用户|场景|对话|任务)/i.test(x.answer);
    out.push({line:j+1,op:r.op,sourceHash:r.hash,before,after:safe?after:undefined,
      issue:{code:"ARXIV_QUALIFIER",target,detail:"第 "+(j+1)+" 行对照操作 "+r.op+"。"+q.reason+"。请保留原有限定。"}});
  }
  return out;
}
