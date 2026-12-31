import {digest} from "./quality.js";
import type {Candidate} from "./verifier.js";

// Only expand a bare section marker inside an uninterrupted list that
// already names this note. A matching number is not evidence of the claim.
const part="[1-9]\\d{0,3}(?:\\.\\d{1,4}){1,3}";
const section=new RegExp("^## ("+part+")[ \\t]+\\S","u");
const citation=new RegExp("([〔（])(?:([\\p{L}\\p{N}-]+(?:\\.md)?) )?§("+part+")([〕）])$","u");
const pathPattern=/^(?:[\p{L}\p{N}-]+\/)*([\p{L}\p{N}-]{2,72})\.md$/u;

export function noteCitations(x:Candidate){
  const {goal,inputs,outputs}=x.contract;
  const request=goal.replace(/“[^”]*”|「[^」]*」|"[^"\n]*"|^[ \t]*>[^\n]*/gm," ");
  if(x.stage!=="reply"||inputs.length||outputs.length||x.pending||x.plannedMarkdown||
    x.officeItems?.length||x.pastedMaterial!==undefined||x.actions?.length||Object.keys(x.documents).length||
    x.answer.length>36000||!/[〔（]§/.test(x.answer)||/[\x60~]{3}|<!--|[\u202a-\u202e\u2066-\u2069]/u.test(x.answer)||
    !/知识库|Obsidian/i.test(request)||!/(?:^|[，。；：\n、 ]|请)(?:每条|逐条)(?:结论|要点|规则|事项)?(?:后)?(?:标注|附上?|注明|列出)(?:来源)?文件名(?:与|和|及|[、+])(?:小节|条款|章节)/.test(request)||
    /同上|简写|省略|只标|只写|不得改|原样|照抄|模板|示例|原文如下|固定格式|[\x60~]{3}|(?:不必|无需|不要|不得|禁止|不用|请勿|不要求)[^。；\n]{0,24}(?:每条|逐条)|(?:每条|每项|每行)[^。；\n]{0,20}\d+\s*字/.test(goal))return;
  let vault:string|undefined;
  const owners=new Map<string,{name:string;op:number;heading:number}>();
  const names=new Set<string>();
  for(const [i,r] of x.receipts.entries()){
    if(!["notes_read","notes_recent","notes_search"].includes(r.tool)||r.status!=="ok")return;
    if(r.tool!=="notes_read")continue;
    if(!r.excerpt||r.complete===false||r.redacted||r.clipped||digest(r.excerpt)!==r.outputHash||
      /内容已截断|原文较大已截断|[\x60~]{3}|<!--|[\x00\u202a-\u202e\u2066-\u2069]/u.test(r.excerpt))return;
    const [source,file,blank,...lines]=r.excerpt.split(/\r?\n/);
    if(!/^知识库：\S/.test(source)||vault&&source!==vault||!file?.startsWith("文件: ")||blank!=="")return;
    vault=source;
    const path=file.slice(4).split(" · ")[0],name=pathPattern.exec(path)?.[1];
    if(!name||names.has(name)||r.path!==undefined&&path!==r.path)return;
    names.add(name);
    for(const [j,line] of lines.entries()){
      const n=section.exec(line)?.[1];
      if(!n){
        if(/^ *#{1,6}\s+\d/.test(line))return;
        continue;
      }
      if(owners.has(n))return;
      owners.set(n,{name,op:i+1,heading:j+4});
    }
  }
  const edits:{line:number;anchor:number;op:number;heading:number}[]=[];
  let anchor:{line:number;op:number}|undefined;
  const lines=x.answer.split("\n");
  for(const [i,line] of lines.entries()){
    const m=citation.exec(line);
    if(!m||!/^[-*] \S/u.test(line)){anchor=undefined;continue;}
    const [,open,file,n,close]=m;
    if(close!==(open==="〔"?"〕":"）")||/[§〔〕\x60<>|[\]]/.test(line.slice(0,m.index)))return;
    const owner=owners.get(n);
    if(!owner)return;
    const {name,op,heading}=owner;
    if(file){
      if(file!==name&&file!==name+".md")return;
      anchor={line:i+1,op};
    }else{
      if(anchor?.op!==op||edits.length>=30)return;
      lines[i]=line.slice(0,m.index+1)+name+".md "+line.slice(m.index+1);
      edits.push({line:i+1,anchor:anchor.line,op,heading});
    }
  }
  if(edits.length)return {answer:lines.join("\n"),edits};
}
