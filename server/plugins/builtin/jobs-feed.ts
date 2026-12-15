/**
 * 公共职位源订阅（Remotive / Arbeitnow）与全局求职简历档案管理（RESUME.md）.
 *
 * Provides `resume_status` and `resume_save` (supporting raw text or workspace
 * `.pdf` / `.docx` / `.md` / `.txt` resume files) shared across BOSS直聘, 脉脉,
 * and public job feeds, plus 5-dimensional candidate-job matching.
 */
import fs from "node:fs";
import path from "node:path";
import { FileAccessError, readTextFile, resolveWorkspaceRoot } from "../../fs-tools.js";
import {
  formatMatchedJobMarkdown,
  inspectUserResume,
  parseResumeProfile,
  saveUserResume,
  scoreJobAgainstResume,
} from "../../resume.js";
import type { Source } from "../../types.js";
import type { PluginManifest } from "../types.js";
import {
  buildSourceItem,
  clampInt,
  formatJobPostings,
  searchPublicJobs,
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

function jobItems(jobs: JobPosting[], source: Source, resumeText?: string): ReturnType<typeof buildSourceItem>[] {
  const maxAge = clampInt(source.config.maxAgeDays, 30, 1, 365);
  const resume = resumeText && resumeText.length >= 20 ? parseResumeProfile(resumeText) : undefined;
  const minMatchScore = clampInt(source.config.minMatchScore, 0, 0, 95);

  const filtered = jobs.filter((job) => {
    const age = jobAgeDays(job);
    return age === undefined || age <= maxAge;
  });

  const scored = filtered
    .map((job) => ({
      job,
      match: resume ? scoreJobAgainstResume(job, resume) : undefined,
    }))
    .filter((entry) => !entry.match || entry.match.score >= minMatchScore);

  if (resume) {
    scored.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0));
  }

  return scored.slice(0, clampInt(source.config.limit, 15, 1, 50)).map(({ job, match }) =>
    buildSourceItem({
      externalId: `${job.source}:${job.id}`,
      title: `[${job.source === "remotive" ? "Remote" : "海外"}职位${match ? ` · 匹配${match.score}分` : ""}] ${job.title} · ${job.company} · ${job.location}`,
      url: job.url,
      abstract: [
        `公司：${job.company}`,
        `地点：${job.location}`,
        job.salary ? `薪资：${job.salary}` : "",
        job.tags.length ? `标签：${job.tags.join(" / ")}` : "",
        job.publishedAt ? `发布：${job.publishedAt.slice(0, 10)}` : "",
        match ? `简历匹配度：${match.score}/100（${match.grade}）— ${match.matchedReasons.join("；")}` : "",
        match ? `推荐投递破冰话术：${match.greetingDraft}` : "",
        "",
        "来自公开职位源（Remotive / Arbeitnow）；投递请在原始页面完成，Heron 不自动投递。",
      ]
        .filter(Boolean)
        .join("\n"),
      publishedAt: job.publishedAt ?? new Date().toISOString(),
    }),
  );
}

async function fetchJobsFeedSource(
  source: Source,
  config: Record<string, unknown>,
  store?: import("../../store.js").Store,
): Promise<ReturnType<typeof buildSourceItem>[]> {
  const keyword = str(source.config.keyword);
  if (!keyword) throw new Error("职位订阅缺少关键词。");
  const jobs = await searchPublicJobs({
    keyword,
    location: str(source.config.location) || undefined,
    remoteOnly: Boolean(source.config.remoteOnly),
    limit: clampInt(source.config.limit, 20, 1, 50),
  });
  const resumeCheck = store ? inspectUserResume(store) : undefined;
  const resumeText = resumeCheck?.profile?.rawText || str(config.resumeSummary);
  return jobItems(jobs, source, resumeText);
}

