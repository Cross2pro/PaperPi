#!/usr/bin/env node
/**
 * PaperPi Style & Theme Token Audit
 *
 * Prevents broken/transparent UI caused by undefined CSS variables,
 * hallucinated Tailwind theme classes, or floating popovers missing an opaque background.
 *
 * Usage:
 *   node scripts/check-styles.mjs          # audit full repo
 *   node scripts/check-styles.mjs --staged # audit only staged files (used by pre-commit)
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const REPO_ROOT = process.cwd();
const KNOWN_RUNTIME_CSS_VARS = new Set([
  "--total-scale-factor", // set at runtime by pdf.js on .textLayer
  "--scale-factor",
]);

const DISALLOWED_UNDEFINED_TAILWIND_RE =
  /\b(?:bg|text|border)-(?:paper-(?:border|bg|card|surface|chrome)|ink-(?:primary|secondary|muted))\b/g;

function walk(dir, matcher, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") {
      continue;
    }
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(abs, matcher, out);
    } else if (matcher(abs)) {
      out.push(abs);
    }
  }
  return out;
}

function lineAt(content, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function collectDefinedCssVars(content) {
  const vars = new Set();
  for (const m of content.matchAll(/(--[a-z0-9-]+)\s*:/gi)) {
    vars.add(m[1]);
  }
  return vars;
}

function getStagedRelFiles(repoRoot) {
  try {
    const out = execFileSync(
      "git",
      ["diff", "--cached", "--name-only", "--diff-filter=ACMR"],
      { cwd: repoRoot, encoding: "utf8" },
    );
    return new Set(
      out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
  } catch {
    return null;
  }
}

export function auditStyles(repoRoot = REPO_ROOT, opts = {}) {
  const findings = [];
  const onlyFiles = opts.onlyFiles ? new Set(opts.onlyFiles) : null;

  const indexCssPath = path.join(repoRoot, "web", "src", "index.css");
  const indexCss = fs.existsSync(indexCssPath)
    ? fs.readFileSync(indexCssPath, "utf8")
    : "";
  const rootCssVars = collectDefinedCssVars(indexCss);

  // 1. Audit web/src/**/*.{ts,tsx,css}
  const webFiles = walk(path.join(repoRoot, "web", "src"), (abs) =>
    /\.(ts|tsx|css)$/.test(abs),
  );
  for (const abs of webFiles) {
    const rel = path.relative(repoRoot, abs).replaceAll(path.sep, "/");
    if (onlyFiles && !onlyFiles.has(rel)) continue;
    const content = fs.readFileSync(abs, "utf8");
    const localVars = collectDefinedCssVars(content);

    // 1a. Undefined var(--...) without fallback
    for (const m of content.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(,)?/gi)) {
      const name = m[1];
      const hasFallback = Boolean(m[2]);
      if (
        !hasFallback &&
        !rootCssVars.has(name) &&
        !localVars.has(name) &&
        !KNOWN_RUNTIME_CSS_VARS.has(name)
      ) {
        findings.push({
          ruleId: "web-undefined-css-var",
          file: rel,
          line: lineAt(content, m.index ?? 0),
          message: `Undefined CSS variable "${name}" in ${rel} (not declared in web/src/index.css).`,
        });
      }
    }

    // 1b. Undefined Tailwind theme token class names
    if (rel.endsWith(".tsx") || rel.endsWith(".ts")) {
      for (const m of content.matchAll(DISALLOWED_UNDEFINED_TAILWIND_RE)) {
        findings.push({
          ruleId: "web-undefined-theme-class",
          file: rel,
          line: lineAt(content, m.index ?? 0),
          message: `Undefined theme utility class "${m[0]}" (use var(--...) tokens or shared shell classes from web/src/index.css).`,
        });
      }

      // 1c. Floating popover containers must declare an opaque surface
      for (const m of content.matchAll(/className\s*=\s*(?:"([^"]*)"|`([^`]*)`)/g)) {
        const cls = m[1] ?? m[2] ?? "";
        if (
          /\babsolute\b/.test(cls) &&
          /\bshadow-lg\b/.test(cls) &&
          /\bz-50\b/.test(cls) &&
          !/\bpaperpi-popover\b/.test(cls) &&
          !/\bbg-/.test(cls)
        ) {
          findings.push({
            ruleId: "web-transparent-popover",
            file: rel,
            line: lineAt(content, m.index ?? 0),
            message: `Floating popover container is missing an opaque background (use "paperpi-popover" or an explicit bg-* surface class).`,
          });
        }
      }
    }
  }

  // 2. Audit plugins/*/ui/**/*.html
  const pluginHtmlFiles = walk(path.join(repoRoot, "plugins"), (abs) =>
    /\/ui\/.*\.html$/i.test(abs.replaceAll(path.sep, "/")),
  );
  for (const abs of pluginHtmlFiles) {
    const rel = path.relative(repoRoot, abs).replaceAll(path.sep, "/");
    if (onlyFiles && !onlyFiles.has(rel)) continue;
    const content = fs.readFileSync(abs, "utf8");
    const localVars = collectDefinedCssVars(content);

    for (const m of content.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(,)?/gi)) {
      const name = m[1];
      const hasFallback = Boolean(m[2]);
      if (!hasFallback && !localVars.has(name) && !KNOWN_RUNTIME_CSS_VARS.has(name)) {
        findings.push({
          ruleId: "plugin-undefined-css-var",
          file: rel,
          line: lineAt(content, m.index ?? 0),
          message: `Undefined CSS variable "${name}" in plugin surface ${rel} (declare it in :root or provide a fallback).`,
        });
      }
    }
  }

  return findings;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const staged = process.argv.includes("--staged");
  const onlyFiles = staged ? getStagedRelFiles(REPO_ROOT) : null;
  const findings = auditStyles(REPO_ROOT, { onlyFiles });

  if (findings.length === 0) {
    console.log(
      staged
        ? "✔ PaperPi style audit passed (staged files)."
        : "✔ PaperPi style audit passed (0 issues).",
    );
    process.exit(0);
  }

  console.error(`\n✖ PaperPi Style Audit found ${findings.length} issue(s):\n`);
  for (const f of findings) {
    console.error(`  [${f.ruleId}] ${f.file}:${f.line}`);
    console.error(`    ${f.message}`);
  }
  console.error("");
  process.exit(1);
}
