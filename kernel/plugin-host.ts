import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import type { Provider } from "@earendil-works/pi-ai";
import {
  getAgentDir,
  type ExtensionFactory,
  type ProviderConfig,
} from "@earendil-works/pi-coding-agent";
import {
  composeLocalePack,
  composeThemeState,
  serveFileResponse,
  type EditorActionContribution,
  type LocaleFragment,
  type LocaleFragmentContribution,
  type LocalePackContribution,
  type PaperPiEventMap,
  type PaperPiPlugin,
  type PaperPiPluginAPI,
  type PaperPiSurfaceSpec,
  type PiExtensionSummary,
  type PiHarnessAgentOptions,
  type PiHarnessAgentResult,
  type PiHarnessClient,
  type PiHarnessCompleteOptions,
  type PiHarnessCompleteResult,
  type PiHarnessDynamicProviderConfig,
  type PiHarnessSkillInfo,
  type PiHarnessStatus,
  type PiModelTarget,
  type PipeHookName,
  type PipeRegisterOptions,
  type PluginCommandDef,
  type PluginContext,
  type PluginManifest,
  type PluginRouteHandler,
  type PluginSettingsSchema,
  type PluginToolDef,
  type PluginUIContributions,
  type ProvideServiceOptions,
  type ReaderActionContribution,
  type ResolvedThemeState,
  type RunPipeOptions,
  type SlotContribution,
  type SlotDefinition,
  type StatusPillContribution,
  type ThemeAppearance,
  type ThemeContribution,
  type ThemePackContribution,
  type WorkspaceBlockContribution,
} from "../sdk/index.ts";
import type { ConfigStore } from "./config.ts";
import type { EventBus } from "./event-bus.ts";
import { PiExtensionBridge, type LoadedPiExtensionRecord } from "./pi-bridge.ts";
import { resolveWorkspacePath, type WorkspaceService } from "./workspace.ts";

export type PluginKind =
  | "pi-extension"
  | "pi-upgraded"
  | "sidecar-surface"
  | "paperpi-plugin";

export type StreamCompletionFn = PluginContext["streamPiCompletion"];

export interface PiHarnessRuntimeBridge {
  getStatus(): Promise<PiHarnessStatus>;
  testConnection(target?: PiModelTarget): Promise<{
    ok: boolean;
    message: string;
    providerId?: string;
    modelId?: string;
    latencyMs?: number;
  }>;
  complete(opts: PiHarnessCompleteOptions): Promise<PiHarnessCompleteResult>;
  runAgent(opts: PiHarnessAgentOptions): Promise<PiHarnessAgentResult>;
  listSkills(): Promise<PiHarnessSkillInfo[]>;
  getSkill(skillId: string): Promise<PiHarnessSkillInfo | null>;
  listSessions(): Promise<
    Array<{
      id: string;
      name: string;
      messageCount: number;
      modified: string;
      preview: string;
    }>
  >;
  onProvidersChanged?: () => void;
}

interface RegisteredRoute {
  pluginId: string;
  method: string;
  pattern: string;
  regex: RegExp;
  paramNames: string[];
  handler: PluginRouteHandler;
}

export interface PluginInfoSnapshot {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  kind: PluginKind;
  enhances?: string;
  enhancesTargets?: string[];
  requires?: string[];
  waitingOn?: string[];
  provides?: string[];
  slotsDefined?: string[];
  slotsContributed?: string[];
  builtin: boolean;
  enabled: boolean;
  sourcePath: string;
  error?: string;
  tools: Array<{ name: string; description: string; source: "pi" | "paperpi" }>;
  commands: Array<{ name: string; description: string; usage?: string }>;
  routes: Array<{ method: string; path: string }>;
  hooks: string[];
  piHandlers: string[];
  ui: {
    statusPills: StatusPillContribution[];
    readerActions: ReaderActionContribution[];
    editorActions: EditorActionContribution[];
    workspaceBlocks: WorkspaceBlockContribution[];
    settingsSchema?: PluginSettingsSchema;
    localePacks: Array<{ locale: string; label: string }>;
    locales: string[];
    themePacks?: Array<{ id: string; name: string; type: ThemeAppearance }>;
    themes?: string[];
  };
}

interface ActivePluginState {
  manifest: PluginManifest;
  kind: PluginKind;
  enhances?: string;
  enhancesTargets: string[];
  requires: string[];
  sourcePath: string;
  builtin: boolean;
  piRecord?: LoadedPiExtensionRecord;
  tools: PluginToolDef[];
  commands: PluginCommandDef[];
  routes: RegisteredRoute[];
  hooks: string[];
  slotsDefined: SlotDefinition[];
  slotContributions: SlotContribution[];
  servicesProvided: string[];
  unsubscribers: Array<() => void>;
  disposeCallbacks: Array<() => void | Promise<void>>;
  settingsChangeCallbacks: Array<
    (
      patch: Record<string, unknown>,
      fullSettings: Record<string, unknown>,
    ) => void | Promise<void>
  >;
  ui: {
    statusPills: StatusPillContribution[];
    readerActions: ReaderActionContribution[];
    editorActions: EditorActionContribution[];
    workspaceBlocks: WorkspaceBlockContribution[];
    settingsSchema?: PluginSettingsSchema;
    localePacks: LocalePackContribution[];
    localeFragments: Record<string, LocaleFragment>;
    themePacks: ThemePackContribution[];
    themes: ThemeContribution[];
  };
}

interface DiscoveredPluginEntry {
  id: string;
  sourcePath: string;
  builtin: boolean;
  kind: PluginKind;
  enhances?: string;
  enhancesTargets: string[];
  requires: string[];
  piFactory?: ExtensionFactory;
  surface?: PaperPiSurfaceSpec;
  legacyPlugin?: PaperPiPlugin;
  loadError?: string;
}

