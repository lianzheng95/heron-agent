/**
 * Plugin SDK for Heron.
 *
 * A plugin is the unit of capability. It owns exactly one concern — a source
 * (where content comes from), a channel (where it goes), a set of tools, or an
 * always-on loop — together with its own configuration, permissions and prompt
 * fragment. Everything else in the system is generic: the scheduler polls
 * sources through the plugin, the tool gateway dispatches to the plugin, and a
 * worker only receives the instructions of the plugins its task actually uses.
 *
 * That is what makes plugins hot-pluggable: enabling, disabling or reconfiguring
 * a plugin never restarts the control plane, and no other plugin's prompt text
 * or tools leak into the worker's context.
 */
import type { Source, SourceItem, SourceType } from "../types.js";
import type { Store } from "../store.js";

export type PluginCategory = "source" | "channel" | "capability" | "always-on" | "core";

export type PluginFieldType =
  | "text"
  | "password"
  | "url"
  | "path"
  | "number"
  | "boolean"
  | "select"
  | "textarea"
  | "string-list";

/** One user-editable configuration field, rendered by the plugin settings UI. */
export interface PluginField {
  key: string;
  label: string;
  type: PluginFieldType;
  placeholder?: string;
  hint?: string;
  required?: boolean;
  /** Secret values are never returned by the API; the UI shows "已保存". */
  secret?: boolean;
  options?: Array<{ value: string; label: string }>;
  default?: string | number | boolean;
  min?: number;
  max?: number;
}

export interface PluginSourceDef {
  /** Source types this plugin provides. Usually `[plugin.id]`. */
  types: SourceType[];
  label: string;
  description: string;
  /** Pull adapters are polled by the scheduler; push adapters wait for /api/hooks. */
  observe: "poll" | "push" | "none";
  /** Fields a source instance needs when the user adds one from this plugin. */
  sourceFields: PluginField[];
  /** Poll adapter. Push plugins leave this undefined and ingest via webhooks. */
  fetch?: (context: SourceFetchContext) => Promise<SourceItem[]>;
}

export interface SourceFetchContext {
  /** Opaque identity of this scheduler pass. Never supplied by source config. */
  pollBatch?:object;
  source: Source;
  /** Plugin-level configuration (credentials etc.), already resolved. */
  config: Record<string, unknown>;
  /** Owning user's store, when dispatched by PluginService (enables per-user cache isolation). */
  store?: Store;
}

export type PluginToolRisk = "read" | "write" | "external" | "dangerous";

export interface ToolExecutionResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface PluginToolContext {
  isLive?:()=>boolean;
  codeRepository?:string;
  needTodoOwners?:boolean;
  onStructuredRead?:import("../structured-reads.js").CaptureRead;
  onObservation?:import("../observation-delta.js").Collect;
  onPageLimits?:(limits:import("../page-limits.js").PageLimit[])=>void;
  /** Opaque identity of one chat turn or worker attempt, for route endpoints. */
  routeBatch?:object;
  railObservation?:boolean;
  /** Enforced by the gateway when the active request restricts the quote provider. */
  tencentOnly?:boolean;
  officeApps?:readonly string[];
  /** Parent-assigned search boundary for a scheduled ledger. */
  searchDocumentId?:string;
  onFolderCreated?:(id:string)=>void;
  onWorkbookCreated?:(id:string)=>void;
  onOfficeTarget?:(app:import("./bindings.js").OfficeApp)=>void;
  onOfficeInput?:(read:import("../apps/archive-source.js").InputRead)=>void;
  officeImports?:readonly string[];
  archiveBinding?:import("./bindings.js").ArchiveBinding;
  onWechatPage?:(page:import("./builtin/wechat.js").WechatPage)=>void;
  onMailWindow?:(headers:number[])=>void;
  onMailSources?:(rows:{target:string;line:number}[])=>void;
  githubReleases?:import("../github-evidence.js").ReleaseRequest;
  releaseMetadataOnly?:boolean;
  onReleaseSample?:(sample:import("../github-evidence.js").ReleaseSample)=>void;
  /** Parent-derived request to include selected rows in a local monthly bill summary. */
  expenseRows?:import("./bill-evidence.js").ExpenseRows;
  onBillTotals?:(value:import("./bill-evidence.js").BillTotals,tables?:import("./bill-evidence.js").BillTables)=>void;
  healthRequest?:import("./health-request.js").HealthRequest;
  onHealthRead?:(read:import("./health-request.js").HealthRead)=>void;
  podcastRequest?:import("./bindings.js").BoundShow;
  calendarWindow?:import("./calendar-window.js").CalendarWindow;
  calendarNameMatch?:(name:string)=>boolean;
  monitorCalendarId?:string;
  jobRanking?:import("./job-request.js").JobRanking;
  onJobSelection?:(selection:import("./job-selection.js").JobSelection)=>void;
  resumeArchiveOnly?:boolean;
  savedResumeStatus?:boolean;
  store: Store;
  pluginId: string;
  /** Plugin-level configuration (credentials etc.). */
  config: Record<string, unknown>;  taskId?: string;
  runId?: string;
  monitorId?: string;
  taskUrl?: string;
  /** Control-plane services a plugin tool may call (Feishu client, etc.). */
  services?: {
    feishu?: unknown;
  };
  saveRequestedCopy?:import("../apps/requested-copy.js").SaveRequestedCopy;
  /** Gateway-only export evidence, never included in a tool's model response. */
  onDocumentExport?:(docId:string,revision:number,path:string,buffer:Buffer)=>void;
  onOfficeExport?:(id:string,revision:number,format:"xlsx"|"pptx",buffer:Buffer,path?:string)=>void;
}

