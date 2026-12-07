import type { RenderViewRequest, UpsertDocumentCommand } from "../contracts/schemas.js";
import { extractToc, renderMarkdownToSafeHtml } from "../domain/markdown.js";
import type { Clock, DocumentRepository } from "../domain/ports.js";
import { type DocumentFacets, countFacets, searchDocuments } from "../domain/search.js";
import {
  type T3DocumentsView,
  T3_HTML_MAX_LENGTH,
  renderT3DocumentsFragment,
  renderT3DocumentsHtml,
  resolveSelectedId,
} from "../domain/t3-html-renderer.js";
import {
  type ContextDocument,
  type DocumentId,
  type DocumentQuery,
  type DocumentSummary,
  type DocumentWarning,
  type Result,
  type TocEntry,
  conflict,
  err,
  notFound,
  ok,
  toSummary,
  validationError,
} from "../domain/types.js";

export interface ContextServiceDependencies {
  readonly repository: DocumentRepository;
  readonly clock: Clock;
}

export interface ScoredSummary extends DocumentSummary {
  readonly score: number;
}

export interface DocumentListing {
  readonly items: readonly ScoredSummary[];
  /** Matches before `limit` was applied. */
  readonly total: number;
  /** Counts over every stored document. */
  readonly facets: DocumentFacets;
  readonly warnings: readonly DocumentWarning[];
}

export interface RenderedDocumentView {
  readonly document: ContextDocument;
  readonly html: string;
  readonly toc: readonly TocEntry[];
}

export type UpsertChange = "created" | "updated" | "unchanged";

export interface UpsertOutcome {
  readonly change: UpsertChange;
  readonly document: ContextDocument;
}

export interface RenderedT3View {
  readonly title: string;
  readonly html: string;
  readonly documentCount: number;
  readonly selectedId: DocumentId | null;
  readonly warnings: readonly DocumentWarning[];
}

export interface RenderedT3Fragment {
  readonly title: string;
  readonly fragment: string;
  readonly documentCount: number;
  readonly selectedId: DocumentId | null;
  readonly warnings: readonly DocumentWarning[];
}

export const DEFAULT_VIEW_TITLE = "Context documents";
export const DEFAULT_VIEW_LIMIT = 50;

export class ContextService {
  readonly #repository: DocumentRepository;
  readonly #clock: Clock;

  constructor({ repository, clock }: ContextServiceDependencies) {
    this.#repository = repository;
    this.#clock = clock;
  }

  async listDocuments(query: DocumentQuery = {}): Promise<Result<DocumentListing>> {
    const listed = await this.#repository.list();
    if (!listed.ok) {
      return listed;
    }
    const result = searchDocuments(listed.value.documents, query);
    return ok({
      items: result.hits.map((hit) => ({ ...toSummary(hit.document), score: hit.score })),
      total: result.total,
      facets: countFacets(listed.value.documents),
      warnings: listed.value.warnings,
    });
  }

  async getDocument(id: DocumentId): Promise<Result<ContextDocument>> {
    return this.#repository.getById(id);
  }

  async getDocumentView(id: DocumentId): Promise<Result<RenderedDocumentView>> {
    const document = await this.#repository.getById(id);
    if (!document.ok) {
      return document;
    }
    return ok({
      document: document.value,
      html: renderMarkdownToSafeHtml(document.value.body),
      toc: extractToc(document.value.body),
    });
  }

