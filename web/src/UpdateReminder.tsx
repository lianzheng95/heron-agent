import { useCallback, useEffect, useRef, useState } from "react";
import { getUpdateSnapshot } from "./api";
import type { UpdateSnapshot } from "./types";

/** Fired by the SSE handler when a running app discovers a release (daily check). */
export const UPDATE_AVAILABLE_EVENT = "heron:update-available";

const POLL_MS = 2_000;
const POLL_LIMIT_MS = 90_000;

function reminderKey(snapshot: UpdateSnapshot): string {
  // One reminder per app launch (= per server start) and version.
  return `heron:update-reminded:${snapshot.serviceStartedAt}:${snapshot.latest?.version ?? ""}`;
}

function alreadyReminded(snapshot: UpdateSnapshot): boolean {
  try {
    return sessionStorage.getItem(reminderKey(snapshot)) === "1";
  } catch {
    return false;
  }
}

function markReminded(snapshot: UpdateSnapshot): void {
  try {
    sessionStorage.setItem(reminderKey(snapshot), "1");
  } catch {
    // storage unavailable: the reminder may show again after a reload
  }
}

/**
 * Launch-time update reminder.
 *
 * Every time Heron is opened, the local server checks the release feed once.
 * This card waits for that check and, while a newer version exists, reminds
 * the user once per launch — even if the same version was announced before —
 * until they install it. The notification centre still records each version
 * only once. The card stays until dismissed (no auto-hide), and leads straight
 * into the update centre.
 */
export function UpdateReminder({
  enabled,
  suppressed,
  onOpen,
}: {
  enabled: boolean;
  /** The update centre is already open: never stack the card on top of it. */
  suppressed: boolean;
  onOpen: () => void;
}) {
  const [snapshot, setSnapshot] = useState<UpdateSnapshot | null>(null);
  const cancelledRef = useRef(false);

  const evaluate = useCallback((next: UpdateSnapshot) => {
    if (next.available && next.latest && !alreadyReminded(next)) setSnapshot(next);
  }, []);

  // Wait for this launch's startup check, then decide once.
  useEffect(() => {
    if (!enabled) return;
    cancelledRef.current = false;
    const startedAt = Date.now();
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await getUpdateSnapshot();
        if (cancelledRef.current) return;
        if (next.startupCheckDone || Date.now() - startedAt > POLL_LIMIT_MS) {
          evaluate(next);
          return;
        }
      } catch {
        if (Date.now() - startedAt > POLL_LIMIT_MS) return;
      }
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      cancelledRef.current = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [enabled, evaluate]);

  // A release discovered while the app keeps running (daily check).
  useEffect(() => {
    if (!enabled) return;
    const onAvailable = () => {
      void getUpdateSnapshot()
        .then(evaluate)
        .catch(() => undefined);
    };
    window.addEventListener(UPDATE_AVAILABLE_EVENT, onAvailable);
    return () => window.removeEventListener(UPDATE_AVAILABLE_EVENT, onAvailable);
  }, [enabled, evaluate]);

  // Opening the update centre by any route counts as having seen the reminder.
  useEffect(() => {
    if (!suppressed || !snapshot) return;
    markReminded(snapshot);
    setSnapshot(null);
  }, [suppressed, snapshot]);

  if (!enabled || !snapshot?.latest) return null;
  if (suppressed) return null;

  const dismiss = () => {
    markReminded(snapshot);
    setSnapshot(null);
  };
  const release = snapshot.latest;

  return (
    <div className="update-reminder" role="status" aria-live="polite" aria-label="发现新版本">
      <strong>
        Heron v{release.version} 可以更新了{release.mandatory ? "（重要更新）" : ""}
      </strong>
      <p>
        当前版本 v{snapshot.currentVersion}。更新不会影响已完成的工作，正在进行的任务会在新版本里从断点继续；安装前会自动备份数据。
      </p>
      <div className="update-actions">
        <button type="button" className="ghost-btn" onClick={dismiss}>
          稍后
        </button>
        <button
          type="button"
          className="primary-btn"
          onClick={() => {
            dismiss();
            onOpen();
          }}
        >
          查看更新
        </button>
      </div>
    </div>
  );
}
