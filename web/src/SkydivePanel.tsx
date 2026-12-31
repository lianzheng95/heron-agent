import { useEffect, useRef, useState } from "react";
import { updatePlugin } from "./api";
import "./styles/skydive.css";

type Rank = { name: string; seconds: number };
type Summary = {
  seconds: number;
  switches: number;
  changes: number;
  hours: number[];
  apps: Rank[];
  kinds: Rank[];
};
type Finding = { activity: string; name: string; days: string[]; observations: number };
type Plan = {
  notice: string;
  month: string;
  basis: string;
  limit: string;
  vision: number;
  summary: number;
  dailyCny: number;
  minutes: number;
};
export interface SkyView {
  plans?: { live: Plan; flash: Plan };
  fast: boolean;
  adaptive?: boolean;
  coverage?: { app: string; checks: number; frames: number; duplicate: number; unavailable: number }[];
  pending: Finding[];
  temporary: Finding[];
  today: string;
  earliest: string;
  day: string;
  cloud: {
    ready: boolean;
    unknown?: number;
    vision: number;
    summary: number;
    peakCny: number;
    lastMs?: number;
    notice?: string;
  };
  daily: Summary & {
    observations: { name: string; count: number }[];
    digest?: { focus: string; sequence: string[]; through: number };
    timeline: { period: string; top: Rank; seconds: number }[];
  };
  week: Summary;
  validDays: number;
  suggestions: { id: string; text: string; evidence: string; days: string[]; saved: boolean }[];
  history: Rank[];
  catalog: Record<string, [string, string]>;
  enabled: boolean;
  eligible: boolean;
  sharing: boolean;
  active: boolean;
  available: boolean;
  status: string;
  ocr: boolean;
  apps?: string[];
  mode?: string;
}

function duration(seconds: number) {
  if (seconds < 60) return seconds + " 秒";
  const m = Math.floor(seconds / 60);
  return (m >= 60 ? Math.floor(m / 60) + " 小时 " : "") + (m % 60) + " 分";
}

function Distribution({ rows, total }: { rows: Rank[]; total: number }) {
  return (
    <div className="sky-rank">
      {rows.map((item) => (
        <div key={item.name}>
          <span>{item.name}</span>
          <i>
            <b style={{ width: (item.seconds * 100) / Math.max(1, total) + "%" }} />
          </i>
          <span>{duration(item.seconds)}</span>
        </div>
      ))}
    </div>
  );
}

