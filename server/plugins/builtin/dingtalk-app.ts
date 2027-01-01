import { accessOnly, probeAccess } from "../access-probe.js";
import crypto from "node:crypto";
import {todoSample,todoKey} from "../../bound-observation.js";
import { assertPublicUrl } from "../../net.js";
import {responseCode,responseRows} from "../response-check.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  finiteNum,
  normalizeBaseUrl,
  pluginRequestJson,
  safeHttpUrl,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_DINGTALK_API_BASE = "https://api.dingtalk.com";
const TOKEN_EXPIRY_BUFFER_MS = 60_000;

export interface DingtalkFetchOptions {
  apiBaseUrl?: string;
  appKey?: string;
  appSecret?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  now?: Date;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface DingtalkTodo {
  id: string;
  subject: string;
  description: string;
  isDone: boolean;
  priority: number;
  priorityKnown?:boolean;
  dueTimeMs?: number;
  assignees?: string[];
  modifiedTimeMs?: number;
  createdTimeMs?: number;
  url: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

const MAX_TOKEN_CACHE_ENTRIES = 64;
const tokenCache = new Map<string, CachedToken>();

export function clearDingtalkTokenCache(): void {
  tokenCache.clear();
}

function tokenCacheKey(base: string, appKey: string, appSecret: string): string {
  return crypto.createHash("sha256").update(`${base}\0${appKey}\0${appSecret}`).digest("hex");
}

function resolveAppSecret(config: Record<string, unknown>, explicit?: string): string | undefined {
  const s = str(explicit) || str(config.appSecret) || str(process.env.DINGTALK_APP_SECRET);
  return s || undefined;
}

export function parseDingtalkUnionId(raw: unknown): string | undefined {
  const value = str(raw);
  if (!value) return undefined;
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(value)) return undefined;
  return value;
}

export function normalizeDingtalkPriority(raw: unknown): 10 | 20 | 30 | 40 {
  const num = finiteNum(raw);
  if (num === undefined) return 20;
  if (num >= 40) return 40;
  if (num >= 30) return 30;
  if (num >= 20) return 20;
  return 10;
}

export function formatDingtalkPriority(priority: number): string {
  if (priority >= 40) return "紧急";
  if (priority >= 30) return "较高";
  if (priority >= 20) return "普通";
  return "较低";
}

/**
 * Pure HMAC-SHA256 signer for DingTalk custom group robot webhooks.
 * Appends `timestamp` and URL-encoded base64 `sign` query parameters.
 */
export function signDingtalkRobotUrl(webhookUrl: string, secret: string, timestampMs = Date.now()): string {
  const base = str(webhookUrl);
  if (!/^https?:\/\//i.test(base)) {
    throw new PluginHttpError("钉钉群机器人 Webhook 地址必须是 http/https URL。");
  }
  const cleanSecret = str(secret);
  if (!cleanSecret) return base;
  const ts = String(Math.floor(timestampMs));
  const stringToSign = `${ts}\n${cleanSecret}`;
  const hmac = crypto.createHmac("sha256", cleanSecret).update(stringToSign, "utf8").digest("base64");
  const encodedSign = encodeURIComponent(hmac);
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}timestamp=${ts}&sign=${encodedSign}`;
}

function parseTimestampMs(raw: unknown): number | undefined {
  const num = finiteNum(raw);
  if (num !== undefined && num > 0) {
    // Handle seconds vs milliseconds heuristically
    return num < 10_000_000_000 ? Math.floor(num * 1000) : Math.floor(num);
  }
  const text = str(raw);
  if (!text) return undefined;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Exchange `appKey` + `appSecret` for a DingTalk OAuth2 access token with in-memory caching.
 */
export async function getDingtalkAccessToken(options: DingtalkFetchOptions): Promise<string> {
  const appKey = str(options.appKey);
  const appSecret = str(options.appSecret);
  if (!appKey || !appSecret) {
    throw new PluginHttpError("尚未配置钉钉应用凭据（appKey / appSecret）：请在「插件 → 钉钉开放平台」中填写。");
  }
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_DINGTALK_API_BASE);
  const cacheKey = tokenCacheKey(base, appKey, appSecret);
  const nowMs = options.now ? options.now.getTime() : Date.now();
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs + TOKEN_EXPIRY_BUFFER_MS) {
    return cached.accessToken;
  }

  const raw = await pluginRequestJson<unknown>(`${base}/v1.0/oauth2/accessToken`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ appKey, appSecret }),
    providerLabel: "钉钉开放平台",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  const obj = asRecord(raw);
  const token = str(obj?.accessToken);
  if (!token) {
    const errMsg = str(obj?.message) || str(obj?.errmsg) || "返回体缺少 accessToken";
    throw new PluginHttpError(`钉钉获取 accessToken 失败：${errMsg}`);
  }
  const expireInSec = clampInt(obj?.expireIn, 7200, 60, 86_400);
  if (tokenCache.size >= MAX_TOKEN_CACHE_ENTRIES) {
    const oldest = tokenCache.keys().next().value;
    if (oldest !== undefined) tokenCache.delete(oldest);
  }
  tokenCache.set(cacheKey, { accessToken: token, expiresAtMs: nowMs + expireInSec * 1000 });
  return token;
}

export function normalizeDingtalkTodos(
  raw: unknown,
  options: { onlyUndone?: boolean; minPriority?: number; query?: string; limit?: number } = {},
): DingtalkTodo[] {
  const obj = asRecord(raw);
  const rows = Array.isArray(raw)
    ? raw
    : Array.isArray(obj?.todoCards)
      ? obj.todoCards
      : Array.isArray(obj?.data)
        ? obj.data
        : Array.isArray(obj?.items)
          ? obj.items
          : [];

  const onlyUndone = options.onlyUndone ?? true;
  const minPriority = finiteNum(options.minPriority) ?? 0;
  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 15, 1, 50);

  const out: DingtalkTodo[] = [];
  const seen = new Set<string>();

  for (const entry of rows) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = str(item.taskId) || str(item.id);
    const subject = str(item.subject);
    if (!id || !subject || seen.has(id)) continue;

    const isDone = Boolean(item.isDone);
    if (onlyUndone && isDone) continue;

    const priority = normalizeDingtalkPriority(item.priority);
    if (priority < minPriority) continue;

    const description = str(item.description).slice(0, 2_000);
    if (query) {
      const hay = `${subject}\n${description}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }

    const detailUrlObj = asRecord(item.detailUrl);
    const url = safeHttpUrl(
      str(detailUrlObj?.pcUrl) || str(detailUrlObj?.appUrl) || str(item.url),
      `https://todo.dingtalk.com/task/${encodeURIComponent(id)}`,
    );

    seen.add(id);
    out.push({
      id,
      subject,
      description,
      isDone,
      priority,
      ...(finiteNum(item.priority)===undefined?{priorityKnown:false}:{}),
      dueTimeMs: parseTimestampMs(item.dueTime),
      assignees: Array.isArray(item.executorIds)?item.executorIds.map(x=>str(x)).filter(Boolean):undefined,
      modifiedTimeMs: parseTimestampMs(item.modifiedTime),
      createdTimeMs: parseTimestampMs(item.createdTime),
      url,
    });
  }

  out.sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority;
    const aDue = a.dueTimeMs ?? Number.POSITIVE_INFINITY;
    const bDue = b.dueTimeMs ?? Number.POSITIVE_INFINITY;
    if (aDue !== bDue) return aDue - bDue;
    return (b.modifiedTimeMs ?? 0) - (a.modifiedTimeMs ?? 0);
  });

  return out.slice(0, limit);
}

