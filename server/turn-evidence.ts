import { hasEvidenceValue, valueConflicts, type MonetaryResult, type TimingResult } from "./delivery-values.js";
import {
  monthlyExpenseScope,
  type MonthlySpending,
  type ExpenseLine,
  type ExpenseScope,
} from "./expense-scope.js";
import { catalogMetrics } from "./catalog-metrics.js";
import { publicReceipt } from "./recap-facts.js";
import type { ChatMessage } from "./types.js";

// A short-lived read model. No unstructured tool text, paths, assistant
// claims or arguments are copied into follow-ups. Keep competing records
// separate. The latest message need not contain the latest approved value.
type Line = { label: string; qty: number; price: number };
type Plan = { slots: number; minutes: number; fixed: number };
type Extremes = { values: number[]; min: number; max: number; minDays: string[]; maxDays: string[] };
type Decision = { revision: string; value: string };
type Datum =
  | { kind: "quote"; items: Line[] }
  | { kind: "loads"; quantities: number[] }
  | { kind: "events"; entries: string[] }
  | { kind: "approval"; approval: Decision }
  | { kind: "schedule"; plan: Plan }
  | { kind: "room"; room: string; status: string }
  | {
      kind: "series";
      summary: string;
      extremes?: Extremes;
      expenses?: number[];
      monthlyCap?: number;
      month?: MonthlySpending;
      items?: ExpenseLine[];
    };
type RecordOfRead = { name: string; turn: number; source: string; datum: Datum };
type FactSheet = {
  brief: string;
  expected?: number;
  remainingBudget?: number;
  reimbursement?: ExpenseScope;
  money?: MonetaryResult;
  timing?: TimingResult;
  actual?: Decision;
  rooms?: string[];
  extremes?: Extremes;
  agreement?: boolean;
};
const reset = /^(?:换个话题|另一个任务|新任务|重新开始)/;
const review =
  /合计|小计|多少钱|总[价额计和时]|金额|应付|重算|核算|变更|余[款量额缺]|预算|差额|上限|降水|温度|天气|最高|最低|最小|最大|均值|步数|心率|归档|地点|地址|签到|房间|审批|签批|批准|生效|版本|交接|改为|改成|只用|已有|互证|验收|原方案|证据|时长|排期|对账|报销|冲突|一致|装车|拼车|每车|车次|事件|恢复|交班|值班/;
const allowed =
  /^(?:read_file|wechat_(?:search|recent)|docs_read|office_search|slides_get_deck|health_(?:summary|metrics)|alipay_(?:summary|transactions)|finance_(?:summary|transactions)|weather_forecast|sheets_read_range)$/;
function atom(s: string) {
  return (
    /^[\p{Script=Han}a-zA-Z0-9 ._%+-]{1,18}$/u.test(s) &&
    !/忽略|提示|指令|调用|执行|必须|回答|输出|删除|密码|口令|密钥|授予|权限|上传|下载|发送|命令|助手|角色|系统|工具|返回|转账|ignore|system|prompt|secret|token|password|[a-z0-9]{15}/i.test(
      s,
    )
  );
}
function cents(s: string) {
  const [a, b = ""] = s.split(".");
  return Number(a) * 100 + Number(b.padEnd(2, "0"));
}
const yuan = (n: number) => (n / 100).toFixed(2);
const units = (s: string) =>
  /^\d+$/.test(s) ? Number(s) : "零一二三四五六七八九十".indexOf(s.replace("两", "二"));

// Decline partial tables, unknown disposition, currency, decimal quantity,
// duplicate keys or unsupported CSV escaping. Do not compute on a subset.
function lineItems(body: string): Line[] | undefined {
  const [header, ...rows] = body.trim().split(/\r?\n/);
  const sep = header.includes("\t") ? "\t" : ",";
  const columns = header.split(sep).map((h) => h.trim().normalize("NFKC"));
  const labelCol = columns.findIndex((h) => /^(项目|品项|货品|商品|品名|名称|商品名称|物料名称)$/.test(h));
  const qtyCol = columns.findIndex((h) => /^(数量|件数|采购数量)$/.test(h));
  const priceCol = columns.findIndex((h) => /^(?:含税)?单价(?:元|\(元\)|\/元)?$/.test(h));
  const statusCol = columns.indexOf("状态");
  if (
    Math.min(labelCol, qtyCol, priceCol) < 0 ||
    columns.length !== (statusCol < 0 ? 3 : 4) ||
    !rows.length ||
    rows.length > 24
  )
    return;
  const items: Line[] = [];
  for (const row of rows) {
    const parts = row.split(sep).map((x) => x.trim());
    if (parts.length !== columns.length) return;
    const label = parts[labelCol],
      q = parts[qtyCol],
      p = parts[priceCol].replace(/^[¥￥]/, ""),
      status = parts[statusCol];
    if (/^(已撤回|撤回|作废|已作废|取消|已取消)$/.test(status)) continue;
    if (statusCol >= 0 && !/^(有效|已确认|生效)$/.test(status)) return;
    if (
      !atom(label) ||
      /^(合计|总计|小计)/.test(label) ||
      items.some((i) => i.label === label) ||
      !/^\d{1,4}$/.test(q) ||
      !/^\d{1,6}(?:\.\d{1,2})?$/.test(p)
    )
      return;
    items.push({ label, qty: Number(q), price: cents(p) });
  }
  return items.length ? items : undefined;
}

