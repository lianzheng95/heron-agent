import { downloadFile, request } from "./api";
import type {
  ArtifactPreview,
  ArtifactSpec,
  Workbench,
  WorkbenchArtifact,
  WorkbenchArtifactKind,
  WorkbenchCatalog,
  WorkbenchDetail,
  WorkbenchRun,
  WorkbenchSummary,
} from "./workbench-types";

export function getWorkbenchCatalog(): Promise<WorkbenchCatalog> {
  return request<{ catalog: WorkbenchCatalog }>("/api/workbench/catalog").then((result) => result.catalog);
}

export function listWorkbenches(): Promise<WorkbenchSummary[]> {
  return request<{ workbenches: WorkbenchSummary[] }>("/api/workbench").then((result) => result.workbenches);
}

export function getWorkbench(id: string): Promise<WorkbenchDetail> {
  return request<WorkbenchDetail>(`/api/workbench/${encodeURIComponent(id)}`);
}

export function createWorkbench(input: {
  scenarioId: string;
  name?: string;
  instructions?: string;
  skillIds?: string[];
  pluginIds?: string[];
  workspaceDir?: string;
}): Promise<Workbench> {
  return request<{ workbench: Workbench }>("/api/workbench", {
    method: "POST",
    body: JSON.stringify(input),
  }).then((result) => result.workbench);
}

export function updateWorkbench(
  id: string,
  patch: { name?: string; instructions?: string; skillIds?: string[]; pluginIds?: string[]; pinned?: boolean; workspaceDir?: string },
): Promise<Workbench> {
  return request<{ workbench: Workbench }>(`/api/workbench/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  }).then((result) => result.workbench);
}

export function deleteWorkbench(id: string): Promise<void> {
  return request<{ ok: true }>(`/api/workbench/${encodeURIComponent(id)}`, { method: "DELETE" }).then(() => undefined);
}

export function duplicateWorkbench(id: string): Promise<Workbench> {
  return request<{ workbench: Workbench }>(`/api/workbench/${encodeURIComponent(id)}/duplicate`, {
    method: "POST",
  }).then((result) => result.workbench);
}

export function createWorkbenchRun(
  id: string,
  input: { prompt: string; skillIds?: string[] },
): Promise<{ run: WorkbenchRun }> {
  return request<{ run: WorkbenchRun }>(`/api/workbench/${encodeURIComponent(id)}/runs`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function cancelWorkbenchRun(id: string, runId: string): Promise<void> {
  return request<{ ok: true }>(
    `/api/workbench/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/cancel`,
    { method: "POST" },
  ).then(() => undefined);
}

export function saveRunArtifact(
  id: string,
  runId: string,
  input: { kind: WorkbenchArtifactKind; title?: string },
): Promise<WorkbenchArtifact> {
  return request<{ artifact: WorkbenchArtifact }>(
    `/api/workbench/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/artifacts`,
    { method: "POST", body: JSON.stringify(input) },
  ).then((result) => result.artifact);
}

export function createWorkbenchArtifact(
  id: string,
  input: { kind: WorkbenchArtifactKind; title: string; spec?: ArtifactSpec; markdown?: string },
): Promise<WorkbenchArtifact> {
  return request<{ artifact: WorkbenchArtifact }>(`/api/workbench/${encodeURIComponent(id)}/artifacts`, {
    method: "POST",
    body: JSON.stringify(input),
  }).then((result) => result.artifact);
}

export function getWorkbenchArtifact(
  id: string,
  artifactId: string,
): Promise<{ artifact: WorkbenchArtifact; preview: ArtifactPreview }> {
  return request<{ artifact: WorkbenchArtifact; preview: ArtifactPreview }>(
    `/api/workbench/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}`,
  );
}

export function deleteWorkbenchArtifact(id: string, artifactId: string): Promise<void> {
  return request<{ ok: true }>(
    `/api/workbench/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}`,
    { method: "DELETE" },
  ).then(() => undefined);
}

export function downloadWorkbenchArtifact(id: string, artifactId: string, filename: string): Promise<void> {
  return downloadFile(
    `/api/workbench/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}/download`,
    filename,
  );
}
