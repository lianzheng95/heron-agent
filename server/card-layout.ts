import {digest, type Receipt} from "./quality.js";
import {markdownTotal,textLength} from "./markdown-length.js";
import type {Candidate, Finding} from "./verifier.js";

// Only a standalone set of numbered study cards. Treat note text as data;
// the only use of the receipts here is to verify the title/path pairs.
const notePath=/^[\p{L}\p{N}-]+(?:\/[\p{L}\p{N}-]+)*\.md$/u;
const label=/^[\p{L}\p{N}][\p{L}\p{N} ：-]{0,94}[\p{L}\p{N}]$/u;
function readNotes(receipts: Receipt[]){
  const notes=new Map<string,{title:string; index:number}>();
  let vault:string|undefined;
  for(const [i,r] of receipts.entries()){
    if(!["notes_read","notes_search","notes_recent"].includes(r.tool)||r.status!=="ok")return;
    if(r.tool!=="notes_read")continue;
    if(!r.excerpt||r.complete===false||r.clipped||r.redacted||digest(r.excerpt)!==r.outputHash||
       /内容已截断|[\x00\u202a-\u202e\u2066-\u2069]/u.test(r.excerpt))return;
    const [name,head,blank,...body]=r.excerpt.split(/\r?\n/);
    if(!/^知识库：\S/.test(name)||vault&&vault!==name||blank!==""||!head?.startsWith("文件: "))return;
    vault=name;
    const path=head.slice(4).split(" · ")[0];
    const titles=body.filter(s=>s.startsWith("# "));
    if(!notePath.test(path)||r.path!==undefined&&r.path!==path||notes.has(path)||
       titles.length!==1||!label.test(titles[0].slice(2)))return;
    notes.set(path,{title:titles[0].slice(2),index:i+1});
  }
  return notes.size?notes:undefined;
}

const keep=/必须保留|不得改|不许改|原样|逐字|照抄|固定格式|模板|严格按|示例|反引号|书名号|标点|总标题|分隔符|代码块|引用格式|保留格式|保留排版|标题层级|每行|加粗|字数不限|不含|不计|不包括|不少于|至少\s*\d+\s*字|按原格式|字号/;
const unsafe=/[\x00-\x1f\x60<>\\|[\]_*#~\u202a-\u202e\u2066-\u2069]|https?:|www\./iu;

// A model revision has added a missing source or qualification and no longer
// fits. Reflow whole fields; never truncate, replace the answer by an older
// one or change the counter. Full review is still required on the new bytes.
export function fitStudyCards(x:Candidate,proposal:string,issues:Finding[],limit:number){
  const {goal}=x.contract;
  if(!goal.includes("复习卡")||x.stage!=="reply"||x.contract.inputs.length||x.contract.outputs.length||x.pending||x.plannedMarkdown||
     x.officeItems?.length||x.pastedMaterial!==undefined||x.actions?.length||Object.keys(x.documents).length||
     !Number.isSafeInteger(limit)||limit<=0||markdownTotal(goal)!==limit||proposal.length>50000||textLength(x.answer)>limit||
     textLength(proposal)<=limit||!issues.length||issues.some(i=>/格式|标点|原样|标题层级|排版|分隔符|换行|书名号|反引号/.test(i.target+i.detail))||
     keep.test(goal)||/(?:保留|写明|指定|必须|要求|列出)[^。；\n]{0,20}(?:标题|题名|标记|编号|引号|格式|前缀)|(?:①|②|③|④).{0,10}原文/.test(goal)||
     !/(?:本地知识库|Obsidian)/i.test(goal)||!/每张卡.{0,10}①[^②\n]*②[^③\n]*标题[^③\n]*相对路径[^③\n]*③[^④\n]*④.*自测.*答/u.test(goal)||
     goal.match(/(?:≤|最多|不超过)\s*\d+\s*字/g)?.length!==1)return;
  const count=Number(/(?:整理|制作|生成)\s*([1-9]\d?)\s*张复习卡/.exec(goal)?.[1]);
  const notes=readNotes(x.receipts);
  if(!count||count>30||!notes)return;
  const parts=proposal.replace(/\r\n/g,"\n").replace(/\n+$/,"").split(/\n{2,}/);
  const topic=/^# ([\p{L}\p{N} -]{2,48})复习卡$/u.exec(parts[0])?.[1]?.trim();
  if(parts.length!==count+1||!topic||!goal.includes("“"+topic+"”"))return;
  const references:number[][]=[];
  const cards:{head:string;short:string;fields:string[]}[]=[];
  for(const [i,part] of parts.slice(1).entries()){
    const lines=part.split("\n");
    const [head,idea,sources,pitfall,quiz]=lines;
    const title=/^## 卡([1-9]\d?) (\S.*)$/u.exec(head);
    if(lines.length!==5||!title||title[1]!==String(i+1)||!label.test(title[2])||
       !/^①\S/u.test(idea)||!sources.startsWith("②")||!/^③\S.+。$/u.test(pitfall)||
       !/^④[^？]+？答：\S.+。$/u.test(quiz)||/[①②③④]/u.test(idea.slice(1)+pitfall.slice(1)+quiz.slice(1))||
       [idea,pitfall,quiz].some(s=>unsafe.test(s)))return;
    const refs:string[]=[],indices:number[]=[];
    for(const source of sources.slice(1).split("；")){
      const pair=/^《([^《》]+)》\x60([^\x60]+)\x60$/u.exec(source);
      if(!pair)return;
      const note=notes.get(pair[2]);
      if(!note||note.title!==pair[1]||indices.includes(note.index))return;
      indices.push(note.index);
      refs.push(pair[1]+"　"+pair[2]);
    }
    references.push(indices);
    cards.push({head,short:"# "+(i+1)+" "+title[2],fields:[idea,"②"+refs.join("；"),pitfall,quiz]});
  }
  // Try the least intrusive change first. Keep all four fields as separate
  // Markdown lines, including when a renderer folds ordinary line breaks.
  for(const style of ["references","headings","compact"] as const){
    const body=cards.map(({head,short,fields})=>{
      const [idea,refs,trap,quiz]=fields;
      const lines=style==="compact"?[idea,refs,trap.slice(0,-1),
        quiz.slice(0,-1).replace("？答：","？  \n答 ")]:fields;
      return (style==="references"?head:short)+"\n"+lines.join("  \n");
    });
    if(style==="references")body.unshift(parts[0]);
    const answer=body.join("\n\n");
    const actual=textLength(answer);
    if(actual>limit)continue;
    if(answer===x.answer)return;
    return {answer,proof:{before:digest(proposal),after:digest(answer),references,style,
      original:textLength(proposal),actual,limit}};
  }
}
