import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type PaperPiEnvKind = "dev" | "release" | "custom";

export interface ReleaseManifest {
  id: string;
  version: string;
  label?: string | null;
  commit?: string | null;
  branch?: string | null;
  dirty?: boolean | null;
  builtAt?: string | null;
  note?: string | null;
  sourceRepo?: string | null;
}

export interface PaperPiRuntimeInfo {
  env: PaperPiEnvKind;
  version: string;
  releaseId: string | null;
  label: string | null;
  commit: string | null;
  branch: string | null;
  dirty: boolean | null;
  builtAt: string | null;
  note: string | null;
  port: number;
  webPort: number | null;
  gatewayPort: number;
  stateDir: string;
  appRoot: string;
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 && n <= 65535 ? Math.round(n) : fallback;
}

export function readRuntimeInfo(repoRoot: string): PaperPiRuntimeInfo {
  const appRoot = path.resolve(repoRoot);
  const manifest = readJsonSafe<Partial<ReleaseManifest>>(
    path.join(appRoot, "release.json"),
  );
  const pkg = readJsonSafe<{ version?: string }>(
    path.join(appRoot, "package.json"),
  );

  const rawEnv = process.env.PAPERPI_ENV?.trim().toLowerCase();
  let env: PaperPiEnvKind;
  if (rawEnv === "dev") {
    env = "dev";
  } else if (rawEnv === "release") {
    env = "release";
  } else if (rawEnv) {
    env = "custom";
  } else {
    env = manifest?.id ? "release" : "dev";
  }

  const version =
    (typeof manifest?.version === "string" && manifest.version.trim()) ||
    (typeof pkg?.version === "string" && pkg.version.trim()) ||
    "0.0.0";

  const releaseId =
    (typeof manifest?.id === "string" && manifest.id.trim()) ||
    process.env.PAPERPI_RELEASE_ID?.trim() ||
    null;

  const port = parsePort(process.env.PORT, 3001);
  const vitePortRaw = process.env.PAPERPI_VITE_PORT?.trim();
  const webPort =
    env === "dev" && vitePortRaw ? parsePort(vitePortRaw, 5173) : null;
  const gatewayPort = parsePort(process.env.PAPERPI_REMOTE_GATEWAY_PORT, 8790);
  const stateDir = path.resolve(
    process.env.PAPERPI_STATE_DIR?.trim() || path.join(os.homedir(), ".paperpi"),
  );

  return {
    env,
    version,
    releaseId,
    label: typeof manifest?.label === "string" && manifest.label.trim() ? manifest.label.trim() : null,
    commit: typeof manifest?.commit === "string" && manifest.commit.trim() ? manifest.commit.trim() : null,
    branch: typeof manifest?.branch === "string" && manifest.branch.trim() ? manifest.branch.trim() : null,
    dirty: typeof manifest?.dirty === "boolean" ? manifest.dirty : null,
    builtAt: typeof manifest?.builtAt === "string" && manifest.builtAt.trim() ? manifest.builtAt.trim() : null,
    note: typeof manifest?.note === "string" && manifest.note.trim() ? manifest.note.trim() : null,
    port,
    webPort,
    gatewayPort,
    stateDir,
    appRoot,
  };
}
