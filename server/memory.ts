import fs from "node:fs";
import path from "node:path";
import type { MemoryPack } from "./core.js";
import { nowIso } from "./clock.js";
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

const PROFILE_FILE = "PROFILE.md";
const LIMITS = { profile: 4_000, progress: 1_200 } as const;
const MAX_PROGRESS_LINES = 12;

export const PROFILE_TEMPLATE = [
  "# PROFILE.md — 长期画像",
  "",
  "<!-- 只记录跨会话稳定的事实：身份、长期目标、关注领域、输出偏好、边界。一次任务的字数/格式、某条结论都不要写在这里。 -->",
  "",
  ...PROFILE_DIMENSIONS.flatMap((dimension) => [`## ${dimension.title}`, ""]),
].join("\n");

export interface ProfileEntry {
  dimension: ProfileDimension;
  /** 0-based line number in PROFILE.md. */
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
  return path.join(memoryRoot(store), "monitor", monitorId, "PROGRESS.md");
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

export function ensureMemoryFiles(store: Store): void {
  if (!fs.existsSync(profilePath(store))) writeFile(profilePath(store), PROFILE_TEMPLATE);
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
    .replace(/[a-zA-Z0-9]/g, "")
    .replace(/[\s，。；、,.!?！？：:【】\[\]"'“”]/g, "")
    .toLowerCase();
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

export function findSimilarProfileEntry(store: Store, content: string): ProfileEntry | undefined {
  const target = normalizeProfileText(content);
  if (target.length < 6) return undefined;
  for (const entry of parseProfileEntries(readProfile(store))) {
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
    .filter((entry) => entry.dimension !== dimension && isSimilarText(normalizeProfileText(entry.text), target))
    .sort((left, right) => right.line - left.line);
  for (const entry of duplicates) deleteProfileEntry(store, entry.dimension, entry.line);
  return duplicates.length;
}

function dimensionRange(lines: string[], dimension: ProfileDimension): { start: number; end: number } {
  const title = PROFILE_DIMENSIONS.find((item) => item.id === dimension)?.title;
  const start = lines.findIndex((line) => line.trim() === `## ${title}`);
  if (start < 0) throw new Error(`PROFILE.md 缺少「${title}」小节`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return { start, end };
}

/**
 * Append one durable fact to a dimension. Appending is the safe default: it
 * never rewrites what the user wrote by hand.
 */
export function appendProfileEntry(store: Store, dimension: ProfileDimension, content: string): string {
  const clean = content.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!clean) throw new Error("记忆内容不能为空");
  if (findSimilarProfileEntry(store, clean)) return readProfile(store);
  const lines = readProfile(store).split("\n");
  const { start, end } = dimensionRange(lines, dimension);
  let insertAt = end;
  while (insertAt > start + 1 && lines[insertAt - 1].trim() === "") insertAt -= 1;
  lines.splice(insertAt, 0, `- ${clean}`);
  const next = lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  writeFile(profilePath(store), next);
  return next;
}

/** Replace a whole dimension with one entry; only when the user asks to rewrite. */
export function replaceProfileSection(store: Store, dimension: ProfileDimension, content: string): string {
  const clean = content.replace(/\r\n/g, "\n").trim();
  if (!clean) throw new Error("记忆内容不能为空");
  const lines = readProfile(store).split("\n");
  const { start, end } = dimensionRange(lines, dimension);
  const body = clean
    .split("\n")
    .map((line) => (line.startsWith("- ") ? line : `- ${line.trim()}`))
    .filter((line) => line.trim() !== "-");
  const next = [...lines.slice(0, start + 1), "", ...body, "", ...lines.slice(end)]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd() + "\n";
  writeFile(profilePath(store), next);
  return next;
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
  writeFile(profilePath(store), next);
  return next;
}

export function deleteProfileEntry(store: Store, dimension: ProfileDimension, line: number): string {
  const lines = readProfile(store).split("\n");
  const { start, end } = dimensionRange(lines, dimension);
  if (!Number.isInteger(line) || line <= start || line >= end || !/^\s*-\s+\S/.test(lines[line])) {
    throw new Error("只能删除该维度下的记忆条目");
  }
  lines.splice(line, 1);
  const next = lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  writeFile(profilePath(store), next);
  return next;
}

/** Replace the whole document, validating that the five sections survive. */
export function writeProfile(store: Store, raw: string): string {
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) throw new Error("PROFILE.md 不能为空");
  const lines = text.split("\n");
  for (const dimension of PROFILE_DIMENSIONS) {
    if (!lines.some((line) => line.trim() === `## ${dimension.title}`)) {
      throw new Error(`缺少「${dimension.title}」小节`);
    }
  }
  const next = `${lines.join("\n").trimEnd()}\n`;
  writeFile(profilePath(store), next);
  return next;
}

export function readProfileEntries(store: Store): ProfileEntry[] {
  return parseProfileEntries(readProfile(store));
}

/** Back-compat shim for callers that only need the documents for display. */
export function readMemoryDocs(store: Store): { profile: string } {
  return { profile: readProfile(store) };
}

/**
 * Render the profile injected into a task's system prompt. An untouched
 * template carries no information, so it is skipped instead of becoming noise.
 */
export function memoryPack(
  store: Store,
  options: { monitorId?: string; budgetTokens?: number } = {},
): MemoryPack {
  ensureMemoryFiles(store);
  const sections: string[] = [];
  const files: string[] = [];

  const profile = readProfile(store);
  if (parseProfileEntries(profile).length > 0) {
    sections.push(`[PROFILE.md]\n${clip(profile, LIMITS.profile)}`);
    files.push(PROFILE_FILE);
  }

  if (options.monitorId) {
    const progress = clip(readMemoryFile(store, progressPath(store, options.monitorId)), LIMITS.progress);
    if (progress) {
      sections.push(`[PROGRESS.md]\n${progress}`);
      files.push(`monitor/${options.monitorId}/PROGRESS.md`);
    }
  }

  let text = sections.join("\n\n");
  const budgetChars = Math.max(400, (options.budgetTokens ?? 1_200) * 4);
  text = clip(text, budgetChars);
  return { text, tokens: Math.ceil(Array.from(text).length / 4), files };
}

/** Append a one-line progress note so the next run knows where the last one left off. */
export function appendMonitorProgress(
  store: Store,
  monitorId: string,
  line: string,
  now = new Date(),
): void {
  const stamp = nowIso(now).slice(5, 16).replace("T", " ");
  const single = line.replace(/\s+/g, " ").trim();
  const short = Array.from(single).slice(0, 90).join("");
  const file = progressPath(store, monitorId);
  const existing = readMemoryFile(store, file).split("\n").filter(Boolean);
  const next = [...existing, `- ${stamp} ${short}`].slice(-MAX_PROGRESS_LINES);
  writeFile(file, `${next.join("\n")}\n`);
}

export function readMonitorProgress(store: Store, monitorId: string): string {
  return readMemoryFile(store, progressPath(store, monitorId));
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  if (Array.from(trimmed).length <= max) return trimmed;
  return `${Array.from(trimmed).slice(0, max - 1).join("")}…`;
}
