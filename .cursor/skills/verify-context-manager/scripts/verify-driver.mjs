#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "../../../..");
const CLI_DIST = path.join(REPO_ROOT, "dist/adapters/cli/main.js");
const SEED_DIR = path.join(REPO_ROOT, "docs/context");
const ARTIFACTS_ROOT = path.join(REPO_ROOT, ".verify-artifacts");
const CHROME_CANDIDATES = [process.env.CHROME_BIN, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean);

function statePathFor(runId) {
  return path.join(tmpdir(), `cm-verify-${runId}.state.json`);
}

function artifactsDirFor(runId) {
  return path.join(ARTIFACTS_ROOT, runId);
}

function readState(runId) {
  const file = statePathFor(runId);
  if (!existsSync(file)) {
    throw new Error(`No verification state found for run "${runId}" (${file}). Run "launch" first.`);
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function newestMtimeMs(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, newestMtimeMs(full));
    } else {
      newest = Math.max(newest, statSync(full).mtimeMs);
    }
  }
  return newest;
}

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { flags, positionals };
}

function requireRunId(flags) {
  if (typeof flags["run-id"] !== "string" || !/^[A-Za-z0-9._-]+$/.test(flags["run-id"])) {
    throw new Error('Provide a valid --run-id <id> (alphanumeric, ".", "_", "-").');
  }
  return flags["run-id"];
}

async function waitFor(fn, timeoutMs, intervalMs = 80) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw lastError ?? new Error(`Timed out after ${timeoutMs}ms`);
}

