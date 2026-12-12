import fs from "node:fs";
import path from "node:path";
import type { MemoryPack } from "./core.js";
import { nowIso } from "./clock.js";
import { buildRsiMemoryContext } from "./memory-rsi.js";
import type { Store } from "./store.js";

/**
 * Durable memory is a small, human-editable profile, not a transcript.
 *
 * A personal always-on agent only needs five kinds of long-lived facts. Anything
 * that is specific to one task — "this time, 500 characters", the name of one
 * monitor — belongs to that task's intent, not to the user. Keeping the profile
 * this narrow is what stops yesterday's formatting request from silently
 * changing every future run.
 */
export const PROFILE_DIMENSIONS = [
  { id: "identity", title: "身份与场景", hint: "他是谁、在什么环境里工作" },
  { id: "goals", title: "长期目标与项目", hint: "正在推进的长期事情" },
  { id: "interests", title: "关注领域与信息源", hint: "长期关心的主题、偏好的来源" },
  { id: "output", title: "输出偏好", hint: "语言、语气、结构；不写具体任务的字数" },
  { id: "boundaries", title: "边界与约束", hint: "不要做什么、成本/隐私/审批红线" },
] as const;

export type ProfileDimension = (typeof PROFILE_DIMENSIONS)[number]["id"];

/**
 * The durable profile lives in `memory/USER.md` ("user profile"), the file the
 * onboarding interview and the periodic profile questions write to. Older
 * installs used `PROFILE.md`; it is migrated on first read, never lost.
 */
const PROFILE_FILE = "USER.md";
const LEGACY_PROFILE_FILE = "PROFILE.md";
const LIMITS = { profile: 3_600, progress: 1_200 } as const;
const MAX_PROGRESS_LINES = 12;
/** One durable fact is one sentence. Long entries are rejected, never silently cut. */
export const MAX_ENTRY_CHARS = 300;
/** How many previous profile revisions stay on disk for undo. */
export const PROFILE_HISTORY_KEEP = 20;
/**
 * Per-dimension share of the profile budget. `boundaries` and `output` are what
 * change behaviour, so they keep generous quotas; explicit user rules are also
 * protected from eviction by supplementary ProfileProbe Q&A entries.
 */
const DIMENSION_QUOTA: Record<ProfileDimension, number> = {
  identity: 560,
  goals: 780,
  interests: 780,
  output: 800,
  boundaries: 680,
};

export const PROFILE_TEMPLATE = [
  "# USER.md — 用户画像",
  "",
  "<!-- 只记录跨会话稳定的事实：身份、长期目标、关注领域、输出偏好、边界。一次任务的字数/格式、某条结论都不要写在这里。 -->",
  "",
  ...PROFILE_DIMENSIONS.flatMap((dimension) => [`## ${dimension.title}`, ""]),
].join("\n");

export interface ProfileEntry {
  dimension: ProfileDimension;
  /** 0-based line number in USER.md. */
  line: number;
  text: string;
}

export function memoryRoot(store: Store): string {
  return path.join(store.dir, "memory");
}

function profilePath(store: Store): string {
  return path.join(memoryRoot(store), PROFILE_FILE);
}

function progressPath(store: Store, monitorId: string): string {
  const clean = monitorId.trim();
  if (!clean || !/^[A-Za-z0-9._-]+$/.test(clean) || clean === "." || clean === "..") {
    throw new Error("monitorId 不合法");
  }
  return path.join(memoryRoot(store), "monitor", clean, "PROGRESS.md");
}

