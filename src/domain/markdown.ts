import { escapeHtml, sanitizeUrl } from "./html.js";
import {
  type ContextDocument,
  type DocumentId,
  type EntityDefinition,
  type EntityField,
  type EntityKind,
  type EntityRelation,
  type FieldKeyKind,
  type HeadingDepth,
  type Result,
  type Tag,
  type TocEntry,
  type ValidationIssue,
  BODY_MAX_LENGTH,
  ENTITY_KINDS,
  FIELD_KEY_KINDS,
  SUMMARY_MAX_LENGTH,
  TAGS_MAX_COUNT,
  TITLE_MAX_LENGTH,
  collapseWhitespace,
  err,
  isDocumentCategory,
  isDocumentId,
  isDocumentStatus,
  isEntityKind,
  isFieldKeyKind,
  isIsoTimestamp,
  normalizeBody,
  normalizeTag,
  ok,
  validationError,
} from "./types.js";

const FRONTMATTER_KEYS = ["id", "title", "summary", "category", "status", "tags", "createdAt", "updatedAt"] as const;
type FrontmatterKey = (typeof FRONTMATTER_KEYS)[number];
type FrontmatterValue = string | readonly string[];

export function serializeDocumentMarkdown(document: ContextDocument): string {
  const header = [
    "---",
    `id: ${document.id}`,
    `title: ${JSON.stringify(document.title)}`,
    `summary: ${JSON.stringify(document.summary)}`,
    `category: ${document.category}`,
    `status: ${document.status}`,
    `tags: [${document.tags.map((tag) => JSON.stringify(tag)).join(", ")}]`,
    `createdAt: ${document.createdAt}`,
    `updatedAt: ${document.updatedAt}`,
    "---",
  ].join("\n");
  const body = normalizeBody(document.body);
  return body.length > 0 ? `${header}\n\n${body}\n` : `${header}\n`;
}

export function parseDocumentMarkdown(source: string): Result<ContextDocument> {
  const lines = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") {
    return err(invalidFrontmatter([{ path: "frontmatter", message: "The file must start with a '---' frontmatter line." }]));
  }
  const closing = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (closing === -1) {
    return err(invalidFrontmatter([{ path: "frontmatter", message: "The frontmatter block is not closed with '---'." }]));
  }
  const fields = parseFrontmatterFields(lines.slice(1, closing));
  if (!fields.ok) {
    return fields;
  }
  return buildDocument(fields.value, normalizeBody(lines.slice(closing + 1).join("\n")));
}

function invalidFrontmatter(issues: readonly ValidationIssue[]) {
  return validationError("Invalid document frontmatter.", issues);
}

function parseFrontmatterFields(lines: readonly string[]): Result<ReadonlyMap<string, FrontmatterValue>> {
  const fields = new Map<string, FrontmatterValue>();
  const issues: ValidationIssue[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const lineNumber = index + 2;
    index += 1;
    if (line.trim() === "" || line.trimStart().startsWith("#")) {
      continue;
    }
    const match = /^([A-Za-z][A-Za-z0-9_]*):(?:[ \t]+(.*))?$/.exec(line);
    if (match === null) {
      issues.push({ path: `frontmatter:${lineNumber}`, message: "Expected a 'key: value' line." });
      continue;
    }
    const key = match[1] ?? "";
    const raw = (match[2] ?? "").trim();
    if (fields.has(key)) {
      issues.push({ path: key, message: "Duplicate field." });
      continue;
    }
    if (raw === "") {
      const items: string[] = [];
      while (index < lines.length) {
        const item = /^[ \t]+-[ \t]+(.*)$/.exec(lines[index] ?? "");
        if (item === null) {
          break;
        }
        const value = parseScalar((item[1] ?? "").trim());
        if (value === undefined) {
          issues.push({ path: key, message: "Malformed list item." });
        } else {
          items.push(value);
        }
        index += 1;
      }
      fields.set(key, items.length > 0 ? items : "");
      continue;
    }
    const value = raw.startsWith("[") ? parseFlowList(raw) : parseScalar(raw);
    if (value === undefined) {
      issues.push({ path: key, message: "Malformed value." });
      continue;
    }
    fields.set(key, value);
  }
  return issues.length > 0 ? err(invalidFrontmatter(issues)) : ok(fields);
}

function parseScalar(raw: string): string | undefined {
  if (raw.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(raw);
      return typeof value === "string" ? value : undefined;
    } catch {
      return undefined;
    }
  }
  if (raw.startsWith("'")) {
    return raw.length >= 2 && raw.endsWith("'") ? raw.slice(1, -1).replaceAll("''", "'") : undefined;
  }
  return raw.replace(/[ \t]+#.*$/, "");
}

function parseFlowList(raw: string): readonly string[] | undefined {
  if (!raw.endsWith("]")) {
    return undefined;
  }
  const inner = raw.slice(1, -1).trim();
  if (inner === "") {
    return [];
  }
  const items = inner.split(",").map((item) => parseScalar(item.trim()));
  return items.every((item): item is string => item !== undefined && item !== "") ? items : undefined;
}

