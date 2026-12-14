import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  definePaperPiSurface,
  type PiHarnessAgentToolCall,
  type PiModelTarget,
  type PluginContext,
} from "../../sdk/index.ts";
import { TRANSLATOR_ZH_CN } from "./i18n.ts";
import {
  appendHistory,
  buildTranslationPrompts,
  clearHistory,
  deleteCustomSource,
  deleteGlossaryEntry,
  listGlossary,
  listHistory,
  loadTranslatorConfig,
  resolveTargetFromConfig,
  saveTranslatorConfig,
  toPublicTranslatorConfig,
  upsertCustomSource,
  upsertGlossaryEntry,
  type CustomTranslationSourceInput,
  type GlossaryEntry,
  type TranslationHarnessMode,
  type TranslationSourceMode,
  type TranslationStyle,
  type TranslatorTargetOverride,
} from "./store.ts";

export interface TranslateRequestInput extends TranslatorTargetOverride {
  text?: string;
  imageBase64?: string;
  sourceLang?: string;
  targetLang?: string;
  style?: TranslationStyle;
  preserveLatex?: boolean;
  harnessMode?: TranslationHarnessMode;
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  paperTitle?: string;
  page?: number;
}

// Level 0: Standard Pi Extension (usable standalone in `pi` CLI)
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "list_translation_glossary",
    label: "List Translation Glossary",
    description:
      "List academic terminology glossary pairs stored for consistent translation.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      const entries = await listGlossary(ctx.cwd);
      return {
        content: [{ type: "text", text: JSON.stringify({ entries }, null, 2) }],
        details: { entries },
      };
    },
  });

  pi.registerTool({
    name: "upsert_translation_glossary",
    label: "Upsert Translation Glossary Term",
    description:
      "Add or update an academic terminology pair (source term -> target translation) in the translator glossary.",
    parameters: Type.Object({
      source: Type.String({ description: "Source term" }),
      target: Type.String({ description: "Target translation" }),
      note: Type.Optional(Type.String({ description: "Usage note" })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const entry = await upsertGlossaryEntry(ctx.cwd, {
        source: params.source,
        target: params.target,
        note: params.note,
      });
      return {
        content: [{ type: "text", text: JSON.stringify({ entry }, null, 2) }],
        details: { entry },
      };
    },
  });
}

// Level 1A: Flagship Showcase PaperPi Plugin powered by Pi Harness (`ctx.pi`)
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "translator",
    name: "Academic Translator",
    version: "0.1.0",
    description:
      "Pi Harness showcase plugin: academic & LaTeX-aware translator with customizable provider/model sources, vision box translation, and glossary support.",
    builtin: true,
  },
  enhances: ["literature-hub", "synctex-bridge"],

  setup(api, ctx) {
    api.registerView({ dir: path.join(import.meta.dirname, "ui") });

    api.registerUI({
      i18n: {
        "zh-CN": TRANSLATOR_ZH_CN,
      },
      settingsSchema: {
        title: "Academic Translator",
        description:
          "Configure translation defaults and Pi Harness execution mode. Manage custom providers/models inside the Translator workbench.",
        fields: [
          {
            key: "defaultTargetLang",
            label: "Default Target Language",
            type: "select",
            defaultValue: "Chinese (Simplified)",
            description:
              "Target language when translating papers and LaTeX passages.",
            options: [
              { value: "Chinese (Simplified)", label: "Chinese (Simplified)" },
              { value: "English", label: "English" },
              { value: "Japanese", label: "Japanese" },
              { value: "Korean", label: "Korean" },
              { value: "French", label: "French" },
              { value: "German", label: "German" },
            ],
          },
          {
            key: "defaultStyle",
            label: "Default Style",
            type: "select",
            defaultValue: "academic",
            description: "Tone and formatting preset for Academic Translator.",
            options: [
              { value: "academic", label: "Academic" },
              { value: "natural", label: "Natural" },
              { value: "concise", label: "Concise" },
              { value: "latex", label: "LaTeX Source" },
            ],
          },
          {
            key: "harnessMode",
            label: "Pi Harness Mode",
            type: "select",
            defaultValue: "fast",
            description:
              "Choose Fast direct model streaming (`ctx.pi.complete`) or Agent read-only tool loop (`ctx.pi.runAgent` with read/grep/find/ls + glossary).",
            options: [
              { value: "fast", label: "Fast (Pi Complete)" },
              { value: "agent", label: "Agent (Pi Tools + Glossary)" },
            ],
          },
          {
            key: "preserveLatex",
            label: "Preserve LaTeX & Math",
            type: "boolean",
            defaultValue: true,
          },
        ],
        testAction: {
          label: "Test Active Source",
          route: "/api/p/translator/test-source",
        },
      },
    });

    api.onSettingsChange((patch) => {
      const nextPatch: Record<string, unknown> = {};
      if (typeof patch.defaultTargetLang === "string") {
        nextPatch.defaultTargetLang = patch.defaultTargetLang;
      }
      if (typeof patch.defaultStyle === "string") {
        nextPatch.defaultStyle = patch.defaultStyle;
      }
      if (typeof patch.harnessMode === "string") {
        nextPatch.harnessMode = patch.harnessMode;
      }
      if (typeof patch.preserveLatex === "boolean") {
        nextPatch.preserveLatex = patch.preserveLatex;
      }
      if (Object.keys(nextPatch).length > 0) {
        const updated = saveTranslatorConfig(nextPatch);
        ctx.pushClientEvent(
          "translator:config",
          toPublicTranslatorConfig(updated),
        );
      }
    });

    // Reader & Write minimalist right-sidebar integration slots
    api.contribute("reader.side-panels", {
      id: "translator-panel",
      priority: 60,
      data: {
        id: "translator-panel",
        label: "Translator",
        icon: "languages",
        viewRoute: "/api/p/translator/ui/index.html?embedded=sidebar",
        description:
          "Minimalist academic translator right sidebar powered by Pi Harness",
      },
    });

    api.contribute("write.side-panels", {
      id: "translator-panel",
      priority: 60,
      data: {
        id: "translator-panel",
        label: "Translator",
        icon: "languages",
        viewRoute: "/api/p/translator/ui/index.html?embedded=sidebar",
        description:
          "Minimalist academic translator right sidebar powered by Pi Harness",
      },
    });

    api.contribute("reader.selection-actions", {
      id: "translate-selection",
      priority: 55,
      data: {
        id: "translate-selection",
        label: "Translate",
        icon: "languages",
        kind: "panel",
        panelId: "translator-panel",
        includeImage: false,
        tooltip: "Translate selection or boxed region in Academic Translator",
      },
    });

    api.contribute("reader.annotation-actions", {
      id: "translate-annotation",
      priority: 60,
      data: {
        id: "translate-annotation",
        label: "Translate",
        kind: "panel",
        panelId: "translator-panel",
        tooltip: "Translate this annotation in Academic Translator",
      },
    });

    api.contribute("preview.element-actions", {
      id: "translate-preview-element",
      priority: 45,
      data: {
        id: "translate-preview-element",
        label: "Translate element",
        group: "ai",
        elementKinds: "*",
        kind: "panel",
        panelId: "translator-panel",
        badge: "Translator",
        tooltip:
          "Translate this LaTeX element in the right-sidebar Academic Translator",
      },
    });

    api.contribute("team.permissions", {
      id: "translator-use",
      priority: 50,
      data: {
        id: "translator.use",
        label: "Use Academic Translator",
        group: "Translator",
        defaultRoles: ["owner", "editor", "reviewer"],
        routes: [
          { method: "POST", pattern: "/api/p/translator/translate" },
          { method: "POST", pattern: "/api/p/translator/translate/*" },
          { method: "POST", pattern: "/api/p/translator/glossary" },
          { method: "DELETE", pattern: "/api/p/translator/glossary/*" },
          { method: "DELETE", pattern: "/api/p/translator/history" },
        ],
      },
    });

    api.contribute("team.permissions", {
      id: "translator-configure",
      priority: 51,
      data: {
        id: "translator.configure",
        label: "Configure Translator model sources",
        group: "Translator",
        defaultRoles: ["owner", "editor"],
        routes: [
          { method: "PUT", pattern: "/api/p/translator/config" },
          { method: "POST", pattern: "/api/p/translator/sources" },
          { method: "PUT", pattern: "/api/p/translator/sources/*" },
          { method: "DELETE", pattern: "/api/p/translator/sources/*" },
          { method: "POST", pattern: "/api/p/translator/test-source" },
        ],
      },
    });

    api.defineSlot("translator.glossary-sources", {
      description: "Extra glossary terms contributed by downstream plugins",
    });

    const getEffectiveGlossary = async (
      callCtx: PluginContext,
    ): Promise<GlossaryEntry[]> => {
      const local = await listGlossary(callCtx.workspaceRoot);
      const seen = new Set(local.map((g) => g.source.toLowerCase()));
      const out = [...local];

      const contributions = callCtx.getSlotContributions<
        GlossaryEntry | GlossaryEntry[]
      >("translator.glossary-sources");
      for (const c of contributions) {
        const items = Array.isArray(c.data) ? c.data : [c.data];
        for (const item of items) {
          if (
            !item ||
            typeof item.source !== "string" ||
            typeof item.target !== "string"
          ) {
            continue;
          }
          const key = item.source.trim().toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.add(key);
          out.push({
            id: item.id || `slot-${c.id}-${key}`,
            source: item.source.trim(),
            target: item.target.trim(),
            ...(item.note ? { note: item.note } : {}),
          });
        }
      }
      return out;
    };

    const executeTranslation = async (
      callCtx: PluginContext,
      input: TranslateRequestInput,
      hooks?: {
        onDelta?: (delta: string, full: string) => void;
        onToolStart?: (ev: {
          toolCallId: string;
          toolName: string;
          args: unknown;
        }) => void;
        onToolEnd?: (ev: {
          toolCallId: string;
          toolName: string;
          isError?: boolean;
          durationMs?: number;
          result?: string;
        }) => void;
        signal?: AbortSignal;
      },
    ) => {
      const text = (input.text || "").trim();
      const imageBase64 = input.imageBase64?.trim() || "";
      if (!text && !imageBase64) {
        return {
          ok: false as const,
          errorCode: "INVALID_REQUEST",
          errorMessage: "text or imageBase64 is required.",
        };
      }

      const cfg = loadTranslatorConfig();
      const sourceLang = (input.sourceLang || cfg.defaultSourceLang).trim() || "Auto";
      const targetLang =
        (input.targetLang || cfg.defaultTargetLang).trim() || "Chinese (Simplified)";
      const style: TranslationStyle = input.style || cfg.defaultStyle;
      const preserveLatex =
        input.preserveLatex !== undefined
          ? Boolean(input.preserveLatex)
          : cfg.preserveLatex;
      const harnessMode: TranslationHarnessMode =
        input.harnessMode || cfg.harnessMode;
      const thinkingLevel = input.thinkingLevel || "off";

      const target: PiModelTarget = resolveTargetFromConfig(cfg, {
        target: input.target,
        sourceMode: input.sourceMode,
        piProviderId: input.piProviderId,
        piModelId: input.piModelId,
        customSourceId: input.customSourceId,
        customSource: input.customSource,
      });

      const glossary = await getEffectiveGlossary(callCtx);
      const { systemPrompt, userPrompt } = buildTranslationPrompts({
        text,
        hasImage: Boolean(imageBase64),
        sourceLang,
        targetLang,
        style,
        preserveLatex,
        glossary,
      });

      const beforePayload = await callCtx.runPipe("translator:before-translate", {
        workspaceRoot: callCtx.workspaceRoot,
        text,
        hasImage: Boolean(imageBase64),
        sourceLang,
        targetLang,
        style,
        preserveLatex,
        harnessMode,
        glossary,
        systemPrompt,
        userPrompt,
      });
      const effectiveSystemPrompt =
        typeof beforePayload?.systemPrompt === "string"
          ? beforePayload.systemPrompt
          : systemPrompt;
      const effectiveUserPrompt =
        typeof beforePayload?.userPrompt === "string"
          ? beforePayload.userPrompt
          : userPrompt;

      const images = imageBase64 ? [{ data: imageBase64 }] : undefined;

      const finalizeTranslation = async (rawRes: {
        translatedText: string;
        providerId?: string;
        modelId?: string;
        api?: string;
        latencyMs?: number;
        harnessMode: TranslationHarnessMode;
        toolCalls: PiHarnessAgentToolCall[];
      }) => {
        const afterPayload = await callCtx.runPipe("translator:after-translate", {
          workspaceRoot: callCtx.workspaceRoot,
          sourceText: text,
          translatedText: rawRes.translatedText,
          sourceLang,
          targetLang,
          style,
          harnessMode: rawRes.harnessMode,
          providerId: rawRes.providerId,
          modelId: rawRes.modelId,
          hasImage: Boolean(imageBase64),
          paperTitle: input.paperTitle,
          page: input.page,
        });
        const finalTranslatedText =
          typeof afterPayload?.translatedText === "string"
            ? afterPayload.translatedText
            : rawRes.translatedText;

        await appendHistory(callCtx.workspaceRoot, {
          sourceText: text || `[Image · ${input.page ? `p.${input.page}` : "PDF"}]`,
          translatedText: finalTranslatedText,
          sourceLang,
          targetLang,
          style,
          harnessMode: rawRes.harnessMode,
          providerLabel: rawRes.providerId || target.providerId || "default",
          modelId: rawRes.modelId || target.customSource?.modelId || "",
          latencyMs: rawRes.latencyMs,
          hasImage: Boolean(imageBase64),
          paperTitle: input.paperTitle,
          page: input.page,
        }).catch(() => {});

        await callCtx.emitEvent("translator:translated", {
          sourceText: text,
          translatedText: finalTranslatedText,
          sourceLang,
          targetLang,
          style,
          harnessMode: rawRes.harnessMode,
          providerId: rawRes.providerId,
          modelId: rawRes.modelId,
          hasImage: Boolean(imageBase64),
          paperTitle: input.paperTitle,
          page: input.page,
        });
        callCtx.pushClientEvent("translator:history", { updatedAt: Date.now() });

        return {
          ok: true as const,
          translatedText: finalTranslatedText,
          providerId: rawRes.providerId,
          modelId: rawRes.modelId,
          api: rawRes.api,
          latencyMs: rawRes.latencyMs,
          harnessMode: rawRes.harnessMode,
          toolCalls: rawRes.toolCalls,
          sourceLang,
          targetLang,
          style,
        };
      };

      if (harnessMode === "agent") {
        const res = await callCtx.pi.runAgent({
          prompt: effectiveUserPrompt,
          systemPromptAddon: effectiveSystemPrompt,
          images,
          target,
          tools: ["read", "grep", "find", "ls"],
          includePluginTools: false,
          thinkingLevel,
          onDelta: hooks?.onDelta,
          onToolStart: hooks?.onToolStart,
          onToolEnd: hooks?.onToolEnd,
          signal: hooks?.signal,
        });
        if (!res.ok) {
          return {
            ok: false as const,
            harnessMode,
            providerId: res.providerId,
            modelId: res.modelId,
            api: res.api,
            latencyMs: res.latencyMs,
            errorCode: res.errorCode || "AGENT_ERROR",
            errorMessage: res.errorMessage || "Agent translation failed.",
          };
        }
        return finalizeTranslation({
          translatedText: (res.text || "").trim(),
          providerId: res.providerId,
          modelId: res.modelId,
          api: res.api,
          latencyMs: res.latencyMs,
          harnessMode,
          toolCalls: res.toolCalls || [],
        });
      }

      const res = await callCtx.pi.complete({
        systemPrompt: effectiveSystemPrompt,
        userPrompt: effectiveUserPrompt,
        images,
        target,
        thinkingLevel,
        onDelta: hooks?.onDelta,
        signal: hooks?.signal,
      });

      if (!res.ok) {
        return {
          ok: false as const,
          harnessMode,
          providerId: res.providerId,
          modelId: res.modelId,
          api: res.api,
          latencyMs: res.latencyMs,
          errorCode: res.errorCode || "PROVIDER_ERROR",
          errorMessage: res.errorMessage || "Translation failed.",
        };
      }

      return finalizeTranslation({
        translatedText: (res.text || "").trim(),
        providerId: res.providerId,
        modelId: res.modelId,
        api: res.api,
        latencyMs: res.latencyMs,
        harnessMode,
        toolCalls: [],
      });
    };

    // Provide public service for peer plugins
    api.provideService("translator.engine", {
      translate: (input: TranslateRequestInput) => executeTranslation(ctx, input),
      getConfig: () => toPublicTranslatorConfig(loadTranslatorConfig()),
      listProviders: () => ctx.pi.listProviders(),
      testSource: (override?: TranslatorTargetOverride) => {
        const target = resolveTargetFromConfig(loadTranslatorConfig(), override);
        return ctx.pi.testConnection(target);
      },
    });

    // Slash command available in Pi chat (`/` command palette)
    api.registerCommand({
      name: "translate",
      description:
        "Translate text using Academic Translator's configured Pi model source",
      usage: "/translate <text>",
      async run(args, cmdCtx) {
        const text = args.trim();
        if (!text) {
          return {
            ok: false,
            error: "Provide text after /translate, e.g. /translate Attention is all you need.",
          };
        }
        return executeTranslation(cmdCtx, { text });
      },
    });

    // Tool exposed to Pi Agent sessions
    api.registerTool({
      name: "translate_text",
      label: "Translate Academic Text",
      description:
        "Translate academic text or LaTeX passages using the user's Academic Translator provider/model source and glossary.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Text or LaTeX passage to translate" },
          sourceLang: { type: "string" },
          targetLang: { type: "string" },
          style: {
            type: "string",
            enum: ["academic", "natural", "concise", "latex"],
          },
        },
        required: ["text"],
      },
      async execute(args, toolCtx) {
        const result = await executeTranslation(toolCtx, {
          text: typeof args.text === "string" ? args.text : "",
          sourceLang:
            typeof args.sourceLang === "string" ? args.sourceLang : undefined,
          targetLang:
            typeof args.targetLang === "string" ? args.targetLang : undefined,
          style:
            typeof args.style === "string"
              ? (args.style as TranslationStyle)
              : undefined,
        });
        return result;
      },
    });

    // --- HTTP API Routes (/api/p/translator/*) ---

    api.registerRoute("GET", "/status", async (_req, rctx) => {
      const cfg = loadTranslatorConfig();
      const [piHarness, glossary, history] = await Promise.all([
        rctx.pi.getStatus(),
        getEffectiveGlossary(rctx),
        listHistory(rctx.workspaceRoot),
      ]);
      return {
        config: toPublicTranslatorConfig(cfg),
        piHarness,
        glossaryCount: glossary.length,
        historyCount: history.length,
      };
    });

    api.registerRoute("GET", "/config", () => ({
      config: toPublicTranslatorConfig(loadTranslatorConfig()),
    }));

    api.registerRoute("PUT", "/config", async (req, rctx) => {
      const body = (req.body || {}) as Partial<{
        sourceMode: TranslationSourceMode;
        piProviderId: string;
        piModelId: string;
        activeCustomSourceId: string;
        harnessMode: TranslationHarnessMode;
        defaultSourceLang: string;
        defaultTargetLang: string;
        defaultStyle: TranslationStyle;
        preserveLatex: boolean;
      }>;
      const updated = saveTranslatorConfig(body);
      const sharedSync: Record<string, unknown> = {};
      for (const key of [
        "defaultTargetLang",
        "defaultStyle",
        "harnessMode",
        "preserveLatex",
      ] as const) {
        if (key in body) {
          sharedSync[key] = updated[key];
        }
      }
      if (Object.keys(sharedSync).length > 0) {
        await rctx.setPluginSettings(sharedSync);
      }
      const pub = toPublicTranslatorConfig(updated);
      rctx.pushClientEvent("translator:config", pub);
      return { ok: true, config: pub };
    });

    api.registerRoute("POST", "/sources", (req, rctx) => {
      const body = (req.body || {}) as CustomTranslationSourceInput;
      try {
        const { config, source } = upsertCustomSource(body);
        const pub = toPublicTranslatorConfig(config);
        rctx.pushClientEvent("translator:config", pub);
        return {
          status: 201,
          body: {
            ok: true,
            source: pub.customSources.find((s) => s.id === source.id) || null,
            config: pub,
          },
        };
      } catch (err) {
        return {
          status: 400,
          body: {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          },
        };
      }
    });

    api.registerRoute("PUT", "/sources/:id", (req, rctx) => {
      const body = (req.body || {}) as CustomTranslationSourceInput;
      try {
        const { config, source } = upsertCustomSource({
          ...body,
          id: req.params.id,
        });
        const pub = toPublicTranslatorConfig(config);
        rctx.pushClientEvent("translator:config", pub);
        return {
          ok: true,
          source: pub.customSources.find((s) => s.id === source.id) || null,
          config: pub,
        };
      } catch (err) {
        return {
          status: 400,
          body: {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          },
        };
      }
    });

    api.registerRoute("DELETE", "/sources/:id", (req, rctx) => {
      const { config, deleted } = deleteCustomSource(req.params.id);
      if (!deleted) {
        return {
          status: 404,
          body: { ok: false, error: "Custom source not found." },
        };
      }
      const pub = toPublicTranslatorConfig(config);
      rctx.pushClientEvent("translator:config", pub);
      return { ok: true, config: pub };
    });

    api.registerRoute("POST", "/test-source", async (req, rctx) => {
      const body = (req.body || {}) as TranslatorTargetOverride;
      const cfg = loadTranslatorConfig();
      const target = resolveTargetFromConfig(cfg, body);
      const res = await rctx.pi.testConnection(target);
      return {
        status: res.ok ? 200 : 400,
        body: {
          ...res,
          ...(res.ok ? {} : { error: res.message }),
        },
      };
    });

    api.registerRoute("POST", "/translate", async (req, rctx) => {
      const body = (req.body || {}) as TranslateRequestInput;
      const res = await executeTranslation(rctx, body);
      return {
        status: res.ok ? 200 : res.errorCode === "INVALID_REQUEST" ? 400 : 502,
        body: res,
      };
    });

    api.registerRoute("POST", "/translate/stream", (req, rctx) => {
      const body = (req.body || {}) as TranslateRequestInput;
      const hasInput = Boolean(body.text?.trim() || body.imageBase64?.trim());
      if (!hasInput) {
        return {
          status: 400,
          body: {
            ok: false,
            errorCode: "INVALID_REQUEST",
            errorMessage: "text or imageBase64 is required.",
          },
        };
      }

      const encoder = new TextEncoder();
      const abortController = new AbortController();
      const onReqAbort = () => abortController.abort();
      req.rawRequest.signal.addEventListener("abort", onReqAbort);

      const stream = new ReadableStream({
        async start(controller) {
          const emit = (payload: Record<string, unknown>) => {
            try {
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify(payload)}\n\n`),
              );
            } catch {
              // stream closed
            }
          };

          try {
            const cfg = loadTranslatorConfig();
            emit({
              type: "meta",
              harnessMode: body.harnessMode || cfg.harnessMode,
              sourceMode: body.sourceMode || cfg.sourceMode,
            });
            const res = await executeTranslation(rctx, body, {
              signal: abortController.signal,
              onDelta: (delta, text) => {
                emit({ type: "delta", delta, text });
              },
              onToolStart: (ev) => {
                emit({ type: "tool_start", ...ev });
              },
              onToolEnd: (ev) => {
                emit({ type: "tool_end", ...ev });
              },
            });

            if (res.ok) {
              emit({ type: "done", ...res });
            } else {
              emit({
                type: "error",
                code: res.errorCode || "TRANSLATE_ERROR",
                message: res.errorMessage || "Translation failed.",
              });
            }
          } catch (err) {
            emit({
              type: "error",
              code: "STREAM_ERROR",
              message: err instanceof Error ? err.message : String(err),
            });
          } finally {
            req.rawRequest.signal.removeEventListener("abort", onReqAbort);
            try {
              controller.close();
            } catch {
              // already closed
            }
          }
        },
        cancel() {
          abortController.abort();
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    });

    api.registerRoute("GET", "/glossary", async (_req, rctx) => ({
      entries: await getEffectiveGlossary(rctx),
    }));

    api.registerRoute("POST", "/glossary", async (req, rctx) => {
      const body = (req.body || {}) as {
        id?: string;
        source?: string;
        target?: string;
        note?: string;
      };
      try {
        const entry = await upsertGlossaryEntry(rctx.workspaceRoot, {
          id: body.id,
          source: body.source || "",
          target: body.target || "",
          note: body.note,
        });
        await rctx.emitEvent("translator:glossary-updated", {
          action: "upsert",
          entry,
        });
        return {
          status: 201,
          body: { ok: true, entry, entries: await getEffectiveGlossary(rctx) },
        };
      } catch (err) {
        return {
          status: 400,
          body: {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          },
        };
      }
    });

    api.registerRoute("DELETE", "/glossary/:id", async (req, rctx) => {
      const deleted = await deleteGlossaryEntry(rctx.workspaceRoot, req.params.id);
      if (!deleted) {
        return {
          status: 404,
          body: { ok: false, error: "Glossary entry not found." },
        };
      }
      await rctx.emitEvent("translator:glossary-updated", {
        action: "delete",
        id: req.params.id,
      });
      return { ok: true, entries: await getEffectiveGlossary(rctx) };
    });

    api.registerRoute("GET", "/history", async (_req, rctx) => ({
      history: await listHistory(rctx.workspaceRoot),
    }));

    api.registerRoute("DELETE", "/history", async (_req, rctx) => {
      await clearHistory(rctx.workspaceRoot);
      return { ok: true, history: [] };
    });
  },
});
