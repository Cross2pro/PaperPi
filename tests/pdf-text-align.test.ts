import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildSemanticElementMap,
  parseSyncTexBuffer,
} from "../plugins/synctex-bridge/parser.ts";
import { extractPdfTextPages } from "../plugins/synctex-bridge/pdf-text.ts";
import {
  alignTokenSequences,
  orderBlocksByDocument,
} from "../plugins/synctex-bridge/text-align.ts";
import { createPaperPiApp } from "../kernel/server.ts";
import {
  buildReaderElementsFromSource,
  sourceElementPages,
  type SourceBackedElement,
} from "../web/src/utils/pdfReaderElements.ts";
import type { PageTextLayout } from "../web/src/utils/pdfTextLayout.ts";
import type { DocumentSemanticMap } from "../sdk/latex-semantics.ts";
import {
  extractLatexVisibleWords,
  parseLatexSemanticBlocks,
  tokenizeVisibleWords,
} from "../sdk/latex-semantics.ts";

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function tectonicBin(): string {
  return fs.existsSync("/opt/homebrew/bin/tectonic")
    ? "/opt/homebrew/bin/tectonic"
    : "tectonic";
}

describe("visible word extraction", () => {
  it("drops math, citations, labels, footnotes and environment options but keeps theorem titles", () => {
    const words = extractLatexVisibleWords(
      String.raw`\begin{tcolorbox}[advisorbox]
\begin{theorem}[Mass conservation]\label{thm:x}
Let $\mathbf{K}_p$ be the key~\cite{abc} and \emph{quantized}\footnote{hidden note} values. % comment words
\end{theorem}
\end{tcolorbox}`,
    );
    // Latin tokens shorter than 3 letters ("be") are not used for alignment.
    assert.deepEqual(words, [
      "mass",
      "conservation",
      "let",
      "the",
      "key",
      "and",
      "quantized",
      "values",
    ]);
  });

  it("folds ligatures and keeps CJK characters as single tokens", () => {
    assert.deepEqual(tokenizeVisibleWords("ﬁrst éffect 方法 ab"), [
      "first",
      "effect",
      "方",
      "法",
    ]);
  });
});

describe("token sequence alignment", () => {
  it("anchors on unique n-grams and survives noise and repeated words", () => {
    const A = "the alpha beta gamma delta the epsilon zeta eta theta iota kappa".split(" ");
    const B = "noise the alpha beta gamma junk junk delta the epsilon zeta more eta theta iota kappa tail".split(" ");
    const map = alignTokenSequences(A, B);
    assert.equal(B[map[1]], "alpha");
    assert.equal(B[map[4]], "delta");
    assert.equal(B[map[8]], "eta");
    assert.equal(B[map[11]], "kappa");
    for (let i = 1; i < map.length; i++) {
      if (map[i] >= 0 && map[i - 1] >= 0) assert.ok(map[i] > map[i - 1]);
    }
  });
});

describe("document order", () => {
  it("expands \\input at its call site instead of appending included files last", () => {
    const main = "Before text here.\n\n\\input{part}\n\nAfter text here.\n";
    const part = "Included text here.\n";
    const files: Record<string, string> = { "main.tex": main, "part.tex": part };
    const blocks = [
      ...parseLatexSemanticBlocks(main, "main.tex"),
      ...parseLatexSemanticBlocks(part, "part.tex"),
    ];
    const order = orderBlocksByDocument(blocks, "main.tex", (f) => files[f] ?? null);
    assert.deepEqual(
      order.map((b) => `${b.file}:${b.startLine}`),
      ["main.tex:1", "part.tex:1", "main.tex:5"],
    );
  });
});

