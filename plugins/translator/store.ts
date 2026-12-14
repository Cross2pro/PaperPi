import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  PiCustomModelSource,
  PiHarnessApiProtocol,
  PiModelTarget,
} from "../../sdk/index.ts";

export type TranslationStyle = "academic" | "natural" | "concise" | "latex";
export type TranslationSourceMode = "default" | "pi-provider" | "custom";
export type TranslationHarnessMode = "fast" | "agent";

export interface CustomTranslationSource {
  id: string;
  name: string;
  api: PiHarnessApiProtocol;
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  headers?: Record<string, string>;
  vision: boolean;
}

export type PublicCustomTranslationSource = Omit<CustomTranslationSource, "apiKey"> & {
  hasApiKey: boolean;
  apiKeyMasked: string;
};

export interface TranslatorConfig {
  sourceMode: TranslationSourceMode;
  piProviderId: string;
  piModelId: string;
  activeCustomSourceId: string;
  harnessMode: TranslationHarnessMode;
  defaultSourceLang: string;
  defaultTargetLang: string;
  defaultStyle: TranslationStyle;
  preserveLatex: boolean;
  customSources: CustomTranslationSource[];
}

export type PublicTranslatorConfig = Omit<TranslatorConfig, "customSources"> & {
  customSources: PublicCustomTranslationSource[];
};

export interface GlossaryEntry {
  id: string;
  source: string;
  target: string;
  note?: string;
}

export interface TranslationHistoryItem {
  id: string;
  createdAt: string;
  sourceText: string;
  translatedText: string;
  sourceLang: string;
  targetLang: string;
  style: TranslationStyle;
  harnessMode: TranslationHarnessMode;
  providerLabel: string;
  modelId: string;
  latencyMs?: number;
  hasImage?: boolean;
  paperTitle?: string;
  page?: number;
}

export interface CustomTranslationSourceInput {
  id?: string;
  name: string;
  api: PiHarnessApiProtocol;
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  clearApiKey?: boolean;
  headers?: Record<string, string> | null;
  vision?: boolean;
}

export interface TranslatorTargetOverride {
  target?: PiModelTarget;
  sourceMode?: TranslationSourceMode;
  piProviderId?: string;
  piModelId?: string;
  customSourceId?: string;
  customSource?: Partial<CustomTranslationSourceInput>;
}

const VALID_APIS = new Set<PiHarnessApiProtocol>([
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
]);

const VALID_STYLES = new Set<TranslationStyle>([
  "academic",
  "natural",
  "concise",
  "latex",
]);

const VALID_SOURCE_MODES = new Set<TranslationSourceMode>([
  "default",
  "pi-provider",
  "custom",
]);

const DEFAULT_CONFIG: TranslatorConfig = {
  sourceMode: "default",
  piProviderId: "",
  piModelId: "",
  activeCustomSourceId: "",
  harnessMode: "fast",
  defaultSourceLang: "Auto",
  defaultTargetLang: "Chinese (Simplified)",
  defaultStyle: "academic",
  preserveLatex: true,
  customSources: [],
};

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function getStateDir(): string {
  return path.resolve(
    process.env.PAPERPI_STATE_DIR?.trim() || path.join(os.homedir(), ".paperpi"),
  );
}

export function getTranslatorConfigPath(): string {
  return path.join(getStateDir(), "translator.json");
}

function getGlossaryFilePath(workspaceRoot: string): string {
  if (workspaceRoot?.trim()) {
    return path.join(
      path.resolve(workspaceRoot),
      ".paperpi",
      "translator",
      "glossary.json",
    );
  }
  return path.join(getStateDir(), "translator-glossary.json");
}

function getHistoryFilePath(workspaceRoot: string): string {
  if (workspaceRoot?.trim()) {
    return path.join(
      path.resolve(workspaceRoot),
      ".paperpi",
      "translator",
      "history.json",
    );
  }
  return path.join(getStateDir(), "translator-history.json");
}

function normalizeHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const cleanKey = k.trim();
    if (!cleanKey || v === undefined || v === null) continue;
    out[cleanKey] = String(v).trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeCustomSource(raw: unknown): CustomTranslationSource | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : "";
  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  const apiRaw = typeof obj.api === "string" ? obj.api.trim() : "openai-completions";
  const api: PiHarnessApiProtocol = VALID_APIS.has(apiRaw as PiHarnessApiProtocol)
    ? (apiRaw as PiHarnessApiProtocol)
    : "openai-completions";
  const baseUrl = typeof obj.baseUrl === "string" ? obj.baseUrl.trim() : "";
  const modelId = typeof obj.modelId === "string" ? obj.modelId.trim() : "";
  if (!id || !baseUrl || !modelId) return null;
  const apiKey = typeof obj.apiKey === "string" ? obj.apiKey.trim() : undefined;
  const headers = normalizeHeaders(obj.headers);
  return {
    id,
    name: name || modelId,
    api,
    baseUrl: baseUrl.replace(/\/+$/, ""),
    modelId,
    ...(apiKey ? { apiKey } : {}),
    ...(headers ? { headers } : {}),
    vision: obj.vision !== false,
  };
}

export function loadTranslatorConfig(): TranslatorConfig {
  const cfgPath = getTranslatorConfigPath();
  if (!fs.existsSync(cfgPath)) {
    return { ...DEFAULT_CONFIG, customSources: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Partial<TranslatorConfig>;
    const sourceMode = VALID_SOURCE_MODES.has(raw.sourceMode as TranslationSourceMode)
      ? (raw.sourceMode as TranslationSourceMode)
      : DEFAULT_CONFIG.sourceMode;
    const defaultStyle = VALID_STYLES.has(raw.defaultStyle as TranslationStyle)
      ? (raw.defaultStyle as TranslationStyle)
      : DEFAULT_CONFIG.defaultStyle;
    const customSources = Array.isArray(raw.customSources)
      ? raw.customSources
          .map(normalizeCustomSource)
          .filter((x): x is CustomTranslationSource => Boolean(x))
      : [];
    return {
      sourceMode,
      piProviderId: typeof raw.piProviderId === "string" ? raw.piProviderId.trim() : "",
      piModelId: typeof raw.piModelId === "string" ? raw.piModelId.trim() : "",
      activeCustomSourceId:
        typeof raw.activeCustomSourceId === "string"
          ? raw.activeCustomSourceId.trim()
          : "",
      harnessMode: raw.harnessMode === "agent" ? "agent" : "fast",
      defaultSourceLang:
        typeof raw.defaultSourceLang === "string" && raw.defaultSourceLang.trim()
          ? raw.defaultSourceLang.trim()
          : DEFAULT_CONFIG.defaultSourceLang,
      defaultTargetLang:
        typeof raw.defaultTargetLang === "string" && raw.defaultTargetLang.trim()
          ? raw.defaultTargetLang.trim()
          : DEFAULT_CONFIG.defaultTargetLang,
      defaultStyle,
      preserveLatex: raw.preserveLatex !== false,
      customSources,
    };
  } catch {
    return { ...DEFAULT_CONFIG, customSources: [] };
  }
}

function writeTranslatorConfig(cfg: TranslatorConfig): TranslatorConfig {
  const cfgPath = getTranslatorConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(cfgPath, 0o600);
  } catch {
    // ignore chmod error on unsupported FS
  }
  return cfg;
}

export function saveTranslatorConfig(
  patch: Partial<Omit<TranslatorConfig, "customSources">>,
): TranslatorConfig {
  const cur = loadTranslatorConfig();
  const next: TranslatorConfig = {
    sourceMode:
      patch.sourceMode && VALID_SOURCE_MODES.has(patch.sourceMode)
        ? patch.sourceMode
        : cur.sourceMode,
    piProviderId:
      typeof patch.piProviderId === "string"
        ? patch.piProviderId.trim()
        : cur.piProviderId,
    piModelId:
      typeof patch.piModelId === "string" ? patch.piModelId.trim() : cur.piModelId,
    activeCustomSourceId:
      typeof patch.activeCustomSourceId === "string"
        ? patch.activeCustomSourceId.trim()
        : cur.activeCustomSourceId,
    harnessMode:
      patch.harnessMode === "agent"
        ? "agent"
        : patch.harnessMode === "fast"
          ? "fast"
          : cur.harnessMode,
    defaultSourceLang:
      typeof patch.defaultSourceLang === "string" && patch.defaultSourceLang.trim()
        ? patch.defaultSourceLang.trim()
        : cur.defaultSourceLang,
    defaultTargetLang:
      typeof patch.defaultTargetLang === "string" && patch.defaultTargetLang.trim()
        ? patch.defaultTargetLang.trim()
        : cur.defaultTargetLang,
    defaultStyle:
      patch.defaultStyle && VALID_STYLES.has(patch.defaultStyle)
        ? patch.defaultStyle
        : cur.defaultStyle,
    preserveLatex:
      typeof patch.preserveLatex === "boolean"
        ? patch.preserveLatex
        : cur.preserveLatex,
    customSources: cur.customSources,
  };
  return writeTranslatorConfig(next);
}

