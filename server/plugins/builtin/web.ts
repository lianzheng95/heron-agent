import type { PluginManifest } from "../types.js";

/** Network read capability: fetch one page or search the public web. */
export const webPlugin: PluginManifest = {
  id: "web",
  name: "网页抓取与搜索",
  description: "抓取公网页面正文、使用 Tavily/Brave 搜索公开网络（需要对应 API Key）。",
  icon: "🌐",
  category: "capability",
  version: "1.0.0",
  defaultEnabled: true,
  value: "让所有来源的任务都能读原文、补充外部资料。",
  setupHint: "联网搜索需填写 Tavily 或 Brave API Key（也可在 .env 中配置）；网页抓取无需配置。",
  fields: [
    {
      key: "tavilyApiKey",
      label: "Tavily API Key（可选）",
      type: "password",
      secret: true,
      placeholder: "tvly-...",
      hint: "优先使用；未填时回退至环境变量 TAVILY_API_KEY。",
    },
    {
      key: "braveApiKey",
      label: "Brave Search API Key（可选）",
      type: "password",
      secret: true,
      placeholder: "BSA...",
      hint: "Tavily 不可用或未配置时的自动备选；未填时回退至环境变量 BRAVE_API_KEY。",
    },
  ],
  test: async ({ config }) => {
    const hasTavily = Boolean((typeof config.tavilyApiKey === "string" && config.tavilyApiKey.trim()) || process.env.TAVILY_API_KEY);
    const hasBrave = Boolean((typeof config.braveApiKey === "string" && config.braveApiKey.trim()) || process.env.BRAVE_API_KEY);
    const providers = [hasTavily ? "Tavily" : "", hasBrave ? "Brave" : ""].filter(Boolean);
    return {
      ok: true,
      message: providers.length
        ? `网页抓取可用；联网搜索已就绪（${providers.join(" + ")}）。`
        : "网页抓取可用；联网搜索尚未配置 Tavily/Brave API Key。",
    };
  },
  tools: [
    {
      name: "web_fetch",
      label: "抓取网页",
      description:
        "Fetch a public web page and return readable text. Use it to inspect paper pages, docs or articles for details the feed does not contain.",
      risk: "read",
      parameters: {
        type: "object",
        properties: { url: { type: "string", description: "http/https URL" } },
        required: ["url"],
        additionalProperties: false,
      },
    },
    {
      name: "web_search",
      label: "联网搜索",
      description:
        "Search the public web (Tavily or Brave, configured in the control plane). Returns titles, links and snippets.",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query" },
          limit: { type: "number", description: "Max results, default 5" },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  ],
  chatHint: "可以抓取网页、联网搜索（需要搜索 API Key）。",
};
