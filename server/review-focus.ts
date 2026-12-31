import {digest} from "./quality.js";
import type {Candidate,Finding} from "./verifier.js";

// Only a literal, per-item limit and a correspondingly labelled single line
// can produce a deterministic finding. Leave ambiguous scopes to review.
export function itemLengthFindings(goal:string,target:string,body:string):Finding[]{
  if(!/每(?:篇|项|条|个|则|份|部)/.test(goal)||
    /不计|不含|不包括|除外|不限|字以内为宜|尽量|建议.{0,12}字|字左右|字为宜|例如|示例|举例/.test(goal))return [];
  const matches=[...goal.matchAll(/(?:不超过|最多|≤)\s*(\d{1,4})\s*字的(?:中文)?(贡献总结|摘要|简介|一句话总结|点评|推荐理由|总结)/gu)];
  if(matches.length!==1)return [];
  const [raw,amount,label]=matches[0];
  const start=matches[0].index!;
  const prefix=goal.slice(Math.max(0,start-200),start).split(/[。！；？\n]/u).at(-1)!;
  if(!/每(?:篇|项|条|个|则|份|部)/.test(prefix)||/总共|合计|另(?:写|附)|整份|全文|建议|可以|可选|无需|不用|不必|不要|避免|不得|不可|禁止|可写/.test(prefix)||
     !/^(?:$|[。；，,、\s（(）)])/.test(goal.slice(start+raw.length)))return [];
  const issues:Finding[]=[];
  let fence="";
  for(const [i,line] of body.split(/\r?\n/).entries()){
    const token=/^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if(token){
      if(!fence)fence=token;
      else if(token.startsWith(fence))fence="";
      continue;
    }
    if(fence)continue;
    const m=/^ {0,3}(?:(?:[-*+]|\d+[.、)])\s+)?(?:\*\*)?(?:中文)?(贡献总结|摘要|简介|一句话总结|点评|推荐理由|总结)(?:\*\*)?[ \t]*[：:][ \t]*(.+)$/u.exec(line);
    if(!m||m[1]!==label||/https?:|[\[\]<>\\|]|&(?:#\d+|\w+);/.test(m[2]))continue;
    const count=Array.from(m[2].replace(/[\s*_\x60~]/gu,"")).length;
    if(count>Number(amount))issues.push({code:"ITEM_LENGTH",target,
      detail:"第 "+(i+1)+" 行的「"+label+"」去空白和常见格式标记后至少 "+count+" 字，上限 "+amount+" 字。只压缩该项，保留必要限定和可核实事实。"});
    if(issues.length===8)break;
  }
  return issues;
}

// These are pointers into already supplied evidence. A cue is never a
// decision, a source of additional facts or a substitute for checking text.
type Focus = {kind:"jobTitle"|"jobReasons"|"mailRisk"|"mailRemainder"|"mailPriority"|"translationScope"|"firstUse"|"statusChange"|"chatUpdate";op:number;rows:number[];line?:number;nextOp?:number};

function jobFocus(op:number,source:string,answer:string):Focus[]{
  const focus:Focus[]=[],gaps:number[]=[];
  const lines=answer.split(/\r?\n/);
  for(const row of source.split(/\r?\n\r?\n/)){
    const m=/^(\d{1,3})\. \*\*【\d+分 · [^】\r\n]+】(.{1,240}?) — (.{1,100}?)\*\*（[^\r\n]*来源：/.exec(row);
    if(!m)continue;
    const index=Number(m[1]),title=m[2],company=m[3];
    if(!row.includes("**匹配亮点**：")||row.includes("**匹配亮点**：未识别到明确匹配项"))gaps.push(index);
    const short=title.replace(/\s*[（(][^()（）]+[）)]$/,"").trim();
    if(short===title||short.length<4||source.includes("】"+short+" — "+company+"**"))continue;
    const line=lines.findIndex(l=>l.includes("**"+short+" — "+company+"**"));
    if(line!==-1)focus.push({kind:"jobTitle",op,rows:[index],line:line+1});
    if(focus.length>=6)break;
  }
  if(gaps.length)focus.push({kind:"jobReasons",op,rows:gaps.slice(0,30)});
  return focus;
}

function mailFocus(op:number,source:string,answer:string):Focus[]{
  const focus:Focus[]=[];
  // Match an exact date, clock and subject within the same receipt. Duplicate
  // subjects at the same minute remain ambiguous.
  const messages=source.split(/\r?\n/);
  let column=-1;
  for(const [i,l] of answer.split(/\r?\n/).entries()){
    if(!/^\s*\|.*\|\s*$/.test(l)){column=-1;continue;}
    const cells=l.trim().slice(1,-1).split("|").map(s=>s.trim());
    const header=cells.findIndex(s=>s.length<=22&&/P1|升级/i.test(s)&&!/^(?:是|否)/.test(s));
    if(column<0){column=header;continue;}
    const decision=cells[column];
    if(!decision||!/前兆|随时|潜在|可能.{0,10}(?:投诉|升级)|履约风险|必然|即将|势必/.test(decision))continue;
    const stamp=/\b(\d\d-\d\d \d\d:\d\d)\b/.exec(l)?.[1];
    if(!stamp)continue;
    const matches=messages.flatMap((s,j)=>{
      const entry=/^- \[\d{4}-(\d\d-\d\d \d\d:\d\d):\d\d[^\]]*\] (.+?) — /.exec(s);
      return entry&&entry[1]===stamp&&cells.includes(entry[2])?[j+1]:[];
    });
    if(matches.length===1)focus.push({kind:"mailRisk",op,rows:matches,line:i+1});
    if(focus.length>=8)break;
  }
  return focus;
}

