import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

/**
 * Transparent desktop-pet animation player with two engines sharing one scene model.
 *
 * - `kind:"frames"` — Seedream 5.0 Pro transparent PNG frame sequences played by
 *   a timer-accurate, cross-faded rAF loop (the original 10 scenes).
 * - `kind:"video"` — Seedance 2.5 transparent VP9/alpha WebM clips played by a
 *   muted, inline, autoplaying `<video>` with a poster underlay (the 40-scene
 *   expansion).
 *
 * The manifest (`assets/pet/animations/manifest.json`, served at
 * `/assets/pet/animations/manifest.json`) is the single source of truth: scene
 * ids, labels, triggers, loop flags, durations and asset URLs all come from it,
 * so adding/removing a generated scene never requires a code change. Missing
 * scenes simply resolve to `null` and the caller keeps the static PNG.
 */

export interface PetAnimationFrame {
  /** Absolute URL already resolved by the generator (`/assets/pet/animations/...`). */
  src: string;
  /** Display duration of this frame in the manifest. */
  ms: number;
  /** Design offsets kept for metadata/tuning; they are already baked into the PNG. */
  dy?: number;
  /** Optional per-frame design scale; applied with a CSS transform, anchored at the feet. */
  scale?: number;
  hidden?: boolean;
}

/**
 * A manifest scene is either the original Seedream frame sequence
 * (`kind:"frames"` + `frames[]`) or a Seedance transparent VP9/alpha WebM clip
 * (`kind:"video"` + `webm`/`poster`). `kind` is optional so a pre-v2 manifest
 * (frames only, no `kind`) keeps working unchanged.
 */
export type PetAnimationSceneKind = "frames" | "video";

export interface PetAnimationScene {
  id: string;
  label: string;
  brief: string;
  trigger: string;
  loop: boolean;
  fallbackAction: string[];
  totalMs: number;
  poster: string;
  webp: string;
  frames: PetAnimationFrame[];
  /** Generation pipeline that produced the scene; inferred from `webm` when absent. */
  kind?: PetAnimationSceneKind;
  /** Absolute URL of the transparent VP9/alpha WebM (`kind:"video"` scenes). */
  webm?: string;
  /** Category id, mirroring `categoryOf`; used by the gallery grouping. */
  category?: string;
}

/** Category display metadata from `manifest.categories`. */
export interface PetAnimationCategory {
  cn?: string;
  color?: string;
}

export interface PetAnimationManifest {
  version: number;
  character: string;
  name: string;
  canvas: { w: number; h: number };
  reference: string;
  order: string[];
  scenes: Record<string, PetAnimationScene>;
  /** v2: category id → Chinese label + accent colour. */
  categories?: Record<string, PetAnimationCategory>;
  /** v2: scene id → category id (scenes also carry `category` themselves). */
  categoryOf?: Record<string, string>;
  /** Optional scene-count target used by the acceptance gallery progress bar. */
  target?: number;
}

export const PET_ANIMATION_MANIFEST_URL = "/assets/pet/animations/manifest.json";

/** `loading` until the first fetch settles; `error` keeps the gallery on a retry screen. */
export type PetAnimationManifestStatus = "loading" | "ready" | "error";

export interface PetAnimationManifestState {
  manifest: PetAnimationManifest | null;
  status: PetAnimationManifestStatus;
}

let manifestRequest: Promise<PetAnimationManifest | null> | null = null;

/**
 * Loads and validates the manifest once per page load. A failed fetch resolves
 * to `null` (instead of rejecting) so every caller can fall back to the static
 * sprite without an error boundary. `no-cache` revalidates after a regeneration
 * run has replaced the manifest on disk.
 */
export function loadPetAnimationManifest(): Promise<PetAnimationManifest | null> {
  manifestRequest ??= fetch(PET_ANIMATION_MANIFEST_URL, { cache: "no-cache" })
    .then(async (res) => (res.ok ? ((await res.json()) as PetAnimationManifest) : null))
    .then((manifest) => {
      if (!manifest || typeof manifest !== "object" || !manifest.scenes || typeof manifest.scenes !== "object") {
        return null;
      }
      // Self-heal partial manifests: order is optional metadata, scenes is required.
      return { ...manifest, order: Array.isArray(manifest.order) ? manifest.order : Object.keys(manifest.scenes) };
    })
    .catch(() => null);
  return manifestRequest;
}

