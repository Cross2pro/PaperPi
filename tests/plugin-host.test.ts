import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ConfigStore } from "../kernel/config.ts";
import { EventBus } from "../kernel/event-bus.ts";
import { WorkspaceService } from "../kernel/workspace.ts";
import { PluginHost } from "../kernel/plugin-host.ts";
import { createPaperPiApp } from "../kernel/server.ts";

const tempDirs: string[] = [];
const origStateDir = process.env.PAPERPI_STATE_DIR;
const origAgentDir = process.env.PI_CODING_AGENT_DIR;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  if (origStateDir === undefined) delete process.env.PAPERPI_STATE_DIR;
  else process.env.PAPERPI_STATE_DIR = origStateDir;
  if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = origAgentDir;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

describe("Pi-Subset + Zero-Deletion Upgrade + Microkernel Decoupling", () => {
  it("runs cleanly with 0 plugins when plugins directory is empty", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-state-empty-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-agent-empty-");
    const fakeRepo = await makeTempDir("paperpi-empty-repo-");
    const fakeWs = await makeTempDir("paperpi-empty-ws-");
    await fsp.mkdir(path.join(fakeRepo, "plugins"), { recursive: true });

    const config = new ConfigStore(fakeRepo, fakeWs);
    const eventBus = new EventBus();
    const workspace = new WorkspaceService(fakeWs, eventBus, () => {});
    const host = new PluginHost({
      repoRoot: fakeRepo,
      config,
      eventBus,
      workspace,
      pushClientEvent: () => {},
    });

    await host.loadAll();
    assert.equal(host.listPlugins().length, 0);
    assert.equal(host.getActiveTools().length, 0);
    assert.equal(host.getUIContributions().statusPills.length, 0);
  });

  it("imports a pure upstream Pi extension as a subset AND upgrades it via a zero-touch Sidecar UI", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-state-subset-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-agent-subset-");
    const ws = await makeTempDir("paperpi-pi-subset-");
    await fsp.mkdir(path.join(ws, ".pi", "extensions"), { recursive: true });
    await fsp.mkdir(path.join(ws, ".paperpi", "plugins"), { recursive: true });
    await fsp.writeFile(path.join(ws, "main.tex"), "One two three four five\n", "utf8");

    // Level 0: Pure Pi extension with ZERO PaperPi imports
    const pureExtPath = path.join(ws, ".pi", "extensions", "pure-wc.ts");
    const originalSource = `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import fs from "node:fs";
import path from "node:path";

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "pure_pi_word_count",
    label: "Pure Pi Word Count",
    description: "Count words in a file using standard Pi ExtensionAPI",
    parameters: Type.Object({ file: Type.Optional(Type.String()) }),
    async execute(_id, params, _sig, _upd, ctx) {
      const target = path.join(ctx.cwd, params.file || "main.tex");
      const text = fs.readFileSync(target, "utf8");
      const count = text.trim().split(/\\s+/).filter(Boolean).length;
      return {
        content: [{ type: "text", text: JSON.stringify({ count }) }],
        details: { count },
      };
    },
  });
}
`;
    await fsp.writeFile(pureExtPath, originalSource, "utf8");

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const plugins = kernel.pluginHost.listPlugins();
      const pureExt = plugins.find((p) => p.id === "pure-wc");
      assert.ok(pureExt, "Pure Pi extension should be auto-discovered from .pi/extensions/");
      assert.equal(pureExt.kind, "pi-extension");
      assert.equal(pureExt.enabled, true);
      assert.ok(pureExt.tools.some((t) => t.name === "pure_pi_word_count"));

      // Invoke pure Pi extension tool through unified HTTP endpoint
      const toolRes = await kernel.app.request("/api/pi-tools/pure_pi_word_count", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: "main.tex" }),
      });
      assert.equal(toolRes.status, 200);
      const toolBody = (await toolRes.json()) as { ok: boolean; result: { count: number } };
      assert.equal(toolBody.ok, true);
      assert.equal(toolBody.result.count, 5);

      // Level 1B: Upgrade pure-wc with a visual Sidecar LEGO block WITHOUT modifying pure-wc.ts
      const sidecarRes = await kernel.app.request("/api/plugins/scaffold-sidecar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetId: "pure-wc" }),
      });
      assert.equal(sidecarRes.status, 201);

      // Verify original pure Pi extension file was untouched
      const afterSource = await fsp.readFile(pureExtPath, "utf8");
      assert.equal(afterSource, originalSource);

      // Verify Sidecar UI view + bridge route work
      const uiRes = await kernel.app.request("/api/p/pure-wc-ui/ui/index.html");
      assert.equal(uiRes.status, 200);
      const uiHtml = await uiRes.text();
      assert.ok(uiHtml.includes("pure-wc"));

      const runToolRes = await kernel.app.request("/api/p/pure-wc-ui/run-tool", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(runToolRes.status, 200);
      const runBody = (await runToolRes.json()) as { ok: boolean; result: { count: number } };
      assert.equal(runBody.result.count, 5);

      // Verify WorkspaceBlock appears in UI contributions
      const blocks = kernel.pluginHost.getUIContributions().workspaceBlocks;
      assert.ok(blocks.some((b) => b.id === "pure-wc-ui"));

      // Disable pure-wc-ui sidecar -> clean teardown & 404 on UI route
      await kernel.pluginHost.setPluginEnabled("pure-wc-ui", false);
      const disabledUi = await kernel.app.request("/api/p/pure-wc-ui/ui/index.html");
      assert.equal(disabledUi.status, 404);
    } finally {
      await kernel.shutdown();
    }
  });

  it("verifies zero cross-plugin or plugin->kernel imports across all built-in plugins", () => {
    const pluginsDir = path.resolve(import.meta.dirname, "../plugins");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile() && /\.(ts|js)$/.test(e.name)) files.push(p);
      }
    };
    walk(pluginsDir);

    assert.ok(files.length >= 5);
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      assert.ok(
        !/from\s+["']\.\.\/\.\.\/kernel\//.test(content),
        `${file} must not import kernel internals`,
      );
      assert.ok(
        !/from\s+["']\.\.\/[a-z]/.test(content),
        `${file} must not import another plugin directly`,
      );
    }
  });

  it("PUT /api/plugins/:id/settings uses scoped reloadPlugin and in-place onSettingsChange without disposing unrelated active plugins", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-state-scoped-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-agent-scoped-");
    const logDir = await makeTempDir("paperpi-scoped-log-");
    const ws = await makeTempDir("paperpi-ws-scoped-");
    await fsp.mkdir(path.join(ws, ".paperpi", "plugins"), { recursive: true });

    const statsPath = path.join(logDir, "lifecycle.json");
    await fsp.writeFile(
      statsPath,
      JSON.stringify({
        unrelatedActivate: 0,
        unrelatedDispose: 0,
        watcherActivate: 0,
        watcherDispose: 0,
        lastWatcherPatch: null,
        lastWatcherFull: null,
        targetActivate: 0,
        depActivate: 0,
      }),
      "utf8",
    );

    const helperLib = `
      import fs from "node:fs";
      export function bump(key, extra) {
        const cur = JSON.parse(fs.readFileSync(${JSON.stringify(statsPath)}, "utf8"));
        cur[key] = (cur[key] || 0) + 1;
        if (extra) Object.assign(cur, extra);
        fs.writeFileSync(${JSON.stringify(statsPath)}, JSON.stringify(cur), "utf8");
      }
    `;

    await fsp.writeFile(
      path.join(ws, ".paperpi", "plugins", "unrelated-stay.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
      ${helperLib}
      export const paperpi = definePaperPiSurface({
        manifest: { id: "unrelated-stay", name: "Unrelated Stay", version: "0.1.0", description: "Must stay alive." },
        setup(api) {
          bump("unrelatedActivate");
          api.onDispose(() => bump("unrelatedDispose"));
        },
      });`,
      "utf8",
    );

    await fsp.writeFile(
      path.join(ws, ".paperpi", "plugins", "live-watcher.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
      ${helperLib}
      export const paperpi = definePaperPiSurface({
        manifest: { id: "live-watcher", name: "Live Watcher", version: "0.1.0", description: "In-place settings update." },
        setup(api) {
          bump("watcherActivate");
          api.onSettingsChange((patch, full) => {
            bump("watcherPatchCount", { lastWatcherPatch: patch, lastWatcherFull: full });
          });
          api.onDispose(() => bump("watcherDispose"));
        },
      });`,
      "utf8",
    );

    await fsp.writeFile(
      path.join(ws, ".paperpi", "plugins", "alpha-target.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
      ${helperLib}
      export const paperpi = definePaperPiSurface({
        manifest: { id: "alpha-target", name: "Alpha Target", version: "0.1.0", description: "Target without onSettingsChange." },
        setup(api, ctx) {
          bump("targetActivate");
          api.registerRoute("GET", "/info", () => ({
            greeting: ctx.getPluginSettings().greeting || "default",
          }));
        },
      });`,
      "utf8",
    );

    await fsp.writeFile(
      path.join(ws, ".paperpi", "plugins", "alpha-dep.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
      ${helperLib}
      export const paperpi = definePaperPiSurface({
        manifest: { id: "alpha-dep", name: "Alpha Dep", version: "0.1.0", description: "Hard depends on alpha-target." },
        requires: ["alpha-target"],
        setup(api, ctx) {
          bump("depActivate");
          api.registerRoute("GET", "/status", () => ({ alive: true, ws: ctx.workspaceRoot }));
        },
      });`,
      "utf8",
    );

    const repoRoot = path.resolve(import.meta.dirname, "..");
    const kernel = await createPaperPiApp({ repoRoot, workspaceRoot: ws, watch: false });

    try {
      let stats = JSON.parse(await fsp.readFile(statsPath, "utf8")) as Record<string, unknown>;
      assert.equal(stats.unrelatedActivate, 1);
      assert.equal(stats.unrelatedDispose, 0);
      assert.equal(stats.watcherActivate, 1);
      assert.equal(stats.watcherDispose, 0);
      assert.equal(stats.targetActivate, 1);
      assert.equal(stats.depActivate, 1);

      // 1. Update alpha-target (no onSettingsChange) -> reloads alpha-target & hard dependent alpha-dep ONLY
      const resTarget = await kernel.app.request("/api/plugins/alpha-target/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ greeting: "hello-scoped" }),
      });
      assert.equal(resTarget.status, 200);

      const targetInfo = (await (await kernel.app.request("/api/p/alpha-target/info")).json()) as {
        greeting: string;
      };
      assert.equal(targetInfo.greeting, "hello-scoped");
      assert.equal((await kernel.app.request("/api/p/alpha-dep/status")).status, 200);

      stats = JSON.parse(await fsp.readFile(statsPath, "utf8")) as Record<string, unknown>;
      assert.equal(stats.targetActivate, 2);
      assert.equal(stats.depActivate, 2);
      assert.equal(stats.unrelatedDispose, 0, "unrelated plugin must NOT be disposed");
      assert.equal(stats.watcherDispose, 0, "other plugins must NOT be disposed");

      // 2. Update live-watcher -> invokes onSettingsChange in-place without disposing
      const resWatch = await kernel.app.request("/api/plugins/live-watcher/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ threshold: 42 }),
      });
      assert.equal(resWatch.status, 200);

      stats = JSON.parse(await fsp.readFile(statsPath, "utf8")) as Record<string, unknown>;
      assert.equal(stats.watcherActivate, 1, "onSettingsChange plugin must NOT re-activate");
      assert.equal(stats.watcherDispose, 0, "onSettingsChange plugin must NOT dispose");
      assert.equal(stats.unrelatedDispose, 0);
      assert.deepEqual(stats.lastWatcherPatch, { threshold: 42 });
      assert.equal((stats.lastWatcherFull as { threshold?: number })?.threshold, 42);
    } finally {
      await kernel.shutdown();
    }
  });
});
