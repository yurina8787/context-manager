import { z } from "zod";
import {
  type DocumentId,
  type DocumentQuery,
  type Result,
  type Tag,
  type ValidationIssue,
  BODY_MAX_LENGTH,
  DOCUMENT_CATEGORIES,
  DOCUMENT_ID_MAX_LENGTH,
  DOCUMENT_ID_PATTERN,
  DOCUMENT_STATUSES,
  SUMMARY_MAX_LENGTH,
  TAG_MAX_LENGTH,
  TAGS_MAX_COUNT,
  TITLE_MAX_LENGTH,
  collapseWhitespace,
  err,
  isDocumentId,
  isIsoTimestamp,
  normalizeBody,
  normalizeTag,
  ok,
  uniqueTags,
  validationError,
} from "../domain/types.js";

export type { DocumentId, DocumentQuery } from "../domain/types.js";

export const QUERY_MAX_LENGTH = 500;
export const LIMIT_MAX = 500;

export const DocumentIdSchema = z
  .string()
  .trim()
  .max(DOCUMENT_ID_MAX_LENGTH)
  .regex(DOCUMENT_ID_PATTERN, "Must be lowercase kebab-case (a-z, 0-9, single hyphens).")
  .transform((value, context): DocumentId => {
    if (isDocumentId(value)) {
      return value;
    }
    context.addIssue({ code: "custom", message: "Invalid document id." });
    return z.NEVER;
  })
  .describe("Document id in lowercase kebab-case, e.g. 'architecture-overview'.");

export const DocumentIdInputSchema = z.strictObject({ id: DocumentIdSchema });
export type DocumentIdInput = z.output<typeof DocumentIdInputSchema>;

export const TagSchema = z
  .string()
  .max(TAG_MAX_LENGTH + 16)
  .transform((value, context): Tag => {
    const tag = normalizeTag(value);
    if (tag !== undefined) {
      return tag;
    }
    context.addIssue({
      code: "custom",
      message: `Tags are 1-${TAG_MAX_LENGTH} chars of a-z, 0-9, '_' or '-', starting with a letter or digit.`,
    });
    return z.NEVER;
  })
  .describe("Tag such as 'mcp' or 'ports-and-adapters'; normalized to lowercase.");

const IsoTimestampSchema = z.string().refine(isIsoTimestamp, "Must be an ISO-8601 UTC timestamp.");
const CategorySchema = z.enum(DOCUMENT_CATEGORIES);
const StatusSchema = z.enum(DOCUMENT_STATUSES);
const TagListSchema = z.array(TagSchema).max(TAGS_MAX_COUNT).transform(uniqueTags);

export const UpsertDocumentInputSchema = z.strictObject({
  id: DocumentIdSchema,
  title: z
    .string()
    .trim()
    .min(1)
    .max(TITLE_MAX_LENGTH)
    .transform(collapseWhitespace)
    .optional()
    .describe("Required when creating a document."),
  summary: z.string().max(SUMMARY_MAX_LENGTH).transform(collapseWhitespace).optional().describe("One-line summary."),
  category: CategorySchema.optional().describe("Defaults to 'note' for new documents."),
  status: StatusSchema.optional().describe("Defaults to 'active' for new documents."),
  tags: TagListSchema.optional(),
  body: z.string().max(BODY_MAX_LENGTH).transform(normalizeBody).optional().describe("Markdown body."),
  expectedUpdatedAt: IsoTimestampSchema.optional().describe(
    "Optimistic concurrency guard: the update fails with a conflict unless the stored updatedAt matches.",
  ),
});
export type UpsertDocumentInput = z.output<typeof UpsertDocumentInputSchema>;
export type UpsertDocumentCommand = UpsertDocumentInput;

const queryFields = {
  query: z.string().max(QUERY_MAX_LENGTH).optional().describe("Free-text search over id, title, tags, summary and body."),
  category: CategorySchema.optional(),
  status: StatusSchema.optional(),
  tags: z.array(TagSchema).max(TAGS_MAX_COUNT).optional().describe("Documents must carry every listed tag."),
  limit: z.number().int().min(1).max(LIMIT_MAX).optional(),
};

