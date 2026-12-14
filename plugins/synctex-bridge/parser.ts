import zlib from "node:zlib";
import path from "node:path";
import {
  parseLatexSemanticBlocks,
  type DocumentSemanticMap,
  type LatexSemanticBlock,
  type PdfRectPt,
  type ProbeAnchor,
  type SemanticElement,
  type SemanticElementKind,
  type SemanticFingerprint,
} from "../../sdk/latex-semantics.ts";
import {
  alignBlocksToPdfText,
  buildPdfTextStream,
  type PdfTextPage,
} from "./text-align.ts";

export type SyncTexBoxKind =
  | "hbox"
  | "vbox"
  | "void-hbox"
  | "void-vbox"
  | "kern"
  | "point";

export interface SyncTexBoxNode {
  id: number;
  kind: SyncTexBoxKind;
  tag: number;
  line: number;
  page: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
  depth: number;
  parentId: number | null;
  childrenIds: number[];
  isPageFrame: boolean;
}

export interface SyncTexIndex {
  inputs: Map<number, string>;
  nodesById: SyncTexBoxNode[];
  nodesByPage: Map<number, SyncTexBoxNode[]>;
  nodesByTagLine: Map<string, SyncTexBoxNode[]>;
  workspaceRoot: string;
  pageDimensions: Map<number, { widthPt: number; heightPt: number }>;
}

export interface SyncTexForwardMatch {
  page: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
  file: string;
  line: number;
  rects?: PdfRectPt[];
  elementId?: string;
  elementKind?: SemanticElementKind;
  startLine?: number;
  endLine?: number;
}

export interface SyncTexInverseMatch {
  file: string;
  line: number;
  page: number;
  elementId?: string;
  elementKind?: SemanticElementKind;
  startLine?: number;
  endLine?: number;
  fromOffset?: number;
  toOffset?: number;
  rects?: PdfRectPt[];
  fingerprint?: SemanticFingerprint;
}

const TEX_PT_TO_PDF_BP = 72 / 72.27;
const SP_PER_PT = 65536;

