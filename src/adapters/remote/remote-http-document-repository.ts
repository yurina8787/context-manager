import { projectApiPath } from "../../app/atlas-routes.js";
import type { SyncOutcome } from "../../app/workspace-registry.js";
import type { ProjectId } from "../../contracts/workspace-schemas.js";
import type { DocumentRepository, SaveOptions } from "../../domain/ports.js";
import {
  type ContextDocument,
  type DocumentId,
  type DocumentListResult,
  type DomainError,
  type Result,
  conflict,
  err,
  ioError,
  notFound,
  ok,
  validationError,
} from "../../domain/types.js";

const DEFAULT_TIMEOUT_MS = 15_000;

export interface RemoteHttpDocumentRepositoryOptions {
  readonly projectId: ProjectId;
  readonly baseUrl: string;
  readonly remoteProject?: ProjectId;
  readonly token?: string;
  readonly timeoutMs?: number;
}

/**
 * HTTP-backed DocumentRepository that talks to a shared remote Context Atlas server.
 * Enables local MCP agents, CLI commands, and local multi-project viewers to read, edit,
 * and deep-link specifications hosted on a central VPS / Tailscale Web server.
 */
export class RemoteHttpDocumentRepository implements DocumentRepository {
  readonly #projectId: ProjectId;
  readonly #baseUrl: URL;
  readonly #remoteProject: ProjectId | undefined;
  readonly #token: string | undefined;
  readonly #timeoutMs: number;

  constructor(options: RemoteHttpDocumentRepositoryOptions) {
    this.#projectId = options.projectId;
    this.#baseUrl = new URL(options.baseUrl.endsWith("/") ? options.baseUrl : `${options.baseUrl}/`);
    this.#remoteProject = options.remoteProject;
    this.#token = options.token !== undefined && options.token.length > 0 ? options.token : undefined;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  get baseUrl(): string {
    return this.#baseUrl.href;
  }

  async list(): Promise<Result<DocumentListResult>> {
    const endpoint =
      this.#remoteProject !== undefined
        ? projectApiPath(this.#remoteProject, "documents").slice(1)
        : "api/documents";
    const res = await this.#request<DocumentListResult>("GET", endpoint, { full: "1" });
    if (!res.ok) {
      return res;
    }
    if (!Array.isArray(res.value.documents) || !Array.isArray(res.value.warnings)) {
      return err(ioError(`Remote server ${this.#baseUrl.origin} returned an unexpected document list payload.`));
    }
    return ok(res.value);
  }

  async getById(id: DocumentId): Promise<Result<ContextDocument>> {
    const endpoint =
      this.#remoteProject !== undefined
        ? projectApiPath(this.#remoteProject, `documents/${encodeURIComponent(id)}`).slice(1)
        : `api/documents/${encodeURIComponent(id)}`;
    const res = await this.#request<{ readonly document: ContextDocument }>("GET", endpoint);
    if (!res.ok) {
      return res;
    }
    if (res.value.document === undefined) {
      return err(ioError(`Remote server ${this.#baseUrl.origin} returned an unexpected document payload.`));
    }
    return ok(res.value.document);
  }

  async save(document: ContextDocument, options?: SaveOptions): Promise<Result<ContextDocument>> {
    const payload = {
      id: document.id,
      title: document.title,
      summary: document.summary,
      category: document.category,
      status: document.status,
      tags: document.tags,
      body: document.body,
      ...(options?.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: options.expectedUpdatedAt } : {}),
    };
    const endpoint =
      this.#remoteProject !== undefined
        ? projectApiPath(this.#remoteProject, "documents").slice(1)
        : "api/documents";
    const res = await this.#request<{ readonly document: ContextDocument }>("POST", endpoint, {}, payload);
    if (!res.ok) {
      return res;
    }
    if (res.value.document === undefined) {
      return err(ioError(`Remote server ${this.#baseUrl.origin} returned an unexpected save payload.`));
    }
    return ok(res.value.document);
  }

  async delete(id: DocumentId): Promise<Result<DocumentId>> {
    const endpoint =
      this.#remoteProject !== undefined
        ? projectApiPath(this.#remoteProject, `documents/${encodeURIComponent(id)}`).slice(1)
        : `api/documents/${encodeURIComponent(id)}`;
    const res = await this.#request<{ readonly id: DocumentId }>("DELETE", endpoint);
    if (!res.ok) {
      return res;
    }
    return ok(res.value.id ?? id);
  }

  async sync(): Promise<Result<SyncOutcome>> {
    const targetProject = this.#remoteProject ?? this.#projectId;
    return this.#request<SyncOutcome>("POST", projectApiPath(targetProject, "sync").slice(1));
  }

  async #request<T>(
    method: "GET" | "POST" | "DELETE",
    relativePath: string,
    extraParams: Readonly<Record<string, string>> = {},
    jsonBody?: unknown,
  ): Promise<Result<T>> {
    const url = new URL(relativePath, this.#baseUrl);
    for (const [key, value] of Object.entries(extraParams)) {
      url.searchParams.set(key, value);
    }

    const headers: Record<string, string> = { accept: "application/json" };
    if (this.#token !== undefined) {
      headers.authorization = `Bearer ${this.#token}`;
    }
    let body: string | undefined;
    if (jsonBody !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(jsonBody);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      return err(
        ioError(
          `Could not reach remote Context Atlas server ${this.#baseUrl.origin} for project "${this.#projectId}": ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      parsed = undefined;
    }

    if (!response.ok) {
      return err(mapRemoteError(response.status, parsed, this.#baseUrl.origin));
    }
    return ok(parsed as T);
  }
}

function mapRemoteError(status: number, payload: unknown, origin: string): DomainError {
  const remoteError =
    typeof payload === "object" && payload !== null && "error" in payload
      ? (payload as { error?: { kind?: string; message?: string; id?: string; issues?: Array<{ path: string; message: string }> } }).error
      : undefined;
  const message = remoteError?.message ?? `Remote server ${origin} responded with HTTP ${status}.`;

  if (status === 404 || remoteError?.kind === "not_found") {
    return notFound(remoteError?.id ?? "unknown", message);
  }
  if (status === 409 || remoteError?.kind === "conflict") {
    return conflict(remoteError?.id ?? "unknown", message);
  }
  if (status === 400 || remoteError?.kind === "validation_error") {
    return validationError(message, remoteError?.issues ?? []);
  }
  if (status === 401 || status === 403) {
    return ioError(`Authentication/authorization failed on remote server ${origin} (HTTP ${status}): ${message}`);
  }
  return ioError(message);
}
