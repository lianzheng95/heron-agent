/**
 * 演示录制（Batch 5 / v0.20.0，Batch 8 增加摄像头画中画，Batch 14 增加剪辑）——**纯逻辑**模块。
 *
 * 真实录屏依赖浏览器 API（`navigator.mediaDevices.getDisplayMedia` + `MediaRecorder`，
 * 画中画还依赖 `getUserMedia` + `canvas.captureStream`），装配在 `recording-controls.tsx`；
 * 这里只保留可以在 Node 里直接单测的部分：
 *
 *   - 录制状态机：idle → requesting → recording ⇄ paused → saving → trim → idle
 *     （任意阶段失败 → error；环境不支持 → unsupported）；
 *   - 计时：`recordingElapsedMs()` 由「累计毫秒 + 当前片段开始时间」计算，暂停时冻结；
 *   - 时长格式化：`mm:ss` / `h:mm:ss`（非法值归零）；
 *   - 文件名：标题清洗 + 时间戳 + `.webm` 扩展名（Windows 非法字符会被替换）；
 *   - 兼容性：`recordingSupport()` 判断当前环境（Chromium / 安全上下文 / MediaRecorder），
 *     `recordingErrorMessage()` / `cameraErrorMessage()` 把浏览器异常翻译成可操作的中文提示；
 *   - 编码选择：按 VP9/VP8 → 默认 的顺序挑 `MediaRecorder` 支持的 MIME；
 *   - **Batch 8 画中画**：`pipLayout()` / `composeFrame()` 计算摄像头小窗与合成帧目标，
 *     `cameraConstraints()` 给出 getUserMedia 约束，`recordingMime()` 按有无音频挑编码；
 *   - **Batch 14 剪辑**：`initialTrimState` / `normalizeTrimRange` / `setTrimStart` /
 *     `setTrimEnd` / `resetTrim` / `trimSelectionMs` / `formatTrimTime` /
 *     `trimPlaybackProgress` / `beginTrimming` / `cancelTrim` 等纯函数（0.1s 步进、
 *     最少保留 0.5s、起止边界钳制、回放进度换算），以及 `trimSupport()` 能力检测与
 *     `trimErrorMessage()` 中文提示。真正的 canvas 逐帧重编码在 `recording-controls.tsx`。
 *
 * 录制完全发生在前端，不改变服务端任何数据（不新增 HTTP 端点 / Agent 工具）。
 */

/** 录制文件扩展名（MediaRecorder 在 Chromium/Electron 里默认输出 WebM）。 */
export const RECORDING_FILE_EXT = "webm";

/** 优先尝试的 MIME（VP9 体积/画质更好，VP8 兼容性更好，最后交给浏览器默认）。 */
export const RECORDING_MIME_CANDIDATES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
] as const;

/** 计时刷新间隔（毫秒）：录制提示条的计时显示频率。 */
export const RECORDING_TICK_MS = 500;

/** 录制状态。 */
export type RecordingStatus =
  | "idle"
  | "requesting"
  | "recording"
  | "paused"
  | "saving"
  /** Batch 14：停止并拿到原视频后进入「剪辑」态（预览 / 起止滑杆 / 确认或取消）。 */
  | "trim"
  | "error"
  | "unsupported";

/** Batch 14：剪辑选区（毫秒，0.1s 步进；`endMs - startMs` 最少 0.5s）。 */
export interface RecordingTrimState {
  /** 原录制视频总时长（毫秒）。 */
  durationMs: number;
  startMs: number;
  endMs: number;
}

export interface RecordingState {
  status: RecordingStatus;
  /** 当前录制片段开始的时间戳（paused / idle / trim 时为 null）。 */
  startedAt: number | null;
  /** 当前片段之前已累计的录制毫秒数（暂停/继续时保留；trim 态 = 原视频时长）。 */
  elapsedMs: number;
  /** 失败 / 不支持的中文原因（status 为 error / unsupported 时有值）。 */
  error: string;
  /** Batch 14：剪辑态的选区；其它状态为 null。 */
  trim: RecordingTrimState | null;
}

export interface RecordingSupportEnvironment {
  /** 页面是否安全上下文（HTTPS / localhost / Electron file://）。 */
  secureContext?: boolean;
  hasMediaDevices?: boolean;
  hasGetDisplayMedia?: boolean;
  hasMediaRecorder?: boolean;
  /** Electron 桌面端（提示里会多一句系统权限说明）。 */
  isElectron?: boolean;
}

