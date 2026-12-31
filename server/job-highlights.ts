import {digest} from "./quality.js";
import {skillsMentioned} from "./resume.js";
import {selectionId,type JobRow} from "./plugins/job-selection.js";
import {confirmedReads,type ReadTurn} from "./reply-observation.js";
import type {Candidate} from "./verifier.js";
import {sourceScope} from "./workbench/source-scope.js";

const neutral="匹配工具未返回明确亮点，具体技能要求需查阅岗位原文。";
const locked=/原样|原文照抄|逐字|模板|示例|翻译|推测|推断|潜在匹配|自由发挥|主观判断|不要修改|限定格式|不超过.{0,8}(?:字|行)|仅列出|仅返回|只输出/;
const section=/^(?:#{2,5}\s+|\*\*)(\d{1,2})[.、]\s+(.+?)(?:\*\*)?$/;
const field=/^(- (?:\*\*)?(?:主要)?匹配亮点(?:\*\*)?[：:]\s*)(.+)$/;
const standaloneLink=/^(?:- (?:原始)?链接[：:] *|\| *(?:原始)?链接 *\| *)(https:\/\/[^\s<>|]+) *(?:\|)?$/;
const tableScore=/^\| *匹配总分 *\| *(?:\*\*)?(\d{1,3}) *分(?:\*\*)?(?:（[^（）\n|]+）)? *\|$/;
const inlineScore=/(?:（(\d{1,3}) *分）|｜(\d{1,3}) *分)$/;

// Only replace a short, affirmative overlap assertion. No prose from a
// posting, résumé or suggested introduction is inserted into the reply.
function unsupported(value:string){
  return value.length<=100&&!/[无未非不没否疑缺仅需待请？?；;：:\x60<>\[\]「」“”]|https?:|建议|推测|假设|推断|核实|核对|未知|或许|无法|不明|[。！!].+/i.test(value)&&
    !/难|存疑|假如|如果|也许|是否|例子|反例|禁止|说明|简历中|自荐|投递|引述|引用|但|除了|此外|另外|\d+\s*(?:年|分|万)|\b(?:not|never|no)\b/i.test(value)&&
    /有(?:一定|部分)?交集|对上|沾边|重叠|契合|吻合|命中|技能匹配/.test(value)&&
    skillsMentioned(value).length>0;
}

export function jobHighlights(x:Candidate,turn?:ReadTurn){
  if(!turn||x.stage!=="reply"||x.plannedMarkdown||x.officeItems?.length||x.pending?.length||
     x.contract.inputs.length||x.contract.outputs.length||Object.keys(x.documents).length||
     x.actions?.some(a=>a.tool!=="chat_read_scope"&&a.tool!=="reply_observation"))return;
  const r=x.receipts.at(-1),selection=r?.jobSelection;
  if(!r||!selection||r.tool!=="jobs_resume_match"||r.redacted||r.clipped||!r.excerpt||
     digest(r.excerpt)!==r.outputHash||x.receipts.length>2||
     x.receipts.length===2&&x.receipts[0].tool!=="resume_status")return;
  const {goal}=x.contract;
  if(!/匹配亮点/.test(goal)||locked.test(goal)||/~~~|\x60{3}|<!--|^ {4}(?:#|- )/m.test(x.answer))return;
  const scope=sourceScope(goal,true);
  if(!scope?.jobRanking||!confirmedReads(x,turn,new Set(scope.tools)))return;
  const {count,unmatched,fingerprint}=selection;
  if(!Array.isArray(unmatched)||!unmatched.length||unmatched.some(i=>!Number.isInteger(i)||i<1||i>count))return;
  const lines=x.answer.split(/(?<=\n)/);
  const entries=lines.flatMap((l,i)=>{
    const m=section.exec(l.trimEnd());
    return m?[{line:i,index:Number(m[1]),label:m[2]}]:[];
  });
  if(entries.length!==count||count>scope.jobRanking.count)return;
  const rows:JobRow[]=[],changes:{rank:number;line:number}[]=[];
  for(const [k,{line,index,label}] of entries.entries()){
    if(index!==k+1)return;
    const score=inlineScore.exec(label);
    const title=label.replace(inlineScore,"").replaceAll("\\|","|").trimEnd();
    const points=score?[Number(score[1]??score[2])]:[];
    const urls:string[]=[],highlights:number[]=[];
    for(let i=line+1;i<(entries[k+1]?.line??lines.length);i++){
      const raw=lines[i].trimEnd();
      if(/^#{1,6} /.test(raw))break;
      const link=standaloneLink.exec(raw),value=tableScore.exec(raw);
      if(link)urls.push(link[1]);
      if(value)points.push(Number(value[1]));
      if(field.test(raw))highlights.push(i);
    }
    if(urls.length!==1||points.length!==1||highlights.length!==1)return;
    rows.push([title,points[0],urls[0]]);
    const pos=highlights[0],raw=lines[pos].trimEnd(),hit=field.exec(raw)!;
    const next=lines[pos+1]?.trimEnd();
    if(next&&!/^(?:- |#{1,6} |\*\*\d+[.、])/.test(next))return;
    if(unmatched.includes(index)&&unsupported(hit[2])){
      lines[pos]=hit[1]+neutral+lines[pos].slice(raw.length);
      changes.push({rank:index,line:pos+1});
    }
  }
  // Reply headings omit location. A pool-size check does not identify
  // which of two same-name roles a skill claim is about.
  if(!changes.length||new Set(rows.map(row=>row[0])).size!==rows.length||
     selectionId(scope.jobRanking,rows,unmatched,r.outputHash,selection.sample)!==fingerprint)return;
  return {answer:lines.join(""),changes,operation:x.receipts.length};
}
