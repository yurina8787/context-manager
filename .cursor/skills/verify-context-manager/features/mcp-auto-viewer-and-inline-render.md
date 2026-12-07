# MCP Auto-Viewer and Inline T3 Render

Running `node dist/adapters/cli/main.js mcp --dir <dataDir>` exposes 6 stdio MCP tools (`context_list_documents`, `context_get_document`, `context_upsert_document`, `context_delete_document`, `context_render_t3_view`, `context_get_atlas`). Calling `context_get_atlas` automatically starts an ephemeral loopback HTTP viewer on `127.0.0.1:<port>` with zero manual server startup, reuses the same port on subsequent calls, and shuts down the viewer cleanly when the stdio MCP client disconnects. `context_render_t3_view` returns a self-contained interactive HTML page ready for inline T3 rendering.

## Sub-features

- `tools/list` advertises all 6 `context_*` tools with valid input schemas.
- `context_list_documents` returns all seeded documents (`7` from `./docs/context`).
- `context_get_atlas` starts a loopback Context Atlas server on demand, returns `viewer: { port, url, path, fullUrl }`, and `GET <viewer.url>/api/health` responds `200`.
- A second `context_get_atlas` call reuses the exact same `viewer.port` (no port leak).
- `context_render_t3_view` returns self-contained HTML containing `<!doctype html>` and interactive controls without starting or needing a server.
- `context_upsert_document` -> `context_get_document` -> `context_delete_document` round-trips cleanly against the disposable `dataDir`.
- Closing the MCP stdio connection automatically stops the ephemeral viewer process so `<viewer.url>/api/health` becomes unreachable.

## How to get to it (user POV)

An agent running in T3 Code calls `context_get_atlas` on the registered `context-manager` MCP server, receives `viewer.fullUrl`, and opens it in T3 Code's Preview panel (`preview_open`), or calls `context_render_t3_view` for a standalone HTML snapshot.

## Driving it with verify-driver

Preconditions: See [Baseline preconditions](./README.md#baseline-preconditions). Run with a live `$RUN_ID` seeded from `./docs/context` (the `mcp` subcommand spawns its own isolated stdio `mcp` child pointed at our run's disposable `dataDir` and leaves our `serve` instance untouched).

- **Exercise all 6 stdio MCP tools, auto-viewer startup, port reuse, HTML output, CRUD round-trip, and shutdown-on-disconnect:**
  ```sh
  node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs mcp \
    --run-id "$RUN_ID" \
    --name "mcp-e2e" \
    --entity "AtlasGraph"
  ```
  Observable results in `.verify-artifacts/$RUN_ID/mcp-mcp-e2e.json`:
  - `ok: true`
  - `tools` contains all 6 tools (`context_list_documents`, `context_get_document`, `context_upsert_document`, `context_delete_document`, `context_render_t3_view`, `context_get_atlas`).
  - `listedCount: 7`, `atlasEntityCount: 5`.
  - `viewer.port > 0` and `reusedSamePort: true`.
  - `healthStatus: 200` and `viewerHtmlHasAtlasRoot: true` (real HTML served from `viewer.fullUrl`).
  - `renderedDocs: 7` and `renderedHtmlLength > 5000`.
  - `upsertChange: "created"`, `fetchedTitle: "MCP Probe Spec"`, `deleteDeleted: true`.
  - `closedAfterDisconnect: true`.

## Gotchas

- `verify-driver.mjs mcp` speaks newline-delimited JSON-RPC over stdio (matching `@modelcontextprotocol/sdk`'s `StdioServerTransport`). Never print extra bytes to stdout inside MCP server code or the framing will break.
- The ephemeral viewer binds `127.0.0.1` port `0` (`host: "127.0.0.1", port: 0`), so it never conflicts with port `4173` or the main verification `serve` port.
- Always run `npm run build` before `verify-driver.mjs mcp` so `dist/adapters/cli/main.js` reflects the latest MCP tool schemas and auto-viewer behavior.
