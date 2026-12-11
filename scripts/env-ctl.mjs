import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createReleaseSnapshot,
  getEnvConfig,
  getEnvStatus,
  listReleases,
  pinRelease,
  pruneReleases,
  restartTestApp,
  startTestApp,
  stopTestApp,
  tailFile,
} from "./release-lib.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("-")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (token === "-f") {
      flags.follow = true;
    } else if (token === "-n" && argv[i + 1]) {
      flags.lines = argv[++i];
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function printStatus(status) {
  const { dev, release } = status;
  console.log("");
  console.log("PaperPi Environment Status");
  console.log("──────────────────────────────────────────────────────────");
  console.log(
    `[DEV]      ${dev.running ? "RUNNING" : "STOPPED"}` +
      `  (Web :${dev.webPort} ${dev.webRunning ? "UP" : "down"}, API :${dev.apiPort} ${dev.apiRunning ? "UP" : "down"})`,
  );
  console.log(`           URL:         http://127.0.0.1:${dev.webPort}`);
  console.log(`           API:         http://127.0.0.1:${dev.apiPort}`);
  console.log(`           Gateway:     :${dev.gatewayPort} (default)`);
  console.log(`           State Dir:   ${dev.stateDir}`);
  if (dev.health?.runtime?.env && dev.health.runtime.env !== "dev") {
    console.log(
      `           Note:        Port ${dev.apiPort} is currently serving env="${dev.health.runtime.env}" (appRoot: ${dev.health.runtime.appRoot})`,
    );
  }
  console.log("");
  console.log(
    `[RELEASE]  ${release.running ? "RUNNING" : "STOPPED"}` +
      (release.managedPid ? `  (PID ${release.managedPid})` : ""),
  );
  console.log(`           URL:         http://127.0.0.1:${release.port}`);
  console.log(`           Gateway:     :${release.gatewayPort} (default)`);
  console.log(`           State Dir:   ${release.stateDir}`);
  console.log(`           Pinned:      ${release.currentReleaseId || "(none — run npm run release)"}`);
  if (release.running) {
    console.log(`           Serving:     ${release.runningReleaseId || "(unknown)"}`);
  }
  if (release.needsRestart) {
    console.log(
      `           Notice:      New release pinned! Run "npm run test-app:restart" to switch.`,
    );
  }
  console.log(`           Releases:    ${release.releasesCount} stored in ${release.releasesRoot}`);
  console.log(`           Log File:    ${release.logFile}`);
  console.log("──────────────────────────────────────────────────────────");
  console.log("");
}

function printUsage() {
  console.log(`
PaperPi Dev / Release Environment Controller

Usage:
  node scripts/env-ctl.mjs <command> [options]

Commands:
  release [--label <name>] [--version <ver>] [--note <text>] [--skip-checks] [--no-restart]
      Verify, build an isolated snapshot into ~/.paperpi-releases, pin current, and start/restart the Test App.

  release:list
      List all pinned/archived releases.

  release:rollback [releaseId|prev] [--no-restart]
      Atomically pin a previous (or specified) release and restart the Test App.

  release:prune [--keep <N>]
      Remove old releases beyond the newest N (default 5), preserving current and running releases.

  start       Start the pinned Release/Test App in background (default http://127.0.0.1:3100)
  stop        Stop the background Release/Test App
  restart     Restart the Release/Test App to pick up current release
  status      Show status of both Dev and Release/Test environments
  logs [-f] [--lines <N>]
              Show logs of the Release/Test App
`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    printUsage();
    process.exit(0);
  }

  const { positional, flags } = parseArgs(rest);
  const cfg = getEnvConfig();

  switch (cmd) {
    case "release": {
      const skipChecks = Boolean(flags["skip-checks"] || flags["skip-tests"]);
      const noRestart = Boolean(flags["no-restart"] || flags["no-start"]);
      const res = createReleaseSnapshot({
        repoRoot,
        releasesRoot: cfg.release.releasesRoot,
        label: typeof flags.label === "string" ? flags.label : undefined,
        version: typeof flags.version === "string" ? flags.version : undefined,
        note: typeof flags.note === "string" ? flags.note : undefined,
        skipChecks,
      });

      console.log("");
      console.log(`[release] Snapshot created & pinned: ${res.manifest.id}`);
      console.log(`[release] Path: ${res.releaseDir}`);

      if (!noRestart) {
        const started = await restartTestApp(cfg);
        console.log(
          `[release] Test/Release App live at http://127.0.0.1:${started.state.port} (PID ${started.state.pid})`,
        );
      } else {
        console.log(
          `[release] Skipped restart (--no-restart). Run "npm run test-app:restart" when ready.`,
        );
      }
      return;
    }

    case "release:list": {
      const status = await getEnvStatus(cfg);
      const releases = listReleases(cfg.release.releasesRoot);
      if (releases.length === 0) {
        console.log(
          `No releases found in ${cfg.release.releasesRoot}. Run "npm run release" first.`,
        );
        return;
      }
      console.log(`\nReleases in ${cfg.release.releasesRoot}:\n`);
      for (const r of releases) {
        const markers = [];
        if (r.isCurrent) markers.push("CURRENT");
        if (status.release.running && status.release.runningReleaseId === r.id) {
          markers.push("RUNNING");
        }
        const badge = markers.length > 0 ? ` [${markers.join(", ")}]` : "";
        const meta = [
          r.commit ? `commit:${r.commit}${r.dirty ? "*" : ""}` : null,
          r.builtAt,
          r.note ? `"${r.note}"` : null,
        ]
          .filter(Boolean)
          .join("  ");
        console.log(`  ${r.id}${badge}`);
        if (meta) console.log(`    ${meta}`);
      }
      console.log("");
      return;
    }

    case "release:rollback": {
      const target = positional[0] || "prev";
      const chosen = pinRelease(cfg.release.releasesRoot, target);
      console.log(`[release] Pinned current -> ${chosen.id}`);
      if (!flags["no-restart"]) {
        const started = await restartTestApp(cfg);
        console.log(
          `[release] Test/Release App switched to ${chosen.id} at http://127.0.0.1:${started.state.port} (PID ${started.state.pid})`,
        );
      }
      return;
    }

    case "release:prune": {
      const keep = Number(flags.keep || 5);
      const status = await getEnvStatus(cfg);
      const protectedIds = status.release.runningReleaseId
        ? [status.release.runningReleaseId]
        : [];
      const res = pruneReleases(cfg.release.releasesRoot, {
        keep,
        protectedIds,
      });
      console.log(
        `[release] Pruned ${res.removed.length} old release(s), kept ${res.kept.length}.`,
      );
      if (res.removed.length > 0) {
        for (const id of res.removed) {
          console.log(`  - removed ${id}`);
        }
      }
      return;
    }

    case "start": {
      const res = await startTestApp(cfg);
      if (res.alreadyRunning) {
        console.log(
          `[test-app] Already running release ${res.state.releaseId} at http://127.0.0.1:${res.state.port} (PID ${res.state.pid})`,
        );
      }
      return;
    }

    case "stop": {
      const res = await stopTestApp(cfg);
      if (res.stopped) {
        console.log(`[test-app] Stopped (PID ${res.pid}).`);
      } else {
        console.log(`[test-app] Not running (${res.reason}).`);
      }
      return;
    }

    case "restart": {
      const res = await restartTestApp(cfg);
      console.log(
        `[test-app] Restarted release ${res.state.releaseId} at http://127.0.0.1:${res.state.port} (PID ${res.state.pid})`,
      );
      return;
    }

    case "status": {
      const status = await getEnvStatus(cfg);
      if (flags.json) {
        console.log(JSON.stringify(status, null, 2));
      } else {
        printStatus(status);
      }
      return;
    }

    case "logs": {
      const logFile = cfg.release.logFile;
      if (!fs.existsSync(logFile)) {
        console.log(`No log file yet at ${logFile}.`);
        return;
      }
      const lines = Number(flags.lines || 60);
      if (flags.follow) {
        const proc = spawn("tail", ["-n", String(lines), "-f", logFile], {
          stdio: "inherit",
        });
        proc.on("exit", (code) => process.exit(code ?? 0));
      } else {
        console.log(tailFile(logFile, lines));
      }
      return;
    }

    default:
      console.error(`Unknown command: ${cmd}`);
      printUsage();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[paperpi-ctl] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
