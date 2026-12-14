import fs from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildReaderPageElements,
  type PageInkLike,
} from "../web/src/utils/pdfReaderElements.ts";
import {
  extractPageTextLayout,
  extractTextInRect,
  hitTestParagraph,
  mergeClientRectsToPagePt,
  type RawPdfTextItem,
} from "../web/src/utils/pdfTextLayout.ts";

const PAGE_W = 612;
const PAGE_H = 792;

function makeRun(
  str: string,
  x: number,
  baselineTopY: number,
  width: number,
  fontSize = 10,
): RawPdfTextItem {
  return {
    str,
    transform: [fontSize, 0, 0, fontSize, x, PAGE_H - baselineTopY],
    width,
    height: fontSize,
    fontName: "F1",
  };
}

describe("PDF Text Layout & Paragraph Extraction", () => {
  it("segments single-column headings and paragraphs by gap and indent, and de-hyphenates", () => {
    const items: RawPdfTextItem[] = [
      makeRun("1 Introduction", 72, 90, 120, 14),
      // Paragraph 1 (lines at 116, 130, 144)
      makeRun("We study sparse atten-", 90, 116, 210, 10),
      makeRun("tion routing across long", 72, 130, 230, 10),
      makeRun("documents in practice.", 72, 144, 140, 10),
      // Paragraph 2 via first-line indent + vertical gap
      makeRun("Our key insight is simple.", 90, 168, 215, 10),
      makeRun("It reduces memory traffic.", 72, 182, 225, 10),
    ];

    const layout = extractPageTextLayout(items, 1, PAGE_W, PAGE_H);
    assert.equal(layout.gutterX, null);
    assert.equal(layout.paragraphs.length, 3);

    assert.equal(layout.paragraphs[0].kind, "heading");
    assert.equal(layout.paragraphs[0].text, "1 Introduction");

    assert.equal(layout.paragraphs[1].kind, "paragraph");
    assert.equal(
      layout.paragraphs[1].text,
      "We study sparse attention routing across long documents in practice.",
    );

    assert.equal(layout.paragraphs[2].kind, "paragraph");
    assert.equal(
      layout.paragraphs[2].text,
      "Our key insight is simple. It reduces memory traffic.",
    );

    const hit = hitTestParagraph(layout.paragraphs, 120, 126);
    assert.equal(hit?.id, layout.paragraphs[1].id);
    assert.equal(hitTestParagraph(layout.paragraphs, 500, 500), null);
  });

  it("detects two-column central gutter and preserves top -> left -> right reading order", () => {
    const items: RawPdfTextItem[] = [
      // Full-width title spanning gutter
      makeRun("FlashAttention-2: Faster", 90, 72, 220, 16),
      makeRun("Attention with Parallelism", 315, 72, 210, 16),
      // Left column (x: 54..288) sharing exact baselines with right column (x: 324..558)
      makeRun("Left col line 1 starts here", 54, 140, 230, 10),
      makeRun("and continues cleanly on", 54, 154, 230, 10),
      makeRun("line 3 of the first para.", 54, 168, 170, 10),
      makeRun("Second left para begins", 72, 192, 212, 10),
      makeRun("with more experimental data", 54, 206, 230, 10),
      makeRun("measured on A100 GPUs.", 54, 220, 165, 10),
      // Right column (x: 324..558)
      makeRun("Right col line 1 starts", 324, 140, 230, 10),
      makeRun("independently from left", 324, 154, 230, 10),
      makeRun("column on same baseline.", 324, 168, 180, 10),
      makeRun("Second right para shows", 342, 192, 212, 10),
      makeRun("speedup over baselines", 324, 206, 230, 10),
      makeRun("in long-context setups.", 324, 220, 175, 10),
    ];

    const layout = extractPageTextLayout(items, 2, PAGE_W, PAGE_H);
    assert.ok(
      layout.gutterX !== null && layout.gutterX > 288 && layout.gutterX < 324,
      `Expected gutterX between 288 and 324, got ${layout.gutterX}`,
    );

    assert.equal(layout.paragraphs[0].column, 0);
    assert.equal(layout.paragraphs[0].kind, "heading");
    assert.match(layout.paragraphs[0].text, /FlashAttention-2/);

    const col1 = layout.paragraphs.filter((p) => p.column === 1);
    const col2 = layout.paragraphs.filter((p) => p.column === 2);
    assert.equal(col1.length, 2);
    assert.equal(col2.length, 2);
    assert.ok(!col1[0].text.includes("Right col"));
    assert.ok(!col2[0].text.includes("Left col"));

    // Reading order: column 0 -> column 1 -> column 2
    const cols = layout.paragraphs.map((p) => p.column);
    assert.deepEqual(cols, [0, 1, 1, 2, 2]);
  });

  it("excludes rotated arXiv margin watermarks and tiny running page numbers", () => {
    const items: RawPdfTextItem[] = [
      // Vertical 90-degree rotated arXiv watermark along left margin
      {
        str: "arXiv:2307.08691v1 [cs.LG] 17 Jul 2023",
        transform: [0, 9, -9, 0, 18, 400],
        width: 240,
        height: 9,
      },
      makeRun("Body text remains intact.", 72, 140, 180, 10),
      // Running page number at bottom margin
      makeRun("4", 300, 768, 8, 9),
    ];

    const layout = extractPageTextLayout(items, 4, PAGE_W, PAGE_H);
    assert.equal(layout.runs.some((r) => r.str.includes("arXiv")), false);
    assert.equal(layout.paragraphs.length, 1);
    assert.equal(layout.paragraphs[0].text, "Body text remains intact.");
  });

  it("extracts text inside a region rect and merges browser client rects cleanly", () => {
    const items: RawPdfTextItem[] = [
      makeRun("Left column alpha", 54, 140, 180, 10),
      makeRun("Left column beta", 54, 154, 180, 10),
      makeRun("Right column gamma", 324, 140, 180, 10),
    ];
    const layout = extractPageTextLayout(items, 1, PAGE_W, PAGE_H);

    const extracted = extractTextInRect(layout, {
      x: 48,
      y: 128,
      width: 200,
      height: 40,
    });
    assert.equal(extracted, "Left column alpha Left column beta");

    const merged = mergeClientRectsToPagePt(
      [
        { left: 200, top: 200, width: 60, height: 15 },
        { left: 263, top: 201, width: 55, height: 14 },
        { left: 200, top: 224, width: 90, height: 15 },
      ],
      { left: 100, top: 50 },
      1.5,
      PAGE_W,
      PAGE_H,
    );
    assert.equal(merged.length, 2);
    assert.ok(Math.abs(merged[0].x - 100 / 1.5) < 0.01);
    assert.ok(merged[0].width > 70);
  });

  it("strips conference review margin line numbers and top submission stamp", () => {
    const items: RawPdfTextItem[] = [
      // Running submission stamp at top of page
      makeRun(
        "ICCV 2025 Submission #4819. CONFIDENTIAL REVIEW COPY. DO NOT DISTRIBUTE.",
        130,
        46,
        350,
        8.0,
      ),
      // Left and right margin review line numbers
      makeRun("000", 22.5, 140, 11.7, 6.5),
      makeRun("001", 22.5, 152, 11.7, 6.5),
      makeRun("002", 22.5, 164, 11.7, 6.5),
      makeRun("054", 569.3, 140, 11.7, 6.5),
      makeRun("055", 569.3, 152, 11.7, 6.5),
      // Tiny chart tick numbers that should not drag down median body font size
      makeRun("14", 90, 220, 10, 6.0),
      makeRun("31", 130, 220, 10, 6.0),
      makeRun("100", 170, 220, 14, 6.0),
      // Real two-column body text (6+ runs per column so gutter detection activates)
      makeRun("1 Introduction", 54, 120, 110, 12),
      makeRun("Interactive reasoning over long videos relies on efficient memory.", 54, 140, 228, 10),
      makeRun("Without compression, context grows rapidly across frames.", 54, 152, 228, 10),
      makeRun("Our method preserves key statistics cleanly.", 54, 164, 210, 10),
      makeRun("Partition mass conservation avoids cumulative drift.", 54, 176, 224, 10),
      makeRun("Variance compensation retains downstream discrimination.", 54, 188, 224, 10),
      makeRun("All computations execute online in a single pass.", 54, 200, 220, 10),
      makeRun("Further evaluation confirms robustness across backbones.", 324, 140, 228, 10),
      makeRun("Latency remains bounded under streaming workloads.", 324, 152, 228, 10),
      makeRun("Matched-memory baselines fall behind across suites.", 324, 164, 228, 10),
      makeRun("Transfer onto frozen encoders stays consistently strong.", 324, 176, 228, 10),
      makeRun("Fused Triton kernels further accelerate retrieval.", 324, 188, 228, 10),
      makeRun("Code and configs will be released publicly.", 324, 200, 200, 10),
    ];

    const layout = extractPageTextLayout(items, 1, PAGE_W, PAGE_H);
    const joined = layout.paragraphs.map((p) => p.text).join("\n");
    assert.ok(!joined.includes("CONFIDENTIAL REVIEW COPY"));
    assert.ok(!layout.paragraphs.some((p) => /^(?:000|001|002|054|055)$/.test(p.text.trim())));

    const bodyPara = layout.paragraphs.find((p) =>
      p.text.includes("Interactive reasoning"),
    );
    assert.ok(bodyPara);
    assert.equal(bodyPara.kind, "paragraph");
    assert.ok(bodyPara.text.includes("preserves key statistics"));
  });
});

