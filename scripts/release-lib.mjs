import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export function getEnvConfig(overrides = {}) {
  const home = os.homedir();
  const parsePort = (val, fallback) => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 1 && n <= 65535 ? Math.round(n) : fallback;
  };

  const devApiPort = parsePort(
    overrides.devApiPort ?? process.env.PAPERPI_DEV_PORT ?? process.env.PAPERPI_API_PORT,
    3001,
  );
  const devWebPort = parsePort(
    overrides.devWebPort ?? process.env.PAPERPI_DEV_WEB_PORT ?? process.env.PAPERPI_VITE_PORT,
    5173,
  );
  const devGatewayPort = parsePort(
    overrides.devGatewayPort ?? process.env.PAPERPI_DEV_GATEWAY_PORT,
    8791,
  );
  const devStateDir = path.resolve(
    overrides.devStateDir ??
      process.env.PAPERPI_DEV_STATE_DIR?.trim() ??
      path.join(home, ".paperpi-dev"),
  );

  const testPort = parsePort(
    overrides.testPort ?? process.env.PAPERPI_TEST_PORT,
    3100,
  );
  const testGatewayPort = parsePort(
    overrides.testGatewayPort ?? process.env.PAPERPI_TEST_GATEWAY_PORT,
    8790,
  );
  const testStateDir = path.resolve(
    overrides.testStateDir ??
      process.env.PAPERPI_TEST_STATE_DIR?.trim() ??
      path.join(home, ".paperpi"),
  );
  const releasesRoot = path.resolve(
    overrides.releasesRoot ??
      process.env.PAPERPI_RELEASES_DIR?.trim() ??
      path.join(home, ".paperpi-releases"),
  );

  return {
    dev: {
      env: "dev",
      apiPort: devApiPort,
      webPort: devWebPort,
      gatewayPort: devGatewayPort,
      stateDir: devStateDir,
    },
    release: {
      env: "release",
      port: testPort,
      gatewayPort: testGatewayPort,
      stateDir: testStateDir,
      releasesRoot,
      releasesDir: path.join(releasesRoot, "releases"),
      currentLink: path.join(releasesRoot, "current"),
      runtimeDir: path.join(releasesRoot, "runtime"),
      stateFile: path.join(releasesRoot, "runtime", "test-app.json"),
      logFile: path.join(releasesRoot, "runtime", "test-app.log"),
    },
  };
}

export function probeTcp(host, port, timeoutMs = 250) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
  });
}