function normalizePathSlashes(p: string): string {
  return p.split(path.sep).join("/").replace(/^\.\//, "");
}

function resolveRelInputPath(index: SyncTexIndex, tag: number): string | null {
  const raw = index.inputs.get(tag);
  if (!raw) return null;
  const rel = normalizePathSlashes(path.relative(index.workspaceRoot, raw));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel;
}

function findTagsForFile(index: SyncTexIndex, relFile: string): number[] {
  const targetNorm = normalizePathSlashes(relFile);
  const targetAbs = normalizePathSlashes(
    path.resolve(index.workspaceRoot, targetNorm),
  );
  const tags: number[] = [];

  for (const [tag, inputPath] of index.inputs.entries()) {
    const inputNorm = normalizePathSlashes(inputPath);
    const inputRel = normalizePathSlashes(
      path.relative(index.workspaceRoot, inputPath),
    );
    if (
      inputNorm === targetAbs ||
      inputNorm === targetNorm ||
      inputRel === targetNorm ||
      inputNorm.endsWith(`/${targetNorm}`)
    ) {
      tags.push(tag);
    }
  }
  return tags;
}

function computePageFrames(
  index: SyncTexIndex,
): void {
  for (const [page, pageNodes] of index.nodesByPage.entries()) {
    // First mark unscaled internal graphic transform boxes (children of zero-width
    // scaling hboxes emitted by XeTeX/Tectonic graphicx, which carry unscaled XObject coords).
    for (const n of pageNodes) {
      if (n.widthPt > 20 || n.heightPt > 20) {
        let p = n.parentId;
        let steps = 0;
        while (p !== null && steps < 6) {
          steps++;
          const parent = index.nodesById[p];
          if (!parent) break;
          if (
            parent.kind === "hbox" &&
            parent.widthPt <= 0.1 &&
            parent.heightPt > 20
          ) {
            n.isPageFrame = true;
            break;
          }
          p = parent.parentId;
        }
      }
    }

    let maxW = 0;
    let maxH = 0;
    for (const n of pageNodes) {
      if (n.isPageFrame) continue;
      if (n.depth <= 3) {
        if (n.widthPt > maxW) maxW = n.widthPt;
        if (n.heightPt > maxH) maxH = n.heightPt;
      }
    }
    if (maxW <= 0 || maxH <= 0) {
      for (const n of pageNodes) {
        if (n.isPageFrame) continue;
        if (n.widthPt > maxW) maxW = n.widthPt;
        if (n.heightPt > maxH) maxH = n.heightPt;
      }
    }
    index.pageDimensions.set(page, {
      widthPt: maxW || 612,
      heightPt: maxH || 792,
    });

    // Build quick subtree line/tag diversity helper bottom-up or lazily
    const collectSubtreeMeta = (
      root: SyncTexBoxNode,
    ): { files: Set<string>; lineSpanCount: number; hasTallVbox: boolean } => {
      const files = new Set<string>();
      const lines = new Set<string>();
      let hasTallVbox = false;
      const stack = [root.id];
      let steps = 0;
      while (stack.length > 0 && steps < 600) {
        steps++;
        const id = stack.pop()!;
        const node = index.nodesById[id];
        if (!node) continue;
        if (node.id !== root.id && node.kind === "vbox" && node.heightPt > 120) {
          hasTallVbox = true;
        }
        const rel = resolveRelInputPath(index, node.tag);
        if (rel) {
          files.add(rel);
          lines.add(`${rel}:${node.line}`);
        }
        for (const cid of node.childrenIds) stack.push(cid);
      }
      return { files, lineSpanCount: lines.size, hasTallVbox };
    };

    for (const n of pageNodes) {
      if (n.isPageFrame) continue;
      const rel = resolveRelInputPath(index, n.tag);
      if (!rel) {
        n.isPageFrame = true;
        continue;
      }

      const isContainerKind = n.kind === "vbox" || n.kind === "hbox";
      if (!isContainerKind) continue;

      // Two-column column-wrapper / page output hboxes contain tall vboxes or span multiple lines,
      // whereas tall \includegraphics hboxes (>180pt) have a single source line and no tall vbox children.
      if (n.kind === "hbox" && n.heightPt > 180) {
        const sub = collectSubtreeMeta(n);
        if (
          sub.files.size > 1 ||
          sub.lineSpanCount > 2 ||
          sub.hasTallVbox ||
          (maxH > 0 && n.heightPt > maxH * 0.72)
        ) {
          n.isPageFrame = true;
        }
        continue;
      }

      if (n.kind === "vbox" && maxH > 0 && n.heightPt > maxH * 0.68) {
        const sub = collectSubtreeMeta(n);
        if (
          sub.files.size > 1 ||
          sub.lineSpanCount > 15 ||
          (n.depth <= 2 && n.widthPt > maxW * 0.7)
        ) {
          n.isPageFrame = true;
        }
      }
    }
  }
}

/**
 * Parse a SyncTeX (.synctex or .synctex.gz) buffer while faithfully preserving
 * the full box nesting hierarchy (`(`...`)` and `[`...`]`), real `h`/`v`/`k`
 * dimensions, and zero-area `x`/`g` points without artificial box inflation.
 */
export function parseSyncTexBuffer(
  gzBuffer: Uint8Array,
  workspaceRoot: string,
): SyncTexIndex {
  const isGzip =
    gzBuffer.length >= 2 && gzBuffer[0] === 0x1f && gzBuffer[1] === 0x8b;
  const rawText = isGzip
    ? zlib.gunzipSync(gzBuffer).toString("utf8")
    : Buffer.from(gzBuffer).toString("utf8");

  const inputs = new Map<number, string>();
  const nodesById: SyncTexBoxNode[] = [];
  const nodesByPage = new Map<number, SyncTexBoxNode[]>();
  const nodesByTagLine = new Map<string, SyncTexBoxNode[]>();
  const pageDimensions = new Map<number, { widthPt: number; heightPt: number }>();

  let unit = 1;
  let magnification = 1000;
  let xOffsetSp = 0;
  let yOffsetSp = 0;
  let currentPage = 0;
  let containerStack: number[] = [];

  const toPt = (val: number, offset = 0): number =>
    (((val * unit * magnification) / 1000 + offset) / SP_PER_PT) *
    TEX_PT_TO_PDF_BP;

  const addNode = (
    partial: Omit<
      SyncTexBoxNode,
      "id" | "depth" | "parentId" | "childrenIds" | "isPageFrame"
    >,
  ): SyncTexBoxNode => {
    const id = nodesById.length;
    const parentId =
      containerStack.length > 0
        ? containerStack[containerStack.length - 1]
        : null;
    const node: SyncTexBoxNode = {
      ...partial,
      id,
      depth: containerStack.length,
      parentId,
      childrenIds: [],
      isPageFrame: false,
    };
    nodesById.push(node);
    if (parentId !== null && nodesById[parentId]) {
      nodesById[parentId].childrenIds.push(id);
    }

    let pageList = nodesByPage.get(node.page);
    if (!pageList) {
      pageList = [];
      nodesByPage.set(node.page, pageList);
    }
    pageList.push(node);

    const key = `${node.tag}:${node.line}`;
    let lineList = nodesByTagLine.get(key);
    if (!lineList) {
      lineList = [];
      nodesByTagLine.set(key, lineList);
    }
    lineList.push(node);
    return node;
  };

  const popMatching = (expectedKind: "hbox" | "vbox") => {
    for (let i = containerStack.length - 1; i >= 0; i--) {
      if (nodesById[containerStack[i]]?.kind === expectedKind) {
        containerStack.length = i;
        return;
      }
    }
  };

  const lines = rawText.split(/\r?\n/);
  for (const line of lines) {
    if (!line) continue;

    if (line.startsWith("Input:")) {
      const firstColon = line.indexOf(":");
      const secondColon = line.indexOf(":", firstColon + 1);
      if (secondColon !== -1) {
        const tag = Number(line.slice(firstColon + 1, secondColon));
        const filePath = line.slice(secondColon + 1).trim();
        if (tag && filePath) {
          inputs.set(tag, filePath);
        }
      }
      continue;
    }

    if (line.startsWith("Magnification:")) {
      magnification = Number(line.slice(14)) || 1000;
      continue;
    }
    if (line.startsWith("Unit:")) {
      unit = Number(line.slice(5)) || 1;
      continue;
    }
    if (line.startsWith("X Offset:")) {
      xOffsetSp = Number(line.slice(9)) || 0;
      continue;
    }
    if (line.startsWith("Y Offset:")) {
      yOffsetSp = Number(line.slice(9)) || 0;
      continue;
    }

    if (line[0] === "{") {
      const pageNum = Number(line.slice(1));
      if (pageNum > 0) {
        currentPage = pageNum;
        containerStack = [];
      }
      continue;
    }
    if (line[0] === "}") {
      currentPage = 0;
      containerStack = [];
      continue;
    }
    if (currentPage <= 0) continue;

    const prefix = line[0];
    if (prefix === ")") {
      popMatching("hbox");
      continue;
    }
    if (prefix === "]") {
      popMatching("vbox");
      continue;
    }

    if (
      prefix === "(" ||
      prefix === "[" ||
      prefix === "h" ||
      prefix === "v" ||
      prefix === "x" ||
      prefix === "k" ||
      prefix === "g" ||
      prefix === "$"
    ) {
      const parts = line.slice(1).split(":");
      if (parts.length < 2) continue;
      const tagLine = parts[0].split(",");
      const coords = parts[1].split(",");
      const tag = Number(tagLine[0]);
      const lineNum = Number(tagLine[1]);
      const h = Number(coords[0]);
      const v = Number(coords[1]);
      if (
        !Number.isFinite(tag) ||
        !Number.isFinite(lineNum) ||
        !Number.isFinite(h) ||
        !Number.isFinite(v)
      ) {
        continue;
      }

      if (
        (prefix === "(" || prefix === "[" || prefix === "h" || prefix === "v") &&
        parts.length >= 3
      ) {
        const dims = parts[2].split(",");
        const w = Number(dims[0]) || 0;
        const height = Number(dims[1]) || 0;
        const depth = Number(dims[2]) || 0;
        const xPt = toPt(h, xOffsetSp);
        const baselinePt = toPt(v, yOffsetSp);
        const heightAbovePt = toPt(Math.max(0, height));
        const depthBelowPt = toPt(Math.max(0, depth));
        const widthPt = Math.max(0, toPt(w));
        const totalHeightPt = Math.max(0, heightAbovePt + depthBelowPt);

        const kind: SyncTexBoxKind =
          prefix === "("
            ? "hbox"
            : prefix === "["
              ? "vbox"
              : prefix === "h"
                ? "void-hbox"
                : "void-vbox";

        const node = addNode({
          kind,
          tag,
          line: lineNum,
          page: currentPage,
          xPt,
          yPt: baselinePt - heightAbovePt,
          widthPt,
          heightPt: totalHeightPt,
        });

        if (prefix === "(" || prefix === "[") {
          containerStack.push(node.id);
        }
      } else if (prefix === "k" && parts.length >= 3) {
        const w = Number(parts[2]) || 0;
        const widthPt = Math.max(0, toPt(w));
        const rightXPt = toPt(h, xOffsetSp);
        addNode({
          kind: "kern",
          tag,
          line: lineNum,
          page: currentPage,
          xPt: rightXPt - widthPt,
          yPt: toPt(v, yOffsetSp) - 8,
          widthPt,
          heightPt: 10,
        });
      } else {
        // Point nodes (x / g / $): zero width & height; never fabricate 220pt boxes
        addNode({
          kind: "point",
          tag,
          line: lineNum,
          page: currentPage,
          xPt: toPt(h, xOffsetSp),
          yPt: toPt(v, yOffsetSp),
          widthPt: 0,
          heightPt: 0,
        });
      }
    }
  }

  const index: SyncTexIndex = {
    inputs,
    nodesById,
    nodesByPage,
    nodesByTagLine,
    workspaceRoot: path.resolve(workspaceRoot),
    pageDimensions,
  };

  computePageFrames(index);
  return index;
}

type ColumnBand = "left" | "right" | "full";

interface PageColumnLayout {
  isTwoColumn: boolean;
  gutterCenterX: number;
  gutterLeftX: number;
  gutterRightX: number;
}

function detectPageColumns(
  index: SyncTexIndex,
  page: number,
): PageColumnLayout {
  const pageNodes = index.nodesByPage.get(page) || [];
  const pageDim = index.pageDimensions.get(page) || {
    widthPt: 612,
    heightPt: 792,
  };
  const pageW = Math.max(300, pageDim.widthPt);

  // Collect line-sized hboxes from workspace files
  const lineBoxes = pageNodes.filter(
    (n) =>
      !n.isPageFrame &&
      (n.kind === "hbox" || n.kind === "void-hbox") &&
      n.widthPt >= 40 &&
      n.widthPt <= pageW * 0.65 &&
      n.heightPt >= 4 &&
      n.heightPt <= 26 &&
      resolveRelInputPath(index, n.tag) !== null,
  );

  if (lineBoxes.length < 4) {
    return {
      isTwoColumn: false,
      gutterCenterX: pageW / 2,
      gutterLeftX: pageW / 2,
      gutterRightX: pageW / 2,
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  for (const b of lineBoxes) {
    if (b.xPt < minX) minX = b.xPt;
    if (b.xPt + b.widthPt > maxX) maxX = b.xPt + b.widthPt;
  }

  const contentSpan = maxX - minX;
  if (contentSpan < 260) {
    return {
      isTwoColumn: false,
      gutterCenterX: (minX + maxX) / 2,
      gutterLeftX: (minX + maxX) / 2,
      gutterRightX: (minX + maxX) / 2,
    };
  }

  const mid = (minX + maxX) / 2;
  let leftMaxRight = -Infinity;
  let rightMinLeft = Infinity;
  let leftCount = 0;
  let rightCount = 0;

  for (const b of lineBoxes) {
    const bRight = b.xPt + b.widthPt;
    if (bRight <= mid + 6) {
      leftCount++;
      if (bRight > leftMaxRight) leftMaxRight = bRight;
    } else if (b.xPt >= mid - 6) {
      rightCount++;
      if (b.xPt < rightMinLeft) rightMinLeft = b.xPt;
    }
  }

  if (
    leftCount >= 2 &&
    rightCount >= 2 &&
    rightMinLeft - leftMaxRight >= 8
  ) {
    return {
      isTwoColumn: true,
      gutterCenterX: (leftMaxRight + rightMinLeft) / 2,
      gutterLeftX: leftMaxRight,
      gutterRightX: rightMinLeft,
    };
  }

  return {
    isTwoColumn: false,
    gutterCenterX: mid,
    gutterLeftX: mid,
    gutterRightX: mid,
  };
}

function classifyBoxColumn(
  box: Pick<PdfRectPt, "xPt" | "widthPt">,
  layout: PageColumnLayout,
): ColumnBand {
  if (!layout.isTwoColumn) return "full";
  const right = box.xPt + box.widthPt;
  if (right <= layout.gutterCenterX + 4) return "left";
  if (box.xPt >= layout.gutterCenterX - 4) return "right";
  return "full";
}

function unionRects(rects: PdfRectPt[]): PdfRectPt | null {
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
    page: rects[0].page,
    xPt: minX,
    yPt: minY,
    widthPt: Math.max(4, maxX - minX),
    heightPt: Math.max(8, maxY - minY),
  };
}

function isBoxContainedIn(
  inner: Pick<PdfRectPt, "page" | "xPt" | "yPt" | "widthPt" | "heightPt">,
  outer: Pick<PdfRectPt, "page" | "xPt" | "yPt" | "widthPt" | "heightPt">,
  tolPt = 2,
): boolean {
  if (inner.page !== outer.page) return false;
  const innerArea = Math.max(1, inner.widthPt * inner.heightPt);
  const outerArea = Math.max(1, outer.widthPt * outer.heightPt);
  if (outerArea <= innerArea * 1.05) return false;
  return (
    inner.xPt >= outer.xPt - tolPt &&
    inner.yPt >= outer.yPt - tolPt &&
    inner.xPt + inner.widthPt <= outer.xPt + outer.widthPt + tolPt &&
    inner.yPt + inner.heightPt <= outer.yPt + outer.heightPt + tolPt
  );
}

function rectOverlapCoverage(inner: PdfRectPt, outer: PdfRectPt): number {
  if (inner.page !== outer.page) return 0;
  const x0 = Math.max(inner.xPt, outer.xPt);
  const y0 = Math.max(inner.yPt, outer.yPt);
  const x1 = Math.min(inner.xPt + inner.widthPt, outer.xPt + outer.widthPt);
  const y1 = Math.min(inner.yPt + inner.heightPt, outer.yPt + outer.heightPt);
  if (x1 <= x0 || y1 <= y0) return 0;
  const innerArea = Math.max(1, inner.widthPt * inner.heightPt);
  return ((x1 - x0) * (y1 - y0)) / innerArea;
}

function pruneContainedRects(rects: PdfRectPt[]): PdfRectPt[] {
  if (rects.length <= 1) return rects;
  return rects.filter((r, idx) => {
    const rArea = Math.max(1, r.widthPt * r.heightPt);
    for (let j = 0; j < rects.length; j++) {
      if (j === idx) continue;
      const o = rects[j];
      if (o.page !== r.page) continue;
      const oArea = Math.max(1, o.widthPt * o.heightPt);
      if (oArea > rArea * 1.05 && rectOverlapCoverage(r, o) >= 0.85) {
        return false;
      }
    }
    return true;
  });
}

function clusterBoxesToRects(
  boxes: SyncTexBoxNode[],
  kind: SemanticElementKind | "raw",
  layoutsByPage: Map<number, PageColumnLayout>,
): PdfRectPt[] {
  if (boxes.length === 0) return [];

  const nonZero = boxes.filter((b) => b.widthPt > 0.5 || b.heightPt > 0.5);
  const rawPool = nonZero.length > 0 ? nonZero : boxes;

  // Strip nested inner sub-boxes (e.g. inline math/font hboxes inside a full-width
  // caption or heading line) before column-band bucketing so they cannot create
  // phantom split left/right highlight boxes inside a full-width rect.
  const pool =
    rawPool.length > 1
      ? rawPool.filter(
          (b, idx) =>
            !rawPool.some((other, j) => j !== idx && isBoxContainedIn(b, other)),
        )
      : rawPool;

  // Group by (page, columnBand)
  const groups = new Map<string, SyncTexBoxNode[]>();
  for (const b of pool) {
    const layout = layoutsByPage.get(b.page) || {
      isTwoColumn: false,
      gutterCenterX: 306,
      gutterLeftX: 306,
      gutterRightX: 306,
    };
    const band = classifyBoxColumn(b, layout);
    const key = `${b.page}:${band}`;
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(b);
  }

  const result: PdfRectPt[] = [];
  const sortedKeys = [...groups.keys()].sort((a, b) => {
    const [pa, ba] = a.split(":");
    const [pb, bb] = b.split(":");
    if (Number(pa) !== Number(pb)) return Number(pa) - Number(pb);
    const order: Record<string, number> = { full: 0, left: 1, right: 2 };
    return (order[ba] ?? 3) - (order[bb] ?? 3);
  });

  for (const key of sortedKeys) {
    const group = groups.get(key)!;
    group.sort((a, b) => a.yPt - b.yPt || a.xPt - b.xPt);

    const heights = group
      .map((b) => b.heightPt)
      .filter((h) => h >= 4 && h <= 30)
      .sort((a, b) => a - b);
    const medianH =
      heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 10;
    const maxGap =
      kind === "figure" || kind === "table"
        ? Math.max(28, medianH * 3)
        : Math.max(15, medianH * 1.85);

    let cur: PdfRectPt | null = null;
    for (const b of group) {
      const bW = Math.max(b.widthPt, b.kind === "point" ? 18 : 6);
      const bH = Math.max(b.heightPt, 8);
      const bRect: PdfRectPt = {
        page: b.page,
        xPt: b.xPt,
        yPt: b.yPt,
        widthPt: bW,
        heightPt: bH,
      };

      if (!cur) {
        cur = bRect;
        continue;
      }

      const curBottom = cur.yPt + cur.heightPt;
      const gapY = bRect.yPt - curBottom;
      if (gapY <= maxGap) {
        const minX = Math.min(cur.xPt, bRect.xPt);
        const minY = Math.min(cur.yPt, bRect.yPt);
        const maxX = Math.max(cur.xPt + cur.widthPt, bRect.xPt + bRect.widthPt);
        const maxY = Math.max(curBottom, bRect.yPt + bRect.heightPt);
        cur = {
          page: b.page,
          xPt: minX,
          yPt: minY,
          widthPt: maxX - minX,
          heightPt: maxY - minY,
        };
      } else {
        result.push(cur);
        cur = bRect;
      }
    }
    if (cur) result.push(cur);
  }

  return pruneContainedRects(result);
}

function collectSubtreeIds(index: SyncTexIndex, rootId: number): number[] {
  const out: number[] = [];
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    const node = index.nodesById[id];
    if (!node) continue;
    out.push(id);
    for (const cid of node.childrenIds) stack.push(cid);
  }
  return out;
}

function hasAnyVboxDescendant(
  index: SyncTexIndex,
  root: SyncTexBoxNode,
): boolean {
  const stack = [...root.childrenIds];
  let steps = 0;
  while (stack.length > 0 && steps < 400) {
    steps++;
    const id = stack.pop()!;
    const node = index.nodesById[id];
    if (!node || node.isPageFrame) continue;
    if (node.kind === "vbox" || node.kind === "void-vbox") return true;
    for (const cid of node.childrenIds) stack.push(cid);
  }
  return false;
}

function isPureGraphicHbox(
  index: SyncTexIndex,
  node: SyncTexBoxNode,
): boolean {
  if (node.isPageFrame) return false;
  if (node.kind !== "hbox" && node.kind !== "void-hbox") return false;
  if (node.heightPt < 35 || node.widthPt < 30) return false;
  return !hasAnyVboxDescendant(index, node);
}

function containsGraphicDescendant(
  index: SyncTexIndex,
  root: SyncTexBoxNode,
): boolean {
  if (isPureGraphicHbox(index, root)) return true;
  const stack = [...root.childrenIds];
  let steps = 0;
  while (stack.length > 0 && steps < 400) {
    steps++;
    const id = stack.pop()!;
    const node = index.nodesById[id];
    if (!node || node.isPageFrame) continue;
    if (isPureGraphicHbox(index, node)) return true;
    for (const cid of node.childrenIds) stack.push(cid);
  }
  return false;
}

/**
 * Isolate a figure/table block inside a TeX macro-argument wrapper such as
 * `\twocolumn[{ \maketitle \begin{center} \includegraphics ... \captionof{figure}{...} \end{center} }]`,
 * where TeX stamps every node inside the wrapper onto the closing delimiter line.
 */
function extractMacroWrapperNodes(
  index: SyncTexIndex,
  wrapperNodes: SyncTexBoxNode[],
  block: LatexSemanticBlock,
  claimedNodeIds: Set<number>,
): SyncTexBoxNode[] {
  const available = wrapperNodes.filter(
    (n) => !claimedNodeIds.has(n.id) && !n.isPageFrame,
  );
  if (available.length === 0) return [];

  // Find the top-level wrapper vbox and drill down single-child vbox wrappers
  // (e.g. \twocolumn outer vbox -> inner vbox holding [title, authors, spacer, graphic, caption]).
  const vboxes = available
    .filter((n) => n.kind === "vbox" && n.widthPt > 40 && n.heightPt > 20)
    .sort((a, b) => a.depth - b.depth || b.heightPt - a.heightPt);

  let container = vboxes[0] || null;
  while (container) {
    const directVboxChildren = container.childrenIds
      .map((id) => index.nodesById[id])
      .filter(
        (c): c is SyncTexBoxNode =>
          Boolean(c) &&
          !c.isPageFrame &&
          (c.kind === "vbox" || c.kind === "hbox") &&
          c.widthPt > 10 &&
          c.heightPt > 2,
      );
    if (
      directVboxChildren.length === 1 &&
      directVboxChildren[0].kind === "vbox"
    ) {
      container = directVboxChildren[0];
    } else {
      break;
    }
  }

  if (!container) return [];

  const allDirectChildren = container.childrenIds
    .map((id) => index.nodesById[id])
    .filter(
      (c): c is SyncTexBoxNode =>
        Boolean(c) && !c.isPageFrame && !claimedNodeIds.has(c.id),
    );

  const visibleChildren = allDirectChildren
    .filter(
      (c) =>
        (c.kind === "hbox" || c.kind === "void-hbox" || c.kind === "vbox") &&
        c.widthPt > 4 &&
        c.heightPt > 2,
    )
    .sort((a, b) => a.yPt - b.yPt);

  if (visibleChildren.length === 0) return [];

  if (!block.meta.hasPrecedingMaketitle) {
    return visibleChildren;
  }

  // Separate teaser graphic + caption from preceding \maketitle title/author boxes.
  if (block.kind === "figure") {
    let graphicIdx = visibleChildren.findIndex((c) =>
      containsGraphicDescendant(index, c),
    );

    if (graphicIdx === -1) {
      // Fallback for non-\includegraphics graphics (e.g. TikZ inside a vbox):
      // locate first visible child after an empty \begin{center} spacer following title/authors.
      let seenVisible = false;
      let sawSpacerAfterVisible = false;
      for (const child of allDirectChildren) {
        const isVis = child.widthPt > 4 && child.heightPt > 2;
        if (isVis) {
          if (sawSpacerAfterVisible) {
            graphicIdx = visibleChildren.findIndex((v) => v.id === child.id);
            break;
          }
          seenVisible = true;
        } else if (
          seenVisible &&
          child.kind === "hbox" &&
          child.widthPt > 40 &&
          child.heightPt <= 0.5
        ) {
          sawSpacerAfterVisible = true;
        }
      }
    }

    if (graphicIdx === -1 && visibleChildren.length >= 2) {
      // Secondary fallback: pick tallest non-title child (heightPt >= 60)
      let bestIdx = -1;
      let bestH = 60;
      for (let idx = 1; idx < visibleChildren.length; idx++) {
        if (visibleChildren[idx].heightPt >= bestH) {
          bestH = visibleChildren[idx].heightPt;
          bestIdx = idx;
        }
      }
      graphicIdx = bestIdx;
    }

    if (graphicIdx !== -1) {
      const startChildIdx =
        block.meta.captionBeforeGraphic && graphicIdx > 0
          ? graphicIdx - 1
          : graphicIdx;
      return visibleChildren.slice(startChildIdx);
    }
  } else if (block.kind === "table") {
    let seenVisible = false;
    let sawSpacerAfterVisible = false;
    for (const child of allDirectChildren) {
      const isVis = child.widthPt > 4 && child.heightPt > 2;
      if (isVis) {
        if (sawSpacerAfterVisible) {
          const splitIdx = visibleChildren.findIndex((v) => v.id === child.id);
          if (splitIdx !== -1) return visibleChildren.slice(splitIdx);
          break;
        }
        seenVisible = true;
      } else if (
        seenVisible &&
        child.kind === "hbox" &&
        child.widthPt > 40 &&
        child.heightPt <= 0.5
      ) {
        sawSpacerAfterVisible = true;
      }
    }
    // Fallback: split at largest vertical gap (>= 16pt) after title/author lines
    let maxGap = 16;
    let splitIdx = -1;
    for (let idx = 1; idx < visibleChildren.length; idx++) {
      const prev = visibleChildren[idx - 1];
      const gap = visibleChildren[idx].yPt - (prev.yPt + prev.heightPt);
      if (gap >= maxGap) {
        maxGap = gap;
        splitIdx = idx;
      }
    }
    if (splitIdx !== -1) {
      return visibleChildren.slice(splitIdx);
    }
  }

  return [];
}

function isOuterLineBox(
  index: SyncTexIndex,
  node: SyncTexBoxNode,
): boolean {
  if (node.isPageFrame) return false;
  if (node.kind !== "hbox" && node.kind !== "void-hbox") return false;
  if (node.widthPt < 2 || node.heightPt < 2) return false;
  if (node.parentId === null) return true;
  const parent = index.nodesById[node.parentId];
  if (!parent) return true;
  if (parent.isPageFrame) return true;
  // Immediate child of a vbox (e.g. a line inside an itemize/abstract/float vbox)
  return parent.kind === "vbox";
}

function resolveSvgCompanion(
  graphicsPaths: string[] | undefined,
  fileExistsSync?: (relPath: string) => boolean,
): string | undefined {
  if (!graphicsPaths || graphicsPaths.length === 0 || !fileExistsSync) {
    return undefined;
  }
  for (const rawPath of graphicsPaths) {
    const clean = normalizePathSlashes(rawPath.trim());
    if (!clean) continue;
    if (/\.svg$/i.test(clean) && fileExistsSync(clean)) return clean;

    const ext = path.posix.extname(clean);
    const stem = ext ? clean.slice(0, -ext.length) : clean;
    const candidates = [
      `${stem}.svg`,
      `figures/${path.posix.basename(stem)}.svg`,
    ];
    for (const cand of candidates) {
      if (fileExistsSync(cand)) return cand;
    }
  }
  return undefined;
}

function extractIncludedTexFiles(content: string): string[] {
  const out: string[] = [];
  const re = /\\(?:input|include)\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const raw = m[1].trim();
    if (!raw) continue;
    out.push(normalizePathSlashes(raw.endsWith(".tex") ? raw : `${raw}.tex`));
  }
  return out;
}

