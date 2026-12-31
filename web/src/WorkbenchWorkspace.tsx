import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { addRssSource, applyTemplate, getChatMessages, streamChat } from "./api";
import { SkydivePanel } from "./SkydivePanel";
import { ConversationSurface } from "./ConversationSurface";
import { nextTurnSuggestion } from "./ChatPanel";
import { Markdown } from "./Markdown";
import {
  createWorkbench,
  createWorkbenchArtifact,
  deleteWorkbench,
  deleteWorkbenchArtifact,
  downloadWorkbenchArtifact,
  duplicateWorkbench,
  getWorkbench,
  getWorkbenchArtifact,
  getWorkbenchCatalog,
  listWorkbenches,
  updateWorkbench,
} from "./workbench-api";
import type { ChatEntityRef, ChatMessage, ChatToolTrace, CustomSkill } from "./types";
import type {
  ArtifactPreview,
  ArtifactSpec,
  ArtifactTable,
  Workbench,
  WorkbenchArtifact,
  WorkbenchArtifactKind,
  WorkbenchArtifactKindInfo,
  WorkbenchCatalog,
  WorkbenchDetail,
  WorkbenchEntryPoint,
  WorkbenchScenario,
  WorkbenchSkill,
  WorkbenchSummary,
} from "./workbench-types";

const KINDS_FALLBACK: WorkbenchArtifactKindInfo[] = [
  { id: "markdown", label: "Markdown", icon: "📝", ext: "md", mime: "text/markdown", description: "" },
  { id: "html", label: "网页", icon: "🌐", ext: "html", mime: "text/html", description: "" },
  { id: "csv", label: "CSV", icon: "🧾", ext: "csv", mime: "text/csv", description: "" },
  { id: "xlsx", label: "Excel", icon: "📊", ext: "xlsx", mime: "", description: "" },
  { id: "docx", label: "Word", icon: "📄", ext: "docx", mime: "", description: "" },
  { id: "pptx", label: "PPT", icon: "📽️", ext: "pptx", mime: "", description: "" },
];

function formatTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function kindMeta(catalog: WorkbenchCatalog | null, kind: WorkbenchArtifactKind): WorkbenchArtifactKindInfo {
  return catalog?.artifactKinds.find((info) => info.id === kind) ?? KINDS_FALLBACK.find((info) => info.id === kind) ?? KINDS_FALLBACK[0];
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") {
      cell += char;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((value) => value.trim()));
}

function csvToTable(text: string): ArtifactTable {
  const rows = parseCsvRows(text);
  if (!rows.length) return { headers: [], rows: [] };
  const [headers, ...body] = rows;
  return { headers, rows: body.slice(0, 200) };
}

/** Convert a simple outline (`##` section headings, `-` bullets) into the API spec. */
function outlineToSpec(kind: WorkbenchArtifactKind, title: string, text: string): ArtifactSpec {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const sections: Array<{ heading?: string; body?: string; bullets?: string[] }> = [];
  const slides: Array<{ title: string; bullets: string[] }> = [];
  let current: { heading?: string; body: string[]; bullets: string[] } | undefined;
  let summary: string[] = [];
  const flush = () => {
    if (!current) return;
    const section: { heading?: string; body?: string; bullets?: string[] } = { heading: current.heading };
    if (current.body.length) section.body = current.body.join("\n").trim();
    if (current.bullets.length) section.bullets = current.bullets;
    if (section.heading || section.body || section.bullets) sections.push(section);
    if (current.heading) {
      slides.push({
        title: current.heading,
        bullets: current.bullets.length ? current.bullets : current.body.join("\n").split("\n").filter(Boolean).slice(0, 6),
      });
    }
    current = undefined;
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.match(/^#{1,3}\s+(.*)$/);
    if (heading) {
      flush();
      current = { heading: heading[1].slice(0, 120), body: [], bullets: [] };
      continue;
    }
    const bullet = line.match(/^[-*+]\s+(.*)$/);
    if (bullet) {
      if (!current) current = { body: [], bullets: [] };
      current.bullets.push(bullet[1].slice(0, 500));
      continue;
    }
    if (!current) summary.push(line);
    else current.body.push(line);
  }
  flush();
  if (!sections.length) {
    sections.push({ heading: "正文", body: text.slice(0, 20_000) });
    slides.push({ title: title || "内容", bullets: text.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 8) });
  }
  if (kind === "pptx") {
    return { title, slides: slides.length ? slides : [{ title, bullets: [] }] };
  }
  return {
    title,
    summary: summary.length ? summary.join("\n").slice(0, 4_000) : undefined,
    sections,
  };
}

function outlinePlaceholder(kind: WorkbenchArtifactKind): string {
  if (kind === "pptx") {
    return "每行一个「## 页面标题」，下面写「- 要点」：\n\n## 项目背景\n- 为什么现在做\n- 目标与范围\n\n## 核心方案\n- 方案一：…\n- 方案二：…";
  }
  return "用 Markdown 大纲描述内容：\n\n摘要：一句话说明这份产物要解决什么问题。\n\n## 背景\n- 关键事实\n- 约束条件\n\n## 结论与建议\n- 建议一\n- 建议二";
}

function OutlineField({
  kind,
  value,
  onChange,
}: {
  kind: WorkbenchArtifactKind;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="field wb-field">
      <span>{kind === "pptx" ? "演示页" : "正文 / 大纲"}</span>
      <textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={10}
        maxLength={40_000}
        placeholder={outlinePlaceholder(kind)}
      />
      <small>支持 ## 分节与 - 列表。</small>
    </label>
  );
}

function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className={`modal wb-modal ${wide ? "wb-modal-wide" : ""}`}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p className="modal-sub">{subtitle}</p>}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

