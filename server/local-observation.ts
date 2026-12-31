import {addedOrEarlier,boundLines,boundPlan,boundReader,selectBound} from "./bound-observation.js";
import {compareSample,scopeKey,type Sample} from "./observation-delta.js";
import {archiveBaseline,chatBaseline,type MessageRows} from "./message-observation.js";
import {railPlan,railScope,railStates} from "./rail-observation.js";
import type {observationHistory} from "./scheduled-observation.js";

export type ObservationRead={name:string;args:Record<string,unknown>};
export type ObservationStep={next:ObservationRead}|{summary:string};
type History=NonNullable<ReturnType<typeof observationHistory>>;
type Comparison=ReturnType<typeof compareSample>;
type Mode="baseline"|"changed"|"unchanged";
type Input={sample?:Sample;delta?:Comparison;decision?:Mode;detail?:Sample;messages?:MessageRows};

// Only take over simple field comparisons. A compound goal, a filter we
// cannot reproduce or an unknown shape stays with the normal agent.
function readPlan(goal:string,previous:boolean):ObservationRead|undefined {
  if(/写入|翻译|概括|分析(?!岗位|师岗位)|解释|点评|推荐|筛选|除了|同时|附加|至少|如果|必须|另外|全文|保存到|子目录|指定目录|自定义|不要读取|不要查|关键词|[?？]/.test(goal))return;
  const text=goal.replace(/\s+/g,"");
  const bound=boundPlan(goal);
  if(bound)return bound;
  const rail=railPlan(text);
  if(rail)return {name:"rail_train_search",args:rail};
  const size=/(?:最新|最近|前)(?:的)?([1-9]\d?|[一二两三四五六七八九十])(?:篇|条|个|份|项)/.exec(text)?.[1];
  const limit=size?(Number(size)||"〇一二三四五六七八九十".indexOf(size==="两"?"二":size)):0;
  const pubmed=/(?:跟踪|追踪|观察|监测)\s*PubMed\s*中\s+([\p{L}\d-]+(?: +[\p{L}\d-]+){0,12}?)\s*的?\s*(?:最近|最新)/iu.exec(goal);
  if(pubmed&&limit>0&&limit<=30&&/PMID/i.test(text)&&/期刊/.test(text)&&/新增/.test(text)&&
    !/收录|入库|作者|标题|摘要|全文|翻译|结论|发表时间范围/.test(text))
    return {name:"pubmed_search",args:{query:pubmed[1],limit}};
  const ticker=/腾讯(?:财经|行情)?((?:sh|sz|bj)\d{6})盘口/i.exec(text);
  if(ticker&&/行情时间/.test(text)&&/重复|停更/.test(text)&&!/委托|明细|逐笔|高于|低于|超过|\d+分钟|均线|走势|策略/.test(text))
    return {name:"ashare_quote",args:{symbols:ticker[1].toLowerCase()}};
  const cat=/(?:追踪|跟踪|观察|监测)(?:arxiv)?([a-z-]{2,12}\.[A-Z]{2,4})最新/i.exec(text);
  if(cat&&limit>0&&limit<=20&&/论文编号|论文ID/i.test(text)&&/版本|修订/.test(text)&&!/标题|作者|摘要|链接|日期范围/.test(text))
    return {name:"arxiv_search",args:{query:"cat:"+cat[1],limit}};
  const repo=/(?:追踪|跟踪|观察|监测)(?:GitHub仓库)?([\w.-]+\/[\w.-]+)最新正式版/i.exec(text);
  if(repo&&/tag|标签/i.test(text)&&/发布时间/.test(text)&&/链接/.test(text)&&!/摘要|预发布|要点|说明|版本内容|下载|正文/.test(text))
    return {name:"github_repo_releases",args:{repo:repo[1],limit:1,includePrereleases:false}};
  const min=/门槛(?:为)?(\d+)(?![\d.])/.exec(text);
  if(/HackerNews首页/i.test(text)&&limit>0&&limit<=20&&min&&Number(min[1])<=5000&&/得分|分数/.test(text)&&
    /增幅最大|最大增幅/.test(text)&&!/评论|回复|作者|标题|阈值|超过/.test(text))
    return {name:"hn_top_stories",args:{feed:"front_page",minPoints:Number(min[1]),limit}};
  if(/笔记库|Obsidian/i.test(text)&&/相对路径/.test(text)&&/更新时间|修改时间/.test(text)&&
    !/标签|文件夹|目录|摘要|列出正文|待办|双链/.test(text)&&limit>0&&limit<=30)
    return {name:"notes_recent",args:{limit}};

  const pkg=/(npm|pypi)(?:包|的)?([\w@./-]+?)(?:的)?(?:latest|最新)/i.exec(text);
  if(pkg&&/版本|发行号/.test(text)&&!/许可证|作者|摘要|依赖|漏洞/.test(text))
    return {name:"package_info",args:{ecosystem:pkg[1].toLowerCase(),name:pkg[2],checkVulns:false}};
  const osv=/(npm|pypi)\s+([\w@./-]+)\s+([\w.-]+)\s*在\s*OSV/i.exec(goal);
  if(osv&&/漏洞ID集合/.test(text)&&!/严重|修复版本/.test(text))
    return {name:"package_vulns",args:{ecosystem:osv[1].toLowerCase(),name:osv[2],version:osv[3],limit:30}};
  const node=/V2EX的?([\w-]+)节点/.exec(text);
  if(node&&/回复数/.test(text)&&limit>0&&limit<=20&&!/作者|标题|正文/.test(text))
    return {name:"v2ex_topics",args:{node:node[1],feed:"node",minReplies:0,limit}};
  const fx=/([A-Z]{3})\/([A-Z]{3})最近公布汇率/.exec(text);
  if(fx&&/报价日期/.test(text)&&!/超过|低于|高于|换算/.test(text))
    return {name:"fx_rates",args:{base:fx[1],symbols:fx[2],amount:1}};
  const coin=/(BTC|ETH)美元价格/.exec(text);
  if(coin&&/相邻观察值/.test(text)&&/超过\d+(?:\.\d+)?%的涨跌/.test(text))
    return {name:"crypto_quote",args:{coins:coin[1],vsCurrency:"USD"}};
  const app=/Steam(\d+)商店现价/.exec(text);
  if(app&&/同区同币价格下降/.test(text)&&!/指定地区|人民币|美元|低于|超过/.test(text))
    return {name:"steam_app_details",args:{appId:app[1]}};
  const news=/Steam(\d+)公告/.exec(text);
  if(news&&/原链接标题修订/.test(text)&&!/摘要|内容|作者|正文/.test(text))
    return {name:"steam_news",args:{appId:news[1],limit:limit||15}};
  const site=/巡检\s*(https?:\/\/[^\s，。；]+?)\s*的\s*HTTP\s*状态与延迟/i.exec(goal);
  const policy=/非(\d{3})或超过(\d+)毫秒算异常/.exec(text);
  if(site&&policy&&Number(policy[2])>=100&&Number(policy[2])<=60000&&!/证书|重定向|响应体/.test(text))
    return {name:"uptime_check",args:{url:site[1],expectedStatus:Number(policy[1]),maxLatencyMs:Number(policy[2])}};
  // Simple initial inventories use source-linked labels only. A changed
  // message set still goes to the agent for semantic assessment.
  if(/微信导出目录|微信聊天归档/.test(text)&&/承诺/.test(text)&&!/最近\d+天|过去|今天|到期|逾期|截止|本周|提醒我|负责人|推断|归类|未完成|优先级/.test(text))
    return {name:"wechat_recent",args:{limit:10}};
  if(!previous&&/飞书(?:测试群|默认会话|默认群)(?:的)?最新消息/.test(text)&&/新消息数|新增消息/.test(text)&&/匿名/.test(text)&&
    !/过去|今天|到期|逾期|截止|本周|指定时间|优先级|负责人|逐条摘要/.test(text))
    return {name:"feishu_list_chats",args:{}};
  if(previous&&/飞书/.test(text)&&/最新消息/.test(text)&&/新消息数|新增消息/.test(text)&&/匿名/.test(text)&&
    !/过去|今天|到期|逾期|截止|本周|指定时间/.test(text))
    return {name:"feishu_read_messages",args:{limit:50}};
}

