import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPaperPiApp, type PaperPiKernel } from "../kernel/server.ts";
import {
  buildChatTurnPrompt,
  deriveAutoSessionName,
  extractCleanSessionPreview,
  formatInlineRefsForDisplay,
  isDefaultSessionName,
} from "../kernel/pi-chat-context.ts";
import { resolveRoutePermission } from "../plugins/team-hub/access.ts";
import {
  appendContextRef,
  filterSlashCommands,
  formatContextRefLinkText,
  makeInlineRefToken,
  mergeDraftPrompt,
  parseInlineMessageParts,
  parseSlashCommandQuery,
  stripInlineRefTokens,
} from "../web/src/utils/piContextRefs.ts";
import type { ChatContextRef } from "../web/src/types.ts";

const tempDirs: string[] = [];
const origAgentDir = process.env.PI_CODING_AGENT_DIR;
const origMagpieDir = process.env.MAGPIE_CONFIG_DIR;
const origStateDir = process.env.PAPERPI_STATE_DIR;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const SAMPLE_PNG_BASE64 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=";
const SAMPLE_PNG_BASE64_2 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEUlEQVR4nGNgaPj/HwWTLgAAMG8n4SHrh5IAAAAASUVORK5CYII=";

afterEach(async () => {
  if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = origAgentDir;
  if (origMagpieDir === undefined) delete process.env.MAGPIE_CONFIG_DIR;
  else process.env.MAGPIE_CONFIG_DIR = origMagpieDir;
  if (origStateDir === undefined) delete process.env.PAPERPI_STATE_DIR;
  else process.env.PAPERPI_STATE_DIR = origStateDir;
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function consumeChatSse(
  res: Response,
): Promise<Array<Record<string, unknown>>> {
  assert.equal(res.status, 200);
  assert.ok(res.body);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: Array<Record<string, unknown>> = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr) continue;
      events.push(JSON.parse(jsonStr) as Record<string, unknown>);
    }
  }
  return events;
}

