/**
 * Local File Structural Snapshot, `git diff`-Style Change Summarizer &
 * Zero-Feishu External Local Document / PPT / Office Perception Engine.
 *
 * Covers two scenarios seamlessly:
 * 1. Files inside Heron's bound workspaces / Git repositories (text/code `+lines/-lines`
 *    & changed headings/functions, plus `.pptx` / `.docx` / `.xlsx` / `.pdf` structural diffs).
 * 2. Files created or edited OUTSIDE Heron (e.g. user creates a local PowerPoint `.pptx`
 *    on Desktop, in Documents, or anywhere on disk opened in Office / WPS, without Feishu):
 *    discovered via OS Recent shortcuts (`%APPDATA%\Microsoft\Windows\Recent/*.lnk`,
 *    Office/WPS Recent, XDG `recently-used.xbel`) + shallow Desktop/Documents/watchedDirs scan.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDocxZip, parseDocx } from "./apps/docs/import-docx.js";
import type { DocBlock } from "./apps/docs/model.js";
import { parsePptx } from "./apps/slides/import.js";
import { decodeSmartChineseBuffer } from "./plugins/builtin/ashare.js";
import { extractPdfText } from "./resume.js";
import type { Store } from "./store.js";

export type LocalFileCategory = "pptx" | "docx" | "xlsx" | "pdf" | "markdown" | "code" | "data" | "text";

export interface LocalFileSnapshot {
  filePath: string;
  category: LocalFileCategory;
  sizeBytes: number;
  mtimeMs: number;
  recordedAt: string;
  // Text / Markdown / Code
  lineCount?: number;
  wordCount?: number;
  headings?: string[];
  lineFingerprints?: string[]; // capped sample of normalized lines for +added / -deleted diffing
  // PPTX
  slideCount?: number;
  slideTitles?: string[];
  // XLSX
  sheetNames?: string[];
  cellCount?: number;
  formulaCount?: number;
}

export interface LocalFileDiffReport {
  filePath: string;
  fileName: string;
  category: LocalFileCategory;
  categoryLabel: string;
  isNewFile: boolean;
  isExternalLocal: boolean;
  locationLabel: string;
  title: string;
  summary: string;
  snapshot: LocalFileSnapshot;
  metrics: {
    linesAdded?: number;
    linesDeleted?: number;
    wordDelta?: number;
    slideCount?: number;
    slideDelta?: number;
    sheetCount?: number;
    cellDelta?: number;
    formulaDelta?: number;
    changedSections?: string[];
  };
}

const AUTHORED_EXTERNAL_EXTENSIONS = new Set([
  ".pptx",
  ".docx",
  ".xlsx",
  ".pdf",
  ".md",
  ".markdown",
  ".txt",
  ".csv",
  ".tsv",
  ".tex",
  ".ipynb",
  ".beancount",
  ".py",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".go",
  ".rs",
  ".java",
  ".sql",
]);

const WORKSPACE_SKIP_EXTENSIONS =
  /\.(log|tmp|bak|lock|sqlite|db|db-wal|db-shm|exe|dll|so|dylib|zip|tar|gz|7z|rar|png|jpg|jpeg|webp|gif|ico|mp4|webm|mp3|wav|woff|woff2|ttf|eot|lnk)$/i;

const SENSITIVE_FILENAME_RE =
  /(^\.env($|\.)|credentials|secrets?\.|id_rsa|id_ed25519|\.pem$|\.key$|\.pfx$|\.p12$|alwayson\.db)/i;

const IGNORED_TEMP_SEGMENT_RE = /(^|[\\/])AppData[\\/]Local[\\/]Temp([\\/]|$)/i;
const IGNORED_PATH_SEGMENT_RE =
  /(^|[\\/])(node_modules|\.git|dist|dist-test|release|\.tmp[^\\/]*|\.heron|\$Recycle\.Bin|System Volume Information|__pycache__|\.venv|venv|\.cache)([\\/]|$)/i;

export function classifyFileCategory(filePath: string): { category: LocalFileCategory; label: string } {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".pptx") return { category: "pptx", label: "本地演示文稿 (PPT)" };
  if (ext === ".docx") return { category: "docx", label: "本地 Word 文档" };
  if (ext === ".xlsx") return { category: "xlsx", label: "本地 Excel 表格" };
  if (ext === ".pdf") return { category: "pdf", label: "本地 PDF 文档" };
  if (ext === ".md" || ext === ".markdown") return { category: "markdown", label: "Markdown 文档" };
  if (ext === ".csv" || ext === ".tsv" || ext === ".json" || ext === ".beancount") {
    return { category: "data", label: "本地数据/台账文件" };
  }
  if (
    [
      ".ts",
      ".tsx",
      ".js",
      ".jsx",
      ".mjs",
      ".cjs",
      ".py",
      ".go",
      ".rs",
      ".java",
      ".c",
      ".cpp",
      ".h",
      ".sql",
      ".sh",
      ".ps1",
      ".ipynb",
    ].includes(ext)
  ) {
    return { category: "code", label: "代码文件" };
  }
  return { category: "text", label: "文本文件" };
}

export function isSafeUserWorkFile(filePath: string, externalOnly = false, allowOsTempDir = false): boolean {
  const base = path.basename(filePath);
  if (!base || base.startsWith("~$") || base.startsWith(".~")) return false; // Office lock files
  if (SENSITIVE_FILENAME_RE.test(base)) return false;
  if (IGNORED_PATH_SEGMENT_RE.test(filePath)) return false;
  if (!allowOsTempDir && IGNORED_TEMP_SEGMENT_RE.test(filePath)) return false;
  if (WORKSPACE_SKIP_EXTENSIONS.test(base)) return false;
  if (externalOnly) {
    return AUTHORED_EXTERNAL_EXTENSIONS.has(path.extname(base).toLowerCase());
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* MS-SHLLINK (`.lnk`) Binary Shortcut Parser & Builder                       */
/* -------------------------------------------------------------------------- */

