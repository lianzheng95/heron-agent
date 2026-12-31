import {digest} from "./quality.js";
import {matchMailTable} from "./review-focus.js";
import type {Candidate} from "./verifier.js";

type Edit={kind:"forecast"|"topics";line:number;headers:number[];excluded?:number[]};
const address=/[a-z0-9_.+-]+@[a-z0-9.-]+/ig;
const warning=/P[01](?!\d)|紧急|曝光|限期|宕机|无法使用|停用|退订|逾期|违约|损失|赔偿|消保|起诉|律师|追偿|维权|法务|监管|投诉|举报|升级|严重|中断|丢失|索赔|仲裁|消协|12315|escalat|lawsuit|complaint/i;

function mailbox(value:string){
  const enclosed=/^[^<>,，@;；]*<([a-z0-9_.+-]+@[a-z0-9.-]+)>$/i.exec(value);
  return enclosed?.[1]??/^[a-z0-9_.+-]+@[a-z0-9.-]+$/i.exec(value)?.[0];
}

// Evidence from a single complete, date-filtered mailbox window. All
// table rows must map back uniquely to a minute, sender and exact subject.
// No raw message, address or model-supplied substitution is inserted.
export function mailTriage(x:Candidate){
  const goal=x.contract.goal;
  if(x.stage!=="reply"||x.pending||x.capacityOmissions?.length||x.plannedMarkdown||x.officeItems||x.contract.outputs.length||
     x.answer.length>72000||/^(?: {4}|\t|\s*<!--)|-->/m.test(x.answer)||!/(?:客服|客户).*邮件|邮件.*(?:客服|客户)/u.test(goal)||
     !/P1|升级/i.test(goal)||!/初筛|筛选|分诊|分拣/.test(goal)||
     /预测|升级前兆|推测|保留原文|原样|逐字|禁止改|不要改|不得改|不要推断|仅引用/.test(goal)||
     !/前兆|先兆|退款跟进|退款追踪/.test(x.answer))return;
  const pages=x.receipts.filter(r=>r.tool==="mail_recent");
  const r=pages[0],source=r?.excerpt,headers=r?.mailWindow;
  if(pages.length!==1||r.status!=="ok"||!source||!headers||r.redacted||r.clipped||r.outputHash!==digest(source)||
     x.receipts.some(o=>o.tool!=="mail_recent"&&o.tool!=="mail_search"))return;
  const rows=source.split(/\r?\n/);
  const markers=rows.flatMap((l,i)=>l.startsWith("- [")?[i+1]:[]);
  if(headers.length!==markers.length||headers.some((h,i)=>h!==markers[i]))return;
  const m=matchMailTable(source,headers,x.answer);
  if(!m||m.names.filter(n=>n.includes("发件人")).length!==1||
     m.names.filter(n=>/^(?:邮件)?主题$/.test(n)).length!==1||
     m.names.filter(n=>/^(?:邮件|发送)?(?:日期|时间)$/.test(n)).length!==1)return;
  const entries:{n:number;from:string;to:string;time:string;subject:string;body:string}[]=[];
  for(const [i,{n,fields:f}] of m.records.entries()){
    const recipient=rows[n]??"";
    const to=recipient.startsWith("收件人：")?mailbox(recipient.slice(4)):undefined;
    const from=f&&mailbox(f[3]);
    if(!f||!to||!from||f[2].includes(" — ")||!rows[n+1]?.trim())return;
    entries.push({n,from,to,time:f[1],subject:f[2],body:rows.slice(n+1,(headers[i+1]??rows.length+1)-1).join("\n")});
  }
  const selected=m.selected.map(n=>entries.find(e=>e.n===n)!);
  if(m.table.some(({cells})=>cells[m.from].match(address)?.length!==1))return;
  const lines=x.answer.split(/(?<=\n)/),edits:Edit[]=[];
  const risk=m.names.flatMap((name,i)=>/^(?:是否(?:涉及)?)?P1\s*(?:\/|或)\s*升级(?:及依据)?$/i.test(name)?[i]:[]);
  if(risk.length===1){
    const column=risk[0];
    for(const [i,{cells,i:line}] of m.table.entries()){
      const text=cells[column],entry=selected[i];
      if(/[「」“”"\x60\[\]<>]/.test(text)||!/^否[：:，,]\s*(?:未见|未提及?|没有|无)(?:明确)?(?:升级|投诉)/.test(text)||
         !/[，,；;](?:属(?:于)?|是|为)(?:升级|投诉)(?:前兆|先兆)[。.]?$/.test(text))continue;
      const related=entries.filter(e=>e.from.toLowerCase()===entry.from.toLowerCase());
      if(related.some(e=>warning.test(e.subject+"\n"+e.body))||
         !/催办|提醒|跟进|尽快|催促/.test(entry.subject+entry.body)||
         !related.some(e=>e.to===entry.to&&e.time<entry.time))continue;
      const parts=lines[line].split("|");
      if(parts[column+1]?.trim()!==text)continue;
      // Keep the negative assessment, the actual follow-up facts and
      // the proposed next step. Only turn the forecast into a precaution.
      parts[column+1]=parts[column+1].replace(/(?:属(?:于)?|是|为)(升级|投诉)(?:前兆|先兆)(?=[。.]?\s*$)/,"建议留意后续是否$1");
      lines[line]=parts.join("|");
      edits.push({kind:"forecast",line:line+1,headers:related.map(e=>e.n)});
    }
  }
  const to=selected[0].to;
  const others=entries.filter(e=>e.to===to&&!m.selected.includes(e.n));
  if(selected.every(e=>e.to===to)&&others.length&&/退款/.test(goal)&&/发票/.test(goal)&&
     !/未列|未入选|跟进情况|首次来信|往来次数/.test(goal)){
    const topics=new Map<string,number>();
    const included:number[]=[],excluded:number[]=[];
    for(const e of others){
      const refund=/退款申请|申请退款/.test(e.subject),invoice=e.subject.includes("发票");
      // An announcement can share the same recipient as a customer request.
      // Unclassified or mixed requests make the count unsafe.
      if(!refund&&!invoice&&/(?:活动|会议|展会|培训)(?:通知|邀请|安排)$/.test(e.subject)&&
         !/退款|账单|开票|发票|故障|异常|失败|无法|求助|问题|咨询|售后|补偿|支付|赔偿/.test(e.subject+e.body)&&
         !warning.test(e.subject+e.body)){
        excluded.push(e.n);continue;
      }
      if(refund===invoice||/^(?:re|fw|fwd|回复|转发)\s*[：:]|跟进|追踪|催办|进度|故障/i.test(e.subject)){
        topics.clear();break;
      }
      included.push(e.n);
      const topic=refund?"退款申请":"发票";
      topics.set(topic,(topics.get(topic)??0)+1);
    }
    if(topics.size&&topics.has("退款申请")){
      const matches=lines.flatMap((l,i)=>{
        if(/^\s*(?:\||>)|[「」“”"\x60\[\]<>]/.test(l))return [];
        const hit=/(?:^|[，,。\s])(?:本)?表列(?:出)?\s*(\d+)\s*封，(?:另有|其余)\s*(\d+)\s*封[^。\n（）]{0,24}未列(?:入)?（(主要(?:为|是)(?:退款跟进|退款追踪)(?:或|和|、)(?:同一问题)?首次来信)）/.exec(l);
        return hit&&Number(hit[1])===selected.length&&Number(hit[2])===included.length?[{i,hit}]:[];
      });
      if(matches.length===1){
        const {i,hit}=matches[0];
        const summary=["退款申请","发票"].filter(t=>topics.has(t)).map(t=>t+" "+topics.get(t)+" 封").join("、");
        lines[i]=lines[i].replace(hit[0],()=>hit[0].replace(hit[3],"按同一收件地址的表外邮件主题统计，涉及"+summary));
        edits.push({kind:"topics",line:i+1,headers:included,excluded});
      }
    }
  }
  if(!edits.length)return;
  return {answer:lines.join(""),operation:x.receipts.indexOf(r)+1,source:r.outputHash,edits};
}