/** React hook over the module-level manifest cache (one network request per page). */
export function usePetAnimationManifestState(): PetAnimationManifestState {
  const [state, setState] = useState<PetAnimationManifestState>({ manifest: null, status: "loading" });
  useEffect(() => {
    let cancelled = false;
    void loadPetAnimationManifest().then((manifest) => {
      if (cancelled) return;
      setState(
        manifest ? { manifest, status: "ready" } : { manifest: null, status: "error" },
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}

export function usePetAnimationManifest(): PetAnimationManifest | null {
  return usePetAnimationManifestState().manifest;
}

/** True for transparent-webm scenes; falls back to `webm` presence for untyped manifests. */
export function isVideoPetAnimationScene(scene: PetAnimationScene | null | undefined): boolean {
  if (!scene) return false;
  if (scene.kind === "video") return true;
  if (scene.kind === "frames") return false;
  return typeof scene.webm === "string" && scene.webm.length > 0;
}

/**
 * A scene that is safe to render: a valid WebM for video scenes, or at least one
 * frame plus a poster fallback for the original frame sequences.
 */
export function getPetAnimationScene(
  manifest: PetAnimationManifest | null,
  sceneId: string | null | undefined,
): PetAnimationScene | null {
  if (!manifest || !sceneId) return null;
  const scene = manifest.scenes[sceneId];
  if (!scene) return null;
  if (isVideoPetAnimationScene(scene)) {
    if (typeof scene.webm !== "string" || scene.webm.length === 0) return null;
    return scene;
  }
  if (!Array.isArray(scene.frames) || scene.frames.length === 0) return null;
  if (!scene.poster && !scene.frames[0]?.src) return null;
  return scene;
}

/**
 * Category id for a scene: the scene's own field first, then `manifest.categoryOf`.
 * Returns `null` for pre-v2 manifests so callers can fall back to a single group.
 */
export function petSceneCategoryId(
  manifest: PetAnimationManifest | null,
  scene: PetAnimationScene,
): string | null {
  if (typeof scene.category === "string" && scene.category.length > 0) return scene.category;
  const mapped = manifest?.categoryOf?.[scene.id];
  return typeof mapped === "string" && mapped.length > 0 ? mapped : null;
}

/** Display metadata for a category id, tolerating unknown/new categories. */
export function petSceneCategoryMeta(
  manifest: PetAnimationManifest | null,
  categoryId: string | null,
): { id: string; label: string; color: string } {
  const id = categoryId ?? "__other";
  const meta = categoryId ? manifest?.categories?.[categoryId] : undefined;
  return {
    id,
    label: typeof meta?.cn === "string" && meta.cn.length > 0 ? meta.cn : id === "__other" ? "其他场景" : id,
    color: typeof meta?.color === "string" && meta.color.length > 0 ? meta.color : "#38bdf8",
  };
}


/**
 * Manifest order first, then any scene present only in `scenes` (e.g. a scene
 * appended by a later generation pass), de-duplicated. Never assumes a count.
 */
export function orderedPetAnimationScenes(manifest: PetAnimationManifest | null): PetAnimationScene[] {
  if (!manifest) return [];
  const seen = new Set<string>();
  const result: PetAnimationScene[] = [];
  for (const id of [...manifest.order, ...Object.keys(manifest.scenes)]) {
    if (seen.has(id)) continue;
    seen.add(id);
    const scene = getPetAnimationScene(manifest, id);
    if (scene) result.push(scene);
  }
  return result;
}

/** Partial label shown on narrow chips: "开场 · 醒来与挥手" → "开场". */
export function shortPetSceneLabel(label: string): string {
  return label.split("·")[0]?.trim() || label;
}

// ------------------------------------------------------------------ playback

const frameLoads = new Map<string, Promise<void>>();

/** Preloads one PNG and caches the promise so scene switches never re-download. */
function preloadFrame(src: string): Promise<void> {
  const cached = frameLoads.get(src);
  if (cached) return cached;
  const load = new Promise<void>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve();
    image.onerror = () => {
      // Drop the failed entry so a later replay can retry instead of rejecting forever.
      frameLoads.delete(src);
      reject(new Error(`pet animation frame failed to load: ${src}`));
    };
    image.src = src;
  });
  frameLoads.set(src, load);
  return load;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(media.matches);
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
}

function clampFrameIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, index));
}

/**
 * Cross-fade duration when a frame becomes visible: short frames fade faster so
 * a 90-110ms frame never turns into a stuttering double image.
 */
function fadeDurationFor(frame: PetAnimationFrame | undefined): number {
  const ms = typeof frame?.ms === "number" && frame.ms > 0 ? frame.ms : 0;
  return Math.max(40, Math.min(90, Math.round(ms * 0.5)));
}