function readNullTerminatedUtf16Le(buf: Buffer, offset: number, maxEnd: number): string {
  const end = Math.min(buf.length, maxEnd);
  let pos = offset;
  while (pos + 1 < end) {
    if (buf[pos] === 0 && buf[pos + 1] === 0) break;
    pos += 2;
  }
  return buf.subarray(offset, pos).toString("utf16le");
}

function readNullTerminatedAnsi(buf: Buffer, offset: number, maxEnd: number): string {
  const end = Math.min(buf.length, maxEnd);
  let pos = offset;
  while (pos < end && buf[pos] !== 0) pos += 1;
  return decodeSmartChineseBuffer(buf.subarray(offset, pos));
}

/**
 * Parse a Windows `.lnk` Shell Link buffer (`[MS-SHLLINK]`) and return the target local file path.
 * Pure Buffer implementation: zero external commands, < 0.05ms per shortcut.
 */
export function resolveWindowsLnkTarget(buf: Buffer): string | undefined {
  if (buf.length < 76) return undefined;
  const headerSize = buf.readUInt32LE(0);
  if (headerSize !== 0x4c) return undefined;
  // LinkCLSID prefix 00021401-0000-0000
  if (buf.readUInt32LE(4) !== 0x00021401) return undefined;

  const linkFlags = buf.readUInt32LE(20);
  const hasTargetIdList = (linkFlags & 0x01) !== 0;
  const hasLinkInfo = (linkFlags & 0x02) !== 0;
  const hasName = (linkFlags & 0x04) !== 0;
  const hasRelativePath = (linkFlags & 0x08) !== 0;
  const hasWorkingDir = (linkFlags & 0x10) !== 0;
  const isUnicode = (linkFlags & 0x80) !== 0;

  let offset = 76;
  if (hasTargetIdList) {
    if (offset + 2 > buf.length) return undefined;
    const idListSize = buf.readUInt16LE(offset);
    offset += 2 + idListSize;
  }

  if (hasLinkInfo && offset + 28 <= buf.length) {
    const infoStart = offset;
    const infoSize = buf.readUInt32LE(infoStart);
    const infoHeaderSize = buf.readUInt32LE(infoStart + 4);
    const infoFlags = buf.readUInt32LE(infoStart + 8);
    const infoEnd = Math.min(buf.length, infoStart + infoSize);
    if ((infoFlags & 0x01) !== 0) {
      let basePath = "";
      let suffix = "";
      if (infoHeaderSize >= 0x24 && infoStart + 36 <= buf.length) {
        const baseUniOff = buf.readUInt32LE(infoStart + 28);
        const suffixUniOff = buf.readUInt32LE(infoStart + 32);
        if (baseUniOff > 0 && infoStart + baseUniOff < infoEnd) {
          basePath = readNullTerminatedUtf16Le(buf, infoStart + baseUniOff, infoEnd);
        }
        if (suffixUniOff > 0 && infoStart + suffixUniOff < infoEnd) {
          suffix = readNullTerminatedUtf16Le(buf, infoStart + suffixUniOff, infoEnd);
        }
      }
      if (!basePath) {
        const baseOff = buf.readUInt32LE(infoStart + 16);
        const suffixOff = buf.readUInt32LE(infoStart + 24);
        if (baseOff > 0 && infoStart + baseOff < infoEnd) {
          basePath = readNullTerminatedAnsi(buf, infoStart + baseOff, infoEnd);
        }
        if (suffixOff > 0 && infoStart + suffixOff < infoEnd) {
          suffix = readNullTerminatedAnsi(buf, infoStart + suffixOff, infoEnd);
        }
      }
      const combined = suffix
        ? basePath.endsWith("\\") || suffix.startsWith("\\")
          ? `${basePath}${suffix}`
          : `${basePath}\\${suffix}`
        : basePath;
      if (combined && (/^[A-Za-z]:[\\/]/.test(combined) || combined.startsWith("/"))) {
        return path.normalize(combined);
      }
    }
    offset += infoSize;
  }

  // Fallback: read StringData fields (Name -> RelativePath -> WorkingDir)
  const readCountedString = (): string | undefined => {
    if (offset + 2 > buf.length) return undefined;
    const charCount = buf.readUInt16LE(offset);
    offset += 2;
    const byteLen = isUnicode ? charCount * 2 : charCount;
    if (offset + byteLen > buf.length) return undefined;
    const str = isUnicode
      ? buf.subarray(offset, offset + byteLen).toString("utf16le")
      : decodeSmartChineseBuffer(buf.subarray(offset, offset + byteLen));
    offset += byteLen;
    return str;
  };

  if (hasName) readCountedString();
  const relPath = hasRelativePath ? readCountedString() : undefined;
  const workDir = hasWorkingDir ? readCountedString() : undefined;
  if (workDir && relPath) {
    return path.resolve(workDir, relPath);
  }
  if (relPath && (/^[A-Za-z]:[\\/]/.test(relPath) || relPath.startsWith("/"))) {
    return path.normalize(relPath);
  }
  return undefined;
}

