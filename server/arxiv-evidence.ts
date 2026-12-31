import type {Store} from "./store.js";
import type {Candidate,Finding} from "./verifier.js";
import {digest} from "./quality.js";

// Never send raw tool arguments to the reviewer. Only the terms present
// in the draft can be marked with the operation indices that support them.
type Query={index:number;query:string};
function searches(store:Store,x:Candidate){
  const list=x.receipts.map((r,i)=>({r,index:i+1})).filter(({r})=>r.tool==="arxiv_search"&&r.status==="ok");
  if(!list.length||list.length>80)return;
  const rows:Query[]=[];
  for(const {r,index} of list){
    if(!r.queryDigest)return;
    try{
      const row=store.db.get<{args_json:string}>(
        "SELECT args_json FROM tool_calls WHERE id=? AND name='arxiv_search' AND status='ok'",r.call);
      if(!row)return;
      const q=JSON.parse(row.args_json)?.query;
      if(typeof q!=="string"||q.length>512||digest(q.trim())!==r.queryDigest)return;
      rows.push({index,query:q.trim()});
    }catch{return;}
  }
  return rows;
}

const fold=(s:string)=>s.trim().toLowerCase().replace(/\s+/g," ");
const plain=/^[A-Za-z][A-Za-z0-9 -]{1,54}$/;
const field=/^(?:all|ti|abs):(?:"[A-Za-z][A-Za-z0-9 -]{0,54}"|[A-Za-z][A-Za-z0-9-]{0,54})$/i;
const canonical=(s:string)=>fold(s).replace(/:"([a-z][a-z0-9-]*)"/g,":$1");
function matchPhrase(q:string,term:string){
  // Caller checks the ASCII allowlist, so no arbitrary regular expressions.
  return plain.test(term)&&new RegExp("(^|[^a-z0-9-])"+fold(term)+"(?=$|[^a-z0-9-])").test(fold(q));
}

