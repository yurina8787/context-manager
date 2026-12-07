import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FileDocumentRepository } from "../../src/adapters/fs/file-document-repository.js";
import { InMemoryDocumentRepository } from "../../src/adapters/memory/in-memory-document-repository.js";
import { ContextService } from "../../src/app/context-service.js";
import type { DocumentRepository } from "../../src/domain/ports.js";
import type { DocumentId, DomainErrorKind, Result } from "../../src/domain/types.js";
import { FakeClock } from "../support/clock.js";
import { documentId, makeDocument, tag } from "../support/documents.js";
import { makeTempDir } from "../support/temp-dir.js";

const adapters: ReadonlyArray<[string, () => DocumentRepository]> = [
  ["memory", () => new InMemoryDocumentRepository()],
  ["fs", () => new FileDocumentRepository(makeTempDir())],
];

function value<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`expected ok, got ${result.error.kind}: ${result.error.message}`);
  }
  return result.value;
}

function errorKind(result: Result<unknown>): DomainErrorKind | "ok" {
  return result.ok ? "ok" : result.error.kind;
}

describe.each(adapters)("DocumentRepository contract (%s)", (_name, createRepository) => {
  it("starts empty and round-trips saved documents", async () => {
    const repository = createRepository();
    const document = makeDocument({ id: "alpha", tags: ["one", "two"], body: "## Body\n\ntext" });

    expect(await repository.list()).toEqual({ ok: true, value: { documents: [], warnings: [] } });
    expect(await repository.save(document)).toEqual({ ok: true, value: document });
    expect(await repository.getById(document.id)).toEqual({ ok: true, value: document });
  });

  it("lists documents sorted by id and replaces on save", async () => {
    const repository = createRepository();
    await repository.save(makeDocument({ id: "charlie" }));
    await repository.save(makeDocument({ id: "alpha" }));
    await repository.save(makeDocument({ id: "bravo", title: "Old" }));
    await repository.save(makeDocument({ id: "bravo", title: "New" }));

    const listed = value(await repository.list());

    expect(listed.documents.map((document) => document.id)).toEqual(["alpha", "bravo", "charlie"]);
    expect(listed.documents[1]?.title).toBe("New");
    expect(listed.warnings).toEqual([]);
  });

  it("deletes once and then reports not_found", async () => {
    const repository = createRepository();
    const document = makeDocument({ id: "gone" });
    await repository.save(document);

    expect(await repository.delete(document.id)).toEqual({ ok: true, value: "gone" });
    expect(errorKind(await repository.getById(document.id))).toBe("not_found");
    expect(errorKind(await repository.delete(document.id))).toBe("not_found");
  });

  it("rejects ids that are not kebab-case, including traversal attempts", async () => {
    const repository = createRepository();
    for (const raw of ["../escape", "a/b", "UPPER", ""]) {
      const id = raw as DocumentId;
      expect(errorKind(await repository.getById(id))).toBe("validation_error");
      expect(errorKind(await repository.delete(id))).toBe("validation_error");
      expect(errorKind(await repository.save({ ...makeDocument(), id }))).toBe("validation_error");
    }
    expect(await repository.list()).toEqual({ ok: true, value: { documents: [], warnings: [] } });
  });

  it("rejects invalid document invariants on save", async () => {
    const repository = createRepository();
    const invalidTitle = await repository.save(makeDocument({ id: "bad-title", title: "   " }));
    const invalidTimestamp = await repository.save(makeDocument({ id: "bad-time", createdAt: "not-a-timestamp" }));

    expect(errorKind(invalidTitle)).toBe("validation_error");
    expect(errorKind(invalidTimestamp)).toBe("validation_error");
    expect(await repository.list()).toEqual({ ok: true, value: { documents: [], warnings: [] } });
  });
});

