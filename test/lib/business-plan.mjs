import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
export const root=path.resolve(import.meta.dirname,"../..");
export const read=f=>fs.readFileSync(f,"utf8").replace(/^\uFEFF/,"").replace(/\r\n/g,"\n");
export const json=f=>JSON.parse(read(f));
export const sha=b=>createHash("sha256").update(b).digest("hex");
function prompt(text,scene){
 let s="";
 if(scene==="S04")s=text.match(/## 3\. 用户 Prompt[^\n]*\n[\s\S]*?```text\n([\s\S]*?)\n```/)?.[1];
 else if(["S06","S07"].includes(scene)){
   const block=text.split("## 2. 完整用户 prompt")[1]?.split(/\n## /)[0]??"";
   s=block.split(/^### 第\s*\d+\s*轮.*$/gm).find(x=>/^>/m.test(x))?.split("\n").filter(l=>l.startsWith(">")).map(l=>l.replace(/^>\s?/,"")).join("\n");
 }else {
  const [start,end]=({S02:["user-prompt:start","user-prompt:end"],S03:["PROMPT_START","PROMPT_END"],S05:["PROMPT:TURN1","/PROMPT:TURN1"]})[scene]??["PROMPT:START","PROMPT:END"];
  const p=text.split("<!-- "+start+" -->")[1];
  if(p?.includes("<!-- "+end+" -->"))s=p.split("<!-- "+end+" -->")[0];
 }
 return (s??"").trim().replace(/^```(?:text|md|markdown)?\n/,"").replace(/\n```$/,"").trim();
}
export function revisedC11(t){
 if(t.id!=="S09-C11")throw Error("revision only for S09-C11");
 const revisionDir=path.resolve(t.taskDir,"../../lib/revisions/S09-C11");
 const configFile=path.join(revisionDir,"config.json"),taskFile=path.join(revisionDir,"task.md");
 const config=json(configFile),message=prompt(read(taskFile),t.scene);
 if(message!==t.message||sha(message)!=="c471add0bc818ec2f739f2566bf869372cf87e2032a532dcaf1eae18cb4853de")throw Error("prompt mismatch");
 if(JSON.stringify(t.config.acceptance)!==JSON.stringify(config.acceptance))throw Error("criteria mismatch");
 const input=path.join(root,"test/.private/inputs/S09/rev2/S09-C11");
 if(sha(fs.readFileSync(path.join(input,"sku_summary.csv")))!=="1c9a4f7deec7a8a54a365efe2a456bbffaafd8fcbfe1dd2c2f0f282d0dd2e6c4")throw Error("fixture mismatch");
 return {...t,config,revision:2,revisionDir,taskHash:sha(fs.readFileSync(taskFile)),configHash:sha(fs.readFileSync(configFile)),
   reasons:t.reasons.filter(x=>!["conflicting_fixture","synthetic_fixture"].includes(x))};
}
export function plan(base=root){
 const baseline=json(path.join(base,"test/functional/baseline-v1.json"));
 return Object.entries(baseline).flatMap(([name,ids])=>{
  const scene=name.slice(0,3),dir=path.join(base,"test/scenarios",name,"tasks");
  return ids.map(id=>{
   const taskDir=path.join(dir,fs.readdirSync(dir).find(f=>f.startsWith(id+"-")));
   const config=json(path.join(taskDir,"config.json")), text=read(path.join(taskDir,"task.md"));
   const message=prompt(text,scene);
   const plugins=(config.plugins?.required??config.plugins?.enable??config.plugins??[]).map(p=>typeof p==="string"?{id:p}:p).filter(p=>p.enabled!==false);
   const reasons=[];
   if(!message || message.length<15 || /<!--|## [0-9]. (验收|任务目的)/.test(message))reasons.push("prompt_format");
   if(!fs.existsSync(path.join(taskDir,"run.mjs")))reasons.push("runner_missing");
   if(id==="S09-C11"||id==="S07-C14")reasons.push("conflicting_fixture");
   if(["S10-S3","S10-C2","S10-C5","S10-C6","S10-C10","S10-C11"].includes(id))reasons.push("amap");
   if(scene==="S09")for(const r of config.credentials??[])if(r.required&&r.ref.startsWith("shopping_session:"))reasons.push(r.ref);
   if(["S09-C7","S09-C11"].includes(id)&&!fs.existsSync(path.join(root,"test/.private/inputs/S09",id)))reasons.push("synthetic_fixture");
   return {id,scene,taskDir,config,message,plugins,reasons,mode:config.mode,configHash:sha(fs.readFileSync(path.join(taskDir,"config.json"))),taskHash:sha(fs.readFileSync(path.join(taskDir,"task.md")))};
  });
 });
}
if(process.argv[1]?.endsWith("business-plan.mjs")){
 const a=plan();
 console.log("计划",a.length,"不重复",new Set(a.map(t=>t.id)).size,"常驻",a.filter(t=>t.mode==="always-on").length);
 for(const f of new Set(a.flatMap(t=>t.reasons)))console.log(f,a.filter(t=>t.reasons.includes(f)).map(t=>t.id).join(" "));
 console.log("多轮变量",a.filter(t=>/\$\{|\{\{|\[\[/.test(t.message)).map(t=>t.id));
}