export function observationProgram(instruction:string,tools:string[],log:History,previous?:Sample,chatId?:string,implicit=false){
  const read=readPlan(instruction,!!log.previous);
  if(implicit&&read){
    const required=[read.name,...(read.name==="notes_recent"?["notes_read"]:read.name==="wechat_recent"?["wechat_search"]:
      read.name==="feishu_list_chats"?["feishu_read_messages"]:[])];
    if(!required.every(n=>tools.includes(n)))return;
    tools=required;
  }
  if(!read||!tools.includes(read.name)||log.previous&&!previous)return;
  if(read.name==="notes_recent"&&!tools.includes("notes_read")||
     read.name==="wechat_recent"&&!tools.includes("wechat_search"))return;
  if(read.name==="feishu_read_messages"&&(!chatId||previous?.scope!==scopeKey(chatId)))return;
  if(read.name==="feishu_list_chats"&&(!chatId||!tools.includes("feishu_read_messages")))return;
  const allowed=new Set([read.name,...(read.name==="notes_recent"?["notes_read","notes_search"]:
    read.name==="feishu_list_chats"?["feishu_read_messages"]:
    read.name==="wechat_recent"?["wechat_search"]:read.name==="feishu_read_messages"?["feishu_list_chats"]:[])]);
  if(tools.some(name=>!allowed.has(name)))return;
  return new ObservationProgram(read,log,instruction,[...tools],previous,chatId?scopeKey(chatId):undefined);
}

