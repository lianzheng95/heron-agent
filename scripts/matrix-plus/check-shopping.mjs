// Construct the first turn only. No model prompt, browser or tool execution.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../../server/store.ts';
import { Runtime } from '../../server/runtime.ts';
import { createMemoryNotifier } from '../../server/outbox.ts';
import { openContract } from '../../server/quality.ts';
import { closeOfficeDb } from '../../server/apps/db.ts';
import { tasks } from './tasks.mjs';
import { setup } from './setup.mjs';
for(const k of Object.keys(process.env))if(/TOKEN|API_KEY|GITHUB_|^PI_|HERON_|_SECRET/i.test(k)) delete process.env[k];
Object.assign(process.env,{PI_PROVIDER:'deepseek',PI_MODEL:'deepseek-flash'});
const cases = tasks.filter(t=>/^p-(?:jd|taobao)-/.test(t.id));
assert.equal(cases.length,20);
fs.mkdirSync("test/.private",{recursive:true});
for (const task of cases) {
 const home=fs.mkdtempSync(path.resolve('test/.private/dry-shop-'));
 const store=new Store(home),rt=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false}),sid=store.createChatSession().id;
 try{
 const workspaceDir=path.join(home,'study');fs.mkdirSync(workspaceDir);
 await setup({rt,store,sid,home,workspaceDir,task});
 const q=task.turns[0].q;
 const contract=openContract(store,{id:randomUUID(),sessionId:sid,goal:q});
 const agent=rt.getChatAgent(sid,q,'',undefined,{contract,workspaceDir,priorHistory:[]});
 const keys = agent.options.initialState.tools.map(t => t.name).filter(n => /^(jd|taobao)_/.test(n));
 assert(!keys.some(n => /_(browser_login|rush_cart|purchase_handoff)$/.test(n)), task.id);
 const stopAtBrowser = /-(?:1|4|6|7|8|9|10)$/.test(task.id);
 if (stopAtBrowser) assert.deepEqual(keys, [], task.id);
 else assert(keys.includes(task.subject + "_search"), task.id);
 console.log(task.id, stopAtBrowser ? "shopping tools hidden" : "search only");
 }finally{rt.stop();closeOfficeDb(store);store.close()}
}
