---
id: atlas-graph-spec
title: "Context Atlas グラフ・ER・診断仕様"
summary: "Markdown 内 er ブロックの抽出、決定論的2Dレイアウト、双方向バックリンク、および孤立・リンク切れ検査の仕様。"
category: spec
status: active
tags: ["spec", "atlas", "er", "graph", "diagnostics"]
createdAt: 2026-12-07T12:00:00.000Z
updatedAt: 2026-12-07T12:00:00.000Z
---

> [!NOTE]
> `src/domain/graph.ts` は外部依存・Node 組み込み依存を持たない純粋関数 `buildContextAtlas` として実装し、同一コーパスに対して常に入力順に依存しない決定論的な座標と診断結果を返します。

## エンティティ定義

```er
[
  {
    "name": "EntityDefinition",
    "kind": "table",
    "logicalName": "ERエンティティ定義",
    "summary": "仕様 Markdown の ```er ブロックから抽出されたテーブル・ストリーム・ビュー・サービス定義。",
    "fields": [
      { "name": "name", "logicalName": "エンティティ名", "type": "varchar(120)", "key": "pk", "nullable": false, "description": "グラフ内で一意な識別名" },
      { "name": "kind", "logicalName": "種別", "type": "enum", "key": "none", "nullable": false, "description": "table / stream / view / service" },
      { "name": "logical_name", "logicalName": "論理名", "type": "varchar(120)", "key": "none", "nullable": true, "description": "論理モード表示用の日本語名など" },
      { "name": "doc_id", "logicalName": "定義元文書ID", "type": "varchar(80)", "key": "fk", "nullable": false, "references": "ContextDocument.id", "description": "このエンティティを所有する仕様文書" },
      { "name": "fields_json", "logicalName": "フィールド定義", "type": "jsonb", "key": "none", "nullable": false, "description": "PK/FK・型・NULL可否・参照先の配列" },
      { "name": "layer", "logicalName": "階層インデックス", "type": "integer", "key": "none", "nullable": false, "description": "リレーション深さに基づく水平カラム位置" }
    ],
    "relations": [
      { "to": "ContextDocument", "label": "defined_in", "cardinality": "N:1" }
    ]
  },
  {
    "name": "AtlasGraph",
    "kind": "view",
    "logicalName": "Context Atlas グラフ",
    "summary": "ERノード座標、リレーション辺、バックリンク索引、および診断結果を統合した読み取り専用ビュー。",
    "fields": [
      { "name": "canvas_size", "logicalName": "キャンバス寸法", "type": "varchar(32)", "key": "pk", "nullable": false, "description": "重なりゼロを保証した SVG / カード領域寸法" },
      { "name": "entity_count", "logicalName": "エンティティ数", "type": "integer", "key": "none", "nullable": false, "description": "抽出・配置された ER ノード総数" },
      { "name": "edge_count", "logicalName": "リレーション数", "type": "integer", "key": "none", "nullable": false, "description": "解決済みおよび未定義ターゲット辺の総数" },
      { "name": "diagnostic_count", "logicalName": "診断件数", "type": "integer", "key": "none", "nullable": false, "description": "孤立文書・リンク切れ・破損ファイル件数" }
    ],
    "relations": [
      { "to": "EntityDefinition", "label": "layouts", "cardinality": "1:N" },
      { "to": "ContextDocument", "label": "indexes", "cardinality": "1:N" }
    ]
  }
]
```

## 検査ルール一覧

| 診断種別 (`kind`) | 重大度 | 検出条件 |
| --- | --- | --- |
| `orphan_document` | `warning` | 文書が 2 件以上ある状態で、有効な Wiki リンクの出入りも ER 接続も持たない文書 |
| `broken_wiki_link` | `warning` | `[[target]]` が存在しない文書 ID または不正 ID を指している |
| `broken_relation` | `error` | ER `relations[].to` または FK `references` 先のエンティティが未定義 |
| `invalid_filename` | `warning` | `docs/context/` 内にケバブケース以外の `.md` ファイルがある |
| `invalid_document` | `error` / `warning` | フロントマター破損または `er` JSON ブロックの構文・型エラー |

## インタラクション方針

- `dynamic-er` キャンバスでテーブルへホバーすると、接続された関係線と隣接ノードだけを強調し、図全体を見やすく保ちます。
- テーブルをクリックすると選択が固定され、選択モード（`コンテキスト` / `論理` / `物理`）に応じた全フィールド定義とリレーションを `ER詳細` タブ（広い画面では下部ドック）および関連仕様へ表示します。
- 詳細は [[t3-code-integration]]、ドキュメントモデルは [[context-document-spec]]、記述手順は [[skill-authoring-context]] を参照してください。
