import {
  extractTextInRect,
  isExplicitHeadingText,
  type PageTextLayout,
  type PdfParagraph,
  type PtRect,
} from "./pdfTextLayout.js";

export type SemanticElementKind =
  | "heading"
  | "paragraph"
  | "equation"
  | "figure"
  | "table"
  | "list"
  | "abstract";

export type SemanticGeometrySource =
  | "synctex-box"
  | "synctex-lines"
  | "pdf-ink-refined"
  | "pdf-text"
  | "tex-probe";

export interface PdfRectPt {
  page: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
}

export interface InkRectLike {
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
  page?: number;
}

export interface PageInkLike {
  graphics: InkRectLike[];
  horizontalRules: InkRectLike[];
}

export interface ReaderSemanticElement {
  id: string;
  kind: SemanticElementKind;
  file: string;
  startLine: number;
  endLine: number;
  fromOffset: number;
  toOffset: number;
  fingerprint: {
    label?: string;
    firstLineHash: string;
    lastLineHash: string;
  };
  meta: {
    title?: string;
    envName?: string;
    graphicsPaths?: string[];
    resolvedSvgPath?: string;
    hasTabular?: boolean;
  };
  rects: PdfRectPt[];
  bboxByPage: Record<number, PdfRectPt>;
  geometrySource: SemanticGeometrySource;
  confidence: number;
  /** Extracted human-readable text / caption / cell summary for Copy, Highlight, Comment, Ask Pi */
  text: string;
  column: "span" | "left" | "right";
  caption?: string;
  /** Exact page-point rects (line-level for prose, block bbox for figures/tables/equations) */
  ptRects: PtRect[];
}

const FIGURE_CAPTION_RE =
  /^(?:Figure|Fig\.?)\s*([A-Za-z]?\d+(?:\.\d+)*)\b\s*[:.]?\s*(.*)$/i;
const ZH_FIGURE_CAPTION_RE = /^图\s*(\d+(?:\.\d+)*)\s*[:.]?\s*(.*)$/;
const TABLE_CAPTION_RE =
  /^(?:Table|Tab\.?)\s*([A-Za-z]?\d+(?:\.\d+)*)\b\s*[:.]?\s*(.*)$/i;
const ZH_TABLE_CAPTION_RE = /^表\s*(\d+(?:\.\d+)*)\s*[:.]?\s*(.*)$/;
const ABSTRACT_HEADING_RE = /^(?:abstract|摘\s*要)\s*[:.]?$/i;
const LIST_ITEM_RE =
  /^(?:[•●▪▫◦‣\-–—*]\s+\S|\(\d{1,2}\)\s+[A-Za-z\u4e00-\u9fff]{2,}|\([a-z]\)\s+[A-Za-z\u4e00-\u9fff]{3,}|\d{1,2}\)\s+[A-Za-z\u4e00-\u9fff]{2,})/;
const EQUATION_TAG_RE = /\((\d+(?:\.\d+)*)\)\s*$/;
const MATH_OPERATOR_RE =
  /[=≈≃≅≡≤≥≠<>∑∏∫∂∇∈∉⊂⊆∪∩∀∃→↦←↔×÷±∞·]|\\(?:frac|sum|prod|int|arg|min|max|log|exp|softmax|mathbb|mathcal|text)/;
const MATH_STOPWORDS = new Set([
  "softmax",
  "where",
  "arg",
  "min",
  "max",
  "log",
  "exp",
  "lim",
  "sup",
  "inf",
  "for",
  "with",
  "and",
]);

function simpleHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

function toPtRect(r: InkRectLike): PtRect {
  return {
    x: r.xPt,
    y: r.yPt,
    width: r.widthPt,
    height: r.heightPt,
  };
}

function toPdfRectPt(page: number, r: PtRect): PdfRectPt {
  return {
    page,
    xPt: r.x,
    yPt: r.y,
    widthPt: r.width,
    heightPt: r.height,
  };
}

function unionPtRects(rects: PtRect[]): PtRect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    if (r.width <= 0 && r.height <= 0) continue;
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function axisGap(aStart: number, aSize: number, bStart: number, bSize: number): number {
  const aEnd = aStart + aSize;
  const bEnd = bStart + bSize;
  if (aEnd < bStart) return bStart - aEnd;
  if (bEnd < aStart) return aStart - bEnd;
  return 0;
}

function overlapArea(a: PtRect, b: PtRect): number {
  const xOverlap = Math.max(
    0,
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  );
  if (xOverlap <= 0) return 0;
  const yOverlap = Math.max(
    0,
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  );
  return xOverlap * yOverlap;
}

function horizontalOverlapRatio(a: PtRect, b: PtRect): number {
  const minW = Math.min(a.width, b.width);
  if (minW <= 0) return 0;
  const xOverlap = Math.max(
    0,
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  );
  return xOverlap / minW;
}

function matchesHorizontalBand(
  rect: PtRect,
  bandColumn: "span" | "left" | "right",
  refBbox: PtRect,
  pageWidthPt: number,
): boolean {
  const midX = pageWidthPt * 0.5;
  if (bandColumn === "span" || refBbox.width > pageWidthPt * 0.52) {
    return true;
  }
  const rectCenter = rect.x + rect.width * 0.5;
  if (bandColumn === "left") {
    return rectCenter <= midX + 24 && rect.x < midX + 18;
  }
  return rectCenter >= midX - 24 && rect.x + rect.width > midX - 18;
}

function paraColumn(col: 0 | 1 | 2): "span" | "left" | "right" {
  return col === 1 ? "left" : col === 2 ? "right" : "span";
}

