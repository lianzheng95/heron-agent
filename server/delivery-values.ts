// Validate only explicit final claims. Earlier prices, examples, questions
// and intermediate arithmetic are not assertions of the current balance.
export type MonetaryResult = { due: number; saving?: number; balance?: number };
export type TimingResult = { original: number; limit?: number; count?: number; used?: number; slack?: number };
export type DeliveryValues = {
  money?: MonetaryResult;
  timing?: TimingResult;
  monthlyBalance?: number;
  reimbursement?: { covered: number; own: number };
  decision?: { revision: string; value: string };
};

const nonFinal =
  /(?:原价|原来|原先|原方案|调整前|此前|上次|之前|旧版|旧方案|旧上限|草案|未获批|待审批|建议|如果|假设|假如|若|可能|暂定|例如|比如|不要|不应|并非|尚未|不是|未确认|错误|撤销|取消|无效|不采用|作废|被替代|口头要求|不代表)/;
const numberField =
  /^(?:为|是|共|约为|计|合计|等于|调整为|调为|应为|改为|为准)?\s*[:=]?\s*[¥￥]?\s*([+-]?\d{1,15}(?:\.\d{1,2})?)\s*(元|人民币|CNY|分钟|分|小节|节|段|场)?\s*(?=$|[。;，,、)）|！!])/i;
const moneyLabels =
  /(?:最终|实际|本次|最新|变更后|调整后|折后|新)?(?:应付(?:金额|总额)?|应支付|实付(?:金额)?|含税总额|总价|总金额|订单总额|总额)|(?:预算)?(?:节省(?:额|金额)?|节约|省下|余款|结余|剩余|余额|超支|超出(?:预算)?|超预算|缺口|不足)/g;
const timeLabels =
  /(?:原计划(?:时长|耗时|总时长)?|原总时长|原时长|最新时限|当前时限|时间上限|最新上限|最终时限|限时|最多(?:可)?(?:安排|保留|容纳|排入)?|保留|实际(?:安排|时长|用时|耗时|排期)|余量|剩余|余下|空余)/g;

