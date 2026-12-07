---
id: architecture
title: "Ports & Adapters アーキテクチャ"
summary: "純粋ドメイン層、契約スキーマ層、アプリケーション層、薄いアダプタ層の依存境界と設計方針。"
category: architecture
status: active
tags: ["ports-and-adapters", "boundaries", "typescript"]
createdAt: 2026-12-07T10:34:34.206Z
updatedAt: 2026-12-07T12:00:00.000Z
---

> [!DECIDED]
> `src/` は 4 層（`domain` / `contracts` / `app` / `adapters`）に厳密分離し、`scripts/check-boundaries.mjs` で逆依存・循環参照・HTTP/MCP からドメイン描画/グラフ関数への直接依存を機械的に禁止する。

## レイヤー構成

| レイヤー | 許可される依存 | 責務 |
| --- | --- | --- |
| `src/domain` | `src/domain` のみ | 型、ブランド識別子、Markdown/ER 抽出、Atlas グラフ構築 (`graph.ts`)、検索、T3 HTML レンダリング |
| `src/contracts` | `zod`, `src/domain` | 外部入力の検証とドメイン型への変換 |
| `src/app` | `src/domain`, `src/contracts` | 型安全なユースケース実行 (`ContextService`, `getAtlas`) |
| `src/adapters` | 上記 3 層 + Node / SDK | FS、メモリ、MCP、HTTP Context Atlas ビューア、CLI（HTTP/MCP は `ContextService` 経由のみ） |

## 状態の所有と並行性

全ドキュメントを 1 つの `state.json` へ集約せず、1 ドキュメントを `<id>.md` の 1 ファイルへ分離します（判断経緯は [[adr-single-file-storage]]、モデル詳細は [[context-document-spec]]）。

- 書き込みは同一ディレクトリ内の一時ファイル作成、`fsync`、原子的 `rename` で行い、同一 ID の更新・削除はリポジトリ内で直列化します。
- 同一内容の再保存は `change: "unchanged"` として `updatedAt` を変えません。
- 並行更新の衝突はリポジトリの保存境界で `expectedUpdatedAt` を原子的に検証し、`conflict` として検出します。
- 一覧取得・Atlas 構築では不正ファイル名 (`invalid_filename`) や破損ファイル (`invalid_document`) を `warnings` / `diagnostics` として返しつつ、有効なドキュメントはそのまま返却します（グラフ仕様は [[atlas-graph-spec]]）。

## 境界での検証と安全性

- 外部入力の Zod 検証は各アダプタ境界（CLI / HTTP / MCP）で 1 回だけ行い、`ContextService` は検証済み型のみを受け取ります（API 一覧は [[cli-and-mcp-reference]]）。
- `DocumentId` は小文字ケバブケースのみを許可し、ファイルパスのディレクトリ脱出を防ぎます。
- Markdown レンダラは生 HTML をエスケープし、`javascript:` や `data:` のリンクおよび不正な `[[...]]` ターゲットを無効化します。
- ローカル HTTP ビューアは `127.0.0.1` のみにバインドし、`Host` / `Origin` ヘッダ検証、`Content-Type` 検証、ボディ上限、厳格な CSP ヘッダを強制します（連携手順は [[t3-code-integration]]）。
