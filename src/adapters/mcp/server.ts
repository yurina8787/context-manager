import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { projectBasePath, viewerAtlasPath } from "../../app/atlas-routes.js";
import type { ContextAtlasSnapshot, ContextService } from "../../app/context-service.js";
import {
  type ProjectEntry,
  type ProjectSummary,
  WorkspaceRegistry,
  singleProjectRegistry,
} from "../../app/workspace-registry.js";
import {
  DocumentIdInputSchema,
  DocumentQueryInputSchema,
  GetAtlasInputSchema,
  RenderViewInputSchema,
  UpsertDocumentInputSchema,
  toAtlasRequest,
  toDocumentQuery,
  toRenderViewRequest,
} from "../../contracts/schemas.js";
import { type ProjectId, ProjectIdSchema } from "../../contracts/workspace-schemas.js";
import type { Result } from "../../domain/types.js";

export const SERVER_NAME = "context-manager";
export const SERVER_VERSION = "0.1.0";

export interface ViewerEndpoint {
  readonly url: string;
  readonly port: number;
}

export interface McpServerOptions {
  readonly ensureViewer?: () => Promise<ViewerEndpoint>;
}

const INSTRUCTIONS = [
  "Context documents are Markdown specs, skills, decisions, architecture notes, guides, and references kept for coding agents.",
  "Use context_list_projects to see configured local and Git-backed projects, and context_sync_project to pull the latest remote Git specs.",
  "Search with context_list_documents, read one with context_get_document, inspect the ER graph/backlinks/diagnostics with context_get_atlas, and save with context_upsert_document",
  "(all accept an optional `project` id; omitted fields keep their stored values).",
  "To open Context Atlas in the T3 Preview panel without starting a server manually, call context_get_atlas (which auto-starts the local viewer and returns viewer.port and viewer.path) and pass { target: { kind: 'environment-port', port: viewer.port, path: viewer.path } } to preview_open.",
  "For an inline snapshot in chat, call context_render_t3_view and pass its `html` to html_preview, then html_render with its `title`.",
].join(" ");

const OptionalProjectField = {
  project: ProjectIdSchema.optional().describe("Target project id (defaults to the active/auto-detected project)."),
};

const EmptyInputSchema = z.strictObject({});
const SyncProjectInputSchema = z.strictObject({ ...OptionalProjectField });
const ListDocsMcpSchema = DocumentQueryInputSchema.extend(OptionalProjectField);
const GetDocMcpSchema = DocumentIdInputSchema.extend(OptionalProjectField);
const UpsertDocMcpSchema = UpsertDocumentInputSchema.extend(OptionalProjectField);
const DeleteDocMcpSchema = DocumentIdInputSchema.extend(OptionalProjectField);
const RenderViewMcpSchema = RenderViewInputSchema.extend(OptionalProjectField);
const GetAtlasMcpSchema = GetAtlasInputSchema.extend(OptionalProjectField);

function asRegistry(serviceOrRegistry: ContextService | WorkspaceRegistry): WorkspaceRegistry {
  if (serviceOrRegistry instanceof WorkspaceRegistry) {
    return serviceOrRegistry;
  }
  return singleProjectRegistry({
    id: "default" as ProjectId,
    name: "default",
    location: "",
    service: serviceOrRegistry,
  });
}

