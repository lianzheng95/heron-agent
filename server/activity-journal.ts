import fs from "node:fs";
import path from "node:path";
import { nowIso, uid } from "./clock.js";
import { localDay } from "./export.js";
import { log } from "./logger.js";
import {
  discoverRecentExternalLocalFiles,
  inspectAndDiffLocalFile,
  scanGitCommitsWithStats,
  scanGitWorkingTreeDiff,
} from "./local-file-diff.js";
import type { FeishuService } from "./feishu-service.js";
import type { Store } from "./store.js";

export type ActivityKind =
  | "office_doc"
  | "office_sheet"
  | "office_slide"
  | "workbench"
  | "automation"
  | "bookmark"
  | "memory"
  | "plugin"
  | "feishu_doc"
  | "feishu_chat"
  | "workspace_fs"
  | "git_commit"
  | "task_done"
  | "chat_note"
  | "manual_note";

export interface ActivityKindCount {
  kind: ActivityKind;
  label: string;
  count: number;
}

export interface ActivityEntry {
  id: string;
  kind: ActivityKind;
  source: string;
  title: string;
  summary?: string;
  targetRef?: string;
  url?: string;
  occurredAt: string;
  metadata?: Record<string, unknown>;
}

// Local activity references include absolute paths for the desktop UI.
// The title and summary already identify the file to the model.
export function modelActivityRef(ref?: string): string | undefined {
  return ref && !/^(?:file|ext_file|git_wt):/i.test(ref) ? ref : undefined;
}

interface ActivityRow {
  id: string;
  kind: string;
  source: string;
  title: string;
  summary: string | null;
  target_ref: string | null;
  url: string | null;
  dedupe_key: string;
  occurred_at: string;
  metadata_json: string | null;
}

const KIND_LABELS: Record<ActivityKind, string> = {
  office_doc: "在线文档",
  office_sheet: "在线表格",
  office_slide: "在线演示",
  workbench: "工作台交付",
  automation: "任务与盯盘",
  bookmark: "重点收藏",
  memory: "画像与记忆",
  plugin: "插件与技能",
  feishu_doc: "飞书文档更新",
  feishu_chat: "飞书消息动态",
  workspace_fs: "工作区文件改动",
  git_commit: "代码提交记录",
  task_done: "后台任务产出",
  chat_note: "对话纪要",
  manual_note: "工作随记",
};

