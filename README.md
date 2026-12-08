# context-manager (Context Atlas)

コーディングエージェント向けの Markdown コンテキスト & ER アトラスです。Ports & Adapters による厳密な層分離、最小限のランタイム依存、および T3 Code（Preview パネル・MCP・インライン `html_render`）からの快適な閲覧・編集に対応しています。

## 主な機能

- **Context Atlas ライブビューア**
  - **T3 Preview パネル向けレスポンシブ設計**: 縦長パネル（幅 `<= 1040px`）では、上部に全体表示の ER キャンバス、下部に詳細タブ、左上の `索引` ボタンから開くスライドオーバードロワーへ自動切り替え。横長画面（`> 1040px`）では 3 ペインを並列表示します。
  - **`dynamic-er` & Mermaid 図表キャンバス**: Markdown 内の ```` ```er ```` JSON ブロックから決定論的なレイヤー型 ER 図を自動生成するのに加え、```` ```mermaid ```` ブロック（ユースケース図・シーケンス図・状態遷移図・フローチャート等）もローカル配信の Mermaid ランタイム（外部 CDN 不使用・`securityLevel: "strict"`・Dark/Light テーマ連動）で描画します。中央キャンバスの `ER図` / `図表` 切替、右ペイン内のインライン表示、拡大ズームモーダル、原文トグル、構文エラー時の原文フォールバックに対応しています。
  - **コンテキスト索引**: `仕様` (`spec`)、`Skills` (`skill`)、`決定` (`decision`)、`設計・ガイド` (`architecture` / `guide` / `reference` / `note`) でグルーピング。全文検索、`すべて` / `ERと接続` スコープ切替、カテゴリ絞り込み、孤立文書・更新状態のステータスバーを備えます。
  - **複数プロジェクト切替 & リモート Git 同期**: 設定ファイル（`~/.config/context-manager/config.json`）に複数のローカルディレクトリやリモート Git リポジトリを登録しておくと、トップバーのドロップダウンから 1 画面で切り替えられ、Git プロジェクトでは `同期` ボタンで最新仕様をワンクリック取得できます（`autoPush: true` で編集時の自動 commit / push にも対応）。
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
| `src/adapters` | 内側の層 + Node/SDK | `fs`（1文書1ファイル `<id>.md`・原子リネーム・ID単位ロック・部分破損耐性）、`git`（リモート Git 自動 clone・fast-forward pull 同期・任意 autoPush）、`remote`（共有 Context Atlas サーバーへの HTTP/Bearer 接続）、`config`（マルチプロジェクト設定・作業ディレクトリ／Git リモート自動判定）、`memory`、`mcp`、`http`（Context Atlas ライブビューア・トークン認証）、`cli` |

## クイックスタート（初回セットアップ）

### 方法 A: エージェントにセットアップを任せる（推奨）

エージェントに [skills/install-context-atlas/SKILL.md](skills/install-context-atlas/SKILL.md) を渡すか、導入済みなら `$install-context-atlas` を実行します。Node `>=24` の確認、`npm install && npm run check`、同梱スキルのインストール、`t3_mcp_server_update` による MCP サーバー登録、stdio 起動確認までを自動で行います。

### 方法 B: 手動 CLI セットアップ

```sh
npm install
npm run check
npm run install:skills
```

`npm run install:skills` は [skills/context-atlas/SKILL.md](skills/context-atlas/SKILL.md) と [skills/install-context-atlas/SKILL.md](skills/install-context-atlas/SKILL.md) を `~/.agents/skills/` および検出された `~/.claude/skills`・`~/.codex/skills`・T3 Antigravity のスキルディレクトリへリンクします（Linux/macOS ではシンボリックリンク、Windows では管理者権限不要のディレクトリジャンクションを自動作成。コピーしたい場合は `-- --copy`、事前確認は `-- --dry-run`）。

同梱のサンプル文書（`docs/context`）に対する CLI 実行例:

```sh
node dist/adapters/cli/main.js list
node dist/adapters/cli/main.js render-html --out /tmp/context-view.html
node dist/adapters/cli/main.js serve --port 4173
```

## 複数プロジェクト・リモート Git リポジトリ設定

ローカルの複数案件や GitHub 等のリモート仕様リポジトリを 1 つの画面で切り替えたい場合、CLI からプロジェクトを登録します（デフォルト保存先: `~/.config/context-manager/config.json`、環境変数 `CONTEXT_MANAGER_CONFIG` または `--config` で変更可能）。

