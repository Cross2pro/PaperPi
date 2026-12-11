import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createPaperPiApp, type PaperPiKernel } from "../kernel/server.ts";
import type { PiLoginEvent } from "../kernel/pi-runtime.ts";
import {
  configurePaperPiHttpProxy,
  parseMacScutilProxy,
  resolveEffectiveProxy,
} from "../kernel/http-proxy.ts";

const tempDirs: string[] = [];
const origAgentDir = process.env.PI_CODING_AGENT_DIR;
const origMagpieDir = process.env.MAGPIE_CONFIG_DIR;
const origStateDir = process.env.PAPERPI_STATE_DIR;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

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

describe("Native Pi Provider Reuse & Magpie Pi Extension LEGO Block", () => {
  it("reuses Pi's native ~/.pi/agent/{settings,auth,models}.json directly and updates them cleanly", async () => {
    const agentDir = await makeTempDir("paperpi-pi-agent-");
    const magpieDir = await makeTempDir("paperpi-empty-magpie-");
    const stateDir = await makeTempDir("paperpi-state-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = magpieDir;
    process.env.PAPERPI_STATE_DIR = stateDir;

    // Seed native Pi configuration directly in PI_CODING_AGENT_DIR
    await fsp.writeFile(
      path.join(agentDir, "auth.json"),
      JSON.stringify(
        {
          anthropic: { type: "api_key", key: "sk-ant-native-secret-123456" },
        },
        null,
        2,
      ),
      "utf8",
    );
    await fsp.writeFile(
      path.join(agentDir, "models.json"),
      JSON.stringify(
        {
          providers: {
            "custom-lab": {
              baseUrl: "https://lab.example.com/v1",
              api: "openai-completions",
              apiKey: "sk-lab-native-key-999999",
              models: [{ id: "lab-reasoner-70b", name: "Lab Reasoner 70B" }],
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    await fsp.writeFile(
      path.join(agentDir, "settings.json"),
      JSON.stringify(
        {
          defaultProvider: "custom-lab",
          defaultModel: "lab-reasoner-70b",
        },
        null,
        2,
      ),
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      watch: false,
    });

    try {
      const statusRes = await kernel.app.request("/api/pi/status");
      assert.equal(statusRes.status, 200);
      const rawText = await statusRes.text();
      assert.equal(rawText.includes("sk-ant-native-secret-123456"), false);
      assert.equal(rawText.includes("sk-lab-native-key-999999"), false);

      const status = JSON.parse(rawText) as {
        ready: boolean;
        agentDir: string;
        activeProvider: string;
        activeModel: string;
        baseUrl: string;
        providers: Array<{ id: string; hasKey: boolean; baseUrl?: string }>;
      };

      assert.equal(status.agentDir, agentDir);
      assert.equal(status.activeProvider, "custom-lab");
      assert.equal(status.activeModel, "lab-reasoner-70b");
      assert.equal(status.baseUrl, "https://lab.example.com/v1");
      assert.equal(status.ready, true);

      const customProv = status.providers.find((p) => p.id === "custom-lab");
      assert.ok(customProv);
      assert.equal(customProv.hasKey, true);

      const anthProv = status.providers.find((p) => p.id === "anthropic");
      assert.ok(anthProv);
      assert.equal(anthProv.hasKey, true);

      // Update default provider/model, auth key, and rewriteModel via unified /api/pi/settings
      const updateRes = await kernel.app.request("/api/pi/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "openai",
          model: "gpt-4o",
          rewriteModel: "gpt-4o-mini",
          apiKeys: {
            openai: "sk-openai-updated-7777",
          },
        }),
      });
      assert.equal(updateRes.status, 200);

      // Also test PUT /api/config alias updating baseUrl override cleanly
      const aliasRes = await kernel.app.request("/api/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "openai",
          model: "gpt-4o",
          baseUrl: "https://proxy.example.com/v1",
        }),
      });
      assert.equal(aliasRes.status, 200);

      // Verify updates were written straight to Pi's native ~/.pi/agent/* files
      const settingsJson = JSON.parse(
        await fsp.readFile(path.join(agentDir, "settings.json"), "utf8"),
      ) as { defaultProvider?: string; defaultModel?: string };
      assert.equal(settingsJson.defaultProvider, "openai");
      assert.equal(settingsJson.defaultModel, "gpt-4o");

      const authJson = JSON.parse(
        await fsp.readFile(path.join(agentDir, "auth.json"), "utf8"),
      ) as Record<string, { type?: string; key?: string }>;
      assert.equal(authJson.openai?.key, "sk-openai-updated-7777");
      assert.equal(authJson.anthropic?.key, "sk-ant-native-secret-123456");

      const modelsJson = JSON.parse(
        await fsp.readFile(path.join(agentDir, "models.json"), "utf8"),
      ) as { providers?: Record<string, { baseUrl?: string }> };
      assert.equal(modelsJson.providers?.openai?.baseUrl, "https://proxy.example.com/v1");

      const afterRes = await kernel.app.request("/api/pi/status");
      assert.equal(afterRes.status, 200);
      const afterText = await afterRes.text();
      assert.equal(afterText.includes("sk-openai-updated-7777"), false);
      const afterStatus = JSON.parse(afterText) as {
        activeProvider: string;
        activeModel: string;
        rewriteModel: string;
        providers: Array<{ id: string; hasKey: boolean }>;
      };
      assert.equal(afterStatus.activeProvider, "openai");
      assert.equal(afterStatus.activeModel, "gpt-4o");
      assert.equal(afterStatus.rewriteModel, "gpt-4o-mini");
      assert.equal(
        afterStatus.providers.find((p) => p.id === "openai")?.hasKey,
        true,
      );

      // Verify PaperPi did not create duplicate provider/key fields in ~/.paperpi/state.json
      if (fs.existsSync(path.join(stateDir, "state.json"))) {
        const stateRaw = await fsp.readFile(path.join(stateDir, "state.json"), "utf8");
        assert.equal(stateRaw.includes("sk-openai-updated-7777"), false);
        assert.equal(stateRaw.includes("apiKeys"), false);
      }
    } finally {
      await kernel.shutdown();
    }
  });

  it("bridges Magpie via pure Pi extension (pi.registerProvider), escapes special-char keys, and uninstalls cleanly on toggle off", async () => {
    const agentDir = await makeTempDir("paperpi-pi-agent-magpie-");
    const magpieDir = await makeTempDir("paperpi-magpie-cfg-");
    const stateDir = await makeTempDir("paperpi-state-magpie-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = magpieDir;
    process.env.PAPERPI_STATE_DIR = stateDir;

    const specialSecret = "!sk-$HOME-magpie-secret";
    await fsp.writeFile(
      path.join(magpieDir, "providers.json"),
      JSON.stringify(
        {
          providers: [
            {
              id: "claude-relay",
              name: "Claude Relay",
              preset: "anthropic",
              key: specialSecret,
              anthropic: "https://relay.example.com/anthropic",
              models: ["claude-sonnet-4-6"],
            },
            {
              id: "disabled-relay",
              name: "Disabled Relay",
              preset: "openai",
              key: "sk-disabled-should-not-appear",
              chat: "https://disabled.example.com/v1/chat/completions",
              off: true,
              models: ["gpt-4o"],
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );
    await fsp.writeFile(
      path.join(magpieDir, "gateway.json"),
      JSON.stringify({ addr: "127.0.0.1:4199" }),
      "utf8",
    );
    await fsp.writeFile(
      path.join(magpieDir, "plugin-providers.json"),
      JSON.stringify([
        {
          id: "codex-oauth",
          name: "Codex OAuth",
          signedIn: true,
          models: [{ id: "gpt-5.4", name: "GPT-5.4", reasoning: true }],
        },
        {
          id: "unsigned-oauth",
          name: "Unsigned OAuth",
          signedIn: false,
          models: [{ id: "hidden-model" }],
        },
      ]),
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      watch: false,
    });

    try {
      // 1. Both magpie:claude-relay & magpie:gateway appear in Pi runtime, zero secrets leaked
      const statusRes = await kernel.app.request("/api/pi/status");
      assert.equal(statusRes.status, 200);
      const statusText = await statusRes.text();
      assert.equal(statusText.includes(specialSecret), false);
      assert.equal(statusText.includes("sk-disabled-should-not-appear"), false);
      const status = JSON.parse(statusText) as {
        providers: Array<{ id: string; hasKey: boolean; baseUrl?: string; models: Array<{ id: string }> }>;
      };

      const relay = status.providers.find((p) => p.id === "magpie:claude-relay");
      assert.ok(relay, "magpie:claude-relay should be registered via pi.registerProvider");
      assert.equal(relay.hasKey, true);
      assert.equal(relay.baseUrl, "https://relay.example.com/anthropic");

      const gateway = status.providers.find((p) => p.id === "magpie:gateway");
      assert.ok(gateway, "magpie:gateway should be registered from signed-in OAuth plugins");
      assert.equal(gateway.baseUrl, "http://127.0.0.1:4199/v1");
      assert.ok(gateway.models.some((m) => m.id === "codex-oauth/gpt-5.4"));
      assert.equal(
        gateway.models.some((m) => m.id.includes("unsigned-oauth")),
        false,
      );
      assert.equal(
        status.providers.some((p) => p.id === "magpie:disabled-relay"),
        false,
      );

      // 2. Verify plugin status route and Pi tool leak zero secrets
      const extStatusRes = await kernel.app.request("/api/p/magpie-providers/status");
      assert.equal(extStatusRes.status, 200);
      const extStatusText = await extStatusRes.text();
      assert.equal(extStatusText.includes(specialSecret), false);

      const toolRes = await kernel.app.request("/api/pi-tools/magpie_list_providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(toolRes.status, 200);
      const toolText = await toolRes.text();
      assert.equal(toolText.includes(specialSecret), false);

      // 3. Verify Pi ModelRuntime resolves the escaped literal secret cleanly without shell/env expansion
      const mr = await ModelRuntime.create({
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      for (const reg of kernel.pluginHost.getActivePiProviderRegistrations()) {
        mr.registerProvider(reg.name, reg.config);
      }
      const relayModel = mr.getModel("magpie:claude-relay", "claude-sonnet-4-6");
      assert.ok(relayModel);
      const auth = await mr.getAuth(relayModel);
      assert.equal(auth?.auth?.apiKey, specialSecret);

      // 4. Toggle magpie-providers OFF -> all magpie:* providers vanish from /api/pi/status
      const offRes = await kernel.app.request("/api/plugins/magpie-providers/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(offRes.status, 200);

      const statusAfterOff = (await (
        await kernel.app.request("/api/pi/status")
      ).json()) as {
        providers: Array<{ id: string }>;
      };
      assert.equal(
        statusAfterOff.providers.some((p) => p.id.startsWith("magpie:")),
        false,
      );
      assert.ok(statusAfterOff.providers.some((p) => p.id === "anthropic"));

      // Toggle back ON -> restored cleanly
      const onRes = await kernel.app.request("/api/plugins/magpie-providers/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(onRes.status, 200);
      const statusAfterOn = (await (
        await kernel.app.request("/api/pi/status")
      ).json()) as {
        providers: Array<{ id: string }>;
      };
      assert.ok(statusAfterOn.providers.some((p) => p.id === "magpie:claude-relay"));
    } finally {
      await kernel.shutdown();
    }
  });
});

async function consumeLoginSse(
  kernel: PaperPiKernel,
  sessionId: string,
  onEvent?: (ev: PiLoginEvent) => Promise<void> | void,
): Promise<{ rawText: string; events: PiLoginEvent[] }> {
  const res = await kernel.app.request(
    `/api/pi/auth/login/${encodeURIComponent(sessionId)}/events`,
  );
  assert.equal(res.status, 200);
  assert.ok(res.body);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let rawText = "";
  const events: PiLoginEvent[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    rawText += chunk;
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr) continue;
      const ev = JSON.parse(jsonStr) as PiLoginEvent;
      events.push(ev);
      if (onEvent) {
        await onEvent(ev);
      }
    }
  }

  return { rawText, events };
}

describe("Pi CLI Native Login / Logout & Full Catalog Integration", () => {
  it("exposes all built-in Pi providers and auth methods without truncation", async () => {
    const agentDir = await makeTempDir("paperpi-pi-catalog-agent-");
    const magpieDir = await makeTempDir("paperpi-pi-catalog-magpie-");
    const stateDir = await makeTempDir("paperpi-pi-catalog-state-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = magpieDir;
    process.env.PAPERPI_STATE_DIR = stateDir;

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      watch: false,
    });

    try {
      const res = await kernel.app.request("/api/pi/status");
      assert.equal(res.status, 200);
      const status = (await res.json()) as {
        providers: Array<{
          id: string;
          authMethods: {
            oauth?: { isSubscription: boolean };
            apiKey?: { interactive: boolean };
          };
          models: Array<{ id: string }>;
        }>;
      };

      assert.ok(
        status.providers.length >= 40,
        `Expected >=40 Pi providers, got ${status.providers.length}`,
      );

      const byId = new Map(status.providers.map((p) => [p.id, p]));
      assert.ok(byId.get("anthropic")?.authMethods.oauth);
      assert.equal(byId.get("anthropic")?.authMethods.apiKey?.interactive, true);
      assert.ok(byId.get("openai")?.authMethods.oauth);
      assert.ok(byId.get("openai")?.authMethods.apiKey);
      assert.equal(byId.get("openai-codex")?.authMethods.oauth?.isSubscription, true);
      assert.equal(byId.get("openai-codex")?.authMethods.apiKey, undefined);
      assert.equal(byId.get("google-ai-ultra")?.authMethods.oauth?.isSubscription, true);
      assert.ok(byId.get("github-copilot")?.authMethods.oauth);
      assert.ok(byId.get("openrouter")?.authMethods.oauth);
      assert.ok(byId.get("xai")?.authMethods.oauth);
      assert.ok(byId.get("deepseek")?.authMethods.apiKey);
      assert.ok(byId.get("amazon-bedrock")?.authMethods.apiKey);
      assert.ok(
        (byId.get("openrouter")?.models.length ?? 0) > 100,
        "Expected full un-truncated OpenRouter model list",
      );
    } finally {
      await kernel.shutdown();
    }
  });

  it("drives multi-step Pi OAuth login via HTTP/SSE, persists auth.json + settings.json without leaking secrets, supports header-only toAuth & logout", async () => {
    const agentDir = await makeTempDir("paperpi-oauth-agent-");
    const magpieDir = await makeTempDir("paperpi-oauth-magpie-");
    const stateDir = await makeTempDir("paperpi-oauth-state-");
    const ws = await makeTempDir("paperpi-oauth-ws-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = magpieDir;
    process.env.PAPERPI_STATE_DIR = stateDir;

    await fsp.mkdir(path.join(ws, ".pi", "extensions"), { recursive: true });
    await fsp.writeFile(
      path.join(ws, ".pi", "extensions", "mock-oauth.ts"),
      `import { createFauxCore, createProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";

export default function (pi) {
  const core = createFauxCore({
    provider: "mock-oauth",
    models: [{ id: "mock-pro-1", name: "Mock Pro 1", reasoning: true }],
  });
  core.setResponses([fauxAssistantMessage("OK")]);

  const provider = createProvider({
    id: "mock-oauth",
    name: "Mock OAuth Pro",
    models: core.models,
    api: {
      stream: core.stream,
      streamSimple: core.streamSimple,
    },
    auth: {
      oauth: {
        name: "Mock Subscription",
        isSubscription: true,
        loginLabel: "Sign in with Mock Pro",
        signedInLabel: "Mock Pro connected",
        async login(interaction, options) {
          if (!options?.getDeviceId || !options.getDeviceId()) {
            throw new Error("Missing getDeviceId option");
          }
          const method = await interaction.prompt({
            type: "select",
            message: "Choose sign-in mode:",
            options: [
              { id: "method-a", label: "Method A" },
              { id: "method-b", label: "Method B" },
            ],
          });
          interaction.notify({
            type: "auth_url",
            url: "https://example.test/authorize?mode=" + method,
            instructions: "Complete sign-in in browser.",
          });
          interaction.notify({
            type: "info",
            message: "Mock OAuth guidance",
            links: [{ url: "https://example.test/docs", label: "Docs" }],
          });
          const code = await interaction.prompt({
            type: "manual_code",
            message: "Paste auth code:",
            placeholder: "code",
          });
          interaction.notify({
            type: "progress",
            message: "Exchanging code for tokens...",
          });
          return {
            type: "oauth",
            access: "secret-oauth-access-xyz-" + code,
            refresh: "secret-oauth-refresh-abc",
            expires: Date.now() + 3600_000,
          };
        },
        async refresh(cred) {
          return cred;
        },
        async toAuth(cred) {
          return {
            headers: { Authorization: "Bearer " + cred.access },
          };
        },
      },
    },
  });

  pi.registerProvider(provider);
}
`,
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const startRes = await kernel.app.request("/api/pi/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId: "mock-oauth", authType: "oauth" }),
      });
      assert.equal(startRes.status, 201);
      const startData = (await startRes.json()) as { sessionId: string };

      const { rawText, events } = await consumeLoginSse(
        kernel,
        startData.sessionId,
        async (ev) => {
          if (ev.type === "prompt" && ev.prompt.promptType === "select") {
            const r = await kernel.app.request(
              `/api/pi/auth/login/${encodeURIComponent(startData.sessionId)}/respond`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  promptId: ev.prompt.promptId,
                  value: "method-b",
                }),
              },
            );
            assert.equal(r.status, 200);
          } else if (
            ev.type === "prompt" &&
            ev.prompt.promptType === "manual_code"
          ) {
            const r = await kernel.app.request(
              `/api/pi/auth/login/${encodeURIComponent(startData.sessionId)}/respond`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  promptId: ev.prompt.promptId,
                  value: "authcode-999",
                }),
              },
            );
            assert.equal(r.status, 200);
          }
        },
      );

      assert.equal(rawText.includes("secret-oauth-access-xyz"), false);
      assert.equal(rawText.includes("secret-oauth-refresh-abc"), false);
      assert.equal(rawText.includes("authcode-999"), false);

      assert.ok(events.some((e) => e.type === "auth_url" && e.url.includes("mode=method-b")));
      assert.ok(events.some((e) => e.type === "info" && e.message === "Mock OAuth guidance"));
      assert.ok(events.some((e) => e.type === "progress"));
      const doneEv = events.find((e) => e.type === "done");
      assert.ok(doneEv && doneEv.type === "done");
      assert.equal(doneEv.ok, true);
      assert.equal(doneEv.message, "Mock Pro connected");
      assert.equal(doneEv.selectedProvider, "mock-oauth");
      assert.equal(doneEv.selectedModel, "mock-pro-1");

      // Check auth.json & settings.json written natively
      const authJson = JSON.parse(
        await fsp.readFile(path.join(agentDir, "auth.json"), "utf8"),
      ) as Record<string, { type?: string; access?: string; refresh?: string }>;
      assert.equal(authJson["mock-oauth"]?.type, "oauth");
      assert.equal(
        authJson["mock-oauth"]?.access,
        "secret-oauth-access-xyz-authcode-999",
      );

      const settingsJson = JSON.parse(
        await fsp.readFile(path.join(agentDir, "settings.json"), "utf8"),
      ) as { defaultProvider?: string; defaultModel?: string };
      assert.equal(settingsJson.defaultProvider, "mock-oauth");
      assert.equal(settingsJson.defaultModel, "mock-pro-1");

      // Status reflects OAuth + subscription and leaks no tokens
      const statusRes = await kernel.app.request("/api/pi/status");
      assert.equal(statusRes.status, 200);
      const statusText = await statusRes.text();
      assert.equal(statusText.includes("secret-oauth-access-xyz"), false);
      const status = JSON.parse(statusText) as {
        ready: boolean;
        activeProvider: string;
        activeModel: string;
        storedCredentials: Array<{ providerId: string; type: string }>;
        providers: Array<{
          id: string;
          configured: boolean;
          hasStoredCredential: boolean;
          isUsingOAuth: boolean;
          isUsingSubscription: boolean;
        }>;
      };
      assert.equal(status.ready, true);
      assert.equal(status.activeProvider, "mock-oauth");
      assert.equal(status.activeModel, "mock-pro-1");
      assert.ok(
        status.storedCredentials.some(
          (c) => c.providerId === "mock-oauth" && c.type === "oauth",
        ),
      );
      const mockProv = status.providers.find((p) => p.id === "mock-oauth");
      assert.ok(mockProv);
      assert.equal(mockProv.configured, true);
      assert.equal(mockProv.hasStoredCredential, true);
      assert.equal(mockProv.isUsingOAuth, true);
      assert.equal(mockProv.isUsingSubscription, true);

      // Header-only toAuth works via POST /api/pi/test (hasAuthForModel fix)
      const testRes = await kernel.app.request("/api/pi/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId: "mock-oauth", modelId: "mock-pro-1" }),
      });
      assert.equal(testRes.status, 200);
      const testData = (await testRes.json()) as { ok: boolean; message: string };
      assert.equal(testData.ok, true);

      // Logout removes stored credential cleanly
      const logoutRes = await kernel.app.request("/api/pi/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId: "mock-oauth" }),
      });
      assert.equal(logoutRes.status, 200);
      const logoutData = (await logoutRes.json()) as {
        ok: boolean;
        message: string;
        status: {
          providers: Array<{ id: string; hasStoredCredential: boolean }>;
        };
      };
      assert.equal(logoutData.ok, true);
      assert.equal(logoutData.message, "Logged out of Mock OAuth Pro");
      assert.equal(
        logoutData.status.providers.find((p) => p.id === "mock-oauth")
          ?.hasStoredCredential,
        false,
      );

      const authAfterLogout = JSON.parse(
        await fsp.readFile(path.join(agentDir, "auth.json"), "utf8"),
      ) as Record<string, unknown>;
      assert.equal(authAfterLogout["mock-oauth"], undefined);
    } finally {
      await kernel.shutdown();
    }
  });

  it("handles callback-wins prompt.signal abort (prompt_dismissed) cleanly and supports user cancellation without saving auth", async () => {
    const agentDir = await makeTempDir("paperpi-race-agent-");
    const magpieDir = await makeTempDir("paperpi-race-magpie-");
    const stateDir = await makeTempDir("paperpi-race-state-");
    const ws = await makeTempDir("paperpi-race-ws-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = magpieDir;
    process.env.PAPERPI_STATE_DIR = stateDir;

    await fsp.mkdir(path.join(ws, ".pi", "extensions"), { recursive: true });
    await fsp.writeFile(
      path.join(ws, ".pi", "extensions", "mock-race.ts"),
      `import { createFauxCore, createProvider } from "@earendil-works/pi-ai";

export default function (pi) {
  const core1 = createFauxCore({
    provider: "mock-callback-wins",
    models: [{ id: "cb-model-1" }],
  });
  const core2 = createFauxCore({
    provider: "mock-cancel-wait",
    models: [{ id: "cancel-model-1" }],
  });

  pi.registerProvider(
    createProvider({
      id: "mock-callback-wins",
      name: "Callback Wins",
      models: core1.models,
      api: { stream: core1.stream, streamSimple: core1.streamSimple },
      auth: {
        oauth: {
          name: "Callback OAuth",
          async login(interaction) {
            const manualAbort = new AbortController();
            const manualPromise = interaction
              .prompt({
                type: "manual_code",
                message: "Paste code if browser fails",
                signal: manualAbort.signal,
              })
              .catch(() => undefined);
            await new Promise((r) => setTimeout(r, 30));
            // Simulate localhost callback winning the race
            manualAbort.abort();
            await manualPromise;
            return {
              type: "oauth",
              access: "callback-token-ok",
              refresh: "callback-refresh-ok",
              expires: Date.now() + 3600_000,
            };
          },
          async refresh(c) { return c; },
          async toAuth(c) { return { apiKey: c.access }; },
        },
      },
    }),
  );

  pi.registerProvider(
    createProvider({
      id: "mock-cancel-wait",
      name: "Cancel Wait",
      models: core2.models,
      api: { stream: core2.stream, streamSimple: core2.streamSimple },
      auth: {
        oauth: {
          name: "Cancel OAuth",
          async login(interaction) {
            await interaction.prompt({
              type: "manual_code",
              message: "Paste code",
            });
            return {
              type: "oauth",
              access: "should-never-save",
              refresh: "nope",
              expires: Date.now() + 3600_000,
            };
          },
          async refresh(c) { return c; },
          async toAuth(c) { return { apiKey: c.access }; },
        },
      },
    }),
  );
}
`,
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      // 1. Callback wins: prompt_dismissed emitted and login completes ok: true
      const cbRes = await kernel.app.request("/api/pi/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId: "mock-callback-wins",
          authType: "oauth",
        }),
      });
      assert.equal(cbRes.status, 201);
      const cbStart = (await cbRes.json()) as { sessionId: string };
      const cbStream = await consumeLoginSse(kernel, cbStart.sessionId);

      assert.ok(cbStream.events.some((e) => e.type === "prompt"));
      assert.ok(cbStream.events.some((e) => e.type === "prompt_dismissed"));
      const cbDone = cbStream.events.find((e) => e.type === "done");
      assert.ok(cbDone && cbDone.type === "done");
      assert.equal(cbDone.ok, true);

      const authAfterCb = JSON.parse(
        await fsp.readFile(path.join(agentDir, "auth.json"), "utf8"),
      ) as Record<string, { access?: string }>;
      assert.equal(
        authAfterCb["mock-callback-wins"]?.access,
        "callback-token-ok",
      );

      // 2. User cancel: cancels cleanly and writes nothing to auth.json
      const cancelStartRes = await kernel.app.request("/api/pi/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId: "mock-cancel-wait",
          authType: "oauth",
        }),
      });
      assert.equal(cancelStartRes.status, 201);
      const cancelStart = (await cancelStartRes.json()) as { sessionId: string };

      const cancelStream = await consumeLoginSse(
        kernel,
        cancelStart.sessionId,
        async (ev) => {
          if (ev.type === "prompt") {
            const cRes = await kernel.app.request(
              `/api/pi/auth/login/${encodeURIComponent(cancelStart.sessionId)}/cancel`,
              { method: "POST" },
            );
            assert.equal(cRes.status, 200);
          }
        },
      );

      const cancelDone = cancelStream.events.find((e) => e.type === "done");
      assert.ok(cancelDone && cancelDone.type === "done");
      assert.equal(cancelDone.ok, false);
      assert.equal(cancelDone.cancelled, true);

      const authAfterCancel = JSON.parse(
        await fsp.readFile(path.join(agentDir, "auth.json"), "utf8"),
      ) as Record<string, unknown>;
      assert.equal(authAfterCancel["mock-cancel-wait"], undefined);
    } finally {
      await kernel.shutdown();
    }
  });

  it("drives interactive multi-step API key login (text + secret) without leaking secret", async () => {
    const agentDir = await makeTempDir("paperpi-apikey-agent-");
    const magpieDir = await makeTempDir("paperpi-apikey-magpie-");
    const stateDir = await makeTempDir("paperpi-apikey-state-");
    const ws = await makeTempDir("paperpi-apikey-ws-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = magpieDir;
    process.env.PAPERPI_STATE_DIR = stateDir;

    await fsp.mkdir(path.join(ws, ".pi", "extensions"), { recursive: true });
    await fsp.writeFile(
      path.join(ws, ".pi", "extensions", "mock-apikey.ts"),
      `import { createFauxCore, createProvider } from "@earendil-works/pi-ai";

export default function (pi) {
  const core = createFauxCore({
    provider: "mock-apikey",
    models: [{ id: "ak-model-1" }],
  });

  pi.registerProvider(
    createProvider({
      id: "mock-apikey",
      name: "Mock API Key",
      models: core.models,
      api: { stream: core.stream, streamSimple: core.streamSimple },
      auth: {
        apiKey: {
          name: "Mock Host + Token",
          async login(interaction) {
            const host = await interaction.prompt({
              type: "text",
              message: "Enter Host (blank for default):",
              placeholder: "default.example.com",
            });
            const token = await interaction.prompt({
              type: "secret",
              message: "Enter API Token:",
            });
            return {
              type: "api_key",
              key: token,
              env: { MOCK_HOST: host.trim() || "default.example.com" },
            };
          },
          async resolve({ credential }) {
            if (!credential?.key) return undefined;
            return {
              auth: { apiKey: credential.key },
              env: credential.env,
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

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const startRes = await kernel.app.request("/api/pi/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId: "mock-apikey", authType: "api_key" }),
      });
      assert.equal(startRes.status, 201);
      const start = (await startRes.json()) as { sessionId: string };

      const secretToken = "sk-secret-token-888-never-leak";
      const { rawText, events } = await consumeLoginSse(
        kernel,
        start.sessionId,
        async (ev) => {
          if (ev.type === "prompt" && ev.prompt.promptType === "text") {
            // Empty string allowed for optional text prompt
            const r = await kernel.app.request(
              `/api/pi/auth/login/${encodeURIComponent(start.sessionId)}/respond`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  promptId: ev.prompt.promptId,
                  value: "",
                }),
              },
            );
            assert.equal(r.status, 200);
          } else if (ev.type === "prompt" && ev.prompt.promptType === "secret") {
            const r = await kernel.app.request(
              `/api/pi/auth/login/${encodeURIComponent(start.sessionId)}/respond`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  promptId: ev.prompt.promptId,
                  value: secretToken,
                }),
              },
            );
            assert.equal(r.status, 200);
          }
        },
      );

      assert.equal(rawText.includes(secretToken), false);
      const done = events.find((e) => e.type === "done");
      assert.ok(done && done.type === "done");
      assert.equal(done.ok, true);
      assert.equal(done.message, "Saved API key for Mock API Key");

      const authJson = JSON.parse(
        await fsp.readFile(path.join(agentDir, "auth.json"), "utf8"),
      ) as Record<string, { type?: string; key?: string; env?: Record<string, string> }>;
      assert.equal(authJson["mock-apikey"]?.type, "api_key");
      assert.equal(authJson["mock-apikey"]?.key, secretToken);
      assert.equal(authJson["mock-apikey"]?.env?.MOCK_HOST, "default.example.com");

      const statusText = await (
        await kernel.app.request("/api/pi/status")
      ).text();
      assert.equal(statusText.includes(secretToken), false);
    } finally {
      await kernel.shutdown();
    }
  });
});

describe("Pi HTTP Proxy Support & macOS Auto-Detection", () => {
  it("parses macOS scutil --proxy output cleanly", () => {
    const sample = `
<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 127.*
    2 : *
    3 : 169.254/16
    4 : internal.corp
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
}
`;
    const parsed = parseMacScutilProxy(sample);
    assert.equal(parsed.proxyUrl, "http://127.0.0.1:7890");
    assert.ok(parsed.exceptions.includes("*.local"));
    assert.ok(parsed.exceptions.includes("internal.corp"));
  });

  it("enforces settings > env > system > none priority and keeps noProxy safe for loopback", () => {
    const sys = {
      proxyUrl: "http://127.0.0.1:7890",
      exceptions: ["*", "127.*", "*.local", "169.254/16", "corp.local"],
    };

    const fromSettings = resolveEffectiveProxy({
      settingsHttpProxy: "127.0.0.1:8888",
      env: { HTTPS_PROXY: "http://127.0.0.1:9999" },
      systemProxy: sys,
    });
    assert.equal(fromSettings.source, "settings");
    assert.equal(fromSettings.url, "http://127.0.0.1:8888");

    const noProxyTokens = fromSettings.noProxy.split(",");
    assert.ok(noProxyTokens.includes("localhost"));
    assert.ok(noProxyTokens.includes("127.0.0.1"));
    assert.ok(noProxyTokens.includes("::1"));
    assert.ok(!noProxyTokens.includes("*"));
    assert.ok(!noProxyTokens.includes("127.*"));
    assert.ok(noProxyTokens.includes("corp.local"));

    const fromEnv = resolveEffectiveProxy({
      env: { HTTPS_PROXY: "http://127.0.0.1:9999" },
      systemProxy: sys,
    });
    assert.equal(fromEnv.source, "env");
    assert.equal(fromEnv.url, "http://127.0.0.1:9999");

    const fromSystem = resolveEffectiveProxy({
      env: {},
      systemProxy: sys,
    });
    assert.equal(fromSystem.source, "system");
    assert.equal(fromSystem.url, "http://127.0.0.1:7890");

    const skipSocksFallback = resolveEffectiveProxy({
      env: { ALL_PROXY: "socks5://127.0.0.1:1080" },
      systemProxy: { proxyUrl: "", exceptions: [] },
    });
    assert.equal(skipSocksFallback.source, "none");
    assert.equal(skipSocksFallback.url, "");
  });

  it("persists and clears httpProxy in Pi settings.json via PUT /api/pi/settings and exposes effectiveProxy in /api/pi/status", async () => {
    const agentDir = await makeTempDir("paperpi-proxy-agent-");
    const magpieDir = await makeTempDir("paperpi-proxy-magpie-");
    const stateDir = await makeTempDir("paperpi-proxy-state-");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.MAGPIE_CONFIG_DIR = magpieDir;
    process.env.PAPERPI_STATE_DIR = stateDir;

    const prevDisableSys = process.env.PAPERPI_DISABLE_SYSTEM_PROXY;
    const prevHttp = process.env.HTTP_PROXY;
    const prevHttps = process.env.HTTPS_PROXY;
    const prevHttpLower = process.env.http_proxy;
    const prevHttpsLower = process.env.https_proxy;
    const prevAll = process.env.ALL_PROXY;
    const prevAllLower = process.env.all_proxy;

    process.env.PAPERPI_DISABLE_SYSTEM_PROXY = "1";
    delete process.env.HTTP_PROXY;
    delete process.env.HTTPS_PROXY;
    delete process.env.http_proxy;
    delete process.env.https_proxy;
    delete process.env.ALL_PROXY;
    delete process.env.all_proxy;

    const kernel: PaperPiKernel = await createPaperPiApp();
    try {
      const initialStatus = (await (
        await kernel.app.request("/api/pi/status")
      ).json()) as {
        httpProxy: string;
        effectiveProxy: { url: string; source: string };
      };
      assert.equal(initialStatus.httpProxy, "");
      assert.deepEqual(initialStatus.effectiveProxy, {
        url: "",
        source: "none",
      });

      const updateRes = await kernel.app.request("/api/pi/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          httpProxy: "127.0.0.1:7891",
        }),
      });
      assert.equal(updateRes.status, 200);
      const updated = (await updateRes.json()) as {
        pi: {
          activeProvider: string;
          httpProxy: string;
          effectiveProxy: { url: string; source: string };
        };
      };
      assert.equal(updated.pi.activeProvider, "anthropic");
      assert.equal(updated.pi.httpProxy, "http://127.0.0.1:7891");
      assert.deepEqual(updated.pi.effectiveProxy, {
        url: "http://127.0.0.1:7891",
        source: "settings",
      });

      const settingsOnDisk = JSON.parse(
        await fsp.readFile(path.join(agentDir, "settings.json"), "utf8"),
      ) as Record<string, unknown>;
      assert.equal(settingsOnDisk.httpProxy, "http://127.0.0.1:7891");
      assert.equal(settingsOnDisk.defaultProvider, "anthropic");

      const clearRes = await kernel.app.request("/api/pi/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ httpProxy: "" }),
      });
      assert.equal(clearRes.status, 200);
      const cleared = (await clearRes.json()) as {
        pi: {
          httpProxy: string;
          effectiveProxy: { url: string; source: string };
        };
      };
      assert.equal(cleared.pi.httpProxy, "");
      assert.deepEqual(cleared.pi.effectiveProxy, { url: "", source: "none" });

      const settingsAfterClear = JSON.parse(
        await fsp.readFile(path.join(agentDir, "settings.json"), "utf8"),
      ) as Record<string, unknown>;
      assert.equal("httpProxy" in settingsAfterClear, false);
      assert.equal(settingsAfterClear.defaultProvider, "anthropic");
    } finally {
      await kernel.shutdown();
      if (prevDisableSys === undefined) {
        delete process.env.PAPERPI_DISABLE_SYSTEM_PROXY;
      } else {
        process.env.PAPERPI_DISABLE_SYSTEM_PROXY = prevDisableSys;
      }
      const restore = (k: string, v: string | undefined) => {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      };
      restore("HTTP_PROXY", prevHttp);
      restore("HTTPS_PROXY", prevHttps);
      restore("http_proxy", prevHttpLower);
      restore("https_proxy", prevHttpsLower);
      restore("ALL_PROXY", prevAll);
      restore("all_proxy", prevAllLower);
      configurePaperPiHttpProxy({ installGlobals: false });
    }
  });
});
