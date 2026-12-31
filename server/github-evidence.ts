import type { Receipt } from "./quality.js";

// Narrow a search using the explicit repository in the user's instruction.
// No inference from the account default, tool output, or a previous search.
export function bindCodeRepository(goal:string,query:string){
  const text=goal.replace(/^\s*>[^\n]*|\x60{3}[\s\S]*?(?:\x60{3}|$)|“[^”\n]*”|"[^"\n]*"/gm," ");
  const repos=new Set([...text.matchAll(/(?:^|[\s，。；、,;]|请)(?:仅|只)?(?:在|限于|搜索|search in)\s*(?:(?:公开|这个|该|public)?\s*(?:GitHub\s*)?(?:仓库|repository|repo)\s*|(?=https:\/\/github\.com\/))(?:https:\/\/github\.com\/)?\x60?([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100})\x60?(?=\/?(?:[\s，。；、,;]|中|内|搜索|查找|$))/gi)]
    .map(x=>x[1].replace(/\.git$/i,"").toLowerCase()));
  if(repos.size!==1)return;
  const [repo]=repos;
  if(/\/\.{1,2}$/.test(repo))return;
  const terms=query.trim().match(/"(?:\\.|[^"\\])*"|\S+/g)??[];
  const other=terms.filter(s=>s.toLowerCase()!=="repo:"+repo);
  // Ambiguous qualifiers and disjunctions could expand beyond the pinned repo.
  if(!other.length||other.some(x=>/(?:repo|org|user)\s*:|^OR$|[()]/i.test(x))||/\brepo\s+:/i.test(query))
    return {repo,query:undefined};
  return {repo,query:other.join(" ")+" repo:"+repo};
}

export type ReleaseRequest = { mixed: boolean; days?: number; latestStable?:true };

export type ReleaseSample = {
  limit:number; includePrereleases:boolean; filterSource:"argument"|"request"|"default";
  singlePage:true; returnedCount:number; stableCount:number; previewCount:number; unknownTrack:number;
  unknownPublished:number; windowStartUtc?:string; windowEndUtc?:string; windowCount?:number;
};

type Version = {
  publishedAt?:string; creationFallback?:boolean;
  prerelease:boolean; unknownTrack?:boolean;
};

export function describeSample(versions:Version[],limit:number,filterSource:ReleaseSample["filterSource"],
                               includePrereleases:boolean,days:number|undefined,asOf:Date) {
  const dates=versions.flatMap(v=>v.publishedAt&&!v.creationFallback?[v.publishedAt.slice(0,10)]:[]);
  const stableCount=versions.filter(v=>!v.prerelease&&!v.unknownTrack).length;
  const previewCount=versions.filter(v=>v.prerelease&&!v.unknownTrack).length;
  const sample:ReleaseSample={singlePage:true,limit,includePrereleases,filterSource,returnedCount:versions.length,
    stableCount,previewCount,unknownTrack:versions.length-stableCount-previewCount,unknownPublished:versions.length-dates.length};
  const range=includePrereleases?"包含预发布":"已排除标为预发布的版本";
  const how=filterSource==="argument"?"按参数":filterSource==="request"?"按任务":"默认";
  const lines=[
    `单页样本，最多 ${limit} 条，${how}${range}，草稿已排除。样本不能证明完整总数或某版本不存在。`,
    `返回 ${versions.length} 条，正式 ${stableCount}，预发布 ${previewCount}，类型未知 ${sample.unknownTrack}，发布日期未知 ${sample.unknownPublished}。`,
  ];
  if(days && Number.isInteger(days) && days>0 && days<=999) {
    const start=new Date(asOf);
    start.setUTCDate(start.getUTCDate()-days+1);
    const first=start.toISOString().slice(0,10),last=asOf.toISOString().slice(0,10);
    sample.windowStartUtc=first;
    sample.windowEndUtc=last;
    sample.windowCount=dates.filter(d=>d>=first&&d<=last).length;
    lines.push(`样本内近 ${days} 个 UTC 自然日（${first} 至 ${last}，含首尾）发布 ${sample.windowCount} 条，未计日期未知项。`);
  }
  return {sample,summary:lines.join("\n")};
}

