/**
 * 脉脉职位/内推订阅、简历 5 维匹配与同行/HR 破冰私信接力.
 *
 * Requires obtaining the user's resume (`memory/RESUME.md`) before launching
 * an always-on job/referral monitor. Supports:
 * 1. BYO JSON endpoint (`apiUrl` + optional Bearer `apiToken`)
 * 2. Browser `sessionCookie` querying Maimai's web search JSON endpoint (with honest fallback on anti-bot)
 * 3. Resume-driven official search matrix & personalized Maimai referral/HR outreach draft.
 */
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
  buildSourceItem,
  checkedPostings,
  clampInt,
  handoffRoles,
  isWithinClockWindow,
  jobLinkLabel,
  jobResponse,
  jobSourceUrl,
  monitorHandoff,
  maimaiSearchUrl,
  parseClock,
  pluginRequestText,
  shanghaiDay,
  str,
  toolFail,
  toolOk,
  type JobPosting,
} from "./life/kit.js";

type MaimaiBrowserSearch = (keyword: string, city: string) => Promise<JobPosting[]>;
// Only the search tool may use a host-bound browser. No profile path in tool arguments.
const browserSearches = new WeakMap<Store, MaimaiBrowserSearch>();
export function bindMaimaiSearch(store: Store, search: MaimaiBrowserSearch): void {
  browserSearches.set(store, search);
}

