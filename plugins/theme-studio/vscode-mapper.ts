import type {
  ThemeAppearance,
  ThemeContribution,
  ThemePdfMode,
  ThemeSyntaxColors,
} from "../../sdk/index.ts";
import { buildThemeFromSpec } from "./presets.ts";
import {
  hexWithAlpha,
  mixHex,
  normalizeColor,
  pickContrastForeground,
  relativeLuminance,
  THEME_TOKEN_DEFINITIONS,
  toSixDigitHex,
  VSCODE_KEY_TO_TOKEN,
} from "./tokens.ts";

/**
 * Strips // line comments, /* block comments * /, and trailing commas from JSONC
 * while preserving string literals intact.
 */
export function stripJsonComments(input: string): string {
  let out = "";
  let inString = false;
  let escape = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n" && input[i] !== "\r") {
        i++;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) {
        i++;
      }
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  // Remove trailing commas outside strings
  let cleaned = "";
  inString = false;
  escape = false;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    if (inString) {
      cleaned += ch;
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k++;
      if (out[k] === "}" || out[k] === "]") {
        continue;
      }
    }
    cleaned += ch;
  }

  return cleaned;
}

function slugifyThemeName(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "imported-theme"
  );
}

interface VsCodeTokenColorRule {
  name?: string;
  scope?: string | string[];
  settings?: {
    foreground?: string;
    fontStyle?: string;
  };
}

interface VsCodeThemeInput {
  name?: string;
  type?: string;
  colors?: Record<string, unknown>;
  tokenColors?: VsCodeTokenColorRule[];
}

function detectAppearance(
  rawType: unknown,
  colors: Record<string, string>,
): ThemeAppearance {
  const t = typeof rawType === "string" ? rawType.trim().toLowerCase() : "";
  if (t === "hc" || t === "hcdark" || t === "hc-dark" || t === "hc-black") {
    return "hc-dark";
  }
  if (t === "hclight" || t === "hc-light" || t === "hc-white") {
    return "hc-light";
  }
  if (t === "light" || t === "vs") return "light";
  if (t === "dark" || t === "vs-dark") return "dark";

  const bg = colors["editor.background"] || colors["panel.background"];
  if (bg && relativeLuminance(bg) >= 0.45) {
    return "light";
  }
  return "dark";
}

function resolveColorFromDict(
  colors: Record<string, string>,
  primaryKey: string,
  fallbacks: string[],
): string | null {
  const candidates = [primaryKey, ...fallbacks];
  for (const k of candidates) {
    const val = colors[k];
    if (val) return val;
  }
  return null;
}

function extractSyntaxFromTokenColors(
  tokenColors: VsCodeTokenColorRule[] | undefined,
  appearance: ThemeAppearance,
): ThemeSyntaxColors {
  const isDark = appearance === "dark" || appearance === "hc-dark";
  const defaults: ThemeSyntaxColors = isDark
    ? {
        keyword: "#569CD6",
        typeName: "#4EC9B0",
        number: "#B5CEA8",
        comment: "#6A9955",
        bracket: "#858585",
        string: "#CE9178",
      }
    : {
        keyword: "#2B4C7E",
        typeName: "#6B4C9A",
        number: "#9A5B13",
        comment: "#8A867E",
        bracket: "#8A867E",
        string: "#166534",
      };

  if (!Array.isArray(tokenColors)) return defaults;

  const findByScopes = (prefixes: string[]): string | null => {
    for (const prefix of prefixes) {
      for (const rule of tokenColors) {
        const fg = normalizeColor(rule?.settings?.foreground);
        if (!fg) continue;
        const rawScopes = Array.isArray(rule.scope)
          ? rule.scope
          : typeof rule.scope === "string"
            ? rule.scope.split(",")
            : [];
        for (const s of rawScopes) {
          const clean = s.trim().toLowerCase();
          if (!clean) continue;
          if (clean === prefix || clean.startsWith(`${prefix}.`)) {
            return fg;
          }
        }
      }
    }
    return null;
  };

  return {
    keyword:
      findByScopes(["keyword", "keyword.control", "storage.type", "storage", "support.function"]) ||
      defaults.keyword,
    typeName:
      findByScopes(["entity.name.type", "entity.name.class", "support.class", "entity.name.function", "entity.name"]) ||
      defaults.typeName,
    number:
      findByScopes(["constant.numeric", "constant.language", "constant", "markup.inline.raw"]) ||
      defaults.number,
    comment:
      findByScopes(["comment", "comment.line", "comment.block"]) ||
      defaults.comment,
    bracket:
      findByScopes(["punctuation", "meta.brace", "punctuation.definition"]) ||
      defaults.bracket,
    string:
      findByScopes(["string", "string.quoted"]) ||
      defaults.string,
  };
}

