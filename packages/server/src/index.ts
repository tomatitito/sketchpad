#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { homedir } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createSketch,
  getSketchRoot,
  listSketches,
  markLatest,
  readLatest,
  readSketch,
  readSketchAsset,
  type SketchAsset,
  updateSketch,
  writeSketchAsset,
} from "@sketchpad/storage";

export interface BridgeSendRequest {
  token: string;
  sketchId: string;
  workspacePath?: string;
}

export interface BridgeHandler {
  isAvailable(token: string): boolean | Promise<boolean>;
  send(request: BridgeSendRequest): void | Promise<void>;
}

export interface ServerOptions {
  host?: string;
  port?: number;
  workspacePath?: string;
  webRoot?: string;
  bridge?: BridgeHandler;
}

interface CliOptions extends ServerOptions {
  open: boolean;
  help: boolean;
}

interface ServerState {
  pid: number;
  host: string;
  port: number;
  url: string;
  startedAt: string;
  workspacePath?: string;
}

const MAX_BODY_BYTES = 25 * 1024 * 1024;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4377;
const STATE_PATH = resolve(homedir(), ".pi/sketchpad/server.json");

export function createSketchpadServer(options: ServerOptions = {}) {
  const defaultWorkspacePath = options.workspacePath;
  const webRoot = options.webRoot ?? findWebRoot();

  const bridge = options.bridge;

  return createServer((request, response) => {
    routeRequest(
      request,
      response,
      defaultWorkspacePath,
      webRoot,
      bridge,
    ).catch((error: unknown) => {
      sendError(response, error);
    });
  });
}

async function routeRequest(
  request: IncomingMessage,
  response: ServerResponse,
  defaultWorkspacePath?: string,
  webRoot?: string,
  bridge?: BridgeHandler,
): Promise<void> {
  setCorsHeaders(response);

  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }

  const url = new URL(request.url ?? "/", "http://localhost");
  const workspacePath = getWorkspacePath(url, defaultWorkspacePath);
  const sketchRoot = getSketchRoot(workspacePath);

  if (request.method === "GET" && url.pathname === "/health") {
    sendJson(response, 200, {
      ok: true,
      service: "sketchpad-server",
      sketchRoot,
    });
    return;
  }

  if (url.pathname === "/api/bridge" && request.method === "GET") {
    const token = url.searchParams.get("token") ?? "";
    sendJson(response, 200, {
      available: Boolean(bridge && token && (await bridge.isAvailable(token))),
    });
    return;
  }

  if (url.pathname === "/api/bridge/send" && request.method === "POST") {
    if (!bridge) {
      throw httpError(404, "Send to Agent bridge is not available.");
    }
    const body = await readJsonBody(request);
    const token = requireString(body, "token");
    const sketchId = requireString(body, "sketchId");
    if (!(await bridge.isAvailable(token))) {
      throw httpError(403, "Send to Agent bridge token is invalid or expired.");
    }
    await bridge.send({
      token,
      sketchId,
      ...optional("workspacePath", getBodyWorkspacePath(body) ?? workspacePath),
    });
    sendJson(response, 200, { ok: true });
    return;
  }

  if (url.pathname === "/api/sketches" && request.method === "GET") {
    sendJson(response, 200, {
      sketchRoot,
      sketches: await listSketches(workspacePath),
      latest: await readLatest(workspacePath),
    });
    return;
  }

  if (url.pathname === "/api/sketches" && request.method === "POST") {
    const body = await readJsonBody(request);
    const bodyWorkspacePath = getBodyWorkspacePath(body) ?? workspacePath;
    const sketch = await createSketch({
      ...optional("id", getString(body, "id")),
      ...optional("title", getString(body, "title")),
      ...optional("workspacePath", bodyWorkspacePath),
      ...optional("scene", getProperty(body, "scene")),
      ...optional("notes", getString(body, "notes")),
    });
    sendJson(response, 201, sketch);
    return;
  }

  if (url.pathname === "/api/latest" && request.method === "GET") {
    sendJson(response, 200, {
      sketchRoot,
      latest: await readLatest(workspacePath),
    });
    return;
  }

  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] === "api" && parts[1] === "sketches" && parts[2]) {
    const id = decodeURIComponent(parts[2]);

    if (parts.length === 3 && request.method === "GET") {
      sendJson(response, 200, await readSketch(id, workspacePath));
      return;
    }

    if (
      parts.length === 3 &&
      (request.method === "PUT" || request.method === "PATCH")
    ) {
      const body = await readJsonBody(request);
      const bodyWorkspacePath = getBodyWorkspacePath(body) ?? workspacePath;
      sendJson(
        response,
        200,
        await updateSketch(id, {
          ...optional("title", getString(body, "title")),
          ...optional("workspacePath", bodyWorkspacePath),
          ...optional("scene", getProperty(body, "scene")),
          ...optional("notes", getString(body, "notes")),
        }),
      );
      return;
    }

    if (
      parts.length === 4 &&
      parts[3] === "scene" &&
      request.method === "PUT"
    ) {
      const body = await readJsonBody(request);
      const scene = getProperty(body, "scene") ?? body;
      sendJson(
        response,
        200,
        await updateSketch(id, {
          ...optional("workspacePath", workspacePath),
          scene,
        }),
      );
      return;
    }

    if (
      parts.length === 4 &&
      parts[3] === "latest" &&
      request.method === "POST"
    ) {
      await readSketch(id, workspacePath);
      sendJson(response, 200, await markLatest(id, workspacePath));
      return;
    }

    if (
      parts.length === 4 &&
      parts[3] === "open" &&
      request.method === "POST"
    ) {
      const sketch = await readSketch(id, workspacePath);
      await markLatest(id, workspacePath);
      sendJson(response, 200, sketch);
      return;
    }

    if (parts.length === 5 && parts[3] === "assets" && isAsset(parts[4])) {
      const asset = parts[4];

      if (request.method === "GET") {
        const data = await readSketchAsset(id, asset, workspacePath);
        response.writeHead(200, {
          "content-type":
            asset === "png" ? "image/png" : "image/svg+xml; charset=utf-8",
          "content-length": data.byteLength,
        });
        response.end(data);
        return;
      }

      if (request.method === "PUT" || request.method === "POST") {
        const content = await readAssetBody(request, asset);
        sendJson(
          response,
          200,
          await writeSketchAsset(id, asset, {
            ...optional("workspacePath", workspacePath),
            content,
          }),
        );
        return;
      }
    }
  }

  if (parts[0] === "api") {
    sendJson(response, 404, {
      error: "not_found",
      message: "No matching sketchpad API route.",
    });
    return;
  }

  if (request.method === "GET" || request.method === "HEAD") {
    await serveWebAsset(url.pathname, response, webRoot, request.method);
    return;
  }

  sendJson(response, 404, {
    error: "not_found",
    message: "No matching sketchpad route.",
  });
}

