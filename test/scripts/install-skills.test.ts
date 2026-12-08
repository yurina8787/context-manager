import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../support/temp-dir.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(REPO_ROOT, "scripts/install-skills.mjs");

function runInstaller(args: readonly string[]) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

describe("install-skills.mjs", () => {
  it("installs bundled skills across detected agent directories and is idempotent on re-run", () => {
    const fakeHome = makeTempDir("cm-skills-home-");
    const claudeSkills = path.join(fakeHome, ".claude", "skills");
    const codexSkills = path.join(fakeHome, ".codex", "skills");
    const agySkills = path.join(fakeHome, ".t3", "userdata", "providers", "antigravity", "profile-1", "config", "skills");
    mkdirSync(claudeSkills, { recursive: true });
    mkdirSync(codexSkills, { recursive: true });
    mkdirSync(agySkills, { recursive: true });

    const first = runInstaller(["--home", fakeHome]);
    expect(first.status).toBe(0);
    expect(first.stderr).toBe("");
    expect(first.stdout).toContain("Installed 2 skill(s)");

    const expectedVerb = process.platform === "win32" ? "junction " : "link ";
    expect(first.stdout).toContain(expectedVerb);

    for (const skill of ["context-atlas", "install-context-atlas"]) {
      const canonical = path.join(fakeHome, ".agents", "skills", skill);
      expect(lstatSync(canonical).isSymbolicLink()).toBe(true);
      expect(readFileSync(path.join(canonical, "SKILL.md"), "utf8")).toContain(`name: ${skill}`);

      for (const dir of [claudeSkills, codexSkills, agySkills]) {
        const linked = path.join(dir, skill);
        expect(lstatSync(linked).isSymbolicLink()).toBe(true);
        expect(readFileSync(path.join(linked, "SKILL.md"), "utf8")).toContain(`name: ${skill}`);
      }
    }

    // Re-running must replace links safely without touching source files in the repository.
    const second = runInstaller(["--home", fakeHome]);
    expect(second.status).toBe(0);
    expect(existsSync(path.join(REPO_ROOT, "skills", "context-atlas", "SKILL.md"))).toBe(true);
    expect(existsSync(path.join(REPO_ROOT, "skills", "install-context-atlas", "SKILL.md"))).toBe(true);
  });

  it("supports --copy and --dry-run without modifying files on dry-run", () => {
    const fakeHome = makeTempDir("cm-skills-copy-");
    const claudeSkills = path.join(fakeHome, ".claude", "skills");
    mkdirSync(claudeSkills, { recursive: true });

    const dry = runInstaller(["--home", fakeHome, "--copy", "--dry-run"]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("[dry-run] copy ");
    expect(existsSync(path.join(fakeHome, ".agents", "skills"))).toBe(false);

    const copied = runInstaller(["--home", fakeHome, "--copy"]);
    expect(copied.status).toBe(0);
    const canonical = path.join(fakeHome, ".agents", "skills", "context-atlas");
    expect(lstatSync(canonical).isSymbolicLink()).toBe(false);
    expect(lstatSync(canonical).isDirectory()).toBe(true);
    expect(lstatSync(path.join(claudeSkills, "context-atlas")).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(claudeSkills, "context-atlas", "SKILL.md"), "utf8")).toContain("name: context-atlas");
  });
});