/** Per-frame design scale (`scale` in the manifest); 1 or invalid values are a no-op. */
function frameScale(frame: PetAnimationFrame | undefined): number {
  const value = frame?.scale;
  return typeof value === "number" && Number.isFinite(value) && value > 0 && Math.abs(value - 1) > 0.001
    ? value
    : 1;
}

function frameLayerStyle(scale: number, extra?: CSSProperties): CSSProperties {
  return {
    ["--pet-frame-scale" as string]: String(scale),
    ...extra,
  };
}

/** Two-layer cross-fade bookkeeping: `previous` stays visible while `current` fades in on top. */
interface VisibleFrameState {
  current: number;
  previous: number | null;
  /** Bumped on every frame advance so the incoming <img> remounts and re-runs its fade. */
  serial: number;
}

export interface PetAnimationProps {
  /** Resolved manifest scene; pass `null` to render nothing (static sprite fallback). */
  scene: PetAnimationScene | null;
  /** Overrides `scene.loop` (drag looping uses frames 2-5 forever, gallery preview loops once-scenes). */
  loop?: boolean;
  /** Inclusive 0-based frame window inside `scene.frames` (e.g. drag loop = 1..4). */
  fromFrame?: number;
  toFrame?: number;
  /** Fired once when a non-looping run has displayed its final frame. */
  onDone?: () => void;
  /** Fired when frames fail to load; the caller should restore the static sprite. */
  onUnavailable?: () => void;
}

/** Internal props of the two playback engines; the public wrapper guarantees a scene. */
interface PetAnimationPlaybackProps {
  scene: PetAnimationScene;
  loop?: boolean;
  fromFrame?: number;
  toFrame?: number;
  onDone?: () => void;
  onUnavailable?: () => void;
}

/**
 * Renders one manifest scene with whichever engine its data asks for:
 * `kind:"video"` → transparent WebM `<video>`, everything else → the original
 * timer-accurate cross-faded PNG frame sequence. Callers keep treating scenes
 * uniformly; scene priority and the static-sprite fallback live in the caller.
 */
export default function PetAnimation(props: PetAnimationProps) {
  const { scene } = props;
  if (!scene) return null;
  return isVideoPetAnimationScene(scene) ? (
    <VideoPetAnimation {...props} scene={scene} />
  ) : (
    <FramePetAnimation {...props} scene={scene} />
  );
}

/**
 * Transparent VP9/alpha WebM scenes (Seedance pipeline). The clip shares the
 * frame-stack geometry — same box, `object-fit: contain`, feet on the floor and
 * the `.pet-anim-stack` drop shadow — so frames and clips align across switches.
 *
 * - A poster underlay covers the first decode and is removed on `playing`, so
 *   the alpha clip is never double-exposed on top of its own still.
 * - `loop` follows the manifest unless the caller overrides it (gallery review
 *   loops one-shot clips too).
 * - One-shot clips call `onDone` from `ended`; `error` reports `onUnavailable`
 *   so the caller falls back to the static sprite.
 * - `prefers-reduced-motion` renders only the poster.
 * - The clip is always muted + playsInline so the browser/Electron autoplay
 *   policy allows it without a user gesture; unmount pauses the decoder.
 */
function VideoPetAnimation({ scene, loop, onDone, onUnavailable }: PetAnimationPlaybackProps) {
  const reducedMotion = usePrefersReducedMotion();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const onDoneRef = useRef(onDone);
  const onUnavailableRef = useRef(onUnavailable);
  onDoneRef.current = onDone;
  onUnavailableRef.current = onUnavailable;

  const source = typeof scene.webm === "string" ? scene.webm : "";
  const effectiveLoop = loop ?? scene.loop ?? false;

  // (Re)start playback whenever the clip changes; the gallery/pet "重播" button
  // re-mounts this component through its React key, which also lands here.
  useEffect(() => {
    setPlaying(false);
    setFailed(false);
    const video = videoRef.current;
    if (!video || !source || reducedMotion) return;
    try {
      video.currentTime = 0;
    } catch {
      // Seeking before metadata can throw; autoplay below still starts the clip.
    }
    const started = video.play();
    if (started && typeof started.catch === "function") {
      // A blocked autoplay file (rare with muted video) keeps the poster visible;
      // `onPlaying` flips the underlay off as soon as playback actually starts.
      started.catch(() => undefined);
    }
    return () => {
      video.pause();
    };
  }, [source, reducedMotion]);

  if (!source || failed) return null;

  const poster = typeof scene.poster === "string" ? scene.poster : "";
  if (reducedMotion) {
    return poster ? (
      <span className="pet-anim-stack" data-scene={scene.id} data-kind="video">
        <img className="pet-anim-layer pet-anim-poster" src={poster} alt={scene.label} draggable={false} />
      </span>
    ) : null;
  }

  return (
    <span className="pet-anim-stack" data-scene={scene.id} data-kind="video">
      {/* Poster bridges decode; removed the moment the clip is actually playing. */}
      {poster && !playing && (
        <img
          className="pet-anim-layer pet-anim-poster"
          src={poster}
          alt=""
          aria-hidden="true"
          draggable={false}
        />
      )}
      <video
        ref={videoRef}
        className="pet-anim-layer pet-anim-video"
        src={source}
        autoPlay
        muted
        playsInline
        loop={effectiveLoop}
        preload="auto"
        aria-label={scene.label}
        data-scene-video={scene.id}
        onPlaying={() => setPlaying(true)}
        onEnded={() => {
          if (!effectiveLoop) onDoneRef.current?.();
        }}
        onError={() => {
          setFailed(true);
          onUnavailableRef.current?.();
        }}
      />
    </span>
  );
}


