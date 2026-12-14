import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPaperPiApp } from "../kernel/server.ts";
import { resolveRoutePermission } from "../plugins/team-hub/access.ts";
import {
  ZoomManager,
  computeAnchoredScroll,
  computeNextZoom,
  isValidZoomIntent,
  normalizeKeyZoom,
  normalizeWheelZoom,
} from "../web/src/zoom/zoomManager.ts";
import type { ZoomIntent } from "../sdk/index.ts";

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

function makeFakeElement(
  rect: { left: number; top: number; width: number; height: number },
  children: unknown[] = [],
) {
  const el = {
    children,
    contains(other: unknown) {
      if (other === el) return true;
      return children.some(
        (c) =>
          c === other ||
          (typeof (c as { contains?: (n: unknown) => boolean }).contains ===
            "function" &&
            (c as { contains: (n: unknown) => boolean }).contains(other)),
      );
    },
    getBoundingClientRect() {
      return {
        left: rect.left,
        top: rect.top,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        width: rect.width,
        height: rect.height,
      };
    },
  };
  return el as unknown as HTMLElement;
}

describe("Page Zoom Disabling & Extensible Zoom Takeover Manager", () => {
  it("normalizes trackpad pinch wheel, discrete Ctrl+wheel, and keyboard zoom shortcuts accurately", () => {
    // Ordinary scroll is ignored
    assert.equal(normalizeWheelZoom({ deltaY: -40, ctrlKey: false, metaKey: false }), null);

    // Smooth trackpad pinch (small fractional deltaY)
    const pinchIn = normalizeWheelZoom({
      deltaY: -6.5,
      deltaMode: 0,
      ctrlKey: true,
      clientX: 320,
      clientY: 240,
    });
    assert.ok(pinchIn);
    assert.equal(pinchIn.kind, "zoom-scale");
    assert.equal(pinchIn.source, "wheel");
    assert.ok((pinchIn.scaleFactor ?? 0) > 1.04 && (pinchIn.scaleFactor ?? 0) < 1.08);
    assert.equal(pinchIn.clientX, 320);
    assert.equal(pinchIn.clientY, 240);

    // Discrete desktop Ctrl+MouseWheel notch
    const wheelOut = normalizeWheelZoom({
      deltaY: 120,
      deltaMode: 0,
      ctrlKey: true,
      clientX: 100,
      clientY: 200,
    });
    assert.ok(wheelOut);
    assert.equal(wheelOut.kind, "zoom-out");
    assert.equal(wheelOut.source, "wheel");

    // Keyboard shortcuts
    assert.deepEqual(normalizeKeyZoom({ key: "=", ctrlKey: true }), {
      kind: "zoom-in",
      source: "keyboard",
    });
    assert.deepEqual(normalizeKeyZoom({ key: "+", metaKey: true }), {
      kind: "zoom-in",
      source: "keyboard",
    });
    assert.deepEqual(normalizeKeyZoom({ key: "-", metaKey: true }), {
      kind: "zoom-out",
      source: "keyboard",
    });
    assert.deepEqual(normalizeKeyZoom({ key: "0", ctrlKey: true }), {
      kind: "zoom-reset",
      source: "keyboard",
    });
    // Alt combos & plain keys are untouched
    assert.equal(normalizeKeyZoom({ key: "+", ctrlKey: true, altKey: true }), null);
    assert.equal(normalizeKeyZoom({ key: "+", ctrlKey: false, metaKey: false }), null);

    assert.equal(isValidZoomIntent({ kind: "zoom-in", source: "keyboard" }), true);
    assert.equal(isValidZoomIntent({ kind: "bogus" }), false);
  });

  it("computes next zoom bounds and focal-point anchored scroll accurately", () => {
    assert.equal(
      computeNextZoom(1.0, { kind: "zoom-in", source: "keyboard" }, { min: 0.4, max: 3.5, step: 0.1 }),
      1.1,
    );
    assert.equal(
      computeNextZoom(1.0, { kind: "zoom-out", source: "keyboard" }, { min: 0.4, max: 3.5, step: 0.1 }),
      0.9,
    );
    assert.equal(
      computeNextZoom(1.0, { kind: "zoom-scale", source: "wheel", scaleFactor: 1.25 }, { min: 0.4, max: 3.5 }),
      1.25,
    );
    assert.equal(
      computeNextZoom(2.2, { kind: "zoom-reset", source: "keyboard" }, { resetZoom: 1.18 }),
      1.18,
    );
    // Clamps to bounds
    assert.equal(
      computeNextZoom(3.45, { kind: "zoom-in", source: "keyboard" }, { max: 3.5, step: 0.2 }),
      3.5,
    );
    assert.equal(
      computeNextZoom(0.45, { kind: "zoom-out", source: "keyboard" }, { min: 0.4, step: 0.2 }),
      0.4,
    );

    // Focal-point scroll anchoring: page point (200pt, 300pt) stays at viewport (250px, 180px)
    const anchored = computeAnchoredScroll({
      newZoom: 2.0,
      pageOffsetLeft: 40,
      pageOffsetTop: 24,
      pointInPageXPt: 200,
      pointInPageYPt: 300,
      viewportRelX: 250,
      viewportRelY: 180,
    });
    assert.equal(anchored.scrollLeft, 40 + 400 - 250);
    assert.equal(anchored.scrollTop, 24 + 600 - 180);
  });

  it("routes reader zoom to PDF automatically and scopes write-mode zoom by container, priority, and iframe echo guard", () => {
    const manager = new ZoomManager();
    const events: string[] = [];

    const readerPdfEl = makeFakeElement({ left: 260, top: 40, width: 700, height: 800 });
    const writePdfEl = makeFakeElement({ left: 600, top: 40, width: 500, height: 800 });
    const writeImageEl = makeFakeElement({ left: 200, top: 40, width: 380, height: 800 });
    const surfaceIframeEl = makeFakeElement({ left: 0, top: 40, width: 1200, height: 800 });

    manager.registerHandler({
      id: "pdf-reader",
      target: "pdf",
      priority: 100,
      modes: ["read"],
      container: readerPdfEl,
      acceptKeyboard: true,
      fallbackInMode: true,
      onZoom: (intent) => {
        events.push(`pdf-reader:${intent.kind}:${intent.source}`);
        return true;
      },
    });

    manager.registerHandler({
      id: "pdf-preview",
      target: "pdf",
      priority: 80,
      modes: ["write"],
      container: writePdfEl,
      acceptKeyboard: true,
      onZoom: (intent) => {
        events.push(`pdf-preview:${intent.kind}:${intent.source}`);
        return true;
      },
    });

    manager.registerHandler({
      id: "write-image",
      target: "image",
      priority: 95,
      modes: ["write"],
      container: writeImageEl,
      acceptKeyboard: true,
      onZoom: (intent) => {
        events.push(`write-image:${intent.kind}:${intent.source}`);
        return true;
      },
    });

    manager.registerHandler({
      id: "surface:vector-studio",
      target: "surface",
      priority: 85,
      modes: ["block:vector-studio"],
      container: surfaceIframeEl,
      acceptKeyboard: true,
      onZoom: (intent) => {
        events.push(`surface:vector:${intent.kind}:${intent.source}`);
        return true;
      },
    });

    // 1. Reader mode: pointer outside PDF pane still maps to PDF via fallbackInMode
    manager.setActiveMode("read");
    assert.equal(
      manager.dispatch({ kind: "zoom-scale", source: "wheel", scaleFactor: 1.05, clientX: 50, clientY: 120 }),
      true,
    );
    // Keyboard & iframe-forwarded intents (e.g. from quick-notes side panel) map to reader PDF
    assert.equal(manager.dispatch({ kind: "zoom-in", source: "keyboard" }), true);
    assert.equal(
      manager.dispatch({ kind: "zoom-out", source: "iframe" }, { originIframe: surfaceIframeEl as unknown as HTMLIFrameElement }),
      true,
    );

    // 2. Write mode: pointer inside PDF preview hits PDF preview; pointer inside image hits image;
    //    pointer in editor (x=50) does not accidentally zoom PDF preview!
    manager.setActiveMode("write");
    assert.equal(
      manager.dispatch({ kind: "zoom-scale", source: "wheel", scaleFactor: 1.04, clientX: 720, clientY: 200 }),
      true,
    );
    assert.equal(
      manager.dispatch({ kind: "zoom-scale", source: "wheel", scaleFactor: 1.08, clientX: 300, clientY: 200 }),
      true,
    );
    assert.equal(
      manager.dispatch({ kind: "zoom-scale", source: "wheel", scaleFactor: 1.04, clientX: 50, clientY: 200 }),
      false,
    );

    // 3. Plugin surface block: keyboard routes into iframe, but iframe-originated intent does not echo back
    manager.setActiveMode("block:vector-studio");
    assert.equal(manager.dispatch({ kind: "zoom-in", source: "keyboard" }), true);
    assert.equal(
      manager.dispatch(
        { kind: "zoom-in", source: "iframe" },
        { originIframe: surfaceIframeEl as unknown as HTMLIFrameElement },
      ),
      false,
    );

    assert.deepEqual(events, [
      "pdf-reader:zoom-scale:wheel",
      "pdf-reader:zoom-in:keyboard",
      "pdf-reader:zoom-out:iframe",
      "pdf-preview:zoom-scale:wheel",
      "write-image:zoom-scale:wheel",
      "surface:vector:zoom-in:keyboard",
    ]);
  });

  it("supports declarative ui.zoom-takeovers plugin slot contributions (block, pdf routing, fallthrough)", () => {
    const manager = new ZoomManager();
    const calls: ZoomIntent[] = [];

    manager.registerHandler({
      id: "pdf-reader",
      target: "pdf",
      priority: 100,
      modes: ["read"],
      acceptKeyboard: true,
      fallbackInMode: true,
      onZoom: (intent) => {
        calls.push(intent);
        return true;
      },
    });

    // High-priority plugin slot rule (slot priority 10 -> zoom priority 190) blocks zoom in "welcome"
    manager.setSlotContributions([
      {
        id: "lock-welcome",
        slotId: "ui.zoom-takeovers",
        pluginId: "custom-ext",
        priority: 10,
        data: {
          id: "lock-welcome",
          modes: ["welcome"],
          action: "block",
        },
      },
      {
        id: "route-read-to-pdf",
        slotId: "ui.zoom-takeovers",
        pluginId: "custom-ext",
        priority: 20,
        data: {
          id: "route-read-to-pdf",
          modes: ["read"],
          action: "pdf",
        },
      },
    ]);

    manager.setActiveMode("welcome");
    assert.equal(manager.dispatch({ kind: "zoom-in", source: "keyboard" }), true);
    assert.equal(calls.length, 0);

    manager.setActiveMode("read");
    assert.equal(manager.dispatch({ kind: "zoom-in", source: "keyboard" }), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "zoom-in");

    const listed = manager.listHandlers();
    assert.ok(listed.some((h) => h.id === "slot:custom-ext:lock-welcome" && h.source === "slot"));
  });

  it("serves /api/surface-zoom.js from the kernel and allows it as a public core asset in team-hub", async () => {
    const stateDir = await makeTempDir("paperpi-zoom-state-");
    const agentDir = await makeTempDir("paperpi-zoom-agent-");
    const wsDir = await makeTempDir("paperpi-zoom-ws-");

    process.env.PAPERPI_STATE_DIR = stateDir;
    process.env.PI_CODING_AGENT_DIR = agentDir;

    // Create a workspace plugin contributing to ui.zoom-takeovers slot
    const extDir = path.join(wsDir, ".paperpi", "plugins", "zoom-ext");
    await fsp.mkdir(extDir, { recursive: true });
    await fsp.writeFile(
      path.join(extDir, "index.ts"),
      `import { definePlugin } from ${JSON.stringify(path.resolve("sdk/index.ts"))};
export default definePlugin({
  manifest: {
    id: "zoom-ext",
    name: "Zoom Extension Test",
    version: "0.1.0",
    description: "Tests declarative ui.zoom-takeovers contribution",
  },
  setup(api) {
    api.contribute("ui.zoom-takeovers", {
      id: "reader-pdf-map",
      priority: 15,
      data: {
        id: "reader-pdf-map",
        modes: ["read"],
        action: "pdf",
      },
    });
  },
});
`,
      "utf8",
    );

    const { app, pluginHost } = await createPaperPiApp({
      workspaceRoot: wsDir,
      watch: false,
    });

    try {
      const res = await app.request("/api/surface-zoom.js");
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") || "", /javascript/);
      const script = await res.text();
      assert.match(script, /window\.PaperPiZoom/);
      assert.match(script, /paperpi:zoom-intent/);
      assert.match(script, /paperpi:zoom-command/);
      assert.match(script, /user-scalable=no/);

      const slotRes = await app.request("/api/slots/ui.zoom-takeovers");
      assert.equal(slotRes.status, 200);
      const slotJson = (await slotRes.json()) as {
        contributions: Array<{ pluginId: string; data: { action: string } }>;
      };
      assert.equal(slotJson.contributions.length, 1);
      assert.equal(slotJson.contributions[0].pluginId, "zoom-ext");
      assert.equal(slotJson.contributions[0].data.action, "pdf");

      // Verify team-hub treats /api/surface-zoom.js as a public core surface script
      const perm = resolveRoutePermission("GET", "/api/surface-zoom.js", []);
      assert.equal(perm.permission, null);
      assert.equal(perm.source, "core");
    } finally {
      await pluginHost.disposeAll();
    }
  });
});