function inferColumn(rect: PtRect, pageWidthPt: number): "span" | "left" | "right" {
  const midX = pageWidthPt * 0.5;
  if (rect.width > pageWidthPt * 0.52) return "span";
  if (rect.x < midX - 16 && rect.x + rect.width > midX + 16) return "span";
  return rect.x + rect.width * 0.5 < midX ? "left" : "right";
}

function parseFigureCaption(text: string): { label?: string; title?: string } | null {
  const trimmed = text.trim();
  const m = trimmed.match(FIGURE_CAPTION_RE);
  if (m) return { label: `fig:${m[1]}`, title: `Figure ${m[1]}` };
  const zm = trimmed.match(ZH_FIGURE_CAPTION_RE);
  if (zm) return { label: `fig:${zm[1]}`, title: `图 ${zm[1]}` };
  return null;
}

function parseTableCaption(text: string): { label?: string; title?: string } | null {
  const trimmed = text.trim();
  const m = trimmed.match(TABLE_CAPTION_RE);
  if (m) return { label: `tab:${m[1]}`, title: `Table ${m[1]}` };
  const zm = trimmed.match(ZH_TABLE_CAPTION_RE);
  if (zm) return { label: `tab:${zm[1]}`, title: `表 ${zm[1]}` };
  return null;
}

interface GraphicCluster {
  id: number;
  bbox: PtRect;
  rawCount: number;
}

function clusterGraphics(
  graphics: InkRectLike[],
  pageWidthPt: number,
  pageHeightPt: number,
): GraphicCluster[] {
  const filtered: PtRect[] = [];
  for (const g of graphics) {
    const r = toPtRect(g);
    // Drop full-page background frames
    if (r.width >= pageWidthPt * 0.85 && r.height >= pageHeightPt * 0.85) {
      continue;
    }
    // Drop pure hairlines (horizontal rules / thin column separators)
    if (r.width < 4 || r.height < 4) {
      continue;
    }
    filtered.push(r);
  }
  if (filtered.length === 0) return [];

  // Union-Find clustering with 18pt proximity tolerance
  const n = filtered.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < n; i++) {
    const a = filtered[i];
    for (let j = i + 1; j < n; j++) {
      const b = filtered[j];
      if (
        axisGap(a.x, a.width, b.x, b.width) <= 18 &&
        axisGap(a.y, a.height, b.y, b.height) <= 18
      ) {
        unite(i, j);
      }
    }
  }

  const groups = new Map<number, PtRect[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(filtered[i]);
    else groups.set(root, [filtered[i]]);
  }

  const clusters: GraphicCluster[] = [];
  let idx = 0;
  for (const rects of groups.values()) {
    const bbox = unionPtRects(rects);
    clusters.push({ id: idx++, bbox, rawCount: rects.length });
  }
  clusters.sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  return clusters;
}

function isInsideGraphicCluster(
  p: PdfParagraph,
  clusters: GraphicCluster[],
): boolean {
  for (const cl of clusters) {
    if (
      overlapArea(p.bbox, {
        x: cl.bbox.x - 6,
        y: cl.bbox.y - 6,
        width: cl.bbox.width + 12,
        height: cl.bbox.height + 12,
      }) > 0
    ) {
      return true;
    }
  }
  return false;
}

function isSubstantialProseCeiling(p: PdfParagraph): boolean {
  const trimmed = p.text.trim();
  if (trimmed.length < 18) return false;
  if (p.kind === "heading") return true;
  if (isExplicitHeadingText(trimmed)) return true;
  return (
    p.lineRects.length >= 2 &&
    p.bbox.width >= 120 &&
    trimmed.length >= 55 &&
    !parseFigureCaption(trimmed) &&
    !parseTableCaption(trimmed)
  );
}

function findBandCeilingY(
  paragraphs: PdfParagraph[],
  consumed: Set<string>,
  clusters: GraphicCluster[],
  targetTopY: number,
  column: "span" | "left" | "right",
  refBbox: PtRect,
  pageWidthPt: number,
): number {
  let ceiling = 0;
  for (const p of paragraphs) {
    if (consumed.has(p.id)) continue;
    if (isInsideGraphicCluster(p, clusters)) continue;
    const bot = p.bbox.y + p.bbox.height;
    if (bot > targetTopY + 4) continue;
    if (!matchesHorizontalBand(p.bbox, column, refBbox, pageWidthPt)) continue;
    if (isSubstantialProseCeiling(p) && bot > ceiling) {
      ceiling = bot;
    }
  }
  return ceiling;
}

function findBandFloorY(
  paragraphs: PdfParagraph[],
  consumed: Set<string>,
  clusters: GraphicCluster[],
  targetBottomY: number,
  column: "span" | "left" | "right",
  refBbox: PtRect,
  pageWidthPt: number,
  pageHeightPt: number,
): number {
  let floor = pageHeightPt;
  for (const p of paragraphs) {
    if (consumed.has(p.id)) continue;
    if (isInsideGraphicCluster(p, clusters)) continue;
    if (p.bbox.y < targetBottomY - 4) continue;
    if (!matchesHorizontalBand(p.bbox, column, refBbox, pageWidthPt)) continue;
    if (isSubstantialProseCeiling(p) && p.bbox.y < floor) {
      floor = p.bbox.y;
    }
  }
  return floor;
}

