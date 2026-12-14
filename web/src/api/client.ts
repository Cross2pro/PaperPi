import { pickFolderViaTauri } from "../desktop/tauri";
import type {
  AnnotationReply,
  CompileResult,
  DocumentSemanticMap,
  FileTreeNode,
  FsBrowseResponse,
  HealthResponse,
  LibraryPaper,
  OutlineItem,
  PaperAnnotation,
  PaperAnnotationPatch,
  PiLoginSessionSnapshot,
  PiLoginSessionStart,
  PiStatus,
  PluginInfoSnapshot,
  PublicConfig,
  SessionStateSnapshot,
  SkillItem,
  SyncTexInverseMatch,
  SyncTexMatch,
  UIContributions,
  WorkspaceInfo,
} from "../types";

export interface NetworkRequestMetric {
  ok: boolean;
  status: number;
  code?: string;
  durationMs: number;
  inFlight: number;
}

export interface PingResponse {
  ok: boolean;
  serverTs: number;
  remote: boolean;
  tunnelProtocol: string | null;
}

type NetworkMetricListener = (metric: NetworkRequestMetric) => void;
const metricListeners = new Set<NetworkMetricListener>();
const inFlightGets = new Map<string, Promise<unknown>>();
let inFlightCount = 0;

export function onNetworkMetric(listener: NetworkMetricListener): () => void {
  metricListeners.add(listener);
  return () => {
    metricListeners.delete(listener);
  };
}

function emitNetworkMetric(metric: NetworkRequestMetric): void {
  for (const fn of metricListeners) {
    try {
      fn(metric);
    } catch {
      // ignore listener errors
    }
  }
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  const canDedupe = method === "GET" && !init?.signal && url !== "/api/ping";
  if (canDedupe) {
    const existing = inFlightGets.get(url);
    if (existing) return existing as Promise<T>;
  }

  const run = (async () => {
    const started = typeof performance !== "undefined" ? performance.now() : Date.now();
    inFlightCount += 1;
    let recorded = false;
    try {
      const res = await fetch(url, init);
      const text = await res.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      const elapsed =
        (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;
      const code =
        data && typeof data === "object" && "code" in data
          ? String((data as { code: unknown }).code)
          : undefined;
      inFlightCount = Math.max(0, inFlightCount - 1);
      recorded = true;
      emitNetworkMetric({
        ok: res.ok,
        status: res.status,
        code,
        durationMs: Math.round(elapsed),
        inFlight: inFlightCount,
      });
      if (!res.ok) {
        const msg =
          data && typeof data === "object" && "error" in data
            ? String((data as { error: unknown }).error)
            : `HTTP ${res.status}`;
        throw new Error(msg);
      }
      return data as T;
    } catch (err) {
      if (!recorded) {
        const elapsed =
          (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;
        inFlightCount = Math.max(0, inFlightCount - 1);
        const isAbort = err instanceof DOMException && err.name === "AbortError";
        if (!isAbort) {
          emitNetworkMetric({
            ok: false,
            status: 0,
            durationMs: Math.round(elapsed),
            inFlight: inFlightCount,
          });
        }
      }
      throw err;
    }
  })();

  if (canDedupe) {
    inFlightGets.set(url, run);
    run.finally(() => {
      if (inFlightGets.get(url) === run) inFlightGets.delete(url);
    });
  }
  return run;
}

export async function consumeSSE(
  url: string,
  body: unknown,
  onEvent: (event: Record<string, unknown>) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr) continue;
      try {
        onEvent(JSON.parse(jsonStr) as Record<string, unknown>);
      } catch {
        // ignore malformed frame
      }
    }
  }
}

