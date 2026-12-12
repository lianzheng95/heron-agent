/**
 * 演示录制（Batch 5 / v0.20.0，Batch 8 增加摄像头画中画，Batch 14 增加剪辑）——React 装配层。
 *
 * `useScreenRecorder()` 封装 `navigator.mediaDevices.getDisplayMedia()` + `MediaRecorder`：
 * 开始 / 暂停 / 继续 / 停止、计时与提示条、停止后进入剪辑态并下载 `.webm`（文件名带演示标题）。
 * 所有可单测的状态机 / 格式化 / 文件名 / 错误文案 / 画中画布局 / 剪辑区间都在
 * `recording.ts` 纯函数模块里。
 *
 * Batch 8：可选的摄像头画中画。开启后录制链路变为：
 *   `getDisplayMedia` 屏幕流 + `getUserMedia` 摄像头流 → 隐藏 `<video>` 解码 →
 *   `<canvas>` 每帧绘制全屏画面 + 圆形摄像头小窗（`composeFrame` 计算四角/三档大小）→
 *   `canvas.captureStream(30)` + 麦克风（不可用时退回屏幕音频）→ `MediaRecorder`。
 * 不开启摄像头时完全走 Batch 5 的旧链路（直接录屏幕流），行为不变。
 *
 * Batch 14：录制停止后不再直接下载，而是进入「剪辑」态（`slides-record-trim`）：
 * 原录制 Blob 保留在内存 + `URL.createObjectURL` 给 `<video>` 预览，起止滑杆（0.1s 步进、
 * 最少 0.5s）选出片段；确认后用 canvas 逐帧回放 + `canvas.captureStream(30)` +
 * `MediaRecorder` 重新编码为裁剪后的 WebM 并下载（纯前端，不依赖服务端）；取消 / 无能力
 * 时回退下载原始录制文件。剪辑只保留原视频已录制的像素，不做转场 / 滤镜 / 字幕。
 *
 * 录制**完全在前端完成**：不写服务端数据、不新增 HTTP 端点或 Agent 工具；
 * 录下来的视频只走浏览器下载（Electron 桌面端会复用同一个下载链路）。
 *
 * 已知限制：
 * - 需要 Chromium 内核（Chrome / Edge / Heron 桌面端）与安全上下文（https / localhost）；
 * - macOS 需系统「屏幕录制 / 摄像头」权限、Windows 需「隐私 → 屏幕录制 / 摄像头」权限，
 *   权限被拒时给中文提示；摄像头不可用会退回只录屏幕继续录制；
 * - MediaRecorder 输出 WebM（VP9/VP8），Safari 不支持 WebM 录制；剪辑重编码同样输出 WebM；
 * - canvas 合成的画中画是**像素级**的：小窗为圆形、固定右下/左下/右上/左上四角与三档大小，
 *   不做美颜 / 背景虚化 / 多摄像头切换；剪辑是**实时**逐帧回放（片段多长就等多久）；
 * - 剪辑后的音轨尽力保留（AudioContext 捕获 HTMLMediaElement 音轨），浏览器不支持时只保留画面。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CAMERA_FALLBACK_MESSAGE,
  DEFAULT_CAMERA_SETTINGS,
  MICROPHONE_FALLBACK_MESSAGE,
  MIN_TRIM_DURATION_MS,
  PIP_CORNERS,
  PIP_CORNER_LABELS,
  PIP_SIZES,
  PIP_SIZE_LABELS,
  RECORDING_HINTS,
  RECORDING_TICK_MS,
  TRIM_HINTS,
  TRIM_STEP_MS,
  beginRecording,
  beginTrimming,
  cameraConstraints,
  cameraErrorMessage,
  canStartRecording,
  cancelTrim,
  completeRecording,
  composeFrame,
  failRecording,
  formatTrimTime,
  initialRecordingState,
  isRecordingActive,
  isTrimming,
  markRecordingUnsupported,
  moveTrimEnd,
  moveTrimStart,
  normalizeCameraSettings,
  pauseRecording,
  pickRecordingMimeType,
  recordingErrorMessage,
  recordingFileName,
  recordingMime,
  recordingSupport,
  recordingSummary,
  requestRecording,
  resetTrimRange,
  resumeRecording,
  stopRecording,
  syncTrimDuration as syncTrimDurationState,
  tickRecording,
  trimErrorMessage,
  trimPlaybackFinished,
  trimPlaybackProgress,
  trimSelectionMs,
  trimSupport,
  trimmedRecordingFileName,
  type PipCorner,
  type PipSize,
  type RecordingCameraSettings,
  type RecordingState,
  type RecordingTrimState,
} from "./recording";

export interface ScreenRecorder {
  state: RecordingState;
  /** 提示条 / 入口按钮下方的中文提示（权限被拒、保存成功等）。 */
  notice: string;
  /** 状态 + 计时文案（如「录制中 00:12」）。 */
  summary: string;
  /** 本次录制将使用的文件名（剪辑确认前为原始文件名）。 */
  fileName: string;
  /** 是否处于录制会话中（录制 / 暂停 / 保存）。 */
  active: boolean;
  /** Batch 14：是否处于剪辑态（停止录制后、确认或取消前）。 */
  trimming: boolean;
  canStart: boolean;
  /** Batch 8：摄像头画中画配置（默认关闭，不请求摄像头）。 */
  camera: RecordingCameraSettings;
  /** 本次录制是否真的合成了摄像头画面（权限被拒 / 设备不可用时为 false）。 */
  cameraLive: boolean;
  /** Batch 14：剪辑态的原视频预览 URL（其它状态为空串）。 */
  trimUrl: string;
  /** Batch 14：剪辑态当前选区（其它状态为 null）。 */
  trim: RecordingTrimState | null;
  /** Batch 14：正在逐帧回放重新编码（按钮禁用、显示「正在导出…」）。 */
  trimBusy: boolean;
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  setCameraEnabled: (enabled: boolean) => void;
  setCameraCorner: (corner: PipCorner) => void;
  setCameraSize: (size: PipSize) => void;
  /** Batch 14：视频元数据加载后同步原视频真实时长。 */
  syncTrimDuration: (durationMs: number) => void;
  /** Batch 14：拖动起止滑杆（0.1s 步进、最少保留 0.5s）。 */
  setTrimStart: (startMs: number) => void;
  setTrimEnd: (endMs: number) => void;
  /** Batch 14：重置为完整视频。 */
  resetTrim: () => void;
  /** Batch 14：确认剪辑 → canvas 重新编码 + 下载裁剪后的 WebM。 */
  confirmTrim: () => Promise<void>;
  /** Batch 14：取消剪辑 → 下载原始录制并清理。 */
  cancelTrim: () => void;
  dismissNotice: () => void;
}

