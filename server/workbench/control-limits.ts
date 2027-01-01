// A prohibition may coordinate several verbs ("新建或修改") or objects
// ("在线文档/表格或监控"). Do not infer a grant, or match a keyword in
// the middle of an unrelated object such as a source URL or report title.
const negative = /(?:不要|请勿|禁止|不得|不能|不允许|不需要|无需|不用|不)(?:再|另外|另行)?((?:新建|新增|添加|创建|建立|另建|修改|改动|调整|删除|移除)(?:\s*(?:或|和|、|\/|及|与)\s*(?:新建|新增|添加|创建|建立|另建|修改|改动|调整|删除|移除))*)\s*([^，。；,;！!？?\n]+)/gu;
const split = /\s*(?:、|\/|或|和|以及|与|及)\s*/u;
const adding = /新建|新增|添加|创建|建立|另建/u;
const editing = /修改|改动|调整/u;
const removing = /删除|移除/u;

// Both rush tools can add an in-stock item, even for a stock check.
// "不要重复加购" limits duplicates on an authorized watch and is distinct.
const cartBan = /(?:不要|请勿|禁止|不得|不能|不允许|不需要|无需|不用|别|不)(?:(?:实际|自动|帮我|替我|代我|再|直接)|(?:下单|付款|结算|购买|支付)\s*(?:、|\/|或|和)\s*){0,6}(?:加入购物车|加到购物车|加购)(?!权限|功能|说明|记录|提示)/gu;

export function unsafeCartSource(type: unknown, config: unknown): boolean {
  if (type !== "jd" && type !== "taobao") return false;
  const fields = config as { mode?: unknown; autoAddToCart?: unknown } | undefined;
  return String(fields?.mode ?? "").trim() === "rush" && fields?.autoAddToCart !== false;
}