export async function fetchHealth(port, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

function sanitizeSlug(raw) {
  return String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function formatUtcStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

function readGitMeta(repoRoot) {
  const runGit = (args) => {
    try {
      return execFileSync("git", args, {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      }).trim();
    } catch {
      return null;
    }
  };
  const commit = runGit(["rev-parse", "--short", "HEAD"]);
  const branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"]);
  const status = runGit(["status", "--porcelain"]);
  return {
    commit,
    branch,
    dirty: status === null ? null : status.length > 0,
  };
}

function copyTree(src, dst, filterFn) {
  fs.cpSync(src, dst, {
    recursive: true,
    dereference: false,
    filter: filterFn,
  });
}

function cloneNodeModules(src, dst) {
  if (!fs.existsSync(src)) {
    throw new Error(`node_modules not found at ${src}. Run "npm install" first.`);
  }
  if (process.platform === "darwin") {
    const res = spawnSync("cp", ["-cR", src, dst], { stdio: "pipe" });
    if (res.status === 0) return "apfs-clone";
  }
  fs.cpSync(src, dst, { recursive: true, dereference: false });
  return "copy";
}

export function atomicUpdateCurrentLink(releasesRoot, releaseId) {
  const currentLink = path.join(releasesRoot, "current");
  const targetRel = path.join("releases", releaseId);
  const absTarget = path.join(releasesRoot, targetRel);
  if (!fs.existsSync(absTarget)) {
    throw new Error(`Release directory does not exist: ${absTarget}`);
  }
  fs.mkdirSync(releasesRoot, { recursive: true });
  const tmpLink = path.join(
    releasesRoot,
    `.current-tmp-${process.pid}-${Date.now()}`,
  );
  try {
    if (fs.existsSync(tmpLink)) fs.unlinkSync(tmpLink);
    fs.symlinkSync(targetRel, tmpLink, "dir");
    fs.renameSync(tmpLink, currentLink);
  } catch (err) {
    try {
      if (fs.existsSync(tmpLink)) fs.unlinkSync(tmpLink);
    } catch {
      // ignore
    }
    throw err;
  }
  return currentLink;
}

export function getCurrentReleaseId(releasesRoot) {
  const currentLink = path.join(releasesRoot, "current");
  try {
    const stat = fs.lstatSync(currentLink);
    if (!stat.isSymbolicLink()) return null;
    const real = fs.realpathSync(currentLink);
    const manifestPath = path.join(real, "release.json");
    if (fs.existsSync(manifestPath)) {
      const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (m && typeof m.id === "string") return m.id;
    }
    return path.basename(real);
  } catch {
    return null;
  }
}

export function listReleases(releasesRoot) {
  const releasesDir = path.join(releasesRoot, "releases");
  if (!fs.existsSync(releasesDir)) return [];
  const currentId = getCurrentReleaseId(releasesRoot);
  const entries = fs.readdirSync(releasesDir, { withFileTypes: true });
  const list = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const dir = path.join(releasesDir, entry.name);
    const manifestPath = path.join(dir, "release.json");
    let manifest = null;
    if (fs.existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      } catch {
        manifest = null;
      }
    }
    const stat = fs.statSync(dir);
    list.push({
      id: manifest?.id || entry.name,
      dir,
      version: manifest?.version || "0.0.0",
      label: manifest?.label || null,
      commit: manifest?.commit || null,
      branch: manifest?.branch || null,
      dirty: typeof manifest?.dirty === "boolean" ? manifest.dirty : null,
      builtAt: manifest?.builtAt || stat.mtime.toISOString(),
      note: manifest?.note || null,
      isCurrent: (manifest?.id || entry.name) === currentId,
    });
  }

  return list.sort((a, b) => String(b.builtAt).localeCompare(String(a.builtAt)));
}

