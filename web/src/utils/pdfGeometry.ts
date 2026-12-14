import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import type {
  PdfRectPt,
  SemanticElement,
  SemanticElementKind,
} from "../../../sdk/latex-semantics";

export interface PagePdfInk {
  page: number;
  widthPt: number;
  heightPt: number;
  graphics: PdfRectPt[];
  horizontalRules: PdfRectPt[];
}

type Mat6 = [number, number, number, number, number, number];

function mulMat6(m1: Mat6, m2: Mat6): Mat6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function toNumTuple(val: unknown, len: number): number[] | null {
  if (!val || typeof val !== "object") return null;
  const arr = val as ArrayLike<number>;
  const out: number[] = [];
  for (let i = 0; i < len; i++) {
    const n = Number(arr[i]);
    if (!Number.isFinite(n)) return null;
    out.push(n);
  }
  return out;
}

function transformBbox(
  ctm: Mat6,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  page: number,
): PdfRectPt {
  const pts: Array<[number, number]> = [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    const tx = ctm[0] * x + ctm[2] * y + ctm[4];
    const ty = ctm[1] * x + ctm[3] * y + ctm[5];
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
  }
  return {
    page,
    xPt: minX,
    yPt: minY,
    widthPt: Math.max(0, maxX - minX),
    heightPt: Math.max(0, maxY - minY),
  };
}

function clampRectToPage(
  rect: PdfRectPt,
  pageW: number,
  pageH: number,
): PdfRectPt | null {
  const x0 = Math.max(0, Math.min(pageW, rect.xPt));
  const y0 = Math.max(0, Math.min(pageH, rect.yPt));
  const x1 = Math.max(0, Math.min(pageW, rect.xPt + rect.widthPt));
  const y1 = Math.max(0, Math.min(pageH, rect.yPt + rect.heightPt));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0.5 && h <= 0.5) return null;
  return {
    page: rect.page,
    xPt: x0,
    yPt: y0,
    widthPt: w,
    heightPt: h,
  };
}

/**
 * Extract rendered bitmap/vector XObject bounding boxes and crisp horizontal
 * table rules from a single PDF.js page via getOperatorList().
 */
export async function extractPagePdfInk(
  page: pdfjsLib.PDFPageProxy,
): Promise<PagePdfInk> {
  const vp = page.getViewport({ scale: 1 });
  const pageNum = page.pageNumber;
  const graphics: PdfRectPt[] = [];
  const horizontalRules: PdfRectPt[] = [];

  try {
    const opList = await page.getOperatorList();
    const OPS = pdfjsLib.OPS;
    const baseMat = (vp.transform as Mat6) || [1, 0, 0, -1, 0, vp.height];
    const stack: Mat6[] = [[...baseMat]];
    let formDepth = 0;

    const currentCtm = (): Mat6 => stack[stack.length - 1] || baseMat;

    const pushGraphicIfSignificant = (rawRect: PdfRectPt) => {
      const rect = clampRectToPage(rawRect, vp.width, vp.height);
      if (!rect) return;
      // Ignore tiny glyph-sized marks and full-page white backgrounds
      if (rect.widthPt < 8 || rect.heightPt < 8) return;
      if (rect.widthPt > vp.width * 0.96 && rect.heightPt > vp.height * 0.96) {
        return;
      }
      graphics.push(rect);
    };

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i] as unknown[];

      if (fn === OPS.save) {
        stack.push([...currentCtm()]);
      } else if (fn === OPS.restore) {
        if (stack.length > 1) stack.pop();
      } else if (fn === OPS.transform) {
        const m = toNumTuple(args, 6) as Mat6 | null;
        if (m) {
          stack[stack.length - 1] = mulMat6(currentCtm(), m);
        }
      } else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageXObjectRepeat
      ) {
        const r = transformBbox(currentCtm(), 0, 0, 1, 1, pageNum);
        pushGraphicIfSignificant(r);
      } else if (fn === OPS.paintFormXObjectBegin) {
        stack.push([...currentCtm()]);
        const m = toNumTuple(args?.[0], 6) as Mat6 | null;
        if (m) {
          stack[stack.length - 1] = mulMat6(currentCtm(), m);
        }
        const bbox = toNumTuple(args?.[1], 4);
        if (bbox && formDepth === 0) {
          const r = transformBbox(
            currentCtm(),
            bbox[0],
            bbox[1],
            bbox[2],
            bbox[3],
            pageNum,
          );
          pushGraphicIfSignificant(r);
        }
        formDepth++;
      } else if (fn === OPS.paintFormXObjectEnd) {
        if (formDepth > 0) formDepth--;
        if (stack.length > 1) stack.pop();
      } else if (fn === OPS.constructPath && formDepth === 0) {
        // In PDF.js v5 args[2] holds precomputed path bbox [minX, minY, maxX, maxY]
        const minMax = toNumTuple(args?.[2], 4);
        if (minMax) {
          const r = clampRectToPage(
            transformBbox(
              currentCtm(),
              minMax[0],
              minMax[1],
              minMax[2],
              minMax[3],
              pageNum,
            ),
            vp.width,
            vp.height,
          );
          if (r) {
            if (r.widthPt >= 30 && r.heightPt <= 3.5) {
              horizontalRules.push(r);
            } else if (r.widthPt >= 24 && r.heightPt >= 24) {
              pushGraphicIfSignificant(r);
            }
          }
        }
      }
    }
  } catch {
    // Gracefully degrade to SyncTeX geometry if OperatorList fails on malformed PDF
  }

  return {
    page: pageNum,
    widthPt: vp.width,
    heightPt: vp.height,
    graphics,
    horizontalRules,
  };
}

