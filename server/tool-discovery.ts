import type { AgentTool } from "./harness.js";
import type { ChatMessage, WorkerToolSpec } from "./types.js";
import { visibleTools, type ToolStage } from "./tool-stage.js";

// Visibility only. The catalog is built from this turn's final chat tools,
// never from the global plugin registry, and never supplies an executor.
export interface DiscoveryContext {
  /** Dedicated Office requests already project a set of app-specific operations. */
  keepOffice?: boolean;
  /** Preserve a stable domain prefix inside a live, already scoped workbench. */
  workbench?: () => boolean;
  history?: readonly ChatMessage[];
  pluginName(id: string): string | undefined;
  keywords?(owner: string, key: string): string | undefined;
  live(name: string, owner: string): boolean;
  hints(names: string[]): string[];
}

const FIRST = 12;
const PAGE = 6;
const SEARCH = "tool_search";
// These bigrams alone say little about the domain. Keep explicit phrases
// (e.g. 在线表格), exact names and deliberate catalog searches intact.
const weakTerms = new Set(["在线","本地","内容","一个","一下","我的","查看","帮我","这份","同一",
  "查询","公开","数据","服务","当前","时间","建议","最新","信息","结果","只读","给出","要求","验证","日期","记录","支持","来源"]);
const common = ["list_sources","list_files","read_file","write_file","update_profile"];
// An elliptical follow-up can reuse the last turn's read operations.
// Never replay arguments, answers or side effects as retrieval metadata.
const continuation = /(?:呢(?:[?？。！!，,\s]|$)|同一|同样|刚才|上(?:次|个|一)|前(?:面|者|一个)|后者|再(?:查|看|找|算)|继续|那(?:个|份|条|家|封|么|里|边)|另一个|也查|相比|合计|(?:比对|对照|再看|核对).{0,10}(?:\d+月|同月|上月|下月)|\b(?:what about|how about|same|earlier|previous|again)\b)/i;
const aliases: Record<string, string> = {
  list_sources: "信息源 订阅 RSS webhook",
  list_monitors: "监控列表 关注任务 哪些监控 绑定关系 监控状态 启用 暂停",
  feishu_status: "飞书连接 飞书是否 飞书传输 飞书状态 feishu_status",
  create_monitor: "监控 关注 订阅 跟踪 提醒 来源 rss webhook",
  weekly_digest: "每周 周报",
  daily_digest: "日报 每日简报",
  usage_report: "用量统计 费用 令牌消耗 token 成本",
  schedule_task: "定时 每天 每周 每月 每日 周期",
  create_task: "后台任务",
  list_tasks: "任务进度",
  update_profile: "记住 偏好 画像",
};

function tokens(text: string) {
  const words = new Set<string>();
  for (const [word] of text.toLowerCase().matchAll(/[a-z0-9]+|[\p{Script=Han}]+/gu)) {
    if (/^[a-z0-9]/.test(word)) {
      if (word.length > 1) words.add(word);
    } else {
      for (let i = 1; i < word.length; i++) words.add(word.slice(i - 1, i + 1));
    }
  }
  return words;
}

