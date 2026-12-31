import { useEffect, useMemo, useState } from "react";
import { getEvents, routeEvents, request } from "./api";
import { Markdown } from "./Markdown";
import type { EventRecord, Monitor, Source, Task } from "./types";
import type { MonitorSubTab } from "./Sidebar";

type WaitingItem={id:string;subject:string;category:string;title:string};
function WaitingRequests(){
  const [items,setItems]=useState<WaitingItem[]>([]);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const reload=()=>request<{requests:WaitingItem[]}>("/api/interactions").then(r=>setItems(r.requests));
  useEffect(()=>{void reload().catch(()=>{});},[]);
  const respond=async(id:string,action:string)=>{
    setBusy(true);
    try{
      const r=await request<{resumed:boolean}>("/api/interactions/"+id,{method:"POST",body:JSON.stringify({action})});
      setNotice(action==="decline"?"已取消此任务":action==="approve_cart"?"已允许 24 小时内按此价格和数量加购一次，等待下次执行。":r.resumed?"已继续，请查看原会话或任务":"已验证，其他条件仍需处理");
    }catch(e){setNotice(e instanceof Error?e.message:"暂时无法继续");}
    finally{await reload().catch(()=>{});setBusy(false);}
  };
  return <>{notice && <p role="status">{notice}</p>}{[...new Set(items.map(i=>i.subject))].map(subject=><section key={subject}>
    <strong>{subject} · 等待你处理 {items.filter(i=>i.subject===subject).length} 项</strong>
    <p>请先在插件设置中完成连接或扫码。无需在对话中粘贴密钥。</p>
    {items.filter(i=>i.subject===subject).map(i=><div key={i.id}>
      <p>{i.title}</p>
      <button disabled={busy} onClick={()=>void respond(i.id,i.category==="approval"?"approve_cart":"verify")}>{i.category==="approval"?"仅允许一次加购，不付款":"检查并继续"}</button>
      <button disabled={busy} onClick={()=>void respond(i.id,"decline")}>取消任务</button>
    </div>)}
  </section>)}</>;
}
function safeExternalUrl(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  return trimmed && /^https?:\/\//i.test(trimmed) ? trimmed : undefined;
}

