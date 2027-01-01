/**
 * BOSS直聘智能盯岗、简历 5 维匹配与定制打招呼投递接力.
 *
 * Requires interacting with the user to obtain their resume (`memory/RESUME.md`)
 * before starting an always-on job-matching monitor. Supports:
 * 1. Browser session Cookie (`searchBossJobs` `/wapi/zpgeek/search/joblist.json`)
 * 2. Optional JSON job feed URL (`feedUrl`) for custom local collectors / E2E
 * 3. Resume-driven official search & personalized BOSS greeting handoff (never fabricates jobs, never spam-applies without user confirmation).
 */
import {jobSample} from "../../bound-observation.js";
import {blockSearch,searchBlocked} from "./life/search-cooldown.js";
import {
  draftJobGreeting,
  formatMatchedJobMarkdown,
  inspectUserResume,
  scoreJobAgainstResume,
  type StructuredResumeProfile,
} from "../../resume.js";
import type { Store } from "../../store.js";
import type { Source } from "../../types.js";
import type { PluginManifest } from "../types.js";
import {
  bossJobUrl,
  bossSearchUrl,
  buildSourceItem,
  clampInt,
  isWithinClockWindow,
  checkedPostings,
  handoffRoles,
  jobLinkLabel,
  jobResponse,
  jobSourceUrl,
  monitorHandoff,
  parseClock,
  pluginRequestText,
  searchBossJobs,
  shanghaiDay,
  str,
  toolFail,
  toolOk,
  type JobPosting,
} from "./life/kit.js";

/* In-process search binding for an isolated, signed-in host. Never expose a browser
 * path or session to the model, resume tools or background monitors. */
type BossBrowserSearch = (keyword: string, city: string) => Promise<JobPosting[]>;
const browserSearches = new WeakMap<Store, BossBrowserSearch>();
export function bindBossSearch(store: Store, search: BossBrowserSearch): void {
  browserSearches.set(store, search);
}

function salaryFloorK(raw: string): number | undefined {
  const match = /(\d+(?:\.\d+)?)/.exec(raw);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

async function readBossJsonFeed(url: string, keyword: string, city: string, fetchImpl?: typeof fetch): Promise<JobPosting[]> {
  const { text } = await pluginRequestText(url, {
    providerLabel: "BOSS职位数据源",
    headers: { accept: "application/json" },
    fetchImpl,
    skipPublicUrlCheck: Boolean(fetchImpl),
  });
  const parsed = JSON.parse(text) as Record<string, unknown> | unknown[];
  const root = jobResponse(Array.isArray(parsed) ? { jobs: parsed } : parsed);
  const rows = Array.isArray(root.jobs) ? root.jobs : jobResponse(root.zpData).jobList;
  if (!Array.isArray(rows)) throw Error("BOSS 职位源未返回可识别的职位列表。");
  const out: JobPosting[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const title = str(item.title) || str(item.jobName);
    if (!title) continue;
    const encrypted = str(item.encryptJobId) || str(item.encryptJobID);
    const id = str(item.id) || encrypted || `${title}:${str(item.company ?? item.brandName)}`;
    const tags = Array.isArray(item.tags ?? item.skills)
      ? ((item.tags ?? item.skills) as unknown[]).map((x) => str(x)).filter(Boolean)
      : [];
    out.push({
      id,
      title,
      company: str(item.company ?? item.brandName) || "招聘企业",
      location: str(item.location) || str(item.cityName) || str(item.city) || "地点未提供",
      salary: str(item.salary ?? item.salaryDesc) || undefined,
      url: jobSourceUrl(item.url, bossJobUrl(encrypted, bossSearchUrl(keyword, city))),
      source: "boss",
      tags,
      description: str(item.description ?? item.jobDesc) || undefined,
      publishedAt: str(item.publishedAt) || undefined,
    });
  }
  return checkedPostings(rows, out);
}

function buildBossMatchedItems(
  jobs: JobPosting[],
  source: Source,
  minimumK: number | undefined,
  resume: StructuredResumeProfile | undefined,
  minMatchScore: number,
): ReturnType<typeof buildSourceItem>[] {
  const salaryFiltered = jobs.filter((job) => {
    if (minimumK === undefined || !job.salary) return true;
    const floor = salaryFloorK(job.salary);
    return floor === undefined || floor >= minimumK;
  });

  if (resume) {
    const matched = salaryFiltered
      .map((job) => scoreJobAgainstResume(job, resume))
      .filter((m) => m.score >= minMatchScore)
      .sort((a, b) => b.score - a.score);

    return matched.slice(0, 10).map((m) =>
      buildSourceItem({
        externalId: `boss:${m.job.id}`,
        title: `【BOSS高匹配岗位 · ${m.score}分】${m.job.title} · ${m.job.company} · ${m.job.location}${m.job.salary ? ` · ${m.job.salary}` : ""}`,
        url: m.job.url,
        abstract: [
          `简历匹配度：**${m.score}/100（${m.grade}）**`,
          `公司与地点：${m.job.company} · ${m.job.location}${m.job.salary ? ` · 薪资 ${m.job.salary}` : ""}`,
          m.job.tags.length ? `技能标签：${m.job.tags.join(" / ")}` : "",
          m.matchedReasons.length ? `匹配依据：${m.matchedReasons.join("；")}` : "",
          m.gapNotes.length ? `投递提醒：${m.gapNotes.join("；")}` : "",
          `定制 BOSS 打招呼话术（可直接复制发送）：\n${m.greetingDraft}`,
          `${jobLinkLabel(m.job.url)}：${m.job.url}`,
          "投递与沟通需本人在官方渠道确认。",
        ]
          .filter(Boolean)
          .join("\n"),
        publishedAt: m.job.publishedAt ?? new Date().toISOString(),
      }),
    );
  }

  return salaryFiltered.slice(0, 10).map((job) =>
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
        `${jobLinkLabel(job.url)}。投递与沟通需本人在官方渠道确认。`,
      ]
        .filter(Boolean)
        .join("\n"),
      publishedAt: job.publishedAt ?? new Date().toISOString(),
    }),
  );
}

