import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type GitProjectConfig,
  type ProjectId,
  type WorkspaceConfig,
  parseWorkspaceConfig,
} from "../../contracts/workspace-schemas.js";
import { type Result, err, ioError, notFound, ok, validationError } from "../../domain/types.js";

export function defaultConfigPath(): string {
  const fromEnv = process.env.CONTEXT_MANAGER_CONFIG;
  if (fromEnv !== undefined && fromEnv.trim() !== "") {
    return path.resolve(fromEnv);
  }
  return path.join(os.homedir(), ".config", "context-manager", "config.json");
}

export function defaultGitCacheRoot(): string {
  const fromEnv = process.env.CONTEXT_MANAGER_CACHE_DIR;
  if (fromEnv !== undefined && fromEnv.trim() !== "") {
    return path.resolve(fromEnv);
  }
  return path.join(os.homedir(), ".cache", "context-manager", "repos");
}

export function resolveGitCacheDir(project: GitProjectConfig, cacheRoot = defaultGitCacheRoot()): string {
  return project.cacheDir !== undefined ? path.resolve(project.cacheDir) : path.join(path.resolve(cacheRoot), project.id);
}

export interface LoadedWorkspaceConfig {
  readonly path: string;
  readonly config: WorkspaceConfig;
}

/**
 * Loads and validates a workspace config JSON file.
 * When `explicitPath` is omitted and the default config file does not exist, returns `ok(null)`.
 * When `explicitPath` is given and missing, returns `not_found`.
 */
export async function loadWorkspaceConfig(explicitPath?: string): Promise<Result<LoadedWorkspaceConfig | null>> {
  const configPath = explicitPath !== undefined ? path.resolve(explicitPath) : defaultConfigPath();
  if (!existsSync(configPath)) {
    if (explicitPath !== undefined) {
      return err(notFound(configPath, `Workspace config file was not found: ${configPath}`));
    }
    return ok(null);
  }

  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (error) {
    return err(ioError(`Could not read workspace config ${configPath}: ${error instanceof Error ? error.message : String(error)}`));
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    return err(
      validationError(`Invalid JSON in workspace config ${configPath}: ${error instanceof Error ? error.message : String(error)}`),
    );
  }

  const parsed = parseWorkspaceConfig(json);
  if (!parsed.ok) {
    return parsed;
  }
  return ok({ path: configPath, config: parsed.value });
}

export async function saveWorkspaceConfig(config: WorkspaceConfig, explicitPath?: string): Promise<Result<string>> {
  const parsed = parseWorkspaceConfig(config);
  if (!parsed.ok) {
    return parsed;
  }
  const configPath = explicitPath !== undefined ? path.resolve(explicitPath) : defaultConfigPath();
  const dir = path.dirname(configPath);
  const tmpPath = path.join(dir, `.config.${randomUUID()}.tmp`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(tmpPath, `${JSON.stringify(parsed.value, null, 2)}\n`, "utf8");
    await rename(tmpPath, configPath);
    return ok(configPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    return err(ioError(`Could not save workspace config ${configPath}: ${error instanceof Error ? error.message : String(error)}`));
  }
}

/**
 * Normalizes SSH/HTTPS Git remote URLs to a canonical `host/owner/repo` key for matching.
 */
export function normalizeGitRepoKey(repo: string): string {
  const trimmed = repo.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  const scpMatch = /^[^@]+@([^:]+):(.+)$/.exec(trimmed);
  if (scpMatch !== null) {
    return `${scpMatch[1]!.toLowerCase()}/${scpMatch[2]!.replace(/^\/+/, "").toLowerCase()}`;
  }
  try {
    const parsed = new URL(trimmed);
    return `${parsed.host.toLowerCase()}/${parsed.pathname.replace(/^\/+/, "").toLowerCase()}`;
  } catch {
    return path.resolve(trimmed).toLowerCase();
  }
}

/**
 * Detects which configured project best matches the developer's current working directory:
 * 1) A local project whose `dir` lies inside `cwd` or contains `cwd`.
 * 2) A git project whose normalized `repo` matches `git remote get-url origin` of `cwd`.
 */
export async function detectProjectForCwd(config: WorkspaceConfig, cwd: string): Promise<ProjectId | undefined> {
  const resolvedCwd = path.resolve(cwd);

  for (const project of config.projects) {
    if (project.type !== "local") {
      continue;
    }
    const projectDir = path.resolve(project.dir);
    if (isPathWithin(projectDir, resolvedCwd) || isPathWithin(resolvedCwd, projectDir)) {
      return project.id;
    }
  }

  const originUrl = await readOriginUrl(resolvedCwd);
  if (originUrl !== undefined) {
    const cwdRepoKey = normalizeGitRepoKey(originUrl);
    for (const project of config.projects) {
      if (project.type === "git" && normalizeGitRepoKey(project.repo) === cwdRepoKey) {
        return project.id;
      }
    }
  }

  return undefined;
}

function isPathWithin(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function readOriginUrl(cwd: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["remote", "get-url", "origin"],
      { cwd, timeout: 3_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (error, stdout) => {
        if (error !== null) {
          resolve(undefined);
          return;
        }
        const trimmed = stdout.trim();
        resolve(trimmed === "" ? undefined : trimmed);
      },
    );
  });
}
