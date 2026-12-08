import type { ProjectId } from "../contracts/workspace-schemas.js";
import { type Result, err, notFound, ok } from "../domain/types.js";
import type { ContextService } from "./context-service.js";

export type ProjectSourceKind = "local" | "git" | "remote";

export interface SyncOutcome {
  readonly projectId: ProjectId;
  readonly updated: boolean;
  readonly branch: string;
  readonly commit: string;
  readonly syncedAt: string;
}

export interface ProjectSummary {
  readonly id: ProjectId;
  readonly name: string;
  readonly kind: ProjectSourceKind;
  readonly location: string;
  readonly syncable: boolean;
  readonly autoPush?: boolean;
  readonly branch?: string;
  readonly remoteBaseUrl?: string;
  readonly remoteProjectId?: ProjectId;
}

export interface ProjectEntry extends ProjectSummary {
  readonly service: ContextService;
  /** Local filesystem directory backing this project (for live watching when available). */
  readonly watchDir?: string;
  /** Pulls remote changes for syncable sources (e.g. Git repositories). */
  readonly sync?: () => Promise<Result<SyncOutcome>>;
}

export interface WorkspaceRegistryOptions {
  readonly projects: readonly ProjectEntry[];
  readonly defaultProjectId?: ProjectId;
}

/**
 * Application-level registry of named context projects (local directories or synced Git sources).
 * Keeps multi-project lookup, validation, and sync dispatch independent of HTTP, MCP, or CLI adapters.
 */
export class WorkspaceRegistry {
  readonly #byId: ReadonlyMap<ProjectId, ProjectEntry>;
  readonly #order: readonly ProjectEntry[];
  readonly #defaultProjectId: ProjectId;

  constructor(options: WorkspaceRegistryOptions) {
    if (options.projects.length === 0) {
      throw new Error("WorkspaceRegistry requires at least one project.");
    }
    const map = new Map<ProjectId, ProjectEntry>();
    for (const entry of options.projects) {
      if (map.has(entry.id)) {
        throw new Error(`Duplicate project id "${entry.id}" in WorkspaceRegistry.`);
      }
      map.set(entry.id, entry);
    }
    this.#byId = map;
    this.#order = [...options.projects];
    const fallback = this.#order[0]!.id;
    this.#defaultProjectId =
      options.defaultProjectId !== undefined && map.has(options.defaultProjectId) ? options.defaultProjectId : fallback;
  }

  get defaultProjectId(): ProjectId {
    return this.#defaultProjectId;
  }

  get isMultiProject(): boolean {
    return this.#order.length > 1;
  }

  listProjects(): readonly ProjectSummary[] {
    return this.#order.map(({ id, name, kind, location, syncable, autoPush, branch, remoteBaseUrl, remoteProjectId }) => ({
      id,
      name,
      kind,
      location,
      syncable,
      ...(autoPush !== undefined ? { autoPush } : {}),
      ...(branch !== undefined ? { branch } : {}),
      ...(remoteBaseUrl !== undefined ? { remoteBaseUrl } : {}),
      ...(remoteProjectId !== undefined ? { remoteProjectId } : {}),
    }));
  }

  listEntries(): readonly ProjectEntry[] {
    return this.#order;
  }

  resolve(projectId?: ProjectId): Result<ProjectEntry> {
    const id = projectId ?? this.#defaultProjectId;
    const entry = this.#byId.get(id);
    return entry !== undefined ? ok(entry) : err(notFound(id, `Project "${id}" was not found.`));
  }

  async syncProject(projectId?: ProjectId): Promise<Result<SyncOutcome>> {
    const resolved = this.resolve(projectId);
    if (!resolved.ok) {
      return resolved;
    }
    const entry = resolved.value;
    if (entry.sync === undefined) {
      return err({
        kind: "validation_error",
        message: `Project "${entry.id}" (${entry.kind}) does not support remote sync.`,
        issues: [{ path: "project", message: "Only remote-backed projects (such as git) can be synced." }],
      });
    }
    return entry.sync();
  }
}

export function singleProjectRegistry(options: {
  readonly id: ProjectId;
  readonly name: string;
  readonly location: string;
  readonly service: ContextService;
  readonly watchDir?: string;
}): WorkspaceRegistry {
  return new WorkspaceRegistry({
    defaultProjectId: options.id,
    projects: [
      {
        id: options.id,
        name: options.name,
        kind: "local",
        location: options.location,
        syncable: false,
        service: options.service,
        ...(options.watchDir !== undefined ? { watchDir: options.watchDir } : {}),
      },
    ],
  });
}
