import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  resolveServerDependencyClosure,
  SERVER_ROOT_DEPS,
} from "../scripts/tauri-prepare.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

test("tauri.conf.json configures PaperPi desktop wrapper and runtime resource bundle", () => {
  const confPath = path.join(REPO_ROOT, "src-tauri", "tauri.conf.json");
  assert.ok(fs.existsSync(confPath), "src-tauri/tauri.conf.json must exist");
  const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));

  assert.equal(conf.productName, "PaperPi");
  assert.equal(conf.identifier, "app.paperpi.desktop");
  assert.equal(conf.build.devUrl, "http://127.0.0.1:5173");
  assert.equal(conf.build.frontendDist, "splash");
  assert.equal(conf.build.beforeDevCommand, "node scripts/dev.mjs");
  assert.equal(conf.build.beforeBuildCommand, "node scripts/tauri-prepare.mjs");

  const mainWin = conf.app?.windows?.[0];
  assert.ok(mainWin, "Main window must be defined");
  assert.equal(mainWin.label, "main");
  assert.equal(mainWin.backgroundColor, "#F9F8F6");

  assert.equal(
    conf.bundle?.resources?.["resources/paperpi-runtime/"],
    "paperpi-runtime/",
  );
});

test("Cargo.toml applies lean dev/release profiles to keep Rust artifacts compact", () => {
  const cargoPath = path.join(REPO_ROOT, "src-tauri", "Cargo.toml");
  assert.ok(fs.existsSync(cargoPath), "src-tauri/Cargo.toml must exist");
  const raw = fs.readFileSync(cargoPath, "utf8");

  assert.match(raw, /\[profile\.dev\][\s\S]*?debug\s*=\s*"line-tables-only"/);
  assert.match(raw, /\[profile\.dev\.package\."\*"]\s*[\s\S]*?debug\s*=\s*false/);
  assert.match(raw, /\[profile\.dev\.package\."\*"]\s*[\s\S]*?opt-level\s*=\s*2/);
  assert.match(raw, /\[profile\.release\][\s\S]*?strip\s*=\s*true/);
});

test("capabilities/default.json permits local kernel localhost URLs and folder dialog", () => {
  const capPath = path.join(REPO_ROOT, "src-tauri", "capabilities", "default.json");
  assert.ok(fs.existsSync(capPath), "src-tauri/capabilities/default.json must exist");
  const cap = JSON.parse(fs.readFileSync(capPath, "utf8"));

  assert.equal(cap.local, true);
  assert.ok(Array.isArray(cap.remote?.urls));
  assert.ok(cap.remote.urls.includes("http://127.0.0.1:*"));
  assert.ok(cap.remote.urls.includes("http://localhost:*"));
  assert.ok(cap.permissions.includes("core:default"));
  assert.ok(cap.permissions.includes("dialog:allow-open"));
  assert.ok(cap.permissions.includes("opener:default"));
});

test("resolveServerDependencyClosure includes server deps and excludes frontend/dev packages", () => {
  const lockPath = path.join(REPO_ROOT, "package-lock.json");
  const lockJson = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const closure = resolveServerDependencyClosure(lockJson, SERVER_ROOT_DEPS);
  const closureSet = new Set(closure);

  for (const required of [
    "@earendil-works/pi-ai",
    "@earendil-works/pi-coding-agent",
    "@hono/node-server",
    "hono",
    "jiti",
    "tsx",
    "undici",
    "yaml",
  ]) {
    assert.ok(closureSet.has(required), `Expected server dep in closure: ${required}`);
  }

  for (const excluded of [
    "vite",
    "pdfjs-dist",
    "lucide-react",
    "typescript",
    "@tauri-apps/cli",
  ]) {
    assert.ok(!closureSet.has(excluded), `Did not expect frontend/dev dep in closure: ${excluded}`);
  }
});