function buildDocument(fields: ReadonlyMap<string, FrontmatterValue>, body: string): Result<ContextDocument> {
  const issues: ValidationIssue[] = [];
  for (const key of fields.keys()) {
    if (!(FRONTMATTER_KEYS as readonly string[]).includes(key)) {
      issues.push({ path: key, message: "Unknown field." });
    }
  }
  const scalar = (key: FrontmatterKey, required: boolean): string => {
    const value = fields.get(key);
    if (value === undefined) {
      if (required) {
        issues.push({ path: key, message: "Required field is missing." });
      }
      return "";
    }
    if (typeof value !== "string") {
      issues.push({ path: key, message: "Expected a single value, not a list." });
      return "";
    }
    return value;
  };

  const id = scalar("id", true);
  if (fields.has("id") && !isDocumentId(id)) {
    issues.push({ path: "id", message: "Must be lowercase kebab-case (a-z, 0-9, single hyphens)." });
  }
  const title = collapseWhitespace(scalar("title", true));
  if (fields.has("title") && (title === "" || title.length > TITLE_MAX_LENGTH)) {
    issues.push({ path: "title", message: `Must be 1-${TITLE_MAX_LENGTH} characters.` });
  }
  const summary = collapseWhitespace(scalar("summary", false));
  if (summary.length > SUMMARY_MAX_LENGTH) {
    issues.push({ path: "summary", message: `Must be at most ${SUMMARY_MAX_LENGTH} characters.` });
  }
  const category = scalar("category", true);
  if (fields.has("category") && !isDocumentCategory(category)) {
    issues.push({ path: "category", message: `Unknown category "${category}".` });
  }
  const status = scalar("status", true);
  if (fields.has("status") && !isDocumentStatus(status)) {
    issues.push({ path: "status", message: `Unknown status "${status}".` });
  }
  const createdAt = scalar("createdAt", true);
  const updatedAt = scalar("updatedAt", true);
  for (const [key, value] of [["createdAt", createdAt], ["updatedAt", updatedAt]] as const) {
    if (fields.has(key) && !isIsoTimestamp(value)) {
      issues.push({ path: key, message: "Must be an ISO-8601 UTC timestamp." });
    }
  }
  const tags = readTags(fields.get("tags"), issues);
  if (body.length > BODY_MAX_LENGTH) {
    issues.push({ path: "body", message: `Must be at most ${BODY_MAX_LENGTH} characters.` });
  }

  if (
    issues.length > 0 ||
    !isDocumentId(id) ||
    !isDocumentCategory(category) ||
    !isDocumentStatus(status)
  ) {
    const message =
      issues.length > 0 && issues.every((issue) => issue.path === "body")
        ? "Invalid document body."
        : "Invalid document frontmatter.";
    return err(validationError(message, issues));
  }
  return ok({ id, title, summary, category, status, tags, body, createdAt, updatedAt });
}

function readTags(value: FrontmatterValue | undefined, issues: ValidationIssue[]): readonly Tag[] {
  if (value === undefined || value === "") {
    return [];
  }
  if (typeof value === "string") {
    issues.push({ path: "tags", message: "Expected a list." });
    return [];
  }
  const tags: Tag[] = [];
  for (const raw of value) {
    const tag = normalizeTag(raw);
    if (tag === undefined) {
      issues.push({ path: "tags", message: `Invalid tag "${raw}".` });
    } else if (!tags.includes(tag)) {
      tags.push(tag);
    }
  }
  if (tags.length > TAGS_MAX_COUNT) {
    issues.push({ path: "tags", message: `At most ${TAGS_MAX_COUNT} tags are allowed.` });
  }
  return tags;
}

type Align = "left" | "center" | "right" | "none";
type TaskState = "none" | "open" | "done";

type Block =
  | { readonly type: "heading"; readonly depth: HeadingDepth; readonly text: string }
  | { readonly type: "paragraph"; readonly text: string }
  | { readonly type: "code"; readonly language: string; readonly code: string }
  | { readonly type: "blockquote"; readonly blocks: readonly Block[] }
  | { readonly type: "list"; readonly ordered: boolean; readonly start: number; readonly loose: boolean; readonly items: readonly ListItem[] }
  | { readonly type: "table"; readonly align: readonly Align[]; readonly header: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly type: "rule" };

interface ListItem {
  readonly task: TaskState;
  readonly blocks: readonly Block[];
}

export interface MarkdownRenderOptions {
  /** Prepended to every heading id, so several rendered documents can share one page. */
  readonly anchorPrefix?: string;
}

export function renderMarkdownToSafeHtml(markdown: string, options: MarkdownRenderOptions = {}): string {
  return renderDocument(markdown, options.anchorPrefix ?? "").html;
}

export function extractToc(markdown: string): readonly TocEntry[] {
  return renderDocument(markdown, "").toc;
}

export function extractWikiLinks(markdown: string): readonly string[] {
  const blocks = parseBlocks(toMarkdownLines(markdown), 0);
  const found = new Set<string>();
  const collectInline = (text: string): void => {
    const memo = createInlineMemo(text);
    let index = 0;
    while (index < text.length) {
      const char = text[index] ?? "";
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === "`") {
        const run = runLength(text, index, "`");
        const close = findBacktickClose(text, index + run, run, memo);
        index = close === -1 ? index + run : close + run;
        continue;
      }
      if (char === "[" && text[index + 1] === "[") {
        const wiki = parseWikiLink(text, index, memo);
        if (wiki !== undefined) {
          if (wiki.rawTarget !== "") {
            found.add(wiki.rawTarget);
          }
          index = wiki.end;
          continue;
        }
      }
      index += 1;
    }
  };
  const visitBlocks = (list: readonly Block[]): void => {
    for (const block of list) {
      switch (block.type) {
        case "heading":
        case "paragraph":
          collectInline(block.text);
          break;
        case "blockquote":
          visitBlocks(block.blocks);
          break;
        case "list":
          for (const item of block.items) {
            visitBlocks(item.blocks);
          }
          break;
        case "table":
          for (const cell of block.header) {
            collectInline(cell);
          }
          for (const row of block.rows) {
            for (const cell of row) {
              collectInline(cell);
            }
          }
          break;
        case "code":
        case "rule":
          break;
      }
    }
  };
  visitBlocks(blocks);
  return [...found];
}

export interface ExtractedEntitiesResult {
  readonly entities: readonly EntityDefinition[];
  readonly issues: readonly ValidationIssue[];
}

const ENTITY_NAME_MAX_LENGTH = 120;
const ENTITY_TEXT_MAX_LENGTH = 500;
const ENTITY_MAX_FIELDS = 100;
const ENTITY_MAX_RELATIONS = 100;

