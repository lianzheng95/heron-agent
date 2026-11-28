import test from "node:test";
import assert from "node:assert/strict";
import { fetchSourceItems } from "../server/sources.js";
import type { Source } from "../server/types.js";

function sourceOf(type: Source["type"], url: string): Source {
  return {
    id: `source-ssrf-${type}`,
    name: "SSRF probe",
    type,
    config: { url, maxItems: 4 },
    seen: [],
  };
}

const BLOCKED = /本地|私网|内部|拒绝/;

/**
 * Regression for P1-4: RSS / ICS polling used a bare `fetch`, so a source URL
 * could read loopback, LAN or cloud-metadata endpoints and feed the response
 * into the inbox (and later the model context). Polling must use safeFetchText.
 */
test("source polling refuses loopback and private targets before any request", async () => {
  for (const url of [
    "http://127.0.0.1:9/feed.xml",
    "http://localhost/feed.xml",
    "http://10.0.0.5/team.ics",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/feed.xml",
  ]) {
    await assert.rejects(fetchSourceItems(sourceOf("rss", url)), BLOCKED, `rss ${url}`);
    await assert.rejects(fetchSourceItems(sourceOf("calendar", url)), BLOCKED, `calendar ${url}`);
  }
});

test("source polling still rejects non-http protocols", async () => {
  const BAD_PROTOCOL = /http\/https|本地|私网|内部|拒绝/;
  await assert.rejects(fetchSourceItems(sourceOf("rss", "file:///etc/passwd")), BAD_PROTOCOL);
  await assert.rejects(fetchSourceItems(sourceOf("calendar", "javascript:alert(1)")), BAD_PROTOCOL);
});
