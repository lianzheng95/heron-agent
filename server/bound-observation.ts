import type {DingtalkTodo} from "./plugins/builtin/dingtalk-app.js";
import {scopeKey,type Sample,type ObservationRow} from "./observation-delta.js";
import type {ObservationRead} from "./local-observation.js";
import type {ShoppingSearchHit} from "./plugins/builtin/life/shopping-rush.js";
import type {JobPosting} from "./plugins/builtin/life/kit.js";

// Narrow, read-only plans. The caller still enforces enabled tools and the
// configured resource. Never infer a destination or extract an ID from prose.
export function boundPlan(goal:string):ObservationRead|undefined{
  if(/https?:|[\r\n]|发邮件|发送给|下单|购买|除外|阈值|低于|超过|跌破|高于|涨幅|降幅|关键词|只提醒|不要查|不要读取|不要跟踪|写入|新增文件|分析(?!岗位|师岗位)|推荐|筛选|汇总|总结|审批后|请审批|修改计划|同时|另外/.test(goal))return;
  const text=goal.replace(/\s+/g,"");
  const matches=(re:RegExp)=>re.test(text);
  if(matches(/飞书文档/)&&matches(/(?:观察|追踪|跟踪|监测)(?:飞书文档)?《[^《》]{1,80}》的审批结论(?:和|与)未完成项/))
    return {name:"feishu_doc",args:{action:"blocks"}};
  const range=/\b([A-Z])2:([A-Z])([2-9]|[1-4]\d|50)\b/i.exec(goal);
  if(range&&matches(/飞书电子表格/)&&matches(/里程碑编号/)&&matches(/日期变动|到期日变化/)&&
     range[1]==="A"&&range[2]>="C"&&range[2]<="H"&&!matches(/仅(?:限|读)|只读[A-Z]|其他列|负责人|工时/))
    return {name:"feishu_sheet",args:{action:"read",range:"A1:"+range[2]+range[3]}};
  const todo=/(?:跟踪|观察|追踪|监测)([\p{L}\d_-]{1,30}?)未完成待办/u.exec(text);
  if(todo&&matches(/钉钉/)&&matches(/新增/)&&matches(/截止时间前移|到期日提前/)&&
     !matches(/优先级|按负责人|延期|逾期|推迟|标题变更|分组|发送到/))
    return {name:"dingtalk_todos",args:{query:todo[1],onlyUndone:true,limit:30}};
  const product=/(?:观察|追踪|跟踪|监测)(?:首轮|首次)(?:确定|确认|选定)的(?:(?:京东|淘宝)(?:网页)?)?([\p{L}\d +.-]{2,36}?)\s*商品/u.exec(goal);
  const jd=matches(/京东/),tb=matches(/淘宝/);
  if(product&&jd!==tb&&matches(/价格|标价/)&&matches(/商品ID|SKU/i)&&!matches(/指定|店铺|多件|批量|优惠券|折扣|到手价|[0-9]{7,}|加购|抢购/))
    return {name:jd?"jd_search":"taobao_search",args:{keyword:product[1].trim(),limit:12}};
  const job=/(?:跟踪|观察|监测|追踪)BOSS直聘(?:的)?(北京|上海|广州|深圳|杭州|成都|南京|武汉)([\p{L}\d+.#-]{2,22}?)岗位/iu.exec(text);
  if(job&&matches(/职位ID/)&&matches(/薪资区间/)&&!matches(/经验|投递|简历|学历|在招|重发/))
    return {name:"boss_search",args:{keyword:job[2],city:job[1]}};
}
export const boundReader=(name:string)=>["feishu_doc","feishu_sheet","dingtalk_todos","jd_search","taobao_search","boss_search"].includes(name);
const clean=(s:string)=>s.trim().toLowerCase().replace(/\s+/g,"");
const okText=(s:string)=>!!s.trim()&&!/[\r\n\t\u0000-\u001f]/.test(s)&&s.length<=200;
const q=(x:unknown)=>JSON.stringify(x);
// Keep a scope sentinel so a successful empty result differs from a failed
// fetch. Never treat absence from a page as task completion.
// Long opaque task IDs can be removed by the secret filter on persistence.
export function todoKey(account:string,id:string){
  return "todo-"+scopeKey(q(["dingtalk",account,id])).slice(0,24);
}
export function todoSample(account:string,query:string,todos:DingtalkTodo[],complete:boolean):Sample|undefined{
  if(!account||!query||!complete||todos.length>30)return;
  const items:ObservationRow[]=[{key:"#scope",value:query}];
  for(const row of todos){
    const key=todoKey(account,row.id);
    if(row.isDone||!/^[-a-zA-Z0-9_]{1,160}$/.test(row.id)||!okText(row.subject)||
       !Number.isSafeInteger(row.dueTimeMs??0)||items.some(i=>i.key===key))return;
    items.push({key,value:row.dueTimeMs??0,stamp:row.subject});
  }
  return {kind:"membership",scope:scopeKey(q(["dingtalk",account,query,"undone"])),items};
}
export function addedOrEarlier(sample:Sample,before:Sample){
  return sample.items.slice(1).some(r=>{
    const old=before.items.find(o=>o.key===r.key);
    return !old||Number(r.value)>0&&Number(old.value)>Number(r.value);
  });
}
export function approvalSample(id:string,blocks:{blockId:string;text:string}[]):Sample|undefined{
  const active=blocks.filter(b=>b.text.trim());
  const headings=active.filter(b=>/^#{0,2}\s*(?:审批)?结论[：:]?\s*$/.test(b.text.trim()));
  if(headings.length!==1||!active.length)return;
  const start=active.indexOf(headings[0])+1;
  const body=active.slice(start);
  const end=body.findIndex(b=>/^#/.test(b.text));
  const conclusion=body.slice(0,end<0?body.length:end);
  const tasks=active.filter(b=>/^\s*[-*]\s*\[[ xX]\]/.test(b.text));
  if(!conclusion.length||!tasks.length)return;
  const open=tasks.filter(b=>/\[ \]/.test(b.text));
  const selected=[...conclusion,...open];
  if(selected.length>18||selected.some(b=>!okText(b.text)||!b.blockId))return;
  return {kind:"status",scope:scopeKey("approval:"+id),items:[
    {key:"标题",value:active[0].text.replace(/^#+\s*/,""),stamp:active[0].blockId},
    ...selected.map((b,i)=>({key:i<conclusion.length?"审批结论"+(i+1):"未完成项"+(1+i-conclusion.length),value:b.text,stamp:b.blockId}))
  ]};
}
export function milestoneSample(token:string,range:string,rows:unknown[][]):Sample|undefined{
  const width=/!A1:([A-H])(\d+)$/.exec(range);
  if(!width||!rows.length||rows.length!==Number(width[2]))return;
  const header=rows[0].map(v=>String(v??"").trim());
  const id=header.indexOf("里程碑编号"),date=header.findIndex(h=>/^(到期日|日期|截止日期)$/.test(h));
  if(id<0||date<0||id===date)return;
  const items:ObservationRow[]=[];
  for(const [i,row] of rows.entries()){
    if(!i||row.every(v=>!String(v??"").trim()))continue;
    const key=String(row[id]??"").trim(),value=String(row[date]??"").trim();
    if(!/^[\p{L}\d_-]{1,70}$/u.test(key)||!/^\d{4}-\d\d-\d\d$/.test(value)||!Number.isFinite(Date.parse(value))||
      new Date(value).toISOString().slice(0,10)!==value||items.some(r=>r.key===key))return;
    items.push({key,value,stamp:String.fromCharCode(65+date)+(i+1)});
  }
  if(items.length)return {kind:"status",scope:scopeKey(q(["milestone",token,range])),items};
}
export function productMatch(keyword:string,title:string){
  const text=clean(title);
  if(/保护套|替换带|表带|腕带|鼠标垫|收纳包|贴膜|充电线|脚贴|适用(?:于)?|配件|保护膜|保护壳|充电底座/.test(text))return false;
  const parts=keyword.toLowerCase().match(/[\p{Script=Han}]+|[a-z]+[0-9]+[a-z]*|[a-z]+|\d+/gu);
  return !!parts?.length&&parts.every(p=>text.includes(p)&&(!/\d/.test(p)||new RegExp(p+"(?![a-z0-9])","i").test(text)));
}
export function productSample(platform:string,keyword:string,hits:ShoppingSearchHit[],account=""):Sample|undefined{
  const items:ObservationRow[]=[];
  for(const h of hits){
    if(h.platform!==platform||!/^\d{4,24}$/.test(h.id)||!okText(h.title)||items.some(x=>x.key===h.id))return;
    items.push({key:h.id,value:h.price&&Number.isFinite(h.price)&&h.price>0?h.price:"未显示价格",stamp:h.title,
      link:h.inStockHint===false?"页面提示无货":"未见明确无货提示，实际库存未知"});
  }
  if(items.length)return {kind:"price",scope:scopeKey(q([account,platform,keyword])),items};
}
export function jobSample(keyword:string,city:string,jobs:JobPosting[]):Sample|undefined{
  const items:ObservationRow[]=[];
  for(const j of jobs){
    if(j.source!=="boss"||!j.location.includes(city)||!clean(j.title).includes(clean(keyword))||
       !/^[\w-]+$/.test(j.id)||j.url!=="https://www.zhipin.com/job_detail/"+j.id+".html")continue;
    items.push({key:j.id,value:j.salary||"未披露",stamp:j.company+" · "+j.title+" · "+j.location,link:j.url});
  }
  if(items.length)return {kind:"membership",scope:scopeKey(q(["boss",keyword,city])),items};
}
export function selectBound(call:ObservationRead,goal:string,s:Sample,old?:Sample):Sample|undefined{
  if(old&&s.scope!==old.scope)return;
  if(call.name==="feishu_doc"){
    const title=/《([^《》]+)》/.exec(goal)?.[1];
    return title&&s.items[0]?.value===title?s:undefined;
  }
  if(call.name!=="jd_search"&&call.name!=="taobao_search")return s;
  const key=old?.items[0]?.key;
  const item=key?s.items.find(r=>r.key===key):s.items.find(r=>typeof r.value==="number"&&productMatch(String(call.args.keyword),r.stamp??""));
  if(!item&&key&&s.items.length)return {...s,items:[{key,value:"本次列表未找到，不能推断缺货",stamp:old!.items[0].stamp}]};
  if(!item||typeof item.value!=="number"||!productMatch(String(call.args.keyword),item.stamp??""))return;
  return {...s,items:[{...item,value:"¥"+item.value+" · "+item.link}]};
}
export function boundLines(call:ObservationRead,s:Sample,old?:Sample):string[]|undefined{
  const lines:string[]=[];
  const before=new Map(old?.items.map(r=>[r.key,r]));
  if(call.name==="dingtalk_todos"){
    if(s.kind!=="membership"||s.items[0]?.key!=="#scope"||s.items[0].value!==call.args.query)return;
    const show=(n:string|number)=>n?new Date(Number(n)+28800000).toISOString().slice(0,16).replace("T"," "):"无期限";
    lines.push("企业待办 · 仅未完成 · 查询 "+q(s.items[0].value)+" · 共 "+(s.items.length-1)+" 条 · 截止时间按北京时间");
    before.delete("#scope");
    for(const r of s.items.slice(1)){
      const prev=before.get(r.key);
      before.delete(r.key);
      const state=!old?"基线":!prev?"新增到本次列表":r.value===prev.value?"截止时间未变":
        (Number(r.value)>0&&Number(r.value)<Number(prev.value)?"截止时间前移":"其他期限变动")+"，原 "+show(prev.value);
      lines.push("本地编号 "+r.key+" "+q(r.stamp)+" · "+show(r.value)+" · "+state);
    }
    if(before.size)lines.push("本轮未见 "+[...before.keys()].join("、")+"，无法确认是否完成。");
    return lines.join("\n").length<=3500?lines:undefined;
  }
  if(call.name==="feishu_sheet")lines.push("核对里程碑日期，首行为列名，依据 "+call.args.range);
  if(call.name==="feishu_doc"&&!s.items.some(r=>r.key.startsWith("未完成项")))lines.push("未完成勾选项 0 条。");
  for(const row of s.items){
    const last=before.get(row.key);
    before.delete(row.key);
    const change=!old?"基线":!last?"新增到本次样本":last.value===row.value?"未变":
      (call.name==="feishu_sheet"?(last.value>row.value?"提前":"延后"):"变化")+"，前值 "+q(last.value);
    const label=call.name==="boss_search"?"职位 ID "+row.key+" "+q(row.stamp)+" 薪资":
      s.kind==="price"?"固定商品 ID / SKU "+row.key+" "+q(row.stamp)+" 网页展示价":row.key+"（"+row.stamp+"）";
    lines.push(label+" "+q(row.value)+" · "+change);
  }
  for(const row of before.values())lines.push(q(row.key)+" 本次未出现，前值 "+q(row.value)+"，不推断删除。");
  if(call.name==="boss_search")lines.push("首次见到的职位编号不能单独证明实际发布日期。");
  if(s.kind==="price")lines.push("只读搜索列表，未核实具体规格成交价。");
  return lines.join("\n").length<=3600?lines:undefined;
}
