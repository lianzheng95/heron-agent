/**
 * User Resume Ingestion, Document Text Extraction (.pdf / .docx / .md / .txt),
 * 5-Dimensional Candidate-Job Matching, and Personalized Outreach Drafting.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parseDocx } from "./apps/docs/import-docx.js";
import { blocksToMarkdown } from "./apps/docs/markdown.js";
import { recordMemoryItem } from "./memory-rsi.js";
import { jobLinkLabel, type JobPosting } from "./plugins/builtin/life/kit.js";
import type { Store } from "./store.js";

export interface StructuredResumeProfile {
  candidateName?: string;
  headline: string;
  yearsExperience?: number;
  education?: string;
  targetRoles: string[];
  skills: string[];
  preferredCities: string[];
  expectedSalaryMinK?: number;
  expectedSalaryMaxK?: number;
  highlights: string[];
  rawText: string;
  sourceLabel: string;
  updatedAt: string;
}

export interface ResumeInspectionResult {
  ready: boolean;
  profile?: StructuredResumeProfile;
  autoDiscoveredPath?: string;
  missingReason?: string;
}

export interface JobResumeMatchResult {
  job: JobPosting;
  score: number; // 0..100
  grade: "强烈推荐投递" | "值得沟通尝试" | "匹配度一般";
  breakdown: {
    roleScore: number; // /35
    skillScore: number; // /30
    cityScore: number; // /15
    salaryScore: number; // /10
    expScore: number; // /10
  };
  matchedSkills: string[];
  matchedReasons: string[];
  gapNotes: string[];
  greetingDraft: string;
}

const KNOWN_SKILLS = [
  "TypeScript",
  "JavaScript",
  "Python",
  "Go",
  "Golang",
  "Rust",
  "Java",
  "C++",
  "C#",
  "Kotlin",
  "Swift",
  "SQL",
  "PostgreSQL",
  "MySQL",
  "SQLite",
  "Redis",
  "Kafka",
  "ClickHouse",
  "React",
  "Vue",
  "Next.js",
  "Node.js",
  "Electron",
  "Docker",
  "Kubernetes",
  "K8s",
  "AWS",
  "GCP",
  "Linux",
  "PyTorch",
  "TensorFlow",
  "LLM",
  "大模型",
  "Agent",
  "智能体",
  "RAG",
  "Prompt",
  "微调",
  "SFT",
  "RLHF",
  "NLP",
  "CV",
  "多模态",
  "机器学习",
  "深度学习",
  "量化",
  "量化交易",
  "因子挖掘",
  "回测",
  "风控",
  "数据分析",
  "产品设计",
  "产品经理",
  "B端",
  "C端",
  "SaaS",
  "增长",
  "商业化",
  "项目管理",
  "架构设计",
  "分布式",
  "微服务",
  "高并发",
  "前端",
  "后端",
  "全栈",
  "算法",
  "测试",
  "Power BI",
  "运维",
  "Figma",
  "UI",
  "UX",
];

export function skillsMentioned(text:string){
  const skills: string[] = [];
  for (const skill of KNOWN_SKILLS) {
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = /^[A-Za-z0-9+#.]+$/.test(skill)
      ? new RegExp(`(^|[^A-Za-z0-9])${escaped}([^A-Za-z0-9]|$)`, "i")
      : new RegExp(escaped, "i");
    // Examples and fixture disclaimers are not evidence of QA experience.
    const content = skill==="测试" ? text.replace(/(?:供|用于|用作|作为)测试(?=用?的|[，。,.\s]|$)|测试用?(?:虚构|模拟|示例)?(?:简历|样例|样本)/g,"") : text;
    const found=skill==="Power BI"?/(?:^|[^a-z0-9])power\s*bi(?:$|[^a-z0-9])/i.test(content):re.test(content);
    if (found && !skills.includes(skill)) {
      skills.push(skill);
    }
  }
  return skills;
}

const KNOWN_CITIES = [
  "北京",
  "上海",
  "深圳",
  "杭州",
  "广州",
  "成都",
  "南京",
  "武汉",
  "西安",
  "苏州",
  "重庆",
  "天津",
  "厦门",
  "长沙",
  "青岛",
  "合肥",
  "远程",
  "Remote",
];

const KNOWN_ROLE_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: "AI 产品经理", re: /(AI\s*产品经理|大模型产品|智能体产品|AIGC\s*产品|AI\s*PM)/i },
  { label: "产品经理", re: /(产品经理|高级产品|产品专家|Product\s*Manager)/i },
  { label: "大模型 / Agent 算法工程师", re: /(大模型算法|Agent\s*工程师|LLM\s*工程师|NLP\s*算法|算法工程师|AI\s*Engineer)/i },
  { label: "后端开发工程师", re: /(后端开发|后端工程师|服务端开发|Go\s*开发|Java\s*开发|Python\s*后端|Backend\s*Engineer)/i },
  { label: "前端 / 全栈工程师", re: /(前端开发|前端工程师|全栈工程师|全栈开发|Frontend\s*Engineer|Full[-\s]*Stack)/i },
  { label: "量化研究员 / 量化开发", re: /(量化研究|量化开发|策略研究|Quant)/i },
  { label: "数据分析师 / 数据工程", re: /(数据分析|数据科学|数据工程|BI\s*分析|Data\s*Scientist|Data\s*Engineer)/i },
  { label: "技术架构师 / 研发负责人", re: /(架构师|技术专家|研发负责人|Tech\s*Lead|Staff\s*Engineer)/i },
  { label: "运营 / 市场增长", re: /(用户运营|产品运营|增长运营|市场营销)/i },
  { label: "UI/UX 设计师", re: /(UI\s*设计|UX\s*设计|交互设计|体验设计)/i },
];

/* -------------------------------------------------------------------------- */
/* Zero-Dependency Synchronous PDF & DOCX Text Extraction                     */
/* -------------------------------------------------------------------------- */