export function createReleaseSnapshot(opts) {
  const repoRoot = path.resolve(opts.repoRoot);
  const releasesRoot = path.resolve(opts.releasesRoot);
  const releasesDir = path.join(releasesRoot, "releases");
  const pkgPath = path.join(repoRoot, "package.json");
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`package.json not found in ${repoRoot}`);
  }

  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const version = String(opts.version || pkg.version || "0.1.0").trim();
  const label = opts.label ? String(opts.label).trim() : null;
  const note = opts.note ? String(opts.note).trim() : null;
  const log = opts.log || ((msg) => console.log(msg));

  if (!opts.skipChecks) {
    log("[release] Running typecheck...");
    const tc = spawnSync("npm", ["run", "typecheck"], {
      cwd: repoRoot,
      stdio: "inherit",
      env: process.env,
    });
    if (tc.status !== 0) {
      throw new Error("Typecheck failed. Fix errors or pass --skip-checks.");
    }

    log("[release] Running test suite...");
    const ts = spawnSync("npm", ["test"], {
      cwd: repoRoot,
      stdio: "inherit",
      env: process.env,
    });
    if (ts.status !== 0) {
      throw new Error("Tests failed. Fix tests or pass --skip-checks.");
    }
  }

  const git = readGitMeta(repoRoot);
  const stamp = formatUtcStamp(opts.now || new Date());
  const prefix = sanitizeSlug(label || `v${version}`) || `v${version}`;
  const commitPart = git.commit ? `-${sanitizeSlug(git.commit)}` : "";
  let releaseId = `${prefix}-${stamp}${commitPart}`;

  fs.mkdirSync(releasesDir, { recursive: true });
  let suffix = 1;
  while (fs.existsSync(path.join(releasesDir, releaseId))) {
    releaseId = `${prefix}-${stamp}${commitPart}-${suffix++}`;
  }

  const stagingDir = path.join(releasesDir, `.staging-${releaseId}-${process.pid}`);
  const finalDir = path.join(releasesDir, releaseId);
  fs.mkdirSync(stagingDir, { recursive: true });

  try {
    log(`[release] Staging immutable snapshot ${releaseId}...`);

    for (const rel of ["kernel", "plugins", "sdk", "web"]) {
      const src = path.join(repoRoot, rel);
      if (!fs.existsSync(src)) {
        if (rel === "web") continue;
        throw new Error(`Required directory missing: ${src}`);
      }
      copyTree(src, path.join(stagingDir, rel), (s) => {
        const base = path.basename(s);
        return base !== ".DS_Store";
      });
    }

    const assetsSrc = path.join(repoRoot, "assets");
    if (fs.existsSync(assetsSrc)) {
      copyTree(assetsSrc, path.join(stagingDir, "assets"), (s) => path.basename(s) !== ".DS_Store");
    }

    const sampleSrc = path.join(repoRoot, "sample-paper");
    if (fs.existsSync(sampleSrc)) {
      copyTree(sampleSrc, path.join(stagingDir, "sample-paper"), (s) => {
        const rel = path.relative(sampleSrc, s).replace(/\\/g, "/");
        if (!rel) return true;
        if (path.basename(s) === ".DS_Store") return false;
        if (rel === ".paperpi" || rel.startsWith(".paperpi/")) return false;
        if (rel.startsWith("library/") && rel.endsWith(".pdf")) return false;
        return true;
      });
    }

    for (const file of ["package.json", "tsconfig.server.json"]) {
      const src = path.join(repoRoot, file);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(stagingDir, file));
      }
    }

    const distWebOut = path.join(stagingDir, "dist", "web");
    if (typeof opts.buildWebFn === "function") {
      opts.buildWebFn({ repoRoot, outDir: distWebOut });
    } else {
      log("[release] Building isolated frontend bundle (dist/web)...");
      const viteBin = path.join(repoRoot, "node_modules", ".bin", "vite");
      const buildRes = spawnSync(
        viteBin,
        ["build", "--outDir", distWebOut, "--emptyOutDir"],
        {
          cwd: repoRoot,
          stdio: "inherit",
          env: process.env,
        },
      );
      if (buildRes.status !== 0) {
        throw new Error("Frontend Vite build failed.");
      }
    }

    let nodeModulesMode = "skipped";
    if (!opts.skipNodeModules) {
      log("[release] Isolating node_modules snapshot...");
      nodeModulesMode = cloneNodeModules(
        path.join(repoRoot, "node_modules"),
        path.join(stagingDir, "node_modules"),
      );
    }

    const manifest = {
      id: releaseId,
      version,
      label: label || `v${version}`,
      commit: git.commit,
      branch: git.branch,
      dirty: git.dirty,
      builtAt: (opts.now || new Date()).toISOString(),
      note,
      sourceRepo: repoRoot,
      nodeModulesMode,
    };

    fs.writeFileSync(
      path.join(stagingDir, "release.json"),
      JSON.stringify(manifest, null, 2) + "\n",
      "utf8",
    );

    fs.renameSync(stagingDir, finalDir);
    atomicUpdateCurrentLink(releasesRoot, releaseId);
    log(`[release] Pinned current -> ${releaseId}`);

    return {
      manifest,
      releaseDir: finalDir,
      currentLink: path.join(releasesRoot, "current"),
    };
  } catch (err) {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

export function pinRelease(releasesRoot, targetSpec) {
  const releases = listReleases(releasesRoot);
  if (releases.length === 0) {
    throw new Error(`No releases found in ${releasesRoot}. Run "npm run release" first.`);
  }

  let chosen = null;
  if (!targetSpec || targetSpec === "prev" || targetSpec === "previous") {
    const curIdx = releases.findIndex((r) => r.isCurrent);
    if (curIdx >= 0 && curIdx + 1 < releases.length) {
      chosen = releases[curIdx + 1];
    } else if (curIdx === -1 && releases.length > 0) {
      chosen = releases[0];
    } else {
      throw new Error("No previous release available to roll back to.");
    }
  } else {
    chosen =
      releases.find((r) => r.id === targetSpec) ||
      releases.find((r) => r.id.startsWith(targetSpec)) ||
      releases.find((r) => r.label === targetSpec);
    if (!chosen) {
      throw new Error(
        `Release "${targetSpec}" not found. Available: ${releases.map((r) => r.id).join(", ")}`,
      );
    }
  }

  atomicUpdateCurrentLink(releasesRoot, chosen.id);
  return chosen;
}

export function pruneReleases(releasesRoot, opts = {}) {
  const keep = Math.max(1, Number(opts.keep ?? 5));
  const protectedSet = new Set(opts.protectedIds || []);
  const releases = listReleases(releasesRoot);
  const removed = [];

  for (let i = 0; i < releases.length; i++) {
    const r = releases[i];
    if (i < keep || r.isCurrent || protectedSet.has(r.id)) {
      continue;
    }
    fs.rmSync(r.dir, { recursive: true, force: true });
    removed.push(r.id);
  }

  return {
    kept: releases.filter((r) => !removed.includes(r.id)).map((r) => r.id),
    removed,
  };
}

export function readTestAppState(cfg) {
  const stateFile = cfg.release.stateFile;
  if (!fs.existsSync(stateFile)) return null;
  try {
    return JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {
    return null;
  }
}

function writeTestAppState(cfg, state) {
  fs.mkdirSync(cfg.release.runtimeDir, { recursive: true });
  fs.writeFileSync(
    cfg.release.stateFile,
    JSON.stringify(state, null, 2) + "\n",
    "utf8",
  );
}

function clearTestAppState(cfg) {
  try {
    if (fs.existsSync(cfg.release.stateFile)) {
      fs.unlinkSync(cfg.release.stateFile);
    }
  } catch {
    // ignore
  }
}

export function tailFile(filePath, lines = 40) {
  if (!fs.existsSync(filePath)) return "";
  const content = fs.readFileSync(filePath, "utf8");
  const all = content.split(/\r?\n/);
  return all.slice(-Math.max(1, lines)).join("\n");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function stopTestApp(cfg, opts = {}) {
  const log = opts.log || ((msg) => console.log(msg));
  const state = readTestAppState(cfg);
  if (!state || !state.pid) {
    clearTestAppState(cfg);
    return { stopped: false, reason: "not-running" };
  }

  const pid = Number(state.pid);
  if (!isProcessAlive(pid)) {
    clearTestAppState(cfg);
    return { stopped: false, reason: "stale-pid", pid };
  }

  log(`[test-app] Stopping PaperPi release app (PID ${pid})...`);
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
  }

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) break;
    await sleep(150);
  }

  if (isProcessAlive(pid)) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // ignore
      }
    }
    await sleep(200);
  }

  clearTestAppState(cfg);
  return { stopped: true, pid };
}

