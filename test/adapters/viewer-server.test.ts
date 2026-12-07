import { writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileDocumentRepository } from "../../src/adapters/fs/file-document-repository.js";
import { type ViewerServer, createViewerServer } from "../../src/adapters/http/viewer-server.js";
import { ContextService } from "../../src/app/context-service.js";
import { FakeClock } from "../support/clock.js";
import { documentId, tag } from "../support/documents.js";
import { makeTempDir } from "../support/temp-dir.js";

const servers: ViewerServer[] = [];
const aborts: AbortController[] = [];

afterEach(async () => {
  for (const controller of aborts.splice(0)) {
    controller.abort();
  }
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function start() {
  const docsDir = path.join(makeTempDir(), "docs");
  const service = new ContextService({ repository: new FileDocumentRepository(docsDir), clock: new FakeClock() });
  await service.upsertDocument({
    id: documentId("architecture-overview"),
    title: "Architecture overview",
    summary: "Layers and adapters.",
    category: "architecture",
    tags: [tag("layers")],
    body: "## Domain\n\nPure code.\n\n## Adapters\n\nThin shells.",
  });
  const viewer = createViewerServer({ service, docsDir });
  servers.push(viewer);
  const { url, port } = await viewer.listen(0);
  return { url, port, service, docsDir };
}

function rawGet(port: number, requestPath: string, host: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: requestPath, headers: { host } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function openEvents(url: string) {
  const controller = new AbortController();
  aborts.push(controller);
  const response = await fetch(new URL("/api/events", url), { signal: controller.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    response,
    async next(event: string): Promise<string> {
      for (;;) {
        const end = buffer.indexOf("\n\n");
        if (end !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (frame.split("\n").includes(`event: ${event}`)) {
            return frame;
          }
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) {
          throw new Error(`stream ended before "${event}"`);
        }
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
  };
}

describe("viewer server", () => {
  it("binds to 127.0.0.1 on an ephemeral port", async () => {
    const { url, port } = await start();

    expect(port).toBeGreaterThan(0);
    expect(url).toBe(`http://127.0.0.1:${port}/`);
  });

  it("serves the interactive viewer page with theme toggle, live refresh and rendered documents", async () => {
    const { url } = await start();

    const response = await fetch(url);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(html).toContain("data-viewer-theme");
    expect(html).toContain(':root[data-theme="dark"]');
    expect(html).toContain('new EventSource("/api/events")');
    expect(html).toContain("data-cm-search");
    expect(html).toContain('data-cm-filter="category"');
    expect(html).toContain('<a href="#architecture-overview--domain" data-cm-toc>Domain</a>');
    expect(html).toContain('<h2 id="architecture-overview--adapters">Adapters</h2>');
  });

  it("serves health, list and single-document JSON APIs", async () => {
    const { url } = await start();

    const health = await fetch(new URL("/api/health", url));
    const list = await fetch(new URL("/api/documents?q=shells&category=architecture&tag=layers&limit=5", url));
    const single = await fetch(new URL("/api/documents/architecture-overview", url));

    expect(await health.json()).toEqual({ status: "ok", version: 0 });
    expect(list.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const listing = (await list.json()) as { total: number; items: Array<{ id: string }> };
    expect(listing.total).toBe(1);
    expect(listing.items.map((item) => item.id)).toEqual(["architecture-overview"]);
    const document = (await single.json()) as { document: { id: string }; html: string; toc: unknown[] };
    expect(document.document.id).toBe("architecture-overview");
    expect(document.html).toContain('<h2 id="domain">Domain</h2>');
    expect(document.toc).toEqual([
      { depth: 2, text: "Domain", anchor: "domain" },
      { depth: 2, text: "Adapters", anchor: "adapters" },
    ]);
  });

  it("maps domain errors to HTTP status codes", async () => {
    const { url } = await start();

    const missing = await fetch(new URL("/api/documents/missing", url));
    const invalidId = await fetch(new URL("/api/documents/Bad%20Id", url));
    const traversal = await fetch(new URL("/api/documents/..%2F..%2Fetc%2Fpasswd", url));
    const badLimit = await fetch(new URL("/api/documents?limit=abc", url));
    const unknown = await fetch(new URL("/nope", url));
    const post = await fetch(url, { method: "POST" });

    expect([missing.status, invalidId.status, traversal.status, badLimit.status, unknown.status, post.status]).toEqual([
      404, 400, 400, 400, 404, 405,
    ]);
    expect(await missing.json()).toMatchObject({ error: { kind: "not_found", id: "missing" } });
    expect(await invalidId.json()).toMatchObject({ error: { kind: "validation_error" } });
    expect(await badLimit.json()).toMatchObject({ error: { kind: "validation_error", issues: [{ path: "limit" }] } });
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  });

  it("rejects requests for foreign Host headers (DNS rebinding)", async () => {
    const { port } = await start();

    expect((await rawGet(port, "/api/health", "evil.example")).status).toBe(403);
    expect((await rawGet(port, "/api/health", `localhost:${port}`)).status).toBe(200);
  });

  it("escapes hostile document content in the page", async () => {
    const { url, service } = await start();
    await service.upsertDocument({
      id: documentId("hostile"),
      title: "<img src=x onerror=alert(1)>",
      body: "<script>alert(1)</script>",
    });

    const html = await (await fetch(url)).text();

    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("pushes a change event over SSE when a document file changes, and serves the new content", async () => {
    const { url, service } = await start();
    const events = await openEvents(url);

    expect(events.response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(await events.next("ready")).toContain('data: {"version":0,"watching":true}');

    await service.upsertDocument({ id: documentId("fresh-doc"), title: "Fresh doc" });

    expect(await events.next("change")).toMatch(/data: \{"version":\d+\}/);
    expect(await (await fetch(url)).text()).toContain("Fresh doc");
    expect(((await (await fetch(new URL("/api/health", url))).json()) as { version: number }).version).toBeGreaterThan(0);
  });

  it("keeps broadcasting SSE updates to remaining clients after another client disconnects", async () => {
    const { url, service } = await start();
    const dropped = await openEvents(url);
    const active = await openEvents(url);

    await dropped.next("ready");
    await active.next("ready");

    aborts[0]?.abort();
    await new Promise((resolve) => setTimeout(resolve, 30));

    await service.upsertDocument({ id: documentId("after-drop"), title: "After drop" });
    expect(await active.next("change")).toMatch(/data: \{"version":\d+\}/);
  });

  it("returns HTTP 200 with warnings in [data-viewer-alert] while still rendering valid documents", async () => {
    const { url, docsDir } = await start();
    writeFileSync(path.join(docsDir, "Bad_Name.md"), "# Invalid filename");
    writeFileSync(path.join(docsDir, "broken.md"), "not a document");

    const page = await fetch(url);
    const html = await page.text();
    const api = await fetch(new URL("/api/documents", url));
    const listing = (await api.json()) as {
      items: Array<{ id: string }>;
      warnings: Array<{ file: string; kind: string; issues?: Array<{ path: string }> }>;
    };

    expect(page.status).toBe(200);
    const alertMatch = /<div data-viewer-alert>([\s\S]*?)<\/div>\s*<style>/.exec(html);
    expect(alertMatch?.[1]).toContain('role="alert"');
    expect(alertMatch?.[1]).toContain("Bad_Name.md");
    expect(alertMatch?.[1]).toContain("broken.md");
    expect(alertMatch?.[1]).toContain("frontmatter");
    expect(html).toContain('<article class="cm-doc" data-cm-doc="architecture-overview">');
    expect(api.status).toBe(200);
    expect(listing.items.map((item) => item.id)).toEqual(["architecture-overview"]);
    expect(listing.warnings).toMatchObject([
      { file: "Bad_Name.md", kind: "invalid_filename" },
      { file: "broken.md", kind: "invalid_document", issues: [{ path: "frontmatter" }] },
    ]);
  });
});