export function extractEntitiesFromMarkdown(markdown: string, docId: DocumentId): ExtractedEntitiesResult {
  const blocks = parseBlocks(toMarkdownLines(markdown), 0);
  const erCodes: string[] = [];
  const collectErBlocks = (list: readonly Block[]): void => {
    for (const block of list) {
      if (block.type === "code" && block.language.toLowerCase() === "er") {
        erCodes.push(block.code);
      } else if (block.type === "blockquote") {
        collectErBlocks(block.blocks);
      } else if (block.type === "list") {
        for (const item of block.items) {
          collectErBlocks(item.blocks);
        }
      }
    }
  };
  collectErBlocks(blocks);

  const entities: EntityDefinition[] = [];
  const issues: ValidationIssue[] = [];

  for (let blockIndex = 0; blockIndex < erCodes.length; blockIndex += 1) {
    const code = erCodes[blockIndex] ?? "";
    const blockPath = `er[${blockIndex}]`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(code);
    } catch (error) {
      issues.push({
        path: blockPath,
        message: `Invalid JSON in er block: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    let rawItems: readonly unknown[];
    if (Array.isArray(parsed)) {
      rawItems = parsed;
    } else if (isPlainRecord(parsed) && "entities" in parsed) {
      if (!Array.isArray(parsed.entities)) {
        issues.push({ path: `${blockPath}.entities`, message: "Expected an array of entities." });
        continue;
      }
      rawItems = parsed.entities;
    } else if (isPlainRecord(parsed)) {
      rawItems = [parsed];
    } else {
      issues.push({ path: blockPath, message: "Expected a JSON object or array of entity definitions." });
      continue;
    }

    for (let itemIndex = 0; itemIndex < rawItems.length; itemIndex += 1) {
      const itemPath = rawItems.length === 1 && !Array.isArray(parsed) ? blockPath : `${blockPath}[${itemIndex}]`;
      const entity = parseEntityItem(rawItems[itemIndex], docId, itemPath, issues);
      if (entity !== undefined) {
        entities.push(entity);
      }
    }
  }

  return { entities, issues };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalText(
  record: Record<string, unknown>,
  key: string,
  basePath: string,
  maxLength: number,
  issues: ValidationIssue[],
): string | undefined {
  if (!(key in record) || record[key] === undefined) {
    return undefined;
  }
  const value = record[key];
  if (typeof value !== "string") {
    issues.push({ path: `${basePath}.${key}`, message: "Expected a string." });
    return undefined;
  }
  const trimmed = collapseWhitespace(value);
  if (trimmed.length > maxLength) {
    issues.push({ path: `${basePath}.${key}`, message: `Must be at most ${maxLength} characters.` });
    return undefined;
  }
  return trimmed === "" ? undefined : trimmed;
}

function parseEntityItem(
  raw: unknown,
  docId: DocumentId,
  basePath: string,
  issues: ValidationIssue[],
): EntityDefinition | undefined {
  if (!isPlainRecord(raw)) {
    issues.push({ path: basePath, message: "Entity must be a JSON object." });
    return undefined;
  }

  let fatal = false;
  let name = "";
  if (typeof raw.name !== "string" || collapseWhitespace(raw.name) === "") {
    issues.push({ path: `${basePath}.name`, message: "Entity name must be a non-empty string." });
    fatal = true;
  } else {
    name = collapseWhitespace(raw.name);
    if (name.length > ENTITY_NAME_MAX_LENGTH) {
      issues.push({ path: `${basePath}.name`, message: `Entity name must be at most ${ENTITY_NAME_MAX_LENGTH} characters.` });
      fatal = true;
    }
  }

  let kind: EntityKind = "table";
  if ("kind" in raw && raw.kind !== undefined) {
    if (typeof raw.kind !== "string" || !isEntityKind(raw.kind)) {
      issues.push({ path: `${basePath}.kind`, message: `Expected one of: ${ENTITY_KINDS.join(", ")}.` });
      fatal = true;
    } else {
      kind = raw.kind;
    }
  }

  const logicalName = readOptionalText(raw, "logicalName", basePath, ENTITY_NAME_MAX_LENGTH, issues);
  const summary = readOptionalText(raw, "summary", basePath, ENTITY_TEXT_MAX_LENGTH, issues);

  const fields: EntityField[] = [];
  if ("fields" in raw && raw.fields !== undefined) {
    if (!Array.isArray(raw.fields)) {
      issues.push({ path: `${basePath}.fields`, message: "Expected an array of fields." });
      fatal = true;
    } else if (raw.fields.length > ENTITY_MAX_FIELDS) {
      issues.push({ path: `${basePath}.fields`, message: `At most ${ENTITY_MAX_FIELDS} fields are allowed.` });
      fatal = true;
    } else {
      for (let i = 0; i < raw.fields.length; i += 1) {
        const field = parseEntityField(raw.fields[i], `${basePath}.fields[${i}]`, issues);
        if (field !== undefined) {
          fields.push(field);
        }
      }
    }
  }

  const relations: EntityRelation[] = [];
  if ("relations" in raw && raw.relations !== undefined) {
    if (!Array.isArray(raw.relations)) {
      issues.push({ path: `${basePath}.relations`, message: "Expected an array of relations." });
      fatal = true;
    } else if (raw.relations.length > ENTITY_MAX_RELATIONS) {
      issues.push({ path: `${basePath}.relations`, message: `At most ${ENTITY_MAX_RELATIONS} relations are allowed.` });
      fatal = true;
    } else {
      for (let i = 0; i < raw.relations.length; i += 1) {
        const relation = parseEntityRelation(raw.relations[i], `${basePath}.relations[${i}]`, issues);
        if (relation !== undefined) {
          relations.push(relation);
        }
      }
    }
  }

  if (fatal) {
    return undefined;
  }

  return {
    name,
    kind,
    ...(logicalName !== undefined ? { logicalName } : {}),
    ...(summary !== undefined ? { summary } : {}),
    docId,
    fields,
    relations,
  };
}

function parseEntityField(raw: unknown, basePath: string, issues: ValidationIssue[]): EntityField | undefined {
  if (!isPlainRecord(raw)) {
    issues.push({ path: basePath, message: "Field must be a JSON object." });
    return undefined;
  }
  let valid = true;
  let name = "";
  if (typeof raw.name !== "string" || collapseWhitespace(raw.name) === "") {
    issues.push({ path: `${basePath}.name`, message: "Field name must be a non-empty string." });
    valid = false;
  } else {
    name = collapseWhitespace(raw.name);
    if (name.length > ENTITY_NAME_MAX_LENGTH) {
      issues.push({ path: `${basePath}.name`, message: `Field name must be at most ${ENTITY_NAME_MAX_LENGTH} characters.` });
      valid = false;
    }
  }

  let type = "";
  if (typeof raw.type !== "string" || collapseWhitespace(raw.type) === "") {
    issues.push({ path: `${basePath}.type`, message: "Field type must be a non-empty string." });
    valid = false;
  } else {
    type = collapseWhitespace(raw.type);
    if (type.length > ENTITY_NAME_MAX_LENGTH) {
      issues.push({ path: `${basePath}.type`, message: `Field type must be at most ${ENTITY_NAME_MAX_LENGTH} characters.` });
      valid = false;
    }
  }

  let key: FieldKeyKind = "none";
  if ("key" in raw && raw.key !== undefined) {
    if (typeof raw.key !== "string" || !isFieldKeyKind(raw.key)) {
      issues.push({ path: `${basePath}.key`, message: `Expected one of: ${FIELD_KEY_KINDS.join(", ")}.` });
      valid = false;
    } else {
      key = raw.key;
    }
  }

  let nullable: boolean | undefined;
  if ("nullable" in raw && raw.nullable !== undefined) {
    if (typeof raw.nullable !== "boolean") {
      issues.push({ path: `${basePath}.nullable`, message: "Expected a boolean." });
      valid = false;
    } else {
      nullable = raw.nullable;
    }
  }

  const logicalName = readOptionalText(raw, "logicalName", basePath, ENTITY_NAME_MAX_LENGTH, issues);
  const description = readOptionalText(raw, "description", basePath, ENTITY_TEXT_MAX_LENGTH, issues);
  const references = readOptionalText(raw, "references", basePath, ENTITY_NAME_MAX_LENGTH, issues);

  if (!valid) {
    return undefined;
  }

  return {
    name,
    ...(logicalName !== undefined ? { logicalName } : {}),
    type,
    key,
    ...(nullable !== undefined ? { nullable } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(references !== undefined ? { references } : {}),
  };
}

function parseEntityRelation(raw: unknown, basePath: string, issues: ValidationIssue[]): EntityRelation | undefined {
  if (!isPlainRecord(raw)) {
    issues.push({ path: basePath, message: "Relation must be a JSON object." });
    return undefined;
  }
  let valid = true;
  let to = "";
  if (typeof raw.to !== "string" || collapseWhitespace(raw.to) === "") {
    issues.push({ path: `${basePath}.to`, message: "Relation target 'to' must be a non-empty string." });
    valid = false;
  } else {
    to = collapseWhitespace(raw.to);
    if (to.length > ENTITY_NAME_MAX_LENGTH) {
      issues.push({ path: `${basePath}.to`, message: `Relation target must be at most ${ENTITY_NAME_MAX_LENGTH} characters.` });
      valid = false;
    }
  }

  let label = "";
  if (typeof raw.label !== "string" || collapseWhitespace(raw.label) === "") {
    issues.push({ path: `${basePath}.label`, message: "Relation label must be a non-empty string." });
    valid = false;
  } else {
    label = collapseWhitespace(raw.label);
    if (label.length > ENTITY_NAME_MAX_LENGTH) {
      issues.push({ path: `${basePath}.label`, message: `Relation label must be at most ${ENTITY_NAME_MAX_LENGTH} characters.` });
      valid = false;
    }
  }

  const cardinality = readOptionalText(raw, "cardinality", basePath, 32, issues);
  if (!valid) {
    return undefined;
  }
  return {
    to,
    label,
    ...(cardinality !== undefined ? { cardinality } : {}),
  };
}

function toMarkdownLines(markdown: string): string[] {
  return normalizeBody(markdown)
    .split("\n")
    .map((line) => line.replace(/^\t+/, (tabs) => "    ".repeat(tabs.length)));
}

const MAX_BLOCK_NESTING = 32;
const MAX_INLINE_NESTING = 32;
const MAX_URL_PARENS = 16;
const MAX_WIKILINK_LENGTH = 320;

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_OPEN = /^ {0,3}(#{1,6})[ \t]+(.+)$/;
const BLOCKQUOTE = /^ {0,3}>/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const TABLE_CELL_DELIMITER = /^:?-+:?$/;

interface RenderState {
  readonly prefix: string;
  readonly toc: TocEntry[];
  readonly anchors: Set<string>;
}

function renderDocument(markdown: string, prefix: string): { html: string; toc: readonly TocEntry[] } {
  const lines = toMarkdownLines(markdown);
  const state: RenderState = { prefix, toc: [], anchors: new Set() };
  const html = renderBlocks(parseBlocks(lines, 0), state, false);
  return { html, toc: state.toc };
}

function isBlank(line: string): boolean {
  return line.trim() === "";
}

function indentation(line: string): number {
  return line.length - line.trimStart().length;
}

function openFence(line: string): { marker: string; language: string } | undefined {
  const match = FENCE_OPEN.exec(line);
  const marker = match?.[1];
  if (marker === undefined) {
    return undefined;
  }
  const info = (match?.[2] ?? "").trim();
  if (marker.startsWith("`") && info.includes("`")) {
    return undefined;
  }
  const language = info.split(/\s+/)[0] ?? "";
  return { marker, language: /^[A-Za-z0-9_+#.-]{1,32}$/.test(language) ? language : "" };
}

function parseHeadingLine(line: string): { depth: HeadingDepth; text: string } | undefined {
  const trimmed = line.trimEnd();
  const match = HEADING_OPEN.exec(trimmed);
  if (match === null) {
    return undefined;
  }
  const hashes = match[1] ?? "#";
  let text = match[2] ?? "";
  let end = text.length;
  while (end > 0 && text[end - 1] === "#") {
    end -= 1;
  }
  if (end < text.length && end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) {
    text = text.slice(0, end).trimEnd();
  }
  return { depth: Math.min(hashes.length, 4) as HeadingDepth, text };
}

function isRuleLine(line: string): boolean {
  if (indentation(line) > 3) {
    return false;
  }
  const trimmed = line.trim();
  const marker = trimmed[0];
  if (marker !== "-" && marker !== "*" && marker !== "_") {
    return false;
  }
  let count = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const char = trimmed[i];
    if (char === marker) {
      count += 1;
    } else if (char !== " " && char !== "\t") {
      return false;
    }
  }
  return count >= 3;
}

function isTableDelimiterLine(line: string): boolean {
  if (indentation(line) > 3) {
    return false;
  }
  const trimmed = line.trim();
  if (trimmed === "" || !trimmed.includes("-")) {
    return false;
  }
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => TABLE_CELL_DELIMITER.test(cell));
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const header = lines[index];
  const delimiter = lines[index + 1];
  if (header === undefined || delimiter === undefined || !header.includes("|") || !isTableDelimiterLine(delimiter)) {
    return false;
  }
  return splitTableRow(header).length === splitTableRow(delimiter).length;
}

function startsBlock(lines: readonly string[], index: number, depth = 0): boolean {
  const line = lines[index] ?? "";
  return (
    openFence(line) !== undefined ||
    parseHeadingLine(line) !== undefined ||
    isRuleLine(line) ||
    (depth < MAX_BLOCK_NESTING && (BLOCKQUOTE.test(line) || LIST_ITEM.test(line))) ||
    isTableStart(lines, index)
  );
}

function parseBlocks(lines: readonly string[], depth = 0): Block[] {
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const fence = openFence(line);
    if (fence !== undefined) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index] ?? "";
        const close = /^ {0,3}(`{3,}|~{3,})$/.exec(candidate.trimEnd())?.[1];
        if (close !== undefined && close[0] === fence.marker[0] && close.length >= fence.marker.length) {
          index += 1;
          break;
        }
        code.push(candidate);
        index += 1;
      }
      blocks.push({ type: "code", language: fence.language, code: code.join("\n") });
      continue;
    }
    const heading = parseHeadingLine(line);
    if (heading !== undefined) {
      blocks.push({ type: "heading", depth: heading.depth, text: heading.text });
      index += 1;
      continue;
    }
    if (isRuleLine(line)) {
      blocks.push({ type: "rule" });
      index += 1;
      continue;
    }
    if (depth < MAX_BLOCK_NESTING && BLOCKQUOTE.test(line)) {
      const inner: string[] = [];
      while (index < lines.length && BLOCKQUOTE.test(lines[index] ?? "")) {
        inner.push((lines[index] ?? "").replace(/^ {0,3}> ?/, ""));
        index += 1;
      }
      blocks.push({ type: "blockquote", blocks: parseBlocks(inner, depth + 1) });
      continue;
    }
    if (depth < MAX_BLOCK_NESTING && LIST_ITEM.test(line)) {
      const list = parseList(lines, index, depth);
      blocks.push(list.block);
      index = list.next;
      continue;
    }
    if (isTableStart(lines, index)) {
      const table = parseTable(lines, index);
      blocks.push(table.block);
      index = table.next;
      continue;
    }
    const paragraph: string[] = [line.trimStart()];
    index += 1;
    while (index < lines.length && !isBlank(lines[index] ?? "") && !startsBlock(lines, index, depth)) {
      paragraph.push((lines[index] ?? "").trimStart());
      index += 1;
    }
    blocks.push({ type: "paragraph", text: paragraph.join("\n").trimEnd() });
  }
  return blocks;
}