function declarations(text:string){
  const lines=text.split(/\r?\n/);
  const found:{line:number;raw:string;prefix:string;list:string}[]=[];
  let fence="";
  for(const [i,raw] of lines.entries()){
    const f=/^ {0,3}(\x60{3,}|~{3,})/.exec(raw)?.[1];
    if(f){
      if(!fence)fence=f;
      else if(f.startsWith(fence))fence="";
      continue;
    }
    if(fence||raw.length>600)continue;
    const m=/^([ \t]{0,3}(?:[-*+] |#{1,4} |\d{1,2}[.、)]\s*)?(?:\*\*)?检索(?:关键词|词)(?:\*\*)?[ \t]*[：:](?:\*\*)?[ \t]*)(.+)$/u.exec(raw);
    if(m)found.push({line:i+1,raw,prefix:m[1],list:m[2]});
  }
  return found;
}

export function searchTerms(store:Store,x:Candidate,written:Set<string|undefined>){
  const queries=searches(store,x);
  if(!queries)return;
  const terms=new Set<string>();
  for(const body of [x.answer,...Object.entries(x.documents).filter(([path])=>written.has(path)).map(([,v])=>v)]){
    for(const {list} of declarations(body)){
      for(const part of list.split(/[。；]/,1)[0].split(/[、,，/]/u)){
        const token=part.replace(/[*\x60“”]/gu,"").trim().replace(/等$/u,"").trim();
        const term=token.replace(/^"([^"]+)"$/,"$1");
        const clauses=term.split(/\s+AND\s+/i);
        if(terms.size<32&&(plain.test(term)||clauses.length<=4&&clauses.every(c=>field.test(c))))terms.add(term);
      }
    }
  }
  if(!terms.size)return;
  return [...terms].map(term=>({term,operations:queries.flatMap(({query,index})=>{
    if(/\b(?:ANDNOT|NOT)\b/i.test(query))return [];
    if(plain.test(term))return matchPhrase(query,term)?[index]:[];
    // A field expression must appear in the same search, never assembled
    // from different calls. A match is textual evidence, not search coverage.
    const normalized=canonical(query);
    const expected=canonical(term);
    const start=normalized.indexOf(expected);
    return start>=0&&(!start||/[\s(]/.test(normalized[start-1]))&&
      (!normalized[start+expected.length]||/[\s)]/.test(normalized[start+expected.length]))?[index]:[];
  })}));
}

// For a deterministic edit accept only explicit, positive all: searches
// with optional category/date restrictions. Omit the edit for any syntax
// we cannot fully account for, including negation, wildcards, unfielded
// phrases, mixed providers or terms not already disclosed in the document.
function fieldInventory(queries:Query[]){
  const terms=new Map<string,string>();
  let dates=0,categories=0,count=0;
  for(const {query} of queries){
    if(/^(?:(?:arxiv|id):\s*)?\d{4}\.\d{4,5}(?:v\d+)?$/i.test(query))continue;
    let depth=0,operand=true,hasTerm=false,date=false,category=false;
    let rest=query;
    while(rest){
      const m=/^(\(|\)|(?:AND\b|OR\b|all:(?:"[A-Za-z][A-Za-z0-9 -]{1,54}"|[A-Za-z][A-Za-z0-9-]{1,54})|cat:[a-zA-Z0-9.-]+|submittedDate:\[\d{8}(?:\d{4})?\s+TO\s+\d{8}(?:\d{4})?\])(?=\s|[()]|$))/i.exec(rest);
      if(!m)return;
      const token=m[1];
      rest=rest.slice(token.length).trimStart();
      if(token==="("){if(!operand||++depth>6)return;continue;}
      if(token===")"){if(operand||--depth<0)return;continue;}
      if(/^(?:AND|OR)$/i.test(token)){
        if(operand)return;
        operand=true;continue;
      }
      if(!operand)return;
      operand=false;
      if(/^all:/i.test(token)){
        const term=token.slice(4).replaceAll('"',"");
        terms.set(fold(term),term);
        hasTerm=true;
      }else if(/^cat:/i.test(token))category=true;
      else date=true;
    }
    if(operand||depth||!hasTerm)return;
    if(date)dates++;
    if(category)categories++;
    count++;
  }
  if(terms.size&&terms.size<=16)return {terms,dates,categories,count};
}

export type SearchEdit={target:string;line:number;before:string;after:string;issue:Finding};
export function searchEdits(store:Store,x:Candidate):SearchEdit[]{
  if(!/\barxiv\b/i.test(x.contract.goal)||/原样|逐字|一字不改|示例|不得改|不要改|verbatim/i.test(x.contract.goal)||
    x.receipts.some(r=>r.tool==="arxiv_search"?r.status!=="ok":!["write_file","list_files","read_file"].includes(r.tool)))return [];
  const bound=searches(store,x);
  const fields=bound&&fieldInventory(bound);
  if(!fields)return [];
  const edits:SearchEdit[]=[];
  for(const [path,text] of Object.entries(x.documents)){
    if(!path.endsWith(".md")||!x.contract.outputs.includes(path)||x.contract.inputs.includes(path)||
       !x.receipts.some(r=>r.tool==="write_file"&&r.status==="ok"&&r.path===path)||
       x.receipts.some(r=>r.path===path&&r.tool==="write_file"&&r.writeMode==="append"))continue;
    const found=declarations(text);
    if(found.length!==1)continue;
    const {line,raw,prefix,list}=found[0];
    const context=text.split(/\r?\n/).slice(0,line).join("\n");
    if(/示例|原文如下|转述|假设|模板|引用如下|<!--|^(?: {4}|\t)/m.test(context))continue;
    const m=/^(.+?)[，,]\s*在\s*arXiv\s*全字段检索(?:并(?:叠加|加上)(日期|分类|日期与分类|分类与日期)条件)?[。.]?$/iu.exec(list);
    if(!m)continue;
    const declared=m[1].replace(/等\s*$/,"").split(/[、,，/]/u).map(s=>s.trim().replace(/^\x60([^\x60]+)\x60$/,"$1"));
    if(declared.length<2||declared.length>32||!declared.every(t=>plain.test(t)))continue;
    const absent=declared.filter(t=>!fields.terms.has(fold(t)));
    if(!absent.length||absent.length===declared.length)continue;
    const actual=[...fields.terms.values()];
    if(actual.some(t=>!declared.some(s=>matchPhrase(s,t))))continue;
    let after=prefix+actual.join("、")+"，在 arXiv 全字段检索。";
    if(m[2]){
      if(m[2].includes("日期")&&!fields.dates||m[2].includes("分类")&&!fields.categories)continue;
      for(const [name,n] of [["日期",fields.dates],["分类",fields.categories]] as const)
        if(m[2].includes(name))after+=(n===fields.count?"各次":"部分")+"关键词查询另含"+name+"条件。";
    }
    edits.push({target:path,line,before:raw,after,issue:{code:"ARXIV_SEARCH_DECLARATION",target:path,
      detail:"第 "+line+" 行把未作为独立 all: 检索项的词列为全字段查询："+absent.join("、")+"。实际可核对的全字段词为 "+actual.join("、")+"。区分检索与人工筛选。"}});
  }
  return edits;
}
