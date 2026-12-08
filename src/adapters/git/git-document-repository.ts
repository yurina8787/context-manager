import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { SyncOutcome } from "../../app/workspace-registry.js";
import type { ProjectId } from "../../contracts/workspace-schemas.js";
import type { Clock, DocumentRepository, SaveOptions } from "../../domain/ports.js";
import {
  type ContextDocument,
  type DocumentId,
  type DocumentListResult,
  type Result,
  err,
  ioError,
  ok,
} from "../../domain/types.js";

const DEFAULT_SUBDIR = "docs/context";
const GIT_TIMEOUT_MS = 60_000;

export interface GitDocumentRepositoryOptions {
  readonly projectId: ProjectId;
  readonly repo: string;
  readonly branch?: string;
  readonly subdir?: string;
  readonly cacheDir: string;
  readonly autoPush?: boolean;
  readonly innerRepository: DocumentRepository;
  readonly clock: Clock;
}

/**
 * Git-backed DocumentRepository decorator.
 * Clones a remote (or local bare) Git repository into `cacheDir` on first access,
 * delegates Markdown storage to an injected inner DocumentRepository, supports explicit
 * `sync()` (fetch + fast-forward pull), and optionally commits & pushes mutations when `autoPush` is enabled.
 */
export class GitDocumentRepository implements DocumentRepository {
  readonly #projectId: ProjectId;
  readonly #repo: string;
  readonly #branch: string | undefined;
  readonly #subdir: string;
  readonly #cacheDir: string;
  readonly #docsDir: string;
  readonly #autoPush: boolean;
  readonly #inner: DocumentRepository;
  readonly #clock: Clock;
  #queue: Promise<void> = Promise.resolve();

  constructor(options: GitDocumentRepositoryOptions) {
    this.#projectId = options.projectId;
    this.#repo = options.repo;
    this.#branch = options.branch;
    this.#subdir = options.subdir ?? DEFAULT_SUBDIR;
    this.#cacheDir = path.resolve(options.cacheDir);
    this.#docsDir = path.resolve(this.#cacheDir, this.#subdir);
    this.#autoPush = options.autoPush === true;
    this.#inner = options.innerRepository;
    this.#clock = options.clock;
  }

  get cacheDir(): string {
    return this.#cacheDir;
  }

  get docsDir(): string {
    return this.#docsDir;
  }

  async ensureCloned(): Promise<Result<void>> {
    return this.#serialized(() => this.#ensureClonedLocked());
  }

  async sync(): Promise<Result<SyncOutcome>> {
    return this.#serialized(async () => {
      const ready = await this.#ensureClonedLocked();
      if (!ready.ok) {
        return ready;
      }
      const before = await this.#headCommit();
      const fetchRes = await runGit(["fetch", "--prune", "origin"], this.#cacheDir);
      if (!fetchRes.ok) {
        return fetchRes;
      }

      const branchRes = this.#branch !== undefined ? ok(this.#branch) : await this.#currentBranch();
      if (!branchRes.ok) {
        return branchRes;
      }
      const branch = branchRes.value;

      if (branch !== "HEAD" && branch !== "") {
        const pullRes = await runGit(["pull", "--ff-only", "origin", branch], this.#cacheDir);
        if (!pullRes.ok) {
          return err(
            ioError(
              `Git fast-forward pull failed for "${this.#projectId}" (${branch}): ${pullRes.error.message}`,
            ),
          );
        }
      }

      await mkdir(this.#docsDir, { recursive: true });
      const after = await this.#headCommit();
      return ok({
        projectId: this.#projectId,
        updated: before !== after,
        branch,
        commit: after,
        syncedAt: this.#clock.nowIso(),
      });
    });
  }

  async list(): Promise<Result<DocumentListResult>> {
    const ready = await this.ensureCloned();
    if (!ready.ok) {
      return ready;
    }
    return this.#inner.list();
  }

  async getById(id: DocumentId): Promise<Result<ContextDocument>> {
    const ready = await this.ensureCloned();
    if (!ready.ok) {
      return ready;
    }
    return this.#inner.getById(id);
  }

  async save(document: ContextDocument, options?: SaveOptions): Promise<Result<ContextDocument>> {
    const ready = await this.ensureCloned();
    if (!ready.ok) {
      return ready;
    }
    const saved = await this.#inner.save(document, options);
    if (!saved.ok || !this.#autoPush) {
      return saved;
    }
    const pushed = await this.#serialized(() =>
      this.#commitAndPushLocked(`${document.id}.md`, `context-manager: upsert ${document.id}`),
    );
    return pushed.ok ? saved : pushed;
  }