/** 判断是否运行在 Electron 桌面端（`window.heronDesktop` 由 preload 注入）。 */
export function isDesktopRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const desktop = (window as unknown as { heronDesktop?: { isDesktop?: boolean } }).heronDesktop;
  return Boolean(desktop?.isDesktop);
}

/** 触发浏览器下载（Blob → object URL → <a download>），Electron 复用同一链路。 */
function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 5_000);
  }
}

/** 批量停止媒体流的所有轨道（幂等；null/undefined 安全跳过）。 */
function stopStreams(streams: Array<MediaStream | null | undefined>): void {
  for (const stream of streams) stream?.getTracks().forEach((track) => track.stop());
}

/** 尝试播放隐藏 video（自动播放被拦截时静默忽略，下一帧继续尝试）。 */
function playVideo(video: HTMLVideoElement): Promise<void> {
  try {
    const play = video.play();
    if (play && typeof play.then === "function") return play.catch(() => undefined);
  } catch {
    // 某些环境 play() 会同步抛异常；画面会在后续帧就绪后绘制。
  }
  return Promise.resolve();
}

/** 把视频帧按 object-fit: cover 画到目标矩形（画中画小窗用）。 */
function drawCover(
  context: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const videoWidth = video.videoWidth || width;
  const videoHeight = video.videoHeight || height;
  if (!videoWidth || !videoHeight) return;
  const scale = Math.max(width / videoWidth, height / videoHeight);
  const sourceWidth = width / scale;
  const sourceHeight = height / scale;
  const sourceX = (videoWidth - sourceWidth) / 2;
  const sourceY = (videoHeight - sourceHeight) / 2;
  context.drawImage(video, sourceX, sourceY, sourceWidth, sourceHeight, x, y, width, height);
}

// ---------------------------------------------------- 剪辑重编码（Batch 14）

/** 当前浏览器是否具备「canvas 逐帧回放 + captureStream + MediaRecorder」的剪辑能力。 */
function detectTrimSupport(): { supported: boolean; message: string } {
  if (typeof document === "undefined" || typeof MediaRecorder === "undefined") {
    return { supported: false, message: TRIM_HINTS.unsupported };
  }
  let hasCanvas = false;
  try {
    hasCanvas = Boolean(document.createElement("canvas").getContext("2d"));
  } catch {
    hasCanvas = false;
  }
  return trimSupport({
    hasMediaRecorder: typeof MediaRecorder !== "undefined",
    hasCanvas,
    hasCaptureStream:
      typeof HTMLCanvasElement !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function",
  });
}

/** 等待 `<video>` 元数据就绪（10s 超时；错误拒绝）。 */
function waitForVideoMetadata(video: HTMLVideoElement, sourceUrl: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (video.readyState >= 1) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("读取录制视频超时"));
    }, 10_000);
    const cleanup = (): void => {
      clearTimeout(timer);
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
    };
    const onLoaded = (): void => {
      cleanup();
      resolve();
    };
    const onError = (): void => {
      cleanup();
      reject(new Error("无法读取录制视频"));
    };
    video.addEventListener("loadedmetadata", onLoaded);
    video.addEventListener("error", onError);
    video.src = sourceUrl;
  });
}

/** 把视频 seek 到指定秒数并等待 `seeked`（超时兜底，避免剪辑卡死）。 */
function seekVideo(video: HTMLVideoElement, seconds: number): Promise<void> {
  const target = Math.max(0, seconds);
  if (Math.abs(video.currentTime - target) < 0.01) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, 3_000);
    const cleanup = (): void => {
      clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
    };
    const onSeeked = (): void => {
      cleanup();
      resolve();
    };
    const onError = (): void => {
      cleanup();
      reject(new Error("视频跳转失败"));
    };
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("error", onError);
    video.currentTime = target;
  });
}

/**
 * Batch 14：把原录制视频的选区**逐帧回放**并重新编码为裁剪后的 WebM。
 *
 * 实现：隐藏 `<video>` 从 `startMs` 开始播放 → `requestAnimationFrame` 每帧把画面
 * `drawImage` 到 canvas → `canvas.captureStream(30)` + 可选 AudioContext 音轨 →
 * `MediaRecorder` 录到 `endMs` 自动停止。整个过程纯前端、实时（片段多长等多久），
 * 不依赖服务端。音频不可用 / 浏览器不支持捕获时只导出画面。
 */
