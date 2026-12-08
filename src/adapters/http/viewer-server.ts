import { createHash, timingSafeEqual } from "node:crypto";
import { type FSWatcher, existsSync, watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { ContextService } from "../../app/context-service.js";
import { type ProjectEntry, type WorkspaceRegistry, singleProjectRegistry } from "../../app/workspace-registry.js";
import {
  LIMIT_MAX,
  parseDocumentId,
  parseDocumentQueryInput,
  parseGetAtlasInput,
  parseUpsertDocumentInput,
} from "../../contracts/schemas.js";
import { type ProjectId, parseProjectId } from "../../contracts/workspace-schemas.js";
import { escapeHtml } from "../../domain/html.js";
import { BODY_MAX_LENGTH, type DomainError, type Result } from "../../domain/types.js";
import { type AtlasDetailTab, type AtlasViewMode, renderViewerPage } from "./viewer-page.js";

export const VIEWER_HOST = "127.0.0.1";
const BASE_ALLOWED_HOSTNAMES = ["127.0.0.1", "localhost", "[::1]"] as const;
const CHANGE_DEBOUNCE_MS = 100;
const HEARTBEAT_MS = 25_000;
export const MAX_POST_BODY_BYTES = BODY_MAX_LENGTH + 32_768;
const MAX_AUTH_BODY_BYTES = 4_096;
const SYNC_ROUTE = /^\/api\/projects\/([^/]+)\/sync$/;
const DOC_ROUTE = /^\/api\/documents\/([^/]+)$/;
const SESSION_COOKIE_NAME = "cm_session";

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

export interface ViewerHostingOptions {
  /** Bind address (defaults to 127.0.0.1). */
  readonly host?: string;
  /** Additional Host header hostnames allowed (or "*" behind a trusted reverse proxy). */
  readonly allowedHosts?: readonly string[];
  /** Optional Bearer / browser-session token required for all endpoints except /api/health and /api/auth/login. */
  readonly authToken?: string;
}

export type ViewerServerOptions =
  | (ViewerHostingOptions & {
      readonly service: ContextService;
      /** Directory watched for changes; created if missing. */
      readonly docsDir: string;
      readonly title?: string;
    })
  | (ViewerHostingOptions & {
      readonly registry: WorkspaceRegistry;
      readonly title?: string;
    });

export interface ViewerServer {
  /** Binds to configured host (default 127.0.0.1); pass 0 for an ephemeral port. */
  listen(port?: number): Promise<{ readonly url: string; readonly port: number }>;
  close(): Promise<void>;
}

export function createViewerServer(options: ViewerServerOptions): ViewerServer {
  const registry: WorkspaceRegistry =
    "registry" in options
      ? options.registry
      : singleProjectRegistry({
          id: "default" as ProjectId,
          name: path.basename(path.resolve(options.docsDir)) || "default",
          location: path.resolve(options.docsDir),
          service: options.service,
          watchDir: path.resolve(options.docsDir),
        });
  const title = options.title ?? "Context Atlas";
  const bindHost = options.host !== undefined && options.host.trim() !== "" ? options.host.trim() : VIEWER_HOST;
  const allowAnyHost = (options.allowedHosts ?? []).some((h) => h.trim() === "*");
  const allowedHostnames = new Set<string>(BASE_ALLOWED_HOSTNAMES);
  if (bindHost !== "0.0.0.0" && bindHost !== "::") {
    allowedHostnames.add(normalizeHostname(bindHost));
  }
  for (const extra of options.allowedHosts ?? []) {
    const trimmed = extra.trim();
    if (trimmed !== "" && trimmed !== "*") {
      allowedHostnames.add(normalizeHostname(trimmed));
    }
  }

  const rawAuthToken = options.authToken !== undefined && options.authToken.length > 0 ? options.authToken : undefined;
  const authVerifier = rawAuthToken !== undefined ? createTokenVerifier(rawAuthToken) : undefined;

  const clients = new Set<ServerResponse>();
  const watchers = new Map<string, FSWatcher>();
  let version = 0;
  let watching = false;
  let debounce: NodeJS.Timeout | undefined;
  let heartbeat: NodeJS.Timeout | undefined;

  const broadcast = (event: string, data: unknown) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) {
      client.write(frame);
    }
  };

  const onFileChange = (projectId?: ProjectId) => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      version += 1;
      const includeProject = projectId !== undefined && (registry.isMultiProject || projectId !== "default");
      broadcast("change", includeProject ? { version, projectId } : { version });
    }, CHANGE_DEBOUNCE_MS);
  };

  const attachWatcher = (entry: ProjectEntry) => {
    if (entry.watchDir === undefined || watchers.has(entry.id) || !existsSync(entry.watchDir)) {
      return;
    }
    try {
      const watcher = watch(entry.watchDir, { persistent: false }, () => onFileChange(entry.id));
      watchers.set(entry.id, watcher);
      watching = true;
      watcher.on("error", () => {
        watcher.close();
        watchers.delete(entry.id);
        watching = watchers.size > 0;
        if (!watching) {
          broadcast("watcher_error", { watching: false });
        }
      });
    } catch {
      // Non-fatal: manual refresh and sync still work.
    }
  };

  const resolveProject = (params: URLSearchParams): Result<ProjectEntry> => {
    const raw = params.get("project");
    if (raw === null || raw === "") {
      return registry.resolve();
    }
    const parsed = parseProjectId(raw);
    return parsed.ok ? registry.resolve(parsed.value) : parsed;
  };

  const checkOrigin = (request: IncomingMessage): boolean =>
    isAllowedOrigin(request.headers.origin, request.headers.host, allowedHostnames, allowAnyHost);

  const routes = async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> => {
    if (url.pathname === "/api/health") {
      sendJson(
        response,
        200,
        authVerifier !== undefined ? { status: "ok", authRequired: true } : { status: "ok", version },
      );
      return;
    }

    if (url.pathname === "/favicon.ico") {
      response.writeHead(204).end();
      return;
    }

    if (url.pathname === "/api/auth/login" && request.method === "POST") {
      if (authVerifier === undefined) {
        sendJson(response, 200, { ok: true, authRequired: false });
        return;
      }
      if (!checkOrigin(request)) {
        sendJson(response, 403, { error: { kind: "forbidden", message: "Cross-origin requests are not allowed." } });
        return;
      }
      if (!isJsonContentType(request.headers["content-type"])) {
        sendJson(response, 415, { error: { kind: "unsupported_media_type", message: "Content-Type must be application/json." } });
        return;
      }
      const rawBody = await readBodyLimited(request, MAX_AUTH_BODY_BYTES);
      if (!rawBody.ok) {
        sendJson(response, 413, { error: { kind: "payload_too_large", message: "Login payload too large." } });
        return;
      }
      let token = "";
      try {
        const body = JSON.parse(rawBody.body) as { token?: unknown };
        token = typeof body.token === "string" ? body.token : "";
      } catch {
        sendJson(response, 400, { error: { kind: "validation_error", message: "Request body must be valid JSON.", issues: [] } });
        return;
      }
      if (!authVerifier.matchesToken(token)) {
        sendJson(response, 401, { error: { kind: "unauthorized", message: "Invalid access token." } });
        return;
      }
      const secureFlag = request.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
      sendJson(
        response,
        200,
        { ok: true },
        {
          "set-cookie": `${SESSION_COOKIE_NAME}=${authVerifier.sessionCookieValue}; HttpOnly; SameSite=Lax; Path=/${secureFlag}`,
        },
      );
      return;
    }

    if (url.pathname === "/api/auth/logout" && request.method === "POST") {
      if (!checkOrigin(request)) {
        sendJson(response, 403, { error: { kind: "forbidden", message: "Cross-origin requests are not allowed." } });
        return;
      }
      sendJson(
        response,
        200,
        { ok: true },
        { "set-cookie": `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` },
      );
      return;
    }

    if (authVerifier !== undefined && !authVerifier.isAuthorized(request)) {
      if (url.pathname === "/") {
        send(response, 401, "text/html; charset=utf-8", renderAuthLoginPage(title), {
          "content-security-policy": PAGE_CSP,
        });
        return;
      }
      sendJson(
        response,
        401,
        { error: { kind: "unauthorized", message: "Authentication required." } },
        { "www-authenticate": 'Bearer realm="Context Atlas"' },
      );
      return;
    }

    if (url.pathname === "/") {
      const projectResult = resolveProject(url.searchParams);
      const initialMode = parseViewMode(url.searchParams.get("mode"));
      const initialTab = parseDetailTab(url.searchParams.get("tab"));
      const projects = registry.listProjects();

      if (!projectResult.ok) {
        const fallback = registry.resolve();
        const fallbackProject = fallback.ok ? fallback.value : undefined;
        const page = renderViewerPage({
          title,
          docsDir: fallbackProject?.location ?? "",
          initialMode,
          initialTab,
          projects,
          ...(fallbackProject !== undefined ? { activeProject: fallbackProject } : {}),
          error: projectResult.error,
        });
        send(response, STATUS_BY_KIND[projectResult.error.kind], "text/html; charset=utf-8", page, {
          "content-security-policy": PAGE_CSP,
        });
        return;
      }

      const project = projectResult.value;
      const rawDoc = url.searchParams.get("doc");
      const parsedDoc = rawDoc !== null && rawDoc !== "" ? parseDocumentId(rawDoc) : undefined;
      const selectedId = parsedDoc !== undefined && parsedDoc.ok ? parsedDoc.value : undefined;
      const rawEntity = url.searchParams.get("entity")?.trim();
      const selectedEntity = rawEntity !== undefined && rawEntity !== "" && rawEntity.length <= 120 ? rawEntity : undefined;

      let atlas = await project.service.getAtlas({
        limit: LIMIT_MAX,
        title,
        ...(selectedId !== undefined ? { selectedId } : {}),
        ...(selectedEntity !== undefined ? { selectedEntity } : {}),
      });
      if (!atlas.ok && atlas.error.kind === "not_found" && selectedId !== undefined) {
        atlas = await project.service.getAtlas({
          limit: LIMIT_MAX,
          title,
          ...(selectedEntity !== undefined ? { selectedEntity } : {}),
        });
      }
      attachWatcher(project);

      const page = renderViewerPage({
        title,
        docsDir: project.location,
        initialMode,
        initialTab,
        projects,
        activeProject: project,
        ...(atlas.ok ? { snapshot: atlas.value, warnings: atlas.value.warnings } : { error: atlas.error }),
      });
      send(response, atlas.ok ? 200 : STATUS_BY_KIND[atlas.error.kind], "text/html; charset=utf-8", page, {
        "content-security-policy": PAGE_CSP,
      });
      return;
    }

    if (url.pathname === "/api/projects") {
      sendJson(response, 200, {
        defaultProjectId: registry.defaultProjectId,
        projects: registry.listProjects(),
      });
      return;
    }

    const syncMatch = SYNC_ROUTE.exec(url.pathname);
    if (syncMatch !== null && request.method === "POST") {
      if (!checkOrigin(request)) {
        sendJson(response, 403, { error: { kind: "forbidden", message: "Cross-origin requests are not allowed." } });
        return;
      }
      let rawId: string;
      try {
        rawId = decodeURIComponent(syncMatch[1] ?? "");
      } catch {
        sendJson(response, 400, { error: { kind: "validation_error", message: "Malformed project id.", issues: [] } });
        return;
      }
      const parsedProjectId = parseProjectId(rawId);
      if (!parsedProjectId.ok) {
        sendResult(response, parsedProjectId);
        return;
      }
      const outcome = await registry.syncProject(parsedProjectId.value);
      if (outcome.ok) {
        const entry = registry.resolve(parsedProjectId.value);
        if (entry.ok) {
          attachWatcher(entry.value);
        }
        onFileChange(parsedProjectId.value);
      }
      sendResult(response, outcome);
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
      const projectResult = resolveProject(url.searchParams);
      if (!projectResult.ok) {
        sendResult(response, projectResult);
        return;
      }
      const parsed = parseGetAtlasInput(atlasQueryInput(url.searchParams));
      const result = parsed.ok ? await projectResult.value.service.getAtlas(parsed.value) : parsed;
      attachWatcher(projectResult.value);
      sendResult(response, result);
      return;
    }

    if (url.pathname === "/api/documents") {
      const projectResult = resolveProject(url.searchParams);
      if (!projectResult.ok) {
        sendResult(response, projectResult);
        return;
      }
      if (request.method === "POST") {
        await handlePostDocument(request, response, projectResult.value.service, checkOrigin, () =>
          onFileChange(projectResult.value.id),
        );
        attachWatcher(projectResult.value);
        return;
      }
      if (url.searchParams.get("full") === "1") {
        sendResult(response, await projectResult.value.service.listFullDocuments());
        return;
      }
      const query = parseDocumentQueryInput(queryInput(url.searchParams));
      sendResult(response, query.ok ? await projectResult.value.service.listDocuments(query.value) : query);
      return;
    }

    const match = DOC_ROUTE.exec(url.pathname);
    if (match !== null) {
      const projectResult = resolveProject(url.searchParams);
      if (!projectResult.ok) {
        sendResult(response, projectResult);
        return;
      }
      let rawId: string;
      try {
        rawId = decodeURIComponent(match[1] ?? "");
      } catch {
        sendJson(response, 400, { error: { kind: "validation_error", message: "Malformed document id.", issues: [] } });
        return;
      }
      const parsedId = parseDocumentId(rawId);
      if (request.method === "DELETE") {
        if (!checkOrigin(request)) {
          sendJson(response, 403, { error: { kind: "forbidden", message: "Cross-origin requests are not allowed." } });
          return;
        }
        if (!parsedId.ok) {
          sendResult(response, parsedId);
          return;
        }
        const deleted = await projectResult.value.service.deleteDocument(parsedId.value);
        if (deleted.ok) {
          onFileChange(projectResult.value.id);
        }
        sendResult(response, deleted);
        return;
      }
      sendResult(response, parsedId.ok ? await projectResult.value.service.getDocumentView(parsedId.value) : parsedId);
      return;
    }

    sendJson(response, 404, { error: { kind: "not_found", message: `No route for ${url.pathname}.` } });
  };

  const server: Server = createServer((request, response) => {
    if (!isAllowedHost(request.headers.host, allowedHostnames, allowAnyHost)) {
      sendJson(response, 403, { error: { kind: "forbidden", message: "Host header is not allowed." } });
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    const isSyncPost = SYNC_ROUTE.test(url.pathname);
    const isAuthPost = url.pathname === "/api/auth/login" || url.pathname === "/api/auth/logout";
    const isDocItem = DOC_ROUTE.test(url.pathname);
    const allowsPost = url.pathname === "/api/documents" || isSyncPost || isAuthPost;
    const method = request.method ?? "";
    const allowedMethod =
      ((isSyncPost || isAuthPost) && method === "POST") ||
      (isDocItem && (method === "GET" || method === "HEAD" || method === "DELETE")) ||
      (!isSyncPost && !isAuthPost && !isDocItem && (method === "GET" || method === "HEAD" || (allowsPost && method === "POST")));
    if (!allowedMethod) {
      const allowHeader =
        isSyncPost || isAuthPost ? "POST" : isDocItem ? "GET, HEAD, DELETE" : allowsPost ? "GET, HEAD, POST" : "GET, HEAD";
      sendJson(
        response,
        405,
        { error: { kind: "method_not_allowed", message: `Allowed methods: ${allowHeader}.` } },
        { allow: allowHeader },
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
      for (const entry of registry.listEntries()) {
        if (entry.kind === "local" && entry.watchDir !== undefined) {
          await mkdir(entry.watchDir, { recursive: true });
          attachWatcher(entry);
        } else if (entry.watchDir !== undefined && existsSync(entry.watchDir)) {
          attachWatcher(entry);
        }
      }
      heartbeat = setInterval(() => {
        for (const client of clients) {
          client.write(": ping\n\n");
        }
      }, HEARTBEAT_MS);
      heartbeat.unref();
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, bindHost, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address() as AddressInfo;
      const displayHost = bindHost === "0.0.0.0" || bindHost === "::" ? VIEWER_HOST : bindHost;
      const formattedHost = displayHost.includes(":") && !displayHost.startsWith("[") ? `[${displayHost}]` : displayHost;
      return { url: `http://${formattedHost}:${address.port}/`, port: address.port };
    },

    async close() {
      clearTimeout(debounce);
      clearInterval(heartbeat);
      for (const watcher of watchers.values()) {
        watcher.close();
      }
      watchers.clear();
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

function createTokenVerifier(secret: string) {
  const expectedDigest = sha256(secret);
  const sessionCookieValue = sha256(`cm-session:${secret}`).toString("hex");
  const expectedCookieDigest = sha256(sessionCookieValue);

  const matchesToken = (candidate: string): boolean => timingSafeEqual(sha256(candidate), expectedDigest);
  const matchesCookie = (candidate: string): boolean => timingSafeEqual(sha256(candidate), expectedCookieDigest);

  const isAuthorized = (request: IncomingMessage): boolean => {
    const authHeader = request.headers.authorization;
    if (typeof authHeader === "string") {
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      if (match !== null && matchesToken(match[1] ?? "")) {
        return true;
      }
    }
    const cookieHeader = request.headers.cookie;
    if (typeof cookieHeader === "string") {
      for (const pair of cookieHeader.split(";")) {
        const idx = pair.indexOf("=");
        if (idx <= 0) continue;
        const name = pair.slice(0, idx).trim();
        const value = pair.slice(idx + 1).trim();
        if (name === SESSION_COOKIE_NAME && matchesCookie(value)) {
          return true;
        }
      }
    }
    return false;
  };

  return { matchesToken, sessionCookieValue, isAuthorized };
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function renderAuthLoginPage(title: string): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — サインイン</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0d1117; color: #e6edf3; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; padding: 16px; }
  .card { width: min(400px, 100%); background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 22px; }
  h1 { margin: 0 0 8px; font-size: 18px; }
  p { margin: 0 0 16px; font-size: 13px; color: #8b949e; line-height: 1.5; }
  label { display: grid; gap: 6px; font-size: 12.5px; color: #c9d1d9; margin-bottom: 14px; }
  input { font: inherit; font-family: ui-monospace, monospace; font-size: 13px; padding: 9px 10px; border-radius: 8px; border: 1px solid #30363d; background: #0d1117; color: #e6edf3; width: 100%; }
  button { width: 100%; font: inherit; font-weight: 600; padding: 9px 14px; border-radius: 8px; border: 0; background: #38bdf8; color: #06131d; cursor: pointer; }
  button:disabled { opacity: 0.6; cursor: wait; }
  .err { margin-top: 10px; font-size: 12.5px; color: #fda4af; }
</style>
</head>
<body>
<main class="card">
  <h1>${escapeHtml(title)}</h1>
  <p>このサーバーはアクセストークンで保護されています。トークンを入力してサインインしてください。</p>
  <form data-auth-form>
    <label>アクセストークン<input type="password" name="token" autocomplete="current-password" required autofocus></label>
    <button type="submit">サインイン</button>
    <div class="err" role="alert" hidden data-auth-error></div>
  </form>
</main>
<script>
(() => {
  const form = document.querySelector("[data-auth-form]");
  const errEl = document.querySelector("[data-auth-error]");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (errEl) { errEl.hidden = true; errEl.textContent = ""; }
    const btn = form.querySelector("button");
    const token = form.querySelector('input[name="token"]').value;
    if (btn) btn.disabled = true;
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (errEl) { errEl.textContent = (data.error && data.error.message) || "認証に失敗しました。"; errEl.hidden = false; }
        return;
      }
      location.reload();
    } catch (err) {
      if (errEl) { errEl.textContent = String(err); errEl.hidden = false; }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
})();
</script>
</body>
</html>`;
}

async function handlePostDocument(
  request: IncomingMessage,
  response: ServerResponse,
  service: ContextService,
  checkOrigin: (request: IncomingMessage) => boolean,
  onMutation: () => void,
): Promise<void> {
  if (!checkOrigin(request)) {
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

function normalizeHostname(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes(":") && !lower.startsWith("[")) {
    return `[${lower}]`;
  }
  return lower;
}

function isAllowedHost(host: string | undefined, allowedHostnames: ReadonlySet<string>, allowAnyHost: boolean): boolean {
  if (host === undefined) {
    return false;
  }
  try {
    const parsed = new URL(`http://${host}`);
    return allowAnyHost || allowedHostnames.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isAllowedOrigin(
  origin: string | undefined,
  host: string | undefined,
  allowedHostnames: ReadonlySet<string>,
  allowAnyHost: boolean,
): boolean {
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
      (parsedOrigin.protocol === "http:" || parsedOrigin.protocol === "https:") &&
      (allowAnyHost || allowedHostnames.has(parsedOrigin.hostname.toLowerCase())) &&
      parsedOrigin.host.toLowerCase() === parsedHost.host.toLowerCase()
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
