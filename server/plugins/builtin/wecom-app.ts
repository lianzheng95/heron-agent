import crypto from "node:crypto";
import { assertPublicUrl } from "../../net.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  finiteNum,
  normalizeBaseUrl,
  pluginRequestJson,
  safeIsoFromSec,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_WECOM_API_BASE = "https://qyapi.weixin.qq.com";
const TOKEN_EXPIRY_BUFFER_MS = 60_000;

export interface WecomFetchOptions {
  apiBaseUrl?: string;
  corpId?: string;
  corpSecret?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  now?: Date;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface WecomSchedule {
  scheduleId: string;
  summary: string;
  description: string;
  location: string;
  organizer: string;
  startTimeSec: number;
  endTimeSec: number;
  startIso?: string;
  endIso?: string;
  calId?: string;
}

interface CachedWecomToken {
  accessToken: string;
  expiresAtMs: number;
}

const MAX_TOKEN_CACHE_ENTRIES = 64;
const tokenCache = new Map<string, CachedWecomToken>();

export function clearWecomTokenCache(): void {
  tokenCache.clear();
}

function wecomTokenCacheKey(base: string, corpId: string, corpSecret: string): string {
  return crypto.createHash("sha256").update(`${base}\0${corpId}\0${corpSecret}`).digest("hex");
}

function resolveCorpSecret(config: Record<string, unknown>, explicit?: string): string | undefined {
  const s = str(explicit) || str(config.corpSecret) || str(process.env.WECOM_CORP_SECRET);
  return s || undefined;
}

function redactSecret(message: string, secret?: string): string {
  if (!secret) return message;
  return message.replaceAll(secret, "[REDACTED]").replaceAll(encodeURIComponent(secret), "[REDACTED]");
}

export function mapWecomError(errcode: number, errmsg: string): string {
  switch (errcode) {
    case 40001:
      return `企业微信 corpSecret 无效或无权限（errcode=40001：${errmsg}），请检查应用 Secret。`;
    case 40013:
      return `企业微信 corpId 无效（errcode=40013：${errmsg}），请检查企业 ID。`;
    case 40014:
    case 42001:
      return `企业微信 access_token 无效或已过期（errcode=${errcode}：${errmsg}）。`;
    case 60020:
      return `企业微信拒绝了当前出口 IP（errcode=60020：${errmsg}），请将该 IP 加入企业微信应用可信 IP 白名单。`;
    case 81013:
      return `企业微信接收人（touser/toparty/totag）全部无效（errcode=81013：${errmsg}）。`;
    case 93000:
      return `企业微信群机器人 Webhook key 无效（errcode=93000：${errmsg}）。`;
    default:
      return `企业微信接口返回错误（errcode=${errcode}）：${errmsg || "未知错误"}`;
  }
}

function assertWecomEnvelope(raw: unknown, fallbackLabel: string): Record<string, unknown> {
  const obj = asRecord(raw);
  if (!obj) {
    throw new PluginHttpError(`${fallbackLabel}返回了无法识别的响应格式。`);
  }
  const errcode = finiteNum(obj.errcode);
  if (errcode !== undefined && errcode !== 0) {
    throw new PluginHttpError(mapWecomError(errcode, str(obj.errmsg)));
  }
  return obj;
}

/**
 * Fetch and cache a WeCom application `access_token` via `/cgi-bin/gettoken`.
 */
export async function getWecomAccessToken(options: WecomFetchOptions): Promise<string> {
  const corpId = str(options.corpId);
  const corpSecret = str(options.corpSecret);
  if (!corpId || !corpSecret) {
    throw new PluginHttpError("尚未配置企业微信 corpId 或 corpSecret：请在「插件 → 企业微信应用」中填写。");
  }
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_WECOM_API_BASE);
  const cacheKey = wecomTokenCacheKey(base, corpId, corpSecret);
  const nowMs = options.now ? options.now.getTime() : Date.now();
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs + TOKEN_EXPIRY_BUFFER_MS) {
    return cached.accessToken;
  }

  const qs = new URLSearchParams({ corpid: corpId, corpsecret: corpSecret }).toString();
  let raw: unknown;
  try {
    raw = await pluginRequestJson<unknown>(`${base}/cgi-bin/gettoken?${qs}`, {
      method: "GET",
      providerLabel: "企业微信",
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      skipPublicUrlCheck: options.skipPublicUrlCheck,
    });
  } catch (error) {
    if (error instanceof PluginHttpError) {
      throw new PluginHttpError(redactSecret(error.message, corpSecret), error.status, error.bodySnippet);
    }
    throw new PluginHttpError(redactSecret(error instanceof Error ? error.message : String(error), corpSecret));
  }

  const obj = assertWecomEnvelope(raw, "企业微信鉴权");
  const token = str(obj.access_token);
  if (!token) {
    throw new PluginHttpError("企业微信鉴权响应缺少 access_token。");
  }
  const expiresInSec = clampInt(obj.expires_in, 7200, 60, 86_400);
  if (tokenCache.size >= MAX_TOKEN_CACHE_ENTRIES) {
    const oldest = tokenCache.keys().next().value;
    if (oldest !== undefined) tokenCache.delete(oldest);
  }
  tokenCache.set(cacheKey, { accessToken: token, expiresAtMs: nowMs + expiresInSec * 1000 });
  return token;
}

