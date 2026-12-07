import { parseDocumentMarkdown, serializeDocumentMarkdown } from "../../domain/markdown.js";
import type { DocumentRepository, SaveOptions } from "../../domain/ports.js";
import {
  type ContextDocument,
  type DocumentId,
  type DocumentListResult,
  type Result,
  conflict,
  err,
  isDocumentId,
  notFound,
  ok,
  validationError,
} from "../../domain/types.js";

export class InMemoryDocumentRepository implements DocumentRepository {
  readonly #documents = new Map<DocumentId, ContextDocument>();

  constructor(seed: readonly ContextDocument[] = []) {
    for (const document of seed) {
      this.#documents.set(document.id, freeze(document));
    }
  }

  async list(): Promise<Result<DocumentListResult>> {
    const documents = [...this.#documents.values()].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    );
    return ok({ documents, warnings: [] });
  }

  async getById(id: DocumentId): Promise<Result<ContextDocument>> {
    const invalid = checkId(id);
    if (invalid !== undefined) {
      return invalid;
    }
    const document = this.#documents.get(id);
    return document === undefined ? err(notFound(id)) : ok(document);
  }

  async save(document: ContextDocument, options?: SaveOptions): Promise<Result<ContextDocument>> {
    const invalid = checkId(document.id);
    if (invalid !== undefined) {
      return invalid;
    }
    const parsed = parseDocumentMarkdown(serializeDocumentMarkdown(document));
    if (!parsed.ok) {
      return parsed;
    }
    if (options?.expectedUpdatedAt !== undefined) {
      const current = this.#documents.get(document.id);
      if (current?.updatedAt !== options.expectedUpdatedAt) {
        const actual = current === undefined ? "does not exist" : `was last updated at ${current.updatedAt}`;
        return err(
          conflict(document.id, `Document "${document.id}" ${actual}; expected updatedAt ${options.expectedUpdatedAt}.`),
        );
      }
    }
    const stored = freeze(parsed.value);
    this.#documents.set(stored.id, stored);
    return ok(stored);
  }

  async delete(id: DocumentId): Promise<Result<DocumentId>> {
    const invalid = checkId(id);
    if (invalid !== undefined) {
      return invalid;
    }
    return this.#documents.delete(id) ? ok(id) : err(notFound(id));
  }
}

function checkId(id: string): Result<never> | undefined {
  return isDocumentId(id)
    ? undefined
    : err(validationError(`Invalid document id "${id}".`, [{ path: "id", message: "Must be lowercase kebab-case." }]));
}

function freeze(document: ContextDocument): ContextDocument {
  return Object.freeze({ ...document, tags: Object.freeze([...document.tags]) });
}