function normalizeStringList(val: string | string[] | undefined): string[] {
  if (!val) return [];
  const arr = Array.isArray(val) ? val : [val];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    const trimmed = typeof item === "string" ? item.trim() : "";
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function isWithinDir(target: string, base: string): boolean {
  const resolvedTarget = path.resolve(target);
  const resolvedBase = path.resolve(base);
  return (
    resolvedTarget === resolvedBase ||
    resolvedTarget.startsWith(resolvedBase + path.sep)
  );
}

function sortPluginActivationOrder(
  entries: DiscoveredPluginEntry[],
): DiscoveredPluginEntry[] {
  const sortedEntries = [...entries].sort((a, b) => a.id.localeCompare(b.id));
  const byId = new Map(sortedEntries.map((e) => [e.id, e]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const warnedCycles = new Set<string>();
  const ordered: DiscoveredPluginEntry[] = [];

  const visit = (entry: DiscoveredPluginEntry) => {
    if (visited.has(entry.id)) return;
    if (visiting.has(entry.id)) {
      if (!warnedCycles.has(entry.id)) {
        warnedCycles.add(entry.id);
        console.warn(
          `[plugin-host] Dependency cycle detected involving "${entry.id}"; breaking cycle deterministically.`,
        );
      }
      return;
    }
    visiting.add(entry.id);
    for (const depId of [...entry.requires, ...entry.enhancesTargets]) {
      const dep = byId.get(depId);
      if (dep) visit(dep);
    }
    visiting.delete(entry.id);
    visited.add(entry.id);
    ordered.push(entry);
  };

  for (const entry of sortedEntries) {
    visit(entry);
  }
  return ordered;
}

function findRequiresCycleMessages(
  entries: DiscoveredPluginEntry[],
): Map<string, string> {
  const sorted = [...entries].sort((a, b) => a.id.localeCompare(b.id));
  const byId = new Map(sorted.map((e) => [e.id, e]));
  const visited = new Set<string>();
  const stack: string[] = [];
  const messages = new Map<string, string>();

  const dfs = (entry: DiscoveredPluginEntry) => {
    if (visited.has(entry.id)) return;
    const stackIdx = stack.indexOf(entry.id);
    if (stackIdx !== -1) {
      const cycle = [...stack.slice(stackIdx), entry.id];
      const msg = `Dependency cycle in requires: ${cycle.join(" -> ")}`;
      for (const memberId of cycle) {
        if (!messages.has(memberId)) {
          messages.set(memberId, msg);
        }
      }
      return;
    }
    stack.push(entry.id);
    for (const depId of entry.requires) {
      const dep = byId.get(depId);
      if (dep) dfs(dep);
    }
    stack.pop();
    visited.add(entry.id);
  };

  for (const entry of sorted) {
    dfs(entry);
  }
  return messages;
}

const VIEW_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

function compileRoutePattern(pattern: string): { regex: RegExp; paramNames: string[] } {
  const normalized = pattern.startsWith("/") ? pattern : `/${pattern}`;
  const paramNames: string[] = [];
  const segments = normalized.split("/").map((seg) => {
    if (seg === "*") {
      paramNames.push("wildcard");
      return "(.*)";
    }
    if (seg.startsWith(":")) {
      paramNames.push(seg.slice(1));
      return "([^/]+)";
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return {
    regex: new RegExp(`^${segments.join("/")}$`),
    paramNames,
  };
}

function scanDirectoryForModules(
  dirPath: string,
  builtin: boolean,
  seen: Set<string>,
  out: Array<{ sourcePath: string; builtin: boolean }>,
): void {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const abs = path.resolve(dirPath, entry.name);
    if (entry.isFile() && /\.(ts|js|mts|mjs)$/.test(entry.name)) {
      if (!seen.has(abs)) {
        seen.add(abs);
        out.push({ sourcePath: abs, builtin });
      }
    } else if (entry.isDirectory()) {
      const idxTs = path.resolve(abs, "index.ts");
      const idxJs = path.resolve(abs, "index.js");
      const pick = fs.existsSync(idxTs) ? idxTs : fs.existsSync(idxJs) ? idxJs : null;
      if (pick && !seen.has(pick)) {
        seen.add(pick);
        out.push({ sourcePath: pick, builtin });
      }
    }
  }
}

export class PluginHost {
  private repoRoot: string;
  private config: ConfigStore;
  private eventBus: EventBus;
  private workspace: WorkspaceService;
  private pushClientEvent: (type: string, payload: unknown) => void;
  private piBridge = new PiExtensionBridge();
  private streamCompletionImpl: StreamCompletionFn | null = null;
  private piHarnessBridge: PiHarnessRuntimeBridge | null = null;

  private discovered = new Map<string, DiscoveredPluginEntry>();
  private active = new Map<string, ActivePluginState>();
  private runtimeErrors = new Map<string, string>();
  private waitingOn = new Map<string, string[]>();
  private services = new Map<string, { pluginId: string; impl: unknown }>();
  private dynamicProviders = new Map<
    string,
    { pluginId: string; name: string; config: ProviderConfig }
  >();

  constructor(opts: {
    repoRoot: string;
    config: ConfigStore;
    eventBus: EventBus;
    workspace: WorkspaceService;
    pushClientEvent: (type: string, payload: unknown) => void;
  }) {
    this.repoRoot = path.resolve(opts.repoRoot);
    this.config = opts.config;
    this.eventBus = opts.eventBus;
    this.workspace = opts.workspace;
    this.pushClientEvent = opts.pushClientEvent;
  }

  setStreamCompletion(fn: StreamCompletionFn): void {
    this.streamCompletionImpl = fn;
  }

  setPiHarnessBridge(bridge: PiHarnessRuntimeBridge): void {
    this.piHarnessBridge = bridge;
  }

  private registerDynamicProvider(
    pluginId: string,
    providerId: string,
    cfg: PiHarnessDynamicProviderConfig,
  ): () => void {
    const cleanId = providerId.trim();
    if (!cleanId) {
      throw new Error("Dynamic provider id must not be empty.");
    }
    const cleanBaseUrl = cfg.baseUrl.trim().replace(/\/+$/, "");
    const rawKey = cfg.apiKey?.trim() || "paperpi-local-no-key";
    const escapedKey = rawKey.replace(/\$/g, "$$$$").replace(/^!/, "$!");
    const providerConfig: ProviderConfig = {
      name: cfg.name?.trim() || cleanId,
      baseUrl: cleanBaseUrl,
      api: cfg.api,
      apiKey: escapedKey,
      ...(cfg.headers && Object.keys(cfg.headers).length > 0
        ? { headers: cfg.headers }
        : {}),
      models: (cfg.models || []).map((m) => ({
        id: m.id.trim(),
        name: m.name?.trim() || m.id.trim(),
        api: cfg.api,
        baseUrl: cleanBaseUrl,
        reasoning: Boolean(m.reasoning),
        input: m.vision === false ? ["text"] : ["text", "image"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: m.contextWindow ?? 128_000,
        maxTokens: m.maxTokens ?? 16_384,
      })),
    };
    const entry = { pluginId, name: cleanId, config: providerConfig };
    this.dynamicProviders.set(cleanId, entry);
    this.piHarnessBridge?.onProvidersChanged?.();
    return () => {
      if (this.dynamicProviders.get(cleanId) === entry) {
        this.dynamicProviders.delete(cleanId);
        this.piHarnessBridge?.onProvidersChanged?.();
      }
    };
  }

  private removeDynamicProvidersForPlugin(pluginId: string): void {
    let removed = false;
    for (const [key, entry] of [...this.dynamicProviders.entries()]) {
      if (entry.pluginId === pluginId) {
        this.dynamicProviders.delete(key);
        removed = true;
      }
    }
    if (removed) {
      this.piHarnessBridge?.onProvidersChanged?.();
    }
  }

  private createJitiLoader() {
    const resolver = createJiti(import.meta.url);
    const resolveEsm = (id: string) => fileURLToPath(resolver.esmResolve(id));

    const repoSdk = path.resolve(this.repoRoot, "sdk", "index.ts");
    const fallbackSdk = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "sdk",
      "index.ts",
    );
    const sdkEntry = fs.existsSync(repoSdk) ? repoSdk : fallbackSdk;
    const piCodingAgentEntry = resolveEsm("@earendil-works/pi-coding-agent");
    const piAiEntry = resolveEsm("@earendil-works/pi-ai");
    const piAiCompatEntry = resolveEsm("@earendil-works/pi-ai/compat");
    const piAiModelsEntry = resolveEsm("@earendil-works/pi-ai/models");
    const typeboxEntry = resolveEsm("typebox");

    return createJiti(import.meta.url, {
      moduleCache: false,
      fsCache: false,
      alias: {
        "paperpi/sdk": sdkEntry,
        "@earendil-works/pi-coding-agent": piCodingAgentEntry,
        "@mariozechner/pi-coding-agent": piCodingAgentEntry,
        "@earendil-works/pi-ai": piAiEntry,
        "@earendil-works/pi-ai/compat": piAiCompatEntry,
        "@earendil-works/pi-ai/models": piAiModelsEntry,
        "@mariozechner/pi-ai": piAiCompatEntry,
        typebox: typeboxEntry,
        "@sinclair/typebox": typeboxEntry,
      },
    });
  }

  private scanPluginFiles(): Array<{ sourcePath: string; builtin: boolean }> {
    const found: Array<{ sourcePath: string; builtin: boolean }> = [];
    const seen = new Set<string>();
    const ws = this.workspace.getRoot();

    // 1. Built-in Pi extensions & PaperPi surfaces
    scanDirectoryForModules(path.join(this.repoRoot, "plugins"), true, seen, found);
    // 2. Global Pi user extensions (~/.pi/agent/extensions)
    scanDirectoryForModules(path.join(getAgentDir(), "extensions"), false, seen, found);
    // 3. Project-scoped extensions & PaperPi plugins (when a workspace folder is open)
    if (ws) {
      scanDirectoryForModules(path.join(ws, ".pi", "extensions"), false, seen, found);
      scanDirectoryForModules(path.join(ws, ".paperpi", "extensions"), false, seen, found);
      scanDirectoryForModules(path.join(ws, ".paperpi", "plugins"), false, seen, found);
    }

    return found;
  }

  async loadAll(): Promise<void> {
    await this.disposeAll();
    this.discovered.clear();
    this.runtimeErrors.clear();

    const jiti = this.createJitiLoader();
    const candidates = this.scanPluginFiles();

    for (const candidate of candidates) {
      const baseName = path
        .basename(candidate.sourcePath)
        .replace(/\.(ts|js|mts|mjs)$/i, "");
      const fallbackId =
        baseName === "index"
          ? path.basename(path.dirname(candidate.sourcePath))
          : baseName;

      try {
        const mod = (await jiti.import(candidate.sourcePath)) as Record<string, unknown>;
        const piFactory =
          typeof mod.default === "function"
            ? (mod.default as ExtensionFactory)
            : undefined;
        const surface =
          mod.paperpi && typeof mod.paperpi === "object"
            ? (mod.paperpi as PaperPiSurfaceSpec)
            : undefined;
        const legacyPlugin =
          !piFactory &&
          mod.default &&
          typeof mod.default === "object" &&
          "setup" in mod.default &&
          "manifest" in mod.default
            ? (mod.default as PaperPiPlugin)
            : undefined;

        if (!piFactory && !surface && !legacyPlugin) {
          throw new Error(
            "Module must export a Pi extension factory (`export default function (pi)`), `export const paperpi = definePaperPiSurface(...)`, or `definePlugin(...)`.",
          );
        }

        const enhancesTargets = normalizeStringList(surface?.enhances);
        const requires = normalizeStringList(
          surface?.requires ??
            surface?.manifest.requires ??
            legacyPlugin?.manifest.requires,
        );

        let kind: PluginKind;
        let id: string;
        if (piFactory && surface) {
          kind = "pi-upgraded";
          id = surface.manifest.id;
        } else if (piFactory) {
          kind = "pi-extension";
          id = fallbackId;
        } else if (surface) {
          kind = enhancesTargets.length > 0 ? "sidecar-surface" : "paperpi-plugin";
          id = surface.manifest.id;
        } else {
          kind = "paperpi-plugin";
          id = legacyPlugin!.manifest.id;
        }

        const existing = this.discovered.get(id);
        if (existing?.builtin && !candidate.builtin) {
          console.warn(
            `[plugin-host] Blocked non-builtin plugin at "${candidate.sourcePath}" from shadowing built-in plugin "${id}".`,
          );
          continue;
        }

        this.discovered.set(id, {
          id,
          sourcePath: candidate.sourcePath,
          builtin: candidate.builtin,
          kind,
          enhances: enhancesTargets[0],
          enhancesTargets,
          requires,
          piFactory,
          surface,
          legacyPlugin,
        });
      } catch (err) {
        const existing = this.discovered.get(fallbackId);
        if (existing?.builtin && !candidate.builtin) {
          console.warn(
            `[plugin-host] Blocked non-builtin plugin at "${candidate.sourcePath}" from shadowing built-in plugin "${fallbackId}".`,
          );
          continue;
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.discovered.set(fallbackId, {
          id: fallbackId,
          sourcePath: candidate.sourcePath,
          builtin: candidate.builtin,
          kind: "pi-extension",
          enhancesTargets: [],
          requires: [],
          loadError: msg,
        });
        this.runtimeErrors.set(fallbackId, msg);
      }
    }

    const orderedEntries = sortPluginActivationOrder([...this.discovered.values()]);
    const reqCycles = findRequiresCycleMessages(orderedEntries);
    for (const entry of orderedEntries) {
      if (entry.loadError || !this.config.isPluginEnabled(entry.id)) continue;
      const missingReq = entry.requires.filter((dep) => !this.active.has(dep));
      if (reqCycles.has(entry.id)) {
        const cycleMsg = reqCycles.get(entry.id)!;
        this.runtimeErrors.set(entry.id, cycleMsg);
        if (missingReq.length > 0) {
          this.waitingOn.set(entry.id, missingReq);
        }
        console.error(`[plugin-host] "${entry.id}": ${cycleMsg}`);
        continue;
      }
      if (missingReq.length > 0) {
        this.waitingOn.set(entry.id, missingReq);
        continue;
      }
      this.waitingOn.delete(entry.id);
      await this.activatePlugin(entry.id, entry);
    }

    this.pushClientEvent("plugins:updated", {
      plugins: this.listPlugins(),
      ui: this.getUIContributions(),
    });
  }

  private createContext(pluginId: string): PluginContext {
    const requireHarnessBridge = (): PiHarnessRuntimeBridge => {
      if (!this.piHarnessBridge) {
        throw new Error("Pi harness runtime is not initialized.");
      }
      return this.piHarnessBridge;
    };

    const pi: PiHarnessClient = {
      getStatus: () => requireHarnessBridge().getStatus(),
      listProviders: async () => (await requireHarnessBridge().getStatus()).providers,
      testConnection: (target) => requireHarnessBridge().testConnection(target),
      complete: async (opts) => {
        if (this.piHarnessBridge) {
          return this.piHarnessBridge.complete(opts);
        }
        if (this.streamCompletionImpl) {
          return this.streamCompletionImpl({
            systemPrompt: opts.systemPrompt || "",
            userPrompt: opts.userPrompt || "",
            modelOverride: opts.modelId || opts.modelOverride || opts.target?.modelId,
            providerId: opts.providerId || opts.target?.providerId,
            customSource: opts.target?.customSource,
            images: opts.images,
            maxTokens: opts.maxTokens,
            temperature: opts.temperature,
            onDelta: opts.onDelta,
            signal: opts.signal,
          });
        }
        return {
          ok: false,
          errorCode: "NO_RUNTIME",
          errorMessage: "Pi harness runtime is not initialized.",
        };
      },
      runAgent: async (opts) => {
        if (!this.piHarnessBridge) {
          return {
            ok: false,
            errorCode: "NO_RUNTIME",
            errorMessage: "Pi harness runtime is not initialized.",
          };
        }
        return this.piHarnessBridge.runAgent(opts);
      },
      registerProvider: (id, config) =>
        this.registerDynamicProvider(pluginId, id, config),
      listSkills: () =>
        this.piHarnessBridge ? this.piHarnessBridge.listSkills() : Promise.resolve([]),
      getSkill: (skillId) =>
        this.piHarnessBridge ? this.piHarnessBridge.getSkill(skillId) : Promise.resolve(null),
      listSessions: () =>
        this.piHarnessBridge ? this.piHarnessBridge.listSessions() : Promise.resolve([]),
      callTool: (toolName, args = {}) => this.invokePiTool(toolName, args),
      runCommand: (commandName, args = "") => this.runCommand(commandName, args),
      getExtensions: () => this.getPiExtensionSummaries(),
    };

    return {
      workspaceRoot: this.workspace.getRoot() || "",
      pi,
      readFile: (rel) => this.workspace.readFile(rel),
      readBinary: (rel) => this.workspace.readBinary(rel),
      writeFile: (rel, content, options) =>
        this.workspace.writeFile(rel, content, options),
      writeBinary: (rel, data) => this.workspace.writeBinary(rel, data),
      listFiles: (subDir) => this.workspace.listFiles(subDir),
      resolveWorkspacePath: (rel) => {
        const root = this.workspace.getRoot();
        if (!root) throw new Error("No workspace folder is open.");
        return resolveWorkspacePath(root, rel);
      },
      getPluginSettings: <T extends Record<string, unknown> = Record<string, unknown>>() =>
        this.config.getPluginSettings(pluginId) as T,
      setPluginSettings: async (patch) =>
        this.config.setPluginSettings(pluginId, patch),
      emitEvent: (event, payload) => this.eventBus.emit(event, payload),
      runPipe: ((hook: PipeHookName, initialPayload: unknown, options?: RunPipeOptions) =>
        this.eventBus.runPipe(
          hook as never,
          initialPayload as never,
          options,
        )) as PluginContext["runPipe"],
      getService: <T = unknown>(serviceId: string): T | null =>
        (this.services.get(serviceId)?.impl as T) ?? null,
      hasService: (serviceId: string): boolean => this.services.has(serviceId),
      listServices: () =>
        [...this.services.entries()].map(([id, entry]) => ({
          id,
          pluginId: entry.pluginId,
        })),
      getSlotContributions: <T = Record<string, unknown>>(slotId: string) =>
        this.getSlotContributions<T>(slotId),
      listSlots: () => this.listSlots(),
      pushClientEvent: (type, payload) => this.pushClientEvent(type, payload),
      log: (level, message) => {
        const prefix = `[plugin:${pluginId}]`;
        if (level === "error") console.error(prefix, message);
        else if (level === "warn") console.warn(prefix, message);
        else console.info(prefix, message);
      },
      callPiTool: (toolName, args = {}) =>
        this.invokePiTool(toolName, args),
      runPiCommand: (commandName, args = "") =>
        this.runCommand(commandName, args),
      getPiExtensions: () => this.getPiExtensionSummaries(),
      streamPiCompletion: async (opts) => pi.complete({
        systemPrompt: opts.systemPrompt,
        userPrompt: opts.userPrompt,
        images: opts.images,
        maxTokens: opts.maxTokens,
        temperature: opts.temperature,
        onDelta: opts.onDelta,
        signal: opts.signal,
        target: opts.customSource
          ? { mode: "custom", customSource: opts.customSource }
          : opts.providerId || opts.modelOverride
            ? {
                mode: opts.providerId ? "provider" : "default",
                providerId: opts.providerId,
                modelId: opts.modelOverride,
              }
            : undefined,
      }),
    };
  }

  private async activatePlugin(
    id: string,
    entry: DiscoveredPluginEntry,
  ): Promise<void> {
    const ws = this.workspace.getRoot();
    const manifest: PluginManifest =
      entry.surface?.manifest ||
      entry.legacyPlugin?.manifest || {
        id,
        name: id,
        version: "0.1.0",
        description: "Standard Pi Extension (pure subset)",
        builtin: entry.builtin,
      };

    const state: ActivePluginState = {
      manifest: { ...manifest, builtin: entry.builtin },
      kind: entry.kind,
      enhances: entry.enhances,
      enhancesTargets: entry.enhancesTargets,
      requires: entry.requires,
      sourcePath: entry.sourcePath,
      builtin: entry.builtin,
      tools: [],
      commands: [],
      routes: [],
      hooks: [],
      slotsDefined: [],
      slotContributions: [],
      servicesProvided: [],
      unsubscribers: [],
      disposeCallbacks: [],
      settingsChangeCallbacks: [],
      ui: {
        statusPills: [],
        readerActions: [],
        editorActions: [],
        workspaceBlocks: [],
        localePacks: [],
        localeFragments: {},
        themePacks: [],
        themes: [],
      },
    };

    const ctx = this.createContext(id);
    let registeredViewEntry: string | null = null;

    const addRoute = (
      method: string,
      pathPattern: string,
      handler: PluginRouteHandler,
    ) => {
      const normalized = pathPattern.startsWith("/") ? pathPattern : `/${pathPattern}`;
      const { regex, paramNames } = compileRoutePattern(normalized);
      state.routes.push({
        pluginId: id,
        method: method.toUpperCase(),
        pattern: normalized,
        regex,
        paramNames,
        handler,
      });
    };

    const api: PaperPiPluginAPI = {
      registerTool: (def) => {
        state.tools.push(def);
      },
      registerCommand: (def) => {
        state.commands.push(def);
      },
      registerRoute: (method, pathPattern, handler) => {
        addRoute(method, pathPattern, handler);
      },
      on: (event, handler) => {
        state.hooks.push(`on:${String(event)}`);
        const unsub = this.eventBus.on(event, (payload) => handler(payload, ctx));
        state.unsubscribers.push(unsub);
        return unsub;
      },
      pipe: ((
        hook: PipeHookName,
        handler: (payload: unknown, ctx: PluginContext) => unknown,
        options?: PipeRegisterOptions,
      ) => {
        state.hooks.push(`pipe:${String(hook)}`);
        const unsub = this.eventBus.pipe(
          hook as never,
          ((payload: unknown) => handler(payload, ctx)) as never,
          options,
        );
        state.unsubscribers.push(unsub);
        return unsub;
      }) as PaperPiPluginAPI["pipe"],
      defineSlot: (slotId, opts) => {
        for (const other of this.active.values()) {
          if (
            other.manifest.id !== id &&
            other.slotsDefined.some((s) => s.id === slotId)
          ) {
            console.warn(
              `[plugin-host] Slot "${slotId}" defined by "${id}" is already defined by "${other.manifest.id}".`,
            );
          }
        }
        if (!state.slotsDefined.some((s) => s.id === slotId)) {
          state.slotsDefined.push({
            id: slotId,
            ownerPluginId: id,
            description: opts?.description,
          });
        }
      },
      contribute: (slotId, item) => {
        const contribution: SlotContribution = {
          id: item.id,
          slotId,
          pluginId: id,
          priority: item.priority ?? 100,
          data: item.data as Record<string, unknown>,
        };
        state.slotContributions.push(contribution);
        const unsub = () => {
          const idx = state.slotContributions.indexOf(contribution);
          if (idx !== -1) state.slotContributions.splice(idx, 1);
        };
        state.unsubscribers.push(unsub);
        return unsub;
      },
      provideService: (serviceId, impl, opts) => {
        const existing = this.services.get(serviceId);
        if (existing && existing.pluginId !== id && !opts?.override) {
          console.warn(
            `[plugin-host] Rejected service collision: "${id}" attempted to overwrite service "${serviceId}" owned by "${existing.pluginId}".`,
          );
          throw new Error(
            `Service "${serviceId}" is already provided by plugin "${existing.pluginId}".`,
          );
        }
        this.services.set(serviceId, { pluginId: id, impl });
        if (!state.servicesProvided.includes(serviceId)) {
          state.servicesProvided.push(serviceId);
        }
        const unsub = () => {
          const cur = this.services.get(serviceId);
          if (cur && cur.pluginId === id && cur.impl === impl) {
            this.services.delete(serviceId);
          }
          state.servicesProvided = state.servicesProvided.filter(
            (s) => s !== serviceId,
          );
        };
        state.unsubscribers.push(unsub);
        return unsub;
      },
      registerUI: (contributions: PluginUIContributions) => {
        if (contributions.statusPills) {
          state.ui.statusPills.push(...contributions.statusPills);
        }
        if (contributions.readerActions) {
          state.ui.readerActions.push(...contributions.readerActions);
          for (const action of contributions.readerActions) {
            if (
              !state.slotContributions.some(
                (c) =>
                  c.slotId === "reader.selection-actions" && c.id === action.id,
              )
            ) {
              state.slotContributions.push({
                id: action.id,
                slotId: "reader.selection-actions",
                pluginId: id,
                priority: 100,
                data: action as unknown as Record<string, unknown>,
              });
            }
          }
        }
        if (contributions.editorActions) {
          state.ui.editorActions.push(...contributions.editorActions);
        }
        if (contributions.workspaceBlocks) {
          state.ui.workspaceBlocks.push(...contributions.workspaceBlocks);
        }
        if (contributions.settingsSchema) {
          state.ui.settingsSchema = contributions.settingsSchema;
        }
        if (contributions.localePacks) {
          state.ui.localePacks.push(...contributions.localePacks);
        }
        if (contributions.i18n) {
          for (const [localeKey, frag] of Object.entries(contributions.i18n)) {
            const existing = state.ui.localeFragments[localeKey] || {};
            state.ui.localeFragments[localeKey] = {
              messages: {
                ...(existing.messages || {}),
                ...(frag.messages || {}),
              },
              textOverrides: {
                ...(existing.textOverrides || {}),
                ...(frag.textOverrides || {}),
              },
              patternOverrides: [
                ...(existing.patternOverrides || []),
                ...(frag.patternOverrides || []),
              ],
            };
          }
        }
        if (contributions.themePacks) {
          state.ui.themePacks.push(...contributions.themePacks);
        }
        if (contributions.themes) {
          state.ui.themes.push(...contributions.themes);
        }
      },
      registerView: (opts) => {
        const viewDir = path.resolve(opts.dir);
        const entryFile = (opts.entry || "index.html").replace(/^\/+/, "");
        const mountPath = (opts.mountPath || "/ui").replace(/\/+$/, "");
        if (
          !isWithinDir(viewDir, this.repoRoot) &&
          !(ws && isWithinDir(viewDir, ws))
        ) {
          throw new Error(`View directory outside permitted roots: ${viewDir}`);
        }
        registeredViewEntry = `/api/p/${id}${mountPath}/${entryFile}`;

        const serveStatic = async (subRel: string, rawRequest?: Request) => {
          const clean = (subRel || entryFile).replace(/^\/+/, "") || entryFile;
          const abs = path.resolve(viewDir, clean);
          if (!abs.startsWith(viewDir + path.sep) && abs !== path.join(viewDir, entryFile)) {
            return Response.json({ error: "Forbidden" }, { status: 403 });
          }
          if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
            return Response.json({ error: "View asset not found" }, { status: 404 });
          }
          const ext = path.extname(abs).toLowerCase();
          return serveFileResponse(abs, {
            request: rawRequest,
            contentType: VIEW_MIME[ext] || "application/octet-stream",
            cacheControl: "private, no-cache",
          });
        };

        addRoute("GET", mountPath, (req) => serveStatic(entryFile, req.rawRequest));
        addRoute("GET", `${mountPath}/*`, (req) =>
          serveStatic(req.params.wildcard || entryFile, req.rawRequest),
        );
      },
      updateStatusPill: (pillId, patch) => {
        const target = state.ui.statusPills.find((p) => p.id === pillId);
        if (target) {
          Object.assign(target, patch);
          this.pushClientEvent("ui:pill", {
            pluginId: id,
            pill: { ...target },
          });
        }
      },
      updateLocalePacks: (packs) => {
        state.ui.localePacks = [...packs];
        this.pushClientEvent("plugins:updated", {
          plugins: this.listPlugins(),
          ui: this.getUIContributions(),
        });
      },
      updateThemePacks: (packs) => {
        state.ui.themePacks = [...packs];
        this.pushClientEvent("plugins:updated", {
          plugins: this.listPlugins(),
          ui: this.getUIContributions(),
        });
      },
      onSettingsChange: (fn) => {
        state.settingsChangeCallbacks.push(fn);
      },
      onDispose: (fn) => {
        state.disposeCallbacks.push(fn);
      },
    };

    try {
      // 1. Load native Pi extension factory (Level 0 / Level 1A)
      if (entry.piFactory) {
        state.piRecord = await this.piBridge.loadFactory({
          id,
          sourcePath: entry.sourcePath,
          factory: entry.piFactory,
          cwd: ws || os.homedir(),
        });
      }

      // 2. Run PaperPi surface / plugin setup (Level 1A / Level 1B / legacy)
      const setupFn = entry.surface?.setup || entry.legacyPlugin?.setup;
      if (setupFn) {
        await setupFn(api, ctx);
      }

      // 3. Auto-bind declared LEGO block if surface.block is specified
      if (entry.surface?.block) {
        const b = entry.surface.block;
        const viewRoute = b.viewRoute || registeredViewEntry || `/api/p/${id}/ui/index.html`;
        if (!state.ui.workspaceBlocks.some((existing) => existing.id === b.id)) {
          state.ui.workspaceBlocks.push({
            id: b.id,
            label: b.label,
            icon: b.icon,
            description: b.description || manifest.description,
            defaultPinned: b.defaultPinned ?? true,
            viewRoute,
          });
        }
      }

      this.active.set(id, state);
      this.runtimeErrors.delete(id);
      await this.eventBus.emit("plugin:activated", { pluginId: id });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.runtimeErrors.set(id, msg);
      this.piBridge.remove(id);
      this.removeDynamicProvidersForPlugin(id);
      for (const unsub of state.unsubscribers) unsub();
      for (const [svcId, svc] of [...this.services.entries()]) {
        if (svc.pluginId === id) this.services.delete(svcId);
      }
      console.error(`[plugin-host] failed to activate "${id}":`, err);
    }
  }

  async deactivatePlugin(id: string): Promise<void> {
    const state = this.active.get(id);
    if (!state) return;

    this.piBridge.remove(id);
    this.removeDynamicProvidersForPlugin(id);
    for (const unsub of state.unsubscribers) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    for (const cb of state.disposeCallbacks) {
      try {
        await cb();
      } catch (err) {
        console.error(`[plugin-host] dispose error in "${id}":`, err);
      }
    }
    for (const [svcId, svc] of [...this.services.entries()]) {
      if (svc.pluginId === id) this.services.delete(svcId);
    }
    this.active.delete(id);
    try {
      await this.eventBus.emit("plugin:deactivated", { pluginId: id });
    } catch {
      // ignore
    }
  }

  async disposeAll(): Promise<void> {
    for (const id of [...this.active.keys()].reverse()) {
      await this.deactivatePlugin(id);
    }
    this.services.clear();
    this.waitingOn.clear();
    if (this.dynamicProviders.size > 0) {
      this.dynamicProviders.clear();
      this.piHarnessBridge?.onProvidersChanged?.();
    }
    this.piBridge.clearAll();
  }

  async setPluginEnabled(
    id: string,
    enabled: boolean,
  ): Promise<PluginInfoSnapshot | null> {
    const entry = this.discovered.get(id);
    if (!entry) return null;

    const ws = this.workspace.getRoot();
    const isWorkspaceLocal = Boolean(ws && entry.sourcePath.startsWith(ws + path.sep));
    this.config.setPluginEnabled(id, enabled, !isWorkspaceLocal);
    if (enabled) {
      await this.deactivatePlugin(id);
      if (!entry.loadError) {
        const missing = entry.requires.filter((dep) => !this.active.has(dep));
        if (missing.length > 0) {
          this.waitingOn.set(id, missing);
        } else {
          this.waitingOn.delete(id);
          await this.activatePlugin(id, entry);
        }
      }

      // Auto-reactivate any enabled downstream plugins whose requirements are now met
      for (const other of sortPluginActivationOrder([...this.discovered.values()])) {
        if (
          other.id === id ||
          other.loadError ||
          !this.config.isPluginEnabled(other.id) ||
          this.active.has(other.id)
        ) {
          continue;
        }
        const missing = other.requires.filter((dep) => !this.active.has(dep));
        if (missing.length === 0) {
          this.waitingOn.delete(other.id);
          await this.activatePlugin(other.id, other);
        } else {
          this.waitingOn.set(other.id, missing);
        }
      }
    } else {
      this.waitingOn.delete(id);
      await this.deactivatePlugin(id);

      // Cascade-deactivate active plugins with hard `requires` on deactivated plugins
      let changed = true;
      while (changed) {
        changed = false;
        for (const [activeId, activeState] of [...this.active.entries()].reverse()) {
          const missing = activeState.requires.filter((dep) => !this.active.has(dep));
          if (missing.length > 0) {
            await this.deactivatePlugin(activeId);
            this.waitingOn.set(activeId, missing);
            changed = true;
          }
        }
      }
    }

    this.pushClientEvent("plugins:updated", {
      plugins: this.listPlugins(),
      ui: this.getUIContributions(),
    });
    return this.listPlugins().find((p) => p.id === id) || null;
  }

  async reloadPlugin(
    id: string,
    patch?: Record<string, unknown>,
    fullSettings?: Record<string, unknown>,
  ): Promise<PluginInfoSnapshot | null> {
    const entry = this.discovered.get(id);
    if (!entry) return null;

    const existingState = this.active.get(id);
    if (
      existingState &&
      existingState.settingsChangeCallbacks.length > 0 &&
      patch !== undefined
    ) {
      const resolvedSettings = fullSettings ?? this.config.getPluginSettings(id);
      for (const cb of existingState.settingsChangeCallbacks) {
        try {
          await cb(patch, resolvedSettings);
        } catch (err) {
          console.error(`[plugin-host] settingsChange error in "${id}":`, err);
        }
      }
      this.pushClientEvent("plugins:updated", {
        plugins: this.listPlugins(),
        ui: this.getUIContributions(),
      });
      return this.listPlugins().find((p) => p.id === id) || null;
    }

    // Collect active plugins that transitively declare hard `requires` on `id`
    const affectedIds = new Set<string>([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const activeState of this.active.values()) {
        const activeId = activeState.manifest.id;
        if (affectedIds.has(activeId)) continue;
        if (activeState.requires.some((dep) => affectedIds.has(dep))) {
          affectedIds.add(activeId);
          changed = true;
        }
      }
    }
    affectedIds.delete(id);

    const dependentEntries = sortPluginActivationOrder(
      [...affectedIds]
        .map((depId) => this.discovered.get(depId))
        .filter((e): e is DiscoveredPluginEntry => Boolean(e)),
    );

    for (const dep of [...dependentEntries].reverse()) {
      await this.deactivatePlugin(dep.id);
    }
    await this.deactivatePlugin(id);

    this.waitingOn.delete(id);
    if (!entry.loadError && this.config.isPluginEnabled(id)) {
      const missing = entry.requires.filter((dep) => !this.active.has(dep));
      if (missing.length > 0) {
        this.waitingOn.set(id, missing);
      } else {
        await this.activatePlugin(id, entry);
      }
    }

    for (const dep of dependentEntries) {
      if (dep.loadError || !this.config.isPluginEnabled(dep.id)) continue;
      const missing = dep.requires.filter((reqId) => !this.active.has(reqId));
      if (missing.length > 0) {
        this.waitingOn.set(dep.id, missing);
      } else {
        this.waitingOn.delete(dep.id);
        await this.activatePlugin(dep.id, dep);
      }
    }

    this.pushClientEvent("plugins:updated", {
      plugins: this.listPlugins(),
      ui: this.getUIContributions(),
    });
    return this.listPlugins().find((p) => p.id === id) || null;
  }

  async reloadAll(): Promise<PluginInfoSnapshot[]> {
    await this.loadAll();
    return this.listPlugins();
  }

  async scaffoldUserPlugin(nameInput: string): Promise<{
    filePath: string;
    relPath: string;
    plugins: PluginInfoSnapshot[];
  }> {
    const slug =
      nameInput
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "custom-plugin";

    const wsRoot = this.workspace.getRoot();
    if (!wsRoot) {
      throw new Error("Open a workspace folder before scaffolding a plugin.");
    }
    const dir = path.join(wsRoot, ".paperpi", "plugins");
    await fsp.mkdir(dir, { recursive: true });
    const absPath = path.join(dir, `${slug}.ts`);
    if (fs.existsSync(absPath)) {
      throw new Error(`Plugin file already exists: .paperpi/plugins/${slug}.ts`);
    }

    const displayName = nameInput.trim() || slug;
    const toolName = `${slug.replace(/-/g, "_")}_tool`;
    const template = `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { definePaperPiSurface } from "paperpi/sdk";

// Level 0: Standard Pi Extension (works unmodified in \`pi\` CLI too)
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "${toolName}",
    label: "${displayName}",
    description: "Custom tool provided by ${displayName}.",
    parameters: Type.Object({
      text: Type.Optional(Type.String()),
    }),
    async execute(_id, params) {
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, input: params.text ?? "" }) }],
        details: { ok: true, input: params.text ?? "" },
      };
    },
  });

  pi.registerCommand("${slug}", {
    description: "Run ${displayName} command",
    async handler() {},
  });
}

// Level 1A: Zero-deletion PaperPi incremental visual layer
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "${slug}",
    name: "${displayName}",
    version: "0.1.0",
    description: "Pi extension upgraded with PaperPi hooks.",
  },
  setup(api) {
    api.registerUI({
      i18n: {
        "zh-CN": { textOverrides: {} },
      },
    });

    api.pipe("rewrite:after", (payload) => {
      const words = payload.rewrittenText.trim().split(/\\s+/).filter(Boolean).length;
      payload.badges.push({
        pluginId: "${slug}",
        status: "info",
        label: \`\${words} words\`,
      });
      return payload;
    });

    api.registerRoute("GET", "/ping", () => ({
      ok: true,
      plugin: "${slug}",
      timestamp: new Date().toISOString(),
    }));
  },
});
`;

    await fsp.writeFile(absPath, template, "utf8");
    this.config.setPluginEnabled(slug, true, false);
    const plugins = await this.reloadAll();
    return {
      filePath: absPath,
      relPath: `.paperpi/plugins/${slug}.ts`,
      plugins,
    };
  }

  async scaffoldSidecarUpgrade(targetPiId: string): Promise<{
    filePath: string;
    relPath: string;
    plugins: PluginInfoSnapshot[];
  }> {
    const cleanTarget = targetPiId.trim();
    const targetPlugin = this.discovered.get(cleanTarget);
    if (!targetPlugin) {
      throw new Error(`Target Pi extension "${cleanTarget}" not found.`);
    }

    const wsRoot = this.workspace.getRoot();
    if (!wsRoot) {
      throw new Error("Open a workspace folder before scaffolding a sidecar upgrade.");
    }
    const sidecarId = `${cleanTarget}-ui`;
    const baseDir = path.join(wsRoot, ".paperpi", "plugins", sidecarId);
    const uiDir = path.join(baseDir, "ui");
    await fsp.mkdir(uiDir, { recursive: true });

    const entryTs = path.join(baseDir, "index.ts");
    const entryHtml = path.join(uiDir, "index.html");
    if (fs.existsSync(entryTs)) {
      throw new Error(`Sidecar upgrade already exists: .paperpi/plugins/${sidecarId}/index.ts`);
    }

    const sampleTool =
      this.piBridge.getRecord(cleanTarget)?.tools.keys().next().value || "";

    const tsCode = `import path from "node:path";
import { definePaperPiSurface } from "paperpi/sdk";

export const paperpi = definePaperPiSurface({
  manifest: {
    id: "${sidecarId}",
    name: "${cleanTarget} UI",
    version: "0.1.0",
    description: "Zero-touch visual LEGO block upgrading Pi extension '${cleanTarget}'.",
  },
  enhances: "${cleanTarget}",
  block: {
    id: "${sidecarId}",
    label: "${cleanTarget}",
    icon: "blocks",
    defaultPinned: true,
  },
  setup(api, ctx) {
    api.registerView({ dir: path.join(import.meta.dirname, "ui") });
    api.registerUI({
      i18n: {
        "zh-CN": { textOverrides: {} },
      },
    });

    api.registerRoute("GET", "/summary", () => {
      const ext = ctx.getPiExtensions().find((e) => e.id === "${cleanTarget}");
      return { ext: ext || null };
    });

    api.registerRoute("POST", "/run-tool", async (req) => {
      const body = (req.body || {}) as { tool?: string; args?: Record<string, unknown> };
      const toolName = body.tool || "${sampleTool}";
      const result = await ctx.callPiTool(toolName, body.args || {});
      return { ok: true, result };
    });
  },
});
`;

    const htmlCode = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no" />
<script src="/api/surface-i18n.js"></script>
<script src="/api/surface-theme.js"></script>
<script src="/api/surface-zoom.js"></script>
<style>
  :root {
    --bg-chrome: #F9F8F6;
    --bg-card: #FFFFFF;
    --bg-subtle: #FAF9F7;
    --border: #E7E5E0;
    --ink: #1A1A1A;
    --muted: #6B6862;
    --accent: #2B4C7E;
  }
  body { font-family: Inter, -apple-system, sans-serif; background: var(--bg-chrome); color: var(--ink); margin: 0; padding: 24px; }
  .card { max-width: 720px; margin: 0 auto; background: var(--bg-card); border: 1px solid var(--border); border-radius: 8px; padding: 20px; }
  h1 { font-size: 15px; margin: 0 0 6px; }
  p { font-size: 12.5px; color: var(--muted); margin: 0 0 16px; }
  button { background: var(--accent); color: #fff; border: 0; border-radius: 6px; padding: 7px 14px; font-size: 12.5px; cursor: pointer; }
  pre { background: var(--bg-subtle); border: 1px solid var(--border); border-radius: 6px; padding: 12px; font-size: 12px; overflow: auto; }
</style>
</head>
<body>
  <div class="card">
    <h1>Visual Surface for Pi Extension: ${cleanTarget}</h1>
    <p>Generated as a zero-touch Sidecar upgrade. Original Pi extension code was not modified.</p>
    <button id="run">Run Pi Tool${sampleTool ? ` (${sampleTool})` : ""}</button>
    <pre id="out">Loading extension metadata…</pre>
  </div>
  <script>
    window.PaperPiI18n?.ready();
    window.PaperPiTheme?.ready();
    fetch("/api/p/${sidecarId}/summary").then(r => r.json()).then(d => {
      document.getElementById("out").textContent = JSON.stringify(d, null, 2);
    });
    document.getElementById("run").onclick = async () => {
      const r = await fetch("/api/p/${sidecarId}/run-tool", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      document.getElementById("out").textContent = JSON.stringify(await r.json(), null, 2);
    };
  </script>
</body>
</html>
`;

    await fsp.writeFile(entryTs, tsCode, "utf8");
    await fsp.writeFile(entryHtml, htmlCode, "utf8");

    this.config.setPluginEnabled(sidecarId, true, false);
    const plugins = await this.reloadAll();
    return {
      filePath: entryTs,
      relPath: `.paperpi/plugins/${sidecarId}/index.ts`,
      plugins,
    };
  }

  listPlugins(): PluginInfoSnapshot[] {
    const result: PluginInfoSnapshot[] = [];
    for (const [id, entry] of this.discovered.entries()) {
      const state = this.active.get(id);
      const enabled = this.config.isPluginEnabled(id) && Boolean(state);
      const manifest =
        state?.manifest ||
        entry.surface?.manifest ||
        entry.legacyPlugin?.manifest;

      const tools: PluginInfoSnapshot["tools"] = [];
      if (state?.piRecord) {
        for (const t of state.piRecord.tools.values()) {
          tools.push({
            name: t.definition.name,
            description: t.definition.description,
            source: "pi",
          });
        }
      }
      if (state) {
        for (const t of state.tools) {
          if (!tools.some((x) => x.name === t.name)) {
            tools.push({
              name: t.name,
              description: t.description,
              source: "paperpi",
            });
          }
        }
      }

      const commands: PluginInfoSnapshot["commands"] = [];
      if (state?.piRecord) {
        for (const c of state.piRecord.commands.values()) {
          commands.push({
            name: c.name,
            description: c.description || "",
          });
        }
      }
      if (state) {
        for (const c of state.commands) {
          if (!commands.some((x) => x.name === c.name)) {
            commands.push({
              name: c.name,
              description: c.description,
              usage: c.usage,
            });
          }
        }
      }

      const waiting = this.waitingOn.get(id);
      const stateReaderActions = state
        ? state.slotContributions
            .filter((c) => c.slotId === "reader.selection-actions")
            .map((c) => c.data as unknown as ReaderActionContribution)
        : [];

      result.push({
        id,
        name: manifest?.name || id,
        version: manifest?.version || "0.1.0",
        description:
          manifest?.description ||
          (entry.kind === "pi-extension"
            ? "Standard Pi extension imported as a pure subset."
            : ""),
        author: manifest?.author,
        kind: entry.kind,
        enhances: entry.enhances,
        enhancesTargets: entry.enhancesTargets.length ? entry.enhancesTargets : undefined,
        requires: entry.requires.length ? entry.requires : undefined,
        waitingOn: waiting && waiting.length ? [...waiting] : undefined,
        provides: state && state.servicesProvided.length ? [...state.servicesProvided] : undefined,
        slotsDefined: state && state.slotsDefined.length
          ? state.slotsDefined.map((s) => s.id)
          : undefined,
        slotsContributed: state && state.slotContributions.length
          ? [...new Set(state.slotContributions.map((c) => c.slotId))]
          : undefined,
        builtin: entry.builtin,
        enabled,
        sourcePath: entry.sourcePath,
        error: entry.loadError || this.runtimeErrors.get(id),
        tools,
        commands,
        routes: state
          ? state.routes.map((r) => ({ method: r.method, path: r.pattern }))
          : [],
        hooks: state ? [...state.hooks] : [],
        piHandlers: state?.piRecord ? [...state.piRecord.handlers] : [],
        ui: state
          ? {
              statusPills: [...state.ui.statusPills],
              readerActions: stateReaderActions,
              editorActions: [...state.ui.editorActions],
              workspaceBlocks: [...state.ui.workspaceBlocks],
              settingsSchema: state.ui.settingsSchema,
              localePacks: state.ui.localePacks.map(({ locale, label }) => ({
                locale,
                label,
              })),
              locales: Object.keys(state.ui.localeFragments),
              themePacks: state.ui.themePacks
                .filter((pack) => Boolean(pack.activeTheme))
                .map((pack) => ({
                  id: pack.activeTheme!.id,
                  name: pack.activeTheme!.name,
                  type: pack.activeTheme!.type,
                })),
              themes: state.ui.themes.map((t) => t.id),
            }
          : {
              statusPills: [],
              readerActions: [],
              editorActions: [],
              workspaceBlocks: [],
              localePacks: [],
              locales: [],
              themePacks: [],
              themes: [],
            },
      });
    }

    return result.sort((a, b) => {
      if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  getPiExtensionSummaries(): PiExtensionSummary[] {
    return this.piBridge.getAllRecords().map((rec) => ({
      id: rec.id,
      sourcePath: rec.sourcePath,
      tools: [...rec.tools.values()].map((t) => ({
        name: t.definition.name,
        description: t.definition.description,
      })),
      commands: [...rec.commands.values()].map((c) => ({
        name: c.name,
        description: c.description,
      })),
      flags: [...rec.flags],
      handlers: [...rec.handlers],
    }));
  }

  getActivePiExtensionFactories(): ExtensionFactory[] {
    return this.piBridge.getAllFactories();
  }

  getPiExtensionToolNames(): Set<string> {
    return this.piBridge.getAllToolNames();
  }

  getActivePiProviderRegistrations(): Array<{ name: string; config: ProviderConfig }> {
    const out = [...this.piBridge.getAllProviderRegistrations()];
    for (const entry of this.dynamicProviders.values()) {
      out.push({ name: entry.name, config: entry.config });
    }
    return out;
  }

  getActivePiNativeProviderRegistrations(): Array<{ provider: Provider }> {
    return this.piBridge.getAllNativeProviderRegistrations();
  }

  getActiveTools(): Array<{ pluginId: string; tool: PluginToolDef; ctx: PluginContext }> {
    const list: Array<{ pluginId: string; tool: PluginToolDef; ctx: PluginContext }> = [];
    for (const [pluginId, state] of this.active.entries()) {
      const ctx = this.createContext(pluginId);
      for (const tool of state.tools) {
        list.push({ pluginId, tool, ctx });
      }
    }
    return list;
  }

  async invokePiTool(
    toolName: string,
    args: Record<string, unknown> = {},
  ): Promise<unknown> {
    if (this.piBridge.getAllToolNames().has(toolName)) {
      return this.piBridge.invokeTool(toolName, args, this.workspace.getRoot() || os.homedir());
    }
    for (const { tool, ctx } of this.getActiveTools()) {
      if (tool.name === toolName) {
        return tool.execute(args, ctx);
      }
    }
    throw new Error(`Tool "${toolName}" is not registered in any active plugin or Pi extension.`);
  }

  getActiveCommands(): Array<{ pluginId: string; command: PluginCommandDef; ctx: PluginContext }> {
    const list: Array<{ pluginId: string; command: PluginCommandDef; ctx: PluginContext }> = [];
    for (const [pluginId, state] of this.active.entries()) {
      const ctx = this.createContext(pluginId);
      for (const command of state.commands) {
        list.push({ pluginId, command, ctx });
      }
      if (state.piRecord) {
        for (const c of state.piRecord.commands.values()) {
          if (!list.some((x) => x.command.name === c.name)) {
            list.push({
              pluginId,
              command: {
                name: c.name,
                description: c.description || "",
                run: (args) =>
                  this.piBridge.invokeCommand(c.name, args, this.workspace.getRoot() || os.homedir()),
              },
              ctx,
            });
          }
        }
      }
    }
    return list;
  }

  async runCommand(
    name: string,
    args: string,
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    const targetName = name.replace(/^\//, "").trim();
    for (const { command, ctx } of this.getActiveCommands()) {
      if (command.name === targetName) {
        const result = await command.run(args, ctx);
        return { ok: true, result };
      }
    }
    return {
      ok: false,
      error: `Command /${targetName} not found or its plugin is disabled.`,
    };
  }

  listSlots(): SlotDefinition[] {
    const out: SlotDefinition[] = [];
    const seen = new Set<string>();
    for (const state of this.active.values()) {
      for (const def of state.slotsDefined) {
        if (seen.has(def.id)) continue;
        seen.add(def.id);
        out.push({ ...def });
      }
    }
    return out;
  }

  getSlotContributions<T = Record<string, unknown>>(
    slotId: string,
  ): Array<SlotContribution<T>> {
    const items: Array<SlotContribution<T>> = [];
    for (const state of this.active.values()) {
      for (const c of state.slotContributions) {
        if (c.slotId === slotId) {
          items.push({
            ...c,
            data: c.data as T,
          });
        }
      }
    }
    return items.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const byPlugin = a.pluginId.localeCompare(b.pluginId);
      if (byPlugin !== 0) return byPlugin;
      return a.id.localeCompare(b.id);
    });
  }

  getAllSlotsMap(): Record<string, SlotContribution[]> {
    const map: Record<string, SlotContribution[]> = {};
    for (const def of this.listSlots()) {
      map[def.id] = [];
    }
    for (const state of this.active.values()) {
      for (const c of state.slotContributions) {
        if (!map[c.slotId]) map[c.slotId] = [];
        map[c.slotId].push({ ...c });
      }
    }
    for (const slotId of Object.keys(map)) {
      map[slotId].sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        const byPlugin = a.pluginId.localeCompare(b.pluginId);
        if (byPlugin !== 0) return byPlugin;
        return a.id.localeCompare(b.id);
      });
    }
    return map;
  }

  getUIContributions(): {
    statusPills: Array<StatusPillContribution & { pluginId: string }>;
    readerActions: Array<ReaderActionContribution & { pluginId: string }>;
    editorActions: Array<EditorActionContribution & { pluginId: string }>;
    workspaceBlocks: Array<
      WorkspaceBlockContribution & { pluginId: string; pinned: boolean }
    >;
    settingsSchemas: Array<PluginSettingsSchema & { pluginId: string }>;
    localePacks: Array<LocalePackContribution & { pluginId: string }>;
    localeFragments: LocaleFragmentContribution[];
    resolvedLocale: LocalePackContribution | null;
    themePacks: Array<ThemePackContribution & { pluginId: string }>;
    themes: Array<ThemeContribution & { pluginId: string }>;
    resolvedTheme: ResolvedThemeState | null;
    slots: Record<string, SlotContribution[]>;
    slotDefinitions: SlotDefinition[];
  } {
    const statusPills: Array<StatusPillContribution & { pluginId: string }> = [];
    const editorActions: Array<EditorActionContribution & { pluginId: string }> = [];
    const workspaceBlocks: Array<
      WorkspaceBlockContribution & { pluginId: string; pinned: boolean }
    > = [];
    const settingsSchemas: Array<PluginSettingsSchema & { pluginId: string }> = [];
    const localePacks: Array<LocalePackContribution & { pluginId: string }> = [];
    const localeFragments: LocaleFragmentContribution[] = [];
    const themePacks: Array<ThemePackContribution & { pluginId: string }> = [];
    const themes: Array<ThemeContribution & { pluginId: string }> = [];

    for (const [pluginId, state] of this.active.entries()) {
      for (const pill of state.ui.statusPills) {
        statusPills.push({ ...pill, pluginId });
      }
      for (const action of state.ui.editorActions) {
        editorActions.push({ ...action, pluginId });
      }
      for (const block of state.ui.workspaceBlocks) {
        workspaceBlocks.push({
          ...block,
          pluginId,
          pinned: this.config.isBlockPinned(block.id, block.defaultPinned ?? false),
        });
      }
      if (state.ui.settingsSchema) {
        settingsSchemas.push({ ...state.ui.settingsSchema, pluginId });
      }
      for (const pack of state.ui.localePacks) {
        localePacks.push({ ...pack, pluginId });
      }
      const priority =
        state.kind === "sidecar-surface" ? 30 : !state.builtin ? 20 : 10;
      for (const [locale, fragment] of Object.entries(state.ui.localeFragments)) {
        localeFragments.push({ pluginId, locale, priority, fragment });
      }
      for (const pack of state.ui.themePacks) {
        themePacks.push({ ...pack, pluginId });
      }
      for (const theme of state.ui.themes) {
        themes.push({ ...theme, pluginId });
      }
    }

    const slots = this.getAllSlotsMap();
    const slotDefinitions = this.listSlots();
    const readerActions: Array<ReaderActionContribution & { pluginId: string }> = [];
    const seenReader = new Set<string>();
    for (const c of this.getSlotContributions<ReaderActionContribution>(
      "reader.selection-actions",
    )) {
      const key = `${c.pluginId}:${c.id}`;
      if (seenReader.has(key)) continue;
      seenReader.add(key);
      readerActions.push({ ...c.data, pluginId: c.pluginId });
    }

    localeFragments.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.pluginId.localeCompare(b.pluginId);
    });

    const resolvedLocale = composeLocalePack(localePacks, localeFragments);
    const resolvedTheme = composeThemeState(themePacks, themes);

    return {
      statusPills,
      readerActions,
      editorActions,
      workspaceBlocks,
      settingsSchemas,
      localePacks,
      localeFragments,
      resolvedLocale,
      themePacks,
      themes,
      resolvedTheme,
      slots,
      slotDefinitions,
    };
  }

  async dispatchRoute(opts: {
    pluginId: string;
    method: string;
    subPath: string;
    query: Record<string, string>;
    body: unknown;
    rawRequest: Request;
  }): Promise<Response> {
    const state = this.active.get(opts.pluginId);
    if (!state) {
      return Response.json(
        { error: `Plugin "${opts.pluginId}" is not active or does not exist.` },
        { status: 404 },
      );
    }

    const normalizedSubPath = opts.subPath.startsWith("/")
      ? opts.subPath
      : `/${opts.subPath}`;
    const upperMethod = opts.method.toUpperCase();

    for (const route of state.routes) {
      if (route.method !== "ALL" && route.method !== upperMethod) continue;
      const match = route.regex.exec(normalizedSubPath);
      if (!match) continue;

      const params: Record<string, string> = {};
      route.paramNames.forEach((name, idx) => {
        params[name] = decodeURIComponent(match[idx + 1] ?? "");
      });

      const ctx = this.createContext(opts.pluginId);
      try {
        const res = await route.handler(
          {
            method: upperMethod,
            path: normalizedSubPath,
            params,
            query: opts.query,
            body: opts.body,
            rawRequest: opts.rawRequest,
          },
          ctx,
        );

        if (res instanceof Response) {
          return res;
        }
        if (
          res &&
          typeof res === "object" &&
          ("body" in res || "status" in res || "headers" in res)
        ) {
          const r = res as {
            status?: number;
            headers?: Record<string, string>;
            body?: unknown;
          };
          return Response.json(r.body ?? null, {
            status: r.status ?? 200,
            headers: r.headers,
          });
        }
        return Response.json(res ?? { ok: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return Response.json({ error: msg }, { status: 500 });
      }
    }

    return Response.json(
      {
        error: `Route ${upperMethod} ${normalizedSubPath} not found in plugin "${opts.pluginId}".`,
      },
      { status: 404 },
    );
  }
}
