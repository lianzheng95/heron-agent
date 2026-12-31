import {digest} from "./quality.js";
import {confirmedReads,type ReadTurn} from "./reply-observation.js";
import {inspect,markdownBudget,type Candidate} from "./verifier.js";
import {requestedShow} from "./workbench/reading-scope.js";
import {dash,unsafe,lessonEpisodes,lessonCaption,lessonIntro,type Episode} from "./podcast-brief.js";

const tools=new Set(["podcast_episodes"]);
const caveat=/但是?|不过|除非|仅限|才可|需要|前提|务必|不宜|避免|禁止|不建议|不适合|不推荐|不可|不应|不能|不用于|未必|尚未|否则|前置|如果|若|只适合|取决于|慎用|注意|无法|仅当|条件|例外|可惜|相关性低|风险|局限|更正|纠正|勘误|反例|修正|\b(?:but|unless|except|only|not|if)\b/i;
const heading=/^#{2,3} ([1-9]\d?)[.、] (.+)$/;
const qualification=/暂未|未经|待核|待查|待补|需核|需查|需校|无法确认|仅(?:限|在|对|适合|适用|有|为|是|覆盖|代表|涉及|来自|说明)|仅供|只(?:限|在|对|适合|适用|能|有|是|覆盖|代表|涉及)|前述|限于|除外|例外|不包括|误差|可能有误|存疑|(?:只是|属于)?猜想|相反|上条|前者|上述|更正|勘误|不代表|并非|有误/;

