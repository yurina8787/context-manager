#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { projectBasePath } from "../../app/atlas-routes.js";
import { ContextService, type UpsertOutcome } from "../../app/context-service.js";
import {
  type ProjectEntry,
  type SyncOutcome,
  WorkspaceRegistry,
  singleProjectRegistry,
} from "../../app/workspace-registry.js";
import {
  parseDocumentId,
  parseDocumentQueryInput,
  parseRenderViewInput,
  parseUpsertDocumentInput,
} from "../../contracts/schemas.js";
import {
  type ProjectConfig,
  type ProjectId,
  type WorkspaceConfig,
  parseProjectConfig,
  parseProjectId,
} from "../../contracts/workspace-schemas.js";
import { serializeDocumentMarkdown } from "../../domain/markdown.js";
import type { Clock } from "../../domain/ports.js";
import type { DocumentWarning, DomainError, Result } from "../../domain/types.js";
import {
  defaultConfigPath,
  detectProjectForCwd,
  loadWorkspaceConfig,
  resolveGitCacheDir,
  saveWorkspaceConfig,
} from "../config/workspace-config.js";
import { FileDocumentRepository } from "../fs/file-document-repository.js";
import { GitDocumentRepository } from "../git/git-document-repository.js";
import { createViewerServer, type ViewerServer } from "../http/viewer-server.js";
import { serveMcpOverStdio, type ViewerEndpoint } from "../mcp/server.js";
import { RemoteHttpDocumentRepository } from "../remote/remote-http-document-repository.js";

const DEFAULT_DIR = "docs/context";
const DEFAULT_PORT = 4173;

const USAGE = `Usage: context-manager <command> [options]

Commands:
  init                Create the documents directory with a getting-started document
  list                List documents   [--query q] [--category c] [--status s] [--tag t]... [--limit n] [--json]
  get <id>            Print a document as Markdown   [--json]
  upsert              Create or update a document
                      --id <id> [--title t] [--summary s] [--category c] [--status s] [--tag t]...
                      [--body text | --body-file path|-] [--input file.json|-] [--expected-updated-at iso] [--json]
  delete <id>         Delete a document
  render-html         Render the T3 html_render page   [--out file] [--selected id] [--title t]
                      [--query q] [--category c] [--status s] [--tag t]... [--limit n] [--json]
  serve               Start the live viewer   [--port n] [--host ip] [--allow-host host]... [--token secret]
                      (default host 127.0.0.1, port ${DEFAULT_PORT}; env: CONTEXT_MANAGER_ALLOWED_HOSTS, CONTEXT_MANAGER_TOKEN)
  mcp                 Run the MCP server over stdio (auto-starts local viewer on context_get_atlas; [--port n], default 0)
  projects [action]   Manage multi-project config (list | add-local | add-git | add-remote | remove <id> | sync [<id>])
                      add-local:  --id <id> --name <name> --dir <path> [--default]
                      add-git:    --id <id> --name <name> --repo <url> [--branch ref] [--subdir path] [--auto-push] [--cache-dir path] [--default]
                      add-remote: --id <id> --name <name> --url <http(s)-url> [--remote-project id] [--token secret | --token-env ENV] [--default]

Options:
  --dir <path>        Single documents directory (bypasses workspace config unless --config is set)
  --config <path>     Workspace config JSON (default: $CONTEXT_MANAGER_CONFIG or ~/.config/context-manager/config.json)
  --project <id>      Target project id from workspace config
  -h, --help          Show this help
`;

