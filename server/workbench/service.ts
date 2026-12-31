import { revokeSkydive } from "../skydive.js";
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { nowIso, uid } from "../clock.js";
import {appendEvidence,clean,digest,evidence,getContract,type Contract} from "../quality.js";
import {redactSystemPromptLeak} from "../redact.js";
import {requestedMarkdown,type MarkdownDelivery,type SavedMarkdown} from "./reply-request.js";
import type { Store } from "../store.js";
import type { Task } from "../types.js";
import {
  findScenario,
  getWorkbenchCatalog,
  normalizeSkillIds,
} from "./catalog.js";
import { artifactKindInfo, generateArtifact, specFromMarkdown } from "./artifacts.js";
import { workbenchBrief } from "./brief.js";
import { buildWorkbenchChatContext, hasExplicitLayout } from "./prompt.js";
import type {
  CreateWorkbenchInput,
  Workbench,
  WorkbenchArtifact,
  WorkbenchArtifactKind,
  WorkbenchCatalog,
  WorkbenchDetail,
  WorkbenchRun,
  WorkbenchScenario,
  WorkbenchSummary,
} from "./types.js";

interface WorkbenchRow {
  id: string;
  name: string;
  scenario_id: string;
  instructions: string;
  skill_ids_json: string;
  plugin_ids_json: string | null;
  chat_session_id: string | null;
  workspace_dir: string | null;
  pinned: number;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  workbench_id: string;
  task_id: string;
  prompt: string;
  skill_ids_json: string;
  created_at: string;
}

interface ArtifactRow {
  id: string;
  workbench_id: string;
  run_id: string | null;
  task_id: string | null;
  name: string;
  kind: string;
  mime: string;
  size: number;
  path: string;
  source: string;
  created_at: string;
}

function parseIds(raw: string | null | undefined): string[] {
  try {
    const value = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

function selectedPlugins(input: unknown, scenario?: WorkbenchScenario) {
  if (!scenario || !Array.isArray(input) || input.some(id => typeof id !== "string" || !scenario.pluginIds.includes(id)))
    throw new Error("插件选择超出工作台场景范围");
  return scenario.pluginIds.filter(id => input.includes(id));
}

export function scenarioFor(workbench: Workbench) {
  const preset = findScenario(workbench.scenarioId);
  if (!preset || !workbench.pluginIds) return preset;
  return {...preset, pluginIds: preset.pluginIds.filter(id => workbench.pluginIds!.includes(id))};
}

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\u0000/g, "").trim().slice(0, max) : "";
}

const MAX_WORKBENCHES = 100;
const MAX_INSTRUCTIONS = 8_000;
const MAX_RUN_PROMPT = 8_000;
const MAX_ARTIFACTS = 500;
const MAX_ACTIVE_RUNS = 5;

export class WorkbenchService {
  private readonly store: Store;
  private readonly fileRoot: string;

  constructor(store: Store) {
    this.store = store;
    this.fileRoot = path.join(store.dir, "workbench-files");
  }

  customSkillsAsWorkbenchSkills() {
    return this.store
      .listCustomSkills()
      .filter((s) => s.enabled)
      .map((s) => ({
        id: s.id,
        name: s.name,
        icon: s.origin === "evolution" ? "🧬" : "✨",
        description: s.summary,
        prompt: s.instructions,
        custom: true,
      }));
  }

  catalog(): WorkbenchCatalog {
    const base = getWorkbenchCatalog();
    return {
      ...base,
      skills: [...this.customSkillsAsWorkbenchSkills(), ...base.skills],
    };
  }