export async function startTestApp(cfg, opts = {}) {
  const log = opts.log || ((msg) => console.log(msg));
  const { currentLink, runtimeDir, logFile, port, gatewayPort, stateDir } = cfg.release;

  if (!fs.existsSync(currentLink)) {
    throw new Error(
      `No pinned release found at ${currentLink}. Run "npm run release" first to build and pin a release.`,
    );
  }

  const releaseDir = fs.realpathSync(currentLink);
  const manifestPath = path.join(releaseDir, "release.json");
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    : { id: path.basename(releaseDir), version: "0.0.0" };

  const existing = readTestAppState(cfg);
  if (existing?.pid && isProcessAlive(existing.pid)) {
    const health = await fetchHealth(existing.port || port);
    if (health?.ok) {
      return {
        alreadyRunning: true,
        state: existing,
        health,
      };
    }
    await stopTestApp(cfg, { log });
  } else if (existing) {
    clearTestAppState(cfg);
  }

  const portBusy = await probeTcp("127.0.0.1", port, 250);
  if (portBusy) {
    throw new Error(
      `Port ${port} is already occupied by another process. Free port ${port} or set PAPERPI_TEST_PORT to another port.`,
    );
  }

  const tsxBin = path.join(releaseDir, "node_modules", ".bin", "tsx");
  const serverEntry = path.join(releaseDir, "kernel", "server.ts");
  if (!fs.existsSync(tsxBin)) {
    throw new Error(`tsx binary missing in release snapshot: ${tsxBin}`);
  }
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`kernel/server.ts missing in release snapshot: ${serverEntry}`);
  }

  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const logFd = fs.openSync(logFile, "a");
  fs.writeSync(
    logFd,
    `\n===== [${new Date().toISOString()}] Starting PaperPi release ${manifest.id} on :${port} =====\n`,
  );

  const childEnv = {
    ...process.env,
    PAPERPI_ENV: "release",
    PAPERPI_DISABLE_VITE_PROXY: "1",
    PAPERPI_RELEASE_ID: manifest.id,
    PAPERPI_STATE_DIR: stateDir,
    PAPERPI_REMOTE_GATEWAY_PORT: String(gatewayPort),
    PORT: String(port),
  };
  delete childEnv.PAPERPI_VITE_PORT;
  delete childEnv.PAPERPI_API_PORT;

  const child = spawn(tsxBin, [serverEntry], {
    cwd: releaseDir,
    env: childEnv,
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
  fs.closeSync(logFd);

  let earlyExit = null;
  child.once("exit", (code, signal) => {
    earlyExit = { code, signal };
  });
  child.unref();

  const state = {
    pid: child.pid,
    port,
    gatewayPort,
    stateDir,
    releaseId: manifest.id,
    version: manifest.version,
    label: manifest.label || `v${manifest.version}`,
    commit: manifest.commit || null,
    releaseDir,
    logFile,
    startedAt: new Date().toISOString(),
  };
  writeTestAppState(cfg, state);

  const timeoutMs = Number(opts.timeoutMs || 20000);
  const deadline = Date.now() + timeoutMs;
  let health = null;

  while (Date.now() < deadline) {
    if (earlyExit) {
      clearTestAppState(cfg);
      const tail = tailFile(logFile, 30);
      throw new Error(
        `Test app exited prematurely (code=${earlyExit.code}, signal=${earlyExit.signal}).\nLog (${logFile}):\n${tail}`,
      );
    }
    health = await fetchHealth(port, 800);
    if (health?.ok) break;
    await sleep(200);
  }

  if (!health?.ok) {
    await stopTestApp(cfg, { log: () => {} });
    const tail = tailFile(logFile, 30);
    throw new Error(
      `Timed out waiting for PaperPi test app on http://127.0.0.1:${port}/api/health.\nLog (${logFile}):\n${tail}`,
    );
  }

  log(`[test-app] Running release ${manifest.id} -> http://127.0.0.1:${port} (PID ${child.pid})`);
  return {
    alreadyRunning: false,
    state,
    health,
  };
}

export async function restartTestApp(cfg, opts = {}) {
  await stopTestApp(cfg, opts);
  return startTestApp(cfg, opts);
}

export async function getEnvStatus(cfg) {
  const [devApiHealth, devWebOpen, testHealth] = await Promise.all([
    fetchHealth(cfg.dev.apiPort, 800),
    probeTcp("127.0.0.1", cfg.dev.webPort, 250),
    fetchHealth(cfg.release.port, 800),
  ]);

  const savedTest = readTestAppState(cfg);
  const pidAlive = savedTest?.pid ? isProcessAlive(savedTest.pid) : false;
  const currentReleaseId = getCurrentReleaseId(cfg.release.releasesRoot);
  const releases = listReleases(cfg.release.releasesRoot);

  return {
    dev: {
      running: Boolean(devApiHealth?.ok || devWebOpen),
      apiRunning: Boolean(devApiHealth?.ok),
      webRunning: devWebOpen,
      apiPort: cfg.dev.apiPort,
      webPort: cfg.dev.webPort,
      gatewayPort: cfg.dev.gatewayPort,
      stateDir: cfg.dev.stateDir,
      health: devApiHealth,
    },
    release: {
      running: Boolean(testHealth?.ok),
      managedPid: pidAlive ? savedTest.pid : null,
      stalePid: savedTest?.pid && !pidAlive ? savedTest.pid : null,
      port: cfg.release.port,
      gatewayPort: cfg.release.gatewayPort,
      stateDir: cfg.release.stateDir,
      releasesRoot: cfg.release.releasesRoot,
      logFile: cfg.release.logFile,
      currentReleaseId,
      runningReleaseId: testHealth?.runtime?.releaseId || savedTest?.releaseId || null,
      needsRestart: Boolean(
        testHealth?.ok &&
          currentReleaseId &&
          testHealth?.runtime?.releaseId &&
          testHealth.runtime.releaseId !== currentReleaseId,
      ),
      releasesCount: releases.length,
      health: testHealth,
    },
  };
}
