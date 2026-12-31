import {digest} from "./quality.js";
import {textLength} from "./markdown-length.js";
import type {Candidate,Finding} from "./verifier.js";

const heading=/^#{2,4} ([1-9]\d?)[.、] \S/;
const field=/^- ([\p{Script=Han}A-Za-z]{1,12})[：:] *(\S.*)$/u;
const unsafe=/[\x00-\x1f\x60<>\\|\[\]_*#~\u202a-\u202e\u2066-\u2069]|https?:|www\./i;

// Recover only a fully aligned subset of an overlong rewrite. The reviewed
// answer supplies every untouched byte, including the original line endings.
// The proposed lines still require a new independent full-answer review.
export function fitNamedLines(x:Candidate,proposal:string,issues:Finding[],limit:number){
  if(x.stage!=="reply"||x.contract.inputs.length||x.contract.outputs.length||x.pending||x.plannedMarkdown||
    x.officeItems?.length||x.actions?.length||Object.keys(x.documents).length||issues.length!==1||
    !Number.isSafeInteger(limit)||limit<=0||textLength(x.answer)>limit||textLength(proposal)<=limit||
    /示例|样例|模板|原样|逐字|翻译|固定格式|代码块|全文改写/.test(x.contract.goal)||
    /~~~|\x60{3}|<!--|<pre\b|<code\b|^\s*>/im.test(x.answer+ "\n"+proposal))return;
  const match=/^答复[：:/ ]*第 *([1-9]\d?(?: *[、,，] *[1-9]\d?)*) *(?:集|条|项|篇|个岗位) *[“「"]([\p{Script=Han}A-Za-z]{1,12})[：:]?[”」"] *行$/u.exec(issues[0].target);
  if(!match)return;
  const wanted=match[1].split(/[、,，]/).map(Number);
  if(wanted.length>30||new Set(wanted).size!==wanted.length)return;
  const sep=x.answer.includes("\r\n")?"\r\n":"\n";
  const before=x.answer.split(sep),after=proposal.split(/\r?\n/);
  if(before.length!==after.length||before.length>1000)return;
  const lines:number[]=[],kept=before.slice();
  let section=0,fields=0,otherChanges=0;
  for(const [i,raw] of before.entries()){
    const next=after[i];
    if(raw.includes("\r")||next.includes("\r"))return;
    const title=heading.exec(raw);
    if(title){
      if(raw!==next||Number(title[1])!==section+1||section&&fields!==1)return;
      section++;fields=0;
      continue;
    }
    if(section&&/^#/.test(raw))return;
    const old=field.exec(raw);
    const focus=section>0&&old?.[1]===match[2];
    if(focus)fields++;
    if(raw===next)continue;
    // Reject inserted sections, relocated links, changed dates in the
    // structural lines and any change outside a plain bullet paragraph.
    if(!section||!raw.startsWith("- ")||!next.startsWith("- ")||unsafe.test(raw)||unsafe.test(next))return;
    if(!focus||!wanted.includes(section)){otherChanges++;continue;}
    const edit=field.exec(next);
    if(!edit||!edit[1].startsWith(match[2])||edit[1].length>match[2].length+2||
      /[\d]/.test(old[2]+edit[2])||old[2]===edit[2])return;
    lines.push(i+1);
    kept[i]=next;
  }
  if(!section||fields!==1||lines.length!==wanted.length||!otherChanges)return;
  const answer=kept.join(sep);
  const actual=textLength(answer);
  if(actual>limit)return;
  return {answer,proof:{lines,otherChanges,actual,limit,previous:digest(x.answer),proposed:digest(proposal),after:digest(answer)}};
}
