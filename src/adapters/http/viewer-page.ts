import { PROJECTS_INDEX_PATH, projectBasePath, projectDocPath } from "../../app/atlas-routes.js";
import type { AtlasDocumentItem, ContextAtlasSnapshot } from "../../app/context-service.js";
import type { ProjectSummary } from "../../app/workspace-registry.js";
import { escapeHtml, serializeJsonForScript } from "../../domain/html.js";
import {
  type AtlasDiagnostic,
  type AtlasEdge,
  type BacklinkEntry,
  type DocumentCategory,
  type DocumentWarning,
  type DomainError,
  type PositionedEntity,
  type TocEntry,
  DOCUMENT_CATEGORIES,
  DOCUMENT_STATUSES,
} from "../../domain/types.js";

export type AtlasViewMode = "context" | "logical" | "physical";
export type AtlasDetailTab = "er" | "spec" | "backlinks" | "diagnostics";

export interface ViewerPageInput {
  readonly title: string;
  readonly docsDir: string;
  readonly snapshot?: ContextAtlasSnapshot;
  readonly warnings?: readonly DocumentWarning[];
  readonly error?: DomainError;
  readonly initialMode?: AtlasViewMode;
  readonly initialTab?: AtlasDetailTab;
  readonly projects?: readonly ProjectSummary[];
  readonly activeProject?: ProjectSummary;
}

export interface ProjectHubCard {
  readonly project: ProjectSummary;
  readonly isDefault: boolean;
  readonly url: string;
  readonly documentCount?: number;
  readonly entityCount?: number;
  readonly diagnosticCount?: number;
  readonly warningCount?: number;
  readonly error?: string;
}

export interface ProjectsHubPageInput {
  readonly title: string;
  readonly cards: readonly ProjectHubCard[];
  readonly error?: DomainError;
  readonly serverOrigin?: string;
  readonly authRequired?: boolean;
}

const INDEX_GROUPS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly categories: readonly DocumentCategory[];
}> = [
  { id: "spec", label: "仕様", categories: ["spec"] },
  { id: "skill", label: "Skills", categories: ["skill"] },
  { id: "decision", label: "決定", categories: ["decision"] },
  { id: "design", label: "設計・ガイド", categories: ["architecture", "guide", "reference", "note"] },
];

const CATEGORY_LABELS: Readonly<Record<DocumentCategory, string>> = {
  spec: "仕様",
  skill: "Skill",
  decision: "決定",
  architecture: "アーキテクチャ",
  guide: "ガイド",
  reference: "リファレンス",
  note: "メモ",
};

/**
 * Renders the standalone 3-pane Context Atlas viewer page:
 * - Left pane: grouped context index (`仕様`, `Skills`, `決定`, `設計・ガイド`), scope & category filters, status bar
 * - Center pane: `dynamic-er` interactive ER canvas with hover-driven table detail dock, mode switcher, and node dragging
 * - Right pane: Context detail panel (`仕様`, `バックリンク`, `検査` tabs), raw Markdown toggle, and ER focus link
 * - Modal: `+ 仕様を追加` / live Markdown editor posting to `POST /api/documents`
 */