export function createMcpServer(
  serviceOrRegistry: ContextService | WorkspaceRegistry,
  options: McpServerOptions = {},
): McpServer {
  const registry = asRegistry(serviceOrRegistry);
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "context_list_projects",
    {
      title: "List configured context projects",
      description:
        "List all configured local and remote Git context projects, their source locations, whether they support remote sync, and the default/auto-detected project id.",
      inputSchema: EmptyInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () =>
      toToolResult({
        ok: true,
        value: {
          defaultProjectId: registry.defaultProjectId,
          projects: registry.listProjects(),
        },
      }),
  );

  server.registerTool(
    "context_sync_project",
    {
      title: "Sync a remote Git context project",
      description:
        "Fetch and fast-forward pull the latest Markdown specs from a configured Git-backed context project.",
      inputSchema: SyncProjectInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ project }) => toToolResult(await registry.syncProject(project)),
  );

  server.registerTool(
    "context_list_documents",
    {
      title: "List context documents",
      description:
        "Search and filter context documents. Returns ranked summaries (without bodies), the total match count, category/status/tag counts, and any warnings for skipped files.",
      inputSchema: ListDocsMcpSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ project, ...input }) => {
      const resolved = registry.resolve(project);
      if (!resolved.ok) return toToolResult(resolved);
      return toToolResult(await resolved.value.service.listDocuments(toDocumentQuery(input)));
    },
  );

  server.registerTool(
    "context_get_document",
    {
      title: "Get a context document",
      description: "Return one document, including its Markdown body.",
      inputSchema: GetDocMcpSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ project, id }) => {
      const resolved = registry.resolve(project);
      if (!resolved.ok) return toToolResult(resolved);
      return toToolResult(await resolved.value.service.getDocument(id));
    },
  );

  server.registerTool(
    "context_upsert_document",
    {
      title: "Create or update a context document",
      description:
        "Create a document (title required) or update an existing one. Omitted fields keep their stored values. " +
        "Identical content is a no-op (change: 'unchanged'). Pass expectedUpdatedAt to fail with a conflict if someone else changed it.",
      inputSchema: UpsertDocMcpSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ project, ...input }) => {
      const resolved = registry.resolve(project);
      if (!resolved.ok) return toToolResult(resolved);
      return toToolResult(await resolved.value.service.upsertDocument(input));
    },
  );

  server.registerTool(
    "context_delete_document",
    {
      title: "Delete a context document",
      description: "Permanently delete one document.",
      inputSchema: DeleteDocMcpSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ project, id }) => {
      const resolved = registry.resolve(project);
      if (!resolved.ok) return toToolResult(resolved);
      return toToolResult(await resolved.value.service.deleteDocument(id));
    },
  );

  server.registerTool(
    "context_render_t3_view",
    {
      title: "Render documents for T3 Code",
      description:
        "Render matching documents as one self-contained interactive HTML page (search, filters, document switcher, TOC, and compact ER diagram when ER blocks exist). " +
        "Returns JSON { title, documentCount, selectedId, html, warnings }; pass `html` to T3 html_preview, then html_render with `title`.",
      inputSchema: RenderViewMcpSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ project, ...input }) => {
      const resolved = registry.resolve(project);
      if (!resolved.ok) return toToolResult(resolved);
      return toToolResult(await resolved.value.service.renderT3View(toRenderViewRequest(input)));
    },
  );

  server.registerTool(
    "context_get_atlas",
    {
      title: "Get Context Atlas graph and diagnostics",
      description:
        "Inspect the Context Atlas ER entities, relation edges, backlinks, orphan/broken-link diagnostics, and suggested T3 Preview viewer paths. " +
        "When running via `context-manager mcp`, automatically starts the local Context Atlas viewer on a loopback port and returns `viewer: { port, url, path, fullUrl }` ready for T3 `preview_open`.",
      inputSchema: GetAtlasMcpSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ project, ...input }) => {
      const resolved = registry.resolve(project);
      if (!resolved.ok) return toToolResult(resolved);
      const result = await resolved.value.service.getAtlas(toAtlasRequest(input));
      if (!result.ok) {
        return toToolResult(result);
      }
      let viewer: ViewerEndpoint | undefined;
      let viewerError: string | undefined;
      if (options.ensureViewer !== undefined) {
        try {
          viewer = await options.ensureViewer();
        } catch (error) {
          viewerError = error instanceof Error ? error.message : String(error);
        }
      }
      return toToolResult({
        ok: true,
        value: formatAtlasResponse(result.value, resolved.value, registry, viewer, viewerError),
      });
    },
  );

  return server;
}

