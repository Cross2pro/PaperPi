export type ThemeTokenGroup =
  | "surfaces"
  | "borders"
  | "text"
  | "accent"
  | "editor"
  | "status"
  | "syntax";

export interface ThemeTokenDefinition {
  key: string;
  kind: "cssVar" | "syntax";
  vscodeKey: string;
  vscodeFallbacks: string[];
  group: ThemeTokenGroup;
  label: string;
  description: string;
  defaultValue: string;
}

export const THEME_TOKEN_DEFINITIONS: ThemeTokenDefinition[] = [
  // --- Surfaces (8) ---
  {
    key: "--bg-chrome",
    kind: "cssVar",
    vscodeKey: "titleBar.activeBackground",
    vscodeFallbacks: ["editorGroupHeader.tabsBackground", "editor.background"],
    group: "surfaces",
    label: "App Chrome Background",
    description: "Top navigation bar and outer workbench canvas",
    defaultValue: "#F9F8F6",
  },
  {
    key: "--bg-editor",
    kind: "cssVar",
    vscodeKey: "editor.background",
    vscodeFallbacks: [],
    group: "surfaces",
    label: "Editor Background",
    description: "LaTeX CodeMirror editor surface",
    defaultValue: "#FFFFFF",
  },
  {
    key: "--bg-surface",
    kind: "cssVar",
    vscodeKey: "panel.background",
    vscodeFallbacks: ["editorWidget.background", "editor.background"],
    group: "surfaces",
    label: "Card & Panel Surface",
    description: "Cards, dialogs, popovers, and elevated panels",
    defaultValue: "#FFFFFF",
  },
  {
    key: "--bg-subtle",
    kind: "cssVar",
    vscodeKey: "sideBarSectionHeader.background",
    vscodeFallbacks: ["editorWidget.background", "sideBar.background"],
    group: "surfaces",
    label: "Subtle Surface",
    description: "Secondary strips, tool outputs, and inset containers",
    defaultValue: "#FAF9F7",
  },
  {
    key: "--bg-sidebar",
    kind: "cssVar",
    vscodeKey: "sideBar.background",
    vscodeFallbacks: ["editor.background"],
    group: "surfaces",
    label: "Sidebar Background",
    description: "Manuscript file rail, outline, and library sidebars",
    defaultValue: "#F3F1EC",
  },
  {
    key: "--bg-tray",
    kind: "cssVar",
    vscodeKey: "editorGroupHeader.tabsBackground",
    vscodeFallbacks: ["sideBar.background", "editor.background"],
    group: "surfaces",
    label: "Viewport & Tray Background",
    description: "PDF reader backdrop and secondary split trays",
    defaultValue: "#EFECE6",
  },
  {
    key: "--bg-hover",
    kind: "cssVar",
    vscodeKey: "list.hoverBackground",
    vscodeFallbacks: ["toolbar.hoverBackground"],
    group: "surfaces",
    label: "Hover Highlight",
    description: "List item and icon button hover fill",
    defaultValue: "#E8E5DE",
  },
  {
    key: "--bg-input",
    kind: "cssVar",
    vscodeKey: "input.background",
    vscodeFallbacks: ["dropdown.background", "editor.background"],
    group: "surfaces",
    label: "Input Background",
    description: "Text inputs, search fields, and select boxes",
    defaultValue: "#FFFFFF",
  },

  // --- Borders (2) ---
  {
    key: "--border-hairline",
    kind: "cssVar",
    vscodeKey: "panel.border",
    vscodeFallbacks: ["sideBar.border", "editorGroup.border"],
    group: "borders",
    label: "Hairline Border",
    description: "Primary structural dividers and card outlines",
    defaultValue: "#E7E5E0",
  },
  {
    key: "--border-popover",
    kind: "cssVar",
    vscodeKey: "widget.border",
    vscodeFallbacks: ["input.border", "panel.border"],
    group: "borders",
    label: "Control & Popover Border",
    description: "Stronger borders on inputs, menus, and floating pills",
    defaultValue: "#D6D3CC",
  },

  // --- Text (3) ---
  {
    key: "--ink-primary",
    kind: "cssVar",
    vscodeKey: "editor.foreground",
    vscodeFallbacks: ["foreground"],
    group: "text",
    label: "Primary Text",
    description: "Main body copy, headings, and editor foreground",
    defaultValue: "#1A1A1A",
  },
  {
    key: "--ink-secondary",
    kind: "cssVar",
    vscodeKey: "descriptionForeground",
    vscodeFallbacks: ["sideBar.foreground", "foreground"],
    group: "text",
    label: "Secondary Text",
    description: "Labels, metadata, and subdued descriptions",
    defaultValue: "#6B6862",
  },
  {
    key: "--ink-muted",
    kind: "cssVar",
    vscodeKey: "disabledForeground",
    vscodeFallbacks: ["editorLineNumber.foreground", "descriptionForeground"],
    group: "text",
    label: "Muted & Placeholder Text",
    description: "Placeholders, disabled captions, and subtle icons",
    defaultValue: "#8A867E",
  },

  // --- Accent (5) ---
  {
    key: "--accent",
    kind: "cssVar",
    vscodeKey: "button.background",
    vscodeFallbacks: ["focusBorder", "textLink.foreground"],
    group: "accent",
    label: "Accent Color",
    description: "Primary buttons, active tabs, and brand highlights",
    defaultValue: "#2B4C7E",
  },
  {
    key: "--accent-hover",
    kind: "cssVar",
    vscodeKey: "button.hoverBackground",
    vscodeFallbacks: ["button.background"],
    group: "accent",
    label: "Accent Hover",
    description: "Primary button hover background",
    defaultValue: "#223D66",
  },
  {
    key: "--accent-fg",
    kind: "cssVar",
    vscodeKey: "button.foreground",
    vscodeFallbacks: [],
    group: "accent",
    label: "Accent Foreground",
    description: "Text/icon color rendered on top of Accent fill",
    defaultValue: "#FFFFFF",
  },
  {
    key: "--accent-soft",
    kind: "cssVar",
    vscodeKey: "list.activeSelectionBackground",
    vscodeFallbacks: ["editor.inactiveSelectionBackground"],
    group: "accent",
    label: "Soft Accent Tint",
    description: "Active chip, badge, and subtle selection tint",
    defaultValue: "#EEF3F9",
  },
  {
    key: "--accent-border",
    kind: "cssVar",
    vscodeKey: "focusBorder",
    vscodeFallbacks: ["button.background"],
    group: "accent",
    label: "Accent Border",
    description: "Focus rings and highlighted chip borders",
    defaultValue: "#D4DFEE",
  },

  // --- Editor Chrome (4) ---
  {
    key: "--editor-gutter-fg",
    kind: "cssVar",
    vscodeKey: "editorLineNumber.foreground",
    vscodeFallbacks: ["disabledForeground"],
    group: "editor",
    label: "Line Number Foreground",
    description: "Editor gutter line numbers",
    defaultValue: "#B4B0A8",
  },
  {
    key: "--editor-active-line",
    kind: "cssVar",
    vscodeKey: "editor.lineHighlightBackground",
    vscodeFallbacks: [],
    group: "editor",
    label: "Active Line Highlight",
    description: "Background tint behind the active cursor line",
    defaultValue: "rgba(243, 241, 236, 0.45)",
  },
  {
    key: "--editor-selection",
    kind: "cssVar",
    vscodeKey: "editor.selectionBackground",
    vscodeFallbacks: [],
    group: "editor",
    label: "Editor Selection",
    description: "Selected text highlight inside CodeMirror",
    defaultValue: "rgba(43, 76, 126, 0.14)",
  },
  {
    key: "--editor-cursor",
    kind: "cssVar",
    vscodeKey: "editorCursor.foreground",
    vscodeFallbacks: ["editor.foreground"],
    group: "editor",
    label: "Editor Cursor",
    description: "Text caret color inside the LaTeX editor",
    defaultValue: "#1A1A1A",
  },

  // --- Status & Diff (6) ---
  {
    key: "--status-ok-bg",
    kind: "cssVar",
    vscodeKey: "diffEditor.insertedTextBackground",
    vscodeFallbacks: [],
    group: "status",
    label: "Success / Diff Add Bg",
    description: "Diff additions and success banner background",
    defaultValue: "#ECFDF3",
  },
  {
    key: "--status-ok-fg",
    kind: "cssVar",
    vscodeKey: "gitDecoration.addedResourceForeground",
    vscodeFallbacks: ["testing.iconPassed"],
    group: "status",
    label: "Success / Diff Add Text",
    description: "Diff additions and ready badge foreground",
    defaultValue: "#166534",
  },
  {
    key: "--status-warn-bg",
    kind: "cssVar",
    vscodeKey: "editorWarning.background",
    vscodeFallbacks: [],
    group: "status",
    label: "Warning Background",
    description: "Warning badge and notice background",
    defaultValue: "#FEF6E7",
  },
  {
    key: "--status-warn-fg",
    kind: "cssVar",
    vscodeKey: "editorWarning.foreground",
    vscodeFallbacks: ["list.warningForeground"],
    group: "status",
    label: "Warning Text",
    description: "Unsaved indicator and warning foreground",
    defaultValue: "#9A5B13",
  },
  {
    key: "--status-error-bg",
    kind: "cssVar",
    vscodeKey: "diffEditor.removedTextBackground",
    vscodeFallbacks: ["inputValidation.errorBackground"],
    group: "status",
    label: "Error / Diff Delete Bg",
    description: "Diff deletions and error banner background",
    defaultValue: "#FDECEC",
  },
  {
    key: "--status-error-fg",
    kind: "cssVar",
    vscodeKey: "errorForeground",
    vscodeFallbacks: ["editorError.foreground", "gitDecoration.deletedResourceForeground"],
    group: "status",
    label: "Error / Diff Delete Text",
    description: "Compile errors and destructive action foreground",
    defaultValue: "#B42318",
  },

  // --- LaTeX Syntax Tokens (6) ---
  {
    key: "keyword",
    kind: "syntax",
    vscodeKey: "keyword",
    vscodeFallbacks: ["keyword.control", "storage.type", "support.function"],
    group: "syntax",
    label: "LaTeX Commands",
    description: "Commands such as \\section, \\cite, and \\textbf",
    defaultValue: "#2B4C7E",
  },
  {
    key: "typeName",
    kind: "syntax",
    vscodeKey: "entity.name.type",
    vscodeFallbacks: ["entity.name.function", "support.class"],
    group: "syntax",
    label: "Environments",
    description: "\\begin{...} and \\end{...} environment blocks",
    defaultValue: "#6B4C9A",
  },
  {
    key: "number",
    kind: "syntax",
    vscodeKey: "constant.numeric",
    vscodeFallbacks: ["constant.language", "markup.inline.raw"],
    group: "syntax",
    label: "Math & Numbers",
    description: "Inline $...$ and display $$...$$ math regions",
    defaultValue: "#9A5B13",
  },
  {
    key: "comment",
    kind: "syntax",
    vscodeKey: "comment",
    vscodeFallbacks: ["comment.line", "comment.block"],
    group: "syntax",
    label: "Comments",
    description: "% LaTeX line comments",
    defaultValue: "#8A867E",
  },
  {
    key: "bracket",
    kind: "syntax",
    vscodeKey: "punctuation",
    vscodeFallbacks: ["meta.brace", "punctuation.definition"],
    group: "syntax",
    label: "Braces & Punctuation",
    description: "Curly braces {} and square brackets []",
    defaultValue: "#8A867E",
  },
  {
    key: "string",
    kind: "syntax",
    vscodeKey: "string",
    vscodeFallbacks: ["string.quoted"],
    group: "syntax",
    label: "Strings & Literals",
    description: "Quoted literals and BibTeX string values",
    defaultValue: "#166534",
  },
];

