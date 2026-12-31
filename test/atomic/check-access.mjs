// Offline inventory only. Creating a blank private file is opt-in and exclusive.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {BUILTIN_PLUGINS} from '../../server/plugins/registry.ts';
import {compile,currentSuite,main} from './suite.mjs';
import {binding,allowed} from './connections.mjs';
import {blankAccess,requirements,privateFile} from './access.mjs';
import {pendingIds} from './scope.mjs';
import {queries} from './probe.mjs';

export function inventory(suite=compile(currentSuite)){
 const probes=queries(suite);
 return Object.keys(requirements).sort().map(id=>{
  const row=suite.catalog.find(c=>c.id===id);
  const tasks=suite.tasks.filter(t=>t.plugin===id);
  const {key,config,missing,invalid}=binding(id);
  const manifest=BUILTIN_PLUGINS.find(p=>p.id===key);
  const tools=allowed(row);
  assert(row.modules.includes(key)&&manifest&&tasks.length===5,id);
  assert(!suite.bindings.gaps[id]&&tasks.every(t=>t.required.length&&t.required.every(n=>tools.includes(n))),id);
  assert(tools.includes(probes[id][0]),id);
  for(const field of Object.keys(config))assert(manifest.fields.some(f=>f.key===field),id+' '+field);
  return {id,title:row.title,tools,missing,invalid};
 });
}
if(main(import.meta.url)){
 if(process.argv.includes('--init')){
  fs.mkdirSync(path.dirname(privateFile),{recursive:true});
  if(!fs.existsSync(privateFile))fs.writeFileSync(privateFile,JSON.stringify(blankAccess(),null,2)+'\n',{flag:'wx',mode:0o600});
 }
 const all=inventory();
 const rows=process.argv.includes("--all")?all:pendingIds.map(id=>all.find(r=>r.id===id));
 for(const {id,title,missing,invalid} of rows)console.log(id,title,
  [missing.length?'待填 '+missing.join(' '):'',invalid.length?'格式错误 '+invalid.join(' '):''].filter(Boolean).join(' / ')||'字段齐全，待验证');
 console.log('可装配 '+rows.filter(x=>!x.invalid.length&&!x.missing.length).length+'/'+rows.length+'，仅检查字段及工具绑定。');
}
