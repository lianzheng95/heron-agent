/**
 * One-shot repair of information sources created by older template versions.
 *
 * Sources live in the user's SQLite database and are never re-created by an
 * upgrade, so a dead feed URL or a stale failure recorded before the fix would
 * survive the upgrade forever — and the first screen's「信息源连接异常」banner
 * keys off `source.lastError`, so it would stay red. This module patches
 * known-bad template sources in place; it is idempotent and only matches exact
 * URLs on `rss` sources, so user-configured feeds are never touched.
 */
import type { Store } from "./store.js";
import type { Source } from "./types.js";
import { normalizeStringList } from "./plugins/source-config.js";

export const LEGACY_DEEPMIND_FEED_URL = "https://deepmind.google/discover/blog/rss.xml";
export const DEEPMIND_FEED_URL = "https://deepmind.google/blog/rss.xml";
export const HUGGINGFACE_FEED_URL = "https://huggingface.co/blog/feed.xml";
export const HUGGINGFACE_MIRROR_FEED_URL = "https://hf-mirror.com/blog/feed.xml";

/** OpenAI's feed URL never changed; only the local 512KB read cap broke parsing. */
const OPENAI_FEED_URLS = new Set(["https://openai.com/news/rss.xml", "https://openai.com/blog/rss.xml"]);

interface SourceRepairPlan {
  /** Replacement primary URL, when the historical URL itself is dead. */
  url?: string;
  /** Mirror URLs to add after the primary. */
  mirrors?: string[];
}

function repairPlanFor(source: Source): SourceRepairPlan | undefined {
  if (source.type !== "rss") return undefined;
  const config = source.config ?? {};
  const url = typeof config.url === "string" ? config.url.trim() : "";
  if (url === LEGACY_DEEPMIND_FEED_URL) return { url: DEEPMIND_FEED_URL };
  if (url === DEEPMIND_FEED_URL) return {};
  if (url === HUGGINGFACE_FEED_URL) return { mirrors: [HUGGINGFACE_MIRROR_FEED_URL] };
  if (OPENAI_FEED_URLS.has(url)) return {};
  return undefined;
}

function isUnhealthy(source: Source): boolean {
  return Boolean(source.lastError) || (source.consecutiveFailures ?? 0) > 0 || source.health === "degraded";
}

/**
 * Repair the historical bad configuration of template-created sources in place
 * and clear their stale failure state, so an upgraded install does not show a
 * red health banner for problems that are already fixed. Returns the number of
 * sources changed; a second call always returns 0.
 *
 * - DeepMind: `/discover/blog/rss.xml` (now HTTP 404/HTML) -> `/blog/rss.xml`.
 * - Hugging Face: keep the official URL, add the hf-mirror fallback.
 * - OpenAI: no config change; only the stale "Closing Tag is not closed."
 *   truncation error is cleared (`openai.com/news|blog/rss.xml` both work now).
 */
function isCrossContaminatedRushSource(source: Source): boolean {
  if (source.type !== "taobao" && source.type !== "jd") return false;
  const cfg = source.config ?? {};
  if (String(cfg.mode ?? "") !== "rush") return false;
  const productUrl = typeof cfg.productUrl === "string" ? cfg.productUrl.trim() : "";
  const lastTitle = typeof cfg.lastRushTitle === "string" ? cfg.lastRushTitle.trim().toLowerCase() : "";
  const keyword = typeof cfg.keyword === "string" ? cfg.keyword.trim().toLowerCase() : "";
  if (!productUrl || !lastTitle || keyword.length < 2) return false;

  const cleanKw = keyword.replace(/\s+/g, "");
  if (lastTitle.replace(/\s+/g, "").includes(cleanKw)) return false;

  // Check English/numeric tokens and 2-char CJK bigrams of `keyword`
  const tokens = keyword
    .replace(/([a-z]+)(\d+)/gi, "$1 $2")
    .replace(/(\d+)([a-z]+)/gi, "$1 $2")
    .split(/[\s,，/+-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  for (const tok of tokens) {
    if (/^[a-z0-9]+$/i.test(tok)) {
      if (lastTitle.includes(tok)) return false;
    } else {
      for (let i = 0; i <= tok.length - 2; i += 1) {
        const bigram = tok.slice(i, i + 2);
        if (lastTitle.includes(bigram)) return false;
      }
    }
  }
  return true;
}

export function repairLegacySourceUrls(store: Store): number {
  let repaired = 0;
  for (const source of store.listSources()) {
    if (isCrossContaminatedRushSource(source)) {
      const updated = store.updateSource(source.id, {
        config: {
          productUrl: "",
          itemId: "",
          skuId: "",
          lastRushTitle: "",
          lastRushPrice: undefined,
          lastRushDetail: "已自动清理跨任务污染的旧商品链接，等待重新检索锁定目标单品",
        },
        resetHealth: true,
      });
      if (updated) repaired += 1;
      continue;
    }
    const plan = repairPlanFor(source);
    if (!plan) continue;
    const config = source.config ?? {};
    const updates: Record<string, unknown> = {};
    if (plan.url) {
      const current = typeof config.url === "string" ? config.url.trim() : "";
      if (current !== plan.url) updates.url = plan.url;
    }
    if (plan.mirrors?.length) {
      const existing = normalizeStringList(config.mirrors, 8);
      const missing = plan.mirrors.filter((mirror) => !existing.includes(mirror));
      if (missing.length) updates.mirrors = [...existing, ...missing];
    }
    // A source whose config is already canonical may still carry the failure
    // recorded with the broken URL/parser; that stale state must be cleared too.
    if (!Object.keys(updates).length && !isUnhealthy(source)) continue;
    const updated = store.updateSource(source.id, { config: updates, resetHealth: true });
    if (updated) repaired += 1;
  }
  return repaired;
}
