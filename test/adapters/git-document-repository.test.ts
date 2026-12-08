import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { FileDocumentRepository } from "../../src/adapters/fs/file-document-repository.js";
import { GitDocumentRepository } from "../../src/adapters/git/git-document-repository.js";
import { createViewerServer, type ViewerServer } from "../../src/adapters/http/viewer-server.js";
import { createMcpServer } from "../../src/adapters/mcp/server.js";
import { ContextService } from "../../src/app/context-service.js";
import { WorkspaceRegistry } from "../../src/app/workspace-registry.js";
import type { ProjectId } from "../../src/contracts/workspace-schemas.js";
import type { DocumentId } from "../../src/domain/types.js";
import { FakeClock } from "../support/clock.js";
import { makeTempDir } from "../support/temp-dir.js";

const servers: ViewerServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

function git(args: readonly string[], cwd: string): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Bot",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test Bot",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_TERMINAL_PROMPT: "0",
    },
  }).trim();
}

function makeSeededBareRepo() {
  const bareDir = makeTempDir();
  const authorDir = makeTempDir();
  git(["init", "--bare", "--initial-branch=main"], bareDir);
  git(["clone", bareDir, authorDir], path.dirname(authorDir));
  git(["config", "user.name", "Test Bot"], authorDir);
  git(["config", "user.email", "test@example.com"], authorDir);

  const commitDoc = (filename: string, content: string, message: string) => {
    const docsDir = path.join(authorDir, "docs", "context");
    mkdirSync(docsDir, { recursive: true });
    writeFileSync(path.join(docsDir, filename), content, "utf8");
    git(["add", "-A"], authorDir);
    git(["commit", "-m", message], authorDir);
    git(["push", "origin", "main"], authorDir);
  };

  commitDoc(
    "remote-order.md",
    [
      "---",
      "id: remote-order",
      'title: "Remote Order Spec"',
      'summary: "Order entity stored in remote git"',
      "category: spec",
      "status: active",
      'tags: ["remote", "order"]',
      "createdAt: 2026-01-01T00:00:00.000Z",
      "updatedAt: 2026-01-01T00:00:00.000Z",
      "---",
      "",
      "```er",
      '{"name":"RemoteOrder","kind":"table","logicalName":"リモート注文","fields":[{"name":"id","type":"varchar(64)","key":"pk"}],"relations":[]}',
      "```",
      "",
    ].join("\n"),
    "Initial remote spec",
  );

  return { bareDir, authorDir, commitDoc };
}

