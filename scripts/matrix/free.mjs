import { cases, prompt, targets } from "../external-cases.mjs";
export const free = Object.keys(cases).map((k) => ({
  id: "f-" + k,
  layer: "free",
  subject: "free",
  level: "长程",
  kind: "业务",
  turns: cases[k].map((_, i) => ({ q: prompt(k, i), need: targets(k, i), freeze: !targets(k, i).length })),
}));