async function encodeTrimmedRecording(options: {
  sourceUrl: string;
  startMs: number;
  endMs: number;
  mimeType?: string;
}): Promise<Blob> {
  const startMs = Math.max(0, options.startMs);
  const endMs = Math.max(startMs + MIN_TRIM_DURATION_MS, options.endMs);
  const video = document.createElement("video");
  // 不静音才能让 AudioContext 捕获到音轨；播放时只接到 MediaStreamDestination，
  // 不接扬声器，因此用户不会听到二次外放。
  video.muted = false;
  video.playsInline = true;
  video.preload = "auto";
  await waitForVideoMetadata(video, options.sourceUrl);
  // 某些 WebM 的 duration 可能是 Infinity，此时按 metadata 后的实际 seek 目标播放。
  const width = Math.max(2, video.videoWidth || 1280);
  const height = Math.max(2, video.videoHeight || 720);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("浏览器不支持 Canvas 2D，无法重新编码视频");
  await seekVideo(video, startMs / 1_000);
  const canvasStream = canvas.captureStream(30);
  const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
  let audioContext: AudioContext | null = null;
  try {
    audioContext = new AudioContext();
    if (audioContext.state === "suspended") await audioContext.resume().catch(() => undefined);
    const source = audioContext.createMediaElementSource(video);
    const destination = audioContext.createMediaStreamDestination();
    source.connect(destination);
    // 不连到 destination（扬声器），避免剪辑时二次外放声音。
    tracks.push(...destination.stream.getAudioTracks());
  } catch {
    // 音频捕获不可用：只导出画面（不影响视频裁剪）。
    audioContext = null;
  }
  const stream = new MediaStream(tracks);
  const hasAudio = tracks.some((track) => track.kind === "audio");
  const isSupported = (mime: string): boolean => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mime);
  const mimeType = options.mimeType ?? recordingMime(isSupported, { hasAudio });
  const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  const chunks: Blob[] = [];
  const done = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = (event: BlobEvent): void => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = (): void => {
      try {
        resolve(new Blob(chunks, { type: recorder.mimeType || "video/webm" }));
      } catch (error) {
        reject(error);
      }
    };
    recorder.onerror = (): void => reject(new Error("MediaRecorder 编码失败"));
  });
  let raf = 0;
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(raf);
    video.pause();
    if (recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // 流已结束等情况下 onstop 仍会兜底 resolve。
      }
    }
  };
  const draw = (): void => {
    if (finished) return;
    if (video.readyState >= 2) context.drawImage(video, 0, 0, width, height);
    else {
      context.fillStyle = "#000000";
      context.fillRect(0, 0, width, height);
    }
    if (video.ended || video.currentTime * 1_000 >= endMs - 16) {
      finish();
      return;
    }
    raf = requestAnimationFrame(draw);
  };
  try {
    try {
      await video.play();
    } catch {
      // 自动播放策略拦截或有声播放被拒绝时退化为静音回放（画面裁剪不受影响）。
      video.muted = true;
      await video.play();
    }
    recorder.start(250);
    raf = requestAnimationFrame(draw);
    // 兜底：片段时长 + 15s 仍未结束（seek / 解码异常）时强制收尾，避免卡在「正在导出」。
    setTimeout(finish, Math.max(2_000, endMs - startMs + 15_000));
    const blob = await done;
    return blob;
  } finally {
    cancelAnimationFrame(raf);
    canvasStream.getTracks().forEach((track) => track.stop());
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (audioContext) await audioContext.close().catch(() => undefined);
  }
}

interface PipComposition {
  stream: MediaStream;
  stop: () => void;
}/**
 * Batch 8：屏幕帧 + 摄像头小窗的 canvas 合成。
 *
 * 用两个隐藏 `<video>` 分别解码屏幕与摄像头流，`requestAnimationFrame` 每帧把屏幕画面
 * 铺满 canvas、再把摄像头按 `composeFrame` 计算的圆形小窗绘制到角落；最后
 * `canvas.captureStream(30)` 产出视频轨，并拼上麦克风（没有麦克风时退回屏幕音频）音频轨。
 * 返回可直接交给 MediaRecorder 的 MediaStream 与停止函数。
 */
function startPipComposition(options: {
  displayStream: MediaStream;
  cameraStream: MediaStream;
  microphoneStream: MediaStream | null;
  corner: PipCorner;
  size: PipSize;
}): PipComposition {
  const displayTrack = options.displayStream.getVideoTracks()[0];
  if (!displayTrack) throw new Error("共享画面没有视频轨道");
  const cameraTrack = options.cameraStream.getVideoTracks()[0];
  if (!cameraTrack) throw new Error("摄像头没有视频轨道");
  const displayVideo = document.createElement("video");
  displayVideo.muted = true;
  displayVideo.playsInline = true;
  displayVideo.srcObject = new MediaStream([displayTrack]);
  const cameraVideo = document.createElement("video");
  cameraVideo.muted = true;
  cameraVideo.playsInline = true;
  cameraVideo.srcObject = new MediaStream([cameraTrack]);
  const displaySettings = typeof displayTrack.getSettings === "function" ? displayTrack.getSettings() : {};
  // 小窗/全屏目标由纯函数计算（与单测共用同一份几何）。
  const frame = composeFrame(displaySettings.width ?? 1280, displaySettings.height ?? 720, options.corner, options.size);
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("浏览器不支持 Canvas 2D，无法合成摄像头画中画");
  let stopped = false;
  let raf = 0;
  const draw = (): void => {
    if (stopped) return;
    if (displayVideo.readyState >= 2) {
      context.drawImage(displayVideo, 0, 0, frame.width, frame.height);
    } else {
      context.fillStyle = "#000000";
      context.fillRect(0, 0, frame.width, frame.height);
    }
    const camera = frame.camera;
    if (cameraVideo.readyState >= 2) {
      context.save();
      context.beginPath();
      // 圆形小窗：经典画中画样式（需求允许圆形或圆角矩形，这里固定圆形）。
      context.arc(camera.x + camera.w / 2, camera.y + camera.h / 2, frame.cameraRadius, 0, Math.PI * 2);
      context.closePath();
      context.clip();
      drawCover(context, cameraVideo, camera.x, camera.y, camera.w, camera.h);
      context.restore();
      // 白色描边让摄像头小窗与幻灯片背景区分开。
      context.beginPath();
      context.arc(camera.x + camera.w / 2, camera.y + camera.h / 2, frame.cameraRadius, 0, Math.PI * 2);
      context.lineWidth = frame.borderWidth;
      context.strokeStyle = "rgba(255, 255, 255, 0.9)";
      context.stroke();
    }
    raf = window.requestAnimationFrame(draw);
  };
  void Promise.all([playVideo(displayVideo), playVideo(cameraVideo)]);
  draw();
  // canvas 视频轨（30fps）+ 音频轨：优先麦克风，没有麦克风时保留屏幕音频。
  const canvasStream = canvas.captureStream(30);
  const audioTracks = options.microphoneStream?.getAudioTracks().length
    ? options.microphoneStream.getAudioTracks()
    : options.displayStream.getAudioTracks();
  const stream = new MediaStream([...canvasStream.getVideoTracks(), ...audioTracks]);
  return {
    stream,
    stop: () => {
      stopped = true;
      if (raf) window.cancelAnimationFrame(raf);
      canvasStream.getTracks().forEach((track) => track.stop());
      displayVideo.srcObject = null;
      cameraVideo.srcObject = null;
    },
  };
}

