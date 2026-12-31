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
  prompt: string;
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
  pluginIds: string[];
  tools: string[];
  artifactKinds: WorkbenchArtifactKind[];
}

export interface WorkbenchCatalog {
  plugins: {id:string; name:string; enabled:boolean}[];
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
  pluginIds?: string[];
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

export interface WorkbenchDetail {
  scope?: {
    tools: string[];
    plugins: Array<{ id: string; name: string; tools: string[] }>;
  };
  workbench: Workbench;
  scenario: WorkbenchScenario;
  runs: WorkbenchRun[];
  artifacts: WorkbenchArtifact[];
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
}

export interface ArtifactSpec {
  title: string;
  subtitle?: string;
  summary?: string;
  sections?: ArtifactSection[];
  sheets?: ArtifactSheet[];
  slides?: ArtifactSlide[];
}

export interface ArtifactPreview {
  text?: string;
  table?: ArtifactTable;
  previewError?: string;
}

export interface WorkbenchListResponse {
  workbenches: WorkbenchSummary[];
}

export interface WorkbenchDetailResponse extends WorkbenchDetail {}
