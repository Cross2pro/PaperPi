import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  locatePdfTextInLatex,
  parseLatexSemanticBlocks,
  relocateSemanticRange,
} from "../sdk/latex-semantics.ts";

describe("Isomorphic LaTeX Semantic Parser & Drift Relocator", () => {
  it("parses preamble, headings+labels, paragraphs, equations, figures, tables, lists, and comments accurately", () => {
    const tex = [
      "\\documentclass[10pt,twocolumn]{article}",
      "\\usepackage{amsmath,booktabs,graphicx}",
      "\\title{Test Paper}",
      "\\begin{document}",
      "\\maketitle",
      "",
      "\\begin{abstract}",
      "We propose a sparse routing kernel.",
      "\\end{abstract}",
      "",
      "\\section{Introduction}",
      "\\label{sec:intro}",
      "",
      "% A commented line should not start a paragraph",
      "First paragraph with 50\\% accuracy % trailing comment",
      "continues across two lines.",
      "",
      "\\begin{comment}",
      "Ignored block comment \\section{Fake}",
      "\\end{comment}",
      "",
      "Context leading into equation:",
      "\\begin{equation}",
      "\\label{eq:attn}",
      "y = \\operatorname{softmax}(QK^\\top) V",
      "\\end{equation}",
      "",
      "\\[",
      "E = mc^2",
      "\\]",
      "",
      "\\begin{figure*}[t]",
      "\\centering",
      "\\includegraphics[width=0.9\\linewidth]{figures/arch.pdf}",
      "\\caption{System \\textbf{Architecture} Overview.}",
      "\\label{fig:arch}",
      "\\end{figure*}",
      "",
      "\\begin{table}[t]",
      "\\caption{Benchmark Results}",
      "\\label{tab:results}",
      "\\begin{tabular}{lr}",
      "\\toprule",
      "Model & Score \\\\",
      "\\midrule",
      "Ours & 98.5 \\\\",
      "\\bottomrule",
      "\\end{tabular}",
      "\\end{table}",
      "",
      "\\begin{itemize}",
      "\\item First item",
      "\\item Second item",
      "\\end{itemize}",
      "",
      "\\end{document}",
    ].join("\n");

    const blocks = parseLatexSemanticBlocks(tex, "main.tex");
    assert.deepEqual(
      blocks.map((b) => [b.kind, b.startLine, b.endLine]),
      [
        ["abstract", 7, 9],
        ["heading", 11, 12],
        ["paragraph", 15, 16],
        ["paragraph", 22, 22],
        ["equation", 23, 26],
        ["equation", 28, 30],
        ["figure", 32, 37],
        ["table", 39, 49],
        ["list", 51, 54],
      ],
    );

    const heading = blocks[1];
    assert.equal(heading.fingerprint.label, "sec:intro");
    assert.equal(heading.meta.title, "Introduction");

    const para = blocks[2];
    assert.equal(tex.slice(para.fromOffset, para.toOffset).includes("50\\% accuracy"), true);

    const eq = blocks[4];
    assert.equal(eq.fingerprint.label, "eq:attn");

    const fig = blocks[6];
    assert.equal(fig.meta.envName, "figure*");
    assert.deepEqual(fig.meta.graphicsPaths, ["figures/arch.pdf"]);
    assert.equal(fig.meta.title, "System Architecture Overview.");
    assert.equal(fig.fingerprint.label, "fig:arch");

    const tbl = blocks[7];
    assert.equal(tbl.meta.hasTabular, true);
    assert.equal(tbl.fingerprint.label, "tab:results");
  });

  it("relocates semantic blocks after unsaved line insertions above target", () => {
    const original = [
      "\\section{Method}",
      "\\label{sec:method}",
      "",
      "Baseline description paragraph.",
      "",
      "\\begin{equation}",
      "\\label{eq:score}",
      "s = q^\\top k",
      "\\end{equation}",
      "",
      "\\begin{table}[t]",
      "\\caption{Complexity}",
      "\\label{tab:complexity}",
      "\\begin{tabular}{ll}",
      "A & B \\\\",
      "\\end{tabular}",
      "\\end{table}",
    ].join("\n");

    const blocks = parseLatexSemanticBlocks(original, "sections/method.tex");
    const paraBlock = blocks.find((b) => b.kind === "paragraph")!;
    const eqBlock = blocks.find((b) => b.kind === "equation")!;
    const tableBlock = blocks.find((b) => b.kind === "table")!;

    // Exact match without drift
    const exact = relocateSemanticRange(original, {
      file: "sections/method.tex",
      startLine: tableBlock.startLine,
      endLine: tableBlock.endLine,
      kind: tableBlock.kind,
      fingerprint: tableBlock.fingerprint,
    });
    assert.equal(exact.drifted, false);
    assert.equal(exact.startLine, tableBlock.startLine);
    assert.equal(exact.endLine, tableBlock.endLine);

    // Insert 5 lines at top without saving/recompiling
    const edited = "\n\n% Added draft note\n% Line 4\n\n" + original;

    const movedTable = relocateSemanticRange(edited, {
      file: "sections/method.tex",
      startLine: tableBlock.startLine,
      endLine: tableBlock.endLine,
      kind: tableBlock.kind,
      fingerprint: tableBlock.fingerprint,
    });
    assert.equal(movedTable.drifted, true);
    assert.equal(movedTable.startLine, tableBlock.startLine + 5);
    assert.equal(movedTable.endLine, tableBlock.endLine + 5);
    assert.ok(
      edited
        .slice(movedTable.fromOffset, movedTable.toOffset)
        .startsWith("\\begin{table}[t]"),
    );
    assert.ok(
      edited
        .slice(movedTable.fromOffset, movedTable.toOffset)
        .endsWith("\\end{table}"),
    );

    const movedEq = relocateSemanticRange(edited, {
      file: "sections/method.tex",
      startLine: eqBlock.startLine,
      endLine: eqBlock.endLine,
      kind: eqBlock.kind,
      fingerprint: eqBlock.fingerprint,
    });
    assert.equal(movedEq.drifted, true);
    assert.equal(movedEq.startLine, eqBlock.startLine + 5);
    assert.equal(movedEq.endLine, eqBlock.endLine + 5);

    const movedPara = relocateSemanticRange(edited, {
      file: "sections/method.tex",
      startLine: paraBlock.startLine,
      endLine: paraBlock.endLine,
      kind: paraBlock.kind,
      fingerprint: paraBlock.fingerprint,
    });
    assert.equal(movedPara.drifted, true);
    assert.equal(movedPara.startLine, paraBlock.startLine + 5);
    assert.equal(movedPara.endLine, paraBlock.endLine + 5);
  });

  it("locates arbitrary PDF text selections to exact LaTeX character ranges across inline markup, hyphenation, CJK, and multiple paragraphs", () => {
    const tex = [
      "\\section{Method Overview}",
      "The first sentence introduces our problem setting cleanly.",
      "We propose a \\emph{sparse routing kernel}~\\cite{vaswani2017attention}",
      "that achieves \\textbf{42\\% speedup} % inline comment",
      "on long sequences with e\\mbox{}fficient attention.",
      "",
      "第二段展示了该方法在复杂学术排版场景下的精确路由能力，能够稳定跨越换行匹配。",
      "Additionally, multi-paragraph selection ends on this closing sentence.",
    ].join("\n");

    // 1. Single sentence inside multi-line paragraph with \emph, \cite, \textbf, %, and wrapped word
    const partial = locatePdfTextInLatex(
      tex,
      "We propose a sparse routing kernel [1] that achieves 42% speedup.",
      { file: "sections/method.tex", windowStartLine: 2, windowEndLine: 5 },
    );
    assert.ok(partial);
    const slicePartial = tex.slice(partial.fromOffset, partial.toOffset);
    assert.equal(partial.startLine, 3);
    assert.equal(partial.endLine, 4);
    assert.ok(slicePartial.startsWith("We propose a \\emph{sparse routing kernel}"));
    assert.ok(slicePartial.endsWith("\\textbf{42\\% speedup}"));
    // Whole paragraph must NOT be selected when only a sentence was dragged
    assert.equal(slicePartial.includes("first sentence introduces"), false);

    // 2. Tight selection of \emph{...} expands cleanly to preserve balanced LaTeX macro
    const emphOnly = locatePdfTextInLatex(tex, "sparse routing kernel", {
      file: "sections/method.tex",
    });
    assert.ok(emphOnly);
    assert.equal(
      tex.slice(emphOnly.fromOffset, emphOnly.toOffset),
      "\\emph{sparse routing kernel}",
    );

    // 3. Hyphenated wrapped English word + PDF ligature normalization
    const wrapped = locatePdfTextInLatex(tex, "on long sequences with eﬃcient atten- tion.", {
      file: "sections/method.tex",
    });
    assert.ok(wrapped);
    assert.equal(
      tex.slice(wrapped.fromOffset, wrapped.toOffset),
      "on long sequences with e\\mbox{}fficient attention.",
    );

    // 4. CJK prose substring
    const cjk = locatePdfTextInLatex(tex, "复杂学术排版场景下的精确路由能力", {
      file: "sections/method.tex",
    });
    assert.ok(cjk);
    assert.equal(cjk.startLine, 7);
    assert.equal(cjk.endLine, 7);
    assert.equal(
      tex.slice(cjk.fromOffset, cjk.toOffset),
      "复杂学术排版场景下的精确路由能力",
    );

    // 5. Cross-paragraph manual drag spanning lines 5..8
    const crossPara = locatePdfTextInLatex(
      tex,
      "with efficient attention. 第二段展示了该方法在复杂学术排版场景下的精确路由能力，能够稳定跨越换行匹配。 Additionally, multi-paragraph selection ends on this closing sentence.",
      { file: "sections/method.tex", windowStartLine: 2, windowEndLine: 8 },
    );
    assert.ok(crossPara);
    assert.equal(crossPara.startLine, 5);
    assert.equal(crossPara.endLine, 8);
    assert.ok(
      tex
        .slice(crossPara.fromOffset, crossPara.toOffset)
        .endsWith("closing sentence."),
    );

    // 6. Missing text inside windowed range returns null cleanly
    const missed = locatePdfTextInLatex(
      tex,
      "nonexistent quantum entanglement theorem",
      { file: "sections/method.tex", windowStartLine: 2, windowEndLine: 5 },
    );
    assert.equal(missed, null);
  });

  it("parses ICCV/CVPR twocolumn teaser blocks with captionof{figure}, skips wrapper directives, and locates text inside captionof", () => {
    const tex = [
      "\\documentclass[10pt,twocolumn]{article}",
      "\\title{Partition Mass Conservation}",
      "\\begin{document}",
      "\\twocolumn[{",
      "\\renewcommand\\twocolumn[1][]{#1}%",
      "\\maketitle",
      "\\begin{center}",
      "  \\centering",
      "  \\captionsetup{hypcap=false}",
      "  \\includegraphics[width=\\textwidth]{figures/fig0_iccv_teaser.pdf}",
      "  \\captionof{figure}{\\textbf{ACQ (Asymmetric Cumulant Quadrature)} beats CompKV by $7.2\\text{--}17.1\\%$ ($p<10^{-4}$).}",
      "  \\label{fig:teaser}",
      "\\end{center}",
      "}]",
      "",
      "\\begin{center}",
      "Plain centered epigraph text remains a paragraph.",
      "\\end{center}",
      "",
      "\\begin{center}",
      "\\captionof{table}{Centered summary table.}",
      "\\begin{tabular}{lr}",
      "A & 1 \\\\",
      "\\end{tabular}",
      "\\end{center}",
      "",
      "\\begin{abstract}",
      "Caching KV states enables bounded memory.",
      "\\end{abstract}",
      "\\end{document}",
    ].join("\n");

    const blocks = parseLatexSemanticBlocks(tex, "main.tex");
    assert.deepEqual(
      blocks.map((b) => [b.kind, b.startLine, b.endLine]),
      [
        ["figure", 7, 13],
        ["paragraph", 17, 17],
        ["table", 20, 25],
        ["abstract", 27, 29],
      ],
    );

    const teaser = blocks[0];
    assert.equal(teaser.meta.envName, "center");
    assert.deepEqual(teaser.meta.graphicsPaths, ["figures/fig0_iccv_teaser.pdf"]);
    assert.equal(teaser.fingerprint.label, "fig:teaser");
    assert.ok(teaser.meta.title?.startsWith("ACQ (Asymmetric Cumulant Quadrature)"));
    assert.equal(teaser.meta.macroWrapperEndLine, 14);
    assert.equal(teaser.meta.hasPrecedingMaketitle, true);

    const tbl = blocks[2];
    assert.equal(tbl.meta.title, "Centered summary table.");
    assert.equal(tbl.meta.hasTabular, true);

    // Selecting text inside \captionof{figure}{...} ignores {figure} and \captionsetup{hypcap=false}
    const loc = locatePdfTextInLatex(
      tex,
      "ACQ (Asymmetric Cumulant Quadrature) beats CompKV",
      { file: "main.tex", windowStartLine: 7, windowEndLine: 13 },
    );
    assert.ok(loc);
    assert.equal(loc.startLine, 11);
    assert.equal(loc.endLine, 11);
    assert.ok(
      tex.slice(loc.fromOffset, loc.toOffset).includes("Asymmetric Cumulant Quadrature"),
    );
  });
});