/**
 * 录屏 Hook：返回状态机、计时文案与操作函数。
 * `title` 用于生成下载文件名（每次停止时取最新标题）。
 */
export function useScreenRecorder(title: string): ScreenRecorder {
  const [state, setState] = useState<RecordingState>(() => initialRecordingState());
  const [notice, setNotice] = useState("");
  /** Batch 8：摄像头画中画配置（录制中禁用修改）。 */
  const [camera, setCamera] = useState<RecordingCameraSettings>(DEFAULT_CAMERA_SETTINGS);
  /** 本次录制是否真的合成了摄像头画面。 */
  const [cameraLive, setCameraLive] = useState(false);
  const stateRef = useRef<RecordingState>(state);
  stateRef.current = state;
  const cameraRef = useRef<RecordingCameraSettings>(camera);
  cameraRef.current = camera;
  const titleRef = useRef(title);
  titleRef.current = title;
  const mountedRef = useRef(true);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  /** 屏幕 / 摄像头 / 麦克风原始流（合成时也要在停止时关掉，防止采集指示灯常亮）。 */
  const extraStreamsRef = useRef<MediaStream[]>([]);
  const pipCleanupRef = useRef<(() => void) | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const discardRef = useRef(false);
  const downloadNameRef = useRef("");
  /** Batch 14：原录制 Blob（剪辑确认/取消前一直保留在内存，不重复编码）。 */
  const sourceBlobRef = useRef<Blob | null>(null);
  /** Batch 14：原录制的预览 object URL（剪辑结束 / 卸载时 revoke）。 */
  const sourceUrlRef = useRef("");
  const [trimUrl, setTrimUrl] = useState("");
  const [trimBusy, setTrimBusy] = useState(false);

  const cleanupStream = useCallback((): void => {
    const stream = streamRef.current;
    streamRef.current = null;
    recorderRef.current = null;
    if (stream) stream.getTracks().forEach((track) => track.stop());
    const extras = extraStreamsRef.current;
    extraStreamsRef.current = [];
    for (const extra of extras) extra.getTracks().forEach((track) => track.stop());
    const pipCleanup = pipCleanupRef.current;
    pipCleanupRef.current = null;
    if (pipCleanup) pipCleanup();
  }, []);

  /** Batch 14：释放原录制的 Blob / 预览 URL（幂等）。 */
  const releaseTrimSource = useCallback((): void => {
    sourceBlobRef.current = null;
    const url = sourceUrlRef.current;
    sourceUrlRef.current = "";
    if (url) URL.revokeObjectURL(url);
    setTrimUrl("");
  }, []);

  const finalizeRecording = useCallback((): void => {
    const recorder = recorderRef.current;
    const mimeType = recorder?.mimeType && recorder.mimeType.includes("webm") ? recorder.mimeType : "video/webm";
    const chunks = chunksRef.current;
    chunksRef.current = [];
    const blob = new Blob(chunks, { type: mimeType });
    if (blob.size === 0) {
      setState((previous) => completeRecording(previous));
      setNotice("录制内容为空（可能刚开始就停止了），未生成视频文件");
      return;
    }
    // Batch 14：停止后进入剪辑态——原文件留在内存，用户确认裁剪后才重新编码下载。
    sourceBlobRef.current = blob;
    if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    const url = URL.createObjectURL(blob);
    sourceUrlRef.current = url;
    setTrimUrl(url);
    setTrimBusy(false);
    setNotice("");
    setState((previous) => beginTrimming(previous));
  }, []);

  const stop = useCallback((): void => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") return;
    setState((previous) => stopRecording(previous, Date.now()));
    try {
      recorder.stop();
    } catch {
      // 某些实现会在流已结束时抛异常；onstop 仍会兜底保存。
    }
  }, []);

  const pause = useCallback((): void => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "recording") return;
    try {
      recorder.pause();
    } catch {
      return;
    }
    setState((previous) => pauseRecording(previous, Date.now()));
  }, []);

  const resume = useCallback((): void => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "paused") return;
    try {
      recorder.resume();
    } catch {
      return;
    }
    setState((previous) => resumeRecording(previous, Date.now()));
  }, []);

  // ------------------------------------------------- 剪辑（Batch 14）
  const syncTrimDuration = useCallback((durationMs: number): void => {
    setState((previous) => syncTrimDurationState(previous, durationMs));
  }, []);
  const setTrimStart = useCallback((startMs: number): void => {
    setState((previous) => moveTrimStart(previous, startMs));
  }, []);
  const setTrimEnd = useCallback((endMs: number): void => {
    setState((previous) => moveTrimEnd(previous, endMs));
  }, []);
  const resetTrim = useCallback((): void => {
    setState((previous) => resetTrimRange(previous));
  }, []);

  /** 在没有剪辑能力 / 选区兜底时下载原始录制（不丢用户数据）。 */
  const downloadOriginal = useCallback((noticeText: string): void => {
    const blob = sourceBlobRef.current;
    const fileName = downloadNameRef.current || recordingFileName(titleRef.current);
    if (blob && blob.size > 0) downloadBlob(blob, fileName);
    setNotice(noticeText);
    setTrimBusy(false);
    releaseTrimSource();
    setState((previous) => cancelTrim(previous));
  }, [releaseTrimSource]);

  /** 确认剪辑：canvas 逐帧回放 + captureStream + MediaRecorder 重新编码后下载。 */
  const confirmTrim = useCallback(async (): Promise<void> => {
    const current = stateRef.current;
    const blob = sourceBlobRef.current;
    const sourceUrl = sourceUrlRef.current;
    if (!blob || !sourceUrl || current.status !== "trim" || !current.trim) return;
    if (trimBusy) return;
    const range = current.trim;
    const support = detectTrimSupport();
    const baseFileName = downloadNameRef.current || recordingFileName(titleRef.current);
    if (!support.supported) {
      downloadOriginal(`${support.message}（原始录制「${baseFileName}」已开始下载）`);
      return;
    }
    if (trimSelectionMs(range) < MIN_TRIM_DURATION_MS) {
      setNotice(`选区太短：${TRIM_HINTS.min}`);
      return;
    }
    setTrimBusy(true);
    setNotice(TRIM_HINTS.extracting);
    try {
      const trimmed = await encodeTrimmedRecording({ sourceUrl, startMs: range.startMs, endMs: range.endMs });
      if (!mountedRef.current) return;
      const fileName = trimmedRecordingFileName(baseFileName);
      if (trimmed.size > 0) downloadBlob(trimmed, fileName);
      setTrimBusy(false);
      setNotice(trimmed.size > 0 ? `${TRIM_HINTS.done}：${fileName}` : "剪辑结果为空，已保留原始录制文件（未下载）");
      releaseTrimSource();
      setState((previous) => completeRecording(previous));
    } catch (error) {
      if (!mountedRef.current) return;
      downloadOriginal(trimErrorMessage(error));
    }
  }, [downloadOriginal, releaseTrimSource, trimBusy]);

  /** 取消剪辑：下载原始录制并退出剪辑态（保留用户已经录到的内容）。 */
  const cancelTrimAction = useCallback((): void => {
    downloadOriginal(`已取消剪辑：原始录制文件已开始下载。${RECORDING_HINTS.download}`);
  }, [downloadOriginal]);

  const start = useCallback(async (): Promise<void> => {
    // Batch 14：剪辑中 / 录制会话中再次点击「录制」不会覆盖内存中的原视频。
    if (!canStartRecording(stateRef.current)) return;
    const support = recordingSupport({
      secureContext: typeof window === "undefined" ? true : window.isSecureContext !== false,
      hasMediaDevices: typeof navigator !== "undefined" && Boolean(navigator.mediaDevices),
      hasGetDisplayMedia: typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function",
      hasMediaRecorder: typeof MediaRecorder !== "undefined",
      isElectron: isDesktopRuntime(),
    });
    if (!support.supported) {
      setState((previous) => markRecordingUnsupported(previous, support.message));
      setNotice(support.message);
      return;
    }
    const cameraSettings = cameraRef.current;
    setNotice(cameraSettings.enabled ? "正在请求屏幕与摄像头权限…" : RECORDING_HINTS.permission);
    setState((previous) => requestRecording(previous, Date.now()));
    const notices: string[] = [];
    let displayStream: MediaStream | null = null;
    let cameraStream: MediaStream | null = null;
    let microphoneStream: MediaStream | null = null;
    /** 是否成功合成了摄像头画中画（决定编码选择与提示条状态）。 */
    let cameraComposed = false;
    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
      if (!mountedRef.current) {
        stopStreams([displayStream]);
        return;
      }
      const screenStream = displayStream;
      let recordStream = screenStream;
      if (cameraSettings.enabled) {
        // 摄像头失败不阻断录制：给出中文提示后退回只录屏幕（旧行为）。
        try {
          cameraStream = await navigator.mediaDevices.getUserMedia(cameraConstraints());
        } catch (cameraError) {
          cameraStream = null;
          notices.push(`${cameraErrorMessage(cameraError)}${CAMERA_FALLBACK_MESSAGE}`);
        }
        if (cameraStream) {
          try {
            microphoneStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } catch {
            microphoneStream = null;
            notices.push(MICROPHONE_FALLBACK_MESSAGE);
          }
          try {
            const composition = startPipComposition({
              displayStream: screenStream,
              cameraStream,
              microphoneStream,
              corner: cameraSettings.corner,
              size: cameraSettings.size,
            });
            recordStream = composition.stream;
            pipCleanupRef.current = composition.stop;
            extraStreamsRef.current = [screenStream, cameraStream, microphoneStream].filter(
              (stream): stream is MediaStream => Boolean(stream),
            );
            cameraComposed = true;
            setCameraLive(true);
          } catch (composeError) {
            // 合成失败：摄像头与麦克风都不再使用（回退到屏幕流自带音频），必须立即释放。
            stopStreams([cameraStream, microphoneStream]);
            cameraStream = null;
            microphoneStream = null;
            notices.push(
              `${composeError instanceof Error ? composeError.message : "无法合成摄像头画中画"}（${CAMERA_FALLBACK_MESSAGE}）`,
            );
          }
        }
      }
      const hasAudio = recordStream.getAudioTracks().length > 0;
      // 旧链路（不请求摄像头）保持 Batch 5 行为；画中画链路按有无音频选择编码。
      const isSupported = (mime: string): boolean => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mime);
      const mimeType = cameraComposed ? recordingMime(isSupported, { hasAudio }) : pickRecordingMimeType(isSupported);
      const recorder = mimeType ? new MediaRecorder(recordStream, { mimeType }) : new MediaRecorder(recordStream);
      chunksRef.current = [];
      discardRef.current = false;
      // 手写文件名时保留旧链路：录屏文件仍按演示标题 + 时间戳命名。
      downloadNameRef.current = recordingFileName(titleRef.current);
      recorder.ondataavailable = (event: BlobEvent): void => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = (): void => {
        const discarded = discardRef.current;
        cleanupStream();
        setCameraLive(false);
        if (discarded || !mountedRef.current) {
          setState(() => initialRecordingState());
          return;
        }
        finalizeRecording();
      };
      screenStream.getVideoTracks()[0]?.addEventListener("ended", () => {
        // 用户在浏览器/桌面端工具栏点了「停止共享」：等价于点击「停止」。
        stop();
      });
      recorderRef.current = recorder;
      streamRef.current = recordStream;
      recorder.start(1_000);
      setState((previous) => beginRecording(previous, Date.now()));
      setNotice(notices.join(" "));
    } catch (error) {
      stopStreams([displayStream, cameraStream, microphoneStream]);
      setCameraLive(false);
      cleanupStream();
      const message = recordingErrorMessage(error);
      setState((previous) => failRecording(previous, message));
      setNotice(message);
    }
  }, [cleanupStream, finalizeRecording, stop]);

  // 录制中每 500ms 刷新一次计时（暂停时冻结）。
  useEffect(() => {
    if (state.status !== "recording") return;
    timerRef.current = setInterval(() => setState((previous) => tickRecording(previous, Date.now())), RECORDING_TICK_MS);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
    };
  }, [state.status]);

  // 卸载时停止采集，且不下载半途而废的录制；剪辑中的原视频 Blob / URL 一并释放。
  useEffect(
    () => () => {
      mountedRef.current = false;
      discardRef.current = true;
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // 忽略：卸载阶段的清理失败不需要打断页面。
        }
      }
      cleanupStream();
      sourceBlobRef.current = null;
      const url = sourceUrlRef.current;
      sourceUrlRef.current = "";
      if (url) URL.revokeObjectURL(url);
    },
    [cleanupStream],
  );

  const dismissNotice = useCallback((): void => {
    setNotice("");
    setState((previous) => (previous.status === "error" || previous.status === "unsupported" ? initialRecordingState() : previous));
    setCameraLive(false);
  }, []);

  /** 修改摄像头配置：录制会话中禁止修改（避免录制中途切换导致画面跳变）。 */
  const updateCamera = useCallback((patch: Partial<RecordingCameraSettings>): void => {
    if (isRecordingActive(stateRef.current)) return;
    const next = normalizeCameraSettings({ ...cameraRef.current, ...patch });
    cameraRef.current = next;
    setCamera(next);
  }, []);
  const setCameraEnabled = useCallback((enabled: boolean): void => updateCamera({ enabled }), [updateCamera]);
  const setCameraCorner = useCallback((corner: PipCorner): void => updateCamera({ corner }), [updateCamera]);
  const setCameraSize = useCallback((size: PipSize): void => updateCamera({ size }), [updateCamera]);

  const active = isRecordingActive(state);
  const trimming = isTrimming(state);
  const summary = recordingSummary(state, Date.now());
  const fileName = downloadNameRef.current || recordingFileName(titleRef.current);
  return {
    state,
    notice,
    summary,
    fileName,
    active,
    trimming,
    canStart: canStartRecording(state),
    camera,
    cameraLive,
    trimUrl,
    trim: state.trim,
    trimBusy,
    start,
    pause,
    resume,
    stop,
    setCameraEnabled,
    setCameraCorner,
    setCameraSize,
    syncTrimDuration,
    setTrimStart,
    setTrimEnd,
    resetTrim,
    confirmTrim,
    cancelTrim: cancelTrimAction,
    dismissNotice,
  };
}

