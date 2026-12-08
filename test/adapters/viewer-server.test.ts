import { readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileDocumentRepository } from "../../src/adapters/fs/file-document-repository.js";
import { MAX_POST_BODY_BYTES, type ViewerServer, createViewerServer } from "../../src/adapters/http/viewer-server.js";
import { ContextService } from "../../src/app/context-service.js";
import type { DocumentRepository } from "../../src/domain/ports.js";
import { err, ioError } from "../../src/domain/types.js";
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

function extractViewerAlert(html: string): string {
  const startMarker = "<div data-viewer-alert>";
  const start = html.indexOf(startMarker);
  if (start === -1) return "";
  let depth = 1;
  let index = start + startMarker.length;
  const tagPattern = /<\/?div\b[^>]*>/gi;
  tagPattern.lastIndex = index;
  while (depth > 0) {
    const match = tagPattern.exec(html);
    if (match === null) break;
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) {
      return html.slice(start + startMarker.length, match.index);
    }
    index = tagPattern.lastIndex;
  }
  return "";
}

describe("viewer server", () => {
  it("delegates rendering to ContextService without importing domain markdown, graph, or HTML renderers", () => {
    const source = readFileSync(path.resolve("src/adapters/http/viewer-server.ts"), "utf8");

    expect(source).not.toMatch(/domain\/markdown/);
    expect(source).not.toMatch(/domain\/t3-html-renderer/);
    expect(source).not.toMatch(/domain\/graph/);
  });

  it("binds to 127.0.0.1 on an ephemeral port", async () => {
    const { url, port } = await start();

    expect(port).toBeGreaterThan(0);
    expect(url).toBe(`http://127.0.0.1:${port}/`);
  });

  it("redirects single-project / to /projects/default and serves the interactive viewer page with project-scoped links", async () => {
    const { url } = await start();

    const redirectRes = await fetch(url, { redirect: "manual" });
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.get("location")).toBe("/projects/default");

    const response = await fetch(url);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(html).toContain("data-viewer-theme");
    expect(html).toContain("data-viewer-live");
    expect(html).toContain("data-viewer-alert");
    expect(html).toContain("data-cm-root");
    expect(html).toContain("data-cm-search");
    expect(html).toContain('data-cm-filter="category"');
    expect(html).toContain('href="/projects/default/docs/architecture-overview"');
    expect(html).toContain('apiUrl("/events")');
    expect(html).toContain('<a href="#architecture-overview--domain" data-cm-toc>Domain</a>');
    expect(html).toContain('<h2 id="architecture-overview--adapters">Adapters</h2>');
  });

  it("serves /projects hub, /projects/:id/docs/:docId permalinks, 404 on unknown project/doc, and project-scoped SSE isolation", async () => {
    const dirA = path.join(makeTempDir(), "alpha");
    const dirB = path.join(makeTempDir(), "beta");
    const clock = new FakeClock();
    const serviceA = new ContextService({ repository: new FileDocumentRepository(dirA), clock });
    const serviceB = new ContextService({ repository: new FileDocumentRepository(dirB), clock });
    await serviceA.upsertDocument({ id: documentId("alpha-doc"), title: "Alpha Doc", category: "spec", body: "Alpha body" });
    await serviceB.upsertDocument({ id: documentId("beta-doc"), title: "Beta Doc", category: "spec", body: "Beta body" });

    const { WorkspaceRegistry } = await import("../../src/app/workspace-registry.js");
    const registry = new WorkspaceRegistry({
      defaultProjectId: "alpha" as import("../../src/contracts/workspace-schemas.js").ProjectId,
      projects: [
        {
          id: "alpha" as import("../../src/contracts/workspace-schemas.js").ProjectId,
          name: "Alpha Project",
          kind: "local",
          location: dirA,
          syncable: false,
          watchDir: dirA,
          service: serviceA,
        },
        {
          id: "beta" as import("../../src/contracts/workspace-schemas.js").ProjectId,
          name: "Beta Project",
          kind: "local",
          location: dirB,
          syncable: false,
          watchDir: dirB,
          service: serviceB,
        },
      ],
    });
    const viewer = createViewerServer({ registry, title: "Context Atlas" });
    servers.push(viewer);
    const { url } = await viewer.listen(0);

    // Hub at / and /projects
    for (const hubPath of ["/", "/projects"]) {
      const hub = await fetch(new URL(hubPath, url));
      expect(hub.status).toBe(200);
      const html = await hub.text();
      expect(html).toContain('href="/projects/alpha"');
      expect(html).toContain('href="/projects/beta"');
    }

    // Direct doc permalink
    const docPage = await fetch(new URL("/projects/beta/docs/beta-doc", url));
    expect(docPage.status).toBe(200);
    const docHtml = await docPage.text();
    expect(docHtml).toContain("Beta Doc");
    expect(docHtml).not.toContain("Alpha Doc");

    // Unknown doc returns 404 with alert and full project index
    const missingDoc = await fetch(new URL("/projects/beta/docs/no-such-doc", url));
    expect(missingDoc.status).toBe(404);
    const missingDocHtml = await missingDoc.text();
    expect(missingDocHtml).toContain("no-such-doc");
    expect(missingDocHtml).toContain("Beta Doc");

    // Unknown project returns 404 with hub links
    const missingProj = await fetch(new URL("/projects/ghost-project", url));
    expect(missingProj.status).toBe(404);
    const missingProjHtml = await missingProj.text();
    expect(missingProjHtml).toContain("ghost-project");
    expect(missingProjHtml).toContain('href="/projects/alpha"');

    // Legacy ?project=beta&doc=beta-doc redirects 302 to /projects/beta/docs/beta-doc
    const legacy = await fetch(new URL("/?project=beta&doc=beta-doc&mode=physical&tab=er", url), { redirect: "manual" });
    expect(legacy.status).toBe(302);
    expect(legacy.headers.get("location")).toBe("/projects/beta/docs/beta-doc?mode=physical&tab=er");

    // Project-scoped SSE isolates events strictly to the subscribed project
    const controller = new AbortController();
    aborts.push(controller);
    const sseRes = await fetch(new URL("/api/projects/beta/events", url), { signal: controller.signal });
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const readFrame = async () => {
      for (;;) {
        const idx = buf.indexOf("\n\n");
        if (idx !== -1) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          return frame;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error("SSE ended");
        buf += decoder.decode(chunk.value, { stream: true });
      }
    };
    expect(await readFrame()).toContain('"projectId":"beta"');

    // Mutate alpha (should NOT trigger beta SSE), then mutate beta (SHOULD trigger beta SSE)
    await fetch(new URL("/api/projects/alpha/documents", url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "alpha-two", title: "Alpha Two" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 160));
    await fetch(new URL("/api/projects/beta/documents", url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "beta-two", title: "Beta Two" }),
    });
    const changeFrame = await readFrame();
    expect(changeFrame).toContain("event: change");
    expect(changeFrame).toContain('"projectId":"beta"');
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
    const alertHtml = extractViewerAlert(html);
    expect(alertHtml).toContain('role="alert"');
    expect(alertHtml).toContain("Bad_Name.md");
    expect(alertHtml).toContain("broken.md");
    expect(alertHtml).toContain("frontmatter");
    expect(html).toContain('<article class="cm-doc" data-cm-doc="architecture-overview">');
    expect(api.status).toBe(200);
    expect(listing.items.map((item) => item.id)).toEqual(["architecture-overview"]);
    expect(listing.warnings).toMatchObject([
      { file: "Bad_Name.md", kind: "invalid_filename" },
      { file: "broken.md", kind: "invalid_document", issues: [{ path: "frontmatter" }] },
    ]);
  });

  it("returns HTTP 500 with an alert and live-refresh placeholder on repository I/O failures", async () => {
    const docsDir = makeTempDir();
    const failingRepo: DocumentRepository = {
      list: async () => err(ioError("disk offline")),
      getById: async () => err(ioError("disk offline")),
      save: async () => err(ioError("disk offline")),
      delete: async () => err(ioError("disk offline")),
    };
    const service = new ContextService({ repository: failingRepo, clock: new FakeClock() });
    const viewer = createViewerServer({ service, docsDir });
    servers.push(viewer);
    const { url } = await viewer.listen(0);

    const page = await fetch(url);
    const html = await page.text();

    expect(page.status).toBe(500);
    const alertHtml = extractViewerAlert(html);
    expect(alertHtml).toContain('role="alert"');
    expect(alertHtml).toContain("io_error");
    expect(alertHtml).toContain("disk offline");
    expect(html).toContain("data-cm-root");
  });

  it("serves GET /api/atlas and honors query params doc, entity, mode, and tab on GET /", async () => {
    const { url, service } = await start();
    await service.upsertDocument({
      id: documentId("order-spec"),
      title: "Order Spec",
      category: "spec",
      body: [
        "Links to [[architecture-overview]].",
        "",
        "```er",
        JSON.stringify({
          name: "Order",
          kind: "table",
          logicalName: "注文",
          fields: [{ name: "id", type: "uuid", key: "pk", nullable: false }],
          relations: [{ to: "MissingEntity", label: "references" }],
        }),
        "```",
      ].join("\n"),
    });

    const atlasRes = await fetch(new URL("/api/atlas?entity=Order", url));
    expect(atlasRes.status).toBe(200);
    const snapshot = (await atlasRes.json()) as {
      selectedId: string;
      selectedEntity: string;
      atlas: {
        entities: Array<{ name: string }>;
        backlinksByDoc: Record<string, Array<{ sourceDocId: string }>>;
        diagnostics: Array<{ kind: string }>;
      };
    };
    expect(snapshot.selectedId).toBe("order-spec");
    expect(snapshot.selectedEntity).toBe("Order");
    expect(snapshot.atlas.entities.map((e) => e.name)).toEqual(["Order"]);
    expect(snapshot.atlas.backlinksByDoc["architecture-overview"]?.map((b) => b.sourceDocId)).toEqual(["order-spec"]);
    expect(snapshot.atlas.diagnostics.map((d) => d.kind)).toContain("broken_relation");

    const pageRes = await fetch(new URL("/?doc=order-spec&entity=Order&mode=physical&tab=backlinks", url));
    const pageHtml = await pageRes.text();
    expect(pageRes.status).toBe(200);
    expect(pageHtml).toContain('data-atlas-mode="physical"');
    expect(pageHtml).toContain('data-atlas-tab="backlinks"');
    expect(pageHtml).toContain('data-atlas-entity="Order"');
    expect(pageHtml).toContain("<th>物理型</th>");
  });

  it("supports POST /api/documents with creation, update, conflict detection, and SSE notification", async () => {
    const { url, port } = await start();
    const events = await openEvents(url);
    await events.next("ready");

    const createdRes = await fetch(new URL("/api/documents", url), {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        id: "payment-spec",
        title: "Payment Spec",
        category: "spec",
        summary: "Handles payments.",
        tags: ["billing"],
        body: "> [!DECIDED]\n> Use idempotency keys.\n\nSee [[architecture-overview]].",
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { change: string; document: { id: string; updatedAt: string } };
    expect(created.change).toBe("created");
    expect(created.document.id).toBe("payment-spec");
    expect(await events.next("change")).toMatch(/data: \{"version":\d+\}/);

    const updatedRes = await fetch(new URL("/api/documents", url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "payment-spec",
        summary: "Handles card payments.",
        expectedUpdatedAt: created.document.updatedAt,
      }),
    });
    expect(updatedRes.status).toBe(200);
    expect(((await updatedRes.json()) as { change: string }).change).toBe("updated");

    const conflictRes = await fetch(new URL("/api/documents", url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "payment-spec",
        summary: "Stale write",
        expectedUpdatedAt: created.document.updatedAt,
      }),
    });
    expect(conflictRes.status).toBe(409);
    expect(await conflictRes.json()).toMatchObject({ error: { kind: "conflict" } });
  });

  it("enforces Origin, Content-Type, body size, method, and schema security checks on POST /api/documents", async () => {
    const { url, port } = await start();
    const endpoint = new URL("/api/documents", url);

    const evilOrigin = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ id: "x", title: "X" }),
    });
    const wrongPortOrigin = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port === 65535 ? 65534 : port + 1}` },
      body: JSON.stringify({ id: "x", title: "X" }),
    });
    const nullOrigin = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "null" },
      body: JSON.stringify({ id: "x", title: "X" }),
    });
    const wrongContentType = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ id: "x", title: "X" }),
    });
    const badJson = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{ not json",
    });
    const badSchema = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "../escape", title: "Bad" }),
    });
    const tooLarge = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "huge-doc", title: "Huge", body: "a".repeat(MAX_POST_BODY_BYTES + 128) }),
    });
    const deleteMethod = await fetch(endpoint, { method: "DELETE" });

    expect(evilOrigin.status).toBe(403);
    expect(wrongPortOrigin.status).toBe(403);
    expect(nullOrigin.status).toBe(403);
    expect(wrongContentType.status).toBe(415);
    expect(badJson.status).toBe(400);
    expect(badSchema.status).toBe(400);
    expect(tooLarge.status).toBe(413);
    expect(deleteMethod.status).toBe(405);
    expect(deleteMethod.headers.get("allow")).toBe("GET, HEAD, POST");
  });

  it("serves self-hosted /assets/mermaid.min.js with ETag caching, strict CSP without external CDN, and method restrictions", async () => {
    const { url } = await start();

    const pageRes = await fetch(new URL("/projects/default", url));
    const csp = pageRes.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).not.toMatch(/https?:\/\//);
    expect(await pageRes.text()).toContain('src="/assets/mermaid.min.js"');

    const assetRes = await fetch(new URL("/assets/mermaid.min.js", url));
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
    expect(assetRes.headers.get("x-content-type-options")).toBe("nosniff");
    const etag = assetRes.headers.get("etag");
    expect(etag).toBeTruthy();
    const body = await assetRes.text();
    expect(body.length).toBeGreaterThan(100_000);

    const notModified = await fetch(new URL("/assets/mermaid.min.js", url), {
      headers: { "if-none-match": etag ?? "" },
    });
    expect(notModified.status).toBe(304);

    const headRes = await fetch(new URL("/assets/mermaid.min.js", url), { method: "HEAD" });
    expect(headRes.status).toBe(200);

    const postAsset = await fetch(new URL("/assets/mermaid.min.js", url), { method: "POST" });
    expect(postAsset.status).toBe(405);
  });
});
