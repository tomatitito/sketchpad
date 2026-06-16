import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Excalidraw,
  exportToBlob,
  exportToSvg,
  MIME_TYPES,
} from "@excalidraw/excalidraw";
import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import "./styles.css";

type StatusLevel = "idle" | "loading" | "success" | "error";

interface SketchMetadata {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  workspacePath?: string;
}

interface SketchRecord {
  metadata: SketchMetadata;
  scene?: unknown;
}

interface SketchScene {
  type?: string;
  version?: number;
  source?: string;
  elements?: ExcalidrawInitialDataState["elements"];
  appState?: ExcalidrawInitialDataState["appState"];
  files?: ExcalidrawInitialDataState["files"];
}

const API_BASE = (
  import.meta.env.VITE_SKETCHPAD_API_URL ?? getDefaultApiBase()
).replace(/\/$/, "");

const DEFAULT_TITLE = "Untitled sketch";

function getDefaultApiBase(): string {
  const { hostname, port, origin } = window.location;
  if (
    (hostname === "127.0.0.1" || hostname === "localhost") &&
    port === "5173"
  ) {
    return "http://127.0.0.1:4377";
  }
  return origin;
}

function App() {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const [sketch, setSketch] = useState<SketchRecord | null>(null);
  const [initialData, setInitialData] =
    useState<ExcalidrawInitialDataState | null>(null);
  const [title, setTitle] = useState(DEFAULT_TITLE);
  const [status, setStatus] = useState("Loading sketch…");
  const [statusLevel, setStatusLevel] = useState<StatusLevel>("loading");
  const [isBusy, setIsBusy] = useState(true);
  const [bridgeAvailable, setBridgeAvailable] = useState(false);
  const [isCancelled, setIsCancelled] = useState(false);
  const userCancelledRef = useRef(false);

  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const workspacePath = params.get("workspacePath") ?? undefined;
  const bridgeToken = params.get("bridgeToken") ?? undefined;

  const apiUrl = useCallback(
    (path: string) => {
      const url = new URL(`${API_BASE}${path}`);
      if (workspacePath) {
        url.searchParams.set("workspacePath", workspacePath);
      }
      return url.toString();
    },
    [workspacePath],
  );

  const requestJson = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const response = await fetch(apiUrl(path), {
        ...init,
        headers: {
          ...(init?.body ? { "content-type": "application/json" } : {}),
          ...init?.headers,
        },
      });

      if (!response.ok) {
        const message = await readErrorMessage(response);
        throw new Error(message);
      }

      return (await response.json()) as T;
    },
    [apiUrl],
  );

  useEffect(() => {
    let cancelled = false;

    async function loadBridge() {
      if (!bridgeToken) {
        setBridgeAvailable(false);
        return;
      }

      try {
        const bridgeUrl = new URL(apiUrl("/api/bridge"));
        bridgeUrl.searchParams.set("token", bridgeToken);
        const response = await fetch(bridgeUrl.toString());
        const body = (await response.json()) as { available?: boolean };
        if (!cancelled) {
          setBridgeAvailable(response.ok && body.available === true);
        }
      } catch {
        if (!cancelled) {
          setBridgeAvailable(false);
        }
      }
    }

    void loadBridge();
    return () => {
      cancelled = true;
    };
  }, [apiUrl, bridgeToken]);

  useEffect(() => {
    let cancelled = false;

    async function loadSketch() {
      setIsBusy(true);
      setStatusLevel("loading");
      setStatus("Loading sketch…");

      try {
        const querySketchId = params.get("sketchId") ?? params.get("id");
        let loaded: SketchRecord;

        if (querySketchId) {
          loaded = await requestJson<SketchRecord>(
            `/api/sketches/${encodeURIComponent(querySketchId)}`,
          );
        } else {
          const latest = await requestJson<{
            latest?: { id: string };
          }>("/api/latest");

          loaded = latest.latest?.id
            ? await requestJson<SketchRecord>(
                `/api/sketches/${encodeURIComponent(latest.latest.id)}`,
              )
            : await requestJson<SketchRecord>("/api/sketches", {
                method: "POST",
                body: JSON.stringify({ title: DEFAULT_TITLE, workspacePath }),
              });
        }

        if (cancelled || userCancelledRef.current) {
          return;
        }

        setSketch(loaded);
        setTitle(loaded.metadata.title || DEFAULT_TITLE);
        setInitialData(toInitialData(loaded.scene));
        setStatus(`Opened ${loaded.metadata.id}`);
        setStatusLevel("success");
      } catch (error) {
        if (!cancelled && !userCancelledRef.current) {
          setStatus(
            error instanceof Error ? error.message : "Failed to load sketch.",
          );
          setStatusLevel("error");
          setInitialData({ elements: [], appState: {}, files: {} });
        }
      } finally {
        if (!cancelled && !userCancelledRef.current) {
          setIsBusy(false);
        }
      }
    }

    void loadSketch();
    return () => {
      cancelled = true;
    };
  }, [params, requestJson, workspacePath]);

  const captureScene = useCallback((): SketchScene => {
    const api = apiRef.current;
    if (!api) {
      throw new Error("Sketch canvas is not ready yet.");
    }

    return {
      type: "excalidraw",
      version: 2,
      source: "sketchpad",
      elements: api.getSceneElementsIncludingDeleted(),
      appState: sanitizeAppState(api.getAppState()),
      files: api.getFiles(),
    };
  }, []);

  const saveSketch = useCallback(async () => {
    if (!sketch) {
      return;
    }

    setIsBusy(true);
    setStatusLevel("loading");
    setStatus("Saving sketch…");

    try {
      const updated = await requestJson<SketchRecord>(
        `/api/sketches/${encodeURIComponent(sketch.metadata.id)}`,
        {
          method: "PUT",
          body: JSON.stringify({ title, scene: captureScene(), workspacePath }),
        },
      );
      setSketch(updated);
      setStatus("Saved.");
      setStatusLevel("success");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Save failed.");
      setStatusLevel("error");
    } finally {
      setIsBusy(false);
    }
  }, [captureScene, requestJson, sketch, title, workspacePath]);

  const exportPng = useCallback(async () => {
    await exportAsset(
      "png",
      sketch,
      apiRef.current,
      apiUrl,
      setStatus,
      setStatusLevel,
    );
  }, [apiUrl, sketch]);

  const exportSvg = useCallback(async () => {
    await exportAsset(
      "svg",
      sketch,
      apiRef.current,
      apiUrl,
      setStatus,
      setStatusLevel,
    );
  }, [apiUrl, sketch]);

  const cancelSketch = useCallback(() => {
    userCancelledRef.current = true;
    setIsCancelled(true);
    setIsBusy(false);
    setStatusLevel("idle");
    setStatus("Sketch cancelled. Closing this tab/window…");

    window.close();
    window.setTimeout(() => {
      if (!document.hidden) {
        setStatus(
          "Sketch cancelled. Your browser blocked automatic closing; close this tab/window manually. Nothing was sent to the agent.",
        );
        setStatusLevel("idle");
      }
    }, 300);
  }, []);

  const sendToAgent = useCallback(async () => {
    if (!sketch || !bridgeAvailable || !bridgeToken) {
      return;
    }

    setIsBusy(true);
    setStatusLevel("loading");
    setStatus("Saving and sending sketch to agent…");

    try {
      const updated = await requestJson<SketchRecord>(
        `/api/sketches/${encodeURIComponent(sketch.metadata.id)}`,
        {
          method: "PUT",
          body: JSON.stringify({ title, scene: captureScene(), workspacePath }),
        },
      );
      const assets = await renderAssets(apiRef.current);
      await Promise.all([
        writeAsset("png", updated.metadata.id, assets.png, apiUrl),
        writeAsset("svg", updated.metadata.id, assets.svg, apiUrl),
      ]);
      await requestJson<{ ok: boolean }>("/api/bridge/send", {
        method: "POST",
        body: JSON.stringify({
          token: bridgeToken,
          sketchId: updated.metadata.id,
          workspacePath,
        }),
      });
      setSketch(updated);
      setStatus("Sent to agent.");
      setStatusLevel("success");
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : "Send to Agent failed.",
      );
      setStatusLevel("error");
    } finally {
      setIsBusy(false);
    }
  }, [
    apiUrl,
    bridgeAvailable,
    bridgeToken,
    captureScene,
    requestJson,
    sketch,
    title,
    workspacePath,
  ]);

  return (
    <div className="app-shell">
      <header className="toolbar">
        <div className="title-block">
          <p className="eyebrow">Sketchpad</p>
          <input
            aria-label="Sketch title"
            className="title-input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          {sketch ? (
            <span className="sketch-id">{sketch.metadata.id}</span>
          ) : null}
        </div>
        <div className="actions" aria-label="Sketch actions">
          <button
            type="button"
            onClick={saveSketch}
            disabled={isBusy || isCancelled || !sketch}
          >
            Save
          </button>
          <button
            type="button"
            onClick={exportPng}
            disabled={isBusy || isCancelled || !sketch}
          >
            Export PNG
          </button>
          <button
            type="button"
            onClick={exportSvg}
            disabled={isBusy || isCancelled || !sketch}
          >
            Export SVG
          </button>
          {bridgeAvailable ? (
            <button
              type="button"
              onClick={sendToAgent}
              disabled={isBusy || isCancelled || !sketch}
              title="Save and send this sketch to the active pi session"
            >
              Save + Send to Agent
            </button>
          ) : null}
          <button
            type="button"
            className="cancel-button"
            onClick={cancelSketch}
            disabled={isBusy || isCancelled}
            title="Cancel this sketch without saving or sending it"
          >
            Cancel
          </button>
        </div>
        <p className={`status ${statusLevel}`} role="status">
          {status}
        </p>
      </header>
      <main className="canvas-wrap">
        {isCancelled ? (
          <div className="cancelled-panel">
            <h1>Sketch cancelled</h1>
            <p>
              Nothing was saved or sent to the agent. If this tab/window is
              still open, your browser blocked automatic closing and you can
              close it manually.
            </p>
          </div>
        ) : initialData ? (
          <Excalidraw
            excalidrawAPI={(api: ExcalidrawImperativeAPI) => {
              apiRef.current = api;
            }}
            initialData={initialData}
            name={title}
            UIOptions={{
              canvasActions: {
                export: false,
                loadScene: false,
                saveToActiveFile: false,
              },
            }}
          />
        ) : (
          <div className="loading-panel">Loading sketch…</div>
        )}
      </main>
    </div>
  );
}

