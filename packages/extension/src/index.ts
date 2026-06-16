import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import { createSketchpadServer } from "@sketchpad/server";
import {
  createSketch,
  getSketchPaths,
  getSketchRoot,
  listSketches,
  markLatest,
  readLatest,
  readSketch,
  readSketchAsset,
  type SketchMetadata,
  type SketchPaths,
} from "@sketchpad/storage";

type NotifyLevel = "info" | "success" | "warning" | "error";

type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

type UserMessageContent =
  | { type: "text"; text: string }
  | {
      type: "image";
      source: { type: "base64"; mediaType: "image/png"; data: string };
    };

interface ToolResult {
  content: ToolContent[];
  details?: unknown;
  isError?: boolean;
}

interface ToolDefinition<Params extends Record<string, unknown>> {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: string[];
  parameters: unknown;
  execute(
    toolCallId: string,
    params: Params,
    signal?: AbortSignal,
    onUpdate?: (result: Partial<ToolResult>) => void,
    ctx?: ExtensionContext,
  ): ToolResult | Promise<ToolResult>;
}

interface ExtensionContext {
  cwd: string;
}

interface CommandContext extends ExtensionContext {
  ui: {
    notify(message: string, level?: NotifyLevel): void | Promise<void>;
    select?(
      message: string,
      options: string[],
    ): string | undefined | Promise<string | undefined>;
  };
  isIdle?(): boolean;
}

interface CommandDefinition {
  description: string;
  handler(args: string, ctx: CommandContext): void | Promise<void>;
}

interface ExtensionAPI {
  registerCommand(name: string, definition: CommandDefinition): void;
  registerTool<Params extends Record<string, unknown>>(
    definition: ToolDefinition<Params>,
  ): void;
  sendUserMessage(
    content: string | UserMessageContent[],
    options?: { deliverAs?: "steer" | "followUp" },
  ): void;
}

interface WorkspaceParams extends Record<string, unknown> {
  workspacePath?: string;
}

interface SketchIdParams extends WorkspaceParams {
  id: string;
}

interface RunningServer {
  server: Server;
  host: string;
  port: number;
  workspacePath: string;
}

interface BridgeSession {
  pi: ExtensionAPI;
  ctx: CommandContext;
  expiresAt: number;
}

const servers = new Map<string, Promise<RunningServer>>();
const bridgeSessions = new Map<string, BridgeSession>();
const BRIDGE_SESSION_TTL_MS = 30 * 60 * 1000;

const workspaceParameters = {
  type: "object",
  additionalProperties: false,
  properties: {
    workspacePath: {
      type: "string",
      description:
        "Workspace path whose .pi/sketches directory should be inspected. Defaults to the current pi workspace.",
    },
  },
} as const;

const sketchIdParameters = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: {
      type: "string",
      description: "Sketch id to inspect or attach.",
    },
    workspacePath: workspaceParameters.properties.workspacePath,
  },
} as const;

export default function sketchpadExtension(pi: ExtensionAPI): void {
  registerSketchTools(pi);

  pi.registerCommand("sketch", {
    description: "Open and manage Sketchpad sketches",
    handler: async (args, ctx) => {
      const parts = splitArgs(args);
      const [subcommand = "open", ...rest] = parts;

      try {
        if (parts.length === 0) {
          await openSketchApp(ctx, undefined, pi);
          return;
        }

        switch (subcommand) {
          case "new":
            await createAndOpenSketch(ctx, rest.join(" "), pi);
            return;
          case "open":
            await openSketch(ctx, rest[0], pi);
            return;
          case "list":
            await showSketchList(ctx);
            return;
          case "send":
            await sendSketchToAgent(pi, ctx, rest[0]);
            return;
          case "latest":
            await openLatestSketch(ctx, pi);
            return;
          case "help":
          case "--help":
          case "-h":
            await notifyUsage(ctx);
            return;
          default:
            await ctx.ui.notify(
              `Unknown /sketch command: ${subcommand}. Use /sketch help.`,
              "warning",
            );
        }
      } catch (error) {
        await ctx.ui.notify(formatError(error), "error");
      }
    },
  });
}

async function createAndOpenSketch(
  ctx: CommandContext,
  title?: string,
  pi?: ExtensionAPI,
): Promise<void> {
  const sketch = await createSketch({
    workspacePath: ctx.cwd,
    ...(title?.trim() ? { title: title.trim() } : {}),
  });
  await openSketchApp(ctx, sketch.metadata.id, pi);
  await ctx.ui.notify(
    `Created sketch ${formatSketchLabel(sketch.metadata)}.`,
    "success",
  );
}

