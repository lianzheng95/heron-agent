// Interpret only an explicit format in the current request, never source
// passages, reviewer prose or the workbench's suggested defaults.
type Section={heading:string;table:boolean};
type Format={sections:Section[];limit?:number};

function directText(goal:string){
  return goal.replace(/^(?:\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^(?:\x60{3,}|~{3,})[^\n]*|(?![\s\S]))|^[ \t]*>[^\n]*/gm,"");
}

// A mixed request can require both a complete reply and separate writes.
// Preserve the ordinary grant in ambiguous cases, including bundle exports.
function needsOtherDelivery(goal:string){
  const rest=goal
    .replace(/我已[^。；\n]{0,80}保存到工作区/g,"")
    .replace(/我会(?:把(?:报告|正文|回复|全文|答复|成稿))?保存为(?:工作台的?)?\s*Markdown(?:[、和 ]+(?:Word|Excel|PowerPoint|网页|HTML))*(?:，把(?:[一二两三四]个)?附表保存为\s*Excel)?/gi,"")
    .replace(/(?:请)?(?:不要|请勿|禁止|不得)(?:另建|建|创建)(?:在线文档|表格|演示|在线表格|监控|计划|定时|\/|、|或)+(?=[，。；\n]|$)/g,"");
  const local=/写入|写进|写到|另存|落盘|保存|存入|存到|存为|写回|回写|复制到|替换原|新建|创建|另建|下载|上传|工作区.{0,5}(?:新增|生成|写|建)/;
  const editing=/(?:修改|更新|编辑|改写|补充|追加|覆盖)[^。\n，；]{0,16}(?:原稿|原文档|文件|工作区|\.[a-z]{2,5}\b)/i;
  const separate=/(?:生成|输出|交付|发给我|提供)[^，。；\n]{0,10}(?:文件|附件|副本|DOCX|XLSX|PPTX|PDF)|导出\s*(?:成|为|到|一|文档|文件|[a-z])|在线(?:文档|表格|演示)|(?:请|帮我|同时|还要|并|另)(?:将.{0,12})?(?:导出|发送)/i;
  const explicit=/\b(?:write_file|(?:docs|sheets|slides)_\w+|save|export(?!\.[a-z])|overwrite)\b|(?:定时|自动化|常驻|后台)(?:任务|执行)|(?:建立|安排|设置|添加)(?:一个)?(?:计划|日程|监控|提醒)/i;
  return local.test(rest)||editing.test(rest)||separate.test(rest)||explicit.test(rest);
}

export function replyFormat(goal:string):Format|undefined{
  if(!goal.includes("##")||!goal.includes("部分"))return;
  const text=directText(goal);
  const match=/(?:严格|务必)按(?:以下|下面|如下)?\s*([二三四五六七八九2-9])\s*部分输出/.exec(text);
  if(!match||/(?:不要|不必|无需|示例|举例|参考格式|原文|模板)\s*[：:]?\s*$/.test(text.slice(0,match.index))||
     /(?:部分可选|任选|选做|标题自拟|示例(?:格式)?[：:])/.test(text)||needsOtherDelivery(text))return;
  const numbers="一二三四五六七八九";
  const count=Number(match[1])||numbers.indexOf(match[1])+1;
  const parts=text.slice(match.index+match[0].length).split(/^##[ \t]+/m).slice(1);
  if(parts.length!==count)return;
  const sections:Section[]=[];
  for(const [i,part] of parts.entries()){
    const [title,...rest]=part.split("\n");
    const heading=title.trim();
    if(!heading.startsWith(numbers[i]+"、")||heading.length<3||heading.length>60)return;
    sections.push({heading,table:/用一张\s*Markdown\s*表格\s*[（(]表头[：:]/i.test(rest.join("\n"))});
  }
  // Only bind a total in a standalone closing instruction. A limit on a
  // section, item, quotation or body excluding sources is not a total.
  const total=[...text.matchAll(/(?:^|[；。！\n]|输出\s*Markdown[（(])\s*总长\s*(?:≤|最多|不超过)\s*(\d{2,5})\s*字(?=[（(）)。；，,\n]|$)/gi)];
  const limit=total.length===1&&total[0].index!>text.lastIndexOf("\n## ")&&
    !/(?:字数|字|长度).{0,15}(?:不含|不计|不包括|除外|不算|不计入)|(?:链接|标点|来源|附录|表格|参考文献).{0,10}(?:不计|除外|不算)/.test(text)?
    Number(total[0][1]):undefined;
  return {sections,limit};
}

export function replyOnly(goal:string){
  if(replyFormat(goal))return true;
  if(!goal.includes("我会")||!/Markdown/i.test(goal))return false;
  const text=directText(goal);
  return /我会(?:把(?:报告|正文|回复|全文|答复|成稿))?保存为(?:工作台的?)?\s*Markdown(?=[，、；。\s）]|$)/i.test(text)&&
    !needsOtherDelivery(text);
}

// Check the actual text used to assemble attachments. Ignore quoted and
// fenced examples. A reference to a title elsewhere is not a section.
export function replyFindings(format:Format,answer:string){
  const lines=directText(answer).split(/\r?\n/);
  const headings=lines.flatMap((line,i)=>/^##\s+/.test(line)?[{i,line}]:[]);
  const issues:{target:string;code:string;detail:string}[]=[];
  let last=-1;
  for(const section of format.sections){
    const prefix=section.heading.replace(/\s+/g,"");
    const index=headings.findIndex(h=>h.line.replace(/^##\s+/,"").replace(/[\s*]/g,"").startsWith(prefix));
    const body=index<0?[]:lines.slice(headings[index].i+1,headings[index+1]?.i);
    const name="## "+section.heading;
    if(index<=last||!body.some(s=>s.trim())){
      issues.push({code:"REPLY_SECTION",target:"答复",detail:"按要求的顺序补齐二级标题和对应正文 "+name+"。不能用链接或附件路径代替正文。"});
    }else if(section.table&&!body.some((line,i)=>{
      if(i===0||!body[i+1]?.includes("|")||!body[i-1].includes("|"))return false;
      const cols=line.trim().replace(/^\||\|$/g,"").split("|");
      return cols.length>=2&&cols.every(s=>/^:?-+:?$/.test(s.trim()));
    }))issues.push({code:"REPLY_TABLE",target:"答复",detail:name+" 未找到包含表头、分隔行和数据行的 Markdown 表格。"});
    if(index>last)last=index;
  }
  return issues;
}
