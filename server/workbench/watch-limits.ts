import type {Source,SourceType} from "../types.js";

// This narrows a monitor creation request. It must never infer consent to
// add an item, generate a credential, or turn on a disabled connector.
export interface WatchLimits {
  types: SourceType[];
  existing: boolean;
  names: string[];
  tools: string[];
  interval?: number;
  budget?: number;
  quantity?: number;
  cartRequested: boolean;
}

export function watchLimits(instruction:string):WatchLimits|undefined {
  const text=instruction.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|"[^"\n]*"/gm," ");
  const direct=text.replace(/「[^」]*」/gu," ");
  if(/举例|示例|假如|假设|如何|引用|原文如下|模拟指令|不要只|不只是|并非只|不限于/.test(direct))return;
  const existing=/(?:只|仅)(?:走|用|发)?站内(?:提醒|通知)/.test(direct)&&/监控|关注任务/.test(direct)&&
    /(?:不要|不|禁止|不得)重复(?:新)?建(?:信息)?来源/.test(direct)&&/电商|好价|竞品|补货|比价/.test(text);
  const single=/(?:只做|只建|只创建)这一个(?:抢购)?(?:盯守|监控|关注任务)/.test(direct)&&/抢购|补货|加购/.test(direct)&&
    /提醒我本人|只走站内|本地提醒/.test(direct)&&!/飞书|telegram|webhook|邮箱|短信|钉钉/i.test(direct);
  if(!existing&&!single)return;
  const names=existing?[...text.matchAll(/(?:[①-⑳]|(?:^|\n)\s*\d+[.、)])\s*「([^」\n]+)」/gu)].map(m=>m[1]):[];
  const platforms:SourceType[]=[];
  if(/淘宝|天猫|taobao\b/i.test(text))platforms.push("taobao");
  if(/京东|\bjd\b/i.test(text))platforms.push("jd");
  if(!existing&&platforms.length!==1)return;
  const types:SourceType[]=existing?["rss","webpage_diff",...platforms]:platforms;
  const permission=direct.replace(/(?:不要|禁止|避免|不得|不)重复(?:加购|加入购物车)/g,"");
  const cartRequested=/自动(?:帮我)?(?:加入购物车|加购)/.test(permission)&&
    !/(?:不要|禁止|不许|不能|不得|无需|不用|不允许|别|不|先确认|经我同意|批准后|假如|例子)[^。；，\n]{0,24}(?:加入购物车|加购)|(?:加购|加入购物车)[^。；，\n]{0,12}(?:需要?确认|需我批准|等我同意|暂缓)|请先问我/.test(permission);
  const tools=existing?["notify_user","webpage_snapshot","web_fetch"]:["notify_user"];
  if(!existing||cartRequested)for(const p of platforms)tools.push(p+"_browser_login",p+"_search",p+"_purchase_handoff");
  // Keep limits on single-item requests. Do not infer thresholds across
  // different products, or use a rejected interval ("不要用 30 秒").
  const number=(re:RegExp)=>{
    const hits=[...direct.matchAll(re)];
    if(!existing&&hits.length===1)return Number(hits[0][1].replaceAll(",",""));
  };
  return {types,existing,names,tools,cartRequested,
    interval:number(/每(?:隔)?\s*(\d+)\s*秒/g),
    budget:number(/预算(?:上限|为|不超过)?\s*[¥￥]?\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*元/g),
    quantity:number(/只(?:买|抢|加购)\s*(\d+)\s*[台个件套瓶]/g)};
}

export function visibleWatchSource(watch:WatchLimits,source:Source){
  return watch.types.includes(source.type)&&(!watch.names.length||watch.names.includes(source.name));
}

// Validate against the *normalized* connector config, including defaults.
// The platform's rush source owns stock polling. Never ask a worker to
// re-add an item to the cart on receipt of its event.
export function watchConfigError(watch:WatchLimits,config:Record<string,unknown>){
  if(watch.existing)return "请绑定指定的已有来源。";
  if(config.mode!=="rush")return "请使用抢购模式。";
  if(config.autoAddToCart!==false&&!watch.cartRequested)return "未授权加购，请关闭自动加购。";
  if(watch.interval!==undefined&&config.pollSeconds!==watch.interval)return "巡检频率与本轮要求不一致。";
  if(watch.quantity!==undefined&&config.quantity!==watch.quantity)return "数量与本轮要求不一致。";
  if(watch.budget!==undefined&&config.maxPrice!==watch.budget)return "价格上限与本轮预算不一致。";
}

export function watchGuide(watch:WatchLimits){
  return [
    "按用户限定的来源建立监控。仅在站内通知。不得提交订单、预约、结算或付款。",
    watch.existing?"先核对已有来源，使用 sourceIds。不能新增或改写来源。":
      "先用本平台扫码工具 checkOnly=true 检查登录态。核对店铺、型号、规格和预算，缺少匹配项就请用户确认，禁止替代。只建一个 mode=rush 来源，明确填写 pollSeconds、quantity、maxPrice、autoAddToCart。",
    watch.interval===undefined?"":`用户要求 pollSeconds=${watch.interval}。`,
    "只有明确授权才能加购。由来源处理，收到事件不重复操作。区分加购入口、实际入车回执和提醒回执。",
    "当前会话有其他运行中任务时，先让用户确认是否启动新任务、是否保留原任务。",
  ].filter(Boolean).join("\n");
}
