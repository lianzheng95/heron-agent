import {digest} from "./quality.js";
import {selectionId,type JobRow} from "./plugins/job-selection.js";
import {confirmedReads,type ReadTurn} from "./reply-observation.js";
import {sourceScope} from "./workbench/source-scope.js";
import type {Candidate} from "./verifier.js";

// Pool counts come from the plugin before slicing. Only the listed jobs
// carry evidence about location, salary or language. Do not infer counts
// from a reviewer, the assistant's draft, a public title or a query limit.
export function jobWindow(x:Candidate){
  const r=x.receipts.at(-1),s=r?.jobSelection;
  if(!s?.sample||!Number.isSafeInteger(s.sample)||s.sample<=s.count||r?.tool!=="jobs_resume_match"||
    r.status!=="ok"||!r.excerpt||r.clipped||r.redacted||digest(r.excerpt)!==r.outputHash||
    x.stage!=="reply"||x.receipts.length>2||x.receipts.length===2&&
    (x.receipts[0].tool!=="resume_status"||x.receipts[0].status!=="ok"))return;
  const request=sourceScope(x.contract.goal,true)?.jobRanking;
  if(!request||s.count!==request.count||!Array.isArray(s.unmatched))return;
  const [head,...items]=r.excerpt.split("\n\n");
  const header=head.split("\n");
  if(items.length!==s.count||header.length!==2||
    !header[0].endsWith("本次取得的样本去重后共 "+s.sample+" 个岗位。")||
    !header[1].startsWith("按本次样本中的匹配总分降序列出 "+s.count+" 个岗位。"))return;
  const rows:JobRow[]=[];
  for(const [i,block] of items.entries()){
    const title=/^(\d+)\. \*\*【(\d+)分 · [^】\n]+】(.+?)\*\*（[^\n]* · 来源：(remotive|arbeitnow)）\n/.exec(block);
    const link=/\n   - \*\*官方投递直达\*\*：(https:\/\/[^\s<>]+)$/.exec(block);
    if(!title||Number(title[1])!==i+1||!link)return;
    rows.push([title[3],Number(title[2]),link[1]]);
  }
  if(selectionId(request,rows,s.unmatched,r.outputHash,s.sample)!==s.fingerprint)return;
  return {operation:x.receipts.length,sample:s.sample,shown:s.count};
}

export const windowRule="jobWindow 的 sample 为去重总数，只有前 shown 条展示了详情。地点、语言和薪资结论及修改建议只能基于可见字段，不能扩大到未展示岗位或整个平台。";

// Narrow a plain negative assertion only. Preserve aggregate counts,
// attributed speech, tentative statements, examples and other clauses.
export function narrowJobClaims(x:Candidate,turn?:ReadTurn){
  if(!turn||x.plannedMarkdown||x.officeItems?.length||x.pending?.length||
    x.contract.inputs.length||x.contract.outputs.length||Object.keys(x.documents).length||
    x.actions?.some(a=>a.tool!=="reply_observation")||
    /逐字|原样|翻译|模板|示例|假设|推测|严格格式|只输出|仅返回/.test(x.contract.goal)||
    /~~~|\x60{3}|<!--|<pre\b|<code\b/i.test(x.answer))return;
  const window=jobWindow(x);
  if(!window||!confirmedReads(x,turn,new Set(["resume_status","jobs_resume_match"])))return;
  const lines=x.answer.split("\n"),changed:number[]=[];
  for(const [i,line] of lines.entries()){
    if(/^(?:\s|>|#|\||- )|["“”‘’「」『』<>|？?\x60\[\]]|例如|比如|示例|假设|假如|如果|原话|自荐|引文|摘录|声称|错误|不应|否认/.test(line)||
      /^\s*>|[：:]\s*$/.test(lines[i-1]??""))continue;
    const next=line.replace(/(^|[。；，])本次(?:样本|工具结果|检索结果)(?:中)?(?:没有|未)(?:出现|提供|发现|包含|找到)([\p{Script=Han}A-Za-z]{2,10})(岗位|职位)(?=[。；]|，前\s*\d+\s*条)/gu,
      (raw,sep:string,term:string,kind:string,pos:number)=>{
        const count=/^，前\s*(\d+)\s*条/.exec(line.slice(pos+raw.length));
        if(count&&Number(count[1])!==window.shown)return raw;
        if(sep==="，"&&/并非|未必|不能|无法|不代表|不表示|若/.test(line.slice(0,pos).split(/[。；]/).at(-1)!))return raw;
        if(term!=="这类"&&(!x.contract.goal.includes(term)||/全部|所有|任何|无法|不|未|是否|缺少|可能|需要|证明|显示|没有|符合|相关/.test(term)))return raw;
        return sep+"本次展示的前 "+window.shown+" 条中未见"+term+kind;
      });
    if(next!==line){lines[i]=next;changed.push(i+1);}
  }
  if(changed.length)return {answer:lines.join("\n"),lines:changed,...window};
}
