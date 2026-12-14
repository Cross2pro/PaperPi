export interface PtRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RawPdfTextItem {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  fontName?: string;
  hasEOL?: boolean;
}

export interface NormalizedTextRun {
  str: string;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
  baselineY: number;
  fontSize: number;
  fontName: string;
}

export interface PdfParagraph {
  id: string;
  page: number;
  index: number;
  column: 0 | 1 | 2;
  kind: "heading" | "paragraph";
  bbox: PtRect;
  lineRects: PtRect[];
  text: string;
}

export interface PageTextLayout {
  page: number;
  widthPt: number;
  heightPt: number;
  gutterX: number | null;
  runs: NormalizedTextRun[];
  paragraphs: PdfParagraph[];
}

type Mat6 = [number, number, number, number, number, number];

function mulMat6(m1: ReadonlyArray<number>, m2: ReadonlyArray<number>): Mat6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function isCjkChar(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

function median(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(values: number[], p: number, fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * p)),
  );
  return sorted[idx];
}

function unionPtRects(rects: PtRect[]): PtRect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function joinRunsText(runs: NormalizedTextRun[]): string {
  let out = "";
  let prev: NormalizedTextRun | null = null;
  for (const r of runs) {
    const piece = r.str;
    if (!piece) continue;
    if (!prev) {
      out = piece.replace(/^\s+/, "");
      prev = r;
      continue;
    }
    const gap = r.xPt - (prev.xPt + prev.widthPt);
    const fs = Math.max(prev.fontSize, r.fontSize, 6);
    const prevLast = out.slice(-1);
    const currFirst = piece[0];
    const hasSpaceBoundary = /\s/.test(prevLast) || /\s/.test(currFirst);
    const cjkBoundary = isCjkChar(prevLast) && isCjkChar(currFirst);

    if (!hasSpaceBoundary && !cjkBoundary && gap > fs * 0.12) {
      out += " " + piece;
    } else if (hasSpaceBoundary && /\s/.test(prevLast) && /\s/.test(currFirst)) {
      out += piece.replace(/^\s+/, "");
    } else {
      out += piece;
    }
    prev = r;
  }
  return out.replace(/\s+/g, " ").trim();
}

function joinParagraphLines(lines: Array<{ text: string }>): string {
  let acc = "";
  for (const line of lines) {
    const t = line.text.trim();
    if (!t) continue;
    if (!acc) {
      acc = t;
      continue;
    }
    // De-hyphenate wrapped English words (e.g. "atten-" + "tion" -> "attention")
    if (/[a-zA-Z]-$/.test(acc) && !/--$/.test(acc) && /^[a-z]/.test(t)) {
      acc = acc.slice(0, -1) + t;
      continue;
    }
    const prevLast = acc.slice(-1);
    const currFirst = t[0];
    if (isCjkChar(prevLast) && isCjkChar(currFirst)) {
      acc += t;
    } else {
      acc += " " + t;
    }
  }
  return acc.trim();
}

export interface LineFragment {
  x: number;
  y: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  baselineY: number;
  fontSize: number;
  column: 0 | 1 | 2;
  text: string;
}

function detectTwoColumnGutter(
  runs: NormalizedTextRun[],
  pageWidthPt: number,
  pageHeightPt: number,
): number | null {
  const bodyRuns = runs.filter(
    (r) =>
      r.yPt >= pageHeightPt * 0.08 &&
      r.yPt <= pageHeightPt * 0.92 &&
      r.widthPt < pageWidthPt * 0.65,
  );
  if (bodyRuns.length < 12) return null;

  const minX = pageWidthPt * 0.44;
  const maxX = pageWidthPt * 0.56;
  let bestStraddle = Infinity;
  let bestCandidates: number[] = [];

  for (let gx = minX; gx <= maxX; gx += 2) {
    let left = 0;
    let right = 0;
    let straddle = 0;
    for (const r of bodyRuns) {
      const rEnd = r.xPt + r.widthPt;
      if (rEnd <= gx - 1) left++;
      else if (r.xPt >= gx + 1) right++;
      else straddle++;
    }
    if (left < 6 || right < 6) continue;
    if (straddle >= bodyRuns.length * 0.15) continue;
    if (straddle < bestStraddle) {
      bestStraddle = straddle;
      bestCandidates = [gx];
    } else if (straddle === bestStraddle) {
      bestCandidates.push(gx);
    }
  }

  if (bestCandidates.length === 0) return null;
  const sum = bestCandidates.reduce((a, b) => a + b, 0);
  return sum / bestCandidates.length;
}