export function toPublicTranslatorConfig(
  cfg: TranslatorConfig,
): PublicTranslatorConfig {
  return {
    sourceMode: cfg.sourceMode,
    piProviderId: cfg.piProviderId,
    piModelId: cfg.piModelId,
    activeCustomSourceId: cfg.activeCustomSourceId,
    harnessMode: cfg.harnessMode,
    defaultSourceLang: cfg.defaultSourceLang,
    defaultTargetLang: cfg.defaultTargetLang,
    defaultStyle: cfg.defaultStyle,
    preserveLatex: cfg.preserveLatex,
    customSources: cfg.customSources.map(({ apiKey, ...rest }) => ({
      ...rest,
      hasApiKey: Boolean(apiKey),
      apiKeyMasked: apiKey ? maskSecret(apiKey) : "",
    })),
  };
}

export function upsertCustomSource(
  input: CustomTranslationSourceInput,
): { config: TranslatorConfig; source: CustomTranslationSource } {
  const cur = loadTranslatorConfig();
  const baseUrl = (input.baseUrl || "").trim().replace(/\/+$/, "");
  const modelId = (input.modelId || "").trim();
  const name = (input.name || "").trim() || modelId || "Custom Source";
  const api: PiHarnessApiProtocol = VALID_APIS.has(input.api)
    ? input.api
    : "openai-completions";
  if (!baseUrl || !modelId) {
    throw new Error("baseUrl and modelId are required.");
  }

  const cleanId =
    input.id?.trim().replace(/[^a-zA-Z0-9._-]+/g, "-") ||
    `src-${crypto.randomUUID().slice(0, 8)}`;

  const existing = cur.customSources.find((s) => s.id === cleanId);
  let resolvedApiKey = existing?.apiKey;
  if (input.clearApiKey) {
    resolvedApiKey = undefined;
  } else if (
    typeof input.apiKey === "string" &&
    input.apiKey.trim() &&
    !input.apiKey.includes("••••")
  ) {
    resolvedApiKey = input.apiKey.trim();
  }

  const headers =
    input.headers === undefined ? existing?.headers : normalizeHeaders(input.headers);
  const nextSource: CustomTranslationSource = {
    id: cleanId,
    name,
    api,
    baseUrl,
    modelId,
    ...(resolvedApiKey ? { apiKey: resolvedApiKey } : {}),
    ...(headers ? { headers } : {}),
    vision: input.vision ?? existing?.vision ?? true,
  };

  const nextSources = existing
    ? cur.customSources.map((s) => (s.id === cleanId ? nextSource : s))
    : [...cur.customSources, nextSource];

  const nextCfg: TranslatorConfig = {
    ...cur,
    activeCustomSourceId: cur.activeCustomSourceId || nextSource.id,
    customSources: nextSources,
  };

  return {
    config: writeTranslatorConfig(nextCfg),
    source: nextSource,
  };
}

export function deleteCustomSource(
  id: string,
): { config: TranslatorConfig; deleted: boolean } {
  const cur = loadTranslatorConfig();
  const nextSources = cur.customSources.filter((s) => s.id !== id);
  if (nextSources.length === cur.customSources.length) {
    return { config: cur, deleted: false };
  }
  const nextActiveId =
    cur.activeCustomSourceId === id
      ? nextSources[0]?.id || ""
      : cur.activeCustomSourceId;
  const nextMode: TranslationSourceMode =
    cur.sourceMode === "custom" && nextSources.length === 0
      ? "default"
      : cur.sourceMode;

  return {
    config: writeTranslatorConfig({
      ...cur,
      sourceMode: nextMode,
      activeCustomSourceId: nextActiveId,
      customSources: nextSources,
    }),
    deleted: true,
  };
}

