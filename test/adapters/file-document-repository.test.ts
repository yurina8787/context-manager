import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FileDocumentRepository } from "../../src/adapters/fs/file-document-repository.js";
import { ContextService } from "../../src/app/context-service.js";
import { parseDocumentMarkdown, serializeDocumentMarkdown } from "../../src/domain/markdown.js";
import type { DocumentId } from "../../src/domain/types.js";
import { FakeClock } from "../support/clock.js";
import { documentId, makeDocument } from "../support/documents.js";
import { makeTempDir } from "../support/temp-dir.js";

const runningAsRoot = process.getuid?.() === 0;

function setup() {
  const root = path.join(makeTempDir(), "docs");
  const repository = new FileDocumentRepository(root);
  return { root, repository, service: new ContextService({ repository, clock: new FakeClock() }) };
}

describe("FileDocumentRepository", () => {
  it("writes one canonical Markdown file per document and creates the directory on demand", async () => {
    const { root, repository } = setup();
    const document = makeDocument({ id: "on-disk", title: "On disk", tags: ["fs"], body: "Hello" });

    expect(existsSync(root)).toBe(false);
    expect((await repository.save(document)).ok).toBe(true);

    expect(readdirSync(root)).toEqual(["on-disk.md"]);
    expect(readFileSync(path.join(root, "on-disk.md"), "utf8")).toBe(serializeDocumentMarkdown(document));
  });

  it("treats a missing directory as empty", async () => {
    const { repository } = setup();

    expect(await repository.list()).toEqual({ ok: true, value: { documents: [], warnings: [] } });
    expect((await repository.getById(documentId("absent"))).ok).toBe(false);
  });

  it("leaves no temp files behind and never exposes a partial file under concurrent writes", async () => {
    const { root, repository } = setup();
    const versions = Array.from({ length: 25 }, (_, index) =>
      makeDocument({ id: "contended", title: `Version ${index}`, body: `${index}\n`.repeat(2_000).trimEnd() }),
    );

    const results = await Promise.all(versions.map((version) => repository.save(version)));

    expect(results.every((result) => result.ok)).toBe(true);
    expect(readdirSync(root)).toEqual(["contended.md"]);
    const stored = parseDocumentMarkdown(readFileSync(path.join(root, "contended.md"), "utf8"));
    expect(stored.ok).toBe(true);
    expect(versions).toContainEqual(stored.ok ? stored.value : undefined);
  });

  it.skipIf(runningAsRoot)("reports io_error and keeps the previous file intact when a write fails", async () => {
    const { root, repository } = setup();
    const original = makeDocument({ id: "stable", title: "Original" });
    await repository.save(original);
    const filePath = path.join(root, "stable.md");
    const before = readFileSync(filePath, "utf8");

    // On POSIX, chmod(dir, 0o555) blocks temp file creation and rename.
    // On Windows, directory chmod is ignored by NTFS, whereas chmod(file, 0o444) sets the read-only attribute and makes rename fail with EPERM.
    const lockTarget = process.platform === "win32" ? filePath : root;
    const lockMode = process.platform === "win32" ? 0o444 : 0o555;
    const unlockMode = process.platform === "win32" ? 0o644 : 0o755;

    chmodSync(lockTarget, lockMode);
    try {
      const result = await repository.save({ ...original, title: "Replacement" });

      expect(result).toMatchObject({ ok: false, error: { kind: "io_error" } });
    } finally {
      chmodSync(lockTarget, unlockMode);
    }
    expect(readFileSync(filePath, "utf8")).toBe(before);
    expect(readdirSync(root)).toEqual(["stable.md"]);
  });

  it("refuses to write documents that would not read back", async () => {
    const { root, repository } = setup();

    const result = await repository.save(makeDocument({ id: "bad", title: "  " }));

    expect(result).toMatchObject({ ok: false, error: { kind: "validation_error" } });
    expect(existsSync(root)).toBe(false);
  });

  it("never reads or writes outside rootDir", async () => {
    const { root, repository } = setup();
    mkdirSync(root, { recursive: true });
    const outside = path.join(path.dirname(root), "secret.md");
    writeFileSync(outside, serializeDocumentMarkdown(makeDocument({ id: "secret" })));

    for (const raw of ["../secret", "..%2Fsecret", "/etc/passwd", "secret/../../secret"]) {
      const id = raw as DocumentId;
      expect(await repository.getById(id)).toMatchObject({ ok: false, error: { kind: "validation_error" } });
      expect(await repository.save({ ...makeDocument(), id })).toMatchObject({ ok: false, error: { kind: "validation_error" } });
      expect(await repository.delete(id)).toMatchObject({ ok: false, error: { kind: "validation_error" } });
    }
    expect(existsSync(outside)).toBe(true);
    expect(readdirSync(root)).toEqual([]);
  });

  it("ignores non-markdown, dotfile, and directory entries while warning on invalid markdown filenames", async () => {
    const { root, repository } = setup();
    await repository.save(makeDocument({ id: "real" }));
    writeFileSync(path.join(root, "Bad_Name.md"), "# Not a managed document");
    writeFileSync(path.join(root, "notes.txt"), "plain text");
    writeFileSync(path.join(root, ".hidden.md"), "# Dotfile");
    writeFileSync(path.join(root, ".real.md.123.abc.tmp"), "leftover");
    mkdirSync(path.join(root, "folder.md"));

    const listed = await repository.list();

    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value.documents.map((document) => document.id)).toEqual(["real"]);
      expect(listed.value.warnings).toMatchObject([
        { file: "Bad_Name.md", kind: "invalid_filename" },
      ]);
    }
  });

  it("returns valid documents alongside deterministic warnings for corrupted and mismatched files", async () => {
    const { root, repository } = setup();
    await repository.save(makeDocument({ id: "good" }));
    writeFileSync(path.join(root, "Bad_Name.md"), "# Wrong filename");
    writeFileSync(path.join(root, "broken.md"), "no frontmatter here");
    writeFileSync(path.join(root, "renamed.md"), serializeDocumentMarkdown(makeDocument({ id: "original-name" })));

    const listed = await repository.list();
    const single = await repository.getById(documentId("broken"));
    const mismatched = await repository.getById(documentId("renamed"));

    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value.documents.map((document) => document.id)).toEqual(["good"]);
      expect(listed.value.warnings).toMatchObject([
        { file: "Bad_Name.md", kind: "invalid_filename" },
        { file: "broken.md", kind: "invalid_document", issues: [{ path: "frontmatter" }] },
        { file: "renamed.md", kind: "invalid_document", issues: [{ path: "id" }] },
      ]);
    }
    expect(single).toMatchObject({ ok: false, error: { kind: "validation_error" } });
    expect(!single.ok && single.error.message).toContain("broken.md");
    expect(mismatched).toMatchObject({ ok: false, error: { kind: "validation_error", issues: [{ path: "id" }] } });
  });

  it("does not overwrite a corrupted document through the service", async () => {
    const { root, service } = setup();
    mkdirSync(root, { recursive: true });
    const file = path.join(root, "hand-edited.md");
    writeFileSync(file, "---\nid: hand-edited\ntitle: Broken\n---\nimportant notes");

    const result = await service.upsertDocument({ id: documentId("hand-edited"), title: "Overwrite" });

    expect(result).toMatchObject({ ok: false, error: { kind: "validation_error" } });
    expect(readFileSync(file, "utf8")).toBe("---\nid: hand-edited\ntitle: Broken\n---\nimportant notes");
  });

  it("reads hand-written documents with minimal frontmatter", async () => {
    const { root, repository } = setup();
    mkdirSync(root, { recursive: true });
    writeFileSync(
      path.join(root, "handmade.md"),
      "---\nid: handmade\ntitle: Handmade\ncategory: guide\nstatus: draft\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-01T00:00:00Z\n---\n\n# Hi\n",
    );

    expect(await repository.getById(documentId("handmade"))).toMatchObject({
      ok: true,
      value: { id: "handmade", title: "Handmade", tags: [], summary: "", body: "# Hi" },
    });
  });

  it("propagates partial-failure warnings through ContextService list, renderT3View, and renderT3Fragment", async () => {
    const { root, repository, service } = setup();
    await repository.save(makeDocument({ id: "valid", title: "Valid doc" }));
    writeFileSync(path.join(root, "Bad_Name.md"), "# Bad");
    writeFileSync(path.join(root, "broken.md"), "missing frontmatter");

    const listed = await service.listDocuments();
    const rendered = await service.renderT3View();
    const fragment = await service.renderT3Fragment();

    const expectedWarnings = [
      { file: "Bad_Name.md", kind: "invalid_filename" },
      { file: "broken.md", kind: "invalid_document", issues: [{ path: "frontmatter" }] },
    ];
    expect(listed.ok && listed.value).toMatchObject({
      total: 1,
      items: [{ id: "valid" }],
      warnings: expectedWarnings,
    });
    expect(rendered.ok && rendered.value).toMatchObject({
      documentCount: 1,
      selectedId: "valid",
      warnings: expectedWarnings,
    });
    expect(rendered.ok && rendered.value.html).toContain("data-cm-warnings");
    expect(fragment.ok && fragment.value).toMatchObject({
      documentCount: 1,
      selectedId: "valid",
      warnings: expectedWarnings,
    });
    expect(fragment.ok && fragment.value.fragment).toContain("data-cm-warnings");
  });
});