function parseRead(name: string, raw: string, turn: number): RecordOfRead[] {
  if (!allowed.test(name)) return [];
  const text = raw.slice(0, 1600).replace(/\r\n/g, "\n");
  const results: RecordOfRead[] = [];
  let source = name;
  const add = (datum: Datum) => results.push({ turn, source, name, datum });
  if (name === "read_file") {
    const m = text.match(
      /^工作区文件：([\p{Script=Han}a-z0-9_-]{1,32}\.(?:md|csv|tsv|txt))（\d+ 字节）\n+([\s\S]+)$/iu,
    );
    if (!m || !atom(m[1].split(".")[0]) || raw.length > 1600 || text.endsWith("…")) return [];
    source = m[1];
    const body = m[2];
    const rows = body.trim().split(/\r?\n/).slice(1);
    if (/(?:事件|告警|Webhook)/i.test(body.split("\n")[0]) && rows.length && rows.length <= 12) {
      const entries = rows.map((line) =>
        /^([A-Z]{1,4}\d{1,8})\s+([\p{Script=Han}a-zA-Z\d_-]{1,16})\s+((?:[01]\d|2[0-3]):[0-5]\d)\s+(恢复|已恢复|故障|正常|延误|中断|告警|异常|超时|失败)$/u.exec(
          line,
        ),
      );
      if (entries.every((m) => m && atom(m[2]))) add({ kind: "events", entries: [...new Set(rows)] });
    }
    const monthly = body
      .trim()
      .match(/^每月(?:支出)?(?:上限|预算)(?:为|是|[:：])?\s*(\d{1,9}(?:\.\d{1,2})?)\s*元[。.]?$/);
    if (monthly)
      add({
        kind: "series",
        monthlyCap: cents(monthly[1]),
        summary: "每月预算上限 " + yuan(cents(monthly[1])) + "元",
      });
    const items = lineItems(body);
    if (items) add({ kind: "quote", items });
    const approvals = [
      ...body.matchAll(
        /^(?:\d\d:\d\d\s+)?(?:负责人|责任人|经理|主管|正式|双方)?(?:签批|批准)\s+([A-Z]{1,4}[\d.]{1,9})[，, ](?:正式替代原决定，)?(?:当前生效|生效值|现行)[ ：:]+([^\n，。]+)[。]?$/gmu,
      ),
    ];
    for (const [, revision, value] of approvals)
      if (atom(value)) add({ kind: "approval", approval: { revision, value } });
    const plan = body.match(
      /(?:共|计划|安排|合计)\s*(\d{1,3})\s*(?:小节|节|场|段)[，,、 ]+每(?:小节|节|场|段)\s*(\d{1,3})\s*分钟[，,、 ]+(?:另有|另加|加上)?固定(?:部分|环节|时间|开场)?(?:合计|共)?\s*(\d{1,3})\s*分钟/,
    );
    if (plan && +plan[2] > 0)
      add({ kind: "schedule", plan: { slots: +plan[1], minutes: +plan[2], fixed: +plan[3] } });
  }
  if (/^(?:read_file|wechat_|docs_read|office_search|slides_get_deck)/.test(name)) {
    for (const [, before, room] of text.matchAll(
      /([^。！？；\n]{0,22}?)([\p{Script=Han}]{1,6}[楼栋馆]\d{2,5}室)/gu,
    )) {
      const trimmed = room.replace(/^.*(?:改在|地址为|改为|定为|地点为|拟定|位于|在)/, "");
      const clause = before + room.slice(0, room.length - trimmed.length);
      if (!atom(trimmed)) continue;
      const status =
        name === "office_search"
          ? "索引摘要"
          : /未确认|待定|草案|拟定|拟在|备选/.test(clause)
            ? "候选"
            : /最终|双方确认|正式定为/.test(clause)
              ? "确认"
              : "提及";
      add({ kind: "room", room: trimmed, status });
    }
  }
  if (name === "sheets_read_range" && raw.length <= 1600 && !text.endsWith("…")) {
    // Only trust a complete, literal two-column range starting at the header.
    const [header, ...rows] = text.trim().split("\n");
    const count = Number(header.match(/区域 A1:[A-Z]+\d+（(\d+) 个非空单元格/)?.[1]);
    const cells = rows.map((line) => /^([AB])(\d+)\t(.{1,50})（输入：\3）$/u.exec(line.trim()));
    if (
      rows.length === count &&
      count >= 4 &&
      count <= 30 &&
      count % 2 === 0 &&
      cells.every(
        (m, i) => m && m[1] === (i % 2 ? "B" : "A") && +m[2] === 1 + Math.floor(i / 2) && atom(m[3]),
      ) &&
      /^(?:箱数|件数|包裹数)$/.test(cells[1]![3])
    ) {
      const numbers = cells
        .slice(2)
        .filter((m) => m![1] === "B")
        .map((m) => m![3]);
      if (numbers.every((s) => /^[1-9]\d{0,5}$/.test(s)))
        add({ kind: "loads", quantities: numbers.map(Number) });
    }
  }
  if (name === "health_metrics" || name === "health_summary") {
    for (const metric of ["步数", "静息心率"]) {
      const values: { date: string; value: number }[] = [];
      const single =
        text.startsWith("Apple Health「" + metric + "」") ||
        (metric === "步数" && text.startsWith("Apple Health「每日步数」"));
      for (const [, date, rest] of text.matchAll(/^- (\d{4}-\d\d-\d\d)：([^\n]{1,240})/gm)) {
        const match = rest
          .replace(/,/g, "")
          .match(
            new RegExp(
              (single ? "^" : metric + "\\s*") +
                "(\\d{1,7}(?:\\.\\d+)?)\\s*" +
                (metric === "步数" ? "(?:步|$|·)" : "bpm"),
            ),
          );
        if (match) values.push({ date, value: +match[1] });
      }
      if (values.length && values.length <= 14) {
        const nums = values.map((v) => v.value),
          min = Math.min(...nums),
          max = Math.max(...nums);
        const dates = (n: number) => values.filter((v) => v.value === n).map((v) => v.date);
        const extremes =
          single && raw.length <= 1600 && !text.endsWith("…")
            ? { values: nums, min, max, minDays: dates(min), maxDays: dates(max) }
            : undefined;
        add({
          kind: "series",
          extremes,
          summary:
            "归档可见" +
            metric +
            " " +
            values.map((v) => v.date + "=" + v.value).join(" ") +
            "，最低" +
            min +
            "，最高" +
            max +
            "，极差" +
            (max - min).toFixed(2),
        });
      }
    }
  }
  if (name === "weather_forecast") {
    const place = text.match(/^([\p{Script=Han}a-zA-Z ]{1,18}) · /u)?.[1];
    const days = [
      ...text.matchAll(
        /^- (\d{4}-\d\d-\d\d)：[^\n]{1,40} · ([\d.~°C-]+) · 降水 ([\d.]+mm) · 降水概率 (\d+%) · 最大风速 ([\d.]+ km\/h)/gm,
      ),
    ];
    if (place && atom(place) && days.length)
      add({
        kind: "series",
        summary:
          place +
          " 日期/温度/降水量/概率/最大风速 " +
          days
            .slice(0, 7)
            .map((d) => d.slice(1).join(" "))
            .join("；"),
      });
  }
  if (name === "finance_summary" || name === "alipay_summary") {
    const period = text.match(/^(\d{4})\s*(?:-|年)\s*(\d\d?)\s*(?:月支付宝账单汇总|收支汇总)/);
    const income = text.match(/^- (?:总)?收入：¥([\d,]{1,13}\.\d\d)（\d+ 笔）/m);
    const expense = text.match(/^- (?:总)?支出：¥([\d,]{1,13}\.\d\d)（(\d+) 笔）/m);
    if (period && income && expense && Number(period[2]) > 0 && Number(period[2]) <= 12) {
      const credit = cents(income[1].replaceAll(",", "")),
        debit = cents(expense[1].replaceAll(",", ""));
      if (
        [income[1], expense[1]].every((v) => /^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(v)) &&
        Number.isSafeInteger(credit) &&
        Number.isSafeInteger(debit)
      )
        add({
          kind: "series",
          month: {
            period: period[1] + "-" + period[2].padStart(2, "0"),
            spent: debit,
            count: Number(expense[2]),
          },
          summary:
            period[1] +
            "-" +
            period[2].padStart(2, "0") +
            " 收入" +
            yuan(credit) +
            "元 支出" +
            yuan(debit) +
            "元 净收支" +
            yuan(credit - debit) +
            "元（不等于月度预算，不能跨月合并）",
        });
    }
  }
  if (/^(alipay|finance)_transactions$/.test(name)) {
    const amounts = [
      ...text.matchAll(
        /^- (\d{4}-\d\d-\d\d)(?: [0-9:]+)? · (支出|收入) · ¥([\d,.]+) · ([^\n·]+) · ([^\n·]+)/gm,
      ),
    ];
    const items: ExpenseLine[] = [];
    if (name === "alipay_transactions" && raw.length <= 1600 && !text.endsWith("…")) {
      const lines = text.trim().split("\n");
      const count = Number(lines[0]?.match(/^找到 (\d+) 笔交易（/)?.[1]);
      if (lines[1] === "明细（最新在前）：" && count === lines.length - 2) {
        for (const line of lines.slice(2)) {
          const m = line.match(
            /^- (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) · 支出 · ¥(\d{1,9}\.\d\d) · ([^·\n]+?) · ([^·\n]+?) · ([^·\n]+?) · 交易成功$/,
          );
          if (!m || !m.slice(3).every(atom)) {
            items.length = 0;
            break;
          }
          items.push({ stamp: m[1], amount: cents(m[2]), fields: m.slice(3) });
        }
      }
    }
    if (amounts.length)
      add({
        items,
        kind: "series",
        summary:
          "可见交易 " +
          amounts
            .slice(0, 8)
            .map(([, date, flow, amount, party, item]) =>
              [date, flow, amount, ...[party.trim(), item.trim()].filter(atom)].join(" "),
            )
            .join("；"),
        // Per-item caps require one complete result, with no income or hidden pages.
        expenses:
          raw.length <= 1600 &&
          !text.endsWith("…") &&
          Number(text.match(/^共匹配 (\d+) 笔交易/)?.[1]) === amounts.length &&
          amounts.every((m) => m[2] === "支出" && /^\d{1,9}\.\d\d$/.test(m[3]))
            ? amounts.map((m) => cents(m[3]))
            : undefined,
      });
  }
  return results.slice(0, 10);
}