const OPTIONS = {
  dir: { type: "string" },
  config: { type: "string" },
  project: { type: "string" },
  json: { type: "boolean" },
  query: { type: "string", short: "q" },
  category: { type: "string" },
  status: { type: "string" },
  tag: { type: "string", multiple: true },
  limit: { type: "string" },
  id: { type: "string" },
  name: { type: "string" },
  repo: { type: "string" },
  branch: { type: "string" },
  subdir: { type: "string" },
  "cache-dir": { type: "string" },
  "auto-push": { type: "boolean" },
  url: { type: "string" },
  "remote-project": { type: "string" },
  token: { type: "string" },
  "token-env": { type: "string" },
  host: { type: "string" },
  "allow-host": { type: "string", multiple: true },
  default: { type: "boolean" },
  title: { type: "string" },
  summary: { type: "string" },
  body: { type: "string" },
  "body-file": { type: "string" },
  input: { type: "string" },
  "expected-updated-at": { type: "string" },
  out: { type: "string", short: "o" },
  selected: { type: "string" },
  port: { type: "string", short: "p" },
  help: { type: "boolean", short: "h" },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>["values"];

class UsageError extends Error {}

const systemClock: Clock = { nowIso: () => new Date().toISOString() };

async function main(argv: readonly string[]): Promise<number> {
  let values: Values;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true }));
  } catch (error) {
    return usageFailure(error instanceof Error ? error.message : String(error));
  }
  const [command, ...rest] = positionals;
  if (values.help === true || command === undefined || command === "help") {
    process.stdout.write(USAGE);
    return command === undefined && values.help !== true ? 2 : 0;
  }

  try {
    if (command === "projects") {
      return await handleProjectsCommand(rest, values);
    }

    const resolved = await buildRuntimeRegistry(values);
    if (!resolved.ok) {
      return failure(resolved.error);
    }
    const { registry, activeEntry } = resolved.value;

    switch (command) {
      case "init":
        return await init(activeEntry.service, activeEntry.watchDir ?? activeEntry.location);
      case "list":
        return await list(activeEntry.service, values);
      case "get":
        return await get(activeEntry.service, requireId(rest, "get"), values);
      case "upsert":
        return await upsert(activeEntry.service, values);
      case "delete":
        return await remove(activeEntry.service, requireId(rest, "delete"));
      case "render-html":
        return await renderHtml(activeEntry.service, values);
      case "serve":
        return await serve(registry, values);
      case "mcp":
        return await runMcp(registry, values);
      default:
        throw new UsageError(`Unknown command "${command}".`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      return usageFailure(error.message);
    }
    throw error;
  }
}

async function buildRuntimeRegistry(
  values: Values,
): Promise<Result<{ readonly registry: WorkspaceRegistry; readonly activeEntry: ProjectEntry }>> {
  const useSingleDir = values.dir !== undefined && values.config === undefined;
  const envDir = process.env.CONTEXT_MANAGER_DIR;

  if (!useSingleDir && (values.config !== undefined || envDir === undefined || envDir.trim() === "")) {
    const loaded = await loadWorkspaceConfig(values.config);
    if (!loaded.ok) {
      return loaded;
    }
    if (loaded.value !== null && loaded.value.config.projects.length > 0) {
      const { config } = loaded.value;
      const registry = await instantiateWorkspaceRegistry(config, values.project);
      if (!registry.ok) {
        return registry;
      }
      const active = registry.value.resolve();
      if (!active.ok) {
        return active;
      }
      return { ok: true, value: { registry: registry.value, activeEntry: active.value } };
    }
  }

  if (values.project !== undefined) {
    return {
      ok: false,
      error: {
        kind: "not_found",
        id: values.project,
        message: `Project "${values.project}" cannot be resolved because no workspace config with projects was loaded.`,
      },
    };
  }

  const docsDir = path.resolve(values.dir ?? envDir ?? DEFAULT_DIR);
  const service = new ContextService({ repository: new FileDocumentRepository(docsDir), clock: systemClock });
  const registry = singleProjectRegistry({
    id: "default" as ProjectId,
    name: path.basename(docsDir) || "default",
    location: docsDir,
    service,
    watchDir: docsDir,
  });
  const active = registry.resolve();
  if (!active.ok) {
    return active;
  }
  return { ok: true, value: { registry, activeEntry: active.value } };
}

