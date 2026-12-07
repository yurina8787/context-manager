import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ContextAtlasSnapshot, ContextService } from "../../app/context-service.js";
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
import type { Result } from "../../domain/types.js";

export const SERVER_NAME = "context-manager";
export const SERVER_VERSION = "0.1.0";

const INSTRUCTIONS = [
  "Context documents are Markdown specs, skills, decisions, architecture notes, guides, and references kept for coding agents.",
  "Search with context_list_documents, read one with context_get_document, inspect the ER graph/backlinks/diagnostics with context_get_atlas, and save with context_upsert_document",
  "(omitted fields keep their stored values).",
  "To show documents in T3 Code, call context_render_t3_view and pass its `html` to html_preview, then html_render with its `title`, or open viewer paths returned by context_get_atlas in the T3 Preview panel.",
].join(" ");

export function createMcpServer(service: ContextService): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "context_list_documents",
    {
      title: "List context documents",
      description:
        "Search and filter context documents. Returns ranked summaries (without bodies), the total match count, category/status/tag counts, and any warnings for skipped files.",
      inputSchema: DocumentQueryInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => toToolResult(await service.listDocuments(toDocumentQuery(input))),
  );

  server.registerTool(
    "context_get_document",
    {
      title: "Get a context document",
      description: "Return one document, including its Markdown body.",
      inputSchema: DocumentIdInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => toToolResult(await service.getDocument(id)),
  );

  server.registerTool(
    "context_upsert_document",
    {
      title: "Create or update a context document",
      description:
        "Create a document (title required) or update an existing one. Omitted fields keep their stored values. " +
        "Identical content is a no-op (change: 'unchanged'). Pass expectedUpdatedAt to fail with a conflict if someone else changed it.",
      inputSchema: UpsertDocumentInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => toToolResult(await service.upsertDocument(input)),
  );

  server.registerTool(
    "context_delete_document",
    {
      title: "Delete a context document",
      description: "Permanently delete one document.",
      inputSchema: DocumentIdInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ id }) => toToolResult(await service.deleteDocument(id)),
  );

  server.registerTool(
    "context_render_t3_view",
    {
      title: "Render documents for T3 Code",
      description:
        "Render matching documents as one self-contained interactive HTML page (search, filters, document switcher, TOC, and compact ER diagram when ER blocks exist). " +
        "Returns JSON { title, documentCount, selectedId, html, warnings }; pass `html` to T3 html_preview, then html_render with `title`.",
      inputSchema: RenderViewInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => toToolResult(await service.renderT3View(toRenderViewRequest(input))),
  );

  server.registerTool(
    "context_get_atlas",
    {
      title: "Get Context Atlas graph and diagnostics",
      description:
        "Inspect the Context Atlas ER entities, relation edges, backlinks, orphan/broken-link diagnostics, and suggested T3 Preview viewer query paths (/?doc=<id>&entity=<name>).",
      inputSchema: GetAtlasInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      const result = await service.getAtlas(toAtlasRequest(input));
      return toToolResult(result.ok ? { ok: true, value: formatAtlasResponse(result.value) } : result);
    },
  );

  return server;
}

function formatAtlasResponse(snapshot: ContextAtlasSnapshot) {
  const viewerPathFor = (docId: string, entity?: string): string => {
    const params = new URLSearchParams({ doc: docId });
    if (entity !== undefined) {
      params.set("entity", entity);
    }
    return `/?${params.toString()}`;
  };
  const selectedViewerPath =
    snapshot.selectedId !== null
      ? viewerPathFor(snapshot.selectedId, snapshot.selectedEntity ?? undefined)
      : "/";

  return {
    title: snapshot.title,
    selectedId: snapshot.selectedId,
    selectedEntity: snapshot.selectedEntity,
    selectedViewerPath,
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

export async function serveMcpOverStdio(service: ContextService): Promise<McpServer> {
  const server = createMcpServer(service);
  await server.connect(new StdioServerTransport());
  return server;
}

function toToolResult(result: Result<unknown>): CallToolResult {
  if (result.ok) {
    return { content: [{ type: "text", text: JSON.stringify(result.value, null, 2) }] };
  }
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: result.error }, null, 2) }] };
}
