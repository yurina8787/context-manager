# Vertical T3 Preview Panel Layout

When the viewport width is `<= 1040px` (matching T3 Code's vertical right-side Preview panel, typically around `500x868`), Context Atlas adapts into a stacked layout: the `dynamic-er` canvas stays on top with auto-fit zoom enabled so all entities are readable without horizontal scroll, the detail pane sits underneath with `ER詳細`/`仕様`/`バックリンク`/`検査` tabs, the desktop bottom dock is hidden, and the left index collapses into a slide-over `索引` drawer.

## Sub-features

- At `500x868`, the bottom hover dock is hidden (`dockVisible: false`), the ER stage auto-fits (`stageTransform` uses `scale(...)` and the toggle button reads `100%`), and the `索引` drawer starts closed (`drawerOpen: false`).
- Clicking `[data-atlas-toggle-fit]` toggles between auto-fit (`100%` label, scaled stage) and actual size (`全体` label, `stageTransform: "none"`).
- Clicking `[data-atlas-toggle-drawer]` slides open the index sidebar (`drawerOpen: true`, `sidebarRect.x === 0`).
- Selecting a document inside the drawer updates the detail pane and automatically closes the drawer (`drawerOpen: false`).
- Clicking an ER card in narrow layout automatically activates the `ER詳細` tab (`activeTab: "er"`).

## How to get to it (user POV)

Open the Context Atlas URL in T3 Code's vertical Preview panel (or resize a browser window to `500x868`). Toggle zoom between `100%` and `全体`, open `索引 (7)` from the top bar, choose a document, and click an ER card in the top canvas.

## Driving it with verify-driver

Preconditions: See [Baseline preconditions](./README.md#baseline-preconditions). Run with a live `$RUN_ID` seeded from `./docs/context`.

- **Verify stacked vertical layout, zoom toggle, drawer open/select/auto-close, and raw Markdown toggle:**
  ```sh
  node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs browser \
    --run-id "$RUN_ID" \
    --url-path "/" \
    --viewport "500x868" \
    --name "vertical-panel" \
    --steps '[
      {"action":"snapshot","label":"initial"},
      {"action":"screenshot","label":"initial"},
      {"action":"click","selector":"[data-atlas-toggle-fit]","label":"toggle-100-percent"},
      {"action":"snapshot","label":"zoom-100"},
      {"action":"click","selector":"[data-atlas-toggle-fit]","label":"toggle-fit-again"},
      {"action":"snapshot","label":"zoom-fit"},
      {"action":"click","selector":"[data-atlas-toggle-drawer]","label":"open-drawer"},
      {"action":"wait","ms":250,"label":"drawer-transition"},
      {"action":"snapshot","label":"drawer-open"},
      {"action":"screenshot","label":"drawer-open"},
      {"action":"click","selector":"[data-cm-select=\"architecture\"]","label":"select-architecture"},
      {"action":"wait","ms":250,"label":"drawer-close-transition"},
      {"action":"snapshot","label":"after-select"},
      {"action":"click","selector":"[data-atlas-tab=\"spec\"]","label":"open-spec-tab"},
      {"action":"click","selector":"[data-atlas-toggle-raw]","label":"toggle-raw"},
      {"action":"snapshot","label":"raw-visible"},
      {"action":"screenshot","label":"raw-visible"}
    ]'
  ```
  Observable results:
  - `initial`: `viewport: { width: 500, height: 868 }`, `dockVisible: false`, `drawerOpen: false`, `fitButtonLabel: "100%"`, `stageTransform` starts with `"scale("`.
  - `zoom-100`: `fitButtonLabel: "全体"`, `stageTransform: "none"`.
  - `zoom-fit`: `fitButtonLabel: "100%"`, `stageTransform` starts with `"scale("`.
  - `drawer-open`: `drawerOpen: true`, `sidebarRect.x === 0`.
  - `after-select`: `drawerOpen: false`, `detailPath: "docs/context/architecture.md"`.
  - `raw-visible`: `activeTab: "spec"`, `rawVisible: true`.
  - Visually inspect `vertical-panel-initial.png`, `vertical-panel-drawer-open.png`, and `vertical-panel-raw-visible.png` to confirm zero clipped controls or badge overflow.

## Gotchas

- The drawer uses a CSS slide transition; wait `250ms` after clicking `[data-atlas-toggle-drawer]` before capturing a screenshot so `sidebarRect.x` settles at `0`.
- If the seeded directory has zero ER entities (`--seed empty`), `[data-atlas-stage]` is absent and the empty state `[data-atlas-canvas-empty]` renders instead.
- Never verify narrow-panel behavior at `1280x800`; the responsive breakpoint is `max-width: 1040px`.
