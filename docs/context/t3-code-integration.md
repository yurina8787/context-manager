---
id: t3-code-integration
title: "T3 Code 連携ガイド"
summary: "MCP サーバー、スレッド内 html_render 表示、ローカルライブビューアの使い分けと設定手順。"
category: guide
status: active
tags: ["t3-code", "mcp", "html-render", "preview"]
createdAt: 2026-12-07T10:34:34.420Z
updatedAt: 2026-12-07T10:34:34.420Z
---

## 2 つの表示経路

公式 T3 Code 環境で確実に動作する 2 経路を共通の `ContextService` 上に用意しています。

1. **スレッド内インライン表示 (MCP + `html_render`)**: `context_render_t3_view` が返す自己完結 HTML を T3 の `html_preview` と `html_render` へ渡します。常駐サーバーなしで検索、カテゴリ絞り込み、目次ジャンプが使え、スキップされたファイルがある場合は警告コールアウトを併記します。
2. **別タブ常駐ビューア (`serve` + `preview_*`)**: `context-manager serve` が `127.0.0.1` で軽量 HTTP サーバーを起動し、`/api/events` (SSE) でファイル変更を即時反映します。不正なファイルがあっても HTTP 200 で有効なドキュメントを表示しつつアラート欄に警告を出します。

## T3 Code への MCP 登録

ビルド後に T3 Code の MCP サーバー設定 (`t3_mcp_server_update`) へ次を登録します。

```json
{
  "command": "node",
  "args": ["<repo>/dist/adapters/cli/main.js", "mcp", "--dir", "/path/to/docs/context"]
}
```

## 将来の T3 プラグイン対応

`t3-plugin.json` は公式 `main` 未マージのため、コアへ結合させず `src/adapters/` に独立アダプタを追加できる境界だけを先に固定しています。