/**
 * Align parsed LaTeX AST semantic blocks with SyncTeX box-tree nodes (and optional
 * TeX probe anchors) to produce a unified, multi-rect DocumentSemanticMap.
 */
export function buildSemanticElementMap(
  index: SyncTexIndex,
  opts: {
    mainFile?: string;
    readFileSync?: (relPath: string) => string | null;
    fileExistsSync?: (relPath: string) => boolean;
    probeAnchors?: ProbeAnchor[];
    /** Text layer of the compiled PDF; when present it overrides SyncTeX geometry. */
    pdfText?: PdfTextPage[];
  } = {},
): DocumentSemanticMap {
  const mainFile = normalizePathSlashes(opts.mainFile || "main.tex");
  const orderedFiles: string[] = [];
  const visitedFiles = new Set<string>();

  const visitTexOrder = (relFile: string) => {
    const norm = normalizePathSlashes(relFile);
    if (!norm || visitedFiles.has(norm)) return;
    visitedFiles.add(norm);
    orderedFiles.push(norm);
    if (opts.readFileSync) {
      const txt = opts.readFileSync(norm);
      if (txt) {
        for (const inc of extractIncludedTexFiles(txt)) {
          visitTexOrder(inc);
        }
      }
    }
  };

  if (opts.readFileSync) {
    visitTexOrder(mainFile);
  }

  for (const tag of index.inputs.keys()) {
    const rel = resolveRelInputPath(index, tag);
    if (rel && /\.tex$/i.test(rel) && !visitedFiles.has(rel)) {
      visitTexOrder(rel);
    }
  }

  // Parse blocks per file
  const allBlocks: LatexSemanticBlock[] = [];
  const blocksByFile = new Map<string, LatexSemanticBlock[]>();
  for (const relFile of orderedFiles) {
    const content = opts.readFileSync?.(relFile);
    if (!content) continue;
    const fileBlocks = parseLatexSemanticBlocks(content, relFile);
    blocksByFile.set(relFile, fileBlocks);
    for (const b of fileBlocks) {
      if (b.kind === "figure" && b.meta.graphicsPaths) {
        const svgPath = resolveSvgCompanion(
          b.meta.graphicsPaths,
          opts.fileExistsSync,
        );
        if (svgPath) b.meta.resolvedSvgPath = svgPath;
      }
      allBlocks.push(b);
    }
  }

  // Precompute column layouts per page
  const layoutsByPage = new Map<number, PageColumnLayout>();
  for (const page of index.nodesByPage.keys()) {
    layoutsByPage.set(page, detectPageColumns(index, page));
  }

  // Precompute file tags map
  const tagsByFile = new Map<string, number[]>();
  for (const relFile of orderedFiles) {
    tagsByFile.set(relFile, findTagsForFile(index, relFile));
  }

  const getNodesInRange = (
    relFile: string,
    startLine: number,
    endLine: number,
  ): SyncTexBoxNode[] => {
    const tags = tagsByFile.get(relFile) || [];
    const out: SyncTexBoxNode[] = [];
    for (const tag of tags) {
      for (let ln = startLine; ln <= endLine; ln++) {
        const list = index.nodesByTagLine.get(`${tag}:${ln}`);
        if (list) {
          for (const n of list) out.push(n);
        }
      }
    }
    return out;
  };

  const claimedNodeIds = new Set<number>();
  const boxesByBlockId = new Map<string, SyncTexBoxNode[]>();
  const sourceByBlockId = new Map<
    string,
    SemanticElement["geometrySource"]
  >();

  const claimSubtrees = (nodes: SyncTexBoxNode[]) => {
    for (const n of nodes) {
      for (const id of collectSubtreeIds(index, n.id)) {
        claimedNodeIds.add(id);
      }
    }
  };

  // Helper: check if an hbox sits near a target vertical band (avoid preceding-paragraph leaks)
  const isVerticallyNear = (
    node: SyncTexBoxNode,
    anchorNodes: SyncTexBoxNode[],
    padPt = 18,
  ): boolean => {
    if (anchorNodes.length === 0) return true;
    return anchorNodes.some(
      (a) =>
        a.page === node.page &&
        node.yPt + node.heightPt >= a.yPt - padPt &&
        node.yPt <= a.yPt + a.heightPt + padPt,
    );
  };

  // --- PASS 1: Structured blocks (figure, table, equation, list, abstract) ---
  for (const block of allBlocks) {
    if (
      block.kind !== "figure" &&
      block.kind !== "table" &&
      block.kind !== "equation" &&
      block.kind !== "list" &&
      block.kind !== "abstract"
    ) {
      continue;
    }

    if (block.kind === "figure" || block.kind === "table") {
      // Look for container vboxes in [startLine..endLine] (especially near endLine)
      const candidates = getNodesInRange(
        block.file,
        block.startLine,
        block.endLine,
      ).filter(
        (n) =>
          !claimedNodeIds.has(n.id) &&
          !n.isPageFrame &&
          (n.kind === "vbox" || (n.kind === "hbox" && n.heightPt > 28)) &&
          n.widthPt > 10 &&
          n.heightPt > 10,
      );

      // Keep only outer-most containers among candidates (ignore inner sub-vboxes if parent is also candidate)
      const candidateIdSet = new Set(candidates.map((c) => c.id));
      const topContainers = candidates.filter((c) => {
        let p = c.parentId;
        while (p !== null) {
          if (candidateIdSet.has(p)) return false;
          p = index.nodesById[p]?.parentId ?? null;
        }
        return true;
      });

      if (topContainers.length > 0) {
        // Also check caption/figure lines inside [startLine+1..endLine] that might be sibling hboxes in the same vertical range
        const innerLines = getNodesInRange(
          block.file,
          block.startLine + 1,
          block.endLine,
        ).filter(
          (n) =>
            !claimedNodeIds.has(n.id) &&
            isOuterLineBox(index, n) &&
            isVerticallyNear(n, topContainers, 32),
        );
        const combined = [...topContainers, ...innerLines];
        claimSubtrees(combined);
        boxesByBlockId.set(block.id, combined);
        sourceByBlockId.set(block.id, "synctex-box");
        continue;
      }

      // Fallback when float wrapper vbox isn't tagged on [startLine..endLine]
      const innerOnly = getNodesInRange(
        block.file,
        Math.min(block.endLine, block.startLine + 1),
        block.endLine,
      ).filter((n) => !claimedNodeIds.has(n.id) && !n.isPageFrame && (n.widthPt > 4 || n.heightPt > 4));

      const startNodes =
        block.startLine === block.endLine
          ? getNodesInRange(block.file, block.startLine, block.startLine).filter(
              (n) => !claimedNodeIds.has(n.id) && !n.isPageFrame && n.widthPt > 4,
            )
          : [];

      const picked = innerOnly.length > 0 ? innerOnly : startNodes;
      if (picked.length > 0) {
        claimSubtrees(picked);
        boxesByBlockId.set(block.id, picked);
        sourceByBlockId.set(block.id, "synctex-lines");
        continue;
      }

      // TeX macro-argument line collapse fallback (e.g. \twocolumn[{ \maketitle \begin{center} ... \end{center} }]):
      // every node inside the wrapper is stamped on macroWrapperEndLine, so isolate ONLY this figure/table's children.
      if (block.meta.macroWrapperEndLine) {
        const wrapperNodes = getNodesInRange(
          block.file,
          block.meta.macroWrapperEndLine,
          block.meta.macroWrapperEndLine,
        );
        const extracted = extractMacroWrapperNodes(
          index,
          wrapperNodes,
          block,
          claimedNodeIds,
        );
        if (extracted.length > 0) {
          claimSubtrees(extracted);
          boxesByBlockId.set(block.id, extracted);
          sourceByBlockId.set(block.id, "synctex-box");
        }
      }
      continue;
    }

    if (block.kind === "equation") {
      // TeX flushes the PRECEDING paragraph onto \begin{equation} (startLine)!
      // Therefore prefer [startLine + 1 .. endLine] (especially endLine) first.
      const tailNodes =
        block.startLine < block.endLine
          ? getNodesInRange(block.file, block.startLine + 1, block.endLine).filter(
              (n) =>
                !claimedNodeIds.has(n.id) &&
                !n.isPageFrame &&
                (n.kind === "hbox" || n.kind === "void-hbox" || n.kind === "vbox") &&
                n.widthPt > 2 &&
                n.heightPt > 2,
            )
          : [];

      // Keep top-level equation boxes (parent is pageFrame or vbox outside tailNodes)
      const tailIdSet = new Set(tailNodes.map((n) => n.id));
      let chosen = tailNodes.filter((n) => {
        let p = n.parentId;
        while (p !== null) {
          if (tailIdSet.has(p)) return false;
          p = index.nodesById[p]?.parentId ?? null;
        }
        return true;
      });

      if (chosen.length === 0) {
        // Single-line \[ ... \] or $$ ... $$ or equation tagged on startLine
        const startCandidates = getNodesInRange(
          block.file,
          block.startLine,
          block.startLine,
        ).filter(
          (n) =>
            !claimedNodeIds.has(n.id) &&
            isOuterLineBox(index, n) &&
            n.widthPt > 2,
        );
        if (startCandidates.length > 0) {
          // If there are multiple hboxes on startLine (e.g. flushed paragraph + equation), prefer taller / narrower display box
          const displayLikes = startCandidates.filter(
            (n) => n.heightPt > 13 || n.xPt > 80,
          );
          chosen =
            displayLikes.length > 0
              ? displayLikes
              : [startCandidates[startCandidates.length - 1]];
        }
      }

      if (chosen.length > 0) {
        claimSubtrees(chosen);
        boxesByBlockId.set(block.id, chosen);
        sourceByBlockId.set(block.id, "synctex-box");
      }
      continue;
    }

    if (block.kind === "abstract") {
      // Abstract heading ("Abstract") is typically on startLine, while abstract body flushes on endLine or endLine + 1!
      const headingNodes = getNodesInRange(
        block.file,
        block.startLine,
        block.endLine,
      ).filter((n) => !claimedNodeIds.has(n.id) && isOuterLineBox(index, n));

      const flushLineNodes = getNodesInRange(
        block.file,
        block.endLine + 1,
        block.endLine + 1,
      ).filter((n) => !claimedNodeIds.has(n.id) && isOuterLineBox(index, n));

      // Keep flushLineNodes that sit near/below headingNodes (or all if no headingNodes)
      const combined = [...headingNodes];
      for (const fn of flushLineNodes) {
        if (
          headingNodes.length === 0 ||
          headingNodes.some(
            (hn) =>
              fn.page === hn.page &&
              fn.yPt >= hn.yPt - 4 &&
              fn.yPt - (hn.yPt + hn.heightPt) <= 180,
          )
        ) {
          combined.push(fn);
        }
      }

      if (combined.length > 0) {
        claimSubtrees(combined);
        boxesByBlockId.set(block.id, combined);
        sourceByBlockId.set(block.id, "synctex-lines");
      }
      continue;
    }

    if (block.kind === "list") {
      const inner = getNodesInRange(
        block.file,
        block.startLine + 1 <= block.endLine ? block.startLine + 1 : block.startLine,
        block.endLine + 1,
      ).filter((n) => !claimedNodeIds.has(n.id) && isOuterLineBox(index, n));

      if (inner.length > 0) {
        claimSubtrees(inner);
        boxesByBlockId.set(block.id, inner);
        sourceByBlockId.set(block.id, "synctex-lines");
      }
      continue;
    }
  }

  // --- PASS 2: Headings & Paragraphs ---
  // Process Headings FIRST (especially file-start headings so flushed preceding-file paragraphs above them stay unclaimed!)
  for (let idx = 0; idx < allBlocks.length; idx++) {
    const block = allBlocks[idx];
    if (block.kind !== "heading") continue;

    const raw = getNodesInRange(
      block.file,
      block.startLine,
      block.endLine,
    ).filter((n) => !claimedNodeIds.has(n.id) && isOuterLineBox(index, n));

    let chosen = raw;
    // If a heading sits at the very start of an \input file, TeX may flush the previous file's last paragraph on this line!
    // Those flushed prose lines sit ABOVE the heading and are separated by a vertical section skip.
    if (raw.length > 1) {
      // Group vertically by column/gap
      const sorted = [...raw].sort((a, b) => a.page - b.page || a.yPt - b.yPt);
      const segments: SyncTexBoxNode[][] = [[sorted[0]]];
      for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const cur = sorted[i];
        const gap = cur.yPt - (prev.yPt + prev.heightPt);
        if (cur.page !== prev.page || gap > 14) {
          segments.push([cur]);
        } else {
          segments[segments.length - 1].push(cur);
        }
      }
      if (segments.length > 1) {
        // Pick the bottom-most segment or the segment with taller font height / child heading number box
        const scored = segments.map((seg, sIdx) => {
          const avgH =
            seg.reduce((acc, n) => acc + n.heightPt, 0) / seg.length;
          const hasSectionChild = seg.some((n) => n.childrenIds.length > 0);
          return {
            seg,
            score:
              avgH + (hasSectionChild ? 3 : 0) + (sIdx === segments.length - 1 ? 1.5 : 0),
          };
        });
        scored.sort((a, b) => b.score - a.score);
        chosen = scored[0].seg;
      }
    }

    if (chosen.length > 0) {
      claimSubtrees(chosen);
      boxesByBlockId.set(block.id, chosen);
      sourceByBlockId.set(block.id, "synctex-lines");
    }
  }

  // Process Paragraphs in document order
  for (let idx = 0; idx < allBlocks.length; idx++) {
    const block = allBlocks[idx];
    if (block.kind !== "paragraph") continue;

    // Determine the upper line bound where TeX could have flushed this paragraph:
    // usually [startLine .. endLine + 1], bounded before any subsequent block in the same file
    // EXCEPT when the next block is an environment/heading on endLine + 1 whose startLine got the flushed prose!
    const nextInFile = allBlocks.find(
      (b, bIdx) => bIdx > idx && b.file === block.file,
    );
    const maxLookupLine = nextInFile
      ? Math.min(block.endLine + 2, Math.max(block.endLine + 1, nextInFile.startLine))
      : block.endLine + 2;

    const candidates = getNodesInRange(
      block.file,
      block.startLine,
      maxLookupLine,
    ).filter((n) => !claimedNodeIds.has(n.id) && isOuterLineBox(index, n));

    let chosen = candidates;

    // If paragraph is at EOF of this file (no next block in same file) and got 0 boxes,
    // check line 1 of the immediately following file in document reading order (cross-file EOF flush)!
    if (chosen.length === 0 && !nextInFile && idx + 1 < allBlocks.length) {
      const nextBlock = allBlocks[idx + 1];
      if (nextBlock.file !== block.file && nextBlock.startLine <= 2) {
        const nextFileLine1 = getNodesInRange(nextBlock.file, 1, 1).filter(
          (n) => !claimedNodeIds.has(n.id) && isOuterLineBox(index, n),
        );
        // Only claim boxes sitting ABOVE the nextBlock's boxes!
        const nextBoxes = boxesByBlockId.get(nextBlock.id) || [];
        const crossFileMatches = nextFileLine1.filter((n) => {
          if (nextBoxes.length === 0) return true;
          return nextBoxes.some(
            (nb) => n.page < nb.page || (n.page === nb.page && n.yPt < nb.yPt),
          );
        });
        if (crossFileMatches.length > 0) {
          chosen = crossFileMatches;
        }
      }
    }

    if (chosen.length > 0) {
      claimSubtrees(chosen);
      boxesByBlockId.set(block.id, chosen);
      sourceByBlockId.set(block.id, "synctex-lines");
    }
  }

  // --- PASS 3: Optional TeX probe anchors + Final Multi-Rect Assembly ---
  const probeByKey = new Map<string, ProbeAnchor>();
  for (const anchor of opts.probeAnchors || []) {
    const key = `${normalizePathSlashes(anchor.file)}:${anchor.startLine}:${anchor.endLine}`;
    probeByKey.set(key, anchor);
  }

  const elements: SemanticElement[] = [];
  const elementsByPage: Record<number, string[]> = {};

  for (const block of allBlocks) {
    const probe = probeByKey.get(
      `${block.file}:${block.startLine}:${block.endLine}`,
    );

    let rects: PdfRectPt[] = [];
    let geometrySource: SemanticElement["geometrySource"] =
      sourceByBlockId.get(block.id) || "synctex-lines";
    let confidence = 0;

    if (probe && probe.rects.length > 0) {
      rects = probe.rects;
      geometrySource = "tex-probe";
      confidence = 0.98;
    } else {
      const boxes = boxesByBlockId.get(block.id) || [];
      if (boxes.length > 0) {
        rects = clusterBoxesToRects(boxes, block.kind, layoutsByPage);
        confidence = geometrySource === "synctex-box" ? 0.95 : 0.88;
      } else {
        // Last-resort fallback: check zero-width point nodes inside [startLine..endLine]
        const pts = getNodesInRange(
          block.file,
          block.startLine,
          block.endLine,
        ).filter((n) => !claimedNodeIds.has(n.id) && n.kind === "point");
        if (pts.length > 0) {
          rects = clusterBoxesToRects([pts[0]], block.kind, layoutsByPage);
          confidence = 0.55;
        }
      }
    }

    const bboxByPage: Record<number, PdfRectPt> = {};
    const rectsByPage = new Map<number, PdfRectPt[]>();
    for (const r of rects) {
      let arr = rectsByPage.get(r.page);
      if (!arr) {
        arr = [];
        rectsByPage.set(r.page, arr);
      }
      arr.push(r);
    }
    for (const [page, pageRects] of rectsByPage.entries()) {
      const u = unionRects(pageRects);
      if (u) bboxByPage[page] = u;
      if (!elementsByPage[page]) elementsByPage[page] = [];
      elementsByPage[page].push(block.id);
    }

    elements.push({
      ...block,
      rects,
      bboxByPage,
      geometrySource,
      confidence,
    });
  }

  // --- PASS 4: Text-anchored correction -------------------------------------
  // SyncTeX positions can be wrong (PGF-shifted boxes such as tcolorbox, paragraphs
  // flushed onto the next command's line). The rendered PDF text is ground truth, so
  // blocks that can be aligned with it take their geometry from the PDF lines.
  if (opts.pdfText && opts.pdfText.length > 0 && opts.readFileSync) {
    const hints = new Map<string, PdfRectPt[]>();
    for (const el of elements) if (el.rects.length > 0) hints.set(el.id, el.rects);
    const aligned = alignBlocksToPdfText(allBlocks, {
      mainFile,
      readFile: opts.readFileSync,
      stream: buildPdfTextStream(opts.pdfText),
      hints,
    });
    for (const k of Object.keys(elementsByPage)) delete elementsByPage[Number(k)];
    for (const el of elements) {
      const geo = el.geometrySource === "tex-probe" ? undefined : aligned.get(el.id);
      if (geo && geo.rects.length > 0) {
        el.rects = geo.rects;
        el.geometrySource = "pdf-text";
        el.confidence = geo.source === "text" ? 0.97 : 0.92;
        el.bboxByPage = {};
        const perPage = new Map<number, PdfRectPt[]>();
        for (const r of el.rects) {
          const arr = perPage.get(r.page);
          if (arr) arr.push(r);
          else perPage.set(r.page, [r]);
        }
        for (const [page, list] of perPage) {
          const u = unionRects(list);
          if (u) el.bboxByPage[page] = u;
        }
      }
      for (const page of Object.keys(el.bboxByPage)) {
        (elementsByPage[Number(page)] ||= []).push(el.id);
      }
    }
  }

  return {
    version: 1,
    mainFile,
    generatedAt: new Date().toISOString(),
    elements,
    elementsByPage,
  };
}

