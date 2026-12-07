#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { ContextService, type UpsertOutcome } from "../../app/context-service.js";
import {
  parseDocumentId,
  parseDocumentQueryInput,
  parseRenderViewInput,
  parseUpsertDocumentInput,
} from "../../contracts/schemas.js";
import { serializeDocumentMarkdown } from "../../domain/markdown.js";
import type { Clock } from "../../domain/ports.js";
import type { DocumentWarning, DomainError, Result } from "../../domain/types.js";
import { FileDocumentRepository } from "../fs/file-document-repository.js";
import { createViewerServer, type ViewerServer } from "../http/viewer-server.js";
import { serveMcpOverStdio, type ViewerEndpoint } from "../mcp/server.js";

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
  serve               Start the live local viewer on 127.0.0.1   [--port n] (default ${DEFAULT_PORT}, 0 = random)
  mcp                 Run the MCP server over stdio (auto-starts local viewer on context_get_atlas; [--port n], default 0)

Options:
  --dir <path>        Documents directory (default: $CONTEXT_MANAGER_DIR or ./${DEFAULT_DIR})
  -h, --help          Show this help
`;

const OPTIONS = {
  dir: { type: "string" },
  json: { type: "boolean" },
  query: { type: "string", short: "q" },
  category: { type: "string" },
  status: { type: "string" },
  tag: { type: "string", multiple: true },
  limit: { type: "string" },
  id: { type: "string" },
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

  const docsDir = path.resolve(values.dir ?? process.env.CONTEXT_MANAGER_DIR ?? DEFAULT_DIR);
  const service = new ContextService({ repository: new FileDocumentRepository(docsDir), clock: systemClock });

  try {
    switch (command) {
      case "init":
        return await init(service, docsDir);
      case "list":
        return await list(service, values);
      case "get":
        return await get(service, requireId(rest, "get"), values);
      case "upsert":
        return await upsert(service, values);
      case "delete":
        return await remove(service, requireId(rest, "delete"));
      case "render-html":
        return await renderHtml(service, values);
      case "serve":
        return await serve(service, docsDir, values);
      case "mcp":
        return await runMcp(service, docsDir, values);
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

async function serve(service: ContextService, docsDir: string, values: Values): Promise<number> {
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new UsageError(`Invalid port "${values.port}".`);
  }
  const viewer = createViewerServer({ service, docsDir });
  const { url } = await viewer.listen(port);
  process.stdout.write(`Viewer running at ${url} (watching ${docsDir})\n`);
  await new Promise<void>((resolve) => {
    const stop = () => {
      void viewer.close().finally(resolve);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function runMcp(service: ContextService, docsDir: string, values: Values): Promise<number> {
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
    const candidate = createViewerServer({ service, docsDir, title: "Context Atlas" });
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

  await serveMcpOverStdio(service, { ensureViewer });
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
    throw new UsageError(`"${command}" takes exactly one document id.`);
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
