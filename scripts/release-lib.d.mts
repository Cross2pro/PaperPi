export interface ReleaseManifest {
  id: string;
  version: string;
  label: string | null;
  commit: string | null;
  branch: string | null;
  dirty: boolean | null;
  builtAt: string;
  note: string | null;
  sourceRepo: string;
  nodeModulesMode: string;
}

export interface ReleaseEntry {
  id: string;
  dir: string;
  version: string;
  label: string | null;
  commit: string | null;
  branch: string | null;
  dirty: boolean | null;
  builtAt: string;
  note: string | null;
  isCurrent: boolean;
}

export interface EnvConfig {
  dev: {
    env: "dev";
    apiPort: number;
    webPort: number;
    gatewayPort: number;
    stateDir: string;
  };
  release: {
    env: "release";
    port: number;
    gatewayPort: number;
    stateDir: string;
    releasesRoot: string;
    releasesDir: string;
    currentLink: string;
    runtimeDir: string;
    stateFile: string;
    logFile: string;
  };
}

export function getEnvConfig(overrides?: Record<string, unknown>): EnvConfig;
export function probeTcp(host: string, port: number, timeoutMs?: number): Promise<boolean>;
export function fetchHealth(port: number, timeoutMs?: number): Promise<Record<string, unknown> | null>;
export function isProcessAlive(pid: number): boolean;
export function atomicUpdateCurrentLink(releasesRoot: string, releaseId: string): string;
export function getCurrentReleaseId(releasesRoot: string): string | null;
export function listReleases(releasesRoot: string): ReleaseEntry[];
export function createReleaseSnapshot(opts: {
  repoRoot: string;
  releasesRoot: string;
  version?: string;
  label?: string;
  note?: string;
  skipChecks?: boolean;
  skipNodeModules?: boolean;
  buildWebFn?: (ctx: { repoRoot: string; outDir: string }) => void;
  now?: Date;
  log?: (msg: string) => void;
}): {
  manifest: ReleaseManifest;
  releaseDir: string;
  currentLink: string;
};
export function pinRelease(releasesRoot: string, targetSpec?: string): ReleaseEntry;
export function pruneReleases(
  releasesRoot: string,
  opts?: { keep?: number; protectedIds?: string[] },
): { kept: string[]; removed: string[] };
export function readTestAppState(cfg: EnvConfig): Record<string, unknown> | null;
export function tailFile(filePath: string, lines?: number): string;
export function startTestApp(
  cfg: EnvConfig,
  opts?: { timeoutMs?: number; log?: (msg: string) => void },
): Promise<{ alreadyRunning: boolean; state: Record<string, unknown>; health: Record<string, unknown> }>;
export function stopTestApp(
  cfg: EnvConfig,
  opts?: { log?: (msg: string) => void },
): Promise<{ stopped: boolean; reason?: string; pid?: number }>;
export function restartTestApp(
  cfg: EnvConfig,
  opts?: { timeoutMs?: number; log?: (msg: string) => void },
): Promise<{ alreadyRunning: boolean; state: Record<string, unknown>; health: Record<string, unknown> }>;
export function getEnvStatus(cfg: EnvConfig): Promise<Record<string, unknown>>;
