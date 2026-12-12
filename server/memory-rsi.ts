/**
 * Memory RSI (Recursive Self-Improving Memory) Engine for Heron.
 *
 * Four-layer local-first memory architecture (zero external dependencies):
 *   - L0 Working Context : active turn / task payload / monitor intent (ephemeral)
 *   - L1 Episodic Memory : atomic timestamped observations, corrections, conclusions (`layer = "episodic"`)
 *   - L2 Semantic Memory : consolidated cross-episode patterns & durable entity facts (`layer = "semantic"`)
 *   - L3 Core Profile    : human-editable 5-dimension `USER.md` + per-monitor `PROGRESS.md` (`layer = "core"`)
 *
 * Retrieval splits strictly between:
 *   1. Deterministic Exact Match: `boundaries`, `pinned`, `entityKeys`, `#tags`, `monitorId`
 *   2. Hybrid Semantic Match    : CJK bigram + English token BM25 + TF-IDF / optional dense cosine
 *   3. Adaptive RSI Reranking   : bounded weights tuned online by user feedback signals
 *
 * Consolidation & Forgetting:
 *   - Exact hash hit         -> reinforce confidence/salience/evidenceCount
 *   - Near-duplicate (>=0.72)-> merge lineage (`mergedFrom`) and keep richer phrasing
 *   - Contradiction/correction-> supersede older item (`status = "superseded"`, `supersededBy`)
 *   - Consolidation cycle    -> promote high-confidence L1 -> L2 (and optionally L3 `USER.md`)
 *   - Ebbinghaus decay       -> archive stale low-salience unpinned L1 episodes
 */
import crypto from "node:crypto";
import { nowIso } from "./clock.js";
import type { ProfileDimension } from "./memory.js";
import { MAX_ENTRY_CHARS, appendProfileEntry } from "./memory.js";
import type { Store } from "./store.js";

export type MemoryLayer = "episodic" | "semantic" | "core";
export type MemoryStatus = "active" | "superseded" | "archived";
export type MemorySourceKind =
  | "observation"
  | "user_correction"
  | "chat_conclusion"
  | "task_result"
  | "bookmark"
  | "artifact_saved"
  | "consolidation"
  | "profile_sync";
export type MemoryFeedbackSignal = "helpful" | "irrelevant" | "outdated" | "contradicted";

export interface MemoryRsiItem {
  id: string;
  layer: MemoryLayer;
  dimension: ProfileDimension;
  status: MemoryStatus;
  content: string;
  contentHash: string;
  entityKeys: string[];
  tags: string[];
  sourceKind: MemorySourceKind;
  monitorId?: string;
  originChatSessionId?: string;
  taskId?: string;
  scheduleId?: string;
  eventId?: string;
  provenanceTags: string[];
  confidence: number;
  salience: number;
  decayRate: number;
  accessCount: number;
  evidenceCount: number;
  pinned: boolean;
  supersededBy?: string;
  mergedFrom: string[];
  embedding?: number[];
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: string;
}

export interface MemoryRsiWeights {
  exact: number;
  bm25: number;
  semantic: number;
  recency: number;
  salience: number;
  reinforcement: number;
}

export const DEFAULT_RSI_WEIGHTS: MemoryRsiWeights = {
  exact: 0.34,
  bm25: 0.24,
  semantic: 0.22,
  recency: 0.08,
  salience: 0.07,
  reinforcement: 0.05,
};

const WEIGHT_BOUNDS = { min: 0.03, max: 0.55 } as const;
const WEIGHTS_META_KEY = "memory_rsi:weights";

export interface RecordMemoryInput {
  content: string;
  dimension?: ProfileDimension;
  layer?: MemoryLayer;
  entityKeys?: string[];
  tags?: string[];
  sourceKind?: MemorySourceKind;
  monitorId?: string;
  originChatSessionId?: string;
  taskId?: string;
  scheduleId?: string;
  eventId?: string;
  provenanceTags?: string[];
  confidence?: number;
  salience?: number;
  decayRate?: number;
  pinned?: boolean;
  contradicts?: boolean;
  embedding?: number[];
  now?: Date;
}

export interface RecordMemoryResult {
  action: "inserted" | "reinforced" | "merged" | "superseded";
  item: MemoryRsiItem;
  affectedIds: string[];
}

export interface RecallMemoryOptions {
  query: string;
  monitorId?: string;
  entityKeys?: string[];
  tags?: string[];
  dimensions?: ProfileDimension[];
  layers?: MemoryLayer[];
  limit?: number;
  includeBoundaries?: boolean;
  queryEmbedding?: number[];
  recordTrace?: boolean;
  now?: Date;
}

export interface RecalledMemory {
  item: MemoryRsiItem;
  score: number;
  matchKind: "exact_boundary" | "exact_entity" | "hybrid" | "semantic";
  breakdown: {
    exact: number;
    bm25: number;
    semantic: number;
    recency: number;
    salience: number;
    reinforcement: number;
  };
}

export interface RecallResult {
  retrievalId: string;
  results: RecalledMemory[];
  weights: MemoryRsiWeights;
  latencyMs: number;
}

export interface ConsolidationResult {
  promotedToSemantic: string[];
  promotedToProfile: string[];
  mergedPairs: Array<{ kept: string; merged: string }>;
  archivedIds: string[];
}

export interface MemoryRsiStats {
  total: number;
  byLayer: Record<MemoryLayer, number>;
  byStatus: Record<MemoryStatus, number>;
  retrievals: number;
  feedback: Record<MemoryFeedbackSignal, number>;
  weights: MemoryRsiWeights;
}

interface MemoryItemRow {
  id: string;
  layer: string;
  dimension: string;
  status: string;
  content: string;
  content_hash: string;
  entity_keys_json: string;
  tags_json: string;
  source_kind: string;
  monitor_id: string | null;
  origin_chat_session_id?: string | null;
  task_id?: string | null;
  schedule_id?: string | null;
  event_id?: string | null;
  provenance_tags_json?: string | null;
  confidence: number;
  salience: number;
  decay_rate: number;
  access_count: number;
  evidence_count: number;
  pinned: number;
  superseded_by: string | null;
  merged_from_json: string;
  embedding_json: string | null;
  created_at: string;
  updated_at: string;
  last_accessed_at: string;
}

const VALID_DIMENSIONS = new Set<string>(["identity", "goals", "interests", "output", "boundaries"]);
const VALID_LAYERS = new Set<string>(["episodic", "semantic", "core"]);

