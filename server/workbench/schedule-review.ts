import type {Schedule} from "../types.js";

// The scope is subtractive. Checking a timer is compatible with a separate
// request for an event monitor, but does not itself require another timer.
export function scheduleReview(raw:string){
  const direct=raw.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|"[^"\n]*"|‘[^’\n]*’|'[^'\n]*'/gm," ");
  const text=direct.replace(/「[^」\n]*」|《[^》\n]*》|\x60[^\x60\n]*\x60/g,s=>s==="\x60list_schedules\x60"?"list_schedules":" ");
  if(!/(?:核验|核对|检查|确认|查看)[^，。；\n]{0,24}计划/.test(text)||
     !/(?:已有|现有|预置|已(?:经)?[^。；\n]{0,14}(?:设好|配好|配置)|计划(?:已)?存在)/.test(text)||
     !/(?:list_schedules|下次(?:运行|执行|触发)时间)/.test(text)||
     !/(?:不要|禁止|请勿|不得|无需|不用|不许)(?:擅自)?(?:修改|重建|重复创建|改成|新建|创建|调整|更改)|只(?:读|核验|核对|检查)/.test(text)||
     /示例|原文如下|举例|转发如下|(?:如何|怎么)[^，。；\n]{0,12}(?:用|核验|核对|检查|查看)|(?:^|[，。；\s])假设|演示(?:如何|一下)/.test(text))return;
  // Changing the observation window is not a request to edit a timer.
  // Consume only that duration, so a separate time/frequency change still
  // prevents the read-only projection.
  const positive=text.replace(/(?:不要|禁止|请勿|不得|无需|不用|不许|不)(?:擅自)?(?:修改|重建|重复创建|改成|新建|创建|调整|更改)[^。；，\n]*/g," ")
    .replace(/(?:^|[。；，,\n])\s*(?:本次|这次)?(?:验收(?:窗口|时长)?|观察(?:窗(?:口)?|时长|期))\s*改[为成]\s*(?:连续)?(?:观察)?\s*\d+\s*(?:分钟|小时|天)(?=[。；，,\n]|$)/g,"。");
  if(/(?:新建|创建|新增|增加|安排|设置|修改|调整|重建|停用|取消|删除|开启|暂停|另建|再建|恢复|启用|补建|更改)[^，。；\n]{0,24}(?:计划|定时|日程|闹钟|任务|每日|每天|每周)|补建|改成|改为|若没有|不存在则|schedule_task|cancel_schedule|create_task/.test(positive))return;
  const times=[...new Set([...text.matchAll(/(?<!\d)([01]?\d|2[0-3])[：:]([0-5]\d)(?!\d)/g)]
    .map(m=>m[1].padStart(2,"0")+":"+m[2]))];
  const title=direct.match(/(?:「([^」\n]{1,80})」|《([^》\n]{1,80})》)(?:定时)?计划/);
  const name=title?.[1]??title?.[2];
  if(!name&&!times.length)return;
  const tools=/(?:核验|核对|检查|确认|查看)[^。；\n]{0,80}计划[^。；\n]{0,60}工具/.test(text);
  const paths=/输出路径|写入路径|文件路径/.test(text)?
    [...direct.matchAll(/\x60((?:[\p{L}\d_-]+\/)+[\p{L}\d_.-]+\.(?:md|csv|jsonl?|txt))\x60/gu)].map(m=>m[1]):[];
  const monitorWork=/(?:新建|创建|添加|建立|新增|调整|更新|修改|开启|启动|另建|配置|设置|暂停|删除)[^，。；\n]{0,24}(?:监控|关注任务|常驻)|(?:create|update)_monitor/.test(positive);
  const inspectMonitors=!monitorWork&&(/(?:不要|不得|不)(?:重复)?创建(?:同名|其他|其它)?(?:计划或)?监控/.test(text)||
    !/监控|关注任务|订阅|常驻/.test(text));
  return {times,name,tools,paths,inspectMonitors};
}

export type ScheduleReview=NonNullable<ReturnType<typeof scheduleReview>>;

export function reviewMatch(s:Schedule,r:ScheduleReview){
  // A named schedule must remain identifiable even if the clock is wrong.
  // Do not silently fall back to another schedule at the same time.
  if(!r.name)return r.times.includes(s.timeOfDay);
  const name=s.name?.trim();
  return name===r.name||name?.replace(/[（(](?:工作日|每天|每日|每周|交易日)[）)]$/,"").trim()===r.name;
}

export function reviewSchedule(s:Schedule,r:ScheduleReview,known:(name:string)=>boolean){
  const configuredTools=r.tools&&s.tools?.length?s.tools.map(n=>known(n)?n:"[未知工具]"):undefined;
  // Only echo a path supplied by this user, and only when it is an exact
  // target in a write clause. Never return arbitrary stored instructions.
  const paths=r.paths.length?[...s.instruction.matchAll(/(?:^|[。；，\n])\s*(?:用\s*)?write_file\s*写入\s*\x60?([^\s\x60（，。；]+)\x60?(?=[\s（，。；]|$)/gu)]
    .map(m=>m[1]).filter(p=>r.paths.includes(p)):undefined;
  const matchedPaths=paths&&[...new Set(paths)];
  const weekday=s.frequency==="weekly"&&s.weekday!==undefined?"周"+"日一二三四五六"[s.weekday]:"";
  const time=s.enabled?"下次 "+new Date(s.nextAt).toLocaleString("zh-CN"):"暂停，暂无下次执行";
  return {
    entry:{id:s.id,enabled:s.enabled,frequency:s.frequency,weekday:s.weekday,localTime:s.timeOfDay,
      nextAt:s.enabled?s.nextAt:undefined,configuredTools,matchedPaths},
    line:[s.id,s.timeOfDay,s.frequency,weekday,s.enabled?"启用":"暂停",time,
      r.tools?"配置工具 "+(configuredTools?.join("、")||"未明确指定"):"",
      matchedPaths?"指令中匹配的写入路径 "+(matchedPaths.join("、")||"未核实"):""].filter(Boolean).join(" | ")
  };
}
