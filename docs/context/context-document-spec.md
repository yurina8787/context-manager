---
id: context-document-spec
title: "ContextDocument & DocumentFile 仕様"
summary: "コンテキスト文書の正規モデル、フロントマター制約、および 1 ファイル 1 文書の永続化仕様。"
category: spec
status: active
tags: ["spec", "domain", "storage", "er"]
createdAt: 2026-12-07T12:00:00.000Z
updatedAt: 2026-12-07T12:00:00.000Z
---

> [!DECIDED]
> 各 `ContextDocument` は小文字ケバブケースの `id` を持ち、`docs/context/<id>.md` の単一 Markdown ファイル (`DocumentFile`) として原子的に保存する。詳細は [[adr-single-file-storage]] と [[architecture]] を参照。

## エンティティ定義

```er
[
  {
    "name": "ContextDocument",
    "kind": "table",
    "logicalName": "コンテキスト文書",
    "summary": "フロントマターと Markdown 本文からなる正規コンテキストエンティティ。",
    "fields": [
      { "name": "id", "logicalName": "文書ID", "type": "varchar(80)", "key": "pk", "nullable": false, "description": "小文字ケバブケースの一意識別子" },
      { "name": "title", "logicalName": "タイトル", "type": "varchar(200)", "key": "none", "nullable": false, "description": "表示名（1-200文字）" },
      { "name": "category", "logicalName": "カテゴリ", "type": "enum", "key": "none", "nullable": false, "description": "spec / skill / decision / architecture / guide / reference / note" },
      { "name": "status", "logicalName": "ステータス", "type": "enum", "key": "none", "nullable": false, "description": "draft / active / archived" },
      { "name": "summary", "logicalName": "概要", "type": "varchar(1000)", "key": "none", "nullable": true, "description": "1行サマリー" },
      { "name": "tags", "logicalName": "タグ一覧", "type": "text[]", "key": "none", "nullable": false, "description": "正規化済みタグ（最大32件）" },
      { "name": "body", "logicalName": "Markdown本文", "type": "text", "key": "none", "nullable": false, "description": "最大1,000,000文字の仕様本文" },
      { "name": "file_path", "logicalName": "保存ファイル", "type": "varchar(255)", "key": "fk", "nullable": false, "references": "DocumentFile.path", "description": "対応する Markdown ファイルパス" },
      { "name": "updated_at", "logicalName": "更新日時", "type": "timestamptz", "key": "none", "nullable": false, "description": "楽観ロック比較に使う ISO-8601 UTC 時刻" }
    ],
    "relations": [
      { "to": "DocumentFile", "label": "persists_as", "cardinality": "1:1" },
      { "to": "EntityDefinition", "label": "declares", "cardinality": "1:N" }
    ]
  },
  {
    "name": "DocumentFile",
    "kind": "table",
    "logicalName": "Markdownファイル",
    "summary": "ファイルシステム上の <id>.md 実体と原子的書込み単位。",
    "fields": [
      { "name": "path", "logicalName": "ファイルパス", "type": "varchar(255)", "key": "pk", "nullable": false, "description": "<rootDir>/<id>.md（ディレクトリ脱出禁止）" },
      { "name": "doc_id", "logicalName": "ファイル幹ID", "type": "varchar(80)", "key": "fk", "nullable": false, "references": "ContextDocument.id", "description": "フロントマターの id と完全一致が必須" },
      { "name": "frontmatter_yaml", "logicalName": "フロントマター", "type": "text", "key": "none", "nullable": false, "description": "8つの許可キーのみを受理" },
      { "name": "byte_size", "logicalName": "サイズ", "type": "bigint", "key": "none", "nullable": false, "description": "BODY_MAX_LENGTH 制約下での UTF-8 バイト長" }
    ],
    "relations": [
      { "to": "AtlasGraph", "label": "watched_by", "cardinality": "N:1" }
    ]
  }
]
```

## ステータス遷移

| 状態 | 意味 | 主な遷移先 |
| --- | --- | --- |
| `draft` | 検討中の仕様・設計メモ | `active`, `archived` |
| `active` | 現行の合意済みコンテキスト | `archived` |
| `archived` | 履歴として保持する過去文書 | `active` |

## 関連ドキュメント

- グラフ構築と診断の仕様は [[atlas-graph-spec]] を参照。
- 作成・更新のベストプラクティスは [[skill-authoring-context]] を参照。
- MCP / HTTP 操作契約は [[cli-and-mcp-reference]] を参照。