async function cmdLaunch(flags) {
  if (!existsSync(CLI_DIST)) {
    throw new Error(`Build artifact missing at ${CLI_DIST}. Run "npm run build" first.`);
  }
  const runId = typeof flags["run-id"] === "string" ? flags["run-id"] : `run-${Date.now()}-${randomBytes(3).toString("hex")}`;
  if (existsSync(statePathFor(runId))) {
    throw new Error(`Run "${runId}" already has a state file. Choose a new --run-id or run cleanup first.`);
  }
  const dataDir = path.join(tmpdir(), `cm-verify-${runId}`);
  const serverLog = path.join(tmpdir(), `cm-verify-${runId}.server.log`);
  const artifactsDir = artifactsDirFor(runId);
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(artifactsDir, { recursive: true });

  const seedOption = typeof flags.seed === "string" ? flags.seed : SEED_DIR;
  let seededFiles = 0;
  if (seedOption !== "empty") {
    const resolvedSeed = path.resolve(seedOption);
    if (!existsSync(resolvedSeed)) {
      throw new Error(`Seed directory not found: ${resolvedSeed}`);
    }
    for (const entry of readdirSync(resolvedSeed, { withFileTypes: true })) {
      if (!entry.isDirectory() && entry.name.endsWith(".md")) {
        copyFileSync(path.join(resolvedSeed, entry.name), path.join(dataDir, entry.name));
        seededFiles += 1;
      }
    }
  }

  const logFd = openSync(serverLog, "w");
  const child = spawn(process.execPath, [CLI_DIST, "serve", "--dir", dataDir, "--port", "0"], {
    cwd: REPO_ROOT,
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
  child.unref();
  closeSync(logFd);

  let url;
  let port;
  try {
    const started = await waitFor(() => {
      if (!isPidAlive(child.pid)) {
        const logText = existsSync(serverLog) ? readFileSync(serverLog, "utf8") : "";
        throw new Error(`Viewer process exited early:\n${logText}`);
      }
      const logText = readFileSync(serverLog, "utf8");
      const match = /Viewer running at (http:\/\/127\.0\.0\.1:(\d+)\/)/.exec(logText);
      return match ? { url: match[1], port: Number(match[2]) } : null;
    }, 10_000);
    url = started.url;
    port = started.port;

    await waitFor(async () => {
      const health = await fetch(new URL("/api/health", url));
      if (!health.ok) return false;
      const atlas = await fetch(new URL("/api/atlas", url));
      if (!atlas.ok) return false;
      const body = await atlas.json();
      return body.documents.length === seededFiles;
    }, 8_000);
  } catch (error) {
    if (child.pid && isPidAlive(child.pid)) {
      try {
        process.kill(child.pid, "SIGTERM");
      } catch {}
    }
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(serverLog, { force: true });
    throw error;
  }

  const state = {
    runId,
    pid: child.pid,
    port,
    url,
    dataDir,
    artifactsDir,
    serverLog,
    repoRoot: REPO_ROOT,
    seededFiles,
    distMtimeMs: statSync(CLI_DIST).mtimeMs,
    startedAt: new Date().toISOString(),
  };
  writeFileSync(statePathFor(runId), `${JSON.stringify(state, null, 2)}\n`, "utf8");
  process.stdout.write(`${JSON.stringify(state, null, 2)}\n`);
}

async function cmdDoctor(flags) {
  const runId = requireRunId(flags);
  const state = readState(runId);
  const checks = {
    pidAlive: isPidAlive(state.pid),
    dataDirExists: existsSync(state.dataDir),
    distFresh: existsSync(CLI_DIST) && statSync(CLI_DIST).mtimeMs >= newestMtimeMs(path.join(REPO_ROOT, "src")),
    healthOk: false,
    atlasOk: false,
    documentCount: 0,
    entityCount: 0,
    diagnosticsCount: 0,
  };

  if (checks.pidAlive) {
    try {
      const healthRes = await fetch(new URL("/api/health", state.url));
      const health = await healthRes.json();
      checks.healthOk = healthRes.status === 200 && health.status === "ok";
    } catch {}
    try {
      const atlasRes = await fetch(new URL("/api/atlas", state.url));
      const atlas = await atlasRes.json();
      checks.atlasOk = atlasRes.status === 200 && Array.isArray(atlas.documents);
      checks.documentCount = atlas.documents?.length ?? 0;
      checks.entityCount = atlas.atlas?.entities?.length ?? 0;
      checks.diagnosticsCount = atlas.atlas?.diagnostics?.length ?? 0;
    } catch {}
  }

  const ok = checks.pidAlive && checks.dataDirExists && checks.distFresh && checks.healthOk && checks.atlasOk;
  const report = { ok, runId, url: state.url, pid: state.pid, dataDir: state.dataDir, checks };
  mkdirSync(state.artifactsDir, { recursive: true });
  writeFileSync(path.join(state.artifactsDir, "doctor.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!ok) {
    process.exitCode = 1;
  }
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.consoleErrors = [];
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
          else entry.resolve(msg.result);
        }
      } else if (msg.method) {
        this.events.push(msg);
        if (msg.method === "Runtime.exceptionThrown") {
          this.consoleErrors.push(msg.params?.exceptionDetails?.text ?? "Uncaught exception");
        } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
          const text = (msg.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ");
          this.consoleErrors.push(text);
        }
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId;
    this.nextId += 1;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 15_000);
      this.pending.set(id, {
        method,
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    this.ws.close();
  }
}

async function evalJson(cdp, sessionId, expression) {
  const res = await cdp.send(
    "Runtime.evaluate",
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  if (res.exceptionDetails) {
    throw new Error(`Page eval error: ${res.exceptionDetails.text}`);
  }
  return res.result?.value;
}

async function getElementCenter(cdp, sessionId, selector) {
  const box = await evalJson(
    cdp,
    sessionId,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      if (typeof el.scrollIntoView === "function" && !el.closest("[data-atlas-stage]")) {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
    })()`,
  );
  if (!box || box.width === 0 || box.height === 0) {
    throw new Error(`Element not visible or missing for selector: ${selector}`);
  }
  return box;
}

async function captureDomSnapshot(cdp, sessionId) {
  return evalJson(
    cdp,
    sessionId,
    `(() => {
      const text = (sel) => {
        const el = document.querySelector(sel);
        return el ? el.textContent.trim() : null;
      };
      const isVisible = (el) => {
        if (!el || el.hidden) return false;
        const st = getComputedStyle(el);
        return st.display !== "none" && st.visibility !== "hidden" && el.getBoundingClientRect().height > 0;
      };
      const activeTab = document.querySelector('button[data-atlas-tab][aria-selected="true"]')?.getAttribute("data-atlas-tab") ?? null;
      const activeMode = document.querySelector('button[data-atlas-mode][aria-pressed="true"]')?.getAttribute("data-atlas-mode") ?? null;
      const hoveredNodes = Array.from(document.querySelectorAll("[data-atlas-entity].is-hovered")).map((el) => el.getAttribute("data-atlas-entity"));
      const neighborNodes = Array.from(document.querySelectorAll("[data-atlas-entity].is-neighbor")).map((el) => el.getAttribute("data-atlas-entity"));
      const dimmedNodes = Array.from(document.querySelectorAll("[data-atlas-entity].is-dimmed")).map((el) => el.getAttribute("data-atlas-entity"));
      const selectedNodes = Array.from(document.querySelectorAll("[data-atlas-entity].is-selected")).map((el) => el.getAttribute("data-atlas-entity"));
      const highlightedEdges = Array.from(document.querySelectorAll("[data-atlas-edge].is-highlighted")).map((el) => el.getAttribute("data-atlas-edge"));
      const dimmedEdges = Array.from(document.querySelectorAll("[data-atlas-edge].is-dimmed")).map((el) => el.getAttribute("data-atlas-edge"));
      const dockEl = document.querySelector("[data-atlas-hover-dock]");
      const erPanelEl = document.querySelector("[data-atlas-er-detail]");
      const sidebarEl = document.querySelector(".atlas-sidebar");
      const stageEl = document.querySelector("[data-atlas-stage]");
      const modalEl = document.querySelector("[data-atlas-modal]");
      const rawEl = document.querySelector("[data-atlas-raw-view]");
      const entityPositions = Object.fromEntries(
        Array.from(document.querySelectorAll("[data-atlas-entity]")).map((el) => [
          el.getAttribute("data-atlas-entity"),
          { left: el.style.left, top: el.style.top },
        ]),
      );
      return {
        url: location.href,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        title: document.title,
        liveStatus: text("[data-viewer-live]"),
        activeMode,
        activeTab,
        fitButtonLabel: text("[data-atlas-toggle-fit]"),
        stageTransform: stageEl ? stageEl.style.transform || "none" : null,
        detailTitle: text("[data-atlas-detail-title]"),
        detailPath: text("[data-atlas-detail-path]"),
        pinBadge: isVisible(document.querySelector("[data-atlas-pin-badge]")) ? text("[data-atlas-pin-badge]") : null,
        dockVisible: isVisible(dockEl),
        dockEntity: dockEl?.getAttribute("data-atlas-dock-entity") ?? dockEl?.querySelector(".atlas-dock-name")?.textContent.trim() ?? null,
        erPanelVisible: isVisible(erPanelEl),
        erPanelEntity: erPanelEl?.getAttribute("data-atlas-dock-entity") ?? erPanelEl?.querySelector(".atlas-dock-name")?.textContent.trim() ?? null,
        erPanelHeadings: erPanelEl ? Array.from(erPanelEl.querySelectorAll("th")).map((th) => th.textContent.trim()) : [],
        dockHeadings: dockEl ? Array.from(dockEl.querySelectorAll("th")).map((th) => th.textContent.trim()) : [],
        rawVisible: isVisible(rawEl),
        modalOpen: isVisible(modalEl),
        drawerOpen: document.querySelector("[data-atlas-root]")?.classList.contains("is-drawer-open") ?? false,
        sidebarRect: sidebarEl ? { x: Math.round(sidebarEl.getBoundingClientRect().x), width: Math.round(sidebarEl.getBoundingClientRect().width) } : null,
        diagSummary: text("[data-atlas-diag-summary]"),
        backlinksCount: text('[data-atlas-tab-count="backlinks"]'),
        diagnosticsCount: text('[data-atlas-tab-count="diagnostics"]'),
        warningAlert: text("[data-viewer-alert]"),
        hoveredNodes,
        neighborNodes,
        dimmedNodes,
        selectedNodes,
        highlightedEdges,
        dimmedEdges,
        entityPositions,
        visibleIndexItems: Array.from(document.querySelectorAll("[data-cm-item]")).filter((li) => !li.hidden).map((li) => li.getAttribute("data-cm-item")),
      };
    })()`,
  );
}

async function cmdBrowser(flags) {
  const runId = requireRunId(flags);
  const state = readState(runId);
  const chromeBin = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!chromeBin) {
    throw new Error("No headless Chrome/Chromium binary found (set CHROME_BIN or install google-chrome).");
  }
  const urlPath = typeof flags["url-path"] === "string" ? flags["url-path"] : "/";
  const viewportRaw = typeof flags.viewport === "string" ? flags.viewport : "1280x800";
  const [width, height] = viewportRaw.split("x").map(Number);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 320 || height < 400) {
    throw new Error(`Invalid --viewport "${viewportRaw}". Expected WxH (e.g. 500x868 or 1280x800).`);
  }
  const name = typeof flags.name === "string" ? flags.name : "session";
  let steps = [];
  if (typeof flags["steps-file"] === "string") {
    steps = JSON.parse(readFileSync(path.resolve(flags["steps-file"]), "utf8"));
  } else if (typeof flags.steps === "string") {
    steps = JSON.parse(flags.steps);
  }
  if (!Array.isArray(steps)) {
    throw new Error("Steps must be a JSON array.");
  }

  const profileDir = mkdtempSync(path.join(tmpdir(), `cm-verify-chrome-${runId}-`));
  const chrome = spawn(
    chromeBin,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let cdp;
  const results = [];
  try {
    const browserWsUrl = await new Promise((resolve, reject) => {
      let stderr = "";
      const timer = setTimeout(() => reject(new Error(`Chrome startup timed out:\n${stderr}`)), 12_000);
      chrome.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
        const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      chrome.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome exited early (${code}):\n${stderr}`));
      });
    });

    const ws = new WebSocket(browserWsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    cdp = new CdpClient(ws);

    const targetUrl = new URL(urlPath, state.url).href;
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send(
      "Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor: 1, mobile: false },
      sessionId,
    );
    await cdp.send("Page.navigate", { url: targetUrl }, sessionId);
    await waitFor(
      () => evalJson(cdp, sessionId, 'document.readyState === "complete" && Boolean(document.querySelector("[data-atlas-root]"))'),
      10_000,
    );
    await new Promise((r) => setTimeout(r, 150));

    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      const tag = step.label ?? `step-${i + 1}-${step.action}`;
      if (step.action === "wait") {
        if (step.selector) {
          await waitFor(
            () => evalJson(cdp, sessionId, `Boolean(document.querySelector(${JSON.stringify(step.selector)}))`),
            step.timeoutMs ?? 5_000,
          );
        } else {
          await new Promise((r) => setTimeout(r, step.ms ?? 200));
        }
        results.push({ step: tag, action: "wait", ok: true });
      } else if (step.action === "hover") {
        const box = await getElementCenter(cdp, sessionId, step.selector);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y }, sessionId);
        await new Promise((r) => setTimeout(r, 120));
        results.push({ step: tag, action: "hover", selector: step.selector, x: Math.round(box.x), y: Math.round(box.y), ok: true });
      } else if (step.action === "moveAway") {
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4 }, sessionId);
        await new Promise((r) => setTimeout(r, 120));
        results.push({ step: tag, action: "moveAway", ok: true });
      } else if (step.action === "click") {
        const box = await getElementCenter(cdp, sessionId, step.selector);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y }, sessionId);
        await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 }, sessionId);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 }, sessionId);
        await new Promise((r) => setTimeout(r, 150));
        results.push({ step: tag, action: "click", selector: step.selector, ok: true });
      } else if (step.action === "fill") {
        const okFill = await evalJson(
          cdp,
          sessionId,
          `(() => {
            const el = document.querySelector(${JSON.stringify(step.selector)});
            if (!el) return false;
            el.focus();
            el.value = ${JSON.stringify(String(step.value ?? ""))};
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          })()`,
        );
        if (!okFill) throw new Error(`Cannot fill missing selector: ${step.selector}`);
        await new Promise((r) => setTimeout(r, 120));
        results.push({ step: tag, action: "fill", selector: step.selector, ok: true });
      } else if (step.action === "drag") {
        const box = await getElementCenter(cdp, sessionId, step.selector);
        const dx = Number(step.dx ?? 40);
        const dy = Number(step.dy ?? 30);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y }, sessionId);
        await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 }, sessionId);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + dx / 2, y: box.y + dy / 2, buttons: 1 }, sessionId);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + dx, y: box.y + dy, buttons: 1 }, sessionId);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x + dx, y: box.y + dy, button: "left", clickCount: 1 }, sessionId);
        await new Promise((r) => setTimeout(r, 120));
        results.push({ step: tag, action: "drag", selector: step.selector, dx, dy, ok: true });
      } else if (step.action === "snapshot") {
        const snap = await captureDomSnapshot(cdp, sessionId);
        const outFile = path.join(state.artifactsDir, `${name}-${tag}.json`);
        writeFileSync(outFile, `${JSON.stringify(snap, null, 2)}\n`, "utf8");
        results.push({ step: tag, action: "snapshot", file: outFile, snapshot: snap });
      } else if (step.action === "screenshot") {
        const { data } = await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId);
        const outFile = path.join(state.artifactsDir, `${name}-${tag}.png`);
        writeFileSync(outFile, Buffer.from(data, "base64"));
        results.push({ step: tag, action: "screenshot", file: outFile, bytes: Buffer.byteLength(data, "base64") });
      } else {
        throw new Error(`Unknown browser action: ${step.action}`);
      }
    }

    const summary = {
      ok: cdp.consoleErrors.length === 0,
      runId,
      name,
      targetUrl,
      viewport: { width, height },
      consoleErrors: cdp.consoleErrors,
      results,
    };
    const transcriptFile = path.join(state.artifactsDir, `${name}-transcript.json`);
    writeFileSync(transcriptFile, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
    process.stdout.write(`${JSON.stringify({ ...summary, transcriptFile }, null, 2)}\n`);
    if (!summary.ok) {
      process.exitCode = 1;
    }
  } finally {
    if (cdp) {
      try {
        cdp.close();
      } catch {}
    }
    if (chrome.pid && isPidAlive(chrome.pid)) {
      try {
        process.kill(chrome.pid, "SIGTERM");
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
      if (isPidAlive(chrome.pid)) {
        try {
          process.kill(chrome.pid, "SIGKILL");
        } catch {}
      }
    }
    rmSync(profileDir, { recursive: true, force: true });
  }
}

