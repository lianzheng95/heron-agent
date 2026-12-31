import {digest} from "./quality.js";
import type {Candidate} from "./verifier.js";
import {currencyName,fxComparison} from "./plugins/quote-request.js";
import {quoteCents,quoteDisplay} from "./plugins/quote-numbers.js";

type Quote=NonNullable<ReturnType<typeof fxComparison>>;
type Observation=Quote["observations"][number];
type Edit={line:number;kind:"rounding"|"inverse_basis"|"inverse_amount"|"separate_quotes"|"equivalence"};
const plain=(s:string)=>s.replaceAll("−","-").replace(/[\x60*]/g,"").trim();
const cells=(s:string)=>/^\|[^|\n].*\|$/.test(s)?s.slice(1,-1).split("|").map(plain):[];
const grouped=/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const number=(s:string)=>s.replaceAll(",","");
const hasAmount=(s:string,value:string)=>number(plain(s)).match(/\d+(?:\.\d+)?/g)?.includes(value)===true;
const money=(s:string)=>s.replace(/\B(?=(?:\d{3})+\.)/g,",");
const fromCents=(n:bigint)=>String(n/100n)+"."+String(n%100n).padStart(2,"0");

// Match by all signed movements, not just one number in the answer. Leave
// alternative conventions (including adding rounded instalments) to review.
function checkRows(rows:string[][],q:Quote,o:Observation){
  const seen=new Set<number>(),gaps:bigint[]=[];
  for(const [shift,rate,total,delta,pct] of rows){
    if(!/^\d{1,12}(?:\.\d{1,12})?$/.test(rate)||Number(rate)<=0||!grouped.test(total))return;
    const precision=rate.split(".")[1]?.length??0;
    if(/^(?:当前|基准|参考汇率|0(?:\.0+)?%?(?:（当前）)?)$/.test(shift)){
      if(seen.has(0)||Number(rate)!==o.rate||number(total)!==fromCents(quoteCents(q.amount,o.rate))||
        !/^(?:—|0\.00)$/.test(delta)||!/^(?:—|0(?:\.0+)?%)$/.test(pct))return;
      seen.add(0);
      continue;
    }
    if(!/^[+-]\d{1,2}(?:\.\d{1,4})?%$/.test(shift)||!/^[+-]\d{1,2}(?:\.\d{1,4})?%$/.test(pct))return;
    const move=Number(shift.slice(0,-1)),change=o.changes.find(c=>c.percent===Math.abs(move));
    if(!change||seen.has(move)||move!==Number(pct.slice(0,-1))||
       quoteDisplay(o.rate,move,precision).rate!==rate||delta[0]!==shift[0]||!grouped.test(delta.slice(1)))return;
    const expected=move>0?change.directUp:change.directDown;
    if(number(total)!==expected.total||number(delta.slice(1))!==("increase" in expected?expected.increase:expected.decrease))return;
    seen.add(move);
    const gap=quoteCents(q.amount,Number(rate))-BigInt(expected.total.replace(".",""));
    gaps.push(gap<0n?-gap:gap);
  }
  if(gaps.length!==o.changes.length*2)return;
  const min=gaps.reduce((a,b)=>a<b?a:b),max=gaps.reduce((a,b)=>a>b?a:b);
  return {min,max};
}

function checkedTable(lines:string[],q:Quote){
  const pair=q.base+"/"+q.target;
  const headers=lines.flatMap((line,i)=>{
    const h=cells(line);
    if(h.length!==5||!["汇率变动","汇率变化",pair+"变动",pair+"变化"].includes(h[0].replaceAll(" ",""))||
      h[1]!==pair||!/^(?:变动幅度|变化幅度|变动率)$/.test(h[4]))return [];
    const target=currencyName(q.target);
    const units=["","（"+q.target+"）",...(q.target==="CNY"?["（元）"]:[])];
    if(!target||!units.some(u=>[target+"总额",q.target+"总额"].some(prefix=>h[2]===prefix+u))||
      !units.some(u=>["较当前变动额","较参考汇率变动额","较基准变动额","变动额","变化额"].some(title=>h[3]===title+u)))return [];
    return [i];
  });
  if(headers.length!==1)return;
  const start=headers[0],seps=cells(lines[start+1]??"");
  if(seps.length!==5||seps.some(x=>!/^:?-{3,}:?$/.test(x)))return;
  const rows:string[][]=[];
  let end=start+2;
  while(lines[end]?.startsWith("|")){
    const row=cells(lines[end++]);
    if(row.length!==5)return;
    rows.push(row);
  }
  const matched=q.observations.flatMap(o=>{
    const gaps=checkRows(rows,q,o);
    return gaps?[{o,gaps,end}]:[];
  });
  if(matched.length===1)return matched[0];
}