function listMarkerKind(marker: string): string {
  return /^\d/.test(marker) ? `ordered${marker.slice(-1)}` : `bullet${marker}`;
}

function parseList(lines: readonly string[], start: number, depth: number): { block: Block; next: number } {
  const first = LIST_ITEM.exec(lines[start] ?? "");
  const firstMarker = first?.[2] ?? "-";
  const kind = listMarkerKind(firstMarker);
  const ordered = kind.startsWith("ordered");
  const items: ListItem[] = [];
  let loose = false;
  let index = start;

  while (index < lines.length) {
    const match = LIST_ITEM.exec(lines[index] ?? "");
    if (match === null || listMarkerKind(match[2] ?? "") !== kind) {
      break;
    }
    const contentIndent = (match[1] ?? "").length + (match[2] ?? "").length + Math.max((match[3] ?? " ").length, 1);
    const continuationIndent = Math.min(contentIndent, 2);
    const itemLines: string[] = [match[4] ?? ""];
    let previousBlank = false;
    index += 1;

    while (index < lines.length) {
      const line = lines[index] ?? "";
      if (isBlank(line)) {
        let next = index;
        while (next < lines.length && isBlank(lines[next] ?? "")) {
          next += 1;
        }
        const following = lines[next];
        if (following !== undefined && indentation(following) >= continuationIndent) {
          itemLines.push("");
          previousBlank = true;
          loose = true;
          index = next;
          continue;
        }
        if (following !== undefined && listMarkerKind(LIST_ITEM.exec(following)?.[2] ?? "") === kind) {
          loose = true;
        }
        index = next;
        break;
      }
      if (indentation(line) >= continuationIndent) {
        itemLines.push(line.slice(Math.min(indentation(line), contentIndent)));
        previousBlank = false;
        index += 1;
        continue;
      }
      if (!previousBlank && !startsBlock(lines, index, depth)) {
        itemLines.push(line.trim());
        index += 1;
        continue;
      }
      break;
    }

    const taskMatch = /^\[([ xX])\][ \t]+/.exec(itemLines[0] ?? "");
    const task: TaskState = taskMatch === null ? "none" : taskMatch[1] === " " ? "open" : "done";
    if (taskMatch !== null) {
      itemLines[0] = (itemLines[0] ?? "").slice(taskMatch[0].length);
    }
    items.push({ task, blocks: parseBlocks(itemLines, depth + 1) });
  }

  const startNumber = ordered ? Number.parseInt(firstMarker, 10) : 1;
  return { block: { type: "list", ordered, start: startNumber, loose, items }, next: index };
}

function splitTableRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) {
    row = row.slice(1);
  }
  if (row.endsWith("|") && !row.endsWith("\\|")) {
    row = row.slice(0, -1);
  }
  return row.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

function parseTable(lines: readonly string[], start: number): { block: Block; next: number } {
  const header = splitTableRow(lines[start] ?? "");
  const align = splitTableRow(lines[start + 1] ?? "").map((cell): Align => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : "none";
  });
  const rows: string[][] = [];
  let index = start + 2;
  while (index < lines.length && !isBlank(lines[index] ?? "") && (lines[index] ?? "").includes("|")) {
    const cells = splitTableRow(lines[index] ?? "");
    rows.push(header.map((_, column) => cells[column] ?? ""));
    index += 1;
  }
  return { block: { type: "table", align, header, rows }, next: index };
}

function renderBlocks(blocks: readonly Block[], state: RenderState, tight: boolean): string {
  return blocks.map((block) => renderBlock(block, state, tight)).join("\n");
}

function renderBlock(block: Block, state: RenderState, tight: boolean): string {
  switch (block.type) {
    case "heading": {
      const anchor = allocateAnchor(state, block.text);
      const text = toPlainText(block.text);
      if (text !== "") {
        state.toc.push({ depth: block.depth, text, anchor });
      }
      return `<h${block.depth} id="${escapeHtml(state.prefix + anchor)}">${renderInline(block.text, true)}</h${block.depth}>`;
    }
    case "paragraph": {
      const inline = renderInline(block.text, true);
      return tight ? inline : `<p>${inline}</p>`;
    }
    case "code": {
      const language = block.language === "" ? "" : ` class="language-${escapeHtml(block.language)}"`;
      const pre = `<pre><code${language}>${escapeHtml(block.code)}</code></pre>`;
      if (block.language.toLowerCase() === "er") {
        return `<details class="cm-er-def"><summary>ER 定義 (JSON)</summary>${pre}</details>`;
      }
      if (block.language.toLowerCase() === "mermaid") {
        return renderMermaidBlock(block.code);
      }
      return pre;
    }
    case "blockquote":
      return renderBlockquote(block.blocks, state);
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const start = block.ordered && block.start !== 1 ? ` start="${block.start}"` : "";
      const items = block.items.map((item) => {
        const checkbox =
          item.task === "none" ? "" : `<input type="checkbox" disabled${item.task === "done" ? " checked" : ""}> `;
        return `<li>${checkbox}${renderBlocks(item.blocks, state, !block.loose)}</li>`;
      });
      return `<${tag}${start}>\n${items.join("\n")}\n</${tag}>`;
    }
    case "table": {
      const cell = (tagName: "th" | "td", text: string, column: number): string => {
        const align = block.align[column] ?? "none";
        const style = align === "none" ? "" : ` style="text-align:${align}"`;
        return `<${tagName}${style}>${renderInline(text, true)}</${tagName}>`;
      };
      const head = `<thead><tr>${block.header.map((text, column) => cell("th", text, column)).join("")}</tr></thead>`;
      const body =
        block.rows.length === 0
          ? ""
          : `<tbody>${block.rows.map((row) => `<tr>${row.map((text, column) => cell("td", text, column)).join("")}</tr>`).join("")}</tbody>`;
      return `<div class="md-table"><table>${head}${body}</table></div>`;
    }
    case "rule":
      return "<hr>";
  }
}

