---
id: adr-single-file-storage
title: "ADR: 単一 state.json を廃し 1 文書 1 Markdown ファイルで保存する"
summary: "Git 差分可読性、部分破損耐性、および ID 単位の原子的書込みと楽観ロックを両立するためのストレージ設計判断。"
category: decision
status: active
tags: ["decision", "adr", "storage", "concurrency"]
createdAt: 2026-12-07T12:00:00.000Z
updatedAt: 2026-12-07T12:00:00.000Z
---

> [!DECIDED]
> すべてのコンテキスト文書を単一の `state.json` へ集約せず、1 ドキュメントを `docs/context/<id>.md` の 1 ファイルとして保存する。更新は同一ディレクトリの一時ファイル書込み → `fsync` → 原子的 `rename` で行い、同一 ID の並行更新はリポジトリ内で直列化する。

## 背景と課題

複数のコーディングエージェントや人間が同時に仕様・設計メモを更新する環境では、単一 JSON ファイルへの集約は次の問題を引き起こします。

1. 異なる仕様の編集同士が Git マージコンフリクトを起こす。
2. 1 箇所の構文破損がリポジトリ全体の読み込み不能につながる。
3. 通常の Markdown ビューアやエディタで直接レビューしにくい。

## 採用した設計

- 永続化モデルの詳細は [[context-document-spec]]、レイヤー境界は [[architecture]] を参照。
- 並行更新の衝突は `expectedUpdatedAt` をリポジトリの ID 単位ロック内で原子的に検査し、不一致時は `conflict` を返します。
- 破損ファイルや不正ファイル名は `warnings`（Context Atlas では `検査` タブの診断項目）として表面化しつつ、有効な他文書は継続して表示します。