  async delete(id: DocumentId): Promise<Result<DocumentId>> {
    const ready = await this.ensureCloned();
    if (!ready.ok) {
      return ready;
    }
    const deleted = await this.#inner.delete(id);
    if (!deleted.ok || !this.#autoPush) {
      return deleted;
    }
    const pushed = await this.#serialized(() =>
      this.#commitAndPushLocked(`${id}.md`, `context-manager: delete ${id}`),
    );
    return pushed.ok ? deleted : pushed;
  }

  async #ensureClonedLocked(): Promise<Result<void>> {
    const gitDir = path.join(this.#cacheDir, ".git");
    if (!existsSync(gitDir)) {
      await mkdir(path.dirname(this.#cacheDir), { recursive: true });
      const cloneArgs = ["clone"];
      if (this.#branch !== undefined) {
        cloneArgs.push("--branch", this.#branch);
      }
      cloneArgs.push("--", this.#repo, this.#cacheDir);
      const cloned = await runGit(cloneArgs, path.dirname(this.#cacheDir));
      if (!cloned.ok) {
        return err(ioError(`Git clone failed for "${this.#projectId}" (${this.#repo}): ${cloned.error.message}`));
      }
    }
    await mkdir(this.#docsDir, { recursive: true });
    return ok(undefined);
  }

  async #commitAndPushLocked(filename: string, message: string): Promise<Result<void>> {
    const relPath = path.relative(this.#cacheDir, path.join(this.#docsDir, filename));
    const addRes = await runGit(["add", "-A", "--", relPath], this.#cacheDir);
    if (!addRes.ok) {
      return addRes;
    }
    const statusRes = await runGit(["status", "--porcelain", "--", relPath], this.#cacheDir);
    if (!statusRes.ok) {
      return statusRes;
    }
    if (statusRes.value.trim() === "") {
      return ok(undefined);
    }
    const commitRes = await runGit(["commit", "-m", message, "--", relPath], this.#cacheDir);
    if (!commitRes.ok) {
      return err(ioError(`Git commit failed for "${this.#projectId}": ${commitRes.error.message}`));
    }
    const pushRes = await runGit(["push", "origin", "HEAD"], this.#cacheDir);
    if (!pushRes.ok) {
      return err(ioError(`Git push failed for "${this.#projectId}": ${pushRes.error.message}`));
    }
    return ok(undefined);
  }

  async #headCommit(): Promise<string> {
    const res = await runGit(["rev-parse", "HEAD"], this.#cacheDir);
    return res.ok ? res.value.trim() : "";
  }

  async #currentBranch(): Promise<Result<string>> {
    const res = await runGit(["rev-parse", "--abbrev-ref", "HEAD"], this.#cacheDir);
    return res.ok ? ok(res.value.trim()) : res;
  }

  #serialized<T>(task: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(task, task);
    this.#queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

function runGit(args: readonly string[], cwd: string): Promise<Result<string>> {
  return new Promise((resolve) => {
    execFile(
      "git",
      [...args],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          const detail = (stderr || stdout || error.message).trim();
          resolve(err(ioError(detail || `git ${args[0] ?? ""} failed.`)));
          return;
        }
        resolve(ok(stdout));
      },
    );
  });
}