describe("buildReaderPageElements", () => {
  it("groups graphics+caption figures, rule tables, equations, abstract, lists, and paragraphs", () => {
    const items: RawPdfTextItem[] = [
      // Subplot label + chart ticks inside graphic bounds
      makeRun("(a) Accuracy Pareto", 64, 110, 110, 8),
      makeRun("56", 62, 180, 12, 6.5),
      makeRun("68", 62, 130, 12, 6.5),
      makeRun("14 MiB", 180, 232, 32, 6.5),
      // Spanning Figure 1 caption right below graphics
      makeRun(
        "Figure 1. ACQ achieves higher accuracy at bounded memory across all regimes.",
        54,
        252,
        490,
        9,
      ),
      // Left column Abstract + prose
      makeRun("Abstract", 130, 286, 56, 11),
      makeRun("Caching KV states enables zero-shot video understanding.", 54, 306, 230, 10),
      makeRun("We propose partition mass conservation to prevent drift.", 54, 319, 230, 10),
      // Left column equation
      makeRun("L_total = L_cls + \\lambda L_reg  (1)", 82, 355, 175, 10),
      // Left column bullet list
      makeRun("• Bounded memory with zero trained weights.", 60, 392, 220, 10),
      makeRun("• Linear-time update compatible with streaming.", 60, 405, 220, 10),
      // Right column Table 1 (caption above horizontal rules)
      makeRun("Table 1. Quantitative ablation results on LongVideoBench.", 324, 286, 230, 9),
      makeRun("Method", 330, 310, 50, 9),
      makeRun("Score", 490, 310, 40, 9),
      makeRun("Baseline", 330, 328, 55, 9),
      makeRun("58.4", 492, 328, 30, 9),
      makeRun("ACQ (Ours)", 330, 344, 65, 9),
      makeRun("63.3", 492, 344, 30, 9),
      // Right column section heading + prose
      makeRun("1 Introduction", 324, 386, 110, 12),
      makeRun("Transformers store large key-value caches for long videos.", 324, 408, 228, 10),
      makeRun("Existing eviction heuristics ignore Voronoi multiplicity bias.", 324, 421, 228, 10),
    ];

    const ink: PageInkLike = {
      graphics: [
        { xPt: 58, yPt: 118, widthPt: 220, heightPt: 112 },
        { xPt: 310, yPt: 118, widthPt: 220, heightPt: 112 },
      ],
      horizontalRules: [
        { xPt: 324, yPt: 298, widthPt: 230, heightPt: 1 },
        { xPt: 324, yPt: 316, widthPt: 230, heightPt: 0.7 },
        { xPt: 324, yPt: 354, widthPt: 230, heightPt: 1 },
      ],
    };

    const layout = extractPageTextLayout(items, 1, PAGE_W, PAGE_H);
    const elements = buildReaderPageElements(layout, ink);
    const kinds = new Set(elements.map((e) => e.kind));

    assert.ok(kinds.has("figure"));
    assert.ok(kinds.has("table"));
    assert.ok(kinds.has("equation"));
    assert.ok(kinds.has("abstract"));
    assert.ok(kinds.has("list"));
    assert.ok(kinds.has("heading"));
    assert.ok(kinds.has("paragraph"));

    // Chart ticks absorbed cleanly inside Figure 1 instead of becoming extra elements
    assert.ok(
      !elements.some((e) => e.kind === "paragraph" && /^(?:56|68|14 MiB)$/.test(e.text)),
    );

    const fig = elements.find((e) => e.kind === "figure");
    assert.ok(fig);
    assert.equal(fig.meta.title, "Figure 1");
    assert.ok(fig.text.startsWith("Figure 1."));
    assert.ok(fig.bboxByPage[1].yPt <= 118);
    assert.ok(fig.bboxByPage[1].yPt + fig.bboxByPage[1].heightPt >= 252);

    const tab = elements.find((e) => e.kind === "table");
    assert.ok(tab);
    assert.equal(tab.meta.title, "Table 1");
    assert.equal(tab.meta.hasTabular, true);
    assert.ok(tab.text.includes("ACQ (Ours)"));

    const eq = elements.find((e) => e.kind === "equation");
    assert.ok(eq);
    assert.equal(eq.meta.title, "Eq. (1)");
  });

  const samplePdf =
    "/Users/lee/Downloads/PMem_Long_Video/paper_iccv_pmem/.paperpi/build/main.pdf";
  if (fs.existsSync(samplePdf)) {
    it("strips margin line numbers and builds structured elements from real ICCV PDF fixture", async () => {
      const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const data = new Uint8Array(fs.readFileSync(samplePdf));
      const doc = await pdfjsLib.getDocument({ data, verbosity: 0 }).promise;
      const page1 = await doc.getPage(1);
      const vp1 = page1.getViewport({ scale: 1 });
      const tc1 = await page1.getTextContent();
      const layout1 = extractPageTextLayout(
        tc1.items as RawPdfTextItem[],
        1,
        vp1.width,
        vp1.height,
      );
      const elements1 = buildReaderPageElements(layout1);

      const page2 = await doc.getPage(2);
      const vp2 = page2.getViewport({ scale: 1 });
      const tc2 = await page2.getTextContent();
      const layout2 = extractPageTextLayout(
        tc2.items as RawPdfTextItem[],
        2,
        vp2.width,
        vp2.height,
      );
      const elements2 = buildReaderPageElements(layout2);

      const fig = elements1.find((e) => e.kind === "figure");
      assert.ok(fig, "expected Figure 1 element on page 1");
      assert.equal(fig.meta.title, "Figure 1");
      const abs = elements1.find((e) => e.kind === "abstract");
      assert.ok(abs && abs.text.includes("Caching"), "expected Abstract paired with body");
      assert.ok(!elements1.some((e) => e.text.includes("CONFIDENTIAL REVIEW COPY")));
      assert.ok(!elements1.some((e) => /^(?:000|054)$/.test(e.text.trim())));
      assert.ok(!elements1.some((e) => e.text.trim() === "1"));
      assert.ok(!elements2.some((e) => /^(?:108|162)$/.test(e.text.trim())));
      assert.ok(layout2.paragraphs.length < 60, `got ${layout2.paragraphs.length} on page 2`);
      await doc.destroy();
    });
  }
});
