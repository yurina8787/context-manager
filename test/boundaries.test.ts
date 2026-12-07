import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = path.resolve("scripts/check-boundaries.mjs");
const roots: string[] = [];

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "cm-boundaries-"));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}

function run(srcDir: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [script, srcDir], { encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("check-boundaries", () => {
  it("passes on the real source tree", () => {
    const result = run(path.resolve("src"));

    expect(result.output).toContain("Boundary check passed");
    expect(result.status).toBe(0);
  });

  it("passes a clean layered fixture", () => {
    const root = fixture({
      "domain/a.ts": 'export const a = 1;\n',
      "contracts/c.ts": 'import { z } from "zod";\nimport { a } from "../domain/a.js";\nexport const c = z.literal(a);\n',
      "app/s.ts": 'import type { c } from "../contracts/c.js";\nexport type S = typeof c;\n',
      "adapters/fs/r.ts": 'import { readFile } from "node:fs/promises";\nimport "../../app/s.js";\nexport { readFile };\n',
      "adapters/cli/main.ts": 'import { readFile } from "../fs/r.js";\nexport { readFile };\n',
    });

    expect(run(root).status).toBe(0);
  });

  it.each([
    ["domain importing node:*", { "domain/a.ts": 'import { readFile } from "node:fs";\n' }, "domain must not import Node built-ins"],
    ["domain importing a bare builtin", { "domain/a.ts": 'import path from "path";\n' }, "domain must not import Node built-ins"],
    ["domain importing a package", { "domain/a.ts": 'import { z } from "zod";\n' }, 'third-party package "zod"'],
    [
      "domain importing app",
      { "domain/a.ts": 'import { s } from "../app/s.js";\n', "app/s.ts": "export const s = 1;\n" },
      "domain must not depend on app",
    ],
    [
      "domain importing contracts dynamically",
      { "domain/a.ts": 'export const load = () => import("../contracts/c.js");\n', "contracts/c.ts": "export {};\n" },
      "domain must not depend on contracts",
    ],
    ["contracts importing node:*", { "contracts/c.ts": 'import os from "node:os";\n' }, "contracts must not import Node built-ins"],
    [
      "contracts importing adapters",
      { "contracts/c.ts": 'import "../adapters/fs/r.js";\n', "adapters/fs/r.ts": "export {};\n" },
      "contracts must not depend on adapters",
    ],
    ["app importing node:*", { "app/s.ts": 'import { randomUUID } from "node:crypto";\n' }, "app must not import Node built-ins"],
    [
      "app importing adapters",
      { "app/s.ts": 'export { r } from "../adapters/fs/r.js";\n', "adapters/fs/r.ts": "export const r = 1;\n" },
      "app must not depend on adapters",
    ],
    [
      "adapter importing another adapter",
      {
        "adapters/http/h.ts": 'import {\n  r,\n} from "../fs/r.js";\nexport { r };\n',
        "adapters/fs/r.ts": "export const r = 1;\n",
      },
      'adapter "http" must not import adapter "fs"',
    ],
    [
      "http adapter bypassing app to import domain markdown renderer",
      {
        "adapters/http/h.ts": 'import { m } from "../../domain/markdown.js";\nexport { m };\n',
        "domain/markdown.ts": "export const m = 1;\n",
      },
      'adapter "http" must go through app instead of importing domain/markdown.ts directly',
    ],
    [
      "http adapter bypassing app to import domain t3-html-renderer",
      {
        "adapters/http/h.ts": 'import { r } from "../../domain/t3-html-renderer.js";\nexport { r };\n',
        "domain/t3-html-renderer.ts": "export const r = 1;\n",
      },
      'adapter "http" must go through app instead of importing domain/t3-html-renderer.ts directly',
    ],
    [
      "http adapter bypassing app to import domain graph",
      {
        "adapters/http/h.ts": 'import { g } from "../../domain/graph.js";\nexport { g };\n',
        "domain/graph.ts": "export const g = 1;\n",
      },
      'adapter "http" must go through app instead of importing domain/graph.ts directly',
    ],
    ["unresolvable relative import", { "domain/a.ts": 'import "./missing.js";\n' }, "cannot resolve relative import"],
    ["file outside the layers", { "misc/x.ts": "export {};\n" }, "outside the known layers"],
  ])("fails on %s", (_name, files, message) => {
    const result = run(fixture(files));

    expect(result.status).toBe(1);
    expect(result.output).toContain(message);
  });

  it("fails on circular imports and prints the cycle", () => {
    const root = fixture({
      "domain/a.ts": 'import { b } from "./b.js";\nexport const a = b;\n',
      "domain/b.ts": 'import type { c } from "./c.js";\nexport const b = 1 as c;\n',
      "domain/c.ts": 'import { a } from "./a.js";\nexport type c = typeof a;\n',
    });

    const result = run(root);

    expect(result.status).toBe(1);
    expect(result.output).toMatch(/circular import: .*domain\/a\.ts -> .*domain\/b\.ts -> .*domain\/c\.ts -> .*domain\/a\.ts/);
  });
});
