import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { isSensitiveField, redactSecrets, secretsFromConfig } from "../../server/redact.js";
import { writePrivateJson } from "../../server/private-json.js";
import { logMetadata } from "../../server/logger.js";
import { originGuard, hostGuard } from "../../server/http.js";
import { publicFeedUrl, UpdateService } from "../../server/updates.js";
import { fileHeaders, uploadHeaders } from "../../server/apps/docs/uploads.js";
import { trustedSender, allowPermission, isAppPage, externalLink } from "../../desktop/lib/window-policy.cjs";
import { diagnosticLine } from "../../desktop/lib/server.cjs";

function temp(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-private-json-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

test("plugin and provider secrets are masked together without removing token counts", () => {
  const secrets = secretsFromConfig({
    keys: { test: "example-shared" },
    connectionKeys: { second: "example-shared-longer" },
    plugins: {
      docs: { config: { sessionCookie: "dummy-browser-value", corpSecret: "sample-corp-value",
        cookieHeader: "synthetic-cookie=value", githubToken: "example-git-value", pubmedApiKey: "example-pubmed-value",
        label: "retain this label", inputTokens: 111 } },
    },
    feishu: { appSecret: "dummy-collaboration-value" },
  });
  assert.equal(secrets.length, 8);
  const safe = redactSecrets(secrets.join(" ") + " retain this label https://example.invalid/?token=test-query&n=1", secrets);
  assert.ok(!/dummy|synthetic|sample-corp|example-|longer|test-query/.test(safe));
  assert.ok(safe.includes("retain this label") && safe.endsWith("&n=1"));
  for (const key of ["api_key","cookie-header","sessionCookie","corp_secret","robotSecret","Authorization",
    "system_prompt","access_token","privateKey","refreshToken"]) assert.ok(isSensitiveField(key), key);
  for (const key of ["cachedTokens","tokenCount","max_tokens","accessLevel","description"]) assert.ok(!isSensitiveField(key), key);
});

test("configuration is replaced atomically and failures clean up only the new temporary file", t => {
  const dir = temp(t);
  const config = path.join(dir, "config.json");
  writePrivateJson(config, { old: true });
  writePrivateJson(config, { updated: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(config, "utf8")), { updated: true });
  if (process.platform !== "win32") assert.equal(fs.statSync(config).mode & 0o077, 0);
  const target = path.join(dir, "existing-directory");
  fs.mkdirSync(target);
  assert.throws(() => writePrivateJson(target, { test: "synthetic" }));
  assert.deepEqual(fs.readdirSync(dir).sort(), ["config.json", "existing-directory"]);
});

test("private update URLs are used only for the request, never the public snapshot or recorded error", async t => {
  const stateFile = path.join(temp(t), "updates.json");
  const feedUrl = "https://example.invalid/private-feed/test?token=fixture-token#fragment";
  assert.equal(publicFeedUrl(feedUrl), "https://example.invalid");
  assert.equal(publicFeedUrl("invalid address"), "");
  let url = "";
  const service = new UpdateService({ stateFile, feedUrl, fetchImpl: async input => {
    url = String(input);
    throw new Error("could not access " + url);
  } });
  const snapshot = await service.check("manual");
  assert.equal(url, feedUrl);
  assert.ok(snapshot.error);
  assert.doesNotMatch(JSON.stringify(snapshot) + fs.readFileSync(stateFile, "utf8"), /private-feed|fixture-token|fragment/);
});

test("only operational metadata is retained in structured and desktop child logs", () => {
  const row = logMetadata("feishu_event", { username: "sample-user", chatId: "sample-id", path: "sample-file",
    textChars: 14, line: "sample-content", error: "HTTP 429 sample-secret", users: ["sample-profile"] });
  assert.deepEqual(row, { textChars: 14, httpStatus: 429, users: 1 });
  assert.equal(diagnosticLine("[poll] sample-name: HTTP 403 sample-secret"), "[poll] HTTP 403");
  assert.equal(diagnosticLine("unstructured sample-data"), "");
  assert.equal(diagnosticLine("[shutdown] ipc"), "[shutdown] ipc");
  const input = JSON.stringify({ ts: new Date().toISOString(), level: "info", message: "http", route: "/api/auth/profiles/:username",
    method: "GET", status: 200, line: "sample-data", path: "/api/auth/profiles/sample-user" });
  assert.doesNotMatch(diagnosticLine(input), /sample-/);
  assert.equal(JSON.parse(diagnosticLine(input)).status, 200);
});

test("ordinary UI requests and command-line clients retain access, browser requests require the same origin", () => {
  const check = (headers: Record<string, string>, method = "POST") => {
    let result = 0;
    const req = { method, path: "/api/example", protocol: "http", get: (k: string) => headers[k] };
    const res = { locals: {}, status: (code: number) => { result = code; return res; }, json: () => undefined };
    hostGuard(req as any, res as any, () => originGuard(req as any, res as any, () => { result = 200; }));
    return result;
  };
  const host = "127.0.0.1:8787";
  assert.equal(check({host}), 200);
  assert.equal(check({host, origin: "http://" + host, "sec-fetch-site": "same-origin"}), 200);
  assert.equal(check({host: "localhost:5173", origin: "http://localhost:5173"}), 200);
  assert.equal(check({host, origin: "http://127.0.0.1:9800"}), 403);
  assert.equal(check({host, origin: "null"}), 403);
  assert.equal(check({host, "sec-fetch-site": "cross-site"}, "GET"), 403);
  assert.equal(check({host: "example.invalid"}), 403);
});

test("document attachments and images are never cached across profiles", () => {
  for (const headers of [fileHeaders("sample.pdf", "application/pdf", 20), uploadHeaders("img.png", "image/png", 30)]) {
    assert.match(headers["Cache-Control"], /no-store/);
  }
});

const base = "http://127.0.0.1:8787";
function fakeWindow(url: string, focused = true) {
  const mainFrame = { url };
  const contents = { mainFrame, getURL: () => url, isDestroyed: () => false };
  const win = { webContents: contents, isDestroyed: () => false, isFocused: () => focused };
  return { win, contents, event: { sender: contents, senderFrame: mainFrame } };
}

test("only top-level IPC on the expected window, role, live port and app page is accepted", () => {
  const main = fakeWindow(base + "/?read=1#workbench");
  const pet = fakeWindow(base + "/?mode=pet");
  assert.ok(trustedSender(main.event, main.win, base));
  assert.ok(trustedSender(pet.event, pet.win, base, true));
  assert.ok(!trustedSender(pet.event, pet.win, base));
  assert.ok(!trustedSender(pet.event, main.win, base, true));
  assert.ok(!trustedSender({ ...main.event, senderFrame: { url: base + "/" } }, main.win, base));
  assert.ok(!trustedSender(main.event, main.win, undefined));
  assert.ok(!trustedSender(main.event, main.win, "http://127.0.0.1:9999"));
  assert.ok(!isAppPage(base + "/api/health", base));
  assert.equal(externalLink("file:///example", base), null);
  assert.equal(externalLink(base + "/api/health", base), null);
  assert.equal(externalLink("https://example.invalid/", base), "https://example.invalid/");
});

test("desktop clipboard reads require the focused main page", () => {
  const details = { isMainFrame: true, requestingUrl: base + "/" };
  const main = fakeWindow(base + "/");
  const hidden = fakeWindow(base + "/", false);
  const allowed = (key: string, opts = details) => allowPermission(main.win, base, main.contents, key, opts, base);
  assert.ok(allowed("clipboard-read"));
  assert.ok(allowed("clipboard-sanitized-write"));
  assert.ok(allowed("notifications"));
  assert.ok(!allowed("media"));
  assert.ok(!allowed("clipboard-read", { ...details, isMainFrame: false }));
  assert.ok(!allowed("clipboard-read", { ...details, requestingUrl: "https://example.invalid" }));
  assert.ok(!allowPermission(hidden.win, base, hidden.contents, "clipboard-read", details, base));
});
