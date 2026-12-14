import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SERVER_ROOT_DEPS = [
  "@earendil-works/pi-ai",
  "@earendil-works/pi-coding-agent",
  "@hono/node-server",
  "chokidar",
  "diff",
  "hono",
  "jiti",
  "pdfkit",
  "svg-to-pdfkit",
  "tsx",
  "typebox",
  "undici",
  "yaml",
];

function extractTopLevelPackageName(lockPkgKey) {
  if (!lockPkgKey.startsWith("node_modules/")) return null;
  const parts = lockPkgKey.slice("node_modules/".length).split("/");
  if (!parts[0]) return null;
  if (parts[0].startsWith("@")) {
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
  }
  return parts[0];
}

function resolveLockPackageKey(packagesMap, parentKey, depName) {
  let current = parentKey;
  while (current) {
    const nestedKey = `${current}/node_modules/${depName}`;
    if (Object.prototype.hasOwnProperty.call(packagesMap, nestedKey)) {
      return nestedKey;
    }
    const markerIdx = current.lastIndexOf("/node_modules/");
    current = markerIdx === -1 ? "" : current.slice(0, markerIdx);
  }
  const rootKey = `node_modules/${depName}`;
  return Object.prototype.hasOwnProperty.call(packagesMap, rootKey)
    ? rootKey
    : null;
}

/**
 * Compute the minimal sorted list of top-level `node_modules/<pkg>` directory names
 * required to run PaperPi's Node/tsx microkernel and plugins offline.
 */
export function resolveServerDependencyClosure(
  lockJson,
  rootDeps = SERVER_ROOT_DEPS,
) {
  const packagesMap =
    lockJson && typeof lockJson === "object" && lockJson.packages
      ? lockJson.packages
      : {};

  const visitedKeys = new Set();
  const queue = [];

  for (const dep of rootDeps) {
    const key = `node_modules/${dep}`;
    if (Object.prototype.hasOwnProperty.call(packagesMap, key) && !visitedKeys.has(key)) {
      visitedKeys.add(key);
      queue.push(key);
    }
  }

  while (queue.length > 0) {
    const pkgKey = queue.shift();
    const meta = packagesMap[pkgKey] || {};
    const combinedDeps = {
      ...(meta.dependencies || {}),
      ...(meta.optionalDependencies || {}),
      ...(meta.peerDependencies || {}),
    };

    for (const depName of Object.keys(combinedDeps)) {
      const targetKey = resolveLockPackageKey(packagesMap, pkgKey, depName);
      if (targetKey && !visitedKeys.has(targetKey)) {
        visitedKeys.add(targetKey);
        queue.push(targetKey);
      }
    }
  }

  const topLevelPackages = new Set();
  for (const key of visitedKeys) {
    const topName = extractTopLevelPackageName(key);
    if (topName) topLevelPackages.add(topName);
  }

  return [...topLevelPackages].sort();
}

function copyTreeFiltered(src, dst, filterFn) {
  fs.cpSync(src, dst, {
    recursive: true,
    dereference: false,
    filter: filterFn,
  });
}

function copyPackageDir(srcDir, dstDir) {
  fs.mkdirSync(path.dirname(dstDir), { recursive: true });
  if (process.platform === "darwin") {
    const res = spawnSync("cp", ["-cR", srcDir, dstDir], { stdio: "pipe" });
    if (res.status === 0) {
      cleanPackageArtifacts(dstDir);
      return;
    }
  }
  copyTreeFiltered(srcDir, dstDir, (srcPath) => {
    const base = path.basename(srcPath);
    if (base === ".DS_Store" || base === ".bin") return false;
    return true;
  });
}

function cleanPackageArtifacts(dir) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.name === ".DS_Store" || entry.name === ".bin") {
      fs.rmSync(full, { recursive: true, force: true });
    } else if (entry.isDirectory()) {
      cleanPackageArtifacts(full);
    }
  }
}

function dirSizeBytes(dir) {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        total += fs.statSync(full).size;
      }
    }
  }
  return total;
}

function formatUtcStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

