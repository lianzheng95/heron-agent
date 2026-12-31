type Metric = { likes: number; downloads: number };
const id = /(?<![\w/-])([\w.-]{1,96}\/[\w.-]{1,96})(?![\w/-])/g;
const metric =
  /(?:(♥|点赞(?:数|量)?|获赞|↓|下载(?:数|量)?)(?:为|是)?\s*[:：]?\s*(\d{1,15}(?:\.\d{1,3})?)\s*(万|亿)?|(\d{1,15}(?:\.\d{1,3})?)\s*(万|亿)?\s*\+?\s*(个赞|赞|次下载))/g;

// Cross-check an actual catalog row only. No external titles, URLs or
// free-form text are inserted into later prompts.
export function catalogMetrics() {
  const values = new Map<string, Metric | null>();
  function observe(text: string) {
    for (const m of text
      .slice(0, 16000)
      .matchAll(/^- ([\w.-]{1,96}\/[\w.-]{1,96}) \(♥(\d{1,15}) · ↓(\d{1,15})(?: · [^\n]*)?\)\r?$/gm)) {
      const [, key, likes, downloads] = m;
      const prior = values.get(key);
      if (prior === null) continue;
      if (prior && (prior.likes !== +likes || prior.downloads !== +downloads)) values.set(key, null);
      else values.set(key, { likes: +likes, downloads: +downloads });
    }
  }
  function inspect(answer: string) {
    if (!values.size) return;
    for (const line of answer
      .slice(0, 16000)
      .replace(/(\d),(?=\d{3}\b)/g, "$1")
      .split(/[\n。;；]/)) {
      if (
        /目标|假设|假如|示例|以前|原先|对比|相比|预计|增长|减少|至少|不超过|不是|并非|不代表|上限|下限|阈值|差值|合计|如果|环比|同比|上一轮|此前/.test(
          line,
        )
      )
        continue;
      const names = new Set([...line.replace(/https?:\/\/\S+/g, "").matchAll(id)].map((m) => m[1]));
      if (names.size !== 1) continue;
      const row = values.get([...names][0]);
      if (!row) continue;
      const reportedFields = [...line.matchAll(metric)];
      const likes = (m: RegExpMatchArray) => (m[1] || m[6]).includes("赞") || m[1] === "♥";
      // Abbreviated model names may follow the only full ID. Do not
      // associate two rows of numbers with the one visible identifier.
      if (new Set(reportedFields.map(likes)).size !== reportedFields.length) continue;
      for (const m of reportedFields) {
        const number = m[2] || m[4],
          unit = m[3] || m[5];
        const isLike = likes(m);
        const expected = isLike ? row.likes : row.downloads;
        const scale = unit === "万" ? 10000 : unit === "亿" ? 1e8 : 1;
        const reported = Number(number) * scale;
        const plus = m[0].includes("+") || line[m.index! + m[0].length] === "+";
        const tolerance = unit ? scale / 10 ** (number.split(".")[1]?.length ?? 0) : 0;
        if (plus ? expected < reported : Math.abs(reported - expected) > tolerance) {
          return (
            "按本轮模型目录中同一完整标识对应的" +
            (isLike ? "点赞数 ♥" : "下载量 ↓") +
            "逐字复核，勿混用其他条目或估算。没有要求的附加数值可省略"
          );
        }
      }
    }
  }
  return { observe, inspect };
}
