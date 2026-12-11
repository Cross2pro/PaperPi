import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { definePaperPiSurface } from "../../sdk/index.ts";
import {
  analyzeCjkLatexStats,
  auditZhLatexTypography,
  type CjkTextStats,
  type TypographyIssue,
} from "./cjk-tools.ts";
import { buildZhCnLocalePack } from "./messages.ts";

export type ActiveLocale = "zh-CN" | "en";

interface LocaleSettings {
  activeLocale: ActiveLocale;
  localizePiReplies: boolean;
  localizePluginOverrides: boolean;
  auditZhTypography: boolean;
}

async function collectWorkspaceTexFiles(
  workspaceRoot: string,
  targetFile?: string,
): Promise<Array<{ file: string; content: string }>> {
  const rootAbs = path.resolve(workspaceRoot);
  if (targetFile?.trim()) {
    const cleanRel = targetFile.trim().replace(/^\/+/, "");
    const abs = path.resolve(rootAbs, cleanRel);
    if (!abs.startsWith(rootAbs + path.sep) && abs !== rootAbs) {
      throw new Error(`Access outside workspace denied: ${targetFile}`);
    }
    if (!fs.existsSync(abs)) {
      throw new Error(`File not found: ${cleanRel}`);
    }
    return [{ file: cleanRel, content: await fsp.readFile(abs, "utf8") }];
  }

  const out: Array<{ file: string; content: string }> = [];
  const walk = async (dirAbs: string) => {
    const entries = await fsp.readdir(dirAbs, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const abs = path.join(dirAbs, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
      } else if (entry.isFile() && entry.name.endsWith(".tex")) {
        const rel = path.relative(rootAbs, abs).split(path.sep).join("/");
        out.push({ file: rel, content: await fsp.readFile(abs, "utf8") });
      }
    }
  };
  if (fs.existsSync(rootAbs)) {
    await walk(rootAbs);
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

async function runCjkStatsInWorkspace(
  workspaceRoot: string,
  targetFile?: string,
) {
  const files = await collectWorkspaceTexFiles(workspaceRoot, targetFile);
  const perFile = files.map((f) => ({
    file: f.file,
    ...analyzeCjkLatexStats(f.content),
  }));
  const totals = perFile.reduce<CjkTextStats>(
    (acc, cur) => ({
      cjkChars: acc.cjkChars + cur.cjkChars,
      latinWords: acc.latinWords + cur.latinWords,
      totalWordsEstimate: acc.totalWordsEstimate + cur.totalWordsEstimate,
      mathExpressions: acc.mathExpressions + cur.mathExpressions,
      citations: acc.citations + cur.citations,
      lines: acc.lines + cur.lines,
    }),
    {
      cjkChars: 0,
      latinWords: 0,
      totalWordsEstimate: 0,
      mathExpressions: 0,
      citations: 0,
      lines: 0,
    },
  );
  return { files: perFile, totals };
}

async function runPunctuationAuditInWorkspace(
  workspaceRoot: string,
  targetFile?: string,
) {
  const files = await collectWorkspaceTexFiles(workspaceRoot, targetFile);
  const issues: TypographyIssue[] = [];
  for (const f of files) {
    const report = auditZhLatexTypography(f.file, f.content);
    issues.push(...report.issues);
  }
  return {
    ok: issues.length === 0,
    filesChecked: files.length,
    issueCount: issues.length,
    issues,
  };
}

// Level 0: Standard Pi Extension (works standalone in `pi` CLI)
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "cjk_text_stats",
    label: "中英文字数统计",
    description:
      "Count CJK characters, English/Latin words, math expressions, and citations across workspace .tex files.",
    parameters: Type.Object({
      file: Type.Optional(
        Type.String({
          description: "Optional relative path to a specific .tex file",
        }),
      ),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const report = await runCjkStatsInWorkspace(ctx.cwd, params.file);
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        details: report,
      };
    },
  });

  pi.registerTool({
    name: "check_zh_punctuation",
    label: "中文标点排版检查",
    description:
      "Audit .tex files for half-width punctuation next to CJK characters or full-width Chinese punctuation inside math/citations.",
    parameters: Type.Object({
      file: Type.Optional(
        Type.String({
          description: "Optional relative path to a specific .tex file",
        }),
      ),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const report = await runPunctuationAuditInWorkspace(ctx.cwd, params.file);
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        details: report,
      };
    },
  });

  pi.registerCommand("lang", {
    description: "查看或切换界面语言（简体中文 / English）",
    async handler(_args, ctx) {
      await runCjkStatsInWorkspace(ctx.cwd);
    },
  });
}

