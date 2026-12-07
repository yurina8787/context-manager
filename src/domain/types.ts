declare const brand: unique symbol;
type Brand<T, Name extends string> = T & { readonly [brand]: Name };

export type DocumentId = Brand<string, "DocumentId">;
export type Tag = Brand<string, "Tag">;

export const DOCUMENT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const DOCUMENT_ID_MAX_LENGTH = 80;
export const TAG_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
export const TAG_MAX_LENGTH = 40;
export const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
export const TITLE_MAX_LENGTH = 200;
export const SUMMARY_MAX_LENGTH = 1_000;
export const TAGS_MAX_COUNT = 32;
export const BODY_MAX_LENGTH = 1_000_000;

export const DOCUMENT_STATUSES = ["draft", "active", "archived"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const DOCUMENT_CATEGORIES = ["architecture", "decision", "guide", "reference", "note"] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
}

export type DocumentWarningKind = "invalid_filename" | "invalid_document";

export interface DocumentWarning {
  readonly file: string;
  readonly kind: DocumentWarningKind;
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
}

export interface DocumentListResult {
  readonly documents: readonly ContextDocument[];
  readonly warnings: readonly DocumentWarning[];
}

export type DomainError =
  | { readonly kind: "not_found"; readonly message: string; readonly id: string }
  | { readonly kind: "validation_error"; readonly message: string; readonly issues: readonly ValidationIssue[] }
  | { readonly kind: "conflict"; readonly message: string; readonly id: string }
  | { readonly kind: "io_error"; readonly message: string };

export type DomainErrorKind = DomainError["kind"];

export type Result<T, E = DomainError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export interface ContextDocument {
  readonly id: DocumentId;
  readonly title: string;
  readonly summary: string;
  readonly category: DocumentCategory;
  readonly status: DocumentStatus;
  readonly tags: readonly Tag[];
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type DocumentSummary = Omit<ContextDocument, "body">;

export interface DocumentQuery {
  readonly text?: string;
  readonly category?: DocumentCategory;
  readonly status?: DocumentStatus;
  readonly tags?: readonly Tag[];
  readonly limit?: number;
}

export type HeadingDepth = 1 | 2 | 3 | 4;

export interface TocEntry {
  readonly depth: HeadingDepth;
  readonly text: string;
  readonly anchor: string;
}

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

export function notFound(id: string): DomainError {
  return { kind: "not_found", message: `Document "${id}" was not found.`, id };
}

export function validationError(message: string, issues: readonly ValidationIssue[] = []): DomainError {
  return { kind: "validation_error", message, issues };
}

export function conflict(id: string, message: string): DomainError {
  return { kind: "conflict", message, id };
}

export function ioError(message: string): DomainError {
  return { kind: "io_error", message };
}

export function isDocumentId(value: string): value is DocumentId {
  return value.length <= DOCUMENT_ID_MAX_LENGTH && DOCUMENT_ID_PATTERN.test(value);
}

export function normalizeTag(value: string): Tag | undefined {
  const normalized = value.trim().toLowerCase();
  return normalized.length <= TAG_MAX_LENGTH && TAG_PATTERN.test(normalized) ? (normalized as Tag) : undefined;
}

export function isDocumentStatus(value: string): value is DocumentStatus {
  return (DOCUMENT_STATUSES as readonly string[]).includes(value);
}

export function isDocumentCategory(value: string): value is DocumentCategory {
  return (DOCUMENT_CATEGORIES as readonly string[]).includes(value);
}

export function isIsoTimestamp(value: string): boolean {
  return ISO_TIMESTAMP_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function normalizeBody(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(/^(?:[ \t]*\n)+/, "").trimEnd();
}

export function uniqueTags(tags: readonly Tag[]): readonly Tag[] {
  return [...new Set(tags)];
}

export function toSummary(document: ContextDocument): DocumentSummary {
  return {
    id: document.id,
    title: document.title,
    summary: document.summary,
    category: document.category,
    status: document.status,
    tags: document.tags,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}
