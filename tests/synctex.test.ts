import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildSemanticElementMap,
  forwardLookup,
  hitTestSemanticElements,
  inverseLookup,
  parseSyncTexBuffer,
} from "../plugins/synctex-bridge/parser.ts";
import { svgToVectorPdf } from "../plugins/vector-studio/converter.ts";
import { createPaperPiApp } from "../kernel/server.ts";
import type { DocumentSemanticMap } from "../sdk/latex-semantics.ts";

const tempDirs: string[] = [];
const origStateDir = process.env.PAPERPI_STATE_DIR;
const origAgentDir = process.env.PI_CODING_AGENT_DIR;

function getTectonicBin(): string {
  return fs.existsSync("/opt/homebrew/bin/tectonic")
    ? "/opt/homebrew/bin/tectonic"
    : "tectonic";
}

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

describe("Tectonic + Pure-TS SyncTeX & Semantic Element Integration", () => {
  it("compiles sample-paper/main.tex with Tectonic and resolves forward + inverse SyncTeX + full semantic elements", async () => {
    const buildDir = await makeTempDir("paperpi-tectonic-");

    const sampleDir = path.resolve(import.meta.dirname, "../sample-paper");
    const mainTex = path.join(sampleDir, "main.tex");

    execFileSync(
      getTectonicBin(),
      ["--synctex", "--keep-logs", "-o", buildDir, mainTex],
      { cwd: sampleDir, encoding: "utf8", timeout: 60_000 },
    );

    const pdfPath = path.join(buildDir, "main.pdf");
    const synctexPath = path.join(buildDir, "main.synctex.gz");
    assert.equal(fs.existsSync(pdfPath), true);
    assert.equal(fs.existsSync(synctexPath), true);

    const pdfBytes = await fsp.readFile(pdfPath);
    assert.ok(pdfBytes.subarray(0, 5).toString("utf8") === "%PDF-");

    const synctexBuf = await fsp.readFile(synctexPath);
    const index = parseSyncTexBuffer(synctexBuf, sampleDir);

    const semanticMap = buildSemanticElementMap(index, {
      mainFile: "main.tex",
      readFileSync: (relPath) => {
        const abs = path.resolve(sampleDir, relPath);
        return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      },
      fileExistsSync: (relPath) =>
        fs.existsSync(path.resolve(sampleDir, relPath)),
    });

    // 1. Preceding paragraph before equation (01-intro.tex:8) must not be misattributed to \begin{equation}
    const preEqPara = semanticMap.elements.find(
      (e) =>
        e.file === "sections/01-intro.tex" &&
        e.kind === "paragraph" &&
        e.startLine === 8,
    );
    assert.ok(preEqPara, "Expected paragraph element at 01-intro.tex:8");
    assert.ok(preEqPara.rects.length >= 1);

    const eq1 = semanticMap.elements.find(
      (e) =>
        e.file === "sections/01-intro.tex" &&
        e.kind === "equation" &&
        e.startLine === 9,
    );
    assert.ok(eq1, "Expected equation element at 01-intro.tex:9-12");
    assert.equal(eq1.endLine, 12);
    assert.ok(eq1.rects.length === 1);
    assert.ok(
      preEqPara.rects[0].yPt + preEqPara.rects[0].heightPt <=
        eq1.rects[0].yPt + 2,
      "Pre-equation paragraph should sit strictly above the equation rect",
    );

    // Clicking inside equation hits the entire equation range [9..12]
    const eqHit = inverseLookup(
      index,
      eq1.rects[0].page,
      eq1.rects[0].xPt + eq1.rects[0].widthPt / 2,
      eq1.rects[0].yPt + eq1.rects[0].heightPt / 2,
      semanticMap,
    );
    assert.ok(eqHit);
    assert.equal(eqHit.file, "sections/01-intro.tex");
    assert.equal(eqHit.elementKind, "equation");
    assert.equal(eqHit.startLine, 9);
    assert.equal(eqHit.endLine, 12);

    // 2. Booktabs table (03-method.tex:15-28) covers caption + tabular body
    const tableEl = semanticMap.elements.find(
      (e) => e.file === "sections/03-method.tex" && e.kind === "table",
    );
    assert.ok(tableEl, "Expected table element in 03-method.tex");
    assert.equal(tableEl.startLine, 15);
    assert.equal(tableEl.endLine, 28);
    assert.equal(tableEl.meta.hasTabular, true);
    assert.ok(tableEl.rects.length >= 1);
    const tblRect = tableEl.rects[0];
    assert.ok(tblRect.heightPt >= 60, "Table rect should cover full table height");
    assert.ok(tblRect.widthPt < 280, "Table rect should stay inside single column");

    // Clicking top (caption) or bottom (last row) of table returns lines 15..28
    const tblHitTop = hitTestSemanticElements(
      semanticMap.elements,
      tblRect.page,
      tblRect.xPt + tblRect.widthPt / 2,
      tblRect.yPt + 6,
    );
    const tblHitBottom = hitTestSemanticElements(
      semanticMap.elements,
      tblRect.page,
      tblRect.xPt + tblRect.widthPt / 2,
      tblRect.yPt + tblRect.heightPt - 6,
    );
    assert.equal(tblHitTop?.id, tableEl.id);
    assert.equal(tblHitBottom?.id, tableEl.id);

    // 3. Cross-column paragraph (02-related.tex:8) splits into 2 column rects instead of one page-spanning box
    const crossColPara = semanticMap.elements.find(
      (e) =>
        e.file === "sections/02-related.tex" &&
        e.kind === "paragraph" &&
        e.startLine === 8,
    );
    assert.ok(crossColPara, "Expected cross-column paragraph in 02-related.tex:8");
    assert.equal(
      crossColPara.rects.length,
      2,
      "Two-column wrapped paragraph must produce 2 column rects",
    );
    for (const r of crossColPara.rects) {
      assert.ok(
        r.widthPt < 280,
        `Column rect width (${r.widthPt}) must not span across both columns`,
      );
    }

    // 4. Backward-compatible forward + inverse SyncTeX checks
    const fwd = forwardLookup(index, "sections/01-intro.tex", 6, semanticMap);
    assert.ok(fwd, "Expected forward SyncTeX match for sections/01-intro.tex:6");
    assert.equal(fwd.page, 1);
    assert.ok(fwd.xPt > 20 && fwd.yPt > 50);
    assert.ok(fwd.widthPt > 20 && fwd.heightPt >= 10);

    const inv = inverseLookup(
      index,
      fwd.page,
      fwd.xPt + Math.min(20, fwd.widthPt / 2),
      fwd.yPt + fwd.heightPt / 2,
      semanticMap,
    );
    assert.ok(inv, "Expected inverse SyncTeX match");
    assert.equal(inv.file, "sections/01-intro.tex");
    assert.ok(Math.abs(inv.line - fwd.line) <= 5);
  });

  it("aligns tall figures (>200pt) with vector SVG companions and serves GET /api/p/synctex-bridge/elements", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-state-sem-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-agent-sem-");
    const ws = await makeTempDir("paperpi-sem-ws-");

    await fsp.mkdir(path.join(ws, "figures"), { recursive: true });
    const archSvg = await fsp.readFile(
      path.resolve(import.meta.dirname, "../sample-paper/figures/arch.svg"),
      "utf8",
    );
    await fsp.writeFile(path.join(ws, "figures", "arch.svg"), archSvg, "utf8");
    const { pdfBytes } = await svgToVectorPdf(archSvg);
    await fsp.writeFile(path.join(ws, "figures", "arch.pdf"), pdfBytes);

    const tex = [
      "\\documentclass[10pt,twocolumn]{article}",
      "\\usepackage[margin=0.8in]{geometry}",
      "\\usepackage{graphicx}",
      "\\begin{document}",
      "\\section{Design}",
      "\\label{sec:design}",
      "",
      "Introductory paragraph before a tall figure.",
      "",
      "\\begin{figure}[t]",
      "\\centering",
      "\\includegraphics[width=\\linewidth,height=230pt]{figures/arch.pdf}",
      "\\caption{Tall architecture diagram exceeding 200pt height.}",
      "\\label{fig:tall-arch}",
      "\\end{figure}",
      "\\end{document}",
      "",
    ].join("\n");
    await fsp.writeFile(path.join(ws, "main.tex"), tex, "utf8");

    const buildDir = path.join(ws, ".paperpi", "build");
    await fsp.mkdir(buildDir, { recursive: true });
    execFileSync(
      getTectonicBin(),
      ["--synctex", "--keep-logs", "-o", buildDir, path.join(ws, "main.tex")],
      { cwd: ws, encoding: "utf8", timeout: 60_000 },
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const res = await kernel.app.request(
        "/api/p/synctex-bridge/elements?file=main.tex",
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { map: DocumentSemanticMap };
      assert.ok(body.map.elements.length >= 3);

      const fig = body.map.elements.find((e) => e.kind === "figure");
      assert.ok(fig, "Expected figure element in semantic map");
      assert.equal(fig.startLine, 10);
      assert.equal(fig.endLine, 15);
      assert.equal(fig.meta.resolvedSvgPath, "figures/arch.svg");
      assert.ok(fig.rects.length >= 1);
      assert.ok(
        fig.rects[0].heightPt > 200,
        `Tall figure (>200pt) must NOT be dropped (got heightPt=${fig.rects[0].heightPt})`,
      );

      // Inverse HTTP endpoint should also return full semantic range for the tall figure
      const figRect = fig.rects[0];
      const invRes = await kernel.app.request(
        `/api/p/synctex-bridge/inverse?page=${figRect.page}&x=${figRect.xPt + figRect.widthPt / 2}&y=${figRect.yPt + figRect.heightPt / 2}&mainFile=main.tex`,
      );
      assert.equal(invRes.status, 200);
      const invBody = (await invRes.json()) as {
        match: {
          file: string;
          startLine?: number;
          endLine?: number;
          elementId?: string;
          elementKind?: string;
        } | null;
      };
      assert.ok(invBody.match);
      assert.equal(invBody.match.file, "main.tex");
      assert.equal(invBody.match.elementId, fig.id);
      assert.equal(invBody.match.elementKind, "figure");
      assert.equal(invBody.match.startLine, 10);
      assert.equal(invBody.match.endLine, 15);
    } finally {
      await kernel.shutdown();
    }
  });

  it("isolates ICCV/CVPR twocolumn[{ \\maketitle \\begin{center} \\includegraphics \\captionof{figure} }] cleanly without title bleed or split inner caption boxes", async () => {
    const ws = await makeTempDir("paperpi-twocol-teaser-");
    await fsp.mkdir(path.join(ws, "figures"), { recursive: true });
    const archSvg = await fsp.readFile(
      path.resolve(import.meta.dirname, "../sample-paper/figures/arch.svg"),
      "utf8",
    );
    const { pdfBytes } = await svgToVectorPdf(archSvg);
    await fsp.writeFile(path.join(ws, "figures", "teaser.pdf"), pdfBytes);

    const tex = [
      "\\documentclass[10pt,twocolumn]{article}",
      "\\usepackage[margin=0.8in]{geometry}",
      "\\usepackage{graphicx}",
      "\\usepackage{caption}",
      "\\usepackage{amsmath}",
      "\\title{Partition Mass Conservation: In-Context Bounded-Memory KV Compression for Long and Streaming Video Understanding}",
      "\\author{Anonymous ICCV submission \\\\ Paper ID 4819}",
      "\\date{}",
      "\\begin{document}",
      "\\twocolumn[{",
      "\\renewcommand\\twocolumn[1][]{#1}%",
      "\\maketitle",
      "\\begin{center}",
      "  \\centering",
      "  \\captionsetup{hypcap=false}",
      "  \\includegraphics[width=\\textwidth,height=190pt]{figures/teaser.pdf}",
      "  \\captionof{figure}{\\textbf{ACQ (Asymmetric Cumulant Quadrature: mass-and-variance compensated KV cards) at bounded memory, with zero trained parameters.} \\textbf{(a)} Accuracy--memory frontier on $7{,}988\\mathrm{Q}/3{,}490\\mathrm{V}$ with frozen \\texttt{Qwen3-VL-8B}: ACQ reaches $63.33\\%$ at $14.48\\,\\mathrm{MiB}$, $+2.28\\%$ relative to the $356\\,\\mathrm{MiB}$ ReKV-style Full-Bank ($p<10^{-4}$) and $-3.04\\%$ relative to uncompressed Full-KV. \\textbf{(b)} At matched memory ACQ beats contiguous CompKV and ClusterKV by $7.2\\text{--}17.1\\%$ ($p<10^{-4}$) and statistically ties K-means-grafted CompKV ($p=0.107\\text{--}0.488$) on three suites.}",
      "  \\label{fig:teaser}",
      "\\end{center}",
      "}]",
      "",
      "\\begin{abstract}",
      "Caching the key-value states of a long video lets a frozen vision-language model answer many questions without re-encoding frames.",
      "\\end{abstract}",
      "",
      "\\section{Introduction}",
      "Interactive reasoning over long videos requires bounded memory. " +
        "Additional prose to establish two balanced columns on page one. ".repeat(35),
      "\\end{document}",
      "",
    ].join("\n");
    await fsp.writeFile(path.join(ws, "main.tex"), tex, "utf8");

    const buildDir = await makeTempDir("paperpi-twocol-build-");
    execFileSync(
      getTectonicBin(),
      ["--synctex", "--keep-logs", "-o", buildDir, path.join(ws, "main.tex")],
      { cwd: ws, encoding: "utf8", timeout: 60_000 },
    );

    const synctexBuf = await fsp.readFile(path.join(buildDir, "main.synctex.gz"));
    const index = parseSyncTexBuffer(synctexBuf, ws);

    const semanticMap = buildSemanticElementMap(index, {
      mainFile: "main.tex",
      readFileSync: (relPath) => {
        const abs = path.resolve(ws, relPath);
        return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      },
      fileExistsSync: (relPath) => fs.existsSync(path.resolve(ws, relPath)),
    });

    // 1. Teaser parsed as figure covering lines 13..19 with ONE clean merged rect (graphic + full 6-line caption)
    const teaser = semanticMap.elements.find((e) => e.kind === "figure");
    assert.ok(teaser, "Expected teaser figure semantic element");
    assert.equal(teaser.startLine, 13);
    assert.equal(teaser.endLine, 19);
    assert.equal(teaser.fingerprint.label, "fig:teaser");
    assert.equal(
      teaser.rects.length,
      1,
      `Teaser must have 1 clean full-width rect without inner split boxes (got ${teaser.rects.length})`,
    );

    const rect = teaser.rects[0];
    assert.equal(rect.page, 1);
    assert.ok(
      rect.yPt >= 165,
      `Teaser top yPt=${rect.yPt} must exclude Title/Authors above it`,
    );
    assert.ok(
      rect.heightPt >= 235,
      `Teaser heightPt=${rect.heightPt} must cover both 190pt graphic and multi-line caption`,
    );
    assert.ok(
      rect.widthPt >= 450,
      `Teaser widthPt=${rect.widthPt} must span full two-column text width`,
    );

    // 2. Forward SyncTeX on the \captionof{figure} line (L17) hits the teaser figure cleanly
    const fwdCaption = forwardLookup(index, "main.tex", 17, semanticMap);
    assert.ok(fwdCaption);
    assert.equal(fwdCaption.elementId, teaser.id);
    assert.equal(fwdCaption.elementKind, "figure");
    assert.equal(fwdCaption.rects?.length, 1);

    // 3. Inverse SyncTeX on both the teaser graphic and caption returns lines 13..19
    const invGraphic = inverseLookup(
      index,
      1,
      rect.xPt + rect.widthPt / 2,
      rect.yPt + 60,
      semanticMap,
    );
    assert.ok(invGraphic);
    assert.equal(invGraphic.elementId, teaser.id);
    assert.equal(invGraphic.startLine, 13);
    assert.equal(invGraphic.endLine, 19);

    const invCaption = inverseLookup(
      index,
      1,
      rect.xPt + rect.widthPt / 2,
      rect.yPt + rect.heightPt - 15,
      semanticMap,
    );
    assert.ok(invCaption);
    assert.equal(invCaption.elementId, teaser.id);

    // 4. Raw forwardLookup fallback on wrapper close line (L20) must NOT return contained split sub-rects
    const rawFallback = forwardLookup(index, "main.tex", 20, null);
    assert.ok(rawFallback);
    const rawRects = rawFallback.rects || [];
    for (let i = 0; i < rawRects.length; i++) {
      for (let j = 0; j < rawRects.length; j++) {
        if (i === j || rawRects[i].page !== rawRects[j].page) continue;
        const a = rawRects[i];
        const b = rawRects[j];
        const x0 = Math.max(a.xPt, b.xPt);
        const y0 = Math.max(a.yPt, b.yPt);
        const x1 = Math.min(a.xPt + a.widthPt, b.xPt + b.widthPt);
        const y1 = Math.min(a.yPt + a.heightPt, b.yPt + b.heightPt);
        const inter = x1 > x0 && y1 > y0 ? (x1 - x0) * (y1 - y0) : 0;
        const minArea = Math.min(a.widthPt * a.heightPt, b.widthPt * b.heightPt);
        assert.ok(
          inter / Math.max(1, minArea) < 0.85,
          `Raw forwardLookup returned overlapping contained sub-rects: ${JSON.stringify(rawRects)}`,
        );
      }
    }
  });
});
