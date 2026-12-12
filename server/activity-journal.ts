import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { nowIso, uid } from "./clock.js";
import { localDay } from "./export.js";
import { log } from "./logger.js";
import type { FeishuService } from "./feishu-service.js";
import type { Store } from "./store.js";

export type ActivityKind =
  | "feishu_doc"
  | "feishu_chat"
  | "workspace_fs"
  | "git_commit"
  | "task_done"
  | "workbench"
  | "chat_note";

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
  feishu_doc: "飞书文档更新",
  feishu_chat: "飞书消息动态",
  workspace_fs: "工作区文件改动",
  git_commit: "代码提交记录",
  task_done: "后台任务产出",
  workbench: "工作台交付",
  chat_note: "对话纪要",
};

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

function appendJournalMarkdown(store: Store, entry: ActivityEntry): void {
  try {
    const day = localDay(entry.occurredAt);
    const dir = path.join(store.dir, "journal");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${day}.md`);
    const isNew = !fs.existsSync(file);
    const time = new Date(entry.occurredAt).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const header = isNew ? `# Heron 个人工作足迹 · ${day}\n\n` : "";
    const summaryPart = entry.summary ? ` — ${entry.summary.replace(/\s+/g, " ").slice(0, 160)}` : "";
    const linkPart = entry.url ? ` ([查看](${entry.url}))` : "";
    const line = `- \`${time}\` **[${activityKindLabel(entry.kind)} · ${entry.source}]** ${entry.title}${summaryPart}${linkPart}\n`;
    fs.appendFileSync(file, `${header}${line}`, "utf8");
  } catch {
    // Disk mirror is best-effort; SQLite remains authoritative.
  }
}

/**
 * Record one user activity entry durably in SQLite (`activity_logs`) AND append
 * to the local daily Markdown journal (`data/users/<user>/journal/YYYY-MM-DD.md`).
 * Deduplicates silently via `dedupeKey` so repeated scans never create duplicates.
 */
export function recordActivity(
  store: Store,
  input: {
    kind: ActivityKind;
    source: string;
    title: string;
    summary?: string;
    targetRef?: string;
    url?: string;
    dedupeKey: string;
    occurredAt?: string;
    metadata?: Record<string, unknown>;
  },
): { created: boolean; entry?: ActivityEntry } {
  const cleanTitle = input.title.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!cleanTitle) return { created: false };
  const occurredAt = input.occurredAt || nowIso();
  const id = uid("act");
  try {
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
      input.dedupeKey.slice(0, 260),
      occurredAt,
      input.metadata ? JSON.stringify(input.metadata) : null,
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
      metadata: input.metadata,
    };
    appendJournalMarkdown(store, entry);
    return { created: true, entry };
  } catch (err) {
    log.warn("activity_record_failed", { error: err instanceof Error ? err.message : String(err) });
    return { created: false };
  }
}

export function listActivities(
  store: Store,
  options: {
    date?: string;
    startIso?: string;
    endIso?: string;
    kind?: ActivityKind;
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
  if (options.kind) {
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
  maxDepth = 3,
  maxFiles = 15,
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
      if (ent.name.startsWith(".") && ent.name !== ".github") continue;
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        walk(path.join(dir, ent.name), depth + 1);
      } else if (ent.isFile()) {
        if (/\.(log|tmp|bak|lock|sqlite|db|db-wal|db-shm|exe|dll|zip|png|jpg|jpeg|webp)$/i.test(ent.name)) continue;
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

function scanRecentGitCommits(
  repoDir: string,
): Array<{ sha: string; subject: string; authoredAt: string }> {
  if (!fs.existsSync(path.join(repoDir, ".git"))) return [];
  try {
    const out = execFileSync(
      "git",
      ["log", "-n", "8", "--since=24 hours ago", "--format=%H%x1f%s%x1f%aI"],
      {
        cwd: repoDir,
        encoding: "utf8",
        timeout: 4_000,
        windowsHide: true,
      },
    );
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [sha, subject, authoredAt] = line.split("\x1f");
        return { sha: sha || "", subject: subject || "", authoredAt: authoredAt || nowIso() };
      })
      .filter((c) => c.sha && c.subject);
  } catch {
    return [];
  }
}

/**
 * Background sensor that observes enabled sources (Feishu Drive/Docs, local workspace
 * edits & Git commits) on-demand and persists structured activities to SQLite + Markdown.
 */
export class ActivityWatcher {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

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

  async scanNow(): Promise<{ added: number; entries: ActivityEntry[]; feishuError?: string }> {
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

      // 2. Local Workspace Files & Git Commits (strictly bounded to user's configured workspaces)
      const settings = this.store.getSettings();
      const workspaces = new Set<string>();
      const defWs = settings.defaultWorkspaceDir || this.store.defaultFilesDir();
      if (defWs && fs.existsSync(defWs)) workspaces.add(defWs);
      for (const ws of (settings.recentWorkspaces ?? []).slice(0, 3)) {
        if (ws && fs.existsSync(ws)) workspaces.add(ws);
      }
      const cutoff6h = Date.now() - 6 * 3_600_000;
      for (const wsDir of workspaces) {
        const wsName = path.basename(wsDir) || wsDir;
        const recentFiles = scanRecentWorkspaceFiles(wsDir, cutoff6h, 3, 8);
        for (const rf of recentFiles) {
          const hourBucket = new Date(rf.mtimeMs).toISOString().slice(0, 13); // dedupe per file per hour
          const rec = recordActivity(this.store, {
            kind: "workspace_fs",
            source: `工作区 · ${wsName}`,
            title: `编辑文件 ${rf.relPath}`,
            summary: `在工作区「${wsName}」中更新了 ${rf.relPath}。`,
            targetRef: rf.filePath,
            dedupeKey: `ws_file:${rf.filePath}:${hourBucket}`,
            occurredAt: new Date(rf.mtimeMs).toISOString(),
          });
          if (rec.created && rec.entry) {
            entries.push(rec.entry);
            this.onRecorded?.(rec.entry);
          }
        }

        const commits = scanRecentGitCommits(wsDir);
        for (const c of commits) {
          const rec = recordActivity(this.store, {
            kind: "git_commit",
            source: `Git · ${wsName}`,
            title: `提交代码：${c.subject}`,
            summary: `仓库「${wsName}」新增提交 ${c.sha.slice(0, 8)}。`,
            targetRef: c.sha,
            dedupeKey: `git:${wsDir}:${c.sha}`,
            occurredAt: c.authoredAt,
          });
          if (rec.created && rec.entry) {
            entries.push(rec.entry);
            this.onRecorded?.(rec.entry);
          }
        }
      }
    } finally {
      this.running = false;
    }
    return { added: entries.length, entries, feishuError };
  }
}