/**
 * Create a spec-compliant minimal MS-SHLLINK `.lnk` buffer pointing to `targetPath`
 * (used by unit & E2E tests to verify Windows Recent `.lnk` shortcut resolution).
 */
export function createMinimalWindowsLnkBuffer(targetPath: string): Buffer {
  const normalized = path.resolve(targetPath);
  const header = Buffer.alloc(76, 0);
  header.writeUInt32LE(0x4c, 0); // HeaderSize
  header.writeUInt32LE(0x00021401, 4); // LinkCLSID
  header.writeUInt32LE(0x02 | 0x80, 20); // LinkFlags: HasLinkInfo | IsUnicode

  const ansiBytes = Buffer.concat([Buffer.from(normalized, "utf8"), Buffer.from([0])]);
  const uniBytes = Buffer.concat([Buffer.from(normalized, "utf16le"), Buffer.from([0, 0])]);
  const emptyAnsi = Buffer.from([0]);
  const emptyUni = Buffer.from([0, 0]);

  const infoHeaderSize = 0x24; // 36 bytes
  const volIdOffset = infoHeaderSize;
  const volId = Buffer.alloc(17, 0);
  volId.writeUInt32LE(17, 0);
  volId.writeUInt32LE(3, 4); // DRIVE_FIXED
  volId.writeUInt32LE(16, 12);

  const baseAnsiOff = volIdOffset + volId.length;
  const suffixAnsiOff = baseAnsiOff + ansiBytes.length;
  const baseUniOff = suffixAnsiOff + emptyAnsi.length;
  const suffixUniOff = baseUniOff + uniBytes.length;
  const totalInfoSize = suffixUniOff + emptyUni.length;

  const infoHeader = Buffer.alloc(infoHeaderSize, 0);
  infoHeader.writeUInt32LE(totalInfoSize, 0);
  infoHeader.writeUInt32LE(infoHeaderSize, 4);
  infoHeader.writeUInt32LE(0x01, 8); // VolumeIDAndLocalBasePath
  infoHeader.writeUInt32LE(volIdOffset, 12);
  infoHeader.writeUInt32LE(baseAnsiOff, 16);
  infoHeader.writeUInt32LE(0, 20);
  infoHeader.writeUInt32LE(suffixAnsiOff, 24);
  infoHeader.writeUInt32LE(baseUniOff, 28);
  infoHeader.writeUInt32LE(suffixUniOff, 32);

  return Buffer.concat([header, infoHeader, volId, ansiBytes, emptyAnsi, uniBytes, emptyUni]);
}

/* -------------------------------------------------------------------------- */
/* Structural File Snapshot & Diff Engine                                     */
/* -------------------------------------------------------------------------- */

function countWordsSimple(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
  const latin = (text.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ").match(/[A-Za-z0-9_]+/g) ?? []).length;
  return cjk + latin;
}

function extractTextHeadings(text: string, ext: string): string[] {
  const headings: string[] = [];
  const lines = text.split(/\r?\n/).slice(0, 800);
  const isMd = ext === ".md" || ext === ".markdown";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (isMd) {
      const m = /^#{1,3}\s+(.{1,60})$/.exec(trimmed);
      if (m) headings.push(m[1]!.trim());
    } else {
      const fn =
        /^(?:export\s+)?(?:async\s+)?(?:function|class|interface|type)\s+([A-Za-z0-9_$]{2,48})/.exec(trimmed) ??
        /^(?:def|class)\s+([A-Za-z0-9_]{2,48})/.exec(trimmed);
      if (fn) headings.push(fn[1]!);
    }
    if (headings.length >= 16) break;
  }
  return [...new Set(headings)];
}

function parseXlsxSnapshot(buf: Buffer): { sheetNames: string[]; cellCount: number; formulaCount: number } {
  const zip = openDocxZip(buf);
  const wbXml = zip.text("xl/workbook.xml") ?? "";
  const sheetNames: string[] = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\bname=["']([^"']+)["']/gi)) {
    if (m[1]) sheetNames.push(m[1]);
  }
  let cellCount = 0;
  let formulaCount = 0;
  for (const entryName of zip.names) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/i.test(entryName)) continue;
    const xml = zip.text(entryName) ?? "";
    cellCount += (xml.match(/<v\b|<is\b/g) ?? []).length;
    formulaCount += (xml.match(/<f\b/g) ?? []).length;
  }
  return { sheetNames, cellCount, formulaCount };
}

