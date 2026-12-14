import fs from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  definePaperPiSurface,
  type ThemeCatalogEntry,
  type ThemeContribution,
  type ThemePackContribution,
  type ThemePdfMode,
  type ThemeSyntaxColors,
} from "../../sdk/index.ts";
import { THEME_STUDIO_ZH_CN } from "./i18n.ts";
import {
  BUILTIN_THEMES,
  DEFAULT_THEME_ID,
  getThemePreviewSwatches,
} from "./presets.ts";
import { normalizeColor, THEME_TOKEN_DEFINITIONS } from "./tokens.ts";
import {
  applyColorCustomizations,
  exportToVsCodeThemeJson,
  parseVsCodeThemeJson,
} from "./vscode-mapper.ts";

export interface ThemePluginSettings {
  activeThemeId: string;
  autoDetectColorScheme: boolean;
  preferredLightThemeId: string;
  preferredDarkThemeId: string;
  pdfMode?: ThemePdfMode | "auto";
  colorCustomizations: Record<string, string>;
  tokenColorCustomizations: Partial<ThemeSyntaxColors>;
  customThemes: ThemeContribution[];
}

interface ThemeController {
  getState(): ReturnType<typeof buildPublicState>;
  applyTheme(
    themeIdOrName: string,
    opts?: { resetCustomizations?: boolean },
  ): Promise<ReturnType<typeof buildPublicState>>;
  customize(opts: {
    colorCustomizations?: Record<string, string | null>;
    tokenColorCustomizations?: Record<string, string | null>;
    pdfMode?: ThemePdfMode | "auto";
    reset?: boolean;
    autoDetectColorScheme?: boolean;
    preferredLightThemeId?: string;
    preferredDarkThemeId?: string;
  }): Promise<ReturnType<typeof buildPublicState>>;
  saveCustomTheme(opts: {
    id?: string;
    name: string;
    baseThemeId?: string;
    description?: string;
  }): Promise<{ theme: ThemeContribution; state: ReturnType<typeof buildPublicState> }>;
  deleteCustomTheme(
    id: string,
  ): Promise<ReturnType<typeof buildPublicState>>;
  importVsCode(opts: {
    json: unknown;
    name?: string;
    apply?: boolean;
  }): Promise<{ theme: ThemeContribution; state: ReturnType<typeof buildPublicState> }>;
  exportVsCode(themeId?: string): Record<string, unknown>;
}

let activeController: ThemeController | null = null;

function sanitizeSettings(
  raw: Partial<ThemePluginSettings> | undefined,
): ThemePluginSettings {
  const cleanCustomColors: Record<string, string> = {};
  if (raw?.colorCustomizations && typeof raw.colorCustomizations === "object") {
    for (const [k, v] of Object.entries(raw.colorCustomizations)) {
      const c = normalizeColor(v);
      if (c) cleanCustomColors[k] = c;
    }
  }

  const cleanSyntax: Partial<ThemeSyntaxColors> = {};
  if (
    raw?.tokenColorCustomizations &&
    typeof raw.tokenColorCustomizations === "object"
  ) {
    for (const key of [
      "keyword",
      "typeName",
      "number",
      "comment",
      "bracket",
      "string",
    ] as const) {
      const c = normalizeColor(raw.tokenColorCustomizations[key]);
      if (c) cleanSyntax[key] = c;
    }
  }

  const customThemes: ThemeContribution[] = Array.isArray(raw?.customThemes)
    ? raw!.customThemes.filter(
        (t): t is ThemeContribution =>
          Boolean(
            t &&
              typeof t.id === "string" &&
              typeof t.name === "string" &&
              t.cssVars &&
              typeof t.cssVars === "object" &&
              t.syntax &&
              typeof t.syntax === "object",
          ),
      )
    : [];

  const pdfMode =
    raw?.pdfMode === "paper" ||
    raw?.pdfMode === "dim" ||
    raw?.pdfMode === "invert" ||
    raw?.pdfMode === "auto"
      ? raw.pdfMode
      : "auto";

  return {
    activeThemeId:
      typeof raw?.activeThemeId === "string" && raw.activeThemeId.trim()
        ? raw.activeThemeId.trim()
        : DEFAULT_THEME_ID,
    autoDetectColorScheme: Boolean(raw?.autoDetectColorScheme),
    preferredLightThemeId:
      typeof raw?.preferredLightThemeId === "string" &&
      raw.preferredLightThemeId.trim()
        ? raw.preferredLightThemeId.trim()
        : DEFAULT_THEME_ID,
    preferredDarkThemeId:
      typeof raw?.preferredDarkThemeId === "string" &&
      raw.preferredDarkThemeId.trim()
        ? raw.preferredDarkThemeId.trim()
        : "vscode-dark-modern",
    pdfMode,
    colorCustomizations: cleanCustomColors,
    tokenColorCustomizations: cleanSyntax,
    customThemes,
  };
}

