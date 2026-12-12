import { useEffect, useRef } from "react";
import { getCurrentUser } from "../api";
import type { ControlPlaneEvent } from "../types";

/**
 * Subscribe to the control-plane Server-Sent Events stream (`GET /api/stream`)
 * so UI updates arrive immediately without 2.5s full-state polling.
 * Automatically triggers native desktop notifications when running in Electron.
 */
export function useEventStream(opts: {
  enabled: boolean;
  user?: string | null;
  onEvent: (event: ControlPlaneEvent) => void;
}): void {
  const onEventRef = useRef(opts.onEvent);
  onEventRef.current = opts.onEvent;

  useEffect(() => {
    if (!opts.enabled) return;
    const username = opts.user || getCurrentUser();
    const qs = username ? `?user=${encodeURIComponent(username)}` : "";
    const url = `/api/stream${qs}`;
    let closed = false;
    let es: EventSource | null = null;
    let retryTimer: number | undefined;

    const connect = () => {
      if (closed) return;
      try {
        es = new EventSource(url);
      } catch {
        retryTimer = window.setTimeout(connect, 5_000);
        return;
      }
      es.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(msg.data) as ControlPlaneEvent;
          if (!parsed || typeof parsed.type !== "string") return;
          if (parsed.type === "notification" && parsed.title) {
            if (window.heronDesktop?.notify) {
              void window.heronDesktop.notify(parsed.title, parsed.body ?? "");
            } else if (
              localStorage.getItem("alwayson:notify") === "1" &&
              typeof Notification !== "undefined" &&
              Notification.permission === "granted"
            ) {
              try {
                new Notification(parsed.title, { body: parsed.body ?? "" });
              } catch {
                // ignore browser notification failure
              }
            }
          }
          onEventRef.current(parsed);
        } catch {
          // ignore non-JSON frames
        }
      };
      es.onerror = () => {
        es?.close();
        es = null;
        if (!closed) {
          retryTimer = window.setTimeout(connect, 4_000);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      es?.close();
    };
  }, [opts.enabled, opts.user]);
}
