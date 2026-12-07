# Search, Backlinks, and Diagnostics

Context Atlas indexes every document's title, tags, summary, body, and ER entity names for instant filtering, resolves `[[doc-id]]` wiki links into clickable navigation and reverse `バックリンク` cards, and surfaces non-fatal problems in the `検査` tab (orphan documents, broken wiki links, broken ER relations, invalid filenames, and malformed frontmatter) without hiding valid documents.

## Sub-features

- Typing in `[data-cm-search]` filters `visibleIndexItems` in real time across titles, tags, body text, and ER entity names.
- Clicking `[data-atlas-scope="er"]` narrows the index list to documents connected to at least one ER entity; `[data-atlas-scope="all"]` restores all documents.
- Clicking a `[[doc-id]]` link (`a[data-cm-doc-link="<id>"]`) in the `仕様` panel navigates directly to that document.
- Opening `[data-atlas-tab="backlinks"]` lists incoming wiki links pointing to the currently selected document.
- Injecting an orphan Markdown document, an invalid filename (`Bad_Name.md`), and a broken frontmatter file into the disposable `dataDir` surfaces diagnostics in `[data-atlas-diag-summary]`, `[data-atlas-tab="diagnostics"]`, and `[data-viewer-alert]` while all valid documents remain usable.

## How to get to it (user POV)

Use the top search bar, toggle `すべて` / `ERと接続` in the sidebar (or inside the `索引` drawer on narrow viewports), click `[[...]]` links inside a specification, and switch between `バックリンク` and `検査` tabs in the detail pane.

## Driving it with verify-driver

Preconditions: See [Baseline preconditions](./README.md#baseline-preconditions). Run with a live `$RUN_ID` seeded from `./docs/context`.

- **Search filtering, `ERと接続` scope toggle, wiki-link navigation, and `バックリンク` tab (`1280x800`):**
  ```sh
  node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs browser \
    --run-id "$RUN_ID" \
    --url-path "/?doc=atlas-graph-spec" \
    --viewport "1280x800" \
    --name "search-and-backlinks" \
    --steps '[
      {"action":"snapshot","label":"initial"},
      {"action":"fill","selector":"[data-cm-search]","value":"AtlasGraph","label":"search-atlas-graph"},
      {"action":"snapshot","label":"filtered"},
      {"action":"fill","selector":"[data-cm-search]","value":"","label":"clear-search"},
      {"action":"click","selector":"[data-atlas-scope=\"er\"]","label":"scope-er"},
      {"action":"snapshot","label":"scope-er"},
      {"action":"click","selector":"[data-atlas-scope=\"all\"]","label":"scope-all"},
      {"action":"click","selector":"[data-atlas-tab=\"backlinks\"]","label":"open-backlinks"},
      {"action":"snapshot","label":"backlinks"},
      {"action":"click","selector":"[data-atlas-tab=\"spec\"]","label":"open-spec"},
      {"action":"click","selector":"a[data-cm-doc-link=\"context-document-spec\"]","label":"follow-wiki-link"},
      {"action":"snapshot","label":"after-wiki-link"},
      {"action":"screenshot","label":"after-wiki-link"}
    ]'
  ```
  Observable results:
  - `filtered`: `visibleIndexItems` shrinks to items matching `AtlasGraph` (including `"atlas-graph-spec"`).
  - `scope-er`: `visibleIndexItems` includes only ER-connected docs (fewer than `initial.visibleIndexItems`).
  - `backlinks`: `activeTab: "backlinks"`, `backlinksCount` is non-zero (`"1"` or more).
  - `after-wiki-link`: `detailPath: "docs/context/context-document-spec.md"`.

- **Fault injection into disposable `dataDir` to verify `検査` diagnostics and resilient warning banner:**
  ```sh
  cat > "/tmp/cm-verify-$RUN_ID/orphan-note.md" <<'EOF'
  ---
  id: orphan-note
  title: Orphan Diagnostic Note
  category: note
  status: active
  tags: [diag]
  summary: Unlinked note with broken reference
  createdAt: 2026-01-01T00:00:00.000Z
  updatedAt: 2026-01-01T00:00:00.000Z
  ---

  Broken link: [[does-not-exist]]
  EOF
  printf '# invalid filename\n' > "/tmp/cm-verify-$RUN_ID/Bad_Name.md"
  printf -- '---\nid: broken-doc\n---\nmissing title\n' > "/tmp/cm-verify-$RUN_ID/broken-doc.md"

  node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs browser \
    --run-id "$RUN_ID" \
    --url-path "/" \
    --viewport "1280x800" \
    --name "diagnostics" \
    --steps '[
      {"action":"click","selector":"[data-atlas-tab=\"diagnostics\"]","label":"open-diagnostics"},
      {"action":"snapshot","label":"diagnostics"},
      {"action":"screenshot","label":"diagnostics"}
    ]'
  ```
  Observable results:
  - `diagnostics`: `activeTab: "diagnostics"`, `Number(diagnosticsCount) >= 4` (orphan document, broken wiki link, invalid filename, invalid document), `diagSummary` is no longer `"問題なし"`, `warningAlert` mentions skipped files (`Bad_Name.md`, `broken-doc.md`), and `visibleIndexItems` still contains all 7 valid seeded docs plus `"orphan-note"`.

## Gotchas

- Never inject test fault files into `./docs/context` — always write them into `/tmp/cm-verify-$RUN_ID/`.
- On narrow viewports (`<= 1040px`), `[data-atlas-scope]` and `[data-atlas-diag-summary]` live inside the slide-over `索引` drawer, so open `[data-atlas-toggle-drawer]` first if testing those controls at `500x868`.
- `a[data-cm-doc-link="..."]` only exists when the active document's `仕様` tab is visible and its Markdown body contains `[[<id>]]`.