export interface RecordingSupport {
  supported: boolean;
  /** 不支持时的中文原因（supported=true 时为空串）。 */
  message: string;
}

/** 初始状态（未开始录制）。 */
export function initialRecordingState(): RecordingState {
  return { status: "idle", startedAt: null, elapsedMs: 0, error: "", trim: null };
}

/** 是否处于「正在录制 / 已暂停 / 保存中」的会话中（显示提示条、禁止重复开始）。 */
export function isRecordingActive(state: RecordingState): boolean {
  return state.status === "recording" || state.status === "paused" || state.status === "saving";
}

/** Batch 14：是否处于「剪辑」态（录制已停止，原视频在内存中等待裁剪）。 */
export function isTrimming(state: RecordingState): boolean {
  return state.status === "trim";
}

/** 是否允许开始一次新录制（idle / error / unsupported 可重试；剪辑中必须先确认或取消）。 */
export function canStartRecording(state: RecordingState): boolean {
  return state.status === "idle" || state.status === "error" || state.status === "unsupported";
}

/** 开始请求屏幕权限（重复调用 / 会话中调用是 no-op）。 */
export function requestRecording(state: RecordingState, now: number): RecordingState {
  if (!canStartRecording(state)) return state;
  void now;
  return { status: "requesting", startedAt: null, elapsedMs: 0, error: "", trim: null };
}

/** 拿到屏幕流、MediaRecorder 开始录制。 */
export function beginRecording(state: RecordingState, now: number): RecordingState {
  if (state.status !== "requesting") return state;
  return { status: "recording", startedAt: now, elapsedMs: 0, error: "", trim: null };
}

/** 录制中累计到目前的毫秒数（暂停后冻结，非法时间戳安全归零）。 */
export function recordingElapsedMs(state: RecordingState, now: number): number {
  const base = Number.isFinite(state.elapsedMs) ? Math.max(0, state.elapsedMs) : 0;
  if (state.status !== "recording" || state.startedAt === null) return Math.round(base);
  return Math.round(base + Math.max(0, now - state.startedAt));
}

/** 暂停：把当前片段累计进 elapsedMs，冻结计时。 */
export function pauseRecording(state: RecordingState, now: number): RecordingState {
  if (state.status !== "recording") return state;
  return { ...state, status: "paused", startedAt: null, elapsedMs: recordingElapsedMs(state, now) };
}

/** 继续：以 now 作为新片段起点，保留已累计时长。 */
export function resumeRecording(state: RecordingState, now: number): RecordingState {
  if (state.status !== "paused") return state;
  return { ...state, status: "recording", startedAt: now };
}

/** 停止录制（进入保存阶段；由 UI 在 Blob 落盘后调用 beginTrimming / completeRecording）。 */
export function stopRecording(state: RecordingState, now: number): RecordingState {
  if (state.status !== "recording" && state.status !== "paused") return state;
  return { ...state, status: "saving", startedAt: null, elapsedMs: recordingElapsedMs(state, now) };
}

/**
 * Batch 14：保存阶段拿到原视频后进入剪辑态。
 * `durationMs` 缺省用录制计时；非法/为 0 时按 0 处理（UI 会提示无法裁剪并回退原文件）。
 */
export function beginTrimming(state: RecordingState, durationMs?: number): RecordingState {
  if (state.status !== "saving") return state;
  const duration = trimDurationMs(durationMs ?? state.elapsedMs);
  return {
    status: "trim",
    startedAt: null,
    elapsedMs: duration,
    error: "",
    trim: initialTrimState(duration),
  };
}

/** 剪辑态更新选区（起止任意值都会被规范化：0.1s 步进、最少保留 0.5s）。 */
export function setTrimRange(state: RecordingState, startMs: number, endMs: number): RecordingState {
  if (state.status !== "trim" || !state.trim) return state;
  return { ...state, trim: normalizeTrimRange(state.trim.durationMs, startMs, endMs) };
}

/** 剪辑态只改起点（自动保证不与终点/最小时长冲突）。 */
export function moveTrimStart(state: RecordingState, startMs: number): RecordingState {
  if (state.status !== "trim" || !state.trim) return state;
  return { ...state, trim: setTrimStart(state.trim, startMs) };
}

/** 剪辑态只改终点（自动保证不与起点/最小时长冲突）。 */
export function moveTrimEnd(state: RecordingState, endMs: number): RecordingState {
  if (state.status !== "trim" || !state.trim) return state;
  return { ...state, trim: setTrimEnd(state.trim, endMs) };
}

