import crypto from "node:crypto";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  clampInt,
  isValidIsoDate,
  pluginRequestText,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";

export interface CaldavFetchOptions {
  calendarUrl?: string;
  username?: string;
  password?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  now?: Date;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface CaldavEvent {
  uid: string;
  summary: string;
  dtstart: string;
  dtend?: string;
  startIso?: string;
  endIso?: string;
  location?: string;
  description?: string;
  isAllDay: boolean;
}

export function validateCaldavUrl(raw: unknown): string | undefined {
  const text = str(raw);
  if (!/^https?:\/\//i.test(text)) return undefined;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname) return undefined;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

export function parseCaldavUid(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text) return undefined;
  if (!/^[A-Za-z0-9._@-]{1,128}$/.test(text) || text === "." || text === "..") return undefined;
  return text;
}

/** Escape RFC 5545 TEXT values and strip raw CR/LF/control chars to prevent CRLF header/property injection. */
export function escapeIcsText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

export function unescapeIcsText(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === "n" || next === "N") {
        out += "\n";
        i += 1;
        continue;
      }
      if (next === "," || next === ";" || next === "\\") {
        out += next;
        i += 1;
        continue;
      }
    }
    out += raw[i];
  }
  return out;
}

export function formatIcsUtcTimestamp(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

function safeFromCodePoint(cp: number, fallback: string): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return fallback;
  }
  return String.fromCodePoint(cp);
}

