import {
  type ContextDocument,
  type DocumentCategory,
  type DocumentQuery,
  type DocumentStatus,
  type Tag,
  DOCUMENT_CATEGORIES,
  DOCUMENT_STATUSES,
} from "./types.js";

export interface SearchHit {
  readonly document: ContextDocument;
  readonly score: number;
}

export interface SearchResult {
  readonly hits: readonly SearchHit[];
  /** Number of matching documents before `limit` was applied. */
  readonly total: number;
}

export interface TagCount {
  readonly tag: Tag;
  readonly count: number;
}

export interface DocumentFacets {
  readonly categories: Readonly<Record<DocumentCategory, number>>;
  readonly statuses: Readonly<Record<DocumentStatus, number>>;
  readonly tags: readonly TagCount[];
}

const WEIGHTS = {
  idExact: 12,
  idPartial: 6,
  title: 10,
  tagExact: 8,
  tagPartial: 4,
  summary: 4,
  bodyOccurrence: 1,
  bodyOccurrenceCap: 5,
} as const;

export function tokenizeQuery(text: string | undefined): readonly string[] {
  if (text === undefined) {
    return [];
  }
  return [...new Set(text.toLowerCase().split(/\s+/).filter((term) => term !== ""))];
}

export function matchesFilters(document: ContextDocument, query: DocumentQuery): boolean {
  if (query.category !== undefined && document.category !== query.category) {
    return false;
  }
  if (query.status !== undefined && document.status !== query.status) {
    return false;
  }
  return (query.tags ?? []).every((tag) => document.tags.includes(tag));
}

/** Relevance of a document for the given terms; 0 when any term matches nowhere. */
export function scoreDocument(document: ContextDocument, terms: readonly string[]): number {
  const id = document.id.toLowerCase();
  const title = document.title.toLowerCase();
  const summary = document.summary.toLowerCase();
  const body = document.body.toLowerCase();
  let total = 0;
  for (const term of terms) {
    let score = 0;
    score += id === term ? WEIGHTS.idExact : id.includes(term) ? WEIGHTS.idPartial : 0;
    score += title.includes(term) ? WEIGHTS.title : 0;
    score += document.tags.some((tag) => tag === term)
      ? WEIGHTS.tagExact
      : document.tags.some((tag) => tag.includes(term))
        ? WEIGHTS.tagPartial
        : 0;
    score += summary.includes(term) ? WEIGHTS.summary : 0;
    score += Math.min(countOccurrences(body, term), WEIGHTS.bodyOccurrenceCap) * WEIGHTS.bodyOccurrence;
    if (score === 0) {
      return 0;
    }
    total += score;
  }
  return total;
}

export function compareHits(left: SearchHit, right: SearchHit): number {
  return (
    right.score - left.score ||
    compareStrings(right.document.updatedAt, left.document.updatedAt) ||
    compareStrings(left.document.id, right.document.id)
  );
}

export function searchDocuments(documents: readonly ContextDocument[], query: DocumentQuery): SearchResult {
  const terms = tokenizeQuery(query.text);
  const hits: SearchHit[] = [];
  for (const document of documents) {
    if (!matchesFilters(document, query)) {
      continue;
    }
    const score = terms.length === 0 ? 0 : scoreDocument(document, terms);
    if (terms.length === 0 || score > 0) {
      hits.push({ document, score });
    }
  }
  hits.sort(compareHits);
  const limited = query.limit === undefined ? hits : hits.slice(0, Math.max(0, query.limit));
  return { hits: limited, total: hits.length };
}

export function countFacets(documents: readonly ContextDocument[]): DocumentFacets {
  const categories = Object.fromEntries(DOCUMENT_CATEGORIES.map((category) => [category, 0])) as Record<
    DocumentCategory,
    number
  >;
  const statuses = Object.fromEntries(DOCUMENT_STATUSES.map((status) => [status, 0])) as Record<
    DocumentStatus,
    number
  >;
  const tags = new Map<Tag, number>();
  for (const document of documents) {
    categories[document.category] += 1;
    statuses[document.status] += 1;
    for (const tag of document.tags) {
      tags.set(tag, (tags.get(tag) ?? 0) + 1);
    }
  }
  const tagCounts = [...tags.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((left, right) => right.count - left.count || compareStrings(left.tag, right.tag));
  return { categories, statuses, tags: tagCounts };
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
