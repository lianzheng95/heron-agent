import assert from "node:assert/strict";
import test from "node:test";
import {requestedShow} from "../../server/workbench/reading-scope.js";
import {readSubscribedShow} from "../../server/plugins/builtin/podcast.js";

const goal="用播客工具读取「Science」最新 2 集，每集写标题、日期、时长、链接、1–2 条要点和课堂建议。只依据 Shownotes 片段，片段不足时写 1 条并注明“Shownotes 信息有限”。只使用该播客来源。输出 Markdown，最多 480 字。";
const spec=(request=goal)=>({...requestedShow(request,request.replace(/「[^」]*」/g," "))!,sourceId:"a",feed:"https://example.invalid/feed"});
const name=(i:number)=>"A long episode heading with a number "+i;
const url=(i:number)=>"https://example.invalid/episode/"+i;
const note=(i:number)=>name(i)+" This is the short introduction. "+name(i)+" "+("science ".repeat(80));
const xml=(notes=note)=>"<rss><channel><title>Science</title>"+[2,1].map(i=>"<item><title>"+name(i)+
  "</title><guid>"+i+"</guid><pubDate>2026-04-0"+i+"T10:00:00Z</pubDate><link>"+url(i)+
  "</link><itunes:duration>70</itunes:duration><description>"+notes(i)+"</description></item>").join("")+"</channel></rss>";
async function read(feed=xml(),args={},bound=spec()){
  const out=await readSubscribedShow(bound,args,{skipPublicUrlCheck:true,fetchImpl:async()=>new Response(feed)});
  assert.equal(out.isError,false);
  return out.content[0].text.split("\n");
}

test("first read budgets the precise header, URLs and bullets, without changing a single source word",async()=>{
  const lines=await read(),plain=await read(xml(),{},spec(goal.replace("，最多 480 字","")));
  const expected=["仅依据 Shownotes 片段，未收听音频或打开节目页。",...[2,1].map((i,k)=>
    "## "+(k+1)+". ["+name(i)+"]("+url(i)+")\n2026-04-0"+i+"｜1:10｜Shownotes 信息有限\n- \n- ")].join("\n\n");
  const remaining=480-[...expected.replace(/\s/g,"")].length;
  assert.ok(lines[1].includes("约余 "+remaining+" 字，平均每集要点和课堂建议共 "+Math.floor(remaining/2)+" 字"));
  for(const [row,i] of [[4,2],[7,1]]){
    assert.ok(lines[row].startsWith("  Shownotes 〔原题〕 "));
    assert.ok(lines[row].includes(name(i)));
    assert.equal(lines[row].replace("〔原题〕",name(i)),plain[row]);
    assert.equal(lines[row-2],plain[row-2]);assert.equal(lines[row-1],plain[row-1]);
  }
});

test("ignore filters, missing, ambiguous or unsafe metadata and an uncut literal ellipsis",async()=>{
  for(const source of [xml().replace(url(2),url(1)),xml().replace("<link>"+url(2)+"</link>",""),
    xml().replace(name(2),"[title]"),xml().replace("2026-04-02","invalid"),xml().replace(url(2),url(2)+"?private=1"),
    xml(i=>i===1?"short…":note(i)),xml(i=>i===2?"":note(i))]){
    assert.doesNotMatch((await read(source)).join("\n"),/平均每集|〔原题〕/);
  }
  for(const args of [{query:"science"},{limit:1}]){
    assert.doesNotMatch((await read(xml(),args)).join("\n"),/平均每集|〔原题〕/);
  }
  assert.doesNotMatch((await read(xml(),{},spec(goal.replace("480","20")))).join("\n"),/平均每集|〔原题〕/);
});

test("only a single direct and compatible whole-answer limit activates the estimate",()=>{
  assert.equal(spec().lessonLimit,480);
  for(const req of [goal+"链接不计入字数。",goal+"每集必须给两条。",goal+"按表格输出。",goal+"导言最多 50 字。",
    goal.replace("输出 Markdown，最多 480 字。","“输出 Markdown，最多 480 字。”"),goal.replace("课堂建议","节目建议"),
    goal.replace("1–2 条要点","两条要点"),goal.replace("片段不足时写 1 条","片段不足时跳过")]){
    assert.equal(spec(req).lessonLimit,undefined,req);
  }
});

test("never substitute a marker already in the evidence or split a Unicode pair at the excerpt boundary",async()=>{
  const collision=await read(xml(i=>i===1?"〔原题〕"+note(i):note(i)));
  assert.ok(collision[4].startsWith("  Shownotes "+name(2)));
  for(const [width,args] of [[320,{}],[700,{query:"aaa"}]] as const){
    const lines=await read(xml(()=>"a".repeat(width-1)+"🎙"+"z".repeat(80)),args);
    assert.equal(lines[4],"  Shownotes "+"a".repeat(width-1)+"…");
  }
});
