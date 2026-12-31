// Recognize a complete, self-contained read. A conjunction between requested
// fields of the same record is not a second operation. Unknown suffixes,
// including additional work after the lookup, must not be stripped.
export interface SingleQuery {
  tools:string[];
  hint:string;
  url?:string;
  savedResumeStatus?:boolean;
}
function request(input:string){
  if(input.length>180||/[\r\n\t]/.test(input))return "";
  return input.trim().replace(/[。！？!?]$/u,"").replace(/^(?:请|麻烦)?你?(?:帮我)?(?:先)?/u,"").trim();
}
const search=/^(?:查看|查询|核对|查找|查|看看?|搜(?:索)?)(?:一下|下)?\s*/u;
const amount="[一二两三四五六七八九十0-9]{1,3}";
function fields(list:string,allowed:RegExp){
  const values=list.replace(/^(?:只|仅)?(?:需|要|列出|返回|告诉我|给我|显示)?/u,"").split(/\s*(?:、|和|以及|及|与|并列出)\s*/u);
  return values.length<=6&&values.every(v=>allowed.test(v));
}

// "Daily" can be part of a publication title. Require the issue selector
// and a bounded read, not just a mention of the title.
export function singlePaperIssue(input:string){
  const q=request(input);
  if(!search.test(q))return false;
  const [subject,tail,...rest]=q.replace(search,"").split(/\s*[，,]\s*/u);
  return !rest.length&&/^Hugging\s*Face\s*(?:上|的)?(?:最近一期|最新一期|最新|本期|今天|今日)的?每日论文(?:榜单?|列表)?$/iu.test(subject)&&
    (tail===undefined||new RegExp("^(?:给我|推荐|列出|挑选?|选出|总结|归纳)"+amount+"(?:个|篇|条|项)(?:值得(?:一?读|关注)的|研究)?(?:论文|方向|主题|要点|亮点)$","u").test(tail));
}

function packageQuery(s:string):SingleQuery|undefined{
  const match=/^(?:npm|PyPI)\b\s*(?:上|中|的)?\s*(?:依赖包?|软件包|包)?\s*((?:@[a-z0-9_-]+\/)?[a-z0-9][a-z0-9_.-]{0,63})(?:[\s@]+v?\d+(?:\.\d+){1,3})?\s*(?:软件包|包)?(?:的|[，,])?\s*(.+)$/i.exec(s);
  if(!match)return;
  const info=/^(?:最新)?(?:版本号?|发版时间|发布时间|项目主页|主页|简介|许可证|描述)$/u;
  const checks=/^(?:已知|安全)?漏洞(?:信息)?$|^受影响(?:的)?版本$/u;
  if(!fields(match[2],new RegExp(info.source+"|"+checks.source,"u"))||info.test(match[2]))return;
  return /漏洞|受影响/.test(match[2])
    ?{tools:["package_vulns","package_info"],hint:"按指定包和版本核对公开通告，区分已知影响范围和未查到数据。"}
    :{tools:["package_info"],hint:"只核对包登记信息，区分项目主页和登记页。"};
}

