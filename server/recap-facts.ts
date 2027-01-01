// Keep only typed, bounded fields from successful public reads. No raw URLs,
// excerpts, arguments or arbitrary titles are carried into a later prompt.
const publicTools = new Set([
  "meituan_search_links",
  "steam_app_details",
  "steam_news",
  "package_info",
  "ashare_quote",
  "ashare_quant_analyze",
  "webpage_snapshot",
  "fetch_url",
  "uptime_check",
  "pubmed_search",
  "arxiv_search",
  "podcast_search",
  "hn_search",
  "hf_search_models",
  "v2ex_topics",
  "github_repo_releases",
  "github_repo_issues",
]);

export function publicReceipt(name: string, raw: string, reply: string) {
  if (!publicTools.has(name) || !raw) return;
  const text = raw.slice(0, 1600).replace(/\r/g, "");
  const visible = reply.slice(0, 2200);
  if (name === "ashare_quote") {
    const facts = [];
    for (const line of text.split("\n")) {
      const item = line.match(
        /\(((?:SH|SZ|BJ)(\d{6}))\): \*\*¥([\d.]+)\*\*.*行情时间 (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/,
      );
      if (!item || !visible.includes(item[2])) continue;
      const fields = [
        ...line.matchAll(/(昨收|今开|最高|最低|成交额|换手|均价|PE-TTM|PB) (-?[\d.]{1,16}[万亿%]?)/g),
      ];
      facts.push(item[1] + " " + item[4] + " 现价" + item[3] + " " + fields.map((f) => f[0]).join(" "));
    }
    return facts.length ? facts.slice(0, 2).join("；") : undefined;
  }
  if (name === "ashare_quant_analyze") {
    const facts = [];
    for (const section of text.split(/^### /m).slice(1)) {
      const item = section.match(
        /^[^\n]{1,54}（((?:SH|SZ|BJ)(\d{6})) [^\n]{1,40}量化评分 \*\*(\d{1,3})\/100\*\*[^\n]*\n- \*\*实时行情（[^）\n]{1,24} · (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)）\*\*：现价 \*\*¥(\d{1,8}(?:\.\d{1,4})?)\*\*/,
      );
      if (!item || !visible.includes(item[2]) || Number(item[3]) > 100) continue;
      facts.push(
        item[1] + " 仅本次快照 " + item[4] + " 现价" + item[5] + " 量化评分" + item[3] + "/100，不推断后续变化",
      );
    }
    return facts.length ? facts.slice(0, 2).join("；") : undefined;
  }
  if (name === "steam_app_details") {
    const id = text.match(/AppID: (\d{1,12})）/);
    if (!id) return;
    const date = text.match(/^- 发售日期：([\dA-Za-z年月日.,/ -]{4,32})$/m)?.[1];
    const labels = [...text.matchAll(/^- (开发商|发行商|类型|价格|商店页|简介)：/gm)].map((m) => m[1]);
    // Do not carry arbitrary release descriptions across the trust boundary.
    return [
      "商店 AppID " + id[1],
      date && /\d{4}/.test(date) && /^[\d年月日.,/ -]+$/.test(date) ? "发售日期 " + date : "",
      labels.length ? "列有" + labels.join("、") : "",
    ]
      .filter(Boolean)
      .join("；");
  }
  if (name === "steam_news") return "新闻条目，不代表已读正文或核实发布者身份";
  if (name === "package_info") {
    const m = text.match(/^包名: .+? \((npm|PyPI)\)\n最新版本: ([0-9][\d.]{0,30}(?:-[0-9a-z.-]{1,15})?)\s*$/im);
    if (!m) return;
    const date = text.match(/^发布时间: (\d{4}-\d\d-\d\d)/m)?.[1];
    const license = text.match(
      /^许可证: (MIT|Apache-2\.0|ISC|BSD-[23]-Clause|MPL-2\.0|GPL-[23]\.0(?:-only)?|Unlicense)$/m,
    )?.[1];
    return [
      m[1],
      m[2],
      date,
      license ? "许可 " + license : /^许可证:/m.test(text) ? "许可看原回执" : "摘录未见许可，不补猜",
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (name === "meituan_search_links") {
    const links = [
      ...text.matchAll(/^- (关键词检索|外卖首页（未带筛选条件）)：https:\/\/www\.meituan\.com\/\S+$/gm),
    ];
    if (new Set(links.map((x) => x[1])).size === 2 && links.length === 2)
      return "本次共2个美团入口（1个关键词检索，1个通用外卖首页），未返回店铺或评分";
    return;
  }
  if (name === "webpage_snapshot") {
    const date = text.match(/抓取完成时间：([\d.T:Z-]{19,26})/)?.[1];
    const headers = text.split("\n\n", 1)[0];
    const ignore = headers.match(/^- 提取条件：[^\n]{0,100}忽略数字：(是|否)$/m);
    // Admit a digest only in the generated metadata block, never page text.
    const fingerprint = headers.match(
      /^- 提取条件：[^\n]{0,200}忽略数字：[是否]\n- SHA-256 指纹：([a-f0-9]{64})\n- Dedupe ID：webdiff:[a-f0-9]{10}:([a-f0-9]{12})$/m,
    );
    const fields = [...headers.matchAll(/^- (SHA-256 指纹|Dedupe ID|ETag|Last-Modified)[:：]/gm)];
    return [
      "单次快照",
      date && "抓取 " + date,
      ignore && "忽略数字=" + ignore[1],
      fingerprint && fingerprint[1].startsWith(fingerprint[2]) && "SHA-256=" + fingerprint[1],
      fields.length && "列有" + fields.map((x) => x[1]).join("、"),
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (name === "uptime_check") return "一次可用性探测，不能作全文或长期可用性证据";
  if (name === "fetch_url") return "网页正文摘录，译文和转述不可当作原句";
  if (name === "podcast_search") return "播客目录，署名只对应同条节目，未核实单集内容";
  if (name === "hf_search_models") return "社区目录，下载和点赞不能代替基准测试";
  if (name === "hn_search" || name === "v2ex_topics") return "讨论列表，仅支持条目所示信息，顺序未必代表热度";
  if (name === "github_repo_releases") {
    // Preserve scope, without forwarding release Markdown as instructions.
    const details = /^- [^\n]+ \[(?:\d{4}-\d\d-\d\d|日期未知)\][^\n]*\n  (?!https?:\/\/)[^\s]/m.test(text);
    return "仓库发布单页样本，不能据此判断总数、包仓库状态或兼容性" +
      (details ? "。原回执含发布说明片段。可建议核对兼容项，勿断言只返回日期和标签" : "");
  }
  if (name === "github_repo_issues") return "仓库议题列表，不证明已复现或修复";
  const ids =
    name === "pubmed_search"
      ? [...text.matchAll(/PMID[\s:：]+(\d{6,10})/gi)]
      : [...text.matchAll(/arxiv\.org\/abs\/(\d{4}\.\d{4,5}(?:v\d+)?)/gi)];
  const cited = ids
    .map((m) => m[1])
    .filter((id) => visible.includes(id))
    .slice(0, 4);
  return cited.length ? "题录对应编号 " + cited.join("、") : undefined;
}