const LIST_MARKER_RE = /^(?:[•●▪◦\-*]|\(\d+\)|\[\d+\]|\d+\.)\s+\S/;

const HEADING_OR_LIST_RE =
  /^(?:(?:\d+(?:\.\d+)*|[IVX]+)\.?\s+[A-Z\u4e00-\u9fa5]|(?:Abstract|Introduction|Related Work|Background|Method|Methodology|Approach|Experiments?|Evaluation|Results?|Discussion|Conclusion|Conclusions|References|Appendix|Acknowledgments?|摘要|引言|相关工作|方法|实验|结果|讨论|结论|参考文献)\b|(?:[•●▪◦\-*]|\(\d+\)|\[\d+\]|\d+\.)\s+)/i;

const NAMED_SECTION_RE =
  /^(?:Abstract|Introduction|Related\s+Work|Background|Method(?:ology)?|Approach|Experiments?|Evaluation|Results?|Discussion|Conclusion(?:s)?|References|Appendix|Acknowledgments?|摘要|引言|相关工作|方法|实验|结果|讨论|结论|参考文献|附录)(?:\s*[:.])?$/i;

const NUMBERED_SECTION_RE =
  /^(?:\d{1,2}(?:\.\d{1,2})*\.?\s+(?!(?:MiB|GiB|GB|MB|KB|TB|ms|fps|Hz|px|pt|mm|cm|em|rem|Q|V|s)\b)|[IVXLCM]+\.\s+)[A-Z\u4e00-\u9fa5][^\n]{0,78}$/;

export function isExplicitHeadingText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 85) return false;
  if (NAMED_SECTION_RE.test(trimmed)) return true;
  if (!NUMBERED_SECTION_RE.test(trimmed)) return false;
  if (trimmed.length > 36 && trimmed.endsWith(".")) return false;
  const withoutLeadNum = trimmed.replace(
    /^(?:\d{1,2}(?:\.\d{1,2})*\.?|[IVXLCM]+\.)\s+/,
    "",
  );
  if (/\.\s+\S/.test(withoutLeadNum)) return false;
  return true;
}

