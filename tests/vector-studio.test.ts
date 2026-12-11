import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  extractSvgLayers,
  replaceSvgElementById,
  svgToVectorPdf,
} from "../plugins/vector-studio/converter.ts";
import { VECTOR_TEMPLATES } from "../plugins/vector-studio/templates.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Vector Studio SVG manipulation & pure-vector PDF export", () => {
  it("extracts semantic SVG layers and surgically replaces a single node by ID", () => {
    const svg = VECTOR_TEMPLATES[0].svg;
    const layers = extractSvgLayers(svg);
    assert.ok(layers.some((l) => l.id === "routing-gate"));
    assert.ok(layers.some((l) => l.id === "sparse-kernel"));

    const replacement = `<g id="routing-gate" data-label="Updated Gate">
      <rect x="214" y="202" width="160" height="84" rx="8" fill="#EEF3F9" stroke="#2B4C7E" stroke-width="2"/>
      <text x="294" y="246" text-anchor="middle" font-size="13" fill="#2B4C7E">Adaptive Top-K</text>
    </g>`;
    const { updated, replaced } = replaceSvgElementById(svg, "routing-gate", replacement);
    assert.equal(replaced, true);
    assert.ok(updated.includes("Adaptive Top-K"));
    assert.ok(updated.includes("SparseRoute Kernel"), "Sibling layers must remain untouched");
    assert.ok(!updated.includes("Query-Block Affinity"));
  });

  it("exports pure-vector SVG to valid PDF and compiles cleanly inside LaTeX via Tectonic", async () => {
    const svg = VECTOR_TEMPLATES[0].svg;
    const { pdfBytes, widthPt, heightPt } = await svgToVectorPdf(svg);
    assert.equal(widthPt, 760);
    assert.equal(heightPt, 360);
    assert.equal(Buffer.from(pdfBytes.subarray(0, 5)).toString("utf8"), "%PDF-");
    assert.ok(pdfBytes.byteLength > 1000);

    // Verify the exported vector PDF embeds seamlessly into LaTeX via \includegraphics + Tectonic
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-vec-tex-"));
    tempDirs.push(dir);
    await fsp.mkdir(path.join(dir, "figures"), { recursive: true });
    await fsp.writeFile(path.join(dir, "figures", "arch.pdf"), pdfBytes);
    await fsp.writeFile(
      path.join(dir, "doc.tex"),
      `\\documentclass{article}
\\usepackage{graphicx}
\\begin{document}
\\begin{figure}[t]
\\centering
\\includegraphics[width=\\linewidth]{figures/arch.pdf}
\\caption{Vector diagram test.}
\\end{figure}
\\end{document}
`,
      "utf8",
    );

    const tectonicBin = fs.existsSync("/opt/homebrew/bin/tectonic")
      ? "/opt/homebrew/bin/tectonic"
      : "tectonic";
    execFileSync(tectonicBin, [path.join(dir, "doc.tex")], {
      cwd: dir,
      encoding: "utf8",
      timeout: 60_000,
    });
    const compiledPdf = await fsp.readFile(path.join(dir, "doc.pdf"));
    assert.equal(compiledPdf.subarray(0, 5).toString("utf8"), "%PDF-");
  });
});
