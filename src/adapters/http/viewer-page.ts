import { escapeHtml } from "../../domain/html.js";
import type { DocumentWarning, DomainError } from "../../domain/types.js";

export interface ViewerPageInput {
  readonly title: string;
  readonly docsDir: string;
  readonly fragment?: string;
  readonly warnings?: readonly DocumentWarning[];
  readonly error?: DomainError;
}

/**
 * Wraps the T3 documents fragment in a standalone page: it defines the T3 theme variables for light and dark mode,
 * adds a theme toggle, and swaps in fresh content whenever `/api/events` reports a change.
 */
export function renderViewerPage(input: ViewerPageInput): string {
  const alerts = [
    input.error === undefined ? "" : renderError(input.error),
    input.warnings !== undefined && input.warnings.length > 0 ? renderWarnings(input.warnings) : "",
  ]
    .filter((part) => part !== "")
    .join("\n");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    `<title>${escapeHtml(input.title)}</title>`,
    `<script>${THEME_BOOTSTRAP}</script>`,
    `<style>${VIEWER_CSS}</style>`,
    "</head>",
    "<body>",
    '<div class="viewer">',
    '<header class="viewer-bar">',
    `<div class="viewer-brand"><strong>${escapeHtml(input.title)}</strong><span class="viewer-dir" title="${escapeHtml(input.docsDir)}">${escapeHtml(input.docsDir)}</span></div>`,
    '<div class="viewer-actions">',
    '<span class="viewer-live" data-viewer-live data-state="off">Connecting…</span>',
    '<button type="button" class="viewer-theme" data-viewer-theme aria-label="Toggle dark mode">Theme</button>',
    "</div>",
    "</header>",
    `<div data-viewer-alert>${alerts}</div>`,
    input.fragment ?? '<div class="cm" data-cm-root></div>',
    "</div>",
    `<script>${VIEWER_SCRIPT}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function renderError(error: DomainError): string {
  const issues =
    error.kind === "validation_error" && error.issues.length > 0
      ? `<ul>${error.issues.map((issue) => `<li><code>${escapeHtml(issue.path)}</code> ${escapeHtml(issue.message)}</li>`).join("")}</ul>`
      : "";
  return `<div class="viewer-alert" role="alert"><p><strong>${escapeHtml(error.kind)}</strong> ${escapeHtml(error.message)}</p>${issues}</div>`;
}

function renderWarnings(warnings: readonly DocumentWarning[]): string {
  const noun = warnings.length === 1 ? "file was" : "files were";
  const items = warnings.map((warning) => {
    const details =
      warning.issues !== undefined && warning.issues.length > 0
        ? ` (${warning.issues.map((issue) => `<code>${escapeHtml(issue.path)}</code>: ${escapeHtml(issue.message)}`).join("; ")})`
        : "";
    return `<li><code>${escapeHtml(warning.file)}</code> — ${escapeHtml(warning.message)}${details}</li>`;
  });
  return `<div class="viewer-alert viewer-warning" role="alert"><p><strong>warning</strong> ${warnings.length} ${noun} skipped while loading documents.</p><ul>${items.join("")}</ul></div>`;
}

const THEME_BOOTSTRAP = `
(() => {
  let stored = null;
  try { stored = localStorage.getItem("cm-theme"); } catch {}
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = stored === "light" || stored === "dark" ? stored : prefersDark ? "dark" : "light";
})();
`.trim();

const VIEWER_CSS = `
:root {
  color-scheme: light;
  --background: #ffffff;
  --foreground: #18181b;
  --muted-foreground: #5f6470;
  --card: #fafafa;
  --secondary: #f0f1f3;
  --secondary-foreground: #18181b;
  --border: #e2e4e8;
  --code-background: #f3f4f6;
  --radius: 10px;
  --font-sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif;
  --font-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --background: #0e1013;
  --foreground: #e7e9ec;
  --muted-foreground: #9aa2ad;
  --card: #15181c;
  --secondary: #22272e;
  --secondary-foreground: #e7e9ec;
  --border: #2b3139;
  --code-background: #1b1f25;
}
body { margin: 0; background: var(--background); color: var(--foreground); font-family: var(--font-sans); }
.viewer { max-width: 72rem; margin: 0 auto; padding: 16px 20px 48px; }
.viewer-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin: 0 0 16px; }
.viewer-brand { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; min-width: 0; }
.viewer-dir { color: var(--muted-foreground); font-family: var(--font-mono); font-size: 12px; overflow-wrap: anywhere; }
.viewer-actions { display: flex; align-items: center; gap: 12px; font-size: 13px; }
.viewer-live { color: var(--muted-foreground); }
.viewer-live::before { content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; background: var(--muted-foreground); }
.viewer-live[data-state="on"]::before { background: #16a34a; }
.viewer-live[data-state="error"]::before { background: #dc2626; }
.viewer-theme { font: inherit; color: var(--foreground); background: transparent; border: 1px solid var(--border); border-radius: var(--radius); padding: 4px 12px; cursor: pointer; }
.viewer-theme:focus-visible { outline: 2px solid var(--muted-foreground); outline-offset: 1px; }
.viewer-alert { margin: 0 0 16px; padding: 12px 16px; border: 1px solid #dc2626; border-radius: var(--radius); background: var(--card); font-size: 14px; }
.viewer-warning { border-color: #d97706; }
.viewer-alert p { margin: 0; }
.viewer-alert ul { margin: 8px 0 0; padding-left: 1.2em; }
.viewer-alert code { font-family: var(--font-mono); font-size: 12px; }
.viewer .cm-warnings { display: none; }
`.trim();

const VIEWER_SCRIPT = `
(() => {
  const html = document.documentElement;
  const toggle = document.querySelector("[data-viewer-theme]");
  const syncToggle = () => {
    if (!toggle) return;
    const dark = html.dataset.theme === "dark";
    toggle.textContent = dark ? "Light mode" : "Dark mode";
    toggle.setAttribute("aria-pressed", String(dark));
  };
  syncToggle();
  if (toggle) toggle.addEventListener("click", () => {
    html.dataset.theme = html.dataset.theme === "dark" ? "light" : "dark";
    try { localStorage.setItem("cm-theme", html.dataset.theme); } catch {}
    syncToggle();
  });

  const live = document.querySelector("[data-viewer-live]");
  const setLive = (text, state) => {
    if (!live) return;
    live.textContent = text;
    live.dataset.state = state;
  };
  let refreshing = false;
  let pending = false;
  const refresh = async () => {
    if (refreshing) { pending = true; return; }
    refreshing = true;
    try {
      const response = await fetch(location.pathname + location.search, { cache: "no-store", headers: { accept: "text/html" } });
      const next = new DOMParser().parseFromString(await response.text(), "text/html");
      const active = document.activeElement;
      const searchFocused = active instanceof HTMLInputElement && active.matches("[data-cm-search]");
      for (const selector of ["[data-viewer-alert]", "[data-cm-root]"]) {
        const incoming = next.querySelector(selector);
        const current = document.querySelector(selector);
        if (incoming && current) current.replaceWith(document.importNode(incoming, true));
      }
      document.dispatchEvent(new CustomEvent("cm:refresh"));
      const search = document.querySelector("[data-cm-search]");
      if (searchFocused && search instanceof HTMLInputElement) {
        search.focus();
        search.setSelectionRange(search.value.length, search.value.length);
      }
      setLive("Live", "on");
    } catch {
      setLive("Refresh failed", "error");
    } finally {
      refreshing = false;
      if (pending) { pending = false; refresh(); }
    }
  };
  if (!("EventSource" in window)) { setLive("Live refresh unavailable", "off"); return; }
  let connectedBefore = false;
  const events = new EventSource("/api/events");
  events.addEventListener("ready", (event) => {
    let watching = true;
    try { watching = JSON.parse(event.data || "{}").watching !== false; } catch {}
    if (!watching) {
      setLive("Watcher stopped", "error");
    } else {
      setLive("Live", "on");
      if (connectedBefore) refresh();
    }
    connectedBefore = true;
  });
  events.addEventListener("watcher_error", () => setLive("Watcher stopped", "error"));
  events.addEventListener("error", () => setLive("Reconnecting…", "off"));
  events.addEventListener("change", refresh);
})();
`.trim();