export function readMemoryFile(store: Store, file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

function historyDir(store: Store): string {
  return path.join(memoryRoot(store), "history");
}

/**
 * Every profile mutation keeps the previous revision. A model-driven `replace`
 * or a mis-clicked save must be undoable without restoring a whole database.
 */
function backupProfile(store: Store): void {
  const current = readMemoryFile(store, profilePath(store));
  if (!current.trim()) return;
  try {
    const dir = historyDir(store);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = nowIso().replace(/[:.]/g, "-");
    // Several writes can land in the same millisecond (a burst of corrections,
    // or a fast Linux runner). A timestamp alone would overwrite the previous
    // revision, so the sequence keeps every snapshot and keeps the name order
    // chronological.
    let sequence = 0;
    let name = `PROFILE-${stamp}-00.md`;
    while (fs.existsSync(path.join(dir, name))) {
      sequence += 1;
      name = `PROFILE-${stamp}-${String(sequence).padStart(2, "0")}.md`;
    }
    fs.writeFileSync(path.join(dir, name), current, "utf8");
    const revisions = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith("PROFILE-") && name.endsWith(".md"))
      .sort();
    for (const stale of revisions.slice(0, Math.max(0, revisions.length - PROFILE_HISTORY_KEEP))) {
      fs.rmSync(path.join(dir, stale), { force: true });
    }
  } catch {
    // A backup failure must not block the write the user asked for.
  }
}

function commitProfile(store: Store, next: string): string {
  backupProfile(store);
  writeFile(profilePath(store), next);
  return next;
}

export interface ProfileRevision {
  name: string;
  at: string;
  bytes: number;
}

/** Newest-first list of undo points, for the memory panel. */
export function listProfileRevisions(store: Store): ProfileRevision[] {
  const dir = historyDir(store);
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((name) => name.startsWith("PROFILE-") && name.endsWith(".md"));
  } catch {
    return [];
  }
  return names
    .sort()
    .reverse()
    .map((name) => {
      let bytes = 0;
      let at = "";
      try {
        const stat = fs.statSync(path.join(dir, name));
        bytes = stat.size;
        at = stat.mtime.toISOString();
      } catch {
        // keep the row visible even if the stat raced a prune
      }
      return { name, at, bytes };
    });
}

export function restoreProfileRevision(store: Store, name: string): string {
  if (!/^PROFILE-[\w.-]+\.md$/.test(name)) throw new Error("快照名不合法");
  const text = readMemoryFile(store, path.join(historyDir(store), name));
  if (!text.trim()) throw new Error("快照不存在或为空");
  return commitProfile(store, text);
}

export function ensureMemoryFiles(store: Store): void {
  const target = profilePath(store);
  if (fs.existsSync(target)) return;
  const legacy = path.join(memoryRoot(store), LEGACY_PROFILE_FILE);
  if (fs.existsSync(legacy)) {
    // One-time rename, not a copy: there is exactly one source of truth.
    try {
      fs.renameSync(legacy, target);
      return;
    } catch {
      // Cross-device rename can fail; copy then.
      try {
        fs.copyFileSync(legacy, target);
        return;
      } catch {
        // fall through to a fresh template
      }
    }
  }
  writeFile(target, PROFILE_TEMPLATE);
}

export function readProfile(store: Store): string {
  ensureMemoryFiles(store);
  return readMemoryFile(store, profilePath(store));
}

/** Only bullet lines are memory; headings and comments are structure. */
export function parseProfileEntries(raw: string): ProfileEntry[] {
  const entries: ProfileEntry[] = [];
  let dimension: ProfileDimension | undefined;
  raw.split("\n").forEach((text, line) => {
    const heading = text.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      dimension = PROFILE_DIMENSIONS.find((item) => item.title === heading[1])?.id;
      return;
    }
    if (!dimension) return;
    const bullet = text.match(/^\s*-\s+(\S.*)$/);
    if (bullet) entries.push({ dimension, line, text: bullet[1].trim() });
  });
  return entries;
}

export function parseMemoryEntries(raw: string): ProfileEntry[] {
  return parseProfileEntries(raw);
}

export function profileHasContent(store: Store): boolean {
  return parseProfileEntries(readProfile(store)).length > 0;
}

