import { useEffect, useRef, useState } from "react";
import { getPetState, resetPetAvatar, savePetAvatar } from "./api";
import type { PetAction, PetState } from "./types";

const ACTION_DEMOS: Array<{ id: PetAction; label: string; icon: string }> = [
  { id: "idle", label: "呼吸待机", icon: "✨" },
  { id: "greeting", label: "招手问候", icon: "👋" },
  { id: "working", label: "专注思考", icon: "🧊" },
  { id: "celebrate", label: "庆祝开心", icon: "🎉" },
  { id: "care", label: "温暖关怀", icon: "💛" },
  { id: "observing", label: "捕捉动态", icon: "👀" },
  { id: "sleeping", label: "抱翅小憩", icon: "💤" },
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

    // Sample average corner background color (ignoring already transparent pixels)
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

      // Soft anti-alias feathering on 1px border touching cleared pixels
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

    // Tight crop to opaque bounding box with small breathing margin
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
  onSaved,
  onClose,
}: {
  compact?: boolean;
  onSaved?: (next: PetState) => void;
  onClose?: () => void;
}) {
  const [pet, setPet] = useState<PetState | null>(null);
  const [name, setName] = useState("Heron");
  const [previewAction, setPreviewAction] = useState<PetAction>("idle");
  const [autoRemoveBg, setAutoRemoveBg] = useState(true);
  const [tolerance, setTolerance] = useState(32);
  const [uploadedImg, setUploadedImg] = useState<HTMLImageElement | null>(null);
  const [cutoutUrl, setCutoutUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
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
        setStatusMsg("已自动抠图预览，可切换下方 7 套基础动作检查动态效果");
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  };

  const activeSpriteUrl =
    cutoutUrl ||
    (pet?.avatarMode === "custom" && pet.customAvatarUrl
      ? pet.customAvatarUrl
      : pet?.defaultSprites[previewAction] || "/assets/pet/heron-idle.png");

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
      setStatusMsg("已保存并同步到桌面陪伴宠物！");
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
      setStatusMsg("已恢复默认白鹭 Heron 形象");
      onSaved?.(next);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "恢复失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`pet-studio ${compact ? "pet-studio-compact" : ""}`}>
      <div className="pet-studio-head">
        <div>
          <strong>陪伴桌宠形象工坊</strong>
          <p className="muted">
            默认采用 Heron 白鹭伙伴；上传任意单张图片（自动边缘去白底）后，自动复用全部 7 套统一基础动作与情绪特效。
          </p>
        </div>
        {onClose ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            完成
          </button>
        ) : null}
      </div>

      <div className="pet-studio-grid">
        <div className="pet-studio-preview">
          <div className={`pet-sprite-stage pet-action-${previewAction}`}>
            <span className="pet-aura" aria-hidden="true" />
            <img src={activeSpriteUrl} alt={name} className="pet-sprite-img" draggable={false} />
            <span className="pet-fx-badge" aria-hidden="true">
              {previewAction === "working"
                ? "🧊"
                : previewAction === "celebrate"
                  ? "✨"
                  : previewAction === "care"
                    ? "💛"
                    : previewAction === "sleeping"
                      ? "Zzz"
                      : previewAction === "observing"
                        ? "⚡"
                        : previewAction === "greeting"
                          ? "👋"
                          : ""}
            </span>
          </div>
          <div className="pet-studio-action-pills">
            {ACTION_DEMOS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`pet-mini-pill ${previewAction === item.id ? "active" : ""}`}
                onClick={() => setPreviewAction(item.id)}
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
              上传单张形象图（PNG / JPG / WebP）
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleResetDefault}
              disabled={saving}
            >
              恢复默认 Heron
            </button>
          </div>

          {uploadedImg ? (
            <div className="pet-studio-cutout-opts">
              <label className="pet-studio-check">
                <input
                  type="checkbox"
                  checked={autoRemoveBg}
                  onChange={(e) => setAutoRemoveBg(e.target.checked)}
                />
                <span>自动去除纯色/白色背景（边缘连通抠图）</span>
              </label>
              {autoRemoveBg ? (
                <label className="pet-studio-slider">
                  <span>抠图容差：{tolerance}</span>
                  <input
                    type="range"
                    min={10}
                    max={75}
                    value={tolerance}
                    onChange={(e) => setTolerance(Number(e.target.value))}
                  />
                </label>
              ) : null}
            </div>
          ) : null}

          <div className="pet-studio-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={handleSave} disabled={saving}>
              {saving ? "保存中…" : cutoutUrl ? "应用自定义形象" : "保存昵称设置"}
            </button>
            {window.heronDesktop?.togglePetWindow ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void window.heronDesktop?.togglePetWindow?.(true)}
              >
                在桌面呼出桌宠
              </button>
            ) : null}
          </div>

          {statusMsg ? <div className="pet-studio-status">{statusMsg}</div> : null}
        </div>
      </div>
    </div>
  );
}
