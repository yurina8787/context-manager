# context-manager (Context Atlas)

Markdown context and ER atlas for coding agents, with Ports & Adapters boundaries, zero extra runtime dependencies, and T3 Code viewing via the Preview panel, MCP, and inline `html_render`.

## Features

- **Context Atlas live viewer (`serve`)**
  - **Responsive layout for T3 Preview panels**: on narrow vertical panels (`<= 1040px`), switches to a stacked layout (fit-to-width ER canvas on top, detail tabs below, slide-over `索引` drawer). On wide screens (`> 1040px`), displays all three panes side by side.
  - **`dynamic-er` canvas**: deterministic layered ER diagram parsed from fenced ` ```er ` JSON blocks with bidirectional edge separation, `コンテキスト` / `論理` / `物理` view modes, `全体` / `100%` zoom toggle, and drag-to-reposition. Hovering a table highlights its connected edges and neighbor tables without covering the diagram. Clicking a table selects it, displays full fields and relations (`ER詳細` tab in vertical panels, bottom dock on wide screens), and syncs URL query parameters.
  - **Context index**: grouped by `仕様` (`spec`), `Skills` (`skill`), `決定` (`decision`), and `設計・ガイド` (`architecture` / `guide` / `reference` / `note`), with `すべて` / `ERと接続` scope filter, category filter, and live index/orphan status bar.
  - **Detail panel**: `ER詳細` (mode-aware field table and relation list), `仕様` (safe Markdown with `[!DECIDED]` / `[!NOTE]` / `[!WARNING]` callouts, collapsible `er` JSON blocks, clickable `[[doc-id]]` wiki links, and `</>` raw Markdown toggle), `バックリンク` (reverse lookup from wiki links and ER relations/FKs), `検査` (orphan docs, broken wiki links, broken ER relations, skipped/invalid files), `ER要素と開く` focus button, and `+ 仕様を追加` / `編集` modal (`POST /api/documents`).
- **Inline T3 `html_render` view (`context_render_t3_view`)**: self-contained page using T3 CSS variables, with an interactive ER SVG diagram when ER blocks are present.
- **Graph inspection for agents (`context_get_atlas`)**: read-only MCP tool returning entities, edges, backlinks, diagnostics, and `/?doc=<id>&entity=<name>` Preview paths.

## Architecture

`scripts/check-boundaries.mjs` enforces every layer rule and rejects circular imports:

| Layer | Allowed imports | Role |
| --- | --- | --- |
| `src/domain` | `src/domain` only | Branded types, ER & wiki-link extractors, `buildContextAtlas` layout/backlink/diagnostics graph (`graph.ts`), safe Markdown renderer, search ranking, T3 HTML renderer |
| `src/contracts` | `zod`, `src/domain` | Boundary parsing schemas for IDs, tags, queries, upserts, and view/atlas requests |
| `src/app` | `src/domain`, `src/contracts` | Typed `ContextService` use cases (`listDocuments`, `getDocument`, `getDocumentView`, `upsertDocument`, `deleteDocument`, `getAtlas`, `renderT3View`) |
| `src/adapters` | Inner layers + Node/SDK | `fs` (one `<id>.md` per document, atomic rename, per-id lock, partial-failure warnings), `memory`, `mcp`, `http` Context Atlas live viewer, `cli` |

## Quick start (first-time install)

### Option A: Let your agent install everything (recommended)

Point your agent at [skills/install-context-atlas/SKILL.md](skills/install-context-atlas/SKILL.md) (or invoke `$install-context-atlas` once installed). It checks Node `>=24`, runs `npm install && npm run check`, installs the bundled skills, registers the `context-manager` MCP server via `t3_mcp_server_update`, and verifies live stdio startup.

### Option B: Manual CLI install

```sh
npm install
npm run check
npm run install:skills
```

`npm run install:skills` links [skills/context-atlas/SKILL.md](skills/context-atlas/SKILL.md) and [skills/install-context-atlas/SKILL.md](skills/install-context-atlas/SKILL.md) into `~/.agents/skills/` and any detected `~/.claude/skills`, `~/.codex/skills`, and T3 Antigravity skill folders (pass `-- --copy` to copy instead of symlinking, or `-- --dry-run` to preview).

Run against the bundled sample Context Atlas documents in `docs/context`:

```sh
node dist/adapters/cli/main.js list
node dist/adapters/cli/main.js render-html --out /tmp/context-view.html
node dist/adapters/cli/main.js serve --port 4173
```

## T3 Code setup

### 1. Context Atlas in T3 Preview panel (auto-started via MCP or manual `serve`)

**Zero-setup via MCP (recommended):** When `context-manager` is registered as a T3 Code MCP server, calling `context_get_atlas` automatically starts a loopback Context Atlas viewer on an ephemeral port (isolated per project, closed automatically when the session ends) and returns `viewer: { port, url, path, fullUrl }`. The agent passes `{ target: { kind: "environment-port", port: viewer.port, path: viewer.path } }` directly to T3 `preview_open` with no manual `serve` command.

**Manual start (optional):**

```sh
node <repo>/dist/adapters/cli/main.js serve --dir ./docs/context --port 4173
```

Open the Preview panel in T3 Code (`Ctrl + Shift + J` on Linux/Windows, `Cmd + Shift + J` on Mac) and navigate to:

- `http://127.0.0.1:4173/`
- Deep link to a document, ER entity, view mode, or tab:
  `http://127.0.0.1:4173/?doc=context-document-spec&entity=ContextDocument&mode=context&tab=er`
  (`mode`: `context` | `logical` | `physical`, `tab`: `er` | `spec` | `backlinks` | `diagnostics`)

To launch with one click from T3 Code, add the `serve` command above under the project's **Scripts** settings.

Security: binds to `127.0.0.1` only, validates localhost `Host`, sets a strict CSP, and on `POST /api/documents` enforces same-origin localhost `Origin`, `application/json` `Content-Type`, body size cap (`BODY_MAX_LENGTH + 32768`), and single-boundary Zod validation.

### 2. MCP server and inline `html_render`

Register the stdio MCP server in T3 Code via `t3_mcp_server_update` (use an absolute Node >=24 path if Node is managed by nvm):

```json
{
  "command": "node",
  "args": ["<repo>/dist/adapters/cli/main.js", "mcp"]
}
```

When `--dir` is omitted, the server reads `./docs/context` in the current project workspace (or `$CONTEXT_MANAGER_DIR`).

Exposed MCP tools:

- `context_list_documents`
- `context_get_document`
- `context_get_atlas` (returns ER entities, edges, backlinks, diagnostics, and `/?doc=...&entity=...` paths)
- `context_upsert_document`
- `context_delete_document`
- `context_render_t3_view` (returns `{ title, documentCount, selectedId, html, warnings }` for `html_preview` and `html_render`)

## Verification

```sh
npm run check
```

`npm run check` runs `tsc --noEmit`, `node scripts/check-boundaries.mjs`, `vitest run`, and `tsc -p tsconfig.build.json`.
