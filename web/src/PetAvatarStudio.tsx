import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  generateCustomPetAnimations,
  getPetAnimationJob,
  getPetAnimations,
  getPetState,
  resetPetAvatar,
  savePetAvatar,
} from "./api";
import PetAnimation, { getPetAnimationScene, usePetAnimationManifest } from "./PetAnimation";
import type { PetAction, PetAnimationJobState, PetAnimationSceneRecord, PetState } from "./types";

/**
 * Preview pills mapped directly to genuine Seedance 2.5 (24fps VP9-alpha WebM)
 * scenes in `assets/pet/animations/manifest.json`.
 */
const PREVIEW_SCENES: Array<{ id: string; fallbackAction: PetAction; label: string; icon: string }> = [
  { id: "idle", fallbackAction: "idle", label: "呼吸待机", icon: "✨" },
  { id: "greeting", fallbackAction: "greeting", label: "招手问候", icon: "👋" },
  { id: "thinking", fallbackAction: "thinking", label: "专注思考", icon: "💭" },
  { id: "working", fallbackAction: "working", label: "伏案工作", icon: "⚡" },
  { id: "monitor", fallbackAction: "monitor", label: "巡检盯盘", icon: "📡" },
  { id: "celebrate", fallbackAction: "celebrate", label: "庆祝开心", icon: "🎉" },
  { id: "rest", fallbackAction: "sleeping", label: "小憩休息", icon: "💤" },
];

/**
 * Edge-connected flood-fill background remover on an offscreen HTML5 Canvas.
 * Removes uniform light/solid backdrops starting from the 4 corners & border
 * while preserving interior highlights (e.g. white clothes, eyes, feathers).
 */
function processAvatarCutout(
  img: HTMLImageElement,
  autoRemoveBg: boolean,
  tolerance: number,
): string {
  const maxDim = 420;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return "";
  ctx.drawImage(img, 0, 0, w, h);

  if (autoRemoveBg) {
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;

    const corners = [
      [0, 0],
      [w - 1, 0],
      [0, h - 1],
      [w - 1, h - 1],
    ];
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let samples = 0;
    for (const [cx, cy] of corners) {
      const idx = (cy * w + cx) * 4;
      if (data[idx + 3] > 20) {
        sr += data[idx];
        sg += data[idx + 1];
        sb += data[idx + 2];
        samples += 1;
      }
    }

    if (samples > 0) {
      const bgR = sr / samples;
      const bgG = sg / samples;
      const bgB = sb / samples;
      const tolSq = tolerance * tolerance * 3;
      const softTolSq = (tolerance + 18) * (tolerance + 18) * 3;

      const visited = new Uint8Array(w * h);
      const queue = new Int32Array(w * h);
      let head = 0;
      let tail = 0;

      const colorDistSq = (idx: number) => {
        const dr = data[idx] - bgR;
        const dg = data[idx + 1] - bgG;
        const db = data[idx + 2] - bgB;
        return dr * dr + dg * dg + db * db;
      };

      const pushIfBg = (x: number, y: number) => {
        const p = y * w + x;
        if (visited[p]) return;
        const idx = p * 4;
        if (data[idx + 3] === 0 || colorDistSq(idx) <= tolSq) {
          visited[p] = 1;
          queue[tail++] = p;
        }
      };

      for (let x = 0; x < w; x++) {
        pushIfBg(x, 0);
        pushIfBg(x, h - 1);
      }
      for (let y = 0; y < h; y++) {
        pushIfBg(0, y);
        pushIfBg(w - 1, y);
      }

      while (head < tail) {
        const p = queue[head++];
        const x = p % w;
        const y = (p - x) / w;
        data[p * 4 + 3] = 0;
        if (x > 0) pushIfBg(x - 1, y);
        if (x + 1 < w) pushIfBg(x + 1, y);
        if (y > 0) pushIfBg(x, y - 1);
        if (y + 1 < h) pushIfBg(x, y + 1);
      }

      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const p = y * w + x;
          if (visited[p]) continue;
          if (visited[p - 1] || visited[p + 1] || visited[p - w] || visited[p + w]) {
            const idx = p * 4;
            const d2 = colorDistSq(idx);
            if (d2 <= softTolSq) {
              data[idx + 3] = Math.round(data[idx + 3] * 0.42);
            }
          }
        }
      }

      ctx.putImageData(imgData, 0, 0);
    }

    const croppedData = ctx.getImageData(0, 0, w, h).data;
    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;
    let anyOpaque = false;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (croppedData[(y * w + x) * 4 + 3] > 18) {
          anyOpaque = true;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (anyOpaque) {
      const pad = 6;
      const sx = Math.max(0, minX - pad);
      const sy = Math.max(0, minY - pad);
      const sw = Math.min(w - sx, maxX - minX + 1 + pad * 2);
      const sh = Math.min(h - sy, maxY - minY + 1 + pad * 2);
      const out = document.createElement("canvas");
      out.width = sw;
      out.height = sh;
      out.getContext("2d")?.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      return out.toDataURL("image/png");
    }
  }

  return canvas.toDataURL("image/png");
}

