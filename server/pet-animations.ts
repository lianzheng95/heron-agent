import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nowIso } from "./clock.js";
import { getProvider } from "./providers.js";
import type { Runtime } from "./runtime.js";
import type { Store } from "./store.js";

/** Providers whose API credentials support video generation (Seedance / Veo / Sora / Hailuo). */
export const VIDEO_GENERATION_PROVIDER_IDS = ["doubao", "google", "openai", "minimax"] as const;
export const RECOMMENDED_VIDEO_PROVIDER_ID = "doubao";
const DEFAULT_SEEDANCE_MODEL = "doubao-seedance-2-5-flash-261115";
const DEFAULT_ARK_BASE_URL = "https://ark.cn-beijing.volces.com/api/v3";

export interface PetAnimationSceneRecord {
  id: string;
  no: number;
  name: string;
  category: string;
  usageScenario: string;
  oneLine: string;
  motionPrompt: string;
  seconds: number;
  loop: boolean;
  defaultWebm?: string;
  customVideoUrl?: string;
}

export interface PetAnimationJobState {
  status: "idle" | "running" | "succeeded" | "failed";
  providerId?: string;
  model?: string;
  total: number;
  completed: number;
  failed: number;
  currentSceneId?: string;
  currentSceneName?: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  completedScenes: string[];
}

interface RawCatalogScene {
  no?: number;
  id: string;
  name?: string;
  category?: string;
  kind?: string;
  seconds?: number;
  trigger?: string;
  oneLine?: string;
  videoPrompt?: string;
  clip?: {
    webm?: string;
    loop?: boolean;
  };
}

