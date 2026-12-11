/**
 * PaperPi Public Plugin SDK
 *
 * Supports 3 seamless levels of extensibility with zero cross-plugin coupling:
 *   - Level 0: Pure upstream Pi extensions (`export default function (pi: ExtensionAPI)`)
 *   - Level 1A: Upgraded Pi extensions (`export default ...` + `export const paperpi = definePaperPiSurface(...)`)
 *   - Level 1B: Zero-touch Sidecar upgrades (`export const paperpi = definePaperPiSurface({ enhances: "...", ... })`)
 *   - Legacy / standalone PaperPi plugins (`export default definePlugin(...)`)
 */

import type { SemanticElementKind } from "./latex-semantics.ts";

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  builtin?: boolean;
  requires?: string[];
}

export interface SlotDefinition {
  id: string;
  ownerPluginId: string;
  description?: string;
}

export interface SlotContribution<T = Record<string, unknown>> {
  id: string;
  slotId: string;
  pluginId: string;
  priority: number;
  data: T;
}

export interface DiagnosticItem {
  severity: "error" | "warning" | "info";
  file: string;
  line: number;
  message: string;
  missingPackage?: string;
}

export interface RewriteBadge {
  pluginId: string;
  status: "ok" | "warn" | "error" | "info";
  label: string;
  detail?: string;
}

export interface StatusPillContribution {
  id: string;
  label: string;
  tone: "ok" | "warn" | "error" | "neutral";
  actionRoute?: string;
  clientAction?: "open-theme-picker" | `open-block:${string}`;
  requiresWorkspace?: boolean;
  tooltip?: string;
}

export interface ReaderActionContribution {
  id: string;
  label: string;
  primary?: boolean;
  kind: "ask-pi" | "route" | "panel";
  promptTemplate?: string;
  route?: string;
  panelId?: string;
  inputPlaceholder?: string;
  tooltip?: string;
}

export interface ReaderSidePanelContribution {
  id: string;
  label: string;
  icon?: string;
  viewRoute: string;
  description?: string;
}

export interface ReaderAnnotationActionContribution {
  id: string;
  label: string;
  kind: "route" | "panel";
  route?: string;
  panelId?: string;
  tooltip?: string;
}

export interface PreviewElementActionContribution {
  id: string;
  label: string;
  group?: "ai" | "workbench" | "source" | "primary";
  elementKinds: SemanticElementKind[] | "*";
  kind:
    | "ask-pi"
    | "inline-rewrite"
    | "select-source"
    | "copy-latex"
    | "open-block"
    | "route";
  promptTemplate?: string;
  targetBlockId?: string;
  route?: string;
  inputPlaceholder?: string;
  tooltip?: string;
  badge?: string;
}

export interface EditorActionContribution {
  id: string;
  label: string;
  shortcut?: string;
  kind: "route" | "command";
  target: string;
}

export interface WorkspaceBlockContribution {
  id: string;
  label: string;
  icon?: string;
  description?: string;
  defaultPinned?: boolean;
  viewRoute: string;
}

export interface PiExtensionSummary {
  id: string;
  sourcePath: string;
  tools: Array<{ name: string; description: string }>;
  commands: Array<{ name: string; description?: string }>;
  flags: string[];
  handlers: string[];
}

export interface PluginSettingOption {
  value: string;
  label: string;
  badge?: string;
  detail?: string;
  disabled?: boolean;
}

export interface PluginSettingField {
  key: string;
  label: string;
  type: "boolean" | "string" | "select" | "radio-cards";
  defaultValue: unknown;
  description?: string;
  options?: PluginSettingOption[];
}

export interface PluginSettingsSchema {
  title: string;
  description?: string;
  fields: PluginSettingField[];
  testAction?: {
    label: string;
    route: string;
  };
}

export interface LocalePatternOverride {
  pattern: string;
  replace: string;
}

export interface LocaleFragment {
  messages?: Record<string, string>;
  textOverrides?: Record<string, string>;
  patternOverrides?: LocalePatternOverride[];
}

export interface LocaleFragmentContribution {
  pluginId: string;
  locale: string;
  priority: number;
  fragment: LocaleFragment;
}

export interface LocalePackContribution {
  locale: string;
  label: string;
  messages: Record<string, string>;
  textOverrides?: Record<string, string>;
  patternOverrides?: LocalePatternOverride[];
  mergePluginFragments?: boolean;
}

export type ThemeAppearance = "light" | "dark" | "hc-dark" | "hc-light";

export type ThemePdfMode = "paper" | "dim" | "invert";