/** 剪辑态重置为完整选区（0 → 原时长）。 */
export function resetTrimRange(state: RecordingState): RecordingState {
  if (state.status !== "trim" || !state.trim) return state;
  return { ...state, trim: initialTrimState(state.trim.durationMs) };
}

/** 视频元数据加载后同步总时长（保留合法选区并重新钳制；Infinity/0 时保持录制计时估计值）。 */
export function syncTrimDuration(state: RecordingState, durationMs: number): RecordingState {
  if (state.status !== "trim" || !state.trim) return state;
  if (!Number.isFinite(durationMs) || durationMs <= 0) return state;
  const duration = trimDurationMs(durationMs);
  if (Math.abs(duration - state.trim.durationMs) < TRIM_STEP_MS) return state;
  const current = state.trim;
  return {
    ...state,
    elapsedMs: duration,
    trim: normalizeTrimRange(duration, current.startMs, current.endMs === current.durationMs ? duration : current.endMs),
  };
}

/** 保存完成（saving → idle；Batch 14 起剪辑确认/取消也走这里）。 */
export function completeRecording(state: RecordingState): RecordingState {
  if (state.status !== "saving" && state.status !== "trim") return state;
  return { status: "idle", startedAt: null, elapsedMs: state.elapsedMs, error: "", trim: null };
}

/** 剪辑取消 / 提取失败：回退为「下载原始录制」并回到 idle。 */
export function cancelTrim(state: RecordingState): RecordingState {
  return completeRecording(state);
}

/** 失败（权限被拒 / 设备异常 / 编码失败）。 */
export function failRecording(state: RecordingState, message: string, now = Date.now()): RecordingState {
  return { status: "error", startedAt: null, elapsedMs: recordingElapsedMs(state, now), error: message || "录制失败", trim: null };
}

/** 环境不支持（缺少 getDisplayMedia / MediaRecorder / 非安全上下文）。 */
export function markRecordingUnsupported(state: RecordingState, message: string): RecordingState {
  return { status: "unsupported", startedAt: null, elapsedMs: 0, error: message || "当前环境不支持屏幕录制", trim: null };
}

/** 刷新计时（录制中间隔调用；把已累计时长折叠进 elapsedMs 并把片段起点推到 now）。 */
export function tickRecording(state: RecordingState, now: number): RecordingState {
  if (state.status !== "recording") return state;
  return { ...state, elapsedMs: recordingElapsedMs(state, now), startedAt: now };
}

/** 播放计时格式：`mm:ss`，超过 1 小时用 `h:mm:ss`；非法/负数归零。 */
export function formatRecordingDuration(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(0, Math.floor(ms)) : 0;
  const seconds = Math.floor(total / 1000) % 60;
  const minutes = Math.floor(total / 60_000) % 60;
  const hours = Math.floor(total / 3_600_000);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

// ---------------------------------------------------- 剪辑（Batch 14）

/** 剪辑最少保留时长（毫秒）：保证导出片段不是「空视频」。 */
export const MIN_TRIM_DURATION_MS = 500;
/** 剪辑滑杆 / 显示的时间步进（毫秒，0.1s）。 */
export const TRIM_STEP_MS = 100;

/** 把任意输入收敛成非负整数毫秒时长（非法 → 0）。 */
export function trimDurationMs(durationMs: number): number {
  return Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0;
}

/** 按 0.1s 步进取整（四舍五入；非法 → 0）。 */
export function snapTrimMs(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value / TRIM_STEP_MS) * TRIM_STEP_MS);
}

/** 初始选区：完整视频（0 → duration）。 */
export function initialTrimState(durationMs: number): RecordingTrimState {
  const duration = trimDurationMs(durationMs);
  return { durationMs: duration, startMs: 0, endMs: duration };
}

/** 最少保留时长（原视频不足 0.5s 时取整段，保证仍有可导出的片段）。 */
export function minTrimDurationMs(durationMs: number): number {
  const duration = trimDurationMs(durationMs);
  return Math.min(MIN_TRIM_DURATION_MS, duration);
}

/**
 * 规范化起止时间：0.1s 步进、限制在 0–duration、保证 `end - start ≥ min(0.5s, duration)`。
 * 起止非法 / 越界时按「保起点优先」钳制，永不产生负区间。
 */