async function instantiateWorkspaceRegistry(
  config: WorkspaceConfig,
  explicitProject?: string,
): Promise<Result<WorkspaceRegistry>> {
  let preferredProjectId: ProjectId | undefined;
  if (explicitProject !== undefined) {
    const parsed = parseProjectId(explicitProject);
    if (!parsed.ok) {
      return parsed;
    }
    preferredProjectId = parsed.value;
  } else {
    const detected = await detectProjectForCwd(config, process.cwd());
    preferredProjectId = detected ?? config.defaultProject;
  }

  const entries: ProjectEntry[] = config.projects.map((project) => createProjectEntry(project));
  const registry = new WorkspaceRegistry({
    projects: entries,
    ...(preferredProjectId !== undefined ? { defaultProjectId: preferredProjectId } : {}),
  });

  if (explicitProject !== undefined) {
    const check = registry.resolve(preferredProjectId);
    if (!check.ok) {
      return check;
    }
  }
  return { ok: true, value: registry };
}

function createProjectEntry(project: ProjectConfig): ProjectEntry {
  if (project.type === "local") {
    const dir = path.resolve(project.dir);
    return {
      id: project.id,
      name: project.name,
      kind: "local",
      location: dir,
      syncable: false,
      watchDir: dir,
      service: new ContextService({ repository: new FileDocumentRepository(dir), clock: systemClock }),
    };
  }

  if (project.type === "remote") {
    const resolvedToken =
      project.token ?? (project.tokenEnv !== undefined ? process.env[project.tokenEnv] : undefined);
    const remoteRepo = new RemoteHttpDocumentRepository({
      projectId: project.id,
      baseUrl: project.url,
      ...(project.remoteProject !== undefined ? { remoteProject: project.remoteProject } : {}),
      ...(resolvedToken !== undefined && resolvedToken !== "" ? { token: resolvedToken } : {}),
    });
    const remoteSuffix = project.remoteProject !== undefined ? ` (project: ${project.remoteProject})` : "";
    return {
      id: project.id,
      name: project.name,
      kind: "remote",
      location: `${project.url}${remoteSuffix}`,
      syncable: true,
      remoteBaseUrl: project.url,
      ...(project.remoteProject !== undefined ? { remoteProjectId: project.remoteProject } : {}),
      service: new ContextService({ repository: remoteRepo, clock: systemClock }),
      sync: () => remoteRepo.sync(),
    };
  }

  const cacheDir = resolveGitCacheDir(project);
  const docsDir = path.resolve(cacheDir, project.subdir ?? DEFAULT_DIR);
  const gitRepo = new GitDocumentRepository({
    projectId: project.id,
    repo: project.repo,
    ...(project.branch !== undefined ? { branch: project.branch } : {}),
    ...(project.subdir !== undefined ? { subdir: project.subdir } : {}),
    cacheDir,
    ...(project.autoPush !== undefined ? { autoPush: project.autoPush } : {}),
    innerRepository: new FileDocumentRepository(docsDir),
    clock: systemClock,
  });
  const locationSuffix = project.subdir !== undefined ? ` (${project.subdir})` : "";
  return {
    id: project.id,
    name: project.name,
    kind: "git",
    location: `${project.repo}${locationSuffix}`,
    syncable: true,
    ...(project.autoPush !== undefined ? { autoPush: project.autoPush } : {}),
    ...(project.branch !== undefined ? { branch: project.branch } : {}),
    watchDir: gitRepo.docsDir,
    service: new ContextService({ repository: gitRepo, clock: systemClock }),
    sync: () => gitRepo.sync(),
  };
}

