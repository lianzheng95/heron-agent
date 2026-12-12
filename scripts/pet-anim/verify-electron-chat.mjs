/**
 * Real Electron check for the conversation states: open the pet, send a chat
 * message, verify the animation switches thinking -> replying, and capture both.
 *
 * Run: node .tmp-qa/electron-pet-chat-check.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { _electron as electron } from "playwright-core";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const repo = process.cwd();
const OUT = path.resolve("screenshots", "pet-anim");
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const errors = [];

const env = { ...process.env, ELECTRON_ENABLE_LOGGING: "1" };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath, args: [repo], env, timeout: 90_000 });

async function waitForWindow(match, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      try {
        if (match(page.url())) return page;
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("window timeout");
}

const main = await waitForWindow((u) => u.includes("127.0.0.1") && !u.includes("mode=pet"));
await main.waitForTimeout(2500);
const login = main.locator(".login-card input");
if (await login.count()) {
  await login.fill("withmorning");
  await main.locator(".login-card button").first().click();
  await main.waitForTimeout(2500);
}
const petBtn = main.locator(".titlebar-pet-btn");
if (await petBtn.count()) await petBtn.first().click().catch(() => {});
else await main.evaluate(() => window.heronDesktop?.togglePetWindow?.(true)).catch(() => {});

const pet = await waitForWindow((u) => u.includes("mode=pet"), 45_000);
pet.on("pageerror", (e) => errors.push(`pet pageerror: ${e.message}`));
pet.on("console", (m) => {
  if (m.type() === "error") errors.push(`pet console: ${m.text()}`);
});
await pet.waitForTimeout(2600);
await pet.addStyleTag({
  content: `html[data-mode="pet"], html[data-mode="pet"] body, html[data-mode="pet"] #root {
    background: linear-gradient(135deg, #0b132b 0%, #1c2541 38%, #3a506b 72%, #5bc0be 100%) !important;
  }`,
});

async function capturePet(name) {
  const b64 = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => {
      try {
        return !w.isDestroyed() && w.webContents.getURL().includes("mode=pet");
      } catch {
        return false;
      }
    });
    if (!win) return null;
    if (!win.isVisible()) win.showInactive();
    const image = await win.capturePage();
    return image.toPNG().toString("base64");
  });
  if (b64) fs.writeFileSync(path.join(OUT, name), Buffer.from(b64, "base64"));
  return Boolean(b64);
}

async function state() {
  return pet.evaluate(() => {
    const stack = document.querySelector(".pet-anim-stack");
    return {
      scene: stack?.getAttribute("data-scene") ?? null,
      mood: document.querySelector(".pet-mood-pill")?.textContent?.trim() ?? null,
      sending: Boolean(document.querySelector(".pet-msg-typing")),
      bubble: document.querySelector(".pet-floating-bubble-text")?.textContent?.slice(0, 60) ?? null,
      lastMsg: Array.from(document.querySelectorAll(".pet-msg-assistant")).at(-1)?.textContent?.slice(0, 80) ?? null,
      drawer: Boolean(document.querySelector(".pet-drawer")),
    };
  });
}

// open the drawer
if (!(await pet.locator(".pet-drawer").count())) {
  const box = await pet.locator(".pet-character-anchor").boundingBox();
  if (box) await pet.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await pet.waitForTimeout(900);
}
const report = { samples: [], screenshots: [] };
const before = await state();
report.before = before;

const input = pet.locator(".pet-chat-form input");
await input.fill("用一句话介绍一下你自己");
await input.press("Enter");
log("chat message sent");

const t0 = Date.now();
let sawThinking = false;
let sawReplying = false;
let chatHitState = false;
while (Date.now() - t0 < 30_000) {
  const s = await state();
  report.samples.push({ at: Date.now() - t0, ...s });
  if (s.scene === "thinking" && !sawThinking) {
    sawThinking = true;
    await capturePet("electron-pet-chat-thinking.png");
    report.screenshots.push("electron-pet-chat-thinking.png");
  }
  if (s.scene === "replying" && !sawReplying) {
    sawReplying = true;
    await pet.waitForTimeout(220);
    await capturePet("electron-pet-chat-replying.png");
    report.screenshots.push("electron-pet-chat-replying.png");
    // keep sampling a little to see the hold window end
    chatHitState = true;
    break;
  }
  if (s.lastMsg && !s.sending && !s.scene?.includes("thinking")) break;
  await pet.waitForTimeout(250);
}
await pet.waitForTimeout(1500);
report.after = await state();
report.sawThinking = sawThinking;
report.sawReplying = sawReplying;
report.errors = errors;
fs.writeFileSync(path.join(OUT, "electron-chat-verification.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ sawThinking, sawReplying, before, after: report.after, samples: report.samples.length, errors }, null, 2));
await app.close().catch(() => {});
process.exit(0);

