---
id: mermaid-diagram-samples
title: "Mermaid 図表サンプル（ユースケース・シーケンス・状態遷移）"
summary: "Context Atlas の Mermaid レンダリング機能で確認できるユースケース図・シーケンス図・状態遷移図の実例集。"
category: guide
status: active
tags: ["mermaid", "usecase", "sequence", "state", "sample"]
createdAt: 2026-12-08T12:51:06.501Z
updatedAt: 2026-12-08T12:51:06.501Z
---

> [!NOTE]
> このドキュメントは `context-manager` の Mermaid レンダリング（外部 CDN 不使用・`securityLevel: "strict"`・Dark/Light テーマ連動）のサンプルです。右ペインの本文内表示に加え、中央キャンバスの **図表** タブや各図の **拡大** ボタンでも閲覧できます（設計は [[architecture]]、ER 仕様は [[atlas-graph-spec]] を参照）。

## 1. ユースケース図（Flowchart + Subgraph）

```mermaid
flowchart LR
  Dev((開発者))
  Agent((コーディングエージェント))

  subgraph Atlas[Context Atlas]
    UC1([プロジェクト一覧から案件を選ぶ])
    UC2([ER図と仕様を並べて確認する])
    UC3([Mermaid図表を拡大・テーマ切替して読む])
    UC4([MCP経由で仕様・ER・図表を更新する])
    UC5([孤立文書・リンク切れを検査する])
  end

  Dev --> UC1
  Dev --> UC2
  Dev --> UC3
  Agent --> UC4
  Agent --> UC5
  UC4 -.->|SSE自動反映| UC2
  UC4 -.->|SSE自動反映| UC3
```

## 2. シーケンス図（MCP 更新からライブ反映まで）

```mermaid
sequenceDiagram
  actor Agent as エージェント
  participant MCP as context-manager MCP
  participant FS as docs/context/*.md
  participant Viewer as Viewer Server (4173)
  actor Browser as ブラウザ

  Agent->>MCP: context_upsert_document(project, id, body)
  MCP->>FS: 一時ファイル書込み → fsync → 原子rename
  FS-->>Viewer: fs.watch 変更検知
  Viewer-->>Browser: SSE event: change (/api/projects/:id/events)
  Browser->>Viewer: GET /api/projects/:id/atlas
  Viewer-->>Browser: 最新スナップショット返却
  Browser->>Browser: ER図 & Mermaid SVG を再描画
```

## 3. 状態遷移図（ドキュメントのライフサイクル）

```mermaid
stateDiagram-v2
  [*] --> draft: 新規作成
  draft --> active: レビュー完了・合意
  active --> active: 仕様追記 / 楽観ロック更新
  active --> deprecated: 置換ドキュメント公開
  deprecated --> archived: 参照ゼロを確認して保管
  draft --> archived: 破棄
  archived --> [*]
```

## 関連ドキュメント

- レイヤー境界: [[architecture]]
- ER グラフ・診断仕様: [[atlas-graph-spec]]
- 記述ガイド: [[skill-authoring-context]]
