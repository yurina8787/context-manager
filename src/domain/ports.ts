import type { ContextDocument, DocumentId, Result } from "./types.js";

export interface DocumentRepository {
  /** Every stored document, in a deterministic order. */
  list(): Promise<Result<readonly ContextDocument[]>>;
  /** Fails with `not_found` when no document has this id. */
  getById(id: DocumentId): Promise<Result<ContextDocument>>;
  /** Creates or replaces the document with the same id. */
  save(document: ContextDocument): Promise<Result<ContextDocument>>;
  /** Fails with `not_found` when no document has this id. */
  delete(id: DocumentId): Promise<Result<DocumentId>>;
}

export interface Clock {
  nowIso(): string;
}
