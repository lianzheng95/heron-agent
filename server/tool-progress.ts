import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";

// A gateway tool can make many separately timed requests. Relay activity
// only to its own worker, including requests from plugin SDKs. Never inspect
// URLs, headers or bodies, and ignore detached work after the tool returns.
const active = new AsyncLocalStorage<() => void>();
const activity = () => active.getStore()?.();
channel("undici:request:create").subscribe(activity);
channel("http.client.request.start").subscribe(activity);

export async function withToolProgress<T>(notify: () => void, run: () => Promise<T>): Promise<T> {
  let open = true;
  let last = -Infinity;
  try {
    return await active.run(() => {
      const now = Date.now();
      if (!open || now - last < 1000) return;
      last = now;
      notify();
    }, run);
  } finally {
    open = false;
  }
}
