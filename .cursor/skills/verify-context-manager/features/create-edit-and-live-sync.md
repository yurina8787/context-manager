# Create, Edit, and Live SSE Sync

Users can create a new Markdown specification directly in the browser via `+ 仕様を追加` (including ` ```er ` entity blocks), edit an existing specification via `編集`, or write/update Markdown documents from the CLI (`upsert`). Changes persist immediately to `<dataDir>/<id>.md` on disk, update the ER canvas and index in place, and propagate automatically over `/api/events` (SSE) to connected viewers.

## Sub-features

- Clicking `+ 仕様を追加` opens `[data-atlas-modal]`; filling fields and clicking `保存` (`POST /api/documents`) writes `<dataDir>/<id>.md`, closes the modal, selects the new document, and renders any new ER entity card on the canvas.
- Clicking `編集` opens the modal pre-populated with the active document's frontmatter and body; saving updates the file on disk with optimistic concurrency (`expectedUpdatedAt`).
- Running `cli -- upsert ...` against the disposable `dataDir` triggers filesystem watch + SSE (`/api/events`) so the viewer shows the new or updated document without manual reload.
- Every mutation is verified both on disk (`<dataDir>/<id>.md`) and from a second read-only interface (`GET /api/documents/<id>` or `verify-driver.mjs cli -- get <id>`).

## How to get to it (user POV)

In the Context Atlas top bar, click `+ 仕様を追加` to create a spec, or select a document and click `編集` in the detail header. To observe live sync, leave the viewer open while modifying a file via CLI or MCP.

## Driving it with verify-driver

Preconditions: See [Baseline preconditions](./README.md#baseline-preconditions). Run with a live `$RUN_ID` seeded from `./docs/context`. Read `dataDir` and `url` from the `launch` or `doctor` output.

- **Create a new spec with an ER entity via `+ 仕様を追加` modal (`1280x800`):**
  ```sh
  node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs browser \
    --run-id "$RUN_ID" \
    --url-path "/" \
    --viewport "1280x800" \
    --name "create-spec" \
    --steps '[
      {"action":"click","selector":"[data-atlas-open-modal]","label":"open-modal"},
      {"action":"snapshot","label":"modal-open"},
      {"action":"fill","selector":"[data-atlas-form] [name=\"id\"]","value":"billing-invoice-spec","label":"fill-id"},
      {"action":"fill","selector":"[data-atlas-form] [name=\"title\"]","value":"Billing Invoice Spec","label":"fill-title"},
      {"action":"fill","selector":"[data-atlas-form] [name=\"summary\"]","value":"Invoice entity linked to ContextDocument","label":"fill-summary"},
      {"action":"fill","selector":"[data-atlas-form] [name=\"tags\"]","value":"billing, spec","label":"fill-tags"},
      {"action":"fill","selector":"[data-atlas-form] [name=\"body\"]","value":"> [!DECIDED]\n> Invoices reference [[context-document-spec]].\n\n```er\n{\"entity\":\"Invoice\",\"logicalName\":\"請求書\",\"kind\":\"table\",\"fields\":[{\"name\":\"id\",\"type\":\"string\",\"key\":\"pk\"}],\"relations\":[{\"to\":\"ContextDocument\",\"label\":\"described by\",\"cardinality\":\"1:1\"}]}\n```","label":"fill-body"},
      {"action":"click","selector":"[data-atlas-submit]","label":"submit-form"},
      {"action":"wait","selector":"[data-atlas-entity=\"Invoice\"]","timeoutMs":5000,"label":"wait-invoice-node"},
      {"action":"snapshot","label":"after-create"},
      {"action":"screenshot","label":"after-create"}
    ]'
  ```
  Observable results:
  - `modal-open`: `modalOpen: true`.
  - `after-create`: `modalOpen: false`, `detailTitle: "Billing Invoice Spec"`, `detailPath: "docs/context/billing-invoice-spec.md"`, `entityPositions.Invoice` exists, `visibleIndexItems` includes `"billing-invoice-spec"`.

- **Verify persistence on disk and from a second read-only interface (CLI + HTTP API):**
  ```sh
  test -f "/tmp/cm-verify-$RUN_ID/billing-invoice-spec.md"
  node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs cli \
    --run-id "$RUN_ID" \
    --name "get-billing-invoice" \
    -- get billing-invoice-spec --json
  ```
  Observable results:
  - `/tmp/cm-verify-$RUN_ID/billing-invoice-spec.md` exists on disk.
  - `cli-get-billing-invoice.json` exits `0` and returns the saved `title`, `summary`, `tags`, and ` ```er ` block.

- **Edit the document via `編集` and verify CLI `upsert` updates the viewer:**
  ```sh
  node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs browser \
    --run-id "$RUN_ID" \
    --url-path "/?doc=billing-invoice-spec" \
    --viewport "1280x800" \
    --name "edit-spec" \
    --steps '[
      {"action":"click","selector":"[data-atlas-edit-doc]","label":"open-edit"},
      {"action":"fill","selector":"[data-atlas-form] [name=\"title\"]","value":"Billing Invoice Spec v2","label":"update-title"},
      {"action":"click","selector":"[data-atlas-submit]","label":"save-edit"},
      {"action":"wait","ms":400,"label":"wait-save"},
      {"action":"snapshot","label":"after-edit"}
    ]'
  node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs cli \
    --run-id "$RUN_ID" \
    --name "cli-upsert" \
    -- upsert cli-live-note --title "CLI Live Note" --category note --summary "Created via CLI" --body "See [[architecture]]." --json
  ```
  Observable results:
  - `after-edit`: `modalOpen: false`, `detailTitle: "Billing Invoice Spec v2"`.
  - `cli-cli-upsert.json` exits `0`; opening `/` or fetching `GET /api/documents/cli-live-note` on our run's URL returns `"CLI Live Note"`.

## Gotchas

- Document IDs must be lowercase kebab-case (`[a-z0-9]+(?:-[a-z0-9]+)*`). Submitting uppercase or underscore characters shows a validation alert in `[data-atlas-modal-error]` and refuses to save.
- `edit` sends `expectedUpdatedAt` from the currently loaded snapshot. If a CLI edit happened concurrently, saving in an older tab returns a `conflict` error by design.
- Filesystem watchers debounce slightly (`~100ms`); wait `300-400ms` after disk writes before asserting SSE-driven DOM updates.