describe.each(adapters)("ContextService (%s)", (_name, createRepository) => {
  const setup = () => new ContextService({ repository: createRepository(), clock: new FakeClock() });

  it("creates with defaults and timestamps from the clock", async () => {
    const service = setup();

    const outcome = value(await service.upsertDocument({ id: documentId("new-doc"), title: "New doc" }));

    expect(outcome).toEqual({
      change: "created",
      document: {
        id: "new-doc",
        title: "New doc",
        summary: "",
        category: "note",
        status: "active",
        tags: [],
        body: "",
        createdAt: "2026-01-01T00:00:01.000Z",
        updatedAt: "2026-01-01T00:00:01.000Z",
      },
    });
    expect(value(await service.getDocument(documentId("new-doc")))).toEqual(outcome.document);
  });

  it("is idempotent: identical upserts change nothing, real changes keep createdAt and bump updatedAt", async () => {
    const service = setup();
    const input = { id: documentId("idem"), title: "Idempotent", tags: [tag("a")], body: "Body" };

    const created = value(await service.upsertDocument(input));
    const repeated = value(await service.upsertDocument(input));
    const updated = value(await service.upsertDocument({ ...input, body: "Changed" }));

    expect(repeated.change).toBe("unchanged");
    expect(repeated.document).toEqual(created.document);
    expect(updated.change).toBe("updated");
    expect(updated.document.createdAt).toBe(created.document.createdAt);
    expect(updated.document.updatedAt).toBe("2026-01-01T00:00:02.000Z");
    expect(value(await service.getDocument(documentId("idem"))).body).toBe("Changed");
  });

  it("merges partial updates into the stored document", async () => {
    const service = setup();
    await service.upsertDocument({
      id: documentId("partial"),
      title: "Partial",
      summary: "Keep me",
      category: "guide",
      tags: [tag("keep")],
      body: "Keep body",
    });

    const outcome = value(await service.upsertDocument({ id: documentId("partial"), status: "archived" }));

    expect(outcome.document).toMatchObject({
      title: "Partial",
      summary: "Keep me",
      category: "guide",
      status: "archived",
      tags: ["keep"],
      body: "Keep body",
    });
  });

  it("requires a title only when creating", async () => {
    const result = await setup().upsertDocument({ id: documentId("untitled") });

    expect(result).toMatchObject({
      ok: false,
      error: { kind: "validation_error", issues: [{ path: "title" }] },
    });
  });

  it("guards updates with expectedUpdatedAt", async () => {
    const service = setup();
    const created = value(await service.upsertDocument({ id: documentId("guarded"), title: "v1" }));

    const stale = await service.upsertDocument({
      id: documentId("guarded"),
      title: "v2",
      expectedUpdatedAt: "2025-01-01T00:00:00.000Z",
    });
    const fresh = await service.upsertDocument({
      id: documentId("guarded"),
      title: "v2",
      expectedUpdatedAt: created.document.updatedAt,
    });
    const missing = await service.upsertDocument({
      id: documentId("nope"),
      title: "x",
      expectedUpdatedAt: created.document.updatedAt,
    });

    expect(errorKind(stale)).toBe("conflict");
    expect(value(fresh).change).toBe("updated");
    expect(errorKind(missing)).toBe("conflict");
    expect(errorKind(await service.getDocument(documentId("nope")))).toBe("not_found");
  });

  it("eliminates TOCTOU races when concurrent upserts share expectedUpdatedAt", async () => {
    const service = setup();
    const created = value(await service.upsertDocument({ id: documentId("raced"), title: "Initial" }));
    const expectedUpdatedAt = created.document.updatedAt;

    const results = await Promise.all([
      service.upsertDocument({ id: documentId("raced"), title: "Writer A", expectedUpdatedAt }),
      service.upsertDocument({ id: documentId("raced"), title: "Writer B", expectedUpdatedAt }),
    ]);

    const succeeded = results.filter((result) => result.ok);
    const failed = results.filter((result) => !result.ok);
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(succeeded[0]?.ok && succeeded[0].value.change).toBe("updated");
    expect(!failed[0]?.ok && failed[0]?.error.kind).toBe("conflict");

    const stored = value(await service.getDocument(documentId("raced")));
    expect(stored.title).toBe(succeeded[0]?.ok ? succeeded[0].value.document.title : "");
  });

  it("eliminates TOCTOU races even when two concurrent upserts land within the same millisecond", async () => {
    const fixedIso = "2026-06-01T12:00:00.000Z";
    const service = new ContextService({ repository: createRepository(), clock: { nowIso: () => fixedIso } });
    const created = value(await service.upsertDocument({ id: documentId("same-ms"), title: "Initial" }));

    const results = await Promise.all([
      service.upsertDocument({ id: documentId("same-ms"), title: "Writer A", expectedUpdatedAt: created.document.updatedAt }),
      service.upsertDocument({ id: documentId("same-ms"), title: "Writer B", expectedUpdatedAt: created.document.updatedAt }),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok && result.error.kind === "conflict")).toHaveLength(1);
  });

  it("lists with search, filters, limit and corpus-wide facets", async () => {
    const service = setup();
    await service.upsertDocument({
      id: documentId("mcp-tools"),
      title: "MCP tools",
      category: "reference",
      tags: [tag("mcp")],
    });
    await service.upsertDocument({
      id: documentId("viewer"),
      title: "Viewer",
      category: "guide",
      body: "Uses mcp too",
    });
    await service.upsertDocument({ id: documentId("unrelated"), title: "Unrelated", category: "note" });

    const listing = value(await service.listDocuments({ text: "mcp", limit: 1 }));

    expect(listing.total).toBe(2);
    expect(listing.items.map((item) => item.id)).toEqual(["mcp-tools"]);
    expect(listing.items[0]).not.toHaveProperty("body");
    expect(listing.facets.categories).toMatchObject({ reference: 1, guide: 1, note: 1 });
    expect(listing.warnings).toEqual([]);
    expect(value(await service.listDocuments({ category: "guide" })).items.map((item) => item.id)).toEqual(["viewer"]);
  });

  it("renders a single document view with safe HTML and TOC", async () => {
    const service = setup();
    await service.upsertDocument({
      id: documentId("doc-view"),
      title: "Doc view",
      body: "## Intro\n\n<script>alert(1)</script>\n\n## Details\n\nText.",
    });

    const rendered = value(await service.getDocumentView(documentId("doc-view")));

    expect(rendered.document.id).toBe("doc-view");
    expect(rendered.html).toContain('<h2 id="intro">Intro</h2>');
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.toc).toEqual([
      { depth: 2, text: "Intro", anchor: "intro" },
      { depth: 2, text: "Details", anchor: "details" },
    ]);
    expect(errorKind(await service.getDocumentView(documentId("missing")))).toBe("not_found");
  });

  it("deletes documents and reports not_found on repeat", async () => {
    const service = setup();
    await service.upsertDocument({ id: documentId("temp"), title: "Temp" });

    expect(await service.deleteDocument(documentId("temp"))).toEqual({ ok: true, value: { id: "temp" } });
    expect(errorKind(await service.deleteDocument(documentId("temp")))).toBe("not_found");
  });

  it("renders a T3 view and fragment, honoring selection and filters", async () => {
    const service = setup();
    await service.upsertDocument({
      id: documentId("first"),
      title: "First",
      category: "guide",
      body: "## One\n\n## Two",
    });
    await service.upsertDocument({ id: documentId("second"), title: "Second", category: "note" });

    const all = value(await service.renderT3View({ selectedId: documentId("first"), title: "My docs" }));
    const filtered = value(await service.renderT3View({ category: "note", selectedId: documentId("first") }));
    const empty = value(await service.renderT3View({ text: "zzz" }));
    const fragment = value(await service.renderT3Fragment({ selectedId: documentId("second"), title: "Frag" }));

    expect(all).toMatchObject({ title: "My docs", documentCount: 2, selectedId: "first", warnings: [] });
    expect(all.html).toContain("<title>My docs</title>");
    expect(all.html).toContain('<h2 id="first--one">One</h2>');
    expect(filtered).toMatchObject({ title: "Context documents", documentCount: 2, selectedId: "first", warnings: [] });
    expect(empty).toMatchObject({ documentCount: 0, selectedId: null, warnings: [] });
    expect(empty.html).toContain("No documents to show.");
    expect(fragment).toMatchObject({ title: "Frag", documentCount: 2, selectedId: "second", warnings: [] });
    expect(fragment.fragment).not.toContain("<!doctype html>");
    expect(fragment.fragment).toContain('data-cm-selected="second"');
    expect(errorKind(await service.renderT3View({ selectedId: documentId("missing") }))).toBe("not_found");
  });

  it("refuses to render views that exceed the html_render size limit", async () => {
    const service = setup();
    for (let index = 0; index < 3; index += 1) {
      await service.upsertDocument({ id: documentId(`big-${index}`), title: "Big", body: "x".repeat(200_000) });
    }

    const result = await service.renderT3View();

    expect(result).toMatchObject({ ok: false, error: { kind: "validation_error", issues: [{ path: "limit" }] } });
    expect(value(await service.renderT3View({ limit: 1 })).documentCount).toBe(1);
  });

  it("builds a ContextAtlasSnapshot with rendered HTML, raw markdown, ER entities, backlinks, and diagnostics", async () => {
    const service = setup();
    await service.upsertDocument({
      id: documentId("order-spec"),
      title: "Order Spec",
      category: "spec",
      body: [
        "See [[user-spec]] and [[missing-spec]].",
        "",
        "```er",
        JSON.stringify({
          name: "Order",
          kind: "table",
          fields: [{ name: "user_id", type: "uuid", key: "fk", references: "User.id" }],
          relations: [{ to: "User", label: "placed_by", cardinality: "N:1" }],
        }),
        "```",
      ].join("\n"),
    });
    await service.upsertDocument({
      id: documentId("user-spec"),
      title: "User Spec",
      category: "spec",
      body: [
        "```er",
        JSON.stringify({
          name: "User",
          kind: "table",
          fields: [{ name: "id", type: "uuid", key: "pk" }],
        }),
        "```",
      ].join("\n"),
    });
    await service.upsertDocument({
      id: documentId("orphan-note"),
      title: "Orphan Note",
      category: "note",
      body: "Standalone.",
    });

    const snapshot = value(await service.getAtlas({ selectedEntity: "User" }));

    expect(snapshot.title).toBe("Context Atlas");
    expect(snapshot.selectedId).toBe("user-spec");
    expect(snapshot.selectedEntity).toBe("User");
    expect(snapshot.documents).toHaveLength(3);
    const userDoc = snapshot.documents.find((item) => item.document.id === "user-spec");
    expect(userDoc?.rawMarkdown).toContain("id: user-spec");
    expect(userDoc?.entities.map((e) => e.name)).toEqual(["User"]);
    expect(userDoc?.backlinks.map((b) => b.reason)).toEqual(["er_relation", "er_relation", "wiki_link"]);
    expect(snapshot.atlas.connectedDocIds).toEqual(["order-spec", "user-spec"]);
    expect(snapshot.atlas.diagnostics.map((d) => d.kind)).toEqual(
      expect.arrayContaining(["broken_wiki_link", "orphan_document"]),
    );
    expect(errorKind(await service.getAtlas({ selectedId: documentId("missing") }))).toBe("not_found");
  });
});

