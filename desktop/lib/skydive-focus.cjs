// EVENT_SYSTEM_FOREGROUND only. The Electron main thread owns the Windows
// message loop. Never inspect a window in the native callback or keep its HWND
// beyond dispatch. Unhook before releasing the registered callback slot.
let prototype;
function subscribe(koffi, onChange) {
  const lib = koffi.load("user32.dll");
  prototype ??= koffi.proto(
    "void __stdcall HeronFocusProc(uintptr_t, uint32_t, uintptr_t, int32_t, int32_t, uint32_t, uint32_t)",
  );
  const install = lib.func(
    "uintptr_t __stdcall SetWinEventHook(uint32_t, uint32_t, uintptr_t, HeronFocusProc *, uint32_t, uint32_t, uint32_t)",
  );
  const remove = lib.func("int __stdcall UnhookWinEvent(uintptr_t)");
  let live = true;
  const cb = koffi.register((_hook, event, hwnd) => {
    if (live && event === 3)
      setImmediate(() => {
        if (live) onChange(hwnd);
      });
  }, koffi.pointer(prototype));
  let handle;
  try {
    handle = install(3, 3, 0, cb, 0, 0, 0);
    if (!handle) throw Error("foreground hook unavailable");
  } catch (error) {
    koffi.unregister(cb);
    throw error;
  }
  return () => {
    if (!live) return;
    live = false;
    if (remove(handle)) koffi.unregister(cb);
  };
}

// Window identity stays in memory. Send only a session-local counter, so two
// authorized windows of the same process can still count as a switch.
function withFocus(observer, foreground, listen) {
  let serial = 0,
    last;
  const tag = (front) => {
    if (!front) {
      last = undefined;
      return;
    }
    if (front.hwnd !== last?.hwnd || front.pid !== last.pid || front.app !== last.app) serial++;
    last = front;
    return serial;
  };
  return {
    reset() {
      observer.reset();
      last = undefined;
    },
    watch(apps, emit, allowed = () => true) {
      return listen((hwnd) => {
        if (!allowed()) return;
        try {
          const front = foreground();
          if (front && front.hwnd !== hwnd) return;
          if (!front || !apps.includes(front.app)) {
            if (last) {
              tag(null);
              observer.reset();
              emit({});
            }
            return;
          }
          const old = serial;
          const window = tag(front);
          if (window !== old) {
            if (observer.focus) observer.focus(front);
            else observer.reset();
            emit({ app: front.app, window });
          }
        } catch {
          tag(null);
          observer.reset();
          emit({});
        }
      });
    },
    async sample(cfg, signal) {
      const guarded = cfg.mode === "live" || (cfg.adaptive && cfg.vision);
      const before = guarded ? foreground() : undefined;
      const sample = await observer.sample(cfg, signal);
      if ((!cfg.fast && cfg.mode !== "live") || signal.aborted || !sample) return sample;
      const front = foreground();
      if (
        !front ||
        sample.app !== front.app ||
        (guarded &&
          (!before || front.hwnd !== before.hwnd || front.pid !== before.pid || front.app !== before.app))
      ) {
        observer.reset();
        tag(null);
        return;
      }
      return cfg.fast ? { ...sample, window: tag(front) } : sample;
    },
  };
}
module.exports = { subscribe, withFocus };
