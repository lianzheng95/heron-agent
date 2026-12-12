/**
 * 公共职位源订阅（Remotive / Arbeitnow）.
 *
 * This is the extension beyond BOSS/脉脉: Remotive and Arbeitnow expose
 * documented, key-free JSON job feeds. They make automated job subscriptions
 * genuinely useful today while the Chinese platforms remain handoff/partner
 * gated.
 */
import type { Source } from "../../types.js";
import type { PluginManifest } from "../types.js";
import {
  buildSourceItem,
  clampInt,
  formatJobPostings,
  searchPublicJobs,
  splitKeywords,
  str,
  toolFail,
  toolOk,
  type JobPosting,
} from "./life/kit.js";

function jobAgeDays(job: JobPosting): number | undefined {
  if (!job.publishedAt) return undefined;
  const time = Date.parse(job.publishedAt);
  if (!Number.isFinite(time)) return undefined;
  return Math.max(0, Math.round((Date.now() - time) / 86_400_000));
}

function jobItems(jobs: JobPosting[], source: Source): ReturnType<typeof buildSourceItem>[] {
  const maxAge = clampInt(source.config.maxAgeDays, 30, 1, 365);
  return jobs
    .filter((job) => {
      const age = jobAgeDays(job);
      return age === undefined || age <= maxAge;
    })
    .slice(0, clampInt(source.config.limit, 15, 1, 50))
    .map((job) =>
      buildSourceItem({
        externalId: `${job.source}:${job.id}`,
        title: `[${job.source === "remotive" ? "Remote" : "海外"}职位] ${job.title} · ${job.company} · ${job.location}`,
        url: job.url,
        abstract: [
          `公司：${job.company}`,
          `地点：${job.location}`,
          job.salary ? `薪资：${job.salary}` : "",
          job.tags.length ? `标签：${job.tags.join(" / ")}` : "",
          job.publishedAt ? `发布：${job.publishedAt.slice(0, 10)}` : "",
          "",
          "来自公开职位源（Remotive / Arbeitnow）；投递请在原始页面完成，Heron 不自动投递。",
        ]
          .filter(Boolean)
          .join("\n"),
        publishedAt: job.publishedAt ?? new Date().toISOString(),
      }),
    );
}

async function fetchJobsFeedSource(source: Source): Promise<ReturnType<typeof buildSourceItem>[]> {
  const keyword = str(source.config.keyword);
  if (!keyword) throw new Error("职位订阅缺少关键词。");
  const jobs = await searchPublicJobs({
    keyword,
    location: str(source.config.location) || undefined,
    remoteOnly: Boolean(source.config.remoteOnly),
    limit: clampInt(source.config.limit, 20, 1, 50),
  });
  return jobItems(jobs, source);
}

export const jobsFeedPlugin: PluginManifest = {
  id: "jobs_feed",
  name: "公共职位源订阅（Remotive / Arbeitnow）",
  description:
    "订阅 Remotive 与 Arbeitnow 的公开职位 JSON：关键词、地点、远程筛选后进入任务中心。无需 Key，适合远程/海外岗位；投递跳原文链接。",
  icon: "🌍",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "BOSS/脉脉之外的补充：免 Key 的公开职位源，适合远程和海外机会的自动订阅。",
  setupHint: "免 Key；在订阅里填职位关键词，可选地点与远程筛选。",
  fields: [
    {
      key: "resumeSummary",
      label: "简历关键词摘要（可选）",
      type: "textarea",
      placeholder: "5 年 B 端产品经理，AI Agent / SaaS / 数据分析，英语可作为工作语言",
      hint: "用于对话里做职位匹配评分，不会上传到第三方。",
    },
  ],
  source: {
    types: ["jobs_feed"],
    label: "公开职位订阅",
    description: "轮询 Remotive/Arbeitnow，按关键词、地点、远程条件筛选新职位。",
    observe: "poll",
    sourceFields: [
      { key: "keyword", label: "职位关键词", type: "text", required: true, placeholder: "product manager" },
      { key: "location", label: "地点过滤（可选）", type: "text", placeholder: "Europe / Asia" },
      { key: "remoteOnly", label: "只看远程", type: "boolean", default: false },
      { key: "maxAgeDays", label: "职位新鲜度（天）", type: "number", default: 30, min: 1, max: 365 },
      { key: "limit", label: "每次最多提醒条数", type: "number", default: 15, min: 1, max: 50 },
    ],
    fetch: ({ source }) => fetchJobsFeedSource(source),
  },
  tools: [
    {
      name: "jobs_public_search",
      label: "搜索公开职位",
      description:
        "Search Remotive and Arbeitnow public job feeds by keyword/location/remote. Returns original application links; never applies automatically.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string" },
          location: { type: "string" },
          remoteOnly: { type: "boolean" },
          limit: { type: "number", description: "1-30, default 10" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: async (_context, args) => {
        const keyword = str(args.keyword);
        if (!keyword) return toolFail("需要提供职位关键词。");
        try {
          const jobs = await searchPublicJobs({
            keyword,
            location: str(args.location) || undefined,
            remoteOnly: Boolean(args.remoteOnly),
            limit: clampInt(args.limit, 10, 1, 30),
          });
          return toolOk(formatJobPostings(jobs));
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "jobs_resume_match",
      label: "职位与简历匹配评分",
      description:
        "Score public job postings against the resume summary configured in the plugin. Deterministic keyword overlap only; no fabrication.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Job search keyword" },
          limit: { type: "number" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const keyword = str(args.keyword);
        if (!keyword) return toolFail("需要提供职位关键词。");
        const resume = str(context.config.resumeSummary);
        if (!resume) return toolFail("请先在插件设置里填写「简历关键词摘要」。");
        try {
          const jobs = await searchPublicJobs({ keyword, limit: clampInt(args.limit, 10, 1, 30) });
          const resumeTokens = splitKeywords(resume);
          const scored = jobs
            .map((job) => {
              const text = `${job.title} ${job.company} ${job.tags.join(" ")}`;
              const hits = resumeTokens.filter((token) => text.toLowerCase().includes(token.toLowerCase()));
              const score = resumeTokens.length ? Math.round((hits.length / resumeTokens.length) * 100) : 0;
              return { job, score, hits };
            })
            .sort((a, b) => b.score - a.score);
          return toolOk(
            scored
              .map(
                (row) =>
                  `- ${row.score}% · ${row.job.title} · ${row.job.company} · ${row.job.location}\n  命中：${row.hits.join("、") || "无"}${row.job.salary ? ` · ${row.job.salary}` : ""}\n  ${row.job.url}`,
              )
              .join("\n"),
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【公共职位源插件】\n" +
    "- 职位来自 Remotive/Arbeitnow 公开 JSON，投递链接必须给原文；不要声称已代投。\n" +
    "- 匹配评分只是关键词重合度，不是录用概率；不要让用户误以为这是模型判断。",
  chatHint: "可订阅 Remotive/Arbeitnow 公开职位、按关键词/远程筛选、做简历关键词匹配。",
  test: async (context) => {
    try {
      const jobs = await searchPublicJobs({ keyword: "product manager", limit: 3 });
      return {
        ok: true,
        message: `公开职位源可用，返回 ${jobs.length} 条。`,
        detail: { resumeConfigured: Boolean(str(context.config.resumeSummary)) },
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