function toInitialData(scene: unknown): ExcalidrawInitialDataState {
  if (!isObject(scene)) {
    return { elements: [], appState: {}, files: {} };
  }

  const sketchScene = scene as SketchScene;
  return {
    elements: sketchScene.elements ?? [],
    appState: sketchScene.appState ?? {},
    files: sketchScene.files ?? {},
  };
}

function sanitizeAppState(
  appState: ReturnType<ExcalidrawImperativeAPI["getAppState"]>,
): SketchScene["appState"] {
  const { collaborators: _collaborators, ...rest } = appState;
  return rest;
}

async function exportAsset(
  type: "png" | "svg",
  sketch: SketchRecord | null,
  api: ExcalidrawImperativeAPI | null,
  apiUrl: (path: string) => string,
  setStatus: (status: string) => void,
  setStatusLevel: (level: StatusLevel) => void,
) {
  if (!sketch) {
    return;
  }

  setStatusLevel("loading");
  setStatus(`Exporting ${type.toUpperCase()}…`);

  try {
    const assets = await renderAssets(api);
    const content = type === "png" ? assets.png : assets.svg;
    const response = await fetch(
      apiUrl(
        `/api/sketches/${encodeURIComponent(sketch.metadata.id)}/assets/${type}`,
      ),
      {
        method: "PUT",
        headers: {
          "content-type": type === "png" ? "image/png" : "image/svg+xml",
        },
        body: content,
      },
    );

    if (!response.ok) {
      throw new Error(await readErrorMessage(response));
    }

    downloadBlob(
      type === "png"
        ? assets.png
        : new Blob([assets.svg], { type: "image/svg+xml" }),
      `${sketch.metadata.id}.${type}`,
    );
    setStatus(`${type.toUpperCase()} exported.`);
    setStatusLevel("success");
  } catch (error) {
    setStatus(
      error instanceof Error
        ? error.message
        : `Export ${type.toUpperCase()} failed.`,
    );
    setStatusLevel("error");
  }
}

