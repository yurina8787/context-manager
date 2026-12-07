import { describe, expect, it } from "vitest";
import { FileDocumentRepository } from "../../src/adapters/fs/file-document-repository.js";
import { InMemoryDocumentRepository } from "../../src/adapters/memory/in-memory-document-repository.js";
import { ContextService } from "../../src/app/context-service.js";
import type { DocumentRepository } from "../../src/domain/ports.js";
import type { DocumentId, DomainErrorKind, Result } from "../../src/domain/types.js";
import { FakeClock } from "../support/clock.js";
import { makeDocument } from "../support/documents.js";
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

    const outcome = value(await service.upsertDocument({ id: "new-doc", title: "New doc" }));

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
    expect(value(await service.getDocument("new-doc"))).toEqual(outcome.document);
  });

  it("is idempotent: identical upserts change nothing, real changes keep createdAt and bump updatedAt", async () => {
    const service = setup();
    const input = { id: "idem", title: "Idempotent", tags: ["a"], body: "Body" };

    const created = value(await service.upsertDocument(input));
    const repeated = value(await service.upsertDocument(input));
    const updated = value(await service.upsertDocument({ ...input, body: "Changed" }));

    expect(repeated.change).toBe("unchanged");
    expect(repeated.document).toEqual(created.document);
    expect(updated.change).toBe("updated");
    expect(updated.document.createdAt).toBe(created.document.createdAt);
    expect(updated.document.updatedAt).toBe("2026-01-01T00:00:02.000Z");
    expect(value(await service.getDocument("idem")).body).toBe("Changed");
  });

  it("merges partial updates into the stored document", async () => {
    const service = setup();
    await service.upsertDocument({
      id: "partial",
      title: "Partial",
      summary: "Keep me",
      category: "guide",
      tags: ["keep"],
      body: "Keep body",
    });

    const outcome = value(await service.upsertDocument({ id: "partial", status: "archived" }));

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
    const result = await setup().upsertDocument({ id: "untitled" });

    expect(result).toMatchObject({
      ok: false,
      error: { kind: "validation_error", issues: [{ path: "title" }] },
    });
  });

  it("guards updates with expectedUpdatedAt", async () => {
    const service = setup();
    const created = value(await service.upsertDocument({ id: "guarded", title: "v1" }));

    const stale = await service.upsertDocument({ id: "guarded", title: "v2", expectedUpdatedAt: "2025-01-01T00:00:00.000Z" });
    const fresh = await service.upsertDocument({
      id: "guarded",
      title: "v2",
      expectedUpdatedAt: created.document.updatedAt,
    });
    const missing = await service.upsertDocument({ id: "nope", title: "x", expectedUpdatedAt: created.document.updatedAt });

    expect(errorKind(stale)).toBe("conflict");
    expect(value(fresh).change).toBe("updated");
    expect(errorKind(missing)).toBe("conflict");
    expect(errorKind(await service.getDocument("nope"))).toBe("not_found");
  });

  it("eliminates TOCTOU races when concurrent upserts share expectedUpdatedAt", async () => {
    const service = setup();
    const created = value(await service.upsertDocument({ id: "raced", title: "Initial" }));
    const expectedUpdatedAt = created.document.updatedAt;

    const results = await Promise.all([
      service.upsertDocument({ id: "raced", title: "Writer A", expectedUpdatedAt }),
      service.upsertDocument({ id: "raced", title: "Writer B", expectedUpdatedAt }),
    ]);

    const succeeded = results.filter((result) => result.ok);
    const failed = results.filter((result) => !result.ok);
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(succeeded[0]?.ok && succeeded[0].value.change).toBe("updated");
    expect(!failed[0]?.ok && failed[0]?.error.kind).toBe("conflict");

    const stored = value(await service.getDocument("raced"));
    expect(stored.title).toBe(succeeded[0]?.ok ? succeeded[0].value.document.title : "");
  });

  it("lists with search, filters, limit and corpus-wide facets", async () => {
    const service = setup();
    await service.upsertDocument({ id: "mcp-tools", title: "MCP tools", category: "reference", tags: ["mcp"] });
    await service.upsertDocument({ id: "viewer", title: "Viewer", category: "guide", body: "Uses mcp too" });
    await service.upsertDocument({ id: "unrelated", title: "Unrelated", category: "note" });

    const listing = value(await service.listDocuments({ query: "mcp", limit: 1 }));

    expect(listing.total).toBe(2);
    expect(listing.items.map((item) => item.id)).toEqual(["mcp-tools"]);
    expect(listing.items[0]).not.toHaveProperty("body");
    expect(listing.facets.categories).toMatchObject({ reference: 1, guide: 1, note: 1 });
    expect(value(await service.listDocuments({ category: "guide" })).items.map((item) => item.id)).toEqual(["viewer"]);
    expect(errorKind(await service.listDocuments({ limit: -1 }))).toBe("validation_error");
  });

  it("deletes documents and validates ids at the boundary", async () => {
    const service = setup();
    await service.upsertDocument({ id: "temp", title: "Temp" });

    expect(await service.deleteDocument("temp")).toEqual({ ok: true, value: { id: "temp" } });
    expect(errorKind(await service.deleteDocument("temp"))).toBe("not_found");
    expect(errorKind(await service.getDocument("../../etc/passwd"))).toBe("validation_error");
    expect(errorKind(await service.deleteDocument({ id: "temp" }))).toBe("validation_error");
  });

  it("renders a T3 view, honoring selection and filters", async () => {
    const service = setup();
    await service.upsertDocument({ id: "first", title: "First", category: "guide", body: "## One\n\n## Two" });
    await service.upsertDocument({ id: "second", title: "Second", category: "note" });

    const all = value(await service.renderT3View({ selectedId: "first", title: "My docs" }));
    const filtered = value(await service.renderT3View({ category: "note", selectedId: "first" }));
    const empty = value(await service.renderT3View({ query: "zzz" }));

    expect(all).toMatchObject({ title: "My docs", documentCount: 2, selectedId: "first" });
    expect(all.html).toContain("<title>My docs</title>");
    expect(all.html).toContain('<h2 id="first--one">One</h2>');
    expect(filtered).toMatchObject({ title: "Context documents", documentCount: 2, selectedId: "first" });
    expect(empty).toMatchObject({ documentCount: 0, selectedId: null });
    expect(empty.html).toContain("No documents to show.");
    expect(errorKind(await service.renderT3View({ selectedId: "missing" }))).toBe("not_found");
    expect(errorKind(await service.renderT3View({ bogus: true }))).toBe("validation_error");
  });

  it("refuses to render views that exceed the html_render size limit", async () => {
    const service = setup();
    for (let index = 0; index < 3; index += 1) {
      await service.upsertDocument({ id: `big-${index}`, title: "Big", body: "x".repeat(200_000) });
    }

    const result = await service.renderT3View();

    expect(result).toMatchObject({ ok: false, error: { kind: "validation_error", issues: [{ path: "limit" }] } });
    expect(value(await service.renderT3View({ limit: 1 })).documentCount).toBe(1);
  });
});
