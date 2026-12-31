import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {digest} from "./quality.js";
import {
  FileAccessError, FILE_MAX_BYTES, WRITE_MAX_BYTES, isSensitiveReadPath,
  listFiles, planTextWrite, readTextFile, stripRedundantRootPrefix, type FileEntry,
} from "./fs-tools.js";

type Version = { bytes: Buffer; mode: number; id: string };
type Draft = { name: string; original?: Version; bytes: Buffer; appendOnly:boolean };
const key = (s:string) => process.platform==="win32" ? s.toLowerCase() : s;
const conflict = () => new FileAccessError("工作区文件或目录已改变，请重新核对版本");
const identity = (s:fs.Stats) => [s.dev,s.ino,s.mtimeMs,s.size,s.mode].join(":");
const same = (a?:Version,b?:Version) => !a || !b ? a===b : a.id===b.id && a.bytes.equals(b.bytes);

// Owned by the parent for just one background attempt. No shadow directory,
// IPC access to the map, or reuse of a previous attempt's unverified bytes.
export class RunDrafts {
  private readonly files = new Map<string,Draft>();
  private readonly reads = new Map<string,string|null>();
  private readonly groupVersions = new Map<string,{id:string;hash:string}|undefined>();
  private pair?:{paths:string[];prior:Map<string,string>};
  private pairConflict=false;
  private readonly extended = new Map<string,string>();
  private extraChars=18_000;
  private readonly root:string;
  private closed=false;
  private published=false;
  private incomplete:string[]=[];
  constructor(readonly runId:string, root:string) {
    this.root=fs.realpathSync(root);
  }

  get size() {return this.files.size;}
  staged(name:string){return this.files.has(key(name));}
  get unresolved() {return [...this.incomplete];}
  assertOwner(root:string,runId?:string) {
    if(this.closed || runId!==this.runId || key(fs.realpathSync(root))!==key(this.root))throw conflict();
  }

  private viewName(relative:string) {
    const raw=relative.trim();
    if(!raw || path.isAbsolute(raw) || /^[a-z]:/i.test(raw) || raw.includes("\0"))return;
    const name=path.relative(this.root,path.resolve(this.root,stripRedundantRootPrefix(this.root,raw)));
    if(path.isAbsolute(name) || name===".." || name.startsWith(".."+path.sep))return;
    return name.split(path.sep).join("/") || ".";
  }