/**
 * Reads optional workspace `.paperpi/themes/*.json` without creating any directories.
 */
function loadWorkspaceThemesReadOnly(
  workspaceRoot: string,
): ThemeContribution[] {
  if (!workspaceRoot?.trim()) return [];
  const dir = path.join(workspaceRoot, ".paperpi", "themes");
  if (!fs.existsSync(dir)) return [];
  try {
    if (!fs.statSync(dir).isDirectory()) return [];
    const files = fs.readdirSync(dir, { withFileTypes: true });
    const out: ThemeContribution[] = [];
    for (const f of files) {
      if (!f.isFile() || !/\.(json|jsonc)$/i.test(f.name)) continue;
      const abs = path.join(dir, f.name);
      try {
        const rawText = fs.readFileSync(abs, "utf8");
        const parsed = JSON.parse(rawText) as Partial<ThemeContribution>;
        if (
          parsed &&
          typeof parsed.id === "string" &&
          typeof parsed.name === "string" &&
          parsed.cssVars &&
          parsed.syntax
        ) {
          out.push(parsed as ThemeContribution);
          continue;
        }
      } catch {
        // Fallback to VS Code JSONC parser below
      }
      try {
        const rawText = fs.readFileSync(abs, "utf8");
        const fallbackName = f.name.replace(/\.(json|jsonc)$/i, "");
        out.push(parseVsCodeThemeJson(rawText, fallbackName));
      } catch {
        // Ignore malformed optional workspace theme file
      }
    }
    return out;
  } catch {
    return [];
  }
}

function resolveAllThemes(
  settings: ThemePluginSettings,
  workspaceRoot: string,
  slotThemes: ThemeContribution[] = [],
): {
  themes: ThemeContribution[];
  builtinIds: Set<string>;
  customIds: Set<string>;
} {
  const map = new Map<string, ThemeContribution>();
  const builtinIds = new Set<string>();
  const customIds = new Set<string>();

  for (const t of BUILTIN_THEMES) {
    map.set(t.id, t);
    builtinIds.add(t.id);
  }
  for (const t of loadWorkspaceThemesReadOnly(workspaceRoot)) {
    map.set(t.id, t);
    customIds.add(t.id);
  }
  for (const t of slotThemes) {
    if (!t || typeof t.id !== "string" || typeof t.name !== "string") continue;
    map.set(t.id, t);
    if (!builtinIds.has(t.id)) {
      customIds.add(t.id);
    }
  }
  for (const t of settings.customThemes) {
    map.set(t.id, t);
    customIds.add(t.id);
  }

  return {
    themes: [...map.values()],
    builtinIds,
    customIds,
  };
}

function findThemeMatch(
  themes: ThemeContribution[],
  query: string,
): ThemeContribution | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  return (
    themes.find((t) => t.id.toLowerCase() === q) ||
    themes.find((t) => t.name.toLowerCase() === q) ||
    themes.find(
      (t) => t.id.toLowerCase().includes(q) || t.name.toLowerCase().includes(q),
    )
  );
}

function applySettingsToTheme(
  base: ThemeContribution,
  settings: ThemePluginSettings,
): ThemeContribution {
  const pdfOverride =
    settings.pdfMode && settings.pdfMode !== "auto" ? settings.pdfMode : undefined;
  return applyColorCustomizations(base, {
    colorCustomizations: settings.colorCustomizations,
    tokenColorCustomizations: settings.tokenColorCustomizations,
    pdfMode: pdfOverride,
  });
}

