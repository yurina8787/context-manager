import { type ContextDocument, type DocumentId, type Tag, isDocumentId, normalizeTag } from "../../src/domain/types.js";

export function documentId(raw: string): DocumentId {
  if (!isDocumentId(raw)) {
    throw new Error(`invalid test document id: ${raw}`);
  }
  return raw;
}

export function tag(raw: string): Tag {
  const value = normalizeTag(raw);
  if (value === undefined) {
    throw new Error(`invalid test tag: ${raw}`);
  }
  return value;
}

export function makeDocument(overrides: Partial<Omit<ContextDocument, "id" | "tags">> & { id?: string; tags?: string[] } = {}): ContextDocument {
  const { id = "sample-doc", tags = [], ...rest } = overrides;
  return {
    title: "Sample document",
    summary: "A sample used in tests.",
    category: "note",
    status: "active",
    body: "# Sample\n\nHello.",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...rest,
    id: documentId(id),
    tags: tags.map(tag),
  };
}
