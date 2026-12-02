import type { Store } from "./store.js";
import type { Task } from "./types.js";

export interface RelatedTask {
  id: string;
  title: string;
  status: Task["status"];
  summary?: string;
  finishedAt?: string;
  reason: "same_item" | "same_topic";
  score: number;
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function trigrams(text: string): Set<string> {
  const clean = normalize(text);
  const grams = new Set<string>();
  if (clean.length < 3) {
    if (clean) grams.add(clean);
    return grams;
  }
  for (let index = 0; index <= clean.length - 3; index += 1) grams.add(clean.slice(index, index + 3));
  return grams;
}

/** Jaccard-ish overlap over character trigrams; works for Chinese and English titles. */
export function titleSimilarity(left: string, right: string): number {
  const a = trigrams(left);
  const b = trigrams(right);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

/**
 * Read-only related-task lookup. Uses only stored summaries and metadata: a
 * worker never receives another run's transcript. Items with the same external
 * id always count as related; otherwise titles must overlap enough.
 */
export function findRelatedTasks(store: Store, task: Task, limit = 3, minScore = 0.3): RelatedTask[] {
  // Always include exact external_id matches (even older than the 80-row
  // recent window) so long-horizon same-item history is never lost.
  const candidates = store.db.all<{
    id: string;
    monitor_id: string | null;
    external_id: string;
    title: string;
    status: string;
    summary: string | null;
    finished_at: string | null;
  }>(
    `SELECT id, monitor_id, external_id, title, status, summary, finished_at
       FROM tasks
      WHERE id != ? AND status IN ('done', 'cancelled')
        AND (
          (external_id = ? AND external_id != '')
          OR id IN (
            SELECT id FROM tasks
             WHERE id != ? AND status IN ('done', 'cancelled')
             ORDER BY finished_at DESC LIMIT 80
          )
        )
      ORDER BY finished_at DESC`,
    task.id,
    task.externalId ?? "",
    task.id,
  );

  const taskExternalId = (task.externalId ?? "").trim();
  const scored: RelatedTask[] = [];
  for (const candidate of candidates) {
    const candidateExternalId = (candidate.external_id ?? "").trim();
    const sameItem = Boolean(taskExternalId) && candidateExternalId === taskExternalId;
    const score = sameItem ? 1 : titleSimilarity(candidate.title, task.title);
    if (!sameItem && score < minScore) continue;
    scored.push({
      id: candidate.id,
      title: candidate.title,
      status: candidate.status as Task["status"],
      summary: candidate.summary ?? undefined,
      finishedAt: candidate.finished_at ?? undefined,
      reason: sameItem ? "same_item" : "same_topic",
      score,
    });
  }

  scored.sort((left, right) => right.score - left.score || (right.finishedAt ?? "").localeCompare(left.finishedAt ?? ""));
  return scored.slice(0, limit);
}