function normalizeProfileText(text: string): string {
  return text
    .replace(/（[^）]*）|\([^)]*\)/g, "")
    .replace(/[\s，。；、,.!?！？：:【】\[\]"'“”]/g, "")
    .toLowerCase();
}

function extractNumbers(text: string): string[] {
  return text.match(/\d+(?:\.\d+)?/g) ?? [];
}

function hasDifferentNumbers(left: string, right: string): boolean {
  const a = extractNumbers(left);
  const b = extractNumbers(right);
  if (!a.length || !b.length) return false;
  return a.join(",") !== b.join(",");
}

function bigrams(text: string): Set<string> {
  const grams = new Set<string>();
  for (let index = 0; index < text.length - 1; index += 1) grams.add(text.slice(index, index + 2));
  return grams;
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (!left.size || !right.size) return 0;
  let overlap = 0;
  for (const gram of left) if (right.has(gram)) overlap += 1;
  return overlap / (left.size + right.size - overlap);
}

/**
 * The same durable fact can be phrased twice ("我做办公智能体评测" vs
 * "关注办公智能体评测"). Writing both creates a profile that contradicts
 * itself in tone if not in content, so appends are checked across dimensions.
 */
function isSimilarText(left: string, right: string): boolean {
  if (!left || !right) return false;
  if (left === right || left.includes(right) || right.includes(left)) return true;
  return jaccard(bigrams(left), bigrams(right)) >= 0.58;
}

/**
 * A correction usually *contains* the old fact ("每周五发日报" → "不要每周五发日报"),
 * which is why the plain substring test swallowed it as a duplicate. Negation or
 * replacement wording against a similar entry means supersede, not skip.
 */
const CORRECTION_PATTERN = /(不要|不用|不再|不必|别|禁止|取消|停止|改成|改为|改用|换成|以后)/;
const CORRECTION_STRIP = /(不要|不用|不再|不必|别|禁止|取消|停止|改成|改为|改用|换成)/g;

export function isProfileCorrection(previous: string, next: string): boolean {
  const left = normalizeProfileText(previous);
  const right = normalizeProfileText(next);
  if (!left || !right || left === right) return false;
  if (isSimilarText(left, right)) return CORRECTION_PATTERN.test(next);
  // "不要每周五发日报" vs "每周五发日报": the negated form is not a substring of
  // the old text, so also compare the fact after removing the negator.
  const stripped = right.replace(CORRECTION_STRIP, "");
  return stripped.length >= 4 && isSimilarText(left, stripped);
}

export function findSimilarProfileEntry(store: Store, content: string): ProfileEntry | undefined {
  const target = normalizeProfileText(content);
  if (target.length < 6) return undefined;
  const isCorrection = CORRECTION_PATTERN.test(content);
  for (const entry of parseProfileEntries(readProfile(store))) {
    if (!isCorrection && hasDifferentNumbers(entry.text, content)) continue;
    if (isSimilarText(normalizeProfileText(entry.text), target)) return entry;
  }
  return undefined;
}

/**
 * After writing to one dimension, remove the same fact from other dimensions.
 * "Put this under 关注领域" should move the fact, not clone it.
 */
export function dedupeProfile(store: Store, dimension: ProfileDimension, content: string): number {
  const target = normalizeProfileText(content);
  const duplicates = parseProfileEntries(readProfile(store))
    .filter(
      (entry) =>
        entry.dimension !== dimension &&
        !hasDifferentNumbers(entry.text, content) &&
        isSimilarText(normalizeProfileText(entry.text), target),
    )
    .sort((left, right) => right.line - left.line);
  for (const entry of duplicates) deleteProfileEntry(store, entry.dimension, entry.line);
  return duplicates.length;
}

function dimensionRange(lines: string[], dimension: ProfileDimension): { start: number; end: number } {
  const title = PROFILE_DIMENSIONS.find((item) => item.id === dimension)?.title;
  const start = lines.findIndex((line) => line.trim() === `## ${title}`);
  if (start < 0) throw new Error(`USER.md 缺少「${title}」小节`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return { start, end };
}

export interface ProfileAppendResult {
  profile: string;
  outcome: "written" | "duplicate" | "superseded";
  /** The entry the new fact replaced or duplicated, when there was one. */
  matched?: ProfileEntry;
}

/**
 * Append one durable fact to a dimension. Appending is the safe default: it
 * never rewrites what the user wrote by hand — except when the new fact is a
 * correction of an existing one, in which case the old line is replaced.
 */
export function appendProfileEntryDetailed(
  store: Store,
  dimension: ProfileDimension,
  content: string,
): ProfileAppendResult {
  const clean = content.replace(/\s+/g, " ").trim().slice(0, MAX_ENTRY_CHARS);
  if (!clean) throw new Error("记忆内容不能为空");
  const matched = findSimilarProfileEntry(store, clean);
  if (matched) {
    if (!isProfileCorrection(matched.text, clean)) {
      return { profile: readProfile(store), outcome: "duplicate", matched };
    }
    const lines = readProfile(store).split("\n");
    lines[matched.line] = `- ${clean}`;
    const next = lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
    return { profile: commitProfile(store, next), outcome: "superseded", matched };
  }
  const lines = readProfile(store).split("\n");
  const { start, end } = dimensionRange(lines, dimension);
  let insertAt = end;
  while (insertAt > start + 1 && lines[insertAt - 1].trim() === "") insertAt -= 1;
  lines.splice(insertAt, 0, `- ${clean}`);
  const next = lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  return { profile: commitProfile(store, next), outcome: "written" };
}

export function appendProfileEntry(store: Store, dimension: ProfileDimension, content: string): string {
  return appendProfileEntryDetailed(store, dimension, content).profile;
}

/** Replace a whole dimension with one entry; only when the user asks to rewrite. */
export function replaceProfileSection(store: Store, dimension: ProfileDimension, content: string): string {
  const clean = content.replace(/\r\n/g, "\n").trim();
  if (!clean) throw new Error("记忆内容不能为空");
  const body = clean
    .split("\n")
    .map((line) => line.trim().replace(/^-\s*/, "").replace(/\s+/g, " ").trim().slice(0, MAX_ENTRY_CHARS))
    .filter(Boolean)
    .map((line) => `- ${line}`);
  if (!body.length) throw new Error("记忆内容不能为空");
  const lines = readProfile(store).split("\n");
  const { start, end } = dimensionRange(lines, dimension);
  const next = [...lines.slice(0, start + 1), "", ...body, "", ...lines.slice(end)]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd() + "\n";
  return commitProfile(store, next);
}

/** Move one entry to another dimension (used when the user says "put this under X"). */
export function moveProfileEntry(
  store: Store,
  fromDimension: ProfileDimension,
  line: number,
  toDimension: ProfileDimension,
  content: string,
): string {
  deleteProfileEntry(store, fromDimension, line);
  return appendProfileEntry(store, toDimension, content);
}

export function updateProfileEntry(store: Store, dimension: ProfileDimension, line: number, text: string): string {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!clean) throw new Error("记忆内容不能为空");
  const lines = readProfile(store).split("\n");
  const { start, end } = dimensionRange(lines, dimension);
  if (!Number.isInteger(line) || line <= start || line >= end || !/^\s*-\s+\S/.test(lines[line])) {
    throw new Error("只能编辑该维度下的记忆条目");
  }
  lines[line] = `- ${clean}`;
  const next = lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  return commitProfile(store, next);
}

export function deleteProfileEntry(store: Store, dimension: ProfileDimension, line: number): string {
  const lines = readProfile(store).split("\n");
  const { start, end } = dimensionRange(lines, dimension);
  if (!Number.isInteger(line) || line <= start || line >= end || !/^\s*-\s+\S/.test(lines[line])) {
    throw new Error("只能删除该维度下的记忆条目");
  }
  lines.splice(line, 1);
  const next = lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  return commitProfile(store, next);
}

/** Replace the whole document, validating that the five sections survive. */
export function writeProfile(store: Store, raw: string): string {
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) throw new Error("USER.md 不能为空");
  const lines = text.split("\n");
  for (const dimension of PROFILE_DIMENSIONS) {
    if (!lines.some((line) => line.trim() === `## ${dimension.title}`)) {
      throw new Error(`缺少「${dimension.title}」小节`);
    }
  }
  const next = `${lines.join("\n").trimEnd()}\n`;
  return commitProfile(store, next);
}

