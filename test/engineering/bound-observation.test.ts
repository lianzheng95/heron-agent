import test from "node:test";
import assert from "node:assert/strict";
import {approvalSample,todoSample,boundPlan,milestoneSample,productSample,productMatch,selectBound,jobSample} from "../../server/bound-observation.js";
import {redactSecrets} from "../../server/redact.js";
import {compareSample,type Sample} from "../../server/observation-delta.js";
import {observationProgram} from "../../server/local-observation.js";
import {dailyObservationBrief,requestsObservation} from "../../server/scheduled-observation.js";
import {blockSearch,searchBlocked,resetSearchBlock} from "../../server/plugins/builtin/life/search-cooldown.js";
import {byOwner,dueBuckets,capacities,pairComparison,combineReadAnswer,readAnswer} from "../../server/structured-reads.js";
import {feishuReadDefaults} from "../../server/feishu-tools.js";
import {fetchDingtalkTodos} from "../../server/plugins/builtin/dingtalk-app.js";

function execute(goal:string,raw:Sample,before?:Sample){
  const call=boundPlan(goal)!;
  const log={tool:"schedule_observation",scheduleId:"plan",triggeredAt:"2026-01-01T00:00:00Z",localTrigger:"2026-01-01 08:00:00",
    timeZone:"Asia/Shanghai",offsetMinutes:480,storage:"verified_task_summary",
    previous:before?{taskId:"prev",finishedAt:"2025-12-31T00:00:00Z",summary:"记录",clipped:false}:null};
  const p=observationProgram(goal,[call.name],log,before)!;
  assert(p);
  const sample=p.select(call.name,raw)!;
  assert(sample);
  const delta=compareSample(sample,before),decision=p.decision(call.name,sample,delta);
  const step=p.advance(call,{sample,delta,decision});
  assert(step&&"summary" in step);
  assert(p.accept(step.summary,decision,1));
  assert(!p.accept(step.summary+"!",decision,1));
  assert.equal(step.summary.startsWith("【仅记录】"),decision!=="changed");
  return {sample,decision,summary:step.summary};
}
test("observing a decision does not authorize approval, outbound delivery or a file",()=>{
  const brief="观察《发布单》的审批结论和未完成项，记录变更前后文本。只有变化才在本地提醒，不要外发。只用飞书文档。";
  const prompt="请创建一项启用的每日定时任务。"+brief;
  assert.equal(dailyObservationBrief(prompt),brief);
  for(const more of ["另需审批","审批后发送给同事","生成文件","每次提醒"])assert(!requestsObservation(prompt+more));
  const sample=(verdict:string)=>approvalSample("doc",["# 发布单","- [ ] 核对","## 结论",verdict].map((text,i)=>({blockId:"L"+(i+1),text})))!;
  const first=execute(brief,sample("等待"));
  assert.equal(first.decision,"baseline");
  assert.equal(execute(brief,sample("等待"),first.sample).decision,"unchanged");
  const next=execute(brief,sample("已复核"),first.sample);
  assert.equal(next.decision,"changed");assert.match(next.summary,/L4.*已复核.*等待/);
  assert(!selectBound(boundPlan(brief)!,brief.replace("发布单","另一个"),first.sample));
  assert(!approvalSample("doc",[{blockId:"1",text:"无结论"}]));
});
test("read defaults retain sheet and scope, compare by ID ignoring order",async()=>{
  const goal="跟踪里程碑页 A2:D4 的日期变动，按里程碑编号报告提前、延后与新增。只用飞书电子表格。";
  const head=["里程碑编号","负责人","到期日","验收"];
  const one=["A","甲","2027-03-05","乙"],two=["B","","2027-03-06","甲"];
  const raw=[head,one,[],two];
  const sample=milestoneSample("sheet","tab!A1:D4",raw)!;
  const first=execute(goal,sample);
  assert.equal(execute(goal,milestoneSample("sheet","tab!A1:D4",[head,two,[],one])!,first.sample).decision,"unchanged");
  assert.match(execute(goal,milestoneSample("sheet","tab!A1:D4",[head,two,[],["A","甲","2027-03-04"]])!,first.sample).summary,/提前/);
  assert(!milestoneSample("sheet","tab!A1:D4",[head,two,two,one]));
  const args=feishuReadDefaults("feishu_sheet",boundPlan(goal)!.args,{spreadsheetToken:"abcdefg",sheetId:"tab"});
  assert.equal(args.range,"tab!A1:D4");assert.equal(args.spreadsheetToken,"abcdefg");
  const grouped=byOwner(raw.slice(1),1);
  assert.equal(grouped.blank,1);assert.equal(grouped.count,2);assert.equal(grouped.groups.get("未分配"),1);
  const data={kind:"sheet" as const,range:"tab!A2:D4",rows:raw.slice(1),source:"x"};
  const prompt="读 A2:D4，按负责人汇总记录数，空行单列。";
  assert.match(combineReadAnswer(prompt,[{kind:"sheetInfo",source:"x"},data,{...data,range:"tab!A1:D1",rows:[head]}])!,/有效 2/);
  assert(!combineReadAnswer(prompt,[{kind:"sheetInfo",source:"z"},data,{...data,range:"tab!A1:D1",rows:[head]}]));
  assert.match(combineReadAnswer(prompt,[data,{...data,range:"tab!A1:D1",rows:[head]}])!,/未分配.*1.*\n有效 2/);
  assert(!combineReadAnswer(prompt,[data,{...data,range:"tab!A1:D1",rows:[head],source:"y"}]));
});
const hit=(id:string,price:number,title="智能手环 7")=>({platform:"taobao" as const,id,price,title,productUrl:"https://item.taobao.com/item.htm?id="+id});
test("fixed product does not follow the first result after sorting or infer inventory",()=>{
  const goal="观察首轮确认的淘宝智能手环商品展示价格，记录商品 ID，标明缺货或搜不到的区别。";
  const raw=(...rows:ReturnType<typeof hit>[])=>productSample("taobao","智能手环",rows)!;
  const first=execute(goal,raw(hit("1000",100,"智能手环 保护套"),hit("2000",200)));
  assert.equal(first.sample.items[0].key,"2000");
  assert.match(first.summary,/库存未知/);
  const next=execute(goal,raw(hit("3000",100),hit("2000",201)),first.sample);
  assert.equal(next.decision,"changed");assert.match(next.summary,/201.*200/);
  const missing=execute(goal,raw(hit("3000",100)),next.sample);
  assert.match(missing.summary,/2000.*未找到，不能推断缺货/);
  assert(!productMatch("A123","A1234"));assert(!productMatch("X616","X616 鼠标垫"));
  assert(!boundPlan(goal+"价格低于 50 元时提醒。"));
  assert(!productSample("taobao","手环",[]));
});
test("cooldown blocks repeated failures without reusing returned data or leaking across profiles",()=>{
  const a={},b={};
  assert(!blockSearch(a,"boss","not_found",0));
  assert(blockSearch(a,"boss","boss_verification_required",0));
  assert(searchBlocked(a,"boss",3000));assert(!searchBlocked(b,"boss",2000));
  assert(!searchBlocked(a,"boss",90001));blockSearch(a,"jd","needs_login");
  resetSearchBlock(a,"jd");assert(!searchBlocked(a,"jd"));
});
test("BOSS match is a city-filtered, real job link with ID and salary history",()=>{
  const goal="跟踪 BOSS 直聘北京数据分析岗位，按职位 ID 记录新发和薪资区间调整。";
  const raw=(salary:string)=>jobSample("数据分析","北京",[{id:"test",location:"北京",title:"数据分析师",company:"示例",url:"https://www.zhipin.com/job_detail/test.html",salary,source:"boss",tags:[]}])!;
  const first=execute(goal,raw("25-30K"));
  assert.match(execute(goal,raw("26-31K"),first.sample).summary,/26-31K.*25-30K/);
  assert(!jobSample("数据分析","北京",[]));
});
test("multi-spec and accessory samples never count as definite matches",()=>{
  assert.deepEqual(capacities("5000/10000mAh","mah"),[5000,10000]);
  const ans=readAnswer("筛选 150 元以内 10000mAh 充电宝，排除保护套",{kind:"taobao",keyword:"充电宝",hits:[
    hit("1000",150,"充电宝 10000mAh"),hit("1001",100,"充电宝 5000/10000mAh"),hit("1002",80,"10000毫安充电宝保护套")]})!;
  assert.match(ans,/入选 1 条/);assert.match(ans,/多容量待核/);
});
test("the brand and model come from the query, never a preceding price clause",()=>{
  const text=readAnswer("在 200 元以内的示例 T020 中列至多三件并给店铺信息。",{kind:"jd",keyword:"示例 T020",
    hits:[{...hit("1000",150,"示例 T020"),platform:"jd",shopName:"旗舰店"},
      {...hit("1001",170,"示例 T0200"),platform:"jd",shopName:"其他店铺"}]});
  assert.match(text!,/符合 1 件/);assert(!text!.includes("T0200"));assert.match(text!,/不能据此判断/);
});
test("Shanghai due buckets include missing dates and ignore completed tasks",()=>{
  const t={id:"one",description:"",subject:"异步",priority:20,isDone:false,url:""};
  const now=Date.parse("2026-12-29T16:01:00Z");
  const groups=dueBuckets([t,{...t,dueTimeMs:now-120000},{...t,dueTimeMs:now-1000},{...t,dueTimeMs:now+86400000},{...t,isDone:true}],now);
  assert.deepEqual(Object.values(groups).map(v=>v.length),[1,1,1,1]);
});
test("DingTalk owner lookup follows only filtered IDs and never substitutes creator",async()=>{
  const calls:string[]=[];
  const base={unionId:"demo",query:"验收",onlyUndone:true};
  let mismatch=false;
  const options={appKey:"sample-app",appSecret:"dummy",skipPublicUrlCheck:true,
    fetchImpl:(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=String(input);
      if(url.endsWith("/oauth2/accessToken"))return Response.json({accessToken:"dummy",expireIn:7200});
      if(url.endsWith("/org/tasks/query"))return Response.json({todoCards:[
        {taskId:"one",subject:"验收",creatorId:"creator",isDone:false},
        {taskId:"two",subject:"无关",isDone:false},{taskId:"three",subject:"验收",isDone:true}]});
      assert.equal(init?.method,"GET");
      calls.push(new URL(url).pathname);
      return Response.json({id:mismatch?"wrong":"one",subject:"验收",executorIds:["tester"],done:false});
    }) as typeof fetch};
  const list=await fetchDingtalkTodos(base,options);
  assert.equal(list.length,1);assert.equal(list[0].assignees,undefined);assert.equal(calls.length,0);
  const rows=await fetchDingtalkTodos({...base,withAssignees:true},options);
  assert.deepEqual(rows[0].assignees,["tester"]);
  assert.deepEqual(calls,["/v1.0/todo/users/demo/tasks/one"]);
  mismatch=true;
  await assert.rejects(fetchDingtalkTodos({...base,withAssignees:true},options),/不一致/);
});