async function handleProjectsCommand(rest: readonly string[], values: Values): Promise<number> {
  const [action = "list", ...actionArgs] = rest;
  const configPath = values.config ?? defaultConfigPath();

  if (action === "list") {
    const loaded = await loadWorkspaceConfig(values.config);
    if (!loaded.ok) {
      return failure(loaded.error);
    }
    const config: WorkspaceConfig = loaded.value?.config ?? { projects: [] };
    if (values.json === true) {
      process.stdout.write(`${JSON.stringify({ configPath: loaded.value?.path ?? configPath, ...config }, null, 2)}\n`);
      return 0;
    }
    if (config.projects.length === 0) {
      process.stdout.write(`No projects configured (${configPath}).\n`);
      return 0;
    }
    const width = Math.max(2, ...config.projects.map((p) => p.id.length));
    const lines = config.projects.map((p) => {
      const mark = config.defaultProject === p.id ? "*" : " ";
      const target =
        p.type === "local"
          ? p.dir
          : p.type === "git"
            ? `${p.repo}${p.subdir ? ` (${p.subdir})` : ""}`
            : `${p.url}${p.remoteProject ? ` (project: ${p.remoteProject})` : ""}`;
      return `${mark} ${p.id.padEnd(width)}  ${p.type.padEnd(6)}  ${p.name}  -> ${target}`;
    });
    process.stdout.write(`${lines.join("\n")}\n`);
    return 0;
  }

  if (action === "add-local" || action === "add-git" || action === "add-remote") {
    const loaded = await loadWorkspaceConfig(values.config);
    const current: WorkspaceConfig = loaded.ok && loaded.value !== null ? loaded.value.config : { projects: [] };
    if (!loaded.ok && loaded.error.kind !== "not_found") {
      return failure(loaded.error);
    }

    const rawProject: Record<string, unknown> =
      action === "add-local"
        ? {
            id: values.id,
            name: values.name ?? values.id,
            type: "local",
            dir: values.dir !== undefined ? path.resolve(values.dir) : undefined,
          }
        : action === "add-git"
          ? {
              id: values.id,
              name: values.name ?? values.id,
              type: "git",
              repo: values.repo,
              ...(values.branch !== undefined ? { branch: values.branch } : {}),
              ...(values.subdir !== undefined ? { subdir: values.subdir } : {}),
              ...(values["auto-push"] === true ? { autoPush: true } : {}),
              ...(values["cache-dir"] !== undefined ? { cacheDir: path.resolve(values["cache-dir"]) } : {}),
            }
          : {
              id: values.id,
              name: values.name ?? values.id,
              type: "remote",
              url: values.url,
              ...(values["remote-project"] !== undefined ? { remoteProject: values["remote-project"] } : {}),
              ...(values.token !== undefined ? { token: values.token } : {}),
              ...(values["token-env"] !== undefined ? { tokenEnv: values["token-env"] } : {}),
            };

    const parsedProject = parseProjectConfig(rawProject);
    if (!parsedProject.ok) {
      return failure(parsedProject.error);
    }
    const nextProjects = [...current.projects.filter((p) => p.id !== parsedProject.value.id), parsedProject.value];
    const nextDefault = values.default === true ? parsedProject.value.id : current.defaultProject ?? parsedProject.value.id;
    const saved = await saveWorkspaceConfig({ defaultProject: nextDefault, projects: nextProjects }, values.config);
    if (!saved.ok) {
      return failure(saved.error);
    }
    if (values.json === true) {
      process.stdout.write(`${JSON.stringify({ configPath: saved.value, project: parsedProject.value, defaultProject: nextDefault }, null, 2)}\n`);
    } else {
      process.stdout.write(`Saved project "${parsedProject.value.id}" (${parsedProject.value.type}) in ${saved.value}\n`);
    }
    return 0;
  }

  if (action === "remove") {
    const idArg = requireId(actionArgs, "projects remove");
    const parsedId = parseProjectId(idArg);
    if (!parsedId.ok) {
      return failure(parsedId.error);
    }
    const loaded = await loadWorkspaceConfig(values.config);
    if (!loaded.ok) {
      return failure(loaded.error);
    }
    if (loaded.value === null) {
      return failure({ kind: "not_found", id: parsedId.value, message: `Project "${parsedId.value}" was not found.` });
    }
    const existing = loaded.value.config.projects;
    const remaining = existing.filter((p) => p.id !== parsedId.value);
    if (remaining.length === existing.length) {
      return failure({ kind: "not_found", id: parsedId.value, message: `Project "${parsedId.value}" was not found.` });
    }
    const nextDefault =
      loaded.value.config.defaultProject === parsedId.value ? remaining[0]?.id : loaded.value.config.defaultProject;
    const nextConfig: WorkspaceConfig = {
      ...(nextDefault !== undefined ? { defaultProject: nextDefault } : {}),
      projects: remaining,
    };
    const saved = await saveWorkspaceConfig(nextConfig, values.config);
    if (!saved.ok) {
      return failure(saved.error);
    }
    process.stdout.write(
      values.json === true
        ? `${JSON.stringify({ configPath: saved.value, removed: parsedId.value }, null, 2)}\n`
        : `Removed project "${parsedId.value}" from ${saved.value}\n`,
    );
    return 0;
  }

  if (action === "sync") {
    const loaded = await loadWorkspaceConfig(values.config);
    if (!loaded.ok) {
      return failure(loaded.error);
    }
    if (loaded.value === null || loaded.value.config.projects.length === 0) {
      return failure({ kind: "not_found", id: "config", message: `No projects configured in ${configPath}.` });
    }
    const registryRes = await instantiateWorkspaceRegistry(loaded.value.config, actionArgs[0] ?? values.project);
    if (!registryRes.ok) {
      return failure(registryRes.error);
    }
    const registry = registryRes.value;
    const targets =
      actionArgs[0] !== undefined || values.project !== undefined
        ? [registry.defaultProjectId]
        : registry
            .listEntries()
            .filter((entry) => entry.syncable)
            .map((entry) => entry.id);

    const outcomes: SyncOutcome[] = [];
    for (const id of targets) {
      const outcome = await registry.syncProject(id);
      if (!outcome.ok) {
        return failure(outcome.error);
      }
      outcomes.push(outcome.value);
    }
    if (values.json === true) {
      process.stdout.write(`${JSON.stringify({ synced: outcomes }, null, 2)}\n`);
    } else if (outcomes.length === 0) {
      process.stdout.write("No syncable (git) projects configured.\n");
    } else {
      for (const o of outcomes) {
        process.stdout.write(
          `Synced ${o.projectId} (${o.branch} @ ${o.commit.slice(0, 7)}) — ${o.updated ? "updated" : "up to date"}\n`,
        );
      }
    }
    return 0;
  }

  throw new UsageError(
    `Unknown projects action "${action}". Expected list, add-local, add-git, add-remote, remove, or sync.`,
  );
}

