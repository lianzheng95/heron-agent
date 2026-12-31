import type {Receipt} from "./quality.js";

// These limits apply before the evidence store or reviewer crops an excerpt.
// None of them (including an empty set) proves coverage of the original site.
export type PageLimit="text"|"links"|"response";
export const textCut="（网页文本已截断）";
export const linkCut="（链接列表已截断）";
export const linkHeading="可见正文链接（已筛选，未访问）";
export const pageRule="pageLimits 标明截断位置（text 正文，links 链接，response 响应体）。只能核实已展示的内容。";

// Older receipts lack structured flags. Only recognize the gateway's own
// line positions. Never turn a phrase from the page into positive evidence.
export function pageLimits(r:Receipt):PageLimit[]|undefined{
  if(r.status!=="ok"||(r.tool!=="web_fetch"&&r.tool!=="webpage_snapshot"))return;
  if(r.pageLimits)return r.pageLimits.length?r.pageLimits:undefined;
  const source=r.excerpt;
  if(!source)return;
  const limits:PageLimit[]=[];
  if(r.tool==="web_fetch"){
    const header=source.match(/^URL: https?:\/\/\S+\n\n/);
    if(!header)return;
    const content=source.slice(header[0].length);
    const pos=content.indexOf("\n"+linkHeading+"\n");
    const plain=pos<0?content:content.slice(0,pos);
    if(plain.length===8001+textCut.length&&plain.endsWith("\n"+textCut))limits.push("text");
    if(pos>=0&&content.endsWith("\n"+linkCut))limits.push("links");
  }else{
    const rows=source.split(/\r?\n/,14);
    if(!rows[0].startsWith("网页快照：")||!/^- URL：https?:\/\/\S+$/.test(rows[1]))return;
    const idx=rows.findIndex(s=>s.startsWith("- Dedupe ID："));
    if(idx<3||idx>6)return;
    for(const line of rows.slice(idx+1,idx+5)){
      if(!line)continue;
      if(line.startsWith("- Last-Modified：")||line.startsWith("- ETag："))continue;
      if(line==="- 注意：响应体超过 512 KB，已截断处理。")limits.push("response");
      else if(line==="- 仅展示提取文本的前 2000 字，不能据此断言整页没有某项内容。"){
        limits.push("text");break;
      }else break;
    }
  }
  return limits.length?limits:undefined;
}

// Preserve the receipt digest and raw excerpt. Only projections sent to a
// reviewer or repairer combine source-side and storage-side clipping.
export function reviewReceipt(r:Receipt):Receipt{
  const limits=pageLimits(r);
  return limits?{...r,pageLimits:limits,clipped:true}:r;
}
