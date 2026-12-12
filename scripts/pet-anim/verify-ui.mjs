/**
 * Visual verification + acceptance screenshots for the pet animation system.
 *
 * Prereq: app server running on PORT (default 8787), web built into dist/web.
 * Outputs to screenshots/pet-anim/.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const PORT = process.env.PORT || "8787";
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.resolve("screenshots", "pet-anim");
fs.mkdirSync(OUT, { recursive: true });

const exe = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find((p) => fs.existsSync(p));

const wallpaper = `html[data-mode="pet"], html[data-mode="pet"] body, html[data-mode="pet"] #root {
  background: linear-gradient(135deg, #0b132b 0%, #1c2541 38%, #3a506b 72%, #5bc0be 100%) !important;
}`;

const browser = await chromium.launch({ executablePath: exe, headless: true });
const errors = [];

async function openPet() {
  const context = await browser.newContext({ viewport: { width: 420, height: 560 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(`http ${r.status()} ${r.url()}`);
  });
  await page.goto(`${BASE}/?mode=pet`, { waitUntil: "networkidle", timeout: 45000 });
  await page.addStyleTag({ content: wallpaper });
  await page.waitForSelector(".pet-sprite-stage", { timeout: 20000 });
  await page.waitForTimeout(2600);
  return { context, page };
}

async function stageState(page) {
  return page.evaluate(() => {
    const stage = document.querySelector(".pet-sprite-stage");
    const stack = document.querySelector(".pet-anim-stack");
    const layers = Array.from(document.querySelectorAll(".pet-anim-stack img.pet-anim-layer"));
    const sprite = document.querySelector(".pet-sprite-img:not(.pet-anim-layer)");
    return {
      stageClass: stage?.className ?? null,
      scene: stack?.getAttribute("data-scene") ?? null,
      layerCount: layers.length,
      layerSrc: layers.map((el) => el.getAttribute("src")),
      spriteVisible: sprite ? getComputedStyle(sprite).visibility : null,
      chips: Array.from(document.querySelectorAll(".pet-scene-chip")).map((el) => el.textContent?.trim()),
      drawerOpen: Boolean(document.querySelector(".pet-drawer")),
    };
  });
}

const record = [];
async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  record.push({ name, ...(await stageState(page)) });
}

// ---------------------------------------------------------------- pet window
{
  const { context, page } = await openPet();

  // base (night => rest/sleeping at this hour, or idle during the day)
  for (let i = 0; i < 3; i++) {
    await page.screenshot({ path: path.join(OUT, `pet-base-${i}.png`) });
    await page.waitForTimeout(650);
  }
  record.push({ name: "base", ...(await stageState(page)) });

  // hover -> hover scene, sample two frames to prove playback
  await page.locator(".pet-character-anchor").hover();
  await page.waitForTimeout(500);
  const hoverA = await stageState(page);
  await page.waitForTimeout(700);
  const hoverB = await stageState(page);
  await page.screenshot({ path: path.join(OUT, "pet-hover.png") });
  record.push({ name: "hover", hoverA, hoverB });

  // click: move off, then single click the character
  await page.mouse.move(60, 60);
  await page.waitForTimeout(1100);
  const box = await page.locator(".pet-character-anchor").boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(320);
  await page.screenshot({ path: path.join(OUT, "pet-click.png") });
  record.push({ name: "click", ...(await stageState(page)) });
  await page.waitForTimeout(2000);

  // open the drawer if the click did not already toggle it, then preview scenes
  if (!(await page.locator(".pet-drawer").count())) {
    await page.locator(".pet-character-anchor").click();
    await page.waitForTimeout(600);
  }
  await page.screenshot({ path: path.join(OUT, "pet-panel.png") });
  record.push({ name: "panel", ...(await stageState(page)) });
  const scenes = ["待机", "开场", "点击", "拖拽", "思考", "回复", "工作", "订票", "休息"];
  for (const label of scenes) {
    const chip = page.locator(".pet-scene-chip", { hasText: label }).first();
    if (!(await chip.count())) continue;
    await chip.click();
    await page.waitForTimeout(1100);
    await page.screenshot({ path: path.join(OUT, `pet-scene-${label}.png`) });
    record.push({ name: `scene-${label}`, ...(await stageState(page)) });
  }
  // replay button for one-shot previews
  const replay = page.locator(".pet-scene-replay").first();
  if (await replay.count()) {
    await replay.click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, "pet-replay.png") });
  }
  await context.close();
}

// ------------------------------------------------------------------ gallery
let galleryInfo = null;
{
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 1.5 });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`gallery console: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`gallery pageerror: ${e.message}`));
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(`gallery http ${r.status()} ${r.url()}`);
  });
  await page.goto(`${BASE}/?mode=pet-gallery`, { waitUntil: "networkidle", timeout: 45000 });
  await page.waitForSelector(".pet-gallery-card", { timeout: 20000 });
  await page.waitForTimeout(2600);
  await page.screenshot({ path: path.join(OUT, "gallery-full.png"), fullPage: true });
  const cards = page.locator(".pet-gallery-card");
  const count = await cards.count();
  const cardTitles = await page.locator(".pet-gallery-card-head h2").allTextContents();
  const loopBadges = await page.locator(".pet-gallery-badge").allTextContents();
  // sample two frames from the first card to prove the gallery animates
  const firstLayerA = await page.locator(".pet-anim-stack img").first().getAttribute("src");
  await page.waitForTimeout(600);
  const firstLayerB = await page.locator(".pet-anim-stack img").first().getAttribute("src");
  for (let i = 0; i < Math.min(count, 10); i++) {
    await cards.nth(i).screenshot({ path: path.join(OUT, `gallery-card-${i}.png`) }).catch(() => {});
  }
  galleryInfo = { count, cardTitles, loopBadges, firstLayerA, firstLayerB };
  await context.close();
}

await browser.close();
const report = { pet: record, gallery: galleryInfo, errors };
fs.writeFileSync(path.join(OUT, "verification.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