export interface RecordingControlsProps {
  recorder: ScreenRecorder;
  /** `editor`：顶栏按钮 + 全局提示条；`hud`：放映 HUD 里的紧凑控制。 */
  variant?: "editor" | "hud";
}

/** 提示条（Portal 到 body，放映全屏时也可见）。 */
function RecordingBanner({ recorder }: { recorder: ScreenRecorder }) {
  const { state } = recorder;
  const visible =
    recorder.active ||
    Boolean(recorder.notice) ||
    state.status === "error" ||
    state.status === "unsupported" ||
    state.status === "requesting";
  if (!visible) return null;
  const isRecording = state.status === "recording";
  const isPaused = state.status === "paused";
  return createPortal(
    <div
      className={`slides-record-banner slides-record-banner-${state.status}`}
      data-testid="slides-record-banner"
      data-status={state.status}
      data-camera={recorder.cameraLive ? "1" : "0"}
      role="status"
      aria-live="polite"
    >
      <span className="slides-record-dot" aria-hidden="true" />
      <span className="slides-record-banner-text" data-testid="slides-record-timer">
        {recorder.summary}
      </span>
      {recorder.cameraLive && (
        <span className="slides-record-banner-camera" data-testid="slides-record-camera-live" title={RECORDING_HINTS.cameraRecording}>
          📷 画中画
        </span>
      )}
      {recorder.notice && state.status !== "error" && state.status !== "unsupported" && (
        <span className="slides-record-banner-notice">{recorder.notice}</span>
      )}
      {(isRecording || isPaused) && (
        <span className="slides-record-banner-actions">
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slides-record-pause"
            title={isPaused ? "继续录制" : "暂停录制"}
            aria-label={isPaused ? "继续录制" : "暂停录制"}
            onClick={isPaused ? recorder.resume : recorder.pause}
          >
            {isPaused ? "▶ 继续" : "⏸ 暂停"}
          </button>
          <button
            type="button"
            className="office-btn"
            data-testid="slides-record-stop"
            title="停止录制并下载 .webm 文件"
            aria-label="停止录制"
            onClick={recorder.stop}
          >
            ⏹ 停止并保存
          </button>
        </span>
      )}
      {(state.status === "error" || state.status === "unsupported") && (
        <>
          <span className="slides-record-banner-error" data-testid="slides-record-error">
            {state.error}
          </span>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slides-record-dismiss"
            title="关闭提示"
            aria-label="关闭录制提示"
            onClick={recorder.dismissNotice}
          >
            知道了
          </button>
        </>
      )}
      {state.status === "idle" && recorder.notice && (
        <>
          <span className="slides-record-banner-notice">{recorder.notice}</span>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slides-record-dismiss"
            title="关闭提示"
            aria-label="关闭录制提示"
            onClick={recorder.dismissNotice}
          >
            知道了
          </button>
        </>
      )}
      {(isRecording || isPaused) && <span className="slides-record-banner-hint">{RECORDING_HINTS.recording}</span>}
    </div>,
    document.body,
  );
}

