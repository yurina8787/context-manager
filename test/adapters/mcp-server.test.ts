import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { FileDocumentRepository } from "../../src/adapters/fs/file-document-repository.js";
import { createMcpServer, type McpServerOptions } from "../../src/adapters/mcp/server.js";
import { ContextService } from "../../src/app/context-service.js";
import { FakeClock } from "../support/clock.js";
import { makeTempDir } from "../support/temp-dir.js";

const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

async function connect(options?: McpServerOptions) {
  const docsDir = makeTempDir();
  const service = new ContextService({ repository: new FileDocumentRepository(docsDir), clock: new FakeClock() });
  const server = createMcpServer(service, options);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  clients.push(client);
  return { client, docsDir };
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text: string }>;
  const text = content[0]?.text ?? "";
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { isError: result.isError === true, text, json: json as Record<string, any> };
}

describe("MCP server", () => {
  it("advertises the eight tools with JSON schemas derived from the contracts", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));

    expect(Object.keys(byName).sort()).toEqual([
      "context_delete_document",
      "context_get_atlas",
      "context_get_document",
      "context_list_documents",
      "context_list_projects",
      "context_render_t3_view",
      "context_sync_project",
      "context_upsert_document",
    ]);
    const upsert = byName.context_upsert_document?.inputSchema as unknown as {
      properties: Record<string, { pattern?: string; enum?: string[] }>;
      required: string[];
      additionalProperties: boolean;
    };
    expect(upsert.required).toEqual(["id"]);
    expect(upsert.additionalProperties).toBe(false);
    expect(upsert.properties.id?.pattern).toBe("^[a-z0-9]+(?:-[a-z0-9]+)*$");
    expect(upsert.properties.category?.enum).toEqual(["spec", "skill", "decision", "architecture", "guide", "reference", "note"]);
    expect(byName.context_delete_document?.annotations?.destructiveHint).toBe(true);
    expect(byName.context_render_t3_view?.annotations?.readOnlyHint).toBe(true);
    expect(byName.context_get_atlas?.annotations?.readOnlyHint).toBe(true);
  });

  it("upserts, reads, lists and deletes documents with real effects on disk", async () => {
    const { client, docsDir } = await connect();
    const file = path.join(docsDir, "mcp-notes.md");

    const created = await call(client, "context_upsert_document", {
      id: "  mcp-notes  ",
      title: "  MCP   notes ",
      category: "reference",
      tags: ["MCP", "mcp"],
      body: "## Tools\n\nFive of them.",
    });
    expect(created.isError).toBe(false);
    expect(created.json).toMatchObject({ change: "created", document: { id: "mcp-notes", title: "MCP notes", tags: ["mcp"] } });
    expect(readFileSync(file, "utf8")).toContain('title: "MCP notes"');

    const repeated = await call(client, "context_upsert_document", { id: "mcp-notes", title: "MCP notes" });
    expect(repeated.json.change).toBe("unchanged");

    const fetched = await call(client, "context_get_document", { id: "mcp-notes" });
    expect(fetched.json).toMatchObject({ id: "mcp-notes", body: "## Tools\n\nFive of them.", category: "reference" });

    const listed = await call(client, "context_list_documents", { query: "five" });
    expect(listed.json.total).toBe(1);
    expect(listed.json.items[0]).toMatchObject({ id: "mcp-notes", title: "MCP notes" });
    expect(listed.json.items[0]).not.toHaveProperty("body");

    const deleted = await call(client, "context_delete_document", { id: "mcp-notes" });
    expect(deleted.json).toEqual({ id: "mcp-notes" });
    expect(existsSync(file)).toBe(false);
  });

  it("returns domain errors as structured isError results", async () => {
    const { client } = await connect();
    await call(client, "context_upsert_document", { id: "guarded", title: "Guarded" });

    const missing = await call(client, "context_get_document", { id: "missing" });
    const conflict = await call(client, "context_upsert_document", {
      id: "guarded",
      title: "Changed",
      expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
    });
    const untitled = await call(client, "context_upsert_document", { id: "untitled" });

    expect(missing).toMatchObject({ isError: true, json: { error: { kind: "not_found", id: "missing" } } });
    expect(conflict).toMatchObject({ isError: true, json: { error: { kind: "conflict", id: "guarded" } } });
    expect(untitled).toMatchObject({ isError: true, json: { error: { kind: "validation_error", issues: [{ path: "title" }] } } });
  });

  it("rejects malformed arguments before they reach the service", async () => {
    const { client, docsDir } = await connect();

    const traversal = await call(client, "context_get_document", { id: "../../etc/passwd" });
    const badCategory = await call(client, "context_upsert_document", { id: "x", title: "X", category: "misc" });
    const unknownField = await call(client, "context_list_documents", { bogus: 1 });

    for (const result of [traversal, badCategory, unknownField]) {
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/validation/i);
    }
    expect(badCategory.text).toContain("category");
    expect(existsSync(path.join(docsDir, "x.md"))).toBe(false);
  });

  it("renders a T3 view whose html is ready for html_render", async () => {
    const { client } = await connect();
    await call(client, "context_upsert_document", { id: "alpha", title: "Alpha", body: "# A\n\n## B" });
    await call(client, "context_upsert_document", { id: "beta", title: "Beta <script>", category: "decision" });

    const view = await call(client, "context_render_t3_view", { selectedId: "beta", title: "Project context" });

    expect(view.isError).toBe(false);
    expect(Object.keys(view.json).sort()).toEqual(["documentCount", "html", "selectedId", "title", "warnings"]);
    expect(view.json).toMatchObject({ title: "Project context", documentCount: 2, selectedId: "beta", warnings: [] });
    const html = view.json.html as string;
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("Beta &lt;script&gt;");
    expect(html).toContain('<h1 id="alpha--a">A</h1>');
    expect(html).not.toMatch(/\dd?vh\b|height:\s*100%/);
  });

  it("surfaces warnings in list and render tools while still returning valid documents", async () => {
    const { client, docsDir } = await connect();
    await call(client, "context_upsert_document", { id: "valid-doc", title: "Valid doc" });
    writeFileSync(path.join(docsDir, "Bad_Name.md"), "# Bad name");
    writeFileSync(path.join(docsDir, "broken.md"), "missing frontmatter");

    const listed = await call(client, "context_list_documents", {});
    expect(listed.isError).toBe(false);
    expect(listed.json.total).toBe(1);
    expect(listed.json.items.map((item: { id: string }) => item.id)).toEqual(["valid-doc"]);
    expect(listed.json.warnings).toMatchObject([
      { file: "Bad_Name.md", kind: "invalid_filename" },
      { file: "broken.md", kind: "invalid_document", issues: [{ path: "frontmatter" }] },
    ]);

    const view = await call(client, "context_render_t3_view", {});
    expect(view.isError).toBe(false);
    expect(view.json.documentCount).toBe(1);
    expect(view.json.warnings).toMatchObject([
      { file: "Bad_Name.md", kind: "invalid_filename" },
      { file: "broken.md", kind: "invalid_document" },
    ]);
    expect(view.json.html).toContain("data-cm-warnings");
    expect(view.json.html).toContain("Valid doc");
  });

  it("exposes ER entities, edges, backlinks, diagnostics, and suggested viewer paths via context_get_atlas", async () => {
    const { client } = await connect();
    await call(client, "context_upsert_document", {
      id: "doc-spec",
      title: "Doc Spec",
      category: "spec",
      body: [
        "Uses [[storage-spec]].",
        "",
        "```er",
        JSON.stringify({
          name: "ContextDocument",
          kind: "table",
          fields: [{ name: "id", type: "varchar(80)", key: "pk" }],
          relations: [{ to: "DocumentFile", label: "persists_as", cardinality: "1:1" }],
        }),
        "```",
      ].join("\n"),
    });
    await call(client, "context_upsert_document", {
      id: "storage-spec",
      title: "Storage Spec",
      category: "decision",
      body: [
        "```er",
        JSON.stringify({
          name: "DocumentFile",
          kind: "table",
          fields: [{ name: "path", type: "text", key: "pk" }],
        }),
        "```",
      ].join("\n"),
    });
    await call(client, "context_upsert_document", {
      id: "orphan-doc",
      title: "Orphan",
      category: "note",
      body: "No links.",
    });

    const atlas = await call(client, "context_get_atlas", { selectedEntity: "DocumentFile" });

    expect(atlas.isError).toBe(false);
    expect(atlas.json).toMatchObject({
      selectedId: "storage-spec",
      selectedEntity: "DocumentFile",
      selectedViewerPath: "/projects/default/docs/storage-spec?entity=DocumentFile",
      connectedDocIds: ["doc-spec", "storage-spec"],
    });
    expect(atlas.json.entities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "ContextDocument", viewerPath: "/projects/default/docs/doc-spec?entity=ContextDocument" }),
        expect.objectContaining({ name: "DocumentFile", viewerPath: "/projects/default/docs/storage-spec?entity=DocumentFile" }),
      ]),
    );
    expect(atlas.json.edges).toHaveLength(1);
    expect(atlas.json.backlinksByDoc["storage-spec"]).toHaveLength(2);
    expect(atlas.json.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "orphan_document", docId: "orphan-doc" })]),
    );
    expect(atlas.json.suggestedViewerPaths).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          docId: "doc-spec",
          entity: "ContextDocument",
          path: "/projects/default/docs/doc-spec?entity=ContextDocument",
        }),
        expect.objectContaining({ docId: "orphan-doc", path: "/projects/default/docs/orphan-doc" }),
      ]),
    );
  });

  it("includes auto-started viewer endpoint metadata when ensureViewer is configured", async () => {
    let startCalls = 0;
    const { client } = await connect({
      ensureViewer: async () => {
        startCalls += 1;
        return { url: "http://127.0.0.1:43210/", port: 43210 };
      },
    });

    await call(client, "context_upsert_document", {
      id: "alpha-spec",
      title: "Alpha Spec",
      category: "spec",
      body: '```er\n{"name":"Alpha","kind":"table","fields":[{"name":"id","type":"uuid","key":"pk"}]}\n```',
    });

    const atlas = await call(client, "context_get_atlas", { selectedEntity: "Alpha" });

    expect(atlas.isError).toBe(false);
    expect(startCalls).toBe(1);
    expect(atlas.json).toMatchObject({
      selectedViewerPath: "/projects/default/docs/alpha-spec?entity=Alpha",
      viewer: {
        port: 43210,
        url: "http://127.0.0.1:43210/",
        path: "/projects/default/docs/alpha-spec?entity=Alpha",
        fullUrl: "http://127.0.0.1:43210/projects/default/docs/alpha-spec?entity=Alpha",
      },
    });
  });

  it("still returns atlas data with viewerError if ensureViewer fails", async () => {
    const { client } = await connect({
      ensureViewer: async () => {
        throw new Error("port bind refused");
      },
    });

    const atlas = await call(client, "context_get_atlas", {});

    expect(atlas.isError).toBe(false);
    expect(atlas.json).toMatchObject({
      selectedViewerPath: "/projects/default",
      viewerError: "port bind refused",
    });
  });
});
