/** Shared workbench contracts. Kept free of Express/Store imports so the
 * catalog, artifact renderers, and tests can depend on it cheaply. */

export type WorkbenchArtifactKind = "markdown" | "html" | "csv" | "xlsx" | "docx" | "pptx";

export interface WorkbenchArtifactKindInfo {
  id: WorkbenchArtifactKind;
  label: string;
  icon: string;
  ext: string;
  mime: string;
  description: string;
}

export interface WorkbenchSkill {
  id: string;
  name: string;
  icon: string;
  description: string;
  /** Prompt fragment appended to a workbench run when the skill is enabled. */
  prompt: string;
  custom?: boolean;
}

export interface WorkbenchEntryPoint {
  id: string;
  name: string;
  prompt: string;
}

export interface WorkbenchScenario {
  id: string;
  name: string;
  category: string;
  icon: string;
  tagline: string;
  description: string;
  instructions: string;
  entryPoints: WorkbenchEntryPoint[];
  skillIds: string[];
  /** Domain plugins. Workspace and artifact tools are composed separately. */
  pluginIds: string[];
  /** Human-readable examples only. Never use these labels as permissions. */
  tools: string[];
  artifactKinds: WorkbenchArtifactKind[];
}

export interface WorkbenchCatalog {
  categories: string[];
  scenarios: WorkbenchScenario[];
  skills: WorkbenchSkill[];
  artifactKinds: WorkbenchArtifactKindInfo[];
}

export interface Workbench {
  id: string;
  name: string;
  scenarioId: string;
  scenarioName: string;
  scenarioIcon: string;
  category: string;
  instructions: string;
  skillIds: string[];
  /** Absent inherits the scenario. An empty selection keeps only shared capabilities. */
  pluginIds?: string[];
  /** Every workbench owns exactly one dedicated chat session. */
  chatSessionId?: string;
  workspaceDir?: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkbenchSummary extends Workbench {
  artifactCount: number;
  runCount: number;
  lastRunStatus?: string;
  lastArtifactAt?: string;
}

export interface WorkbenchRun {
  id: string;
  workbenchId: string;
  taskId: string;
  prompt: string;
  skillIds: string[];
  createdAt: string;
  status: string;
  title: string;
  summary?: string;
  error?: string;
  finishedAt?: string;
  tokens?: number;
  costUsd?: number;
}

export interface WorkbenchArtifact {
  id: string;
  workbenchId: string;
  runId?: string;
  taskId?: string;
  name: string;
  kind: WorkbenchArtifactKind;
  mime: string;
  size: number;
  source: "manual" | "agent";
  createdAt: string;
}

export interface ArtifactTableCell {
  text: string;
}

export interface ArtifactTable {
  headers: string[];
  rows: string[][];
}

export interface ArtifactSection {
  heading?: string;
  body?: string;
  bullets?: string[];
  table?: ArtifactTable;
}

export interface ArtifactSheet {
  name: string;
  headers: string[];
  rows: string[][];
}

export interface ArtifactSlide {
  title: string;
  bullets: string[];
  notes?: string;
}

export interface ArtifactSpec {
  title: string;
  subtitle?: string;
  summary?: string;
  sections?: ArtifactSection[];
  sheets?: ArtifactSheet[];
  slides?: ArtifactSlide[];
}

export interface GeneratedArtifact {
  buffer: Buffer;
  kind: WorkbenchArtifactKind;
  ext: string;
  mime: string;
  /** Markdown/HTML/CSV can be previewed as text; office files return metadata only. */
  previewText?: string;
  previewTable?: ArtifactTable;
}

export interface WorkbenchDetail {
  workbench: Workbench;
  scenario: WorkbenchScenario;
  runs: WorkbenchRun[];
  artifacts: WorkbenchArtifact[];
}

export interface CreateWorkbenchInput {
  scenarioId: string;
  name?: string;
  instructions?: string;
  skillIds?: string[];
  pluginIds?: string[];
  workspaceDir?: string;
}