export async function fetchDingtalkTodos(
  params: {
    withAssignees?:boolean;
    onCoverage?:(complete:boolean)=>void;
    unionId?: string;
    onlyUndone?: boolean;
    minPriority?: number;
    query?: string;
    limit?: number;
  },
  options: DingtalkFetchOptions,
): Promise<DingtalkTodo[]> {
  const unionId = parseDingtalkUnionId(params.unionId);
  if (!unionId) {
    throw new PluginHttpError("查询钉钉待办需要提供合法的 unionId（可在插件设置或参数中指定）。");
  }
  const token = await getDingtalkAccessToken(options);
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_DINGTALK_API_BASE);
  const body: Record<string, unknown> = {};
  if (params.onlyUndone !== undefined) {
    body.isDone = !params.onlyUndone;
  }

  const raw = await pluginRequestJson<unknown>(
    `${base}/v1.0/todo/users/${encodeURIComponent(unionId)}/org/tasks/query`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-acs-dingtalk-access-token": token,
      },
      body: JSON.stringify(body),
      providerLabel: "钉钉待办",
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      skipPublicUrlCheck: options.skipPublicUrlCheck,
    },
  );

  const obj = asRecord(raw);
  if (obj && str(obj.code) && !Array.isArray(obj.todoCards) && !Array.isArray(obj.data)) {
    throw new PluginHttpError(`钉钉待办查询失败（${str(obj.code)}）：${str(obj.message) || "未知错误"}`);
  }

  responseRows(raw,"钉钉待办",["todoCards","data","items"],r=>(str(r.taskId)||str(r.id))&&str(r.subject));
  const rows=normalizeDingtalkTodos(raw, {
    onlyUndone: params.onlyUndone ?? true,
    minPriority: params.minPriority,
    query: params.query,
    limit: params.limit,
  });
  if(params.onCoverage){
    const cards=Array.isArray(obj?.todoCards)?obj.todoCards:undefined;
    params.onCoverage(!!cards&&obj?.totalCount===cards.length&&cards.length<=(params.limit??15)&&
      cards.every(c=>asRecord(c)?.isDone===false)&&!obj?.hasMore&&!obj?.nextToken);
  }
  // The org listing omits executors. Resolve only current, filtered IDs
  // when the request actually needs assignment. Creator is not an assignee.
  if(params.withAssignees)for(const row of rows){
    if(row.assignees?.length||!/^[-A-Za-z0-9_]{1,160}$/.test(row.id))continue;
    const data=await pluginRequestJson<unknown>(
      `${base}/v1.0/todo/users/${encodeURIComponent(unionId)}/tasks/${encodeURIComponent(row.id)}`,
      {method:"GET",headers:{"x-acs-dingtalk-access-token":token},providerLabel:"钉钉待办详情",
       timeoutMs:options.timeoutMs,maxRetries:options.maxRetries,fetchImpl:options.fetchImpl,
       sleepImpl:options.sleepImpl,skipPublicUrlCheck:options.skipPublicUrlCheck});
    const detail=asRecord(data);
    if(!detail||str(detail.id)!==row.id||str(detail.subject)!==row.subject||
       (typeof detail.done==="boolean"&&detail.done!==row.isDone))throw new PluginHttpError("待办列表与详情不一致，请重新读取。");
    if(Array.isArray(detail.executorIds))row.assignees=detail.executorIds.map(str).filter(Boolean);
  }
  return rows;
}

