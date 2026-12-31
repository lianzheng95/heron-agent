import {digest,type Contract,type Receipt} from "./quality.js";
import {isSensitiveReadPath,listFiles,type FileEntry} from "./fs-tools.js";

type Spec=Pick<Contract,"goal"|"executionDate"|"inputs"|"outputs">;
export type VersionedOutput={original:string;actual:string;version:number;listingIndex:number;writeIndex:number};

// A single, dated deliverable can carry its own collision rule. Only bind
// the rule to the preceding output in the same sentence. An example about
// another file, or a general ban on overwriting, gives no naming authority.
function requestsNewDatedFile(c:Spec) {
  if(c.outputs.length!==1||!c.executionDate||c.inputs.includes(c.outputs[0]))return false;
  if(/后缀|另存为|重命名为|版本号|新文件名|(?:不要|不许|不得|禁止|不可|不允许|请勿|无需|不能|不必)[^，。；\n]{0,10}(?:另起|另写|新建|改名)|(?:文件名|路径)(?:为|不变|必须|不许)|(?:跳过|停止|终止|不再生成)/.test(c.goal))return false;
  const target=c.outputs[0];
  const normalized=c.goal.replace(/<YYYY-MM-DD>|\{YYYY-MM-DD\}|YYYY-MM-DD/gi,c.executionDate);
  return normalized.split(/[。；\n]/u).some(line=>{
    const index=line.indexOf(target);
    if(index<0||!/^(?!.*(?:示例|举例|不要写|禁止写|不得写)).*(?:写入|保存到|生成|输出到)\s*[\x60"'“]?$/.test(line.slice(0,index)))return false;
    const tail=line.slice(index+target.length);
    const rest=tail.replace(/^[\x60"'”）)]?[\s（(，,：:]+/,"");
    if(rest===tail)return false;
    // Only the date definition can intervene. An input file or a negative
    // condition would refer to a different collision.
    const condition=rest.replace(/^\d{4}-\d\d-\d\d\s*(?:为|指|是)\s*(?:本地|北京|上海|执行)?(?:当天|当日)日期[，,]\s*/,"");
    return /^(?:文件已存在时|同名文件已存在时|若文件已存在则|如同名文件已存在则)(?:另起|另建|另写)(?:当日|当天|同日)新文件[，,、]\s*不覆盖[、，,]\s*不删除历史版本(?=$|[，,）)\s])/.test(condition);
  });
}

// The declaration and protection must refer to the same two dated files.
// "Keep previous weeks" alone says nothing about a collision today.
function preservesPair(c:Spec){
  if(!c.executionDate||c.outputs.length!==2||!c.outputs.every(p=>
    /^(?:[\p{L}\d_-]+\/)+[\p{L}\d_-]+\.(?:md|csv|txt)$/iu.test(p)&&p.length<=176&&
    p.slice(p.lastIndexOf("/")+1).includes(c.executionDate!)&&!isSensitiveReadPath(p)&&
    !c.inputs.some(v=>v.toLowerCase()===p.toLowerCase())))return false;
  const [a,b]=c.outputs,dir=(p:string)=>p.slice(0,p.lastIndexOf("/"));
  if(dir(a)!==dir(b)||a.toLowerCase()===b.toLowerCase()||
    /后缀|另存|重命名|版本号|文件名|指定路径|路径不变|路径仅|严格按|追加|跳过|沿用|复用|无需再写|不再生成|停止|原样返回|示例|假设|例如|禁止新建|不要新建|不得新建|只读|不得另|禁止另|不要另|只允许写|备份|归档|改名|^\s*>|\x60{3}/m.test(c.goal))return false;
  const line=c.goal.replace(/<YYYY-MM-DD>|\{YYYY-MM-DD\}|YYYY-MM-DD/gi,c.executionDate)
    .replace(/[\x60“”]/g,"").replace(/\s+/g,"");
  const declaration=/^(?:生成「[^。；]{1,64}」[，,])?(?:输出|写入|生成|交付)(?:两|2)(?:份|个)文件[：:]/.exec(line);
  if(!declaration)return false;
  const tail=line.slice(declaration[0].length);
  const pair=[a+"与"+b,a+"和"+b,a+"、"+b].find(s=>tail.startsWith(s));
  if(!pair)return false;
  const rule=tail.slice(pair.length).replace(/^[（(]\d{4}-\d\d-\d\d(?:为|指|是)(?:当天|当日|执行日)日期[）)]/,"");
  return /^[。；，,](?:已有同名(?:或更早的)?文件保留|同名文件(?:必须)?保留|保留已有同名文件)[，,]不覆盖[、，,]不删除历史版本(?:[。；（(]|$)/.test(rule);
}

// Only a complete, unambiguous series in a single directory can suggest
// the next pair. Do not guess at gaps, renamed copies, or one-sided history.
export function nextOutputPair(c:Spec,listing:{dir:string;entries:FileEntry[];truncated:boolean}){
  if(versionPolicy(c)!=="pair"||listing.truncated||listing.entries.length>58||
     listing.dir!==c.outputs[0].slice(0,c.outputs[0].lastIndexOf("/")))return;
  const entries=new Map(listing.entries.map(e=>[e.path,e]));
  const prior:string[]=[];
  for(let version=1;version<=31;version++){
    const paths=c.outputs.map(p=>version===1?p:p.slice(0,p.lastIndexOf("."))+"-"+version+p.slice(p.lastIndexOf(".")));
    if(paths.some(p=>entries.get(p)?.isDir))return;
    if(paths.every(p=>entries.has(p))){prior.push(...paths);continue;}
    if(paths.some(p=>entries.has(p)))return;
    for(const p of c.outputs){
      const dot=p.lastIndexOf("."),stem=p.slice(0,dot).toLowerCase(),ext=p.slice(dot).toLowerCase();
      if(listing.entries.some(e=>{
        const s=e.path.toLowerCase();
        return !prior.includes(e.path)&&s.startsWith(stem)&&s.endsWith(ext);
      }))return;
    }
    if(paths.some(p=>c.inputs.some(f=>p.toLowerCase()===f.toLowerCase())))return;
    return {paths,prior,version};
  }
}

// Limit resolution to a dated output and an explicit same-day preservation
// rule. Plain "keep history" may only refer to other days. Unknown naming
// conventions and exact-name constraints keep the literal file requirement.
export function versionPolicy(c:Spec) {
  const goal=c.goal;
  if(!c.executionDate||!/^\d{4}-\d\d-\d\d$/.test(c.executionDate)||
    !c.outputs.some(p=>p.includes(c.executionDate!))||
    /(?:不(?:用|必|要|得)?|无需|禁止|请勿)\s*保留|固定文件名|(?:文件名|路径)(?:固定|必须|只能|不得)|(?:不要|不得|禁止|不可|不允许|请勿|无需|不能)[^，。；\n]{0,8}(?:另存|改名|改动文件名|增加后缀|加后缀|重命名)|(?:仅|只)(?:能|允许)?(?:覆盖|写入)|(?:必须|直接|需要|允许|可以)覆盖/.test(goal))return;
  if(/(?:同日|已存在|已有|重跑)[^。；\n]{0,36}(?:跳过|直接返回|终止|无需再写|停止|不再(?:写|生成|保存))|(?:不得|不要|禁止|不可|不允许|请勿)[^。；\n]{0,8}(?:改动路径|另建|新建|序号|编号|副本|变更文件名)/.test(goal))return;
  if(requestsNewDatedFile(c))return "number-or-v";
  if(preservesPair(c))return "pair";
  if(!/保留(?:历史|旧|既有)版本/.test(goal)||!/不(?:得|要|可|能)?覆盖(?:旧|已|既有|历史|原)/.test(goal))return;
  if(/同日(?:文件)?(?:已)?存在[^，。；\n]{0,12}文件名(?:追加|加)\s*-2\s*等后缀/.test(goal))return "number";
  if(/同日(?:重复|再次|多次)(?:执行|运行)(?:时)?不(?:得|要|可|能)?覆盖(?:旧|已|原)/.test(goal)&&
     !/后缀|另存为|重命名为|版本号(?:为|用|格式)/.test(goal))return "number-or-v";
}

function series(original:string,actual:string,version:number){
  const dot=original.lastIndexOf("."),stem=original.slice(0,dot),ext=original.slice(dot);
  const join=actual.startsWith(stem+"-v")?"-v":"-";
  const name=(n:number)=>n===1?original:stem+join+n+ext;
  return {name,prior:Array.from({length:version-1},(_,i)=>name(i+1))};
}

export function outputVersions(c:Spec,receipts:Receipt[],stage:string|undefined) {
  const resolved:VersionedOutput[]=[],unsafe:string[]=[];
  const policy=stage==="execution"?versionPolicy(c):undefined;
  if(!policy)return {resolved,unsafe};
  const first=new Map<string,number>();
  const listings:{index:number;hashes:Set<string>}[]=[];
  for(const [i,r] of receipts.entries()){
    if(r.status!=="ok")continue;
    if(r.tool==="list_files"&&r.listedPathHashes?.length)
      listings.push({index:i+1,hashes:new Set(r.listedPathHashes)});
    if(r.tool==="write_file"&&r.path&&!first.has(r.path))first.set(r.path,i+1);
  }
  for(const original of c.outputs){
    const dot=original.lastIndexOf(".");
    if(dot<=0||!/\.(?:md|txt|csv|html|json)$/i.test(original)||c.inputs.includes(original))continue;
    const stem=original.slice(0,dot),ext=original.slice(dot);
    if(!stem.slice(stem.lastIndexOf("/")+1).includes(c.executionDate!))continue;
    const alternatives:VersionedOutput[]=[];
    let variants=0;
    for(const [actual,idx] of first){
      const initial=receipts[idx-1];
      if(actual===original){
        if(initial.created!==true)unsafe.push(actual);
        continue;
      }
      if(!actual.startsWith(stem+"-")||!actual.endsWith(ext))continue;
      const suffix=actual.slice(stem.length,-ext.length);
      const match=/^-(v?)([1-9]\d?)$/.exec(suffix);
      if(!match||Number(match[2])<2||c.inputs.includes(actual)||c.outputs.includes(actual))continue;
      variants++;
      if(initial.created!==true){unsafe.push(actual);continue;}
      if((policy!=="number-or-v"&&match[1])||initial.writeMode!=="overwrite")continue;
      const version=Number(match[2]);
      if(version>61||receipts.some(r=>r.tool==="write_file"&&r.status==="ok"&&r.path===actual&&r.writeMode!=="overwrite"))continue;
      // Require the whole preceding sequence in one earlier gateway listing.
      // Text supplied by a model, a filename, or another tool cannot attest it.
      const candidates=listings.filter(l=>l.index<idx&&l.hashes.has(digest(original)));
      const proof=candidates.at(-1);
      if(!proof||proof.hashes.has(digest(actual)))continue;
      const {prior,name}=series(original,actual,version);
      if(prior.some(previous=>!proof.hashes.has(digest(previous))||first.has(previous)))continue;
      // A vacant lower number in an existing series is ambiguous.
      let later=false;
      for(let n=version+1;n<=99;n++)if(proof.hashes.has(digest(name(n)))){later=true;break;}
      if(!later)alternatives.push({original,actual,version,listingIndex:proof.index,writeIndex:idx});
    }
    if(!first.has(original)&&variants===1&&alternatives.length===1)resolved.push(alternatives[0]);
  }
  if(new Set(resolved.map(v=>v.version)).size>1)resolved.length=0;
  if(policy==="pair"){
    const matched=resolved.length===2&&resolved[0].listingIndex===resolved[1].listingIndex;
    if(!matched)resolved.length=0;
    for(const [name,i] of first){
      const row=receipts[i-1];
      if(!unsafe.includes(name)&&(!row.created||!row.staged||row.writeMode!=="overwrite"||
        !c.outputs.includes(name)&&!resolved.some(v=>v.actual===name)))unsafe.push(name);
    }
  }
  return {resolved,unsafe};
}

// The new output may not be used as proof that the old one survived.
export function originalsPresent(root:string,versions:VersionedOutput[]){
  try{
    return versions.every(({original,actual,version})=>{
      const slash=original.lastIndexOf("/");
      const dir=slash<0?".":original.slice(0,slash);
      const names=new Set(listFiles(root,dir).entries.filter(f=>!f.isDir).map(f=>f.path));
      return series(original,actual,version).prior.every(name=>names.has(name));
    });
  }catch{return false;}
}
