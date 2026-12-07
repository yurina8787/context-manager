# context-manager

Markdown context documents for coding agents, with Ports & Adapters boundaries and T3 Code document viewing via MCP, `html_render`, and a live local viewer.

## Architecture

Each layer has one job, enforced automatically by `scripts/check-boundaries.mjs`:

| Layer | Allowed imports | Role |
| --- | --- | --- |
| `src/domain` | `src/domain` only | Branded types, Result/DomainError unions, Markdown parser/sanitizer, search ranking, T3 HTML renderer |
| `src/contracts` | `zod`, `src/domain` | Boundary parsing schemas for IDs, tags, queries, upserts, and view requests |
| `src/app` | `src/domain`, `src/contracts` | `ContextService` use cases (idempotent upsert, optimistic concurrency, view assembly) |
| `src/adapters` | Inner layers + Node/SDK | `fs` (one `<id>.md` per document, atomic rename), `memory`, `mcp`, `http` live viewer, `cli` |

`FileDocumentRepository` stores one document per Markdown file with YAML frontmatter rather than sharing one JSON state file, so concurrent edits to different documents never collide.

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
  "args": ["/home/neko/storage/t3/context-manager/dist/adapters/cli/main.js", "mcp", "--dir", "/path/to/docs/context"]
}
```

Exposed MCP tools:

- `context_list_documents`
- `context_get_document`
- `context_upsert_document`
- `context_delete_document`
- `context_render_t3_view` (returns `{ title, documentCount, selectedId, html }` for `html_preview` and `html_render`)

### 2. Live local viewer (`serve` + `preview_*`)

Run `node dist/adapters/cli/main.js serve --port 4173` and open `http://127.0.0.1:4173/`. The viewer binds to `127.0.0.1`, validates the `Host` header, sends a strict CSP, and reloads cleanly via `/api/events` (SSE) when files change.

## Verification

```sh
npm run check
```

`npm run check` runs `tsc --noEmit`, `node scripts/check-boundaries.mjs`, `vitest run`, and `tsc -p tsconfig.build.json`.
