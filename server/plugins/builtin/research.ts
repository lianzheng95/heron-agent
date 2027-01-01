import { accessOnly, probeAccess } from "../access-probe.js";
import type { PluginManifest, PluginToolContext, ToolExecutionResult } from "../types.js";
import { fetchWithSafeRedirects, readBoundedResponseText, str } from "../http-kit.js";
import { USER_AGENT } from "../../version.js";

function githubToken({config,store}:PluginToolContext){
  return str(config.githubToken) || str(store.config.plugins?.github?.config?.token) || str(process.env.GITHUB_TOKEN);
}

function text(body:string,isError=false):ToolExecutionResult{
  return {content:[{type:"text",text:body}],isError};
}

async function runGithubSearch(context:PluginToolContext, args:Record<string,unknown>){
  const repo=context.codeRepository;
  const token=githubToken(context);
  const probe = probeAccess(args.accessOnly, "GitHub 代码搜索", token ? [] : ["GitHub Token"]);
  if (probe) return probe;
  if (!token) {
    return text("GITHUB_TOKEN 未配置，无法搜索代码；可在「插件 → 引用与代码检索 / GitHub」中填写 Token（或设置环境变量 GITHUB_TOKEN），或用 web_fetch 检查论文页链接。", true);
  }
  const query = String(args.query ?? "").trim();
  if (!query) return text("缺少 query", true);
  const limit = Math.max(1, Math.min(10, Number(args.limit) || 5));
  const { response } = await fetchWithSafeRedirects(
    `https://api.github.com/search/code?q=${encodeURIComponent(query)}&per_page=${limit}`,
    {
      timeoutMs: 20_000,
      providerLabel: "GitHub",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": USER_AGENT,
      },
    },
  );
  if (!response.ok) return text(`GitHub HTTP ${response.status}`, true);
  const { text: rawBody } = await readBoundedResponseText(response, 2_000_000);
  const data = JSON.parse(rawBody) as {
    items?: Array<{ repository?: { full_name?: string }; path?: string; html_url?: string }>;
  };
  if(repo&&data.items?.some(item=>item.repository?.full_name?.toLowerCase()!==repo))
    return text("GitHub 返回了无法确认仓库归属的结果，已停止展示。",true);
  const lines = (data.items ?? []).map(
    (item) => `${item.repository?.full_name ?? "?"} · ${item.path ?? "?"}\n${item.html_url ?? ""}`,
  );
  const scope=repo&&lines.length?"检索仓库 https://github.com/"+repo+"\n":"";
  return text(scope+(lines.join("\n\n") || "没有结果"));
}

/** Read-only research helpers used by paper/project monitoring. */
export const researchPlugin: PluginManifest = {
  id: "research",
  name: "GitHub 代码检索",
  description: "搜索 GitHub 代码，查找论文或项目的开源实现。",
  icon: "🔬",
  category: "capability",
  version: "1.0.0",
  defaultEnabled: true,
  value: "按论文标题或方法名称查找相关代码。",
  setupHint: "GitHub 代码搜索需配置 GitHub Token（也会自动复用「GitHub 仓库动态」插件里的 Token 或环境变量 GITHUB_TOKEN）。",
  fields: [
    {
      key: "githubToken",
      label: "GitHub Token（可选）",
      type: "password",
      secret: true,
      placeholder: "ghp_... / github_pat_...",
      hint: "用于 github_search_code；留空时会依次复用 GitHub 插件 Token 或环境变量 GITHUB_TOKEN。",
    },
  ],
  test: async context => {
    const hasToken = !!githubToken(context);
    return {
      ok: hasToken,
      message: hasToken
        ? "GitHub 代码搜索已配置。"
        : "GitHub 代码搜索尚未配置 Token（可在此填写或在 GitHub 插件中配置）。",
    };
  },
  tools: [
    {
      name: "github_search_code",
      keywords: "开源实现 代码检索 源码",
      execute: runGithubSearch,
      label: "搜索 GitHub 代码",
      description:
        "Search GitHub code for a paper/project. Requires GITHUB_TOKEN in the control plane; if unavailable, use web_fetch on the paper page instead.",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          accessOnly,
          query: { type: "string", description: "Search query, e.g. paper title or method name" },
          limit: { type: "number", description: "Max results, default 5" },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  ],
  chatHint: "可以搜索 GitHub 代码。",
};