export async function sendWecomAppMessage(
  params: {
    toUser?: string;
    agentId?: number;
    msgType?: "text" | "markdown" | string;
    content: string;
  },
  options: WecomFetchOptions,
): Promise<{ msgid?: string }> {
  const content = str(params.content);
  if (!content) {
    throw new PluginHttpError("发送企业微信应用消息需要提供非空内容（content）。");
  }
  const agentId = finiteNum(params.agentId);
  if (agentId === undefined || agentId <= 0) {
    throw new PluginHttpError("发送企业微信应用消息需要配置有效的整数 agentId。");
  }
  const toUser = str(params.toUser) || "@all";
  const msgType = str(params.msgType).toLowerCase() === "markdown" ? "markdown" : "text";
  const token = await getWecomAccessToken(options);
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_WECOM_API_BASE);

  const payload =
    msgType === "markdown"
      ? { touser: toUser, msgtype: "markdown", agentid: Math.floor(agentId), markdown: { content: content.slice(0, 4_000) } }
      : { touser: toUser, msgtype: "text", agentid: Math.floor(agentId), text: { content: content.slice(0, 2_000) } };

  let raw: unknown;
  try {
    raw = await pluginRequestJson<unknown>(
      `${base}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        providerLabel: "企业微信应用消息",
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetries ?? 0,
        fetchImpl: options.fetchImpl,
        sleepImpl: options.sleepImpl,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      },
    );
  } catch (error) {
    if (error instanceof PluginHttpError) {
      throw new PluginHttpError(redactSecret(error.message, token), error.status, error.bodySnippet);
    }
    throw new PluginHttpError(redactSecret(error instanceof Error ? error.message : String(error), token));
  }
  const obj = assertWecomEnvelope(raw, "企业微信应用消息");
  return { msgid: str(obj.msgid) || undefined };
}

export async function sendWecomRobotMessage(
  params: {
    webhookUrl: string;
    msgType?: "text" | "markdown" | string;
    content: string;
  },
  options: Pick<WecomFetchOptions, "timeoutMs" | "maxRetries" | "fetchImpl" | "sleepImpl" | "skipPublicUrlCheck"> = {},
): Promise<{ ok: true }> {
  const webhookUrl = str(params.webhookUrl);
  if (!/^https?:\/\//i.test(webhookUrl)) {
    throw new PluginHttpError("尚未配置有效的企业微信群机器人 Webhook URL。");
  }
  const content = str(params.content);
  if (!content) {
    throw new PluginHttpError("发送企业微信群机器人消息需要提供非空内容（content）。");
  }
  const msgType = str(params.msgType).toLowerCase() === "markdown" ? "markdown" : "text";
  const payload =
    msgType === "markdown"
      ? { msgtype: "markdown", markdown: { content: content.slice(0, 4_000) } }
      : { msgtype: "text", text: { content: content.slice(0, 2_000) } };

  const raw = await pluginRequestJson<unknown>(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    providerLabel: "企业微信群机器人",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries ?? 0,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
  assertWecomEnvelope(raw, "企业微信群机器人");
  return { ok: true };
}

export function normalizeWecomSchedules(
  raw: unknown,
  options: { query?: string; upcomingOnly?: boolean; limit?: number; now?: Date; calId?: string } = {},
): WecomSchedule[] {
  const obj = asRecord(raw);
  const rows = Array.isArray(raw) ? raw : Array.isArray(obj?.schedule_list) ? obj.schedule_list : [];
  const query = str(options.query).toLowerCase();
  const upcomingOnly = options.upcomingOnly ?? false;
  const limit = clampInt(options.limit, 15, 1, 50);
  const nowSec = Math.floor((options.now ? options.now.getTime() : Date.now()) / 1000);

  const out: WecomSchedule[] = [];
  const seen = new Set<string>();

  for (const entry of rows) {
    const item = asRecord(entry);
    if (!item) continue;
    const scheduleId = str(item.schedule_id);
    const summary = str(item.summary);
    if (!scheduleId || !summary) continue;

    const startTimeSec = Math.floor(finiteNum(item.start_time) ?? 0);
    const endTimeSec = Math.floor(finiteNum(item.end_time) ?? startTimeSec);
    const key = `${scheduleId}:${startTimeSec}`;
    if (seen.has(key)) continue;

    if (upcomingOnly && endTimeSec > 0 && endTimeSec < nowSec) continue;

    const description = str(item.description).slice(0, 2_000);
    const location = str(item.location);
    const organizer = str(item.organizer);
    if (query) {
      const hay = `${summary}\n${description}\n${location}\n${organizer}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }

    seen.add(key);
    out.push({
      scheduleId,
      summary,
      description,
      location,
      organizer,
      startTimeSec,
      endTimeSec,
      startIso: safeIsoFromSec(startTimeSec),
      endIso: safeIsoFromSec(endTimeSec),
      calId: str(item.cal_id) || options.calId,
    });
  }

  out.sort((a, b) => a.startTimeSec - b.startTimeSec);
  return out.slice(0, limit);
}

