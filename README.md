# context-manager (Context Atlas)

コーディングエージェント向けの Markdown コンテキスト & ER アトラスです。Ports & Adapters による厳密な層分離、最小限のランタイム依存、および T3 Code（Preview パネル・MCP・インライン `html_render`）からの快適な閲覧・編集に対応しています。

## 主な機能

- **Context Atlas ライブビューア**
  - **T3 Preview パネル向けレスポンシブ設計**: 縦長パネル（幅 `<= 1040px`）では、上部に全体表示の ER キャンバス、下部に詳細タブ、左上の `索引` ボタンから開くスライドオーバードロワーへ自動切り替え。横長画面（`> 1040px`）では 3 ペインを並列表示します。
  - **`dynamic-er` キャンバス**: Markdown 内の ```` ```er ```` JSON ブロックから決定論的なレイヤー型 ER 図を自動生成します。双方向リレーション線の分離、`コンテキスト` / `論理` / `物理` 表示切替、`全体` / `100%` ズーム切替、ノードのドラッグ配置に対応。テーブルをホバーすると接続された辺と隣接テーブルだけを強調表示し（図を覆うオーバーレイは出ません）、クリックすると選択状態になって詳細（縦長パネルでは `ER詳細` タブ、横長画面では下部ドック）を表示します。
  - **コンテキスト索引**: `仕様` (`spec`)、`Skills` (`skill`)、`決定` (`decision`)、`設計・ガイド` (`architecture` / `guide` / `reference` / `note`) でグルーピング。全文検索、`すべて` / `ERと接続` スコープ切替、カテゴリ絞り込み、孤立文書・更新状態のステータスバーを備えます。
  - **詳細ペイン**:
    - `ER詳細`: 表示モード連動のフィールド定義表とリレーション一覧。
    - `仕様`: `[!DECIDED]` / `[!NOTE]` / `[!WARNING]` コールアウト、折りたたみ式 `er` JSON ブロック、クリック可能な `[[doc-id]]` Wiki リンク、`Raw`（Markdown 原文切替）、`編集`（編集モーダル）、`解除`（ER 選択解除）。
    - `バックリンク`: この文書を参照している Wiki リンク・ER リレーション・FK の逆引き一覧。リンク先ファイルパスを明示し、クリックすると参照元ドキュメントを開いて該当 `[[...]]` 箇所へスクロール・ハイライトします。
    - `検査`: 孤立文書、Wiki リンク切れ、ER 参照切れ、不正ファイル名、破損ドキュメントの診断一覧。
    - `ER要素と開く` フォーカスボタン、および `+ 仕様を追加` / `編集` モーダル（`POST /api/documents`）。
- **インライン T3 `html_render` ビュー (`context_render_t3_view`)**: T3 CSS 変数に対応した自己完結 HTML ページを生成（ER ブロックがある場合はインタラクティブ ER 図付き）。
- **エージェント向けグラフ検査 & 自動ビューア起動 (`context_get_atlas`)**: エンティティ・辺・バックリンク・診断結果と Preview パスを返す読み取り専用 MCP ツール。MCP 経由で呼ぶとローカルビューアを自動起動します。

## アーキテクチャ

`scripts/check-boundaries.mjs` により各層の依存ルールと循環インポート禁止を機械的に検証しています。

| 層 | 許可されるインポート | 役割 |
| --- | --- | --- |
| `src/domain` | `src/domain` のみ | ブランド型、ER・Wiki リンク抽出、`buildContextAtlas`（レイアウト・バックリンク・診断グラフ）、安全な Markdown レンダラ、検索ランキング、T3 HTML レンダラ |
| `src/contracts` | `zod`, `src/domain` | ID・タグ・検索クエリ・upsert・ビュー／アトラス要求の境界バリデーションスキーマ |
| `src/app` | `src/domain`, `src/contracts` | 型安全なユースケース `ContextService`（`listDocuments` / `getDocument` / `getDocumentView` / `upsertDocument` / `deleteDocument` / `getAtlas` / `renderT3View`） |
| `src/adapters` | 内側の層 + Node/SDK | `fs`（1文書1ファイル `<id>.md`・原子リネーム・ID単位ロック・部分破損耐性）、`memory`、`mcp`、`http`（Context Atlas ライブビューア）、`cli` |

## クイックスタート（初回セットアップ）

### 方法 A: エージェントにセットアップを任せる（推奨）

エージェントに [skills/install-context-atlas/SKILL.md](skills/install-context-atlas/SKILL.md) を渡すか、導入済みなら `$install-context-atlas` を実行します。Node `>=24` の確認、`npm install && npm run check`、同梱スキルのインストール、`t3_mcp_server_update` による MCP サーバー登録、stdio 起動確認までを自動で行います。

### 方法 B: 手動 CLI セットアップ

```sh
npm install
npm run check
npm run install:skills
```

`npm run install:skills` は [skills/context-atlas/SKILL.md](skills/context-atlas/SKILL.md) と [skills/install-context-atlas/SKILL.md](skills/install-context-atlas/SKILL.md) を `~/.agents/skills/` および検出された `~/.claude/skills`・`~/.codex/skills`・T3 Antigravity のスキルディレクトリへリンクします（コピーしたい場合は `-- --copy`、事前確認は `-- --dry-run`）。

同梱のサンプル文書（`docs/context`）に対する CLI 実行例:

```sh
node dist/adapters/cli/main.js list
node dist/adapters/cli/main.js render-html --out /tmp/context-view.html
node dist/adapters/cli/main.js serve --port 4173
```

## T3 Code での使い方

### 1. T3 Preview パネルで開く（通常は手動 `serve` 不要）

**MCP による自動起動（推奨・`serve` 不要）:**
T3 Code に `context-manager` MCP サーバーが登録されていれば、手動で `serve` を起動しておく必要はありません。エージェントが `context_get_atlas` を呼び出すと、ローカルループバックの空きポートで Context Atlas ビューアが自動起動され（プロジェクトごとに分離・セッション終了時に自動停止）、返却された `viewer: { port, url, path, fullUrl }` をそのまま T3 の `preview_open` に渡してパネル表示できます。

**手動で固定ポート起動したい場合（任意）:**
T3 Code を通さず通常のブラウザから常時閲覧したい場合だけ `serve` を使います。

```sh
node <repo>/dist/adapters/cli/main.js serve --dir ./docs/context --port 4173
```

T3 Code の Preview パネル（Linux/Windows: `Ctrl + Shift + J`、Mac: `Cmd + Shift + J`）またはブラウザで次を開きます。

- `http://127.0.0.1:4173/`
- 文書・ER エンティティ・表示モード・タブ指定のディープリンク:
  `http://127.0.0.1:4173/?doc=context-document-spec&entity=ContextDocument&mode=context&tab=er`
  （`mode`: `context` | `logical` | `physical`、`tab`: `er` | `spec` | `backlinks` | `diagnostics`）

