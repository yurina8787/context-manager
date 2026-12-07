import { type FSWatcher, watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { ContextService } from "../../app/context-service.js";
import { LIMIT_MAX } from "../../contracts/schemas.js";
import { extractToc, renderMarkdownToSafeHtml } from "../../domain/markdown.js";
import { renderT3DocumentsFragment } from "../../domain/t3-html-renderer.js";
import type { DomainError, Result } from "../../domain/types.js";
import { renderViewerPage } from "./viewer-page.js";

export const VIEWER_HOST = "127.0.0.1";
const ALLOWED_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const CHANGE_DEBOUNCE_MS = 100;
const HEARTBEAT_MS = 25_000;

const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const STATUS_BY_KIND: Readonly<Record<DomainError["kind"], number>> = {
  not_found: 404,
  validation_error: 400,
  conflict: 409,
  io_error: 500,
};

export interface ViewerServerOptions {
  readonly service: ContextService;
  /** Directory watched for changes; created if missing. */
  readonly docsDir: string;
  readonly title?: string;
}

export interface ViewerServer {
  /** Binds to 127.0.0.1; pass 0 for an ephemeral port. */
  listen(port?: number): Promise<{ readonly url: string; readonly port: number }>;
  close(): Promise<void>;
}

export function createViewerServer(options: ViewerServerOptions): ViewerServer {
  const { service } = options;
  const docsDir = path.resolve(options.docsDir);
  const title = options.title ?? "Context documents";
  const clients = new Set<ServerResponse>();
  let version = 0;
  let watching = false;
  let watcher: FSWatcher | undefined;
  let debounce: NodeJS.Timeout | undefined;
  let heartbeat: NodeJS.Timeout | undefined;

  const broadcast = (event: string, data: unknown) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) {
      client.write(frame);
    }
  };

  const onFileChange = () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      version += 1;
      broadcast("change", { version });
    }, CHANGE_DEBOUNCE_MS);
  };

  const routes = async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> => {
    if (url.pathname === "/") {
      const view = await service.buildT3View({ limit: LIMIT_MAX, title });
      const fragment = renderT3DocumentsFragment(view.ok ? view.value : { title, documents: [], warnings: [] });
      const page = renderViewerPage({
        title,
        docsDir,
        fragment,
        ...(view.ok ? { warnings: view.value.warnings } : { error: view.error }),
      });
      send(response, view.ok ? 200 : STATUS_BY_KIND[view.error.kind], "text/html; charset=utf-8", page, {
        "content-security-policy": PAGE_CSP,
      });
      return;
    }
    if (url.pathname === "/api/health") {
      sendJson(response, 200, { status: "ok", version });
      return;
    }
    if (url.pathname === "/api/events") {
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
        "x-content-type-options": "nosniff",
      });
      response.write(`retry: 2000\nevent: ready\ndata: ${JSON.stringify({ version, watching })}\n\n`);
      clients.add(response);
      request.on("close", () => clients.delete(response));
      return;
    }
    if (url.pathname === "/api/documents") {
      sendResult(response, await service.listDocuments(queryInput(url.searchParams)));
      return;
    }
    const match = /^\/api\/documents\/([^/]+)$/.exec(url.pathname);
    if (match !== null) {
      let id: string;
      try {
        id = decodeURIComponent(match[1] ?? "");
      } catch {
        sendJson(response, 400, { error: { kind: "validation_error", message: "Malformed document id.", issues: [] } });
        return;
      }
      const document = await service.getDocument(id);
      sendResult(
        response,
        document.ok
          ? {
              ok: true,
              value: {
                document: document.value,
                html: renderMarkdownToSafeHtml(document.value.body),
                toc: extractToc(document.value.body),
              },
            }
          : document,
      );
      return;
    }
    if (url.pathname === "/favicon.ico") {
      response.writeHead(204).end();
      return;
    }
    sendJson(response, 404, { error: { kind: "not_found", message: `No route for ${url.pathname}.` } });
  };

  const server: Server = createServer((request, response) => {
    if (!isAllowedHost(request.headers.host)) {
      sendJson(response, 403, { error: { kind: "forbidden", message: "The viewer only answers to localhost." } });
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendJson(response, 405, { error: { kind: "method_not_allowed", message: "Only GET is supported." } }, { allow: "GET, HEAD" });
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    routes(request, response, url).catch((error: unknown) => {
      if (!response.headersSent) {
        sendJson(response, 500, { error: { kind: "io_error", message: error instanceof Error ? error.message : String(error) } });
      } else {
        response.end();
      }
    });
  });

  return {
    async listen(port = 0) {
      await mkdir(docsDir, { recursive: true });
      watcher = watch(docsDir, { persistent: false }, onFileChange);
      watching = true;
      watcher.on("error", () => {
        watching = false;
        watcher?.close();
        broadcast("watcher_error", { watching: false });
      });
      heartbeat = setInterval(() => {
        for (const client of clients) {
          client.write(": ping\n\n");
        }
      }, HEARTBEAT_MS);
      heartbeat.unref();
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, VIEWER_HOST, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address() as AddressInfo;
      return { url: `http://${VIEWER_HOST}:${address.port}/`, port: address.port };
    },

    async close() {
      clearTimeout(debounce);
      clearInterval(heartbeat);
      watcher?.close();
      for (const client of clients) {
        client.end();
      }
      clients.clear();
      if (!server.listening) {
        return;
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
        server.closeAllConnections();
      });
    },
  };
}

function queryInput(params: URLSearchParams): Record<string, unknown> {
  const tags = params.getAll("tag");
  const limit = params.get("limit");
  const input: Record<string, unknown> = {};
  for (const key of ["category", "status"] as const) {
    const value = params.get(key);
    if (value !== null && value !== "") {
      input[key] = value;
    }
  }
  const query = params.get("q");
  if (query !== null && query !== "") {
    input.query = query;
  }
  if (tags.length > 0) {
    input.tags = tags;
  }
  if (limit !== null) {
    input.limit = Number(limit);
  }
  return input;
}

function isAllowedHost(host: string | undefined): boolean {
  if (host === undefined) {
    return false;
  }
  try {
    return ALLOWED_HOSTNAMES.has(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

function send(
  response: ServerResponse,
  status: number,
  contentType: string,
  body: string,
  headers: Readonly<Record<string, string>> = {},
): void {
  response.writeHead(status, {
    "content-type": contentType,
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...headers,
  });
  response.end(body);
}

function sendJson(response: ServerResponse, status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): void {
  send(response, status, "application/json; charset=utf-8", JSON.stringify(body), headers);
}

function sendResult(response: ServerResponse, result: Result<unknown>): void {
  if (result.ok) {
    sendJson(response, 200, result.value);
  } else {
    sendJson(response, STATUS_BY_KIND[result.error.kind], { error: result.error });
  }
}