function clamp01(value: number, fallback = 0.6): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function rowToItem(row: MemoryItemRow): MemoryRsiItem {
  const embedding = row.embedding_json ? parseJsonArray<number>(row.embedding_json) : undefined;
  return {
    id: row.id,
    layer: (VALID_LAYERS.has(row.layer) ? row.layer : "episodic") as MemoryLayer,
    dimension: (VALID_DIMENSIONS.has(row.dimension) ? row.dimension : "interests") as ProfileDimension,
    status: (row.status === "superseded" || row.status === "archived" ? row.status : "active") as MemoryStatus,
    content: row.content,
    contentHash: row.content_hash,
    entityKeys: parseJsonArray<string>(row.entity_keys_json),
    tags: parseJsonArray<string>(row.tags_json),
    sourceKind: (row.source_kind || "observation") as MemorySourceKind,
    monitorId: row.monitor_id ?? undefined,
    originChatSessionId: row.origin_chat_session_id ?? undefined,
    taskId: row.task_id ?? undefined,
    scheduleId: row.schedule_id ?? undefined,
    eventId: row.event_id ?? undefined,
    provenanceTags: parseJsonArray<string>(row.provenance_tags_json),
    confidence: Number(row.confidence ?? 0.6),
    salience: Number(row.salience ?? 0.6),
    decayRate: Number(row.decay_rate ?? 0.03),
    accessCount: Number(row.access_count ?? 1),
    evidenceCount: Number(row.evidence_count ?? 1),
    pinned: Boolean(row.pinned),
    supersededBy: row.superseded_by ?? undefined,
    mergedFrom: parseJsonArray<string>(row.merged_from_json),
    embedding: embedding?.length ? embedding : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastAccessedAt: row.last_accessed_at,
  };
}

/** Normalize text for exact deduplication while preserving digits and key ASCII identifiers. */
export function canonicalMemoryText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, " ")
    .trim();
}

export function memoryContentHash(dimension: ProfileDimension, content: string): string {
  return crypto.createHash("sha256").update(`${dimension}::${canonicalMemoryText(content)}`).digest("hex").slice(0, 24);
}

/**
 * Normalize entity keys (`repo:owner/name`, `currency:USD/CNY`, `monitor:m1`, etc.)
 * and automatically extract explicit structured identifiers from text when helpful.
 */
export function normalizeEntityKeys(explicit: string[] = [], content = ""): string[] {
  const out = new Set<string>();
  for (const key of explicit) {
    const clean = key.trim().toLowerCase().replace(/\s+/g, "_");
    if (clean && clean.length <= 120) out.add(clean);
  }
  // Extract GitHub repo slugs (`owner/repo`), currency pairs (`USD/CNY`), tickers (`$BTC`), and explicit `key:value` pairs.
  for (const m of content.matchAll(/\b([a-z][a-z0-9_-]{1,20}:[a-z0-9._/@-]{1,64})\b/gi)) {
    out.add(m[1].toLowerCase());
  }
  for (const m of content.matchAll(/\b([A-Z]{3}\/[A-Z]{3})\b/g)) {
    out.add(`fx:${m[1].toLowerCase()}`);
  }
  for (const m of content.matchAll(/(?:^|\s)\$([A-Z]{2,10})\b/g)) {
    out.add(`ticker:${m[1].toLowerCase()}`);
  }
  return [...out].slice(0, 20);
}

export function normalizeTags(explicit: string[] = [], content = ""): string[] {
  const out = new Set<string>();
  for (const tag of explicit) {
    const clean = tag.trim().replace(/^#+/, "").toLowerCase();
    if (clean && clean.length <= 48) out.add(clean);
  }
  for (const m of content.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]{2,32})/gu)) {
    out.add(m[1].toLowerCase());
  }
  return [...out].slice(0, 20);
}

/**
 * Bilingual tokenizer producing both English words/identifiers and CJK character bigrams
 * so offline semantic similarity & BM25 work accurately on Chinese, English, and mixed text.
 */
export function tokenizeForMemory(text: string): string[] {
  const norm = text.normalize("NFKC").toLowerCase();
  const tokens: string[] = [];

  for (const word of norm.match(/[a-z0-9][a-z0-9._/-]{1,40}/g) ?? []) {
    if (word.length >= 2) tokens.push(word);
  }
  for (const run of norm.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      tokens.push(run);
    } else {
      for (let i = 0; i + 2 <= run.length; i += 1) {
        tokens.push(run.slice(i, i + 2));
      }
      if (run.length >= 3) {
        for (let i = 0; i + 3 <= run.length; i += 1) {
          tokens.push(run.slice(i, i + 3));
        }
      }
    }
  }
  return tokens;
}

/** Build a sparse term-frequency vector (weighted toward rarer bigrams/words). */
function termFreqMap(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const tok of tokens) {
    tf.set(tok, (tf.get(tok) ?? 0) + 1);
  }
  return tf;
}

export function sparseCosineSimilarity(aTokens: string[], bTokens: string[]): number {
  if (!aTokens.length || !bTokens.length) return 0;
  const a = termFreqMap(aTokens);
  const b = termFreqMap(bTokens);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [k, v] of a) {
    normA += v * v;
    const bv = b.get(k);
    if (bv) dot += v * bv;
  }
  for (const v of b.values()) normB += v * v;
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function denseCosineSimilarity(a: number[] | undefined, b: number[] | undefined): number {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i];
    const bv = b[i];
    if (!Number.isFinite(av) || !Number.isFinite(bv)) return 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA <= 0 || normB <= 0) return 0;
  return Math.max(0, dot / (Math.sqrt(normA) * Math.sqrt(normB)));
}

