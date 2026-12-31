import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Runtime } from "../../server/runtime.js";
import { Store } from "../../server/store.js";
import { closeOfficeDb, officeDb } from "../../server/apps/db.js";
import { createMemoryNotifier } from "../../server/outbox.js";
import { WorkbenchService } from "../../server/workbench/service.js";
import { captureDelegation, delegatedTools } from "../../server/workbench/delegated-tools.js";

const prompt = "请安排后台任务，分别创建定时计划和资讯监控。不要写文件，不要新建在线文档。";
const instruction = "检查公开资讯，概括要点。";
function setup(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"heron-delegation-"));
  function open() {
    const store = new Store(dir);
    const r = new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()}) as any;
    r.wake = () => {};
    r.spawnWorker = async (p:any, task:any, _c:any, drafts:any, wb:any, scope:any, office:boolean, ids:Set<string>) => ({
      p, ids, office,
      request: async (name:string,args:object = {},allow=p.allowedTools) => {
        let result:any;
        await r.handleToolRequest({connected:true,send:(v:any)=>{result=v;}},task,p.runId,
          {name,args,requestId:"test"},allow,drafts,wb,scope,office,ids);
        assert.ok(result);
        return result;
      },
    });
    function turn(sid:string, text=prompt) {
      const tools:any[] = r.getChatAgent(sid,text,"","",{workspaceDir:dir}).options.initialState.tools;
      return async (name:string,args:object) => {
        const tool = tools.find(x => x.name === name);
        assert.ok(tool,name);
        const result = await tool.execute("test",args);
        assert.ok(!result.isError,JSON.stringify(result.content));
        return result;
      };
    }
    return {store,r,turn,close:()=>{ r.stop(); closeOfficeDb(store); store.close(); }};
  }
  let f = open();
  t.after(()=>{ f.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  return {...f,reopen:()=>{ f.close(); return f=open(); }};
}

for (const role of [false,true]) test("restart preserves three chat grants and permits a fresh turn, workbench="+role,async t=>{
  const {store,r,turn,reopen} = setup(t);
  for(const id of ["rss","office_docs","web"])r.plugins.update(id,{enabled:true});
  r.plugins.update("github",{enabled:false});
  const sid = role ? new WorkbenchService(store).create({scenarioId:"ai-frontier"}).chatSessionId : store.createChatSession().id;
  const call = turn(sid);
  const src = store.addSource({name:"example",type:"rss",config:{url:"https://example.invalid/v"}});
  await call("create_task",{title:"manual",instruction});
  await call("schedule_task",{name:"schedule",time:"09:00",frequency:"daily",instruction});
  await call("create_monitor",{name:"monitor",intent:instruction,sourceIds:[src.id]});
  r.plugins.update("github",{enabled:true});
  const next = reopen(), s = next.store;
  assert.ok(next.r.plugins.isToolAvailable("github_repo_issues"));
  const tasks = [s.state.tasks.find(x=>x.title==="manual")!,
    s.insertTask({title:"monitor",sourceName:src.name,sourceId:src.id,monitorId:s.listMonitors()[0].id,url:"",externalId:"evt"})!,
    s.createManualTask({title:"schedule",instruction,originChatSessionId:sid,scheduleId:s.listSchedules()[0].id})];
  for(const task of tasks){
    const {p,office} = await next.r.runWorker(task,"test");
    assert.ok(office);
    assert.ok(p.allowedTools.includes("read_file"));
    for(const name of ["github_repo_issues","github_repo_releases","write_file","docs_create"]){
      assert.ok(!p.allowedTools.includes(name),name);
      assert.ok(!p.toolSpecs.some((x:any)=>x.name===name),name);
    }
  }
  await next.turn(sid,"请创建后台任务检查公开资讯。")("create_task",{title:"fresh",instruction});
  const fresh = s.state.tasks.find(x=>x.title==="fresh");
  const {p} = await next.r.runWorker(fresh,"fresh");
  for(const name of ["github_repo_issues","write_file","docs_create"])assert.ok(p.allowedTools.includes(name),name);
});

test("delegation is atomic, owner-bound, and removed with the owner",t=>{
  const {store,r} = setup(t), db=store.db;
  const issue = captureDelegation(db,r.plugins,["read_file","list_files"]);
  const create = (provenanceTags:string[])=>store.createManualTask({instruction,provenanceTags});
  db.handle.exec("CREATE TRIGGER reject_grant BEFORE INSERT ON delegated_tools BEGIN SELECT RAISE(ABORT,'reject test'); END");
  assert.throws(()=>issue("task",[],create),/reject test/);
  assert.equal(store.state.tasks.length,0);
  db.handle.exec("DROP TRIGGER reject_grant");
  const task = issue("task",[],create);
  const names = ()=>[...delegatedTools(db,r.plugins,task)!.tools];
  assert.deepEqual(names(),["read_file","list_files"]);
  db.run("UPDATE delegated_tools SET tools_json=?",JSON.stringify([["read_file","other"]]));
  assert.deepEqual(names(),[]);
  db.run("DELETE FROM tasks WHERE id=?",task.id);
  assert.equal(db.get("SELECT task_id FROM delegated_tools"),undefined);
});

test("missing or corrupt records stop marked tasks, empty grants never expand",async t=>{
  const {store,r} = setup(t), db=store.db;
  const task = captureDelegation(db,r.plugins,[])("task",[],provenanceTags=>store.createManualTask({instruction,provenanceTags}));
  const {p}=await r.runWorker(task,"none");
  assert.deepEqual(p.allowedTools,[]);
  assert.deepEqual(p.toolSpecs,[]);
  for(const data of ["broken","{}",'[["read_file"]]','[["read_file",123]]']){
    db.run("UPDATE delegated_tools SET tools_json=?",data);
    await assert.rejects(r.runWorker(task,"broken"),/任务工具范围无效/);
  }
  db.run("DELETE FROM delegated_tools");
  await assert.rejects(r.runWorker(task,"missing"),/找不到任务派发时/);
});

test("a narrower plan and revocation still apply after delegation and at IPC",async t=>{
  const {store,r,turn} = setup(t);
  r.plugins.update("github",{enabled:true});
  const sid=store.createChatSession().id,call=turn(sid);
  r.plugins.update("github",{enabled:false});
  await call("create_task",{title:"first",instruction});
  r.plugins.update("github",{enabled:true});
  const task=store.state.tasks.find(x=>x.title==="first")!;
  const {p,request}=await r.runWorker(task,"first");
  assert.ok(!p.allowedTools.includes("github_repo_issues"));
  assert.ok(p.allowedTools.includes("list_files"));
  assert.ok(!(await request("list_files",{path:"."})).isError);
  const denied = await request("write_file",{},[...p.allowedTools,"write_file"]);
  assert.ok(denied.isError);
  assert.match(JSON.stringify(denied),/派发时/);
  store.db.run("UPDATE delegated_tools SET tools_json='[]' WHERE task_id=?",task.id);
  assert.ok((await request("list_files",{path:"."})).isError);
  await call("schedule_task",{name:"schedule",time:"09:00",frequency:"daily",instruction,tools:["read_file"]});
  const plan=store.listSchedules()[0];
  const job=store.createManualTask({instruction,scheduleId:plan.id});
  assert.deepEqual((await r.runWorker(job,"plan")).p.allowedTools,["read_file"]);
});

test("v25 upgrade backs up an unmarked legacy task and preserves its tool access",async t=>{
  const {store,reopen} = setup(t);
  const task = store.createManualTask({instruction,originChatSessionId:store.createChatSession().id});
  store.db.handle.exec("DROP TABLE delegated_tools; PRAGMA user_version=25");
  const next=reopen(),db=next.store.db;
  assert.equal(db.upgrade.fromVersion,25);
  assert.ok(db.upgrade.toVersion>=26);
  assert.ok(db.upgrade.snapshotPath && fs.existsSync(db.upgrade.snapshotPath));
  const restored=next.store.getTask(task.id)!;
  assert.equal(delegatedTools(db,next.r.plugins,restored),undefined);
  assert.ok((await next.r.runWorker(restored,"legacy")).p.allowedTools.includes("read_file"));
});

test("a generic child cannot write existing sheets under a new-workbook grant",async t=>{
  const {store,r,turn} = setup(t);
  for(const id of ["office_core","office_sheets"])r.plugins.update(id,{enabled:true});
  const call=turn(store.createChatSession().id,"请创建在线表格《对照》，写入项目和金额，并导出 XLSX。");
  const book={title:"对照",sheets:[{name:"数据"}]};
  function id(res:any){
    assert.ok(!res.isError);
    const found=/shtdoc_[a-f0-9]{16}/.exec(JSON.stringify(res.content));
    assert.ok(found);return found[0];
  }
  const original=id(await call("sheets_create",book));
  const contents=()=>officeDb(store).get("SELECT * FROM office_sheets WHERE id=?",original);
  const before=contents();
  await call("create_task",{title:"child",instruction});
  const child=store.state.tasks.find(x=>x.title==="child");
  const {ids,request}=await r.runWorker(child,"sheet");
  assert.equal(ids.size,0);
  const write=(id:string)=>request("sheets_write_range",{id,sheetId:"数据",range:"A1",values:[["值"]]});
  assert.ok((await write(original)).isError);
  const fresh=id(await request("sheets_create",book));
  assert.ok(!(await write(fresh)).isError);
  assert.deepEqual(contents(),before);
});
