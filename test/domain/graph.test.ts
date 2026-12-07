import { describe, expect, it } from "vitest";
import { buildContextAtlas } from "../../src/domain/graph.js";
import type { PositionedEntity } from "../../src/domain/types.js";
import { makeDocument } from "../support/documents.js";

function overlaps(left: PositionedEntity, right: PositionedEntity): boolean {
  return (
    left.x < right.x + right.width &&
    left.x + left.width > right.x &&
    left.y < right.y + right.height &&
    left.y + left.height > right.y
  );
}

describe("buildContextAtlas", () => {
  it("computes deterministic non-overlapping layered coordinates, edges, backlinks, and connected docs", () => {
    const docA = makeDocument({
      id: "doc-spec",
      title: "Document Spec",
      category: "spec",
      body: [
        "References [[storage-adr]].",
        "",
        "```er",
        JSON.stringify({
          name: "ContextDocument",
          kind: "table",
          logicalName: "文書",
          summary: "Core document record",
          fields: [
            { name: "id", type: "varchar(80)", key: "pk", nullable: false },
            { name: "file_path", type: "text", key: "fk", references: "DocumentFile.path" },
          ],
          relations: [{ to: "DocumentFile", label: "persists_as", cardinality: "1:1" }],
        }),
        "```",
      ].join("\n"),
    });

    const docB = makeDocument({
      id: "storage-adr",
      title: "Single File Storage ADR",
      category: "decision",
      body: [
        "```er",
        JSON.stringify({
          name: "DocumentFile",
          kind: "table",
          fields: [{ name: "path", type: "text", key: "pk" }],
          relations: [{ to: "AtlasIndex", label: "feeds", cardinality: "N:1" }],
        }),
        "```",
      ].join("\n"),
    });

    const docC = makeDocument({
      id: "atlas-view",
      title: "Atlas View Spec",
      category: "spec",
      body: [
        "Built from [[doc-spec]].",
        "",
        "```er",
        JSON.stringify({
          name: "AtlasIndex",
          kind: "view",
          fields: [{ name: "version", type: "int", key: "pk" }],
        }),
        "```",
      ].join("\n"),
    });

    const atlasForward = buildContextAtlas([docA, docB, docC], []);
    const atlasReversed = buildContextAtlas([docC, docB, docA], []);

    expect(atlasForward).toEqual(atlasReversed);
    expect(atlasForward.entities.map((e) => [e.name, e.layer])).toEqual([
      ["ContextDocument", 0],
      ["DocumentFile", 1],
      ["AtlasIndex", 2],
    ]);

    for (let i = 0; i < atlasForward.entities.length; i += 1) {
      for (let j = i + 1; j < atlasForward.entities.length; j += 1) {
        expect(overlaps(atlasForward.entities[i]!, atlasForward.entities[j]!)).toBe(false);
      }
    }

    expect(atlasForward.edges).toEqual([
      {
        id: "ContextDocument->DocumentFile:0",
        from: "ContextDocument",
        to: "DocumentFile",
        label: "persists_as",
        cardinality: "1:1",
        broken: false,
        fromDocId: "doc-spec",
        toDocId: "storage-adr",
      },
      {
        id: "DocumentFile->AtlasIndex:0",
        from: "DocumentFile",
        to: "AtlasIndex",
        label: "feeds",
        cardinality: "N:1",
        broken: false,
        fromDocId: "storage-adr",
        toDocId: "atlas-view",
      },
    ]);

    expect(atlasForward.connectedDocIds).toEqual(["atlas-view", "doc-spec", "storage-adr"]);
    expect(atlasForward.backlinksByDoc["storage-adr"]).toEqual([
      {
        sourceDocId: "doc-spec",
        sourceTitle: "Document Spec",
        reason: "er_relation",
        detail: "ContextDocument —(persists_as)→ DocumentFile",
      },
      {
        sourceDocId: "doc-spec",
        sourceTitle: "Document Spec",
        reason: "er_relation",
        detail: "ContextDocument.file_path → DocumentFile.path",
      },
      {
        sourceDocId: "doc-spec",
        sourceTitle: "Document Spec",
        reason: "wiki_link",
        detail: "[[storage-adr]]",
      },
    ]);
    expect(atlasForward.backlinksByDoc["doc-spec"]).toEqual([
      {
        sourceDocId: "atlas-view",
        sourceTitle: "Atlas View Spec",
        reason: "wiki_link",
        detail: "[[doc-spec]]",
      },
    ]);
    expect(atlasForward.backlinksByDoc["atlas-view"]).toEqual([
      {
        sourceDocId: "storage-adr",
        sourceTitle: "Single File Storage ADR",
        reason: "er_relation",
        detail: "DocumentFile —(feeds)→ AtlasIndex",
      },
    ]);
    expect(atlasForward.diagnostics).toEqual([]);
  });

  it("handles cyclic ER graphs deterministically without overlapping nodes", () => {
    const doc = makeDocument({
      id: "cycle-spec",
      title: "Cycle",
      body: [
        "```er",
        JSON.stringify([
          { name: "Alpha", kind: "service", relations: [{ to: "Beta", label: "calls" }] },
          { name: "Beta", kind: "service", relations: [{ to: "Gamma", label: "calls" }] },
          { name: "Gamma", kind: "service", relations: [{ to: "Alpha", label: "notifies" }] },
        ]),
        "```",
      ].join("\n"),
    });

    const atlas = buildContextAtlas([doc], []);
    expect(atlas.entities).toHaveLength(3);
    for (let i = 0; i < atlas.entities.length; i += 1) {
      for (let j = i + 1; j < atlas.entities.length; j += 1) {
        expect(overlaps(atlas.entities[i]!, atlas.entities[j]!)).toBe(false);
      }
    }
    expect(atlas.diagnostics).toEqual([]);
  });

  it("reports orphan docs, broken wiki links, broken ER relations, malformed ER blocks, and repository warnings", () => {
    const linked = makeDocument({
      id: "linked-doc",
      title: "Linked",
      body: [
        "Points to [[missing-target]] and [[../escape]].",
        "",
        "```er",
        JSON.stringify({
          name: "Order",
          kind: "table",
          fields: [{ name: "customer_id", type: "uuid", key: "fk", references: "GhostCustomer.id" }],
          relations: [{ to: "MissingEntity", label: "belongs_to" }],
        }),
        "```",
        "",
        "```er",
        "{ not valid json",
        "```",
      ].join("\n"),
    });
    const orphan = makeDocument({
      id: "lonely-note",
      title: "Lonely Note",
      body: "No links and no ER entities here.",
    });

    const atlas = buildContextAtlas(
      [linked, orphan],
      [
        { file: "Bad_File.md", kind: "invalid_filename", message: "Bad filename" },
        { file: "broken.md", kind: "invalid_document", message: "Invalid frontmatter" },
      ],
    );

    const kinds = atlas.diagnostics.map((d) => `${d.severity}:${d.kind}:${d.target ?? d.file ?? d.docId}`);
    expect(kinds).toContain("error:broken_relation:MissingEntity");
    expect(kinds).toContain("error:broken_relation:GhostCustomer");
    expect(kinds).toContain("error:invalid_document:broken.md");
    expect(kinds).toContain("warning:invalid_filename:Bad_File.md");
    expect(kinds).toContain("warning:broken_wiki_link:missing-target");
    expect(kinds).toContain("warning:broken_wiki_link:../escape");
    expect(kinds).toContain("warning:orphan_document:lonely-note.md");
    expect(kinds).toContain("warning:invalid_document:linked-doc.md");
    expect(atlas.edges[0]?.broken).toBe(true);
  });

  it("does not flag a single standalone document as an orphan", () => {
    const solo = makeDocument({ id: "solo", title: "Solo", body: "Just one doc." });
    const atlas = buildContextAtlas([solo], []);

    expect(atlas.diagnostics).toEqual([]);
  });
});
