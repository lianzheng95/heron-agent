import {digest,type Contract,type Receipt} from "./quality.js";
import {translationEndFinding,translationFrame} from "./review-focus.js";
import {linkHeading,textCut} from "./page-limits.js";

// Point the writer back to the source, never quote untrusted text in a
// generated instruction or treat a suspected omission as a verdict.
function lead(goal:string,source:string,rows:string[],start:number){
  if(!/完整翻译|全文翻译|完整译成/.test(goal)||/省略|不译|不翻译|不必翻译|无需翻译|跳过|不含|排除|仅翻译|只翻译|摘要即可/.test(goal))return;
  const titles=[...goal.matchAll(/《([^《》\n]{8,180})》/g)];
  if(titles.length!==1)return;
  const line=rows.findIndex((s,i)=>i>start&&s.trim());
  const author=/^(?:>\s*)?(?:\*\*)?作者(?:\*\*)?[：:]\s*([A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+){1,4})(?:[，,（(]|$)/.exec(rows[line]??"")?.[1];
  if(!author)return;
  const byline=source.indexOf(author);
  if(byline<0||source.lastIndexOf(author)!==byline)return;
  const title=titles[0][1],pos=source.lastIndexOf(title,byline);
  if(pos<0)return;
  const block=source.slice(pos+title.length,byline);
  if(block.length>1500||!/(?:^|\s)[A-Z][a-z]+(?:[ ,]+[A-Za-z'-]+){7,}[.?!](?=\s|$)/.test(block))return;
  return "译文直接从第"+(line+1)+"行署名开始，核对原文标题与署名间的导语";
}

// This is advice on a completed write, bound to both recorded hashes.
// A clipped page can support an exact match but cannot prove absence.
export function translationAdvice(contract:Pick<Contract,"goal"|"inputs"|"outputs">,receipts:Receipt[],path:string,text:string){
  const {goal,inputs,outputs}=contract;
  if(inputs.length||outputs.length!==1||outputs[0]!==path||!goal.includes("简体中文")||
     !goal.includes("术语表")||!text||text.length>36000||/<!--|-->|<\/?(?:pre|code|details)\b/i.test(text))return;
  const source=receipts[0],write=receipts.at(-1);
  if(!source||source.tool!=="web_fetch"||!source.excerpt||source.clipped!==false||source.redacted||
    digest(source.excerpt)!==source.outputHash||receipts.some(r=>r.status!=="ok"||r.staged||
      !["read_file","write_file","web_fetch"].includes(r.tool)||r.path&&r.path!==path)||
    write?.tool!=="write_file"||write.path!==path||!write.complete||write.writeMode!=="overwrite"||write.hash!==digest(text))return;
  const urls=goal.match(/https?:\/\/[^\s，。；、）)》]+/g);
  if(urls?.length!==1||!source.excerpt.startsWith("URL: "+urls[0]+"\n\n"))return;
  const page=source.excerpt.split("\n"+linkHeading+"\n")[0].split("\n"+textCut)[0].split("\n\n").slice(1).join("\n\n").replace(/\s+/g," ");
  const candidate={stage:"reply" as const,contract,receipts,documents:{[path]:text},answer:""};
  const frame=translationFrame(candidate);
  if(!page||!frame)return;
  const {rows,body,glossary}=frame;
  const notes=[lead(goal,page,rows,body[0])];
  const missing:number[]=[];
  for(let i=glossary[0]+1;i<body[0]&&missing.length<3;i++){
    const cells=/^\|([^|]+)\|([^|]+)\|([^|]+)\|\s*$/.exec(rows[i]);
    if(!cells||/比如|例如|举例|示例|反例|而非|不要|不应|不能|假设|译作|译为/.test(cells[3]))continue;
    const pairs=[...cells[3].matchAll(/"([a-zA-Z]+(?: [a-zA-Z]+){1,8})"\s*指/g)];
    if(pairs.some(m=>!page.toLowerCase().includes(m[1].toLowerCase())))missing.push(i+1);
  }
  if(missing.length)notes.push("术语表第"+missing.join("、")+"行英文引语未在已读正文匹配，请核对");
  if(translationEndFinding(candidate))notes.push("歧义点后多出说明节，必要限制可在答复中说明");
  return notes.filter(Boolean).join("；")||undefined;
}