function decodePdfLiteralString(raw: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch !== "\\") {
      bytes.push(raw.charCodeAt(i) & 0xff);
      continue;
    }
    i += 1;
    if (i >= raw.length) break;
    const next = raw[i]!;
    if (next === "n") bytes.push(10);
    else if (next === "r") bytes.push(13);
    else if (next === "t") bytes.push(9);
    else if (next === "b") bytes.push(8);
    else if (next === "f") bytes.push(12);
    else if (next >= "0" && next <= "7") {
      let oct = next;
      if (i + 1 < raw.length && raw[i + 1]! >= "0" && raw[i + 1]! <= "7") oct += raw[++i]!;
      if (i + 1 < raw.length && raw[i + 1]! >= "0" && raw[i + 1]! <= "7") oct += raw[++i]!;
      bytes.push(parseInt(oct, 8) & 0xff);
    } else {
      bytes.push(next.charCodeAt(0) & 0xff);
    }
  }
  const buf = Buffer.from(bytes);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.alloc(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1]!;
      swapped[i - 1] = buf[i]!;
    }
    return swapped.toString("utf16le");
  }
  return buf.toString("utf8");
}

function decodePdfHexString(hexRaw: string, cmap: Map<number, string>): string {
  const clean = hexRaw.replace(/\s+/g, "");
  if (!clean) return "";
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const buf = Buffer.from(padded, "hex");
  // UTF-16BE BOM
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.alloc(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1]!;
      swapped[i - 1] = buf[i]!;
    }
    return swapped.toString("utf16le");
  }
  // CMap 2-byte glyph lookup (common for Chinese embedded subset fonts in PDF resumes)
  if (cmap.size > 0 && buf.length % 2 === 0) {
    let mappedHits = 0;
    let out = "";
    for (let i = 0; i + 1 < buf.length; i += 2) {
      const gid = (buf[i]! << 8) | buf[i + 1]!;
      const hit = cmap.get(gid);
      if (hit) {
        out += hit;
        mappedHits += 1;
      } else if (gid >= 0x20 && gid <= 0x7e) {
        out += String.fromCharCode(gid);
      }
    }
    if (mappedHits > 0) return out;
  }
  // Heuristic UTF-16BE without BOM (if alternating high bytes look like CJK or ASCII-in-UTF16BE)
  if (buf.length >= 4 && buf.length % 2 === 0) {
    let cjkOrAscii16 = 0;
    for (let i = 0; i + 1 < buf.length; i += 2) {
      const code = (buf[i]! << 8) | buf[i + 1]!;
      if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x20 && code <= 0x7e) || (code >= 0x3000 && code <= 0x303f)) {
        cjkOrAscii16 += 1;
      }
    }
    if (cjkOrAscii16 >= buf.length / 4) {
      const swapped = Buffer.alloc(buf.length);
      for (let i = 0; i + 1 < buf.length; i += 2) {
        swapped[i] = buf[i + 1]!;
        swapped[i + 1] = buf[i]!;
      }
      return swapped.toString("utf16le");
    }
  }
  return buf.toString("utf8");
}

