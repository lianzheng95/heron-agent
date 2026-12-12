import { connectorById } from "./connectors.js";
import { GATEWAY_TOOLS } from "./gateway.js";
import { assertPublicUrlSyntax } from "./net.js";
import { BUILTIN_PLUGINS, pluginForSourceType } from "./plugins/registry.js";
import { buildPluginSourceConfig } from "./plugins/source-config.js";
import type { Monitor, MonitorOutput, Source, SourceConfig, SourceType, VolumePolicy } from "./types.js";
import type { Store } from "./store.js";

export interface SourceSpec {
  name: string;
  type: SourceType;
  config: SourceConfig;
}

export interface MonitorBundle {
  version: 1;
  exportedAt: string;
  monitor: {
    name: string;
    intent: string;
    volume: VolumePolicy;
    output: MonitorOutput;
    tools?: string[];
    group?: string;
    maxSummaryChars?: number;
  };
  sources: SourceSpec[];
  /** Sources that cannot be shared (e.g. webhook secrets or local paths) are omitted. */
  omittedSources: string[];
}

const LEGACY_PORTABLE_TYPES = new Set<SourceType>(["arxiv", "rss", "calendar"]);
const SECRET_KEY_RE = /(secret|token|password|apikey|api_key|cookie|auth)/i;
const MAX_TOOLS = 4;

function isPortableSourceType(type: SourceType): boolean {
  if (LEGACY_PORTABLE_TYPES.has(type)) return true;
  const plugin = pluginForSourceType(type);
  if (!plugin?.source || plugin.source.observe !== "poll") return false;
  const connector = connectorById(type);
  if (!connector || connector.observe !== "poll" || connector.auth === "path") return false;
  return true;
}

function allAllowedBundleTools(): Set<string> {
  const names = new Set<string>(GATEWAY_TOOLS as readonly string[]);
  for (const plugin of BUILTIN_PLUGINS) {
    for (const tool of plugin.tools ?? []) names.add(tool.name);
  }
  return names;
}

function exportableSourceConfig(source: Source): SourceConfig {
  if (LEGACY_PORTABLE_TYPES.has(source.type)) {
    const mirrors = Array.isArray(source.config.mirrors)
      ? source.config.mirrors.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
    return {
      ...(source.config.query ? { query: source.config.query } : {}),
      ...(source.config.url ? { url: source.config.url } : {}),
      ...(mirrors.length ? { mirrors } : {}),
      ...(source.config.maxItems ? { maxItems: source.config.maxItems } : {}),
    };
  }
  const fields = pluginForSourceType(source.type)?.source?.sourceFields ?? [];
  const raw = source.config as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.secret || SECRET_KEY_RE.test(field.key)) continue;
    const val = raw[field.key];
    if (val !== undefined && val !== "") out[field.key] = val;
  }
  return out as SourceConfig;
}

/** Portable, human-editable description of one monitor and its sources. */
export function buildMonitorBundle(store: Store, monitorId: string, now = new Date()): MonitorBundle {
  const monitor = store.getMonitor(monitorId);
  if (!monitor) throw new Error("关注任务不存在");
  const allSources = monitor.sourceIds
    .map((id) => store.getSource(id))
    .filter((source): source is Source => Boolean(source));
  const sources = allSources
    .filter((source) => isPortableSourceType(source.type))
    .map((source) => ({
      name: source.name,
      type: source.type,
      // Only non-secret fields; push sources & local-path archives are omitted.
      config: exportableSourceConfig(source),
    }));
  return {
    version: 1,
    exportedAt: now.toISOString(),
    monitor: {
      name: monitor.name,
      intent: monitor.intent,
      volume: monitor.volume,
      output: monitor.output ?? { channel: "local", notify: "always" },
      tools: monitor.tools,
      ...(monitor.group ? { group: monitor.group } : {}),
      ...(monitor.maxSummaryChars ? { maxSummaryChars: monitor.maxSummaryChars } : {}),
    },
    sources,
    omittedSources: allSources.filter((source) => !isPortableSourceType(source.type)).map((source) => source.name),
  };
}

