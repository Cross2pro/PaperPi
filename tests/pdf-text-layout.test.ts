import { describe, it } from "node:test";
import assert from "node:assert/strict";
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
});