function segmentStreamIntoParagraphs(
  lines: LineFragment[],
  page: number,
  column: 0 | 1 | 2,
  medianBodyFontSize: number,
  pageHeightPt: number,
): Array<Omit<PdfParagraph, "index" | "id">> {
  if (lines.length === 0) return [];

  const sorted = [...lines].sort((a, b) => a.baselineY - b.baselineY || a.x - b.x);
  const colLeft = percentile(
    sorted.map((l) => l.x),
    0.15,
    sorted[0].x,
  );
  const colRight = percentile(
    sorted.map((l) => l.right),
    0.85,
    sorted[0].right,
  );
  const colWidth = Math.max(40, colRight - colLeft);

  const positiveGaps: number[] = [];
  const lineSteps: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i].y - sorted[i - 1].bottom;
    const step = sorted[i].baselineY - sorted[i - 1].baselineY;
    if (gap >= -2 && gap < sorted[i].fontSize * 1.5) {
      positiveGaps.push(Math.max(0, gap));
    }
    if (step > 2 && step < sorted[i].fontSize * 2.5) {
      lineSteps.push(step);
    }
  }
  const typicalLineGap = median(positiveGaps, sorted[0].fontSize * 0.28);
  const typicalLineStep = median(lineSteps, sorted[0].fontSize * 1.22);

  const groups: LineFragment[][] = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const gapY = curr.y - prev.bottom;
    const baselineStep = curr.baselineY - prev.baselineY;
    const fontRelDiff =
      Math.abs(curr.fontSize - prev.fontSize) /
      Math.max(curr.fontSize, prev.fontSize, 1);

    const largeGap =
      gapY > Math.max(4.5, typicalLineGap * 1.48) ||
      baselineStep > Math.max(curr.fontSize * 1.55, typicalLineStep * 1.32);
    const fontChanged = fontRelDiff > 0.14;
    const firstLineIndent =
      curr.x - colLeft > curr.fontSize * 0.85 &&
      Math.abs(prev.x - colLeft) <= curr.fontSize * 0.45;
    const prevEndedShort =
      prev.right < colRight - colWidth * 0.2 &&
      /[.!?。！？:)]$/.test(prev.text.trim());
    const currTrim = curr.text.trim();
    const explicitPrefix =
      LIST_MARKER_RE.test(currTrim) ||
      (currTrim.length <= 85 && isExplicitHeadingText(currTrim));
    const noHorizOverlap = curr.right <= prev.x || curr.x >= prev.right;

    const groupLines = groups[groups.length - 1];
    const prevTrim = prev.text.trim();
    // Hanging-indent list item: "1. Title." / "• Lead." followed by indented continuation lines
    const hangingContinuation =
      groupLines.length === 1 &&
      LIST_MARKER_RE.test(prevTrim) &&
      !LIST_MARKER_RE.test(curr.text.trim()) &&
      curr.x > prev.x + 2 &&
      curr.x - prev.x < colWidth * 0.2;
    // Wrapped heading tail: "2.2 Visual Token Pruning, Merging, and KV" + "Compression"
    const wrappedHeadingTail =
      groupLines.length === 1 &&
      prevTrim.length <= 85 &&
      isExplicitHeadingText(prevTrim) &&
      curr.text.trim().length <= 36 &&
      !LIST_MARKER_RE.test(curr.text.trim()) &&
      !isExplicitHeadingText(curr.text.trim()) &&
      gapY <= 3;
    const keepTogether = hangingContinuation || wrappedHeadingTail;

    if (
      !keepTogether &&
      (largeGap ||
        fontChanged ||
        firstLineIndent ||
        prevEndedShort ||
        explicitPrefix ||
        noHorizOverlap)
    ) {
      groups.push([curr]);
    } else if (keepTogether && (largeGap || noHorizOverlap)) {
      groups.push([curr]);
    } else {
      groups[groups.length - 1].push(curr);
    }
  }

  const out: Array<Omit<PdfParagraph, "index" | "id">> = [];
  for (const grp of groups) {
    const text = joinParagraphLines(grp);
    if (!text) continue;
    const lineRects: PtRect[] = grp.map((l) => ({
      x: l.x,
      y: l.y,
      width: l.width,
      height: l.height,
    }));
    const bbox = unionPtRects(lineRects);

    const avgFontSize =
      grp.reduce((sum, l) => sum + l.fontSize, 0) / grp.length;

    // Filter tiny lone running page numbers near top or bottom margin
    if (
      text.length <= 3 &&
      /^\d+$/.test(text) &&
      (bbox.y < 48 || bbox.y + bbox.height > pageHeightPt - 76)
    ) {
      continue;
    }

    // Filter top running conference review / submission banners
    if (
      bbox.y < 52 &&
      avgFontSize <= 8.8 &&
      /(?:submission\s*#|confidential\s+review|do\s+not\s+distribute|under\s+review)/i.test(
        text,
      )
    ) {
      continue;
    }

    const isHeading =
      !/^\d+$/.test(text) &&
      ((grp.length <= 2 &&
        avgFontSize > medianBodyFontSize * 1.14 &&
        text.length <= 120) ||
        (grp.length <= 3 &&
          avgFontSize > medianBodyFontSize * 1.32 &&
          text.length <= 160) ||
        (grp.length <= 2 &&
          text.length <= 85 &&
          isExplicitHeadingText(text)));

    out.push({
      page,
      column,
      kind: isHeading ? "heading" : "paragraph",
      bbox,
      lineRects,
      text,
    });
  }
  return out;
}

interface PageLineBuild {
  runs: NormalizedTextRun[];
  gutterX: number | null;
  lineFragments: LineFragment[];
}