  list(): WorkbenchSummary[] {
    const rows = this.store.db.all<
      WorkbenchRow & { artifact_count: number; run_count: number; last_artifact_at: string | null }
    >(
      `SELECT w.*,
              (SELECT COUNT(*) FROM workbench_artifacts a WHERE a.workbench_id = w.id) AS artifact_count,
              (SELECT COUNT(*) FROM workbench_runs r WHERE r.workbench_id = w.id) AS run_count,
              (SELECT MAX(a.created_at) FROM workbench_artifacts a WHERE a.workbench_id = w.id) AS last_artifact_at
         FROM workbenches w
        ORDER BY w.pinned DESC, w.updated_at DESC
        LIMIT 200`,
    );
    return rows.map((row) => {
      const workbench = this.mapWorkbench(row);
      const lastRun = this.store.db.get<{ status: string }>(
        `SELECT t.status
           FROM workbench_runs r JOIN tasks t ON t.id = r.task_id
          WHERE r.workbench_id = ?
          ORDER BY r.created_at DESC LIMIT 1`,
        row.id,
      );
      return {
        ...workbench,
        artifactCount: Number(row.artifact_count ?? 0),
        runCount: Number(row.run_count ?? 0),
        lastRunStatus: lastRun?.status,
        lastArtifactAt: row.last_artifact_at ?? undefined,
      };
    });
  }

  get(id: string): Workbench | undefined {
    const row = this.store.db.get<WorkbenchRow>("SELECT * FROM workbenches WHERE id = ?", id);
    return row ? this.mapWorkbench(row) : undefined;
  }

  detail(id: string): WorkbenchDetail | undefined {
    const current = this.get(id);
    if (!current) return undefined;
    // Old workbenches (schema v16) had no conversation; create one on first
    // open so every workbench always has a stable, dedicated chat session.
    const session = this.ensureChatSession(id);
    const workbench = session ? this.get(id) : current;
    if (!workbench) return undefined;
    const scenario = scenarioFor(workbench);
    if (!scenario) return undefined;
    return {
      workbench,
      scenario,
      runs: this.listRuns(id),
      artifacts: this.listArtifacts(id),
    };
  }

  /** Create the dedicated chat session for a workbench if it does not exist. */
  ensureChatSession(workbenchId: string): { id: string } | undefined {
    const workbench = this.get(workbenchId);
    if (!workbench) return undefined;
    if (workbench.chatSessionId) {
      const existing = this.store.getChatSession(workbench.chatSessionId);
      if (existing) return existing;
    }
    const session = this.store.createChatSession(workbench.name, {
      workspaceDir: workbench.workspaceDir,
    });
    this.store.db.run(
      "UPDATE workbenches SET chat_session_id = ?, updated_at = ? WHERE id = ?",
      session.id,
      nowIso(),
      workbenchId,
    );
    return session;
  }

  /** Resolve the role from persisted ownership, including a fork or a resumed turn. */
  forSession(sessionId?: string, request?: string) {
    const seen = new Set<string>();
    while (sessionId && !seen.has(sessionId)) {
      seen.add(sessionId);
      const session = this.store.getChatSession(sessionId);
      const owner = session?.workbenchId ?? (session?.parentSessionId && this.store.forkWorkbenchId(sessionId));
      if (owner) {
        const binding = this.chatContext(owner, request);
        if (!binding) throw new Error("无法确定工作台能力范围");
        return binding;
      }
      sessionId = session?.parentSessionId;
    }
    return undefined;
  }

  forTask(task: Task) {
    const monitor = task.monitorId ? this.store.getMonitor(task.monitorId) : undefined;
    const schedule = task.scheduleId ? this.store.getSchedule(task.scheduleId) : undefined;
    const tags = [task.provenanceTags, monitor?.provenanceTags, schedule?.provenanceTags]
      .find(list => list?.includes("workbench"));
    // Never use an incoming event's title or body to select output defaults.
    const request = task.instruction || monitor?.intent || schedule?.instruction;
    if (!tags) return this.forSession(task.originChatSessionId ?? monitor?.originChatSessionId ?? schedule?.originChatSessionId, request);
    const index = tags.indexOf("workbench");
    const workbench = this.get(tags[index + 1]);
    if (!workbench || workbench.scenarioId !== tags[index + 2]) throw new Error("工作台已删除或范围不匹配，任务已停止");
    let runSkills: string[] | undefined;
    if (tags.includes("workbench:request")) {
      if (task.triggerKind !== "manual" || task.monitorId || task.scheduleId)
        throw new Error("工作台任务类型不匹配");
      const rows = this.store.db.all<RunRow>(
        "SELECT * FROM workbench_runs WHERE workbench_id = ? AND task_id = ? LIMIT 2",
        workbench.id, task.id,
      );
      if (rows.length !== 1 || !task.instruction || rows[0].prompt !== task.instruction)
        throw new Error("工作台任务与原始请求不匹配");
      runSkills = parseIds(rows[0].skill_ids_json);
    }
    const binding = this.chatContext(workbench.id, request, runSkills);
    if (!binding) throw new Error("无法确定工作台能力范围");
    return binding;
  }