export function parseVsCodeThemeJson(
  raw: string | Record<string, unknown>,
  fallbackName?: string,
): ThemeContribution {
  let parsed: VsCodeThemeInput;
  if (typeof raw === "string") {
    const cleaned = stripJsonComments(raw);
    parsed = JSON.parse(cleaned) as VsCodeThemeInput;
  } else {
    parsed = raw as VsCodeThemeInput;
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid VS Code theme JSON object.");
  }

  const normalizedColors: Record<string, string> = {};
  if (parsed.colors && typeof parsed.colors === "object") {
    for (const [k, v] of Object.entries(parsed.colors)) {
      const c = normalizeColor(v);
      if (c) normalizedColors[k] = c;
    }
  }

  const appearance = detectAppearance(parsed.type, normalizedColors);
  const isDark = appearance === "dark" || appearance === "hc-dark";

  const editor =
    resolveColorFromDict(normalizedColors, "editor.background", ["panel.background"]) ||
    (isDark ? "#1E1E1E" : "#FFFFFF");
  const sidebar =
    resolveColorFromDict(normalizedColors, "sideBar.background", ["activityBar.background"]) ||
    (isDark ? mixHex(editor, "#000000", 0.16) : mixHex(editor, "#000000", 0.04));
  const chrome =
    resolveColorFromDict(normalizedColors, "titleBar.activeBackground", [
      "activityBar.background",
      "sideBar.background",
    ]) || sidebar;
  const surface =
    resolveColorFromDict(normalizedColors, "panel.background", ["editorWidget.background"]) ||
    (isDark ? mixHex(editor, "#FFFFFF", 0.04) : "#FFFFFF");
  const subtle =
    resolveColorFromDict(normalizedColors, "sideBarSectionHeader.background", [
      "editorWidget.background",
    ]) || mixHex(editor, sidebar, 0.5);
  const tray =
    resolveColorFromDict(normalizedColors, "editorGroupHeader.tabsBackground", [
      "tab.inactiveBackground",
    ]) || (isDark ? mixHex(sidebar, "#000000", 0.18) : mixHex(sidebar, "#000000", 0.03));
  const hover =
    resolveColorFromDict(normalizedColors, "list.hoverBackground", [
      "toolbar.hoverBackground",
    ]) || (isDark ? mixHex(editor, "#FFFFFF", 0.08) : mixHex(editor, "#000000", 0.06));
  const input =
    resolveColorFromDict(normalizedColors, "input.background", ["dropdown.background"]) ||
    (isDark ? mixHex(editor, "#FFFFFF", 0.03) : "#FFFFFF");

  const inkPrimary =
    resolveColorFromDict(normalizedColors, "editor.foreground", ["foreground"]) ||
    (isDark ? "#E0E0E0" : "#1A1A1A");
  const inkSecondary =
    resolveColorFromDict(normalizedColors, "descriptionForeground", ["sideBar.foreground"]) ||
    mixHex(inkPrimary, editor, 0.28);
  const inkMuted =
    resolveColorFromDict(normalizedColors, "disabledForeground", [
      "editorLineNumber.foreground",
    ]) || mixHex(inkPrimary, editor, 0.52);

  const borderHairline =
    resolveColorFromDict(normalizedColors, "panel.border", [
      "sideBar.border",
      "editorGroup.border",
    ]) || mixHex(editor, inkMuted, isDark ? 0.25 : 0.22);
  const borderPopover =
    resolveColorFromDict(normalizedColors, "widget.border", [
      "input.border",
      "dropdown.border",
    ]) || mixHex(editor, inkMuted, isDark ? 0.42 : 0.36);

  const accent =
    resolveColorFromDict(normalizedColors, "button.background", [
      "focusBorder",
      "textLink.foreground",
      "activityBarBadge.background",
    ]) || (isDark ? "#3794FF" : "#2B4C7E");
  const accentHover =
    resolveColorFromDict(normalizedColors, "button.hoverBackground", []) || undefined;
  const accentFg =
    resolveColorFromDict(normalizedColors, "button.foreground", []) ||
    pickContrastForeground(accent);
  const accentSoft =
    resolveColorFromDict(normalizedColors, "list.activeSelectionBackground", [
      "editor.inactiveSelectionBackground",
    ]) || undefined;
  const accentBorder =
    resolveColorFromDict(normalizedColors, "focusBorder", []) || undefined;

  const gutterFg =
    resolveColorFromDict(normalizedColors, "editorLineNumber.foreground", []) || undefined;
  const activeLine =
    resolveColorFromDict(normalizedColors, "editor.lineHighlightBackground", []) || undefined;
  const selection =
    resolveColorFromDict(normalizedColors, "editor.selectionBackground", []) || undefined;
  const cursor =
    resolveColorFromDict(normalizedColors, "editorCursor.foreground", []) || undefined;

  const okFg =
    resolveColorFromDict(normalizedColors, "gitDecoration.addedResourceForeground", [
      "testing.iconPassed",
    ]) || undefined;
  const okBg =
    resolveColorFromDict(normalizedColors, "diffEditor.insertedTextBackground", []) ||
    undefined;
  const warnFg =
    resolveColorFromDict(normalizedColors, "editorWarning.foreground", [
      "list.warningForeground",
    ]) || undefined;
  const warnBg =
    resolveColorFromDict(normalizedColors, "editorWarning.background", []) || undefined;
  const errorFg =
    resolveColorFromDict(normalizedColors, "errorForeground", [
      "editorError.foreground",
      "gitDecoration.deletedResourceForeground",
    ]) || undefined;
  const errorBg =
    resolveColorFromDict(normalizedColors, "diffEditor.removedTextBackground", [
      "inputValidation.errorBackground",
    ]) || undefined;

  const syntax = extractSyntaxFromTokenColors(parsed.tokenColors, appearance);
  const themeName = (parsed.name || fallbackName || "Imported VS Code Theme").trim();
  const id = `custom-${slugifyThemeName(themeName)}`;

  const built = buildThemeFromSpec({
    id,
    name: themeName,
    type: appearance,
    description: `Imported VS Code ${appearance} color theme.`,
    pdfMode: isDark ? "dim" : "paper",
    chrome,
    editor,
    surface,
    subtle,
    sidebar,
    tray,
    hover,
    input,
    borderHairline,
    borderPopover,
    inkPrimary,
    inkSecondary,
    inkMuted,
    accent,
    accentHover,
    accentFg,
    accentSoft,
    accentBorder,
    gutterFg,
    activeLine,
    selection,
    cursor,
    okBg,
    okFg,
    warnBg,
    warnFg,
    errorBg,
    errorFg,
    syntax,
  });

  // Preserve original VS Code color tokens alongside derived ones
  built.vscodeColors = {
    ...(built.vscodeColors || {}),
    ...normalizedColors,
  };
  return built;
}

