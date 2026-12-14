#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { auditPlugins } from "./plugin-audit-lib.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const args = new Set(process.argv.slice(2));
const stagedOnly = args.has("--staged");
const strict = args.has("--strict");
const jsonMode = args.has("--json");
const quietPreexisting = args.has("--quiet-preexisting");

function getStagedFiles() {
  try {
    const out = execFileSync(
      "git",
      ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
      { cwd: repoRoot, encoding: "buffer", maxBuffer: 16 * 1024 * 1024 },
    );
    return out
      .toString("utf8")
      .split("\0")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function createStagedReader(stagedSet) {
  const cache = new Map();
  return (relPath) => {
    if (!stagedSet.has(relPath)) return null;
    if (cache.has(relPath)) return cache.get(relPath);
    try {
      const buf = execFileSync("git", ["show", `:${relPath}`], {
        cwd: repoRoot,
        encoding: "buffer",
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const text = buf.toString("utf8");
      cache.set(relPath, text);
      return text;
    } catch {
      const abs = path.join(repoRoot, relPath);
      const fallback = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      cache.set(relPath, fallback);
      return fallback;
    }
  };
}

function formatLocation(f) {
  return f.line ? `${f.file}:${f.line}` : f.file;
}

function main() {
  const stagedFiles = stagedOnly ? getStagedFiles() : [];
  const stagedSet = new Set(stagedFiles);

  const result = auditPlugins({
    repoRoot,
    stagedOnly,
    stagedFiles,
    readFileOverride: stagedOnly ? createStagedReader(stagedSet) : undefined,
  });

  if (stagedOnly && result.skipped) {
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        "[paperpi:check-plugins] No staged plugin/kernel/sdk/web files — skipped.",
      );
    }
    process.exit(0);
  }

  const activeFindings = stagedOnly
    ? result.findings.filter((f) => f.inStagedScope)
    : result.findings;
  const preexistingFindings = stagedOnly
    ? result.findings.filter((f) => !f.inStagedScope)
    : [];

  const blocking = activeFindings.filter(
    (f) => f.severity === "error" || (strict && f.severity === "warn"),
  );
  const advisory = activeFindings.filter(
    (f) => f.severity === "warn" && !strict,
  );

  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          ...result,
          strict,
          blockingCount: blocking.length,
        },
        null,
        2,
      ),
    );
    process.exit(blocking.length > 0 ? 1 : 0);
  }

  console.log("");
  console.log(
    `PaperPi Plugin Design Philosophy Audit (${result.pluginIds.length} plugins${stagedOnly ? ", staged scope" : ""}${strict ? ", strict" : ""})`,
  );
  console.log("──────────────────────────────────────────────────────────");

  if (blocking.length > 0) {
    console.log(`\n✖ Errors (blocking: ${blocking.length}):`);
    for (const f of blocking) {
      console.log(`  [${f.ruleId}] ${formatLocation(f)}`);
      console.log(`    ${f.message}`);
      console.log(`    → ${f.fixHint}`);
    }
  }

  if (advisory.length > 0) {
    console.log(`\n⚠ Warnings (advisory: ${advisory.length}):`);
    for (const f of advisory) {
      console.log(`  [${f.ruleId}] ${formatLocation(f)}`);
      console.log(`    ${f.message}`);
      console.log(`    → ${f.fixHint}`);
    }
  }

  if (stagedOnly && !quietPreexisting && preexistingFindings.length > 0) {
    const preErr = preexistingFindings.filter((f) => f.severity === "error").length;
    const preWarn = preexistingFindings.filter((f) => f.severity === "warn").length;
    console.log(
      `\nℹ Pre-existing findings in untouched files (non-blocking): ${preErr} error(s), ${preWarn} warning(s). Run 'npm run check:plugins' to view all.`,
    );
  }

  if (blocking.length === 0 && advisory.length === 0) {
    console.log("✓ All checked plugin rules passed.");
  } else {
    console.log(
      `\nSummary: ${blocking.length} blocking, ${advisory.length} warning(s).`,
    );
  }

  process.exit(blocking.length > 0 ? 1 : 0);
}

main();
