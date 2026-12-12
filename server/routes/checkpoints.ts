import type express from "express";
import type { Store } from "../store.js";
import type { Task } from "../types.js";
import {
  listActiveCheckpoints,
  readCheckpoint,
  toCheckpointView,
  type CheckpointView,
  type TaskCheckpoint,
} from "../checkpoints.js";

type Fail = (res: express.Response, status: number, code: string, error: string) => void;

/**
 * Reconcile the checkpoint file with the task row: a checkpoint still says
 * `running` after an in-process lease expiry requeued the task, and an
 * interrupted checkpoint is stale once its task reached a terminal state.
 */
export function checkpointViewFor(checkpoint: TaskCheckpoint, task: Task | undefined): CheckpointView {
  const view = toCheckpointView(checkpoint);
  if (!task) return view;
  if (view.status === "running" || view.status === "interrupted") {
    if (task.status === "queued") return { ...view, status: "interrupted" };
    if (task.status === "running") return { ...view, status: view.status === "interrupted" ? "interrupted" : "running" };
    if (task.status === "done") return { ...view, status: "done" };
    if (task.status === "cancelled") return { ...view, status: "cancelled" };
    if (task.status === "failed") return { ...view, status: "failed" };
  }
  return view;
}

/** Task progress checkpoints (resume-after-disconnect), read-only. */
export function registerCheckpointRoutes(
  app: express.Router,
  { store, fail }: { store: Store; fail: Fail },
): void {
  app.get("/api/tasks/:id/checkpoint", (req, res) => {
    const task = store.getTask(req.params.id);
    if (!task) return fail(res, 404, "not_found", "task not found");
    const checkpoint = readCheckpoint(store.dir, task.id);
    res.json({ ok: true, checkpoint: checkpoint ? checkpointViewFor(checkpoint, task) : null });
  });

  app.get("/api/checkpoints/active", (_req, res) => {
    const items = listActiveCheckpoints(store.dir)
      .map((checkpoint) => {
        const task = store.getTask(checkpoint.taskId);
        if (!task) return undefined;
        const view = checkpointViewFor(checkpoint, task);
        if (view.status !== "running" && view.status !== "interrupted") return undefined;
        return {
          ...view,
          title: task.title,
          taskStatus: task.status,
          monitorId: task.monitorId,
          scheduleId: task.scheduleId,
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    res.json({ ok: true, checkpoints: items });
  });
}