export function normalizeTrimRange(durationMs: number, startMs: number, endMs: number): RecordingTrimState {
  const duration = trimDurationMs(durationMs);
  if (!duration) return { durationMs: 0, startMs: 0, endMs: 0 };
  const minimum = minTrimDurationMs(duration);
  const rawStart = Math.min(duration, snapTrimMs(startMs));
  const rawEnd = Math.min(duration, snapTrimMs(endMs));
  const end = Math.max(rawEnd, Math.min(duration, rawStart + minimum));
  const start = Math.min(rawStart, Math.max(0, end - minimum));
  return { durationMs: duration, startMs: start, endMs: Math.min(duration, end) };
}

/** 只改起点：最多到 `end - 最小时长`。 */
export function setTrimStart(range: RecordingTrimState, startMs: number): RecordingTrimState {
  const minimum = minTrimDurationMs(range.durationMs);
  const start = Math.min(snapTrimMs(startMs), Math.max(0, range.endMs - minimum));
  return normalizeTrimRange(range.durationMs, start, range.endMs);
}

/** 只改终点：最少到 `start + 最小时长`、最多到原时长。 */
export function setTrimEnd(range: RecordingTrimState, endMs: number): RecordingTrimState {
  const minimum = minTrimDurationMs(range.durationMs);
  const end = Math.max(snapTrimMs(endMs), Math.min(range.durationMs, range.startMs + minimum));
  return normalizeTrimRange(range.durationMs, range.startMs, end);
}

/** 当前选区时长（毫秒）。 */
export function trimSelectionMs(range: RecordingTrimState): number {
  return Math.max(0, trimDurationMs(range.endMs) - trimDurationMs(range.startMs));
}