function buildPublicState(
  settings: ThemePluginSettings,
  workspaceRoot: string,
  slotThemes: ThemeContribution[] = [],
) {
  const { themes, builtinIds, customIds } = resolveAllThemes(
    settings,
    workspaceRoot,
    slotThemes,
  );
  const baseActive =
    themes.find((t) => t.id === settings.activeThemeId) ||
    themes.find((t) => t.id === DEFAULT_THEME_ID) ||
    themes[0];
  const activeTheme = applySettingsToTheme(baseActive, settings);

  const prefLightBase =
    themes.find((t) => t.id === settings.preferredLightThemeId) ||
    themes.find((t) => t.type === "light" || t.type === "hc-light") ||
    baseActive;
  const prefDarkBase =
    themes.find((t) => t.id === settings.preferredDarkThemeId) ||
    themes.find((t) => t.type === "dark" || t.type === "hc-dark") ||
    baseActive;

  const catalog: ThemeCatalogEntry[] = themes.map((t) => ({
    id: t.id,
    name: t.name,
    type: t.type,
    builtin: builtinIds.has(t.id) && !customIds.has(t.id),
    custom: customIds.has(t.id),
    preview: getThemePreviewSwatches(t),
    description: t.description,
  }));

  const resolvedThemes = themes.map((t) =>
    t.id === activeTheme.id ? activeTheme : applySettingsToTheme(t, {
      ...settings,
      colorCustomizations: {},
      tokenColorCustomizations: {},
    }),
  );

  return {
    settings,
    activeTheme,
    baseActiveTheme: baseActive,
    preferredLightTheme: applySettingsToTheme(prefLightBase, settings),
    preferredDarkTheme: applySettingsToTheme(prefDarkBase, settings),
    catalog,
    themes: resolvedThemes,
    tokenDefinitions: THEME_TOKEN_DEFINITIONS,
  };
}

function buildThemePackFromState(
  state: ReturnType<typeof buildPublicState>,
): ThemePackContribution {
  return {
    activeTheme: state.activeTheme,
    catalog: state.catalog,
    autoDetectColorScheme: state.settings.autoDetectColorScheme,
    preferredLightTheme: state.preferredLightTheme,
    preferredDarkTheme: state.preferredDarkTheme,
    applyRoute: "/api/p/theme-studio/apply",
    themesRoute: "/api/p/theme-studio/themes",
    customizeBlockId: "theme-studio",
  };
}

function buildStandaloneCliFallback(cwd: string) {
  const cfgPath = path.join(cwd, ".paperpi", "config.json");
  const readCfg = (): {
    raw: Record<string, unknown>;
    settings: ThemePluginSettings;
  } => {
    let raw: Record<string, unknown> = {};
    if (fs.existsSync(cfgPath)) {
      try {
        raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
      } catch {
        raw = {};
      }
    }
    const pluginSettings = (raw.pluginSettings || {}) as Record<string, unknown>;
    const mine = (pluginSettings["theme-studio"] || {}) as Partial<ThemePluginSettings>;
    return { raw, settings: sanitizeSettings(mine) };
  };

  const writeCfg = (
    raw: Record<string, unknown>,
    patch: Partial<ThemePluginSettings>,
  ) => {
    const pluginSettings = {
      ...((raw.pluginSettings as Record<string, unknown>) || {}),
    };
    const prev = (pluginSettings["theme-studio"] as Record<string, unknown>) || {};
    pluginSettings["theme-studio"] = { ...prev, ...patch };
    const nextRaw = { ...raw, pluginSettings };
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify(nextRaw, null, 2) + "\n", "utf8");
  };

  return { readCfg, writeCfg };
}

