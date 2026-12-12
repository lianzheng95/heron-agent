import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import PetAnimation, {
  isVideoPetAnimationScene,
  orderedPetAnimationScenes,
  petSceneCategoryId,
  petSceneCategoryMeta,
  usePetAnimationManifestState,
  type PetAnimationManifest,
  type PetAnimationScene,
} from "./PetAnimation";

/**
 * Acceptance gallery for the 50-scene desktop-pet animation set
 * (`/?mode=pet-gallery`, same server as the pet window).
 *
 * - Scene set, labels, categories and asset URLs are entirely data-driven from
 *   `manifest.json` — a partially generated manifest still renders what exists
 *   and the progress bar shows how far the 50-scene target has come.
 * - Cards are grouped by `manifest.categories` (`agent` / `interaction` /
 *   `leisure` / `emotion`) with the Chinese category label and ready count.
 * - Each card renders one manifest scene at 2–3× the in-window size and loops it
 *   for review. Frame and video scenes share the same `PetAnimation` entry
 *   point, so the gallery is also the visual acceptance surface for the
 *   transparent VP9/alpha WebM expansion.
 * - An IntersectionObserver only mounts the player for visible cards; off-screen
 *   cards show their poster instead, so 40+ videos never decode at once.
 * - One-shot scenes keep the "重播" button (a React key bump remounts the player,
 *   which restarts either engine).
 */

/** 目标场景数（任务规格 50；manifest 若提供 `target` 则以 manifest 为准）。 */
const PET_GALLERY_TARGET_SCENES = 50;
const CARD_ANIMATION_STAGGER_MS = 45;
const CARD_ANIMATION_STAGGER_MAX = 16;
const GALLERY_INTERSECTION_MARGIN = "240px 0px";

interface GalleryGroup {
  id: string;
  label: string;
  color: string;
  scenes: PetAnimationScene[];
}

function galleryPosterSrc(scene: PetAnimationScene): string {
  return scene.poster || scene.frames.find((frame) => frame.src)?.src || "";
}

/** Groups the ready scenes by manifest category, preserving the manifest category order. */
function buildGalleryGroups(
  manifest: PetAnimationManifest | null,
  scenes: PetAnimationScene[],
): GalleryGroup[] {
  const groups = new Map<string, GalleryGroup>();
  const declaredCategoryIds = manifest?.categories ? Object.keys(manifest.categories) : [];
  for (const categoryId of declaredCategoryIds) {
    const meta = petSceneCategoryMeta(manifest, categoryId);
    groups.set(meta.id, { ...meta, scenes: [] });
  }
  for (const scene of scenes) {
    const meta = petSceneCategoryMeta(manifest, petSceneCategoryId(manifest, scene));
    let group = groups.get(meta.id);
    if (!group) {
      group = { ...meta, scenes: [] };
      groups.set(meta.id, group);
    }
    group.scenes.push(scene);
  }
  return [...groups.values()]
    .filter((group) => group.scenes.length > 0)
    .sort((left, right) => {
      const leftIndex = declaredCategoryIds.indexOf(left.id);
      const rightIndex = declaredCategoryIds.indexOf(right.id);
      if (leftIndex >= 0 && rightIndex >= 0) return leftIndex - rightIndex;
      if (leftIndex >= 0) return -1;
      if (rightIndex >= 0) return 1;
      return left.id.localeCompare(right.id);
    });
}

/** True while the referenced element is (approximately) in the viewport. */
function useInViewport<T extends HTMLElement>(): { ref: RefObject<T | null>; inView: boolean } {
  const ref = useRef<T | null>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver !== "function") {
      // Very old browsers: play everything rather than showing only posters.
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === element) setInView(entry.isIntersecting);
        }
      },
      { rootMargin: GALLERY_INTERSECTION_MARGIN, threshold: 0.01 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, inView };
}