/**
 * Renders one frame-sequence scene as a timer-accurate, cross-faded playback.
 *
 * - Frames are preloaded on scene/window change, so the first frame appears
 *   without a white flash (the poster covers the preload window).
 * - Every frame advance keeps the old frame visible and fades the new one in on
 *   top (60–90ms, shorter for short frames) instead of hard-swapping PNGs.
 * - `loop` scenes cycle forever; one-shot scenes stop on the last frame and
 *   call `onDone` exactly once.
 * - `dy` is already baked into the PNGs; a per-frame `scale` is applied with a
 *   CSS transform anchored at the feet so the body stays aligned across frames.
 * - `prefers-reduced-motion` renders only the poster.
 * - Any load failure returns `null` and reports upstream so the caller can fall
 *   back to the static `<img>`.
 * - rAF is cancelled on unmount, scene change and window change.
 *
 * Video scenes never reach this engine: `PetAnimation` routes them to
 * `VideoPetAnimation` before any frame logic runs.
 */
function FramePetAnimation({
  scene,
  loop,
  fromFrame,
  toFrame,
  onDone,
  onUnavailable,
}: PetAnimationPlaybackProps) {
  const reducedMotion = usePrefersReducedMotion();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState<VisibleFrameState>({ current: 0, previous: null, serial: 0 });
  const frameIndexRef = useRef(0);
  const serialRef = useRef(0);
  /** Clears the outgoing (bottom) frame layer once its fade has finished. */
  const fadeTimerRef = useRef<number | null>(null);
  /** The poster sits underneath only while the very first frame fades in. */
  const [posterUnderlay, setPosterUnderlay] = useState(true);
  const posterTimerRef = useRef<number | null>(null);
  const onDoneRef = useRef(onDone);
  const onUnavailableRef = useRef(onUnavailable);
  onDoneRef.current = onDone;
  onUnavailableRef.current = onUnavailable;

  const clearFadeTimer = () => {
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  };
  const clearPosterTimer = () => {
    if (posterTimerRef.current !== null) {
      window.clearTimeout(posterTimerRef.current);
      posterTimerRef.current = null;
    }
  };

  const frames = useMemo(() => {
    const all = scene?.frames ?? [];
    if (all.length === 0) return [];
    const start = clampFrameIndex(fromFrame ?? 0, all.length);
    const end = clampFrameIndex(toFrame ?? all.length - 1, all.length);
    const window = all.slice(start, Math.max(start, end) + 1);
    const shown = window.filter((frame) => frame.src && !frame.hidden && frame.ms > 0);
    if (shown.length > 0) return shown;
    const first = all[start];
    return first ? [first] : [];
  }, [scene, fromFrame, toFrame]);

  const effectiveLoop = loop ?? scene?.loop ?? false;
  const sceneKey = scene?.id ?? null;

  // A new scene (or drag window) always starts from its first frame.
  useEffect(() => {
    frameIndexRef.current = 0;
    serialRef.current = 0;
    clearFadeTimer();
    clearPosterTimer();
    setPosterUnderlay(true);
    setVisible({ current: 0, previous: null, serial: 0 });
    setFailed(false);
    setReady(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneKey, fromFrame, toFrame]);

  // Drop any pending timer on unmount so a closed window cannot call setState.
  useEffect(() => () => {
    clearFadeTimer();
    clearPosterTimer();
  }, []);

  // Preload every frame of the active window before playback starts.
  useEffect(() => {
    if (!scene || reducedMotion || frames.length === 0) return;
    let alive = true;
    const uniqueSources = [...new Set(frames.map((frame) => frame.src))];
    void Promise.all(uniqueSources.map(preloadFrame))
      .then(() => {
        if (!alive) return;
        setReady(true);
        // The poster only bridges the gap until the first frame has faded in;
        // keeping it under the sequence would double-expose every pose change.
        clearPosterTimer();
        posterTimerRef.current = window.setTimeout(() => {
          setPosterUnderlay(false);
          posterTimerRef.current = null;
        }, fadeDurationFor(frames[0]) + 60);
      })
      .catch(() => {
        if (!alive) return;
        setFailed(true);
        onUnavailableRef.current?.();
      });
    return () => {
      alive = false;
    };
  }, [scene, frames, reducedMotion]);

  // rAF playback: each frame lasts `frame.ms`; a one-shot run stops on the last frame.
  useEffect(() => {
    if (!scene || reducedMotion || failed || !ready || frames.length === 0) return;
    let raf = 0;
    let index = clampFrameIndex(frameIndexRef.current, frames.length);
    let startedAt = performance.now();
    let finished = false;

    const step = (now: number) => {
      let elapsed = now - startedAt;
      let duration = Math.max(40, frames[index]!.ms);
      while (elapsed >= duration) {
        elapsed -= duration;
        if (index === frames.length - 1) {
          if (!effectiveLoop) {
            if (!finished) {
              finished = true;
              onDoneRef.current?.();
            }
            return;
          }
          index = 0;
        } else {
          index += 1;
        }
        duration = Math.max(40, frames[index]!.ms);
      }
      if (frameIndexRef.current !== index) {
        frameIndexRef.current = index;
        serialRef.current += 1;
        const nextIndex = index;
        const serial = serialRef.current;
        // Two layers: keep the old frame underneath, fade the new one in on top.
        setVisible((previous) => ({
          current: nextIndex,
          previous: previous.current,
          serial,
        }));
        // …then remove the outgoing layer once the cross-fade is over. Leaving it
        // in the DOM would double-expose every pose difference through the PNG
        // alpha channel (a permanent "ghost limb" on screen).
        clearFadeTimer();
        fadeTimerRef.current = window.setTimeout(() => {
          setVisible((previous) => (previous.serial === serial ? { ...previous, previous: null } : previous));
          fadeTimerRef.current = null;
        }, fadeDurationFor(frames[nextIndex]) + 30);
      }
      startedAt = now - elapsed;
      raf = requestAnimationFrame(step);
    };

    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [scene, reducedMotion, failed, ready, frames, effectiveLoop]);

  if (!scene || failed) return null;

  const poster = scene.poster || frames[0]?.src || scene.frames[0]?.src;
  const currentIndex = clampFrameIndex(visible.current, frames.length);
  const currentFrame = frames[currentIndex];
  const previousFrame =
    visible.previous !== null && visible.previous !== currentIndex ? frames[clampFrameIndex(visible.previous, frames.length)] : undefined;
  const posterSrc = poster && poster !== currentFrame?.src ? poster : undefined;

  if (reducedMotion) {
    return posterSrc ? (
      <span className="pet-anim-stack" data-scene={scene.id}>
        <img className="pet-anim-layer pet-anim-poster" src={posterSrc} alt={scene.label} draggable={false} />
      </span>
    ) : null;
  }

  const outgoingSrc = previousFrame?.src ?? (!ready || posterUnderlay ? posterSrc : undefined);
  const outgoingScale = ready && previousFrame ? frameScale(previousFrame) : 1;

  return (
    <span className="pet-anim-stack" data-scene={scene.id}>
      {outgoingSrc && (
        <img
          className="pet-anim-layer pet-anim-frame pet-anim-frame-out"
          src={outgoingSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
          style={frameLayerStyle(outgoingScale)}
        />
      )}
      {ready && currentFrame && (
        <img
          key={`pet-frame-${visible.serial}`}
          className="pet-anim-layer pet-anim-frame pet-anim-frame-in"
          src={currentFrame.src}
          alt={scene.label}
          draggable={false}
          data-frame={currentIndex}
          data-frame-count={frames.length}
          style={frameLayerStyle(frameScale(currentFrame), {
            ["--pet-frame-fade" as string]: `${fadeDurationFor(currentFrame)}ms`,
          })}
        />
      )}
    </span>
  );
}
