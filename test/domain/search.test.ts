import { describe, expect, it } from "vitest";
import { countFacets, scoreDocument, searchDocuments, tokenizeQuery } from "../../src/domain/search.js";
import { makeDocument, tag } from "../support/documents.js";

const corpus = [
  makeDocument({
    id: "mcp-server",
    title: "MCP server",
    summary: "Tools exposed to agents.",
    category: "architecture",
    tags: ["mcp", "adapters"],
    body: "The server speaks stdio.",
    updatedAt: "2026-02-01T00:00:00.000Z",
  }),
  makeDocument({
    id: "http-viewer",
    title: "HTTP viewer",
    summary: "Local browser view with live refresh.",
    category: "architecture",
    tags: ["http", "adapters"],
    body: "Mentions mcp once.",
    updatedAt: "2026-03-01T00:00:00.000Z",
  }),
  makeDocument({
    id: "release-notes",
    title: "Release notes",
    summary: "What changed.",
    category: "note",
    status: "archived",
    tags: ["changelog"],
    body: "mcp mcp mcp mcp mcp mcp mcp",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }),
  makeDocument({
    id: "setup-guide",
    title: "Setup guide",
    summary: "Install and run.",
    category: "guide",
    tags: ["setup"],
    body: "npm install",
    updatedAt: "2026-03-01T00:00:00.000Z",
  }),
];

const ids = (query: Parameters<typeof searchDocuments>[1]) => searchDocuments(corpus, query).hits.map((hit) => hit.document.id);

describe("searchDocuments", () => {
  it("orders by updatedAt desc then id asc when there is no text", () => {
    expect(ids({})).toEqual(["http-viewer", "setup-guide", "mcp-server", "release-notes"]);
  });

  it("ranks title/id/tag matches above body-only matches", () => {
    const result = searchDocuments(corpus, { text: "MCP" });

    expect(result.hits.map((hit) => hit.document.id)).toEqual(["mcp-server", "release-notes", "http-viewer"]);
    expect(result.hits.map((hit) => hit.score)).toEqual([6 + 10 + 8, 5, 1]);
  });

  it("requires every term to match somewhere", () => {
    expect(ids({ text: "mcp stdio" })).toEqual(["mcp-server"]);
    expect(ids({ text: "mcp nowhere" })).toEqual([]);
  });

  it("matches CJK substrings without word boundaries", () => {
    const japanese = [makeDocument({ id: "jp", title: "設計の概要", body: "ポートとアダプター" })];

    expect(searchDocuments(japanese, { text: "アダプ" }).total).toBe(1);
  });

  it("filters by category, status and all requested tags", () => {
    expect(ids({ category: "architecture" })).toEqual(["http-viewer", "mcp-server"]);
    expect(ids({ status: "archived" })).toEqual(["release-notes"]);
    expect(ids({ tags: [tag("adapters"), tag("mcp")] })).toEqual(["mcp-server"]);
    expect(ids({ text: "mcp", category: "note" })).toEqual(["release-notes"]);
  });

  it("applies limit after sorting but reports the full total", () => {
    const result = searchDocuments(corpus, { limit: 2 });

    expect(result.hits.map((hit) => hit.document.id)).toEqual(["http-viewer", "setup-guide"]);
    expect(result.total).toBe(4);
  });

  it("is deterministic regardless of input order", () => {
    const reversed = [...corpus].reverse();

    expect(searchDocuments(reversed, { text: "a" })).toEqual(searchDocuments(corpus, { text: "a" }));
  });
});

describe("scoring helpers", () => {
  it("tokenizes on whitespace, lowercases and de-duplicates", () => {
    expect(tokenizeQuery("  MCP  server mcp ")).toEqual(["mcp", "server"]);
    expect(tokenizeQuery(undefined)).toEqual([]);
  });

  it("caps body occurrences", () => {
    const document = makeDocument({ id: "x", title: "t", summary: "", body: "z ".repeat(50) });

    expect(scoreDocument(document, ["z"])).toBe(5);
  });
});

describe("countFacets", () => {
  it("counts every category, status and tag deterministically", () => {
    expect(countFacets(corpus)).toEqual({
      categories: { spec: 0, skill: 0, decision: 0, architecture: 2, guide: 1, reference: 0, note: 1 },
      statuses: { draft: 0, active: 3, archived: 1 },
      tags: [
        { tag: "adapters", count: 2 },
        { tag: "changelog", count: 1 },
        { tag: "http", count: 1 },
        { tag: "mcp", count: 1 },
        { tag: "setup", count: 1 },
      ],
    });
  });
});
