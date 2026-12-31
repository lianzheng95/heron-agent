import {stripHtml} from "./net.js";

// A single, explicitly named article can share its main region with
// notes outside <article>. Keep the whole region, including those notes.
// Any ambiguous boundary leaves the original page reader in charge.
function region(html:string,tag:string){
  const tags=[...html.matchAll(new RegExp("<(/?)"+tag+"(?=[\\s>])","ig"))];
  if(tags.length!==2||tags[0][1]||!tags[1][1])return;
  const start=tags[0].index!,stop=tags[1].index!;
  const open=html.indexOf(">",start),close=html.indexOf(">",stop);
  if(open<0||open>=stop||close<0||!/^<\/\w+\s*>$/.test(html.slice(stop,close+1)))return;
  return {start,end:close+1,content:html.slice(open+1,stop)};
}

function onlySiteControls(before:string,after:string){
  if(/<(?:time|blockquote|sup|address|figcaption)\b|(?:role|id|class)\s*=\s*["'][^"']*(?:byline|author|footnote|endnote|doc-note)/i.test(before+after))return false;
  const lead=before.replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/i," ")
    .replace(/<header\b[^>]*>[\s\S]*?<\/header\s*>/i," ");
  const tail=after.replace(/<footer\b[^>]*>[\s\S]*?<\/footer\s*>/i," ");
  return !stripHtml(lead)&&!stripHtml(tail);
}

// Use line references only for unambiguous, visible text. Supply no
// attributes, page instructions or new URLs in the structural index.
function structure(html:string,lines:string[],links:string){
  const exact=(text:string)=>{
    const i=lines.indexOf(text);
    return i>=0&&i===lines.lastIndexOf(text)?i+1:0;
  };
  const notes:string[]=[];
  for(const m of html.matchAll(/<(h[1-6]|blockquote|ol|ul)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)){
    const type=m[1].toLowerCase(),block=stripHtml(m[2],true).split("\n");
    const first=exact(block[0]);
    if(!first||!block.every((v,i)=>lines[first-1+i]===v))continue;
    if(type==="ol"||type==="ul"){
      const items=[...m[2].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi)];
      if(!items.length||items.length!==block.length||items.some((t,i)=>stripHtml(t[1],true)!==block[i]))continue;
    }
    notes.push(type+" "+first+(block.length>1?"–"+(first+block.length-1):""));
  }
  // Bind each pointer to its actual anchor inside a unique, complete
  // paragraph. The same words in a teaser do not constitute a link.
  const listed=links.split("\n"),anchors=new Map<number,number[]>();
  for(const p of html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)){
    if(!/<a\s/i.test(p[1]))continue;
    const line=exact(stripHtml(p[1],true));
    if(!line)continue;
    for(const a of p[1].matchAll(/<a\s+([^<>]{1,1500})>([^<>]{1,140}|<sup>\d{1,3}<\/sup>)<\/a>/gi)){
      const href=/(?:^|\s)href\s*=\s*(["'])([^"'<>]+)\1(?:\s|$)/i.exec(a[1])?.[2];
      if(!href)continue;
      const label=stripHtml(a[2]);
      if(!href.startsWith("#")){
        const idx=listed.indexOf(label+" → "+href.replace(/&amp;/gi,"&"));
        if(idx>=0)anchors.set(idx,[...anchors.get(idx)??[],line]);
        continue;
      }
      // Report a footnote only for one numbered superscript pointing
      // to a local target with the same number and a following note.
      if(!/^<sup>\d{1,3}<\/sup>$/i.test(a[2])||!/^#[A-Za-z][\w-]{0,60}$/.test(href))continue;
      const targets=[...html.matchAll(new RegExp("\\sid=[\"']"+href.slice(1)+"[\"'](?=\\s|>)","g"))];
      if(targets.length!==1||targets[0].index!<=p.index!+p[0].length)continue;
      const n=exact(label);
      if(!n||n<=line||n>=lines.length)continue;
      const start=html.indexOf(">",targets[0].index!);
      if(start>0&&stripHtml(html.slice(start+1),true).startsWith(label+"\n"+lines[n]))
        notes.push("脚注"+label+" "+line+"→"+n);
    }
  }
  for(const [i,refs] of anchors)if(refs.length===1)notes.push("链接"+(i+1)+" "+refs[0]);
  return notes.join("，");
}

export function articleSource(html:string,plain:string,goal:string,links:string){
  if(plain.length<=8000||html.length>1000000||!/(?:翻译|译文)/.test(goal)||!/正文|文章/.test(goal)||
    /整页|全页|整个网[站页]|页面所有|页面全部|导航|页眉|页脚|顶部|底部|网页全部|所有链接|全部链接|原始 HTML/i.test(goal))return;
  const titles=[...goal.matchAll(/《([^《》\n]{5,180})》/g)];
  if(titles.length!==1)return;
  if([...goal.matchAll(/https?:\/\/[^\s，。；、）)》]+/g)].length!==1||/不(?:需要|用|要|必)?翻译|全站|完整网页|全篇网页|页首|页尾|评论区|侧栏/.test(goal))return;
  const clean=html.replace(/<!--[\s\S]*?-->|<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi," ");
  if((clean.match(/<(?:article|main|h1|head|header|footer)\b/gi)?.length??0)>80)return;
  const main=region(clean,"main"),article=region(clean,"article"),heading=region(clean,"h1");
  if(!main||!article||!heading||main.start>=article.start||main.end<=article.end||
    article.start>=heading.start||article.end<=heading.end||stripHtml(heading.content)!==titles[0][1]||
    !onlySiteControls(clean.slice(0,main.start),clean.slice(main.end)))return;
  const body=stripHtml(main.content,true);
  if(!body||body.length>8000||!plain.includes(body)||plain.indexOf(body)!==plain.lastIndexOf(body))return;
  const lines=body.split("\n");
  if(lines.length>500||!lines.includes(titles[0][1]))return;
  if(main.content.length>200000||(main.content.match(/<a\s/gi)?.length??0)>200||
    (main.content.match(/<(?:p|h[1-6]|li|ol|ul|blockquote)\b/gi)?.length??0)>600)return;
  const index=structure(main.content,lines,links);
  if(index.length>420)return;
  const result="〔仅展示网页主区域，可能含正文以外的内容。下行起计行号"+(index?"。结构定位（部分） "+index:"")+"〕\n"+body;
  return result.length<=8000?result:undefined;
}
