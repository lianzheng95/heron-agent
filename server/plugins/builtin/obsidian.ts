/**
 * 本地 Markdown 知识库（Obsidian）source plugin.
 *
 * Reads a local Obsidian vault / Markdown directory completely offline: no
 * network calls, no cloud credentials. Every path is resolved via `realpathSync`
 * and verified to stay inside the vault root so symlinks and `..` cannot escape.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { isRealPathContained } from "../http-kit.js";

const MAX_SCAN_FILES = 2_000;
const MAX_DEPTH = 8;
const MAX_NOTE_BYTES = 512 * 1024;
const ABSTRACT_MAX_CHARS = 3_500;
const DEFAULT_IGNORE_DIRS = new Set([".obsidian", ".git", ".trash", "node_modules", ".stfolder"]);

export interface ParsedNote {
  relativePath: string;
  title: string;
  body: string;
  tags: string[];
  wikilinks: string[];
  openTodos: number;
  mtimeMs: number;
  modifiedAt: string;
  contentHash: string;
  truncated: boolean;
}

export interface VaultNoteEntry {
  relativePath: string;
  absPath: string;
  mtimeMs: number;
  size: number;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function isMarkdownFile(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, "").toLowerCase();
}

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  return isRealPathContained(rootReal, candidateReal);
}

export function resolveVaultRoot(rawPath: string): { ok: true; root: string } | { ok: false; error: string } {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { ok: false, error: "还没有配置本地知识库目录：请在「插件 → 本地知识库（Obsidian）」填写 vault 路径，或添加一个知识库来源。" };
  }
  let real: string;
  try {
    real = fs.realpathSync(trimmed);
  } catch {
    return { ok: false, error: `找不到本地知识库目录：${trimmed}` };
  }
  try {
    const stat = fs.statSync(real);
    if (!stat.isDirectory()) return { ok: false, error: `指定路径不是目录：${trimmed}` };
  } catch {
    return { ok: false, error: `无法访问本地知识库目录：${trimmed}` };
  }
  return { ok: true, root: real };
}

export function resolveVaultPathFromContext(context: Pick<PluginToolContext, "config" | "store">): string {
  const fromPlugin = str(context.config.vaultPath);
  if (fromPlugin) return fromPlugin;
  for (const source of context.store.listSources()) {
    if (source.type !== "obsidian") continue;
    const fromSource = str(source.config.path);
    if (fromSource) return fromSource;
  }
  return "";
}

function ignoreSetFrom(raw: unknown): Set<string> {
  const set = new Set<string>(DEFAULT_IGNORE_DIRS);
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string" && item.trim()) set.add(item.trim());
    }
  } else if (typeof raw === "string") {
    for (const item of raw.split(/[\r\n,]+/)) {
      if (item.trim()) set.add(item.trim());
    }
  }
  return set;
}

/**
 * Scan Markdown notes inside a vault directory, sorted newest-first by mtime.
 * Strictly checks `realpathSync` containment so escaping symlinks are skipped.
 */
export function scanVaultNotes(
  vaultDir: string,
  options: { includeSubfolders?: boolean; ignoreDirs?: unknown; subfolder?: string } = {},
): VaultNoteEntry[] {
  const resolved = resolveVaultRoot(vaultDir);
  if (!resolved.ok) throw new Error(resolved.error);
  const rootReal = resolved.root;
  const includeSubfolders = options.includeSubfolders !== false;
  const ignored = ignoreSetFrom(options.ignoreDirs);

  let startDir = rootReal;
  const sub = str(options.subfolder).replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (sub) {
    const candidate = path.resolve(rootReal, sub);
    let subReal: string;
    try {
      subReal = fs.realpathSync(candidate);
    } catch {
      throw new Error(`知识库中不存在子目录：${sub}`);
    }
    if (!isInsideRoot(rootReal, subReal) || !fs.statSync(subReal).isDirectory()) {
      throw new Error(`不允许访问知识库之外的目录：${sub}`);
    }
    startDir = subReal;
  }

  const found: VaultNoteEntry[] = [];
  const visitedDirs = new Set<string>();

  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_DEPTH || found.length >= MAX_SCAN_FILES) return;
    let dirReal: string;
    try {
      dirReal = fs.realpathSync(dir);
    } catch {
      return;
    }
    if (!isInsideRoot(rootReal, dirReal) || visitedDirs.has(dirReal)) return;
    visitedDirs.add(dirReal);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirReal, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (found.length >= MAX_SCAN_FILES) break;
      const name = entry.name;
      if (ignored.has(name)) continue;
      if (name.startsWith(".")) continue;
      const full = path.join(dirReal, name);

      let targetReal: string;
      let stat: fs.Stats;
      try {
        targetReal = fs.realpathSync(full);
        if (!isInsideRoot(rootReal, targetReal)) continue;
        stat = fs.statSync(targetReal);
      } catch {
        continue;
      }

      if (stat.isDirectory()) {
        if (includeSubfolders) walk(targetReal, depth + 1);
        continue;
      }
      if (!stat.isFile() || !isMarkdownFile(name)) continue;

      const relativePath = path.relative(rootReal, targetReal).replaceAll("\\", "/");
      found.push({ relativePath, absPath: targetReal, mtimeMs: stat.mtimeMs, size: stat.size });
    }
  };

  walk(startDir, 0);
  found.sort((left, right) => right.mtimeMs - left.mtimeMs || left.relativePath.localeCompare(right.relativePath));
  return found;
}