export async function fetchBossSource(
  source: Source,
  config: Record<string, unknown>,
  store?: Store,
  fetchImpl?: typeof fetch,
): Promise<ReturnType<typeof buildSourceItem>[]> {
  const resumeCheck = store ? inspectUserResume(store) : undefined;
  const resume = resumeCheck?.profile;
  const keyword =
    str(source.config.keyword) ||
    resume?.targetRoles[0] ||
    "";
  if (!keyword) throw new Error("BOSS 订阅缺少职位关键词。");
  const city = str(source.config.city) || resume?.preferredCities[0] || "北京";
  const mode = str(source.config.mode) || "smart";
  const cookie = str(config.sessionCookie);
  const feedUrl = str(source.config.feedUrl) || str(config.feedUrl);
  const minimumK = source.config.salaryMin
    ? Number(source.config.salaryMin)
    : resume?.expectedSalaryMinK;
  const minMatchScore = clampInt(source.config.minMatchScore, 55, 0, 95);

  if (feedUrl) {
    const jobs = await readBossJsonFeed(feedUrl, keyword, city, fetchImpl);
    return buildBossMatchedItems(
      jobs,
      source,
      Number.isFinite(minimumK) ? minimumK : undefined,
      resume,
      minMatchScore,
    );
  }

  if (mode === "api" || (mode === "smart" && cookie)) {
    if (!cookie) throw new Error("BOSS API 模式需要先在插件设置里粘贴浏览器 Cookie。");
    const jobs = await searchBossJobs({
      keyword,
      city,
      cookie,
      apiBase: str(config.apiBase) || undefined,
      pageSize: clampInt(source.config.pageSize, 20, 1, 50),
      fetchImpl,
    });
    return buildBossMatchedItems(
      jobs,
      source,
      Number.isFinite(minimumK) ? minimumK : undefined,
      resume,
      minMatchScore,
    );
  }

  // Handoff mode: legacy daily clock window; Smart mode without cookie: immediate daily resume-matched search & greeting pack
  if (mode === "handoff") {
    const remindAt = parseClock(source.config.remindTime, "10:00");
    if (!isWithinClockWindow(new Date(), remindAt.text, 45)) return [];
  }

  const greeting = resume ? draftJobGreeting({ title: keyword, company: "贵司" }, resume, []) : undefined;

  return [
    buildSourceItem({
      externalId: `boss-handoff:${shanghaiDay()}:${keyword}:${city}`,
      title: resume
        ? `【BOSS简历定制盯岗】${keyword} · ${city}（基于简历自动生成搜索矩阵与打招呼话术）`
        : `[BOSS搜职位] ${keyword} · ${city}`,
      url: bossSearchUrl(keyword, city),
      abstract: [
        resume ? `候选人画像：${resume.headline}` : `今天可以刷一下「${keyword}」的新职位。`,
        (cookie ? "本次使用手动检索。" : "未配置登录态。") + "仅提供检索入口，未拉取实时职位。",
        `BOSS 直聘检索入口：${bossSearchUrl(keyword, city)}`,
        greeting ? `打招呼草稿：\n${greeting}` : "",
        "投递与沟通需本人在官方渠道确认。",
      ]
        .filter(Boolean)
        .join("\n"),
      publishedAt: new Date().toISOString(),
    }),
  ];
}

