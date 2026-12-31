// Exercise the actual Electron before-quit path without using a running
// desktop profile, release assets, or the checkout's existing dist directory.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import pw from "playwright-core";
const root=path.resolve(import.meta.dirname,"../..");
const require=createRequire(import.meta.url);
const privateDir=path.join(root,"test/.private");
fs.mkdirSync(privateDir,{recursive:true});
const parent=fs.realpathSync(privateDir);
const sandbox=fs.mkdtempSync(path.join(parent,"electron-quit-"));
const local=(s)=>path.join(sandbox,s);
const data=local("workspace"),logs=local("logs");
const hash=file=>createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const compile=(script,args)=>execFileSync(process.execPath,[path.join(root,script),...args],{
  cwd:root,windowsHide:true,timeout:150000,stdio:["ignore","pipe","pipe"],
});
let client;
try{
  fs.copyFileSync(path.join(root,"package.json"),local("package.json"));
  fs.cpSync(path.join(root,"desktop"),local("desktop"),{recursive:true});
  fs.cpSync(path.join(root,"assets/brand"),local("assets/brand"),{recursive:true});
  compile("node_modules/typescript/bin/tsc",["-p","tsconfig.server.json","--outDir",local("dist/server")]);
  compile("node_modules/vite/bin/vite.js",["build","--config","web/vite.config.ts","--outDir",local("dist/web")]);
  const env={...process.env,HERON_E2E:"1",HERON_DESKTOP:"1",HERON_WORKSPACE_ROOT:data,DATA_DIR:data,
    HERON_USER_DATA_DIR:local("user-data"),HERON_WINDOW_STATE:local("window.json"),HERON_LOG_DIR:logs,
    HERON_DOWNLOADS_DIR:local("downloads"),HERON_UPDATE_FEED_URL:"http://127.0.0.1:1/local-only",
    DOTENV_CONFIG_PATH:local("empty.env"),SKIP_DATA_LOCK:"0"};
  for(const key of Object.keys(env))if(/TOKEN|SECRET|PASSWORD|API_KEY|^ELECTRON_RUN_AS_NODE$|^NODE_OPTIONS$/i.test(key))delete env[key];
  client=await pw._electron.launch({executablePath:require("electron"),args:[sandbox,"--hidden","--disable-gpu","--disable-background-networking"],
    env,cwd:sandbox,timeout:50000});
  const page=await client.firstWindow({timeout:50000});
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//,{timeout:50000,waitUntil:"domcontentloaded"});
  const win=await client.browserWindow(page);
  assert.equal(await win.evaluate(w=>w.isVisible()),false);
  const response=await fetch(new URL("/api/health",page.url()),{signal:AbortSignal.timeout(4000)});
  const health=await response.json();
  assert.ok(health.ok&&!health.degraded&&health.users.loaded===0);
  const desktopLog=()=>fs.readFileSync(path.join(logs,"desktop.log"),"utf8");
  assert.match(desktopLog(),/backend ready/);
  const lock=path.join(data,".heron",".heron.lock");
  assert.ok(JSON.parse(fs.readFileSync(lock,"utf8")).pid>0);
  await client.close();
  client=undefined;
  const serverLog=fs.readFileSync(path.join(logs,"server.log"),"utf8");
  assert.match(serverLog,/\[shutdown\] ipc/);
  assert.ok(!fs.existsSync(lock));
  assert.doesNotMatch(desktopLog(),/restarting backend in/);
  console.log(JSON.stringify({version:health.version,emptyProfile:true,hidden:true,ready:true,ipc:true,lockReleased:true,
    unexpectedRestarts:0,mainHash:hash(local("desktop/main.cjs")),serverHash:hash(local("dist/server/index.js"))}));
}finally{
  if(client)await client.close().catch(()=>{});
  const owned=fs.realpathSync(sandbox);
  assert.ok(owned===sandbox&&path.dirname(owned)===parent&&/^electron-quit-[a-z0-9]{6}$/i.test(path.basename(owned)));
  fs.rmSync(owned,{recursive:true,force:true,maxRetries:4});
}
