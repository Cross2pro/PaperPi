#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function isGitRepo() {
  try {
    execFileSync("git", ["rev-parse", "--git-dir"], {
      cwd: repoRoot,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function main() {
  if (!isGitRepo()) {
    process.exit(0);
  }

  const hookPath = path.join(repoRoot, ".githooks", "pre-commit");
  if (!fs.existsSync(hookPath)) {
    console.error(`[paperpi:hooks] Missing hook file: ${hookPath}`);
    process.exit(1);
  }

  fs.chmodSync(hookPath, 0o755);
  execFileSync("git", ["config", "core.hooksPath", ".githooks"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  console.log("[paperpi:hooks] Installed git hooks (core.hooksPath = .githooks)");
}

main();
