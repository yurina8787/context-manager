---
name: install-context-atlas
description: "Install and configure context-manager (Context Atlas) on a new machine or T3 Code environment: build the package, register the stdio MCP server via t3_mcp_server_update, install global skills, and verify auto-started viewer and Preview integration."
---

# Install Context Atlas (`context-manager`)

Follow these steps in order to set up `context-manager` cleanly on a new machine or T3 Code environment. Every step is idempotent.

## 1. Locate or clone the repository and verify Node >=24

1. Check Node version and absolute binary path:
   - Linux / macOS:
     ```sh
     which node && node -v
     ```
   - Windows (PowerShell):
     ```powershell
     (Get-Command node).Source; node -v
     ```
   - Node v24 or newer is required. Record the absolute binary path (`<NODE_BIN>`, e.g. `/home/<user>/.nvm/versions/node/v26.x.x/bin/node` on Linux/macOS or `C:\Program Files\nodejs\node.exe` on Windows) so T3 Code launches the right runtime even outside a login shell.
2. Locate the local checkout of `context-manager` (`<REPO_DIR>`). If it is not cloned yet, ask the user for a target directory or clone it into their standard workspace (for example `git clone https://github.com/yurina8787/context-manager.git <REPO_DIR>`).

## 2. Install dependencies, verify, and build

Run inside `<REPO_DIR>`:

```sh
npm install
npm run check
```

Confirm all four gates exit `0`: `tsc --noEmit`, `check:boundaries`, `vitest run`, and `tsc -p tsconfig.build.json`.

## 3. Install global skills (`context-atlas` and `install-context-atlas`)

Run inside `<REPO_DIR>`:

```sh
npm run install:skills
```

This copies or links `skills/context-atlas` and `skills/install-context-atlas` into `~/.agents/skills/` and links them into any detected agent skill directories (`~/.claude/skills`, `~/.codex/skills`, and `~/.t3/userdata/providers/antigravity/*/config/skills`). On Linux/macOS it creates symbolic links; on Windows it automatically creates NTFS directory junctions (no Administrator privileges or Developer Mode required). Pass `--copy` (`npm run install:skills -- --copy`) if the user prefers standalone copies in `~/.agents/skills/` instead of links to `<REPO_DIR>/skills`.

## 4. Register the MCP server in T3 Code

Call T3 Code's `t3_mcp_server_update` tool (never edit `settings.json` directly):

```json
{
  "name": "context-manager",
  "server": {
    "enabled": true,
    "command": "<NODE_BIN>",
    "args": ["<REPO_DIR>/dist/adapters/cli/main.js", "mcp"]
  }
}
```

- On Windows, pass native Windows paths (e.g. `"command": "C:\\Program Files\\nodejs\\node.exe"`, `"args": ["D:\\tools\\context-manager\\dist\\adapters\\cli\\main.js", "mcp"]`).
- Omitting `--dir` lets each project automatically use its own `./docs/context` directory (or `$CONTEXT_MANAGER_DIR` if set).
- If the user wants a single shared directory across all projects, append `"--dir", "<DOCS_DIR>"` to `args`.
- Read back with `t3_mcp_servers_read` to confirm the entry is enabled.

## 5. End-to-end smoke verification

Verify the exact registered command over stdio without leaving any server running:

- Linux / macOS:
  ```sh
  "<NODE_BIN>" --input-type=module -e '
  import { Client } from "@modelcontextprotocol/sdk/client/index.js";
  import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["<REPO_DIR>/dist/adapters/cli/main.js", "mcp", "--dir", "<REPO_DIR>/docs/context"],
  });
  const client = new Client({ name: "install-verify", version: "1.0.0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  const atlas = JSON.parse((await client.callTool({ name: "context_get_atlas", arguments: {} })).content[0].text);
  const health = await fetch(new URL("/api/health", atlas.viewer.url));
  await client.close();
  console.log(JSON.stringify({ tools: tools.length, docs: atlas.documents.length, port: atlas.viewer.port, health: health.status }));
  '
  ```
- Windows (PowerShell, run inside `<REPO_DIR>`):
  ```powershell
  & "<NODE_BIN>" --input-type=module -e '
  import { Client } from "@modelcontextprotocol/sdk/client/index.js";
  import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["<REPO_DIR>\\dist\\adapters\\cli\\main.js", "mcp", "--dir", "<REPO_DIR>\\docs\\context"],
  });
  const client = new Client({ name: "install-verify", version: "1.0.0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  const atlas = JSON.parse((await client.callTool({ name: "context_get_atlas", arguments: {} })).content[0].text);
  const health = await fetch(new URL("/api/health", atlas.viewer.url));
  await client.close();
  console.log(JSON.stringify({ tools: tools.length, docs: atlas.documents.length, port: atlas.viewer.port, health: health.status }));
  '
  ```

Expected: `tools: 8` (or >= 6), `health: 200`, and a valid `port`.

## 6. Initialize a project (optional)

If the user's current project does not have `./docs/context` yet, run:

- Linux / macOS:
  ```sh
  "<NODE_BIN>" "<REPO_DIR>/dist/adapters/cli/main.js" init --dir ./docs/context
  ```
- Windows (PowerShell):
  ```powershell
  & "<NODE_BIN>" "<REPO_DIR>\dist\adapters\cli\main.js" init --dir ./docs/context
  ```

Tell the user to start a new thread (or restart the agent session) so T3 Code loads the new MCP server and global skills. Once loaded, asking "Context Atlas をパネルで開いて" or invoking `$context-atlas` opens the viewer automatically with no manual `serve` command.