/**
 * 剪辑面板（Batch 14）：录制停止后通过 Portal 显示在页面最上层（放映全屏时也可见）。
 *
 * - `slides-record-trim`：面板根节点（`data-status="trim"`）；
 * - `slides-record-trim-preview`：`<video>` 原录制预览（可播放 / 暂停）；
 * - `slides-record-trim-play`：播放 / 暂停预览；
 * - `slides-record-trim-start` / `-end`：起止滑杆（0.1s 步进，最少保留 0.5s）；
 * - `slides-record-trim-duration`：当前选区时长；
 * - `slides-record-trim-current` / `-progress`：回放当前位置与选区进度；
 * - `slides-record-trim-reset` / `-confirm` / `-cancel`：重置 / 导出剪辑 / 取消并下载原始录制。
 */
function RecordingTrimPanel({ recorder }: { recorder: ScreenRecorder }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const trim = recorder.trim;

  // 切换选区 / 退出剪辑态时同步预览位置。
  useEffect(() => {
    setPlaying(false);
    setCurrentMs(trim?.startMs ?? 0);
    const video = videoRef.current;
    if (video) {
      video.pause();
      try {
        video.currentTime = (trim?.startMs ?? 0) / 1_000;
      } catch {
        // 元数据未就绪时忽略 seek，等 loadedmetadata 后再同步。
      }
    }
  }, [trim?.durationMs, trim?.startMs, trim?.endMs]);

  // 预览播放到选区终点自动暂停并回到起点（不越过 endMs）。
  useEffect(() => {
    if (!playing || !trim) return;
    const timer = setInterval(() => {
      const video = videoRef.current;
      if (!video) return;
      const position = video.currentTime * 1_000;
      setCurrentMs(position);
      if (trimPlaybackFinished(trim, position)) {
        video.pause();
        try {
          video.currentTime = trim.startMs / 1_000;
        } catch {
          // seek 失败时保留当前位置即可。
        }
        setCurrentMs(trim.startMs);
        setPlaying(false);
      }
    }, 100);
    return () => clearInterval(timer);
  }, [playing, trim]);

  if (recorder.state.status !== "trim" || !trim || !recorder.trimUrl) return null;
  const duration = trim.durationMs;
  const selection = trimSelectionMs(trim);
  const progress = trimPlaybackProgress(trim, currentMs);

  const seekPreview = (ms: number): void => {
    setCurrentMs(ms);
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    setPlaying(false);
    try {
      video.currentTime = Math.max(0, ms) / 1_000;
    } catch {
      // 忽略：下一次 timeupdate 会同步真实位置。
    }
  };
  const togglePlay = (): void => {
    const video = videoRef.current;
    if (!video) return;
    if (playing) {
      video.pause();
      setPlaying(false);
      return;
    }
    // 从选区起点开始播；播放到 endMs 由上面的定时器暂停。
    if (video.currentTime * 1_000 < trim.startMs - 20 || video.currentTime * 1_000 >= trim.endMs - 16) {
      try {
        video.currentTime = trim.startMs / 1_000;
      } catch {
        // 元数据未就绪时忽略。
      }
    }
    void video
      .play()
      .then(() => setPlaying(true))
      .catch(() => setPlaying(false));
  };

  return createPortal(
    <div
      className="slides-record-trim"
      data-testid="slides-record-trim"
      data-status="trim"
      role="dialog"
      aria-modal="false"
      aria-label="剪辑录制"
    >
      <header className="slides-record-trim-head">
        <strong>剪辑录制</strong>
        <span className="office-hint">{TRIM_HINTS.title}</span>
      </header>
      <video
        ref={videoRef}
        className="slides-record-trim-preview"
        data-testid="slides-record-trim-preview"
        src={recorder.trimUrl}
        playsInline
        preload="metadata"
        onLoadedMetadata={(event) => recorder.syncTrimDuration(event.currentTarget.duration * 1_000)}
        onTimeUpdate={(event) => setCurrentMs(event.currentTarget.currentTime * 1_000)}
        onEnded={() => setPlaying(false)}
      />
      <div className="slides-record-trim-toolbar">
        <button
          type="button"
          className="office-btn ghost"
          data-testid="slides-record-trim-play"
          aria-label={playing ? "暂停预览" : "播放预览"}
          title={playing ? "暂停预览" : "从选区起点播放预览"}
          onClick={togglePlay}
        >
          {playing ? "⏸ 暂停" : "▶ 预览"}
        </button>
        <span className="office-hint" data-testid="slides-record-trim-current">
          位置 {formatTrimTime(currentMs)}
        </span>
        <span className="office-hint" data-testid="slides-record-trim-duration">
          选区 {formatTrimTime(selection)} / 原片 {formatTrimTime(duration)}
        </span>
        <span className="office-hint">{TRIM_HINTS.min}</span>
      </div>
      <div className="slides-record-trim-progress" data-testid="slides-record-trim-progress" data-progress={Math.round(progress * 100)}>
        <span className="slides-record-trim-progress-bar" style={{ width: `${Math.round(progress * 100)}%` }} />
      </div>
      <label className="slides-record-trim-field">
        <span>起始 {formatTrimTime(trim.startMs)}</span>
        <input
          type="range"
          data-testid="slides-record-trim-start"
          aria-label="剪辑起始时间"
          min={0}
          max={Math.max(0, trim.endMs - MIN_TRIM_DURATION_MS)}
          step={TRIM_STEP_MS}
          value={trim.startMs}
          onChange={(event) => {
            const value = Number(event.target.value);
            recorder.setTrimStart(value);
            seekPreview(value);
          }}
        />
      </label>
      <label className="slides-record-trim-field">
        <span>结束 {formatTrimTime(trim.endMs)}</span>
        <input
          type="range"
          data-testid="slides-record-trim-end"
          aria-label="剪辑结束时间"
          min={Math.min(duration, trim.startMs + MIN_TRIM_DURATION_MS)}
          max={duration}
          step={TRIM_STEP_MS}
          value={trim.endMs}
          onChange={(event) => {
            const value = Number(event.target.value);
            recorder.setTrimEnd(value);
            seekPreview(Math.max(trim.startMs, value - 1));
          }}
        />
      </label>
      <div className="slides-record-trim-actions">
        <button
          type="button"
          className="office-btn ghost"
          data-testid="slides-record-trim-reset"
          title={TRIM_HINTS.reset}
          disabled={recorder.trimBusy}
          onClick={() => {
            recorder.resetTrim();
            seekPreview(0);
          }}
        >
          重置
        </button>
        <button
          type="button"
          className="office-btn ghost"
          data-testid="slides-record-trim-cancel"
          title={TRIM_HINTS.cancel}
          disabled={recorder.trimBusy}
          onClick={recorder.cancelTrim}
        >
          取消并下载原始录制
        </button>
        <button
          type="button"
          className="office-btn primary"
          data-testid="slides-record-trim-confirm"
          title={TRIM_HINTS.confirm}
          disabled={recorder.trimBusy || selection < MIN_TRIM_DURATION_MS}
          onClick={() => void recorder.confirmTrim()}
        >
          {recorder.trimBusy ? "正在导出…" : "导出剪辑"}
        </button>
      </div>
      <p className="office-hint slides-record-trim-hint">{TRIM_HINTS.audio}</p>
    </div>,
    document.body,
  );
}

