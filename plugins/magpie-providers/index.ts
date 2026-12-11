import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Api } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { definePaperPiSurface } from "../../sdk/index.ts";

interface RawMagpieProvider {
  id?: string;
  name?: string;
  preset?: string;
  key?: string;
  baseAPI?: string;
  anthropic?: string;
  chat?: string;
  responses?: string;
  gemini?: string;
  off?: boolean;
  models?: string[];
  pickedFrom?: string[];
}

interface RawMagpieProvidersFile {
  providers?: RawMagpieProvider[];
  groups?: Array<{
    id?: string;
    name?: string;
    members?: string[];
  }>;
}

interface RawMagpiePluginProvider {
  id?: string;
  name?: string;
  signedIn?: boolean;
  models?: Array<{
    id?: string;
    name?: string;
    context?: number;
    reasoning?: boolean;
    image?: boolean;
  }>;
}

interface RawMagpieGateway {
  addr?: string;
}

const DEFAULT_GOOGLE_MODELS = [
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
];

function getMagpieConfigDir(): string {
  return path.resolve(
    process.env.MAGPIE_CONFIG_DIR || path.join(os.homedir(), ".config", "magpie"),
  );
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function escapePiConfigLiteral(secret: string): string {
  return secret.replace(/\$/g, "$$$$").replace(/^!/, "$!");
}

function inferVisionSupport(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  if (lower.includes("deepseek-v") && !lower.includes("vl")) return false;
  return (
    lower.includes("claude") ||
    lower.includes("gpt-") ||
    lower.includes("gemini") ||
    lower.includes("grok") ||
    lower.includes("vl") ||
    lower.includes("vision") ||
    lower.includes("glm-5.4") ||
    lower.includes("glm-5.3-flash")
  );
}

function inferReasoningSupport(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return (
    lower.includes("opus") ||
    lower.includes("sonnet") ||
    lower.includes("gpt-6") ||
    lower.includes("gpt-5") ||
    lower.includes("o1") ||
    lower.includes("o3") ||
    lower.includes("o4") ||
    lower.includes("r1") ||
    lower.includes("reason") ||
    lower.includes("pro") ||
    lower.includes("thinking") ||
    lower.includes("grok-4") ||
    lower.includes("glm-5")
  );
}

function inferContextWindow(modelId: string): number {
  const lower = modelId.toLowerCase();
  if (lower.includes("500k")) return 500_000;
  if (lower.includes("gemini")) return 1_000_000;
  if (lower.includes("claude")) return 200_000;
  if (lower.includes("grok")) return 256_000;
  return 128_000;
}

function resolveApiAndBaseUrl(
  p: RawMagpieProvider,
): { api: Api; baseUrl: string } | null {
  const baseApi = (p.baseAPI || "").trim().toLowerCase();
  if (baseApi === "anthropic" && p.anthropic?.trim()) {
    return { api: "anthropic-messages", baseUrl: p.anthropic.trim() };
  }
  if (baseApi === "responses" && p.responses?.trim()) {
    return { api: "openai-responses", baseUrl: p.responses.trim() };
  }
  if (baseApi === "chat" && p.chat?.trim()) {
    return { api: "openai-completions", baseUrl: p.chat.trim() };
  }
  if (!baseApi && p.anthropic?.trim() && p.preset !== "google") {
    return { api: "anthropic-messages", baseUrl: p.anthropic.trim() };
  }
  if (p.preset === "google" && p.gemini?.trim()) {
    return { api: "google-generative-ai", baseUrl: p.gemini.trim() };
  }
  if (p.responses?.trim()) {
    return { api: "openai-responses", baseUrl: p.responses.trim() };
  }
  if (p.chat?.trim()) {
    return { api: "openai-completions", baseUrl: p.chat.trim() };
  }
  if (p.gemini?.trim()) {
    return { api: "google-generative-ai", baseUrl: p.gemini.trim() };
  }
  return null;
}

function collectMagpieProviderSummaries() {
  const configDir = getMagpieConfigDir();
  const providersFile = path.join(configDir, "providers.json");
  const pluginProvidersFile = path.join(configDir, "plugin-providers.json");
  const gatewayFile = path.join(configDir, "gateway.json");

  const detected = fs.existsSync(providersFile) || fs.existsSync(pluginProvidersFile);
  const summaries: Array<{
    id: string;
    name: string;
    api: Api;
    baseUrl: string;
    modelCount: number;
  }> = [];

  if (!detected) {
    return { detected, configDir, summaries };
  }

  const rawData = readJsonSafe<RawMagpieProvidersFile>(providersFile);
  for (const p of rawData?.providers || []) {
    const rawId = (p.id || "").trim();
    const key = (p.key || "").trim();
    if (!rawId || p.off === true || !key) continue;
    const conn = resolveApiAndBaseUrl(p);
    if (!conn) continue;
    const count =
      (p.models?.length || 0) +
      Math.min(60, p.pickedFrom?.length || 0) +
      (p.preset === "google" ? DEFAULT_GOOGLE_MODELS.length : 0);
    summaries.push({
      id: `magpie:${rawId}`,
      name: `Magpie · ${(p.name || "").trim() || rawId}`,
      api: conn.api,
      baseUrl: conn.baseUrl,
      modelCount: Math.max(1, count),
    });
  }

  const gatewayData = readJsonSafe<RawMagpieGateway>(gatewayFile);
  const pluginProviders = readJsonSafe<RawMagpiePluginProvider[]>(pluginProvidersFile);
  if (gatewayData?.addr?.trim() && Array.isArray(pluginProviders)) {
    const count = pluginProviders
      .filter((pp) => pp?.signedIn && pp.id)
      .reduce((acc, pp) => acc + (pp.models?.length || 0), 0);
    if (count > 0) {
      summaries.push({
        id: "magpie:gateway",
        name: "Magpie · Local Gateway (OAuth)",
        api: "openai-completions",
        baseUrl: `http://${gatewayData.addr.trim()}/v1`,
        modelCount: count,
      });
    }
  }

  return { detected, configDir, summaries };
}

// Level 0: 100% Standard Pi Extension (works standalone in `pi` CLI via ~/.pi/agent/extensions too)
export default function (pi: ExtensionAPI) {
  const configDir = getMagpieConfigDir();
  const providersFile = path.join(configDir, "providers.json");
  const pluginProvidersFile = path.join(configDir, "plugin-providers.json");
  const gatewayFile = path.join(configDir, "gateway.json");

  const rawData = readJsonSafe<RawMagpieProvidersFile>(providersFile);
  const rawProviders = Array.isArray(rawData?.providers) ? rawData.providers : [];
  const groups = Array.isArray(rawData?.groups) ? rawData.groups : [];

  for (const p of rawProviders) {
    const rawId = (p.id || "").trim();
    const rawKey = (p.key || "").trim();
    if (!rawId || p.off === true || !rawKey) continue;

    const conn = resolveApiAndBaseUrl(p);
    if (!conn) continue;

    const seenModels = new Set<string>();
    const models: ProviderModelConfig[] = [];
    const pushModel = (
      rawModelId: string,
      opts?: { name?: string; reasoning?: boolean; vision?: boolean; contextWindow?: number },
    ) => {
      const cleanId = rawModelId.trim();
      if (!cleanId || seenModels.has(cleanId)) return;
      seenModels.add(cleanId);
      models.push({
        id: cleanId,
        name: opts?.name || cleanId,
        api: conn.api,
        baseUrl: conn.baseUrl,
        reasoning: opts?.reasoning ?? inferReasoningSupport(cleanId),
        input: opts?.vision ?? inferVisionSupport(cleanId) ? ["text", "image"] : ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: opts?.contextWindow ?? inferContextWindow(cleanId),
        maxTokens: 16_384,
      });
    };

    for (const m of p.models || []) pushModel(m);
    for (const m of (p.pickedFrom || []).slice(0, 60)) pushModel(m);

    if (p.preset === "google") {
      for (const g of groups) {
        for (const member of g.members || []) {
          if (member.startsWith("google/models/")) {
            pushModel(member.slice("google/models/".length));
          } else if (member.startsWith("google/")) {
            pushModel(member.slice("google/".length));
          }
        }
      }
      for (const gm of DEFAULT_GOOGLE_MODELS) {
        pushModel(gm);
      }
    }

    if (models.length === 0) pushModel(rawId);

    const displayName = (p.name || "").trim() || rawId;
    pi.registerProvider(`magpie:${rawId}`, {
      name: `Magpie · ${displayName}`,
      baseUrl: conn.baseUrl,
      api: conn.api,
      apiKey: escapePiConfigLiteral(rawKey),
      models,
    });
  }

  const gatewayData = readJsonSafe<RawMagpieGateway>(gatewayFile);
  const gatewayAddr = gatewayData?.addr?.trim();
  const pluginProviders = readJsonSafe<RawMagpiePluginProvider[]>(pluginProvidersFile);

  if (gatewayAddr && Array.isArray(pluginProviders)) {
    const gatewayModels: ProviderModelConfig[] = [];
    const seenGw = new Set<string>();
    const gwBaseUrl = `http://${gatewayAddr}/v1`;
    for (const pp of pluginProviders) {
      if (!pp?.signedIn || !pp.id) continue;
      for (const m of pp.models || []) {
        if (!m?.id) continue;
        const fullId = `${pp.id}/${m.id}`;
        if (seenGw.has(fullId)) continue;
        seenGw.add(fullId);
        gatewayModels.push({
          id: fullId,
          name: m.name ? `${pp.name || pp.id} · ${m.name}` : fullId,
          api: "openai-completions",
          baseUrl: gwBaseUrl,
          reasoning: m.reasoning ?? inferReasoningSupport(m.id),
          input: m.image ?? inferVisionSupport(m.id) ? ["text", "image"] : ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: m.context || inferContextWindow(m.id),
          maxTokens: 16_384,
        });
      }
    }

    if (gatewayModels.length > 0) {
      pi.registerProvider("magpie:gateway", {
        name: "Magpie · Local Gateway (OAuth)",
        baseUrl: gwBaseUrl,
        api: "openai-completions",
        apiKey: "magpie-local",
        models: gatewayModels,
      });
    }
  }

  pi.registerTool({
    name: "magpie_list_providers",
    label: "List Magpie Pi Providers",
    description:
      "Inspect providers bridged read-only from ~/.config/magpie into Pi via ExtensionAPI.registerProvider().",
    parameters: Type.Object({}),
    async execute() {
      const info = collectMagpieProviderSummaries();
      return {
        content: [{ type: "text", text: JSON.stringify(info, null, 2) }],
        details: info,
      };
    },
  });
}

// Level 1A: Minimal PaperPi metadata wrapper (zero core coupling; toggleable as a LEGO block)
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "magpie-providers",
    name: "Magpie Provider Bridge",
    version: "0.2.0",
    description:
      "Standard Pi extension registering providers from ~/.config/magpie natively into Pi via pi.registerProvider().",
    builtin: true,
  },
  setup(api) {
    api.registerUI({
      i18n: {
        "zh-CN": {
          textOverrides: {
            "Magpie Provider Bridge": "Magpie 供应商桥接扩展",
            "Standard Pi extension registering providers from ~/.config/magpie natively into Pi via pi.registerProvider().":
              "标准 Pi 扩展：通过原生 pi.registerProvider() 自动将 ~/.config/magpie 中的供应商同步到 Pi。",
          },
        },
      },
    });
    api.registerRoute("GET", "/status", () => collectMagpieProviderSummaries());
  },
});
