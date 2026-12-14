import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { definePaperPiSurface } from "../../sdk/index.ts";
import {
  extractSvgLayers,
  replaceSvgElementById,
  svgToVectorPdf,
} from "./converter.ts";
import { VECTOR_STUDIO_ZH_CN } from "./i18n.ts";
import { VECTOR_TEMPLATES, type VectorTemplate } from "./templates.ts";

function sanitizeSvgName(raw: string): string {
  const clean = path
    .basename(raw.trim())
    .replace(/[^a-zA-Z0-9._-]+/g, "-");
  if (!clean) return "figure.svg";
  return clean.toLowerCase().endsWith(".svg") ? clean : `${clean}.svg`;
}

function resolveFigurePath(workspaceRoot: string, name: string): string {
  const safeName = sanitizeSvgName(name);
  const figDir = path.resolve(workspaceRoot, "figures");
  return path.join(figDir, safeName);
}

async function listWorkspaceFigures(workspaceRoot: string) {
  if (!workspaceRoot) return [];
  const figDir = path.resolve(workspaceRoot, "figures");
  if (!fs.existsSync(figDir)) return [];
  const entries = await fsp.readdir(figDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && /\.svg$/i.test(e.name))
    .map((e) => {
      const pdfName = e.name.replace(/\.svg$/i, ".pdf");
      const hasPdf = fs.existsSync(path.join(figDir, pdfName));
      return {
        name: e.name,
        relPath: `figures/${e.name}`,
        pdfRelPath: `figures/${pdfName}`,
        hasPdf,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function stripSvgFence(raw: string): string {
  return raw
    .replace(/^```(?:svg|xml|html)?\s*\n/i, "")
    .replace(/\n```\s*$/i, "")
    .trim();
}

// Level 0: Standard Pi Extension (usable from Pi CLI or agent sessions)
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "list_figures",
    label: "List Vector Figures",
    description:
      "List all editable pure-vector SVG figures in figures/ along with their exported PDF status.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      const figures = await listWorkspaceFigures(ctx.cwd);
      return {
        content: [{ type: "text", text: JSON.stringify({ figures }, null, 2) }],
        details: { figures },
      };
    },
  });

  pi.registerTool({
    name: "create_vector_figure",
    label: "Create Vector SVG Figure",
    description:
      "Create or overwrite a pure-vector SVG figure in figures/ (from SVG markup or a starter template).",
    parameters: Type.Object({
      name: Type.String({ description: "Filename e.g. method-overview.svg" }),
      svg: Type.Optional(Type.String({ description: "Raw <svg>...</svg> markup" })),
      templateId: Type.Optional(
        Type.Union([
          Type.Literal("architecture"),
          Type.Literal("pipeline"),
          Type.Literal("chart"),
        ]),
      ),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const abs = resolveFigurePath(ctx.cwd, params.name);
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      const tpl =
        VECTOR_TEMPLATES.find((t) => t.id === params.templateId) ||
        VECTOR_TEMPLATES[0];
      const svgContent = (params.svg || tpl.svg).trim() + "\n";
      await fsp.writeFile(abs, svgContent, "utf8");
      const out = {
        ok: true,
        name: path.basename(abs),
        relPath: `figures/${path.basename(abs)}`,
        layers: extractSvgLayers(svgContent),
      };
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerTool({
    name: "edit_svg_element",
    label: "Edit SVG Element By ID",
    description:
      "Surgically replace a specific <g id='...'> or shape node inside an existing SVG figure without disturbing other layers.",
    parameters: Type.Object({
      name: Type.String({ description: "Figure filename inside figures/" }),
      elementId: Type.String({ description: "SVG id attribute to replace" }),
      replacementSvg: Type.String({
        description: "Updated SVG element markup keeping the same id",
      }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const abs = resolveFigurePath(ctx.cwd, params.name);
      const current = await fsp.readFile(abs, "utf8");
      const { updated, replaced } = replaceSvgElementById(
        current,
        params.elementId,
        params.replacementSvg,
      );
      if (!replaced) {
        throw new Error(`Element id="${params.elementId}" not found in ${params.name}`);
      }
      await fsp.writeFile(abs, updated, "utf8");
      const out = { ok: true, name: path.basename(abs), elementId: params.elementId };
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerTool({
    name: "export_svg_to_pdf",
    label: "Export Pure-Vector PDF",
    description:
      "Convert an SVG figure in figures/*.svg into a lossless pure-vector PDF file in figures/*.pdf for LaTeX \\includegraphics.",
    parameters: Type.Object({
      name: Type.String({ description: "Figure filename inside figures/" }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const abs = resolveFigurePath(ctx.cwd, params.name);
      const svg = await fsp.readFile(abs, "utf8");
      const { pdfBytes, widthPt, heightPt } = await svgToVectorPdf(svg);
      const pdfName = path.basename(abs).replace(/\.svg$/i, ".pdf");
      const pdfAbs = path.join(path.dirname(abs), pdfName);
      await fsp.writeFile(pdfAbs, pdfBytes);
      const out = {
        ok: true,
        pdfPath: `figures/${pdfName}`,
        bytes: pdfBytes.byteLength,
        widthPt,
        heightPt,
        latexSnippet: `\\begin{figure}[t]\n\\centering\n\\includegraphics[width=\\linewidth]{figures/${pdfName}}\n\\caption{Overview of our method.}\n\\label{fig:${pdfName.replace(/\.pdf$/i, "")}}\n\\end{figure}`,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerCommand("figure", {
    description: "List workspace vector SVG figures",
    async handler(_args, ctx) {
      await listWorkspaceFigures(ctx.cwd);
    },
  });
}

// Level 1A: Zero-deletion PaperPi incremental interactive Vector Canvas LEGO block
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "vector-studio",
    name: "Vector Figure Studio",
    version: "0.2.0",
    description:
      "Interactive pure-vector SVG academic figure canvas with element-level AI editing and lossless PDF export for LaTeX.",
    builtin: true,
  },
  enhances: ["tectonic-compiler", "synctex-bridge"],
  block: {
    id: "figures",
    label: "Figures",
    icon: "pen-tool",
    description: "Design publication SVG figures, AI-edit nodes, export vector PDF",
    defaultPinned: true,
  },

  setup(api, ctx) {
    api.registerView({ dir: path.join(import.meta.dirname, "ui") });
    api.registerUI({
      i18n: {
        "zh-CN": VECTOR_STUDIO_ZH_CN,
      },
    });

    // Contribute "Send to Figure Studio" action to the PDF preview element context menu
    api.contribute("preview.element-actions", {
      id: "send-to-figure-studio",
      priority: 10,
      data: {
        id: "send-to-figure-studio",
        label: "Send to Figure Studio",
        group: "workbench",
        elementKinds: ["figure"],
        kind: "open-block",
        targetBlockId: "figures",
        badge: "Figures",
        tooltip:
          "Open Figure Studio with this figure's SVG (or reference PNG snapshot) linked for round-trip LaTeX update",
      },
    });

    // Open Figure Studio extension points & dogfood built-in starter templates
    api.defineSlot("figures.templates", {
      description: "Starter SVG templates contributed to Vector Figure Studio",
    });
    api.defineSlot("figures.toolbar-actions", {
      description: "Extra action buttons rendered in the Vector Figure Studio top toolbar",
    });
    api.defineSlot("figures.element-actions", {
      description:
        "Contextual actions rendered in the node inspector when an SVG element is selected",
    });

    api.contribute("team.permissions", {
      id: "figures-edit",
      priority: 50,
      data: {
        id: "write.figures",
        label: "Edit & export vector figures",
        group: "Write",
        defaultRoles: ["owner", "editor"],
        routes: [
          { method: "POST", pattern: "/api/p/vector-studio/figures" },
          { method: "PUT", pattern: "/api/p/vector-studio/figures/:name" },
          { method: "DELETE", pattern: "/api/p/vector-studio/figures/:name" },
          { method: "POST", pattern: "/api/p/vector-studio/figures/:name/ai-edit" },
          { method: "POST", pattern: "/api/p/vector-studio/figures/:name/export-pdf" },
        ],
      },
    });

    VECTOR_TEMPLATES.forEach((tpl, idx) => {
      api.contribute("figures.templates", {
        id: tpl.id,
        priority: (idx + 1) * 10,
        data: tpl,
      });
    });

    const getAllTemplates = (): VectorTemplate[] => {
      const seen = new Set<string>();
      const out: VectorTemplate[] = [];
      for (const c of ctx.getSlotContributions<VectorTemplate>("figures.templates")) {
        if (!c.data || typeof c.data.id !== "string" || seen.has(c.data.id)) continue;
        seen.add(c.data.id);
        out.push(c.data);
      }
      return out.length > 0 ? out : VECTOR_TEMPLATES;
    };

    const saveFigureWithHooks = async (
      rawName: string,
      rawSvg: string,
      opts?: { silent?: boolean },
    ) => {
      if (!ctx.workspaceRoot) {
        throw new Error("No workspace folder is open.");
      }
      const name = sanitizeSvgName(rawName);
      const piped = await ctx.runPipe("figures:before-save", {
        name,
        svg: rawSvg.trim() + "\n",
      });
      await ctx.writeFile(`figures/${name}`, piped.svg, opts);
      const layers = extractSvgLayers(piped.svg);
      await ctx.emitEvent("figures:saved", {
        name,
        relPath: `figures/${name}`,
        layers,
      });
      ctx.pushClientEvent("figures:changed", { kind: "saved", name });
      return { name, svg: piped.svg, layers };
    };

    const exportPdfWithHooks = async (
      rawName: string,
      overrideSvg?: string,
    ) => {
      if (!ctx.workspaceRoot) {
        throw new Error("No workspace folder is open.");
      }
      const name = sanitizeSvgName(rawName);
      const abs = resolveFigurePath(ctx.workspaceRoot, name);
      let svg = "";
      if (typeof overrideSvg === "string" && overrideSvg.includes("<svg")) {
        const saved = await saveFigureWithHooks(name, overrideSvg, { silent: true });
        svg = saved.svg;
      } else if (fs.existsSync(abs)) {
        svg = await fsp.readFile(abs, "utf8");
      }
      if (!svg) return null;

      const pdfName = name.replace(/\.svg$/i, ".pdf");
      const labelBase = pdfName.replace(/\.pdf$/i, "");
      const defaultSnippet = `\\begin{figure}[t]\n\\centering\n\\includegraphics[width=\\linewidth]{figures/${pdfName}}\n\\caption{Architecture overview.}\n\\label{fig:${labelBase}}\n\\end{figure}`;

      const piped = await ctx.runPipe("figures:before-export", {
        name,
        svg,
        latexSnippet: defaultSnippet,
      });
      const { pdfBytes, widthPt, heightPt } = await svgToVectorPdf(piped.svg);
      await ctx.writeBinary(`figures/${pdfName}`, pdfBytes);

      const out = {
        pdfPath: `figures/${pdfName}`,
        bytes: pdfBytes.byteLength,
        widthPt,
        heightPt,
        latexSnippet: piped.latexSnippet,
      };
      await ctx.emitEvent("figures:exported", { name, ...out });
      ctx.pushClientEvent("figures:changed", {
        kind: "exported",
        name,
        pdfPath: out.pdfPath,
      });
      return out;
    };

    const deleteFigureWithHooks = async (rawName: string) => {
      if (!ctx.workspaceRoot) return false;
      const name = sanitizeSvgName(rawName);
      const abs = resolveFigurePath(ctx.workspaceRoot, name);
      let removed = false;
      if (fs.existsSync(abs)) {
        await fsp.rm(abs, { force: true });
        removed = true;
      }
      const pdfAbs = abs.replace(/\.svg$/i, ".pdf");
      if (fs.existsSync(pdfAbs)) {
        await fsp.rm(pdfAbs, { force: true });
        removed = true;
      }
      if (removed) {
        await ctx.emitEvent("figures:deleted", { name });
        ctx.pushClientEvent("figures:changed", { kind: "deleted", name });
      }
      return removed;
    };

    const syncStalePdfs = async (): Promise<
      Array<{ name: string; pdfPath: string }>
    > => {
      if (!ctx.workspaceRoot) return [];
      const figDir = path.resolve(ctx.workspaceRoot, "figures");
      if (!fs.existsSync(figDir)) return [];
      const entries = await fsp.readdir(figDir, { withFileTypes: true });
      const synced: Array<{ name: string; pdfPath: string }> = [];
      for (const e of entries) {
        if (!e.isFile() || !/\.svg$/i.test(e.name)) continue;
        const svgAbs = path.join(figDir, e.name);
        const pdfName = e.name.replace(/\.svg$/i, ".pdf");
        const pdfAbs = path.join(figDir, pdfName);
        if (!fs.existsSync(pdfAbs)) continue;
        try {
          const [svgStat, pdfStat] = await Promise.all([
            fsp.stat(svgAbs),
            fsp.stat(pdfAbs),
          ]);
          if (svgStat.mtimeMs > pdfStat.mtimeMs) {
            const exported = await exportPdfWithHooks(e.name);
            if (exported) {
              synced.push({ name: e.name, pdfPath: exported.pdfPath });
            }
          }
        } catch {
          // ignore individual figure export error during pre-compile sync
        }
      }
      return synced;
    };

    // Auto-sync stale vector PDFs before LaTeX compilation when Tectonic is active
    api.pipe<{
      workspaceRoot: string;
      mainFile: string;
      preSteps?: Array<{ pluginId: string; summary: string }>;
    }>("compile:before", async (payload) => {
      const synced = await syncStalePdfs();
      if (synced.length > 0 && Array.isArray(payload.preSteps)) {
        for (const item of synced) {
          payload.preSteps.push({
            pluginId: "vector-studio",
            summary: `Synced ${item.name} -> ${item.pdfPath}`,
          });
        }
      }
      return payload;
    });

    api.provideService("figures.store", {
      listFigures: () => listWorkspaceFigures(ctx.workspaceRoot),
      getFigure: async (rawName: string) => {
        if (!ctx.workspaceRoot) return null;
        const abs = resolveFigurePath(ctx.workspaceRoot, rawName);
        if (!fs.existsSync(abs)) return null;
        const svg = await fsp.readFile(abs, "utf8");
        const name = path.basename(abs);
        const pdfName = name.replace(/\.svg$/i, ".pdf");
        return {
          name,
          relPath: `figures/${name}`,
          pdfRelPath: `figures/${pdfName}`,
          hasPdf: fs.existsSync(path.join(path.dirname(abs), pdfName)),
          svg,
          layers: extractSvgLayers(svg),
        };
      },
      saveFigure: saveFigureWithHooks,
      exportPdf: exportPdfWithHooks,
      deleteFigure: deleteFigureWithHooks,
      listTemplates: getAllTemplates,
      syncStalePdfs,
    });

    api.registerRoute("GET", "/templates", () => ({
      templates: getAllTemplates().map(({ id, name, description }) => ({
        id,
        name,
        description,
      })),
    }));

    api.registerRoute("GET", "/figures", async () => ({
      figures: await listWorkspaceFigures(ctx.workspaceRoot),
    }));

    api.registerRoute("GET", "/figures/:name", async (req) => {
      const abs = resolveFigurePath(ctx.workspaceRoot, req.params.name);
      if (!fs.existsSync(abs)) {
        return { status: 404, body: { error: "Figure not found" } };
      }
      const svg = await fsp.readFile(abs, "utf8");
      const pdfName = path.basename(abs).replace(/\.svg$/i, ".pdf");
      return {
        name: path.basename(abs),
        relPath: `figures/${path.basename(abs)}`,
        pdfRelPath: `figures/${pdfName}`,
        hasPdf: fs.existsSync(path.join(path.dirname(abs), pdfName)),
        svg,
        layers: extractSvgLayers(svg),
      };
    });

    api.registerRoute("POST", "/figures", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as {
        name?: string;
        templateId?: string;
        svg?: string;
      };
      const name = sanitizeSvgName(body.name || `figure-${Date.now()}.svg`);
      const abs = resolveFigurePath(ctx.workspaceRoot, name);
      if (fs.existsSync(abs)) {
        return { status: 400, body: { error: `Figure already exists: ${name}` } };
      }
      const templates = getAllTemplates();
      const tpl =
        templates.find((t) => t.id === body.templateId) || templates[0];
      const saved = await saveFigureWithHooks(name, body.svg || tpl.svg);
      return {
        status: 201,
        body: {
          name: saved.name,
          svg: saved.svg,
          layers: saved.layers,
          figures: await listWorkspaceFigures(ctx.workspaceRoot),
        },
      };
    });

    api.registerRoute("PUT", "/figures/:name", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as { svg?: string };
      if (typeof body.svg !== "string" || !body.svg.includes("<svg")) {
        return { status: 400, body: { error: "Valid SVG markup is required." } };
      }
      const saved = await saveFigureWithHooks(req.params.name, body.svg);
      return {
        ok: true,
        name: saved.name,
        svg: saved.svg,
        layers: saved.layers,
        figures: await listWorkspaceFigures(ctx.workspaceRoot),
      };
    });

    api.registerRoute("DELETE", "/figures/:name", async (req) => {
      await deleteFigureWithHooks(req.params.name);
      return {
        ok: true,
        figures: await listWorkspaceFigures(ctx.workspaceRoot),
      };
    });

    api.registerRoute("POST", "/figures/:name/ai-edit", async (req) => {
      const name = sanitizeSvgName(req.params.name);
      const abs = resolveFigurePath(ctx.workspaceRoot, name);
      if (!fs.existsSync(abs)) {
        return { status: 404, body: { error: "Figure not found" } };
      }

      const body = (req.body || {}) as {
        instruction?: string;
        svg?: string;
        selectedElementId?: string;
        selectedOuterHtml?: string;
      };
      const currentSvg = body.svg || (await fsp.readFile(abs, "utf8"));
      const isElementMode = Boolean(
        body.selectedElementId && body.selectedOuterHtml,
      );

      const systemPrompt = isElementMode
        ? [
            "You are PaperPi's precision SVG vector figure editor.",
            "Edit ONLY the selected SVG element according to the user's instruction.",
            `Keep the element's root id="${body.selectedElementId}" intact.`,
            "Use clean academic paper colors (#1A1A1A ink, #2B4C7E slate-indigo, #166534 emerald, #9A5B13 amber, #F9F8F6/#FFFFFF fills) and pure vector SVG primitives.",
            "Output ONLY the updated SVG element markup — no markdown fences, no commentary.",
          ].join("\n")
        : [
            "You are PaperPi's precision SVG academic figure designer.",
            "Modify or redesign the provided <svg> figure according to the user's instruction.",
            "Preserve semantic <g id='...' data-label='...'> layer groupings, clean vector geometry, readable Inter/Helvetica labels, and valid viewBox coordinates.",
            "Output ONLY valid <svg ...>...</svg> markup — no markdown fences, no explanation.",
          ].join("\n");

      const userPrompt = isElementMode
        ? [
            `Full SVG context (for style & coordinate alignment):\n${currentSvg}`,
            `\nSelected Element to edit (id="${body.selectedElementId}"):\n${body.selectedOuterHtml}`,
            `\nInstruction: ${body.instruction || "Refine layout, typography, and alignment."}`,
          ].join("\n")
        : [
            `Current SVG (${name}):\n${currentSvg}`,
            `\nInstruction: ${body.instruction || "Refine layout, spacing, and visual clarity for an ICML/NeurIPS paper."}`,
          ].join("\n");

      const res = await ctx.streamPiCompletion({
        systemPrompt,
        userPrompt,
        signal: req.rawRequest.signal,
      });

      if (!res.ok) {
        return {
          status: res.errorCode === "NO_API_KEY" ? 400 : 500,
          body: {
            ok: false,
            code: res.errorCode,
            error: res.errorMessage,
          },
        };
      }

      const cleaned = stripSvgFence(res.text || "");
      let nextSvg = currentSvg;

      if (isElementMode && body.selectedElementId) {
        const replaced = replaceSvgElementById(
          currentSvg,
          body.selectedElementId,
          cleaned,
        );
        if (!replaced.replaced) {
          return {
            status: 422,
            body: {
              ok: false,
              error: `AI output could not replace node #${body.selectedElementId}.`,
            },
          };
        }
        nextSvg = replaced.updated;
      } else {
        const svgStart = cleaned.indexOf("<svg");
        const svgEnd = cleaned.lastIndexOf("</svg>");
        if (svgStart === -1 || svgEnd === -1) {
          return {
            status: 422,
            body: {
              ok: false,
              error: "AI response did not return valid <svg>...</svg> markup.",
            },
          };
        }
        nextSvg = cleaned.slice(svgStart, svgEnd + 6);
      }

      return {
        ok: true,
        svg: nextSvg,
        layers: extractSvgLayers(nextSvg),
      };
    });

    api.registerRoute("POST", "/figures/:name/export-pdf", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as { svg?: string };
      const exported = await exportPdfWithHooks(req.params.name, body.svg);
      if (!exported) {
        return { status: 404, body: { error: "Figure SVG not found" } };
      }

      return {
        ok: true,
        ...exported,
        figures: await listWorkspaceFigures(ctx.workspaceRoot),
      };
    });

    api.registerRoute("GET", "/figures/:name/pdf", async (req) => {
      const name = sanitizeSvgName(req.params.name);
      const pdfName = name.replace(/\.svg$/i, ".pdf");
      const pdfAbs = path.resolve(ctx.workspaceRoot, "figures", pdfName);
      if (!fs.existsSync(pdfAbs)) {
        return Response.json(
          { error: "Exported vector PDF not found. Click Export PDF first." },
          { status: 404 },
        );
      }
      const data = await fsp.readFile(pdfAbs);
      return new Response(data, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Cache-Control": "no-store",
        },
      });
    });
  },
});
