import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  composeLocalePack,
  isSafeI18nPattern,
  type LocaleFragmentContribution,
  type LocalePackContribution,
} from "../sdk/index.ts";
import { EN_MESSAGES } from "../web/src/i18n/en.ts";
import {
  ZH_CN_CORE_TEXT_OVERRIDES,
  ZH_CN_MESSAGES,
  ZH_CN_PATTERN_OVERRIDES,
} from "../plugins/locale-zh-cn/messages.ts";
import {
  analyzeCjkLatexStats,
  auditZhLatexTypography,
} from "../plugins/locale-zh-cn/cjk-tools.ts";
import { createPaperPiApp } from "../kernel/server.ts";

const tempDirs: string[] = [];
const origStateDir = process.env.PAPERPI_STATE_DIR;
const origAgentDir = process.env.PI_CODING_AGENT_DIR;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  if (origStateDir === undefined) delete process.env.PAPERPI_STATE_DIR;
  else process.env.PAPERPI_STATE_DIR = origStateDir;
  if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = origAgentDir;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

function extractPlaceholders(str: string): string[] {
  const matches = str.match(/\{[a-zA-Z0-9_]+\}/g) || [];
  return [...new Set(matches)].sort();
}

describe("Simplified Chinese Locale Plugin & Composable i18n (locale-zh-cn)", () => {
  it("keeps 1:1 key and placeholder parity with EN_MESSAGES without centralizing other plugins' strings", () => {
    const enKeys = Object.keys(EN_MESSAGES).sort();
    const zhKeys = Object.keys(ZH_CN_MESSAGES).sort();

    assert.deepEqual(zhKeys, enKeys);

    for (const key of enKeys) {
      const enVal = EN_MESSAGES[key as keyof typeof EN_MESSAGES];
      const zhVal = ZH_CN_MESSAGES[key];
      assert.ok(
        typeof zhVal === "string" && zhVal.trim().length > 0,
        `Missing or empty translation for "${key}"`,
      );
      assert.deepEqual(
        extractPlaceholders(zhVal),
        extractPlaceholders(enVal),
        `Placeholder mismatch for "${key}"`,
      );
    }

    for (const item of ZH_CN_PATTERN_OVERRIDES) {
      assert.doesNotThrow(
        () => new RegExp(item.pattern),
        `Invalid pattern override regex: ${item.pattern}`,
      );
    }

    assert.equal(ZH_CN_CORE_TEXT_OVERRIDES["Tectonic · Ready"], undefined);
    assert.equal(ZH_CN_CORE_TEXT_OVERRIDES["Literature"], undefined);
    assert.equal(ZH_CN_CORE_TEXT_OVERRIDES["Vector Figure Studio"], undefined);
    assert.equal(ZH_CN_CORE_TEXT_OVERRIDES["✓ Safe LaTeX rewrite"], undefined);
  });

  it("composeLocalePack keeps fragments dormant without a primary pack and merges by priority", () => {
    const fragments: LocaleFragmentContribution[] = [
      {
        pluginId: "sidecar-override",
        locale: "zh-cn",
        priority: 30,
        fragment: {
          textOverrides: { Key: "Sidecar" },
          patternOverrides: [{ pattern: "^Item (\\d+)$", replace: "侧车-$1" }],
        },
      },
      {
        pluginId: "builtin-plug",
        locale: "zh-CN",
        priority: 10,
        fragment: {
          messages: { "app.tab.write": "写作（内置覆盖）" },
          textOverrides: { Key: "Builtin", OnlyBuiltin: "仅内置" },
          patternOverrides: [{ pattern: "^Item (\\d+)$", replace: "内置-$1" }],
        },
      },
      {
        pluginId: "user-plug",
        locale: "zh-CN",
        priority: 20,
        fragment: {
          textOverrides: { Key: "User" },
          patternOverrides: [{ pattern: "^Item (\\d+)$", replace: "用户-$1" }],
        },
      },
      {
        pluginId: "french-plug",
        locale: "fr-FR",
        priority: 20,
        fragment: {
          textOverrides: { Key: "Français" },
        },
      },
    ];

    // Dormant when no primary locale pack is active
    assert.equal(composeLocalePack([], fragments), null);

    const primary: LocalePackContribution = {
      locale: "zh-CN",
      label: "简体中文",
      messages: { "app.tab.write": "写作", "app.tab.read": "阅读" },
      textOverrides: { Key: "Primary", OnlyPrimary: "仅主包" },
      patternOverrides: [{ pattern: "^Item (\\d+)$", replace: "主包-$1" }],
      mergePluginFragments: true,
    };

    const merged = composeLocalePack([primary], fragments);
    assert.ok(merged);
    assert.equal(merged.locale, "zh-CN");
    assert.equal(merged.messages["app.tab.write"], "写作（内置覆盖）");
    assert.equal(merged.messages["app.tab.read"], "阅读");
    assert.equal(merged.textOverrides?.OnlyPrimary, "仅主包");
    assert.equal(merged.textOverrides?.OnlyBuiltin, "仅内置");
    // Priority order: primary (0) < builtin (10) < user (20) < sidecar (30)
    assert.equal(merged.textOverrides?.Key, "Sidecar");
    // Regex patterns: highest priority first
    assert.deepEqual(
      merged.patternOverrides?.map((p) => p.replace),
      ["侧车-$1", "用户-$1", "内置-$1", "主包-$1"],
    );

    // Respects mergePluginFragments: false
    const isolated = composeLocalePack(
      [{ ...primary, mergePluginFragments: false }],
      fragments,
    );
    assert.ok(isolated);
    assert.equal(isolated.textOverrides?.Key, "Primary");
    assert.equal(isolated.textOverrides?.OnlyBuiltin, undefined);
    assert.equal(isolated.patternOverrides?.length, 1);
  });

  it("counts CJK characters, English words, math expressions, and citations accurately", () => {
    const tex = [
      "% 这是一行注释，不应被统计 English comment",
      "\\section{稀疏注意力路由 SparseRoute}",
      "我们提出了 \\textbf{SparseRoute} 模型，可在 $O(N)$ 复杂度内完成长上下文推理~\\cite{vaswani2017attention,dao2022flash}。",
      "$$L = \\sum_{i=1}^n x_i$$",
    ].join("\n");

    const stats = analyzeCjkLatexStats(tex);
    assert.equal(stats.lines, 4);
    assert.equal(stats.cjkChars, 28);
    assert.equal(stats.latinWords, 2);
    assert.equal(stats.totalWordsEstimate, 30);
    assert.equal(stats.mathExpressions, 2);
    assert.equal(stats.citations, 2);
  });

  it("audits half-width punctuation near CJK and full-width punctuation inside math/citations", () => {
    const cleanTex = [
      "% 中文,注释应该被忽略",
      "我们提出了一种稀疏路由机制，在 $O(N)$ 复杂度下保持了准确率~\\cite{vaswani2017attention}。",
    ].join("\n");
    const cleanReport = auditZhLatexTypography("clean.tex", cleanTex);
    assert.equal(cleanReport.ok, true);
    assert.equal(cleanReport.issueCount, 0);

    const badTex = [
      "中文,混用了半角逗号.",
      "数学公式里混入全角逗号 $x，y$ 会有问题。",
      "引用键里混入全角逗号 \\cite{a，b} 也有问题。",
    ].join("\n");
    const badReport = auditZhLatexTypography("bad.tex", badTex);
    assert.equal(badReport.ok, false);
    assert.equal(badReport.issueCount, 3);
    assert.equal(badReport.issues[0].kind, "halfwidth-near-cjk");
    assert.equal(badReport.issues[0].line, 1);
    assert.equal(badReport.issues[1].kind, "fullwidth-in-math-or-cite");
    assert.equal(badReport.issues[1].line, 2);
    assert.equal(badReport.issues[2].kind, "fullwidth-in-math-or-cite");
    assert.equal(badReport.issues[2].line, 3);
  });

  it("integrates with PaperPi kernel: merges plugin i18n fragments, supports zero-touch Sidecar translations, hot-switches, and serves surface-i18n.js", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-zh-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-zh-agent-");
    const ws = await makeTempDir("paperpi-zh-cn-");
    await fsp.mkdir(path.join(ws, "sections"), { recursive: true });
    await fsp.mkdir(path.join(ws, ".paperpi", "plugins"), { recursive: true });
    await fsp.writeFile(
      path.join(ws, "main.tex"),
      "\\documentclass{article}\n\\begin{document}\n测试论文正文。\n\\end{document}\n",
      "utf8",
    );
    await fsp.writeFile(
      path.join(ws, "sections", "01-intro.tex"),
      "\\section{引言}\n中文,测试半角标点。\n",
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const plugins = kernel.pluginHost.listPlugins();
      const zhPlugin = plugins.find((p) => p.id === "locale-zh-cn");
      assert.ok(zhPlugin, "locale-zh-cn should be discovered as a built-in plugin");
      assert.equal(zhPlugin.kind, "pi-upgraded");
      assert.equal(zhPlugin.enabled, true);

      let ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.localePacks.length, 1);
      assert.equal(ui.localePacks[0].locale, "zh-CN");
      assert.ok(ui.resolvedLocale, "resolvedLocale should be composed when zh-CN is active");
      assert.equal(ui.resolvedLocale.locale, "zh-CN");
      assert.equal(ui.resolvedLocale.textOverrides?.["Tectonic · Ready"], "Tectonic · 就绪");
      assert.equal(ui.resolvedLocale.textOverrides?.["Literature"], "文献库");
      assert.equal(ui.resolvedLocale.textOverrides?.["Figures"], "插图");
      assert.equal(ui.resolvedLocale.textOverrides?.["✓ Safe LaTeX rewrite"], "✓ 安全 LaTeX 改写");
      assert.equal(ui.resolvedLocale.textOverrides?.["SyncTeX Bridge"], "SyncTeX 双向定位桥");
      assert.equal(ui.statusPills.some((p) => p.id === "zh-cn-toggle"), false);

      for (const item of ui.resolvedLocale.patternOverrides || []) {
        assert.doesNotThrow(() => new RegExp(item.pattern));
      }

      // Disabling a built-in plugin cleanly removes its translations from resolvedLocale
      await kernel.app.request("/api/plugins/literature-hub/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedLocale?.textOverrides?.["Literature"], undefined);
      assert.equal(
        ui.localeFragments.some((f) => f.pluginId === "literature-hub"),
        false,
      );

      await kernel.app.request("/api/plugins/literature-hub/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedLocale?.textOverrides?.["Literature"], "文献库");

      // Zero-touch Level 1B Sidecar translation patch for an English-only third-party plugin
      const thirdPartyPath = path.join(ws, ".paperpi", "plugins", "thirdparty-demo.ts");
      const thirdPartySource = `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
export default function (pi: ExtensionAPI) {
  pi.registerCommand("demo", { description: "Run Demo", async handler() {} });
}
`;
      await fsp.writeFile(thirdPartyPath, thirdPartySource, "utf8");
      await fsp.writeFile(
        path.join(ws, ".paperpi", "plugins", "thirdparty-demo-zh.ts"),
        `import { definePaperPiSurface } from "paperpi/sdk";
export const paperpi = definePaperPiSurface({
  manifest: { id: "thirdparty-demo-zh", name: "Demo 中文补丁", version: "0.1.0", description: "Sidecar i18n" },
  enhances: "thirdparty-demo",
  setup(api) {
    api.registerUI({
      i18n: {
        "zh-CN": {
          textOverrides: { "Run Demo": "运行演示" },
        },
      },
    });
  },
});
`,
        "utf8",
      );

      const reloadRes = await kernel.app.request("/api/plugins/reload", { method: "POST" });
      assert.equal(reloadRes.status, 200);
      assert.equal(await fsp.readFile(thirdPartyPath, "utf8"), thirdPartySource);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedLocale?.textOverrides?.["Run Demo"], "运行演示");

      // GET /api/surface-i18n.js serves the shared iframe helper
      const scriptRes = await kernel.app.request("/api/surface-i18n.js");
      assert.equal(scriptRes.status, 200);
      assert.ok((scriptRes.headers.get("content-type") || "").includes("application/javascript"));
      const scriptBody = await scriptRes.text();
      assert.ok(scriptBody.includes("PaperPiI18n"));
      assert.ok(scriptBody.includes("paperpi:locale-ready"));

      // chat:before adds Simplified Chinese guidance when active
      const chatPayloadZh = await kernel.eventBus.runPipe("chat:before", {
        mode: "write",
        message: "帮我检查导言",
        systemAddons: [],
      });
      assert.equal(chatPayloadZh.systemAddons.length, 1);
      assert.ok(chatPayloadZh.systemAddons[0].includes("简体中文"));

      // localizePluginOverrides: false keeps core messages while excluding plugin overrides
      const optOffRes = await kernel.app.request("/api/plugins/locale-zh-cn/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ localizePluginOverrides: false }),
      });
      assert.equal(optOffRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedLocale?.messages["app.tab.write"], "写作");
      assert.equal(ui.resolvedLocale?.textOverrides?.["Literature"], undefined);

      await kernel.app.request("/api/plugins/locale-zh-cn/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ localizePluginOverrides: true }),
      });

      // Toggle to English via HTTP status pill route -> resolvedLocale becomes null, fragments stay dormant
      const toggleEnRes = await kernel.app.request(
        "/api/p/locale-zh-cn/toggle-locale",
        { method: "POST" },
      );
      assert.equal(toggleEnRes.status, 200);
      const toggleEnBody = (await toggleEnRes.json()) as {
        ok: boolean;
        activeLocale: string;
      };
      assert.equal(toggleEnBody.ok, true);
      assert.equal(toggleEnBody.activeLocale, "en");

      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.localePacks.length, 0);
      assert.equal(ui.resolvedLocale, null);
      assert.ok(ui.localeFragments.length >= 5, "fragments stay registered but dormant");

      const chatPayloadEn = await kernel.eventBus.runPipe("chat:before", {
        mode: "write",
        message: "Help me check intro",
        systemAddons: [],
      });
      assert.equal(chatPayloadEn.systemAddons.length, 0);

      // Toggle back to zh-CN
      const toggleZhRes = await kernel.app.request(
        "/api/p/locale-zh-cn/toggle-locale",
        { method: "POST" },
      );
      assert.equal(toggleZhRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.localePacks.length, 1);
      assert.equal(ui.resolvedLocale?.locale, "zh-CN");
      assert.equal(ui.resolvedLocale?.textOverrides?.["Literature"], "文献库");

      // Invoke Pi tools through unified endpoint
      const statsRes = await kernel.app.request("/api/pi-tools/cjk_text_stats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(statsRes.status, 200);
      const statsBody = (await statsRes.json()) as {
        ok: boolean;
        result: { files: unknown[]; totals: { cjkChars: number } };
      };
      assert.equal(statsBody.ok, true);
      assert.equal(statsBody.result.files.length, 2);
      assert.ok(statsBody.result.totals.cjkChars > 0);

      const punctRes = await kernel.app.request(
        "/api/pi-tools/check_zh_punctuation",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ file: "sections/01-intro.tex" }),
        },
      );
      assert.equal(punctRes.status, 200);
      const punctBody = (await punctRes.json()) as {
        ok: boolean;
        result: { ok: boolean; issueCount: number };
      };
      assert.equal(punctBody.ok, true);
      assert.equal(punctBody.result.ok, false);
      assert.equal(punctBody.result.issueCount, 1);

      // Disable plugin cleanly removes locale pack, resolvedLocale & pill; re-enable restores them
      const disableRes = await kernel.app.request(
        "/api/plugins/locale-zh-cn/toggle",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: false }),
        },
      );
      assert.equal(disableRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.localePacks.length, 0);
      assert.equal(ui.resolvedLocale, null);

      const enableRes = await kernel.app.request(
        "/api/plugins/locale-zh-cn/toggle",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: true }),
        },
      );
      assert.equal(enableRes.status, 200);
      ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.localePacks.length, 1);
      assert.equal(ui.resolvedLocale?.locale, "zh-CN");
    } finally {
      await kernel.shutdown();
    }
  });

  it("filters unsafe ReDoS, backreference, and oversized patternOverrides in composeLocalePack", () => {
    assert.equal(isSafeI18nPattern("^(\\d+) notes?$"), true);
    assert.equal(isSafeI18nPattern("^(.+)+$"), false);
    assert.equal(isSafeI18nPattern("(a*)*"), false);
    assert.equal(isSafeI18nPattern("((a)+)+"), false);
    assert.equal(isSafeI18nPattern("^(a)\\1$"), false);
    assert.equal(isSafeI18nPattern("a".repeat(201)), false);

    const primary: LocalePackContribution = {
      locale: "zh-CN",
      label: "简体中文",
      messages: {},
      mergePluginFragments: true,
      patternOverrides: [{ pattern: "^(.+)+$", replace: "bad" }],
    };
    const merged = composeLocalePack(
      [primary],
      [
        {
          pluginId: "evil-i18n",
          locale: "zh-CN",
          priority: 20,
          fragment: {
            patternOverrides: [
              { pattern: "(a*)*", replace: "bad" },
              { pattern: "^(a)\\1$", replace: "bad-ref" },
              { pattern: "^(\\d+) notes?$", replace: "$1 条笔记" },
            ],
          },
        },
      ],
    );

    assert.ok(merged);
    assert.deepEqual(
      merged.patternOverrides?.map((p) => p.pattern),
      ["^(\\d+) notes?$"],
    );
  });
});
