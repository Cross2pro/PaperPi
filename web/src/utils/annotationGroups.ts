/**
 * Pure utilities for grouping, hit-testing, and laying out multiple
 * annotations anchored to the same PDF segment or semantic element.
 *
 * Kept free of relative runtime imports so it compiles cleanly under both
 * tsconfig.web.json (Bundler) and tsconfig.server.json (NodeNext).
 */

export interface RectLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnnotationLike {
  id: string;
  page: number;
  kind: string;
  rects: ReadonlyArray<RectLike>;
  resolved?: boolean;
  createdAt: string;
  color?: string;
}

export interface AnnotationCluster<T extends AnnotationLike = AnnotationLike> {
  id: string;
  page: number;
  annotations: T[];
  bounds: RectLike | null;
}

export function getRectsBounds(rects: ReadonlyArray<RectLike>): RectLike | null {
  if (!rects || rects.length === 0) return null;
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
  if (!Number.isFinite(minX)) return null;
  return {
    x: minX,
    y: minY,
    width: Math.max(4, maxX - minX),
    height: Math.max(4, maxY - minY),
  };
}

/**
 * Exact 2D union area of a set of axis-aligned rectangles via vertical strip sweep.
 */
export function computeRectsUnionArea(rects: ReadonlyArray<RectLike>): number {
  const valid = rects.filter((r) => r.width > 0 && r.height > 0);
  if (valid.length === 0) return 0;

  const xsSet = new Set<number>();
  for (const r of valid) {
    xsSet.add(r.x);
    xsSet.add(r.x + r.width);
  }
  const xs = Array.from(xsSet).sort((a, b) => a - b);
  if (xs.length < 2) return 0;

  let totalArea = 0;
  for (let i = 0; i < xs.length - 1; i++) {
    const x0 = xs[i];
    const x1 = xs[i + 1];
    const dx = x1 - x0;
    if (dx <= 0) continue;

    const intervals: Array<[number, number]> = [];
    for (const r of valid) {
      if (r.x <= x0 + 1e-9 && r.x + r.width >= x1 - 1e-9) {
        intervals.push([r.y, r.y + r.height]);
      }
    }
    if (intervals.length === 0) continue;

    intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let mergedLen = 0;
    let curStart = intervals[0][0];
    let curEnd = intervals[0][1];
    for (let j = 1; j < intervals.length; j++) {
      const [s, e] = intervals[j];
      if (s <= curEnd) {
        if (e > curEnd) curEnd = e;
      } else {
        mergedLen += curEnd - curStart;
        curStart = s;
        curEnd = e;
      }
    }
    mergedLen += curEnd - curStart;
    totalArea += dx * mergedLen;
  }
  return totalArea;
}

/**
 * Exact 2D area of the intersection between two rectangle sets.
 */
export function computeRectSetsIntersectionArea(
  a: ReadonlyArray<RectLike>,
  b: ReadonlyArray<RectLike>,
): number {
  if (a.length === 0 || b.length === 0) return 0;
  const intersections: RectLike[] = [];
  for (const ra of a) {
    if (ra.width <= 0 || ra.height <= 0) continue;
    for (const rb of b) {
      if (rb.width <= 0 || rb.height <= 0) continue;
      const ix0 = Math.max(ra.x, rb.x);
      const ix1 = Math.min(ra.x + ra.width, rb.x + rb.width);
      if (ix1 <= ix0) continue;
      const iy0 = Math.max(ra.y, rb.y);
      const iy1 = Math.min(ra.y + ra.height, rb.y + rb.height);
      if (iy1 <= iy0) continue;
      intersections.push({
        x: ix0,
        y: iy0,
        width: ix1 - ix0,
        height: iy1 - iy0,
      });
    }
  }
  if (intersections.length === 0) return 0;
  return computeRectsUnionArea(intersections);
}

/**
 * Determines whether two annotations belong to the same PDF segment / semantic element.
 * Nested highlights (e.g. a single sentence inside a larger annotated paragraph) keep
 * low IoU and remain distinct clusters, while repeated selections/comments on the same
 * segment cluster together.
 */