function getWorkspacePath(
  url: URL,
  defaultWorkspacePath?: string,
): string | undefined {
  return url.searchParams.get("workspacePath") ?? defaultWorkspacePath;
}

async function readJsonBody(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  const raw = await readBody(request);
  if (!raw.length) {
    return {};
  }

  const parsed: unknown = JSON.parse(raw.toString("utf8"));
  if (!isObject(parsed)) {
    throw httpError(400, "JSON request body must be an object.");
  }
  return parsed;
}

async function readAssetBody(
  request: IncomingMessage,
  asset: SketchAsset,
): Promise<Buffer | string> {
  const contentType = request.headers["content-type"] ?? "";
  const raw = await readBody(request);

  if (contentType.includes("application/json")) {
    const parsed: unknown = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    if (!isObject(parsed)) {
      throw httpError(400, "Asset JSON body must be an object.");
    }

    const dataUrl = getString(parsed, "dataUrl");
    if (dataUrl) {
      const comma = dataUrl.indexOf(",");
      if (comma === -1) {
        throw httpError(400, "Invalid dataUrl asset payload.");
      }
      return Buffer.from(dataUrl.slice(comma + 1), "base64");
    }

    const base64 = getString(parsed, "base64");
    if (base64) {
      return Buffer.from(base64, "base64");
    }

    const content = getString(parsed, "content");
    if (content !== undefined) {
      return asset === "png" ? Buffer.from(content, "base64") : content;
    }

    throw httpError(
      400,
      "Asset JSON body requires dataUrl, base64, or content.",
    );
  }

  return raw;
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw httpError(413, "Request body is too large.");
    }
    chunks.push(buffer);
  }

  return Buffer.concat(chunks);
}

