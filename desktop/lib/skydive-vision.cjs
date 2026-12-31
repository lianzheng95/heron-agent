// Read only an approved foreground app. Only the explicitly authorized Flash
// mode may return an image, and only when the backend invites that sample.
const { createHash } = require("node:crypto");
const { createSampling } = require("./skydive-sampling.cjs");
// Never enumerate desktop thumbnails, read titles, or use a desktop DC fallback.
const { diffFrame } = require("./open-skydive/frame-delta.cjs");
const { recognize } = require("./open-skydive/ocr.cjs");

function openClientReader(koffi) {
  const user = koffi.load("user32.dll");
  const gdi = koffi.load("gdi32.dll");
  const client = user.func("int GetClientRect(uintptr_t, void *)");
  const acquire = user.func("uintptr_t GetDCEx(uintptr_t, uintptr_t, uint32_t)");
  const release = user.func("int ReleaseDC(uintptr_t, uintptr_t)");
  const clip = gdi.func("int GetClipBox(uintptr_t, void *)");
  const createDC = gdi.func("uintptr_t CreateCompatibleDC(uintptr_t)");
  const bitmap = gdi.func("uintptr_t CreateCompatibleBitmap(uintptr_t, int, int)");
  const select = gdi.func("uintptr_t SelectObject(uintptr_t, uintptr_t)");
  const copy = gdi.func(
    "int StretchBlt(uintptr_t, int, int, int, int, uintptr_t, int, int, int, int, uint32_t)",
  );
  const bits = gdi.func("int GetDIBits(uintptr_t, uintptr_t, uint32_t, uint32_t, void *, void *, uint32_t)");
  const free = gdi.func("int DeleteObject(uintptr_t)");
  const close = gdi.func("int DeleteDC(uintptr_t)");
  return (hwnd, ocr) => {
    const rect = Buffer.alloc(16);
    if (!hwnd || !client(hwnd, rect)) return;
    const w = rect.readInt32LE(8),
      h = rect.readInt32LE(12);
    if (w < 16 || h < 16) return;
    const scale = Math.min(1, (ocr ? 1280 : 160) / w, (ocr ? 900 : 100) / h);
    const width = Math.max(1, Math.round(w * scale)),
      height = Math.max(1, Math.round(h * scale));
    // DCX_CACHE | DCX_CLIPSIBLINGS. Skip a partially covered client.
    const source = acquire(hwnd, 0, 0x12);
    if (!source) return;
    let dc, image, old;
    try {
      const bounds = Buffer.alloc(16);
      if (clip(source, bounds) !== 2 || !bounds.equals(rect)) return;
      dc = createDC(source);
      if (!dc) return;
      image = bitmap(source, width, height);
      if (!image) return;
      old = select(dc, image);
      if (!old || !copy(dc, 0, 0, width, height, source, 0, 0, w, h, 0x00cc0020)) return;
      select(dc, old);
      old = null;
      if (clip(source, bounds) !== 2 || !bounds.equals(rect)) return;
      const info = Buffer.alloc(40);
      info.writeUInt32LE(40);
      info.writeInt32LE(width, 4);
      info.writeInt32LE(-height, 8);
      info.writeUInt16LE(1, 12);
      info.writeUInt16LE(32, 14);
      const pixels = Buffer.alloc(width * height * 4);
      if (bits(dc, image, 0, height, pixels, info, 0) !== height) return;
      for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
      return { width, height, pixels };
    } finally {
      if (old) select(dc, old);
      if (image) free(image);
      if (dc) close(dc);
      release(hwnd, source);
    }
  };
}

// Local OCR emits only this closed vocabulary. A generic fragment or a
// single keyword is insufficient to override the app's default category.
function classify(boxes) {
  const text = boxes.map((b) => b.text).join(" ");
  const rules = [
    ["会议", /静音|\bmute\b/i, /参会者|共享屏幕|participants|share screen/i],
    ["表格", /工作表|sheet\d|worksheet/i, /单元格|公式|formula|\bcell\b/i],
    ["开发", /调试|debug|terminal|终端/i, /源代码管理|断点|source control|breakpoint/i],
    ["演示", /幻灯片|slides?/i, /放映|演讲者|presenter|slideshow/i],
    ["设计", /图层|layers/i, /蒙版|mask|画板|artboard/i],
    ["写作", /段落|paragraph/i, /样式|字数|styles|word count/i],
  ];
  return rules.find(([, a, b]) => a.test(text) && b.test(text))?.[0];
}

