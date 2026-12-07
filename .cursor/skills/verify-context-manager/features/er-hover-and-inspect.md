# ER Hover Highlighting and Click-to-Inspect

In the Context Atlas viewer, hovering an ER entity card highlights its connected relation edges and neighbor cards while dimming unrelated cards, without popping up an overlay over the diagram or changing the currently inspected entity. Clicking an ER card pins that entity, displays its fields and relations in `ER詳細` (or the bottom dock on desktop), and syncs the specification pane to the defining document. Users can also switch between `コンテキスト`, `論理`, and `物理` modes and drag cards with a one-click reset.

## Sub-features

- Hovering an ER card sets `is-hovered`, marks neighbors `is-neighbor`, highlights connected SVG edges (`is-highlighted`), and leaves the selected entity and overlays unchanged (`dockVisible: false` on narrow panels).
- Moving the pointer off the ER card clears all hover highlight classes.
- Clicking an ER card selects it (`is-selected`), updates the detail title/path to its defining Markdown document, and updates `ER詳細` (narrow) or the bottom dock (wide).
- Switching `コンテキスト` / `論理` / `物理` mode updates the entity field table headers (for example adding `物理型` in `物理` mode) and node labels (`論理` mode shows logical names).
- Dragging an ER card moves its `left`/`top` position without triggering a click selection, and `初期化` restores default positions.

## How to get to it (user POV)

Open the live Context Atlas viewer URL (in either a narrow T3 Preview panel or a wide desktop browser). Move the cursor over any ER card in the `dynamic-er` canvas to trace relationships, click a card to read its fields and spec, toggle the mode pills (`コンテキスト` / `論理` / `物理`), or drag a card and click `初期化`.

## Driving it with verify-driver

Preconditions: See [Baseline preconditions](./README.md#baseline-preconditions). Run with a live `$RUN_ID` seeded from `./docs/context`.

- **Hover highlights edges without overlay, then click selects entity and switches to physical mode (narrow `500x868`):**
  ```sh
  node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs browser \
    --run-id "$RUN_ID" \
    --url-path "/" \
    --viewport "500x868" \
    --name "er-hover-inspect-narrow" \
    --steps '[
      {"action":"snapshot","label":"initial"},
      {"action":"hover","selector":"[data-atlas-entity=\"AtlasGraph\"]","label":"hover-atlas-graph"},
      {"action":"snapshot","label":"hovered"},
      {"action":"screenshot","label":"hovered"},
      {"action":"moveAway","label":"leave-hover"},
      {"action":"snapshot","label":"unhovered"},
      {"action":"click","selector":"[data-atlas-entity=\"AtlasGraph\"]","label":"click-atlas-graph"},
      {"action":"snapshot","label":"clicked"},
      {"action":"screenshot","label":"clicked"},
      {"action":"click","selector":"button[data-atlas-mode=\"physical\"]","label":"mode-physical"},
      {"action":"snapshot","label":"physical"},
      {"action":"screenshot","label":"physical"}
    ]'
  ```
  Observable results in `.verify-artifacts/$RUN_ID/er-hover-inspect-narrow-*.json` and `.png`:
  - `hovered`: `hoveredNodes: ["AtlasGraph"]`, `highlightedEdges` is non-empty, `dockVisible: false`, `erPanelEntity` still matches `initial.erPanelEntity` (hover did not overwrite selection).
  - `unhovered`: `hoveredNodes: []`, `highlightedEdges: []`.
  - `clicked`: `selectedNodes: ["AtlasGraph"]`, `activeTab: "er"`, `erPanelVisible: true`, `erPanelEntity: "AtlasGraph"`, `detailPath: "docs/context/atlas-graph-spec.md"`.
  - `physical`: `activeMode: "physical"`, `erPanelHeadings` contains `"物理型"`.
  - `er-hover-inspect-narrow-transcript.json` has `ok: true` and `consoleErrors: []`.

- **Desktop 3-pane dock inspection, drag move, and layout reset (`1280x800`):**
  ```sh
  node .cursor/skills/verify-context-manager/scripts/verify-driver.mjs browser \
    --run-id "$RUN_ID" \
    --url-path "/" \
    --viewport "1280x800" \
    --name "er-desktop-drag" \
    --steps '[
      {"action":"snapshot","label":"before"},
      {"action":"drag","selector":"[data-atlas-entity=\"DocumentFile\"]","dx":48,"dy":32,"label":"drag-node"},
      {"action":"snapshot","label":"after-drag"},
      {"action":"click","selector":"[data-atlas-reset-layout]","label":"reset-layout"},
      {"action":"snapshot","label":"after-reset"},
      {"action":"screenshot","label":"after-reset"}
    ]'
  ```
  Observable results:
  - `before`: `dockVisible: true` (desktop shows the bottom dock).
  - `after-drag`: `entityPositions.DocumentFile` changed from `before.entityPositions.DocumentFile`, while `selectedNodes` did not switch to `DocumentFile` (drag suppresses click).
  - `after-reset`: `entityPositions.DocumentFile` matches `before.entityPositions.DocumentFile`.

## Gotchas

- `verify-driver.mjs` does not call `scrollIntoView` on nodes inside `[data-atlas-stage]` so hovering scaled nodes does not shift canvas coordinates. Always ensure the target entity is visible in the canvas (in narrow viewports auto-fit is enabled by default).
- Clicking a node after dragging within 0ms is intentionally suppressed by `suppressEntityClickName` so dragging never accidentally navigates away from the active spec.
- Hover uses `mouseover`/`mouseout` on `[data-atlas-entity]`. Always include a `moveAway` step (pointer to `4,4`) if you want to verify hover cleanup before the next action.
