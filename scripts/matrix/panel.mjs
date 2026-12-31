import { tasks } from "./tasks.mjs";
import { requestsFreshRead } from "../../server/conversation-state.ts";
// Select using the requests, never scores. Include the entire free panel,
// all explicit follow-up reads, keyword families and adjacent controls.
export const panel = tasks
  .filter(
    (t) =>
      t.layer === "free" ||
      t.turns.slice(1).some((r) => requestsFreshRead(r.q)) ||
      t.turns.some((r) =>
        /beancount|复式账本|复式记账|微信支付|微信账单|12306|高铁|铁路|二等座|一等座|动车|车次|余票|ics|日历|搜日程|节假日/i.test(
          r.q,
        ),
      ) ||
      ["personal_finance", "rail12306", "calendar"].includes(t.subject),
  )
  .map((t) => t.id);
