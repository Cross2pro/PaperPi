import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { composeThemeState, type ThemeContribution } from "../sdk/index.ts";
import { createPaperPiApp } from "../kernel/server.ts";
import { BUILTIN_THEMES, DEFAULT_THEME_ID } from "../plugins/theme-studio/presets.ts";
import {
  THEME_TOKEN_DEFINITIONS,
  mixHex,
  normalizeColor,
  pickContrastForeground,
  relativeLuminance,
  toSixDigitHex,
} from "../plugins/theme-studio/tokens.ts";
import {
  applyColorCustomizations,
  exportToVsCodeThemeJson,
  parseVsCodeThemeJson,
  stripJsonComments,
} from "../plugins/theme-studio/vscode-mapper.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const origStateDir = process.env.PAPERPI_STATE_DIR;

afterEach(async () => {
  if (origStateDir === undefined) delete process.env.PAPERPI_STATE_DIR;
  else process.env.PAPERPI_STATE_DIR = origStateDir;
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Theme Studio Plugin & VS Code Color Mapping (theme-studio)", () => {
  it("provides 15 complete built-in themes and 34 canonical token definitions", () => {
    assert.equal(BUILTIN_THEMES.length, 15);
    assert.equal(THEME_TOKEN_DEFINITIONS.length, 34);

    const lightCount = BUILTIN_THEMES.filter((t) => t.type === "light").length;
    const darkCount = BUILTIN_THEMES.filter((t) => t.type === "dark").length;
    const hcCount = BUILTIN_THEMES.filter(
      (t) => t.type === "hc-dark" || t.type === "hc-light",
    ).length;

    assert.equal(lightCount, 5);
    assert.equal(darkCount, 8);
    assert.equal(hcCount, 2);

    const cssDefs = THEME_TOKEN_DEFINITIONS.filter((d) => d.kind === "cssVar");
    const syntaxDefs = THEME_TOKEN_DEFINITIONS.filter((d) => d.kind === "syntax");
    assert.equal(cssDefs.length, 28);
    assert.equal(syntaxDefs.length, 6);

    for (const theme of BUILTIN_THEMES) {
      assert.ok(theme.id && theme.name);
      for (const def of cssDefs) {
        assert.ok(
          theme.cssVars[def.key],
          `Theme "${theme.id}" missing CSS var ${def.key}`,
        );
      }
      for (const def of syntaxDefs) {
        const synKey = def.key as keyof ThemeContribution["syntax"];
        assert.ok(
          theme.syntax[synKey],
          `Theme "${theme.id}" missing syntax token ${def.key}`,
        );
      }
      assert.ok(theme.vscodeColors && Object.keys(theme.vscodeColors).length >= 20);
    }
  });

  it("color helpers normalize, mix, measure luminance, and pick contrast foreground", () => {
    assert.equal(normalizeColor("#abc"), "#AABBCC");
    assert.equal(normalizeColor("  #2b4c7e "), "#2B4C7E");
    assert.equal(normalizeColor("not-a-color"), null);
    assert.equal(toSixDigitHex("#12345680"), "#123456");
    assert.equal(toSixDigitHex("rgba(43, 76, 126, 0.5)"), "#2B4C7E");
    assert.ok(relativeLuminance("#FFFFFF") > relativeLuminance("#000000"));
    assert.equal(pickContrastForeground("#FFFFFF"), "#111111");
    assert.equal(pickContrastForeground("#1A1B26"), "#FFFFFF");
    assert.equal(mixHex("#000000", "#FFFFFF", 0.5), "#808080");
  });

  it("strips JSONC comments/trailing commas without corrupting URL strings, and imports/exports VS Code themes", () => {
    const jsonc = `{
      // VS Code theme comment
      "$schema": "vscode://schemas/color-theme",
      "name": "Academic Night",
      "type": "dark",
      /* block comment */
      "colors": {
        "editor.background": "#10141D",
        "editor.foreground": "#E2E8F0",
        "sideBar.background": "#0B0F17",
        "button.background": "#38BDF8",
      },
      "tokenColors": [
        {
          "scope": ["keyword", "storage.type"],
          "settings": { "foreground": "#F472B6" }
        },
        {
          "scope": "comment.line, comment.block",
          "settings": { "foreground": "#64748B", "fontStyle": "italic" }
        },
        {
          "scope": "entity.name.type",
          "settings": { "foreground": "#34D399" }
        },
      ],
    }`;

    const stripped = stripJsonComments(jsonc);
    assert.ok(stripped.includes("vscode://schemas/color-theme"));

    const imported = parseVsCodeThemeJson(jsonc);
    assert.equal(imported.id, "custom-academic-night");
    assert.equal(imported.name, "Academic Night");
    assert.equal(imported.type, "dark");
    assert.equal(imported.cssVars["--bg-editor"], "#10141D");
    assert.equal(imported.cssVars["--bg-sidebar"], "#0B0F17");
    assert.equal(imported.cssVars["--ink-primary"], "#E2E8F0");
    assert.equal(imported.cssVars["--accent"], "#38BDF8");
    // Auto-picked dark foreground on bright #38BDF8 accent
    assert.equal(imported.cssVars["--accent-fg"], "#111111");
    assert.equal(imported.syntax.keyword, "#F472B6");
    assert.equal(imported.syntax.comment, "#64748B");
    assert.equal(imported.syntax.typeName, "#34D399");

    const exported = exportToVsCodeThemeJson(imported) as {
      name: string;
      type: string;
      colors: Record<string, string>;
      tokenColors: Array<{ scope: string[]; settings: { foreground: string } }>;
    };
    assert.equal(exported.name, "Academic Night");
    assert.equal(exported.type, "dark");
    assert.equal(exported.colors["editor.background"], "#10141D");
    assert.ok(
      exported.tokenColors.some(
        (tc) => tc.scope.includes("keyword") && tc.settings.foreground === "#F472B6",
      ),
    );
  });

  it("applyColorCustomizations supports both VS Code keys and PaperPi CSS variables", () => {
    const base = BUILTIN_THEMES.find((t) => t.id === DEFAULT_THEME_ID)!;
    const customized = applyColorCustomizations(base, {
      colorCustomizations: {
        "editor.background": "#FAFAFF",
        "--accent": "#E11D48",
      },
      tokenColorCustomizations: {
        keyword: "#7C3AED",
      },
      pdfMode: "dim",
    });

    assert.equal(customized.cssVars["--bg-editor"], "#FAFAFF");
    assert.equal(customized.cssVars["--editor-gutter-bg"], "#FAFAFF");
    assert.equal(customized.cssVars["--accent"], "#E11D48");
    assert.equal(customized.cssVars["--accent-fg"], "#FFFFFF");
    assert.equal(customized.syntax.keyword, "#7C3AED");
    assert.equal(customized.pdfMode, "dim");
  });

  it("composeThemeState returns null with no theme plugins and merges extra plugin themes cleanly", () => {
    assert.equal(composeThemeState([], []), null);

    const extra: ThemeContribution = {
      ...BUILTIN_THEMES[0],
      id: "thirdparty-pastel",
      name: "Third-Party Pastel",
    };
    const composed = composeThemeState(
      [
        {
          activeTheme: BUILTIN_THEMES[0],
          catalog: [
            {
              id: BUILTIN_THEMES[0].id,
              name: BUILTIN_THEMES[0].name,
              type: BUILTIN_THEMES[0].type,
              builtin: true,
              preview: ["#F9F8F6", "#F3F1EC", "#2B4C7E", "#1A1A1A"],
            },
          ],
        },
      ],
      [extra],
    );
    assert.ok(composed);
    assert.equal(composed.catalog.length, 2);
    assert.ok(composed.catalog.some((c) => c.id === "thirdparty-pastel" && c.custom));
  });

  it("integrates with PaperPi kernel: serves assets, switches & customizes themes, handles VS Code import/export, tools, /theme, zh-CN i18n, and disables cleanly without polluting workspace", async () => {
    const stateDir = await makeTempDir("paperpi-theme-state-");
    process.env.PAPERPI_STATE_DIR = stateDir;

    const ws = await makeTempDir("paperpi-theme-ws-");
    await fsp.writeFile(
      path.join(ws, "main.tex"),
      "\\documentclass{article}\n\\begin{document}\nTheme test.\n\\end{document}\n",
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      // Zero pollution on read/startup
      assert.equal(fs.existsSync(path.join(ws, ".paperpi")), false);

      const plugins = kernel.pluginHost.listPlugins();
      const themePlugin = plugins.find((p) => p.id === "theme-studio");
      assert.ok(themePlugin, "theme-studio should be discovered as a built-in plugin");
      assert.equal(themePlugin.kind, "pi-upgraded");
      assert.equal(themePlugin.enabled, true);

      let ui = kernel.pluginHost.getUIContributions();
      assert.ok(ui.resolvedTheme, "resolvedTheme should be populated when theme-studio is enabled");
      assert.equal(ui.resolvedTheme.activeTheme?.id, "paperpi-warm");
      assert.equal(ui.resolvedTheme.catalog.length, 15);
      assert.equal(
        ui.statusPills.find((p) => p.id === "theme-switcher")?.clientAction,
        "open-theme-picker",
      );
      assert.ok(ui.workspaceBlocks.some((b) => b.id === "theme-studio"));
      assert.equal(
        ui.resolvedLocale?.textOverrides?.["Color Themes"],
        "配色主题",
      );

      // Serves /api/surface-theme.js and Theme Studio HTML UI
      const scriptRes = await kernel.app.request("/api/surface-theme.js");
      assert.equal(scriptRes.status, 200);
      assert.ok((scriptRes.headers.get("content-type") || "").includes("application/javascript"));
      const scriptBody = await scriptRes.text();
      assert.ok(scriptBody.includes("PaperPiTheme"));
      assert.ok(scriptBody.includes("paperpi:theme-ready"));

      const uiHtmlRes = await kernel.app.request("/api/p/theme-studio/ui/index.html");
      assert.equal(uiHtmlRes.status, 200);
      const uiHtml = await uiHtmlRes.text();
      assert.ok(uiHtml.includes("/api/surface-theme.js"));

      // Apply Tokyo Night via HTTP route
      const applyRes = await kernel.app.request("/api/p/theme-studio/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ themeId: "tokyo-night" }),
      });
      assert.equal(applyRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedTheme?.activeTheme?.id, "tokyo-night");
      assert.equal(ui.resolvedTheme?.activeTheme?.type, "dark");

      // Customize workbench & syntax colors (mixing VS Code key & CSS var)
      const custRes = await kernel.app.request("/api/p/theme-studio/customize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          colorCustomizations: {
            "editor.background": "#111827",
            "--accent": "#F59E0B",
          },
          tokenColorCustomizations: {
            keyword: "#38BDF8",
          },
          pdfMode: "invert",
          autoDetectColorScheme: true,
        }),
      });
      assert.equal(custRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedTheme?.activeTheme?.cssVars["--bg-editor"], "#111827");
      assert.equal(ui.resolvedTheme?.activeTheme?.cssVars["--accent"], "#F59E0B");
      assert.equal(ui.resolvedTheme?.activeTheme?.syntax.keyword, "#38BDF8");
      assert.equal(ui.resolvedTheme?.activeTheme?.pdfMode, "invert");
      assert.equal(ui.resolvedTheme?.autoDetectColorScheme, true);

      // Save as custom theme
      const saveCustomRes = await kernel.app.request("/api/p/theme-studio/custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "My Midnight", baseThemeId: "tokyo-night" }),
      });
      assert.equal(saveCustomRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedTheme?.activeTheme?.id, "custom-my-midnight");
      assert.ok(ui.resolvedTheme?.catalog.some((c) => c.id === "custom-my-midnight" && c.custom));

      // Import VS Code JSONC theme & export back
      const importRes = await kernel.app.request("/api/p/theme-studio/import-vscode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          json: `{
            // Imported comment
            "name": "Nordic Lab",
            "type": "dark",
            "colors": { "editor.background": "#1E293B", "button.background": "#22D3EE" },
          }`,
          apply: true,
        }),
      });
      assert.equal(importRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedTheme?.activeTheme?.id, "custom-nordic-lab");
      assert.equal(ui.resolvedTheme?.activeTheme?.cssVars["--bg-editor"], "#1E293B");

      const exportRes = await kernel.app.request("/api/p/theme-studio/export-vscode");
      assert.equal(exportRes.status, 200);
      const exported = (await exportRes.json()) as {
        name: string;
        colors: Record<string, string>;
      };
      assert.equal(exported.name, "Nordic Lab");
      assert.equal(exported.colors["editor.background"], "#1E293B");

      // Delete custom theme cleanly falls back to default if active
      const delRes = await kernel.app.request("/api/p/theme-studio/custom/custom-nordic-lab", {
        method: "DELETE",
      });
      assert.equal(delRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedTheme?.activeTheme?.id, "paperpi-warm");

      // Pi tools & /theme command
      const listRes = await kernel.app.request("/api/pi-tools/list_themes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as {
        ok: boolean;
        result: { themes: unknown[] };
      };
      assert.equal(listBody.ok, true);
      assert.ok(listBody.result.themes.length >= 15);

      const setToolRes = await kernel.app.request("/api/pi-tools/set_color_theme", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ themeId: "Dracula" }),
      });
      assert.equal(setToolRes.status, 200);
      assert.equal(
        kernel.pluginHost.getUIContributions().resolvedTheme?.activeTheme?.id,
        "dracula",
      );

      const custToolRes = await kernel.app.request("/api/pi-tools/customize_theme_colors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          colorCustomizations: { "--accent": "#10B981" },
        }),
      });
      assert.equal(custToolRes.status, 200);
      assert.equal(
        kernel.pluginHost.getUIContributions().resolvedTheme?.activeTheme?.cssVars["--accent"],
        "#10B981",
      );

      const cmdRes = await kernel.app.request("/api/commands/theme", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ args: "solarized-light" }),
      });
      assert.equal(cmdRes.status, 200);
      assert.equal(
        kernel.pluginHost.getUIContributions().resolvedTheme?.activeTheme?.id,
        "solarized-light",
      );

      // Disable theme-studio -> resolvedTheme becomes null, UI routes return 404, pill/block removed
      const disableRes = await kernel.app.request("/api/plugins/theme-studio/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(disableRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedTheme, null);
      assert.equal(
        ui.statusPills.some((p) => p.id === "theme-switcher"),
        false,
      );
      assert.equal(
        ui.workspaceBlocks.some((b) => b.id === "theme-studio"),
        false,
      );
      const disabledHtml = await kernel.app.request("/api/p/theme-studio/ui/index.html");
      assert.equal(disabledHtml.status, 404);

      // Re-enable restores saved active theme & UI contributions
      const enableRes = await kernel.app.request("/api/plugins/theme-studio/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(enableRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.ok(ui.resolvedTheme);
      assert.equal(ui.resolvedTheme.activeTheme?.id, "solarized-light");
    } finally {
      await kernel.shutdown();
    }
  });
});