async function writeAsset(
  type: "png" | "svg",
  sketchId: string,
  content: Blob | string,
  apiUrl: (path: string) => string,
): Promise<void> {
  const response = await fetch(
    apiUrl(`/api/sketches/${encodeURIComponent(sketchId)}/assets/${type}`),
    {
      method: "PUT",
      headers: {
        "content-type": type === "png" ? "image/png" : "image/svg+xml",
      },
      body: content,
    },
  );

  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
}

async function renderAssets(api: ExcalidrawImperativeAPI | null) {
  if (!api) {
    throw new Error("Sketch canvas is not ready yet.");
  }

  const elements = api.getSceneElements();
  const appState = sanitizeAppState(api.getAppState());
  const files = api.getFiles();

  const png = await exportToBlob({
    elements,
    appState: { ...appState, exportWithDarkMode: false },
    files,
    mimeType: MIME_TYPES.png,
    exportPadding: 16,
    maxWidthOrHeight: 2048,
  });
  const svgElement = await exportToSvg({
    elements,
    appState: { ...appState, exportWithDarkMode: false },
    files,
    exportPadding: 16,
  });
  const svg = new XMLSerializer().serializeToString(svgElement);

  return { png, svg };
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string };
    return body.message ?? `${response.status} ${response.statusText}`;
  } catch {
    return `${response.status} ${response.statusText}`;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const rootElement = document.querySelector<HTMLDivElement>("#app");

if (!rootElement) {
  throw new Error("Missing #app root element");
}

createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