export class ObservationProgram {
  private expected?:ObservationRead;
  private notes?:{paths:Sample["items"];index:number;answer:string;mode:Mode};
  private receipt?:{summary:string;mode:Mode};
  private count=0;
  constructor(readonly first:ObservationRead,private readonly log:History,private readonly goal:string,readonly tools:readonly string[],
    private readonly before?:Sample,private readonly chatScope?:string){this.expected=first;}


  select(name:string,sample:Sample){
    if(!boundReader(name))return sample;
    if(name===this.first.name&&this.expected)return selectBound(this.first,this.goal,sample,this.before);
  }

  decision(name:string,sample:Sample,d:Comparison):Mode|undefined{
    if(!d||name!==this.first.name||!this.expected)return;
    if(d.status==="baseline")return "baseline";
    if(name==="dingtalk_todos"&&this.before)return addedOrEarlier(sample,this.before)?"changed":"unchanged";
    if(boundReader(name))return d.status;
    const curr=sample.items[0]?.value,old=d.changes[0]?.previous;
    if(name==="rail_train_search"){
      if(!railStates.includes(String(old))||!railStates.includes(String(curr)))return;
      return old==="无票"&&curr==="可买"?"changed":"unchanged";
    }
    if(name==="pubmed_search")return d.changes.some(m=>m.type==="entered")?"changed":"unchanged";
    if(name==="ashare_quote"){
      if(typeof curr!=="string"||typeof old!=="string"||curr<old||d.left.length||d.changes.some(m=>m.type==="entered"))return;
      return curr===old?"unchanged":"changed";
    }
    if(name==="crypto_quote"){
      const threshold=/超过\s*(\d+(?:\.\d+)?)\s*%/.exec(this.goal);
      if(typeof curr!=="number"||typeof old!=="number"||!(old>0)||!threshold)return;
      return Math.abs((curr-old)*100)>Number(threshold[1])*old?"changed":"unchanged";
    }
    if(name==="steam_app_details"){
      if(typeof curr==="number"&&typeof old==="number")return curr<old?"changed":"unchanged";
      return;
    }
    if(name==="uptime_check"){
      const bad=(status:unknown,ms:unknown)=>status!==this.first.args.expectedStatus||Number(ms)>Number(this.first.args.maxLatencyMs);
      if(d.changes.length!==2||d.changes.some(c=>typeof c.previous!=="number"))return;
      return bad(curr,sample.items[1].value)!==bad(old,d.changes[1].previous)?"changed":"unchanged";
    }
    if(name==="steam_news")return d.changes.some(m=>m.type!=="same")?"changed":"unchanged";
    if(["package_info","package_vulns","fx_rates","v2ex_topics"].includes(name))return d.status;
  }

