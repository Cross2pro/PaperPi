import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getEnvConfig, probeTcp } from "./release-lib.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const args = new Set(process.argv.slice(2));
const serverOnly = args.has("--server-only");
const webOnly = args.has("--web-only");

const cfg = getEnvConfig();
const { apiPort, webPort, gatewayPort, stateDir } = cfg.dev;

async function main() {
  if (!webOnly && (await probeTcp("127.0.0.1", apiPort, 250))) {
    console.error(
      `[paperpi:dev] API port ${apiPort} is already in use.\n` +
        `  - Stop the existing process on :${apiPort}, or\n` +
        `  - Run with a custom port: PAPERPI_DEV_PORT=3002 npm run dev`,
    );
    process.exit(1);
  }

  if (!serverOnly && (await probeTcp("127.0.0.1", webPort, 250))) {
    console.error(
      `[paperpi:dev] Vite web port ${webPort} is already in use.\n` +
        `  - Stop the existing process on :${webPort}, or\n` +
        `  - Run with a custom port: PAPERPI_DEV_WEB_PORT=5174 npm run dev`,
    );
    process.exit(1);
  }

  fs.mkdirSync(stateDir, { recursive: true });

  const devEnv = {
    ...process.env,
    PAPERPI_ENV: "dev",
    PORT: String(apiPort),
    PAPERPI_API_PORT: String(apiPort),
    PAPERPI_VITE_PORT: String(webPort),
    PAPERPI_REMOTE_GATEWAY_PORT: String(gatewayPort),
    PAPERPI_STATE_DIR: stateDir,
  };
  delete devEnv.PAPERPI_DISABLE_VITE_PROXY;

  console.log("");
  console.log("PaperPi DEV Environment (Isolated from pinned Release/Test App)");
  console.log("──────────────────────────────────────────────────────────");
  if (!serverOnly) {
    console.log(`  Dev Web (Vite HMR):  http://127.0.0.1:${webPort}`);
  }
  if (!webOnly) {
    console.log(`  Dev Kernel API:      http://127.0.0.1:${apiPort}`);
  }
  console.log(`  Dev Gateway Default: :${gatewayPort}`);
  console.log(`  Dev State Dir:       ${stateDir}`);
  console.log(`  Test/Release App:    http://127.0.0.1:${cfg.release.port}  (npm run env:status)`);
  console.log("──────────────────────────────────────────────────────────");
  console.log("");

  const children = [];

  function launch(name, binName, binArgs) {
    const binPath = path.join(repoRoot, "node_modules", ".bin", binName);
    const proc = spawn(binPath, binArgs, {
      cwd: repoRoot,
      stdio: "inherit",
      env: devEnv,
      shell: false,
    });
    proc.on("exit", (code) => {
      if (code !== null && code !== 0) {
        console.error(`[paperpi:dev] ${name} exited with code ${code}`);
      }
    });
    children.push(proc);
    return proc;
  }

  if (!webOnly) {
    launch("kernel", "tsx", ["watch", "kernel/server.ts"]);
  }
  if (!serverOnly) {
    launch("web", "vite", []);
  }

  function shutdown() {
    for (const child of children) {
      if (!child.killed) {
        child.kill("SIGTERM");
      }
    }
    process.exit(0);
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[paperpi:dev] failed to start:", err);
  process.exit(1);
});
