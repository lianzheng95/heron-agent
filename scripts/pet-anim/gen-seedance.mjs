import fs from "node:fs";
import path from "node:path";
import { arkConfig, createVideoTask, getVideoTask, downloadVideo, sleep } from "./ark.mjs";

/**
 * Seedance image-to-video upgrade for the pet scenes.
 *
 * Each scene uses a pure-green "plate" built from its first prepared frame
 * (video models do not take alpha input), plus the motion prompt written in
 * scenes.json -> `seedance`. The rendered clip is chroma-keyed back to alpha by
 * scripts/pet-anim/video_to_frames.py.
 *
 * Prepare plates + run:
 *   python scripts/pet-anim/video_to_frames.py --prepare-plates
 *   SEEDANCE_MODEL=doubao-seedance-2-5-flash-261115 node scripts/pet-anim/gen-seedance.mjs
 *
 * If the account still returns ModelNotOpen the script prints the activation
 * steps from docs/pet-animations.md and exits with code 2 (nothing is charged).
 */
const repo = path.resolve(import.meta.dirname, "..", "..");
const cfg = arkConfig(repo);
const plan = JSON.parse(fs.readFileSync(path.join(repo, "assets/pet/animations/scenes.json"), "utf8"));
const rawDir = path.join(repo, "assets/pet/animations/raw");
const taskLogPath = path.join(repo, "assets/pet/animations/video-tasks.json");
fs.mkdirSync(rawDir, { recursive: true });

const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1].split(",") : null;
const force = argv.includes("--force");
const di = argv.indexOf("--duration");
const duration = di >= 0 ? Number(argv[di + 1]) : 5;
const ri = argv.indexOf("--resolution");
const resolution = ri >= 0 ? argv[ri + 1] : process.env.SEEDANCE_RESOLUTION || "480p";
const ci = argv.indexOf("--concurrency");
const concurrency = ci >= 0 ? Number(argv[ci + 1]) : 1;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function scenePrompt(scene) {
  return [
    scene.seedance || scene.brief,
    `严格保持首帧中角色的脸、发型、护目镜、蝴蝶结、服装、羽翼、配色与画风完全一致，不要改变角色身份。`,
    `角色全身保持在画面内，位置与大小稳定，镜头固定，不要出现文字、水印、其他角色或新道具。`,
    `背景保持为纯绿色（#00FF00）纯色无缝背景，无阴影、无地面、无渐变。`,
  ].join("\n");
}

function activationHelp() {
  console.error(
    [
      "",
      "✗ Seedance 模型未在当前方舟账号开通（ModelNotOpen），未产生任何生成费用。",
      "  开通步骤（约 1 分钟）：",
      "  1. 打开 https://console.volcengine.com/ark/region:cn-beijing/model",
      "  2. 搜索「Seedance 2.5 flash」（doubao-seedance-2-5-flash-261115）",
      "  3. 点击「开通服务」（按量付费，flash 720p 约 ¥0.99/秒）",
      "  4. 在 .env 里加 SEEDANCE_MODEL=doubao-seedance-2-5-flash-261115",
      "  5. 重新执行 node scripts/pet-anim/gen-seedance.mjs",
      "",
    ].join("\n"),
  );
}

function plateBase64(sceneId) {
  const p = path.join(rawDir, `${sceneId}-plate.png`);
  if (!fs.existsSync(p)) {
    throw new Error(
      `${sceneId}: missing ${p}; run: python scripts/pet-anim/video_to_frames.py --prepare-plates`,
    );
  }
  return fs.readFileSync(p).toString("base64");
}

async function pollTask(id) {
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    const task = await getVideoTask(cfg, id);
    log(`  ${id}: ${task.status ?? "unknown"}`);
    if (task.status === "succeeded") return task;
    if (task.status === "failed" || task.status === "cancelled") {
      throw new Error(`task ${id} ${task.status}: ${task.error?.message ?? ""}`);
    }
    await sleep(5_000);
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

async function genScene(scene) {
  const mp4 = path.join(rawDir, `${scene.id}.mp4`);
  if (!force && fs.existsSync(mp4) && fs.statSync(mp4).size > 1024) {
    log(`SKIP ${scene.id} (raw video exists)`);
    return { id: scene.id, skipped: true };
  }
  log(`GEN ${scene.id} (${resolution}, ${duration}s) ...`);
  const task = await createVideoTask(cfg, {
    model: cfg.videoModel,
    content: [
      { type: "text", text: scenePrompt(scene) },
      { type: "image_url", image_url: { url: `data:image/png;base64,${plateBase64(scene.id)}` } },
    ],
    duration,
    resolution,
    ratio: "adaptive",
    watermark: false,
    camera_fixed: true,
    generate_audio: false,
  });
  const taskId = task.id ?? task.task_id;
  if (!taskId) throw new Error(`no task id: ${JSON.stringify(task).slice(0, 300)}`);
  log(`  created task ${taskId}`);
  const done = await pollTask(taskId);
  const url = videoUrlOf(done);
  if (!url) throw new Error(`no video url: ${JSON.stringify(done).slice(0, 400)}`);
  const buf = await downloadVideo(cfg, url);
  fs.writeFileSync(mp4, buf);
  log(`OK ${scene.id}: ${(buf.length / 1024 / 1024).toFixed(2)}MB -> ${mp4}`);
  return {
    id: scene.id,
    taskId,
    model: cfg.videoModel,
    resolution,
    duration,
    bytes: buf.length,
    at: new Date().toISOString(),
    usage: done.usage,
  };
}

async function pool(items, limit, worker) {
  const out = [];
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const item = items[cursor++];
        try {
          out.push(await worker(item));
        } catch (e) {
          if (e.code === "ModelNotOpen" || String(e.message).includes("ModelNotOpen")) {
            activationHelp();
            process.exitCode = 2;
            return;
          }
          out.push({ id: item.id, error: String(e.message).slice(0, 300) });
        }
      }
    }),
  );
  return out;
}

const scenes = plan.scenes.filter((s) => !only || only.includes(s.id));
log(`Seedance: ${scenes.length} scenes, model=${cfg.videoModel}, concurrency=${concurrency}`);
const results = await pool(scenes, concurrency, genScene);
if (process.exitCode === 2) process.exit(2);
let previous = { runs: [] };
try {
  previous = JSON.parse(fs.readFileSync(taskLogPath, "utf8"));
} catch {}
previous.runs.push({ at: new Date().toISOString(), model: cfg.videoModel, resolution, duration, results });
fs.writeFileSync(taskLogPath, JSON.stringify(previous, null, 2));
const failed = results.filter((r) => r?.error);
if (failed.length) {
  console.error("FAILED:", failed.map((f) => `${f.id}: ${f.error}`).join(" | "));
  process.exitCode = 1;
} else {
  log("all raw videos ready; run: python scripts/pet-anim/video_to_frames.py --all");
}