```sh
# ローカルの仕様ディレクトリを登録
node dist/adapters/cli/main.js projects add-local \
  --id my-app --name "My App" --dir /path/to/my-app/docs/context --default

# リモートの Git リポジトリ（GitHub 等）を登録
node dist/adapters/cli/main.js projects add-git \
  --id shared-specs --name "Shared Specs" \
  --repo git@github.com:org/specs.git --branch main --subdir docs/context

# リモートの共有 Context Atlas Web サーバーへ接続（トークンは環境変数参照を推奨）
node dist/adapters/cli/main.js projects add-remote \
  --id team-atlas --name "Team Atlas" \
  --url https://atlas.example.com --remote-project shared-specs \
  --token-env CONTEXT_ATLAS_TOKEN

# 一覧確認 / 手動同期
node dist/adapters/cli/main.js projects list
node dist/adapters/cli/main.js projects sync
```

- Web UI ではトップ `/`（複数プロジェクト時）または `/projects` にプロジェクト一覧ハブが表示され、各プロジェクトは独立した URL（`/projects/<projectId>`・`/projects/<projectId>/docs/<docId>`）を持ちます。ヘッダーのプロジェクトメニューや文書一覧はすべて実リンク（`<a href>`）のため、新規タブ起動・URL共有・戻る／進むがそのまま機能し、Git / Remote ソース選択時は `同期` ボタンが表示されます（旧 `/?project=...&doc=...` URL は正規 URL へ自動リダイレクトされます）。
- 開発中に MCP（`context-manager mcp`）を起動すると、現在の作業ディレクトリや `git remote origin` から該当プロジェクトを自動選択し、必要に応じて他プロジェクトも `project` 引数で横断参照できます。`remote` プロジェクトでは `context_get_atlas` が共有 Web アプリの直接リンク（`remoteWebUrl`）も返します。
- `--auto-push` を付けて登録した Git プロジェクトは、UI・CLI・MCP からの保存時に自動で commit & push します。

### 常駐 Web アプリとして公開・共有する（VPS / Tailscale 等）

デフォルトでは `127.0.0.1` のみ待受ですが、`--host`・`--allow-host`・`--token`（または環境変数 `CONTEXT_MANAGER_ALLOWED_HOSTS` / `CONTEXT_MANAGER_TOKEN`）を指定すると、VPS や Tailscale 上に常駐する共有 Context Atlas Web アプリとして運用できます。

```sh
CONTEXT_MANAGER_TOKEN="your-long-secret-token" \
node dist/adapters/cli/main.js serve \
  --host 0.0.0.0 --port 4173 \
  --allow-host atlas.example.com
```

- ブラウザからのアクセス時はサインイン画面（トークン入力 → `HttpOnly; SameSite=Lax` セッション Cookie）を表示します。
- CLI / MCP（`type: "remote"`）からは `Authorization: Bearer <token>` で安全に接続できます。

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

- プロジェクト一覧 / 単一プロジェクト入口: `http://127.0.0.1:4173/`（単一プロジェクト時は `/projects/default` へリダイレクト、複数プロジェクト時は一覧ハブを表示）
- プロジェクト別・文書別パーマリンク:
  `http://127.0.0.1:4173/projects/default/docs/context-document-spec?entity=ContextDocument&mode=physical&tab=er`
  （プロジェクト・文書IDはパスで独立。省略可能な表示ヒントのみクエリ：`entity`, `mode=logical|physical`, `tab=er|backlinks|diagnostics`。検索やタグ・カテゴリ絞り込みはプロジェクト内の画面状態に留まります）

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

- `context_list_projects` — 登録済みローカル／リモート Git プロジェクト一覧と既定プロジェクトを取得
- `context_sync_project` — リモート Git プロジェクトを fetch / fast-forward pull で同期
- `context_list_documents` — 検索・フィルタ付き文書一覧（`project` 指定可）
- `context_get_document` — 文書本文を含む単体取得（`project` 指定可）
- `context_get_atlas` — ER エンティティ・辺・バックリンク・診断・自動起動ビューア URL（`?project=...` 付き）を取得
- `context_upsert_document` — 文書の作成・部分更新（楽観ロック対応、`project` 指定可）
- `context_delete_document` — 文書の削除（`project` 指定可）
- `context_render_t3_view` — T3 の `html_preview` / `html_render` 用自己完結 HTML を生成（`project` 指定可）

## 検証・テスト

```sh
npm run check
```

`npm run check` は以下を一括実行します。

- `tsc --noEmit`（型チェック）
- `node scripts/check-boundaries.mjs`（依存境界・循環参照チェック）
- `vitest run`（全ユニット・結合テスト）
- `tsc -p tsconfig.build.json`（ビルド）