function isLikelyEquationParagraph(p: PdfParagraph): boolean {
  const text = p.text.trim();
  if (!text || text.length > 150) return false;
  if (parseFigureCaption(text) || parseTableCaption(text)) return false;
  if (isExplicitHeadingText(text) || ABSTRACT_HEADING_RE.test(text)) {
    return false;
  }
  if (LIST_ITEM_RE.test(text)) return false;
  if (/^\[\d+(?:[,\-–]\s*\d+)*\]/.test(text)) return false;
  if (text.includes("@") && text.includes(".")) return false;

  const hasEqTag = EQUATION_TAG_RE.test(text);
  const hasMathOp = MATH_OPERATOR_RE.test(text);
  const proseWords = (text.match(/\b[a-z]{4,}\b/gi) ?? []).filter(
    (w) => !MATH_STOPWORDS.has(w.toLowerCase()),
  );
  if (proseWords.length > 3) return false;

  if (hasEqTag && (hasMathOp || proseWords.length <= 3)) {
    return true;
  }
  if (hasMathOp && !/[.!?]\s*$/.test(text)) {
    return true;
  }
  return false;
}

function formatTableCellText(caption: string | undefined, cells: PdfParagraph[]): string {
  const sorted = [...cells].sort((a, b) => {
    const dy = a.bbox.y - b.bbox.y;
    if (Math.abs(dy) <= 4) return a.bbox.x - b.bbox.x;
    return dy;
  });
  const rows: string[] = [];
  if (caption) rows.push(caption.trim());
  let currentRow: string[] = [];
  let rowY = -Infinity;
  for (const cell of sorted) {
    const t = cell.text.trim();
    if (!t) continue;
    if (rowY < 0 || Math.abs(cell.bbox.y - rowY) <= 5) {
      currentRow.push(t);
      if (rowY < 0) rowY = cell.bbox.y;
    } else {
      if (currentRow.length > 0) rows.push(currentRow.join(" | "));
      currentRow = [t];
      rowY = cell.bbox.y;
    }
  }
  if (currentRow.length > 0) rows.push(currentRow.join(" | "));
  return rows.join("\n").trim();
}

function makeElement(
  page: number,
  kind: SemanticElementKind,
  idx: number,
  bbox: PtRect,
  ptRects: PtRect[],
  text: string,
  column: "span" | "left" | "right",
  geometrySource: SemanticGeometrySource,
  confidence: number,
  opts?: {
    title?: string;
    label?: string;
    caption?: string;
    hasTabular?: boolean;
  },
): ReaderSemanticElement {
  const cleanText = text.trim();
  const lines = cleanText.split(/\r?\n/);
  const firstLine = lines[0] ?? "";
  const lastLine = lines[lines.length - 1] ?? firstLine;
  const normalizedRects = ptRects.length > 0 ? ptRects : [bbox];

  return {
    id: `reader-p${page}-${kind}-${idx}`,
    kind,
    file: "",
    startLine: 0,
    endLine: 0,
    fromOffset: 0,
    toOffset: 0,
    fingerprint: {
      ...(opts?.label ? { label: opts.label } : {}),
      firstLineHash: simpleHash(firstLine),
      lastLineHash: simpleHash(lastLine),
    },
    meta: {
      ...(opts?.title ? { title: opts.title } : {}),
      ...(opts?.hasTabular ? { hasTabular: true } : {}),
    },
    rects: normalizedRects.map((r) => toPdfRectPt(page, r)),
    bboxByPage: {
      [page]: toPdfRectPt(page, bbox),
    },
    geometrySource,
    confidence,
    text: cleanText,
    column,
    ...(opts?.caption ? { caption: opts.caption } : {}),
    ptRects: normalizedRects,
  };
}

/**
 * Extracts high-level semantic elements (`figure`, `table`, `equation`, `abstract`,
 * `heading`, `list`, `paragraph`) for Read Mode purely from PDF text layout
 * and vector/image ink geometry (no `.tex` or SyncTeX required).
 */
