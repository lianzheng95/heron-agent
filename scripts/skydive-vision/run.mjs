import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { cases, checkpoints, timeline } from "./cases.mjs";
import { render } from "./screens.mjs";
import { flashRequest as previousRequest } from "../skydive-cycle/baseline.ts";
import { flashRequest, requestFlash, parseActivity, validActivity } from "../../server/skydive-flash.ts";

const fine = process.argv.includes("--additional-original");
const paid = process.argv.includes("--paid-1.00");
const dir = "test/reports/v1.2.0/skydive-vision-20261230/";
import { createHash } from "node:crypto";
import { replay } from "./replay.mjs";
const hash = (s) => createHash("sha256").update(s).digest("hex");
const images = await render(cases);
assert.equal(images.size, 192);
const frozen =
  JSON.stringify(
    {
      cases,
      checkpoints,
      timeline: cases.map((c) =>
        hash(JSON.stringify(Array.from({ length: 21 }, (_, i) => timeline(c, i + 1)))),
      ),
      probes: [...images].map(([id, image]) => [id, hash(image)]),
      prompts: [previousRequest, flashRequest].map(
        (fn) => fn({ pass: "vision", image: images.values().next().value }).messages[0],
      ),
    },
    null,
    2,
  ) + "\n";
if (!fs.existsSync(dir + "plan.json") && !paid) fs.writeFileSync(dir + "plan.json", frozen, { flag: "wx" });
assert.ok(
  fs.readFileSync(dir + "plan.json", "utf8").replaceAll("\r\n", "\n") === frozen,
  "scenario plan changed",
);
for (const image of images.values())
  for (const fn of [previousRequest, flashRequest]) fn({ pass: "vision", image });
for (const c of cases)
  for (const arm of ["old", "new"]) {
    const result = replay(c, arm);
    for (const w of result.weeks) flashRequest({ pass: "summary", events: w.events });
    console.log(c.id, arm, result.frames, result.opportunities.filter((o) => o.hits === 0).length, "unsampled");
  }
if (!paid) {
  fs.writeFileSync("test/.private/sky-vision-probe.png", Buffer.from(images.get("H1-r2-v2"), "base64"));
  process.exit(0);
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
const key = registered();
const meter = new DatabaseSync("test/.private/skydive-vision-20261230-100.sqlite");
meter.exec("CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, amount INTEGER NOT NULL, result TEXT)");
if (fine)
  assert.equal(
    meter.prepare("SELECT count(*) n FROM requests WHERE result IS NOT NULL AND id NOT LIKE '%-fine'").get().n,
    528,
  );
const limit = fine ? 792 : 528;
const reserve = meter.prepare(
  "INSERT OR IGNORE INTO requests(id,amount) SELECT ?,1600000 WHERE (SELECT coalesce(sum(amount),0) FROM requests)<=98400000 AND (SELECT count(*) FROM requests)<?",
);
const previous = meter.prepare("SELECT result FROM requests WHERE id=?");
const record = meter.prepare("UPDATE requests SET amount=?,result=? WHERE id=?");
const amount = () => meter.prepare("SELECT sum(amount) total FROM requests").get().total / 1e8;
function clean(value, pass) {
  if (pass === "vision") return parseActivity(value);
  if (
    !validActivity(value?.focus) ||
    (value?.habit !== undefined && !validActivity(value.habit)) ||
    !Array.isArray(value?.sequence) ||
    value.sequence.length > 4 ||
    !value.sequence.every(validActivity)
  )
    throw Error("malformed");
  return { focus: value.focus, habit: value.habit, sequence: value.sequence };
}
async function infer(id, input, legacy = false) {
  const payload = legacy ? previousRequest(input) : flashRequest(input, fine ? "original" : "low");
  const row = previous.get(id);
  if (row) return JSON.parse(row.result || "null")?.prediction ?? null;
  if (!reserve.run(id, limit).changes) throw Error("batch budget closed");
  let response;
  try {
    response = await requestFlash(payload, key, new AbortController().signal);
  } catch (e) {
    const status = /^DeepSeek HTTP (\d+)$/.exec(e.message)?.[1];
    console.error("Stopped at", id, status || e.cause?.code || e.name);
    throw Error("request stopped; reservation retained");
  }
  let prediction = null;
  try {
    prediction = clean(response.value, input.pass);
  } catch {}
  const item = { id, ms: response.elapsedMs, ...response.usage, prediction };
  record.run(response.usage.peak, JSON.stringify(item), id);
  return prediction;
}
async function paired(arms) {
  const results = await Promise.allSettled(arms);
  for (const r of results) if (r.status === "rejected") throw r.reason;
}
try {
  for (const c of cases) {
    for (let trial = 1; trial <= 3; trial++) {
      const base = c.id + "-r" + trial + "-";
      if (fine) {
        const labels = [];
        for (let i = 0; i < 8; i += 2) {
          await paired(
            [i, i + 1].map(async (j) => {
              const id = base + "v" + j;
              labels[j] = (await infer(id + "-fine", { pass: "vision", image: images.get(id) })) ?? "unknown";
            }),
          );
        }
        const { weeks } = replay(c, "new", labels);
        for (const w of weeks) await infer(base + "d" + w.day + "-fine", { pass: "summary", events: w.events });
        console.log(c.id, trial, "original, peak CNY including reservations", amount());
        continue;
      }
      const labels = { old: [], new: [] };
      for (let i = 0; i < 8; i++) {
        const id = base + "v" + i;
        const arms = (i + trial + c.index) % 2 ? ["old", "new"] : ["new", "old"];
        await paired(
          arms.map(async (arm) => {
            labels[arm][i] =
              (await infer(id + "-" + arm, { pass: "vision", image: images.get(id) }, arm === "old")) ??
              "unknown";
          }),
        );
      }
      const weeks = Object.fromEntries(["old", "new"].map((a) => [a, replay(c, a, labels[a]).weeks]));
      for (const [j, n] of checkpoints.entries()) {
        await paired(
          ((trial + c.index + j) % 2 ? ["new", "old"] : ["old", "new"]).map((arm) =>
            infer(base + "d" + n + "-" + arm, { pass: "summary", events: weeks[arm][j].events }),
          ),
        );
      }
      console.log(c.id, trial, "peak CNY including reservations", amount());
    }
  }
} finally {
  const rows = meter
    .prepare("SELECT id,result FROM requests ORDER BY rowid")
    .all()
    .map((r) => JSON.parse(r.result || "null") ?? { id: r.id, prediction: null, missing: true });
  for (const group of ["D", "H"])
    fs.writeFileSync(
      dir + group + ".json",
      JSON.stringify(
        rows.filter((r) => r.id.startsWith(group)),
        null,
        2,
      ) + "\n",
    );
  console.log("Requests", rows.length, "peak", amount(), "missing", rows.filter((r) => !r.prediction).length);
  meter.close();
}
