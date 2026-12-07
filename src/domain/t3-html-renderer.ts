import { escapeHtml, serializeJsonForScript } from "./html.js";
import { extractToc, renderMarkdownToSafeHtml } from "./markdown.js";
import { countFacets } from "./search.js";
import {
  type ContextDocument,
  type DocumentId,
  type DocumentWarning,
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

  return [
    `<div class="cm" data-cm-root${selectedAttribute}>`,
    warningCallout,
    '<div class="cm-controls">',
    '<input class="cm-input cm-search" type="search" placeholder="Search documents" aria-label="Search documents" autocomplete="off" data-cm-search>',
    `<select class="cm-input" aria-label="Filter by category" data-cm-filter="category"><option value="">All categories</option>${categoryOptions.join("")}</select>`,
    `<select class="cm-input" aria-label="Filter by status" data-cm-filter="status"><option value="">All statuses</option>${statusOptions.join("")}</select>`,
    "</div>",
    `<p class="cm-count" aria-live="polite" data-cm-count>${documents.length} ${documents.length === 1 ? "document" : "documents"}</p>`,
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
    "</div>",
  ]
    .filter((part) => part !== "")
    .join("\n");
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
.cm-body hr { border: 0; border-top: 1px solid var(--border); margin: 1.2em 0; }
.cm-body .md-table { overflow-x: auto; }
.cm-body table { border-collapse: collapse; font-size: 13px; }
.cm-body th, .cm-body td { border: 1px solid var(--border); padding: 6px 10px; text-align: left; vertical-align: top; }
.cm-body td code { white-space: nowrap; }
.cm-body th { background: var(--secondary); color: var(--secondary-foreground); font-weight: 600; }
.cm-body input[type="checkbox"] { margin: 0 0.35em 0 0; vertical-align: middle; }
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
    const link = target.closest("a[data-cm-toc]");
    if (link) {
      const heading = document.getElementById((link.getAttribute("href") || "").slice(1));
      if (heading) {
        event.preventDefault();
        heading.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  });
  document.addEventListener("cm:refresh", applyAll);
  host.__cmApply = applyAll;
  applyAll();
})();
`.trim();