export function singleQuery(input:string):SingleQuery|undefined{
  if(singlePaperIssue(input))return {tools:["hf_daily_papers"],hint:"只查本期论文榜，注明实际榜单日期。"};
  const q=request(input);
  if(!q)return;
  if(search.test(q)){
    const s=q.replace(search,"");
    const pkg=packageQuery(s);
    if(pkg)return pkg;
    const quote=/^(?:A股)?[\p{Script=Han}]{0,6}\s*[036]\d{5}\s*的?(?:当前|最新|实时)?(?:盘口报价|盘口|报价|行情|股价)(?:[，,]\s*(.+))?$/u.exec(s);
    if(quote&&!/每|定时|反复|自动|监控|订阅|监测|提醒|下单|买入|卖出|对比|还有|再查|另查|发送|交易|推送|通知|跟踪|持仓|及|和|与|并|账户|关注|保存|发给|写/.test(s.split(/\d/)[0])&&
       (!quote[1]||fields(quote[1],/^(?:价格|现价|股价|涨跌额|涨跌幅|成交额|换手率|开盘价|最低价|最高价)$/u)))
      return {tools:["ashare_quote"],hint:"按代码核对报价、涨跌幅和行情时点。"};
    const pair=/^(?:今日|今天|最新|当前)?\s*([A-Z]{3}|[\p{Script=Han}]{2,5})\s*(?:兑|对|\/)\s*([A-Z]{3}|[\p{Script=Han}]{2,5}?)\s*的?(?:最新)?汇率(?:[，,]\s*(?:用于?|给|供)(?:会计|财务)?做?(?:外币|货币|预算)?(?:折算|换算))?$/u.exec(s);
    if(pair&&pair.slice(1).every(c=>/^(?:[A-Z]{3}|人民币|美元|美金|欧元|港币|港元|日元|英镑|加元|澳元|瑞士法郎|新加坡元|韩元)$/u.test(c)))
      return {tools:["fx_rates"],hint:"标明基准币、目标币及参考汇率日期，不当作银行成交价。"};
    if(/^(?:我|当前)?(?:有没有|是否)(?:已经|已)?(?:存过|保存过?|录入过?|存储过?|上传过?)(?:我的?)?(?:求职)?简历(?:档案)?(?:[，,]\s*(?:只|仅)(?:反馈|说明|告诉我|返回)(?:当前)?(?:档案|简历|保存)?状态)?$/u.test(s))
      return {tools:["resume_status"],savedResumeStatus:true,hint:"仅核对已保存档案状态，未找到不能推断从未上传。"};
  }
  if(/^(?:列出|查看|查询|看看?|列一下)(?:当前)?(?:机器人(?:可见|加入|所在)(?:的)?)?飞书群(?:聊)?(?:的)?(?:名称|名单|列表|清单)(?:[，,]\s*(?:方便|用于|以便)(?:核对|确认)(?:工单|消息|通知)?接收群)?(?:[，,]\s*(?:不|不要|禁止)(?:发|发送)消息)?$/u.test(q))
    return {tools:["feishu_list_chats"],hint:"只列机器人可见的群名，不读消息，不向群内发送内容。"};
  const shop=/^(?:(?:仅|只)?在)?(京东|淘宝)(?:上)?(?:搜(?:索)?|查找|找)(?:一下)?\s*([\p{L}0-9 -]{2,30})[，,]\s*(?:列出|给我|推荐|挑选?)[一二两三四五六七八九十0-9]{1,2}(?:款|种|件|个)(?:商品|产品|候选|选项)(?:[，,]\s*(?:(?:不|不要|禁止)(?:加购|下单|支付|付款)[、，,]?)+)$/u.exec(q);
  if(shop&&!/购物车|店铺|和|及|以及|并|再|顺便|发给|入群|京东|淘宝|天猫|比价|定时|每[天日周]|任务|链接|提醒|下单|加购|购买|登录|支付|保存|通知|监控|推送/.test(shop[2]))
    return {tools:[shop[1]==="京东"?"jd_search":"taobao_search"],hint:"只查询候选商品。缺少登录态时说明限制，不能代为登录或操作购物车。"};
  const page=/^(?:(?:要做|正在做|为了|用于)(?:市场|行业|竞品|产品)?(?:调研|研究|分析)[，,]\s*)?(?:先)?(?:打开|读取|查看|阅读|访问)\s*(https?:\/\/[A-Za-z0-9.-]+(?:\/[A-Za-z0-9._~%/-]*)?)\s*(?:阅读|查看)?(?:主页|网站|网页|首页|页面|正文|文章)?(?:[，,]\s*(?:概括|总结|归纳|提炼)(?:它|网站|公司|产品|文章|页面)?的?(?:定位|要点|主要内容|核心观点|内容|主旨))?$/u.exec(q);
  if(page){
    try{
      const url=new URL(page[1]);
      if(url.hostname.includes("."))return {tools:["web_fetch","webpage_snapshot"],url:url.href,hint:"只读取指定地址，区分页面内容和推断，说明截断或无法访问的部分。"};
    }catch{/* Not a single valid URL. */}
  }
}
