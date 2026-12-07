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
    expect(css).toMatch(/html, body \{ background: transparent; \}/);
    expect(css).toMatch(/\.cm \{ background: transparent;/);
    expect(css).not.toMatch(/\d+(?:\.\d+)?d?vh\b/);
    expect(css).not.toMatch(/height:\s*100%/);
    const rootRule = /\.cm \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rootRule).not.toMatch(/padding|border|margin|box-shadow/);
  });

  it("uses only the T3 theme variables and never accent surfaces for badges", () => {
    const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1] ?? ""));

    expect([...used].filter((name) => !ALLOWED_VARIABLES.has(name))).toEqual([]);
    expect(css).not.toContain("--accent");
    expect(css).toMatch(/\.cm-badge \{ background: var\(--secondary\); color: var\(--secondary-foreground\);/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });

  it("switches to a single column below 560px", () => {
    expect(css).toMatch(/@media \(max-width: 559px\) \{\s*\.cm-layout \{ grid-template-columns: minmax\(0, 1fr\); \}/);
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

  it("renders a compact escaped warning callout while keeping valid documents visible", () => {
    const withWarnings = renderT3DocumentsHtml({
      title: "With warnings",
      documents: [guide],
      warnings: [
        { file: "Bad_<Name>.md", kind: "invalid_filename", message: "Invalid filename <script>alert(1)</script>" },
        {
          file: "broken.md",
          kind: "invalid_document",
          message: "Invalid document frontmatter.",
          issues: [{ path: "frontmatter", message: "Missing closing ---." }],
        },
      ],
    });
    const outsideScripts = withWarnings.replace(/<script(?: [^>]*)?>[\s\S]*?<\/script>/g, "");

    expect(outsideScripts).toContain("data-cm-warnings");
    expect(outsideScripts).toContain("2 files were skipped");
    expect(outsideScripts).toContain("Bad_&lt;Name&gt;.md");
    expect(outsideScripts).toContain("broken.md");
    expect(outsideScripts).toContain("frontmatter");
    expect(outsideScripts).not.toContain("<script>alert(1)</script>");
    expect(outsideScripts).toContain('<article class="cm-doc" data-cm-doc="setup-guide">');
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
