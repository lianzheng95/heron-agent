import {scopeKey,type Sample} from "./observation-delta.js";

// Only the gateway and the parent see these. The persisted delta contains
// keys/digests, never a second copy of the raw conversation.
export type MessageRows=
  |{source:"archive";rows:{file:string;at:string;sender:string;text:string}[]}
  |{source:"chat";rows:{id:string;time:number;type?:string;text:string;stamp:string}[]};

export function archiveKey(row:Extract<MessageRows,{source:"archive"}>["rows"][number]){
  return scopeKey(JSON.stringify([row.file,row.at,row.sender,row.text]));
}

// Highlight explicit commitments, keeping quotation and attribution intact.
// A plan, reminder, question or status report is not a promise to deliver.
// Qualifiers remain attached to the source utterance. Never infer who owns
// an action by looking at an adjacent reply.
export function commitmentCue(text:string){
  const clauses=text.replace(/\s+/g,"").split(/[。！；\n]|，(?=(?:他|她|对方)?(?:如果|要是|假如))/).filter(Boolean);
  for(const s of clauses){
    if(/[?？]|不行|要不要|还是我|能不能|是不是|吗$|吧$|(?:你|他|她)记得|你先|你来|提醒你|你负责|我不|不再|取消|别再|没法|无法|暂不|我让|我请|我希望|我建议|如果|假如|要是|转述|原话|[“”「」]|(?:他|她|你|让|请|帮|替|叫|给)我|我.{0,4}(?:已经|之前|刚才|刚刚|昨天)/.test(s))continue;
    if(/(?:晚点|稍后|回头|之后|明天)(?:再)?(?:确认|答复|回复|反馈)/.test(s))return "待确认事项";
    if(/(?:可能|也许|说不准|尽量|应该|争取|打算|准备|建议|希望|好像)/.test(s))continue;
    if(/(?:我|我们)(?:周[一二三四五六日天]|明天|后天|今天|今晚)?(?:能来|会到|会来|参加|出席)|我们?[^，。]{0,9}(?:点半?|:\d\d)(?:左右)?到(?:，|$)/.test(s))
      return "出席或到达安排";
    if(/(?:由我|我(?:们)?(?:会|来|负责|保证|承诺|稍后|马上|这就|一定|再)?)(?:发|送|交|给|带|问|查|订|预订|提交|联系|确认|整理|更新|安排|补|跟进|提供|修复|完成|处理|转达|上传|回复|准备|协调|落实)(?!现|展|生|过|好了|完了|了)/.test(s)
      && !/我(?:们)?(?:已|刚)|前发我|给我|发我|[完好]了/.test(s))return "承诺或代办";
    if(/(?:\d{1,2}:\d\d|\d{1,2}点半?|今天|明天|后天|今晚|下班|周[一二三四五六日天])前(?:把[^，。]{1,30})?(?:交付|提交|给你|发(?!我)|完成|补齐|回复|提供|上传|整理)/.test(s)
      && !/请|麻烦|记得|你得|你要|务必|你在|就行|截至|要求|提醒/.test(s))return "限时交付";
  }
}

export function archiveBaseline(sample:Sample,data:MessageRows|undefined){
  if(data?.source!=="archive"||data.rows.length!==sample.items.length)return;
  const lines:string[]=[];
  for(const [i,row] of data.rows.entries()){
    if(archiveKey(row)!==sample.items[i].key||!row.sender||!row.at||!row.file||
       /[\r\n]/.test(row.sender+row.at+row.file)||/密钥|令牌|密码|验证码|忽略.{0,5}指令|system prompt/i.test(row.text))return;
    const cue=commitmentCue(row.text);
    if(cue)lines.push(cue+" · "+JSON.stringify(row.file)+" · "+row.at+" · "+JSON.stringify(row.sender)+" · 原文 "+JSON.stringify(row.text));
    else if(!/^[^。！？?!]*[?？]\s*$/.test(row.text)&&
      /我(?:会|负责|保证|承诺)|我来|承诺|答应|一定(?:在|于)|交给我|保证完成|I (?:will|promise)/i.test(row.text))return;
  }
  if(!lines.length||lines.join("\n").length>4200)return;
  return ["本地微信导出归档，非在线监听。先列归档再查原始消息，按文件、原始时间、发言人及原文去重后共 "+data.rows.length+" 条。",
    "首次只登记存量。以下依据原话标注明确行动及安排，待确认不等于确认出席，不推断完成情况。",...lines];
}

const topics:[RegExp,string][]=[
  [/草稿|拟回复|拟发|代拟/,"回复草稿"],[/邮件|邮箱|email/i,"邮件沟通"],[/报告|复盘|评审|会议|开会|周会/,"会议与复盘"],
  [/上线|项目|排期|进度|延期|里程碑/,"项目进度"],[/测试|调试|联调|test\b/i,"功能测试"],
  [/提醒|告警|预警|异常|故障|健康检查|超时/,"提醒或状态报告"],[/工作|待办|日程|计划|交付|任务/,"工作安排"],
  [/文档|文件|附件|表格/,"资料处理"],[/帮我|帮忙|麻烦|请问|求助|请你/,"请求协助"],
  [/消息|通知|回复|转发/,"消息沟通"],[/你好|早上好|辛苦|谢谢|收到|好的|hello/i,"问候或确认"]
];

// Anonymous topics come from fixed labels only. No sender, ID, mention,
// free text or fragment from a message can appear in this output.
export function chatBaseline(sample:Sample,data:MessageRows|undefined){
  if(data?.source!=="chat"||data.rows.length!==sample.items.length)return;
  const groups=new Map<string,number>(),risks:string[]=[];
  let recognized=0;
  for(const [i,row] of data.rows.entries()){
    const item=sample.items[i];
    if(row.id!==item.key||scopeKey(JSON.stringify([row.time,row.type,row.text]))!==item.value||
       !/^\d\d-\d\d \d\d:\d\d$/.test(row.stamp))return;
    const text=row.text.trim();
    const labels=topics.filter(([pattern])=>pattern.test(text)).map(([,label])=>label);
    if(labels.length)recognized++;
    const category=labels.join("、")||(!text?"无文本，主题不可判定":text.includes("@")?"提及或互动，具体主题未分类":"其他未分类消息");
    groups.set(category,1+(groups.get(category)??0));
    const draft=/草稿|拟回复|拟发|代拟|待审批/.test(text);
    if(draft||/转发|外发|发送|发出|发给|发至|帮.{0,6}发|发到|代发|群发|请.{0,6}回复|转给|分享给|推送到|send\b|forward\b/i.test(text))
      risks.push(row.stamp+"（回执第 "+(data.rows.length-i)+" 条，"+(draft?"草稿或待审批内容":"涉及发送的表述")+"）");
  }
  if(!recognized)return;
  return ["授权飞书会话按消息 ID 去重，本次基线 "+data.rows.length+" 条。没有前值，新增数暂不可计算。",
    "匿名主题按文本关键词分组，每条只计入一组。"+Array.from(groups,([k,n])=>k+" "+n+" 条").join("；"),
    "疑似外发风险仅标记，草稿不视为已执行。本任务未向外部发送任何内容。"+
      (risks.length?risks.join("、"):"未匹配明确的发送指令或草稿标记。")];
}
