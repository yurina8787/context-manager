# context-manager

Markdown context documents for coding agents, with Ports & Adapters boundaries and T3 Code document viewing via MCP, `html_render`, and a live local viewer.

## Architecture

Each layer has one job, enforced automatically by `scripts/check-boundaries.mjs`:

| Layer | Allowed imports | Role |
| --- | --- | --- |
| `src/domain` | `src/domain` only | Branded types, Result/DomainError unions, Markdown parser/sanitizer, search ranking, T3 HTML renderer |
| `src/contracts` | `zod`, `src/domain` | Boundary parsing schemas for IDs, tags, queries, upserts, and view requests |
| `src/app` | `src/domain`, `src/contracts` | Typed `ContextService` use cases (idempotent upsert, atomic optimistic concurrency, document & T3 view assembly) |
| `src/adapters` | Inner layers + Node/SDK | `fs` (one `<id>.md` per document, atomic rename, per-id lock, partial-failure warnings), `memory`, `mcp`, `http` live viewer, `cli` |

`FileDocumentRepository` stores one document per Markdown file with YAML frontmatter rather than sharing one JSON state file, serializes per-id writes so `expectedUpdatedAt` checks are race-free, and returns non-fatal `warnings` for invalid filenames or corrupted `.md` files while still serving all valid documents. Adapters parse external input once at the boundary and pass validated domain/contract types into `ContextService`.

## Quick start

```sh
npm install
npm run check
```

Run against the bundled sample documents in `docs/context`:

```sh
node dist/adapters/cli/main.js list
node dist/adapters/cli/main.js render-html --out /tmp/context-view.html
node dist/adapters/cli/main.js serve --port 4173
```

## T3 Code setup

### 1. Inline thread view (MCP + `html_render`)

Register the stdio MCP server in T3 Code via `t3_mcp_server_update`:

```json
{
  "command": "node",
  "args": ["<repo>/dist/adapters/cli/main.js", "mcp", "--dir", "/path/to/docs/context"]
}
```

Exposed MCP tools:

- `context_list_documents` (returns `{ items, total, facets, warnings }`)
- `context_get_document`
- `context_upsert_document`
- `context_delete_document`
- `context_render_t3_view` (returns `{ title, documentCount, selectedId, html, warnings }` for `html_preview` and `html_render`)

### 2. Live local viewer (`serve` + `preview_*`)

Run `node dist/adapters/cli/main.js serve --port 4173` and open `http://127.0.0.1:4173/`. The viewer binds to `127.0.0.1`, validates the `Host` header, sends a strict CSP, and reloads cleanly via `/api/events` (SSE) when files change.

## Verification

```sh
npm run check
```

`npm run check` runs `tsc --noEmit`, `node scripts/check-boundaries.mjs`, `vitest run`, and `tsc -p tsconfig.build.json`.
