import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectProjectForCwd,
  loadWorkspaceConfig,
  normalizeGitRepoKey,
  saveWorkspaceConfig,
} from "../../src/adapters/config/workspace-config.js";
import { type ProjectId, parseWorkspaceConfig } from "../../src/contracts/workspace-schemas.js";
import { makeTempDir } from "../support/temp-dir.js";

describe("workspace config schemas and adapter", () => {
  it("validates workspace config and rejects unsafe git URLs, branches, traversal subdirs, and duplicate IDs", () => {
    expect(
      parseWorkspaceConfig({
        defaultProject: "missing",
        projects: [{ id: "app", name: "App", type: "local", dir: "/tmp/app" }],
      }).ok,
    ).toBe(false);

    expect(
      parseWorkspaceConfig({
        projects: [
          { id: "dup", name: "One", type: "local", dir: "/tmp/one" },
          { id: "dup", name: "Two", type: "local", dir: "/tmp/two" },
        ],
      }).ok,
    ).toBe(false);

    expect(
      parseWorkspaceConfig({
        projects: [{ id: "bad-repo", name: "Bad", type: "git", repo: "--upload-pack=evil" }],
      }).ok,
    ).toBe(false);

    expect(
      parseWorkspaceConfig({
        projects: [{ id: "bad-subdir", name: "Bad", type: "git", repo: "https://github.com/a/b.git", subdir: "../etc" }],
      }).ok,
    ).toBe(false);

    expect(
      parseWorkspaceConfig({
        projects: [{ id: "bad-branch", name: "Bad", type: "git", repo: "https://github.com/a/b.git", branch: "-c" }],
      }).ok,
    ).toBe(false);
  });

  it("saves and reloads workspace config atomically and detects matching local & git projects for cwd", async () => {
    const root = makeTempDir();
    const configPath = path.join(root, "config.json");
    const localProjectRoot = path.join(root, "my-app");
    const localDocsDir = path.join(localProjectRoot, "docs", "context");
    const gitProjectDir = makeTempDir();

    execFileSync("git", ["init"], { cwd: gitProjectDir, stdio: "ignore" });
    execFileSync("git", ["remote", "add", "origin", "git@github.com:yurina8787/remote-specs.git"], {
      cwd: gitProjectDir,
      stdio: "ignore",
    });

    const config = {
      defaultProject: "my-app" as ProjectId,
      projects: [
        { id: "my-app" as ProjectId, name: "My App", type: "local" as const, dir: localDocsDir },
        {
          id: "remote-specs" as ProjectId,
          name: "Remote Specs",
          type: "git" as const,
          repo: "https://github.com/yurina8787/remote-specs.git",
          branch: "main",
          subdir: "docs/context",
        },
      ],
    };

    const saved = await saveWorkspaceConfig(config, configPath);
    expect(saved.ok).toBe(true);

    const loaded = await loadWorkspaceConfig(configPath);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok || loaded.value === null) return;
    expect(loaded.value.config.projects).toHaveLength(2);

    expect(normalizeGitRepoKey("git@github.com:Yurina8787/Remote-Specs.git")).toBe(
      normalizeGitRepoKey("https://github.com/yurina8787/remote-specs/"),
    );

    expect(await detectProjectForCwd(loaded.value.config, localProjectRoot)).toBe("my-app");
    expect(await detectProjectForCwd(loaded.value.config, gitProjectDir)).toBe("remote-specs");
    expect(await detectProjectForCwd(loaded.value.config, makeTempDir())).toBeUndefined();
  });
});