function locateCatalogFile(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), "assets", "pet", "animations", "catalog.json"),
    path.resolve(here, "..", "assets", "pet", "animations", "catalog.json"),
    path.resolve(here, "..", "..", "assets", "pet", "animations", "catalog.json"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Converts a character-specific Seedance prompt from catalog.json into a reusable
 * motion prompt that preserves whatever custom character avatar is supplied in the
 * reference first-frame image while keeping the exact choreography and green-screen
 * chroma-key constraints.
 */
function buildReusableMotionPrompt(raw: RawCatalogScene): string {
  const source = String(raw.videoPrompt ?? "").trim();
  const actionIndex = source.indexOf("动作：");
  const actionTail =
    actionIndex >= 0
      ? source.slice(actionIndex)
      : `动作：${raw.oneLine ?? raw.name ?? raw.id}。镜头固定、角色全身保持在画面内、动作连贯流畅。背景保持纯绿色（#00FF00）无缝纯色，无阴影、无地面、无渐变、无文字、无水印、无其他角色。`;
  return `严格保持首帧参考图中自定义角色的形象、五官、发型、服饰、配色、比例与画风完全一致，不要改变角色身份。${actionTail}`;
}

export function ensurePetAnimationRegistry(store: Store): void {
  const existingCount = store.db.count("pet_animation_scenes");
  if (existingCount >= 50) return;

  const catalogFile = locateCatalogFile();
  if (!catalogFile) return;

  let parsed: { scenes?: RawCatalogScene[] } | null = null;
  try {
    parsed = JSON.parse(fs.readFileSync(catalogFile, "utf8")) as { scenes?: RawCatalogScene[] };
  } catch {
    return;
  }
  const list = Array.isArray(parsed?.scenes) ? parsed!.scenes : [];
  if (!list.length) return;

  const now = nowIso();
  store.db.transaction(() => {
    for (let index = 0; index < list.length; index += 1) {
      const item = list[index]!;
      if (!item?.id) continue;
      const loop = item.clip?.loop ?? item.kind === "loop";
      const motionPrompt = buildReusableMotionPrompt(item);
      store.db.run(
        `INSERT INTO pet_animation_scenes
          (id, scene_no, name, category, usage_scenario, one_line, motion_prompt, seconds, is_loop, default_webm, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           scene_no = excluded.scene_no,
           name = excluded.name,
           category = excluded.category,
           usage_scenario = excluded.usage_scenario,
           one_line = excluded.one_line,
           motion_prompt = excluded.motion_prompt,
           seconds = excluded.seconds,
           is_loop = excluded.is_loop,
           default_webm = excluded.default_webm,
           updated_at = excluded.updated_at`,
        item.id,
        typeof item.no === "number" ? item.no : index + 1,
        item.name || item.id,
        item.category || "agent",
        item.trigger || "默认桌宠陪伴场景",
        item.oneLine || "",
        motionPrompt,
        typeof item.seconds === "number" && item.seconds > 0 ? item.seconds : 4,
        loop ? 1 : 0,
        item.clip?.webm ?? `/assets/pet/animations/videos/${item.id}/${item.id}.webm`,
        now,
      );
    }
  });
}

function customAnimDir(store: Store): string {
  return path.join(store.dir, "pet", "custom-animations");
}

function jobStatePath(store: Store): string {
  return path.join(customAnimDir(store), "job.json");
}

export function customSceneVideoFile(store: Store, sceneId: string): string {
  const safe = sceneId.replace(/[^a-zA-Z0-9_-]/g, "");
  return path.join(customAnimDir(store), `${safe}.mp4`);
}

export function listRecordedPetAnimationScenes(store: Store): PetAnimationSceneRecord[] {
  ensurePetAnimationRegistry(store);
  const rows = store.db.all<{
    id: string;
    scene_no: number;
    name: string;
    category: string;
    usage_scenario: string;
    one_line: string;
    motion_prompt: string;
    seconds: number;
    is_loop: number;
    default_webm: string | null;
  }>("SELECT * FROM pet_animation_scenes ORDER BY scene_no ASC");

  return rows.map((row) => {
    const file = customSceneVideoFile(store, row.id);
    const hasCustomClip = fs.existsSync(file) && fs.statSync(file).size > 256;
    const mtime = hasCustomClip ? String(Math.trunc(fs.statSync(file).mtimeMs)) : "";
    return {
      id: row.id,
      no: row.scene_no,
      name: row.name,
      category: row.category,
      usageScenario: row.usage_scenario,
      oneLine: row.one_line,
      motionPrompt: row.motion_prompt,
      seconds: Number(row.seconds || 4),
      loop: Boolean(row.is_loop),
      defaultWebm: row.default_webm ?? undefined,
      ...(hasCustomClip
        ? { customVideoUrl: `/api/pet/animations/custom/${encodeURIComponent(row.id)}?v=${mtime}` }
        : {}),
    };
  });
}

/**
 * Checks whether the user has configured an API connection with a saved API Key
 * for a video-capable generation provider (prioritizing Volcengine Ark / Seedance).
 */
export function resolveVideoGenerationCredential(store: Store): {
  configured: boolean;
  connectionId?: string;
  providerId?: string;
  providerLabel?: string;
  apiKey?: string;
  baseUrl?: string;
} {
  const settings = store.getSettings();
  const connections = settings.apiConnections ?? [];
  const customProviders = settings.customProviders ?? [];

  for (const targetProvider of VIDEO_GENERATION_PROVIDER_IDS) {
    const conn = connections.find(
      (item) => item.provider === targetProvider && store.hasApiKeyForConnection(item.id),
    );
    if (conn) {
      const info = getProvider(conn.provider, customProviders, store.config.ollamaBaseUrl);
      const apiKey = store.apiKeyFor(conn.provider, conn.id);
      if (apiKey) {
        return {
          configured: true,
          connectionId: conn.id,
          providerId: conn.provider,
          providerLabel: info.label,
          apiKey,
          baseUrl: info.baseUrl || DEFAULT_ARK_BASE_URL,
        };
      }
    }
  }

  // Also accept a custom OpenAI/Ark-compatible connection whose name or id mentions seedance / video / ark
  for (const conn of connections) {
    if (!store.hasApiKeyForConnection(conn.id)) continue;
    const info = getProvider(conn.provider, customProviders, store.config.ollamaBaseUrl);
    if (/seedance|video|视频|ark|volces|kling|可灵|runway|veo|sora/i.test(`${conn.name} ${info.label} ${info.baseUrl ?? ""}`)) {
      const apiKey = store.apiKeyFor(conn.provider, conn.id);
      if (apiKey) {
        return {
          configured: true,
          connectionId: conn.id,
          providerId: conn.provider,
          providerLabel: info.label,
          apiKey,
          baseUrl: info.baseUrl || DEFAULT_ARK_BASE_URL,
        };
      }
    }
  }

  return { configured: false };
}

export function getCustomPetAnimationJob(store: Store): PetAnimationJobState {
  const file = jobStatePath(store);
  if (!fs.existsSync(file)) {
    return { status: "idle", total: 0, completed: 0, failed: 0, completedScenes: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as PetAnimationJobState;
  } catch {
    return { status: "idle", total: 0, completed: 0, failed: 0, completedScenes: [] };
  }
}

function writeJobState(store: Store, state: PetAnimationJobState): void {
  const file = jobStatePath(store);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

const activeJobs = new Set<string>();

function extractVideoUrl(task: Record<string, unknown>): string | undefined {
  const content = task.content as Record<string, unknown> | Array<Record<string, unknown>> | undefined;
  if (Array.isArray(content)) {
    const hit = content.find((c) => typeof c?.video_url === "string");
    if (hit && typeof hit.video_url === "string") return hit.video_url;
  } else if (content && typeof content === "object") {
    if (typeof content.video_url === "string") return content.video_url;
    if (typeof content.url === "string") return content.url;
  }
  if (typeof task.video_url === "string") return task.video_url;
  const output = task.output as Record<string, unknown> | undefined;
  if (output && typeof output.video_url === "string") return output.video_url;
  return undefined;
}

async function generateOneSeedanceClip(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  avatarDataUrl: string;
}): Promise<Buffer> {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const createRes = await fetch(`${base}/contents/generations/tasks`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: opts.model,
      content: [
        { type: "text", text: opts.prompt },
        { type: "image_url", image_url: { url: opts.avatarDataUrl } },
      ],
      duration: 4,
      resolution: "480p",
      ratio: "adaptive",
      watermark: false,
      generate_audio: false,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const createText = await createRes.text();
  let createJson: Record<string, unknown> = {};
  try {
    createJson = JSON.parse(createText) as Record<string, unknown>;
  } catch {
    // raw text fallback
  }
  if (!createRes.ok) {
    const errObj = createJson.error as Record<string, unknown> | undefined;
    throw new Error(String(errObj?.message ?? (`视频生成接口返回 HTTP ${createRes.status}: ${createText.slice(0, 200)}`)));
  }
  const taskId = String(createJson.id ?? createJson.task_id ?? "");
  if (!taskId) {
    throw new Error("视频生成接口未返回任务 ID");
  }

  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 4_000));
    const pollRes = await fetch(`${base}/contents/generations/tasks/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${opts.apiKey}` },
      signal: AbortSignal.timeout(30_000),
    });
    const pollJson = (await pollRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (!pollRes.ok) {
      throw new Error(`查询视频任务状态失败（HTTP ${pollRes.status}）`);
    }
    const st = String(pollJson.status ?? "");
    if (st === "succeeded") {
      const videoUrl = extractVideoUrl(pollJson);
      if (!videoUrl) throw new Error("视频生成已完成，但未返回视频下载地址");
      const dl = await fetch(videoUrl, { signal: AbortSignal.timeout(120_000) });
      if (!dl.ok) throw new Error(`下载生成的桌宠动画失败（HTTP ${dl.status}）`);
      return Buffer.from(await dl.arrayBuffer());
    }
    if (st === "failed" || st === "cancelled") {
      const errObj = pollJson.error as Record<string, unknown> | undefined;
      throw new Error(String(errObj?.message ?? `视频生成任务失败（${st}）`));
    }
  }
  throw new Error("视频生成任务超时");
}

