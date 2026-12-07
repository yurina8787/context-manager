import type { DocumentRepository } from "../../domain/ports.js";
import {
  type ContextDocument,
  type DocumentId,
  type Result,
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

  async list(): Promise<Result<readonly ContextDocument[]>> {
    return ok([...this.#documents.values()].sort((left, right) => (left.id < right.id ? -1 : 1)));
  }

  async getById(id: DocumentId): Promise<Result<ContextDocument>> {
    const invalid = checkId(id);
    if (invalid !== undefined) {
      return invalid;
    }
    const document = this.#documents.get(id);
    return document === undefined ? err(notFound(id)) : ok(document);
  }

  async save(document: ContextDocument): Promise<Result<ContextDocument>> {
    const invalid = checkId(document.id);
    if (invalid !== undefined) {
      return invalid;
    }
    const stored = freeze(document);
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
