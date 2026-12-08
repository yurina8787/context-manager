import { z } from "zod";
import { type Result, type ValidationIssue, err, ok, validationError } from "../domain/types.js";

export const PROJECT_ID_MAX_LENGTH = 64;
export const PROJECT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const PROJECTS_MAX_COUNT = 100;

export type ProjectId = string & { readonly __brand: "ProjectId" };

export function isProjectId(value: string): value is ProjectId {
  return value.length > 0 && value.length <= PROJECT_ID_MAX_LENGTH && PROJECT_ID_PATTERN.test(value);
}

function isSafeGitUrl(value: string): boolean {
  if (value.startsWith("-")) {
    return false;
  }
  if (/[\0\r\n]/.test(value)) {
    return false;
  }
  return true;
}

function isSafeGitRef(value: string): boolean {
  if (value.startsWith("-") || value.includes("..") || /[\0\s~^:?*[\]\\]/.test(value)) {
    return false;
  }
  return true;
}

function isSafeRelativeSubdir(value: string): boolean {
  if (value.startsWith("/") || value.startsWith("\\") || /[\0\r\n]/.test(value)) {
    return false;
  }
  const normalized = value.replaceAll("\\", "/");
  if (/^[a-zA-Z]:/.test(normalized)) {
    return false;
  }
  return normalized.split("/").every((segment) => segment !== "..");
}

export const ProjectIdSchema = z
  .string()
  .trim()
  .max(PROJECT_ID_MAX_LENGTH)
  .regex(PROJECT_ID_PATTERN, "Must be lowercase kebab-case (a-z, 0-9, single hyphens).")
  .transform((value, context): ProjectId => {
    if (isProjectId(value)) {
      return value;
    }
    context.addIssue({ code: "custom", message: "Invalid project id." });
    return z.NEVER;
  })
  .describe("Project id in lowercase kebab-case, e.g. 'billing-api'.");

export const ProjectNameSchema = z.string().trim().min(1).max(120);

function isSafeHttpUrl(value: string): boolean {
  if (/[\0\r\n]/.test(value)) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname !== "";
  } catch {
    return false;
  }
}

const ENV_VAR_PATTERN = /^[A-Z_][A-Z0-9_]*$/;

export const LocalProjectConfigSchema = z.strictObject({
  id: ProjectIdSchema,
  name: ProjectNameSchema,
  type: z.literal("local"),
  dir: z.string().trim().min(1).max(1000).refine((v) => !/[\0\r\n]/.test(v), "Invalid directory path."),
});
export type LocalProjectConfig = z.output<typeof LocalProjectConfigSchema>;

export const GitProjectConfigSchema = z.strictObject({
  id: ProjectIdSchema,
  name: ProjectNameSchema,
  type: z.literal("git"),
  repo: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine(isSafeGitUrl, "Repository URL must not start with '-' or contain control characters."),
  branch: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine(isSafeGitRef, "Invalid Git branch name.")
    .optional(),
  subdir: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(isSafeRelativeSubdir, "Subdir must be a safe relative path without '..'.")
    .optional(),
  autoPush: z.boolean().optional(),
  cacheDir: z.string().trim().min(1).max(1000).refine((v) => !/[\0\r\n]/.test(v), "Invalid cache directory.").optional(),
});
export type GitProjectConfig = z.output<typeof GitProjectConfigSchema>;

export const RemoteProjectConfigSchema = z.strictObject({
  id: ProjectIdSchema,
  name: ProjectNameSchema,
  type: z.literal("remote"),
  url: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine(isSafeHttpUrl, "Remote URL must be a valid http:// or https:// URL."),
  remoteProject: ProjectIdSchema.optional(),
  token: z.string().min(1).max(500).optional(),
  tokenEnv: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(ENV_VAR_PATTERN, "Environment variable name must match ^[A-Z_][A-Z0-9_]*$.")
    .optional(),
});
export type RemoteProjectConfig = z.output<typeof RemoteProjectConfigSchema>;

export const ProjectConfigSchema = z.discriminatedUnion("type", [
  LocalProjectConfigSchema,
  GitProjectConfigSchema,
  RemoteProjectConfigSchema,
]);
export type ProjectConfig = z.output<typeof ProjectConfigSchema>;

export const WorkspaceConfigSchema = z
  .strictObject({
    defaultProject: ProjectIdSchema.optional(),
    projects: z.array(ProjectConfigSchema).max(PROJECTS_MAX_COUNT),
  })
  .superRefine((config, context) => {
    const seen = new Set<string>();
    config.projects.forEach((project, idx) => {
      if (seen.has(project.id)) {
        context.addIssue({
          code: "custom",
          path: ["projects", idx, "id"],
          message: `Duplicate project id "${project.id}".`,
        });
      }
      seen.add(project.id);
    });
    if (config.defaultProject !== undefined && !seen.has(config.defaultProject)) {
      context.addIssue({
        code: "custom",
        path: ["defaultProject"],
        message: `defaultProject "${config.defaultProject}" does not match any configured project.`,
      });
    }
  });
export type WorkspaceConfig = z.output<typeof WorkspaceConfigSchema>;

export function parseProjectId(input: unknown): Result<ProjectId> {
  return parseWith(ProjectIdSchema, input, "Invalid project id.");
}

export function parseProjectConfig(input: unknown): Result<ProjectConfig> {
  return parseWith(ProjectConfigSchema, input, "Invalid project configuration.");
}

export function parseWorkspaceConfig(input: unknown): Result<WorkspaceConfig> {
  return parseWith(WorkspaceConfigSchema, input, "Invalid workspace configuration.");
}

function parseWith<T>(schema: z.ZodType<T>, input: unknown, message: string): Result<T> {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    return ok(parsed.data);
  }
  const issues: ValidationIssue[] = parsed.error.issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
  return err(validationError(message, issues));
}
