// Ephemeral, authorized foreground identities only. This is a scheduling
// hint, never evidence about the content or a user's habits.
const SETTLE = 2000,
  RETRY = 3000,
  WAIT = 20000,
  HISTORY = 120000;
function createSampling() {
  let current,
    since,
    last,
    due,
    retried = false;
  const spans = [];
  function focus(key, now) {
    if (current === key) return;
    if (current !== undefined && now > since) {
      spans.push({ key: current, start: since, end: now });
      if (spans.length > 128) spans.shift();
    }
    current = key;
    since = now;
  }
  function decide(key, now) {
    focus(key, now);
    due ??= now;
    if (now - since < SETTLE) return { delay: since + SETTLE - now };
    if (now - due >= WAIT) return { capture: true };
    const start = now - HISTORY;
    const dwell = new Map([[key, now - Math.max(since, start)]]);
    for (const s of spans)
      if (s.end > start) {
        dwell.set(s.key, (dwell.get(s.key) || 0) + s.end - Math.max(s.start, start));
      }
    const own = dwell.get(key);
    for (const [other, ms] of dwell) {
      if (other !== key && ms >= 20000 && (ms > own || (last === key && ms * 2 >= own)))
        return { deferred: true };
    }
    return { capture: true };
  }
  function missed() {
    if (retried) return;
    retried = true;
    return RETRY;
  }
  function sent(key) {
    last = key;
    due = undefined;
    retried = false;
  }
  return { focus, decide, missed, sent };
}
module.exports = { createSampling, SETTLE };