/**
 * A tool a plugin exposes to workers and to chat. `execute` is optional: core
 * tools are implemented inside the tool gateway and only declare metadata here
 * so the plugin catalog and permission screen can list them.
 */
export interface PluginToolDef {
  name: string;
  /** Space-separated synonyms for local discovery only. Never sent as tool parameters. */
  keywords?: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: PluginToolRisk;
  /** Defaults to true. A disabled tool is removed from every worker bundle. */
  enabledByDefault?: boolean;
  execute?: (context: PluginToolContext, args: Record<string, unknown>) => Promise<ToolExecutionResult> | ToolExecutionResult;
}

export interface PluginTestResult {
  ok: boolean;
  message: string;
  detail?: Record<string, unknown>;
}

export interface PluginManifest {
  id: string;
  name: string;
  description: string;
  /** Short emoji/glyph shown on the catalog card. */
  icon: string;
  category: PluginCategory;
  version: string;
  /** Product default; the user's saved choice always wins. */
  defaultEnabled: boolean;
  /** Core plugins cannot be disabled — the agent would stop working. */
  locked?: boolean;
  /** True when loaded dynamically from `<DATA_DIR>/custom-plugins/`. */
  dynamic?: boolean;
  /** Why the user might want this plugin. One sentence. */
  value?: string;
  /** What must be configured before it can run. */
  setupHint?: string;
  /** Optional, non-secret routing terms and alternate credential fields.
   * A populated field does not attest to a live connection. */
  access?: { aliases?:string[]; anyOf?:string[] };
  fields: PluginField[];
  /**
   * Optional bridge to an older config surface (Feishu keeps `config.feishu`).
   * Values from here are the defaults for the plugin config, so existing users
   * see their saved credentials instead of an empty form.
   */
  configFrom?: (store: Store) => Record<string, unknown>;
  source?: PluginSourceDef;
  tools: PluginToolDef[];
  /**
   * Worker prompt fragment. It is injected ONLY into workers whose task uses
   * this plugin, which keeps every worker's context tight and specialised.
   */
  workerInstructions?: string;
  /** One-line capability summary added to the chat prompt when enabled. */
  chatHint?: string;
  /** Optional connection test shown in the plugin card. */
  test?: (context: PluginToolContext) => Promise<PluginTestResult>;
  /** Optional outbound delivery adapter when this plugin is chosen as an Automation output channel. */
  deliver?: (
    context: PluginToolContext,
    message: { target?: string; title: string; body: string; replyTo?: string },
  ) => Promise<void>;
  /**
   * Always-on hook, called once per scheduler tick when the plugin is enabled.
   * The plugin decides its own cadence and returns quickly.
   */
  onTick?: (context: PluginTickContext) => void | Promise<void>;
  /** Called after the user changes this plugin's enabled state or config. */
  onConfigChanged?: (context: PluginToolContext) => void | Promise<void>;
}

export interface PluginTickContext {
  store: Store;
  pluginId: string;
  config: Record<string, unknown>;
  now: Date;
}

/** Persisted per-plugin user state. Secrets live in config.json, never SQLite. */
export interface PluginState {
  enabled?: boolean;
  config?: Record<string, unknown>;
  /** Per-tool switch; absent means the plugin's default. */
  tools?: Record<string, boolean>;
}

/** What the UI sees for one plugin. */
export interface PluginView {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: PluginCategory;
  version: string;
  value?: string;
  setupHint?: string;
  defaultEnabled: boolean;
  locked: boolean;
  dynamic?: boolean;
  enabled: boolean;
  /** True when every required field has a value. */
  configured: boolean;
  /** True when this plugin exposes a connection test action. */
  canTest: boolean;
  missingFields: string[];
  status: "ready" | "needs_setup" | "disabled";
  fields: Array<PluginField & { hasValue: boolean; value?: string | number | boolean | string[] }>;
  source?: {
    types: SourceType[];
    label: string;
    description: string;
    observe: "poll" | "push" | "none";
    sourceFields: PluginField[];
    /** How many configured source instances use this plugin. */
    sourceCount: number;
  };
  tools: Array<{
    name: string;
    label: string;
    description: string;
    risk: PluginToolRisk;
    enabled: boolean;
  }>;
  /** Free-form runtime status supplied by the owning service (e.g. Feishu transport). */
  runtime?: Record<string, unknown>;
}

export interface PluginCatalogEntry {
  plugin: PluginManifest;
  state: PluginState;
}