function timeLabel(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

function statusWord(status: Task["status"]): string {
  return ({ queued: "排队", running: "处理中", waiting_user: "需要你", done: "已完成", cancelled: "已跳过", failed: "失败" })[status];
}
const EVENT_STATUS: Record<EventRecord["status"], string> = {
  new: "等待处理",
  routed: "已分派",
  ignored: "未匹配",
};

/** Inbox: everything the sources produced, whether or not a monitor wanted it. */
export function InboxWorkspace({
  monitors,
  sources,
  monitorId,
  initialEventId,
  embedded = false,
  onOpenMonitor,
  onChanged,
}: {
  monitors: Monitor[];
  sources: Source[];
  monitorId?: string;
  initialEventId?: string;
  embedded?: boolean;
  onOpenMonitor?: (id: string, tab?: MonitorSubTab) => void;
  onChanged: () => void;
}) {
  const PAGE_SIZE = 10;
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<EventRecord | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | EventRecord["status"]>("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [checked, setChecked] = useState<string[]>([]);
  const [targetId, setTargetId] = useState<string>(monitors.find((monitor) => monitor.enabled)?.id ?? monitors[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  const effectiveSourceFilter =
    sourceFilter !== "all" && sources.some((source) => source.id === sourceFilter) ? sourceFilter : "all";

  const effectiveTargetId = useMemo(() => {
    if (targetId && monitors.some((monitor) => monitor.id === targetId)) return targetId;
    return monitors.find((monitor) => monitor.enabled)?.id ?? monitors[0]?.id ?? "";
  }, [monitors, targetId]);

  useEffect(() => {
    if (effectiveTargetId !== targetId) setTargetId(effectiveTargetId);
  }, [effectiveTargetId, targetId]);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void getEvents({
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        status: statusFilter === "all" ? undefined : statusFilter,
        sourceId: effectiveSourceFilter === "all" ? undefined : effectiveSourceFilter,
        monitorId,
      })
        .then((result) => {
          if (cancelled) return;
          setError("");
          setEvents(result.events);
          setTotal(result.total);
          setSelected((current) => {
            if (current) return result.events.find((item) => item.id === current.id) ?? null;
            if (initialEventId) return result.events.find((item) => item.id === initialEventId) ?? null;
            return null;
          });
        })
        .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    };
    load();
    const timer = window.setInterval(load, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [page, statusFilter, effectiveSourceFilter, monitorId, initialEventId, reloadTick]);

  useEffect(() => {
    setChecked([]);
  }, [page, statusFilter, effectiveSourceFilter, monitorId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const toggleChecked = (id: string) =>
    setChecked((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));

  const allVisibleChecked = events.length > 0 && events.every((event) => checked.includes(event.id));
  const toggleAll = () => setChecked(allVisibleChecked ? [] : events.map((event) => event.id));

  const handOff = async () => {
    if (!checked.length || !effectiveTargetId) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await routeEvents(checked, effectiveTargetId);
      const monitor = monitors.find((item) => item.id === effectiveTargetId);
      setNotice({
        text: `已交给「${monitor?.name ?? effectiveTargetId}」：新增 ${result.created} 条${result.skipped ? `，跳过 ${result.skipped} 条重复` : ""}。`,
        error: false,
      });
      setChecked([]);
      setReloadTick((tick) => tick + 1);
      onChanged();
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={embedded ? "inbox-embedded" : "workspace-view inbox-view"}>
      {!embedded && <header className="view-head">
        <div>
          <h1>{monitorId ? `收件箱 · ${monitors.find((item) => item.id === monitorId)?.name ?? ""}` : "收件箱"}</h1>
        </div>
      </header>}

      {!monitorId && <WaitingRequests />}
      <div className="inbox-toolbar">
        <div className="inbox-chips">
          {([
            { id: "all", label: "全部" },
            { id: "new", label: "未处理" },
            { id: "routed", label: "已分派" },
            { id: "ignored", label: "未匹配" },
          ] as const).map((chip) => (
            <button
              key={chip.id}
              className={`filter-chip ${statusFilter === chip.id ? "active" : ""}`}
              onClick={() => {
                setStatusFilter(chip.id as never);
                setPage(0);
              }}
            >
              {chip.label}
            </button>
          ))}
        </div>
        <label>
          来源
          <select
            value={effectiveSourceFilter}
            onChange={(event) => {
              setSourceFilter(event.target.value);
              setPage(0);
            }}
          >
            <option value="all">全部</option>
            {sources.map((source) => (
              <option key={source.id} value={source.id}>{source.name}</option>
            ))}
          </select>
        </label>
        <span className="view-muted">共 {total} 条</span>
        {checked.length > 0 && (
          <div className="inbox-bulk">
            <span>已选 {checked.length} 条</span>
            <select value={effectiveTargetId} onChange={(event) => setTargetId(event.target.value)} aria-label="交给哪个关注任务">
              {monitors.map((monitor) => (
                <option key={monitor.id} value={monitor.id}>
                  {monitor.name}{monitor.enabled ? "" : "（已暂停）"}
                </option>
              ))}
            </select>
            <button className="primary-btn small" onClick={() => void handOff()} disabled={busy || !effectiveTargetId || monitors.length === 0}>
              交给它处理
            </button>
            <button className="ghost-btn small" onClick={() => setChecked([])} disabled={busy}>清除</button>
          </div>
        )}
      </div>

      {notice && <div className={`view-notice ${notice.error ? "error" : ""}`}>{notice.text}</div>}
      {error && <div className="view-error">{error}</div>}
      {monitors.length === 0 && <div className="view-note">还没有关注任务，可先在对话里创建。</div>}

      <div className="inbox-body">
        <div className="inbox-list">
          {events.length > 0 && (
            <label className="inbox-selectall">
              <input type="checkbox" checked={allVisibleChecked} onChange={toggleAll} />
              全选本页 {events.length} 条
            </label>
          )}
          {total === 0 && <p className="view-muted">还没有收到任何内容。</p>}
          {total > 0 && events.length === 0 && <p className="view-muted">这一页没有内容，返回上一页看看。</p>}
          {events.map((event) => (
            <div key={event.id} className={`inbox-row ${selected?.id === event.id ? "active" : ""}`}>
              <input
                type="checkbox"
                className="inbox-check"
                checked={checked.includes(event.id)}
                onChange={() => toggleChecked(event.id)}
                aria-label={`选择 ${event.title}`}
              />
              <button className="inbox-open" onClick={() => setSelected(event)}>
                <span className={`thread-status ${event.status}`}>{EVENT_STATUS[event.status]}</span>
                <span className="inbox-title">{event.title}</span>
                <span className="inbox-time">{timeLabel(event.receivedAt)}</span>
              </button>
            </div>
          ))}
          {pageCount > 1 && (
            <div className="inbox-pagination">
              <button className="ghost-btn small" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>
                上一页
              </button>
              <span className="view-muted">第 {page + 1} / {pageCount} 页 · 共 {total} 条</span>
              <button
                className="ghost-btn small"
                disabled={page >= pageCount - 1}
                onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}
              >
                下一页
              </button>
            </div>
          )}
        </div>
        <div className={`inbox-detail ${selected ? "is-open" : ""}`} role="dialog" aria-label="收件箱详情">
          {selected && (
            <>
              <div className="inbox-detail-head">
                <span className="view-muted">单条详情</span>
                <button className="icon-btn" onClick={() => setSelected(null)} aria-label="关闭详情">
                  ×
                </button>
              </div>
              <h2>{selected.title}</h2>
              <p className="view-muted">
                {EVENT_STATUS[selected.status]} · {timeLabel(selected.receivedAt)} · 来源{" "}
                {sources.find((source) => source.id === selected.sourceId)?.name ?? selected.sourceId}
                {selected.routedCount > 0 ? ` · 已分派给 ${selected.routedCount} 个关注任务` : ""}
              </p>
              {selected.abstract && (
                <div className="inbox-abstract">
                  <Markdown text={selected.abstract} />
                </div>
              )}
              <p className="view-note">
                {selected.status === "ignored"
                  ? "未交给关注任务，可勾选后手动分派。"
                  : selected.status === "new"
                    ? "等待分派。"
                    : "已进入关注任务队列。"}
              </p>
              {selected.routedTasks && selected.routedTasks.length > 0 && (
                <div className="inbox-downstream">
                  <div className="inbox-downstream-head">下游处理结果</div>
                  <div className="provenance-bar">
                    {selected.routedTasks.map((ref) => (
                      <button
                        key={ref.taskId}
                        type="button"
                        className="prov-chip prov-monitor"
                        disabled={!ref.monitorId || !onOpenMonitor}
                        onClick={() => ref.monitorId && onOpenMonitor?.(ref.monitorId, "results")}
                      >
                        任务：{ref.monitorName ?? ref.monitorId ?? "独立任务"} · {statusWord(ref.status)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {safeExternalUrl(selected.url) && (
                <a className="primary-btn small" href={safeExternalUrl(selected.url)} target="_blank" rel="noreferrer noopener">
                  打开原文
                </a>
              )}
              </>
          )}
        </div>
      </div>
    </section>
  );
}

