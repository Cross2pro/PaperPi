import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { diffWords } from "diff";
import { Type } from "typebox";
import { type ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
  createAgentSession,
  CredentialSynchronizationError,
  DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSessionEvent,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  type Api,
  type AssistantMessage,
  type AuthEvent,
  type AuthInfoLink,
  type AuthInteraction,
  type AuthPrompt,
  type AuthType,
  type Context,
  type ImageContent,
  type Message,
  type Model,
  type ModelThinkingLevel,
  type TextContent,
} from "@earendil-works/pi-ai";
import type { ConfigStore } from "./config.ts";
import type { EventBus } from "./event-bus.ts";
import {
  configurePaperPiHttpProxy,
  getEffectiveProxyInfo,
  normalizeProxyUrl,
  type EffectiveProxyInfo,
} from "./http-proxy.ts";
import type { PluginHost } from "./plugin-host.ts";
import type { SkillsService } from "./skills.ts";
import {
  buildChatTurnPrompt,
  deriveAutoSessionName,
  extractBase64Image,
  extractCleanSessionPreview,
  formatInlineRefsForDisplay,
  isDefaultSessionName,
  type ChatContextRefInput,
  type StoredUserMessageMeta,
} from "./pi-chat-context.ts";
import type {
  PiCustomModelSource,
  PiHarnessAgentOptions,
  PiHarnessAgentResult,
  PiHarnessAgentToolCall,
  PiHarnessApiProtocol,
  PiHarnessCompleteOptions,
  PiHarnessCompleteResult,
  PiHarnessStatus,
  PiImageInput,
  PiModelTarget,
} from "../sdk/index.ts";

export type ChatContextRef = ChatContextRefInput;

const VALID_HARNESS_APIS = new Set<PiHarnessApiProtocol>([
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
]);

function escapePiConfigLiteral(secret: string): string {
  return secret.replace(/\$/g, "$$$$").replace(/^!/, "$!");
}

export type PiThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh";

const VALID_THINKING_LEVELS = new Set<string>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const DEFAULT_MODEL_PER_PROVIDER: Record<string, string> = {
  "amazon-bedrock": "us.anthropic.claude-opus-5-5",
  "ant-ling": "Ling-3.1-flash",
  anthropic: "claude-opus-5-5",
  openai: "gpt-6.2-sol",
  azure: "gpt-6.2-sol",
  "openai-codex": "gpt-6.2-sol",
  radius: "balanced",
  nvidia: "nvidia/nemotron-3.5-super-vl-120b-a12b",
  deepseek: "deepseek-v4-pro",
  google: "gemini-4-argon",
  "google-vertex": "gemini-4-argon",
  "google-ai-ultra": "gemini-4-hydrogen",
  "github-copilot": "gpt-6.1-sol",
  openrouter: "moonshotai/kimi-k2.7-code",
  "vercel-ai-gateway": "zai/glm-5.3",
  xai: "grok-4.7",
  groq: "openai/gpt-oss-120b",
  cerebras: "gpt-oss-120b",
  zai: "glm-5.3",
  "zai-coding-cn": "glm-5.3",
  mistral: "mistral-medium-latest",
  minimax: "MiniMax-M3",
  "minimax-cn": "MiniMax-M3",
  moonshotai: "kimi-k2.7-code",
  "moonshotai-cn": "kimi-k2.7-code",
  huggingface: "moonshotai/Kimi-K2.7-Code",
  fireworks: "accounts/fireworks/models/kimi-k3",
  together: "moonshotai/Kimi-K3",
  baseten: "zai-org/GLM-5.3",
  opencode: "kimi-k3.1-pro",
  "opencode-go": "kimi-k3.1-pro",
  "kimi-coding": "kimi-for-coding",
  meta: "muse-spark-1.3",
  "cloudflare-workers-ai": "@cf/zai-org/glm-5.3",
  "cloudflare-ai-gateway": "workers-ai/@cf/zai-org/glm-5.3",
  "qwen-token-plan": "qwen3.8-max",
  "qwen-token-plan-cn": "qwen3.8-max",
  "qwen-token-plan-individual": "qwen3.8-max",
  "qwen-token-plan-individual-cn": "qwen3.8-max",
  xiaomi: "mimo-v2.6-pro",
  "xiaomi-token-plan-cn": "mimo-v2.6-pro",
  "xiaomi-token-plan-ams": "mimo-v2.6-pro",
  "xiaomi-token-plan-sgp": "mimo-v2.6-pro",
};

const FEATURED_PROVIDER_ORDER = [
  "anthropic",
  "openai",
  "openai-codex",
  "google-ai-ultra",
  "google",
  "github-copilot",
  "openrouter",
  "deepseek",
  "xai",
  "kimi-coding",
  "groq",
  "radius",
];

export interface ProviderSummary {
  id: string;
  name: string;
  hasKey: boolean;
  configured: boolean;
  hasStoredCredential: boolean;
  storedCredentialType?: "api_key" | "oauth";
  isUsingOAuth: boolean;
  isUsingSubscription: boolean;
  authSource?: string;
  authLabel?: string;
  authMethods: {
    oauth?: {
      name: string;
      loginLabel?: string;
      signedInLabel?: string;
      isSubscription: boolean;
    };
    apiKey?: {
      name: string;
      interactive: boolean;
    };
  };
  api?: string;
  baseUrl?: string;
  models: Array<{
    id: string;
    name: string;
    reasoning: boolean;
    vision: boolean;
    contextWindow?: number;
  }>;
}

export type PiLoginPromptPayload = {
  promptId: string;
  promptType: AuthPrompt["type"];
  message: string;
  placeholder?: string;
  options?: ReadonlyArray<{ id: string; label: string; description?: string }>;
};

export type PiLoginEvent =
  | {
      seq: number;
      ts: number;
      type: "started";
      providerId: string;
      providerName: string;
      authType: AuthType;
      title: string;
    }
  | { seq: number; ts: number; type: "auth_url"; url: string; instructions?: string }
  | {
      seq: number;
      ts: number;
      type: "device_code";
      userCode: string;
      verificationUri: string;
      openBrowserOnConfirm?: boolean;
      copyCodeOnConfirm?: boolean;
      intervalSeconds?: number;
      expiresInSeconds?: number;
    }
  | {
      seq: number;
      ts: number;
      type: "info";
      message: string;
      links?: readonly AuthInfoLink[];
    }
  | { seq: number; ts: number; type: "progress"; message: string }
  | { seq: number; ts: number; type: "prompt"; prompt: PiLoginPromptPayload }
  | { seq: number; ts: number; type: "prompt_answered"; promptId: string }
  | { seq: number; ts: number; type: "prompt_dismissed"; promptId: string }
  | {
      seq: number;
      ts: number;
      type: "done";
      ok: boolean;
      cancelled?: boolean;
      ambient?: boolean;
      providerId: string;
      providerName: string;
      authType: AuthType;
      message: string;
      warning?: string;
      selectedProvider?: string;
      selectedModel?: string;
      authPath?: string;
    };

export interface PiLoginSessionSnapshot {
  sessionId: string;
  providerId: string;
  providerName: string;
  authType: AuthType;
  title: string;
  done: boolean;
  events: PiLoginEvent[];
  pendingPrompt: PiLoginPromptPayload | null;
}

interface PendingLoginPrompt {
  promptId: string;
  payload: PiLoginPromptPayload;
  resolve: (value: string) => void;
  reject: (reason?: unknown) => void;
  cleanup: () => void;
}

interface ActiveLoginSession {
  sessionId: string;
  providerId: string;
  providerName: string;
  authType: AuthType;
  title: string;
  abortController: AbortController;
  events: PiLoginEvent[];
  listeners: Set<(ev: PiLoginEvent) => void>;
  pendingPrompt: PendingLoginPrompt | null;
  done: boolean;
  seq: number;
  cleanupTimer?: NodeJS.Timeout;
}

export interface SessionBranchInfo {
  leafId: string;
  label: string;
  messageCount: number;
  preview: string;
  active: boolean;
}

export interface RenderedChatMessage {
  id: string;
  parentId: string | null;
  role: "user" | "assistant";
  text: string;
  imagePreview?: string;
  images?: string[];
  references?: ChatContextRefInput[];
  toolCalls?: Array<{
    id: string;
    name: string;
    args: unknown;
    result?: string;
    isError?: boolean;
  }>;
  timestamp: number;
}

export interface SessionStateSnapshot {
  id: string;
  name: string;
  activeLeafId: string | null;
  branches: SessionBranchInfo[];
  messages: RenderedChatMessage[];
}

export class PiRuntime {
  private config: ConfigStore;
  private eventBus: EventBus;
  private pluginHost: PluginHost;
  private skills: SkillsService;
  private pushClientEvent?: (type: string, payload: unknown) => void;
  private modelRuntimePromise: Promise<ModelRuntime> | null = null;
  private activeSessions = new Map<string, SessionManager>();
  private loginSessions = new Map<string, ActiveLoginSession>();
  private proxySynced = false;

  constructor(opts: {
    config: ConfigStore;
    eventBus: EventBus;
    pluginHost: PluginHost;
    skills: SkillsService;
    pushClientEvent?: (type: string, payload: unknown) => void;
  }) {
    this.config = opts.config;
    this.eventBus = opts.eventBus;
    this.pluginHost = opts.pluginHost;
    this.skills = opts.skills;
    this.pushClientEvent = opts.pushClientEvent;
  }

  private getEffectiveCwd(): string {
    return this.config.getWorkspaceRoot() || os.homedir();
  }

  private getSessionsDir(): string | null {
    const ws = this.config.getWorkspaceRoot();
    if (!ws) return null;
    return path.join(ws, ".paperpi", "sessions");
  }

  private resolveSessionsDir(): string {
    return this.getSessionsDir() || path.join(getAgentDir(), "paperpi-sessions");
  }

  resetRuntimeCache(): void {
    this.modelRuntimePromise = null;
    this.activeSessions.clear();
  }

