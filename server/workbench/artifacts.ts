import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from "docx";
import ExcelJS from "exceljs";
import pptxgenModule from "pptxgenjs";
import { WORKBENCH_ARTIFACT_KINDS, findArtifactKind } from "./catalog.js";
import type {
  ArtifactSection,
  ArtifactSheet,
  ArtifactSlide,
  ArtifactSpec,
  ArtifactTable,
  GeneratedArtifact,
  WorkbenchArtifactKind,
} from "./types.js";

const MAX_TITLE = 200;
const MAX_SUBTITLE = 500;
const MAX_SUMMARY = 8_000;
const MAX_SECTIONS = 40;
const MAX_BODY = 24_000;
const MAX_BULLETS = 60;
const MAX_BULLET_CHARS = 1_500;
const MAX_TABLE_ROWS = 2_000;
const MAX_TABLE_COLS = 30;
const MAX_SHEETS = 10;
const MAX_SHEET_ROWS = 5_000;
const MAX_SLIDES = 40;
const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;

function clean(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\u0000/g, "").trim().slice(0, max);
}

function cleanCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\u0000/g, "").trim().slice(0, 2_000);
}

function normalizeTable(input: unknown): ArtifactTable | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const value = input as Record<string, unknown>;
  const headers = Array.isArray(value.headers)
    ? value.headers.map((item) => cleanCell(item)).filter(Boolean).slice(0, MAX_TABLE_COLS)
    : [];
  if (!headers.length) return undefined;
  const rows = Array.isArray(value.rows)
    ? value.rows
        .slice(0, MAX_TABLE_ROWS)
        .filter((row): row is unknown[] => Array.isArray(row))
        .map((row) => headers.map((_, index) => cleanCell(row[index])))
    : [];
  return { headers, rows };
}

function normalizeSections(input: unknown): ArtifactSection[] {
  if (!Array.isArray(input)) return [];
  const sections: ArtifactSection[] = [];
  for (const item of input.slice(0, MAX_SECTIONS)) {
    if (typeof item !== "object" || item === null) continue;
    const value = item as Record<string, unknown>;
    const heading = clean(value.heading, MAX_TITLE);
    const body = clean(value.body, MAX_BODY);
    const bullets = Array.isArray(value.bullets)
      ? value.bullets.map((bullet) => clean(bullet, MAX_BULLET_CHARS)).filter(Boolean).slice(0, MAX_BULLETS)
      : [];
    const table = normalizeTable(value.table);
    if (!heading && !body && !bullets.length && !table) continue;
    sections.push({ heading: heading || undefined, body: body || undefined, bullets, table });
  }
  return sections;
}

function normalizeSheets(input: unknown): ArtifactSheet[] {
  if (!Array.isArray(input)) return [];
  const sheets: ArtifactSheet[] = [];
  for (const item of input.slice(0, MAX_SHEETS)) {
    if (typeof item !== "object" || item === null) continue;
    const value = item as Record<string, unknown>;
    const name = clean(value.name, 31) || `工作表${sheets.length + 1}`;
    const headers = Array.isArray(value.headers)
      ? value.headers.map((header) => cleanCell(header)).filter(Boolean).slice(0, MAX_TABLE_COLS)
      : [];
    const rows = Array.isArray(value.rows)
      ? value.rows
          .slice(0, MAX_SHEET_ROWS)
          .filter((row): row is unknown[] => Array.isArray(row))
          .map((row) => headers.map((_, index) => cleanCell(row[index])))
      : [];
    if (headers.length) sheets.push({ name, headers, rows });
  }
  return sheets;
}

function normalizeSlides(input: unknown): ArtifactSlide[] {
  if (!Array.isArray(input)) return [];
  const slides: ArtifactSlide[] = [];
  for (const item of input.slice(0, MAX_SLIDES)) {
    if (typeof item !== "object" || item === null) continue;
    const value = item as Record<string, unknown>;
    const title = clean(value.title, MAX_TITLE);
    const bullets = Array.isArray(value.bullets)
      ? value.bullets.map((bullet) => clean(bullet, MAX_BULLET_CHARS)).filter(Boolean).slice(0, 12)
      : [];
    if (!title && !bullets.length) continue;
    const notes = clean(value.notes, MAX_BODY);
    slides.push({ title: title || `第 ${slides.length + 1} 页`, bullets, ...(notes ? { notes } : {}) });
  }
  return slides;
}