function parseToUnicodeCmap(streamText: string, cmap: Map<number, string>): void {
  const bfcharBlocks = streamText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g);
  for (const block of bfcharBlocks) {
    const pairs = block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g);
    for (const pair of pairs) {
      const src = parseInt(pair[1]!, 16);
      const dstBuf = Buffer.from(pair[2]!.length % 2 === 1 ? `0${pair[2]!}` : pair[2]!, "hex");
      if (dstBuf.length >= 2 && dstBuf.length % 2 === 0) {
        const swapped = Buffer.alloc(dstBuf.length);
        for (let i = 0; i + 1 < dstBuf.length; i += 2) {
          swapped[i] = dstBuf[i + 1]!;
          swapped[i + 1] = dstBuf[i]!;
        }
        cmap.set(src, swapped.toString("utf16le"));
      } else if (dstBuf.length === 1) {
        cmap.set(src, String.fromCharCode(dstBuf[0]!));
      }
    }
  }
  const bfrangeBlocks = streamText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g);
  for (const block of bfrangeBlocks) {
    const ranges = block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g);
    for (const r of ranges) {
      const start = parseInt(r[1]!, 16);
      const end = parseInt(r[2]!, 16);
      const targetStart = parseInt(r[3]!, 16);
      if (end >= start && end - start <= 2048) {
        for (let code = start; code <= end; code += 1) {
          cmap.set(code, String.fromCodePoint(targetStart + (code - start)));
        }
      }
    }
  }
}

