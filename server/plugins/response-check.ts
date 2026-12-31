import {asRecord,PluginHttpError,str} from "./http-kit.js";

// Validate before applying a local query, date filter, or ACL. An explicit
// empty list is valid. A missing list must never look like "no new items"
// to a monitor. Do not echo the upstream body (it can contain user data).
type Row=Record<string,unknown>;
export function responseRows(raw:unknown, label:string, keys:string[],
    accepts:(row:Row)=>unknown, bare=true):unknown[]{
  const envelope=asRecord(raw);
  const rows=bare&&Array.isArray(raw)?raw:keys.map(k=>envelope?.[k]).find(Array.isArray);
  if(!Array.isArray(rows)||envelope?.ok===false||envelope?.success===false||envelope?.error||
     envelope?.object==="error"||rows.some(v=>!asRecord(v)||!accepts(v))){
    throw new PluginHttpError(label+"返回的列表不完整或格式异常，无法确认结果，请核对连接及访问权限。");
  }
  return rows;
}

export function recordId(v:unknown){
  return !!str(v)||(typeof v==="number"&&Number.isSafeInteger(v));
}

// Missing, boolean, blank or array-valued codes cannot confirm a write.
// Numeric strings are accepted for services which encode the code as text.
export function responseCode(raw:unknown,label:string){
  if(typeof raw==="number"&&Number.isSafeInteger(raw))return raw;
  if(typeof raw==="string"&&/^-?(?:0|[1-9]\d*)$/.test(raw)&&Number.isSafeInteger(Number(raw)))return Number(raw);
  throw new PluginHttpError(label+"回执缺少有效状态码，结果未确认，请先核对原服务记录。");
}