export async function createDingtalkTodo(
  params: {
    unionId?: string;
    subject: string;
    description?: string;
    dueTime?: string | number;
    priority?: number;
  },
  options: DingtalkFetchOptions,
): Promise<DingtalkTodo> {
  const unionId = parseDingtalkUnionId(params.unionId);
  if (!unionId) {
    throw new PluginHttpError("创建钉钉待办需要提供合法的 unionId。");
  }
  const subject = str(params.subject);
  if (!subject) {
    throw new PluginHttpError("创建钉钉待办需要提供非空标题（subject）。");
  }

  const body: Record<string, unknown> = {
    subject: subject.slice(0, 200),
    priority: normalizeDingtalkPriority(params.priority),
  };
  const description = str(params.description);
  if (description) body.description = description.slice(0, 2_000);
  if (params.dueTime !== undefined && params.dueTime !== "") {
    const dueMs = parseTimestampMs(params.dueTime);
    if (!dueMs) {
      throw new PluginHttpError("无效的截止时间（dueTime）：请提供 ISO 时间字符串或毫秒时间戳。");
    }
    body.dueTime = dueMs;
  }

  const token = await getDingtalkAccessToken(options);
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_DINGTALK_API_BASE);
  const raw = await pluginRequestJson<unknown>(
    `${base}/v1.0/todo/users/${encodeURIComponent(unionId)}/tasks`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-acs-dingtalk-access-token": token,
      },
      body: JSON.stringify(body),
      providerLabel: "钉钉待办",
      timeoutMs: options.timeoutMs,
      maxRetries: 0,
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      skipPublicUrlCheck: options.skipPublicUrlCheck,
    },
  );

  const obj = asRecord(raw);
  const id = str(obj?.id) || str(obj?.taskId);
  if (!id) {
    const errMsg = str(obj?.message) || str(obj?.errmsg) || "响应缺少待办 ID";
    throw new PluginHttpError(`创建钉钉待办失败：${errMsg}`);
  }
  return {
    id,
    subject: str(obj?.subject) || subject,
    description: str(obj?.description) || description,
    isDone: Boolean(obj?.isDone),
    priority: normalizeDingtalkPriority(obj?.priority ?? body.priority),
    dueTimeMs: parseTimestampMs(obj?.dueTime ?? body.dueTime),
    modifiedTimeMs: parseTimestampMs(obj?.modifiedTime),
    createdTimeMs: parseTimestampMs(obj?.createdTime),
    url: `https://todo.dingtalk.com/task/${encodeURIComponent(id)}`,
  };
}

