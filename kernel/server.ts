import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { ConfigStore } from "./config.ts";
import { EventBus } from "./event-bus.ts";
import { resolveWorkspacePath, WorkspaceService } from "./workspace.ts";
import { SkillsService } from "./skills.ts";
import { PluginHost } from "./plugin-host.ts";
import { PiRuntime } from "./pi-runtime.ts";
import { readRuntimeInfo, type PaperPiRuntimeInfo } from "./runtime-info.ts";

const execFileAsync = promisify(execFile);

const RAW_MEDIA_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

export interface PaperPiKernel {
  app: Hono;
  config: ConfigStore;
  eventBus: EventBus;
  workspace: WorkspaceService;
  skills: SkillsService;
  pluginHost: PluginHost;
  piRuntime: PiRuntime;
  runtimeInfo: PaperPiRuntimeInfo;
  shutdown(): Promise<void>;
}

const SURFACE_I18N_SCRIPT = `(function () {
  if (window.PaperPiI18n) return;
  var state = { locale: "en", messages: {}, textOverrides: {}, compiled: [], listeners: [] };
  function tx(raw) {
    if (!raw) return raw;
    if (Object.prototype.hasOwnProperty.call(state.textOverrides, raw)) {
      return state.textOverrides[raw];
    }
    for (var i = 0; i < state.compiled.length; i++) {
      var item = state.compiled[i];
      if (item.re.test(raw)) return raw.replace(item.re, item.replace);
    }
    return raw;
  }
  function applyDom(root) {
    var scope = root || document;
    document.documentElement.lang = state.locale || "en";
    var titleKey = document.documentElement.getAttribute("data-i18n-title");
    if (titleKey) document.title = tx(titleKey);
    var nodes = scope.querySelectorAll("[data-i18n]");
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].textContent = tx(nodes[i].getAttribute("data-i18n"));
    }
    var phs = scope.querySelectorAll("[data-i18n-placeholder]");
    for (var j = 0; j < phs.length; j++) {
      phs[j].setAttribute("placeholder", tx(phs[j].getAttribute("data-i18n-placeholder")));
    }
    var titles = scope.querySelectorAll("[data-i18n-title]");
    for (var k = 0; k < titles.length; k++) {
      if (titles[k] === document.documentElement) continue;
      titles[k].setAttribute("title", tx(titles[k].getAttribute("data-i18n-title")));
    }
  }
  function ready() {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "paperpi:locale-ready" }, window.location.origin);
    }
  }
  window.addEventListener("message", function (e) {
    if (e.origin !== window.location.origin) return;
    var data = e.data;
    if (!data || data.type !== "paperpi:locale") return;
    state.locale = data.locale || "en";
    state.messages = data.messages || {};
    state.textOverrides = data.textOverrides || {};
    state.compiled = [];
    var patterns = data.patternOverrides || [];
    for (var i = 0; i < patterns.length; i++) {
      try { state.compiled.push({ re: new RegExp(patterns[i].pattern), replace: patterns[i].replace }); } catch (err) {}
    }
    applyDom(document);
    for (var j = 0; j < state.listeners.length; j++) {
      try { state.listeners[j](state.locale); } catch (err) {}
    }
  });
  window.PaperPiI18n = {
    tx: tx,
    getLocale: function () { return state.locale; },
    getMessages: function () { return state.messages; },
    applyDom: applyDom,
    onChange: function (fn) {
      if (typeof fn === "function") state.listeners.push(fn);
      return function () {
        state.listeners = state.listeners.filter(function (f) { return f !== fn; });
      };
    },
    ready: ready
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ready);
  } else {
    ready();
  }
})();
`;

