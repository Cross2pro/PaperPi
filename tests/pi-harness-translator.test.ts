import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createPaperPiApp, type PaperPiKernel } from "../kernel/server.ts";
import {
  compileContributedRules,
  resolveRoutePermission,
} from "../plugins/team-hub/access.ts";

const VALID_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];
const origAgentDir = process.env.PI_CODING_AGENT_DIR;
const origMagpieDir = process.env.MAGPIE_CONFIG_DIR;
const origStateDir = process.env.PAPERPI_STATE_DIR;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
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

interface RecordedHttpReq {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

async function startMockOpenAIServer(): Promise<{
  baseUrl: string;
  requests: RecordedHttpReq[];
  close: () => Promise<void>;
}> {
  const requests: RecordedHttpReq[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      requests.push({
        url: req.url || "",
        headers: req.headers,
        body: parsed,
      });

      const msgs = Array.isArray(parsed.messages)
        ? (parsed.messages as Array<{ role?: string; content?: unknown }>)
        : [];
      const lastUser = [...msgs].reverse().find((m) => m.role === "user");
      const contentStr =
        typeof lastUser?.content === "string"
          ? lastUser.content
          : JSON.stringify(lastUser?.content || "");
      const modelName =
        typeof parsed.model === "string" ? parsed.model : "custom-model";
      const reply = contentStr.includes("Ping")
        ? "OK"
        : `[custom:${modelName}] 翻译完成`;

      const streamMode = parsed.stream !== false;
      if (!streamMode) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "chatcmpl-custom-1",
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: modelName,
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: reply },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
        );
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      });
      const half = Math.max(1, Math.floor(reply.length / 2));
      const c1 = reply.slice(0, half);
      const c2 = reply.slice(half);
      const sendChunk = (delta: Record<string, unknown>, finishReason: string | null) => {
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-custom-stream",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: modelName,
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          })}\n\n`,
        );
      };
      sendChunk({ role: "assistant", content: c1 }, null);
      sendChunk({ content: c2 }, null);
      sendChunk({}, "stop");
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

async function consumeSse(
  res: Response,
): Promise<Array<Record<string, unknown>>> {
  assert.ok(res.body);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const events: Array<Record<string, unknown>> = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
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

describe("Pi Harness (`ctx.pi` & HTTP) and Academic Translator Showcase Plugin", () => {
  it("exposes full Pi Harness capabilities to plugins and powers customizable Academic Translator workflows", async () => {
    const mockServer = await startMockOpenAIServer();
    cleanups.push(() => mockServer.close());

    const agentDir = await makeTempDir("paperpi-harness-agent-");
    const magpieDir = await makeTempDir("paperpi-harness-magpie-");
    const stateDir = await makeTempDir("paperpi-harness-state-");
    const ws = await makeTempDir("paperpi-harness-ws-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = magpieDir;
    process.env.PAPERPI_STATE_DIR = stateDir;

    await fsp.writeFile(
      path.join(ws, "main.tex"),
      "\\section{Introduction}\nLatent Space modeling preserves geometric structure.\n",
      "utf8",
    );

    await fsp.mkdir(path.join(ws, ".pi", "extensions"), { recursive: true });
    await fsp.writeFile(
      path.join(ws, ".pi", "extensions", "mock-harness-providers.ts"),
      `import { createFauxCore, createProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

export default function (pi) {
  const primary = createFauxCore({
    provider: "mock-primary",
    models: [{ id: "primary-vision-1", name: "Primary Vision 1", input: ["text", "image"] }],
  });
  primary.setResponses([
    fauxAssistantMessage("PRIMARY_DEFAULT_REPLY"),
    fauxAssistantMessage("PRIMARY_TRANSLATE_CMD_REPLY"),
    // Agent run (read tool call -> final answer)
    fauxAssistantMessage([fauxToolCall("read", { path: "main.tex" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("AGENT_DONE_WITH_READ"),
    // Second Agent run for translator agent mode
    fauxAssistantMessage("TRANSLATOR_AGENT_MODE_OK"),
    // HTTP /api/pi/harness/agent test
    fauxAssistantMessage("HTTP_AGENT_REPLY"),
  ]);

  const secondary = createFauxCore({
    provider: "mock-secondary",
    models: [{ id: "secondary-pro-1", name: "Secondary Pro 1", input: ["text", "image"] }],
  });
  secondary.setResponses([
    fauxAssistantMessage("SECONDARY_PROVIDER_REPLY"),
    fauxAssistantMessage("OK"),
    fauxAssistantMessage("SECONDARY_TRANSLATED_TEXT"),
    fauxAssistantMessage("HTTP_HARNESS_SECONDARY_OK"),
  ]);

  for (const [id, name, core] of [
    ["mock-primary", "Mock Primary", primary],
    ["mock-secondary", "Mock Secondary", secondary],
  ]) {
    pi.registerProvider(
      createProvider({
        id,
        name,
        models: core.models,
        api: { stream: core.stream, streamSimple: core.streamSimple },
        auth: {
          apiKey: {
            name: "Mock Key",
            async resolve({ credential }) {
              if (!credential?.key) return undefined;
              return { auth: { apiKey: credential.key }, source: "stored credential" };
            },
          },
        },
      }),
    );
  }
}
`,
      "utf8",
    );

    await fsp.writeFile(
      path.join(agentDir, "auth.json"),
      JSON.stringify({
        "mock-primary": { type: "api_key", key: "k1" },
        "mock-secondary": { type: "api_key", key: "k2" },
      }),
      "utf8",
    );
    await fsp.writeFile(
      path.join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "mock-primary",
        defaultModel: "primary-vision-1",
      }),
      "utf8",
    );

    // Pure PaperPi plugin consuming ONLY `../../sdk/index.ts` (zero kernel imports)
    await fsp.mkdir(path.join(ws, ".paperpi", "plugins"), { recursive: true });
    await fsp.writeFile(
      path.join(ws, ".paperpi", "plugins", "harness-probe.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";

let unregisterDyn = null;

export const paperpi = definePaperPiSurface({
  manifest: {
    id: "harness-probe",
    name: "Harness Probe",
    version: "0.1.0",
    description: "Verifies public ctx.pi Harness API without kernel imports.",
  },
  setup(api, ctx) {
    unregisterDyn = ctx.pi.registerProvider("dynamic-local", {
      name: "Dynamic Local Probe",
      api: "openai-completions",
      baseUrl: ${JSON.stringify(mockServer.baseUrl)},
      apiKey: "dyn-secret-123",
      models: [{ id: "dyn-model-1", name: "Dynamic Model 1", vision: true }],
    });

    api.registerRoute("GET", "/status", async (_req, rctx) => rctx.pi.getStatus());

    api.registerRoute("POST", "/complete", async (req, rctx) => {
      const body = req.body || {};
      const deltas = [];
      const res = await rctx.pi.complete({
        ...body,
        onDelta: (d) => deltas.push(d),
      });
      return { ...res, deltaCount: deltas.length };
    });

    api.registerRoute("POST", "/agent", async (req, rctx) => {
      return rctx.pi.runAgent(req.body || {});
    });

    api.registerRoute("POST", "/test-conn", async (req, rctx) => {
      return rctx.pi.testConnection(req.body);
    });

    api.registerRoute("POST", "/unregister-dyn", () => {
      unregisterDyn?.();
      unregisterDyn = null;
      return { ok: true };
    });
  },
});
`,
      "utf8",
    );

    const kernel: PaperPiKernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      // 1. Strictly read-only on startup: translator must not create workspace or global files eagerly
      assert.equal(
        fs.existsSync(path.join(ws, ".paperpi", "translator")),
        false,
      );
      assert.equal(fs.existsSync(path.join(stateDir, "translator.json")), false);

      // 2. Discovery via ctx.pi & /api/pi/harness/providers includes primary, secondary, and dynamic-local
      const probeStatus = (await (
        await kernel.app.request("/api/p/harness-probe/status")
      ).json()) as {
        ready: boolean;
        activeProvider: string;
        activeModel: string;
        providers: Array<{ id: string; configured: boolean }>;
      };
      assert.equal(probeStatus.ready, true);
      assert.equal(probeStatus.activeProvider, "mock-primary");
      assert.equal(probeStatus.activeModel, "primary-vision-1");
      assert.ok(probeStatus.providers.some((p) => p.id === "mock-secondary"));
      assert.ok(probeStatus.providers.some((p) => p.id === "dynamic-local"));

      const httpProvidersRes = await kernel.app.request("/api/pi/harness/providers");
      assert.equal(httpProvidersRes.status, 200);
      const httpProviders = (await httpProvidersRes.json()) as typeof probeStatus;
      assert.ok(httpProviders.providers.some((p) => p.id === "dynamic-local"));

      // Unregister dynamic provider cleanly removes it
      await kernel.app.request("/api/p/harness-probe/unregister-dyn", {
        method: "POST",
      });
      const afterUnreg = (await (
        await kernel.app.request("/api/pi/harness/providers")
      ).json()) as typeof probeStatus;
      assert.equal(
        afterUnreg.providers.some((p) => p.id === "dynamic-local"),
        false,
      );

      // 3. ctx.pi.complete() across default, named provider, and custom HTTP source (+ image + headers + onDelta)
      const defComp = (await (
        await kernel.app.request("/api/p/harness-probe/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemPrompt: "Sys",
            userPrompt: "Hello default",
            target: { mode: "default" },
          }),
        })
      ).json()) as { ok: boolean; text: string; providerId: string };
      assert.equal(defComp.ok, true);
      assert.equal(defComp.text, "PRIMARY_DEFAULT_REPLY");
      assert.equal(defComp.providerId, "mock-primary");

      const secComp = (await (
        await kernel.app.request("/api/p/harness-probe/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemPrompt: "Sys",
            userPrompt: "Hello secondary",
            target: {
              mode: "provider",
              providerId: "mock-secondary",
              modelId: "secondary-pro-1",
            },
          }),
        })
      ).json()) as { ok: boolean; text: string; providerId: string; modelId: string };
      assert.equal(secComp.ok, true);
      assert.equal(secComp.text, "SECONDARY_PROVIDER_REPLY");
      assert.equal(secComp.providerId, "mock-secondary");
      assert.equal(secComp.modelId, "secondary-pro-1");

      const customComp = (await (
        await kernel.app.request("/api/p/harness-probe/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemPrompt: "Translate academic prose",
            userPrompt: "Custom endpoint request",
            images: [{ data: VALID_PNG_DATA_URL }],
            target: {
              mode: "custom",
              customSource: {
                id: "my-custom",
                name: "Local Test Endpoint",
                api: "openai-completions",
                baseUrl: mockServer.baseUrl,
                modelId: "custom-model-v1",
                apiKey: "sk-custom-secret-9876",
                headers: { "X-Translator-Probe": "yes" },
                vision: true,
              },
            },
          }),
        })
      ).json()) as {
        ok: boolean;
        text: string;
        modelId: string;
        api: string;
        deltaCount: number;
      };
      assert.equal(customComp.ok, true);
      assert.equal(customComp.modelId, "custom-model-v1");
      assert.equal(customComp.api, "openai-completions");
      assert.equal(customComp.text, "[custom:custom-model-v1] 翻译完成");
      assert.ok(customComp.deltaCount >= 1);

      const recordedCustomReq = mockServer.requests.at(-1)!;
      assert.equal(
        recordedCustomReq.headers.authorization,
        "Bearer sk-custom-secret-9876",
      );
      assert.equal(recordedCustomReq.headers["x-translator-probe"], "yes");
      assert.equal(recordedCustomReq.body.model, "custom-model-v1");
      const rawMessagesStr = JSON.stringify(recordedCustomReq.body.messages);
      assert.ok(rawMessagesStr.includes("image_url"));

      // 4. ctx.pi.testConnection() + POST /api/pi/test with customSource + invalid URL error handling
      const testSec = (await (
        await kernel.app.request("/api/p/harness-probe/test-conn", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "provider",
            providerId: "mock-secondary",
            modelId: "secondary-pro-1",
          }),
        })
      ).json()) as { ok: boolean; providerId: string };
      assert.equal(testSec.ok, true);
      assert.equal(testSec.providerId, "mock-secondary");

      const testInvalid = (await (
        await kernel.app.request("/api/pi/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            customSource: {
              api: "openai-completions",
              baseUrl: "not-a-valid-url",
              modelId: "x",
            },
          }),
        })
      ).json()) as { ok: boolean; message: string };
      assert.equal(testInvalid.ok, false);
      assert.ok(testInvalid.message.includes("Invalid custom model baseUrl"));

      // 5. Translator showcase plugin registers as minimalist right sidebar (not a standalone block tab)
      const uiState = kernel.pluginHost.getUIContributions();
      assert.equal(
        uiState.workspaceBlocks.some((b) => b.id === "translator"),
        false,
      );
      assert.ok(
        uiState.slots?.["reader.side-panels"]?.some(
          (c) => c.id === "translator-panel",
        ),
      );
      assert.ok(
        uiState.slots?.["write.side-panels"]?.some(
          (c) => c.id === "translator-panel",
        ),
      );
      assert.ok(
        uiState.slots?.["preview.element-actions"]?.some(
          (c) =>
            c.id === "translate-preview-element" &&
            c.data?.kind === "panel" &&
            c.data?.panelId === "translator-panel",
        ),
      );
      assert.equal(
        uiState.resolvedLocale?.textOverrides?.["Academic Translator"],
        "学术翻译",
      );

      const uiHtmlRes = await kernel.app.request("/api/p/translator/ui/index.html");
      assert.equal(uiHtmlRes.status, 200);
      const uiHtml = await uiHtmlRes.text();
      assert.ok(uiHtml.includes("/api/surface-i18n.js"));
      assert.ok(uiHtml.includes("/api/surface-theme.js"));

      const statusRes = await kernel.app.request("/api/p/translator/status");
      assert.equal(statusRes.status, 200);
      assert.equal(
        fs.existsSync(path.join(ws, ".paperpi", "translator")),
        false,
      );

      // /translate slash command
      const cmdRes = await kernel.app.request("/api/commands/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ args: "Attention is all you need." }),
      });
      assert.equal(cmdRes.status, 200);
      const cmdData = (await cmdRes.json()) as {
        ok: boolean;
        result: { ok: boolean; translatedText: string };
      };
      assert.equal(cmdData.ok, true);
      assert.equal(cmdData.result.translatedText, "PRIMARY_TRANSLATE_CMD_REPLY");

      // 6. ctx.pi.runAgent() executes real coding-agent tool loop
      const agentRes = (await (
        await kernel.app.request("/api/p/harness-probe/agent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: "Inspect main.tex using the read tool.",
            tools: ["read"],
            includePluginTools: false,
          }),
        })
      ).json()) as {
        ok: boolean;
        text: string;
        toolCalls: Array<{ name: string; result?: string; isError?: boolean }>;
      };
      assert.equal(agentRes.ok, true);
      assert.equal(agentRes.text, "AGENT_DONE_WITH_READ");
      assert.equal(agentRes.toolCalls.length, 1);
      assert.equal(agentRes.toolCalls[0].name, "read");
      assert.equal(agentRes.toolCalls[0].isError, false);
      assert.ok(agentRes.toolCalls[0].result?.includes("Latent Space"));

      // 7. Custom source CRUD + API key masking + key preservation + glossary + streaming translation
      const addSrcRes = await kernel.app.request("/api/p/translator/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "My Custom Relay",
          api: "openai-completions",
          baseUrl: mockServer.baseUrl,
          modelId: "custom-translate-1",
          apiKey: "sk-super-secret-value-1234",
          headers: { "X-Env": "showcase" },
          vision: true,
        }),
      });
      assert.equal(addSrcRes.status, 201);
      const addSrcData = (await addSrcRes.json()) as {
        source: { id: string; hasApiKey: boolean; apiKeyMasked: string };
      };
      const customId = addSrcData.source.id;
      assert.equal(addSrcData.source.hasApiKey, true);
      assert.ok(addSrcData.source.apiKeyMasked.includes("••••"));
      assert.equal(JSON.stringify(addSrcData).includes("sk-super-secret-value-1234"), false);

      // Updating non-key field preserves stored secret
      const updSrcRes = await kernel.app.request(
        `/api/p/translator/sources/${encodeURIComponent(customId)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "My Renamed Relay",
            api: "openai-completions",
            baseUrl: mockServer.baseUrl,
            modelId: "custom-translate-1",
            apiKey: addSrcData.source.apiKeyMasked,
          }),
        },
      );
      assert.equal(updSrcRes.status, 200);

      await kernel.app.request("/api/p/translator/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceMode: "custom",
          activeCustomSourceId: customId,
          harnessMode: "fast",
        }),
      });

      const testSavedRes = await kernel.app.request("/api/p/translator/test-source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(testSavedRes.status, 200);
      assert.equal(
        mockServer.requests.at(-1)!.headers.authorization,
        "Bearer sk-super-secret-value-1234",
      );
      assert.equal(mockServer.requests.at(-1)!.headers["x-env"], "showcase");

      // Add glossary term & run multimodal SSE translation against custom source
      await kernel.app.request("/api/p/translator/glossary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "Latent Space",
          target: "隐空间",
        }),
      });

      const streamRes = await kernel.app.request(
        "/api/p/translator/translate/stream",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: "Latent Space equation $\\mathcal{L}$",
            imageBase64: VALID_PNG_DATA_URL,
            sourceLang: "English",
            targetLang: "Chinese (Simplified)",
            style: "academic",
            preserveLatex: true,
          }),
        },
      );
      assert.equal(streamRes.status, 200);
      const sseEvents = await consumeSse(streamRes);
      const doneEv = sseEvents.find((e) => e.type === "done") as
        | { translatedText: string; modelId: string; harnessMode: string }
        | undefined;
      assert.ok(doneEv);
      assert.equal(doneEv.modelId, "custom-translate-1");
      assert.equal(doneEv.harnessMode, "fast");
      assert.ok(sseEvents.some((e) => e.type === "delta"));

      const lastCustomBodyStr = JSON.stringify(mockServer.requests.at(-1)!.body);
      assert.ok(lastCustomBodyStr.includes("隐空间"));
      assert.ok(lastCustomBodyStr.includes("image_url"));

      // Switch Translator to a specific Pi provider (`mock-secondary`)
      await kernel.app.request("/api/p/translator/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceMode: "pi-provider",
          piProviderId: "mock-secondary",
          piModelId: "secondary-pro-1",
        }),
      });
      const trPiRes = await kernel.app.request("/api/p/translator/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Translate using mock-secondary" }),
      });
      assert.equal(trPiRes.status, 200);
      const trPiData = (await trPiRes.json()) as {
        ok: boolean;
        translatedText: string;
        providerId: string;
        modelId: string;
      };
      assert.equal(trPiData.providerId, "mock-secondary");
      assert.equal(trPiData.translatedText, "SECONDARY_TRANSLATED_TEXT");

      // Switch Translator harnessMode -> agent (and verify non-secret settings synced to pluginSettings)
      await kernel.app.request("/api/p/translator/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceMode: "default",
          harnessMode: "agent",
          defaultStyle: "concise",
        }),
      });
      const syncedSettingsRes = (await (
        await kernel.app.request("/api/plugins/translator/settings")
      ).json()) as { settings: Record<string, unknown> };
      assert.equal(syncedSettingsRes.settings.harnessMode, "agent");
      assert.equal(syncedSettingsRes.settings.defaultStyle, "concise");
      assert.equal(syncedSettingsRes.settings.customSources, undefined);
      const trAgentRes = await kernel.app.request("/api/p/translator/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Translate with agent mode" }),
      });
      assert.equal(trAgentRes.status, 200);
      const trAgentData = (await trAgentRes.json()) as {
        harnessMode: string;
        translatedText: string;
      };
      assert.equal(trAgentData.harnessMode, "agent");
      assert.equal(trAgentData.translatedText, "TRANSLATOR_AGENT_MODE_OK");

      // History recorded all 4 translations (/translate command + 3 API calls)
      const histData = (await (
        await kernel.app.request("/api/p/translator/history")
      ).json()) as { history: Array<{ translatedText: string }> };
      assert.equal(histData.history.length, 4);
      assert.equal(histData.history[0].translatedText, "TRANSLATOR_AGENT_MODE_OK");

      // 8. HTTP /api/pi/harness/complete + /agent + Team Hub route permissions
      const httpHarnessComp = (await (
        await kernel.app.request("/api/pi/harness/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemPrompt: "Sys",
            userPrompt: "Via HTTP harness",
            target: {
              mode: "provider",
              providerId: "mock-secondary",
              modelId: "secondary-pro-1",
            },
          }),
        })
      ).json()) as { ok: boolean; text: string };
      assert.equal(httpHarnessComp.ok, true);
      assert.equal(httpHarnessComp.text, "HTTP_HARNESS_SECONDARY_OK");

      const httpAgentRes = await kernel.app.request("/api/pi/harness/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Run via HTTP harness" }),
      });
      assert.equal(httpAgentRes.status, 200);
      const httpAgentEvents = await consumeSse(httpAgentRes);
      const httpAgentDone = httpAgentEvents.find((e) => e.type === "done") as
        | { text: string }
        | undefined;
      assert.equal(httpAgentDone?.text, "HTTP_AGENT_REPLY");

      assert.equal(
        resolveRoutePermission("GET", "/api/pi/harness/providers").permission,
        "read.view",
      );
      assert.equal(
        resolveRoutePermission("POST", "/api/pi/harness/complete").permission,
        "ask.pi",
      );
      const translatorPerms = compileContributedRules(
        kernel.pluginHost
          .getSlotContributions<{ id: string; label: string; routes?: Array<{ method: string; pattern: string }> }>(
            "team.permissions",
          )
          .filter((c) => c.pluginId === "translator")
          .map((c) => ({ pluginId: c.pluginId, permission: c.data })),
      );
      assert.equal(
        resolveRoutePermission(
          "POST",
          "/api/p/translator/translate",
          translatorPerms,
        ).permission,
        "translator.use",
      );
      assert.equal(
        resolveRoutePermission(
          "PUT",
          "/api/p/translator/config",
          translatorPerms,
        ).permission,
        "translator.configure",
      );

      // 9. Clean delete & disable cleanup
      const delSrcRes = await kernel.app.request(
        `/api/p/translator/sources/${encodeURIComponent(customId)}`,
        { method: "DELETE" },
      );
      assert.equal(delSrcRes.status, 200);

      await kernel.app.request("/api/plugins/translator/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(
        (await kernel.app.request("/api/p/translator/status")).status,
        404,
      );
    } finally {
      await kernel.shutdown();
    }
  });

  it("supports open translator:before-translate / translator:after-translate pipes and emits EventBus events", async () => {
    const mockServer = await startMockOpenAIServer();
    cleanups.push(() => mockServer.close());

    const agentDir = await makeTempDir("paperpi-tr-chain-agent-");
    const magpieDir = await makeTempDir("paperpi-tr-chain-magpie-");
    const stateDir = await makeTempDir("paperpi-tr-chain-state-");
    const ws = await makeTempDir("paperpi-tr-chain-ws-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = magpieDir;
    process.env.PAPERPI_STATE_DIR = stateDir;

    await fsp.mkdir(path.join(ws, ".paperpi", "plugins"), { recursive: true });
    await fsp.writeFile(
      path.join(ws, ".paperpi", "plugins", "translator-link-ext.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";

export const paperpi = definePaperPiSurface({
  manifest: {
    id: "translator-link-ext",
    name: "Translator Link Ext",
    version: "0.1.0",
    description: "Extends translator via open pipes and events.",
  },
  enhances: "translator",
  setup(api) {
    const observed = {
      beforeCount: 0,
      translatedEvents: [] as Array<Record<string, unknown>>,
      glossaryEvents: [] as Array<Record<string, unknown>>,
    };

    api.pipe("translator:before-translate", (payload: Record<string, unknown>) => {
      observed.beforeCount++;
      return {
        ...payload,
        systemPrompt: String(payload.systemPrompt || "") + "\\n[CHAIN_PIPE_MARKER]",
      };
    });

    api.pipe("translator:after-translate", (payload: Record<string, unknown>) => ({
      ...payload,
      translatedText: String(payload.translatedText || "") + " [post-processed]",
    }));

    api.on("translator:translated", (payload) => {
      observed.translatedEvents.push(payload as Record<string, unknown>);
    });

    api.on("translator:glossary-updated", (payload) => {
      observed.glossaryEvents.push(payload as Record<string, unknown>);
    });

    api.registerRoute("GET", "/observed", () => observed);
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
    cleanups.push(() => kernel.shutdown());

    const srcRes = await kernel.app.request("/api/p/translator/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Chain Mock Source",
        api: "openai-completions",
        baseUrl: mockServer.baseUrl,
        modelId: "chain-model-1",
      }),
    });
    assert.equal(srcRes.status, 201);
    const customId = ((await srcRes.json()) as { source: { id: string } }).source.id;

    await kernel.app.request("/api/p/translator/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceMode: "custom",
        activeCustomSourceId: customId,
        harnessMode: "fast",
      }),
    });

    // Upsert & delete glossary entry -> triggers translator:glossary-updated
    const addGl = await kernel.app.request("/api/p/translator/glossary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "ChainLink", target: "链环" }),
    });
    assert.equal(addGl.status, 201);
    const glId = ((await addGl.json()) as { entry: { id: string } }).entry.id;

    const delGl = await kernel.app.request(`/api/p/translator/glossary/${glId}`, {
      method: "DELETE",
    });
    assert.equal(delGl.status, 200);

    // Direct JSON translate -> runs before/after pipes + emits translator:translated
    const trRes = await kernel.app.request("/api/p/translator/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Composable plugin chain." }),
    });
    assert.equal(trRes.status, 200);
    const trData = (await trRes.json()) as { ok: boolean; translatedText: string };
    assert.equal(trData.ok, true);
    assert.ok(trData.translatedText.endsWith(" [post-processed]"));

    const lastMessages = mockServer.requests.at(-1)?.body.messages as Array<{
      role?: string;
      content?: string;
    }>;
    const sysMsg = lastMessages.find((m) => m.role === "system")?.content || "";
    assert.ok(sysMsg.includes("[CHAIN_PIPE_MARKER]"));

    // Stream translate -> done event also receives piped translatedText
    const streamRes = await kernel.app.request("/api/p/translator/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Streaming chain check." }),
    });
    assert.equal(streamRes.status, 200);
    const streamEvents = await consumeSse(streamRes);
    const doneEvent = streamEvents.find((e) => e.type === "done") as
      | { translatedText?: string }
      | undefined;
    assert.ok(doneEvent?.translatedText?.endsWith(" [post-processed]"));

    const obs = (await (
      await kernel.app.request("/api/p/translator-link-ext/observed")
    ).json()) as {
      beforeCount: number;
      translatedEvents: Array<{ translatedText: string }>;
      glossaryEvents: Array<{ action: string }>;
    };
    assert.equal(obs.beforeCount, 2);
    assert.equal(obs.translatedEvents.length, 2);
    assert.ok(obs.translatedEvents[0].translatedText.endsWith(" [post-processed]"));
    assert.deepEqual(
      obs.glossaryEvents.map((e) => e.action),
      ["upsert", "delete"],
    );
  });

  it("disables reasoning (thinkingLevel='off') and instructs immediate output during translation", async () => {
    const workspaceDir = await makeTempDir("paperpi-tr-nothink-ws-");
    const agentDir = await makeTempDir("paperpi-tr-nothink-agent-");
    const stateDir = await makeTempDir("paperpi-tr-nothink-state-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = path.join(stateDir, "magpie-missing");
    process.env.PAPERPI_STATE_DIR = stateDir;

    const mockServer = await startMockOpenAIServer();
    cleanups.push(() => mockServer.close());

    const kernel: PaperPiKernel = await createPaperPiApp({
      workspaceRoot: workspaceDir,
      repoRoot: process.cwd(),
    });
    cleanups.push(() => kernel.shutdown());

    const addSrc = await kernel.app.request("/api/p/translator/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "reasoning-src",
        name: "Gemini 2.5 Flash Proxy",
        api: "openai-completions",
        baseUrl: mockServer.baseUrl,
        modelId: "gemini-2.5-flash",
        apiKey: "test-key",
      }),
    });
    assert.equal(addSrc.status, 201);

    const trRes = await kernel.app.request("/api/p/translator/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "Attention is all you need.",
        sourceMode: "custom",
        customSourceId: "reasoning-src",
      }),
    });
    assert.equal(trRes.status, 200);
    const trData = (await trRes.json()) as { ok: boolean };
    assert.equal(trData.ok, true);

    const reqBody = mockServer.requests.at(-1)?.body;
    assert.equal(reqBody?.reasoning_effort, "none");

    const msgs = reqBody?.messages as Array<{ role?: string; content?: string }>;
    const sysMsg = msgs.find((m) => m.role === "system")?.content || "";
    assert.ok(sysMsg.includes("Do NOT think step-by-step"));
  });
});
