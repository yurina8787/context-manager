---
id: t3-code-integration
title: "T3 Code 連携ガイド"
summary: "Context Atlas 3 ペイン Preview パネル、MCP ツール、およびスレッド内 html_render 表示の使い分けと設定手順。"
category: guide
status: active
tags: ["t3-code", "mcp", "html-render", "preview", "atlas"]
createdAt: 2026-12-07T10:34:34.420Z
updatedAt: 2026-12-07T12:00:00.000Z
---

> [!NOTE]
> `context_get_atlas` が返す `viewerPath`（例: `/?doc=context-document-spec&entity=ContextDocument`）を T3 Code の Preview パネルで開くと、対象の仕様と ER テーブルにフォーカスした状態で Context Atlas を即座に閲覧できます。

## 2 つの表示経路

公式 T3 Code 環境で動作する 2 経路を共通の `ContextService` 上に用意しています（設計境界は [[architecture]]、ER グラフ仕様は [[atlas-graph-spec]]）。

1. **T3 Preview パネル向け 3 ペイン Context Atlas (`serve` + `preview_*`)**:
   - `context-manager serve --port 4173` が `127.0.0.1` でローカルサーバーを起動し、左ペイン（種別別コンテキスト索引）、中央ペイン（`dynamic-er` ホバー詳細付き ER キャンバス）、右ペイン（`仕様` / `バックリンク` / `検査` タブ + Raw Markdown 切替）を表示します。
   - クエリパラメータ `/?doc=<id>&entity=<name>&mode=<context|logical|physical>&tab=<spec|backlinks|diagnostics>` でディープリンクでき、`/api/events` (SSE) でファイル変更を即時反映します。
   - 画面上の `+ 仕様を追加` / `編集` モーダルから `POST /api/documents` で直接作成・更新できます。
2. **スレッド内インライン表示 (MCP + `html_render`)**:
   - `context_render_t3_view` が返す自己完結 HTML を T3 の `html_preview` と `html_render` へ渡します。
   - ER エンティティを含む文書がある場合は、T3 テーマ変数のみで構築されたコンパクトな ER SVG 図とホバー詳細カードを本文上部に自動表示します。

## T3 Code への MCP 登録

ビルド後に T3 Code の MCP サーバー設定 (`t3_mcp_server_update`) へ次を登録します（ツール一覧は [[cli-and-mcp-reference]]）。

```json
{
  "command": "node",
  "args": ["<repo>/dist/adapters/cli/main.js", "mcp", "--dir", "/path/to/docs/context"]
}
```
