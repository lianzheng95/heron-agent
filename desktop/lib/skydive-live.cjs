// Compare only the authorized foreground client. Keep at most one earlier
// changed frame during the upload cooldown, never across a focus boundary.
const { createHash } = require("node:crypto");
const { diffFrame } = require("./open-skydive/frame-delta.cjs");
const MAX_AGE = 5000;
function createLive({ readFrame, toPNG, now }) {
  let key, pending, sent, expires;
  function forget() {
    clearTimeout(expires);
    pending?.frame.pixels.fill(0);
    pending = undefined;
  }
  function reset() {
    forget();
    key = sent = undefined;
  }
  function sample(front, identity, eligible, canSend, same, signal) {
    const app = front.app;
    if (!eligible || key !== identity) reset();
    if (!eligible || signal.aborted) return { app };
    key = identity;
    const at = now();
    if (pending && at - pending.at >= MAX_AGE) forget();
    const frame = readFrame(front.hwnd, true);
    let latest, earlier;
    try {
      if (signal.aborted || !same()) {
        reset();
        return;
      }
      if (!frame || frame.pixels.subarray(4).equals(frame.pixels.subarray(0, -4))) {
        forget();
        return { app, warning: "画面不可用，仅统计应用" };
      }
      const hash = createHash("sha256").update(frame.pixels).digest("hex");
      if (hash === sent) {
        // The window returned to the same view. Do not upload a stale transient.
        forget();
        return { app, duplicate: true };
      }
      if (!canSend) {
        if (!pending) {
          pending = { frame, at };
          expires = setTimeout(forget, MAX_AGE);
          expires.unref();
        }
        return { app };
      }
      latest = toPNG(frame);
      if (!latest.length || latest.length > 1125000) {
        forget();
        return { app, warning: "画面过大或不可用，仅统计应用" };
      }
      if (pending) {
        const first = pending.frame;
        if (first.width === frame.width && first.height === frame.height) {
          const delta = diffFrame(first, frame, { tileSize: 32 });
          const area = delta.rects.reduce((n, r) => n + r.width * r.height, 0);
          if (delta.kind === "full" || area >= frame.width * frame.height * 0.01) earlier = toPNG(first);
        }
        forget();
      }
      if (signal.aborted || !same()) {
        reset();
        return;
      }
      const changed = !!sent;
      sent = hash;
      return {
        app,
        changed,
        image: latest.toString("base64"),
        ...(earlier?.length && earlier.length <= 1125000 ? { previousImage: earlier.toString("base64") } : {}),
      };
    } catch (error) {
      reset();
      throw error;
    } finally {
      if (frame !== pending?.frame) frame?.pixels.fill(0);
      latest?.fill(0);
      earlier?.fill(0);
    }
  }
  return { sample, reset };
}
module.exports = { createLive };