export function areSameSegmentAnnotations(
  a: AnnotationLike,
  b: AnnotationLike,
): boolean {
  if (a.page !== b.page) return false;
  if (a.rects.length === 0 && b.rects.length === 0) return true;
  if (a.rects.length === 0 || b.rects.length === 0) return false;

  if (a.rects.length === b.rects.length) {
    const sortRects = (rs: ReadonlyArray<RectLike>) =>
      [...rs].sort((r1, r2) => r1.y - r2.y || r1.x - r2.x);
    const sa = sortRects(a.rects);
    const sb = sortRects(b.rects);
    let nearIdentical = true;
    for (let i = 0; i < sa.length; i++) {
      const r1 = sa[i];
      const r2 = sb[i];
      if (
        Math.abs(r1.x - r2.x) > 3 ||
        Math.abs(r1.y - r2.y) > 3 ||
        Math.abs(r1.width - r2.width) > 4 ||
        Math.abs(r1.height - r2.height) > 4
      ) {
        nearIdentical = false;
        break;
      }
    }
    if (nearIdentical) return true;
  }

  const areaA = computeRectsUnionArea(a.rects);
  const areaB = computeRectsUnionArea(b.rects);
  const inter = computeRectSetsIntersectionArea(a.rects, b.rects);
  const union = areaA + areaB - inter;
  const iou = union > 0 ? inter / union : 0;

  if (a.kind === "pin" && b.kind === "pin") {
    return iou >= 0.5;
  }
  return iou >= 0.85;
}

/**
 * Clusters annotations by segment using Union-Find so transitive near-matches
 * stay grouped together cleanly.
 */
export function groupAnnotationsBySegment<T extends AnnotationLike>(
  annotations: ReadonlyArray<T>,
): AnnotationCluster<T>[] {
  const n = annotations.length;
  if (n === 0) return [];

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
    for (let j = i + 1; j < n; j++) {
      if (areSameSegmentAnnotations(annotations[i], annotations[j])) {
        unite(i, j);
      }
    }
  }

  const groups = new Map<number, T[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(annotations[i]);
    else groups.set(root, [annotations[i]]);
  }

  const clusters: AnnotationCluster<T>[] = [];
  for (const rawAnns of groups.values()) {
    const sortedAnns = [...rawAnns].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
    const bounds = getRectsBounds(sortedAnns.flatMap((a) => a.rects));
    clusters.push({
      id: sortedAnns[0].id,
      page: sortedAnns[0].page,
      annotations: sortedAnns,
      bounds,
    });
  }

  clusters.sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page;
    const ay = a.bounds?.y ?? -1;
    const by = b.bounds?.y ?? -1;
    if (Math.abs(ay - by) > 1) return ay - by;
    const ax = a.bounds?.x ?? -1;
    const bx = b.bounds?.x ?? -1;
    if (Math.abs(ax - bx) > 1) return ax - bx;
    return (
      a.annotations[0].createdAt.localeCompare(b.annotations[0].createdAt) ||
      a.id.localeCompare(b.id)
    );
  });

  return clusters;
}

/**
 * Picks the representative annotation to highlight/open for a cluster.
 */
export function pickClusterPrimaryAnnotation<T extends AnnotationLike>(
  cluster: AnnotationCluster<T>,
  opts?: {
    openId?: string | null;
    activeId?: string | null;
    hoveredId?: string | null;
  },
): T {
  const { annotations } = cluster;
  if (opts?.openId) {
    const m = annotations.find((a) => a.id === opts.openId);
    if (m) return m;
  }
  if (opts?.activeId) {
    const m = annotations.find((a) => a.id === opts.activeId);
    if (m) return m;
  }
  if (opts?.hoveredId) {
    const m = annotations.find((a) => a.id === opts.hoveredId);
    if (m) return m;
  }
  for (let i = annotations.length - 1; i >= 0; i--) {
    if (!annotations[i].resolved) return annotations[i];
  }
  return annotations[annotations.length - 1];
}