export interface ThemeSyntaxColors {
  keyword: string;
  typeName: string;
  number: string;
  comment: string;
  bracket: string;
  string?: string;
}

export interface ThemeContribution {
  id: string;
  name: string;
  type: ThemeAppearance;
  description?: string;
  cssVars: Record<string, string>;
  syntax: ThemeSyntaxColors;
  vscodeColors?: Record<string, string>;
  pdfMode?: ThemePdfMode;
}

export interface ThemeCatalogEntry {
  id: string;
  name: string;
  type: ThemeAppearance;
  builtin?: boolean;
  custom?: boolean;
  preview: [string, string, string, string];
  description?: string;
}

export interface ThemePackContribution {
  activeTheme: ThemeContribution | null;
  catalog?: ThemeCatalogEntry[];
  autoDetectColorScheme?: boolean;
  preferredLightTheme?: ThemeContribution | null;
  preferredDarkTheme?: ThemeContribution | null;
  applyRoute?: string;
  themesRoute?: string;
  customizeBlockId?: string;
}

export interface ResolvedThemeState {
  activeTheme: ThemeContribution | null;
  autoDetectColorScheme: boolean;
  preferredLightTheme: ThemeContribution | null;
  preferredDarkTheme: ThemeContribution | null;
  catalog: ThemeCatalogEntry[];
  contributedThemes: ThemeContribution[];
  applyRoute?: string;
  themesRoute?: string;
  customizeBlockId?: string;
}

export interface MobileNavItemContribution {
  id: string;
  label: string;
  icon?: string;
  group: "primary" | "more";
  targetMode: string;
  targetHubSection?: string;
  targetAction?: "open-library" | "open-files" | "open-pi";
  requiresWorkspace?: boolean;
  badge?: string;
}

export interface PluginUIContributions {
  statusPills?: StatusPillContribution[];
  readerActions?: ReaderActionContribution[];
  editorActions?: EditorActionContribution[];
  workspaceBlocks?: WorkspaceBlockContribution[];
  settingsSchema?: PluginSettingsSchema;
  localePacks?: LocalePackContribution[];
  i18n?: Record<string, LocaleFragment>;
  themePacks?: ThemePackContribution[];
  themes?: ThemeContribution[];
}

export interface PaperPiEventMap {
  "file:saved": { path: string; content: string };
  "file:changed": { path: string; kind: "add" | "change" | "unlink" };
  "workspace:switched": { workspaceRoot: string };
  "compile:started": { engine: string; mainFile: string };
  "compile:done": {
    ok: boolean;
    engine: string;
    durationMs: number;
    pdfPath?: string;
    synctexPath?: string;
    diagnostics: DiagnosticItem[];
    rawLog: string;
  };
  "rewrite:before": {
    file: string;
    selectedText: string;
    instruction: string;
    skillId?: string;
    systemAddons: string[];
  };
  "rewrite:after": {
    file: string;
    originalText: string;
    rewrittenText: string;
    badges: RewriteBadge[];
    meta: Record<string, unknown>;
  };
  "chat:before": {
    mode: "write" | "read";
    message: string;
    systemAddons: string[];
  };
  "plugin:activated": { pluginId: string };
  "plugin:deactivated": { pluginId: string };
  [customEvent: `${string}:${string}`]: unknown;
}

export type BuiltinPipeHookName = "rewrite:before" | "rewrite:after" | "chat:before";
export type PipeHookName = BuiltinPipeHookName | `${string}:${string}`;

export interface PluginToolDef {
  name: string;
  label?: string;
  description: string;
  parameters: Record<string, unknown>;
  execute(
    args: Record<string, unknown>,
    ctx: PluginContext,
  ): Promise<unknown> | unknown;
}

export interface PluginCommandDef {
  name: string;
  description: string;
  usage?: string;
  run(args: string, ctx: PluginContext): Promise<unknown> | unknown;
}

export interface PluginRouteRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
  rawRequest: Request;
}

export interface PluginRouteResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export type PluginRouteHandler = (
  req: PluginRouteRequest,
  ctx: PluginContext,
) => Promise<PluginRouteResponse | Response | unknown> | PluginRouteResponse | Response | unknown;