  // A missing parent is allowed while staging. Do not follow symlinks or
  // replace hardlinks. Check again immediately before each publication.
  private target(name:string,createParents=false) {
    if(key(fs.realpathSync(this.root))!==key(this.root))throw conflict();
    const parts=name.split("/");
    let cursor=this.root;
    for(const [i,part] of parts.entries()){
      if(!part||part==="."||part===".."||/[\\:\0]/.test(part)||
        (process.platform==="win32"&&(/[. ]$/.test(part)||/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))))throw conflict();
      cursor=path.join(cursor,part);
      const leaf=i===parts.length-1;
      const stat=fs.lstatSync(cursor,{throwIfNoEntry:false});
      if(stat && (stat.isSymbolicLink() || (leaf ? !stat.isFile()||stat.nlink!==1 : !stat.isDirectory())))throw conflict();
      if(!stat && !leaf && createParents)fs.mkdirSync(cursor);
    }
    return cursor;
  }

  private version(name:string):Version|undefined {
    const file=this.target(name);
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat)return;
    if(stat.size>WRITE_MAX_BYTES)throw new FileAccessError("原文件过大，无法安全暂存与回退");
    const bytes=fs.readFileSync(file);
    if(identity(fs.statSync(file))!==identity(stat))throw conflict();
    return {bytes,id:identity(stat),mode:stat.mode & 0o777};
  }

  // A listing can propose an unused pair, never reserve or overwrite it.
  // Check only metadata for the old series. Listing does not grant read.
  invalidateOutputPair(){
    if(!this.size){
      this.pairConflict=true;
      this.pair=undefined;
    }
  }

  pinOutputPair(root:string,paths:string[],prior:string[]){
    this.assertOwner(root,this.runId);
    if(this.size||paths.length!==2||paths.some(p=>stripRedundantRootPrefix(root,p)!==p||
      fs.lstatSync(this.target(p),{throwIfNoEntry:false})))throw conflict();
    const versions=new Map<string,string>();
    for(const p of prior){
      const s=fs.lstatSync(this.target(p),{throwIfNoEntry:false});
      if(!s?.isFile())throw conflict();
      versions.set(p,identity(s));
    }
    this.pair={paths:[...paths],prior:versions};
    this.pairConflict=false;
  }

  requireOutputPair(root:string,originals:string[],name:string,mode:"append"|"overwrite"){
    this.assertOwner(root,this.runId);
    if(this.pairConflict)throw conflict();
    if(!this.pair){
      if(!originals.includes(name))throw new FileAccessError("另写新版本须先用 list_files 核对两份旧稿。");
      this.pinOutputPair(root,originals,[]);
    }
    if(mode!=="overwrite"||!this.pair?.paths.includes(name)||!this.unchanged())
      throw new FileAccessError("只允许新建本次两份目标或修订本次草稿。请核对目录，不得覆盖旧稿。");
  }

  write(root:string,relative:string,content:string,mode:"append"|"overwrite") {
    this.assertOwner(root,this.runId);
    const {segments,text}=planTextWrite(root,relative,content);
    const name=segments.join("/"), id=key(name);
    if(isSensitiveReadPath(name)||!path.extname(name))throw new FileAccessError("后台只能暂存可安全核验的文本文件");
    const prior=this.files.get(id);
    if(prior && prior.name!==name)throw conflict();
    for(const k of this.files.keys())if(k.startsWith(id+"/")||id.startsWith(k+"/"))throw conflict();
    const original=this.version(name);
    if(this.pair&&(original||!this.pair.paths.includes(name)))throw conflict();
    if(prior && !same(prior.original,original))throw conflict();
    const read=this.reads.get(id);
    if(read===null&&original)throw conflict();
    if(read && (!original||digest(original.bytes)!==read))throw conflict();
    const old=prior?.bytes??original?.bytes;
    const bytes=mode==="append"&&old ? Buffer.concat([old,Buffer.from(text)]) : Buffer.from(text);
    if(bytes.length>WRITE_MAX_BYTES || !Buffer.from(bytes.toString("utf8")).equals(bytes) || bytes.includes(0))
      throw new FileAccessError("草稿超过 512 KB 或含非 UTF-8 文本");
    const total=[...this.files.values()].reduce((n,f)=>n+f.bytes.length,0);
    if((!prior&&this.size>=64)||total-(prior?.bytes.length??0)+bytes.length>2*1024*1024)
      throw new FileAccessError("本次任务暂存容量不足");
    this.files.set(id,{name,original,bytes,appendOnly:mode==="append"&&prior?.appendOnly!==false});
    return {path:name,bytes:bytes.length,mode,created:!old,hash:digest(bytes)};
  }

  read(root:string,relative:string) {
    this.assertOwner(root,this.runId);
    const name=this.viewName(relative);
    const draft=name&&this.files.get(key(name));
    if(!draft){
      const file=readTextFile(root,relative);
      if(!file.truncated)this.reads.set(key(file.path),digest(file.text));
      return {...file,staged:false};
    }
    return {path:draft.name,text:draft.bytes.subarray(0,FILE_MAX_BYTES).toString("utf8"),
      bytes:draft.bytes.length,truncated:draft.bytes.length>FILE_MAX_BYTES,staged:true};
  }

  // All members are named by the server. Validate the entire set before
  // exposing any bytes or adding read guards. An absent file is not an
  // empty file, and it must not silently appear before our first write.
  readGroup(root:string,paths:string[]){
    this.assertOwner(root,this.runId);
    if(this.size||paths.length<2||paths.length>4||new Set(paths.map(key)).size!==paths.length)throw conflict();
    let remaining=16_000;
    const rows=paths.map(name=>{
      if(stripRedundantRootPrefix(this.root,name)!==name||
        isSensitiveReadPath(name)||!/\.(?:md|csv|txt|jsonl?|log|tsv)$/i.test(name))throw conflict();
      const file=this.target(name);
      const stat=fs.lstatSync(file,{throwIfNoEntry:false});
      if(!stat)return {name};
      if(stat.size>Math.min(12_000,remaining)*4)throw new FileAccessError("整组内容过长，请用 path 分别读取");
      const result=readTextFile(root,name);
      if(result.truncated||result.path!==name||result.bytes!==stat.size||
        result.text.includes("\u0000")||Buffer.byteLength(result.text)!==result.bytes)throw conflict();
      remaining-=result.text.length;
      if(result.text.length>12_000||remaining<0)throw new FileAccessError("整组内容过长，请用 path 分别读取");
      return {name,version:identity(stat),text:result.text,hash:digest(result.text),bytes:stat.size};
    });
    for(const row of rows){
      const stat=fs.lstatSync(this.target(row.name),{throwIfNoEntry:false});
      if((stat?identity(stat):undefined)!==row.version)throw conflict();
    }
    for(const row of rows){
      this.reads.set(key(row.name),row.hash??null);
      this.groupVersions.set(row.name,row.version===undefined?undefined:{id:row.version,hash:row.hash});
    }
    return rows;
  }

  // A delta may only refer to an unchanged original observed in this run.
  // The gateway also checks that the whole text was actually returned.
  appendBase(name:string) {
    const id=key(name),draft=this.files.get(id);
    if(this.closed||!draft?.appendOnly||!draft.original||draft.name!==name)return;
    const hash=digest(draft.original.bytes);
    if(this.reads.get(id)===hash&&draft.bytes.subarray(0,draft.original.bytes.length).equals(draft.original.bytes))
      return hash;
  }

  // Spend the extra budget only when it can reveal the entire required
  // input. An identical repeat keeps its own (partial) operation receipt.
  extendInput(name:string,hash:string,chars:number) {
    const id=key(name),extra=chars-12_000;
    if(this.closed||extra<=0||this.files.has(id))return;
    if(this.extended.get(id)===hash)return "repeat";
    if(extra>this.extraChars)return;
    this.extraChars-=extra;
    this.extended.set(id,hash);
    return "full";
  }

  list(root:string,relative:string) {
    this.assertOwner(root,this.runId);
    const dir=this.viewName(relative);
    if(!dir||!this.size)return listFiles(root,relative);
    const prefix=dir==="."?"":dir+"/";
    const virtual=new Map<string,FileEntry>();
    for(const item of this.files.values()){
      if(!key(item.name).startsWith(key(prefix)))continue;
      const [name,...rest]=item.name.slice(prefix.length).split("/");
      if(!name || name.startsWith("."))continue;
      virtual.set(key(name),{name,path:prefix+name,isDir:!!rest.length,bytes:rest.length?0:item.bytes.length});
    }
    if(!virtual.size)return listFiles(root,relative);
    const base=fs.existsSync(path.join(root,dir)) ? listFiles(root,relative) : {entries:[],truncated:false};
    const all=[...base.entries.filter(e=>!virtual.has(key(e.name))),...virtual.values()]
      .sort((a,b)=>Number(b.isDir)-Number(a.isDir)||a.name.localeCompare(b.name));
    return {dir,entries:all.slice(0,60),truncated:base.truncated||all.length>60};
  }

  private priorPairUnchanged(){
    return !this.pair||[...this.pair.prior].every(([p,id])=>identity(fs.lstatSync(this.target(p)))===id);
  }

  unchanged() {
    try{return !this.closed&&this.priorPairUnchanged()&&
      (!this.pair||this.pair.paths.every(p=>!fs.lstatSync(this.target(p),{throwIfNoEntry:false})))&&
      [...this.groupVersions].every(([name,prior])=>{
      const current=this.version(name);
      return prior?current?.id===prior.id&&digest(current.bytes)===prior.hash:current===undefined;
    })&&[...this.files.values()].every(f=>same(f.original,this.version(f.name)));}
    catch{return false;}
  }

  manifest() {
    return [...this.files.values()].map(f=>({path:f.name,hash:digest(f.bytes),bytes:f.bytes.length,created:!f.original}));
  }

  // Some monitors ask to log an irrelevant event without notifying. Only
  // submit the explicitly named log, and only for a real, append-only change.
  silentLog(instruction:string) {
    const [f]=this.files.values();
    if(this.closed||this.size!==1||!f?.appendOnly)return;
    if(!/记录|记一行|记入|台账|归档|日志|\b(?:log|record|journal)\b/i.test(instruction)||
       !/忽略|跳过|低相关|不(?:单独)?(?:发|告警|通知|提醒|推送)|未命中|\b(?:skip|ignore|silent|irrelevant)\b/i.test(instruction))return;
    const names=instruction.replace(/\\/g,"/").match(/[\p{L}\d_./-]+\.(?:md|txt|csv|log|jsonl|tsv)(?![\w./-])/giu);
    if(!names?.includes(f.name))return;
    const priorBytes=f.original?.bytes.length??0;
    const delta=f.bytes.subarray(priorBytes);
    if(!delta.toString("utf8").trim())return;
    return {tool:"silent_log",path:f.name,priorBytes,addedBytes:delta.length,addedHash:digest(delta)};
  }

  // After independent approval the parent may retain a single verbatim
  // line of an append. It cannot add new text or modify the original bytes.
  keepReviewedLine(proof:import("./silent-record.js").SilentRow) {
    const f=this.files.get(key(proof.path));
    if(this.size!==1||!f?.original||!this.appendBase(proof.path)||!this.unchanged()||
       f.original.bytes.length!==proof.priorBytes||digest(f.bytes)!==proof.before)throw conflict();
    const raw=f.bytes.subarray(proof.priorBytes).toString("utf8");
    const lines=raw.split(/\r?\n/).filter(r=>r.trim());
    const row=lines[proof.row-1];
    if(!row||lines.length!==proof.lines||lines.length<2||/[\r\u2028\u2029]/u.test(row))throw conflict();
    const eol=raw.includes("\r\n")?"\r\n":"\n";
    const addition=Buffer.from((f.original.bytes.at(-1)===10?"":eol)+row+eol);
    const bytes=Buffer.concat([f.original.bytes,addition]);
    if(bytes.length>=f.bytes.length||digest(bytes)!==proof.after||digest(addition)!==proof.addedHash)throw conflict();
    f.bytes=bytes;
  }

  // Parent-only. The reviewed proposal never goes through a whole-file
  // write tool. Check the original bytes again, even for an empty ledger.
  keepReviewedText(proof:import("./append-text.js").AppendText,text:string) {
    const f=this.files.get(key(proof.path)),next=Buffer.from(text);
    if(this.size!==1||!f?.original||this.appendBase(proof.path)!==proof.prior||!this.unchanged()||
       f.original.bytes.length!==proof.priorBytes||digest(f.bytes)!==proof.before||digest(next)!==proof.after||
       next.length>WRITE_MAX_BYTES||next.length<=proof.priorBytes||next.includes(0)||
       !next.subarray(0,proof.priorBytes).equals(f.original.bytes))throw conflict();
    f.bytes=next;
  }

  // Publish each complete file from the same directory. A new filename is
  // claimed exclusively. An existing file is replaced only after a fresh
  // version check. This is not a filesystem-wide atomic transaction.
  private replace(name:string,before:Version|undefined,bytes:Buffer) {
    const file=this.target(name,true);
    if(before)fs.accessSync(file,fs.constants.W_OK);
    const temp=path.join(path.dirname(file),".heron-"+randomUUID()+".tmp");
    const fd=fs.openSync(temp,"wx",before?.mode??0o600);
    try{
      try{fs.writeFileSync(fd,bytes);}finally{fs.closeSync(fd);}
      if(!same(before,this.version(name)))throw conflict();
      if(before)fs.renameSync(temp,file);
      else fs.linkSync(temp,file);
    }finally{
      try{fs.unlinkSync(temp);}catch(e){
        if((e as NodeJS.ErrnoException).code!=="ENOENT"){
          this.incomplete.push(name);
          throw e;
        }
      }
    }
  }

  commit(expected:Record<string,string>,allowed:()=>boolean,confirm:()=>void) {
    if(this.closed||!this.size||!this.unchanged()||!allowed())throw conflict();
    if(this.pair&&(this.size!==2||!this.pair.paths.every(p=>this.staged(p))))throw conflict();
    for(const f of this.files.values()){
      if(!Object.hasOwn(expected,f.name)||!Buffer.from(expected[f.name]).equals(f.bytes))throw conflict();
    }
    const applied=new Map<Draft,Version|undefined>();
    try{
      for(const f of this.files.values()){
        if(!allowed())throw conflict();
        this.replace(f.name,f.original,f.bytes);
        applied.set(f,undefined);
        const now=this.version(f.name);
        if(!now?.bytes.equals(f.bytes))throw conflict();
        applied.set(f,now);
      }
      if(!allowed()||!this.priorPairUnchanged()||[...applied].some(([f,v])=>!same(v,this.version(f.name))))throw conflict();
      confirm();
      this.published=true;
      this.closed=true;
    }catch(error){
      for(const [f,v] of [...applied].reverse()){
        try{
          if(!v||!same(v,this.version(f.name)))throw conflict();
          if(f.original)this.replace(f.name,v,f.original.bytes);
          else fs.unlinkSync(this.target(f.name));
        }catch{this.incomplete.push(f.name);}
      }
      this.closed=true;
      throw error;
    }
  }

  discard() {
    const discarded=!this.published;
    this.closed=true;
    this.reads.clear();
    this.groupVersions.clear();
    this.pair=undefined;
    this.extended.clear();
    this.files.clear();
    return discarded;
  }
}
