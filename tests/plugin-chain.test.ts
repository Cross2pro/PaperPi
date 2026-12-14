import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPaperPiApp } from "../kernel/server.ts";
import { svgToVectorPdf } from "../plugins/vector-studio/converter.ts";
import { VECTOR_TEMPLATES } from "../plugins/vector-studio/templates.ts";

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
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("Composable Plugin Chain, Topological Lifecycle & Quick Notes Showcase", () => {
  it("activates plugins in topological order, handles hard requires cascade/recovery vs soft enhances, and breaks cycles safely", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-chain-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-chain-agent-");
    const ws = await makeTempDir("paperpi-chain-topo-");
    const pluginsDir = path.join(ws, ".paperpi", "plugins");
    await fsp.mkdir(pluginsDir, { recursive: true });
    await fsp.writeFile(path.join(ws, "main.tex"), "\\documentclass{article}\n", "utf8");

    // Alphabetically a-mid & b-soft appear BEFORE z-base, forcing topological sort to reorder
    await fsp.writeFile(
      path.join(pluginsDir, "a-mid-link.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
export const paperpi = definePaperPiSurface({
  manifest: { id: "a-mid-link", name: "Mid Link", version: "0.1.0", description: "Hard requires z-base-link" },
  requires: ["z-base-link"],
  setup(api, ctx) {
    const tracker = ctx.getService<{ steps: string[] }>("order.tracker");
    tracker?.steps.push("a-mid-link");
    api.registerRoute("GET", "/ping", () => ({ ok: true }));
  },
});
`,
      "utf8",
    );

    await fsp.writeFile(
      path.join(pluginsDir, "b-soft-link.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
export const paperpi = definePaperPiSurface({
  manifest: { id: "b-soft-link", name: "Soft Link", version: "0.1.0", description: "Soft enhances z-base-link" },
  enhances: "z-base-link",
  setup(api, ctx) {
    const tracker = ctx.getService<{ steps: string[] }>("order.tracker");
    tracker?.steps.push("b-soft-link");
    api.registerRoute("GET", "/ping", () => ({ ok: true, hasBase: ctx.hasService("order.tracker") }));
  },
});
`,
      "utf8",
    );

    await fsp.writeFile(
      path.join(pluginsDir, "z-base-link.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
export const paperpi = definePaperPiSurface({
  manifest: { id: "z-base-link", name: "Base Link", version: "0.1.0", description: "Upstream provider" },
  setup(api) {
    const tracker = { steps: ["z-base-link"] };
    api.provideService("order.tracker", tracker);
    api.registerRoute("GET", "/order", () => tracker);
  },
});
`,
      "utf8",
    );

    // Cycle pair must activate cleanly without infinite recursion
    await fsp.writeFile(
      path.join(pluginsDir, "cycle-a.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
export const paperpi = definePaperPiSurface({
  manifest: { id: "cycle-a", name: "Cycle A", version: "0.1.0", description: "Cycle A" },
  enhances: "cycle-b",
  setup() {},
});
`,
      "utf8",
    );
    await fsp.writeFile(
      path.join(pluginsDir, "cycle-b.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
export const paperpi = definePaperPiSurface({
  manifest: { id: "cycle-b", name: "Cycle B", version: "0.1.0", description: "Cycle B" },
  enhances: "cycle-a",
  setup() {},
});
`,
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const orderRes = await kernel.app.request("/api/p/z-base-link/order");
      assert.equal(orderRes.status, 200);
      const orderBody = (await orderRes.json()) as { steps: string[] };
      assert.equal(orderBody.steps[0], "z-base-link");
      assert.ok(orderBody.steps.includes("a-mid-link"));
      assert.ok(orderBody.steps.includes("b-soft-link"));

      let plugins = kernel.pluginHost.listPlugins();
      assert.equal(plugins.find((p) => p.id === "cycle-a")?.enabled, true);
      assert.equal(plugins.find((p) => p.id === "cycle-b")?.enabled, true);

      // Disable z-base-link -> hard-dependent a-mid-link cascades to waiting, soft b-soft-link stays active
      const disableRes = await kernel.app.request("/api/plugins/z-base-link/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(disableRes.status, 200);

      plugins = kernel.pluginHost.listPlugins();
      const midAfterOff = plugins.find((p) => p.id === "a-mid-link");
      const softAfterOff = plugins.find((p) => p.id === "b-soft-link");
      assert.equal(midAfterOff?.enabled, false);
      assert.deepEqual(midAfterOff?.waitingOn, ["z-base-link"]);
      assert.equal(softAfterOff?.enabled, true);

      const midPingOff = await kernel.app.request("/api/p/a-mid-link/ping");
      assert.equal(midPingOff.status, 404);
      const softPingOff = await kernel.app.request("/api/p/b-soft-link/ping");
      assert.equal(softPingOff.status, 200);
      assert.equal(((await softPingOff.json()) as { hasBase: boolean }).hasBase, false);

      // Re-enable z-base-link -> a-mid-link auto-reactivates cleanly
      const enableRes = await kernel.app.request("/api/plugins/z-base-link/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(enableRes.status, 200);

      plugins = kernel.pluginHost.listPlugins();
      const midAfterOn = plugins.find((p) => p.id === "a-mid-link");
      assert.equal(midAfterOn?.enabled, true);
      assert.equal(midAfterOn?.waitingOn, undefined);
      assert.equal((await kernel.app.request("/api/p/a-mid-link/ping")).status, 200);
    } finally {
      await kernel.shutdown();
    }
  });

  it("runs the full 3-link chain (literature-hub -> quick-notes -> link-3 plugin) with data independence and clean removal", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-3link-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-3link-agent-");
    const ws = await makeTempDir("paperpi-3link-ws-");
    await fsp.mkdir(path.join(ws, "library"), { recursive: true });
    await fsp.mkdir(path.join(ws, ".paperpi", "plugins"), { recursive: true });
    await fsp.writeFile(path.join(ws, "main.tex"), "\\documentclass{article}\n", "utf8");
    await fsp.writeFile(path.join(ws, "library", "sample.pdf"), "%PDF-1.4\n", "utf8");

    // Link 3: Downstream plugin extending Quick Notes (not Literature Hub directly!)
    await fsp.writeFile(
      path.join(ws, ".paperpi", "plugins", "note-tagger-ext.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";

interface QuickNoteDraft {
  content: string;
  tags?: string[];
  meta?: Record<string, unknown>;
}

export const paperpi = definePaperPiSurface({
  manifest: {
    id: "note-tagger-ext",
    name: "Note Tagger & Flashcard Link",
    version: "0.1.0",
    description: "Link 3 showcase extending quick-notes via pipe, slot, and service.",
  },
  enhances: "quick-notes",
  setup(api, ctx) {
    api.pipe<{ draft: QuickNoteDraft }>("notes:before-save", (payload) => {
      if (/theorem/i.test(payload.draft.content)) {
        payload.draft.tags = [...(payload.draft.tags || []), "auto:theorem"];
      }
      return payload;
    });

    api.contribute("notes.card-actions", {
      id: "make-flashcard",
      priority: 20,
      data: {
        label: "Make Flashcard",
        route: "/api/p/note-tagger-ext/flashcard",
        tooltip: "Convert quick note into a study flashcard",
      },
    });

    api.registerRoute("POST", "/flashcard", (req) => {
      const body = (req.body || {}) as { note?: { id?: string; content?: string } };
      return {
        ok: true,
        message: \`Flashcard queued for \${body.note?.id || "note"}\`,
      };
    });

    api.registerRoute("GET", "/notes-via-service", async () => {
      const store = ctx.getService<{ listNotes(): Promise<unknown[]> }>("notes.store");
      return {
        hasService: Boolean(store),
        notes: store ? await store.listNotes() : [],
      };
    });
  },
});
`,
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      // 1. Verify open slots across all 3 links
      const slotsRes = await kernel.app.request("/api/slots");
      assert.equal(slotsRes.status, 200);
      const slotsBody = (await slotsRes.json()) as {
        definitions: Array<{ id: string; ownerPluginId: string }>;
        slots: Record<string, Array<{ id: string; pluginId: string; data: Record<string, unknown> }>>;
      };

      assert.ok(
        slotsBody.definitions.some(
          (d) => d.id === "reader.selection-actions" && d.ownerPluginId === "literature-hub",
        ),
      );
      assert.ok(
        slotsBody.definitions.some(
          (d) => d.id === "notes.card-actions" && d.ownerPluginId === "quick-notes",
        ),
      );

      const readerActions = slotsBody.slots["reader.selection-actions"] || [];
      // team-hub & translator (soft enhancers) contribute actions on top of built-ins
      assert.equal(readerActions.length, 8);
      assert.deepEqual(
        readerActions.map((a) => a.id),
        [
          "ask-pi",
          "explain-math",
          "extract-latex",
          "cite-in-draft",
          "quick-note-capture",
          "translate-selection",
          "team-ask",
          "team-comment",
        ],
      );
      assert.equal((slotsBody.slots["reader.side-panels"] || [])[0]?.id, "quick-notes-panel");
      assert.equal((slotsBody.slots["reader.annotation-actions"] || [])[0]?.id, "annotation-to-note");
      assert.equal((slotsBody.slots["notes.card-actions"] || [])[0]?.id, "make-flashcard");

      // Check zh-CN i18n fragment merged cleanly for quick-notes
      const uiState = kernel.pluginHost.getUIContributions();
      assert.equal(uiState.resolvedLocale?.textOverrides?.["Quick Note"], "随心笔记");

      // Check Quick Notes HTML surface & assets endpoint
      const uiHtmlRes = await kernel.app.request("/api/p/quick-notes/ui/index.html");
      assert.equal(uiHtmlRes.status, 200);
      const uiHtml = await uiHtmlRes.text();
      assert.ok(uiHtml.includes("/api/surface-i18n.js"));
      assert.ok(uiHtml.includes("/api/surface-theme.js"));

      // 2. Capture a Quick Note from PDF selection -> enriches from reader.library & runs Link 3 pipe
      const captureRes = await kernel.app.request("/api/p/quick-notes/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paperId: "sample",
          page: 2,
          rect: { x: 10, y: 20, width: 120, height: 40 },
          imageBase64: TINY_PNG_DATA_URL,
          content: "Key theorem proof #important",
        }),
      });
      assert.equal(captureRes.status, 201);
      const captureBody = (await captureRes.json()) as {
        ok: boolean;
        note: {
          id: string;
          tags: string[];
          source: { paperTitle?: string; imageAsset?: string; page?: number };
        };
      };
      assert.equal(captureBody.ok, true);
      assert.equal(captureBody.note.source.paperTitle, "sample");
      assert.equal(captureBody.note.source.page, 2);
      assert.ok(captureBody.note.tags.includes("important"));
      assert.ok(
        captureBody.note.tags.includes("auto:theorem"),
        "Link 3 notes:before-save pipe should automatically add auto:theorem tag",
      );
      assert.ok(captureBody.note.source.imageAsset);
      assert.ok(fs.existsSync(path.join(ws, ".paperpi", "notes", "notes.json")));
      assert.ok(
        fs.existsSync(
          path.join(ws, ".paperpi", "notes", "assets", captureBody.note.source.imageAsset!),
        ),
      );

      const assetRes = await kernel.app.request(
        `/api/p/quick-notes/assets/${encodeURIComponent(captureBody.note.source.imageAsset!)}`,
      );
      assert.equal(assetRes.status, 200);
      assert.equal(assetRes.headers.get("content-type"), "image/png");

      // 3. Link 3 reads notes via ctx.getService("notes.store")
      const svcRes = await kernel.app.request("/api/p/note-tagger-ext/notes-via-service");
      assert.equal(svcRes.status, 200);
      const svcBody = (await svcRes.json()) as {
        hasService: boolean;
        notes: Array<{ id: string }>;
      };
      assert.equal(svcBody.hasService, true);
      assert.equal(svcBody.notes.length, 1);
      assert.equal(svcBody.notes[0].id, captureBody.note.id);

      // 4. Test literature-hub annotation pipe + event + from-annotation conversion
      let createdEvents = 0;
      const unsubAnn = kernel.eventBus.on("reader:annotation:created", () => {
        createdEvents++;
      });
      const unsubAnnPipe = kernel.eventBus.pipe<{
        paperId: string;
        draft: { note?: string };
      }>("reader:annotation:before-create", (payload) => {
        payload.draft.note = `${payload.draft.note || ""} [piped]`.trim();
        return payload;
      });

      const annRes = await kernel.app.request("/api/p/literature-hub/papers/sample/annotations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          page: 3,
          kind: "highlight",
          rects: [{ x: 15, y: 25, width: 80, height: 12 }],
          note: "Lemma 1",
        }),
      });
      assert.equal(annRes.status, 201);
      const annBody = (await annRes.json()) as {
        annotation: { id: string; page: number; note?: string };
      };
      assert.equal(annBody.annotation.note, "Lemma 1 [piped]");
      assert.equal(createdEvents, 1);
      unsubAnn();
      unsubAnnPipe();

      const fromAnnRes = await kernel.app.request("/api/p/quick-notes/from-annotation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paperId: "sample",
          annotation: annBody.annotation,
        }),
      });
      assert.equal(fromAnnRes.status, 201);

      // 5. Data-Independent / Entry-Hooked: disable literature-hub -> quick-notes stays alive & functional
      await kernel.app.request("/api/plugins/literature-hub/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });

      const statusWithoutReader = await kernel.app.request("/api/p/quick-notes/status");
      assert.equal(statusWithoutReader.status, 200);
      const statusBody = (await statusWithoutReader.json()) as {
        readerLinked: boolean;
        noteCount: number;
      };
      assert.equal(statusBody.readerLinked, false);
      assert.equal(statusBody.noteCount, 2);

      const standaloneCreate = await kernel.app.request("/api/p/quick-notes/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "Independent standalone insight on theorem convergence",
        }),
      });
      assert.equal(standaloneCreate.status, 201);

      // 6. Zero-trace removal: re-enable literature-hub, then disable quick-notes
      await kernel.app.request("/api/plugins/literature-hub/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      await kernel.app.request("/api/plugins/quick-notes/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });

      const readerSlotAfterDisable = await (
        await kernel.app.request("/api/slots/reader.selection-actions")
      ).json() as { contributions: Array<{ id: string }> };
      // 4 built-ins + translate-selection + 2 team-hub actions (data-independent, still hooked in)
      assert.equal(readerSlotAfterDisable.contributions.length, 7);
      assert.equal(
        readerSlotAfterDisable.contributions.some((c) => c.id === "quick-note-capture"),
        false,
      );
      const sidePanelsAfterDisable = await (
        await kernel.app.request("/api/slots/reader.side-panels")
      ).json() as { contributions: Array<{ id: string }> };
      assert.equal(
        sidePanelsAfterDisable.contributions.some((c) => c.id === "quick-notes-panel"),
        false,
      );
      assert.equal((await kernel.app.request("/api/p/quick-notes/notes")).status, 404);
    } finally {
      await kernel.shutdown();
    }
  });

  it("stays strictly read-only on fresh workspace open without creating .paperpi/", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-ro-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-ro-agent-");
    const ws = await makeTempDir("paperpi-ro-ws-");
    await fsp.writeFile(path.join(ws, "main.tex"), "\\documentclass{article}\n", "utf8");

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const statusRes = await kernel.app.request("/api/p/quick-notes/status");
      assert.equal(statusRes.status, 200);
      const notesRes = await kernel.app.request("/api/p/quick-notes/notes");
      assert.equal(notesRes.status, 200);
      const slotsRes = await kernel.app.request("/api/slots");
      assert.equal(slotsRes.status, 200);

      assert.equal(fs.existsSync(path.join(ws, ".paperpi")), false);
    } finally {
      await kernel.shutdown();
    }
  });

  it("chains refactored Plugins 1-6 (tectonic-compiler, vector-studio, citation-guard, synctex-bridge, theme-studio, locale-zh-cn) with soft degradation", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-p16-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-p16-agent-");
    const ws = await makeTempDir("paperpi-p16-ws-");
    await fsp.mkdir(path.join(ws, "figures"), { recursive: true });
    await fsp.mkdir(path.join(ws, "sections"), { recursive: true });
    await fsp.mkdir(path.join(ws, ".paperpi", "plugins"), { recursive: true });

    const archSvg = VECTOR_TEMPLATES[0].svg;
    const svgAbs = path.join(ws, "figures", "arch.svg");
    const pdfAbs = path.join(ws, "figures", "arch.pdf");
    await fsp.writeFile(svgAbs, archSvg, "utf8");
    const { pdfBytes } = await svgToVectorPdf(archSvg);
    await fsp.writeFile(pdfAbs, pdfBytes);

    // Make PDF strictly older than SVG so compile:before triggers vector-studio sync
    const staleDate = new Date(Date.now() - 10_000);
    await fsp.utimes(pdfAbs, staleDate, staleDate);
    const staleMtimeMs = (await fsp.stat(pdfAbs)).mtimeMs;

    await fsp.writeFile(
      path.join(ws, "main.tex"),
      [
        "\\documentclass{article}",
        "\\usepackage{graphicx}",
        "\\begin{document}",
        "\\section{Method}",
        "See missing citation \\cite{ghost2099} and known \\cite{known2024}.",
        "\\begin{figure}[t]",
        "\\centering",
        "\\includegraphics[width=\\linewidth]{figures/arch.pdf}",
        "\\caption{Overview}",
        "\\end{figure}",
        "\\end{document}",
        "",
      ].join("\n"),
      "utf8",
    );
    await fsp.writeFile(
      path.join(ws, "sections", "01-intro.tex"),
      "\\section{引言}\n中文,混用半角逗号。\n",
      "utf8",
    );
    await fsp.writeFile(
      path.join(ws, "references.bib"),
      "@article{known2024,\n  title={Known Paper},\n  author={Alice},\n  year={2024}\n}\n",
      "utf8",
    );

    // Downstream plugin hooking into refactored Plugins 1-6 via slots, pipes, events, and services
    await fsp.writeFile(
      path.join(ws, ".paperpi", "plugins", "chain-ext.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";

export const paperpi = definePaperPiSurface({
  manifest: {
    id: "chain-ext",
    name: "Chain Ext Showcase",
    version: "0.1.0",
    description: "Hooks into vector-studio, theme-studio, synctex-bridge, citation-guard, and compiler.",
  },
  enhances: ["vector-studio", "theme-studio", "synctex-bridge"],
  setup(api, ctx) {
    let semanticHookCount = 0;
    let themeBeforeCount = 0;

    api.contribute("figures.templates", {
      id: "custom-chain-tpl",
      priority: 50,
      data: {
        id: "custom-chain-tpl",
        name: "Custom Chain Template",
        description: "Template contributed via figures.templates slot",
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" width="200" height="100"><rect id="artboard-bg" x="0" y="0" width="200" height="100" fill="#FFFFFF"/></svg>',
      },
    });

    api.contribute("figures.toolbar-actions", {
      id: "ext-tidy",
      priority: 20,
      data: {
        label: "Chain Tidy",
        route: "/api/p/chain-ext/tidy",
        tooltip: "Tidy figure metadata",
      },
    });

    api.contribute("theme.presets", {
      id: "chain-midnight",
      priority: 20,
      data: {
        id: "chain-midnight",
        name: "Chain Midnight",
        type: "dark",
        description: "Preset contributed via theme.presets slot",
        cssVars: {
          "--bg-chrome": "#0F172A",
          "--bg-editor": "#0B1120",
          "--bg-surface": "#111827",
          "--bg-sidebar": "#0D1526",
          "--bg-tray": "#090E1A",
          "--border-hairline": "#1E293B",
          "--border-popover": "#334155",
          "--ink-primary": "#E2E8F0",
          "--ink-secondary": "#94A3B8",
          "--accent": "#38BDF8",
          "--accent-fg": "#0B1120",
        },
        syntax: {
          keyword: "#38BDF8",
          typeName: "#34D399",
          number: "#FBBF24",
          comment: "#64748B",
          bracket: "#94A3B8",
        },
      },
    });

    api.pipe<{ name: string; svg: string }>("figures:before-save", (payload) => {
      if (!payload.svg.includes('data-piped="true"')) {
        payload.svg = payload.svg.replace("<svg ", '<svg data-piped="true" ');
      }
      return payload;
    });

    api.pipe<{ themeId: string; theme: { id: string; pdfMode?: string } }>(
      "theme:before-apply",
      (payload) => {
        themeBeforeCount++;
        return payload;
      },
    );

    api.pipe<{ mainFile: string; map: { elements: unknown[] } }>(
      "synctex:semantic-map",
      (payload) => {
        semanticHookCount++;
        return payload;
      },
    );

    api.registerRoute("POST", "/tidy", () => ({
      ok: true,
      message: "Figure tidied by chain-ext",
    }));

    api.registerRoute("GET", "/inspect", async () => {
      const compiler = ctx.getService<{ getLastCompile(): unknown }>("compiler.service");
      const figures = ctx.getService<{ listFigures(): Promise<unknown[]> }>("figures.store");
      const guard = ctx.getService<{ auditWorkspace(): Promise<unknown> }>("citation.guard");
      const synctex = ctx.getService<{
        getSemanticMap(mainFile?: string): Promise<{ elements: unknown[] } | null>;
        forward(file: string, line: number, mainFile?: string): Promise<unknown>;
      }>("synctex.bridge");
      const themeCtrl = ctx.getService<{ getActiveTheme(): { id: string } }>("theme.controller");
      const localeCtrl = ctx.getService<{ getLocale(): string }>("locale.controller");

      const map = synctex ? await synctex.getSemanticMap("main.tex") : null;
      const fwd = synctex ? await synctex.forward("main.tex", 5, "main.tex") : null;

      return {
        services: {
          compiler: Boolean(compiler),
          figures: Boolean(figures),
          guard: Boolean(guard),
          synctex: Boolean(synctex),
          theme: Boolean(themeCtrl),
          locale: Boolean(localeCtrl),
        },
        activeThemeId: themeCtrl?.getActiveTheme()?.id ?? null,
        activeLocale: localeCtrl?.getLocale() ?? null,
        semanticElementsCount: map?.elements?.length ?? 0,
        forwardMatched: Boolean(fwd),
        semanticHookCount,
        themeBeforeCount,
      };
    });
  },
});
`,
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      // 1. Vector Studio dogfooded templates + contributed template + figures:before-save pipe + UI slots
      const tplRes = await kernel.app.request("/api/p/vector-studio/templates");
      assert.equal(tplRes.status, 200);
      const tplBody = (await tplRes.json()) as {
        templates: Array<{ id: string }>;
      };
      assert.ok(tplBody.templates.some((t) => t.id === "architecture"));
      assert.ok(tplBody.templates.some((t) => t.id === "custom-chain-tpl"));

      const createFigRes = await kernel.app.request("/api/p/vector-studio/figures", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "custom-box.svg",
          templateId: "custom-chain-tpl",
        }),
      });
      assert.equal(createFigRes.status, 201);
      const createdFig = (await createFigRes.json()) as { svg: string };
      assert.ok(createdFig.svg.includes('data-piped="true"'));

      const vecUiRes = await kernel.app.request("/api/p/vector-studio/ui/index.html");
      assert.equal(vecUiRes.status, 200);
      const vecUiHtml = await vecUiRes.text();
      assert.ok(vecUiHtml.includes("ext-toolbar-slot"));
      assert.ok(vecUiHtml.includes("ext-element-slot"));
      assert.ok(vecUiHtml.includes("/api/slots/figures.toolbar-actions"));
      assert.ok(vecUiHtml.includes("/api/surface-theme.js"));

      // 2. Tectonic compile triggers compile:before (syncing stale arch.pdf) & compile:after (citation-guard warning)
      let synctexReadyEvents = 0;
      const unsubSynctex = kernel.eventBus.on("synctex:ready", () => {
        synctexReadyEvents++;
      });

      const compileRes = await kernel.app.request("/api/p/tectonic-compiler/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mainFile: "main.tex" }),
      });
      assert.equal(compileRes.status, 200);
      const compileBody = (await compileRes.json()) as {
        ok: boolean;
        diagnostics: Array<{ severity: string; file: string; message: string }>;
      };
      assert.equal(compileBody.ok, true);

      const refreshedMtimeMs = (await fsp.stat(pdfAbs)).mtimeMs;
      assert.ok(
        refreshedMtimeMs > staleMtimeMs,
        "compile:before pipe must auto-sync stale vector PDF before compiling",
      );
      assert.ok(
        compileBody.diagnostics.some(
          (d) =>
            d.severity === "warning" &&
            d.message.includes("ghost2099"),
        ),
        "compile:after pipe must merge citation-guard missing citation warnings",
      );
      assert.ok(synctexReadyEvents >= 1, "synctex-bridge should emit synctex:ready on compile:done");
      unsubSynctex();

      // 3. Unified audit:run chain combines citation-guard + locale-zh-cn
      const auditRes = await kernel.app.request("/api/p/citation-guard/verify");
      assert.equal(auditRes.status, 200);
      const auditBody = (await auditRes.json()) as {
        ok: boolean;
        missingInBib: Array<{ key: string }>;
        issues: Array<{ pluginId: string; file: string; message: string }>;
        extraReports: Record<string, { issueCount?: number }>;
      };
      assert.ok(auditBody.missingInBib.some((m) => m.key === "ghost2099"));
      assert.ok(auditBody.issues.some((i) => i.pluginId === "citation-guard"));
      assert.ok(auditBody.issues.some((i) => i.pluginId === "locale-zh-cn"));
      assert.equal(auditBody.extraReports["locale-zh-cn"]?.issueCount, 1);

      // 4. rewrite:after adds zh-CN punctuation hint only when Chinese text has issues
      const rwZh = await kernel.eventBus.runPipe("rewrite:after", {
        file: "sections/01-intro.tex",
        originalText: "原句。",
        rewrittenText: "中文,混用标点。",
        badges: [],
        meta: {},
      });
      assert.ok(rwZh.badges.some((b) => b.pluginId === "locale-zh-cn" && b.status === "warn"));

      const rwEn = await kernel.eventBus.runPipe("rewrite:after", {
        file: "main.tex",
        originalText: "Old text.",
        rewrittenText: "Clean English text, with standard comma.",
        badges: [],
        meta: {},
      });
      assert.equal(rwEn.badges.some((b) => b.pluginId === "locale-zh-cn"), false);

      // 5. Theme Studio theme.presets slot, theme:before-apply pipe, and theme:changed event
      const ui = kernel.pluginHost.getUIContributions();
      assert.ok(
        ui.resolvedTheme?.catalog.some((c) => c.id === "chain-midnight" && c.custom),
      );
      let themeChangedId: string | null = null;
      const unsubTheme = kernel.eventBus.on("theme:changed", (p) => {
        const data = p as { theme?: { id?: string } };
        themeChangedId = data.theme?.id ?? null;
      });
      const applyThemeRes = await kernel.app.request("/api/p/theme-studio/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ themeId: "chain-midnight" }),
      });
      assert.equal(applyThemeRes.status, 200);
      assert.equal(themeChangedId, "chain-midnight");
      unsubTheme();

      // 6. Locale controller & locale:changed event
      let localeChangedTo: string | null = null;
      const unsubLocale = kernel.eventBus.on("locale:changed", (p) => {
        const data = p as { locale?: string };
        localeChangedTo = data.locale ?? null;
      });
      const toggleLocRes = await kernel.app.request("/api/p/locale-zh-cn/toggle-locale", {
        method: "POST",
      });
      assert.equal(toggleLocRes.status, 200);
      assert.equal(localeChangedTo, "en");
      await kernel.app.request("/api/p/locale-zh-cn/toggle-locale", { method: "POST" });
      assert.equal(localeChangedTo, "zh-CN");
      unsubLocale();

      // 7. Inspect all 6 named services & pipe counters from downstream plugin
      const inspectRes = await kernel.app.request("/api/p/chain-ext/inspect");
      assert.equal(inspectRes.status, 200);
      const inspectBody = (await inspectRes.json()) as {
        services: Record<string, boolean>;
        activeThemeId: string | null;
        activeLocale: string | null;
        semanticElementsCount: number;
        forwardMatched: boolean;
        semanticHookCount: number;
        themeBeforeCount: number;
      };
      assert.deepEqual(inspectBody.services, {
        compiler: true,
        figures: true,
        guard: true,
        synctex: true,
        theme: true,
        locale: true,
      });
      assert.equal(inspectBody.activeThemeId, "chain-midnight");
      assert.equal(inspectBody.activeLocale, "zh-CN");
      assert.ok(inspectBody.semanticElementsCount > 0);
      assert.equal(inspectBody.forwardMatched, true);
      assert.ok(inspectBody.semanticHookCount >= 2);
      assert.ok(inspectBody.themeBeforeCount >= 1);

      // 8. Data-Independent / Entry-Hooked: disable tectonic-compiler -> all soft-enhanced links stay alive
      await kernel.app.request("/api/plugins/tectonic-compiler/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });

      const pluginsNow = kernel.pluginHost.listPlugins();
      for (const id of ["vector-studio", "citation-guard", "synctex-bridge", "locale-zh-cn"]) {
        assert.equal(pluginsNow.find((p) => p.id === id)?.enabled, true);
      }
      assert.equal((await kernel.app.request("/api/p/vector-studio/figures")).status, 200);
      assert.equal((await kernel.app.request("/api/p/citation-guard/verify")).status, 200);
      assert.equal(
        (await kernel.app.request("/api/p/synctex-bridge/elements?file=main.tex")).status,
        200,
      );
      assert.equal((await kernel.app.request("/api/p/locale-zh-cn/stats")).status, 200);

      // 9. Verify core open mobile.nav slot contributions + declarative requiresWorkspace pill + scoped remote-access survival
      const coreUi = kernel.pluginHost.getUIContributions() as unknown as Record<string, unknown>;
      assert.equal("layoutPacks" in coreUi, false);
      assert.equal("resolvedLayout" in coreUi, false);
      const tectonicPill = kernel.pluginHost
        .getUIContributions()
        .statusPills.find((p) => p.pluginId === "tectonic-compiler");
      // When re-enabled, tectonic-status carries requiresWorkspace: true
      await kernel.app.request("/api/plugins/tectonic-compiler/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      const enabledCompilerPill = kernel.pluginHost
        .getUIContributions()
        .statusPills.find((p) => p.pluginId === "tectonic-compiler");
      assert.equal(tectonicPill, undefined);
      assert.equal(enabledCompilerPill?.requiresWorkspace, true);

      // Issue a remote-access auth code, change tectonic-compiler settings AND remote-access settings via PUT /api/plugins/:id/settings,
      // and confirm remote-access was never disposed (auth code remains intact + global state updated in-place).
      const issueRes = await kernel.app.request("/api/p/remote-access/codes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "keep-alive-check" }),
      });
      assert.equal(issueRes.status, 201);
      const issueJson = (await issueRes.json()) as {
        ok: boolean;
        code: { id: string; status: string };
      };
      assert.equal(issueJson.ok, true);

      const compilerPatchRes = await kernel.app.request(
        "/api/plugins/tectonic-compiler/settings",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ autoCompile: false }),
        },
      );
      assert.equal(compilerPatchRes.status, 200);

      const remotePatchRes = await kernel.app.request(
        "/api/plugins/remote-access/settings",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            codeTtlMinutes: 25,
            customPublicUrl: "https://keep-alive.example.com/",
          }),
        },
      );
      assert.equal(remotePatchRes.status, 200);

      const remoteStatusRes = await kernel.app.request("/api/p/remote-access/status");
      assert.equal(remoteStatusRes.status, 200);
      const remoteStatus = (await remoteStatusRes.json()) as {
        settings: { codeTtlMinutes: number; customPublicUrl: string };
        codes: Array<{ id: string; status: string }>;
      };
      assert.equal(remoteStatus.settings.codeTtlMinutes, 25);
      assert.equal(remoteStatus.settings.customPublicUrl, "https://keep-alive.example.com");
      assert.ok(
        remoteStatus.codes.some((c) => c.id === issueJson.code.id && c.status === "active"),
        "remote-access auth code must survive other plugin & in-place settings updates",
      );
    } finally {
      await kernel.shutdown();
    }
  });

  it("opens preview.element-actions slot, chains built-in & third-party table workbench contributors without disk pollution, and survives disabling synctex-bridge", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-preview-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-preview-agent-");
    const wsClean = await makeTempDir("paperpi-preview-clean-");
    await fsp.writeFile(
      path.join(wsClean, "main.tex"),
      "\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n",
      "utf8",
    );

    const kernelClean = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: wsClean,
      watch: false,
    });

    try {
      // Zero unrequested disk pollution on boot
      assert.equal(fs.existsSync(path.join(wsClean, ".paperpi")), false);

      const ui = kernelClean.pluginHost.getUIContributions();
      assert.ok(
        ui.slotDefinitions?.some(
          (d) =>
            d.id === "preview.element-actions" &&
            d.ownerPluginId === "synctex-bridge",
        ),
      );

      const previewActions = ui.slots?.["preview.element-actions"] || [];
      const ids = previewActions.map((c) => c.id);
      for (const expectedId of [
        "send-to-figure-studio",
        "ask-pi",
        "inline-rewrite",
        "explain-equation",
        "save-element-quick-note",
        "select-source",
        "copy-latex",
      ]) {
        assert.ok(ids.includes(expectedId), `missing preview action: ${expectedId}`);
      }

      // Ascending priority sort: figure studio (10) precedes ask-pi (30) precedes select-source (70)
      assert.ok(ids.indexOf("send-to-figure-studio") < ids.indexOf("ask-pi"));
      assert.ok(ids.indexOf("ask-pi") < ids.indexOf("select-source"));

      const figAction = previewActions.find((c) => c.id === "send-to-figure-studio");
      assert.deepEqual(figAction?.data.elementKinds, ["figure"]);
      assert.equal(figAction?.data.kind, "open-block");
      assert.equal(figAction?.data.targetBlockId, "figures");

      // Quick Notes capture route handles preview metadata cleanly
      const captureRes = await kernelClean.app.request("/api/p/quick-notes/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paperId: null,
          page: 1,
          label: "Eq. (1)",
          content: "Verify boundary condition",
          file: "sections/03-method.tex",
          startLine: 14,
          endLine: 18,
          elementKind: "equation",
          latexSource: "\\begin{equation}\nx = y + z\n\\end{equation}",
          imageBase64: TINY_PNG_DATA_URL,
        }),
      });
      assert.equal(captureRes.status, 201);
      const captureBody = (await captureRes.json()) as {
        ok: boolean;
        note: { content: string; tags?: string[]; source?: { paperTitle?: string } };
      };
      assert.equal(captureBody.ok, true);
      assert.match(captureBody.note.content, /Verify boundary condition/);
      assert.match(captureBody.note.content, /sections\/03-method\.tex:14-18/);
      assert.match(captureBody.note.content, /x = y \+ z/);
      assert.equal(captureBody.note.source?.paperTitle, "sections/03-method.tex:14");
      assert.deepEqual(captureBody.note.tags, ["write-preview", "equation"]);

      // Soft enhances: disabling synctex-bridge keeps vector-studio & quick-notes alive
      await kernelClean.app.request("/api/plugins/synctex-bridge/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      const pluginsNow = kernelClean.pluginHost.listPlugins();
      assert.equal(pluginsNow.find((p) => p.id === "vector-studio")?.enabled, true);
      assert.equal(pluginsNow.find((p) => p.id === "quick-notes")?.enabled, true);
      assert.equal(
        (await kernelClean.app.request("/api/p/vector-studio/figures")).status,
        200,
      );
      assert.equal(
        (await kernelClean.app.request("/api/p/quick-notes/notes")).status,
        200,
      );
    } finally {
      await kernelClean.shutdown();
    }

    // Link-3 workspace plugin adding a table Data Studio action without touching core/synctex-bridge
    const wsExt = await makeTempDir("paperpi-preview-ext-");
    const pluginsDir = path.join(wsExt, ".paperpi", "plugins");
    await fsp.mkdir(pluginsDir, { recursive: true });
    await fsp.writeFile(
      path.join(wsExt, "main.tex"),
      "\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n",
      "utf8",
    );
    await fsp.writeFile(
      path.join(pluginsDir, "data-studio-mock.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "data-studio-mock",
    name: "Data Studio Mock",
    version: "0.1.0",
    description: "Link-3 table workbench contributing to preview.element-actions",
  },
  enhances: ["synctex-bridge"],
  block: {
    id: "data",
    label: "Data",
    icon: "table",
    defaultPinned: false,
  },
  setup(api) {
    api.registerRoute("GET", "/ui", () => new Response("<html><body>Data</body></html>", {
      headers: { "content-type": "text/html" },
    }));
    api.contribute("preview.element-actions", {
      id: "send-to-data-studio",
      priority: 12,
      data: {
        id: "send-to-data-studio",
        label: "Send to Data Studio",
        group: "workbench",
        elementKinds: ["table"],
        kind: "open-block",
        targetBlockId: "data",
        badge: "Data",
      },
    });
    api.contribute("mobile.nav", {
      id: "mobile-data-studio",
      priority: 25,
      data: {
        id: "data-studio",
        label: "Data Studio",
        icon: "table",
        group: "more",
        targetMode: "block:data",
        requiresWorkspace: true,
        badge: "Data",
      },
    });
    api.registerUI({
      i18n: {
        "zh-CN": {
          textOverrides: {
            "Send to Data Studio": "发送到数据工作台",
          },
        },
      },
    });
  },
});
`,
      "utf8",
    );

    const kernelExt = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: wsExt,
      watch: false,
    });

    try {
      const uiExt = kernelExt.pluginHost.getUIContributions();
      const tableAction = (uiExt.slots?.["preview.element-actions"] || []).find(
        (c) => c.id === "send-to-data-studio" && c.pluginId === "data-studio-mock",
      );
      assert.ok(tableAction);
      assert.deepEqual(tableAction.data.elementKinds, ["table"]);
      assert.equal(tableAction.data.kind, "open-block");
      assert.equal(tableAction.data.targetBlockId, "data");
      assert.ok(
        uiExt.workspaceBlocks.some(
          (b) => b.id === "data" && b.pluginId === "data-studio-mock",
        ),
      );
      assert.equal(
        uiExt.resolvedLocale?.textOverrides?.["Send to Data Studio"],
        "发送到数据工作台",
      );

      // Core open mobile.nav slot returns contributed items over /api/ui without layoutPacks/resolvedLayout bloat
      const uiHttp = (await (await kernelExt.app.request("/api/ui")).json()) as {
        slots?: Record<string, Array<{ id: string; pluginId: string; data: { id?: string; targetMode?: string } }>>;
        layoutPacks?: unknown;
        resolvedLayout?: unknown;
      };
      assert.equal("layoutPacks" in uiHttp, false);
      assert.equal("resolvedLayout" in uiHttp, false);
      const mobileNavEntry = (uiHttp.slots?.["mobile.nav"] || []).find(
        (c) => c.id === "mobile-data-studio" && c.pluginId === "data-studio-mock",
      );
      assert.ok(mobileNavEntry, "mobile.nav slot should expose downstream plugin nav items");
      assert.equal(mobileNavEntry.data.targetMode, "block:data");
    } finally {
      await kernelExt.shutdown();
    }
  });
});