async function serveWebAsset(
  pathname: string,
  response: ServerResponse,
  webRoot: string | undefined,
  method: string,
): Promise<void> {
  if (!webRoot) {
    sendFallbackHtml(response);
    return;
  }

  const requestedPath = decodeURIComponent(
    pathname === "/" ? "/index.html" : pathname,
  );
  const assetPath = resolve(webRoot, `.${requestedPath}`);
  const safeAssetPath = assetPath.startsWith(`${resolve(webRoot)}/`)
    ? assetPath
    : resolve(webRoot, "index.html");
  const filePath = (await fileExists(safeAssetPath))
    ? safeAssetPath
    : resolve(webRoot, "index.html");

  if (!(await fileExists(filePath))) {
    sendFallbackHtml(response);
    return;
  }

  const info = await stat(filePath);
  response.writeHead(200, {
    "content-type": getContentType(filePath),
    "content-length": info.size,
  });
  if (method === "HEAD") {
    response.end();
    return;
  }
  createReadStream(filePath).pipe(response);
}

function sendFallbackHtml(response: ServerResponse): void {
  const body = `<!doctype html><html><head><meta charset="utf-8"><title>Sketchpad</title></head><body><h1>Sketchpad server running</h1><p>Build the web app with <code>pnpm --filter @sketchpad/web build</code> for the full UI.</p></body></html>`;
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(body, null, 2));
}

function sendError(response: ServerResponse, error: unknown): void {
  const status = getErrorStatus(error);
  sendJson(response, status, {
    error:
      status === 404
        ? "not_found"
        : status >= 500
          ? "internal_error"
          : "bad_request",
    message: error instanceof Error ? error.message : "Unknown server error",
  });
}

function getErrorStatus(error: unknown): number {
  if (isHttpError(error)) {
    return error.status;
  }
  if (error instanceof SyntaxError) {
    return 400;
  }
  if (isNodeError(error) && error.code === "ENOENT") {
    return 404;
  }
  if (error instanceof Error && error.message.startsWith("Sketch not found:")) {
    return 404;
  }
  if (
    error instanceof Error &&
    error.message.startsWith("Invalid sketch id:")
  ) {
    return 400;
  }
  return 500;
}

function setCorsHeaders(response: ServerResponse): void {
  response.setHeader("access-control-allow-origin", "*");
  response.setHeader(
    "access-control-allow-methods",
    "GET,POST,PUT,PATCH,OPTIONS",
  );
  response.setHeader("access-control-allow-headers", "content-type");
}

function getBodyWorkspacePath(
  body: Record<string, unknown>,
): string | undefined {
  return getString(body, "workspacePath");
}

function optional<K extends string, V>(
  key: K,
  value: V | undefined,
): { [P in K]?: V } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]?: V });
}

function getString(
  body: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = body[key];
  return typeof value === "string" ? value : undefined;
}

function requireString(body: Record<string, unknown>, key: string): string {
  const value = getString(body, key);
  if (!value) {
    throw httpError(400, `${key} is required.`);
  }
  return value;
}

function getProperty(
  body: Record<string, unknown>,
  key: string,
): unknown | undefined {
  return Object.hasOwn(body, key) ? body[key] : undefined;
}

function isAsset(value: string | undefined): value is SketchAsset {
  return value === "png" || value === "svg";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

interface HttpError extends Error {
  status: number;
}

function httpError(status: number, message: string): HttpError {
  const error = new Error(message) as HttpError;
  error.status = status;
  return error;
}

function isHttpError(error: unknown): error is HttpError {
  return (
    error instanceof Error &&
    "status" in error &&
    typeof error.status === "number"
  );
}

export async function startServer(
  options: ServerOptions = {},
): Promise<Server> {
  const host = options.host ?? process.env.SKETCHPAD_HOST ?? DEFAULT_HOST;
  const port =
    options.port ?? Number(process.env.SKETCHPAD_PORT ?? DEFAULT_PORT);
  const server = createSketchpadServer(options);

  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolveListen();
    });
  });

  const address = server.address();
  const actualPort =
    typeof address === "object" && address ? address.port : port;
  await writeServerState({
    pid: process.pid,
    host,
    port: actualPort,
    url: getAppUrl(host, actualPort, options.workspacePath),
    startedAt: new Date().toISOString(),
    ...(options.workspacePath
      ? { workspacePath: resolve(options.workspacePath) }
      : {}),
  });
  console.log(`Sketchpad server listening on http://${host}:${actualPort}`);

  return server;
}

