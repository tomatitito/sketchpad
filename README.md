# Sketchpad

Sketchpad is a TypeScript monorepo for an Excalidraw-based standalone sketch app, a local HTTP server, shared filesystem storage helpers, and a global pi extension. It can be used either as a browser app launched from this checkout or as a pi `/sketch` integration that opens project-scoped sketches and can send exported PNGs back to the active agent session.

## Packages

- `apps/web` - Vite/React/Excalidraw web app.
- `packages/server` - local HTTP server and `sketchpad` CLI entrypoint.
- `packages/storage` - shared sketch path, metadata, scene, notes, and asset helpers.
- `packages/extension` - pi extension that registers `/sketch` commands and sketch tools.

## Requirements

- Node.js 24 or newer (the repository is configured with `pnpm@11.5.0`).
- `pnpm` via Corepack or a local install.
- pi, only if you want the global extension integration.

## Install from a clone

```bash
git clone <repo-url> sketchpad
cd sketchpad
pnpm install
pnpm build
```

`pnpm build` compiles the TypeScript packages and builds `apps/web/dist`, which the server serves for the standalone browser UI.

## Standalone usage

Start the local server and open the browser:

```bash
pnpm sketchpad
```

Useful options:

```bash
pnpm sketchpad --no-open                 # start/reuse the server without opening a browser
pnpm sketchpad --port 4388 --no-open     # choose a port
pnpm sketchpad --workspace /path/to/repo  # store sketches in /path/to/repo/.pi/sketches
pnpm sketchpad --help
```

Defaults:

- Host: `127.0.0.1`
- Port: `4377`
- App URL: `http://127.0.0.1:4377/`
- Without `--workspace`, sketches are stored globally under your home directory.

The standalone UI creates or opens the latest sketch automatically. Use the toolbar to rename, save, export PNG, and export SVG.

### Development standalone mode

For live web development, run the API server and Vite dev server in two terminals:

```bash
pnpm dev:server
pnpm dev
```

The Vite app runs on port `5173` and talks to `http://127.0.0.1:4377` by default. Override the API base with `VITE_SKETCHPAD_API_URL` if needed.

## Global pi extension installation

pi auto-discovers global extensions from `~/.pi/agent/extensions/*.ts` and `~/.pi/agent/extensions/*/index.ts`. Install Sketchpad as a global extension from this checkout with a symlink so the extension can still resolve the workspace packages and built web assets:

```bash
cd /path/to/sketchpad
pnpm install
pnpm build
mkdir -p ~/.pi/agent/extensions
ln -sfn "$PWD/packages/extension" ~/.pi/agent/extensions/sketchpad
```

Then start or reload pi:

```bash
pi
# inside pi, use /reload if pi was already running
```

After loading, the extension provides:

```text
/sketch                 open the app for the current pi workspace
/sketch new [title]     create and open a project sketch
/sketch open [id]       open an existing project sketch
/sketch latest          open the latest project sketch
/sketch list            list project sketches
/sketch send [id]       send a sketch PNG to the active agent session
/sketch help            show command usage
```

It also registers tools for the agent:

- `list_sketches`
- `read_sketch_metadata`
- `attach_sketch`

When opened through `/sketch`, the app stores sketches in the current pi workspace and shows **Save + Send to Agent** while the bridge token is valid. That button saves the scene, exports PNG/SVG assets, and sends the PNG plus notes/title context to pi.

For quick one-off testing without global installation, run pi with the extension entrypoint from this checkout:

```bash
pi -e ./packages/extension/src/index.ts
```

## Storage layout

Sketchpad stores sketches as plain files. Project-scoped sketches live under the workspace; standalone global sketches live under your home directory.

```text
<workspace>/.pi/sketches/
  latest.json
  <sketch-id>/
    metadata.json
    sketch.excalidraw
    sketch.png
    sketch.svg
    notes.md

~/.pi/sketchpad/sketches/
  latest.json
  <sketch-id>/
    metadata.json
    sketch.excalidraw
    sketch.png
    sketch.svg
    notes.md
```

File roles:

- `metadata.json` - id, title, created/updated timestamps, and optional workspace path.
- `sketch.excalidraw` - persisted Excalidraw scene JSON.
- `sketch.png` / `sketch.svg` - exported assets, written when you export or send.
- `notes.md` - optional notes text used when attaching/sending sketches.
- `latest.json` - latest sketch pointer for that storage root.

The server also writes its reusable standalone state to `~/.pi/sketchpad/server.json`.

## Development scripts

```bash
pnpm install        # install all workspace dependencies
pnpm dev            # start the Vite web app
pnpm dev:server     # run the local server entrypoint in watch mode, no browser
pnpm sketchpad      # run the standalone server/launcher from source
pnpm build          # build storage, server, extension, and web app
pnpm typecheck      # TypeScript project-reference check
pnpm lint           # currently aliases the TypeScript check
pnpm format         # format the repository with Prettier
pnpm format:check   # verify Prettier formatting
```

Package-scoped examples:

```bash
pnpm --filter @sketchpad/web build
pnpm --filter @sketchpad/server start --no-open
pnpm --filter @sketchpad/extension typecheck
```

## Troubleshooting

- **`Unknown argument: --` from a pnpm script**: pass script arguments directly, for example `pnpm sketchpad --no-open`, not `pnpm sketchpad -- --no-open`.
- **Browser opens but the full UI is missing**: run `pnpm build` so `apps/web/dist` exists. Without built assets, the server only returns a fallback page.
- **Port 4377 is already in use**: choose another port with `pnpm sketchpad --port <port>` or set `SKETCHPAD_PORT=<port>`.
- **Sketches are not where expected**: standalone mode without `--workspace` uses `~/.pi/sketchpad/sketches`; pi `/sketch` and `--workspace <path>` use `<path>/.pi/sketches`.
- **pi does not see `/sketch`**: verify the symlink exists at `~/.pi/agent/extensions/sketchpad`, run `pnpm install && pnpm build` in the checkout, then restart pi or use `/reload`.
- **`/sketch send` or `Save + Send to Agent` fails because PNG is missing**: export PNG once from the UI, or use **Save + Send to Agent** from a `/sketch`-opened app so it writes PNG/SVG before sending.
- **Vite dev app cannot reach the API**: start `pnpm dev:server` on port `4377`, or set `VITE_SKETCHPAD_API_URL` to the server URL.
