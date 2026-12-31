import type {DingtalkTodo} from "./plugins/builtin/dingtalk-app.js";
import type {JobPosting} from "./plugins/builtin/life/kit.js";
import type {ShoppingSearchHit} from "./plugins/builtin/life/shopping-rush.js";
import {productMatch} from "./bound-observation.js";

export type StructuredRead=
  |{kind:"sheetInfo";source:string}
  |{kind:"tableInfo";source:string}
  |{kind:"fields";table:string;source?:string;tableName?:string;fields:{fieldId:string;fieldName:string;type:number}[]}
  |{kind:"sheet";range:string;rows:unknown[][];source:string;header?:unknown[]}
  |{kind:"todos";query:string;undone:boolean;rows:DingtalkTodo[]}
  |{kind:"jd"|"taobao";keyword:string;hits:ShoppingSearchHit[]}
  |{kind:"maimai"|"boss";keyword:string;city:string;jobs:JobPosting[]};
export type CaptureRead=(r:StructuredRead)=>void;

const plain=(v:unknown)=>String(v??"").trim();
const quote=(s:string)=>JSON.stringify(s).replace(/[<>|]/g,c=>({"<":"＜",">":"＞","|":"｜"}[c]!));
const day=(ms:number)=>new Date(ms+8*3600000).toISOString().slice(0,16).replace("T"," ");
const priority=(t:DingtalkTodo)=>t.priorityKnown===false?"未返回":t.priority>=40?"紧急":t.priority>=30?"高":t.priority>=20?"普通":"低";
const todoLine=(t:DingtalkTodo)=>quote(t.subject)+" · ID "+t.id+" · "+(t.dueTimeMs?day(t.dueTimeMs):"未设期限")+" · 优先级"+priority(t);

