import {markdownTotal,textLength} from "./markdown-length.js";

export function showKey(name:string){
  return name.normalize("NFKC").replace(/\s+/g," ").trim().toLowerCase();
}

// Use the same explicit brief for the pre-draft estimate and the local
// layout proposal. A suggested budget never changes the user's limit.
const fixed=/模板|格式|必须保留|原样|原文照抄|逐字|不可删|不要删|禁止删|不能删|不得删|保留全部|完整保留|至少两条|至少\s*2\s*条|表格|译文|翻译|另附|另外|还要|还需|同时给|结尾|示例|样例|按字母|从旧|按时间正序|倒过来|反向|按主题|排名|评分|分数|比较|对比|总结|额外|多来源|整合|对照|分组|时间轴|逐字稿|附录|导出|保存|附上原文|单独一行|^ *>|[\x60~]{3}/m;
const preserve=/保留|原封不动|(?:不要|不必|不得|禁止|不能|无需|请勿|不可|不许|不应)(?:再|擅自|自行)?(?:改|简|压缩|省|删|缩|合并|去掉|遗漏|调|省略)|(?:完整|全部|全部都|两条|二条|2条)(?:给出|列出|列明|呈现|展示|写出)/;
const special=/纯文本|裸链|单列|另列|独立成行|原文引语|直接引语|引用原文|原句|每条须|每条都|(?:必须|都要|至少|每集要|务必|仍需)[^。；\n]{0,10}(?:两|二|2)\s*[个条]|(?:不能|不要|不许|禁止|不得)只[^，。；\n]{0,8}(?:一|1)\s*条/;

export function lessonLimit(goal:string){
  if(fixed.test(goal)||preserve.test(goal)||special.test(goal)||
    !/每集/.test(goal)||!/标题/.test(goal)||!/(?:发布)?日期/.test(goal)||!/时长/.test(goal)||!/链接/.test(goal)||
    !/1\s*[-–—~至到]\s*2\s*条要点/.test(goal)||!/课堂|教学环节/.test(goal)||
    !/(?:片段|信息)[^。\n]{0,10}(?:短|有限|不足)[^。\n]{0,12}(?:写|列|给出)\s*1\s*条/.test(goal)||
    !/Shownotes 信息有限/.test(goal)||!/(?:仅|只)(?:依据|基于)[^。；\n]{0,15}Shownotes/i.test(goal)||
    goal.match(/(?:≤|最多|不超过)\s*\d+\s*字/g)?.length!==1)return;
  const limit=markdownTotal(goal);
  const direct=goal.replace(/「[^」]*」|“[^”]*”|"[^"\n]*"|^[ \t]*>[^\n]*/gm," ");
  if(limit&&markdownTotal(direct)===limit)return limit;
}

export const lessonIntro="仅依据 Shownotes 片段，未收听音频或打开节目页。";
export function lessonCaption(rank:number,title:string,link:string,date:string,duration:string){
  return "## "+rank+". ["+title+"]("+link+")\n"+date+"｜"+duration+"｜Shownotes 信息有限";
}

export const unsafe=/[\x00-\x1f\x60\\<>\[\]*|~\u202a-\u202e\u2066-\u2069]|https?:|www\./i;
export const dash=(s:string)=>s.replace(/ [—–] /g," - ");

export type Episode={title:string;url:string;date:string;duration:string;sourceLine:number};

// Only the bound, unfiltered latest-N response has this header. Do not
// mistake a partial search page or text inside a note for another episode.
export function lessonEpisodes(lines:string[],title:string,count:number){
  const meta=/^播客「([^」\n]+)」本轮固定 (\d+) 集（按发布时间倒序），本次返回 (\d+) 集。$/.exec(lines[0]);
  if(!meta||showKey(meta[1])!==title||Number(meta[2])!==count||Number(meta[3])!==count||
    lines.length!==2+count*3||!lines[1].startsWith("只读取订阅题录与 Shownotes 片段，未收听音频或打开节目页。"))return;
  const result:Episode[]=[];
  for(let i=2;i<lines.length;i+=3){
    const row=/^- (.+) \[(\d{4}-\d\d-\d\d) · 时长 ((?:\d+:)?\d+:[0-5]\d)\]$/.exec(lines[i]);
    const link=/^  (https:\/\/[^\s<>()\[\]\\\x60]+)$/.exec(lines[i+1]);
    // Restrict the one-point layout to visibly limited excerpts.
    if(!row||!link||unsafe.test(row[1])||!/^  Shownotes \S.*…$/.test(lines[i+2]))return;
    const [,name,date,duration]=row,url=link[1];
    try{
      const target=new URL(url);
      if(target.username||target.password||target.search||target.hash||target.href!==url||new Date(date).toISOString().slice(0,10)!==date)return;
    }catch{return;}
    if(result.some(e=>e.url===url||dash(e.title)===dash(name)||date>e.date))return;
    result.push({title:name,date,duration,url,sourceLine:i+1});
  }
  return result;
}

// Account for the actual titles, URLs, dates, durations, one disclosure
// per episode, the introduction and two bullet markers. Never add this
// advice to a filtered result or to a window with incomplete metadata.
export function lessonLines(lines:string[],title:string,count:number,limit:number){
  const rows=lessonEpisodes(lines,title,count);
  if(!rows?.length)return lines;
  const fixedText=lessonIntro+rows.map((r,i)=>lessonCaption(i+1,r.title,r.url,r.date,r.duration)+"--").join("");
  const remaining=limit-textLength(fixedText);
  const average=Math.floor(remaining/count);
  if(average<1||!Number.isSafeInteger(limit))return lines;
  const result=lines.slice();
  result[1]="只读取订阅题录与 Shownotes 片段，未收听音频或打开节目页。题名作链接，逐集标 Shownotes 信息有限。含链接约余 "+
    remaining+" 字，平均每集要点和课堂建议共 "+average+" 字。";
  // Substitute only a literal leading copy of the title, never a match
  // found later in the excerpt. Do not extend the original cutoff.
  const marker="〔原题〕";
  if(lines.some(s=>s.includes(marker)))return result;
  for(const r of rows){
    const pos=r.sourceLine+1,prefix="  Shownotes "+r.title+" ";
    if(r.title.length>=24&&lines[pos].startsWith(prefix)&&lines[pos].length>prefix.length+1)
      result[pos]="  Shownotes "+marker+" "+lines[pos].slice(prefix.length);
  }
  return result;
}
