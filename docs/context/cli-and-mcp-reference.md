---
id: cli-and-mcp-reference
title: "CLI・MCP・HTTP リファレンス"
summary: "全 CLI コマンド、MCP ツール 6 種、Context Atlas HTTP API、および品質検証コマンドの一覧。"
category: reference
status: active
tags: ["cli", "mcp", "http", "operations"]
createdAt: 2026-12-07T10:34:34.634Z
updatedAt: 2026-12-07T12:00:00.000Z
---

## エンティティ定義

```er
{
  "name": "McpTool",
  "kind": "service",
  "logicalName": "MCPツール境界",
  "summary": "コーディングエージェントが stdio 経由で呼び出す検証済みコンテキスト操作インターフェース。",
  "fields": [
    { "name": "tool_name", "logicalName": "ツール名", "type": "varchar(64)", "key": "pk", "nullable": false, "description": "context_* で始まる MCP ツール識別子" },
    { "name": "read_only", "logicalName": "読み取り専用", "type": "boolean", "key": "none", "nullable": false, "description": "annotations.readOnlyHint の宣言値" },
    { "name": "target_doc_id", "logicalName": "対象文書ID", "type": "varchar(80)", "key": "fk", "nullable": true, "references": "ContextDocument.id", "description": "単一取得・更新・削除時の対象文書" },
    { "name": "viewer_path", "logicalName": "Previewパス", "type": "varchar(255)", "key": "none", "nullable": true, "description": "/?doc=<id>&entity=<name> 形式の推奨URL" }
  ],
  "relations": [
    { "to": "ContextDocument", "label": "manages", "cardinality": "1:N" },
    { "to": "AtlasGraph", "label": "queries", "cardinality": "1:1" }
  ]
}
```

## CLI コマンド

デフォルトの保存先は `$CONTEXT_MANAGER_DIR` または `./docs/context` です（アーキテクチャは [[architecture]]）。

- `init`: 初期ドキュメント `getting-started.md` を作成します。
- `list [--query q] [--category c] [--status s] [--tag t] [--json]`: 条件一致の要約一覧を返します。
- `get <id> [--json]`: フロントマター付き Markdown または JSON を出力します。
- `upsert --id <id> ... [--input file.json|-]`: 作成または部分更新を実行します。
- `delete <id>`: 指定ドキュメントを削除します。
- `render-html [--out file] [--selected id]`: T3 `html_render` 用 HTML を出力します。
- `serve [--port 4173]`: 3 ペインの Context Atlas ローカルライブビューアを起動します。
- `mcp`: stdio 経由で MCP サーバーを起動します。

## MCP ツール一覧

| ツール名 | モード | 役割 |
| --- | --- | --- |
| `context_list_documents` | 読取 | 検索、絞り込み、ファセット集計、スキップ警告 (`warnings`) |
| `context_get_document` | 読取 | 単一ドキュメントと本文の取得 |
| `context_get_atlas` | 読取 | ER エンティティ、エッジ、バックリンク、診断、推奨 Preview パス (`/?doc=...&entity=...`) の取得 |
| `context_upsert_document` | 書込 | 冪等な作成・部分更新 (`expectedUpdatedAt` 対応) |
| `context_delete_document` | 書込 | ドキュメント削除 |
| `context_render_t3_view` | 読取 | T3 `html_render` 用の自己完結 HTML（ER SVG + ホバー詳細含む）生成 |

## ローカル HTTP API (`serve`)

| エンドポイント | 役割 |
| --- | --- |
| `GET /` | 3 ペイン Context Atlas UI（`?doc=&entity=&mode=&tab=` 対応） |
| `GET /api/atlas` | `ContextAtlasSnapshot` JSON |
| `GET /api/documents` | 検索・一覧 JSON |
| `POST /api/documents` | ドキュメント作成・更新（`127.0.0.1` + `Host`/`Origin` + `application/json` + サイズ上限検証） |
| `GET /api/documents/:id` | 単一ドキュメントと安全化 HTML / TOC |
| `GET /api/events` | ファイル更新通知の SSE ストリーム |
| `GET /api/health` | ヘルスチェックと更新バージョン |

T3 Code からの使い分けは [[t3-code-integration]]、仕様の記述手順は [[skill-authoring-context]] を参照してください。

## 品質ゲート

```sh
npm run check
```

`tsc --noEmit`、`scripts/check-boundaries.mjs`、`vitest run`、`tsc -p tsconfig.build.json` を順に実行します。
