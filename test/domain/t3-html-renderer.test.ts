import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { escapeHtml, sanitizeUrl, serializeJsonForScript } from "../../src/domain/html.js";
import {
  renderT3DocumentsFragment,
  renderT3DocumentsHtml,
  resolveSelectedId,
} from "../../src/domain/t3-html-renderer.js";
import { documentId, makeDocument } from "../support/documents.js";

const ALLOWED_VARIABLES = new Set([
  "--foreground",
  "--muted-foreground",
  "--card",
  "--secondary",
  "--secondary-foreground",
  "--border",
  "--code-background",
  "--radius",
  "--font-sans",
  "--font-mono",
]);

const hostile = makeDocument({
  id: "hostile",
  title: '<img src=x onerror="alert(1)">',
  summary: "</script><script>alert('summary')</script>",
  tags: ["xss"],
  body: "# Heading\n\n</script><script>alert('body')</script>\n\n## Second\n\n[click](javascript:alert(1))",
});
const guide = makeDocument({
  id: "setup-guide",
  title: "Setup guide",
  category: "guide",
  status: "draft",
  body: "## Install\n\nRun `npm install`.\n\n## Run\n\nDone.",
});

function styleBlocks(html: string): string {
  return [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1] ?? "").join("\n");
}

function scriptBodies(html: string): string[] {
  return [...html.matchAll(/<script(?: [^>]*)?>([\s\S]*?)<\/script>/g)].map((match) => match[1] ?? "");
}

