import type {Candidate} from "./verifier.js";
import {digest} from "./quality.js";
import {isWechatArchiveRequest} from "./workbench/archive-scope.js";

type Statement={sender:string;date:string;time:string;text:string;op:number;row:number};

// Only use complete, non-overlapping pages of one version. The offsets and
// header indices are emitted by the parser. A message that imitates a
// timestamp or another page is not evidence of who said it.
function transcript(x:Candidate){
  let source:string|undefined,size:number|undefined;
  const rows=new Map<number,Statement>();
  for(const [index,r] of x.receipts.entries()){
    if(r.tool==="wechat_search")continue;
    if(r.tool!=="wechat_recent")return;
    if(!r.wechatPage){
      if(r.status==="ok"&&r.excerpt?.startsWith("按文件修改时间列出，"))continue;
      return;
    }
    const {range,version,headers}=r.wechatPage;
    if(!range||r.status!=="ok"||r.redacted||r.clipped||!r.excerpt||digest(r.excerpt)!==r.outputHash||
      !/^[a-f\d]{64}$/.test(version)||!headers.length||headers.length>50)return;
    const {offset,total}=range;
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(total)||offset+headers.length>total||
      (source!==undefined&&(source!==version||size!==total)))return;
    source=version;size=total;
    const lines=r.excerpt.split("\n");
    for(const [i,n] of headers.entries()){
      if(!Number.isInteger(n)||n<3||rows.has(offset+i))return;
      const header=/^\[(\d{4}-\d\d-\d\d) ((?:[01]\d|2[0-3]):[0-5]\d):[0-5]\d\] (.{1,100})$/.exec(lines[n-1]??"");
      if(!header||!lines[n]||!new RegExp("^消息 "+(offset+i+1)+"(?:，原文第 \\d+ 行)?$").test(lines[n-2])||
        (i+1<headers.length?headers[i+1]!==n+4:n!==lines.length-1))return;
      const [,date,time,sender]=header;
      const stamp=Date.parse(date+"T00:00:00Z");
      if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==date)return;
      rows.set(offset+i,{sender,date,time,text:lines[n],op:index+1,row:n});
    }
  }
  if(!size||rows.size!==size)return;
  return [...rows.values()].sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time));
}

// Keep a personal arrival separate from the event time. Quote the exact
// clock as stated, without guessing AM/PM or who "we" refers to.
export function chatArrival(x:Candidate){
  const {goal}=x.contract;
  if(!x.receipts.some(r=>r.wechatPage?.range)||!isWechatArchiveRequest(goal)||x.actions?.length||
    x.receipts.some(r=>r.status!=="ok"||r.redacted||r.clipped||!r.excerpt||digest(r.excerpt)!==r.outputHash)||
    !/(聚餐|聚会|晚餐|晚饭|会面|见面|聚一聚)/.test(goal)||!/时间/.test(goal)||!/参加|出席|到场/.test(goal)||
    /匿名|省略|不要提|不提|保密|不写|隐去|仅列|仅写|只列|只写最终|无需|不引用|不包括|不涉及|仅限|不同活动|分别核对|多场|不(?:要|许|必|用|可|能|得)(?:再)?(?:引用|写|列|说明|透露|包括|展示|出现|提及)|禁止|请勿/.test(goal)||
    new Set([...goal.matchAll(/(?:星期|周)[一二三四五六日天]/g)].map(m=>weekday(m[0]))).size!==1)return;
  const boundary=x.answer.search(/草稿|拟发送|代拟|回复文案|群回复|发到群|^\s*>/m);
  if(goal.includes("草稿")&&boundary<0)return;
  const body=boundary<0?x.answer:x.answer.slice(0,x.answer.lastIndexOf("\n",boundary)+1);
  const anchors=[...body.matchAll(/^(?:\*\*)?(?:最终|聚餐|集合|活动|见面)时间(?:\*\*)?[：:]\s*((?:[01]?\d|2[0-3]):[0-5]\d)[ \t]*\r?$/gm)];
  if(anchors.length!==1||/到达|先到|提前到|到店|到场|先过去|等候|示例|假设|可能取消|取消|推迟|另约|其他活动|另一个|原话如下/.test(body))return;
  const messages=transcript(x);
  if(!messages||messages.some(r=>/改到|改期|取消|不来了|晚点到|来不及|迟到|赶不上|另约|不去了|换时间|另一场|下一场|下次聚|另外约|另一个活动/.test(r.text)))return;
  const matches=messages.filter(r=>/^(?:我|我们) *(?:[01]?\d|2[0-3]) *(?:[：:][0-5]\d|点(?:半|[0-5]?\d分?)?) *到[，,]先(?:去|过去|到那边)?等(?:你们|大家)?[。！!]?$/u.test(r.text));
  if(matches.length!==1)return;
  const a=matches[0];
  if(!/^[\p{Script=Han}A-Za-z]{2,12}$/u.test(a.sender)||a.sender==="发言人未提供"||
    !body.includes(a.sender)||body.includes(a.text)||messages.some(r=>r!==a&&r.sender===a.sender&&
      /到达|过去等|先到|点.{0,7}到|[：:]\d\d.{0,6}到|改成|变了|算了|不等/.test(r.text)))return;
  const clock=anchors[0][1];
  if(!messages.some(r=>r.text.includes(clock)&&/确认|订好|订了|定了|就定|订到|准时/.test(r.text)))return;
  const at=anchors[0].index!+anchors[0][0].trimEnd().length;
  const sep=x.answer.includes("\r\n")?"\r\n":"\n";
  const quote="- "+a.sender+"在 "+a.date.slice(5)+" "+a.time+" 说“"+a.text+"”";
  return {answer:x.answer.slice(0,at)+sep+quote+x.answer.slice(at),lines:[body.slice(0,at).split("\n").length+1],
    operations:[a.op],header:a.row};
}