test("DingTalk tracks duplicate titles independently and only alerts for new or earlier deadlines",()=>{
 const goal="跟踪项目未完成待办，报告新增和截止时间前移的项目。只用钉钉待办。";
 const todo=(id:string,dueTimeMs?:number)=>({id,dueTimeMs,subject:"项目联调",priority:20,isDone:false,url:"",description:""});
 const a=todo("a",1900000000000),b=todo("b");
 const realShape=[todo("task"+"d".repeat(32),1900000000000),todo("task"+"1".repeat(32))];
 const raw=todoSample("account","项目",realShape,true)!;
 const stored=JSON.parse(JSON.stringify(raw,(_,v)=>typeof v==="string"?redactSecrets(v):v));
 assert.equal(new Set(stored.items.map((i:{key:string})=>i.key)).size,3);
 assert(!JSON.stringify(stored).includes(realShape[0].id));
 assert.equal(execute(goal,raw,stored).decision,"unchanged");
 const sample=(rows:typeof a[])=>todoSample("account","项目",rows,true)!;
 assert(!todoSample("account","项目",[a],false));
 assert(!sample([a,a]));
 const first=execute(goal,sample([a,b]));
 assert.equal(first.decision,"baseline");
 assert.match(first.summary,/无期限/);
 assert.equal(execute(goal,sample([b,a]),first.sample).decision,"unchanged");
 assert.equal(execute(goal,sample([b]),first.sample).decision,"unchanged");
 assert.equal(execute(goal,sample([todo("a",1900100000000),b]),first.sample).decision,"unchanged");
 assert.equal(execute(goal,sample([todo("a",1800000000000),b]),first.sample).decision,"changed");
 assert.equal(execute(goal,sample([a,b,todo("c")]),first.sample).decision,"changed");
 assert(!selectBound(boundPlan(goal)!,goal,todoSample("other","项目",[a],true)!,first.sample));
});
test("bind the Feishu field schema to the selected table, never a different source",()=>{
 const row={kind:"fields" as const,table:"t1",source:"bound",tableName:"缺陷表",fields:[{fieldName:"状态",fieldId:"field1",type:3}]};
 const q="列出缺陷表的字段名和类型。";
 assert.match(combineReadAnswer(q,[{kind:"tableInfo",source:"bound"},row])!,/缺陷表.*bound[\s\S]+单选.*field1/);
 assert(!combineReadAnswer(q,[{kind:"tableInfo",source:"other"},row]));
 assert(!readAnswer(q,{...row,tableName:"Sheet1"}));
});
test("a price explanation stays scoped to both prior items without asserting a SKU price",()=>{
 const q="淘宝找两件同容量的 U 盘";
 const rows=["1234","5678"].map(id=>({platform:"taobao" as const,id,title:"U盘 128GB",price:50,shopName:"示例",url:"",exact:true}));
 const text=readAnswer(q,{kind:"taobao",keyword:"U盘",hits:rows})!;
 const g="仅比较这两个商品，解释为何最低展示价可能不对应所选容量。";
 assert.match(pairComparison(g,q,text,"taobao_search")!,/1234[\s\S]+5678[\s\S]+128GB/);
 for(const invalid of [text.replace("5678","1234"),text+"\n其他商品"])assert(!pairComparison(g,q,invalid,"taobao_search"));
 assert(!pairComparison(g+"重新查价",q,text,"taobao_search"));
 assert(!pairComparison(g,q,text,"jd_search"));
});
test("an anonymous employer and a platform name are not evidence of a referral",()=>{
 const q="脉脉选两条后端开发岗位，列要求。";
 const jobs=["maimai1","maimai2"].map(id=>({id,title:"后端开发",company:"某公司",location:"北京",url:"https://maimai.cn/n/job/geo/"+id,source:"maimai" as const,tags:["本科"],description:"任职资格 云计算"}));
 const text=readAnswer(q,{kind:"maimai",keyword:"后端开发",city:"北京",jobs})!;
 assert.match(text,/任职资格/);
 const g="只看这两条，哪些有明确内推依据？不能把平台名当作内推。";
 assert.match(pairComparison(g,q,text,"maimai_search")!,/maimai1[\s\S]+maimai2[\s\S]+缺少明确内推依据/);
 assert(!pairComparison(g,q,text.replace("云计算","员工内推"),"maimai_search"));
});
