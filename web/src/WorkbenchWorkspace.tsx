import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Markdown } from "./Markdown";
import {
  cancelWorkbenchRun,
  createWorkbench,
  createWorkbenchArtifact,
  createWorkbenchRun,
  deleteWorkbench,
  deleteWorkbenchArtifact,
  downloadWorkbenchArtifact,
  duplicateWorkbench,
  getWorkbench,
  getWorkbenchArtifact,
  getWorkbenchCatalog,
  listWorkbenches,
  saveRunArtifact,
  updateWorkbench,
} from "./workbench-api";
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
  WorkbenchRun,
  WorkbenchScenario,
  WorkbenchSkill,
  WorkbenchSummary,
} from "./workbench-types";

const STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "执行中",
  waiting_user: "待确认",
  done: "已完成",
  failed: "失败",
  cancelled: "已取消",
  missing: "已删除",
};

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

function isActive(status: string): boolean {
  return status === "queued" || status === "running" || status === "waiting_user";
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
      <small>支持 `##` 分节和 `-` 列表；生成后可在 Office / 浏览器中继续编辑。</small>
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
            <div className="modal-kicker">HERON WORKBENCH</div>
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
  onClose,
  onSubmit,
}: {
  catalog: WorkbenchCatalog;
  initial?: Workbench;
  scenario?: WorkbenchScenario;
  onClose: () => void;
  onSubmit: (input: { scenarioId: string; name: string; instructions: string; skillIds: string[] }) => Promise<void>;
}) {
  const [scenarioId, setScenarioId] = useState(initial?.scenarioId ?? scenario?.id ?? catalog.scenarios[0]?.id ?? "");
  const selected = catalog.scenarios.find((entry) => entry.id === scenarioId);
  const [name, setName] = useState(initial?.name ?? scenario?.name ?? "");
  const [instructions, setInstructions] = useState(initial?.instructions ?? scenario?.instructions ?? "");
  const [skillIds, setSkillIds] = useState<string[]>(initial?.skillIds ?? scenario?.skillIds ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const chooseScenario = (id: string) => {
    const next = catalog.scenarios.find((entry) => entry.id === id);
    setScenarioId(id);
    if (!initial) {
      setName(next?.name ?? "");
      setInstructions(next?.instructions ?? "");
      setSkillIds(next?.skillIds ?? []);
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
      await onSubmit({ scenarioId, name: name.trim(), instructions: instructions.trim(), skillIds });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={initial ? "工作台设置" : "创建专属工作台"}
      subtitle={initial ? "调整名称、工作要求和启用技能；已创建的产物不会受影响。" : "选一个专业场景作为起点，再补充你的工作要求和常用技能。"}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="secondary-btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="button" className="primary-btn" onClick={() => void submit()} disabled={saving}>
            {saving ? "保存中…" : initial ? "保存设置" : "创建工作台"}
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
      subtitle={`在「${workbench.name}」画布上生成一份可下载、可继续编辑的交付物。`}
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
          <small>CSV / Excel 会保留表头样式、列宽和冻结首行；最多 5000 行。</small>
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
              <p>Office 文件已生成，下载后即可用 Word / PowerPoint 打开并继续编辑。</p>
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

function SaveRunModal({
  run,
  catalog,
  onClose,
  onSave,
}: {
  run: WorkbenchRun;
  catalog: WorkbenchCatalog | null;
  onClose: () => void;
  onSave: (kind: WorkbenchArtifactKind, title: string) => Promise<void>;
}) {
  const [kind, setKind] = useState<WorkbenchArtifactKind>("markdown");
  const [title, setTitle] = useState(run.title.slice(0, 120));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const kinds = catalog?.artifactKinds ?? KINDS_FALLBACK;
  return (
    <Modal
      title="保存为产物"
      subtitle="把这次 Agent 交付的结果落到画布上，选择一种可交付格式。"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="secondary-btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button
            type="button"
            className="primary-btn"
            disabled={saving || !title.trim()}
            onClick={() => {
              setSaving(true);
              setError("");
              void onSave(kind, title.trim())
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
        <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} />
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
        <div className="wb-run-preview-label">结果预览</div>
        <div className="wb-run-result">
          <Markdown text={(run.summary ?? "").slice(0, 20_000)} />
        </div>
      </div>
    </Modal>
  );
}

export function WorkbenchWorkspace() {
  const [catalog, setCatalog] = useState<WorkbenchCatalog | null>(null);
  const [workbenches, setWorkbenches] = useState<WorkbenchSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkbenchDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("全部");
  const [prompt, setPrompt] = useState("");
  const [runSkillIds, setRunSkillIds] = useState<string[]>([]);
  const [startingRun, setStartingRun] = useState(false);
  const [creatingScenario, setCreatingScenario] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createScenario, setCreateScenario] = useState<WorkbenchScenario | undefined>(undefined);
  const [showAllMine, setShowAllMine] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [artifactKind, setArtifactKind] = useState<WorkbenchArtifactKind | undefined>(undefined);
  const [artifactOpen, setArtifactOpen] = useState(false);
  const [previewArtifact, setPreviewArtifact] = useState<WorkbenchArtifact | null>(null);
  const [saveRun, setSaveRun] = useState<WorkbenchRun | null>(null);
  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({});
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 3_200);
  };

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
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    getWorkbench(selectedId)
      .then((next) => {
        if (cancelled) return;
        setDetail(next);
        setRunSkillIds(next.workbench.skillIds);
        setError("");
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
  }, [selectedId]);

  const activeKey = useMemo(
    () => (detail?.runs ?? []).filter((run) => isActive(run.status)).map((run) => `${run.id}:${run.status}`).join(","),
    [detail],
  );

  useEffect(() => {
    if (!selectedId || !activeKey) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      getWorkbench(selectedId)
        .then((next) => {
          if (!cancelled) setDetail(next);
        })
        .catch(() => {
          // transient poll errors are ignored; the manual refresh still works
        });
    }, 2_500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedId, activeKey]);

  const refreshDetail = async () => {
    if (!selectedId) return;
    try {
      const next = await getWorkbench(selectedId);
      setDetail(next);
      setRunSkillIds((current) => current.filter((id) => next.workbench.skillIds.includes(id)));
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "刷新失败");
    }
  };

  const refreshAll = async () => {
    try {
      setWorkbenches(await listWorkbenches());
    } catch {
      // the detail view already shows the actionable error
    }
  };

  const openWorkbench = (id: string) => {
    setSelectedId(id);
    setDetail(null);
    setError("");
  };

  const backToCatalog = () => {
    setSelectedId(null);
    setDetail(null);
    setPrompt("");
    setExpandedRuns({});
    void refreshAll();
  };

  const enterScenario = async (scenario: WorkbenchScenario) => {
    const existing = workbenches.find((entry) => entry.scenarioId === scenario.id);
    if (existing) {
      openWorkbench(existing.id);
      return;
    }
    setCreatingScenario(scenario.id);
    try {
      const workbench = await createWorkbench({ scenarioId: scenario.id });
      await refreshAll();
      openWorkbench(workbench.id);
      showToast(`已创建「${workbench.name}」`);
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "创建工作台失败");
    } finally {
      setCreatingScenario(null);
    }
  };

  const createCustom = async (input: {
    scenarioId: string;
    name: string;
    instructions: string;
    skillIds: string[];
  }) => {
    const workbench = await createWorkbench(input);
    await refreshAll();
    openWorkbench(workbench.id);
    showToast(`已创建「${workbench.name}」`);
  };

  const startRun = async () => {
    if (!detail || !prompt.trim()) return;
    setStartingRun(true);
    try {
      await createWorkbenchRun(detail.workbench.id, { prompt: prompt.trim(), skillIds: runSkillIds });
      setPrompt("");
      await refreshDetail();
      showToast("任务已交给 Heron，结果会出现在右侧");
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : "任务创建失败");
    } finally {
      setStartingRun(false);
    }
  };

  const saveRunToArtifact = async (run: WorkbenchRun, kind: WorkbenchArtifactKind, title: string) => {
    if (!detail) return;
    await saveRunArtifact(detail.workbench.id, run.id, { kind, title });
    await refreshDetail();
    showToast("已保存到工作画布");
  };

  const createArtifact = async (input: { kind: WorkbenchArtifactKind; title: string; spec: ArtifactSpec }) => {
    if (!detail) return;
    await createWorkbenchArtifact(detail.workbench.id, input);
    await refreshDetail();
    showToast("产物已生成");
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
    if (!window.confirm(`删除工作台「${detail.workbench.name}」及其下所有产物？此操作不可撤销。`)) return;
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
      showToast("已复制工作台");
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

  const selectedSkills = detail?.scenario.skillIds ?? [];
  const skillOptions: WorkbenchSkill[] = catalog?.skills.filter((skill) => selectedSkills.includes(skill.id)) ?? [];

  return (
    <section className="workbench">
      <div className="wb-hero">
        <div className="wb-hero-copy">
          <div className="wb-kicker">WORKBENCH · 专业工作空间</div>
          <h1>{detail ? detail.workbench.name : "工作台"}</h1>
          <p>
            {detail
              ? detail.scenario.description
              : "把岗位、技能和工具预先装好，再把完整任务交给 Heron：调研、写文档、做表、生成演示和网页，产物统一落在画布上。"}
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
              <button type="button" className="primary-btn" onClick={() => { setArtifactKind(undefined); setArtifactOpen(true); }}>
                ＋ 新建产物
              </button>
            </>
          ) : (
            <>
              <div className="wb-stat">
                <strong>{catalog?.scenarios.length ?? 24}</strong>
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
              <button type="button" className="primary-btn" onClick={() => { setCreateScenario(undefined); setCreateOpen(true); }}>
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
                  <p>置顶的工作台会排在最前，点击继续上次的工作。</p>
                </div>
                <button type="button" className="text-btn" onClick={() => { setCreateScenario(undefined); setCreateOpen(true); }}>
                  ＋ 新建
                </button>
              </div>
              <div className="wb-mine-row">
                {workbenches.slice(0, showAllMine ? workbenches.length : 8).map((workbench) => (
                  <button key={workbench.id} type="button" className="wb-mine-card" onClick={() => openWorkbench(workbench.id)}>
                    <span className="wb-mine-icon">{workbench.scenarioIcon}</span>
                    <span className="wb-mine-copy">
                      <strong>{workbench.name}</strong>
                      <small>{workbench.category} · {workbench.artifactCount} 个产物{workbench.pinned ? " · 已置顶" : ""}</small>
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
                <p>覆盖金融、咨询、营销、设计、教育、医疗、法律、产品、研发、数据、写作、商务与个人效率。选定场景即可开始。</p>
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
                <button type="button" className="primary-btn" onClick={() => { setCreateScenario(undefined); setCreateOpen(true); }}>
                  创建专属工作台
                </button>
              </div>
            ) : (
              <div className="wb-grid">
                {filteredScenarios.map((scenario) => {
                  const existing = existingByScenario.get(scenario.id);
                  const busy = creatingScenario === scenario.id;
                  return (
                    <article key={scenario.id} className="wb-card">
                      <div className="wb-card-top">
                        <span className="wb-card-icon">{scenario.icon}</span>
                        <div>
                          <h3>{scenario.name}</h3>
                          <small>{scenario.category}</small>
                        </div>
                        {existing && <span className="wb-created-dot" title="已创建">已创建</span>}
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
                        <button
                          type="button"
                          className="primary-btn small"
                          disabled={busy}
                          onClick={() => void enterScenario(scenario)}
                        >
                          {busy ? "创建中…" : existing ? "继续工作" : "使用工作台"}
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

      {detailLoading && !detail && <div className="wb-preview-loading">正在打开工作台…</div>}

      {detail && (
        <div className="wb-detail">
          <div className="wb-scenario-strip">
            <div className="wb-scenario-badge">
              <span>{detail.scenario.icon}</span>
              <div>
                <strong>{detail.scenario.name}</strong>
                <small>{detail.scenario.category}</small>
              </div>
            </div>
            <div className="wb-tool-row">
              <span className="wb-label">已配置工具</span>
              {detail.scenario.tools.map((tool) => <span key={tool} className="wb-tool-pill">{tool}</span>)}
            </div>
            <div className="wb-tool-row">
              <span className="wb-label">技能</span>
              {catalog?.skills
                .filter((skill) => detail.workbench.skillIds.includes(skill.id))
                .map((skill) => <span key={skill.id} className="wb-tool-pill">{skill.icon} {skill.name}</span>)}
            </div>
          </div>

          <div className="wb-entry-row">
            <span className="wb-label">快速开始</span>
            {detail.scenario.entryPoints.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="wb-entry-chip"
                onClick={() => {
                  setPrompt(entry.prompt);
                  window.setTimeout(() => promptRef.current?.focus(), 30);
                }}
              >
                {entry.name}
              </button>
            ))}
          </div>

          <div className="wb-layout">
            <section className="wb-canvas">
              <div className="wb-panel-head">
                <div>
                  <h2>工作画布</h2>
                  <p>{detail.artifacts.length ? `${detail.artifacts.length} 个产物，点击预览` : "Agent 的交付物会落在这里，可直接下载或继续编辑。"}</p>
                </div>
                <button type="button" className="secondary-btn small" onClick={() => { setArtifactKind(undefined); setArtifactOpen(true); }}>
                  ＋ 新建产物
                </button>
              </div>
              {detail.artifacts.length === 0 ? (
                <div className="wb-canvas-empty">
                  <div className="wb-canvas-empty-art">🗂️</div>
                  <h3>画布还是空的</h3>
                  <p>让右侧的 Heron 直接交付一份文档，或者用「新建产物」先搭一个框架。</p>
                  <div className="wb-empty-actions">
                    <button type="button" className="primary-btn small" onClick={() => { setArtifactKind("markdown"); setArtifactOpen(true); }}>
                      新建 Markdown 文档
                    </button>
                    <button type="button" className="secondary-btn small" onClick={() => { setArtifactKind("xlsx"); setArtifactOpen(true); }}>
                      新建 Excel 表格
                    </button>
                    <button type="button" className="secondary-btn small" onClick={() => { setArtifactKind("pptx"); setArtifactOpen(true); }}>
                      新建演示文稿
                    </button>
                  </div>
                </div>
              ) : (
                <div className="wb-artifact-grid">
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
                  <button type="button" className="wb-artifact-add" onClick={() => { setArtifactKind(undefined); setArtifactOpen(true); }}>
                    <span>＋</span>
                    <strong>新建产物</strong>
                    <small>文档 / 表格 / 演示 / 网页</small>
                  </button>
                </div>
              )}
            </section>

            <aside className="wb-run-panel">
              <div className="wb-run-head">
                <div>
                  <h2>交给 Heron</h2>
                  <p>用自然语言描述一次完整交付，Heron 会带着场景设定和技能执行。</p>
                </div>
                <span className="wb-run-count">{detail.runs.filter((run) => isActive(run.status)).length ? "运行中" : "空闲"}</span>
              </div>
              <div className="wb-run-form">
                <textarea
                  ref={promptRef}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  rows={5}
                  maxLength={8_000}
                  placeholder="例如：根据我粘贴的财报做一份 10 页投研简报，结论先行，关键数字标注来源……"
                />
                <div className="wb-skill-grid wb-run-skills">
                  {skillOptions.map((skill) => {
                    const active = runSkillIds.includes(skill.id);
                    return (
                      <button
                        key={skill.id}
                        type="button"
                        className={`wb-skill-chip ${active ? "active" : ""}`}
                        onClick={() =>
                          setRunSkillIds((current) =>
                            current.includes(skill.id) ? current.filter((id) => id !== skill.id) : [...current, skill.id],
                          )
                        }
                        title={skill.description}
                      >
                        {skill.icon} {skill.name}
                      </button>
                    );
                  })}
                </div>
                <div className="wb-run-form-foot">
                  <span>{prompt.trim().length}/8000</span>
                  <button
                    type="button"
                    className="primary-btn"
                    disabled={startingRun || !prompt.trim()}
                    onClick={() => void startRun()}
                  >
                    {startingRun ? "提交中…" : "开始执行"}
                  </button>
                </div>
              </div>

              <div className="wb-run-list">
                <div className="wb-panel-head compact">
                  <h3>执行记录</h3>
                  <button type="button" className="text-btn" onClick={() => void refreshDetail()}>刷新</button>
                </div>
                {detail.runs.length === 0 && <p className="wb-muted">还没有执行记录。把任务写在上方，或先加载一个快速开始模板。</p>}
                {detail.runs.slice(0, 12).map((run) => {
                  const active = isActive(run.status);
                  const expanded = Boolean(expandedRuns[run.id]);
                  return (
                    <article key={run.id} className={`wb-run ${active ? "active" : ""}`}>
                      <div className="wb-run-top">
                        <span className={`wb-status wb-status-${run.status}`}>{STATUS_LABEL[run.status] ?? run.status}</span>
                        <span className="wb-run-time">{formatTime(run.createdAt)}</span>
                        {active && (
                          <button
                            type="button"
                            className="text-btn danger"
                            onClick={() => void cancelWorkbenchRun(detail.workbench.id, run.id).then(refreshDetail).catch((cause: unknown) => showToast(cause instanceof Error ? cause.message : "取消失败"))}
                          >
                            取消
                          </button>
                        )}
                      </div>
                      <p className="wb-run-prompt">{run.prompt}</p>
                      {run.status === "done" && run.summary && (
                        <>
                          {expanded && (
                            <div className="wb-run-result">
                              <Markdown text={run.summary} />
                            </div>
                          )}
                          <div className="wb-run-actions">
                            <button
                              type="button"
                              className="text-btn"
                              onClick={() => setExpandedRuns((current) => ({ ...current, [run.id]: !current[run.id] }))}
                            >
                              {expanded ? "收起结果" : "查看结果"}
                            </button>
                            <button type="button" className="text-btn" onClick={() => setSaveRun(run)}>
                              保存为产物
                            </button>
                          </div>
                        </>
                      )}
                      {run.status === "failed" && <p className="wb-run-error">{run.error ?? "任务失败"}</p>}
                      {run.status === "cancelled" && <p className="wb-muted">已取消</p>}
                      {active && <div className="wb-run-progress"><span />执行中，结果会自动刷新…</div>}
                    </article>
                  );
                })}
              </div>
            </aside>
          </div>
        </div>
      )}

      {createOpen && catalog && (
        <ScenarioFormModal
          catalog={catalog}
          scenario={createScenario}
          onClose={() => setCreateOpen(false)}
          onSubmit={createCustom}
        />
      )}
      {settingsOpen && detail && catalog && (
        <ScenarioFormModal
          catalog={catalog}
          initial={detail.workbench}
          onClose={() => setSettingsOpen(false)}
          onSubmit={async (input) => {
            await updateWorkbench(detail.workbench.id, {
              name: input.name,
              instructions: input.instructions,
              skillIds: input.skillIds,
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
      {saveRun && detail && (
        <SaveRunModal
          run={saveRun}
          catalog={catalog}
          onClose={() => setSaveRun(null)}
          onSave={(kind, title) => saveRunToArtifact(saveRun, kind, title)}
        />
      )}

      {toast && <div className="wb-toast" role="status">{toast}</div>}
    </section>
  );
}
