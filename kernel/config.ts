import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface RecentWorkspaceEntry {
  path: string;
  name: string;
  lastOpenedAt: string;
  pinned?: boolean;
  texCount?: number;
  pdfCount?: number;
}

interface GlobalState {
  recentWorkspaces: RecentWorkspaceEntry[];
  enabledPlugins: Record<string, boolean>;
  pinnedBlocks: Record<string, boolean>;
  rewriteModel?: string;
}

export interface PaperPiConfig {
  rewriteModel: string;
  enabledPlugins: Record<string, boolean>;
  pluginSettings: Record<string, Record<string, unknown>>;
  pinnedBlocks: Record<string, boolean>;
}

export interface PublicPaperPiConfig {
  hasWorkspace: boolean;
  workspaceRoot: string | null;
  workspaceName: string | null;
  rewriteModel: string;
  enabledPlugins: Record<string, boolean>;
  pluginSettings: Record<string, Record<string, unknown>>;
  pinnedBlocks: Record<string, boolean>;
  recentWorkspaces: RecentWorkspaceEntry[];
}

const DEFAULT_CONFIG: PaperPiConfig = {
  rewriteModel: "",
  enabledPlugins: {},
  pluginSettings: {},
  pinnedBlocks: {},
};

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, 6)}••••${trimmed.slice(-4)}`;
}

function getStateFilePath(): string {
  const stateDir =
    process.env.PAPERPI_STATE_DIR?.trim() || path.join(os.homedir(), ".paperpi");
  return path.join(path.resolve(stateDir), "state.json");
}

function sortRecent(entries: RecentWorkspaceEntry[]): RecentWorkspaceEntry[] {
  return [...entries].sort((a, b) => {
    const aPin = Boolean(a.pinned);
    const bPin = Boolean(b.pinned);
    if (aPin !== bPin) return aPin ? -1 : 1;
    return b.lastOpenedAt.localeCompare(a.lastOpenedAt);
  });
}

function loadGlobalState(): GlobalState {
  const statePath = getStateFilePath();
  if (!fs.existsSync(statePath)) {
    return {
      recentWorkspaces: [],
      enabledPlugins: {},
      pinnedBlocks: {},
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(statePath, "utf8")) as Partial<GlobalState>;
    const recent = Array.isArray(raw.recentWorkspaces)
      ? raw.recentWorkspaces.filter(
          (r): r is RecentWorkspaceEntry =>
            Boolean(r && typeof r.path === "string" && typeof r.name === "string"),
        )
      : [];
    return {
      recentWorkspaces: sortRecent(recent),
      enabledPlugins: { ...(raw.enabledPlugins || {}) },
      pinnedBlocks: { ...(raw.pinnedBlocks || {}) },
      rewriteModel: raw.rewriteModel ?? "",
    };
  } catch {
    return {
      recentWorkspaces: [],
      enabledPlugins: {},
      pinnedBlocks: {},
    };
  }
}

function saveGlobalState(state: GlobalState): void {
  const statePath = getStateFilePath();
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", {
    mode: 0o600,
  });
  try {
    fs.chmodSync(statePath, 0o600);
  } catch {
    // ignore chmod errors on unsupported filesystems
  }
}

export class ConfigStore {
  public readonly repoRoot: string;
  private workspaceRoot: string | null;
  private config: PaperPiConfig;

  constructor(repoRoot: string, initialWorkspace?: string | null) {
    this.repoRoot = path.resolve(repoRoot);
    const envWs = process.env.PAPERPI_WORKSPACE?.trim();
    const picked =
      initialWorkspace !== undefined ? initialWorkspace : envWs || null;
    this.workspaceRoot = picked ? path.resolve(picked) : null;
    this.config = this.loadFromDisk();
  }

  getWorkspaceRoot(): string | null {
    return this.workspaceRoot;
  }

  getConfigFilePath(): string | null {
    if (!this.workspaceRoot) return null;
    return path.join(this.workspaceRoot, ".paperpi", "config.json");
  }

  setWorkspaceRoot(nextRoot: string): string {
    const resolved = path.resolve(nextRoot);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Workspace directory does not exist: ${resolved}`);
    }
    this.workspaceRoot = resolved;
    this.config = this.loadFromDisk();
    return this.workspaceRoot;
  }

  closeWorkspace(): void {
    this.workspaceRoot = null;
    this.config = this.loadFromDisk();
  }

  private loadFromDisk(): PaperPiConfig {
    const globalState = loadGlobalState();
    const cfgPath = this.getConfigFilePath();
    if (!cfgPath || !fs.existsSync(cfgPath)) {
      return {
        rewriteModel: globalState.rewriteModel ?? "",
        enabledPlugins: { ...globalState.enabledPlugins },
        pluginSettings: {},
        pinnedBlocks: { ...globalState.pinnedBlocks },
      };
    }
    try {
      const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Partial<PaperPiConfig>;
      return {
        rewriteModel: raw.rewriteModel ?? globalState.rewriteModel ?? "",
        enabledPlugins: {
          ...globalState.enabledPlugins,
          ...(raw.enabledPlugins || {}),
        },
        pluginSettings: { ...(raw.pluginSettings || {}) },
        pinnedBlocks: {
          ...globalState.pinnedBlocks,
          ...(raw.pinnedBlocks || {}),
        },
      };
    } catch {
      return structuredClone(DEFAULT_CONFIG);
    }
  }

  private persist(): void {
    const cfgPath = this.getConfigFilePath();
    if (cfgPath) {
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
      fs.writeFileSync(cfgPath, JSON.stringify(this.config, null, 2) + "\n", {
        mode: 0o600,
      });
      try {
        fs.chmodSync(cfgPath, 0o600);
      } catch {
        // ignore chmod errors
      }
      return;
    }

    // No open project folder -> persist PaperPi UI/plugin preferences globally
    const gs = loadGlobalState();
    saveGlobalState({
      ...gs,
      enabledPlugins: { ...this.config.enabledPlugins },
      pinnedBlocks: { ...this.config.pinnedBlocks },
      rewriteModel: this.config.rewriteModel,
    });
  }

  recordRecentWorkspace(
    absPath: string,
    stats?: { texCount?: number; pdfCount?: number },
  ): RecentWorkspaceEntry[] {
    const resolved = path.resolve(absPath);
    if (!fs.existsSync(resolved)) return this.getRecentWorkspaces();
    const gs = loadGlobalState();
    const existing = gs.recentWorkspaces.find(
      (r) => path.resolve(r.path) === resolved,
    );
    const filtered = gs.recentWorkspaces.filter(
      (r) => path.resolve(r.path) !== resolved,
    );
    const updated = sortRecent(
      [
        {
          path: resolved,
          name: path.basename(resolved) || resolved,
          lastOpenedAt: new Date().toISOString(),
          pinned: existing?.pinned ?? false,
          texCount: stats?.texCount ?? existing?.texCount,
          pdfCount: stats?.pdfCount ?? existing?.pdfCount,
        },
        ...filtered,
      ].slice(0, 20),
    );
    saveGlobalState({ ...gs, recentWorkspaces: updated });
    return updated;
  }

  removeRecentWorkspace(absPath: string): RecentWorkspaceEntry[] {
    const resolved = path.resolve(absPath);
    const gs = loadGlobalState();
    const updated = gs.recentWorkspaces.filter(
      (r) => path.resolve(r.path) !== resolved,
    );
    saveGlobalState({ ...gs, recentWorkspaces: updated });
    return updated;
  }

  setRecentWorkspacePinned(
    absPath: string,
    pinned: boolean,
  ): RecentWorkspaceEntry[] {
    const resolved = path.resolve(absPath);
    const gs = loadGlobalState();
    const updated = sortRecent(
      gs.recentWorkspaces.map((r) =>
        path.resolve(r.path) === resolved ? { ...r, pinned } : r,
      ),
    );
    saveGlobalState({ ...gs, recentWorkspaces: updated });
    return updated;
  }

  getRecentWorkspaces(): RecentWorkspaceEntry[] {
    return sortRecent(
      loadGlobalState().recentWorkspaces.filter((r) => fs.existsSync(r.path)),
    );
  }

  getRawConfig(): PaperPiConfig {
    return this.config;
  }

  isPluginEnabled(pluginId: string): boolean {
    const val = this.config.enabledPlugins[pluginId];
    return val === undefined ? true : Boolean(val);
  }

  setPluginEnabled(pluginId: string, enabled: boolean, persistGlobal = true): void {
    this.config.enabledPlugins[pluginId] = enabled;
    if (persistGlobal || !this.workspaceRoot) {
      const gs = loadGlobalState();
      saveGlobalState({
        ...gs,
        enabledPlugins: { ...gs.enabledPlugins, [pluginId]: enabled },
      });
    }
    if (this.workspaceRoot) this.persist();
  }

  isBlockPinned(blockId: string, defaultPinned = false): boolean {
    const val = this.config.pinnedBlocks[blockId];
    return val === undefined ? defaultPinned : Boolean(val);
  }

  setBlockPinned(blockId: string, pinned: boolean): Record<string, boolean> {
    this.config.pinnedBlocks[blockId] = pinned;
    const gs = loadGlobalState();
    saveGlobalState({
      ...gs,
      pinnedBlocks: { ...gs.pinnedBlocks, [blockId]: pinned },
    });
    if (this.workspaceRoot) this.persist();
    return { ...this.config.pinnedBlocks };
  }

  getPluginSettings(pluginId: string): Record<string, unknown> {
    return { ...(this.config.pluginSettings[pluginId] || {}) };
  }

  setPluginSettings(
    pluginId: string,
    patch: Record<string, unknown>,
  ): Record<string, unknown> {
    const merged = {
      ...(this.config.pluginSettings[pluginId] || {}),
      ...patch,
    };
    this.config.pluginSettings[pluginId] = merged;
    this.persist();
    return { ...merged };
  }

  update(patch: { rewriteModel?: string }): PublicPaperPiConfig {
    if (patch.rewriteModel !== undefined) {
      this.config.rewriteModel = patch.rewriteModel;
      const gs = loadGlobalState();
      saveGlobalState({ ...gs, rewriteModel: this.config.rewriteModel });
    }
    this.persist();
    return this.getPublicConfig();
  }

  getPublicConfig(): PublicPaperPiConfig {
    return {
      hasWorkspace: Boolean(this.workspaceRoot),
      workspaceRoot: this.workspaceRoot,
      workspaceName: this.workspaceRoot ? path.basename(this.workspaceRoot) : null,
      rewriteModel: this.config.rewriteModel,
      enabledPlugins: { ...this.config.enabledPlugins },
      pluginSettings: structuredClone(this.config.pluginSettings),
      pinnedBlocks: { ...this.config.pinnedBlocks },
      recentWorkspaces: this.getRecentWorkspaces(),
    };
  }
}
