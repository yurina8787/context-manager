---
id: cli-and-mcp-reference
title: "CLI と MCP リファレンス"
summary: "全 CLI コマンド、MCP ツール 5 種、品質検証コマンドの一覧。"
category: reference
status: active
tags: ["cli", "mcp", "operations"]
createdAt: 2026-12-07T10:34:34.634Z
updatedAt: 2026-12-07T10:34:34.634Z
---

## CLI コマンド

デフォルトの保存先は `$CONTEXT_MANAGER_DIR` または `./docs/context` です。

- `init`: 初期ドキュメント `getting-started.md` を作成します。
- `list [--query q] [--category c] [--status s] [--tag t] [--json]`: 条件一致の要約一覧を返します。破損や不正ファイル名の警告は通常出力では `stderr`、`--json` では `warnings` 配列に含めます。
- `get <id> [--json]`: フロントマター付き Markdown または JSON を出力します。
- `upsert --id <id> ... [--input file.json|-]`: 作成または部分更新を実行します。
- `delete <id>`: 指定ドキュメントを削除します。
- `render-html [--out file] [--selected id]`: T3 `html_render` 用 HTML を出力します。
- `serve [--port 4173]`: ローカルライブビューアを起動します。
- `mcp`: stdio 経由で MCP サーバーを起動します。

## MCP ツール一覧

| ツール名 | 役割 |
| --- | --- |
| `context_list_documents` | 検索、絞り込み、ファセット集計、スキップ警告 (`warnings`) |
| `context_get_document` | 単一ドキュメントと本文の取得 |
| `context_upsert_document` | 冪等な作成・部分更新 (`expectedUpdatedAt` 対応) |
| `context_delete_document` | ドキュメント削除 |
| `context_render_t3_view` | T3 `html_render` 用の自己完結 HTML と警告 (`warnings`) の生成 |

## 品質ゲート

```sh
npm run check
```

`tsc --noEmit`、`scripts/check-boundaries.mjs`、`vitest run`、`tsc -p tsconfig.build.json` を順に実行します。
