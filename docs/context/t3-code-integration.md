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
> `context_get_atlas` を呼び出すと、MCP サーバー内でそのプロジェクト専用のローカルビューアが空きポートで自動起動し、`viewer: { port, url, path, fullUrl }` を返します。手動で `serve` を実行しなくても、そのまま T3 Code の `preview_open` へ渡して縦長 Preview パネルへ開けます。

## 2 つの表示経路

公式 T3 Code 環境で動作する 2 経路を共通の `ContextService` 上に用意しています（設計境界は [[architecture]]、ER グラフ仕様は [[atlas-graph-spec]]）。

1. **T3 Preview パネル向け Context Atlas (`serve` + `preview_*`)**:
   - `context-manager serve --port 4173` が `127.0.0.1` でローカルサーバーを起動し、広い画面では 3 ペイン、T3 の縦長 Preview パネル (`<= 1040px`) では上段に自動フィット ER 図・下段に `ER詳細` / `仕様` / `バックリンク` / `検査` タブ・左上にスライド式 `索引` ドロワーを配置します。
   - ER テーブルへホバーすると関連エッジと隣接ノードのみを強調し、図を隠しません。クリックすると `ER詳細` タブ（広い画面では下部ドック）へカラム定義・リレーション・関連仕様を表示します。
   - クエリパラメータ `/?doc=<id>&entity=<name>&mode=<context|logical|physical>&tab=<er|spec|backlinks|diagnostics>` でディープリンクでき、`/api/events` (SSE) でファイル変更を即時反映します。
   - T3 Code 上で Preview パネルを開くには `Ctrl + Shift + J`（Mac は `Cmd + Shift + J`）を使います。プロジェクト設定の Scripts に `serve` コマンドを登録すると 1 クリックで起動できます。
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
