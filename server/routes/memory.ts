import type express from "express";
import type { Store } from "../store.js";
import {
  consolidateMemoryRsi,
  listMemoryItems,
  memoryRsiStats,
  recallMemories,
  recordMemoryFeedback,
  recordMemoryItem,
  syncProfileDiffToMemoryRsi,
  type MemoryFeedbackSignal,
  type MemoryLayer,
  type MemorySourceKind,
  type MemoryStatus,
  type RecalledMemory,
} from "../memory-rsi.js";
import { recordActivity, type RecordActivityResult } from "../activity-journal.js";
import {
  PROFILE_DIMENSIONS,
  appendProfileEntry,
  deleteProfileEntry,
  listHistoryJournals,
  listProfileRevisions,
  memoryRoot,
  parseProfileEntries,
  readHistoryJournal,
  readProfile,
  restoreProfileRevision,
  updateProfileEntry,
  writeProfile,
  type ProfileDimension,
} from "../memory.js";

const VALID_MEMORY_SOURCE_KINDS = new Set([
  "observation",
  "user_correction",
  "chat_conclusion",
  "task_result",
  "bookmark",
  "artifact_saved",
  "consolidation",
  "profile_sync",
]);
const VALID_MEMORY_MATCH_KINDS = new Set(["exact_boundary", "exact_entity", "hybrid", "semantic"]);

export interface MemoryRouteDeps {
  store: Store;
  fail: (res: express.Response, status: number, code: string, error: string) => void;
  intParam: (raw: unknown, fallback: number, min: number, max: number) => number;
  onActivity?: (result: RecordActivityResult) => void;
}