export async function sendDingtalkRobotMessage(
  params: {
    webhookUrl: string;
    secret?: string;
    msgType?: "text" | "markdown" | string;
    title?: string;
    text: string;
    atAll?: boolean;
  },
  options: Pick<DingtalkFetchOptions, "timeoutMs" | "maxRetries" | "fetchImpl" | "sleepImpl" | "now" | "skipPublicUrlCheck"> = {},
): Promise<{ ok: true }> {
  const rawUrl = str(params.webhookUrl);
  if (!/^https?:\/\//i.test(rawUrl)) {
    throw new PluginHttpError("尚未配置有效的钉钉群机器人 Webhook URL。");
  }
  const text = str(params.text);
  if (!text) {
    throw new PluginHttpError("发送钉钉消息需要提供非空内容（text）。");
  }
  const msgType = str(params.msgType).toLowerCase() === "markdown" ? "markdown" : "text";
  const nowMs = options.now ? options.now.getTime() : Date.now();
  const signedUrl = params.secret ? signDingtalkRobotUrl(rawUrl, params.secret, nowMs) : rawUrl;

  const payload =
    msgType === "markdown"
      ? {
          msgtype: "markdown",
          markdown: {
            title: (str(params.title) || text.slice(0, 40)).slice(0, 80),
            text: text.slice(0, 10_000),
          },
          at: { isAtAll: Boolean(params.atAll) },
        }
      : {
          msgtype: "text",
          text: { content: text.slice(0, 10_000) },
          at: { isAtAll: Boolean(params.atAll) },
        };

  const raw = await pluginRequestJson<unknown>(signedUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    providerLabel: "钉钉群机器人",
    timeoutMs: options.timeoutMs,
    maxRetries: 0,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  const obj = asRecord(raw);
  const errcode = responseCode(obj?.errcode,"钉钉群机器人");
  if (errcode !== 0) {
    throw new PluginHttpError(`钉钉群机器人发送失败（errcode=${errcode}）：${str(obj?.errmsg) || "未知错误"}`);
  }
  return { ok: true };
}

export function dingtalkTodoToSourceItem(todo: DingtalkTodo): SourceItem {
  const modStamp = todo.modifiedTimeMs ?? todo.createdTimeMs ?? 0;
  const externalId = `dingtalk:todo:${todo.id}:${modStamp}`;
  const duePart = todo.dueTimeMs ? `截止：${new Date(todo.dueTimeMs).toISOString()}` : "无截止时间";
  const meta = [`优先级：${formatDingtalkPriority(todo.priority)}`, duePart, todo.isDone ? "已完成" : "未完成"].join(" · ");
  return {
    externalId,
    title: `[钉钉待办 · ${formatDingtalkPriority(todo.priority)}] ${todo.subject}`.slice(0, 200),
    url: todo.url,
    abstract: [meta, todo.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: todo.modifiedTimeMs ? new Date(todo.modifiedTimeMs).toISOString() : undefined,
  };
}

export async function fetchDingtalkAppSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<DingtalkFetchOptions, "apiBaseUrl" | "appKey" | "appSecret"> = {},
): Promise<SourceItem[]> {
  const unionId = parseDingtalkUnionId(source.config.unionId) ?? parseDingtalkUnionId(pluginConfig.unionId);
  if (!unionId) {
    throw new PluginHttpError("钉钉待办轮询缺少有效的 unionId，请在来源或插件设置中填写。");
  }
  const onlyUndone = source.config.onlyUndone === undefined ? true : Boolean(source.config.onlyUndone);
  const todos = await fetchDingtalkTodos(
    {
      unionId,
      onlyUndone,
      query: str(source.config.query) || undefined,
      limit: clampInt(source.config.maxItems, 15, 1, 50),
    },
    {
      ...options,
      apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
      appKey: str(pluginConfig.appKey) || undefined,
      appSecret: resolveAppSecret(pluginConfig),
    },
  );
  return todos.map(dingtalkTodoToSourceItem);
}

export async function testDingtalkAppConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<DingtalkFetchOptions, "apiBaseUrl" | "appKey" | "appSecret"> = {},
): Promise<PluginTestResult> {
  const appKey = str(context.config.appKey);
  const appSecret = resolveAppSecret(context.config);
  const robotWebhookUrl = str(context.config.robotWebhookUrl);

  if (appKey && appSecret) {
    try {
      await getDingtalkAccessToken({
        ...options,
        apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
        appKey,
        appSecret,
      });
      return {
        ok: true,
        message: `钉钉开放平台 OAuth2 鉴权成功（appKey: ${appKey.slice(0, 6)}...）`,
        detail: { mode: "oauth2", hasRobot: Boolean(robotWebhookUrl) },
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  if (robotWebhookUrl) {
    try {
      if (!/^https?:\/\//i.test(robotWebhookUrl)) {
        return { ok: false, message: "钉钉群机器人 Webhook URL 必须以 http:// 或 https:// 开头。" };
      }
      if (!options.skipPublicUrlCheck) {
        await assertPublicUrl(robotWebhookUrl);
      }
      return {
        ok: true,
        message: "钉钉群机器人 Webhook 地址校验通过（如需待办查询，请补充 appKey 与 appSecret）。",
        detail: { mode: "robot_only" },
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  return {
    ok: false,
    message: "请配置钉钉开放平台 appKey + appSecret，或至少配置群机器人 Webhook URL 后重试。",
  };
}

function formatTodoLine(todo: DingtalkTodo): string {
  const due = todo.dueTimeMs ? ` · 截止 ${new Date(todo.dueTimeMs).toISOString()}` : "";
  return `- [${todo.isDone ? "已完成" : "未完成"} · ${todo.priorityKnown===false?"优先级未返回":formatDingtalkPriority(todo.priority)}] ${todo.subject}${due} · ID ${todo.id} · 执行人 ${todo.assignees?.join("、")||"未提供"}\n  ${todo.url}`;
}

export const dingtalkAppPlugin: PluginManifest = {
  id: "dingtalk_app",
  name: "钉钉开放平台",
  description: "接入钉钉开放平台 OAuth2 待办任务轮询与创建，以及带 HMAC 加签校验的钉钉群机器人消息推送。",
  icon: "🔔",
  category: "channel",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理自动同步钉钉待办并在对话中新建任务，同时把关键汇报加签推送到钉钉群。",
  setupHint: "在钉钉开放平台获取应用 appKey / appSecret（以及查询待办所需的 unionId），或配置群机器人 Webhook 与加签密钥。",
  fields: [
    {
      key: "appKey",
      label: "应用 AppKey（Client ID）",
      type: "text",
      placeholder: "钉钉开放平台应用的 AppKey / ClientId",
    },
    {
      key: "appSecret",
      label: "应用 AppSecret（Client Secret）",
      type: "password",
      secret: true,
      placeholder: "支持环境变量 DINGTALK_APP_SECRET",
      hint: "仅保存在本地 config.json，不返回前端。",
    },
    {
      key: "unionId",
      label: "用户 unionId（可选）",
      type: "text",
      placeholder: "用于查询/创建钉钉个人待办",
      hint: "查询待办所需用户 unionId。",
    },
    {
      key: "robotWebhookUrl",
      label: "群机器人 Webhook URL（可选）",
      type: "url",
      placeholder: "https://oapi.dingtalk.com/robot/send?access_token=...",
    },
    {
      key: "robotSecret",
      label: "群机器人加签密钥（可选）",
      type: "password",
      secret: true,
      placeholder: "SEC...",
      hint: "开启「加签」安全设置时填写，发送时自动计算 HMAC-SHA256 签名。",
    },
    {
      key: "apiBaseUrl",
      label: "API 地址（可选）",
      type: "url",
      default: DEFAULT_DINGTALK_API_BASE,
      placeholder: DEFAULT_DINGTALK_API_BASE,
    },
  ],
  source: {
    types: ["dingtalk_app"],
    label: "钉钉待办任务",
    description: "定时通过钉钉开放平台 API 轮询指定用户的未完成待办任务。",
    observe: "poll",
    sourceFields: [
      {
        key: "unionId",
        label: "用户 unionId（留空使用插件默认值）",
        type: "text",
        placeholder: "用户 unionId",
      },
      {
        key: "onlyUndone",
        label: "仅抓取未完成待办",
        type: "boolean",
        default: true,
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "例如 审批、发版",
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
    fetch: ({ source, config }) => fetchDingtalkAppSourceItems(source, config),
  },
  tools: [
    {
      name: "dingtalk_send",
      label: "发送钉钉群机器人消息",
      description: "Send a text or markdown message to a DingTalk group robot webhook (with optional HMAC-SHA256 signing).",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Message content (required)" },
          msgType: { type: "string", enum: ["text", "markdown"], description: "Message type (default text)" },
          title: { type: "string", description: "Markdown title (used when msgType is markdown)" },
          atAll: { type: "boolean", description: "Whether to @all in the group" },
          webhookUrl: { type: "string", description: "Optional override webhook URL" },
        },
        required: ["text"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const webhookUrl = str(args.webhookUrl) || str(context.config.robotWebhookUrl);
          if (!webhookUrl) {
            return toolFail("尚未配置钉钉群机器人 Webhook URL，请在插件设置中填写或通过参数传入。");
          }
          await sendDingtalkRobotMessage({
            webhookUrl,
            secret: str(context.config.robotSecret) || undefined,
            msgType: str(args.msgType) || "text",
            title: str(args.title) || undefined,
            text: str(args.text),
            atAll: Boolean(args.atAll),
          });
          return toolOk("已成功发送钉钉群机器人消息。");
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "dingtalk_todos",
      label: "查钉钉待办",
      description: "Query DingTalk todo tasks for the configured user unionId.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          accessOnly,
          unionId: { type: "string", description: "Optional user unionId override" },
          onlyUndone: { type: "boolean", description: "Only return undone tasks (default true)" },
          query: { type: "string", description: "Optional substring keyword filter" },
          limit: { type: "number", description: "Max tasks (1-30, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const unionId = str(args.unionId) || str(context.config.unionId) || undefined;
          const probe = probeAccess(args.accessOnly, "钉钉待办", [
            ...(!parseDingtalkUnionId(unionId) ? ["unionId"] : []),
            ...(!str(context.config.appKey) ? ["appKey"] : []),
            ...(!resolveAppSecret(context.config) ? ["appSecret"] : []),
          ]);
          if (probe) return probe;
          let covered=false;
          const todos = await fetchDingtalkTodos(
            {
              unionId,
              withAssignees:context.needTodoOwners,
              onCoverage:value=>{covered=value},
              onlyUndone: args.onlyUndone === undefined ? true : Boolean(args.onlyUndone),
              query: str(args.query) || undefined,
              limit: clampInt(args.limit, 15, 1, 30),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              appKey: str(context.config.appKey) || undefined,
              appSecret: resolveAppSecret(context.config),
            },
          );
          if(context.onObservation&&args.onlyUndone!==false&&!str(args.unionId)&&str(args.query)){
            const sample=todoSample(str(context.config.unionId),str(args.query),todos,covered);
            if(sample)context.onObservation(sample);
          }
          context.onStructuredRead?.({kind:"todos",rows:todos,query:str(args.query),undone:args.onlyUndone!==false});
          if (!todos.length) return toolOk("钉钉当前没有符合条件的待办任务。查询限企业待办；空列表不代表个人没有待办。");
          const aliases=new Map<string,string>();
          const visible=todos.map(t=>({...t,assignees:t.assignees?.map(id=>{
            if(!aliases.has(id))aliases.set(id,"执行人"+(aliases.size+1));
            return aliases.get(id)!;
          })}));
          return toolOk(`钉钉企业待办（${args.onlyUndone===false?"已完成筛选 isDone=true":"仅未完成 isDone=false"}，本次返回 ${todos.length} 条，按 ID 去重，执行人编号仅限本次查询）：\n${visible.map(todo=>formatTodoLine(todo)+(context.onObservation&&!str(args.unionId)?" · 本地编号 "+todoKey(str(context.config.unionId),todo.id):"")).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "dingtalk_create_todo",
      label: "新建钉钉待办",
      description: "Create a new DingTalk todo task for the configured user unionId.",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          subject: { type: "string", description: "Todo title (required)" },
          description: { type: "string", description: "Optional task notes" },
          dueTime: { type: "string", description: "Optional ISO datetime or epoch ms" },
          priority: { type: "number", description: "Priority: 10 (low), 20 (normal), 30 (high), 40 (urgent)" },
          unionId: { type: "string", description: "Optional user unionId override" },
        },
        required: ["subject"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const created = await createDingtalkTodo(
            {
              unionId: str(args.unionId) || str(context.config.unionId) || undefined,
              subject: str(args.subject),
              description: str(args.description) || undefined,
              dueTime: args.dueTime !== undefined ? (typeof args.dueTime === "number" ? args.dueTime : str(args.dueTime)) : undefined,
              priority: finiteNum(args.priority),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              appKey: str(context.config.appKey) || undefined,
              appSecret: resolveAppSecret(context.config),
            },
          );
          return toolOk(`已创建钉钉待办「${created.subject}」（ID: ${created.id}，优先级：${formatDingtalkPriority(created.priority)}）`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【钉钉开放平台插件】可用工具：dingtalk_todos（查询待办）、dingtalk_create_todo（新建待办）、dingtalk_send（向钉钉群机器人发送通知）。发送群消息前保持排版简洁明了。",
  chatHint: "查询或创建钉钉待办任务，并向钉钉群机器人推送通知。",
  test: (context) => testDingtalkAppConnection(context),
  onConfigChanged: () => clearDingtalkTokenCache(),
};