export function SkydivePanel({ board, refresh }: { board: string; refresh: () => Promise<void> }) {
  const bridge = window.heronDesktop?.skydive;
  const [view, setView] = useState<SkyView>();
  const [apps, setApps] = useState<string[]>([]);
  const [mode, setMode] = useState("app");
  const [day, setDay] = useState("");
  const [setup, setSetup] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const first = useRef(true);
  const revision = useRef(0);
  const working = useRef(false);

  async function call(action = "view", params: Record<string, unknown> = {}) {
    if (!bridge || working.current) return;
    const ticket = ++revision.current;
    if (action !== "view") {
      working.current = true;
      setBusy(true);
      setError("");
    }
    try {
      if (action === "enable") {
        await updatePlugin("skydive", { enabled: true });
        await refresh();
      }
      const result = await bridge({ action: action === "enable" ? "view" : action, board, day, ...params });
      if (!result || ticket !== revision.current) return;
      if (first.current || action === "start" || action === "clear") {
        setApps(result.apps ?? []);
        setMode(result.mode ?? "app");
        setSetup(!result.active && !result.history.length);
        first.current = false;
      }
      if (!view || action !== "view") setError("");
      setView(result);
    } catch (err) {
      if (ticket === revision.current) setError(err instanceof Error ? err.message : "无法读取桌面活动");
    } finally {
      if (action !== "view") {
        working.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    if (!bridge) return;
    void call();
    const timer = setInterval(() => void call(), 10000);
    return () => {
      clearInterval(timer);
      revision.current++;
    };
  }, [day, board, bridge]);
  if (!bridge)
    return (
      <div className="sky-panel">请在 Windows 版 Heron 中管理活动观察和本机记录。网页端无法启动观察。</div>
    );
  if (!view) return <div className="sky-panel">{error || "正在读取本机活动…"}</div>;
  const { daily, week, cloud } = view;
  const paid = mode === "live" || mode === "flash";
  const selected = paid ? view.plans?.[mode] : undefined;
  const running = view.mode === "live" || view.mode === "flash" ? view.plans?.[view.mode] : undefined;
  const peak = Math.max(1, ...daily.hours);
  const top = daily.kinds[0];
  const title = day && day !== view.today ? day : "今天";
  return (
    <section className="sky-panel" aria-label="活动画像">
      <header>
        <div>
          <div className={"sky-badge" + (view.active ? " live" : "")}>
            ● {view.status}
            {view.active && (view.fast ? " · 窗口事件已启用" : " · 定时采样")} ·{" "}
            {view.sharing ? "已授权读取汇总" : "工具共享关闭"}
          </div>
          <h2>
            {title} · {duration(daily.seconds)}
          </h2>
        </div>
        <div className="sky-actions">
          {view.active && (
            <button className="primary-btn small" disabled={busy} onClick={() => void call("pause")}>
              暂停观察
            </button>
          )}
          {!view.enabled ? (
            <button className="primary-btn small" disabled={busy} onClick={() => void call("enable")}>
              启用 Open Skydive
            </button>
          ) : (
            <button className="ghost-btn small" aria-expanded={setup} onClick={() => setSetup(!setup)}>
              {setup ? "收起设置" : view.active ? "观察范围" : "设置并开始"}
            </button>
          )}
        </div>
      </header>
      {error && (
        <div role="alert" onClick={() => setError("")}>
          {error}
        </div>
      )}
      {!view.enabled && <p>插件已关闭。启用插件后，还需选择应用并确认开始观察。</p>}
      {view.enabled && !view.eligible && <p>请在工作台的「设置」中勾选 Open Skydive。</p>}
      {!view.available && <p>采集需要 Windows 桌面端和可用的系统托盘。</p>}
      {setup && view.eligible && view.available && (
        <fieldset disabled={busy} className="sky-setup">
          <legend>仅观察所选前台应用 · 已选 {apps.length} 项</legend>
          <div className="sky-apps">
            {Object.entries(view.catalog).map(([key, [name]]) => (
              <label key={key} title={key}>
                <input
                  type="checkbox"
                  checked={apps.includes(key)}
                  onChange={(e) => setApps(e.target.checked ? [...apps, key] : apps.filter((a) => a !== key))}
                />
                {name}
              </label>
            ))}
          </div>
          <div className="sky-actions">
            <select aria-label="观察方式" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="app">仅统计应用与时段</option>
              <option value="delta">加上窗口画面变化</option>
              <option value="ocr" disabled={!view.ocr}>
                加上本地文字分类{view.ocr ? "" : "（缺少 Tesseract 中英文包）"}
              </option>
              <option value="live" disabled={!cloud.ready || !view.plans?.live}>
                DeepSeek 实时观察（高消费）{cloud.ready ? "" : " · 请配置官方连接"}
              </option>
              <option value="flash" disabled={!cloud.ready}>
                DeepSeek 低频识别与归纳（付费）{cloud.ready ? "" : " · 请配置官方连接"}
              </option>
            </select>
            <button
              className="primary-btn small"
              disabled={!apps.length || (paid && (!cloud.ready || !selected))}
              aria-describedby={selected ? "sky-price" : undefined}
              onClick={() => void call("start", { apps, mode })}
            >
              {mode === "live"
                ? "查看费用并确认开启"
                : mode === "flash"
                  ? "确认云端观察"
                  : view.active
                    ? "确认更新范围"
                    : "开始观察"}
            </button>
          </div>
          {selected && (
            <div
              key={mode}
              id="sky-price"
              className={"sky-price" + (mode === "live" ? " high" : "")}
              role="status"
            >
              <strong>
                {selected.notice} · {selected.month}
              </strong>
              <p>{selected.basis}</p>
              <p>{selected.limit}实际扣费以服务商账单为准。</p>
            </div>
          )}
          <p>
            按进程名匹配。确认后在本地记录所选应用的窗口切换，
            {mode === "live" ? "每秒检查一次画面" : "每 10 秒定时采样"}。空闲 2
            分钟、锁屏或休眠时自动跳过。关闭主窗口后继续，可在托盘暂停。
            {mode === "live" ? "重启或切换账户后需重新确认费用。" : "重启 Heron 自动恢复。"}
          </p>
          {selected ? (
            <p>
              {mode === "live"
                ? "同一窗口的变化帧在内存中最多保留 5 秒，每 5 秒最多上传一次，每次 1–2 张截图。"
                : "每 2 分钟最多上传 1 张截图。"}
              约每 {selected.minutes} 分钟归纳当天的活动标签。所选窗口的截图将发往 DeepSeek 官方
              deepseek-flash，可能包含密码或私密消息，请排除敏感应用。关闭汇总共享不会停止上传，请使用「暂停观察」。
            </p>
          ) : (
            mode !== "app" && (
              <p>
                会读取所选应用的前台窗口，可能包含敏感信息。画面{mode === "ocr" ? "和识别文字" : ""}
                只在本机内存处理。修改范围后需再次确认。
              </p>
            )
          )}
        </fieldset>
      )}
      {(running || cloud.vision + cloud.summary > 0) && (
        <div className="sky-cloud">
          <strong>DeepSeek Flash · 今日用量</strong>
          <span>
            识别 {cloud.vision}
            {running && "/" + running.vision} 次 · 归纳 {cloud.summary}
            {running && "/" + running.summary} 次 · 按高峰价估算 ¥{cloud.peakCny.toFixed(4)}
            {running && " / ¥" + running.dailyCny.toFixed(2)}（含预留）
            {cloud.lastMs ? " · 最近 " + cloud.lastMs + " 毫秒" : ""}
          </span>
          {running && (
            <span>
              {running.notice} · {running.month}（每天 8 小时，30 天）
            </span>
          )}
          {!!cloud.unknown && <span>今天有 {cloud.unknown} 次画面证据不足，未计入具体活动。</span>}
          {cloud.notice && <span role="status">{cloud.notice}</span>}
          {view.active &&
            running &&
            (view.mode === "live" || view.adaptive ? (
              <details>
                <summary>本次观察的画面覆盖情况</summary>
                <span>
                  按应用统计本机检查和取帧。未取帧可能是窗口停留过短、受到遮挡或尚未到上传时间。只有云端认出的活动可作为画像证据。
                </span>
                {view.coverage?.map((row) => (
                  <span key={row.app}>
                    {view.catalog[row.app]?.[0] ?? row.app} · 检查 {row.checks} 次 · 取帧 {row.frames} 次 ·
                    不可用 {row.unavailable} 次 · 重复 {row.duplicate} 次
                    {row.frames === 0 && row.checks >= 3 ? " · 暂无画面证据" : ""}
                  </span>
                ))}
                {!view.coverage?.length && <span>等待所选应用进入前台</span>}
              </details>
            ) : (
              <span>当前仅定时采样。旧授权需重新确认云端观察，窗口事件可用时才能补采。</span>
            ))}
        </div>
      )}
      <div className="sky-grid">
        <article>
          <div className="sky-actions">
            <strong>活动时段</strong>
            <input
              type="date"
              aria-label="回顾日期"
              min={view.earliest}
              max={view.today}
              disabled={busy}
              value={day || view.today}
              onChange={(e) => setDay(e.target.value)}
            />
            {day && (
              <button className="ghost-btn small" onClick={() => setDay("")}>
                回今天
              </button>
            )}
          </div>
          {top ? (
            <>
              <p>
                {title}记录最多的是{top.name}类应用，合计 {duration(top.seconds)}。切换 {daily.switches} 次。
                {daily.changes > 0 && <>检测到 {daily.changes} 次画面变化。</>}
              </p>
              <div className="sky-hours">
                {daily.hours.map((n, i) => (
                  <i
                    key={i}
                    title={i + " 时 · " + duration(n)}
                    style={{ height: Math.max(3, (n * 100) / peak) + "%", opacity: n ? 1 : 0.16 }}
                  />
                ))}
              </div>
              <div className="sky-axis">
                <span>0 时</span>
                <span>6 时</span>
                <span>12 时</span>
                <span>18 时</span>
                <span>24 时</span>
              </div>
              <div className="sky-timeline">
                {daily.timeline.map((slot) => (
                  <span key={slot.period} title={"时段合计 " + duration(slot.seconds)}>
                    {slot.period} · {slot.top.name} {duration(slot.top.seconds)}
                  </span>
                ))}
              </div>
              <Distribution rows={daily.apps} total={daily.seconds} />
            </>
          ) : (
            <p>{title}暂无记录。连续两次采到所选应用后开始计时。空白时段无法判断你在做什么。</p>
          )}
          {daily.observations.length > 0 && (
            <section className="sky-observations">
              <strong>{title}的画面样本</strong>
              <p>
                {daily.observations.map((o) => o.name + " " + o.count + " 次").join(" · ")}。次数不代表时长。
              </p>
              {daily.digest && (
                <>
                  <strong>
                    截至{" "}
                    {new Date(daily.digest.through).toLocaleTimeString("zh-CN", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}{" "}
                    · 主要活动为{daily.digest.focus}
                  </strong>
                  {daily.digest.sequence.length > 0 && <p>{daily.digest.sequence.join(" → ")}</p>}
                </>
              )}
            </section>
          )}
          {view.history.length > 0 && (
            <details>
              <summary>近 30 天 · 有记录的 {view.history.length} 天</summary>
              {view.history.map((row) => (
                <button className="ghost-btn small" key={row.name} onClick={() => setDay(row.name)}>
                  {row.name} · {duration(row.seconds)}
                </button>
              ))}
            </details>
          )}
        </article>
        <article>
          <strong>近七日画像 · {view.validDays} 个有效日</strong>
          <p>仅覆盖所选应用。单日满 20 分钟计入有效日。以下建议供本人核对，无法据此判断性格或工作效率。</p>
          <Distribution rows={week.kinds} total={week.seconds} />
          {view.temporary.length > 0 && (
            <section className="sky-observations">
              <strong>可能的临时任务</strong>
              <p>仅集中在一两天，暂不作为习惯。以下记录不会写入长期画像。</p>
              {view.temporary.map((item) => (
                <p key={item.activity}>
                  {item.name} · {item.observations} 次观测 · {item.days.join("、")}
                </p>
              ))}
            </section>
          )}
          {view.pending.length > 0 && (
            <details>
              <summary>证据不足的活动 · {view.pending.length} 项</summary>
              <p>天数或主要活动时段不足，继续观察，暂不建议记忆。</p>
              {view.pending.map((item) => (
                <p key={item.activity}>
                  {item.name} · {item.days.length} 天 · {item.observations} 次观测
                </p>
              ))}
            </details>
          )}
          {view.suggestions.length > 0 && <h3>待核对的习惯</h3>}
          {!view.suggestions.length && <p>习惯需在至少 3 个有效日出现，且占有效日的 60% 以上。</p>}
          {view.suggestions.map((s) => (
            <div className="sky-suggestion" key={s.id}>
              <strong>{s.text}</strong>
              <p>
                {s.evidence} {s.days.join("、")}
              </p>
              {s.saved ? (
                "已加入长期画像"
              ) : (
                <div className="sky-actions">
                  <button
                    className="primary-btn small"
                    disabled={busy || !view.eligible}
                    onClick={() => void call("save", { suggestion: s.id })}
                  >
                    确认并记住
                  </button>
                  <button
                    className="ghost-btn small"
                    disabled={busy || !view.eligible}
                    onClick={() => void call("dismiss", { suggestion: s.id })}
                  >
                    不再建议
                  </button>
                </div>
              )}
            </div>
          ))}
        </article>
      </div>
      <footer>
        <label>
          <input
            type="checkbox"
            checked={view.sharing}
            disabled={busy || (!view.sharing && !view.eligible)}
            onChange={(e) => void call("share", { value: e.target.checked })}
          />
          允许对话和任务读取汇总，可能发送至已配置的模型
        </label>
        <button className="ghost-btn small" disabled={busy} onClick={() => void call("clear")}>
          清除活动数据
        </button>
      </footer>
      <p>
        观察设置与近 30
        天统计由本机当前用户的活动画像工作台共用。清除后停止观察，已确认的画像请在长期记忆中管理。
      </p>
    </section>
  );
}