export async function fetchWecomSchedules(
  params: { calId: string; query?: string; upcomingOnly?: boolean; limit?: number },
  options: WecomFetchOptions,
): Promise<WecomSchedule[]> {
  const calId = str(params.calId);
  if (!calId) {
    throw new PluginHttpError("查询企业微信日程需要提供日历 ID（calId）。");
  }
  const limit = clampInt(params.limit, 15, 1, 50);
  const token = await getWecomAccessToken(options);
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_WECOM_API_BASE);

  let raw: unknown;
  try {
    raw = await pluginRequestJson<unknown>(
      `${base}/cgi-bin/oa/schedule/get_by_calendar?access_token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cal_id: calId, offset: 0, limit: Math.min(100, limit * 2) }),
        providerLabel: "企业微信日程",
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetries,
        fetchImpl: options.fetchImpl,
        sleepImpl: options.sleepImpl,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      },
    );
  } catch (error) {
    if (error instanceof PluginHttpError) {
      throw new PluginHttpError(redactSecret(error.message, token), error.status, error.bodySnippet);
    }
    throw new PluginHttpError(redactSecret(error instanceof Error ? error.message : String(error), token));
  }
  const obj = assertWecomEnvelope(raw, "企业微信日程");
  return normalizeWecomSchedules(obj, {
    query: params.query,
    upcomingOnly: params.upcomingOnly,
    limit,
    now: options.now,
    calId,
  });
}

export function wecomScheduleToSourceItem(sched: WecomSchedule): SourceItem {
  const externalId = `wecom:sched:${sched.scheduleId}:${sched.startTimeSec}`;
  const timeRange = [sched.startIso, sched.endIso].filter(Boolean).join(" ~ ");
  const meta = [
    timeRange ? `时间：${timeRange}` : "",
    sched.location ? `地点：${sched.location}` : "",
    sched.organizer ? `组织者：${sched.organizer}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    externalId,
    title: `[企微日程] ${sched.summary}`.slice(0, 200),
    url: `https://work.weixin.qq.com/wework_admin/frame#schedule/${encodeURIComponent(sched.scheduleId)}`,
    abstract: [meta, sched.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: sched.startIso,
  };
}

export async function fetchWecomAppSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<WecomFetchOptions, "apiBaseUrl" | "corpId" | "corpSecret"> = {},
): Promise<SourceItem[]> {
  const calId = str(source.config.calId) || str(pluginConfig.defaultCalId);
  if (!calId) {
    throw new PluginHttpError("企业微信日程轮询缺少日历 ID（calId），请在来源或插件设置中填写。");
  }
  const schedules = await fetchWecomSchedules(
    {
      calId,
      query: str(source.config.query) || undefined,
      upcomingOnly: true,
      limit: clampInt(source.config.maxItems, 15, 1, 50),
    },
    {
      ...options,
      apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
      corpId: str(pluginConfig.corpId) || undefined,
      corpSecret: resolveCorpSecret(pluginConfig),
    },
  );
  return schedules.map(wecomScheduleToSourceItem);
}