const MERMAID_KIND_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:flowchart|graph)\b/i, "Flowchart"],
  [/^sequenceDiagram\b/i, "Sequence"],
  [/^stateDiagram(?:-v2)?\b/i, "State"],
  [/^classDiagram\b/i, "Class"],
  [/^erDiagram\b/i, "ER"],
  [/^gantt\b/i, "Gantt"],
  [/^journey\b/i, "Journey"],
  [/^mindmap\b/i, "Mindmap"],
  [/^timeline\b/i, "Timeline"],
  [/^gitGraph\b/i, "GitGraph"],
  [/^pie\b/i, "Pie"],
  [/^C4(?:Context|Container|Component|Dynamic|Deployment)\b/i, "C4"],
  [/^quadrantChart\b/i, "Quadrant"],
  [/^requirementDiagram\b/i, "Requirement"],
  [/^xychart(?:-beta)?\b/i, "XYChart"],
];

export function detectMermaidDiagramKind(code: string): string {
  for (const rawLine of code.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("%%")) {
      continue;
    }
    for (const [pattern, label] of MERMAID_KIND_PATTERNS) {
      if (pattern.test(line)) {
        return label;
      }
    }
    break;
  }
  return "Diagram";
}

function renderMermaidBlock(code: string): string {
  const kind = detectMermaidDiagramKind(code);
  const escapedKind = escapeHtml(kind);
  return [
    `<figure class="cm-mermaid" data-cm-mermaid data-cm-mermaid-kind="${escapedKind}">`,
    '<div class="cm-mermaid-bar">',
    `<span class="cm-mermaid-badge">Mermaid · ${escapedKind}</span>`,
    '<div class="cm-mermaid-actions">',
    '<button type="button" class="cm-mermaid-btn" data-cm-mermaid-canvas hidden>中央で表示</button>',
    '<button type="button" class="cm-mermaid-btn" data-cm-mermaid-expand hidden>拡大</button>',
    '<button type="button" class="cm-mermaid-btn" data-cm-mermaid-source-toggle aria-pressed="false" hidden>原文</button>',
    "</div>",
    "</div>",
    '<div class="cm-mermaid-render" data-cm-mermaid-render hidden></div>',
    '<div class="cm-mermaid-error" data-cm-mermaid-error role="alert" hidden></div>',
    `<pre class="cm-mermaid-source" data-cm-mermaid-source><code class="language-mermaid">${escapeHtml(code)}</code></pre>`,
    "</figure>",
  ].join("");
}

function renderBlockquote(blocks: readonly Block[], state: RenderState): string {
  const callout = parseCallout(blocks);
  if (callout === undefined) {
    return `<blockquote>\n${renderBlocks(blocks, state, false)}\n</blockquote>`;
  }
  const titleHtml = `<p class="cm-callout-title">${escapeHtml(callout.label)}</p>`;
  const bodyHtml = callout.blocks.length === 0 ? "" : `\n${renderBlocks(callout.blocks, state, false)}`;
  return `<blockquote class="cm-callout cm-callout-${callout.kind}">\n${titleHtml}${bodyHtml}\n</blockquote>`;
}

type CalloutKind = "decided" | "note" | "warning";

const CALLOUT_TAG_PATTERN = /^\[!(DECIDED|NOTE|WARNING)\](?:[ \t]+(.*))?$/i;
const CALLOUT_DECIDED_JP_PATTERN = /^(?:\*\*決定済み\*\*|決定済み)(?:[ \t]*[:：][ \t]*(.*))?$/;