const STRUCTURED_PRIORITY_KINDS = new Set<SemanticElementKind>([
  "figure",
  "table",
  "equation",
]);

/**
 * Spatial hit-test on SemanticElement rects for a given page coordinate.
 */
export function hitTestSemanticElements(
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
      } else if (dist <= 18) {
        if (!nearest || dist < nearest.dist || (dist === nearest.dist && area < nearest.area)) {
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

export function forwardLookup(
  index: SyncTexIndex,
  relFile: string,
  line: number,
  semanticMap?: DocumentSemanticMap | null,
): SyncTexForwardMatch | null {
  const normFile = normalizePathSlashes(relFile);

  if (semanticMap) {
    const containing = semanticMap.elements
      .filter(
        (el) =>
          el.file === normFile &&
          el.startLine <= line &&
          el.endLine >= line &&
          el.rects.length > 0,
      )
      .sort(
        (a, b) => a.endLine - a.startLine - (b.endLine - b.startLine),
      );

    if (containing.length > 0) {
      const el = containing[0];
      const primaryRect = el.rects[0];
      return {
        page: primaryRect.page,
        xPt: primaryRect.xPt,
        yPt: primaryRect.yPt,
        widthPt: primaryRect.widthPt,
        heightPt: primaryRect.heightPt,
        file: el.file,
        line: el.startLine,
        rects: el.rects,
        elementId: el.id,
        elementKind: el.kind,
        startLine: el.startLine,
        endLine: el.endLine,
      };
    }
  }

  const tags = findTagsForFile(index, normFile);
  if (tags.length === 0) return null;

  const offsets = [0];
  for (let d = 1; d <= 12; d++) {
    offsets.push(d, -d);
  }

  for (const offset of offsets) {
    const candidateLine = line + offset;
    if (candidateLine <= 0) continue;
    for (const tag of tags) {
      const nodes = index.nodesByTagLine.get(`${tag}:${candidateLine}`);
      if (!nodes || nodes.length === 0) continue;

      const outerLineNodes = nodes.filter(
        (n) => isOuterLineBox(index, n) && n.widthPt > 4 && n.heightPt > 2,
      );
      const boxNodes =
        outerLineNodes.length > 0
          ? outerLineNodes
          : nodes.filter(
              (n) =>
                !n.isPageFrame &&
                (n.kind === "hbox" ||
                  n.kind === "void-hbox" ||
                  n.kind === "vbox") &&
                n.widthPt > 4 &&
                n.heightPt > 2,
            );
      const chosenPool =
        boxNodes.length > 0
          ? boxNodes
          : nodes.filter((n) => n.kind === "point");
      if (chosenPool.length === 0) continue;

      const targetPage = chosenPool[0].page;
      const samePage = chosenPool.filter((n) => n.page === targetPage);
      const layouts = new Map([[targetPage, detectPageColumns(index, targetPage)]]);
      const rects = clusterBoxesToRects(samePage, "raw", layouts);
      const firstRect = rects[0] || {
        page: targetPage,
        xPt: samePage[0].xPt,
        yPt: samePage[0].yPt,
        widthPt: Math.max(24, samePage[0].widthPt),
        heightPt: Math.max(12, samePage[0].heightPt),
      };

      return {
        page: firstRect.page,
        xPt: firstRect.xPt,
        yPt: firstRect.yPt,
        widthPt: firstRect.widthPt,
        heightPt: firstRect.heightPt,
        file: normFile,
        line: candidateLine,
        rects,
      };
    }
  }

  return null;
}

export function inverseLookup(
  index: SyncTexIndex,
  page: number,
  xPt: number,
  yPt: number,
  semanticMap?: DocumentSemanticMap | null,
): SyncTexInverseMatch | null {
  if (semanticMap) {
    const hit = hitTestSemanticElements(semanticMap.elements, page, xPt, yPt);
    if (hit) {
      return {
        file: hit.file,
        line: hit.startLine,
        page,
        elementId: hit.id,
        elementKind: hit.kind,
        startLine: hit.startLine,
        endLine: hit.endLine,
        fromOffset: hit.fromOffset,
        toOffset: hit.toOffset,
        rects: hit.rects,
        fingerprint: hit.fingerprint,
      };
    }
  }

  const pageNodes = index.nodesByPage.get(page);
  if (!pageNodes || pageNodes.length === 0) return null;

  let bestNode: SyncTexBoxNode | null = null;
  let bestScore = Infinity;

  for (const node of pageNodes) {
    if (node.isPageFrame) continue;
    const rel = resolveRelInputPath(index, node.tag);
    if (!rel) continue;

    const w = Math.max(node.widthPt, 12);
    const h = Math.max(node.heightPt, 10);
    const insideX = xPt >= node.xPt - 4 && xPt <= node.xPt + w + 4;
    const insideY = yPt >= node.yPt - 4 && yPt <= node.yPt + h + 4;

    let dist = 0;
    if (!insideX) {
      dist += xPt < node.xPt ? node.xPt - xPt : xPt - (node.xPt + w);
    }
    if (!insideY) {
      dist += yPt < node.yPt ? node.yPt - yPt : yPt - (node.yPt + h);
    }

    const areaPenalty = (w * h) / 100000;
    const kindBonus =
      node.kind === "hbox" || node.kind === "void-hbox"
        ? 0
        : node.kind === "vbox" || node.kind === "void-vbox"
          ? 0.5
          : 5;
    const score = dist * 10 + areaPenalty + kindBonus;

    if (score < bestScore) {
      bestScore = score;
      bestNode = node;
    }
  }

  if (!bestNode) return null;
  const relFile = resolveRelInputPath(index, bestNode.tag);
  if (!relFile) return null;

  return {
    file: relFile,
    line: bestNode.line,
    page,
  };
}
