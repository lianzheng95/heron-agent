import { useCallback, useEffect, useState } from "react";
import {
  consolidateMemoryRsiApi,
  getMemoryRsi,
  recallMemoryRsi,
  sendMemoryRsiFeedback,
  type MemoryRsiItem,
  type MemoryRsiStats,
  type RecalledMemoryHit,
} from "./api";

const LAYER_LABEL: Record<MemoryRsiItem["layer"], string> = {
  episodic: "L1 情景",
  semantic: "L2 语义",
  core: "L3 核心",
};

type LayerFilter = "all" | MemoryRsiItem["layer"];

export function MemoryRsiPanel({ onProfileUpdated }: { onProfileUpdated?: () => void }) {
  const [stats, setStats] = useState<MemoryRsiStats | null>(null);
  const [items, setItems] = useState<MemoryRsiItem[]>([]);
  const [layerFilter, setLayerFilter] = useState<LayerFilter>("all");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<RecalledMemoryHit[] | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async (layer: LayerFilter = layerFilter) => {
    try {
      const data = await getMemoryRsi(layer === "all" ? undefined : layer, "active");
      setStats(data.stats);
      setItems(data.items);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载 Memory RSI 状态失败");
    }
  }, [layerFilter]);

  useEffect(() => {
    void load(layerFilter);
  }, [load, layerFilter]);

  const runRecall = async () => {
    const q = query.trim();
    if (!q) {
      setHits(null);
      setLatencyMs(null);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await recallMemoryRsi(q, 8);
      setHits(res.results);
      setLatencyMs(res.latencyMs);
      await load(layerFilter);
    } catch (err) {
      setError(err instanceof Error ? err.message : "召回测试失败");
    } finally {
      setBusy(false);
    }
  };

  const giveFeedback = async (
    id: string,
    signal: "helpful" | "irrelevant" | "outdated",
    matchedVia?: string,
  ) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await sendMemoryRsiFeedback(id, signal, matchedVia);
      setStats(res.stats);
      if (signal === "outdated") {
        setHits((current) => (current ? current.filter((h) => h.item.id !== id) : current));
      }
      setNotice(`已记录反馈（${signal === "helpful" ? "有用" : signal === "irrelevant" ? "无关" : "过时"}），检索权重已自校准。`);
      await load(layerFilter);
    } catch (err) {
      setError(err instanceof Error ? err.message : "记录反馈失败");
    } finally {
      setBusy(false);
    }
  };

  const runConsolidate = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await consolidateMemoryRsiApi(true);
      setStats(res.stats);
      setNotice(
        `巩固完成：晋升语义 ${res.result.promotedToSemantic.length} 条、同步画像 ${res.result.promotedToProfile.length} 条、衰减归档 ${res.result.archivedIds.length} 条。`,
      );
      await load(layerFilter);
      onProfileUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "记忆巩固失败");
    } finally {
      setBusy(false);
    }
  };

  const displayList: Array<{ item: MemoryRsiItem; score?: number; matchKind?: string }> = hits
    ? hits
        .filter((h) => layerFilter === "all" || h.item.layer === layerFilter)
        .map((h) => ({ item: h.item, score: h.score, matchKind: h.matchKind }))
    : items.slice(0, 12).map((item) => ({ item }));

  return (
    <section className="memory-card rsi-panel">
      <div className="rsi-head">
        <div>
          <h3>Memory RSI · 四层自优化记忆</h3>
          <p className="ops-muted">精确边界 + 双语 BM25/语义混合检索，基于你的反馈持续校准权重。</p>
        </div>
        <button type="button" className="secondary-btn small" disabled={busy} onClick={() => void runConsolidate()}>
          立即巩固
        </button>
      </div>

      {stats && (
        <div className="rsi-metrics">
          <span>L1 情景 <strong>{stats.byLayer.episodic}</strong></span>
          <span>L2 语义 <strong>{stats.byLayer.semantic}</strong></span>
          <span>L3 核心 <strong>{stats.byLayer.core}</strong></span>
          <span>累计召回 <strong>{stats.retrievals}</strong></span>
          <span>
            权重 <code>精确 {Math.round(stats.weights.exact * 100)}%</code> · <code>BM25 {Math.round(stats.weights.bm25 * 100)}%</code> · <code>语义 {Math.round(stats.weights.semantic * 100)}%</code>
          </span>
        </div>
      )}

      <div className="rsi-filters" role="group" aria-label="按记忆层级筛选">
        {(["all", "core", "semantic", "episodic"] as const).map((tier) => (
          <button
            key={tier}
            type="button"
            className={`rsi-filter-chip ${layerFilter === tier ? "active" : ""}`}
            aria-pressed={layerFilter === tier}
            onClick={() => setLayerFilter(tier)}
          >
            {tier === "all" ? "全部" : LAYER_LABEL[tier]}
          </button>
        ))}
      </div>

      <div className="memory-add">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) void runRecall();
          }}
          placeholder="测试混合召回（例如：通勤、USD/CNY、红线）…"
          aria-label="测试 Memory RSI 混合召回"
        />
        <button type="button" className="ghost-btn small" disabled={busy} onClick={() => void runRecall()}>
          召回测试
        </button>
        {hits && (
          <button type="button" className="text-btn" onClick={() => { setQuery(""); setHits(null); setLatencyMs(null); }}>
            清空
          </button>
        )}
      </div>

      {latencyMs !== null && (
        <p className="ops-muted">
          命中 {displayList.length} 条{hits && displayList.length !== hits.length ? `（总计 ${hits.length} 条）` : ""} · 耗时 {latencyMs.toFixed(1)} ms
        </p>
      )}
      {notice && <p className="rsi-notice" role="status">{notice}</p>}
      {error && <p className="config-error" role="alert">{error}</p>}

      {displayList.length === 0 ? (
        <p className="ops-muted">暂无匹配的活跃记忆条目；对话、收藏或后台任务运行后会自动沉淀。</p>
      ) : (
        <ul className="memory-list rsi-list">
          {displayList.map(({ item, score, matchKind }) => (
            <li key={item.id}>
              <span className="rsi-badge">{LAYER_LABEL[item.layer]}</span>
              <span className="rsi-content">
                {item.content}
                {score !== undefined && (
                  <span className="ops-muted"> · {(score * 100).toFixed(0)}%</span>
                )}
              </span>
              <button
                type="button"
                className="text-btn"
                disabled={busy}
                aria-label="标记有用"
                title="标记有用（提升权重与显著度）"
                onClick={() => void giveFeedback(item.id, "helpful", matchKind)}
              >
                👍
              </button>
              <button
                type="button"
                className="text-btn"
                disabled={busy}
                aria-label="标记无关"
                title="标记无关（降低显著度）"
                onClick={() => void giveFeedback(item.id, "irrelevant", matchKind)}
              >
                👎
              </button>
              <button
                type="button"
                className="text-btn"
                disabled={busy}
                title="标记过时（归档并提高时效权重）"
                onClick={() => void giveFeedback(item.id, "outdated", matchKind)}
              >
                过时
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