async function init(service: ContextService, docsDir: string): Promise<number> {
  await mkdir(docsDir, { recursive: true });
  const listing = await service.listDocuments();
  if (!listing.ok) {
    return failure(listing.error);
  }
  writeWarnings(listing.value.warnings);
  if (listing.value.total > 0) {
    process.stdout.write(`${docsDir} already holds ${listing.value.total} document(s).\n`);
    return 0;
  }
  const initial = parseUpsertDocumentInput({
    id: "getting-started",
    title: "Getting started",
    summary: "How to add, find and view context documents.",
    category: "guide",
    tags: ["context-manager"],
    body: [
      "Each document is one Markdown file with frontmatter in this directory.",
      "",
      "## Add a document",
      "",
      "```sh",
      'context-manager upsert --id my-topic --title "My topic" --category note --body-file notes.md',
      "```",
      "",
      "## View documents",
      "",
      "- `context-manager serve` starts a live viewer on 127.0.0.1.",
      "- `context-manager render-html --out view.html` writes a page for T3 Code `html_render`.",
      "- `context-manager mcp` exposes the same operations to agents over MCP.",
    ].join("\n"),
  });
  if (!initial.ok) {
    return failure(initial.error);
  }
  return report(
    await service.upsertDocument(initial.value),
    ({ document }) => `Initialized ${docsDir} with ${document.id}.md\n`,
  );
}

async function list(service: ContextService, values: Values): Promise<number> {
  const query = parseDocumentQueryInput(queryInput(values));
  if (!query.ok) {
    return failure(query.error);
  }
  const result = await service.listDocuments(query.value);
  if (values.json === true || !result.ok) {
    return report(result, (listing) => `${JSON.stringify(listing, null, 2)}\n`);
  }
  const { items, total, warnings } = result.value;
  const width = Math.max(2, ...items.map((item) => item.id.length));
  const lines = items.map((item) => `${item.id.padEnd(width)}  ${`${item.category}/${item.status}`.padEnd(21)}  ${item.title}`);
  const footer = items.length < total ? `${items.length} of ${total} documents\n` : "";
  process.stdout.write(items.length === 0 ? "No documents.\n" : `${lines.join("\n")}\n${footer}`);
  writeWarnings(warnings);
  return 0;
}