function sheetsFromSections(sections: ArtifactSection[]): ArtifactSheet[] {
  const rows: string[][] = [];
  for (const section of sections) {
    if (section.table) {
      rows.push([section.heading ?? "表格", section.table.headers.join(" / ")]);
      for (const row of section.table.rows.slice(0, 200)) rows.push([section.heading ?? "表格", row.join(" / ")]);
      continue;
    }
    const parts = [section.body ?? "", ...(section.bullets ?? []).map((bullet) => `- ${bullet}`)].filter(Boolean);
    if (parts.length) rows.push([section.heading ?? "内容", parts.join("\n")]);
  }
  return rows.length ? [{ name: "内容", headers: ["章节", "内容"], rows }] : [];
}

/** Validate and cap a user/AI supplied spec before writing any file. */
export function normalizeArtifactSpec(input: unknown, fallbackTitle: string): ArtifactSpec {
  const value = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const spec: ArtifactSpec = {
    title: clean(value.title, MAX_TITLE) || clean(fallbackTitle, MAX_TITLE) || "未命名产物",
    subtitle: clean(value.subtitle, MAX_SUBTITLE) || undefined,
    summary: clean(value.summary, MAX_SUMMARY) || undefined,
    sections: normalizeSections(value.sections),
    sheets: normalizeSheets(value.sheets),
    slides: normalizeSlides(value.slides),
  };
  if (!spec.sections?.length && !spec.sheets?.length && !spec.slides?.length && !spec.summary) {
    throw new Error("产物内容为空：请至少填写摘要、章节、表格或演示页");
  }
  return spec;
}

function markdownTable(table: ArtifactTable): string {
  const header = `| ${table.headers.join(" | ")} |`;
  const divider = `| ${table.headers.map(() => "---").join(" | ")} |`;
  const rows = table.rows.map((row) => `| ${row.map((cell) => cell.replace(/\|/g, "\\|")).join(" | ")} |`);
  return [header, divider, ...rows].join("\n");
}

export function markdownFromSpec(spec: ArtifactSpec): string {
  const parts: string[] = [`# ${spec.title}`, ""];
  if (spec.subtitle) parts.push(`> ${spec.subtitle}`, "");
  if (spec.summary) parts.push(spec.summary, "");
  for (const section of spec.sections ?? []) {
    if (section.heading) parts.push(`## ${section.heading}`, "");
    if (section.body) parts.push(section.body, "");
    if (section.bullets?.length) parts.push(section.bullets.map((bullet) => `- ${bullet}`).join("\n"), "");
    if (section.table) parts.push(markdownTable(section.table), "");
  }
  return parts.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function inlineMarkdown(text: string): string {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noreferrer noopener">$1</a>');
  return html;
}

/** Minimal, injection-safe Markdown renderer used only for generated reports. */
function renderMarkdownHtml(markdown: string): string {
  const lines = markdown.split("\n");
  const output: string[] = [];
  let list: "ul" | "ol" | null = null;
  let inCode = false;
  let code: string[] = [];
  let table: string[] = [];

  const closeList = () => {
    if (list) output.push(`</${list}>`);
    list = null;
  };
  const flushTable = () => {
    if (!table.length) return;
    const rows = table
      .filter((line) => !/^\|?\s*:?-{2,}/.test(line))
      .map((line) => line.replace(/^\||\|$/g, "").split("|").map((cell) => inlineMarkdown(cell.trim())));
    if (rows.length) {
      const [head, ...body] = rows;
      output.push("<table><thead><tr>" + head.map((cell) => `<th>${cell}</th>`).join("") + "</tr></thead><tbody>");
      for (const row of body) output.push("<tr>" + row.map((cell) => `<td>${cell}</td>`).join("") + "</tr>");
      output.push("</tbody></table>");
    }
    table = [];
  };

  for (const line of lines) {
    if (line.startsWith("```")) {
      closeList();
      if (inCode) {
        output.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
        code = [];
      }
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      closeList();
      table.push(line.trim());
      continue;
    }
    flushTable();
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = Math.min(6, heading[1].length);
      output.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      if (list !== "ul") {
        closeList();
        list = "ul";
        output.push("<ul>");
      }
      output.push(`<li>${inlineMarkdown(bullet[1])}</li>`);
      continue;
    }
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ordered) {
      if (list !== "ol") {
        closeList();
        list = "ol";
        output.push("<ol>");
      }
      output.push(`<li>${inlineMarkdown(ordered[1])}</li>`);
      continue;
    }
    if (!line.trim()) {
      closeList();
      continue;
    }
    if (line.startsWith("> ")) {
      closeList();
      output.push(`<blockquote>${inlineMarkdown(line.slice(2))}</blockquote>`);
      continue;
    }
    closeList();
    output.push(`<p>${inlineMarkdown(line)}</p>`);
  }
  closeList();
  flushTable();
  if (inCode && code.length) output.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
  return output.join("\n");
}