export function jaccardSimilarity(aTokens: string[], bTokens: string[]): number {
  if (!aTokens.length || !bTokens.length) return 0;
  const setA = new Set(aTokens);
  const setB = new Set(bTokens);
  let inter = 0;
  for (const tok of setA) if (setB.has(tok)) inter += 1;
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function normalizeWeights(w: MemoryRsiWeights): MemoryRsiWeights {
  const clamped: MemoryRsiWeights = {
    exact: Math.max(WEIGHT_BOUNDS.min, Math.min(WEIGHT_BOUNDS.max, w.exact)),
    bm25: Math.max(WEIGHT_BOUNDS.min, Math.min(WEIGHT_BOUNDS.max, w.bm25)),
    semantic: Math.max(WEIGHT_BOUNDS.min, Math.min(WEIGHT_BOUNDS.max, w.semantic)),
    recency: Math.max(WEIGHT_BOUNDS.min, Math.min(WEIGHT_BOUNDS.max, w.recency)),
    salience: Math.max(WEIGHT_BOUNDS.min, Math.min(WEIGHT_BOUNDS.max, w.salience)),
    reinforcement: Math.max(WEIGHT_BOUNDS.min, Math.min(WEIGHT_BOUNDS.max, w.reinforcement)),
  };
  const sum =
    clamped.exact + clamped.bm25 + clamped.semantic + clamped.recency + clamped.salience + clamped.reinforcement;
  return {
    exact: Number((clamped.exact / sum).toFixed(4)),
    bm25: Number((clamped.bm25 / sum).toFixed(4)),
    semantic: Number((clamped.semantic / sum).toFixed(4)),
    recency: Number((clamped.recency / sum).toFixed(4)),
    salience: Number((clamped.salience / sum).toFixed(4)),
    reinforcement: Number((clamped.reinforcement / sum).toFixed(4)),
  };
}

export function getRsiWeights(store: Store): MemoryRsiWeights {
  const raw = store.db.getMeta(WEIGHTS_META_KEY);
  if (!raw) return { ...DEFAULT_RSI_WEIGHTS };
  try {
    const parsed = JSON.parse(raw) as Partial<MemoryRsiWeights>;
    return normalizeWeights({
      exact: Number(parsed.exact ?? DEFAULT_RSI_WEIGHTS.exact),
      bm25: Number(parsed.bm25 ?? DEFAULT_RSI_WEIGHTS.bm25),
      semantic: Number(parsed.semantic ?? DEFAULT_RSI_WEIGHTS.semantic),
      recency: Number(parsed.recency ?? DEFAULT_RSI_WEIGHTS.recency),
      salience: Number(parsed.salience ?? DEFAULT_RSI_WEIGHTS.salience),
      reinforcement: Number(parsed.reinforcement ?? DEFAULT_RSI_WEIGHTS.reinforcement),
    });
  } catch {
    return { ...DEFAULT_RSI_WEIGHTS };
  }
}

export function saveRsiWeights(store: Store, weights: MemoryRsiWeights): MemoryRsiWeights {
  const normalized = normalizeWeights(weights);
  store.db.setMeta(WEIGHTS_META_KEY, JSON.stringify(normalized));
  return normalized;
}

/** Ebbinghaus-inspired effective salience considering time since last access. */
export function effectiveSalience(item: Pick<MemoryRsiItem, "salience" | "decayRate" | "lastAccessedAt" | "pinned" | "dimension">, now = new Date()): number {
  if (item.pinned || item.dimension === "boundaries") return Math.max(0.85, item.salience);
  const lastMs = Date.parse(item.lastAccessedAt);
  if (!Number.isFinite(lastMs)) return item.salience;
  const days = Math.max(0, (now.getTime() - lastMs) / 86_400_000);
  return item.salience * Math.exp(-Math.max(0, item.decayRate) * days);
}

export function listMemoryItems(
  store: Store,
  options: { layer?: MemoryLayer; status?: MemoryStatus; dimension?: ProfileDimension; monitorId?: string; limit?: number } = {},
): MemoryRsiItem[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (options.layer) {
    clauses.push("layer = ?");
    params.push(options.layer);
  }
  if (options.status) {
    clauses.push("status = ?");
    params.push(options.status);
  }
  if (options.dimension) {
    clauses.push("dimension = ?");
    params.push(options.dimension);
  }
  if (options.monitorId) {
    clauses.push("monitor_id = ?");
    params.push(options.monitorId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 100)));
  const rows = store.db.all<MemoryItemRow>(
    `SELECT * FROM memory_items ${where} ORDER BY pinned DESC, updated_at DESC LIMIT ?`,
    ...params,
    limit,
  );
  return rows.map(rowToItem);
}

export function getMemoryItem(store: Store, id: string): MemoryRsiItem | undefined {
  const row = store.db.get<MemoryItemRow>("SELECT * FROM memory_items WHERE id = ?", id);
  return row ? rowToItem(row) : undefined;
}

function hasOverlap(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  const set = new Set(a);
  return b.some((x) => set.has(x));
}