function buildPageLines(
  items: ReadonlyArray<RawPdfTextItem>,
  pageNumber: number,
  pageWidthPt: number,
  pageHeightPt: number,
  viewportTransform?: ReadonlyArray<number>,
): PageLineBuild {
  const vp =
    viewportTransform && viewportTransform.length >= 6
      ? viewportTransform
      : [1, 0, 0, -1, 0, pageHeightPt];
  const vpScaleX = Math.hypot(vp[0], vp[1]) || 1;

  const runs: NormalizedTextRun[] = [];
  for (const item of items) {
    const str = item.str ?? "";
    if (!str || !str.trim()) continue;
    const it = item.transform;
    if (!it || it.length < 6) continue;

    const m = mulMat6(vp, it);
    // Exclude vertically rotated margin stamps (e.g. arXiv sideways stamps)
    if (Math.abs(m[1]) > Math.abs(m[0]) * 0.5) continue;

    const fontSize =
      Math.hypot(m[2], m[3]) ||
      Math.hypot(m[0], m[1]) ||
      Math.abs(item.height || 0) ||
      10;
    const baselineY = m[5];
    const xPt = clamp(m[4], 0, pageWidthPt);
    const yPt = clamp(baselineY - fontSize * 0.85, 0, pageHeightPt);
    const heightPt = Math.max(2, Math.min(pageHeightPt - yPt, fontSize * 1.08));
    const rawW =
      typeof item.width === "number" && item.width > 0
        ? Math.abs(item.width) * vpScaleX
        : fontSize * 0.45 * str.length;
    const widthPt = Math.min(pageWidthPt - xPt, rawW);

    if (widthPt < 0.5 || heightPt < 1) continue;

    // Filter conference review margin line numbers (e.g., 000..107 in ICCV/CVPR/NeurIPS drafts)
    if (
      /^\d{1,4}$/.test(str.trim()) &&
      fontSize <= 8.8 &&
      (xPt + widthPt < pageWidthPt * 0.085 || xPt > pageWidthPt * 0.915)
    ) {
      continue;
    }

    runs.push({
      str,
      xPt,
      yPt,
      widthPt,
      heightPt,
      baselineY,
      fontSize,
      fontName: item.fontName || "",
    });
  }

  if (runs.length === 0) {
    return { runs: [], gutterX: null, lineFragments: [] };
  }

  const gutterX = detectTwoColumnGutter(runs, pageWidthPt, pageHeightPt);

  // Cluster runs into baseline bands
  const sortedByY = [...runs].sort(
    (a, b) => a.baselineY - b.baselineY || a.xPt - b.xPt,
  );
  const bands: Array<{ baselineY: number; fontSize: number; runs: NormalizedTextRun[] }> =
    [];
  for (const run of sortedByY) {
    const lastBand = bands[bands.length - 1];
    if (
      lastBand &&
      Math.abs(run.baselineY - lastBand.baselineY) <=
        Math.max(run.fontSize, lastBand.fontSize) * 0.45
    ) {
      const n = lastBand.runs.length;
      lastBand.baselineY = (lastBand.baselineY * n + run.baselineY) / (n + 1);
      lastBand.fontSize = (lastBand.fontSize * n + run.fontSize) / (n + 1);
      lastBand.runs.push(run);
    } else {
      bands.push({
        baselineY: run.baselineY,
        fontSize: run.fontSize,
        runs: [run],
      });
    }
  }

  // Split each baseline band into column/gutter-aware line fragments
  const lineFragments: LineFragment[] = [];
  for (const band of bands) {
    const ordered = [...band.runs].sort((a, b) => a.xPt - b.xPt);
    const groups: NormalizedTextRun[][] = [[ordered[0]]];
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1];
      const curr = ordered[i];
      const prevRight = prev.xPt + prev.widthPt;
      const gap = curr.xPt - prevRight;
      const avgFs = (prev.fontSize + curr.fontSize) / 2;

      const crossesGutter =
        gutterX !== null &&
        prev.xPt + prev.widthPt * 0.5 < gutterX &&
        curr.xPt + curr.widthPt * 0.5 > gutterX &&
        gap >= 6;
      const hugeGap = gap > Math.max(18, avgFs * 2.4);

      if (crossesGutter || hugeGap) {
        groups.push([curr]);
      } else {
        groups[groups.length - 1].push(curr);
      }
    }

    for (const grp of groups) {
      const text = joinRunsText(grp);
      if (!text) continue;
      const x = Math.min(...grp.map((r) => r.xPt));
      const y = Math.min(...grp.map((r) => r.yPt));
      const right = Math.max(...grp.map((r) => r.xPt + r.widthPt));
      const bottom = Math.max(...grp.map((r) => r.yPt + r.heightPt));
      const avgFontSize =
        grp.reduce((sum, r) => sum + r.fontSize, 0) / grp.length;
      const avgBaselineY =
        grp.reduce((sum, r) => sum + r.baselineY, 0) / grp.length;

      let column: 0 | 1 | 2 = 0;
      if (gutterX !== null) {
        if (x < gutterX - 16 && right > gutterX + 16) {
          column = 0;
        } else if ((x + right) / 2 <= gutterX) {
          column = 1;
        } else {
          column = 2;
        }
      }

      lineFragments.push({
        x,
        y,
        right,
        bottom,
        width: Math.max(1, right - x),
        height: Math.max(1, bottom - y),
        baselineY: avgBaselineY,
        fontSize: avgFontSize,
        column,
        text,
      });
    }
  }

  return { runs, gutterX, lineFragments };
}