function horizOverlap(a: PdfRectPt, b: PdfRectPt): number {
  const start = Math.max(a.xPt, b.xPt);
  const end = Math.min(a.xPt + a.widthPt, b.xPt + b.widthPt);
  return Math.max(0, end - start);
}

function unionRectList(rects: PdfRectPt[], page: number): PdfRectPt | null {
  if (rects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.xPt);
    minY = Math.min(minY, r.yPt);
    maxX = Math.max(maxX, r.xPt + r.widthPt);
    maxY = Math.max(maxY, r.yPt + r.heightPt);
  }
  return {
    page,
    xPt: minX,
    yPt: minY,
    widthPt: Math.max(4, maxX - minX),
    heightPt: Math.max(8, maxY - minY),
  };
}

/**
 * Snap figure & table element rectangles cleanly to rendered PDF XObjects and
 * booktabs rules on the given page.
 */
export function refinePageElementsWithInk(
  elements: SemanticElement[],
  pageNumber: number,
  ink: PagePdfInk,
): SemanticElement[] {
  return elements.map((el) => {
    if (el.kind !== "figure" && el.kind !== "table") return el;
    const onPage = el.rects.filter((r) => r.page === pageNumber);
    if (onPage.length === 0) return el;

    const bbox = el.bboxByPage[pageNumber] || unionRectList(onPage, pageNumber);
    if (!bbox) return el;

    if (el.kind === "figure" && ink.graphics.length > 0) {
      const sameColumnGraphics = ink.graphics.filter((g) => {
        const overlapX = horizOverlap(g, bbox);
        const minW = Math.min(g.widthPt, bbox.widthPt);
        return (
          overlapX >= minW * 0.25 ||
          (g.xPt >= bbox.xPt - 24 &&
            g.xPt + g.widthPt <= bbox.xPt + bbox.widthPt + 24)
        );
      });

      const gapYOf = (g: PdfRectPt): number =>
        g.yPt + g.heightPt < bbox.yPt
          ? bbox.yPt - (g.yPt + g.heightPt)
          : g.yPt > bbox.yPt + bbox.heightPt
            ? g.yPt - (bbox.yPt + bbox.heightPt)
            : 0;

      const tightMatched = sameColumnGraphics.filter((g) => gapYOf(g) <= 12);
      const matched =
        tightMatched.length > 0
          ? tightMatched
          : sameColumnGraphics.filter((g) => gapYOf(g) <= 48);

      if (matched.length === 0) return el;

      const unioned = unionRectList([...onPage, ...matched], pageNumber);
      const clamped = unioned
        ? clampRectToPage(unioned, ink.widthPt, ink.heightPt)
        : null;
      if (!clamped) return el;

      const otherPages = el.rects.filter((r) => r.page !== pageNumber);
      return {
        ...el,
        rects: [...otherPages, clamped],
        bboxByPage: { ...el.bboxByPage, [pageNumber]: clamped },
        geometrySource: "pdf-ink-refined",
        confidence: Math.max(el.confidence, 0.97),
      };
    }

    if (el.kind === "table" && ink.horizontalRules.length > 0) {
      const matchedRules = ink.horizontalRules.filter((rule) => {
        const overlapX = horizOverlap(rule, bbox);
        if (overlapX < Math.min(rule.widthPt, bbox.widthPt) * 0.4) return false;
        return (
          rule.yPt >= bbox.yPt - 14 &&
          rule.yPt + rule.heightPt <= bbox.yPt + bbox.heightPt + 14
        );
      });

      if (matchedRules.length === 0) return el;

      let minX = bbox.xPt;
      let minY = bbox.yPt;
      let maxX = bbox.xPt + bbox.widthPt;
      let maxY = bbox.yPt + bbox.heightPt;
      for (const r of matchedRules) {
        minX = Math.min(minX, r.xPt);
        maxX = Math.max(maxX, r.xPt + r.widthPt);
        minY = Math.min(minY, r.yPt - 2);
        maxY = Math.max(maxY, r.yPt + r.heightPt + 2);
      }

      const clamped = clampRectToPage(
        {
          page: pageNumber,
          xPt: minX,
          yPt: minY,
          widthPt: maxX - minX,
          heightPt: maxY - minY,
        },
        ink.widthPt,
        ink.heightPt,
      );
      if (!clamped) return el;

      const otherPages = el.rects.filter((r) => r.page !== pageNumber);
      return {
        ...el,
        rects: [...otherPages, clamped],
        bboxByPage: { ...el.bboxByPage, [pageNumber]: clamped },
        geometrySource: "pdf-ink-refined",
        confidence: Math.max(el.confidence, 0.97),
      };
    }

    return el;
  });
}

