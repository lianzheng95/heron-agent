import fs from "node:fs";
import path from "node:path";
import { arkConfig, generateImage, imageBuffer, sleep } from "./ark.mjs";

/**
 * Generate one transparent sprite-sheet per pet scene with Seedream 5.0 Pro.
 *
 * Transparency mode requires exactly ONE reference image that already has an
 * alpha channel, so we pass the 4-pose master reference sheet (built from the
 * shipped heron illustrations).
 *
 * Usage:
 *   node scripts/pet-anim/gen-scenes.mjs [--only idle,greeting] [--force] [--concurrency 3]
 */
const repo = path.resolve(import.meta.dirname, "..", "..");
const cfg = arkConfig(repo);
const scenesPath = path.join(repo, "assets/pet/animations/scenes.json");
const plan = JSON.parse(fs.readFileSync(scenesPath, "utf8"));
const refPath = path.join(repo, plan.character.reference);
const refUri = "data:image/png;base64," + fs.readFileSync(refPath).toString("base64");
const outDir = path.join(repo, "assets/pet/animations/sheets");
const logPath = path.join(repo, "assets/pet/animations/generation-log.json");
fs.mkdirSync(outDir, { recursive: true });

const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1].split(",") : null;
const force = argv.includes("--force");
const ci = argv.indexOf("--concurrency");
const concurrency = ci >= 0 ? Number(argv[ci + 1]) : 2;
const progressLog = path.join(repo, ".tmp-pet", "gen-progress.log");
fs.mkdirSync(path.dirname(progressLog), { recursive: true });

const log = (...a) => {
  const line = `${new Date().toISOString().slice(11, 19)} ${a.join(" ")}`;
  console.log(line);
  try {
    fs.appendFileSync(progressLog, line + "\n");
  } catch {
    // best effort
  }
};

function buildPrompt(scene) {
  const { rows, cols } = scene.layout;
  const n = rows * cols;
  const frameLines = scene.frames.map((f, i) => `第${i + 1}格：${f}`).join("\n");
  return [
    `参考图是同一角色的四个姿态设定。严格保持参考图中角色的身份与画风：${plan.character.identity}。`,
    `画风：${plan.character.style}。`,
    `生成一张动画精灵表：${rows}行${cols}列共${n}个等大格子，按从左到右、从上到下的顺序表现同一角色「${scene.label}」连续动作的${n}帧分解。`,
    frameLines,
    `要求：全部${n}格中角色的身份、脸、发型、服装、配色、画风、比例、大小、朝向完全一致；每格角色完整、居中、脚底位置一致；角色高度约为每个格子高度的 72%，头顶和脚下都留出至少 10% 空白，任何部位都不触碰格子边界；`,
    `输出必须带透明通道（PNG alpha），背景完全透明；无背景色、无地面、无阴影、无文字、无数字、无网格线、无边框、无其他角色、无多余肢体。`,
    scene.promptExtra || "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function genScene(scene) {
  const sheetPath = path.join(outDir, `${scene.id}.png`);
  if (!force && fs.existsSync(sheetPath)) {
    log(`SKIP ${scene.id} (exists)`);
    return { id: scene.id, skipped: true };
  }
  const body = {
    model: cfg.imageModel,
    prompt: buildPrompt(scene),
    image: [refUri],
    size: plan.models.imageSize || "2K",
    output_format: "png",
    background: "transparent",
    response_format: "b64_json",
    watermark: false,
  };
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const t0 = Date.now();
    try {
      log(`GEN ${scene.id} attempt ${attempt} ...`);
      const { images, usage } = await generateImage(cfg, body);
      if (!images.length) throw new Error("no image returned");
      const buf = await imageBuffer(images[0]);
      fs.writeFileSync(sheetPath, buf);
      const ms = Date.now() - t0;
      log(`OK ${scene.id}: ${(buf.length / 1024 / 1024).toFixed(2)}MB ${ms}ms usage=${JSON.stringify(usage)}`);
      return { id: scene.id, ms, bytes: buf.length, usage, model: cfg.imageModel, at: new Date().toISOString() };
    } catch (e) {
      lastErr = e;
      log(`FAIL ${scene.id} attempt ${attempt}: ${e.status ?? ""} ${e.code ?? ""} ${String(e.message).slice(0, 200)}`);
      if (e.code === "ModelNotOpen" || e.code === "InvalidEndpointOrModel.NotFound") break;
      await sleep(2000 * attempt);
    }
  }
  throw lastErr;
}

async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const idx = cursor++;
      try {
        results[idx] = await worker(items[idx]);
      } catch (e) {
        results[idx] = { id: items[idx].id, error: String(e.message).slice(0, 300) };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

const scenes = plan.scenes.filter((s) => !only || only.includes(s.id));
log(`generating ${scenes.length} scene sheets with concurrency ${concurrency}`);
const results = await pool(scenes, concurrency, genScene);

// merge generation log (keep history)
let logData = { runs: [] };
try {
  logData = JSON.parse(fs.readFileSync(logPath, "utf8"));
} catch {}
logData.runs.push({ at: new Date().toISOString(), model: cfg.imageModel, results });
fs.writeFileSync(logPath, JSON.stringify(logData, null, 2));

const bad = results.filter((r) => r && r.error);
if (bad.length) {
  console.error("FAILED scenes:", bad.map((b) => `${b.id}: ${b.error}`).join(" | "));
  process.exitCode = 1;
} else {
  log("all scene sheets ready");
}