export function PetAvatarStudio({
  compact = false,
  singleColumn = false,
  hasVideoApiKey,
  onRequireVideoApiKey,
  onSaved,
  onClose,
}: {
  compact?: boolean;
  singleColumn?: boolean;
  /** Whether the user currently has a video-generation API Key configured. */
  hasVideoApiKey?: boolean;
  /** Invoked when clicking "一键生成桌宠动画" without any video-generation API Key. */
  onRequireVideoApiKey?: () => void;
  onSaved?: (next: PetState) => void;
  onClose?: () => void;
}) {
  const manifest = usePetAnimationManifest();
  const [pet, setPet] = useState<PetState | null>(null);
  const [name, setName] = useState("Heron");
  const [previewSceneId, setPreviewSceneId] = useState<string>("idle");
  const [recordedScenes, setRecordedScenes] = useState<PetAnimationSceneRecord[]>([]);
  const [animJob, setAnimJob] = useState<PetAnimationJobState | null>(null);
  const [serverVideoKeyReady, setServerVideoKeyReady] = useState<boolean>(false);
  const [autoRemoveBg, setAutoRemoveBg] = useState(true);
  const [tolerance, setTolerance] = useState(32);
  const [uploadedImg, setUploadedImg] = useState<HTMLImageElement | null>(null);
  const [cutoutUrl, setCutoutUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void getPetState()
      .then((state) => {
        setPet(state);
        setName(state.name || "Heron");
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void getPetAnimations()
      .then((snap) => {
        setRecordedScenes(snap.scenes ?? []);
        setAnimJob(snap.job ?? null);
        setServerVideoKeyReady(Boolean(snap.videoApi?.configured));
      })
      .catch(() => undefined);
  }, [hasVideoApiKey]);

  useEffect(() => {
    if (animJob?.status !== "running") return;
    const timer = window.setInterval(() => {
      void getPetAnimationJob()
        .then((res) => {
          setAnimJob(res.job);
          setServerVideoKeyReady(Boolean(res.videoApi?.configured));
          if (res.job.status !== "running") {
            void getPetAnimations()
              .then((snap) => setRecordedScenes(snap.scenes ?? []))
              .catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }, 2200);
    return () => window.clearInterval(timer);
  }, [animJob?.status]);

  useEffect(() => {
    if (!uploadedImg) return;
    setCutoutUrl(processAvatarCutout(uploadedImg, autoRemoveBg, tolerance));
  }, [uploadedImg, autoRemoveBg, tolerance]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) {
      setStatusMsg("图片太大了，请选择 6MB 以内的 PNG/JPG/WebP 图像");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        setUploadedImg(img);
        setStatusMsg("已载入自定义形象，可点击「一键生成桌宠动画」或直接应用");
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  };

  const activePreviewMeta = PREVIEW_SCENES.find((item) => item.id === previewSceneId) ?? PREVIEW_SCENES[0];
  const activeManifestScene = getPetAnimationScene(manifest, previewSceneId);
  const activeRecordedScene = recordedScenes.find((item) => item.id === previewSceneId);
  const isCustomAvatarActive = Boolean(cutoutUrl) || Boolean(pet?.avatarMode === "custom" && pet?.customAvatarUrl);

  const fallbackSpriteUrl =
    cutoutUrl ||
    (pet?.avatarMode === "custom" && pet.customAvatarUrl
      ? pet.customAvatarUrl
      : pet?.defaultSprites[activePreviewMeta.fallbackAction] || "/assets/pet/heron-idle.png");

  const handleSave = async () => {
    setSaving(true);
    setStatusMsg("");
    try {
      if (cutoutUrl) {
        await savePetAvatar({
          name: name.trim() || "Heron",
          avatarMode: "custom",
          imageDataUrl: cutoutUrl,
        });
      } else {
        await savePetAvatar({
          name: name.trim() || "Heron",
          avatarMode: pet?.avatarMode ?? "default",
        });
      }
      const next = await getPetState();
      setPet(next);
      setUploadedImg(null);
      setCutoutUrl(null);
      setStatusMsg("已保存桌宠设置");
      onSaved?.(next);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefault = async () => {
    setSaving(true);
    setStatusMsg("");
    try {
      await resetPetAvatar();
      setUploadedImg(null);
      setCutoutUrl(null);
      const next = await getPetState();
      setPet(next);
      setStatusMsg("已恢复默认 Heron 形象");
      onSaved?.(next);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "恢复失败");
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateAnimations = async () => {
    const videoKeyConfigured = hasVideoApiKey !== undefined ? hasVideoApiKey : serverVideoKeyReady;
    if (!videoKeyConfigured) {
      onRequireVideoApiKey?.();
      return;
    }

    setGenerating(true);
    setStatusMsg("");
    try {
      const res = await generateCustomPetAnimations({
        ...(cutoutUrl ? { imageDataUrl: cutoutUrl } : {}),
      });
      setAnimJob(res.job);
      if (cutoutUrl) {
        const next = await getPetState();
        setPet(next);
        setUploadedImg(null);
        setCutoutUrl(null);
        onSaved?.(next);
      }
      setStatusMsg(`已启动生成任务（共 ${res.job.total} 个场景）`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "missing_video_api_key") {
        onRequireVideoApiKey?.();
        return;
      }
      setStatusMsg(err instanceof Error ? err.message : "启动动画生成失败");
    } finally {
      setGenerating(false);
    }
  };

  const renderStageContent = () => {
    if (isCustomAvatarActive) {
      if (!cutoutUrl && activeRecordedScene?.customVideoUrl) {
        return (
          <video
            key={activeRecordedScene.customVideoUrl}
            src={activeRecordedScene.customVideoUrl}
            className="pet-custom-video"
            autoPlay
            loop
            muted
            playsInline
          />
        );
      }
      return <img src={fallbackSpriteUrl} alt={name} className="pet-sprite-img" draggable={false} />;
    }
    if (activeManifestScene) {
      return <PetAnimation key={previewSceneId} scene={activeManifestScene} loop />;
    }
    return <img src={fallbackSpriteUrl} alt={name} className="pet-sprite-img" draggable={false} />;
  };

  const jobBannerText = (() => {
    if (!animJob || animJob.status === "idle") return "";
    if (animJob.status === "running") {
      return `正在生成桌宠动画（${animJob.completed}/${animJob.total}）${
        animJob.currentSceneName ? ` · ${animJob.currentSceneName}` : ""
      }`;
    }
    if (animJob.status === "failed") {
      return animJob.error ? `动画生成失败：${animJob.error}` : "动画生成失败";
    }
    if (animJob.status === "succeeded" && animJob.total > 0) {
      return `已完成 ${animJob.completed}/${animJob.total} 个桌宠动画生成`;
    }
    return "";
  })();

  if (singleColumn) {
    return (
      <div className="ucfg-pet-single">
        <div className="auto-config-row">
          <label className="auto-config-label" htmlFor="ucfg-pet-name">
            桌宠昵称
          </label>
          <div className="auto-config-value">
            <input
              id="ucfg-pet-name"
              type="text"
              className="auto-clean-input"
              value={name}
              maxLength={24}
              onChange={(e) => setName(e.target.value)}
              placeholder="Heron"
            />
          </div>
        </div>

        <div className="auto-config-row">
          <span className="auto-config-label">形象与动作预览</span>
          <div className="auto-config-value ucfg-pet-preview-stack">
            <div className="ucfg-pet-stage" data-preview-scene={previewSceneId}>
              {renderStageContent()}
            </div>
            <div className="ucfg-pet-actions-row">
              {PREVIEW_SCENES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`auto-freq-chip ${previewSceneId === item.id ? "is-active" : ""}`}
                  onClick={() => setPreviewSceneId(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="auto-config-row">
          <span className="auto-config-label">自定义形象</span>
          <div className="auto-config-value ucfg-inline-actions">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              style={{ display: "none" }}
              onChange={handleFileChange}
            />
            <button
              type="button"
              className="secondary-btn small"
              onClick={() => fileInputRef.current?.click()}
            >
              上传单张形象图
            </button>
            {isCustomAvatarActive && (
              <button
                type="button"
                className="primary-btn small"
                onClick={() => void handleGenerateAnimations()}
                disabled={generating || animJob?.status === "running"}
              >
                {animJob?.status === "running" ? "动画生成中…" : "一键生成桌宠动画"}
              </button>
            )}
            <button
              type="button"
              className="secondary-btn small"
              onClick={handleResetDefault}
              disabled={saving}
            >
              恢复默认形象
            </button>
            <button
              type="button"
              className={isCustomAvatarActive ? "secondary-btn small" : "primary-btn small"}
              onClick={handleSave}
              disabled={saving}
            >
              {saving ? "保存中…" : cutoutUrl ? "应用自定义形象" : "保存桌宠昵称"}
            </button>
            {(statusMsg || jobBannerText) && (
              <span className="ucfg-inline-hint">{statusMsg || jobBannerText}</span>
            )}
          </div>
        </div>

        {uploadedImg && (
          <>
            <div className="auto-config-row">
              <span className="auto-config-label">自动去除纯色背景</span>
              <div className="auto-config-value">
                <div className="auto-seg-group" role="radiogroup" aria-label="自动去除纯色背景">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={autoRemoveBg}
                    className={`auto-seg-btn ${autoRemoveBg ? "is-active" : ""}`}
                    onClick={() => setAutoRemoveBg(true)}
                  >
                    开启
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!autoRemoveBg}
                    className={`auto-seg-btn ${!autoRemoveBg ? "is-active" : ""}`}
                    onClick={() => setAutoRemoveBg(false)}
                  >
                    关闭
                  </button>
                </div>
              </div>
            </div>

            {autoRemoveBg && (
              <div className="auto-config-row">
                <label className="auto-config-label" htmlFor="ucfg-pet-tolerance">
                  抠图容差（{tolerance}）
                </label>
                <div className="auto-config-value">
                  <input
                    id="ucfg-pet-tolerance"
                    type="range"
                    min={10}
                    max={75}
                    value={tolerance}
                    onChange={(e) => setTolerance(Number(e.target.value))}
                  />
                </div>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className={`pet-studio ${compact ? "pet-studio-compact" : ""}`}>
      <div className="pet-studio-head">
        <div>
          <strong>陪伴桌宠形象工坊</strong>
        </div>
        {onClose ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            完成
          </button>
        ) : null}
      </div>

      <div className="pet-studio-grid">
        <div className="pet-studio-preview">
          <div className="ucfg-pet-stage" data-preview-scene={previewSceneId}>
            {renderStageContent()}
          </div>
          <div className="pet-studio-action-pills">
            {PREVIEW_SCENES.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`pet-mini-pill ${previewSceneId === item.id ? "active" : ""}`}
                onClick={() => setPreviewSceneId(item.id)}
              >
                <span>{item.icon}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="pet-studio-controls">
          <label className="pet-studio-field">
            <span>伙伴昵称</span>
            <input
              type="text"
              value={name}
              maxLength={24}
              onChange={(e) => setName(e.target.value)}
              placeholder="Heron"
            />
          </label>

          <div className="pet-studio-upload-box">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              style={{ display: "none" }}
              onChange={handleFileChange}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => fileInputRef.current?.click()}
            >
              上传单张形象图
            </button>
            {isCustomAvatarActive && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void handleGenerateAnimations()}
                disabled={generating || animJob?.status === "running"}
              >
                {animJob?.status === "running" ? "动画生成中…" : "一键生成桌宠动画"}
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleResetDefault}
              disabled={saving}
            >
              恢复默认形象
            </button>
          </div>

          <div className="pet-studio-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={handleSave} disabled={saving}>
              {saving ? "保存中…" : cutoutUrl ? "应用自定义形象" : "保存昵称设置"}
            </button>
          </div>

          {(statusMsg || jobBannerText) ? (
            <div className="pet-studio-status">{statusMsg || jobBannerText}</div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