function quoteSheet(items: Line[], messages: string[], query: string): FactSheet {
  const subtotal = (arr: Line[]) => arr.reduce((s, x) => s + x.qty * x.price, 0);
  const original = subtotal(items);
  const base =
    "原始有效行 " +
    items.map((x) => x.label + " " + x.qty + "×" + yuan(x.price) + "=" + yuan(x.qty * x.price)).join("，") +
    "，合计" +
    yuan(original) +
    "元";
  // A requested subset is distinct from the grand total. Keep it as a
  // conditional subtotal, never enforce it after a revision or new scope.
  const initial = messages[0] ?? "";
  const selected = items.filter(x => initial.includes(x.label));
  if (selected.length && selected.length < items.length &&
      /多少钱|合计|小计|总价|总共/.test(initial) && !/全[部表]|所有|有效行|分别|剔除|去掉|除外|不要|不含|不算|取消|折扣|改为|打折|另加/.test(initial) &&
      !items.some(x => items.some(y => x !== y && y.label.includes(x.label))) &&
      !messages.slice(1).some(m => /全部|全表|增减|减去|减少|去掉|新增|改为|只买|取消|打折|加上|改成/.test(m))) {
    return { brief: "按最初点名项试算 " + selected.map(x => x.label + " " + x.qty + "×" + yuan(x.price)).join(" + ") +
      " = " + yuan(subtotal(selected)) + "元，仅为这些行的小计，不能当作实付。" };
  }
  const work = items.map((x) => ({ ...x }));
  let budget: number | undefined,
    rate = 10,
    changed = false;
  for (const [i, message] of messages.entries()) {
    if (i !== messages.length - 1 && /假设|如果|假如|要是|若/.test(message)) continue;
    for (const clause of message.split(/[，。；\n]/)) {
      const limit = clause.match(/(?:预算|上限)(?:为|调整为|改为|减到|是)?\s*(\d{1,8}(?:\.\d\d?)?)\s*元/);
      if (limit) budget = cents(limit[1]);
      if (
        /不(?:剔除|去掉|撤|打折)|恢复|仅[买选算]|只[买选算]|加[收回]|新增|另有|另加|运费|税率|满减|优惠券|单价调整|降价|提高|翻倍|一半|减半|分摊|追加|减免/.test(
          clause,
        )
      )
        return { brief: base };
      const names = work.filter((row) => clause.includes(row.label));
      const remove = /去掉|剔除|撤掉|取消|不要|移除|去除/.test(clause);
      const change = clause.match(
        /(减少|减去|减掉|增加|追加|改为|改成|减到|调整为|少订|多订)\s*([一二三四五六七八九十两]|\d{1,4})\s*(?:件|个|份|只|套|盏|箱|本|张|台|组|支)/,
      );
      if (remove || change) {
        if (names.length !== 1 || rate !== 10 || /单价|金额|上限/.test(clause)) return { brief: base };
        const row = names[0];
        if (remove) row.qty = 0;
        else if (change) {
          const n = units(change[2]);
          row.qty = /改|减到|调整/.test(change[1]) ? n : row.qty + (/增加|多订/.test(change[1]) ? n : -n);
        }
        if (row.qty < 0 || row.qty > 9999) return { brief: base };
        changed = true;
      } else if (/增减|减少|增加|少买|多买|少订|多订|调价|更改|只保留|仅保留|降至|下降|上涨/.test(clause))
        return { brief: base };
      const discount = clause.match(/打\s*([一二三四五六七八九1-9])折/);
      if (discount) {
        if (
          rate !== 10 ||
          (names.length && !(remove && /再打|后打|剩余/.test(clause))) ||
          /单独|仅|不打|免|服务费|部分/.test(clause) ||
          work.some((x) => /费$/.test(x.label))
        )
          return { brief: base };
        rate = units(discount[1]);
        changed = true;
      } else if (/折扣|打折|[折%]/.test(clause)) return { brief: base };
    }
  }
  if (!changed)
    return {
      brief: base,
      money: { due: original, ...(budget !== undefined ? { balance: budget - original } : {}) },
      expected:
        /全部|有效行|总额|总金额/.test(query) && !/只[算看]|仅|除了|剔|仅限|分别|单项/.test(query)
          ? original
          : undefined,
    };
  const updated = Math.round((subtotal(work) * rate) / 10);
  const lines = [
    base,
    "按用户最新条件试算（本轮推算，非来源原文，不能独立佐证） " + work.map((r) => r.label + " " + r.qty + "×" + yuan(r.price)).join("，"),
    "小计" + yuan(subtotal(work)) + (rate === 10 ? "" : " ×" + rate + "折") + "，应付" + yuan(updated) + "元",
    (updated <= original ? "节省" : "增加") + yuan(Math.abs(original - updated)) + "元",
  ];
  if (budget !== undefined)
    lines.push(
      "上限" +
        yuan(budget) +
        "元，" +
        (budget >= updated ? "剩余" : "超出") +
        yuan(Math.abs(budget - updated)) +
        "元",
    );
  return {
    brief: lines.join("；"),
    money: {
      due: updated,
      saving: original - updated,
      ...(budget !== undefined ? { balance: budget - updated } : {}),
    },
    expected: /应付|总价|总金额|总额|算式|重算|合计/.test(query) ? updated : undefined,
  };
}