// Subtract only a single, fully identified table from a complete window.
// Never infer which leftover messages are relevant, actionable or related.
export function matchMailTable(source:string,headers:number[],answer:string){
  const lines=answer.split(/\r?\n/),messages=source.split(/\r?\n/);
  if(!headers.length||headers.length>30||/`{3}|~~~/.test(answer))return;
  const records=headers.map(n=>({
    n,fields:/^- \[(\d{4}-\d\d-\d\d \d\d:\d\d):\d\d[^\]]*\] (.+?) — (.+)$/.exec(messages[n-1]??""),
  }));
  if(records.some(r=>!r.fields))return;
  const table=lines.flatMap((line,i)=>/^\s*\|.+\|\s*$/.test(line)?
    [{i,cells:line.trim().slice(1,-1).split("|").map(c=>c.trim())}]:[]);
  if(table.length<3||table.some(({i,cells},j)=>i!==table[0].i+j||cells.length!==table[0].cells.length)||
    !table[1].cells.every(c=>/^:?-+:?$/.test(c)))return;
  const names=table[0].cells,subject=names.findIndex(n=>/^(?:邮件)?主题$/.test(n)),
    time=names.findIndex(n=>/^(?:邮件|发送)?(?:日期|时间)$/.test(n)),from=names.findIndex(n=>n.includes("发件人"));
  if(subject<0||time<0||from<0)return;
  const selected=new Set<number>();
  for(const {cells} of table.slice(2)){
    const address=cells[from].match(/[a-z0-9_.+-]+@[a-z0-9.-]+/i)?.[0];
    if(!address||!/^(?:\d{4}-)?\d\d-\d\d \d\d:\d\d$/.test(cells[time]))return;
    const possible=records.filter(({fields:f})=>f![1].endsWith(cells[time])&&f![2]===cells[subject]&&
      (f![3].includes("<"+address+">")||f![3]===address));
    if(possible.length!==1||selected.has(possible[0].n))return;
    selected.add(possible[0].n);
  }
  return {records,names,from,table:table.slice(2),selected:[...selected]};
}

function mailRemainder(op:number,source:string,headers:number[],answer:string):Focus[]{
  const mention=answer.split(/\r?\n/).findIndex(l=>!/^\s*\|/.test(l)&&/未列|未入选|未选|排除的|未收录/.test(l));
  if(mention<0)return [];
  const match=matchMailTable(source,headers,answer);
  if(!match)return [];
  const rows=headers.filter(n=>!match.selected.includes(n));
  return rows.length?[{kind:"mailRemainder",op,rows,line:mention+1}]:[];
}

// A ranked subset can have the right size but omit a disputed payment.
// Only point at the same recipient and the answer's own stated ordering.
// Amounts alone do not determine either relevance or priority.
function mailPriority(op:number,source:string,headers:number[],x:Candidate):Focus[]{
  if(!/紧急|优先级/.test(x.contract.goal)||!/排序|从高到低/.test(x.contract.goal))return [];
  const rule=x.answer.split(/\r?\n/).flatMap((s,i)=>
    /^(?:- )?(?:排序|优先级)(?:依据|原则|规则|标准)[：:].*(?:大额|争议|欠款|账单).*?>/.test(s)?[i+1]:[]);
  if(rule.length!==1)return [];
  const table=matchMailTable(source,headers,x.answer);
  if(!table||table.selected.length===headers.length)return [];
  const body=source.split(/\r?\n/);
  if(body.flatMap((s,i)=>s.startsWith("- [")?[i+1]:[]).join()!==headers.join())return [];
  const to=body[table.selected[0]];
  if(!/^收件人：[^@,，;；\n]*@[^@,，;；\n]+$/.test(to)||table.selected.some(n=>body[n]!==to))return [];
  const rows=headers.filter((n,i)=>{
    if(table.selected.includes(n)||body[n]!==to)return false;
    const text=body.slice(n+1,(headers[i+1]??body.length+1)-1).join("\n");
    return /[0-9][0-9,.]*\s*元/.test(text)&&/未到账|未收到款|重复扣|多扣|金额不符|账单争议|款项不符/.test(text);
  });
  return rows.length?[{kind:"mailPriority",op,rows:rows.slice(0,5),line:rule[0]}]:[];
}

// The artifact is a proposal. Neither the glossary nor an English fragment
// supplied by the author proves a condition in the fetched source.
export function translationFrame(x:Candidate){
  const {goal,outputs}=x.contract;
  if(x.stage!=="reply"||outputs.length!==1||!/翻译|译文/.test(goal)||!goal.includes("术语表")||
     !/\.md$/i.test(outputs[0])||x.receipts.filter(r=>r.tool==="web_fetch"&&r.status==="ok").length!==1)return;
  const writes=x.receipts.filter(r=>r.tool==="write_file"&&r.status==="ok");
  const doc=x.documents[outputs[0]];
  if(!writes.length||writes.some(r=>r.path!==outputs[0])||!doc||doc.length>36000||/~~~|\x60{3}/.test(doc))return;
  const lines=doc.split(/\r?\n/);
  const glossary=lines.flatMap((s,i)=>/^## (?:[一二三四\d]+[、.]\s*)?术语表\s*$/.test(s)?[i]:[]);
  const body=lines.flatMap((s,i)=>/^## (?:[一二三四\d]+[、.]\s*)?(?:正文)?译文\s*$/.test(s)?[i]:[]);
  if(glossary.length!==1||body.length!==1||glossary[0]>=body[0])return;
  const end=lines.findIndex((s,i)=>i>body[0]&&/^## .*(?:歧义|待确认)/.test(s));
  const rows=lines.slice(0,end<0?undefined:end);
  return {rows,glossary,body,lines,writes};
}

// Only reject an unmistakable sibling section after the required last one.
// Do not drop the author's caveats, or guess where they should go.
export function translationEndFinding(x:Candidate):Finding|undefined{
  const {goal,outputs}=x.contract;
  if(!/歧义点(?:单独)?(?:列|放|写)在最后/.test(goal)||
     !/(?:^|[。；\n])\s*(?:\d+[.、]\s*)?只输出一份\s*Markdown\s*[（(]\s*术语表\s*\+\s*译文\s*\+\s*歧义点\s*[）)]/im.test(goal)||
     /交付说明|译者说明|附录|另附|最后再|可追加|(?:无需|不必|不要|不要求).{0,8}歧义点/.test(goal))return;
  const frame=translationFrame(x);
  if(!frame||/<!--|-->|<\/?(?:pre|code|details)\b/i.test(x.documents[outputs[0]]))return;
  const {rows,lines}=frame;
  if(!/^## (?:[一二三四\d]+[、.]\s*)?(?:待确认的?)?歧义点(?:\s*[（(]\s*\d+\s*条\s*[）)])?\s*$/.test(lines[rows.length]??""))return;
  const siblings=lines.flatMap((s,i)=>i>rows.length&&/^#{1,2}\s/.test(s)?[i]:[]);
  if(siblings.length!==1||!/^## (?:[一二三四\d]+[、.]\s*)?(?:交付|译者)说明\s*$/.test(lines[siblings[0]]))return;
  return {code:"TRANSLATION_END",target:outputs[0],
    detail:"第 "+(siblings[0]+1)+" 行在指定末节歧义点之后另设说明。按要求收尾，保留必要的来源限制并同步答复。"};
}

// Different terms may intentionally have the same translation. Point out
// the assertion for the next repair, without treating it as a hard error.
export function translationRepairHint(x:Candidate){
  const frame=translationFrame(x);
  if(!frame)return;
  const {rows,glossary,body}=frame;
  const check:number[]=[];
  for(let i=glossary[0]+1;i<body[0]&&check.length<4;i++){
    const cells=/^\|([^|]+)\|([^|]+)\|([^|]+)\|\s*$/.exec(rows[i]);
    if(!cells||!/(?:统一|均|都)(?:用|译|称)/.test(cells[3]))continue;
    const en=cells[1].trim().toLowerCase();
    const terms=cells[3].toLowerCase().match(/[a-z]+(?:[ -][a-z]+)*/g);
    if(terms?.includes(en)&&terms.some(term=>term!==en))check.push(i+1);
  }
  if(check.length)return "核对术语表第 "+check.join("、")+" 行不同英文词统一译法的声明与正文是否相符，按原文区分用法。";
}

function translationFocus(op:number,x:Candidate):Focus[]{
  const frame=translationFrame(x);
  if(!frame)return [];
  const {glossary,body,rows}=frame;
  const result:Focus[]=[];
  const scope=rows.flatMap((s,i)=>i>glossary[0]&&/仅限|仅支持|仅适用|只适用|排除|不支持|不适用/.test(s)?[i+1]:[]);
  if(scope.length)result.push({kind:"translationScope",op,rows:scope.slice(0,6)});
  for(let i=glossary[0]+1;i<body[0]&&result.length<5;i++){
    const cells=/^\|([^|]+)\|([^|]+)\|([^|]+)\|\s*$/.exec(rows[i]);
    if(!cells||!/首次(?:出现|使用).{0,10}英文/.test(cells[3]))continue;
    const en=cells[1].split("/")[0].trim(),zh=cells[2].split(/[/(（]/)[0].trim();
    if(!/^[A-Za-z][A-Za-z -]{1,45}$/.test(en)||!/^\p{Script=Han}{2,12}$/u.test(zh))continue;
    const first=rows.findIndex((s,j)=>j>body[0]&&s.includes(zh));
    if(first!==-1&&!rows[first].toLowerCase().includes(en.toLowerCase()))
      result.push({kind:"firstUse",op,rows:[i+1,first+1]});
  }
  return result;
}

const pendingState=/待定|稍后确认|晚点确认|还不确定|等我确认|再确认/;
const resolvedState=/确认了|已确认|定下来|可以参加|确定能|确定不/;
function changes(op:number,body:string):Focus[]{
  const focus:Focus[]=[],waiting=new Map<string,number>();
  const lines=body.split(/\r?\n/);
  for(const [i,line] of lines.entries()){
    const m=/^\[(\d{4}-\d\d-\d\d) \d\d:\d\d:\d\d\] (.{1,80})$/.exec(line);
    if(!m||!lines[i+1])continue;
    const key=m[1]+"/"+m[2],message=lines[i+1];
    if(pendingState.test(message))waiting.set(key,i+1);
    else if(waiting.has(key)&&resolvedState.test(message)){
      focus.push({kind:"statusChange",op,rows:[waiting.get(key)!,i+1]});
      waiting.delete(key);
    }
    if(focus.length>=6)break;
  }
  return focus;
}

// Use page metadata written by the gateway. Search snippets and arbitrary
// strings resembling timestamps are insufficient for linking two messages.
function pageChanges(x:Candidate):Focus[]{
  type Row={op:number;line:number;clock:string;pending:boolean};
  const groups=new Map<string,Row[]>(),out:Focus[]=[];
  for(const [i,r] of x.receipts.entries()){
    if(r.tool!=="wechat_recent"||!r.wechatPage||r.status!=="ok"||r.clipped||r.redacted||
        !r.excerpt||r.outputHash!==digest(r.excerpt))continue;
    const {version,headers}=r.wechatPage,lines=r.excerpt.split("\n");
    if(!/^[a-f0-9]{64}$/.test(version)||headers.length>50)continue;
    for(const n of headers){
      const m=/^\[(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\] (.{1,80})$/.exec(lines[n-1]??"");
      const message=lines[n];
      if(!m||m[3]==="发言人未提供"||!message||message.includes("（此条正文截断）"))continue;
      const pending=pendingState.test(message);
      if(!pending&&!resolvedState.test(message))continue;
      const key=version+"/"+m[1]+"/"+m[3];
      const rows=groups.get(key)??[];
      rows.push({op:i+1,line:n,clock:m[2],pending});
      groups.set(key,rows);
    }
  }
  for(const rows of groups.values()){
    let first:Row|undefined;
    for(const row of rows.sort((a,b)=>a.clock.localeCompare(b.clock))){
      if(row.pending)first=row;
      else if(first&&first.clock<row.clock){
        out.push({kind:"chatUpdate",op:first.op,nextOp:row.op,rows:[first.line,row.line]});
        first=undefined;
        if(out.length>=6)return out;
      }
    }
  }
  return out;
}

export function reviewFocus(x:Candidate){
  const hints:Focus[]=[];
  const goal=x.contract.goal;
  if(!x.answer||x.answer.length>72000)return;
  if(/多个版本|时间线|改期|以最新|最后一次确认|变化过程/.test(goal))hints.push(...pageChanges(x));
  for(const [i,r] of x.receipts.entries()){
    if(r.status!=="ok"||r.clipped||r.redacted)continue;
    if(r.tool==="read_file"&&r.path&&r.complete&&/\.(?:txt|md)$/i.test(r.path)&&
       /多个版本|时间线|改期|以最新|最后一次确认|变化过程/.test(goal)&&
       !x.receipts.some(w=>w.tool==="write_file"&&w.status==="ok"&&w.path===r.path)){
      const doc=x.documents[r.path];
      if(doc&&r.hash===digest(doc))hints.push(...changes(i+1,doc));
    }else if(r.excerpt&&r.outputHash===digest(r.excerpt)){
      if(/^(?:jobs|boss|maimai)_resume_match$/.test(r.tool)&&/匹配|岗位|职位/.test(goal))
        hints.push(...jobFocus(i+1,r.excerpt,x.answer));
      if(r.tool==="mail_recent"&&/P1|升级/i.test(goal))hints.push(...mailFocus(i+1,r.excerpt,x.answer));
      if(r.tool==="mail_recent"&&r.mailWindow&&!hints.some(h=>h.kind==="mailRemainder"))
        hints.push(...mailRemainder(i+1,r.excerpt,r.mailWindow,x.answer));
      if(r.tool==="mail_recent"&&r.mailWindow)hints.push(...mailPriority(i+1,r.excerpt,r.mailWindow,x));
      if(r.tool==="web_fetch")hints.push(...translationFocus(i+1,x));
    }
    if(hints.length>=12)break;
  }
  return hints.length?hints.slice(0,12):undefined;
}

export function focusPrompt(hints?:Focus[]){
  if(!hints?.length)return "";
  const has=(kind:Focus["kind"])=>hints.some(h=>h.kind===kind);
  return "\nfocus 是复核线索，不能据此直接判错。op 为操作序号，line 为答复行号，rows 从 1 开始。一次列明所有已证实问题。"+
    (has("jobTitle")?"jobTitle 核对来源岗位序号，注意名称括号中的方向和限定。":"")+
    (has("jobReasons")?"jobReasons 列出未见明确匹配项的岗位序号。核对实际使用的岗位，不得把自荐语、个人技能或推测当作职位要求。":"")+
    (has("mailRisk")?"mailRisk 指向邮件原文起始行。区分催办、履约风险、故障分级和客户实际升级，分别核对证据与推测。":"")+
    (has("mailPriority")?"mailPriority 指向同收件地址的表外款项争议线索。按 line 的排序规则核对入选名单、末几项顺序和例外依据。金额本身不决定紧急性。":"")+
    (has("translationScope")?"translationScope 的 rows 是译稿中涉及排他性条件的行号。查原文是否有相同限定，区分适用范围和排除条件，检查导语及正文是否完整。":"")+
    (has("firstUse")?"firstUse 的 rows 是术语表和译文首个候选位置的行号。连同导语核对同义项及首次保留英文的约定。":"")+
    (has("mailRemainder")?"mailRemainder 是完整时间窗中未与表格对应的邮件原文行，可能包括无关邮件及己方回复。核对概括中的数量、去向和分类理由，区分独立申请与跟进。未列项不一定符合筛选条件，不必逐条写进答复。":"")+
    (has("chatUpdate")?"chatUpdate 的两行分别位于操作 op 和 nextOp 的 excerpt 中。核对同一发言者的两次表态是否涉及同一事项，如要求说明变化，检查是否保留了较早状态和最终确认的时间与依据。":"")+
    (has("statusChange")?"statusChange 指向 sources 对应文件中同一发言者的两处记录。检查是否同一事项，要求解释变化时核对先前状态与最后确认。":"");
}
