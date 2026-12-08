#!/usr/bin/env node
// Enforces the Ports & Adapters import rules and rejects circular imports.
// Usage: node scripts/check-boundaries.mjs [srcDir]   (defaults to ./src)
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";

const srcDir = path.resolve(process.argv[2] ?? "src");
const builtins = new Set(builtinModules);

const IMPORT_FROM = /^[ \t]*(?:import|export)\s+(?:type\s+)?[\w*{}\s,$]+?\s+from\s+["']([^"']+)["']/gm;
const SIDE_EFFECT_IMPORT = /^[ \t]*import\s+["']([^"']+)["']/gm;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

function listSourceFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...listSourceFiles(full));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) {
      files.push(full);
    }
  }
  return files;
}

function specifiersOf(source) {
  const found = new Set();
  for (const pattern of [IMPORT_FROM, SIDE_EFFECT_IMPORT, DYNAMIC_IMPORT]) {
    for (const match of source.matchAll(pattern)) {
      found.add(match[1]);
    }
  }
  return [...found].sort();
}

function layerOf(file) {
  const parts = path.relative(srcDir, file).split(path.sep);
  if (parts[0] === "domain" || parts[0] === "contracts" || parts[0] === "app") {
    return { layer: parts[0], adapter: undefined };
  }
  if (parts[0] === "adapters" && parts.length > 2) {
    return { layer: "adapters", adapter: parts[1] };
  }
  return { layer: undefined, adapter: undefined };
}

function resolveRelative(from, specifier) {
  const base = path.resolve(path.dirname(from), specifier);
  const candidates = [base.replace(/\.js$/, ".ts"), `${base}.ts`, path.join(base, "index.ts"), base];
  return candidates.find((candidate) => candidate.endsWith(".ts") && existsSync(candidate));
}

function classify(from, specifier) {
  if (specifier.startsWith(".")) {
    const target = resolveRelative(from, specifier);
    return target === undefined ? { kind: "unresolved" } : { kind: "internal", target };
  }
  if (specifier.startsWith("node:") || builtins.has(specifier)) {
    return { kind: "builtin" };
  }
  const packageName = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
  return { kind: "package", packageName };
}

const RULES = {
  domain: { builtin: false, packages: [], layers: ["domain"] },
  contracts: { builtin: false, packages: ["zod"], layers: ["domain", "contracts"] },
  app: { builtin: false, packages: [], layers: ["domain", "contracts", "app"] },
  adapters: { builtin: true, packages: "*", layers: ["domain", "contracts", "app", "adapters"] },
};

const ADAPTER_FORBIDDEN_DOMAIN = {
  http: new Set(["markdown.ts", "t3-html-renderer.ts", "search.ts", "graph.ts"]),
  mcp: new Set(["markdown.ts", "t3-html-renderer.ts", "search.ts", "graph.ts"]),
};

function check() {
  if (!existsSync(srcDir)) {
    return { violations: [`Source directory not found: ${srcDir}`], files: 0, edges: 0 };
  }
  const files = listSourceFiles(srcDir);
  const violations = [];
  const graph = new Map();
  let edges = 0;
  const rel = (file) => path.relative(process.cwd(), file).replaceAll(path.sep, "/");

  for (const file of files) {
    const { layer, adapter } = layerOf(file);
    const targets = [];
    graph.set(file, targets);
    if (layer === undefined) {
      violations.push(`${rel(file)}: file is outside the known layers (domain, contracts, app, adapters/<name>)`);
      continue;
    }
    const rule = RULES[layer];
    for (const specifier of specifiersOf(readFileSync(file, "utf8"))) {
      const resolved = classify(file, specifier);
      const where = `${rel(file)} imports "${specifier}"`;
      if (resolved.kind === "unresolved") {
        violations.push(`${where}: cannot resolve relative import`);
        continue;
      }
      if (resolved.kind === "builtin") {
        if (!rule.builtin) violations.push(`${where}: ${layer} must not import Node built-ins`);
        continue;
      }
      if (resolved.kind === "package") {
        if (rule.packages !== "*" && !rule.packages.includes(resolved.packageName)) {
          violations.push(`${where}: ${layer} must not import third-party package "${resolved.packageName}"`);
        }
        continue;
      }
      edges += 1;
      targets.push(resolved.target);
      const target = layerOf(resolved.target);
      if (target.layer === undefined || !rule.layers.includes(target.layer)) {
        violations.push(`${where}: ${layer} must not depend on ${target.layer ?? "files outside the layers"}`);
      } else if (
        layer === "adapters" &&
        target.layer === "adapters" &&
        adapter !== "cli" &&
        target.adapter !== adapter
      ) {
        violations.push(`${where}: adapter "${adapter}" must not import adapter "${target.adapter}" (only cli composes adapters)`);
      } else if (layer === "adapters" && target.layer === "domain") {
        const forbidden = ADAPTER_FORBIDDEN_DOMAIN[adapter];
        const targetFile = path.basename(resolved.target);
        if (forbidden?.has(targetFile)) {
          violations.push(`${where}: adapter "${adapter}" must go through app instead of importing domain/${targetFile} directly`);
        }
      }
    }
  }

  for (const cycle of findCycles(graph)) {
    violations.push(`circular import: ${cycle.map(rel).join(" -> ")}`);
  }
  return { violations, files: files.length, edges };
}

function findCycles(graph) {
  const state = new Map();
  const stack = [];
  const cycles = [];
  const visit = (node) => {
    state.set(node, "active");
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (state.get(next) === "active") {
        cycles.push([...stack.slice(stack.indexOf(next)), next]);
      } else if (!state.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, "done");
  };
  for (const node of [...graph.keys()].sort()) {
    if (!state.has(node)) visit(node);
  }
  return cycles;
}

const result = check();
if (result.violations.length > 0) {
  console.error(`Boundary check failed with ${result.violations.length} violation(s):`);
  for (const violation of result.violations) console.error(`  - ${violation}`);
  process.exit(1);
}
console.log(`Boundary check passed: ${result.files} files, ${result.edges} internal imports, no cycles.`);
