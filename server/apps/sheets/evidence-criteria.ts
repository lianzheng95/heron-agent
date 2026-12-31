// Exact subset of spreadsheet comparisons for the independent XLSX reader.
// Undefined means no verdict, null is an observed blank on a complete tab.
export type Literal = number|string|null;
const decimal=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const formats=new Map<string,Intl.NumberFormat>();

// An independent formatter for fixed decimal masks. Currency symbols,
// multiple sections, calendars and locale-sensitive masks remain unknown.
export function decimalText(value:Literal|undefined,mask:Literal|undefined){
  if(typeof value!=="number"||!Number.isFinite(value)||Math.abs(value)>1e12||
     typeof mask!=="string"||!/^(?:#,##)?0(?:\.0{1,6})?$/.test(mask))return;
  const digits=mask.split(".")[1]?.length??0;
  let formatter=formats.get(mask);
  if(!formatter){
    formatter=new Intl.NumberFormat("en-US",{useGrouping:mask.includes(","),
      minimumFractionDigits:digits,maximumFractionDigits:digits});
    formats.set(mask,formatter);
  }
  const result=formatter.format(value);
  return /^-0(?:\.0+)?$/.test(result)?result.slice(1):result;
}

export function compareLiteral(a:Literal,b:Literal,op:string):boolean|undefined{
  if(a===null||b===null){
    if(b===""||a==="")return op==="="?true:op==="<>"?false:undefined;
    return;
  }
  if(typeof a!==typeof b){
    // An empty string is distinct from a populated numeric input.
    if(a===""||b==="")return op==="="?false:op==="<>"?true:undefined;
    return;
  }
  const x=typeof a==="string"?a.toLowerCase():a;
  const y=typeof b==="string"?b.toLowerCase():b;
  if(typeof x==="string"&&!["=","<>"].includes(op)&&!/^[0-9-]+$/.test(x+String(y)))return;
  return op==="="?x===y:op==="<>"?x!==y:op===">"?x>y:op==="<"?x<y:
    op===">="?x>=y:op==="<="?x<=y:undefined;
}

// Only literal text, numeric comparisons, and a single literal with
// optional leading/trailing * are supported. Never treat criteria as regex.
export function filterFor(raw:Literal):((value:Literal)=>boolean|undefined)|undefined{
  if(raw===null)return;
  if(typeof raw==="number")return v=>typeof v==="number"?v===raw:undefined;
  if(!raw)return v=>v===null||v==="";
  if(raw.trim()!==raw||/[?~\r\n]/.test(raw))return;
  const prefix=/^(?:<>|>=|<=|=|<|>)/.exec(raw)?.[0]??"";
  const op=prefix||"=",needle=raw.slice(prefix.length);
  if(!needle||needle.trim()!==needle||/^[=<>]|^[+-]?\d+(?:\.\d+)?%$/.test(needle))return;
  if(decimal.test(needle)){
    const value=Number(needle);
    if(!Number.isFinite(value))return;
    return v=>typeof v==="number"?compareLiteral(v,value,op):undefined;
  }
  if(op!=="="&&op!=="<>")return;
  const leading=needle.startsWith("*"),trailing=needle.endsWith("*");
  const core=needle.slice(leading?1:0,trailing?-1:undefined).toLowerCase();
  if(!core||core.includes("*"))return;
  return v=>{
    if(v===null)return op==="<>";
    if(typeof v!=="string")return;
    const text=v.toLowerCase();
    const matches=leading?(trailing?text.includes(core):text.endsWith(core)):
      trailing?text.startsWith(core):text===core;
    return op==="="?matches:!matches;
  };
}

// ISO calendar days only. Reject rollover dates and ambiguous locale text.
// Use the post-February-1900 epoch used in Heron's generated workbooks.
export function isoDay(value:Literal|undefined){
  if(typeof value!=="string"||!/^\d{4}-\d\d-\d\d$/.test(value)||value<"1900-03-01")return;
  const ms=Date.parse(value+"T00:00:00.000Z");
  if(Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value)
    return (ms-Date.UTC(1899,11,30))/86400000;
}