  /**
   * Creates the document, or merges the given fields into the stored one.
   * Omitted fields keep their stored value; re-sending identical content is a no-op that leaves `updatedAt` untouched.
   */
  async upsertDocument(command: UpsertDocumentCommand): Promise<Result<UpsertOutcome>> {
    const { id, expectedUpdatedAt, ...fields } = command;
    const existing = await this.#repository.getById(id);
    if (!existing.ok && existing.error.kind !== "not_found") {
      return existing;
    }
    const current = existing.ok ? existing.value : undefined;

    if (expectedUpdatedAt !== undefined && current?.updatedAt !== expectedUpdatedAt) {
      const actual = current === undefined ? "does not exist" : `was last updated at ${current.updatedAt}`;
      return err(conflict(id, `Document "${id}" ${actual}; expected updatedAt ${expectedUpdatedAt}.`));
    }

    if (current === undefined) {
      if (fields.title === undefined) {
        return err(
          validationError("A title is required to create a document.", [
            { path: "title", message: "Required when creating a document." },
          ]),
        );
      }
      const now = this.#clock.nowIso();
      const created = await this.#repository.save({
        id,
        title: fields.title,
        summary: fields.summary ?? "",
        category: fields.category ?? "note",
        status: fields.status ?? "active",
        tags: fields.tags ?? [],
        body: fields.body ?? "",
        createdAt: now,
        updatedAt: now,
      });
      return created.ok ? ok({ change: "created", document: created.value }) : created;
    }

    const merged: ContextDocument = {
      ...current,
      title: fields.title ?? current.title,
      summary: fields.summary ?? current.summary,
      category: fields.category ?? current.category,
      status: fields.status ?? current.status,
      tags: fields.tags ?? current.tags,
      body: fields.body ?? current.body,
    };
    if (sameContent(current, merged)) {
      return ok({ change: "unchanged", document: current });
    }
    let updatedAt = this.#clock.nowIso();
    if (updatedAt === current.updatedAt) {
      updatedAt = new Date(Date.parse(current.updatedAt) + 1).toISOString();
    }
    const updated = await this.#repository.save(
      { ...merged, updatedAt },
      expectedUpdatedAt === undefined ? undefined : { expectedUpdatedAt },
    );
    return updated.ok ? ok({ change: "updated", document: updated.value }) : updated;
  }

  async deleteDocument(id: DocumentId): Promise<Result<{ readonly id: DocumentId }>> {
    const deleted = await this.#repository.delete(id);
    return deleted.ok ? ok({ id: deleted.value }) : deleted;
  }

  /** Selects the documents for a T3 view; `selectedId` is always included when it exists, even if filtered out. */
  async buildT3View(request: RenderViewRequest = {}): Promise<Result<T3DocumentsView>> {
    const all = await this.#repository.list();
    if (!all.ok) {
      return all;
    }
    const { documents: allDocuments, warnings } = all.value;
    const { selectedId, title = DEFAULT_VIEW_TITLE, ...query } = request;
    const documents = searchDocuments(allDocuments, {
      ...query,
      limit: query.limit ?? DEFAULT_VIEW_LIMIT,
    }).hits.map((hit) => hit.document);
    if (selectedId === undefined) {
      return ok({ title, documents, warnings });
    }
    if (documents.some((document) => document.id === selectedId)) {
      return ok({ title, documents, selectedId, warnings });
    }
    const selected = allDocuments.find((document) => document.id === selectedId);
    return selected === undefined
      ? err(notFound(selectedId))
      : ok({ title, documents: [selected, ...documents], selectedId, warnings });
  }

  async renderT3View(request?: RenderViewRequest): Promise<Result<RenderedT3View>> {
    const view = await this.buildT3View(request);
    if (!view.ok) {
      return view;
    }
    const html = renderT3DocumentsHtml(view.value);
    if (html.length > T3_HTML_MAX_LENGTH) {
      return err(
        validationError(
          `The rendered view is ${html.length} characters, above the ${T3_HTML_MAX_LENGTH}-character html_render limit.`,
          [{ path: "limit", message: "Narrow the view with query, category, status, tags or a smaller limit." }],
        ),
      );
    }
    return ok({
      title: view.value.title,
      html,
      documentCount: view.value.documents.length,
      selectedId: resolveSelectedId(view.value) ?? null,
      warnings: view.value.warnings,
    });
  }

  async renderT3Fragment(request?: RenderViewRequest): Promise<Result<RenderedT3Fragment>> {
    const view = await this.buildT3View(request);
    if (!view.ok) {
      return view;
    }
    return ok({
      title: view.value.title,
      fragment: renderT3DocumentsFragment(view.value),
      documentCount: view.value.documents.length,
      selectedId: resolveSelectedId(view.value) ?? null,
      warnings: view.value.warnings,
    });
  }
}

function sameContent(left: ContextDocument, right: ContextDocument): boolean {
  return (
    left.title === right.title &&
    left.summary === right.summary &&
    left.category === right.category &&
    left.status === right.status &&
    left.body === right.body &&
    left.tags.length === right.tags.length &&
    left.tags.every((tag, index) => tag === right.tags[index])
  );
}