export const jobsFeedPlugin: PluginManifest = {
  id: "jobs_feed",
  name: "求职简历档案与公开职位订阅",
  description:
    "管理本地求职简历档案（支持 PDF / Word / Markdown / 文本录入与 5 维岗位匹配），并订阅 Remotive / Arbeitnow 公开职位源；与 BOSS直聘、脉脉共享简历画像。",
  icon: "🌍",
  category: "source",
  version: "1.0.6",
  defaultEnabled: true,
  value: "一次录入或上传简历，自动支撑 BOSS直聘、脉脉与公开职位源的精准匹配评分与定制化打招呼话术。",
  setupHint: "免 Key；在对话中上传或粘贴简历后，即可开启跨平台简历匹配盯岗。",
  fields: [
    {
      key: "resumeSummary",
      label: "简历关键词摘要（可选，对话录入简历后自动同步）",
      type: "textarea",
      placeholder: "5 年 B 端产品经理，AI Agent / SaaS / 数据分析，期望北京/上海 35-50K",
      hint: "仅保存在本机，用于与 BOSS直聘、脉脉及公开职位做 5 维匹配评分，绝不自动外发。",
    },
  ],
  source: {
    types: ["jobs_feed"],
    label: "公开职位订阅",
    description: "轮询 Remotive/Arbeitnow，按关键词、地点、远程条件与本地简历匹配度筛选新职位。",
    observe: "poll",
    sourceFields: [
      { key: "keyword", label: "职位关键词", type: "text", required: true, placeholder: "product manager" },
      { key: "location", label: "地点过滤（可选）", type: "text", placeholder: "Europe / Asia" },
      { key: "remoteOnly", label: "只看远程", type: "boolean", default: false },
      { key: "minMatchScore", label: "最低简历匹配分（0-95，可选）", type: "number", default: 0, min: 0, max: 95 },
      { key: "maxAgeDays", label: "职位新鲜度（天）", type: "number", default: 30, min: 1, max: 365 },
      { key: "limit", label: "每次最多提醒条数", type: "number", default: 15, min: 1, max: 50 },
    ],
    fetch: ({ source, config, store }) => fetchJobsFeedSource(source, config, store),
  },
  tools: [
    {
      name: "resume_status",
      label: "检查用户求职简历状态",
      description:
        "Check whether the user has provided a resume (`memory/RESUME.md` or a resume `.pdf`/`.docx`/`.md` file in workspace). ALWAYS call this before creating a BOSS直聘 / 脉脉 / recruiting monitor.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: async (context) => {
        const res = inspectUserResume(context.store);
        if (!res.ready || !res.profile) {
          return toolOk(
            `【简历状态：未录入】\n${res.missingReason}\n\n请先与用户沟通获取简历（粘贴文本或点击输入框左下角 📎 上传 PDF/Word/Markdown 简历），再用 resume_save 保存后再开启盯岗任务。`,
          );
        }
        const p = res.profile;
        return toolOk(
          [
            `【简历状态：已就绪】（来源：${p.sourceLabel}${res.autoDiscoveredPath ? ` · 自动发现 ${path.basename(res.autoDiscoveredPath)}` : ""}）`,
            `- 候选人画像：${p.headline}`,
            p.targetRoles.length ? `- 意向岗位：${p.targetRoles.join("、")}` : "",
            p.preferredCities.length ? `- 意向城市：${p.preferredCities.join("、")}` : "",
            p.expectedSalaryMinK
              ? `- 期望月薪：${p.expectedSalaryMinK}${p.expectedSalaryMaxK ? `-${p.expectedSalaryMaxK}` : "+"}K`
              : "",
            p.skills.length ? `- 核心技能（${p.skills.length}项）：${p.skills.join(" / ")}` : "",
            p.highlights.length ? `- 代表经历：\n  - ${p.highlights.join("\n  - ")}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        );
      },
    },
    {
      name: "resume_save",
      label: "保存或解析用户求职简历",
      description:
        "Save and parse the user's resume into `memory/RESUME.md` so BOSS直聘, 脉脉, and job monitors can accurately match roles and draft personalized outreach. Accepts either `resumeText` (pasted in chat) or `filePath` (relative path in workspace to a `.pdf`, `.docx`, `.md`, or `.txt` resume).",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          resumeText: {
            type: "string",
            description: "Raw resume text or structured experience/skills summary pasted by the user.",
          },
          filePath: {
            type: "string",
            description: "Optional relative path in workspace to an uploaded resume file (.pdf, .docx, .md, .txt).",
          },
          targetRoles: {
            type: "string",
            description: "Optional comma-separated target job titles (e.g. 'AI产品经理, 大模型产品专家').",
          },
          preferredCities: {
            type: "string",
            description: "Optional comma-separated target cities (e.g. '北京, 上海, 远程').",
          },
          expectedSalaryK: {
            type: "string",
            description: "Optional expected monthly salary in K CNY (e.g. '30-45K').",
          },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        let rawText = str(args.resumeText);
        let sourceLabel = "对话录入";
        const filePath = str(args.filePath);
        if (filePath) {
          try {
            const wsRoot = resolveWorkspaceRoot(context.store);
            // Try workspace root first, then defaultFilesDir if different
            let readRes: { text: string; path: string } | undefined;
            try {
              readRes = readTextFile(wsRoot, filePath);
            } catch (firstErr) {
              const filesDir = context.store.defaultFilesDir();
              if (path.resolve(filesDir) !== path.resolve(wsRoot) && fs.existsSync(filesDir)) {
                readRes = readTextFile(filesDir, filePath);
              } else {
                throw firstErr;
              }
            }
            rawText = [readRes.text, rawText].filter(Boolean).join("\n\n");
            sourceLabel = `简历文件 ${readRes.path}`;
          } catch (error) {
            const msg = error instanceof FileAccessError || error instanceof Error ? error.message : String(error);
            return toolFail(`读取简历文件失败：${msg}`);
          }
        }
        if (!rawText || rawText.trim().length < 20) {
          return toolFail("请提供有效的简历正文（resumeText）或工作区内的简历文件路径（filePath，支持 .pdf/.docx/.md/.txt）。");
        }
        try {
          const profile = saveUserResume(context.store, rawText, {
            targetRoles: str(args.targetRoles) || undefined,
            preferredCities: str(args.preferredCities) || undefined,
            expectedSalaryK: str(args.expectedSalaryK) || undefined,
            sourceLabel,
          });
          return toolOk(
            [
              `✅ 已成功解析并保存用户简历档案（memory/RESUME.md）：`,
              `- 画像摘要：${profile.headline}`,
              `- 识别意向岗位：${profile.targetRoles.join("、") || "待补充"}`,
              `- 识别意向城市：${profile.preferredCities.join("、") || "不限"}`,
              profile.expectedSalaryMinK
                ? `- 期望月薪：${profile.expectedSalaryMinK}${profile.expectedSalaryMaxK ? `-${profile.expectedSalaryMaxK}` : "+"}K`
                : "",
              `- 提取核心技能：${profile.skills.join(" / ") || "见正文"}`,
              ``,
              `现在已满足招聘盯岗前置条件，可直接创建 BOSS直聘 / 脉脉常驻盯岗任务或运行职位匹配。`,
            ]
              .filter(Boolean)
              .join("\n"),
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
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
      label: "职位与简历 5 维匹配评分及投递话术生成",
      description:
        "Score job postings against the user's saved resume (`RESUME.md` or plugin `resumeSummary`) across 5 dimensions (role, skills, city/remote, salary, seniority) and draft tailored outreach messages.",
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
        const inspected = inspectUserResume(context.store);
        const fallbackSummary = str(context.config.resumeSummary);
        const profile =
          inspected.profile ??
          (fallbackSummary.length >= 10 ? parseResumeProfile(fallbackSummary) : undefined);
        if (!profile) {
          return toolFail(
            "尚未录入用户简历：请先向用户索取简历（粘贴文本或点击 📎 上传 PDF/Word/Markdown），并调用 resume_save 保存后再进行岗位匹配。",
          );
        }
        try {
          const jobs = await searchPublicJobs({ keyword, limit: clampInt(args.limit, 10, 1, 30) });
          if (!jobs.length) return toolOk(`暂未搜到「${keyword}」相关公开职位。`);
          const scored = jobs
            .map((job) => scoreJobAgainstResume(job, profile))
            .sort((a, b) => b.score - a.score);
          return toolOk(
            `基于简历（${profile.headline}）的 5 维职位匹配结果：\n\n` +
              scored.map((m, idx) => formatMatchedJobMarkdown(m, idx)).join("\n\n"),
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【求职简历与公开职位源准则】\n" +
    "- 匹配岗位前优先调用 `resume_status` 读取用户简历档案，按 5 维匹配度筛选真正契合的岗位并附定制化投递自荐语。\n" +
    "- 职位来自真实数据源，投递链接必须给原文；绝不未经本人确认私自群发或声称已代投。",
  chatHint:
    "提供 `resume_status` / `resume_save` 管理用户求职简历（支持 PDF/Word/Markdown 文件与文本），以及 `jobs_public_search` / `jobs_resume_match` 5 维岗位匹配评分。",
  test: async (context) => {
    try {
      const jobs = await searchPublicJobs({ keyword: "product manager", limit: 3 });
      const resumeCheck = inspectUserResume(context.store);
      return {
        ok: true,
        message: `公开职位源可用（返回 ${jobs.length} 条）${resumeCheck.ready ? `，已加载简历：${resumeCheck.profile?.headline}` : "，尚未录入简历"}。`,
        detail: { resumeConfigured: resumeCheck.ready },
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
