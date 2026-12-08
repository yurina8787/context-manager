import { buildContextAtlas } from "./graph.js";
import { escapeHtml, serializeJsonForScript } from "./html.js";
import { extractToc, renderMarkdownToSafeHtml } from "./markdown.js";
import { countFacets } from "./search.js";
import {
  type AtlasEdge,
  type ContextAtlas,
  type ContextDocument,
  type DocumentId,
  type DocumentWarning,
  type PositionedEntity,
  type TocEntry,
  DOCUMENT_CATEGORIES,
  DOCUMENT_STATUSES,
} from "./types.js";

/** T3 Code rejects `html_render` payloads above this many characters. */
export const T3_HTML_MAX_LENGTH = 512_000;

export interface T3DocumentsView {
  readonly title: string;
  readonly documents: readonly ContextDocument[];
  readonly selectedId?: DocumentId;
  readonly warnings: readonly DocumentWarning[];
}

/** A complete, self-contained page for T3 Code `html_render` / `html_preview`. */
export function renderT3DocumentsHtml(view: T3DocumentsView): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(view.title)}</title>`,
    "<style>html, body { background: transparent; }</style>",
    "</head>",
    "<body>",
    renderT3DocumentsFragment(view),
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/** The same view without the document shell, for embedding into a host page that defines the T3 theme variables. */
export function renderT3DocumentsFragment(view: T3DocumentsView): string {
  const selectedId = resolveSelectedId(view);
  return [
    `<style>${T3_DOCUMENTS_CSS}</style>`,
    renderRoot(view.documents, selectedId, view.warnings),
    `<script>${CONTROLLER_SCRIPT}</script>`,
  ].join("\n");
}

export function resolveSelectedId(view: T3DocumentsView): DocumentId | undefined {
  const requested = view.documents.find((document) => document.id === view.selectedId);
  return (requested ?? view.documents[0])?.id;
}

function renderRoot(
  documents: readonly ContextDocument[],
  selectedId: DocumentId | undefined,
  warnings: readonly DocumentWarning[],
): string {
  const selectedAttribute = selectedId === undefined ? "" : ` data-cm-selected="${escapeHtml(selectedId)}"`;
  const warningCallout = renderWarnings(warnings);
  if (documents.length === 0) {
    return [
      '<div class="cm" data-cm-root>',
      warningCallout,
      '<p class="cm-empty">No documents to show.</p>',
      '<script type="application/json" data-cm-data>[]</script>',
      "</div>",
    ]
      .filter((part) => part !== "")
      .join("\n");
  }
  const facets = countFacets(documents);
  const categoryOptions = DOCUMENT_CATEGORIES.filter((category) => facets.categories[category] > 0).map(
    (category) => `<option value="${category}">${label(category)} (${facets.categories[category]})</option>`,
  );
  const statusOptions = DOCUMENT_STATUSES.filter((status) => facets.statuses[status] > 0).map(
    (status) => `<option value="${status}">${label(status)} (${facets.statuses[status]})</option>`,
  );
  const data = documents.map((document) => ({
    id: document.id,
    category: document.category,
    status: document.status,
    text: [document.id, document.title, document.summary, document.category, document.status, ...document.tags, document.body]
      .join("\n")
      .toLowerCase(),
  }));

  const atlas = buildContextAtlas(documents, warnings);
  const erSection = renderErSection(atlas);
  const erDataScript =
    atlas.entities.length === 0
      ? ""
      : `<script type="application/json" data-cm-er-data>${serializeJsonForScript(buildErPayload(atlas))}</script>`;

  return [
    `<div class="cm" data-cm-root${selectedAttribute}>`,
    warningCallout,
    '<div class="cm-controls">',
    '<input class="cm-input cm-search" type="search" placeholder="Search documents" aria-label="Search documents" autocomplete="off" data-cm-search>',
    `<select class="cm-input" aria-label="Filter by category" data-cm-filter="category"><option value="">All categories</option>${categoryOptions.join("")}</select>`,
    `<select class="cm-input" aria-label="Filter by status" data-cm-filter="status"><option value="">All statuses</option>${statusOptions.join("")}</select>`,
    "</div>",
    `<p class="cm-count" aria-live="polite" data-cm-count>${documents.length} ${documents.length === 1 ? "document" : "documents"}</p>`,
    erSection,
    '<div class="cm-layout">',
    '<nav class="cm-list" aria-label="Documents">',
    '<ul role="list">',
    ...documents.map((document) => renderListItem(document, document.id === selectedId)),
    "</ul>",
    '<p class="cm-empty" hidden data-cm-empty>No documents match.</p>',
    "</nav>",
    '<div class="cm-docs">',
    ...documents.map((document) => renderArticle(document, document.id === selectedId)),
    "</div>",
    "</div>",
    `<script type="application/json" data-cm-data>${serializeJsonForScript(data)}</script>`,
    erDataScript,
    "</div>",
  ]
    .filter((part) => part !== "")
    .join("\n");
}

interface ErClientPayload {
  readonly name: string;
  readonly kind: string;
  readonly logicalName?: string;
  readonly summary?: string;
  readonly docId: DocumentId;
  readonly fields: PositionedEntity["fields"];
  readonly outgoing: readonly { readonly to: string; readonly label: string; readonly cardinality?: string; readonly broken: boolean }[];
  readonly incoming: readonly { readonly from: string; readonly label: string; readonly cardinality?: string }[];
}

function buildErPayload(atlas: ContextAtlas): readonly ErClientPayload[] {
  return atlas.entities.map((entity) => ({
    name: entity.name,
    kind: entity.kind,
    ...(entity.logicalName !== undefined ? { logicalName: entity.logicalName } : {}),
    ...(entity.summary !== undefined ? { summary: entity.summary } : {}),
    docId: entity.docId,
    fields: entity.fields,
    outgoing: atlas.edges
      .filter((edge) => edge.from === entity.name)
      .map((edge) => ({
        to: edge.to,
        label: edge.label,
        ...(edge.cardinality !== undefined ? { cardinality: edge.cardinality } : {}),
        broken: edge.broken,
      })),
    incoming: atlas.edges
      .filter((edge) => !edge.broken && edge.to === entity.name)
      .map((edge) => ({
        from: edge.from,
        label: edge.label,
        ...(edge.cardinality !== undefined ? { cardinality: edge.cardinality } : {}),
      })),
  }));
}

function renderErSection(atlas: ContextAtlas): string {
  if (atlas.entities.length === 0) {
    return "";
  }
  const byName = new Map(atlas.entities.map((entity) => [entity.name, entity]));
  const pairOffsets = computeEdgePairOffsets(atlas.edges);
  const edgesSvg = atlas.edges
    .map((edge, idx) => renderErEdgeSvg(edge, byName, pairOffsets[idx] ?? 0))
    .filter((part) => part !== "")
    .join("\n");
  const nodesSvg = atlas.entities.map((entity) => renderErNodeSvg(entity)).join("\n");
  const first = atlas.entities[0];
  const initialDetail = first === undefined ? "" : renderInitialErDetail(first, atlas.edges);

  return [
    '<section class="cm-er" aria-label="Entity relationship diagram" data-cm-er>',
    `<div class="cm-er-head"><span class="cm-er-title">ER Diagram (${atlas.entities.length})</span><span class="cm-er-hint">Hover a table for details · Click to open document</span></div>`,
    '<div class="cm-er-canvas">',
    `<svg class="cm-er-svg" viewBox="0 0 ${atlas.canvas.width} ${atlas.canvas.height}" role="img" aria-label="Entity relationship diagram">`,
    edgesSvg,
    nodesSvg,
    "</svg>",
    "</div>",
    `<div class="cm-er-detail" aria-live="polite" data-cm-er-detail${first !== undefined ? ` data-cm-er-active="${escapeHtml(first.name)}"` : ""}>${initialDetail}</div>`,
    "</section>",
  ].join("\n");
}

function computeEdgePairOffsets(edges: readonly AtlasEdge[]): number[] {
  const groups = new Map<string, number[]>();
  edges.forEach((edge, idx) => {
    const key = edge.from < edge.to ? `${edge.from}\0${edge.to}` : `${edge.to}\0${edge.from}`;
    const list = groups.get(key) ?? [];
    list.push(idx);
    groups.set(key, list);
  });
  const offsets = new Array<number>(edges.length).fill(0);
  for (const indices of groups.values()) {
    if (indices.length <= 1) continue;
    const center = (indices.length - 1) / 2;
    indices.forEach((edgeIdx, pos) => {
      offsets[edgeIdx] = Math.round((pos - center) * 32);
    });
  }
  return offsets;
}

function renderErEdgeSvg(edge: AtlasEdge, byName: ReadonlyMap<string, PositionedEntity>, offset: number): string {
  const from = byName.get(edge.from);
  const to = byName.get(edge.to);
  if (from === undefined || to === undefined) {
    return "";
  }
  const rightToLeft = from.x + from.width <= to.x;
  const x1 = rightToLeft ? from.x + from.width : from.x;
  const y1 = from.y + Math.round(from.height / 2) + Math.round(offset * 0.35);
  const x2 = rightToLeft ? to.x : to.x + to.width;
  const y2 = to.y + Math.round(to.height / 2) + Math.round(offset * 0.35);
  const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
  const c1x = rightToLeft ? x1 + dx : x1 - dx;
  const c2x = rightToLeft ? x2 - dx : x2 + dx;
  const c1y = y1 + offset;
  const c2y = y2 + offset;
  const midX = Math.round((x1 + x2) / 2);
  const midY = Math.round((y1 + y2) / 2 + offset * 0.75) - 6;
  const labelText = edge.cardinality !== undefined ? `${edge.label} (${edge.cardinality})` : edge.label;

  return [
    `<g class="cm-er-edge" data-cm-er-edge data-from="${escapeHtml(edge.from)}" data-to="${escapeHtml(edge.to)}">`,
    `<path d="M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}" fill="none" />`,
    `<circle cx="${x2}" cy="${y2}" r="3.5" />`,
    `<text x="${midX}" y="${midY}" text-anchor="middle">${escapeHtml(truncate(labelText, 28))}</text>`,
    "</g>",
  ].join("");
}

function renderErNodeSvg(entity: PositionedEntity): string {
  const previewFields = entity.fields.slice(0, 3);
  const fieldLines = previewFields.map((field, index) => {
    const y = entity.y + 62 + index * 20;
    const prefix = field.key === "pk" ? "PK " : field.key === "fk" ? "FK " : "";
    const text = truncate(`${prefix}${field.name}: ${field.type}`, 28);
    return `<text class="cm-er-field" x="${entity.x + 12}" y="${y}">${escapeHtml(text)}</text>`;
  });
  const more =
    entity.fields.length > 3
      ? `<text class="cm-er-more" x="${entity.x + 12}" y="${entity.y + 62 + 3 * 20}">+${entity.fields.length - 3} more</text>`
      : "";
  return [
    `<g class="cm-er-node" tabindex="0" role="button" data-cm-er-node="${escapeHtml(entity.name)}" data-cm-er-doc="${escapeHtml(entity.docId)}">`,
    `<rect class="cm-er-card" x="${entity.x}" y="${entity.y}" width="${entity.width}" height="${entity.height}" rx="8" />`,
    `<line class="cm-er-divider" x1="${entity.x}" y1="${entity.y + 38}" x2="${entity.x + entity.width}" y2="${entity.y + 38}" />`,
    `<text class="cm-er-name" x="${entity.x + 12}" y="${entity.y + 24}">${escapeHtml(truncate(entity.name, 20))}</text>`,
    `<text class="cm-er-kind" x="${entity.x + entity.width - 12}" y="${entity.y + 24}" text-anchor="end">${escapeHtml(entity.kind)}</text>`,
    ...fieldLines,
    more,
    "</g>",
  ]
    .filter((part) => part !== "")
    .join("");
}

function renderInitialErDetail(entity: PositionedEntity, edges: readonly AtlasEdge[]): string {
  const logical = entity.logicalName !== undefined ? ` <span class="cm-er-logical">${escapeHtml(entity.logicalName)}</span>` : "";
  const summary = entity.summary !== undefined ? `<p class="cm-er-summary">${escapeHtml(entity.summary)}</p>` : "";
  const fieldRows = entity.fields
    .map(
      (field) =>
        `<tr><td>${escapeHtml(field.key === "none" ? "-" : field.key.toUpperCase())}</td><td><code>${escapeHtml(field.name)}</code></td><td><code>${escapeHtml(field.type)}</code></td><td>${escapeHtml(field.description ?? field.logicalName ?? field.references ?? "")}</td></tr>`,
    )
    .join("");
  const table =
    fieldRows === ""
      ? ""
      : `<div class="md-table"><table><thead><tr><th>Key</th><th>Field</th><th>Type</th><th>Details</th></tr></thead><tbody>${fieldRows}</tbody></table></div>`;
  const relItems = [
    ...edges
      .filter((edge) => edge.from === entity.name)
      .map((edge) => `<li>→ <code>${escapeHtml(edge.to)}</code> (${escapeHtml(edge.label)})</li>`),
    ...edges
      .filter((edge) => !edge.broken && edge.to === entity.name)
      .map((edge) => `<li>← <code>${escapeHtml(edge.from)}</code> (${escapeHtml(edge.label)})</li>`),
  ];
  const rels = relItems.length === 0 ? "" : `<ul class="cm-er-rels">${relItems.join("")}</ul>`;
  return [
    `<div class="cm-er-detail-head"><strong>${escapeHtml(entity.name)}</strong>${logical}<span class="cm-badge">${escapeHtml(entity.kind)}</span><span class="cm-er-docref">${escapeHtml(entity.docId)}.md</span></div>`,
    summary,
    table,
    rels,
  ]
    .filter((part) => part !== "")
    .join("");
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function renderWarnings(warnings: readonly DocumentWarning[]): string {
  if (warnings.length === 0) {
    return "";
  }
  const noun = warnings.length === 1 ? "file was" : "files were";
  const items = warnings.map((warning) => {
    const details =
      warning.issues !== undefined && warning.issues.length > 0
        ? ` (${warning.issues.map((issue) => `<code>${escapeHtml(issue.path)}</code>: ${escapeHtml(issue.message)}`).join("; ")})`
        : "";
    return `<li><code>${escapeHtml(warning.file)}</code> — ${escapeHtml(warning.message)}${details}</li>`;
  });
  return `<aside class="cm-warnings" role="note" aria-label="Skipped files" data-cm-warnings><p class="cm-warnings-title">${warnings.length} ${noun} skipped</p><ul>${items.join("")}</ul></aside>`;
}

function renderListItem(document: ContextDocument, selected: boolean): string {
  const id = escapeHtml(document.id);
  const summary =
    document.summary === "" ? "" : `<span class="cm-item-summary">${escapeHtml(document.summary)}</span>`;
  return [
    `<li data-cm-item="${id}">`,
    `<button type="button" class="cm-item" aria-current="${selected}" data-cm-select="${id}">`,
    `<span class="cm-item-title">${escapeHtml(document.title)}</span>`,
    `<span class="cm-item-meta">${label(document.category)} · ${label(document.status)}</span>`,
    summary,
    "</button>",
    "</li>",
  ].join("");
}

function renderArticle(document: ContextDocument, selected: boolean): string {
  const anchorPrefix = `${document.id}--`;
  let toc: readonly TocEntry[] = [];
  let bodyHtml: string;
  try {
    toc = extractToc(document.body);
    bodyHtml = renderMarkdownToSafeHtml(document.body, { anchorPrefix });
  } catch {
    bodyHtml = `<pre><code>${escapeHtml(document.body)}</code></pre>`;
  }
  const badges = [
    `<span class="cm-badge">${label(document.category)}</span>`,
    `<span class="cm-badge">${label(document.status)}</span>`,
    ...document.tags.map((tag) => `<span class="cm-badge">#${escapeHtml(tag)}</span>`),
  ];
  return [
    `<article class="cm-doc" data-cm-doc="${escapeHtml(document.id)}"${selected ? "" : " hidden"}>`,
    '<header class="cm-doc-header">',
    `<h2 class="cm-doc-title">${escapeHtml(document.title)}</h2>`,
    document.summary === "" ? "" : `<p class="cm-doc-summary">${escapeHtml(document.summary)}</p>`,
    `<div class="cm-badges">${badges.join("")}</div>`,
    `<p class="cm-doc-meta">${escapeHtml(document.id)} · Updated ${escapeHtml(document.updatedAt.slice(0, 10))}</p>`,
    "</header>",
    renderToc(toc, anchorPrefix),
    `<div class="cm-body">\n${bodyHtml}\n</div>`,
    "</article>",
  ]
    .filter((part) => part !== "")
    .join("\n");
}

