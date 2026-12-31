import type {PluginService} from "../plugins/service.js";
import type {Source} from "../types.js";
import {resolveVaultRoot} from "../plugins/builtin/obsidian.js";
import {str} from "../plugins/http-kit.js";
import {lessonLimit,showKey} from "../podcast-brief.js";
export {showKey};

import {feedAddress,type BoundShow,type ShowRequest} from "../plugins/bindings.js";
export {feedAddress,type BoundShow,type ShowRequest};

export function requestedShow(raw:string,positive:string):ShowRequest|undefined{
  if(!/(?:只|仅)(?:用|使用|依据)(?:这个|这一|该)播客来源/.test(positive)||
      !/播客(?:工具)?(?:读取|查询|获取|查看)\s*(?:的)?(?:最新|最近)\s*\d{1,2}\s*集/.test(positive)||
      !/Shownotes|节目笔记/i.test(positive)||/另一个|两档|多档|第二档|订阅地址|逐字稿|转录|下载音频/.test(positive))return;
  const found=[...raw.matchAll(/播客(?:工具)?(?:读取|查询|获取|查看)\s*(?:「([^」\n]{1,160})」|“([^”\n]{1,160})”|"([^"\n]{1,160})")\s*的?(?:最新|最近)\s*(\d{1,2})\s*集/g)];
  if(found.length!==1)return;
  const [,a,b,c,n]=found[0];
  const title=showKey(a??b??c),count=Number(n);
  if(!title||count<1||count>30)return;
  const limit=lessonLimit(raw);
  return limit?{title,count,lessonLimit:limit}:{title,count};
}

export function bindShow(request:ShowRequest,sources:Source[]):BoundShow|undefined{
  const feeds=sources.filter(s=>s.type==="podcast");
  const exact=feeds.filter(s=>showKey(s.name)===request.title);
  // A local label such as "Course 01: Learning Hour" may prefix a show
  // name. Never choose by list order. Check the actual RSS title as well.
  const matches=exact.length?exact:feeds.filter(s=>{
    const raw=showKey(s.name);
    const name=request.allowLabel?raw.replace(/\s+(?:podcast\s+)?rss$/i,""):raw;
    if(request.allowLabel&&name===request.title)return true;
    if(!name.endsWith(request.title))return false;
    const label=name.slice(0,-request.title.length);
    return /(?:[:|\]]\s*|\d\s+)$/.test(label);
  });
  if(matches.length!==1)return;
  const source=matches[0];
  const feed=feedAddress(str(source.config.feedUrl)||str(source.config.url));
  if(feed)return {...request,sourceId:source.id,feed};
}

export function podcastSpec(show:ShowRequest){
  return {
    description:"只查指定订阅最新 "+show.count+" 集的题录与 Shownotes 片段。先不加筛选，缺少信息请注明。仅凭片段无法确认音频或节目页内容。",
    parameters:{type:"object",properties:{
      feedUrl:{type:"string",enum:[""],description:"本轮已绑定订阅，省略此项或留空"},
      limit:{type:"integer",minimum:1,maximum:show.count,description:"最多返回集数，默认 "+show.count},
      query:{type:"string",description:"可选，仅筛选这批单集的标题和节目笔记"},
    },additionalProperties:false},
  };
}

export function boundVault(plugins:PluginService){
  const configured=str(plugins.config("obsidian").vaultPath);
  const paths=configured?[configured]:plugins.store.listSources().filter(s=>s.type==="obsidian").map(s=>str(s.config.path)).filter(Boolean);
  if(!paths.length)return;
  const roots=paths.map(resolveVaultRoot);
  const first=roots[0];
  if(first.ok&&roots.every(v=>v.ok&&v.root===first.root))return first.root;
}
