import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseLatexFileOutline } from "../web/src/utils/latexOutline.ts";

describe("Single-file LaTeX Outline Parser", () => {
  it("parses balanced braces, texorpdfstring, optional args, comments, abstract, and paragraphs within a single file", () => {
    const tex = [
      "% \\section{Commented Out Heading}",
      "\\begin{abstract}",
      "Summary.",
      "\\end{abstract}",
      "\\input{sections/other_file}",
      "\\section[Intro]{Introduction to \\textbf{PMem} and $\\alpha$} \\label{sec:intro}",
      "\\paragraph{Contributions.} We prove things.",
      "\\subsection{Mass Conservation} \\label{sec:mass}",
      "\\subsubsection{First-Order Compensation (\\texorpdfstring{$+\\ln m_p$}{+ln m_p})}",
      "\\begin{comment}",
      "\\section{Inside Comment Env}",
      "\\end{comment}",
      "\\appendix",
      "\\section*{Acknowledgements}",
    ].join("\n");

    const single = parseLatexFileOutline(tex, "main.tex", {
      includeInputs: false,
      includeParagraphs: true,
    });

    assert.equal(single.every((item) => item.file === "main.tex"), true);
    assert.ok(!single.some((i) => i.title.includes("Commented Out")));
    assert.ok(!single.some((i) => i.title.includes("Inside Comment")));
    assert.ok(!single.some((i) => i.kind === "input"));

    assert.deepEqual(
      single.map((i) => ({ kind: i.kind, title: i.title, line: i.line })),
      [
        { kind: "abstract", title: "Abstract", line: 2 },
        { kind: "section", title: "Introduction to PMem and $\\alpha$", line: 6 },
        { kind: "paragraph", title: "Contributions.", line: 7 },
        { kind: "subsection", title: "Mass Conservation", line: 8 },
        { kind: "subsubsection", title: "First-Order Compensation (+ln m_p)", line: 9 },
        { kind: "appendix", title: "Appendix", line: 13 },
        { kind: "section", title: "Acknowledgements", line: 14 },
      ],
    );
    assert.equal(single[1].label, "sec:intro");
  });

  it("extracts full single-file outline cleanly from paper_iccv_pmem/main.tex when present", () => {
    const realMain = "/Users/lee/Downloads/PMem_Long_Video/paper_iccv_pmem/main.tex";
    if (!fs.existsSync(realMain)) return;
    const text = fs.readFileSync(realMain, "utf8");
    const items = parseLatexFileOutline(text, "main.tex", {
      includeInputs: false,
      includeParagraphs: true,
    });

    assert.ok(items.some((i) => i.kind === "abstract"));
    assert.ok(items.some((i) => i.kind === "section" && i.title === "Introduction"));
    assert.ok(items.some((i) => i.kind === "section" && i.title === "Methodology"));
    assert.ok(items.some((i) => i.kind === "section" && i.title === "Experiments"));
    assert.ok(items.some((i) => i.kind === "section" && i.title === "Conclusion"));
    assert.ok(
      items.some(
        (i) =>
          i.kind === "subsubsection" &&
          i.title.includes("First-Order Mass Compensation (+ln m_p)"),
      ),
    );
    assert.ok(items.every((i) => i.file === "main.tex"));
  });
});
