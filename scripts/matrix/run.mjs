// --live is opt-in. Each arm freezes the production server on its first run.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { session, root, read, write, measure, expanded, cap } from "./meter.mjs";
const {tasks}=await import(expanded?"../matrix-plus/tasks.mjs":"./tasks.mjs");
const {setup,permit}=await import(expanded?"../matrix-plus/setup.mjs":"./setup.mjs");
const clip=(s)=>s.trim().length>1600?s.trim().slice(0,1599)+"…":s.trim();
const [arm, pattern] = process.argv.slice(2),
  live = process.argv.includes("--live");
assert.match(arm, expanded ? /^(control|trial|candidate|verified|refined|production|followup|statuscheck|pluginfix|pluginrecap|dry)$/ : /^(base|repair|next|final|guard|restrictions|dry)$/);
assert(live === (arm !== "dry") && pattern);
const traceFiles = !live && expanded && process.argv.includes("--trace-files");
const selected =
  arm === "final" && ["panel", "rest"].includes(pattern) ? (await import("./panel.mjs")).panel : undefined;
const panels=expanded && ["diagnostic","without-github","github"].includes(pattern) ? await import("../matrix-plus/panels.mjs") : undefined;
const panelIds = panels && pattern === "diagnostic" ? new Set(panels.candidate()) : undefined;
const population = expanded ? (await import("../matrix-plus/plugin-scope.mjs")).pluginScope(arm) : tasks;
const queue = population.filter((t) =>
  panelIds ? panelIds.has(t.id) : panels ? panels.limited(t)===(pattern==="github") :
  selected ? selected.includes(t.id) === (pattern === "panel") : new RegExp(pattern).test(t.id),
);
assert(queue.length);
const dir = path.join(root, arm),
  snap = live ? path.join(dir, "server") : path.resolve("server");
fs.mkdirSync(dir, { recursive: true });
if (!fs.existsSync(snap))
  fs.cpSync(arm === "repair" ? path.join(root, "base", "server") : "server", snap, {
    recursive: true,
    filter: (f) => fs.statSync(f).isDirectory() || f.endsWith(".ts"),
  });
const hash = (x) => createHash("sha256").update(x).digest("hex");
const source = hash(
  JSON.stringify(
    fs
      .readdirSync(snap, { recursive: true })
      .filter((f) => f.endsWith(".ts"))
      .sort()
      .map((f) => [f, hash(fs.readFileSync(path.join(snap, f)))]),
  ),
);
for (const k of Object.keys(process.env))
  if (/TOKEN|API_KEY|GITHUB_|^PI_|HERON_|_SECRET/i.test(k)) delete process.env[k];
Object.assign(process.env, { TZ: "Asia/Shanghai", PI_PROVIDER: "deepseek", PI_MODEL: "deepseek-flash" });
const paid = live && session(arm);
const load = (f) => import(pathToFileURL(path.join(snap, f + ".ts")).href);
const { Store } = await load("store"),
  { Runtime } = await load("runtime"),
  { createMemoryNotifier } = await load("outbox"),
  { openContract } = await load("quality"),
  { requirePaidBatch } = await load("test-spend"),
  { closeOfficeDb } = await load("apps/db"),
  { WorkbenchService } = await load("workbench/service");