describe("GitDocumentRepository & multi-project WorkspaceRegistry", () => {
  it("clones on first access, pulls remote updates on sync(), and pushes when autoPush is enabled", async () => {
    const { bareDir, authorDir, commitDoc } = makeSeededBareRepo();
    const cacheDir = path.join(makeTempDir(), "git-cache");
    const docsDir = path.join(cacheDir, "docs", "context");
    const clock = new FakeClock();
    const gitRepo = new GitDocumentRepository({
      projectId: "remote-specs" as ProjectId,
      repo: bareDir,
      branch: "main",
      subdir: "docs/context",
      cacheDir,
      autoPush: true,
      innerRepository: new FileDocumentRepository(docsDir),
      clock,
    });
    const service = new ContextService({ repository: gitRepo, clock });

    // First read clones automatically
    const initial = await service.listDocuments();
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;
    expect(initial.value.total).toBe(1);
    expect(initial.value.items[0]?.id).toBe("remote-order");

    // Push a second document from another clone and pull via sync()
    commitDoc(
      "remote-billing.md",
      [
        "---",
        "id: remote-billing",
        'title: "Remote Billing Spec"',
        "category: spec",
        "status: active",
        "tags: []",
        "createdAt: 2026-01-02T00:00:00.000Z",
        "updatedAt: 2026-01-02T00:00:00.000Z",
        "---",
        "",
        "Links to [[remote-order]].",
        "",
      ].join("\n"),
      "Add billing spec",
    );

    const synced = await gitRepo.sync();
    expect(synced.ok).toBe(true);
    if (!synced.ok) return;
    expect(synced.value.updated).toBe(true);
    expect(synced.value.branch).toBe("main");

    const syncedAgain = await gitRepo.sync();
    expect(syncedAgain.ok).toBe(true);
    if (!syncedAgain.ok) return;
    expect(syncedAgain.value.updated).toBe(false);

    const afterSync = await service.listDocuments();
    expect(afterSync.ok).toBe(true);
    if (!afterSync.ok) return;
    expect(afterSync.value.total).toBe(2);

    // Configure git identity in cache repo so autoPush commit succeeds in isolated CI environments
    git(["config", "user.name", "Cache Bot"], cacheDir);
    git(["config", "user.email", "cache@example.com"], cacheDir);

    const upserted = await service.upsertDocument({
      id: "pushed-from-atlas" as DocumentId,
      title: "Pushed From Atlas",
      category: "decision",
      body: "Saved and pushed via autoPush.",
    });
    expect(upserted.ok).toBe(true);

    // Pull in the independent author clone to prove it reached the bare remote
    git(["pull", "--ff-only", "origin", "main"], authorDir);
    const authorRepo = new FileDocumentRepository(path.join(authorDir, "docs", "context"));
    const remoteDoc = await authorRepo.getById("pushed-from-atlas" as DocumentId);
    expect(remoteDoc.ok).toBe(true);
    if (remoteDoc.ok) {
      expect(remoteDoc.value.title).toBe("Pushed From Atlas");
    }
  });

  it("serves multi-project switcher, project-scoped APIs, sync route, and MCP project deep links", async () => {
    const { bareDir, commitDoc } = makeSeededBareRepo();
    const localDir = makeTempDir();
    const cacheDir = path.join(makeTempDir(), "git-cache");
    const clock = new FakeClock();

    const localService = new ContextService({ repository: new FileDocumentRepository(localDir), clock });
    await localService.upsertDocument({
      id: "local-guide" as DocumentId,
      title: "Local App Guide",
      category: "guide",
      body: "Local project guide.",
    });

    const gitRepo = new GitDocumentRepository({
      projectId: "git-specs" as ProjectId,
      repo: bareDir,
      branch: "main",
      subdir: "docs/context",
      cacheDir,
      innerRepository: new FileDocumentRepository(path.join(cacheDir, "docs", "context")),
      clock,
    });
    const gitService = new ContextService({ repository: gitRepo, clock });

    const registry = new WorkspaceRegistry({
      defaultProjectId: "local-app" as ProjectId,
      projects: [
        {
          id: "local-app" as ProjectId,
          name: "Local App",
          kind: "local",
          location: localDir,
          syncable: false,
          watchDir: localDir,
          service: localService,
        },
        {
          id: "git-specs" as ProjectId,
          name: "Git Specs",
          kind: "git",
          location: bareDir,
          syncable: true,
          branch: "main",
          watchDir: gitRepo.docsDir,
          service: gitService,
          sync: () => gitRepo.sync(),
        },
      ],
    });

    const viewer = createViewerServer({ registry, title: "Context Atlas" });
    servers.push(viewer);
    const { url, port } = await viewer.listen(0);

    // 1. /api/projects exposes both projects with canonical paths
    const projRes = await fetch(new URL("/api/projects", url));
    expect(projRes.status).toBe(200);
    const projJson = (await projRes.json()) as {
      defaultProjectId: string;
      projects: Array<{ id: string; syncable: boolean; path: string }>;
    };
    expect(projJson.defaultProjectId).toBe("local-app");
    expect(projJson.projects.map((p) => p.id)).toEqual(["local-app", "git-specs"]);
    expect(projJson.projects.map((p) => p.path)).toEqual(["/projects/local-app", "/projects/git-specs"]);
    expect(projJson.projects[1]?.syncable).toBe(true);

    // 2. Multi-project root `/` renders Project Hub with real <a href="/projects/..."> links
    const hubRes = await fetch(url);
    expect(hubRes.status).toBe(200);
    const hubHtml = await hubRes.text();
    expect(hubHtml).toContain("data-atlas-hub");
    expect(hubHtml).toContain('href="/projects/local-app"');
    expect(hubHtml).toContain('href="/projects/git-specs"');

    // Legacy /?project=git-specs redirects cleanly to /projects/git-specs
    const legacyRedirect = await fetch(new URL("/?project=git-specs", url), { redirect: "manual" });
    expect(legacyRedirect.status).toBe(302);
    expect(legacyRedirect.headers.get("location")).toBe("/projects/git-specs");

    // 3. Project page /projects/git-specs renders link-based project switcher, sync button, and zero cross-project leakage
    const gitPageRes = await fetch(new URL("/projects/git-specs", url));
    expect(gitPageRes.status).toBe(200);
    const gitPageHtml = await gitPageRes.text();
    expect(gitPageHtml).toContain("data-atlas-project-menu");
    expect(gitPageHtml).toContain('href="/projects/local-app"');
    expect(gitPageHtml).toContain('href="/projects/git-specs/docs/remote-order"');
    expect(gitPageHtml).toContain("data-atlas-sync-project");
    expect(gitPageHtml).toContain("Remote Order Spec");
    expect(gitPageHtml).not.toContain("Local App Guide");

    // 4. Remote commit + POST /api/projects/git-specs/sync pulls the new doc
    commitDoc(
      "remote-payment.md",
      [
        "---",
        "id: remote-payment",
        'title: "Remote Payment Spec"',
        "category: spec",
        "status: active",
        "tags: []",
        "createdAt: 2026-01-03T00:00:00.000Z",
        "updatedAt: 2026-01-03T00:00:00.000Z",
        "---",
        "",
        "Payment flow.",
        "",
      ].join("\n"),
      "Add payment spec",
    );

    const syncRes = await fetch(new URL("/api/projects/git-specs/sync", url), { method: "POST" });
    expect(syncRes.status).toBe(200);
    const syncData = (await syncRes.json()) as { updated: boolean; projectId: string };
    expect(syncData.updated).toBe(true);
    expect(syncData.projectId).toBe("git-specs");

    const gitDocs = (await (await fetch(new URL("/api/projects/git-specs/documents", url))).json()) as { total: number };
    expect(gitDocs.total).toBe(2);

    // 5. POST /api/projects/local-app/documents stays isolated to local-app (and legacy ?project= also works)
    const postRes = await fetch(new URL("/api/projects/local-app/documents", url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "local-only", title: "Local Only", category: "note", body: "Only local" }),
    });
    expect(postRes.status).toBe(201);
    const gitDocsAfter = (await (await fetch(new URL("/api/documents?project=git-specs", url))).json()) as { total: number };
    expect(gitDocsAfter.total).toBe(2);

    // 6. MCP multi-project tools + canonical path-scoped deep link
    const mcpServer = createMcpServer(registry, { ensureViewer: async () => ({ url, port }) });
    const client = new Client({ name: "multi-project-test", version: "1.0.0" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServer.connect(st), client.connect(ct)]);
    clients.push(client);

    const listProj = JSON.parse(
      ((await client.callTool({ name: "context_list_projects", arguments: {} })).content as Array<{ text: string }>)[0]!.text,
    );
    expect(listProj.defaultProjectId).toBe("local-app");
    expect(listProj.projects).toHaveLength(2);

    const atlasRes = JSON.parse(
      (
        (
          await client.callTool({
            name: "context_get_atlas",
            arguments: { project: "git-specs", selectedEntity: "RemoteOrder" },
          })
        ).content as Array<{ text: string }>
      )[0]!.text,
    );
    expect(atlasRes.project.id).toBe("git-specs");
    expect(atlasRes.viewer.path).toBe("/projects/git-specs/docs/remote-order?entity=RemoteOrder");
    expect(atlasRes.viewer.fullUrl).toBe(`${url}projects/git-specs/docs/remote-order?entity=RemoteOrder`);
  });
});