async function readMaimaiFeed(
  url: string,
  token: string,
  keyword: string,
  fetchImpl?: typeof fetch,
): Promise<JobPosting[]> {
  const { text } = await pluginRequestText(url, {
    providerLabel: "脉脉职位接口",
    headers: {
      accept: "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    fetchImpl,
    skipPublicUrlCheck: Boolean(fetchImpl),
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("脉脉职位接口返回了无法解析的 JSON。");
  }
  const root = jobResponse(Array.isArray(parsed) ? { jobs: parsed } : parsed);
  const rows = Array.isArray(root.jobs) ? root.jobs : root.items;
  if (!Array.isArray(rows)) throw Error("脉脉职位接口未返回可识别的职位列表。");
  const jobs: JobPosting[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const title = str(item.title) || str(item.jobName) || str(item.position);
    if (!title) continue;
    const tags = Array.isArray(item.tags ?? item.skills)
      ? ((item.tags ?? item.skills) as unknown[]).map((x) => str(x)).filter(Boolean)
      : [];
    jobs.push({
      id: str(item.id) || `${title}:${str(item.company ?? item.companyName)}`,
      title,
      company: str(item.company ?? item.companyName) || "未知公司",
      location: str(item.location) || str(item.city) || "地点未提供",
      salary: str(item.salary) || undefined,
      url: jobSourceUrl(item.url, maimaiSearchUrl(keyword)),
      source: "maimai",
      tags,
      description: str(item.description ?? item.detail) || undefined,
      publishedAt: str(item.publishedAt ?? item.createdAt) || undefined,
    });
  }
  return checkedPostings(rows, jobs);
}

async function searchMaimaiWithCookie(
  keyword: string,
  city: string,
  cookie: string,
  fetchImpl?: typeof fetch,
): Promise<JobPosting[]> {
  const query = [keyword, city].filter(Boolean).join(" ");
  const url = `https://maimai.cn/sdk/web/search/v2?query=${encodeURIComponent(query)}&type=job&page=0&count=20`;
  const { text } = await pluginRequestText(url, {
    providerLabel: "脉脉网页会话",
    headers: {
      accept: "application/json, text/plain, */*",
      cookie,
      referer: maimaiSearchUrl(query),
      "x-requested-with": "XMLHttpRequest",
    },
    fetchImpl,
    skipPublicUrlCheck: Boolean(fetchImpl),
  });
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("脉脉网页接口未返回 JSON（可能 Cookie 已过期或触发登录校验）。");
  }
  const root = jobResponse(parsed);
  const data = root.data == null ? root : jobResponse(root.data);
  const list = Array.isArray(data.jobs)
    ? data.jobs
    : Array.isArray(data.list)
      ? data.list
      : Array.isArray(data.items)
        ? data.items
        : undefined;
  if (!list) throw new Error("脉脉网页未返回可识别的职位列表。");
  const jobs: JobPosting[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const raw = ((entry as Record<string, unknown>).job ?? entry) as Record<string, unknown>;
    const title = str(raw.position) || str(raw.title) || str(raw.job_name);
    if (!title) continue;
    const id = str(raw.jid ?? raw.ejid ?? raw.id) || `${title}:${str(raw.company)}`;
    const tags = Array.isArray(raw.tags) ? (raw.tags as unknown[]).map((x) => str(x)).filter(Boolean) : [];
    jobs.push({
      id,
      title,
      company: str(raw.company ?? raw.company_name) || "脉脉招聘企业",
      location: str(raw.city) || str(raw.location) || str(raw.province) || "地点未提供",
      salary: str(raw.salary ?? raw.salary_str) || undefined,
      url: jobSourceUrl(raw.url, maimaiSearchUrl(`${title} ${str(raw.company)}`)),
      source: "maimai",
      tags,
      description: str(raw.description) || undefined,
    });
  }
  return checkedPostings(list, jobs);
}

function buildMaimaiMatchedItems(
  jobs: JobPosting[],
  resume: StructuredResumeProfile | undefined,
  minMatchScore: number,
): ReturnType<typeof buildSourceItem>[] {
  if (resume) {
    const matched = jobs
      .map((j) => scoreJobAgainstResume(j, resume))
      .filter((m) => m.score >= minMatchScore)
      .sort((a, b) => b.score - a.score);
    return matched.slice(0, 10).map((m) =>
      buildSourceItem({
        externalId: `maimai:${m.job.id}`,
        title: `【脉脉高匹配机会 · ${m.score}分】${m.job.title} · ${m.job.company} · ${m.job.location}${m.job.salary ? ` · ${m.job.salary}` : ""}`,
        url: m.job.url,
        abstract: [
          `简历匹配度：**${m.score}/100（${m.grade}）**`,
          `公司与地点：${m.job.company} · ${m.job.location}${m.job.salary ? ` · 薪资 ${m.job.salary}` : ""}`,
          m.matchedReasons.length ? `匹配亮点：${m.matchedReasons.join("；")}` : "",
          m.gapNotes.length ? `留意事项：${m.gapNotes.join("；")}` : "",
          `定制脉脉内推 / HR 破冰私信（可直接复制）：\n${m.greetingDraft}`,
          `${jobLinkLabel(m.job.url)}：${m.job.url}`,
          "投递与沟通需本人在官方渠道确认。",
        ]
          .filter(Boolean)
          .join("\n"),
        publishedAt: m.job.publishedAt ?? new Date().toISOString(),
      }),
    );
  }
  return jobs.slice(0, 10).map((job) =>
    buildSourceItem({
      externalId: `maimai:${job.id}`,
      title: `[脉脉职位] ${job.title} · ${job.company} · ${job.location}${job.salary ? ` · ${job.salary}` : ""}`,
      url: job.url,
      abstract: `${jobLinkLabel(job.url)}。投递与沟通需本人在官方渠道确认。`,
      publishedAt: job.publishedAt ?? new Date().toISOString(),
    }),
  );
}

export async function fetchMaimaiSource(
  source: Source,
  config: Record<string, unknown>,
  store?: Store,
  fetchImpl?: typeof fetch,
): Promise<ReturnType<typeof buildSourceItem>[]> {
  const resumeCheck = store ? inspectUserResume(store) : undefined;
  const resume = resumeCheck?.profile;
  const keyword = str(source.config.keyword) || resume?.targetRoles[0] || "";
  if (!keyword) throw new Error("脉脉订阅缺少关键词。");
  const city = str(source.config.city) || resume?.preferredCities[0] || "北京";
  const apiUrl = str(source.config.feedUrl) || str(config.apiUrl);
  const cookie = str(config.sessionCookie);
  const mode = str(source.config.mode) || "smart";
  const minMatchScore = clampInt(source.config.minMatchScore, 55, 0, 95);

  if (mode === "api" || (mode === "smart" && apiUrl)) {
    if (!apiUrl) throw new Error("脉脉 API 模式需要先在插件设置里填写 apiUrl。");
    const jobs = await readMaimaiFeed(apiUrl, str(config.apiToken), keyword, fetchImpl);
    return buildMaimaiMatchedItems(jobs, resume, minMatchScore);
  }

  let availability = mode === "handoff" ? "本次使用手动检索。" : "未配置登录态或接口。";
  if (mode === "smart" && cookie) {
    try {
      const jobs = await searchMaimaiWithCookie(keyword, city, cookie, fetchImpl);
      if (jobs.length > 0) {
        return buildMaimaiMatchedItems(jobs, resume, minMatchScore);
      }
      availability = "脉脉本次未读到匹配职位。";
    } catch {
      availability = "脉脉本次读取失败，无法确认是否有匹配职位。";
    }
  }

  if (mode === "handoff") {
    const remindAt = parseClock(source.config.remindTime, "10:30");
    if (!isWithinClockWindow(new Date(), remindAt.text, 45)) return [];
  }

  const queryWithCity = `${keyword} ${city}`.trim();
  const greeting = resume ? draftJobGreeting({ title: keyword, company: "贵团队" }, resume, []) : undefined;

  return [
    buildSourceItem({
      externalId: `maimai-handoff:${shanghaiDay()}:${keyword}:${city}`,
      title: resume
        ? `【脉脉简历定制盯岗/内推】${keyword} · ${city}（含同行内推破冰话术）`
        : `[脉脉搜索] ${keyword}`,
      url: maimaiSearchUrl(queryWithCity),
      abstract: [
        resume ? `候选人画像：${resume.headline}` : `今天可以看看脉脉上的「${keyword}」机会或人脉。`,
        availability + "仅提供检索入口，没有实时岗位明细。",
        `脉脉职位检索：${maimaiSearchUrl(queryWithCity)}`,
        `脉脉实名动态内推检索：${maimaiSearchUrl(`${keyword} 内推 ${city}`)}`,
        greeting ? `破冰私信草稿：\n${greeting}` : "",
        "投递与沟通需本人在官方渠道确认。",
      ]
        .filter(Boolean)
        .join("\n"),
      publishedAt: new Date().toISOString(),
    }),
  ];
}

export const maimaiPlugin: PluginManifest = {
  id: "maimai",
  name: "脉脉智能盯岗与内推匹配接力",
  access:{aliases:["脉脉"],anyOf:["sessionCookie","apiUrl"]},
  description:
    "结合用户求职简历（RESUME.md）常驻追踪脉脉职位与同行内推机会，输出 5 维匹配度评分、定制内推破冰私信与官方沟通接力。",
  icon: "🤝",
  category: "source",
  version: "1.0.6",
  defaultEnabled: true,
  value: "兼顾脉脉公开招聘与部门员工内推动态，按你的简历自动提炼高契合机会并写好得体的同行内推破冰话术。",
  setupHint:
    "开启常驻盯岗前请先在对话中上传或粘贴简历；支持免配置定制内推检索、浏览器 Cookie 会话读取或自建 JSON 接口（apiUrl）。",
  fields: [
    { key: "apiUrl", label: "自建脉脉职位 JSON 接口（可选）", type: "url", placeholder: "https://your-proxy.example.com/maimai/jobs" },
    { key: "apiToken", label: "接口 Token（可选）", type: "password", secret: true },
    { key: "sessionCookie", label: "脉脉网页版登录 Cookie（可选，用于尝试读取网页职位流）", type: "password", secret: true },
  ],
  source: {
    types: ["maimai"],
    label: "脉脉职位与内推盯岗",
    description: "基于用户简历常驻追踪脉脉岗位与部门直招内推，自动过滤低相关岗位并生成破冰私信。",
    observe: "poll",
    sourceFields: [
      { key: "keyword", label: "关键词（职位/方向/技术栈）", type: "text", required: true, placeholder: "大模型 产品" },
      { key: "city", label: "目标城市", type: "text", default: "北京" },
      {
        key: "mode",
        label: "盯岗模式",
        type: "select",
        default: "smart",
        options: [
          { value: "smart", label: "智能简历匹配（优先接口/Cookie打分，缺省生成内推检索与破冰话术）" },
          { value: "handoff", label: "每日定时搜索接力（免配置）" },
          { value: "api", label: "强制自建接口（需 apiUrl）" },
        ],
      },
      { key: "minMatchScore", label: "最低简历匹配分（0-95）", type: "number", default: 55, min: 0, max: 95 },
      { key: "feedUrl", label: "单源专属 JSON 地址（可选）", type: "url" },
      { key: "remindTime", label: "提醒时间（HH:MM）", type: "text", default: "10:30", placeholder: "10:30" },
    ],
    fetch: ({ source, config, store }) => fetchMaimaiSource(source, config, store),
  },
  tools: [
    {
      name: "maimai_search",
      keywords: "脉脉 maimai",
      label: "搜索脉脉职位与内推",
      description:
        "Read job IDs, employers, links and available requirements from Maimai without a resume. Report missing fields explicitly. A listing is not proof of an employee referral. Do not delegate a second lookup to a background task.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string" },
          city: { type: "string", description: "Optional target city" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const keyword = str(args.keyword);
        if (!keyword) return toolFail("需要提供关键词。");
        const city = str(args.city) || "北京";
        const apiUrl = str(context.config.apiUrl);
        const cookie = str(context.config.sessionCookie);
        let availability="当前未配置脉脉登录态或接口，未拉取实时职位或人脉。";

        const browserSearch = browserSearches.get(context.store);
        if (browserSearch || apiUrl || cookie) {
          availability="脉脉本次未读到匹配职位。";
          try {
            const jobs = browserSearch
              ? await browserSearch(keyword, city)
              : apiUrl
                ? await readMaimaiFeed(apiUrl, str(context.config.apiToken), keyword)
                : await searchMaimaiWithCookie(keyword, city, cookie);
            if (browserSearch && !jobs.length) return toolFail('maimai_no_jobs');
            if (jobs.length > 0) {
              context.onStructuredRead?.({kind:"maimai",keyword,city,jobs:jobs.slice(0,15)});
              return toolOk(
                jobs
                  .slice(0, 15)
                  .map((job) => `- ${job.title} · ${job.company} · ${job.location}${job.salary ? ` · ${job.salary}` : ""} · 职位 ID ${job.id}\n  ${jobLinkLabel(job.url)}：${job.url}${job.tags.length?`\n  职位标签 ${job.tags.join("、")}`:""}${job.description?`\n  岗位要求摘录 ${JSON.stringify(job.description)}`:""}`)
                  .join("\n"),
              );
            }
          } catch (error) {
            if (browserSearch || apiUrl) return toolFail(error instanceof Error ? error.message : String(error));
            availability="脉脉本次读取失败，无法确认是否有匹配职位。";
          }
        }
        return toolOk(
          `脉脉职位搜索「${keyword} · ${city}」：${maimaiSearchUrl(`${keyword} ${city}`)}\n` +
            `脉脉部门内推搜索：${maimaiSearchUrl(`${keyword} 内推 ${city}`)}\n\n` +
            availability+"以上链接仅供手动检索。",
        );
      },
    },
    {
      name: "maimai_resume_match",
      label: "脉脉岗位/内推简历深度匹配",
      description:
        "Match Maimai job & referral opportunities against the user's saved resume (`RESUME.md`). Fails with a clear prompt if the user has not provided their resume yet.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Optional role/skill keyword" },
          city: { type: "string", description: "Optional target city" },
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
        const apiUrl = str(context.config.apiUrl);
        const cookie = str(context.config.sessionCookie);
        const handoff = !cookie && !apiUrl && !str(args.keyword)
          ? monitorHandoff(context, "maimai", str(args.city), resume) : undefined;
        if (handoff && "error" in handoff) return toolFail(handoff.error);
        const city = handoff?.city || str(args.city) || resume.preferredCities[0] || "北京";
        let availability="当前未配置脉脉登录态或接口，未拉取实时职位或人脉。";

        if (apiUrl || cookie) {
          availability="脉脉本次未读到匹配职位。";
          try {
            const jobs = apiUrl
              ? await readMaimaiFeed(apiUrl, str(context.config.apiToken), keyword)
              : await searchMaimaiWithCookie(keyword, city, cookie);
            if (jobs.length > 0) {
              const matched = jobs
                .map((j) => scoreJobAgainstResume(j, resume))
                .sort((a, b) => b.score - a.score)
                .slice(0, 10);
              return toolOk(
                `脉脉 × 个人简历（${resume.headline}）5 维精准匹配清单：\n\n` +
                  matched.map((m, idx) => formatMatchedJobMarkdown(m, idx)).join("\n\n"),
              );
            }
          } catch {
            availability="脉脉本次读取失败，无法确认是否有匹配职位。";
          }
        }

        const requested = handoff?.keyword || str(args.keyword);
        const roleQueries = handoffRoles(requested, resume.targetRoles);
        const blocks = roleQueries.map((role) => {
          const company = requested ? "贵团队" : `${city}业务团队`;
          const greeting = draftJobGreeting({ title: role, company }, resume, []);
          return (
            `### 方向：「${role}」（${city}）\n` +
            `- 脉脉岗位检索：${maimaiSearchUrl(`${role} ${city}`)}\n` +
            `- 脉脉同行直招/内推帖检索：${maimaiSearchUrl(`${role} 内推 ${city}`)}\n` +
            `- 定制脉脉内推破冰话术：\n  > ${greeting}`
          );
        });
        const intro = requested ? "投递与沟通需本人在官方渠道确认。" :
          `已基于你的简历（${resume.headline}）生成脉脉岗位+内推检索矩阵与破冰私信：`;
        return toolOk(availability + "以下仅提供官方检索入口和话术草稿，未联系任何人。\n\n" + intro + "\n\n" + blocks.join("\n\n"));
      },
    },
    {
      name: "maimai_outreach_handoff",
      label: "生成脉脉定制内推/沟通接力",
      description:
        "Generate official Maimai job/referral links and a resume-tailored outreach message for HR or peer referral. User sends manually.",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string" },
          city: { type: "string" },
          company: { type: "string" },
        },
        additionalProperties: false,
      },
      execute: (context, args) => {
        const resume = inspectUserResume(context.store).profile;
        const keyword = str(args.keyword) || resume?.targetRoles[0] || "目标职位";
        const city = str(args.city) || resume?.preferredCities[0] || "北京";
        const company = str(args.company) || "贵司团队";
        const url = maimaiSearchUrl(`${keyword} ${company !== "贵司团队" ? company : city}`);
        const greeting = resume ? draftJobGreeting({ title: keyword, company }, resume, []) : undefined;
        return toolOk(
          [
            `脉脉内推 / HR 沟通接力（请本人发送）：`,
            `- ${jobLinkLabel(url)}：${url}`,
            greeting
              ? `- 针对你简历定制的内推/HR 破冰私信（可直接复制）：\n  > ${greeting}`
              : `- 提示：录入简历（resume_save）后可自动生成针对你技术栈与项目亮点的定制内推话术。`,
            `- 建议：优先联系带「直招/急招/部门负责人」标识的实名脉脉动态，附上 PDF 简历，Heron 绝不自动群发消息。`,
          ].join("\n"),
        );
      },
    },
  ],
  workerInstructions:
    "【脉脉盯岗与内推匹配铁律】\n" +
    "- 结合用户简历（`resume_status` / `maimai_resume_match`）筛选高匹配度岗位，并为每条机会生成得体的同行内推或 HR 破冰私信。\n" +
    "- 不编造人脉、职位或薪资，不自动加好友或群发私信，所有沟通由用户本人确认完成。",
  chatHint:
    "支持脉脉职位与同行内推常驻盯岗、简历 5 维匹配（`maimai_resume_match`）及定制内推破冰话术（`maimai_outreach_handoff`）；启动盯岗前必须先获取并保存用户简历。",
  test: async (context) => {
    const apiUrl = str(context.config.apiUrl);
    const resumeCheck = inspectUserResume(context.store);
    const resumeNote = resumeCheck.ready ? `，已关联简历（${resumeCheck.profile?.headline}）` : "（尚未录入求职简历）";
    if (!apiUrl) return { ok: true, message: `脉脉智能检索与定制内推话术接力已就绪${resumeNote}。` };
    try {
      const jobs = await readMaimaiFeed(apiUrl, str(context.config.apiToken), "产品");
      return { ok: true, message: `脉脉职位接口可用，返回 ${jobs.length} 条${resumeNote}。` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
