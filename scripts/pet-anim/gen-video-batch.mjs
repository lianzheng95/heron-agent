import fs from "node:fs";
import path from "node:path";
import { arkConfig, createVideoTask, getVideoTask, downloadVideo, sleep } from "./ark.mjs";

/**
 * Seedance i2v batch generator for the 50-scene pet programme.
 *
 * Reads approved keyframe plates from assets/pet/animations/raw/plates/ and the
 * per-scene motion prompt from catalog.json, then creates one i2v task per scene.
 *
 * Approval gate: real generation requires an explicit `--yes`; without it the
 * script only validates payloads (no API task is created, nothing is billed).
 *
 * Usage:
 *   node scripts/pet-anim/gen-video-batch.mjs --dry-run --limit 3
 *   node scripts/pet-anim/gen-video-batch.mjs --category leisure --limit 10 --yes
 *   node scripts/pet-anim/gen-video-batch.mjs --only search,coffee --resolution 480p --yes
 */
const repo = path.resolve(import.meta.dirname, "..", "..");
const cfg = arkConfig(repo);
const catalogPath = path.join(repo, "assets/pet/animations/catalog.json");
const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const plateDir = path.join(repo, "assets/pet/animations/raw/plates");
const videoDir = path.join(repo, "assets/pet/animations/raw/videos");
const logPath = path.join(repo, "assets/pet/animations/video-batch-log.json");
fs.mkdirSync(videoDir, { recursive: true });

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
const concurrency = Number(opt("concurrency", "1")) || 1;
const resolution = opt("resolution", "480p");
const maxClips = Number(opt("max-clips", "10")) || 10;
const maxCostCny = Number(opt("max-cost-cny", "30")) || 30;
const TOKEN_PRICE_CNY = 46 / 1_000_000; // Seedance 2.5 flash, input w/o video (per Ark pricing)

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// `--only` deliberately reaches first-generation `done` scenes too: that is how
// the 10 original frame scenes are upgraded to Seedance clips without touching
// catalog status before their videos actually exist.
let scenes = catalog.scenes.filter((s) => s.status !== "done");
if (only) scenes = catalog.scenes.filter((s) => only.includes(s.id));
if (category) scenes = scenes.filter((s) => s.category === category);
if (limit > 0) scenes = scenes.slice(0, limit);

const withPlates = [];
const missing = [];
for (const scene of scenes) {
  const plate = path.join(plateDir, `${scene.id}-plate.png`);
  if (fs.existsSync(plate)) withPlates.push({ scene, plate });
  else missing.push(scene.id);
}
if (missing.length) log(`missing plates (run compose_plates.py first): ${missing.join(", ")}`);
if (withPlates.length === 0) {
  console.error("no scenes with plates; nothing to do");
  process.exit(1);
}

function payload(scene, platePath) {
  // Seedance 2.5 flash i2v accepts 4-30s only, so every clip is generated at the
  // 4s minimum and trimmed to the catalogue's 1-2s (or 3-4s for complex scenes)
  // target in post-processing — user-facing animations stay short.
  const seconds = Math.max(4, Math.min(30, Math.round(scene.videoParams?.seconds ?? scene.seconds ?? 2)));
  const b64 = fs.readFileSync(platePath).toString("base64");
  const text = [
    scene.videoPrompt,
    "不要出现热气、烟雾、雨滴、星光、音符、泡泡等半透明特效（这些由后期叠加）；不要出现文字或水印。",
  ].join("");
  return {
    model: scene.videoParams?.model || cfg.videoModel,
    content: [
      { type: "text", text },
      { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
    ],
    duration: seconds,
    resolution,
    ratio: "adaptive",
    watermark: false,
    generate_audio: false,
  };
}

if (dryRun) {
  const plan = withPlates.map(({ scene, plate }) => {
    const body = payload(scene, plate);
    return {
      id: scene.id,
      no: scene.no,
      model: body.model,
      duration: body.duration,
      resolution: body.resolution,
      promptChars: body.text?.length ?? scene.videoPrompt.length,
      imageBytes: fs.statSync(plate).size,
    };
  });
  console.log(JSON.stringify({ planned: plan, missing, approved }, null, 2));
  process.exit(0);
}

if (!approved) {
  console.error(
    [
      "✗ approval gate: real video generation requires --yes.",
      "  The 50-scene script catalogue must be approved by the user before spending money;",
      "  run with --dry-run to validate the batch payloads for free.",
    ].join("\n"),
  );
  process.exit(2);
}

async function pollTask(id) {
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    const task = await getVideoTask(cfg, id);
    if (task.status === "succeeded") return task;
    if (task.status === "failed" || task.status === "cancelled") {
      throw new Error(`task ${id} ${task.status}: ${task.error?.message ?? ""}`);
    }
    await sleep(5000);
  }
  throw new Error(`task ${id} timeout`);
}