function ScenarioFormModal({
  catalog,
  initial,
  scenario,
  title,
  subtitle,
  submitLabel,
  onClose,
  onSubmit,
}: {
  catalog: WorkbenchCatalog;
  initial?: Workbench;
  scenario?: WorkbenchScenario;
  title?: string;
  subtitle?: string;
  submitLabel?: string;
  onClose: () => void;
  onSubmit: (input: { scenarioId: string; name: string; instructions: string; skillIds: string[]; pluginIds?:string[] }) => Promise<void>;
}) {
  const [scenarioId, setScenarioId] = useState(initial?.scenarioId ?? scenario?.id ?? catalog.scenarios[0]?.id ?? "");
  const selected = catalog.scenarios.find((entry) => entry.id === scenarioId);
  const [name, setName] = useState(initial?.name ?? scenario?.name ?? "");
  const [instructions, setInstructions] = useState(initial?.instructions ?? scenario?.instructions ?? "");
  const [skillIds, setSkillIds] = useState<string[]>(initial?.skillIds ?? scenario?.skillIds ?? []);
  const [pluginIds, setPluginIds] = useState<string[] | undefined>(initial?.pluginIds);
  const candidates = (selected?.pluginIds ?? []).filter(id => id !== "office_slides" || !selected?.artifactKinds.includes("pptx"));
  const selectedIds = candidates.filter(id => !pluginIds || pluginIds.includes(id));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const chooseScenario = (id: string) => {
    const next = catalog.scenarios.find((entry) => entry.id === id);
    setScenarioId(id);
    if (!initial) {
      setName(next?.name ?? "");
      setInstructions(next?.instructions ?? "");
      setSkillIds(next?.skillIds ?? []);
      setPluginIds(undefined);
    }
  };

  const toggleSkill = (id: string) => {
    setSkillIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  };

  const submit = async () => {
    if (!name.trim()) {
      setError("请填写工作台名称");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSubmit({ scenarioId, name: name.trim(), instructions: instructions.trim(), skillIds, pluginIds });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={title ?? (initial ? "工作台设置" : "创建专属工作台")}
      subtitle={subtitle ?? (initial ? "调整名称、要求、插件与技能。" : "选场景，设置名称、要求、插件与技能。")}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="secondary-btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="button" className="primary-btn" onClick={() => void submit()} disabled={saving}>
            {saving ? "处理中…" : submitLabel ?? (initial ? "保存设置" : "创建工作台")}
          </button>
        </>
      }
    >
      {error && <div className="banner error">{error}</div>}
      {!initial && (
        <label className="field wb-field">
          <span>专业场景</span>
          <select value={scenarioId} onChange={(event) => chooseScenario(event.target.value)}>
            {catalog.categories.map((category) => (
              <optgroup key={category} label={category}>
                {catalog.scenarios
                  .filter((entry) => entry.category === category)
                  .map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.icon} {entry.name} — {entry.tagline}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
      )}
      {selected && (
        <div className="wb-scenario-note">
          <span className="wb-scenario-note-icon">{selected.icon}</span>
          <div>
            <strong>{selected.name}</strong>
            <p>{selected.description}</p>
          </div>
        </div>
      )}
      <label className="field wb-field">
        <span>工作台名称</span>
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder="例如：我的投研台" />
      </label>
      <label className="field wb-field">
        <span>工作要求与偏好</span>
        <textarea
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
          rows={5}
          maxLength={8_000}
          placeholder="例如：结论先行，所有数字注明来源；输出中文；不要写投资评级。"
        />
      </label>
      {candidates.length > 0 && <div className="wb-skill-picker">
        <div className="wb-field-label">领域插件（{selectedIds.length} / {candidates.length}）</div>
        <div className="wb-skill-grid">
          {candidates.map(id => {
            const plugin = catalog.plugins?.find(p => p.id === id);
            const chosen = selectedIds.includes(id);
            return <button key={id} type="button" aria-pressed={chosen}
              className={`wb-skill-chip ${chosen ? "active" : ""}`}
              onClick={() => setPluginIds(chosen ? selectedIds.filter(p => p !== id) : [...selectedIds,id])}>
              {chosen && <span aria-hidden="true">✓</span>}{plugin?.name ?? id}{plugin?.enabled === false && "（已停用）"}
            </button>;
          })}
        </div>
        <small>仅影响此工作台。仍受全局插件开关限制，文件与交付工具单独提供。</small>
      </div>}
      <div className="wb-skill-picker">
        <div className="wb-field-label">启用技能（{skillIds.length}）</div>
        <div className="wb-skill-grid">
          {catalog.skills.map((skill) => (
            <button
              key={skill.id}
              type="button"
              className={`wb-skill-chip ${skillIds.includes(skill.id) ? "active" : ""}`}
              onClick={() => toggleSkill(skill.id)}
              title={skill.description}
            >
              <span>{skill.icon}</span>
              {skill.name}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function ArtifactBuilderModal({
  catalog,
  workbench,
  scenario,
  initialKind,
  onClose,
  onSubmit,
}: {
  catalog: WorkbenchCatalog;
  workbench: Workbench;
  scenario: WorkbenchScenario;
  initialKind?: WorkbenchArtifactKind;
  onClose: () => void;
  onSubmit: (input: { kind: WorkbenchArtifactKind; title: string; spec: ArtifactSpec }) => Promise<void>;
}) {
  const [kind, setKind] = useState<WorkbenchArtifactKind>(initialKind ?? scenario.artifactKinds[0] ?? "markdown");
  const [title, setTitle] = useState(`${scenario.name}产物`);
  const [outline, setOutline] = useState("");
  const [csv, setCsv] = useState("指标,数值,说明\n");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    const finalTitle = title.trim() || `${scenario.name}产物`;
    if (!finalTitle) {
      setError("请填写产物名称");
      return;
    }
    let spec: ArtifactSpec;
    if (kind === "csv" || kind === "xlsx") {
      const table = csvToTable(csv);
      if (!table.headers.length) {
        setError("请至少填写一行表头");
        return;
      }
      spec = { title: finalTitle, sheets: [{ name: "数据", headers: table.headers, rows: table.rows }] };
    } else {
      if (!outline.trim()) {
        setError("请填写正文或大纲");
        return;
      }
      spec = outlineToSpec(kind, finalTitle, outline.trim());
    }
    setSaving(true);
    setError("");
    try {
      await onSubmit({ kind, title: finalTitle, spec });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "生成失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="新建产物"
      subtitle={`生成「${workbench.name}」下可下载、可继续编辑的交付物。`}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="secondary-btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="button" className="primary-btn" onClick={() => void submit()} disabled={saving}>
            {saving ? "生成中…" : "生成产物"}
          </button>
        </>
      }
    >
      {error && <div className="banner error">{error}</div>}
      <div className="wb-kind-grid">
        {catalog.artifactKinds.map((info) => (
          <button
            key={info.id}
            type="button"
            className={`wb-kind-card ${kind === info.id ? "active" : ""}`}
            onClick={() => setKind(info.id)}
          >
            <span className="wb-kind-icon">{info.icon}</span>
            <span>
              <strong>{info.label}</strong>
              <small>{info.description}</small>
            </span>
          </button>
        ))}
      </div>
      <label className="field wb-field">
        <span>产物名称</span>
        <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} />
      </label>
      {kind === "csv" || kind === "xlsx" ? (
        <label className="field wb-field">
          <span>表格数据（第一行是表头）</span>
          <textarea
            className="wb-mono"
            value={csv}
            onChange={(event) => setCsv(event.target.value)}
            rows={10}
            maxLength={200_000}
            placeholder={"指标,数值,说明\n营收,1158 亿美元,同比 +94%\n毛利率,74.9%,非 GAAP"}
          />
          <small>保留表头样式与冻结首行；最多 5000 行。</small>
        </label>
      ) : (
        <OutlineField kind={kind} value={outline} onChange={setOutline} />
      )}
    </Modal>
  );
}

function ArtifactPreviewModal({
  workbenchId,
  artifact,
  catalog,
  onClose,
  onDeleted,
  onToast,
}: {
  workbenchId: string;
  artifact: WorkbenchArtifact;
  catalog: WorkbenchCatalog | null;
  onClose: () => void;
  onDeleted: () => void;
  onToast: (message: string) => void;
}) {
  const info = kindMeta(catalog, artifact.kind);
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<ArtifactPreview>({});
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getWorkbenchArtifact(workbenchId, artifact.id)
      .then((result) => {
        if (!cancelled) setPreview(result.preview);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "预览加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workbenchId, artifact.id]);

  const download = () => {
    void downloadWorkbenchArtifact(workbenchId, artifact.id, `${artifact.name}.${info.ext}`)
      .then(() => onToast("已开始下载"))
      .catch((cause: unknown) => onToast(cause instanceof Error ? cause.message : "下载失败"));
  };

  const remove = async () => {
    if (!window.confirm(`删除产物「${artifact.name}」？该操作不可撤销。`)) return;
    setDeleting(true);
    try {
      await deleteWorkbenchArtifact(workbenchId, artifact.id);
      onDeleted();
      onClose();
      onToast("产物已删除");
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      title={artifact.name}
      subtitle={`${info.label} · ${formatBytes(artifact.size)} · ${artifact.source === "agent" ? "Agent 生成" : "手动创建"} · ${formatTime(artifact.createdAt)}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="text-btn danger" onClick={() => void remove()} disabled={deleting}>
            {deleting ? "删除中…" : "删除"}
          </button>
          <span className="wb-flex-spacer" />
          <button type="button" className="secondary-btn" onClick={onClose}>
            关闭
          </button>
          <button type="button" className="primary-btn" onClick={download}>
            下载 {info.ext.toUpperCase()}
          </button>
        </>
      }
    >
      {loading && <div className="wb-preview-loading">正在加载预览…</div>}
      {error && <div className="banner error">{error}</div>}
      {!loading && !error && (
        <div className="wb-preview">
          {artifact.kind === "markdown" && preview.text && (
            <div className="wb-preview-doc">
              <Markdown text={preview.text} />
            </div>
          )}
          {artifact.kind === "html" && preview.text && (
            <iframe className="wb-html-frame" title={artifact.name} sandbox="" srcDoc={preview.text} />
          )}
          {artifact.kind === "csv" && preview.text && (
            <div className="wb-table-wrap">
              {(() => {
                const table = csvToTable(preview.text);
                return table.headers.length ? (
                  <table className="wb-table">
                    <thead>
                      <tr>{table.headers.map((header, index) => <th key={index}>{header}</th>)}</tr>
                    </thead>
                    <tbody>
                      {table.rows.map((row, rowIndex) => (
                        <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="wb-muted">空表格</p>
                );
              })()}
            </div>
          )}
          {artifact.kind === "xlsx" && preview.table && (
            <div className="wb-table-wrap">
              {preview.table.headers.length ? (
                <table className="wb-table">
                  <thead>
                    <tr>{preview.table.headers.map((header, index) => <th key={index}>{header}</th>)}</tr>
                  </thead>
                  <tbody>
                    {preview.table.rows.map((row, rowIndex) => (
                      <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="wb-muted">表格为空</p>
              )}
            </div>
          )}
          {(artifact.kind === "docx" || artifact.kind === "pptx") && (
            <div className="wb-office-placeholder">
              <span>{info.icon}</span>
              <h3>{info.label}</h3>
              <p>已生成，下载后用 Office 打开即可。</p>
              <button type="button" className="primary-btn" onClick={download}>
                下载并打开
              </button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function SaveMarkdownModal({
  title,
  markdown,
  catalog,
  onClose,
  onSave,
}: {
  title: string;
  markdown: string;
  catalog: WorkbenchCatalog | null;
  onClose: () => void;
  onSave: (kind: WorkbenchArtifactKind, title: string) => Promise<void>;
}) {
  const [kind, setKind] = useState<WorkbenchArtifactKind>("markdown");
  const [name, setName] = useState(title.slice(0, 120));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const kinds = catalog?.artifactKinds ?? KINDS_FALLBACK;
  return (
    <Modal
      title="把这段回复保存为产物"
      subtitle="保存到右侧交付物区。"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="secondary-btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button
            type="button"
            className="primary-btn"
            disabled={saving || !name.trim()}
            onClick={() => {
              setSaving(true);
              setError("");
              void onSave(kind, name.trim())
                .then(onClose)
                .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "保存失败"))
                .finally(() => setSaving(false));
            }}
          >
            {saving ? "保存中…" : "保存到画布"}
          </button>
        </>
      }
    >
      {error && <div className="banner error">{error}</div>}
      <label className="field wb-field">
        <span>产物名称</span>
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} />
      </label>
      <div className="wb-kind-grid">
        {kinds.map((info) => (
          <button
            key={info.id}
            type="button"
            className={`wb-kind-card ${kind === info.id ? "active" : ""}`}
            onClick={() => setKind(info.id)}
          >
            <span className="wb-kind-icon">{info.icon}</span>
            <span>
              <strong>{info.label}</strong>
              <small>{info.description}</small>
            </span>
          </button>
        ))}
      </div>
      <div className="wb-run-preview">
        <div className="wb-run-preview-label">内容预览</div>
        <div className="wb-run-result">
          <Markdown text={markdown.slice(0, 20_000)} />
        </div>
      </div>
    </Modal>
  );
}

function localMessageId(): string {
  return `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function WorkbenchChat({
  workbench,
  scenario,
  entryPoints,
  catalog,
  defaultWorkspace,
  recentWorkspaces,
  mentions,
  customSkills,
  onWorkspaceChanged,
  onSaveArtifact,
  onArtifactSaved,
  onToast,
}: {
  workbench: Workbench;
  scenario: WorkbenchScenario;
  entryPoints: WorkbenchEntryPoint[];
  catalog: WorkbenchCatalog | null;
  defaultWorkspace: string;
  recentWorkspaces?: string[];
  mentions?: ChatEntityRef[];
  customSkills?: CustomSkill[];
  onWorkspaceChanged: (nextDir: string) => Promise<void>;
  onArtifactSaved: (title: string) => void;
  onSaveArtifact: (message: ChatMessage, kind: WorkbenchArtifactKind, title: string) => Promise<void>;
  onToast: (message: string) => void;
}) {
  const sessionId = workbench.chatSessionId;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [streaming, setStreaming] = useState(false);
  const streamingRef = useRef(false);
  const sendVersion = useRef(0);
  const [draft, setDraft] = useState<{ text: string; nonce: number } | undefined>(undefined);
  const [saveTarget, setSaveTarget] = useState<ChatMessage | null>(null);

  useEffect(() => {
    if (!sessionId) {
      setMessages([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const version = sendVersion.current;
    setLoading(true);
    getChatMessages(sessionId)
      .then((list) => {
        if (!cancelled && version === sendVersion.current && !streamingRef.current) setMessages(list);
      })
      .catch((cause: unknown) => {
        if (!cancelled) onToast(cause instanceof Error ? cause.message : "对话加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, onToast]);

  const send = async (rawText: string, references?: ChatEntityRef[]) => {
    const text = rawText.trim();
    if (!text || streamingRef.current || !sessionId) return;
    streamingRef.current = true;
    const turn = ++sendVersion.current;
    let completed = false;
    setStreaming(true);
    const assistantId = localMessageId();
    const userMessage: ChatMessage = {
      id: localMessageId(),
      sessionId,
      role: "user",
      text,
      references,
      createdAt: new Date().toISOString(),
    };
    const assistantMessage: ChatMessage = {
      id: assistantId,
      sessionId,
      role: "assistant",
      text: "",
      createdAt: new Date().toISOString(),
      thinking: "",
      tools: [],
    };
    setMessages((current) => [...current, userMessage, assistantMessage]);
    const updateAssistant = (updater: (message: ChatMessage) => ChatMessage) => {
      setMessages((current) => current.map((message) => (message.id === assistantId ? updater(message) : message)));
    };
    const refreshFromServer = () => {
      void getChatMessages(sessionId)
        .then((list) => {
          if (turn === sendVersion.current && !streamingRef.current) setMessages(list);
        })
        .catch(() => {
          // Keep the local streamed copy if the refresh fails.
        });
    };
    try {
      await streamChat(
        text,
        {
          onDelta: (delta) => updateAssistant((message) => ({ ...message, text: message.text + delta })),
          onReplace: (text) => updateAssistant((message) => ({ ...message, text })),
          onThinking: (delta) =>
            updateAssistant((message) => ({ ...message, thinking: (message.thinking ?? "") + delta })),
          onTool: (event) => {
            updateAssistant((message) => {
              const tools = [...(message.tools ?? [])];
              const index = tools.findIndex((tool) => tool.id === event.id);
              const next: ChatToolTrace = {
                id: event.id,
                name: event.name,
                status: event.phase === "start" ? "running" : event.isError ? "error" : "done",
                input: event.input,
                output: event.output,
                durationMs: event.durationMs,
              };
              if (index >= 0) tools[index] = { ...tools[index], ...next };
              else tools.push(next);
              return { ...message, tools };
            });
          },
          onProbe: (question) => {
            setMessages((current) => {
              if (current.some((message) => message.probe?.id === question.id)) return current;
              const index = current.findIndex((message) => message.id === assistantId);
              if (index >= 0) {
                const next = [...current];
                next[index] = { ...next[index]!, probe: question };
                return next;
              }
              for (let i = current.length - 1; i >= 0; i -= 1) {
                if (current[i]!.role === "assistant") {
                  const next = [...current];
                  next[i] = { ...next[i]!, probe: question };
                  return next;
                }
              }
              return current;
            });
          },
          onWorkbenchArtifact: (receipt) => {
            if (receipt.workbenchId === workbench.id) onArtifactSaved(receipt.title);
          },
          onDone: () => {
            completed = true;
          },
          onError: (message) => {
            completed = false;
            updateAssistant((item) => ({ ...item, text: `${item.text}\n\n[错误] ${message}` }));
          },
        },
        sessionId,
        {
          workbenchId: workbench.id,
          references,
        },
      );
    } catch (cause) {
      completed = false;
      updateAssistant((message) => ({
        ...message,
        text: `${message.text}\n\n[错误] ${cause instanceof Error ? cause.message : String(cause)}`,
      }));
    } finally {
      streamingRef.current = false;
      setStreaming(false);
      if (completed) refreshFromServer();
    }
  };

  const activeSkills = workbench.skillIds
    .map((id) => catalog?.skills.find((skill) => skill.id === id))
    .filter((skill): skill is WorkbenchSkill => Boolean(skill));

  return (
    <div className="wb-chat">
      <ConversationSurface
        messages={messages}
        streaming={streaming}
        loading={loading}
        sessionId={sessionId}
        suggestion={nextTurnSuggestion(messages, 0, streaming)}
        placeholder={`向「${workbench.name}」描述你要完成的专业交付物…`}
        workspaceDir={workbench.workspaceDir || defaultWorkspace}
        defaultWorkspace={defaultWorkspace}
        recentWorkspaces={recentWorkspaces}
        onWorkspaceChange={onWorkspaceChanged}
        mentions={mentions}
        customSkills={customSkills}
        externalDraft={draft}
        onSend={(text, refs) => void send(text, refs)}
        headerSlot={
          <>
            <div className="wb-chat-head">
              <div>
                <h3>专属专家工作台会话</h3>
                <p>{scenario.tagline}</p>
              </div>
              <span className={`wb-chat-status ${streaming ? "busy" : ""}`}>
                {streaming ? "Heron 正在生成" : "会话已同步"}
              </span>
            </div>
            <div className="wb-chat-starters">
              <span className="wb-label">快速开始</span>
              {entryPoints.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="wb-entry-chip"
                  onClick={() => setDraft({ text: entry.prompt, nonce: Date.now() })}
                >
                  {entry.name}
                </button>
              ))}
            </div>
          </>
        }
        emptySlot={
          <div className="wb-chat-empty">
            <span className="wb-chat-empty-icon">{scenario.icon}</span>
            <h3>开始「{workbench.name}」的专业工作</h3>
            <p>{scenario.description}</p>
          </div>
        }
        composerFooterLeft={
          activeSkills.length > 0 ? (
            <span className="wb-chat-skills">
              {activeSkills.map((skill) => (
                <span key={skill.id} className="wb-chat-skill">
                  {skill.icon} {skill.name}
                </span>
              ))}
            </span>
          ) : undefined
        }
        renderMessageActions={(message) =>
          message.text.trim() ? (
            <div className="wb-msg-actions">
              <button type="button" className="text-btn" onClick={() => setSaveTarget(message)}>
                🗂️ 保存为右侧交付产物
              </button>
            </div>
          ) : null
        }
      />

      {saveTarget && (
        <SaveMarkdownModal
          title={(saveTarget.text.match(/^#\s+(.+)$/m)?.[1] ?? `${workbench.name}交付物`).slice(0, 120)}
          markdown={saveTarget.text}
          catalog={catalog}
          onClose={() => setSaveTarget(null)}
          onSave={(kind, title) => onSaveArtifact(saveTarget, kind, title)}
        />
      )}
    </div>
  );
}

export function WorkbenchWorkspace({
  activeWorkbenchId,
  defaultWorkspace = "",
  recentWorkspaces = [],
  mentions = [],
  customSkills = [],
  onOpenWorkbench,
  onOpenCatalog,
  onOpenLife,
  onWorkbenchesChanged,
}: {
  activeWorkbenchId?: string;
  defaultWorkspace?: string;
  recentWorkspaces?: string[];
  mentions?: ChatEntityRef[];
  customSkills?: CustomSkill[];
  onOpenWorkbench: (id: string) => void;
  onOpenCatalog: () => void;
  /** 生活订阅 lives inside the workbench now — it is not a rail destination. */
  onOpenLife?: () => void;
  onWorkbenchesChanged: () => void;
}) {
  const [catalog, setCatalog] = useState<WorkbenchCatalog | null>(null);
  const [workbenches, setWorkbenches] = useState<WorkbenchSummary[]>([]);
  const [detail, setDetail] = useState<WorkbenchDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [frontierBusy, setFrontierBusy] = useState<string | null>(null);
  const [wechatName, setWechatName] = useState("");
  const [wechatFeedUrl, setWechatFeedUrl] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("全部");
  const [configWorkbench, setConfigWorkbench] = useState<Workbench | undefined>(undefined);
  const [createOpen, setCreateOpen] = useState(false);
  const [createScenario, setCreateScenario] = useState<WorkbenchScenario | undefined>(undefined);
  const [showAllMine, setShowAllMine] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [artifactKind, setArtifactKind] = useState<WorkbenchArtifactKind | undefined>(undefined);
  const [artifactOpen, setArtifactOpen] = useState(false);
  const [previewArtifact, setPreviewArtifact] = useState<WorkbenchArtifact | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const rootRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    // Switching between catalog and a workbench should start at the top, not
    // inherit the previous surface's scroll position.
    rootRef.current?.scrollTo({ top: 0 });
  }, [activeWorkbenchId]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 3_200);
  }, []);

  const load = async () => {
    setLoading(true);
    try {
      const [nextCatalog, nextWorkbenches] = await Promise.all([getWorkbenchCatalog(), listWorkbenches()]);
      setCatalog(nextCatalog);
      setWorkbenches(nextWorkbenches);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "工作台加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!activeWorkbenchId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    // Clear the previous workbench immediately: otherwise a click on another
    // chat can briefly render the old conversation and swallow the first input.
    setDetail(null);
    setDetailLoading(true);
    getWorkbench(activeWorkbenchId)
      .then((next) => {
        if (!cancelled) {
          setDetail(next);
          setError("");
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "工作台加载失败");
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeWorkbenchId]);

  const refreshDetail = async () => {
    if (!activeWorkbenchId) return;
    try {
      setDetail(await getWorkbench(activeWorkbenchId));
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "刷新失败");
    }
  };

  const refreshAll = async () => {
    try {
      setWorkbenches(await listWorkbenches());
      onWorkbenchesChanged();
    } catch {
      // The detail view already shows the actionable error.
    }
  };

  const openWorkbench = (id: string) => {
    onOpenWorkbench(id);
    setDetail(null);
    setError("");
  };

  const backToCatalog = () => {
    onOpenCatalog();
    setDetail(null);
    setError("");
    void refreshAll();
  };

  const selectScenario = (scenario: WorkbenchScenario) => {
    const existing = workbenches.find((entry) => entry.scenarioId === scenario.id);
    setConfigWorkbench(existing);
    setCreateScenario(existing ? undefined : scenario);
    setCreateOpen(true);
  };

  const configureAndOpen = async (input: {
    scenarioId: string;
    name: string;
    instructions: string;
    skillIds: string[];
    pluginIds?: string[];
  }) => {
    let workbenchId: string;
    if (configWorkbench) {
      await updateWorkbench(configWorkbench.id, {
        name: input.name,
        instructions: input.instructions,
        skillIds: input.skillIds,
        pluginIds: input.pluginIds,
      });
      workbenchId = configWorkbench.id;
    } else {
      const created = await createWorkbench({
        ...input,
        workspaceDir: defaultWorkspace || undefined,
      });
      workbenchId = created.id;
    }
    setConfigWorkbench(undefined);
    setCreateScenario(undefined);
    await refreshAll();
    openWorkbench(workbenchId);
    showToast("已开启工作台专属对话");
  };

  const createArtifact = async (input: { kind: WorkbenchArtifactKind; title: string; spec: ArtifactSpec }) => {
    if (!detail) return;
    await createWorkbenchArtifact(detail.workbench.id, input);
    await refreshDetail();
    showToast("产物已生成");
  };

  const saveMessageArtifact = async (
    message: ChatMessage,
    kind: WorkbenchArtifactKind,
    title: string,
  ): Promise<void> => {
    if (!detail) return;
    await createWorkbenchArtifact(detail.workbench.id, { kind, title, markdown: message.text });
    await refreshDetail();
    showToast("已保存到交付物");
  };

  const togglePin = async () => {
    if (!detail) return;
    try {
      await updateWorkbench(detail.workbench.id, { pinned: !detail.workbench.pinned });
      await refreshDetail();
      await refreshAll();
      showToast(detail.workbench.pinned ? "已取消置顶" : "已置顶");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "操作失败");
    }
  };

  const copyConfig = async () => {
    if (!detail) return;
    const config = {
      name: detail.workbench.name,
      scenarioId: detail.workbench.scenarioId,
      instructions: detail.workbench.instructions,
      skillIds: detail.workbench.skillIds,
      pluginIds: detail.workbench.pluginIds,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(config, null, 2));
      showToast("配置已复制，可分享给其他人");
    } catch {
      showToast("浏览器不允许写入剪贴板");
    }
  };

  const removeWorkbench = async () => {
    if (!detail) return;
    if (!window.confirm(`删除工作台「${detail.workbench.name}」及其专属对话和所有产物？关联的监控和计划将暂停，分支对话只能查看历史。此操作不可撤销。`)) return;
    try {
      await deleteWorkbench(detail.workbench.id);
      backToCatalog();
      showToast("工作台已删除");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "删除失败");
    }
  };

  const duplicate = async () => {
    if (!detail) return;
    try {
      const copy = await duplicateWorkbench(detail.workbench.id);
      await refreshAll();
      openWorkbench(copy.id);
      showToast("已复制工作台，并开启一段新的专属对话");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "复制失败");
    }
  };

  const filteredScenarios = useMemo(() => {
    if (!catalog) return [];
    const q = query.trim().toLowerCase();
    return catalog.scenarios.filter((scenario) => {
      if (category !== "全部" && scenario.category !== category) return false;
      if (!q) return true;
      return `${scenario.name} ${scenario.tagline} ${scenario.description} ${scenario.category} ${scenario.entryPoints
        .map((entry) => entry.name)
        .join(" ")}`
        .toLowerCase()
        .includes(q);
    });
  }, [catalog, category, query]);

  const existingByScenario = useMemo(() => {
    const map = new Map<string, WorkbenchSummary>();
    for (const workbench of workbenches) {
      if (!map.has(workbench.scenarioId)) map.set(workbench.scenarioId, workbench);
    }
    return map;
  }, [workbenches]);

  return (
    <section className="workbench" ref={rootRef}>
      <div className="wb-hero">
        <div className="wb-hero-copy">
          <h1>{detail ? detail.workbench.name : "工作台"}</h1>
          <p>
            {detail
              ? detail.scenario.description
              : "选一个专业场景，开启独立对话与交付物画布。"}
          </p>
        </div>
        <div className="wb-hero-actions">
          {detail ? (
            <>
              <button type="button" className="secondary-btn" onClick={backToCatalog}>
                ← 全部工作台
              </button>
              <button type="button" className="secondary-btn" onClick={() => void togglePin()}>
                {detail.workbench.pinned ? "★ 已置顶" : "☆ 置顶"}
              </button>
              <button type="button" className="secondary-btn" onClick={() => setSettingsOpen(true)}>
                设置
              </button>
              <button type="button" className="secondary-btn" onClick={() => void duplicate()}>
                复制
              </button>
              <button type="button" className="secondary-btn" onClick={() => void copyConfig()}>
                分享配置
              </button>
              <button type="button" className="secondary-btn" onClick={() => void removeWorkbench()}>
                删除
              </button>
              <button type="button" className="primary-btn" onClick={() => { setArtifactKind(undefined); setArtifactOpen(true); }}>
                ＋ 新建产物
              </button>
            </>
          ) : (
            <>
              <div className="wb-stat">
                <strong>{catalog?.scenarios.length ?? 34}</strong>
                <span>专业场景</span>
              </div>
              <div className="wb-stat">
                <strong>{catalog?.skills.length ?? 18}</strong>
                <span>可组合技能</span>
              </div>
              <div className="wb-stat">
                <strong>{catalog?.artifactKinds.length ?? 6}</strong>
                <span>交付格式</span>
              </div>
              <button type="button" className="secondary-btn" onClick={() => onOpenLife?.()}>
                生活订阅
              </button>
              <button type="button" className="primary-btn" onClick={() => { setConfigWorkbench(undefined); setCreateScenario(undefined); setCreateOpen(true); }}>
                ＋ 创建专属工作台
              </button>
            </>
          )}
        </div>
      </div>

      {error && <div className="banner error">{error}</div>}

      {loading && !catalog && (
        <div className="wb-loading-grid">
          {Array.from({ length: 6 }).map((_, index) => <div key={index} className="wb-skeleton" />)}
        </div>
      )}

      {catalog && !detail && (
        <div className="wb-catalog">
          {workbenches.length > 0 && (
            <section className="wb-section">
              <div className="wb-section-head">
                <div>
                  <h2>我的工作台</h2>
                </div>
                <button type="button" className="text-btn" onClick={() => { setConfigWorkbench(undefined); setCreateScenario(undefined); setCreateOpen(true); }}>
                  ＋ 新建
                </button>
              </div>
              <div className="wb-mine-row">
                {workbenches.slice(0, showAllMine ? workbenches.length : 8).map((workbench) => (
                  <button key={workbench.id} type="button" className="wb-mine-card" onClick={() => openWorkbench(workbench.id)}>
                    <span className="wb-mine-icon">{workbench.scenarioIcon}</span>
                    <span className="wb-mine-copy">
                      <strong>{workbench.name}</strong>
                      <small>{workbench.scenarioName} · {workbench.artifactCount} 个产物{workbench.pinned ? " · 已置顶" : ""}</small>
                    </span>
                    <span className="wb-mine-arrow">→</span>
                  </button>
                ))}
              </div>
              {workbenches.length > 8 && (
                <button type="button" className="text-btn wb-show-all" onClick={() => setShowAllMine((current) => !current)}>
                  {showAllMine ? "收起" : `查看全部 ${workbenches.length} 个工作台`}
                </button>
              )}
            </section>
          )}

          <section className="wb-section">
            <div className="wb-section-head">
              <div>
                <h2>专业工作台</h2>
              </div>
            </div>
            <div className="wb-filter-bar">
              <input
                className="wb-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索场景、入口或技能，例如：财报 / 教案 / 竞品"
                aria-label="搜索工作台"
              />
              <div className="wb-category-row">
                <button
                  type="button"
                  className={`wb-category ${category === "全部" ? "active" : ""}`}
                  onClick={() => setCategory("全部")}
                >
                  全部
                </button>
                {catalog.categories.map((entry) => (
                  <button
                    key={entry}
                    type="button"
                    className={`wb-category ${category === entry ? "active" : ""}`}
                    onClick={() => setCategory(entry)}
                  >
                    {entry}
                  </button>
                ))}
              </div>
            </div>

            {filteredScenarios.length === 0 ? (
              <div className="wb-empty">
                <span className="wb-empty-icon">🧭</span>
                <h3>没有匹配的工作台</h3>
                <p>换个关键词，或创建一个专属工作台。</p>
                <button type="button" className="primary-btn" onClick={() => { setConfigWorkbench(undefined); setCreateScenario(undefined); setCreateOpen(true); }}>
                  创建专属工作台
                </button>
              </div>
            ) : (
              <div className="wb-grid">
                {filteredScenarios.map((scenario) => {
                  const existing = existingByScenario.get(scenario.id);
                  return (
                    <article key={scenario.id} className="wb-card">
                      <div className="wb-card-top">
                        <span className="wb-card-icon">{scenario.icon}</span>
                        <div>
                          <h3>{scenario.name}</h3>
                          <small>{scenario.category}</small>
                        </div>
                        {existing && <span className="wb-created-dot" title="已创建">已开启</span>}
                      </div>
                      <p className="wb-card-tagline">{scenario.tagline}</p>
                      <p className="wb-card-desc">{scenario.description}</p>
                      <div className="wb-entry-tags">
                        {scenario.entryPoints.slice(0, 4).map((entry) => (
                          <span key={entry.id} className="wb-entry-tag">{entry.name}</span>
                        ))}
                        {scenario.entryPoints.length > 4 && <span className="wb-entry-tag">+{scenario.entryPoints.length - 4}</span>}
                      </div>
                      <div className="wb-card-foot">
                        <span className="wb-tools">{scenario.tools.slice(0, 3).join(" · ")}</span>
                        <button type="button" className="primary-btn small" onClick={() => selectScenario(scenario)}>
                          {existing ? "配置 / 继续" : "选择并配置"}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {detailLoading && !detail && <div className="wb-preview-loading">正在打开工作台专属对话…</div>}

      {detail && detail.workbench.id === activeWorkbenchId && (
        <div className="wb-detail">
          <div className="wb-scenario-strip">
            <div className="wb-scenario-badge">
              <span>{detail.scenario.icon}</span>
              <div>
                <strong>{detail.scenario.name}</strong>
                <small>{detail.scenario.category}</small>
              </div>
            </div>
            {detail.scope && (
              <details className="wb-capabilities">
                <summary>可用范围 · {detail.scope.plugins.length} 个插件 · {detail.scope.tools.length} 个插件工具</summary>
                {detail.scope.plugins.map(plugin => (
                  <div className="wb-tool-row" key={plugin.id}>
                    <span className="wb-label">{plugin.name}</span>
                    {plugin.tools.length ? plugin.tools.map(tool => (
                      <span key={tool} className="wb-tool-pill">{tool}</span>
                    )) : <span className="wb-tool-pill">信息源接入</span>}
                  </div>
                ))}
              </details>
            )}
            <div className="wb-tool-row">
              <span className="wb-label">技能</span>
              {catalog?.skills
                .filter((skill) => detail.workbench.skillIds.includes(skill.id))
                .map((skill) => <span key={skill.id} className="wb-tool-pill">{skill.icon} {skill.name}</span>)}
            </div>
          </div>

          {detail.workbench.scenarioId === "always-on" && (
            <SkydivePanel key={detail.workbench.id} board={detail.workbench.id} refresh={refreshDetail} />
          )}
          {detail.workbench.scenarioId === "ai-frontier" && (
            <div className="ai-frontier-bar">
              <div className="ai-frontier-bar-head">
                <div>
                  <strong>🚀 按需 AI 前沿信息源组合包（未点不轮询，零后台消耗）</strong>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                    点击启用，按需激活；也可粘贴 RSS 订阅公众号。
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="primary-btn small"
                    disabled={frontierBusy !== null}
                    onClick={async () => {
                      setFrontierBusy("labs");
                      try {
                        await applyTemplate("ai-frontier-labs", detail.workbench.id);
                        showToast("已启用七大实验室追踪");
                      } catch (e) {
                        showToast(e instanceof Error ? e.message : "启用失败");
                      } finally {
                        setFrontierBusy(null);
                      }
                    }}
                  >
                    {frontierBusy === "labs" ? "启用中…" : "⚡ 一键启用 7 大实验室追踪"}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn small"
                    disabled={frontierBusy !== null}
                    onClick={async () => {
                      setFrontierBusy("wechat");
                      try {
                        await applyTemplate("ai-wechat-media", detail.workbench.id);
                        showToast("已启用量子位与雷峰网追踪");
                      } catch (e) {
                        showToast(e instanceof Error ? e.message : "启用失败");
                      } finally {
                        setFrontierBusy(null);
                      }
                    }}
                  >
                    {frontierBusy === "wechat" ? "启用中…" : "📰 启用量子位 / 雷峰网"}
                  </button>
                </div>
              </div>
              <div className="ai-frontier-chips">
                {[
                  "Anthropic News",
                  "OpenAI News",
                  "Google DeepMind",
                  "DeepSeek Updates",
                  "Qwen Blog",
                  "ByteDance Seed",
                  "Hugging Face",
                  "雷峰网",
                  "量子位",
                ].map((label) => (
                  <span key={label} className="ai-frontier-chip">{label}</span>
                ))}
              </div>
              <form
                className="ai-wechat-input-row"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const u = wechatFeedUrl.trim();
                  if (!u) return;
                  setFrontierBusy("custom-wechat");
                  try {
                    await addRssSource(wechatName.trim() || "微信公众号订阅", u);
                    setWechatName("");
                    setWechatFeedUrl("");
                    showToast("已新增公众号信息源");
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : "添加信息源失败");
                  } finally {
                    setFrontierBusy(null);
                  }
                }}
              >
                <input
                  type="text"
                  value={wechatName}
                  onChange={(e) => setWechatName(e.target.value)}
                  placeholder="公众号名称（如：新智源 / PaperWeekly）"
                  style={{ maxWidth: 230 }}
                />
                <input
                  type="url"
                  value={wechatFeedUrl}
                  onChange={(e) => setWechatFeedUrl(e.target.value)}
                  placeholder="粘贴 WeWe-RSS / RSSHub 订阅地址（https://...）"
                />
                <button
                  type="submit"
                  className="secondary-btn small"
                  disabled={frontierBusy !== null || !wechatFeedUrl.trim()}
                >
                  ＋ 接入公众号源
                </button>
              </form>
            </div>
          )}

          <div className="wb-work-layout">
            <section className="wb-conversation-panel">
              <WorkbenchChat
                key={detail.workbench.chatSessionId ?? detail.workbench.id}
                workbench={detail.workbench}
                scenario={detail.scenario}
                entryPoints={detail.scenario.entryPoints}
                catalog={catalog}
                defaultWorkspace={defaultWorkspace}
                recentWorkspaces={recentWorkspaces}
                mentions={mentions}
                customSkills={customSkills}
                onWorkspaceChanged={async (nextDir) => {
                  await updateWorkbench(detail.workbench.id, { workspaceDir: nextDir });
                  await refreshDetail();
                  await refreshAll();
                  showToast("已切换该工作台的工作区目录");
                }}
                onSaveArtifact={saveMessageArtifact}
                onArtifactSaved={(title) => {
                  showToast("已保存工作台产物《" + title + "》");
                  void refreshDetail();
                  void refreshAll();
                }}
                onToast={showToast}
              />
            </section>

            <aside className="wb-canvas-panel">
              <div className="wb-canvas-head">
                <div>
                  <h2>交付物</h2>
                  <p>{detail.artifacts.length ? `${detail.artifacts.length} 个产物，点击预览` : "产物保存在这里。"}</p>
                </div>
                <button type="button" className="secondary-btn small" onClick={() => { setArtifactKind(undefined); setArtifactOpen(true); }}>
                  ＋ 新建
                </button>
              </div>
              {detail.artifacts.length === 0 ? (
                <div className="wb-canvas-empty compact">
                  <div className="wb-canvas-empty-art">🗂️</div>
                  <h3>还没有交付物</h3>
                  <p>对话产出后点「保存为产物」即可。</p>
                  <div className="wb-empty-actions">
                    <button type="button" className="primary-btn small" onClick={() => { setArtifactKind("markdown"); setArtifactOpen(true); }}>
                      新建 Markdown
                    </button>
                    <button type="button" className="secondary-btn small" onClick={() => { setArtifactKind("xlsx"); setArtifactOpen(true); }}>
                      新建 Excel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="wb-artifact-stack">
                  {detail.artifacts.map((artifact) => {
                    const info = kindMeta(catalog, artifact.kind);
                    return (
                      <article key={artifact.id} className="wb-artifact-card">
                        <button type="button" className="wb-artifact-main" onClick={() => setPreviewArtifact(artifact)}>
                          <span className="wb-artifact-icon">{info.icon}</span>
                          <div>
                            <h3>{artifact.name}</h3>
                            <p>{info.label} · {formatBytes(artifact.size)} · {formatTime(artifact.createdAt)}</p>
                          </div>
                          {artifact.source === "agent" && <span className="wb-source-pill">Agent</span>}
                        </button>
                        <div className="wb-artifact-actions">
                          <button type="button" className="text-btn" onClick={() => setPreviewArtifact(artifact)}>预览</button>
                          <button
                            type="button"
                            className="text-btn"
                            onClick={() => void downloadWorkbenchArtifact(detail.workbench.id, artifact.id, `${artifact.name}.${info.ext}`).catch((cause: unknown) => showToast(cause instanceof Error ? cause.message : "下载失败"))}
                          >
                            下载
                          </button>
                        </div>
                      </article>
                    );
                  })}
                  <button type="button" className="wb-artifact-add compact" onClick={() => { setArtifactKind(undefined); setArtifactOpen(true); }}>
                    <span>＋</span>
                    <strong>新建产物</strong>
                    <small>文档 / 表格 / 演示 / 网页</small>
                  </button>
                </div>
              )}
            </aside>
          </div>
        </div>
      )}

      {createOpen && catalog && (
        <ScenarioFormModal
          catalog={catalog}
          initial={configWorkbench}
          scenario={createScenario}
          title={configWorkbench ? "配置并开启对话" : "配置工作台"}
          subtitle={
            configWorkbench
              ? "调整名称、要求、插件与技能，已有对话和产物保留。"
              : "设置名称、要求、插件与技能，然后开启对话。"
          }
          submitLabel="开启对话"
          onClose={() => {
            setCreateOpen(false);
            setConfigWorkbench(undefined);
            setCreateScenario(undefined);
          }}
          onSubmit={configureAndOpen}
        />
      )}
      {settingsOpen && detail && catalog && (
        <ScenarioFormModal
          catalog={catalog}
          initial={detail.workbench}
          title="工作台设置"
          submitLabel="保存设置"
          onClose={() => setSettingsOpen(false)}
          onSubmit={async (input) => {
            await updateWorkbench(detail.workbench.id, {
              name: input.name,
              instructions: input.instructions,
              skillIds: input.skillIds,
              pluginIds: input.pluginIds,
            });
            await refreshDetail();
            await refreshAll();
            showToast("设置已保存");
          }}
        />
      )}
      {artifactOpen && detail && catalog && (
        <ArtifactBuilderModal
          catalog={catalog}
          workbench={detail.workbench}
          scenario={detail.scenario}
          initialKind={artifactKind}
          onClose={() => setArtifactOpen(false)}
          onSubmit={createArtifact}
        />
      )}
      {previewArtifact && detail && (
        <ArtifactPreviewModal
          workbenchId={detail.workbench.id}
          artifact={previewArtifact}
          catalog={catalog}
          onClose={() => setPreviewArtifact(null)}
          onDeleted={() => void refreshDetail()}
          onToast={showToast}
        />
      )}

      {toast && <div className="wb-toast" role="status">{toast}</div>}
    </section>
  );
}