const STRUCTURED_PRIORITY_KINDS = new Set<SemanticElementKind>([
  "figure",
  "table",
  "equation",
]);

/**
 * Spatial hit-test on SemanticElement rects for a given page coordinate.
 */
export function hitTestPageElements(
  elements: SemanticElement[],
  page: number,
  xPt: number,
  yPt: number,
  tolerancePt = 3,
): SemanticElement | null {
  interface Candidate {
    el: SemanticElement;
    strict: boolean;
    area: number;
    dist: number;
    structured: boolean;
  }

  const hits: Candidate[] = [];
  let nearest: Candidate | null = null;

  for (const el of elements) {
    for (const r of el.rects) {
      if (r.page !== page) continue;
      const strict =
        xPt >= r.xPt &&
        xPt <= r.xPt + r.widthPt &&
        yPt >= r.yPt &&
        yPt <= r.yPt + r.heightPt;
      const padded =
        xPt >= r.xPt - tolerancePt &&
        xPt <= r.xPt + r.widthPt + tolerancePt &&
        yPt >= r.yPt - tolerancePt &&
        yPt <= r.yPt + r.heightPt + tolerancePt;

      const dx =
        xPt < r.xPt
          ? r.xPt - xPt
          : xPt > r.xPt + r.widthPt
            ? xPt - (r.xPt + r.widthPt)
            : 0;
      const dy =
        yPt < r.yPt
          ? r.yPt - yPt
          : yPt > r.yPt + r.heightPt
            ? yPt - (r.yPt + r.heightPt)
            : 0;
      const dist = dx + dy;
      const area = Math.max(1, r.widthPt * r.heightPt);
      const structured = STRUCTURED_PRIORITY_KINDS.has(el.kind);

      if (strict || padded) {
        hits.push({ el, strict, area, dist, structured });
      } else if (dist <= 16) {
        if (
          !nearest ||
          dist < nearest.dist ||
          (dist === nearest.dist && area < nearest.area)
        ) {
          nearest = { el, strict: false, area, dist, structured };
        }
      }
    }
  }

  if (hits.length > 0) {
    hits.sort((a, b) => {
      if (a.strict !== b.strict) return a.strict ? -1 : 1;
      if (a.structured !== b.structured) return a.structured ? -1 : 1;
      return a.area - b.area;
    });
    return hits[0].el;
  }

  return nearest ? nearest.el : null;
}

/**
 * Find all semantic elements on a PDF page overlapping any of the given PtRect boxes,
 * deduplicated and sorted in source-file order (file, startLine, endLine).
 */
export function findElementsOverlappingRects(
  elements: SemanticElement[],
  pageNumber: number,
  rectsPt: Array<{ x: number; y: number; width: number; height: number }>,
  tolerancePt = 2,
): SemanticElement[] {
  if (elements.length === 0 || rectsPt.length === 0) return [];
  const seen = new Set<string>();
  const matched: SemanticElement[] = [];

  for (const el of elements) {
    if (seen.has(el.id)) continue;
    let overlaps = false;
    for (const r of el.rects) {
      if (r.page !== pageNumber) continue;
      for (const box of rectsPt) {
        if (
          box.x - tolerancePt <= r.xPt + r.widthPt &&
          box.x + box.width + tolerancePt >= r.xPt &&
          box.y - tolerancePt <= r.yPt + r.heightPt &&
          box.y + box.height + tolerancePt >= r.yPt
        ) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) break;
    }
    if (overlaps) {
      seen.add(el.id);
      matched.push(el);
    }
  }

  return matched.sort((a, b) => {
    const fileCmp = a.file.localeCompare(b.file);
    if (fileCmp !== 0) return fileCmp;
    if (a.startLine !== b.startLine) return a.startLine - b.startLine;
    return a.endLine - b.endLine;
  });
}
