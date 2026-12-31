import {digest,type Receipt} from "./quality.js";
import {matchMailTable} from "./review-focus.js";
import {mailQuote,unsupportedCommitments} from "./mail-quote.js";
import type {Candidate} from "./verifier.js";

type Message={header:number;time:string;subject:string;address:string;body:string;to:string};
type Column="rank"|"date"|"sender"|"subject"|"type"|"request"|"mood"|"risk"|"next";
const columns:Record<Column,RegExp>={
  rank:/^(?:#|序号|排名)$/,date:/^(?:邮件|发送)?(?:日期|时间)$/,sender:/^发件人(?:\s*\/\s*客户)?$/,
  subject:/^(?:邮件)?主题$/,type:/^(?:邮件)?(?:类型|分类)$/,request:/^(?:核心)?诉求$/,mood:/^情绪$/,
  risk:/^(?:是否(?:涉及)?)?P1\s*(?:\/|或)\s*升级(?:及依据)?$/i,next:/^(?:建议下一步|下一步建议|下一步)$/,
};
const money=/[0-9][\d,]*(?:\.\d+)?\s*元/g;
function amount(s:string){
  const values=new Set<string>();
  for(const [token] of s.matchAll(money)){
    if(!/^(?:[1-9]\d{0,10}|[1-9]\d{0,2}(?:,\d{3}){1,2})(?:\.\d{1,2})?\s*元$/.test(token))return;
    values.add(token.replace(/[,\s元]/g,""));
  }
  if(values.size===1)return Number([...values][0]);
}

// mailWindow is issued by the local parser only for a complete date range.
// A redundant read beyond its end must be an empty page of that same scan.
function windowPage(receipts:Receipt[]){
  const [r,...rest]=receipts;
  if(!r?.mailWindow?.length||!r.excerpt||(r.parameters?.offset??0)!==0||receipts.length>2||
     receipts.some(p=>p.tool!=="mail_recent"||p.status!=="ok"||p.clipped||p.redacted||!p.excerpt||
       digest(p.excerpt)!==p.outputHash||p.parameters?.senderFiltered||p.parameters?.queryFiltered))return;
  const extra=rest[0];
  if(extra){
    const offset=extra.parameters?.offset;
    if(typeof offset!=="number"||offset<r.mailWindow.length||extra.mailWindow||
       extra.parameters?.limit!==r.parameters?.limit||!extra.excerpt||extra.excerpt.split("\n").length!==2||
       !extra.excerpt.startsWith(r.excerpt.split("\n")[0]+"\n")||
       !extra.excerpt.endsWith("返回 0 封。本页跳过 "+offset+" 封。本次未检索到符合条件的邮件。")||
       !extra.excerpt.includes("已解析并去重的匹配邮件 "+r.mailWindow.length+" 封，"))return;
  }
  return {source:r.excerpt,headers:r.mailWindow};
}

// Two messages from one sender may concern different invoices. The only
// ignorable overlap is a separate, explicitly numbered future payment to
// a different mailbox. Do not infer that the earlier payment was settled.
function unrelatedInvoice(m:Message,other:Message,value:number){
  const recipient=(s:string)=>s.match(/[a-z0-9_.+-]+@[a-z0-9.-]+/i)?.[0].toLowerCase();
  if(!recipient(m.to)||!recipient(other.to)||recipient(m.to)===recipient(other.to))return false;
  const invoice=/^([A-Z]{2,10}-[\d-]{3,26})\s*付款承诺$/.exec(m.subject)?.[1];
  const promised=amount(m.body);
  return !!invoice&&m.body.includes(invoice)&&!other.body.includes(invoice)&&!!promised&&promised!==value&&
    /承诺(?:于|在).{1,24}前支付/.test(m.body)&&!/(?:未|已付|实付|到账|入账|尽快|核实|争议|[!！?？])/.test(m.body);
}

const alarm=/P[01]\b|紧急|限期|截止|到期|违约|故障|索赔|法务|律师|消协|诉讼|监管|投诉|举报|升级|催[促办]|尽快|无理由|承诺|保证|工作日|最迟|立即|今日|今天|务必|[!！?？]/i;
const conflict=/未到账|未入账|未收到款|重复扣款|金额不符|扣款异常|多扣|付款争议/;
function disputedPayment(mail:Message){
  // Do not copy the body or display name into a new table cell. Require
  // a plain reconciliation request, not a guess from the size of a payment.
  const {subject,body}=mail;
  if(!subject||subject.length>40||!/未到账|未入账/.test(subject)||
     subject.replace(/续费|订阅|付款|汇款|支付|转账|款项|账款|货款|合同|账单|费用|订单|未到账|未入账|问题|查询|核实|核对|确认|申请|对账|请求|异常|[：， ]/g,"")||
     !/^[a-z0-9][a-z0-9._+-]{0,63}@[a-z0-9.-]{1,100}\.[a-z]{2,24}$/i.test(mail.address)||
     body.length>170||alarm.test(body))return;
  const compact=body.replace(/[ \t]/g,"");
  // Require positive assertions in the expected roles and no additional
  // claims. Do not try to enumerate every possible denial or retraction.
  const paid=/^(?:您好[，。])?(?:我司|我们|我方|本人|我)(?:于)?(?:\d{1,2}月\d{1,2}日)?已(?:支付|付清|付款|转账|汇款)(?:续费款?|服务费|货款|订阅费|合同款|订单款|费用)?([\d,.]+)元[，。；]/.exec(compact);
  const value=amount(body);
  if(!paid||!value||value!==Number(paid[1].replaceAll(",","")))return;
  const reply=/^(?:但|但是|然而)?(?:贵司|贵方|对方|你们|系统)(?:反馈|提示|显示|表示|称)(?:仍|款项)?未(?:到账|入账)[，。；]请(?:帮忙|协助)?(?:核实|查收|核对|查询)(?:一下|流水)?/.exec(compact.slice(paid[0].length));
  if(!reply)return;
  const rest=compact.slice(paid[0].length+reply[0].length);
  if(!/^(?:[；。，](?:付款|银行)?(?:回单|凭证)(?:暂时找不到，找到后补充|稍后提供|待补充|稍后补发))?[。.]?$/.test(rest))return;
  return {mail,value,amount:paid[1]};
}

// Preserve earlier priority groups. Within a fully mapped refund tail,
// stable-partition only an explicitly lower class. If the list is full,
// propose a single comparable disputed payment in the last available slot.
export function mailOrder(x:Candidate){
  const {goal}=x.contract;
  if(x.stage!=="reply"||x.plannedMarkdown||x.officeItems||x.pending||x.capacityOmissions?.length||
    x.contract.outputs.length||Object.keys(x.documents).length||x.answer.length>72000||
    !/客户|客服/.test(goal)||!/邮件/.test(goal)||!/初筛|分诊|筛选|分拣/.test(goal)||
    !/紧急|优先级/.test(goal)||!/从高到低|降序/.test(goal)||!/退款/.test(goal)||!/发件人/.test(goal)||
    /原样|逐字|模板|固定格式|指定名单|保留原文|保持.{0,6}(?:顺序|排序|名单)|(?:禁止|不得|不要|不许|不可|不允许)(?:改|变|调整|重排|替换|增删)|按(?:金额|日期|时间)|优先列|匿名|隐去|脱敏|不显示|隐藏|不要列(?:出|明)|不列出|未到账.{0,8}(?:不要|不应|不得|不许)列/.test(goal)||
    /(?:不|勿|别|禁|避免|去掉|省略).{0,12}(?:地址|邮箱|邮件名|姓名|发件人|个人信息|联系方式)|排序(?:依据|规则|标准)|(?:退款|发票|故障|争议|催办)(?:排在|优先)/.test(goal)||
    /[\u202a-\u202e\u2066-\u2069]|<!--|<pre\b|<code\b|^(?: {4}|\t|>)/im.test(x.answer))return;
  const page=windowPage(x.receipts);
  if(!page||/\r(?!\n)/.test(x.answer)||x.answer.includes("\r\n")&&/(?:^|[^\r])\n/.test(x.answer))return;
  const {source,headers}=page;
  const missing=unsupportedCommitments(x.answer,source);
  const rows=source.split(/\r?\n/),lines=x.answer.split(/\r?\n/);
  if(headers.join()!==rows.flatMap((s,i)=>s.startsWith("- [")?[i+1]:[]).join())return;
  const rules=lines.flatMap((s,i)=>/^(?:- )?(?:排序|优先级)(?:依据|原则|规则|标准)[：:]/.test(s)?[i]:[]);
  if(rules.length!==1||!/(?:[：:>＞]\s*)(?:(?:大额(?:付款|账单)?争议)\s*[/、]\s*)?长期未(?:履约|开通|交付)\s*[>＞]\s*(?:常规|普通)退款[。.]?$/.test(lines[rules[0]]))return;
  const rule=lines[rules[0]];
  const table=matchMailTable(source,headers,x.answer);
  if(!table||table.names.length!==Object.keys(columns).length)return;
  const col={} as Record<Column,number>;
  for(const key of Object.keys(columns) as Column[]){
    col[key]=table.names.findIndex(s=>columns[key].test(s));
    if(col[key]===-1)return;
  }
  const messages=new Map<number,Message>();
  for(const [j,{n,fields}] of table.records.entries()){
    const to=rows[n],from=fields![3];
    const address=/^[^<>,，@;；]*<([a-z0-9_.+-]+@[a-z0-9.-]+)>$/i.exec(from)?.[1]??
      /^[a-z0-9_.+-]+@[a-z0-9.-]+$/i.exec(from)?.[0];
    if(!address||!/^收件人：(?:[^<>,，@;；]*<[a-z0-9_.+-]+@[a-z0-9.-]+>|[a-z0-9_.+-]+@[a-z0-9.-]+)$/i.test(to)||fields![2].includes(" — "))return;
    const body=rows.slice(n+1,(headers[j+1]??rows.length+1)-1).join("\n").trim();
    if(!body)return;
    messages.set(n,{header:n,time:fields![1],subject:fields![2],address,body,to});
  }
  const {selected}=table;
  const chosen=selected.map(n=>messages.get(n)!);
  const to=chosen[0].to;
  if(chosen.some((m,i)=>m.to!==to||table.table[i].cells[col.rank]!==String(i+1)||
     table.table[i].cells[col.sender].match(/[a-z0-9_.+-]+@[a-z0-9.-]+/gi)?.length!==1))return;
  const outside=lines.filter(l=>!l.startsWith("|")).join("\n");
  if(/第\s*[一二三四五六七八九十\d]+\s*(?:封|项|行|条|名)|[表第#]\s*\d+\s*[-~至到]|末[行项位]|最后一(?:行|封)|倒数|[第#]\s*\d+[、，]/.test(outside))return;
  const group=table.table.map(({cells,i},j)=>{
    const mail=chosen[j],raw=mail.subject+"\n"+mail.body,claim=cells[col.request],risk=cells[col.risk];
    const value=amount(mail.body);
    if(!value||value!==amount(claim)||cells[col.type]!=="退款"||!/^否[：:，,]/.test(risk)||cells[col.mood]!=="平静"||!/(?:申请|要求)(?:全额)?退款/.test(raw)||
       alarm.test(raw)||conflict.test(raw)||!lines[i].startsWith("|")||!lines[i].endsWith("|"))return;
    const late=/至今(?:仍)?未(?:开通|交付)/.test(mail.body)&&/未(?:开通|交付)/.test(claim)&&
      /长期|[1-9]\d*\s*个月|[1-9]\d+\s*天/.test(risk+cells[col.next]);
    const routine=/(?:预算|计划|项目|需求)(?:发生)?(?:调整|变化|变更)/.test(mail.body)&&
      /(?:预算|计划|项目|需求)(?:发生)?(?:调整|变化|变更)/.test(claim)&&
      !/政策|未开通|未交付|延期|超期|未履约|未使用期限|中断|失败|争议|支付异常/.test(raw)&&
      !/窗口|主张|要求.*天|期限|限时|履约|逾期/.test(risk);
    if(late===routine)return;
    return {mail,value,late,line:i};
  });
  const start=group.lastIndexOf(undefined)+1,tail=group.slice(start).filter(g=>!!g);
  const delays=tail.filter(g=>g.late),regular=tail.filter(g=>!g.late);
  if(!regular.length||!delays.length)return;
  const ordered=[...delays,...regular];
  function dispute(){
    const caps=[...goal.matchAll(/(?:最多|至多)(?:列出?|展示|选择)?\s*(\d+)\s*封/g)];
    if(regular.length!==1||!/大额(?:付款|账单)?争议\s*[/、]\s*长期/.test(rule)||!/账单|付款/.test(goal)||
       /不(?:增|加)|(?:名单|入选|范围).{0,8}(?:保留|不变)|[≥≤<>]\s*\d+|\d+\s*(?:万|千)?元/.test(goal)||
       !/平静/.test(goal)||!/P1|升级/i.test(goal)||caps.length!==1||Number(caps[0][1])!==chosen.length||
       /门槛|阈值|仅退款|大额.{0,8}\d|不含|排除|仅列|只列|仅限|仅筛|只筛/.test(goal)||
       /大额.{0,8}\d|特例|例外|酌情|同级按|依次按|仅供参考/.test(outside))return;
    const possible=[...messages.values()].filter(m=>!selected.includes(m.header)&&m.to===to&&conflict.test(m.subject+m.body));
    if(possible.length!==1)return;
    const p=disputedPayment(possible[0]);
    if(!p||outside.includes(regular[0].mail.subject)||outside.includes(regular[0].mail.address)||tail.some(g=>g.value>=p.value)||outside.includes(p.mail.subject)||outside.includes(p.mail.address))return;
    // A response from the archive owner, a second message on the same
    // dispute or a conflicting amount needs human/semantic reconciliation.
    const sender=p.mail.address.toLowerCase();
    if([...messages.values()].some(m=>m!==p.mail&&(m.to.toLowerCase().includes(sender)||
       m.address.toLowerCase()===sender&&!unrelatedInvoice(m,p.mail,p.value))))return;
    return p;
  }
  const insert=dispute();
  if(!insert&&tail.every((g,i)=>g===ordered[i]))return;
  const original=lines.slice();
  for(const [j,g] of [...delays,...regular].entries()){
    const parts=original[g.line].split("|");
    parts[col.rank+1]=" "+(start+j+1)+" ";
    lines[tail[j].line]=parts.join("|");
  }
  if(insert){
    const {mail:m,amount:paid}=insert;
    const fields=new Array<string>(table.names.length);
    fields[col.rank]=String(chosen.length);
    fields[col.date]=m.time;
    fields[col.sender]="\x60"+m.address+"\x60";
    fields[col.subject]=m.subject;
    fields[col.type]=/其他/.test(goal)?"其他（账单核对）":"账单";
    fields[col.request]="客户称已支付 "+paid+" 元，但收到未到账反馈，请求核实";
    fields[col.mood]="平静";
    fields[col.risk]="否：未见 P1 或升级表述。付款与入账说法不一致，且金额高于候选的常规退款，优先核实";
    fields[col.next]="核对付款凭证和财务流水，查明差异后向客户反馈";
    // Drop an outdated bullet item only in a simple list of amounts.
    // Any other explicit reference to the displaced sum needs review.
    const removed=regular[0],date=removed.mail.time.slice(5,10);
    for(const [i,line] of lines.entries()){
      if(line.startsWith("|")||!(line.match(money)??[]).some(v=>amount(v)===removed.value))continue;
      if(!/^- (?:其他金额|涉及金额|金额汇总)：/.test(line))return;
      const items=line.slice(line.indexOf("：")+1).replace(/。$/,"").split("、");
      const sender=table.table[table.selected.indexOf(removed.mail.header)].cells[col.sender];
      const kept=items.filter(s=>!sender.includes(s.split(" ")[0])||amount(s)!==removed.value||!s.endsWith("（"+date+"）")||
        !/^[\u4e00-\u9fffA-Za-z]{1,22} +[\d,.]+ *元（\d\d-\d\d）$/.test(s));
      if(!kept.length||kept.length!==items.length-1)return;
      lines[i]=line.slice(0,line.indexOf("：")+1)+kept.join("、")+"。";
    }
    lines[tail.at(-1)!.line]="| "+fields.join(" | ")+" |";
  }
  // Resolve quotes against the original rows only. A change to a deadline
  // on a displaced or reordered row would need a separate review.
  const quote=missing.length?mailQuote(original,[...messages.values()],table.table,table.selected,col,missing):undefined;
  if(missing.length){
    if(!quote||/引用原文|引文|引语|原话|承诺原句|不改动|不要修改|保留措辞/.test(goal))return;
    for(const line of quote.proof.lines){
      if(lines[line-1]!==original[line-1])return;
      lines[line-1]=quote.revised[line-1];
    }
  }
  const answer=lines.join(x.answer.includes("\r\n")?"\r\n":"\n");
  if(unsupportedCommitments(answer,source).length)return;
  const revised=matchMailTable(source,headers,answer);
  const after=[...chosen.slice(0,start),...delays.map(d=>d.mail),...(insert?[insert.mail]:regular.map(r=>r.mail))].map(m=>m.header);
  if(!revised||revised.selected.join()!==after.join())return;
  return {answer,operation:1,source:digest(source),rule:rules[0]+1,first:tail[0].line+1,
    beforeRows:table.selected,afterRows:after,...(quote?{quote:quote.proof,
      unrankedHash:digest(quote.revised.join(x.answer.includes("\r\n")?"\r\n":"\n"))}:{})};
}
