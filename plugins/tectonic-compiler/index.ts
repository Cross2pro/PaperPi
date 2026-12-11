import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  definePaperPiSurface,
  type DiagnosticItem,
} from "../../sdk/index.ts";
import { parseLatexLog } from "./log-parser.ts";

interface CompilerSettings {
  engine: "tectonic" | "latexmk";
  mainFile: string;
  autoCompile: boolean;
  synctex: boolean;
}

interface CompileResult {
  ok: boolean;
  engine: string;
  mainFile: string;
  durationMs: number;
  pdfPath?: string;
  synctexPath?: string;
  diagnostics: DiagnosticItem[];
  rawLog: string;
  timestamp: string;
}

function detectBinary(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (candidate.startsWith("/") && fs.existsSync(candidate)) {
      return candidate;
    }
    try {
      const out = execFileSync("which", [candidate], { encoding: "utf8" }).trim();
      if (out) return out.split(/\r?\n/)[0];
    } catch {
      // not found
    }
  }
  return null;
}

function getVersion(binPath: string | null): string | null {
  if (!binPath) return null;
  try {
    return execFileSync(binPath, ["--version"], {
      encoding: "utf8",
      timeout: 3000,
    })
      .trim()
      .split(/\r?\n/)[0];
  } catch {
    return null;
  }
}

function runCommand(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 90_000,
): Promise<{ exitCode: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: process.env, shell: false });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({
        exitCode: 124,
        output: `${stdout}\n${stderr}\nerror: Compilation timed out after ${timeoutMs / 1000}s`,
      });
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: 1,
        output: `error: Failed to spawn ${cmd}: ${err.message}`,
      });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code ?? 1,
        output: [stdout, stderr].filter(Boolean).join("\n"),
      });
    });
  });
}

const tectonicBin = detectBinary(["/opt/homebrew/bin/tectonic", "tectonic"]);
const tectonicVersion = getVersion(tectonicBin);
const latexmkBin = detectBinary(["latexmk", "/Library/TeX/texbin/latexmk"]);
const latexmkVersion = getVersion(latexmkBin);

const latestCompileByRoot = new Map<string, CompileResult>();

function resolveEffectiveMainFile(
  workspaceRoot: string,
  savedMainFile?: string,
): string {
  const cleanSaved = savedMainFile?.trim().replace(/^\/+/, "");
  if (cleanSaved && fs.existsSync(path.resolve(workspaceRoot, cleanSaved))) {
    return cleanSaved;
  }
  try {
    const entries = fs.readdirSync(workspaceRoot, { withFileTypes: true });
    const rootTex = entries
      .filter((e) => e.isFile() && /\.tex$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => {
        if (a === "main.tex") return -1;
        if (b === "main.tex") return 1;
        return a.localeCompare(b);
      });
    for (const rel of rootTex) {
      try {
        const txt = fs.readFileSync(path.resolve(workspaceRoot, rel), "utf8");
        if (/\\documentclass\b/.test(txt)) return rel;
      } catch {
        // ignore
      }
    }
    if (rootTex[0]) return rootTex[0];
  } catch {
    // ignore
  }
  return cleanSaved || "main.tex";
}

function resolveAvailablePdf(
  workspaceRoot: string,
  mainFile: string,
): { relPath: string; source: "build" | "workspace" } | null {
  const cleanMain = mainFile.replace(/^\/+/, "");
  const ext = path.extname(cleanMain);
  const baseName = path.basename(cleanMain, ext || undefined);
  const buildPdfRel = `.paperpi/build/${baseName}.pdf`;
  if (fs.existsSync(path.resolve(workspaceRoot, buildPdfRel))) {
    return { relPath: buildPdfRel, source: "build" };
  }
  const dirPart = path.dirname(cleanMain);
  const directPdfRel =
    dirPart && dirPart !== "." ? `${dirPart}/${baseName}.pdf` : `${baseName}.pdf`;
  if (fs.existsSync(path.resolve(workspaceRoot, directPdfRel))) {
    return { relPath: directPdfRel, source: "workspace" };
  }
  return null;
}