function decodeXmlEntities(xml: string): string {
  return xml
    .replace(/&#x([0-9a-fA-F]+);/g, (full, hex) => safeFromCodePoint(Number.parseInt(hex, 16), full))
    .replace(/&#(\d+);/g, (full, dec) => safeFromCodePoint(Number.parseInt(dec, 10), full))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseIcsDateToIso(rawVal: string): { iso?: string; sortMs: number; isAllDay: boolean } {
  const val = rawVal.trim();
  // Pure date YYYYMMDD (all-day)
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(val);
  if (dateOnly) {
    const isoDate = `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
    const ms = Date.parse(`${isoDate}T00:00:00Z`);
    return { iso: isoDate, sortMs: Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY, isAllDay: true };
  }
  // Datetime YYYYMMDDTHHMMSS(Z?)
  const dtMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/i.exec(val);
  if (dtMatch) {
    const year = Number(dtMatch[1]);
    const month = Number(dtMatch[2]);
    const day = Number(dtMatch[3]);
    const hour = Number(dtMatch[4]);
    const minute = Number(dtMatch[5]);
    const second = Number(dtMatch[6]);
    const date = dtMatch[7]
      ? new Date(Date.UTC(year, month - 1, day, hour, minute, second))
      : new Date(year, month - 1, day, hour, minute, second);
    const ms = date.getTime();
    return {
      iso: Number.isFinite(ms) ? date.toISOString() : undefined,
      sortMs: Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY,
      isAllDay: false,
    };
  }
  const ms = Date.parse(val);
  return {
    iso: Number.isFinite(ms) ? new Date(ms).toISOString() : undefined,
    sortMs: Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY,
    isAllDay: false,
  };
}

/**
 * Parse VEVENT blocks from one ICS string:
 * - Unfolds RFC 5545 folded lines (`CRLF` / `LF` followed by space or tab)
 * - Skips nested `BEGIN:VALARM ... END:VALARM` blocks
 * - Unescapes `\n`, `\,`, `\;`, `\\`
 */
export function parseIcsEvents(icsText: string): CaldavEvent[] {
  const unfolded = icsText.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);

  const events: CaldavEvent[] = [];
  let inEvent = false;
  let inAlarm = false;
  let current: Record<string, string> = {};

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    const upper = line.toUpperCase();

    if (upper === "BEGIN:VEVENT") {
      inEvent = true;
      inAlarm = false;
      current = {};
      continue;
    }
    if (upper === "END:VEVENT") {
      if (inEvent) {
        const uid = str(current.UID);
        const summary = str(current.SUMMARY);
        const dtstart = str(current.DTSTART);
        if (uid && summary && dtstart) {
          const startInfo = parseIcsDateToIso(dtstart);
          const dtend = str(current.DTEND) || undefined;
          const endInfo = dtend ? parseIcsDateToIso(dtend) : undefined;
          events.push({
            uid,
            summary,
            dtstart,
            dtend,
            startIso: startInfo.iso,
            endIso: endInfo?.iso,
            location: str(current.LOCATION) || undefined,
            description: str(current.DESCRIPTION) || undefined,
            isAllDay: startInfo.isAllDay,
          });
        }
      }
      inEvent = false;
      inAlarm = false;
      current = {};
      continue;
    }
    if (!inEvent) continue;

    if (upper === "BEGIN:VALARM") {
      inAlarm = true;
      continue;
    }
    if (upper === "END:VALARM") {
      inAlarm = false;
      continue;
    }
    if (inAlarm) continue;

    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const propHead = line.slice(0, colonIdx);
    const propVal = line.slice(colonIdx + 1);
    const propName = propHead.split(";")[0].trim().toUpperCase();

    if (propName === "UID" || propName === "DTSTART" || propName === "DTEND") {
      current[propName] = propVal.trim();
    } else if (propName === "SUMMARY" || propName === "LOCATION" || propName === "DESCRIPTION") {
      current[propName] = unescapeIcsText(propVal).trim();
    }
  }

  return events;
}

/**
 * Extract all `<*:calendar-data>` elements from a CalDAV `REPORT` XML multistatus response
 * (or fall back to parsing raw ICS text directly) and return deduplicated, sorted events.
 */
export function parseCaldavReportXml(
  xmlOrIcs: string,
  options: { query?: string; limit?: number } = {},
): CaldavEvent[] {
  const blocks: string[] = [];
  const calDataRe = /<(?:[A-Za-z0-9_-]+:)?calendar-data\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?calendar-data>/gi;
  let match: RegExpExecArray | null;
  while ((match = calDataRe.exec(xmlOrIcs)) !== null) {
    let inner = match[1].trim();
    const cdataMatch = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(inner);
    if (cdataMatch) {
      inner = cdataMatch[1];
    } else {
      inner = decodeXmlEntities(inner);
    }
    blocks.push(inner);
  }
  if (!blocks.length && /BEGIN:VEVENT/i.test(xmlOrIcs)) {
    blocks.push(xmlOrIcs);
  }

  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 20, 1, 50);
  const seen = new Set<string>();
  const candidates: Array<{ event: CaldavEvent; sortMs: number }> = [];

  for (const block of blocks) {
    for (const ev of parseIcsEvents(block)) {
      const dedupeKey = `${ev.uid}:${ev.dtstart}`;
      if (seen.has(dedupeKey)) continue;
      if (query) {
        const haystack = `${ev.summary}\n${ev.location ?? ""}\n${ev.description ?? ""}`.toLowerCase();
        if (!haystack.includes(query)) continue;
      }
      seen.add(dedupeKey);
      const { sortMs } = parseIcsDateToIso(ev.dtstart);
      candidates.push({ event: ev, sortMs });
    }
  }

  candidates.sort((a, b) => {
    if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs;
    return a.event.uid.localeCompare(b.event.uid);
  });

  return candidates.slice(0, limit).map((c) => c.event);
}

function buildBasicAuthHeader(username: string, password: string): string {
  const encoded = Buffer.from(`${username}:${password}`, "utf8").toString("base64");
  return `Basic ${encoded}`;
}

function resolveCredentials(
  config: Record<string, unknown>,
  explicit?: { calendarUrl?: string; username?: string; password?: string },
): { calendarUrl?: string; username?: string; password?: string } {
  const calendarUrl = validateCaldavUrl(explicit?.calendarUrl) ?? validateCaldavUrl(config.calendarUrl);
  const username = str(explicit?.username) || str(config.username) || undefined;
  const password = str(explicit?.password) || str(config.password) || str(process.env.CALDAV_PASSWORD) || undefined;
  return { calendarUrl, username, password };
}

function requireCredentials(options: CaldavFetchOptions): { calendarUrl: string; username: string; password: string } {
  const calendarUrl = validateCaldavUrl(options.calendarUrl);
  if (!calendarUrl) {
    throw new PluginHttpError("无效或缺少 CalDAV 日历地址（calendarUrl，必须为 http(s):// URL）。");
  }
  const username = str(options.username);
  if (!username) {
    throw new PluginHttpError("尚未配置 CalDAV 用户名（username）。");
  }
  const password = str(options.password);
  if (!password) {
    throw new PluginHttpError("尚未配置 CalDAV 密码或应用专用密码（password）。");
  }
  return { calendarUrl, username, password };
}

export function buildCaldavReportBody(start: Date, end: Date): string {
  return [
    `<?xml version="1.0" encoding="utf-8"?>`,
    `<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">`,
    `  <D:prop>`,
    `    <D:getetag/>`,
    `    <C:calendar-data/>`,
    `  </D:prop>`,
    `  <C:filter>`,
    `    <C:comp-filter name="VCALENDAR">`,
    `      <C:comp-filter name="VEVENT">`,
    `        <C:time-range start="${formatIcsUtcTimestamp(start)}" end="${formatIcsUtcTimestamp(end)}"/>`,
    `      </C:comp-filter>`,
    `    </C:comp-filter>`,
    `  </C:filter>`,
    `</C:calendar-query>`,
  ].join("\n");
}

function parseEventInputDate(raw: string): Date | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    if (!isValidIsoDate(text)) return undefined;
    return new Date(`${text}T00:00:00Z`);
  }
  const prefix = /^(\d{4}-\d{2}-\d{2})T/.exec(text);
  if (prefix && !isValidIsoDate(prefix[1])) return undefined;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms);
}