const CORRECTION_NEGATION_RE =
  /(不要再|不再|不要|不用|不必|别|禁止|取消|停止|改为|改成|改用|换成|修正|更正|instead of|no longer|switch to|stop |don't |do not )/i;
const CORRECTION_STRIP_RE =
  /(不要再|不再|不要|不用|不必|别|禁止|取消|停止|改为|改成|改用|换成|修正|更正|instead of|no longer|switch to|stop |don't |do not )/gi;

const LAYER_RANK: Record<MemoryLayer, number> = {
  episodic: 1,
  semantic: 2,
  core: 3,
};

function promoteLayer(existing: MemoryLayer, incoming: MemoryLayer): MemoryLayer {
  return LAYER_RANK[incoming] > LAYER_RANK[existing] ? incoming : existing;
}

function decayForMergedLayer(layer: MemoryLayer, existingDecay: number, incomingDecay: number): number {
  if (layer === "core") return 0;
  if (layer === "semantic") return Math.min(existingDecay, incomingDecay, 0.01);
  return Math.min(existingDecay, incomingDecay);
}

function detectNegationOrCorrection(content: string, sourceKind: MemorySourceKind): boolean {
  if (sourceKind === "user_correction") return true;
  return CORRECTION_NEGATION_RE.test(content);
}

function correctionMatchesPeer(
  content: string,
  newTokens: string[],
  strippedCompact: string,
  strippedTokens: string[],
  peer: MemoryRsiItem,
  inputEmbedding?: number[],
): boolean {
  const peerTokens = tokenizeForMemory(peer.content);
  const directSim = Math.max(
    0.6 * sparseCosineSimilarity(newTokens, peerTokens) + 0.4 * jaccardSimilarity(newTokens, peerTokens),
    denseCosineSimilarity(inputEmbedding, peer.embedding),
  );
  if (directSim >= 0.65) return true;
  if (strippedTokens.length >= 2) {
    const strippedSim =
      0.6 * sparseCosineSimilarity(strippedTokens, peerTokens) + 0.4 * jaccardSimilarity(strippedTokens, peerTokens);
    if (strippedSim >= 0.48) return true;
  }
  if (strippedCompact.length >= 4) {
    const peerCompact = canonicalMemoryText(peer.content).replace(/\s+/g, "");
    if (peerCompact.length >= 4 && (peerCompact.includes(strippedCompact) || strippedCompact.includes(peerCompact))) {
      return true;
    }
  }
  return false;
}

/**
 * Record a memory into the 4-layer Memory RSI store with automatic:
 * 1. Exact canonical-hash reinforcement
 * 2. Contradiction / user-correction superseding (same entity_key + dimension)
 * 3. Near-duplicate semantic merge (hybrid similarity >= 0.72)
 * 4. Fresh insertion otherwise
 */
export function recordMemoryItem(store: Store, input: RecordMemoryInput): RecordMemoryResult {
  const content = input.content.replace(/\s+/g, " ").trim();
  if (!content) throw new Error("记忆内容不能为空");
  if (Array.from(content).length > 800) throw new Error("单条记忆长度不能超过 800 字符");

  const dimension: ProfileDimension = VALID_DIMENSIONS.has(input.dimension ?? "")
    ? (input.dimension as ProfileDimension)
    : "interests";
  const layer: MemoryLayer = VALID_LAYERS.has(input.layer ?? "") ? (input.layer as MemoryLayer) : "episodic";
  const sourceKind: MemorySourceKind = input.sourceKind ?? "observation";
  const provenanceTags = [
    ...new Set([
      ...(input.provenanceTags ?? []),
      ...(input.originChatSessionId ? [`chat:${input.originChatSessionId}`] : []),
      ...(input.monitorId ? [`monitor:${input.monitorId}`] : []),
      ...(input.taskId ? [`task:${input.taskId}`] : []),
      ...(input.scheduleId ? [`schedule:${input.scheduleId}`] : []),
      ...(input.eventId ? [`event:${input.eventId}`] : []),
    ]),
  ]
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 16);
  const entityKeys = normalizeEntityKeys(input.entityKeys, content);
  const tags = normalizeTags([...(input.tags ?? []), ...provenanceTags], content);
  const hash = memoryContentHash(dimension, content);
  const now = input.now ?? new Date();
  const stamp = nowIso(now);

  const initialConfidence = clamp01(
    input.confidence ?? (sourceKind === "user_correction" ? 0.92 : layer === "core" ? 0.95 : 0.65),
  );
  const initialSalience = clamp01(
    input.salience ?? (dimension === "boundaries" ? 0.95 : sourceKind === "user_correction" ? 0.9 : 0.62),
  );
  const decayRate = Number.isFinite(input.decayRate)
    ? Math.max(0, Math.min(1, input.decayRate!))
    : layer === "episodic"
      ? 0.04
      : layer === "semantic"
        ? 0.01
        : 0;
  const pinned = Boolean(input.pinned || dimension === "boundaries");

  return store.db.transaction(() => {
    // 1. Exact canonical-hash hit -> reinforce existing active memory (and promote layer/global scope if upgraded)
    const exactRow = store.db.get<MemoryItemRow>(
      "SELECT * FROM memory_items WHERE content_hash = ? AND status = 'active' LIMIT 1",
      hash,
    );
    if (exactRow) {
      const existing = rowToItem(exactRow);
      const mergedEntities = [...new Set([...existing.entityKeys, ...entityKeys])].slice(0, 20);
      const mergedTags = [...new Set([...existing.tags, ...tags])].slice(0, 20);
      const mergedProvenance = [...new Set([...existing.provenanceTags, ...provenanceTags])].slice(0, 16);
      const nextConfidence = clamp01(Math.max(existing.confidence, initialConfidence) + 0.06);
      const nextSalience = clamp01(Math.max(existing.salience, initialSalience) + 0.06);
      const nextLayer = promoteLayer(existing.layer, layer);
      const nextDecay = decayForMergedLayer(nextLayer, existing.decayRate, decayRate);
      const nextMonitorId =
        nextLayer === "core" || !input.monitorId ? null : (existing.monitorId ?? input.monitorId ?? null);
      store.db.run(
        `UPDATE memory_items
            SET layer = ?, decay_rate = ?, monitor_id = ?, origin_chat_session_id = COALESCE(origin_chat_session_id, ?),
                task_id = COALESCE(task_id, ?), schedule_id = COALESCE(schedule_id, ?), event_id = COALESCE(event_id, ?),
                provenance_tags_json = ?, entity_keys_json = ?, tags_json = ?,
                confidence = ?, salience = ?, access_count = access_count + 1,
                evidence_count = evidence_count + 1, pinned = ?, updated_at = ?, last_accessed_at = ?
          WHERE id = ?`,
        nextLayer,
        nextDecay,
        nextMonitorId,
        input.originChatSessionId ?? null,
        input.taskId ?? null,
        input.scheduleId ?? null,
        input.eventId ?? null,
        JSON.stringify(mergedProvenance),
        JSON.stringify(mergedEntities),
        JSON.stringify(mergedTags),
        nextConfidence,
        nextSalience,
        existing.pinned || pinned ? 1 : 0,
        stamp,
        stamp,
        existing.id,
      );
      return { action: "reinforced", item: getMemoryItem(store, existing.id)!, affectedIds: [existing.id] };
    }

    // Load active items in the same dimension for contradiction & near-dup checks.
    const peers = store.db
      .all<MemoryItemRow>("SELECT * FROM memory_items WHERE status = 'active' AND dimension = ? LIMIT 300", dimension)
      .map(rowToItem);

    const newTokens = tokenizeForMemory(content);
    const isCorrection = Boolean(input.contradicts || detectNegationOrCorrection(content, sourceKind));

    // 2. Contradiction / correction superseding (by entity key overlap OR semantic/negation-stripped match)
    if (isCorrection) {
      const strippedText = content.replace(CORRECTION_STRIP_RE, " ").replace(/\s+/g, " ").trim();
      const strippedTokens = tokenizeForMemory(strippedText);
      const strippedCompact = canonicalMemoryText(strippedText).replace(/\s+/g, "");
      const conflicting = peers.filter((peer) => {
        if (input.monitorId && peer.monitorId && peer.monitorId !== input.monitorId) return false;
        if (entityKeys.length > 0 && hasOverlap(peer.entityKeys, entityKeys)) return true;
        return correctionMatchesPeer(content, newTokens, strippedCompact, strippedTokens, peer, input.embedding);
      });
      if (conflicting.length > 0) {
        const newId = `mem_${crypto.randomBytes(6).toString("hex")}`;
        store.db.run(
          `INSERT INTO memory_items (
             id, layer, dimension, status, content, content_hash, entity_keys_json, tags_json,
             source_kind, monitor_id, origin_chat_session_id, task_id, schedule_id, event_id, provenance_tags_json,
             confidence, salience, decay_rate, access_count, evidence_count,
             pinned, superseded_by, merged_from_json, embedding_json, created_at, updated_at, last_accessed_at
           ) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, NULL, ?, ?, ?, ?, ?)`,
          newId,
          layer,
          dimension,
          content,
          hash,
          JSON.stringify(entityKeys),
          JSON.stringify(tags),
          sourceKind,
          input.monitorId ?? null,
          input.originChatSessionId ?? null,
          input.taskId ?? null,
          input.scheduleId ?? null,
          input.eventId ?? null,
          JSON.stringify(provenanceTags),
          initialConfidence,
          initialSalience,
          decayRate,
          pinned ? 1 : 0,
          JSON.stringify(conflicting.map((c) => c.id)),
          input.embedding?.length ? JSON.stringify(input.embedding) : null,
          stamp,
          stamp,
          stamp,
        );
        for (const old of conflicting) {
          store.db.run(
            "UPDATE memory_items SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?",
            newId,
            stamp,
            old.id,
          );
        }
        return {
          action: "superseded",
          item: getMemoryItem(store, newId)!,
          affectedIds: conflicting.map((c) => c.id),
        };
      }
    }

    // 3. Near-duplicate merge (within same dimension & compatible layer; never swallow a correction into a positive peer)
    let bestPeer: MemoryRsiItem | undefined;
    let bestSim = 0;
    for (const peer of peers) {
      if (peer.monitorId && input.monitorId && peer.monitorId !== input.monitorId) continue;
      if (isCorrection && !detectNegationOrCorrection(peer.content, peer.sourceKind)) continue;
      const peerTokens = tokenizeForMemory(peer.content);
      const sparse = sparseCosineSimilarity(newTokens, peerTokens);
      const jaccard = jaccardSimilarity(newTokens, peerTokens);
      const dense = denseCosineSimilarity(input.embedding, peer.embedding);
      const sim = Math.max(0.6 * sparse + 0.4 * jaccard, dense);
      if (sim > bestSim) {
        bestSim = sim;
        bestPeer = peer;
      }
    }

    if (bestPeer && bestSim >= 0.72) {
      const keepContent = content.length >= bestPeer.content.length ? content : bestPeer.content;
      const mergedEntities = [...new Set([...bestPeer.entityKeys, ...entityKeys])].slice(0, 20);
      const mergedTags = [...new Set([...bestPeer.tags, ...tags])].slice(0, 20);
      const mergedProvenance = [...new Set([...bestPeer.provenanceTags, ...provenanceTags])].slice(0, 16);
      const nextConfidence = clamp01(Math.max(bestPeer.confidence, initialConfidence) + 0.08);
      const nextSalience = clamp01(Math.max(bestPeer.salience, initialSalience) + 0.06);
      const nextLayer = promoteLayer(bestPeer.layer, layer);
      const nextDecay = decayForMergedLayer(nextLayer, bestPeer.decayRate, decayRate);
      const nextMonitorId =
        nextLayer === "core" || !input.monitorId ? null : (bestPeer.monitorId ?? input.monitorId ?? null);
      const mergedFrom = [...new Set([...bestPeer.mergedFrom, hash])].slice(-20);
      store.db.run(
        `UPDATE memory_items
            SET layer = ?, decay_rate = ?, monitor_id = ?, origin_chat_session_id = COALESCE(origin_chat_session_id, ?),
                task_id = COALESCE(task_id, ?), schedule_id = COALESCE(schedule_id, ?), event_id = COALESCE(event_id, ?),
                provenance_tags_json = ?, content = ?, content_hash = ?,
                entity_keys_json = ?, tags_json = ?, confidence = ?, salience = ?,
                access_count = access_count + 1, evidence_count = evidence_count + 1,
                pinned = ?, merged_from_json = ?, updated_at = ?, last_accessed_at = ?
          WHERE id = ?`,
        nextLayer,
        nextDecay,
        nextMonitorId,
        input.originChatSessionId ?? null,
        input.taskId ?? null,
        input.scheduleId ?? null,
        input.eventId ?? null,
        JSON.stringify(mergedProvenance),
        keepContent,
        memoryContentHash(dimension, keepContent),
        JSON.stringify(mergedEntities),
        JSON.stringify(mergedTags),
        nextConfidence,
        nextSalience,
        bestPeer.pinned || pinned ? 1 : 0,
        JSON.stringify(mergedFrom),
        stamp,
        stamp,
        bestPeer.id,
      );
      return { action: "merged", item: getMemoryItem(store, bestPeer.id)!, affectedIds: [bestPeer.id] };
    }

    // 4. Fresh insert
    const id = `mem_${crypto.randomBytes(6).toString("hex")}`;
    store.db.run(
      `INSERT INTO memory_items (
         id, layer, dimension, status, content, content_hash, entity_keys_json, tags_json,
         source_kind, monitor_id, origin_chat_session_id, task_id, schedule_id, event_id, provenance_tags_json,
         confidence, salience, decay_rate, access_count, evidence_count,
         pinned, superseded_by, merged_from_json, embedding_json, created_at, updated_at, last_accessed_at
       ) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, NULL, '[]', ?, ?, ?, ?)`,
      id,
      layer,
      dimension,
      content,
      hash,
      JSON.stringify(entityKeys),
      JSON.stringify(tags),
      sourceKind,
      input.monitorId ?? null,
      input.originChatSessionId ?? null,
      input.taskId ?? null,
      input.scheduleId ?? null,
      input.eventId ?? null,
      JSON.stringify(provenanceTags),
      initialConfidence,
      initialSalience,
      decayRate,
      pinned ? 1 : 0,
      input.embedding?.length ? JSON.stringify(input.embedding) : null,
      stamp,
      stamp,
      stamp,
    );
    return { action: "inserted", item: getMemoryItem(store, id)!, affectedIds: [id] };
  });
}

/**
 * Hybrid Exact + Semantic Retrieval with Adaptive RSI Reranking.
 *
 * - Exact boundary items (`dimension === "boundaries"`) are guaranteed high priority when `includeBoundaries` is true.
 * - Entity keys (`entityKeys`) & `#tags` receive deterministic exact scoring.
 * - BM25 (IDF-weighted over active corpus) + sparse/dense cosine power semantic recall.
 * - Recency, Ebbinghaus salience, and reinforcement log-count complete the multi-signal score.
 */
export function recallMemories(store: Store, options: RecallMemoryOptions): RecallResult {
  const startHr = performance.now();
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(30, Math.floor(options.limit ?? 8)));
  const weights = getRsiWeights(store);
  const includeBoundaries = options.includeBoundaries ?? true;

  const activeRows = store.db.all<MemoryItemRow>(
    `SELECT * FROM memory_items
      WHERE status = 'active'
      ORDER BY pinned DESC,
               CASE dimension WHEN 'boundaries' THEN 1 ELSE 0 END DESC,
               CASE layer WHEN 'core' THEN 3 WHEN 'semantic' THEN 2 ELSE 1 END DESC,
               updated_at DESC
      LIMIT 1000`,
  );
  let pool = activeRows.map(rowToItem);

  if (options.dimensions?.length) {
    const dimSet = new Set(options.dimensions);
    pool = pool.filter((item) => dimSet.has(item.dimension) || (includeBoundaries && item.dimension === "boundaries"));
  }
  if (options.layers?.length) {
    const layerSet = new Set(options.layers);
    pool = pool.filter((item) => layerSet.has(item.layer) || (includeBoundaries && item.dimension === "boundaries"));
  }

  const queryText = options.query.trim();
  const queryTokens = tokenizeForMemory(queryText);
  const queryEntities = new Set(normalizeEntityKeys(options.entityKeys, queryText));
  const queryTags = new Set(normalizeTags(options.tags, queryText));

  // Precompute corpus DF and average doc length for BM25
  const docTokens = new Map<string, string[]>();
  const df = new Map<string, number>();
  let totalLen = 0;
  for (const item of pool) {
    const toks = tokenizeForMemory(`${item.content} ${item.entityKeys.join(" ")} ${item.tags.join(" ")}`);
    docTokens.set(item.id, toks);
    totalLen += toks.length;
    for (const uniq of new Set(toks)) {
      df.set(uniq, (df.get(uniq) ?? 0) + 1);
    }
  }
  const N = Math.max(1, pool.length);
  const avgDl = Math.max(1, totalLen / N);
  const k1 = 1.4;
  const b = 0.7;

  const scored: RecalledMemory[] = [];
  for (const item of pool) {
    const toks = docTokens.get(item.id) ?? [];
    const tf = termFreqMap(toks);

    // 1. Deterministic Exact Signal
    let exactScore = 0;
    let isBoundaryMatch = false;
    let isEntityMatch = false;
    if (includeBoundaries && item.dimension === "boundaries") {
      exactScore = Math.max(exactScore, 0.9);
      isBoundaryMatch = true;
    }
    if (queryEntities.size > 0 && item.entityKeys.some((k) => queryEntities.has(k))) {
      exactScore = 1.0;
      isEntityMatch = true;
    }
    if (queryTags.size > 0 && item.tags.some((t) => queryTags.has(t))) {
      exactScore = Math.max(exactScore, 0.85);
      isEntityMatch = true;
    }
    if (options.monitorId && item.monitorId === options.monitorId) {
      exactScore = Math.max(exactScore, 0.55);
    }

    // 2. BM25 lexical relevance (normalized to 0..1)
    let rawBm25 = 0;
    for (const qTok of new Set(queryTokens)) {
      const freq = tf.get(qTok) ?? 0;
      if (freq <= 0) continue;
      const docFreq = df.get(qTok) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      rawBm25 += idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (toks.length / avgDl))));
    }
    const bm25Score = rawBm25 > 0 ? 1 - Math.exp(-rawBm25 / 3.2) : 0;

    // 3. Semantic similarity (dense cosine when available, else sparse n-gram cosine)
    const sparseSem = sparseCosineSimilarity(queryTokens, toks);
    const denseSem = denseCosineSimilarity(options.queryEmbedding, item.embedding);
    const semScore = denseSem > 0 ? 0.65 * denseSem + 0.35 * sparseSem : sparseSem;

    // Skip completely unrelated non-boundary items when a query was supplied
    if (queryText && !isBoundaryMatch && !isEntityMatch && bm25Score < 0.04 && semScore < 0.06 && exactScore === 0) {
      continue;
    }

    // 4. Recency, Salience & Reinforcement
    const lastMs = Date.parse(item.lastAccessedAt);
    const ageDays = Number.isFinite(lastMs) ? Math.max(0, (now.getTime() - lastMs) / 86_400_000) : 30;
    const recencyScore = Math.exp(-0.05 * ageDays);
    const salienceScore = clamp01(effectiveSalience(item, now));
    const reinforcementScore = clamp01(Math.log1p(item.accessCount + item.evidenceCount) / Math.log1p(20));

    const layerBonus = item.layer === "core" ? 0.06 : item.layer === "semantic" ? 0.03 : 0;
    const score =
      weights.exact * exactScore +
      weights.bm25 * bm25Score +
      weights.semantic * semScore +
      weights.recency * recencyScore +
      weights.salience * salienceScore +
      weights.reinforcement * reinforcementScore +
      layerBonus;

    const matchKind: RecalledMemory["matchKind"] = isBoundaryMatch
      ? "exact_boundary"
      : isEntityMatch
        ? "exact_entity"
        : bm25Score > 0 && semScore > 0
          ? "hybrid"
          : "semantic";

    scored.push({
      item,
      score: Number(score.toFixed(4)),
      matchKind,
      breakdown: {
        exact: Number(exactScore.toFixed(4)),
        bm25: Number(bm25Score.toFixed(4)),
        semantic: Number(semScore.toFixed(4)),
        recency: Number(recencyScore.toFixed(4)),
        salience: Number(salienceScore.toFixed(4)),
        reinforcement: Number(reinforcementScore.toFixed(4)),
      },
    });
  }

  scored.sort((a, b) => b.score - a.score || b.item.confidence - a.item.confidence);
  const top = scored.slice(0, limit);
  const latencyMs = Number((performance.now() - startHr).toFixed(2));
  const retrievalId = `ret_${crypto.randomBytes(5).toString("hex")}`;
  const stamp = nowIso(now);

  if (options.recordTrace !== false) {
    store.db.run(
      `INSERT INTO memory_retrievals (id, query, monitor_id, returned_ids_json, strategy, latency_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      retrievalId,
      queryText.slice(0, 400),
      options.monitorId ?? null,
      JSON.stringify(top.map((r) => r.item.id)),
      options.queryEmbedding?.length ? "hybrid_dense" : "hybrid_local",
      latencyMs,
      stamp,
    );
    for (const hit of top) {
      store.db.run(
        "UPDATE memory_items SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?",
        stamp,
        hit.item.id,
      );
    }
  }

  return { retrievalId, results: top, weights, latencyMs };
}

/**
 * Apply RSI feedback (`helpful`, `irrelevant`, `outdated`, `contradicted`) to a memory item
 * and adaptively tune the retrieval weights within safe bounds so recall improves over time.
 */
export function recordMemoryFeedback(
  store: Store,
  input: {
    memoryId: string;
    signal: MemoryFeedbackSignal;
    retrievalId?: string;
    note?: string;
    matchedVia?: RecalledMemory["matchKind"];
    now?: Date;
  },
): { item: MemoryRsiItem; weights: MemoryRsiWeights } {
  const item = getMemoryItem(store, input.memoryId);
  if (!item) throw new Error(`找不到记忆条目：${input.memoryId}`);

  const stamp = nowIso(input.now ?? new Date());
  const feedbackId = `fb_${crypto.randomBytes(5).toString("hex")}`;

  let nextConfidence = item.confidence;
  let nextSalience = item.salience;
  let nextStatus: MemoryStatus = item.status;
  const weights = getRsiWeights(store);
  const step = 0.025;

  if (input.signal === "helpful") {
    nextConfidence = clamp01(item.confidence + 0.08);
    nextSalience = clamp01(item.salience + 0.1);
    if (input.matchedVia === "exact_entity" || input.matchedVia === "exact_boundary") {
      weights.exact += step;
    } else if (input.matchedVia === "semantic") {
      weights.semantic += step;
    } else {
      weights.bm25 += step * 0.6;
      weights.semantic += step * 0.4;
    }
    weights.reinforcement += step * 0.3;
  } else if (input.signal === "irrelevant") {
    nextSalience = clamp01(item.salience - 0.12);
    if (input.matchedVia === "semantic") {
      weights.semantic -= step;
      weights.exact += step * 0.6;
      weights.bm25 += step * 0.4;
    } else {
      weights.bm25 -= step * 0.5;
      weights.exact += step * 0.5;
    }
  } else if (input.signal === "outdated") {
    nextConfidence = clamp01(item.confidence - 0.25);
    nextSalience = clamp01(item.salience - 0.25);
    if (!item.pinned) nextStatus = "archived";
    weights.recency += step;
  } else if (input.signal === "contradicted") {
    nextConfidence = clamp01(item.confidence - 0.4);
    nextSalience = clamp01(item.salience - 0.35);
    if (!item.pinned) nextStatus = "superseded";
    weights.exact += step * 0.5;
    weights.recency += step * 0.5;
  }

  const nextWeights = store.db.transaction(() => {
    store.db.run(
      `INSERT INTO memory_feedback (id, memory_id, retrieval_id, signal, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      feedbackId,
      item.id,
      input.retrievalId ?? null,
      input.signal,
      input.note?.trim().slice(0, 300) ?? null,
      stamp,
    );
    store.db.run(
      "UPDATE memory_items SET confidence = ?, salience = ?, status = ?, updated_at = ? WHERE id = ?",
      nextConfidence,
      nextSalience,
      nextStatus,
      stamp,
      item.id,
    );
    return saveRsiWeights(store, weights);
  });

  return { item: getMemoryItem(store, item.id)!, weights: nextWeights };
}