async function openSketch(
  ctx: CommandContext,
  requestedId?: string,
  pi?: ExtensionAPI,
): Promise<void> {
  const id = requestedId ?? (await selectSketch(ctx, "Open sketch"));
  if (!id) {
    await openSketchApp(ctx, undefined, pi);
    return;
  }

  await readSketch(id, ctx.cwd);
  await markLatest(id, ctx.cwd);
  await openSketchApp(ctx, id, pi);
  await ctx.ui.notify(`Opened sketch ${id}.`, "success");
}

async function openLatestSketch(
  ctx: CommandContext,
  pi?: ExtensionAPI,
): Promise<void> {
  const latest = await readLatest(ctx.cwd);
  if (!latest) {
    await ctx.ui.notify("No latest sketch found for this project.", "warning");
    await openSketchApp(ctx, undefined, pi);
    return;
  }

  await openSketch(ctx, latest.id, pi);
}

async function showSketchList(ctx: CommandContext): Promise<void> {
  const sketches = await listSketches(ctx.cwd);
  if (sketches.length === 0) {
    await ctx.ui.notify(
      `No sketches found in ${getSketchRoot(ctx.cwd)}.`,
      "info",
    );
    return;
  }

  await ctx.ui.notify(
    `Sketches in this project:\n${sketches.map((sketch) => `- ${formatSketchLabel(sketch)}`).join("\n")}`,
    "info",
  );
}

async function sendSketchToAgent(
  pi: ExtensionAPI,
  ctx: CommandContext,
  requestedId?: string,
): Promise<void> {
  const id =
    requestedId ??
    (await getLatestSketchId(ctx)) ??
    (await selectSketch(ctx, "Send sketch to agent"));
  if (!id) {
    await ctx.ui.notify("No sketch selected.", "warning");
    return;
  }

  await sendSketchIdToAgent(pi, ctx, id, ctx.cwd);
}

async function sendSketchIdToAgent(
  pi: ExtensionAPI,
  ctx: CommandContext,
  id: string,
  workspacePath: string | undefined,
): Promise<void> {
  const sketch = await readSketch(id, workspacePath);
  const png = await readSketchAsset(id, "png", workspacePath);
  const notes = sketch.notes?.trim();
  const text = [
    `Sketch ${id}: ${sketch.metadata.title}`,
    notes ? `Notes:\n${notes}` : undefined,
    "Please use the attached PNG image as context.",
  ]
    .filter((part): part is string => Boolean(part))
    .join("\n\n");

  const content: UserMessageContent[] = [
    { type: "text", text },
    {
      type: "image",
      source: {
        type: "base64",
        mediaType: "image/png",
        data: png.toString("base64"),
      },
    },
  ];

  if (ctx.isIdle?.() === false) {
    pi.sendUserMessage(content, { deliverAs: "followUp" });
    await ctx.ui.notify(`Queued sketch ${id} for the agent.`, "success");
    return;
  }

  pi.sendUserMessage(content);
  await ctx.ui.notify(`Sent sketch ${id} to the agent.`, "success");
}

async function openSketchApp(
  ctx: CommandContext,
  sketchId?: string,
  pi?: ExtensionAPI,
): Promise<void> {
  const running = await ensureServer(ctx.cwd);
  const url = new URL(`http://${running.host}:${running.port}/`);
  url.searchParams.set("workspacePath", ctx.cwd);
  if (sketchId) {
    url.searchParams.set("sketchId", sketchId);
  }
  if (pi) {
    url.searchParams.set("bridgeToken", createBridgeSession(pi, ctx));
  }

  openBrowser(url.toString());
  await ctx.ui.notify(`Sketchpad opened: ${url.toString()}`, "info");
}

async function ensureServer(workspacePath: string): Promise<RunningServer> {
  const existing = servers.get(workspacePath);
  if (existing) {
    return existing;
  }

  const started = startWorkspaceServer(workspacePath).catch((error) => {
    servers.delete(workspacePath);
    throw error;
  });
  servers.set(workspacePath, started);
  return started;
}

function startWorkspaceServer(workspacePath: string): Promise<RunningServer> {
  const host = "127.0.0.1";
  const server = createSketchpadServer({
    workspacePath,
    bridge: {
      isAvailable: isBridgeSessionAvailable,
      send: sendBridgeSketchToAgent,
    },
  });

  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      server.off("error", reject);
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unable to determine Sketchpad server address."));
        return;
      }
      resolvePromise({ server, host, port: address.port, workspacePath });
    });
  });
}