export function buildReaderPageElements(
  layout: PageTextLayout,
  ink?: PageInkLike,
): ReaderSemanticElement[] {
  const { page, widthPt: pageWidthPt, heightPt: pageHeightPt, paragraphs } = layout;
  const rules = (ink?.horizontalRules ?? []).map(toPtRect);
  const clusters = clusterGraphics(ink?.graphics ?? [], pageWidthPt, pageHeightPt);

  const consumedParaIds = new Set<string>();
  const consumedRuleIndices = new Set<number>();
  const consumedClusterIds = new Set<number>();
  const results: ReaderSemanticElement[] = [];

  const sortedParas = [...paragraphs].sort(
    (a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x,
  );

  // Identify explicit Table & Figure captions up front
  const tableCaptions: Array<{ para: PdfParagraph; info: { label?: string; title?: string } }> = [];
  const figureCaptions: Array<{ para: PdfParagraph; info: { label?: string; title?: string } }> = [];

  for (const p of sortedParas) {
    const tabInfo = parseTableCaption(p.text);
    if (tabInfo) {
      tableCaptions.push({ para: p, info: tabInfo });
      continue;
    }
    const figInfo = parseFigureCaption(p.text);
    if (figInfo) {
      figureCaptions.push({ para: p, info: figInfo });
    }
  }

  // -----------------------------------------------------------------------
  // 1. Captioned Tables
  // -----------------------------------------------------------------------
  let tabCount = 0;
  for (const { para: cap, info } of tableCaptions) {
    if (consumedParaIds.has(cap.id)) continue;

    // Collect rule candidates below caption first (standard LaTeX), else above
    const bandWidthSpan =
      paraColumn(cap.column) === "span" || cap.bbox.width > pageWidthPt * 0.52;
    const findRuleBand = (dir: "below" | "above") => {
      const capBot = cap.bbox.y + cap.bbox.height;
      const matched: number[] = [];
      for (let i = 0; i < rules.length; i++) {
        if (consumedRuleIndices.has(i)) continue;
        const r = rules[i];
        if (r.width < 40) continue;
        if (!matchesHorizontalBand(r, paraColumn(cap.column), cap.bbox, pageWidthPt)) continue;
        if (dir === "below") {
          if (r.y >= capBot - 4 && r.y <= capBot + 360) matched.push(i);
        } else {
          if (r.y + r.height <= cap.bbox.y + 4 && r.y >= cap.bbox.y - 360) {
            matched.push(i);
          }
        }
      }
      if (matched.length < 2) return null;
      // Sort rules vertically and pick the contiguous set starting closest to caption
      matched.sort((a, b) =>
        dir === "below" ? rules[a].y - rules[b].y : rules[b].y - rules[a].y,
      );
      const anchor = rules[matched[0]];
      const distToCap =
        dir === "below" ? anchor.y - capBot : cap.bbox.y - (anchor.y + anchor.height);
      if (distToCap > 48) return null;

      const group = [matched[0]];
      for (let k = 1; k < matched.length; k++) {
        const idx = matched[k];
        const r = rules[idx];
        // Rules belonging to the same table align horizontally
        if (
          Math.abs(r.x - anchor.x) <= 28 &&
          Math.abs(r.width - anchor.width) <= 40
        ) {
          const prevR = rules[group[group.length - 1]];
          const vGap =
            dir === "below" ? r.y - prevR.y : prevR.y - r.y;
          if (vGap <= 260) {
            group.push(idx);
          }
        }
      }
      return group.length >= 2 ? group : null;
    };

    let ruleGroup = findRuleBand("below");
    let direction: "below" | "above" = "below";
    if (!ruleGroup) {
      ruleGroup = findRuleBand("above");
      direction = "above";
    }

    if (ruleGroup) {
      for (const rIdx of ruleGroup) consumedRuleIndices.add(rIdx);
      const groupRuleRects = ruleGroup.map((i) => rules[i]);
      const rulesBbox = unionPtRects(groupRuleRects);

      // Absorb graphic clusters (shaded header rects, inner borders) overlapping rulesBbox
      const extraRects: PtRect[] = [];
      for (const cl of clusters) {
        if (consumedClusterIds.has(cl.id)) continue;
        if (overlapArea(cl.bbox, {
          x: rulesBbox.x - 10,
          y: rulesBbox.y - 6,
          width: rulesBbox.width + 20,
          height: rulesBbox.height + 12,
        }) > 0) {
          consumedClusterIds.add(cl.id);
          extraRects.push(cl.bbox);
        }
      }

      const bandMinX = Math.min(cap.bbox.x, rulesBbox.x) - 10;
      const bandMaxX = Math.max(
        cap.bbox.x + cap.bbox.width,
        rulesBbox.x + rulesBbox.width,
        bandWidthSpan ? pageWidthPt * 0.92 : 0,
      ) + 10;
      const bandTopY =
        direction === "below"
          ? cap.bbox.y - 2
          : Math.min(rulesBbox.y, cap.bbox.y) - 4;
      const bandBotY =
        direction === "below"
          ? rulesBbox.y + rulesBbox.height + 4
          : cap.bbox.y + cap.bbox.height + 2;

      const cellParas: PdfParagraph[] = [];
      consumedParaIds.add(cap.id);
      for (const p of sortedParas) {
        if (consumedParaIds.has(p.id)) continue;
        if (
          p.bbox.y >= bandTopY &&
          p.bbox.y + p.bbox.height <= bandBotY &&
          p.bbox.x + p.bbox.width >= bandMinX &&
          p.bbox.x <= bandMaxX
        ) {
          if (parseFigureCaption(p.text) || parseTableCaption(p.text)) continue;
          consumedParaIds.add(p.id);
          cellParas.push(p);
        }
      }

      const bbox = unionPtRects([
        cap.bbox,
        rulesBbox,
        ...extraRects,
        ...cellParas.map((p) => p.bbox),
      ]);
      const col = inferColumn(bbox, pageWidthPt);
      const fullText = formatTableCellText(cap.text, cellParas);
      results.push(
        makeElement(
          page,
          "table",
          tabCount++,
          bbox,
          [bbox],
          fullText,
          col,
          "pdf-ink-refined",
          0.95,
          {
            title: info.title,
            label: info.label,
            caption: cap.text.trim(),
            hasTabular: true,
          },
        ),
      );
      continue;
    }

    // Fallback for tables built from shaded boxes/vector grid rects instead of h-rules
    const capBot = cap.bbox.y + cap.bbox.height;
    const boxCluster = clusters.find((cl) => {
      if (consumedClusterIds.has(cl.id)) return false;
      if (!matchesHorizontalBand(cl.bbox, paraColumn(cap.column), cap.bbox, pageWidthPt)) {
        return false;
      }
      const gapBelow = cl.bbox.y - capBot;
      return gapBelow >= -6 && gapBelow <= 32 && cl.bbox.width >= 80;
    });
    if (boxCluster) {
      consumedClusterIds.add(boxCluster.id);
      consumedParaIds.add(cap.id);
      const cellParas: PdfParagraph[] = [];
      for (const p of sortedParas) {
        if (consumedParaIds.has(p.id)) continue;
        if (
          p.bbox.y >= cap.bbox.y - 2 &&
          p.bbox.y + p.bbox.height <= boxCluster.bbox.y + boxCluster.bbox.height + 6 &&
          horizontalOverlapRatio(p.bbox, boxCluster.bbox) > 0.2
        ) {
          consumedParaIds.add(p.id);
          cellParas.push(p);
        }
      }
      const bbox = unionPtRects([cap.bbox, boxCluster.bbox, ...cellParas.map((p) => p.bbox)]);
      results.push(
        makeElement(
          page,
          "table",
          tabCount++,
          bbox,
          [bbox],
          formatTableCellText(cap.text, cellParas),
          inferColumn(bbox, pageWidthPt),
          "pdf-ink-refined",
          0.9,
          {
            title: info.title,
            label: info.label,
            caption: cap.text.trim(),
            hasTabular: true,
          },
        ),
      );
    }
  }

  // -----------------------------------------------------------------------
  // 2. Captioned Figures
  // -----------------------------------------------------------------------
  let figCount = 0;
  for (const { para: cap, info } of figureCaptions) {
    if (consumedParaIds.has(cap.id)) continue;

    const ceilingY = findBandCeilingY(
      sortedParas,
      consumedParaIds,
      clusters,
      cap.bbox.y,
      paraColumn(cap.column),
      cap.bbox,
      pageWidthPt,
    );
    const floorY = findBandFloorY(
      sortedParas,
      consumedParaIds,
      clusters,
      cap.bbox.y + cap.bbox.height,
      paraColumn(cap.column),
      cap.bbox,
      pageWidthPt,
      pageHeightPt,
    );

    // Match unconsumed graphic clusters positioned above caption down to cap.bbox.y + 8
    const matchedClusters: GraphicCluster[] = [];
    for (const cl of clusters) {
      if (consumedClusterIds.has(cl.id)) continue;
      if (cl.bbox.width < 20 && cl.bbox.height < 20) continue;
      if (!matchesHorizontalBand(cl.bbox, paraColumn(cap.column), cap.bbox, pageWidthPt)) {
        continue;
      }
      const clBot = cl.bbox.y + cl.bbox.height;
      if (cl.bbox.y >= ceilingY - 12 && clBot <= cap.bbox.y + 10) {
        matchedClusters.push(cl);
      }
    }

    // Fallback: caption placed above a figure (rare, check downward if nothing above)
    if (matchedClusters.length === 0) {
      const capBot = cap.bbox.y + cap.bbox.height;
      for (const cl of clusters) {
        if (consumedClusterIds.has(cl.id)) continue;
        if (cl.bbox.width < 24 || cl.bbox.height < 24) continue;
        if (!matchesHorizontalBand(cl.bbox, paraColumn(cap.column), cap.bbox, pageWidthPt)) {
          continue;
        }
        if (cl.bbox.y >= capBot - 8 && cl.bbox.y + cl.bbox.height <= floorY + 8) {
          matchedClusters.push(cl);
        }
      }
    }

    consumedParaIds.add(cap.id);

    // Absorb 1-2 immediate caption continuation fragments right below `cap`
    const capContinuationParas: PdfParagraph[] = [];
    let capTailBot = cap.bbox.y + cap.bbox.height;
    for (const p of sortedParas) {
      if (consumedParaIds.has(p.id)) continue;
      if (p.bbox.y < cap.bbox.y - 1) continue;
      const gap = p.bbox.y - capTailBot;
      if (gap > 6) {
        if (p.bbox.y > capTailBot + 10) break;
        continue;
      }
      if (capContinuationParas.length >= 2) break;
      const pt = p.text.trim();
      if (!pt) continue;
      if (
        ABSTRACT_HEADING_RE.test(pt) ||
        isExplicitHeadingText(pt) ||
        parseFigureCaption(pt) ||
        parseTableCaption(pt)
      ) {
        continue;
      }
      if (
        p.column === cap.column ||
        (cap.column === 0 && p.bbox.x <= cap.bbox.x + 24)
      ) {
        consumedParaIds.add(p.id);
        capContinuationParas.push(p);
        capTailBot = Math.max(capTailBot, p.bbox.y + p.bbox.height);
      }
    }
    const combinedCaptionBbox = unionPtRects([
      cap.bbox,
      ...capContinuationParas.map((p) => p.bbox),
    ]);
    const combinedCaptionText = [
      cap.text.trim(),
      ...capContinuationParas.map((p) => p.text.trim()),
    ]
      .filter(Boolean)
      .join(" ");

    if (matchedClusters.length > 0) {
      for (const cl of matchedClusters) consumedClusterIds.add(cl.id);
      const graphicsBbox = unionPtRects(matchedClusters.map((c) => c.bbox));

      // Absorb short chart axis tick labels, legends, and subplot headers (a)(b)(c)
      const figBandTop = Math.min(graphicsBbox.y - 20, combinedCaptionBbox.y);
      const figBandBot = Math.max(
        graphicsBbox.y + graphicsBbox.height + 12,
        combinedCaptionBbox.y + combinedCaptionBbox.height,
      );
      const bandLeft = Math.min(graphicsBbox.x, combinedCaptionBbox.x) - 14;
      const bandRight = Math.max(
        graphicsBbox.x + graphicsBbox.width,
        combinedCaptionBbox.x + combinedCaptionBbox.width,
      ) + 14;

      const labelParas: PdfParagraph[] = [];
      for (const p of sortedParas) {
        if (consumedParaIds.has(p.id)) continue;
        if (p.bbox.y < ceilingY - 4) continue;
        if (parseFigureCaption(p.text) || parseTableCaption(p.text)) continue;
        if (isSubstantialProseCeiling(p)) continue;

        const insideVertical =
          p.bbox.y >= figBandTop && p.bbox.y + p.bbox.height <= figBandBot;
        const insideHorizontal =
          p.bbox.x + p.bbox.width >= bandLeft && p.bbox.x <= bandRight;

        if (insideVertical && insideHorizontal) {
          consumedParaIds.add(p.id);
          labelParas.push(p);
        }
      }

      // Also consume horizontal rules inside the figure (chart borders/axes)
      for (let i = 0; i < rules.length; i++) {
        if (consumedRuleIndices.has(i)) continue;
        const r = rules[i];
        if (
          r.y >= figBandTop &&
          r.y + r.height <= figBandBot &&
          r.x + r.width >= bandLeft &&
          r.x <= bandRight
        ) {
          consumedRuleIndices.add(i);
        }
      }

      const bbox = unionPtRects([
        graphicsBbox,
        combinedCaptionBbox,
        ...labelParas.map((p) => p.bbox),
      ]);
      results.push(
        makeElement(
          page,
          "figure",
          figCount++,
          bbox,
          [bbox],
          combinedCaptionText,
          inferColumn(bbox, pageWidthPt),
          "pdf-ink-refined",
          0.96,
          {
            title: info.title,
            label: info.label,
            caption: combinedCaptionText,
          },
        ),
      );
    } else {
      // Captioned figure with no vector graphics detected (still selectable as Figure)
      const col = inferColumn(combinedCaptionBbox, pageWidthPt);
      results.push(
        makeElement(
          page,
          "figure",
          figCount++,
          combinedCaptionBbox,
          [combinedCaptionBbox],
          combinedCaptionText,
          col,
          "tex-probe",
          0.85,
          {
            title: info.title,
            label: info.label,
            caption: combinedCaptionText,
          },
        ),
      );
    }
  }

  // -----------------------------------------------------------------------
  // 3. Uncaptioned Rule Tables (e.g. tables without parsed caption on top)
  // -----------------------------------------------------------------------
  const remainingRuleIndices = rules
    .map((_, i) => i)
    .filter((i) => !consumedRuleIndices.has(i) && rules[i].width >= 70 && rules[i].y >= 55);

  const usedInAutoTab = new Set<number>();
  for (let i = 0; i < remainingRuleIndices.length; i++) {
    const startIdx = remainingRuleIndices[i];
    if (usedInAutoTab.has(startIdx)) continue;
    const anchor = rules[startIdx];
    const group = [startIdx];
    for (let j = i + 1; j < remainingRuleIndices.length; j++) {
      const candIdx = remainingRuleIndices[j];
      if (usedInAutoTab.has(candIdx)) continue;
      const r = rules[candIdx];
      if (
        Math.abs(r.x - anchor.x) <= 24 &&
        Math.abs(r.width - anchor.width) <= 32
      ) {
        const prev = rules[group[group.length - 1]];
        if (Math.abs(r.y - prev.y) <= 240) {
          group.push(candIdx);
        }
      }
    }
    if (group.length < 2) continue;

    const rulesBbox = unionPtRects(group.map((idx) => rules[idx]));
    if (rulesBbox.height < 22) continue;

    const cellParas: PdfParagraph[] = [];
    for (const p of sortedParas) {
      if (consumedParaIds.has(p.id)) continue;
      if (
        p.bbox.y >= rulesBbox.y - 4 &&
        p.bbox.y + p.bbox.height <= rulesBbox.y + rulesBbox.height + 6 &&
        horizontalOverlapRatio(p.bbox, rulesBbox) > 0.2
      ) {
        cellParas.push(p);
      }
    }
    if (cellParas.length < 2) continue;
    const combinedText = formatTableCellText(undefined, cellParas);
    if (/^(?:Algorithm|Alg\.?)\b/i.test(combinedText)) continue;

    for (const idx of group) {
      usedInAutoTab.add(idx);
      consumedRuleIndices.add(idx);
    }
    for (const p of cellParas) consumedParaIds.add(p.id);

    const bbox = unionPtRects([rulesBbox, ...cellParas.map((p) => p.bbox)]);
    results.push(
      makeElement(
        page,
        "table",
        tabCount++,
        bbox,
        [bbox],
        combinedText,
        inferColumn(bbox, pageWidthPt),
        "pdf-ink-refined",
        0.88,
        { title: "Table", hasTabular: true },
      ),
    );
  }

  // -----------------------------------------------------------------------
  // 4. Uncaptioned Graphics Figures
  // -----------------------------------------------------------------------
  for (const cl of clusters) {
    if (consumedClusterIds.has(cl.id)) continue;
    if (cl.bbox.width < 60 || cl.bbox.height < 45) continue;
    consumedClusterIds.add(cl.id);

    const innerLabels: PdfParagraph[] = [];
    for (const p of sortedParas) {
      if (consumedParaIds.has(p.id)) continue;
      if (isSubstantialProseCeiling(p)) continue;
      if (
        overlapArea(p.bbox, {
          x: cl.bbox.x - 8,
          y: cl.bbox.y - 12,
          width: cl.bbox.width + 16,
          height: cl.bbox.height + 24,
        }) > 0
      ) {
        consumedParaIds.add(p.id);
        innerLabels.push(p);
      }
    }
    const bbox = unionPtRects([cl.bbox, ...innerLabels.map((p) => p.bbox)]);
    const labelText =
      innerLabels
        .map((p) => p.text.trim())
        .filter((t) => /[A-Za-z\u4e00-\u9fff]{3,}/.test(t))
        .slice(0, 6)
        .join(" ") || "Figure";
    results.push(
      makeElement(
        page,
        "figure",
        figCount++,
        bbox,
        [bbox],
        labelText,
        inferColumn(bbox, pageWidthPt),
        "pdf-ink-refined",
        0.86,
        { title: "Figure" },
      ),
    );
  }

  // -----------------------------------------------------------------------
  // 5. Equations (stacked display math blocks merged)
  // -----------------------------------------------------------------------
  const eqCandidates = sortedParas.filter(
    (p) => !consumedParaIds.has(p.id) && isLikelyEquationParagraph(p),
  );
  const eqVisited = new Set<string>();
  let eqCount = 0;

  for (let i = 0; i < eqCandidates.length; i++) {
    const seed = eqCandidates[i];
    if (eqVisited.has(seed.id)) continue;
    eqVisited.add(seed.id);
    const group: PdfParagraph[] = [seed];
    let groupBbox = seed.bbox;

    for (let j = i + 1; j < eqCandidates.length; j++) {
      const cand = eqCandidates[j];
      if (eqVisited.has(cand.id)) continue;
      if (cand.column !== seed.column && seed.column !== 0 && cand.column !== 0) {
        continue;
      }
      const vGap = axisGap(groupBbox.y, groupBbox.height, cand.bbox.y, cand.bbox.height);
      const hGap = axisGap(groupBbox.x, groupBbox.width, cand.bbox.x, cand.bbox.width);
      if (vGap <= 12 && hGap <= 90) {
        const mergedBox = unionPtRects([groupBbox, cand.bbox]);
        if (mergedBox.height > 110) continue;
        eqVisited.add(cand.id);
        group.push(cand);
        groupBbox = mergedBox;
      }
    }

    // Require either an equation tag, substantial size, or strong operator presence
    const combinedText = group
      .map((p) => p.text.trim())
      .filter(Boolean)
      .join(" ");
    if (!combinedText) continue;

    for (const p of group) consumedParaIds.add(p.id);
    const tagMatch = combinedText.match(EQUATION_TAG_RE);
    const title = tagMatch ? `Eq. (${tagMatch[1]})` : undefined;
    results.push(
      makeElement(
        page,
        "equation",
        eqCount++,
        groupBbox,
        [groupBbox],
        combinedText,
        inferColumn(groupBbox, pageWidthPt),
        "tex-probe",
        0.86,
        title ? { title } : undefined,
      ),
    );
  }

  // -----------------------------------------------------------------------
  // 6. Headings, Abstract, Lists, Paragraphs
  // -----------------------------------------------------------------------
  let absCount = 0;
  let headCount = 0;
  let listCount = 0;
  let paraCount = 0;

  const remainingParas = sortedParas.filter((p) => {
    if (consumedParaIds.has(p.id)) return false;
    const t = p.text.trim();
    if (!t) return false;
    // Skip tiny isolated single-char artifacts
    if (t.length === 1 && !/[A-Za-z0-9\u4e00-\u9fff]/.test(t)) return false;
    return true;
  });

  const multiLineBodies = remainingParas.filter(
    (cand) =>
      cand.lineRects.length >= 2 && cand.text.trim().length >= 30,
  );

  for (let i = 0; i < remainingParas.length; i++) {
    const p = remainingParas[i];
    if (consumedParaIds.has(p.id)) continue;

    const trimmed = p.text.trim();

    // Abstract section: pair "Abstract" heading with its immediately following prose paragraph(s)
    if (ABSTRACT_HEADING_RE.test(trimmed)) {
      consumedParaIds.add(p.id);
      const absGroup: PdfParagraph[] = [p];
      let lastBot = p.bbox.y + p.bbox.height;
      for (let j = i + 1; j < remainingParas.length; j++) {
        const next = remainingParas[j];
        if (consumedParaIds.has(next.id)) continue;
        if (next.column !== p.column && p.column !== 0 && next.column !== 0) {
          continue;
        }
        if (next.kind === "heading" || isExplicitHeadingText(next.text.trim())) {
          break;
        }
        if (next.bbox.y - lastBot > 28) break;
        consumedParaIds.add(next.id);
        absGroup.push(next);
        lastBot = Math.max(lastBot, next.bbox.y + next.bbox.height);
      }
      const lineRects = absGroup.flatMap((g) => g.lineRects);
      const bbox = unionPtRects(absGroup.map((g) => g.bbox));
      const fullText = absGroup.map((g) => g.text.trim()).join("\n\n");
      results.push(
        makeElement(
          page,
          "abstract",
          absCount++,
          bbox,
          lineRects,
          fullText,
          inferColumn(bbox, pageWidthPt),
          "tex-probe",
          0.92,
          { title: "Abstract" },
        ),
      );
      continue;
    }

    // Inline "Abstract." prefix at start of paragraph
    if (/^(?:Abstract|摘要)\s*[.—:\-]\s+\S/i.test(trimmed)) {
      consumedParaIds.add(p.id);
      results.push(
        makeElement(
          page,
          "abstract",
          absCount++,
          p.bbox,
          p.lineRects,
          trimmed,
          paraColumn(p.column),
          "tex-probe",
          0.9,
          { title: "Abstract" },
        ),
      );
      continue;
    }

    // Headings
    if (p.kind === "heading" || isExplicitHeadingText(trimmed)) {
      consumedParaIds.add(p.id);
      results.push(
        makeElement(
          page,
          "heading",
          headCount++,
          p.bbox,
          p.lineRects,
          trimmed,
          paraColumn(p.column),
          "tex-probe",
          0.9,
          { title: trimmed.slice(0, 48) },
        ),
      );
      continue;
    }

    // Bullet / numbered list item (each item is its own clickable element)
    if (LIST_ITEM_RE.test(trimmed)) {
      consumedParaIds.add(p.id);
      results.push(
        makeElement(
          page,
          "list",
          listCount++,
          p.bbox,
          p.lineRects,
          trimmed,
          paraColumn(p.column),
          "tex-probe",
          0.86,
        ),
      );
      continue;
    }

    // Suppress isolated tiny inline math superscript/subscript tokens next to multi-line prose
    const isTinyMathFragment =
      trimmed.length <= 16 &&
      p.lineRects.length === 1 &&
      p.bbox.width < 95 &&
      p.bbox.height <= 14 &&
      multiLineBodies.some(
        (body) =>
          body.id !== p.id &&
          (body.column === p.column || body.column === 0 || p.column === 0) &&
          p.bbox.y >= body.bbox.y - 5 &&
          p.bbox.y + p.bbox.height <= body.bbox.y + body.bbox.height + 5 &&
          axisGap(body.bbox.x, body.bbox.width, p.bbox.x, p.bbox.width) <= 24,
      );
    if (isTinyMathFragment) {
      consumedParaIds.add(p.id);
      continue;
    }

    // Body paragraphs
    consumedParaIds.add(p.id);
    results.push(
      makeElement(
        page,
        "paragraph",
        paraCount++,
        p.bbox,
        p.lineRects,
        trimmed,
        paraColumn(p.column),
        "tex-probe",
        0.88,
      ),
    );
  }

  // Deterministic visual reading order: top-to-bottom, left-to-right
  results.sort((a, b) => {
    const ba = a.bboxByPage[page];
    const bb = b.bboxByPage[page];
    if (!ba || !bb) return 0;
    const dy = ba.yPt - bb.yPt;
    if (Math.abs(dy) <= 4) return ba.xPt - bb.xPt;
    return dy;
  });

  return results;
}

/** A LaTeX-backed element as served by the synctex-bridge (no reader-only fields). */
export type SourceBackedElement = Omit<
  ReaderSemanticElement,
  "text" | "column" | "caption" | "ptRects"
>;

function rectsOnPage(el: SourceBackedElement, page: number): PdfRectPt[] {
  return el.rects.filter((r) => r.page === page && r.widthPt > 0 && r.heightPt > 0);
}

/** Pages on which a source-backed element has geometry. */
export function sourceElementPages(elements: ReadonlyArray<SourceBackedElement>): Set<number> {
  const pages = new Set<number>();
  for (const el of elements) for (const r of el.rects) pages.add(r.page);
  return pages;
}

/**
 * Converts LaTeX-backed elements (source lines + PDF geometry) into Read Mode
 * elements for one page. Text, columns and captions come from the PDF text layer,
 * so Copy / Highlight / Ask Pi behave the same as for inferred elements while the
 * element identity (kind, file, line range, label) comes from the source.
 *
 * Elements spanning several pages yield one element per page; the id of those
 * carries a `#p<page>` suffix to stay unique.
 */
export function buildReaderElementsFromSource(
  sourceElements: ReadonlyArray<SourceBackedElement>,
  layout: PageTextLayout,
): ReaderSemanticElement[] {
  const page = layout.page;
  const out: ReaderSemanticElement[] = [];

  const captionFor = (kind: "figure" | "table", bbox: PtRect): PdfParagraph | null => {
    const parse = kind === "figure" ? parseFigureCaption : parseTableCaption;
    let best: { para: PdfParagraph; gap: number } | null = null;
    for (const para of layout.paragraphs) {
      if (!parse(para.text)) continue;
      if (horizontalOverlapRatio(para.bbox, bbox) < 0.5) continue;
      const gap = axisGap(para.bbox.y, para.bbox.height, bbox.y, bbox.height);
      if (gap > 40) continue;
      if (!best || gap < best.gap) best = { para, gap };
    }
    return best ? best.para : null;
  };

  for (const el of sourceElements) {
    const onPage = rectsOnPage(el, page);
    if (onPage.length === 0) continue;
    const ptRects: PtRect[] = onPage.map((r) => ({
      x: r.xPt,
      y: r.yPt,
      width: r.widthPt,
      height: r.heightPt,
    }));
    const bboxPdf = el.bboxByPage[page];
    const bbox: PtRect = bboxPdf
      ? { x: bboxPdf.xPt, y: bboxPdf.yPt, width: bboxPdf.widthPt, height: bboxPdf.heightPt }
      : unionPtRects(ptRects);

    let text = ptRects
      .map((r) => extractTextInRect(layout, r))
      .filter(Boolean)
      .join("\n")
      .trim();
    let caption: string | undefined;
    if (el.kind === "figure" || el.kind === "table") {
      const cap = captionFor(el.kind, bbox);
      if (cap) {
        caption = cap.text.trim();
        if (!text) text = caption;
      }
    }

    const multiPage = new Set(el.rects.map((r) => r.page)).size > 1;
    out.push({
      ...el,
      id: multiPage ? `${el.id}#p${page}` : el.id,
      rects: onPage,
      bboxByPage: { [page]: toPdfRectPt(page, bbox) },
      text,
      column: inferColumn(bbox, layout.widthPt),
      ...(caption ? { caption } : {}),
      ptRects,
    });
  }
  return out;
}