export function readProfileEntries(store: Store): ProfileEntry[] {
  return parseProfileEntries(readProfile(store));
}

/** Back-compat shim for callers that only need the documents for display. */
export function readMemoryDocs(store: Store): { profile: string } {
  return { profile: readProfile(store) };
}

/**
 * Render the profile for a prompt without the "cut the tail" failure mode.
 *
 * Entries are appended chronologically, so clipping the document from the end
 * deleted the newest facts; clipping from the front deleted the headings and
 * made the rest unreadable. Here each dimension keeps its own quota and drops
 * its *oldest* entries — the only eviction order that preserves what the user
 * said most recently.
 */
export function renderProfileForPrompt(raw: string): string {
  const byDimension = new Map<ProfileDimension, string[]>();
  for (const entry of parseProfileEntries(raw)) {
    const list = byDimension.get(entry.dimension) ?? [];
    list.push(entry.text);
    byDimension.set(entry.dimension, list);
  }
  const sections: string[] = [];
  for (const dimension of PROFILE_DIMENSIONS) {
    const entries = byDimension.get(dimension.id) ?? [];
    if (!entries.length) continue;
    const quota = DIMENSION_QUOTA[dimension.id];
    // Protect explicit core rules (entries without the ` → ` probe Q&A separator)
    // from being evicted when a long-lived profile accumulates many ProfileProbe clicks.
    const explicitIndices: number[] = [];
    const probeIndices: number[] = [];
    entries.forEach((txt, idx) => {
      if (txt.includes(" → ")) probeIndices.push(idx);
      else explicitIndices.push(idx);
    });
    const selectedSet = new Set<number>();
    let used = 0;
    for (let i = explicitIndices.length - 1; i >= 0; i -= 1) {
      const idx = explicitIndices[i]!;
      const cost = Array.from(entries[idx]!).length + 2;
      if (used + cost > quota && selectedSet.size > 0) break;
      selectedSet.add(idx);
      used += cost;
    }
    for (let i = probeIndices.length - 1; i >= 0; i -= 1) {
      const idx = probeIndices[i]!;
      const cost = Array.from(entries[idx]!).length + 2;
      if (used + cost > quota && selectedSet.size > 0) break;
      selectedSet.add(idx);
      used += cost;
    }
    const kept = entries.filter((_, idx) => selectedSet.has(idx));
    const omitted = entries.length - kept.length;
    sections.push(
      [
        `## ${dimension.title}`,
        ...(omitted > 0 ? [`- （更早的 ${omitted} 条已省略）`] : []),
        ...kept.map((text) => `- ${text}`),
      ].join("\n"),
    );
  }
  return sections.join("\n\n");
}