export interface PluginContext {
  readonly workspaceRoot: string;
  readFile(relPath: string): Promise<string>;
  readBinary(relPath: string): Promise<Uint8Array>;
  writeFile(
    relPath: string,
    content: string,
    options?: { silent?: boolean },
  ): Promise<void>;
  writeBinary(relPath: string, data: Uint8Array): Promise<void>;
  listFiles(subDir?: string): Promise<string[]>;
  resolveWorkspacePath(relPath: string): string;
  getPluginSettings<T extends Record<string, unknown> = Record<string, unknown>>(): T;
  setPluginSettings(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
  emitEvent<K extends keyof PaperPiEventMap>(
    event: K,
    payload: PaperPiEventMap[K],
  ): Promise<void>;
  runPipe<K extends BuiltinPipeHookName>(
    hook: K,
    initialPayload: PaperPiEventMap[K],
  ): Promise<PaperPiEventMap[K]>;
  runPipe<T = unknown>(
    hook: `${string}:${string}`,
    initialPayload: T,
  ): Promise<T>;
  getService<T = unknown>(serviceId: string): T | null;
  hasService(serviceId: string): boolean;
  listServices(): Array<{ id: string; pluginId: string }>;
  getSlotContributions<T = Record<string, unknown>>(
    slotId: string,
  ): Array<SlotContribution<T>>;
  listSlots(): SlotDefinition[];
  pushClientEvent(type: string, payload: unknown): void;
  log(level: "info" | "warn" | "error", message: string): void;
  /** Invoke any registered Pi extension tool (including tools from pure-Pi extensions). */
  callPiTool(toolName: string, args?: Record<string, unknown>): Promise<unknown>;
  /** Invoke any registered Pi extension command. */
  runPiCommand(commandName: string, args?: string): Promise<unknown>;
  /** List all loaded Pi extensions (Level 0 subset + Level 1 upgraded extensions). */
  getPiExtensions(): PiExtensionSummary[];
  /** Stream a lightweight LLM completion using PaperPi's configured pi-ai provider. */
  streamPiCompletion(opts: {
    systemPrompt: string;
    userPrompt: string;
    modelOverride?: string;
    onDelta?: (delta: string, full: string) => void;
    signal?: AbortSignal;
  }): Promise<{
    ok: boolean;
    text?: string;
    errorCode?: string;
    errorMessage?: string;
  }>;
}

export interface PaperPiPluginAPI {
  registerTool(def: PluginToolDef): void;
  registerCommand(def: PluginCommandDef): void;
  registerRoute(
    method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "ALL",
    pathPattern: string,
    handler: PluginRouteHandler,
  ): void;
  on<K extends keyof PaperPiEventMap>(
    event: K,
    handler: (payload: PaperPiEventMap[K], ctx: PluginContext) => Promise<void> | void,
  ): () => void;
  pipe<K extends BuiltinPipeHookName>(
    hook: K,
    handler: (
      payload: PaperPiEventMap[K],
      ctx: PluginContext,
    ) => Promise<PaperPiEventMap[K] | void> | PaperPiEventMap[K] | void,
  ): () => void;
  pipe<T = unknown>(
    hook: `${string}:${string}`,
    handler: (
      payload: T,
      ctx: PluginContext,
    ) => Promise<T | void> | T | void,
  ): () => void;
  defineSlot(slotId: string, opts?: { description?: string }): void;
  contribute<T = Record<string, unknown>>(
    slotId: string,
    item: { id: string; priority?: number; data: T },
  ): () => void;
  provideService<T = unknown>(serviceId: string, impl: T): () => void;
  registerUI(contributions: PluginUIContributions): void;
  /** Mount a static frontend directory under `/api/p/<pluginId>/ui/*` for LEGO-block surfaces. */
  registerView(opts: { dir: string; entry?: string; mountPath?: string }): void;
  updateStatusPill(
    id: string,
    patch: Partial<Omit<StatusPillContribution, "id">>,
  ): void;
  updateLocalePacks(packs: LocalePackContribution[]): void;
  updateThemePacks(packs: ThemePackContribution[]): void;
  onSettingsChange(
    fn: (
      patch: Record<string, unknown>,
      fullSettings: Record<string, unknown>,
    ) => void | Promise<void>,
  ): void;
  onDispose(fn: () => void | Promise<void>): void;
}

export interface PaperPiPlugin {
  manifest: PluginManifest;
  setup(api: PaperPiPluginAPI, ctx: PluginContext): void | Promise<void>;
}

export interface PaperPiSurfaceSpec {
  manifest: PluginManifest;
  /** Optional upstream plugin IDs that must be active before this plugin activates. */
  requires?: string[];
  /** Optional target Pi extension / PaperPi plugin ID(s) that this plugin or sidecar enhances. */
  enhances?: string | string[];
  /** Optional LEGO-block workspace surface tab contributed to the host shell. */
  block?: Omit<WorkspaceBlockContribution, "viewRoute"> & {
    viewRoute?: string;
  };
  setup(api: PaperPiPluginAPI, ctx: PluginContext): void | Promise<void>;
}

/**
 * Type helper for standalone PaperPi plugins.
 */
export function definePlugin(plugin: PaperPiPlugin): PaperPiPlugin {
  return plugin;
}

/**
 * Type helper for zero-deletion visual upgrades (`export const paperpi = definePaperPiSurface(...)`)
 * attached either inside a Pi extension file or as a standalone Sidecar surface (`enhances`).
 */
export function definePaperPiSurface(
  spec: PaperPiSurfaceSpec,
): PaperPiSurfaceSpec {
  return spec;
}

/**
 * Composes an active primary locale pack with matching per-plugin/sidecar `i18n` fragments.
 * Priority order (lowest to highest override precedence):
 *   primary (0) < builtin plugin (10) < user plugin (20) < sidecar upgrade (30).
 * Returns null if no primary locale pack is active (plugin fragments remain dormant).
 */
export function composeLocalePack(
  localePacks: LocalePackContribution[],
  localeFragments: LocaleFragmentContribution[],
): LocalePackContribution | null {
  if (!localePacks || localePacks.length === 0) return null;
  const primary = localePacks[0];

  if (primary.mergePluginFragments === false) {
    return {
      ...primary,
      messages: { ...primary.messages },
      textOverrides: { ...(primary.textOverrides || {}) },
      patternOverrides: [...(primary.patternOverrides || [])],
    };
  }

  const targetLocale = primary.locale.toLowerCase();
  const matching = [...localeFragments]
    .filter((item) => item.locale.toLowerCase() === targetLocale)
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.pluginId.localeCompare(b.pluginId);
    });

  const messages: Record<string, string> = { ...primary.messages };
  const textOverrides: Record<string, string> = {
    ...(primary.textOverrides || {}),
  };

  for (const item of matching) {
    if (item.fragment.messages) {
      Object.assign(messages, item.fragment.messages);
    }
    if (item.fragment.textOverrides) {
      Object.assign(textOverrides, item.fragment.textOverrides);
    }
  }

  // Regex patterns are matched first-to-last, so higher priority fragments come first.
  const patternOverrides: LocalePatternOverride[] = [];
  for (let i = matching.length - 1; i >= 0; i--) {
    if (matching[i].fragment.patternOverrides) {
      patternOverrides.push(...matching[i].fragment.patternOverrides!);
    }
  }
  if (primary.patternOverrides) {
    patternOverrides.push(...primary.patternOverrides);
  }

  return {
    ...primary,
    messages,
    textOverrides,
    patternOverrides,
  };
}

