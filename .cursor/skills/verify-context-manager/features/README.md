# Feature Map — `context-manager` (Context Atlas)

This directory maps every user-facing feature of `context-manager` to concrete driving steps with `.cursor/skills/verify-context-manager/scripts/verify-driver.mjs`. Keep each feature file focused on real user behavior and literal commands.

## Baseline preconditions

Every feature below assumes you have built the project and launched an isolated verification instance with `verify-driver.mjs`:

```sh
npm run build
RUN_ID="run-$(date +%s)"
node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs launch --run-id "$RUN_ID"
node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs doctor --run-id "$RUN_ID"
```

Unless a feature notes `--seed empty`, the instance starts with a disposable copy of the 7 bundled documents from `./docs/context` (`adr-single-file-storage`, `architecture`, `atlas-graph-spec`, `cli-and-mcp-reference`, `context-document-spec`, `skill-authoring-context`, `t3-code-integration`), 5 ER entities (`McpTool`, `AtlasGraph`, `ContextDocument`, `DocumentFile`, `EntityDefinition`), 8 relation edges, and 0 diagnostics.

## Driving conventions

- **Real user inputs only:** Drive the web viewer with `verify-driver.mjs browser` (headless Chrome CDP mouse/keyboard events, DOM snapshots, PNG screenshots), the CLI with `verify-driver.mjs cli`, and the stdio MCP server with `verify-driver.mjs mcp`.
- **Stable selectors:** Target `data-atlas-*` and `data-cm-*` attributes rather than layout coordinates or CSS nth-child selectors.
- **Evidence location:** Every command writes proof files into `.verify-artifacts/$RUN_ID/`. After a browser run, inspect the captured PNGs directly and confirm `consoleErrors: []` in `<name>-transcript.json`.
- **Mutation verification:** Whenever a feature writes or edits a document, confirm the resulting `<id>.md` file inside the disposable `dataDir` (printed by `launch` / `doctor`) AND read it back from a second view (`GET /api/documents/<id>` or `verify-driver.mjs cli -- get <id>`).
- **No silent skips:** If a sub-feature cannot be driven, report it explicitly as skipped with the concrete blocker instead of marking it verified.

## Feature entry contract

Every feature file in this directory follows the same structure:
1. H1 title and a one-paragraph summary of the user-visible behavior.
2. `## Sub-features` — bullet list of distinct behaviors covered.
3. `## How to get to it (user POV)` — how a user opens or reaches the feature.
4. `## Driving it with verify-driver` — starts with `Preconditions:` and lists concrete actions with literal commands and observable results.
5. `## Gotchas` — real edge cases, timing rules, or failure modes in this repo.

## Features

- [ER hover highlighting and click-to-inspect](./er-hover-and-inspect.md) — hover edge/neighbor highlighting without covering overlays, click selection (`ER詳細` / dock), view modes (`コンテキスト`/`論理`/`物理`), node drag and reset.
- [Vertical T3 Preview panel layout](./vertical-panel-layout.md) — narrow viewport (`500x868`) stacked canvas + detail tabs, auto-fit zoom toggle (`100%`/`全体`), slide-over `索引` drawer, and ER click auto-switching to `ER詳細`.
- [Create, edit, and live SSE sync](./create-edit-and-live-sync.md) — `+ 仕様を追加` and `編集` modal persistence (`POST /api/documents`), disk verification, and CLI `upsert` propagating live over `/api/events`.
- [Search, backlinks, and diagnostics](./search-backlinks-and-diagnostics.md) — full-text search, `ERと接続` scope filter, clickable `[[doc-id]]` wiki links, `バックリンク` reverse lookup, and `検査` warnings for orphan/invalid/malformed files.
- [MCP auto-viewer and inline T3 render](./mcp-auto-viewer-and-inline-render.md) — real stdio MCP protocol across all 6 tools, ephemeral loopback viewer startup and reuse on `context_get_atlas`, automatic teardown on disconnect, and `context_render_t3_view`.
