import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ContextService } from "../../app/context-service.js";
import {
  DocumentIdSchema,
  DocumentQueryInputSchema,
  RenderViewInputSchema,
  UpsertDocumentInputSchema,
} from "../../contracts/schemas.js";
import type { Result } from "../../domain/types.js";

export const SERVER_NAME = "context-manager";
export const SERVER_VERSION = "0.1.0";

const INSTRUCTIONS = [
  "Context documents are Markdown notes (architecture, decisions, guides, references) kept for coding agents.",
  "Search with context_list_documents, read one with context_get_document, and save with context_upsert_document",
  "(omitted fields keep their stored values).",
  "To show documents in T3 Code, call context_render_t3_view and pass its `html` to html_preview, then html_render with its `title`.",
].join(" ");

const DocumentIdInputSchema = z.strictObject({ id: DocumentIdSchema });

export function createMcpServer(service: ContextService): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "context_list_documents",
    {
      title: "List context documents",
      description:
        "Search and filter context documents. Returns ranked summaries (without bodies), the total match count, and category/status/tag counts.",
      inputSchema: DocumentQueryInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => toToolResult(await service.listDocuments(input)),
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
        "Render matching documents as one self-contained interactive HTML page (search, filters, document switcher, TOC). " +
        "Returns JSON { title, documentCount, selectedId, html }; pass `html` to T3 html_preview, then html_render with `title`.",
      inputSchema: RenderViewInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => toToolResult(await service.renderT3View(input)),
  );

  return server;
}

/** Serves the tools over stdin/stdout until the client disconnects. */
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