// Level 1A: Zero-deletion PaperPi incremental visual & i18n surface
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "locale-zh-cn",
    name: "简体中文语言包",
    version: "0.2.0",
    description:
      "为 PaperPi 界面、内置插件视图与 Pi 学术助手提供简体中文（zh-CN）本地化，并附带中英文字数统计与中文标点排版检查工具。",
    builtin: true,
  },
  enhances: ["citation-guard", "tectonic-compiler"],

  setup(api, ctx) {
    const readSettings = (): LocaleSettings => {
      const saved = ctx.getPluginSettings<Partial<LocaleSettings>>();
      return {
        activeLocale: saved.activeLocale === "en" ? "en" : "zh-CN",
        localizePiReplies: saved.localizePiReplies ?? true,
        localizePluginOverrides: saved.localizePluginOverrides ?? true,
        auditZhTypography: saved.auditZhTypography ?? true,
      };
    };

    const buildPillPatch = (locale: ActiveLocale) => ({
      label: locale === "zh-CN" ? "简中" : "EN",
      tone: (locale === "zh-CN" ? "ok" : "neutral") as "ok" | "neutral",
      tooltip:
        locale === "zh-CN"
          ? "当前界面语言：简体中文（点击切换为 English）"
          : "Current UI language: English (click to switch to 简体中文)",
    });

    const applyLocaleState = (settings: LocaleSettings) => {
      api.updateStatusPill("zh-cn-toggle", buildPillPatch(settings.activeLocale));
      api.updateLocalePacks(
        settings.activeLocale === "zh-CN"
          ? [
              buildZhCnLocalePack({
                includePluginOverrides: settings.localizePluginOverrides,
              }),
            ]
          : [],
      );
    };

    const initial = readSettings();
    const initialPill = buildPillPatch(initial.activeLocale);

    api.registerUI({
      statusPills: [
        {
          id: "zh-cn-toggle",
          ...initialPill,
          actionRoute: "/api/p/locale-zh-cn/toggle-locale",
        },
      ],
      localePacks:
        initial.activeLocale === "zh-CN"
          ? [
              buildZhCnLocalePack({
                includePluginOverrides: initial.localizePluginOverrides,
              }),
            ]
          : [],
      settingsSchema: {
        title: "简体中文语言包设置",
        description: "控制界面语言、内置插件视图汉化及 Pi 助手默认回复语言。",
        fields: [
          {
            key: "activeLocale",
            label: "界面显示语言",
            type: "radio-cards",
            defaultValue: "zh-CN",
            options: [
              {
                value: "zh-CN",
                label: "简体中文 (zh-CN)",
                badge: "默认",
                detail: "将 PaperPi 主界面、编辑器、文献库与扩展中心切换为简体中文",
              },
              {
                value: "en",
                label: "English (原始英文)",
                detail: "临时切换回英文界面，同时保留中文字数统计与标点检查工具可用",
              },
            ],
          },
          {
            key: "localizePiReplies",
            label: "Pi 助手默认使用简体中文回复",
            type: "boolean",
            defaultValue: true,
          },
          {
            key: "localizePluginOverrides",
            label: "同步汉化插件视图与动态标签",
            type: "boolean",
            defaultValue: true,
          },
          {
            key: "auditZhTypography",
            label: "在体检与中文改写时自动检查中文标点排版",
            type: "boolean",
            defaultValue: true,
          },
        ],
      },
    });

    const setLocaleAndEmit = async (
      nextLocale: ActiveLocale,
    ): Promise<LocaleSettings> => {
      await ctx.setPluginSettings({ activeLocale: nextLocale });
      const nextSettings = readSettings();
      applyLocaleState(nextSettings);
      await ctx.emitEvent("locale:changed", {
        locale: nextSettings.activeLocale,
        settings: nextSettings,
      });
      return nextSettings;
    };

    api.provideService("locale.controller", {
      getLocale: () => readSettings().activeLocale,
      getSettings: () => readSettings(),
      setLocale: setLocaleAndEmit,
      analyzeCjkStats: (file?: string) =>
        ctx.workspaceRoot
          ? runCjkStatsInWorkspace(ctx.workspaceRoot, file)
          : Promise.resolve({
              files: [],
              totals: {
                cjkChars: 0,
                latinWords: 0,
                totalWordsEstimate: 0,
                mathExpressions: 0,
                citations: 0,
                lines: 0,
              },
            }),
      auditTypography: (file?: string) =>
        ctx.workspaceRoot
          ? runPunctuationAuditInWorkspace(ctx.workspaceRoot, file)
          : Promise.resolve({
              ok: true,
              filesChecked: 0,
              issueCount: 0,
              issues: [],
            }),
    });

    api.pipe<{
      workspaceRoot: string;
      issues?: Array<{
        pluginId: string;
        severity: "error" | "warning" | "info";
        file: string;
        line: number;
        message: string;
        code?: string;
      }>;
      extraReports?: Record<string, unknown>;
    }>("audit:run", async (payload) => {
      if (!ctx.workspaceRoot || !readSettings().auditZhTypography) return payload;
      const report = await runPunctuationAuditInWorkspace(ctx.workspaceRoot);
      if (payload.extraReports && typeof payload.extraReports === "object") {
        payload.extraReports["locale-zh-cn"] = report;
      }
      if (Array.isArray(payload.issues)) {
        for (const issue of report.issues) {
          payload.issues.push({
            pluginId: "locale-zh-cn",
            severity: "warning",
            file: issue.file,
            line: issue.line,
            message: issue.message,
            code: issue.kind,
          });
        }
      }
      return payload;
    });

    api.pipe("rewrite:after", (payload) => {
      if (!readSettings().auditZhTypography) return payload;
      if (!/[\u4e00-\u9fff]/.test(payload.rewrittenText)) return payload;
      const report = auditZhLatexTypography(payload.file, payload.rewrittenText);
      if (report.issueCount > 0) {
        payload.badges.push({
          pluginId: "locale-zh-cn",
          status: "warn",
          label: `中文标点提醒 (${report.issueCount})`,
          detail: report.issues
            .map((i) => i.message)
            .slice(0, 3)
            .join("；"),
        });
      }
      return payload;
    });

    api.pipe("chat:before", (payload) => {
      const settings = readSettings();
      if (settings.activeLocale === "zh-CN" && settings.localizePiReplies) {
        payload.systemAddons.push(
          "请默认使用自然、严谨的简体中文与用户沟通和解释；涉及 LaTeX 源码编辑、引用键与数学公式时，保持稿件原有语言（如英文论文仍保留英文 LaTeX 表达），除非用户明确要求翻译。",
        );
      }
      return payload;
    });

    api.registerCommand({
      name: "lang",
      description: "查看或切换界面语言（用法：/lang zh-CN | en | toggle）",
      usage: "/lang [zh-CN|en|toggle]",
      async run(args) {
        const arg = args.trim().toLowerCase();
        const cur = readSettings();
        let nextLocale: ActiveLocale | null = null;
        if (arg === "zh" || arg === "zh-cn" || arg === "cn") {
          nextLocale = "zh-CN";
        } else if (arg === "en" || arg === "english") {
          nextLocale = "en";
        } else if (arg === "toggle" || arg === "switch") {
          nextLocale = cur.activeLocale === "zh-CN" ? "en" : "zh-CN";
        }

        if (nextLocale) {
          const nextSettings = await setLocaleAndEmit(nextLocale);
          return { ok: true, ...nextSettings };
        }
        return { ok: true, ...cur };
      },
    });

    api.registerRoute("GET", "/locale", () => {
      const settings = readSettings();
      return {
        ...settings,
        pack:
          settings.activeLocale === "zh-CN"
            ? buildZhCnLocalePack({
                includePluginOverrides: settings.localizePluginOverrides,
              })
            : null,
      };
    });

    api.registerRoute("POST", "/toggle-locale", async () => {
      const cur = readSettings();
      const nextLocale: ActiveLocale =
        cur.activeLocale === "zh-CN" ? "en" : "zh-CN";
      const nextSettings = await setLocaleAndEmit(nextLocale);
      return { ok: true, ...nextSettings };
    });

    api.registerRoute("POST", "/set-locale", async (req) => {
      const body = (req.body || {}) as { locale?: string };
      const raw = (body.locale || "").trim().toLowerCase();
      if (raw !== "zh-cn" && raw !== "zh" && raw !== "en") {
        return {
          status: 400,
          body: { error: "locale must be 'zh-CN' or 'en'." },
        };
      }
      const nextLocale: ActiveLocale = raw === "en" ? "en" : "zh-CN";
      const nextSettings = await setLocaleAndEmit(nextLocale);
      return { ok: true, ...nextSettings };
    });

    api.registerRoute("GET", "/stats", async (req) => {
      try {
        return await runCjkStatsInWorkspace(ctx.workspaceRoot, req.query.file);
      } catch (err) {
        return {
          status: 400,
          body: { error: err instanceof Error ? err.message : String(err) },
        };
      }
    });

    api.registerRoute("GET", "/punctuation", async (req) => {
      try {
        return await runPunctuationAuditInWorkspace(
          ctx.workspaceRoot,
          req.query.file,
        );
      } catch (err) {
        return {
          status: 400,
          body: { error: err instanceof Error ? err.message : String(err) },
        };
      }
    });
  },
});