export function discoverTools(tools: AgentTool<any>[], specs: WorkerToolSpec[], input: string,
  context: DiscoveryContext, base?: ToolStage) {
  if (tools.length <= FIRST + PAGE || tools.some(t => t.name === SEARCH)) return;
  const byName = new Map(specs.map(s => [s.name, s]));
  const history = context.history ?? [];
  const previous = history.at(-1);
  const recentReads = new Set<string>();
  const recap = previous?.role === "assistant" && /不(?:再|用|做|要)?(?:联网|查询|检索|查新|上网|新检索)|别(?:再)?(?:联网|查|上网)|只(?:用|依据|根据|基于)(?:已有|此前|之前|前面|先前|上轮)/.test(input);
  // Relational phrases may refer past an intervening topic. Never copy
  // arguments or infer permissions from the history. The current grant wins.
  const referring = /之前|刚才|原先|最初|同一|同样|此前|先前|上次|仍在|还是那|那个|那里|那边|原定|沿用|回到|earlier|previous/i.test(input);
  if (previous?.role === "assistant" && input.length <= 240 && (recap || referring || continuation.test(input.trim()))) {
    const turns = recap || referring ? history.slice(-12).reverse() : [previous];
    for (const turn of turns) {
      if (turn.sessionId !== previous.sessionId || turn.role !== "assistant") continue;
      for (const call of [...(turn.tools ?? [])].reverse()) {
        const key = call.name === "fetch_url" ? "web_fetch" : call.name;
        if (call.status === "done" && byName.get(key)?.risk === "read" && !common.includes(key)) recentReads.add(key);
        if (recentReads.size === 4) break;
      }
      if (recentReads.size === 4) break;
    }
  }
  const catalog = tools.map(t => {
    const name = t.name === "fetch_url" ? "web_fetch" : t.name;
    const owner = byName.get(name)?.pluginId;
    const plugin = owner && context.pluginName(owner);
    const terms = owner ? context.keywords?.(owner,name) : Object.hasOwn(aliases,t.name) ? aliases[t.name] : "";
    const tags = typeof terms === "string" ? terms.toLowerCase().slice(0,280) : "";
    return {
      name: t.name, key: name, owner,
      label: [plugin, t.label].filter(Boolean).join(" · ").slice(0, 90),
      live: () => !owner || context.live(name, owner),
      tags: tags.split(" ").filter(Boolean),
      terms: tokens([t.name, name, owner, plugin, t.label, tags].join(" ")),
      detail: tokens(t.description.slice(0, 280)),
    };
  });
  const lookup = new Map(catalog.map(row => [row.name, row]));
  const live = (name: string) => name === SEARCH ||
    (lookup.get(name)?.live() === true && (!base?.live || base.live(name)));
  // Rank local metadata only. Exact names win, and paginated '*' covers
  // plugins with unfamiliar terminology, including user-installed tools.
  function matches(query: string, automatic = false) {
    const q = query.trim().toLowerCase();
    const words = tokens(q);
    if (automatic) for (const word of weakTerms) words.delete(word);
    const exact = new Set(q.match(/[a-z0-9_]+/g));
    // A title can identify a cloud artifact without naming its application.
    const titled = automatic && /《[^《》\r\n]{1,100}》/.test(q);
    if (context.workbench && !context.workbench()) return [];
    const candidates = visibleTools(catalog, base).filter(row => row.live());
    if (!automatic) {
      const named = candidates.find(row => row.name.toLowerCase() === q || row.key.toLowerCase() === q);
      if (named) return [named];
    }
    const ranked = candidates.map(row => {
      let score = q === "*" ? 1 : 0;
      const named = exact.has(row.name.toLowerCase()) || exact.has(row.key.toLowerCase());
      if (named) score += 1000;
      if (automatic && recentReads.has(row.key)) score += 65;
      if (row.owner && exact.has(row.owner.toLowerCase())) score += 60;
      const phrase = row.key === "read_file" && /\.(?:md|txt|csv|json|pdf|docx)\b/i.test(query) || row.tags.some(tag => /^[a-z0-9_]+$/.test(tag) ? exact.has(tag) : q.includes(tag));
      if (phrase) score += 80;
      if (titled && row.key === "office_search") score += 45;
      if (q && row.label.toLowerCase().includes(q)) score += 24;
      for (const word of words) {
        if (row.terms.has(word)) score += 10;
        else if (!automatic && row.detail.has(word)) score++;
      }
      return {row, score, direct:named || phrase || (automatic && recentReads.has(row.key))};
    }).filter(hit => hit.score > 0).sort((a,b) => b.score - a.score);
    if (automatic && !base && !context.keepOffice && q.length >= 40 && ranked.some(h=>h.direct)) {
      // In a long brief, a single bigram like “评论” matches unrelated
      // editors. Only keep a weak match if another term corroborates it.
      const relevant = ranked.filter(h=>h.direct || h.score>=20);
      if (relevant.length <= FIRST) return relevant.map(h=>h.row);
    }
    if (!automatic || ranked.length <= FIRST) return ranked.map(hit => hit.row);
    // Broad plugin labels can match dozens of sibling operations. Give
    // other matched domains a chance before filling the remaining slots.
    const counts = new Map<string,number>();
    const primary: typeof catalog = [], remaining: typeof catalog = [];
    for (const {row,direct} of ranked) {
      const group = row.owner ?? row.name;
      const n = counts.get(group) ?? 0;
      counts.set(group, n + 1);
      if (n < 3 || direct) primary.push(row);
      else remaining.push(row);
    }
    return primary.concat(remaining);
  }

  const first = context.workbench ? [] : matches(input.slice(0, 4000), true);
  const explicitChat = /不(?:要|用|得|必)?(?:保存|写入|落盘)|仅在聊天|只在聊天/.test(input);
  const actionText = input.replace(/不(?:要|用|得|必)?(?:保存|写入|落盘)/g,"");
  const recapOnly = recap && !base && !context.keepOffice &&
    !/创建|写入|保存|导出|编辑|监控|定时|提醒|读取|本地|打开|工作区|更新|修改/.test(actionText);
  const initial = new Set(first.filter(row=>!recapOnly || recentReads.has(row.key) || input.includes(row.name))
    .slice(0,FIRST).map(row => row.name));
  for (const name of common) {
    if (initial.size < FIRST && lookup.has(name) && !base?.deferred.has(name)) initial.add(name);
  }
  // Keep the shared read prefix even on a summary. Dropping every schema
  // for one turn also loses reuse of the history following that prefix.
  if (explicitChat && !base && !context.keepOffice) {
    initial.delete("write_file");
    initial.delete("update_profile");
  }
  if (context.keepOffice) {
    for (const row of catalog) {
      if (row.owner?.startsWith("office_") && !base?.deferred.has(row.name)) initial.add(row.name);
    }
  }
  if (context.workbench) {
    // Retain every domain tool and role control. Only the large collection
    // of Office definitions is deferred, with no new executor or grant.
    const office = catalog.filter(row => row.owner?.startsWith("office_"));
    if (base || office.length < FIRST + PAGE) return;
    initial.clear();
    for (const row of catalog) if (!row.owner?.startsWith("office_")) initial.add(row.name);
  }
  // Keep the original prefix stable. A search can only append names from
  // the existing grant; the Office/source prerequisite still wins.
  const added = new Map<string,number>();
  const stage: ToolStage = {
    discovery: true,
    // Preserve the existing Office/source stage traces. Discovery alone
    // only needs a separate event when the visible names actually change.
    traceInitial: !!base,
    active: context.workbench ?? base?.active,
    live,
    deferred: new Set(catalog.filter(row => !initial.has(row.name)).map(row => row.name)),
    available: name => base?.deferred.has(name)
      ? base.available(name) && (added.has(name) || !!context.keepOffice && !!lookup.get(name)?.owner?.startsWith("office_"))
      : added.has(name),
    order: name => added.get(name) ?? Infinity,
    denial: "本次请求未提供此工具。请先完成所需的查找或创建，或用 tool_search 检索。下一步仅调用实际列出的工具。",
  };
  const search: AgentTool<{query:string;page?:number}> = {
    name: SEARCH, label: "查找可用工具",
    description: "按插件、操作关键词或准确工具名查找并加载工具。用 * 只浏览目录。每页 6 项，下一步才能调用。搜索不会执行业务操作。",
    parameters: {
      type: "object", additionalProperties: false, required: ["query"],
      properties: {query: {type: "string", minLength: 1, maxLength: 160}, page: {type: "integer", minimum: 1}},
    },
    execute(_id, {query, page = 1}) {
      const browse = query.trim() === "*";
      const hits = matches(query);
      const slice = hits.slice((page-1)*PAGE, page*PAGE);
      if (!browse) for (const {name} of slice) if (!initial.has(name) && !added.has(name)) added.set(name, added.size);
      const text = slice.length
        ? [`第 ${page}/${Math.ceil(hits.length/PAGE)} 页。` + (browse ? "按工具名再次搜索以加载。" : "下一步可用，以实际工具列表为准。"),
           ...slice.map(row => row.name + " · " + row.label)].join("\n")
        : "本页没有匹配项。换用插件名、简短关键词或 * 从第 1 页浏览。";
      return {content: [{type: "text", text}]};
    },
  };
  const hints = context.workbench ? [] : context.hints(catalog.filter(row => initial.has(row.name) && row.owner).map(row => row.key));
  // A common leading schema sequence can be reused by the provider even
  // when this turn's domains differ. Never reorder later search results.
  const ordered = [search,...tools.filter(t=>common.includes(t.name)),...tools.filter(t=>!common.includes(t.name))];
  return {stage, search, hints, initial, ordered};
}
