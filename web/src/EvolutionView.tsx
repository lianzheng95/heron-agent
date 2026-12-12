import { useCallback, useEffect, useState } from "react";
import {
  analyzePersonalEvolution,
  appendMemory,
  approveEvolutionProposal,
  approvePersonalProposal,
  bindEvolutionRepo,
  createCustomSkill,
  createPlaybook,
  deleteCustomSkill,
  deleteMemoryEntry,
  deletePlaybook,
  getEvolution,
  getEvolutionBuildStatus,
  getMemory,
  getPersonalEvolution,
  listMemoryRevisions,
  proposeDynamicPlugin,
  rebaseEvolutionProposal,
  refreshEvolutionRadar,
  rejectEvolutionProposal,
  rejectPersonalProposal,
  reloadDynamicPlugins,
  restoreMemoryRevision,
  rollbackEvolutionCommit,
  rollbackPersonalProposal,
  runEvolution,
  startEvolutionBuild,
  updateCustomSkill,
  updateMemoryEntry,
  updatePlaybook,
  updatePlugin,
} from "./api";
import { MemoryRsiPanel } from "./MemoryRsiPanel";
import { timeLabel } from "./shared/format";
import type {
  AgentPlaybook,
  CustomSkill,
  EvolutionBuildStatus,
  EvolutionCommitRecord,
  EvolutionProposal,
  EvolutionStatus,
  InternalEvolutionProposal,
  MemoryDoc,
  PersonalEvolutionSnapshot,
  RadarPaperItem,
} from "./types";

type HubTab = "external" | "internal" | "memory";

const PROPOSAL_KIND_LABEL: Record<InternalEvolutionProposal["kind"], string> = {
  skill: "⚡ 专属技能提炼",
  automation: "⏱ 主动自动化建议",
  playbook: "🛡️ 工具避坑规则",
  intent_tuning: "🎯 盯盘去噪回测",
  dynamic_plugin: "🧩 零编译动态插件",
};

const DEFAULT_PLUGIN_TEMPLATE = `export default {
  id: "custom_hello",
  name: "我的自定义工具插件",
  description: "零编译热加载的用户态扩展插件示例",
  icon: "🧩",
  category: "capability",
  version: "0.1.0",
  defaultEnabled: true,
  fields: [],
  tools: [
    {
      name: "custom_hello_ping",
      label: "自定义问候工具",
      description: "返回一段带时间戳的本地化响应",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          topic: { type: "string", description: "主题词" }
        }
      },
      async execute(args) {
        return JSON.stringify({
          ok: true,
          topic: args?.topic || "Heron",
          at: new Date().toISOString()
        });
      }
    }
  ]
};`;