function GalleryCard({ scene, index }: { scene: PetAnimationScene; index: number }) {
  const [replayKey, setReplayKey] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const { ref: stageRef, inView } = useInViewport<HTMLDivElement>();
  const isVideo = isVideoPetAnimationScene(scene);
  const poster = galleryPosterSrc(scene);
  const frameCount = scene.frames.filter((frame) => frame.src && !frame.hidden).length;
  const durationLabel =
    scene.totalMs > 0 ? `${(scene.totalMs / 1000).toFixed(1)}s` : frameCount > 0 ? `${frameCount} 帧` : "—";
  const metaLabel = isVideo ? `视频 · ${durationLabel}` : `${frameCount} 帧 · ${durationLabel}`;
  // Only the visible card mounts a player; off-screen / failed cards show the poster.
  const showPlayer = inView && !unavailable && (isVideo ? Boolean(scene.webm) : frameCount > 0);
  const replay = () => {
    setUnavailable(false);
    setReplayKey((key) => key + 1);
  };

  return (
    <article
      className={`pet-gallery-card${isVideo ? " is-video" : " is-frames"}`}
      data-kind={isVideo ? "video" : "frames"}
      style={{ animationDelay: `${Math.min(index, CARD_ANIMATION_STAGGER_MAX) * CARD_ANIMATION_STAGGER_MS}ms` }}
    >
      <div className="pet-gallery-stage" ref={stageRef}>
        <span className="pet-gallery-spotlight" aria-hidden="true" />
        <span className="pet-gallery-floor" aria-hidden="true" />
        {showPlayer ? (
          <PetAnimation
            key={`${scene.id}:${replayKey}`}
            scene={scene}
            loop
            onUnavailable={() => setUnavailable(true)}
          />
        ) : poster ? (
          <span className="pet-anim-stack" data-scene={scene.id} data-kind={isVideo ? "video" : undefined}>
            <img
              className="pet-anim-layer pet-anim-poster"
              src={poster}
              alt={scene.label}
              loading="lazy"
              draggable={false}
            />
          </span>
        ) : null}
        <span className={`pet-gallery-badge ${scene.loop ? "is-loop" : "is-once"}`}>
          {scene.loop ? "循环" : "单次"}
        </span>
        <span className={`pet-gallery-kind ${isVideo ? "is-video" : "is-frames"}`}>
          {isVideo ? "视频" : "逐帧"}
        </span>
        <span className="pet-gallery-frame-meta">{metaLabel}</span>
        <button
          type="button"
          className="pet-gallery-replay"
          title="重新播放这段动画"
          onClick={replay}
        >
          重播
        </button>
      </div>
      <div className="pet-gallery-card-body">
        <header className="pet-gallery-card-head">
          <h2>{scene.label}</h2>
          <span className="pet-gallery-scene-id">{scene.id}</span>
        </header>
        <p className="pet-gallery-brief">{scene.brief}</p>
        <p className="pet-gallery-trigger" title={scene.trigger}>
          <span>触发</span>
          {scene.trigger}
        </p>
      </div>
    </article>
  );
}

