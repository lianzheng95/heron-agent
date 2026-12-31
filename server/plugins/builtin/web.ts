import type { PluginManifest } from "../types.js";

export const webPlugin: PluginManifest = {
  id: "web",
  name: "网页抓取",
  description: "按指定的公开网页链接提取正文。",
  icon: "🌐",
  category: "capability",
  version: "1.0.0",
  defaultEnabled: true,
  value: "让所有来源的任务都能读原文、补充外部资料。",
  setupHint: "提供可公开访问的页面地址即可，无需配置。",
  fields: [],
  tools: [
    {
      name: "web_fetch",
      keywords: "网页 链接 网址 http https web_fetch",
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
  ],
  chatHint: "使用 web_fetch 读取已知链接的网页正文。",
};
