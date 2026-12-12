import fs from "node:fs";
import path from "node:path";

/** Minimal Volcengine Ark client for the pet-animation pipeline (no SDK dependency). */
export function loadEnv(repoRoot) {
  const envPath = path.join(repoRoot, ".env");
  const out = {};
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m) out[m[1]] = m[2];
    }
  }
  return out;
}

export function arkConfig(repoRoot) {
  const env = loadEnv(repoRoot);
  const key = process.env.SEEDREAM_API_KEY || env.SEEDREAM_API_KEY || "";
  const base =
    process.env.ARK_BASE_URL || env.ARK_BASE_URL || "https://ark.cn-beijing.volces.com/api/v3";
  if (!key) throw new Error("SEEDREAM_API_KEY is not configured (.env)");
  return {
    key,
    base,
    imageModel: process.env.SEEDREAM_IMAGE_MODEL || env.SEEDREAM_IMAGE_MODEL || "doubao-seedream-5-0-pro-260628",
    setModel: process.env.SEEDREAM_SET_MODEL || env.SEEDREAM_SET_MODEL || "doubao-seedream-5-0-260128",
    videoModel: process.env.SEEDANCE_MODEL || env.SEEDANCE_MODEL || "doubao-seedance-2-5-flash-261115",
  };
}

function headers(cfg) {
  return { Authorization: `Bearer ${cfg.key}`, "Content-Type": "application/json" };
}

async function readJson(res) {
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(`Ark HTTP ${res.status}: ${json?.error?.message ?? text.slice(0, 300)}`);
    err.status = res.status;
    err.code = json?.error?.code;
    err.body = json;
    throw err;
  }
  return json;
}

/** POST /images/generations. Returns [{b64?, url?}] plus raw usage. */
export async function generateImage(cfg, body) {
  const res = await fetch(`${cfg.base}/images/generations`, {
    method: "POST",
    headers: headers(cfg),
    body: JSON.stringify({ response_format: "b64_json", watermark: false, ...body }),
    signal: AbortSignal.timeout(300_000),
  });
  const json = await readJson(res);
  return { images: json.data ?? [], usage: json.usage, model: json.model, created: json.created };
}

/** Decode a b64_json / url data item into a Buffer. */
export async function imageBuffer(item) {
  if (item.b64_json) return Buffer.from(item.b64_json, "base64");
  if (item.url) {
    const r = await fetch(item.url);
    if (!r.ok) throw new Error(`download failed ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  }
  throw new Error("image item has neither b64_json nor url");
}

export async function createVideoTask(cfg, body) {
  const res = await fetch(`${cfg.base}/contents/generations/tasks`, {
    method: "POST",
    headers: headers(cfg),
    body: JSON.stringify(body),
  });
  return readJson(res);
}

export async function getVideoTask(cfg, id) {
  const res = await fetch(`${cfg.base}/contents/generations/tasks/${encodeURIComponent(id)}`, {
    headers: headers(cfg),
  });
  return readJson(res);
}

export async function cancelVideoTask(cfg, id) {
  const res = await fetch(`${cfg.base}/contents/generations/tasks/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: headers(cfg),
  });
  if (res.status === 404) return { ok: true, status: 404 };
  return readJson(res).catch(() => ({ ok: res.ok, status: res.status }));
}

export async function downloadVideo(cfg, url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`video download failed ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
