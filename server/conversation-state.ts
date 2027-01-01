import type { ChatMessage } from "./types.js";

// A per-request projection of the active chat, never a new permission or
// persistent memory. Only parse bounded fields from known public read tools.
type Quote = { base: string; value: number; text: string };
type Fact = { turn: number; text: string; quote?: Quote };
export interface ConversationCheck {
  brief: string;
  mayRevise: boolean;
  inspect: (draft: string, reads?:ReadonlySet<string>) => string[];
}

function cents(decimal: string) {
  const [whole, part=""] = decimal.split(".");
  return Number(whole)*100 + Number(part.padEnd(2,"0").slice(0,2)) + (Number(part[2]??0)>=5?1:0);
}
function money(value: number) { return (value/100).toFixed(2); }

function facts(turn: number, name: string, output: string, reply: string): Fact[] {
  if (name==="fx_rates") {
    const date=output.match(/^法币汇率（[^）\n]+，参考日期 (\d{4}-\d\d-\d\d)）/u)?.[1];
    if (!date) return [];
    const result:Fact[]=[];
    for(const [,amount,base,raw] of output.matchAll(/^- (\d{1,12}(?:\.\d+)?) ([A-Z]{3}) = (\d{1,12}(?:\.\d+)?) CNY（汇率 /gm)){
      const value=cents(raw),text=date+" "+amount+" "+base+"="+raw+" CNY";
      result.push({turn,text,quote:{base,value,text}});
    }
    return result;
  }
  if (name==="package_info") {
    const m=output.match(/^包名: ([@a-z0-9_./-]{1,120}) \((npm|PyPI)\)\s+最新版本: ([\w.+-]{1,60})\s*$/im);
    if(m)return [{turn,text:m[1]+" "+m[3]}];
  }
  if (name==="weather_forecast") {
    // Keep dated forecast pairs together. Do not infer a city from model text.
    const days=[...output.matchAll(/^- (\d{4}-\d\d-\d\d)：[^\n]*?降水概率 (\d{1,3}%)/gm)];
    if(days.length)return [{turn,text:"预报 "+days.slice(0,7).map(m=>m[1]+" "+m[2]).join(" / ")}];
  }
  if(name==="hf_search_models"){
    const ids=[...output.matchAll(/^- ([\w.-]+\/[\w.-]+) \(/gm)].map(m=>m[1]).filter(id=>reply.includes(id));
    if(ids.length)return [{turn,text:"目录 ID "+ids.slice(0,2).join(",")}];
  }
  return [];
}

const currencies:Record<string,string>={欧元:"EUR",美元:"USD",英镑:"GBP",日元:"JPY",加元:"CAD",澳元:"AUD",港币:"HKD"};
const currency=/欧元|美元|英镑|日元|加元|澳元|港币|\b(?:EUR|USD|GBP|JPY|CAD|AUD|HKD)\b/i;
const updates=/取消|撤销|不再|不用|不选|放弃|改成|改为|改回|只留|保留|禁止|不得|不能|仍然|仍走|仅限|只对|暂缓|下调|上调|至少|缩到|减到|变成|改到|限制|预算|上限|总共/;
const recap=/已有|上轮|不再查询|不再检索|前面|前文|此前|刚才|之前|上次|最初|首轮|原来|原先|沿用|最终|不查|不联网|撤销|只留|保留|改成|改为|重新算|余量|余额|差额|汇总|整理|总结|回到|继续|同一|最早|再查|仍在|还是那/;
const counts=/(?<![\d.])(\d{1,5}|[一二两三四五六七八九十])\s*(场|人(?!民)|分钟|条线|小时)/g;
const number=(s:string)=>/^\d+$/.test(s)?Number(s):"零一二三四五六七八九十".indexOf(s.replace("两","二"));

export function conversationCheck(history: readonly ChatMessage[], sessionId: string, input: string,
  available: (name:string)=>boolean): ConversationCheck | undefined {
  if (/^(?:换个话题|另一个任务|新任务|重新开始)/.test(input.trim())) return;
  const compact=/简短|精简|简明|简洁|简要|扼要/.test(input);
  const isFollowup=recap.test(input);
  const catalogRequest=/播客|节目|讨论|论坛|目录|模型社区|Hacker News|Hugging Face|podcast/i.test(input);
  if (!isFollowup && !catalogRequest) return;
  const messages=history.filter(m=>m.sessionId===sessionId&&!(m.context as Record<string,unknown>|undefined)?.localSlash).slice(-24);
  let boundary=0;
  messages.forEach((m,i)=>{if(m.role==="user"&&/^(?:换个话题|另一个任务|新任务|重新开始)/.test(m.text.trim()))boundary=i;});
  const evidence:Fact[]=[],changes:string[]=[];
  const quantities=new Map<string,{now:number;previous:Set<number>}>();
  let turn=0,budget:number|undefined,chosen:string|undefined;
  const removed=new Set<string>();
  function update(text:string,current=false){
    for(const part of text.slice(0,1600).replace(/(\d),(?=\d{3}\b)/g,"$1").split(/[，。！？；\n]/)){
      const limit=part.match(/(?:预算|上限)(?:[为是设改成至下调降减提高到变更重新]+)?\s*(?:(?:人民币|[¥￥]|CNY)\s*(\d{1,10}(?:\.\d\d?)?)(?![\d.])|(\d{1,10}(?:\.\d\d?)?)\s*元)/i);
      if(limit&&!/假设|示例|原预算|如果|预算增加|预算减少/.test(part))budget=cents(limit[1]??limit[2]);
      if(!/比如|例如|如果|可能|假设|每人|每场|建议|至少|最多|约为|增加|新增|减少|补来/.test(part)){
        for(const [,n,unit] of part.matchAll(counts)){
          const slot=quantities.get(unit);
          if(!slot) quantities.set(unit,{now:number(n),previous:new Set()});
          else if(slot.now!==number(n)&&/改|调|减到|缩到|只有|只办|变为|总共|一共|最终|仍走|只剩/.test(part)){
            slot.previous.add(slot.now);
            slot.now=number(n);
            slot.previous.delete(slot.now);
          }
        }
      }
      const code=part.match(currency)?.[0];
      if(code&&!currency.test(part.replace(code,""))){
        const key=currencies[code]??code.toUpperCase();
        if(/取消|撤销|不选|不用|不再考虑|放弃/.test(part)){
          removed.add(key);
          if(chosen===key)chosen=undefined;
        }else if(/只留|只选|只租|保留|选定|确定采用|改用/.test(part)){
          chosen=key;
          removed.delete(key);
        }
      }
      if(!current&&part.length<=60&&updates.test(part)&&!/(?:不保存|不发送|不要复述|直接在聊天|原题|目录全名|版本号|搜索|检索)/.test(part))
        changes.push(turn+"."+part.trim());
    }
  }
  const catalogs=new Set(["hn_search","podcast_search","hf_search_models"]);
  // Match titles locally, never add arbitrary third-party text to a user
  // message. A title has to occur both in a successful read and in the
  // answer the user actually saw at that turn.
  const fold=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
  const titles=new Map<number,Set<string>>();
  let priorCatalog=false;
  for(const m of isFollowup?messages.slice(boundary):[]){
    if(m.role==="user"){turn++;update(m.text);continue;}
    if(!turn||m.role!=="assistant")continue;
    for(const call of (m.tools??[]).slice(0,12)){
      if(call.status!=="done"||!call.output||!available(call.name))continue;
      if(catalogs.has(call.name))priorCatalog=true;
      if(call.name==="hn_search"){
        const reply=fold(m.text);
        for(const hit of call.output.slice(0,1600).matchAll(/^- \[[^\]\n]+\] (.+?) \(\d{4}-\d\d-\d\d\)/gm)){
          const title=fold(hit[1]);
          if(title.length<8||!reply.includes(title))continue;
          const shown=titles.get(turn)??new Set<string>();
          shown.add(title);
          titles.set(turn,shown);
        }
      }
      evidence.push(...facts(turn,call.name,call.output.slice(0,1600),m.text));
    }
  }
  if(!catalogRequest&&!priorCatalog&&(!turn||(!evidence.length&&!changes.length)))return;
  update(input,true);
  const quotes=evidence.flatMap(f=>f.quote&&(!chosen||f.quote.base===chosen)&&!removed.has(f.quote.base)?[f.quote]:[]);
  const quote=quotes.length===1?quotes[0]:undefined;
  const difference=quote&&budget!==undefined?budget-quote.value:undefined;
  const financial=/预算|金额|差额|余额|余量|上限|报价|折合|租金|人民币|超支/.test(input);
  const lines=financial&&quote?["候选换算 "+quote.text+" ≈ "+money(quote.value)+"元"+
    (difference===undefined?"":"，按上限 "+money(budget!)+" 元"+(difference<0?"超出":"剩余")+money(Math.abs(difference))+"元")]:[];
  const revised=[...quantities].filter(([,slot])=>slot.previous.size);
  const discount=input.match(/(?:美元|欧元|英镑|日元|港币|加元|澳元)(?:账单|部分|金额|方案)?(?:减免|下调|降价|优惠)\s*(\d{1,2})%/);
  if(discount&&quotes.length===2&&quotes[0].base!==quotes[1].base&&/便宜|更低|较低|比较/.test(input)){
    const discounted=quotes.find(q=>q.base===currencies[discount[0].slice(0,2)]);
    const other=quotes.find(q=>q!==discounted);
    const raw=discounted?.text.match(/=(\d+(?:\.\d+)?) CNY/);
    if(raw&&other&&discounted){
      const changed=Math.round(Number(raw[1])*(100-Number(discount[1])));
      const delta=changed-other.value;
      if(Math.abs(delta)>1)lines.push("假设减免后的估算 "+discounted.base+" 折人民币"+money(changed)+"元，"+other.base+" 折人民币"+money(other.value)+"元，较低的是"+(delta>0?other.base:discounted.base)+"方案。");
    }
  }
  if(revised.length)lines.push("用户最近调整 "+revised.map(([unit,s])=>s.now+unit).join("、"));
  if(changes.length)lines.push("条件变化 "+JSON.stringify(changes.slice(-3)));
  const requested=input.match(/(?:第\s*([一二三四五六七八九十\d]+)\s*轮|首轮)[^，。、\n]{0,10}(?:原题|讨论|帖子|论坛)/);
  const sourceTurn=requested?number(requested[1]??"1"):0;
  // Project the location, never a third-party title or URL. Multiple candidates
  // in one cited list are fine. Do not choose between unrelated turns.
  const titleRequest = /原题|原标题|讨论题名|帖子标题|讨论标题/.test(input) &&
    !/(?:不要|无需|不必|不用|省略|别|不列|去掉|不再列|删去)[^，。；\n]{0,10}(?:原题|原标题|讨论题名|帖子标题|讨论标题)/.test(input);
  const citedTurn = sourceTurn || (titleRequest && titles.size === 1 ? [...titles.keys()][0] : 0);
  const original = titles.get(citedTurn);
  const titleRecap = !!original?.size && titleRequest && (historyOnlyReply(input) || /只用已有|仅用已有/.test(input));
  if (original?.size && titleRequest && (sourceTurn || titleRecap))
    lines.push("第"+citedTurn+"轮回答有"+original.size+"个可与讨论列表核对的题名。回到该轮原答逐字引用，不把摘录未列出当成题名缺失。");
  const verified=evidence.filter(f=>f.quote?financial&&f.quote!==quote&&quotes.includes(f.quote):true);
  if(verified.length&&/日期|降水|天气|版本|编号|标识|报价|汇率|金额|首轮|软件|模型|预算/.test(input))
    lines.push("历史回执 "+verified.slice(-4).map(f=>f.turn+"."+f.text).join("；"));
  if(!lines.length&&!catalogRequest&&!priorCatalog)return;
  // Inspect only explicit recap requests with unambiguous, previously read
  // values. A user requesting a new quote must not be bound to an old one.
  const summary=/已有|不查|不联网|不再检索|只根据|只依据|只用前/.test(input);
  const checkMoney=!!quote&&financial&&/(?:金额|报价|租金|人民币|预算|费用|上限)/.test(input);
  const mayRevise=titleRecap||summary&&(checkMoney||revised.length>0||priorCatalog)||catalogRequest;
  const inspect=(draft:string,reads:ReadonlySet<string>=new Set())=>{
    const issues:string[]=[];
    if(!mayRevise)return issues;
    if(priorCatalog||[...reads].some(name=>catalogs.has(name))){
      const claims=draft.split(/[。！？\n]/).filter(s=>!/(?:未|无法|不能|不知|并非|不是|不代表|仅凭|假设|若|如果|待核实|建议)/.test(s));
      if(claims.some(s=>/(?:节目|单集|帖子|文章|讨论|作者|该文|正文|原文|主持人|播客).{0,24}(?:声称|采用|提到|主张|认为|内容是|现成|讲述|聚焦|讨论了|介绍了|得出|基于|比对)/.test(s)))
        issues.push("检查来源归因。目录标题不能证明正文，自己设计的提问或方案不能归给作者");
      if(compact&&[...reads].some(name=>catalogs.has(name))&&!/最高|最低|排名|最多|最大|唯一性/.test(input)&&
         claims.some(s=>/(?:下载量|评论数|热度|分数|得分|人气|播放量|点赞数|关注数)(?:为|是)?(?:最高|最多)|排名第一|其余.{0,10}均为|其他结果都是/.test(s)))
        issues.push("删去未要求且没有逐项核实的排名和概括");
    }
    if (titleRecap && original && !reads.size && ![...original].some(t => fold(draft).includes(t)))
      issues.push("第"+citedTurn+"轮题名未匹配，回到可见的该轮回答逐字核对原题，不补造新标题");
    if(!summary)return issues;
    const mentions=[...draft.replace(/[*_]/g,"").matchAll(counts)];
    for(const [unit,slot] of revised){
      const values=mentions.filter(m=>m[2]===unit).map(m=>number(m[1]));
      if(!values.includes(slot.now)&&values.some(v=>slot.previous.has(v)))
        issues.push("检查是否误用了旧数量，用户最近调整为"+slot.now+unit);
    }
    if(!checkMoney||!quote)return issues;
    const numbers=draft.replace(/(\d),(?=\d{3}\b)/g,"$1").match(/\d+(?:\.\d+)?/g)??[];
    const has=(n:number)=>numbers.some(v=>cents(v)===Math.abs(n));
    if(/预算|上限/.test(input)&&budget!==undefined&&!has(budget))issues.push("核对最新预算或上限");
    if(/余量|余额|差额/.test(input)&&difference!==undefined&&!has(difference))issues.push("核对预算和折算金额的差额及方向");
    if(difference!==undefined&&difference!==0){
      if(/低于|高于|超出|超过/.test(draft)&&has(quote.value)&&has(budget!)){
        const relation=draft.replace(/[*_]/g,"").replace(/(\d),(?=\d{3}\b)/g,"$1").match(/([\d.]+)\s*元?\s*(?:[，,]\s*)?(?:明显|略|仍|已)?(低于|高于|超出|超过)\s*(?:预算|上限)?\s*[¥￥]?\s*([\d.]+)\s*元/);
        if(relation&&cents(relation[1])===quote.value&&cents(relation[3])===budget&&(relation[2]==="低于")!==(difference>0))issues.push("按已核实的金额和上限核对大小比较的方向");
      }
      for(const [,label,value] of draft.replace(/[*_]/g,"").replace(/(\d),(?=\d{3}\b)/g,"$1").matchAll(/(超支|超出预算|超预算|缺口|不足|尚余|剩余|结余|余额|余款|后余|还剩)(?:为|约|是|约为)?\s*[：:]?\s*[¥￥]?\s*(\d{1,10}(?:\.\d{1,2})?)\s*元/g)){
        if(cents(value)===Math.abs(difference)&&/超|缺口|不足/.test(label)!==(difference<0)){
          issues.push("按预算减折算金额核对差额方向，负数是超支，正数才是结余");
          break;
        }
      }
    }
    if(/人民币|折合/.test(input)&&!has(quote.value))issues.push("核对折合人民币金额");
    return issues;
  };
  return {brief:lines.join("\n").slice(0,600),mayRevise,inspect};
}

