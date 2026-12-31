const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const isCloud = (mode) => mode === "live" || mode === "flash";
const { SETTLE } = require("./skydive-sampling.cjs");

function sendCommand(child, user, body) {
  return new Promise((resolve, reject) => {
    if (!child?.connected) return reject(Error("活动服务暂不可用"));
    const id = randomUUID();
    const timer = setTimeout(() => finish({ error: "活动服务超时" }), 5000);
    function finish(message) {
      clearTimeout(timer);
      child.off("message", receive);
      if (message.error) reject(Error(message.error));
      else resolve(message.result);
    }
    function receive(message) {
      if (message?.type === "heron:skydive" && message.id === id) finish(message);
    }
    child.on("message", receive);
    child.send({ type: "heron:skydive", id, user, body }, (err) => {
      if (err) finish({ error: "活动服务已断开" });
    });
  });
}

function ocrAvailable() {
  if (!process.env.ProgramFiles) return false;
  const dir = path.join(process.env.ProgramFiles, "Tesseract-OCR");
  return ["tesseract.exe", "tessdata/chi_sim.traineddata", "tessdata/eng.traineddata"].every((name) =>
    fs.existsSync(path.join(dir, name)),
  );
}

function createTracker({
  file,
  request,
  idle,
  createObserver,
  notify,
  confirm,
  available,
  hasOCR = ocrAvailable,
}) {
  let active,
    user,
    observer,
    job,
    unsubscribe,
    timer,
    followup,
    ready = false,
    adaptive = false,
    busy = false,
    run = randomUUID(),
    version = 0;
  let status = "未开启";
  const blocked = new Set();
  const coverage = new Map();
  function schedule(delay) {
    clearTimeout(followup);
    if (!ready || !delay) return;
    followup = setTimeout(() => {
      if (ready) void poll(true);
    }, Math.ceil(delay));
    followup.unref();
  }
  function announce(value) {
    if (isCloud(active?.mode)) value = "云端 · " + value;
    if (value === status) return;
    status = value;
    notify(status, !!active);
  }
  function reset() {
    ready = adaptive = false;
    clearTimeout(followup);
    run = randomUUID();
    job?.abort();
    const stop = unsubscribe;
    unsubscribe = undefined;
    stop?.();
    observer?.reset();
    observer = undefined;
  }
  function detach() {
    version++;
    clearInterval(timer);
    coverage.clear();
    reset();
    active = undefined;
    announce("未开启");
  }
  function attach(config) {
    detach();
    active = config;
    announce("等待采样");
    timer = setInterval(() => void poll(), config.mode === "live" ? 1000 : 10000);
    timer.unref();
    void poll();
  }
  function bind(name) {
    if (user === name) return;
    detach();
    user = name;
    if (!user || !available()) return;
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      if (saved.user === user && saved.mode !== "live" && saved.grant && Array.isArray(saved.apps))
        attach(saved);
    } catch {
      /* First run, paused or invalid consent. */
    }
  }
  async function pause() {
    const prev = active;
    detach();
    announce("已暂停");
    if (!prev) return;
    let invalidated = false;
    try {
      fs.writeFileSync(file, "{}");
      invalidated = true;
    } catch {
      /* revoke on server */
    }
    try {
      await request(prev.user, { action: "pause", grant: prev.grant });
    } catch {
      if (!invalidated) throw Error("已停止本次观察。无法保存暂停状态，请在插件中停用 Open Skydive");
    }
  }
  function hold(reason, on) {
    if (on) {
      blocked.add(reason);
      reset();
      if (active) announce("已锁屏或休眠");
    } else blocked.delete(reason);
  }
  function canRead() {
    if (!available() || blocked.size || idle()) {
      reset();
      announce(blocked.size ? "已锁屏或休眠" : "空闲或不可用");
      return false;
    }
    return true;
  }
  function transition(cfg, event) {
    if (cfg !== active || !canRead()) return;
    job?.abort();
    const app = cfg.apps.includes(event.app) ? event.app : undefined;
    const currentRun = run;
    if (!app) run = randomUUID();
    schedule(app ? SETTLE : 0);
    void request(cfg.user, {
      action: "transition",
      grant: cfg.grant,
      run: currentRun,
      app,
      window: event.window,
    })
      .then((result) => {
        if (!result.active && active === cfg) return pause();
      })
      .catch(() => {
        if (active === cfg) reset();
      });
  }
  async function poll(extra = false) {
    if (busy || !active) return;
    const cfg = active;
    busy = true;
    try {
      const gate = await request(cfg.user, {
        action: "gate",
        grant: cfg.grant,
        apps: cfg.apps,
        mode: cfg.mode,
        quote: cfg.quote,
      });
      if (cfg !== active) return;
      if (!gate.active) return await pause();
      if (!canRead()) return;
      job = new AbortController();
      const signal = job.signal;
      observer ??= createObserver();
      if (cfg.fast && gate.fast && observer.watch && !unsubscribe) {
        try {
          unsubscribe = observer.watch(
            cfg.apps,
            (event) => transition(cfg, event),
            () => cfg === active && canRead(),
          );
        } catch {
          /* poll-only fallback */
        }
      }
      const vision = isCloud(cfg.mode) && gate.vision === true;
      const live = cfg.mode === "live";
      adaptive = cfg.mode === "flash" && !!unsubscribe && cfg.adaptive === true && gate.adaptive === true;
      ready = adaptive && vision;
      if (!ready) {
        clearTimeout(followup);
        if (extra) return;
      }
      const sample = await observer.sample(
        { ...cfg, fast: !!unsubscribe, adaptive, vision, observe: live && gate.observe === true },
        signal,
      );
      if (signal.aborted || cfg !== active || !canRead()) return;
      if (!sample) {
        if (unsubscribe) {
          run = randomUUID();
          observer.reset();
        } else reset();
        announce("等待所选应用");
        return;
      }
      if ((adaptive || live) && cfg.apps.includes(sample.app)) {
        const counts = coverage.get(sample.app) ?? {
          app: sample.app,
          checks: 0,
          unavailable: 0,
          duplicate: 0,
          frames: 0,
        };
        counts.checks++;
        if (sample.warning) counts.unavailable++;
        if (sample.duplicate) counts.duplicate++;
        if (sample.image) {
          counts.frames++;
          ready = false;
          clearTimeout(followup);
        }
        coverage.set(sample.app, counts);
        if (sample.delay) schedule(sample.delay);
      }
      const result = await request(cfg.user, {
        action: "sample",
        grant: cfg.grant,
        run,
        app: sample.app,
        window: sample.window,
        kind: sample.kind,
        changed: sample.changed,
        ...(vision && sample.image ? { image: sample.image } : {}),
        ...(live && vision && sample.image && sample.previousImage
          ? { previousImage: sample.previousImage }
          : {}),
      });
      if (cfg !== active || signal.aborted) return;
      if (!result.active) return await pause();
      announce(gate.problem || sample.warning || (cfg.fast && !unsubscribe ? "观察中 · 仅定时采样" : "观察中"));
    } catch {
      if (cfg === active) {
        reset();
        announce("采样失败，稍后重试");
      }
    } finally {
      busy = false;
    }
  }

  let pending = false;
  async function command(input) {
    if (!user || !input || typeof input !== "object") throw Error("等待本机用户就绪");
    const { action, board, day, apps, mode, value, suggestion } = input;
    const owner = user,
      token = version;
    const check = () => {
      if (user !== owner || token !== version) throw Error("用户或授权已变更");
    };
    if (!["view", "pause", "start", "clear", "save", "dismiss", "share"].includes(action))
      throw Error("无权调用");
    if (action === "pause") await pause();
    else if (action !== "view") {
      if (pending) throw Error("正在处理上次操作");
      pending = true;
      try {
        if (action === "start") {
          if (!available()) throw Error("需要 Windows 桌面端及可用的系统托盘");
          if (
            !Array.isArray(apps) ||
            !apps.length ||
            apps.length > 64 ||
            apps.some((app) => typeof app !== "string" || !/^[a-z0-9-]+\.exe$/.test(app)) ||
            !["app", "delta", "ocr", "flash", "live"].includes(mode)
          )
            throw Error("请选择要观察的应用和方式");
          if (mode === "ocr" && !hasOCR()) throw Error("需要安装本地 Tesseract 及中英文语言包");
          const paid = isCloud(mode);
          // Read the quote from the backend, never from renderer input.
          const plan = paid ? (await request(owner, { action: "view", board })).plans?.[mode] : undefined;
          check();
          if (paid && !plan?.revision) throw Error("无法取得云端费用，请刷新后重试");
          const method = {
            live: "付费调用 DeepSeek 官方 deepseek-flash 实时识别与归纳",
            flash: "付费调用 DeepSeek 官方 deepseek-flash 进行画面识别与活动归纳",
            app: "仅识别应用名称",
            delta: "读取前台窗口画面并在内存比较变化",
            ocr: "读取前台窗口画面，本地比较变化并用 Tesseract 识别文字分类",
          }[mode];
          if (
            !(await confirm(
              paid ? plan.notice + " · " + plan.month + "，确认开启？" : "开启桌面活动观察？",
              (paid ? plan.basis + "\n" + plan.limit + "实际扣费以服务商账单为准。\n\n" : "") +
                owner +
                " · " +
                method +
                "。\n仅限以下应用（按进程名）\n" +
                apps.join("、") +
                (paid
                  ? "\n\n所选窗口截图将发送给 DeepSeek，可能包含密码、聊天记录或商业机密，未经自动遮挡。关闭汇总共享不会停止上传。约每 " +
                    plan.minutes +
                    " 分钟发送当天活动标签、小时与次数。"
                  : "") +
                (mode === "live"
                  ? "\n\n每秒在本地查看前台窗口，短暂保留同一窗口的变化帧。每 5 秒最多发送一次，每次 1–2 张原图细节截图。"
                  : mode === "flash"
                    ? "\n\n每 10 秒检查，窗口稳定后可补采。每 2 分钟最多上传 1 张原图细节截图。"
                    : "\n\n每 10 秒采样，另在本地记录所选应用的前台窗口切换，不额外截图。") +
                (mode === "live" ? "最小化后继续，重启或切换账户后需重新确认。" : "最小化和重启后继续。") +
                "本机保留 30 天聚合统计，画面和识别原文不落盘。可从托盘暂停。",
              mode === "live",
            ))
          )
            return;
          check();
          reset();
          const flags = {
            fast: true,
            adaptive: mode === "flash",
            ...(mode === "live" ? { quote: plan.revision } : {}),
          };
          const { grant } = await request(owner, { action, board, apps, mode, ...flags });
          check();
          const config = { user: owner, grant, apps, mode, ...flags };
          fs.writeFileSync(file, mode === "live" ? "{}" : JSON.stringify(config), { mode: 0o600 });
          attach(config);
        } else {
          const selection =
            action === "save"
              ? (await request(owner, { action: "view", board })).suggestions.find(
                  (item) => item.id === suggestion,
                )
              : null;
          if (action === "save" && !selection) throw Error("建议已过期，请刷新");
          const prompt =
            action === "clear"
              ? [
                  "清除本用户全部桌面活动？",
                  "停止观察、关闭汇总共享并删除本机统计和建议。保留当日费用计数，已发往云端的数据无法撤回。已确认的长期记忆、聊天记录和历史备份需另行管理。",
                ]
              : action === "share" && value
                ? [
                    "允许 Heron 工具读取活动汇总？",
                    "可调用这些工具的自由任务、工作台和后台任务可将汇总传给所配置的模型。",
                  ]
                : action === "save"
                  ? [
                      "确认加入长期画像？",
                      selection.text +
                        "\n" +
                        selection.evidence +
                        "\n确认后写入 USER.md，后续对话可能将该条习惯提供给所配置的模型。",
                    ]
                  : null;
          if (prompt && !(await confirm(...prompt))) return;
          check();
          if (action === "clear") await pause();
          if (user !== owner) throw Error("当前用户已变更");
          await request(owner, { action, board, value, suggestion });
        }
      } finally {
        pending = false;
      }
    }
    const result = await request(owner, { action: "view", board, day });
    if (owner !== user) throw Error("当前用户已变更");
    return {
      ...result,
      active: !!active,
      status,
      apps: active?.apps,
      mode: active?.mode,
      fast: !!unsubscribe,
      adaptive,
      coverage: adaptive || active?.mode === "live" ? [...coverage.values()] : [],
      ocr: hasOCR(),
      available: available(),
    };
  }
  return {
    bind,
    poll,
    command,
    pause,
    hold,
    detach,
    get status() {
      return status;
    },
    get active() {
      return !!active;
    },
  };
}

module.exports = { sendCommand, createTracker, ocrAvailable };
