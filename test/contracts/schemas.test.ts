import { describe, expect, it } from "vitest";
import {
  parseDocumentId,
  parseDocumentQueryInput,
  parseGetAtlasInput,
  parseRenderViewInput,
  parseTag,
  parseUpsertDocumentInput,
  toRenderViewRequest,
} from "../../src/contracts/schemas.js";
import { documentId, tag } from "../support/documents.js";

function issuePaths(result: { ok: boolean; error?: unknown }): string[] {
  if (result.ok) {
    return [];
  }
  const error = result.error as { kind: string; issues: { path: string }[] };
  expect(error.kind).toBe("validation_error");
  return error.issues.map((issue) => issue.path);
}

describe("parseDocumentId", () => {
  it.each(["a", "architecture-overview", "adr-0001", "x".repeat(80), "  padded  "])("accepts %j", (raw) => {
    const result = parseDocumentId(raw);

    expect(result).toEqual({ ok: true, value: raw.trim() });
  });

  it.each([
    "",
    "Upper",
    "with space",
    "double--hyphen",
    "-leading",
    "trailing-",
    "under_score",
    "../etc/passwd",
    "a/b",
    "x".repeat(81),
    42,
    null,
  ])("rejects %j as validation_error", (raw) => {
    const result = parseDocumentId(raw);

    expect(result.ok).toBe(false);
    expect(issuePaths(result)).toEqual(["(root)"]);
  });
});

describe("parseTag", () => {
  it("normalizes to lowercase and trims", () => {
    expect(parseTag("  Ports_And-Adapters ")).toEqual({ ok: true, value: "ports_and-adapters" });
  });

  it.each(["", "-x", "_x", "has space", "émoji", "x".repeat(41)])("rejects %j", (raw) => {
    expect(parseTag(raw).ok).toBe(false);
  });
});

describe("parseUpsertDocumentInput", () => {
  it("normalizes whitespace, tags and body while keeping omitted fields absent", () => {
    const result = parseUpsertDocumentInput({
      id: "my-doc",
      title: "  Spaced   title ",
      summary: "one\ntwo",
      tags: ["API", "api", "mcp"],
      body: "\n\nline\r\nnext  \n\n",
    });

    expect(result).toEqual({
      ok: true,
      value: { id: "my-doc", title: "Spaced title", summary: "one two", tags: ["api", "mcp"], body: "line\nnext" },
    });
  });

  it("collects every invalid field in one validation_error", () => {
    const result = parseUpsertDocumentInput({
      id: "Bad Id",
      title: "   ",
      category: "misc",
      status: "deleted",
      tags: ["ok", "not ok"],
      expectedUpdatedAt: "yesterday",
      extra: true,
    });

    expect(issuePaths(result).sort()).toEqual(
      ["(root)", "category", "expectedUpdatedAt", "id", "status", "tags.1", "title"].sort(),
    );
  });

  it("accepts spec and skill categories", () => {
    expect(parseUpsertDocumentInput({ id: "my-spec", title: "Spec", category: "spec" }).ok).toBe(true);
    expect(parseUpsertDocumentInput({ id: "my-skill", title: "Skill", category: "skill" }).ok).toBe(true);
  });

  it("rejects non-object input", () => {
    expect(issuePaths(parseUpsertDocumentInput("nope"))).toEqual(["(root)"]);
  });
});

describe("parseDocumentQueryInput", () => {
  it("maps the boundary shape to a domain query and drops empty values", () => {
    expect(parseDocumentQueryInput({ query: "  mcp  ", tags: ["MCP"], limit: 5, category: "guide" })).toEqual({
      ok: true,
      value: { text: "mcp", tags: ["mcp"], limit: 5, category: "guide" },
    });
    expect(parseDocumentQueryInput(undefined)).toEqual({ ok: true, value: {} });
    expect(parseDocumentQueryInput({ query: "   ", tags: [] })).toEqual({ ok: true, value: {} });
  });

  it.each([
    [{ limit: 0 }, "limit"],
    [{ limit: 1.5 }, "limit"],
    [{ limit: 501 }, "limit"],
    [{ status: "gone" }, "status"],
    [{ query: "x".repeat(501) }, "query"],
  ])("rejects %j", (input, path) => {
    expect(issuePaths(parseDocumentQueryInput(input))).toEqual([path]);
  });
});

describe("parseRenderViewInput", () => {
  it("maps query fields plus selectedId and title into a RenderViewRequest", () => {
    expect(parseRenderViewInput({ selectedId: "setup-guide", title: " Docs ", query: " x " })).toEqual({
      ok: true,
      value: { selectedId: "setup-guide", title: "Docs", text: "x" },
    });
    expect(toRenderViewRequest({ query: "   ", tags: [tag("mcp")], selectedId: documentId("a") })).toEqual({
      tags: ["mcp"],
      selectedId: "a",
    });
  });

  it("rejects an invalid selectedId", () => {
    expect(issuePaths(parseRenderViewInput({ selectedId: "../x" }))).toEqual(["selectedId"]);
  });
});

describe("parseGetAtlasInput", () => {
  it("maps query fields, selectedId, selectedEntity and title", () => {
    expect(
      parseGetAtlasInput({
        query: " er ",
        category: "spec",
        selectedId: "context-spec",
        selectedEntity: " ContextDocument ",
        title: " Context Atlas ",
      }),
    ).toEqual({
      ok: true,
      value: {
        text: "er",
        category: "spec",
        selectedId: "context-spec",
        selectedEntity: "ContextDocument",
        title: "Context Atlas",
      },
    });
  });

  it("rejects empty or oversized selectedEntity", () => {
    expect(issuePaths(parseGetAtlasInput({ selectedEntity: "   " }))).toEqual(["selectedEntity"]);
    expect(issuePaths(parseGetAtlasInput({ selectedEntity: "x".repeat(121) }))).toEqual(["selectedEntity"]);
  });
});
