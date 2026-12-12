import fs from "node:fs";
import path from "node:path";
import { arkConfig, generateImage, imageBuffer, sleep } from "./ark.mjs";

/**
 * Keyframe (first-frame) generator for the 50-scene pet programme.
 *
 * Method: multi-reference image generation on a SOLID GREEN background — all
 * four shipped poses are passed as references (up to 10 are allowed in normal
 * mode) so the character ID stays locked, then the green plate is fed straight
 * into Seedance i2v and chroma-keyed back to alpha after video generation.
 *
 * Approval gate: real generation requires `--yes`. `--dry-run` prints/writes
 * prompts for free.
 *
 * Usage:
 *   node scripts/pet-anim/gen-keyframes.mjs --dry-run
 *   node scripts/pet-anim/gen-keyframes.mjs --only coffee,search --yes
 *   node scripts/pet-anim/gen-keyframes.mjs --category leisure --limit 10 --yes
 */
const repo = path.resolve(import.meta.dirname, "..", "..");
const cfg = arkConfig(repo);
const catalogPath = path.join(repo, "assets/pet/animations/catalog.json");
const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const poseDir = path.join(repo, "assets/pet/animations/reference/poses");
const poseFiles = ["heron-idle", "heron-happy", "heron-thinking", "heron-sleeping"].map((n) =>
  path.join(poseDir, `${n}.png`),
);
const poseUris = poseFiles.filter((p) => fs.existsSync(p)).map((p) => "data:image/png;base64," + fs.readFileSync(p).toString("base64"));
if (poseUris.length === 0) throw new Error("no pose reference images found; run the reference conversion first");
const outDir = path.join(repo, "assets/pet/animations/keyframes");
const indexPath = path.join(outDir, "index.json");
fs.mkdirSync(outDir, { recursive: true });

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name.startsWith("--") ? name : `--${name}`);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const dryRun = flag("dry-run");
const approved = flag("yes");
const force = flag("force");
const only = opt("only") ? opt("only").split(",") : null;
const category = opt("category");
const limit = Number(opt("limit", "0")) || 0;
const concurrency = Number(opt("concurrency", "2")) || 2;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function framePrompt(scene) {
  return [
    "参考图是同一角色的四个姿态设定，请严格保持这个角色的身份。",
    `角色：${catalog.character.identity}。`,
    `画风：${catalog.character.style}。`,
    `生成该角色的单帧游戏定妆图，画面内容：${scene.firstFrame}。`,
    "角色全身完整、居中、脚底位置靠近画面下方，四周留白，角色高度约为画面高度的 72%，任何部位不碰到画面边界。",
    "背景为纯绿色（#00FF00）无缝纯色背景，无阴影、无地面、无渐变、无文字、无数字、无边框、无其他角色、无多余肢体。",
    "不要画热气、烟雾、雨滴、星光、音符、泡泡等半透明特效（这些由后期叠加）；道具只画实体部分。",
    scene.promptExtra || "",
  ]
    .filter(Boolean)
    .join("\n");
}

let scenes = catalog.scenes.filter((s) => s.status !== "done");
if (only) scenes = scenes.filter((s) => only.includes(s.id));
if (category) scenes = scenes.filter((s) => s.category === category);
if (limit > 0) scenes = scenes.slice(0, limit);
if (scenes.length === 0) {
  console.error("no planned scenes matched the filters");
  process.exit(1);
}

const plan = scenes.map((s) => ({ no: s.no, id: s.id, name: s.name, category: s.category, prompt: framePrompt(s) }));

if (dryRun) {
  fs.writeFileSync(path.join(outDir, "prompts.json"), JSON.stringify(plan, null, 2));
  console.log(`[dry-run] ${plan.length} keyframe prompts -> ${path.join(outDir, "prompts.json")}`);
  for (const p of plan.slice(0, 1)) console.log(`\n--- ${p.no}. ${p.id} ${p.name} ---\n${p.prompt}`);
  process.exit(0);
}
if (!approved) {
  console.error("✗ approval gate: keyframe generation requires --yes (use --dry-run to inspect prompts).");
  process.exit(2);
}

async function genOne(scene) {
  const out = path.join(outDir, `${scene.id}.png`);
  if (!force && fs.existsSync(out) && fs.statSync(out).size > 1024) {
    log(`SKIP ${scene.id} (keyframe exists)`);
    return { id: scene.id, skipped: true };
  }
  const body = {
    model: cfg.imageModel,
    prompt: framePrompt(scene),
    image: poseUris,
    size: "2K",
    output_format: "png",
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
      fs.writeFileSync(out, buf);
      log(`OK ${scene.id}: ${(buf.length / 1024).toFixed(0)}KB ${Date.now() - t0}ms`);
      return { id: scene.id, ms: Date.now() - t0, bytes: buf.length, usage, at: new Date().toISOString() };
    } catch (e) {
      lastErr = e;
      log(`FAIL ${scene.id}: ${e.status ?? ""} ${e.code ?? ""} ${String(e.message).slice(0, 180)}`);
      if (e.code === "ModelNotOpen" || e.code === "InvalidEndpointOrModel.NotFound") break;
      await sleep(2000 * attempt);
    }
  }
  throw lastErr;
}

async function pool(items, n, worker) {
  const results = [];
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (cursor < items.length) {
        const item = items[cursor++];
        try {
          results.push(await worker(item));
        } catch (e) {
          results.push({ id: item.id, error: String(e.message).slice(0, 300) });
        }
      }
    }),
  );
  return results;
}

let index = { runs: [] };
try {
  index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
} catch {
  /* first run */
}
log(`keyframes: ${scenes.length} scenes, model=${cfg.imageModel}, refs=${poseUris.length}, concurrency=${concurrency}`);
const results = await pool(scenes, concurrency, genOne);
index.runs.push({ at: new Date().toISOString(), model: cfg.imageModel, scenes: scenes.map((s) => s.id), results });
fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
const failed = results.filter((r) => r?.error);
if (failed.length) {
  console.error("FAILED:", failed.map((f) => `${f.id}: ${f.error}`).join(" | "));
  process.exitCode = 1;
} else {
  log("all keyframes ready");
}