function videoUrlOf(task) {
  return (
    task.content?.video_url ||
    task.content?.url ||
    task.video_url ||
    task.output?.video_url ||
    task.data?.video_url ||
    (Array.isArray(task.content) ? task.content.find((c) => c?.video_url)?.video_url : undefined)
  );
}

let spentCny = 0;
let generated = 0;

async function genOne({ scene, plate }) {
  const mp4 = path.join(videoDir, `${scene.id}.mp4`);
  if (!force && fs.existsSync(mp4) && fs.statSync(mp4).size > 1024) {
    log(`SKIP ${scene.id} (video exists)`);
    return { id: scene.id, skipped: true };
  }
  if (generated >= maxClips) return { id: scene.id, skipped: true, reason: "max-clips" };
  if (spentCny + 2.5 > maxCostCny) {
    return { id: scene.id, skipped: true, reason: "budget" };
  }
  generated += 1;
  const body = payload(scene, plate);
  log(`GEN ${scene.id} (${body.duration}s ${body.resolution}) ...`);
  const task = await createVideoTask(cfg, body);
  const taskId = task.id ?? task.task_id;
  if (!taskId) throw new Error(`no task id: ${JSON.stringify(task).slice(0, 200)}`);
  log(`  created ${taskId}`);
  const done = await pollTask(taskId);
  const url = videoUrlOf(done);
  if (!url) throw new Error(`no video url: ${JSON.stringify(done).slice(0, 300)}`);
  const buf = await downloadVideo(cfg, url);
  fs.writeFileSync(mp4, buf);
  const usage = done.usage ?? {};
  const tokens = Number(usage.completion_tokens ?? usage.total_tokens ?? 0);
  const cost = tokens * TOKEN_PRICE_CNY;
  spentCny += cost;
  log(
    `OK ${scene.id}: ${(buf.length / 1024 / 1024).toFixed(2)}MB, ${tokens} tokens ≈ ¥${cost.toFixed(2)} ` +
      `(running ¥${spentCny.toFixed(2)} / cap ¥${maxCostCny})`,
  );
  return { id: scene.id, taskId, tokens, costCny: cost, bytes: buf.length, at: new Date().toISOString() };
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
          results.push({ id: item.scene.id, error: String(e.message).slice(0, 300) });
        }
      }
    }),
  );
  return results;
}

log(
  `video batch: ${withPlates.length} scenes, model=${cfg.videoModel}, resolution=${resolution}, ` +
    `maxClips=${maxClips}, budgetCap=¥${maxCostCny}, concurrency=${concurrency}`,
);
const results = await pool(withPlates, concurrency, genOne);
let previous = { runs: [] };
try {
  previous = JSON.parse(fs.readFileSync(logPath, "utf8"));
} catch {}
previous.runs.push({
  at: new Date().toISOString(),
  model: cfg.videoModel,
  resolution,
  scenes: withPlates.map((x) => x.scene.id),
  results,
  spentCny,
});
fs.writeFileSync(logPath, JSON.stringify(previous, null, 2));
console.log(
  JSON.stringify(
    {
      generated: results.filter((r) => r.taskId).length,
      skipped: results.filter((r) => r.skipped).length,
      failed: results.filter((r) => r.error).length,
      spentCny: Number(spentCny.toFixed(2)),
    },
    null,
    2,
  ),
);
if (results.some((r) => r.error)) process.exitCode = 1;