export function renderViewerPage(input: ViewerPageInput): string {
  const mode: AtlasViewMode = input.initialMode ?? "context";
  const tab: AtlasDetailTab = input.initialTab ?? "spec";
  const snapshot = input.snapshot;
  const warnings = input.warnings ?? snapshot?.warnings ?? [];
  const alerts = [
    input.error === undefined ? "" : renderError(input.error),
    warnings.length > 0 ? renderWarnings(warnings) : "",
  ]
    .filter((part) => part !== "")
    .join("\n");

  const projects = input.projects ?? [];
  const activeProject = input.activeProject ?? projects[0];
  const activeProjectId = activeProject?.id ?? null;
  const docPathPrefix = deriveDocPathPrefix(input.docsDir, activeProject);
  const pageTitle = activeProject !== undefined && activeProject.name !== "" ? `${activeProject.name} — ${input.title}` : input.title;
  const payload = {
    title: input.title,
    docsDir: input.docsDir,
    docPathPrefix,
    initialMode: mode,
    initialTab: tab,
    projects,
    activeProjectId,
    snapshot: snapshot ?? emptySnapshot(input.title, warnings),
  };

  const activeDoc = resolveActiveDocument(payload.snapshot);
  const activeEntity = resolveActiveEntity(payload.snapshot, activeDoc);

  return [
    "<!doctype html>",
    '<html lang="ja">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="dark light">',
    `<title>${escapeHtml(pageTitle)}</title>`,
    `<script>${THEME_BOOTSTRAP}</script>`,
    '<script defer src="/assets/mermaid.min.js" data-atlas-mermaid-script></script>',
    `<style>${ATLAS_CSS}</style>`,
    "</head>",
    "<body>",
    `<div class="atlas-app" data-cm-root data-atlas-root data-atlas-mode="${mode}">`,
    renderTopBar(input.title, input.docsDir, payload.snapshot.documents.length, projects, activeProject),
    `<div data-viewer-alert>${alerts}</div>`,
    '<div class="atlas-workspace">',
    '<div class="atlas-drawer-backdrop" data-atlas-close-drawer hidden></div>',
    renderLeftPane(payload.snapshot, activeDoc, activeProjectId),
    renderCenterPane(payload.snapshot, activeDoc, mode, activeEntity, docPathPrefix),
    renderRightPane(payload.snapshot, activeDoc, activeEntity, mode, tab, activeProjectId, docPathPrefix),
    "</div>",
    renderEditorModal(),
    renderMermaidModal(),
    `<script type="application/json" data-atlas-state>${serializeJsonForScript(payload)}</script>`,
    "</div>",
    `<script>${ATLAS_SCRIPT}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/**
 * Renders the multi-project directory hub at `/` (multi-project) and `/projects`.
 * Every project is a real `<a href="/projects/<id>">` link so new-tab, copy-link, and browser history work natively.
 */
export function renderProjectsHubPage(input: ProjectsHubPageInput): string {
  const alertHtml = input.error !== undefined ? renderError(input.error) : "";
  const cardsHtml =
    input.cards.length === 0
      ? '<div class="hub-empty"><p>登録されているプロジェクトがありません。</p></div>'
      : input.cards
          .map((card) => {
            const { project } = card;
            const kindLabel = project.kind === "git" ? "Git" : project.kind === "remote" ? "Remote" : "Local";
            const kindClass = `hub-kind hub-kind-${escapeHtml(project.kind)}`;
            const defaultBadge = card.isDefault ? '<span class="atlas-pill atlas-pill-er">既定</span>' : "";
            const statsHtml =
              card.error !== undefined
                ? `<div class="hub-card-error" role="status">読み込みエラー: ${escapeHtml(card.error)}</div>`
                : [
                    '<div class="hub-card-stats">',
                    `<span>文書 <strong>${card.documentCount ?? 0}</strong></span>`,
                    `<span>ER <strong>${card.entityCount ?? 0}</strong></span>`,
                    `<span class="${(card.diagnosticCount ?? 0) > 0 ? "hub-stat-warn" : "hub-stat-ok"}">${
                      (card.diagnosticCount ?? 0) > 0 ? `診断 ${card.diagnosticCount}件` : "診断OK"
                    }</span>`,
                    (card.warningCount ?? 0) > 0
                      ? `<span class="hub-stat-warn">警告 ${card.warningCount}件</span>`
                      : "",
                    "</div>",
                  ]
                    .filter((part) => part !== "")
                    .join("");
            return [
              `<a class="hub-card" href="${escapeHtml(card.url)}" data-atlas-project-card="${escapeHtml(project.id)}">`,
              '<div class="hub-card-head">',
              `<strong class="hub-card-title">${escapeHtml(project.name)}</strong>`,
              `<span class="${kindClass}">${kindLabel}</span>`,
              defaultBadge,
              "</div>",
              `<div class="hub-card-path"><code>${escapeHtml(card.url)}</code></div>`,
              `<div class="hub-card-location" title="${escapeHtml(project.location)}">${escapeHtml(project.location)}</div>`,
              statsHtml,
              '<div class="hub-card-foot"><span class="atlas-link-open">このプロジェクトを開く →</span></div>',
              "</a>",
            ]
              .filter((part) => part !== "")
              .join("\n");
          })
          .join("\n");

  const hubOrigin = input.serverOrigin ?? "http://127.0.0.1:4173";
  const authRequired = input.authRequired === true;
  const defaultCard = input.cards.find((card) => card.isDefault) ?? input.cards[0];
  const initialProjectId = defaultCard?.project.id ?? "my-app";
  const initialProjectName = defaultCard?.project.name ?? "My App";
  const remoteAddCmd = formatRemoteAddCommand(hubOrigin, initialProjectId, initialProjectName, authRequired);
  const mcpConfigJson = formatMcpConfigSnippet(authRequired);
  const hubPayload = {
    origin: hubOrigin,
    authRequired,
    projects: input.cards.map((card) => ({
      id: card.project.id,
      name: card.project.name,
      url: card.url,
    })),
  };
  const projectSelectHtml =
    input.cards.length > 0
      ? [
          '<label class="hub-mcp-select-wrap">',
          "<span>接続対象プロジェクト</span>",
          '<select class="atlas-select hub-mcp-select" data-hub-mcp-project>',
          ...input.cards.map(
            (card) =>
              `<option value="${escapeHtml(card.project.id)}"${card.project.id === initialProjectId ? " selected" : ""}>${escapeHtml(card.project.name)} (${escapeHtml(card.project.id)})</option>`,
          ),
          "</select>",
          "</label>",
        ].join("")
      : "";

  return [
    "<!doctype html>",
    '<html lang="ja">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="dark light">',
    `<title>プロジェクト一覧 — ${escapeHtml(input.title)}</title>`,
    `<script>${THEME_BOOTSTRAP}</script>`,
    `<style>${ATLAS_CSS}\n${HUB_CSS}</style>`,
    "</head>",
    "<body>",
    '<div class="hub-app" data-atlas-hub>',
    '<header class="atlas-topbar">',
    '<div class="atlas-brand">',
    '<span class="atlas-logo" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><path d="M10 6.5h4M17.5 10v4M6.5 10v7.5h7.5"/></svg></span>',
    `<strong class="atlas-brand-title">${escapeHtml(input.title)}</strong>`,
    `<span class="atlas-pill">${input.cards.length} プロジェクト</span>`,
    "</div>",
    '<div class="atlas-topbar-actions">',
    '<button type="button" class="atlas-btn" data-viewer-theme aria-label="テーマ切替">Light</button>',
    "</div>",
    "</header>",
    `<div data-viewer-alert>${alertHtml}</div>`,
    '<main class="hub-main">',
    '<section class="hub-intro">',
    "<h1>プロジェクト一覧</h1>",
    '<p>各プロジェクトは独立した URL（<code>/projects/&lt;projectId&gt;</code>）と ER キャンバス・バックリンク・診断を持ちます。</p>',
    "</section>",
    `<section class="hub-grid" aria-label="登録済みプロジェクト">${cardsHtml}</section>`,
    '<section class="hub-mcp-guide" data-hub-mcp-guide aria-label="MCPサーバー接続ガイド">',
    '<div class="hub-mcp-head">',
    "<div>",
    "<h2>MCP サーバーのつなぎ方</h2>",
    `<p>コーディングエージェント（T3 Code / Claude / Codex / Cursor）からこのサーバーの仕様・ER を参照・更新する手順です。${
      authRequired ? "トークン認証が有効なため <code>CONTEXT_ATLAS_TOKEN</code> を設定してください。" : ""
    }</p>`,
    "</div>",
    projectSelectHtml,
    "</div>",
    '<div class="hub-mcp-steps">',
    '<div class="hub-mcp-step">',
    '<div class="hub-mcp-step-head"><strong>1. 別端末・別環境からこのサーバーを接続先として登録</strong><button type="button" class="atlas-btn atlas-btn-sm" data-hub-copy="remote-cmd">コピー</button></div>',
    `<pre><code data-hub-snippet="remote-cmd">${escapeHtml(remoteAddCmd)}</code></pre>`,
    '<p class="hub-mcp-note">同一マシン上のローカルプロジェクトをそのまま使う場合はこの手順は不要です（<code>~/.config/context-manager/config.json</code> を自動読み込みします）。</p>',
    "</div>",
    '<div class="hub-mcp-step">',
    '<div class="hub-mcp-step-head"><strong>2. エージェントへ MCP サーバー（stdio）を登録</strong><button type="button" class="atlas-btn atlas-btn-sm" data-hub-copy="mcp-config">コピー</button></div>',
    `<pre><code data-hub-snippet="mcp-config">${escapeHtml(mcpConfigJson)}</code></pre>`,
    '<p class="hub-mcp-note">T3 Code では <code>$install-context-atlas</code> または <code>t3_mcp_server_update</code> を使って登録してください。</p>',
    "</div>",
    "</div>",
    '<div class="hub-mcp-tools">',
    '<span class="hub-mcp-tools-label">主な MCP ツール:</span>',
    "<code>context_list_projects</code>",
    "<code>context_list_documents</code>",
    "<code>context_get_document</code>",
    "<code>context_get_atlas</code>",
    "<code>context_upsert_document</code>",
    "</div>",
    "</section>",
    '<details class="hub-cli-tip" aria-label="プロジェクト追加方法">',
    "<summary>別のローカル／Git プロジェクトを追加する（CLI）</summary>",
    '<div class="hub-cli-tip-body">',
    '<p>別案件のドキュメントを同じ <code>docs/context</code> に混ぜず、CLI でプロジェクト単位に登録すると専用 URL が発行されます。</p>',
    '<pre><code>context-manager projects add-local --id my-app --name "My App" --dir /path/to/my-app/docs/context</code></pre>',
    "</div>",
    "</details>",
    "</main>",
    `<script type="application/json" data-hub-state>${serializeJsonForScript(hubPayload)}</script>`,
    "</div>",
    `<script>${HUB_THEME_SCRIPT}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function shellQuoteArg(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

function formatRemoteAddCommand(origin: string, projectId: string, projectName: string, authRequired: boolean): string {
  const lines = [
    "context-manager projects add-remote \\",
    `  --id ${projectId} --name ${shellQuoteArg(projectName)} \\`,
    `  --url ${origin} \\`,
    `  --remote-project ${projectId}${authRequired ? " \\" : ""}`,
  ];
  if (authRequired) {
    lines.push("  --token-env CONTEXT_ATLAS_TOKEN");
  }
  return lines.join("\n");
}

function formatMcpConfigSnippet(authRequired: boolean): string {
  const entry: Record<string, unknown> = {
    command: "node",
    args: ["<path-to-context-manager>/dist/adapters/cli/main.js", "mcp"],
  };
  if (authRequired) {
    entry.env = { CONTEXT_ATLAS_TOKEN: "<アクセストークン>" };
  }
  return JSON.stringify({ mcpServers: { "context-manager": entry } }, null, 2);
}

function deriveDocPathPrefix(docsDir: string, activeProject: ProjectSummary | undefined): string {
  const normalized = docsDir.replaceAll("\\", "/").replace(/\/+$/, "");
  if (normalized.endsWith("/docs/context") || normalized === "docs/context") {
    return "docs/context";
  }
  if (activeProject !== undefined) {
    if (activeProject.kind === "git") {
      const match = /\(([^)]+)\)$/.exec(activeProject.location);
      if (match !== null && match[1] !== undefined && match[1].trim() !== "") {
        return match[1].trim().replaceAll("\\", "/").replace(/\/+$/, "");
      }
      return "docs/context";
    }
    if (activeProject.kind === "remote") {
      return activeProject.remoteProjectId ?? activeProject.id;
    }
    const base = normalized.split("/").filter(Boolean).pop();
    if (base !== undefined && base !== "") {
      return base;
    }
    return activeProject.id;
  }
  return "docs/context";
}

function docHref(projectId: string | null, docId: string): string {
  return projectId !== null ? projectDocPath(projectId, docId) : `?doc=${encodeURIComponent(docId)}`;
}

function rewriteWikiLinkHrefs(html: string, projectId: string | null): string {
  if (projectId === null) {
    return html;
  }
  return html.replace(
    /<a href="\?doc=([^"]+)" class="cm-wikilink" data-cm-doc-link="([^"]+)">/g,
    (_full, _hrefId: string, dataId: string) =>
      `<a href="${escapeHtml(projectDocPath(projectId, dataId))}" class="cm-wikilink" data-cm-doc-link="${dataId}">`,
  );
}

function emptySnapshot(title: string, warnings: readonly DocumentWarning[]): ContextAtlasSnapshot {
  return {
    title,
    documents: [],
    atlas: {
      entities: [],
      edges: [],
      backlinksByDoc: {},
      connectedDocIds: [],
      diagnostics: [],
      canvas: { width: 680, height: 400 },
    },
    warnings,
    selectedId: null,
    selectedEntity: null,
  };
}

function resolveActiveDocument(snapshot: ContextAtlasSnapshot): AtlasDocumentItem | undefined {
  if (snapshot.selectedId !== null) {
    const found = snapshot.documents.find((item) => item.document.id === snapshot.selectedId);
    if (found !== undefined) {
      return found;
    }
  }
  return snapshot.documents[0];
}

function resolveActiveEntity(
  snapshot: ContextAtlasSnapshot,
  activeDoc: AtlasDocumentItem | undefined,
): PositionedEntity | undefined {
  if (snapshot.selectedEntity !== null) {
    const found = snapshot.atlas.entities.find((entity) => entity.name === snapshot.selectedEntity);
    if (found !== undefined) {
      return found;
    }
  }
  if (activeDoc !== undefined) {
    return snapshot.atlas.entities.find((entity) => entity.docId === activeDoc.document.id);
  }
  return snapshot.atlas.entities[0];
}

function renderTopBar(
  title: string,
  docsDir: string,
  docCount: number,
  projects: readonly ProjectSummary[],
  activeProject: ProjectSummary | undefined,
): string {
  const showProjectSwitcher = projects.length > 0 && activeProject !== undefined;
  const projectLinksHtml = projects
    .map((proj) => {
      const active = proj.id === activeProject?.id;
      const kindTag = proj.kind === "git" ? "Git" : proj.kind === "remote" ? "Remote" : "Local";
      return [
        `<a class="atlas-project-link${active ? " is-active" : ""}" href="${escapeHtml(projectBasePath(proj.id))}" data-atlas-project-link="${escapeHtml(proj.id)}"${active ? ' aria-current="page"' : ""}>`,
        `<span class="atlas-project-link-main"><strong>${escapeHtml(proj.name)}</strong><span class="atlas-project-link-id">${escapeHtml(projectBasePath(proj.id))}</span></span>`,
        `<span class="atlas-pill">${kindTag}</span>`,
        "</a>",
      ].join("");
    })
    .join("\n");

  const activeKindPrefix =
    activeProject?.kind === "git" ? "[Git] " : activeProject?.kind === "remote" ? "[Remote] " : "";
  const projectMenu = showProjectSwitcher
    ? [
        '<span class="atlas-crumb-sep" aria-hidden="true">/</span>',
        '<details class="atlas-project-menu" data-atlas-project-menu>',
        `<summary class="atlas-project-trigger" aria-label="プロジェクト切替"><span class="atlas-project-trigger-label">${escapeHtml(`${activeKindPrefix}${activeProject.name}`)}</span><span class="atlas-project-caret" aria-hidden="true">▾</span></summary>`,
        '<nav class="atlas-project-popover" aria-label="プロジェクト一覧">',
        '<div class="atlas-project-popover-head"><span>プロジェクト</span><a class="atlas-project-all-link" href="' +
          PROJECTS_INDEX_PATH +
          '" data-atlas-projects-hub-link>一覧 →</a></div>',
        `<div class="atlas-project-list">${projectLinksHtml}</div>`,
        "</nav>",
        "</details>",
      ].join("\n")
    : "";

  const syncButton =
    activeProject?.syncable === true
      ? '<button type="button" class="atlas-btn atlas-sync-btn" data-atlas-sync-project title="リモートから最新を取得">同期</button>'
      : "";

  const brandLinkHref = projects.length > 1 ? "/" : PROJECTS_INDEX_PATH;

  return [
    '<header class="atlas-topbar">',
    '<div class="atlas-brand">',
    `<button type="button" class="atlas-btn atlas-drawer-toggle" data-atlas-toggle-drawer aria-expanded="false" aria-label="索引を開く">索引 (${docCount})</button>`,
    `<a class="atlas-brand-link" href="${brandLinkHref}" data-atlas-brand-link title="プロジェクト一覧を開く">`,
    '<span class="atlas-logo" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><path d="M10 6.5h4M17.5 10v4M6.5 10v7.5h7.5"/></svg></span>',
    `<strong class="atlas-brand-title">${escapeHtml(title)}</strong>`,
    "</a>",
    projectMenu,
    `<span class="atlas-dir" data-atlas-location title="${escapeHtml(docsDir)}">${escapeHtml(docsDir)}</span>`,
    "</div>",
    '<div class="atlas-search-wrap">',
    '<input class="atlas-search" type="search" placeholder="このプロジェクト内の仕様・タグ・ERを検索" aria-label="このプロジェクト内の仕様・タグ・ERを検索" autocomplete="off" data-cm-search>',
    "</div>",
    '<div class="atlas-topbar-actions">',
    syncButton,
    '<button type="button" class="atlas-btn atlas-btn-primary" data-atlas-open-modal>+ 仕様を追加</button>',
    '<button type="button" class="atlas-btn atlas-refresh-btn" data-atlas-refresh aria-label="再読み込み">更新</button>',
    '<button type="button" class="atlas-btn" data-viewer-theme aria-label="テーマ切替">Light</button>',
    '<span class="atlas-live" data-viewer-live data-state="off">接続中…</span>',
    "</div>",
    "</header>",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function renderLeftPane(
  snapshot: ContextAtlasSnapshot,
  activeDoc: AtlasDocumentItem | undefined,
  activeProjectId: string | null,
): string {
  const connectedSet = new Set<string>(snapshot.atlas.connectedDocIds);
  const categoryOptions = DOCUMENT_CATEGORIES.map(
    (category) => `<option value="${category}">${escapeHtml(CATEGORY_LABELS[category])}</option>`,
  ).join("");

  const groupsHtml = INDEX_GROUPS.map((group) => {
    const items = snapshot.documents.filter((item) => group.categories.includes(item.document.category));
    const listItems = items
      .map((item) => {
        const id = escapeHtml(item.document.id);
        const href = escapeHtml(docHref(activeProjectId, item.document.id));
        const selected = activeDoc?.document.id === item.document.id;
        const isEr = connectedSet.has(item.document.id);
        const backlinks = item.backlinks.length;
        const badges = [
          isEr ? '<span class="atlas-pill atlas-pill-er">ER</span>' : "",
          backlinks > 0 ? `<span class="atlas-pill atlas-pill-ref" title="バックリンク ${backlinks}件">↩ ${backlinks}</span>` : "",
        ]
          .filter((part) => part !== "")
          .join("");
        return [
          `<li data-cm-item="${id}">`,
          `<a href="${href}" class="atlas-index-item" aria-current="${selected ? "page" : "false"}" data-cm-select="${id}">`,
          `<span class="atlas-index-item-title">${escapeHtml(item.document.title)}</span>`,
          `<span class="atlas-index-item-badges">${badges}</span>`,
          "</a>",
          "</li>",
        ].join("");
      })
      .join("\n");
    return [
      `<section class="atlas-group" data-atlas-group="${group.id}"${items.length === 0 ? " hidden" : ""}>`,
      `<header class="atlas-group-head"><span>${escapeHtml(group.label)}</span><span class="atlas-group-count" data-atlas-group-count="${group.id}">${items.length}</span></header>`,
      `<ul role="list">${listItems}</ul>`,
      "</section>",
    ].join("\n");
  }).join("\n");

  const orphanCount = snapshot.atlas.diagnostics.filter((d) => d.kind === "orphan_document").length;
  const issueCount = snapshot.atlas.diagnostics.length;
  const diagLabel =
    orphanCount > 0
      ? `孤立文書 ${orphanCount}件`
      : issueCount > 0
        ? `問題 ${issueCount}件`
        : "問題なし";
  const diagState = issueCount > 0 ? "warn" : "ok";

  return [
    '<aside class="atlas-pane atlas-sidebar" aria-label="コンテキスト索引">',
    '<div class="atlas-sidebar-controls">',
    '<div class="atlas-segmented" role="group" aria-label="表示範囲">',
    '<button type="button" class="atlas-seg-btn is-active" data-atlas-scope="all" aria-pressed="true">すべて</button>',
    '<button type="button" class="atlas-seg-btn" data-atlas-scope="er" aria-pressed="false">ERと接続</button>',
    "</div>",
    `<select class="atlas-select" aria-label="カテゴリで絞り込み" data-cm-filter="category"><option value="">すべてのカテゴリ</option>${categoryOptions}</select>`,
    "</div>",
    `<div class="atlas-index-scroll" data-atlas-index>${groupsHtml}<p class="atlas-empty-inline"${snapshot.documents.length > 0 ? " hidden" : ""} data-atlas-index-empty>一致する文書がありません。</p></div>`,
    '<footer class="atlas-sidebar-footer">',
    '<span class="atlas-status-dot" data-atlas-index-status data-state="ok">索引は最新</span>',
    `<button type="button" class="atlas-diag-chip" data-atlas-diag-summary data-state="${diagState}">${escapeHtml(diagLabel)}</button>`,
    '<span class="atlas-updated-at" data-atlas-updated-at>今更新</span>',
    "</footer>",
    "</aside>",
  ].join("\n");
}

function renderCenterPane(
  snapshot: ContextAtlasSnapshot,
  activeDoc: AtlasDocumentItem | undefined,
  mode: AtlasViewMode,
  activeEntity: PositionedEntity | undefined,
  docPathPrefix: string,
): string {
  const { atlas } = snapshot;
  const byName = new Map(atlas.entities.map((entity) => [entity.name, entity]));
  const pairOffsets = computeCanvasEdgePairOffsets(atlas.edges);
  const edgesSvg = atlas.edges
    .map((edge, idx) => renderCanvasEdgeSvg(edge, byName, pairOffsets[idx] ?? 0))
    .filter((part) => part !== "")
    .join("\n");
  const nodesHtml = atlas.entities
    .map((entity) => renderCanvasNodeHtml(entity, mode, activeEntity?.name === entity.name))
    .join("\n");

  const modeBtn = (value: AtlasViewMode, label: string): string =>
    `<button type="button" class="atlas-seg-btn${mode === value ? " is-active" : ""}" data-atlas-mode="${value}" aria-pressed="${mode === value}">${label}</button>`;

  const canvasBody =
    atlas.entities.length === 0
      ? [
          '<div class="atlas-canvas-empty" data-atlas-canvas-empty>',
          '<p class="atlas-canvas-empty-title">ERエンティティがまだ定義されていません</p>',
          '<p class="atlas-canvas-empty-desc">任意の仕様ドキュメント内に <code>```er</code> JSONブロックを追加すると、リレーション図とホバー詳細が自動生成されます。ユースケースやシーケンス図は <code>```mermaid</code> ブロックで記述できます。</p>',
          '<button type="button" class="atlas-btn atlas-btn-primary" data-atlas-open-modal>+ 仕様を追加</button>',
          "</div>",
        ].join("\n")
      : [
          `<div class="atlas-stage" data-atlas-stage style="width:${atlas.canvas.width}px;height:${atlas.canvas.height}px">`,
          `<svg class="atlas-er-edges" data-atlas-edges viewBox="0 0 ${atlas.canvas.width} ${atlas.canvas.height}" width="${atlas.canvas.width}" height="${atlas.canvas.height}" aria-hidden="true">${edgesSvg}</svg>`,
          `<div class="atlas-er-nodes" data-atlas-nodes>${nodesHtml}</div>`,
          "</div>",
        ].join("\n");

  const activeMermaidCount = activeDoc !== undefined ? countMermaidBlocksInHtml(activeDoc.html) : 0;
  const initialCanvasKind: "er" | "mermaid" = atlas.entities.length === 0 && activeMermaidCount > 0 ? "mermaid" : "er";
  const initialDock = renderHoverDockHtml(snapshot, activeEntity, mode, false, activeEntity !== undefined, docPathPrefix);

  return [
    '<main class="atlas-pane atlas-canvas-pane" aria-label="dynamic-er / Mermaid キャンバス">',
    '<div class="atlas-pane-head">',
    '<div class="atlas-canvas-title">',
    '<div class="atlas-segmented" role="group" aria-label="キャンバス種別">',
    `<button type="button" class="atlas-seg-btn${initialCanvasKind === "er" ? " is-active" : ""}" data-atlas-canvas-kind="er" aria-pressed="${initialCanvasKind === "er"}">ER図</button>`,
    `<button type="button" class="atlas-seg-btn${initialCanvasKind === "mermaid" ? " is-active" : ""}" data-atlas-canvas-kind="mermaid" aria-pressed="${initialCanvasKind === "mermaid"}">図表 <span class="atlas-tab-count" data-atlas-mermaid-count>${activeMermaidCount}</span></button>`,
    "</div>",
    '<span class="atlas-mono-badge" data-atlas-er-only' + (initialCanvasKind === "mermaid" ? " hidden" : "") + ">dynamic-er</span>",
    '<span class="atlas-hint" data-atlas-er-only' + (initialCanvasKind === "mermaid" ? " hidden" : "") + ">hover で関連線を強調・クリックで詳細を表示</span>",
    "</div>",
    `<div class="atlas-canvas-controls" data-atlas-er-controls${initialCanvasKind === "mermaid" ? " hidden" : ""}>`,
    `<div class="atlas-segmented" role="group" aria-label="ER表示モード">${modeBtn("context", "コンテキスト")}${modeBtn("logical", "論理")}${modeBtn("physical", "物理")}</div>`,
    '<button type="button" class="atlas-btn atlas-btn-sm" data-atlas-toggle-fit aria-pressed="false">全体</button>',
    '<button type="button" class="atlas-btn atlas-btn-sm" data-atlas-reset-layout>初期化</button>',
    "</div>",
    "</div>",
    `<div class="atlas-canvas-viewport" data-atlas-canvas${initialCanvasKind === "mermaid" ? " hidden" : ""}>${canvasBody}</div>`,
    `<div class="atlas-mermaid-canvas" data-atlas-mermaid-canvas${initialCanvasKind === "er" ? " hidden" : ""}><p class="atlas-empty-inline">選択中のドキュメントに Mermaid 図表がありません。</p></div>`,
    `<section class="atlas-hover-dock" aria-live="polite" data-atlas-hover-dock${activeEntity !== undefined ? ` data-atlas-dock-entity="${escapeHtml(activeEntity.name)}"` : ""}${initialCanvasKind === "mermaid" ? " hidden" : ""}>${initialDock}</section>`,
    "</main>",
  ].join("\n");
}

function countMermaidBlocksInHtml(html: string): number {
  const matches = html.match(/<figure class="cm-mermaid" data-cm-mermaid\b/g);
  return matches === null ? 0 : matches.length;
}

function computeCanvasEdgePairOffsets(edges: readonly AtlasEdge[]): number[] {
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
      offsets[edgeIdx] = Math.round((pos - center) * 36);
    });
  }
  return offsets;
}

function renderCanvasEdgeSvg(edge: AtlasEdge, byName: ReadonlyMap<string, PositionedEntity>, offset: number): string {
  const from = byName.get(edge.from);
  const to = byName.get(edge.to);
  if (from === undefined || to === undefined) {
    return "";
  }
  const rightFlow = from.x + from.width / 2 <= to.x + to.width / 2;
  const x1 = rightFlow ? from.x + from.width : from.x;
  const y1 = from.y + Math.round(from.height / 2) + Math.round(offset * 0.35);
  const x2 = rightFlow ? to.x : to.x + to.width;
  const y2 = to.y + Math.round(to.height / 2) + Math.round(offset * 0.35);
  const dx = Math.max(44, Math.abs(x2 - x1) * 0.45);
  const c1x = rightFlow ? x1 + dx : x1 - dx;
  const c2x = rightFlow ? x2 - dx : x2 + dx;
  const c1y = y1 + offset;
  const c2y = y2 + offset;
  const midX = Math.round((x1 + x2) / 2);
  const midY = Math.round((y1 + y2) / 2 + offset * 0.75) - 8;
  const label = edge.cardinality !== undefined ? `${edge.label} (${edge.cardinality})` : edge.label;

  return [
    `<g class="atlas-edge${edge.broken ? " is-broken" : ""}" data-atlas-edge="${escapeHtml(edge.id)}" data-from="${escapeHtml(edge.from)}" data-to="${escapeHtml(edge.to)}">`,
    `<path d="M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}" fill="none" />`,
    `<circle cx="${x2}" cy="${y2}" r="4" />`,
    `<text x="${midX}" y="${midY}" text-anchor="middle">${escapeHtml(label)}</text>`,
    "</g>",
  ].join("");
}

function renderCanvasNodeHtml(entity: PositionedEntity, mode: AtlasViewMode, selected: boolean): string {
  const titleText = mode === "logical" && entity.logicalName !== undefined ? entity.logicalName : entity.name;
  const subtitleText =
    mode === "logical" && entity.logicalName !== undefined
      ? entity.name
      : entity.logicalName ?? entity.summary ?? "";
  const previewFields = entity.fields.slice(0, 4);
  const rowsHtml = previewFields
    .map((field) => {
      const keyBadge =
        field.key === "pk"
          ? '<span class="atlas-key atlas-key-pk">PK</span>'
          : field.key === "fk"
            ? '<span class="atlas-key atlas-key-fk">FK</span>'
            : '<span class="atlas-key atlas-key-none">·</span>';
      const fieldLabel = mode === "logical" && field.logicalName !== undefined ? field.logicalName : field.name;
      const rightCol = mode === "context" ? field.description ?? field.logicalName ?? field.type : field.type;
      return `<li class="atlas-node-field">${keyBadge}<span class="atlas-node-fname">${escapeHtml(fieldLabel)}</span><span class="atlas-node-ftype">${escapeHtml(rightCol)}</span></li>`;
    })
    .join("");
  const moreHtml =
    entity.fields.length > 4
      ? `<div class="atlas-node-more">+${entity.fields.length - 4} fields</div>`
      : "";

  return [
    `<div class="atlas-er-node${selected ? " is-selected" : ""}" tabindex="0" role="button" data-atlas-entity="${escapeHtml(entity.name)}" data-atlas-doc="${escapeHtml(entity.docId)}" style="left:${entity.x}px;top:${entity.y}px;width:${entity.width}px">`,
    '<div class="atlas-node-head">',
    `<span class="atlas-node-title">${escapeHtml(titleText)}</span>`,
    `<span class="atlas-kind atlas-kind-${escapeHtml(entity.kind)}">${escapeHtml(entity.kind)}</span>`,
    "</div>",
    subtitleText !== "" ? `<div class="atlas-node-sub">${escapeHtml(subtitleText)}</div>` : "",
    `<ul class="atlas-node-fields" role="list">${rowsHtml}</ul>`,
    moreHtml,
    "</div>",
  ]
    .filter((part) => part !== "")
    .join("");
}

function renderHoverDockHtml(
  snapshot: ContextAtlasSnapshot,
  entity: PositionedEntity | undefined,
  mode: AtlasViewMode,
  isHovering: boolean,
  isPinned: boolean,
  docPathPrefix: string,
): string {
  if (entity === undefined) {
    return '<div class="atlas-dock-empty">ERテーブルにホバーすると詳細（カラム定義・リレーション・参照文書）が表示されます。</div>';
  }
  const owner = snapshot.documents.find((item) => item.document.id === entity.docId);
  const outgoing = snapshot.atlas.edges.filter((edge) => edge.from === entity.name);
  const incoming = snapshot.atlas.edges.filter((edge) => !edge.broken && edge.to === entity.name);
  const stateLabel = isHovering ? "ホバー中" : isPinned ? "固定中" : "選択中";
  const stateClass = isHovering ? "is-hover" : "is-pinned";

  let tableHead: string;
  let tableRows: string;
  if (mode === "logical") {
    tableHead = "<tr><th>Key</th><th>論理名</th><th>型</th><th>説明</th></tr>";
    tableRows = entity.fields
      .map(
        (field) =>
          `<tr><td>${renderKeyPill(field.key)}</td><td><strong>${escapeHtml(field.logicalName ?? field.name)}</strong></td><td><code>${escapeHtml(field.type)}</code></td><td>${escapeHtml(field.description ?? field.references ?? "—")}</td></tr>`,
      )
      .join("");
  } else if (mode === "physical") {
    tableHead = "<tr><th>Key</th><th>カラム名</th><th>物理型</th><th>NULL</th><th>参照先</th></tr>";
    tableRows = entity.fields
      .map(
        (field) =>
          `<tr><td>${renderKeyPill(field.key)}</td><td><code>${escapeHtml(field.name)}</code></td><td><code>${escapeHtml(field.type)}</code></td><td>${field.nullable === false ? "NOT NULL" : field.nullable === true ? "NULL" : "—"}</td><td>${field.references !== undefined ? `<code>${escapeHtml(field.references)}</code>` : "—"}</td></tr>`,
      )
      .join("");
  } else {
    tableHead = "<tr><th>Key</th><th>フィールド</th><th>役割・概要</th></tr>";
    tableRows = entity.fields
      .map(
        (field) =>
          `<tr><td>${renderKeyPill(field.key)}</td><td><code>${escapeHtml(field.name)}</code></td><td>${escapeHtml(field.description ?? field.logicalName ?? field.type)}</td></tr>`,
      )
      .join("");
  }

  const relItems = [
    ...outgoing.map(
      (edge) =>
        `<li class="atlas-dock-rel${edge.broken ? " is-broken" : ""}">→ <code>${escapeHtml(edge.to)}</code> <span>${escapeHtml(edge.label)}${edge.cardinality !== undefined ? ` (${escapeHtml(edge.cardinality)})` : ""}${edge.broken ? " [未定義]" : ""}</span></li>`,
    ),
    ...incoming.map(
      (edge) =>
        `<li class="atlas-dock-rel">← <code>${escapeHtml(edge.from)}</code> <span>${escapeHtml(edge.label)}${edge.cardinality !== undefined ? ` (${escapeHtml(edge.cardinality)})` : ""}</span></li>`,
    ),
  ];

  const ownerMeta =
    owner !== undefined
      ? `<div class="atlas-dock-docmeta"><strong>${escapeHtml(owner.document.title)}</strong>${owner.document.summary !== "" ? ` — ${escapeHtml(owner.document.summary)}` : ""} <span class="atlas-pill atlas-pill-ref">バックリンク ${owner.backlinks.length}件</span></div>`
      : "";

  return [
    '<div class="atlas-dock-header">',
    '<div class="atlas-dock-title-group">',
    `<strong class="atlas-dock-name">${escapeHtml(entity.name)}</strong>`,
    entity.logicalName !== undefined ? `<span class="atlas-dock-logical">${escapeHtml(entity.logicalName)}</span>` : "",
    `<span class="atlas-kind atlas-kind-${escapeHtml(entity.kind)}">${escapeHtml(entity.kind)}</span>`,
    `<span class="atlas-dock-state ${stateClass}">${stateLabel}</span>`,
    "</div>",
    `<span class="atlas-dock-path">${escapeHtml(docPathPrefix)}/${escapeHtml(entity.docId)}.md</span>`,
    "</div>",
    entity.summary !== undefined ? `<p class="atlas-dock-summary">${escapeHtml(entity.summary)}</p>` : "",
    '<div class="atlas-dock-body">',
    entity.fields.length > 0
      ? `<div class="atlas-dock-table-wrap"><table class="atlas-dock-table"><thead>${tableHead}</thead><tbody>${tableRows}</tbody></table></div>`
      : '<p class="atlas-empty-inline">フィールド定義はありません。</p>',
    '<div class="atlas-dock-side">',
    relItems.length > 0
      ? `<div class="atlas-dock-section-title">リレーション (${relItems.length})</div><ul class="atlas-dock-rels" role="list">${relItems.join("")}</ul>`
      : '<div class="atlas-dock-section-title">リレーション (0)</div><p class="atlas-empty-inline">接続されたリレーションはありません。</p>',
    ownerMeta,
    "</div>",
    "</div>",
  ]
    .filter((part) => part !== "")
    .join("\n");
}

function renderKeyPill(key: string): string {
  if (key === "pk") return '<span class="atlas-key atlas-key-pk">PK</span>';
  if (key === "fk") return '<span class="atlas-key atlas-key-fk">FK</span>';
  return '<span class="atlas-key atlas-key-none">—</span>';
}

function renderRightPane(
  snapshot: ContextAtlasSnapshot,
  activeDoc: AtlasDocumentItem | undefined,
  activeEntity: PositionedEntity | undefined,
  mode: AtlasViewMode,
  tab: AtlasDetailTab,
  activeProjectId: string | null,
  docPathPrefix: string,
): string {
  const docTitle = activeDoc?.document.title ?? "ドキュメント未選択";
  const docPath = activeDoc !== undefined ? `${docPathPrefix}/${activeDoc.document.id}.md` : `${docPathPrefix}/`;
  const backlinkCount = activeDoc?.backlinks.length ?? 0;
  const diagCount = snapshot.atlas.diagnostics.length;

  const erDetailHtml = renderHoverDockHtml(snapshot, activeEntity, mode, false, activeEntity !== undefined, docPathPrefix);
  const articlesHtml = snapshot.documents
    .map((item) => renderDocumentArticle(item, item.document.id === activeDoc?.document.id, activeProjectId))
    .join("\n");

  const backlinksHtml = renderBacklinksList(activeDoc?.backlinks ?? [], activeDoc?.document.id, docPathPrefix);
  const diagnosticsHtml = renderDiagnosticsList(snapshot.atlas.diagnostics);

  const primaryEntityForDoc =
    activeDoc !== undefined
      ? snapshot.atlas.entities.find((e) => e.docId === activeDoc.document.id)
      : activeEntity;
  const footerMap =
    activeDoc === undefined
      ? "ドキュメントなし"
      : primaryEntityForDoc !== undefined
        ? `${primaryEntityForDoc.name} → ${docPathPrefix}/${activeDoc.document.id}.md`
        : `${docPathPrefix}/${activeDoc.document.id}.md`;

  const tabBtn = (value: AtlasDetailTab, label: string, count?: number): string =>
    `<button type="button" role="tab" class="atlas-tab${tab === value ? " is-active" : ""}" aria-selected="${tab === value}" data-atlas-tab="${value}">${label}${count !== undefined ? `<span class="atlas-tab-count" data-atlas-tab-count="${value}">${count}</span>` : ""}</button>`;

  return [
    '<aside class="atlas-pane atlas-detail" aria-label="コンテキスト詳細">',
    '<header class="atlas-detail-head">',
    '<div class="atlas-detail-title-row">',
    `<h1 class="atlas-detail-title" data-atlas-detail-title>${escapeHtml(docTitle)}</h1>`,
    '<span class="atlas-pin-badge" data-atlas-pin-badge hidden>選択中</span>',
    '<div class="atlas-detail-actions">',
    '<button type="button" class="atlas-icon-btn" data-atlas-toggle-raw aria-pressed="false" title="Markdown原文を表示">Raw</button>',
    `<button type="button" class="atlas-icon-btn" data-atlas-edit-doc${activeDoc === undefined ? " disabled" : ""} title="ドキュメントを編集">編集</button>`,
    '<button type="button" class="atlas-icon-btn" data-atlas-unpin hidden title="ERテーブル選択を解除">解除</button>',
    "</div>",
    "</div>",
    `<div class="atlas-detail-path" data-atlas-detail-path>${escapeHtml(docPath)}</div>`,
    "</header>",
    '<div class="atlas-tabs" role="tablist" aria-label="詳細タブ">',
    tabBtn("er", "ER詳細"),
    tabBtn("spec", "仕様"),
    tabBtn("backlinks", "バックリンク", backlinkCount),
    tabBtn("diagnostics", "検査", diagCount),
    "</div>",
    '<div class="atlas-detail-body">',
    `<div class="atlas-tab-panel" data-atlas-panel="er"${tab !== "er" ? " hidden" : ""} data-atlas-er-detail>${erDetailHtml}</div>`,
    `<div class="atlas-tab-panel" data-atlas-panel="spec"${tab !== "spec" ? " hidden" : ""}>`,
    `<div class="atlas-docs-container" data-atlas-docs>${articlesHtml}${snapshot.documents.length === 0 ? '<p class="atlas-empty-inline">表示するドキュメントがありません。</p>' : ""}</div>`,
    `<pre class="atlas-raw" hidden data-atlas-raw-view><code>${escapeHtml(activeDoc?.rawMarkdown ?? "")}</code></pre>`,
    "</div>",
    `<div class="atlas-tab-panel" data-atlas-panel="backlinks"${tab !== "backlinks" ? " hidden" : ""} data-atlas-backlinks-list>${backlinksHtml}</div>`,
    `<div class="atlas-tab-panel" data-atlas-panel="diagnostics"${tab !== "diagnostics" ? " hidden" : ""} data-atlas-diagnostics-list>${diagnosticsHtml}</div>`,
    "</div>",
    '<footer class="atlas-detail-footer">',
    `<span class="atlas-footer-map" data-atlas-footer-map>${escapeHtml(footerMap)}</span>`,
    `<button type="button" class="atlas-btn atlas-btn-sm atlas-btn-accent" data-atlas-focus-entity${primaryEntityForDoc === undefined ? " disabled" : ""}>ER要素と開く</button>`,
    "</footer>",
    "</aside>",
  ].join("\n");
}

function renderDocumentArticle(item: AtlasDocumentItem, selected: boolean, activeProjectId: string | null): string {
  const { document, html, toc } = item;
  const anchorPrefix = `${document.id}--`;
  const badges = [
    `<span class="atlas-pill">${escapeHtml(CATEGORY_LABELS[document.category])}</span>`,
    `<span class="atlas-pill">${escapeHtml(document.status)}</span>`,
    ...document.tags.map((tag) => `<span class="atlas-pill">#${escapeHtml(tag)}</span>`),
  ].join("");
  const tocHtml = renderToc(toc, anchorPrefix);
  const renderedBodyHtml = rewriteWikiLinkHrefs(html, activeProjectId);
  return [
    `<article class="cm-doc" data-cm-doc="${escapeHtml(document.id)}"${selected ? "" : " hidden"}>`,
    '<header class="cm-doc-header">',
    document.summary === "" ? "" : `<p class="cm-doc-summary">${escapeHtml(document.summary)}</p>`,
    `<div class="cm-badges">${badges}</div>`,
    `<p class="cm-doc-meta">${escapeHtml(document.id)} · Updated ${escapeHtml(document.updatedAt.slice(0, 10))}</p>`,
    "</header>",
    tocHtml,
    `<div class="cm-body">\n${renderedBodyHtml}\n</div>`,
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
  const items = toc
    .map(
      (entry) =>
        `<li class="cm-toc-l${entry.depth - minDepth}"><a href="#${escapeHtml(anchorPrefix + entry.anchor)}" data-cm-toc>${escapeHtml(entry.text)}</a></li>`,
    )
    .join("");
  return `<nav class="cm-toc" aria-label="目次"><p class="cm-toc-title">目次</p><ul role="list">${items}</ul></nav>`;
}

function renderBacklinksList(backlinks: readonly BacklinkEntry[], targetDocId?: string, docPathPrefix = "docs/context"): string {
  if (backlinks.length === 0) {
    return '<p class="atlas-empty-inline">この文書を参照しているバックリンクはありません。</p>';
  }
  const items = backlinks
    .map((entry) => {
      const badge =
        entry.reason === "er_relation"
          ? '<span class="atlas-pill atlas-pill-er">ER参照</span>'
          : '<span class="atlas-pill atlas-pill-wiki">Wikiリンク</span>';
      const detailText =
        entry.reason === "wiki_link"
          ? `リンク先: <code>${escapeHtml(docPathPrefix)}/${escapeHtml(entry.sourceDocId)}.md</code>（本文の <code>${escapeHtml(entry.detail)}</code> 箇所へ移動）`
          : `リンク先: <code>${escapeHtml(docPathPrefix)}/${escapeHtml(entry.sourceDocId)}.md</code> · ${escapeHtml(entry.detail)}`;
      const targetAttr = targetDocId !== undefined ? ` data-atlas-backlink-target="${escapeHtml(targetDocId)}"` : "";
      return [
        "<li>",
        `<button type="button" class="atlas-link-card" data-atlas-backlink-doc="${escapeHtml(entry.sourceDocId)}" data-atlas-backlink-reason="${escapeHtml(entry.reason)}"${targetAttr}>`,
        `<div class="atlas-link-card-head"><strong>${escapeHtml(entry.sourceTitle)}</strong>${badge}<span class="atlas-link-open">開く →</span></div>`,
        `<div class="atlas-link-card-sub">${detailText}</div>`,
        "</button>",
        "</li>",
      ].join("");
    })
    .join("\n");
  return `<p class="atlas-panel-hint">この文書を参照している文書です。クリックするとリンク先ドキュメントを開きます。</p><ul class="atlas-card-list" role="list">${items}</ul>`;
}

function renderDiagnosticsList(diagnostics: readonly AtlasDiagnostic[]): string {
  if (diagnostics.length === 0) {
    return '<div class="atlas-diag-ok">孤立文書・リンク切れ・破損ファイルはありません。</div>';
  }
  const kindLabels: Readonly<Record<AtlasDiagnostic["kind"], string>> = {
    orphan_document: "孤立文書",
    broken_wiki_link: "Wikiリンク切れ",
    broken_relation: "ER参照切れ",
    invalid_filename: "不正ファイル名",
    invalid_document: "不正ドキュメント",
  };
  const items = diagnostics
    .map((diag) => {
      const sevClass = diag.severity === "error" ? "atlas-sev-error" : "atlas-sev-warn";
      const sevLabel = diag.severity === "error" ? "エラー" : "警告";
      const targetAttr = diag.docId !== undefined ? ` data-atlas-diag-doc="${escapeHtml(diag.docId)}"` : "";
      const tagOpen = diag.docId !== undefined ? `<button type="button" class="atlas-link-card"${targetAttr}>` : '<div class="atlas-link-card is-static">';
      const tagClose = diag.docId !== undefined ? "</button>" : "</div>";
      return [
        "<li>",
        tagOpen,
        `<div class="atlas-link-card-head"><span class="atlas-sev ${sevClass}">${sevLabel}</span><strong>${escapeHtml(kindLabels[diag.kind])}</strong>${diag.file !== undefined ? `<code>${escapeHtml(diag.file)}</code>` : ""}</div>`,
        `<div class="atlas-link-card-sub">${escapeHtml(diag.message)}</div>`,
        tagClose,
        "</li>",
      ].join("");
    })
    .join("\n");
  return `<ul class="atlas-card-list" role="list">${items}</ul>`;
}

function renderEditorModal(): string {
  const categoryOptions = DOCUMENT_CATEGORIES.map(
    (category) => `<option value="${category}"${category === "spec" ? " selected" : ""}>${escapeHtml(CATEGORY_LABELS[category])} (${category})</option>`,
  ).join("");
  const statusOptions = DOCUMENT_STATUSES.map(
    (status) => `<option value="${status}"${status === "active" ? " selected" : ""}>${escapeHtml(status)}</option>`,
  ).join("");

  return [
    '<div class="atlas-modal-backdrop" hidden data-atlas-modal>',
    '<div class="atlas-modal" role="dialog" aria-modal="true" aria-labelledby="atlas-modal-heading">',
    '<header class="atlas-modal-head">',
    '<h2 id="atlas-modal-heading" data-atlas-modal-title>仕様を追加</h2>',
    '<button type="button" class="atlas-icon-btn" data-atlas-close-modal aria-label="閉じる">×</button>',
    "</header>",
    '<form class="atlas-modal-form" data-atlas-form>',
    '<input type="hidden" name="expectedUpdatedAt" value="">',
    '<div class="atlas-form-grid">',
    '<label class="atlas-field"><span>ID (kebab-case)</span><input name="id" required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" placeholder="order-spec"></label>',
    '<label class="atlas-field"><span>タイトル</span><input name="title" required placeholder="注文仕様"></label>',
    `<label class="atlas-field"><span>カテゴリ</span><select name="category">${categoryOptions}</select></label>`,
    `<label class="atlas-field"><span>ステータス</span><select name="status">${statusOptions}</select></label>`,
    "</div>",
    '<label class="atlas-field"><span>概要</span><input name="summary" placeholder="1行サマリー"></label>',
    '<label class="atlas-field"><span>タグ (カンマ区切り)</span><input name="tags" placeholder="spec, domain, er"></label>',
    '<div class="atlas-field">',
    '<div class="atlas-field-row"><span>本文 (Markdown / <code>```er</code> / <code>```mermaid</code> / <code>[[doc-id]]</code>)</span><div class="atlas-field-actions"><button type="button" class="atlas-btn atlas-btn-sm" data-atlas-insert-er>ERテンプレート挿入</button><button type="button" class="atlas-btn atlas-btn-sm" data-atlas-insert-mermaid>Mermaidテンプレート挿入</button></div></div>',
    '<textarea name="body" rows="10" placeholder="&gt; [!DECIDED]&#10;&gt; 決定事項...&#10;&#10;## 概要&#10;&#10;関連: [[architecture]]"></textarea>',
    "</div>",
    '<div class="atlas-modal-error" hidden role="alert" data-atlas-modal-error></div>',
    '<footer class="atlas-modal-foot">',
    '<button type="button" class="atlas-btn" data-atlas-close-modal>キャンセル</button>',
    '<button type="submit" class="atlas-btn atlas-btn-primary" data-atlas-submit>保存</button>',
    "</footer>",
    "</form>",
    "</div>",
    "</div>",
  ].join("\n");
}

function renderMermaidModal(): string {
  return [
    '<div class="atlas-modal-backdrop" hidden data-atlas-mermaid-modal>',
    '<div class="atlas-modal atlas-mermaid-modal" role="dialog" aria-modal="true" aria-labelledby="atlas-mermaid-modal-title">',
    '<header class="atlas-modal-head">',
    '<h2 id="atlas-mermaid-modal-title" data-atlas-mermaid-modal-title>Mermaid 図表</h2>',
    '<div class="atlas-mermaid-modal-actions">',
    '<button type="button" class="atlas-icon-btn" data-atlas-mermaid-zoom="out" aria-label="縮小">−</button>',
    '<button type="button" class="atlas-icon-btn" data-atlas-mermaid-zoom="reset" aria-label="等倍">100%</button>',
    '<button type="button" class="atlas-icon-btn" data-atlas-mermaid-zoom="in" aria-label="拡大">+</button>',
    '<button type="button" class="atlas-icon-btn" data-atlas-close-mermaid-modal aria-label="閉じる">×</button>',
    "</div>",
    "</header>",
    '<div class="atlas-mermaid-modal-body" data-atlas-mermaid-modal-body></div>',
    "</div>",
    "</div>",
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
  document.documentElement.dataset.theme = stored === "light" ? "light" : "dark";
})();
`.trim();

const ATLAS_CSS = `
:root {
  color-scheme: dark;
  --bg: #0b0e14;
  --pane: #11161f;
  --card: #161c28;
  --card-hover: #1d2636;
  --canvas-bg: #0d1118;
  --canvas-dot: #232d40;
  --fg: #e6edf3;
  --muted: #8b98ab;
  --border: #242f42;
  --border-strong: #35455f;
  --accent: #38bdf8;
  --accent-soft: rgba(56, 189, 248, 0.14);
  --green: #22c55e;
  --green-soft: rgba(34, 197, 94, 0.14);
  --amber: #f59e0b;
  --amber-soft: rgba(245, 158, 11, 0.15);
  --rose: #f43f5e;
  --rose-soft: rgba(244, 63, 94, 0.15);
  --violet: #a78bfa;
  --violet-soft: rgba(167, 139, 250, 0.15);
  --code-bg: #0f141e;
  --radius: 10px;
  --font-sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif;
  --font-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #f1f5f9;
  --pane: #ffffff;
  --card: #f8fafc;
  --card-hover: #eef2f7;
  --canvas-bg: #f4f7fb;
  --canvas-dot: #cbd5e1;
  --fg: #0f172a;
  --muted: #475569;
  --border: #dbe3ee;
  --border-strong: #94a3b8;
  --accent: #0284c7;
  --accent-soft: rgba(2, 132, 199, 0.12);
  --green: #15803d;
  --green-soft: rgba(21, 128, 61, 0.12);
  --amber: #b45309;
  --amber-soft: rgba(180, 83, 9, 0.12);
  --rose: #be123c;
  --rose-soft: rgba(190, 18, 60, 0.12);
  --violet: #6d28d9;
  --violet-soft: rgba(109, 40, 217, 0.12);
  --code-bg: #f1f5f9;
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; height: 100%; background: var(--bg); color: var(--fg); font-family: var(--font-sans); font-size: 13.5px; line-height: 1.5; }
.atlas-app { display: flex; flex-direction: column; height: 100vh; min-height: 560px; overflow: hidden; }
.atlas-topbar { display: flex; align-items: center; gap: 12px; padding: 8px 14px; background: var(--pane); border-bottom: 1px solid var(--border); flex-shrink: 0; }
.atlas-brand { display: flex; align-items: center; gap: 8px; min-width: 0; }
.atlas-brand-link { display: inline-flex; align-items: center; gap: 8px; color: inherit; text-decoration: none; border-radius: 8px; padding: 2px 4px 2px 2px; min-width: 0; }
.atlas-brand-link:hover .atlas-brand-title { color: var(--accent); }
.atlas-crumb-sep { color: var(--muted); font-weight: 600; opacity: 0.7; flex-shrink: 0; }
.atlas-project-menu { position: relative; min-width: 0; }
.atlas-project-trigger { list-style: none; display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 12.5px; font-weight: 600; color: var(--fg); background: var(--card); border: 1px solid var(--border-strong); border-radius: 7px; padding: 4px 9px; max-width: 220px; cursor: pointer; user-select: none; }
.atlas-project-trigger::-webkit-details-marker { display: none; }
.atlas-project-trigger:hover { background: var(--card-hover); border-color: var(--accent); }
.atlas-project-menu[open] .atlas-project-trigger { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
.atlas-project-trigger-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.atlas-project-caret { font-size: 10px; color: var(--muted); flex-shrink: 0; }
.atlas-project-popover { position: absolute; top: calc(100% + 6px); left: 0; min-width: 260px; max-width: min(360px, calc(100vw - 24px)); background: var(--pane); border: 1px solid var(--border-strong); border-radius: 10px; box-shadow: 0 14px 36px rgba(0, 0, 0, 0.36); z-index: 45; padding: 6px; }
.atlas-project-popover-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 8px 6px; border-bottom: 1px solid var(--border); font-size: 11px; font-weight: 700; color: var(--muted); }
.atlas-project-all-link { color: var(--accent); text-decoration: none; font-weight: 600; }
.atlas-project-all-link:hover { text-decoration: underline; }
.atlas-project-list { display: grid; gap: 2px; margin-top: 4px; max-height: 300px; overflow-y: auto; }
.atlas-project-link { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 8px; border-radius: 7px; text-decoration: none; color: var(--fg); border: 1px solid transparent; }
.atlas-project-link:hover { background: var(--card-hover); border-color: var(--border); }
.atlas-project-link.is-active { background: var(--accent-soft); border-color: var(--accent); }
.atlas-project-link-main { display: grid; gap: 1px; min-width: 0; }
.atlas-project-link-main strong { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.atlas-project-link-id { font-family: var(--font-mono); font-size: 10.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.atlas-logo { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 8px; background: var(--accent-soft); color: var(--accent); flex-shrink: 0; }
.atlas-brand-title { font-size: 14px; font-weight: 700; white-space: nowrap; }
.atlas-dir { font-family: var(--font-mono); font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 200px; }
.atlas-search-wrap { flex: 1 1 260px; max-width: 480px; margin: 0 auto; }
.atlas-search { width: 100%; font: inherit; color: var(--fg); background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 6px 11px; }
.atlas-search:focus { outline: 2px solid var(--accent); outline-offset: -1px; border-color: var(--accent); }
.atlas-topbar-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.atlas-btn { font: inherit; font-size: 12.5px; font-weight: 500; color: var(--fg); background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 5px 10px; cursor: pointer; white-space: nowrap; }
.atlas-btn:hover:not(:disabled) { background: var(--card-hover); border-color: var(--border-strong); }
.atlas-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.atlas-btn-sm { font-size: 12px; padding: 4px 8px; }
.atlas-btn-primary { background: var(--accent); color: #06131d; border-color: transparent; font-weight: 600; }
.atlas-btn-primary:hover:not(:disabled) { filter: brightness(1.08); background: var(--accent); border-color: transparent; }
.atlas-btn-accent { background: var(--accent-soft); color: var(--accent); border-color: var(--accent); }
.atlas-icon-btn { font: inherit; font-family: var(--font-mono); font-size: 12px; color: var(--muted); background: transparent; border: 1px solid var(--border); border-radius: 6px; padding: 3px 7px; cursor: pointer; }
.atlas-icon-btn:hover:not(:disabled) { color: var(--fg); background: var(--card-hover); }
.atlas-icon-btn[aria-pressed="true"] { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
.atlas-icon-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.atlas-live { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); padding: 4px 8px; border-radius: 999px; background: var(--card); border: 1px solid var(--border); white-space: nowrap; }
.atlas-live::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--muted); }
.atlas-live[data-state="on"]::before { background: var(--green); }
.atlas-live[data-state="error"]::before { background: var(--rose); }
[data-viewer-alert]:empty { display: none; }
[data-viewer-alert] { padding: 8px 14px 0; flex-shrink: 0; }
.viewer-alert { margin: 0 0 8px; padding: 8px 12px; border: 1px solid var(--rose); border-radius: 8px; background: var(--rose-soft); font-size: 12.5px; }
.viewer-warning { border-color: var(--amber); background: var(--amber-soft); }
.viewer-alert p { margin: 0; }
.viewer-alert ul { margin: 6px 0 0; padding-left: 1.2em; }
.viewer-alert code { font-family: var(--font-mono); font-size: 11.5px; }
.atlas-workspace { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: 256px minmax(0, 1fr) 410px; }
.atlas-pane { min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--pane); }
.atlas-sidebar { border-right: 1px solid var(--border); }
.atlas-detail { border-left: 1px solid var(--border); }
.atlas-sidebar-controls { padding: 10px 10px 8px; display: grid; gap: 8px; border-bottom: 1px solid var(--border); }
.atlas-segmented { display: inline-flex; background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 2px; gap: 2px; }
.atlas-seg-btn { flex: 1 1 auto; font: inherit; font-size: 12px; color: var(--muted); background: transparent; border: 0; border-radius: 6px; padding: 4px 9px; cursor: pointer; white-space: nowrap; }
.atlas-seg-btn:hover { color: var(--fg); }
.atlas-seg-btn.is-active { background: var(--card-hover); color: var(--fg); font-weight: 600; box-shadow: inset 0 0 0 1px var(--border-strong); }
.atlas-select { font: inherit; font-size: 12px; color: var(--fg); background: var(--card); border: 1px solid var(--border); border-radius: 7px; padding: 5px 8px; width: 100%; }
.atlas-index-scroll { flex: 1 1 auto; overflow-y: auto; padding: 8px; }
.atlas-group { margin: 0 0 12px; }
.atlas-group-head { display: flex; align-items: center; justify-content: space-between; padding: 4px 8px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
.atlas-group-count { font-family: var(--font-mono); font-size: 11px; opacity: 0.8; }
.atlas-group ul { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; }
.atlas-group li { min-width: 0; }
.atlas-index-item { width: 100%; min-width: 0; display: flex; align-items: center; justify-content: space-between; gap: 8px; text-align: left; text-decoration: none; font: inherit; font-size: 13px; color: var(--fg); background: transparent; border: 1px solid transparent; border-radius: 7px; padding: 6px 8px; cursor: pointer; }
.atlas-index-item:hover { background: var(--card); }
.atlas-index-item[aria-current="page"], .atlas-index-item[aria-current="true"] { background: var(--accent-soft); border-color: var(--accent); color: var(--fg); font-weight: 600; }
.atlas-index-item-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.atlas-index-item-badges { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }
.atlas-pill { display: inline-flex; align-items: center; border-radius: 999px; padding: 1px 7px; font-size: 11px; font-weight: 600; background: var(--card); color: var(--muted); border: 1px solid var(--border); white-space: nowrap; }
.atlas-pill-er { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
.atlas-pill-ref { font-family: var(--font-mono); font-size: 10.5px; }
.atlas-pill-wiki { background: var(--violet-soft); color: var(--violet); border-color: transparent; }
.atlas-sidebar-footer { padding: 8px 10px; border-top: 1px solid var(--border); display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 11.5px; color: var(--muted); background: var(--card); }
.atlas-status-dot::before { content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 5px; background: var(--green); vertical-align: middle; }
.atlas-status-dot[data-state="error"]::before { background: var(--rose); }
.atlas-diag-chip { font: inherit; font-size: 11px; font-weight: 600; border-radius: 999px; padding: 1px 8px; border: 1px solid var(--border); background: var(--green-soft); color: var(--green); cursor: pointer; }
.atlas-diag-chip[data-state="warn"] { background: var(--amber-soft); color: var(--amber); border-color: var(--amber); }
.atlas-updated-at { margin-left: auto; font-family: var(--font-mono); font-size: 10.5px; }
.atlas-canvas-pane { background: var(--canvas-bg); position: relative; }
.atlas-pane-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding: 8px 12px; background: var(--pane); border-bottom: 1px solid var(--border); flex-shrink: 0; }
.atlas-canvas-title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.atlas-mono-badge { font-family: var(--font-mono); font-size: 12px; font-weight: 700; color: var(--accent); background: var(--accent-soft); border-radius: 6px; padding: 2px 8px; }
.atlas-hint { font-size: 12px; color: var(--muted); }
.atlas-canvas-controls { display: flex; align-items: center; gap: 8px; }
.atlas-canvas-viewport { flex: 1 1 auto; min-height: 220px; overflow: auto; position: relative; background-image: radial-gradient(var(--canvas-dot) 1px, transparent 1px); background-size: 20px 20px; }
.atlas-stage { position: relative; min-width: 100%; min-height: 100%; }
.atlas-er-edges { position: absolute; inset: 0; pointer-events: none; overflow: visible; }
.atlas-edge path { stroke: var(--border-strong); stroke-width: 1.75; opacity: 0.85; transition: stroke 120ms ease, opacity 120ms ease, stroke-width 120ms ease; }
.atlas-edge circle { fill: var(--border-strong); transition: fill 120ms ease, opacity 120ms ease; }
.atlas-edge text { font-family: var(--font-mono); font-size: 11px; fill: var(--muted); paint-order: stroke; stroke: var(--canvas-bg); stroke-width: 4px; stroke-linejoin: round; transition: fill 120ms ease, opacity 120ms ease; }
.atlas-md details.cm-er-def { margin: 0 0 12px; border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; background: var(--card); }
.atlas-md details.cm-er-def summary { cursor: pointer; font-size: 12px; font-weight: 600; color: var(--muted); }
.atlas-md details.cm-er-def[open] summary { margin-bottom: 8px; }
.atlas-edge.is-broken path { stroke: var(--rose); stroke-dasharray: 5 4; }
.atlas-edge.is-broken circle { fill: var(--rose); }
.atlas-edge.is-highlighted path { stroke: var(--accent); stroke-width: 2.6; opacity: 1; }
.atlas-edge.is-highlighted circle { fill: var(--accent); opacity: 1; }
.atlas-edge.is-highlighted text { fill: var(--fg); font-weight: 700; opacity: 1; }
.atlas-edge.is-dimmed { opacity: 0.2; }
.atlas-er-nodes { position: absolute; inset: 0; }
.atlas-er-node { position: absolute; background: var(--card); border: 1.5px solid var(--border); border-radius: var(--radius); box-shadow: 0 6px 18px rgba(0, 0, 0, 0.22); cursor: grab; user-select: none; transition: border-color 120ms ease, box-shadow 120ms ease, opacity 120ms ease, transform 120ms ease; }
.atlas-er-node:active { cursor: grabbing; }
.atlas-er-node:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.atlas-er-node.is-selected { border-color: var(--accent); }
.atlas-er-node.is-hovered { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft), 0 10px 26px rgba(0, 0, 0, 0.34); z-index: 4; }
.atlas-er-node.is-neighbor { border-color: var(--border-strong); box-shadow: 0 0 0 2px var(--accent-soft); z-index: 2; }
.atlas-er-node.is-dimmed { opacity: 0.32; }
.atlas-er-node.is-search-match { box-shadow: 0 0 0 2px var(--amber); }
.atlas-er-node.is-pulsed { box-shadow: 0 0 0 4px var(--accent), 0 0 24px var(--accent-soft); }
.atlas-node-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 9px 11px 7px; border-bottom: 1px solid var(--border); }
.atlas-node-title { font-weight: 700; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.atlas-node-sub { padding: 4px 11px 0; font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.atlas-kind { font-family: var(--font-mono); font-size: 10.5px; font-weight: 700; padding: 1px 6px; border-radius: 5px; background: var(--accent-soft); color: var(--accent); flex-shrink: 0; }
.atlas-kind-stream { background: var(--violet-soft); color: var(--violet); }
.atlas-kind-view { background: var(--green-soft); color: var(--green); }
.atlas-kind-service { background: var(--amber-soft); color: var(--amber); }
.atlas-node-fields { list-style: none; margin: 0; padding: 6px 11px 8px; display: grid; gap: 4px; }
.atlas-node-field { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; align-items: center; gap: 6px; font-size: 11.5px; }
.atlas-node-fname { font-family: var(--font-mono); color: var(--fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.atlas-node-ftype { font-family: var(--font-mono); font-size: 10.5px; color: var(--muted); max-width: 78px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.atlas-node-more { padding: 0 11px 7px; font-size: 11px; color: var(--muted); }
.atlas-key { display: inline-flex; justify-content: center; font-family: var(--font-mono); font-size: 10px; font-weight: 700; border-radius: 4px; padding: 0 4px; }
.atlas-key-pk { background: var(--amber-soft); color: var(--amber); }
.atlas-key-fk { background: var(--accent-soft); color: var(--accent); }
.atlas-key-none { color: var(--muted); }
.atlas-canvas-empty { max-width: 420px; margin: 56px auto; padding: 20px; text-align: center; background: var(--pane); border: 1px dashed var(--border-strong); border-radius: var(--radius); }
.atlas-canvas-empty-title { margin: 0 0 6px; font-weight: 700; }
.atlas-canvas-empty-desc { margin: 0 0 12px; color: var(--muted); font-size: 12.5px; }
.atlas-hover-dock { flex-shrink: 0; border-top: 1px solid var(--border); background: var(--pane); padding: 10px 14px; max-height: 245px; overflow-y: auto; }
.atlas-dock-empty { font-size: 12.5px; color: var(--muted); padding: 6px 0; }
.atlas-dock-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; margin: 0 0 6px; }
.atlas-dock-title-group { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
.atlas-dock-name { font-size: 14px; font-weight: 700; }
.atlas-dock-logical { font-size: 12.5px; color: var(--muted); }
.atlas-dock-state { font-size: 11px; font-weight: 700; padding: 1px 7px; border-radius: 999px; }
.atlas-dock-state.is-hover { background: var(--accent-soft); color: var(--accent); }
.atlas-dock-state.is-pinned { background: var(--green-soft); color: var(--green); }
.atlas-dock-path { font-family: var(--font-mono); font-size: 11.5px; color: var(--muted); }
.atlas-dock-summary { margin: 0 0 8px; font-size: 12.5px; color: var(--muted); }
.atlas-dock-body { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(200px, 1fr); gap: 12px; align-items: start; }
.atlas-dock-table-wrap { overflow-x: auto; }
.atlas-dock-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.atlas-dock-table th, .atlas-dock-table td { border: 1px solid var(--border); padding: 4px 7px; text-align: left; vertical-align: top; }
.atlas-dock-table th { background: var(--card); color: var(--muted); font-weight: 600; font-size: 11px; }
.atlas-dock-table code { font-family: var(--font-mono); font-size: 11px; }
.atlas-dock-section-title { font-size: 11px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; margin: 0 0 4px; }
.atlas-dock-rels { list-style: none; margin: 0 0 8px; padding: 0; display: grid; gap: 3px; font-size: 12px; }
.atlas-dock-rel { color: var(--fg); }
.atlas-dock-rel span { color: var(--muted); }
.atlas-dock-rel.is-broken { color: var(--rose); }
.atlas-dock-rel code { font-family: var(--font-mono); font-size: 11.5px; }
.atlas-dock-docmeta { padding-top: 6px; border-top: 1px solid var(--border); font-size: 12px; color: var(--muted); display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.atlas-dock-docmeta strong { color: var(--fg); }
.atlas-detail-head { padding: 10px 14px 8px; border-bottom: 1px solid var(--border); }
.atlas-detail-title-row { display: flex; align-items: center; gap: 8px; }
.atlas-detail-title { margin: 0; font-size: 15.5px; font-weight: 700; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.atlas-pin-badge { font-size: 11px; font-weight: 700; padding: 1px 7px; border-radius: 999px; background: var(--green-soft); color: var(--green); flex-shrink: 0; }
.atlas-pin-badge[data-state="preview"] { background: var(--accent-soft); color: var(--accent); }
.atlas-detail-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.atlas-detail-path { margin-top: 2px; font-family: var(--font-mono); font-size: 11.5px; color: var(--muted); }
.atlas-tabs { display: flex; border-bottom: 1px solid var(--border); padding: 0 10px; gap: 4px; background: var(--card); }
.atlas-tab { font: inherit; font-size: 12.5px; font-weight: 600; color: var(--muted); background: transparent; border: 0; border-bottom: 2px solid transparent; padding: 8px 10px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.atlas-tab:hover { color: var(--fg); }
.atlas-tab.is-active { color: var(--accent); border-bottom-color: var(--accent); }
.atlas-tab-count { font-family: var(--font-mono); font-size: 11px; padding: 0 6px; border-radius: 999px; background: var(--pane); border: 1px solid var(--border); color: var(--muted); }
.atlas-detail-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 14px; }
.atlas-detail-footer { padding: 8px 14px; border-top: 1px solid var(--border); background: var(--card); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.atlas-footer-map { font-family: var(--font-mono); font-size: 11.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.cm-doc-header { margin: 0 0 12px; padding: 0 0 10px; border-bottom: 1px solid var(--border); }
.cm-doc-summary { margin: 0 0 8px; color: var(--muted); font-size: 13px; }
.cm-badges { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 6px; }
.cm-doc-meta { margin: 0; font-family: var(--font-mono); font-size: 11.5px; color: var(--muted); }
.cm-toc { margin: 0 0 14px; padding: 8px 10px; background: var(--card); border: 1px solid var(--border); border-radius: 8px; font-size: 12.5px; }
.cm-toc-title { margin: 0 0 4px; font-size: 11px; font-weight: 700; color: var(--muted); text-transform: uppercase; }
.cm-toc ul { list-style: none; margin: 0; padding: 0; }
.cm-toc li { margin: 2px 0; }
.cm-toc-l1 { padding-left: 12px; }
.cm-toc-l2 { padding-left: 24px; }
.cm-toc-l3 { padding-left: 36px; }
.cm-toc a { color: var(--muted); text-decoration: none; }
.cm-toc a:hover { color: var(--accent); text-decoration: underline; }
.cm-body { overflow-wrap: anywhere; }
.cm-body > :first-child { margin-top: 0; }
.cm-body h1, .cm-body h2, .cm-body h3, .cm-body h4 { line-height: 1.3; margin: 1.3em 0 0.5em; scroll-margin-top: 10px; }
.cm-body h1 { font-size: 1.35em; }
.cm-body h2 { font-size: 1.15em; }
.cm-body h3 { font-size: 1.02em; }
.cm-body p, .cm-body ul, .cm-body ol, .cm-body blockquote, .cm-body pre, .cm-body .md-table { margin: 0 0 0.85em; }
.cm-body ul, .cm-body ol { padding-left: 1.4em; }
.cm-body a { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
.cm-body a.cm-wikilink { font-weight: 600; background: var(--accent-soft); padding: 0 4px; border-radius: 4px; text-decoration: none; }
.cm-body a.cm-wikilink:hover { text-decoration: underline; }
.cm-body a.cm-wikilink.is-jump-highlight { outline: 2px solid var(--accent); outline-offset: 2px; background: var(--amber-soft); color: var(--fg); }
.cm-body code { font-family: var(--font-mono); font-size: 0.88em; background: var(--code-bg); border: 1px solid var(--border); border-radius: 4px; padding: 0.08em 0.35em; }
.cm-body pre { background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; overflow-x: auto; line-height: 1.45; }
.cm-body pre code { border: 0; background: transparent; padding: 0; font-size: 12px; }
.cm-body blockquote { margin-left: 0; padding: 6px 12px; border-left: 3px solid var(--border-strong); color: var(--muted); background: var(--card); border-radius: 0 8px 8px 0; }
.cm-body blockquote.cm-callout { border: 1px solid var(--border); border-left-width: 4px; border-radius: 8px; padding: 10px 12px; color: var(--fg); }
.cm-body blockquote.cm-callout-decided { background: var(--green-soft); border-color: var(--green); }
.cm-body blockquote.cm-callout-note { background: var(--accent-soft); border-color: var(--accent); }
.cm-body blockquote.cm-callout-warning { background: var(--amber-soft); border-color: var(--amber); }
.cm-body .cm-callout-title { margin: 0 0 4px; font-size: 11.5px; font-weight: 800; letter-spacing: 0.04em; }
.cm-body blockquote.cm-callout-decided .cm-callout-title { color: var(--green); }
.cm-body blockquote.cm-callout-note .cm-callout-title { color: var(--accent); }
.cm-body blockquote.cm-callout-warning .cm-callout-title { color: var(--amber); }
.cm-body .md-table { overflow-x: auto; }
.cm-body table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.cm-body th, .cm-body td { border: 1px solid var(--border); padding: 6px 8px; text-align: left; vertical-align: top; }
.cm-body th { background: var(--card); font-weight: 600; }
.cm-mermaid { margin: 0 0 1em; border: 1px solid var(--border); border-radius: 10px; background: var(--card); overflow: hidden; }
.cm-mermaid-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; background: var(--pane); border-bottom: 1px solid var(--border); }
.cm-mermaid-badge { font-family: var(--font-mono); font-size: 11px; font-weight: 700; color: var(--accent); }
.cm-mermaid-actions { display: inline-flex; align-items: center; gap: 4px; }
.cm-mermaid-btn { font: inherit; font-size: 11px; color: var(--muted); background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 2px 7px; cursor: pointer; }
.cm-mermaid-btn:hover { color: var(--fg); background: var(--card-hover); border-color: var(--border-strong); }
.cm-mermaid-btn[aria-pressed="true"] { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
.cm-mermaid-render { padding: 12px; overflow-x: auto; display: flex; justify-content: center; background: var(--canvas-bg); }
.cm-mermaid-render svg { max-width: 100%; height: auto; display: block; }
.cm-mermaid-error { padding: 8px 10px; background: var(--rose-soft); border-bottom: 1px solid var(--rose); color: var(--rose); font-size: 12px; font-family: var(--font-mono); white-space: pre-wrap; }
.cm-mermaid-source { margin: 0 !important; border: 0 !important; border-radius: 0 !important; }
.atlas-mermaid-canvas { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
.atlas-mermaid-picker { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding-bottom: 4px; border-bottom: 1px solid var(--border); flex-shrink: 0; }
.atlas-mermaid-pick-btn { font: inherit; font-size: 12px; color: var(--muted); background: var(--pane); border: 1px solid var(--border); border-radius: 999px; padding: 4px 11px; cursor: pointer; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.atlas-mermaid-pick-btn:hover { color: var(--fg); border-color: var(--border-strong); background: var(--card-hover); }
.atlas-mermaid-pick-btn.is-active { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); font-weight: 600; }
.atlas-mermaid-canvas .cm-mermaid { flex: 1 1 auto; display: flex; flex-direction: column; margin: 0; }
.atlas-mermaid-canvas .cm-mermaid-render { flex: 1 1 auto; min-height: 240px; padding: 20px; align-items: center; }
.atlas-mermaid-canvas .cm-mermaid-render svg { max-width: 100%; height: auto; }
.atlas-field-actions { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.atlas-mermaid-modal { width: min(1120px, 94vw); max-height: 90vh; display: flex; flex-direction: column; overflow: hidden; }
.atlas-mermaid-modal-actions { display: inline-flex; align-items: center; gap: 4px; }
.atlas-mermaid-modal-body { flex: 1 1 auto; min-height: 300px; overflow: auto; padding: 20px; background: var(--canvas-bg); display: flex; align-items: flex-start; justify-content: center; }
.atlas-mermaid-modal-stage { transform-origin: top center; transition: transform 100ms ease; }
.atlas-mermaid-modal-stage svg { max-width: none; height: auto; display: block; }
.atlas-raw { margin: 0; background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; padding: 12px; overflow-x: auto; font-family: var(--font-mono); font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
.atlas-panel-hint { margin: 0 0 8px; font-size: 12px; color: var(--muted); }
.atlas-card-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.atlas-link-card { width: 100%; text-align: left; font: inherit; color: var(--fg); background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 9px 11px; cursor: pointer; display: block; }
.atlas-link-card:hover:not(.is-static) { background: var(--card-hover); border-color: var(--accent); }
.atlas-link-card.is-static { cursor: default; }
.atlas-link-card-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 4px; }
.atlas-link-open { margin-left: auto; font-size: 11.5px; font-weight: 600; color: var(--accent); white-space: nowrap; }
.atlas-link-card-sub { font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.atlas-link-card-sub code, .atlas-link-card-head code { font-family: var(--font-mono); font-size: 11.5px; }
.atlas-sev { font-size: 10.5px; font-weight: 700; padding: 1px 6px; border-radius: 4px; }
.atlas-sev-error { background: var(--rose-soft); color: var(--rose); }
.atlas-sev-warn { background: var(--amber-soft); color: var(--amber); }
.atlas-diag-ok { padding: 12px; border-radius: 8px; background: var(--green-soft); border: 1px solid var(--green); color: var(--green); font-weight: 600; font-size: 12.5px; }
.atlas-empty-inline { color: var(--muted); font-size: 12.5px; margin: 6px 0; }
.atlas-modal-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.62); display: flex; align-items: center; justify-content: center; padding: 16px; z-index: 40; }
.atlas-modal { width: min(680px, 100%); max-height: 90vh; overflow-y: auto; background: var(--pane); border: 1px solid var(--border-strong); border-radius: 12px; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45); }
.atlas-modal-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--border); }
.atlas-modal-head h2 { margin: 0; font-size: 15px; }
.atlas-modal-form { padding: 14px 16px; display: grid; gap: 10px; }
.atlas-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.atlas-field { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
.atlas-field-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.atlas-field input, .atlas-field select, .atlas-field textarea { font: inherit; font-size: 13px; color: var(--fg); background: var(--card); border: 1px solid var(--border); border-radius: 7px; padding: 7px 9px; width: 100%; }
.atlas-field textarea { font-family: var(--font-mono); font-size: 12.5px; resize: vertical; }
.atlas-modal-error { padding: 8px 10px; border-radius: 7px; background: var(--rose-soft); border: 1px solid var(--rose); color: var(--rose); font-size: 12.5px; }
.atlas-modal-foot { display: flex; justify-content: flex-end; gap: 8px; padding-top: 6px; border-top: 1px solid var(--border); }
.atlas-drawer-toggle { display: none; }
.atlas-drawer-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.55); z-index: 25; }
.atlas-stage-shell { position: relative; }
@media (max-width: 1120px) {
  .atlas-workspace { grid-template-columns: 224px minmax(0, 1fr) 340px; }
  .atlas-dock-body { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 1040px) {
  .atlas-app { height: 100vh; min-height: 480px; overflow: hidden; }
  .atlas-topbar { flex-wrap: wrap; gap: 6px 8px; padding: 8px 10px; }
  .atlas-brand { gap: 6px; margin-right: auto; }
  .atlas-project-trigger { max-width: 150px; font-size: 12px; padding: 3px 7px; }
  .atlas-dir, .atlas-refresh-btn { display: none; }
  .atlas-drawer-toggle { display: inline-flex; align-items: center; padding: 4px 8px; font-size: 12px; }
  .atlas-search-wrap { order: 3; flex: 1 0 100%; max-width: none; margin: 0; }
  .atlas-search { padding: 5px 10px; font-size: 12.5px; }
  .atlas-topbar-actions { gap: 6px; }
  .atlas-topbar-actions .atlas-btn { padding: 4px 8px; font-size: 12px; }
  .atlas-live { padding: 3px 7px; font-size: 11px; }
  .atlas-workspace { position: relative; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(230px, 44%) minmax(0, 1fr); }
  .atlas-sidebar { position: fixed; top: 0; bottom: 0; left: 0; width: min(300px, 84vw); z-index: 30; transform: translateX(-105%); transition: transform 160ms ease; border-right: 1px solid var(--border-strong); box-shadow: 12px 0 36px rgba(0, 0, 0, 0.45); }
  .atlas-app.is-drawer-open .atlas-sidebar { transform: translateX(0); }
  .atlas-canvas-pane { border-bottom: 1px solid var(--border); overflow: hidden; }
  .atlas-pane-head { padding: 6px 10px; gap: 6px; }
  .atlas-hint { display: none; }
  .atlas-canvas-viewport { min-height: 0; }
  .atlas-hover-dock { display: none !important; }
  .atlas-detail { border-left: 0; min-height: 0; }
  .atlas-detail-head { padding: 8px 10px; }
  .atlas-tabs { padding: 0 10px; }
  .atlas-detail-body { padding: 10px 12px; }
  .atlas-detail-foot { padding: 6px 10px; }
  .atlas-form-grid { grid-template-columns: minmax(0, 1fr); }
}
`.trim();

const HUB_CSS = `
.hub-app { min-height: 100vh; display: flex; flex-direction: column; background: var(--bg); color: var(--fg); }
.hub-main { width: min(1040px, 100%); margin: 0 auto; padding: 24px 18px 40px; display: grid; gap: 22px; }
.hub-intro h1 { margin: 0 0 6px; font-size: 22px; font-weight: 800; }
.hub-intro p { margin: 0; color: var(--muted); font-size: 13.5px; }
.hub-intro code, .hub-cli-tip code { font-family: var(--font-mono); font-size: 12px; background: var(--card); border: 1px solid var(--border); border-radius: 4px; padding: 1px 5px; }
.hub-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 14px; }
.hub-card { display: flex; flex-direction: column; gap: 8px; padding: 16px; background: var(--pane); border: 1px solid var(--border); border-radius: 12px; text-decoration: none; color: inherit; transition: border-color 120ms ease, background 120ms ease, transform 120ms ease; }
.hub-card:hover { border-color: var(--accent); background: var(--card-hover); transform: translateY(-1px); }
.hub-card-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.hub-card-title { font-size: 15.5px; font-weight: 700; margin-right: auto; }
.hub-kind { font-family: var(--font-mono); font-size: 10.5px; font-weight: 700; padding: 2px 7px; border-radius: 999px; background: var(--card); border: 1px solid var(--border); color: var(--muted); }
.hub-kind-git { background: var(--violet-soft); color: var(--violet); border-color: transparent; }
.hub-kind-remote { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
.hub-card-path code { font-family: var(--font-mono); font-size: 12px; color: var(--accent); }
.hub-card-location { font-family: var(--font-mono); font-size: 11.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hub-card-stats { display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; color: var(--muted); padding-top: 4px; }
.hub-card-stats strong { color: var(--fg); }
.hub-stat-ok { color: var(--green); font-weight: 600; }
.hub-stat-warn { color: var(--amber); font-weight: 600; }
.hub-card-error { font-size: 12px; color: var(--rose); background: var(--rose-soft); border-radius: 6px; padding: 6px 8px; }
.hub-card-foot { margin-top: auto; padding-top: 6px; border-top: 1px solid var(--border); display: flex; justify-content: flex-end; }
.hub-empty { padding: 24px; border: 1px dashed var(--border-strong); border-radius: 12px; text-align: center; color: var(--muted); }
.hub-mcp-guide { padding: 18px; background: var(--pane); border: 1px solid var(--border); border-radius: 12px; display: grid; gap: 14px; }
.hub-mcp-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px; }
.hub-mcp-head h2 { margin: 0 0 4px; font-size: 16px; font-weight: 700; }
.hub-mcp-head p { margin: 0; font-size: 12.5px; color: var(--muted); max-width: 660px; }
.hub-mcp-head code, .hub-mcp-note code, .hub-mcp-tools code { font-family: var(--font-mono); font-size: 11.5px; background: var(--card); border: 1px solid var(--border); border-radius: 4px; padding: 1px 5px; }
.hub-mcp-select-wrap { display: grid; gap: 4px; font-size: 11.5px; color: var(--muted); min-width: 220px; }
.hub-mcp-select { width: auto; min-width: 220px; }
.hub-mcp-steps { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 820px) { .hub-mcp-steps { grid-template-columns: minmax(0, 1fr); } }
.hub-mcp-step { display: flex; flex-direction: column; gap: 8px; padding: 12px; background: var(--card); border: 1px solid var(--border); border-radius: 10px; min-width: 0; }
.hub-mcp-step-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12.5px; }
.hub-mcp-step pre { margin: 0; background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; overflow-x: auto; font-family: var(--font-mono); font-size: 11.5px; line-height: 1.5; }
.hub-mcp-step pre code { background: transparent; border: 0; padding: 0; }
.hub-mcp-note { margin: 0; font-size: 11.5px; color: var(--muted); }
.hub-mcp-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding-top: 8px; border-top: 1px solid var(--border); font-size: 12px; }
.hub-mcp-tools-label { color: var(--muted); font-weight: 600; }
.hub-cli-tip { padding: 12px 16px; background: var(--pane); border: 1px solid var(--border); border-radius: 12px; }
.hub-cli-tip summary { cursor: pointer; font-size: 13.5px; font-weight: 700; color: var(--fg); }
.hub-cli-tip-body { margin-top: 10px; }
.hub-cli-tip p { margin: 0 0 10px; font-size: 12.5px; color: var(--muted); }
.hub-cli-tip pre { margin: 0; background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; overflow-x: auto; }
.hub-cli-tip pre code { background: transparent; border: 0; padding: 0; font-size: 12px; }
`.trim();

const HUB_THEME_SCRIPT = `
(() => {
  const html = document.documentElement;
  const themeBtn = document.querySelector("[data-viewer-theme]");
  const syncThemeBtn = () => {
    if (!themeBtn) return;
    const dark = html.dataset.theme !== "light";
    themeBtn.textContent = dark ? "Light" : "Dark";
    themeBtn.setAttribute("aria-pressed", String(dark));
  };
  syncThemeBtn();
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      html.dataset.theme = html.dataset.theme === "light" ? "dark" : "light";
      try { localStorage.setItem("cm-theme", html.dataset.theme); } catch {}
      syncThemeBtn();
      renderVisibleMermaid(true);
    });
  }

  let hubData = { origin: "", authRequired: false, projects: [] };
  const stateEl = document.querySelector("script[data-hub-state]");
  try { if (stateEl && stateEl.textContent) hubData = JSON.parse(stateEl.textContent); } catch {}
  const activeOrigin = (typeof location !== "undefined" && location.origin && location.origin !== "null") ? location.origin : (hubData.origin || "http://127.0.0.1:4173");
  const shellQuote = (v) => "'" + String(v).replace(/'/g, "'\\"'\\"'") + "'";
  const buildRemoteCmd = (proj) => {
    const id = proj ? proj.id : "my-app";
    const name = proj ? proj.name : "My App";
    const lines = [
      "context-manager projects add-remote \\\\",
      "  --id " + id + " --name " + shellQuote(name) + " \\\\",
      "  --url " + activeOrigin + " \\\\",
      "  --remote-project " + id + (hubData.authRequired ? " \\\\" : ""),
    ];
    if (hubData.authRequired) lines.push("  --token-env CONTEXT_ATLAS_TOKEN");
    return lines.join("\\n");
  };

  const projSelect = document.querySelector("[data-hub-mcp-project]");
  const remoteCmdEl = document.querySelector('[data-hub-snippet="remote-cmd"]');
  const syncRemoteCmd = () => {
    if (!remoteCmdEl) return;
    const selectedId = projSelect ? projSelect.value : (hubData.projects[0] && hubData.projects[0].id);
    const proj = (hubData.projects || []).find((p) => p.id === selectedId) || hubData.projects[0] || null;
    remoteCmdEl.textContent = buildRemoteCmd(proj);
  };
  if (projSelect) {
    projSelect.addEventListener("change", syncRemoteCmd);
  }
  syncRemoteCmd();

  document.addEventListener("click", (event) => {
    const btn = event.target && typeof event.target.closest === "function" ? event.target.closest("[data-hub-copy]") : null;
    if (!btn) return;
    const key = btn.getAttribute("data-hub-copy");
    const codeEl = document.querySelector('[data-hub-snippet="' + key + '"]');
    if (!codeEl) return;
    const text = codeEl.textContent || "";
    const finish = () => {
      const orig = btn.textContent;
      btn.textContent = "コピー済み";
      if (typeof setTimeout === "function") setTimeout(() => { btn.textContent = orig || "コピー"; }, 1400);
    };
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(finish).catch(() => {});
    }
  });
})();
`.trim();

const ATLAS_SCRIPT = `
(() => {
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] || ch
  ));
  const toggleClass = (node, name, on) => {
    if (!node) return;
    if (node.classList && typeof node.classList.toggle === "function") {
      node.classList.toggle(name, Boolean(on));
      return;
    }
    const raw = (node.getAttribute && node.getAttribute("class")) || "";
    const list = raw.split(/\\s+/).filter(Boolean).filter((item) => item !== name);
    if (on) list.push(name);
    if (node.setAttribute) node.setAttribute("class", list.join(" "));
  };
  const closest = (target, selector) => {
    const el = target && typeof target.closest === "function" ? target : target && target.parentElement ? target.parentElement : null;
    return el ? el.closest(selector) : null;
  };

  const stateNode = document.querySelector("script[data-atlas-state]");
  let initialPayload = {
    title: "Context Atlas",
    docsDir: "",
    initialMode: "context",
    initialTab: "spec",
    snapshot: { title: "Context Atlas", documents: [], atlas: { entities: [], edges: [], backlinksByDoc: {}, connectedDocIds: [], diagnostics: [], canvas: { width: 680, height: 400 } }, warnings: [], selectedId: null, selectedEntity: null },
  };
  try {
    if (stateNode && stateNode.textContent) initialPayload = JSON.parse(stateNode.textContent);
  } catch {}

  const INDEX_GROUPS = [
    { id: "spec", label: "仕様", categories: ["spec"] },
    { id: "skill", label: "Skills", categories: ["skill"] },
    { id: "decision", label: "決定", categories: ["decision"] },
    { id: "design", label: "設計・ガイド", categories: ["architecture", "guide", "reference", "note"] },
  ];
  const CATEGORY_LABELS = {
    spec: "仕様", skill: "Skill", decision: "決定", architecture: "アーキテクチャ",
    guide: "ガイド", reference: "リファレンス", note: "メモ",
  };
  const DIAG_KIND_LABELS = {
    orphan_document: "孤立文書", broken_wiki_link: "Wikiリンク切れ", broken_relation: "ER参照切れ",
    invalid_filename: "不正ファイル名", invalid_document: "不正ドキュメント",
  };

  const parseRouteLocation = () => {
    try {
      const url = new URL(location.href);
      const docMatch = /^\\/projects\\/([^/]+)\\/docs\\/([^/]+)\\/?$/.exec(url.pathname);
      if (docMatch) {
        return {
          projectId: decodeURIComponent(docMatch[1]),
          docId: decodeURIComponent(docMatch[2]),
          params: url.searchParams,
        };
      }
      const projMatch = /^\\/projects\\/([^/]+)\\/?$/.exec(url.pathname);
      if (projMatch) {
        return {
          projectId: decodeURIComponent(projMatch[1]),
          docId: null,
          params: url.searchParams,
        };
      }
      return { projectId: null, docId: null, params: url.searchParams };
    } catch {
      return { projectId: null, docId: null, params: new URLSearchParams() };
    }
  };
  const route = parseRouteLocation();
  const params = route.params;
  const validMode = (m) => (m === "context" || m === "logical" || m === "physical" ? m : null);
  const validTab = (t) => (t === "er" || t === "spec" || t === "backlinks" || t === "diagnostics" ? t : null);

  const projects = Array.isArray(initialPayload.projects) ? initialPayload.projects : [];
  const docPathPrefix = initialPayload.docPathPrefix || "docs/context";

  let snapshot = initialPayload.snapshot;
  const initialProjectId = initialPayload.activeProjectId || route.projectId || (projects[0] ? projects[0].id : null);
  const initialDocId = route.docId || params.get("doc") || snapshot.selectedId || (snapshot.documents[0] ? snapshot.documents[0].document.id : null);
  const state = {
    projectId: initialProjectId,
    q: "",
    scope: "all",
    category: "",
    mode: validMode(params.get("mode")) || initialPayload.initialMode || "context",
    tab: validTab(params.get("tab")) || initialPayload.initialTab || "spec",
    selectedDocId: initialDocId,
    selectedEntity: params.get("entity") || snapshot.selectedEntity || null,
    hoveredEntity: null,
    pinned: Boolean(route.docId || params.get("doc") || params.get("entity")),
    entityExplicit: Boolean(params.get("entity")),
    rawMode: false,
    positions: new Map(),
    modalEditId: null,
    drawerOpen: false,
    fitZoom: typeof window !== "undefined" && typeof window.innerWidth === "number" ? window.innerWidth <= 1040 : false,
    zoomScale: 1,
    canvasKind: (snapshot.atlas.entities || []).length === 0 ? "auto" : "er",
    selectedMermaidIdx: 0,
    mermaidZoom: 1,
  };

  const projectDocHref = (docId) =>
    state.projectId
      ? "/projects/" + encodeURIComponent(state.projectId) + "/docs/" + encodeURIComponent(docId)
      : "?doc=" + encodeURIComponent(docId);
  const apiUrl = (suffix) =>
    state.projectId
      ? "/api/projects/" + encodeURIComponent(state.projectId) + suffix
      : "/api" + suffix;
  const rewriteWikiLinks = (htmlText) => {
    if (!state.projectId) return htmlText;
    return String(htmlText || "").replace(
      /<a href="\\?doc=([^"]+)" class="cm-wikilink" data-cm-doc-link="([^"]+)">/g,
      (_full, _h, dataId) =>
        '<a href="' + esc(projectDocHref(dataId)) + '" class="cm-wikilink" data-cm-doc-link="' + dataId + '">',
    );
  };
  const isPlainLeftClick = (event) =>
    !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) &&
    (event.button === undefined || event.button === 0);

  const getDocItem = (id) => snapshot.documents.find((item) => item.document.id === id) || null;
  const getEntity = (name) => snapshot.atlas.entities.find((entity) => entity.name === name) || null;
  const getEntityForDoc = (docId) => snapshot.atlas.entities.find((entity) => entity.docId === docId) || null;

  const ensureValidSelection = () => {
    if (state.selectedEntity && !getEntity(state.selectedEntity)) {
      state.selectedEntity = null;
      state.entityExplicit = false;
    }
    if (state.selectedDocId && !getDocItem(state.selectedDocId)) {
      state.selectedDocId = snapshot.documents[0] ? snapshot.documents[0].document.id : null;
    }
    if (!state.selectedDocId && snapshot.documents[0]) {
      state.selectedDocId = snapshot.documents[0].document.id;
    }
  };
  ensureValidSelection();

  const syncUrl = (push) => {
    try {
      const url = new URL(location.href);
      url.searchParams.delete("project");
      if (state.projectId) {
        url.pathname = state.selectedDocId
          ? projectDocHref(state.selectedDocId)
          : "/projects/" + encodeURIComponent(state.projectId);
        url.searchParams.delete("doc");
      } else {
        if (state.selectedDocId) url.searchParams.set("doc", state.selectedDocId);
        else url.searchParams.delete("doc");
      }
      if (state.entityExplicit && state.selectedEntity) url.searchParams.set("entity", state.selectedEntity);
      else url.searchParams.delete("entity");
      if (state.mode !== "context") url.searchParams.set("mode", state.mode);
      else url.searchParams.delete("mode");
      if (state.tab !== "spec") url.searchParams.set("tab", state.tab);
      else url.searchParams.delete("tab");
      if (url.href === location.href) return;
      if (push && typeof history.pushState === "function") {
        history.pushState(history.state, "", url.href);
      } else if (typeof history.replaceState === "function") {
        history.replaceState(history.state, "", url.href);
      }
    } catch {}
  };

  const getPosition = (entity) => {
    const custom = state.positions.get(entity.name);
    return custom ? { x: custom.x, y: custom.y } : { x: entity.x, y: entity.y };
  };

  const activePreviewDocId = () => state.selectedDocId;

  const keyPillHtml = (key) => {
    if (key === "pk") return '<span class="atlas-key atlas-key-pk">PK</span>';
    if (key === "fk") return '<span class="atlas-key atlas-key-fk">FK</span>';
    return '<span class="atlas-key atlas-key-none">—</span>';
  };

  const renderDockHtml = (entity) => {
    if (!entity) {
      return '<div class="atlas-dock-empty">ERテーブルをクリックすると詳細（カラム定義・リレーション・参照文書）が表示されます。</div>';
    }
    const owner = getDocItem(entity.docId);
    const outgoing = snapshot.atlas.edges.filter((edge) => edge.from === entity.name);
    const incoming = snapshot.atlas.edges.filter((edge) => !edge.broken && edge.to === entity.name);
    const stateLabel = state.pinned ? "選択中" : "表示中";
    const stateClass = "is-pinned";

    let thead = "";
    let tbody = "";
    if (state.mode === "logical") {
      thead = "<tr><th>Key</th><th>論理名</th><th>型</th><th>説明</th></tr>";
      tbody = (entity.fields || []).map((f) =>
        "<tr><td>" + keyPillHtml(f.key) + "</td><td><strong>" + esc(f.logicalName || f.name) +
        "</strong></td><td><code>" + esc(f.type) + "</code></td><td>" + esc(f.description || f.references || "—") + "</td></tr>"
      ).join("");
    } else if (state.mode === "physical") {
      thead = "<tr><th>Key</th><th>カラム名</th><th>物理型</th><th>NULL</th><th>参照先</th></tr>";
      tbody = (entity.fields || []).map((f) =>
        "<tr><td>" + keyPillHtml(f.key) + "</td><td><code>" + esc(f.name) +
        "</code></td><td><code>" + esc(f.type) + "</code></td><td>" +
        (f.nullable === false ? "NOT NULL" : f.nullable === true ? "NULL" : "—") +
        "</td><td>" + (f.references ? "<code>" + esc(f.references) + "</code>" : "—") + "</td></tr>"
      ).join("");
    } else {
      thead = "<tr><th>Key</th><th>フィールド</th><th>役割・概要</th></tr>";
      tbody = (entity.fields || []).map((f) =>
        "<tr><td>" + keyPillHtml(f.key) + "</td><td><code>" + esc(f.name) +
        "</code></td><td>" + esc(f.description || f.logicalName || f.type) + "</td></tr>"
      ).join("");
    }

    const rels = []
      .concat(outgoing.map((edge) =>
        '<li class="atlas-dock-rel' + (edge.broken ? " is-broken" : "") + '">→ <code>' + esc(edge.to) + "</code> <span>" +
        esc(edge.label) + (edge.cardinality ? " (" + esc(edge.cardinality) + ")" : "") + (edge.broken ? " [未定義]" : "") + "</span></li>"))
      .concat(incoming.map((edge) =>
        '<li class="atlas-dock-rel">← <code>' + esc(edge.from) + "</code> <span>" +
        esc(edge.label) + (edge.cardinality ? " (" + esc(edge.cardinality) + ")" : "") + "</span></li>"));

    const ownerMeta = owner
      ? '<div class="atlas-dock-docmeta"><strong>' + esc(owner.document.title) + "</strong>" +
        (owner.document.summary ? " — " + esc(owner.document.summary) : "") +
        ' <span class="atlas-pill atlas-pill-ref">バックリンク ' + owner.backlinks.length + "件</span></div>"
      : "";

    return (
      '<div class="atlas-dock-header"><div class="atlas-dock-title-group">' +
      '<strong class="atlas-dock-name">' + esc(entity.name) + "</strong>" +
      (entity.logicalName ? '<span class="atlas-dock-logical">' + esc(entity.logicalName) + "</span>" : "") +
      '<span class="atlas-kind atlas-kind-' + esc(entity.kind) + '">' + esc(entity.kind) + "</span>" +
      '<span class="atlas-dock-state ' + stateClass + '">' + stateLabel + "</span>" +
      '</div><span class="atlas-dock-path">' + esc(docPathPrefix) + "/" + esc(entity.docId) + ".md</span></div>" +
      (entity.summary ? '<p class="atlas-dock-summary">' + esc(entity.summary) + "</p>" : "") +
      '<div class="atlas-dock-body">' +
      (tbody ? '<div class="atlas-dock-table-wrap"><table class="atlas-dock-table"><thead>' + thead + "</thead><tbody>" + tbody + "</tbody></table></div>" : '<p class="atlas-empty-inline">フィールド定義はありません。</p>') +
      '<div class="atlas-dock-side"><div class="atlas-dock-section-title">リレーション (' + rels.length + ")</div>" +
      (rels.length ? '<ul class="atlas-dock-rels" role="list">' + rels.join("") + "</ul>" : '<p class="atlas-empty-inline">接続されたリレーションはありません。</p>') +
      ownerMeta + "</div></div>"
    );
  };

  const buildEdgesSvg = () => {
    const byName = new Map(snapshot.atlas.entities.map((e) => [e.name, e]));
    const groups = new Map();
    snapshot.atlas.edges.forEach((edge, idx) => {
      const key = edge.from < edge.to ? edge.from + "\0" + edge.to : edge.to + "\0" + edge.from;
      const list = groups.get(key) || [];
      list.push(idx);
      groups.set(key, list);
    });
    const offsets = new Array(snapshot.atlas.edges.length).fill(0);
    groups.forEach((indices) => {
      if (indices.length <= 1) return;
      const center = (indices.length - 1) / 2;
      indices.forEach((edgeIdx, pos) => {
        offsets[edgeIdx] = Math.round((pos - center) * 36);
      });
    });
    return snapshot.atlas.edges.map((edge, idx) => {
      const from = byName.get(edge.from);
      const to = byName.get(edge.to);
      if (!from || !to) return "";
      const offset = offsets[idx] || 0;
      const fp = getPosition(from);
      const tp = getPosition(to);
      const rightFlow = fp.x + from.width / 2 <= tp.x + to.width / 2;
      const x1 = rightFlow ? fp.x + from.width : fp.x;
      const y1 = fp.y + Math.round(from.height / 2) + Math.round(offset * 0.35);
      const x2 = rightFlow ? tp.x : tp.x + to.width;
      const y2 = tp.y + Math.round(to.height / 2) + Math.round(offset * 0.35);
      const dx = Math.max(44, Math.abs(x2 - x1) * 0.45);
      const c1x = rightFlow ? x1 + dx : x1 - dx;
      const c2x = rightFlow ? x2 - dx : x2 + dx;
      const c1y = y1 + offset;
      const c2y = y2 + offset;
      const midX = Math.round((x1 + x2) / 2);
      const midY = Math.round((y1 + y2) / 2 + offset * 0.75) - 8;
      const label = edge.cardinality ? edge.label + " (" + edge.cardinality + ")" : edge.label;
      return (
        '<g class="atlas-edge' + (edge.broken ? " is-broken" : "") + '" data-atlas-edge="' + esc(edge.id) +
        '" data-from="' + esc(edge.from) + '" data-to="' + esc(edge.to) + '">' +
        '<path d="M ' + x1 + " " + y1 + " C " + c1x + " " + c1y + ", " + c2x + " " + c2y + ", " + x2 + " " + y2 + '" fill="none" />' +
        '<circle cx="' + x2 + '" cy="' + y2 + '" r="4" />' +
        '<text x="' + midX + '" y="' + midY + '" text-anchor="middle">' + esc(label) + "</text></g>"
      );
    }).join("");
  };

  const renderNodeInner = (entity) => {
    const title = state.mode === "logical" && entity.logicalName ? entity.logicalName : entity.name;
    const sub = state.mode === "logical" && entity.logicalName ? entity.name : (entity.logicalName || entity.summary || "");
    const fields = (entity.fields || []).slice(0, 4).map((f) => {
      const fname = state.mode === "logical" && f.logicalName ? f.logicalName : f.name;
      const ftype = state.mode === "context" ? (f.description || f.logicalName || f.type) : f.type;
      return '<li class="atlas-node-field">' + keyPillHtml(f.key) + '<span class="atlas-node-fname">' + esc(fname) + '</span><span class="atlas-node-ftype">' + esc(ftype) + "</span></li>";
    }).join("");
    const more = entity.fields && entity.fields.length > 4 ? '<div class="atlas-node-more">+' + (entity.fields.length - 4) + " fields</div>" : "";
    return (
      '<div class="atlas-node-head"><span class="atlas-node-title">' + esc(title) +
      '</span><span class="atlas-kind atlas-kind-' + esc(entity.kind) + '">' + esc(entity.kind) + "</span></div>" +
      (sub ? '<div class="atlas-node-sub">' + esc(sub) + "</div>" : "") +
      '<ul class="atlas-node-fields" role="list">' + fields + "</ul>" + more
    );
  };

  const renderCanvasContent = () => {
    const viewport = document.querySelector("[data-atlas-canvas]");
    if (!viewport) return;
    if (snapshot.atlas.entities.length === 0) {
      viewport.innerHTML =
        '<div class="atlas-canvas-empty" data-atlas-canvas-empty><p class="atlas-canvas-empty-title">ERエンティティがまだ定義されていません</p>' +
        '<p class="atlas-canvas-empty-desc">任意の仕様ドキュメント内に <code>\`\`\`er</code> JSONブロックを追加すると、リレーション図とホバー詳細が自動生成されます。</p>' +
        '<button type="button" class="atlas-btn atlas-btn-primary" data-atlas-open-modal>+ 仕様を追加</button></div>';
      return;
    }
    const cw = snapshot.atlas.canvas.width;
    const ch = snapshot.atlas.canvas.height;
    const nodesHtml = snapshot.atlas.entities.map((entity) => {
      const pos = getPosition(entity);
      return (
        '<div class="atlas-er-node" tabindex="0" role="button" data-atlas-entity="' + esc(entity.name) +
        '" data-atlas-doc="' + esc(entity.docId) + '" style="left:' + pos.x + "px;top:" + pos.y + "px;width:" + entity.width + 'px">' +
        renderNodeInner(entity) + "</div>"
      );
    }).join("");
    viewport.innerHTML =
      '<div class="atlas-stage" data-atlas-stage style="width:' + cw + "px;height:" + ch + 'px">' +
      '<svg class="atlas-er-edges" data-atlas-edges viewBox="0 0 ' + cw + " " + ch + '" width="' + cw + '" height="' + ch + '" aria-hidden="true">' +
      buildEdgesSvg() + "</svg>" +
      '<div class="atlas-er-nodes" data-atlas-nodes>' + nodesHtml + "</div></div>";
  };

  const renderIndexContent = () => {
    const container = document.querySelector("[data-atlas-index]");
    if (!container) return;
    const connectedSet = new Set(snapshot.atlas.connectedDocIds || []);
    const sections = INDEX_GROUPS.map((group) => {
      const items = snapshot.documents.filter((item) => group.categories.includes(item.document.category));
      const lis = items.map((item) => {
        const id = esc(item.document.id);
        const href = esc(projectDocHref(item.document.id));
        const badges = (connectedSet.has(item.document.id) ? '<span class="atlas-pill atlas-pill-er">ER</span>' : "") +
          (item.backlinks.length > 0 ? '<span class="atlas-pill atlas-pill-ref">↩ ' + item.backlinks.length + "</span>" : "");
        return '<li data-cm-item="' + id + '"><a href="' + href + '" class="atlas-index-item" aria-current="false" data-cm-select="' + id + '">' +
          '<span class="atlas-index-item-title">' + esc(item.document.title) + '</span><span class="atlas-index-item-badges">' + badges + "</span></a></li>";
      }).join("");
      return '<section class="atlas-group" data-atlas-group="' + group.id + '"' + (items.length === 0 ? " hidden" : "") + '>' +
        '<header class="atlas-group-head"><span>' + esc(group.label) + '</span><span class="atlas-group-count" data-atlas-group-count="' + group.id + '">' + items.length + "</span></header>" +
        '<ul role="list">' + lis + "</ul></section>";
    }).join("");
    container.innerHTML = sections + '<p class="atlas-empty-inline" hidden data-atlas-index-empty>一致する文書がありません。</p>';
  };

  const renderDocsArticles = () => {
    const container = document.querySelector("[data-atlas-docs]");
    if (!container) return;
    if (snapshot.documents.length === 0) {
      container.innerHTML = '<p class="atlas-empty-inline">表示するドキュメントがありません。</p>';
      return;
    }
    container.innerHTML = snapshot.documents.map((item) => {
      const doc = item.document;
      const prefix = doc.id + "--";
      const badges = '<span class="atlas-pill">' + esc(CATEGORY_LABELS[doc.category] || doc.category) + "</span>" +
        '<span class="atlas-pill">' + esc(doc.status) + "</span>" +
        (doc.tags || []).map((t) => '<span class="atlas-pill">#' + esc(t) + "</span>").join("");
      let tocHtml = "";
      if (item.toc && item.toc.length >= 2) {
        const minDepth = Math.min.apply(null, item.toc.map((e) => e.depth));
        tocHtml = '<nav class="cm-toc" aria-label="目次"><p class="cm-toc-title">目次</p><ul role="list">' +
          item.toc.map((e) => '<li class="cm-toc-l' + (e.depth - minDepth) + '"><a href="#' + esc(prefix + e.anchor) + '" data-cm-toc>' + esc(e.text) + "</a></li>").join("") +
          "</ul></nav>";
      }
      return '<article class="cm-doc" data-cm-doc="' + esc(doc.id) + '" hidden><header class="cm-doc-header">' +
        (doc.summary ? '<p class="cm-doc-summary">' + esc(doc.summary) + "</p>" : "") +
        '<div class="cm-badges">' + badges + '</div><p class="cm-doc-meta">' + esc(doc.id) + " · Updated " + esc(doc.updatedAt.slice(0, 10)) + "</p></header>" +
        tocHtml + '<div class="cm-body">' + rewriteWikiLinks(item.html) + "</div></article>";
    }).join("");
  };

  const applyHoverAndCanvasHighlight = () => {
    const hovered = state.hoveredEntity;
    const terms = state.q.toLowerCase().split(/\\s+/).filter(Boolean);
    const matchingEntities = new Set();
    if (terms.length > 0) {
      snapshot.atlas.entities.forEach((entity) => {
        const hay = [entity.name, entity.logicalName || "", entity.summary || "", entity.kind, entity.docId]
          .concat((entity.fields || []).map((f) => [f.name, f.logicalName || "", f.type, f.description || ""].join(" ")))
          .join(" ").toLowerCase();
        if (terms.every((t) => hay.includes(t))) matchingEntities.add(entity.name);
      });
    }

    const edges = Array.from(document.querySelectorAll("[data-atlas-edge]"));
    const nodes = Array.from(document.querySelectorAll("[data-atlas-entity]"));
    const neighbors = new Set();

    edges.forEach((edge) => {
      const from = edge.getAttribute("data-from");
      const to = edge.getAttribute("data-to");
      if (hovered) {
        const connected = from === hovered || to === hovered;
        toggleClass(edge, "is-highlighted", connected);
        toggleClass(edge, "is-dimmed", !connected);
        if (connected) {
          if (from && from !== hovered) neighbors.add(from);
          if (to && to !== hovered) neighbors.add(to);
        }
      } else {
        const selectedMatch = state.selectedEntity && (from === state.selectedEntity || to === state.selectedEntity);
        toggleClass(edge, "is-highlighted", Boolean(selectedMatch));
        toggleClass(edge, "is-dimmed", terms.length > 0 && !matchingEntities.has(from) && !matchingEntities.has(to));
      }
    });

    nodes.forEach((node) => {
      const name = node.getAttribute("data-atlas-entity");
      toggleClass(node, "is-selected", name === state.selectedEntity);
      toggleClass(node, "is-hovered", Boolean(hovered && name === hovered));
      toggleClass(node, "is-neighbor", Boolean(hovered && name !== hovered && neighbors.has(name)));
      toggleClass(node, "is-search-match", Boolean(terms.length > 0 && matchingEntities.has(name)));
      const dimByHover = Boolean(hovered && name !== hovered && !neighbors.has(name));
      const dimBySearch = Boolean(!hovered && terms.length > 0 && !matchingEntities.has(name));
      toggleClass(node, "is-dimmed", dimByHover || dimBySearch);
    });

    const selectedEntityObj =
      (state.selectedEntity ? getEntity(state.selectedEntity) : null) || getEntityForDoc(activePreviewDocId());
    const detailHtml = renderDockHtml(selectedEntityObj);
    const dock = document.querySelector("[data-atlas-hover-dock]");
    if (dock) {
      dock.setAttribute("data-atlas-dock-entity", selectedEntityObj ? selectedEntityObj.name : "");
      dock.innerHTML = detailHtml;
    }
    const erPanel = document.querySelector("[data-atlas-er-detail]");
    if (erPanel) {
      erPanel.setAttribute("data-atlas-dock-entity", selectedEntityObj ? selectedEntityObj.name : "");
      erPanel.innerHTML = detailHtml;
    }
  };

  const applyDrawerUi = () => {
    const app = document.querySelector("[data-atlas-root]");
    const backdrop = document.querySelector("[data-atlas-close-drawer]");
    const toggle = document.querySelector("[data-atlas-toggle-drawer]");
    toggleClass(app, "is-drawer-open", state.drawerOpen);
    if (backdrop) backdrop.hidden = !state.drawerOpen;
    if (toggle) {
      toggle.setAttribute("aria-expanded", String(state.drawerOpen));
      toggle.textContent = "索引 (" + snapshot.documents.length + ")";
    }
  };

  const applyCanvasFit = () => {
    const viewport = document.querySelector("[data-atlas-canvas]");
    const stage = document.querySelector("[data-atlas-stage]");
    const fitBtn = document.querySelector("[data-atlas-toggle-fit]");
    if (fitBtn) {
      fitBtn.setAttribute("aria-pressed", String(state.fitZoom));
      toggleClass(fitBtn, "atlas-btn-accent", state.fitZoom);
      fitBtn.textContent = state.fitZoom ? "100%" : "全体";
    }
    if (!viewport || !stage) return;
    const cw = snapshot.atlas.canvas.width || 680;
    const ch = snapshot.atlas.canvas.height || 400;
    const vw = viewport.clientWidth || 0;
    const vh = viewport.clientHeight || 0;
    if (state.fitZoom && vw > 0 && vh > 0) {
      const scale = Math.max(0.35, Math.min(1, (vw - 12) / cw, (vh - 12) / ch));
      state.zoomScale = scale;
      stage.style.transformOrigin = "top left";
      stage.style.transform = "scale(" + scale.toFixed(4) + ")";
      stage.style.width = cw + "px";
      stage.style.height = ch + "px";
      stage.style.marginBottom = Math.round(ch * (scale - 1)) + "px";
      stage.style.marginRight = Math.round(cw * (scale - 1)) + "px";
    } else {
      state.zoomScale = 1;
      stage.style.transform = "";
      stage.style.marginBottom = "";
      stage.style.marginRight = "";
    }
  };

  const applyRightPane = () => {
    const item = getDocItem(activePreviewDocId());

    const titleEl = document.querySelector("[data-atlas-detail-title]");
    if (titleEl) titleEl.textContent = item ? item.document.title : "ドキュメント未選択";
    const pathEl = document.querySelector("[data-atlas-detail-path]");
    if (pathEl) pathEl.textContent = item ? docPathPrefix + "/" + item.document.id + ".md" : docPathPrefix + "/";
    const pinBadge = document.querySelector("[data-atlas-pin-badge]");
    if (pinBadge) {
      if (state.pinned && item) {
        pinBadge.hidden = false;
        pinBadge.setAttribute("data-state", "pinned");
        pinBadge.textContent = "選択中";
      } else {
        pinBadge.hidden = true;
      }
    }

    const unpinBtn = document.querySelector("[data-atlas-unpin]");
    if (unpinBtn) unpinBtn.hidden = !(state.pinned || Boolean(state.selectedEntity));

    const editBtn = document.querySelector("[data-atlas-edit-doc]");
    if (editBtn) editBtn.disabled = !item;

    document.querySelectorAll("button[data-atlas-tab]").forEach((btn) => {
      const active = btn.getAttribute("data-atlas-tab") === state.tab;
      toggleClass(btn, "is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll("[data-atlas-panel]").forEach((panel) => {
      panel.hidden = panel.getAttribute("data-atlas-panel") !== state.tab;
    });

    const docsWrap = document.querySelector("[data-atlas-docs]");
    const rawView = document.querySelector("[data-atlas-raw-view]");
    if (docsWrap) docsWrap.hidden = state.rawMode;
    if (rawView) {
      rawView.hidden = !state.rawMode;
      const code = rawView.querySelector("code");
      if (code) code.textContent = item ? item.rawMarkdown : "";
    }
    const rawBtn = document.querySelector("[data-atlas-toggle-raw]");
    if (rawBtn) rawBtn.setAttribute("aria-pressed", String(state.tab === "spec" && state.rawMode));

    document.querySelectorAll("[data-cm-doc]").forEach((article) => {
      article.hidden = article.getAttribute("data-cm-doc") !== (item ? item.document.id : null);
    });

    const blCountEl = document.querySelector('[data-atlas-tab-count="backlinks"]');
    if (blCountEl) blCountEl.textContent = String(item ? item.backlinks.length : 0);
    const blList = document.querySelector("[data-atlas-backlinks-list]");
    if (blList) {
      const links = item ? item.backlinks : [];
      const currentDocId = item ? item.document.id : "";
      if (links.length === 0) {
        blList.innerHTML = '<p class="atlas-empty-inline">この文書を参照しているバックリンクはありません。</p>';
      } else {
        blList.innerHTML = '<p class="atlas-panel-hint">この文書を参照している文書です。クリックするとリンク先ドキュメントを開きます。</p><ul class="atlas-card-list" role="list">' + links.map((entry) => {
          const badge = entry.reason === "er_relation"
            ? '<span class="atlas-pill atlas-pill-er">ER参照</span>'
            : '<span class="atlas-pill atlas-pill-wiki">Wikiリンク</span>';
          const detailText = entry.reason === "wiki_link"
            ? 'リンク先: <code>' + esc(docPathPrefix) + '/' + esc(entry.sourceDocId) + '.md</code>（本文の <code>' + esc(entry.detail) + '</code> 箇所へ移動）'
            : 'リンク先: <code>' + esc(docPathPrefix) + '/' + esc(entry.sourceDocId) + '.md</code> · ' + esc(entry.detail);
          return '<li><button type="button" class="atlas-link-card" data-atlas-backlink-doc="' + esc(entry.sourceDocId) +
            '" data-atlas-backlink-reason="' + esc(entry.reason) + '" data-atlas-backlink-target="' + esc(currentDocId) + '">' +
            '<div class="atlas-link-card-head"><strong>' + esc(entry.sourceTitle) + "</strong>" + badge + '<span class="atlas-link-open">開く →</span></div>' +
            '<div class="atlas-link-card-sub">' + detailText + "</div></button></li>";
        }).join("") + "</ul>";
      }
    }

    const diags = snapshot.atlas.diagnostics || [];
    const diagCountEl = document.querySelector('[data-atlas-tab-count="diagnostics"]');
    if (diagCountEl) diagCountEl.textContent = String(diags.length);
    const diagList = document.querySelector("[data-atlas-diagnostics-list]");
    if (diagList) {
      if (diags.length === 0) {
        diagList.innerHTML = '<div class="atlas-diag-ok">孤立文書・リンク切れ・破損ファイルはありません。</div>';
      } else {
        diagList.innerHTML = '<ul class="atlas-card-list" role="list">' + diags.map((d) => {
          const sevClass = d.severity === "error" ? "atlas-sev-error" : "atlas-sev-warn";
          const sevLabel = d.severity === "error" ? "エラー" : "警告";
          const open = d.docId ? '<button type="button" class="atlas-link-card" data-atlas-diag-doc="' + esc(d.docId) + '">' : '<div class="atlas-link-card is-static">';
          const close = d.docId ? "</button>" : "</div>";
          return "<li>" + open + '<div class="atlas-link-card-head"><span class="atlas-sev ' + sevClass + '">' + sevLabel + "</span><strong>" +
            esc(DIAG_KIND_LABELS[d.kind] || d.kind) + "</strong>" + (d.file ? "<code>" + esc(d.file) + "</code>" : "") + "</div>" +
            '<div class="atlas-link-card-sub">' + esc(d.message) + "</div>" + close + "</li>";
        }).join("") + "</ul>";
      }
    }

    const linkedEntity = item ? getEntityForDoc(item.document.id) : null;
    const footerMap = document.querySelector("[data-atlas-footer-map]");
    if (footerMap) {
      footerMap.textContent = !item
        ? "ドキュメントなし"
        : linkedEntity
          ? linkedEntity.name + " → " + docPathPrefix + "/" + item.document.id + ".md"
          : docPathPrefix + "/" + item.document.id + ".md";
    }
    const focusBtn = document.querySelector("[data-atlas-focus-entity]");
    if (focusBtn) focusBtn.disabled = !linkedEntity;
  };

  const applyLeftPane = () => {
    const terms = state.q.toLowerCase().split(/\\s+/).filter(Boolean);
    const connectedSet = new Set(snapshot.atlas.connectedDocIds || []);
    const visibleIds = new Set();

    snapshot.documents.forEach((item) => {
      const doc = item.document;
      if (state.scope === "er" && !connectedSet.has(doc.id)) return;
      if (state.category && doc.category !== state.category) return;
      if (terms.length > 0) {
        const hay = [
          doc.id, doc.title, doc.summary, doc.category, doc.status,
          (doc.tags || []).join(" "), doc.body,
          (item.entities || []).map((e) => e.name + " " + (e.logicalName || "")).join(" "),
        ].join(" ").toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return;
      }
      visibleIds.add(doc.id);
    });

    document.querySelectorAll("[data-cm-item]").forEach((li) => {
      li.hidden = !visibleIds.has(li.getAttribute("data-cm-item"));
    });
    const activeDocId = activePreviewDocId();
    document.querySelectorAll("[data-cm-select]").forEach((btn) => {
      btn.setAttribute("aria-current", btn.getAttribute("data-cm-select") === activeDocId ? "page" : "false");
    });
    INDEX_GROUPS.forEach((group) => {
      const section = document.querySelector('[data-atlas-group="' + group.id + '"]');
      if (!section) return;
      const count = snapshot.documents.filter((item) => group.categories.includes(item.document.category) && visibleIds.has(item.document.id)).length;
      section.hidden = count === 0;
      const countEl = section.querySelector('[data-atlas-group-count="' + group.id + '"]');
      if (countEl) countEl.textContent = String(count);
    });
    const emptyEl = document.querySelector("[data-atlas-index-empty]");
    if (emptyEl) emptyEl.hidden = visibleIds.size > 0;

    document.querySelectorAll("[data-atlas-scope]").forEach((btn) => {
      const active = btn.getAttribute("data-atlas-scope") === state.scope;
      toggleClass(btn, "is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    const diagChip = document.querySelector("[data-atlas-diag-summary]");
    if (diagChip) {
      const diags = snapshot.atlas.diagnostics || [];
      const orphans = diags.filter((d) => d.kind === "orphan_document").length;
      diagChip.textContent = orphans > 0 ? "孤立文書 " + orphans + "件" : diags.length > 0 ? "問題 " + diags.length + "件" : "問題なし";
      diagChip.setAttribute("data-state", diags.length > 0 ? "warn" : "ok");
    }
  };

  const applyModeUi = () => {
    const root = document.querySelector("[data-atlas-root]");
    if (root) root.setAttribute("data-atlas-mode", state.mode);
    document.querySelectorAll("button[data-atlas-mode]").forEach((btn) => {
      const active = btn.getAttribute("data-atlas-mode") === state.mode;
      toggleClass(btn, "is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    document.querySelectorAll("[data-atlas-entity]").forEach((node) => {
      const entity = getEntity(node.getAttribute("data-atlas-entity"));
      if (entity) node.innerHTML = renderNodeInner(entity);
    });
  };

  const getMermaidLabel = (node, idx) => {
    const kind = node.getAttribute("data-cm-mermaid-kind") || "Diagram";
    let cursor = node.previousElementSibling;
    while (cursor) {
      const tag = (cursor.tagName || "").toUpperCase();
      if (tag === "H1" || tag === "H2" || tag === "H3" || tag === "H4") {
        const txt = (cursor.textContent || "").trim();
        if (txt) return txt;
      }
      if (cursor.matches && cursor.matches("[data-cm-mermaid]")) break;
      cursor = cursor.previousElementSibling;
    }
    return "Mermaid · " + kind + " #" + (idx + 1);
  };

  const applyCanvasKindUi = () => {
    const activeArticle = Array.from(document.querySelectorAll("[data-cm-doc]")).find(
      (el) => el.getAttribute("data-cm-doc") === activePreviewDocId(),
    );
    const activeMermaidNodes = activeArticle ? Array.from(activeArticle.querySelectorAll("[data-cm-mermaid]")) : [];
    const mermaidCount = activeMermaidNodes.length;
    const countEl = document.querySelector("[data-atlas-mermaid-count]");
    if (countEl) countEl.textContent = String(mermaidCount);
    if (mermaidCount === 0) state.selectedMermaidIdx = 0;
    else if (state.selectedMermaidIdx < 0 || state.selectedMermaidIdx >= mermaidCount) state.selectedMermaidIdx = 0;

    let effectiveKind = state.canvasKind;
    if (effectiveKind === "auto") {
      effectiveKind = (snapshot.atlas.entities || []).length === 0 && mermaidCount > 0 ? "mermaid" : "er";
    }
    const isMermaid = effectiveKind === "mermaid";
    document.querySelectorAll("button[data-atlas-canvas-kind]").forEach((btn) => {
      const active = btn.getAttribute("data-atlas-canvas-kind") === effectiveKind;
      toggleClass(btn, "is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    document.querySelectorAll("[data-atlas-er-only]").forEach((el) => { el.hidden = isMermaid; });
    const erControls = document.querySelector("[data-atlas-er-controls]");
    if (erControls) erControls.hidden = isMermaid;
    const erViewport = document.querySelector("[data-atlas-canvas]");
    if (erViewport) erViewport.hidden = isMermaid;
    const hoverDock = document.querySelector("[data-atlas-hover-dock]");
    if (hoverDock) hoverDock.hidden = isMermaid;

    const mmdCanvas = document.querySelector("[data-atlas-mermaid-canvas]");
    if (mmdCanvas) {
      mmdCanvas.hidden = !isMermaid;
      if (isMermaid) {
        const docId = activePreviewDocId() || "";
        const selectedIdx = state.selectedMermaidIdx;
        const selectedNode = activeMermaidNodes[selectedIdx] || null;
        const selectedSourcePre = selectedNode ? selectedNode.querySelector("[data-cm-mermaid-source]") : null;
        const selectedCodeEl = selectedSourcePre ? selectedSourcePre.querySelector("code") : null;
        const selectedRawCode = selectedCodeEl ? selectedCodeEl.textContent || "" : "";
        const sig = docId + ":" + selectedIdx + ":" + mermaidCount + ":" + selectedRawCode;
        if (mmdCanvas.getAttribute("data-atlas-mermaid-sig") !== sig) {
          mmdCanvas.setAttribute("data-atlas-mermaid-sig", sig);
          if (!selectedNode) {
            mmdCanvas.innerHTML =
              '<div class="atlas-canvas-empty"><p class="atlas-canvas-empty-title">この文書に Mermaid 図表はまだありません</p>' +
              '<p class="atlas-canvas-empty-desc">仕様ドキュメント内に <code>\`\`\`mermaid</code> ブロック（ユースケース・シーケンス・状態遷移等）を記述すると、ここに広く表示されます。</p>' +
              '<button type="button" class="atlas-btn atlas-btn-primary" data-atlas-edit-doc>この文書を編集</button></div>';
          } else {
            const pickerHtml = mermaidCount > 1
              ? '<div class="atlas-mermaid-picker" role="tablist" aria-label="表示する図表を選択">' +
                activeMermaidNodes.map((node, idx) => {
                  const active = idx === selectedIdx;
                  const label = getMermaidLabel(node, idx);
                  return '<button type="button" role="tab" class="atlas-mermaid-pick-btn' + (active ? " is-active" : "") +
                    '" aria-selected="' + active + '" data-atlas-mermaid-select="' + idx + '" title="' + esc(label) + '">' +
                    esc(label) + "</button>";
                }).join("") + "</div>"
              : "";
            const kind = selectedNode.getAttribute("data-cm-mermaid-kind") || "Diagram";
            const titleLabel = getMermaidLabel(selectedNode, selectedIdx);
            const badgeText = titleLabel.includes(kind) ? titleLabel : titleLabel + " · " + kind;
            const cardHtml =
              '<figure class="cm-mermaid" data-cm-mermaid data-cm-mermaid-center-idx="' + selectedIdx + '" data-cm-mermaid-kind="' + esc(kind) + '">' +
              '<div class="cm-mermaid-bar"><span class="cm-mermaid-badge">' + esc(badgeText) + "</span>" +
              '<div class="cm-mermaid-actions">' +
              '<button type="button" class="cm-mermaid-btn" data-cm-mermaid-expand hidden>拡大</button>' +
              '<button type="button" class="cm-mermaid-btn" data-cm-mermaid-source-toggle aria-pressed="false" hidden>原文</button>' +
              "</div></div>" +
              '<div class="cm-mermaid-render" data-cm-mermaid-render hidden></div>' +
              '<div class="cm-mermaid-error" data-cm-mermaid-error role="alert" hidden></div>' +
              '<pre class="cm-mermaid-source" data-cm-mermaid-source><code class="language-mermaid">' + esc(selectedRawCode) + "</code></pre>" +
              "</figure>";
            mmdCanvas.innerHTML = pickerHtml + cardHtml;
          }
        }
      }
    }
  };

  let mermaidRenderSeq = 0;
  let mermaidInitedTheme = null;
  const getMermaidApi = () => {
    const m = typeof window !== "undefined" ? window.mermaid : null;
    return m && typeof m.render === "function" ? m : null;
  };
  const currentMermaidTheme = () => (document.documentElement.dataset.theme === "light" ? "default" : "dark");
  const ensureMermaidInit = (m, themeName) => {
    if (mermaidInitedTheme === themeName) return;
    if (typeof m.initialize === "function") {
      m.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: themeName,
        suppressErrorRendering: true,
        flowchart: { htmlLabels: false },
        sequence: { useMaxWidth: true },
      });
    }
    mermaidInitedTheme = themeName;
  };

  const renderMermaidBlockEl = async (figure, force) => {
    const m = getMermaidApi();
    if (!m) return;
    const themeName = currentMermaidTheme();
    const sourcePre = figure.querySelector("[data-cm-mermaid-source]");
    const codeEl = sourcePre ? sourcePre.querySelector("code") : null;
    const renderBox = figure.querySelector("[data-cm-mermaid-render]");
    const errorBox = figure.querySelector("[data-cm-mermaid-error]");
    const expandBtn = figure.querySelector("[data-cm-mermaid-expand]");
    const canvasBtn = figure.querySelector("[data-cm-mermaid-canvas]");
    const sourceBtn = figure.querySelector("[data-cm-mermaid-source-toggle]");
    if (!codeEl || !renderBox) return;

    const source = (codeEl.textContent || "").trim();
    const renderKey = themeName + "\\0" + source;
    if (!force && figure.getAttribute("data-cm-mermaid-rendered") === renderKey) return;

    ensureMermaidInit(m, themeName);
    try {
      const id = "cm-mmd-" + (++mermaidRenderSeq);
      const out = await m.render(id, source);
      const svg = typeof out === "string" ? out : (out && typeof out.svg === "string" ? out.svg : "");
      if (!svg) throw new Error("Empty SVG output");
      renderBox.innerHTML = svg;
      renderBox.hidden = false;
      if (errorBox) { errorBox.hidden = true; errorBox.textContent = ""; }
      const showSource = sourceBtn && sourceBtn.getAttribute("aria-pressed") === "true";
      if (sourcePre) sourcePre.hidden = !showSource;
      if (expandBtn) expandBtn.hidden = false;
      if (canvasBtn) canvasBtn.hidden = false;
      if (sourceBtn) sourceBtn.hidden = false;
      figure.setAttribute("data-cm-mermaid-rendered", renderKey);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      renderBox.innerHTML = "";
      renderBox.hidden = true;
      if (sourcePre) sourcePre.hidden = false;
      if (errorBox) {
        errorBox.textContent = "Mermaid 構文エラー: " + msg;
        errorBox.hidden = false;
      }
      if (expandBtn) expandBtn.hidden = true;
      if (canvasBtn) canvasBtn.hidden = false;
      if (sourceBtn) sourceBtn.hidden = true;
      figure.setAttribute("data-cm-mermaid-rendered", "error:" + renderKey);
    }
  };

  const renderVisibleMermaid = (force) => {
    if (!getMermaidApi()) return;
    const targets = [];
    if (state.tab === "spec" && !state.rawMode) {
      const activeArticle = Array.from(document.querySelectorAll("[data-cm-doc]")).find(
        (el) => el.getAttribute("data-cm-doc") === activePreviewDocId(),
      );
      if (activeArticle && !activeArticle.hidden) {
        activeArticle.querySelectorAll("[data-cm-mermaid]").forEach((el) => targets.push(el));
      }
    }
    const mmdCanvas = document.querySelector("[data-atlas-mermaid-canvas]");
    if (mmdCanvas && !mmdCanvas.hidden) {
      mmdCanvas.querySelectorAll("[data-cm-mermaid]").forEach((el) => targets.push(el));
    }
    targets.forEach((el) => { void renderMermaidBlockEl(el, Boolean(force)); });
  };

  const mermaidModal = document.querySelector("[data-atlas-mermaid-modal]");
  const mermaidModalTitle = document.querySelector("[data-atlas-mermaid-modal-title]");
  const mermaidModalBody = document.querySelector("[data-atlas-mermaid-modal-body]");
  const applyMermaidModalZoom = () => {
    const stage = mermaidModalBody ? mermaidModalBody.querySelector("[data-atlas-mermaid-modal-stage]") : null;
    if (stage) stage.style.transform = "scale(" + state.mermaidZoom.toFixed(2) + ")";
  };
  const openMermaidModal = (figure) => {
    if (!mermaidModal || !mermaidModalBody) return;
    const renderBox = figure.querySelector("[data-cm-mermaid-render]");
    if (!renderBox || !renderBox.innerHTML) return;
    const kind = figure.getAttribute("data-cm-mermaid-kind") || "Diagram";
    if (mermaidModalTitle) mermaidModalTitle.textContent = "Mermaid · " + kind;
    state.mermaidZoom = 1;
    mermaidModalBody.innerHTML = '<div class="atlas-mermaid-modal-stage" data-atlas-mermaid-modal-stage>' + renderBox.innerHTML + "</div>";
    applyMermaidModalZoom();
    mermaidModal.hidden = false;
  };
  const closeMermaidModal = () => { if (mermaidModal) mermaidModal.hidden = true; };

  const applyAll = () => {
    applyDrawerUi();
    applyLeftPane();
    applyHoverAndCanvasHighlight();
    applyRightPane();
    applyCanvasKindUi();
    applyCanvasFit();
    renderVisibleMermaid(false);
  };

  const selectDoc = (docId, options) => {
    if (!getDocItem(docId)) return;
    const changedDoc = state.selectedDocId !== docId;
    state.selectedDocId = docId;
    if (changedDoc) state.selectedMermaidIdx = 0;
    const linked = getEntityForDoc(docId);
    if (options && options.entity !== undefined) {
      state.selectedEntity = options.entity;
      state.entityExplicit = Boolean(options.entity);
    } else {
      state.selectedEntity = linked ? linked.name : null;
      state.entityExplicit = false;
    }
    state.pinned = true;
    state.drawerOpen = false;
    if (options && options.tab) state.tab = options.tab;
    applyAll();
    syncUrl(Boolean(options && options.push !== undefined ? options.push : changedDoc));
  };

  const focusEntity = (entityName) => {
    const entity = getEntity(entityName);
    if (!entity) return;
    const changedDoc = state.selectedDocId !== entity.docId;
    state.selectedEntity = entity.name;
    state.entityExplicit = true;
    state.selectedDocId = entity.docId;
    state.pinned = true;
    applyAll();
    syncUrl(changedDoc);
    const node = Array.from(document.querySelectorAll("[data-atlas-entity]")).find(
      (el) => el.getAttribute("data-atlas-entity") === entity.name,
    );
    if (node) {
      if (typeof node.scrollIntoView === "function") node.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      toggleClass(node, "is-pulsed", true);
      if (typeof setTimeout === "function") setTimeout(() => toggleClass(node, "is-pulsed", false), 900);
    }
  };

  // Theme toggle (dark-first)
  const html = document.documentElement;
  const themeBtn = document.querySelector("[data-viewer-theme]");
  const syncThemeBtn = () => {
    if (!themeBtn) return;
    const dark = html.dataset.theme !== "light";
    themeBtn.textContent = dark ? "Light" : "Dark";
    themeBtn.setAttribute("aria-pressed", String(dark));
  };
  syncThemeBtn();
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      html.dataset.theme = html.dataset.theme === "light" ? "dark" : "light";
      try { localStorage.setItem("cm-theme", html.dataset.theme); } catch {}
      syncThemeBtn();
      renderVisibleMermaid(true);
    });
  }

  // Modal helpers (+ 仕様を追加 / 編集)
  const modal = document.querySelector("[data-atlas-modal]");
  const form = document.querySelector("[data-atlas-form]");
  const modalError = document.querySelector("[data-atlas-modal-error]");
  const modalTitle = document.querySelector("[data-atlas-modal-title]");

  const openModal = (docToEdit) => {
    if (!modal || !form) return;
    state.modalEditId = docToEdit ? docToEdit.id : null;
    if (modalTitle) modalTitle.textContent = docToEdit ? "仕様を編集" : "仕様を追加";
    if (modalError) { modalError.hidden = true; modalError.textContent = ""; }
    const setVal = (name, val) => { const el = form.querySelector('[name="' + name + '"]'); if (el) el.value = val; };
    setVal("id", docToEdit ? docToEdit.id : "");
    const idInput = form.querySelector('[name="id"]');
    if (idInput) idInput.readOnly = Boolean(docToEdit);
    setVal("title", docToEdit ? docToEdit.title : "");
    setVal("category", docToEdit ? docToEdit.category : "spec");
    setVal("status", docToEdit ? docToEdit.status : "active");
    setVal("summary", docToEdit ? docToEdit.summary : "");
    setVal("tags", docToEdit ? (docToEdit.tags || []).join(", ") : "");
    setVal("body", docToEdit ? docToEdit.body : "");
    setVal("expectedUpdatedAt", docToEdit ? docToEdit.updatedAt : "");
    modal.hidden = false;
  };
  const closeModal = () => { if (modal) modal.hidden = true; };

  // Refresh from /api/atlas
  const liveBadge = document.querySelector("[data-viewer-live]");
  const indexStatus = document.querySelector("[data-atlas-index-status]");
  const updatedAtEl = document.querySelector("[data-atlas-updated-at]");
  const setLive = (text, liveState) => {
    if (liveBadge) { liveBadge.textContent = text; liveBadge.setAttribute("data-state", liveState); }
    if (indexStatus) {
      indexStatus.textContent = liveState === "error" ? "監視停止" : "索引は最新";
      indexStatus.setAttribute("data-state", liveState === "error" ? "error" : "ok");
    }
  };
  const stampUpdated = () => {
    if (!updatedAtEl) return;
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    updatedAtEl.textContent = "更新 " + pad(now.getHours()) + ":" + pad(now.getMinutes()) + ":" + pad(now.getSeconds());
  };

  let refreshing = false;
  let pendingRefresh = false;
  const refreshAtlas = async (selectAfterId) => {
    if (refreshing) { pendingRefresh = true; return; }
    refreshing = true;
    try {
      const response = await fetch(apiUrl("/atlas"), { cache: "no-store", headers: { accept: "application/json" } });
      if (!response.ok) throw new Error("HTTP " + response.status);
      snapshot = await response.json();
      if (selectAfterId) {
        state.selectedDocId = selectAfterId;
        const linked = getEntityForDoc(selectAfterId);
        state.selectedEntity = linked ? linked.name : null;
        state.entityExplicit = false;
        state.pinned = true;
      }
      ensureValidSelection();
      const alertBox = document.querySelector("[data-viewer-alert]");
      if (alertBox) {
        const warnings = snapshot.warnings || [];
        if (warnings.length === 0) {
          alertBox.innerHTML = "";
        } else {
          const noun = warnings.length === 1 ? "file was" : "files were";
          const items = warnings.map((w) => {
            const details = w.issues && w.issues.length > 0
              ? " (" + w.issues.map((i) => "<code>" + esc(i.path) + "</code>: " + esc(i.message)).join("; ") + ")"
              : "";
            return "<li><code>" + esc(w.file) + "</code> — " + esc(w.message) + details + "</li>";
          }).join("");
          alertBox.innerHTML = '<div class="viewer-alert viewer-warning" role="alert"><p><strong>warning</strong> ' + warnings.length + " " + noun + " skipped while loading documents.</p><ul>" + items + "</ul></div>";
        }
      }
      renderIndexContent();
      renderCanvasContent();
      renderDocsArticles();
      applyModeUi();
      applyAll();
      if (selectAfterId) syncUrl(true);
      stampUpdated();
      setLive("Live", "on");
    } catch {
      setLive("更新失敗", "error");
    } finally {
      refreshing = false;
      if (pendingRefresh) { pendingRefresh = false; refreshAtlas(); }
    }
  };

  // Drag state for ER nodes
  let drag = null;
  let suppressEntityClickName = null;
  document.addEventListener("pointerdown", (event) => {
    const node = closest(event.target, "[data-atlas-entity]");
    if (!node || event.button > 0) return;
    const name = node.getAttribute("data-atlas-entity");
    const entity = getEntity(name);
    if (!entity) return;
    const pos = getPosition(entity);
    drag = { name, node, startX: event.clientX, startY: event.clientY, origX: pos.x, origY: pos.y, moved: false };
  });
  document.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const scale = state.zoomScale || 1;
    const dx = (event.clientX - drag.startX) / scale;
    const dy = (event.clientY - drag.startY) / scale;
    if (!drag.moved && Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) < 4) return;
    drag.moved = true;
    const nextX = Math.max(12, Math.round(drag.origX + dx));
    const nextY = Math.max(12, Math.round(drag.origY + dy));
    state.positions.set(drag.name, { x: nextX, y: nextY });
    drag.node.style.left = nextX + "px";
    drag.node.style.top = nextY + "px";
    const svg = document.querySelector("[data-atlas-edges]");
    if (svg) svg.innerHTML = buildEdgesSvg();
    applyHoverAndCanvasHighlight();
  });
  document.addEventListener("pointerup", () => {
    if (drag && drag.moved) {
      const draggedName = drag.name;
      suppressEntityClickName = draggedName;
      if (typeof setTimeout === "function") {
        setTimeout(() => {
          if (suppressEntityClickName === draggedName) suppressEntityClickName = null;
        }, 0);
      }
    }
    drag = null;
  });

  // Hover & Focus events for ER nodes (highlight lines & neighbors only)
  document.addEventListener("mouseover", (event) => {
    const node = closest(event.target, "[data-atlas-entity]");
    if (!node) return;
    const name = node.getAttribute("data-atlas-entity");
    if (state.hoveredEntity === name) return;
    state.hoveredEntity = name;
    applyHoverAndCanvasHighlight();
  });
  document.addEventListener("mouseout", (event) => {
    const node = closest(event.target, "[data-atlas-entity]");
    if (!node) return;
    const relatedNode = closest(event.relatedTarget, "[data-atlas-entity]");
    if (relatedNode === node) return;
    state.hoveredEntity = null;
    applyHoverAndCanvasHighlight();
  });
  document.addEventListener("focusin", (event) => {
    const node = closest(event.target, "[data-atlas-entity]");
    if (!node) return;
    state.hoveredEntity = node.getAttribute("data-atlas-entity");
    applyHoverAndCanvasHighlight();
  });

  // Search & filter inputs
  document.addEventListener("input", (event) => {
    const target = event.target;
    if (target && typeof target.matches === "function" && target.matches("[data-cm-search]")) {
      state.q = target.value || "";
      applyLeftPane();
      applyHoverAndCanvasHighlight();
    }
  });
  document.addEventListener("change", (event) => {
    const target = event.target;
    if (target && typeof target.matches === "function" && target.matches('[data-cm-filter="category"]')) {
      state.category = target.value || "";
      applyLeftPane();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      const menu = document.querySelector("[data-atlas-project-menu]");
      if (menu && menu.open) menu.open = false;
      closeMermaidModal();
    }
  });

  // Click delegation
  document.addEventListener("click", (event) => {
    const openMenu = document.querySelector("[data-atlas-project-menu]");
    if (openMenu && openMenu.open && !closest(event.target, "[data-atlas-project-menu]")) {
      openMenu.open = false;
    }
    const canvasKindBtn = closest(event.target, "button[data-atlas-canvas-kind]");
    if (canvasKindBtn) {
      state.canvasKind = canvasKindBtn.getAttribute("data-atlas-canvas-kind") || "er";
      applyCanvasKindUi();
      applyCanvasFit();
      renderVisibleMermaid(false);
      return;
    }
    const mmdSelectBtn = closest(event.target, "[data-atlas-mermaid-select]");
    if (mmdSelectBtn) {
      const idx = Number(mmdSelectBtn.getAttribute("data-atlas-mermaid-select"));
      if (!Number.isNaN(idx) && idx >= 0) {
        state.selectedMermaidIdx = idx;
        applyCanvasKindUi();
        renderVisibleMermaid(false);
      }
      return;
    }
    const mmdCanvasBtn = closest(event.target, "[data-cm-mermaid-canvas]");
    if (mmdCanvasBtn) {
      const figure = closest(mmdCanvasBtn, "[data-cm-mermaid]");
      const activeArticle = Array.from(document.querySelectorAll("[data-cm-doc]")).find(
        (el) => el.getAttribute("data-cm-doc") === activePreviewDocId(),
      );
      const idx = activeArticle && figure ? Array.from(activeArticle.querySelectorAll("[data-cm-mermaid]")).indexOf(figure) : 0;
      state.selectedMermaidIdx = Math.max(0, idx);
      state.canvasKind = "mermaid";
      applyCanvasKindUi();
      renderVisibleMermaid(false);
      return;
    }
    const mmdExpandBtn = closest(event.target, "[data-cm-mermaid-expand]");
    if (mmdExpandBtn) {
      const figure = closest(mmdExpandBtn, "[data-cm-mermaid]");
      if (figure) openMermaidModal(figure);
      return;
    }
    const mmdSourceToggle = closest(event.target, "[data-cm-mermaid-source-toggle]");
    if (mmdSourceToggle) {
      const figure = closest(mmdSourceToggle, "[data-cm-mermaid]");
      const sourcePre = figure ? figure.querySelector("[data-cm-mermaid-source]") : null;
      if (sourcePre) {
        const nextOpen = mmdSourceToggle.getAttribute("aria-pressed") !== "true";
        mmdSourceToggle.setAttribute("aria-pressed", String(nextOpen));
        sourcePre.hidden = !nextOpen;
      }
      return;
    }
    const mmdCloseBtn = closest(event.target, "[data-atlas-close-mermaid-modal]");
    if (mmdCloseBtn) {
      closeMermaidModal();
      return;
    }
    const mmdZoomBtn = closest(event.target, "[data-atlas-mermaid-zoom]");
    if (mmdZoomBtn) {
      const action = mmdZoomBtn.getAttribute("data-atlas-mermaid-zoom");
      if (action === "in") state.mermaidZoom = Math.min(2.5, state.mermaidZoom + 0.25);
      else if (action === "out") state.mermaidZoom = Math.max(0.5, state.mermaidZoom - 0.25);
      else state.mermaidZoom = 1;
      applyMermaidModalZoom();
      return;
    }
    const erNode = closest(event.target, "[data-atlas-entity]");
    if (erNode) {
      const entityName = erNode.getAttribute("data-atlas-entity");
      if (suppressEntityClickName === entityName) {
        suppressEntityClickName = null;
        return;
      }
      const docId = erNode.getAttribute("data-atlas-doc");
      const narrow = typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth <= 1040;
      if (docId) selectDoc(docId, { entity: entityName, ...(narrow ? { tab: "er" } : {}) });
      return;
    }
    const indexBtn = closest(event.target, "[data-cm-select]");
    if (indexBtn) {
      if (!isPlainLeftClick(event)) return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      selectDoc(indexBtn.getAttribute("data-cm-select"), { tab: "spec", push: true });
      return;
    }
    const drawerToggle = closest(event.target, "[data-atlas-toggle-drawer]");
    if (drawerToggle) {
      state.drawerOpen = !state.drawerOpen;
      applyDrawerUi();
      return;
    }
    const drawerClose = closest(event.target, "[data-atlas-close-drawer]");
    if (drawerClose) {
      state.drawerOpen = false;
      applyDrawerUi();
      return;
    }
    const fitBtn = closest(event.target, "[data-atlas-toggle-fit]");
    if (fitBtn) {
      state.fitZoom = !state.fitZoom;
      applyCanvasFit();
      return;
    }
    const scopeBtn = closest(event.target, "[data-atlas-scope]");
    if (scopeBtn) {
      state.scope = scopeBtn.getAttribute("data-atlas-scope") || "all";
      applyLeftPane();
      return;
    }
    const modeBtn = closest(event.target, "button[data-atlas-mode]");
    if (modeBtn) {
      state.mode = modeBtn.getAttribute("data-atlas-mode") || "context";
      applyModeUi();
      applyHoverAndCanvasHighlight();
      syncUrl();
      return;
    }
    const tabBtn = closest(event.target, "button[data-atlas-tab]");
    if (tabBtn) {
      state.tab = tabBtn.getAttribute("data-atlas-tab") || "spec";
      applyRightPane();
      renderVisibleMermaid(false);
      syncUrl();
      return;
    }
    const diagSummary = closest(event.target, "[data-atlas-diag-summary]");
    if (diagSummary) {
      state.tab = "diagnostics";
      applyRightPane();
      syncUrl();
      return;
    }
    const wikiLink = closest(event.target, "a[data-cm-doc-link]");
    if (wikiLink) {
      if (!isPlainLeftClick(event)) return;
      const docId = wikiLink.getAttribute("data-cm-doc-link");
      if (docId && getDocItem(docId)) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        selectDoc(docId, { tab: "spec", push: true });
      }
      return;
    }
    const backlinkBtn = closest(event.target, "[data-atlas-backlink-doc]");
    if (backlinkBtn) {
      const sourceDocId = backlinkBtn.getAttribute("data-atlas-backlink-doc");
      const targetDocId = backlinkBtn.getAttribute("data-atlas-backlink-target");
      state.rawMode = false;
      selectDoc(sourceDocId, { tab: "spec" });
      if (sourceDocId && targetDocId) {
        const article = Array.from(document.querySelectorAll("[data-cm-doc]")).find(
          (el) => el.getAttribute("data-cm-doc") === sourceDocId,
        );
        const refLink = article
          ? Array.from(article.querySelectorAll("a[data-cm-doc-link]")).find(
              (el) => el.getAttribute("data-cm-doc-link") === targetDocId,
            )
          : null;
        if (refLink) {
          if (typeof refLink.scrollIntoView === "function") refLink.scrollIntoView({ behavior: "smooth", block: "center" });
          toggleClass(refLink, "is-jump-highlight", true);
          if (typeof setTimeout === "function") setTimeout(() => toggleClass(refLink, "is-jump-highlight", false), 1800);
        }
      }
      return;
    }
    const diagDocBtn = closest(event.target, "[data-atlas-diag-doc]");
    if (diagDocBtn) {
      selectDoc(diagDocBtn.getAttribute("data-atlas-diag-doc"), { tab: "spec" });
      return;
    }
    const rawToggle = closest(event.target, "[data-atlas-toggle-raw]");
    if (rawToggle) {
      if (state.tab !== "spec") {
        state.tab = "spec";
        state.rawMode = true;
      } else {
        state.rawMode = !state.rawMode;
      }
      applyRightPane();
      renderVisibleMermaid(false);
      syncUrl();
      return;
    }
    const unpinBtn = closest(event.target, "[data-atlas-unpin]");
    if (unpinBtn) {
      state.pinned = false;
      state.selectedEntity = null;
      state.entityExplicit = false;
      applyRightPane();
      applyHoverAndCanvasHighlight();
      syncUrl(false);
      return;
    }
    const focusBtn = closest(event.target, "[data-atlas-focus-entity]");
    if (focusBtn) {
      const item = getDocItem(activePreviewDocId());
      const linked = item ? getEntityForDoc(item.document.id) : null;
      if (linked) focusEntity(linked.name);
      return;
    }
    const resetBtn = closest(event.target, "[data-atlas-reset-layout]");
    if (resetBtn) {
      state.positions.clear();
      renderCanvasContent();
      applyHoverAndCanvasHighlight();
      return;
    }
    const refreshBtn = closest(event.target, "[data-atlas-refresh]");
    if (refreshBtn) {
      refreshAtlas();
      return;
    }
    const syncBtn = closest(event.target, "[data-atlas-sync-project]");
    if (syncBtn && state.projectId) {
      const originalText = syncBtn.textContent;
      syncBtn.disabled = true;
      syncBtn.textContent = "同期中…";
      setLive("同期中…", "off");
      fetch("/api/projects/" + encodeURIComponent(state.projectId) + "/sync", {
        method: "POST",
        headers: { accept: "application/json" },
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const msg = data && data.error ? data.error.message : "同期に失敗しました。";
            const alertBox = document.querySelector("[data-viewer-alert]");
            if (alertBox) alertBox.innerHTML = '<div class="viewer-alert" role="alert"><p><strong>sync</strong> ' + esc(msg) + "</p></div>";
            setLive("同期失敗", "error");
            return;
          }
          await refreshAtlas();
        })
        .catch(() => setLive("同期失敗", "error"))
        .finally(() => {
          syncBtn.disabled = false;
          syncBtn.textContent = originalText || "同期";
        });
      return;
    }
    const openAddBtn = closest(event.target, "[data-atlas-open-modal]");
    if (openAddBtn) {
      openModal(null);
      return;
    }
    const editBtn = closest(event.target, "[data-atlas-edit-doc]");
    if (editBtn) {
      const item = getDocItem(activePreviewDocId());
      if (item) openModal(item.document);
      return;
    }
    const closeBtn = closest(event.target, "[data-atlas-close-modal]");
    if (closeBtn) {
      closeModal();
      return;
    }
    const insertErBtn = closest(event.target, "[data-atlas-insert-er]");
    if (insertErBtn && form) {
      const bodyEl = form.querySelector('[name="body"]');
      if (bodyEl) {
        const tpl = '\\n\\n\`\`\`er\\n{"name":"NewEntity","kind":"table","logicalName":"新規エンティティ","summary":"概要","fields":[{"name":"id","logicalName":"ID","type":"varchar(80)","key":"pk","nullable":false,"description":"主キー"}],"relations":[]}\\n\`\`\`';
        bodyEl.value = (bodyEl.value || "") + tpl;
      }
      return;
    }
    const insertMermaidBtn = closest(event.target, "[data-atlas-insert-mermaid]");
    if (insertMermaidBtn && form) {
      const bodyEl = form.querySelector('[name="body"]');
      if (bodyEl) {
        const tpl = '\\n\\n\`\`\`mermaid\\nflowchart LR\\n  User((利用者))\\n  subgraph System[対象システム]\\n    UC1([仕様を閲覧する])\\n    UC2([図表を更新する])\\n  end\\n  User --> UC1\\n  UC1 --> UC2\\n\`\`\`';
        bodyEl.value = (bodyEl.value || "") + tpl;
      }
      return;
    }
    const tocLink = closest(event.target, "a[data-cm-toc]");
    if (tocLink) {
      const heading = document.getElementById((tocLink.getAttribute("href") || "").slice(1));
      if (heading) {
        event.preventDefault();
        heading.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  });

  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (modalError) { modalError.hidden = true; modalError.textContent = ""; }
      const getVal = (name) => { const el = form.querySelector('[name="' + name + '"]'); return el ? el.value : ""; };
      const tagsRaw = getVal("tags").split(",").map((t) => t.trim()).filter(Boolean);
      const bodyPayload = {
        id: getVal("id").trim(),
        title: getVal("title").trim(),
        category: getVal("category"),
        status: getVal("status"),
        summary: getVal("summary"),
        tags: tagsRaw,
        body: getVal("body"),
      };
      const expected = getVal("expectedUpdatedAt").trim();
      if (state.modalEditId && expected) bodyPayload.expectedUpdatedAt = expected;
      try {
        const res = await fetch(apiUrl("/documents"), {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(bodyPayload),
        });
        const data = await res.json();
        if (!res.ok) {
          const msg = data && data.error ? data.error.message : "保存に失敗しました。";
          if (modalError) { modalError.textContent = msg; modalError.hidden = false; }
          return;
        }
        closeModal();
        await refreshAtlas(data.document ? data.document.id : bodyPayload.id);
      } catch (error) {
        if (modalError) { modalError.textContent = String(error); modalError.hidden = false; }
      }
    });
  }

  // Initial sync
  applyModeUi();
  applyAll();
  stampUpdated();
  const mermaidScriptEl = document.querySelector("[data-atlas-mermaid-script]");
  if (mermaidScriptEl && typeof mermaidScriptEl.addEventListener === "function") {
    mermaidScriptEl.addEventListener("load", () => renderVisibleMermaid(true));
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("load", () => renderVisibleMermaid(false));
    window.addEventListener("resize", applyCanvasFit);
    window.addEventListener("popstate", () => {
      const next = parseRouteLocation();
      if (next.projectId && state.projectId && next.projectId !== state.projectId) {
        location.reload();
        return;
      }
      const nextParams = next.params;
      state.mode = validMode(nextParams.get("mode")) || "context";
      state.tab = validTab(nextParams.get("tab")) || "spec";
      state.selectedDocId = next.docId || nextParams.get("doc") || (snapshot.documents[0] ? snapshot.documents[0].document.id : null);
      const nextEntity = nextParams.get("entity");
      state.selectedEntity = nextEntity || (state.selectedDocId && getEntityForDoc(state.selectedDocId) ? getEntityForDoc(state.selectedDocId).name : null);
      state.entityExplicit = Boolean(nextEntity);
      state.pinned = Boolean(next.docId || nextParams.get("doc") || nextEntity);
      ensureValidSelection();
      applyModeUi();
      applyAll();
    });
  }
  if (!state.fitZoom && state.selectedEntity) {
    const initialNode = Array.from(document.querySelectorAll("[data-atlas-entity]")).find(
      (el) => el.getAttribute("data-atlas-entity") === state.selectedEntity,
    );
    if (initialNode && typeof initialNode.scrollIntoView === "function") {
      initialNode.scrollIntoView({ block: "center", inline: "center" });
    }
  }

  // SSE live refresh (scoped strictly to this project)
  if (typeof EventSource === "undefined") {
    setLive("Live不可", "off");
    return;
  }
  let connectedBefore = false;
  const events = new EventSource(apiUrl("/events"));
  events.addEventListener("ready", (event) => {
    let watching = true;
    try { watching = JSON.parse(event.data || "{}").watching !== false; } catch {}
    if (!watching) {
      setLive("監視停止", "error");
    } else {
      setLive("Live", "on");
      if (connectedBefore) refreshAtlas();
    }
    connectedBefore = true;
  });
  events.addEventListener("watcher_error", () => setLive("監視停止", "error"));
  events.addEventListener("error", () => setLive("再接続中…", "off"));
  events.addEventListener("change", (event) => {
    try {
      const payload = JSON.parse(event.data || "{}");
      if (payload.projectId && state.projectId && payload.projectId !== state.projectId) return;
    } catch {}
    refreshAtlas();
  });
})();
`.trim();
