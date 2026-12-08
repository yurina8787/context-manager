import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../support/temp-dir.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI_ENTRY = path.join(REPO_ROOT, "src/adapters/cli/main.ts");
const TSX_CLI = path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs");

interface CliResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runCli(args: readonly string[], options?: { readonly stdin?: string; readonly env?: NodeJS.ProcessEnv }): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [TSX_CLI, CLI_ENTRY, ...args],
      { cwd: REPO_ROOT, env: { ...process.env, ...options?.env }, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error !== null && typeof error.code !== "number") {
          reject(error);
          return;
        }
        resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
      },
    );
    if (options?.stdin !== undefined) {
      child.stdin?.end(options.stdin);
    }
  });
}

describe("CLI adapter", () => {
  it("initializes a directory once and keeps existing documents on re-run", async () => {
    const docsDir = path.join(makeTempDir("cm-cli-"), "docs");

    const first = await runCli(["init", "--dir", docsDir]);
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("getting-started.md");
    expect(existsSync(path.join(docsDir, "getting-started.md"))).toBe(true);

    const second = await runCli(["init", "--dir", docsDir]);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("already holds 1 document(s)");
  });

  it("upserts, lists, reads, renders T3 HTML, and deletes documents", async () => {
    const root = makeTempDir("cm-cli-");
    const docsDir = path.join(root, "docs");
    const outHtml = path.join(root, "out/view.html");

    const created = await runCli(
      ["upsert", "--dir", docsDir, "--input", "-", "--json"],
      {
        stdin: JSON.stringify({
          id: "cli-guide",
          title: "CLI guide",
          summary: "End-to-end CLI verification.",
          category: "guide",
          tags: ["CLI", "T3"],
          body: "## Usage\n\nRun `context-manager list`.",
        }),
      },
    );
    expect(created.code).toBe(0);
    expect(JSON.parse(created.stdout)).toMatchObject({
      change: "created",
      document: { id: "cli-guide", tags: ["cli", "t3"] },
    });

    const listed = await runCli(["list", "--dir", docsDir, "--query", "verification", "--json"]);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.stdout)).toMatchObject({
      total: 1,
      items: [{ id: "cli-guide", title: "CLI guide" }],
    });

    const fetched = await runCli(["get", "cli-guide", "--dir", docsDir]);
    expect(fetched.code).toBe(0);
    expect(fetched.stdout).toContain("id: cli-guide");
    expect(fetched.stdout).toContain("## Usage");

    const rendered = await runCli(["render-html", "--dir", docsDir, "--out", outHtml, "--selected", "cli-guide", "--json"]);
    expect(rendered.code).toBe(0);
    expect(JSON.parse(rendered.stdout)).toMatchObject({
      documentCount: 1,
      selectedId: "cli-guide",
      path: outHtml,
    });
    const html = readFileSync(outHtml, "utf8");
    expect(html).toContain("CLI guide");
    expect(html).toContain("data-cm-root");

    const deleted = await runCli(["delete", "cli-guide", "--dir", docsDir]);
    expect(deleted.code).toBe(0);
    expect(deleted.stdout).toContain("Deleted cli-guide");
    expect(existsSync(path.join(docsDir, "cli-guide.md"))).toBe(false);
  });

  it("returns exit code 2 for usage errors and exit code 1 for domain errors", async () => {
    const docsDir = makeTempDir("cm-cli-");

    const unknown = await runCli(["nope", "--dir", docsDir]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('Unknown command "nope"');

    const missing = await runCli(["get", "missing-doc", "--dir", docsDir]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("error[not_found]");

    const invalid = await runCli(["get", "../escape", "--dir", docsDir]);
    expect(invalid.code).toBe(1);
    expect(invalid.stderr).toContain("error[validation_error]");
  });

  it("surfaces warnings in CLI list (stderr for text, warnings array for --json) while still listing valid docs", async () => {
    const docsDir = makeTempDir("cm-cli-");
    const created = await runCli(["upsert", "--dir", docsDir, "--id", "good-doc", "--title", "Good doc"]);
    expect(created.code).toBe(0);
    writeFileSync(path.join(docsDir, "Bad_Name.md"), "# Bad name");
    writeFileSync(path.join(docsDir, "broken.md"), "missing frontmatter");

    const textList = await runCli(["list", "--dir", docsDir]);
    expect(textList.code).toBe(0);
    expect(textList.stdout).toContain("good-doc");
    expect(textList.stderr).toContain("warning[invalid_filename] Bad_Name.md");
    expect(textList.stderr).toContain("warning[invalid_document] broken.md");

    const jsonList = await runCli(["list", "--dir", docsDir, "--json"]);
    expect(jsonList.code).toBe(0);
    expect(jsonList.stderr).toBe("");
    expect(JSON.parse(jsonList.stdout)).toMatchObject({
      total: 1,
      items: [{ id: "good-doc", title: "Good doc" }],
      warnings: [
        { file: "Bad_Name.md", kind: "invalid_filename" },
        { file: "broken.md", kind: "invalid_document", issues: [{ path: "frontmatter" }] },
      ],
    });
  });

  it("starts the local viewer on an ephemeral port and shuts down cleanly on SIGTERM", async () => {
    const docsDir = makeTempDir("cm-cli-");
    const child = spawn(process.execPath, [TSX_CLI, CLI_ENTRY, "serve", "--dir", docsDir, "--port", "0"], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      const url = await new Promise<string>((resolve, reject) => {
        let output = "";
        let errors = "";
        const timer = setTimeout(() => reject(new Error(`Timed out starting viewer: ${output} ${errors}`)), 10_000);
        child.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString("utf8");
          const match = /Viewer running at (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output);
          if (match?.[1] !== undefined) {
            clearTimeout(timer);
            resolve(match[1]);
          }
        });
        child.stderr.on("data", (chunk: Buffer) => {
          errors += chunk.toString("utf8");
        });
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`Viewer exited early with code ${code}: ${errors}`));
        });
      });

      const health = await fetch(new URL("/api/health", url));
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ status: "ok" });

      const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        child.once("exit", (code, signal) => resolve({ code, signal }));
        child.kill("SIGTERM");
      });
      if (process.platform === "win32") {
        // On Windows, child.kill("SIGTERM") terminates the process via TerminateProcess rather than delivering a POSIX signal.
        expect(exit.signal === "SIGTERM" || exit.code === 0).toBe(true);
      } else {
        expect(exit.code).toBe(0);
      }
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
    }
  });
});
