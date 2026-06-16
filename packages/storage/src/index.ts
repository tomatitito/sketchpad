import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";

export interface SketchMetadata {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  workspacePath?: string;
}

export interface SketchPaths {
  directory: string;
  scene: string;
  png: string;
  svg: string;
  notes: string;
  metadata: string;
}

export interface SketchRecord {
  metadata: SketchMetadata;
  paths: SketchPaths;
  scene?: unknown;
  notes?: string;
}

export interface CreateSketchOptions {
  id?: string;
  title?: string;
  workspacePath?: string;
  scene?: unknown;
  notes?: string;
}

export interface UpdateSketchOptions {
  title?: string;
  workspacePath?: string;
  scene?: unknown;
  notes?: string;
}

export interface AssetWriteOptions {
  workspacePath?: string;
  content: Buffer | string;
}

export type SketchAsset = "png" | "svg";

export const PROJECT_SKETCH_ROOT = ".pi/sketches";
export const GLOBAL_SKETCH_ROOT = ".pi/sketchpad/sketches";
export const LATEST_FILE = "latest.json";

const SKETCH_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const DEFAULT_SCENE = {
  type: "excalidraw",
  version: 2,
  source: "sketchpad",
  elements: [],
  appState: {},
  files: {},
};

export function getSketchRoot(workspacePath?: string): string {
  return workspacePath
    ? resolve(sanitizeWorkspacePath(workspacePath), PROJECT_SKETCH_ROOT)
    : resolve(homedir(), GLOBAL_SKETCH_ROOT);
}

export function getLatestPath(workspacePath?: string): string {
  return resolve(getSketchRoot(workspacePath), LATEST_FILE);
}

export function getSketchPaths(
  id: string,
  workspacePath?: string,
): SketchPaths {
  const safeId = assertSketchId(id);
  const root = getSketchRoot(workspacePath);
  const directory = resolve(root, safeId);

  if (!isPathInside(directory, root)) {
    throw new Error("Sketch path escapes the sketch root");
  }

  return {
    directory,
    scene: resolve(directory, "sketch.excalidraw"),
    png: resolve(directory, "sketch.png"),
    svg: resolve(directory, "sketch.svg"),
    notes: resolve(directory, "notes.md"),
    metadata: resolve(directory, "metadata.json"),
  };
}

export function createSketchMetadata(
  id: string,
  title = "Untitled sketch",
  workspacePath?: string,
): SketchMetadata {
  const now = new Date().toISOString();
  return {
    id: assertSketchId(id),
    title,
    createdAt: now,
    updatedAt: now,
    ...(workspacePath
      ? { workspacePath: sanitizeWorkspacePath(workspacePath) }
      : {}),
  };
}

export async function listSketches(
  workspacePath?: string,
): Promise<SketchMetadata[]> {
  const root = getSketchRoot(workspacePath);
  await mkdir(root, { recursive: true });

  const entries = await readdir(root, { withFileTypes: true });
  const sketches = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && isSketchId(entry.name))
      .map(async (entry) => readSketchMetadata(entry.name, workspacePath)),
  );

  return sketches
    .filter((metadata): metadata is SketchMetadata => metadata !== undefined)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function createSketch(
  options: CreateSketchOptions = {},
): Promise<SketchRecord> {
  const id = assertSketchId(options.id ?? generateSketchId());
  const metadata = createSketchMetadata(
    id,
    options.title,
    options.workspacePath,
  );
  const paths = getSketchPaths(id, options.workspacePath);

  await mkdir(paths.directory, { recursive: true });
  await writeJson(paths.metadata, metadata);
  await writeJson(paths.scene, options.scene ?? DEFAULT_SCENE);
  await writeFile(paths.notes, options.notes ?? "", "utf8");
  await markLatest(id, options.workspacePath);

  return {
    metadata,
    paths,
    scene: options.scene ?? DEFAULT_SCENE,
    notes: options.notes ?? "",
  };
}

export async function readSketch(
  id: string,
  workspacePath?: string,
): Promise<SketchRecord> {
  const paths = getSketchPaths(id, workspacePath);
  const metadata = await requireSketchMetadata(id, workspacePath);
  const [scene, notes] = await Promise.all([
    readJsonIfExists(paths.scene),
    readTextIfExists(paths.notes),
  ]);

  return {
    metadata,
    paths,
    ...(scene === undefined ? {} : { scene }),
    ...(notes === undefined ? {} : { notes }),
  };
}