T3 Code からワンクリック起動したい場合は、プロジェクトの **Scripts** 設定に上記 `serve` コマンドを登録しておけます。

セキュリティ設計: `127.0.0.1` のみにバインドし、localhost `Host` 検証・厳格な CSP を適用しています。`POST /api/documents` では同一オリジン localhost `Origin`・`application/json` `Content-Type`・ボディサイズ上限（`BODY_MAX_LENGTH + 32768`）・境界での単一 Zod 検証を強制します。

### 2. MCP サーバー登録とインライン `html_render`

T3 Code への stdio MCP サーバー登録は `t3_mcp_server_update` で行います（nvm 環境では Node `>=24` の絶対パスを指定してください）。

```json
{
  "command": "node",
  "args": ["<repo>/dist/adapters/cli/main.js", "mcp"]
}
```

`--dir` を省略した場合、現在のワークスペース直下の `./docs/context`（または環境変数 `CONTEXT_MANAGER_DIR`）を参照します。

公開される MCP ツール:

- `context_list_documents` — 検索・フィルタ付き文書一覧
- `context_get_document` — 文書本文を含む単体取得
- `context_get_atlas` — ER エンティティ・辺・バックリンク・診断・自動起動ビューア URL を取得
- `context_upsert_document` — 文書の作成・部分更新（楽観ロック対応）
- `context_delete_document` — 文書の削除
- `context_render_t3_view` — T3 の `html_preview` / `html_render` 用自己完結 HTML を生成

## 検証・テスト

```sh
npm run check
```

`npm run check` は以下を一括実行します。

- `tsc --noEmit`（型チェック）
- `node scripts/check-boundaries.mjs`（依存境界・循環参照チェック）
- `vitest run`（全ユニット・結合テスト）
- `tsc -p tsconfig.build.json`（ビルド）