export async function launchSketchpad(
  options: Partial<CliOptions> = {},
): Promise<ServerState> {
  const host = options.host ?? process.env.SKETCHPAD_HOST ?? DEFAULT_HOST;
  const port =
    options.port ?? Number(process.env.SKETCHPAD_PORT ?? DEFAULT_PORT);
  const workspacePath = options.workspacePath
    ? resolve(options.workspacePath)
    : undefined;
  const existing = await getHealthyState(options.port);

  if (existing) {
    const url = getAppUrl(existing.host, existing.port, workspacePath);
    if (options.open !== false) {
      await openBrowser(url);
    }
    console.log(`Reusing sketchpad server at ${url}`);
    return { ...existing, url, ...(workspacePath ? { workspacePath } : {}) };
  }

  const serverOptions: ServerOptions = {
    host,
    port,
    ...(workspacePath ? { workspacePath } : {}),
    ...(options.webRoot ? { webRoot: options.webRoot } : {}),
  };
  const server = await startServer(serverOptions);
  const address = server.address();
  const actualPort =
    typeof address === "object" && address ? address.port : port;
  const state: ServerState = {
    pid: process.pid,
    host,
    port: actualPort,
    url: getAppUrl(host, actualPort, workspacePath),
    startedAt: new Date().toISOString(),
    ...(workspacePath ? { workspacePath } : {}),
  };
  if (options.open !== false) {
    await openBrowser(state.url);
  }
  return state;
}

function parseCliArgs(args: string[]): CliOptions {
  const options: CliOptions = { open: true, help: false };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg) {
      throw new Error("Missing argument");
    }
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--no-open") {
      options.open = false;
    } else if (arg === "--workspace" || arg === "-w") {
      options.workspacePath = requireValue(args, ++index, arg);
    } else if (arg.startsWith("--workspace=")) {
      options.workspacePath = arg.slice("--workspace=".length);
    } else if (arg === "--port" || arg === "-p") {
      options.port = Number(requireValue(args, ++index, arg));
    } else if (arg.startsWith("--port=")) {
      options.port = Number(arg.slice("--port=".length));
    } else if (arg === "--host") {
      options.host = requireValue(args, ++index, arg);
    } else if (arg.startsWith("--host=")) {
      options.host = arg.slice("--host=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (options.port !== undefined && !Number.isInteger(options.port)) {
    throw new Error("--port must be an integer");
  }

  return options;
}

function requireValue(args: string[], index: number, flag: string): string {
  const value = args[index];
  if (!value || value.startsWith("-")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

async function getHealthyState(
  requestedPort?: number,
): Promise<ServerState | undefined> {
  const state = await readServerState();
  if (!state || (requestedPort !== undefined && state.port !== requestedPort)) {
    return undefined;
  }

  try {
    const response = await fetch(`http://${state.host}:${state.port}/health`, {
      signal: AbortSignal.timeout(750),
    });
    if (!response.ok) {
      return undefined;
    }
    const body: unknown = await response.json();
    return isObject(body) &&
      body.service === "sketchpad-server" &&
      body.ok === true
      ? state
      : undefined;
  } catch {
    return undefined;
  }
}

async function readServerState(): Promise<ServerState | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(STATE_PATH, "utf8"));
    if (
      isObject(parsed) &&
      typeof parsed.pid === "number" &&
      typeof parsed.host === "string" &&
      typeof parsed.port === "number" &&
      typeof parsed.url === "string" &&
      typeof parsed.startedAt === "string"
    ) {
      return parsed as unknown as ServerState;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function writeServerState(state: ServerState): Promise<void> {
  await mkdir(dirname(STATE_PATH), { recursive: true });
  await writeFile(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function getAppUrl(host: string, port: number, workspacePath?: string): string {
  const url = new URL(`http://${host}:${port}/`);
  if (workspacePath) {
    url.searchParams.set("workspacePath", resolve(workspacePath));
  }
  return url.toString();
}

async function openBrowser(url: string): Promise<void> {
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.unref();
}

function findWebRoot(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), "apps/web/dist"),
    resolve(here, "../../../apps/web/dist"),
    resolve(here, "../../apps/web/dist"),
  ];
  return candidates.find((candidate) => fileExistsSync(candidate));
}

function fileExistsSync(path: string): boolean {
  return existsSync(path);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile();
  } catch {
    return false;
  }
}

function getContentType(path: string): string {
  switch (extname(path)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".json":
      return "application/json; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

function printHelp(): void {
  console.log(
    `Usage: sketchpad [options]\n\nStart or reuse the local Sketchpad server and open the browser.\n\nOptions:\n  -p, --port <port>          Server port (default: ${DEFAULT_PORT})\n      --host <host>          Server host (default: ${DEFAULT_HOST})\n  -w, --workspace <path>     Store sketches under <path>/.pi/sketches\n      --no-open              Start/reuse the server without opening a browser\n  -h, --help                 Show this help`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    if (options.help) {
      printHelp();
    } else {
      launchSketchpad(options).catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
      });
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