export function resolveTargetFromConfig(
  cfg: TranslatorConfig,
  override?: TranslatorTargetOverride,
): PiModelTarget {
  if (override?.target) {
    const t = override.target;
    if ((t.mode === "custom" || t.customSource) && t.customSource) {
      const saved = t.customSource.id
        ? cfg.customSources.find((s) => s.id === t.customSource!.id)
        : undefined;
      const incomingKey = t.customSource.apiKey?.trim() || "";
      const effectiveKey =
        incomingKey && !incomingKey.includes("••••")
          ? incomingKey
          : saved?.apiKey;
      return {
        mode: "custom",
        customSource: {
          ...t.customSource,
          ...(effectiveKey ? { apiKey: effectiveKey } : {}),
        },
      };
    }
    return t;
  }

  const mode = override?.sourceMode || cfg.sourceMode;
  if (mode === "custom") {
    const saved =
      cfg.customSources.find(
        (s) => s.id === (override?.customSourceId || cfg.activeCustomSourceId),
      ) || cfg.customSources[0];
    const inline = override?.customSource;
    if (inline && (inline.baseUrl || inline.modelId)) {
      const matchedSaved = inline.id
        ? cfg.customSources.find((s) => s.id === inline.id)
        : saved;
      const incomingKey = inline.apiKey?.trim() || "";
      const apiKey =
        inline.clearApiKey
          ? undefined
          : incomingKey && !incomingKey.includes("••••")
            ? incomingKey
            : matchedSaved?.apiKey;
      const customSource: PiCustomModelSource = {
        id: inline.id || matchedSaved?.id || "ad-hoc",
        name: inline.name || matchedSaved?.name || "Custom Source",
        api:
          (inline.api && VALID_APIS.has(inline.api) ? inline.api : undefined) ||
          matchedSaved?.api ||
          "openai-completions",
        baseUrl: (inline.baseUrl || matchedSaved?.baseUrl || "").trim(),
        modelId: (inline.modelId || matchedSaved?.modelId || "").trim(),
        ...(apiKey ? { apiKey } : {}),
        headers: inline.headers ?? matchedSaved?.headers,
        vision: inline.vision ?? matchedSaved?.vision ?? true,
      };
      return { mode: "custom", customSource };
    }

    if (saved) {
      return {
        mode: "custom",
        customSource: {
          id: saved.id,
          name: saved.name,
          api: saved.api,
          baseUrl: saved.baseUrl,
          modelId: saved.modelId,
          ...(saved.apiKey ? { apiKey: saved.apiKey } : {}),
          ...(saved.headers ? { headers: saved.headers } : {}),
          vision: saved.vision,
        },
      };
    }

    return {
      mode: "custom",
      customSource: {
        api: "openai-completions",
        baseUrl: "",
        modelId: "",
      },
    };
  }

  if (mode === "pi-provider") {
    const providerId = (override?.piProviderId ?? cfg.piProviderId).trim();
    const modelId = (override?.piModelId ?? cfg.piModelId).trim();
    if (providerId || modelId) {
      return {
        mode: providerId ? "provider" : "default",
        ...(providerId ? { providerId } : {}),
        ...(modelId ? { modelId } : {}),
      };
    }
  }

  return { mode: "default" };
}

export async function listGlossary(workspaceRoot: string): Promise<GlossaryEntry[]> {
  const filePath = getGlossaryFilePath(workspaceRoot);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(await fsp.readFile(filePath, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is GlossaryEntry =>
        Boolean(
          item &&
            typeof item === "object" &&
            typeof (item as GlossaryEntry).id === "string" &&
            typeof (item as GlossaryEntry).source === "string" &&
            typeof (item as GlossaryEntry).target === "string",
        ),
    );
  } catch {
    return [];
  }
}

export async function upsertGlossaryEntry(
  workspaceRoot: string,
  input: { id?: string; source: string; target: string; note?: string },
): Promise<GlossaryEntry> {
  const source = input.source.trim();
  const target = input.target.trim();
  if (!source || !target) {
    throw new Error("Both source term and target term are required.");
  }
  const current = await listGlossary(workspaceRoot);
  const existing = current.find(
    (e) =>
      (input.id && e.id === input.id) ||
      e.source.toLowerCase() === source.toLowerCase(),
  );
  const entry: GlossaryEntry = {
    id: existing?.id || input.id || `term-${crypto.randomUUID().slice(0, 8)}`,
    source,
    target,
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
  };
  const next = existing
    ? current.map((e) => (e.id === existing.id ? entry : e))
    : [entry, ...current];
  const filePath = getGlossaryFilePath(workspaceRoot);
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, JSON.stringify(next, null, 2) + "\n", "utf8");
  return entry;
}