async function cmdCli(flags, positionals) {
  const runId = requireRunId(flags);
  const state = readState(runId);
  const name = typeof flags.name === "string" ? flags.name : "cli";
  const args = [...positionals];
  if (!args.includes("--dir")) {
    args.push("--dir", state.dataDir);
  }
  const output = await new Promise((resolve, reject) => {
    execFile(process.execPath, [CLI_DIST, ...args], { cwd: REPO_ROOT, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") {
        reject(error);
        return;
      }
      resolve({
        command: [process.execPath, CLI_DIST, ...args].join(" "),
        exitCode: typeof error?.code === "number" ? error.code : 0,
        stdout,
        stderr,
      });
    });
  });
  const outFile = path.join(state.artifactsDir, `cli-${name}.json`);
  writeFileSync(outFile, `${JSON.stringify(output, null, 2)}\n`, "utf8");
  process.stdout.write(`${JSON.stringify({ ...output, artifactFile: outFile }, null, 2)}\n`);
}

async function cmdMcp(flags) {
  const runId = requireRunId(flags);
  const state = readState(runId);
  const name = typeof flags.name === "string" ? flags.name : "mcp-smoke";
  const entity = typeof flags.entity === "string" ? flags.entity : "ContextDocument";
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI_DIST, "mcp", "--dir", state.dataDir],
  });
  const client = new Client({ name: "verify-driver-mcp", version: "1.0.0" });
  await client.connect(transport);

  let report;
  try {
    const { tools } = await client.listTools();
    const listed = JSON.parse((await client.callTool({ name: "context_list_documents", arguments: {} })).content[0].text);
    const first = JSON.parse((await client.callTool({ name: "context_get_atlas", arguments: { selectedEntity: entity } })).content[0].text);
    const second = JSON.parse((await client.callTool({ name: "context_get_atlas", arguments: {} })).content[0].text);
    const healthRes = await fetch(new URL("/api/health", first.viewer.url));
    const viewerHtmlRes = await fetch(first.viewer.fullUrl);
    const viewerHtml = await viewerHtmlRes.text();
    const rendered = JSON.parse((await client.callTool({ name: "context_render_t3_view", arguments: {} })).content[0].text);
    const upserted = JSON.parse(
      (
        await client.callTool({
          name: "context_upsert_document",
          arguments: {
            id: "mcp-probe-spec",
            title: "MCP Probe Spec",
            category: "spec",
            status: "draft",
            summary: "Temporary probe document from verify-driver",
            tags: ["mcp", "verify"],
            body: "See [[architecture]].",
          },
        })
      ).content[0].text,
    );
    const fetched = JSON.parse((await client.callTool({ name: "context_get_document", arguments: { id: "mcp-probe-spec" } })).content[0].text);
    const deleted = JSON.parse((await client.callTool({ name: "context_delete_document", arguments: { id: "mcp-probe-spec" } })).content[0].text);

    await client.close();
    await new Promise((r) => setTimeout(r, 200));

    let closedAfterDisconnect = false;
    try {
      await fetch(new URL("/api/health", first.viewer.url));
    } catch {
      closedAfterDisconnect = true;
    }

    report = {
      ok:
        tools.length === 8 &&
        listed.total >= 0 &&
        (first.entities?.length ?? 0) >= 0 &&
        first.viewer?.port > 0 &&
        first.viewer.port === second.viewer?.port &&
        healthRes.status === 200 &&
        viewerHtml.includes("data-atlas-root") &&
        rendered.html.includes("<!doctype html>") &&
        upserted.change === "created" &&
        fetched.title === "MCP Probe Spec" &&
        deleted.id === "mcp-probe-spec" &&
        closedAfterDisconnect,
      tools: tools.map((t) => t.name),
      listedCount: listed.total,
      atlasEntityCount: first.entities?.length ?? 0,
      viewer: first.viewer,
      reusedSamePort: first.viewer?.port === second.viewer?.port,
      healthStatus: healthRes.status,
      viewerHtmlHasAtlasRoot: viewerHtml.includes("data-atlas-root"),
      renderedDocs: rendered.documentCount,
      renderedHtmlLength: rendered.html.length,
      upsertChange: upserted.change,
      fetchedTitle: fetched.title ?? null,
      deleteDeleted: deleted.id === "mcp-probe-spec",
      closedAfterDisconnect,
    };
  } finally {
    await client.close().catch(() => undefined);
  }

  const outFile = path.join(state.artifactsDir, `mcp-${name}.json`);
  writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  process.stdout.write(`${JSON.stringify({ ...report, artifactFile: outFile }, null, 2)}\n`);
  if (!report.ok) {
    process.exitCode = 1;
  }
}

