import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPaperPiApp } from "../kernel/server.ts";
import { auditPlugins } from "../scripts/plugin-audit-lib.mjs";

const tempDirs: string[] = [];
const origStateDir = process.env.PAPERPI_STATE_DIR;
const origAgentDir = process.env.PI_CODING_AGENT_DIR;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeTree(
  root: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, content, "utf8");
  }
}

function makeCleanPluginFiles(
  id: string,
  opts?: {
    enhances?: string | string[];
    requires?: string[];
    extraSetup?: string;
    withHtml?: boolean;
    withView?: boolean;
  },
): Record<string, string> {
  const enhancesLine = opts?.enhances
    ? `enhances: ${JSON.stringify(opts.enhances)},`
    : "";
  const requiresLine = opts?.requires
    ? `requires: ${JSON.stringify(opts.requires)},`
    : "";
  const viewLine =
    opts?.withView !== false && opts?.withHtml
      ? `api.registerView({ dir: path.join(import.meta.dirname, "ui") });`
      : "";

  const files: Record<string, string> = {
    [`plugins/${id}/index.ts`]: `import path from "node:path";
import { definePaperPiSurface } from "../../sdk/index.ts";

export const paperpi = definePaperPiSurface({
  manifest: {
    id: ${JSON.stringify(id)},
    name: ${JSON.stringify(`Plugin ${id}`)},
    version: "0.1.0",
    description: "Test plugin",
    builtin: true,
  },
  ${enhancesLine}
  ${requiresLine}
  setup(api, ctx) {
    ${viewLine}
    api.registerUI({
      i18n: {
        "zh-CN": { textOverrides: { "Plugin ${id}": "插件 ${id}" } },
      },
    });
    api.defineSlot("${id}.actions", { description: "Actions" });
    api.provideService("${id}.service", { ping: () => true });
    ${opts?.extraSetup || ""}
  },
});
`,
  };

  if (opts?.withHtml) {
    files[`plugins/${id}/ui/index.html`] = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no" />
  <script src="/api/surface-i18n.js"></script>
  <script src="/api/surface-theme.js"></script>
  <script src="/api/surface-zoom.js"></script>
  <style>
    :root { --bg-card: #FFFFFF; }
    .card { background: var(--bg-card); }
  </style>
</head>
<body>
  <script>
    fetch("/api/slots/${id}.actions");
  </script>
</body>
</html>
`;
  }

  return files;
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

describe("Plugin Governance & Design Philosophy Linter", () => {
  it("passes cleanly on a compliant multi-link plugin repository", async () => {
    const repo = await makeTempDir("paperpi-gov-clean-");
    await writeTree(repo, {
      ...makeCleanPluginFiles("alpha", { withHtml: true }),
      ...makeCleanPluginFiles("beta", {
        enhances: "alpha",
        extraSetup: `
          api.contribute("alpha.actions", { id: "do-beta", data: { label: "Beta" } });
          api.contribute("team.permissions", { id: "beta-write", data: { id: "beta.write", label: "Write Beta" } });
          api.registerRoute("POST", "/run", async () => {
            await ctx.writeFile(".paperpi/beta.json", "{}");
            return { ok: true };
          });
        `,
        withHtml: true,
      }),
      "plugins/team-hub/index.ts": `import { definePaperPiSurface } from "../../sdk/index.ts";
export const paperpi = definePaperPiSurface({
  manifest: { id: "team-hub", name: "Team Hub", version: "0.1.0", description: "Team", builtin: true },
  setup(api, ctx) {
    api.registerUI({ i18n: { "zh-CN": { textOverrides: {} } } });
    api.defineSlot("team.permissions", { description: "perms" });
    void ctx.getSlotContributions("team.permissions");
    api.provideService("team.access", {});
  },
});
`,
      "docs/PLUGIN_DEV.md": `### 内置插件链式能力地图（Built-in Plugin Chain Map）

| 插件 ID | 角色 | Slots | Pipes | Services |
| :--- | :--- | :--- | :--- | :--- |
| \`alpha\` | Upstream | — | — | \`alpha.service\` |
| \`beta\` | Downstream | — | — | \`beta.service\` |
| \`team-hub\` | Hub | \`team.permissions\` | — | \`team.access\` |

---
`,
    });

    const res = auditPlugins({ repoRoot: repo });
    assert.equal(res.summary.errors, 0, JSON.stringify(res.findings, null, 2));
    assert.equal(res.summary.warnings, 0, JSON.stringify(res.findings, null, 2));
  });

  it("detects kernel imports and cross-plugin static & dynamic imports", async () => {
    const repo = await makeTempDir("paperpi-gov-imports-");
    await writeTree(repo, {
      ...makeCleanPluginFiles("alpha"),
      "plugins/beta/index.ts": `import { definePaperPiSurface } from "../../sdk/index.ts";
import { ConfigStore } from "../../kernel/config.ts";
import { helper } from "../alpha/helper.ts";
export async function loadDynamic() {
  return import("../alpha/other.ts");
}
void ConfigStore;
void helper;
export const paperpi = definePaperPiSurface({
  manifest: { id: "beta", name: "Beta", version: "0.1.0", description: "Bad imports", builtin: true },
  setup(api) {
    api.registerUI({ i18n: { "zh-CN": { textOverrides: {} } } });
  },
});
`,
    });

    const res = auditPlugins({ repoRoot: repo });
    const ruleIds = res.findings.map((f) => f.ruleId);
    assert.ok(ruleIds.includes("no-kernel-import"));
    assert.equal(
      res.findings.filter((f) => f.ruleId === "no-cross-plugin-import").length,
      2,
    );
  });

  it("detects manifest ID mismatches, dependency cycles (2-node and 3-node), and unknown targets", async () => {
    const repo = await makeTempDir("paperpi-gov-cycles-");
    await writeTree(repo, {
      "plugins/alpha/index.ts": `import { definePaperPiSurface } from "../../sdk/index.ts";
export const paperpi = definePaperPiSurface({
  manifest: { id: "wrong-id", name: "Alpha", version: "0.1.0", description: "Mismatch" },
  enhances: ["beta", "ghost-plugin"],
  setup(api) {
    api.registerUI({ i18n: { "zh-CN": { textOverrides: {} } } });
    api.defineSlot("alpha.slot", {});
  },
});
`,
      "plugins/beta/index.ts": `import { definePaperPiSurface } from "../../sdk/index.ts";
export const paperpi = definePaperPiSurface({
  manifest: { id: "beta", name: "Beta", version: "0.1.0", description: "Beta", builtin: true },
  enhances: ["gamma"],
  setup(api) {
    api.registerUI({ i18n: { "zh-CN": { textOverrides: {} } } });
    api.contribute("alpha.slot", { id: "b", data: {} });
  },
});
`,
      "plugins/gamma/index.ts": `import { definePaperPiSurface } from "../../sdk/index.ts";
export const paperpi = definePaperPiSurface({
  manifest: { id: "gamma", name: "Gamma", version: "0.1.0", description: "Gamma", builtin: true },
  enhances: ["alpha"],
  setup(api) {
    api.registerUI({ i18n: { "zh-CN": { textOverrides: {} } } });
  },
});
`,
    });

    const res = auditPlugins({ repoRoot: repo });
    assert.ok(
      res.findings.some(
        (f) =>
          f.ruleId === "manifest-id-matches-dir" &&
          f.message.includes('does not match directory name "alpha"'),
      ),
    );
    assert.ok(
      res.findings.some(
        (f) =>
          f.ruleId === "manifest-id-matches-dir" &&
          f.message.includes("manifest.builtin: true"),
      ),
    );
    assert.ok(
      res.findings.some(
        (f) =>
          f.ruleId === "no-dependency-cycle" &&
          f.message.includes('unknown built-in plugin "ghost-plugin"'),
      ),
    );
    assert.ok(
      res.findings.some(
        (f) =>
          f.ruleId === "no-dependency-cycle" &&
          f.message.includes("->"),
      ),
    );
  });

  it("detects dead/undefined slots, unauthorized statusPills, and self-contained/centralized i18n violations", async () => {
    const repo = await makeTempDir("paperpi-gov-slots-i18n-");
    await writeTree(repo, {
      "plugins/alpha/index.ts": `import { definePaperPiSurface } from "../../sdk/index.ts";
export const paperpi = definePaperPiSurface({
  manifest: { id: "alpha", name: "Alpha Studio", version: "0.1.0", description: "Alpha desc", builtin: true },
  setup(api) {
    api.defineSlot("alpha.unused", { description: "never consumed" });
    api.contribute("ghost.slot", { id: "x", data: {} });
    api.registerUI({
      statusPills: [{ id: "alpha-pill", label: "Alpha", tone: "ok" }],
    });
  },
});
`,
      "plugins/tectonic-compiler/index.ts": `import { definePaperPiSurface } from "../../sdk/index.ts";
export const paperpi = definePaperPiSurface({
  manifest: { id: "tectonic-compiler", name: "Compiler", version: "0.1.0", description: "Compiler", builtin: true },
  setup(api) {
    api.registerUI({
      statusPills: [{ id: "tectonic-status", label: "Tectonic", tone: "ok" }],
      i18n: { "zh-CN": { textOverrides: {} } },
    });
  },
});
`,
      "plugins/locale-zh-cn/index.ts": `import { definePaperPiSurface } from "../../sdk/index.ts";
import { ZH_CN_CORE_TEXT_OVERRIDES } from "./messages.ts";
void ZH_CN_CORE_TEXT_OVERRIDES;
export const paperpi = definePaperPiSurface({
  manifest: { id: "locale-zh-cn", name: "Locale", version: "0.1.0", description: "Locale", builtin: true },
  setup(api) {
    api.registerUI({ localePacks: [{ locale: "zh-CN", label: "简中", messages: {} }] });
  },
});
`,
      "plugins/locale-zh-cn/messages.ts": `export const ZH_CN_CORE_TEXT_OVERRIDES = {
  "Alpha Studio": "阿尔法工作室",
};
`,
    });

    const res = auditPlugins({ repoRoot: repo });
    assert.ok(
      res.findings.some(
        (f) => f.ruleId === "no-unconsumed-slot-definition" && f.pluginId === "alpha",
      ),
    );
    assert.ok(
      res.findings.some(
        (f) => f.ruleId === "no-undefined-slot-contribution" && f.pluginId === "alpha",
      ),
    );
    assert.ok(
      res.findings.some(
        (f) => f.ruleId === "no-unauthorized-status-pill" && f.pluginId === "alpha",
      ),
    );
    assert.ok(
      !res.findings.some(
        (f) =>
          f.ruleId === "no-unauthorized-status-pill" &&
          f.pluginId === "tectonic-compiler",
      ),
    );
    assert.ok(
      res.findings.some(
        (f) => f.ruleId === "plugin-i18n-self-contained" && f.pluginId === "alpha",
      ),
    );
    assert.ok(
      res.findings.some(
        (f) =>
          f.ruleId === "no-centralized-plugin-i18n" &&
          f.message.includes('plugin "alpha"'),
      ),
    );
  });

  it("detects surface HTML contract issues, hardcoded light CSS, host hardcoding, and setup/GET writes", async () => {
    const repo = await makeTempDir("paperpi-gov-html-host-");
    await writeTree(repo, {
      ...makeCleanPluginFiles("my-widget", {
        extraSetup: `
          ctx.writeFile(".paperpi/bad-setup.json", "{}");
          api.registerRoute("GET", "/peek", async () => {
            await ctx.writeFile(".paperpi/bad-get.json", "{}");
            return { ok: true };
          });
          api.registerRoute("POST", "/save", async () => {
            await ctx.writeFile(".paperpi/ok-post.json", "{}");
            return { ok: true };
          });
        `,
        withHtml: false,
      }),
      "plugins/my-widget/ui/index.html": `<!doctype html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <script src="/api/surface-i18n.js"></script>
  <style>
    :root { --bg-card: #FFFFFF; }
    .panel-card { background: #FFFFFF; }
  </style>
</head>
<body></body>
</html>
`,
      "web/src/views/ReadStudio.tsx": `export function Demo() {
  const legacy = "/api/p/literature-hub/papers";
  const badNew = "my-widget";
  return <div>{legacy}{badNew}</div>;
}
`,
    });

    const res = auditPlugins({ repoRoot: repo });
    assert.ok(
      res.findings.some((f) => f.ruleId === "surface-html-runtime-scripts"),
    );
    assert.ok(
      res.findings.some((f) => f.ruleId === "no-hardcoded-light-bg-in-surface-css"),
    );
    assert.ok(
      res.findings.some(
        (f) =>
          f.ruleId === "no-new-host-plugin-hardcode" &&
          f.pluginId === "my-widget",
      ),
    );
    assert.ok(
      !res.findings.some(
        (f) =>
          f.ruleId === "no-new-host-plugin-hardcode" &&
          f.pluginId === "literature-hub",
      ),
    );
    const setupWrites = res.findings.filter(
      (f) => f.ruleId === "no-readonly-setup-writes",
    );
    assert.equal(setupWrites.length, 2);
  });

  it("detects decorative enhances, orphan client events, settings drift, docs sync, and chain-link warnings", async () => {
    const repo = await makeTempDir("paperpi-gov-warnings-");
    await writeTree(repo, {
      ...makeCleanPluginFiles("upstream", { withHtml: true }),
      "plugins/downstream/index.ts": `import path from "node:path";
import { definePaperPiSurface } from "../../sdk/index.ts";
export const paperpi = definePaperPiSurface({
  manifest: { id: "downstream", name: "Downstream", version: "0.1.0", description: "Downstream", builtin: true },
  enhances: "upstream",
  requires: ["upstream"],
  block: { id: "downstream", label: "Downstream", defaultPinned: true },
  setup(api, ctx) {
    api.registerView({ dir: path.join(import.meta.dirname, "ui") });
    api.registerUI({
      i18n: { "zh-CN": { textOverrides: {} } },
      settingsSchema: { title: "S", fields: [] },
    });
    api.registerRoute("PUT", "/config", () => ({ ok: true }));
    setInterval(() => {}, 1000);
    ctx.pushClientEvent("downstream:ghost-event", {});
  },
});
`,
      "plugins/downstream/ui/index.html": `<!doctype html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no" />
  <script src="/api/surface-i18n.js"></script>
  <script src="/api/surface-theme.js"></script>
  <script src="/api/surface-zoom.js"></script>
</head>
<body></body>
</html>
`,
      "docs/PLUGIN_DEV.md": `### 内置插件链式能力地图（Built-in Plugin Chain Map）

| 插件 ID | 角色 | Slots | Pipes | Services |
| :--- | :--- | :--- | :--- | :--- |
| \`upstream\` | Upstream | — | — | \`upstream.service\` |

---
`,
    });

    const res = auditPlugins({ repoRoot: repo });
    const rules = new Set(res.findings.map((f) => f.ruleId));
    assert.ok(rules.has("no-decorative-enhances"));
    assert.ok(rules.has("prefer-enhances-over-requires"));
    assert.ok(rules.has("no-orphan-client-event"));
    assert.ok(rules.has("settings-sync-check"));
    assert.ok(rules.has("docs-chain-map-sync"));
    const chainWarnings = res.findings.filter((f) => f.ruleId === "chain-link-check");
    assert.ok(chainWarnings.some((f) => f.message.includes("no downstream slots")));
    assert.ok(chainWarnings.some((f) => f.message.includes("team.permissions")));
    assert.ok(chainWarnings.some((f) => f.message.includes("api.onDispose()")));
  });

  it("scopes pre-commit checks to staged files and reads staged index overrides", async () => {
    const repo = await makeTempDir("paperpi-gov-staged-");
    await writeTree(repo, {
      ...makeCleanPluginFiles("alpha", { withHtml: true }),
      "plugins/bad-untouched/index.ts": `import { definePaperPiSurface } from "../../sdk/index.ts";
import { ConfigStore } from "../../kernel/config.ts";
void ConfigStore;
export const paperpi = definePaperPiSurface({
  manifest: { id: "bad-untouched", name: "Bad", version: "0.1.0", description: "Bad", builtin: true },
  setup(api) {
    api.registerUI({ i18n: { "zh-CN": { textOverrides: {} } } });
  },
});
`,
    });

    // 1. Unrelated staged file -> skipped completely
    const skippedRes = auditPlugins({
      repoRoot: repo,
      stagedOnly: true,
      stagedFiles: ["README.md"],
    });
    assert.equal(skippedRes.skipped, true);

    // 2. Clean plugin staged -> untouched error does NOT enter staged scope
    const cleanStaged = auditPlugins({
      repoRoot: repo,
      stagedOnly: true,
      stagedFiles: ["plugins/alpha/index.ts"],
    });
    assert.equal(cleanStaged.skipped, false);
    assert.equal(cleanStaged.summary.stagedErrors, 0);
    assert.equal(cleanStaged.summary.preexistingErrors, 1);

    // 3. Staged override introduces a kernel import in index blob (while disk file is clean)
    const stagedViolation = auditPlugins({
      repoRoot: repo,
      stagedOnly: true,
      stagedFiles: ["plugins/alpha/index.ts"],
      readFileOverride: (rel) =>
        rel === "plugins/alpha/index.ts"
          ? `import { ConfigStore } from "../../kernel/config.ts";\nvoid ConfigStore;\n`
          : null,
    });
    assert.ok(stagedViolation.summary.stagedErrors >= 1);
    assert.ok(
      stagedViolation.findings.some(
        (f) => f.inStagedScope && f.ruleId === "no-kernel-import",
      ),
    );
  });

  it("enforces all architectural invariants and strict governance rules on the live repository", () => {
    const repoRoot = path.resolve(import.meta.dirname, "..");
    const res = auditPlugins({ repoRoot });
    assert.equal(res.pluginIds.length, 13);
    assert.equal(
      res.summary.errors,
      0,
      `Blocking plugin governance errors:\n${JSON.stringify(
        res.findings.filter((f) => f.severity === "error"),
        null,
        2,
      )}`,
    );
    assert.equal(
      res.summary.warnings,
      0,
      `Advisory plugin governance warnings:\n${JSON.stringify(
        res.findings.filter((f) => f.severity === "warn"),
        null,
        2,
      )}`,
    );
  });

  it("boots all built-in plugins on a fresh workspace with strictly zero .paperpi writes on read-only GET requests", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-gov-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-gov-agent-");
    const ws = await makeTempDir("paperpi-gov-ws-");
    await fsp.writeFile(
      path.join(ws, "main.tex"),
      "\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n",
      "utf8",
    );

    const repoRoot = path.resolve(import.meta.dirname, "..");
    const kernel = await createPaperPiApp({
      repoRoot,
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const readEndpoints = [
        "/api/health",
        "/api/plugins",
        "/api/p/version-hub/status",
        "/api/p/team-hub/team",
        "/api/p/translator/status",
        "/api/p/quick-notes/notes",
        "/api/p/literature-hub/papers",
        "/api/p/remote-access/status",
      ];
      for (const ep of readEndpoints) {
        const res = await kernel.app.request(ep);
        assert.equal(res.status, 200, `Expected 200 on GET ${ep}, got ${res.status}`);
      }
      assert.equal(
        fs.existsSync(path.join(ws, ".paperpi")),
        false,
        "Read-only startup & GET endpoints must never create .paperpi/ in workspace",
      );
    } finally {
      await kernel.shutdown();
    }
  });
});
