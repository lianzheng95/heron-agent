import { test } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeTool } from "../../server/gateway.js";
import { createDefaultState, Store } from "../../server/store.js";
import { workerEnv } from "../../server/worker-env.js";
import { chatSystemPrompt, chatTools, type ChatToolContext } from "../../server/pi.js";
import { modelActivityRef } from "../../server/activity-journal.js";

test("workspace prompts and activity references keep local absolute paths out of model context", () => {
  const workspaceDir = path.join(os.tmpdir(), "private-parent", "workspace");
  for (const prefix of ["file:", "ext_file:", "git_wt:"]) {
    assert.equal(modelActivityRef(prefix + workspaceDir), undefined);
  }
  assert.equal(modelActivityRef("schedule:123"), "schedule:123");
  for (const workbenchContext of [undefined, "review"]) {
    const prompt = chatSystemPrompt(createDefaultState(), { workspaceDir, workbenchContext });
    assert.ok(!prompt.includes("private-parent"));
    assert.match(prompt, /workspace/);
  }
});

test("file receipts use relative paths and remind once after two distinct successful writes per turn", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-receipts-"));
  const store = new Store(path.join(dir, "store"));
  t.after(() => store.close());
  const workspaceDir = path.join(dir, "files");
  fs.mkdirSync(workspaceDir);
  const context = {workspaceDir, allowedTools:["list_files","write_file","read_file"]};
  const runGatewayTool = async (name:string, args:Record<string, unknown>) => {
    const result = await executeTool(store,context,name,args);
    const text = result.content[0].text;
    assert.ok(!text.includes(dir), "receipt must not include the host path");
    return {text, isError:!!result.isError, workspacePath:result.workspacePath};
  };
  const newTurn = () => chatTools({
    getState:()=>store.state, runGatewayTool,
    pluginTools:["read_file","write_file"].map(name=>({name,label:name,description:name,parameters:{}})),
  } as ChatToolContext);
  assert.match((await runGatewayTool("list_files",{path:"."})).text,/空/);
  fs.writeFileSync(path.join(workspaceDir,"source.md"),"sample");
  const turn = newTurn();
  const writer = turn.find(tool=>tool.name==="write_file")!;
  const reader = turn.find(tool=>tool.name==="read_file")!;
  await reader.execute("read",{path:"source.md"});
  await reader.execute("missing",{path:"missing.md"});
  const write = async (file:string,tool=writer) =>
    (await tool.execute("id",{path:file,content:"sample"})).content[0].text;
  const first = await write("files/a.md");
  assert.ok(first.includes('"read_file":["source.md"],"write_file":["a.md"]'));
  assert.match(first,/仅要汇总/);
  assert.doesNotMatch(await write("a.md"),/交付前复核/);
  assert.doesNotMatch(await write("bad.unsupported"),/交付前复核/);
  assert.match(await write("b.md"),/交付前复核/);
  assert.doesNotMatch(await write("c.md"),/交付前复核/);
  const next = await write("d.md",newTurn().find(tool=>tool.name==="write_file")!);
  assert.ok(next.includes('"read_file":[],"write_file":["d.md"]'));
  assert.match((await runGatewayTool("list_files",{path:"."})).text,/a\.md/);
  assert.match((await runGatewayTool("read_file",{path:"a.md"})).text,/sample/);
});

// Force an early failure without a model key. Transport a multi-MB trace over
// real IPC to test flushing, process exit, and delivery of error evidence.
test("worker sends its full trace before closing, including on early failure", {timeout:60000}, async t => {
  const env = workerEnv("deepseek");
  delete env.DEEPSEEK_API_KEY;
  const child = fork(new URL("../../server/task-worker.ts",import.meta.url), [], {
    execArgv:["--import","tsx"],env,stdio:["ignore","ignore","pipe","ipc"],
  });
  t.after(()=>{ if (child.exitCode === null && !child.killed) child.kill(); });
  let stderr = "";
  child.stderr!.on("data", b=>{stderr=(stderr+String(b)).slice(-800)});
  const received:any[]=[];
  child.on("message",msg=>received.push(msg));
  const closed = once(child,"close");
  const systemPrompt = "文".repeat(900_000);
  child.send({task:{id:"ipc-test"},runId:"ipc",provider:"deepseek",model:"deepseek-flash",
    budget:{maxSteps:1,maxCostUsd:1,maxRuntimeMs:5000},allowedTools:[],
    demoMode:false, userMessage:"ipc test",systemPrompt});
  const [code] = await closed;
  assert.equal(code,0,stderr);
  assert.equal(received.length,1);
  assert.equal(received[0].status,"failed");
  assert.match(received[0].error,/API Key/);
  assert.equal(received[0].trace.systemPrompt.length,systemPrompt.length);
  assert.equal(received[0].trace.runId,"ipc");
});

test("workspace suite materials pass through the actual gateway in isolated directories", async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"heron-materials-"));
  const store=new Store(path.join(root,"store"));
  t.after(()=>store.close());
  const spec=JSON.parse(fs.readFileSync(new URL("../functional/workspace-v1.json",import.meta.url),"utf8"));
  for(const row of spec) for(const complex of [false,true]) {
    const id=row.id+(complex?"-W-C1":"-W-S1");
    await t.test(id,async()=>{
      const workspaceDir=path.join(root,id);
      fs.mkdirSync(workspaceDir);
      const context={workspaceDir,allowedTools:["list_files","read_file","write_file"]};
      const files:Record<string,string>={"记录.md":row.input};
      if(complex) files["更新.md"]=row.update;
      for(const [name,content] of Object.entries(files)) fs.writeFileSync(path.join(workspaceDir,name),content);
      const list=await executeTool(store,context,"list_files",{path:"."});
      assert.equal(list.isError,false,list.content[0].text);
      for(const [name,content] of Object.entries(files)) {
        assert.ok(list.content[0].text.includes(name));
        const read=await executeTool(store,context,"read_file",{path:name});
        assert.equal(read.isError,false,read.content[0].text);
        assert.ok(read.content[0].text.includes(content));
      }
      // A marker proves I/O only. Never write an answer or modify an acceptance workspace.
      for (const name of complex?["结果.md","变更.md"]:["结果.md"]) {
        const marker="I/O check only "+id;
        const write=await executeTool(store,context,"write_file",{path:name,content:marker});
        assert.equal(write.isError,false,write.content[0].text);
        assert.equal(fs.readFileSync(path.join(workspaceDir,name),"utf8"),marker);
      }
    });
  }
});
