import { randomBytes } from "node:crypto";
import { type FileHandle, mkdir, open, readFile, readdir, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { parseDocumentMarkdown, serializeDocumentMarkdown } from "../../domain/markdown.js";
import type { DocumentRepository, SaveOptions } from "../../domain/ports.js";
import {
  type ContextDocument,
  type DocumentId,
  type DocumentListResult,
  type DocumentWarning,
  type Result,
  conflict,
  err,
  ioError,
  isDocumentId,
  notFound,
  ok,
  validationError,
} from "../../domain/types.js";

const EXTENSION = ".md";

/**
 * Stores each document as `<rootDir>/<id>.md`. Writes go to a temp file in the same directory and are
 * renamed into place, so readers never observe a partially written document. Per-id writes and deletes
 * are serialized so optimistic concurrency checks (`expectedUpdatedAt`) are race-free.
 */
export class FileDocumentRepository implements DocumentRepository {
  readonly rootDir: string;
  readonly #locks = new Map<string, Promise<void>>();

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  async list(): Promise<Result<DocumentListResult>> {
    let files: string[];
    try {
      const entries = await readdir(this.rootDir, { withFileTypes: true });
      files = entries
        .filter((entry) => !entry.isDirectory() && !entry.name.startsWith(".") && entry.name.endsWith(EXTENSION))
        .map((entry) => entry.name)
        .sort(compareStrings);
    } catch (error) {
      return errorCode(error) === "ENOENT"
        ? ok({ documents: [], warnings: [] })
        : err(ioError(`Could not list ${this.rootDir}: ${describe(error)}`));
    }

    const documents: ContextDocument[] = [];
    const warnings: DocumentWarning[] = [];
    for (const file of files) {
      const name = file.slice(0, -EXTENSION.length);
      if (!isDocumentId(name)) {
        warnings.push({
          file,
          kind: "invalid_filename",
          message: `Skipped "${file}": filename stem "${name}" must be lowercase kebab-case.`,
        });
        continue;
      }
      const result = await this.#read(name);
      if (result.ok) {
        documents.push(result.value);
      } else if (result.error.kind === "validation_error") {
        warnings.push({
          file,
          kind: "invalid_document",
          message: result.error.message,
          ...(result.error.issues.length > 0 ? { issues: result.error.issues } : {}),
        });
      } else if (result.error.kind !== "not_found") {
        return result;
      }
    }
    documents.sort((left, right) => compareStrings(left.id, right.id));
    warnings.sort((left, right) => compareStrings(left.file, right.file) || compareStrings(left.kind, right.kind));
    return ok({ documents, warnings });
  }

  async getById(id: DocumentId): Promise<Result<ContextDocument>> {
    return this.#read(id);
  }

  async save(document: ContextDocument, options?: SaveOptions): Promise<Result<ContextDocument>> {
    const target = this.#pathFor(document.id);
    if (!target.ok) {
      return target;
    }
    const text = serializeDocumentMarkdown(document);
    const stored = parseDocumentMarkdown(text);
    if (!stored.ok) {
      return stored;
    }
    return this.#withLock(document.id, async () => {
      if (options?.expectedUpdatedAt !== undefined) {
        const existing = await this.#read(document.id);
        if (!existing.ok && existing.error.kind !== "not_found") {
          return existing;
        }
        const current = existing.ok ? existing.value : undefined;
        if (current?.updatedAt !== options.expectedUpdatedAt) {
          const actual = current === undefined ? "does not exist" : `was last updated at ${current.updatedAt}`;
          return err(
            conflict(document.id, `Document "${document.id}" ${actual}; expected updatedAt ${options.expectedUpdatedAt}.`),
          );
        }
      }
      try {
        await mkdir(this.rootDir, { recursive: true });
        await writeAtomically(target.value, text);
      } catch (error) {
        return err(ioError(`Could not write ${target.value}: ${describe(error)}`));
      }
      return stored;
    });
  }

  async delete(id: DocumentId): Promise<Result<DocumentId>> {
    const target = this.#pathFor(id);
    if (!target.ok) {
      return target;
    }
    return this.#withLock(id, async () => {
      try {
        await unlink(target.value);
        return ok(id);
      } catch (error) {
        return errorCode(error) === "ENOENT"
          ? err(notFound(id))
          : err(ioError(`Could not delete ${target.value}: ${describe(error)}`));
      }
    });
  }

  async #withLock<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.#locks.set(id, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.#locks.get(id) === tail) {
        this.#locks.delete(id);
      }
    }
  }

  #pathFor(id: string): Result<string> {
    if (!isDocumentId(id)) {
      return err(validationError(`Invalid document id "${id}".`, [{ path: "id", message: "Must be lowercase kebab-case." }]));
    }
    const target = path.resolve(this.rootDir, `${id}${EXTENSION}`);
    if (path.dirname(target) !== this.rootDir || path.relative(this.rootDir, target) !== `${id}${EXTENSION}`) {
      return err(validationError(`Document path for "${id}" escapes ${this.rootDir}.`, [{ path: "id", message: "Path traversal is not allowed." }]));
    }
    return ok(target);
  }

  async #read(id: string): Promise<Result<ContextDocument>> {
    const file = this.#pathFor(id);
    if (!file.ok) {
      return file;
    }
    let text: string;
    try {
      text = await readFile(file.value, "utf8");
    } catch (error) {
      return errorCode(error) === "ENOENT"
        ? err(notFound(id))
        : err(ioError(`Could not read ${file.value}: ${describe(error)}`));
    }
    const parsed = parseDocumentMarkdown(text);
    if (!parsed.ok) {
      const issues = parsed.error.kind === "validation_error" ? parsed.error.issues : [];
      return err(validationError(`Document file ${file.value} is invalid: ${parsed.error.message}`, issues));
    }
    if (parsed.value.id !== id) {
      return err(
        validationError(`Document file ${file.value} declares id "${parsed.value.id}".`, [
          { path: "id", message: `Must match the file name "${id}".` },
        ]),
      );
    }
    return parsed;
  }
}

async function writeAtomically(target: string, text: string): Promise<void> {
  const temp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  let handle: FileHandle | undefined;
  try {
    handle = await open(temp, "wx", 0o644);
    await handle.writeFile(text, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temp, target);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await rm(temp, { force: true });
    throw error;
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
