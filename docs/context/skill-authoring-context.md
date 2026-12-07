---
id: skill-authoring-context
title: "Skill: Context Atlas 仕様ドキュメントの記述手順"
summary: "エージェントと人間が ER ブロック、Wiki リンク、決定コールアウトを用いて壊れにくい仕様を書くための実践ガイド。"
category: skill
status: active
tags: ["skill", "authoring", "er", "wikilinks"]
createdAt: 2026-12-07T12:00:00.000Z
updatedAt: 2026-12-07T12:00:00.000Z
---

> [!NOTE]
> 新しい仕様や設計判断を追加するときは、孤立文書を作らないよう既存の関連文書と `[[doc-id]]` または `er` リレーションで必ず接続します。

## 記述チェックリスト

1. **カテゴリを選ぶ**: 仕様なら `spec`、運用手順やエージェント向けレシピは `skill`、設計判断は `decision` を選びます（モデル定義は [[context-document-spec]]）。
2. **合意事項を明示する**: 確定したルールは `> [!DECIDED]` コールアウトで先頭に置き、後から読む人が一目で判断根拠を把握できるようにします。
3. **ER 定義を埋め込む**: 関連するデータ構造がある場合は ` ```er ` JSON ブロックで `name`, `kind`, `logicalName`, `fields`, `relations` を記述します（抽出・検証仕様は [[atlas-graph-spec]]）。
4. **リンクと診断を確認する**: `context_get_atlas` または Context Atlas の `検査` タブで `orphan_document` や `broken_wiki_link` が 0 件であることを確認します（ツール詳細は [[cli-and-mcp-reference]]）。

## ER ブロックの最小テンプレート

```json
{
  "name": "ExampleEntity",
  "kind": "table",
  "logicalName": "サンプルエンティティ",
  "summary": "1行の役割説明",
  "fields": [
    { "name": "id", "logicalName": "ID", "type": "varchar(80)", "key": "pk", "nullable": false, "description": "主キー" }
  ],
  "relations": []
}
```