async function get(service: ContextService, id: string, values: Values): Promise<number> {
  const parsedId = parseDocumentId(id);
  if (!parsedId.ok) {
    return failure(parsedId.error);
  }
  return report(await service.getDocument(parsedId.value), (document) =>
    values.json === true ? `${JSON.stringify(document, null, 2)}\n` : serializeDocumentMarkdown(document),
  );
}

async function remove(service: ContextService, id: string): Promise<number> {
  const parsedId = parseDocumentId(id);
  if (!parsedId.ok) {
    return failure(parsedId.error);
  }
  return report(await service.deleteDocument(parsedId.value), ({ id: deletedId }) => `Deleted ${deletedId}\n`);
}

async function upsert(service: ContextService, values: Values): Promise<number> {
  const input: Record<string, unknown> = values.input === undefined ? {} : await readJsonInput(values.input);
  const flags: Record<string, unknown> = {
    id: values.id,
    title: values.title,
    summary: values.summary,
    category: values.category,
    status: values.status,
    tags: values.tag,
    expectedUpdatedAt: values["expected-updated-at"],
    body: values["body-file"] === undefined ? values.body : await readText(values["body-file"]),
  };
  for (const [key, value] of Object.entries(flags)) {
    if (value !== undefined) {
      input[key] = value;
    }
  }
  const command = parseUpsertDocumentInput(input);
  if (!command.ok) {
    return failure(command.error);
  }
  return report(await service.upsertDocument(command.value), (outcome: UpsertOutcome) =>
    values.json === true
      ? `${JSON.stringify(outcome, null, 2)}\n`
      : `${outcome.change} ${outcome.document.id} (updatedAt ${outcome.document.updatedAt})\n`,
  );
}

async function renderHtml(service: ContextService, values: Values): Promise<number> {
  const input: Record<string, unknown> = { ...queryInput(values) };
  if (values.selected !== undefined) input.selectedId = values.selected;
  if (values.title !== undefined) input.title = values.title;
  const request = parseRenderViewInput(input);
  if (!request.ok) {
    return failure(request.error);
  }
  const result = await service.renderT3View(request.value);
  if (!result.ok) {
    return failure(result.error);
  }
  if (values.out === undefined) {
    process.stdout.write(values.json === true ? `${JSON.stringify(result.value, null, 2)}\n` : result.value.html);
    if (values.json !== true) {
      writeWarnings(result.value.warnings);
    }
    return 0;
  }
  const out = path.resolve(values.out);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, result.value.html, "utf8");
  const { html: _html, ...summary } = result.value;
  process.stdout.write(
    values.json === true
      ? `${JSON.stringify({ ...summary, path: out }, null, 2)}\n`
      : `Wrote ${out} (${result.value.documentCount} documents)\n`,
  );
  if (values.json !== true) {
    writeWarnings(result.value.warnings);
  }
  return 0;
}