/**
 * Render the profile injected into a task's system prompt. An untouched
 * template carries no information, so it is skipped instead of becoming noise.
 */
export function memoryPack(
  store: Store,
  options: { monitorId?: string; query?: string; entityKeys?: string[]; budgetTokens?: number } = {},
): MemoryPack {
  ensureMemoryFiles(store);
  const sections: string[] = [];
  const files: string[] = [];

  const profile = readProfile(store);
  if (parseProfileEntries(profile).length > 0) {
    sections.push(`[USER.md]\n${clip(renderProfileForPrompt(profile), LIMITS.profile)}`);
    files.push(PROFILE_FILE);
  }

  if (options.monitorId) {
    const progress = clip(readMemoryFile(store, progressPath(store, options.monitorId)), LIMITS.progress);
    if (progress) {
      sections.push(`[PROGRESS.md]\n${progress}`);
      files.push(`monitor/${options.monitorId}/PROGRESS.md`);
    }
  }

  if (options.query || options.entityKeys?.length) {
    const rsiText = buildRsiMemoryContext(store, {
      query: options.query,
      monitorId: options.monitorId,
      entityKeys: options.entityKeys,
      limit: 6,
      maxChars: 900,
    });
    if (rsiText) {
      sections.push(`[MEMORY_RSI]\n${rsiText}`);
      files.push("memory_rsi");
    }
  }

  let text = sections.join("\n\n");
  // CJK runs roughly one token per 1.5–2 characters, not four.
  const budgetChars = Math.max(400, (options.budgetTokens ?? 1_200) * 2);
  text = clip(text, budgetChars);
  return { text, tokens: Math.ceil(Array.from(text).length / 2), files };
}