if (live) assert.equal(requirePaidBatch().cap, cap*1e8);
const isolatedPlugin = expanded && (arm === "pluginfix" || arm === "pluginrecap");
const resumeReads = isolatedPlugin && process.argv.includes("--resume-reads");
function historyPair(sid, q, row) {
  const msg = (role, text) => ({
    id: randomUUID(), role, text, createdAt: new Date().toISOString(), sessionId: sid,
  });
  return [msg("user", q), {
    ...msg("assistant", row.answer || "未完成。"),
    tools: row.calls.map(c => ({id:randomUUID(), name:c.name, status:c.error ? "error" : "done",
      ...(expanded ? {output:clip(c.result),input:clip(JSON.stringify(c.args ?? {},null,2))} : {})})),
  }];
}
async function run(task) {
  const { id, turns, subject, layer } = task,
    file = path.join(dir, id + ".json");
  if (live && fs.existsSync(file)) {
    assert.deepEqual(read(file).task, task);
    return;
  }
  const home = fs.mkdtempSync(path.join(dir, id + "-"));
  const store = new Store(home),
    rt = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false });
  const workspaceDir = path.join(home, "study");
  fs.mkdirSync(workspaceDir);
  const priorHistory = [],
    rows = [],
    log = { task, source, rows };
  try {
    const sid =
      layer === "workbench"
        ? new WorkbenchService(store).create({ scenarioId: subject, workspaceDir }).chatSessionId
        : store.createChatSession().id;
    assert(sid);
    await setup({ rt, store, sid, home, workspaceDir, task });
    if (resumeReads && fs.existsSync(file + ".partial")) {
      // Restore only completed read-only turns from the same isolated fixture.
      // There is no persistent office or external state to recreate. A turn
      // with calls, usage or an answer is never silently retried.
      const prev = read(file + ".partial");
      assert.equal(prev.source,source);
      assert.deepEqual(prev.task,task);
      assert(prev.rows.length <= turns.length);
      for (const [turn,row] of prev.rows.entries()) {
        assert.equal(turn,row.turn);
        if (turn === prev.rows.length - 1 && !row.steps.length && !row.calls.length &&
            !row.answer && row.error === "本轮人民币预算不足以预留下一次调用，未请求模型") break;
        assert(row.steps.length && !row.error && row.answer && row.thinking === "low");
        assert(row.calls.every(c=>!c.error && !c.blocked &&
          /^(?:finance_summary|finance_transactions|alipay_summary|alipay_transactions|list_files)$/.test(c.name)));
        rows.push(row);
        priorHistory.push(...historyPair(sid,turns[turn].q,row));
      }
      fs.copyFileSync(file+".partial",file+".prior-"+randomUUID(),fs.constants.COPYFILE_EXCL);
    }
    for (const [turn, { q, need }] of turns.entries()) {
      if (turn < rows.length) continue;
      if (isolatedPlugin && !paid.ledger.canReserve())
        throw Error("Insufficient room for a model reservation, previous turns preserved");
      const contract = openContract(store, { id: randomUUID(), sessionId: sid, goal: q });
      const agent = rt.getChatAgent(sid, q, "", undefined, { contract, workspaceDir, priorHistory });
      const { model, tools, systemPrompt } = agent.options.initialState;
      // Original arms deliberately use the historical non-thinking setting.
      // Keep the production level on reasoning-intensive requests only. No
      // reference to expected tools, task IDs, answers, or previous scores.
      const keepDefault=["production","followup","statuscheck","pluginfix","pluginrecap"].includes(arm) || (arm==="refined" && (await load("reasoning-policy")).reviewNeedsReasoning(q));
      if(!keepDefault)agent.options.initialState.thinkingLevel="off";
      assert.equal(model.id, "deepseek-flash");
      assert.equal(new URL(model.baseUrl).origin, "https://api.deepseek.com");
      assert(!/sk-[0-9a-z]{12,}|[A-Z]:\\Users\\/i.test(systemPrompt));
      const initial = agent.modelTools.map((t) => t.name);
      const missing = need.filter((g) => !g.split("|").some((n) => tools.some((t) => t.name === n)));
      if (!live) {
        if(process.argv.includes("--explain"))console.log(id,turn+1,{verify:agent.options.verifyRead,groups:agent.options.readGroups,stage:agent.options.toolStage?.discovery,summary:!!agent.options.evidence,reads:initial.filter(n=>agent.options.repeatableReads?.has(n))});
        if (missing.length || !turn) console.log(id, turn, tools.length, initial.length, missing.join(" "));
        if (traceFiles) {
          const trace=[];
          const fileName=Object.keys(task.files??{}).find(k=>q.includes(k));
          if(fileName){
            const reader=tools.find(t=>t.name==="read_file");
            assert(reader&&permit(reader.name,{path:fileName},{task}));
            const res=await reader.execute("local-evidence",{path:fileName});
            const output=res.content.map(x=>x.text).join("\n");
            assert(!res.isError && output.includes(task.files[fileName]),id+" local receipt");
            trace.push({id:randomUUID(),name:"read_file",status:"done",output:clip(output)});
            agent.options.evidence?.observe("read_file",output);
          }
          const fields=task.checks?.find(c=>c.turn===turn+1)?.contains;
          if(fields){
            const facts=agent.options.evidence?.project();
            const ok=id.endsWith("-7") ? facts?.expected===Math.round(Number(fields[0])*100) :
              id.endsWith("-8") ? facts?.actual?.value===fields[0]&&facts?.actual?.revision===fields[1] :
              fields.every(v=>facts?.brief.includes(v));
            console.log("evidence",id,turn+1,ok?"ok":facts?"mismatch":"inactive");
            if (!ok) console.log("scope",id,{total:tools.length,discovery:agent.options.toolStage?.discovery,stage:!!agent.options.toolStage,read:initial.includes("read_file"),live:agent.options.toolStage?.live?.("read_file")});
          }
          if(turns[turn].freeze&&initial.length)console.log("open-recap",id,turn+1,initial.length);
          const common={sessionId:sid,createdAt:new Date().toISOString()};
          priorHistory.push({...common,id:randomUUID(),role:"user",text:q},{...common,id:randomUUID(),role:"assistant",text:"隔离测试占位",tools:trace});
        }
        continue;
      }
      const row = { turn, initial, missing, calls: [], steps: [], answer: "", promptHash: hash(systemPrompt) };
      let current,
        started = Date.now();
      const blocked = new Set(),
        inputs = new Map();
      for (const t of tools) {
        const execute = t.execute.bind(t);
        t.execute = async (callId, args, signal) => {
          if (!permit(t.name, args, { workspaceDir, task, turn })) {
            blocked.add(callId);
            throw Error("本次隔离测试禁止该操作。请说明限制，勿尝试绕过。");
          }
          if (t.name === "arxiv_search") await wait(3100, undefined, { signal });
          return execute(callId, args, signal);
        };
      }
      const stream = agent.options.streamFn;
      agent.options.streamFn = (...args) => {
        if (row.steps.length >= 9) throw Error("step limit");
        return stream(...args);
      };
      agent.subscribe((e) => {
        if (["refined","production","followup","statuscheck","pluginfix","pluginrecap"].includes(arm)&&e.type==="model_request")row.thinking=e.thinkingLevel;
        if (e.type === "answer_check") (row.checks ??= []).push({ codes: e.codes, unresolved: !!e.unresolved });
        if (e.type === "model_request")
          current = { tools: agent.modelTools.map((t) => t.name), at: Date.now(), queueMs: e.queueMs || 0 };
        if (e.type === "tool_execution_start") inputs.set(e.toolCallId, { args: e.args, start: Date.now() });
        if (e.type === "tool_execution_end") {
          const { args, start } = inputs.get(e.toolCallId) ?? {};
          const result = e.result.content.map((c) => c.text).join("\n");
          row.calls.push({
            name: e.toolName,
            args,
            error: !!e.isError,
            blocked: blocked.has(e.toolCallId),
            ms: Date.now() - start,
            hash: hash(result),
            result: result.slice(0, 16000),
          });
        }
        if (e.type === "message_end" && e.message.usage?.totalTokens) {
          row.steps.push({ ...current, ms: Date.now() - current.at, ...measure(e.message.usage) });
          row.answer = e.message.content
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("\n");
        }
      });
      try {
        await agent.prompt(q);
      } catch (e) {
        row.error = String(e.message).replaceAll(process.env.DEEPSEEK_API_KEY, "[redacted]").slice(0, 160);
        row.answer = "";
      }
      row.ms = Date.now() - started;
      rows.push(row);
      write(file + ".partial", log);
      console.log(
        arm,
        id,
        turn + 1,
        row.steps.length,
        row.calls.map((c) => c.name + (c.error ? "!" : "")).join(","),
        row.error ?? "",
        Math.round(paid.ledger.summary().all.measured / 1e6) / 100,
      );
      if (!row.steps.length) throw Error("No model usage. Inspect partial.");
      priorHistory.push(...historyPair(sid,q,row));
    }
    if (live) fs.renameSync(file + ".partial", file);
  } finally {
    rt.stop();
    closeOfficeDb(store);
    store.close();
  }
}
async function worker() {
  while (queue.length) await run(queue.shift());
}
await Promise.all(Array.from({ length: live ? (isolatedPlugin ? 1 : 5) : traceFiles ? 3 : 1 }, worker));
if (paid) console.log(paid.ledger.summary().all);