export async function updateSketch(
  id: string,
  options: UpdateSketchOptions,
): Promise<SketchRecord> {
  const paths = getSketchPaths(id, options.workspacePath);
  const metadata = await requireSketchMetadata(id, options.workspacePath);
  const updated: SketchMetadata = {
    ...metadata,
    ...(options.title === undefined ? {} : { title: options.title }),
    updatedAt: new Date().toISOString(),
  };

  await mkdir(paths.directory, { recursive: true });
  await writeJson(paths.metadata, updated);

  if (options.scene !== undefined) {
    await writeJson(paths.scene, options.scene);
  }
  if (options.notes !== undefined) {
    await writeFile(paths.notes, options.notes, "utf8");
  }

  return readSketch(id, options.workspacePath);
}

export async function writeSketchAsset(
  id: string,
  asset: SketchAsset,
  options: AssetWriteOptions,
): Promise<{ path: string; bytes: number }> {
  const paths = getSketchPaths(id, options.workspacePath);
  await requireSketchMetadata(id, options.workspacePath);
  const content = Buffer.isBuffer(options.content)
    ? options.content
    : Buffer.from(options.content, "utf8");
  const path = asset === "png" ? paths.png : paths.svg;

  await writeFile(path, content);
  await touchSketch(id, options.workspacePath);

  return { path, bytes: content.byteLength };
}

export async function readSketchAsset(
  id: string,
  asset: SketchAsset,
  workspacePath?: string,
): Promise<Buffer> {
  const paths = getSketchPaths(id, workspacePath);
  await requireSketchMetadata(id, workspacePath);
  return readFile(asset === "png" ? paths.png : paths.svg);
}

export async function markLatest(
  id: string,
  workspacePath?: string,
): Promise<{ id: string; path: string }> {
  assertSketchId(id);
  const root = getSketchRoot(workspacePath);
  await mkdir(root, { recursive: true });
  const latest = {
    id,
    updatedAt: new Date().toISOString(),
    ...(workspacePath
      ? { workspacePath: sanitizeWorkspacePath(workspacePath) }
      : {}),
  };
  const path = getLatestPath(workspacePath);
  await writeJson(path, latest);
  return { id, path };
}

export async function readLatest(
  workspacePath?: string,
): Promise<{ id: string; path: string } | undefined> {
  const latest = await readJsonIfExists(getLatestPath(workspacePath));
  if (!isObject(latest) || typeof latest.id !== "string") {
    return undefined;
  }
  return { id: latest.id, path: getLatestPath(workspacePath) };
}

export function generateSketchId(): string {
  return `sk_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

export function isSketchId(id: string): boolean {
  return SKETCH_ID_PATTERN.test(id) && basename(id) === id;
}

export function assertSketchId(id: string): string {
  if (!isSketchId(id)) {
    throw new Error(`Invalid sketch id: ${id}`);
  }
  return id;
}

export function sanitizeWorkspacePath(workspacePath: string): string {
  if (workspacePath.includes("\0")) {
    throw new Error("Workspace path contains a null byte");
  }
  return resolve(workspacePath);
}

async function touchSketch(id: string, workspacePath?: string): Promise<void> {
  const metadata = await requireSketchMetadata(id, workspacePath);
  await writeJson(getSketchPaths(id, workspacePath).metadata, {
    ...metadata,
    updatedAt: new Date().toISOString(),
  });
}

async function readSketchMetadata(
  id: string,
  workspacePath?: string,
): Promise<SketchMetadata | undefined> {
  const metadata = await readJsonIfExists(
    getSketchPaths(id, workspacePath).metadata,
  );
  if (!isSketchMetadata(metadata)) {
    return undefined;
  }
  return metadata;
}

async function requireSketchMetadata(
  id: string,
  workspacePath?: string,
): Promise<SketchMetadata> {
  const metadata = await readSketchMetadata(id, workspacePath);
  if (!metadata) {
    throw new Error(`Sketch not found: ${id}`);
  }
  return metadata;
}

async function readJsonIfExists(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (isMissingFileError(error)) {
      return undefined;
    }
    throw error;
  }
}

async function readTextIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) {
      return undefined;
    }
    throw error;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function isSketchMetadata(value: unknown): value is SketchMetadata {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string" &&
    (value.workspacePath === undefined ||
      typeof value.workspacePath === "string")
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isMissingFileError(error: unknown): boolean {
  return isObject(error) && error.code === "ENOENT";
}

function isPathInside(path: string, root: string): boolean {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(path);
  return (
    resolvedPath === resolvedRoot || resolvedPath.startsWith(`${resolvedRoot}/`)
  );
}