function cleanSource(raw: unknown): SourceSpec {
  if (!raw || typeof raw !== "object") throw new Error("来源格式不对");
  const input = raw as Record<string, unknown>;
  const type = input.type as SourceType;
  if (!isPortableSourceType(type)) throw new Error(`不支持导入的来源类型：${String(input.type)}`);
  const name = String(input.name ?? "").trim().slice(0, 120);
  if (!name) throw new Error("来源需要名称");
  const rawConfig = (input.config && typeof input.config === "object" ? input.config : {}) as Record<string, unknown>;

  if (LEGACY_PORTABLE_TYPES.has(type)) {
    const config: SourceConfig = {};
    if (typeof rawConfig.query === "string" && rawConfig.query.trim()) config.query = rawConfig.query.trim().slice(0, 200);
    if (typeof rawConfig.url === "string" && rawConfig.url.trim()) {
      const url = rawConfig.url.trim();
      if (!/^https?:\/\//i.test(url)) throw new Error("来源地址必须是 http(s)");
      assertPublicUrlSyntax(url);
      config.url = url.slice(0, 500);
    } else if (type === "rss" || type === "calendar") {
      throw new Error(`${type} 来源缺少 http(s) 地址`);
    }
    if (Array.isArray(rawConfig.mirrors)) {
      const mirrors: string[] = [];
      for (const entry of rawConfig.mirrors.slice(0, 5)) {
        if (typeof entry !== "string" || !entry.trim()) continue;
        const mirror = entry.trim();
        if (!/^https?:\/\//i.test(mirror)) throw new Error("镜像地址必须是 http(s)");
        assertPublicUrlSyntax(mirror);
        mirrors.push(mirror.slice(0, 500));
      }
      if (mirrors.length) config.mirrors = mirrors;
    }
    if (typeof rawConfig.maxItems === "number" && Number.isFinite(rawConfig.maxItems)) {
      config.maxItems = Math.max(1, Math.min(50, Math.floor(rawConfig.maxItems)));
    }
    return { name, type, config };
  }

  const plugin = pluginForSourceType(type);
  const built = buildPluginSourceConfig(plugin?.source?.sourceFields ?? [], rawConfig);
  if (!built.ok) throw new Error(built.error);
  return { name, type, config: built.config as SourceConfig };
}

/** Copy one monitor locally (same sources/settings) under a new unique name. */
export function cloneMonitor(store: Store, monitorId: string, suffix = "（副本）"): Monitor {
  const monitor = store.getMonitor(monitorId);
  if (!monitor) throw new Error("关注任务不存在");
  const existingNames = new Set(store.listMonitors().map((item) => item.name));
  let name = `${monitor.name}${suffix}`;
  let counter = 2;
  while (existingNames.has(name)) {
    name = `${monitor.name}${suffix} ${counter}`;
    counter += 1;
  }
  return store.addMonitor({
    name,
    intent: monitor.intent,
    sourceIds: monitor.sourceIds.filter((id) => Boolean(store.getSource(id))),
    volume: monitor.volume,
    output: monitor.output ?? { channel: "local", notify: "always" },
    tools: monitor.tools,
    ...(monitor.group ? { group: monitor.group } : {}),
    ...(monitor.maxSummaryChars ? { maxSummaryChars: monitor.maxSummaryChars } : {}),
    originType: "clone",
    originChatSessionId: monitor.originChatSessionId,
    provenanceTags: [`clone:${monitor.id}`],
    intentSource: "clone",
  });
}

/**
 * Create the monitor and any missing sources from a bundle. Ids are always
 * regenerated; an identical source (type + name) is reused instead of duplicated.
 */
export function importMonitorBundle(store: Store, raw: unknown): { monitor: Monitor; sources: Source[] } {
  if (!raw || typeof raw !== "object") throw new Error("配置文件不是有效的 JSON 对象");
  const bundle = raw as Record<string, unknown>;
  if (bundle.version !== 1) throw new Error("不支持的配置版本（需要 version: 1）");
  const rawMonitor = (bundle.monitor ?? {}) as Record<string, unknown>;
  const name = String(rawMonitor.name ?? "").trim().slice(0, 120);
  const intent = String(rawMonitor.intent ?? "").trim().slice(0, 2_000);
  if (!name) throw new Error("配置缺少关注任务名称");
  if (!intent) throw new Error("配置缺少判断标准（intent）");
  const rawSources = Array.isArray(bundle.sources) ? bundle.sources.slice(0, 5) : [];
  const specs = rawSources.map(cleanSource);

  const sources: Source[] = [];
  for (const spec of specs) {
    const existing = store
      .listSources()
      .find((source) => source.type === spec.type && source.name === spec.name);
    sources.push(existing ?? store.addSource({ name: spec.name, type: spec.type, config: spec.config }));
  }

  const volume = (rawMonitor.volume ?? {}) as VolumePolicy;
  const rawOutput = (rawMonitor.output ?? {}) as Record<string, unknown>;
  const notify: MonitorOutput["notify"] = rawOutput.notify === "approval" ? "approval" : "always";
  const chatId = typeof rawOutput.chatId === "string" ? rawOutput.chatId.trim().slice(0, 120) : "";
  let channel: MonitorOutput["channel"] =
    rawOutput.channel === "webhook" ? "webhook" : rawOutput.channel === "feishu" && chatId ? "feishu" : "local";
  let webhookUrl: string | undefined;
  if (channel === "webhook") {
    const url = typeof rawOutput.webhookUrl === "string" ? rawOutput.webhookUrl.trim() : "";
    // A webhook output without a target used to be silently downgraded to local;
    // fail loudly instead so a shared bundle cannot quietly lose its delivery.
    if (!/^https?:\/\//i.test(url)) throw new Error("webhook 输出缺少有效的 webhookUrl");
    assertPublicUrlSyntax(url);
    webhookUrl = url.slice(0, 500);
  }
  if (channel === "feishu" && !chatId) channel = "local";
  const rawTools = Array.isArray(rawMonitor.tools) ? rawMonitor.tools.map(String) : [];
  const allowedTools = allAllowedBundleTools();
  const unknownTools = rawTools.filter((tool) => !allowedTools.has(tool));
  if (unknownTools.length) throw new Error(`未知工具：${unknownTools.join(", ")}`);

  const monitor = store.addMonitor({
    name,
    intent,
    sourceIds: sources.map((source) => source.id),
    volume: {
      mode:
        volume.mode === "continuous" || volume.mode === "rate_limited" || volume.mode === "immediate"
          ? volume.mode
          : "continuous",
      minIntervalMinutes: Math.max(1, Math.min(1_440, Number(volume.minIntervalMinutes) || 60)),
      topK: Math.max(1, Math.min(20, Number(volume.topK) || 5)),
      maxTasksPerDay: Math.max(1, Math.min(200, Number(volume.maxTasksPerDay) || 50)),
    },
    output: {
      channel,
      notify,
      ...(webhookUrl ? { webhookUrl } : {}),
      ...(channel === "feishu" && chatId ? { chatId } : {}),
    },
    tools: rawTools.length ? [...new Set(rawTools)].slice(0, MAX_TOOLS) : undefined,
    group: typeof rawMonitor.group === "string" ? rawMonitor.group.trim().slice(0, 40) : undefined,
    maxSummaryChars:
      typeof rawMonitor.maxSummaryChars === "number" &&
      Number.isFinite(rawMonitor.maxSummaryChars) &&
      rawMonitor.maxSummaryChars >= 1 &&
      rawMonitor.maxSummaryChars <= 4_000
        ? Math.round(rawMonitor.maxSummaryChars)
        : undefined,
    originType: "import",
    intentSource: "import",
  });

  return { monitor, sources };
}