describe("Pi Chat Context, Slash Commands, History & Box Image Units", () => {
  it("builds multi-reference prompts with ordered images and clean stored metadata", () => {
    const built = buildChatTurnPrompt({
      message: "Compare this boxed figure with the equation.",
      contextFileSnippets: ["--- Context file: main.tex ---\n\\section{Method}"],
      references: [
        {
          id: "r1",
          kind: "region",
          label: "p.4 · Box Region",
          location: "p.4",
          page: 4,
          imageBase64: SAMPLE_PNG_BASE64,
          note: "Check axis units",
        },
        {
          id: "r2",
          kind: "latex",
          label: "Equation (sections/03-method.tex:L10-14)",
          location: "sections/03-method.tex:L10-14",
          text: "\\begin{equation}\nE = mc^2\n\\end{equation}",
          imageBase64: SAMPLE_PNG_BASE64_2,
          file: "sections/03-method.tex",
          startLine: 10,
          endLine: 14,
        },
      ],
    });

    assert.equal(built.images.length, 2);
    assert.equal(built.images[0].mimeType, "image/png");
    assert.equal(built.storedMeta.displayText, "Compare this boxed figure with the equation.");
    assert.equal(built.storedMeta.references.length, 2);
    assert.equal(built.storedMeta.references[0].imageIndex, 0);
    assert.equal(built.storedMeta.references[1].imageIndex, 1);
    assert.ok(built.promptText.includes("[Attached References]"));
    assert.ok(built.promptText.includes("[Ref #1]"));
    assert.ok(built.promptText.includes("[Ref #2]"));
    assert.ok(built.promptText.includes("Image #1 attached"));
    assert.ok(built.promptText.includes("Image #2 attached"));
    assert.ok(built.promptText.includes("Annotation note: Check axis units"));
    assert.ok(built.promptText.endsWith("[User Question]\nCompare this boxed figure with the equation."));

    assert.equal(
      extractCleanSessionPreview(built.promptText),
      "Compare this boxed figure with the equation.",
    );
    assert.equal(isDefaultSessionName("PaperPi Session"), true);
    assert.equal(isDefaultSessionName("Session 14:30:00"), true);
    assert.equal(isDefaultSessionName("Custom title"), false);
    assert.equal(
      deriveAutoSessionName("   Explain   the   theorem   in   detail  "),
      "Explain the theorem in detail",
    );
  });

  it("formats auto-ellipsized hyperlink context labels and accumulates multiple refs without duplicates", () => {
    const longRef: ChatContextRef = {
      id: "1",
      kind: "selection",
      label: "p.2",
      location: "p.2",
      text: "This is a very long sentence from the academic paper that definitely exceeds the compact hyperlink chip length limit.",
    };
    const linkText = formatContextRefLinkText(longRef);
    assert.ok(linkText.includes("…"));
    assert.ok(linkText.length <= 40);

    const boxOnlyRef: ChatContextRef = {
      id: "2",
      kind: "region",
      label: "p.5",
      location: "p.5",
      imageBase64: SAMPLE_PNG_BASE64,
    };
    const boxLink = formatContextRefLinkText(boxOnlyRef, { boxRegion: "Box Region" });
    assert.ok(boxLink.includes("p.5"));

    let refs: ChatContextRef[] = [];
    refs = appendContextRef(refs, longRef);
    refs = appendContextRef(refs, { ...longRef, id: "dup-id" });
    assert.equal(refs.length, 1);

    refs = appendContextRef(refs, boxOnlyRef);
    assert.equal(refs.length, 2);

    assert.equal(mergeDraftPrompt("", "Explain this"), "Explain this");
    assert.equal(mergeDraftPrompt("Explain this", ""), "Explain this");
    assert.equal(mergeDraftPrompt("My question", "Follow up"), "My question\nFollow up");
    assert.equal(mergeDraftPrompt("My question", "My question"), "My question");
  });

  it("parses inline ordered reference tokens into message parts with unreferenced fallback", () => {
    const refA: ChatContextRef = {
      id: "ref-a",
      kind: "region",
      label: "p.2 · Box Region",
      imageBase64: SAMPLE_PNG_BASE64,
    };
    const refB: ChatContextRef = {
      id: "ref-b",
      kind: "selection",
      label: "p.3",
      text: "Theorem 1 statement",
    };
    const refExtra: ChatContextRef = {
      id: "ref-c",
      kind: "latex",
      label: "main.tex:L5-8",
    };

    const msg = `Compare ${makeInlineRefToken("ref-b")} against ${makeInlineRefToken("ref-a")} please`;
    assert.equal(stripInlineRefTokens(msg), "Compare against please");

    const parsed = parseInlineMessageParts(msg, [refA, refB, refExtra]);
    assert.equal(parsed.parts.length, 5);
    assert.deepEqual(parsed.parts[0], { type: "text", text: "Compare " });
    assert.equal(parsed.parts[1].type, "ref");
    if (parsed.parts[1].type === "ref") {
      assert.equal(parsed.parts[1].refId, "ref-b");
      assert.equal(parsed.parts[1].ref?.id, "ref-b");
    }
    assert.deepEqual(parsed.parts[2], { type: "text", text: " against " });
    assert.equal(parsed.parts[3].type, "ref");
    if (parsed.parts[3].type === "ref") {
      assert.equal(parsed.parts[3].refId, "ref-a");
      assert.equal(parsed.parts[3].ref?.id, "ref-a");
    }
    assert.deepEqual(parsed.parts[4], { type: "text", text: " please" });
    assert.deepEqual(
      parsed.unreferencedRefs.map((r) => r.id),
      ["ref-c"],
    );
  });

  it("reorders backend references by inline token order and strips tokens from names and previews", () => {
    const built = buildChatTurnPrompt({
      message: "Compare ⟦ref:ref-b⟧ with ⟦ref:ref-a⟧ carefully.",
      references: [
        {
          id: "ref-a",
          kind: "region",
          label: "p.4 · Box Region",
          page: 4,
          imageBase64: SAMPLE_PNG_BASE64,
        },
        {
          id: "ref-b",
          kind: "selection",
          label: "p.2",
          page: 2,
          text: "Selected paragraph",
        },
      ],
    });

    assert.equal(
      built.storedMeta.displayText,
      "Compare ⟦ref:ref-b⟧ with ⟦ref:ref-a⟧ carefully.",
    );
    assert.deepEqual(
      built.storedMeta.references.map((r) => r.id),
      ["ref-b", "ref-a"],
    );
    assert.equal(built.images.length, 1);
    assert.equal(built.storedMeta.references[0].imageIndex, undefined);
    assert.equal(built.storedMeta.references[1].imageIndex, 0);
    assert.ok(built.promptText.includes("[Ref #1] p.2"));
    assert.ok(built.promptText.includes("[Ref #2] p.4 · Box Region"));
    assert.ok(
      built.promptText.endsWith("[User Question]\nCompare [Ref #1] with [Ref #2] carefully."),
    );

    const formatted = formatInlineRefsForDisplay(
      built.storedMeta.displayText,
      built.storedMeta.references,
    );
    assert.equal(formatted, "Compare [p.2] with [p.4 · Box Region] carefully.");
    assert.equal(formatted.includes("⟦ref:"), false);

    const autoTitle = deriveAutoSessionName(
      built.storedMeta.displayText,
      built.storedMeta.references,
    );
    assert.equal(autoTitle.includes("⟦ref:"), false);
    assert.ok(autoTitle.startsWith("Compare [p.2]"));

    const tokenOnly = buildChatTurnPrompt({
      message: "⟦ref:ref-a⟧",
      references: [
        {
          id: "ref-a",
          kind: "region",
          label: "p.4 · Box Region",
          imageBase64: SAMPLE_PNG_BASE64,
        },
      ],
    });
    assert.ok(
      tokenOnly.promptText.endsWith(
        "[User Question]\n[Ref #1]\nPlease analyze and explain the attached context reference(s).",
      ),
    );
    assert.equal(extractCleanSessionPreview(tokenOnly.promptText), "p.4 · Box Region");
  });

  it("parses and filters slash commands accurately", () => {
    assert.equal(parseSlashCommandQuery("/"), "");
    assert.equal(parseSlashCommandQuery("/lo"), "lo");
    assert.equal(parseSlashCommandQuery("/login foo"), null);
    assert.equal(parseSlashCommandQuery("hello /login"), null);

    const commands = [
      { name: "model", description: "Configure models", badge: "builtin" },
      { name: "login", description: "Sign in to Pi provider", badge: "builtin" },
      { name: "logout", description: "Sign out", badge: "builtin" },
      { name: "lit", description: "Search literature", badge: "literature-hub" },
    ];
    const lo = filterSlashCommands(commands, "lo");
    assert.deepEqual(
      lo.map((c) => c.name),
      ["login", "logout"],
    );
    const all = filterSlashCommands(commands, "");
    assert.equal(all.length, 4);
  });
});