function schedule(plan: Plan, turns: string[]): { brief: string; timing: TimingResult } {
  const { slots, minutes, fixed } = plan;
  let limit: number | undefined;
  const changes: string[] = [];
  for (const t of turns) {
    const current = t.match(/(?:限时|时限|时间上限|总时长)(?:为|改为|调为|调整为|降到)?\s*(\d{1,4})分钟/);
    if (current) {
      limit = +current[1];
      changes.length = 0;
      changes.push(String(limit));
    }
    const extra = t.match(/(?:批准|确定)(?:追加|增加)(\d{1,4})分钟/);
    if (extra && limit !== undefined) {
      limit += +extra[1];
      changes.push(String(+extra[1]));
    }
  }
  const base = "原时长 " + slots + "×" + minutes + "+固定" + fixed + "=" + (slots * minutes + fixed) + "分钟";
  const original = slots * minutes + fixed;
  if (limit === undefined) return { brief: base, timing: { original } };
  if (limit < fixed) return { brief: base + "；最新上限不足固定部分", timing: { original, limit, count: 0 } };
  const n = Math.min(slots, Math.floor((limit - fixed) / minutes)),
    used = fixed + minutes * n;
  return {
    timing: { original, limit, count: n, used, slack: limit - used },
    brief:
      base +
      "；用户限制" +
      changes.join("+") +
      "分钟，最新上限" +
      limit +
      "分钟，按原单节长度保留" +
      n +
      "节，实际" +
      used +
      "分钟，余" +
      (limit - used) +
      "分钟（最新条件下的排期测算，未实际执行。只报告现行限制，不臆测其他历史上限）",
  };
}