export function summarizeActivitiesByKind(entries: ActivityEntry[]): ActivityKindCount[] {
  const counts = new Map<ActivityKind, number>();
  for (const entry of entries) {
    counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([kind, count]) => ({ kind, label: activityKindLabel(kind), count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
}

export function activityKindLabel(kind: string): string {
  return KIND_LABELS[kind as ActivityKind] ?? kind;
}

function fromRow(row: ActivityRow): ActivityEntry {
  let metadata: Record<string, unknown> | undefined;
  if (row.metadata_json) {
    try {
      metadata = JSON.parse(row.metadata_json) as Record<string, unknown>;
    } catch {
      metadata = undefined;
    }
  }
  return {
    id: row.id,
    kind: row.kind as ActivityKind,
    source: row.source,
    title: row.title,
    summary: row.summary ?? undefined,
    targetRef: row.target_ref ?? undefined,
    url: row.url ?? undefined,
    occurredAt: row.occurred_at,
    metadata,
  };
}

export function journalFileForDate(store: Store, date: string): string {
  return path.join(store.dir, "journal", `${date}.md`);
}

function formatJournalMarkdownLine(entry: ActivityEntry): string {
  const time = new Date(entry.occurredAt).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const summaryPart = entry.summary ? ` — ${entry.summary.replace(/\s+/g, " ").slice(0, 180)}` : "";
  const linkPart = entry.url ? ` ([查看](${entry.url}))` : "";
  return `- \`${time}\` **[${activityKindLabel(entry.kind)} · ${entry.source}]** ${entry.title}${summaryPart}${linkPart}\n`;
}

function appendJournalMarkdown(store: Store, entry: ActivityEntry): void {
  try {
    const day = localDay(entry.occurredAt);
    const dir = path.join(store.dir, "journal");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${day}.md`);
    const isNew = !fs.existsSync(file);
    const header = isNew ? `# Heron 个人工作足迹 · ${day}\n\n` : "";
    fs.appendFileSync(file, `${header}${formatJournalMarkdownLine(entry)}`, "utf8");
  } catch {
    // Disk mirror is best-effort; SQLite remains authoritative.
  }
}

/**
 * Rewrite `<user>/journal/YYYY-MM-DD.md` from SQLite when a rolling edit session
 * updates an existing activity row in-place, keeping the Markdown mirror clean
 * instead of accumulating stale intermediate autosave lines.
 */
export function syncJournalMarkdownForDate(store: Store, day: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
  try {
    const entries = listActivities(store, { date: day, limit: 300 }).slice().reverse();
    const dir = path.join(store.dir, "journal");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${day}.md`);
    if (!entries.length) return;
    const lines = entries.map(formatJournalMarkdownLine).join("");
    fs.writeFileSync(file, `# Heron 个人工作足迹 · ${day}\n\n${lines}`, "utf8");
  } catch {
    // Disk mirror is best-effort; SQLite remains authoritative.
  }
}

export interface RecordActivityInput {
  kind: ActivityKind;
  source: string;
  title: string;
  summary?: string;
  targetRef?: string;
  url?: string;
  dedupeKey: string;
  occurredAt?: string;
  metadata?: Record<string, unknown>;
  /**
   * Optional rolling idle window (e.g. 30 minutes for Office autosaves).
   * When set and an entry with the same `(kind, targetRef, coalesceGroup)` was
   * recorded within `coalesceWindowMs` on the same local calendar day, that row
   * is updated in-place instead of inserting spam duplicates.
   */
  coalesceWindowMs?: number;
  coalesceGroup?: string;
  mergeSession?: (prev: ActivityEntry) => {
    title?: string;
    summary?: string;
    url?: string;
    metadata?: Record<string, unknown>;
  };
}

export interface RecordActivityResult {
  created: boolean;
  updated?: boolean;
  entry?: ActivityEntry;
}

/**
 * Record one user activity entry durably in SQLite (`activity_logs`) AND append/sync
 * the local daily Markdown journal (`<user>/journal/YYYY-MM-DD.md`).
 * Deduplicates silently via `dedupeKey`, or coalesces in-place within `coalesceWindowMs`.
 */
export function recordActivity(store: Store, input: RecordActivityInput): RecordActivityResult {
  const cleanTitle = input.title.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!cleanTitle) return { created: false };
  const occurredAt = input.occurredAt || nowIso();
  const occurredMs = Date.parse(occurredAt);
  const safeMs = Number.isFinite(occurredMs) ? occurredMs : Date.now();
  const day = localDay(occurredAt);

  try {
    if (input.coalesceWindowMs && input.coalesceWindowMs > 0 && input.targetRef) {
      const [y, m, d] = day.split("-").map(Number);
      const startOfDayMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
      const cutoffIso = new Date(Math.max(startOfDayMs, safeMs - input.coalesceWindowMs)).toISOString();
      const group = input.coalesceGroup ?? "edit";
      const candidates = store.db.all<ActivityRow>(
        `SELECT * FROM activity_logs
          WHERE kind = ? AND target_ref = ? AND occurred_at >= ?
          ORDER BY occurred_at DESC LIMIT 5`,
        input.kind,
        input.targetRef.slice(0, 260),
        cutoffIso,
      );
      const existingRow = candidates.find((row) => {
        if (localDay(row.occurred_at) !== day) return false;
        const parsed = fromRow(row);
        const rowGroup = typeof parsed.metadata?.coalesceGroup === "string" ? parsed.metadata.coalesceGroup : "edit";
        return rowGroup === group;
      });

      if (existingRow) {
        const prev = fromRow(existingRow);
        const prevCount = typeof prev.metadata?.editCount === "number" ? prev.metadata.editCount : 1;
        const startedAt = typeof prev.metadata?.startedAt === "string" ? prev.metadata.startedAt : prev.occurredAt;
        const custom = input.mergeSession?.(prev);
        const nextTitle = (custom?.title ?? cleanTitle).replace(/\s+/g, " ").trim().slice(0, 160) || prev.title;
        const rawSummary = custom?.summary ?? input.summary ?? prev.summary;
        const nextSummary = rawSummary ? rawSummary.trim().slice(0, 500) : undefined;
        const nextUrl = (custom?.url ?? input.url ?? prev.url)?.slice(0, 500);
        const nextMeta: Record<string, unknown> = {
          ...(prev.metadata ?? {}),
          ...(input.metadata ?? {}),
          ...(custom?.metadata ?? {}),
          coalesceGroup: group,
          startedAt,
          editCount: prevCount + 1,
        };
        store.db.run(
          `UPDATE activity_logs
              SET source = ?, title = ?, summary = ?, url = ?, occurred_at = ?, metadata_json = ?
            WHERE id = ?`,
          input.source.slice(0, 60),
          nextTitle,
          nextSummary ?? null,
          nextUrl ?? null,
          occurredAt > prev.occurredAt ? occurredAt : prev.occurredAt,
          JSON.stringify(nextMeta),
          prev.id,
        );
        const updatedEntry: ActivityEntry = {
          id: prev.id,
          kind: input.kind,
          source: input.source.slice(0, 60),
          title: nextTitle,
          summary: nextSummary,
          targetRef: prev.targetRef,
          url: nextUrl,
          occurredAt: occurredAt > prev.occurredAt ? occurredAt : prev.occurredAt,
          metadata: nextMeta,
        };
        syncJournalMarkdownForDate(store, day);
        return { created: false, updated: true, entry: updatedEntry };
      }
    }

    const id = uid("act");
    const effectiveDedupeKey =
      input.coalesceWindowMs && input.coalesceWindowMs > 0
        ? `${input.dedupeKey}:${occurredAt}:${id}`
        : input.dedupeKey;
    const initialMeta =
      input.coalesceWindowMs && input.coalesceWindowMs > 0
        ? {
            ...(input.metadata ?? {}),
            coalesceGroup: input.coalesceGroup ?? "edit",
            startedAt: occurredAt,
            editCount: 1,
          }
        : input.metadata;
    const res = store.db.run(
      `INSERT OR IGNORE INTO activity_logs
        (id, kind, source, title, summary, target_ref, url, dedupe_key, occurred_at, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.kind,
      input.source.slice(0, 60),
      cleanTitle,
      input.summary ? input.summary.trim().slice(0, 500) : null,
      input.targetRef ? input.targetRef.slice(0, 260) : null,
      input.url ? input.url.slice(0, 500) : null,
      effectiveDedupeKey.slice(0, 260),
      occurredAt,
      initialMeta ? JSON.stringify(initialMeta) : null,
    );
    if (res.changes === 0) return { created: false };
    const entry: ActivityEntry = {
      id,
      kind: input.kind,
      source: input.source,
      title: cleanTitle,
      summary: input.summary?.trim().slice(0, 500),
      targetRef: input.targetRef,
      url: input.url,
      occurredAt,
      metadata: initialMeta,
    };
    appendJournalMarkdown(store, entry);
    return { created: true, entry };
  } catch (err) {
    log.warn("activity_record_failed", { error: err instanceof Error ? err.message : String(err) });
    return { created: false };
  }
}

export function emitActivityEvent(
  emitter: { emit: (type: "activity_updated", data?: Record<string, unknown>) => void } | undefined,
  result: RecordActivityResult,
): void {
  if (!emitter || !result.entry || (!result.created && !result.updated)) return;
  const entry = result.entry;
  emitter.emit("activity_updated", {
    id: entry.id,
    kind: entry.kind,
    source: entry.source,
    title: entry.title,
    url: entry.url,
    occurredAt: entry.occurredAt,
    coalesced: Boolean(result.updated && !result.created),
  });
}

export function listActivities(
  store: Store,
  options: {
    date?: string;
    days?: number;
    startIso?: string;
    endIso?: string;
    kind?: ActivityKind;
    kinds?: ActivityKind[];
    limit?: number;
  } = {},
): ActivityEntry[] {
  const clauses: string[] = ["1 = 1"];
  const params: unknown[] = [];

  if (options.date && /^\d{4}-\d{2}-\d{2}$/.test(options.date)) {
    const [y, m, d] = options.date.split("-").map(Number);
    const start = new Date(y, m - 1, d, 0, 0, 0, 0);
    const end = new Date(y, m - 1, d + 1, 0, 0, 0, 0);
    clauses.push("occurred_at >= ? AND occurred_at < ?");
    params.push(start.toISOString(), end.toISOString());
  } else if (typeof options.days === "number" && Number.isFinite(options.days) && options.days > 0) {
    const clampedDays = Math.max(1, Math.min(90, Math.round(options.days)));
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (clampedDays - 1), 0, 0, 0, 0);
    clauses.push("occurred_at >= ?");
    params.push(start.toISOString());
  } else {
    if (options.startIso) {
      clauses.push("occurred_at >= ?");
      params.push(options.startIso);
    }
    if (options.endIso) {
      clauses.push("occurred_at < ?");
      params.push(options.endIso);
    }
  }
  if (options.kinds && options.kinds.length > 0) {
    clauses.push(`kind IN (${options.kinds.map(() => "?").join(", ")})`);
    params.push(...options.kinds);
  } else if (options.kind) {
    clauses.push("kind = ?");
    params.push(options.kind);
  }
  const limit = Math.max(1, Math.min(300, options.limit ?? 80));
  const rows = store.db.all<ActivityRow>(
    `SELECT * FROM activity_logs WHERE ${clauses.join(" AND ")} ORDER BY occurred_at DESC LIMIT ?`,
    ...params,
    limit,
  );
  return rows.map(fromRow);
}

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".heron",
  "dist",
  "dist-test",
  "release",
  ".tmp-build",
  ".desktop-profile",
  "logs",
  "data",
  "__pycache__",
  ".venv",
  "venv",
]);

function scanRecentWorkspaceFiles(
  rootDir: string,
  cutoffMs: number,
  maxDepth = 4,
  maxFiles = 20,
): Array<{ filePath: string; relPath: string; mtimeMs: number }> {
  const found: Array<{ filePath: string; relPath: string; mtimeMs: number }> = [];
  if (!fs.existsSync(rootDir)) return found;

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || found.length >= maxFiles * 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith("~$")) continue;
      if (ent.name.startsWith(".") && ent.name !== ".github") continue;
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        walk(path.join(dir, ent.name), depth + 1);
      } else if (ent.isFile()) {
        if (/\.(log|tmp|bak|lock|sqlite|db|db-wal|db-shm|exe|dll|zip|png|jpg|jpeg|webp|lnk)$/i.test(ent.name)) continue;
        if (/^(^\.env($|\.)|credentials|secrets?\.|id_rsa|id_ed25519|alwayson\.db)/i.test(ent.name)) continue;
        const full = path.join(dir, ent.name);
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs >= cutoffMs) {
            found.push({
              filePath: full,
              relPath: path.relative(rootDir, full),
              mtimeMs: st.mtimeMs,
            });
          }
        } catch {
          // ignore unreadable
        }
      }
    }
  };

  walk(rootDir, 0);
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, maxFiles);
}

export interface ActivityScanOptions {
  recentShortcutDirs?: string[];
  extraWatchedDirs?: string[];
  includeStandardUserDirs?: boolean;
}

/**
 * Background sensor that observes enabled sources (Feishu Drive/Docs, bound workspace
 * `git diff` / structural file edits, and zero-Feishu external local PPT/Office/document changes)
 * and persists structured activities to SQLite + Markdown.
 */
export class ActivityWatcher {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private lastScanAtMs = 0;

  constructor(
    private readonly store: Store,
    private readonly feishu: FeishuService,
    private readonly onRecorded?: (entry: ActivityEntry) => void,
    private readonly isFeishuEnabled: () => boolean = () => true,
  ) {}

  start(intervalMs = 4 * 60_000): void {
    if (this.timer) return;
    // Initial gentle scan 18 seconds after boot so startup stays instant
    setTimeout(() => void this.scanNow().catch(() => undefined), 18_000).unref?.();
    this.timer = setInterval(() => {
      void this.scanNow().catch(() => undefined);
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async ensureFreshScan(maxAgeMs = 1_500): Promise<void> {
    if (this.running) return;
    if (this.lastScanAtMs > 0 && Date.now() - this.lastScanAtMs <= maxAgeMs) return;
    await this.scanNow().catch(() => undefined);
  }

  private collectAllKnownWorkspaces(): string[] {
    const settings = this.store.getSettings();
    const workspaces = new Set<string>();
    const addIfDir = (candidate: string | null | undefined) => {
      const trimmed = candidate?.trim();
      if (!trimmed) return;
      try {
        const resolved = path.resolve(trimmed);
        if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
          workspaces.add(resolved);
        }
      } catch {
        // ignore inaccessible paths
      }
    };

    addIfDir(settings.defaultWorkspaceDir || this.store.defaultFilesDir());
    for (const ws of settings.recentWorkspaces ?? []) addIfDir(ws);
    addIfDir(settings.sourceRepoPath);

    try {
      for (const session of this.store.listChatSessions()) {
        addIfDir(session.workspaceDir);
      }
    } catch {
      // ignore
    }
    try {
      for (const mon of this.store.listMonitors()) {
        addIfDir(mon.workspaceDir);
      }
      for (const sch of this.store.listSchedules()) {
        addIfDir(sch.workspaceDir);
      }
    } catch {
      // ignore
    }
    try {
      const wbRows = this.store.db.all<{ workspace_dir: string | null }>(
        "SELECT DISTINCT workspace_dir FROM workbenches WHERE workspace_dir IS NOT NULL AND workspace_dir != '' LIMIT 40",
      );
      for (const row of wbRows) addIfDir(row.workspace_dir);
    } catch {
      // ignore if table not present
    }
    return [...workspaces];
  }

  async scanNow(
    options?: ActivityScanOptions,
  ): Promise<{ added: number; entries: ActivityEntry[]; feishuError?: string }> {
    if (this.running) return { added: 0, entries: [] };
    this.running = true;
    const entries: ActivityEntry[] = [];
    let feishuError: string | undefined;
    try {
      // 1. Feishu Drive / Docs watcher (strictly on-demand: only when Feishu plugin is enabled & configured)
      if (this.isFeishuEnabled() && this.feishu.configured) {
        const client = this.feishu.client();
        if (client) {
          try {
            const files = await client.listRecentDriveFiles(20);
            let seenMap: Record<string, string> = {};
            try {
              seenMap = JSON.parse(this.store.db.getMeta("activity:feishu_drive_seen") || "{}") as Record<string, string>;
            } catch {
              seenMap = {};
            }
            const cutoff24h = Date.now() - 24 * 3_600_000;
            for (const f of files) {
              const prevMod = seenMap[f.token];
              const modMs = Date.parse(f.modifiedTime);
              const changed = prevMod ? prevMod !== f.modifiedTime : Number.isFinite(modMs) && modMs >= cutoff24h;
              seenMap[f.token] = f.modifiedTime;
              if (!changed) continue;
              const typeMap: Record<string, string> = {
                doc: "云文档",
                docx: "云文档",
                sheet: "电子表格",
                bitable: "多维表格",
                mindnote: "思维笔记",
                slides: "幻灯片",
                file: "云盘文件",
              };
              const typeLabel = typeMap[f.type] || f.type;
              const rec = recordActivity(this.store, {
                kind: "feishu_doc",
                source: "飞书文档",
                title: `更新飞书${typeLabel}《${f.name}》`,
                summary: `检测到你在飞书云空间编辑/更新了${typeLabel}《${f.name}》，已自动记入本地工作足迹。`,
                targetRef: f.token,
                url: f.url || undefined,
                dedupeKey: `feishu_doc:${f.token}:${f.modifiedTime}`,
                occurredAt: f.modifiedTime,
                metadata: { docType: f.type, token: f.token },
              });
              if (rec.created && rec.entry) {
                entries.push(rec.entry);
                this.onRecorded?.(rec.entry);
              }
            }
            this.store.db.setMeta("activity:feishu_drive_seen", JSON.stringify(seenMap));
          } catch (err) {
            feishuError = err instanceof Error ? err.message : String(err);
          }
        }
      }

      // 2. All Bound Workspaces: Structural File Diffs (.pptx/.docx/.xlsx/.md/code `+lines/-lines`) + Git Diffs
      const settings = this.store.getSettings();
      const workspaces = this.collectAllKnownWorkspaces();
      const cutoff12h = Date.now() - 12 * 3_600_000;

      for (const wsDir of workspaces) {
        const wsName = path.basename(wsDir) || wsDir;
        const recentFiles = scanRecentWorkspaceFiles(wsDir, cutoff12h, 4, 20);
        for (const rf of recentFiles) {
          const diff = inspectAndDiffLocalFile(this.store, rf.filePath, {
            locationLabel: wsName,
            relLabel: rf.relPath,
            isExternalLocal: false,
          });
          if (!diff) continue;
          const rec = recordActivity(this.store, {
            kind: "workspace_fs",
            source: `工作区 · ${wsName}`,
            title: diff.title,
            summary: diff.summary,
            targetRef: `file:${rf.filePath}`,
            dedupeKey: `ws_file:${rf.filePath}:${Math.round(rf.mtimeMs)}`,
            occurredAt: new Date(rf.mtimeMs).toISOString(),
            coalesceWindowMs: 30 * 60_000,
            coalesceGroup: "file_diff",
            metadata: {
              ...diff.metrics,
              category: diff.category,
              categoryLabel: diff.categoryLabel,
              isNewFile: diff.isNewFile,
              isExternalLocal: false,
              filePath: rf.filePath,
            },
          });
          if ((rec.created || rec.updated) && rec.entry) {
            entries.push(rec.entry);
            this.onRecorded?.(rec.entry);
          }
        }

        const commits = scanGitCommitsWithStats(wsDir);
        for (const c of commits) {
          const statPart =
            c.filesChanged > 0
              ? `（涉及 ${c.filesChanged} 个文件，变更 **+${c.insertions} / -${c.deletions} 行**${c.topFiles.length ? `：${c.topFiles.slice(0, 3).join("、")}` : ""}）`
              : "";
          const rec = recordActivity(this.store, {
            kind: "git_commit",
            source: `Git · ${wsName}`,
            title: `提交代码：${c.subject}`,
            summary: `仓库「${wsName}」提交 ${c.sha.slice(0, 8)} ${c.subject}${statPart}。`,
            targetRef: c.sha,
            dedupeKey: `git:${wsDir}:${c.sha}`,
            occurredAt: c.authoredAt,
            metadata: {
              sha: c.sha.slice(0, 8),
              filesChanged: c.filesChanged,
              linesAdded: c.insertions,
              linesDeleted: c.deletions,
              changedSections: c.topFiles,
            },
          });
          if (rec.created && rec.entry) {
            entries.push(rec.entry);
            this.onRecorded?.(rec.entry);
          }
        }

        const wt = scanGitWorkingTreeDiff(wsDir);
        const wtMetaKey = `activity:git_wt:${wsDir.toLowerCase().slice(-140)}`;
        if (!wt) {
          if (this.store.db.getMeta(wtMetaKey)) {
            this.store.db.setMeta(wtMetaKey, "");
          }
        } else {
          const nextFp = `${wt.filesChanged}:${wt.insertions}:${wt.deletions}:${wt.topFiles.join(",")}`;
          if (this.store.db.getMeta(wtMetaKey) !== nextFp) {
            this.store.db.setMeta(wtMetaKey, nextFp);
            const rec = recordActivity(this.store, {
              kind: "workspace_fs",
              source: `Git Diff · ${wsName}`,
              title: `工作区未提交代码变更（${wsName}）`,
              summary: `仓库「${wsName}」未提交 git diff 涉及 ${wt.filesChanged} 个文件（变更 **+${wt.insertions} / -${wt.deletions} 行**${wt.topFiles.length ? `；核心文件：${wt.topFiles.slice(0, 4).join("、")}` : ""}）。`,
              targetRef: `git_wt:${wsDir}`,
              dedupeKey: `git_wt:${wsDir}:${nextFp}`,
              occurredAt: nowIso(),
              coalesceWindowMs: 30 * 60_000,
              coalesceGroup: "git_wt",
              metadata: {
                category: "code",
                filesChanged: wt.filesChanged,
                linesAdded: wt.insertions,
                linesDeleted: wt.deletions,
                changedSections: wt.topFiles,
              },
            });
            if ((rec.created || rec.updated) && rec.entry) {
              entries.push(rec.entry);
              this.onRecorded?.(rec.entry);
            }
          }
        }
      }

      // 3. Zero-Feishu External Local Document / PPT / Office Perception
      //    Perceives local `.pptx` / `.docx` / `.xlsx` / `.md` files created or edited outside Heron
      //    (e.g. Desktop, Documents, watchedDirs, or opened in PowerPoint/WPS via OS Recent `.lnk`).
      const inUnitTestWithoutExplicitScope =
        Boolean(process.env.NODE_TEST_CONTEXT) &&
        !options &&
        !(settings.watchedDirs && settings.watchedDirs.length > 0) &&
        !process.env.HERON_LOCAL_WATCH_DIRS &&
        process.env.HERON_ENABLE_OS_RECENT_IN_TESTS !== "1";

      if (
        settings.localFilePerceptionEnabled !== false &&
        process.env.HERON_DISABLE_OS_RECENT !== "1" &&
        !inUnitTestWithoutExplicitScope
      ) {
        const externalFiles = discoverRecentExternalLocalFiles({
          cutoffMs: cutoff12h,
          excludedRoots: [this.store.dir, ...workspaces],
          extraWatchedDirs: options?.extraWatchedDirs ?? settings.watchedDirs,
          recentShortcutDirs: options?.recentShortcutDirs,
          includeStandardUserDirs: options?.includeStandardUserDirs ?? !process.env.NODE_TEST_CONTEXT,
          maxResults: 20,
        });
        for (const extFile of externalFiles) {
          const diff = inspectAndDiffLocalFile(this.store, extFile.filePath, {
            locationLabel: extFile.locationLabel,
            isExternalLocal: true,
          });
          if (!diff) continue;
          const rec = recordActivity(this.store, {
            kind: "workspace_fs",
            source: `本机文件感知 · ${extFile.locationLabel}`,
            title: diff.title,
            summary: diff.summary,
            targetRef: `ext_file:${extFile.filePath}`,
            dedupeKey: `ext_file:${extFile.filePath}:${Math.round(extFile.mtimeMs)}`,
            occurredAt: new Date(extFile.mtimeMs).toISOString(),
            coalesceWindowMs: 30 * 60_000,
            coalesceGroup: "ext_file_diff",
            metadata: {
              ...diff.metrics,
              category: diff.category,
              categoryLabel: diff.categoryLabel,
              isNewFile: diff.isNewFile,
              isExternalLocal: true,
              discoveredVia: extFile.via,
              filePath: extFile.filePath,
            },
          });
          if ((rec.created || rec.updated) && rec.entry) {
            entries.push(rec.entry);
            this.onRecorded?.(rec.entry);
          }
        }
      }
      this.lastScanAtMs = Date.now();
    } finally {
      this.running = false;
    }
    return { added: entries.length, entries, feishuError };
  }
}