  private flushExtensionProvidersIntoRuntime(mr: ModelRuntime): void {
    for (const reg of this.pluginHost.getActivePiProviderRegistrations()) {
      try {
        mr.registerProvider(reg.name, reg.config);
      } catch (err) {
        console.warn(`[paperpi] Pi provider "${reg.name}" skipped:`, err);
      }
    }
    for (const reg of this.pluginHost.getActivePiNativeProviderRegistrations()) {
      try {
        mr.registerNativeProvider(reg.provider);
      } catch (err) {
        console.warn(
          `[paperpi] Pi native provider "${reg.provider.id}" skipped:`,
          err,
        );
      }
    }
  }

  private async getModelRuntime(): Promise<ModelRuntime> {
    if (!this.modelRuntimePromise) {
      this.modelRuntimePromise = ModelRuntime.create({
        allowModelNetwork: false,
        refreshOnCreate: false,
      }).then(async (mr) => {
        this.flushExtensionProvidersIntoRuntime(mr);
        await mr.refresh({ allowNetwork: false });
        return mr;
      });
    }
    return this.modelRuntimePromise;
  }

  private createSettingsManager(): SettingsManager {
    return SettingsManager.create(this.getEffectiveCwd(), getAgentDir());
  }

  getSettingsHttpProxy(): string {
    const settingsPath = path.join(getAgentDir(), "settings.json");
    if (!fs.existsSync(settingsPath)) return "";
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf-8")) as Record<
        string,
        unknown
      >;
      return typeof parsed.httpProxy === "string"
        ? parsed.httpProxy.trim()
        : "";
    } catch {
      return "";
    }
  }

  syncHttpProxy(): EffectiveProxyInfo {
    const settingsHttpProxy = this.getSettingsHttpProxy();
    const info = configurePaperPiHttpProxy({
      settingsHttpProxy: settingsHttpProxy || undefined,
    });
    this.proxySynced = true;
    return info;
  }

  private pickPreferredModelForProvider(
    mr: ModelRuntime,
    providerId: string,
  ): string | undefined {
    const available = mr
      .getAvailableSnapshot()
      .filter((m) => m.provider === providerId);
    const pool = available.length > 0 ? available : mr.getModels(providerId);
    const preferred = DEFAULT_MODEL_PER_PROVIDER[providerId];
    if (preferred && pool.some((m) => m.id === preferred)) {
      return preferred;
    }
    const alias = pool.find((m) => !/-\d{8}$/.test(m.id));
    if (alias) return alias.id;
    if (pool[0]?.id) return pool[0].id;
    return mr.getRegisteredProviderConfig(providerId)?.models?.[0]?.id;
  }

  private resolveActiveSelection(mr: ModelRuntime): {
    providerId: string;
    modelId: string;
  } {
    const sm = this.createSettingsManager();
    const configuredProvider = sm.getDefaultProvider()?.trim();
    const configuredModel = sm.getDefaultModel()?.trim();

    if (configuredProvider) {
      const fallbackModel =
        configuredModel ||
        this.pickPreferredModelForProvider(mr, configuredProvider) ||
        "claude-opus-5-5";
      return {
        providerId: configuredProvider,
        modelId: fallbackModel,
      };
    }

    // No explicit default in ~/.pi/agent/settings.json -> prefer first configured Pi provider
    const configured = mr
      .getProviders()
      .find(
        (p) =>
          mr.getProviderAuthStatus(p.id).configured &&
          mr.getModels(p.id).length > 0,
      );
    if (configured) {
      return {
        providerId: configured.id,
        modelId:
          configuredModel ||
          this.pickPreferredModelForProvider(mr, configured.id) ||
          mr.getModels(configured.id)[0].id,
      };
    }

    return {
      providerId: "anthropic",
      modelId:
        configuredModel ||
        this.pickPreferredModelForProvider(mr, "anthropic") ||
        "claude-opus-5-5",
    };
  }

  private resolveModelObject(
    mr: ModelRuntime,
    providerId: string,
    modelId: string,
  ): Model<Api> | null {
    const cleanModelId = modelId.trim();
    if (cleanModelId) {
      const exact = mr.getModel(providerId, cleanModelId);
      if (exact) return exact;
    }

    const template = mr.getModels(providerId)[0];
    if (template) {
      if (cleanModelId) {
        return {
          ...template,
          id: cleanModelId,
          name: cleanModelId,
        };
      }
      return template;
    }

    const reg = mr.getRegisteredProviderConfig(providerId);
    if (reg?.baseUrl) {
      return {
        id: cleanModelId || "default-model",
        name: cleanModelId || "Default Model",
        api: reg.api || (providerId === "anthropic" ? "anthropic-messages" : "openai-completions"),
        provider: providerId,
        baseUrl: reg.baseUrl,
        input: ["text"],
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 16384,
      };
    }

    return null;
  }

  private async hasAuthForModel(
    mr: ModelRuntime,
    model: Model<Api>,
  ): Promise<boolean> {
    if (mr.hasConfiguredAuth(model.provider)) return true;
    try {
      const auth = await mr.getAuth(model);
      return Boolean(auth);
    } catch {
      return false;
    }
  }

  async updatePiSettings(patch: {
    provider?: string;
    model?: string;
    rewriteModel?: string;
    baseUrl?: string;
    thinkingLevel?: string;
    httpProxy?: string;
    apiKeys?: Record<string, string | null>;
  }): Promise<void> {
    const agentDir = getAgentDir();
    await fsp.mkdir(agentDir, { recursive: true });

    // 1. Update API keys in native Pi ~/.pi/agent/auth.json
    if (patch.apiKeys && Object.keys(patch.apiKeys).length > 0) {
      const authPath = path.join(agentDir, "auth.json");
      let authData: Record<string, unknown> = {};
      if (fs.existsSync(authPath)) {
        try {
          authData = JSON.parse(await fsp.readFile(authPath, "utf8")) as Record<
            string,
            unknown
          >;
        } catch {
          authData = {};
        }
      }

      let authDirty = false;
      for (const [prov, key] of Object.entries(patch.apiKeys)) {
        if (key === null || key === "") {
          if (prov in authData) {
            delete authData[prov];
            authDirty = true;
          }
        } else if (typeof key === "string" && !key.includes("••••") && key.trim()) {
          authData[prov] = { type: "api_key", key: key.trim() };
          authDirty = true;
        }
      }

      if (authDirty) {
        await fsp.writeFile(authPath, JSON.stringify(authData, null, 2) + "\n", {
          mode: 0o600,
        });
      }
    }

    // 2. Update baseUrl override in native Pi ~/.pi/agent/models.json (only when explicitly set)
    if (patch.baseUrl !== undefined && patch.provider?.trim()) {
      const modelsPath = path.join(agentDir, "models.json");
      let modelsData: { providers: Record<string, Record<string, unknown>> } = {
        providers: {},
      };
      if (fs.existsSync(modelsPath)) {
        try {
          const parsed = JSON.parse(await fsp.readFile(modelsPath, "utf8")) as {
            providers?: Record<string, Record<string, unknown>>;
          };
          if (parsed && typeof parsed === "object") {
            modelsData = { providers: { ...(parsed.providers || {}) } };
          }
        } catch {
          modelsData = { providers: {} };
        }
      }

      const prov = patch.provider.trim();
      const trimmedBase = patch.baseUrl.trim();
      const existingEntry = { ...(modelsData.providers[prov] || {}) };
      if (trimmedBase) {
        existingEntry.baseUrl = trimmedBase;
        modelsData.providers[prov] = existingEntry;
        await fsp.writeFile(modelsPath, JSON.stringify(modelsData, null, 2) + "\n", {
          mode: 0o600,
        });
      } else if ("baseUrl" in existingEntry) {
        delete existingEntry.baseUrl;
        if (Object.keys(existingEntry).length === 0) {
          delete modelsData.providers[prov];
        } else {
          modelsData.providers[prov] = existingEntry;
        }
        await fsp.writeFile(modelsPath, JSON.stringify(modelsData, null, 2) + "\n", {
          mode: 0o600,
        });
      }
    }

    // 3. Persist defaultProvider / defaultModel / defaultThinkingLevel in native Pi ~/.pi/agent/settings.json
    if (
      patch.provider !== undefined ||
      patch.model !== undefined ||
      patch.thinkingLevel !== undefined
    ) {
      const sm = this.createSettingsManager();
      const mr = await this.getModelRuntime();
      if (patch.provider !== undefined || patch.model !== undefined) {
        const current = this.resolveActiveSelection(mr);
        const nextProvider = patch.provider?.trim() || current.providerId;
        const nextModel =
          patch.model?.trim() ||
          (patch.provider && patch.provider.trim() !== current.providerId
            ? this.pickPreferredModelForProvider(mr, nextProvider) || current.modelId
            : current.modelId);
        sm.setDefaultModelAndProvider(nextProvider, nextModel);
      }
      if (
        patch.thinkingLevel !== undefined &&
        VALID_THINKING_LEVELS.has(patch.thinkingLevel)
      ) {
        sm.setDefaultThinkingLevel(patch.thinkingLevel as ThinkingLevel);
      }
      await sm.flush();
    }

    // 4. Persist or clear httpProxy in native Pi ~/.pi/agent/settings.json AFTER sm.flush()
    if (patch.httpProxy !== undefined) {
      const settingsPath = path.join(agentDir, "settings.json");
      let settingsData: Record<string, unknown> = {};
      if (fs.existsSync(settingsPath)) {
        try {
          settingsData = JSON.parse(
            await fsp.readFile(settingsPath, "utf8"),
          ) as Record<string, unknown>;
        } catch {
          settingsData = {};
        }
      }
      const trimmedProxy = patch.httpProxy.trim();
      const normalizedProxy = normalizeProxyUrl(trimmedProxy);
      if (!trimmedProxy) {
        if ("httpProxy" in settingsData) {
          delete settingsData.httpProxy;
          await fsp.writeFile(
            settingsPath,
            JSON.stringify(settingsData, null, 2) + "\n",
            { mode: 0o600 },
          );
        }
      } else {
        settingsData.httpProxy = normalizedProxy || trimmedProxy;
        await fsp.writeFile(
          settingsPath,
          JSON.stringify(settingsData, null, 2) + "\n",
          { mode: 0o600 },
        );
      }
      this.syncHttpProxy();
    }

    // 5. Optional PaperPi-only rewriteModel preference
    if (patch.rewriteModel !== undefined) {
      this.config.update({ rewriteModel: patch.rewriteModel });
    }

    this.resetRuntimeCache();
  }

  async reloadRuntime(opts?: {
    allowNetwork?: boolean;
    providers?: string[];
  }): Promise<Awaited<ReturnType<PiRuntime["getStatus"]>>> {
    this.syncHttpProxy();
    if (opts?.allowNetwork) {
      const mr = await this.getModelRuntime();
      this.flushExtensionProvidersIntoRuntime(mr);
      if (process.env.PI_OFFLINE === undefined) {
        await mr.refresh({
          allowNetwork: true,
          providers: opts.providers,
          signal: AbortSignal.timeout(15_000),
        });
      } else {
        await mr.refresh({ allowNetwork: false, providers: opts.providers });
      }
      return this.getStatus();
    }
    this.resetRuntimeCache();
    return this.getStatus();
  }

  async getStatus(): Promise<{
    ready: boolean;
    agentDir: string;
    activeProvider: string;
    activeModel: string;
    rewriteModel: string;
    baseUrl: string;
    thinkingLevel: string;
    httpProxy: string;
    effectiveProxy: {
      url: string;
      source: "settings" | "env" | "system" | "none";
    };
    activeAuthSource?: string;
    storedCredentials: Array<{
      providerId: string;
      name: string;
      type: "api_key" | "oauth";
    }>;
    providers: ProviderSummary[];
  }> {
    if (!this.proxySynced) {
      this.syncHttpProxy();
    }
    const mr = await this.getModelRuntime();
    const { providerId, modelId } = this.resolveActiveSelection(mr);
    const raw = this.config.getRawConfig();
    const sm = this.createSettingsManager();
    const storedList = await mr
      .listCredentials({ signal: AbortSignal.timeout(10_000) })
      .catch(() => [] as ReadonlyArray<{ providerId: string; type: "api_key" | "oauth" }>);
    const storedCredMap = new Map<string, "api_key" | "oauth">(
      storedList.map((entry) => [entry.providerId, entry.type]),
    );

    const allProviders = mr.getProviders();
    const isConfigured = (id: string) => mr.getProviderAuthStatus(id).configured;

    const activeFirst = allProviders.filter((p) => p.id === providerId);
    const configuredOthers = allProviders
      .filter((p) => p.id !== providerId && isConfigured(p.id))
      .sort((a, b) => a.name.localeCompare(b.name));
    const featuredUnconfigured = FEATURED_PROVIDER_ORDER.map((id) =>
      allProviders.find((p) => p.id === id),
    ).filter(
      (p): p is NonNullable<typeof p> =>
        Boolean(p) && p!.id !== providerId && !isConfigured(p!.id),
    );
    const remaining = allProviders
      .filter(
        (p) =>
          p.id !== providerId &&
          !isConfigured(p.id) &&
          !FEATURED_PROVIDER_ORDER.includes(p.id),
      )
      .sort((a, b) => a.name.localeCompare(b.name));

    const ordered = [
      ...activeFirst,
      ...configuredOthers,
      ...featuredUnconfigured,
      ...remaining,
    ];

    const providers: ProviderSummary[] = ordered.map((p) => {
      const authStatus = mr.getProviderAuthStatus(p.id);
      const models = mr.getModels(p.id);
      const regCfg = mr.getRegisteredProviderConfig(p.id);
      const storedType = storedCredMap.get(p.id);
      return {
        id: p.id,
        name: p.name,
        hasKey: authStatus.configured,
        configured: authStatus.configured,
        hasStoredCredential: storedType !== undefined,
        storedCredentialType: storedType,
        isUsingOAuth: mr.isUsingOAuth(p.id),
        isUsingSubscription: mr.isUsingSubscription(p.id),
        authSource: authStatus.source,
        authLabel: authStatus.label,
        authMethods: {
          ...(p.auth.oauth
            ? {
                oauth: {
                  name: p.auth.oauth.name,
                  loginLabel: p.auth.oauth.loginLabel,
                  signedInLabel: p.auth.oauth.signedInLabel,
                  isSubscription: p.auth.oauth.isSubscription === true,
                },
              }
            : {}),
          ...(p.auth.apiKey
            ? {
                apiKey: {
                  name: p.auth.apiKey.name,
                  interactive: typeof p.auth.apiKey.login === "function",
                },
              }
            : {}),
        },
        api: models[0]?.api || regCfg?.api,
        baseUrl: models[0]?.baseUrl || regCfg?.baseUrl,
        models: models.slice(0, 600).map((m) => ({
          id: m.id,
          name: m.name,
          reasoning: Boolean(m.reasoning),
          vision: m.input.includes("image"),
          contextWindow: m.contextWindow,
        })),
      };
    });

    const activeAuth = mr.getProviderAuthStatus(providerId);
    const activeModelObj = this.resolveModelObject(mr, providerId, modelId);
    const ready = activeModelObj
      ? await this.hasAuthForModel(mr, activeModelObj)
      : activeAuth.configured;

    const proxyInfo = getEffectiveProxyInfo();

    return {
      ready,
      agentDir: getAgentDir(),
      activeProvider: providerId,
      activeModel: modelId,
      rewriteModel: raw.rewriteModel,
      baseUrl: activeModelObj?.baseUrl || "",
      thinkingLevel: sm.getDefaultThinkingLevel() ?? "",
      httpProxy: this.getSettingsHttpProxy(),
      effectiveProxy: {
        url: proxyInfo.url,
        source: proxyInfo.source,
      },
      activeAuthSource: activeAuth.source,
      storedCredentials: storedList.map(({ providerId: pid, type }) => ({
        providerId: pid,
        name: mr.getProvider(pid)?.name || pid,
        type,
      })),
      providers,
    };
  }

  private normalizeHarnessImages(images?: PiImageInput[]): ImageContent[] {
    if (!images || images.length === 0) return [];
    const out: ImageContent[] = [];
    for (const img of images) {
      if (!img?.data || typeof img.data !== "string") continue;
      const parsed = extractBase64Image(img.data);
      if (!parsed) continue;
      out.push({
        type: "image",
        mimeType: img.mimeType?.trim() || parsed.mimeType || "image/png",
        data: parsed.data,
      });
    }
    return out;
  }

  private async resolveHarnessTarget(target?: PiModelTarget): Promise<
    | {
        ok: true;
        mr: ModelRuntime;
        model: Model<Api>;
        providerId: string;
        modelId: string;
      }
    | {
        ok: false;
        errorCode: string;
        errorMessage: string;
      }
  > {
    if (target?.mode === "custom" || target?.customSource) {
      const cs = target.customSource;
      const rawUrl = cs?.baseUrl?.trim() || "";
      const modelId = cs?.modelId?.trim() || "";
      const api: PiHarnessApiProtocol = cs?.api || "openai-completions";
      if (!cs || !rawUrl || !modelId || !VALID_HARNESS_APIS.has(api)) {
        return {
          ok: false,
          errorCode: "INVALID_CUSTOM_SOURCE",
          errorMessage:
            "Custom model source requires valid `api`, `baseUrl`, and `modelId`.",
        };
      }
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl);
      } catch {
        return {
          ok: false,
          errorCode: "INVALID_CUSTOM_SOURCE",
          errorMessage: `Invalid custom model baseUrl: "${rawUrl}".`,
        };
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        return {
          ok: false,
          errorCode: "INVALID_CUSTOM_SOURCE",
          errorMessage: `Unsupported custom model baseUrl protocol: "${parsedUrl.protocol}".`,
        };
      }

      const rawId = (cs.id || "source")
        .trim()
        .replace(/[^a-zA-Z0-9._-]+/g, "-");
      const providerId = rawId.startsWith("custom:")
        ? rawId
        : `custom:${rawId || "source"}`;
      const mr = await ModelRuntime.create({
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      const resolvedBaseUrl = rawUrl.replace(/\/+$/, "");
      mr.registerProvider(providerId, {
        name: cs.name?.trim() || "Custom Model Source",
        baseUrl: resolvedBaseUrl,
        api,
        apiKey: escapePiConfigLiteral(cs.apiKey?.trim() || "paperpi-local-no-key"),
        ...(cs.headers && Object.keys(cs.headers).length > 0
          ? { headers: cs.headers }
          : {}),
        models: [
          {
            id: modelId,
            name: modelId,
            api,
            baseUrl: resolvedBaseUrl,
            reasoning:
              cs.reasoning !== undefined
                ? Boolean(cs.reasoning)
                : /(?:^|\/)(?:o1|o3|o4|gpt-5|claude-(?:3-7|sonnet-4|opus-4|haiku-4)|gemini-(?:2\.5|3)|deepseek-(?:r1|reasoner|v3\.2)|qwq|qwen3|glm-(?:4\.5|4\.6|z1)|kimi-k2)/i.test(
                    modelId.trim(),
                  ),
            input: cs.vision === false ? ["text"] : ["text", "image"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: cs.contextWindow ?? 128_000,
            maxTokens: cs.maxTokens ?? 16_384,
          },
        ],
      });
      await mr.refresh({ allowNetwork: false });
      const model = this.resolveModelObject(mr, providerId, modelId);
      if (!model) {
        return {
          ok: false,
          errorCode: "INVALID_CUSTOM_SOURCE",
          errorMessage: `Could not initialize custom model "${modelId}".`,
        };
      }
      return { ok: true, mr, model, providerId, modelId: model.id };
    }

    const mr = await this.getModelRuntime();
    const active = this.resolveActiveSelection(mr);
    const providerId = target?.providerId?.trim() || active.providerId;
    const modelId =
      target?.modelId?.trim() ||
      (target?.providerId?.trim()
        ? this.pickPreferredModelForProvider(mr, providerId) || active.modelId
        : active.modelId);
    const model = this.resolveModelObject(mr, providerId, modelId);

    if (!model) {
      return {
        ok: false,
        errorCode: "MODEL_NOT_FOUND",
        errorMessage: `Model "${modelId}" not found under provider "${providerId}".`,
      };
    }

    if (!(await this.hasAuthForModel(mr, model))) {
      return {
        ok: false,
        errorCode: "NO_API_KEY",
        errorMessage: `No Pi credential configured for "${providerId}". Open Extensions -> Models (Pi) or configure ${getAgentDir()}.`,
      };
    }

    return { ok: true, mr, model, providerId, modelId: model.id };
  }

  private buildPluginTools(piExtensionToolNames: Set<string>): ToolDefinition[] {
    return this.pluginHost
      .getActiveTools()
      .filter(({ tool }) => !piExtensionToolNames.has(tool.name))
      .map(({ tool, ctx }) => ({
        name: tool.name,
        label: tool.label || tool.name,
        description: tool.description,
        promptSnippet: tool.description,
        parameters: Type.Unsafe<Record<string, unknown>>(tool.parameters),
        async execute(_toolCallId, args) {
          const result = await tool.execute(
            (args && typeof args === "object" ? args : {}) as Record<string, unknown>,
            ctx,
          );
          const text =
            typeof result === "string" ? result : JSON.stringify(result, null, 2);
          return {
            content: [{ type: "text", text }],
            details: result,
          };
        },
      }));
  }

  async getHarnessStatus(): Promise<PiHarnessStatus> {
    const status = await this.getStatus();
    return {
      ready: status.ready,
      activeProvider: status.activeProvider,
      activeModel: status.activeModel,
      thinkingLevel: status.thinkingLevel,
      providers: status.providers.map((p) => ({
        id: p.id,
        name: p.name,
        configured: p.configured,
        api: p.api,
        baseUrl: p.baseUrl,
        authSource: p.authSource,
        models: p.models.map((m) => ({
          id: m.id,
          name: m.name,
          reasoning: m.reasoning,
          vision: m.vision,
          contextWindow: m.contextWindow,
        })),
      })),
    };
  }

  async testConnection(opts?: {
    providerId?: string;
    modelId?: string;
    customSource?: PiCustomModelSource;
  }): Promise<{
    ok: boolean;
    message: string;
    providerId?: string;
    modelId?: string;
    latencyMs?: number;
  }> {
    const target: PiModelTarget | undefined = opts?.customSource
      ? { mode: "custom", customSource: opts.customSource }
      : opts?.providerId || opts?.modelId
        ? {
            mode: opts?.providerId ? "provider" : "default",
            providerId: opts?.providerId,
            modelId: opts?.modelId,
          }
        : undefined;
    const resolved = await this.resolveHarnessTarget(target);
    if (!resolved.ok) {
      return {
        ok: false,
        message: resolved.errorMessage,
        providerId: opts?.providerId,
        modelId: opts?.modelId,
      };
    }

    const { mr, model, providerId } = resolved;
    const started = Date.now();
    try {
      const ctx: Context = {
        systemPrompt: "Reply with the single word OK.",
        messages: [{ role: "user", content: "Ping", timestamp: Date.now() }],
      };
      const res: AssistantMessage = await mr.completeSimple(model, ctx, {
        maxTokens: 16,
      });
      if (res.stopReason === "error") {
        return {
          ok: false,
          providerId,
          modelId: model.id,
          message: res.errorMessage || "Provider returned an error.",
        };
      }
      const text = res.content
        .filter((c): c is TextContent => c.type === "text")
        .map((c) => c.text)
        .join("")
        .trim();
      return {
        ok: true,
        providerId,
        modelId: model.id,
        latencyMs: Date.now() - started,
        message: `Connected to ${providerId}/${model.id} (${text || "OK"})`,
      };
    } catch (err) {
      return {
        ok: false,
        providerId,
        modelId: model.id,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async harnessComplete(
    opts: PiHarnessCompleteOptions,
  ): Promise<PiHarnessCompleteResult> {
    const effectiveTarget: PiModelTarget | undefined = opts.target
      ? opts.target
      : opts.providerId || opts.modelId || opts.modelOverride
        ? {
            mode: opts.providerId ? "provider" : "default",
            providerId: opts.providerId,
            modelId: opts.modelId || opts.modelOverride,
          }
        : undefined;

    const resolved = await this.resolveHarnessTarget(effectiveTarget);
    if (!resolved.ok) {
      return {
        ok: false,
        errorCode: resolved.errorCode,
        errorMessage: resolved.errorMessage,
      };
    }

    const { mr, model, providerId } = resolved;
    const messages: Message[] = [];
    if (opts.messages && opts.messages.length > 0) {
      for (const m of opts.messages) {
        if (m.role === "assistant") {
          messages.push({
            role: "assistant",
            content: [{ type: "text", text: m.content }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop",
            timestamp: Date.now(),
          });
        } else {
          const imgs = this.normalizeHarnessImages(m.images);
          messages.push({
            role: "user",
            content:
              imgs.length > 0
                ? [{ type: "text", text: m.content }, ...imgs]
                : m.content,
            timestamp: Date.now(),
          });
        }
      }
    } else {
      const imgs = this.normalizeHarnessImages(opts.images);
      const userText = opts.userPrompt ?? "";
      messages.push({
        role: "user",
        content:
          imgs.length > 0
            ? [{ type: "text", text: userText }, ...imgs]
            : userText,
        timestamp: Date.now(),
      });
    }

    const context: Context = {
      ...(opts.systemPrompt ? { systemPrompt: opts.systemPrompt } : {}),
      messages,
    };

    const reasoning: Exclude<ModelThinkingLevel, "off"> | undefined =
      opts.thinkingLevel && opts.thinkingLevel !== "off"
        ? (opts.thinkingLevel as Exclude<ModelThinkingLevel, "off">)
        : undefined;

    let effectiveModel = model;
    if (
      opts.thinkingLevel === "off" &&
      model.reasoning &&
      model.api === "openai-completions" &&
      model.thinkingLevelMap?.off === undefined
    ) {
      const lowerId = model.id.toLowerCase();
      const offEffort = /gpt-5\.[1-9]|gemini-2\.5-flash|gemini-3/.test(lowerId)
        ? "none"
        : /(?:^|\/)(?:gpt-5(?:-|$)|o1|o3|o4|gemini-2\.5-pro)/.test(lowerId)
          ? "minimal"
          : undefined;
      if (offEffort) {
        effectiveModel = {
          ...model,
          thinkingLevelMap: { ...model.thinkingLevelMap, off: offEffort },
        };
      }
    }

    const started = Date.now();
    let full = "";
    try {
      const eventStream = mr.streamSimple(effectiveModel, context, {
        signal: opts.signal,
        ...(typeof opts.maxTokens === "number" ? { maxTokens: opts.maxTokens } : {}),
        ...(typeof opts.temperature === "number"
          ? { temperature: opts.temperature }
          : {}),
        ...(reasoning ? { reasoning } : {}),
      });

      for await (const ev of eventStream) {
        if (ev.type === "text_delta") {
          full += ev.delta;
          opts.onDelta?.(ev.delta, full);
        } else if (ev.type === "error") {
          return {
            ok: false,
            providerId,
            modelId: model.id,
            api: model.api,
            latencyMs: Date.now() - started,
            errorCode: "PROVIDER_ERROR",
            errorMessage: ev.error.errorMessage || "Completion stream failed.",
          };
        }
      }
      return {
        ok: true,
        text: full,
        providerId,
        modelId: model.id,
        api: model.api,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        ok: false,
        providerId,
        modelId: model.id,
        api: model.api,
        latencyMs: Date.now() - started,
        errorCode: "STREAM_ERROR",
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async streamCompletion(opts: {
    systemPrompt: string;
    userPrompt: string;
    modelOverride?: string;
    providerId?: string;
    customSource?: PiCustomModelSource;
    images?: PiImageInput[];
    maxTokens?: number;
    temperature?: number;
    onDelta?: (delta: string, full: string) => void;
    signal?: AbortSignal;
  }): Promise<{
    ok: boolean;
    text?: string;
    providerId?: string;
    modelId?: string;
    api?: string;
    latencyMs?: number;
    errorCode?: string;
    errorMessage?: string;
  }> {
    return this.harnessComplete({
      systemPrompt: opts.systemPrompt,
      userPrompt: opts.userPrompt,
      images: opts.images,
      maxTokens: opts.maxTokens,
      temperature: opts.temperature,
      onDelta: opts.onDelta,
      signal: opts.signal,
      target: opts.customSource
        ? { mode: "custom", customSource: opts.customSource }
        : opts.providerId || opts.modelOverride
          ? {
              mode: opts.providerId ? "provider" : "default",
              providerId: opts.providerId,
              modelId: opts.modelOverride,
            }
          : undefined,
    });
  }

  async harnessRunAgent(opts: PiHarnessAgentOptions): Promise<PiHarnessAgentResult> {
    const resolved = await this.resolveHarnessTarget(opts.target);
    if (!resolved.ok) {
      return {
        ok: false,
        errorCode: resolved.errorCode,
        errorMessage: resolved.errorMessage,
      };
    }

    const { mr, model, providerId } = resolved;
    const effectiveCwd = this.getEffectiveCwd();
    const ws = this.config.getWorkspaceRoot();
    const agentDir = getAgentDir();

    const skill =
      opts.skillId && ws
        ? await this.skills.getSkill(ws, opts.skillId).catch(() => null)
        : null;

    const systemParts = [
      `You are PaperPi's Pi Agent Harness operating inside "${path.basename(effectiveCwd)}".`,
    ];
    if (skill?.enabled && skill.content) {
      systemParts.push(`\n## Active Skill (${skill.name})\n${skill.content}`);
    }
    if (opts.systemPromptAddon?.trim()) {
      systemParts.push(opts.systemPromptAddon.trim());
    }

    const usePluginTools = Boolean(opts.includePluginTools);
    const activePiFactories = usePluginTools
      ? this.pluginHost.getActivePiExtensionFactories()
      : [];
    const piExtensionToolNames = usePluginTools
      ? this.pluginHost.getPiExtensionToolNames()
      : new Set<string>();

    const loader = new DefaultResourceLoader({
      cwd: effectiveCwd,
      agentDir,
      noPromptTemplates: true,
      noThemes: true,
      noSkills: true,
      extensionFactories: activePiFactories,
      noExtensions: true,
      appendSystemPrompt: [systemParts.join("\n")],
    });
    await loader.reload();

    const customTools = usePluginTools
      ? this.buildPluginTools(piExtensionToolNames)
      : [];
    const builtinTools = opts.tools ?? ["read", "grep", "find", "ls"];
    const noTools =
      builtinTools.length === 0
        ? usePluginTools
          ? ("builtin" as const)
          : ("all" as const)
        : undefined;

    const thinkingLevel =
      (opts.thinkingLevel as ThinkingLevel | undefined) ??
      this.createSettingsManager().getDefaultThinkingLevel();

    const { session } = await createAgentSession({
      cwd: effectiveCwd,
      agentDir,
      modelRuntime: mr,
      model,
      thinkingLevel,
      ...(builtinTools.length > 0 ? { tools: builtinTools } : {}),
      ...(noTools ? { noTools } : {}),
      customTools,
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(effectiveCwd),
      settingsManager: SettingsManager.inMemory(),
    });

    const toolCallsById = new Map<string, PiHarnessAgentToolCall>();
    const toolOrder: string[] = [];
    let fullText = "";
    const started = Date.now();

    const onAbort = () => {
      void session.abort();
    };
    opts.signal?.addEventListener("abort", onAbort);

    const unsub = session.subscribe((ev: AgentSessionEvent) => {
      if (
        ev.type === "message_update" &&
        ev.assistantMessageEvent.type === "text_delta"
      ) {
        fullText += ev.assistantMessageEvent.delta;
        opts.onDelta?.(ev.assistantMessageEvent.delta, fullText);
      } else if (ev.type === "tool_execution_start") {
        toolOrder.push(ev.toolCallId);
        toolCallsById.set(ev.toolCallId, {
          id: ev.toolCallId,
          name: ev.toolName,
          args: ev.args,
        });
        opts.onToolStart?.({
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          args: ev.args,
        });
      } else if (ev.type === "tool_execution_end") {
        const resultStr =
          typeof ev.result === "string"
            ? ev.result
            : ev.result !== undefined
              ? JSON.stringify(ev.result, null, 2)
              : undefined;
        const prev = toolCallsById.get(ev.toolCallId) || {
          id: ev.toolCallId,
          name: ev.toolName,
          args: {},
        };
        if (!toolCallsById.has(ev.toolCallId)) {
          toolOrder.push(ev.toolCallId);
        }
        toolCallsById.set(ev.toolCallId, {
          ...prev,
          result: resultStr,
          isError: Boolean(ev.isError),
          durationMs: typeof ev.durationMs === "number" ? ev.durationMs : undefined,
        });
        opts.onToolEnd?.({
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          isError: Boolean(ev.isError),
          durationMs: typeof ev.durationMs === "number" ? ev.durationMs : undefined,
          result: resultStr,
        });
      }
    });

    const normalizedImgs = this.normalizeHarnessImages(opts.images);
    try {
      await session.prompt(opts.prompt, {
        images: normalizedImgs.length > 0 ? normalizedImgs : undefined,
      });
      const replyText = session.getLastAssistantText() ?? fullText;
      return {
        ok: true,
        text: replyText,
        toolCalls: toolOrder
          .map((id) => toolCallsById.get(id))
          .filter((tc): tc is PiHarnessAgentToolCall => Boolean(tc)),
        providerId,
        modelId: model.id,
        api: model.api,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        ok: false,
        providerId,
        modelId: model.id,
        api: model.api,
        latencyMs: Date.now() - started,
        errorCode: "AGENT_ERROR",
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    } finally {
      opts.signal?.removeEventListener("abort", onAbort);
      unsub();
      session.dispose();
    }
  }

  async streamRewrite(
    params: {
      file: string;
      selectedText: string;
      beforeContext?: string;
      afterContext?: string;
      instruction: string;
      skillId?: string;
      modelOverride?: string;
    },
    emit: (event: Record<string, unknown>) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const mr = await this.getModelRuntime();
    const active = this.resolveActiveSelection(mr);
    const raw = this.config.getRawConfig();
    const providerId = active.providerId;
    const modelId = params.modelOverride || raw.rewriteModel || active.modelId;
    const model = this.resolveModelObject(mr, providerId, modelId);

    if (!model) {
      emit({
        type: "error",
        code: "MODEL_NOT_FOUND",
        message: `Model "${modelId}" was not found for provider "${providerId}".`,
      });
      return;
    }

    if (!(await this.hasAuthForModel(mr, model))) {
      emit({
        type: "error",
        code: "NO_API_KEY",
        message: `No Pi credential configured for "${providerId}". Open Extensions -> Models to configure Pi auth.`,
      });
      return;
    }

    const ws = this.config.getWorkspaceRoot();
    const skill =
      params.skillId && ws
        ? await this.skills.getSkill(ws, params.skillId)
        : null;

    const beforePayload = await this.eventBus.runPipe("rewrite:before", {
      file: params.file,
      selectedText: params.selectedText,
      instruction: params.instruction,
      skillId: params.skillId,
      systemAddons: [],
    });

    const systemParts = [
      "You are PaperPi's inline LaTeX paragraph rewriter.",
      "Return ONLY the revised LaTeX text to replace the selected passage — no markdown code fences, no preamble, no explanation.",
      "Preserve every valid \\cite{...}, \\ref{...}, \\label{...}, and mathematical formula unless the user explicitly asks to alter them.",
    ];
    if (skill?.enabled && skill.content) {
      systemParts.push(`\n## Active Skill (${skill.name})\n${skill.content}`);
    }
    if (beforePayload.systemAddons.length > 0) {
      systemParts.push(beforePayload.systemAddons.join("\n\n"));
    }

    const userPrompt = [
      `File: ${params.file}`,
      params.beforeContext ? `\n[Context Before]\n${params.beforeContext}` : "",
      `\n[Selected Passage To Rewrite]\n${params.selectedText}`,
      params.afterContext ? `\n[Context After]\n${params.afterContext}` : "",
      `\n[Instruction]\n${params.instruction || "Improve clarity, conciseness, and academic rigor."}`,
    ]
      .filter(Boolean)
      .join("\n");

    const context: Context = {
      systemPrompt: systemParts.join("\n"),
      messages: [{ role: "user", content: userPrompt, timestamp: Date.now() }],
    };

    let accumulated = "";
    try {
      const eventStream = mr.streamSimple(model, context, {
        signal,
      });

      for await (const ev of eventStream) {
        if (ev.type === "text_delta") {
          accumulated += ev.delta;
          emit({ type: "delta", delta: ev.delta, text: accumulated });
        } else if (ev.type === "error") {
          emit({
            type: "error",
            code: "PROVIDER_ERROR",
            message: ev.error.errorMessage || "Rewrite stream failed.",
          });
          return;
        }
      }

      const cleaned = accumulated
        .replace(/^```(?:latex|tex)?\s*\n/i, "")
        .replace(/\n```\s*$/i, "")
        .trim();

      const afterPayload = await this.eventBus.runPipe("rewrite:after", {
        file: params.file,
        originalText: params.selectedText,
        rewrittenText: cleaned,
        badges: [],
        meta: {},
      });

      const diffOps = diffWords(params.selectedText, afterPayload.rewrittenText);

      emit({
        type: "done",
        rewrittenText: afterPayload.rewrittenText,
        diffOps,
        badges: afterPayload.badges,
        meta: afterPayload.meta,
      });
    } catch (err) {
      emit({
        type: "error",
        code: "STREAM_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private getOrOpenSessionManager(sessionId?: string): SessionManager {
    const ws = this.getEffectiveCwd();
    const sessionsDir = this.resolveSessionsDir();
    fs.mkdirSync(sessionsDir, { recursive: true });

    if (sessionId && this.activeSessions.has(sessionId)) {
      const cached = this.activeSessions.get(sessionId)!;
      if (cached.getCwd() === ws) {
        return cached;
      }
    }

    if (sessionId && sessionId !== "draft-session") {
      const existingFile = SessionManager.findById(ws, sessionId, sessionsDir);
      if (existingFile && fs.existsSync(existingFile)) {
        const sm = SessionManager.open(existingFile, sessionsDir, ws);
        this.activeSessions.set(sm.getSessionId(), sm);
        return sm;
      }
    }

    const sm = SessionManager.create(ws, sessionsDir);
    sm.appendSessionInfo("PaperPi Session");
    this.activeSessions.set(sm.getSessionId(), sm);
    return sm;
  }

  private buildSessionSnapshot(sm: SessionManager): SessionStateSnapshot {
    const entries = sm.getEntries();
    const activeLeafId = sm.getLeafId();
    const activePathIds = new Set(sm.getBranch().map((e) => e.id));

    const toolResultsByCallId = new Map<
      string,
      { text: string; isError: boolean }
    >();
    for (const entry of sm.buildContextEntries()) {
      if (entry.type === "message" && entry.message.role === "toolResult") {
        const tr = entry.message;
        const text = Array.isArray(tr.content)
          ? tr.content
              .filter((c): c is TextContent => c.type === "text")
              .map((c) => c.text)
              .join("\n")
          : "";
        toolResultsByCallId.set(tr.toolCallId, {
          text,
          isError: Boolean(tr.isError),
        });
      }
    }

    const metaByTargetId = new Map<string, StoredUserMessageMeta>();
    for (const entry of entries) {
      if (
        entry.type === "custom" &&
        entry.customType === "paperpi:message-meta" &&
        entry.data &&
        typeof entry.data === "object"
      ) {
        const meta = entry.data as Partial<StoredUserMessageMeta>;
        if (typeof meta.targetEntryId === "string") {
          metaByTargetId.set(meta.targetEntryId, {
            targetEntryId: meta.targetEntryId,
            displayText: typeof meta.displayText === "string" ? meta.displayText : "",
            references: Array.isArray(meta.references) ? meta.references : [],
          });
        }
      }
    }

    const messages: RenderedChatMessage[] = [];
    for (const entry of sm.buildContextEntries()) {
      if (entry.type !== "message") continue;
      const msg = entry.message;
      if (msg.role === "user") {
        let text = "";
        let images: string[] = [];
        if (typeof msg.content === "string") {
          text = msg.content;
        } else if (Array.isArray(msg.content)) {
          text = msg.content
            .filter((c): c is TextContent => c.type === "text")
            .map((c) => c.text)
            .join("\n");
          images = msg.content
            .filter((c): c is ImageContent => c.type === "image")
            .map((img) => `data:${img.mimeType};base64,${img.data}`);
        }
        const meta = metaByTargetId.get(entry.id);
        let references: ChatContextRefInput[] | undefined;
        if (meta) {
          text = meta.displayText;
          if (meta.references.length > 0) {
            references = meta.references.map(({ imageIndex, ...rest }) => ({
              ...rest,
              ...(typeof imageIndex === "number" && images[imageIndex]
                ? { imageBase64: images[imageIndex] }
                : {}),
            }));
          }
        }
        messages.push({
          id: entry.id,
          parentId: entry.parentId,
          role: "user",
          text,
          imagePreview: images[0],
          ...(images.length > 0 ? { images } : {}),
          ...(references && references.length > 0 ? { references } : {}),
          timestamp: msg.timestamp,
        });
      } else if (msg.role === "assistant") {
        const text = msg.content
          .filter((c): c is TextContent => c.type === "text")
          .map((c) => c.text)
          .join("");
        const calls = msg.content
          .filter((c) => c.type === "toolCall")
          .map((c) => {
            const res = toolResultsByCallId.get(c.id);
            return {
              id: c.id,
              name: c.name,
              args: c.arguments,
              result: res?.text,
              isError: res?.isError,
            };
          });
        messages.push({
          id: entry.id,
          parentId: entry.parentId,
          role: "assistant",
          text,
          toolCalls: calls.length > 0 ? calls : undefined,
          timestamp: msg.timestamp,
        });
      }
    }

    const parentIds = new Set(
      entries.map((e) => e.parentId).filter((p): p is string => Boolean(p)),
    );
    const leaves = entries.filter((e) => !parentIds.has(e.id));

    const branches: SessionBranchInfo[] = leaves.map((leaf, idx) => {
      const pathEntries = sm.getBranch(leaf.id);
      const msgEntries = pathEntries.filter(
        (e) =>
          e.type === "message" &&
          (e.message.role === "user" || e.message.role === "assistant"),
      );
      let label = sm.getLabel(leaf.id);
      if (!label) {
        for (let i = pathEntries.length - 1; i >= 0; i--) {
          const lbl = sm.getLabel(pathEntries[i].id);
          if (lbl) {
            label = lbl;
            break;
          }
        }
      }
      const firstUser = msgEntries.find(
        (e) => e.type === "message" && e.message.role === "user",
      );
      let preview = "New branch";
      if (firstUser && firstUser.type === "message" && "content" in firstUser.message) {
        const userMeta = metaByTargetId.get(firstUser.id);
        if (userMeta) {
          const display = formatInlineRefsForDisplay(
            userMeta.displayText,
            userMeta.references,
          ).trim();
          const refLabel = userMeta.references[0]?.label || "";
          preview = (display || refLabel || "New branch").slice(0, 48);
        } else {
          const c = firstUser.message.content;
          const rawPreview =
            typeof c === "string"
              ? c
              : c
                  .filter((x): x is TextContent => x.type === "text")
                  .map((x: TextContent) => x.text)
                  .join(" ");
          preview = extractCleanSessionPreview(rawPreview).slice(0, 48) || "New branch";
        }
      }
      const isActive =
        activeLeafId === leaf.id ||
        (activeLeafId !== null && activePathIds.has(leaf.id));

      return {
        leafId: leaf.id,
        label: label || (idx === 0 ? "main" : `branch-${idx + 1}`),
        messageCount: msgEntries.length,
        preview,
        active: isActive,
      };
    });

    if (branches.length === 0) {
      branches.push({
        leafId: activeLeafId || "root",
        label: "main",
        messageCount: 0,
        preview: "Ready",
        active: true,
      });
    }

    return {
      id: sm.getSessionId(),
      name: sm.getSessionName() || "PaperPi Session",
      activeLeafId,
      branches,
      messages,
    };
  }

  async listSessions(): Promise<
    Array<{ id: string; name: string; messageCount: number; modified: string; preview: string }>
  > {
    const ws = this.getEffectiveCwd();
    const sessionsDir = this.resolveSessionsDir();
    const persisted =
      sessionsDir && fs.existsSync(sessionsDir)
        ? await SessionManager.list(ws, sessionsDir)
        : [];

    const byId = new Map<
      string,
      { id: string; name: string; messageCount: number; modified: string; preview: string }
    >();

    for (const info of persisted) {
      const cleanPreview = extractCleanSessionPreview(info.firstMessage);
      const rawName = (info.name || "").trim();
      const displayName =
        !isDefaultSessionName(rawName)
          ? rawName
          : cleanPreview
            ? cleanPreview.length > 42
              ? `${cleanPreview.slice(0, 41)}…`
              : cleanPreview
            : rawName || "PaperPi Session";
      byId.set(info.id, {
        id: info.id,
        name: displayName,
        messageCount: info.messageCount,
        modified: info.modified.toISOString(),
        preview: cleanPreview,
      });
    }

    for (const [id, sm] of this.activeSessions.entries()) {
      if (sm.getCwd() !== ws) continue;
      if (!byId.has(id)) {
        const snap = this.buildSessionSnapshot(sm);
        const firstMsg = snap.messages[0];
        const formattedFirst = firstMsg
          ? formatInlineRefsForDisplay(firstMsg.text || "", firstMsg.references).trim()
          : "";
        const cleanPreview =
          formattedFirst || firstMsg?.references?.[0]?.label || "";
        byId.set(id, {
          id,
          name: snap.name,
          messageCount: snap.messages.length,
          modified: new Date().toISOString(),
          preview: cleanPreview.slice(0, 80),
        });
      }
    }

    if (byId.size === 0) {
      byId.set("draft-session", {
        id: "draft-session",
        name: "PaperPi Session",
        messageCount: 0,
        modified: new Date().toISOString(),
        preview: "",
      });
    }

    return [...byId.values()].sort((a, b) => b.modified.localeCompare(a.modified));
  }

  createSession(name?: string): SessionStateSnapshot {
    const ws = this.getEffectiveCwd();
    const sessionsDir = this.resolveSessionsDir();
    fs.mkdirSync(sessionsDir, { recursive: true });
    const sm = SessionManager.create(ws, sessionsDir);
    sm.appendSessionInfo(name?.trim() || "PaperPi Session");
    this.activeSessions.set(sm.getSessionId(), sm);
    return this.buildSessionSnapshot(sm);
  }

  renameSession(sessionId: string, name: string): SessionStateSnapshot | null {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error("Session name is required.");
    }
    if (sessionId === "draft-session") {
      return null;
    }
    const ws = this.getEffectiveCwd();
    const sessionsDir = this.resolveSessionsDir();
    const isCached = this.activeSessions.has(sessionId);
    const existingFile = isCached
      ? undefined
      : SessionManager.findById(ws, sessionId, sessionsDir);
    if (!isCached && (!existingFile || !fs.existsSync(existingFile))) {
      return null;
    }
    const sm = this.getOrOpenSessionManager(sessionId);
    sm.appendSessionInfo(trimmed);
    return this.buildSessionSnapshot(sm);
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    if (sessionId === "draft-session") {
      return true;
    }
    const ws = this.getEffectiveCwd();
    const sessionsDir = this.resolveSessionsDir();
    const cached = this.activeSessions.get(sessionId);
    const sessionFile =
      cached?.getSessionFile() ||
      SessionManager.findById(ws, sessionId, sessionsDir);
    this.activeSessions.delete(sessionId);
    if (sessionFile) {
      const resolvedDir = path.resolve(sessionsDir);
      const resolvedFile = path.resolve(sessionFile);
      if (
        resolvedFile.startsWith(resolvedDir + path.sep) &&
        fs.existsSync(resolvedFile)
      ) {
        await fsp.rm(resolvedFile, { force: true });
        return true;
      }
    }
    return Boolean(cached);
  }

  getSessionState(sessionId: string): SessionStateSnapshot {
    if (sessionId === "draft-session") {
      return {
        id: "draft-session",
        name: "PaperPi Session",
        activeLeafId: null,
        branches: [
          {
            leafId: "root",
            label: "main",
            messageCount: 0,
            preview: "Ready",
            active: true,
          },
        ],
        messages: [],
      };
    }
    const sm = this.getOrOpenSessionManager(sessionId);
    return this.buildSessionSnapshot(sm);
  }

  createBranch(
    sessionId: string,
    opts: { targetEntryId?: string; label?: string },
  ): SessionStateSnapshot {
    const sm = this.getOrOpenSessionManager(sessionId);
    const entries = sm.getEntries();
    if (!opts.targetEntryId || opts.targetEntryId === "root") {
      sm.resetLeaf();
    } else if (entries.some((e) => e.id === opts.targetEntryId)) {
      sm.branch(opts.targetEntryId);
      if (opts.label?.trim()) {
        sm.appendLabelChange(opts.targetEntryId, opts.label.trim());
      }
    }
    return this.buildSessionSnapshot(sm);
  }

  switchBranch(sessionId: string, leafId: string): SessionStateSnapshot {
    const sm = this.getOrOpenSessionManager(sessionId);
    if (leafId === "root") {
      sm.resetLeaf();
    } else if (sm.getEntry(leafId)) {
      sm.branch(leafId);
    }
    return this.buildSessionSnapshot(sm);
  }

  async streamChatTurn(
    params: {
      sessionId: string;
      message: string;
      mode: "write" | "read";
      skillId?: string;
      contextFiles?: string[];
      references?: ChatContextRefInput[];
      regionImageBase64?: string;
      regionLabel?: string;
      modelOverride?: string;
    },
    emit: (event: Record<string, unknown>) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const mr = await this.getModelRuntime();
    const active = this.resolveActiveSelection(mr);
    const providerId = active.providerId;
    const modelId = params.modelOverride || active.modelId;
    const model = this.resolveModelObject(mr, providerId, modelId);

    if (!model) {
      emit({
        type: "error",
        code: "MODEL_NOT_FOUND",
        message: `Model "${modelId}" was not found under "${providerId}".`,
      });
      return;
    }

    if (!(await this.hasAuthForModel(mr, model))) {
      emit({
        type: "error",
        code: "NO_API_KEY",
        message: `No Pi credential configured for "${providerId}". Open Extensions -> Models to configure Pi auth.`,
      });
      return;
    }

    const ws = this.config.getWorkspaceRoot();
    const effectiveCwd = ws || os.homedir();
    const agentDir = getAgentDir();
    const sm = this.getOrOpenSessionManager(params.sessionId);

    const chatBefore = await this.eventBus.runPipe("chat:before", {
      mode: params.mode,
      message: params.message,
      systemAddons: [],
    });

    const allSkills = ws ? await this.skills.listSkills(ws) : [];
    const activeSkills = allSkills.filter((s) => s.enabled);
    const selectedSkill = params.skillId
      ? allSkills.find((s) => s.id === params.skillId)
      : undefined;

    const systemPromptLines = [
      `You are PaperPi, an academic research & LaTeX writing co-pilot operating inside workspace "${path.basename(effectiveCwd)}".`,
      "Be concise, mathematically precise, and preserve LaTeX citations and equations.",
    ];
    if (selectedSkill) {
      systemPromptLines.push(`\n## Selected Skill: ${selectedSkill.name}\n${selectedSkill.content}`);
    } else if (activeSkills.length > 0) {
      const relevant = activeSkills.filter(
        (s) => s.scope === "both" || s.scope === params.mode,
      );
      if (relevant.length > 0) {
        systemPromptLines.push(
          "\n## Active Academic Skills\n" +
            relevant.map((s) => `### ${s.name}\n${s.content}`).join("\n\n"),
        );
      }
    }
    if (chatBefore.systemAddons.length > 0) {
      systemPromptLines.push(chatBefore.systemAddons.join("\n\n"));
    }

    const activePiFactories = this.pluginHost.getActivePiExtensionFactories();
    const piExtensionToolNames = this.pluginHost.getPiExtensionToolNames();

    const loader = new DefaultResourceLoader({
      cwd: effectiveCwd,
      agentDir,
      noPromptTemplates: true,
      noThemes: true,
      noSkills: true,
      extensionFactories: activePiFactories,
      noExtensions: true,
      appendSystemPrompt: [systemPromptLines.join("\n")],
    });
    await loader.reload();

    const pluginTools: ToolDefinition[] = this.buildPluginTools(piExtensionToolNames);

    const contextFileSnippets: string[] = [];
    if (ws && params.contextFiles && params.contextFiles.length > 0) {
      for (const rel of params.contextFiles.slice(0, 4)) {
        try {
          const abs = path.resolve(ws, rel.replace(/^\/+/, ""));
          if (abs.startsWith(ws + path.sep) && fs.existsSync(abs)) {
            const txt = await fsp.readFile(abs, "utf8");
            contextFileSnippets.push(
              `--- Context file: ${rel} ---\n${txt.slice(0, 6000)}`,
            );
          }
        } catch {
          // ignore unreadable context file
        }
      }
    }

    const { promptText, images, storedMeta } = buildChatTurnPrompt({
      message: params.message || "",
      contextFileSnippets,
      references: params.references,
      legacyRegionLabel: params.regionLabel,
      legacyRegionImageBase64: params.regionImageBase64,
    });

    const thinkingLevel = this.createSettingsManager().getDefaultThinkingLevel();
    const { session } = await createAgentSession({
      cwd: effectiveCwd,
      agentDir,
      modelRuntime: mr,
      model,
      thinkingLevel,
      tools: ["read", "edit", "write", "grep", "find", "ls"],
      customTools: pluginTools,
      resourceLoader: loader,
      sessionManager: sm,
      settingsManager: SettingsManager.inMemory(),
    });

    const onAbort = () => {
      void session.abort();
    };
    signal?.addEventListener("abort", onAbort);

    let fullText = "";
    const unsub = session.subscribe((ev: AgentSessionEvent) => {
      if (
        ev.type === "message_update" &&
        ev.assistantMessageEvent.type === "text_delta"
      ) {
        fullText += ev.assistantMessageEvent.delta;
        emit({
          type: "delta",
          delta: ev.assistantMessageEvent.delta,
          text: fullText,
        });
      } else if (ev.type === "tool_execution_start") {
        emit({
          type: "tool_start",
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          args: ev.args,
        });
      } else if (ev.type === "tool_execution_end") {
        emit({
          type: "tool_end",
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          isError: ev.isError,
          durationMs: ev.durationMs,
          result: ev.result,
        });
      }
    });

    const prevEntryCount = sm.getEntryCount();
    let metaPersisted = false;
    const persistTurnMetadata = () => {
      if (metaPersisted) return;
      metaPersisted = true;
      const entriesAfter = sm.getEntries();
      const userEntry = entriesAfter
        .slice(prevEntryCount)
        .find((e) => e.type === "message" && e.message.role === "user");
      if (
        userEntry &&
        (storedMeta.references.length > 0 || storedMeta.displayText !== promptText)
      ) {
        const metaPayload: StoredUserMessageMeta = {
          targetEntryId: userEntry.id,
          displayText: storedMeta.displayText,
          references: storedMeta.references,
        };
        sm.appendCustomEntry("paperpi:message-meta", metaPayload);
      }
      if (isDefaultSessionName(sm.getSessionName())) {
        const autoName = deriveAutoSessionName(params.message || "", params.references);
        if (autoName && !isDefaultSessionName(autoName)) {
          sm.appendSessionInfo(autoName);
        }
      }
    };

    try {
      await session.prompt(promptText, {
        images: images.length > 0 ? images : undefined,
      });
      persistTurnMetadata();
      const replyText = session.getLastAssistantText() ?? fullText;
      emit({
        type: "done",
        text: replyText,
        session: this.buildSessionSnapshot(sm),
      });
    } catch (err) {
      persistTurnMetadata();
      emit({
        type: "error",
        code: "AGENT_ERROR",
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      signal?.removeEventListener("abort", onAbort);
      unsub();
      session.dispose();
    }
  }

  // --- Pi CLI Native Login / Logout Session Manager ---

  private buildLoginSnapshot(
    session: ActiveLoginSession,
  ): PiLoginSessionSnapshot {
    return {
      sessionId: session.sessionId,
      providerId: session.providerId,
      providerName: session.providerName,
      authType: session.authType,
      title: session.title,
      done: session.done,
      events: [...session.events],
      pendingPrompt: session.pendingPrompt?.payload ?? null,
    };
  }

  async startLogin(opts: {
    providerId: string;
    authType: AuthType;
    autoSelect?: boolean;
  }): Promise<PiLoginSessionSnapshot> {
    const providerId = opts.providerId.trim();
    const authType = opts.authType;
    if (!providerId) {
      throw new Error("providerId is required.");
    }
    if (authType !== "oauth" && authType !== "api_key") {
      throw new Error(`Invalid authType "${String(authType)}".`);
    }

    // Re-sync proxy before OAuth / API-key login in case VPN/system proxy changed
    this.syncHttpProxy();

    const mr = await this.getModelRuntime();
    const provider = mr.getProvider(providerId);
    if (!provider) {
      throw new Error(`Provider "${providerId}" not found in Pi runtime.`);
    }

    if (authType === "oauth" && !provider.auth.oauth) {
      throw new Error(`Provider "${provider.name}" does not support OAuth login.`);
    }
    if (authType === "api_key" && !provider.auth.apiKey) {
      throw new Error(`Provider "${provider.name}" does not support API key login.`);
    }

    const title =
      authType === "oauth"
        ? provider.auth.oauth?.loginLabel || `Login to ${provider.name}`
        : provider.auth.apiKey?.name || `Login to ${provider.name}`;

    const sessionId = crypto.randomUUID();
    const ac = new AbortController();
    const session: ActiveLoginSession = {
      sessionId,
      providerId,
      providerName: provider.name,
      authType,
      title,
      abortController: ac,
      events: [],
      listeners: new Set(),
      pendingPrompt: null,
      done: false,
      seq: 0,
    };
    this.loginSessions.set(sessionId, session);

    const pushEvent = (
      ev:
        | Omit<Extract<PiLoginEvent, { type: "started" }>, "seq" | "ts">
        | Omit<Extract<PiLoginEvent, { type: "auth_url" }>, "seq" | "ts">
        | Omit<Extract<PiLoginEvent, { type: "device_code" }>, "seq" | "ts">
        | Omit<Extract<PiLoginEvent, { type: "info" }>, "seq" | "ts">
        | Omit<Extract<PiLoginEvent, { type: "progress" }>, "seq" | "ts">
        | Omit<Extract<PiLoginEvent, { type: "prompt" }>, "seq" | "ts">
        | Omit<Extract<PiLoginEvent, { type: "prompt_answered" }>, "seq" | "ts">
        | Omit<Extract<PiLoginEvent, { type: "prompt_dismissed" }>, "seq" | "ts">
        | Omit<Extract<PiLoginEvent, { type: "done" }>, "seq" | "ts">,
    ) => {
      const full = {
        ...ev,
        seq: ++session.seq,
        ts: Date.now(),
      } as PiLoginEvent;
      session.events.push(full);
      for (const listener of [...session.listeners]) {
        try {
          listener(full);
        } catch {
          // ignore listener errors
        }
      }
      return full;
    };

    const scheduleCleanup = () => {
      if (session.cleanupTimer) clearTimeout(session.cleanupTimer);
      session.cleanupTimer = setTimeout(() => {
        this.loginSessions.delete(sessionId);
      }, 5 * 60_000);
      session.cleanupTimer.unref();
    };

    pushEvent({
      type: "started",
      providerId,
      providerName: provider.name,
      authType,
      title,
    });

    // Ambient-only API-key provider (configured externally via env vars / credential files)
    if (authType === "api_key" && !provider.auth.apiKey?.login) {
      pushEvent({
        type: "info",
        message: `${provider.auth.apiKey?.name || "Authentication"} is configured outside PaperPi (via environment variables or external credential files).`,
      });
      session.done = true;
      pushEvent({
        type: "done",
        ok: true,
        ambient: true,
        providerId,
        providerName: provider.name,
        authType,
        message: `${provider.name} uses external/ambient credentials.`,
      });
      scheduleCleanup();
      return this.buildLoginSnapshot(session);
    }

    const activeBefore = this.resolveActiveSelection(mr);
    const activeModelBefore = this.resolveModelObject(
      mr,
      activeBefore.providerId,
      activeBefore.modelId,
    );
    const wasReadyBefore = activeModelBefore
      ? await this.hasAuthForModel(mr, activeModelBefore)
      : mr.hasConfiguredAuth(activeBefore.providerId);

    const interaction: AuthInteraction = {
      signal: ac.signal,
      notify(event: AuthEvent) {
        if (event.type === "auth_url") {
          pushEvent({
            type: "auth_url",
            url: event.url,
            instructions: event.instructions,
          });
        } else if (event.type === "device_code") {
          pushEvent({
            type: "device_code",
            userCode: event.userCode,
            verificationUri: event.verificationUri,
            openBrowserOnConfirm: event.openBrowserOnConfirm,
            copyCodeOnConfirm: event.copyCodeOnConfirm,
            intervalSeconds: event.intervalSeconds,
            expiresInSeconds: event.expiresInSeconds,
          });
        } else if (event.type === "info") {
          pushEvent({
            type: "info",
            message: event.message,
            links: event.links,
          });
        } else if (event.type === "progress") {
          pushEvent({
            type: "progress",
            message: event.message,
          });
        }
      },
      prompt(prompt: AuthPrompt): Promise<string> {
        if (ac.signal.aborted || prompt.signal?.aborted) {
          return Promise.reject(new Error("Login cancelled"));
        }

        const promptId = crypto.randomUUID();
        const payload: PiLoginPromptPayload = {
          promptId,
          promptType: prompt.type,
          message: prompt.message,
          placeholder: "placeholder" in prompt ? prompt.placeholder : undefined,
          options: prompt.type === "select" ? [...prompt.options] : undefined,
        };

        const promise = new Promise<string>((resolve, reject) => {
          let settled = false;
          const cleanup = () => {
            ac.signal.removeEventListener("abort", onSessionAbort);
            prompt.signal?.removeEventListener("abort", onPromptAbort);
          };
          const onSessionAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            if (session.pendingPrompt?.promptId === promptId) {
              session.pendingPrompt = null;
            }
            reject(new Error("Login cancelled"));
          };
          const onPromptAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            if (session.pendingPrompt?.promptId === promptId) {
              session.pendingPrompt = null;
            }
            // Callback server won the race — dismiss only this prompt, keep login alive!
            if (!ac.signal.aborted) {
              pushEvent({ type: "prompt_dismissed", promptId });
            }
            reject(new Error("Login cancelled"));
          };

          ac.signal.addEventListener("abort", onSessionAbort, { once: true });
          prompt.signal?.addEventListener("abort", onPromptAbort, { once: true });

          session.pendingPrompt = {
            promptId,
            payload,
            resolve: (val: string) => {
              if (settled) return;
              settled = true;
              cleanup();
              if (session.pendingPrompt?.promptId === promptId) {
                session.pendingPrompt = null;
              }
              resolve(val);
            },
            reject: (err?: unknown) => {
              if (settled) return;
              settled = true;
              cleanup();
              if (session.pendingPrompt?.promptId === promptId) {
                session.pendingPrompt = null;
              }
              reject(err);
            },
            cleanup,
          };
        });

        pushEvent({ type: "prompt", prompt: payload });
        return promise;
      },
    };

    void (async () => {
      try {
        const sm = this.createSettingsManager();
        await mr.login(providerId, authType, interaction, {
          getDeviceId: () => {
            const id = sm.getOrCreateDeviceId();
            void sm.flush();
            return id;
          },
        });

        pushEvent({
          type: "progress",
          message: "Credentials saved. Refreshing model catalog…",
        });

        let warning: string | undefined;
        if (process.env.PI_OFFLINE === undefined) {
          try {
            const res = await mr.refresh({
              providers: [providerId],
              allowNetwork: true,
              signal: AbortSignal.any([ac.signal, AbortSignal.timeout(15_000)]),
            });
            if (res.aborted) {
              warning =
                "Model catalog refresh timed out; using cached models.";
            } else if (res.errors.size > 0) {
              warning =
                "Model catalog could not be refreshed; using cached models.";
            }
          } catch (refreshErr) {
            if (!ac.signal.aborted) {
              warning = `Model catalog could not be refreshed: ${
                refreshErr instanceof Error
                  ? refreshErr.message
                  : String(refreshErr)
              }`;
            }
          }
        }

        let selectedModel: string | undefined;
        if (opts.autoSelect !== false || !wasReadyBefore) {
          selectedModel = this.pickPreferredModelForProvider(mr, providerId);
          if (selectedModel) {
            sm.setDefaultModelAndProvider(providerId, selectedModel);
          }
        }
        await sm.flush();

        this.pushClientEvent?.("pi:auth-updated", {
          providerId,
          action: "login",
          authType,
        });

        const message =
          authType === "oauth"
            ? provider.auth.oauth?.signedInLabel ??
              `Logged in to ${provider.name}`
            : `Saved API key for ${provider.name}`;

        session.done = true;
        pushEvent({
          type: "done",
          ok: true,
          providerId,
          providerName: provider.name,
          authType,
          message,
          warning,
          selectedProvider: selectedModel ? providerId : undefined,
          selectedModel,
          authPath: path.join(getAgentDir(), "auth.json"),
        });
      } catch (err) {
        if (session.pendingPrompt) {
          session.pendingPrompt.cleanup();
          session.pendingPrompt = null;
        }
        const msg = err instanceof Error ? err.message : String(err);
        session.done = true;
        if (err instanceof CredentialSynchronizationError) {
          pushEvent({
            type: "done",
            ok: false,
            cancelled: false,
            providerId,
            providerName: provider.name,
            authType,
            message: `Credentials saved for ${provider.name}, but local model state could not be synchronized: ${msg}`,
          });
        } else if (ac.signal.aborted || msg === "Login cancelled") {
          pushEvent({
            type: "done",
            ok: false,
            cancelled: true,
            providerId,
            providerName: provider.name,
            authType,
            message: "Login cancelled",
          });
        } else {
          pushEvent({
            type: "done",
            ok: false,
            cancelled: false,
            providerId,
            providerName: provider.name,
            authType,
            message: msg,
          });
        }
      } finally {
        scheduleCleanup();
      }
    })();

    return this.buildLoginSnapshot(session);
  }

  getLoginSessionSnapshot(sessionId: string): PiLoginSessionSnapshot | null {
    const session = this.loginSessions.get(sessionId);
    return session ? this.buildLoginSnapshot(session) : null;
  }

  subscribeLoginSession(
    sessionId: string,
    listener: (ev: PiLoginEvent) => void,
  ): (() => void) | null {
    const session = this.loginSessions.get(sessionId);
    if (!session) return null;
    for (const ev of session.events) {
      listener(ev);
    }
    if (!session.done) {
      session.listeners.add(listener);
    }
    return () => {
      session.listeners.delete(listener);
    };
  }

  submitLoginPrompt(sessionId: string, promptId: string, value: string): void {
    const session = this.loginSessions.get(sessionId);
    if (!session) {
      throw new Error(`Login session "${sessionId}" not found.`);
    }
    if (session.done || !session.pendingPrompt) {
      throw new Error("No active prompt for this login session.");
    }
    if (session.pendingPrompt.promptId !== promptId) {
      throw new Error("Prompt ID mismatch or prompt already answered.");
    }
    const pending = session.pendingPrompt;
    pending.resolve(value);
    const ack: PiLoginEvent = {
      seq: ++session.seq,
      ts: Date.now(),
      type: "prompt_answered",
      promptId,
    };
    session.events.push(ack);
    for (const listener of [...session.listeners]) {
      try {
        listener(ack);
      } catch {
        // ignore listener errors
      }
    }
  }

  cancelLogin(sessionId: string): boolean {
    const session = this.loginSessions.get(sessionId);
    if (!session) return false;
    if (!session.done) {
      session.abortController.abort(new Error("Login cancelled"));
      if (session.pendingPrompt) {
        session.pendingPrompt.reject(new Error("Login cancelled"));
        session.pendingPrompt = null;
      }
    }
    return true;
  }

  async logoutProvider(providerId: string): Promise<{
    ok: boolean;
    providerId: string;
    providerName: string;
    authType?: "api_key" | "oauth";
    message: string;
    status: Awaited<ReturnType<PiRuntime["getStatus"]>>;
  }> {
    const cleanId = providerId.trim();
    if (!cleanId) {
      throw new Error("providerId is required.");
    }
    const mr = await this.getModelRuntime();
    const stored = await mr
      .listCredentials({ signal: AbortSignal.timeout(10_000) })
      .catch(() => [] as ReadonlyArray<{ providerId: string; type: "api_key" | "oauth" }>);
    const credInfo = stored.find((c) => c.providerId === cleanId);
    const providerName = mr.getProvider(cleanId)?.name || cleanId;

    await mr.logout(cleanId, { signal: AbortSignal.timeout(15_000) });

    this.pushClientEvent?.("pi:auth-updated", {
      providerId: cleanId,
      action: "logout",
    });

    const message =
      credInfo?.type === "oauth"
        ? `Logged out of ${providerName}`
        : `Removed stored API key for ${providerName}. Environment variables and models.json config are unchanged.`;

    return {
      ok: true,
      providerId: cleanId,
      providerName,
      authType: credInfo?.type,
      message,
      status: await this.getStatus(),
    };
  }

  async shutdown(): Promise<void> {
    for (const session of this.loginSessions.values()) {
      if (session.cleanupTimer) {
        clearTimeout(session.cleanupTimer);
        session.cleanupTimer = undefined;
      }
      if (!session.done) {
        session.abortController.abort(new Error("Server shutting down"));
      }
      if (session.pendingPrompt) {
        session.pendingPrompt.reject(new Error("Server shutting down"));
        session.pendingPrompt = null;
      }
      session.listeners.clear();
    }
    this.loginSessions.clear();

    if (this.modelRuntimePromise) {
      try {
        const mr = await this.modelRuntimePromise;
        await mr.settleCredentialWrites();
      } catch {
        // ignore shutdown errors
      }
    }
  }
}
