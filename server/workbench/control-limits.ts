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

export function explicitControlLimits(instruction: string, denied: Set<string>): void {
  const direct = instruction
    .replace(/(\x60{3,}|~{3,})[\s\S]*?(?:\1|$)/gu, " … ")
    .replace(/^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"|‘[^’\n]*’|'[^'\n]*'|\x60[^\x60\n]*\x60/gmu, " … ");
  function example(at: number) {
    return /(?:示例|例句|举例|例如|原文|摘录|假设|模板|转述|解释|并非|不是说)[^，。；\n]*$/u.test(direct.slice(Math.max(0, at - 48), at));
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
  for (const match of direct.matchAll(cartBan)) {
    if (example(match.index)) continue;
    denied.add("jd_rush_cart");
    denied.add("taobao_rush_cart");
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