/** Extract readable text from a PDF buffer synchronously (supports FlateDecode, UTF-16BE & ToUnicode CMaps). */
export function extractPdfText(buffer: Buffer): string {
  if (buffer.length < 8 || buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new Error("不是有效的 PDF 文件");
  }
  const latin = buffer.toString("latin1");
  const decodedStreams: string[] = [];
  const cmap = new Map<number, string>();

  // Decompress PDF streams
  let cursor = 0;
  while (cursor < latin.length) {
    const streamIdx = latin.indexOf("stream", cursor);
    if (streamIdx === -1) break;
    // Ensure 'stream' is not 'endstream'
    if (streamIdx >= 3 && latin.slice(streamIdx - 3, streamIdx) === "end") {
      cursor = streamIdx + 6;
      continue;
    }
    let dataStart = streamIdx + 6;
    if (latin[dataStart] === "\r" && latin[dataStart + 1] === "\n") dataStart += 2;
    else if (latin[dataStart] === "\n" || latin[dataStart] === "\r") dataStart += 1;
    else {
      cursor = streamIdx + 6;
      continue;
    }
    const endIdx = latin.indexOf("endstream", dataStart);
    if (endIdx === -1) break;

    let sliceEnd = endIdx;
    if (sliceEnd > dataStart && latin[sliceEnd - 1] === "\n") sliceEnd -= 1;
    if (sliceEnd > dataStart && latin[sliceEnd - 1] === "\r") sliceEnd -= 1;

    const headerLookback = latin.slice(Math.max(0, streamIdx - 320), streamIdx);
    const rawChunk = buffer.subarray(dataStart, sliceEnd);
    let streamText = "";
    if (/\/FlateDecode\b/.test(headerLookback)) {
      try {
        streamText = zlib.inflateSync(rawChunk).toString("latin1");
      } catch {
        try {
          streamText = zlib.inflateRawSync(rawChunk).toString("latin1");
        } catch {
          streamText = "";
        }
      }
    } else if (!/\/(DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode)\b/.test(headerLookback)) {
      streamText = rawChunk.toString("latin1");
    }

    if (streamText) {
      if (streamText.includes("beginbfchar") || streamText.includes("beginbfrange")) {
        parseToUnicodeCmap(streamText, cmap);
      } else if (streamText.includes("BT") && streamText.includes("ET")) {
        decodedStreams.push(streamText);
      }
    }
    cursor = endIdx + 9;
  }

  const lines: string[] = [];
  for (const s of decodedStreams) {
    const btBlocks = s.matchAll(/\bBT\b([\s\S]*?)\bET\b/g);
    for (const bt of btBlocks) {
      const content = bt[1]!;
      let currentLine = "";
      // Tokenize text operators: (...) Tj, <...> Tj, [...] TJ, Td/TD/T* line breaks
      const tokenRe = /(\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>|\[(?:[\s\S]*?)\]\s*TJ|\b(?:T\*|Td|TD|Tj|'|")\b)/g;
      let pendingToken = "";
      for (const m of content.matchAll(tokenRe)) {
        const tok = m[1]!;
        if (tok.startsWith("(")) {
          pendingToken = decodePdfLiteralString(tok.slice(1, -1));
        } else if (tok.startsWith("<")) {
          pendingToken = decodePdfHexString(tok.slice(1, -1), cmap);
        } else if (tok.endsWith("TJ")) {
          const inner = tok.slice(1, tok.lastIndexOf("]"));
          const subRe = /(\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>|-?\d+(?:\.\d+)?)/g;
          for (const sub of inner.matchAll(subRe)) {
            const st = sub[1]!;
            if (st.startsWith("(")) currentLine += decodePdfLiteralString(st.slice(1, -1));
            else if (st.startsWith("<")) currentLine += decodePdfHexString(st.slice(1, -1), cmap);
            else if (Number(st) < -180) currentLine += " ";
          }
          pendingToken = "";
        } else if (tok === "Tj" || tok === "'" || tok === '"') {
          if (tok !== "Tj" && currentLine.trim()) {
            lines.push(currentLine.trim());
            currentLine = "";
          }
          currentLine += pendingToken;
          pendingToken = "";
        } else if (tok === "T*" || tok === "Td" || tok === "TD") {
          if (currentLine.trim()) {
            lines.push(currentLine.trim());
            currentLine = "";
          }
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trim());
    }
  }

  return lines
    .map((l) => l.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** Extract clean UTF-8 text from `.pdf`, `.docx`, `.md`, `.txt`, `.html`, or `.json` buffer. */
export function extractDocumentTextFromBuffer(buffer: Buffer, extension: string): string {
  const ext = extension.toLowerCase();
  if (ext === ".docx") {
    const parsed = parseDocx(buffer);
    return blocksToMarkdown(parsed.content).trim();
  }
  if (ext === ".pdf") {
    const extracted = extractPdfText(buffer).trim();
    if (!extracted) {
      throw new Error("未能从该 PDF 中提取到可识别文字（可能是扫描件图片型 PDF，请改传 Word .docx 或粘贴简历文本）");
    }
    return extracted;
  }
  const raw = buffer.toString("utf8");
  if (ext === ".html" || ext === ".htm") {
    return raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return raw.trim();
}

/* -------------------------------------------------------------------------- */
/* Structured Resume Parser & Persistence (`<user>/memory/RESUME.md`)         */
/* -------------------------------------------------------------------------- */

export function resumeFilePath(store: Store): string {
  return path.join(store.dir, "memory", "RESUME.md");
}

export function resumeMetaPath(store: Store): string {
  return path.join(store.dir, "memory", "resume-profile.json");
}

export function parseResumeProfile(
  rawText: string,
  overrides: {
    targetRoles?: string;
    preferredCities?: string;
    expectedSalaryK?: string;
    sourceLabel?: string;
  } = {},
): StructuredResumeProfile {
  const cleaned = rawText.replace(/\r\n/g, "\n").trim();
  const lines = cleaned
    .split("\n")
    .map((l) => l.replace(/^[#>*\-\s]+/, "").trim())
    .filter(Boolean);

  // 1. Candidate name
  let candidateName: string | undefined;
  const nameMatch =
    /(?:姓名|候选人|Name)\s*[:：]\s*([^\s|,，；;]{2,16})/i.exec(cleaned) ??
    /^([\u4e00-\u9fa5]{2,4})(?:\s*[|｜·\-]\s*|\s+)(?:男|女|\d{2}岁|1\d{10}|.*(?:工程师|经理|研究|设计|专家|硕士|本科))/m.exec(
      cleaned,
    );
  if (nameMatch) candidateName = nameMatch[1]?.trim();

  // 2. Years of experience
  let yearsExperience: number | undefined;
  const expMatch =
    /(\d{1,2})\s*(?:\+?\s*)?年(?:以上)?(?:工作|研发|产品|从业|开发|项目|相关)?经验/.exec(cleaned) ??
    /(?:工作年限|经验|年限)\s*[:：]\s*(\d{1,2})\s*年/.exec(cleaned) ??
    /(\d{1,2})\s*years?\s+(?:of\s+)?experience/i.exec(cleaned);
  if (expMatch) {
    const yrs = Number(expMatch[1]);
    if (yrs >= 0 && yrs <= 45) yearsExperience = yrs;
  } else if (/(应届|校招|实习生|在读)/.test(cleaned)) {
    yearsExperience = 0;
  }

  // 3. Education
  let education: string | undefined;
  if (/(博士|Ph\.?D)/i.test(cleaned)) education = "博士";
  else if (/(硕士|研究生|Master|M\.S\.)/i.test(cleaned)) education = "硕士";
  else if (/(本科|学士|Bachelor|B\.S\.)/i.test(cleaned)) education = "本科";
  else if (/大专|专科/.test(cleaned)) education = "大专";

  // 4. Target roles
  const targetRoles: string[] = [];
  if (overrides.targetRoles?.trim()) {
    for (const r of overrides.targetRoles.split(/[,，/、;；]+/).map((s) => s.trim()).filter(Boolean)) {
      if (!targetRoles.includes(r)) targetRoles.push(r);
    }
  }
  const explicitRoleMatch = /(?:求职意向|期望职位|目标岗位|应聘岗位)\s*[:：]\s*([^\n]{2,50})/.exec(cleaned);
  if (explicitRoleMatch) {
    for (const r of explicitRoleMatch[1]!.split(/[,，/、|｜]+/).map((s) => s.trim()).filter(Boolean)) {
      if (r.length <= 24 && !targetRoles.includes(r)) targetRoles.push(r);
    }
  }
  for (const entry of KNOWN_ROLE_PATTERNS) {
    if (entry.re.test(cleaned) && !targetRoles.includes(entry.label)) {
      targetRoles.push(entry.label);
    }
  }

  // 5. Skills
  const skills=skillsMentioned(cleaned);

  // 6. Preferred cities
  const preferredCities: string[] = [];
  if (overrides.preferredCities?.trim()) {
    for (const c of overrides.preferredCities.split(/[,，/、\s]+/).map((s) => s.trim()).filter(Boolean)) {
      if (!preferredCities.includes(c)) preferredCities.push(c);
    }
  }
  for (const city of KNOWN_CITIES) {
    if (cleaned.toLowerCase().includes(city.toLowerCase()) && !preferredCities.includes(city)) {
      preferredCities.push(city);
    }
  }

  // 7. Expected salary (K / month)
  let expectedSalaryMinK: number | undefined;
  let expectedSalaryMaxK: number | undefined;
  const salarySource = `${overrides.expectedSalaryK ?? ""}\n${cleaned}`;
  const salRange = /(\d{1,3})\s*[kK]?\s*[-~～至]\s*(\d{1,3})\s*[kK]/.exec(salarySource);
  if (salRange) {
    expectedSalaryMinK = Number(salRange[1]);
    expectedSalaryMaxK = Number(salRange[2]);
  } else {
    const salSingle = /(?:期望薪资|薪资要求|月薪)\s*[:：]?\s*(\d{1,3})\s*[kK]/.exec(salarySource);
    if (salSingle) expectedSalaryMinK = Number(salSingle[1]);
  }

  // 8. Highlights (up to 4 substantive project/achievement lines)
  const highlights = lines
    .filter((l) => l.length >= 16 && l.length <= 140 && !/^(姓名|电话|手机|邮箱|求职意向|期望城市)/.test(l))
    .slice(0, 4);

  const roleText = targetRoles.slice(0, 2).join(" / ") || "综合岗位";
  const expText =
    yearsExperience === undefined ? "" : yearsExperience === 0 ? "应届/校招 · " : `${yearsExperience}年经验 · `;
  const eduText = education ? `${education} · ` : "";
  const skillText = skills.slice(0, 6).join("、");
  const headline = `${candidateName ? `${candidateName} · ` : ""}${expText}${eduText}${roleText}${skillText ? `（核心技能：${skillText}）` : ""}`;

  return {
    candidateName,
    headline,
    yearsExperience,
    education,
    targetRoles: targetRoles.slice(0, 5),
    skills: skills.slice(0, 24),
    preferredCities: preferredCities.slice(0, 5),
    expectedSalaryMinK,
    expectedSalaryMaxK,
    highlights,
    rawText: cleaned.slice(0, 16_000),
    sourceLabel: overrides.sourceLabel || "对话录入",
    updatedAt: new Date().toISOString(),
  };
}

export function saveUserResume(
  store: Store,
  rawText: string,
  overrides: {
    targetRoles?: string;
    preferredCities?: string;
    expectedSalaryK?: string;
    sourceLabel?: string;
  } = {},
): StructuredResumeProfile {
  const trimmed = rawText.trim();
  if (trimmed.length < 20) {
    throw new Error("简历内容过短（至少需包含目标方向、核心技能或主要经历摘要，不少于 20 字）。");
  }
  const profile = parseResumeProfile(trimmed, overrides);
  const memDir = path.join(store.dir, "memory");
  fs.mkdirSync(memDir, { recursive: true });

  const mdLines = [
    `# 用户求职简历档案（RESUME.md）`,
    ``,
    `- **更新时间**：${profile.updatedAt}`,
    `- **来源**：${profile.sourceLabel}`,
    `- **画像摘要**：${profile.headline}`,
    profile.targetRoles.length ? `- **意向岗位**：${profile.targetRoles.join("、")}` : "",
    profile.preferredCities.length ? `- **意向城市**：${profile.preferredCities.join("、")}` : "",
    profile.expectedSalaryMinK
      ? `- **期望月薪**：${profile.expectedSalaryMinK}${profile.expectedSalaryMaxK ? `-${profile.expectedSalaryMaxK}` : "+"}K`
      : "",
    profile.skills.length ? `- **核心技能**：${profile.skills.join(" / ")}` : "",
    ``,
    `## 原始简历正文`,
    ``,
    profile.rawText,
    ``,
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  fs.writeFileSync(resumeFilePath(store), mdLines, "utf8");
  fs.writeFileSync(resumeMetaPath(store), JSON.stringify(profile, null, 2), "utf8");

  // Also sync resume summary to jobs_feed plugin config & Memory RSI so all recruiting surfaces share it!
  try {
    store.config.plugins ??= {};
    const existingPlugin = store.config.plugins.jobs_feed ?? {};
    store.config.plugins.jobs_feed = {
      ...existingPlugin,
      config: {
        ...(existingPlugin.config ?? {}),
        resumeSummary: `${profile.headline} ${profile.highlights.join("；")}`.slice(0, 1200),
      },
    };
    store.saveConfig();
  } catch {
    // non-fatal
  }

  try {
    recordMemoryItem(store, {
      layer: "semantic",
      dimension: "goals",
      entityKeys: ["user:resume"],
      tags: ["resume", "recruiting"],
      content: `用户求职简历档案：${profile.headline}${profile.preferredCities.length ? `，意向城市：${profile.preferredCities.join("/")}` : ""}`,
      sourceKind: "profile_sync",
      provenanceTags: ["memory/RESUME.md"],
      confidence: 0.95,
      salience: 0.9,
    });
  } catch {
    // non-fatal
  }

  return profile;
}

const RESUME_FILENAME_RE = /(简历|resume|\bcv\b|求职)/i;
const RESUME_FILE_EXT_RE = /\.(pdf|docx|md|markdown|txt)$/i;

function tryDiscoverResumeFileInDir(dirPath: string | undefined): string | undefined {
  if (!dirPath) return undefined;
  try {
    if (!fs.existsSync(dirPath)) return undefined;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    const candidates: Array<{ full: string; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!RESUME_FILENAME_RE.test(entry.name) || !RESUME_FILE_EXT_RE.test(entry.name)) continue;
      const full = path.join(dirPath, entry.name);
      const st = fs.statSync(full);
      if (st.size >= 24 && st.size <= 10 * 1024 * 1024) {
        candidates.push({ full, mtimeMs: st.mtimeMs });
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return candidates[0]?.full;
  } catch {
    return undefined;
  }
}

/**
 * Check whether Heron already possesses the user's resume (saved RESUME.md,
 * auto-discovered resume file in workspace, or configured `jobs_feed.resumeSummary`).
 */
export function inspectUserResume(store: Store, activeWorkspaceDir?: string, options?: {storedOnly?:boolean}): ResumeInspectionResult {
  // 1. Saved structured profile JSON + RESUME.md
  try {
    if (fs.existsSync(resumeMetaPath(store))) {
      const parsed = JSON.parse(fs.readFileSync(resumeMetaPath(store), "utf8")) as StructuredResumeProfile;
      if (parsed && typeof parsed.rawText === "string" && parsed.rawText.trim().length >= 20) {
        return { ready: true, profile: parsed };
      }
    }
    if (fs.existsSync(resumeFilePath(store))) {
      const md = fs.readFileSync(resumeFilePath(store), "utf8");
      if (md.trim().length >= 20) {
        const profile = parseResumeProfile(md, { sourceLabel: "memory/RESUME.md" });
        return { ready: true, profile };
      }
    }
  } catch {
    // continue to fallbacks
  }

  // In a closed archive request only the gateway may read named files in
  // the bound workspace. Do not silently substitute another resume.
  if(options?.storedOnly)return {ready:false,missingReason:"未找到已保存的简历档案。"};
  // 2. Preview a discovered file in memory. Only an explicit save or an
  // upload flow may sync a profile, plugin configuration and memory.
  const dirsToCheck = [
    activeWorkspaceDir,
    store.getSettings().defaultWorkspaceDir,
    store.defaultFilesDir(),
  ].filter((d): d is string => Boolean(d));
  for (const dir of [...new Set(dirsToCheck)]) {
    const found = tryDiscoverResumeFileInDir(dir);
    if (found) {
      try {
        const buf = fs.readFileSync(found);
        const text = extractDocumentTextFromBuffer(buf, path.extname(found));
        if (text.length >= 20) {
          const profile = parseResumeProfile(text.trim(), {
            sourceLabel: `工作区简历文件 ${path.basename(found)}`,
          });
          return { ready: true, profile, autoDiscoveredPath: found };
        }
      } catch {
        // ignore corrupted candidate
      }
    }
  }

  // 3. Plugin config `jobs_feed.resumeSummary`
  try {
    const jfCfg = store.config.plugins?.jobs_feed?.config ?? {};
    const summary = typeof jfCfg.resumeSummary === "string" ? jfCfg.resumeSummary.trim() : "";
    if (summary.length >= 20) {
      const profile = parseResumeProfile(summary, { sourceLabel: "招聘插件简历摘要" });
      return { ready: true, profile };
    }
  } catch {
    // ignore
  }

  return {
    ready: false,
    missingReason:
      "尚未录入你的简历信息。为了在 BOSS直聘 / 脉脉上精准筛选匹配的岗位并生成定制投递话术，请先提供你的简历（可直接粘贴简历文字、点击输入框左下角 📎 上传 PDF / Word / Markdown 简历文件，或简述目标岗位、工作年限、核心技术栈/项目经历、期望城市与薪资区间）。",
  };
}

/* -------------------------------------------------------------------------- */
/* 5-Dimensional Job-Resume Matching & Tailored Greeting Generator            */
/* -------------------------------------------------------------------------- */

function parseJobSalaryRangeK(salaryText?: string): { minK?: number; maxK?: number } {
  if (!salaryText) return {};
  const m = /(\d+(?:\.\d+)?)\s*[-~～]\s*(\d+(?:\.\d+)?)\s*[kK千]/i.exec(salaryText);
  if (m) {
    return { minK: Number(m[1]), maxK: Number(m[2]) };
  }
  const wan = /(\d+(?:\.\d+)?)\s*[-~～]\s*(\d+(?:\.\d+)?)\s*万/.exec(salaryText);
  if (wan) {
    return { minK: Number(wan[1]) * 10, maxK: Number(wan[2]) * 10 };
  }
  return {};
}

// A parsed profile may contain education, goals, employers and contact details
// in "highlights". None of those establish project ownership or proficiency.
export function draftJobGreeting(
  job: Pick<JobPosting,"title"|"company">,
  resume: Pick<StructuredResumeProfile,"yearsExperience"|"skills">,
  matchedSkills: string[],
) {
  const years=resume.yearsExperience;
  const experience=years!==undefined&&Number.isInteger(years)&&years>0?"我有 "+years+" 年经验。":"";
  const skills=matchedSkills.filter(s=>resume.skills.includes(s));
  const background=skills.length?skills:resume.skills;
  const focus=background.length?"我的简历中列有 "+background.slice(0,4).join("、")+"。":"";
  return "您好！我对"+job.company+"的「"+job.title+"」感兴趣。"+experience+focus+
    "想了解这个岗位的具体职责和要求，方便发一份简历与您交流吗？";
}

export function scoreJobAgainstResume(job: JobPosting, resume: StructuredResumeProfile): JobResumeMatchResult {
  const haystack = `${job.title} ${job.company} ${job.location} ${job.tags.join(" ")} ${job.description ?? ""}`;
  const lowerHaystack = haystack.toLowerCase();
  const matchedReasons: string[] = [];
  const gapNotes: string[] = [];

  // 1. Role alignment (0..35)
  let roleScore = 12;
  const roleTokens = resume.targetRoles.flatMap((r) =>
    r
      .split(/[\s/、,，-]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2),
  );
  const directRoleHit = resume.targetRoles.find((r) =>
    job.title.toLowerCase().includes(r.replace(/\s+/g, "").toLowerCase()),
  );
  const tokenRoleHits = roleTokens.filter((tok) => job.title.toLowerCase().includes(tok.toLowerCase()));
  if (directRoleHit) {
    roleScore = 35;
    matchedReasons.push(`岗位方向高度契合（命中意向岗位「${directRoleHit}」）`);
  } else if (tokenRoleHits.length >= 2) {
    roleScore = 30;
    matchedReasons.push(`岗位标题契合（命中「${tokenRoleHits.slice(0, 3).join(" / ")}」）`);
  } else if (tokenRoleHits.length === 1) {
    roleScore = 23;
    matchedReasons.push(`岗位方向相关（命中「${tokenRoleHits[0]}」）`);
  } else {
    gapNotes.push("岗位名称与简历核心意向方向存在一定跨度");
  }

  // 2. Skill overlap (0..30)
  const matchedSkills = resume.skills.filter((skill) => lowerHaystack.includes(skill.toLowerCase()));
  let skillScore = 8;
  if (matchedSkills.length >= 4) {
    skillScore = 30;
  } else if (matchedSkills.length === 3) {
    skillScore = 26;
  } else if (matchedSkills.length === 2) {
    skillScore = 21;
  } else if (matchedSkills.length === 1) {
    skillScore = 15;
  } else if (resume.skills.length === 0) {
    skillScore = 15;
  } else {
    gapNotes.push("职位标签未明显出现简历核心技术栈关键词，建议点开详情核对 JD");
  }
  if (matchedSkills.length > 0) {
    matchedReasons.push(`核心技能命中 ${matchedSkills.length} 项（${matchedSkills.slice(0, 5).join("、")}）`);
  }

  // 3. City / Remote alignment (0..15)
  let cityScore = 10;
  const isRemoteJob = /(远程|remote|anywhere)/i.test(`${job.location} ${job.title}`);
  if (resume.preferredCities.length === 0) {
    cityScore = 12;
  } else {
    const cityHit = resume.preferredCities.find((c) => job.location.toLowerCase().includes(c.toLowerCase()));
    if (cityHit) {
      cityScore = 15;
      matchedReasons.push(`工作地点匹配（${cityHit}）`);
    } else if (isRemoteJob && resume.preferredCities.some((c) => /远程|remote/i.test(c))) {
      cityScore = 15;
      matchedReasons.push("支持远程办公");
    } else if (isRemoteJob) {
      cityScore = 12;
    } else if (!job.location || /^(?:地点未提供|未知地点)$/.test(job.location)) {
      // Keep the unverified-location score without claiming a known mismatch.
      cityScore = 4;
      gapNotes.push("未提供工作地点，需核实是否符合城市偏好");
    } else {
      cityScore = 4;
      gapNotes.push(`工作地点（${job.location}）不在简历偏好城市（${resume.preferredCities.join("/")}）内`);
    }
  }

  // 4. Salary alignment (0..10)
  let salaryScore = 8;
  // A foreign or annual pay range cannot establish coverage of a CNY
  // monthly target. Preserve the source amount for independent review.
  const publicFeed=job.source==="remotive"||job.source==="arbeitnow";
  const pay=job.salary??"";
  const comparable=!/(?:USD|EUR|GBP|\$|€|£|annual|year|annum|年薪|\/年)/i.test(pay)&&
    (!publicFeed||/(?:CNY|RMB|人民币|元)/i.test(pay)&&/(?:月薪|每月|\/月|monthly|per month)/i.test(pay));
  const jobSal = comparable?parseJobSalaryRangeK(job.salary):{};
  if(!comparable&&pay&&resume.expectedSalaryMinK)gapNotes.push("薪资币种或计薪周期无法与期望月薪直接比较");
  if (resume.expectedSalaryMinK && jobSal.maxK) {
    if (jobSal.maxK >= resume.expectedSalaryMinK) {
      salaryScore = 10;
      matchedReasons.push(`薪资区间（${job.salary}）覆盖期望月薪（${resume.expectedSalaryMinK}K+）`);
    } else {
      salaryScore = 3;
      gapNotes.push(`职位薪资上限（${job.salary}）低于期望底线（${resume.expectedSalaryMinK}K）`);
    }
  }

  // 5. Experience seniority alignment (0..10)
  let expScore = 8;
  if (resume.yearsExperience !== undefined) {
    const needsSenior = /(资深|专家|高级|总监|架构|Staff|Principal|Senior|5-10年)/i.test(haystack);
    const needsJunior = /(实习|应届|校招|Intern|Junior)/i.test(haystack);
    if (needsSenior && resume.yearsExperience < 3) {
      expScore = 4;
      gapNotes.push("岗位偏向资深/专家级，可能对工作年限要求较高");
    } else if (needsJunior && resume.yearsExperience >= 3) {
      expScore = 4;
      gapNotes.push("岗位偏向校招/实习，与当前工作资历不符");
    } else {
      expScore = 10;
    }
  }

  const score = Math.min(100, Math.max(5, roleScore + skillScore + cityScore + salaryScore + expScore));
  const grade: JobResumeMatchResult["grade"] =
    score >= 78 ? "强烈推荐投递" : score >= 60 ? "值得沟通尝试" : "匹配度一般";

  const greetingDraft=draftJobGreeting(job,resume,matchedSkills);

  return {
    job,
    score,
    grade,
    breakdown: { roleScore, skillScore, cityScore, salaryScore, expScore },
    matchedSkills,
    matchedReasons,
    gapNotes,
    greetingDraft,
  };
}

export function formatMatchedJobMarkdown(match: JobResumeMatchResult, index?: number): string {
  const prefix = index !== undefined ? `${index + 1}. ` : "- ";
  const { job } = match;
  const label = job.source === "boss" || job.source === "maimai" ? jobLinkLabel(job.url) : "官方投递直达";
  return [
    `${prefix}**【${match.score}分 · ${match.grade}】${job.title} — ${job.company}**（${job.location}${job.salary ? ` · ${job.salary}` : ""} · 来源：${job.source}）`,
    "   - **匹配亮点**："+(match.matchedReasons.join("；")||"未识别到明确匹配项"),
    !job.salary?.trim() ? "   - **薪资**：未提供" : "",
    match.gapNotes.length ? `   - **留意事项**：${match.gapNotes.join("；")}` : "",
    `   - **定制投递/打招呼话术**：> ${match.greetingDraft}`,
    job.url ? `   - **${label}**：${job.url}` : "   - **职位链接**：未提供",
  ]
    .filter(Boolean)
    .join("\n");
}