function readBoundedUtf8(filePath: string, maxBytes = MAX_NOTE_BYTES): { text: string; truncated: boolean } {
  const fd = fs.openSync(filePath, "r");
  try {
    const stat = fs.fstatSync(fd);
    const toRead = Math.min(stat.size, maxBytes);
    const buf = Buffer.alloc(toRead);
    let offset = 0;
    while (offset < toRead) {
      const bytes = fs.readSync(fd, buf, offset, toRead - offset, offset);
      if (bytes <= 0) break;
      offset += bytes;
    }
    const slice = buf.subarray(0, offset);
    const truncated = stat.size > maxBytes;
    let decoded = slice.toString("utf8");
    if (truncated && slice.length > 0) {
      const dec = new TextDecoder("utf-8", { fatal: true });
      for (let trim = 0; trim <= 3 && slice.length > trim; trim += 1) {
        try {
          decoded = dec.decode(slice.subarray(0, slice.length - trim));
          break;
        } catch {
          continue;
        }
      }
    }
    return {
      text: decoded.replace(/^\uFEFF/, ""),
      truncated,
    };
  } finally {
    fs.closeSync(fd);
  }
}

const FORBIDDEN_FM_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function stripFrontmatter(raw: string): { frontmatter: Record<string, string | string[]>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!match) return { frontmatter: Object.create(null) as Record<string, string | string[]>, body: raw };
  const fmText = match[1];
  const body = raw.slice(match[0].length);
  const frontmatter = Object.create(null) as Record<string, string | string[]>;
  let currentListKey: string | undefined;

  for (const line of fmText.split(/\r?\n/)) {
    const listItem = /^\s*-\s+(.+)$/.exec(line);
    if (listItem && currentListKey) {
      const value = listItem[1].trim().replace(/^["']|["']$/g, "");
      if (value) {
        const existing = frontmatter[currentListKey];
        if (Array.isArray(existing)) existing.push(value);
        else frontmatter[currentListKey] = [value];
      }
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) {
      currentListKey = undefined;
      continue;
    }
    const key = kv[1].toLowerCase();
    if (FORBIDDEN_FM_KEYS.has(key)) {
      currentListKey = undefined;
      continue;
    }
    const val = kv[2].trim();
    if (!val) {
      currentListKey = key;
      frontmatter[key] = [];
      continue;
    }
    currentListKey = undefined;
    if (val.startsWith("[") && val.endsWith("]")) {
      frontmatter[key] = val
        .slice(1, -1)
        .split(",")
        .map((part) => part.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    } else {
      frontmatter[key] = val.replace(/^["']|["']$/g, "");
    }
  }
  return { frontmatter, body };
}

/**
 * Parse Markdown frontmatter, `#tags`, `[[wikilinks]]`, title, and open todos.
 */
export function parseObsidianNote(
  relativePath: string,
  rawText: string,
  mtimeMs: number,
  truncated = false,
): ParsedNote {
  const { frontmatter, body } = stripFrontmatter(rawText);
  const tagSet = new Set<string>();

  const fmTags = frontmatter.tags ?? frontmatter.tag;
  if (Array.isArray(fmTags)) {
    for (const tag of fmTags) {
      const clean = normalizeTag(tag);
      if (clean) tagSet.add(clean);
    }
  } else if (typeof fmTags === "string") {
    for (const part of fmTags.split(/[,\s]+/)) {
      const clean = normalizeTag(part);
      if (clean) tagSet.add(clean);
    }
  }

  // Strip fenced and inline code before extracting inline #tags and [[wikilinks]].
  const withoutCode = body
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]+`/g, "");

  for (const match of withoutCode.matchAll(/(?:^|[\s(（])#([A-Za-z0-9_\u4e00-\u9fff][A-Za-z0-9_\-/\u4e00-\u9fff]*)/g)) {
    const clean = normalizeTag(match[1]);
    if (clean) tagSet.add(clean);
  }

  const linkSet = new Set<string>();
  for (const match of withoutCode.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const target = match[1].split("|")[0].split("#")[0].trim();
    if (target) linkSet.add(target);
  }

  const h1 = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const fmTitle = typeof frontmatter.title === "string" ? frontmatter.title.trim() : "";
  const fileBase = path.basename(relativePath).replace(/\.(md|markdown)$/i, "");
  const title = fmTitle || h1 || fileBase;

  const openTodos = (withoutCode.match(/^\s*[-*]\s+\[\s\]\s+/gm) ?? []).length;
  const contentHash = createHash("sha256").update(rawText).digest("hex").slice(0, 12);
  const modifiedAt = Number.isFinite(mtimeMs) && mtimeMs > 0 ? new Date(mtimeMs).toISOString() : new Date().toISOString();

  return {
    relativePath,
    title,
    body: body.trim(),
    tags: [...tagSet],
    wikilinks: [...linkSet],
    openTodos,
    mtimeMs,
    modifiedAt,
    contentHash,
    truncated,
  };
}

function loadParsedNotes(
  vaultDir: string,
  options: { includeSubfolders?: boolean; ignoreDirs?: unknown; tag?: string; subfolder?: string; limit?: number } = {},
): ParsedNote[] {
  const entries = scanVaultNotes(vaultDir, {
    includeSubfolders: options.includeSubfolders,
    ignoreDirs: options.ignoreDirs,
    subfolder: options.subfolder,
  });
  const requiredTag = options.tag ? normalizeTag(options.tag) : "";
  const limit = clampInt(options.limit, 20, 1, 200);

  const notes: ParsedNote[] = [];
  for (const entry of entries) {
    let read: { text: string; truncated: boolean };
    try {
      read = readBoundedUtf8(entry.absPath);
    } catch {
      continue;
    }
    const note = parseObsidianNote(entry.relativePath, read.text, entry.mtimeMs, read.truncated);
    if (requiredTag && !note.tags.some((tag) => tag === requiredTag || tag.startsWith(`${requiredTag}/`))) {
      continue;
    }
    notes.push(note);
    if (notes.length >= limit) break;
  }
  return notes;
}

export function fetchObsidianSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
): SourceItem[] {
  const vaultPath = str(source.config.path) || str(pluginConfig.vaultPath);
  if (!vaultPath) {
    throw new Error("本地知识库来源缺少目录路径 path。");
  }
  const tag = str(source.config.tag) || undefined;
  const includeSubfolders = source.config.includeSubfolders !== false;
  const maxItems = clampInt(source.config.maxItems, 10, 1, 30);

  const notes = loadParsedNotes(vaultPath, {
    includeSubfolders,
    ignoreDirs: pluginConfig.ignoreDirs,
    tag,
    limit: maxItems,
  });

  return notes.map((note) => {
    const relHash = createHash("sha256").update(note.relativePath).digest("hex").slice(0, 12);
    const meta = [
      `路径: ${note.relativePath}`,
      note.tags.length ? `标签: ${note.tags.map((t) => `#${t}`).join(" ")}` : "",
      note.wikilinks.length ? `关联笔记: ${note.wikilinks.slice(0, 8).join("、")}` : "",
      note.openTodos > 0 ? `未完成待办: ${note.openTodos} 条` : "",
      note.truncated ? "（原文较大已截断）" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const excerpt = note.body.replace(/\r\n/g, "\n").slice(0, ABSTRACT_MAX_CHARS);
    return {
      // Include contentHash so note edits produce a fresh inbox item while unchanged notes stay deduped.
      externalId: `obs:${relHash}:${note.contentHash}`,
      title: `[笔记] ${note.title}`.slice(0, 200),
      url: "",
      abstract: [meta, excerpt].filter(Boolean).join("\n\n").slice(0, 4_000) || undefined,
      publishedAt: note.modifiedAt,
    };
  });
}

export function searchVaultNotes(
  vaultDir: string,
  query: string,
  options: { tag?: string; ignoreDirs?: unknown; limit?: number } = {},
): Array<{ note: ParsedNote; matches: Array<{ line: number; snippet: string }> }> {
  const needle = query.trim().toLowerCase();
  const requiredTag = options.tag ? normalizeTag(options.tag) : "";
  if (!needle && !requiredTag) return [];
  const limit = clampInt(options.limit, 10, 1, 30);
  const entries = scanVaultNotes(vaultDir, { ignoreDirs: options.ignoreDirs });

  const results: Array<{ note: ParsedNote; matches: Array<{ line: number; snippet: string }> }> = [];
  for (const entry of entries) {
    let read: { text: string; truncated: boolean };
    try {
      read = readBoundedUtf8(entry.absPath);
    } catch {
      continue;
    }
    const note = parseObsidianNote(entry.relativePath, read.text, entry.mtimeMs, read.truncated);
    if (requiredTag && !note.tags.some((t) => t === requiredTag || t.startsWith(`${requiredTag}/`))) {
      continue;
    }
    const matches: Array<{ line: number; snippet: string }> = [];
    if (needle) {
      const titleHit =
        note.title.toLowerCase().includes(needle) ||
        note.relativePath.toLowerCase().includes(needle) ||
        note.tags.some((t) => t.includes(needle)) ||
        note.wikilinks.some((l) => l.toLowerCase().includes(needle));
      const lines = read.text.split(/\r?\n/);
      for (let i = 0; i < lines.length && matches.length < 3; i += 1) {
        if (lines[i].toLowerCase().includes(needle)) {
          matches.push({ line: i + 1, snippet: lines[i].trim().slice(0, 200) });
        }
      }
      if (!titleHit && matches.length === 0) continue;
    }
    results.push({ note, matches });
    if (results.length >= limit) break;
  }
  return results;
}

/**
 * Safely read a single note inside the vault by relative path or wikilink title.
 * Strictly prevents `..` traversal and escaping symlinks via `realpathSync`.
 */
export function readVaultNote(
  vaultDir: string,
  noteRef: string,
  options: { ignoreDirs?: unknown; maxChars?: number } = {},
): { note: ParsedNote; content: string; clipped: boolean } {
  const resolved = resolveVaultRoot(vaultDir);
  if (!resolved.ok) throw new Error(resolved.error);
  const rootReal = resolved.root;
  const raw = noteRef.trim().replaceAll("\\", "/").replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].trim();
  if (!raw) throw new Error("需要提供笔记路径或笔记名称。");
  if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw) || raw.split("/").includes("..")) {
    throw new Error("不允许访问知识库目录之外的路径。");
  }

  let targetAbs: string | undefined;
  const candidates = isMarkdownFile(raw) ? [raw] : [raw, `${raw}.md`];
  for (const candidate of candidates) {
    const abs = path.resolve(rootReal, candidate);
    try {
      const real = fs.realpathSync(abs);
      if (!isInsideRoot(rootReal, real)) {
        throw new Error("不允许通过符号链接访问知识库之外的文件。");
      }
      if (fs.statSync(real).isFile() && isMarkdownFile(real)) {
        targetAbs = real;
        break;
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("不允许")) throw error;
    }
  }

  // Fallback: match by wikilink basename inside vault (e.g. `[[Architecture]]` -> `design/Architecture.md`).
  if (!targetAbs) {
    const lowerTarget = raw.replace(/\.(md|markdown)$/i, "").toLowerCase();
    const match = scanVaultNotes(rootReal, { ignoreDirs: options.ignoreDirs }).find(
      (entry) => path.basename(entry.relativePath).replace(/\.(md|markdown)$/i, "").toLowerCase() === lowerTarget,
    );
    if (match) targetAbs = match.absPath;
  }

  if (!targetAbs) throw new Error(`在知识库中找不到笔记：${raw}`);
  const rel = path.relative(rootReal, targetAbs).replaceAll("\\", "/");
  const stat = fs.statSync(targetAbs);
  const { text, truncated } = readBoundedUtf8(targetAbs);
  const note = parseObsidianNote(rel, text, stat.mtimeMs, truncated);
  const maxChars = clampInt(options.maxChars, 8_000, 200, 20_000);
  const clipped = text.length > maxChars || truncated;
  return { note, content: text.slice(0, maxChars), clipped };
}

export async function testObsidianConnection(
  context: Pick<PluginToolContext, "config" | "store">,
): Promise<PluginTestResult> {
  const vaultPath = resolveVaultPathFromContext(context);
  const resolved = resolveVaultRoot(vaultPath);
  if (!resolved.ok) return { ok: false, message: resolved.error };
  try {
    const entries = scanVaultNotes(resolved.root, { ignoreDirs: context.config.ignoreDirs });
    if (!entries.length) {
      return { ok: true, message: `知识库目录可访问（${resolved.root}），但暂未找到 .md 笔记文件。`, detail: { count: 0 } };
    }
    const latest = entries[0];
    return {
      ok: true,
      message: `知识库连接正常：共索引 ${entries.length} 篇 Markdown 笔记，最近更新「${latest.relativePath}」`,
      detail: { count: entries.length, latest: latest.relativePath },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

// The reviewer receives the tool response, never the plugin's private config.
// A vault path can be registered under more than one label.
function vaultResult(ctx: PluginToolContext, vault: string, text: string) {
  const matches=ctx.store.listSources().filter(s=>s.type==="obsidian" &&
    str(s.config.path) && path.resolve(str(s.config.path))===path.resolve(vault));
  const label=matches.length===1 ? str(matches[0].name) : "";
  if(!label || label.length>100 || /[\\/\r\n=:]|(?:token|password|secret|api[_-]?key)/i.test(label))return toolOk(text);
  return toolOk("知识库："+label+"\n"+text);
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export const obsidianPlugin: PluginManifest = {
  id: "obsidian",
  name: "本地知识库（Obsidian）",
  description: "监听本地 Obsidian / Markdown 笔记目录的增量变更，支持按标签、全文与双向链接检索和阅读。",
  icon: "🗂️",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理理解你的个人笔记、项目文档与待办清单，变更自动入收件箱且全程离线隐私安全。",
  setupHint: "填写本地 Obsidian Vault 或任意 Markdown 文件夹路径即可（仅读取授权目录内文件，不上传外部服务）。",
  fields: [
    {
      key: "vaultPath",
      label: "本地知识库目录（Vault Path）",
      type: "path",
      required: true,
      placeholder: "E:\\Notes\\MyVault 或 ~/Documents/Obsidian",
      hint: "仅在本地读取 .md / .markdown 文件，自动跳过 .obsidian / .git / .trash 及越界软链接。",
    },
    {
      key: "ignoreDirs",
      label: "额外忽略目录（可选）",
      type: "string-list",
      placeholder: "templates, attachments",
      hint: "逗号或换行分隔，默认已跳过 .obsidian、.git、.trash、node_modules。",
    },
  ],
  source: {
    types: ["obsidian"],
    label: "本地 Markdown 知识库",
    description: "按本地笔记目录轮询新增与编辑过的 Markdown 文档。",
    observe: "poll",
    sourceFields: [
      {
        key: "path",
        label: "知识库或子目录路径",
        type: "path",
        required: true,
        placeholder: "E:\\Notes\\MyVault\\Projects",
      },
      {
        key: "tag",
        label: "仅关注标签（可选，不含 #）",
        type: "text",
        placeholder: "project 或 todo",
      },
      {
        key: "includeSubfolders",
        label: "递归扫描子目录",
        type: "boolean",
        default: true,
      },
      {
        key: "maxItems",
        label: "单次最多抓取篇数",
        type: "number",
        default: 10,
        min: 1,
        max: 30,
      },
    ],
    fetch: async ({ source, config }) => fetchObsidianSourceItems(source, config),
  },
  tools: [
    {
      name: "notes_recent",
      label: "最近更新笔记",
      description: "List recently modified Markdown notes in the local Obsidian vault, optionally filtered by tag or subfolder.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          tag: { type: "string", description: "Optional tag filter (without #)" },
          folder: { type: "string", description: "Optional subfolder relative to vault root" },
          limit: { type: "number", description: "Max notes (1-30, default 10)" },
        },
        additionalProperties: false,
      },
      execute: (context, args) => {
        const vault = resolveVaultPathFromContext(context);
        if (!vault) return toolFail("还没有配置本地知识库路径。");
        try {
          const notes = loadParsedNotes(vault, {
            ignoreDirs: context.config.ignoreDirs,
            tag: str(args.tag) || undefined,
            subfolder: str(args.folder) || undefined,
            limit: clampInt(args.limit, 10, 1, 30),
          });
          if (!notes.length) return vaultResult(context,vault,"知识库里没有符合条件的 Markdown 笔记。");
          context.onObservation?.({kind:"file",scope:createHash("sha256").update(JSON.stringify([vault,args.folder??"",args.tag??"",args.limit??10])).digest("hex"),
            items:notes.map(n=>({key:n.relativePath,value:n.contentHash,stamp:n.modifiedAt}))});
          const lines = notes.map((n) => {
            const tags = n.tags.length ? ` [${n.tags.map((t) => `#${t}`).join(" ")}]` : "";
            const todos = n.openTodos > 0 ? ` · ${n.openTodos}待办` : "";
            return `- ${n.modifiedAt.slice(0, 16).replace("T", " ")} ${n.title} (${n.relativePath})${tags}${todos}`;
          });
          return vaultResult(context,vault,`最近更新的 ${notes.length} 篇笔记：\n${lines.join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "notes_search",
      keywords: "笔记 随手记 知识库 备忘 双链 vault",
      label: "搜索本地笔记",
      description: "Search local Obsidian Markdown notes by keyword, tag, or wikilink name.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search keyword (matches title, body, tags, wikilinks)" },
          tag: { type: "string", description: "Optional tag filter (without #)" },
          limit: { type: "number", description: "Max results (1-20, default 10)" },
        },
        additionalProperties: false,
      },
      execute: (context, args) => {
        const vault = resolveVaultPathFromContext(context);
        if (!vault) return toolFail("还没有配置本地知识库路径。");
        const query = str(args.query);
        const tag = str(args.tag);
        if (!query && !tag) return toolFail("请至少提供 query 或 tag。");
        try {
          const hits = searchVaultNotes(vault, query, {
            tag: tag || undefined,
            ignoreDirs: context.config.ignoreDirs,
            limit: clampInt(args.limit, 10, 1, 20),
          });
          if (!hits.length) return vaultResult(context,vault,`在本地知识库中没有找到匹配的笔记。`);
          const lines = hits.map(({ note, matches }) => {
            const head = `- ${note.title} (${note.relativePath})${note.tags.length ? ` [${note.tags.map((t) => `#${t}`).join(" ")}]` : ""}`;
            const snippets = matches.map((m) => `  L${m.line}: ${m.snippet}`).join("\n");
            return snippets ? `${head}\n${snippets}` : head;
          });
          return vaultResult(context,vault,`找到 ${hits.length} 篇相关笔记：\n${lines.join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "notes_read",
      label: "阅读本地笔记",
      description: "Read the Markdown content of one note inside the Obsidian vault by relative path or [[wikilink]] name.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path (e.g. Projects/Heron.md) or wikilink note title" },
          maxChars: { type: "number", description: "Max characters to return (200-20000, default 8000)" },
        },
        required: ["path"],
        additionalProperties: false,
      },
      execute: (context, args) => {
        const vault = resolveVaultPathFromContext(context);
        if (!vault) return toolFail("还没有配置本地知识库路径。");
        try {
          const { note, content, clipped } = readVaultNote(vault, str(args.path), {
            ignoreDirs: context.config.ignoreDirs,
            maxChars: clampInt(args.maxChars, 8_000, 200, 20_000),
          });
          context.onObservation?.({kind:"file",scope:"note-detail",items:[{key:note.relativePath,value:note.contentHash,stamp:note.modifiedAt}]});
          const header = [
            `文件: ${note.relativePath}`,
            note.tags.length ? `标签: ${note.tags.map((t) => `#${t}`).join(" ")}` : "",
            note.wikilinks.length ? `双链: ${note.wikilinks.slice(0, 10).join("、")}` : "",
          ]
            .filter(Boolean)
            .join(" · ");
          return vaultResult(context,vault,`${header}\n\n${content}${clipped ? "\n…（内容已截断）" : ""}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【本地知识库（Obsidian）插件】\n" +
    "- 笔记内容来自用户本地 Markdown 知识库，重点提炼变更要点、未完成待办（- [ ]）与关联双链笔记。\n" +
    "- 需要查看关联双链或历史记录时，可调用 notes_search / notes_read；不要编造笔记中未写明的结论。",
  chatHint: "可检索并阅读本地 Obsidian / Markdown 知识库笔记、标签与双向链接。",
  test: (context) => testObsidianConnection(context),
};