/**
 * Line fragments of one page in reading order: full-width lines above the first
 * two-column line, left column, right column, then full-width lines below.
 * Within each zone fragments run top to bottom, then left to right.
 */
export function extractPageReadingLines(
  items: ReadonlyArray<RawPdfTextItem>,
  pageNumber: number,
  pageWidthPt: number,
  pageHeightPt: number,
  viewportTransform?: ReadonlyArray<number>,
): { gutterX: number | null; lines: LineFragment[] } {
  const { gutterX, lineFragments } = buildPageLines(
    items,
    pageNumber,
    pageWidthPt,
    pageHeightPt,
    viewportTransform,
  );
  const byReading = (a: LineFragment, b: LineFragment) =>
    a.baselineY - b.baselineY || a.x - b.x;
  if (gutterX === null) {
    return { gutterX, lines: [...lineFragments].sort(byReading) };
  }
  const col1 = lineFragments.filter((l) => l.column === 1);
  const col2 = lineFragments.filter((l) => l.column === 2);
  const full = lineFragments.filter((l) => l.column === 0);
  const twoCol = [...col1, ...col2];
  const minTwoColY =
    twoCol.length > 0 ? Math.min(...twoCol.map((l) => l.y)) : pageHeightPt;
  const topFull = full.filter((l) => l.y <= minTwoColY + 2);
  const bottomFull = full.filter((l) => l.y > minTwoColY + 2);
  return {
    gutterX,
    lines: [
      ...topFull.sort(byReading),
      ...col1.sort(byReading),
      ...col2.sort(byReading),
      ...bottomFull.sort(byReading),
    ],
  };
}

