import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { definePaperPiSurface } from "../../sdk/index.ts";
import type { DocumentSemanticMap } from "../../sdk/latex-semantics.ts";
import {
  buildSemanticElementMap,
  forwardLookup,
  inverseLookup,
  parseSyncTexBuffer,
  type SyncTexIndex,
} from "./parser.ts";
import { extractPdfTextPages } from "./pdf-text.ts";

interface CachedSyncTexBundle {
  path: string;
  mtimeMs: number;
  pdfMtimeMs: number | null;
  mainFile: string;
  index: SyncTexIndex;
  semanticMap: DocumentSemanticMap;
}

const cacheByRoot = new Map<string, CachedSyncTexBundle>();

function findSyncTexCandidate(
  workspaceRoot: string,
  relPath?: string,
  mainFile?: string,
): string | null {
  if (relPath) {
    const cleanRel = relPath.replace(/^\/+/, "");
    const abs = path.resolve(workspaceRoot, cleanRel);
    if (fs.existsSync(abs)) return cleanRel;
  }

  if (mainFile) {
    const cleanMain = mainFile.trim().replace(/^\/+/, "");
    const ext = path.extname(cleanMain);
    const baseName = path.basename(cleanMain, ext || undefined);
    const buildMain = `.paperpi/build/${baseName}.synctex.gz`;
    if (fs.existsSync(path.resolve(workspaceRoot, buildMain))) return buildMain;
    const dirPart = path.dirname(cleanMain);
    const directMain =
      dirPart && dirPart !== "."
        ? `${dirPart}/${baseName}.synctex.gz`
        : `${baseName}.synctex.gz`;
    if (fs.existsSync(path.resolve(workspaceRoot, directMain))) return directMain;
  }

  const buildMain = ".paperpi/build/main.synctex.gz";
  if (fs.existsSync(path.resolve(workspaceRoot, buildMain))) return buildMain;

  const buildDir = path.resolve(workspaceRoot, ".paperpi/build");
  if (fs.existsSync(buildDir)) {
    const gz = fs
      .readdirSync(buildDir)
      .find((f) => f.endsWith(".synctex.gz"));
    if (gz) return `.paperpi/build/${gz}`;
  }
  if (fs.existsSync(path.resolve(workspaceRoot, "main.synctex.gz"))) {
    return "main.synctex.gz";
  }
  return null;
}

function inferMainFileFromIndex(
  index: SyncTexIndex,
  workspaceRoot: string,
  requestedMain?: string,
): string {
  if (requestedMain?.trim()) {
    return requestedMain.trim().replace(/^\/+/, "");
  }
  const tag1 = index.inputs.get(1);
  if (tag1) {
    const rel = path.relative(workspaceRoot, tag1).split(path.sep).join("/");
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel;
    }
  }
  return "main.tex";
}

function createWorkspaceFileReaders(workspaceRoot: string) {
  const rootAbs = path.resolve(workspaceRoot);
  const safeResolve = (relPath: string): string | null => {
    const clean = relPath.replace(/^\/+/, "");
    const abs = path.resolve(rootAbs, clean);
    if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
    return abs;
  };
  return {
    readFileSync: (relPath: string): string | null => {
      const abs = safeResolve(relPath);
      if (!abs || !fs.existsSync(abs)) return null;
      try {
        return fs.readFileSync(abs, "utf8");
      } catch {
        return null;
      }
    },
    fileExistsSync: (relPath: string): boolean => {
      const abs = safeResolve(relPath);
      return Boolean(abs && fs.existsSync(abs));
    },
  };
}

/** True when two PDF files have identical bytes (size first, then SHA-1). */
async function pdfFilesIdentical(aAbs: string, bAbs: string): Promise<boolean> {
  if (aAbs === bAbs) return true;
  const [a, b] = await Promise.all([fsp.stat(aAbs), fsp.stat(bAbs)]);
  if (a.size !== b.size) return false;
  const sha = async (abs: string) =>
    createHash("sha1").update(await fsp.readFile(abs)).digest("hex");
  const [ha, hb] = await Promise.all([sha(aAbs), sha(bAbs)]);
  return ha === hb;
}

