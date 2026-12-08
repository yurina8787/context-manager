import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { renderProjectsHubPage, renderViewerPage } from "../../src/adapters/http/viewer-page.js";
import { InMemoryDocumentRepository } from "../../src/adapters/memory/in-memory-document-repository.js";
import { ContextService } from "../../src/app/context-service.js";
import type { ProjectId } from "../../src/contracts/workspace-schemas.js";
import { FakeClock } from "../support/clock.js";
import { documentId, makeDocument } from "../support/documents.js";

function extractScriptBodies(html: string): Array<{ attrs: string; body: string }> {
  return [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map((match) => ({
    attrs: match[1] ?? "",
    body: match[2] ?? "",
  }));
}

class FakeElement {
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  parentElement: FakeElement | null = null;
  hidden = false;
  disabled = false;
  readOnly = false;
  textContent = "";
  innerHTML = "";
  value = "";
  scrolled = false;

  constructor(tag: string, attrs: Record<string, string> = {}, text = "") {
    this.tagName = tag.toUpperCase();
    for (const [k, v] of Object.entries(attrs)) {
      this.setAttribute(k, v);
    }
    this.textContent = text;
  }

  append(...nodes: FakeElement[]): this {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
    return this;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name.startsWith("data-")) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = value;
    }
  }

  scrollIntoView(): void {
    this.scrolled = true;
  }

  addEventListener(): void {
    // No-op for direct button listeners when delegated handlers aren't needed
  }

  matches(selector: string): boolean {
    const trimmed = selector.trim();
    const match = /^([a-z]+)?(?:\[([^=\]]+)(?:="([^"]*)")?\])?$/i.exec(trimmed);
    if (!match) return false;
    const [, tag, attr, attrValue] = match;
    if (tag !== undefined && tag.toUpperCase() !== this.tagName) return false;
    if (attr !== undefined) {
      if (!this.attrs.has(attr)) return false;
      if (attrValue !== undefined && this.attrs.get(attr) !== attrValue) return false;
    }
    return true;
  }

  closest(selector: string): FakeElement | null {
    let cursor: FakeElement | null = this;
    while (cursor !== null) {
      if (cursor.matches(selector)) return cursor;
      cursor = cursor.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const found: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

async function buildSampleSnapshot() {
  const docs = [
    makeDocument({
      id: "order-spec",
      title: "注文仕様",
      summary: "注文エンティティと状態遷移",
      category: "spec",
      body: [
        "> [!DECIDED]",
        "> 注文は必ず顧客に紐づく。",
        "",
        "関連: [[customer-spec]]",
        "",
        "```er",
        JSON.stringify({
          name: "Order",
          kind: "table",
          logicalName: "注文",
          summary: "Order summary <img src=x onerror=alert(1)>",
          fields: [
            { name: "order_id", logicalName: "注文ID", type: "uuid", key: "pk", nullable: false, description: "主キー" },
            {
              name: "customer_id",
              logicalName: "顧客ID",
              type: "uuid",
              key: "fk",
              nullable: false,
              references: "Customer.customer_id",
              description: "顧客参照",
            },
          ],
          relations: [{ to: "Customer", label: "belongs_to", cardinality: "N:1" }],
        }),
        "```",
      ].join("\n"),
    }),
    makeDocument({
      id: "customer-spec",
      title: "顧客仕様",
      summary: "顧客マスタ定義",
      category: "spec",
      body: [
        "```er",
        JSON.stringify({
          name: "Customer",
          kind: "table",
          logicalName: "顧客",
          fields: [{ name: "customer_id", logicalName: "顧客ID", type: "uuid", key: "pk", nullable: false }],
        }),
        "```",
      ].join("\n"),
    }),
    makeDocument({
      id: "audit-stream",
      title: "監査ストリーム",
      summary: "独立した監査イベント",
      category: "decision",
      body: [
        "```er",
        JSON.stringify({
          name: "AuditEvent",
          kind: "stream",
          logicalName: "監査イベント",
          fields: [{ name: "seq", type: "bigint", key: "pk", nullable: false }],
        }),
        "```",
      ].join("\n"),
    }),
  ];

  const service = new ContextService({ repository: new InMemoryDocumentRepository(docs), clock: new FakeClock() });
  const result = await service.getAtlas({ selectedId: documentId("order-spec") });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("Context Atlas viewer page", () => {
  it("renders the 3-pane Context Atlas shell and strictly escapes hostile ER & document strings", async () => {
    const snapshot = await buildSampleSnapshot();
    const html = renderViewerPage({ title: "Context Atlas", docsDir: "/repo/docs/context", snapshot });
    const outsideScripts = html.replace(/<script(?: [^>]*)?>[\s\S]*?<\/script>/g, "");

    expect(outsideScripts).toContain("dynamic-er");
    expect(outsideScripts).toContain("hover で関連線を強調・クリックで詳細を表示");
    expect(outsideScripts).toContain("+ 仕様を追加");
    expect(outsideScripts).toContain('data-atlas-mode="context"');
    expect(outsideScripts).toContain('data-atlas-mode="logical"');
    expect(outsideScripts).toContain('data-atlas-mode="physical"');
    expect(outsideScripts).toContain('data-atlas-tab="er"');
    expect(outsideScripts).toContain('data-atlas-tab="spec"');
    expect(outsideScripts).toContain('data-atlas-tab="backlinks"');
    expect(outsideScripts).toContain('data-atlas-tab="diagnostics"');
    expect(outsideScripts).toContain('class="cm-callout cm-callout-decided"');
    expect(outsideScripts).toContain('data-atlas-entity="Order"');
    expect(outsideScripts).toContain('data-atlas-entity="Customer"');
    expect(outsideScripts).toContain('data-atlas-entity="AuditEvent"');
    expect(outsideScripts).toContain("ER要素と開く");
    expect(outsideScripts).not.toContain("<img src=x");
    expect(outsideScripts).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("</script><script>");
  });

  it("drives hover ER detail inspection, neighbor highlighting, mode switching, click-to-pin, tabs, raw toggle, and wiki links in VM", async () => {
    const snapshot = await buildSampleSnapshot();
    const html = renderViewerPage({ title: "Context Atlas", docsDir: "/repo/docs/context", snapshot });
    const scripts = extractScriptBodies(html);
    const stateJson = scripts.find((s) => s.attrs.includes("data-atlas-state"))?.body ?? "{}";
    const mainScript = scripts.find((s) => s.body.includes("data-atlas-hover-dock"))?.body ?? "";
    expect(mainScript.length).toBeGreaterThan(0);

    const body = new FakeElement("body");
    const root = new FakeElement("div", { "data-atlas-root": "", "data-atlas-mode": "context" });
    const search = new FakeElement("input", { "data-cm-search": "" });
    const scopeAll = new FakeElement("button", { "data-atlas-scope": "all" });
    const scopeEr = new FakeElement("button", { "data-atlas-scope": "er" });
    const modeContext = new FakeElement("button", { "data-atlas-mode": "context" });
    const modeLogical = new FakeElement("button", { "data-atlas-mode": "logical" });
    const modePhysical = new FakeElement("button", { "data-atlas-mode": "physical" });
    const dock = new FakeElement("section", { "data-atlas-hover-dock": "" });
    const detailTitle = new FakeElement("h1", { "data-atlas-detail-title": "" });
    const detailPath = new FakeElement("div", { "data-atlas-detail-path": "" });
    const pinBadge = new FakeElement("span", { "data-atlas-pin-badge": "" });
    const rawBtn = new FakeElement("button", { "data-atlas-toggle-raw": "" });
    const unpinBtn = new FakeElement("button", { "data-atlas-unpin": "" });
    const focusBtn = new FakeElement("button", { "data-atlas-focus-entity": "" });
    const footerMap = new FakeElement("span", { "data-atlas-footer-map": "" });
    const docsWrap = new FakeElement("div", { "data-atlas-docs": "" });
    const rawView = new FakeElement("pre", { "data-atlas-raw-view": "" });
    const rawCode = new FakeElement("code");
    rawView.append(rawCode);
    const tabEr = new FakeElement("button", { "data-atlas-tab": "er" });
    const tabSpec = new FakeElement("button", { "data-atlas-tab": "spec" });
    const tabBacklinks = new FakeElement("button", { "data-atlas-tab": "backlinks" });
    const tabDiagnostics = new FakeElement("button", { "data-atlas-tab": "diagnostics" });
    const panelEr = new FakeElement("div", { "data-atlas-panel": "er", "data-atlas-er-detail": "" });
    const panelSpec = new FakeElement("div", { "data-atlas-panel": "spec" });
    const panelBacklinks = new FakeElement("div", { "data-atlas-panel": "backlinks", "data-atlas-backlinks-list": "" });
    const panelDiagnostics = new FakeElement("div", { "data-atlas-panel": "diagnostics", "data-atlas-diagnostics-list": "" });
    const blCount = new FakeElement("span", { "data-atlas-tab-count": "backlinks" });
    const diagCount = new FakeElement("span", { "data-atlas-tab-count": "diagnostics" });

    const edgeOrderCustomer = new FakeElement("g", {
      class: "atlas-edge",
      "data-atlas-edge": "Order->Customer:0",
      "data-from": "Order",
      "data-to": "Customer",
    });
    const nodeOrder = new FakeElement("div", {
      class: "atlas-er-node",
      "data-atlas-entity": "Order",
      "data-atlas-doc": "order-spec",
    });
    const nodeCustomer = new FakeElement("div", {
      class: "atlas-er-node",
      "data-atlas-entity": "Customer",
      "data-atlas-doc": "customer-spec",
    });
    const nodeAudit = new FakeElement("div", {
      class: "atlas-er-node",
      "data-atlas-entity": "AuditEvent",
      "data-atlas-doc": "audit-stream",
    });

    const articleOrder = new FakeElement("article", { "data-cm-doc": "order-spec" });
    const articleCustomer = new FakeElement("article", { "data-cm-doc": "customer-spec" });
    const articleAudit = new FakeElement("article", { "data-cm-doc": "audit-stream" });
    const wikiLinkToCustomer = new FakeElement("a", { "data-cm-doc-link": "customer-spec" });
    articleOrder.append(wikiLinkToCustomer);
    docsWrap.append(articleOrder, articleCustomer, articleAudit);

    const stateScript = new FakeElement("script", { "data-atlas-state": "" }, stateJson);
    root.append(
      search,
      scopeAll,
      scopeEr,
      modeContext,
      modeLogical,
      modePhysical,
      edgeOrderCustomer,
      nodeOrder,
      nodeCustomer,
      nodeAudit,
      dock,
      detailTitle,
      detailPath,
      pinBadge,
      rawBtn,
      unpinBtn,
      focusBtn,
      footerMap,
      tabEr,
      tabSpec,
      tabBacklinks,
      tabDiagnostics,
      blCount,
      diagCount,
      panelEr,
      panelSpec,
      panelBacklinks,
      panelDiagnostics,
      docsWrap,
      rawView,
      stateScript,
    );
    body.append(root);

    const listeners = new Map<string, Array<(event: unknown) => void>>();
    let currentUrl = "http://127.0.0.1:4173/";
    const fakeDocument = {
      documentElement: new FakeElement("html"),
      querySelectorAll: (selector: string) => body.querySelectorAll(selector),
      querySelector: (selector: string) => body.querySelector(selector),
      getElementById: () => null,
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(listener);
        listeners.set(type, list);
      },
      dispatchEvent: (event: Record<string, unknown>) => {
        for (const listener of listeners.get(String(event.type)) ?? []) {
          listener(event);
        }
      },
    };
    const fakeWindow: Record<string, unknown> = {
      document: fakeDocument,
      location: {
        get href() {
          return currentUrl;
        },
      },
      history: {
        state: null,
        replaceState: (_state: unknown, _title: string, url: string) => {
          currentUrl = url;
        },
      },
      URL,
      URLSearchParams,
      Array,
      Set,
      Map,
      JSON,
      Date,
      Math,
      String,
      Boolean,
      setTimeout: (fn: () => void) => {
        fn();
        return 0;
      },
    };
    fakeWindow.window = fakeWindow;

    vm.runInContext(mainScript, vm.createContext(fakeWindow));

    // Initial state: order-spec selected, not pinned yet.
    expect(detailTitle.textContent).toBe("注文仕様");
    expect(articleOrder.hidden).toBe(false);
    expect(articleCustomer.hidden).toBe(true);

    // 1. Hovering Customer highlights Customer + Order + edge and dims AuditEvent WITHOUT overwriting the selected detail dock or doc panel.
    fakeDocument.dispatchEvent({ type: "mouseover", target: nodeCustomer });
    expect(nodeCustomer.getAttribute("class")).toContain("is-hovered");
    expect(nodeOrder.getAttribute("class")).toContain("is-neighbor");
    expect(nodeAudit.getAttribute("class")).toContain("is-dimmed");
    expect(edgeOrderCustomer.getAttribute("class")).toContain("is-highlighted");
    expect(dock.getAttribute("data-atlas-dock-entity")).toBe("Order");
    expect(detailTitle.textContent).toBe("注文仕様");

    // 2. Mouseout clears hover dimming while preserving the selected Order details.
    fakeDocument.dispatchEvent({ type: "mouseout", target: nodeCustomer, relatedTarget: null });
    expect(nodeAudit.getAttribute("class")).not.toContain("is-dimmed");
    expect(detailTitle.textContent).toBe("注文仕様");

    // 3. Clicking Customer shows Customer details in both dock and ER tab panel, and switches spec doc.
    fakeDocument.dispatchEvent({ type: "click", target: nodeCustomer });
    expect(dock.getAttribute("data-atlas-dock-entity")).toBe("Customer");
    expect(panelEr.getAttribute("data-atlas-dock-entity")).toBe("Customer");
    expect(dock.innerHTML).toContain("belongs_to");
    expect(detailTitle.textContent).toBe("顧客仕様");
    expect(pinBadge.hidden).toBe(false);
    expect(pinBadge.textContent).toBe("選択中");

    // 4. Clicking Order renders escaped XSS payload safely in dock and ER panel.
    fakeDocument.dispatchEvent({ type: "click", target: nodeOrder });
    expect(dock.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(dock.innerHTML).not.toContain("<img src=x");
    expect(panelEr.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");

    // 5. Mode switch to physical updates dock & ER panel columns to physical schema & syncs URL.
    fakeDocument.dispatchEvent({ type: "click", target: modePhysical });
    expect(dock.innerHTML).toContain("<th>物理型</th>");
    expect(panelEr.innerHTML).toContain("<th>物理型</th>");
    expect(dock.innerHTML).toContain("NOT NULL");
    expect(dock.innerHTML).toContain("Customer.customer_id");
    expect(currentUrl).toContain("mode=physical");

    // Mode switch to logical updates dock columns to logical schema.
    fakeDocument.dispatchEvent({ type: "click", target: modeLogical });
    expect(dock.innerHTML).toContain("<th>論理名</th>");
    expect(dock.innerHTML).toContain("注文ID");
    expect(nodeOrder.innerHTML).toContain("注文");
    expect(currentUrl).toContain("mode=logical");

    // 6. Clicking AuditEvent selects AuditEvent and updates URL; hovering Order afterwards highlights lines only and keeps AuditEvent selected.
    fakeDocument.dispatchEvent({ type: "click", target: nodeAudit });
    expect(detailTitle.textContent).toBe("監査ストリーム");
    expect(pinBadge.textContent).toBe("選択中");
    expect(currentUrl).toContain("doc=audit-stream");
    expect(currentUrl).toContain("entity=AuditEvent");

    fakeDocument.dispatchEvent({ type: "mouseover", target: nodeOrder });
    expect(nodeOrder.getAttribute("class")).toContain("is-hovered");
    expect(dock.getAttribute("data-atlas-dock-entity")).toBe("AuditEvent");
    expect(detailTitle.textContent).toBe("監査ストリーム");

    // 7. Clicking inside ER detail panel stays on ER tab, and unpinning clears selection cleanly.
    fakeDocument.dispatchEvent({ type: "click", target: tabEr });
    expect(panelEr.hidden).toBe(false);
    fakeDocument.dispatchEvent({ type: "click", target: panelEr });
    expect(panelEr.hidden).toBe(false);
    expect(panelSpec.hidden).toBe(true);
    expect(unpinBtn.hidden).toBe(false);

    fakeDocument.dispatchEvent({ type: "click", target: unpinBtn });
    expect(pinBadge.hidden).toBe(true);
    expect(unpinBtn.hidden).toBe(true);
    expect(nodeAudit.getAttribute("class")).not.toContain("is-selected");

    // 8. Clicking wiki link switches to customer-spec and backlinks tab shows order-spec backlinks.
    let prevented = false;
    fakeDocument.dispatchEvent({
      type: "click",
      target: wikiLinkToCustomer,
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
    expect(detailTitle.textContent).toBe("顧客仕様");
    expect(blCount.textContent).toBe("3");

    fakeDocument.dispatchEvent({ type: "click", target: tabBacklinks });
    expect(panelBacklinks.hidden).toBe(false);
    expect(panelSpec.hidden).toBe(true);
    expect(panelBacklinks.innerHTML).toContain("注文仕様");
    expect(panelBacklinks.innerHTML).toContain("ER参照");
    expect(panelBacklinks.innerHTML).toContain("Wikiリンク");
    expect(panelBacklinks.innerHTML).toContain("開く →");
    expect(panelBacklinks.innerHTML).toContain("リンク先: <code>docs/context/order-spec.md</code>");
    expect(currentUrl).toContain("tab=backlinks");

    // 9. Raw Markdown toggle from another tab switches to spec and shows raw frontmatter + markdown.
    fakeDocument.dispatchEvent({ type: "click", target: rawBtn });
    expect(panelSpec.hidden).toBe(false);
    expect(rawView.hidden).toBe(false);
    expect(docsWrap.hidden).toBe(true);
    expect(rawCode.textContent).toContain("id: customer-spec");

    // Clicking Raw again returns to rendered specification.
    fakeDocument.dispatchEvent({ type: "click", target: rawBtn });
    expect(rawView.hidden).toBe(true);
    expect(docsWrap.hidden).toBe(false);

    // 10. Focus ER element button scrolls to Customer node.
    fakeDocument.dispatchEvent({ type: "click", target: focusBtn });
    expect(nodeCustomer.scrolled).toBe(true);
  });

  it("supports search highlighting, ER-only scope filtering, node dragging with layout reset, diagnostics jump, and modal POST submission", async () => {
    const docs = [
      makeDocument({
        id: "order-spec",
        title: "注文仕様",
        category: "spec",
        body: [
          "Broken link [[ghost-doc]].",
          "",
          "```er",
          JSON.stringify({
            name: "Order",
            kind: "table",
            fields: [{ name: "id", type: "uuid", key: "pk" }],
            relations: [{ to: "Customer", label: "placed_by" }],
          }),
          "```",
        ].join("\n"),
      }),
      makeDocument({
        id: "customer-spec",
        title: "顧客仕様",
        category: "spec",
        body: [
          "```er",
          JSON.stringify({
            name: "Customer",
            kind: "table",
            fields: [{ name: "id", type: "uuid", key: "pk" }],
          }),
          "```",
        ].join("\n"),
      }),
      makeDocument({
        id: "standalone-note",
        title: "独立メモ",
        category: "note",
        body: "No ER entity here.",
      }),
    ];
    const service = new ContextService({ repository: new InMemoryDocumentRepository(docs), clock: new FakeClock() });
    const snapRes = await service.getAtlas();
    if (!snapRes.ok) throw new Error(snapRes.error.message);
    const snapshot = snapRes.value;

    const html = renderViewerPage({ title: "Context Atlas", docsDir: "/repo/docs/context", snapshot });
    const scripts = extractScriptBodies(html);
    const stateJson = scripts.find((s) => s.attrs.includes("data-atlas-state"))?.body ?? "{}";
    const mainScript = scripts.find((s) => s.body.includes("data-atlas-hover-dock"))?.body ?? "";

    const body = new FakeElement("body");
    const root = new FakeElement("div", { "data-atlas-root": "", "data-atlas-mode": "context" });
    const search = new FakeElement("input", { "data-cm-search": "" });
    const scopeEr = new FakeElement("button", { "data-atlas-scope": "er" });
    const resetBtn = new FakeElement("button", { "data-atlas-reset-layout": "" });
    const itemOrder = new FakeElement("li", { "data-cm-item": "order-spec" });
    const itemCustomer = new FakeElement("li", { "data-cm-item": "customer-spec" });
    const itemNote = new FakeElement("li", { "data-cm-item": "standalone-note" });
    const canvasViewport = new FakeElement("div", { "data-atlas-canvas": "" });
    const edgesSvg = new FakeElement("svg", { "data-atlas-edges": "" });
    const nodeOrder = new FakeElement("div", {
      class: "atlas-er-node",
      "data-atlas-entity": "Order",
      "data-atlas-doc": "order-spec",
    });
    const nodeCustomer = new FakeElement("div", {
      class: "atlas-er-node",
      "data-atlas-entity": "Customer",
      "data-atlas-doc": "customer-spec",
    });
    canvasViewport.append(edgesSvg, nodeOrder, nodeCustomer);
    const detailTitle = new FakeElement("h1", { "data-atlas-detail-title": "" });
    const diagChip = new FakeElement("button", { "data-atlas-diag-summary": "" });
    const panelSpec = new FakeElement("div", { "data-atlas-panel": "spec" });
    const panelDiagnostics = new FakeElement("div", { "data-atlas-panel": "diagnostics", "data-atlas-diagnostics-list": "" });
    const diagJumpBtn = new FakeElement("button", { "data-atlas-diag-doc": "standalone-note" });
    panelDiagnostics.append(diagJumpBtn);

    const modal = new FakeElement("div", { "data-atlas-modal": "" });
    modal.hidden = true;
    const form = new FakeElement("form", { "data-atlas-form": "" });
    const modalError = new FakeElement("div", { "data-atlas-modal-error": "" });
    const idInput = new FakeElement("input", { name: "id" });
    const titleInput = new FakeElement("input", { name: "title" });
    const catSelect = new FakeElement("select", { name: "category" });
    const statusSelect = new FakeElement("select", { name: "status" });
    const summaryInput = new FakeElement("input", { name: "summary" });
    const tagsInput = new FakeElement("input", { name: "tags" });
    const bodyTextarea = new FakeElement("textarea", { name: "body" });
    const expectedInput = new FakeElement("input", { name: "expectedUpdatedAt" });
    form.append(idInput, titleInput, catSelect, statusSelect, summaryInput, tagsInput, bodyTextarea, expectedInput, modalError);
    modal.append(form);

    const openModalBtn = new FakeElement("button", { "data-atlas-open-modal": "" });
    const stateScript = new FakeElement("script", { "data-atlas-state": "" }, stateJson);
    root.append(
      search,
      scopeEr,
      resetBtn,
      itemOrder,
      itemCustomer,
      itemNote,
      canvasViewport,
      detailTitle,
      diagChip,
      panelSpec,
      panelDiagnostics,
      openModalBtn,
      modal,
      stateScript,
    );
    body.append(root);

    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const formListeners: Array<(event: unknown) => Promise<void> | void> = [];
    form.addEventListener = ((type: string, listener: (event: unknown) => void) => {
      if (type === "submit") formListeners.push(listener);
    }) as typeof form.addEventListener;

    let currentUrl = "http://127.0.0.1:4173/";
    const fetchCalls: Array<{ url: string; init?: Record<string, unknown> }> = [];
    const fakeDocument = {
      documentElement: new FakeElement("html"),
      querySelectorAll: (selector: string) => body.querySelectorAll(selector),
      querySelector: (selector: string) => body.querySelector(selector),
      getElementById: () => null,
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(listener);
        listeners.set(type, list);
      },
      dispatchEvent: (event: Record<string, unknown>) => {
        for (const listener of listeners.get(String(event.type)) ?? []) {
          listener(event);
        }
      },
    };
    const fakeWindow: Record<string, unknown> = {
      document: fakeDocument,
      location: { get href() { return currentUrl; } },
      history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => { currentUrl = url; } },
      fetch: async (url: string, init?: Record<string, unknown>) => {
        fetchCalls.push({ url, ...(init !== undefined ? { init } : {}) });
        if (url === "/api/documents") {
          return { ok: true, status: 201, json: async () => ({ change: "created", document: { id: "new-spec" } }) };
        }
        return { ok: true, status: 200, json: async () => snapshot };
      },
      URL,
      URLSearchParams,
      Array,
      Set,
      Map,
      JSON,
      Date,
      Math,
      String,
      Boolean,
      setTimeout: (fn: () => void) => { fn(); return 0; },
    };
    fakeWindow.window = fakeWindow;

    vm.runInContext(mainScript, vm.createContext(fakeWindow));

    // Scope filter to ER-connected docs hides standalone-note.
    fakeDocument.dispatchEvent({ type: "click", target: scopeEr });
    expect(itemOrder.hidden).toBe(false);
    expect(itemCustomer.hidden).toBe(false);
    expect(itemNote.hidden).toBe(true);

    // Unified search highlights matching ER node and dims unrelated node.
    search.value = "Order";
    fakeDocument.dispatchEvent({ type: "input", target: search });
    expect(nodeOrder.getAttribute("class")).toContain("is-search-match");
    expect(nodeCustomer.getAttribute("class")).toContain("is-dimmed");

    // Dragging Order node moves its position and redraws edges SVG; reset restores layout.
    fakeDocument.dispatchEvent({ type: "pointerdown", target: nodeOrder, button: 0, clientX: 100, clientY: 100 });
    fakeDocument.dispatchEvent({ type: "pointermove", target: nodeOrder, clientX: 160, clientY: 140 });
    fakeDocument.dispatchEvent({ type: "pointerup", target: nodeOrder });
    expect(nodeOrder.style.left).toMatch(/^\d+px$/);
    expect(edgesSvg.innerHTML).toContain("data-from=\"Order\"");

    fakeDocument.dispatchEvent({ type: "click", target: resetBtn });
    expect(canvasViewport.innerHTML).toContain("data-atlas-entity=\"Order\"");

    // Clicking diagnostic chip opens diagnostics tab, and jumping opens standalone-note.
    fakeDocument.dispatchEvent({ type: "click", target: diagChip });
    expect(panelDiagnostics.hidden).toBe(false);
    expect(diagChip.textContent).toContain("孤立文書 1件");
    fakeDocument.dispatchEvent({ type: "click", target: diagJumpBtn });
    expect(detailTitle.textContent).toBe("独立メモ");

    // Opening modal and submitting posts JSON to /api/documents and refreshes /api/atlas.
    fakeDocument.dispatchEvent({ type: "click", target: openModalBtn });
    expect(modal.hidden).toBe(false);
    idInput.value = "new-spec";
    titleInput.value = "New Spec";
    catSelect.value = "spec";
    statusSelect.value = "active";
    tagsInput.value = "er, spec";
    bodyTextarea.value = "# New";
    for (const submitHandler of formListeners) {
      await submitHandler({ preventDefault: () => {} });
    }
    expect(fetchCalls[0]?.url).toBe("/api/documents");
    expect(fetchCalls[0]?.init?.method).toBe("POST");
    expect(fetchCalls[1]?.url).toBe("/api/atlas");
    expect(modal.hidden).toBe(true);
  });

  it("renders project-scoped real links, keeps URLs free of query/tag pollution, supports pushState/popstate, and renders project hub cards safely", async () => {
    const snapshot = await buildSampleSnapshot();
    const projects = [
      { id: "shop-api" as ProjectId, name: "Shop API", kind: "local" as const, location: "/repos/shop/docs/context", syncable: false },
      { id: "commit-port" as ProjectId, name: "Commit Port", kind: "git" as const, location: "https://example.com/cp.git", syncable: true },
    ];
    const html = renderViewerPage({
      title: "Context Atlas",
      docsDir: "/repos/shop/docs/context",
      snapshot,
      projects,
      activeProject: projects[0]!,
    });
    const outsideScripts = html.replace(/<script(?: [^>]*)?>[\s\S]*?<\/script>/g, "");

    expect(outsideScripts).toContain('data-atlas-project-menu');
    expect(outsideScripts).toContain('href="/projects/shop-api"');
    expect(outsideScripts).toContain('href="/projects/commit-port"');
    expect(outsideScripts).toContain('href="/projects/shop-api/docs/order-spec"');
    expect(outsideScripts).toContain('href="/projects/shop-api/docs/customer-spec" class="cm-wikilink"');

    // Run client script in VM with pushState + popstate to verify clean URL transitions and modifier-click preservation
    const scripts = extractScriptBodies(html);
    const stateJson = scripts.find((s) => s.attrs.includes("data-atlas-state"))?.body ?? "{}";
    const mainScript = scripts.find((s) => s.body.includes("data-atlas-hover-dock"))?.body ?? "";

    const body = new FakeElement("body");
    const root = new FakeElement("div", { "data-atlas-root": "", "data-atlas-mode": "context" });
    const search = new FakeElement("input", { "data-cm-search": "" });
    const detailTitle = new FakeElement("h1", { "data-atlas-detail-title": "" });
    const linkOrder = new FakeElement("a", { href: "/projects/shop-api/docs/order-spec", "data-cm-select": "order-spec" });
    const linkCustomer = new FakeElement("a", { href: "/projects/shop-api/docs/customer-spec", "data-cm-select": "customer-spec" });
    const stateScript = new FakeElement("script", { "data-atlas-state": "" }, stateJson);
    root.append(search, detailTitle, linkOrder, linkCustomer, stateScript);
    body.append(root);

    const docListeners = new Map<string, Array<(event: unknown) => void>>();
    const winListeners = new Map<string, Array<(event: unknown) => void>>();
    const historyStack = ["http://127.0.0.1:4173/projects/shop-api/docs/order-spec"];
    let historyIdx = 0;
    const fakeDocument = {
      documentElement: new FakeElement("html"),
      querySelectorAll: (selector: string) => body.querySelectorAll(selector),
      querySelector: (selector: string) => body.querySelector(selector),
      getElementById: () => null,
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        const list = docListeners.get(type) ?? [];
        list.push(listener);
        docListeners.set(type, list);
      },
      dispatchEvent: (event: Record<string, unknown>) => {
        for (const listener of docListeners.get(String(event.type)) ?? []) {
          listener(event);
        }
      },
    };
    const fakeWindow: Record<string, unknown> = {
      document: fakeDocument,
      location: {
        get href() {
          return historyStack[historyIdx] ?? historyStack[0]!;
        },
        reload: () => {},
      },
      history: {
        state: null,
        pushState: (_s: unknown, _t: string, url: string) => {
          historyStack.splice(historyIdx + 1);
          historyStack.push(url);
          historyIdx = historyStack.length - 1;
        },
        replaceState: (_s: unknown, _t: string, url: string) => {
          historyStack[historyIdx] = url;
        },
      },
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        const list = winListeners.get(type) ?? [];
        list.push(listener);
        winListeners.set(type, list);
      },
      URL,
      URLSearchParams,
      Array,
      Set,
      Map,
      JSON,
      Date,
      Math,
      String,
      Boolean,
      setTimeout: (fn: () => void) => { fn(); return 0; },
    };
    fakeWindow.window = fakeWindow;

    vm.runInContext(mainScript, vm.createContext(fakeWindow));

    // Plain left-click switches doc and pushes clean path URL without ?project= or ?mode=context or ?tab=spec
    let plainPrevented = false;
    fakeDocument.dispatchEvent({
      type: "click",
      target: linkCustomer,
      button: 0,
      preventDefault: () => {
        plainPrevented = true;
      },
    });
    expect(plainPrevented).toBe(true);
    expect(detailTitle.textContent).toBe("顧客仕様");
    expect(historyStack[historyIdx]).toBe("http://127.0.0.1:4173/projects/shop-api/docs/customer-spec");

    // Cmd+click (metaKey) does NOT prevent default so browser natively opens the permalink in a new tab
    let cmdPrevented = false;
    fakeDocument.dispatchEvent({
      type: "click",
      target: linkOrder,
      button: 0,
      metaKey: true,
      preventDefault: () => {
        cmdPrevented = true;
      },
    });
    expect(cmdPrevented).toBe(false);
    expect(detailTitle.textContent).toBe("顧客仕様");

    // Typing search / tag filter does NOT pollute the URL
    search.value = "billing";
    fakeDocument.dispatchEvent({ type: "input", target: search });
    expect(historyStack[historyIdx]).toBe("http://127.0.0.1:4173/projects/shop-api/docs/customer-spec");

    // Browser Back (popstate) restores order-spec
    historyIdx -= 1;
    for (const listener of winListeners.get("popstate") ?? []) {
      listener({ type: "popstate" });
    }
    expect(detailTitle.textContent).toBe("注文仕様");

    // Hub page renders clickable cards, MCP connection guide with serverOrigin & authRequired, and escapes hostile names
    const hubHtml = renderProjectsHubPage({
      title: "Context Atlas",
      serverOrigin: "https://atlas.example.com",
      authRequired: true,
      cards: [
        {
          project: { ...projects[0]!, name: "Shop <script>alert(1)</script>" },
          isDefault: true,
          url: "/projects/shop-api",
          documentCount: 3,
          entityCount: 2,
          diagnosticCount: 0,
        },
      ],
    });
    expect(hubHtml).toContain('href="/projects/shop-api"');
    expect(hubHtml).toContain("data-hub-mcp-guide");
    expect(hubHtml).toContain("https://atlas.example.com");
    expect(hubHtml).toContain("--remote-project shop-api");
    expect(hubHtml).toContain("--token-env CONTEXT_ATLAS_TOKEN");
    expect(hubHtml).toContain("context_get_atlas");
    expect(hubHtml).not.toContain("<script>alert(1)</script>");
    expect(hubHtml).toContain("Shop &lt;script&gt;alert(1)&lt;/script&gt;");

    const noAuthHubHtml = renderProjectsHubPage({
      title: "Context Atlas",
      serverOrigin: "http://127.0.0.1:4173",
      authRequired: false,
      cards: [
        {
          project: projects[0]!,
          isDefault: true,
          url: "/projects/shop-api",
        },
      ],
    });
    const noAuthOutsideScripts = noAuthHubHtml.replace(/<script(?: [^>]*)?>[\s\S]*?<\/script>/g, "");
    expect(noAuthOutsideScripts).not.toContain("--token-env CONTEXT_ATLAS_TOKEN");
  });

  it("renders Mermaid diagrams with strict security, isolates syntax errors, re-renders on theme toggle, supports center canvas & expand modal, and inserts template", async () => {
    const docs = [
      makeDocument({
        id: "usecase-doc",
        title: "ユースケース図",
        category: "spec",
        body: [
          "```mermaid",
          "flowchart LR",
          "  User((利用者)) --> UC1([注文を作成する])",
          "```",
          "",
          "```mermaid",
          "broken-diagram-syntax",
          "```",
        ].join("\n"),
      }),
    ];
    const service = new ContextService({ repository: new InMemoryDocumentRepository(docs), clock: new FakeClock() });
    const snapRes = await service.getAtlas();
    if (!snapRes.ok) throw new Error(snapRes.error.message);
    const snapshot = snapRes.value;

    const html = renderViewerPage({ title: "Context Atlas", docsDir: "/repo/docs/context", snapshot });
    const scripts = extractScriptBodies(html);
    const stateJson = scripts.find((s) => s.attrs.includes("data-atlas-state"))?.body ?? "{}";
    const mainScript = scripts.find((s) => s.body.includes("data-atlas-hover-dock"))?.body ?? "";

    const body = new FakeElement("body");
    const root = new FakeElement("div", { "data-atlas-root": "", "data-atlas-mode": "context" });
    const themeBtn = new FakeElement("button", { "data-viewer-theme": "" });
    const canvasBtnEr = new FakeElement("button", { "data-atlas-canvas-kind": "er" });
    const canvasBtnMmd = new FakeElement("button", { "data-atlas-canvas-kind": "mermaid" });
    const mmdCount = new FakeElement("span", { "data-atlas-mermaid-count": "" });
    const erViewport = new FakeElement("div", { "data-atlas-canvas": "" });
    const mmdCanvas = new FakeElement("div", { "data-atlas-mermaid-canvas": "" });
    const mmdModal = new FakeElement("div", { "data-atlas-mermaid-modal": "" });
    mmdModal.hidden = true;
    const mmdModalTitle = new FakeElement("h2", { "data-atlas-mermaid-modal-title": "" });
    const mmdModalBody = new FakeElement("div", { "data-atlas-mermaid-modal-body": "" });
    const mmdZoomIn = new FakeElement("button", { "data-atlas-mermaid-zoom": "in" });
    const mmdCloseBtn = new FakeElement("button", { "data-atlas-close-mermaid-modal": "" });
    mmdModal.append(mmdModalTitle, mmdModalBody, mmdZoomIn, mmdCloseBtn);

    const form = new FakeElement("form", { "data-atlas-form": "" });
    const bodyTextarea = new FakeElement("textarea", { name: "body" });
    const insertMermaidBtn = new FakeElement("button", { "data-atlas-insert-mermaid": "" });
    form.append(bodyTextarea, insertMermaidBtn);

    const article = new FakeElement("article", { "data-cm-doc": "usecase-doc" });
    const makeFigure = (kind: string, code: string) => {
      const fig = new FakeElement("figure", { "data-cm-mermaid": "", "data-cm-mermaid-kind": kind });
      const canvasBtn = new FakeElement("button", { "data-cm-mermaid-canvas": "" });
      canvasBtn.hidden = true;
      const expandBtn = new FakeElement("button", { "data-cm-mermaid-expand": "" });
      expandBtn.hidden = true;
      const sourceBtn = new FakeElement("button", { "data-cm-mermaid-source-toggle": "", "aria-pressed": "false" });
      sourceBtn.hidden = true;
      const renderBox = new FakeElement("div", { "data-cm-mermaid-render": "" });
      renderBox.hidden = true;
      const errorBox = new FakeElement("div", { "data-cm-mermaid-error": "" });
      errorBox.hidden = true;
      const sourcePre = new FakeElement("pre", { "data-cm-mermaid-source": "" });
      const codeEl = new FakeElement("code", { class: "language-mermaid" }, code);
      sourcePre.append(codeEl);
      fig.append(canvasBtn, expandBtn, sourceBtn, renderBox, errorBox, sourcePre);
      return { fig, canvasBtn, expandBtn, sourceBtn, renderBox, errorBox, sourcePre };
    };
    const okFig = makeFigure("Flowchart", "flowchart LR\n  User((利用者)) --> UC1([注文を作成する])");
    const badFig = makeFigure("Diagram", "broken-diagram-syntax");
    article.append(okFig.fig, badFig.fig);

    const stateScript = new FakeElement("script", { "data-atlas-state": "" }, stateJson);
    root.append(themeBtn, canvasBtnEr, canvasBtnMmd, mmdCount, erViewport, mmdCanvas, mmdModal, form, article, stateScript);
    body.append(root);

    const initCalls: Array<Record<string, unknown>> = [];
    const renderCalls: Array<{ id: string; code: string }> = [];
    const docListeners = new Map<string, Array<(event: unknown) => void>>();
    const themeListeners: Array<() => void> = [];
    themeBtn.addEventListener = ((type: string, fn: () => void) => {
      if (type === "click") themeListeners.push(fn);
    }) as typeof themeBtn.addEventListener;

    const fakeDocument = {
      documentElement: new FakeElement("html"),
      querySelectorAll: (selector: string) => body.querySelectorAll(selector),
      querySelector: (selector: string) => body.querySelector(selector),
      getElementById: () => null,
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        const list = docListeners.get(type) ?? [];
        list.push(listener);
        docListeners.set(type, list);
      },
      dispatchEvent: (event: Record<string, unknown>) => {
        for (const listener of docListeners.get(String(event.type)) ?? []) {
          listener(event);
        }
      },
    };
    fakeDocument.documentElement.dataset.theme = "dark";
    let currentUrl = "http://127.0.0.1:4173/projects/default/docs/usecase-doc";
    const fakeWindow: Record<string, unknown> = {
      document: fakeDocument,
      location: { get href() { return currentUrl; } },
      history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => { currentUrl = url; } },
      mermaid: {
        initialize: (cfg: Record<string, unknown>) => { initCalls.push(cfg); },
        render: async (id: string, code: string) => {
          renderCalls.push({ id, code });
          if (code.includes("broken-diagram-syntax")) {
            throw new Error("Parse error on line 1");
          }
          return { svg: `<svg data-rendered="${id}"><text>${code.slice(0, 12)}</text></svg>` };
        },
      },
      URL,
      URLSearchParams,
      Array,
      Set,
      Map,
      JSON,
      Date,
      Math,
      String,
      Boolean,
      setTimeout: (fn: () => void) => { fn(); return 0; },
    };
    fakeWindow.window = fakeWindow;

    vm.runInContext(mainScript, vm.createContext(fakeWindow));
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Initial render used strict securityLevel, htmlLabels: false, and dark theme
    expect(initCalls[0]).toMatchObject({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "dark",
      suppressErrorRendering: true,
      flowchart: { htmlLabels: false },
    });
    expect(mmdCount.textContent).toBe("2");
    // Auto-switched center canvas to mermaid because there are 0 ER entities and 2 Mermaid blocks, showing ONLY 1 selected diagram at a time
    expect(erViewport.hidden).toBe(true);
    expect(mmdCanvas.hidden).toBe(false);
    expect(mmdCanvas.innerHTML).toContain('data-cm-mermaid-center-idx="0"');
    expect(mmdCanvas.innerHTML).not.toContain('data-cm-mermaid-center-idx="1"');
    expect(mmdCanvas.innerHTML).toContain('data-atlas-mermaid-select="0"');
    expect(mmdCanvas.innerHTML).toContain('data-atlas-mermaid-select="1"');

    // Clicking "中央で表示" on the 2nd Mermaid block shows ONLY block #1 in the center canvas
    fakeDocument.dispatchEvent({ type: "click", target: badFig.canvasBtn });
    expect(mmdCanvas.innerHTML).toContain('data-cm-mermaid-center-idx="1"');
    expect(mmdCanvas.innerHTML).not.toContain('data-cm-mermaid-center-idx="0"');
    expect(mmdCanvas.innerHTML).toContain("broken-diagram-syntax");
    expect(mmdCanvas.innerHTML).not.toContain("注文を作成する");

    // Clicking "中央で表示" on the 1st Mermaid block switches back to ONLY block #0
    fakeDocument.dispatchEvent({ type: "click", target: okFig.canvasBtn });
    expect(mmdCanvas.innerHTML).toContain('data-cm-mermaid-center-idx="0"');
    expect(mmdCanvas.innerHTML).not.toContain('data-cm-mermaid-center-idx="1"');

    // Valid block rendered SVG & hid source; broken block showed error & kept source visible without breaking valid block
    expect(okFig.renderBox.hidden).toBe(false);
    expect(okFig.renderBox.innerHTML).toContain("<svg data-rendered=");
    expect(okFig.sourcePre.hidden).toBe(true);
    expect(okFig.expandBtn.hidden).toBe(false);
    expect(badFig.renderBox.hidden).toBe(true);
    expect(badFig.sourcePre.hidden).toBe(false);
    expect(badFig.errorBox.hidden).toBe(false);
    expect(badFig.errorBox.textContent).toContain("Mermaid 構文エラー: Parse error on line 1");

    // Source toggle shows/hides raw Mermaid source
    fakeDocument.dispatchEvent({ type: "click", target: okFig.sourceBtn });
    expect(okFig.sourcePre.hidden).toBe(false);
    expect(okFig.sourceBtn.getAttribute("aria-pressed")).toBe("true");

    // Expand modal opens with SVG and closes on close button
    fakeDocument.dispatchEvent({ type: "click", target: okFig.expandBtn });
    expect(mmdModal.hidden).toBe(false);
    expect(mmdModalBody.innerHTML).toContain("<svg data-rendered=");
    fakeDocument.dispatchEvent({ type: "click", target: mmdCloseBtn });
    expect(mmdModal.hidden).toBe(true);

    // Theme toggle to Light re-initializes Mermaid with theme: "default" and re-renders
    const prevRenderCount = renderCalls.length;
    themeListeners.forEach((fn) => fn());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(initCalls.at(-1)).toMatchObject({ theme: "default", securityLevel: "strict" });
    expect(renderCalls.length).toBeGreaterThan(prevRenderCount);

    // Switching canvas kind back to ER restores ER viewport
    fakeDocument.dispatchEvent({ type: "click", target: canvasBtnEr });
    expect(erViewport.hidden).toBe(false);
    expect(mmdCanvas.hidden).toBe(true);

    // Mermaid template insertion button appends a fenced mermaid flowchart block
    fakeDocument.dispatchEvent({ type: "click", target: insertMermaidBtn });
    expect(bodyTextarea.value).toContain("```mermaid");
    expect(bodyTextarea.value).toContain("flowchart LR");
  });
});