const TCOLORBOX_DOC = String.raw`\documentclass[10pt,twocolumn]{article}
\usepackage[margin=0.8in]{geometry}
\usepackage{amsmath,amsthm}
\usepackage[most]{tcolorbox}
\newtheorem{theorem}{Theorem}
\tcbset{advisorbox/.style={enhanced, breakable, colback=blue!8, colframe=blue!65!black, boxrule=0.6pt, left=6pt, right=6pt, top=6pt, bottom=6pt}}
\begin{document}
\section{Introduction}
Alpha paragraph before the box discusses retrieval of compressed visual states without re-encoding any video frames at all, and it keeps going for several lines so that the paragraph is clearly multi-line text in the column.

\begin{tcolorbox}[advisorbox]
\begin{theorem}[Mass conservation first order]
Let partitions have multiplicities and quantized values. Define the parameter-free mass-conserving logits and normalizer for the boxed theorem statement here.
\begin{equation}
\begin{split}
 s(q,p) &= \frac{q^{\top}K_p}{\sqrt{D}} + \ln m_p, \\
 \mathrm{LSE} &= \ln \sum_{p=1}^P m_p \exp\Bigl(\frac{q^{\top}K_p}{\sqrt{D}}\Bigr),
\end{split}
\end{equation}
where the prototype key of the cell and the query appear in this boxed continuation paragraph, which has enough words to wrap over multiple lines inside the box frame.
\end{theorem}
\end{tcolorbox}

Omega paragraph after the box continues the discussion about quantization radius bounds and is long enough to occupy more than a couple of lines in the two column layout of this page.

\begin{tcolorbox}[advisorbox]
\begin{theorem}[Second boxed result]
Zeta statement describing the cauchy schwarz logit radius of the cell and its directional radius with exact cluster mass bounds across all prototypes.
\begin{equation}
 x = y + z
\end{equation}
Sigma closing remark of the second box about asymptotic consistency and certificates for the readout.
\end{theorem}
\end{tcolorbox}

Final paragraph trailing everything else in the document with yet more words about unrelated matters like routing temperature and slot probabilities.
\end{document}
`;