describe("Pi Sessions History, Multi-Reference Persistence & Box Image Assets Integration", () => {
  it("persists multi-reference + image turns, auto-names sessions, supports history rename/delete, and stores annotation image assets lazily", async () => {
    const agentDir = await makeTempDir("paperpi-chatux-agent-");
    const magpieDir = await makeTempDir("paperpi-chatux-magpie-");
    const stateDir = await makeTempDir("paperpi-chatux-state-");
    const ws = await makeTempDir("paperpi-chatux-ws-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = magpieDir;
    process.env.PAPERPI_STATE_DIR = stateDir;

    await fsp.writeFile(path.join(ws, "main.tex"), "\\section{Intro}\nHello.\n", "utf8");
    await fsp.mkdir(path.join(ws, ".pi", "extensions"), { recursive: true });
    await fsp.writeFile(
      path.join(ws, ".pi", "extensions", "mock-chat.ts"),
      `import { createFauxCore, createProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";

export default function (pi) {
  const core = createFauxCore({
    provider: "mock-chat",
    models: [{ id: "mock-vision-1", name: "Mock Vision 1", input: ["text", "image"] }],
  });
  core.setResponses([
    fauxAssistantMessage("Analyzed both attached references cleanly."),
    fauxAssistantMessage("Analyzed your boxed region image."),
  ]);
  pi.registerProvider(
    createProvider({
      id: "mock-chat",
      name: "Mock Chat",
      models: core.models,
      api: { stream: core.stream, streamSimple: core.streamSimple },
      auth: {
        apiKey: {
          name: "Mock Key",
          async resolve({ credential }) {
            if (!credential?.key) return undefined;
            return {
              auth: { apiKey: credential.key },
              source: "stored credential",
            };
          },
        },
      },
    }),
  );
}
`,
      "utf8",
    );
    await fsp.writeFile(
      path.join(agentDir, "auth.json"),
      JSON.stringify({ "mock-chat": { type: "api_key", key: "mock-secret" } }),
      "utf8",
    );
    await fsp.writeFile(
      path.join(agentDir, "settings.json"),
      JSON.stringify({ defaultProvider: "mock-chat", defaultModel: "mock-vision-1" }),
      "utf8",
    );

    const kernel: PaperPiKernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      // 1. Listing sessions on a fresh workspace stays read-only
      const emptySessionsRes = await kernel.app.request("/api/pi/sessions");
      assert.equal(emptySessionsRes.status, 200);
      assert.equal(fs.existsSync(path.join(ws, ".paperpi", "sessions")), false);

      // 2. Send an inline-ordered multi-reference turn (1 selection without image + 1 box region with image)
      const chatRes = await kernel.app.request("/api/pi/sessions/draft-session/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Please compare ⟦ref:ref-b⟧ with ⟦ref:ref-a⟧",
          mode: "read",
          references: [
            {
              id: "ref-a",
              kind: "region",
              label: "p.2 · Box Region",
              location: "p.2",
              page: 2,
              imageBase64: SAMPLE_PNG_BASE64,
            },
            {
              id: "ref-b",
              kind: "selection",
              label: "main.tex:L1-2",
              location: "main.tex:L1-2",
              text: "\\section{Intro}\nHello.",
              file: "main.tex",
              startLine: 1,
              endLine: 2,
            },
          ],
        }),
      });
      const events = await consumeChatSse(chatRes);
      const errEv = events.find((e) => e.type === "error");
      assert.equal(errEv, undefined, JSON.stringify(errEv));
      const doneEv = events.find((e) => e.type === "done") as
        | { session: { id: string; name: string; messages: Array<Record<string, unknown>> } }
        | undefined;
      assert.ok(doneEv?.session?.id);
      const sessionId = doneEv.session.id;
      assert.equal(doneEv.session.name.includes("⟦ref:"), false);
      assert.ok(doneEv.session.name.includes("Please compare"));

      // 3. Send a second turn with ONLY a box-select image reference (empty text)
      const imgOnlyRes = await kernel.app.request(
        `/api/pi/sessions/${encodeURIComponent(sessionId)}/chat`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: "",
            mode: "read",
            references: [
              {
                id: "ref-c",
                kind: "region",
                label: "p.3 · Box Region",
                location: "p.3",
                page: 3,
                imageBase64: SAMPLE_PNG_BASE64,
              },
            ],
          }),
        },
      );
      const imgOnlyEvents = await consumeChatSse(imgOnlyRes);
      assert.ok(imgOnlyEvents.some((e) => e.type === "done"));

      // 4. Reload session from fresh cache & verify clean rehydrated references and multi-images
      kernel.piRuntime.resetRuntimeCache();
      const loadedRes = await kernel.app.request(
        `/api/pi/sessions/${encodeURIComponent(sessionId)}`,
      );
      assert.equal(loadedRes.status, 200);
      const loadedData = (await loadedRes.json()) as {
        session: {
          id: string;
          name: string;
          messages: Array<{
            role: string;
            text: string;
            images?: string[];
            references?: ChatContextRef[];
          }>;
        };
      };
      const userMsgs = loadedData.session.messages.filter((m) => m.role === "user");
      assert.equal(userMsgs.length, 2);
      assert.equal(userMsgs[0].text, "Please compare ⟦ref:ref-b⟧ with ⟦ref:ref-a⟧");
      assert.equal(userMsgs[0].images?.length, 1);
      assert.deepEqual(
        userMsgs[0].references?.map((r) => r.id),
        ["ref-b", "ref-a"],
      );
      assert.equal(userMsgs[0].references?.[0].imageBase64, undefined);
      assert.equal(userMsgs[0].references?.[1].imageBase64, SAMPLE_PNG_BASE64);
      assert.equal(userMsgs[1].text, "");
      assert.equal(userMsgs[1].references?.[0].imageBase64, SAMPLE_PNG_BASE64);

      // 5. History listing shows clean preview (no raw ⟦ref: markers or [Attached References] wrapper)
      const listRes = await kernel.app.request("/api/pi/sessions");
      const listData = (await listRes.json()) as {
        sessions: Array<{ id: string; name: string; preview: string; messageCount: number }>;
      };
      const found = listData.sessions.find((s) => s.id === sessionId);
      assert.ok(found);
      assert.ok(found.preview.startsWith("Please compare"));
      assert.equal(found.preview.includes("⟦ref:"), false);
      assert.equal(found.preview.includes("[Attached References]"), false);

      // 6. Rename & delete endpoints
      const renameRes = await kernel.app.request(
        `/api/pi/sessions/${encodeURIComponent(sessionId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Figure 1 Discussion" }),
        },
      );
      assert.equal(renameRes.status, 200);
      const renamed = (await renameRes.json()) as { session: { name: string } };
      assert.equal(renamed.session.name, "Figure 1 Discussion");

      const delRes = await kernel.app.request(
        `/api/pi/sessions/${encodeURIComponent(sessionId)}`,
        { method: "DELETE" },
      );
      assert.equal(delRes.status, 200);
      const afterDelList = (await (await kernel.app.request("/api/pi/sessions")).json()) as {
        sessions: Array<{ id: string }>;
      };
      assert.equal(
        afterDelList.sessions.some((s) => s.id === sessionId),
        false,
      );

      // 7. Box-select annotation image asset lifecycle
      const annRes = await kernel.app.request(
        "/api/p/literature-hub/papers/workspace-main/annotations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            page: 1,
            kind: "region",
            rects: [{ x: 10, y: 20, width: 100, height: 80 }],
            note: "Boxed architecture diagram",
            color: "blue",
            imageBase64: SAMPLE_PNG_BASE64,
          }),
        },
      );
      assert.equal(annRes.status, 201);
      const annData = (await annRes.json()) as {
        annotation: { id: string; imageAsset?: string };
      };
      assert.ok(annData.annotation.imageAsset);
      const assetPath = path.join(
        ws,
        ".paperpi",
        "annotation-assets",
        annData.annotation.imageAsset!,
      );
      assert.equal(fs.existsSync(assetPath), true);

      const getAssetRes = await kernel.app.request(
        `/api/p/literature-hub/annotation-assets/${encodeURIComponent(annData.annotation.imageAsset!)}`,
      );
      assert.equal(getAssetRes.status, 200);
      assert.equal(getAssetRes.headers.get("content-type"), "image/png");

      const traversalRes = await kernel.app.request(
        "/api/p/literature-hub/annotation-assets/..%2Fannotations.json",
      );
      assert.equal(traversalRes.status, 404);

      const delAnnRes = await kernel.app.request(
        `/api/p/literature-hub/papers/workspace-main/annotations/${encodeURIComponent(annData.annotation.id)}`,
        { method: "DELETE" },
      );
      assert.equal(delAnnRes.status, 200);
      assert.equal(fs.existsSync(assetPath), false);

      // 8. Team Hub route permission mapping for PATCH/DELETE /api/pi/sessions/*
      assert.equal(
        resolveRoutePermission("PATCH", "/api/pi/sessions/abc").permission,
        "ask.pi",
      );
      assert.equal(
        resolveRoutePermission("DELETE", "/api/pi/sessions/abc").permission,
        "ask.pi",
      );
    } finally {
      await kernel.shutdown();
    }
  });
});