// This only edits explanations of an already verified table. Never rewrite
// the table, change the choice of date, or replace a valid inverse scenario.
export function fxTable(x:Candidate){
  const goal=x.contract.goal;
  if(x.stage!=="reply"||x.pending||x.officeItems||x.plannedMarkdown||x.capacityOmissions?.length||
     x.contract.outputs.length||x.contract.inputs.length||Object.keys(x.documents).length||
     x.answer.length>36000||x.answer.split("\n").some(l=>l.length>2048)||(/\r/.test(x.answer)&&/(?:[^\r]\n|\r(?!\n))/.test(x.answer))||!x.receipts.length||x.receipts.length>3||
     /反例|原文如下|引文|逐字引用|以下为引用|仅作示例|错误示范/.test(x.answer)||
     /原样|保留原文|不得改|不要改|逐字|仅列|只列|只要表|倒数|反向|对冲|点差|手续费|银行价|税费|不含解释|不要解释/.test(goal)||
     /~~~|\x60\x60\x60|<!--|-->|^\s*> *\||^ {4}|^\t/m.test(x.answer))return;
  if(x.receipts.some(r=>r.tool!=="fx_rates"||r.status!=="ok"||r.clipped||r.redacted||!r.excerpt||
     r.excerpt.split("\n").length!==2||digest(r.excerpt)!==r.outputHash))return;
  const q=fxComparison(goal,x.receipts);
  if(!q||q.observations.length!==x.receipts.length)return;
  const pair=q.base+"/"+q.target,base=currencyName(q.base),target=currencyName(q.target);
  if(!base||!target)return;
  const lines=x.answer.split(/\r?\n/);
  const table=checkedTable(lines,q);
  if(!table)return;
  const {o,gaps,end}=table;
  const r=x.receipts[o.operation-1];
  if((r.parameters?.base&&r.parameters.base!==q.base)||(r.parameters?.symbols&&r.parameters.symbols!==q.target))return;
  if(!r.excerpt?.endsWith("（汇率 "+o.rate+"）")||!r.observedAt||!Number.isFinite(Date.parse(r.observedAt)))return;
  const dates=goal.match(/\d{4}-\d{2}-\d{2}/g)??[];
  if(dates.length>1||q.observations.length>1&&(dates.length!==1||dates[0]!==o.referenceDate||o.requestedDate!==dates[0]))return;
  const unit=q.target==="CNY"?"元":q.target;
  const edits:Edit[]=[];
  const replace=(i:number,line:string,kind:Edit["kind"])=>{
    if(line!==lines[i]){lines[i]=line;edits.push({line:i+1,kind});}
  };
  // A cents claim about multiplying back the displayed prices is provably
  // wrong only when every non-zero scenario differs by at least one unit.
  if(gaps.min>=100n&&q.target==="CNY"){
    const range=fromCents(gaps.min)+" 元至 "+fromCents(gaps.max)+" 元";
    for(let i=end;i<lines.length;i++){
      const line=lines[i];
      if(/^\s*[>|]/.test(line)||!/表(?:内|中|格)|展示汇率/.test(line)||!/反乘|手算|乘以|回算|重算/.test(line)||
        /并非|并无|不只|不止|不一定|举例|原文|未必|不是|不能|可能不|比如|例如|不应|错误|误称|[？?]|引用|不会|无需/.test(line))continue;
      const updated=line.replace(/(?:^|(?<=[。，；]))(?:因此)?(?:个别行的金额和)?(?:按|用)(?:表内|表中|表格中)(?:展示的?|显示的?)?汇率(?:手算|回算|重算|反乘)(?:的结果)?(?:可能|会)(?:得到|有|产生)?(?:差\s*0\.01(?:\s*元)?|几分钱的?差异)。?$/,
        "按表内展示汇率回算，各非零情景与表列总额的绝对差为 "+range+"。");
      replace(i,updated,"rounding");
    }
  }
  const gains=[...goal.matchAll(/([\u4e00-\u9fff]{2,3}|[A-Z]{3})升值\s*(\d+(?:\.\d+)?)\s*[%％]/gu)];
  const change=gains.length===1&&(gains[0][1].endsWith(target)||gains[0][1]===q.target)
    ?o.changes.find(row=>row.percent===Number(gains[0][2])):undefined;
  if(change){
    const p=change.percent,inv=change.reciprocalUp,down=change.directDown;
    const {divisor,inverseChange}=quoteDisplay(o.rate,p,6);
    const inversePair=q.target+"/"+q.base;
    const step=p+"%";
    const prose=lines.filter(l=>!/^\s*[|>]/.test(l)).join("\n");
    const direct=hasAmount(prose,down.decrease);
    const inverse=hasAmount(prose,inv.decrease)&&hasAmount(prose,inv.total);
    const division=(s:string)=>[...plain(s).matchAll(/(?<![\d.])(\d{1,15}(?:\.\d{1,15})?)\s*[÷/]\s*(\d+(?:\.\d+)?)(?![\d.])/g)]
      .filter(m=>Number(m[1])===o.rate&&Number(m[2])===Number(divisor)).length===1;
    if(inv.decrease!==down.decrease&&direct){
      for(let i=end;i<lines.length;i++){
        const line=lines[i];
        if(/^\s*[>|]|否定|错误|误称|举例|示例|[？?]/.test(line)||!division(line)||!line.includes(pair)||/不能|不应|并非|不是|不等于|不代表|不宜|不可以|请勿|不理解为/.test(line))continue;
        // The division belongs to appreciation of the inverse quote.
        const wrong=line.match(/(?:理解为|定义为|指)\s*(?:每|1)\s*([\u4e00-\u9fff]{2,3}?|[A-Z]{3})\s*(?:能|可)?兑换的\s*([\u4e00-\u9fff]{2,3}?|[A-Z]{3})\s*(?:金额)?(?:下降|下跌|减少)\s*(\d+(?:\.\d+)?)%/u);
        if(wrong&&[base,q.base].includes(wrong[1])&&[target,q.target].includes(wrong[2])&&Number(wrong[3])===p&&
           hasAmount(line,inv.total)&&hasAmount(line,inv.decrease)){
          replace(i,line.replace(wrong[0],"理解为 "+inversePair+" 上涨 "+step),"inverse_basis");
          const label="（即"+target+"升值 "+step+"）";
          for(let k=0;k<end;k++){
            if(!/^\s*[|>]|不应|并非|错误/.test(lines[k])&&lines[k].includes("汇率下跌 "+step+label)&&hasAmount(lines[k],down.decrease))
              replace(k,lines[k].replace(label,"（按表中 "+pair+" 的变动计算）"),"equivalence");
          }
        }
        if(wrong)continue;
        const quoted=line.match(/[÷/]\s*[\d.]+\s*[=≈]\s*(\d+\.(\d{2,8}))，(?:收入)?减少(?:额)?约\s*([\d,]+(?:\.\d+)?)\s*元（(\d+(?:\.\d+)?)%）/);
        if(q.target==="CNY"&&quoted&&[target+"对"+base+"价值升 "+step,target+"对"+base+"升值 "+step,inversePair+" 上涨 "+step].some(v=>line.includes(v))&&
           Number(quoted[0].slice(1).split(/[=≈]/)[0])===Number(divisor)&&quoted[1]===quoteDisplay(o.rate,p,quoted[2].length).inverseRate&&
           grouped.test(quoted[3])&&Math.abs(Number(number(quoted[3]))-Number(inv.decrease))>1&&
           Math.abs(Number(quoted[4])-Number(inverseChange))>0.01){
          replace(i,line.replace(quoted[0],"÷ "+divisor+" ≈ "+quoted[1]+"，按 "+inversePair+" 上涨 "+step+
            " 计算，总额约 "+money(inv.total)+" 元，减少 "+money(inv.decrease)+" 元（"+inverseChange+"%）"),"inverse_amount");
        }
      }
    }
    if(inverse&&!direct&&division(prose)&&prose.includes(inverseChange+"%")&&!/若不|错误示范|不应使用|不能用|并非如此|误读|错误公式|反例/.test(prose)){
      const headings=lines.flatMap((line,i)=>i>=end&&/^#{1,4}\s/.test(line)&&line.includes(target+"升值 "+step)?[i]:[]);
      if(headings.length===1){
        const first=lines.findIndex((l,i)=>i>headings[0]&&!!l.trim());
        if(first>0&&!/^[#|>\s-]/.test(lines[first])&&lines[first].includes(target)&&lines[first].includes("升值")){
          const note="按敏感性表，"+pair+" 下调 "+step+" 时，总额为 "+money(down.total)+" "+unit+
            "，减少 "+money(down.decrease)+" "+unit+"（"+step+"）。下文另算 "+inversePair+" 上涨 "+step+" 的情景。";
          replace(first,note+" "+lines[first],"separate_quotes");
        }
      }
    }
  }
  if(edits.length)return {answer:lines.join(x.answer.includes("\r\n")?"\r\n":"\n"),source:r.outputHash,operation:o.operation,edits};
}
