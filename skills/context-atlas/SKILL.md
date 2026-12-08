---
name: context-atlas
description: "Open Context Atlas (ER diagram, specs, backlinks, diagnostics) in T3 Code's Preview panel with zero manual server startup, or author and update Markdown specs with ER blocks via context-manager MCP. Use when asked to open Context Atlas, show ER diagrams or specs in the T3 panel, or manage docs/context."
---

# Context Atlas

Use the `context-manager` MCP server to manage Markdown specs and ER diagrams in `./docs/context` and show them in T3 Code without starting a server manually.

## 1. Open Context Atlas in the T3 Preview panel

1. Call `context_get_atlas` (pass `selectedEntity` or `selectedId` when the user names a table or spec).
   - The `context-manager` MCP process automatically starts a loopback Context Atlas server for the current workspace on an ephemeral port and returns `viewer: { port, url, path, fullUrl }`.
   - If `viewer` is missing (for example, an older running MCP process), restart the agent session or run `node <repo>/dist/adapters/cli/main.js serve --port 4173` as a fallback.
2. Call `preview_status`, then call `preview_open` with:
   ```json
   {
     "open": true,
     "target": {
       "kind": "environment-port",
       "port": "<viewer.port>",
       "path": "<viewer.path>"
     }
   }
   ```
   - Canonical paths are `/projects/<projectId>` and `/projects/<projectId>/docs/<docId>`.
   - Optional non-default query hints on `path`: `entity=<EntityName>`, `mode=logical|physical`, and `tab=er|backlinks|diagnostics`.
   - Leave the opened preview tab open so the user can inspect and interact with it.

## 2. Show an inline snapshot in chat

When the user asks for an inline summary in the thread instead of the Preview panel:

1. Call `context_render_t3_view` (optionally filtering by `query`, `category`, `status`, `tags`, or `selectedId`).
2. Pass `html` to `html_preview` to check rendering and `contentHeight`, then call `html_render` with `title` and `height`.

## 3. Create or update specs, decisions, skills, and ER blocks

Use `context_upsert_document` (one file per document in `./docs/context/<id>.md`).

- **Categories:** `spec`, `skill`, `decision`, `architecture`, `guide`, `reference`, `note`.
- **Wiki links:** Reference other documents by stable kebab-case ID (`[[doc-id]]` or `[[doc-id|Label]]`) so automatic backlinks and broken-link diagnostics work.
- **Decision callouts:** Start a blockquote with `> [!DECIDED]` (or `> [!NOTE]`, `> [!WARNING]`).
- **Mermaid diagrams:** Add fenced ```` ```mermaid ```` blocks (`flowchart`, `sequenceDiagram`, `stateDiagram-v2`, `classDiagram`, use-case subgraphs, etc.). Context Atlas renders them offline via the self-hosted Mermaid bundle (`securityLevel: "strict"`) both inline in the `仕様` tab and in the wide center `図表` canvas with zoom modal and syntax-error source fallback.
- **ER definitions:** Add a fenced ` ```er ` JSON block containing an entity object or array:
  ```er
  {
    "name": "EntityName",
    "kind": "table",
    "logicalName": "論理名",
    "summary": "1行概要",
    "fields": [
      { "name": "id", "logicalName": "ID", "type": "uuid", "key": "pk", "nullable": false, "description": "主キー" }
    ],
    "relations": [
      { "to": "OtherEntity", "label": "belongs_to", "cardinality": "N:1" }
    ]
  }
  ```
- After editing documents, call `context_get_atlas` and verify `diagnostics` and `warnings` are clean.

## 4. If the `context-manager` MCP server is not registered yet

Run the `install-context-atlas` skill or register via `t3_mcp_server_update` (never edit `settings.json` directly):

- `name`: `"context-manager"`
- `command`: absolute path to Node >=24 (from `which node` on Linux/macOS, or `(Get-Command node).Source` on Windows)
- `args`: `["<repo>/dist/adapters/cli/main.js", "mcp"]`