describe("PDF text anchored geometry (tcolorbox regression)", () => {
  it("places elements on the rendered PDF lines even where SyncTeX coordinates are shifted", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-tcb-"));
    tempDirs.push(dir);
    await fsp.writeFile(path.join(dir, "main.tex"), TCOLORBOX_DOC);
    const outDir = path.join(dir, ".paperpi", "build");
    await fsp.mkdir(outDir, { recursive: true });
    execFileSync(
      tectonicBin(),
      ["--synctex", "--keep-logs", "-o", outDir, path.join(dir, "main.tex")],
      { cwd: dir, encoding: "utf8", timeout: 90_000 },
    );

    const pdfText = await extractPdfTextPages(
      await fsp.readFile(path.join(outDir, "main.pdf")),
    );
    const index = parseSyncTexBuffer(
      await fsp.readFile(path.join(outDir, "main.synctex.gz")),
      dir,
    );
    const map = buildSemanticElementMap(index, {
      mainFile: "main.tex",
      pdfText,
      readFileSync: (rel) => {
        const abs = path.resolve(dir, rel);
        return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      },
      fileExistsSync: (rel) => fs.existsSync(path.resolve(dir, rel)),
    });

    const lines = pdfText.flatMap((p) => p.lines);
    const lineStarting = (prefix: string) => {
      const l = lines.find((x) => x.text.startsWith(prefix));
      assert.ok(l, `PDF line starting with "${prefix}" not found`);
      return l;
    };
    const lineContaining = (text: string) => {
      const l = lines.find((x) => x.text.includes(text));
      assert.ok(l, `PDF line containing "${text}" not found`);
      return l;
    };

    const byStart = (startLine: number) => {
      const el = map.elements.find((e) => e.startLine === startLine);
      assert.ok(el, `no element starting at line ${startLine}`);
      return el;
    };
    const TOL = 3;

    // Paragraph and equation inside the first box, first paragraph after it.
    const cases: Array<{ line: number; first: string; last: string; kind: string }> = [
      { line: 13, first: "Theorem 1 (Mass", last: "normalizer for the boxed", kind: "paragraph" },
      { line: 20, first: "where the prototype", last: "the box frame.", kind: "paragraph" },
      { line: 24, first: "Omega paragraph", last: "column layout of this page.", kind: "paragraph" },
      { line: 28, first: "Theorem 2 (Second", last: "bounds across all prototypes.", kind: "paragraph" },
      { line: 32, first: "Sigma closing", last: "certificates for the readout.", kind: "paragraph" },
      { line: 36, first: "Final paragraph", last: "routing temperature and slot", kind: "paragraph" },
    ];
    for (const c of cases) {
      const el = byStart(c.line);
      assert.equal(el.kind, c.kind);
      assert.equal(el.geometrySource, "pdf-text", `line ${c.line} should be text-anchored`);
      assert.equal(el.rects.length, 1, `line ${c.line} should yield one rect`);
      const r = el.rects[0];
      const first = lineStarting(c.first);
      const last = lineContaining(c.last);
      assert.ok(Math.abs(r.yPt - first.y) <= TOL, `L${c.line} top ${r.yPt} vs ${first.y}`);
      assert.ok(
        Math.abs(r.yPt + r.heightPt - last.bottom) <= TOL,
        `L${c.line} bottom ${r.yPt + r.heightPt} vs ${last.bottom}`,
      );
    }

    // Equations sit between the surrounding text lines, not on top of them.
    const eq1 = byStart(14);
    const eq1Above = lineContaining("normalizer for the boxed");
    const eq1Below = lineStarting("where the prototype");
    assert.equal(eq1.kind, "equation");
    assert.equal(eq1.geometrySource, "pdf-text");
    assert.ok(eq1.rects[0].yPt >= eq1Above.bottom - 1, "equation starts below its lead-in text");
    assert.ok(
      eq1.rects[0].yPt + eq1.rects[0].heightPt <= eq1Below.y + 1,
      "equation ends above the text that follows",
    );
    assert.ok(eq1.rects[0].heightPt > 40, "two-line split equation keeps its full height");

    const eq2 = byStart(29);
    const eq2Line = lineContaining("x = y + z");
    assert.ok(Math.abs(eq2.rects[0].yPt - eq2Line.y) <= 6);

    // No two text-anchored elements may overlap vertically in the same column.
    const anchored = map.elements.filter((e) => e.geometrySource === "pdf-text");
    for (let i = 0; i < anchored.length; i++) {
      for (let j = i + 1; j < anchored.length; j++) {
        for (const a of anchored[i].rects) {
          for (const b of anchored[j].rects) {
            if (a.page !== b.page) continue;
            const w = Math.min(a.xPt + a.widthPt, b.xPt + b.widthPt) - Math.max(a.xPt, b.xPt);
            const h = Math.min(a.yPt + a.heightPt, b.yPt + b.heightPt) - Math.max(a.yPt, b.yPt);
            const runIn = anchored[i].kind === "heading" || anchored[j].kind === "heading";
            if (!runIn) assert.ok(!(w > 4 && h > 2), `${anchored[i].startLine} overlaps ${anchored[j].startLine}`);
          }
        }
      }
    }
  });
});

