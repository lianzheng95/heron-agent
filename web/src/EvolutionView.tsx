import { useCallback, useEffect, useMemo, useState } from "react";
import {
  approveEvolutionProposal,
  getEvolution,
  mergeEvolutionProposals,
  rejectEvolutionProposal,
  runEvolution,
} from "./api";
import type { EvolutionProposal, EvolutionProposalStatus, EvolutionRisk, EvolutionSnapshot } from "./types";

const STATUS_LABEL: Record<EvolutionProposalStatus, string> = {
  pending: "待决定",
  approved: "已通过",
  rejected: "已拒绝",
  conflict: "有冲突",
  superseded: "已被取代",
  failed: "失败",
};

const RISK_LABEL: Record<EvolutionRisk, string> = {
  low: "低风险",
  medium: "中风险",
  high: "高风险",
};

const POLL_MS = 4000;

function stamp(iso?: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function ProposalCard({
  proposal,
  selected,
  busy,
  conflicts,
  onSelect,
  onApprove,
  onReject,
}: {
  proposal: EvolutionProposal;
  selected: boolean;
  busy: boolean;
  conflicts?: string[];
  onSelect: (selected: boolean) => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const pending = proposal.status === "pending";
  const conflictList = conflicts?.length ? conflicts : proposal.conflicts ?? [];
  return (
    <article className={`evo-card ${proposal.status}`} aria-label={proposal.title}>
      <header className="evo-card-head">
        <input
          type="checkbox"
          className="evo-select"
          checked={selected}
          disabled={!pending || busy}
          aria-label={`选择提案 ${proposal.title}`}
          onChange={(event) => onSelect(event.target.checked)}
        />
        <div className="evo-title">
          <h3>{proposal.title}</h3>
          <div className="evo-meta">
            <span className={`evo-status ${proposal.status}`}>{STATUS_LABEL[proposal.status]}</span>
            <span className={`evo-risk ${proposal.risk}`}>{RISK_LABEL[proposal.risk]}</span>
            <span>{proposal.source.method}</span>
            {proposal.source.url && /^https?:\/\//i.test(proposal.source.url.trim()) ? (
              <a href={proposal.source.url.trim()} target="_blank" rel="noreferrer noopener">
                {proposal.source.title || proposal.source.url}
              </a>
            ) : (
              <span>{proposal.source.title}</span>
            )}
          </div>
        </div>
      </header>

      {proposal.summary && <p className="evo-summary">{proposal.summary}</p>}
      {proposal.rationale && <p className="evo-rationale">{proposal.rationale}</p>}

      <div className="evo-tests">
        <span className={proposal.tests.typecheck ? "ok" : "fail"}>
          类型检查{proposal.tests.typecheck ? "通过" : "未通过"}
        </span>
        <span className={proposal.tests.ok ? "ok" : "fail"}>
          测试 {proposal.tests.passed} 通过 / {proposal.tests.failed} 失败
        </span>
        {proposal.files.length > 0 && <span>{proposal.files.length} 个文件</span>}
        {proposal.commit && <span>提交 {proposal.commit.slice(0, 7)}</span>}
      </div>

      {proposal.files.length > 0 && <p className="evo-files">改动：{proposal.files.join("、")}</p>}
      {conflictList.length > 0 && (
        <div className="evo-conflict">合入冲突（{conflictList.length}）：{conflictList.join("、")}</div>
      )}

      {proposal.diff && (
        <details className="evo-diff-wrap">
          <summary>查看 diff（{proposal.diff.split("\n").length} 行）</summary>
          <pre className="evo-diff">{proposal.diff}</pre>
        </details>
      )}
      {proposal.tests.log && (
        <details className="evo-diff-wrap">
          <summary>测试日志</summary>
          <pre className="evo-diff evo-log">{proposal.tests.log}</pre>
        </details>
      )}

      <div className="evo-actions">
        {pending ? (
          <>
            <button className="primary-btn small" disabled={busy} onClick={onApprove}>
              合入
            </button>
            <button className="secondary-btn small" disabled={busy} onClick={onReject}>
              拒绝
            </button>
          </>
        ) : null}
        <span className="evo-branch">
          分支 {proposal.branch} · 基于 {proposal.baseCommit.slice(0, 7)} · {stamp(proposal.updatedAt)}
        </span>
      </div>
    </article>
  );
}

/**
 * Self-evolution page: the status of the always-on RSI loop and the proposals it
 * filed. Nothing lands without an explicit click — approve, reject, or select
 * several and merge them in one go.
 */
export function EvolutionView({ onOpenPlugins }: { onOpenPlugins: () => void }) {
  const [snapshot, setSnapshot] = useState<EvolutionSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<"" | "run" | "merge" | string>("");
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [conflicts, setConflicts] = useState<Record<string, string[]>>({});

  const load = useCallback(async () => {
    try {
      const next = await getEvolution();
      setSnapshot(next);
      setLoadError("");
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The loop runs server-side; this page only needs to notice new proposals.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const proposals = useMemo(
    () => [...(snapshot?.proposals ?? [])].sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    [snapshot],
  );
  const selectedIds = proposals.filter((proposal) => selected[proposal.id] && proposal.status === "pending").map((proposal) => proposal.id);

  const runNow = async () => {
    if (busy || snapshot?.status.running) return;
    setBusy("run");
    setActionError("");
    setNotice("");
    try {
      const status = await runEvolution();
      setSnapshot((current) => (current ? { ...current, status } : { status, proposals: [] }));
      setNotice("已开始一轮探索；完成后提案会出现在下面。");
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const approve = async (proposal: EvolutionProposal) => {
    if (busy) return;
    setBusy(proposal.id);
    setActionError("");
    setNotice("");
    try {
      const result = await approveEvolutionProposal(proposal.id);
      setSnapshot((current) =>
        current
          ? {
              ...current,
              proposals: current.proposals.map((item) => (item.id === proposal.id ? result.proposal : item)),
            }
          : current,
      );
      setSelected((current) => {
        if (!current[proposal.id]) return current;
        const next = { ...current };
        delete next[proposal.id];
        return next;
      });
      setConflicts((current) => {
        const next = { ...current };
        if (result.applied) delete next[proposal.id];
        else next[proposal.id] = result.conflicts?.length ? result.conflicts : ["合入时发现冲突。"];
        return next;
      });
      setNotice(result.applied ? `「${proposal.title}」已合入。` : `「${proposal.title}」没有合入：存在冲突。`);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const reject = async (proposal: EvolutionProposal) => {
    if (busy) return;
    setBusy(proposal.id);
    setActionError("");
    setNotice("");
    try {
      const next = await rejectEvolutionProposal(proposal.id);
      setSnapshot((current) =>
        current
          ? { ...current, proposals: current.proposals.map((item) => (item.id === proposal.id ? next : item)) }
          : current,
      );
      setSelected((current) => {
        if (!current[proposal.id]) return current;
        const copy = { ...current };
        delete copy[proposal.id];
        return copy;
      });
      setNotice(`已拒绝「${proposal.title}」。`);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const mergeSelected = async () => {
    if (busy || !selectedIds.length) return;
    setBusy("merge");
    setActionError("");
    setNotice("");
    try {
      const result = await mergeEvolutionProposals(selectedIds);
      const conflictMap: Record<string, string[]> = {};
      for (const item of result.conflicts) conflictMap[item.id] = item.conflicts;
      setConflicts(conflictMap);
      setSelected({});
      setNotice(
        `批量合入完成：${result.applied.length} 个已合入${result.conflicts.length ? `，${result.conflicts.length} 个有冲突` : ""}。`,
      );
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const status = snapshot?.status;
  const batchBusy = busy !== "";
  const displayError = actionError || loadError;

  return (
    <section className="workspace-view evolution-view">
      <header className="view-head">
        <div>
          <h1>自进化</h1>
          <p className="view-sub">
            常驻的自我改进循环：调研 training-free 的 RSI 方法，在隔离分支上实验，产出可审阅的提案；合入永远由你拍板。
          </p>
        </div>
        <div className="view-actions">
          <button
            className="primary-btn"
            disabled={batchBusy || loading || Boolean(status?.running)}
            onClick={() => void runNow()}
          >
            {busy === "run" || status?.running ? "探索中…" : "立即探索"}
          </button>
          <button className="secondary-btn" disabled={loading} onClick={() => void load()}>
            刷新
          </button>
        </div>
      </header>

      <p className="view-note">
        自进化是一个「常驻任务」插件，可以整体开关、调整探索间隔。去{" "}
        <button className="text-btn" onClick={onOpenPlugins}>
          插件
        </button>{" "}
        里的「自进化（RSI）」卡片调整。
      </p>

      {displayError && <div className="view-error" role="alert">{displayError}</div>}
      {notice && <div className="evo-notice">{notice}</div>}
      {!snapshot && loading && <p className="view-muted">正在读取自进化状态…</p>}

      {status && (
        <section className="evo-status-card" aria-label="自进化状态">
          <div className="evo-status-grid">
            <div>
              <span>循环</span>
              <strong className={status.enabled ? "on" : "off"}>{status.enabled ? (status.running ? "探索中" : "运行中") : "已关闭"}</strong>
            </div>
            <div>
              <span>上次运行</span>
              <strong>{stamp(status.lastRunAt)}</strong>
            </div>
            <div>
              <span>下次运行</span>
              <strong>{stamp(status.nextRunAt)}</strong>
            </div>
            <div>
              <span>待决定</span>
              <strong>{status.pending}</strong>
            </div>
            <div>
              <span>今日探索</span>
              <strong>{status.explorationsToday}</strong>
            </div>
            <div>
              <span>仓库</span>
              <strong title={status.repo}>
                {status.repo}
                {status.branch ? ` · ${status.branch}` : ""}
              </strong>
            </div>
          </div>
          {!status.enabled && (
            <p className="view-muted">循环当前关闭，不会再生成新提案；已有提案仍可审阅。</p>
          )}
          {status.lastError && <div className="config-error" role="alert">上次运行失败：{status.lastError}</div>}
        </section>
      )}

      <div className="evo-list-head">
        <h2>提案</h2>
        <div className="view-actions">
          {selectedIds.length > 0 && (
            <button className="primary-btn small" disabled={batchBusy} onClick={() => void mergeSelected()}>
              {busy === "merge" ? "合入中…" : `批量合入（${selectedIds.length}）`}
            </button>
          )}
        </div>
      </div>

      {snapshot && proposals.length === 0 && (
        <p className="view-muted">还没有提案。点「立即探索」开始一轮，或者先确认插件已启用。</p>
      )}

      <div className="evo-list">
        {proposals.map((proposal) => (
          <ProposalCard
            key={proposal.id}
            proposal={proposal}
            selected={Boolean(selected[proposal.id])}
            busy={batchBusy}
            conflicts={conflicts[proposal.id]}
            onSelect={(value) => setSelected((current) => ({ ...current, [proposal.id]: value }))}
            onApprove={() => void approve(proposal)}
            onReject={() => void reject(proposal)}
          />
        ))}
      </div>
    </section>
  );
}