/**
 * Periodic Memory RSI Consolidation & Forgetting cycle:
 * 1. Merge remaining near-duplicate active items in the same dimension
 * 2. Promote reinforced high-confidence L1 episodic memories -> L2 semantic memories
 * 3. Optionally sync top-confidence L2 memories into L3 `USER.md` (with versioned backup)
 * 4. Decay and archive stale, low-salience, unpinned L1 episodic memories
 */
export function consolidateMemoryRsi(
  store: Store,
  options: { syncToProfile?: boolean; archiveThreshold?: number; now?: Date } = {},
): ConsolidationResult {
  const now = options.now ?? new Date();
  const stamp = nowIso(now);
  const archiveThreshold = options.archiveThreshold ?? 0.18;
  const promotedToSemantic: string[] = [];
  const promotedToProfile: string[] = [];
  const mergedPairs: Array<{ kept: string; merged: string }> = [];
  const archivedIds: string[] = [];

  store.db.transaction(() => {
    const active = listMemoryItems(store, { status: "active", limit: 500 });

    // 1. Pairwise near-duplicate sweep within same dimension
    const removed = new Set<string>();
    for (let i = 0; i < active.length; i += 1) {
      const a = active[i];
      if (removed.has(a.id)) continue;
      const aTokens = tokenizeForMemory(a.content);
      for (let j = i + 1; j < active.length; j += 1) {
        const b = active[j];
        if (removed.has(b.id) || a.dimension !== b.dimension) continue;
        if (a.monitorId && b.monitorId && a.monitorId !== b.monitorId) continue;
        const bTokens = tokenizeForMemory(b.content);
        const sim = 0.6 * sparseCosineSimilarity(aTokens, bTokens) + 0.4 * jaccardSimilarity(aTokens, bTokens);
        if (sim < 0.78) continue;

        // Keep higher-layer or higher-confidence item
        const aScore = (a.layer === "core" ? 3 : a.layer === "semantic" ? 2 : 1) + a.confidence;
        const bScore = (b.layer === "core" ? 3 : b.layer === "semantic" ? 2 : 1) + b.confidence;
        const kept = aScore >= bScore ? a : b;
        const drop = kept.id === a.id ? b : a;
        removed.add(drop.id);
        mergedPairs.push({ kept: kept.id, merged: drop.id });

        const mergedEntities = [...new Set([...kept.entityKeys, ...drop.entityKeys])].slice(0, 20);
        const mergedTags = [...new Set([...kept.tags, ...drop.tags])].slice(0, 20);
        const nextConfidence = clamp01(Math.max(kept.confidence, drop.confidence) + 0.05);
        const nextSalience = clamp01(Math.max(kept.salience, drop.salience) + 0.05);
        const mergedFrom = [...new Set([...kept.mergedFrom, drop.id])].slice(-20);
        store.db.run(
          `UPDATE memory_items
              SET entity_keys_json = ?, tags_json = ?, confidence = ?, salience = ?,
                  evidence_count = evidence_count + ?, access_count = access_count + ?,
                  merged_from_json = ?, updated_at = ?
            WHERE id = ?`,
          JSON.stringify(mergedEntities),
          JSON.stringify(mergedTags),
          nextConfidence,
          nextSalience,
          drop.evidenceCount,
          drop.accessCount,
          JSON.stringify(mergedFrom),
          stamp,
          kept.id,
        );
        store.db.run(
          "UPDATE memory_items SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?",
          kept.id,
          stamp,
          drop.id,
        );
        // Keep the in-memory `kept` record synchronized in case it absorbs another duplicate in this sweep.
        kept.entityKeys = mergedEntities;
        kept.tags = mergedTags;
        kept.confidence = nextConfidence;
        kept.salience = nextSalience;
        kept.evidenceCount += drop.evidenceCount;
        kept.accessCount += drop.accessCount;
        kept.mergedFrom = mergedFrom;
        // If outer item `a` was the one superseded, stop comparing it against remaining peers
        // so it cannot mutate its dead row or create a dangling `superseded_by` chain.
        if (drop.id === a.id) break;
      }
    }

    // 2. Promote reinforced L1 episodic -> L2 semantic
    const refreshed = listMemoryItems(store, { status: "active", limit: 500 });
    for (const item of refreshed) {
      if (item.layer === "episodic" && item.confidence >= 0.78 && (item.evidenceCount >= 2 || item.accessCount >= 3)) {
        store.db.run(
          "UPDATE memory_items SET layer = 'semantic', decay_rate = 0.01, updated_at = ? WHERE id = ?",
          stamp,
          item.id,
        );
        promotedToSemantic.push(item.id);
      }
    }

    // 3. Ebbinghaus decay archival for stale unpinned L1 episodes
    const postPromote = listMemoryItems(store, { layer: "episodic", status: "active", limit: 500 });
    for (const item of postPromote) {
      if (item.pinned || item.dimension === "boundaries") continue;
      if (effectiveSalience(item, now) < archiveThreshold) {
        store.db.run("UPDATE memory_items SET status = 'archived', updated_at = ? WHERE id = ?", stamp, item.id);
        archivedIds.push(item.id);
      }
    }
  });

  // 4. Optional promotion of ultra-high-confidence L2 facts into L3 USER.md
  if (options.syncToProfile) {
    const semantic = listMemoryItems(store, { layer: "semantic", status: "active", limit: 100 });
    for (const item of semantic) {
      if (item.confidence >= 0.88 && item.evidenceCount >= 2 && Array.from(item.content).length <= MAX_ENTRY_CHARS) {
        try {
          appendProfileEntry(store, item.dimension, item.content);
          store.db.run(
            "UPDATE memory_items SET layer = 'core', pinned = 1, decay_rate = 0, updated_at = ? WHERE id = ?",
            stamp,
            item.id,
          );
          promotedToProfile.push(item.id);
        } catch {
          // Ignore entries rejected by USER.md format constraints
        }
      }
    }
  }

  return { promotedToSemantic, promotedToProfile, mergedPairs, archivedIds };
}

