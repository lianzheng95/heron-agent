/**
 * Real Electron acceptance check: boot Heron desktop, open the transparent pet
 * window, verify the Seedream frame animations play inside it, and capture
 * screenshots of both the app shell and the desktop pet.
 *
 * Run: node .tmp-qa/electron-pet-check.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { _electron as electron } from "playwright-core";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const repo = process.cwd();
const OUT = path.resolve("screenshots", "pet-anim");
fs.mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const errors = [];

const app = await electron.launch({
  executablePath: electronPath,
  args: [repo],
  env: (() => {
    const env = { ...process.env, ELECTRON_ENABLE_LOGGING: "1" };
    // DSH itself runs inside Electron with ELECTRON_RUN_AS_NODE=1; a GUI launch
    // must strip it or the app immediately exits as plain Node.
    delete env.ELECTRON_RUN_AS_NODE;
    return env;
  })(),
  timeout: 90_000,
});
log("electron launched");

async function waitForWindow(match, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      try {
        const url = page.url();
        if (match(url)) return page;
      } catch {
        // window may be closing
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("window timeout");
}

// ---------------------------------------------------------------- main window
const main = await waitForWindow((url) => url.includes("127.0.0.1") && !url.includes("mode=pet"), 90_000);
main.on("console", (m) => {
  if (m.type() === "error") errors.push(`main console: ${m.text()}`);
});
main.on("pageerror", (e) => errors.push(`main pageerror: ${e.message}`));
log("main window:", main.url());
await main.waitForTimeout(2500);

// login card (existing workspace users) — same flow as the Chrome smoke test
const login = main.locator(".login-card input");
if (await login.count()) {
  log("login card detected");
  await login.fill("withmorning");
  await main.locator(".login-card button").first().click();
  await main.waitForTimeout(2500);
}
const skip = main.locator("button", { hasText: "整个先跳过" });
if (await skip.count()) {
  await skip.first().click().catch(() => {});
  await main.waitForTimeout(800);
}
await main.screenshot({ path: path.join(OUT, "electron-main.png") });
log("main shell screenshot done");

// ------------------------------------------------------------ open pet window
let opened = false;
const petBtn = main.locator(".titlebar-pet-btn");
if (await petBtn.count()) {
  await petBtn.first().click().catch(() => {});
  opened = true;
  log("clicked titlebar pet button");
}
if (!opened) {
  // fall back to the preload IPC surface directly
  await main.evaluate(() => window.heronDesktop?.togglePetWindow?.(true)).catch(() => {});
  log("togglePetWindow via preload IPC");
}

const pet = await waitForWindow((url) => url.includes("mode=pet"), 45_000);
pet.on("console", (m) => {
  if (m.type() === "error") errors.push(`pet console: ${m.text()}`);
});
pet.on("pageerror", (e) => errors.push(`pet pageerror: ${e.message}`));
pet.on("response", (r) => {
  if (r.status() >= 400) errors.push(`pet http ${r.status()} ${r.url()}`);
});
log("pet window:", pet.url());
await pet.waitForTimeout(3000);

const wallpaper = `html[data-mode="pet"], html[data-mode="pet"] body, html[data-mode="pet"] #root {
  background: linear-gradient(135deg, #0b132b 0%, #1c2541 38%, #3a506b 72%, #5bc0be 100%) !important;
}`;
await pet.addStyleTag({ content: wallpaper });

// Playwright's page.screenshot can hang on an Electron transparent/always-on-top
// frameless window; BrowserWindow.capturePage() inside the main process is the
// reliable path for the pet window.
async function capturePet(name) {
  const b64 = await app.evaluate(async ({ BrowserWindow }, target) => {
    const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
    const win = wins.find((w) => {
      try {
        return w.webContents.getURL().includes(target);
      } catch {
        return false;
      }
    });
    if (!win) return null;
    if (!win.isVisible()) win.showInactive();
    const image = await win.capturePage();
    return image.toPNG().toString("base64");
  }, "mode=pet");
  if (b64) {
    fs.writeFileSync(path.join(OUT, name), Buffer.from(b64, "base64"));
    report.screenshots.push(name);
  }
  return Boolean(b64);
}

// Make sure the pet window is actually mapped by the compositor before capture.
await app.evaluate(({ BrowserWindow }) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.showInactive();
    } catch {
      // ignore
    }
  }
});
await pet.waitForTimeout(1200);

async function petState(page) {
  return page.evaluate(() => {
    const stack = document.querySelector(".pet-anim-stack");
    const layers = Array.from(document.querySelectorAll(".pet-anim-stack img.pet-anim-layer"));
    const stage = document.querySelector(".pet-sprite-stage");
    const sprite = document.querySelector(".pet-sprite-img:not(.pet-anim-layer)");
    return {
      scene: stack?.getAttribute("data-scene") ?? null,
      layerSrc: layers.map((el) => el.getAttribute("src")),
      stageClass: stage?.className ?? null,
      stackSize: stack ? { w: getComputedStyle(stack).width, h: getComputedStyle(stack).height } : null,
      spriteVisible: sprite ? getComputedStyle(sprite).visibility : null,
      transparentBody: getComputedStyle(document.body).backgroundColor,
      dpr: window.devicePixelRatio,
    };
  });
}

const report = { petWindow: pet.url(), samples: [], screenshots: [] };
report.initial = await petState(pet);
await capturePet("electron-pet-base.png");

// prove playback: three frame samples over ~1.6s
for (let i = 0; i < 3; i++) {
  report.samples.push(await petState(pet));
  await pet.waitForTimeout(800);
}

// hover
await pet.locator(".pet-character-anchor").hover();
await pet.waitForTimeout(900);
report.hover = await petState(pet);
await capturePet("electron-pet-hover.png");

// click (don't open the drawer by clicking the character center: use dispatch to test reaction only)
await pet.mouse.move(30, 30);
await pet.waitForTimeout(900);
const box = await pet.locator(".pet-character-anchor").boundingBox();
if (box) {
  await pet.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await pet.waitForTimeout(150);
  report.click = await petState(pet);
  await capturePet("electron-pet-click.png");
}
await pet.waitForTimeout(1600);

// open drawer & preview booking (the click above may already have toggled it open)
if (!(await pet.locator(".pet-drawer").count())) {
  await pet.locator(".pet-character-anchor").click();
  await pet.waitForTimeout(800);
}
const chips = await pet.locator(".pet-scene-chip").allTextContents();
report.chips = chips;
const bookingChip = pet.locator(".pet-scene-chip", { hasText: "订票" }).first();
if (await bookingChip.count()) {
  await bookingChip.click();
  await pet.waitForTimeout(1200);
  report.booking = await petState(pet);
  await capturePet("electron-pet-booking.png");
}

report.errors = errors;
fs.writeFileSync(path.join(OUT, "electron-verification.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

await app.close().catch(() => {});
process.exit(0);