// Only an explicit new read in a follow-up can trigger a bounded second pass.
// A negative, hypothetical or delivery instruction wins over a retrieval verb.
export function requestsFreshRead(text:string) {
  if (!text.trim() || text.length>600) return false;
  const negative = /不要|不再|禁止|无需|不做新|(?<!区|分|识|判|鉴)别|(?:不(?:用|必|需|许|可|得|能)?|勿|无须)(?:再|要|去)?(?:查|搜|看|读|取|访问|调|联|上网|检索|打开|核实)/;
  const recap = /仅凭|(?:只|仅)(?:用|据|依|根|看|按|整)|(?:上|前)一?轮(?:的)?(?:查询|查到|结果)|已有(?:信息|证据|记录)|沿用最新|之前查/;
  const indirect = /[“”「」"\x60]|假设|示例|如何|怎么|能否|是否需要|如果|解释|为什么|翻译|改写|总结|复述/;
  const action = /创建|保存|导出|下单|投递|登录|订阅|监控|发送|推送|定时|代购|启动|写入文件/;
  // An explicit ban on side effects is compatible with a requested read.
  const request=text.replace(/(?:不|勿|禁止|无需|别)(?:要|可|再)?(?:发送|下单|推送|写入|投递|登录|加购|启动)(?:或(?:发送|写入|下单|投递|登录|加购))?/g,"");
  if (negative.test(text)||recap.test(text)||action.test(request)) return false;
  // Separate an explicit lookup from a subsequent explanation. Quoted,
  // negative, conditional and side-effect requests still veto the retry.
  const lead=request.split(/[，。；\n]/,1)[0].trim();
  const example=/[“”「」"\x60]|假设|示例|如果|如何|怎么|为何要查|为什么要查|不联网|避免|不允许|不希望|不要查|不能查/;
  if(!example.test(request)){
    // A specific document takes precedence over a later request to explain
    // or compare its contents. This does not authorize a broader search.
    if(!indirect.test(lead)&&/(?:查|读|打开|读取|看|检查|对照|查看|依据|用|从|与)\s*[\w.-]+\.(?:md|csv|txt)\b/i.test(lead))return true;
    const namedSource=/^(?:请|再|另|还)?(?:查|看|搜|找|核|读|取|回看|查看|比对|对照|检索|补|提取|结合|测|检查|探测|测试)|^(?:另|再)?(?:从|在).{1,30}(?:查|找|读|看|搜|取)/;
    if(/^(?:再|另|请)?(?:在|到|从|用|查|找|取)\s*(?:HF\b|Hugging\s?Face|pubmed|HN\b|V2EX|Hacker\s?News)/i.test(lead)&&!indirect.test(lead))return true;
    if(namedSource.test(lead)&&!indirect.test(lead)&&/汇率|兑人民币|日历|假期|春节|天气|温度|降水|节目|播客|归档|微信|仓库发布|告警来源|在线文档|https?:\/\//i.test(lead))return true;
    if(/^(?:请|再|另)?(?:用|从|在)?(?:arxiv|github|pypi|npm)(?:查|找|搜|检索|核对|看)/i.test(lead)||
       /^(?:按|以|用|取|结合|回看|查|请查|请按)?\d{4}-\d\d?-\d\d?.{0,32}(?:汇率|折人民币|换算|换成|对人民币|兑人民币)/.test(lead)||
       /^(?:另|再|请)?(?:查|搜|核|找|对照|比对|在|从|取|看)(?:一下)?\s*(?:Arbeitnow|Remotive|词表|知识库|arxiv|github|pypi|npm)/i.test(lead))return true;
  }
  if (indirect.test(text))return false;
  if(/^(?:用|从|按|根据|访问|打开|看|请看|浏览|请读)\s*https?:\/\/\S+/i.test(lead)&&/描述|分析|提炼|总结|原文|介绍|定位|对照|比较|核对|提取|读取|取一|读一|找出/.test(request))return true;
  if(/(?:对照|比对|核查|核对|再看|比较|检查|查看|查阅|补充|读取)(?:[^，。；\n]{0,20})(?:\d{1,2}月|npm|pypi|github|日历|账本|账单|月票|归档|邮件|在线文档|在线表格|简报|知识库|天气|汇率|\.md\b|\.csv\b|\.txt\b)/i.test(request))return true;
  return /(?:再|另|去|请|帮我|改|重|补|先|还|也|^|[，。；、\s])(?:查|搜|读|取|检索|回读|打开)|查询|搜索|查找|查看|核对|核实|检索|回读|(?:从|在|到)[^，。；\n]{1,30}(?:找|取|查|搜|读)|(?:查|读|打开|取|对照)\s*https?:\/\//.test(text);
}

// Keep the evidence projection for summaries but omit every executable
// definition when the user explicitly confines us to the conversation.
export function historyOnlyReply(text:string) {
  const direct=text.replace(/(\x60{3,}|~{3,})[\s\S]*?(?:\1|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"|\x60[^\x60\n]*\x60/gmu," ");
  if(/^(?:只|仅)(?:用|使用|依据|根据|基于)(?:已有|上轮|前一轮|之前)(?:的)?(?:信息|证据|记录|结果)[，。]不再(?:查询|检索)[，。]/.test(direct) &&
     !/另外查|另查|另搜|补查|改为查|随后查|保存到|发送给|写入文件|创建|上传|打开|启动|下单|发到|导出|执行工具/.test(direct.replace(/(?:已|离线|历史|以往)导出(?:的)?(?:资料|记录|数据)?|(?:与|和|及|对比)导出(?=项|内容|记录|版本|分|对比|区别|差异|结果)|(?:不|勿|禁止)创建/g,"")))return true;
  const confined = /^(?:只|仅)(?:用|使用|依据|根据|基于)(?:已有|上轮|前一轮|之前)(?:的)?(?:信息|证据|记录|结果)[，。]/.test(direct);
  const summary=confined?direct.replace(/解释|(?:不|勿|禁止)(?:做|加|再|要|可)?(?:订阅|修改|监控|推送)/g,""):direct;
  return /(?:只|仅)(?:用|使用|依据|根据|基于)(?:已有|前面|先前|之前|此前|上轮|前一轮|对话中)(?:的)?(?:信息|证据|记录|答复|结果|对话|讨论)|^(?:沿用最新约束[，,])?不再(?:查询|检索)[，。]/.test(direct) &&
    !/例如|假设|示例|解释|不是|不要只|并非|导出|创建|保存|另存|落盘|编辑|修改|写入文件|上传|启动|定时|提醒我|订阅|监控|工作区|打开|读文件|读取|再查一下|另查|另搜|另外查|补查|但是|除此之外|同时查|发送给|发到|推送|发邮件/.test(summary);
}

// A directory listing is not a receipt from the named domain. Only bind a
// read group on a direct request with an unambiguous source (or an adjacent
// transaction comparison). These hints neither add a tool nor authorize it.
export function readGroups(text:string,history:readonly ChatMessage[],sid:string,live:(name:string)=>boolean) {
  if(!requestsFreshRead(text)||historyOnlyReply(text)||/权限|配置|连接状态|入口|清单中|支持哪些|工具列表|当前可用|未授权|假如|暂不|无需/.test(text))return [];
  const groups:string[][]=[];
  const add=(...names:string[])=>{
    const granted=names.filter(live);
    if(granted.length&&!groups.some(g=>g.join("|")===granted.join("|")))groups.push(granted);
  };
  if(/(?:查|读|比对|对比|核对|比较|获取|检索|查看|取).{0,12}(?:npm|pypi)[^。\n]{0,45}(?:版本|许可|稳定|标签|包名)/i.test(text))add("package_info");
  if(/(?:查询|查|取|搜|看|读|核对|统计).{0,22}(?:账本|beancount).{0,12}(?:收支|净额|余额|净收入|汇总)/i.test(text))add("finance_summary");
  if(/(?:HF\b|Hugging\s?Face).{0,24}(?:模型|model)/i.test(text))add("hf_search_models");
  if(/(?:HN\b|Hacker\s?News).{0,6}(?:热榜|榜单|热门)/i.test(text))add("hn_top_stories");
  if(/(?:Apple\s*(?:健康|Health)|健康归档).{0,28}(?:统计区间|覆盖日期|概览|统计摘要)/i.test(text)&&!/明细|逐日|每天|每日|峰值|最高|最低|序列/.test(text))add("health_summary");
  if(/(?:Arbeitnow|Remotive)/i.test(text)&&/岗位|职位|工作|招聘/.test(text))add("jobs_public_search");
  if(/https?:\/\/\S+/i.test(text)&&!/快照|指纹|哈希|变更|etag|响应头/i.test(text)){
    if(/连通性|是否在线|是否可达|是否宕机|单次探测|站点可用性|响应(?:时长|时间|耗时|码)|时延|延迟|状态码|HTTP状态|(?:检查|探测|另测|测试).{0,90}可用性/.test(text))
      add("uptime_check");
    else if(/查|读|打开|查看|提取|摘取|核对|获取|取原文|浏览|(?:用|从)\s*https?:\/\//i.test(text))add("fetch_url");
  }
  if(/(?:再|另|补)(?:读|取|查|看)(?:一下)?(?:网页|页面)?正文/.test(text)&&
    history.at(-1)?.sessionId===sid&&history.at(-1)?.tools?.some(c=>c.name==="uptime_check"&&c.status==="done"&&live(c.name)))add("fetch_url");
  if(/(?:查|补|核实|查看|检索|取|读取|核对|看).{0,28}(?:天气|降水|气温)/.test(text))add("weather_forecast");
  if(/(?:查|补|核对|取|获取|看|\d{4}-\d\d?-\d\d?).{0,35}(?:汇率|兑人民币|折人民币|对人民币|换成美元)/.test(text))add("fx_rates");
  if(/(?:arxiv.{0,6}(?:找|查|搜|取|检索)|(?:查|找|取|搜|检索).{0,12}arxiv)/i.test(text))add("arxiv_search");
  if(/(?:查|核对|找|取).{0,10}(?:邮件|归档).{0,10}(?:发件人|寄件人|联系人)/.test(text))add("mail_search","mail_recent");
  if(/(?:找|查|检索|取).{1,24}(?:节目署名|播客|节目目录)/.test(text))add("podcast_search");
  if(/(?:在|从|查|搜|读|核|取|找).{0,10}(?:词表|笔记库|知识库|笔记中)/.test(text)&&!/\.(?:md|txt|csv)\b/i.test(text))add("notes_search","notes_read","notes_recent");
  if(/(?:查看|读取|读|比较|核对|对照|搜|查).{0,8}在线文档/.test(text))add("docs_read","docs_search");
  if(/(?:公共假期|公开假期|假期日历)|(?:ics|日历|日程|同一来源).{0,25}(?:假日|假期|安排|条目|日程|会议|天|元旦|春节|事件)/i.test(text)){
    add("calendar_search","calendar_upcoming");
  }
  if(/(?:从|查|搜|读|对照|查看|取|检索)(?:本地|一下)?(?:归档邮件|邮件归档|本地邮件|邮箱归档)/.test(text))
    add("mail_search","mail_recent");
  if(/(?:从|查|搜|读|对照|查看|取|检索)(?:本地|一下)?(?:[\p{Script=Han}]{0,8})?(?:微信归档|微信聊天)/u.test(text))
    add("wechat_search","wechat_recent");
  if(/(?:查|读|打开|读取|看|检查|对照|查看|依据|用|从|与)\s*[\w.-]+\.(?:md|csv|txt)\b/i.test(text))
    add("read_file");
  const previous=history.at(-1);
  if(!groups.length&&previous?.role==="assistant"&&previous.sessionId===sid&&
     /(?:对照|比对|再查|查一下|核对|再看).{0,12}(?:\d+月|上月|下月|同月).{0,18}(?:月票|支出|入账|交易|账单|实付|账款)/.test(text)&&
     !/支付宝|微信支付|beancount|其他平台|别的|另一|(?:\.csv|\.md)\b/i.test(text)){
    const domains=new Set((previous.tools??[]).filter(c=>c.status==="done"&&live(c.name)&&/^(?:alipay|finance)_(?:summary|transactions)$/.test(c.name)).map(c=>c.name.split("_")[0]));
    if(domains.size===1){
      const [domain]=domains;
      add(domain+"_transactions",domain+"_summary");
    }
  }
  return groups;
}
