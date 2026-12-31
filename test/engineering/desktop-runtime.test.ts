import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyHarness } from "../../scripts/desktop-runtime.cjs";
import { diagnosticLine, findFreePort, startServer } from "../../desktop/lib/server.cjs";
import { createBackendRecovery } from "../../desktop/lib/backend-recovery.cjs";

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "heron-runtime-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "resources", "app");
  function write(base: string, name: string, content: string) {
    const file = path.join(base, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  }
  write(app, "package.json", JSON.stringify({ name: "demo", dependencies: { "@deepseek-ai/demo": "*" } }));
  write(app, "node_modules/@deepseek-ai/demo/package.json", JSON.stringify({
    name: "@deepseek-ai/demo",
    peerDependencies: { "@deepseek-ai/dsh-error": "*", "@deepseek-ai/optional": "*" },
    peerDependenciesMeta: { "@deepseek-ai/optional": { optional: true } },
  }));
  return { root, app, write };
}

test("packaged DSH peers must resolve inside the app, including nested installs", t => {
  const { root, app, write } = fixture(t);
  const peer = "node_modules/@deepseek-ai/dsh-error/package.json";
  write(root, peer, "{}");
  assert.throws(() => verifyHarness(app), /dsh-error/);
  write(app, "node_modules/@deepseek-ai/demo/" + peer, "{}");
  verifyHarness(app);
});

test("the desktop smoke test rejects both import and require from the checkout", t => {
  const { root, app, write } = fixture(t);
  const preload = fileURLToPath(new URL("../../scripts/desktop-runtime.cjs", import.meta.url));
  for (const ext of ["mjs", "cjs"]) {
    const name = "sample-" + ext;
    const source = ext === "mjs" ? `import "${name}";` : `require("${name}");`;
    const entry = write(app, "index." + ext, source);
    const dep = "node_modules/" + name + "/index.js";
    write(root, dep, "");
    const run = () => spawnSync(process.execPath, ["--require", preload, entry], {
      cwd: app, env: { ...process.env, NODE_OPTIONS: "", HERON_PACK_SMOKE: "1" }, encoding: "utf8", timeout: 10000,
    });
    assert.match(run().stderr, /outside resources\/app/);
    write(app, dep, "");
    assert.equal(run().status, 0);
  }
});

test("a missing module stops retries and reports a repair without leaking paths", async t => {
  const { app, root, write } = fixture(t);
  const entry = write(app, "index.mjs", 'import "private-example-missing-module";');
  const port = await findFreePort(0);
  let attempts = 0;
  const recovery = createBackendRecovery({
    launch() {
      attempts++;
      return startServer({ entry, cwd: app, port, dataDir: root, logDir: root });
    },
    delay: async () => {},
  });
  await assert.rejects(recovery.start(), { code: "HERON_RUNTIME_DEPENDENCY", message: /安装包/ });
  await recovery.stop();
  assert.equal(attempts, 1);
  const log = fs.readFileSync(path.join(root, "server.log"), "utf8");
  assert.match(log, /missing_runtime_dependency/);
  assert.doesNotMatch(log, /private-example|heron-runtime-/);
  assert.equal(diagnosticLine("  code: 'MODULE_NOT_FOUND',"), "[startup] missing_runtime_dependency");
});
