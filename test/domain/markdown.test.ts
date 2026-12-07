import { describe, expect, it } from "vitest";
import {
  extractToc,
  parseDocumentMarkdown,
  renderMarkdownToSafeHtml,
  serializeDocumentMarkdown,
} from "../../src/domain/markdown.js";
import { BODY_MAX_LENGTH } from "../../src/domain/types.js";
import { makeDocument } from "../support/documents.js";

describe("document markdown format", () => {
  it("round-trips every field, including quotes, colons and unicode", () => {
    const document = makeDocument({
      id: "adr-0001-storage",
      title: 'Store docs as "one file per id": why?',
      summary: "設計判断 — keeps writes atomic # not a comment",
      category: "decision",
      status: "archived",
      tags: ["storage", "adr"],
      body: "## Context\n\n```ts\nconst x = 1;\n```\n\n---\n\nTrailing text",
      createdAt: "2026-03-01T10:00:00.000Z",
      updatedAt: "2026-03-02T11:30:00.000Z",
    });

    const text = serializeDocumentMarkdown(document);
    const parsed = parseDocumentMarkdown(text);

    expect(parsed).toEqual({ ok: true, value: document });
    expect(text.startsWith("---\nid: adr-0001-storage\n")).toBe(true);
    expect(text).toContain('tags: ["storage", "adr"]');
    expect(text.endsWith("Trailing text\n")).toBe(true);
  });

  it("round-trips an empty body", () => {
    const document = makeDocument({ body: "" });
    expect(parseDocumentMarkdown(serializeDocumentMarkdown(document))).toEqual({ ok: true, value: document });
  });

  it("accepts hand-written YAML: plain scalars, block tag lists, CRLF and BOM", () => {
    const source = [
      "﻿---",
      "id: hand-written",
      "title: Hand written  doc",
      "category: guide",
      "status: draft",
      "tags:",
      "  - Alpha",
      "  - 'beta'",
      "createdAt: 2026-01-01T00:00:00Z",
      "updatedAt: 2026-01-02T00:00:00Z",
      "---",
      "",
      "",
      "Body line",
      "",
    ].join("\r\n");

    const parsed = parseDocumentMarkdown(source);

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.title).toBe("Hand written doc");
      expect(parsed.value.summary).toBe("");
      expect(parsed.value.tags).toEqual(["alpha", "beta"]);
      expect(parsed.value.body).toBe("Body line");
    }
  });

  it.each([
    ["no frontmatter", "# Just markdown", "frontmatter"],
    ["unterminated frontmatter", "---\nid: a\n", "frontmatter"],
    ["unknown field", "---\nid: a\ntitle: T\ncategory: note\nstatus: active\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-01T00:00:00Z\nowner: me\n---\n", "owner"],
    ["duplicate field", "---\nid: a\nid: b\n---\n", "id"],
    ["invalid id", "---\nid: Not Valid\ntitle: T\ncategory: note\nstatus: active\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-01T00:00:00Z\n---\n", "id"],
    ["unknown category", "---\nid: a\ntitle: T\ncategory: misc\nstatus: active\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-01T00:00:00Z\n---\n", "category"],
    ["bad timestamp", "---\nid: a\ntitle: T\ncategory: note\nstatus: active\ncreatedAt: yesterday\nupdatedAt: 2026-01-01T00:00:00Z\n---\n", "createdAt"],
    ["invalid tag", '---\nid: a\ntitle: T\ncategory: note\nstatus: active\ntags: ["ok", "no spaces"]\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-01T00:00:00Z\n---\n', "tags"],
    ["missing title", "---\nid: a\ncategory: note\nstatus: active\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-01T00:00:00Z\n---\n", "title"],
    ["broken JSON string", '---\nid: a\ntitle: "unterminated\n---\n', "title"],
  ])("rejects %s with a validation_error naming the field", (_name, source, path) => {
    const parsed = parseDocumentMarkdown(source);

    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.kind).toBe("validation_error");
      if (parsed.error.kind === "validation_error") {
        expect(parsed.error.issues.map((issue) => issue.path)).toContain(path);
      }
    }
  });

  it("enforces BODY_MAX_LENGTH when parsing Markdown documents", () => {
    const valid = serializeDocumentMarkdown(makeDocument({ body: "a".repeat(BODY_MAX_LENGTH) }));
    const tooLarge = serializeDocumentMarkdown(makeDocument({ body: "a".repeat(BODY_MAX_LENGTH + 1) }));

    expect(parseDocumentMarkdown(valid).ok).toBe(true);
    const rejected = parseDocumentMarkdown(tooLarge);
    expect(rejected).toMatchObject({
      ok: false,
      error: { kind: "validation_error", issues: [{ path: "body" }] },
    });
  });
});

