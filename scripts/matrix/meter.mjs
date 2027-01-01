// Shared capped ledger, no credentials in traces. Each process owns one
// model stage. A campaign uses the same account-wide admission queue.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { SpendLedger, ledgerFile, requirePaidBatch } from "../../server/test-spend.ts";
import { testAdmission } from "../../server/model-admission.ts";
import { getModels, resolveModel } from "../../server/pi.ts";
import { normalizeContext } from "@earendil-works/pi-ai";

export const expanded = process.argv.includes("--expanded");
export const campaign = expanded ? "matrix-plus-1230" : "matrix-1230";
// One envelope for the 830-task run, grading and all retests.
// The approved extension covers the outstanding plugin retest and its
// first reviews. The existing ledger is mandatory and keeps all prior holds.
export const cap = expanded ? 165 : 80;
export const root = path.resolve("test/.private", campaign);
export const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
export const write = (file, x) => fs.writeFileSync(file, JSON.stringify(x, null, 2) + "\n");
export function session(stage) {
  assert(cap>0, "Batch is not authorized");
  if(expanded)assert(fs.existsSync(ledgerFile(campaign)), "本批只允许使用已经授权的共用账本，不能自动重建额度");
  assert(process.argv.includes("--live"), "Paid requests require --live");
  fs.mkdirSync(root, { recursive: true });
  Object.assign(process.env, {
    TZ: "Asia/Shanghai",
    PI_PROVIDER: "deepseek",
    PI_MODEL: "deepseek-flash",
    HERON_TEST_CNY_LEDGER: campaign,
    HERON_TEST_CNY_STAGE: stage,
    HERON_TEST_OUTPUT_LIMIT: "32768",
    HERON_TEST_MODEL_QUEUE: "1",
  });
  process.env.DEEPSEEK_API_KEY = registered();
  assert(process.env.DEEPSEEK_API_KEY);
  if (!fs.existsSync(ledgerFile(campaign))) new SpendLedger(ledgerFile(campaign), cap).close();
  const ledger = requirePaidBatch();
  assert.equal(ledger.cap, cap*1e8);
  const models = getModels(),
    model = resolveModel(models, "deepseek", "deepseek-flash");
  const queue = testAdmission(model.provider);
  async function ask(context, maxTokens) {
    const lease = await queue.acquire();
    try {
      const response = await models
        .streamSimple(model, normalizeContext(context), {
          apiKey: process.env.DEEPSEEK_API_KEY,
          signal: AbortSignal.any([lease.signal, AbortSignal.timeout(90000)]),
          maxTokens,
        })
        .result();
      if (["aborted", "error"].includes(response.stopReason)) throw Error(response.stopReason + " in " + stage);
      return {
        text: response.content
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join(""),
        ...measure(response.usage),
      };
    } finally {
      lease.release();
    }
  }
  return { ledger, ask };
}
export function measure(u) {
  const input = u.input + u.cacheRead + u.cacheWrite;
  assert.equal(input + u.output, u.totalTokens);
  return { input, hit: u.cacheRead, miss: input - u.cacheRead, output: u.output };
}
function registered() {
  const root = path.resolve("workspace");
  const user = JSON.parse(fs.readFileSync(path.join(root, ".heron", "active-profile.json"), "utf8")).username;
  if (!/^[\p{L}\p{N}_-]+$/u.test(user)) throw Error("profile");
  const folder = path.join(root, user, ".heron");
  const db = new DatabaseSync(path.join(folder, "alwayson.db"), { readOnly: true });
  const get = (k) => db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value;
  const id = get("activeConnectionId");
  const matches = JSON.parse(get("apiConnections") || "[]").filter(
    (c) => c.id === id && c.model === "deepseek-flash" && c.provider === "deepseek",
  );
  db.close();
  const config = JSON.parse(fs.readFileSync(path.join(folder, "config.json"), "utf8"));
  const key = config.connectionKeys?.[id]?.trim();
  if (matches.length !== 1 || !key) throw Error("active registered Flash connection required");
  return key;
}

// Recovery probe for interrupted campaigns. No chat call or balance amounts.
if (import.meta.filename === process.argv[1] && process.argv.includes("--availability")) {
  const db = new DatabaseSync(ledgerFile(campaign), {readOnly:true,timeout:4000});
  const {cap:limit} = db.prepare("SELECT cap FROM budget").get();
  const {committed,measured} = db.prepare("SELECT sum(cost) AS committed, sum(CASE WHEN state='billed' THEN cost ELSE 0 END) AS measured FROM calls").get();
  db.close();
  assert.equal(limit,cap*1e8);
  console.log({campaign,measured:measured/1e8,committed:committed/1e8,limit:cap});
  const res = await fetch("https://api.deepseek.com/user/balance",{
    headers:{Authorization:"Bearer "+registered()},redirect:"error",signal:AbortSignal.timeout(15000)
  });
  assert(res.ok,"balance unavailable HTTP "+res.status);
  const {is_available}=await res.json();
  assert.equal(typeof is_available,"boolean");
  console.log({available:is_available});
  if(!is_available)process.exitCode=2;
}