function renderToc(toc: readonly TocEntry[], anchorPrefix: string): string {
  if (toc.length < 2) {
    return "";
  }
  const minDepth = Math.min(...toc.map((entry) => entry.depth));
  const items = toc.map(
    (entry) =>
      `<li class="cm-toc-l${entry.depth - minDepth}"><a href="#${escapeHtml(anchorPrefix + entry.anchor)}" data-cm-toc>${escapeHtml(entry.text)}</a></li>`,
  );
  return `<nav class="cm-toc" aria-label="Contents"><p class="cm-toc-title">Contents</p><ul role="list">${items.join("")}</ul></nav>`;
}

function label(value: string): string {
  return escapeHtml(value.charAt(0).toUpperCase() + value.slice(1));
}

const T3_DOCUMENTS_CSS = `
.cm { background: transparent; color: var(--foreground); font-family: var(--font-sans); font-size: 14px; line-height: 1.55; }
.cm *, .cm *::before, .cm *::after { box-sizing: border-box; }
.cm [hidden] { display: none !important; }
.cm-controls { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 8px; }
.cm-warnings { margin: 0 0 12px; padding: 10px 12px; background: var(--card); border: 1px solid var(--border); border-left: 3px solid var(--muted-foreground); border-radius: var(--radius); font-size: 13px; }
.cm-warnings-title { margin: 0 0 4px; font-weight: 600; }
.cm-warnings ul { margin: 0; padding-left: 1.2em; }
.cm-warnings li { margin: 2px 0; color: var(--muted-foreground); overflow-wrap: anywhere; }
.cm-warnings code { font-family: var(--font-mono); font-size: 12px; color: var(--foreground); }
.cm-input { font: inherit; color: var(--foreground); background: transparent; border: 1px solid var(--border); border-radius: var(--radius); padding: 6px 10px; min-width: 0; }
.cm-input option { background: var(--card); color: var(--foreground); }
.cm-search { flex: 1 1 12rem; }
.cm-input:focus-visible, .cm-item:focus-visible, .cm a:focus-visible { outline: 2px solid var(--muted-foreground); outline-offset: 1px; }
.cm-count, .cm-empty { margin: 0 0 12px; color: var(--muted-foreground); font-size: 12px; }
.cm-layout { display: grid; grid-template-columns: minmax(0, 13rem) minmax(0, 1fr); gap: 16px; align-items: start; }
.cm-list ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.cm-item { display: block; width: 100%; text-align: left; font: inherit; color: inherit; background: transparent; border: 1px solid transparent; border-radius: var(--radius); padding: 8px 10px; cursor: pointer; }
.cm-item:hover { border-color: var(--border); }
.cm-item[aria-current="true"] { background: var(--secondary); color: var(--secondary-foreground); border-color: var(--border); }
.cm-item-title { display: block; font-weight: 600; overflow-wrap: anywhere; }
.cm-item-meta, .cm-item-summary { display: block; font-size: 12px; color: var(--muted-foreground); }
.cm-item-summary { margin-top: 2px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.cm-doc { min-width: 0; background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px; }
.cm-doc-header { margin: 0 0 12px; padding: 0 0 12px; border-bottom: 1px solid var(--border); }
.cm-doc-title { margin: 0 0 4px; font-size: 20px; line-height: 1.3; overflow-wrap: anywhere; }
.cm-doc-summary { margin: 0 0 8px; color: var(--muted-foreground); }
.cm-badges { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 8px; }
.cm-badge { background: var(--secondary); color: var(--secondary-foreground); border-radius: 999px; padding: 1px 8px; font-size: 12px; line-height: 1.6; }
.cm-doc-meta { margin: 0; font-size: 12px; color: var(--muted-foreground); }
.cm-toc { margin: 0 0 16px; font-size: 13px; }
.cm-toc-title { margin: 0 0 4px; font-size: 12px; font-weight: 600; color: var(--muted-foreground); }
.cm-toc ul { list-style: none; margin: 0; padding: 0; }
.cm-toc li { margin: 2px 0; }
.cm-toc-l1 { padding-left: 12px; }
.cm-toc-l2 { padding-left: 24px; }
.cm-toc-l3 { padding-left: 36px; }
.cm-toc a { color: var(--muted-foreground); text-decoration: none; }
.cm-toc a:hover { color: var(--foreground); text-decoration: underline; }
.cm-body { overflow-wrap: anywhere; }
.cm-body > :first-child { margin-top: 0; }
.cm-body > :last-child { margin-bottom: 0; }
.cm-body h1, .cm-body h2, .cm-body h3, .cm-body h4 { line-height: 1.3; margin: 1.4em 0 0.5em; scroll-margin-top: 8px; }
.cm-body h1 { font-size: 1.4em; }
.cm-body h2 { font-size: 1.2em; }
.cm-body h3 { font-size: 1.05em; }
.cm-body h4 { font-size: 1em; }
.cm-body p, .cm-body ul, .cm-body ol, .cm-body blockquote, .cm-body pre, .cm-body .md-table { margin: 0 0 0.8em; }
.cm-body ul, .cm-body ol { padding-left: 1.4em; }
.cm-body li > ul, .cm-body li > ol { margin: 0.2em 0; }
.cm-body a { color: var(--foreground); text-decoration: underline; text-underline-offset: 2px; }
.cm-body code { font-family: var(--font-mono); font-size: 0.9em; background: var(--code-background); border-radius: 4px; padding: 0.1em 0.35em; }
.cm-body pre { background: var(--code-background); border-radius: var(--radius); padding: 12px 14px; overflow-x: auto; line-height: 1.45; }
.cm-body pre code { background: transparent; padding: 0; font-size: 12.5px; }
.cm-body blockquote { margin-left: 0; padding: 0 0 0 12px; border-left: 3px solid var(--border); color: var(--muted-foreground); }
.cm-body blockquote.cm-callout { padding: 10px 12px; background: var(--secondary); border: 1px solid var(--border); border-left: 3px solid var(--foreground); border-radius: var(--radius); color: var(--foreground); }
.cm-body .cm-callout-title { margin: 0 0 4px; font-size: 12px; font-weight: 700; letter-spacing: 0.02em; color: var(--secondary-foreground); }
.cm-body a.cm-wikilink { font-weight: 500; text-decoration-style: dotted; }
.cm-er { margin: 0 0 14px; background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px; }
.cm-er-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 6px 12px; margin: 0 0 8px; }
.cm-er-title { font-weight: 600; font-size: 13px; }
.cm-er-hint { font-size: 12px; color: var(--muted-foreground); }
.cm-er-canvas { overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--code-background); padding: 6px; }
.cm-er-svg { display: block; width: 100%; min-width: 680px; height: auto; }
.cm-er-edge path { stroke: var(--muted-foreground); stroke-width: 1.5; opacity: 0.65; transition: opacity 120ms ease, stroke-width 120ms ease; }
.cm-er-edge circle { fill: var(--muted-foreground); opacity: 0.7; }
.cm-er-edge text { font-family: var(--font-mono); font-size: 10.5px; fill: var(--muted-foreground); paint-order: stroke; stroke: var(--code-background); stroke-width: 4px; stroke-linejoin: round; }
.cm-body details.cm-er-def { margin: 0 0 0.8em; border: 1px solid var(--border); border-radius: var(--radius); padding: 6px 10px; background: var(--secondary); }
.cm-body details.cm-er-def summary { cursor: pointer; font-size: 12px; font-weight: 600; color: var(--muted-foreground); }
.cm-body details.cm-er-def[open] summary { margin-bottom: 8px; }
.cm-er-edge.is-highlighted path { stroke: var(--foreground); stroke-width: 2.25; opacity: 1; }
.cm-er-edge.is-highlighted circle { fill: var(--foreground); opacity: 1; }
.cm-er-edge.is-highlighted text { fill: var(--foreground); font-weight: 600; }
.cm-er-edge.is-dimmed { opacity: 0.22; }
.cm-er-node { cursor: pointer; transition: opacity 120ms ease; }
.cm-er-node:focus-visible { outline: none; }
.cm-er-card { fill: var(--card); stroke: var(--border); stroke-width: 1.25; }
.cm-er-divider { stroke: var(--border); stroke-width: 1; }
.cm-er-name { font-family: var(--font-sans); font-size: 12.5px; font-weight: 600; fill: var(--foreground); }
.cm-er-kind { font-family: var(--font-mono); font-size: 10.5px; fill: var(--muted-foreground); }
.cm-er-field { font-family: var(--font-mono); font-size: 11px; fill: var(--muted-foreground); }
.cm-er-more { font-family: var(--font-sans); font-size: 10.5px; fill: var(--muted-foreground); }
.cm-er-node.is-hovered .cm-er-card, .cm-er-node:focus-visible .cm-er-card { stroke: var(--foreground); stroke-width: 2.2; fill: var(--secondary); }
.cm-er-node.is-neighbor .cm-er-card { stroke: var(--muted-foreground); stroke-width: 1.75; }
.cm-er-node.is-dimmed { opacity: 0.35; }
.cm-er-detail { margin-top: 10px; padding: 10px 12px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--code-background); font-size: 12.5px; }
.cm-er-detail-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 6px; }
.cm-er-logical, .cm-er-docref, .cm-er-summary { color: var(--muted-foreground); font-size: 12px; }
.cm-er-docref { margin-left: auto; font-family: var(--font-mono); }
.cm-er-summary { margin: 0 0 8px; }
.cm-er-detail table { width: 100%; border-collapse: collapse; font-size: 12px; margin: 6px 0 0; }
.cm-er-detail th, .cm-er-detail td { border: 1px solid var(--border); padding: 4px 8px; text-align: left; }
.cm-er-detail th { background: var(--secondary); color: var(--secondary-foreground); font-weight: 600; }
.cm-er-detail code { font-family: var(--font-mono); font-size: 11.5px; }
.cm-er-rels { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 12px; font-size: 12px; color: var(--muted-foreground); }
.cm-body hr { border: 0; border-top: 1px solid var(--border); margin: 1.2em 0; }
.cm-body .md-table { overflow-x: auto; }
.cm-body table { border-collapse: collapse; font-size: 13px; }
.cm-body th, .cm-body td { border: 1px solid var(--border); padding: 6px 10px; text-align: left; vertical-align: top; }
.cm-body td code { white-space: nowrap; }
.cm-body th { background: var(--secondary); color: var(--secondary-foreground); font-weight: 600; }
.cm-body input[type="checkbox"] { margin: 0 0.35em 0 0; vertical-align: middle; }
.cm-body .cm-mermaid { margin: 0 0 1em; border: 1px solid var(--border); border-radius: 8px; background: var(--card); overflow: hidden; }
.cm-body .cm-mermaid-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--border); background: var(--secondary); font-size: 11.5px; }
.cm-body .cm-mermaid-badge { font-family: var(--font-mono); font-weight: 700; color: var(--secondary-foreground); }
.cm-body .cm-mermaid-bar::after { content: "Live Preview で SVG 表示"; font-size: 11px; color: var(--muted-foreground); }
.cm-body .cm-mermaid-source { margin: 0; border: 0; border-radius: 0; }
@media (max-width: 559px) {
  .cm-layout { grid-template-columns: minmax(0, 1fr); }
  .cm-list ul { max-height: 16rem; overflow-y: auto; }
}
`.trim();

