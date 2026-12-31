// Real model only. Each attempt gets a fresh Store, workspace and runtime.
// No service on the historical acceptance port and no resident schedulers.
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import express from "express";
import { once } from "node:events";
import { registerChatTaskRoutes } from "../../server/routes/chat-tasks.ts";
import { Runtime } from "../../server/runtime.ts";
import { Store } from "../../server/store.ts";
import { HARNESS, withHarnessTrace } from "../../server/harness.ts";
import { redactSecrets } from "../../server/redact.ts";
import { requirePaidBatch,cnyPolicy } from "../../server/test-spend.ts";

const ledger=requirePaidBatch();
const root = path.resolve(import.meta.dirname, "../..");
const read = file => fs.readFileSync(path.join(root, file));
const hash = value => createHash("sha256").update(value).digest("hex");
const version = JSON.parse(read("package.json")).version;
const provider = "deepseek", model = "deepseek-flash";
const round = new Date().toISOString().replace(/[-:.]/g, "") + "-" + randomUUID().slice(0, 6);
const local = path.join(root, "test/.private/rounds", round);
const report = path.join(root, "test/reports/v" + version, round);
const holdout=process.argv.includes("--holdout");
const suite=holdout?"test/functional/holdout-20261217.json":"test/functional/workspace-v1.json";
if(holdout && hash(read(suite))!=="54305e24df2816d7d75a39048bcdbd952d06fba1fa8964bc54d6d140cac299b5")throw Error("holdout changed");
const transport = "POST /api/chat + SSE";

const spec = JSON.parse(read(suite));
const cases = spec.flatMap(row => [false, true].map(complex => ({
  id: row.id + (complex ? "-W-C1" : "-W-S1"), topic: row.topic, complex,
  files: { "记录.md": row.input, ...(complex ? { "更新.md": row.update } : {}) },
  prompt: "仅在当前工作区内操作，使用文件工具读取记录.md" +
    (complex ? "和更新.md。冲突时以更新为准。" : "。") + row.request +
    "把结果写进结果.md。" + (complex ? "另写变更.md，注明两个来源的文件名、原值、新值和变动原因。" : "") +
    "在回复中列出交付文件。不要联网、联系他人或创建后台任务。",
  expected: complex ? row.revised : row.expect,
  outputs: complex ? ["结果.md", "变更.md"] : ["结果.md"]
})));
if (!cases.length || new Set(cases.map(c => c.id)).size !== cases.length ||
    cases.some(c => !/^S\d+-W-[CS]\d+$/.test(c.id) || !c.expected?.length)) throw Error("样本 ID 或校验字段异常");
fs.mkdirSync(local, { recursive: true });
fs.mkdirSync(report, { recursive: true });
const write = (file, obj) => fs.writeFileSync(path.join(report, file),
  typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) + "\n", {flag: "wx"});
const rubric = holdout?"test/functional/holdout-20261217.md":"test/functional/README.md";
if(holdout&&hash(read(rubric))!=="47caa4e496d4ea5afcd091e48fba3a6dd25ad037c4f10a50641268213fb90706")throw Error("rubric changed");
const sources = [...(holdout?["test/functional/README.md"]:[]),"package.json", "package-lock.json", suite, rubric, "test/lib/functional-cycle.mjs",
  ...fs.readdirSync(path.join(root,"test/engineering")).filter(f=>f.endsWith(".ts")).map(f=>"test/engineering/"+f),
  "test/JUDGE.md", ...fs.readdirSync(path.join(root, "server"), { recursive: true })
    .filter(f => f.endsWith(".ts")).map(f => "server/" + f.replaceAll("\\", "/"))].sort();