export const VSCODE_KEY_TO_TOKEN: Map<string, ThemeTokenDefinition> = new Map();
export const TOKEN_KEY_TO_DEF: Map<string, ThemeTokenDefinition> = new Map();

for (const def of THEME_TOKEN_DEFINITIONS) {
  TOKEN_KEY_TO_DEF.set(def.key, def);
  if (def.kind === "cssVar") {
    VSCODE_KEY_TO_TOKEN.set(def.vscodeKey, def);
    for (const fb of def.vscodeFallbacks) {
      if (!VSCODE_KEY_TO_TOKEN.has(fb)) {
        VSCODE_KEY_TO_TOKEN.set(fb, def);
      }
    }
  }
}

export function isHexColor(raw: string): boolean {
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(raw.trim());
}

export function normalizeColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^#([0-9a-fA-F]{3})$/.test(trimmed)) {
    const [, h] = trimmed.match(/^#([0-9a-fA-F]{3})$/)!;
    return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`.toUpperCase();
  }
  if (/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^(?:rgb|rgba|hsl|hsla)\([^)]+\)$/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function parseHexRgb(hex: string): [number, number, number] | null {
  const norm = normalizeColor(hex);
  if (!norm || !norm.startsWith("#")) return null;
  const clean = norm.slice(1);
  if (clean.length !== 6 && clean.length !== 8) return null;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
  return [r, g, b];
}

export function toSixDigitHex(color: string, fallback = "#000000"): string {
  const rgb = parseHexRgb(color);
  if (rgb) {
    return (
      "#" +
      rgb
        .map((c) => Math.min(255, Math.max(0, Math.round(c))).toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase()
    );
  }
  const m = color.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (m) {
    return (
      "#" +
      [Number(m[1]), Number(m[2]), Number(m[3])]
        .map((c) => Math.min(255, Math.max(0, c)).toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase()
    );
  }
  return fallback;
}

export function relativeLuminance(hex: string): number {
  const rgb = parseHexRgb(hex);
  if (!rgb) return 0.5;
  const toLinear = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = rgb.map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function pickContrastForeground(bgHex: string): string {
  return relativeLuminance(bgHex) > 0.42 ? "#111111" : "#FFFFFF";
}

export function mixHex(hexA: string, hexB: string, weightB: number): string {
  const a = parseHexRgb(hexA);
  const b = parseHexRgb(hexB);
  if (!a || !b) return hexA;
  const w = Math.min(1, Math.max(0, weightB));
  const r = Math.round(a[0] * (1 - w) + b[0] * w);
  const g = Math.round(a[1] * (1 - w) + b[1] * w);
  const bl = Math.round(a[2] * (1 - w) + b[2] * w);
  return (
    "#" +
    [r, g, bl]
      .map((c) => Math.min(255, Math.max(0, c)).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

export function hexWithAlpha(hex: string, alpha: number): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return hex;
  const a = Math.min(1, Math.max(0, Number(alpha.toFixed(2))));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
}