const CONTROLLER_SCRIPT = `
(() => {
  const host = typeof window !== "undefined" ? window : globalThis;
  if (host.__cmControllerBound) {
    if (typeof host.__cmApply === "function") host.__cmApply();
    return;
  }
  host.__cmControllerBound = true;
  const states = [];
  const roots = () => Array.from(document.querySelectorAll("[data-cm-root]"));
  const readData = (el) => {
    const node = el.querySelector("script[data-cm-data]");
    try { return JSON.parse((node && node.textContent) || "[]"); } catch { return []; }
  };
  const readErData = (el) => {
    const node = el.querySelector("script[data-cm-er-data]");
    try { return JSON.parse((node && node.textContent) || "[]"); } catch { return []; }
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));
  const toggleClass = (node, name, on) => {
    if (!node) return;
    if (node.classList && typeof node.classList.toggle === "function") {
      node.classList.toggle(name, Boolean(on));
      return;
    }
    const raw = (node.getAttribute && node.getAttribute("class")) || "";
    const parts = raw.split(/\\s+/).filter(Boolean).filter((item) => item !== name);
    if (on) parts.push(name);
    if (node.setAttribute) node.setAttribute("class", parts.join(" "));
  };
  const renderErDetailHtml = (entity) => {
    const logical = entity.logicalName ? ' <span class="cm-er-logical">' + esc(entity.logicalName) + "</span>" : "";
    const summary = entity.summary ? '<p class="cm-er-summary">' + esc(entity.summary) + "</p>" : "";
    const rows = (entity.fields || []).map((f) =>
      "<tr><td>" + esc(f.key === "none" ? "-" : String(f.key || "").toUpperCase()) +
      "</td><td><code>" + esc(f.name) + "</code></td><td><code>" + esc(f.type) +
      "</code></td><td>" + esc(f.description || f.logicalName || f.references || "") + "</td></tr>").join("");
    const table = rows ? '<div class="md-table"><table><thead><tr><th>Key</th><th>Field</th><th>Type</th><th>Details</th></tr></thead><tbody>' + rows + "</tbody></table></div>" : "";
    const rels = []
      .concat((entity.outgoing || []).map((r) => "<li>→ <code>" + esc(r.to) + "</code> (" + esc(r.label) + (r.broken ? " · missing" : "") + ")</li>"))
      .concat((entity.incoming || []).map((r) => "<li>← <code>" + esc(r.from) + "</code> (" + esc(r.label) + ")</li>"));
    const relHtml = rels.length ? '<ul class="cm-er-rels">' + rels.join("") + "</ul>" : "";
    return '<div class="cm-er-detail-head"><strong>' + esc(entity.name) + "</strong>" + logical +
      '<span class="cm-badge">' + esc(entity.kind) + '</span><span class="cm-er-docref">' + esc(entity.docId) + ".md</span></div>" +
      summary + table + relHtml;
  };
  const applyErHighlight = (el, hoveredName) => {
    const erRoot = el.querySelector("[data-cm-er]");
    if (!erRoot) return;
    const entities = readErData(el);
    const edges = Array.from(erRoot.querySelectorAll("[data-cm-er-edge]"));
    const nodes = Array.from(erRoot.querySelectorAll("[data-cm-er-node]"));
    const neighbors = new Set();
    if (hoveredName) {
      edges.forEach((edge) => {
        const from = edge.getAttribute("data-from");
        const to = edge.getAttribute("data-to");
        const connected = from === hoveredName || to === hoveredName;
        toggleClass(edge, "is-highlighted", connected);
        toggleClass(edge, "is-dimmed", !connected);
        if (connected) {
          if (from && from !== hoveredName) neighbors.add(from);
          if (to && to !== hoveredName) neighbors.add(to);
        }
      });
      nodes.forEach((node) => {
        const name = node.getAttribute("data-cm-er-node");
        toggleClass(node, "is-hovered", name === hoveredName);
        toggleClass(node, "is-neighbor", name !== hoveredName && neighbors.has(name));
        toggleClass(node, "is-dimmed", name !== hoveredName && !neighbors.has(name));
      });
      const detail = erRoot.querySelector("[data-cm-er-detail]");
      const entity = entities.find((item) => item.name === hoveredName);
      if (detail && entity) {
        detail.setAttribute("data-cm-er-active", entity.name);
        detail.innerHTML = renderErDetailHtml(entity);
      }
    } else {
      edges.forEach((edge) => {
        toggleClass(edge, "is-highlighted", false);
        toggleClass(edge, "is-dimmed", false);
      });
      nodes.forEach((node) => {
        toggleClass(node, "is-hovered", false);
        toggleClass(node, "is-neighbor", false);
        toggleClass(node, "is-dimmed", false);
      });
    }
  };
  const readUrlDoc = () => {
    try { return new URL(location.href).searchParams.get("doc"); } catch { return null; }
  };
  const writeUrlDoc = (id) => {
    try {
      const url = new URL(location.href);
      url.searchParams.set("doc", id);
      history.replaceState(history.state, "", url.href);
    } catch {}
  };
  const stateFor = (el, index) => {
    if (!states[index]) {
      states[index] = {
        q: "",
        category: "",
        status: "",
        selected: (index === 0 ? readUrlDoc() : null) || el.getAttribute("data-cm-selected") || null,
      };
    }
    return states[index];
  };
  const applyRoot = (el, index) => {
    const state = stateFor(el, index);
    const docs = readData(el);
    const terms = state.q.toLowerCase().split(/\\s+/).filter(Boolean);
    const visible = docs.filter((doc) =>
      (!state.category || doc.category === state.category) &&
      (!state.status || doc.status === state.status) &&
      terms.every((term) => doc.text.includes(term)));
    const ids = new Set(visible.map((doc) => doc.id));
    if (!state.selected || !ids.has(state.selected)) state.selected = visible.length > 0 ? visible[0].id : null;
    el.querySelectorAll("[data-cm-item]").forEach((node) => { node.hidden = !ids.has(node.getAttribute("data-cm-item")); });
    el.querySelectorAll("[data-cm-select]").forEach((node) => {
      node.setAttribute("aria-current", String(node.getAttribute("data-cm-select") === state.selected));
    });
    el.querySelectorAll("[data-cm-doc]").forEach((node) => { node.hidden = node.getAttribute("data-cm-doc") !== state.selected; });
    const empty = el.querySelector("[data-cm-empty]");
    if (empty) empty.hidden = visible.length > 0;
    const count = el.querySelector("[data-cm-count]");
    if (count) {
      const noun = docs.length === 1 ? " document" : " documents";
      count.textContent = visible.length === docs.length ? docs.length + noun : visible.length + " of " + docs.length + noun;
    }
    const search = el.querySelector("[data-cm-search]");
    if (search && search.value !== state.q) search.value = state.q;
    el.querySelectorAll("[data-cm-filter]").forEach((node) => {
      const value = node.getAttribute("data-cm-filter") === "status" ? state.status : state.category;
      if (node.value !== value) node.value = value;
    });
  };
  const applyAll = () => {
    roots().forEach((el, index) => applyRoot(el, index));
  };
  const findRoot = (target) => {
    const el = target && typeof target.closest === "function" ? target.closest("[data-cm-root]") : null;
    if (!el) return null;
    const index = roots().indexOf(el);
    return index === -1 ? null : { el, index };
  };
  document.addEventListener("input", (event) => {
    const target = event.target;
    if (target && typeof target.matches === "function" && target.matches("[data-cm-search]")) {
      const found = findRoot(target);
      if (!found) return;
      stateFor(found.el, found.index).q = target.value;
      applyRoot(found.el, found.index);
    }
  });
  document.addEventListener("change", (event) => {
    const target = event.target;
    if (target && typeof target.matches === "function" && target.matches("[data-cm-filter]")) {
      const found = findRoot(target);
      if (!found) return;
      const state = stateFor(found.el, found.index);
      if (target.getAttribute("data-cm-filter") === "status") state.status = target.value;
      else state.category = target.value;
      applyRoot(found.el, found.index);
    }
  });
  document.addEventListener("click", (event) => {
    const raw = event.target;
    const target = raw && typeof raw.closest === "function" ? raw : raw && raw.parentElement ? raw.parentElement : null;
    if (!target) return;
    const item = target.closest("[data-cm-select]");
    if (item) {
      const found = findRoot(item);
      if (!found) return;
      const state = stateFor(found.el, found.index);
      state.selected = item.getAttribute("data-cm-select");
      applyRoot(found.el, found.index);
      if (found.index === 0 && state.selected) writeUrlDoc(state.selected);
      return;
    }
    const erNode = target.closest("[data-cm-er-node]");
    if (erNode) {
      const found = findRoot(erNode);
      if (!found) return;
      const docId = erNode.getAttribute("data-cm-er-doc");
      const entityName = erNode.getAttribute("data-cm-er-node");
      if (entityName) applyErHighlight(found.el, entityName);
      if (docId) {
        const state = stateFor(found.el, found.index);
        state.selected = docId;
        applyRoot(found.el, found.index);
        if (found.index === 0) writeUrlDoc(docId);
      }
      return;
    }
    const wikiLink = target.closest("a[data-cm-doc-link]");
    if (wikiLink) {
      const found = findRoot(wikiLink);
      const docId = wikiLink.getAttribute("data-cm-doc-link");
      if (found && docId && readData(found.el).some((doc) => doc.id === docId)) {
        event.preventDefault();
        const state = stateFor(found.el, found.index);
        state.selected = docId;
        applyRoot(found.el, found.index);
        if (found.index === 0) writeUrlDoc(docId);
      }
      return;
    }
    const link = target.closest("a[data-cm-toc]");
    if (link) {
      const heading = document.getElementById((link.getAttribute("href") || "").slice(1));
      if (heading) {
        event.preventDefault();
        heading.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  });
  document.addEventListener("mouseover", (event) => {
    const raw = event.target;
    const target = raw && typeof raw.closest === "function" ? raw : raw && raw.parentElement ? raw.parentElement : null;
    const erNode = target ? target.closest("[data-cm-er-node]") : null;
    if (!erNode) return;
    const found = findRoot(erNode);
    if (!found) return;
    applyErHighlight(found.el, erNode.getAttribute("data-cm-er-node"));
  });
  document.addEventListener("mouseout", (event) => {
    const raw = event.target;
    const target = raw && typeof raw.closest === "function" ? raw : raw && raw.parentElement ? raw.parentElement : null;
    const erNode = target ? target.closest("[data-cm-er-node]") : null;
    if (!erNode) return;
    const related = event.relatedTarget;
    if (related && typeof related.closest === "function" && related.closest("[data-cm-er-node]") === erNode) return;
    const found = findRoot(erNode);
    if (!found) return;
    applyErHighlight(found.el, null);
  });
  document.addEventListener("focusin", (event) => {
    const raw = event.target;
    const target = raw && typeof raw.closest === "function" ? raw : raw && raw.parentElement ? raw.parentElement : null;
    const erNode = target ? target.closest("[data-cm-er-node]") : null;
    if (!erNode) return;
    const found = findRoot(erNode);
    if (!found) return;
    applyErHighlight(found.el, erNode.getAttribute("data-cm-er-node"));
  });
  document.addEventListener("cm:refresh", applyAll);
  host.__cmApply = applyAll;
  applyAll();
})();
`.trim();