export function memoryRsiStats(store: Store): MemoryRsiStats {
  const byLayer: Record<MemoryLayer, number> = { episodic: 0, semantic: 0, core: 0 };
  const byStatus: Record<MemoryStatus, number> = { active: 0, superseded: 0, archived: 0 };
  const rows = store.db.all<{ layer: string; status: string; n: number }>(
    "SELECT layer, status, COUNT(*) AS n FROM memory_items GROUP BY layer, status",
  );
  let total = 0;
  for (const r of rows) {
    const count = Number(r.n ?? 0);
    total += count;
    if (r.layer === "episodic" || r.layer === "semantic" || r.layer === "core") byLayer[r.layer] += count;
    if (r.status === "active" || r.status === "superseded" || r.status === "archived") byStatus[r.status] += count;
  }

  const fbRows = store.db.all<{ signal: string; n: number }>(
    "SELECT signal, COUNT(*) AS n FROM memory_feedback GROUP BY signal",
  );
  const feedback: Record<MemoryFeedbackSignal, number> = {
    helpful: 0,
    irrelevant: 0,
    outdated: 0,
    contradicted: 0,
  };
  for (const r of fbRows) {
    if (r.signal in feedback) feedback[r.signal as MemoryFeedbackSignal] = Number(r.n ?? 0);
  }

  return {
    total,
    byLayer,
    byStatus,
    retrievals: store.db.count("memory_retrievals"),
    feedback,
    weights: getRsiWeights(store),
  };
}