async function executeCompileInWorkspace(
  workspaceRoot: string,
  settings: CompilerSettings,
): Promise<CompileResult> {
  const started = Date.now();
  const buildDirRel = ".paperpi/build";
  const buildDirAbs = path.resolve(workspaceRoot, buildDirRel);
  await fsp.mkdir(buildDirAbs, { recursive: true });

  const mainAbs = path.resolve(workspaceRoot, settings.mainFile.replace(/^\/+/, ""));
  const baseName = path.basename(
    settings.mainFile,
    path.extname(settings.mainFile),
  );
  const pdfRel = `${buildDirRel}/${baseName}.pdf`;
  const synctexRel = `${buildDirRel}/${baseName}.synctex.gz`;
  const logAbs = path.join(buildDirAbs, `${baseName}.log`);

  let exitCode = 1;
  let rawOutput = "";

  if (settings.engine === "latexmk") {
    if (!latexmkBin) {
      rawOutput = "error: latexmk is not installed on this machine.";
    } else {
      const args = [
        "-pdf",
        "-interaction=nonstopmode",
        "-file-line-error",
        `-outdir=${buildDirAbs}`,
        ...(settings.synctex ? ["-synctex=1"] : []),
        mainAbs,
      ];
      const res = await runCommand(latexmkBin, args, workspaceRoot);
      exitCode = res.exitCode;
      rawOutput = res.output;
    }
  } else {
    if (!tectonicBin) {
      rawOutput =
        "error: tectonic binary was not found. Install via `brew install tectonic`.";
    } else {
      const args = [
        "--keep-logs",
        ...(settings.synctex ? ["--synctex"] : []),
        "-o",
        buildDirAbs,
        mainAbs,
      ];
      const res = await runCommand(tectonicBin, args, workspaceRoot);
      exitCode = res.exitCode;
      rawOutput = res.output;
    }
  }

  let logFileText = "";
  if (fs.existsSync(logAbs)) {
    try {
      logFileText = await fsp.readFile(logAbs, "utf8");
    } catch {
      logFileText = "";
    }
  }

  const combinedLog = [rawOutput, logFileText].filter(Boolean).join("\n");
  const diagnostics = parseLatexLog(combinedLog, settings.mainFile);
  const pdfExists = fs.existsSync(path.resolve(workspaceRoot, pdfRel));
  const synctexExists = fs.existsSync(path.resolve(workspaceRoot, synctexRel));
  const ok = exitCode === 0 && pdfExists;
  const durationMs = Date.now() - started;

  const result: CompileResult = {
    ok,
    engine: settings.engine,
    mainFile: settings.mainFile,
    durationMs,
    pdfPath: pdfExists ? pdfRel : undefined,
    synctexPath: synctexExists ? synctexRel : undefined,
    diagnostics,
    rawLog: combinedLog.slice(-16000),
    timestamp: new Date().toISOString(),
  };

  latestCompileByRoot.set(path.resolve(workspaceRoot), result);
  return result;
}

// Level 0: Standard Pi Extension (works standalone in `pi` CLI)
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "compile_latex",
    label: "Compile LaTeX",
    description:
      "Compile the manuscript using Tectonic (or configured engine) and return structured diagnostics.",
    parameters: Type.Object({
      mainFile: Type.Optional(
        Type.String({
          description: "Optional relative path to root .tex file (defaults to main.tex)",
        }),
      ),
      engine: Type.Optional(
        Type.String({
          description: "Optional engine override: tectonic or latexmk",
        }),
      ),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const res = await executeCompileInWorkspace(ctx.cwd, {
        engine: params.engine === "latexmk" && latexmkBin ? "latexmk" : "tectonic",
        mainFile: params.mainFile || "main.tex",
        autoCompile: true,
        synctex: true,
      });
      const summary = {
        ok: res.ok,
        engine: res.engine,
        durationMs: res.durationMs,
        pdfPath: res.pdfPath,
        diagnostics: res.diagnostics,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(summary, null, 2) }],
        details: summary,
      };
    },
  });

  pi.registerTool({
    name: "parse_latex_log",
    label: "Read LaTeX Diagnostics",
    description:
      "Inspect errors and warnings from the latest LaTeX compilation run.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      const last = latestCompileByRoot.get(path.resolve(ctx.cwd));
      const payload = !last
        ? {
            compiled: false,
            message: "No compilation has run yet in this session.",
          }
        : {
            compiled: true,
            ok: last.ok,
            durationMs: last.durationMs,
            diagnostics: last.diagnostics,
            logTail: last.rawLog.slice(-3000),
          };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    },
  });

  pi.registerCommand("compile", {
    description: "Compile main.tex using Tectonic",
    async handler(args, ctx) {
      await executeCompileInWorkspace(ctx.cwd, {
        engine: "tectonic",
        mainFile: args.trim() || "main.tex",
        autoCompile: true,
        synctex: true,
      });
    },
  });
}