// An earlier reply is safe to quote only for a specific request for changes,
// a single explicit event day, and two direct first-person statements. Never
// copy arbitrary reasons, instructions, names or snippets from a conversation.
const pending=/^我((?:星期|周)[一二三四五六日天])((?:可能要?加班|可能有事|可能赶不及|还不确定|暂时不确定|还没确定)[，,](?:晚点|稍后|到时|之后)再?确认)[。！!]?$/;
const confirmed=/^(?:确认了|已确认|确定了)[，,]我((?:星期|周)[一二三四五六日天])(?:能来|能到|能参加|可以来|可以参加|确定参加)(?:[，,]\d{1,3}\s*人没问题)?[。！!]?$/;
const weekday=(s:string)=>s.replace("星期","周").replace("天","日");

function locate(body:string,a:Statement,b:Statement){
  if(!/^[\p{Script=Han}A-Za-z]{2,12}$/u.test(a.sender)||a.sender==="发言人未提供")return;
  if(body.includes(a.time)||/待定|暂未确定|暂时不确定|加班|可能有事|可能赶不及|稍后确认|晚点确认|曾不确定/.test(body))return;
  // Insert immediately before the cited final time. Do not add a second
  // name or alter a quotation, outgoing draft, table or other person's line.
  const [year,month,day]=a.date.split("-").map(Number);
  const quote=b.text.replace(/(?:[，,]\d{1,3}\s*人没问题)?[。！!]?$/,"");
  const mention=new RegExp("(^|[。；，,、\\s：:]|此前)"+a.sender+
    "[ \\t]*(?:(?:(?:(\\d{4})[/.-])?(\\d{1,2})[/.-])?(\\d{1,2})[ \\t]*日?[ \\t]*)?"+b.time+
    "(?=[ \\t]*(?:确认(?:了)?(?:能来|能到|能参加|可以来|可以参加|参加)(?=[，。；,！、\\s]|$)|说“"+quote+"”))","gu");
  for(const match of body.matchAll(mention)){
    if(match[2]&&Number(match[2])!==year||match[3]&&Number(match[3])!==month||match[4]&&Number(match[4])!==day)return;
    const pos=match.index!+match[0].length-b.time.length;
    const line=body.slice(body.lastIndexOf("\n",pos)+1,pos);
    if(/^\s*(?:>|#|\||\x60|~)|[|\x60<>]|^(?: {4}|\t)/.test(line))continue;
    // Skip a mention inside a quotation, not one after a closed quotation.
    const open=body.slice(0,pos).replace(/“[^“”\n]*”|「[^「」\n]*」|"[^"\n]*"/g,"");
    if(/[“”「」"『』]/.test(open))continue;
    return pos;
  }
}

export function chatTimeline(x:Candidate){
  const {answer,contract:{goal,outputs}}=x;
  if(x.stage!=="reply"||outputs.length||x.pending||x.officeItems?.length||!answer||answer.length>12000||
     !x.receipts.some(r=>r.wechatPage?.range)||!isWechatArchiveRequest(goal)||
     !/多个版本|时间线|变化过程|先后表态/.test(goal)||!/参加|出席|到场/.test(goal)||
     !/依据|说明|还原/.test(goal)||/省略|隐去|保密|隐私|匿名|无需|仅列|仅写|仅需|只要|只列|只写最终|不(?:用|要|许|需|得|必|提|写|说|含|列|展示|说明|涉及|包括|保留|引用)|禁止|请勿|别提|别写|示例|演示/.test(goal.replace(/不要(?:发送|猜测?|编造)(?=[，。,；）)]|$)/g,""))||
     /\x60{3}|~~~|<[^>]*>|^\s*>[^\n]*\n[^\n>]/m.test(answer))return;
  const days=new Set([...goal.matchAll(/(?:星期|周)[一二三四五六日天]/g)].map(m=>weekday(m[0])));
  if(days.size!==1)return;
  const boundary=answer.search(/草稿|拟发送|代拟|回复文案|群回复|发到群|^\s*>/m);
  if(/草稿/.test(goal)&&boundary<0)return;
  const body=boundary<0?answer:answer.slice(0,answer.lastIndexOf("\n",boundary)+1);
  if(!body||/示例|例如|引用原文|原样|未参加|取消|改期|无法参加|不能来|不来了|不能参加|另有安排/m.test(body))return;
  const rows=transcript(x);
  if(!rows||rows.some(r=>/取消|改期|改到下周|不来了|不能参加|无法参加|又要改/.test(r.text)))return;
  const bySpeaker=new Map<string,Statement[]>();
  for(const row of rows){
    const list=bySpeaker.get(row.sender)??[];
    list.push(row);bySpeaker.set(row.sender,list);
  }
  const options=[];
  for(const group of bySpeaker.values()){
    if(group.length!==2)continue;
    const [early,final]=group;
    if(early.date!==final.date||early.time>=final.time)continue;
    const first=pending.exec(early.text),last=confirmed.exec(final.text);
    if(!first||!last||!days.has(weekday(first[1]))||weekday(first[1])!==weekday(last[1]))continue;
    const at=locate(body,early,final);
    if(at===undefined)continue;
    const insert=early.time+" 说“"+first[2]+"”，";
    options.push({answer:answer.slice(0,at)+insert+answer.slice(at),
      references:[early,final].map(({op,row})=>({op,row}))});
  }
  if(options.length===1)return options[0];
}
