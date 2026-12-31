// Closed, one-off answer requests only. A resume reference is not a grant
// to modify it or to send a message. Never infer a new external account.
export type JobRanking={count:number;keyword:string};
export type JobReading={tools:string[];jobRanking?:JobRanking;jobPlatform?:"boss"|"maimai"};
export function jobReading(positive:string):JobReading|undefined{
  if(!/简历/.test(positive)||!/(?:一次性|只做这一次)/.test(positive)||
     !/直接(?:回复|回答|输出)(?:一份)?\s*Markdown\b/i.test(positive)||
     /(?:(?:另外|顺便|同时|还要|再)(?:帮我)?(?:查|看|用|找|搜索)|补查|跨平台|其他(?:职位|岗位|平台)|投递记录|包含同分|列出同分|并列全列|所有同分|全部职位|全部岗位|汇总到|导出|附件|网页检索|本地文件|修改简历|读取文件|更新简历|设置提醒)/.test(positive))return;
  const boss=/BOSS\s*直聘/i.test(positive),maimai=/脉脉/.test(positive),feeds=/公开职位源/.test(positive);
  if([boss,maimai,feeds].filter(Boolean).length!==1)return;
  if(boss||maimai){
    if(!/(?:请用|使用|用)\s*(?:BOSS\s*直聘|脉脉)(?:能力|工具|插件)/i.test(positive)||
       !/检索入口|搜索入口/.test(positive)||!/话术|破冰私信/.test(positive))return;
    return boss?{tools:["resume_status","boss_search","boss_resume_match","boss_apply_handoff"],jobPlatform:"boss"}:
      {tools:["resume_status","maimai_search","maimai_resume_match","maimai_outreach_handoff"],jobPlatform:"maimai"};
  }
  if(!/岗位匹配/.test(positive)||!/匹配总分|匹配分数/.test(positive)||
     /\bRemotive\b/i.test(positive)!==/\bArbeitnow\b/i.test(positive))return;
  const limits=[...positive.matchAll(/匹配度最高的?\s*(\d{1,2})\s*(?:个|条|份)(?:岗位|职位)/g)];
  const keywords=[...positive.matchAll(/关键词(?:用|为|是|[：:])\s*([\p{L}\d#+._-]+(?: +[\p{L}\d#+._-]+){0,8})\s*(?=[，。；：:\n]|$)/gu)];
  if(limits.length!==1||keywords.length!==1||/关键词[^。：:\n，；]*?(?:或|以及|和另|、|多个关键词)/.test(positive))return;
  const count=Number(limits[0][1]),keyword=keywords[0][1];
  if(count>0&&count<=30&&keyword.length<=80)
    return {tools:["resume_status","jobs_resume_match"],jobRanking:{count,keyword}};
}

export function jobSpec(request:JobRanking){
  return {
    description:"使用已录入简历，对公开职位样本评分并返回前 "+request.count+" 个。保留检索时间、原题名、地点、来源、链接、分数及缺失字段。勿展开未返回的同分岗位。",
    parameters:{type:"object",properties:{
      keyword:{type:"string",enum:[request.keyword]},
      limit:{type:"integer",minimum:1,maximum:30,description:"来源取样数，默认 10。返回名次由用户指定。"},
    },required:["keyword"],additionalProperties:false},
  };
}