/**
 * 摄像头画中画开关 + 位置 / 大小按钮（Batch 8）。
 * - `slides-record-camera-toggle`：开关（录制中禁用）；
 * - 开启且未录制时显示四角 `slides-record-camera-corner-<corner>` 与
 *   三档大小 `slides-record-camera-size-<size>`（data-testid 细分到档位）。
 */
function CameraControls({ recorder, compact = false }: { recorder: ScreenRecorder; compact?: boolean }) {
  const { camera, active, trimming } = recorder;
  const locked = active || trimming;
  const showOptions = camera.enabled && !locked && !compact;
  return (
    <span
      className={`slides-record-camera ${camera.enabled ? "active" : ""}`}
      data-testid="slides-record-camera"
      data-enabled={camera.enabled ? "1" : "0"}
    >
      <button
        type="button"
        className={`office-btn ghost ${camera.enabled ? "active" : ""}`}
        data-testid="slides-record-camera-toggle"
        title={
          trimming
            ? "剪辑中不能修改摄像头设置，确认或取消剪辑后可切换"
            : active
              ? "录制中不能修改摄像头设置，停止后可切换"
              : camera.enabled
                ? "关闭摄像头画中画（只录屏幕）"
                : RECORDING_HINTS.camera
        }
        aria-label={camera.enabled ? "关闭摄像头画中画" : "开启摄像头画中画"}
        aria-pressed={camera.enabled}
        disabled={locked}
        onClick={() => recorder.setCameraEnabled(!camera.enabled)}
      >
        📷{camera.enabled ? " 画中画" : " 摄像头"}
      </button>
      {showOptions && (
        <span className="slides-record-camera-options" data-testid="slides-record-camera-options">
          <span className="slides-record-camera-group" role="group" aria-label="画中画位置">
            {PIP_CORNERS.map((corner) => (
              <button
                key={corner}
                type="button"
                className={`office-btn ghost slides-record-camera-option ${camera.corner === corner ? "active" : ""}`}
                data-testid={`slides-record-camera-corner-${corner}`}
                title={`画中画位置：${PIP_CORNER_LABELS[corner]}`}
                aria-pressed={camera.corner === corner}
                onClick={() => recorder.setCameraCorner(corner)}
              >
                {PIP_CORNER_LABELS[corner]}
              </button>
            ))}
          </span>
          <span className="slides-record-camera-group" role="group" aria-label="画中画大小">
            {PIP_SIZES.map((size) => (
              <button
                key={size}
                type="button"
                className={`office-btn ghost slides-record-camera-option ${camera.size === size ? "active" : ""}`}
                data-testid={`slides-record-camera-size-${size}`}
                title={`画中画大小：${PIP_SIZE_LABELS[size]}`}
                aria-pressed={camera.size === size}
                onClick={() => recorder.setCameraSize(size)}
              >
                {PIP_SIZE_LABELS[size]}
              </button>
            ))}
          </span>
        </span>
      )}
    </span>
  );
}

