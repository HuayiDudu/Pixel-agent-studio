# Pixel Agent Studio (PAS)

English | [简体中文](README.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.18-339933)](package.json)
[![DSH plugin](https://img.shields.io/badge/DSH-plugin-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)
[![MCP tools](https://img.shields.io/badge/MCP-21%20tools-6E56CF)](plugins/pas-mcp/package.json)

A local pixel-art studio built for AI agents: **a headless in-memory core + an MCP tool surface + an optional web canvas + a DeepSeek Harness plugin**. Agents draw with deterministic commands; humans watch, take over, edit and undo on the same document.

> The artwork lives only in the core process memory and is lost when the process exits. The only way to keep it is to call `export_png` with an output directory.

## Contents

- [Features](#features)
- [Quick start](#quick-start)
- [Install as a DSH plugin](#install-as-a-dsh-plugin)
- [Bundled skill](#bundled-skill)
- [Data and export](#data-and-export)
- [Security](#security)
- [Known limitations](#known-limitations)
- [Contributing and license](#contributing-and-license)

## Features

**21 `mcp__pixel__*` tools** covering the whole flow, from creating a canvas to exporting it:

| Area | Tools |
| --- | --- |
| Capabilities and documents | `get_capabilities`, `create_document`, `close_document` |
| Observation | `get_observation`, `get_events` |
| Edit control and planning | `acquire_edit_control`, `release_edit_control`, `update_plan`, `cancel_task` |
| Drawing | `draw`, `fill_region`, `set_selection`, `move_selection` |
| Structure | `manage_layers`, `manage_palette`, `replace_colors`, `manage_semantic_nodes` |
| History and files | `undo`, `redo`, `import_png`, `export_png` |

**Deterministic**: integer pixel math, fixed traversal order and a dual FNV-1a hash — the same command sequence always produces the same pixels.

**Single writer**: the agent and the user edit in turn; an edit-lease prevents concurrent writes from corrupting the document.

**Human in the loop**: the web canvas and the agent share one in-memory document, so you can take over, edit and undo at any time.

**Bundled skill**: the `pixel-art` skill ships with the plugin, so an agent can draw without reading the parameter tables of 21 tools first.

**No background disk writes**: the only files on disk are the local access token and the DSH connection config — no project files, caches or logs.

## Quick start

Requirements: **Node.js ≥ 22.18** (24 recommended with DSH Desktop) and pnpm.

```bash
pnpm install    # install dependencies and generate the local connection config
pnpm start      # start the core: MCP + web canvas
```

The startup log prints:

```
MCP:     http://127.0.0.1:38127/mcp
Web:     http://127.0.0.1:38127/?token=…
Token:   %LOCALAPPDATA%\PixelAgentStudio\.pas-token
Docs:    memory only; use export_png(directory) to keep a PNG
```

Open the web address to see the canvas (a fresh 64×64 document is created on each start; closing the browser does not stop the core).

- Generate the connection config without starting the core: `pnpm setup`.
- Change port or data directory: `pnpm start -- --port 38200 --data-dir <dir>`. The plugin side syncs automatically, but **a running DSH must be restarted** to read the new config.
- If the platform config directory is not writable (sandboxes), point it into the workspace: `pnpm start -- --data-dir ./.pas-data`.

## Install as a DSH plugin

`plugins/pas-mcp/` is a standard DSH bundle: its `package.json` declares `dsh.bundle.patch`, and the patch inserts the MCP client plus the bundled skill provider.

1. `pnpm install` and `pnpm start` already aligned `plugins/pas-mcp/cordis.patch.yml` with the core's address and token.
2. In DSH, open **Plugins → Add plugin** and pick this repository's `plugins/pas-mcp/` directory (or use `plugin_manager`'s `install_bundle` with that directory's absolute path).
3. In a new session, confirm the 21 `mcp__pixel__*` tools appear; `pixel` also shows up as an MCP resource server, and `pixel-art` should appear in the skill catalog.
4. Afterwards only `pnpm start` is needed; the plugin reconnects even if the core starts later.

**Marketplace**: the bundle is registered in the [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) entry format, pointing at the `plugins/pas-mcp/` subdirectory of this repository. Once listed, search `pixel art` under **Plugins → Discover** in dsh-market. Until then, use the source install above.

## Bundled skill

The `pixel-art` skill covers four things: what this plugin is, the seven-step drawing workflow, pixel-art craft plus tool pitfalls, and how to handle the 14 error codes. It registers into the DSH skill catalog with the plugin, loads on demand when the model draws, and can also be invoked explicitly with `/pixel-art`.

The body lives in [`plugins/pas-mcp/skills/pixel-art/SKILL.md`](plugins/pas-mcp/skills/pixel-art/SKILL.md).

## Data and export

| Item | Location | Notes |
| --- | --- | --- |
| Local token | `<dataDir>/.pas-token` | Generated on first start, mode `0600`; `PAS_TOKEN` overrides it temporarily |
| DSH connection config | `plugins/pas-mcp/cordis.patch.yml` | Contains the token and is rewritten by `pnpm install/setup/start`; do not commit local edits |
| Exported PNGs | **The directory you pass in** | `export_png` requires `directory`; absolute paths are used as-is, relative paths resolve against the core's cwd |
| Imported PNGs | Memory only | Web uploads go straight into memory; `import_png` accepts only resource URIs cached by this core |
| Documents, layers, plans | Process memory only | No snapshots, no logs, no recovery |

- Typical call: `export_png({ documentId, directory: "<absolute path of the agent workspace>" })`, which returns a `resourceUri` and a byte count; the file is named `<documentId>-rev<revision>-<timestamp>.png` and written atomically.
- The export directory is chosen by the agent or the user — it is an **explicitly granted write capability**. Keep the agent inside its own workspace.
- For per-layer assets, project one layer at a time with `get_observation` and its `layerIds` option; each layer becomes a PNG with alpha.

## Security

- The core binds loopback only (`127.0.0.1` / `localhost` / `::1`); there is no remote access.
- `/mcp` and `/api/*` require a bearer token; the web page receives its token from the server, so users never copy it by hand.
- The web page sends the token in an `X-PAS-Token` header so it never lands in the address bar; static file paths are protected against traversal.
- The token lives in the user config directory (`0600`); the copy in the connection config stays in the workspace, and the repository scans for accidental commits.

## Known limitations

| Item | Status | Notes |
| --- | --- | --- |
| Document persistence | None | Closing the process loses the artwork; keep it with `export_png` |
| Plans, tasks, idempotency table | In-process only | Cleared on restart |
| `import_png` | Resource URIs from the core cache only | Use the web upload for external PNGs |
| `cancel_task` | `rollback-current` returns `INVALID_ARGUMENT` | Commits are synchronous and atomic, so there is no in-flight command to roll back |
| Plugin distribution | Install from the repository directory | Not published to npm; a local `pnpm setup` and `pnpm start` are still required |

## Contributing and license

Issues and pull requests are welcome. When changing the tool contract, update the README, the bundled skill and the tool snapshots together.

Released under the [MIT License](LICENSE).