/** Register profile memory (`USER.md`), revisions, provenance journal, and 4-layer Memory RSI routes. */
export function registerMemoryRoutes(app: express.Router, { store, fail, intParam, onActivity }: MemoryRouteDeps): void {
  app.get("/api/memory", (_req, res) => {
    const raw = readProfile(store);
    res.json({
      ok: true,
      memory: {
        root: memoryRoot(store),
        raw,
        dimensions: PROFILE_DIMENSIONS,
        entries: parseProfileEntries(raw),
      },
    });
  });

  app.post("/api/memory/append", (req, res) => {
    const dimension = String(req.body?.dimension ?? "") as ProfileDimension;
    const content = typeof req.body?.content === "string" ? req.body.content : "";
    if (!PROFILE_DIMENSIONS.some((item) => item.id === dimension)) return fail(res, 400, "bad_dimension", "未知的画像维度");
    try {
      const raw = appendProfileEntry(store, dimension, content);
      try {
        recordMemoryItem(store, { content, dimension, layer: "semantic", sourceKind: "profile_sync", confidence: 0.85 });
      } catch {
        // keep USER.md write authoritative
      }
      const act = recordActivity(store, {
        kind: "memory",
        source: "用户画像",
        title: `新增画像条目（${dimension}）`,
        summary: content.replace(/\s+/g, " ").slice(0, 140),
        targetRef: "profile:USER.md",
        url: "#/settings",
        dedupeKey: "profile_edit:USER.md",
        coalesceWindowMs: 20 * 60_000,
        metadata: { actor: "user", dimension },
      });
      onActivity?.(act);
      res.json({ ok: true, raw, entries: parseProfileEntries(raw) });
    } catch (error) {
      fail(res, 400, "memory_append_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.patch("/api/memory/entry", (req, res) => {
    const dimension = String(req.body?.dimension ?? "") as ProfileDimension;
    if (!PROFILE_DIMENSIONS.some((item) => item.id === dimension)) return fail(res, 400, "bad_dimension", "未知的画像维度");
    const line = Number(req.body?.line);
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    try {
      const before = parseProfileEntries(readProfile(store));
      const raw = updateProfileEntry(store, dimension, line, text);
      const after = parseProfileEntries(raw);
      try {
        syncProfileDiffToMemoryRsi(store, before, after);
      } catch {
        // keep USER.md write authoritative
      }
      onActivity?.(
        recordActivity(store, {
          kind: "memory",
          source: "用户画像",
          title: `修改画像条目（${dimension}）`,
          summary: text.replace(/\s+/g, " ").slice(0, 140),
          targetRef: "profile:USER.md",
          url: "#/settings",
          dedupeKey: "profile_edit:USER.md",
          coalesceWindowMs: 20 * 60_000,
          metadata: { actor: "user", dimension, action: "update_entry" },
        }),
      );
      res.json({ ok: true, raw, entries: after });
    } catch (error) {
      fail(res, 400, "memory_update_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.delete("/api/memory/entry", (req, res) => {
    const dimension = String(req.query.dimension ?? "") as ProfileDimension;
    if (!PROFILE_DIMENSIONS.some((item) => item.id === dimension)) return fail(res, 400, "bad_dimension", "未知的画像维度");
    const line = Number(req.query.line);
    try {
      const before = parseProfileEntries(readProfile(store));
      const raw = deleteProfileEntry(store, dimension, line);
      const after = parseProfileEntries(raw);
      try {
        syncProfileDiffToMemoryRsi(store, before, after);
      } catch {
        // keep USER.md write authoritative
      }
      onActivity?.(
        recordActivity(store, {
          kind: "memory",
          source: "用户画像",
          title: `删除画像条目（${dimension}）`,
          summary: `当前剩余 ${after.length} 条长期画像记录。`,
          targetRef: "profile:USER.md",
          url: "#/settings",
          dedupeKey: "profile_edit:USER.md",
          coalesceWindowMs: 20 * 60_000,
          metadata: { actor: "user", dimension, action: "delete_entry" },
        }),
      );
      res.json({ ok: true, raw, entries: after });
    } catch (error) {
      fail(res, 400, "memory_delete_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.get("/api/memory/revisions", (_req, res) => {
    res.json({ ok: true, revisions: listProfileRevisions(store) });
  });

  app.get("/api/memory/journal", (req, res) => {
    const date = typeof req.query.date === "string" && req.query.date.trim() ? req.query.date.trim() : undefined;
    try {
      const journal = readHistoryJournal(store, date);
      res.json({ ok: true, ...journal, dates: listHistoryJournals(store) });
    } catch (error) {
      fail(res, 400, "bad_date", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/memory/revisions/:name/restore", (req, res) => {
    try {
      const before = parseProfileEntries(readProfile(store));
      const raw = restoreProfileRevision(store, req.params.name);
      const after = parseProfileEntries(raw);
      try {
        syncProfileDiffToMemoryRsi(store, before, after);
      } catch {
        // keep USER.md write authoritative
      }
      onActivity?.(
        recordActivity(store, {
          kind: "memory",
          source: "用户画像",
          title: `回滚用户画像历史版本（${req.params.name}）`,
          summary: `已恢复画像修订版本 ${req.params.name}（共 ${after.length} 条记录）。`,
          targetRef: "profile:USER.md",
          url: "#/settings",
          dedupeKey: `profile_restore:${req.params.name}:${Math.floor(Date.now() / 10_000)}`,
          metadata: { actor: "user", revision: req.params.name },
        }),
      );
      res.json({ ok: true, raw, entries: after });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fail(res, /不存在|ENOENT/.test(message) ? 404 : 400, "memory_restore_failed", message);
    }
  });

  app.put("/api/memory", (req, res) => {
    const raw = typeof req.body?.raw === "string" ? req.body.raw : undefined;
    if (raw === undefined) return fail(res, 400, "bad_request", "需要 raw 文本");
    try {
      const before = parseProfileEntries(readProfile(store));
      writeProfile(store, raw);
      const after = parseProfileEntries(readProfile(store));
      try {
        syncProfileDiffToMemoryRsi(store, before, after);
      } catch {
        // keep USER.md write authoritative
      }
      const act = recordActivity(store, {
        kind: "memory",
        source: "用户画像",
        title: "编辑并保存长期用户画像（USER.md）",
        summary: `当前共维护 ${after.length} 条个人画像与偏好记录。`,
        targetRef: "profile:USER.md",
        url: "#/settings",
        dedupeKey: "profile_edit:USER.md",
        coalesceWindowMs: 20 * 60_000,
        metadata: { actor: "user", entryCount: after.length },
      });
      onActivity?.(act);
      res.json({ ok: true, entries: after });
    } catch (error) {
      fail(res, 400, "memory_write_failed", error instanceof Error ? error.message : String(error));
    }
  });

  // --------------------------------------------------------------- memory RSI

  app.get("/api/memory/rsi", (req, res) => {
    const layer =
      typeof req.query.layer === "string" && ["episodic", "semantic", "core"].includes(req.query.layer)
        ? (req.query.layer as MemoryLayer)
        : undefined;
    const status =
      typeof req.query.status === "string" && ["active", "superseded", "archived"].includes(req.query.status)
        ? (req.query.status as MemoryStatus)
        : "active";
    const limit = intParam(req.query.limit, 60, 1, 200);
    res.json({
      ok: true,
      stats: memoryRsiStats(store),
      items: listMemoryItems(store, { layer, status, limit }),
    });
  });

  app.post("/api/memory/rsi/record", (req, res) => {
    const body = req.body ?? {};
    const content = typeof body.content === "string" ? body.content : "";
    if (!content.trim()) return fail(res, 400, "bad_request", "需要 content");
    const rawSourceKind = typeof body.sourceKind === "string" ? body.sourceKind.trim() : "";
    if (rawSourceKind && !VALID_MEMORY_SOURCE_KINDS.has(rawSourceKind)) {
      return fail(res, 400, "bad_source_kind", `不支持的 sourceKind：${rawSourceKind}`);
    }
    const parsedConfidence = body.confidence !== undefined && body.confidence !== null && body.confidence !== "" ? Number(body.confidence) : undefined;
    const parsedSalience = body.salience !== undefined && body.salience !== null && body.salience !== "" ? Number(body.salience) : undefined;
    try {
      const result = recordMemoryItem(store, {
        content,
        dimension: typeof body.dimension === "string" ? (body.dimension as ProfileDimension) : undefined,
        layer: typeof body.layer === "string" ? (body.layer as MemoryLayer) : undefined,
        entityKeys: Array.isArray(body.entityKeys) ? body.entityKeys.map(String) : undefined,
        tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
        sourceKind: rawSourceKind ? (rawSourceKind as MemorySourceKind) : undefined,
        monitorId: typeof body.monitorId === "string" ? body.monitorId : undefined,
        confidence: parsedConfidence !== undefined && Number.isFinite(parsedConfidence) ? parsedConfidence : undefined,
        salience: parsedSalience !== undefined && Number.isFinite(parsedSalience) ? parsedSalience : undefined,
        pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
        contradicts: typeof body.contradicts === "boolean" ? body.contradicts : undefined,
      });
      onActivity?.(
        recordActivity(store, {
          kind: "memory",
          source: "四层记忆库",
          title: `手动录入长期记忆（${body.layer || "episodic"}）`,
          summary: content.replace(/\s+/g, " ").slice(0, 140),
          targetRef: "memory_rsi",
          url: "#/settings",
          dedupeKey: `memory_rsi:${Math.floor(Date.now() / 5_000)}`,
          coalesceWindowMs: 15 * 60_000,
          metadata: { actor: "user", layer: body.layer || "episodic" },
        }),
      );
      res.json({ ok: true, ...result, stats: memoryRsiStats(store) });
    } catch (error) {
      fail(res, 400, "memory_rsi_record_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/memory/rsi/recall", (req, res) => {
    const body = req.body ?? {};
    const query = typeof body.query === "string" ? body.query : "";
    const limit = intParam(body.limit, 8, 1, 50);
    try {
      const result = recallMemories(store, {
        query,
        monitorId: typeof body.monitorId === "string" ? body.monitorId : undefined,
        entityKeys: Array.isArray(body.entityKeys) ? body.entityKeys.map(String) : undefined,
        tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
        limit,
        includeBoundaries: typeof body.includeBoundaries === "boolean" ? body.includeBoundaries : true,
      });
      res.json({ ok: true, ...result });
    } catch (error) {
      fail(res, 400, "memory_rsi_recall_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/memory/rsi/feedback", (req, res) => {
    const body = req.body ?? {};
    const memoryId = typeof body.memoryId === "string" ? body.memoryId.trim() : "";
    const signal = typeof body.signal === "string" ? body.signal : "";
    if (!memoryId) return fail(res, 400, "bad_request", "需要 memoryId");
    if (!["helpful", "irrelevant", "outdated", "contradicted"].includes(signal)) {
      return fail(res, 400, "bad_signal", "signal 必须是 helpful / irrelevant / outdated / contradicted");
    }
    const rawMatchedVia = typeof body.matchedVia === "string" ? body.matchedVia.trim() : "";
    if (rawMatchedVia && !VALID_MEMORY_MATCH_KINDS.has(rawMatchedVia)) {
      return fail(res, 400, "bad_matched_via", `不支持的 matchedVia：${rawMatchedVia}`);
    }
    try {
      const updated = recordMemoryFeedback(store, {
        memoryId,
        signal: signal as MemoryFeedbackSignal,
        retrievalId: typeof body.retrievalId === "string" ? body.retrievalId : undefined,
        note: typeof body.note === "string" ? body.note : undefined,
        matchedVia: rawMatchedVia ? (rawMatchedVia as RecalledMemory["matchKind"]) : undefined,
      });
      res.json({ ok: true, ...updated, stats: memoryRsiStats(store) });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      fail(res, /找不到/.test(msg) ? 404 : 400, "memory_rsi_feedback_failed", msg);
    }
  });

  app.post("/api/memory/rsi/consolidate", (req, res) => {
    const syncToProfile = Boolean(req.body?.syncToProfile);
    try {
      const result = consolidateMemoryRsi(store, { syncToProfile });
      res.json({ ok: true, result, stats: memoryRsiStats(store) });
    } catch (error) {
      fail(res, 400, "memory_rsi_consolidate_failed", error instanceof Error ? error.message : String(error));
    }
  });
}