export function exportToVsCodeThemeJson(
  theme: ThemeContribution,
): Record<string, unknown> {
  const colors: Record<string, string> = { ...(theme.vscodeColors || {}) };
  for (const def of THEME_TOKEN_DEFINITIONS) {
    if (def.kind !== "cssVar") continue;
    const val = theme.cssVars[def.key];
    if (val) {
      colors[def.vscodeKey] = val;
    }
  }

  const vscodeType =
    theme.type === "hc-dark"
      ? "hcDark"
      : theme.type === "hc-light"
        ? "hcLight"
        : theme.type;

  return {
    $schema: "vscode://schemas/color-theme",
    name: theme.name,
    type: vscodeType,
    colors,
    tokenColors: [
      {
        name: "LaTeX Commands & Keywords",
        scope: ["keyword", "keyword.control", "storage.type", "support.function"],
        settings: { foreground: theme.syntax.keyword },
      },
      {
        name: "LaTeX Environments & Types",
        scope: ["entity.name.type", "entity.name.function", "support.class"],
        settings: { foreground: theme.syntax.typeName },
      },
      {
        name: "Math & Numbers",
        scope: ["constant.numeric", "constant.language", "markup.inline.raw"],
        settings: { foreground: theme.syntax.number },
      },
      {
        name: "Comments",
        scope: ["comment", "comment.line", "comment.block"],
        settings: { foreground: theme.syntax.comment, fontStyle: "italic" },
      },
      {
        name: "Braces & Punctuation",
        scope: ["punctuation", "meta.brace", "punctuation.definition"],
        settings: { foreground: theme.syntax.bracket },
      },
      {
        name: "Strings & Literals",
        scope: ["string", "string.quoted"],
        settings: { foreground: theme.syntax.string || theme.syntax.number },
      },
    ],
  };
}