// Normalize only unambiguous unit spellings. In particular, never treat a
// minute, a bare score and a time of day as interchangeable.
function canonicalValue(s: string) {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/(\d)\s*m\s*\/\s*s\b/gi, "$1米每秒")
    .replace(/(\d)\s*px\b/gi, "$1像素")
    .replace(/[¥￥]\s*(\d+(?:\.\d+)?)(?![\d.])(?:\s*元)?/g, "$1元")
    .replace(/(?<![\d:])([01]?\d|2[0-3]):00(?![\d:])/g, (_, hour: string) => Number(hour) + "点")
    .replace(
      /(?<![零一二三四五六七八九十百千万\d])([一二三四五六七八九])\s*(?=轮|场|集|楼|次|箱|人|条)/g,
      (_, n: string) => String("零一二三四五六七八九".indexOf(n)),
    );
}
// Compare whole quantities and identifiers, including the unit.
export function hasEvidenceValue(text: string, value: string) {
  const normalize = canonicalValue;
  const target = normalize(value).trim(),
    body = normalize(text);
  if (!target) return false;
  if (/^\d+(?:\.\d+)?$/.test(target)) {
    return [...body.matchAll(/(?<![\d.])\d+(?:\.\d+)?(?![\d.])/g)].some((m) => Number(m[0]) === Number(target));
  }
  const token = target
    .replace(/[.*+?^{}$()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s*")
    .replace(/(\d)(?=[\p{Script=Han}%])/gu, "$1\\s*")
    .replace(/([年月日时分])(?=\d)/g, "$1\\s*");
  const before = /^[\da-z]/i.test(target) ? "(?<![a-z0-9.])" : "";
  const after = /[\da-z]$/i.test(target) ? "(?![a-z0-9]|\\.\\d)" : "";
  return new RegExp(before + token + after, "iu").test(body);
}

function* numbers(clause: string, labels: RegExp) {
  for (const m of clause.matchAll(labels)) {
    const prefix = clause.slice(0, m.index);
    if (/原$|旧$|未$|不$|每(?:人|日|场|月|件)$/.test(prefix)) continue;
    const after = clause.slice(m.index! + m[0].length);
    const field = after.match(numberField);
    if (field) yield { label: m[0], numeric: field[1], unit: field[2] ?? "" };
  }
}
function cents(value: string) {
  const [whole, fraction = ""] = value.replace(/^[+-]/, "").split(".");
  return (value.startsWith("-") ? -1 : 1) * (Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
}
export function valueConflicts(
  draft: string,
  { money, timing, decision, monthlyBalance, reimbursement }: DeliveryValues,
): string[] {
  if (!money && !timing && !decision && monthlyBalance === undefined && !reimbursement) return [];
  const issues = new Set<string>();
  const text = draft
    .slice(0, 16000)
    .normalize("NFKC")
    .replace(/[*_\x60]/g, "")
    .replace(/(\d),(?=\d{3}\b)/g, "$1");
  for (const part of text.split(/[。;\n!?！？]/)) {
    if (/假如|如果|假设|倘若|若|举例|例如/.test(part)) continue;
    for (const clause of part.split(/[,，]/)) {
      if (!clause || nonFinal.test(clause)) continue;
      if (monthlyBalance !== undefined && !/账户|银行卡|钱包|可用资金/.test(clause)) {
        for (const { label, numeric, unit } of numbers(
          clause,
          /预算余额|预算余量|可用预算|预算尚余|可用余额|预算超支|超出预算/g,
        )) {
          if (!/^(?:元|人民币|CNY)?$/i.test(unit)) continue;
          const delta = cents(numeric);
          if ((label.includes("超") ? -delta : delta) !== monthlyBalance)
            issues.add("按已核实月支出复核最终预算余量及超支方向");
        }
      }
      if (
        reimbursement &&
        !/全部|所有|总自付|含其他|含范围外|范围外|另计|另付|其他支出|合计自付/.test(clause)
      ) {
        for (const { label, numeric, unit } of numbers(
          clause,
          /自付(?:金额|额)?|自费(?:金额|额)?|自担|可报(?:销)?(?:金额|额)?/g,
        )) {
          if (!/^(?:元|人民币|CNY)?$/i.test(unit)) continue;
          const expected = label.startsWith("可报") ? reimbursement.covered : reimbursement.own;
          if (cents(numeric) !== expected) issues.add("核对报销范围内的可报金额和自付差额，单列范围外款项");
        }
      }
      if (money)
        for (const { label, numeric, unit } of numbers(clause, moneyLabels)) {
          if (!/^(?:元|人民币|CNY)?$/i.test(unit)) continue;
          const n = cents(numeric);
          if (/节省|节约|省下/.test(label)) {
            if (money.saving !== undefined && n !== money.saving)
              issues.add("按原方案与新方案的总额之差核对节省额");
          } else if (/余款|结余|剩余|余额|超支|超出|超预算|缺口|不足/.test(label)) {
            if (money.balance === undefined || (!unit && timing)) continue;
            const deficit = /超|缺口|不足/.test(label);
            if ((deficit ? -n : n) !== money.balance || (deficit && n < 0))
              issues.add("按预算减应付金额复核余额，区分结余和超支");
          } else if (n !== money.due) issues.add("最终应付额与有效明细复算结果不符，勿沿用旧总额");
        }
      if (timing)
        for (const { label, numeric, unit } of numbers(clause, timeLabels)) {
          const n = Number(numeric);
          if (/节|场|段/.test(unit)) {
            if (/最多|保留/.test(label) && timing.count !== undefined && n !== timing.count)
              issues.add("按最新时限扣除固定环节，复核最多可排的完整节数");
          } else if (/^(?:分|分钟)$/.test(unit)) {
            const expected = label.startsWith("原")
              ? timing.original
              : /时限|上限|限时/.test(label)
                ? timing.limit
                : label.startsWith("实际")
                  ? timing.used
                  : /余/.test(label)
                    ? timing.slack
                    : undefined;
            if (expected !== undefined && n !== expected)
              issues.add("复核原时长、最新上限、实际排期与剩余分钟数");
          }
        }
      if (decision) {
        const revision = clause.match(
          /(?:当前|生效|有效|现行|签批|执行)(?:版本|编号|批次号)(?:为|是)?\s*[:=]?\s*([A-Z]{1,4}[\d.]{1,9})(?![\d.A-Z])/i,
        );
        if (revision && revision[1].toUpperCase() !== decision.revision)
          issues.add("当前执行编号与签批记录不符");
        const active = clause.match(
          /(?:当前生效值|现行值|最终生效值|有效值|执行值|现行方案|正式采用|当前执行)(?:为|是)?\s*[:=]?\s*(.{1,40})$/,
        )?.[1];
        if (
          active &&
          // Quoted policy names, column headers, reference-only clauses
          // and the identifier alone do not assert an alternative value.
          !/^\s*(?:[”」』)|]|"(?![^"]+")|[（(](?:来源|依据|[a-z0-9_.-]+\.\w+)|(?:和|与|及)编号(?:\s*$|[(:（])|编号\s*$|的(?:条件|依据|唯一)|(?:要靠|必须来自|须以)|以.{1,24}为准|恰好一致|操作\s*$|时\s*$)/i.test(
            active,
          ) &&
          active
            .trim()
            .replace(/^编号\s*/, "")
            .toUpperCase() !== decision.revision &&
          !hasEvidenceValue(active, decision.value) &&
          !/[待缺不未]|需核实|^\s*(?:为准|参见原文|以签批为准)\s*$/.test(active)
        )
          issues.add("所列生效值与唯一有效签批不符，重新核对版本");
      }
    }
  }
  return [...issues];
}