// An inline draft is a read-only deliverable unless the user independently
// asks to persist it. Quoted text and example instructions confer no authority.
export function inlineDraftOnly(text:string){
  const direct=text.replace(/(\x60{3,}|~{3,})[\s\S]*?(?:\1|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"|\x60[^\x60\n]*\x60/gmu," ");
  const request=/(?:^|[，。；！!?？\n,;]|请|我想|帮我)\s*(?:请)?(?:只|仅)(?:需要?|想要|要)?(?:在(?:当前)?(?:对话|会话|聊天)(?:里|中)?)?(?:给我|提供|输出|生成|起草|写|拟|返回|做)?[^。；，,;\n]{0,18}(?:草稿|初稿|话术草案|文案草案)(?=[，。；！!?？、,;\s]|$)/u;
  const save=/(?:写入|写进|另存为?|保存到?|导出|存入|发布|落盘|上传|录入|创建(?:一份|一个)?(?:文档|文件|表格|计划|监控|任务)|在线(?:文档|表格|演示)|\.(?:md|docx|xlsx|pptx|txt)\b)/i;
  return request.test(direct)&&!save.test(direct.replace(/(?:不要|不必|无需|不得|禁止|不)(?:再|另行)?(?:写入|保存|录入|创建|上传|发布|导出|落盘)[^。；，,;\n]*/g,""));
}

export function explicitControlLimits(instruction: string, denied: Set<string>): void {
  if(inlineDraftOnly(instruction)){
    for(const tool of ["write_file","resume_save","update_profile","remember","create_task","create_monitor","update_monitor",
      "schedule_task","cancel_schedule","add_source","add_calendar_source","add_webhook_source","update_source","remove_source",
      "feishu_configure","decide_message"])denied.add(tool);
  }
  const direct = instruction
    .replace(/(\x60{3,}|~{3,})[\s\S]*?(?:\1|$)/gu, " … ")
    .replace(/^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"|‘[^’\n]*’|'[^'\n]*'|\x60[^\x60\n]*\x60/gmu, " … ");
  function example(at: number) {
    return /(?:示例|例句|举例|例如|原文|摘录|假设|模板|转述|解释|并非|不是说)[^，。；\n]*$/u.test(direct.slice(Math.max(0, at - 48), at));
  }
  for(const match of direct.matchAll(/(?:不要|请勿|不|无需|禁止)(?:保存|记录|留存|存储|录入)(?:我的?|这份|个人)?简历/gu)){
    if(example(match.index))continue;
    denied.add("resume_save");
    denied.add("remember");
    denied.add("update_profile");
    if(!/(?:另存|导出|写入|保存到|生成文件)/.test(direct))denied.add("write_file");
  }
  // All four shopping actions can use a browser profile. When a browser
  // or a signed-in session is itself the stopping condition, removing only
  // the visible sign-in button would still allow a background search.
  const browserLimits = [
    /(?:不(?:要|得|许|允许|用)?|请勿|禁止|别|无需)(?:再|自动|直接)?(?:打开|开|启动|调用|使用|拉起|弹出|唤起)(?:任何|本地|系统|外部|购物)?浏览器/gu,
    /(?:需(?:要)?|必须|要求|涉及|遇到?)(?:先)?(?:扫码|账号)?(?:登录|授权登录|(?:打开|使用|启动)?浏览器(?:授权)?)(?:或(?:打开|使用|启动)?(?:浏览器|登录))?(?:时|的话|要求)?[，, ]*(?:就|即|则|请|立刻|直接|马上|立即){0,3}(?:停(?:止|下)?|中止|终止|别继续|不继续)/gu,
    /(?:仅|只)(?:允许|做|用|查)?(?:京东|淘宝|天猫)?未登录(?:公开|只读)?(?:检索|搜索|查询)/gu,
    /(?:京东|淘宝|天猫)[^。！？!?\n]{0,45}?(?:遇到?|需(?:要)?)授权[，, ]*(?:即|则|就|请)?停(?:止)?/gu,
  ];
  if (browserLimits.some(rule => [...direct.matchAll(rule)].some(match => !example(match.index)))) {
    for (const platform of ["jd", "taobao"]) {
      for (const action of ["browser_login", "search", "rush_cart", "purchase_handoff"])
        denied.add(platform + "_" + action);
    }
  }
  // A login check can open a browser. Do not infer consent from a request
  // for public results. Quoted examples and references to login records
  // are not action instructions.
  for (const match of direct.matchAll(/(?:(?:不要|勿|禁止|不得|不能|不可|不允许|别|不|无需)(?:自动|代我|帮我|扫码)?登录(?=[，、；。！？,;!?\s或和与及）)]|可查|即可|就能|也能|的公开|$)|未登录(?:公开|只读)(?:检索|搜索|查询))/gu)) {
    if (example(match.index)) continue;
    denied.add("jd_browser_login");
    denied.add("taobao_browser_login");
  }
  for (const match of direct.matchAll(/(?:不要|勿|禁止|不得|不能|不允许|别)写入(?=[，、；。！？,;!?\s或和）)]|$)/gu)) {
    if (!example(match.index)) denied.add("write_file");
  }
  // A purchase handoff can also offer one-click cart actions. Apply the
  // same boundary to direct, qualified and coordinated cart prohibitions.
  function denyPurchase() {
    for (const platform of ["jd", "taobao"]) {
      denied.add(platform + "_rush_cart");
      denied.add(platform + "_purchase_handoff");
    }
  }
  // An explicit public-only lookup cannot use login, cart or checkout.
  // A ban on signing in alone can still allow an existing read session.
  for (const match of direct.matchAll(/(?:无|没有)公开结果(?:就|即|则)停|(?:仅|只)(?:允许|限)?只读|(?:禁止|不可|请勿|不得|不能|不要|别|禁)(?:登录\s*(?:与|及|或|和|、)\s*)?(?:抢购|加购|加入购物车)(?!记录|说明|功能|权限)/gu)) {
    if (example(match.index)) continue;
    denyPurchase();
    for (const platform of ["jd","taobao"]) {
      if (/公开结果|只读/.test(match[0])) denied.add(platform + "_browser_login");
      if (/公开结果/.test(match[0])) denied.add(platform + "_search");
    }
  }
  for (const match of direct.matchAll(cartBan)) {
    if (example(match.index)) continue;
    denyPurchase();
  }
  // Repeated negations begin a new clause even after a list separator.
  const clauses = direct.replace(/、(?=(?:不要|请勿|禁止|不得|不能|不允许|不需要|无需|不用|不))/gu, "，");
  for (const match of clauses.matchAll(negative)) {
    const [, actions, clause] = match;
    if (example(match.index)) continue;
    const add = adding.test(actions), edit = editing.test(actions), remove = removing.test(actions);
    let online = false;
    for (const raw of clause.split(split)) {
      const item = raw.trim().replace(/^(?:我的?)?(?:(?:现有|已有|既有|任何)的?)?(?:新的?)?/u, "")
        .replace(/[）)]$/u, "");
      if (/^(?:事件|常驻)?(?:监控|关注任务)$/u.test(item)) {
        if (add) denied.add("create_monitor");
        if (edit) denied.add("update_monitor");
      } else if (/^(?:数据)?来源$|^数据源$/u.test(item)) {
        if (add) for (const name of ["add_source", "add_webhook_source", "add_calendar_source"]) denied.add(name);
        if (edit) denied.add("update_source");
        if (edit || remove) denied.add("remove_source");
      } else if (add && /^(?:在线)?(?:文档|表格)$/u.test(item) && (online || item.startsWith("在线"))) {
        online = true;
        const names = item.endsWith("文档")
          ? ["docs_create", "docs_import_docx", "docs_duplicate", "docs_translate"]
          : ["sheets_create", "sheets_import", "sheets_duplicate"];
        for (const name of names) denied.add(name);
      } else break;
    }
  }
}
