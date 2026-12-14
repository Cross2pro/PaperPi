import { useI18n } from "../i18n/I18nContext";
import type { PdfRectPt, SemanticElement, SemanticElementKind } from "../types";

interface PdfSemanticOverlayProps {
  pageNumber: number;
  pageWidthPx: number;
  pageHeightPx: number;
  zoom: number;
  elements: SemanticElement[];
  selectedElementId?: string | null;
  hoveredElementId?: string | null;
  inspectAll: boolean;
}

interface KindStyle {
  rgb: string;
  hex: string;
  glyph: string;
}

const KIND_STYLES: Record<SemanticElementKind, KindStyle> = {
  paragraph: { rgb: "43, 76, 126", hex: "#2B4C7E", glyph: "¶" },
  heading: { rgb: "77, 75, 70", hex: "#4D4B46", glyph: "§" },
  equation: { rgb: "154, 91, 19", hex: "#9A5B13", glyph: "∑" },
  figure: { rgb: "22, 101, 52", hex: "#166534", glyph: "□" },
  table: { rgb: "107, 76, 154", hex: "#6B4C9A", glyph: "⊞" },
  list: { rgb: "43, 76, 126", hex: "#2B4C7E", glyph: "•" },
  abstract: { rgb: "43, 76, 126", hex: "#2B4C7E", glyph: "¶" },
};

function rectStyle(
  r: PdfRectPt,
  zoom: number,
  pageWidthPx: number,
  pageHeightPx: number,
) {
  const left = Math.max(2, r.xPt * zoom - 3);
  const top = Math.max(2, r.yPt * zoom - 1.5);
  const right = Math.min(pageWidthPx - 2, (r.xPt + r.widthPt) * zoom + 3);
  const bottom = Math.min(pageHeightPx - 2, (r.yPt + r.heightPt) * zoom + 1.5);
  return {
    left: `${left}px`,
    top: `${top}px`,
    width: `${Math.max(10, right - left)}px`,
    height: `${Math.max(10, bottom - top)}px`,
  };
}

export function PdfSemanticOverlay({
  pageNumber,
  pageWidthPx,
  pageHeightPx,
  zoom,
  elements,
  selectedElementId,
  hoveredElementId,
  inspectAll,
}: PdfSemanticOverlayProps) {
  const { t } = useI18n();

  const pageEntries: Array<{ el: SemanticElement; rects: PdfRectPt[] }> = [];
  for (const el of elements) {
    const rects = el.rects.filter((r) => r.page === pageNumber);
    if (rects.length > 0) {
      pageEntries.push({ el, rects });
    }
  }

  if (pageEntries.length === 0) return null;

  const renderBadge = (
    el: SemanticElement,
    anchorRect: PdfRectPt,
    selected: boolean,
  ) => {
    const st = KIND_STYLES[el.kind];
    const kindLabel = t(`pdf.elem.${el.kind}`);
    const lineLabel =
      el.startLine > 0
        ? el.startLine === el.endLine
          ? `L${el.startLine}`
          : `L${el.startLine}–${el.endLine}`
        : "";
    const topPx = Math.max(2, anchorRect.yPt * zoom - 20);
    const leftPx = Math.min(
      Math.max(4, anchorRect.xPt * zoom - 3),
      Math.max(4, pageWidthPx - 148),
    );

    return (
      <div
        key={`badge-${el.id}-${selected ? "sel" : "hov"}`}
        style={{
          left: `${leftPx}px`,
          top: `${topPx}px`,
          backgroundColor: selected ? st.hex : "rgba(255, 255, 255, 0.96)",
          color: selected ? "#FFFFFF" : st.hex,
          borderColor: selected ? st.hex : `rgba(${st.rgb}, 0.45)`,
        }}
        className="pointer-events-none absolute z-10 inline-flex items-center gap-1 px-1.5 py-0.5 rounded border shadow-xs text-[10px] font-medium leading-none whitespace-nowrap"
      >
        <span>{st.glyph}</span>
        <span>{kindLabel}</span>
        {lineLabel && <span className="font-mono-code opacity-80">{lineLabel}</span>}
      </div>
    );
  };

  const selectedEntry =
    selectedElementId
      ? pageEntries.find((e) => e.el.id === selectedElementId) || null
      : null;
  const hoveredEntry =
    hoveredElementId && hoveredElementId !== selectedElementId
      ? pageEntries.find((e) => e.el.id === hoveredElementId) || null
      : null;

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden z-[2]">
      {/* 1. Inspect-All low-saturation outline layer */}
      {inspectAll &&
        pageEntries.map(({ el, rects }) => {
          if (el.id === selectedElementId || el.id === hoveredElementId) {
            return null;
          }
          const st = KIND_STYLES[el.kind];
          return rects.map((r, idx) => (
            <div
              key={`all-${el.id}-${idx}`}
              style={{
                ...rectStyle(r, zoom, pageWidthPx, pageHeightPx),
                borderColor: `rgba(${st.rgb}, 0.30)`,
                backgroundColor: `rgba(${st.rgb}, 0.04)`,
              }}
              className="absolute rounded-[3px] border transition-colors duration-100"
            />
          ));
        })}

      {/* 2. Hovered element */}
      {hoveredEntry &&
        hoveredEntry.rects.map((r, idx) => {
          const st = KIND_STYLES[hoveredEntry.el.kind];
          return (
            <div
              key={`hov-${hoveredEntry.el.id}-${idx}`}
              style={{
                ...rectStyle(r, zoom, pageWidthPx, pageHeightPx),
                borderColor: `rgba(${st.rgb}, 0.65)`,
                backgroundColor: `rgba(${st.rgb}, 0.07)`,
              }}
              className="absolute rounded-[3px] border border-dashed transition-all duration-100"
            />
          );
        })}

      {/* 3. Selected element (solid multi-rect highlight) */}
      {selectedEntry &&
        selectedEntry.rects.map((r, idx) => {
          const st = KIND_STYLES[selectedEntry.el.kind];
          return (
            <div
              key={`sel-${selectedEntry.el.id}-${idx}`}
              style={{
                ...rectStyle(r, zoom, pageWidthPx, pageHeightPx),
                borderColor: `rgba(${st.rgb}, 0.85)`,
                backgroundColor: `rgba(${st.rgb}, 0.10)`,
              }}
              className="absolute rounded-[3px] border-[1.5px] transition-all duration-150"
            />
          );
        })}

      {/* Corner semantic pills */}
      {hoveredEntry &&
        hoveredEntry.rects[0] &&
        renderBadge(hoveredEntry.el, hoveredEntry.rects[0], false)}
      {selectedEntry &&
        selectedEntry.rects[0] &&
        renderBadge(selectedEntry.el, selectedEntry.rects[0], true)}
    </div>
  );
}
