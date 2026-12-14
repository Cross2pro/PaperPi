export const SERVER_ROOT_DEPS: string[];

export interface LockPackageMeta {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

export interface LockJsonLike {
  packages?: Record<string, LockPackageMeta>;
}

export function resolveServerDependencyClosure(
  lockJson: LockJsonLike,
  rootDeps?: string[],
): string[];

export function prepareTauriRuntime(opts?: {
  repoRoot?: string;
  stagingDir?: string;
  skipWebBuild?: boolean;
  skipNodeModules?: boolean;
  skipSmoke?: boolean;
  log?: (msg: string) => void;
}): {
  stagingDir: string;
  copiedPackages: number;
  sizeMb: number;
  manifest: {
    id: string;
    version: string;
    label: string;
    builtAt: string;
    desktop: boolean;
  };
};