export function extractPageTextLayout(
  items: ReadonlyArray<RawPdfTextItem>,
  pageNumber: number,
  pageWidthPt: number,
  pageHeightPt: number,
  viewportTransform?: ReadonlyArray<number>,
): PageTextLayout {
  const { runs, gutterX, lineFragments } = buildPageLines(
    items,
    pageNumber,
    pageWidthPt,
    pageHeightPt,
    viewportTransform,
  );
  if (runs.length === 0) {
    return {
      page: pageNumber,
      widthPt: pageWidthPt,
      heightPt: pageHeightPt,
      gutterX: null,
      runs: [],
      paragraphs: [],
    };
  }

  const longFragments = lineFragments.filter(
    (l) => l.text.trim().length >= 12,
  );
  const medianBodyFontSize = median(
    (longFragments.length >= 4 ? longFragments : lineFragments).map(
      (l) => l.fontSize,
    ),
    10,
  );

  let rawParagraphs: Array<Omit<PdfParagraph, "index" | "id">> = [];
  if (gutterX === null) {
    rawParagraphs = segmentStreamIntoParagraphs(
      lineFragments,
      pageNumber,
      0,
      medianBodyFontSize,
      pageHeightPt,
    );
  } else {
    const col1 = lineFragments.filter((l) => l.column === 1);
    const col2 = lineFragments.filter((l) => l.column === 2);
    const full = lineFragments.filter((l) => l.column === 0);
    const twoColLines = [...col1, ...col2];
    const minTwoColY =
      twoColLines.length > 0
        ? Math.min(...twoColLines.map((l) => l.y))
        : pageHeightPt;

    const topFull = full.filter((l) => l.y <= minTwoColY + 2);
    const bottomFull = full.filter((l) => l.y > minTwoColY + 2);

    rawParagraphs = [
      ...segmentStreamIntoParagraphs(
        topFull,
        pageNumber,
        0,
        medianBodyFontSize,
        pageHeightPt,
      ),
      ...segmentStreamIntoParagraphs(
        col1,
        pageNumber,
        1,
        medianBodyFontSize,
        pageHeightPt,
      ),
      ...segmentStreamIntoParagraphs(
        col2,
        pageNumber,
        2,
        medianBodyFontSize,
        pageHeightPt,
      ),
      ...segmentStreamIntoParagraphs(
        bottomFull,
        pageNumber,
        0,
        medianBodyFontSize,
        pageHeightPt,
      ),
    ];
  }

  const paragraphs: PdfParagraph[] = rawParagraphs.map((p, idx) => ({
    ...p,
    index: idx + 1,
    id: `p${pageNumber}-para-${idx + 1}`,
  }));

  return {
    page: pageNumber,
    widthPt: pageWidthPt,
    heightPt: pageHeightPt,
    gutterX,
    runs,
    paragraphs,
  };
}

function pointInRect(
  r: PtRect,
  x: number,
  y: number,
  tolerance = 0,
): boolean {
  return (
    x >= r.x - tolerance &&
    x <= r.x + r.width + tolerance &&
    y >= r.y - tolerance &&
    y <= r.y + r.height + tolerance
  );
}

export function hitTestParagraph(
  paragraphs: ReadonlyArray<PdfParagraph>,
  xPt: number,
  yPt: number,
  tolerancePt = 4,
): PdfParagraph | null {
  let bestStrict: { para: PdfParagraph; area: number } | null = null;
  let bestPadded: { para: PdfParagraph; area: number } | null = null;

  for (const para of paragraphs) {
    const area = Math.max(1, para.bbox.width * para.bbox.height);
    const strictHit =
      para.lineRects.some((r) => pointInRect(r, xPt, yPt, 0)) ||
      pointInRect(para.bbox, xPt, yPt, 0);
    if (strictHit) {
      if (!bestStrict || area < bestStrict.area) {
        bestStrict = { para, area };
      }
      continue;
    }

    const paddedHit =
      para.lineRects.some((r) => pointInRect(r, xPt, yPt, tolerancePt)) ||
      pointInRect(para.bbox, xPt, yPt, tolerancePt);
    if (paddedHit) {
      if (!bestPadded || area < bestPadded.area) {
        bestPadded = { para, area };
      }
    }
  }

  if (bestStrict) return bestStrict.para;
  return bestPadded ? bestPadded.para : null;
}