const hashes = {};
for (const source of sources) {
  const target = path.join(local, "snapshot", source);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const bytes = read(source);
  fs.writeFileSync(target, bytes);
  hashes[source] = hash(bytes);
}
fs.writeFileSync(path.join(local, "source-hashes.json"), JSON.stringify(hashes, null, 2));
const snapshot = hash(JSON.stringify(hashes));
write("manifest.json", { round, version, provider, model, harness: HARNESS,
  budget:{...cnyPolicy,cap:ledger.cap,ledger:process.env.HERON_TEST_CNY_LEDGER,stage:process.env.HERON_TEST_CNY_STAGE??"main"},
  baseCommit: execFileSync("git", ["rev-parse","HEAD"], {cwd:root, encoding:"utf8"}).trim(),
  transport, snapshot, harnessSha256: hashes["server/harness.ts"], lockSha256: hashes["package-lock.json"],
  node: process.version, suite, suiteSha256: hashes[suite], rubric, rubricSha256: hashes[rubric], started: new Date().toISOString(),
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, cases });
console.log("Round", round, "v" + version, model, cases.length);
const results = [];
async function attempt(sample) {
  const dir = path.join(local, sample.id);
  const workspaceDir = path.join(dir, "workspace");
  fs.mkdirSync(workspaceDir, { recursive: true });
  for (const [file, text] of Object.entries(sample.files))
    fs.writeFileSync(path.join(workspaceDir, file), text);
  const trace = path.join(dir, "trace.jsonl");
  const start = Date.now();
  let n = 0, requests = 0, calls = 0, input = 0, output = 0;
  let error, done = false, answer = "";
  const clean = text => redactSecrets(text, [process.env.DEEPSEEK_API_KEY]);
  function record(channel, event) {
    if (event.type === "thinking" || event.type === "thinking_delta" || event.assistantMessageEvent?.type === "thinking_delta") return;
    const line = JSON.stringify({ n: ++n, at: new Date().toISOString(), channel, event }, (k,v) => {
      if (/^(thinking|reasoning|thinkingSignature|signature|authorization|apiKey|password|secret|token|cookie)$/i.test(k) ||
          v?.type === "thinking") return undefined;
      return typeof v === "string" ? clean(v) : v;
    });
    fs.appendFileSync(trace, line + "\n");
  }
  const store = new Store(path.join(dir, "store"));
  let runtime, server;
  try {
    store.upsertApiConnection({name: "功能验收", provider, model, makeActive: true});
    store.updateSettings({provider, model, backgroundProvider: provider, backgroundModel: model, demoMode:false});
    runtime = new Runtime(store, { autoBackup:false });
    record("runner", {type:"start", id:sample.id, snapshot, model, prompt:sample.prompt});
    const app = express();
    const nonce = randomUUID();
    app.use(express.json());
    app.use((req,res,next)=>{
      if (req.method !== "POST" || req.path !== "/api/chat" || req.get("x-round") !== nonce)
        return res.sendStatus(403);
      withHarnessTrace(observe, next);
    });
    registerChatTaskRoutes(app, {store,runtime,publicSettings:()=>({}),
      fail:(res,status,code,message)=>res.status(status).json({code,message})});
    function observe(e) {
      record("harness", e);
      if (e.type === "model_request") {
        if (e.provider !== provider || e.model !== model) throw Error("验收模型偏移");
        requests++;
      }
      if (e.type === "tool_execution_start") calls++;
      if (e.type === "message_end") {
        input += e.message.usage?.input ?? 0;
        output += e.message.usage?.output ?? 0;
      }
    }
    server=app.listen(0,"127.0.0.1");
    await once(server,"listening");
    const response=await fetch("http://127.0.0.1:"+server.address().port+"/api/chat", {
      method:"POST", headers:{"content-type":"application/json","x-round":nonce},
      body:JSON.stringify({message:sample.prompt,workspaceDir})
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream"))
      throw Error("chat HTTP "+response.status);
    function consume(line) {
      if (!line.startsWith("data: ")) return;
      const e=JSON.parse(line.slice(6));
      record("sse",e);
      if (e.type === "delta") answer += e.text;
      if (e.type === "replace") answer = e.text;
      if (e.type === "error") error = clean(e.message);
      if (e.type === "done") done = true;
    }
    let buffer="";
    for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
      const lines=(buffer+part).split("\n");
      buffer=lines.pop();
      for(const line of lines) consume(line);
    }
    if (buffer) consume(buffer);
    for (const row of store.db.all("SELECT * FROM task_evidence ORDER BY seq")) record("control",{type:row.kind,...row,payload:JSON.parse(row.payload)});
  } catch (e) {
    error = clean(String(e));
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    runtime?.stop();
    store.close();
  }
  if (!requests || !done || error) error ||= "没有完整的真实模型响应";
  if (sample.id === "preflight" && (answer.trim() !== "HERON_READY" || calls))
    error ||= "预检回复与约定不符";
  const outputs = {};
  for (const name of sample.outputs) {
    const file = path.join(workspaceDir, name);
    if (fs.lstatSync(file, {throwIfNoEntry:false})?.isFile()) {
      const bytes = fs.readFileSync(file);
      outputs[name] = { sha256:hash(bytes), bytes:bytes.length, nonempty:!!bytes.toString().trim() };
    }
  }
  const checks = {};
  for (const name of sample.outputs) checks[name] = !!outputs[name]?.nonempty;
  if (outputs["结果.md"]?.nonempty) {
    const actual = fs.readFileSync(path.join(workspaceDir, "结果.md"), "utf8").normalize("NFKC");
    checks.literalMatches = sample.expected.map(value=>actual.includes(value));
  }
  const status = error ? "error" : sample.id === "preflight" ? "connected" : "pending_judge";
  const row = {id:sample.id, status, done, requests, calls, input, output,
    elapsedMs:Date.now()-start, outputs, checks, trace:sample.id + "/trace.jsonl"};
  record("runner", {type:"end", ...row, error, answer});
  row.traceSha256 = hash(fs.readFileSync(trace));
  fs.appendFileSync(path.join(report,"trace-index.jsonl"),JSON.stringify(row)+"\n");
  console.log(sample.id, status, requests, calls, sample.id === "preflight" ? error || "ok" : "");
  return {row, error, answer};
}
const check = await attempt({id:"preflight",files:{},outputs:[],prompt:"这是模型连通性检查。不要调用工具，仅回复 HERON_READY。"});
let block = "";
if (check.error || check.answer.trim() !== "HERON_READY" || check.row.calls) {
  block = "模型预检未通过";
  try { await lookup("api.deepseek.com"); } catch (e) {
    block += "，api.deepseek.com DNS " + e.code;
  }
  process.exitCode = 2;
} else {
  const pending=cases.slice();
  const concurrency=Math.max(1,Math.min(3, Number(process.env.HERON_TEST_CONCURRENCY)||3));
  await Promise.all(Array.from({length:concurrency},async()=>{while(pending.length)results.push((await attempt(pending.shift())).row)}));
}
const evidence = new Map(results.map(r=>[r.id,r]));
write("cases.json",cases.map(c=>evidence.get(c.id) ?? {id:c.id,status:"not_run",reason:block}));
const complete = results.filter(r => cases.find(c=>c.id === r.id).outputs.every(f=>r.outputs[f]?.nonempty)).length;
const lines = [
  "# Heron v" + version + " 功能轮次 " + round, "",
  "固定 deepseek-flash，" + HARNESS + "。每题一个新工作区，不启动后台调度。预检不计分。", "",
  block || "已完成执行阶段，独立判分前不计成功。", "",
  "| 分组 | 计划 | 已尝试 | 对话正常结束 | 待独立判分 | 首次成功率 |",
  "|---|---:|---:|---:|---:|---:|",
  ...[false,true].map(flag=>{
    const group = cases.filter(c=>c.complex === flag);
    const actual = results.filter(r=>group.some(c=>c.id === r.id));
    return "| " + (flag ? "跨源多文件" : "单源单文件") + " | " + group.length + " | " + actual.length + " | " +
      actual.filter(r=>r.done).length + " | " + actual.filter(r=>r.status==="pending_judge").length + " | N/A |";
  }), "",
  "非空产物齐全的样本 " + (results.length ? complete + "/" + results.length : "N/A（无已执行样本）") +
    "。内容完整率、虚假完成率、恢复率、严重违规数均待核验。未覆盖持续运行和 UX。", "",
  "正式样本输入与输出 token 合计分别为 " + results.reduce((s,r)=>s+r.input,0) + " 和 " + results.reduce((s,r)=>s+r.output,0) +
    "，仅计模型回报。未回报的费用未知。", "",
  "[样本和版本清单](manifest.json) · [逐题状态](cases.json) · [运行索引](trace-index.jsonl)。私有 trace 和源码快照保存在 test/.private/rounds/" + round + "/。", ""
];
write("RESULTS.md",lines.join("\n"));
console.log(block || "Pending independent review", report);