describe("Read Mode source-backed elements", () => {
  const run = (str: string, x: number, y: number, w: number) => ({
    str,
    xPt: x,
    yPt: y,
    widthPt: w,
    heightPt: 10,
    baselineY: y + 8,
    fontSize: 10,
    fontName: "f",
  });
  const layout: PageTextLayout = {
    page: 2,
    widthPt: 600,
    heightPt: 800,
    gutterX: 300,
    runs: [
      run("Hello", 60, 100, 40),
      run("world.", 104, 100, 40),
      run("Figure 1: A caption.", 60, 400, 150),
    ],
    paragraphs: [
      {
        id: "p2-1",
        page: 2,
        index: 0,
        column: 1,
        kind: "paragraph",
        bbox: { x: 60, y: 400, width: 150, height: 10 },
        lineRects: [{ x: 60, y: 400, width: 150, height: 10 }],
        text: "Figure 1: A caption.",
      },
    ],
  };
  const base = {
    file: "main.tex",
    fromOffset: 0,
    toOffset: 0,
    fingerprint: { firstLineHash: "a", lastLineHash: "b" },
    meta: {},
    geometrySource: "pdf-text" as const,
    confidence: 0.97,
  };
  const rect = (page: number, x: number, y: number, w: number, h: number) => ({
    page,
    xPt: x,
    yPt: y,
    widthPt: w,
    heightPt: h,
  });

  it("keeps source identity and takes text, column and caption from the PDF text layer", () => {
    const paragraph: SourceBackedElement = {
      ...base,
      id: "para-1",
      kind: "paragraph",
      startLine: 10,
      endLine: 12,
      rects: [rect(2, 58, 98, 100, 14)],
      bboxByPage: { 2: rect(2, 58, 98, 100, 14) },
    };
    const figure: SourceBackedElement = {
      ...base,
      id: "fig-1",
      kind: "figure",
      startLine: 20,
      endLine: 26,
      rects: [rect(2, 58, 300, 160, 90)],
      bboxByPage: { 2: rect(2, 58, 300, 160, 90) },
    };
    const spanning: SourceBackedElement = {
      ...base,
      id: "para-2",
      kind: "paragraph",
      startLine: 30,
      endLine: 40,
      rects: [rect(2, 58, 700, 200, 40), rect(3, 58, 40, 200, 40)],
      bboxByPage: { 2: rect(2, 58, 700, 200, 40), 3: rect(3, 58, 40, 200, 40) },
    };
    const out = buildReaderElementsFromSource([paragraph, figure, spanning], layout);

    const p = out.find((e) => e.id === "para-1")!;
    assert.equal(p.startLine, 10);
    assert.equal(p.text, "Hello world.");
    assert.equal(p.column, "left");
    assert.equal(p.ptRects.length, 1);

    const f = out.find((e) => e.id === "fig-1")!;
    assert.equal(f.caption, "Figure 1: A caption.");

    // Multi-page elements are split per page with unique ids and only that page's rects.
    const s = out.find((e) => e.id === "para-2#p2")!;
    assert.ok(s);
    assert.ok(s.rects.every((r) => r.page === 2));
    assert.deepEqual([...sourceElementPages([paragraph, spanning])].sort(), [2, 3]);
  });

  it("serves source elements only when the opened PDF is byte-identical to the SyncTeX build", async () => {
    process.env.PAPERPI_STATE_DIR = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-state-rd-"));
    process.env.PI_CODING_AGENT_DIR = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-agent-rd-"));
    tempDirs.push(process.env.PAPERPI_STATE_DIR, process.env.PI_CODING_AGENT_DIR);
    const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-rd-ws-"));
    tempDirs.push(ws);
    await fsp.writeFile(path.join(ws, "main.tex"), TCOLORBOX_DOC);
    const buildDir = path.join(ws, ".paperpi", "build");
    await fsp.mkdir(buildDir, { recursive: true });
    execFileSync(tectonicBin(), ["--synctex", "--keep-logs", "-o", buildDir, path.join(ws, "main.tex")], {
      cwd: ws,
      encoding: "utf8",
      timeout: 90_000,
    });
    const buildPdf = await fsp.readFile(path.join(buildDir, "main.pdf"));

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });
    const get = async (pdf: string) =>
      (await (await kernel.app.request(`/api/p/synctex-bridge/elements-for-pdf?pdf=${encodeURIComponent(pdf)}`)).json()) as {
        matched: boolean;
        reason?: string;
        map?: DocumentSemanticMap;
      };
    try {
      await fsp.writeFile(path.join(ws, "main.pdf"), buildPdf);
      const same = await get("main.pdf");
      assert.equal(same.matched, true);
      assert.ok((same.map?.elements.length ?? 0) > 5);

      await fsp.writeFile(path.join(ws, "main.pdf"), Buffer.concat([buildPdf, Buffer.from("\n%stale")]));
      const stale = await get("main.pdf");
      assert.equal(stale.matched, false);
      assert.equal(stale.reason, "pdf-differs-from-build");

      await fsp.writeFile(path.join(ws, "other.pdf"), buildPdf);
      const noSource = await get("other.pdf");
      assert.equal(noSource.matched, false);
      assert.equal(noSource.reason, "no-source");

      const bad = await kernel.app.request("/api/p/synctex-bridge/elements-for-pdf?pdf=..%2Fx.txt");
      assert.equal(bad.status, 400);
    } finally {
      await kernel.shutdown();
    }
  });
});