const SURFACE_THEME_SCRIPT = `(function () {
  if (window.PaperPiTheme) return;
  var state = { theme: null, appliedKeys: [], listeners: [] };
  function clearApplied() {
    var root = document.documentElement;
    for (var i = 0; i < state.appliedKeys.length; i++) {
      root.style.removeProperty(state.appliedKeys[i]);
    }
    state.appliedKeys = [];
    root.removeAttribute("data-paperpi-theme");
    root.removeAttribute("data-theme-type");
    root.removeAttribute("data-pdf-mode");
    root.style.colorScheme = "";
  }
  function setVar(key, val) {
    if (!val) return;
    document.documentElement.style.setProperty(key, val);
    state.appliedKeys.push(key);
  }
  function applyTheme(theme) {
    state.theme = theme || null;
    clearApplied();
    if (theme) {
      var root = document.documentElement;
      root.setAttribute("data-paperpi-theme", "active");
      root.setAttribute("data-theme-type", theme.type || "light");
      root.setAttribute("data-pdf-mode", theme.pdfMode || "paper");
      root.style.colorScheme = (theme.type === "dark" || theme.type === "hc-dark") ? "dark" : "light";
      var vars = theme.cssVars || {};
      var keys = Object.keys(vars);
      for (var i = 0; i < keys.length; i++) {
        setVar(keys[i], vars[keys[i]]);
      }
      var syn = theme.syntax || {};
      if (syn.keyword) setVar("--syntax-keyword", syn.keyword);
      if (syn.typeName) setVar("--syntax-type", syn.typeName);
      if (syn.number) setVar("--syntax-number", syn.number);
      if (syn.comment) setVar("--syntax-comment", syn.comment);
      if (syn.bracket) setVar("--syntax-bracket", syn.bracket);
      if (syn.string) setVar("--syntax-string", syn.string);
      // Standard aliases consumed by LEGO-block iframe surfaces
      setVar("--bg-card", vars["--bg-surface"] || vars["--bg-editor"]);
      setVar("--bg-rail", vars["--bg-sidebar"]);
      setVar("--border", vars["--border-hairline"]);
      setVar("--border-strong", vars["--border-popover"]);
      setVar("--ink", vars["--ink-primary"]);
      setVar("--muted", vars["--ink-secondary"]);
      setVar("--ok-bg", vars["--status-ok-bg"]);
      setVar("--ok-ink", vars["--status-ok-fg"]);
      setVar("--warn-bg", vars["--status-warn-bg"]);
      setVar("--warn-ink", vars["--status-warn-fg"]);
      setVar("--accent-hover", vars["--accent-hover"] || vars["--accent"]);
      setVar("--accent-fg", vars["--accent-fg"] || "#FFFFFF");
      setVar("--accent-border", vars["--accent-border"] || vars["--border-hairline"]);
      setVar("--bg-subtle", vars["--bg-subtle"] || vars["--bg-chrome"]);
      setVar("--bg-hover", vars["--bg-hover"] || vars["--bg-tray"]);
      setVar("--bg-input", vars["--bg-input"] || vars["--bg-surface"] || vars["--bg-editor"]);
    }
    for (var j = 0; j < state.listeners.length; j++) {
      try { state.listeners[j](state.theme); } catch (err) {}
    }
  }
  function ready() {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "paperpi:theme-ready" }, window.location.origin);
    }
  }
  window.addEventListener("message", function (e) {
    if (e.origin !== window.location.origin) return;
    var data = e.data;
    if (!data || data.type !== "paperpi:theme") return;
    applyTheme(data.theme || null);
  });
  window.PaperPiTheme = {
    getTheme: function () { return state.theme; },
    applyTheme: applyTheme,
    onChange: function (fn) {
      if (typeof fn === "function") state.listeners.push(fn);
      return function () {
        state.listeners = state.listeners.filter(function (f) { return f !== fn; });
      };
    },
    ready: ready
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ready);
  } else {
    ready();
  }
})();
`;

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

