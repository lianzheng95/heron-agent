import type {Contract} from "./quality.js";

type Spec=Pick<Contract,"goal"|"inputs"|"outputs">;
const excluded=/(?:不含|不计|不包括|除外|不算|不计入)/;
const explicit=/(?:输出(?:一份)?\s*(?:中文)?|要求[：:]\s*中文)\s*Markdown[，,\s]*(?:总长\s*)?(?:≤|最多|不超过)\s*(\d{2,5})\s*字(?=[。；，,、\n]|$)/i;

export function markdownTotal(goal:string){
  const m=goal.match(explicit);
  if(m&&!excluded.test(goal))return Number(m[1]);
}

export function textLength(body:string){
  return Array.from(body.replace(/\s+/gu,"")).length;
}

// The only output is a Markdown file. Match the path as data, not a
// pattern. A section, quotation or per-row budget is not a file maximum.
export function namedLength(c:Spec){
  const {goal,outputs}=c,file=outputs[0];
  if(outputs.length!==1||!file?.endsWith(".md")||c.inputs?.includes(file)||
     excluded.test(goal)||/示例|举例|例如[：:]|原文如下|模板如下|样例|字数不限|无需限字|按单词|按汉字|仅算|只计|不限制字数|请勿限制|取消字数|正文部分|[\x60~]{3}/.test(goal))return;
  const limits=goal.match(/(?:≤|最多|不超过)\s*\d+\s*字/g);
  if(limits?.length!==1||goal.indexOf(file)!==goal.lastIndexOf(file))return;
  // Ignore quoted instructions. Single backticks around file names are OK.
  const text=goal.replace(/“[^”]*”|「[^」]*」|"[^"]*"|'[^']*'|^[ \t]*>[^\n]*/gm," ");
  for(const line of text.split(/\r?\n/)){
    const i=line.indexOf(file);
    if(i<0)continue;
    const prefix=line.slice(0,i).trimStart();
    if(!/^(?:(?:\d+|[A-Za-z])[.)、）]|[-*])?\s*(?:请)?(?:工作区|写入|写到|保存到|输出到)(?:工作区)?\s*[:：]?\s*\x60?$/.test(prefix))return;
    const rest=line.slice(i+file.length);
    const m=/^\x60?\s*[:：]\s*(?:全文|总长|总计)?\s*(?:≤|最多|不超过)\s*(\d{2,5})\s*字(?:的?(?:一页)?(?:中文)?(?:执行摘要|摘要|报告|简报|(?:修订版|修正版)?口播稿|说明稿|总结))?(?=[，。；,;！]|$)/.exec(rest.trimEnd());
    if(m&&Number(m[1])>0)return Number(m[1]);
  }
}

// Feedback describes the bytes just supplied for overwrite. It is not
// a readback, another tool call, an edit, or a declaration of acceptance.
export function lengthFeedback(c:Spec,path:string,content:string){
  if(c.outputs.length!==1||c.outputs[0]!==path||c.inputs.includes(path)||!/\.md$/i.test(path))return "";
  const limit=markdownTotal(c.goal)??namedLength(c);
  if(!limit)return "";
  const n=textLength(content);
  return "\n全文去空白含链接 "+n+" 字符，上限 "+limit+"，"+
    (n>limit?"超出 "+(n-limit)+" 字符。请压缩重复内容，保留必要字段和来源。":"剩余 "+(limit-n)+" 字符。");
}