export const DocumentQueryInputSchema = z.strictObject(queryFields);
export type DocumentQueryInput = z.output<typeof DocumentQueryInputSchema>;

export const RenderViewInputSchema = z.strictObject({
  ...queryFields,
  selectedId: DocumentIdSchema.optional().describe("Document shown first; defaults to the top result."),
  title: z.string().trim().min(1).max(TITLE_MAX_LENGTH).optional().describe("Title for the rendered page."),
});
export type RenderViewInput = z.output<typeof RenderViewInputSchema>;

export const EntityNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .describe("ER entity name, e.g. 'ContextDocument'.");

export const GetAtlasInputSchema = z.strictObject({
  ...queryFields,
  selectedId: DocumentIdSchema.optional().describe("Document shown first; defaults to the top result."),
  selectedEntity: EntityNameSchema.optional().describe("ER entity to highlight and focus by default."),
  title: z.string().trim().min(1).max(TITLE_MAX_LENGTH).optional().describe("Title for the atlas view."),
});
export type GetAtlasInput = z.output<typeof GetAtlasInputSchema>;

export interface RenderViewRequest extends DocumentQuery {
  readonly selectedId?: DocumentId;
  readonly title?: string;
}

export interface AtlasRequest extends RenderViewRequest {
  readonly selectedEntity?: string;
}

export function parseDocumentId(input: unknown): Result<DocumentId> {
  return parseWith(DocumentIdSchema, input, "Invalid document id.");
}

export function parseTag(input: unknown): Result<Tag> {
  return parseWith(TagSchema, input, "Invalid tag.");
}

export function parseUpsertDocumentInput(input: unknown): Result<UpsertDocumentCommand> {
  return parseWith(UpsertDocumentInputSchema, input, "Invalid document input.");
}

export function parseDocumentQueryInput(input: unknown): Result<DocumentQuery> {
  const parsed = parseWith(DocumentQueryInputSchema, input ?? {}, "Invalid document query.");
  return parsed.ok ? ok(toDocumentQuery(parsed.value)) : parsed;
}

export function parseRenderViewInput(input: unknown): Result<RenderViewRequest> {
  const parsed = parseWith(RenderViewInputSchema, input ?? {}, "Invalid view input.");
  return parsed.ok ? ok(toRenderViewRequest(parsed.value)) : parsed;
}

export function parseGetAtlasInput(input: unknown): Result<AtlasRequest> {
  const parsed = parseWith(GetAtlasInputSchema, input ?? {}, "Invalid atlas input.");
  return parsed.ok ? ok(toAtlasRequest(parsed.value)) : parsed;
}

export function toDocumentQuery(input: DocumentQueryInput): DocumentQuery {
  const text = input.query?.trim();
  return {
    ...(text !== undefined && text !== "" ? { text } : {}),
    ...(input.category !== undefined ? { category: input.category } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.tags !== undefined && input.tags.length > 0 ? { tags: input.tags } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  };
}

export function toRenderViewRequest(input: RenderViewInput): RenderViewRequest {
  return {
    ...toDocumentQuery(input),
    ...(input.selectedId !== undefined ? { selectedId: input.selectedId } : {}),
    ...(input.title !== undefined ? { title: input.title } : {}),
  };
}

export function toAtlasRequest(input: GetAtlasInput): AtlasRequest {
  return {
    ...toRenderViewRequest(input),
    ...(input.selectedEntity !== undefined ? { selectedEntity: input.selectedEntity } : {}),
  };
}

function parseWith<Schema extends z.ZodType>(schema: Schema, input: unknown, message: string): Result<z.output<Schema>> {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    return ok(parsed.data);
  }
  return err(validationError(message, parsed.error.issues.map(toValidationIssue)));
}

function toValidationIssue(issue: z.core.$ZodIssue): ValidationIssue {
  const path = issue.path.map(String).join(".");
  return { path: path === "" ? "(root)" : path, message: issue.message };
}