function parsePptxSnapshot(buf: Buffer): { slideCount: number; slideTitles: string[]; wordCount: number } {
  const parsed = parsePptx(buf);
  const slideTitles: string[] = [];
  let wordCount = 0;
  for (let i = 0; i < parsed.deck.slides.length; i += 1) {
    const slide = parsed.deck.slides[i]!;
    let firstTitle = "";
    for (const el of slide.elements) {
      if (el.type === "text") {
        const text = el.paragraphs
          .map((p) => p.runs.map((r) => r.text).join(""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (text) {
          wordCount += countWordsSimple(text);
          if (!firstTitle) firstTitle = text.slice(0, 32);
        }
      } else if (el.type === "shape" && el.text) {
        wordCount += countWordsSimple(el.text);
        if (!firstTitle) firstTitle = el.text.trim().slice(0, 32);
      } else if (el.type === "table") {
        const cellText = el.rows.flat().join(" ");
        wordCount += countWordsSimple(cellText);
      }
    }
    if (slide.notes) wordCount += countWordsSimple(slide.notes);
    slideTitles.push(firstTitle || `第${i + 1}页`);
  }
  return {
    slideCount: parsed.deck.slides.length,
    slideTitles,
    wordCount,
  };
}

function extractDocBlockText(b: DocBlock): string {
  const spanTxt = (b.spans ?? [])
    .map((s) => (typeof s?.text === "string" ? s.text : ""))
    .join("");
  if (b.type === "table" && Array.isArray(b.rows)) {
    return `${spanTxt} ${b.rows.flat().join(" ")}`.trim();
  }
  return spanTxt.trim();
}

function parseDocxSnapshot(buf: Buffer): { headings: string[]; wordCount: number; blockCount: number } {
  const parsed = parseDocx(buf);
  const headings: string[] = [];
  let wordCount = 0;
  const walk = (blocks: DocBlock[]) => {
    for (const b of blocks) {
      const txt = extractDocBlockText(b);
      if (txt) wordCount += countWordsSimple(txt);
      if (b.type === "heading" && txt && headings.length < 16) {
        headings.push(txt.slice(0, 40));
      }
      if (b.children?.length) walk(b.children);
      if (b.columns?.length) {
        for (const col of b.columns) walk(col);
      }
    }
  };
  walk(parsed.content.blocks);
  return { headings, wordCount, blockCount: parsed.content.blocks.length };
}

export function buildFileSnapshot(filePath: string, stat?: fs.Stats): LocalFileSnapshot | undefined {
  try {
    const st = stat ?? fs.statSync(filePath);
    if (!st.isFile() || st.size > 20 * 1024 * 1024) return undefined;
    const { category } = classifyFileCategory(filePath);
    const base: LocalFileSnapshot = {
      filePath,
      category,
      sizeBytes: st.size,
      mtimeMs: st.mtimeMs,
      recordedAt: new Date().toISOString(),
    };

    if (category === "pptx") {
      const buf = fs.readFileSync(filePath);
      const ppt = parsePptxSnapshot(buf);
      return {
        ...base,
        slideCount: ppt.slideCount,
        slideTitles: ppt.slideTitles,
        wordCount: ppt.wordCount,
      };
    }

    if (category === "docx") {
      const buf = fs.readFileSync(filePath);
      const doc = parseDocxSnapshot(buf);
      return {
        ...base,
        headings: doc.headings,
        wordCount: doc.wordCount,
        lineCount: doc.blockCount,
      };
    }

    if (category === "xlsx") {
      const buf = fs.readFileSync(filePath);
      const xls = parseXlsxSnapshot(buf);
      return {
        ...base,
        sheetNames: xls.sheetNames,
        cellCount: xls.cellCount,
        formulaCount: xls.formulaCount,
      };
    }

    if (category === "pdf") {
      const buf = fs.readFileSync(filePath);
      const txt = extractPdfText(buf);
      const firstLines = txt
        .split(/\n+/)
        .map((l) => l.trim())
        .filter((l) => l.length >= 3)
        .slice(0, 5)
        .map((l) => l.slice(0, 36));
      return {
        ...base,
        wordCount: countWordsSimple(txt),
        lineCount: txt ? txt.split(/\n/).length : 0,
        headings: firstLines,
      };
    }

    // Text / Markdown / Code / Data (read up to 384 KB)
    const maxRead = Math.min(st.size, 384 * 1024);
    const fd = fs.openSync(filePath, "r");
    let rawBuf: Buffer;
    try {
      rawBuf = Buffer.alloc(maxRead);
      fs.readSync(fd, rawBuf, 0, maxRead, 0);
    } finally {
      fs.closeSync(fd);
    }
    // Skip unexpected binary files
    if (rawBuf.subarray(0, Math.min(4096, rawBuf.length)).includes(0)) {
      return base;
    }
    const text = rawBuf.toString("utf8");
    const rawLines = text.split(/\r?\n/);
    const fingerprints = rawLines
      .slice(0, 2500)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => (l.length > 96 ? `${l.slice(0, 88)}#${l.length}` : l));
    return {
      ...base,
      lineCount: rawLines.length,
      wordCount: countWordsSimple(text),
      headings: extractTextHeadings(text, path.extname(filePath).toLowerCase()),
      lineFingerprints: fingerprints,
    };
  } catch {
    return undefined;
  }
}

/** Multiset line-frequency diff (`git diff --shortstat` equivalent for untracked/non-git text files). */
export function computeFingerprintDiff(
  before: string[] | undefined,
  after: string[] | undefined,
): { added: number; deleted: number } {
  const prev = before ?? [];
  const next = after ?? [];
  const counts = new Map<string, number>();
  for (const line of prev) counts.set(line, (counts.get(line) ?? 0) + 1);
  let shared = 0;
  for (const line of next) {
    const left = counts.get(line) ?? 0;
    if (left > 0) {
      shared += 1;
      counts.set(line, left - 1);
    }
  }
  return {
    added: Math.max(0, next.length - shared),
    deleted: Math.max(0, prev.length - shared),
  };
}

interface StoredSnapshotEnvelope {
  latest: LocalFileSnapshot;
  sessionBaseline?: LocalFileSnapshot;
  sessionStartedAtMs?: number;
}

function snapshotFileFor(store: Store, filePath: string): string {
  const dir = path.join(store.dir, ".heron", "file-snapshots");
  fs.mkdirSync(dir, { recursive: true });
  const key = crypto.createHash("sha256").update(path.resolve(filePath).toLowerCase()).digest("hex").slice(0, 20);
  return path.join(dir, `${key}.json`);
}

/**
 * Inspect `filePath`, compare against its stored baseline snapshot (rolling 30-min session),
 * persist the updated snapshot, and return a structured `LocalFileDiffReport` (or `undefined`
 * if `mtimeMs` & `sizeBytes` did not change since the last recorded scan).
 */
export function inspectAndDiffLocalFile(
  store: Store,
  filePath: string,
  context: {
    locationLabel: string;
    relLabel?: string;
    isExternalLocal: boolean;
    sessionWindowMs?: number;
  },
): LocalFileDiffReport | undefined {
  let st: fs.Stats;
  try {
    st = fs.statSync(filePath);
  } catch {
    return undefined;
  }
  if (!st.isFile()) return undefined;

  const snapFile = snapshotFileFor(store, filePath);
  let envelope: StoredSnapshotEnvelope | undefined;
  try {
    if (fs.existsSync(snapFile)) {
      envelope = JSON.parse(fs.readFileSync(snapFile, "utf8")) as StoredSnapshotEnvelope;
    }
  } catch {
    envelope = undefined;
  }

  // Unchanged since last scan -> skip completely so periodic scans never emit duplicate rows
  if (
    envelope?.latest &&
    Math.abs(envelope.latest.mtimeMs - st.mtimeMs) < 1 &&
    envelope.latest.sizeBytes === st.size
  ) {
    return undefined;
  }

  const current = buildFileSnapshot(filePath, st);
  if (!current) return undefined;

  const windowMs = context.sessionWindowMs ?? 30 * 60_000;
  const nowMs = Date.now();
  const inRollingSession =
    Boolean(envelope?.sessionStartedAtMs) && nowMs - (envelope?.sessionStartedAtMs ?? 0) <= windowMs;

  const baseline = inRollingSession
    ? (envelope?.sessionBaseline ?? envelope?.latest)
    : envelope?.latest;

  const nextEnvelope: StoredSnapshotEnvelope = {
    latest: current,
    sessionBaseline: inRollingSession
      ? (envelope?.sessionBaseline ?? envelope?.latest ?? current)
      : (envelope?.latest ?? current),
    sessionStartedAtMs: inRollingSession ? envelope?.sessionStartedAtMs : nowMs,
  };
  try {
    fs.writeFileSync(snapFile, JSON.stringify(nextEnvelope), "utf8");
  } catch {
    // non-fatal
  }

  const fileName = context.relLabel || path.basename(filePath);
  const { category, label: categoryLabel } = classifyFileCategory(filePath);
  const recentlyBorn = st.birthtimeMs > 0 && Math.abs(st.mtimeMs - st.birthtimeMs) < 10 * 60_000;
  const isNewFile = !baseline && (recentlyBorn || context.isExternalLocal || (current.mtimeMs >= nowMs - 2 * 3_600_000));
  const locPrefix = context.isExternalLocal
    ? `本机目录「${context.locationLabel}」`
    : `工作区「${context.locationLabel}」`;

  // 1. PowerPoint (.pptx)
  if (category === "pptx") {
    const slides = current.slideCount ?? 0;
    const titles = (current.slideTitles ?? []).filter((t) => !/^第\d+页$/.test(t));
    if (!baseline) {
      const preview = titles.slice(0, 4).map((t) => `「${t}」`).join("、");
      return {
        filePath,
        fileName,
        category,
        categoryLabel,
        isNewFile: true,
        isExternalLocal: context.isExternalLocal,
        locationLabel: context.locationLabel,
        title: `${context.isExternalLocal ? "本地新建/更新 PPT" : "新建演示文稿"}《${path.basename(filePath)}》`,
        summary: `在${locPrefix}感知到本地 PPT《${fileName}》（共 ${slides} 页${current.wordCount ? `，约 ${current.wordCount} 字` : ""}${preview ? `；核心页面：${preview}` : ""}）。`,
        snapshot: current,
        metrics: {
          slideCount: slides,
          wordDelta: current.wordCount,
          changedSections: titles.slice(0, 5),
        },
      };
    }
    const prevSlides = baseline.slideCount ?? slides;
    const slideDelta = slides - prevSlides;
    const wordDelta = (current.wordCount ?? 0) - (baseline.wordCount ?? 0);
    const prevSet = new Set(baseline.slideTitles ?? []);
    const changedSlides = (current.slideTitles ?? []).filter((t) => !prevSet.has(t) && !/^第\d+页$/.test(t));
    const pagePart =
      slideDelta !== 0
        ? `页数 ${prevSlides} → ${slides} 页（${slideDelta > 0 ? `+${slideDelta}` : slideDelta} 页）`
        : `共 ${slides} 页`;
    const wordPart = wordDelta !== 0 ? `，字数 ${wordDelta > 0 ? `+${wordDelta}` : wordDelta}` : "";
    const secPart = changedSlides.length
      ? `；新增/修改页面：${changedSlides.slice(0, 4).map((s) => `「${s}」`).join("、")}`
      : "";
    return {
      filePath,
      fileName,
      category,
      categoryLabel,
      isNewFile: false,
      isExternalLocal: context.isExternalLocal,
      locationLabel: context.locationLabel,
      title: `编辑本地 PPT《${path.basename(filePath)}》`,
      summary: `在${locPrefix}修改了 PPT《${fileName}》（${pagePart}${wordPart}${secPart}）。`,
      snapshot: current,
      metrics: {
        slideCount: slides,
        slideDelta,
        wordDelta,
        changedSections: changedSlides.slice(0, 5),
      },
    };
  }

  // 2. Word (.docx) & PDF (.pdf)
  if (category === "docx" || category === "pdf") {
    const noun = category === "docx" ? "Word 文档" : "PDF 文档";
    const headings = current.headings ?? [];
    if (!baseline) {
      const hPreview = headings.slice(0, 4).map((h) => `「${h}」`).join("、");
      return {
        filePath,
        fileName,
        category,
        categoryLabel,
        isNewFile: true,
        isExternalLocal: context.isExternalLocal,
        locationLabel: context.locationLabel,
        title: `${context.isExternalLocal ? `本地新建/更新 ${noun}` : `新建 ${noun}`}《${path.basename(filePath)}》`,
        summary: `在${locPrefix}保存了${noun}《${fileName}》（约 ${current.wordCount ?? 0} 字${hPreview ? `；章节摘要：${hPreview}` : ""}）。`,
        snapshot: current,
        metrics: {
          wordDelta: current.wordCount,
          changedSections: headings.slice(0, 5),
        },
      };
    }
    const wordDelta = (current.wordCount ?? 0) - (baseline.wordCount ?? 0);
    const prevH = new Set(baseline.headings ?? []);
    const newHeadings = headings.filter((h) => !prevH.has(h));
    return {
      filePath,
      fileName,
      category,
      categoryLabel,
      isNewFile: false,
      isExternalLocal: context.isExternalLocal,
      locationLabel: context.locationLabel,
      title: `编辑本地${noun}《${path.basename(filePath)}》`,
      summary: `在${locPrefix}更新了${noun}《${fileName}》（当前约 ${current.wordCount ?? 0} 字${wordDelta !== 0 ? `，字数 ${wordDelta > 0 ? `+${wordDelta}` : wordDelta}` : ""}${newHeadings.length ? `；新增/调整章节：${newHeadings.slice(0, 4).map((h) => `「${h}」`).join("、")}` : ""}）。`,
      snapshot: current,
      metrics: {
        wordDelta,
        changedSections: newHeadings.slice(0, 5),
      },
    };
  }

  // 3. Excel (.xlsx)
  if (category === "xlsx") {
    const sheets = current.sheetNames ?? [];
    if (!baseline) {
      return {
        filePath,
        fileName,
        category,
        categoryLabel,
        isNewFile: true,
        isExternalLocal: context.isExternalLocal,
        locationLabel: context.locationLabel,
        title: `${context.isExternalLocal ? "本地新建/更新 Excel 表格" : "新建 Excel 表格"}《${path.basename(filePath)}》`,
        summary: `在${locPrefix}保存了表格《${fileName}》（共 ${sheets.length || 1} 张工作表${sheets.length ? `：${sheets.slice(0, 4).join("、")}` : ""}，非空单元格 ${current.cellCount ?? 0} 个${current.formulaCount ? `，含公式 ${current.formulaCount} 条` : ""}）。`,
        snapshot: current,
        metrics: {
          sheetCount: sheets.length,
          cellDelta: current.cellCount,
          formulaDelta: current.formulaCount,
          changedSections: sheets.slice(0, 5),
        },
      };
    }
    const cellDelta = (current.cellCount ?? 0) - (baseline.cellCount ?? 0);
    const formulaDelta = (current.formulaCount ?? 0) - (baseline.formulaCount ?? 0);
    const prevSheets = new Set(baseline.sheetNames ?? []);
    const addedSheets = sheets.filter((s) => !prevSheets.has(s));
    return {
      filePath,
      fileName,
      category,
      categoryLabel,
      isNewFile: false,
      isExternalLocal: context.isExternalLocal,
      locationLabel: context.locationLabel,
      title: `编辑本地表格《${path.basename(filePath)}》`,
      summary: `在${locPrefix}更新了表格《${fileName}》（工作表 ${sheets.length} 张${addedSheets.length ? `，新增「${addedSheets.join("、")}」` : ""}${cellDelta !== 0 ? `，单元格 ${cellDelta > 0 ? `+${cellDelta}` : cellDelta}` : ""}${formulaDelta !== 0 ? `，公式 ${formulaDelta > 0 ? `+${formulaDelta}` : formulaDelta}` : ""}）。`,
      snapshot: current,
      metrics: {
        sheetCount: sheets.length,
        cellDelta,
        formulaDelta,
        changedSections: addedSheets.length ? addedSheets : sheets.slice(0, 4),
      },
    };
  }

  // 4. Text / Markdown / Code / Data (`git diff` style line & section diff)
  if (!baseline) {
    const hPreview = (current.headings ?? []).slice(0, 4).map((h) => `「${h}」`).join("、");
    return {
      filePath,
      fileName,
      category,
      categoryLabel,
      isNewFile,
      isExternalLocal: context.isExternalLocal,
      locationLabel: context.locationLabel,
      title: `${isNewFile ? "新建" : "编辑"}${category === "code" ? "代码" : "文件"} ${fileName}`,
      summary: `在${locPrefix}${isNewFile ? "新建" : "更新"}了 ${fileName}（共 ${current.lineCount ?? 0} 行，约 ${current.wordCount ?? 0} 字${hPreview ? `；涉及 ${hPreview}` : ""}）。`,
      snapshot: current,
      metrics: {
        linesAdded: isNewFile ? current.lineCount : undefined,
        linesDeleted: isNewFile ? 0 : undefined,
        wordDelta: isNewFile ? current.wordCount : undefined,
        changedSections: (current.headings ?? []).slice(0, 5),
      },
    };
  }

  const diff = computeFingerprintDiff(baseline.lineFingerprints, current.lineFingerprints);
  const wordDelta = (current.wordCount ?? 0) - (baseline.wordCount ?? 0);
  const prevHeadings = new Set(baseline.headings ?? []);
  const newOrEditedHeadings = (current.headings ?? []).filter((h) => !prevHeadings.has(h));
  const sectionShow = (newOrEditedHeadings.length ? newOrEditedHeadings : (current.headings ?? [])).slice(0, 4);

  return {
    filePath,
    fileName,
    category,
    categoryLabel,
    isNewFile: false,
    isExternalLocal: context.isExternalLocal,
    locationLabel: context.locationLabel,
    title: `编辑${category === "code" ? "代码" : "文件"} ${fileName}`,
    summary:
      `在${locPrefix}修改了 ${fileName}（变更 **+${diff.added} / -${diff.deleted} 行**` +
      `${wordDelta !== 0 ? `，字数 ${wordDelta > 0 ? `+${wordDelta}` : wordDelta}` : ""}` +
      `${sectionShow.length ? `；涉及 ${sectionShow.map((s) => `「${s}」`).join("、")}` : ""}）。`,
    snapshot: current,
    metrics: {
      linesAdded: diff.added,
      linesDeleted: diff.deleted,
      wordDelta,
      changedSections: sectionShow,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Whole-PC Recent Document Discovery (Windows `.lnk` + Desktop / Documents)  */
/* -------------------------------------------------------------------------- */

export interface ExternalDiscoveryOptions {
  cutoffMs: number;
  excludedRoots?: string[];
  extraWatchedDirs?: string[];
  recentShortcutDirs?: string[];
  includeStandardUserDirs?: boolean;
  maxResults?: number;
}

function isInsideAnyRoot(filePath: string, roots: string[]): boolean {
  const normFile = path.resolve(filePath).toLowerCase();
  for (const r of roots) {
    const normRoot = path.resolve(r).toLowerCase();
    if (normFile === normRoot || normFile.startsWith(normRoot + path.sep.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function friendlyExternalLocation(filePath: string): string {
  const dir = path.dirname(filePath);
  const base = path.basename(dir);
  const lower = base.toLowerCase();
  if (lower === "desktop" || base === "桌面") return "桌面";
  if (lower === "documents" || base === "文档") return "个人文档";
  if (lower === "downloads" || base === "下载") return "下载目录";
  return base || dir;
}

export function defaultOsRecentShortcutDirs(): string[] {
  const dirs: string[] = [];
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    dirs.push(
      path.join(appData, "Microsoft", "Windows", "Recent"),
      path.join(appData, "Microsoft", "Office", "Recent"),
      path.join(appData, "Kingsoft", "office6", "recent"),
    );
  }
  return dirs.filter((d) => {
    try {
      return fs.existsSync(d);
    } catch {
      return false;
    }
  });
}

export function discoverRecentExternalLocalFiles(
  options: ExternalDiscoveryOptions,
): Array<{ filePath: string; mtimeMs: number; locationLabel: string; via: "os_recent" | "watched_dir" }> {
  const maxResults = options.maxResults ?? 20;
  const excluded = (options.excludedRoots ?? []).filter(Boolean);
  const candidates = new Map<string, { filePath: string; mtimeMs: number; locationLabel: string; via: "os_recent" | "watched_dir" }>();

  const explicitWatchDirs = (options.extraWatchedDirs ?? []).filter(Boolean);
  const hasExplicitShortcutOverride = Array.isArray(options.recentShortcutDirs);

  const considerTarget = (targetPath: string, via: "os_recent" | "watched_dir") => {
    if (!targetPath) return;
    const resolved = path.resolve(targetPath);
    const allowTemp =
      (via === "os_recent" && hasExplicitShortcutOverride) ||
      isInsideAnyRoot(resolved, explicitWatchDirs);
    if (!isSafeUserWorkFile(resolved, true, allowTemp)) return;
    if (isInsideAnyRoot(resolved, excluded)) return;
    try {
      const st = fs.statSync(resolved);
      if (!st.isFile() || st.mtimeMs < options.cutoffMs) return;
      const key = resolved.toLowerCase();
      const prev = candidates.get(key);
      if (!prev || st.mtimeMs > prev.mtimeMs) {
        candidates.set(key, {
          filePath: resolved,
          mtimeMs: st.mtimeMs,
          locationLabel: friendlyExternalLocation(resolved),
          via,
        });
      }
    } catch {
      // target may reside on an unmounted USB/network share; safely skip
    }
  };

  // 1. Windows Recent `.lnk` shortcuts
  const shortcutDirs = options.recentShortcutDirs ?? defaultOsRecentShortcutDirs();
  for (const sDir of shortcutDirs) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(sDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const recentLnks: Array<{ full: string; mtimeMs: number }> = [];
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".lnk")) continue;
      // Fast pre-filter: `.lnk` names usually Look like `汇报.pptx.lnk`
      const stem = ent.name.slice(0, -4);
      const stemExt = path.extname(stem).toLowerCase();
      if (stemExt && !AUTHORED_EXTERNAL_EXTENSIONS.has(stemExt)) continue;
      const full = path.join(sDir, ent.name);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs >= options.cutoffMs - 3_600_000 && st.size <= 64 * 1024) {
          recentLnks.push({ full, mtimeMs: st.mtimeMs });
        }
      } catch {
        // ignore
      }
    }
    recentLnks.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const lnk of recentLnks.slice(0, 45)) {
      try {
        const target = resolveWindowsLnkTarget(fs.readFileSync(lnk.full));
        if (target) considerTarget(target, "os_recent");
      } catch {
        // ignore malformed lnk
      }
    }
  }

  // 2. Linux XDG `recently-used.xbel`
  if (process.platform === "linux" && !options.recentShortcutDirs) {
    const xbel = path.join(os.homedir(), ".local", "share", "recently-used.xbel");
    try {
      if (fs.existsSync(xbel)) {
        const xml = fs.readFileSync(xbel, "utf8").slice(-256 * 1024);
        for (const m of xml.matchAll(/href=["']file:\/\/([^"']+)["']/g)) {
          considerTarget(decodeURIComponent(m[1]!), "os_recent");
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. Explicit watched dirs + optional shallow scan of Desktop & Documents
  const watchRoots: string[] = [...(options.extraWatchedDirs ?? [])];
  const envWatch = process.env.HERON_LOCAL_WATCH_DIRS?.trim();
  if (envWatch) {
    for (const part of envWatch.split(/[;,]/).map((s) => s.trim()).filter(Boolean)) {
      watchRoots.push(part);
    }
  }
  if (options.includeStandardUserDirs !== false) {
    const home = os.homedir();
    watchRoots.push(path.join(home, "Desktop"), path.join(home, "Documents"));
  }

  const walkShallow = (dir: string, depth: number) => {
    if (depth > 2 || candidates.size >= maxResults * 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".") || ent.name.startsWith("~$")) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (IGNORED_PATH_SEGMENT_RE.test(full)) continue;
        walkShallow(full, depth + 1);
      } else if (ent.isFile()) {
        considerTarget(full, "watched_dir");
      }
    }
  };

  for (const dir of [...new Set(watchRoots.filter(Boolean))]) {
    try {
      if (fs.existsSync(dir)) walkShallow(dir, 0);
    } catch {
      // ignore inaccessible folders
    }
  }

  return [...candidates.values()]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, maxResults);
}

/* -------------------------------------------------------------------------- */
/* Git Commit + Working-Tree Diff Scanner (`git log --shortstat` & `git diff`) */
/* -------------------------------------------------------------------------- */

export interface GitCommitWithStat {
  sha: string;
  subject: string;
  authoredAt: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
  topFiles: string[];
}

export function scanGitCommitsWithStats(repoDir: string): GitCommitWithStat[] {
  if (!fs.existsSync(path.join(repoDir, ".git"))) return [];
  try {
    const out = execFileSync(
      "git",
      ["log", "-n", "8", "--since=24 hours ago", "--numstat", "--format=__HERON_COMMIT__%x1f%H%x1f%s%x1f%aI"],
      {
        cwd: repoDir,
        encoding: "utf8",
        timeout: 4_500,
        windowsHide: true,
      },
    );
    const commits: GitCommitWithStat[] = [];
    let current: GitCommitWithStat | undefined;
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("__HERON_COMMIT__\x1f")) {
        if (current) commits.push(current);
        const [, sha = "", subject = "", authoredAt = ""] = line.split("\x1f");
        current = sha && subject
          ? {
              sha,
              subject,
              authoredAt: authoredAt || new Date().toISOString(),
              filesChanged: 0,
              insertions: 0,
              deletions: 0,
              topFiles: [],
            }
          : undefined;
      } else if (current) {
        const parts = line.split("\t");
        if (parts.length >= 3) {
          const ins = Number(parts[0]);
          const del = Number(parts[1]);
          const file = parts[2]!.trim();
          current.filesChanged += 1;
          if (Number.isFinite(ins)) current.insertions += ins;
          if (Number.isFinite(del)) current.deletions += del;
          if (file && current.topFiles.length < 4) current.topFiles.push(file);
        }
      }
    }
    if (current) commits.push(current);
    return commits;
  } catch {
    return [];
  }
}

export function scanGitWorkingTreeDiff(repoDir: string): {
  filesChanged: number;
  insertions: number;
  deletions: number;
  topFiles: string[];
} | undefined {
  if (!fs.existsSync(path.join(repoDir, ".git"))) return undefined;
  try {
    const out = execFileSync("git", ["diff", "HEAD", "--numstat"], {
      cwd: repoDir,
      encoding: "utf8",
      timeout: 3_500,
      windowsHide: true,
    });
    let filesChanged = 0;
    let insertions = 0;
    let deletions = 0;
    const topFiles: string[] = [];
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split("\t");
      if (parts.length >= 3) {
        filesChanged += 1;
        const ins = Number(parts[0]);
        const del = Number(parts[1]);
        if (Number.isFinite(ins)) insertions += ins;
        if (Number.isFinite(del)) deletions += del;
        if (parts[2] && topFiles.length < 5) topFiles.push(parts[2].trim());
      }
    }
    if (filesChanged === 0) return undefined;
    return { filesChanged, insertions, deletions, topFiles };
  } catch {
    return undefined;
  }
}