async function selectSketch(
  ctx: CommandContext,
  title: string,
): Promise<string | undefined> {
  const sketches = await listSketches(ctx.cwd);
  if (sketches.length === 0) {
    await ctx.ui.notify("No sketches found for this project.", "warning");
    return undefined;
  }

  if (!ctx.ui.select) {
    return sketches[0]?.id;
  }

  const options = sketches.map(formatSketchLabel);
  const selected = await ctx.ui.select(title, options);
  if (!selected) {
    return undefined;
  }
  return sketches[options.indexOf(selected)]?.id;
}

async function getLatestSketchId(
  ctx: CommandContext,
): Promise<string | undefined> {
  return (await readLatest(ctx.cwd))?.id;
}

function splitArgs(args: string): string[] {
  return args.trim().split(/\s+/).filter(Boolean);
}

function formatSketchLabel(sketch: SketchMetadata): string {
  return `${sketch.id} — ${sketch.title} (${sketch.updatedAt})`;
}

function createBridgeSession(pi: ExtensionAPI, ctx: CommandContext): string {
  pruneBridgeSessions();
  const token = randomUUID();
  bridgeSessions.set(token, {
    pi,
    ctx,
    expiresAt: Date.now() + BRIDGE_SESSION_TTL_MS,
  });
  return token;
}

function isBridgeSessionAvailable(token: string): boolean {
  pruneBridgeSessions();
  return bridgeSessions.has(token);
}

async function sendBridgeSketchToAgent(request: {
  token: string;
  sketchId: string;
  workspacePath?: string;
}): Promise<void> {
  pruneBridgeSessions();
  const session = bridgeSessions.get(request.token);
  if (!session) {
    throw new Error("Send to Agent bridge token is invalid or expired.");
  }
  await sendSketchIdToAgent(
    session.pi,
    session.ctx,
    request.sketchId,
    request.workspacePath ?? session.ctx.cwd,
  );
}

function pruneBridgeSessions(): void {
  const now = Date.now();
  for (const [token, session] of bridgeSessions) {
    if (session.expiresAt <= now) {
      bridgeSessions.delete(token);
    }
  }
}

function openBrowser(url: string): void {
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

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function notifyUsage(ctx: CommandContext): Promise<void> {
  await ctx.ui.notify(
    "Usage: /sketch [new [title]|open [id]|list|send [id]|latest]",
    "info",
  );
}

function registerSketchTools(pi: ExtensionAPI): void {
  pi.registerTool<WorkspaceParams>({
    name: "list_sketches",
    label: "List Sketches",
    description: "List Sketchpad sketches available in the current workspace.",
    promptSnippet:
      "List available Sketchpad sketches with ids, titles, timestamps, and file paths",
    promptGuidelines: [
      "Use list_sketches when the user mentions sketches, drawings, diagrams, whiteboards, or asks what sketches are available.",
      "After list_sketches returns candidate sketches, use read_sketch_metadata or attach_sketch with the selected sketch id instead of shell commands.",
    ],
    parameters: workspaceParameters,
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      const workspacePath = resolveWorkspacePath(params, ctx);
      const [sketches, latest] = await Promise.all([
        listSketches(workspacePath),
        readLatest(workspacePath),
      ]);
      const sketchRoot = getSketchRoot(workspacePath);
      const entries = sketches.map((metadata) => ({
        metadata,
        paths: getSketchPaths(metadata.id, workspacePath),
        isLatest: metadata.id === latest?.id,
      }));

      return {
        content: [
          {
            type: "text",
            text: formatSketchList(sketchRoot, entries),
          },
        ],
        details: {
          sketchRoot,
          latest,
          sketches: entries,
        },
      };
    },
  });

  pi.registerTool<SketchIdParams>({
    name: "read_sketch_metadata",
    label: "Read Sketch Metadata",
    description: "Read metadata and file paths for a Sketchpad sketch.",
    promptSnippet:
      "Read one Sketchpad sketch's metadata and persisted file paths without attaching image data",
    promptGuidelines: [
      "Use read_sketch_metadata when you need a sketch title, timestamps, notes path, scene path, or asset paths but do not need image pixels yet.",
    ],
    parameters: sketchIdParameters,
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      const workspacePath = resolveWorkspacePath(params, ctx);
      const sketch = await readSketch(params.id, workspacePath);

      return {
        content: [
          {
            type: "text",
            text: formatSketchMetadata(sketch.metadata, sketch.paths),
          },
        ],
        details: {
          metadata: sketch.metadata,
          paths: sketch.paths,
          hasScene: sketch.scene !== undefined,
          hasNotes: sketch.notes !== undefined && sketch.notes.length > 0,
        },
      };
    },
  });

  pi.registerTool<SketchIdParams>({
    name: "attach_sketch",
    label: "Attach Sketch",
    description:
      "Attach a Sketchpad sketch as text plus base64 PNG image content when available.",
    promptSnippet:
      "Attach a selected Sketchpad sketch to the conversation, including its PNG image when available",
    promptGuidelines: [
      "Use attach_sketch when the user asks you to inspect, describe, analyze, modify, or reason about a sketch or diagram.",
      "Use attach_sketch after list_sketches when there are multiple sketches and the user selects one by id, title, or recency.",
    ],
    parameters: sketchIdParameters,
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      const workspacePath = resolveWorkspacePath(params, ctx);
      const sketch = await readSketch(params.id, workspacePath);
      const png = await readOptionalPng(params.id, workspacePath);
      const svgExists = await fileExists(sketch.paths.svg);
      const text = formatAttachedSketch(sketch.metadata, sketch.paths, {
        hasPng: png !== undefined,
        hasSvg: svgExists,
        ...(sketch.notes === undefined ? {} : { notes: sketch.notes }),
      });
      const content: ToolContent[] = [{ type: "text", text }];

      if (png) {
        content.push({
          type: "image",
          mimeType: "image/png",
          data: png.base64,
        });
      }

      return {
        content,
        details: {
          metadata: sketch.metadata,
          paths: sketch.paths,
          hasPng: png !== undefined,
          hasSvg: svgExists,
          image: png,
        },
      };
    },
  });
}