export function buildVEventIcs(params: {
  uid: string;
  summary: string;
  start: Date;
  end: Date;
  location?: string;
  description?: string;
  now?: Date;
}): string {
  const dtstamp = formatIcsUtcTimestamp(params.now ?? new Date());
  const dtstart = formatIcsUtcTimestamp(params.start);
  const dtend = formatIcsUtcTimestamp(params.end);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Heron Agent//CalDAV Plugin//EN",
    "BEGIN:VEVENT",
    `UID:${escapeIcsText(params.uid)}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART:${dtstart}`,
    `DTEND:${dtend}`,
    `SUMMARY:${escapeIcsText(params.summary)}`,
  ];
  if (params.location) lines.push(`LOCATION:${escapeIcsText(params.location)}`);
  if (params.description) lines.push(`DESCRIPTION:${escapeIcsText(params.description)}`);
  lines.push("END:VEVENT", "END:VCALENDAR", "");
  return lines.join("\r\n");
}

function eventToItem(event: CaldavEvent, calendarUrl: string): SourceItem {
  const timeRange = event.endIso
    ? `${event.startIso ?? event.dtstart} → ${event.endIso}`
    : event.startIso ?? event.dtstart;
  const meta = [
    `时间: ${timeRange}${event.isAllDay ? " (全天)" : ""}`,
    event.location ? `地点: ${event.location}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = [meta, event.description].filter(Boolean).join("\n\n");

  return {
    externalId: `caldav:${event.uid}:${event.dtstart}`,
    title: `${event.summary}${event.startIso ? ` (${event.startIso.slice(0, 16).replace("T", " ")})` : ""}`.slice(0, 200),
    url: `${calendarUrl}/${encodeURIComponent(event.uid)}.ics`,
    abstract: body.slice(0, 3_500) || undefined,
    publishedAt: event.startIso && event.startIso.includes("T") ? event.startIso : undefined,
  };
}

export async function fetchCaldavEvents(
  params: { daysAhead?: number; query?: string; limit?: number } = {},
  options: CaldavFetchOptions = {},
): Promise<CaldavEvent[]> {
  const { calendarUrl, username, password } = requireCredentials(options);
  const daysAhead = clampInt(params.daysAhead, 7, 1, 90);
  const now = options.now ?? new Date();
  const end = new Date(now.getTime() + daysAhead * 86_400_000);
  const xmlBody = buildCaldavReportBody(now, end);

  const res = await pluginRequestText(calendarUrl, {
    method: "REPORT",
    headers: {
      authorization: buildBasicAuthHeader(username, password),
      depth: "1",
      "content-type": "application/xml; charset=utf-8",
    },
    body: xmlBody,
    timeoutMs: options.timeoutMs,
    providerLabel: "CalDAV 日历",
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  return parseCaldavReportXml(res.text, {
    query: params.query,
    limit: clampInt(params.limit, 20, 1, 50),
  });
}

export async function createCaldavEvent(
  params: {
    summary: string;
    start: string;
    end?: string;
    location?: string;
    description?: string;
    uid?: string;
  },
  options: CaldavFetchOptions = {},
): Promise<{ event: CaldavEvent; url: string }> {
  const { calendarUrl, username, password } = requireCredentials(options);
  const summary = str(params.summary);
  if (!summary) {
    throw new PluginHttpError("创建 CalDAV 日程需要提供非空标题 summary。");
  }
  const startDate = parseEventInputDate(str(params.start));
  if (!startDate) {
    throw new PluginHttpError(`无效的开始时间「${str(params.start)}」：请使用 ISO-8601 格式（如 2026-12-01T10:00:00Z）。`);
  }
  let endDate: Date;
  if (params.end !== undefined && str(params.end)) {
    const parsedEnd = parseEventInputDate(str(params.end));
    if (!parsedEnd) {
      throw new PluginHttpError(`无效的结束时间「${str(params.end)}」：请使用 ISO-8601 格式。`);
    }
    if (parsedEnd.getTime() <= startDate.getTime()) {
      throw new PluginHttpError("日程结束时间必须晚于开始时间。");
    }
    endDate = parsedEnd;
  } else {
    endDate = new Date(startDate.getTime() + 60 * 60_000);
  }

  let uid: string;
  if (params.uid !== undefined && str(params.uid)) {
    const validUid = parseCaldavUid(params.uid);
    if (!validUid) {
      throw new PluginHttpError("无效的日程 UID（仅允许字母、数字、._@-）。");
    }
    uid = validUid;
  } else {
    uid = `heron-${crypto.randomUUID()}`;
  }

  const location = str(params.location) || undefined;
  const description = str(params.description) || undefined;
  const icsBody = buildVEventIcs({
    uid,
    summary,
    start: startDate,
    end: endDate,
    location,
    description,
    now: options.now,
  });

  const targetUrl = `${calendarUrl}/${encodeURIComponent(uid)}.ics`;
  await pluginRequestText(targetUrl, {
    method: "PUT",
    headers: {
      authorization: buildBasicAuthHeader(username, password),
      "content-type": "text/calendar; charset=utf-8",
    },
    body: icsBody,
    timeoutMs: options.timeoutMs,
    providerLabel: "CalDAV 日历",
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  const dtstart = formatIcsUtcTimestamp(startDate);
  const dtend = formatIcsUtcTimestamp(endDate);
  return {
    url: targetUrl,
    event: {
      uid,
      summary,
      dtstart,
      dtend,
      startIso: startDate.toISOString(),
      endIso: endDate.toISOString(),
      location,
      description,
      isAllDay: false,
    },
  };
}

export async function fetchCaldavSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<CaldavFetchOptions, "calendarUrl" | "username" | "password"> = {},
): Promise<SourceItem[]> {
  const creds = resolveCredentials(pluginConfig, {
    calendarUrl: str(source.config.calendarUrl) || undefined,
  });
  const events = await fetchCaldavEvents(
    {
      daysAhead: clampInt(source.config.daysAhead, 7, 1, 90),
      query: str(source.config.query) || undefined,
      limit: clampInt(source.config.maxItems, 20, 1, 50),
    },
    {
      ...options,
      calendarUrl: creds.calendarUrl,
      username: creds.username,
      password: creds.password,
    },
  );
  const effectiveUrl = creds.calendarUrl!;
  return events.map((ev) => eventToItem(ev, effectiveUrl));
}

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:displayname/>
    <D:resourcetype/>
  </D:prop>
</D:propfind>`;

export async function testCaldavConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<CaldavFetchOptions, "calendarUrl" | "username" | "password"> = {},
): Promise<PluginTestResult> {
  const creds = resolveCredentials(context.config);
  if (!creds.calendarUrl) {
    return { ok: false, message: "尚未配置有效的 CalDAV 日历地址（calendarUrl）。" };
  }
  if (!creds.username || !creds.password) {
    return { ok: false, message: "尚未配置 CalDAV 用户名或密码，请在插件设置中补全后重试。" };
  }
  try {
    const res = await pluginRequestText(creds.calendarUrl, {
      method: "PROPFIND",
      headers: {
        authorization: buildBasicAuthHeader(creds.username, creds.password),
        depth: "0",
        "content-type": "application/xml; charset=utf-8",
      },
      body: PROPFIND_BODY,
      timeoutMs: options.timeoutMs,
      providerLabel: "CalDAV 日历",
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      skipPublicUrlCheck: options.skipPublicUrlCheck,
    });
    const nameMatch = /<(?:[A-Za-z0-9_-]+:)?displayname\b[^>]*>([^<]+)<\/(?:[A-Za-z0-9_-]+:)?displayname>/i.exec(
      res.text,
    );
    const displayName = nameMatch ? decodeXmlEntities(nameMatch[1]).trim() : "";
    return {
      ok: true,
      message: `CalDAV 日历连接正常${displayName ? `（${displayName}）` : ""}（HTTP ${res.status}）`,
      detail: { status: res.status, displayName: displayName || undefined },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatEventLine(ev: CaldavEvent): string {
  const when = ev.endIso
    ? `${ev.startIso ?? ev.dtstart} ~ ${ev.endIso}`
    : ev.startIso ?? ev.dtstart;
  const loc = ev.location ? ` · 地点: ${ev.location}` : "";
  const desc = ev.description ? `  ${ev.description.replace(/\s+/g, " ").slice(0, 160)}` : "";
  return [`- ${ev.summary} [${when}]${loc}`, desc].filter(Boolean).join("\n");
}

export const caldavPlugin: PluginManifest = {
  id: "caldav",
  name: "CalDAV 双向日历",
  description: "通过标准 RFC 4791 / RFC 5545 CalDAV 协议对接 iCloud、Nextcloud、Fastmail 等日历，支持双向同步日程与创建事件。",
  icon: "🗓️",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理自动掌握你未来几天的日程安排，并在对话中直接写入新的日历事件。",
  setupHint: "填入 CalDAV 日历集合地址（如 Nextcloud/iCloud 日历 URL）、用户名与应用专用密码，点击测试连接即可启用。",
  fields: [
    {
      key: "calendarUrl",
      label: "CalDAV 日历地址",
      type: "url",
      required: true,
      placeholder: "https://caldav.icloud.com/... 或 Nextcloud 日历地址",
      hint: "标准 CalDAV 日历集合 URL（仅允许公网 http/https 地址）。",
    },
    {
      key: "username",
      label: "用户名 / 账号",
      type: "text",
      required: true,
      placeholder: "例如 user@icloud.com 或 Nextcloud 用户名",
    },
    {
      key: "password",
      label: "密码 / 应用专用密码",
      type: "password",
      required: true,
      secret: true,
      placeholder: "建议使用应用专用密码（App-Specific Password）",
      hint: "仅保存在本地 config.json，也可通过环境变量 CALDAV_PASSWORD 提供。",
    },
  ],
  source: {
    types: ["caldav"],
    label: "CalDAV 双向日历",
    description: "通过 CalDAV REPORT 定时拉取未来一段时间的日历事件。",
    observe: "poll",
    sourceFields: [
      {
        key: "calendarUrl",
        label: "日历地址覆盖（可选，留空使用插件默认地址）",
        type: "url",
        placeholder: "https://caldav.example.com/dav/calendars/user/work/",
      },
      {
        key: "daysAhead",
        label: "向后查看天数",
        type: "number",
        default: 7,
        min: 1,
        max: 90,
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "评审、面试、航班",
      },
      {
        key: "maxItems",
        label: "单次最多抓取条数",
        type: "number",
        default: 20,
        min: 1,
        max: 50,
      },
    ],
    fetch: ({ source, config }) => fetchCaldavSourceItems(source, config),
  },
  tools: [
    {
      name: "caldav_events",
      label: "查 CalDAV 日程",
      description: "Query upcoming CalDAV calendar events via RFC 4791 REPORT within daysAhead (1-90, default 7).",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          calendarUrl: { type: "string", description: "Optional calendar URL override" },
          daysAhead: { type: "number", description: "Days ahead to query (1-90, default 7)" },
          query: { type: "string", description: "Optional keyword substring filter" },
          limit: { type: "number", description: "Max events (1-50, default 20)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const creds = resolveCredentials(context.config, {
          calendarUrl: str(args.calendarUrl) || undefined,
        });
        try {
          const events = await fetchCaldavEvents(
            {
              daysAhead: clampInt(args.daysAhead, 7, 1, 90),
              query: str(args.query) || undefined,
              limit: clampInt(args.limit, 20, 1, 50),
            },
            {
              calendarUrl: creds.calendarUrl,
              username: creds.username,
              password: creds.password,
            },
          );
          if (!events.length) return toolOk("未来这段时间内没有符合条件的 CalDAV 日程。");
          return toolOk(`CalDAV 日程（共 ${events.length} 条）：\n${events.map(formatEventLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "caldav_create_event",
      label: "创建 CalDAV 日程",
      description: "Create a new VEVENT on the CalDAV calendar via RFC 5545 PUT (summary, ISO start, optional end/location/description).",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "Event title (required)" },
          start: { type: "string", description: "Start time in ISO-8601 format (required)" },
          end: { type: "string", description: "Optional end time in ISO-8601 format (defaults to start + 1 hour)" },
          location: { type: "string", description: "Optional event location" },
          description: { type: "string", description: "Optional event description" },
          calendarUrl: { type: "string", description: "Optional calendar URL override" },
        },
        required: ["summary", "start"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const creds = resolveCredentials(context.config, {
          calendarUrl: str(args.calendarUrl) || undefined,
        });
        try {
          const { event, url } = await createCaldavEvent(
            {
              summary: str(args.summary),
              start: str(args.start),
              end: str(args.end) || undefined,
              location: str(args.location) || undefined,
              description: str(args.description) || undefined,
            },
            {
              calendarUrl: creds.calendarUrl,
              username: creds.username,
              password: creds.password,
            },
          );
          return toolOk(`已创建 CalDAV 日程：\n${formatEventLine(event)}\n  ${url}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【CalDAV 双向日历插件】\n" +
    "- 汇总日程时清晰标注起止时间、地点与可能的冲突。\n" +
    "- 仅在用户明确要求新建日历日程时调用 caldav_create_event，确认好时间再写入。",
  chatHint: "可查询 CalDAV（iCloud/Nextcloud 等）未来日程，并支持直接创建新日程事件。",
  test: (context) => testCaldavConnection(context),
};
