import type { Monitor, PendingItem, Source, VolumePolicy } from "./types.js";

const MIN_INTERVAL_MINUTES = 1;
const MAX_INTERVAL_MINUTES = 10_080;
const MIN_TOP_K = 1;
const MAX_TOP_K = 50;
// Zero is unlimited. Positive values already stored on monitors remain explicit caps.
const MIN_DAILY_TASKS = 0;
const MAX_DAILY_TASKS = 200;
export const MAX_PENDING_ITEMS = 200;

/** Rough cost of one analysed item, used for the pre-flight cost notice. */
export const ESTIMATED_COST_PER_ITEM_USD = 0.003;

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

/**
 * New monitors analyse new content continuously: a burst is processed in one
 * batch, capped by `topK` so the user always knows the worst-case spend.
 * `immediate` (drain everything) and `rate_limited` (one drip per interval)
 * are kept for monitors created before v0.2.
 */
export function defaultVolumePolicy(sourceIds: string[], sources: Source[]): VolumePolicy {
  const highFrequency = sources.some(
    (source) =>
      sourceIds.includes(source.id) &&
      (source.type === "arxiv" ||
        source.type === "hackernews" ||
        source.type === "huggingface" ||
        source.type === "v2ex" ||
        source.type === "scholar_feeds"),
  );
  return {
    mode: highFrequency ? "continuous" : "immediate",
    minIntervalMinutes: highFrequency ? 60 : 5,
    topK: 5,
    maxTasksPerDay: 0,
  };
}

/** Validate a policy from disk or Chat; always return a usable object. */
export function normalizeVolumePolicy(input: unknown, sourceIds: string[], sources: Source[]): VolumePolicy {
  const fallback = defaultVolumePolicy(sourceIds, sources);
  if (typeof input !== "object" || input === null || Array.isArray(input)) return fallback;
  const value = input as Record<string, unknown>;

  // Migrate the short-lived v0.0.1 `windowed` shape to a rolling rate limit.
  const legacyMode = value.mode === "windowed" ? "rate_limited" : value.mode;
  const mode =
    legacyMode === "continuous" || legacyMode === "immediate" || legacyMode === "rate_limited"
      ? legacyMode
      : fallback.mode;
  const interval = value.minIntervalMinutes ?? value.windowMinutes;
  return {
    mode,
    minIntervalMinutes: clampInt(interval, fallback.minIntervalMinutes, MIN_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES),
    topK: clampInt(value.topK, fallback.topK, MIN_TOP_K, MAX_TOP_K),
    maxTasksPerDay: clampInt(value.maxTasksPerDay, fallback.maxTasksPerDay, MIN_DAILY_TASKS, MAX_DAILY_TASKS),
  };
}

export function estimateBatchCost(policy: VolumePolicy): number {
  return Math.max(1, policy.topK) * ESTIMATED_COST_PER_ITEM_USD;
}

export function formatCostEstimate(policy: VolumePolicy): string {
  const batch = estimateBatchCost(policy);
  if (!policy.maxTasksPerDay) return `每篇约 $${ESTIMATED_COST_PER_ITEM_USD.toFixed(3)}` +
    (policy.mode === "immediate" ? "" : `，每批最多 ${policy.topK} 篇（约 $${batch.toFixed(3)}）`);
  const daily = policy.maxTasksPerDay * ESTIMATED_COST_PER_ITEM_USD;
  return `每篇约 $${ESTIMATED_COST_PER_ITEM_USD.toFixed(3)}，每次最多 ${policy.topK} 篇（约 $${batch.toFixed(3)}），每天上限 $${daily.toFixed(2)}`;
}

export function formatVolumePolicy(policy: VolumePolicy): string {
  const cap = policy.maxTasksPerDay > 0 ? `每日 ≤${policy.maxTasksPerDay}` : "每日不限条数";
  if (policy.mode === "immediate") return `每条即时 · ${cap}`;
  if (policy.mode === "continuous") return `有新内容就分析 · 每次最多 ${policy.topK} 条 · ${cap}`;
  const interval =
    policy.minIntervalMinutes >= 60
      ? `${Math.round((policy.minIntervalMinutes / 60) * 10) / 10}h`
      : `${policy.minIntervalMinutes}m`;
  return `每 ${interval} 最多 ${policy.topK} 条 · ${cap}`;
}

export function isBatchDue(monitor: Monitor, now: Date): boolean {
  // A rejected batch schedules an explicit retry, which overrides the normal
  // interval: a precision filter should not wait an hour after one miss.
  if (monitor.retryAt) {
    const retry = Date.parse(monitor.retryAt);
    if (Number.isFinite(retry)) return now.getTime() >= retry;
  }
  if (monitor.volume.mode === "immediate" || monitor.volume.mode === "continuous") return true;
  if (!monitor.lastBatchAt) return true;
  const last = Date.parse(monitor.lastBatchAt);
  if (!Number.isFinite(last)) return true;
  return now.getTime() - last >= monitor.volume.minIntervalMinutes * 60_000;
}

function pendingTimestamp(item: PendingItem): number {
  const published = item.publishedAt ? Date.parse(item.publishedAt) : Number.NaN;
  if (Number.isFinite(published)) return published;
  const discovered = item.discoveredAt ? Date.parse(item.discoveredAt) : Number.NaN;
  return Number.isFinite(discovered) ? discovered : 0;
}

export function rankPending(items: PendingItem[]): PendingItem[] {
  return [...items].sort((left, right) => pendingTimestamp(right) - pendingTimestamp(left));
}

/**
 * Select at most `capacity` items for this tick.
 * - continuous: one batch, capped by topK (cost never exceeds the quoted cap)
 * - immediate: everything currently buffered
 * - rate_limited: the legacy topK-per-interval drip
 */
export function selectBatch(monitor: Monitor, capacity: number, now = new Date()): PendingItem[] {
  if (capacity <= 0 || !monitor.pending?.length || !isBatchDue(monitor, now)) return [];
  const ranked = rankPending(monitor.pending);
  const limit = monitor.volume.mode === "immediate" ? ranked.length : monitor.volume.topK;
  return ranked.slice(0, Math.min(limit, capacity));
}

export function pendingKey(item: Pick<PendingItem, "sourceId" | "externalId">): string {
  return `${item.sourceId}:${item.externalId}`;
}