// Level 0: Standard Pi Extension (works standalone in `pi` CLI and inside PaperPi)
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "list_themes",
    label: "List Color Themes",
    description:
      "List available VS Code-style color themes (light, dark, high contrast, and custom themes) along with the active theme and color overrides.",
    parameters: Type.Object({}),
    async execute(_id, _params, _sig, _upd, ctx) {
      if (activeController) {
        const state = activeController.getState();
        const payload = {
          activeThemeId: state.activeTheme.id,
          activeThemeName: state.activeTheme.name,
          autoDetectColorScheme: state.settings.autoDetectColorScheme,
          pdfMode: state.settings.pdfMode || "auto",
          colorCustomizations: state.settings.colorCustomizations,
          tokenColorCustomizations: state.settings.tokenColorCustomizations,
          themes: state.catalog.map((c) => ({
            id: c.id,
            name: c.name,
            type: c.type,
            custom: Boolean(c.custom),
          })),
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          details: payload,
        };
      }

      const { settings } = buildStandaloneCliFallback(ctx.cwd).readCfg();
      const state = buildPublicState(settings, ctx.cwd);
      const payload = {
        activeThemeId: state.activeTheme.id,
        activeThemeName: state.activeTheme.name,
        themes: state.catalog.map((c) => ({
          id: c.id,
          name: c.name,
          type: c.type,
        })),
      };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    },
  });

  pi.registerTool({
    name: "set_color_theme",
    label: "Set Color Theme",
    description:
      "Switch PaperPi's active color theme by theme ID or name (e.g. 'tokyo-night', 'dracula', 'paperpi-warm', 'Dark Modern').",
    parameters: Type.Object({
      themeId: Type.String({
        description: "Theme ID or name (for example: tokyo-night, one-dark-pro, paperpi-warm)",
      }),
      resetCustomizations: Type.Optional(
        Type.Boolean({
          description: "If true, clear any existing colorCustomizations when switching",
        }),
      ),
    }),
    async execute(_id, params, _sig, _upd, ctx) {
      if (activeController) {
        const next = await activeController.applyTheme(params.themeId, {
          resetCustomizations: params.resetCustomizations,
        });
        const payload = {
          ok: true,
          activeThemeId: next.activeTheme.id,
          activeThemeName: next.activeTheme.name,
          type: next.activeTheme.type,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          details: payload,
        };
      }

      const cli = buildStandaloneCliFallback(ctx.cwd);
      const { raw, settings } = cli.readCfg();
      const all = resolveAllThemes(settings, ctx.cwd).themes;
      const found = findThemeMatch(all, params.themeId);
      if (!found) {
        throw new Error(`Theme not found: ${params.themeId}`);
      }
      cli.writeCfg(raw, {
        activeThemeId: found.id,
        ...(params.resetCustomizations
          ? { colorCustomizations: {}, tokenColorCustomizations: {} }
          : {}),
      });
      const payload = { ok: true, activeThemeId: found.id, activeThemeName: found.name };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    },
  });

  pi.registerTool({
    name: "customize_theme_colors",
    label: "Customize Theme Colors",
    description:
      "Modify PaperPi workbench colors (using VS Code keys like 'editor.background' / 'button.background' or CSS vars like '--bg-editor' / '--accent') and LaTeX syntax token colors.",
    parameters: Type.Object({
      colorCustomizations: Type.Optional(
        Type.Record(Type.String(), Type.String(), {
          description:
            "Map of VS Code workbench keys or PaperPi CSS variables to hex colors",
        }),
      ),
      tokenColorCustomizations: Type.Optional(
        Type.Object({
          keyword: Type.Optional(Type.String()),
          typeName: Type.Optional(Type.String()),
          number: Type.Optional(Type.String()),
          comment: Type.Optional(Type.String()),
          bracket: Type.Optional(Type.String()),
          string: Type.Optional(Type.String()),
        }),
      ),
      pdfMode: Type.Optional(
        Type.String({ description: "One of: auto, paper, dim, invert" }),
      ),
      autoDetectColorScheme: Type.Optional(Type.Boolean()),
      reset: Type.Optional(
        Type.Boolean({ description: "If true, reset all color customizations" }),
      ),
    }),
    async execute(_id, params, _sig, _upd, ctx) {
      if (activeController) {
        const next = await activeController.customize({
          colorCustomizations: params.colorCustomizations,
          tokenColorCustomizations: params.tokenColorCustomizations,
          pdfMode:
            params.pdfMode === "paper" ||
            params.pdfMode === "dim" ||
            params.pdfMode === "invert" ||
            params.pdfMode === "auto"
              ? params.pdfMode
              : undefined,
          autoDetectColorScheme: params.autoDetectColorScheme,
          reset: params.reset,
        });
        const payload = {
          ok: true,
          activeThemeId: next.activeTheme.id,
          colorCustomizations: next.settings.colorCustomizations,
          tokenColorCustomizations: next.settings.tokenColorCustomizations,
          pdfMode: next.settings.pdfMode || "auto",
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          details: payload,
        };
      }

      const cli = buildStandaloneCliFallback(ctx.cwd);
      const { raw, settings } = cli.readCfg();
      const nextColor = params.reset
        ? {}
        : { ...settings.colorCustomizations, ...(params.colorCustomizations || {}) };
      const nextSyntax = params.reset
        ? {}
        : {
            ...settings.tokenColorCustomizations,
            ...(params.tokenColorCustomizations || {}),
          };
      cli.writeCfg(raw, {
        colorCustomizations: nextColor,
        tokenColorCustomizations: nextSyntax,
      });
      const payload = { ok: true, colorCustomizations: nextColor, tokenColorCustomizations: nextSyntax };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    },
  });

  pi.registerCommand("theme", {
    description: "Switch or inspect color themes (/theme <name|reset|auto on|off>)",
    async handler(args, ctx) {
      const arg = args.trim();
      if (!activeController) return;
      if (!arg) return;
      if (arg.toLowerCase() === "reset") {
        await activeController.customize({ reset: true });
      } else if (arg.toLowerCase() === "auto on") {
        await activeController.customize({ autoDetectColorScheme: true });
      } else if (arg.toLowerCase() === "auto off") {
        await activeController.customize({ autoDetectColorScheme: false });
      } else {
        await activeController.applyTheme(arg);
      }
      void ctx;
    },
  });
}