/**
 * Hit-tests all annotations on a given page covering `(xPt, yPt)` within tolerance.
 * Smallest-area segments come first (so nested highlights take priority over enclosing
 * paragraphs), with chronological order breaking ties among near-equal areas.
 */
export function hitTestPageAnnotations<T extends AnnotationLike>(
  annotations: ReadonlyArray<T>,
  pageNumber: number,
  xPt: number,
  yPt: number,
  tolerancePt = 2,
): T[] {
  const hits: Array<{ ann: T; area: number }> = [];
  for (const ann of annotations) {
    if (ann.page !== pageNumber) continue;
    const hit = ann.rects.some(
      (r) =>
        xPt >= r.x - tolerancePt &&
        xPt <= r.x + r.width + tolerancePt &&
        yPt >= r.y - tolerancePt &&
        yPt <= r.y + r.height + tolerancePt,
    );
    if (!hit) continue;
    const rawArea = computeRectsUnionArea(ann.rects);
    hits.push({
      ann,
      area: rawArea > 0 ? rawArea : Infinity,
    });
  }

  hits.sort((a, b) => {
    const aFin = Number.isFinite(a.area);
    const bFin = Number.isFinite(b.area);
    if (aFin && bFin) {
      const relDiff = Math.abs(a.area - b.area) / Math.max(a.area, b.area, 1);
      if (relDiff > 0.12) return a.area - b.area;
    } else if (aFin !== bFin) {
      return aFin ? -1 : 1;
    }
    return (
      a.ann.createdAt.localeCompare(b.ann.createdAt) ||
      a.ann.id.localeCompare(b.ann.id)
    );
  });

  return hits.map((h) => h.ann);
}

/**
 * Picks the next visually distinct annotation color for a new sibling annotation
 * on the same segment.
 */
export function pickNextAnnotationColor(
  existing: ReadonlyArray<{ color?: string }>,
  colorOrder: ReadonlyArray<string> = ["amber", "blue", "green", "rose", "violet"],
): string {
  if (colorOrder.length === 0) return "amber";
  const used = new Set<string>();
  for (const item of existing) {
    const norm =
      item.color && colorOrder.includes(item.color) ? item.color : "amber";
    used.add(norm);
  }
  for (const c of colorOrder) {
    if (!used.has(c)) return c;
  }
  return colorOrder[existing.length % colorOrder.length];
}

/**
 * Computes non-overlapping corner pin positions in page pixels for visible
 * annotation clusters on a page.
 */
export function computeClusterPinPositions(
  items: ReadonlyArray<{ id: string; bounds: RectLike | null }>,
  pageWidthPx: number,
  pageHeightPx: number,
  zoom: number,
): Map<string, { leftPx: number; topPx: number }> {
  const placed: Array<{ leftPx: number; topPx: number }> = [];
  const result = new Map<string, { leftPx: number; topPx: number }>();

  for (const item of items) {
    const maxLeft = Math.max(4, pageWidthPx - 64);
    const baseLeft = item.bounds
      ? Math.min(maxLeft, Math.max(4, (item.bounds.x + item.bounds.width) * zoom - 12))
      : maxLeft;
    const baseTop = item.bounds ? Math.max(4, item.bounds.y * zoom - 12) : 12;

    let leftPx = baseLeft;
    let topPx = baseTop;

    for (let iter = 0; iter < 12; iter++) {
      const collides = placed.some(
        (p) => Math.abs(leftPx - p.leftPx) < 42 && Math.abs(topPx - p.topPx) < 20,
      );
      if (!collides) break;
      topPx += 22;
      if (topPx > pageHeightPx - 26) {
        topPx = baseTop;
        leftPx = Math.max(4, leftPx - 46);
      }
    }

    const pos = { leftPx, topPx };
    placed.push(pos);
    result.set(item.id, pos);
  }

  return result;
}