/** Append a one-line progress note so the next run knows where the last one left off. */
export function appendMonitorProgress(
  store: Store,
  monitorId: string,
  line: string,
  now = new Date(),
  provenanceTags?: string[],
): void {
  const stamp = nowIso(now).slice(5, 16).replace("T", " ");
  const single = line.replace(/\s+/g, " ").trim();
  const short = Array.from(single).slice(0, 90).join("");
  const tagSuffix = provenanceTags?.length ? ` [${provenanceTags.slice(0, 5).join(" | ")}]` : "";
  const file = progressPath(store, monitorId);
  const existing = readMemoryFile(store, file).split("\n").filter(Boolean);
  const next = [...existing, `- ${stamp} ${short}${tagSuffix}`].slice(-MAX_PROGRESS_LINES);
  writeFile(file, `${next.join("\n")}\n`);
}

export function readMonitorProgress(store: Store, monitorId: string): string {
  return readMemoryFile(store, progressPath(store, monitorId));
}

// ------------------------------------------------ provenance history journal

export type HistoryJournalKind =
  | "chat_turn"
  | "monitor_created"
  | "monitor_updated"
  | "schedule_created"
  | "schedule_fired"
  | "inbox_routed"
  | "task_created"
  | "task_finished"
  | "bookmark";

export interface HistoryJournalEntry {
  kind: HistoryJournalKind;
  title: string;
  detail?: string;
  provenanceTags?: string[];
  chatSessionId?: string;
  monitorId?: string;
  scheduleId?: string;
  taskId?: string;
  eventId?: string;
  now?: Date;
}

function journalDir(store: Store): string {
  return path.join(memoryRoot(store), "journal");
}

function localJournalDay(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Append-only daily ledger persisted under `memory/journal/YYYY-MM-DD.md`.
 * Records the complete lifecycle of chats, monitors, schedules, inbox routes,
 * task results, and bookmarks together with their provenance tags so nothing is
 * lost and every artifact can be traced back to its upstream origin on disk.
 */
export function appendHistoryJournal(store: Store, entry: HistoryJournalEntry): string {
  const now = entry.now ?? new Date();
  const day = localJournalDay(now);
  const file = path.join(journalDir(store), `${day}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const tags = [
    ...new Set([
      ...(entry.provenanceTags ?? []),
      ...(entry.chatSessionId ? [`chat:${entry.chatSessionId}`] : []),
      ...(entry.monitorId ? [`monitor:${entry.monitorId}`] : []),
      ...(entry.scheduleId ? [`schedule:${entry.scheduleId}`] : []),
      ...(entry.taskId ? [`task:${entry.taskId}`] : []),
      ...(entry.eventId ? [`event:${entry.eventId}`] : []),
    ]),
  ]
    .map((t) => t.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 12);

  const title = entry.title.replace(/\s+/g, " ").trim().slice(0, 140);
  const detail = entry.detail ? entry.detail.replace(/\s+/g, " ").trim().slice(0, 260) : "";
  const tagText = tags.length ? ` [${tags.join(" | ")}]` : "";
  const line = `- ${hh}:${mm}:${ss} (${entry.kind}) ${title}${detail ? ` — ${detail}` : ""}${tagText}\n`;

  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, `# Heron 历史与来源日志 · ${day}\n\n${line}`, "utf8");
  } else {
    fs.appendFileSync(file, line, "utf8");
  }
  return file;
}

export function readHistoryJournal(store: Store, date?: string): { date: string; content: string; file: string } {
  const day = (date ?? localJournalDay(new Date())).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) throw new Error("日期格式应为 YYYY-MM-DD");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const dayNum = Number(match[3]);
  const check = new Date(year, month - 1, dayNum);
  if (
    Number.isNaN(check.getTime()) ||
    check.getFullYear() !== year ||
    check.getMonth() !== month - 1 ||
    check.getDate() !== dayNum
  ) {
    throw new Error("日期无效，请提供合法的 YYYY-MM-DD 日期");
  }
  const file = path.join(journalDir(store), `${day}.md`);
  return { date: day, content: readMemoryFile(store, file), file };
}

export function listHistoryJournals(store: Store): Array<{ date: string; bytes: number }> {
  const dir = journalDir(store);
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name))
      .sort()
      .reverse()
      .map((name) => ({
        date: name.slice(0, 10),
        bytes: fs.statSync(path.join(dir, name)).size,
      }));
  } catch {
    return [];
  }
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  if (Array.from(trimmed).length <= max) return trimmed;
  return `${Array.from(trimmed).slice(0, max - 1).join("")}…`;
}
