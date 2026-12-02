import type { PluginManifest } from "../types.js";

/** Read-only research helpers used by paper/project monitoring. */
export const researchPlugin: PluginManifest = {
  id: "research",
  name: "引用与代码检索",
  description: "Semantic Scholar 引用数据与 GitHub 代码搜索，用于判断论文影响力和是否有开源实现。",
  icon: "🔬",
  category: "capability",
  version: "1.0.0",
  defaultEnabled: true,
  value: "让「高引 + 有代码」这类关注任务真的能判断。",
  setupHint: "GitHub 代码搜索需配置 GitHub Token（也会自动复用「GitHub 仓库动态」插件里的 Token 或环境变量 GITHUB_TOKEN）；引用查询无需配置。",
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
  test: async ({ config, store }) => {
    const own = typeof config.githubToken === "string" ? config.githubToken.trim() : "";
    const shared = store.config.plugins?.github?.config?.token;
    const ghToken = typeof shared === "string" ? shared.trim() : "";
    const env = (process.env.GITHUB_TOKEN ?? "").trim();
    const hasToken = Boolean(own || ghToken || env);
    return {
      ok: true,
      message: hasToken
        ? "引用查询与 GitHub 代码搜索均已就绪。"
        : "引用查询已就绪；GitHub 代码搜索尚未配置 Token（可在此填写或在 GitHub 插件中配置）。",
    };
  },
  tools: [
    {
      name: "citations_lookup",
      label: "查询引用",
      description: "Look up citation count, venue, year, and authors for an arXiv paper using Semantic Scholar.",
      risk: "read",
      parameters: {
        type: "object",
        properties: { arxivId: { type: "string", description: "arXiv id, e.g. 2611.00001" } },
        additionalProperties: false,
      },
    },
    {
      name: "github_search_code",
      label: "搜索 GitHub 代码",
      description:
        "Search GitHub code for a paper/project. Requires GITHUB_TOKEN in the control plane; if unavailable, use web_fetch on the paper page instead.",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query, e.g. paper title or method name" },
          limit: { type: "number", description: "Max results, default 5" },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  ],
  chatHint: "可以查论文引用数、搜 GitHub 代码。",
};