function createObserver({ foreground, readFrame, toPNG, scan = recognize, now = () => performance.now() }) {
  let previous, identity, kind, fingerprint, sampling;
  const recent = new Map();
  const live = require("./skydive-live.cjs").createLive({ readFrame, toPNG, now });
  const keyFor = (front) => [front.hwnd, front.pid, front.app].join("/");
  function reset() {
    live.reset();
    sampling = undefined;
    recent.clear();
    clearFrame();
  }
  function clearFrame() {
    previous?.pixels.fill(0);
    previous = identity = kind = fingerprint = undefined;
  }
  return {
    reset,
    focus(front) {
      live.reset();
      clearFrame();
      sampling?.focus(keyFor(front), now());
    },
    async sample({ apps, mode, vision, adaptive, observe }, signal) {
      const front = foreground();
      if (!front || !apps.includes(front.app)) {
        reset();
        return;
      }
      const app = front.app;
      if (mode === "app") {
        reset();
        return { app };
      }
      const key = keyFor(front);
      if (identity !== key) clearFrame();
      if (mode === "flash" && adaptive) {
        sampling ??= createSampling();
        sampling.focus(key, now());
      } else if (sampling) reset();
      const same = () => {
        const next = foreground();
        return next?.hwnd === front.hwnd && next.pid === front.pid && next.app === app;
      };
      if (mode === "live") return live.sample(front, key, observe === true, vision === true, same, signal);
      if (signal.aborted) return;
      if (mode === "flash" && vision !== true) return { app };
      if (sampling) {
        const decision = sampling.decide(key, now());
        if (!decision.capture) return { app, ...decision };
      }
      const frame = readFrame(front.hwnd, mode === "ocr" || mode === "flash");
      if (!same() || signal.aborted) {
        frame?.pixels.fill(0);
        reset();
        return;
      }
      // A protected surface may return a uniform bitmap instead of an error.
      // Compare shifted views in native code, without cloning any pixels.
      if (!frame || (sampling && frame.pixels.subarray(4).equals(frame.pixels.subarray(0, -4)))) {
        frame?.pixels.fill(0);
        clearFrame();
        if (sampling)
          return { app, unavailable: true, delay: sampling.missed(), warning: "画面不可用，仅统计应用" };
        return { app, warning: "画面不可用，仅统计应用" };
      }
      if (mode === "flash") {
        let png;
        try {
          const hash = createHash("sha256").update(frame.pixels).digest("hex");
          if (hash === fingerprint) return sampling ? { app, duplicate: true } : { app };
          if (sampling) {
            const seen = recent.get(key);
            if (seen?.hash === hash && now() - seen.at < 300000) return { app, duplicate: true };
          }
          png = toPNG(frame);
          if (signal.aborted || !same()) {
            reset();
            return;
          }
          if (!png.length || png.length > 1125000) return { app, warning: "画面过大或不可用，仅统计应用" };
          const changed = !!fingerprint;
          if (sampling) {
            sampling.sent(key);
            recent.delete(key);
            recent.set(key, { at: now(), hash });
            if (recent.size > 32) recent.delete(recent.keys().next().value);
          }
          identity = key;
          fingerprint = hash;
          return { app, changed, image: png.toString("base64") };
        } finally {
          frame.pixels.fill(0);
          png?.fill(0);
        }
      }
      const delta = diffFrame(previous, frame, { tileSize: 16 });
      const changed = !!previous && delta.kind !== "unchanged";
      previous?.pixels.fill(0);
      previous = frame;
      identity = key;
      if (mode === "ocr" && delta.kind !== "unchanged") {
        kind = undefined;
        try {
          const boxes = await scan(toPNG(frame), signal, "chi_sim+eng");
          if (signal.aborted || previous !== frame || !same()) {
            reset();
            return;
          }
          kind = classify(boxes);
        } catch {
          reset();
          if (!signal.aborted) return { app, changed, warning: "本地文字识别失败，仅统计应用" };
          return;
        }
      }
      return { app, changed, kind };
    },
  };
}

function openObserver(nativeImage) {
  const koffi = require("koffi");
  const { withFocus, subscribe } = require("./skydive-focus.cjs");
  const foreground = require("./open-skydive/foreground.cjs").openForeground(koffi);
  const observer = createObserver({
    foreground,
    readFrame: openClientReader(koffi),
    toPNG: ({ pixels, width, height }) => nativeImage.createFromBitmap(pixels, { width, height }).toPNG(),
  });
  return withFocus(observer, foreground, (fn) => subscribe(koffi, fn));
}
module.exports = { openClientReader, openObserver, createObserver, classify };
