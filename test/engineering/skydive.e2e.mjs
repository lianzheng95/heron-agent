// Run after npm run build. Hidden Windows desktop, isolated account. Inject
// synthetic observations before the user is created, never read host windows.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pw from "playwright-core";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "../..");
const packaged = process.env.SKY_E2E_PACKAGED === "1";
const binary = path.join(root, "release/skydive-live-1.2.0/win-unpacked/Heron.exe");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heron-sky-e2e-"));
const env = {
  ...process.env,
  HERON_E2E: "1",
  DEMO_MODE: "1",
  NODE_TEST_CONTEXT: "child-v8",
  HERON_DISABLE_OS_RECENT: "1",
  HERON_UPDATE_FEED_URL: "http://127.0.0.1:1/",
  HERON_LOG_DIR: path.join(tmp, "logs"),
  HERON_WORKSPACE_ROOT: path.join(tmp, "data"),
  HERON_USER_DATA_DIR: path.join(tmp, "userdata"),
  HERON_DOWNLOADS_DIR: path.join(tmp, "downloads"),
  HERON_WINDOW_STATE: path.join(tmp, "window.json"),
  AUTO_BACKUP: "0",
  DOTENV_CONFIG_PATH: path.join(tmp, ".env"),
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_NO_ATTACH_CONSOLE;
const app = await pw._electron.launch({
  ...(packaged ? { executablePath: binary } : {}),
  args: [...(packaged ? [] : ["."]), "--hidden", "--disable-gpu"],
  env,
  cwd: root,
  timeout: 120000,
});
let page;
try {
  page = await app.firstWindow({ timeout: 120000 });
  page.setDefaultTimeout(90000);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: 120000, waitUntil: "domcontentloaded" });
  await app.evaluate(({ app, dialog, powerMonitor, BrowserWindow }) => {
    // Keep Playwright layout checks working while this test window is hidden.
    BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false);
    const root = app.getAppPath();
    const load = process.getBuiltinModule("module").createRequire(root + "/desktop/main.cjs");
    const vision = load("./lib/skydive-vision.cjs");
    // Resolve the production native module, without requesting a sample.
    vision.openObserver({}).reset();
    // Validate the native binding on Electron’s message loop, with no live reads.
    const off = load("./lib/skydive-focus.cjs").subscribe(load("koffi"), () => {});
    off();
    off();
    vision.openObserver = () => ({
      watch(apps, emit) {
        return () => {};
      },
      reset() {},
      async sample() {
        return { app: "code.exe" };
      },
    });
    powerMonitor.getSystemIdleState = () => "active";
    dialog.showMessageBox = async () => ({ response: 1 });
  });
  // Override only GetForegroundWindow with our hidden fixture handle. PID,
  // process query and image-path normalization run through the native adapter.
  const require = createRequire(import.meta.url);
  const hwnd = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE().toString(),
  );
  const koffi = require("koffi");
  const { openForeground } = require("../../desktop/lib/open-skydive/foreground.cjs");
  const foreground = openForeground({
    load(name) {
      const lib = koffi.load(name);
      return {
        func(def) {
          return def.includes("GetForegroundWindow") ? () => BigInt(hwnd) : lib.func(def);
        },
      };
    },
  });
  const target = foreground();
  assert.equal(target.pid, await app.evaluate(() => process.pid));
  assert.equal(target.app, packaged ? "heron.exe" : "electron.exe");
  console.log("PASS · native Windows process lookup on the isolated Electron window");
  const api = async (route, body, method = "POST") => {
    const res = await fetch(new URL("/api/" + route, page.url()), {
      method,
      headers: { "content-type": "application/json", "x-user": "SkyTest" },
      body: JSON.stringify(body),
    });
    assert.ok(res.ok, route + " " + res.status);
    return res.json();
  };
  await api("auth/register", { username: "SkyTest" });
  const { workbench } = await api("workbench", { scenarioId: "always-on" });
  await page.evaluate(() => localStorage.setItem("heron:setup_dismissed", "1"));
  await page.reload();
  await page.locator(".app-shell").waitFor();
  await page.evaluate((id) => {
    location.hash = "#/workbench/" + id;
  }, workbench.id);
  const panel = page.locator(".sky-panel");
  const button = (name) => panel.getByRole("button", { name, exact: true });
  await button("启用 Open Skydive").click({ timeout: 15000 });
  await panel.getByLabel("VS Code", { exact: true }).check();
  assert.equal(await panel.getByLabel("观察方式").inputValue(), "app");
  assert.equal(await panel.locator('option[value="flash"]').isDisabled(), true);
  await button("开始观察").click();
  await button("暂停观察").waitFor({ timeout: 8000 });
  const view = () =>
    page.evaluate((board) => window.heronDesktop.skydive({ action: "view", board }), workbench.id);
  assert.equal((await view()).active, true);
  assert.equal((await view()).sharing, false);
  await panel.getByText(/允许对话和任务/).click();
  async function until(check) {
    for (let i = 0; i < 45; i++) {
      const state = await view();
      if (await check(state)) return;
      if (!(i % 5)) console.log(state.status, state.daily.seconds);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw Error("workbench state did not converge");
  }
  await until((state) => state.sharing);
  // Two readings ten seconds apart, with the actual main window hidden.
  await until((state) => state.daily.seconds >= 9);
  assert.equal((await view()).fast, true);
  assert.equal((await view()).daily.apps[0].name, "VS Code");
  await button("暂停观察").click();
  await button("暂停观察").waitFor({ state: "hidden" });
  assert.equal((await view()).active, false);
  await page.reload();
  await panel.waitFor();
  assert.equal((await view()).active, false);
  assert.ok((await view()).daily.seconds >= 9);
  if (process.env.SKY_E2E_SCREENSHOT) {
    await panel.evaluate((el) => el.scrollIntoView({ block: "start" }));
    const clip = await panel.boundingBox();
    assert.ok(clip && clip.width > 0 && clip.height > 0);
    await page.screenshot({ path: process.env.SKY_E2E_SCREENSHOT, clip });
  }
  // A hidden, reloaded Electron renderer may stop generating animation frames.
  // Dispatch the final DOM click without waiting for visual motion to settle.
  const clear = button("清除活动数据");
  assert.ok(await clear.isEnabled());
  await clear.dispatchEvent("click");
  await until((state) => state.daily.seconds === 0);
  assert.equal((await view()).sharing, false);
  assert.equal((await view()).history.length, 0);
  await assert.rejects(page.evaluate(() => window.heronDesktop.skydive({ action: "sample" })));
  // Isolated dummy registration, demo mode and an observer with no image data.
  await api("settings/connections", {
    name: "Synthetic",
    provider: "deepseek",
    model: "deepseek-flash",
    apiKey: "fixture-only",
    makeActive: true,
  });
  // Open the actual settings surface and decline the first high-cost dialog.
  await page.reload();
  await panel.waitFor();
  const picker = panel.getByLabel("观察方式");
  if (!(await picker.isVisible())) await button("设置并开始").dispatchEvent("click");
  await picker.waitFor();
  await panel.getByLabel("VS Code", { exact: true }).check();
  await picker.selectOption("live");
  const price = panel.locator(".sky-price.high");
  await price.waitFor();
  const quote = (await view()).plans.live;
  assert.ok((await price.innerText()).includes(quote.month));
  assert.ok((await price.innerText()).includes("每天 8 小时"));
  assert.ok((await price.innerText()).includes("每日按高峰价限额"));
  if (process.env.SKY_E2E_COST_SCREENSHOT) {
    const options = panel.locator(".sky-setup .sky-actions");
    await price.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const row = await options.boundingBox();
    const box = await price.boundingBox();
    assert.ok(row && box);
    const clip = { x: box.x - 8, y: row.y - 8, width: box.width + 16, height: box.y + box.height - row.y + 16 };
    await page.screenshot({ path: process.env.SKY_E2E_COST_SCREENSHOT, clip });
  }
  await app.evaluate(({ dialog }) => {
    globalThis.costDialogs = [];
    dialog.showMessageBox = async (_w, opts) => {
      globalThis.costDialogs.push(opts);
      return { response: globalThis.costDialogs.length === 1 ? 0 : 1 };
    };
  });
  const startLive = button("查看费用并确认开启");
  await startLive.dispatchEvent("click");
  await until(() => app.evaluate(() => globalThis.costDialogs.length > 0));
  const [prompt] = await app.evaluate(() => globalThis.costDialogs);
  assert.equal(prompt.type, "warning");
  assert.equal(prompt.defaultId, 0);
  assert.equal(prompt.cancelId, 0);
  assert.ok(prompt.message.includes(quote.month) && prompt.message.includes("高消费"));
  assert.ok(prompt.detail.includes(quote.limit));
  assert.equal((await view()).active, false);
  await startLive.click();
  await until((s) => s.active && s.mode === "live");
  await button("暂停观察").dispatchEvent("click");
  await until((s) => !s.active);
  console.log(
    "PASS · monthly warning matches trusted consent, decline stays off, confirm enables simulated live mode",
  );
  const consent = await page.evaluate(
    (board) => window.heronDesktop.skydive({ action: "start", board, apps: ["code.exe"], mode: "flash" }),
    workbench.id,
  );
  assert.equal(consent.mode, "flash");
  assert.equal(consent.cloud.ready, true);
  await until((state) => state.status.includes("云端"));
  await panel.getByText(/DeepSeek Flash · 今日用量/).waitFor({ timeout: 30000 });
  await until((state) => state.adaptive && state.coverage.some((r) => r.app === "code.exe" && !r.frames));
  await panel.getByText("本次观察的画面覆盖情况").waitFor({ timeout: 30000 });
  assert.equal((await view()).cloud.vision, 0);
  await page.evaluate((board) => window.heronDesktop.skydive({ action: "clear", board }), workbench.id);
  assert.equal((await view()).active, false);
  console.log("PASS · demo-only Flash mode, no frame upload or paid call");
  console.log("PASS · desktop → IPC → server → workbench, hidden sampling, consent, pause, reload and erase");
} catch (error) {
  if (page)
    console.error(
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(-800),
    );
  throw error;
} finally {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
