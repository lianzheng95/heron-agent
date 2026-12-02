/**
 * Source observation facade.
 *
 * The actual adapters live in plugins (`server/plugins/builtin/*`). This module
 * keeps the historical entry points (`fetchSourceItems`, `parseIcs`) that the
 * scheduler and tests already use, and delegates to the plugin registry. The
 * runtime uses `PluginService.fetchSource`, which additionally enforces the
 * plugin's enabled switch.
 */
import type { Source, SourceItem } from "./types.js";
import { pluginForSourceType } from "./plugins/registry.js";

export { parseIcs, parseIcsDate, parseIcsEvents } from "./plugins/builtin/calendar.js";

export function demoItems(): SourceItem[] {
  return [
    {
      externalId: "demo-agentic-rag",
      title: "Agentic RAG: Iterative Retrieval with Self-Correction",
      url: "https://arxiv.org/abs/2611.00001",
      abstract:
        "We introduce an iterative retrieval loop with a verification step, allowing a model to decide when its evidence is sufficient. On five multi-hop QA datasets, the method improves average accuracy by 7.4 points with only 1.8 additional retrieval rounds.",
      publishedAt: new Date().toISOString(),
    },
    {
      externalId: "demo-agent-memory",
      title: "A Practical Guide to Agent Memory",
      url: "https://example.com/agent-memory",
      abstract:
        "A short engineering note on three kinds of agent memory: instructions, facts, and task progress. It argues that memory should only contain what cannot be looked up again.",
      publishedAt: new Date().toISOString(),
    },
    {
      externalId: "demo-small-agents",
      title: "Small Agents That Know When to Ask",
      url: "https://arxiv.org/abs/2611.00002",
      abstract:
        "We study when an autonomous agent should defer to a human. A calibrated uncertainty signal reduces unnecessary interruptions by 31% while keeping task success within 1% of a human-supervised baseline.",
      publishedAt: new Date().toISOString(),
    },
  ];
}

/**
 * Pull one source. Push sources return an empty list: they ingest through
 * `/api/hooks/:sourceId` instead.
 */
export async function fetchSourceItems(source: Source): Promise<SourceItem[]> {
  if (source.type === "demo") return demoItems();
  const plugin = pluginForSourceType(source.type);
  if (!plugin) throw new Error(`没有插件提供 source 类型：${source.type}`);
  if (!plugin.source?.fetch) return [];
  return plugin.source.fetch({ source, config: {} });
}
