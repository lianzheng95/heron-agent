// Restore literal wording only for a single, directly attributed service
// reply in a complete local mail window. No free-form text is copied.
type Email={header:number;time:string;subject:string;address:string;body:string;to:string};
type Row={i:number;cells:string[]};
type Fields={sender:number;risk:number;next:number;request:number;type:number};

const explicit=/客服 (\d\d-\d\d) (?:已)?回复“(已申请(?:全额)?退款，(?:保证|承诺) *[1-9]\d? *个工作日内到账)”/;
const mailbox=(s:string)=>/^收件人：([^<>@,，;；]*)<([a-z0-9_.+-]+@[a-z0-9.-]+)>$/i.exec(s);
const recipient=(s:string)=>mailbox(s)?.[2]??s.replace(/^收件人：/,"");
export function unsupportedCommitments(answer:string,source:string){
  return [...answer.matchAll(/[“「"]([^”」"\r\n]{1,300})[”」"]/g)]
    .map(m=>m[1]).filter(q=>/保证|承诺|到账|截止|工作日|退款期限/.test(q)&&!source.includes(q));
}

export function mailQuote(lines:string[],messages:Email[],table:Row[],selected:number[],fields:Fields,unmatched:string[]){
  const anchors=table.filter(r=>explicit.test(r.cells[fields.risk]));
  if(anchors.length!==1||unmatched.length>6)return;
  const row=anchors[0],risk=row.cells[fields.risk],next=row.cells[fields.next];
  const [,date,summary]=explicit.exec(risk)!;
  const request=messages.find(m=>m.header===selected[table.indexOf(row)]);
  if(!request||row.cells[fields.type]!=="退款"||!/退款/.test(request.subject)||!mailbox(request.to)?.[1].includes("客服")||
    /[\x60<>|\\“”]/.test(request.subject)||!/申请退款|申请全额退款/.test(request.body)||
    !/(?:^|[；，：])(?:但)?客服 \d\d-\d\d (?:已)?回复“/.test(risk)||
    /否认|并非|未曾|假设|虚构|示例|改写|不应|不实|撤回|作废|假如|更正|争议|伪造|错引/.test(risk+next))return;
  const service=mailbox(request.to)?.[2];
  if(!service||service===request.address)return;
  const from=request.address;
  // Ambiguous replies, retractions or another ticket on the same route
  // defeat attribution. Do not infer the sender from a company name.
  const thread=messages.filter(m=>{
    const src=m.address.toLowerCase(),dst=recipient(m.to).toLowerCase();
    return src===service.toLowerCase()&&dst===from.toLowerCase()||
      src===from.toLowerCase()&&dst===service.toLowerCase();
  });
  const reply=thread.find(m=>m.address===service);
  const customer=reply&&mailbox(reply.to)?.[1].trim();
  if(thread.length!==2||!reply||!customer||recipient(reply.to)!==from||!/^[\u4e00-\u9fffA-Za-z]{2,24}$/.test(customer)||
    !row.cells[fields.sender].startsWith(customer+" ")||!row.cells[fields.sender].includes("<"+from+">")||
    reply.time<=request.time||reply.time.slice(0,4)!==request.time.slice(0,4)||reply.time.slice(5,10)!==date||
    reply.subject.replace(/^(?:回复[：:]|Re:)\s*/i,"")!==request.subject||reply.subject===request.subject)return;
  const prefix="您好，关于"+request.subject+"，";
  const content=reply.body.startsWith(prefix)?reply.body.slice(prefix.length):reply.body;
  const body=/^((?:我|我们)已为(?:您|贵司)申请(?:全额)?退款，((?:保证|承诺) *[1-9]\d? *个工作日内到账)(?:，请放心)?。)(?:\n—— 客服 [\u4e00-\u9fff]{2,6})?$/.exec(content);
  if(!body||body[1].replace(/^(?:我|我们)已为(?:您|贵司)/,"已").replace(/(?:，请放心)?。$/,"")!==summary)return;
  const short=body[2].replace(/ *\d+ *个工作日内/,"");
  const full="“"+summary+"”",brief="“"+short+"”";
  if(!unmatched.includes(summary)||unmatched.some(q=>q!==short&&q!==summary))return;
  const amounts=request.body.match(/[0-9][\d,]*(?:\.\d+)? *元/g);
  const claimed=row.cells[fields.request].match(/[0-9][\d,]*(?:\.\d+)? *元/g);
  if(amounts?.length!==1||claimed?.length!==1||claimed[0]!==amounts[0])return;
  const value=amounts[0];
  const updates=new Map<number,string>();
  for(const [i,s] of lines.entries()){
    if(!s.includes(full)&&!s.includes(brief))continue;
    if(i===row.i){
      if(s.split(full).length!==2||s.split(brief).length>2||
        s.includes(brief)&&!next.includes("复核"+brief+"的承诺"))return;
    }else{
      const amountRef=customer+"："+value+"（"+request.time.slice(0,10)+" 邮件）；";
      const mention=s==="- "+amountRef+"客服 "+date+" 回复"+full+"。";
      const query=s.replace(/^\d+[.、] /,"");
      const start=customer+" "+value+"退款是否",end="；客服 "+date+" 的"+brief;
      const [questionText,approval,...rest]=query.split(end);
      const question=!rest.length&&questionText.startsWith(start)&&
        /^已(?:于 \d\d-\d\d 前)?到账$/.test(questionText.slice(start.length))&&
        /^(?:表述|承诺)是否(?:已经|经过|获得)?审批[。？]$/.test(approval??"");
      if(!mention&&!question)return;
    }
    updates.set(i,s.replace(full,"“"+body[1]+"”").replace(brief,"“"+body[2]+"”"));
  }
  const revised=lines.map((s,i)=>updates.get(i)??s);
  return {revised,proof:{request:request.header,reply:reply.header,lines:[...updates.keys()].map(i=>i+1)}};
}