export function prepareTauriRuntime(opts = {}) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(opts.repoRoot || path.join(__dirname, ".."));
  const stagingDir = path.resolve(
    opts.stagingDir || path.join(repoRoot, "src-tauri", "resources", "paperpi-runtime"),
  );
  const skipWebBuild = Boolean(opts.skipWebBuild);
  const skipNodeModules = Boolean(opts.skipNodeModules);
  const skipSmoke = Boolean(opts.skipSmoke);
  const log = opts.log || ((msg) => console.log(msg));

  const pkgPath = path.join(repoRoot, "package.json");
  const lockPath = path.join(repoRoot, "package-lock.json");
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`package.json not found at ${pkgPath}`);
  }
  if (!fs.existsSync(lockPath)) {
    throw new Error(`package-lock.json not found at ${lockPath}`);
  }

  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const lockJson = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const version = String(pkg.version || "0.1.0").trim();

  if (!skipWebBuild) {
    log("[tauri-prepare] Building frontend bundle (dist/web)...");
    const viteBin = path.join(repoRoot, "node_modules", ".bin", "vite");
    const buildRes = spawnSync(viteBin, ["build"], {
      cwd: repoRoot,
      stdio: "inherit",
      env: process.env,
    });
    if (buildRes.status !== 0) {
      throw new Error("Vite build failed during tauri-prepare.");
    }
  }

  const distWebDir = path.join(repoRoot, "dist", "web");
  if (!fs.existsSync(path.join(distWebDir, "index.html"))) {
    throw new Error(`Built frontend bundle missing at ${distWebDir}/index.html`);
  }

  log(`[tauri-prepare] Cleaning staging dir ${stagingDir}...`);
  fs.mkdirSync(stagingDir, { recursive: true });
  for (const entry of fs.readdirSync(stagingDir)) {
    if (entry === ".gitkeep") continue;
    fs.rmSync(path.join(stagingDir, entry), { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(stagingDir, ".gitkeep"), "", "utf8");

  for (const relDir of ["kernel", "plugins", "sdk", "web", "assets"]) {
    const src = path.join(repoRoot, relDir);
    if (!fs.existsSync(src)) {
      if (relDir === "assets") continue;
      throw new Error(`Required directory missing: ${src}`);
    }
    copyTreeFiltered(src, path.join(stagingDir, relDir), (s) => path.basename(s) !== ".DS_Store");
  }

  copyTreeFiltered(
    distWebDir,
    path.join(stagingDir, "dist", "web"),
    (s) => path.basename(s) !== ".DS_Store",
  );

  const sampleSrc = path.join(repoRoot, "sample-paper");
  if (fs.existsSync(sampleSrc)) {
    copyTreeFiltered(sampleSrc, path.join(stagingDir, "sample-paper"), (s) => {
      const rel = path.relative(sampleSrc, s).replace(/\\/g, "/");
      if (!rel) return true;
      if (path.basename(s) === ".DS_Store") return false;
      if (rel === ".paperpi" || rel.startsWith(".paperpi/")) return false;
      if (rel.startsWith("library/") && rel.endsWith(".pdf")) return false;
      return true;
    });
  }

  for (const relFile of ["package.json", "tsconfig.server.json"]) {
    const src = path.join(repoRoot, relFile);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(stagingDir, relFile));
    }
  }

  const stamp = formatUtcStamp();
  const manifest = {
    id: `desktop-${version}-${stamp}`,
    version,
    label: "desktop",
    builtAt: new Date().toISOString(),
    desktop: true,
  };
  fs.writeFileSync(
    path.join(stagingDir, "release.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8",
  );

  let copiedPackages = 0;
  if (!skipNodeModules) {
    const closure = resolveServerDependencyClosure(lockJson, SERVER_ROOT_DEPS);
    const repoNodeModules = path.join(repoRoot, "node_modules");
    const stagedNodeModules = path.join(stagingDir, "node_modules");
    fs.mkdirSync(stagedNodeModules, { recursive: true });

    log(`[tauri-prepare] Staging ${closure.length} server runtime packages...`);
    for (const pkgName of closure) {
      const srcPkg = path.join(repoNodeModules, pkgName);
      if (!fs.existsSync(srcPkg)) {
        // Optional dependency for another OS/arch — skip cleanly
        continue;
      }
      const dstPkg = path.join(stagedNodeModules, pkgName);
      copyPackageDir(srcPkg, dstPkg);
      copiedPackages += 1;
    }

    if (!skipSmoke) {
      log("[tauri-prepare] Running staged kernel import smoke check...");
      const tsxCli = path.join(stagedNodeModules, "tsx", "dist", "cli.mjs");
      if (!fs.existsSync(tsxCli)) {
        throw new Error(`tsx CLI missing in staged runtime: ${tsxCli}`);
      }
      const smokeRes = spawnSync(
        process.execPath,
        [
          tsxCli,
          "-e",
          'import("./kernel/server.ts").then(m => { if (typeof m.createPaperPiApp !== "function") process.exit(1); })',
        ],
        {
          cwd: stagingDir,
          env: process.env,
          stdio: "inherit",
        },
      );
      if (smokeRes.status !== 0) {
        throw new Error("Staged kernel smoke import failed!");
      }
    }
  }

  const sizeMb = (dirSizeBytes(stagingDir) / (1024 * 1024)).toFixed(1);
  log(
    `[tauri-prepare] Ready: ${stagingDir} (${copiedPackages} packages, ~${sizeMb} MB)`,
  );

  return {
    stagingDir,
    copiedPackages,
    sizeMb: Number(sizeMb),
    manifest,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const args = new Set(process.argv.slice(2));
  try {
    prepareTauriRuntime({
      skipWebBuild: args.has("--skip-web-build"),
      skipNodeModules: args.has("--skip-node-modules"),
      skipSmoke: args.has("--skip-smoke"),
    });
  } catch (err) {
    console.error("[tauri-prepare] Error:", err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