  chatContext(workbenchId: string, request?: string, runSkills?: string[]) {
    const sessionId = this.ensureChatSession(workbenchId)?.id;
    const workbench = sessionId && this.get(workbenchId);
    const scenario = workbench && scenarioFor(workbench);
    if (!sessionId || !workbench || !scenario) return undefined;
    const constrained = workbenchBrief(request)?.kind === "material" || hasExplicitLayout(request);
    const extraSkills = this.customSkillsAsWorkbenchSkills();
    // Explicit restrictions from configured instructions used to travel with
    // the brief. Preserve them as a ceiling without including layout defaults.
    const manualRules = runSkills && [workbench.instructions,
      ...extraSkills.filter(s => runSkills.includes(s.id)).map(s => s.prompt)].join("\n");
    const role = { constrained, workbench, scenario, skillIds: runSkills ?? workbench.skillIds, extraSkills };
    return {
      sessionId,
      workbench,
      scenario,
      constrained,
      manualRules,
      context: buildWorkbenchChatContext(role),
      scheduleContext: () => buildWorkbenchChatContext({...role, scheduled:true,
        useDefaults:/(?:^|[。！？；，,\n])\s*(?:请)?(?:照常使用工作台模板|使用默认格式)(?=$|[。！？；，,\n])/.test(request ?? "")}),
    };
  }

  private resolveAllowedSkillIds(input: unknown, fallback: string[]): string[] {
    const customIds = new Set(this.customSkillsAsWorkbenchSkills().map((s) => s.id));
    if (!Array.isArray(input)) return fallback;
    const builtins = normalizeSkillIds(input, []);
    const customs = input.map((v) => String(v)).filter((id) => customIds.has(id));
    const merged = [...new Set([...customs, ...builtins])].slice(0, 12);
    return merged;
  }