async function cmdCleanup(flags) {
  const runId = requireRunId(flags);
  const stateFile = statePathFor(runId);
  const state = readState(runId);
  let stoppedPid = false;

  if (isPidAlive(state.pid)) {
    try {
      process.kill(state.pid, "SIGTERM");
    } catch {}
    try {
      await waitFor(() => !isPidAlive(state.pid), 3_000, 60);
      stoppedPid = true;
    } catch {
      try {
        process.kill(state.pid, "SIGKILL");
      } catch {}
      await new Promise((r) => setTimeout(r, 120));
      stoppedPid = !isPidAlive(state.pid);
    }
  } else {
    stoppedPid = true;
  }

  rmSync(state.dataDir, { recursive: true, force: true });
  rmSync(state.serverLog, { force: true });
  rmSync(stateFile, { force: true });

  const artifactFiles = existsSync(state.artifactsDir) ? readdirSync(state.artifactsDir).sort() : [];
  const report = {
    ok: stoppedPid && !existsSync(state.dataDir) && existsSync(state.artifactsDir),
    runId,
    stoppedPid: state.pid,
    processStillRunning: isPidAlive(state.pid),
    removedDataDir: !existsSync(state.dataDir),
    preservedArtifactsDir: state.artifactsDir,
    artifactCount: artifactFiles.length,
    artifactFiles,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.ok) {
    process.exitCode = 1;
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positionals } = parseFlags(rest);
  switch (command) {
    case "launch":
      await cmdLaunch(flags);
      break;
    case "doctor":
      await cmdDoctor(flags);
      break;
    case "browser":
      await cmdBrowser(flags);
      break;
    case "cli":
      await cmdCli(flags, positionals);
      break;
    case "mcp":
      await cmdMcp(flags);
      break;
    case "cleanup":
      await cmdCleanup(flags);
      break;
    default:
      process.stderr.write(
        "Usage: verify-driver.mjs <launch|doctor|browser|cli|mcp|cleanup> [options]\n",
      );
      process.exitCode = 2;
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
