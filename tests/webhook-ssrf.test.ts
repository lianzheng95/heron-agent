import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNotifier } from "../server/outbox.js";
import { assertPublicUrl, isPrivateIp } from "../server/net.js";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-ssrf-"));
}

test("private and loopback ranges are classified as private", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.10", "169.254.169.254", "172.16.0.1", "::1", "fd00::1"]) {
    assert.equal(isPrivateIp(ip), true, `${ip} must be private`);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"]) {
    assert.equal(isPrivateIp(ip), false, `${ip} must be public`);
  }
});

test("a webhook target on the loopback interface is refused before any request", async () => {
  const dir = tempDir();
  try {
    const notifier = createNotifier({ dir });
    await assert.rejects(
      async () =>
        notifier.send({
          channel: "webhook",
          target: "http://127.0.0.1:9/hook",
          title: "测试",
          body: "内部地址",
        }),
      /私网|本地|拒绝/,
    );
    // Nothing was appended to the local log for a webhook message.
    assert.equal(fs.existsSync(path.join(dir, "outbox.log")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cloud metadata and internal hostnames are refused", async () => {
  await assert.rejects(() => assertPublicUrl("http://169.254.169.254/latest/meta-data"), /私网|本地|拒绝/);
  await assert.rejects(() => assertPublicUrl("http://metadata.google.internal/"), /私网|本地|内部|拒绝/);
  await assert.rejects(() => assertPublicUrl("file:///etc/passwd"), /http/);
});