async function ensureSyncTexBundle(
  workspaceRoot: string,
  relPath?: string,
  mainFile?: string,
): Promise<CachedSyncTexBundle | null> {
  if (!workspaceRoot) return null;
  const rootAbs = path.resolve(workspaceRoot);
  const cached = cacheByRoot.get(rootAbs);
  const targetRel = findSyncTexCandidate(
    rootAbs,
    relPath || (!mainFile ? cached?.path : undefined),
    mainFile,
  );
  if (!targetRel) return null;

  const abs = path.resolve(rootAbs, targetRel);
  const stat = fs.statSync(abs);
  const pdfAbs = abs.replace(/\.synctex(?:\.gz)?$/i, ".pdf");
  const pdfStat = fs.existsSync(pdfAbs) ? fs.statSync(pdfAbs) : null;
  if (
    cached &&
    cached.path === targetRel &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.pdfMtimeMs === (pdfStat?.mtimeMs ?? null) &&
    (!mainFile || cached.mainFile === mainFile.replace(/^\/+/, ""))
  ) {
    return cached;
  }

  const buf = await fsp.readFile(abs);
  const index = parseSyncTexBuffer(buf, rootAbs);
  const resolvedMain = inferMainFileFromIndex(index, rootAbs, mainFile);
  const { readFileSync, fileExistsSync } = createWorkspaceFileReaders(rootAbs);

  // The rendered PDF text is ground truth for element geometry; SyncTeX alone
  // misplaces content inside PGF-shifted boxes (tcolorbox) and flushed paragraphs.
  let pdfText: Awaited<ReturnType<typeof extractPdfTextPages>> | undefined;
  if (pdfStat) {
    try {
      pdfText = await extractPdfTextPages(await fsp.readFile(pdfAbs));
    } catch {
      pdfText = undefined;
    }
  }

  const semanticMap = buildSemanticElementMap(index, {
    mainFile: resolvedMain,
    readFileSync,
    fileExistsSync,
    pdfText,
  });

  const bundle: CachedSyncTexBundle = {
    path: targetRel,
    mtimeMs: stat.mtimeMs,
    pdfMtimeMs: pdfStat?.mtimeMs ?? null,
    mainFile: resolvedMain,
    index,
    semanticMap,
  };
  cacheByRoot.set(rootAbs, bundle);
  return bundle;
}

// Level 0: Standard Pi Extension
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "synctex_lookup",
    label: "SyncTeX Lookup",
    description:
      "Map between a .tex file line and rendered PDF page coordinates using SyncTeX.",
    parameters: Type.Object({
      direction: Type.Union([Type.Literal("forward"), Type.Literal("inverse")]),
      file: Type.Optional(Type.String()),
      line: Type.Optional(Type.Number()),
      page: Type.Optional(Type.Number()),
      xPt: Type.Optional(Type.Number()),
      yPt: Type.Optional(Type.Number()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const bundle = ctx.cwd ? await ensureSyncTexBundle(ctx.cwd) : null;
      const out = !bundle
        ? { error: "No SyncTeX data available. Run compile_latex first." }
        : params.direction === "forward"
          ? {
              match: forwardLookup(
                bundle.index,
                String(params.file || "main.tex"),
                Number(params.line || 1),
                bundle.semanticMap,
              ),
            }
          : {
              match: inverseLookup(
                bundle.index,
                Number(params.page || 1),
                Number(params.xPt || 0),
                Number(params.yPt || 0),
                bundle.semanticMap,
              ),
            };
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });
}

