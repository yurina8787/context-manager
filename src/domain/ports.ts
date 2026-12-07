import type { ContextDocument, DocumentId, DocumentListResult, Result } from "./types.js";

export interface SaveOptions {
  /** Optimistic concurrency guard enforced atomically against the stored document's `updatedAt`. */
  readonly expectedUpdatedAt?: string;
}

export interface DocumentRepository {
  /** Every valid stored document and any warnings for skipped files, in deterministic order. */
  list(): Promise<Result<DocumentListResult>>;
  /** Fails with `not_found` when no document has this id. */
  getById(id: DocumentId): Promise<Result<ContextDocument>>;
  /** Creates or replaces the document with the same id. Enforces `expectedUpdatedAt` atomically when provided. */
  save(document: ContextDocument, options?: SaveOptions): Promise<Result<ContextDocument>>;
  /** Fails with `not_found` when no document has this id. */
  delete(id: DocumentId): Promise<Result<DocumentId>>;
}

export interface Clock {
  nowIso(): string;
}