async function serve(registry: WorkspaceRegistry, values: Values): Promise<number> {
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new UsageError(`Invalid port "${values.port}".`);
  }
  const envAllowedHosts = (process.env.CONTEXT_MANAGER_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  const allowedHosts = [...envAllowedHosts, ...(values["allow-host"] ?? [])];
  const authToken = values.token ?? (process.env.CONTEXT_MANAGER_TOKEN || undefined);
  const host = values.host;

  const viewer = createViewerServer({
    registry,
    ...(host !== undefined ? { host } : {}),
    ...(allowedHosts.length > 0 ? { allowedHosts } : {}),
    ...(authToken !== undefined ? { authToken } : {}),
  });
  const { url } = await viewer.listen(port);
  const projects = registry.listProjects();
  const label =
    projects.length === 1
      ? `watching ${projects[0]!.location}`
      : `${projects.length} projects (default: ${registry.defaultProjectId})`;
  const authLabel = authToken !== undefined ? ", auth: token" : "";
  process.stdout.write(`Viewer running at ${url} (${label}${authLabel})\n`);
  for (const proj of projects) {
    process.stdout.write(`  - ${proj.id}: ${new URL(projectBasePath(proj.id), url).href}\n`);
  }
  await new Promise<void>((resolve) => {
    const stop = () => {
      void viewer.close().finally(resolve);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function runMcp(registry: WorkspaceRegistry, values: Values): Promise<number> {
  const requestedPort = values.port === undefined ? 0 : Number(values.port);
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65_535) {
    throw new UsageError(`Invalid port "${values.port}".`);
  }
  let viewer: ViewerServer | undefined;
  let starting: Promise<ViewerEndpoint> | undefined;

  const ensureViewer = (): Promise<ViewerEndpoint> => {
    if (starting !== undefined) {
      return starting;
    }
    const candidate = createViewerServer({ registry, title: "Context Atlas" });
    starting = (async () => {
      try {
        const endpoint = await candidate.listen(requestedPort);
        viewer = candidate;
        return endpoint;
      } catch (error) {
        if (requestedPort !== 0) {
          const fallback = await candidate.listen(0);
          viewer = candidate;
          return fallback;
        }
        throw error;
      }
    })().catch(async (error: unknown) => {
      await candidate.close().catch(() => undefined);
      starting = undefined;
      throw error;
    });
    return starting;
  };

  let closing = false;
  const closeViewer = () => {
    if (closing) {
      return;
    }
    closing = true;
    const active = viewer;
    viewer = undefined;
    starting = undefined;
    if (active !== undefined) {
      void active.close();
    }
  };
  process.stdin.once("end", closeViewer);
  process.stdin.once("close", closeViewer);
  process.once("SIGINT", closeViewer);
  process.once("SIGTERM", closeViewer);

  await serveMcpOverStdio(registry, { ensureViewer });
  return 0;
}

function queryInput(values: Values): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (values.query !== undefined) input.query = values.query;
  if (values.category !== undefined) input.category = values.category;
  if (values.status !== undefined) input.status = values.status;
  if (values.tag !== undefined) input.tags = values.tag;
  if (values.limit !== undefined) input.limit = Number(values.limit);
  return input;
}

function requireId(rest: readonly string[], command: string): string {
  const [id, ...extra] = rest;
  if (id === undefined || extra.length > 0) {
    throw new UsageError(`"${command}" takes exactly one id.`);
  }
  return id;
}

async function readText(source: string): Promise<string> {
  if (source === "-") {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  try {
    return await readFile(path.resolve(source), "utf8");
  } catch (error) {
    throw new UsageError(`Cannot read ${source}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function readJsonInput(source: string): Promise<Record<string, unknown>> {
  const text = await readText(source);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`--input is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new UsageError("--input must contain a JSON object.");
  }
  return { ...parsed };
}

function report<T>(result: Result<T>, format: (value: T) => string): number {
  if (!result.ok) {
    return failure(result.error);
  }
  process.stdout.write(format(result.value));
  return 0;
}

function writeWarnings(warnings: readonly DocumentWarning[]): void {
  for (const warning of warnings) {
    const issues =
      warning.issues !== undefined && warning.issues.length > 0
        ? warning.issues.map((issue) => `  - ${issue.path}: ${issue.message}\n`).join("")
        : "";
    process.stderr.write(`warning[${warning.kind}] ${warning.file}: ${warning.message}\n${issues}`);
  }
}

function failure(error: DomainError): number {
  const issues =
    error.kind === "validation_error" ? error.issues.map((issue) => `  - ${issue.path}: ${issue.message}\n`).join("") : "";
  process.stderr.write(`error[${error.kind}]: ${error.message}\n${issues}`);
  return 1;
}

function usageFailure(message: string): number {
  process.stderr.write(`${message}\n\n${USAGE}`);
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  },
);