export const api = {
  ping: () => jsonFetch<PingResponse>("/api/ping", { cache: "no-store" }),
  getHealth: () => jsonFetch<HealthResponse>("/api/health"),
  getWorkspace: () => jsonFetch<WorkspaceInfo>("/api/workspace"),
  switchWorkspace: (path: string) =>
    jsonFetch<WorkspaceInfo>("/api/workspace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    }),
  closeWorkspace: () =>
    jsonFetch<WorkspaceInfo>("/api/workspace/close", { method: "POST" }),
  createProject: (opts: { parentDir?: string; folderName: string; title?: string }) =>
    jsonFetch<WorkspaceInfo>("/api/workspace/new", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts),
    }),
  removeRecentWorkspace: (path: string) =>
    jsonFetch<{ recentWorkspaces: WorkspaceInfo["recentWorkspaces"] }>(
      "/api/workspace/recent",
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      },
    ),
  pinRecentWorkspace: (path: string, pinned: boolean) =>
    jsonFetch<{ recentWorkspaces: WorkspaceInfo["recentWorkspaces"] }>(
      "/api/workspace/recent/pin",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, pinned }),
      },
    ),
  browseFs: (dir?: string) =>
    jsonFetch<FsBrowseResponse>(
      `/api/fs/browse${dir ? `?dir=${encodeURIComponent(dir)}` : ""}`,
    ),
  pickFolder: async () => {
    const nativePick = await pickFolderViaTauri();
    if (nativePick) return nativePick;
    return jsonFetch<{ cancelled?: boolean; unsupported?: boolean; path?: string; error?: string }>(
      "/api/fs/pick-folder",
      { method: "POST" },
    );
  },

  getFiles: () => jsonFetch<{ tree: FileTreeNode[] }>("/api/files"),
  getFile: (path: string) =>
    jsonFetch<{ path: string; content: string }>(
      `/api/file?path=${encodeURIComponent(path)}`,
    ),
  saveFile: (path: string, content: string) =>
    jsonFetch<{ ok: boolean }>("/api/file", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, content }),
    }),
  createFile: (path: string, content = "") =>
    jsonFetch<{ ok: boolean; path: string }>("/api/file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, content }),
    }),
  deleteFile: (path: string) =>
    jsonFetch<{ ok: boolean }>(`/api/file?path=${encodeURIComponent(path)}`, {
      method: "DELETE",
    }),
  getOutline: (opts?: { main?: string; file?: string; scope?: "file" | "project" }) => {
    const qs = new URLSearchParams();
    if (opts?.main) qs.set("main", opts.main);
    if (opts?.file) qs.set("file", opts.file);
    if (opts?.scope) qs.set("scope", opts.scope);
    const suffix = qs.toString();
    return jsonFetch<{ outline: OutlineItem[] }>(
      `/api/outline${suffix ? `?${suffix}` : ""}`,
    );
  },

  // Plugins & UI control plane
  getPlugins: () =>
    jsonFetch<{
      plugins: PluginInfoSnapshot[];
      ui: UIContributions;
      commands: Array<{ pluginId: string; name: string; description: string; usage?: string }>;
    }>("/api/plugins"),
  reloadPlugins: () =>
    jsonFetch<{ plugins: PluginInfoSnapshot[]; ui: UIContributions }>(
      "/api/plugins/reload",
      { method: "POST" },
    ),
  scaffoldPlugin: (name: string) =>
    jsonFetch<{ relPath: string; plugins: PluginInfoSnapshot[] }>(
      "/api/plugins/scaffold",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      },
    ),
  scaffoldSidecar: (targetId: string) =>
    jsonFetch<{ relPath: string; plugins: PluginInfoSnapshot[] }>(
      "/api/plugins/scaffold-sidecar",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetId }),
      },
    ),
  invokePiTool: (toolName: string, args: Record<string, unknown> = {}) =>
    jsonFetch<{ ok: boolean; result?: unknown; error?: string }>(
      `/api/pi-tools/${encodeURIComponent(toolName)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args),
      },
    ),
  pinBlock: (blockId: string, pinned: boolean) =>
    jsonFetch<{ pinnedBlocks: Record<string, boolean>; ui: UIContributions }>(
      "/api/blocks/pin",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blockId, pinned }),
      },
    ),
  togglePlugin: (id: string, enabled: boolean) =>
    jsonFetch<{ plugin: PluginInfoSnapshot; ui: UIContributions }>(
      `/api/plugins/${encodeURIComponent(id)}/toggle`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      },
    ),
  getPluginSettings: (id: string) =>
    jsonFetch<{ settings: Record<string, unknown> }>(
      `/api/plugins/${encodeURIComponent(id)}/settings`,
    ),
  updatePluginSettings: (id: string, patch: Record<string, unknown>) =>
    jsonFetch<{ settings: Record<string, unknown> }>(
      `/api/plugins/${encodeURIComponent(id)}/settings`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      },
    ),
  callPluginRoute: <T = unknown>(route: string, method = "POST", body?: unknown) =>
    jsonFetch<T>(route, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  runCommand: (name: string, args = "") =>
    jsonFetch<{ ok: boolean; result?: unknown; error?: string }>(
      `/api/commands/${encodeURIComponent(name)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ args }),
      },
    ),

  // Compiler & SyncTeX plugin routes
  getCompileStatus: () =>
    jsonFetch<{
      compiling: boolean;
      pdfReady: boolean;
      tectonic: { detected: boolean; path: string | null; version: string | null };
      latexmk: { detected: boolean; path: string | null; version: string | null };
      lastCompile: CompileResult | null;
    }>("/api/p/tectonic-compiler/status"),
  compilePaper: (opts?: { mainFile?: string; engine?: string }) =>
    jsonFetch<CompileResult>("/api/p/tectonic-compiler/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts || {}),
    }),
  getSyncTexElements: (mainFile?: string) =>
    jsonFetch<{ map: DocumentSemanticMap }>(
      `/api/p/synctex-bridge/elements${mainFile ? `?file=${encodeURIComponent(mainFile)}` : ""}`,
    ),
  getSyncTexElementsForPdf: (pdfRelPath: string) =>
    jsonFetch<{ matched: boolean; reason?: string; map?: DocumentSemanticMap }>(
      `/api/p/synctex-bridge/elements-for-pdf?pdf=${encodeURIComponent(pdfRelPath)}`,
    ),
  synctexForward: (file: string, line: number, mainFile?: string) =>
    jsonFetch<{ match: SyncTexMatch | null }>(
      `/api/p/synctex-bridge/forward?file=${encodeURIComponent(file)}&line=${line}${mainFile ? `&mainFile=${encodeURIComponent(mainFile)}` : ""}`,
    ),
  synctexInverse: (page: number, x: number, y: number, mainFile?: string) =>
    jsonFetch<{ match: SyncTexInverseMatch | null }>(
      `/api/p/synctex-bridge/inverse?page=${page}&x=${x}&y=${y}${mainFile ? `&mainFile=${encodeURIComponent(mainFile)}` : ""}`,
    ),

  // Reference Library plugin routes (literature-hub)
  getLibraryPapers: () =>
    jsonFetch<{ papers: LibraryPaper[] }>("/api/p/literature-hub/papers"),
  uploadLibraryPdf: async (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return jsonFetch<{ paper: LibraryPaper; papers: LibraryPaper[] }>(
      "/api/p/literature-hub/upload",
      { method: "POST", body: fd },
    );
  },
  importArxiv: (arxivId: string) =>
    jsonFetch<{
      paper: LibraryPaper;
      bibtexKey: string;
      bibAdded: boolean;
      papers: LibraryPaper[];
    }>("/api/p/literature-hub/arxiv", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ arxivId }),
    }),
  getAnnotations: (paperId: string) =>
    jsonFetch<{ annotations: PaperAnnotation[] }>(
      `/api/p/literature-hub/papers/${encodeURIComponent(paperId)}/annotations`,
    ),
  createAnnotation: (
    paperId: string,
    ann: Omit<PaperAnnotation, "id" | "paperId" | "createdAt"> & {
      imageBase64?: string;
    },
  ) =>
    jsonFetch<{ annotation: PaperAnnotation }>(
      `/api/p/literature-hub/papers/${encodeURIComponent(paperId)}/annotations`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ann),
      },
    ),
  updateAnnotation: (
    paperId: string,
    annId: string,
    patch: PaperAnnotationPatch,
  ) =>
    jsonFetch<{ annotation: PaperAnnotation }>(
      `/api/p/literature-hub/papers/${encodeURIComponent(paperId)}/annotations/${encodeURIComponent(annId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      },
    ),
  addAnnotationReply: (
    paperId: string,
    annId: string,
    body: string,
    author?: string,
  ) =>
    jsonFetch<{ annotation: PaperAnnotation; reply: AnnotationReply }>(
      `/api/p/literature-hub/papers/${encodeURIComponent(paperId)}/annotations/${encodeURIComponent(annId)}/replies`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body, author }),
      },
    ),
  updateAnnotationReply: (
    paperId: string,
    annId: string,
    replyId: string,
    body: string,
  ) =>
    jsonFetch<{ annotation: PaperAnnotation }>(
      `/api/p/literature-hub/papers/${encodeURIComponent(paperId)}/annotations/${encodeURIComponent(annId)}/replies/${encodeURIComponent(replyId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      },
    ),
  deleteAnnotationReply: (paperId: string, annId: string, replyId: string) =>
    jsonFetch<{ ok: boolean; annotation: PaperAnnotation }>(
      `/api/p/literature-hub/papers/${encodeURIComponent(paperId)}/annotations/${encodeURIComponent(annId)}/replies/${encodeURIComponent(replyId)}`,
      { method: "DELETE" },
    ),
  deleteAnnotation: (paperId: string, annId: string) =>
    jsonFetch<{ ok: boolean }>(
      `/api/p/literature-hub/papers/${encodeURIComponent(paperId)}/annotations/${encodeURIComponent(annId)}`,
      { method: "DELETE" },
    ),

  // Skills
  getSkills: () => jsonFetch<{ skills: SkillItem[] }>("/api/skills"),
  saveSkill: (skill: Partial<SkillItem> & { name: string; content: string }) =>
    jsonFetch<{ skill: SkillItem }>("/api/skills", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(skill),
    }),
  toggleSkill: (id: string, enabled: boolean) =>
    jsonFetch<{ skill: SkillItem }>(
      `/api/skills/${encodeURIComponent(id)}/toggle`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      },
    ),
  deleteSkill: (id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/skills/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  // Config & Pi Agent
  getConfig: () => jsonFetch<PublicConfig>("/api/config"),
  updateConfig: (patch: {
    provider?: string;
    model?: string;
    rewriteModel?: string;
    baseUrl?: string;
    thinkingLevel?: string;
    httpProxy?: string;
    apiKeys?: Record<string, string | null>;
  }) =>
    jsonFetch<PublicConfig & { pi?: PiStatus }>("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
  getPiStatus: () => jsonFetch<PiStatus>("/api/pi/status"),
  reloadPiRuntime: (opts?: { allowNetwork?: boolean; providers?: string[] }) =>
    jsonFetch<PiStatus>("/api/pi/reload", {
      method: "POST",
      headers: opts ? { "Content-Type": "application/json" } : undefined,
      body: opts ? JSON.stringify(opts) : undefined,
    }),
  testPiConnection: (opts?: { providerId?: string; modelId?: string }) =>
    jsonFetch<{ ok: boolean; message: string; latencyMs?: number }>(
      "/api/pi/test",
      {
        method: "POST",
        headers: opts ? { "Content-Type": "application/json" } : undefined,
        body: opts ? JSON.stringify(opts) : undefined,
      },
    ),
  startPiLogin: (opts: {
    providerId: string;
    authType: "oauth" | "api_key";
    autoSelect?: boolean;
  }) =>
    jsonFetch<PiLoginSessionStart>("/api/pi/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts),
    }),
  getPiLoginSession: (sessionId: string) =>
    jsonFetch<PiLoginSessionSnapshot>(
      `/api/pi/auth/login/${encodeURIComponent(sessionId)}`,
    ),
  submitPiLoginPrompt: (sessionId: string, promptId: string, value: string) =>
    jsonFetch<{ ok: boolean }>(
      `/api/pi/auth/login/${encodeURIComponent(sessionId)}/respond`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ promptId, value }),
      },
    ),
  cancelPiLogin: (sessionId: string) =>
    jsonFetch<{ ok: boolean }>(
      `/api/pi/auth/login/${encodeURIComponent(sessionId)}/cancel`,
      { method: "POST" },
    ),
  logoutPiProvider: (providerId: string) =>
    jsonFetch<{
      ok: boolean;
      providerId: string;
      providerName: string;
      authType?: "api_key" | "oauth";
      message: string;
      status: PiStatus;
    }>("/api/pi/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerId }),
    }),
  getSessions: () =>
    jsonFetch<{
      sessions: Array<{
        id: string;
        name: string;
        messageCount: number;
        modified: string;
        preview: string;
      }>;
    }>("/api/pi/sessions"),
  createSession: (name?: string) =>
    jsonFetch<{ session: SessionStateSnapshot }>("/api/pi/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }),
  getSession: (id: string) =>
    jsonFetch<{ session: SessionStateSnapshot }>(
      `/api/pi/sessions/${encodeURIComponent(id)}`,
    ),
  renameSession: (id: string, name: string) =>
    jsonFetch<{ session: SessionStateSnapshot }>(
      `/api/pi/sessions/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      },
    ),
  deleteSession: (id: string) =>
    jsonFetch<{ ok: boolean; deleted?: boolean }>(
      `/api/pi/sessions/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  branchSession: (id: string, targetEntryId?: string, label?: string) =>
    jsonFetch<{ session: SessionStateSnapshot }>(
      `/api/pi/sessions/${encodeURIComponent(id)}/branch`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetEntryId, label }),
      },
    ),
  switchSessionBranch: (id: string, leafId: string) =>
    jsonFetch<{ session: SessionStateSnapshot }>(
      `/api/pi/sessions/${encodeURIComponent(id)}/switch`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leafId }),
      },
    ),
};