  create(input: CreateWorkbenchInput): Workbench {
    const scenario = findScenario(cleanText(input.scenarioId, 80));
    if (!scenario) throw new Error("未知的工作台场景");
    const count = Number(this.store.db.get<{ count: number }>("SELECT COUNT(*) AS count FROM workbenches")?.count ?? 0);
    if (count >= MAX_WORKBENCHES) throw new Error(`最多创建 ${MAX_WORKBENCHES} 个工作台`);
    const name = cleanText(input.name, 80) || scenario.name;
    const instructions = cleanText(input.instructions, MAX_INSTRUCTIONS) || scenario.instructions;
    const skillIds = this.resolveAllowedSkillIds(input.skillIds, scenario.skillIds);
    const pluginIds = input.pluginIds === undefined ? null : JSON.stringify(selectedPlugins(input.pluginIds,scenario));
    const workspaceDir = cleanText(input.workspaceDir, 500) || undefined;
    const id = uid("wb");
    const now = nowIso();
    const session = this.store.createChatSession(name, { workspaceDir });
    try {
      this.store.db.run(
        `INSERT INTO workbenches (id, name, scenario_id, instructions, skill_ids_json, plugin_ids_json, chat_session_id, workspace_dir, pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        id,
        name,
        scenario.id,
        instructions,
        JSON.stringify(skillIds),
        pluginIds,
        session.id,
        session.workspaceDir ?? workspaceDir ?? null,
        now,
        now,
      );
    } catch (error) {
      this.store.deleteChatSession(session.id);
      throw error;
    }
    const created = this.get(id);
    if (!created) throw new Error("工作台创建失败");
    return created;
  }

  update(
    id: string,
    patch: { name?: unknown; instructions?: unknown; skillIds?: unknown; pluginIds?: unknown; pinned?: unknown; workspaceDir?: unknown },
  ): Workbench {
    const current = this.get(id);
    if (!current) throw new Error("工作台不存在");
    const scenario = findScenario(current.scenarioId);
    const name = patch.name === undefined ? current.name : cleanText(patch.name, 80) || current.name;
    const instructions =
      patch.instructions === undefined
        ? current.instructions
        : cleanText(patch.instructions, MAX_INSTRUCTIONS) || scenario?.instructions || "";
    const skillIds =
      patch.skillIds === undefined
        ? current.skillIds
        : this.resolveAllowedSkillIds(patch.skillIds, scenario?.skillIds ?? current.skillIds);
    const pluginIds = patch.pluginIds === undefined ? current.pluginIds : selectedPlugins(patch.pluginIds,scenario);
    const pinned = patch.pinned === undefined ? (current.pinned ? 1 : 0) : patch.pinned ? 1 : 0;
    const workspaceDir =
      patch.workspaceDir === undefined
        ? (current.workspaceDir ?? null)
        : (cleanText(patch.workspaceDir, 500) || null);
    this.store.db.run(
      "UPDATE workbenches SET name = ?, instructions = ?, skill_ids_json = ?, plugin_ids_json = ?, workspace_dir = ?, pinned = ?, updated_at = ? WHERE id = ?",
      name,
      instructions,
      JSON.stringify(skillIds),
      pluginIds ? JSON.stringify(pluginIds) : null,
      workspaceDir,
      pinned,
      nowIso(),
      id,
    );
    if (current.scenarioId === "always-on" && pluginIds && !pluginIds.includes("skydive")) revokeSkydive(this.store,id);
    const updated = this.get(id);
    if (!updated) throw new Error("工作台更新失败");
    if (updated.chatSessionId && updated.name !== current.name) {
      this.store.renameChatSession(updated.chatSessionId, updated.name);
    }
    if (updated.chatSessionId && workspaceDir) {
      this.store.setChatSessionWorkspace(updated.chatSessionId, workspaceDir);
    }
    return updated;
  }

  duplicate(id: string): Workbench {
    const source = this.get(id);
    if (!source) throw new Error("工作台不存在");
    const scenario = findScenario(source.scenarioId);
    if (!scenario) throw new Error("工作台场景不存在");
    return this.create({
      scenarioId: scenario.id,
      name: `${source.name} 副本`.slice(0, 80),
      instructions: source.instructions,
      skillIds: source.skillIds,
      pluginIds: source.pluginIds,
      workspaceDir: source.workspaceDir,
    });
  }

  remove(id: string): boolean {
    const existing = this.get(id);
    if (!existing) return false;
    const dir = this.workbenchDir(id);
    this.store.db.transaction(() => {
      // Preserve history, but do not keep firing jobs that have lost their
      // owner. Shared feeds and other workbenches remain active.
      const belongs = (row: {provenanceTags?: string[]; originChatSessionId?: string}) => {
        const tags = row.provenanceTags ?? [];
        const mark = tags.indexOf("workbench");
        return mark >= 0 ? tags[mark+1] === id :
          !!row.originChatSessionId && this.store.workbenchSessionActive(row.originChatSessionId,id);
      };
      for (const monitor of this.store.listMonitors()) {
        if (monitor.enabled && belongs(monitor)) this.store.updateMonitor(monitor.id,{enabled:false});
      }
      for (const schedule of this.store.listSchedules()) {
        if (schedule.enabled && belongs(schedule)) this.store.setScheduleEnabled(schedule.id,false);
      }
      if (existing.scenarioId === "always-on") revokeSkydive(this.store,id);
      this.store.db.run("DELETE FROM workbench_artifacts WHERE workbench_id = ?", id);
      this.store.db.run("DELETE FROM workbench_runs WHERE workbench_id = ?", id);
      this.store.db.run("DELETE FROM workbenches WHERE id = ?", id);
      if (existing.chatSessionId) this.store.deleteChatSession(existing.chatSessionId);
    });
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A locked file must not make the DB row undeletable; the next cleanup retries.
    }
    return true;
  }

  listRuns(workbenchId: string): WorkbenchRun[] {
    const rows = this.store.db.all<RunRow>(
      "SELECT * FROM workbench_runs WHERE workbench_id = ? ORDER BY created_at DESC LIMIT 50",
      workbenchId,
    );
    return rows.map((row) => this.mapRun(row));
  }

  getRun(workbenchId: string, runId: string): WorkbenchRun | undefined {
    const row = this.store.db.get<RunRow>(
      "SELECT * FROM workbench_runs WHERE id = ? AND workbench_id = ?",
      runId,
      workbenchId,
    );
    return row ? this.mapRun(row) : undefined;
  }

  createRun(workbenchId: string, input: { prompt: string; skillIds: string[]; taskId: string }): WorkbenchRun {
    const id = uid("wbr");
    this.store.db.run(
      `INSERT INTO workbench_runs (id, workbench_id, task_id, prompt, skill_ids_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      workbenchId,
      input.taskId,
      cleanText(input.prompt, MAX_RUN_PROMPT),
      JSON.stringify(input.skillIds),
      nowIso(),
    );
    const run = this.getRun(workbenchId, id);
    if (!run) throw new Error("任务创建失败");
    return run;
  }

  activeRunCount(workbenchId: string): number {
    const row = this.store.db.get<{ count: number }>(
      `SELECT COUNT(*) AS count
         FROM workbench_runs r JOIN tasks t ON t.id = r.task_id
        WHERE r.workbench_id = ? AND t.status IN ('queued', 'running', 'waiting_user')`,
      workbenchId,
    );
    return Number(row?.count ?? 0);
  }

  // Commit only the final, reviewed Markdown, preserving bytes (including
  // Markdown tables and headings). Generic spec conversion is for manual exports.
  saveReviewedMarkdown(contract:Contract,plan:MarkdownDelivery,answer:string,
                       confirm:(receipt:SavedMarkdown)=>void):SavedMarkdown{
    const {workbenchId}=plan;
    let created:string|undefined;
    try{
      return this.store.db.transaction(()=>{
        const active=getContract(this.store,contract.id);
        const request=active&&requestedMarkdown(active.goal);
        const wb=this.get(workbenchId);
        if(!active?.sessionId||active.runId||active.taskId||active.revision!==contract.revision||
          active.sessionId!==contract.sessionId||!this.store.workbenchSessionActive(active.sessionId,workbenchId)||
          !request||!wb||!findScenario(wb.scenarioId)?.artifactKinds.includes("markdown"))
          throw Error("工作台保存请求已失效");
        const title=cleanText(request.title||wb.name+"总结",120);
        if(!title||plan.title!==title||clean(this.store,title)!==title||!answer.trim()||
          answer!==answer.trim()||clean(this.store,answer)!==answer||redactSystemPromptLeak(answer).leaked)
          throw Error("工作台待保存内容无效");
        const bytes=Buffer.from(answer,"utf8");
        if(bytes.length>25*1024*1024||bytes.toString("utf8")!==answer)throw Error("产物超出范围");
        const hash=digest(bytes);
        const root=fs.realpathSync(this.store.dir);
        const dir=this.workbenchDir(workbenchId);
        for(const folder of [this.fileRoot,dir]){
          if(!fs.existsSync(folder))fs.mkdirSync(folder);
          if(fs.lstatSync(folder).isSymbolicLink()||
            fs.realpathSync(folder)!==path.resolve(root,path.relative(this.store.dir,folder)))throw Error("产物目录无效");
        }
        const previous=evidence(this.store,active).find(e=>e.kind==="artifact"&&e.payload.status==="reply_saved");
        if(previous){
          const p=previous.payload;
          const artifact=this.getArtifact(workbenchId,p.artifactId);
          if(!artifact||artifact.kind!=="markdown"||artifact.source!=="agent"||artifact.name!==title||
            artifact.size!==bytes.length||this.artifactPath(artifact)!==path.join(dir,artifact.id+".md")||
            !fs.lstatSync(this.artifactPath(artifact)).isFile()||
            p.workbenchId!==workbenchId||p.sha256!==hash||p.bytes!==bytes.length||
            !fs.readFileSync(this.artifactPath(artifact)).equals(bytes))throw Error("已有产物版本不符");
          return {workbenchId,title,kind:"markdown",artifactId:artifact.id,bytes:bytes.length,sha256:hash};
        }
        const count=this.store.db.get<{n:number}>("SELECT COUNT(*) AS n FROM workbench_artifacts WHERE workbench_id=?",workbenchId);
        if(!count||count.n>=MAX_ARTIFACTS)throw Error("工作台产物已达上限");
        const artifactId=uid("wba"),file=path.join(dir,artifactId+".md");
        const fd=fs.openSync(file,"wx");
        created=file;
        try{fs.writeFileSync(fd,bytes);}finally{fs.closeSync(fd);}
        this.store.db.run(
          "INSERT INTO workbench_artifacts (id,workbench_id,name,kind,mime,size,path,source,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
          artifactId,workbenchId,title,"markdown",artifactKindInfo("markdown")!.mime,bytes.length,
          path.relative(this.store.dir,file).split(path.sep).join("/"),"agent",nowIso());
        const saved=this.getArtifact(workbenchId,artifactId);
        if(!saved||saved.size!==bytes.length||!fs.readFileSync(this.artifactPath(saved)).equals(bytes))
          throw Error("产物回读不符");
        const receipt:SavedMarkdown={workbenchId,title,kind:"markdown",artifactId,bytes:bytes.length,sha256:hash};
        appendEvidence(this.store,active,"artifact",{status:"reply_saved",...receipt});
        confirm(receipt);
        return receipt;
      });
    }catch(error){
      if(created)try{fs.unlinkSync(created);}catch{/* Only this invocation's exclusive file. */}
      throw error;
    }
  }

  async saveArtifact(input: {
    workbenchId: string;
    kind: WorkbenchArtifactKind;
    title: string;
    spec: unknown;
    source: "manual" | "agent";
    runId?: string;
    taskId?: string;
  }): Promise<WorkbenchArtifact> {
    const workbench = this.get(input.workbenchId);
    if (!workbench) throw new Error("工作台不存在");
    const count = Number(
      this.store.db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM workbench_artifacts WHERE workbench_id = ?",
        input.workbenchId,
      )?.count ?? 0,
    );
    if (count >= MAX_ARTIFACTS) throw new Error(`单个工作台最多保存 ${MAX_ARTIFACTS} 个产物`);
    const title = cleanText(input.title, 120) || "未命名产物";
    const spec = typeof input.spec === "string" ? specFromMarkdown(input.spec, title) : input.spec;
    const generated = await generateArtifact(input.kind, spec, title);
    const info = artifactKindInfo(input.kind);
    if (!info) throw new Error("不支持的产物类型");
    const artifactId = uid("wba");
    const dir = this.workbenchDir(input.workbenchId);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${artifactId}.${generated.ext}`);
    fs.writeFileSync(file, generated.buffer);
    const relative = path.relative(this.store.dir, file).split(path.sep).join("/");
    this.store.db.run(
      `INSERT INTO workbench_artifacts
         (id, workbench_id, run_id, task_id, name, kind, mime, size, path, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      artifactId,
      input.workbenchId,
      input.runId ?? null,
      input.taskId ?? null,
      title,
      input.kind,
      generated.mime,
      generated.buffer.length,
      relative,
      input.source,
      nowIso(),
    );
    const artifact = this.getArtifact(input.workbenchId, artifactId);
    if (!artifact) throw new Error("产物保存失败");
    return artifact;
  }

  listArtifacts(workbenchId: string): WorkbenchArtifact[] {
    const rows = this.store.db.all<ArtifactRow>(
      "SELECT * FROM workbench_artifacts WHERE workbench_id = ? ORDER BY created_at DESC LIMIT 200",
      workbenchId,
    );
    return rows.map((row) => this.mapArtifact(row));
  }

  getArtifact(workbenchId: string, artifactId: string): WorkbenchArtifact | undefined {
    const row = this.store.db.get<ArtifactRow>(
      "SELECT * FROM workbench_artifacts WHERE id = ? AND workbench_id = ?",
      artifactId,
      workbenchId,
    );
    return row ? this.mapArtifact(row) : undefined;
  }

  artifactPath(artifact: WorkbenchArtifact): string {
    const row = this.store.db.get<{ path: string }>("SELECT path FROM workbench_artifacts WHERE id = ?", artifact.id);
    if (!row) throw new Error("产物不存在");
    const absolute = path.resolve(this.store.dir, row.path);
    const root = path.resolve(this.fileRoot) + path.sep;
    if (!absolute.startsWith(root)) throw new Error("产物路径无效");
    return absolute;
  }

  async previewArtifact(artifact: WorkbenchArtifact): Promise<{ text?: string; table?: { headers: string[]; rows: string[][] } }> {
    const file = this.artifactPath(artifact);
    if (artifact.kind === "markdown" || artifact.kind === "html" || artifact.kind === "csv") {
      const text = fs.readFileSync(file, "utf8");
      return { text: text.slice(0, 300_000) };
    }
    if (artifact.kind === "xlsx") {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(file);
      const sheet = workbook.worksheets[0];
      if (!sheet) return {};
      const headers: string[] = [];
      const rows: string[][] = [];
      sheet.eachRow((row, rowNumber) => {
        const values = (row.values as unknown[]).slice(1).map((value) => (value === null || value === undefined ? "" : String(value)));
        if (rowNumber === 1) headers.push(...values.map((value) => value || `列${headers.length + 1}`));
        else if (rows.length < 100) rows.push(headers.map((_, index) => values[index] ?? ""));
      });
      return { table: { headers, rows } };
    }
    return {};
  }

  deleteArtifact(workbenchId: string, artifactId: string): boolean {
    const artifact = this.getArtifact(workbenchId, artifactId);
    if (!artifact) return false;
    try {
      fs.rmSync(this.artifactPath(artifact), { force: true });
    } catch {
      // Deleting the row is still correct; a retry can clean the orphan.
    }
    this.store.db.run("DELETE FROM workbench_artifacts WHERE id = ?", artifactId);
    return true;
  }

  saveRunArtifact(input: {
    workbenchId: string;
    run: WorkbenchRun;
    task: Task;
    kind: WorkbenchArtifactKind;
    title?: string;
  }): Promise<WorkbenchArtifact> {
    if (!input.task.summary?.trim()) throw new Error("任务还没有可保存的结果");
    const title = cleanText(input.title, 120) || input.task.title || "Agent 交付物";
    return this.saveArtifact({
      workbenchId: input.workbenchId,
      kind: input.kind,
      title,
      spec: specFromMarkdown(input.task.summary, title),
      source: "agent",
      runId: input.run.id,
      taskId: input.task.id,
    });
  }

  instructionsFor(workbench: Workbench, scenario: WorkbenchScenario): string {
    return workbench.instructions || scenario.instructions;
  }

  private mapWorkbench(row: WorkbenchRow): Workbench {
    const scenario = findScenario(row.scenario_id);
    const sessionWorkspace = row.chat_session_id
      ? this.store.getChatSession(row.chat_session_id)?.workspaceDir
      : undefined;
    return {
      id: row.id,
      name: row.name,
      scenarioId: row.scenario_id,
      scenarioName: scenario?.name ?? row.scenario_id,
      scenarioIcon: scenario?.icon ?? "🧰",
      category: scenario?.category ?? "自定义",
      instructions: row.instructions,
      skillIds: parseIds(row.skill_ids_json),
      ...(row.plugin_ids_json == null ? {} : {pluginIds:parseIds(row.plugin_ids_json)}),
      chatSessionId: row.chat_session_id ?? undefined,
      workspaceDir: row.workspace_dir || sessionWorkspace,
      pinned: Boolean(row.pinned),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapRun(row: RunRow): WorkbenchRun {
    const task = this.store.getTask(row.task_id);
    return {
      id: row.id,
      workbenchId: row.workbench_id,
      taskId: row.task_id,
      prompt: row.prompt,
      skillIds: parseIds(row.skill_ids_json),
      createdAt: row.created_at,
      status: task?.status ?? "missing",
      title: task?.title ?? "任务已删除",
      summary: task?.summary,
      error: task?.error ?? task?.cancelReason,
      finishedAt: task?.finishedAt,
    };
  }

  private mapArtifact(row: ArtifactRow): WorkbenchArtifact {
    return {
      id: row.id,
      workbenchId: row.workbench_id,
      runId: row.run_id ?? undefined,
      taskId: row.task_id ?? undefined,
      name: row.name,
      kind: row.kind as WorkbenchArtifactKind,
      mime: row.mime,
      size: Number(row.size ?? 0),
      source: row.source === "agent" ? "agent" : "manual",
      createdAt: row.created_at,
    };
  }

  private workbenchDir(workbenchId: string): string {
    return path.join(this.fileRoot, workbenchId);
  }
}