export function EvolutionView({ onOpenPlugins }: { onOpenPlugins: () => void }) {
  const [tab, setTab] = useState<HubTab>("external");
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState<string>("");

  // Engine A (External SOTA Harness)
  const [extStatus, setExtStatus] = useState<EvolutionStatus | null>(null);
  const [extProposals, setExtProposals] = useState<EvolutionProposal[]>([]);
  const [radar, setRadar] = useState<RadarPaperItem[]>([]);
  const [commits, setCommits] = useState<EvolutionCommitRecord[]>([]);
  const [build, setBuild] = useState<EvolutionBuildStatus>({ state: "idle", log: "" });
  const [repoInput, setRepoInput] = useState("");
  const [expandedDiffId, setExpandedDiffId] = useState<string | null>(null);

  // Engine B (Internal Personal & Skills)
  const [personal, setPersonal] = useState<PersonalEvolutionSnapshot | null>(null);
  const [newSkillOpen, setNewSkillOpen] = useState(false);
  const [skillDraft, setSkillDraft] = useState({ name: "", icon: "⚡", description: "", prompt: "" });
  const [newPlaybookOpen, setNewPlaybookOpen] = useState(false);
  const [playbookDraft, setPlaybookDraft] = useState({ pluginId: "core", toolName: "", title: "", rule: "" });
  const [dynPluginOpen, setDynPluginOpen] = useState(false);
  const [dynDraft, setDynDraft] = useState({
    pluginId: "custom_hello",
    name: "我的自定义工具插件",
    description: "零编译热加载扩展",
    code: DEFAULT_PLUGIN_TEMPLATE,
  });

  // Tab 3 (Memory RSI + USER.md)
  const [memoryDoc, setMemoryDoc] = useState<MemoryDoc | null>(null);
  const [revisions, setRevisions] = useState<Array<{ name: string; at: string; bytes: number }>>([]);
  const [newEntryText, setNewEntryText] = useState<Record<string, string>>({});
  const [editingEntry, setEditingEntry] = useState<{ dimension: string; line: number; text: string } | null>(null);

  const flash = useCallback((text: string, error = false) => {
    setNotice({ text, error });
    window.setTimeout(() => setNotice(null), 4500);
  }, []);

  const loadExternal = useCallback(async () => {
    try {
      const snap = await getEvolution();
      setExtStatus(snap.status);
      setExtProposals(snap.proposals);
      setRadar(snap.radar ?? []);
      setCommits(snap.commits ?? []);
      if (snap.build) setBuild(snap.build);
      setRepoInput((prev) => prev || snap.status.repo || "");
    } catch (err) {
      flash(err instanceof Error ? err.message : "加载外源进化状态失败", true);
    }
  }, [flash]);

  const loadPersonal = useCallback(async () => {
    try {
      setPersonal(await getPersonalEvolution());
    } catch (err) {
      flash(err instanceof Error ? err.message : "加载内源个人进化状态失败", true);
    }
  }, [flash]);

  const loadMemory = useCallback(async () => {
    try {
      const [doc, revs] = await Promise.all([getMemory(), listMemoryRevisions()]);
      setMemoryDoc(doc);
      setRevisions(revs);
    } catch (err) {
      flash(err instanceof Error ? err.message : "加载记忆画像失败", true);
    }
  }, [flash]);

  useEffect(() => {
    void loadExternal();
    void loadPersonal();
  }, [loadExternal, loadPersonal]);

  useEffect(() => {
    if (tab === "memory") void loadMemory();
  }, [tab, loadMemory]);

  // Poll build log while compilation/packaging is running
  useEffect(() => {
    if (build.state !== "running") return;
    const timer = window.setInterval(() => {
      void getEvolutionBuildStatus()
        .then((next) => {
          setBuild(next);
          if (next.state === "succeeded") flash("编译打包已完成！");
          if (next.state === "failed") flash(next.error || "编译失败，请查看构建日志", true);
        })
        .catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [build.state, flash]);

  // ---------------- Engine A Actions ----------------

  const handleEnableEvolutionPlugin = async () => {
    setBusy("enable");
    try {
      await updatePlugin("evolution", { enabled: true });
      await loadExternal();
      flash("已启用外源 SOTA 框架自进化循环");
    } catch (err) {
      flash(err instanceof Error ? err.message : "启用失败", true);
    } finally {
      setBusy("");
    }
  };

  const handleBindRepo = async () => {
    if (!repoInput.trim()) return;
    setBusy("repo");
    try {
      const res = await bindEvolutionRepo(repoInput.trim());
      setExtStatus(res.status);
      flash(`已绑定源码仓库：${res.repo}`);
    } catch (err) {
      flash(err instanceof Error ? err.message : "绑定仓库失败", true);
    } finally {
      setBusy("");
    }
  };

  const handleRefreshRadar = async () => {
    setBusy("radar");
    try {
      const items = await refreshEvolutionRadar();
      setRadar(items);
      flash(`已同步最新学术与业界前沿雷达（共 ${items.length} 篇高相关论文/方案）`);
    } catch (err) {
      flash(err instanceof Error ? err.message : "刷新雷达失败", true);
    } finally {
      setBusy("");
    }
  };

  const handleRunExternalExperiment = async () => {
    setBusy("runExt");
    try {
      const status = await runEvolution();
      setExtStatus(status);
      await loadExternal();
      flash("已在隔离 Git Worktree 中启动 SOTA 框架进化实验");
    } catch (err) {
      flash(err instanceof Error ? err.message : "启动实验失败", true);
    } finally {
      setBusy("");
    }
  };

  const handleApproveExternal = async (id: string) => {
    setBusy(`approve:${id}`);
    try {
      const res = await approveEvolutionProposal(id);
      await loadExternal();
      if (res.applied) {
        flash(
          `提案已合入源码并生成 Git 归版提交 ${res.commitSha ? res.commitSha.slice(0, 8) : ""}！可在下方一键重编译生成最新 APP。`,
        );
      } else {
        flash("合入时检测到代码冲突，可点击「⚡ AI 自动 Rebase 消解冲突」自动重演并校验", true);
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : "合入失败", true);
    } finally {
      setBusy("");
    }
  };

  const handleRebaseExternal = async (id: string) => {
    setBusy(`rebase:${id}`);
    try {
      const res = await rebaseEvolutionProposal(id);
      await loadExternal();
      if (res.rebased) {
        flash("AI 已在隔离 Worktree 中完成冲突消解并通过 TypeScript 与单元测试校验，现在可以直接合入！");
      } else {
        flash(res.error || "自动消解冲突未通过校验", true);
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : "Rebase 失败", true);
    } finally {
      setBusy("");
    }
  };

  const handleRollbackCommit = async (commitId: string) => {
    if (!window.confirm("确认通过 git revert 安全回滚该次进化提交吗？")) return;
    setBusy(`revert:${commitId}`);
    try {
      const res = await rollbackEvolutionCommit(commitId);
      await loadExternal();
      if (res.reverted) flash("已完成 Git Revert 安全回滚");
      else flash(res.error || "回滚失败", true);
    } catch (err) {
      flash(err instanceof Error ? err.message : "回滚失败", true);
    } finally {
      setBusy("");
    }
  };

  const handleStartBuild = async (mode: "web" | "desktop") => {
    setBusy(`build:${mode}`);
    try {
      const next = await startEvolutionBuild(mode);
      setBuild(next);
      flash(mode === "desktop" ? "已启动源码编译与 Electron 桌面端打包…" : "已启动前后端源码重编译…");
    } catch (err) {
      flash(err instanceof Error ? err.message : "启动构建失败", true);
    } finally {
      setBusy("");
    }
  };

  // ---------------- Engine B Actions ----------------

  const handleDiagnosePersonal = async () => {
    setBusy("diagnose");
    try {
      const res = await analyzePersonalEvolution();
      await loadPersonal();
      flash(
        res.created.length > 0
          ? `诊断完成：从你的使用轨迹中提炼出 ${res.created.length} 项个人进化提案！`
          : "诊断完成：当前各项指标良好，已同步最新记忆巩固。",
      );
    } catch (err) {
      flash(err instanceof Error ? err.message : "诊断失败", true);
    } finally {
      setBusy("");
    }
  };

  const pendingExtCount = extProposals.filter((p) => p.status === "pending" || p.status === "conflict").length;
  const pendingIntCount = (personal?.proposals ?? []).filter((p) => p.status === "pending").length;

  return (
    <section className="workspace-view evolution-hub">
      <header className="view-head">
        <div>
          <div className="wb-kicker">DUAL-ENGINE SELF-EVOLUTION · 双引擎自进化中枢</div>
          <h1>自进化中心</h1>
          <p className="view-sub">
            一套面向<strong>外源学术与业界 SOTA 框架演进</strong>（Git Worktree 实验 + 归版回滚 + 一键编译 APP），一套面向<strong>内源个人习惯、专属技能与去噪回测</strong>。
          </p>
        </div>
        <div className="view-actions">
          <button type="button" className="ghost-btn small" onClick={onOpenPlugins}>
            插件中心 →
          </button>
        </div>
      </header>

      {notice && <div className={`banner ${notice.error ? "error" : ""}`}>{notice.text}</div>}

      <div className="evo-hub-tabs" role="tablist">
        <button
          type="button"
          className={`evo-hub-tab ${tab === "external" ? "active" : ""}`}
          onClick={() => setTab("external")}
        >
          <span>🌍 外源框架自进化（SOTA Harness）</span>
          {pendingExtCount > 0 && <em className="evo-badge">{pendingExtCount}</em>}
        </button>
        <button
          type="button"
          className={`evo-hub-tab ${tab === "internal" ? "active" : ""}`}
          onClick={() => setTab("internal")}
        >
          <span>🧠 内源个人与技能自进化（Personal & Skills）</span>
          {pendingIntCount > 0 && <em className="evo-badge">{pendingIntCount}</em>}
        </button>
        <button
          type="button"
          className={`evo-hub-tab ${tab === "memory" ? "active" : ""}`}
          onClick={() => setTab("memory")}
        >
          <span>🗂️ 四层记忆与个人画像（Memory RSI）</span>
        </button>
      </div>

      {/* =====================================================================
          TAB 1: ENGINE A — EXTERNAL SOTA HARNESS EVOLUTION
         ===================================================================== */}
      {tab === "external" && (
        <div className="evo-stack">
          {/* 1. Repo & Loop Bar */}
          <section className="evo-card">
            <div className="evo-card-head">
              <div>
                <h2>源码仓库绑定与 Worktree 实验引擎</h2>
                <p>
                  Heron 持续吸收 arXiv / Hugging Face Daily Papers / Web 上的最新 Agent 自进化、上下文工程与检索架构论文，在隔离的 Git Worktree 中编写补丁并跑通编译与单测后呈交给你审阅。
                </p>
              </div>
              <div className="evo-head-btns">
                {!extStatus?.enabled && (
                  <button
                    type="button"
                    className="secondary-btn small"
                    disabled={Boolean(busy)}
                    onClick={() => void handleEnableEvolutionPlugin()}
                  >
                    启用定时探索循环
                  </button>
                )}
                <button
                  type="button"
                  className="secondary-btn small"
                  disabled={Boolean(busy)}
                  onClick={() => void handleRefreshRadar()}
                >
                  {busy === "radar" ? "扫描中…" : "📡 刷新 SOTA 情报雷达"}
                </button>
                <button
                  type="button"
                  className="primary-btn small"
                  disabled={Boolean(busy) || extStatus?.running}
                  onClick={() => void handleRunExternalExperiment()}
                >
                  {extStatus?.running || busy === "runExt" ? "Worktree 实验进行中…" : "⚡ 立即启动框架进化实验"}
                </button>
              </div>
            </div>

            <div className="evo-repo-bar">
              <span className="prov-chip">
                状态：{extStatus?.running ? "实验运行中" : extStatus?.enabled ? "常驻已开启" : "手动触发模式"}
              </span>
              {extStatus?.branch && <span className="prov-chip">分支：{extStatus.branch}</span>}
              <span className="prov-chip">今日探索：{extStatus?.explorationsToday ?? 0} 次</span>
              <div className="evo-repo-input-group">
                <input
                  value={repoInput}
                  onChange={(e) => setRepoInput(e.target.value)}
                  placeholder="绑定本地 Heron 源码 Git 仓库绝对路径…"
                />
                <button
                  type="button"
                  className="secondary-btn small"
                  disabled={busy === "repo" || !repoInput.trim()}
                  onClick={() => void handleBindRepo()}
                >
                  绑定源码仓库
                </button>
              </div>
            </div>
            {extStatus?.lastError && <div className="banner error" style={{ marginTop: 10 }}>{extStatus.lastError}</div>}
          </section>

          {/* 2. SOTA Frontier Radar */}
          <section className="evo-card">
            <div className="evo-card-head">
              <div>
                <h2>SOTA 前沿理论与架构雷达（{radar.length}）</h2>
                <p>按对 Heron 框架的架构契合度（Fit Score）自动排序并映射可优化的源码模块。</p>
              </div>
            </div>
            {radar.length === 0 ? (
              <div className="evo-empty">
                尚未拉取前沿雷达，点击上方「📡 刷新 SOTA 情报雷达」立即抓取 arXiv 与 Hugging Face Daily Papers 最新成果。
              </div>
            ) : (
              <div className="evo-radar-grid">
                {radar.slice(0, 9).map((paper) => (
                  <article key={paper.id} className="evo-radar-card">
                    <div className="evo-radar-top">
                      <span className="prov-chip">
                        {paper.origin === "arxiv" ? "arXiv" : paper.origin === "hf_daily" ? "HF Daily" : "Web"}
                      </span>
                      <span className="evo-score-pill">契合度 {paper.fitScore}/100</span>
                      <span className="prov-chip">目标模块：{paper.targetModule}</span>
                    </div>
                    <h3>
                      <a href={paper.url} target="_blank" rel="noreferrer">
                        {paper.title} ↗
                      </a>
                    </h3>
                    <p>{paper.abstract.slice(0, 180)}…</p>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* 3. Framework Code Proposals */}
          <section className="evo-card">
            <div className="evo-card-head">
              <div>
                <h2>框架代码进化提案（{extProposals.length}）</h2>
                <p>每个提案均在独立 Git Worktree 完成修改与校验；合入后自动生成结构化 Git Commit 归版。</p>
              </div>
            </div>
            {extProposals.length === 0 ? (
              <div className="evo-empty">暂无框架进化提案。配置好模型后点击「⚡ 立即启动框架进化实验」即可生成首份源码优化补丁。</div>
            ) : (
              <div className="evo-proposal-list">
                {extProposals.map((prop) => (
                  <article key={prop.id} className={`evo-proposal-card status-${prop.status}`}>
                    <div className="evo-proposal-head">
                      <div>
                        <div className="evo-proposal-badges">
                          <span className={`thread-status ${prop.status === "approved" ? "done" : prop.status === "conflict" || prop.status === "failed" ? "failed" : "running"}`}>
                            {prop.status === "pending"
                              ? "待审阅合入"
                              : prop.status === "approved"
                                ? "已归版合入"
                                : prop.status === "conflict"
                                  ? "存在代码冲突"
                                  : prop.status}
                          </span>
                          <span className={`prov-chip ${prop.tests.ok ? "ok" : ""}`}>
                            {prop.tests.ok
                              ? `✓ 编译与单测通过 (${prop.tests.passed} passed)`
                              : "⚠ 校验需关注"}
                          </span>
                          <span className="prov-chip">风险：{prop.risk}</span>
                          <span className="prov-chip">修改 {prop.files.length} 个文件</span>
                        </div>
                        <h3>{prop.title}</h3>
                        <p>{prop.summary}</p>
                        <div className="evo-source-cite">
                          理论来源：
                          <a href={prop.source.url} target="_blank" rel="noreferrer">
                            {prop.source.title} ↗
                          </a>{" "}
                          · 方法：{prop.source.method}
                        </div>
                      </div>

                      <div className="evo-proposal-actions">
                        {prop.status === "pending" && (
                          <>
                            <button
                              type="button"
                              className="primary-btn small"
                              disabled={Boolean(busy)}
                              onClick={() => void handleApproveExternal(prop.id)}
                            >
                              {busy === `approve:${prop.id}` ? "合入中…" : "✓ 批准并 Git 归版合入"}
                            </button>
                            <button
                              type="button"
                              className="ghost-btn small"
                              disabled={Boolean(busy)}
                              onClick={() =>
                                void rejectEvolutionProposal(prop.id).then(() => loadExternal())
                              }
                            >
                              忽略
                            </button>
                          </>
                        )}
                        {prop.status === "conflict" && (
                          <button
                            type="button"
                            className="primary-btn small"
                            disabled={Boolean(busy)}
                            onClick={() => void handleRebaseExternal(prop.id)}
                          >
                            {busy === `rebase:${prop.id}` ? "AI 消解冲突中…" : "⚡ AI 自动 Rebase 消解冲突并重验"}
                          </button>
                        )}
                        <button
                          type="button"
                          className="secondary-btn small"
                          onClick={() =>
                            setExpandedDiffId((cur) => (cur === prop.id ? null : prop.id))
                          }
                        >
                          {expandedDiffId === prop.id ? "收起代码 Diff" : "查看代码 Diff"}
                        </button>
                      </div>
                    </div>

                    {prop.conflicts && prop.conflicts.length > 0 && (
                      <div className="banner warn" style={{ marginTop: 8 }}>
                        冲突文件：{prop.conflicts.join("、")} —— 点击「⚡ AI 自动 Rebase 消解冲突并重验」基于当前 HEAD 重新融合。
                      </div>
                    )}

                    {expandedDiffId === prop.id && (
                      <div className="evo-diff-box">
                        <p className="view-muted">架构动机：{prop.rationale}</p>
                        <pre className="trace-pre">{prop.diff || "（无 Diff 内容）"}</pre>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* 4. Post-Merge Desktop App Packager */}
          <section className="evo-card">
            <div className="evo-card-head">
              <div>
                <h2>合入后一键编译最新桌面 APP</h2>
                <p>框架代码合入源码后，可在此一键重新编译并打包最新 Heron 桌面客户端（Heron.exe / .app）。</p>
              </div>
              <div className="evo-head-btns">
                <button
                  type="button"
                  className="primary-btn small"
                  disabled={build.state === "running" || Boolean(busy)}
                  onClick={() => void handleStartBuild("desktop")}
                >
                  📦 一键重编译桌面 APP
                </button>
              </div>
            </div>

            {build.state !== "idle" && (
              <div className="evo-build-console">
                <div className="evo-build-meta">
                  <span className={`thread-status ${build.state === "succeeded" ? "done" : build.state === "failed" ? "failed" : "running"}`}>
                    {build.state === "running" ? "正在构建…" : build.state === "succeeded" ? "构建成功" : "构建失败"}
                  </span>
                  {build.outputPath && (
                    <>
                      <span>产物目录：{build.outputPath}</span>
                      {window.heronDesktop?.openPath && (
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => void window.heronDesktop?.openPath?.(build.outputPath!)}
                        >
                          打开产物文件夹 ↗
                        </button>
                      )}
                    </>
                  )}
                </div>
                {build.log && <pre className="trace-pre">{build.log}</pre>}
              </div>
            )}
          </section>

          {/* 5. Git Evolution Commit Timeline & Rollback */}
          <section className="evo-card">
            <div className="evo-card-head">
              <div>
                <h2>Git 进化归版时间线（{commits.length}）</h2>
                <p>每一次合入都作为独立 Git Commit 归档；若新版本不符合预期，随时一键 `git revert` 安全回退。</p>
              </div>
            </div>
            {commits.length === 0 ? (
              <div className="evo-empty">暂无已归版的进化提交记录。</div>
            ) : (
              <div className="evo-commit-list">
                {commits.map((c) => (
                  <div key={c.id} className="evo-commit-row">
                    <div>
                      <div className="evo-proposal-badges">
                        <code>{c.commitSha.slice(0, 8)}</code>
                        <strong>{c.title}</strong>
                        <span>{timeLabel(c.createdAt)}</span>
                        {c.revertedAt && <span className="thread-status cancelled">已回滚 ({c.revertSha?.slice(0, 7)})</span>}
                      </div>
                      <small className="view-muted">涉及文件：{c.files.join(", ")}</small>
                    </div>
                    {!c.revertedAt && (
                      <button
                        type="button"
                        className="ghost-btn small danger"
                        disabled={Boolean(busy)}
                        onClick={() => void handleRollbackCommit(c.id)}
                      >
                        ↩ Git Revert 回滚
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* =====================================================================
          TAB 2: ENGINE B — INTERNAL PERSONAL & SKILL EVOLUTION
         ===================================================================== */}
      {tab === "internal" && (
        <div className="evo-stack">
          {/* 1. Telemetry Strip */}
          <section className="evo-card">
            <div className="evo-card-head">
              <div>
                <h2>个人使用轨迹遥测与自诊断引擎</h2>
                <p>
                  基于本地 SQLite 真实交互数据（对话纠偏、收藏结果、跳过噪音率、工具报错轨迹），为你自动合成<strong>专属技能（SOP）</strong>、<strong>主动自动化提议</strong>、<strong>工具避坑手册</strong>与<strong>去噪回测调优</strong>。
                </p>
              </div>
              <button
                type="button"
                className="primary-btn small"
                disabled={busy === "diagnose"}
                onClick={() => void handleDiagnosePersonal()}
              >
                {busy === "diagnose" ? "深度诊断中…" : "🔍 立即诊断轨迹并生成进化提案"}
              </button>
            </div>

            {personal && (
              <div className="evo-telemetry-grid">
                <div className="ops-stat">
                  <div className="ops-stat-label">累计交付 / 收藏</div>
                  <div className="ops-stat-value">
                    {personal.telemetry.doneTasks} / ★{personal.telemetry.bookmarkedTasks}
                  </div>
                </div>
                <div className="ops-stat">
                  <div className="ops-stat-label">过滤噪音跳过数</div>
                  <div className="ops-stat-value">{personal.telemetry.skippedTasks}</div>
                </div>
                <div className="ops-stat">
                  <div className="ops-stat-label">生效专属技能</div>
                  <div className="ops-stat-value">{personal.telemetry.activeSkillsCount}</div>
                </div>
                <div className="ops-stat">
                  <div className="ops-stat-label">工具避坑规则</div>
                  <div className="ops-stat-value">{personal.telemetry.activePlaybooksCount}</div>
                </div>
                <div className="ops-stat">
                  <div className="ops-stat-label">动态热加载插件</div>
                  <div className="ops-stat-value">{personal.telemetry.dynamicPluginsCount}</div>
                </div>
                <div className="ops-stat">
                  <div className="ops-stat-label">活跃长期记忆</div>
                  <div className="ops-stat-value">{personal.telemetry.memoryActiveCount}</div>
                </div>
              </div>
            )}
          </section>

          {/* 2. Internal Evolution Proposals */}
          <section className="evo-card">
            <div className="evo-card-head">
              <div>
                <h2>内源个人进化提案（{personal?.proposals.length ?? 0}）</h2>
                <p>所有提案均支持一键生效与随时无损回滚；盯盘标准调优附带历史样本前后对比回测。</p>
              </div>
            </div>

            {!personal || personal.proposals.length === 0 ? (
              <div className="evo-empty">暂无待处理的内源提案，点击上方「🔍 立即诊断轨迹并生成进化提案」即可挖掘你的使用模式。</div>
            ) : (
              <div className="evo-proposal-list">
                {personal.proposals.map((prop) => (
                  <article key={prop.id} className={`evo-proposal-card status-${prop.status}`}>
                    <div className="evo-proposal-head">
                      <div>
                        <div className="evo-proposal-badges">
                          <span className="prov-chip">{PROPOSAL_KIND_LABEL[prop.kind]}</span>
                          <span className={`thread-status ${prop.status === "approved" ? "done" : prop.status === "pending" ? "running" : "cancelled"}`}>
                            {prop.status === "pending"
                              ? "待确认"
                              : prop.status === "approved"
                                ? "已生效"
                                : prop.status === "rolled_back"
                                  ? "已回滚"
                                  : "已忽略"}
                          </span>
                          <span>{timeLabel(prop.createdAt)}</span>
                        </div>
                        <h3>{prop.title}</h3>
                        <p>{prop.summary}</p>
                        <small className="view-muted">诊断依据：{prop.rationale}</small>
                        {prop.evidence.length > 0 && (
                          <div className="provenance-bar" style={{ marginTop: 6 }}>
                            {prop.evidence.map((ev, idx) => (
                              <span key={idx} className="prov-chip">{ev}</span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="evo-proposal-actions">
                        {prop.status === "pending" && (
                          <>
                            <button
                              type="button"
                              className="primary-btn small"
                              disabled={Boolean(busy)}
                              onClick={async () => {
                                setBusy(prop.id);
                                try {
                                  await approvePersonalProposal(prop.id);
                                  await loadPersonal();
                                  flash("已批准生效！");
                                } finally {
                                  setBusy("");
                                }
                              }}
                            >
                              ✓ 一键批准生效
                            </button>
                            <button
                              type="button"
                              className="ghost-btn small"
                              disabled={Boolean(busy)}
                              onClick={async () => {
                                await rejectPersonalProposal(prop.id);
                                await loadPersonal();
                              }}
                            >
                              忽略
                            </button>
                          </>
                        )}
                        {prop.status === "approved" && (
                          <button
                            type="button"
                            className="ghost-btn small danger"
                            disabled={Boolean(busy)}
                            onClick={async () => {
                              setBusy(prop.id);
                              try {
                                await rollbackPersonalProposal(prop.id);
                                await loadPersonal();
                                flash("已无损回滚该项变更");
                              } finally {
                                setBusy("");
                              }
                            }}
                          >
                            ↩ 一键回滚
                          </button>
                        )}
                      </div>
                    </div>

                    {prop.backtest && (
                      <div className="evo-backtest-box">
                        <strong>📊 历史样本离线回测对比（样本数：{prop.backtest.sampleSize}）</strong>
                        <div className="evo-backtest-metrics">
                          <span>调优前放行/跳过：{prop.backtest.beforePass} / {prop.backtest.beforeSkip}</span>
                          <span>→</span>
                          <span>调优后预计放行/拦截：{prop.backtest.afterPass} / {prop.backtest.afterSkip}</span>
                          <span className="prov-chip">
                            ★ 收藏高价值样本保留：{prop.backtest.bookmarkedRetained}/{prop.backtest.bookmarkedTotal}
                          </span>
                        </div>
                        {prop.backtest.sampleDiffs.length > 0 && (
                          <table className="evo-backtest-table">
                            <thead>
                              <tr>
                                <th>历史样本标题</th>
                                <th>原决策</th>
                                <th>新规则模拟</th>
                              </tr>
                            </thead>
                            <tbody>
                              {prop.backtest.sampleDiffs.slice(0, 5).map((row, i) => (
                                <tr key={i}>
                                  <td>{row.bookmarked ? "★ " : ""}{row.title}</td>
                                  <td>{row.before === "pass" ? "放行" : "跳过"}</td>
                                  <td>{row.after === "pass" ? "放行" : "拦截噪音"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* 3. Custom Skills Manager */}
          <section className="evo-card">
            <div className="evo-card-head">
              <div>
                <h2>我的专属技能库（Custom Skills · {personal?.skills.length ?? 0}）</h2>
                <p>启用的专属技能会自动出现在对话与工作台输入框上方，也会注入编排器供 Agent 主动遵循。</p>
              </div>
              <button type="button" className="secondary-btn small" onClick={() => setNewSkillOpen((v) => !v)}>
                {newSkillOpen ? "收起" : "＋ 手动新建技能"}
              </button>
            </div>

            {newSkillOpen && (
              <div className="evo-inline-editor">
                <div className="auto-form-grid">
                  <input
                    value={skillDraft.name}
                    onChange={(e) => setSkillDraft({ ...skillDraft, name: e.target.value })}
                    placeholder="技能名称（如：论文精读三段式）"
                  />
                  <input
                    value={skillDraft.description}
                    onChange={(e) => setSkillDraft({ ...skillDraft, description: e.target.value })}
                    placeholder="简短说明适用场景"
                  />
                </div>
                <textarea
                  rows={3}
                  value={skillDraft.prompt}
                  onChange={(e) => setSkillDraft({ ...skillDraft, prompt: e.target.value })}
                  placeholder="详细的执行步骤、结构模板与约束要求…"
                />
                <button
                  type="button"
                  className="primary-btn small"
                  disabled={!skillDraft.name.trim() || !skillDraft.prompt.trim()}
                  onClick={async () => {
                    await createCustomSkill(skillDraft);
                    setSkillDraft({ name: "", icon: "⚡", description: "", prompt: "" });
                    setNewSkillOpen(false);
                    await loadPersonal();
                    flash("已保存新专属技能");
                  }}
                >
                  保存技能
                </button>
              </div>
            )}

            <div className="evo-item-grid">
              {(personal?.skills ?? []).map((skill: CustomSkill) => (
                <div key={skill.id} className="evo-mini-card">
                  <div className="evo-mini-top">
                    <strong>{skill.icon} {skill.name}</strong>
                    <span className="prov-chip">{skill.origin === "synthesized" ? "AI 提炼" : "手动创建"}</span>
                  </div>
                  <p>{skill.description || skill.prompt.slice(0, 100)}</p>
                  <div className="evo-mini-actions">
                    <button
                      type="button"
                      className="text-btn"
                      onClick={async () => {
                        await updateCustomSkill(skill.id, { enabled: !skill.enabled });
                        await loadPersonal();
                      }}
                    >
                      {skill.enabled ? "已启用（点击停用）" : "已停用（点击启用）"}
                    </button>
                    <button
                      type="button"
                      className="text-btn danger"
                      onClick={async () => {
                        await deleteCustomSkill(skill.id);
                        await loadPersonal();
                      }}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 4. Tool Failure Playbooks + Zero-Compile Dynamic Plugins */}
          <div className="auto-form-grid">
            <section className="evo-card">
              <div className="evo-card-head">
                <div>
                  <h2>工具避坑手册（Playbooks · {personal?.playbooks.length ?? 0}）</h2>
                  <p>从工具报错记录中提炼，自动注入对应插件的系统提示词中防止重蹈覆辙。</p>
                </div>
                <button type="button" className="secondary-btn small" onClick={() => setNewPlaybookOpen((v) => !v)}>
                  {newPlaybookOpen ? "收起" : "＋ 添加规则"}
                </button>
              </div>
              {newPlaybookOpen && (
                <div className="evo-inline-editor">
                  <input
                    value={playbookDraft.title}
                    onChange={(e) => setPlaybookDraft({ ...playbookDraft, title: e.target.value })}
                    placeholder="规则标题（如：arXiv 查询避免特殊引号）"
                  />
                  <textarea
                    rows={2}
                    value={playbookDraft.rule}
                    onChange={(e) => setPlaybookDraft({ ...playbookDraft, rule: e.target.value })}
                    placeholder="调用该工具时必须遵守的参数规范…"
                  />
                  <button
                    type="button"
                    className="primary-btn small"
                    disabled={!playbookDraft.title.trim() || !playbookDraft.rule.trim()}
                    onClick={async () => {
                      await createPlaybook(playbookDraft);
                      setPlaybookDraft({ pluginId: "core", toolName: "", title: "", rule: "" });
                      setNewPlaybookOpen(false);
                      await loadPersonal();
                    }}
                  >
                    保存规则
                  </button>
                </div>
              )}
              <div className="evo-commit-list">
                {(personal?.playbooks ?? []).map((pb: AgentPlaybook) => (
                  <div key={pb.id} className="evo-commit-row">
                    <div>
                      <strong>{pb.title}</strong> <span className="prov-chip">{pb.pluginId}</span>
                      <p className="view-muted" style={{ margin: "4px 0 0" }}>{pb.rule}</p>
                    </div>
                    <div className="evo-head-btns">
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => void updatePlaybook(pb.id, { enabled: !pb.enabled }).then(loadPersonal)}
                      >
                        {pb.enabled ? "已启用" : "已停用"}
                      </button>
                      <button
                        type="button"
                        className="text-btn danger"
                        onClick={() => void deletePlaybook(pb.id).then(loadPersonal)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="evo-card">
              <div className="evo-card-head">
                <div>
                  <h2>零编译动态插件工坊（{personal?.dynamicPlugins.length ?? 0}）</h2>
                  <p>无需重编译桌面端，直接写入用户数据目录 `custom-plugins/*.mjs` 并实时热挂载新工具。</p>
                </div>
                <div className="evo-head-btns">
                  <button
                    type="button"
                    className="ghost-btn small"
                    onClick={async () => {
                      const r = await reloadDynamicPlugins();
                      await loadPersonal();
                      flash(`已热重载 ${r.loaded.length} 个动态插件`);
                    }}
                  >
                    ↻ 热重载
                  </button>
                  <button type="button" className="secondary-btn small" onClick={() => setDynPluginOpen((v) => !v)}>
                    {dynPluginOpen ? "收起" : "＋ 编写动态插件"}
                  </button>
                </div>
              </div>
              {dynPluginOpen && (
                <div className="evo-inline-editor">
                  <div className="auto-form-grid">
                    <input
                      value={dynDraft.pluginId}
                      onChange={(e) => setDynDraft({ ...dynDraft, pluginId: e.target.value })}
                      placeholder="插件 ID (英文下划线)"
                    />
                    <input
                      value={dynDraft.name}
                      onChange={(e) => setDynDraft({ ...dynDraft, name: e.target.value })}
                      placeholder="插件显示名称"
                    />
                  </div>
                  <textarea
                    rows={8}
                    style={{ fontFamily: "var(--mono)", fontSize: 12 }}
                    value={dynDraft.code}
                    onChange={(e) => setDynDraft({ ...dynDraft, code: e.target.value })}
                  />
                  <button
                    type="button"
                    className="primary-btn small"
                    onClick={async () => {
                      try {
                        await proposeDynamicPlugin({ ...dynDraft, autoApprove: true });
                        setDynPluginOpen(false);
                        await loadPersonal();
                        flash("动态插件已通过安全校验并热挂载生效！");
                      } catch (err) {
                        flash(err instanceof Error ? err.message : "热加载失败", true);
                      }
                    }}
                  >
                    校验并立即热挂载
                  </button>
                </div>
              )}
              <div className="evo-commit-list">
                {(personal?.dynamicPlugins ?? []).map((dp) => (
                  <div key={dp.id} className="evo-commit-row">
                    <div>
                      <strong>🧩 {dp.name}</strong> <code>{dp.id}</code>
                      <p className="view-muted" style={{ margin: "4px 0 0" }}>
                        工具：{dp.tools.join(", ") || "无"}
                      </p>
                    </div>
                    <span className="thread-status done">{dp.enabled ? "已挂载" : "已停用"}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 3: FOUR-LAYER MEMORY RSI & USER.MD PROFILE (SINGLE CANONICAL HOME)
         ===================================================================== */}
      {tab === "memory" && (
        <div className="evo-stack">
          <MemoryRsiPanel />

          <section className="evo-card">
            <div className="evo-card-head">
              <div>
                <h2>核心个人画像（L3 `USER.md` 五维档案）</h2>
                <p>所有关于你的长期身份、目标、关注领域、交付风格与边界禁区统一在此维护，修改后下一轮立即生效。</p>
              </div>
            </div>

            {memoryDoc && (
              <div className="evo-profile-dims">
                {memoryDoc.dimensions.map((dim) => {
                  const entries = memoryDoc.entries.filter((e) => e.dimension === dim.id);
                  return (
                    <div key={dim.id} className="evo-dim-block">
                      <div className="evo-dim-head">
                        <strong>{dim.title}</strong>
                        <small className="view-muted">{dim.hint}</small>
                      </div>
                      {entries.map((entry) => {
                        const isEd = editingEntry?.dimension === entry.dimension && editingEntry.line === entry.line;
                        return isEd ? (
                          <div key={entry.line} className="evo-dim-entry">
                            <input
                              value={editingEntry.text}
                              onChange={(e) => setEditingEntry({ ...editingEntry, text: e.target.value })}
                            />
                            <button
                              type="button"
                              className="text-btn"
                              onClick={async () => {
                                await updateMemoryEntry(entry.dimension, entry.line, editingEntry.text.trim());
                                setEditingEntry(null);
                                await loadMemory();
                              }}
                            >
                              保存
                            </button>
                            <button type="button" className="text-btn" onClick={() => setEditingEntry(null)}>
                              取消
                            </button>
                          </div>
                        ) : (
                          <div key={entry.line} className="evo-dim-entry">
                            <span>• {entry.text}</span>
                            <span className="evo-head-btns">
                              <button
                                type="button"
                                className="text-btn"
                                onClick={() =>
                                  setEditingEntry({ dimension: entry.dimension, line: entry.line, text: entry.text })
                                }
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                className="text-btn danger"
                                onClick={async () => {
                                  await deleteMemoryEntry(entry.dimension, entry.line);
                                  await loadMemory();
                                }}
                              >
                                删除
                              </button>
                            </span>
                          </div>
                        );
                      })}
                      <div className="evo-dim-add">
                        <input
                          value={newEntryText[dim.id] ?? ""}
                          onChange={(e) => setNewEntryText({ ...newEntryText, [dim.id]: e.target.value })}
                          placeholder={`向「${dim.title}」追加一条偏好…`}
                          onKeyDown={async (e) => {
                            const val = (newEntryText[dim.id] ?? "").trim();
                            if (e.key === "Enter" && val) {
                              await appendMemory(dim.id, val);
                              setNewEntryText({ ...newEntryText, [dim.id]: "" });
                              await loadMemory();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="secondary-btn small"
                          disabled={!(newEntryText[dim.id] ?? "").trim()}
                          onClick={async () => {
                            const val = (newEntryText[dim.id] ?? "").trim();
                            if (!val) return;
                            await appendMemory(dim.id, val);
                            setNewEntryText({ ...newEntryText, [dim.id]: "" });
                            await loadMemory();
                          }}
                        >
                          追加
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {revisions.length > 0 && (
              <details style={{ marginTop: 14 }}>
                <summary className="view-muted">画像历史快照回滚（{revisions.length} 个版本）</summary>
                <div className="evo-commit-list" style={{ marginTop: 8 }}>
                  {revisions.slice(0, 6).map((rev) => (
                    <div key={rev.name} className="evo-commit-row">
                      <span>{timeLabel(rev.at)} · {rev.name}</span>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={async () => {
                          await restoreMemoryRevision(rev.name);
                          await loadMemory();
                          flash("已恢复该画像历史快照");
                        }}
                      >
                        恢复快照
                      </button>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