/**
 * Composes an active primary theme pack with additional standalone theme contributions.
 * Returns null if no plugin contributes a theme pack or theme.
 */
export function composeThemeState(
  themePacks: ThemePackContribution[],
  contributedThemes: ThemeContribution[],
): ResolvedThemeState | null {
  const packs = themePacks || [];
  const extras = contributedThemes || [];
  if (packs.length === 0 && extras.length === 0) return null;

  const primary = packs[0];
  const catalog: ThemeCatalogEntry[] = [];
  const seenIds = new Set<string>();

  if (primary?.catalog) {
    for (const entry of primary.catalog) {
      if (seenIds.has(entry.id)) continue;
      seenIds.add(entry.id);
      catalog.push({ ...entry, preview: [...entry.preview] as [string, string, string, string] });
    }
  }

  for (const theme of extras) {
    if (seenIds.has(theme.id)) continue;
    seenIds.add(theme.id);
    catalog.push({
      id: theme.id,
      name: theme.name,
      type: theme.type,
      builtin: false,
      custom: true,
      description: theme.description,
      preview: [
        theme.cssVars["--bg-chrome"] || "#F9F8F6",
        theme.cssVars["--bg-sidebar"] || "#F3F1EC",
        theme.cssVars["--accent"] || "#2B4C7E",
        theme.cssVars["--ink-primary"] || "#1A1A1A",
      ],
    });
  }

  return {
    activeTheme: primary ? primary.activeTheme : (extras[0] ?? null),
    autoDetectColorScheme: Boolean(primary?.autoDetectColorScheme),
    preferredLightTheme: primary?.preferredLightTheme ?? null,
    preferredDarkTheme: primary?.preferredDarkTheme ?? null,
    catalog,
    contributedThemes: [...extras],
    applyRoute: primary?.applyRoute,
    themesRoute: primary?.themesRoute,
    customizeBlockId: primary?.customizeBlockId,
  };
}

export * from "./latex-semantics.ts";
