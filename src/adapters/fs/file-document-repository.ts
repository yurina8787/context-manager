import { randomBytes } from "node:crypto";
import { type FileHandle, mkdir, open, readFile, readdir, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { parseDocumentMarkdown, serializeDocumentMarkdown } from "../../domain/markdown.js";
import type { DocumentRepository } from "../../domain/ports.js";
import {
  type ContextDocument,
  type DocumentId,
  type Result,
  type ValidationIssue,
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
 * renamed into place, so readers never observe a partially written document.
 */
export class FileDocumentRepository implements DocumentRepository {
  readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  async list(): Promise<Result<readonly ContextDocument[]>> {
    let names: string[];
    try {
      const entries = await readdir(this.rootDir, { withFileTypes: true });
      names = entries
        .filter((entry) => !entry.isDirectory() && entry.name.endsWith(EXTENSION))
        .map((entry) => entry.name.slice(0, -EXTENSION.length))
        .filter((name) => isDocumentId(name))
        .sort();
    } catch (error) {
      return errorCode(error) === "ENOENT"
        ? ok([])
        : err(ioError(`Could not list ${this.rootDir}: ${describe(error)}`));
    }

    const documents: ContextDocument[] = [];
    const issues: ValidationIssue[] = [];
    for (const name of names) {
      const result = await this.#read(name);
      if (result.ok) {
        documents.push(result.value);
      } else if (result.error.kind === "validation_error") {
        issues.push(...result.error.issues.map((issue) => ({ ...issue, path: `${name}${EXTENSION}:${issue.path}` })));
      } else if (result.error.kind !== "not_found") {
        return result;
      }
    }
    if (issues.length > 0) {
      const files = new Set(issues.map((issue) => issue.path.split(":")[0]));
      return err(validationError(`${files.size} document file(s) in ${this.rootDir} are invalid.`, issues));
    }
    return ok(documents);
  }

  async getById(id: DocumentId): Promise<Result<ContextDocument>> {
    return this.#read(id);
  }

  async save(document: ContextDocument): Promise<Result<ContextDocument>> {
    const target = this.#pathFor(document.id);
    if (!target.ok) {
      return target;
    }
    const text = serializeDocumentMarkdown(document);
    const stored = parseDocumentMarkdown(text);
    if (!stored.ok) {
      return stored;
    }
    try {
      await mkdir(this.rootDir, { recursive: true });
      await writeAtomically(target.value, text);
    } catch (error) {
      return err(ioError(`Could not write ${target.value}: ${describe(error)}`));
    }
    return stored;
  }

  async delete(id: DocumentId): Promise<Result<DocumentId>> {
    const target = this.#pathFor(id);
    if (!target.ok) {
      return target;
    }
    try {
      await unlink(target.value);
      return ok(id);
    } catch (error) {
      return errorCode(error) === "ENOENT"
        ? err(notFound(id))
        : err(ioError(`Could not delete ${target.value}: ${describe(error)}`));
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