export function extractTextInRect(
  layout: PageTextLayout | undefined,
  rectPt: PtRect,
): string {
  if (!layout || layout.runs.length === 0) return "";

  const rRight = rectPt.x + rectPt.width;
  const rBottom = rectPt.y + rectPt.height;

  const matched = layout.runs.filter((run) => {
    const cx = run.xPt + run.widthPt / 2;
    const cy = run.yPt + run.heightPt / 2;
    if (cx >= rectPt.x && cx <= rRight && cy >= rectPt.y && cy <= rBottom) {
      return true;
    }
    const overlapW = Math.max(
      0,
      Math.min(run.xPt + run.widthPt, rRight) - Math.max(run.xPt, rectPt.x),
    );
    const overlapH = Math.max(
      0,
      Math.min(run.yPt + run.heightPt, rBottom) - Math.max(run.yPt, rectPt.y),
    );
    const runArea = Math.max(1, run.widthPt * run.heightPt);
    return (overlapW * overlapH) / runArea >= 0.4;
  });

  if (matched.length === 0) return "";

  const columnBucket = (run: NormalizedTextRun): number => {
    if (layout.gutterX === null) return 0;
    const cx = run.xPt + run.widthPt / 2;
    if (
      run.xPt < layout.gutterX - 16 &&
      run.xPt + run.widthPt > layout.gutterX + 16
    ) {
      return 0;
    }
    return cx <= layout.gutterX ? 1 : 2;
  };

  const buckets = new Map<number, NormalizedTextRun[]>();
  for (const r of matched) {
    const col = columnBucket(r);
    if (!buckets.has(col)) buckets.set(col, []);
    buckets.get(col)!.push(r);
  }

  const orderedCols = [0, 1, 2].filter((c) => buckets.has(c));
  const allLines: Array<{ text: string }> = [];

  for (const col of orderedCols) {
    const colRuns = buckets
      .get(col)!
      .sort((a, b) => a.baselineY - b.baselineY || a.xPt - b.xPt);
    const lines: Array<{
      baselineY: number;
      fontSize: number;
      runs: NormalizedTextRun[];
    }> = [];
    for (const r of colRuns) {
      const last = lines[lines.length - 1];
      if (
        last &&
        Math.abs(r.baselineY - last.baselineY) <=
          Math.max(r.fontSize, last.fontSize) * 0.45
      ) {
        last.runs.push(r);
      } else {
        lines.push({ baselineY: r.baselineY, fontSize: r.fontSize, runs: [r] });
      }
    }
    for (const l of lines) {
      l.runs.sort((a, b) => a.xPt - b.xPt);
      const text = joinRunsText(l.runs);
      if (text) allLines.push({ text });
    }
  }

  return joinParagraphLines(allLines);
}

export function mergeClientRectsToPagePt(
  rawClientRects: ReadonlyArray<{
    left: number;
    top: number;
    width: number;
    height: number;
  }>,
  pageBounds: { left: number; top: number },
  zoom: number,
  pageWidthPt: number,
  pageHeightPt: number,
): PtRect[] {
  const safeZoom = zoom > 0 ? zoom : 1;
  const converted: PtRect[] = [];

  for (const r of rawClientRects) {
    const x0 = clamp((r.left - pageBounds.left) / safeZoom, 0, pageWidthPt);
    const y0 = clamp((r.top - pageBounds.top) / safeZoom, 0, pageHeightPt);
    const x1 = clamp(
      (r.left + r.width - pageBounds.left) / safeZoom,
      0,
      pageWidthPt,
    );
    const y1 = clamp(
      (r.top + r.height - pageBounds.top) / safeZoom,
      0,
      pageHeightPt,
    );
    const w = x1 - x0;
    const h = y1 - y0;
    if (w < 1 || h < 2) continue;
    converted.push({ x: x0, y: y0, width: w, height: h });
  }

  if (converted.length === 0) return [];

  converted.sort((a, b) => a.y - b.y || a.x - b.x);

  const merged: PtRect[] = [];
  for (const curr of converted) {
    let absorbed = false;
    for (let i = merged.length - 1; i >= 0; i--) {
      const prev = merged[i];
      const overlapY = Math.max(
        0,
        Math.min(prev.y + prev.height, curr.y + curr.height) -
          Math.max(prev.y, curr.y),
      );
      const minH = Math.min(prev.height, curr.height);
      const sameLine = minH > 0 && overlapY / minH >= 0.5;
      const gapX =
        curr.x > prev.x + prev.width
          ? curr.x - (prev.x + prev.width)
          : prev.x > curr.x + curr.width
            ? prev.x - (curr.x + curr.width)
            : 0;

      if (sameLine && gapX <= 8) {
        const nx = Math.min(prev.x, curr.x);
        const ny = Math.min(prev.y, curr.y);
        const nr = Math.max(prev.x + prev.width, curr.x + curr.width);
        const nb = Math.max(prev.y + prev.height, curr.y + curr.height);
        merged[i] = {
          x: nx,
          y: ny,
          width: nr - nx,
          height: nb - ny,
        };
        absorbed = true;
        break;
      }
    }
    if (!absorbed) {
      merged.push(curr);
    }
  }

  return merged.sort((a, b) => a.y - b.y || a.x - b.x);
}