export const bossPlugin: PluginManifest = {
  id: "boss",
  name: "BOSS直聘智能盯岗与简历匹配投递",
  access:{aliases:["直聘"],anyOf:["sessionCookie","feedUrl"]},
  description:
    "结合用户求职简历（RESUME.md）常驻收集匹配 BOSS直聘岗位，输出 5 维契合度评分、定制化 BOSS 打招呼话术与官方一键投递接力。",
  icon: "💼",
  category: "source",
  version: "1.0.6",
  defaultEnabled: true,
  value: "先读懂你的简历再盯岗：自动筛出高契合度岗位并写好针对性 BOSS 首句破冰话术，点开即可沟通投递。",
  setupHint:
    "开启常驻盯岗前请先在对话中上传或粘贴简历；免配置可用智能检索+话术接力，填入 zhipin.com 登录 Cookie 后可自动拉取并按简历打分过滤实时职位列表。",
  fields: [
    { key: "sessionCookie", label: "BOSS直聘浏览器 Cookie（可选，用于拉取实时职位列表）", type: "password", secret: true },
    { key: "apiBase", label: "站点地址（可选）", type: "url", placeholder: "https://www.zhipin.com" },
    { key: "feedUrl", label: "自建职位 JSON 源地址（可选）", type: "url", placeholder: "https://your-feed.example.com/boss.json" },
  ],
  source: {
    types: ["boss"],
    label: "BOSS直聘简历匹配盯岗",
    description: "基于用户简历按岗位方向、技能、城市与薪资常驻追踪 BOSS直聘机会，并生成定制打招呼话术。",
    observe: "poll",
    sourceFields: [
      { key: "keyword", label: "职位关键词", type: "text", required: true, placeholder: "AI 产品经理" },
      { key: "city", label: "目标城市", type: "text", default: "北京", placeholder: "北京" },
      {
        key: "mode",
        label: "盯岗模式",
        type: "select",
        default: "smart",
        options: [
          { value: "smart", label: "智能简历匹配（有 Cookie 自动拉列表打分，无 Cookie 生成定制检索与话术）" },
          { value: "handoff", label: "每日定时搜索接力（免配置）" },
          { value: "api", label: "强制会话 API（需配置 Cookie）" },
        ],
      },
      { key: "salaryMin", label: "最低月薪（K，可选）", type: "number", min: 0, max: 500 },
      { key: "minMatchScore", label: "最低简历匹配分（0-95）", type: "number", default: 55, min: 0, max: 95 },
      { key: "feedUrl", label: "职位 JSON 数据流 URL（可选）", type: "url" },
      { key: "pageSize", label: "每次读取职位数", type: "number", default: 20, min: 1, max: 50 },
      { key: "remindTime", label: "接力提醒时间（HH:MM）", type: "text", default: "10:00", placeholder: "10:00" },
    ],
    fetch: ({ source, config, store }) => fetchBossSource(source, config, store),
  },
  tools: [
    {
      name: "boss_search",
      keywords: "直聘 boss",
      label: "搜索 BOSS直聘职位",
      description:
        "Search BOSS直聘 jobs when sessionCookie/feedUrl is configured without consulting a resume; otherwise return official search links.",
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
        const feedUrl = str(context.config.feedUrl);
        const browserSearch = browserSearches.get(context.store);
        if (!browserSearch && !cookie && !feedUrl) {
          return toolOk(
            `BOSS直聘搜索「${keyword}」· ${city}：${bossSearchUrl(keyword, city)}\n\n` +
              `当前未配置浏览器 Cookie：提供官方直达搜索入口（不编造职位数据）。如需自动抓取职位列表并逐条与简历打分，可在「插件 → BOSS直聘」填入登录 Cookie。`,
          );
        }
        try {
          const blocked=searchBlocked(context.store,"boss");
          if(blocked)return toolFail(blocked);
          const jobs = browserSearch
            ? await browserSearch(keyword, city)
            : feedUrl
              ? await readBossJsonFeed(feedUrl, keyword, city)
              : await searchBossJobs({
                  keyword,
                  city,
                  cookie,
                  apiBase: str(context.config.apiBase) || undefined,
                });
          if(context.onObservation){
            const s=jobSample(keyword,city,jobs.slice(0,15));
            if(s)context.onObservation(s);
          }
          context.onStructuredRead?.({kind:"boss",keyword,city,jobs:jobs.slice(0,15)});
          if (jobs.length === 0) return toolOk(`没有读取到「${keyword}」的职位（可能登录态失效或暂无新岗位）。`);
          return toolOk(
            jobs
              .slice(0, 15)
              .map(
                (job) =>
                  `- ${job.title} · ${job.company} · ${job.location}${job.salary ? ` · ${job.salary}` : ""} · 职位 ID ${job.id}\n  ${jobLinkLabel(job.url)}：${job.url}${job.tags.length?`\n  列表标签 ${job.tags.join("、")}`:""}`,
              )
              .join("\n"),
          );
        } catch (error) {
          const code=error instanceof Error?error.message:String(error);
          return toolFail(blockSearch(context.store,"boss",code)??code);
        }
      },
    },
    {
      name: "boss_resume_match",
      label: "BOSS岗位简历深度匹配与定制投递准备",
      description:
        "Evaluate BOSS直聘 job opportunities against the user's saved resume (`RESUME.md`). Fails with a clear prompt if the user has not provided their resume yet.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Optional role keyword (defaults to resume's primary target role)" },
          city: { type: "string", description: "Optional city (defaults to resume's preferred city)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const resumeCheck = inspectUserResume(context.store);
        if (!resumeCheck.ready || !resumeCheck.profile) {
          return toolFail(
            `【需先获取简历】${resumeCheck.missingReason}\n请先引导用户粘贴简历或点击输入框 📎 上传简历文件，再调用 resume_save。`,
          );
        }
        const resume = resumeCheck.profile;
        const keyword = str(args.keyword) || resume.targetRoles[0] || "目标岗位";
        const cookie = str(context.config.sessionCookie);
        const feedUrl = str(context.config.feedUrl);
        const handoff = !cookie && !feedUrl && !str(args.keyword)
          ? monitorHandoff(context, "boss", str(args.city), resume) : undefined;
        if (handoff && "error" in handoff) return toolFail(handoff.error);
        const city = handoff?.city || str(args.city) || resume.preferredCities[0] || "北京";
        let availability="当前未配置 BOSS 直聘登录态或职位源，未拉取实时职位。";

        if (cookie || feedUrl) {
          availability="BOSS 直聘本次未读到匹配职位。";
          try {
            const jobs = feedUrl
              ? await readBossJsonFeed(feedUrl, keyword, city)
              : await searchBossJobs({
                  keyword,
                  city,
                  cookie,
                  apiBase: str(context.config.apiBase) || undefined,
                });
            if (jobs.length > 0) {
              const matched = jobs
                .map((j) => scoreJobAgainstResume(j, resume))
                .sort((a, b) => b.score - a.score)
                .slice(0, 10);
              return toolOk(
                `BOSS直聘 × 个人简历（${resume.headline}）5 维精准匹配清单：\n\n` +
                  matched.map((m, idx) => formatMatchedJobMarkdown(m, idx)).join("\n\n"),
              );
            }
          } catch {
            availability="BOSS 直聘本次读取失败，无法确认是否有匹配职位。";
          }
        }

        const requested = handoff?.keyword || str(args.keyword);
        const roleQueries = handoffRoles(requested, resume.targetRoles);
        const lines = roleQueries.map((role) => {
          const company = requested ? "贵司" : `${city}目标团队`;
          const greeting = draftJobGreeting({ title: role, company }, resume, []);
          return (
            `### 方向：「${role}」（${city}）\n` +
            `- ${requested ? "BOSS 直聘检索入口" : "官方精准筛选直达"}：${bossSearchUrl(role, city)}\n` +
            `- 定制 BOSS 首句打招呼话术：\n  > ${greeting}`
          );
        });
        const intro = requested ? "投递与沟通需本人在官方渠道确认。" :
          `已根据你的简历（${resume.headline}）生成 BOSS直聘精准岗位检索矩阵与定制打招呼话术：`;
        return toolOk(availability + "以下仅提供官方检索入口和话术草稿，未联系招聘方。\n\n" + intro + "\n\n" + lines.join("\n\n"));
      },
    },
    {
      name: "boss_apply_handoff",
      label: "生成 BOSS 定制打招呼与投递接力",
      description:
        "Generate official BOSS直聘 job/search links together with a resume-tailored greeting message and pre-application checklist. User confirms delivery manually.",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string" },
          city: { type: "string" },
          company: { type: "string", description: "Optional target company name" },
          jobUrl: { type: "string", description: "Optional specific BOSS job detail URL" },
        },
        additionalProperties: false,
      },
      execute: (context, args) => {
        const resume = inspectUserResume(context.store).profile;
        const keyword = str(args.keyword) || resume?.targetRoles[0] || "我的目标职位";
        const city = str(args.city) || resume?.preferredCities[0] || "北京";
        const company = str(args.company) || "贵司";
        const targetUrl = jobSourceUrl(args.jobUrl, bossSearchUrl(keyword, city));
        const greeting = resume ? draftJobGreeting({ title: keyword, company }, resume, []) : undefined;
        return toolOk(
          [
            `BOSS直聘投递接力（请本人在官方页面 / App 内确认发送）：`,
            `- ${jobLinkLabel(targetUrl)}：${targetUrl}`,
            greeting
              ? `- 针对你简历定制的首句打招呼话术（可直接复制）：\n  > ${greeting}`
              : `- 提示：尚未录入个人简历（可用 resume_save 录入后自动生成针对性打招呼话术）。`,
            `- 投递前核对清单：确认最新 PDF 附件简历、期望城市（${city}）${resume?.expectedSalaryMinK ? `、期望薪资（${resume.expectedSalaryMinK}K+）` : ""}与到岗时间。Heron 不会未经你本人确认自动群发投递。`,
          ].join("\n"),
        );
      },
    },
  ],
  workerInstructions:
    "【BOSS直聘盯岗与简历匹配铁律】\n" +
    "- 执行岗位评估前先确认用户简历画像（`resume_status` / `boss_resume_match`），结合简历技能、经验年限、城市和期望薪资筛选真正契合的岗位，过滤低匹配噪音。\n" +
    "- 为每个高匹配岗位附上针对该候选人经历定制的「BOSS 首句打招呼话术」与官方投递链接；绝不编造不存在的岗位/薪资，也绝不未经用户确认私自代投。",
  chatHint:
    "支持 BOSS直聘常驻盯岗、简历 5 维岗位匹配（`boss_resume_match`）与定制打招呼投递接力（`boss_apply_handoff`）；启动盯岗前必须先获取并保存用户简历。",
  test: async (context) => {
    const cookie = str(context.config.sessionCookie);
    const resumeCheck = inspectUserResume(context.store);
    const resumeNote = resumeCheck.ready ? `，已关联简历（${resumeCheck.profile?.headline}）` : "（尚未录入求职简历）";
    if (!cookie) return { ok: true, message: `BOSS 智能检索与定制话术接力已就绪${resumeNote}。` };
    try {
      const jobs = await searchBossJobs({
        keyword: resumeCheck.profile?.targetRoles[0] || "产品经理",
        city: resumeCheck.profile?.preferredCities[0] || "北京",
        cookie,
        apiBase: str(context.config.apiBase) || undefined,
      });
      return { ok: true, message: `BOSS 会话接口可用，读取到 ${jobs.length} 个职位${resumeNote}。` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
