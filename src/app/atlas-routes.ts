export const PROJECTS_INDEX_PATH = "/projects";

export interface ViewerPathOptions {
  readonly projectId: string;
  readonly docId?: string | undefined;
  readonly entity?: string | undefined;
  readonly mode?: string | undefined;
  readonly tab?: string | undefined;
}

/**
 * Canonical URL path for a single project's Context Atlas workspace.
 */
export function projectBasePath(projectId: string): string {
  return `${PROJECTS_INDEX_PATH}/${encodeURIComponent(projectId)}`;
}

/**
 * Canonical URL path for a specific document within a project.
 */
export function projectDocPath(projectId: string, docId: string): string {
  return `${projectBasePath(projectId)}/docs/${encodeURIComponent(docId)}`;
}

/**
 * Builds a clean canonical viewer path where resource identity (project, doc) lives in the path
 * and optional non-default view hints (entity, mode, tab) live in the query string.
 */
export function viewerAtlasPath(options: ViewerPathOptions): string {
  const base =
    options.docId !== undefined && options.docId !== ""
      ? projectDocPath(options.projectId, options.docId)
      : projectBasePath(options.projectId);
  const params = new URLSearchParams();
  if (options.entity !== undefined && options.entity !== "") {
    params.set("entity", options.entity);
  }
  if (options.mode === "logical" || options.mode === "physical") {
    params.set("mode", options.mode);
  }
  if (options.tab === "er" || options.tab === "backlinks" || options.tab === "diagnostics") {
    params.set("tab", options.tab);
  }
  const qs = params.toString();
  return qs === "" ? base : `${base}?${qs}`;
}

/**
 * Canonical project-scoped API path (e.g. `/api/projects/<id>/documents`).
 */
export function projectApiPath(projectId: string, resource: string): string {
  const cleanResource = resource.replace(/^\/+/, "");
  return `/api/projects/${encodeURIComponent(projectId)}/${cleanResource}`;
}
