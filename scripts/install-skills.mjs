#!/usr/bin/env node
// Installs bundled Agent Skills (skills/*) into ~/.agents/skills and links them into detected agent skill folders.
// Usage: node scripts/install-skills.mjs [--copy] [--dry-run] [--home <dir>]
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_SKILLS_DIR = path.join(REPO_ROOT, "skills");

function parseCliArgs(argv) {
  let copy = false;
  let dryRun = false;
  let homeDir = os.homedir();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--copy") {
      copy = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--home" && argv[i + 1] !== undefined) {
      homeDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "-h" || arg === "--help") {
      process.stdout.write("Usage: node scripts/install-skills.mjs [--copy] [--dry-run] [--home <dir>]\n");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { copy, dryRun, homeDir };
}

function listBundledSkills() {
  if (!existsSync(SOURCE_SKILLS_DIR)) {
    throw new Error(`Bundled skills directory not found: ${SOURCE_SKILLS_DIR}`);
  }
  return readdirSync(SOURCE_SKILLS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(SOURCE_SKILLS_DIR, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .sort();
}

function detectLinkTargets(homeDir) {
  const targets = [];
  for (const candidate of [path.join(homeDir, ".claude", "skills"), path.join(homeDir, ".codex", "skills")]) {
    if (existsSync(candidate)) {
      targets.push({ dir: candidate, relative: true });
    }
  }
  const antigravityProviders = path.join(homeDir, ".t3", "userdata", "providers", "antigravity");
  if (existsSync(antigravityProviders)) {
    for (const entry of readdirSync(antigravityProviders, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillsDir = path.join(antigravityProviders, entry.name, "config", "skills");
      if (existsSync(skillsDir)) {
        targets.push({ dir: skillsDir, relative: false });
      }
    }
  }
  return targets;
}

function removeIfExists(targetPath) {
  try {
    lstatSync(targetPath);
  } catch {
    return;
  }
  rmSync(targetPath, { recursive: true, force: true });
}

function planDirectoryLink(targetAbsPath, linkPath, { preferRelative, isWindows }) {
  if (isWindows) {
    // Windows directory junctions require an absolute target and work without Administrator / Developer Mode.
    return {
      action: `junction ${linkPath} -> ${targetAbsPath}`,
      create: () => symlinkSync(targetAbsPath, linkPath, "junction"),
    };
  }
  const linkTarget = preferRelative ? path.relative(path.dirname(linkPath), targetAbsPath) : targetAbsPath;
  return {
    action: `link ${linkPath} -> ${linkTarget}`,
    create: () => symlinkSync(linkTarget, linkPath),
  };
}

function main() {
  const { copy, dryRun, homeDir } = parseCliArgs(process.argv.slice(2));
  const isWindows = process.platform === "win32";
  const skills = listBundledSkills();
  const canonicalRoot = path.join(homeDir, ".agents", "skills");
  const linkTargets = detectLinkTargets(homeDir);
  const actions = [];

  if (!dryRun) {
    mkdirSync(canonicalRoot, { recursive: true });
  }

  for (const skill of skills) {
    const source = path.join(SOURCE_SKILLS_DIR, skill);
    const canonical = path.join(canonicalRoot, skill);
    if (copy) {
      actions.push(`copy ${source} -> ${canonical}`);
      if (!dryRun) {
        removeIfExists(canonical);
        cpSync(source, canonical, { recursive: true });
      }
    } else {
      const link = planDirectoryLink(source, canonical, { preferRelative: false, isWindows });
      actions.push(link.action);
      if (!dryRun) {
        removeIfExists(canonical);
        link.create();
      }
    }

    for (const target of linkTargets) {
      const linkPath = path.join(target.dir, skill);
      const link = planDirectoryLink(canonical, linkPath, { preferRelative: target.relative, isWindows });
      actions.push(link.action);
      if (!dryRun) {
        removeIfExists(linkPath);
        link.create();
      }
    }
  }

  for (const line of actions) {
    process.stdout.write(`${dryRun ? "[dry-run] " : ""}${line}\n`);
  }
  process.stdout.write(
    `${dryRun ? "[dry-run] " : ""}Installed ${skills.length} skill(s) (${skills.join(", ")}) for ${1 + linkTargets.length} location(s).\n`,
  );
  process.stdout.write(
    `Next: register MCP via t3_mcp_server_update with command="${process.execPath}" and args=["${path.join(REPO_ROOT, "dist/adapters/cli/main.js")}", "mcp"].\n`,
  );
}

main();
