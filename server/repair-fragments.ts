import {digest} from "./quality.js";
import type {Candidate} from "./verifier.js";

// This is an alternative encoding of one already permitted replacement.
// The model cannot name a destination, select a version or add a file.
export type FragmentScope={path:string;text:string};
export function fragmentScope(x:Candidate,allowed:string[]):FragmentScope|undefined{
  const path=allowed[0];
  if(allowed.length!==1||x.stage!=="reply"||x.contract.outputs.length!==1||
    path!==x.contract.outputs[0]||!/\.(?:md|txt)$/i.test(path)||x.appendText||x.plannedMarkdown||
    x.officeItems?.length||x.capacityOmissions?.length||!Object.hasOwn(x.documents,path))return;
  const text=x.documents[path];
  const writes=x.receipts.filter(r=>r.tool==="write_file"&&r.path===path);
  const previous=x.pending?.length?x.pending[0].previous:text;
  if(x.pending?.length&&(x.pending.length!==1||x.pending[0].path!==path))return;
  if(!writes[0]?.created||writes.some(w=>w.status!=="ok"||w.writeMode!=="overwrite"||
    w.staged||!w.complete||w.redacted)||writes.at(-1)?.hash!==digest(previous))return;
  if(text.length<1500||text.length>36000||/\[redacted\]|已隐藏密钥|\0|\r(?!\n)/i.test(text))return;
  return {path,text};
}

export const fragmentRule='局部修改优先返回 {"answer":"完整答复","replacements":[{"old":"当前 documents 中唯一的原文片段","new":"新文"}]}。按原文顺序，逐字匹配，old 至少4字符，最多16处，不重叠，不同时返回 files。大幅改写或无法唯一定位时用全文格式。';

function valid(s:unknown):s is string{
  return typeof s==="string"&&!/[\0\uD800-\uDFFF]/u.test(s);
}

export function expandFragments(source:string,patch:{answer?:unknown;replacements?:unknown},scope:FragmentScope|undefined,allowed:string[]){
  const error="局部修订无法在本次授权的当前稿中唯一定位";
  const pairs=patch.replacements;
  // JSON.parse keeps only the last duplicate key. Check the number of
  // member separators outside string literals as well as the decoded shape.
  if(!scope||allowed.length!==1||allowed[0]!==scope.path||!Array.isArray(pairs)||!pairs.length||pairs.length>16||
    !valid(patch.answer)||!patch.answer.trim()||Object.keys(patch).length!==2||source.length>150000||
    source.replace(/"(?:[^"\\]|\\.)*"/g,"").split(":").length!==3+2*pairs.length)throw Error(error);
  const {path,text}=scope;
  let out="",cursor=0;
  const spans=[];
  for(const pair of pairs){
    if(!pair||!valid(pair.old)||!valid(pair.new)||Object.keys(pair).length!==2||
      pair.old.length<4||!pair.old.trim()||pair.old===pair.new)throw Error(error);
    const at=text.indexOf(pair.old);
    if(at<cursor||at!==text.lastIndexOf(pair.old))throw Error(error);
    out+=text.slice(cursor,at)+pair.new;
    cursor=at+pair.old.length;
    spans.push({start:at,end:cursor,replacement:digest(pair.new)});
  }
  out+=text.slice(cursor);
  if(out===text||!out.trim()||out.length>36000||/\r(?!\n)/.test(out))throw Error(error);
  return {answer:patch.answer,files:[{path,text:out}],normalized:undefined,
    fragments:{path,before:digest(text),after:digest(out),spans}};
}