export default function PetGallery() {
  const { manifest, status } = usePetAnimationManifestState();
  const scenes = useMemo(() => orderedPetAnimationScenes(manifest), [manifest]);
  const groups = useMemo(() => buildGalleryGroups(manifest, scenes), [manifest, scenes]);
  const stats = useMemo(() => {
    let videoScenes = 0;
    let frameScenes = 0;
    let frames = 0;
    for (const scene of scenes) {
      if (isVideoPetAnimationScene(scene)) {
        videoScenes += 1;
      } else {
        frameScenes += 1;
        frames += scene.frames.filter((frame) => frame.src && !frame.hidden).length;
      }
    }
    return { videoScenes, frameScenes, frames };
  }, [scenes]);

  useEffect(() => {
    document.title = "Heron · 桌宠动画验收画廊（逐帧 + 透明视频）";
  }, []);

  const reference = manifest?.reference || "/assets/pet/animations/reference/master-ref.png";
  const canvas = manifest?.canvas ?? { w: 448, h: 512 };
  const target =
    typeof manifest?.target === "number" && manifest.target > 0 ? manifest.target : PET_GALLERY_TARGET_SCENES;
  const readyCount = scenes.length;
  const progressPercent = Math.min(100, Math.max(0, Math.round((readyCount / target) * 100)));

  return (
    <div className="pet-gallery-page">
      <header className="pet-gallery-header">
        <div className="pet-gallery-heading">
          <span className="pet-gallery-kicker">HERON · DESKTOP PET ANIMATION REVIEW</span>
          <h1>桌宠动画验收画廊</h1>
          <p className="pet-gallery-subtitle">
            Seedream 5.0 Pro 逐帧 + Seedance 透明视频 · 人物 ID 一致 · 透明背景
            {status === "ready" ? ` · 已就绪 ${readyCount} 套` : " · 清单加载中"}
          </p>
          <p className="pet-gallery-note">
            画廊内统一循环播放便于验收；卡片角标标注的是应用内真实播放方式（循环 / 单次），
            「视频」角标为透明 VP9 alpha WebM。离屏卡片自动暂停并显示 poster，避免多段视频同时解码。
          </p>
          <div
            className="pet-gallery-progress"
            role="status"
            aria-label={`已就绪 ${readyCount} / 目标 ${target}`}
          >
            <div className="pet-gallery-progress-head">
              <strong>
                已就绪 {readyCount} / 目标 {target}
              </strong>
              <span>
                {progressPercent}% · 视频 {stats.videoScenes} · 逐帧 {stats.frameScenes}
              </span>
            </div>
            <div className="pet-gallery-progress-track" aria-hidden="true">
              <span className="pet-gallery-progress-fill" style={{ width: `${progressPercent}%` }} />
            </div>
          </div>
        </div>
        <figure className="pet-gallery-reference">
          <img src={reference} alt="Heron 角色设定参考图" />
          <figcaption>角色参考图 · master-ref.png</figcaption>
        </figure>
      </header>

      <div className="pet-gallery-toolbar">
        <span>
          画布 {canvas.w}×{canvas.h} · 场景 {readyCount}（逐帧 {stats.frameScenes} / 视频{" "}
          {stats.videoScenes}）· 逐帧 {stats.frames} 帧 · 清单 v{manifest?.version ?? "-"} · 角色{" "}
          {manifest?.name ?? "Heron"}
        </span>
        <span className="pet-gallery-toolbar-actions">
          <span className="pet-gallery-pill">/assets/pet/animations/manifest.json</span>
          <button type="button" onClick={() => window.location.reload()}>
            刷新清单
          </button>
        </span>
      </div>

      {status === "loading" && (
        <div className="pet-gallery-status">
          <span className="pet-gallery-spinner" aria-hidden="true" />
          正在加载动画清单…
        </div>
      )}

      {status === "error" && (
        <div className="pet-gallery-status is-error">
          <strong>未能加载动画清单</strong>
          <p>
            请确认服务端已启动，且 <code>assets/pet/animations/manifest.json</code> 可通过{" "}
            <code>/assets/pet/animations/manifest.json</code> 访问。
          </p>
          <button type="button" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </div>
      )}

      {status === "ready" && (
        <main className="pet-gallery-groups">
          {groups.map((group) => (
            <section className="pet-gallery-group" key={group.id} aria-label={group.label}>
              <header className="pet-gallery-group-head">
                <span
                  className="pet-gallery-group-dot"
                  style={{ background: group.color }}
                  aria-hidden="true"
                />
                <h2 className="pet-gallery-group-title">{group.label}</h2>
                <span className="pet-gallery-group-count">已就绪 {group.scenes.length}</span>
                <span
                  className="pet-gallery-group-rule"
                  aria-hidden="true"
                  style={{ background: `linear-gradient(90deg, ${group.color}66, transparent)` }}
                />
              </header>
              <div className="pet-gallery-grid">
                {group.scenes.map((scene, index) => (
                  <GalleryCard key={scene.id} scene={scene} index={index} />
                ))}
              </div>
            </section>
          ))}
          {readyCount === 0 && (
            <div className="pet-gallery-status">
              <strong>清单中还没有已就绪的场景</strong>
              <p>生成管线完成第一批场景后，刷新本页即可看到。</p>
            </div>
          )}
        </main>
      )}

      <footer className="pet-gallery-footer">
        <span>
          资产：逐帧 PNG（448×512 透明画布）+ 透明 VP9 alpha WebM + poster；帧/视频动画层与静态立绘互为回退。
        </span>
        <span>入口：/?mode=pet-gallery · 桌宠：/?mode=pet</span>
      </footer>
    </div>
  );
}
