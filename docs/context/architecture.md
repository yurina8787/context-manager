---
id: architecture
title: "Ports & Adapters アーキテクチャ"
summary: "純粋ドメイン層、契約スキーマ層、アプリケーション層、薄いアダプタ層の依存境界と設計方針。"
category: architecture
status: active
tags: ["ports-and-adapters", "boundaries", "typescript"]
createdAt: 2026-12-07T10:34:34.206Z
updatedAt: 2026-12-07T10:34:34.206Z
---

## レイヤー構成

`src/` は 4 層に分離し、`scripts/check-boundaries.mjs` で逆依存と循環参照を機械的に禁止します。

| レイヤー | 許可される依存 | 責務 |
| --- | --- | --- |
| `src/domain` | `src/domain` のみ | 型、ブランド識別子、Markdown 変換、検索、T3 HTML レンダリング |
| `src/contracts` | `zod`, `src/domain` | 外部入力の検証とドメイン型への変換 |
| `src/app` | `src/domain`, `src/contracts` | 型安全なユースケース実行 (`ContextService`) |
| `src/adapters` | 上記 3 層 + Node / SDK | FS、メモリ、MCP、HTTP ビューア、CLI（HTTP/MCP はドメイン描画を直接呼ばず `ContextService` 経由） |

## 状態の所有と並行性

全ドキュメントを 1 つの `state.json` へ集約せず、1 ドキュメントを `<id>.md` の 1 ファイルへ分離します。

- 書き込みは同一ディレクトリ内の一時ファイル作成、`fsync`、原子的 `rename` で行い、同一 ID の更新・削除はリポジトリ内で直列化します。
- 同一内容の再保存は `change: "unchanged"` として `updatedAt` を変えません。
- 並行更新の衝突はリポジトリの保存境界で `expectedUpdatedAt` を原子的に検証し、`conflict` として検出します。
- 一覧取得では不正ファイル名 (`invalid_filename`) や破損ファイル (`invalid_document`) を `warnings` として返しつつ、有効なドキュメントはそのまま返却します。

## 境界での検証と安全性

- 外部入力の Zod 検証は各アダプタ境界（CLI / HTTP / MCP）で 1 回だけ行い、`ContextService` は検証済み型のみを受け取ります。
- `DocumentId` は小文字ケバブケースのみを許可し、ファイルパスのディレクトリ脱出を防ぎます。
- Markdown パーサはフロントマターだけでなく本文サイズ上限 (`BODY_MAX_LENGTH`) も検証します。
- Markdown レンダラは生 HTML をエスケープし、`javascript:` や `data:` のリンクを無効化します。
- ローカル HTTP ビューアは `127.0.0.1` のみにバインドし、`Host` ヘッダ検証と CSP ヘッダを強制します。
