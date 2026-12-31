export const urls = {
  py: "https://www.python.org/about/",
  sqlite: "https://www.sqlite.org/about.html",
  w3: "https://www.w3.org/WAI/fundamentals/accessibility-intro/",
  ex: "https://example.com/",
  mdn: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/404",
  ietf: "https://www.rfc-editor.org/rfc/rfc9110.html",
  mo: "https://www.mozilla.org/en-US/about/manifesto/",
  git: "https://git-scm.com/about",
  cc: "https://creativecommons.org/licenses/by/4.0/",
  npm: "https://www.npmjs.com/package/vite",
  node: "https://nodejs.org/en/about",
  pypi: "https://pypi.org/project/requests/",
  python: "https://www.python.org/",
  rust: "https://www.rust-lang.org/",
  nasa: "https://science.nasa.gov/moon/facts/",
  who: "https://www.who.int/news-room/fact-sheets/detail/physical-activity",
  wx: "https://www.w3.org/WAI/tips/designing/",
  time: "https://www.iana.org/help/example-domains",
  z: "https://zod.dev/",
  sd: "https://www.stardewvalley.net/",
  feed: "https://www.python.org/blogs/rss/",
  go: "https://go.dev/",
  css: "https://www.w3.org/Style/CSS/Overview.en.html",
};
export const tools = {
  p: "package_info",
  h: "hn_search",
  top: "hn_top_stories",
  m: "hf_search_models",
  daily: "hf_daily_papers",
  a: "arxiv_search",
  w: "weather_forecast",
  x: "fx_rates",
  coin: "crypto_quote",
  pod: "podcast_search",
  git: "github_repo_releases",
  issue: "github_repo_issues",
  v: "v2ex_topics",
  stock: "ashare_quote",
  quant: "ashare_quant_analyze",
  screen: "ashare_screen",
  up: "uptime_check",
  pm: "pubmed_search",
  or: "openreview_papers",
  steam: "steam_app_details",
  sn: "steam_news",
  snap: "webpage_snapshot",
  web: "fetch_url",
  train: "rail_train_search",
  trip: "travel_search_links",
  price: "travel_price_feed_status",
  mt: "meituan_search_links",
  dp: "dianping_search_links",
  f: "read_file",
  ls: "list_files",
  act: "list_activities",
  src: "list_sources",
  cal: "calendar_upcoming",
  event: "calendar_search",
  note: "notes_search|notes_read",
  nr: "notes_recent",
  mail: "mail_search|mail_recent",
  ali: "alipay_summary",
  at: "alipay_transactions",
  fin: "finance_summary",
  ft: "finance_transactions",
  hs: "health_summary",
  hm: "health_metrics",
  sk: "skydive_activity",
  sp: "skydive_patterns",
  code: "github_search_code",
  resume: "resume_status",
  jobs: "jobs_public_search",
  doc: "docs_read|docs_search",
  dc: "docs_create",
  da: "docs_append_blocks|docs_insert_blocks",
  sht: "sheets_read_range|sheets_get_workbook",
  sc: "sheets_create",
  sw: "sheets_write_range",
  deck: "slides_get_deck",
  slide: "slides_create",
  add: "slides_add_slide",
  oc: "office_capabilities",
  os: "office_search",
  of: "office_list_folders",
  folder: "office_create_folder",
};
const expand = (q) =>
  q.replace(/@(\w+)/g, (_, k) => {
    if (!urls[k]) throw Error(k);
    return urls[k];
  });
export function turn(s) {
  const [keys, ...t] = s.split(" "),
    q = expand(t.join(" "));
  const need = keys === "-" ? [] : keys.split("+").map((k) => tools[k] || k);
  if (!q) throw Error(s);
  return {
    q: q + "（限本轮简答，尽量在180字内，注明依据，缺数据直说。除明确要求的隔离办公副本，勿写入或对外操作。）",
    need,
    freeze: keys === "-" && /不查|不再|只用|沿用|仅用|不要再/.test(q),
  };
}
// A row specifies two stand-alone problems, a follow-up, a synthesis,
// then a longer decision with a second source, revision and handover.
export const matrix = [];
export function group(layer, subject, a, b, c, d, e, kind = "业务") {
  const packs = [[a], [b], c, d, e];
  for (const [i, pack] of packs.entries()) {
    if (!Array.isArray(pack) || !pack.length) throw Error(subject);
    const id = layer[0] + "-" + subject + "-" + (i + 1);
    const turns = pack.map(turn);
    matrix.push({
      id,
      layer,
      subject,
      level: ["基础", "基础", "进阶", "协作", "长程"][i],
      kind: Array.isArray(kind) ? kind[i] : kind,
      turns,
    });
  }
}
export const P = (...args) => group("plugin", ...args);
export const W = (...args) => group("workbench", ...args);
export const pair = (a, b) => [a, "- 只用前一轮证据，" + b];
export const long = (a, b, change, final) => [
  a,
  b,
  "- 不再查询。列出两轮信息中能互证和不能互证的部分，指出一条最容易误判的结论。",
  "- 只用已有记录。" + change,
  "- 沿用最新约束，不再查询。" + final + "，保留可核对的首轮证据和一个尚待确认项。",
];