function cssDeclarations(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  const declarations: Record<string, string> = {};
  for (const part of (match?.[1] ?? "").split(";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const key = part.slice(0, colon).trim();
    const value = part.slice(colon + 1).trim();
    if (key !== "") declarations[key] = value;
  }
  return declarations;
}

class FakeElement {
  readonly tag: string;
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  hidden = false;
  textContent = "";
  innerHTML = "";
  value = "";

  constructor(tag: string, attrs: Record<string, string> = {}, text = "") {
    this.tag = tag;
    for (const [k, v] of Object.entries(attrs)) {
      this.attrs.set(k, v);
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
  }

  matches(selector: string): boolean {
    const tagMatch = /^([a-z]+)?(?:\[([^=\]]+)(?:="([^"]*)")?\])?$/i.exec(selector.trim());
    if (!tagMatch) return false;
    const [, tag, attr, attrValue] = tagMatch;
    if (tag !== undefined && tag.toLowerCase() !== this.tag.toLowerCase()) return false;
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

function createFakeRoot(fragmentHtml: string): {
  root: FakeElement;
  search: FakeElement;
  categoryFilter: FakeElement;
  statusFilter: FakeElement;
  count: FakeElement;
  empty: FakeElement;
  items: FakeElement[];
  buttons: FakeElement[];
  articles: FakeElement[];
} {
  const [dataBody] = scriptBodies(fragmentHtml).filter((body) => body.startsWith("["));
  const docs = JSON.parse(dataBody ?? "[]") as Array<{ id: string }>;
  const selectedMatch = /data-cm-selected="([^"]+)"/.exec(fragmentHtml);
  const root = new FakeElement("div", {
    "data-cm-root": "",
    ...(selectedMatch?.[1] !== undefined ? { "data-cm-selected": selectedMatch[1] } : {}),
  });
  const search = new FakeElement("input", { "data-cm-search": "" });
  const categoryFilter = new FakeElement("select", { "data-cm-filter": "category" });
  const statusFilter = new FakeElement("select", { "data-cm-filter": "status" });
  const count = new FakeElement("p", { "data-cm-count": "" });
  const empty = new FakeElement("p", { "data-cm-empty": "" });
  const items: FakeElement[] = [];
  const buttons: FakeElement[] = [];
  const articles: FakeElement[] = [];
  for (const doc of docs) {
    const item = new FakeElement("li", { "data-cm-item": doc.id });
    const button = new FakeElement("button", { "data-cm-select": doc.id });
    item.append(button);
    items.push(item);
    buttons.push(button);
    articles.push(new FakeElement("article", { "data-cm-doc": doc.id }));
  }
  const dataScript = new FakeElement("script", { "data-cm-data": "" }, dataBody ?? "[]");
  root.append(search, categoryFilter, statusFilter, count, empty, ...items, ...articles, dataScript);
  return { root, search, categoryFilter, statusFilter, count, empty, items, buttons, articles };
}

function createFakeHost() {
  const container = new FakeElement("body");
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const addListenerCalls: string[] = [];
  let currentUrl = "http://127.0.0.1:4173/";
  const fakeDocument = {
    querySelectorAll: (selector: string) => container.querySelectorAll(selector),
    querySelector: (selector: string) => container.querySelector(selector),
    getElementById: () => null,
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      addListenerCalls.push(type);
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    dispatchEvent: (event: { type: string; target?: unknown; preventDefault?: () => void }) => {
      for (const listener of listeners.get(event.type) ?? []) {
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
    Array,
    Set,
    JSON,
  };
  fakeWindow.window = fakeWindow;
  const context = vm.createContext(fakeWindow);
  return {
    container,
    document: fakeDocument,
    addListenerCalls,
    getUrl: () => currentUrl,
    runScript: (script: string) => vm.runInContext(script, context),
  };
}

describe("renderT3DocumentsHtml", () => {
  const html = renderT3DocumentsHtml({
    title: "Context <docs>",
    documents: [hostile, guide],
    selectedId: documentId("setup-guide"),
    warnings: [],
  });
  const css = styleBlocks(html);

  it("is a self-contained page with no external resources", () => {
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("<title>Context &lt;docs&gt;</title>");
    expect(html).not.toMatch(/<link\b|<script[^>]+\bsrc=|<iframe|<img/i);
    expect(css).not.toMatch(/@import|url\(/i);
  });

  it("keeps html, body and the outer wrapper transparent without vh, 100% heights or outer padding", () => {
    expect(cssDeclarations(css, "html, body").background).toBe("transparent");
    const rootStyle = cssDeclarations(css, ".cm");
    expect(rootStyle.background).toBe("transparent");
    expect(rootStyle.padding).toBeUndefined();
    expect(rootStyle.border).toBeUndefined();
    expect(rootStyle.margin).toBeUndefined();
    expect(rootStyle["box-shadow"]).toBeUndefined();
    expect(css).not.toMatch(/\d+(?:\.\d+)?d?vh\b/);
    expect(css).not.toMatch(/height:\s*100%/);
  });

  it("uses only the T3 theme variables and never accent surfaces for badges", () => {
    const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1] ?? ""));

    expect([...used].filter((name) => !ALLOWED_VARIABLES.has(name))).toEqual([]);
    expect(css).not.toContain("--accent");
    const badgeStyle = cssDeclarations(css, ".cm-badge");
    expect(badgeStyle.background).toBe("var(--secondary)");
    expect(badgeStyle.color).toBe("var(--secondary-foreground)");
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });

  it("switches to a single column below 560px", () => {
    const mobileBlock = /@media\s*\(max-width:\s*559px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    expect(cssDeclarations(mobileBlock, ".cm-layout")["grid-template-columns"]).toBe("minmax(0, 1fr)");
  });

  it("escapes every piece of dynamic data", () => {
    const outsideScripts = html.replace(/<script(?: [^>]*)?>[\s\S]*?<\/script>/g, "");

    expect(outsideScripts).not.toMatch(/<img|<script|javascript:/i);
    expect(outsideScripts).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(outsideScripts).toContain("&lt;/script&gt;&lt;script&gt;alert(&#39;summary&#39;)&lt;/script&gt;");
  });

  it("embeds search data as JSON that cannot terminate its script element", () => {
    const [data] = scriptBodies(html).filter((body) => body.startsWith("["));

    expect(data).toBeDefined();
    expect(data).not.toContain("</script");
    expect(data).toContain("\\u003c/script>");
    const parsed = JSON.parse(data ?? "") as Array<{ id: string; category: string; status: string; text: string }>;
    expect(parsed.map((entry) => entry.id)).toEqual(["hostile", "setup-guide"]);
    expect(parsed[0]?.text).toContain("</script><script>alert('body')</script>");
  });

  it("renders a document switcher, filters and the selected article", () => {
    expect(html).toContain('data-cm-selected="setup-guide"');
    expect(html).toContain('aria-current="true" data-cm-select="setup-guide"');
    expect(html).toContain('aria-current="false" data-cm-select="hostile"');
    expect(html).toContain('<article class="cm-doc" data-cm-doc="setup-guide">');
    expect(html).toContain('<article class="cm-doc" data-cm-doc="hostile" hidden>');
    expect(html).toContain('<option value="guide">Guide (1)</option>');
    expect(html).toContain('<option value="draft">Draft (1)</option>');
    expect(html).not.toContain('<option value="decision">');
    expect(html).toContain("data-cm-search");
  });

  it("renders per-document TOC links that point at prefixed heading ids", () => {
    expect(html).toContain('<a href="#setup-guide--install" data-cm-toc>Install</a>');
    expect(html).toContain('<h2 id="setup-guide--install">Install</h2>');
    expect(html).toContain('<h1 id="hostile--heading">Heading</h1>');
  });

  it("renders an empty state without a document list", () => {
    const empty = renderT3DocumentsFragment({ title: "Empty", documents: [], warnings: [] });

    expect(empty).toContain("No documents to show.");
    expect(empty).toContain("<script type=\"application/json\" data-cm-data>[]</script>");
  });

  it("renders a compact escaped warning callout alongside valid documents and in empty views", () => {
    const warnings = [
      { file: "Bad_<Name>.md", kind: "invalid_filename" as const, message: "Invalid filename <script>alert(1)</script>" },
      {
        file: "broken.md",
        kind: "invalid_document" as const,
        message: "Invalid document frontmatter.",
        issues: [{ path: "frontmatter", message: "Missing closing ---." }],
      },
    ];
    const withWarnings = renderT3DocumentsHtml({ title: "With warnings", documents: [guide], warnings });
    const outsideScripts = withWarnings.replace(/<script(?: [^>]*)?>[\s\S]*?<\/script>/g, "");

    expect(outsideScripts).toContain("data-cm-warnings");
    expect(outsideScripts).toContain("2 files were skipped");
    expect(outsideScripts).toContain("Bad_&lt;Name&gt;.md");
    expect(outsideScripts).toContain("broken.md");
    expect(outsideScripts).toContain("frontmatter");
    expect(outsideScripts).not.toContain("<script>alert(1)</script>");
    expect(outsideScripts).toContain('<article class="cm-doc" data-cm-doc="setup-guide">');

    const emptyWithWarnings = renderT3DocumentsFragment({ title: "Only broken", documents: [], warnings });
    expect(emptyWithWarnings).toContain("data-cm-warnings");
    expect(emptyWithWarnings).toContain("No documents to show.");
  });

  it("renders Mermaid blocks safely as styled source cards well under T3_HTML_MAX_LENGTH without CDN links", () => {
    const mermaidDoc = makeDocument({
      id: "usecase-spec",
      title: "ユースケース仕様",
      category: "spec",
      body: [
        "```mermaid",
        "flowchart LR",
        "  User((利用者)) --> UC1([注文を作成する])",
        "```",
        "",
        "```mermaid",
        "sequenceDiagram",
        "  ユーザー->>API: 送信",
        "```",
      ].join("\n"),
    });
    const rendered = renderT3DocumentsHtml({ title: "Mermaid Docs", documents: [mermaidDoc], warnings: [] });

    expect(rendered.length).toBeLessThan(512_000);
    expect(rendered).toContain("data-cm-mermaid");
    expect(rendered).toContain("Mermaid · Flowchart");
    expect(rendered).toContain("Mermaid · Sequence");
    expect(rendered).not.toMatch(/https?:\/\/.*mermaid/i);
  });

  it("binds controller listeners idempotently across multiple fragment mounts and preserves state on cm:refresh", () => {
    const fragmentA = renderT3DocumentsFragment({
      title: "First mount",
      documents: [hostile, guide],
      selectedId: documentId("setup-guide"),
      warnings: [],
    });
    const fragmentB = renderT3DocumentsFragment({
      title: "Second mount",
      documents: [hostile, guide],
      selectedId: documentId("hostile"),
      warnings: [],
    });
    const controllerScript = scriptBodies(fragmentA).find((body) => !body.startsWith("[")) ?? "";
    expect(controllerScript.length).toBeGreaterThan(0);

    const host = createFakeHost();
    const mountA = createFakeRoot(fragmentA);
    const mountB = createFakeRoot(fragmentB);

    const expectedListeners = ["input", "change", "click", "mouseover", "mouseout", "focusin", "cm:refresh"];
    host.container.append(mountA.root);
    host.runScript(controllerScript);
    expect(host.addListenerCalls).toEqual(expectedListeners);

    // Mount a second fragment and run the controller script again: listeners must not duplicate.
    host.container.append(mountB.root);
    host.runScript(controllerScript);
    expect(host.addListenerCalls).toEqual(expectedListeners);

    // Both roots initialized independently with their own selected document.
    expect(mountA.articles[0]?.hidden).toBe(true);
    expect(mountA.articles[1]?.hidden).toBe(false);
    expect(mountB.articles[0]?.hidden).toBe(false);
    expect(mountB.articles[1]?.hidden).toBe(true);

    // Searching in mount B filters only mount B.
    mountB.search.value = "npm install";
    host.document.dispatchEvent({ type: "input", target: mountB.search });
    expect(mountB.count.textContent).toBe("1 of 2 documents");
    expect(mountB.articles[1]?.hidden).toBe(false);
    expect(mountA.count.textContent).toBe("2 documents");

    // Selecting an item in mount A updates its selection and URL without disturbing mount B.
    host.document.dispatchEvent({ type: "click", target: mountA.buttons[0] });
    expect(mountA.buttons[0]?.getAttribute("aria-current")).toBe("true");
    expect(mountA.articles[0]?.hidden).toBe(false);
    expect(host.getUrl()).toContain("doc=hostile");
    expect(mountB.count.textContent).toBe("1 of 2 documents");

    // Replacing mount A DOM node and dispatching cm:refresh preserves mount A's filter/selection state.
    mountA.search.value = "setup";
    host.document.dispatchEvent({ type: "input", target: mountA.search });
    const replacementA = createFakeRoot(fragmentA);
    replacementA.root.parentElement = host.container;
    host.container.children[0] = replacementA.root;
    host.document.dispatchEvent({ type: "cm:refresh" });
    expect(replacementA.search.value).toBe("setup");
    expect(replacementA.count.textContent).toBe("1 of 2 documents");
    expect(replacementA.articles[1]?.hidden).toBe(false);
  });

  it("renders a compact interactive ER SVG diagram and hover detail card using only T3 CSS variables", () => {
    const orderDoc = makeDocument({
      id: "order-spec",
      title: "Order Spec",
      category: "spec",
      body: [
        "Links to [[customer-spec]].",
        "",
        "```er",
        JSON.stringify({
          name: "Order",
          kind: "table",
          logicalName: "注文",
          summary: "Customer order <script>alert(1)</script>",
          fields: [
            { name: "id", type: "uuid", key: "pk", description: "Primary key" },
            { name: "customer_id", type: "uuid", key: "fk", references: "Customer.id" },
          ],
          relations: [{ to: "Customer", label: "placed_by", cardinality: "N:1" }],
        }),
        "```",
      ].join("\n"),
    });
    const customerDoc = makeDocument({
      id: "customer-spec",
      title: "Customer Spec",
      category: "spec",
      body: [
        "```er",
        JSON.stringify({
          name: "Customer",
          kind: "table",
          logicalName: "顧客",
          fields: [{ name: "id", type: "uuid", key: "pk" }],
        }),
        "```",
      ].join("\n"),
    });
    const isolatedDoc = makeDocument({
      id: "audit-spec",
      title: "Audit Spec",
      category: "spec",
      body: [
        "```er",
        JSON.stringify({
          name: "AuditLog",
          kind: "stream",
          fields: [{ name: "seq", type: "bigint", key: "pk" }],
        }),
        "```",
      ].join("\n"),
    });

    const erHtml = renderT3DocumentsHtml({
      title: "ER View",
      documents: [orderDoc, customerDoc, isolatedDoc],
      selectedId: documentId("order-spec"),
      warnings: [],
    });
    const erCss = styleBlocks(erHtml);
    const outsideScripts = erHtml.replace(/<script(?: [^>]*)?>[\s\S]*?<\/script>/g, "");

    const usedVars = new Set([...erCss.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1] ?? ""));
    expect([...usedVars].filter((name) => !ALLOWED_VARIABLES.has(name))).toEqual([]);
    expect(erCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(outsideScripts).toContain("data-cm-er");
    expect(outsideScripts).toContain('data-cm-er-node="Order"');
    expect(outsideScripts).toContain('data-cm-er-node="Customer"');
    expect(outsideScripts).toContain('data-cm-er-edge data-from="Order" data-to="Customer"');
    expect(outsideScripts).not.toContain("<script>alert(1)</script>");
    expect(outsideScripts).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    // VM test for hover highlight, hover detail rendering, and click-to-open-document.
    const scripts = scriptBodies(erHtml);
    const erPayload = scripts.find((body) => body.includes('"placed_by"')) ?? "[]";
    const controllerScript = scripts.find((body) => !body.startsWith("[")) ?? "";

    const host = createFakeHost();
    const mount = createFakeRoot(erHtml);
    const erRoot = new FakeElement("section", { "data-cm-er": "" });
    const edgeOrderCustomer = new FakeElement("g", {
      class: "cm-er-edge",
      "data-cm-er-edge": "",
      "data-from": "Order",
      "data-to": "Customer",
    });
    const nodeOrder = new FakeElement("g", {
      class: "cm-er-node",
      "data-cm-er-node": "Order",
      "data-cm-er-doc": "order-spec",
    });
    const nodeCustomer = new FakeElement("g", {
      class: "cm-er-node",
      "data-cm-er-node": "Customer",
      "data-cm-er-doc": "customer-spec",
    });
    const nodeAudit = new FakeElement("g", {
      class: "cm-er-node",
      "data-cm-er-node": "AuditLog",
      "data-cm-er-doc": "audit-spec",
    });
    const detail = new FakeElement("div", { "data-cm-er-detail": "" });
    const erDataScript = new FakeElement("script", { "data-cm-er-data": "" }, erPayload);
    const wikiLink = new FakeElement("a", { "data-cm-doc-link": "audit-spec" });
    erRoot.append(edgeOrderCustomer, nodeOrder, nodeCustomer, nodeAudit, detail);
    mount.root.append(erRoot, erDataScript, wikiLink);
    host.container.append(mount.root);

    host.runScript(controllerScript);

    // Hovering Order highlights Order, its neighbor Customer, and edge Order->Customer, while dimming AuditLog.
    host.document.dispatchEvent({ type: "mouseover", target: nodeOrder });
    expect(nodeOrder.getAttribute("class")).toContain("is-hovered");
    expect(nodeCustomer.getAttribute("class")).toContain("is-neighbor");
    expect(nodeAudit.getAttribute("class")).toContain("is-dimmed");
    expect(edgeOrderCustomer.getAttribute("class")).toContain("is-highlighted");
    expect(detail.getAttribute("data-cm-er-active")).toBe("Order");
    expect(detail.innerHTML).toContain("customer_id");
    expect(detail.innerHTML).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(detail.innerHTML).not.toContain("<script>alert(1)</script>");

    // Mouseout clears highlight classes.
    host.document.dispatchEvent({ type: "mouseout", target: nodeOrder });
    expect(nodeAudit.getAttribute("class")).not.toContain("is-dimmed");

    // Clicking Customer node selects customer-spec document.
    host.document.dispatchEvent({ type: "click", target: nodeCustomer });
    expect(mount.articles[1]?.hidden).toBe(false);
    expect(mount.articles[0]?.hidden).toBe(true);

    // Clicking wiki link switches to audit-spec document.
    let prevented = false;
    host.document.dispatchEvent({ type: "click", target: wikiLink, preventDefault: () => { prevented = true; } });
    expect(prevented).toBe(true);
    expect(mount.articles[2]?.hidden).toBe(false);
  });
});

describe("resolveSelectedId", () => {
  it("falls back to the first document when the requested id is absent", () => {
    expect(resolveSelectedId({ title: "t", documents: [hostile, guide], selectedId: documentId("missing"), warnings: [] })).toBe("hostile");
    expect(resolveSelectedId({ title: "t", documents: [], warnings: [] })).toBeUndefined();
  });
});

describe("html helpers", () => {
  it("escapes the five HTML-significant characters", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  });

  it.each([
    ["https://example.com", "https://example.com"],
    ["HTTP://EXAMPLE.COM", "HTTP://EXAMPLE.COM"],
    ["#anchor", "#anchor"],
    ["/root/path", "/root/path"],
    ["  https://trimmed.example  ", "https://trimmed.example"],
  ])("allows %s", (input, expected) => {
    expect(sanitizeUrl(input)).toBe(expected);
  });

  it.each([
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "java\u0000script:alert(1)",
    "data:text/html,<script>",
    "vbscript:x",
    "mailto:a@b.c",
    "//evil.example",
    "/\\evil.example",
    "relative.md",
    "",
  ])("rejects %j", (input) => {
    expect(sanitizeUrl(input)).toBeUndefined();
  });

  it("serializes JSON with every '<' escaped", () => {
    expect(serializeJsonForScript({ a: "</script><!--" })).toBe('{"a":"\\u003c/script>\\u003c!--"}');
  });
});