  // All decisions and the exact proposed bytes live in the parent. An IPC
  // success, an assistant claim or a note body cannot authorize publication.
  accept(summary:string,mode:string|undefined,steps:number|undefined){
    return this.receipt&&this.receipt.summary===summary&&this.receipt.mode===mode&&steps===this.count;
  }
  advance(call:ObservationRead,{sample,delta,decision,detail,messages}:Input):ObservationStep|undefined{
    const expected=this.expected;
    this.expected=undefined;
    this.receipt=undefined;
    if(!expected||call.name!==expected.name||JSON.stringify(call.args)!==JSON.stringify(expected.args))return;
    this.count++;
    const next=(name:string,args:Record<string,unknown>)=>({next:this.expected={name,args}});
    const complete=(summary:string,mode:Mode)=>{
      this.receipt={summary,mode};
      return {summary};
    };
    if(call.name==="feishu_list_chats"){
      if(!detail||detail.scope!==this.chatScope||detail.items.length!==1||detail.items[0].key!=="default"||
        (/测试群/.test(this.goal)&&detail.items[0].value!=="test"))return;
      return next("feishu_read_messages",{limit:50});
    }
    if(call.name==="wechat_recent"){
      if(detail?.kind!=="file"||!detail.items.length||detail.items.length>10)return;
      return next("wechat_search",{query:"*",messageFiles:detail.items.map(r=>r.key),limit:50});
    }
    if(call.name==="notes_read"){
      const notes=this.notes,actual=detail?.items[0];
      if(!notes||!actual)return;
      const row=notes.paths[notes.index++];
      if(actual.key!==row.key||actual.value!==row.value||actual.stamp!==row.stamp)return;
      if(notes.index<notes.paths.length)return next("notes_read",{path:notes.paths[notes.index].key});
      return complete(notes.answer,notes.mode);
    }
    if(!sample||!decision||!delta||!sample.items.length||(!this.log.previous)!==(delta.status==="baseline"))return;
    if(call.name==="feishu_read_messages"&&sample.scope!==this.chatScope)return;
    const rows=sample.items;
    const label=decision==="unchanged"&&delta.status==="changed"?"观测值更新，未触发提醒":decision==="baseline"?"首次建立基线":decision==="changed"?"观测到变化":"与上次成功观测相比无变化";
    const head=(decision==="changed"?"":"【仅记录】")+this.log.localTrigger+"（"+this.log.timeZone+"） "+label;
    const lines=[head,"来源工具 "+call.name];
    const moves=delta.status==="baseline"?[]:delta.changes;
    const left=delta.status==="baseline"?[]:delta.left;
    if(boundReader(call.name)){
      const body=boundLines(call,sample,this.before);
      if(!body)return;
      lines.push(...body);
    }else if(call.name==="rail_train_search"){
      if(sample.scope!==railScope(call.args)||sample.kind!=="status"||rows.length!==7||
        rows[0].key!=="状态"||!railStates.includes(String(rows[0].value))||!rows[0].stamp)return;
      const {date,from,to,seatType}=call.args;
      lines.push("12306 "+date+" "+from+" → "+to+" "+seatType+"，读取时间 "+rows[0].stamp,
        rows.map(r=>r.key+" "+r.value).join(" · "),"“有”只表示有余票，购票标志为 Y 且有余票才计为可买。");
      if(moves.length)lines.push("上次 "+moves[0].previous+"，本次 "+rows[0].value+"。"+
        (decision==="changed"?"已从无票变为可买。":"没有从无票变为可买。"));
      lines.push("余票以 12306 官方实时结果为准，仅查询，未占座或下单。");
    }else if(call.name==="pubmed_search"){
      if(sample.scope!=="PubMed/pubdate/"+call.args.query||rows.length!==call.args.limit||
        rows.some(r=>!/^\d+$/.test(r.key)||typeof r.value!=="string"||/[\r\n]/.test(r.value)))return;
      lines.push("PubMed 检索 "+call.args.query+"，请求按发表日期排序，按返回顺序取前 "+rows.length+" 条。未提供收录日期。");
      for(const [i,item] of rows.entries()){
        const label=!moves[i]?"基线":moves[i].type==="entered"?"新进入样本":"已在样本";
        lines.push(label+" · PMID "+item.key+" · 期刊 "+JSON.stringify(item.value)+" · 发表日期 "+JSON.stringify(item.stamp||"未提供"));
      }
    }else if(call.name==="ashare_quote"){
      if(sample.scope!=="tencent/"+call.args.symbols||rows[0].key!=="行情时间"||rows.length<2||
        !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(String(rows[0].value)))return;
      lines.push("腾讯财经 "+call.args.symbols+"（行情时间为北京时间）",rows.map(r=>r.key+" "+r.value).join(" · "));
      if(moves.length)lines.push("上次行情时间 "+moves[0].previous+"。"+
        (decision==="unchanged"?"重复行情时点，未见时间推进，不能据此断定停更。":"行情时点更新，不据此推断新增成交。"));
    }else if(call.name==="arxiv_search"){
      if(rows.length!==call.args.limit||rows.some(r=>!/^\d{4}\.\d{4,5}$/.test(r.key)||!/^v\d+$/.test(String(r.value))))return;
      lines.push(String(call.args.query)+" 最新 "+rows.length+" 篇（提交时间降序）");
      for(const [i,row] of rows.entries()){
        const m=moves[i];
        const note=!m?"基线":m.type==="entered"?"首次进入本次样本":m.type==="modified"?"同编号修订，原版本 "+m.previous:"版本未变";
        lines.push(row.key+row.value+" · "+note+" https://arxiv.org/abs/"+row.key+row.value);
      }
    }else if(call.name==="github_repo_releases"){
      const row=rows[0];
      if(rows.length!==1||row.key!=="stable"||!row.stamp||!Number.isFinite(Date.parse(row.stamp))||
        !row.link?.startsWith("https://github.com/"+sample.scope+"/releases/tag/")||!/^[\w.+/-]{1,128}$/.test(String(row.value)))return;
      lines.push(sample.scope+" 最新正式版 tag "+row.value,"发布时间 "+row.stamp,"发布链接 "+row.link);
      if(decision==="changed")lines.push("正式版更新，上一条 tag "+moves[0]?.previous+"，当前 "+row.value);
    }else if(call.name==="hn_top_stories"){
      if(rows.length!==call.args.limit||rows.some(r=>!/^\d+$/.test(r.key)||!Number.isSafeInteger(r.value)))return;
      lines.push("Hacker News 首页前 "+rows.length+" 条，得分门槛 "+call.args.minPoints);
      for(const [i,row] of rows.entries()){
        const m=moves[i];
        const note=!m?"基线":m.type==="entered"?"新上榜，不参与增幅比较":
          "前值 "+m.previous+"，差值 "+(m.delta!>0?"+":"")+m.delta;
        lines.push("https://news.ycombinator.com/item?id="+row.key+" 得分 "+row.value+"（"+note+"）");
      }
      if(delta.status!=="baseline"){
        const common=moves.filter(m=>m.delta!==undefined);
        if(!common.length)lines.push("无连续在榜项，无法计算增幅。");
        else{
          const max=Math.max(...common.map(m=>m.delta!));
          lines.push("连续在榜得分差最大 "+common.filter(m=>m.delta===max).map(m=>m.key).join("、")+"（"+(max>0?"+":"")+max+"）");
        }
      }
    }else if(call.name==="notes_recent"){
      if(rows.length!==call.args.limit||rows.some(r=>!r.stamp||!Number.isFinite(Date.parse(r.stamp))||
        /[\r\n]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(r.key)))return;
      for(const [i,row] of rows.entries()){
        const m=moves[i];
        const note=!m?"基线":m.type==="entered"?"首次进入列表":m.type==="modified"?"正文修订":
          m.type==="timeOnly"?"仅修改时间变化":"路径、时间、正文未变";
        lines.push(JSON.stringify(row.key)+" · 修改时间 "+row.stamp+" · 内容指纹 "+row.value+" · "+note);
      }

    }else if(call.name==="package_info"){
      const item=rows[0],old=moves[0]?.previous;
      if(!item.stamp||!Number.isFinite(Date.parse(item.stamp))||!/^[\w.+-]+$/.test(String(item.value)))return;
      lines.push(sample.scope+" 最新版本 "+item.value+"，发布时间 "+item.stamp);
      if(old!==undefined){
        lines.push("前值 "+old);
        if(item.value!==old&&call.args.ecosystem==="npm"){
          const a=String(old).split("."),b=String(item.value).split(".");
          if(![a,b].every(parts=>parts.length===3&&parts.every(x=>/^\d+$/.test(x))))return;
          lines.push(a[0]!==b[0]?"主版本变化":a[1]!==b[1]?"次版本变化":"补丁版本变化");
        }
      }
    }else if(call.name==="package_vulns"){
      if(!rows.every(r=>r.key==="scope"||/^[\w.-]+$/.test(r.key)))return;
      lines.push("OSV "+sample.scope+"，本次匹配 "+(rows.length-1)+" 条。");
      for(const [i,r] of rows.entries())if(r.key!=="scope")lines.push(r.key+(moves[i]?.type==="entered"?"（新增匹配）":""));
      if(left.length)lines.push("旧匹配不再返回，仅为可能撤回的迹象。");
    }else if(call.name==="fx_rates"){
      const item=rows[0],change=moves[0];
      if(!item.stamp||!Number.isFinite(Date.parse(item.stamp)))return;
      lines.push(sample.scope+" 报价日 "+item.stamp+"，汇率 "+item.value);
      if(change)lines.push("上次 "+this.before?.items[0].stamp+" 汇率 "+change.previous+"，差值 "+Number(change.delta?.toFixed(10))+"，"+
        (this.before?.items[0].stamp===item.stamp?"报价日期未变":"报价日期有变化"));
    }else if(call.name==="crypto_quote"){
      const item=rows[0],change=moves[0];
      if(!/\/usd$/i.test(sample.scope)||typeof item.value!=="number")return;
      lines.push(sample.scope+" 价格 "+item.value+" USD，行情时间 "+(item.stamp??"未提供"));
      if(change)lines.push("上次 "+change.previous+" USD，相邻涨跌 "+(100*change.delta!/Number(change.previous)).toFixed(6)+"%，"+
        (decision==="changed"?"超过":"未超过")+"设定门槛。");
    }else if(call.name==="steam_app_details"){
      const row=rows[0];
      if(!row.stamp)return;
      lines.push("AppID/地区/币种 "+sample.scope+"，现价 "+row.stamp);
      if(moves.length)lines.push("上次 "+this.before?.items[0].stamp+"，"+(decision==="changed"?"已降价":"没有降价"));
    }else if(call.name==="steam_news"){
      for(const [i,row] of rows.entries()){
        if(!/^https?:\/\/\S+$/.test(row.key)||/[\r\n]/.test(String(row.value)))return;
        const m=moves[i];
        lines.push((!m?"基线":m.type==="entered"?"新进入列表":m.type==="modified"?"原链接标题修订（原题 "+JSON.stringify(m.previous)+"）":"未变")+
          " · "+JSON.stringify(row.value)+" "+(row.stamp??"")+" "+row.key);
      }
    }else if(call.name==="v2ex_topics"){
      if(rows.length!==call.args.limit||rows.some(r=>!/^\d+$/.test(r.key)))return;
      lines.push(sample.scope);
      for(const [i,row] of rows.entries()){
        const m=moves[i];
        lines.push("https://www.v2ex.com/t/"+row.key+" 回复 "+row.value+(!m?"":m.type==="entered"?" 新进入列表":"，原 "+m.previous+"，差 "+m.delta));
      }
    }else if(call.name==="uptime_check"){
      if(rows.length!==2||rows[0].key!=="HTTP"||rows[1].key!=="ms")return;
      const bad=rows[0].value!==call.args.expectedStatus||Number(rows[1].value)>Number(call.args.maxLatencyMs);
      lines.push(sample.scope+" HTTP "+rows[0].value+"，延迟 "+rows[1].value+" ms，"+
        (bad?"异常":decision==="changed"?"已恢复":"正常")+"（期望 HTTP "+call.args.expectedStatus+"，上限 "+call.args.maxLatencyMs+" ms）");
      if(moves.length)lines.push("上次 HTTP "+moves[0].previous+"，延迟 "+moves[1].previous+" ms。");
    }else if((call.name==="wechat_search"||call.name==="feishu_read_messages")&&decision==="baseline"&&sample.kind==="membership"){
      const inventory=call.name==="wechat_search"?archiveBaseline(sample,messages):chatBaseline(sample,messages);
      if(!inventory)return;
      lines.push(...inventory);
    }else if((call.name==="wechat_search"||call.name==="feishu_read_messages")&&decision==="unchanged"&&delta.status==="unchanged"){
      lines.push(call.name==="wechat_search"?
        "本地微信归档逐条核对 "+rows.length+" 条原始消息。文件、原始时间、发言人和内容的去重指纹集合未变，无新增承诺。":
        "授权飞书会话核对 "+rows.length+" 条消息，新增 0 条。消息标识和内容指纹未变，无新增主题或外发指令，未外发。");
      if(call.name==="feishu_read_messages"&&messages){
        const inventory=chatBaseline(sample,messages);
        if(!inventory)return;
        lines.push(...inventory.slice(1));
      }
      lines.push("沿用上次成功记录的判读，记录编号 "+this.log.previous!.taskId);
    }else return;
    if(left.length)lines.push("离开本次样本（不代表删除） "+left.map(k=>JSON.stringify(k)).join("、"));
    const answer=lines.join("\n");
    if(call.name==="notes_recent"){
      this.notes={paths:rows,index:0,answer,mode:decision};
      return next("notes_read",{path:rows[0].key});
    }
    return complete(answer,decision);
  }
}