/** Format top recalled RSI memories for injection into worker/chat prompt packs. */
export function buildRsiMemoryContext(
  store: Store,
  options: { query?: string; monitorId?: string; entityKeys?: string[]; limit?: number; maxChars?: number } = {},
): string {
  const query = (options.query ?? "").trim();
  const activeCount = store.db.count("memory_items", "status = 'active'");
  if (activeCount === 0) return "";
  const { results } = recallMemories(store, {
    query,
    monitorId: options.monitorId,
    entityKeys: options.entityKeys,
    limit: options.limit ?? 6,
    includeBoundaries: true,
    recordTrace: Boolean(query),
  });
  if (!results.length) return "";
  const maxChars = options.maxChars ?? 900;
  const lines: string[] = [];
  let used = 0;
  for (const hit of results) {
    const tag = hit.item.layer === "core" ? "核心" : hit.item.layer === "semantic" ? "语义" : "情景";
    const line = `- [${tag}/${hit.item.dimension}] ${hit.item.content}`;
    if (used + line.length + 1 > maxChars && lines.length > 0) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

/**
 * Reconcile USER.md profile edits/deletions/restores into Memory RSI so removed
 * facts never linger as active ghosts and newly edited facts become recallable.
 */
export function syncProfileDiffToMemoryRsi(
  store: Store,
  beforeEntries: ReadonlyArray<{ dimension: ProfileDimension; text: string }>,
  afterEntries: ReadonlyArray<{ dimension: ProfileDimension; text: string }>,
  now = new Date(),
): { archived: number; recorded: number } {
  const afterHashes = new Set(afterEntries.map((e) => memoryContentHash(e.dimension, e.text)));
  const beforeHashes = new Set(beforeEntries.map((e) => memoryContentHash(e.dimension, e.text)));
  const stamp = nowIso(now);
  let archived = 0;
  let recorded = 0;

  store.db.transaction(() => {
    for (const entry of beforeEntries) {
      const hash = memoryContentHash(entry.dimension, entry.text);
      if (afterHashes.has(hash)) continue;
      const rows = store.db.all<{ id: string }>(
        "SELECT id FROM memory_items WHERE content_hash = ? AND status = 'active'",
        hash,
      );
      for (const row of rows) {
        store.db.run(
          "UPDATE memory_items SET status = 'archived', pinned = 0, updated_at = ? WHERE id = ?",
          stamp,
          row.id,
        );
        archived += 1;
      }
    }
  });

  for (const entry of afterEntries) {
    const hash = memoryContentHash(entry.dimension, entry.text);
    if (beforeHashes.has(hash)) continue;
    try {
      recordMemoryItem(store, {
        content: entry.text,
        dimension: entry.dimension,
        layer: "core",
        sourceKind: "profile_sync",
        confidence: 0.92,
        salience: entry.dimension === "boundaries" ? 0.96 : 0.85,
        now,
      });
      recorded += 1;
    } catch {
      // keep USER.md write authoritative
    }
  }

  return { archived, recorded };
}
