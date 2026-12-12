/**
 * BOSS直聘职位订阅.
 *
 * There is no open consumer API. The `/wapi/` endpoint used by the website is
 * an internal browser API that requires a logged-in session cookie, may be
 * protected by anti-bot checks, and can change without notice. Heron makes the
 * cookie adapter explicitly opt-in; otherwise it falls back to a daily
 * "search handoff" with official links and never fabricates jobs or salaries.
 */
import type { Source } from "../../types.js";
import type { PluginManifest } from "../types.js";
import {
  bossSearchUrl,
  buildSourceItem,
  clampInt,
  isWithinClockWindow,
  jobSearchLinks,
  parseClock,
  searchBossJobs,
  shanghaiDay,
  str,
  toolFail,
  toolOk,
  type JobPosting,
} from "./life/kit.js";

function salaryFloorK(raw: string): number | undefined {
  const match = /(\d+(?:\.\d+)?)/.exec(raw);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

function jobItems(jobs: JobPosting[], source: Source, minimumK: number | undefined): ReturnType<typeof buildSourceItem>[] {
  return jobs
    .filter((job) => {
      if (minimumK === undefined || !job.salary) return true;
      const floor = salaryFloorK(job.salary);
      return floor === undefined || floor >= minimumK;
    })
    .slice(0, 10)
    .map((job) =>
      buildSourceItem({
        externalId: `boss:${job.id}`,
        title: `[BOSS职位] ${job.title} · ${job.company} · ${job.location}${job.salary ? ` · ${job.salary}` : ""}`,
        url: job.url,
        abstract: [
          `公司：${job.company}`,
          `地点：${job.location}`,
          job.salary ? `薪资：${job.salary}` : "",
          job.tags.length ? `标签：${job.tags.join(" / ")}` : "",
          "",
          "来自 BOSS直聘浏览器会话适配器；投递/沟通请在官方 App 内完成。",
        ]
          .filter(Boolean)
          .join("\n"),
        publishedAt: job.publishedAt ?? new Date().toISOString(),
      }),
    );
}

async function fetchBossSource(source: Source, config: Record<string, unknown>): Promise<ReturnType<typeof buildSourceItem>[]> {
  const keyword = str(source.config.keyword);
  if (!keyword) throw new Error("BOSS 订阅缺少关键词。");
  const city = str(source.config.city) || "北京";
  const mode = str(source.config.mode) || "handoff";
  const cookie = str(config.sessionCookie);
  const minimumK = source.config.salaryMin ? Number(source.config.salaryMin) : undefined;

  if (mode === "api") {
    if (!cookie) throw new Error("BOSS API 模式需要先在插件设置里粘贴浏览器 Cookie。");
    const jobs = await searchBossJobs({
      keyword,
      city,
      cookie,
      apiBase: str(config.apiBase) || undefined,
      pageSize: clampInt(source.config.pageSize, 20, 1, 50),
    });
    return jobItems(jobs, source, Number.isFinite(minimumK) ? minimumK : undefined);
  }

  const remindAt = parseClock(source.config.remindTime, "10:00");
  if (!isWithinClockWindow(new Date(), remindAt.text, 45)) return [];
  return [
    buildSourceItem({
      externalId: `boss-handoff:${shanghaiDay()}:${keyword}:${city}`,
      title: `[BOSS搜职位] ${keyword} · ${city}`,
      url: bossSearchUrl(keyword, city),
      abstract:
        `今天可以刷一下「${keyword}」的新职位。\n${jobSearchLinks(keyword, city)}\n\n` +
        "说明：BOSS直聘没有面向个人的开放职位 API。接力模式只给官方搜索入口；若你已登录网页版，可在插件设置里填入 Cookie 切换 API 模式（可能受风控影响）。Heron 不会自动投递。",
      publishedAt: new Date().toISOString(),
    }),
  ];
}

export const bossPlugin: PluginManifest = {
  id: "boss",
  name: "BOSS直聘职位订阅",
  description:
    "按关键词/城市订阅 BOSS直聘职位；默认每日搜索接力，配置浏览器 Cookie 后可尝试读取职位列表。不自动投递、不伪造职位与薪资。",
  icon: "💼",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "把「今天该刷职位了」变成一条带搜索入口的提醒；配置会话后可按关键词汇总职位。",
  setupHint: "接力模式免配置；API 模式需要登录 zhipin.com 后粘贴 Cookie（内部接口，可能失效）。",
  fields: [
    { key: "sessionCookie", label: "BOSS直聘浏览器 Cookie（可选）", type: "password", secret: true },
    { key: "apiBase", label: "站点地址（可选）", type: "url", placeholder: "https://www.zhipin.com" },
  ],
  source: {
    types: ["boss"],
    label: "BOSS职位订阅",
    description: "按关键词和城市轮询职位；API 模式需要会话 Cookie，否则每日提醒搜索。",
    observe: "poll",
    sourceFields: [
      { key: "keyword", label: "职位关键词", type: "text", required: true, placeholder: "AI 产品经理" },
      { key: "city", label: "城市", type: "text", default: "北京", placeholder: "北京" },
      {
        key: "mode",
        label: "模式",
        type: "select",
        default: "handoff",
        options: [
          { value: "handoff", label: "搜索接力（免配置）" },
          { value: "api", label: "会话 API（需 Cookie）" },
        ],
      },
      { key: "salaryMin", label: "最低月薪（K，可选）", type: "number", min: 0, max: 500 },
      { key: "pageSize", label: "每次读取职位数", type: "number", default: 20, min: 1, max: 50 },
      { key: "remindTime", label: "接力提醒时间（HH:MM）", type: "text", default: "10:00", placeholder: "10:00" },
    ],
    fetch: ({ source, config }) => fetchBossSource(source, config),
  },
  tools: [
    {
      name: "boss_search",
      label: "搜索 BOSS 职位",
      description:
        "Search BOSS直聘 jobs when a session cookie is configured; otherwise return official search links. Never auto-applies.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string" },
          city: { type: "string", description: "City name, default 北京" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const keyword = str(args.keyword);
        const city = str(args.city) || "北京";
        if (!keyword) return toolFail("需要提供职位关键词。");
        const cookie = str(context.config.sessionCookie);
        if (!cookie) {
          return toolOk(
            `BOSS直聘搜索「${keyword}」· ${city}：${bossSearchUrl(keyword, city)}\n\n未配置浏览器 Cookie，当前为接力模式：只提供官方搜索链接，不返回职位数据。`,
          );
        }
        try {
          const jobs = await searchBossJobs({
            keyword,
            city,
            cookie,
            apiBase: str(context.config.apiBase) || undefined,
          });
          if (jobs.length === 0) return toolOk(`没有读取到「${keyword}」的职位（可能登录态失效或暂无结果）。`);
          return toolOk(
            jobs
              .slice(0, 15)
              .map(
                (job) =>
                  `- ${job.title} · ${job.company} · ${job.location}${job.salary ? ` · ${job.salary}` : ""}\n  ${job.url}`,
              )
              .join("\n"),
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "boss_apply_handoff",
      label: "生成 BOSS 投递接力",
      description:
        "Return the official job/search links and a short application checklist. The user applies manually in the BOSS app.",
      risk: "external",
      parameters: {
        type: "object",
        properties: { keyword: { type: "string" }, city: { type: "string" } },
        additionalProperties: false,
      },
      execute: (_context, args) => {
        const keyword = str(args.keyword) || "我的目标职位";
        const city = str(args.city) || "北京";
        return toolOk(
          `BOSS 投递接力（请本人在官方 App 内沟通/投递）：\n- 搜索：${bossSearchUrl(keyword, city)}\n\n建议准备：最新简历、项目链接、到岗时间、期望薪资。Heron 不会自动投递或冒充你沟通。`,
        );
      },
    },
  ],
  workerInstructions:
    "【BOSS直聘插件】\n" +
    "- 默认接力模式只给官方搜索入口；不要编造职位、公司、薪资或 HR 回复。\n" +
    "- Cookie 模式读取的是网页内部接口，可能因风控失败；失败时明确说明并给搜索链接。\n" +
    "- 投递、打招呼、发简历必须用户本人完成；不要声称已投递。",
  chatHint: "可订阅 BOSS 职位搜索提醒、生成投递接力清单；不自动投递。",
  test: async (context) => {
    const cookie = str(context.config.sessionCookie);
    if (!cookie) return { ok: true, message: "BOSS 搜索接力模式已就绪（未配置 Cookie）。" };
    try {
      const jobs = await searchBossJobs({
        keyword: "产品经理",
        city: "北京",
        cookie,
        apiBase: str(context.config.apiBase) || undefined,
      });
      return { ok: true, message: `BOSS 会话接口可用，读取到 ${jobs.length} 个职位。` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