export function applyColorCustomizations(
  base: ThemeContribution,
  opts: {
    colorCustomizations?: Record<string, string>;
    tokenColorCustomizations?: Partial<ThemeSyntaxColors>;
    pdfMode?: ThemePdfMode;
  },
): ThemeContribution {
  const cssVars: Record<string, string> = { ...base.cssVars };
  const syntax: ThemeSyntaxColors = { ...base.syntax };
  const vscodeColors: Record<string, string> = { ...(base.vscodeColors || {}) };
  const isDark = base.type === "dark" || base.type === "hc-dark";

  const overriddenKeys = new Set<string>();

  if (opts.colorCustomizations) {
    for (const [rawKey, rawVal] of Object.entries(opts.colorCustomizations)) {
      const val = normalizeColor(rawVal);
      if (!val) continue;
      const key = rawKey.trim();

      if (key.startsWith("--syntax-")) {
        const synKey = key.slice("--syntax-".length);
        if (synKey === "type") syntax.typeName = val;
        else if (synKey === "keyword" || synKey === "number" || synKey === "comment" || synKey === "bracket" || synKey === "string") {
          syntax[synKey] = val;
        }
        continue;
      }

      if (key.startsWith("--")) {
        cssVars[key] = val;
        overriddenKeys.add(key);
        const def = THEME_TOKEN_DEFINITIONS.find(
          (d) => d.kind === "cssVar" && d.key === key,
        );
        if (def) {
          vscodeColors[def.vscodeKey] = val;
        }
        continue;
      }

      // VS Code workbench color key
      vscodeColors[key] = val;
      const mapped = VSCODE_KEY_TO_TOKEN.get(key);
      if (mapped && mapped.kind === "cssVar") {
        cssVars[mapped.key] = val;
        overriddenKeys.add(mapped.key);
      }
    }
  }

  if (opts.tokenColorCustomizations) {
    for (const [k, rawVal] of Object.entries(opts.tokenColorCustomizations)) {
      const val = normalizeColor(rawVal);
      if (!val) continue;
      if (
        k === "keyword" ||
        k === "typeName" ||
        k === "number" ||
        k === "comment" ||
        k === "bracket" ||
        k === "string"
      ) {
        syntax[k] = val;
      }
    }
  }

  // Keep derived accent/editor/status tokens harmonious unless explicitly overridden
  if (overriddenKeys.has("--accent")) {
    const accHex = toSixDigitHex(cssVars["--accent"], "#2B4C7E");
    if (!overriddenKeys.has("--accent-fg")) {
      cssVars["--accent-fg"] = pickContrastForeground(accHex);
      vscodeColors["button.foreground"] = cssVars["--accent-fg"];
    }
    if (!overriddenKeys.has("--accent-hover")) {
      cssVars["--accent-hover"] = isDark
        ? mixHex(accHex, "#FFFFFF", 0.14)
        : mixHex(accHex, "#000000", 0.14);
      vscodeColors["button.hoverBackground"] = cssVars["--accent-hover"];
    }
    if (!overriddenKeys.has("--accent-soft")) {
      const surfaceHex = toSixDigitHex(cssVars["--bg-surface"] || "#FFFFFF", "#FFFFFF");
      cssVars["--accent-soft"] = mixHex(surfaceHex, accHex, isDark ? 0.2 : 0.1);
      vscodeColors["list.activeSelectionBackground"] = cssVars["--accent-soft"];
    }
    if (!overriddenKeys.has("--accent-border")) {
      const popHex = toSixDigitHex(cssVars["--border-popover"] || "#D6D3CC", "#D6D3CC");
      cssVars["--accent-border"] = mixHex(popHex, accHex, isDark ? 0.5 : 0.35);
      vscodeColors["focusBorder"] = cssVars["--accent-border"];
    }
  }

  if (overriddenKeys.has("--bg-editor")) {
    cssVars["--editor-gutter-bg"] = cssVars["--bg-editor"];
  }
  if (overriddenKeys.has("--bg-surface") || overriddenKeys.has("--border-hairline")) {
    cssVars["--border-subtle"] = mixHex(
      toSixDigitHex(cssVars["--bg-surface"] || "#FFFFFF", "#FFFFFF"),
      toSixDigitHex(cssVars["--border-hairline"] || "#E7E5E0", "#E7E5E0"),
      0.72,
    );
  }
  if (overriddenKeys.has("--status-ok-bg")) {
    cssVars["--diff-add-bg"] = cssVars["--status-ok-bg"];
  }
  if (overriddenKeys.has("--status-ok-fg")) {
    cssVars["--diff-add-ink"] = cssVars["--status-ok-fg"];
  }
  if (overriddenKeys.has("--status-ok-bg") || overriddenKeys.has("--status-ok-fg")) {
    cssVars["--status-ok-border"] = mixHex(
      toSixDigitHex(cssVars["--status-ok-bg"] || "#ECFDF3", "#ECFDF3"),
      toSixDigitHex(cssVars["--status-ok-fg"] || "#166534", "#166534"),
      0.32,
    );
  }
  if (overriddenKeys.has("--status-error-bg")) {
    cssVars["--diff-del-bg"] = cssVars["--status-error-bg"];
  }
  if (overriddenKeys.has("--status-error-fg")) {
    cssVars["--diff-del-ink"] = cssVars["--status-error-fg"];
  }
  if (overriddenKeys.has("--status-error-bg") || overriddenKeys.has("--status-error-fg")) {
    cssVars["--status-error-border"] = mixHex(
      toSixDigitHex(cssVars["--status-error-bg"] || "#FDECEC", "#FDECEC"),
      toSixDigitHex(cssVars["--status-error-fg"] || "#B42318", "#B42318"),
      0.32,
    );
  }
  if (overriddenKeys.has("--bg-chrome") || overriddenKeys.has("--ink-muted")) {
    const chromeHex = toSixDigitHex(cssVars["--bg-chrome"] || "#F9F8F6", "#F9F8F6");
    const mutedHex = toSixDigitHex(cssVars["--ink-muted"] || "#8A867E", "#8A867E");
    cssVars["--scrollbar-thumb"] = mixHex(chromeHex, mutedHex, isDark ? 0.34 : 0.28);
    cssVars["--scrollbar-thumb-hover"] = mixHex(chromeHex, mutedHex, isDark ? 0.52 : 0.45);
  }
  if (overriddenKeys.has("--bg-hover") && !overriddenKeys.has("--editor-active-line")) {
    cssVars["--editor-active-line"] = hexWithAlpha(
      toSixDigitHex(cssVars["--bg-hover"], "#E8E5DE"),
      isDark ? 0.45 : 0.55,
    );
  }

  return {
    ...base,
    cssVars,
    syntax,
    vscodeColors,
    pdfMode: opts.pdfMode ?? base.pdfMode ?? "paper",
  };
}