// A shorter teaching suggestion must stand alone. Do not split quoted
// text or move a condition, qualification or alternative to another item.
function leadSuggestion(value:string){
  const end=value.search(/[，；]/);
  if(end<0)return value;
  const lead=value.slice(0,end),rest=value.slice(end+1);
  if(!/^(?:很?适合(?:放在|作为|用作|用于)|推荐(?:放在|用于))/.test(lead)||
     !/环节|讨论|导入|辩论|收尾|开题|复习|作业|练习/.test(lead)||
     /[“”「」（）"'‘’]/.test(lead.replace(/“[^“”]+”|「[^「」]+」|（[^（）]+）/g,""))||
     caveat.test(value)||/[0-9%！？?]|也可|或(?:者|是|用)|不|须|应先|请先|先要|至少|限(?![。；，]|$)|谨慎|仅|只|先查|方可|得先|前请|确保|需先|前要|否则/.test(rest)||
     !/^(?:作为|(?:可|直接)?(?:对应|用作|用于|帮助|引出|带领|引导|提供|鼓励|展示|启发)|偏(?:向)?|(?:这|两|这些|两个|这两)(?:条|个)?问题)/.test(rest))return;
  return lead+"。";
}

function readSection(lines:string[],e:Episode){
  const fields=lines.map(s=>s.replace(/\*\*((?:发布)?日期|时长|(?:节目)?链接|要点|课堂(?:位置|环节|建议)?|教学建议)\*\*(?=[：: ])/g,"$1"));
  if(fields.some(s=>s.includes("*")))return;
  const when=/^- (?:发布)?日期[：:] *(\d{4}-\d\d-\d\d) *[｜|·] *时长[：: ]+((?:\d+:)?\d+:[0-5]\d)$/.exec(fields[0]);
  const link=/^- (?:节目)?链接[：:] *(\S+)$/.exec(fields[1]);
  if(!when||when[1]!==e.date||when[2]!==e.duration||link?.[1]!==e.url)return;
  const tips=fields.at(-1)?.match(/^- (?:课堂(?:位置|环节|建议)?|教学建议)[：:] *(.+)$/)?.[1];
  if(!tips||unsafe.test(tips)||!/(?:片段|信息)有限/.test(tips)||caveat.test(tips)||/^(?:如|若|假设|有条件)/.test(tips))return;
  const suggestion=tips.replace(/[；，] *(?:Shownotes *)?(?:片段|信息)有限。?$/i,"。");
  if(!/适合|推荐|导入|讨论|辩论|作业|练习|课堂|环节/.test(suggestion))return;
  const body=fields.slice(2,-1);
  if(/^- 要点[：:] *$/.test(body[0]))body.shift();
  else if(/^- 要点[：:] *\S/.test(body[0]))body[0]=body[0].replace(/^- 要点[：:] */,"- ");
  else return;
  if(!body.length||body.length>2||body.some(line=>!/^ {0,2}- \S/.test(line)||unsafe.test(line)))return;
  const [first,second]=body.map(line=>line.trim().slice(2));
  if(first.length<6||/如下|下文|下条|其二|参见|另一条|[：:，、…]$/.test(first)||
    second&&(/^(?:而|尽管|但|然而|反之|相比|所以|结果|因此|可见)/.test(second)||qualification.test(second)||caveat.test(second)))return;
  return {first,suggestion};
}

// A shortening proposal, never an approval. Keep the model's first point
// verbatim. Reuse only fields independently matched to the source receipt.
export function podcastLayout(x:Candidate,turn:ReadTurn){
  const {goal,inputs,outputs}=x.contract;
  if(x.stage!=="reply"||inputs.length||outputs.length||x.pending||x.plannedMarkdown||x.officeItems||
    x.silentRow||x.actions?.length||x.capacityOmissions?.length||Object.keys(x.documents).length||
    x.receipts.length!==1||!confirmedReads(x,turn,tools)||x.answer.length>60000)return;
  const request=requestedShow(goal,goal.replace(/「[^」]*」|“[^”]*”|"[^"\n]*"/g," "));
  const limit=markdownBudget(x);
  if(!request?.lessonLimit||!limit||limit.limit!==request.lessonLimit||limit.target!=="答复"||limit.bodyOnly||limit.actual<=limit.limit)return;
  const r=x.receipts[0];
  if(r.clipped||r.redacted||!r.excerpt||digest(r.excerpt)!==r.outputHash||r.parameters?.query)return;
  const source=lessonEpisodes(r.excerpt.split("\n"),request.title,request.count);
  if(!source)return;
  const lines=x.answer.trim().split(/\r?\n/);
  const indices=lines.flatMap((s,i)=>heading.test(s)?[i]:[]);
  if(indices.length!==source.length||/[\x60~<>\\\r]|^ {4}|\t/m.test(lines.join("\n")))return;
  const preamble=lines.slice(0,indices[0]).filter(s=>s.trim()&&s!=="---");
  if(preamble.length>2||!/(?:仅|只)(?:据|依据|基于)[^。]{0,16}Shownotes/.test(preamble[0])||
    !/未(?:听|收听)/.test(preamble[0])||!/未(?:打开|访问)/.test(preamble[0])||
    preamble[1]&&!/^# .+/.test(preamble[1])||
    preamble.some(s=>/https?:|未取得|失败|暂缺/.test(s)||qualification.test(s)))return;
  const items=[];
  for(const [i,start] of indices.entries()){
    const row=source[i],m=heading.exec(lines[start])!;
    if(+m[1]!==i+1||dash(m[2])!==dash(row.title))return;
    const body=lines.slice(start+1,indices[i+1]).filter(s=>s.trim());
    const footer=body.indexOf("---");
    if(footer!==-1){
      if(i+1!==source.length||body.length!==footer+2||!/^(\*\*)?使用建议(\*\*)?[：:]/.test(body.at(-1)!)||
        !/Shownotes 信息有限/.test(body.at(-1)!)||/https?:|补充|注意|局限/.test(body.at(-1)!)||qualification.test(body.at(-1)!))return;
      body.splice(footer);
    }
    const content=readSection(body,row);
    if(!content)return;
    items.push({...row,...content,answerLine:start+1});
  }
  const verdict=inspect(x);
  if(verdict.decision!=="REPAIR_REQUIRED"||verdict.issues.length!==1||verdict.issues[0].code!=="MARKDOWN_LENGTH")return;
  for(const concise of [false,true]){
    const paragraphs=[lessonIntro];
    for(const [i,e] of items.entries()){
      const refersToBoth=/两(?:条|个)|第二|上面|上述|前者|后者|二者/.test(e.suggestion);
      const tip=concise||refersToBoth?leadSuggestion(e.suggestion):e.suggestion;
      if(!tip)return;
      if(refersToBoth&&tip===e.suggestion)return;
      paragraphs.push(lessonCaption(i+1,e.title,e.url,e.date,e.duration)+"\n- "+e.first+"\n- "+tip);
    }
    const answer=paragraphs.join("\n\n"),next=markdownBudget({...x,answer});
    if(!next||next.actual>limit.limit)continue;
    return {verdict,patch:{answer,files:[]},layout:{operation:1,source:x.receipts[0].outputHash,
      original:limit.actual,revised:next.actual,limit:limit.limit,before:digest(x.answer),concise,
      rows:items.map(({sourceLine,answerLine})=>({sourceLine,answerLine}))}};
  }
}