// Level 1A: PaperPi incremental surface (routes + compile:done subscriber)
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "synctex-bridge",
    name: "SyncTeX Bridge",
    version: "0.3.0",
    description:
      "Pure-TypeScript bidirectional SyncTeX mapping between LaTeX source lines and rendered PDF pages.",
    builtin: true,
  },
  enhances: "tectonic-compiler",

  setup(api, ctx) {
    const resolveBundleWithHooks = async (
      relPath?: string,
      mainFile?: string,
    ): Promise<CachedSyncTexBundle | null> => {
      if (!ctx.workspaceRoot) return null;
      const bundle = await ensureSyncTexBundle(
        ctx.workspaceRoot,
        relPath,
        mainFile,
      );
      if (!bundle) return null;
      const piped = await ctx.runPipe("synctex:semantic-map", {
        workspaceRoot: ctx.workspaceRoot,
        mainFile: bundle.mainFile,
        synctexPath: bundle.path,
        map: {
          ...bundle.semanticMap,
          elements: [...bundle.semanticMap.elements],
        },
      });
      return {
        ...bundle,
        semanticMap: piped.map,
      };
    };

    // Open preview PDF semantic-element right-click menu slot + dogfood core SyncTeX/AI actions
    api.defineSlot("preview.element-actions", {
      description:
        "Context-menu actions for right-clicked semantic elements in the Write Studio PDF preview.",
    });

    api.contribute("preview.element-actions", {
      id: "ask-pi",
      priority: 30,
      data: {
        id: "ask-pi",
        label: "Ask Pi about this element",
        group: "ai",
        elementKinds: "*",
        kind: "ask-pi",
        tooltip: "Attach element snapshot & LaTeX source to Pi",
      },
    });
    api.contribute("preview.element-actions", {
      id: "inline-rewrite",
      priority: 35,
      data: {
        id: "inline-rewrite",
        label: "Rewrite with Pi (⌘K)",
        group: "ai",
        elementKinds: "*",
        kind: "inline-rewrite",
        badge: "⌘K",
        tooltip: "Select full LaTeX block in editor and open inline AI rewrite",
      },
    });
    api.contribute("preview.element-actions", {
      id: "explain-equation",
      priority: 40,
      data: {
        id: "explain-equation",
        label: "Explain equation step-by-step",
        group: "ai",
        elementKinds: ["equation"],
        kind: "ask-pi",
        promptTemplate:
          "Explain the mathematical notation, assumptions, and step-by-step derivation of {{label}} in {{file}} (lines {{startLine}}-{{endLine}}).",
        tooltip: "Send equation image and LaTeX source to Pi for explanation",
      },
    });
    api.contribute("preview.element-actions", {
      id: "select-source",
      priority: 70,
      data: {
        id: "select-source",
        label: "Select LaTeX source",
        group: "source",
        elementKinds: "*",
        kind: "select-source",
        tooltip: "Highlight the full LaTeX block range in the editor",
      },
    });
    api.contribute("preview.element-actions", {
      id: "copy-latex",
      priority: 75,
      data: {
        id: "copy-latex",
        label: "Copy LaTeX source",
        group: "source",
        elementKinds: "*",
        kind: "copy-latex",
        tooltip: "Copy the exact LaTeX block source to clipboard",
      },
    });

    api.registerUI({
      i18n: {
        "zh-CN": {
          textOverrides: {
            "SyncTeX Bridge": "SyncTeX 双向定位桥",
            "Pure-TypeScript bidirectional SyncTeX mapping between LaTeX source lines and rendered PDF pages.":
              "纯 TypeScript 实现的 LaTeX 源码行与 PDF 页面坐标双向同步跳转。",
            "Ask Pi about this element": "向 Pi 提问此元素",
            "Attach element snapshot & LaTeX source to Pi":
              "将元素截图与 LaTeX 源码附加到 Pi 对话",
            "Rewrite with Pi (⌘K)": "用 Pi 改写此块 (⌘K)",
            "Select full LaTeX block in editor and open inline AI rewrite":
              "在源码中选中完整块并打开内联 AI 改写",
            "Explain equation step-by-step": "分步推导并解释公式",
            "Send equation image and LaTeX source to Pi for explanation":
              "将公式截图与源码发送给 Pi 进行分步解释",
            "Select LaTeX source": "在源码中选中此块",
            "Highlight the full LaTeX block range in the editor":
              "在编辑器中高亮选中该语义块的完整 LaTeX 源码",
            "Copy LaTeX source": "复制 LaTeX 源码",
            "Copy the exact LaTeX block source to clipboard":
              "复制当前语义块的完整 LaTeX 代码到剪贴板",
          },
        },
      },
    });

    api.on("compile:done", async (payload) => {
      if (payload.ok && payload.synctexPath && ctx.workspaceRoot) {
        try {
          const bundle = await resolveBundleWithHooks(payload.synctexPath);
          const eventPayload = {
            synctexPath: payload.synctexPath,
            mainFile: bundle?.mainFile,
            elementCount: bundle?.semanticMap.elements.length ?? 0,
          };
          await ctx.emitEvent("synctex:ready", eventPayload);
        } catch (err) {
          ctx.log(
            "warn",
            `Failed to parse SyncTeX file ${payload.synctexPath}: ${String(err)}`,
          );
        }
      }
    });

    api.onDispose(() => {
      cacheByRoot.clear();
    });

    api.provideService("synctex.bridge", {
      getSemanticMap: async (mainFile?: string) => {
        const bundle = await resolveBundleWithHooks(undefined, mainFile);
        return bundle?.semanticMap ?? null;
      },
      forward: async (file: string, line: number, mainFile?: string) => {
        const bundle = await resolveBundleWithHooks(undefined, mainFile);
        if (!bundle) return null;
        return forwardLookup(bundle.index, file, line, bundle.semanticMap);
      },
      inverse: async (
        page: number,
        xPt: number,
        yPt: number,
        mainFile?: string,
      ) => {
        const bundle = await resolveBundleWithHooks(undefined, mainFile);
        if (!bundle) return null;
        return inverseLookup(
          bundle.index,
          page,
          xPt,
          yPt,
          bundle.semanticMap,
        );
      },
    });

    api.registerRoute("GET", "/elements", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 404, body: { error: "No workspace is open." } };
      }
      const mainFile = req.query.file?.trim() || undefined;
      const bundle = await resolveBundleWithHooks(undefined, mainFile);
      if (!bundle) {
        return {
          status: 404,
          body: {
            error: "No SyncTeX index available yet. Compile the document first.",
          },
        };
      }
      return { map: bundle.semanticMap };
    });

    // Source-backed elements for a PDF the user opened in Read Mode. Only returned
    // when that PDF is byte-identical to the build the SyncTeX index describes;
    // otherwise geometry would not correspond and the client must infer from the PDF.
    api.registerRoute("GET", "/elements-for-pdf", async (req) => {
      if (!ctx.workspaceRoot) {
        return { matched: false, reason: "no-workspace" };
      }
      const pdfRel = (req.query.pdf || "").trim().replace(/^\/+/, "");
      if (!pdfRel || !/\.pdf$/i.test(pdfRel)) {
        return { status: 400, body: { error: "Query parameter `pdf` must be a workspace-relative .pdf path." } };
      }
      let pdfAbs: string;
      try {
        pdfAbs = ctx.resolveWorkspacePath(pdfRel);
      } catch {
        return { status: 400, body: { error: "Invalid pdf path." } };
      }
      if (!fs.existsSync(pdfAbs)) {
        return { matched: false, reason: "pdf-missing" };
      }
      const dir = path.posix.dirname(pdfRel);
      const base = path.posix.basename(pdfRel).replace(/\.pdf$/i, "");
      const mainRel = dir && dir !== "." ? `${dir}/${base}.tex` : `${base}.tex`;
      if (!fs.existsSync(path.resolve(ctx.workspaceRoot, mainRel))) {
        return { matched: false, reason: "no-source" };
      }
      const bundle = await resolveBundleWithHooks(undefined, mainRel);
      if (!bundle) return { matched: false, reason: "no-synctex" };
      const buildPdfAbs = path
        .resolve(ctx.workspaceRoot, bundle.path)
        .replace(/\.synctex(?:\.gz)?$/i, ".pdf");
      if (!fs.existsSync(buildPdfAbs)) {
        return { matched: false, reason: "no-build-pdf" };
      }
      if (!(await pdfFilesIdentical(pdfAbs, buildPdfAbs))) {
        return { matched: false, reason: "pdf-differs-from-build" };
      }
      return { matched: true, map: bundle.semanticMap };
    });

    api.registerRoute("GET", "/forward", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 404, body: { error: "No workspace is open." } };
      }
      const file = req.query.file;
      const line = Number(req.query.line);
      const mainFile = req.query.mainFile?.trim() || undefined;
      if (!file || !Number.isFinite(line) || line <= 0) {
        return {
          status: 400,
          body: {
            error: "Query parameters `file` and positive `line` are required.",
          },
        };
      }
      const bundle = await resolveBundleWithHooks(undefined, mainFile);
      if (!bundle) {
        return {
          status: 404,
          body: {
            error: "No SyncTeX index available yet. Compile the document first.",
          },
        };
      }
      return {
        match: forwardLookup(bundle.index, file, line, bundle.semanticMap),
      };
    });

    api.registerRoute("GET", "/inverse", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 404, body: { error: "No workspace is open." } };
      }
      const page = Number(req.query.page);
      const xPt = Number(req.query.x);
      const yPt = Number(req.query.y);
      const mainFile = req.query.mainFile?.trim() || undefined;
      if (
        !Number.isFinite(page) ||
        !Number.isFinite(xPt) ||
        !Number.isFinite(yPt)
      ) {
        return {
          status: 400,
          body: { error: "Query parameters `page`, `x`, and `y` are required." },
        };
      }
      const bundle = await resolveBundleWithHooks(undefined, mainFile);
      if (!bundle) {
        return {
          status: 404,
          body: {
            error: "No SyncTeX index available yet. Compile the document first.",
          },
        };
      }
      return {
        match: inverseLookup(
          bundle.index,
          page,
          xPt,
          yPt,
          bundle.semanticMap,
        ),
      };
    });
  },
});