function parseCallout(blocks: readonly Block[]): { kind: CalloutKind; label: string; blocks: readonly Block[] } | undefined {
  const first = blocks[0];
  if (first === undefined || first.type !== "paragraph") {
    return undefined;
  }
  const lines = first.text.split("\n");
  const firstLine = (lines[0] ?? "").trim();
  const restLines = lines.slice(1).join("\n").trim();

  let kind: CalloutKind | undefined;
  let label = "";
  let inlineTail = "";

  const tagMatch = CALLOUT_TAG_PATTERN.exec(firstLine);
  if (tagMatch !== null) {
    const rawKind = (tagMatch[1] ?? "").toLowerCase();
    if (rawKind === "decided" || rawKind === "note" || rawKind === "warning") {
      kind = rawKind;
      label = rawKind === "decided" ? "決定済み" : rawKind === "note" ? "NOTE" : "WARNING";
      inlineTail = (tagMatch[2] ?? "").trim();
    }
  } else {
    const jpMatch = CALLOUT_DECIDED_JP_PATTERN.exec(firstLine);
    if (jpMatch !== null) {
      kind = "decided";
      label = "決定済み";
      inlineTail = (jpMatch[1] ?? "").trim();
    }
  }

  if (kind === undefined) {
    return undefined;
  }

  const remainingFirst = [inlineTail, restLines].filter((part) => part !== "").join("\n");
  const nextBlocks: Block[] =
    remainingFirst === ""
      ? [...blocks.slice(1)]
      : [{ type: "paragraph", text: remainingFirst }, ...blocks.slice(1)];

  return { kind, label, blocks: nextBlocks };
}

function toPlainText(inline: string): string {
  return collapseWhitespace(
    inline
      .replace(/\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, "$2")
      .replace(/\[\[([^\]\n]+)\]\]/g, "$1")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[`*~]/g, "")
      .replace(/\\(.)/g, "$1"),
  );
}

function slugify(text: string): string {
  const slug = toPlainText(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
  return slug === "" ? "section" : slug;
}

function allocateAnchor(state: RenderState, text: string): string {
  const base = slugify(text);
  if (!state.anchors.has(base)) {
    state.anchors.add(base);
    return base;
  }
  let suffix = 1;
  let candidate = `${base}-${suffix}`;
  while (state.anchors.has(candidate)) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
  }
  state.anchors.add(candidate);
  return candidate;
}

const ESCAPABLE = new Set("\\`*_{}[]()#+-.!|~<>\"'");
const HARD_BREAK = / {2,}\n/y;
const AUTOLINK = /<(https?:\/\/[^\s<>]+)>/y;
const WORD_CHAR = /[\p{L}\p{N}]/u;

interface InlineMemo {
  readonly noBacktickFrom: Map<number, number>;
  readonly noEmphasisFrom: Map<string, number>;
  readonly lastCloseBracket: number;
  readonly lastDoubleCloseBracket: number;
  readonly lastCloseParen: number;
}

function createInlineMemo(text: string): InlineMemo {
  return {
    noBacktickFrom: new Map(),
    noEmphasisFrom: new Map(),
    lastCloseBracket: text.lastIndexOf("]"),
    lastDoubleCloseBracket: text.lastIndexOf("]]"),
    lastCloseParen: text.lastIndexOf(")"),
  };
}

function renderInline(text: string, allowLinks: boolean, depth = 0): string {
  if (depth >= MAX_INLINE_NESTING) {
    return escapeHtml(text);
  }
  const memo = createInlineMemo(text);
  let html = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";

    if (char === "\\") {
      const next = text[index + 1];
      if (next === "\n") {
        html += "<br>\n";
        index += 2;
        continue;
      }
      if (next !== undefined && ESCAPABLE.has(next)) {
        html += escapeHtml(next);
        index += 2;
        continue;
      }
    }

    if (char === "`") {
      const run = runLength(text, index, "`");
      const close = findBacktickClose(text, index + run, run, memo);
      if (close !== -1) {
        let code = text.slice(index + run, close).replace(/\n/g, " ");
        if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "") {
          code = code.slice(1, -1);
        }
        html += `<code>${escapeHtml(code)}</code>`;
        index = close + run;
        continue;
      }
      html += escapeHtml("`".repeat(run));
      index += run;
      continue;
    }

    if (allowLinks && char === "[" && text[index + 1] === "[") {
      const wiki = parseWikiLink(text, index, memo);
      if (wiki !== undefined) {
        if (isDocumentId(wiki.rawTarget)) {
          const escapedId = escapeHtml(wiki.rawTarget);
          const label = wiki.rawLabel !== "" ? renderInline(wiki.rawLabel, false, depth + 1) : escapedId;
          html += `<a href="?doc=${escapedId}" class="cm-wikilink" data-cm-doc-link="${escapedId}">${label}</a>`;
        } else {
          html += escapeHtml(wiki.rawFull);
        }
        index = wiki.end;
        continue;
      }
    }

    if (allowLinks && (char === "[" || (char === "!" && text[index + 1] === "["))) {
      const link = parseLink(text, char === "!" ? index + 1 : index, memo);
      if (link !== undefined) {
        html += renderLink(link.label, link.url, depth + 1);
        index = link.end;
        continue;
      }
    }

    if (char === "<" && allowLinks) {
      AUTOLINK.lastIndex = index;
      const autolink = AUTOLINK.exec(text);
      if (autolink !== null) {
        const url = autolink[1] ?? "";
        html += renderLink(escapeMarkdown(url), url, depth + 1);
        index += autolink[0].length;
        continue;
      }
    }

    if (char === "*" || char === "_" || char === "~") {
      const emphasis = parseEmphasis(text, index, allowLinks, memo, depth);
      if (emphasis !== undefined) {
        html += emphasis.html;
        index = emphasis.end;
        continue;
      }
      const run = runLength(text, index, char);
      html += escapeHtml(char.repeat(run));
      index += run;
      continue;
    }

    if (char === " ") {
      HARD_BREAK.lastIndex = index;
      if (HARD_BREAK.test(text)) {
        html += "<br>\n";
        index = HARD_BREAK.lastIndex;
        continue;
      }
    }

    html += escapeHtml(char);
    index += 1;
  }
  return html;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_[\]~<>]/g, "\\$&");
}

function runLength(text: string, start: number, char: string): number {
  let end = start;
  while (text[end] === char) {
    end += 1;
  }
  return end - start;
}