function htmlFromSpec(spec: ArtifactSpec): string {
  const body = renderMarkdownHtml(markdownFromSpec(spec));
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(spec.title)}</title>
<style>
:root{color-scheme:light dark;--ink:#172033;--muted:#5b6b83;--line:#dce3ec;--accent:#0f766e;--bg:#f6f8fb;--card:#fff}
@media (prefers-color-scheme:dark){:root{--ink:#e8eef7;--muted:#9fb0c7;--line:#263245;--bg:#0c121a;--card:#111a25}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.75 "PingFang SC","Microsoft YaHei",system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:56px 28px 72px}
h1{font-size:32px;line-height:1.25;margin:0 0 10px}
h2{font-size:22px;margin:36px 0 10px;padding-top:18px;border-top:1px solid var(--line)}
h3{font-size:18px;margin:24px 0 8px}
p{margin:10px 0;color:var(--ink)}
blockquote{margin:0 0 18px;color:var(--muted);border-left:3px solid var(--accent);padding:4px 0 4px 14px}
ul,ol{padding-left:24px}
li{margin:5px 0}
code{font-family:ui-monospace,Consolas,monospace;background:color-mix(in srgb,var(--ink) 8%,transparent);padding:1px 5px;border-radius:4px}
pre{background:color-mix(in srgb,var(--ink) 7%,var(--card));padding:16px;border-radius:9px;overflow:auto}
table{width:100%;border-collapse:collapse;margin:14px 0;background:var(--card);font-size:14px}
th,td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}
th{background:color-mix(in srgb,var(--accent) 10%,var(--card))}
a{color:var(--accent)}
@media print{body{background:#fff}main{padding:0}h2{break-after:avoid}}
</style>
</head>
<body><main>
${body}
</main></body>
</html>
`;
}

function csvFromSpec(spec: ArtifactSpec): string {
  let sheet = spec.sheets?.[0];
  if (!sheet) {
    const derived = sheetsFromSections(spec.sections ?? [])[0];
    sheet = derived ?? { name: "数据", headers: ["项目", "内容"], rows: [] };
  }
  const escape = (value: string): string => {
    if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
    return value;
  };
  const lines = [sheet.headers.map(escape).join(","), ...sheet.rows.map((row) => row.map(escape).join(","))];
  // UTF-8 BOM keeps Chinese readable when the CSV is opened by Excel on Windows.
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

async function buildXlsx(spec: ArtifactSpec): Promise<Buffer> {
  const sheets = spec.sheets?.length ? spec.sheets : sheetsFromSections(spec.sections ?? []);
  if (!sheets.length) throw new Error("表格产物需要至少一组表头和行数据");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Heron";
  workbook.created = new Date();
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name || "工作表", {
      views: [{ state: "frozen", ySplit: 1 }],
      properties: { defaultRowHeight: 20 },
    });
    worksheet.addRow(sheet.headers);
    const header = worksheet.getRow(1);
    header.font = { bold: true, color: { argb: "FF0B4F4A" } };
    header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F4F2" } };
    header.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    header.height = 24;
    for (const row of sheet.rows) worksheet.addRow(row);
    worksheet.columns.forEach((column, index) => {
      const headerText = sheet.headers[index] ?? "";
      const max = sheet.rows.reduce((width, row) => Math.max(width, String(row[index] ?? "").length), headerText.length);
      column.width = Math.min(60, Math.max(12, max + 4));
      column.alignment = { vertical: "top", wrapText: true };
    });
    worksheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.headers.length } };
  }
  const output = await workbook.xlsx.writeBuffer();
  return Buffer.from(output);
}

function docxTable(table: ArtifactTable): Table {
  const rows = [
    new TableRow({
      children: table.headers.map(
        (header) =>
          new TableCell({
            children: [new Paragraph({ children: [new TextRun({ text: header, bold: true })] })],
            shading: { fill: "E6F4F2" },
          }),
      ),
    }),
    ...table.rows.map(
      (row) =>
        new TableRow({
          children: row.map(
            (cell) => new TableCell({ children: [new Paragraph({ children: [new TextRun(cell)] })] }),
          ),
        }),
    ),
  ];
  return new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } });
}

async function buildDocx(spec: ArtifactSpec): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(spec.title)] }),
  ];
  if (spec.subtitle) children.push(new Paragraph({ children: [new TextRun({ text: spec.subtitle, italics: true, color: "5B6B83" })] }));
  if (spec.summary) children.push(new Paragraph({ text: spec.summary, spacing: { after: 240 } }));
  for (const section of spec.sections ?? []) {
    if (section.heading) children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(section.heading)] }));
    if (section.body) {
      for (const line of section.body.split(/\n+/)) {
        if (line.trim()) children.push(new Paragraph({ text: line.trim(), spacing: { after: 120 } }));
      }
    }
    for (const bullet of section.bullets ?? []) {
      children.push(new Paragraph({ text: bullet, bullet: { level: 0 }, spacing: { after: 80 } }));
    }
    if (section.table) {
      children.push(new Paragraph({ text: "" }), docxTable(section.table), new Paragraph({ text: "" }));
    }
  }
  const document = new Document({ sections: [{ properties: {}, children }] });
  return Buffer.from(await Packer.toBuffer(document));
}

// A section heading followed by a complete sequence of explicitly numbered
// pages is the outline's label. Keep it on the cover, not on an empty page.
function presentationPages(spec: ArtifactSpec) {
  if (spec.slides?.length) return { slides: spec.slides, subtitle: spec.subtitle };
  const sections = spec.sections ?? [];
  const first = sections[0];
  const cover = first?.heading && !first.body && !first.bullets?.length && !first.table &&
    !/^(?:第\s*\d+\s*页|slide\s*\d+)/i.test(first.heading) ? first.heading : undefined;
  const pages = cover ? sections.slice(1) : sections;
  const numbered = pages.length > 0 && pages.every((s, i) => {
    const m = /^(?:第\s*(\d+)\s*页|slide\s+(\d+))(?=[：:.\s、-]|$)/i.exec(s.heading ?? "");
    return !!m && Number(m[1] ?? m[2]) === i + 1;
  });
  const subtitle = numbered && cover && cover !== spec.title && cover !== spec.subtitle
    ? [spec.subtitle, cover].filter(Boolean).join("\n") : spec.subtitle;
  const slides = (numbered ? pages : sections).map(section => {
    const notes: string[] = [];
    const lines = [...(section.bullets ?? []), ...(section.body?.split("\n") ?? [])];
    const bullets = lines.filter(line => {
      if (numbered && /^(?:备注|(?:演讲者|讲者|讲师|讲授)备注|speaker notes?)\s*[：:]\s*\S/i.test(line)) {
        notes.push(line);
        return false;
      }
      return !!line.trim();
    });
    if (section.table) bullets.push(markdownTable(section.table));
    return { title: section.heading ?? spec.title, bullets, notes: notes.join("\n") };
  });
  return { slides, subtitle };
}

async function buildPptx(spec: ArtifactSpec): Promise<Buffer> {
  // pptxgenjs 4 ships an ESM default export but its bundled .d.ts is typed as a
  // namespace under NodeNext; narrow the constructor locally instead of
  // disabling type checking for the rest of this file.
  type PptxSlide = {
    background: unknown;
    addText: (text: unknown, options?: Record<string, unknown>) => unknown;
    addShape: (shape: unknown, options?: Record<string, unknown>) => unknown;
    addNotes: (notes: string) => unknown;
  };
  type PptxDeck = {
    layout: string;
    author: string;
    company: string;
    subject: string;
    title: string;
    theme: { headFontFace: string; bodyFontFace: string; lang: string };
    ShapeType: { rect: string };
    addSlide: () => PptxSlide;
    write: (options: { outputType: "nodebuffer" }) => Promise<unknown>;
  };
  const PptxGenJS = pptxgenModule as unknown as new () => PptxDeck;
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.author = "Heron";
  pptx.company = "Heron";
  pptx.subject = spec.title;
  pptx.title = spec.title;
  const theme = { headFontFace: "Microsoft YaHei", bodyFontFace: "Microsoft YaHei", lang: "zh-CN" };
  pptx.theme = theme;
  const titleSlide = pptx.addSlide();
  titleSlide.background = { color: "0F766E" };
  titleSlide.addText(spec.title, {
    x: 0.8,
    y: 1.7,
    w: 11.4,
    h: 1.4,
    fontSize: 30,
    bold: true,
    color: "FFFFFF",
    breakLine: false,
  });
  const { slides, subtitle } = presentationPages(spec);
  if (subtitle) {
    titleSlide.addText(subtitle, { x: 0.85, y: 3.15, w: 11.2, h: 0.9, fontSize: 14, color: "D1FAE5" });
  }
  if (spec.summary) {
    titleSlide.addText(spec.summary, { x: 0.85, y: 4.2, w: 11.2, h: 1.0, fontSize: 11, color: "F0FDFA" });
  }

  for (const slide of slides) {
    const page = pptx.addSlide();
    if (slide.notes) page.addNotes(slide.notes);
    page.addText(slide.title, { x: 0.7, y: 0.45, w: 11.9, h: 0.75, fontSize: 20, bold: true, color: "0F172A" });
    page.addShape(pptx.ShapeType.rect, { x: 0.7, y: 1.28, w: 1.2, h: 0.06, fill: { color: "0F766E" } });
    if (slide.bullets.length) {
      page.addText(
        slide.bullets.map((bullet) => ({ text: bullet, options: { bullet: { code: "2022" }, breakLine: true } })),
        { x: 0.8, y: 1.55, w: 11.5, h: 4.75, fontSize: 14, color: "1F2A3A", valign: "top", breakLine: false },
      );
    }
    page.addText("Heron · 工作台", { x: 0.7, y: 7.0, w: 4, h: 0.3, fontSize: 9, color: "7C8EA3" });
  }
  const output = await pptx.write({ outputType: "nodebuffer" });
  if (typeof output === "string") return Buffer.from(output, "binary");
  return Buffer.from(output as ArrayBuffer);
}

export async function generateArtifact(kind: WorkbenchArtifactKind, rawSpec: unknown, fallbackTitle: string): Promise<GeneratedArtifact> {
  const info = findArtifactKind(kind);
  if (!info) throw new Error(`不支持的产物类型：${kind}`);
  const spec = normalizeArtifactSpec(rawSpec, fallbackTitle);
  let buffer: Buffer;
  let previewText: string | undefined;
  switch (kind) {
    case "markdown": {
      const text = markdownFromSpec(spec);
      buffer = Buffer.from(text, "utf8");
      previewText = text;
      break;
    }
    case "html": {
      const text = htmlFromSpec(spec);
      buffer = Buffer.from(text, "utf8");
      previewText = text;
      break;
    }
    case "csv": {
      const text = csvFromSpec(spec);
      buffer = Buffer.from(text, "utf8");
      previewText = text;
      break;
    }
    case "xlsx":
      buffer = await buildXlsx(spec);
      break;
    case "docx":
      buffer = await buildDocx(spec);
      break;
    case "pptx":
      buffer = await buildPptx(spec);
      break;
    default:
      throw new Error(`不支持的产物类型：${kind}`);
  }
  if (buffer.length > MAX_OUTPUT_BYTES) throw new Error("产物超过 25MB 上限，请精简内容后重试");
  return { buffer, kind, ext: info.ext, mime: info.mime, previewText };
}

export function artifactKindInfo(kind: string) {
  return WORKBENCH_ARTIFACT_KINDS.find((info) => info.id === kind);
}

/**
 * Convert agent-produced Markdown into the renderer's structured spec. The
 * parser is deliberately small: headings define sections, bullets stay
 * bullets, GitHub-style tables become tables, everything else is a paragraph.
 */
export function specFromMarkdown(markdown: string, fallbackTitle: string): ArtifactSpec {
  const lines = String(markdown ?? "").replace(/\r\n/g, "\n").split("\n");
  let title = clean(fallbackTitle, MAX_TITLE) || "Agent 交付物";
  const sections: ArtifactSection[] = [];
  let current: ArtifactSection | undefined;
  let bullets: string[] = [];
  let body: string[] = [];
  let tableLines: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let preamble: string[] = [];

  const flushTable = () => {
    if (!tableLines.length) return;
    const rows = tableLines
      .filter((line) => !/^\s*\|?\s*:?-{2,}/.test(line))
      .map((line) => line.replace(/^\s*\||\|\s*$/g, "").split("|").map((cell) => cell.trim()));
    tableLines = [];
    if (rows.length >= 1 && !current) current = {};
    if (rows.length >= 1) {
      const header = rows[0];
      current!.table = { headers: header, rows: rows.slice(1).map((row) => header.map((_, index) => row[index] ?? "")) };
    }
  };
  const flushSection = () => {
    flushTable();
    if (current) {
      if (body.length) current.body = body.join("\n").trim();
      if (bullets.length) current.bullets = bullets;
      sections.push(current);
    }
    current = undefined;
    body = [];
    bullets = [];
  };

  for (const line of lines) {
    if (line.startsWith("```")) {
      if (inCode) {
        if (codeLines.length) body.push(codeLines.join("\n"));
        codeLines = [];
      }
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      tableLines.push(line.trim());
      continue;
    }
    flushTable();
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      if (heading[1].length === 1 && title === clean(fallbackTitle, MAX_TITLE)) {
        title = clean(heading[2], MAX_TITLE) || title;
        continue;
      }
      flushSection();
      current = { heading: clean(heading[2], MAX_TITLE) };
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      if (!current) current = {};
      bullets.push(clean(bullet[1], MAX_BULLET_CHARS));
      continue;
    }
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ordered) {
      if (!current) current = {};
      bullets.push(clean(ordered[1], MAX_BULLET_CHARS));
      continue;
    }
    if (!line.trim()) {
      continue;
    }
    if (!current) {
      preamble.push(line.trim());
    } else {
      body.push(line.trim());
    }
  }
  if (inCode && codeLines.length) body.push(codeLines.join("\n"));
  flushSection();
  const spec: ArtifactSpec = {
    title,
    summary: preamble.length ? clean(preamble.join("\n"), MAX_SUMMARY) : undefined,
    sections: sections.slice(0, MAX_SECTIONS),
  };
  if (!spec.sections?.length && !spec.summary) {
    throw new Error("这次 Agent 结果没有可保存的正文内容");
  }
  return spec;
}