/**
 * 录制入口 + 提示条。
 * - 顶栏按钮 `data-testid="slides-record"`：空闲时开始录制、录制中点击停止；
 * - 摄像头开关 `slides-record-camera-toggle`（Batch 8，可选画中画）；
 * - 提示条 `data-testid="slides-record-banner"` 通过 Portal 渲染，放映全屏时也在最上层。
 */
export function RecordingControls({ recorder, variant = "editor" }: RecordingControlsProps) {
  const { state } = recorder;
  const locked = recorder.trimming || recorder.trimBusy;
  const recordHint = locked
    ? "剪辑中：请先确认（导出剪辑）或取消（下载原始录制）"
    : recorder.active
      ? `${recorder.summary}：点击停止并保存`
      : RECORDING_HINTS.start;
  if (variant === "hud") {
    return (
      <span className="slides-record-hud" data-testid="slides-record-hud">
        <CameraControls recorder={recorder} compact />
        <button
          type="button"
          className={`office-btn ghost ${recorder.active ? "active" : ""}`}
          data-testid="slides-record"
          title={recordHint}
          aria-label={recorder.active ? "停止录制" : "开始录制演示"}
          disabled={locked}
          onClick={() => {
            if (recorder.active) recorder.stop();
            else void recorder.start();
          }}
        >
          {recorder.active ? `⏺ ${recorder.summary}` : recorder.trimming ? "✂ 剪辑中" : "⏺ 录制"}
        </button>
        {recorder.active && (
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slides-record-stop"
            title="停止录制并进入剪辑"
            aria-label="停止录制"
            onClick={recorder.stop}
          >
            ⏹
          </button>
        )}
        <RecordingTrimPanel recorder={recorder} />
      </span>
    );
  }
  return (
    <>
      <CameraControls recorder={recorder} />
      <button
        type="button"
        className={`office-btn ghost ${recorder.active ? "active" : ""}`}
        data-testid="slides-record"
        title={recordHint}
        aria-label={recorder.active ? "停止录制" : "开始录制演示"}
        aria-pressed={recorder.active}
        disabled={locked}
        onClick={() => {
          if (recorder.active) recorder.stop();
          else void recorder.start();
        }}
      >
        {recorder.active ? `⏺ ${recorder.summary}` : recorder.trimming ? "✂ 剪辑中" : "⏺ 录制"}
      </button>
      <RecordingBanner recorder={recorder} />
      <RecordingTrimPanel recorder={recorder} />
    </>
  );
}