function findBacktickClose(text: string, from: number, run: number, memo?: InlineMemo): number {
  const miss = memo?.noBacktickFrom.get(run);
  if (miss !== undefined && from >= miss) {
    return -1;
  }
  let index = text.indexOf("`", from);
  while (index !== -1) {
    const length = runLength(text, index, "`");
    if (length === run) {
      return index;
    }
    index = text.indexOf("`", index + length);
  }
  memo?.noBacktickFrom.set(run, from);
  return -1;
}

function parseWikiLink(
  text: string,
  open: number,
  memo: InlineMemo,
): { rawTarget: string; rawLabel: string; rawFull: string; end: number } | undefined {
  if (open + 2 >= memo.lastDoubleCloseBracket) {
    return undefined;
  }
  const limit = Math.min(text.length - 1, open + 2 + MAX_WIKILINK_LENGTH);
  let cursor = open + 2;
  while (cursor < limit) {
    const char = text[cursor];
    if (char === "\n" || char === "[") {
      return undefined;
    }
    if (char === "]") {
      if (text[cursor + 1] === "]") {
        const raw = text.slice(open + 2, cursor);
        const pipe = raw.indexOf("|");
        const rawTarget = (pipe === -1 ? raw : raw.slice(0, pipe)).trim();
        const rawLabel = pipe === -1 ? "" : raw.slice(pipe + 1).trim();
        return { rawTarget, rawLabel, rawFull: text.slice(open, cursor + 2), end: cursor + 2 };
      }
      return undefined;
    }
    cursor += 1;
  }
  return undefined;
}

function renderLink(labelMarkdown: string, rawUrl: string, depth: number): string {
  const label = renderInline(labelMarkdown, false, depth);
  const href = sanitizeUrl(rawUrl);
  if (href === undefined) {
    return label;
  }
  const external = /^https?:/i.test(href) ? ' target="_blank" rel="noopener noreferrer"' : "";
  return `<a href="${escapeHtml(href)}"${external}>${label === "" ? escapeHtml(href) : label}</a>`;
}

function parseLink(text: string, open: number, memo: InlineMemo): { label: string; url: string; end: number } | undefined {
  if (open >= memo.lastCloseBracket || open >= memo.lastCloseParen) {
    return undefined;
  }
  let depth = 0;
  let index = open;
  let labelEnd = -1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "`") {
      const run = runLength(text, index, "`");
      const close = findBacktickClose(text, index + run, run, memo);
      index = close === -1 ? index + run : close + run;
      continue;
    }
    if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
      if (depth === 0) {
        labelEnd = index;
        break;
      }
    }
    index += 1;
  }
  if (labelEnd === -1 || text[labelEnd + 1] !== "(" || labelEnd + 2 > memo.lastCloseParen) {
    return undefined;
  }
  let cursor = labelEnd + 2;
  while (text[cursor] === " ") {
    cursor += 1;
  }
  let url = "";
  if (text[cursor] === "<") {
    const close = text.indexOf(">", cursor);
    if (close === -1) {
      return undefined;
    }
    url = text.slice(cursor + 1, close);
    cursor = close + 1;
  } else {
    let parens = 0;
    const start = cursor;
    while (cursor < text.length) {
      const char = text[cursor] ?? "";
      if (/\s/.test(char)) {
        break;
      }
      if (char === "(") {
        parens += 1;
        if (parens > MAX_URL_PARENS) {
          return undefined;
        }
      } else if (char === ")") {
        if (parens === 0) {
          break;
        }
        parens -= 1;
      }
      cursor += 1;
    }
    url = text.slice(start, cursor);
  }
  while (text[cursor] === " ") {
    cursor += 1;
  }
  const titleOpen = text[cursor];
  if (titleOpen === '"' || titleOpen === "'") {
    const close = text.indexOf(titleOpen, cursor + 1);
    if (close === -1) {
      return undefined;
    }
    cursor = close + 1;
    while (text[cursor] === " ") {
      cursor += 1;
    }
  }
  if (text[cursor] !== ")") {
    return undefined;
  }
  return { label: text.slice(open + 1, labelEnd), url, end: cursor + 1 };
}

function parseEmphasis(
  text: string,
  start: number,
  allowLinks: boolean,
  memo: InlineMemo,
  depth: number,
): { html: string; end: number } | undefined {
  const char = text[start] ?? "";
  const run = runLength(text, start, char);
  const after = text[start + run];
  if (after === undefined || /\s/.test(after)) {
    return undefined;
  }
  if (char === "_" && start > 0 && WORD_CHAR.test(text[start - 1] ?? "")) {
    return undefined;
  }
  const size = char === "~" ? (run === 2 ? 2 : 0) : Math.min(run, 3);
  if (size === 0 || (char !== "~" && run > 3)) {
    return undefined;
  }
  const close = findEmphasisClose(text, start + size, char, size, memo);
  if (close === -1) {
    return undefined;
  }
  const inner = renderInline(text.slice(start + size, close), allowLinks, depth + 1);
  const wrapped =
    char === "~"
      ? `<del>${inner}</del>`
      : size === 1
        ? `<em>${inner}</em>`
        : size === 2
          ? `<strong>${inner}</strong>`
          : `<strong><em>${inner}</em></strong>`;
  return { html: wrapped, end: close + size };
}

function findEmphasisClose(text: string, from: number, char: string, size: number, memo: InlineMemo): number {
  const key = `${char}:${size}`;
  const miss = memo.noEmphasisFrom.get(key);
  if (miss !== undefined && from >= miss) {
    return -1;
  }
  let index = from;
  while (index < text.length) {
    const current = text[index];
    if (current === "\\") {
      index += 2;
      continue;
    }
    if (current === "`") {
      const run = runLength(text, index, "`");
      const close = findBacktickClose(text, index + run, run, memo);
      index = close === -1 ? index + run : close + run;
      continue;
    }
    if (current === char) {
      const run = runLength(text, index, char);
      const before = text[index - 1] ?? "";
      const following = text[index + run] ?? "";
      const closable =
        run === size &&
        index > from &&
        !/\s/.test(before) &&
        (char !== "_" || !WORD_CHAR.test(following));
      if (closable) {
        return index;
      }
      index += run;
      continue;
    }
    index += 1;
  }
  memo.noEmphasisFrom.set(key, from);
  return -1;
}
