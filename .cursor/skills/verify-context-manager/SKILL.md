---
name: verify-context-manager
description: "Drive and prove real user-facing behavior of context-manager (Context Atlas web viewer in desktop 3-pane and vertical T3 Preview layouts, CLI, and auto-viewer stdio MCP server) in an isolated instance with headless Chrome CDP screenshots, DOM snapshots, and disk/API verification. Use when verifying UI, ER interactions, persistence, diagnostics, or MCP behavior in this repo."
---

# Verify `context-manager` (Context Atlas)

Use this skill to prove user-facing behavior against the real built binary (`dist/adapters/cli/main.js`) and real headless Chrome (`/usr/bin/google-chrome` via CDP) without touching the user's live `docs/context` directory or port `4173`.

## Surfaces

- **Primary:** Context Atlas live web viewer (`serve`) in both **vertical T3 Preview panel (`500x868`)** and **desktop 3-pane (`1280x800`)** layouts.
- **Secondary:** Stdio MCP server (`mcp`, including auto-started loopback viewer on `context_get_atlas` and inline HTML generation on `context_render_t3_view`) and CLI (`init`, `list`, `get`, `upsert`, `delete`, `render-html`).
- **Isolation:** Every run binds `--port 0` on `127.0.0.1`, copies seed Markdown files into `/tmp/cm-verify-<run-id>`, and launches headless Chrome with a disposable `--user-data-dir`. Concurrent runs never collide with each other or with a user's running `4173` instance.

## Launch

Build once before launching so `dist/adapters/cli/main.js` matches `src/`:

```sh
npm run build
```

Start an isolated verification instance seeded from `./docs/context` (pass `--seed empty` for a blank directory):

```sh
RUN_ID="run-$(date +%s)"
node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs launch --run-id "$RUN_ID"
```

Ready criteria enforced by `launch`:
- The spawned `serve` process logs `Viewer running at http://127.0.0.1:<port>/`.
- `GET /api/health` returns `200` with `{"status":"ok"}`.
- `GET /api/atlas` returns `200` and reports all seeded documents (`7` from `./docs/context`, or `0` with `--seed empty`).

## Doctor

Run this read-only check before driving or whenever anything looks off:

```sh
node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs doctor --run-id "$RUN_ID"
```

`doctor` verifies without mutating state:
- The PID recorded in `/tmp/cm-verify-$RUN_ID.state.json` is alive.
- The disposable `dataDir` exists.
- `dist/adapters/cli/main.js` is newer than or equal to every file under `src/` (catches stale builds).
- `GET /api/health` and `GET /api/atlas` answer `200` on our owned port.
- Writes proof to `.verify-artifacts/$RUN_ID/doctor.json`. Exits non-zero if any check fails.

## Drive

Read the feature map index at [`features/README.md`](./features/README.md) first, then follow the matching feature file:

- [`features/er-hover-and-inspect.md`](./features/er-hover-and-inspect.md) — ER hover edge highlighting without overlays, click-to-inspect details (`ER詳細` / dock), view modes (`コンテキスト`/`論理`/`物理`), node drag and reset.
- [`features/vertical-panel-layout.md`](./features/vertical-panel-layout.md) — T3 vertical Preview layout (`500x868`): stacked ER + detail tabs, auto-fit zoom (`100%`/`全体`), slide-over `索引` drawer.
- [`features/create-edit-and-live-sync.md`](./features/create-edit-and-live-sync.md) — `+ 仕様を追加` / `編集` modal (`POST /api/documents`), disk persistence check, SSE live update, CLI `upsert` visibility.
- [`features/search-backlinks-and-diagnostics.md`](./features/search-backlinks-and-diagnostics.md) — search filtering, `ERと接続` scope, clickable `[[doc-id]]` wiki links, `バックリンク` reverse lookup, `検査` diagnostics for orphan/broken/invalid-filename files.
- [`features/mcp-auto-viewer-and-inline-render.md`](./features/mcp-auto-viewer-and-inline-render.md) — stdio MCP 6 tools, auto-started loopback viewer on `context_get_atlas`, port reuse, teardown on disconnect, `context_render_t3_view`.

Stable UI selectors in this repo (never rely on coordinates or CSS nth-child):
- ER canvas & nodes: `[data-atlas-canvas]`, `[data-atlas-entity="<Name>"]`, `[data-atlas-edge="<From>-><To>:<idx>"]`, `button[data-atlas-mode="context|logical|physical"]`, `[data-atlas-toggle-fit]`, `[data-atlas-reset-layout]`
- Detail pane & tabs: `[data-atlas-detail-title]`, `[data-atlas-tab="er|spec|backlinks|diagnostics"]`, `[data-atlas-er-detail]`, `[data-atlas-hover-dock]`, `[data-atlas-toggle-raw]`, `[data-atlas-focus-entity]`
- Navigation & search: `[data-atlas-toggle-drawer]`, `[data-atlas-close-drawer]`, `[data-cm-search]`, `[data-atlas-scope="all|er"]`, `[data-cm-select="<doc-id>"]`, `a[data-cm-doc-link="<doc-id>"]`
- Editor modal: `[data-atlas-open-modal]`, `[data-atlas-edit-doc]`, `[data-atlas-form] [name="<field>"]`, `[data-atlas-submit]`

## Evidence

All proof artifacts are written to `.verify-artifacts/<run-id>/` (gitignored via `.gitignore`).

Proof standards:
- Drive real user paths (CDP mouse/keyboard events, real CLI commands, real stdio MCP calls) rather than calling internal JS setters or test-only endpoints.
- Capture both the action and the resulting state (`screenshot` PNG + `snapshot` JSON + `<name>-transcript.json` with `consoleErrors: []`).
- For mutations (`+ 仕様を追加`, `編集`, CLI `upsert`), verify side effects on disk (`<dataDir>/<id>.md`) and from a second read-only view (`GET /api/documents/<id>` or CLI `get`).
- Do not mock internal modules; every layer runs against the real built `dist/` bundle and real local loopback sockets.

## Cleanup

Always tear down the instance you started, including after failed runs:

```sh
node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs cleanup --run-id "$RUN_ID"
```

Cleanup rules:
- Kills **only** the exact PID stored in `/tmp/cm-verify-$RUN_ID.state.json` (never kills by process name such as `pkill node`).
- Removes `/tmp/cm-verify-$RUN_ID`, `/tmp/cm-verify-$RUN_ID.server.log`, and `/tmp/cm-verify-$RUN_ID.state.json`.
- **Never** removes `.verify-artifacts/$RUN_ID/`. Confirm the proof files remain after cleanup.

## Helpers

Executable helper: `.cursor/skills/verify-context-manager/scripts/verify-driver.mjs`

- `node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs launch --run-id <id> [--seed <dir>|empty]`
- `node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs doctor --run-id <id>`
- `node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs browser --run-id <id> --url-path <path> --viewport <WxH> --name <label> --steps '<json>'` (or `--steps-file <path>`)
- `node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs cli --run-id <id> --name <label> -- <cli-args...>`
- `node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs mcp --run-id <id> --name <label> [--entity <Name>]`
- `node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs cleanup --run-id <id>`