// Level 1A: Zero-deletion PaperPi incremental visual & theme surface
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "theme-studio",
    name: "Color Themes",
    version: "0.1.0",
    description:
      "VS Code-style color themes, live workbench & LaTeX syntax color customization, OS light/dark auto-switching, and VS Code JSON theme import/export.",
    builtin: true,
  },
  block: {
    id: "theme-studio",
    label: "Themes",
    icon: "palette",
    description: "Customize workbench & LaTeX colors or import VS Code themes.",
    defaultPinned: false,
  },

  setup(api, ctx) {
    api.defineSlot("theme.presets", {
      description: "Additional color theme presets contributed by downstream plugins",
    });

    api.contribute("team.permissions", {
      id: "theme-manage",
      priority: 50,
      data: {
        id: "theme.manage",
        label: "Manage color themes",
        group: "Appearance",
        defaultRoles: ["owner", "editor"],
        routes: [
          { method: "POST", pattern: "/api/p/theme-studio/apply" },
          { method: "POST", pattern: "/api/p/theme-studio/customize" },
          { method: "POST", pattern: "/api/p/theme-studio/custom" },
          { method: "DELETE", pattern: "/api/p/theme-studio/custom/:id" },
          { method: "POST", pattern: "/api/p/theme-studio/import-vscode" },
        ],
      },
    });

    const readSettings = (): ThemePluginSettings =>
      sanitizeSettings(ctx.getPluginSettings<Partial<ThemePluginSettings>>());

    const readSlotThemes = (): ThemeContribution[] =>
      ctx
        .getSlotContributions<ThemeContribution>("theme.presets")
        .map((c) => c.data)
        .filter(
          (t): t is ThemeContribution =>
            Boolean(
              t &&
                typeof t.id === "string" &&
                typeof t.name === "string" &&
                t.cssVars &&
                typeof t.cssVars === "object" &&
                t.syntax &&
                typeof t.syntax === "object",
            ),
        );

    const syncUIState = (state: ReturnType<typeof buildPublicState>) => {
      api.updateThemePacks([buildThemePackFromState(state)]);
    };

    const notifyThemeChanged = async (
      nextState: ReturnType<typeof buildPublicState>,
      previousThemeId?: string,
    ) => {
      syncUIState(nextState);
      await ctx.emitEvent("theme:changed", {
        theme: nextState.activeTheme,
        previousThemeId,
      });
    };

    const controller: ThemeController = {
      getState() {
        return buildPublicState(readSettings(), ctx.workspaceRoot, readSlotThemes());
      },

      async applyTheme(themeIdOrName, opts) {
        const cur = readSettings();
        const slotThemes = readSlotThemes();
        const { themes } = resolveAllThemes(cur, ctx.workspaceRoot, slotThemes);
        const found = findThemeMatch(themes, themeIdOrName);
        if (!found) {
          throw new Error(`Theme not found: "${themeIdOrName}"`);
        }

        const beforeApply = await ctx.runPipe("theme:before-apply", {
          themeId: found.id,
          theme: found,
          previousThemeId: cur.activeThemeId,
          resetCustomizations: Boolean(opts?.resetCustomizations),
        });
        const effectiveBase = beforeApply?.theme || found;

        const patch: Partial<ThemePluginSettings> = {
          activeThemeId: effectiveBase.id,
        };
        if (effectiveBase.type === "light" || effectiveBase.type === "hc-light") {
          patch.preferredLightThemeId = effectiveBase.id;
        } else {
          patch.preferredDarkThemeId = effectiveBase.id;
        }
        if (opts?.resetCustomizations) {
          patch.colorCustomizations = {};
          patch.tokenColorCustomizations = {};
        }

        await ctx.setPluginSettings(patch);
        const saved = readSettings();
        const nextState = buildPublicState(saved, ctx.workspaceRoot, slotThemes);
        if (effectiveBase !== found) {
          const overridden = applySettingsToTheme(effectiveBase, saved);
          nextState.activeTheme = overridden;
        }
        await notifyThemeChanged(nextState, cur.activeThemeId);
        return nextState;
      },

      async customize(opts) {
        const cur = readSettings();
        const nextColors: Record<string, string> = opts.reset
          ? {}
          : { ...cur.colorCustomizations };
        const nextSyntax: Partial<ThemeSyntaxColors> = opts.reset
          ? {}
          : { ...cur.tokenColorCustomizations };

        if (!opts.reset && opts.colorCustomizations) {
          for (const [key, val] of Object.entries(opts.colorCustomizations)) {
            if (val === null || val === "") {
              delete nextColors[key];
            } else {
              const norm = normalizeColor(val);
              if (norm) nextColors[key] = norm;
            }
          }
        }

        if (!opts.reset && opts.tokenColorCustomizations) {
          for (const [key, val] of Object.entries(opts.tokenColorCustomizations)) {
            if (
              key !== "keyword" &&
              key !== "typeName" &&
              key !== "number" &&
              key !== "comment" &&
              key !== "bracket" &&
              key !== "string"
            ) {
              continue;
            }
            if (val === null || val === "") {
              delete nextSyntax[key];
            } else {
              const norm = normalizeColor(val);
              if (norm) nextSyntax[key] = norm;
            }
          }
        }

        const patch: Partial<ThemePluginSettings> = {
          colorCustomizations: nextColors,
          tokenColorCustomizations: nextSyntax,
        };
        if (opts.pdfMode !== undefined) {
          patch.pdfMode = opts.pdfMode;
        }
        if (opts.autoDetectColorScheme !== undefined) {
          patch.autoDetectColorScheme = Boolean(opts.autoDetectColorScheme);
        }
        if (opts.preferredLightThemeId !== undefined) {
          patch.preferredLightThemeId = opts.preferredLightThemeId;
        }
        if (opts.preferredDarkThemeId !== undefined) {
          patch.preferredDarkThemeId = opts.preferredDarkThemeId;
        }

        await ctx.setPluginSettings(patch);
        const nextState = buildPublicState(
          readSettings(),
          ctx.workspaceRoot,
          readSlotThemes(),
        );
        await notifyThemeChanged(nextState, cur.activeThemeId);
        return nextState;
      },

      async saveCustomTheme(opts) {
        const cleanName = opts.name.trim();
        if (!cleanName) {
          throw new Error("Theme name is required.");
        }
        const cur = readSettings();
        const slotThemes = readSlotThemes();
        const { themes } = resolveAllThemes(cur, ctx.workspaceRoot, slotThemes);
        const baseId = opts.baseThemeId || cur.activeThemeId;
        const base =
          themes.find((t) => t.id === baseId) ||
          themes.find((t) => t.id === DEFAULT_THEME_ID) ||
          themes[0];
        const baked = applySettingsToTheme(base, cur);

        const slug =
          cleanName
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, "") || "custom";
        const desiredId = opts.id?.trim() || `custom-${slug}`;
        const safeId = BUILTIN_THEMES.some((b) => b.id === desiredId)
          ? `custom-${desiredId}`
          : desiredId;

        const savedTheme: ThemeContribution = {
          ...baked,
          id: safeId,
          name: cleanName,
          description:
            opts.description?.trim() || `Custom theme based on ${base.name}`,
        };

        const nextCustom = cur.customThemes.filter((t) => t.id !== safeId);
        nextCustom.push(savedTheme);

        await ctx.setPluginSettings({
          customThemes: nextCustom,
          activeThemeId: safeId,
          colorCustomizations: {},
          tokenColorCustomizations: {},
        });
        const nextState = buildPublicState(
          readSettings(),
          ctx.workspaceRoot,
          slotThemes,
        );
        await notifyThemeChanged(nextState, cur.activeThemeId);
        return { theme: savedTheme, state: nextState };
      },

      async deleteCustomTheme(id) {
        const cleanId = id.trim();
        const cur = readSettings();
        const nextCustom = cur.customThemes.filter((t) => t.id !== cleanId);
        const nextActiveId =
          cur.activeThemeId === cleanId ? DEFAULT_THEME_ID : cur.activeThemeId;
        await ctx.setPluginSettings({
          customThemes: nextCustom,
          activeThemeId: nextActiveId,
        });
        const nextState = buildPublicState(
          readSettings(),
          ctx.workspaceRoot,
          readSlotThemes(),
        );
        await notifyThemeChanged(nextState, cur.activeThemeId);
        return nextState;
      },

      async importVsCode(opts) {
        const parsed = parseVsCodeThemeJson(
          typeof opts.json === "string"
            ? opts.json
            : (opts.json as Record<string, unknown>),
          opts.name,
        );
        const cur = readSettings();
        const nextCustom = cur.customThemes.filter((t) => t.id !== parsed.id);
        nextCustom.push(parsed);

        const shouldApply = opts.apply !== false;
        await ctx.setPluginSettings({
          customThemes: nextCustom,
          ...(shouldApply
            ? {
                activeThemeId: parsed.id,
                colorCustomizations: {},
                tokenColorCustomizations: {},
              }
            : {}),
        });
        const nextState = buildPublicState(
          readSettings(),
          ctx.workspaceRoot,
          readSlotThemes(),
        );
        await notifyThemeChanged(nextState, cur.activeThemeId);
        return { theme: parsed, state: nextState };
      },

      exportVsCode(themeId) {
        const state = buildPublicState(
          readSettings(),
          ctx.workspaceRoot,
          readSlotThemes(),
        );
        const target = themeId
          ? state.themes.find((t) => t.id === themeId) || state.activeTheme
          : state.activeTheme;
        return exportToVsCodeThemeJson(target);
      },
    };

    activeController = controller;
    api.onDispose(() => {
      if (activeController === controller) {
        activeController = null;
      }
    });

    api.provideService("theme.controller", {
      getState: () => controller.getState(),
      getActiveTheme: () => controller.getState().activeTheme,
      applyTheme: (
        themeIdOrName: string,
        opts?: { resetCustomizations?: boolean },
      ) => controller.applyTheme(themeIdOrName, opts),
      customize: (opts: Parameters<ThemeController["customize"]>[0]) =>
        controller.customize(opts),
      exportVsCode: (themeId?: string) => controller.exportVsCode(themeId),
    });

    let lastSlotPresetKey = readSlotThemes()
      .map((t) => t.id)
      .join(",");
    const syncSlotPresetsIfChanged = () => {
      const nextKey = readSlotThemes()
        .map((t) => t.id)
        .join(",");
      if (nextKey !== lastSlotPresetKey) {
        lastSlotPresetKey = nextKey;
        syncUIState(controller.getState());
      }
    };
    api.on("plugin:activated", syncSlotPresetsIfChanged);
    api.on("plugin:deactivated", syncSlotPresetsIfChanged);

    const initialState = controller.getState();

    api.registerView({ dir: path.join(import.meta.dirname, "ui") });

    api.registerUI({
      themePacks: [buildThemePackFromState(initialState)],
      settingsSchema: {
        title: "Theme & Color Settings",
        description:
          "Configure active VS Code-style color theme, OS auto-detection, and PDF dark-mode rendering.",
        fields: [
          {
            key: "activeThemeId",
            label: "Active Color Theme",
            type: "select",
            defaultValue: DEFAULT_THEME_ID,
            options: initialState.catalog.map((c) => ({
              value: c.id,
              label: c.name,
            })),
          },
          {
            key: "autoDetectColorScheme",
            label: "Follow OS Light/Dark Mode (window.autoDetectColorScheme)",
            type: "boolean",
            defaultValue: false,
          },
          {
            key: "preferredLightThemeId",
            label: "Preferred Light Theme",
            type: "select",
            defaultValue: DEFAULT_THEME_ID,
            options: initialState.catalog
              .filter((c) => c.type === "light" || c.type === "hc-light")
              .map((c) => ({ value: c.id, label: c.name })),
          },
          {
            key: "preferredDarkThemeId",
            label: "Preferred Dark Theme",
            type: "select",
            defaultValue: "vscode-dark-modern",
            options: initialState.catalog
              .filter((c) => c.type === "dark" || c.type === "hc-dark")
              .map((c) => ({ value: c.id, label: c.name })),
          },
          {
            key: "pdfMode",
            label: "PDF Page Presentation",
            type: "select",
            defaultValue: "auto",
            options: [
              { value: "auto", label: "Warm Archival Paper (Default)" },
              { value: "paper", label: "Paper White (Standard Academic)" },
              { value: "dim", label: "Dimmed Paper (86% Brightness)" },
              { value: "invert", label: "Inverted Night Reading" },
            ],
          },
        ],
      },
      i18n: {
        "zh-CN": THEME_STUDIO_ZH_CN,
      },
    });

    api.registerCommand({
      name: "theme",
      description:
        "Switch or inspect color themes (usage: /theme [themeId|name|reset|auto on|off])",
      usage: "/theme [themeId|reset|auto on|off]",
      async run(args) {
        const arg = args.trim();
        if (!arg) {
          const st = controller.getState();
          return {
            ok: true,
            activeThemeId: st.activeTheme.id,
            activeThemeName: st.activeTheme.name,
            autoDetectColorScheme: st.settings.autoDetectColorScheme,
            themes: st.catalog.map((c) => ({ id: c.id, name: c.name, type: c.type })),
          };
        }
        const lower = arg.toLowerCase();
        if (lower === "reset") {
          const next = await controller.customize({ reset: true });
          return { ok: true, activeThemeId: next.activeTheme.id, reset: true };
        }
        if (lower === "auto on" || lower === "auto off") {
          const next = await controller.customize({
            autoDetectColorScheme: lower === "auto on",
          });
          return {
            ok: true,
            autoDetectColorScheme: next.settings.autoDetectColorScheme,
          };
        }
        const next = await controller.applyTheme(arg);
        return {
          ok: true,
          activeThemeId: next.activeTheme.id,
          activeThemeName: next.activeTheme.name,
          type: next.activeTheme.type,
        };
      },
    });

    // --- HTTP Control Plane Routes (/api/p/theme-studio/*) ---
    api.registerRoute("GET", "/state", () => controller.getState());

    api.registerRoute("GET", "/themes", () => {
      const state = controller.getState();
      return {
        activeThemeId: state.activeTheme.id,
        autoDetectColorScheme: state.settings.autoDetectColorScheme,
        catalog: state.catalog,
        themes: state.themes,
      };
    });

    api.registerRoute("POST", "/apply", async (req) => {
      const body = (req.body || {}) as {
        themeId?: string;
        resetCustomizations?: boolean;
      };
      if (!body.themeId?.trim()) {
        return { status: 400, body: { error: "themeId is required." } };
      }
      try {
        const state = await controller.applyTheme(body.themeId, {
          resetCustomizations: body.resetCustomizations,
        });
        return { ok: true, state };
      } catch (err) {
        return {
          status: 404,
          body: { error: err instanceof Error ? err.message : String(err) },
        };
      }
    });

    api.registerRoute("POST", "/customize", async (req) => {
      const body = (req.body || {}) as {
        colorCustomizations?: Record<string, string | null>;
        tokenColorCustomizations?: Record<string, string | null>;
        pdfMode?: ThemePdfMode | "auto";
        reset?: boolean;
        autoDetectColorScheme?: boolean;
        preferredLightThemeId?: string;
        preferredDarkThemeId?: string;
      };
      const state = await controller.customize(body);
      return { ok: true, state };
    });

    api.registerRoute("POST", "/custom", async (req) => {
      const body = (req.body || {}) as {
        id?: string;
        name?: string;
        baseThemeId?: string;
        description?: string;
      };
      if (!body.name?.trim()) {
        return { status: 400, body: { error: "Theme name is required." } };
      }
      const res = await controller.saveCustomTheme({
        id: body.id,
        name: body.name,
        baseThemeId: body.baseThemeId,
        description: body.description,
      });
      return { ok: true, ...res };
    });

    api.registerRoute("DELETE", "/custom/:id", async (req) => {
      const state = await controller.deleteCustomTheme(req.params.id);
      return { ok: true, state };
    });

    api.registerRoute("POST", "/import-vscode", async (req) => {
      const body = (req.body || {}) as {
        json?: unknown;
        name?: string;
        apply?: boolean;
      };
      if (body.json === undefined) {
        return { status: 400, body: { error: "Missing VS Code theme JSON." } };
      }
      try {
        const res = await controller.importVsCode({
          json: body.json,
          name: body.name,
          apply: body.apply,
        });
        return { ok: true, ...res };
      } catch (err) {
        return {
          status: 400,
          body: { error: err instanceof Error ? err.message : String(err) },
        };
      }
    });

    api.registerRoute("GET", "/export-vscode", (req) => {
      return controller.exportVsCode(req.query.themeId);
    });
  },
});
