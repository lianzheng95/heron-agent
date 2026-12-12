/**
 * 脉脉职位/人脉订阅.
 *
 * Maimai has no public developer API for job search; browser automation requires
 * a logged-in session. Heron keeps this plugin honest: official search links by
 * default, plus an optional BYO JSON endpoint for users who have one.
 */
import type { Source } from "../../types.js";
import type { PluginManifest } from "../types.js";
import {
  buildSourceItem,
  isWithinClockWindow,
  maimaiSearchUrl,
  parseClock,
  pluginRequestText,
  shanghaiDay,
  str,
  toolFail,
  toolOk,
  type JobPosting,
} from "./life/kit.js";

async function readMaimaiFeed(
  url: string,
  token: string,
  keyword: string,
  fetchImpl?: typeof fetch,
): Promise<JobPosting[]> {
  const { text } = await pluginRequestText(url, {
    providerLabel: "脉脉自建接口",
    headers: {
      accept: "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    fetchImpl,
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("脉脉自建接口返回了无法解析的 JSON。");
  }
  const root = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const rows = Array.isArray(root.jobs) ? root.jobs : Array.isArray(root.items) ? root.items : Array.isArray(parsed) ? parsed : [];
  const jobs: JobPosting[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const title = str(item.title ?? item.jobName);
    if (!title) continue;
    jobs.push({
      id: str(item.id) || `${title}:${str(item.company)}`,
      title,
      company: str(item.company ?? item.companyName) || "未知公司",
      location: str(item.location ?? item.city) || "未知地点",
      salary: str(item.salary) || undefined,
      url: /^https:\/\//.test(str(item.url)) ? str(item.url) : maimaiSearchUrl(keyword),
      source: "maimai",
      tags: [],
      publishedAt: str(item.publishedAt ?? item.createdAt) || undefined,
    });
  }
  return jobs;
}

async function fetchMaimaiSource(source: Source, config: Record<string, unknown>): Promise<ReturnType<typeof buildSourceItem>[]> {
  const keyword = str(source.config.keyword);
  if (!keyword) throw new Error("脉脉订阅缺少关键词。");
  const apiUrl = str(config.apiUrl);
  const mode = str(source.config.mode) || "handoff";

  if (mode === "api") {
    if (!apiUrl) throw new Error("脉脉 API 模式需要先在插件设置里填写 apiUrl。");
    const jobs = await readMaimaiFeed(apiUrl, str(config.apiToken), keyword);
    return jobs.slice(0, 10).map((job) =>
      buildSourceItem({
        externalId: `maimai:${job.id}`,
        title: `[脉脉职位] ${job.title} · ${job.company} · ${job.location}${job.salary ? ` · ${job.salary}` : ""}`,
        url: job.url,
        abstract: `来自你配置的脉脉接口；沟通/投递请在官方渠道完成。`,
        publishedAt: job.publishedAt ?? new Date().toISOString(),
      }),
    );
  }

  const remindAt = parseClock(source.config.remindTime, "10:30");
  if (!isWithinClockWindow(new Date(), remindAt.text, 45)) return [];
  return [
    buildSourceItem({
      externalId: `maimai-handoff:${shanghaiDay()}:${keyword}`,
      title: `[脉脉搜索] ${keyword}`,
      url: maimaiSearchUrl(keyword),
      abstract:
        `今天可以看看脉脉上的「${keyword}」机会或人脉。\n搜索：${maimaiSearchUrl(keyword)}\n\n` +
        "说明：脉脉没有开放的个人职位 API，Heron 只提供官方搜索入口；如你有自建接口，可在插件设置里填 apiUrl 切换 API 模式。不会自动打招呼或投递。",
      publishedAt: new Date().toISOString(),
    }),
  ];
}

export const maimaiPlugin: PluginManifest = {
  id: "maimai",
  name: "脉脉职位与人脉订阅",
  description:
    "按关键词订阅脉脉搜索提醒；默认给官方搜索入口，可选接自建 JSON 接口读取职位。不自动打招呼、不伪造职位。",
  icon: "🤝",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "把脉脉上的目标职位/人脉变成每日搜索提醒，避免漏掉内推和行业机会。",
  setupHint: "接力模式免配置；API 模式需要你自己的脉脉数据接口 apiUrl（可选 Bearer token）。",
  fields: [
    { key: "apiUrl", label: "自建脉脉接口（可选）", type: "url", placeholder: "https://your-proxy.example.com/maimai/jobs" },
    { key: "apiToken", label: "接口 Token（可选）", type: "password", secret: true },
    { key: "sessionCookie", label: "脉脉浏览器 Cookie（仅记录，不直接使用）", type: "password", secret: true },
  ],
  source: {
    types: ["maimai"],
    label: "脉脉搜索订阅",
    description: "按关键词每日提醒脉脉搜索；API 模式需要自建接口。",
    observe: "poll",
    sourceFields: [
      { key: "keyword", label: "关键词（职位/公司/技能）", type: "text", required: true, placeholder: "大模型 产品" },
      { key: "city", label: "城市（提示用）", type: "text", default: "北京" },
      {
        key: "mode",
        label: "模式",
        type: "select",
        default: "handoff",
        options: [
          { value: "handoff", label: "搜索接力（免配置）" },
          { value: "api", label: "自建接口（需 apiUrl）" },
        ],
      },
      { key: "remindTime", label: "提醒时间（HH:MM）", type: "text", default: "10:30", placeholder: "10:30" },
    ],
    fetch: ({ source, config }) => fetchMaimaiSource(source, config),
  },
  tools: [
    {
      name: "maimai_search",
      label: "搜索脉脉",
      description:
        "Return Maimai search links, or query the user's BYO Maimai endpoint when configured. Never sends messages.",
      risk: "read",
      parameters: {
        type: "object",
        properties: { keyword: { type: "string" } },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const keyword = str(args.keyword);
        if (!keyword) return toolFail("需要提供关键词。");
        const apiUrl = str(context.config.apiUrl);
        if (!apiUrl) {
          return toolOk(
            `脉脉搜索「${keyword}」：${maimaiSearchUrl(keyword)}\n\n未配置自建接口，当前为接力模式：只提供官方搜索入口。`,
          );
        }
        try {
          const jobs = await readMaimaiFeed(apiUrl, str(context.config.apiToken), keyword);
          if (jobs.length === 0) return toolOk("自建脉脉接口没有返回匹配职位。");
          return toolOk(
            jobs
              .slice(0, 15)
              .map((job) => `- ${job.title} · ${job.company} · ${job.location}${job.salary ? ` · ${job.salary}` : ""}\n  ${job.url}`)
              .join("\n"),
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "maimai_outreach_handoff",
      label: "生成脉脉沟通接力",
      description: "Return a short outreach checklist and the official Maimai search link. The user sends the message.",
      risk: "external",
      parameters: {
        type: "object",
        properties: { keyword: { type: "string" } },
        additionalProperties: false,
      },
      execute: (_context, args) => {
        const keyword = str(args.keyword) || "目标职位";
        return toolOk(
          `脉脉沟通接力（请本人发送）：\n- 搜索：${maimaiSearchUrl(keyword)}\n\n建议：先说明来意与匹配点，附上简历/作品链接，不要群发。Heron 不会自动发消息。`,
        );
      },
    },
  ],
  workerInstructions:
    "【脉脉插件】\n" +
    "- 只提供搜索链接或用户自建接口返回的数据；不要编造人脉、职位、薪资。\n" +
    "- 不自动发送消息、不自动加好友；所有沟通由用户本人完成。",
  chatHint: "可订阅脉脉搜索提醒、生成沟通接力清单；不自动发消息。",
  test: async (context) => {
    const apiUrl = str(context.config.apiUrl);
    if (!apiUrl) return { ok: true, message: "脉脉搜索接力模式已就绪（未配置自建接口）。" };
    try {
      const jobs = await readMaimaiFeed(apiUrl, str(context.config.apiToken), "产品");
      return { ok: true, message: `自建脉脉接口可用，返回 ${jobs.length} 条。` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