describe("ContextService compile-time type safety", () => {
  it("rejects untyped inputs at compile time and performs no boundary Zod parsing internally", () => {
    const source = readFileSync(path.resolve("src/app/context-service.ts"), "utf8");
    expect(source).not.toMatch(/\bparse(DocumentId|DocumentQueryInput|UpsertDocumentInput|RenderViewInput)\b/);

    const checkTypes = (service: ContextService) => {
      // @ts-expect-error raw string is not a branded DocumentId
      void service.getDocument("plain-string");
      // @ts-expect-error raw string is not a branded DocumentId
      void service.getDocumentView("plain-string");
      // @ts-expect-error raw string is not a branded DocumentId
      void service.deleteDocument("plain-string");
      // @ts-expect-error unknown query property must be rejected
      void service.listDocuments({ bogus: true });
      // @ts-expect-error raw string id is not a branded DocumentId
      void service.upsertDocument({ id: "plain-string", title: "No" });
      // @ts-expect-error unknown render property must be rejected
      void service.renderT3View({ bogus: true });
      // @ts-expect-error unknown fragment property must be rejected
      void service.renderT3Fragment({ bogus: true });
      // @ts-expect-error unknown atlas property must be rejected
      void service.getAtlas({ bogus: true });
    };
    expect(typeof checkTypes).toBe("function");
  });
});
