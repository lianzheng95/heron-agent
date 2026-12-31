import type { Db } from "../db.js";
import type { PluginService } from "../plugins/service.js";
import type { Monitor, Schedule, Task } from "../types.js";
import type { OfficeLimit } from "./office-scope.js";

const marker = "tool-scope:chat";
const columns = { task: "task_id", monitor: "monitor_id", schedule: "schedule_id" } as const;
type Kind = keyof typeof columns;
type Parent = { id: string; provenanceTags?: string[] };
type Tool = [name: string, plugin: string];

// A turn may be several tool calls old when it dispatches a task. Capture
// names and owners now, then recheck availability before persisting.
export function captureDelegation(db: Db, plugins: PluginService, allowed: readonly string[], office?: OfficeLimit) {
  const limited = office ? 1 : 0, newOnly = office?.newWorkbooksOnly ? 1 : 0;
  const entries: Tool[] = [];
  for (const name of new Set(allowed)) {
    const owner = plugins.toolOwner(name);
    if (owner && plugins.isToolAvailable(name)) entries.push([name, owner.id]);
  }
  return function save<T extends Parent>(
    kind: Kind, tags: string[] | undefined, create: (tags: string[]) => T, ceiling?:readonly string[],
  ): T {
    const live = entries.filter(([name, owner]) => (!ceiling||ceiling.includes(name))&&
      plugins.isToolAvailable(name) && plugins.toolOwner(name)?.id === owner);
    return db.transaction(() => {
      const parent = create([...(tags ?? []), marker]);
      if (!parent.provenanceTags?.includes(marker)) throw new Error("无法绑定本轮工具范围");
      db.run("INSERT INTO delegated_tools (" + columns[kind] + ", tools_json, limited_office, new_workbooks_only) VALUES (?, ?, ?, ?)",
        parent.id, JSON.stringify(live), limited, newOnly);
      return parent;
    });
  };
}

export function delegatedTools(db: Db, plugins: PluginService, task: Pick<Task,"id"|"monitorId"|"scheduleId"|"provenanceTags">, monitor?: Monitor, schedule?: Schedule) {
  const kind = task.monitorId ? "monitor" : task.scheduleId ? "schedule" : "task";
  const parent = kind === "monitor" ? monitor : kind === "schedule" ? schedule : task;
  if (!parent) throw new Error("任务所属的监控或计划已删除");
  if (!parent.provenanceTags?.includes(marker)) return; // legacy and non-chat tasks
  const row = db.get<{ tools_json: string; limited_office: number; new_workbooks_only: number }>(
    "SELECT tools_json, limited_office, new_workbooks_only FROM delegated_tools WHERE " + columns[kind] + " = ?", parent.id);
  if (!row) throw new Error("找不到任务派发时的工具范围");
  let entries: unknown;
  try { entries = JSON.parse(row.tools_json); }
  catch { throw new Error("任务工具范围无效"); }
  if (!Array.isArray(entries) || entries.some(t => !Array.isArray(t) || t.length !== 2 ||
      t.some(x => typeof x !== "string" || !x))) throw new Error("任务工具范围无效");
  const tools = new Set<string>();
  for (const [name, owner] of entries as Tool[]) {
    if (plugins.toolOwner(name)?.id === owner && plugins.isToolAvailable(name)) tools.add(name);
  }
  // An empty inherited grant means exactly zero tools. Never pass it to
  // the legacy allowedToolNames([]) API, where [] means "all enabled".
  return { tools, limitedOffice: !!row.limited_office, newWorkbooksOnly: !!row.new_workbooks_only };
}