export async function testWecomAppConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<WecomFetchOptions, "apiBaseUrl" | "corpId" | "corpSecret"> = {},
): Promise<PluginTestResult> {
  const corpId = str(context.config.corpId);
  const corpSecret = resolveCorpSecret(context.config);
  const robotWebhookUrl = str(context.config.robotWebhookUrl);

  if (corpId && corpSecret) {
    try {
      await getWecomAccessToken({
        ...options,
        apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
        corpId,
        corpSecret,
      });
      return {
        ok: true,
        message: `企业微信应用鉴权正常（corpId: ${corpId.slice(0, 6)}...）`,
        detail: { mode: "app", hasRobot: Boolean(robotWebhookUrl) },
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  if (robotWebhookUrl) {
    try {
      if (!/^https?:\/\//i.test(robotWebhookUrl)) {
        return { ok: false, message: "企业微信群机器人 Webhook URL 必须以 http:// 或 https:// 开头。" };
      }
      if (!options.skipPublicUrlCheck) {
        await assertPublicUrl(robotWebhookUrl);
      }
      return {
        ok: true,
        message: "企业微信群机器人 Webhook 地址校验通过（如需应用消息与日程，请补充 corpId 与 corpSecret）。",
        detail: { mode: "robot_only" },
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  return {
    ok: false,
    message: "请配置企业微信 corpId + corpSecret，或至少配置群机器人 Webhook URL 后重试。",
  };
}

function formatScheduleLine(s: WecomSchedule): string {
  const start = s.startIso ? s.startIso.slice(0, 16).replace("T", " ") : "未知时间";
  const loc = s.location ? ` · ${s.location}` : "";
  return `- [${start}] ${s.summary}${loc}${s.organizer ? `（组织者：${s.organizer}）` : ""}`;
}

export const wecomAppPlugin: PluginManifest = {
  id: "wecom_app",
  name: "企业微信应用",
  description: "通过企业微信自建应用 API 发送应用消息与轮询企业日历日程，同时支持企业微信群机器人通知。",
  icon: "🏢",
  category: "channel",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理自动盯紧企业微信日历会议提醒，并将重要情报与汇报直达企业微信应用或群聊。",
  setupHint: "在企业微信管理后台创建自建应用，填入 corpId、corpSecret 与 agentId；或仅填写群机器人 Webhook URL。",
  fields: [
    {
      key: "corpId",
      label: "企业 ID（corpId）",
      type: "text",
      placeholder: "例如 ww1234567890abcdef",
    },
    {
      key: "corpSecret",
      label: "应用 Secret（corpSecret）",
      type: "password",
      secret: true,
      placeholder: "支持环境变量 WECOM_CORP_SECRET",
      hint: "仅保存在本地 config.json，不返回前端。",
    },
    {
      key: "agentId",
      label: "应用 AgentId",
      type: "number",
      placeholder: "例如 1000002",
    },
    {
      key: "defaultToUser",
      label: "默认接收人（toUser）",
      type: "text",
      default: "@all",
      placeholder: "@all 或用 | 分隔的成员 ID",
    },
    {
      key: "defaultCalId",
      label: "默认日历 ID（可选）",
      type: "text",
      placeholder: "wcjgewCwAA...",
      hint: "日程轮询的日历 ID。",
    },
    {
      key: "robotWebhookUrl",
      label: "群机器人 Webhook URL（可选）",
      type: "url",
      placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
    },
    {
      key: "apiBaseUrl",
      label: "API 地址（可选）",
      type: "url",
      default: DEFAULT_WECOM_API_BASE,
      placeholder: DEFAULT_WECOM_API_BASE,
    },
  ],
  source: {
    types: ["wecom_app"],
    label: "企业微信日历日程",
    description: "定时通过企业微信日程 API 轮询指定日历的近期会议与日程。",
    observe: "poll",
    sourceFields: [
      {
        key: "calId",
        label: "日历 ID（留空使用插件默认值）",
        type: "text",
        placeholder: "企业微信日历 cal_id",
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "例如 评审、周会",
      },
      {
        key: "maxItems",
        label: "单次最多抓取条数",
        type: "number",
        default: 15,
        min: 1,
        max: 50,
      },
    ],
    fetch: ({ source, config }) => fetchWecomAppSourceItems(source, config),
  },
  tools: [
    {
      name: "wecom_send_message",
      label: "发送企业微信应用消息",
      description: "Send a text or markdown message via a WeCom self-built application.",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          content: { type: "string", description: "Message content (required)" },
          toUser: { type: "string", description: "Recipient user IDs separated by '|' (defaults to plugin defaultToUser)" },
          msgType: { type: "string", enum: ["text", "markdown"], description: "Message format (default text)" },
          agentId: { type: "number", description: "Optional AgentId override" },
        },
        required: ["content"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const res = await sendWecomAppMessage(
            {
              content: str(args.content),
              toUser: str(args.toUser) || str(context.config.defaultToUser) || "@all",
              msgType: str(args.msgType) || "text",
              agentId: finiteNum(args.agentId) ?? finiteNum(context.config.agentId),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              corpId: str(context.config.corpId) || undefined,
              corpSecret: resolveCorpSecret(context.config),
            },
          );
          return toolOk(`已发送企业微信应用消息${res.msgid ? `（msgid: ${res.msgid}）` : ""}。`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "wecom_schedules",
      label: "查企业微信日程",
      description: "Query schedules in a WeCom calendar by calId with optional keyword filter.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          calId: { type: "string", description: "Calendar ID (defaults to plugin defaultCalId)" },
          query: { type: "string", description: "Optional keyword filter" },
          upcomingOnly: { type: "boolean", description: "Only return upcoming schedules (default true)" },
          limit: { type: "number", description: "Max schedules (1-30, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const schedules = await fetchWecomSchedules(
            {
              calId: str(args.calId) || str(context.config.defaultCalId),
              query: str(args.query) || undefined,
              upcomingOnly: args.upcomingOnly === undefined ? true : Boolean(args.upcomingOnly),
              limit: clampInt(args.limit, 15, 1, 30),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              corpId: str(context.config.corpId) || undefined,
              corpSecret: resolveCorpSecret(context.config),
            },
          );
          if (!schedules.length) return toolOk("企业微信该日历下暂无符合条件的日程。");
          return toolOk(`企业微信日程（共 ${schedules.length} 条）：\n${schedules.map(formatScheduleLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "wecom_robot_send",
      label: "发送企业微信群机器人消息",
      description: "Send a text or markdown notification to a WeCom group robot webhook.",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          content: { type: "string", description: "Message content (required)" },
          msgType: { type: "string", enum: ["text", "markdown"], description: "Message format (default text)" },
          webhookUrl: { type: "string", description: "Optional override webhook URL" },
        },
        required: ["content"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const webhookUrl = str(args.webhookUrl) || str(context.config.robotWebhookUrl);
          if (!webhookUrl) {
            return toolFail("尚未配置企业微信群机器人 Webhook URL，请在插件设置中填写或通过参数传入。");
          }
          await sendWecomRobotMessage({
            webhookUrl,
            msgType: str(args.msgType) || "text",
            content: str(args.content),
          });
          return toolOk("已成功发送企业微信群机器人消息。");
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【企业微信应用插件】可用工具：wecom_schedules（查询企业日历日程）、wecom_send_message（发送自建应用消息）、wecom_robot_send（发送群机器人通知）。",
  chatHint: "查询企业微信日历日程，并通过自建应用或群机器人发送通知。",
  test: (context) => testWecomAppConnection(context),
  onConfigChanged: () => clearWecomTokenCache(),
};