// Level 1A: Zero-deletion PaperPi incremental visual & event surface
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "tectonic-compiler",
    name: "Tectonic LaTeX Compiler",
    version: "0.2.0",
    description:
      "Lightweight auto-fetching LaTeX compilation via Tectonic (with optional latexmk fallback).",
    builtin: true,
  },

  setup(api, ctx) {
    // Permission declaration for Team Hub (dormant when it is absent)
    api.contribute("team.permissions", {
      id: "compile-permission",
      priority: 50,
      data: {
        id: "write.compile",
        label: "Compile",
        group: "Write",
        routes: [{ method: "POST", pattern: "/api/p/tectonic-compiler/compile" }],
      },
    });

    const readSettings = (): CompilerSettings => {
      const saved = ctx.getPluginSettings<Partial<CompilerSettings>>();
      return {
        engine:
          saved.engine === "latexmk" && latexmkBin ? "latexmk" : "tectonic",
        mainFile: resolveEffectiveMainFile(ctx.workspaceRoot, saved.mainFile),
        autoCompile: saved.autoCompile ?? true,
        synctex: saved.synctex ?? true,
      };
    };

    let compiling = false;
    let debounceTimer: NodeJS.Timeout | null = null;

    const runCompile = async (
      overrides?: Partial<CompilerSettings>,
    ): Promise<CompileResult> => {
      const settings = { ...readSettings(), ...overrides };
      compiling = true;
      api.updateStatusPill("tectonic-status", {
        label: "Compiling…",
        tone: "neutral",
      });

      const beforePayload = await ctx.runPipe("compile:before", {
        workspaceRoot: ctx.workspaceRoot,
        mainFile: settings.mainFile,
        engine: settings.engine,
        synctex: settings.synctex,
        preSteps: [] as Array<{ pluginId: string; summary: string }>,
      });
      const effectiveSettings: CompilerSettings = {
        ...settings,
        mainFile: beforePayload.mainFile || settings.mainFile,
        engine:
          beforePayload.engine === "latexmk" && latexmkBin
            ? "latexmk"
            : "tectonic",
        synctex: Boolean(beforePayload.synctex),
      };

      await ctx.emitEvent("compile:started", {
        engine: effectiveSettings.engine,
        mainFile: effectiveSettings.mainFile,
      });

      const rawResult = await executeCompileInWorkspace(
        ctx.workspaceRoot,
        effectiveSettings,
      );

      const afterPayload = await ctx.runPipe("compile:after", {
        workspaceRoot: ctx.workspaceRoot,
        mainFile: rawResult.mainFile,
        engine: rawResult.engine,
        ok: rawResult.ok,
        durationMs: rawResult.durationMs,
        pdfPath: rawResult.pdfPath,
        synctexPath: rawResult.synctexPath,
        diagnostics: [...rawResult.diagnostics],
        rawLog: rawResult.rawLog,
        preSteps: beforePayload.preSteps,
        meta: {} as Record<string, unknown>,
      });

      const result: CompileResult = {
        ...rawResult,
        ok: afterPayload.ok,
        diagnostics: afterPayload.diagnostics,
      };
      latestCompileByRoot.set(path.resolve(ctx.workspaceRoot), result);
      compiling = false;

      const secLabel = `${(result.durationMs / 1000).toFixed(1)}s`;
      const engineName =
        effectiveSettings.engine === "tectonic" ? "Tectonic" : "latexmk";
      api.updateStatusPill("tectonic-status", {
        label: result.ok ? `${engineName} · ${secLabel}` : `${engineName} · Error`,
        tone: result.ok ? "ok" : "error",
        tooltip: result.ok
          ? `Last compiled in ${result.durationMs}ms (click to recompile)`
          : result.diagnostics[0]?.message || "Compile failed",
      });

      await ctx.emitEvent("compile:done", {
        ok: result.ok,
        engine: result.engine,
        durationMs: result.durationMs,
        pdfPath: result.pdfPath,
        synctexPath: result.synctexPath,
        diagnostics: result.diagnostics,
        rawLog: result.rawLog,
      });

      ctx.pushClientEvent("compile:done", result);
      return result;
    };

    api.provideService("compiler.service", {
      compile: (overrides?: Partial<CompilerSettings>) => runCompile(overrides),
      getLastCompile: () =>
        ctx.workspaceRoot
          ? (latestCompileByRoot.get(path.resolve(ctx.workspaceRoot)) ?? null)
          : null,
      getSettings: () => readSettings(),
      getAvailablePdf: (mainFile?: string) =>
        ctx.workspaceRoot
          ? resolveAvailablePdf(
              ctx.workspaceRoot,
              mainFile || readSettings().mainFile,
            )
          : null,
    });

    api.registerUI({
      statusPills: [
        {
          id: "tectonic-status",
          label: tectonicBin ? "Tectonic · Ready" : "Tectonic · Missing",
          tone: tectonicBin ? "ok" : "warn",
          actionRoute: "/api/p/tectonic-compiler/compile",
          requiresWorkspace: true,
          tooltip: tectonicVersion || "Click to compile LaTeX",
        },
      ],
      settingsSchema: {
        title: "Lightweight LaTeX Compiler",
        description:
          "Select the local TeX engine used for background builds and SyncTeX.",
        fields: [
          {
            key: "engine",
            label: "TeX Engine",
            type: "radio-cards",
            defaultValue: "tectonic",
            options: [
              {
                value: "tectonic",
                label: "Tectonic (Lightweight · Recommended)",
                badge: tectonicBin ? "Detected" : "Not found",
                detail: tectonicBin
                  ? `Detected: ${tectonicBin} (${tectonicVersion || "installed"}) · Auto-fetches packages · ~15 MB`
                  : "Install via `brew install tectonic`",
                disabled: !tectonicBin,
              },
              {
                value: "latexmk",
                label: "System latexmk (TeX Live / MacTeX)",
                badge: latexmkBin ? "Detected" : "Not installed",
                detail: latexmkBin
                  ? `Detected: ${latexmkBin} (${latexmkVersion || "installed"})`
                  : "Not installed · Optional fallback for legacy templates",
                disabled: !latexmkBin,
              },
            ],
          },
          {
            key: "mainFile",
            label: "Root TeX Entrypoint",
            type: "string",
            defaultValue: "main.tex",
            description: "Relative path to the main manuscript .tex file.",
          },
          {
            key: "autoCompile",
            label: "Auto-compile on save",
            type: "boolean",
            defaultValue: true,
          },
          {
            key: "synctex",
            label: "SyncTeX bidirectional jump",
            type: "boolean",
            defaultValue: true,
          },
        ],
        testAction: {
          label: "Run Test Compile",
          route: "/api/p/tectonic-compiler/compile",
        },
      },
      i18n: {
        "zh-CN": {
          textOverrides: {
            "Tectonic LaTeX Compiler": "Tectonic LaTeX 编译器",
            "Lightweight auto-fetching LaTeX compilation via Tectonic (with optional latexmk fallback).":
              "基于 Tectonic 的轻量级自动拉取宏包 LaTeX 编译器（支持 latexmk 备选）。",
            "Compile main.tex using Tectonic": "使用 Tectonic 编译 main.tex",
            "Tectonic · Ready": "Tectonic · 就绪",
            "Tectonic · Missing": "Tectonic · 未安装",
            "Compiling…": "编译中…",
            "Compile failed": "编译失败",
            "Click to compile LaTeX": "点击编译 LaTeX",
            "Lightweight LaTeX Compiler": "轻量级 LaTeX 编译器",
            "Select the local TeX engine used for background builds and SyncTeX.":
              "选择用于后台构建和 SyncTeX 跳转的本地 TeX 引擎。",
            "TeX Engine": "TeX 引擎",
            "Tectonic (Lightweight · Recommended)":
              "Tectonic（轻量自动配置 · 推荐）",
            "System latexmk (TeX Live / MacTeX)":
              "系统 latexmk（TeX Live / MacTeX）",
            "Detected": "已检测到",
            "Not found": "未找到",
            "Not installed": "未安装",
            "Install via `brew install tectonic`":
              "可通过 `brew install tectonic` 安装",
            "Not installed · Optional fallback for legacy templates":
              "未安装 · 传统宏包模板的可选备选引擎",
            "Root TeX Entrypoint": "主 TeX 入口文件",
            "Relative path to the main manuscript .tex file.":
              "论文主入口 .tex 文件的相对路径。",
            "Auto-compile on save": "保存时自动编译",
            "SyncTeX bidirectional jump": "SyncTeX 双向定位跳转",
            "Run Test Compile": "执行测试编译",
          },
          patternOverrides: [
            { pattern: "^(.+) · Error$", replace: "$1 · 错误" },
            {
              pattern: "^Last compiled in (\\d+)ms \\(click to recompile\\)$",
              replace: "上次编译耗时 $1ms（点击重新编译）",
            },
            {
              pattern: "^Detected: (.+) · Auto-fetches packages · ~15 MB$",
              replace: "已检测到：$1 · 自动拉取宏包 · 约 15 MB",
            },
            { pattern: "^Detected: (.+)$", replace: "已检测到：$1" },
          ],
        },
      },
    });

    api.on("file:saved", (payload) => {
      const settings = readSettings();
      if (!settings.autoCompile) return;
      if (!/\.(tex|bib|cls|sty)$/i.test(payload.path)) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void runCompile();
      }, 400);
    });

    api.onDispose(() => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    });

    api.registerRoute("GET", "/status", async (req) => {
      if (!ctx.workspaceRoot) {
        return {
          compiling: false,
          pdfReady: false,
          pdfSource: null,
          pdfPath: null,
          tectonic: {
            detected: Boolean(tectonicBin),
            path: tectonicBin,
            version: tectonicVersion,
          },
          latexmk: {
            detected: Boolean(latexmkBin),
            path: latexmkBin,
            version: latexmkVersion,
          },
          settings: readSettings(),
          lastCompile: null,
        };
      }
      const settings = readSettings();
      const targetMain = (req.query.file || settings.mainFile).trim();
      const pdfInfo = resolveAvailablePdf(ctx.workspaceRoot, targetMain);
      return {
        compiling,
        pdfReady: Boolean(pdfInfo),
        pdfSource: pdfInfo?.source ?? null,
        pdfPath: pdfInfo?.relPath ?? null,
        tectonic: {
          detected: Boolean(tectonicBin),
          path: tectonicBin,
          version: tectonicVersion,
        },
        latexmk: {
          detected: Boolean(latexmkBin),
          path: latexmkBin,
          version: latexmkVersion,
        },
        settings,
        lastCompile: latestCompileByRoot.get(path.resolve(ctx.workspaceRoot)) ?? null,
      };
    });

    api.registerRoute("POST", "/compile", async (req) => {
      if (!ctx.workspaceRoot) {
        return {
          status: 400,
          body: { ok: false, error: "No workspace folder is open." },
        };
      }
      const body = (req.body || {}) as Partial<CompilerSettings>;
      const result = await runCompile(body);
      return { status: 200, body: result };
    });

    api.registerRoute("GET", "/pdf", async (req) => {
      if (!ctx.workspaceRoot) {
        return Response.json({ error: "No workspace folder is open." }, { status: 404 });
      }
      const settings = readSettings();
      const targetMain = (req.query.file || settings.mainFile).trim();
      const pdfInfo = resolveAvailablePdf(ctx.workspaceRoot, targetMain);
      if (!pdfInfo) {
        return Response.json(
          { error: "Compiled PDF not found yet. Run compile first." },
          { status: 404 },
        );
      }
      const pdfAbs = ctx.resolveWorkspacePath(pdfInfo.relPath);
      const bytes = await fsp.readFile(pdfAbs);
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Cache-Control": "no-store",
        },
      });
    });
  },
});