export function startCustomPetAnimationJob(
  store: Store,
  runtime: Runtime,
  avatarPngBuffer: Buffer,
  requestedSceneIds?: string[],
): PetAnimationJobState {
  const cred = resolveVideoGenerationCredential(store);
  if (!cred.configured || !cred.apiKey) {
    throw new Error("尚未配置视频生成模型的 API Key");
  }
  if (activeJobs.has(store.dir)) {
    return getCustomPetAnimationJob(store);
  }

  const allScenes = listRecordedPetAnimationScenes(store);
  const targetScenes =
    requestedSceneIds && requestedSceneIds.length > 0
      ? allScenes.filter((s) => requestedSceneIds.includes(s.id))
      : allScenes;

  const initial: PetAnimationJobState = {
    status: "running",
    providerId: cred.providerId,
    model: DEFAULT_SEEDANCE_MODEL,
    total: targetScenes.length,
    completed: 0,
    failed: 0,
    currentSceneId: targetScenes[0]?.id,
    currentSceneName: targetScenes[0]?.name,
    startedAt: nowIso(),
    completedScenes: [],
  };
  writeJobState(store, initial);
  activeJobs.add(store.dir);

  const avatarDataUrl = `data:image/png;base64,${avatarPngBuffer.toString("base64")}`;
  const isDemo = Boolean(store.getSettings().demoMode);

  void (async () => {
    const state: PetAnimationJobState = { ...initial, completedScenes: [] };
    try {
      fs.mkdirSync(customAnimDir(store), { recursive: true });
      for (const scene of targetScenes) {
        state.currentSceneId = scene.id;
        state.currentSceneName = scene.name;
        writeJobState(store, state);
        runtime.events.emit("pet_updated", { job: state });

        if (isDemo) {
          // Deterministic zero-cost simulation in demo/test mode
          await new Promise((r) => setTimeout(r, 25));
          state.completed += 1;
          state.completedScenes.push(scene.id);
          continue;
        }

        try {
          const buf = await generateOneSeedanceClip({
            baseUrl: cred.baseUrl || DEFAULT_ARK_BASE_URL,
            apiKey: cred.apiKey!,
            model: DEFAULT_SEEDANCE_MODEL,
            prompt: `${scene.motionPrompt}不要出现热气、烟雾、雨滴、星光、音符、泡泡等半透明特效；不要出现文字或水印。`,
            avatarDataUrl,
          });
          fs.writeFileSync(customSceneVideoFile(store, scene.id), buf);
          state.completed += 1;
          state.completedScenes.push(scene.id);
        } catch (err) {
          state.failed += 1;
          state.error = err instanceof Error ? err.message : String(err);
          // Stop immediately on auth / quota / model-not-open error rather than retrying 50 times
          break;
        }
      }

      state.currentSceneId = undefined;
      state.currentSceneName = undefined;
      state.finishedAt = nowIso();
      state.status = state.failed > 0 && state.completed === 0 ? "failed" : "succeeded";
      writeJobState(store, state);
      runtime.events.emit("pet_updated", { job: state });
    } finally {
      activeJobs.delete(store.dir);
    }
  })();

  return initial;
}