function sseStreamResponse(
  handler: (
    emit: (payload: Record<string, unknown>) => void,
    signal: AbortSignal,
  ) => Promise<void>,
  requestSignal: AbortSignal,
): Response {
  const encoder = new TextEncoder();
  const abortController = new AbortController();
  const onReqAbort = () => abortController.abort();
  requestSignal.addEventListener("abort", onReqAbort);

  const stream = new ReadableStream({
    async start(controller) {
      const emit = (payload: Record<string, unknown>) => {
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(payload)}\n\n`),
          );
        } catch {
          // stream already closed
        }
      };

      try {
        await handler(emit, abortController.signal);
      } catch (err) {
        emit({
          type: "error",
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        requestSignal.removeEventListener("abort", onReqAbort);
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
    cancel() {
      abortController.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

export async function createPaperPiApp(opts?: {
  repoRoot?: string;
  workspaceRoot?: string;
  watch?: boolean;
}): Promise<PaperPiKernel> {
  const repoRoot = path.resolve(opts?.repoRoot || path.resolve(import.meta.dirname, ".."));
  const config = new ConfigStore(repoRoot, opts?.workspaceRoot);
  const eventBus = new EventBus();

  const sseClients = new Set<(chunk: string) => void>();
  const pushClientEvent = (type: string, payload: unknown) => {
    const line = `data: ${JSON.stringify({ type, payload, ts: Date.now() })}\n\n`;
    for (const send of sseClients) {
      send(line);
    }
  };

  const workspace = new WorkspaceService(
    config.getWorkspaceRoot(),
    eventBus,
    pushClientEvent,
  );
  if (opts?.watch !== false) {
    workspace.startWatcher();
  }

  const skills = new SkillsService();
  const pluginHost = new PluginHost({
    repoRoot,
    config,
    eventBus,
    workspace,
    pushClientEvent,
  });
  await pluginHost.loadAll();

  const piRuntime = new PiRuntime({
    config,
    eventBus,
    pluginHost,
    skills,
    pushClientEvent,
  });
  piRuntime.syncHttpProxy();
  pluginHost.setStreamCompletion((opts) => piRuntime.streamCompletion(opts));

  const app = new Hono();
  const runtimeInfo = readRuntimeInfo(repoRoot);

  // --- Health & Live Events ---
  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      workspaceRoot: workspace.getRoot(),
      pluginsLoaded: pluginHost.listPlugins().filter((p) => p.enabled).length,
      runtime: runtimeInfo,
    }),
  );

  app.get("/api/events", (c) => {
    const encoder = new TextEncoder();
    let sendFn: ((chunk: string) => void) | null = null;
    let heartbeat: NodeJS.Timeout | null = null;

    const stream = new ReadableStream({
      start(controller) {
        sendFn = (chunk: string) => {
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            if (sendFn) sseClients.delete(sendFn);
          }
        };
        sseClients.add(sendFn);
        sendFn(
          `data: ${JSON.stringify({ type: "connected", payload: { workspaceRoot: workspace.getRoot() } })}\n\n`,
        );
        heartbeat = setInterval(() => {
          sendFn?.(`: keepalive\n\n`);
        }, 25000);
      },
      cancel() {
        if (heartbeat) clearInterval(heartbeat);
        if (sendFn) sseClients.delete(sendFn);
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  });

  // --- Workspace & Files ---
  const buildWorkspacePayload = async () => {
    const root = workspace.getRoot();
    const savedMain = config.getPluginSettings("tectonic-compiler").mainFile;
    const meta = await workspace.detectProjectMetadata(
      typeof savedMain === "string" ? savedMain : undefined,
    );
    return {
      hasWorkspace: Boolean(root),
      workspaceRoot: root,
      workspaceName: root ? path.basename(root) || root : null,
      samplePaperPath: path.resolve(repoRoot, "sample-paper"),
      recentWorkspaces: config.getRecentWorkspaces(),
      ...meta,
    };
  };

  const countRootPaperFiles = async (dirAbs: string) => {
    let texCount = 0;
    let pdfCount = 0;
    try {
      const entries = await fsp.readdir(dirAbs, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isFile()) continue;
        if (/\.tex$/i.test(e.name)) texCount++;
        else if (/\.pdf$/i.test(e.name)) pdfCount++;
      }
    } catch {
      // ignore
    }
    return { texCount, pdfCount };
  };

  const switchToWorkspace = async (targetPath: string) => {
    const next = config.setWorkspaceRoot(targetPath);
    const stats = await countRootPaperFiles(next);
    config.recordRecentWorkspace(next, stats);
    workspace.setRoot(next);
    piRuntime.resetRuntimeCache();
    await pluginHost.reloadAll();
    await eventBus.emit("workspace:switched", { workspaceRoot: next });
    const payload = await buildWorkspacePayload();
    pushClientEvent("workspace:switched", payload);
    return payload;
  };

  app.get("/api/workspace", async (c) => c.json(await buildWorkspacePayload()));

  app.post("/api/workspace", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { path?: string };
    if (!body.path?.trim()) {
      return c.json({ error: "Missing workspace path" }, 400);
    }
    try {
      const payload = await switchToWorkspace(body.path.trim());
      return c.json(payload);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.post("/api/workspace/close", async (c) => {
    config.closeWorkspace();
    workspace.setRoot(null);
    piRuntime.resetRuntimeCache();
    await pluginHost.reloadAll();
    const payload = await buildWorkspacePayload();
    pushClientEvent("workspace:closed", payload);
    return c.json(payload);
  });

  app.post("/api/workspace/new", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      parentDir?: string;
      folderName?: string;
      title?: string;
    };
    const parentAbs = path.resolve(body.parentDir?.trim() || os.homedir());
    const cleanName = (body.folderName || "")
      .trim()
      .replace(/[\\/:*?"<>|]+/g, "-");
    if (!cleanName) {
      return c.json({ error: "Folder name is required." }, 400);
    }
    if (!fs.existsSync(parentAbs) || !fs.statSync(parentAbs).isDirectory()) {
      return c.json({ error: `Parent directory does not exist: ${parentAbs}` }, 400);
    }
    const targetDir = path.join(parentAbs, cleanName);
    if (fs.existsSync(targetDir)) {
      return c.json({ error: `Folder already exists: ${targetDir}` }, 400);
    }
    const paperTitle = (body.title || cleanName).trim();
    await fsp.mkdir(targetDir, { recursive: true });
    await fsp.writeFile(
      path.join(targetDir, "main.tex"),
      `\\documentclass[11pt]{article}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amsmath,amssymb}\n\\usepackage{graphicx}\n\n\\title{${paperTitle}}\n\\author{Author Name}\n\\date{}\n\n\\begin{document}\n\\maketitle\n\n\\begin{abstract}\nWrite your abstract here.\n\\end{abstract}\n\n\\section{Introduction}\nBegin your manuscript here.\n\n\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{document}\n`,
      "utf8",
    );
    await fsp.writeFile(path.join(targetDir, "references.bib"), "", "utf8");
    const payload = await switchToWorkspace(targetDir);
    return c.json(payload, 201);
  });

  app.delete("/api/workspace/recent", async (c) => {
    const queryPath = c.req.query("path")?.trim();
    const body = queryPath
      ? { path: queryPath }
      : ((await c.req.json().catch(() => ({}))) as { path?: string });
    if (!body.path?.trim()) {
      return c.json({ error: "path is required" }, 400);
    }
    const recentWorkspaces = config.removeRecentWorkspace(body.path.trim());
    return c.json({ recentWorkspaces });
  });

  app.patch("/api/workspace/recent/pin", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      path?: string;
      pinned?: boolean;
    };
    if (!body.path?.trim()) {
      return c.json({ error: "path is required" }, 400);
    }
    const recentWorkspaces = config.setRecentWorkspacePinned(
      body.path.trim(),
      Boolean(body.pinned),
    );
    return c.json({ recentWorkspaces });
  });

  app.get("/api/fs/browse", async (c) => {
    const rawDir = c.req.query("dir")?.trim();
    const homeDir = os.homedir();
    const wsRoot = workspace.getRoot();
    let currentDir = rawDir ? path.resolve(rawDir) : wsRoot || homeDir;
    try {
      if (!fs.existsSync(currentDir) || !fs.statSync(currentDir).isDirectory()) {
        currentDir = homeDir;
      }
    } catch {
      currentDir = homeDir;
    }

    const parentCandidate = path.dirname(currentDir);
    const parentDir = parentCandidate !== currentDir ? parentCandidate : null;

    const quickCandidates = [
      ...(wsRoot ? [{ label: "Current", path: wsRoot }] : []),
      { label: "Home", path: homeDir },
      { label: "Downloads", path: path.join(homeDir, "Downloads") },
      { label: "Desktop", path: path.join(homeDir, "Desktop") },
      { label: "Documents", path: path.join(homeDir, "Documents") },
    ];
    const seenQuick = new Set<string>();
    const quickPaths = quickCandidates.filter((q) => {
      const resolved = path.resolve(q.path);
      if (seenQuick.has(resolved) || !fs.existsSync(resolved)) return false;
      seenQuick.add(resolved);
      return true;
    });

    const dirents = await fsp
      .readdir(currentDir, { withFileTypes: true })
      .catch(() => [] as fs.Dirent[]);

    const entries: Array<{
      name: string;
      path: string;
      hasTex: boolean;
      hasPdf: boolean;
      texCount: number;
      pdfCount: number;
    }> = [];

    for (const d of dirents) {
      if (!d.isDirectory() || d.name.startsWith(".") || d.name === "node_modules") {
        continue;
      }
      const dirAbs = path.join(currentDir, d.name);
      let texCount = 0;
      let pdfCount = 0;
      try {
        const inner = await fsp.readdir(dirAbs);
        for (const f of inner) {
          if (/\.tex$/i.test(f)) texCount++;
          else if (/\.pdf$/i.test(f)) pdfCount++;
        }
      } catch {
        // unreadable subdirectory (e.g., macOS TCC protected folder)
      }
      entries.push({
        name: d.name,
        path: dirAbs,
        hasTex: texCount > 0,
        hasPdf: pdfCount > 0,
        texCount,
        pdfCount,
      });
    }

    entries.sort((a, b) => {
      if (a.hasTex !== b.hasTex) return a.hasTex ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return c.json({
      currentDir,
      parentDir,
      quickPaths,
      entries,
    });
  });

  app.post("/api/fs/pick-folder", async (c) => {
    if (process.platform !== "darwin") {
      return c.json({
        unsupported: true,
        error: "Native folder picker is only available on macOS; use the built-in browser.",
      });
    }
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        ["-e", 'POSIX path of (choose folder with prompt "Select Paper Project Folder")'],
        { timeout: 60_000 },
      );
      const chosen = stdout.trim().replace(/\/+$/, "");
      if (!chosen) return c.json({ cancelled: true });
      return c.json({ cancelled: false, path: chosen });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/User canceled|-128/i.test(msg)) {
        return c.json({ cancelled: true });
      }
      return c.json({ cancelled: false, unsupported: true, error: msg });
    }
  });

  app.get("/api/raw", async (c) => {
    const relPath = c.req.query("path");
    if (!relPath) return c.json({ error: "Missing path" }, 400);
    const wsRoot = workspace.getRoot();
    if (!wsRoot) return c.json({ error: "No workspace folder is open." }, 400);
    try {
      const abs = resolveWorkspacePath(wsRoot, relPath);
      if (!fs.existsSync(abs)) {
        return c.json({ error: "File not found" }, 404);
      }
      const ext = path.extname(abs).toLowerCase();
      const bytes = await fsp.readFile(abs);
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": RAW_MEDIA_MIME[ext] || "application/octet-stream",
          "Cache-Control": "no-store",
        },
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.get("/api/files", async (c) => {
    const tree = await workspace.listTree();
    return c.json({ tree });
  });

  app.get("/api/file", async (c) => {
    const relPath = c.req.query("path");
    if (!relPath) return c.json({ error: "Missing path query parameter" }, 400);
    try {
      const content = await workspace.readFile(relPath);
      return c.json({ path: relPath, content });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        404,
      );
    }
  });

  app.put("/api/file", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      path?: string;
      content?: string;
      silent?: boolean;
    };
    if (!body.path || typeof body.content !== "string") {
      return c.json({ error: "Missing path or content" }, 400);
    }
    try {
      await workspace.writeFile(body.path, body.content, { silent: body.silent });
      return c.json({ ok: true, path: body.path });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.post("/api/file", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      path?: string;
      content?: string;
    };
    if (!body.path?.trim()) return c.json({ error: "Missing path" }, 400);
    try {
      await workspace.createFile(body.path.trim(), body.content ?? "");
      return c.json({ ok: true, path: body.path.trim() }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.patch("/api/file/rename", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      oldPath?: string;
      newPath?: string;
    };
    if (!body.oldPath || !body.newPath) {
      return c.json({ error: "Missing oldPath or newPath" }, 400);
    }
    try {
      await workspace.renamePath(body.oldPath, body.newPath);
      return c.json({ ok: true });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.delete("/api/file", async (c) => {
    const relPath = c.req.query("path");
    if (!relPath) return c.json({ error: "Missing path" }, 400);
    try {
      await workspace.deletePath(relPath);
      return c.json({ ok: true });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.get("/api/outline", async (c) => {
    const file = c.req.query("file")?.trim();
    const scope = c.req.query("scope") || (file ? "file" : "project");
    if (scope === "file" && file) {
      const outline = await workspace.extractFileOutline(file, {
        includeInputs: c.req.query("inputs") === "true",
        includeParagraphs: c.req.query("paragraphs") !== "false",
      });
      return c.json({ outline, scope: "file", file });
    }
    const savedMain = config.getPluginSettings("tectonic-compiler").mainFile;
    const meta = await workspace.detectProjectMetadata(
      typeof savedMain === "string" ? savedMain : undefined,
    );
    const mainFile = c.req.query("main") || meta.activeMainFile || "main.tex";
    const outline = await workspace.extractOutline(mainFile);
    return c.json({ outline, scope: "project", mainFile });
  });

  // --- Academic Skills (.paperpi/skills/*.md) ---
  app.get("/api/skills", async (c) => {
    const items = await skills.listSkills(workspace.getRoot());
    return c.json({ skills: items });
  });

  app.get("/api/skills/:id", async (c) => {
    const wsRoot = workspace.getRoot();
    if (!wsRoot) return c.json({ error: "No workspace folder is open." }, 400);
    const item = await skills.getSkill(wsRoot, c.req.param("id"));
    if (!item) return c.json({ error: "Skill not found" }, 404);
    return c.json({ skill: item });
  });

  app.post("/api/skills", async (c) => {
    const wsRoot = workspace.getRoot();
    if (!wsRoot) return c.json({ error: "No workspace folder is open." }, 400);
    const body = (await c.req.json().catch(() => ({}))) as {
      id?: string;
      name?: string;
      description?: string;
      enabled?: boolean;
      scope?: "write" | "read" | "both";
      content?: string;
    };
    if (!body.name?.trim() && !body.id?.trim()) {
      return c.json({ error: "Skill name or id is required" }, 400);
    }
    const saved = await skills.saveSkill(wsRoot, {
      id: body.id || body.name || "new-skill",
      name: body.name || body.id || "New Skill",
      description: body.description,
      enabled: body.enabled ?? true,
      scope: body.scope ?? "both",
      content: body.content ?? "",
    });
    return c.json({ skill: saved }, 201);
  });

  app.put("/api/skills/:id", async (c) => {
    const wsRoot = workspace.getRoot();
    if (!wsRoot) return c.json({ error: "No workspace folder is open." }, 400);
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      description?: string;
      enabled?: boolean;
      scope?: "write" | "read" | "both";
      content?: string;
    };
    const saved = await skills.saveSkill(wsRoot, {
      id: c.req.param("id"),
      name: body.name || c.req.param("id"),
      description: body.description,
      enabled: body.enabled,
      scope: body.scope,
      content: body.content ?? "",
    });
    return c.json({ skill: saved });
  });

  app.post("/api/skills/:id/toggle", async (c) => {
    const wsRoot = workspace.getRoot();
    if (!wsRoot) return c.json({ error: "No workspace folder is open." }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { enabled?: boolean };
    const updated = await skills.toggleSkill(
      wsRoot,
      c.req.param("id"),
      Boolean(body.enabled),
    );
    if (!updated) return c.json({ error: "Skill not found" }, 404);
    return c.json({ skill: updated });
  });

  app.delete("/api/skills/:id", async (c) => {
    const wsRoot = workspace.getRoot();
    if (!wsRoot) return c.json({ error: "No workspace folder is open." }, 400);
    const deleted = await skills.deleteSkill(wsRoot, c.req.param("id"));
    if (!deleted) return c.json({ error: "Skill not found" }, 404);
    return c.json({ ok: true });
  });

  // --- Microkernel Plugin Control Plane ---
  app.get("/api/plugins", (c) =>
    c.json({
      plugins: pluginHost.listPlugins(),
      ui: pluginHost.getUIContributions(),
      commands: pluginHost.getActiveCommands().map(({ pluginId, command }) => ({
        pluginId,
        name: command.name,
        description: command.description,
        usage: command.usage,
      })),
    }),
  );

  app.get("/api/ui", (c) => c.json(pluginHost.getUIContributions()));

  app.get("/api/slots", (c) =>
    c.json({
      definitions: pluginHost.listSlots(),
      slots: pluginHost.getAllSlotsMap(),
    }),
  );

  app.get("/api/slots/:slotId", (c) => {
    const slotId = c.req.param("slotId");
    const definition =
      pluginHost.listSlots().find((s) => s.id === slotId) ?? null;
    return c.json({
      slotId,
      definition,
      contributions: pluginHost.getSlotContributions(slotId),
    });
  });

  app.get("/api/surface-i18n.js", () =>
    new Response(SURFACE_I18N_SCRIPT, {
      status: 200,
      headers: {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }),
  );

  app.get("/api/surface-theme.js", () =>
    new Response(SURFACE_THEME_SCRIPT, {
      status: 200,
      headers: {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }),
  );

  app.post("/api/plugins/reload", async (c) => {
    const plugins = await pluginHost.reloadAll();
    piRuntime.resetRuntimeCache();
    return c.json({ plugins, ui: pluginHost.getUIContributions() });
  });

  app.post("/api/plugins/scaffold", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { name?: string };
    try {
      const created = await pluginHost.scaffoldUserPlugin(
        body.name?.trim() || "Custom Plugin",
      );
      return c.json(created, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.post("/api/plugins/scaffold-sidecar", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { targetId?: string };
    if (!body.targetId?.trim()) {
      return c.json({ error: "targetId is required" }, 400);
    }
    try {
      const created = await pluginHost.scaffoldSidecarUpgrade(body.targetId.trim());
      return c.json(created, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.post("/api/pi-tools/:name", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const result = await pluginHost.invokePiTool(c.req.param("name"), body);
      return c.json({ ok: true, result });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        404,
      );
    }
  });

  app.put("/api/blocks/pin", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      blockId?: string;
      pinned?: boolean;
    };
    if (!body.blockId?.trim()) {
      return c.json({ error: "blockId is required" }, 400);
    }
    const pinnedBlocks = config.setBlockPinned(
      body.blockId.trim(),
      Boolean(body.pinned),
    );
    const ui = pluginHost.getUIContributions();
    pushClientEvent("plugins:updated", {
      plugins: pluginHost.listPlugins(),
      ui,
    });
    return c.json({ pinnedBlocks, ui });
  });

  app.post("/api/plugins/:id/toggle", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { enabled?: boolean };
    const plugin = await pluginHost.setPluginEnabled(
      c.req.param("id"),
      Boolean(body.enabled),
    );
    if (!plugin) return c.json({ error: "Plugin not found" }, 404);
    piRuntime.resetRuntimeCache();
    return c.json({ plugin, ui: pluginHost.getUIContributions() });
  });

  app.get("/api/plugins/:id/settings", (c) => {
    const id = c.req.param("id");
    return c.json({ settings: config.getPluginSettings(id) });
  });

  app.put("/api/plugins/:id/settings", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const settings = config.setPluginSettings(id, body);
    await pluginHost.reloadPlugin(id, body, settings);
    piRuntime.resetRuntimeCache();
    return c.json({ settings });
  });

  app.post("/api/commands/:name", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { args?: string };
    const res = await pluginHost.runCommand(c.req.param("name"), body.args || "");
    return c.json(res, res.ok ? 200 : 404);
  });

  // --- Config & Unified Pi Runtime ---
  app.get("/api/config", (c) => c.json(config.getPublicConfig()));

  const handlePiSettingsUpdate = async (body: {
    provider?: string;
    model?: string;
    rewriteModel?: string;
    baseUrl?: string;
    thinkingLevel?: string;
    httpProxy?: string;
    apiKeys?: Record<string, string | null>;
  }) => {
    await piRuntime.updatePiSettings(body);
    return {
      ...config.getPublicConfig(),
      pi: await piRuntime.getStatus(),
    };
  };

  app.put("/api/config", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      provider?: string;
      model?: string;
      rewriteModel?: string;
      baseUrl?: string;
      thinkingLevel?: string;
      httpProxy?: string;
      apiKeys?: Record<string, string | null>;
    };
    return c.json(await handlePiSettingsUpdate(body));
  });

  app.put("/api/pi/settings", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      provider?: string;
      model?: string;
      rewriteModel?: string;
      baseUrl?: string;
      thinkingLevel?: string;
      httpProxy?: string;
      apiKeys?: Record<string, string | null>;
    };
    return c.json(await handlePiSettingsUpdate(body));
  });

  app.get("/api/pi/status", async (c) => c.json(await piRuntime.getStatus()));

  app.post("/api/pi/reload", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      allowNetwork?: boolean;
      providers?: string[];
    };
    if (!body.allowNetwork) {
      await pluginHost.reloadAll();
    }
    return c.json(
      await piRuntime.reloadRuntime({
        allowNetwork: Boolean(body.allowNetwork),
        providers: Array.isArray(body.providers) ? body.providers : undefined,
      }),
    );
  });

  app.post("/api/pi/test", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      providerId?: string;
      modelId?: string;
    };
    const result = await piRuntime.testConnection(body);
    return c.json(result, result.ok ? 200 : 400);
  });

  // --- Pi CLI Native Login / Logout Flow Endpoints ---
  app.post("/api/pi/auth/login", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      providerId?: string;
      authType?: string;
      autoSelect?: boolean;
    };
    const providerId = body.providerId?.trim();
    const authType = body.authType;
    if (!providerId || (authType !== "oauth" && authType !== "api_key")) {
      return c.json(
        { error: "providerId and authType ('oauth' | 'api_key') are required" },
        400,
      );
    }
    try {
      const snapshot = await piRuntime.startLogin({
        providerId,
        authType,
        autoSelect: body.autoSelect,
      });
      return c.json(snapshot, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.get("/api/pi/auth/login/:sessionId", (c) => {
    const snapshot = piRuntime.getLoginSessionSnapshot(c.req.param("sessionId"));
    if (!snapshot) {
      return c.json({ error: "Login session not found" }, 404);
    }
    return c.json(snapshot);
  });

  app.get("/api/pi/auth/login/:sessionId/events", (c) => {
    const sessionId = c.req.param("sessionId");
    const snapshot = piRuntime.getLoginSessionSnapshot(sessionId);
    if (!snapshot) {
      return c.json({ error: "Login session not found" }, 404);
    }

    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;
    let heartbeat: NodeJS.Timeout | null = null;
    let closed = false;

    const stream = new ReadableStream({
      start(controller) {
        const closeStream = () => {
          if (closed) return;
          closed = true;
          if (heartbeat) {
            clearInterval(heartbeat);
            heartbeat = null;
          }
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
          try {
            controller.close();
          } catch {
            // already closed
          }
        };

        unsubscribe = piRuntime.subscribeLoginSession(sessionId, (ev) => {
          if (closed) return;
          try {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(ev)}\n\n`),
            );
          } catch {
            closeStream();
            return;
          }
          if (ev.type === "done") {
            closeStream();
          }
        });

        if (!closed) {
          heartbeat = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(": keepalive\n\n"));
            } catch {
              closeStream();
            }
          }, 20_000);
        }
      },
      cancel() {
        closed = true;
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  });

  app.post("/api/pi/auth/login/:sessionId/respond", async (c) => {
    const sessionId = c.req.param("sessionId");
    const body = (await c.req.json().catch(() => ({}))) as {
      promptId?: string;
      value?: unknown;
    };
    if (!body.promptId?.trim() || typeof body.value !== "string") {
      return c.json({ error: "promptId and string value are required" }, 400);
    }
    try {
      piRuntime.submitLoginPrompt(sessionId, body.promptId.trim(), body.value);
      return c.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, msg.includes("not found") ? 404 : 400);
    }
  });

  app.post("/api/pi/auth/login/:sessionId/cancel", (c) => {
    const sessionId = c.req.param("sessionId");
    const found = piRuntime.cancelLogin(sessionId);
    if (!found) {
      return c.json({ error: "Login session not found" }, 404);
    }
    return c.json({ ok: true });
  });

  app.post("/api/pi/auth/logout", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      providerId?: string;
    };
    if (!body.providerId?.trim()) {
      return c.json({ error: "providerId is required" }, 400);
    }
    try {
      const res = await piRuntime.logoutProvider(body.providerId.trim());
      return c.json(res);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.post("/api/pi/rewrite", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      file: string;
      selectedText: string;
      beforeContext?: string;
      afterContext?: string;
      instruction: string;
      skillId?: string;
      modelOverride?: string;
    };

    if (!body.selectedText?.trim()) {
      return c.json({ error: "selectedText is required" }, 400);
    }

    return sseStreamResponse(
      (emit, signal) => piRuntime.streamRewrite(body, emit, signal),
      c.req.raw.signal,
    );
  });

  app.get("/api/pi/sessions", async (c) => {
    const sessions = await piRuntime.listSessions();
    return c.json({ sessions });
  });

  app.post("/api/pi/sessions", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { name?: string };
    const session = piRuntime.createSession(body.name);
    return c.json({ session }, 201);
  });

  app.get("/api/pi/sessions/:id", (c) => {
    const session = piRuntime.getSessionState(c.req.param("id"));
    return c.json({ session });
  });

  app.post("/api/pi/sessions/:id/branch", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      targetEntryId?: string;
      label?: string;
    };
    const session = piRuntime.createBranch(c.req.param("id"), body);
    return c.json({ session });
  });

  app.post("/api/pi/sessions/:id/switch", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { leafId?: string };
    const session = piRuntime.switchBranch(
      c.req.param("id"),
      body.leafId || "root",
    );
    return c.json({ session });
  });

  app.post("/api/pi/sessions/:id/chat", async (c) => {
    const sessionId = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as {
      message?: string;
      mode?: "write" | "read";
      skillId?: string;
      contextFiles?: string[];
      regionImageBase64?: string;
      regionLabel?: string;
      modelOverride?: string;
    };

    if (!body.message?.trim()) {
      return c.json({ error: "message is required" }, 400);
    }

    return sseStreamResponse(
      (emit, signal) =>
        piRuntime.streamChatTurn(
          {
            sessionId,
            message: body.message!,
            mode: body.mode || "write",
            skillId: body.skillId,
            contextFiles: body.contextFiles,
            regionImageBase64: body.regionImageBase64,
            regionLabel: body.regionLabel,
            modelOverride: body.modelOverride,
          },
          emit,
          signal,
        ),
      c.req.raw.signal,
    );
  });

  // --- Dynamic Plugin Route Dispatch (/api/p/:pluginId/*) ---
  app.all("/api/p/:pluginId", async (c) => {
    const pluginId = c.req.param("pluginId");
    const query = c.req.query();
    const contentType = c.req.header("content-type") || "";
    const body =
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      contentType.includes("application/json")
        ? await c.req.json().catch(() => undefined)
        : undefined;
    return pluginHost.dispatchRoute({
      pluginId,
      method: c.req.method,
      subPath: "/",
      query,
      body,
      rawRequest: c.req.raw,
    });
  });

  app.all("/api/p/:pluginId/*", async (c) => {
    const pluginId = c.req.param("pluginId");
    const prefix = `/api/p/${pluginId}`;
    const subPath = c.req.path.slice(prefix.length) || "/";
    const query = c.req.query();
    const contentType = c.req.header("content-type") || "";
    const body =
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      contentType.includes("application/json")
        ? await c.req.json().catch(() => undefined)
        : undefined;
    return pluginHost.dispatchRoute({
      pluginId,
      method: c.req.method,
      subPath,
      query,
      body,
      rawRequest: c.req.raw,
    });
  });

  // --- Production Static Frontend Serving ---
  const distWeb = path.join(repoRoot, "dist", "web");
  if (fs.existsSync(distWeb)) {
    app.get("*", async (c) => {
      if (c.req.path.startsWith("/api/")) {
        return c.json({ error: "API route not found" }, 404);
      }
      const reqRel = c.req.path === "/" ? "index.html" : c.req.path.replace(/^\/+/, "");
      let filePath = path.resolve(distWeb, reqRel);
      if (!filePath.startsWith(distWeb) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distWeb, "index.html");
      }
      const ext = path.extname(filePath).toLowerCase();
      const buf = await fsp.readFile(filePath);
      return new Response(buf, {
        headers: {
          "Content-Type": STATIC_MIME[ext] || "application/octet-stream",
        },
      });
    });
  }

  return {
    app,
    config,
    eventBus,
    workspace,
    skills,
    pluginHost,
    piRuntime,
    runtimeInfo,
    async shutdown() {
      await piRuntime.shutdown();
      await workspace.stopWatcher();
      await pluginHost.disposeAll();
    },
  };
}

async function main() {
  const port = Number(process.env.PORT || 3001);
  const kernel = await createPaperPiApp();
  const server = serve({
    fetch: kernel.app.fetch,
    hostname: "127.0.0.1",
    port,
  });

  const rt = kernel.runtimeInfo;
  const tag =
    rt.env === "release"
      ? `release ${rt.releaseId || `v${rt.version}`}`
      : `${rt.env} v${rt.version}`;
  console.log(`[paperpi] (${tag}) listening on http://127.0.0.1:${port}`);
  console.log(`[paperpi] app root: ${rt.appRoot}`);
  console.log(`[paperpi] state dir: ${rt.stateDir}`);
  console.log(`[paperpi] active workspace: ${kernel.workspace.getRoot()}`);

  const stop = async () => {
    server.close();
    await kernel.shutdown();
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((err) => {
    console.error("[paperpi] fatal startup error:", err);
    process.exit(1);
  });
}