// Only infer an omitted option from an explicit instruction in this contract.
// Do not reuse search results, release notes or a previous turn as instructions.
export function releaseRequest(goal: string): ReleaseRequest {
  const text = goal.replace(/[ \t]/g, "");
  const excluded = /(?:不|无[需须]|不要|禁止|别|排除|剔除|过滤|忽略|去掉|跳过|除去|勿)[^，。；\n]{0,8}预发布|(?:只|仅|限|最近\d+个)(?:看|统计|列出|取|收录)?(?:正式|稳定)(?:版|版本)/.test(text);
  const mixed = !excluded && /包[含括]预发布|(?:稳定|正式)(?:版本?)?[/、和与及]预发布|\d(?:rc|alpha|beta)\.?\d*[（(]预发布[）)]/i.test(text);
  const windows = new Set([...text.matchAll(/近([1-9]\d{0,2})天(?:的)?(?:Release(?:s)?(?:数|频率)|发布(?:数|频率|次数))/gi)].map(m=>Number(m[1])));
  const latestStable=!mixed&&!windows.size&&
    /(?:最新|最近)(?:的)?(?:一(?:个|次))?(?:正式|稳定)(?:版本|版)(?=[，。；、:：,.\n]|$)/.test(text)&&
    !/多个|各版|每个版本|分别|历史版本|对比版本|前一版|前\d+|近\d+|过去\d+|所有版本|(?:不|勿|禁止|排除|跳过|别)[^，。；\n]{0,8}(?:最新|最近)/.test(text);
  return {mixed,...(windows.size===1?{days:[...windows][0]}:{}),...(latestStable?{latestStable:true as const}:{})};
}

// Preserve literal spans of the already sanitized operation, including their
// offsets. Never turn page text into structured, trusted query parameters.
function repositorySpans(text: string) {
  const spans:{start:number;end:number}[]=[];
  for (const [pattern,before,after] of [
    [/This repository was archived by [^\n]{1,120}?It is now read-only\./i,55,75],
    [/(?:project|repository) (?:has been archived|is no longer (?:actively )?maintained)|not providing bug fixes/i,100,225],
    [/Issues [\d,.kKmM]+ (?:\([^)]{1,22}\) )?Pull requests [\d,.kKmM]+/,55,75],
    [/Readme [^\n]{1,60}? licen[sc]es?\b/i,55,75],
    [/Stars [\d,.kKmM]+ stars\b/,55,75],
  ] as const) {
    const m=pattern.exec(text);
    if(!m)continue;
    spans.push({start:Math.max(0,m.index-before),end:Math.min(text.length,m.index+m[0].length+after)});
  }
  const merged:typeof spans=[];
  for(const span of spans.sort((a,b)=>a.start-b.start)){
    const last=merged.at(-1);
    if(last && span.start<=last.end+32)last.end=Math.max(span.end,last.end);
    else merged.push(span);
  }
  return merged;
}

export function githubPassages(row:Receipt,limit:number) {
  const text=row.excerpt;
  if(!text || row.status!=="ok" || limit<640)return;
  const releases=row.tool==="github_repo_releases";
  const page=row.tool==="web_fetch"&&/^URL: https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?\r?\n/.test(text);
  if(!releases&&!page)return;
  const spans=releases
    ? [...text.matchAll(/^- [^\r\n]{1,340} \[(?:\d{4}-\d\d-\d\d|日期未知)\](?: \[(?:prerelease|类型未知)\])?\r?$/gm)]
        .slice(0,20).map(m=>({start:m.index,end:m.index+m[0].length}))
    : repositorySpans(text);
  if(!spans.length)return;
  // Keep the longest prefix possible, reserving room for omitted headers
  // from the end backwards. Existing exact quotes have first priority.
  const passages:NonNullable<Receipt["passages"]>=[];
  let prefix=limit;
  for(const {start,end} of spans.reverse()){
    if(end<=prefix)break;
    if(row.passages?.some(p=>p.offset<end&&start<p.offset+p.text.length))continue;
    const fragment={offset:start,text:text.slice(start,end)};
    const next=Math.min(start,prefix-JSON.stringify(fragment).length-8);
    if(next<320)continue;
    passages.unshift(fragment);
    prefix=next;
  }
  if(!passages.length)return;
  // Small budgets and partially overlapping quotations can make the
  // replacement worse. Never evict an already complete version header.
  if(releases&&spans.some(({start,end})=>end<=limit&&end>prefix&&
    !passages.some(p=>p.offset<=start&&p.offset+p.text.length>=end)))return;
  row.passages=[...row.passages??[],...passages].sort((a,b)=>a.offset-b.offset);
  return prefix;
}
