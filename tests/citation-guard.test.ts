import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  auditWorkspaceCitations,
  checkRewriteSafety,
  extractCitations,
} from "../plugins/citation-guard/guard.ts";

describe("Citation Guard", () => {
  it("extracts multi-key and optional-arg LaTeX citations", () => {
    const keys = extractCitations(
      `Transformers~\\cite{vaswani2017attention, dao2023flashattention2} and \\citep[Sec.~2]{liu2024ringattention}.`,
    );
    assert.deepEqual(keys, [
      "dao2023flashattention2",
      "liu2024ringattention",
      "vaswani2017attention",
    ]);
  });

  it("passes when all citations, refs, labels, and equations are preserved", () => {
    const orig =
      "Standard Transformers \\cite{vaswani2017attention, dao2023flashattention2} take $O(n^2)$ time as in Eq.~\\ref{eq:attn}.";
    const revised =
      "Standard Transformers \\cite{vaswani2017attention, dao2023flashattention2} incur $O(n \\log n)$ complexity per Eq.~\\ref{eq:attn}.";
    const report = checkRewriteSafety(orig, revised);
    assert.equal(report.ok, true);
    assert.equal(report.missingCitations.length, 0);
    assert.equal(report.equationsPreserved, true);
    assert.match(report.summary, /2 \\cite preserved & 1 equation preserved/);
  });

  it("flags dropped citations or dropped math expressions", () => {
    const orig =
      "See \\cite{vaswani2017attention} and \\label{eq:one} with $O(n^2)$.";
    const broken = "See prior work without citation or math.";
    const report = checkRewriteSafety(orig, broken);
    assert.equal(report.ok, false);
    assert.deepEqual(report.missingCitations, ["vaswani2017attention"]);
    assert.deepEqual(report.missingLabels, ["eq:one"]);
    assert.equal(report.equationsPreserved, false);
  });

  it("audits workspace citations against BibTeX entries", () => {
    const audit = auditWorkspaceCitations(
      [
        {
          file: "sections/01-intro.tex",
          content: "We build on \\cite{vaswani2017attention,missing2026key}.\n% \\cite{ignored_comment}",
        },
      ],
      `@inproceedings{vaswani2017attention, title={Attention} }\n@article{unused2024, title={Unused} }`,
    );
    assert.equal(audit.ok, false);
    assert.deepEqual(audit.missingInBib, [
      { key: "missing2026key", file: "sections/01-intro.tex", line: 1 },
    ]);
    assert.deepEqual(audit.unusedInBib, ["unused2024"]);
  });
});
