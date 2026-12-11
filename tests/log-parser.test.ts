import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseLatexLog } from "../plugins/tectonic-compiler/log-parser.ts";

describe("LaTeX / Tectonic log parser", () => {
  it("parses classic TeX errors with file context and l.<line>", () => {
    const log = `
(./sections/01-intro.tex
! Undefined control sequence.
l.28 \\badcommand
                 {foo}
)
LaTeX Warning: Citation \`missing2026' on page 1 undefined on input line 14.
`;
    const diags = parseLatexLog(log);
    assert.equal(diags.length, 2);
    assert.equal(diags[0].severity, "error");
    assert.equal(diags[0].file, "sections/01-intro.tex");
    assert.equal(diags[0].line, 28);
    assert.match(diags[0].message, /Undefined control sequence/);

    assert.equal(diags[1].severity, "warning");
    assert.equal(diags[1].line, 14);
  });

  it("parses Tectonic missing .sty package errors", () => {
    const log = `error: main.tex:4: LaTeX Error: File \`nonexistentpkg.sty' not found.`;
    const diags = parseLatexLog(log);
    assert.equal(diags.length, 1);
    assert.equal(diags[0].severity, "error");
    assert.equal(diags[0].file, "main.tex");
    assert.equal(diags[0].line, 4);
  });
});