function resolveWorkspacePath(
  params: WorkspaceParams,
  ctx: ExtensionContext | undefined,
): string | undefined {
  return params.workspacePath ?? ctx?.cwd;
}

function formatSketchList(
  sketchRoot: string,
  entries: Array<{
    metadata: SketchMetadata;
    paths: SketchPaths;
    isLatest: boolean;
  }>,
): string {
  if (entries.length === 0) {
    return `No sketches found. Sketch root: ${sketchRoot}`;
  }

  const lines = [`Sketch root: ${sketchRoot}`, "", "Available sketches:"];
  for (const entry of entries) {
    const { metadata, paths, isLatest } = entry;
    lines.push(
      `- ${metadata.id}${isLatest ? " (latest)" : ""}: ${metadata.title}`,
      `  updatedAt: ${metadata.updatedAt}`,
      `  createdAt: ${metadata.createdAt}`,
      `  directory: ${paths.directory}`,
      `  scene: ${paths.scene}`,
      `  png: ${paths.png}`,
      `  svg: ${paths.svg}`,
      `  notes: ${paths.notes}`,
      `  metadata: ${paths.metadata}`,
    );
  }
  return lines.join("\n");
}

function formatSketchMetadata(
  metadata: SketchMetadata,
  paths: SketchPaths,
): string {
  return [
    `Sketch ${metadata.id}: ${metadata.title}`,
    `createdAt: ${metadata.createdAt}`,
    `updatedAt: ${metadata.updatedAt}`,
    ...(metadata.workspacePath
      ? [`workspacePath: ${metadata.workspacePath}`]
      : []),
    "paths:",
    `  directory: ${paths.directory}`,
    `  scene: ${paths.scene}`,
    `  png: ${paths.png}`,
    `  svg: ${paths.svg}`,
    `  notes: ${paths.notes}`,
    `  metadata: ${paths.metadata}`,
  ].join("\n");
}

function formatAttachedSketch(
  metadata: SketchMetadata,
  paths: SketchPaths,
  options: { hasPng: boolean; hasSvg: boolean; notes?: string },
): string {
  const lines = [
    formatSketchMetadata(metadata, paths),
    "assets:",
    `  png: ${options.hasPng ? "attached as image/png base64 content" : "not found"}`,
    `  svg: ${options.hasSvg ? paths.svg : "not found"}`,
  ];

  if (options.notes?.trim()) {
    lines.push("", "notes:", options.notes.trim());
  }

  return lines.join("\n");
}

async function readOptionalPng(
  id: string,
  workspacePath: string | undefined,
): Promise<
  { mediaType: "image/png"; base64: string; path: string } | undefined
> {
  try {
    const data = await readSketchAsset(id, "png", workspacePath);
    return {
      mediaType: "image/png",
      base64: data.toString("base64"),
      path: getSketchPaths(id, workspacePath).png,
    };
  } catch (error) {
    if (isMissingFileError(error)) {
      return undefined;
    }
    throw error;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch (error) {
    if (isMissingFileError(error)) {
      return false;
    }
    throw error;
  }
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