describe("renderMarkdownToSafeHtml", () => {
  it("renders headings h1-h4 with anchor ids and clamps deeper headings to h4", () => {
    const html = renderMarkdownToSafeHtml("# Title\n## Sub *one*\n#### Deep\n###### Deeper");

    expect(html).toContain('<h1 id="title">Title</h1>');
    expect(html).toContain('<h2 id="sub-one">Sub <em>one</em></h2>');
    expect(html).toContain('<h4 id="deep">Deep</h4>');
    expect(html).toContain('<h4 id="deeper">Deeper</h4>');
    expect(html).not.toContain("<h6");
  });

  it("prefixes anchors when asked", () => {
    expect(renderMarkdownToSafeHtml("## Setup", { anchorPrefix: "guide--" })).toBe('<h2 id="guide--setup">Setup</h2>');
  });

  it("renders paragraphs, emphasis, strikethrough, inline code and hard breaks", () => {
    const html = renderMarkdownToSafeHtml("Some **bold**, _it_, ***both***, ~~gone~~ and `a<b>`  \nnext\\\nlast");

    expect(html).toBe(
      "<p>Some <strong>bold</strong>, <em>it</em>, <strong><em>both</em></strong>, <del>gone</del> and <code>a&lt;b&gt;</code><br>\nnext<br>\nlast</p>",
    );
  });

  it("leaves intraword underscores and unmatched markers alone", () => {
    expect(renderMarkdownToSafeHtml("snake_case_name and 2 * 3 * x")).toBe("<p>snake_case_name and 2 * 3 * x</p>");
  });

  it("renders fenced code blocks verbatim and escaped, with a sanitized language class", () => {
    const html = renderMarkdownToSafeHtml('```ts\nconst a = "<b>" && 1 < 2;\n**not bold**\n```\n\n~~~bad"lang\nx\n~~~');

    expect(html).toContain('<pre><code class="language-ts">const a = &quot;&lt;b&gt;&quot; &amp;&amp; 1 &lt; 2;\n**not bold**</code></pre>');
    expect(html).toContain("<pre><code>x</code></pre>");
  });

  it("renders nested, ordered and task lists", () => {
    const html = renderMarkdownToSafeHtml("- one\n  - nested\n- [x] done\n- [ ] todo\n\n3. three\n4. four");

    expect(html).toBe(
      [
        "<ul>",
        "<li>one\n<ul>\n<li>nested</li>\n</ul></li>",
        '<li><input type="checkbox" disabled checked> done</li>',
        '<li><input type="checkbox" disabled> todo</li>',
        "</ul>",
        '<ol start="3">',
        "<li>three</li>",
        "<li>four</li>",
        "</ol>",
      ].join("\n"),
    );
  });

  it("wraps list items in paragraphs when the list is loose", () => {
    expect(renderMarkdownToSafeHtml("- a\n\n- b")).toBe("<ul>\n<li><p>a</p></li>\n<li><p>b</p></li>\n</ul>");
  });

  it("renders blockquotes and horizontal rules", () => {
    expect(renderMarkdownToSafeHtml("> quoted **text**\n> more\n\n***")).toBe(
      "<blockquote>\n<p>quoted <strong>text</strong>\nmore</p>\n</blockquote>\n<hr>",
    );
  });

  it("renders tables with alignment and escaped pipes", () => {
    const html = renderMarkdownToSafeHtml("| Name | Value |\n|:-----|------:|\n| `a\\|b` | 1 |\n| short |");

    expect(html).toBe(
      '<div class="md-table"><table><thead><tr><th style="text-align:left">Name</th><th style="text-align:right">Value</th></tr></thead>' +
        '<tbody><tr><td style="text-align:left"><code>a|b</code></td><td style="text-align:right">1</td></tr>' +
        '<tr><td style="text-align:left">short</td><td style="text-align:right"></td></tr></tbody></table></div>',
    );
  });

  it("renders only http(s), fragment and root-relative links", () => {
    const html = renderMarkdownToSafeHtml(
      "[web](https://example.com/a?b=1&c=2) [frag](#setup) [root](/docs/x) <https://auto.example>",
    );

    expect(html).toContain('<a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">web</a>');
    expect(html).toContain('<a href="#setup">frag</a>');
    expect(html).toContain('<a href="/docs/x">root</a>');
    expect(html).toContain('<a href="https://auto.example" target="_blank" rel="noopener noreferrer">https://auto.example</a>');
  });

  it.each([
    "[x](javascript:alert(1))",
    "[x](JaVaScRiPt:alert(1))",
    "[x](data:text/html;base64,PHNjcmlwdD4=)",
    "[x](vbscript:msgbox)",
    "[x](//evil.example/path)",
    "[x](relative/path.md)",
    "[x](<java\tscript:alert(1)>)",
    "![x](javascript:alert(1))",
  ])("drops the link but keeps the text for %s", (markdown) => {
    const html = renderMarkdownToSafeHtml(markdown);

    expect(html).toBe("<p>x</p>");
  });

  it("escapes raw HTML, script tags and event handlers everywhere", () => {
    const html = renderMarkdownToSafeHtml(
      [
        "<script>alert(1)</script>",
        "",
        '# <img src=x onerror="alert(1)">',
        "",
        '[<b onmouseover="x()">label</b>](https://ok.example "t")',
        "",
        "| <svg onload=alert(1)> |",
        "|---|",
        "| <iframe src=evil> |",
        "",
        "- <a href=javascript:alert(1)>bad</a>",
        "",
        '> "><script>alert(2)</script>',
      ].join("\n"),
    );

    expect(html).not.toMatch(/<(script|img|svg|iframe|b )/i);
    expect(html).not.toMatch(/<a href="javascript/i);
    expect(html).not.toMatch(/<[a-z][^>]*\son\w+\s*=/i);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("does not let attribute values break out of quotes", () => {
    const html = renderMarkdownToSafeHtml('[x](https://a.example/"onmouseover="alert(1))');

    expect(html).toBe(
      '<p><a href="https://a.example/&quot;onmouseover=&quot;alert(1)" target="_blank" rel="noopener noreferrer">x</a></p>',
    );
  });
});

describe("extractToc", () => {
  it("lists headings in order with plain text and de-duplicated anchors, skipping code blocks", () => {
    const toc = extractToc(
      "# Guide\n## Setup `npm`\n```\n## not a heading\n```\n## Setup npm\n### [Link](https://x.example) text\n## 日本語 見出し",
    );

    expect(toc).toEqual([
      { depth: 1, text: "Guide", anchor: "guide" },
      { depth: 2, text: "Setup npm", anchor: "setup-npm" },
      { depth: 2, text: "Setup npm", anchor: "setup-npm-1" },
      { depth: 3, text: "Link text", anchor: "link-text" },
      { depth: 2, text: "日本語 見出し", anchor: "日本語-見出し" },
    ]);
  });

  it("matches the ids emitted by the renderer", () => {
    const markdown = "## A\n## A\n## !!!";
    const html = renderMarkdownToSafeHtml(markdown);

    for (const entry of extractToc(markdown)) {
      expect(html).toContain(`id="${entry.anchor}"`);
    }
    expect(extractToc(markdown).map((entry) => entry.anchor)).toEqual(["a", "a-1", "section"]);
  });

  it("never collides when a heading already contains a numeric suffix", () => {
    const markdown = "# foo\n# foo\n# foo-1\n# foo";
    const anchors = extractToc(markdown).map((entry) => entry.anchor);

    expect(anchors).toEqual(["foo", "foo-1", "foo-1-1", "foo-2"]);
    expect(new Set(anchors).size).toBe(anchors.length);
  });
});

describe("markdown resilience and linear-time parsing", () => {
  it("caps nesting depth without throwing on deeply nested blockquotes or lists", () => {
    const deepQuote = `${"> ".repeat(2_000)}deep`;
    const deepList = Array.from({ length: 1_200 }, (_, i) => `${"  ".repeat(i)}- item`).join("\n");

    expect(() => renderMarkdownToSafeHtml(deepQuote)).not.toThrow();
    expect(renderMarkdownToSafeHtml(deepQuote)).toContain("deep");
    expect(() => renderMarkdownToSafeHtml(deepList)).not.toThrow();
    expect(renderMarkdownToSafeHtml(deepList)).toContain("item");
  });

  it("renders pathological inline and block inputs in linear time", () => {
    const cases = [
      "*a ".repeat(20_000),
      "[a](".repeat(20_000),
      `${"[a](".repeat(20_000)})`,
      `# a${" ".repeat(40_000)}`,
      `| a | b |\n| --- | --- |${" ".repeat(40_000)}`,
    ];

    for (const input of cases) {
      const start = performance.now();
      const html = renderMarkdownToSafeHtml(input);
      const elapsedMs = performance.now() - start;
      expect(html.length).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(500);
    }
  });
});