function formatAtlasResponse(
  snapshot: ContextAtlasSnapshot,
  activeProject: ProjectEntry,
  registry: WorkspaceRegistry,
  viewerEndpoint?: ViewerEndpoint,
  viewerError?: string,
) {
  const viewerPathFor = (docId?: string, entity?: string): string =>
    viewerAtlasPath({
      projectId: activeProject.id,
      ...(docId !== undefined ? { docId } : {}),
      ...(entity !== undefined ? { entity } : {}),
    });
  const remoteWebUrlFor = (docId?: string, entity?: string): string | undefined => {
    if (activeProject.remoteBaseUrl === undefined) {
      return undefined;
    }
    if (activeProject.remoteProjectId !== undefined) {
      const targetPath = viewerAtlasPath({
        projectId: activeProject.remoteProjectId,
        ...(docId !== undefined ? { docId } : {}),
        ...(entity !== undefined ? { entity } : {}),
      });
      return new URL(targetPath, activeProject.remoteBaseUrl).href;
    }
    const params = new URLSearchParams();
    if (docId !== undefined) {
      params.set("doc", docId);
    }
    if (entity !== undefined) {
      params.set("entity", entity);
    }
    const qs = params.toString();
    return new URL(qs === "" ? "/" : `/?${qs}`, activeProject.remoteBaseUrl).href;
  };
  const selectedViewerPath =
    snapshot.selectedId !== null
      ? viewerPathFor(snapshot.selectedId, snapshot.selectedEntity ?? undefined)
      : viewerPathFor();
  const remoteWebUrl =
    snapshot.selectedId !== null
      ? remoteWebUrlFor(snapshot.selectedId, snapshot.selectedEntity ?? undefined)
      : remoteWebUrlFor();
  const viewer =
    viewerEndpoint !== undefined
      ? {
          port: viewerEndpoint.port,
          url: viewerEndpoint.url,
          path: selectedViewerPath,
          fullUrl: new URL(selectedViewerPath, viewerEndpoint.url).href,
        }
      : undefined;

  const projectSummary: ProjectSummary = {
    id: activeProject.id,
    name: activeProject.name,
    kind: activeProject.kind,
    location: activeProject.location,
    syncable: activeProject.syncable,
    ...(activeProject.autoPush !== undefined ? { autoPush: activeProject.autoPush } : {}),
    ...(activeProject.branch !== undefined ? { branch: activeProject.branch } : {}),
    ...(activeProject.remoteBaseUrl !== undefined ? { remoteBaseUrl: activeProject.remoteBaseUrl } : {}),
    ...(activeProject.remoteProjectId !== undefined ? { remoteProjectId: activeProject.remoteProjectId } : {}),
  };

  return {
    title: snapshot.title,
    project: { ...projectSummary, path: projectBasePath(activeProject.id) },
    projects: registry.listProjects().map((proj) => ({ ...proj, path: projectBasePath(proj.id) })),
    selectedId: snapshot.selectedId,
    selectedEntity: snapshot.selectedEntity,
    selectedViewerPath,
    ...(remoteWebUrl !== undefined ? { remoteWebUrl } : {}),
    ...(viewer !== undefined ? { viewer } : {}),
    ...(viewerError !== undefined ? { viewerError } : {}),
    documents: snapshot.documents.map((item) => ({
      id: item.document.id,
      title: item.document.title,
      summary: item.document.summary,
      category: item.document.category,
      status: item.document.status,
      tags: item.document.tags,
      entities: item.entities.map((entity) => entity.name),
      backlinkCount: item.backlinks.length,
      viewerPath: viewerPathFor(item.document.id, item.entities[0]?.name),
    })),
    entities: snapshot.atlas.entities.map((entity) => ({
      ...entity,
      viewerPath: viewerPathFor(entity.docId, entity.name),
    })),
    edges: snapshot.atlas.edges,
    backlinksByDoc: snapshot.atlas.backlinksByDoc,
    connectedDocIds: snapshot.atlas.connectedDocIds,
    diagnostics: snapshot.atlas.diagnostics,
    warnings: snapshot.warnings,
    suggestedViewerPaths: [
      ...snapshot.atlas.entities.map((entity) => ({
        label: `${entity.name} (${entity.docId})`,
        docId: entity.docId,
        entity: entity.name,
        path: viewerPathFor(entity.docId, entity.name),
      })),
      ...snapshot.documents
        .filter((item) => item.entities.length === 0)
        .map((item) => ({
          label: item.document.title,
          docId: item.document.id,
          path: viewerPathFor(item.document.id),
        })),
    ],
  };
}

export async function serveMcpOverStdio(
  serviceOrRegistry: ContextService | WorkspaceRegistry,
  options: McpServerOptions = {},
): Promise<McpServer> {
  const server = createMcpServer(serviceOrRegistry, options);
  await server.connect(new StdioServerTransport());
  return server;
}

function toToolResult(result: Result<unknown>): CallToolResult {
  if (result.ok) {
    return { content: [{ type: "text", text: JSON.stringify(result.value, null, 2) }] };
  }
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: result.error }, null, 2) }] };
}
