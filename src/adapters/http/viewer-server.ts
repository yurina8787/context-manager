import { type FSWatcher, watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { ContextService } from "../../app/context-service.js";
import {
  LIMIT_MAX,
  parseDocumentId,
  parseDocumentQueryInput,
  parseGetAtlasInput,
  parseUpsertDocumentInput,
} from "../../contracts/schemas.js";
import { BODY_MAX_LENGTH, type DomainError, type Result } from "../../domain/types.js";
import { type AtlasDetailTab, type AtlasViewMode, renderViewerPage } from "./viewer-page.js";

export const VIEWER_HOST = "127.0.0.1";
const ALLOWED_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const CHANGE_DEBOUNCE_MS = 100;
const HEARTBEAT_MS = 25_000;
export const MAX_POST_BODY_BYTES = BODY_MAX_LENGTH + 32_768;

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
  const title = options.title ?? "Context Atlas";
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
      const rawDoc = url.searchParams.get("doc");
      const parsedDoc = rawDoc !== null && rawDoc !== "" ? parseDocumentId(rawDoc) : undefined;
      const selectedId = parsedDoc !== undefined && parsedDoc.ok ? parsedDoc.value : undefined;
      const rawEntity = url.searchParams.get("entity")?.trim();
      const selectedEntity = rawEntity !== undefined && rawEntity !== "" && rawEntity.length <= 120 ? rawEntity : undefined;
      const initialMode = parseViewMode(url.searchParams.get("mode"));
      const initialTab = parseDetailTab(url.searchParams.get("tab"));

      let atlas = await service.getAtlas({
        limit: LIMIT_MAX,
        title,
        ...(selectedId !== undefined ? { selectedId } : {}),
        ...(selectedEntity !== undefined ? { selectedEntity } : {}),
      });
      if (!atlas.ok && atlas.error.kind === "not_found" && selectedId !== undefined) {
        atlas = await service.getAtlas({
          limit: LIMIT_MAX,
          title,
          ...(selectedEntity !== undefined ? { selectedEntity } : {}),
        });
      }

      const page = renderViewerPage({
        title,
        docsDir,
        initialMode,
        initialTab,
        ...(atlas.ok ? { snapshot: atlas.value, warnings: atlas.value.warnings } : { error: atlas.error }),
      });
      send(response, atlas.ok ? 200 : STATUS_BY_KIND[atlas.error.kind], "text/html; charset=utf-8", page, {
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
    if (url.pathname === "/api/atlas") {
      const parsed = parseGetAtlasInput(atlasQueryInput(url.searchParams));
      sendResult(response, parsed.ok ? await service.getAtlas(parsed.value) : parsed);
      return;
    }
    if (url.pathname === "/api/documents") {
      if (request.method === "POST") {
        await handlePostDocument(request, response, service, onFileChange);
        return;
      }
      const query = parseDocumentQueryInput(queryInput(url.searchParams));
      sendResult(response, query.ok ? await service.listDocuments(query.value) : query);
      return;
    }
    const match = /^\/api\/documents\/([^/]+)$/.exec(url.pathname);
    if (match !== null) {
      let rawId: string;
      try {
        rawId = decodeURIComponent(match[1] ?? "");
      } catch {
        sendJson(response, 400, { error: { kind: "validation_error", message: "Malformed document id.", issues: [] } });
        return;
      }
      const parsedId = parseDocumentId(rawId);
      sendResult(response, parsedId.ok ? await service.getDocumentView(parsedId.value) : parsedId);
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
    const url = new URL(request.url ?? "/", "http://localhost");
    const allowsPost = url.pathname === "/api/documents";
    const allowedMethod =
      request.method === "GET" || request.method === "HEAD" || (allowsPost && request.method === "POST");
    if (!allowedMethod) {
      sendJson(
        response,
        405,
        { error: { kind: "method_not_allowed", message: allowsPost ? "Only GET and POST are supported." : "Only GET is supported." } },
        { allow: allowsPost ? "GET, HEAD, POST" : "GET, HEAD" },
      );
      return;
    }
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

async function handlePostDocument(
  request: IncomingMessage,
  response: ServerResponse,
  service: ContextService,
  onMutation: () => void,
): Promise<void> {
  if (!isAllowedOrigin(request.headers.origin, request.headers.host)) {
    sendJson(response, 403, { error: { kind: "forbidden", message: "Cross-origin requests are not allowed." } });
    return;
  }
  if (!isJsonContentType(request.headers["content-type"])) {
    sendJson(response, 415, { error: { kind: "unsupported_media_type", message: "Content-Type must be application/json." } });
    return;
  }
  const rawBody = await readBodyLimited(request, MAX_POST_BODY_BYTES);
  if (!rawBody.ok) {
    sendJson(response, 413, {
      error: { kind: "payload_too_large", message: `Request body exceeds the ${MAX_POST_BODY_BYTES}-byte limit.` },
    });
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.body);
  } catch {
    sendJson(response, 400, {
      error: { kind: "validation_error", message: "Request body must be valid JSON.", issues: [] },
    });
    return;
  }
  const command = parseUpsertDocumentInput(parsed);
  if (!command.ok) {
    sendResult(response, command);
    return;
  }
  const result = await service.upsertDocument(command.value);
  if (!result.ok) {
    sendResult(response, result);
    return;
  }
  if (result.value.change !== "unchanged") {
    onMutation();
  }
  sendJson(response, result.value.change === "created" ? 201 : 200, result.value);
}

function readBodyLimited(
  request: IncomingMessage,
  maxBytes: number,
): Promise<{ readonly ok: true; readonly body: string } | { readonly ok: false }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    const hardStop = maxBytes * 4;

    request.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        if (total > hardStop) {
          request.destroy();
          resolve({ ok: false });
        }
        return;
      }
      chunks.push(buf);
    });
    request.on("end", () => {
      if (tooLarge) {
        resolve({ ok: false });
      } else {
        resolve({ ok: true, body: Buffer.concat(chunks).toString("utf8") });
      }
    });
    request.on("error", reject);
  });
}

function parseViewMode(raw: string | null): AtlasViewMode {
  return raw === "logical" || raw === "physical" ? raw : "context";
}

function parseDetailTab(raw: string | null): AtlasDetailTab {
  return raw === "er" || raw === "backlinks" || raw === "diagnostics" ? raw : "spec";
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

function atlasQueryInput(params: URLSearchParams): Record<string, unknown> {
  const input = queryInput(params);
  const doc = params.get("doc");
  if (doc !== null && doc !== "") {
    input.selectedId = doc;
  }
  const entity = params.get("entity");
  if (entity !== null && entity !== "") {
    input.selectedEntity = entity;
  }
  const title = params.get("title");
  if (title !== null && title !== "") {
    input.title = title;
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

function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (origin === undefined) {
    return true;
  }
  if (host === undefined) {
    return false;
  }
  try {
    const parsedOrigin = new URL(origin);
    const parsedHost = new URL(`http://${host}`);
    return (
      parsedOrigin.protocol === "http:" &&
      ALLOWED_HOSTNAMES.has(parsedOrigin.hostname) &&
      parsedOrigin.host === parsedHost.host
    );
  } catch {
    return false;
  }
}

function isJsonContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) {
    return false;
  }
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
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
