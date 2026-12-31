import {digest} from "./quality.js";
import {translationFrame} from "./review-focus.js";
import {linkHeading,textCut} from "./page-limits.js";
import type {Candidate} from "./verifier.js";

type Entry={i:number;en:string;zh:string;note:string};
type Change={kind:"firstUse"|"platform"|"quote";row:number;glossary:number;sourceOffset:number;donor?:number;definition?:number};

function glossary(rows:string[],start:number,end:number){
  const entries:Entry[]=[];
  for(let i=start+1;i<end;i++){
    const cells=/^\|([^|]+)\|([^|]+)\|([^|]+)\|\s*$/.exec(rows[i]);
    if(!cells)continue;
    const en=cells[1].split("/")[0].trim(),zh=cells[2].split(/[/(（]/)[0].trim();
    if(!/^[A-Za-z][A-Za-z -]{1,45}$/.test(en)||!/^\p{Script=Han}{2,12}$/u.test(zh))continue;
    entries.push({i,en,zh,note:cells[3].trim()});
  }
  return entries.filter(e=>!entries.some(other=>other!==e&&
    (other.en.toLowerCase()===e.en.toLowerCase()||other.zh===e.zh)));
}

// Accept a superscript between term and gloss only with an unambiguous
// definition for that term. Never copy the superscript or edit either row.
function footnotedGloss(rows:string[],body:number,first:number,zh:string,en:string){
  const section=rows.slice(body+1).join("\n");
  if(/<!--|-->|<\/?(?:pre|code|details)\b/i.test(section))return;
  const pattern=new RegExp(zh+"([¹²³⁴⁵⁶⁷⁸⁹])（"+en+"）(?=[，。；：、\\s的]|$)");
  for(let i=first+1;i<rows.length;i++){
    const hit=pattern.exec(rows[i]);
    if(!hit||/^[\s#>]|[\x60<>[\]|*#\\]/.test(rows[i].slice(0,hit.index+1))||
       !/(?:^|[，。：、\s]|以|使用|提供|推出|面向|支持|为|的|这个)$/.test(rows[i].slice(0,hit.index)))continue;
    const mark=hit[1];
    if(section.split(mark).length!==3)return;
    const prefix="**"+mark+"** "+zh;
    const def=rows.findIndex((line,j)=>j>i&&line.startsWith(prefix)&&
      /^(?:[，。：、\s]|现在|可|将|已|的|为|面向|是|在)/.test(line.slice(prefix.length)));
    if(def!==-1)return {donor:i+1,definition:def+1};
  }
}

// Reuse the author's own parenthesis from the same proposed body. Do not
// generate a translation from a dictionary or move text out of a footnote.
function annotate(rows:string[],body:number,entry:Entry,source:string):Change|undefined{
  const {i,en,zh,note}=entry;
  if(!/首次(?:出现|使用)(?:时)?(?:保留|括注|标注)英文/.test(note)||/只|仅|不再|禁止|无需|不用|不保留|例如/.test(note))return;
  const sourceOffset=source.replace(/https?:\/\/\S+/gi,s=>" ".repeat(s.length)).search(new RegExp("\\b"+en+"\\b","i"));
  if(sourceOffset<0)return;
  const first=rows.findIndex((row,index)=>index>body&&row.includes(zh));
  if(first<0)return;
  const plain=rows.slice(first+1).some(s=>s.includes(zh+"（"+en+"）"));
  const footnote=plain?undefined:footnotedGloss(rows,body,first,zh,en);
  if(!plain&&!footnote)return;
  const line=rows[first];
  if(line.toLowerCase().includes(en.toLowerCase())||line.split(zh).length!==2||
    /[\x60<>[\]|*#\\]/.test(line.replace(/^> /,""))||/^ {4}|\t/.test(line))return;
  const [left,right]=line.split(zh);
  if(!/(?:^|[，。：、\s]|中的?|使用|用|引入|通过|提供|推出|面向|支持|为|的|一个|这个)$/.test(left)||
    !/^(?:[，。；：、\s]|现在|能够|可|将|已|的|为|面向|由|是|会|在|能|$)/.test(right))return;
  rows[first]=left+zh+"（"+en+"）"+right;
  return {kind:"firstUse",row:first+1,glossary:i+1,sourceOffset,...footnote};
}

// Narrow only an affirmative availability sentence with a matching product,
// audience, platform glossary entry and an independent usage elsewhere in
// the translation. "On X" alone cannot substantiate a competing-platform ban.
function platform(rows:string[],body:number,entry:Entry,source:string,entries:Entry[]):Change|undefined{
  const {i,en,zh,note}=entry;
  if(!/^(?:排除|不支持)[\p{Script=Han}A-Za-z0-9 -]{2,28}。$/u.test(note)||
     !/(?:端|网页版|平台|客户端|浏览器|应用|设备)$/.test(zh)||
     /\b(?:only|exclusiv\w*|sole(?:ly)?|exclude\w*|except|limited|restrict\w*|unsupported|unavailable|cannot|not|never|isn't|aren't|requires?|must|no (?!extra charge))\b/i.test(source))return;
  const phrases=[...source.matchAll(new RegExp("(?:^|[.!?] )([A-Z][A-Za-z -]{1,50}) is available for eligible ([A-Za-z0-9][A-Za-z0-9 -]{1,48}) (subscribers|users|members) on "+en+"\\.(?=\\s|$)","g"))];
  if(phrases.length!==1)return;
  const match=phrases[0];
  // Navigation text or a repeated teaser can contain a second copy even
  // when it does not follow ordinary sentence punctuation.
  const phrase=match[0].slice(match[0].indexOf(match[1]));
  if(source.indexOf(phrase)!==source.lastIndexOf(phrase))return;
  const audience=({subscribers:"订阅用户",users:"用户",members:"会员"} as Record<string,string>)[match[3]];
  const eligible="面向符合条件的 "+match[2]+" "+audience+"开放";
  const clause=eligible+"，仅限"+zh+"。";
  const lines=rows.flatMap((s,j)=>j>body&&s.includes(clause)?[j]:[]);
  if(lines.length!==1)return;
  const j=lines[0],line=rows[j];
  if(!/^> [^|[\]\x60<>]+$/.test(line)||!line.endsWith(clause)||line.indexOf(clause)!==line.lastIndexOf(clause)||
     !rows.slice(body+1).some((s,k)=>body+1+k!==j&&s.includes("在"+zh)))return;
  const prefix=line.slice(0,-clause.length);
  const subject=entries.find(e=>e.en.toLowerCase()===match[1].toLowerCase());
  if(!subject||/不要|并非|不应|不是|未必|如果|假设/.test(prefix))return;
  const literal=prefix.slice(2).split(/[。？！]/).at(-1)!;
  if(literal!==subject.zh&&literal!==subject.zh+"（"+subject.en+"）")return;
  rows[i]=rows[i].replace(note,"原文用“on "+en+"”说明适用平台。");
  rows[j]=prefix+"在"+zh+eligible+"。";
  return {kind:"platform",row:j+1,glossary:i+1,sourceOffset:match.index!+match[0].indexOf(match[1])};
}

// A standalone glossary quotation can be copied verbatim when an exact
// sentence ending, including the glossary term, identifies just one source
// span. Never paraphrase, translate, or infer a missing word from the term.
function quotedGloss(rows:string[],entry:Entry,source:string):Change|undefined{
  const {i,en,note}=entry;
  if(!/^[a-z]+(?: [a-z]+){1,4}$/.test(en)||rows[i].split("|")[1].trim()!==en)return;
  let header=i-1;
  while(header>=0&&/^\|[^|]*\|[^|]*\|[^|]*\|\s*$/.test(rows[header]))header--;
  if(!/^\|\s*英文(?:术语|原文)?\s*\|\s*(?:推荐)?译法\s*\|\s*(?:简短)?说明\s*\|\s*$/.test(rows[header+1])||
     !/^\|(?:\s*:?-{3,}:?\s*\|){3}\s*$/.test(rows[header+2]))return;
  const quote=/^(?:"([a-z][a-z ,]{25,148}[a-z])"|“([a-z][a-z ,]{25,148}[a-z])”)。?$/.exec(note);
  const original=quote?.[1]??quote?.[2];
  if(!original||source.toLowerCase().includes(original))return;
  const space=original.indexOf(" "),verb=original.slice(0,space),tail=original.slice(space);
  if(space<3||space>20||tail.split(" ").length<6||!new RegExp("\\b"+en+"\\b").test(tail)||
     /\b(?:not|nor|never|no|unless|only|except|without|cannot|must|may|can|might|should|if|but)\b/.test(original))return;
  const at=source.indexOf(tail);
  if(at<0||at!==source.lastIndexOf(tail)||!/^\.(?:\s|$)/.test(source.slice(at+tail.length)))return;
  const lead=source.slice(Math.max(0,at-128),at);
  const match=/(?:^\s*|[.!?]\s+)([A-Z][a-z]+(?: [a-z]+){0,3} and [a-z]+(?: [a-z]+){0,3}) ([a-z]{3,20})$/.exec(lead);
  if(!match||match.index===0&&at>128||
    /\b(?:not|nor|never|no|unless|only|except|without|cannot|must|may|can|might|should|if|but|do|did|would|will|could|neither|rarely|hardly|sometimes|always|usually|possibly|less)\b/i.test(match[1]))return;
  const word=match[2];
  if(verb!==word+"s"&&verb!==word+"es"&&!(word.endsWith("y")&&verb===word.slice(0,-1)+"ies"))return;
  const sourceOffset=at-word.length;
  const exact=source.slice(sourceOffset,at+tail.length);
  if(rows[i].indexOf(original)!==rows[i].lastIndexOf(original))return;
  rows[i]=rows[i].replace(original,exact);
  return {kind:"quote",row:i+1,glossary:i+1,sourceOffset};
}

// This function has no filesystem access. Its only output is a proposed
// revision for the same already-authorized file, before independent review.
export function translationRevision(base:Candidate,path:string,text:string){
  const {goal,inputs,outputs}=base.contract;
  if(inputs.length||outputs[0]!==path||!goal.includes("简体中文")||!goal.includes("术语表")||
     !/首次.{0,14}英文/.test(goal)||/不得改|不要改|无需.{0,10}英文|仅在术语表|只在术语表|逐字照抄/.test(goal)||
     base.actions?.length||base.pending||base.officeItems?.length||base.capacityOmissions?.length||
     base.receipts.some(r=>r.status!=="ok"||!["web_fetch","write_file","read_file","list_files"].includes(r.tool)||
       r.tool==="read_file"&&r.path!==path)||/\r(?!\n)/.test(text)||text.includes("\r\n")&&/(?<!\r)\n/.test(text))return;
  const frame=translationFrame({...base,documents:{[path]:text}});
  if(!frame)return;
  const {writes,rows,body,glossary:head,lines}=frame;
  if(!writes[0].created||writes.some(w=>!w.complete||w.writeMode!=="overwrite"||w.staged)||
     typeof base.documents[path]!=="string"||writes.at(-1)?.hash!==digest(base.documents[path]))return;
  const receipt=base.receipts.find(r=>r.tool==="web_fetch")!,source=receipt.excerpt;
  const url=source?.match(/^URL: (https?:\/\/\S+)\r?\n/)?.[1];
  const urls=goal.match(/https?:\/\/[^\s，。；）)\x60]+/g);
  if(!source||!url||urls?.length!==1||urls[0]!==url||receipt.clipped!==false||receipt.redacted||
     receipt.outputHash!==digest(source)||/\[redacted\]|已隐藏密钥|内容已截断/.test(source))return;
  if(source.length>36000||rows.length>1200)return;
  // A link label or target is not article prose. Mask the URL header and
  // preserve source offsets even when the page carries paragraph boundaries.
  const bodyText=source.split("\n"+linkHeading+"\n")[0].split("\n"+textCut)[0]
    .replace(/^URL: [^\r\n]+/,line=>" ".repeat(line.length)).replace(/[\r\n]/g," ");
  const entries=glossary(rows,head[0],body[0]);
  if(entries.length>80)return;
  const edits:Change[]=[];
  for(const entry of entries){
    const use=annotate(rows,body[0],entry,bodyText);
    if(use)edits.push(use);
    if(/资格|条件|平台|适用范围/.test(goal)){
      const scope=platform(rows,body[0],entry,bodyText,entries);
      if(scope)edits.push(scope);
    }
  }
  // Keep the original edit budget and give existing corrections priority.
  // A link-only preservation rule does not constrain the glossary.
  const protectedText=goal.replace(/[（(](?=[^（）()\n]{0,50}[）)])(?:链接|网址|URL)(?:[ \t，,、；]|原|保留|不改写|链接|网址|URL)+[）)]/gi,"");
  const keep=/示例|举例|例句|造句|原样|保留(?:原有|全部)?(?:引语|引文|原稿|初稿)|(?:勿|不|禁止|无需|不能|不可|不要|不得)(?:自行|擅自)?(?:修改|改|动|调整|校正|纠正|修正|更改|变动)/;
  if(edits.length<4&&/原文|引用/.test(goal)&&!keep.test(protectedText)&&
     !/<!--|-->|<\/?(?:pre|code|details)\b/i.test(text)){
    for(const entry of entries){
      if(edits.some(e=>e.glossary===entry.i+1))continue;
      const quote=quotedGloss(rows,entry,bodyText);
      if(quote)edits.push(quote);
      if(edits.length===4)break;
    }
  }
  if(!edits.length||edits.length>4)return;
  const updated=[...rows,...lines.slice(rows.length)].join(text.includes("\r\n")?"\r\n":"\n");
  if(updated.length>36000)return;
  return {text:updated,proof:{sourceHash:receipt.outputHash,operation:base.receipts.indexOf(receipt)+1,
    edits,before:digest(text),after:digest(updated)}};
}