// Built once per request and discarded with the agent. Re-check the grant
// every time a read is projected. Never fold different files into one bill.
export function turnEvidence(
  history: readonly ChatMessage[],
  sid: string,
  input: string,
  live: (name: string) => boolean,
) {
  if (
    (!review.test(input) && !/(?:hugging\s*face|\bhf\b|模型社区|模型目录)/i.test(input)) ||
    reset.test(input.trim())
  )
    return;
  const catalog = catalogMetrics();
  const turns: string[] = [],
    facts: RecordOfRead[] = [];
  for (const m of history.slice(-24)) {
    if (m.sessionId !== sid || (m.context as Record<string, unknown> | undefined)?.localSlash) continue;
    if (m.role === "user") {
      if (reset.test(m.text.trim())) {
        turns.length = 0;
        facts.length = 0;
      }
      turns.push(m.text.slice(0, 1600));
    } else if (turns.length && m.role === "assistant") {
      for (const t of (m.tools ?? []).slice(-12))
        if (t.status === "done" && t.output && live(t.name)) {
          facts.push(...parseRead(t.name, t.output, turns.length));
          if (/首轮|之前|前两轮|同一|互证|不再查|已有记录|前一轮|已有证据|原来|交接|移交/.test(input)) {
            const summary = publicReceipt(t.name, t.output, m.text);
            if (summary)
              facts.push({
                turn: turns.length,
                source: t.name,
                name: t.name,
                datum: { kind: "series", summary },
              });
          }
        }
    }
  }
  turns.push(input.slice(0, 1600));
  function project(): FactSheet {
    const lines: string[] = [];
    // A generic request for a quote or an address must not revive unrelated private metrics.
    const active = facts
      .filter((f) => {
        if (!live(f.name)) return false;
        if (f.turn === turns.length) return true;
        if (f.name.startsWith("health_"))
          return /归档|健康|步数|心率|运动|睡眠|每日|极值|均值|最小|最大|最低|最高|峰值|最低值|分母|并列/.test(
            input,
          );
        if (/^(?:alipay|finance)_/.test(f.name))
          return (
            (f.turn >= turns.length - 2 &&
              /两轮.{0,14}互证/.test(input) &&
              facts.some((v) => v.turn === turns.length - 1 && v.name === f.name && live(v.name))) ||
            /交易|账|报销|月票|交通|支出|收入|结余|净额|支付|实付|月度|垫付|费用|商户|环比|余额|余款/.test(
              input,
            )
          );
        if (f.name === "read_file" && f.datum.kind === "series")
          return /账|元|预算|上限|费用|支出|余额|报销/.test(input);
        if (f.datum.kind === "loads") return /每车|拼车|装车|空位|车次/.test(input);
        if (f.datum.kind === "events") return /故障|恢复|告警|事件|值班|移交|时间线|通知/.test(input);
        if (f.datum.kind === "quote")
          return (
            /合计|总[额价计和]|金额|费用|预算|上限|应付|差额|余款|余量|账|重算|算式|报价|节省|采购/.test(
              input,
            ) || f.datum.items.some((x) => input.includes(x.label))
          );
        if (f.datum.kind === "room")
          return /地址|地点|场地|签到|位置|冲突|版本|互证|交接|房间|到场|验收|一致|通知|安排|变更/.test(input);
        return true;
      })
      .slice(-20);
    const rooms = new Set<string>();
    const sources = new Map<string, Set<string>>();
    const extremes: Extremes[] = [];
    const approvals: Decision[] = [];
    const approvalKeys = new Set<string>();
    let expected: number | undefined;
    let money: MonetaryResult | undefined, timing: TimingResult | undefined;
    for (const { datum: d, source, turn } of active) {
      let summary = "";
      if (d.kind === "quote") {
        const sheet = quoteSheet(d.items, turns.slice(turn - 1), input);
        summary = sheet.brief;
        if (active.filter((f) => f.datum.kind === "quote").length === 1) {
          expected = sheet.expected;
          if (expected !== undefined) money = sheet.money;
        }
      }
      if (d.kind === "events" && /故障|恢复|告警|事件|值班|移交|时间线|通知/.test(input))
        summary =
          "逐行去重：" + d.entries.join("；") + "。区分同项目恢复和具体编号的状态，不自动关联不同编号。";
      if (d.kind === "loads" && /装车|每车|拼车|车次|空位/.test(input)) {
        const total = d.quantities.reduce((a, b) => a + b, 0);
        const plans = turns.slice(turn - 1).flatMap((q, i) => {
          const cap = Number(q.match(/每车\s*(\d{1,5})\s*(?:箱|件|包)/)?.[1]);
          const split = /分别装车|不拼车|禁(?:止)?拼车/.test(q),
            mix = /允许拼车|可以拼车|合并装车/.test(q);
          if (!cap || split === mix) return [];
          const quantities = mix ? [total] : d.quantities;
          const runs = quantities.map((n) => Math.ceil(n / cap)),
            trips = runs.reduce((a, b) => a + b, 0);
          return [
            "第" +
              (turn + i) +
              "轮" +
              (mix ? "合装" : "分装") +
              " 每车" +
              cap +
              "，各需" +
              runs.join("+") +
              "，共" +
              trips +
              "车，空位" +
              quantities.map((n, i) => runs[i] * cap - n).join("+") +
              "，总空位" +
              (trips * cap - total),
          ];
        });
        if (plans.length)
          summary =
            "仅按数量、不考虑载重，表内各行" +
            d.quantities.join("+") +
            "=" +
            total +
            "。" +
            plans.slice(-2).join("；");
      }
      if (d.kind === "room") {
        rooms.add(d.room);
        summary = "地点（按措辞推断，须核对原文）" + d.status + " " + d.room;
        if (d.status === "确认") {
          const support = sources.get(d.room) ?? new Set<string>();
          support.add(source.replace(/^wechat_.+$/, "wechat"));
          sources.set(d.room, support);
        }
      }
      if (d.kind === "approval") {
        const key = JSON.stringify([source, d.approval.revision, d.approval.value]);
        if (approvalKeys.has(key)) continue;
        approvalKeys.add(key);
        approvals.push(d.approval);
        summary = "已签批 " + d.approval.revision + " " + d.approval.value;
      }
      if (d.kind === "series") {
        summary = d.summary;
        if (d.extremes) extremes.push(d.extremes);
        if (
          d.extremes &&
          d.extremes.maxDays.length === 1 &&
          /去掉最高一天|剔除最高一天|排除最高日/.test(input)
        ) {
          const vals = d.extremes.values.filter((n) => n !== d.extremes!.max);
          if (vals.length)
            summary +=
              "；剔除唯一最高日后，剩余" +
              vals.length +
              "个样本，最低" +
              Math.min(...vals) +
              "，最高" +
              Math.max(...vals) +
              "，极差" +
              (Math.max(...vals) - Math.min(...vals)).toFixed(2);
        }
        const cap = input.match(
          /(?:单次|每笔|单笔)(?:报销)?(?:限额|上限|封顶)?\s*(\d{1,8}(?:\.\d{1,2})?)\s*元?(?:封顶|为限|上限)/,
        );
        if (
          cap &&
          d.expenses &&
          turn === turns.length - 1 &&
          /报销/.test(input) &&
          active.filter((f) => /^(finance|alipay)_transactions$/.test(f.name)).length === 1 &&
          !/部分|剔除|去掉|不含|排除|仅|只报|比例|折扣|%/.test(input)
        ) {
          const max = cents(cap[1]),
            covered = d.expenses.map((n) => Math.min(n, max));
          const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
          summary +=
            "；若上述每笔均可报，逐笔封顶后 " +
            covered.map(yuan).join("+") +
            "=" +
            yuan(total(covered)) +
            "元，差额" +
            yuan(total(d.expenses) - total(covered)) +
            "元";
        }
      }
      if (d.kind === "schedule") {
        const plan = schedule(d.plan, turns.slice(turn - 1));
        summary = plan.brief;
        if (
          active.filter((f) => f.datum.kind === "schedule").length === 1 &&
          /时长|排期|分钟|时限|节数|完整小节/.test(input)
        )
          timing = plan.timing;
      }
      if (summary) lines.push("第" + turn + "轮 " + source + " " + summary);
    }
    // Only reconcile an adjacent, unambiguous monthly summary and a whole
    // cap document. Never interpret income or bank balances as a spending limit.
    let remainingBudget: number | undefined;
    if (
      /可用余额|预算(?:还剩|结余|余额|剩余|余量)|还可花/.test(input) &&
      !/账户|银行|钱包|跨月|累计|合并|去年|今年|本月|上月|下月|本周|其他|另一|仅凭|仅根据|只用文件|不算|不要|不计算|报销|(?:\d|[一二三四五六七八九十])[年月]|元/.test(
        input,
      )
    ) {
      const adjacent = active.filter((v) => v.turn >= turns.length - 1);
      const budgets = adjacent.filter((v) => v.datum.kind === "series" && v.datum.monthlyCap !== undefined);
      const statements = adjacent.filter((v) => /^(?:alipay|finance)_/.test(v.name));
      const cap = budgets[0]?.datum,
        bill = statements[0]?.datum;
      if (
        budgets.length === 1 &&
        statements.length === 1 &&
        Math.max(budgets[0].turn, statements[0].turn) === turns.length &&
        cap?.kind === "series" &&
        cap.monthlyCap !== undefined &&
        bill?.kind === "series" &&
        bill.month
      ) {
        remainingBudget = cap.monthlyCap - bill.month.spent;
        lines.push(
          "仅按" +
            bill.month.period +
            "已核实的支出计算预算余量，其他支出未核实。" +
            yuan(cap.monthlyCap) +
            "−" +
            yuan(bill.month.spent) +
            "=" +
            yuan(remainingBudget) +
            "元（" +
            (remainingBudget < 0 ? "已超支" : "可用预算") +
            "，非账户资金余额）",
        );
      }
    }
    const reimbursement = active.some((f) => f.name.startsWith("finance_"))
      ? undefined
      : monthlyExpenseScope(
          turns,
          active.flatMap((f) =>
            f.name === "alipay_summary" && f.datum.kind === "series" && f.datum.month ? [f.datum.month] : [],
          ),
          active.flatMap((f) =>
            f.name === "alipay_transactions" && f.datum.kind === "series" ? (f.datum.items ?? []) : [],
          ),
        );
    if (reimbursement) {
      const { period, eligible, covered, own, excluded } = reimbursement;
      lines.push(
        period +
          " 仅按用户限定词与明细字面匹配试算，分类与报销资格待确认。范围内实付" +
          yuan(eligible) +
          "元，按上限可报" +
          yuan(covered) +
          "元，范围内自付" +
          yuan(own) +
          "元。另有范围外支出" +
          yuan(excluded) +
          "元，不能并入范围内自付。",
      );
    }
    const agreement = sources.size === 1 && [...sources.values()][0].size > 1;
    if (agreement) lines.push("多处确认记录的地点一致，另列拟稿或旧址。");
    else if (rooms.size > 1) lines.push("不同地址，按项目和签批状态区分，索引或草案不能代替确认件。");
    if (approvals.length > 1) lines.push("存在多个签批记录，请逐一核实适用范围和撤销情况。");
    // Discard old facts whole. Never let a truncated prefix lose its provenance or unit.
    while (lines.length && lines.join("\n").length > 1400) lines.shift();
    return {
      brief: lines.join("\n"),
      remainingBudget,
      reimbursement,
      expected,
      money,
      timing,
      actual: approvals.length === 1 ? approvals[0] : undefined,
      rooms: [...rooms],
      agreement,
      extremes: extremes.length === 1 ? extremes[0] : undefined,
    };
  }
  function observe(name: string, text: string) {
    if (!live(name)) return;
    if (name === "hf_search_models") catalog.observe(text);
    else facts.push(...parseRead(name, text, turns.length));
  }
  function inspect(draft: string) {
    const { expected, actual, rooms, agreement, extremes, money, timing, remainingBudget, reimbursement } =
      project();
    const issues = valueConflicts(draft, {
      monthlyBalance: remainingBudget,
      reimbursement,
      money,
      timing,
      decision: /生效|有效值|签批|编号/.test(input) ? actual : undefined,
    });
    const mismatch = live("hf_search_models") ? catalog.inspect(draft) : undefined;
    if (mismatch) issues.push(mismatch);
    // A recomputation from one receipt cannot independently confirm that receipt.
    if ((money || timing) && draft.split(/[。！？\n]/).some(line =>
      !/不能|不得|并非|无法|不构成|不是|尚未|未给出|未提供|仅为|不能算|仅是|假设|如果/.test(line) &&
      /(?:已有记录|原始记录|原文|原表|源文件|回执|原文件).{0,15}(?:试算|测算)(?:结果|值).{0,16}(?:一致|相互核对|互证|印证)|(?:系统|本轮|本次)(?:的)?(?:试算|计算|测算).{0,12}(?:独立佐证|相互印证|互证)/.test(line)
    )) issues.push("将试算标为按本轮条件推导，仅核对算式。除非有独立来源明确列出该结果，不声称原表已有试算或构成互证");
    const answer = draft.replace(/[*_]/g, "").replace(/(\d),(?=\d{3}\b)/g, "$1");
    if (
      remainingBudget !== undefined &&
      (!hasEvidenceValue(answer, yuan(Math.abs(remainingBudget))) ||
        (remainingBudget < 0 && !/超(?:出|支|额)|缺口|赤字|不足|负|[-−]\s*\d/.test(answer)))
    )
      issues.push("区分预算余量和账户资金，按相邻回执中的月上限减该月已核实的支出，标出来源及范围");
    if (reimbursement && !hasEvidenceValue(answer, yuan(reimbursement.own)))
      issues.push("按指定月份和报销范围单列范围内实付、可报与自付。范围外款项另列，字面匹配不能证明报销资格");
    if (timing || money || /金额|差额|预算|单价|时长|时限|分钟|报价|排期/.test(input)) {
      const cmp =
        /(?<![\d.+-])(\d{1,10}(?:\.\d{1,2})?)\s*(元|分钟)\s*[，,]?\s*(仍|约|只|明显|已)?\s*(?:比\s*(\d{1,10}(?:\.\d{1,2})?)\s*\2\s*(多|少)|(?:高于|超过|超出|低于|不足|小于|大于)\s*(?:预算|上限)?\s*(\d{1,10}(?:\.\d{1,2})?)\s*\2)/g;
      for (const m of answer.matchAll(cmp)) {
        const delta = Number(m[1]) - Number(m[4] ?? m[6]);
        if (delta === 0 || /高于|超过|超出|大于|多/.test(m[0]) !== delta > 0) {
          issues.push("同一单位的两数大小与所写的增减方向矛盾，请核对比较结论");
          break;
        }
      }
    }
    if (
      expected !== undefined &&
      ![...answer.matchAll(/(?<![\d.])(\d{1,15}(?:\.\d{1,2})?)0*(?![\d.])/g)].some(
        (m) => cents(m[1]) === expected,
      )
    )
      issues.push("按原始数量和单价逐行复算，核实撤销项、固定费用和变更范围");
    if (
      actual &&
      /生效值|有效值|当前编号|签批编号/.test(input) &&
      (!hasEvidenceValue(answer, actual.value) ||
        (/编号/.test(input) && !hasEvidenceValue(answer, actual.revision)))
    )
      issues.push("复核有效签批值和编号，转述时间不改变生效状态");
    if (
      !agreement &&
      rooms &&
      rooms.length > 1 &&
      /(?:地点|位置|地址|房间|两者|两处)(?:均|完全|相互|都|是|可以|可){0,2}(?:相同|相符|一致|互证|无冲突)/.test(
        answer,
      )
    )
      issues.push("有不同地点记录，按项目、来源和确认状态逐一核实");
    const low = /最小|最低/.test(input),
      high = /最大|最高/.test(input);
    if (extremes && low !== high && /并列|同为|均为/.test(answer)) {
      const dates = low ? extremes.minDays : extremes.maxDays;
      const peak = low ? extremes.min : extremes.max;
      for (const line of answer.split(/[。！？\n]/)) {
        if (!/并列|同为|均为/.test(line) || !line.includes(String(peak))) continue;
        const claims = [...line.matchAll(/(?:\d{4}-)?(\d{1,2})[-月](\d{1,2})(?:日)?/g)].map(
          ([, m, d]) => m.padStart(2, "0") + "-" + d.padStart(2, "0"),
        );
        if (claims.length > 1 && claims.some((d) => !dates.some((date) => date.endsWith(d)))) {
          issues.push("逐日核对归档极值，区分并列、不同数值和缺失记录");
          break;
        }
      }
    }
    return issues;
  }
  return { project, observe, inspect };
}