/** 剪辑时长格式：`m:ss.s`（0.1s 精度；超过 1 小时用 `h:mm:ss.s`）。 */
export function formatTrimTime(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : 0;
  const tenths = Math.floor(total / 100) % 10;
  const seconds = Math.floor(total / 1_000) % 60;
  const minutes = Math.floor(total / 60_000) % 60;
  const hours = Math.floor(total / 3_600_000);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}.${tenths}` : `${minutes}:${pad(seconds)}.${tenths}`;
}

/** 回放进度：当前播放位置在选区中的比例（0–1；选区为空返回 0）。 */
export function trimPlaybackProgress(range: RecordingTrimState, currentMs: number): number {
  const length = trimSelectionMs(range);
  if (!length) return 0;
  const offset = (Number.isFinite(currentMs) ? currentMs : 0) - range.startMs;
  return Math.min(1, Math.max(0, offset / length));
}

/** 回放进度 → 视频绝对时间（毫秒），供预览 seek / 结束判断。 */
export function trimSeekMs(range: RecordingTrimState, progress: number): number {
  const ratio = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
  return Math.round(range.startMs + trimSelectionMs(range) * ratio);
}

/** 预览是否已经播到选区终点（留 1 帧容差）。 */
export function trimPlaybackFinished(range: RecordingTrimState, currentMs: number): boolean {
  return Number.isFinite(currentMs) && currentMs >= range.endMs - 16;
}

/** 剪辑能力检测环境（纯数据，便于单测）。 */
export interface TrimSupportEnvironment {
  hasMediaRecorder?: boolean;
  hasCanvas?: boolean;
  hasCaptureStream?: boolean;
}

/** 剪辑能力检测结果。 */
export interface TrimSupport {
  supported: boolean;
  /** 不支持时的中文原因（supported=true 时为空串）。 */
  message: string;
}

/**
 * 判断能否在前端重新编码（canvas 逐帧回放 + captureStream + MediaRecorder）。
 * 不支持时调用方应提示并**回退为下载原始录制**（不丢用户数据）。
 */
export function trimSupport(env: TrimSupportEnvironment = {}): TrimSupport {
  if (!env.hasMediaRecorder || !env.hasCanvas) {
    return {
      supported: false,
      message: "当前环境缺少 MediaRecorder / Canvas，无法剪辑视频：将直接下载原始录制文件。",
    };
  }
  if (!env.hasCaptureStream) {
    return {
      supported: false,
      message: "当前环境不支持 canvas.captureStream，无法重新编码视频：将直接下载原始录制文件。",
    };
  }
  return { supported: true, message: "" };
}

/** 剪辑失败的中文提示（错误对象可能来自 play / seek / MediaRecorder）。 */
export function trimErrorMessage(error: unknown): string {
  const name = errorName(error);
  const detail = error instanceof Error && error.message ? `：${error.message}` : "";
  if (name === "NotSupportedError" || name === "TypeError") {
    return `当前环境无法重新编码视频${detail}。已保留原始录制，可直接下载原始文件。`;
  }
  if (name === "NotAllowedError" || name === "AbortError") {
    return `剪辑过程被中断${detail}。已保留原始录制，可直接下载原始文件。`;
  }
  return `剪辑失败${detail}。已保留原始录制，可直接下载原始文件。`;
}

/** 剪辑面板 / 提示条共用的中文文案。 */
export const TRIM_HINTS = {
  title: "剪辑录制：拖动起止时间，只保留选中的片段",
  confirm: "导出剪辑片段（重新编码为 WebM，不依赖服务端）",
  cancel: "取消剪辑并下载原始录制",
  reset: "重置为完整视频",
  min: "最少保留 0.5s",
  unsupported: "当前环境不支持剪辑，可直接下载原始录制",
  extracting: "正在逐帧回放并重新编码，请稍候（视频越长耗时越久）…",
  done: "剪辑完成，已下载裁剪后的 WebM 视频",
  audio: "剪辑后的视频重新编码为 WebM；音频尽力保留（取决于浏览器对 HTMLMediaElement 音轨的捕获支持）",
} as const;

/** 状态 + 计时 → 提示条文案（中文）。 */
export function recordingSummary(state: RecordingState, now = Date.now()): string {
  const clock = formatRecordingDuration(recordingElapsedMs(state, now));
  switch (state.status) {
    case "idle":
      return "未开始录制";
    case "requesting":
      return "正在请求屏幕录制权限…";
    case "recording":
      return `录制中 ${clock}`;
    case "paused":
      return `已暂停 ${clock}`;
    case "saving":
      return "正在保存录制文件…";
    case "trim": {
      if (!state.trim) return "已停止录制：准备剪辑…";
      return `剪辑中：保留 ${formatTrimTime(trimSelectionMs(state.trim))} / ${formatTrimTime(state.trim.durationMs)}`;
    }
    case "error":
      return `录制失败：${state.error}`;
    case "unsupported":
      return `不支持录制：${state.error}`;
    default:
      return "未开始录制";
  }
}

/** 清洗文件名里的 Windows / POSIX 非法字符与首尾空白 / 点号。 */
export function sanitizeRecordingTitle(title: string): string {
  const cleaned = (title ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim();
  return cleaned.slice(0, 80) || "在线演示";
}

function two(value: number): string {
  return String(value).padStart(2, "0");
}

/** 录制文件名：`<标题>-演示录制-YYYYMMDD-HHmmss.webm`（标题来自演示标题）。 */
export function recordingFileName(title: string, date: Date = new Date(), ext: string = RECORDING_FILE_EXT): string {
  const stamp = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
  const safeExt = (ext || RECORDING_FILE_EXT).replace(/^\./, "") || RECORDING_FILE_EXT;
  return `${sanitizeRecordingTitle(title)}-演示录制-${stamp}.${safeExt}`;
}

/** Batch 14：剪辑后的下载文件名（在原文件名后加「-剪辑」，保持 WebM 扩展名）。 */
export function trimmedRecordingFileName(fileName: string): string {
  const base = (fileName || "").trim() || `在线演示-演示录制.${RECORDING_FILE_EXT}`;
  return `${base.replace(/\.[a-z0-9]+$/i, "")}-剪辑.${RECORDING_FILE_EXT}`;
}

/** 按优先级挑选 MediaRecorder 支持的 MIME；全都不支持时返回 undefined（交给浏览器默认）。 */
export function pickRecordingMimeType(isSupported: (mime: string) => boolean): string | undefined {
  for (const mime of RECORDING_MIME_CANDIDATES) {
    try {
      if (isSupported(mime)) return mime;
    } catch {
      // 某些环境的 isTypeSupported 会抛异常，忽略该候选继续尝试。
    }
  }
  return undefined;
}

// ---------------------------------------------------- 摄像头画中画（Batch 8）

/** 画中画位置（四角）。 */
export const PIP_CORNERS = ["bottomRight", "bottomLeft", "topRight", "topLeft"] as const;
export type PipCorner = (typeof PIP_CORNERS)[number];

/** 画中画位置的中文名。 */
export const PIP_CORNER_LABELS: Record<PipCorner, string> = {
  bottomRight: "右下",
  bottomLeft: "左下",
  topRight: "右上",
  topLeft: "左上",
};

/** 画中画大小（三档）。 */
export const PIP_SIZES = ["small", "medium", "large"] as const;
export type PipSize = (typeof PIP_SIZES)[number];

/** 画中画大小的中文名。 */
export const PIP_SIZE_LABELS: Record<PipSize, string> = {
  small: "小",
  medium: "中",
  large: "大",
};

/** 画中画宽度占画布宽度的比例（3 档）。 */
export const PIP_SIZE_RATIOS: Record<PipSize, number> = {
  small: 0.18,
  medium: 0.24,
  large: 0.3,
};

/** 摄像头小窗宽高比（4:3，主流网络摄像头）；超高等比缩小。 */
export const PIP_ASPECT = 4 / 3;
/** 画中画高度最多占画布高度的比例（避免大画布时小窗过高）。 */
export const PIP_MAX_HEIGHT_RATIO = 0.42;
/** 画中画最小边距（像素）。 */
export const PIP_MIN_MARGIN = 8;

/** 摄像头画中画的配置（录制开始时读取一次）。 */
export interface RecordingCameraSettings {
  enabled: boolean;
  corner: PipCorner;
  size: PipSize;
}

/** 画中画的默认配置：关闭、右下、中号（与旧版「只录屏幕」行为一致）。 */
export const DEFAULT_CAMERA_SETTINGS: RecordingCameraSettings = {
  enabled: false,
  corner: "bottomRight",
  size: "medium",
};

/** 画中画矩形（画布像素坐标；纯数据，可直接断言）。 */
export interface PipLayout {
  x: number;
  y: number;
  w: number;
  h: number;
  corner: PipCorner;
  size: PipSize;
  margin: number;
}

/** 把任意输入收敛成合法位置（未知值回退右下）。 */
export function normalizePipCorner(value: unknown): PipCorner {
  return (PIP_CORNERS as readonly string[]).includes(String(value)) ? (value as PipCorner) : "bottomRight";
}

/** 把任意输入收敛成合法大小（未知值回退中号）。 */
export function normalizePipSize(value: unknown): PipSize {
  return (PIP_SIZES as readonly string[]).includes(String(value)) ? (value as PipSize) : "medium";
}

/** 把任意输入收敛成完整摄像头配置（旧版本本地状态 / 非法值安全回退）。 */
export function normalizeCameraSettings(value: unknown): RecordingCameraSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...DEFAULT_CAMERA_SETTINGS };
  const record = value as Record<string, unknown>;
  return {
    enabled: record.enabled === true,
    corner: normalizePipCorner(record.corner),
    size: normalizePipSize(record.size),
  };
}

function finiteDimension(value: number, fallback: number, min: number, max: number): number {
  const number = Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, number));
}

/**
 * 计算摄像头画中画矩形（纯函数）：宽度 = 画布宽 × 档位比例，高度按 4:3 推导，
 * 超过画布高 42% 时等比缩小；四角按 2% 画布短边留边（至少 8px）。
 * 画布尺寸非法时按 1280×720 计算，保证始终返回可用的非负矩形。
 */
export function pipLayout(canvasWidth: number, canvasHeight: number, corner: unknown = "bottomRight", size: unknown = "medium"): PipLayout {
  const width = finiteDimension(canvasWidth, 1280, 16, 16_384);
  const height = finiteDimension(canvasHeight, 720, 16, 16_384);
  const safeCorner = normalizePipCorner(corner);
  const safeSize = normalizePipSize(size);
  const ratio = PIP_SIZE_RATIOS[safeSize];
  let w = Math.max(16, Math.round(width * ratio));
  let h = Math.max(12, Math.round(w / PIP_ASPECT));
  const maxHeight = Math.max(12, Math.round(height * PIP_MAX_HEIGHT_RATIO));
  if (h > maxHeight) {
    h = maxHeight;
    w = Math.max(16, Math.round(h * PIP_ASPECT));
  }
  const margin = Math.max(PIP_MIN_MARGIN, Math.round(Math.min(width, height) * 0.02));
  const right = safeCorner === "bottomRight" || safeCorner === "topRight";
  const bottom = safeCorner === "bottomRight" || safeCorner === "bottomLeft";
  const x = Math.max(0, right ? width - margin - w : margin);
  const y = Math.max(0, bottom ? height - margin - h : margin);
  return { x, y, w, h, corner: safeCorner, size: safeSize, margin };
}

/** 合成一帧的目标区域（纯计算，不真正绘制）：全屏画面 + 右下角/四角摄像头小窗。 */
export interface ComposeFrame {
  width: number;
  height: number;
  /** 屏幕帧目标 = 整块画布。 */
  screen: { x: number; y: number; w: number; h: number };
  /** 摄像头小窗目标（圆形/圆角矩形裁剪用）。 */
  camera: PipLayout;
  /** 圆形小窗半径（画布像素）。 */
  cameraRadius: number;
  /** 小窗描边宽度（画布像素）。 */
  borderWidth: number;
}

/** 计算合成帧的目标区域（纯函数；真正的 canvas 绘制在 recording-controls.tsx）。 */
export function composeFrame(
  canvasWidth: number,
  canvasHeight: number,
  corner: unknown = "bottomRight",
  size: unknown = "medium",
): ComposeFrame {
  // 画布尺寸必须与 pipLayout 使用同一套回退/取整规则，否则 topLeft 等不贴右下角的
  // 位置会把「小窗 + 留边」误当成整块画布。屏幕目标永远是完整画布。
  const width = finiteDimension(canvasWidth, 1280, 16, 16_384);
  const height = finiteDimension(canvasHeight, 720, 16, 16_384);
  const camera = pipLayout(width, height, corner, size);
  return {
    width,
    height,
    screen: { x: 0, y: 0, w: width, h: height },
    camera,
    cameraRadius: Math.round(Math.min(camera.w, camera.h) / 2),
    borderWidth: Math.max(2, Math.round(camera.w * 0.012)),
  };
}

/** 摄像头约束：1280×720 / 30fps / 不请求音频（麦克风单独获取）。 */
export interface CameraConstraintsOptions {
  width?: number;
  height?: number;
  frameRate?: number;
  facingMode?: "user" | "environment";
}

export function cameraConstraints(options: CameraConstraintsOptions = {}): MediaStreamConstraints {
  const width = finiteDimension(options.width ?? 1280, 1280, 160, 3_840);
  const height = finiteDimension(options.height ?? 720, 720, 120, 2_160);
  const frameRate = Math.min(60, Math.max(5, Math.round(options.frameRate ?? 30)));
  const video: MediaTrackConstraints = {
    width: { ideal: width },
    height: { ideal: height },
    frameRate: { ideal: frameRate },
  };
  if (options.facingMode) video.facingMode = options.facingMode;
  return { video, audio: false };
}

/**
 * 按是否有音频挑选录制 MIME（纯函数）：没有麦克风时跳过带 opus 的候选，
 * 避免 MediaRecorder 声称有音轨而实际静音；全不支持时返回 undefined。
 */
export function recordingMime(
  isSupported: (mime: string) => boolean,
  options: { hasAudio?: boolean } = {},
): string | undefined {
  const hasAudio = options.hasAudio !== false;
  for (const mime of RECORDING_MIME_CANDIDATES) {
    if (!hasAudio && mime.includes("opus")) continue;
    try {
      if (isSupported(mime)) return mime;
    } catch {
      // 忽略 isTypeSupported 抛错的候选，继续尝试。
    }
  }
  return undefined;
}

/** 摄像头权限 / 设备错误的中文提示（权限被拒、无摄像头、被占用等）。 */
export function cameraErrorMessage(error: unknown): string {
  const name = errorName(error);
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
    return "摄像头权限被拒绝：请在浏览器弹窗里允许使用摄像头；桌面端请在系统设置中允许 Heron 使用摄像头，然后重新开启画中画。";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "没有找到可用的摄像头：请连接摄像头，或关闭画中画后继续录制（仍可只录屏幕）。";
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return "摄像头被其它程序占用（如会议 / 直播软件）：关闭占用程序后重试，或关闭画中画只录屏幕。";
  }
  if (name === "OverconstrainedError" || name === "TypeError") {
    return "当前环境不支持所需的摄像头参数：请换用 Chrome / Edge 或 Heron 桌面端，并允许使用摄像头。";
  }
  const detail = error instanceof Error && error.message ? `：${error.message}` : "";
  return `无法启用摄像头画中画${detail}。请检查摄像头权限与设备，或关闭画中画只录屏幕。`;
}

/** 麦克风不可用时的中文提示（录制继续，但没有声音）。 */
export const MICROPHONE_FALLBACK_MESSAGE = "未获取到麦克风：录制视频将没有声音（可检查浏览器麦克风权限后重试）。";

/** 摄像头不可用时仍继续录屏的中文兜底文案。 */
export const CAMERA_FALLBACK_MESSAGE = "摄像头不可用，已改为只录屏幕继续录制。";


/**
 * 判断当前环境是否具备录屏能力，并给出可操作的中文说明：
 * - 非 Chromium 系浏览器（Safari/Firefox 部分版本）没有 getDisplayMedia → 建议用 Chrome/Edge；
 * - 非安全上下文（HTTP 且非 localhost）浏览器会隐藏 mediaDevices → 建议用 localhost/HTTPS；
 * - 缺少 MediaRecorder → 环境过旧；
 * - Electron 额外提示系统屏幕录制权限（macOS 的系统设置 / Windows 的隐私设置）。
 */
export function recordingSupport(env: RecordingSupportEnvironment = {}): RecordingSupport {
  if (!env.hasMediaDevices || !env.hasGetDisplayMedia) {
    return {
      supported: false,
      message:
        "当前环境不支持屏幕录制：需要 Chromium 内核浏览器（Chrome / Edge）或 Heron 桌面端。" +
        (env.secureContext === false ? "（当前页面不是安全上下文：请用 https 或 localhost 打开）" : ""),
    };
  }
  if (env.secureContext === false) {
    return {
      supported: false,
      message: "当前页面不是安全上下文，浏览器不允许屏幕录制：请用 https 或 localhost（127.0.0.1）打开后再试。",
    };
  }
  if (!env.hasMediaRecorder) {
    return { supported: false, message: "当前环境缺少 MediaRecorder（录制编码器），请升级浏览器或使用 Heron 桌面端。" };
  }
  return {
    supported: true,
    message: env.isElectron
      ? "桌面端录制：在系统弹出的窗口里选择要共享的屏幕/窗口；macOS 需在「系统设置 → 隐私与安全性 → 屏幕录制」中允许 Heron，Windows 需在「隐私 → 屏幕录制」中允许应用访问。"
      : "浏览器录制：在地址栏权限弹窗里选择要共享的屏幕/窗口（可只共享某个标签页或窗口）。",
  };
}

function errorName(error: unknown): string {
  if (error && typeof error === "object" && "name" in error) {
    const name = (error as { name?: unknown }).name;
    if (typeof name === "string") return name;
  }
  return "";
}

/** 把 getDisplayMedia / MediaRecorder 抛出的异常翻译成可操作的中文提示。 */
export function recordingErrorMessage(error: unknown): string {
  const name = errorName(error);
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
    return "屏幕录制权限被拒绝：请在浏览器弹窗里选择「允许共享」；桌面端请在系统设置中允许 Heron 录制屏幕（macOS：隐私与安全性 → 屏幕录制；Windows：隐私 → 屏幕录制）后重试。";
  }
  if (name === "NotFoundError") {
    return "没有找到可录制的屏幕：请确认设备有可用显示器，并重新点击「录制」选择共享内容。";
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return "无法读取屏幕画面（可能被其它录屏/会议软件占用，或选择共享时取消了）：关闭占用程序后重试。";
  }
  if (name === "OverconstrainedError" || name === "TypeError") {
    return "当前环境不支持所需的录屏参数：请用 Chrome / Edge 或 Heron 桌面端，并允许屏幕共享。";
  }
  const detail = error instanceof Error && error.message ? `：${error.message}` : "";
  return `录制失败${detail}。请确认已允许屏幕共享，并重试或换用 Chrome / Edge。`;
}

/** 录制入口 / 提示条 / 错误提示共用的中文文案。 */
export const RECORDING_HINTS = {
  start: "录制演示：录屏并下载 WebM 视频（纯前端，不影响演示内容）",
  recording: "录制中：可暂停 / 继续，停止后自动下载 .webm 文件",
  paused: "已暂停：点击继续恢复录制，停止后会下载已录制的部分",
  permission: "首次录制需要在浏览器弹窗里允许共享屏幕/窗口",
  electron: "桌面端如无画面：检查系统屏幕录制权限（macOS 隐私与安全性 / Windows 隐私）",
  download: "录制已保存为 WebM 文件（可用视频工具转成 MP4 分享）",
  camera: "摄像头画中画：录制时把摄像头小窗合成到画面角落（可切换四角与三档大小）",
  cameraRecording: "画中画已开启：停止后下载的 WebM 已包含摄像头小窗",
  cameraDenied: "未开启摄像头画中画：只录屏幕",
} as const;