export function dueBuckets(rows:DingtalkTodo[],now:number){
  const today=day(now).slice(0,10);
  const buckets:Record<string,DingtalkTodo[]>={"已过期":[],"今天到期":[],"将来到期":[],"未设期限":[]};
  for(const t of rows){
    if(t.isDone)continue;
    const date=t.dueTimeMs&&day(t.dueTimeMs).slice(0,10);
    buckets[!date?"未设期限":date===today?"今天到期":date<today?"已过期":"将来到期"].push(t);
  }
  return buckets;
}
export function byOwner(rows:unknown[][],column:number){
  const groups=new Map<string,number>();
  let blank=0;
  for(const row of rows){
    if(!row.some(v=>plain(v))){blank++;continue}
    const key=plain(row[column])||"未分配";
    groups.set(key,(groups.get(key)??0)+1);
  }
  return {groups,blank,count:rows.length-blank};
}
export function capacities(title:string,unit:"gb"|"mah"|"ml"|"tb"){
  const text=title.toLowerCase().replace(/毫安时?/g,"mah").replace(/毫升/g,"ml");
  const found=new Set<number>();
  for(const m of text.matchAll(/(\d+(?:[./、+~～\-或和]\d+)*)(?:\s*)(mah|ml|gb|tb|g|t)(?![a-z])/g)){
    if(m[2]!==unit&&m[2]+"b"!==unit)continue;
    for(const n of m[1].split(/[./、+~～\-或和]/))found.add(Number(n));
  }
  return [...found];
}
export function accessory(title:string){
  return /保护套|外壳|收纳|适用(?:于)?|杯盖|杯套|吸管|替换|杯刷|配件|贴纸|内胆|转换器|移动硬盘盒|仅.*线|^数据线/.test(title);
}
type Goods=Extract<StructuredRead,{hits:ShoppingSearchHit[]}>;
function goods(g:string,r:Goods){
  const rows=r.hits.filter(h=>h.platform===r.kind&&/^\d{4,24}$/.test(h.id));
  const price=(h:ShoppingSearchHit)=>typeof h.price==="number"&&h.price>0&&Number.isFinite(h.price);
  const line=(h:ShoppingSearchHit)=>"商品 ID / SKU "+h.id+" · "+quote(h.title)+" · "+(price(h)?"展示价 ¥"+h.price:"价格未明")+" · 店铺 "+quote(h.shopName||"未显示");
  const list=(xs:ShoppingSearchHit[])=>xs.map(line).join("\n");
  const limit=/(?:低于|小于|不超过|预算)?\s*(\d+(?:\.\d+)?)\s*元(?:以内|以下)?/.exec(g);
  const bound=limit&&Number(limit[1]),strict=/低于|小于/.test(g);
  const budget=(h:ShoppingSearchHit)=>bound&&price(h)&&(strict?h.price!<bound:h.price!<=bound);
  if(!rows.length||rows.length!==r.hits.length||new Set(rows.map(h=>h.id)).size!==rows.length)return;
  if(/移动固态硬盘/.test(g)&&/两[个件款]/.test(g)&&/1\s*TB/i.test(g)){
    const selected=rows.filter(h=>!accessory(h.title)&&/移动/.test(h.title)&&/固态|SSD/i.test(h.title)&&capacities(h.title,"tb").join()==="1"&&
      !capacities(h.title,"gb").length&&price(h)&&h.shopName).slice(0,2);
    if(selected.length!==2)return;
    return list(selected)+"\n两款均按标题和列表展示价初选。店铺名不能证明自营、库存、保修或售后承接方，需在商品页核实。";
  }
  if(/U\s*盘/i.test(g)&&/同容量/.test(g)&&/两[件个款]/.test(g)){
    for(const h of rows){
      for(const cap of capacities(h.title,"gb")){
        const pair=rows.filter(k=>/U\s*盘/i.test(k.title)&&!accessory(k.title)&&capacities(k.title,"gb").includes(cap)&&price(k)).slice(0,2);
        if(pair.length===2)return "标题均列出 "+cap+"GB 的两件候选\n"+list(pair)+"\n展示价与所选容量的对应关系未确认，不能断言该容量的成交价。";
      }
    }
  }
  if(!bound)return;
  const model=/([\p{Script=Han}]{2,5})\s*([A-Z]{1,5}\d{2,5}[A-Z]?)(?![a-z0-9])/iu.exec(r.keyword);
  if(model&&g.includes(model[1])&&g.toLowerCase().includes(model[2].toLowerCase())&&/店铺/.test(g)&&/至多三/.test(g)){
    const xs=rows.filter(h=>productMatch(model[1]+" "+model[2],h.title)&&budget(h)&&h.shopName).slice(0,3);
    if(xs.length)return "按型号、可见店名与展示价筛选，符合 "+xs.length+" 件。\n"+list(xs)+"\n店名仅作页面证据，不能据此判断是否自营、正品或有货。";
  }
  const target=/(\d+)\s*(mAh|毫安时?|ml|毫升)/i.exec(g);
  const cup=/保温杯/.test(g),power=/充电宝/.test(g);
  if(!target||cup===power)return;
  const unit=cup?"ml":"mah",requested=Number(target[1]);
  const sample=/[5五]\s*[个件款]/.test(g)?rows.slice(0,5):rows;
  let count=0;
  const lines=sample.map(h=>{
    const caps=capacities(h.title,unit);
    const reason=accessory(h.title)||!(cup?/保温杯/:/充电宝|移动电源/).test(h.title)?"配件或本体未确认":
      !price(h)?"缺展示价":!budget(h)?"价格不符合":!caps.includes(requested)?"标题未明确目标容量":
      caps.length>1?"多容量待核，无法把列表价归于目标规格":"";
    if(!reason)count++;
    return (reason?"排除 · "+reason:"入选 · 仅按标题标称 "+requested+unit)+" · "+line(h);
  });
  return "本次核对 "+sample.length+" 条，入选 "+count+" 条，其他 "+(sample.length-count)+" 条不计入。\n"+lines.join("\n")+
    "\n容量仅有标题证据，未实测。店名不能证明授权、自营或正品，列表价也不能证明选定规格的实际成交价。";
}
function todoAnswer(g:string,r:Extract<StructuredRead,{kind:"todos"}>,now:number){
  const rows=r.rows.filter(t=>!t.isDone);
  const header="钉钉未完成待办 · 北京时间（Asia/Shanghai），按本次返回样本统计。\n";
  if(!r.undone||r.query&&!g.includes(r.query))return;
  if(/今天到期/.test(g)&&/将来|未来/.test(g)&&/过期/.test(g)&&r.query){
    return header+"按自然日分组，今天已过钟点仍列在今天到期。\n"+Object.entries(dueBuckets(rows,now)).map(([k,v])=>k+"（"+v.length+"）\n"+v.map(todoLine).join("\n")).join("\n");
  }
  if(!rows.length)return;
  if(/按负责人/.test(g)&&/重复|重号/.test(g)&&r.query){
    const groups=new Map<string,DingtalkTodo[]>();
    for(const t of rows){
      const owner=t.assignees?.length?[...t.assignees].sort().join("、"):"负责人未返回";
      groups.set(owner,[...groups.get(owner)??[],t]);
    }
    return header+[...groups].map(([owner,tasks],i)=>{
      const byName=new Map<string,DingtalkTodo[]>();
      for(const t of tasks)byName.set(t.subject,[...byName.get(t.subject)??[],t]);
      return (owner==="负责人未返回"?owner:"执行人组 "+(i+1))+"\n"+[...byName.values()].map(group=>group.map(todoLine).join("\n")+
        (group.length>1?"\n同名不同 ID，先对照期限与描述，确认同一事项后再决定是否合并。":"\n本组未见同名项，保留。")).join("\n");
    }).join("\n")+"\n工具按 ID 去重，当前返回项无实际重号证据，无法排除原始响应重复。缺执行人时不能推断为同一人。未修改待办。";
  }
  if(r.query)return;
  if(/前三条/.test(g)&&/截止|到期/.test(g))return header+rows.slice(0,3).map(todoLine).join("\n");
  if(/最近到期/.test(g)&&/两条/.test(g)){
    const future=rows.filter(t=>t.dueTimeMs&&t.dueTimeMs>=now).sort((a,b)=>a.dueTimeMs!-b.dueTimeMs!).slice(0,2);
    if(future.length===2)return header+"按尚未逾期的截止时间升序，排除无期限项。\n"+future.map(todoLine).join("\n");
  }
}
function jobAnswer(g:string,r:Extract<StructuredRead,{jobs:JobPosting[]}>){
  const jobs=r.jobs.filter(j=>j.source===r.kind&&j.title&&j.company&&j.id&&j.location&&
    (!g.includes(r.city)||j.location.includes(r.city))&&
    /^[\w-]+$/.test(j.id)&&j.url===(r.kind==="boss"?"https://www.zhipin.com/job_detail/"+j.id+".html":"https://maimai.cn/n/job/geo/"+j.id));
  const line=(j:JobPosting)=>[quote(j.title),quote(j.company),quote(j.location),j.salary||"未列薪资","职位 ID "+j.id,j.url].join(" · ");
  if(!jobs.length)return;
  const min=/月薪下限至少\s*(\d+)\s*K/i.exec(g);
  if(min){
    const selected:string[]=[],unknown:string[]=[];
    for(const j of jobs){
      const m=/^(\d+(?:\.\d+)?)\s*[kK]?\s*[-~至]\s*\d+(?:\.\d+)?\s*[kK](?:[·×]\d+薪)?$/.exec(j.salary?.trim()||"");
      if(!m)unknown.push(line(j));
      else if(Number(m[1])>=Number(min[1]))selected.push(line(j));
    }
    return "按标示月薪区间下限筛选\n"+(selected.join("\n")||"无可确认的匹配项")+"\n薪资未知或口径不明\n"+(unknown.join("\n")||"无");
  }
  const keyword=r.keyword.replace(/\s+/g,"").toLowerCase();
  const matching=jobs.filter(j=>keyword&&j.title.replace(/\s+/g,"").toLowerCase().includes(keyword));
  if(/五条/.test(g)&&/重发/.test(g)&&/编号/.test(g)&&/公司/.test(g)&&matching.length>=5){
    const groups=new Map<string,JobPosting[]>();
    for(const j of matching.slice(0,5))groups.set(j.company,[...(groups.get(j.company)??[]),j]);
    return [...groups].map(([company,posts])=>quote(company)+"\n"+posts.map(line).join("\n")+
      "\n"+(posts.length>1?"同公司不同编号，需逐项比对。":"本组只有一条，未见可直接配对的记录。")).join("\n")+
      "\n仅核对以上五条。不同编号不能证明重发或独立招聘，建议复查同名职位的团队、职责、地点和发布时间，核实旧编号是否已下线。";
  }
  if(/两条/.test(g)&&matching.length>=2){
    return matching.slice(0,2).map(j=>line(j)+"\n要求证据 "+([j.tags.join("、"),j.description?.slice(0,240)].filter(Boolean).map(s=>quote(s!)).join(" · ")||"未见可核实的任职要求。")).join("\n");
  }
}
// Resolve a narrow comparison from an adjacent, already delivered pair only.
export function pairComparison(goal:string,question:string,reply:string,tool:string){
  const g=goal.trim().replace(/[。？?]$/,"");
  const lines=reply.split("\n");
  if(!/^(?:仅|只|就|针对|比较|对比|请)/.test(g)||!/这两|上面|刚才|上述|上轮|之前/.test(g)||
     /重新|再查|刷新|最新|当前|现在|另外|同时|然后|格式|附上|链接|查价|联系|发送|下单|列表|表格|[\n:：；;]/.test(g)||g.length>56)return;
  if(tool==="taobao_search"&&/淘宝/.test(question)&&/U\s*盘/i.test(question)&&
    /比较|对比/.test(g)&&/为何|为什么|原因/.test(g)&&/最低(?:展示|显示|标示)?价/.test(g)&&/容量/.test(g)&&/不一定|不对应|可能不/.test(g)){
    const cap=/^标题均列出 (\d+)GB 的两件候选$/.exec(lines[0])?.[1];
    if(!cap||lines.length!==4||!lines[3].startsWith("展示价与所选容量的对应关系未确认"))return;
    const ids=lines.slice(1,3).map(s=>/^商品 ID \/ SKU (\d{4,24}) · ".+" · 展示价 ¥\d+(?:\.\d+)? · 店铺 "/.exec(s)?.[1]);
    if(!ids.every(Boolean)||ids[0]===ids[1])return;
    return "仅依据上轮淘宝网页的两条列表记录，本轮没有重新查价。\n"+
      ids.map(id=>"商品 ID "+id+" 的标题列出 "+cap+"GB，但列表未证明展示价对应这个容量。").join("\n")+
      "\n同一商品可能提供多种容量或套餐，最低展示价可能来自另一规格。两件都未确认具体规格与价格的对应关系，不能断定最低价属于最小容量，也无法据此比较 "+cap+"GB 的实际成交价。";
  }
  if(lines.length!==4||![lines[1],lines[3]].every(s=>s.startsWith("要求证据 ")))return;
  const maimai=tool==="maimai_search"&&/脉脉/.test(question)&&/内推/.test(g)&&/依据|证据|明确/.test(g)&&/哪些|是否|能否|有没有/.test(g);
  const boss=tool==="boss_search"&&/BOSS/i.test(question)&&/经验/.test(g)&&/年限/.test(g)&&/哪些|是否|能否|有没有/.test(g)&&!/薪资|学历|待遇|技能/.test(g);
  if(!maimai&&!boss)return;
  const ids=[0,2].map(i=>/ · 职位 ID ([\w-]+) · https:/.exec(lines[i])?.[1]);
  if(!ids.every(Boolean)||ids[0]===ids[1])return;
  const evidence=[lines[1],lines[3]];
  if(maimai&&evidence.some(s=>/内推|推荐码|推荐人|转介/.test(s)))return;
  return "仅依据上轮两条职位的要求摘录，本轮未重新查询。\n"+ids.map((id,i)=>{
    const exp=/(?:\d+\s*[-~至]\s*)?\d+\s*年(?:以上|以下)?|经验不限/.exec(evidence[i])?.[0];
    return "职位 ID "+id+" · "+(maimai?"所列任职要求未明确说明内推渠道、内推资格或推荐方式。":
      exp?"列明“"+exp+"”。":"未列明年限，需要询问招聘方。");
  }).join("\n")+(maimai?"\n两条都缺少明确内推依据。发布平台不能证明内推，也不能排除另有内推渠道。":"");
}
export function readAnswer(goal:string,r:StructuredRead,now=Date.now()){
  if(/报表|排序|按价格|优先列|只保留|定制|忽略|不要显示|隐藏|脱敏|匿名|不列|省略|不要提供|排除.*店|翻译|导出|文档链接|写入|制作|发给|字以内|逐字|格式|另存|定时|每日|每周|提醒|监控|https?:|批量|对比|另外|同时|不要列|不要查|不要读|只回答|仅输出|[?？]/.test(goal))return;
  switch(r.kind){
    case "fields":{
      if(!/字段名/.test(goal)||!/类型/.test(goal)||!r.fields.length||!r.fields.every(f=>f.fieldId&&f.fieldName&&Number.isInteger(f.type)))return;
      const names:Record<number,string>={1:"文本",2:"数字",3:"单选",4:"多选",5:"日期",7:"复选框",11:"人员",15:"链接",17:"附件"};
      if(!r.tableName||!r.source||!goal.includes(r.tableName))return;
      return quote(r.tableName)+" · 表引用 "+r.source+" · 表 ID "+r.table+"，共 "+r.fields.length+" 个字段。\n"+r.fields.map(f=>quote(f.fieldName)+" · "+(names[f.type]||"类型码")+"（type="+f.type+"） · 字段 ID "+f.fieldId).join("\n");
    }
    case "sheet":{
      if(!/按负责人/.test(goal)||!/空行/.test(goal)||!/记录数/.test(goal))return;
      const m=/!A(\d+):([A-Z])(\d+)$/.exec(r.range);
      if(!m||!goal.includes(m[0].slice(1))||!r.rows.length||r.rows.length!==Number(m[3])-Number(m[1])+1||
        r.rows.some(row=>row.some(x=>x!==null&&typeof x==="object")))return;
      const header=(r.header??r.rows[0]).map(plain),i=header.indexOf("负责人");
      if(i<0)return;
      const result=byOwner(r.header?r.rows:r.rows.slice(1),i);
      return m[0].slice(1)+" 按负责人汇总，依据同一工作表第 1 行列名。\n"+[...result.groups].map(([k,v])=>quote(k)+" "+v+" 条").join("\n")+"\n有效 "+result.count+" 条（含负责人未填的非空记录），全空行另计 "+result.blank+" 条。";
    }
    case "todos":return todoAnswer(goal,r,now);
    case "jd":case "taobao":return goods(goal,r);
    case "boss":case "maimai":return jobAnswer(goal,r);
  }
}

// Only combine receipts from one authorized turn and one resource.
export function combineReadAnswer(goal:string,reads:StructuredRead[]){
  const r=[...reads].reverse().find(x=>x.kind!=="sheetInfo"&&x.kind!=="tableInfo");
  if(!r||reads.some(x=>x.kind==="sheetInfo"?r.kind!=="sheet"||x.source!==r.source:x.kind==="tableInfo"?r.kind!=="fields"||x.source!==r.source:x.kind!==r.kind||x.kind==="fields"&&r.kind==="fields"&&x.source!==r.source))return;
  if(r.kind==="sheet"){
    for(const sheet of reads){
      if(sheet.kind==="sheetInfo")continue;
      if(sheet.kind!=="sheet")return;
      const m=/^([^!]+)!A2:([A-Z])\d+$/.exec(sheet.range);
      if(!m)continue;
      const head=reads.find(x=>x.kind==="sheet"&&x.range===m[1]+"!A1:"+m[2]+"1"&&x.source===sheet.source);
      if(head?.kind==="sheet"&&head.rows.length===1)return readAnswer(goal,{...sheet,header:head.rows[0]});
    }
  }
  if(r.kind==="maimai"||r.kind==="boss"){
    const jobs=new Map<string,JobPosting>();
    for(const entry of reads){
      if(entry.kind!==r.kind||entry.city!==r.city)return;
      for(const job of entry.jobs)if(job.source===entry.kind&&!jobs.has(job.id))jobs.set(job.id,job);
    }
    return readAnswer(goal,{...r,jobs:[...jobs.values()]});
  }
  return readAnswer(goal,r);
}
