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
  };
  sources: SourceSpec[];
  /** Sources that cannot be shared (e.g. webhook secrets) are omitted. */
  omittedSources: string[];
}

const IMPORTABLE_SOURCE_TYPES = new Set<SourceType>(["arxiv", "rss", "calendar"]);
const MAX_TOOLS = 4;

/** Portable, human-editable description of one monitor and its sources. */
export function buildMonitorBundle(store: Store, monitorId: string, now = new Date()): MonitorBundle {
  const monitor = store.getMonitor(monitorId);
  if (!monitor) throw new Error("关注任务不存在");
  const allSources = monitor.sourceIds
    .map((id) => store.getSource(id))
    .filter((source): source is Source => Boolean(source));
  const sources = allSources
    .filter((source) => IMPORTABLE_SOURCE_TYPES.has(source.type))
    .map((source) => ({
      name: source.name,
      type: source.type,
      // Only non-secret fields; push sources may carry tokens.
      config: {
        ...(source.config.query ? { query: source.config.query } : {}),
        ...(source.config.url ? { url: source.config.url } : {}),
        ...(source.config.maxItems ? { maxItems: source.config.maxItems } : {}),
      },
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
    },
    sources,
    omittedSources: allSources.filter((source) => !IMPORTABLE_SOURCE_TYPES.has(source.type)).map((source) => source.name),
  };
}

function cleanSource(raw: unknown): SourceSpec {
  if (!raw || typeof raw !== "object") throw new Error("来源格式不对");
  const input = raw as Record<string, unknown>;
  const type = input.type as SourceType;
  if (!IMPORTABLE_SOURCE_TYPES.has(type)) throw new Error(`不支持导入的来源类型：${String(input.type)}`);
  const name = String(input.name ?? "").trim().slice(0, 120);
  if (!name) throw new Error("来源需要名称");
  const rawConfig = (input.config ?? {}) as Record<string, unknown>;
  const config: SourceConfig = {};
  if (typeof rawConfig.query === "string" && rawConfig.query.trim()) config.query = rawConfig.query.trim().slice(0, 200);
  if (typeof rawConfig.url === "string" && rawConfig.url.trim()) {
    const url = rawConfig.url.trim();
    if (!/^https?:\/\//i.test(url)) throw new Error("来源地址必须是 http(s)");
    config.url = url.slice(0, 500);
  }
  if (typeof rawConfig.maxItems === "number" && Number.isFinite(rawConfig.maxItems)) {
    config.maxItems = Math.max(1, Math.min(50, Math.floor(rawConfig.maxItems)));
  }
  return { name, type, config };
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
      channel: rawMonitor.output && (rawMonitor.output as MonitorOutput).channel === "webhook" ? "webhook" : "local",
      notify:
        rawMonitor.output && ["always", "relevant", "approval", "never"].includes((rawMonitor.output as MonitorOutput).notify)
          ? (rawMonitor.output as MonitorOutput).notify
          : "always",
    },
    tools: Array.isArray(rawMonitor.tools)
      ? rawMonitor.tools.map(String).filter((tool) => /^[a-z_]+$/.test(tool)).slice(0, MAX_TOOLS)
      : undefined,
    group: typeof rawMonitor.group === "string" ? rawMonitor.group.trim().slice(0, 40) : undefined,
  });

  return { monitor, sources };
}
