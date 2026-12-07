# context-manager (Context Atlas)

Markdown context & ER atlas for coding agents, with strict Ports & Adapters boundaries, zero extra runtime dependencies, and T3 Code viewing via MCP, inline `html_render`, and a 3-pane local live viewer.

## Features

- **3-pane Context Atlas viewer (`serve`)**:
  - **Left index**: grouped by `仕様` (`spec`), `Skills` (`skill`), `決定` (`decision`), and `設計・ガイド` (`architecture` / `guide` / `reference` / `note`), with `すべて` / `ERと接続` scope filter, category filter, and live index/orphan status bar.
  - **Center `dynamic-er` canvas**: deterministic layered ER diagram parsed from fenced ` ```er ` JSON blocks; **hovering** any table immediately highlights connected edges & neighbors and reveals a mode-aware (`コンテキスト` / `論理` / `物理`) detail dock with full fields, relations, and linked doc summary; clicking pins selection and syncs URL query params; cards can be dragged smoothly and reset.
  - **Right detail panel**: `仕様` (safe rendered Markdown with `[!DECIDED]` / `[!NOTE]` / `[!WARNING]` callouts, clickable `[[doc-id]]` wiki links, and `</>` raw Markdown toggle), `バックリンク` (reverse lookup from wiki links + ER relations/FKs), `検査` (orphan docs, broken wiki links, broken ER relations, skipped/invalid files), plus `ER要素と開く` focus button and `+ 仕様を追加` / edit modal (`POST /api/documents`).
- **Inline T3 `html_render` view (`context_render_t3_view`)**: self-contained page using only T3 CSS variables, including a compact interactive ER SVG diagram + hover detail card whenever ER blocks are present.
- **Graph inspection for agents (`context_get_atlas`)**: read-only MCP tool returning entities, edges, backlinks, diagnostics, and suggested Preview URLs (`/?doc=<id>&entity=<name>`).

## Architecture

Each layer has one job, enforced automatically by `scripts/check-boundaries.mjs`:

| Layer | Allowed imports | Role |
| --- | --- | --- |
| `src/domain` | `src/domain` only | Branded types, ER & wiki-link extractors, `buildContextAtlas` layout/backlink/diagnostics graph (`graph.ts`), safe Markdown renderer, search ranking, T3 HTML renderer |
| `src/contracts` | `zod`, `src/domain` | Boundary parsing schemas for IDs, tags, queries, upserts, and view/atlas requests |
| `src/app` | `src/domain`, `src/contracts` | Typed `ContextService` use cases (`listDocuments`, `getDocument`, `getDocumentView`, `upsertDocument`, `deleteDocument`, `getAtlas`, `renderT3View`) |
| `src/adapters` | Inner layers + Node/SDK | `fs` (one `<id>.md` per document, atomic rename, per-id lock, partial-failure warnings), `memory`, `mcp`, `http` Context Atlas live viewer, `cli` |

## Quick start

```sh
npm install
npm run check
```

Run against the bundled sample Context Atlas documents in `docs/context`:

```sh
node dist/adapters/cli/main.js list
node dist/adapters/cli/main.js render-html --out /tmp/context-view.html
node dist/adapters/cli/main.js serve --port 4173
```

## T3 Code setup

### 1. Live 3-pane Context Atlas in T3 Preview (`serve` + `preview_*`)

Start `node dist/adapters/cli/main.js serve --port 4173` and open:

- `http://127.0.0.1:4173/`
- Deep link to a specific document, ER entity, view mode, or tab:
  `http://127.0.0.1:4173/?doc=context-document-spec&entity=ContextDocument&mode=physical&tab=spec`

Security: binds to `127.0.0.1` only, enforces localhost `Host` checks, strict CSP, and for `POST /api/documents` enforces same-origin localhost `Origin`, `application/json` `Content-Type`, body size cap (`BODY_MAX_LENGTH + 32768`), and single-boundary Zod validation.

### 2. Inline thread view & agent inspection (MCP + `html_render`)

Register the stdio MCP server in T3 Code via `t3_mcp_server_update`:

```json
{
  "command": "node",
  "args": ["<repo>/dist/adapters/cli/main.js", "mcp", "--dir", "/path/to/docs/context"]
}
```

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
