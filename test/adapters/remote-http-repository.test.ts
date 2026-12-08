import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { FileDocumentRepository } from "../../src/adapters/fs/file-document-repository.js";
import { createViewerServer, type ViewerServer } from "../../src/adapters/http/viewer-server.js";
import { createMcpServer } from "../../src/adapters/mcp/server.js";
import { RemoteHttpDocumentRepository } from "../../src/adapters/remote/remote-http-document-repository.js";
import { ContextService } from "../../src/app/context-service.js";
import { WorkspaceRegistry } from "../../src/app/workspace-registry.js";
import { type ProjectId, parseWorkspaceConfig } from "../../src/contracts/workspace-schemas.js";
import type { DocumentId } from "../../src/domain/types.js";
import { FakeClock } from "../support/clock.js";
import { makeTempDir } from "../support/temp-dir.js";

const servers: ViewerServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

describe("Remote shared Web server auth & RemoteHttpDocumentRepository", () => {
  it("validates remote project config URLs and tokenEnv names", () => {
    expect(
      parseWorkspaceConfig({
        projects: [{ id: "bad-proto", name: "Bad", type: "remote", url: "file:///etc/passwd" }],
      }).ok,
    ).toBe(false);
    expect(
      parseWorkspaceConfig({
        projects: [{ id: "bad-env", name: "Bad", type: "remote", url: "https://atlas.example.com", tokenEnv: "lowercase" }],
      }).ok,
    ).toBe(false);
    expect(
      parseWorkspaceConfig({
        projects: [
          {
            id: "shared",
            name: "Shared Atlas",
            type: "remote",
            url: "https://atlas.example.com",
            remoteProject: "billing-api",
            tokenEnv: "CONTEXT_ATLAS_TOKEN",
          },
        ],
      }).ok,
    ).toBe(true);
  });

  it("enforces Bearer & session cookie auth, allowedHosts, full remote CRUD, and MCP remoteWebUrl deep links", async () => {
    const sharedDir = makeTempDir();
    const otherDir = makeTempDir();
    const clock = new FakeClock();
    const token = "s3cr3t-atlas-token-value";

    const sharedService = new ContextService({ repository: new FileDocumentRepository(sharedDir), clock });
    await sharedService.upsertDocument({
      id: "remote-cart" as DocumentId,
      title: "Shared Cart Spec",
      category: "spec",
      body: [
        "```er",
        '{"name":"Cart","kind":"table","logicalName":"カート","fields":[{"name":"id","type":"varchar(64)","key":"pk"}],"relations":[]}',
        "```",
      ].join("\n"),
    });
    const otherService = new ContextService({ repository: new FileDocumentRepository(otherDir), clock });

    const remoteRegistry = new WorkspaceRegistry({
      defaultProjectId: "other-app" as ProjectId,
      projects: [
        {
          id: "other-app" as ProjectId,
          name: "Other App",
          kind: "local",
          location: otherDir,
          syncable: false,
          watchDir: otherDir,
          service: otherService,
        },
        {
          id: "shared-shop" as ProjectId,
          name: "Shared Shop",
          kind: "local",
          location: sharedDir,
          syncable: false,
          watchDir: sharedDir,
          service: sharedService,
        },
      ],
    });

    const server = createViewerServer({
      registry: remoteRegistry,
      title: "Shared Context Atlas",
      allowedHosts: ["atlas.internal"],
      authToken: token,
    });
    servers.push(server);
    const { url } = await server.listen(0);

    // 1. Health check works without auth and indicates authRequired without leaking version/data
    const healthRes = await fetch(new URL("/api/health", url));
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ status: "ok", authRequired: true });

    // 2. Unauthenticated API returns 401 JSON; unauthenticated HTML routes (both / and /projects/:id/docs/:docId) return login page
    const unauthApi = await fetch(new URL("/api/projects/shared-shop/documents", url));
    expect(unauthApi.status).toBe(401);
    expect(unauthApi.headers.get("www-authenticate")).toContain("Bearer");

    const unauthPage = await fetch(url);
    expect(unauthPage.status).toBe(401);
    expect(await unauthPage.text()).toContain("data-auth-form");

    const unauthProjectDoc = await fetch(new URL("/projects/shared-shop/docs/remote-cart", url));
    expect(unauthProjectDoc.status).toBe(401);
    expect(unauthProjectDoc.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await unauthProjectDoc.text()).toContain("data-auth-form");

    // 3. Browser cookie login flow
    const badLogin = await fetch(new URL("/api/auth/login", url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "wrong-token" }),
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await fetch(new URL("/api/auth/login", url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(goodLogin.status).toBe(200);
    const cookieHeader = goodLogin.headers.get("set-cookie");
    expect(cookieHeader).toContain("cm_session=");
    expect(cookieHeader).toContain("HttpOnly");

    const sessionCookie = (cookieHeader ?? "").split(";")[0] ?? "";
    const authedProjectPage = await fetch(new URL("/projects/shared-shop/docs/remote-cart", url), {
      headers: { cookie: sessionCookie },
    });
    expect(authedProjectPage.status).toBe(200);
    expect(await authedProjectPage.text()).toContain("Shared Cart Spec");

    const legacyRedirect = await fetch(new URL("/?project=shared-shop", url), {
      headers: { cookie: sessionCookie },
      redirect: "manual",
    });
    expect(legacyRedirect.status).toBe(302);
    expect(legacyRedirect.headers.get("location")).toBe("/projects/shared-shop");

    // 4. RemoteHttpDocumentRepository with wrong token fails cleanly
    const badRepo = new RemoteHttpDocumentRepository({
      projectId: "shop-remote" as ProjectId,
      baseUrl: url,
      remoteProject: "shared-shop" as ProjectId,
      token: "wrong",
    });
    const badList = await badRepo.list();
    expect(badList.ok).toBe(false);
    if (!badList.ok) {
      expect(badList.error.kind).toBe("io_error");
      expect(badList.error.message).toContain("401");
    }

    // 5. RemoteHttpDocumentRepository full CRUD + optimistic concurrency conflict
    const remoteRepo = new RemoteHttpDocumentRepository({
      projectId: "shop-remote" as ProjectId,
      baseUrl: url,
      remoteProject: "shared-shop" as ProjectId,
      token,
    });
    const clientService = new ContextService({ repository: remoteRepo, clock });

    const listed = await clientService.listDocuments();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.value.total).toBe(1);
    expect(listed.value.items[0]?.id).toBe("remote-cart");

    const created = await clientService.upsertDocument({
      id: "remote-checkout" as DocumentId,
      title: "Checkout Flow",
      category: "spec",
      body: "References [[remote-cart]].",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.change).toBe("created");

    const fetched = await clientService.getDocument("remote-checkout" as DocumentId);
    expect(fetched.ok).toBe(true);
    if (fetched.ok) {
      expect(fetched.value.body).toContain("[[remote-cart]]");
    }

    // Optimistic concurrency conflict propagates cleanly over HTTP 409
    const conflictRes = await clientService.upsertDocument({
      id: "remote-checkout" as DocumentId,
      title: "Stale Edit",
      expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
    });
    expect(conflictRes.ok).toBe(false);
    if (!conflictRes.ok) {
      expect(conflictRes.error.kind).toBe("conflict");
    }

    // Delete propagates over HTTP DELETE
    const deleted = await clientService.deleteDocument("remote-checkout" as DocumentId);
    expect(deleted.ok).toBe(true);
    const afterDelete = await clientService.getDocument("remote-checkout" as DocumentId);
    expect(afterDelete.ok).toBe(false);
    if (!afterDelete.ok) {
      expect(afterDelete.error.kind).toBe("not_found");
    }

    // 6. MCP on a remote project exposes remoteWebUrl pointing directly to the shared Web app
    const localRegistry = new WorkspaceRegistry({
      defaultProjectId: "shop-remote" as ProjectId,
      projects: [
        {
          id: "shop-remote" as ProjectId,
          name: "Remote Shared Shop",
          kind: "remote",
          location: `${url} (project: shared-shop)`,
          syncable: true,
          remoteBaseUrl: url,
          remoteProjectId: "shared-shop" as ProjectId,
          service: clientService,
          sync: () => remoteRepo.sync(),
        },
      ],
    });
    const mcp = createMcpServer(localRegistry);
    const client = new Client({ name: "remote-mcp-test", version: "1.0.0" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcp.connect(st), client.connect(ct)]);
    clients.push(client);

    const atlasJson = JSON.parse(
      (
        (
          await client.callTool({
            name: "context_get_atlas",
            arguments: { selectedEntity: "Cart" },
          })
        ).content as Array<{ text: string }>
      )[0]!.text,
    );
    expect(atlasJson.project.kind).toBe("remote");
    expect(atlasJson.remoteWebUrl).toBe(`${url}projects/shared-shop/docs/remote-cart?entity=Cart`);
  });
});
