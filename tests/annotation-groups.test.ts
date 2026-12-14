import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  areSameSegmentAnnotations,
  computeClusterPinPositions,
  computeRectSetsIntersectionArea,
  computeRectsUnionArea,
  groupAnnotationsBySegment,
  hitTestPageAnnotations,
  pickClusterPrimaryAnnotation,
  pickNextAnnotationColor,
  type AnnotationLike,
} from "../web/src/utils/annotationGroups.ts";

function makeAnn(
  id: string,
  overrides: Partial<AnnotationLike> = {},
): AnnotationLike {
  return {
    id,
    page: 1,
    kind: "paragraph",
    rects: [{ x: 72, y: 120, width: 240, height: 60 }],
    createdAt: "2026-01-01T00:00:00.000Z",
    color: "amber",
    resolved: false,
    ...overrides,
  };
}

describe("annotationGroups utilities", () => {
  it("computes exact 2D union and intersection areas for single, multi-line, overlapping, and disjoint rects", () => {
    assert.equal(computeRectsUnionArea([]), 0);
    assert.equal(
      computeRectsUnionArea([{ x: 0, y: 0, width: 100, height: 20 }]),
      2000,
    );

    // Two overlapping 100x20 rects overlapping by 40x20 -> 2000 + 2000 - 800 = 3200
    assert.equal(
      computeRectsUnionArea([
        { x: 0, y: 0, width: 100, height: 20 },
        { x: 60, y: 0, width: 100, height: 20 },
      ]),
      3200,
    );

    // Multi-line disjoint rects
    assert.equal(
      computeRectsUnionArea([
        { x: 72, y: 100, width: 200, height: 12 },
        { x: 72, y: 116, width: 150, height: 12 },
      ]),
      200 * 12 + 150 * 12,
    );

    // Intersection between two rect sets
    assert.equal(
      computeRectSetsIntersectionArea(
        [
          { x: 0, y: 0, width: 100, height: 10 },
          { x: 0, y: 10, width: 100, height: 10 },
        ],
        [{ x: 50, y: 5, width: 40, height: 10 }],
      ),
      40 * 10,
    );

    // Disjoint intersection
    assert.equal(
      computeRectSetsIntersectionArea(
        [{ x: 0, y: 0, width: 50, height: 20 }],
        [{ x: 60, y: 0, width: 50, height: 20 }],
      ),
      0,
    );
  });

  it("identifies same-segment annotations across exact matches and drag jitter while separating nested, cross-page, and mixed pins", () => {
    const para = makeAnn("a1", {
      page: 1,
      kind: "paragraph",
      rects: [
        { x: 72, y: 100, width: 220, height: 14 },
        { x: 72, y: 116, width: 220, height: 14 },
        { x: 72, y: 132, width: 180, height: 14 },
      ],
    });
    const paraExact = makeAnn("a2", {
      page: 1,
      kind: "paragraph",
      rects: [
        { x: 72, y: 100, width: 220, height: 14 },
        { x: 72, y: 116, width: 220, height: 14 },
        { x: 72, y: 132, width: 180, height: 14 },
      ],
    });
    const paraJitter = makeAnn("a3", {
      page: 1,
      kind: "paragraph",
      rects: [
        { x: 74, y: 101, width: 218, height: 13 },
        { x: 71, y: 116, width: 221, height: 15 },
        { x: 72, y: 131, width: 182, height: 14 },
      ],
    });
    const nestedSentence = makeAnn("a4", {
      page: 1,
      kind: "text",
      rects: [{ x: 100, y: 116, width: 90, height: 14 }],
    });
    const otherPage = makeAnn("a5", {
      page: 2,
      kind: "paragraph",
      rects: para.rects,
    });

    assert.equal(areSameSegmentAnnotations(para, paraExact), true);
    assert.equal(areSameSegmentAnnotations(para, paraJitter), true);
    assert.equal(areSameSegmentAnnotations(para, nestedSentence), false);
    assert.equal(areSameSegmentAnnotations(para, otherPage), false);

    // Page-level pins (empty rects) cluster per page, never with non-empty rects
    const pagePin1 = makeAnn("p1", { page: 3, kind: "pin", rects: [] });
    const pagePin2 = makeAnn("p2", { page: 3, kind: "pin", rects: [] });
    const pagePinOtherPage = makeAnn("p3", { page: 4, kind: "pin", rects: [] });
    assert.equal(areSameSegmentAnnotations(pagePin1, pagePin2), true);
    assert.equal(areSameSegmentAnnotations(pagePin1, pagePinOtherPage), false);
    assert.equal(areSameSegmentAnnotations(pagePin1, para), false);

    // Point pins with >= 0.5 IoU cluster together
    const spotPin1 = makeAnn("sp1", {
      page: 1,
      kind: "pin",
      rects: [{ x: 100, y: 200, width: 20, height: 20 }],
    });
    const spotPin2 = makeAnn("sp2", {
      page: 1,
      kind: "pin",
      rects: [{ x: 104, y: 202, width: 20, height: 20 }],
    });
    assert.equal(areSameSegmentAnnotations(spotPin1, spotPin2), true);
  });

  it("groups annotations by segment chronologically while keeping nested spans separate", () => {
    const p1 = makeAnn("p1", {
      page: 1,
      kind: "paragraph",
      rects: [{ x: 72, y: 100, width: 240, height: 80 }],
      createdAt: "2026-01-01T10:02:00.000Z",
    });
    const p2 = makeAnn("p2", {
      page: 1,
      kind: "paragraph",
      rects: [{ x: 72, y: 100, width: 240, height: 80 }],
      createdAt: "2026-01-01T10:00:00.000Z",
    });
    const nested = makeAnn("t1", {
      page: 1,
      kind: "text",
      rects: [{ x: 90, y: 120, width: 100, height: 14 }],
      createdAt: "2026-01-01T10:01:00.000Z",
    });

    const clusters = groupAnnotationsBySegment([p1, nested, p2]);
    assert.equal(clusters.length, 2);
    assert.deepEqual(
      clusters[0].annotations.map((a) => a.id),
      ["p2", "p1"],
    );
    assert.deepEqual(
      clusters[1].annotations.map((a) => a.id),
      ["t1"],
    );
  });

  it("hit-tests multiple overlapping annotations, prioritizing smaller area then chronological order", () => {
    const para1 = makeAnn("para1", {
      page: 1,
      kind: "paragraph",
      rects: [{ x: 72, y: 100, width: 240, height: 80 }],
      createdAt: "2026-01-01T09:00:00.000Z",
    });
    const para2 = makeAnn("para2", {
      page: 1,
      kind: "paragraph",
      rects: [{ x: 72, y: 100, width: 240, height: 80 }],
      createdAt: "2026-01-01T09:05:00.000Z",
    });
    const nested = makeAnn("nested", {
      page: 1,
      kind: "text",
      rects: [{ x: 90, y: 120, width: 100, height: 14 }],
      createdAt: "2026-01-01T09:10:00.000Z",
    });

    const hitsAtNested = hitTestPageAnnotations(
      [para2, para1, nested],
      1,
      110,
      126,
    );
    assert.deepEqual(
      hitsAtNested.map((a) => a.id),
      ["nested", "para1", "para2"],
    );

    const hitsAtParaOnly = hitTestPageAnnotations(
      [para2, para1, nested],
      1,
      250,
      160,
    );
    assert.deepEqual(
      hitsAtParaOnly.map((a) => a.id),
      ["para1", "para2"],
    );
  });

  it("picks primary annotation in a cluster by open -> active -> hovered -> latest unresolved -> latest", () => {
    const a1 = makeAnn("a1", {
      createdAt: "2026-01-01T09:00:00.000Z",
      resolved: false,
    });
    const a2 = makeAnn("a2", {
      createdAt: "2026-01-01T09:01:00.000Z",
      resolved: false,
    });
    const a3 = makeAnn("a3", {
      createdAt: "2026-01-01T09:02:00.000Z",
      resolved: true,
    });
    const [cluster] = groupAnnotationsBySegment([a1, a2, a3]);

    assert.equal(
      pickClusterPrimaryAnnotation(cluster, {
        openId: "a1",
        activeId: "a2",
        hoveredId: "a3",
      }).id,
      "a1",
    );
    assert.equal(
      pickClusterPrimaryAnnotation(cluster, {
        activeId: "a2",
        hoveredId: "a3",
      }).id,
      "a2",
    );
    assert.equal(
      pickClusterPrimaryAnnotation(cluster, { hoveredId: "a3" }).id,
      "a3",
    );
    // Latest unresolved when no open/active/hovered
    assert.equal(pickClusterPrimaryAnnotation(cluster).id, "a2");

    // All resolved -> latest overall
    const allResolvedCluster = groupAnnotationsBySegment([
      makeAnn("r1", { createdAt: "2026-01-01T09:00:00.000Z", resolved: true }),
      makeAnn("r2", { createdAt: "2026-01-01T09:05:00.000Z", resolved: true }),
    ])[0];
    assert.equal(pickClusterPrimaryAnnotation(allResolvedCluster).id, "r2");
  });

  it("picks the next unused annotation color and cycles when exhausted", () => {
    assert.equal(pickNextAnnotationColor([]), "amber");
    assert.equal(pickNextAnnotationColor([{ color: undefined }]), "blue");
    assert.equal(
      pickNextAnnotationColor([{ color: "amber" }, { color: "blue" }]),
      "green",
    );
    assert.equal(
      pickNextAnnotationColor([
        { color: "amber" },
        { color: "blue" },
        { color: "green" },
        { color: "rose" },
        { color: "violet" },
      ]),
      "amber",
    );
    assert.equal(
      pickNextAnnotationColor([
        { color: "amber" },
        { color: "blue" },
        { color: "green" },
        { color: "rose" },
        { color: "violet" },
        { color: "amber" },
      ]),
      "blue",
    );
  });

  it("nudges colliding corner pin positions so adjacent clusters do not stack", () => {
    const positions = computeClusterPinPositions(
      [
        { id: "c1", bounds: { x: 100, y: 100, width: 200, height: 40 } },
        { id: "c2", bounds: { x: 100, y: 102, width: 200, height: 40 } },
      ],
      612,
      792,
      1,
    );
    const p1 = positions.get("c1")!;
    const p2 = positions.get("c2")!;
    assert.ok(p1 && p2);
    assert.ok(
      Math.abs(p1.topPx - p2.topPx) >= 20 || Math.abs(p1.leftPx - p2.leftPx) >= 42,
      "Expected second pin to be nudged away from first pin",
    );
  });
});