export async function deleteGlossaryEntry(
  workspaceRoot: string,
  id: string,
): Promise<boolean> {
  const filePath = getGlossaryFilePath(workspaceRoot);
  if (!fs.existsSync(filePath)) return false;
  const current = await listGlossary(workspaceRoot);
  const next = current.filter((e) => e.id !== id);
  if (next.length === current.length) return false;
  await fsp.writeFile(filePath, JSON.stringify(next, null, 2) + "\n", "utf8");
  return true;
}

export async function listHistory(
  workspaceRoot: string,
): Promise<TranslationHistoryItem[]> {
  const filePath = getHistoryFilePath(workspaceRoot);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(await fsp.readFile(filePath, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as TranslationHistoryItem[]) : [];
  } catch {
    return [];
  }
}

export async function appendHistory(
  workspaceRoot: string,
  item: Omit<TranslationHistoryItem, "id" | "createdAt">,
): Promise<TranslationHistoryItem> {
  const current = await listHistory(workspaceRoot);
  const record: TranslationHistoryItem = {
    ...item,
    id: `tr-${crypto.randomUUID().slice(0, 8)}`,
    createdAt: new Date().toISOString(),
  };
  const next = [record, ...current].slice(0, 40);
  const filePath = getHistoryFilePath(workspaceRoot);
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, JSON.stringify(next, null, 2) + "\n", "utf8");
  return record;
}

export async function clearHistory(workspaceRoot: string): Promise<void> {
  const filePath = getHistoryFilePath(workspaceRoot);
  if (!fs.existsSync(filePath)) return;
  await fsp.writeFile(filePath, "[]\n", "utf8");
}

export function buildTranslationPrompts(opts: {
  text?: string;
  hasImage?: boolean;
  sourceLang: string;
  targetLang: string;
  style: TranslationStyle;
  preserveLatex: boolean;
  glossary: GlossaryEntry[];
}): { systemPrompt: string; userPrompt: string } {
  const styleDesc: Record<TranslationStyle, string> = {
    academic:
      "Formal, precise academic prose matching top peer-reviewed journals and conferences.",
    natural:
      "Smooth, idiomatic, fluent expression easy to read while staying faithful.",
    concise: "Compact and direct without sacrificing technical accuracy.",
    latex:
      "Publication-ready LaTeX prose preserving every environment, command, symbol, and spacing.",
  };

  const sysLines = [
    "You are PaperPi's Academic Translator.",
    `Translate directly from ${opts.sourceLang || "Auto"} to ${opts.targetLang}.`,
    `Style: ${styleDesc[opts.style] || styleDesc.academic}`,
    "Do NOT think step-by-step, reason, deliberate, or output <think> blocks, preambles, explanations, or markdown fences (unless the input itself is fenced). Begin streaming ONLY the translated text immediately.",
  ];

  if (opts.preserveLatex) {
    sysLines.push(
      "Preserve ALL LaTeX commands, environments (\\begin{...}...\\end{...}), inline math ($...$), display math ($$...$$, \\[...\\]), citations (\\cite{...}, \\citet{...}, \\citep{...}), cross-references (\\ref{...}, \\eqref{...}), labels (\\label{...}), and variable identifiers verbatim.",
    );
  }

  if (opts.hasImage) {
    sysLines.push(
      "An image snapshot of the PDF region/equation/table/figure is attached. Read any text, formulas, captions, or labels in the image carefully and include them accurately in the translation.",
    );
  }

  if (opts.glossary.length > 0) {
    sysLines.push(
      "\n## Mandatory Terminology Glossary\nUse these exact target translations whenever the corresponding source term appears:",
      ...opts.glossary
        .slice(0, 60)
        .map(
          (g) =>
            `- "${g.source}" -> "${g.target}"${g.note ? ` (${g.note})` : ""}`,
        ),
    );
  }

  const trimmedText = (opts.text || "").trim();
  const userPrompt = trimmedText
    ? trimmedText
    : "Please transcribe and translate the mathematical expressions, text, and labels shown in the attached image.";

  return {
    systemPrompt: sysLines.join("\n"),
    userPrompt,
  };
}
