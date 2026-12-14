import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import {
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Highlighter,
  Languages,
  Layers,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  Minus,
  PanelRight,
  Pilcrow,
  Plus,
  Sparkles,
  Wand2,
} from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import { useLayout } from "../layout/LayoutContext";
import { useZoomTakeover } from "../zoom/ZoomContext";
import {
  computeAnchoredScroll,
  computeNextZoom,
} from "../zoom/zoomManager";
import {
  extractPagePdfInk,
  findElementsOverlappingRects,
  hitTestPageElements,
  refinePageElementsWithInk,
  type PagePdfInk,
} from "../utils/pdfGeometry";
import {
  buildReaderElementsFromSource,
  buildReaderPageElements,
  sourceElementPages,
  type ReaderSemanticElement,
} from "../utils/pdfReaderElements";
import {
  extractPageTextLayout,
  extractTextInRect,
  mergeClientRectsToPagePt,
  type PageTextLayout,
  type PtRect,
  type RawPdfTextItem,
} from "../utils/pdfTextLayout";
import {
  ANNOTATION_COLOR_ORDER,
  ANNOTATION_COLORS,
  getAnnotationBounds,
  getAnnotationColorStyle,
  hasUserComment,
} from "../utils/annotationStyles";
import {
  computeClusterPinPositions,
  groupAnnotationsBySegment,
  hitTestPageAnnotations,
  pickClusterPrimaryAnnotation,
  type AnnotationCluster,
} from "../utils/annotationGroups";
import type {
  AnnotationKind,
  PaperAnnotation,
  PaperAnnotationPatch,
  PdfAskPiPayload,
  PreviewElementActionContribution,
  PreviewTextSelection,
  ReaderActionContribution,
  ReaderAnnotationActionContribution,
  SemanticElement,
  SyncTexMatch,
  ZoomIntent,
} from "../types";
import {
  AnnotationPopover,
  type DraftAnnotationData,
} from "./AnnotationPopover";
import { PdfContextMenu } from "./PdfContextMenu";
import {
  PdfPageContextMenu,
  type PdfPageContextTarget,
} from "./PdfPageContextMenu";
import { PdfSemanticOverlay } from "./PdfSemanticOverlay";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfViewerProps {
  mode: "preview" | "reader";
  pdfUrl: string | null;
  reloadToken?: number;
  emptyLabel?: string;
  synctexHighlight?: SyncTexMatch | null;
  semanticElements?: SemanticElement[];
  /**
   * Read Mode only: LaTeX-backed elements for this exact PDF (when its source is
   * available). Pages they cover use them; other pages fall back to PDF-only inference.
   */
  sourceElements?: SemanticElement[];
  selectedElementId?: string | null;
  onSelectElement?: (element: SemanticElement | null) => void;
  onActivateElement?: (element: SemanticElement) => void;
  onInverseSync?: (page: number, xPt: number, yPt: number) => void;
  annotations?: PaperAnnotation[];
  activeAnnotationId?: string | null;
  hoveredAnnotationId?: string | null;
  scrollToPage?: { page: number; nonce: number } | null;
  scrollToAnnotation?: {
    annotationId: string;
    page: number;
    yPt?: number;
    nonce: number;
    openPopover?: boolean;
  } | null;
  readerActions?: ReaderActionContribution[];
  annotationActions?: Array<ReaderAnnotationActionContribution & { pluginId: string }>;
  previewActions?: PreviewElementActionContribution[];
  busyPreviewActionId?: string | null;
  onCreateAnnotation?: (
    ann: Omit<PaperAnnotation, "id" | "paperId" | "createdAt"> & {
      imageBase64?: string;
    },
  ) => Promise<PaperAnnotation | void>;
  onUpdateAnnotation?: (
    annId: string,
    patch: PaperAnnotationPatch,
  ) => Promise<void>;
  onAddAnnotationReply?: (annId: string, body: string) => Promise<void>;
  onDeleteAnnotationReply?: (annId: string, replyId: string) => Promise<void>;
  onDeleteAnnotation?: (annId: string) => Promise<void>;
  onSelectAnnotation?: (annId: string | null) => void;
  onHoverAnnotation?: (annId: string | null) => void;
  onAskPiWithContext?: (opts: PdfAskPiPayload) => void;
  captureSnapshotRef?: React.MutableRefObject<
    ((page: number, rect: PtRect) => Promise<string | undefined>) | null
  >;
  onCurrentPageChange?: (page: number) => void;
  onPreviewAction?: (opts: {
    action: PreviewElementActionContribution;
    element: SemanticElement;
    page: number;
    selection?: PreviewTextSelection;
    snapshotDataUrl?: string;
    inputValue?: string;
  }) => void | Promise<void>;
  onPreviewTextAction?: (opts: {
    kind: "locate" | "rewrite" | "ask-pi";
    selection: PreviewTextSelection;
    snapshotDataUrl?: string;
  }) => void | Promise<void>;
  onRegionAction?: (opts: {
    action: ReaderActionContribution;
    page: number;
    rect: { x: number; y: number; width: number; height: number };
    imageBase64: string;
    label: string;
    text?: string;
    inputText?: string;
  }) => void;
  onAnnotationAction?: (opts: {
    action: ReaderAnnotationActionContribution & { pluginId: string };
    annotation: PaperAnnotation;
  }) => void;
}

interface PageMeta {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
}

interface DraftSelection {
  page: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export function PdfViewer({
  mode,
  pdfUrl,
  reloadToken = 0,
  emptyLabel,
  synctexHighlight,
  semanticElements = [],
  sourceElements,
  selectedElementId,
  onSelectElement,
  onActivateElement,
  onInverseSync,
  annotations = [],
  activeAnnotationId = null,
  hoveredAnnotationId = null,
  scrollToPage,
  scrollToAnnotation,
  readerActions = [],
  annotationActions = [],
  previewActions = [],
  busyPreviewActionId = null,
  onCreateAnnotation,
  onUpdateAnnotation,
  onAddAnnotationReply,
  onDeleteAnnotationReply,
  onDeleteAnnotation,
  onSelectAnnotation,
  onHoverAnnotation,
  onAskPiWithContext,
  captureSnapshotRef,
  onCurrentPageChange,
  onPreviewAction,
  onPreviewTextAction,
  onRegionAction,
  onAnnotationAction,
}: PdfViewerProps) {
  const { t, tx } = useI18n();
  const { isMobile } = useLayout();
  const initialZoom = mode === "reader" ? 1.15 : 1.05;
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<PageMeta[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState(initialZoom);
  const [renderZoom, setRenderZoom] = useState(initialZoom);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [readerTool, setReaderTool] = useState<"paragraph" | "highlight">(
    "paragraph",
  );
  const [inspectAll, setInspectAll] = useState<boolean>(() => {
    try {
      return localStorage.getItem("paperpi.pdf.inspectElements") === "1";
    } catch {
      return false;
    }
  });
  const [hoveredElementId, setHoveredElementId] = useState<string | null>(null);
  const [selectedReaderElementId, setSelectedReaderElementId] = useState<string | null>(null);
  const [hoveredReaderElementId, setHoveredReaderElementId] = useState<string | null>(null);
  const [inkCache, setInkCache] = useState<{
    docKey: string;
    pages: Record<number, PagePdfInk>;
  }>({ docKey: "", pages: {} });
  const [textLayoutCache, setTextLayoutCache] = useState<{
    docKey: string;
    pages: Record<number, PageTextLayout>;
  }>({ docKey: "", pages: {} });
  const [textSelectionBar, setTextSelectionBar] = useState<{
    page: number;
    rects: PtRect[];
    text: string;
    anchorRect: PtRect;
  } | null>(null);
  const [copiedSelection, setCopiedSelection] = useState(false);
  const [copiedElement, setCopiedElement] = useState(false);
  const [draftAnnotation, setDraftAnnotation] =
    useState<DraftAnnotationData | null>(null);
  const [openAnnotationId, setOpenAnnotationId] = useState<string | null>(null);
  const [openAnnotationCompose, setOpenAnnotationCompose] = useState(false);
  const [openAnnotationComposeNonce, setOpenAnnotationComposeNonce] = useState(0);
  const [openOverlapIds, setOpenOverlapIds] = useState<string[] | null>(null);
  const [flashingAnnotationId, setFlashingAnnotationId] = useState<string | null>(
    null,
  );

  const [draftBox, setDraftBox] = useState<DraftSelection | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    element: SemanticElement;
    page: number;
    selection?: PreviewTextSelection;
    x: number;
    y: number;
    snapshotDataUrl?: string;
  } | null>(null);
  const [pageContextMenu, setPageContextMenu] = useState<{
    target: PdfPageContextTarget;
    x: number;
    y: number;
  } | null>(null);
  const [previewTextBar, setPreviewTextBar] =
    useState<PreviewTextSelection | null>(null);
  const [copiedPreviewSelection, setCopiedPreviewSelection] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const textLayerRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pageBoxRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const renderedKeysRef = useRef<Map<number, string>>(new Map());
  const canvasInFlightRef = useRef<Map<number, string>>(new Map());
  const textLayerRenderedKeysRef = useRef<Map<number, string>>(new Map());
  const textLayerInFlightRef = useRef<Map<number, string>>(new Map());
  const renderTasksRef = useRef<Map<number, { cancel: () => void }>>(new Map());
  const textLayerTasksRef = useRef<Map<number, { cancel: () => void }>>(new Map());
  const textContentCacheRef = useRef<Map<string, any>>(new Map());
  const visiblePagesRef = useRef<Set<number>>(new Set([1, 2, 3]));
  const lastSyncKey = useRef<string>("");
  const lastSelectedScrollId = useRef<string>("");
  const lastScrollNonce = useRef<number>(0);
  const lastScrollAnnNonce = useRef<number>(0);
  const autoFittedPdfRef = useRef<string>("");
  const hoverRafRef = useRef<number | null>(null);
  const inkExtractingRef = useRef<Set<string>>(new Set());
  const mouseDownPosRef = useRef<{ page: number; x: number; y: number } | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const renderZoomTimerRef = useRef<number | null>(null);
  const pendingScrollAnchorRef = useRef<{
    pageNumber: number;
    pointInPageXPt: number;
    pointInPageYPt: number;
    viewportRelX: number;
    viewportRelY: number;
  } | null>(null);
  const [pageInput, setPageInput] = useState("1");

  const currentDocKey = `${pdfUrl || ""}:${reloadToken}`;

  useEffect(() => {
    try {
      localStorage.setItem("paperpi.pdf.inspectElements", inspectAll ? "1" : "0");
    } catch {
      // ignore storage errors
    }
  }, [inspectAll]);

  useEffect(() => {
    setInkCache({ docKey: currentDocKey, pages: {} });
    setTextLayoutCache({ docKey: currentDocKey, pages: {} });
    inkExtractingRef.current.clear();
    textContentCacheRef.current.clear();
    renderedKeysRef.current.clear();
    canvasInFlightRef.current.clear();
    textLayerRenderedKeysRef.current.clear();
    textLayerInFlightRef.current.clear();
    setHoveredElementId(null);
    setSelectedReaderElementId(null);
    setHoveredReaderElementId(null);
    setCopiedElement(false);
    setTextSelectionBar(null);
    setPreviewTextBar(null);
    setDraftAnnotation(null);
    setOpenAnnotationId(null);
    setOpenAnnotationCompose(false);
    setOpenOverlapIds(null);
    setFlashingAnnotationId(null);
    setContextMenu(null);
    setPageContextMenu(null);
    lastSelectedScrollId.current = "";
  }, [currentDocKey]);

  useEffect(() => {
    setPreviewTextBar(null);
    setContextMenu(null);
    setPageContextMenu(null);
  }, [zoom]);

  useEffect(() => {
    onCurrentPageChange?.(currentPage);
  }, [currentPage, onCurrentPageChange]);

  useEffect(() => {
    setDraftBox(null);
    setTextSelectionBar(null);
    setHoveredReaderElementId(null);
    setSelectedReaderElementId(null);
  }, [readerTool]);

  useEffect(() => {
    if (mode !== "reader") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        Boolean(target) &&
        (target!.tagName === "INPUT" ||
          target!.tagName === "TEXTAREA" ||
          target!.tagName === "SELECT" ||
          target!.isContentEditable);
      if (e.key === "Escape") {
        setDraftAnnotation(null);
        setTextSelectionBar(null);
        setSelectedReaderElementId(null);
        setOpenAnnotationId(null);
        setOpenAnnotationCompose(false);
        setOpenOverlapIds(null);
        window.getSelection()?.removeAllRanges();
        return;
      }
      if (isEditable || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "1") setReaderTool("paragraph");
      else if (e.key === "2") setReaderTool("highlight");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && pageContextMenu) {
        setPageContextMenu(null);
        return;
      }
      if (mode !== "preview") return;
      if (e.key === "Escape") {
        setPreviewTextBar(null);
        setContextMenu(null);
        setPageContextMenu(null);
        window.getSelection()?.removeAllRanges();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, pageContextMenu]);

  const effectiveSemanticElements = useMemo(() => {
    if (mode !== "preview" || semanticElements.length === 0) {
      return semanticElements;
    }
    if (inkCache.docKey !== currentDocKey) {
      return semanticElements;
    }
    let next = semanticElements;
    for (const [pageStr, ink] of Object.entries(inkCache.pages)) {
      const pageNum = Number(pageStr);
      if (Number.isFinite(pageNum)) {
        next = refinePageElementsWithInk(next, pageNum, ink);
      }
    }
    return next;
  }, [mode, semanticElements, inkCache, currentDocKey]);

  const refinedSourceElements = useMemo<SemanticElement[]>(() => {
    if (mode !== "reader" || !sourceElements || sourceElements.length === 0) {
      return [];
    }
    if (inkCache.docKey !== currentDocKey) return sourceElements;
    let next = sourceElements;
    for (const [pageStr, ink] of Object.entries(inkCache.pages)) {
      const pageNum = Number(pageStr);
      if (Number.isFinite(pageNum)) {
        next = refinePageElementsWithInk(next, pageNum, ink);
      }
    }
    return next;
  }, [mode, sourceElements, inkCache, currentDocKey]);

  const readerElements = useMemo<ReaderSemanticElement[]>(() => {
    if (mode !== "reader" || textLayoutCache.docKey !== currentDocKey) {
      return [];
    }
    const pageNums = Object.keys(textLayoutCache.pages)
      .map(Number)
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    const all: ReaderSemanticElement[] = [];
    const validInk = inkCache.docKey === currentDocKey ? inkCache.pages : {};
    const sourcePages = sourceElementPages(refinedSourceElements);
    for (const p of pageNums) {
      const layout = textLayoutCache.pages[p];
      if (!layout) continue;
      if (sourcePages.has(p)) {
        all.push(...buildReaderElementsFromSource(refinedSourceElements, layout));
      } else {
        all.push(...buildReaderPageElements(layout, validInk[p]));
      }
    }
    return all;
  }, [mode, textLayoutCache, inkCache, currentDocKey, refinedSourceElements]);

  const selectedReaderElement = useMemo(
    () =>
      selectedReaderElementId
        ? readerElements.find((el) => el.id === selectedReaderElementId) ?? null
        : null,
    [readerElements, selectedReaderElementId],
  );

  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  const computeFitWidthZoom = useCallback(
    (firstPageWidthPt: number): number | null => {
      const el = containerRef.current;
      if (!el || el.clientWidth <= 80 || firstPageWidthPt <= 0) return null;
      const horizontalMargin = isMobile ? 20 : 48;
      const minZoom = isMobile ? 0.35 : 0.4;
      const raw = (el.clientWidth - horizontalMargin) / firstPageWidthPt;
      return Math.min(2.4, Math.max(minZoom, Number(raw.toFixed(2))));
    },
    [isMobile],
  );

  const scheduleRenderZoom = useCallback((nextZoom: number, delayMs: number) => {
    if (renderZoomTimerRef.current !== null) {
      window.clearTimeout(renderZoomTimerRef.current);
      renderZoomTimerRef.current = null;
    }
    if (delayMs <= 0) {
      setRenderZoom(nextZoom);
      return;
    }
    renderZoomTimerRef.current = window.setTimeout(() => {
      renderZoomTimerRef.current = null;
      setRenderZoom(nextZoom);
    }, delayMs);
  }, []);

  const captureZoomAnchor = useCallback(
    (clientX?: number, clientY?: number) => {
      const container = containerRef.current;
      const currentPages = pagesRef.current;
      if (!container || currentPages.length === 0) return;

      const cRect = container.getBoundingClientRect();
      const usePointer =
        typeof clientX === "number" &&
        typeof clientY === "number" &&
        clientX >= cRect.left &&
        clientX <= cRect.right &&
        clientY >= cRect.top &&
        clientY <= cRect.bottom;
      const focalX = usePointer ? clientX! : cRect.left + cRect.width / 2;
      const focalY = usePointer ? clientY! : cRect.top + cRect.height / 2;

      let chosenPageNumber = currentPages[0].pageNumber;
      let chosenRect: DOMRect | null = null;
      let bestDist = Infinity;

      for (const meta of currentPages) {
        const el = pageBoxRefs.current.get(meta.pageNumber);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (focalY >= r.top && focalY <= r.bottom) {
          chosenPageNumber = meta.pageNumber;
          chosenRect = r;
          break;
        }
        const dist =
          focalY < r.top ? r.top - focalY : focalY - r.bottom;
        if (dist < bestDist) {
          bestDist = dist;
          chosenPageNumber = meta.pageNumber;
          chosenRect = r;
        }
      }

      if (!chosenRect) return;
      const curZoom = zoomRef.current > 0 ? zoomRef.current : 1;
      pendingScrollAnchorRef.current = {
        pageNumber: chosenPageNumber,
        pointInPageXPt: (focalX - chosenRect.left) / curZoom,
        pointInPageYPt: (focalY - chosenRect.top) / curZoom,
        viewportRelX: focalX - cRect.left,
        viewportRelY: focalY - cRect.top,
      };
    },
    [],
  );

  useLayoutEffect(() => {
    const anchor = pendingScrollAnchorRef.current;
    if (!anchor) return;
    pendingScrollAnchorRef.current = null;
    const container = containerRef.current;
    const pageEl = pageBoxRefs.current.get(anchor.pageNumber);
    if (!container || !pageEl) return;
    const { scrollLeft, scrollTop } = computeAnchoredScroll({
      newZoom: zoom,
      pageOffsetLeft: pageEl.offsetLeft,
      pageOffsetTop: pageEl.offsetTop,
      pointInPageXPt: anchor.pointInPageXPt,
      pointInPageYPt: anchor.pointInPageYPt,
      viewportRelX: anchor.viewportRelX,
      viewportRelY: anchor.viewportRelY,
    });
    container.scrollLeft = scrollLeft;
    container.scrollTop = scrollTop;
  }, [zoom]);

  const applyZoomIntent = useCallback(
    (intent: ZoomIntent): boolean => {
      const currentPages = pagesRef.current;
      if (currentPages.length === 0) return false;
      const minZoom = isMobile ? 0.35 : 0.4;
      const maxZoom = 3.5;
      const fitZoom = computeFitWidthZoom(currentPages[0].widthPt) ?? initialZoom;
      const nextZoom = computeNextZoom(zoomRef.current, intent, {
        min: minZoom,
        max: maxZoom,
        step: 0.1,
        resetZoom: fitZoom,
      });

      if (Math.abs(nextZoom - zoomRef.current) < 0.001) {
        return true;
      }

      captureZoomAnchor(intent.clientX, intent.clientY);
      setZoom(nextZoom);
      scheduleRenderZoom(
        nextZoom,
        intent.kind === "zoom-scale" ? 120 : 50,
      );
      return true;
    },
    [isMobile, initialZoom, computeFitWidthZoom, captureZoomAnchor, scheduleRenderZoom],
  );

  useZoomTakeover({
    id: mode === "reader" ? "pdf-reader" : "pdf-preview",
    target: "pdf",
    priority: mode === "reader" ? 100 : 80,
    modes: mode === "reader" ? ["read"] : ["write"],
    container: () => containerRef.current,
    acceptKeyboard: true,
    fallbackInMode: mode === "reader",
    enabled: Boolean(pdfUrl),
    canHandle: () => pagesRef.current.length > 0,
    onZoom: applyZoomIntent,
  });

  // Re-fit page width smoothly when switching between desktop and mobile layouts
  useEffect(() => {
    if (!pages[0]) return;
    const raf = requestAnimationFrame(() => {
      const fit = computeFitWidthZoom(pages[0].widthPt);
      if (fit !== null) {
        setZoom(fit);
        scheduleRenderZoom(fit, 0);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isMobile, pages, computeFitWidthZoom, scheduleRenderZoom]);

  const renderSinglePage = useCallback(
    async (pageNumber: number) => {
      if (!pdfDoc) return;
      const canvas = canvasRefs.current.get(pageNumber);
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const targetKey = `${pdfUrl}:${reloadToken}:${renderZoom}:${dpr}`;
      const canvasDone =
        renderedKeysRef.current.get(pageNumber) === targetKey ||
        canvasInFlightRef.current.get(pageNumber) === targetKey;
      const textLayerEl = textLayerRefs.current.get(pageNumber);
      const textLayerDone =
        !textLayerEl ||
        textLayerRenderedKeysRef.current.get(pageNumber) === targetKey ||
        textLayerInFlightRef.current.get(pageNumber) === targetKey;

      if (canvasDone && textLayerDone) return;

      try {
        const page = await pdfDoc.getPage(pageNumber);
        const vp1 = page.getViewport({ scale: 1 });
        setPages((prev) => {
          const cur = prev[pageNumber - 1];
          if (
            !cur ||
            (Math.abs(cur.widthPt - vp1.width) < 0.5 &&
              Math.abs(cur.heightPt - vp1.height) < 0.5)
          ) {
            return prev;
          }
          const next = [...prev];
          next[pageNumber - 1] = {
            pageNumber,
            widthPt: vp1.width,
            heightPt: vp1.height,
          };
          return next;
        });
        const vp = page.getViewport({ scale: renderZoom });

        if (
          renderedKeysRef.current.get(pageNumber) !== targetKey &&
          canvasInFlightRef.current.get(pageNumber) !== targetKey
        ) {
          const prevTask = renderTasksRef.current.get(pageNumber);
          if (prevTask) {
            prevTask.cancel();
            renderTasksRef.current.delete(pageNumber);
          }

          canvasInFlightRef.current.set(pageNumber, targetKey);
          try {
            canvas.width = Math.floor(vp.width * dpr);
            canvas.height = Math.floor(vp.height * dpr);
            canvas.style.width = "100%";
            canvas.style.height = "100%";

            const renderTask = page.render({
              canvas,
              viewport: vp,
              transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
            });
            renderTasksRef.current.set(pageNumber, renderTask);
            await renderTask.promise;
            renderedKeysRef.current.set(pageNumber, targetKey);
          } catch (err) {
            if ((err as { name?: string })?.name !== "RenderingCancelledException") {
              console.warn("[PdfViewer] Canvas render failed", pageNumber, err);
            }
          } finally {
            if (canvasInFlightRef.current.get(pageNumber) === targetKey) {
              canvasInFlightRef.current.delete(pageNumber);
            }
          }
        }

        const pageDocKey = `${currentDocKey}:${pageNumber}`;
        let textContent = textContentCacheRef.current.get(pageDocKey);
        if (!textContent) {
          textContent = await page.getTextContent();
          textContentCacheRef.current.set(pageDocKey, textContent);
        }

        if (mode === "reader") {
          const vp1 = page.getViewport({ scale: 1 });
          setTextLayoutCache((prev) => {
            const base = prev.docKey === currentDocKey ? prev.pages : {};
            if (base[pageNumber]) return prev;
            const layout = extractPageTextLayout(
              textContent.items as RawPdfTextItem[],
              pageNumber,
              vp1.width,
              vp1.height,
              vp1.transform,
            );
            return {
              docKey: currentDocKey,
              pages: { ...base, [pageNumber]: layout },
            };
          });
        }

        if (
          textLayerEl &&
          textLayerRenderedKeysRef.current.get(pageNumber) !== targetKey &&
          textLayerInFlightRef.current.get(pageNumber) !== targetKey
        ) {
          const prevTl = textLayerTasksRef.current.get(pageNumber);
          if (prevTl) {
            prevTl.cancel();
            textLayerTasksRef.current.delete(pageNumber);
          }

          textLayerInFlightRef.current.set(pageNumber, targetKey);
          try {
            textLayerEl.replaceChildren();
            textLayerEl.style.setProperty("--scale-factor", String(vp.scale));
            textLayerEl.style.setProperty("--total-scale-factor", String(vp.scale));
            const textLayer = new pdfjsLib.TextLayer({
              textContentSource: textContent,
              container: textLayerEl,
              viewport: vp,
            });
            const parsedMinFs = Number.parseFloat(
              textLayerEl.style.getPropertyValue("--min-font-size"),
            );
            if (!Number.isFinite(parsedMinFs) || parsedMinFs <= 0) {
              textLayerEl.style.setProperty("--min-font-size", "1");
            }
            textLayerEl.style.width = `${Math.floor(vp.width)}px`;
            textLayerEl.style.height = `${Math.floor(vp.height)}px`;
            textLayerTasksRef.current.set(pageNumber, textLayer);
            await textLayer.render();
            const endEl = document.createElement("div");
            endEl.className = "endOfContent";
            textLayerEl.appendChild(endEl);
            textLayerRenderedKeysRef.current.set(pageNumber, targetKey);
          } catch (err) {
            if ((err as { name?: string })?.name !== "AbortException") {
              console.warn("[PdfViewer] TextLayer render failed", pageNumber, err);
            }
          } finally {
            if (textLayerInFlightRef.current.get(pageNumber) === targetKey) {
              textLayerInFlightRef.current.delete(pageNumber);
            }
          }
        }

        if (mode === "preview" || mode === "reader") {
          const inkKey = `${currentDocKey}:${pageNumber}`;
          if (!inkExtractingRef.current.has(inkKey)) {
            inkExtractingRef.current.add(inkKey);
            void extractPagePdfInk(page).then((ink) => {
              setInkCache((prev) => {
                const base =
                  prev.docKey === currentDocKey
                    ? prev.pages
                    : {};
                if (base[pageNumber]) return prev;
                return {
                  docKey: currentDocKey,
                  pages: { ...base, [pageNumber]: ink },
                };
              });
            });
          }
        }
      } catch (err) {
        console.warn("[PdfViewer] Page load failed", pageNumber, err);
      }
    },
    [pdfDoc, pdfUrl, reloadToken, renderZoom, mode, currentDocKey],
  );

  // Load PDF document
  useEffect(() => {
    if (!pdfUrl) {
      setPdfDoc(null);
      setPages([]);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    const separator = pdfUrl.includes("?") ? "&" : "?";
    const versionedUrl = `${pdfUrl}${separator}t=${reloadToken}`;

    const task = pdfjsLib.getDocument({
      url: versionedUrl,
      disableAutoFetch: true,
      disableStream: false,
      rangeChunkSize: 65536,
    });
    task.promise
      .then(async (doc) => {
        if (cancelled) return;
        const p1 = doc.numPages > 0 ? await doc.getPage(1) : null;
        const vp1 = p1 ? p1.getViewport({ scale: 1 }) : { width: 612, height: 792 };
        const metas: PageMeta[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          metas.push({
            pageNumber: i,
            widthPt: vp1.width,
            heightPt: vp1.height,
          });
        }
        if (cancelled) return;
        setPdfDoc(doc);
        setPages(metas);
        renderedKeysRef.current.clear();
        const pdfKey = `${pdfUrl}`;
        if (metas[0] && autoFittedPdfRef.current !== pdfKey) {
          autoFittedPdfRef.current = pdfKey;
          const fit = computeFitWidthZoom(metas[0].widthPt);
          if (fit !== null) {
            setZoom(fit);
            scheduleRenderZoom(fit, 0);
          }
        }
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
        setPdfDoc(null);
        setPages([]);
        setLoading(false);
      });

    return () => {
      cancelled = true;
      void task.destroy();
    };
  }, [pdfUrl, reloadToken, computeFitWidthZoom, scheduleRenderZoom]);

  // Lazy HiDPI rendering with IntersectionObserver (viewport + neighbor buffer)
  useEffect(() => {
    if (!pdfDoc || pages.length === 0) return;
    renderedKeysRef.current.clear();
    textLayerRenderedKeysRef.current.clear();

    const triggerVisibleAndNeighbors = () => {
      const batch = new Set<number>([1, 2]);
      for (const p of visiblePagesRef.current) {
        for (let d = -1; d <= 2; d++) {
          const n = p + d;
          if (n >= 1 && n <= pages.length) batch.add(n);
        }
      }
      for (const p of batch) {
        void renderSinglePage(p);
      }
    };

    triggerVisibleAndNeighbors();

    const root = containerRef.current;
    if (!root || typeof IntersectionObserver === "undefined") {
      for (const meta of pages) void renderSinglePage(meta.pageNumber);
      return;
    }

    const obs = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const pageAttr = (entry.target as HTMLElement).dataset.pageNumber;
          const num = pageAttr ? Number(pageAttr) : 0;
          if (!num) continue;
          if (entry.isIntersecting) {
            visiblePagesRef.current.add(num);
            changed = true;
          } else {
            visiblePagesRef.current.delete(num);
          }
        }
        if (changed) triggerVisibleAndNeighbors();
      },
      { root, rootMargin: "500px 0px" },
    );

    for (const meta of pages) {
      const box = pageBoxRefs.current.get(meta.pageNumber);
      if (box) obs.observe(box);
    }

    return () => {
      obs.disconnect();
      for (const rt of renderTasksRef.current.values()) rt.cancel();
      renderTasksRef.current.clear();
      canvasInFlightRef.current.clear();
      for (const tl of textLayerTasksRef.current.values()) tl.cancel();
      textLayerTasksRef.current.clear();
      textLayerInFlightRef.current.clear();
    };
  }, [pdfDoc, pages, renderZoom, renderSinglePage]);

  // Scroll SyncTeX target page into view when highlight changes
  useEffect(() => {
    if (!synctexHighlight) return;
    const key = `${synctexHighlight.file}:${synctexHighlight.line}:${synctexHighlight.page}`;
    if (key === lastSyncKey.current) return;
    lastSyncKey.current = key;
    const el = pageBoxRefs.current.get(synctexHighlight.page);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      setCurrentPage(synctexHighlight.page);
    }
  }, [synctexHighlight]);

  // Scroll selected semantic element's page into view when editor moves selection
  useEffect(() => {
    if (mode !== "preview" || !selectedElementId) return;
    if (selectedElementId === lastSelectedScrollId.current) return;
    const target = effectiveSemanticElements.find(
      (e) => e.id === selectedElementId && e.rects.length > 0,
    );
    if (!target) return;
    lastSelectedScrollId.current = selectedElementId;
    const targetPage = target.rects[0].page;
    const el = pageBoxRefs.current.get(targetPage);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      setCurrentPage(targetPage);
    }
  }, [mode, selectedElementId, effectiveSemanticElements]);

  useEffect(() => {
    return () => {
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
      }
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      if (renderZoomTimerRef.current !== null) {
        window.clearTimeout(renderZoomTimerRef.current);
      }
    };
  }, []);

  const prevAnnotationsRef = useRef(annotations);
  useEffect(() => {
    const prev = prevAnnotationsRef.current;
    prevAnnotationsRef.current = annotations;
    if (
      openAnnotationId &&
      !annotations.some((a) => a.id === openAnnotationId) &&
      prev.some((a) => a.id === openAnnotationId)
    ) {
      setOpenAnnotationId(null);
      setOpenAnnotationCompose(false);
      setOpenOverlapIds(null);
    }
  }, [annotations, openAnnotationId]);

  const { clustersByPage, clusterByAnnId } = useMemo(() => {
    const clusters = groupAnnotationsBySegment(annotations);
    const byPage = new Map<number, AnnotationCluster<PaperAnnotation>[]>();
    const byAnnId = new Map<string, AnnotationCluster<PaperAnnotation>>();
    for (const cluster of clusters) {
      const list = byPage.get(cluster.page);
      if (list) list.push(cluster);
      else byPage.set(cluster.page, [cluster]);
      for (const ann of cluster.annotations) {
        byAnnId.set(ann.id, cluster);
      }
    }
    return { clustersByPage: byPage, clusterByAnnId: byAnnId };
  }, [annotations]);

  // Scroll to requested page (e.g. from Highlights sidebar or Reader side panels)
  useEffect(() => {
    if (!scrollToPage || scrollToPage.nonce === lastScrollNonce.current) return;
    const el = pageBoxRefs.current.get(scrollToPage.page);
    if (el) {
      lastScrollNonce.current = scrollToPage.nonce;
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      setCurrentPage(scrollToPage.page);
    }
  }, [scrollToPage, pages]);

  // Scroll to exact annotation position and optionally open popover
  useEffect(() => {
    if (!scrollToAnnotation || scrollToAnnotation.nonce === lastScrollAnnNonce.current) {
      return;
    }
    const el = pageBoxRefs.current.get(scrollToAnnotation.page);
    const container = containerRef.current;
    if (!el || !container) return;

    lastScrollAnnNonce.current = scrollToAnnotation.nonce;
    const yPx = (scrollToAnnotation.yPt ?? 0) * zoom;
    const targetTop = Math.max(
      0,
      el.offsetTop + yPx - Math.min(140, container.clientHeight * 0.25),
    );
    container.scrollTo({ top: targetTop, behavior: "smooth" });
    setCurrentPage(scrollToAnnotation.page);
    setFlashingAnnotationId(scrollToAnnotation.annotationId);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      setFlashingAnnotationId(null);
      flashTimerRef.current = null;
    }, 1500);

    if (scrollToAnnotation.openPopover) {
      setDraftAnnotation(null);
      setTextSelectionBar(null);
      setOpenAnnotationCompose(false);
      setOpenOverlapIds(null);
      setOpenAnnotationId(scrollToAnnotation.annotationId);
    }
  }, [scrollToAnnotation, pages, zoom]);

  const handleScroll = () => {
    const container = containerRef.current;
    if (!container) return;
    const mid = container.scrollTop + container.clientHeight * 0.35;
    for (const meta of pages) {
      const el = pageBoxRefs.current.get(meta.pageNumber);
      if (!el) continue;
      if (el.offsetTop <= mid && el.offsetTop + el.offsetHeight >= mid) {
        setCurrentPage(meta.pageNumber);
        break;
      }
    }
  };

  const openHitAnnotationAtPoint = useCallback(
    (pageNumber: number, xPt: number, yPt: number): boolean => {
      const hitAnns = hitTestPageAnnotations(annotations, pageNumber, xPt, yPt);
      if (hitAnns.length === 0) return false;
      const primaryCluster = clusterByAnnId.get(hitAnns[0].id);
      const targetAnn = primaryCluster
        ? pickClusterPrimaryAnnotation(primaryCluster, {
            activeId: activeAnnotationId,
          })
        : hitAnns[0];
      const seenClusters = new Set<string>();
      if (primaryCluster) seenClusters.add(primaryCluster.id);
      const otherIds: string[] = [];
      for (const h of hitAnns) {
        const cl = clusterByAnnId.get(h.id);
        if (primaryCluster && cl?.id === primaryCluster.id) continue;
        if (cl && seenClusters.has(cl.id)) continue;
        if (cl) seenClusters.add(cl.id);
        otherIds.push(h.id);
      }
      setDraftAnnotation(null);
      setTextSelectionBar(null);
      setSelectedReaderElementId(null);
      setOpenAnnotationCompose(false);
      setOpenOverlapIds(otherIds.length > 0 ? otherIds : null);
      setOpenAnnotationId(targetAnn.id);
      onSelectAnnotation?.(targetAnn.id);
      return true;
    },
    [annotations, clusterByAnnId, activeAnnotationId, onSelectAnnotation],
  );

  const cropRectSnapshot = useCallback(
    (pageNumber: number, rectPt: PtRect): string | undefined => {
      const sourceCanvas = canvasRefs.current.get(pageNumber);
      const pageMeta = pages.find((p) => p.pageNumber === pageNumber);
      if (
        !sourceCanvas ||
        !pageMeta ||
        sourceCanvas.width === 0 ||
        sourceCanvas.height === 0
      ) {
        return undefined;
      }
      const scaleX = sourceCanvas.width / pageMeta.widthPt;
      const scaleY = sourceCanvas.height / pageMeta.heightPt;
      const sx = Math.max(0, Math.floor(rectPt.x * scaleX));
      const sy = Math.max(0, Math.floor(rectPt.y * scaleY));
      const sw = Math.max(
        1,
        Math.min(sourceCanvas.width - sx, Math.ceil(rectPt.width * scaleX)),
      );
      const sh = Math.max(
        1,
        Math.min(sourceCanvas.height - sy, Math.ceil(rectPt.height * scaleY)),
      );

      const MAX_CROP_DIM = 1600;
      const downscale = Math.min(1, MAX_CROP_DIM / Math.max(sw, sh));
      const outW = Math.max(1, Math.round(sw * downscale));
      const outH = Math.max(1, Math.round(sh * downscale));

      const cropCanvas = document.createElement("canvas");
      cropCanvas.width = outW;
      cropCanvas.height = outH;
      const cropCtx = cropCanvas.getContext("2d");
      if (!cropCtx) return undefined;
      cropCtx.fillStyle = "#FFFFFF";
      cropCtx.fillRect(0, 0, outW, outH);
      cropCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
      return cropCanvas.toDataURL("image/png");
    },
    [pages],
  );

  const captureRegionSnapshotAsync = useCallback(
    async (pageNumber: number, rectPt: PtRect): Promise<string | undefined> => {
      const live = cropRectSnapshot(pageNumber, rectPt);
      if (live) return live;
      if (!pdfDoc) return undefined;
      try {
        const page = await pdfDoc.getPage(pageNumber);
        const vp1 = page.getViewport({ scale: 1 });
        const scale = Math.min(2, 2400 / Math.max(vp1.width, vp1.height, 1));
        const vp = page.getViewport({ scale });
        const offCanvas = document.createElement("canvas");
        offCanvas.width = Math.max(1, Math.floor(vp.width));
        offCanvas.height = Math.max(1, Math.floor(vp.height));
        const renderTask = page.render({
          canvas: offCanvas,
          viewport: vp,
        });
        await renderTask.promise;

        const scaleX = offCanvas.width / vp1.width;
        const scaleY = offCanvas.height / vp1.height;
        const sx = Math.max(0, Math.floor(rectPt.x * scaleX));
        const sy = Math.max(0, Math.floor(rectPt.y * scaleY));
        const sw = Math.max(
          1,
          Math.min(offCanvas.width - sx, Math.ceil(rectPt.width * scaleX)),
        );
        const sh = Math.max(
          1,
          Math.min(offCanvas.height - sy, Math.ceil(rectPt.height * scaleY)),
        );
        const MAX_CROP_DIM = 1600;
        const downscale = Math.min(1, MAX_CROP_DIM / Math.max(sw, sh));
        const outW = Math.max(1, Math.round(sw * downscale));
        const outH = Math.max(1, Math.round(sh * downscale));

        const cropCanvas = document.createElement("canvas");
        cropCanvas.width = outW;
        cropCanvas.height = outH;
        const cropCtx = cropCanvas.getContext("2d");
        if (!cropCtx) return undefined;
        cropCtx.fillStyle = "#FFFFFF";
        cropCtx.fillRect(0, 0, outW, outH);
        cropCtx.drawImage(offCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
        return cropCanvas.toDataURL("image/png");
      } catch {
        return undefined;
      }
    },
    [cropRectSnapshot, pdfDoc],
  );

  useEffect(() => {
    if (!captureSnapshotRef) return;
    captureSnapshotRef.current = captureRegionSnapshotAsync;
    return () => {
      if (captureSnapshotRef.current === captureRegionSnapshotAsync) {
        captureSnapshotRef.current = null;
      }
    };
  }, [captureSnapshotRef, captureRegionSnapshotAsync]);

  const extractDomTextSelection = useCallback(
    (preferredPage?: number) => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
      const text = sel.toString().replace(/\s+/g, " ").trim();
      if (!text) return null;

      const range = sel.getRangeAt(0);
      let anchorInTextLayer = false;
      for (const tl of textLayerRefs.current.values()) {
        if (tl.contains(sel.anchorNode) || tl.contains(sel.focusNode)) {
          anchorInTextLayer = true;
          break;
        }
      }
      if (!anchorInTextLayer) return null;

      const rawClientRects = Array.from(range.getClientRects());
      const touchedPages: Array<{ pageNumber: number; rects: PtRect[] }> = [];

      for (const meta of pages) {
        const pageEl = pageBoxRefs.current.get(meta.pageNumber);
        const tlEl = textLayerRefs.current.get(meta.pageNumber);
        if (!pageEl || !tlEl) continue;
        try {
          if (!range.intersectsNode(tlEl)) continue;
        } catch {
          continue;
        }
        const pageBox = pageEl.getBoundingClientRect();
        const pageClientRects = rawClientRects
          .filter(
            (r) =>
              r.width > 0.5 &&
              r.height > 0.5 &&
              r.right > pageBox.left &&
              r.left < pageBox.right &&
              r.bottom > pageBox.top &&
              r.top < pageBox.bottom,
          )
          .map((r) => ({
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
          }));
        const merged = mergeClientRectsToPagePt(
          pageClientRects,
          { left: pageBox.left, top: pageBox.top },
          zoom,
          meta.widthPt,
          meta.heightPt,
        );
        if (merged.length > 0) {
          touchedPages.push({ pageNumber: meta.pageNumber, rects: merged });
        }
      }

      if (touchedPages.length === 0) return null;

      const anchorEntry =
        (preferredPage !== undefined
          ? touchedPages.find((p) => p.pageNumber === preferredPage)
          : undefined) ?? touchedPages[touchedPages.length - 1];

      const minX = Math.min(...anchorEntry.rects.map((r) => r.x));
      const minY = Math.min(...anchorEntry.rects.map((r) => r.y));
      const maxX = Math.max(...anchorEntry.rects.map((r) => r.x + r.width));
      const maxY = Math.max(...anchorEntry.rects.map((r) => r.y + r.height));
      const anchorRect: PtRect = {
        x: minX,
        y: minY,
        width: Math.max(8, maxX - minX),
        height: Math.max(8, maxY - minY),
      };

      return {
        page: anchorEntry.pageNumber,
        pages: touchedPages.map((p) => p.pageNumber),
        rects: anchorEntry.rects,
        anchorRect,
        text,
        touchedPages,
      };
    },
    [pages, zoom],
  );

  const extractPreviewSelection = useCallback(
    (preferredPage?: number): PreviewTextSelection | null => {
      const base = extractDomTextSelection(preferredPage);
      if (!base) return null;

      const seenIds = new Set<string>();
      const overlappingElements: SemanticElement[] = [];
      for (const entry of base.touchedPages) {
        const matches = findElementsOverlappingRects(
          effectiveSemanticElements,
          entry.pageNumber,
          entry.rects,
        );
        for (const el of matches) {
          if (!seenIds.has(el.id)) {
            seenIds.add(el.id);
            overlappingElements.push(el);
          }
        }
      }
      overlappingElements.sort((a, b) => {
        const fileCmp = a.file.localeCompare(b.file);
        if (fileCmp !== 0) return fileCmp;
        if (a.startLine !== b.startLine) return a.startLine - b.startLine;
        return a.endLine - b.endLine;
      });

      return {
        page: base.page,
        pages: base.pages,
        rects: base.rects,
        anchorRect: base.anchorRect,
        text: base.text,
        overlappingElements,
      };
    },
    [extractDomTextSelection, effectiveSemanticElements],
  );

  const extractReaderSelection = useCallback(
    (preferredPage?: number) => {
      const base = extractDomTextSelection(preferredPage);
      if (!base) return null;
      return {
        page: base.page,
        rects: base.rects,
        anchorRect: base.anchorRect,
        text: base.text,
      };
    },
    [extractDomTextSelection],
  );

  const applyReaderTextSelection = useCallback(
    (selData: {
      page: number;
      rects: PtRect[];
      anchorRect: PtRect;
      text: string;
    }) => {
      setSelectedReaderElementId(null);
      setDraftAnnotation(null);
      setOpenAnnotationId(null);
      setOpenAnnotationCompose(false);
      setOpenOverlapIds(null);
      setCopiedSelection(false);
      setTextSelectionBar(selData);
    },
    [],
  );

  useEffect(() => {
    const handleGlobalMouseUp = () => {
      const down = mouseDownPosRef.current;
      if (!down) return;
      mouseDownPosRef.current = null;
      requestAnimationFrame(() => {
        if (mode === "preview") {
          const selData = extractPreviewSelection(down.page);
          if (selData) {
            setCopiedPreviewSelection(false);
            setPreviewTextBar(selData);
          }
          return;
        }
        if (mode === "reader" && readerTool === "paragraph") {
          const selData = extractReaderSelection(down.page);
          if (selData) {
            applyReaderTextSelection(selData);
          }
        }
      });
    };
    window.addEventListener("mouseup", handleGlobalMouseUp);
    return () => window.removeEventListener("mouseup", handleGlobalMouseUp);
  }, [
    mode,
    readerTool,
    extractPreviewSelection,
    extractReaderSelection,
    applyReaderTextSelection,
  ]);

  const handleMouseDown = (
    pageNumber: number,
    e: React.MouseEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    setPageContextMenu(null);
    if (mode === "preview") {
      const rect = e.currentTarget.getBoundingClientRect();
      mouseDownPosRef.current = {
        page: pageNumber,
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
      setContextMenu(null);
      setPreviewTextBar(null);
      return;
    }
    if (mode !== "reader") return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    mouseDownPosRef.current = { page: pageNumber, x, y };
    setTextSelectionBar(null);
    window.getSelection()?.removeAllRanges();

    if (readerTool === "highlight") {
      // Box-select annotation mode: always start a drag box (independent of text selection)
      setOpenAnnotationId(null);
      setOpenAnnotationCompose(false);
      setOpenOverlapIds(null);
      setDraftAnnotation(null);
      setSelectedReaderElementId(null);
      setDraftBox({ page: pageNumber, startX: x, startY: y, endX: x, endY: y });
      return;
    }

    const layout =
      textLayoutCache.docKey === currentDocKey
        ? textLayoutCache.pages[pageNumber]
        : undefined;
    if (!layout || layout.paragraphs.length > 0) {
      return;
    }
    // Scanned PDF without extractable text: allow drawing a box fallback

    setOpenAnnotationId(null);
    setOpenAnnotationCompose(false);
    setOpenOverlapIds(null);
    setDraftAnnotation(null);
    setDraftBox({ page: pageNumber, startX: x, startY: y, endX: x, endY: y });
  };

  const handleMouseMove = (
    pageNumber: number,
    e: React.MouseEvent<HTMLDivElement>,
  ) => {
    if (mode === "preview") {
      if (e.buttons === 1) {
        if (hoveredElementId) setHoveredElementId(null);
        return;
      }
      if (effectiveSemanticElements.length === 0) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const xPt = (e.clientX - rect.left) / zoom;
      const yPt = (e.clientY - rect.top) / zoom;
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
      }
      hoverRafRef.current = requestAnimationFrame(() => {
        const hit = hitTestPageElements(
          effectiveSemanticElements,
          pageNumber,
          xPt,
          yPt,
        );
        const nextId = hit ? hit.id : null;
        setHoveredElementId((prev) => (prev === nextId ? prev : nextId));
      });
      return;
    }

    if (readerTool === "paragraph" && !draftBox) {
      if (e.buttons === 1) {
        if (hoveredReaderElementId) setHoveredReaderElementId(null);
        return;
      }
      if (readerElements.length === 0) {
        if (hoveredReaderElementId) setHoveredReaderElementId(null);
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const xPt = (e.clientX - rect.left) / zoom;
      const yPt = (e.clientY - rect.top) / zoom;
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
      }
      hoverRafRef.current = requestAnimationFrame(() => {
        const hit = hitTestPageElements(readerElements, pageNumber, xPt, yPt);
        const nextId = hit ? hit.id : null;
        setHoveredReaderElementId((prev) => (prev === nextId ? prev : nextId));
      });
      return;
    }

    if (!draftBox || draftBox.page !== pageNumber) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    setDraftBox((prev) => (prev ? { ...prev, endX: x, endY: y } : null));
  };

  const handleMouseUp = async (
    pageNumber: number,
    e: React.MouseEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    if (mode === "preview") {
      mouseDownPosRef.current = null;
      if (e.detail >= 2) return;
      requestAnimationFrame(() => {
        const selData = extractPreviewSelection(pageNumber);
        if (selData) {
          setCopiedPreviewSelection(false);
          setPreviewTextBar(selData);
        } else {
          setPreviewTextBar(null);
        }
      });
      return;
    }
    if (mode !== "reader") return;

    const downPos = mouseDownPosRef.current;
    mouseDownPosRef.current = null;

    if (!draftBox) {
      const pageRect = e.currentTarget.getBoundingClientRect();
      const clientX = e.clientX;
      const clientY = e.clientY;
      requestAnimationFrame(() => {
        const selData = extractReaderSelection(pageNumber);
        if (selData) {
          applyReaderTextSelection(selData);
          return;
        }

        // Plain click: hit-test existing annotations first, then Read Mode semantic elements
        const xPx = clientX - pageRect.left;
        const yPx = clientY - pageRect.top;
        const moved =
          downPos && downPos.page === pageNumber
            ? Math.hypot(xPx - downPos.x, yPx - downPos.y)
            : 0;
        if (moved < 5) {
          const xPt = xPx / zoom;
          const yPt = yPx / zoom;
          if (openHitAnnotationAtPoint(pageNumber, xPt, yPt)) {
            return;
          }
          const hitEl =
            readerElements.length > 0
              ? hitTestPageElements(readerElements, pageNumber, xPt, yPt)
              : null;
          setOpenAnnotationId(null);
          setOpenAnnotationCompose(false);
          setOpenOverlapIds(null);
          setDraftAnnotation(null);
          setTextSelectionBar(null);
          setCopiedElement(false);
          onSelectAnnotation?.(null);
          if (hitEl) {
            setSelectedReaderElementId((prev) =>
              prev === hitEl.id ? null : hitEl.id,
            );
          } else {
            setSelectedReaderElementId(null);
          }
        }
      });
      return;
    }

    if (!draftBox) return;
    const box = draftBox;
    setDraftBox(null);

    const left = Math.min(box.startX, box.endX);
    const top = Math.min(box.startY, box.endY);
    const width = Math.abs(box.endX - box.startX);
    const height = Math.abs(box.endY - box.startY);
    if (width < 12 || height < 10) {
      const pageRect = e.currentTarget.getBoundingClientRect();
      const xPt = (e.clientX - pageRect.left) / zoom;
      const yPt = (e.clientY - pageRect.top) / zoom;
      if (!openHitAnnotationAtPoint(box.page, xPt, yPt)) {
        const hitEl =
          readerTool === "paragraph" && readerElements.length > 0
            ? hitTestPageElements(readerElements, box.page, xPt, yPt)
            : null;
        setOpenAnnotationId(null);
        setOpenAnnotationCompose(false);
        setOpenOverlapIds(null);
        setDraftAnnotation(null);
        setCopiedElement(false);
        onSelectAnnotation?.(null);
        if (hitEl) {
          setSelectedReaderElementId((prev) =>
            prev === hitEl.id ? null : hitEl.id,
          );
        } else {
          setSelectedReaderElementId(null);
        }
      }
      return;
    }

    const xPt = left / zoom;
    const yPt = top / zoom;
    const widthPt = width / zoom;
    const heightPt = height / zoom;
    const rectPt: PtRect = { x: xPt, y: yPt, width: widthPt, height: heightPt };

    {
      const layout =
        textLayoutCache.docKey === currentDocKey
          ? textLayoutCache.pages[box.page]
          : undefined;
      const extractedText = extractTextInRect(layout, rectPt);
      const kind: AnnotationKind =
        readerTool === "highlight" && heightPt < 28 ? "highlight" : "region";
      const imageBase64 =
        kind === "region" ? cropRectSnapshot(box.page, rectPt) : undefined;
      setOpenAnnotationId(null);
      setOpenAnnotationCompose(false);
      setOpenOverlapIds(null);
      setDraftAnnotation({
        page: box.page,
        kind,
        rects: [rectPt],
        text: extractedText || undefined,
        imageBase64,
      });
    }
  };

  const cropElementSnapshot = useCallback(
    (element: SemanticElement, pageNumber: number): string | undefined => {
      const sourceCanvas = canvasRefs.current.get(pageNumber);
      const pageMeta = pages.find((p) => p.pageNumber === pageNumber);
      const bboxPt =
        element.bboxByPage?.[pageNumber] ??
        element.rects.find((r) => r.page === pageNumber) ??
        element.rects[0];
      if (
        !bboxPt ||
        !sourceCanvas ||
        !pageMeta ||
        sourceCanvas.width === 0 ||
        sourceCanvas.height === 0
      ) {
        return undefined;
      }
      const scaleX = sourceCanvas.width / pageMeta.widthPt;
      const scaleY = sourceCanvas.height / pageMeta.heightPt;
      const padPt = 4;
      const leftPt = Math.max(0, bboxPt.xPt - padPt);
      const topPt = Math.max(0, bboxPt.yPt - padPt);
      const rightPt = Math.min(pageMeta.widthPt, bboxPt.xPt + bboxPt.widthPt + padPt);
      const bottomPt = Math.min(pageMeta.heightPt, bboxPt.yPt + bboxPt.heightPt + padPt);

      const sx = Math.max(0, Math.floor(leftPt * scaleX));
      const sy = Math.max(0, Math.floor(topPt * scaleY));
      const sw = Math.max(1, Math.min(sourceCanvas.width - sx, Math.ceil((rightPt - leftPt) * scaleX)));
      const sh = Math.max(1, Math.min(sourceCanvas.height - sy, Math.ceil((bottomPt - topPt) * scaleY)));

      const MAX_CROP_DIM = 1600;
      const downscale = Math.min(1, MAX_CROP_DIM / Math.max(sw, sh));
      const outW = Math.max(1, Math.round(sw * downscale));
      const outH = Math.max(1, Math.round(sh * downscale));

      const cropCanvas = document.createElement("canvas");
      cropCanvas.width = outW;
      cropCanvas.height = outH;
      const cropCtx = cropCanvas.getContext("2d");
      if (!cropCtx) return undefined;
      cropCtx.fillStyle = "#FFFFFF";
      cropCtx.fillRect(0, 0, outW, outH);
      cropCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
      return cropCanvas.toDataURL("image/png");
    },
    [pages],
  );

  const effectiveActions: ReaderActionContribution[] =
    readerActions.length > 0
      ? readerActions
      : [
          {
            id: "ask-pi",
            pluginId: "core",
            label: t("pdf.askPiFallback"),
            primary: true,
            kind: "ask-pi",
            promptTemplate: "",
          },
        ];

  const allowContainerTextSelect = mode === "preview" || readerTool === "paragraph";

  return (
    <section className="relative h-full w-full flex flex-col bg-[#EFECE6] min-w-0 overflow-hidden">
      <div
        ref={containerRef}
        onScroll={() => {
          if (contextMenu) setContextMenu(null);
          if (pageContextMenu) setPageContextMenu(null);
          handleScroll();
        }}
        className={`flex-1 overflow-auto px-6 py-6 flex flex-col items-center gap-5 ${
          allowContainerTextSelect ? "select-text" : "select-none"
        }`}
      >
        {!pdfUrl && (
          <div className="m-auto text-center max-w-xs space-y-2 text-[#6B6862]">
            <div className="font-serif-paper text-lg text-[#1A1A1A]">
              {t("pdf.noPdfLoaded")}
            </div>
            <p className="text-[12.5px] leading-relaxed">
              {emptyLabel || t("pdf.defaultEmpty")}
            </p>
          </div>
        )}

        {pdfUrl && loading && pages.length === 0 && (
          <div className="m-auto text-[12.5px] text-[#6B6862]">
            {t("pdf.rendering")}
          </div>
        )}

        {pdfUrl && loadError && (
          <div className="m-auto text-center max-w-sm rounded-lg border border-[#E7E5E0] bg-white px-4 py-3 text-[12px] text-[#6B6862]">
            {loadError}
          </div>
        )}

        {pages.map((meta) => {
          const wPx = Math.floor(meta.widthPt * zoom);
          const hPx = Math.floor(meta.heightPt * zoom);
          const pageAnns = annotations.filter((a) => a.page === meta.pageNumber);
          const pageClusters =
            mode === "reader" ? clustersByPage.get(meta.pageNumber) || [] : [];
          const clusterMeta = pageClusters.map((cluster) => {
            const primaryAnn = pickClusterPrimaryAnnotation(cluster, {
              openId: openAnnotationId,
              activeId: activeAnnotationId,
              hoveredId: hoveredAnnotationId,
            });
            const isClusterActive = cluster.annotations.some(
              (a) => a.id === activeAnnotationId || a.id === openAnnotationId,
            );
            const isClusterHovered = cluster.annotations.some(
              (a) => a.id === hoveredAnnotationId,
            );
            const isClusterFlashing = cluster.annotations.some(
              (a) => a.id === flashingAnnotationId,
            );
            const allResolved = cluster.annotations.every((a) =>
              Boolean(a.resolved),
            );
            const showPin =
              cluster.annotations.length > 1 ||
              cluster.annotations.some(
                (a) =>
                  hasUserComment(a) ||
                  (a.replies?.length || 0) > 0 ||
                  a.kind === "pin",
              ) ||
              isClusterActive ||
              isClusterHovered;
            return {
              cluster,
              primaryAnn,
              isClusterActive,
              isClusterHovered,
              isClusterFlashing,
              allResolved,
              showPin,
            };
          });
          const pinPositions = computeClusterPinPositions(
            clusterMeta
              .filter((m) => m.showPin)
              .map((m) => ({ id: m.cluster.id, bounds: m.cluster.bounds })),
            wPx,
            hPx,
            zoom,
          );
          const isSyncPage =
            mode === "preview" && synctexHighlight?.page === meta.pageNumber;
          const isDraftPage = draftBox?.page === meta.pageNumber;
          const pageLayout =
            mode === "reader" && textLayoutCache.docKey === currentDocKey
              ? textLayoutCache.pages[meta.pageNumber]
              : undefined;
          const isScannedPage =
            mode === "reader" &&
            Boolean(pageLayout && pageLayout.paragraphs.length === 0);
          const allowPageTextLayer =
            mode === "preview" ||
            (readerTool === "paragraph" && !isScannedPage);

          return (
            <div
              key={meta.pageNumber}
              data-page-number={meta.pageNumber}
              ref={(el) => {
                if (el) pageBoxRefs.current.set(meta.pageNumber, el);
                else pageBoxRefs.current.delete(meta.pageNumber);
              }}
              style={{ width: `${wPx}px`, height: `${hPx}px` }}
              onClick={(e) => {
                if (contextMenu) setContextMenu(null);
                if (pageContextMenu) setPageContextMenu(null);
                if (mode !== "preview") return;
                const sel = window.getSelection();
                if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
                  return;
                }
                setPreviewTextBar(null);
                if (effectiveSemanticElements.length === 0) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const xPt = (e.clientX - rect.left) / zoom;
                const yPt = (e.clientY - rect.top) / zoom;
                const hit = hitTestPageElements(
                  effectiveSemanticElements,
                  meta.pageNumber,
                  xPt,
                  yPt,
                );
                onSelectElement?.(hit);
              }}
              onDoubleClick={(e) => {
                if (contextMenu) setContextMenu(null);
                if (pageContextMenu) setPageContextMenu(null);
                if (mode !== "preview") return;
                window.getSelection()?.removeAllRanges();
                setPreviewTextBar(null);
                const rect = e.currentTarget.getBoundingClientRect();
                const xPt = (e.clientX - rect.left) / zoom;
                const yPt = (e.clientY - rect.top) / zoom;
                if (effectiveSemanticElements.length > 0) {
                  const hit = hitTestPageElements(
                    effectiveSemanticElements,
                    meta.pageNumber,
                    xPt,
                    yPt,
                  );
                  if (hit) {
                    onSelectElement?.(hit);
                    onActivateElement?.(hit);
                    return;
                  }
                }
                onInverseSync?.(meta.pageNumber, xPt, yPt);
              }}
              onContextMenu={(e) => {
                if (e.shiftKey) return;
                e.preventDefault();
                e.stopPropagation();
                setContextMenu(null);
                setPageContextMenu(null);

                const rect = e.currentTarget.getBoundingClientRect();
                const xPt = Math.max(
                  0,
                  Math.min(meta.widthPt, (e.clientX - rect.left) / zoom),
                );
                const yPt = Math.max(
                  0,
                  Math.min(meta.heightPt, (e.clientY - rect.top) / zoom),
                );

                if (mode === "reader") {
                  const activeSel =
                    textSelectionBar || extractReaderSelection(meta.pageNumber);
                  if (activeSel) {
                    const snapshotDataUrl = cropRectSnapshot(
                      activeSel.page,
                      activeSel.anchorRect,
                    );
                    setTextSelectionBar(null);
                    setPageContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      target: {
                        kind: "reader-selection",
                        page: activeSel.page,
                        selection: activeSel,
                        snapshotDataUrl,
                      },
                    });
                    return;
                  }

                  const hitAnns = hitTestPageAnnotations(
                    annotations,
                    meta.pageNumber,
                    xPt,
                    yPt,
                  );
                  if (hitAnns.length > 0) {
                    const primaryCluster = clusterByAnnId.get(hitAnns[0].id);
                    const primaryAnn = primaryCluster
                      ? pickClusterPrimaryAnnotation(primaryCluster, {
                          openId: openAnnotationId,
                          activeId: activeAnnotationId,
                        })
                      : hitAnns[0];
                    const clusterBounds =
                      primaryCluster?.bounds ?? getAnnotationBounds(primaryAnn);
                    const snapshotDataUrl = clusterBounds
                      ? cropRectSnapshot(meta.pageNumber, clusterBounds)
                      : undefined;
                    onSelectAnnotation?.(primaryAnn.id);
                    setPageContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      target: {
                        kind: "reader-annotation",
                        page: meta.pageNumber,
                        annotation: primaryAnn,
                        annotations: primaryCluster
                          ? primaryCluster.annotations
                          : [primaryAnn],
                        snapshotDataUrl,
                      },
                    });
                    return;
                  }

                  const hitEl =
                    readerElements.length > 0
                      ? (hitTestPageElements(
                          readerElements,
                          meta.pageNumber,
                          xPt,
                          yPt,
                        ) as ReaderSemanticElement | null)
                      : null;
                  if (hitEl) {
                    setSelectedReaderElementId(hitEl.id);
                    setTextSelectionBar(null);
                    setDraftAnnotation(null);
                    const bbox = hitEl.bboxByPage[meta.pageNumber];
                    const snapshotDataUrl = bbox
                      ? cropRectSnapshot(meta.pageNumber, {
                          x: bbox.xPt,
                          y: bbox.yPt,
                          width: bbox.widthPt,
                          height: bbox.heightPt,
                        })
                      : undefined;
                    setPageContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      target: {
                        kind: "reader-element",
                        page: meta.pageNumber,
                        element: hitEl,
                        snapshotDataUrl,
                      },
                    });
                    return;
                  }

                  const cropW = Math.min(meta.widthPt, 240);
                  const cropH = Math.min(meta.heightPt, 180);
                  const cropRect: PtRect = {
                    x: Math.max(
                      0,
                      Math.min(meta.widthPt - cropW, xPt - cropW / 2),
                    ),
                    y: Math.max(
                      0,
                      Math.min(meta.heightPt - cropH, yPt - cropH / 2),
                    ),
                    width: cropW,
                    height: cropH,
                  };
                  const snapshotDataUrl = cropRectSnapshot(
                    meta.pageNumber,
                    cropRect,
                  );
                  setPageContextMenu({
                    x: e.clientX,
                    y: e.clientY,
                    target: {
                      kind: "reader-page",
                      page: meta.pageNumber,
                      xPt,
                      yPt,
                      cropRect,
                      snapshotDataUrl,
                    },
                  });
                  return;
                }

                // Write Mode ("preview")
                const activeSel =
                  previewTextBar || extractPreviewSelection(meta.pageNumber);
                if (activeSel) {
                  const snapshotDataUrl = cropRectSnapshot(
                    activeSel.page,
                    activeSel.anchorRect,
                  );
                  setPreviewTextBar(null);
                  if (previewActions.length > 0) {
                    const targetEl: SemanticElement =
                      activeSel.overlappingElements[0] ?? {
                        id: "preview-selection",
                        kind: "paragraph",
                        file: "",
                        startLine: 1,
                        endLine: 1,
                        fromOffset: 0,
                        toOffset: 0,
                        fingerprint: { firstLineHash: "", lastLineHash: "" },
                        meta: { title: t("pdf.selection.selectedText") },
                        rects: [
                          {
                            page: activeSel.page,
                            xPt: activeSel.anchorRect.x,
                            yPt: activeSel.anchorRect.y,
                            widthPt: activeSel.anchorRect.width,
                            heightPt: activeSel.anchorRect.height,
                          },
                        ],
                        bboxByPage: {},
                        geometrySource: "pdf-ink-refined",
                        confidence: 1,
                      };
                    setContextMenu({
                      element: targetEl,
                      page: activeSel.page,
                      selection: activeSel,
                      x: e.clientX,
                      y: e.clientY,
                      snapshotDataUrl,
                    });
                    return;
                  }
                  setPageContextMenu({
                    x: e.clientX,
                    y: e.clientY,
                    target: {
                      kind: "preview-page",
                      page: activeSel.page,
                      xPt,
                      yPt,
                      selection: activeSel,
                      snapshotDataUrl,
                    },
                  });
                  return;
                }

                if (
                  previewActions.length > 0 &&
                  effectiveSemanticElements.length > 0
                ) {
                  const hit = hitTestPageElements(
                    effectiveSemanticElements,
                    meta.pageNumber,
                    xPt,
                    yPt,
                  );
                  if (hit) {
                    const hasAction = previewActions.some(
                      (a) =>
                        a.elementKinds === "*" ||
                        (Array.isArray(a.elementKinds) &&
                          a.elementKinds.includes(hit.kind)),
                    );
                    if (hasAction) {
                      onSelectElement?.(hit);
                      const snapshotDataUrl = cropElementSnapshot(
                        hit,
                        meta.pageNumber,
                      );
                      setContextMenu({
                        element: hit,
                        page: meta.pageNumber,
                        x: e.clientX,
                        y: e.clientY,
                        snapshotDataUrl,
                      });
                      return;
                    }
                  }
                }

                setPageContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  target: {
                    kind: "preview-page",
                    page: meta.pageNumber,
                    xPt,
                    yPt,
                  },
                });
              }}
              onMouseDown={(e) => handleMouseDown(meta.pageNumber, e)}
              onMouseMove={(e) => handleMouseMove(meta.pageNumber, e)}
              onMouseLeave={() => {
                if (mode === "preview") {
                  if (hoverRafRef.current !== null) {
                    cancelAnimationFrame(hoverRafRef.current);
                    hoverRafRef.current = null;
                  }
                  setHoveredElementId(null);
                } else if (mode === "reader") {
                  if (hoverRafRef.current !== null) {
                    cancelAnimationFrame(hoverRafRef.current);
                    hoverRafRef.current = null;
                  }
                  setHoveredReaderElementId(null);
                }
              }}
              onMouseUp={(e) => void handleMouseUp(meta.pageNumber, e)}
              data-pdf-page=""
              className={`relative bg-white border border-[#DFDCD5] shadow-[0_1px_6px_rgba(26,26,26,0.06)] shrink-0 ${
                mode === "reader"
                  ? allowPageTextLayer
                    ? "cursor-default"
                    : "cursor-crosshair"
                  : "cursor-default"
              }`}
            >
              <canvas
                ref={(el) => {
                  if (el) canvasRefs.current.set(meta.pageNumber, el);
                  else canvasRefs.current.delete(meta.pageNumber);
                }}
                className="block w-full h-full"
              />

              {/* Selectable TextLayer (Both Write Preview & Read Mode) */}
              <div
                ref={(el) => {
                  if (el) textLayerRefs.current.set(meta.pageNumber, el);
                  else textLayerRefs.current.delete(meta.pageNumber);
                }}
                style={
                  Math.abs(zoom - renderZoom) > 0.001 && renderZoom > 0
                    ? { transform: `scale(${zoom / renderZoom})` }
                    : undefined
                }
                className={`paperpi-text-layer ${
                  allowPageTextLayer
                    ? "pointer-events-auto"
                    : "pointer-events-none"
                }`}
              />

              {/* Semantic Element Overlay Layer (Write Preview & Read Mode) */}
              {mode === "preview" && effectiveSemanticElements.length > 0 && (
                <PdfSemanticOverlay
                  pageNumber={meta.pageNumber}
                  pageWidthPx={wPx}
                  pageHeightPx={hPx}
                  zoom={zoom}
                  elements={effectiveSemanticElements}
                  selectedElementId={selectedElementId}
                  hoveredElementId={hoveredElementId}
                  inspectAll={inspectAll}
                />
              )}
              {mode === "reader" && readerElements.length > 0 && (
                <PdfSemanticOverlay
                  pageNumber={meta.pageNumber}
                  pageWidthPx={wPx}
                  pageHeightPx={hPx}
                  zoom={zoom}
                  elements={readerElements}
                  selectedElementId={selectedReaderElementId}
                  hoveredElementId={
                    draftAnnotation || textSelectionBar
                      ? null
                      : hoveredReaderElementId
                  }
                  inspectAll={inspectAll}
                />
              )}

              {/* SyncTeX Forward Highlight Fallback (when no semantic element active) */}
              {isSyncPage && synctexHighlight && !selectedElementId && (
                (synctexHighlight.rects && synctexHighlight.rects.length > 0
                  ? synctexHighlight.rects.filter((r) => r.page === meta.pageNumber)
                  : [
                      {
                        page: meta.pageNumber,
                        xPt: synctexHighlight.xPt,
                        yPt: synctexHighlight.yPt,
                        widthPt: synctexHighlight.widthPt,
                        heightPt: synctexHighlight.heightPt,
                      },
                    ]
                ).map((r, rIdx) => (
                  <div
                    key={`sync-fallback-${rIdx}`}
                    style={{
                      left: `${Math.max(4, r.xPt * zoom - 4)}px`,
                      top: `${Math.max(4, r.yPt * zoom - 2)}px`,
                      width: `${Math.min(wPx - 8, r.widthPt * zoom + 8)}px`,
                      height: `${Math.max(14, r.heightPt * zoom + 4)}px`,
                    }}
                    className="pointer-events-none absolute rounded-[3px] border border-[#2B4C7E]/70 bg-[#2B4C7E]/[0.08] transition-all duration-150"
                  />
                ))
              )}

              {/* Saved Multi-Color Annotations & Comment Pins (Read Mode, Clustered by Segment) */}
              {mode === "reader" &&
                clusterMeta.map(
                  ({
                    cluster,
                    primaryAnn,
                    isClusterActive,
                    isClusterHovered,
                    isClusterFlashing,
                    allResolved,
                    showPin,
                  }) => {
                    const colorMeta = getAnnotationColorStyle(primaryAnn.color);
                    const count = cluster.annotations.length;
                    const replyCount =
                      count === 1 ? primaryAnn.replies?.length || 0 : 0;
                    const pinPos = pinPositions.get(cluster.id);
                    const rectZClass = isClusterActive
                      ? "z-[4]"
                      : primaryAnn.kind === "text" ||
                          primaryAnn.kind === "highlight"
                        ? "z-[3]"
                        : "z-[2]";
                    const distinctPinColors: ReturnType<
                      typeof getAnnotationColorStyle
                    >[] = [];
                    if (count > 1) {
                      const seenColors = new Set<string>();
                      for (const a of cluster.annotations) {
                        const cm = getAnnotationColorStyle(a.color);
                        if (!seenColors.has(cm.id)) {
                          seenColors.add(cm.id);
                          distinctPinColors.push(cm);
                          if (distinctPinColors.length >= 3) break;
                        }
                      }
                    }

                    return (
                      <div key={cluster.id} className="contents">
                        {primaryAnn.rects.map((r, rIdx) => (
                          <div
                            key={`${cluster.id}-${rIdx}`}
                            style={{
                              left: `${r.x * zoom}px`,
                              top: `${r.y * zoom}px`,
                              width: `${r.width * zoom}px`,
                              height: `${r.height * zoom}px`,
                              backgroundColor:
                                isClusterActive || isClusterHovered
                                  ? colorMeta.activeFill
                                  : colorMeta.fill,
                              borderColor: isClusterActive
                                ? "#2B4C7E"
                                : colorMeta.border,
                              opacity:
                                allResolved ||
                                (isClusterActive && primaryAnn.resolved)
                                  ? 0.48
                                  : 1,
                            }}
                            className={`pointer-events-none absolute ${rectZClass} rounded-[2px] border transition-colors ${
                              isClusterActive ? "ring-1 ring-[#2B4C7E]/50" : ""
                            } ${isClusterFlashing ? "paperpi-ann-flash" : ""}`}
                          />
                        ))}

                        {showPin && pinPos && (
                          <button
                            type="button"
                            onMouseEnter={() =>
                              onHoverAnnotation?.(primaryAnn.id)
                            }
                            onMouseLeave={() => onHoverAnnotation?.(null)}
                            onMouseDown={(ev) => ev.stopPropagation()}
                            onMouseUp={(ev) => ev.stopPropagation()}
                            onContextMenu={(ev) => {
                              if (ev.shiftKey) return;
                              ev.preventDefault();
                              ev.stopPropagation();
                              const clusterBounds =
                                cluster.bounds ?? getAnnotationBounds(primaryAnn);
                              const snapshotDataUrl = clusterBounds
                                ? cropRectSnapshot(meta.pageNumber, clusterBounds)
                                : undefined;
                              onSelectAnnotation?.(primaryAnn.id);
                              setPageContextMenu({
                                x: ev.clientX,
                                y: ev.clientY,
                                target: {
                                  kind: "reader-annotation",
                                  page: meta.pageNumber,
                                  annotation: primaryAnn,
                                  annotations: cluster.annotations,
                                  snapshotDataUrl,
                                },
                              });
                            }}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              const alreadyOpen =
                                Boolean(openAnnotationId) &&
                                cluster.annotations.some(
                                  (a) => a.id === openAnnotationId,
                                ) &&
                                !openAnnotationCompose;
                              setDraftAnnotation(null);
                              setTextSelectionBar(null);
                              setSelectedReaderElementId(null);
                              setOpenOverlapIds(null);
                              setOpenAnnotationCompose(false);
                              if (alreadyOpen) {
                                setOpenAnnotationId(null);
                              } else {
                                setOpenAnnotationId(primaryAnn.id);
                              }
                              onSelectAnnotation?.(primaryAnn.id);
                            }}
                            title={
                              count > 1
                                ? t("pdf.ann.countBadge", { count })
                                : primaryAnn.note ||
                                  primaryAnn.text ||
                                  t("read.highlightFallback")
                            }
                            style={{
                              left: `${pinPos.leftPx}px`,
                              top: `${pinPos.topPx}px`,
                              backgroundColor: isClusterActive
                                ? colorMeta.solid
                                : colorMeta.pillBg,
                              color: isClusterActive
                                ? "#FFFFFF"
                                : colorMeta.pillText,
                              borderColor: isClusterActive
                                ? colorMeta.solid
                                : colorMeta.border,
                            }}
                            className={`pointer-events-auto absolute z-[12] inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border shadow-xs text-[10px] font-medium cursor-pointer transition-transform hover:scale-105 ${
                              isClusterFlashing ? "paperpi-ann-flash" : ""
                            }`}
                          >
                            {count > 1 && distinctPinColors.length > 1 && (
                              <span className="inline-flex items-center -space-x-0.5">
                                {distinctPinColors.map((cm) => (
                                  <span
                                    key={cm.id}
                                    className="w-1.5 h-1.5 rounded-full ring-1 ring-white"
                                    style={{ backgroundColor: cm.solid }}
                                  />
                                ))}
                              </span>
                            )}
                            {(count > 1 ? allResolved : primaryAnn.resolved) ? (
                              <CheckCircle2 className="w-2.5 h-2.5" />
                            ) : (
                              <MessageSquare className="w-2.5 h-2.5" />
                            )}
                            {count > 1 ? (
                              <span className="font-mono-code text-[9.5px]">
                                {count}
                              </span>
                            ) : (
                              replyCount > 0 && (
                                <span className="font-mono-code text-[9.5px]">
                                  {replyCount}
                                </span>
                              )
                            )}
                          </button>
                        )}
                      </div>
                    );
                  },
                )}

              {/* Preview Text Selection Floating Micro-Toolbar (Write Mode) */}
              {mode === "preview" &&
                previewTextBar &&
                previewTextBar.page === meta.pageNumber &&
                !contextMenu && (() => {
                  const a = previewTextBar.anchorRect;
                  const belowTop = (a.y + a.height) * zoom + 8;
                  const topPx =
                    belowTop + 42 <= hPx
                      ? belowTop
                      : Math.max(8, a.y * zoom - 42);
                  const leftPx = Math.min(
                    Math.max(8, a.x * zoom),
                    Math.max(8, wPx - 280),
                  );
                  return (
                    <div
                      onMouseDown={(ev) => ev.stopPropagation()}
                      onMouseUp={(ev) => ev.stopPropagation()}
                      onClick={(ev) => ev.stopPropagation()}
                      style={{ left: `${leftPx}px`, top: `${topPx}px` }}
                      className="absolute z-[25] inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[#D6D3CC] shadow-[0_8px_24px_rgba(26,26,26,0.14)] whitespace-nowrap"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          const selBar = previewTextBar;
                          setPreviewTextBar(null);
                          window.getSelection()?.removeAllRanges();
                          void onPreviewTextAction?.({
                            kind: "locate",
                            selection: selBar,
                          });
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[#1A1A1A] hover:bg-[#F3F1EC] text-[11px] font-medium cursor-pointer"
                      >
                        <Code2 className="w-3 h-3 text-[#6B6862]" />
                        <span>{t("pdf.selection.locate")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const selBar = previewTextBar;
                          setPreviewTextBar(null);
                          window.getSelection()?.removeAllRanges();
                          void onPreviewTextAction?.({
                            kind: "rewrite",
                            selection: selBar,
                          });
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] cursor-pointer"
                      >
                        <Wand2 className="w-3 h-3" />
                        <span>{t("pdf.selection.rewrite")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const selBar = previewTextBar;
                          setPreviewTextBar(null);
                          window.getSelection()?.removeAllRanges();
                          const snapshotDataUrl = cropRectSnapshot(
                            selBar.page,
                            selBar.anchorRect,
                          );
                          void onPreviewTextAction?.({
                            kind: "ask-pi",
                            selection: selBar,
                            snapshotDataUrl,
                          });
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[#2B4C7E] hover:bg-[#EEF3F9] text-[11px] font-medium cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>{t("pdf.selection.askPi")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const text = previewTextBar.text;
                          void navigator.clipboard
                            .writeText(text)
                            .then(() => {
                              setCopiedPreviewSelection(true);
                              window.setTimeout(
                                () => setCopiedPreviewSelection(false),
                                1200,
                              );
                            })
                            .catch(() => {});
                        }}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[#6B6862] hover:bg-[#F3F1EC] hover:text-[#1A1A1A] text-[11px] cursor-pointer"
                      >
                        {copiedPreviewSelection ? (
                          <Check className="w-3 h-3 text-[#166534]" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>
                          {copiedPreviewSelection
                            ? t("pdf.selection.copied")
                            : t("pdf.selection.copy")}
                        </span>
                      </button>
                    </div>
                  );
                })()}

              {/* Native Text Selection Floating Action Bar */}
              {mode === "reader" &&
                textSelectionBar &&
                textSelectionBar.page === meta.pageNumber && (() => {
                  const a = textSelectionBar.anchorRect;
                  const belowTop = (a.y + a.height) * zoom + 8;
                  const topPx =
                    belowTop + 42 <= hPx
                      ? belowTop
                      : Math.max(8, a.y * zoom - 42);
                  const leftPx = Math.min(
                    Math.max(8, a.x * zoom),
                    Math.max(8, wPx - 300),
                  );
                  return (
                    <div
                      onMouseDown={(ev) => ev.stopPropagation()}
                      onMouseUp={(ev) => ev.stopPropagation()}
                      onClick={(ev) => ev.stopPropagation()}
                      style={{ left: `${leftPx}px`, top: `${topPx}px` }}
                      className="absolute z-[25] inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[#D6D3CC] shadow-[0_8px_24px_rgba(26,26,26,0.14)] whitespace-nowrap"
                    >
                      <div className="inline-flex items-center gap-1 pr-1 border-r border-[#E7E5E0]">
                        {ANNOTATION_COLOR_ORDER.map((c) => {
                          const cm = ANNOTATION_COLORS[c];
                          return (
                            <button
                              key={c}
                              type="button"
                              title={t("pdf.selection.quickHighlight", {
                                color: t(cm.labelKey),
                              })}
                              onClick={() => {
                                const selBar = textSelectionBar;
                                setTextSelectionBar(null);
                                window.getSelection()?.removeAllRanges();
                                void onCreateAnnotation?.({
                                  page: selBar.page,
                                  kind: "text",
                                  rects: selBar.rects,
                                  text: selBar.text,
                                  color: c,
                                });
                              }}
                              style={{ backgroundColor: cm.solid }}
                              className="w-3.5 h-3.5 rounded-full cursor-pointer hover:scale-115 transition-transform"
                            />
                          );
                        })}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          const selBar = textSelectionBar;
                          setTextSelectionBar(null);
                          window.getSelection()?.removeAllRanges();
                          setOpenAnnotationId(null);
                          setOpenAnnotationCompose(false);
                          setOpenOverlapIds(null);
                          setDraftAnnotation({
                            page: selBar.page,
                            kind: "text",
                            rects: selBar.rects,
                            text: selBar.text,
                          });
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] cursor-pointer"
                      >
                        <MessageSquarePlus className="w-3 h-3" />
                        <span>{t("pdf.selection.comment")}</span>
                      </button>

                      {onAskPiWithContext && (
                        <button
                          type="button"
                          onClick={() => {
                            const selBar = textSelectionBar;
                            setTextSelectionBar(null);
                            window.getSelection()?.removeAllRanges();
                            onAskPiWithContext({
                              reference: {
                                kind: "selection",
                                label: `p.${selBar.page}`,
                                location: `p.${selBar.page}`,
                                page: selBar.page,
                                text: selBar.text,
                              },
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[#2B4C7E] hover:bg-[#EEF3F9] text-[11px] font-medium cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>{t("pdf.selection.askPi")}</span>
                        </button>
                      )}
                      {onRegionAction &&
                        readerActions
                          .filter((a) => a.kind === "panel")
                          .map((act) => (
                            <button
                              key={act.id}
                              type="button"
                              onClick={() => {
                                const selBar = textSelectionBar;
                                setTextSelectionBar(null);
                                window.getSelection()?.removeAllRanges();
                                onRegionAction({
                                  action: act,
                                  page: selBar.page,
                                  rect: selBar.anchorRect,
                                  imageBase64: "",
                                  label: `p.${selBar.page}`,
                                  text: selBar.text,
                                });
                              }}
                              title={tx(act.tooltip || act.label)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[#2B4C7E] hover:bg-[#EEF3F9] text-[11px] font-medium cursor-pointer"
                            >
                              {act.icon === "languages" ? (
                                <Languages className="w-3 h-3" />
                              ) : (
                                <PanelRight className="w-3 h-3" />
                              )}
                              <span>{tx(act.label)}</span>
                            </button>
                          ))}

                      <button
                        type="button"
                        onClick={() => {
                          const text = textSelectionBar.text;
                          void navigator.clipboard
                            .writeText(text)
                            .then(() => {
                              setCopiedSelection(true);
                              window.setTimeout(() => setCopiedSelection(false), 1200);
                            })
                            .catch(() => {});
                        }}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[#6B6862] hover:bg-[#F3F1EC] hover:text-[#1A1A1A] text-[11px] cursor-pointer"
                      >
                        {copiedSelection ? (
                          <Check className="w-3 h-3 text-[#166534]" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>
                          {copiedSelection
                            ? t("pdf.selection.copied")
                            : t("pdf.selection.copy")}
                        </span>
                      </button>
                    </div>
                  );
                })()}

              {/* Selected Semantic Element Floating Action Bar (Read Mode) */}
              {mode === "reader" &&
                selectedReaderElement &&
                !textSelectionBar &&
                !draftAnnotation &&
                !openAnnotationId &&
                (() => {
                  const bbox = selectedReaderElement.bboxByPage[meta.pageNumber];
                  if (!bbox) return null;
                  const belowTop = (bbox.yPt + bbox.heightPt) * zoom + 8;
                  const topPx =
                    belowTop + 44 <= hPx
                      ? belowTop
                      : Math.max(8, bbox.yPt * zoom - 44);
                  const leftPx = Math.min(
                    Math.max(8, bbox.xPt * zoom),
                    Math.max(8, wPx - 320),
                  );
                  const annKind: AnnotationKind =
                    selectedReaderElement.kind === "figure" ||
                    selectedReaderElement.kind === "table" ||
                    selectedReaderElement.kind === "equation"
                      ? "region"
                      : "paragraph";
                  const anchorLabel =
                    selectedReaderElement.meta.title ||
                    t(`pdf.elem.${selectedReaderElement.kind}`);
                  return (
                    <div
                      onMouseDown={(ev) => ev.stopPropagation()}
                      onMouseUp={(ev) => ev.stopPropagation()}
                      onClick={(ev) => ev.stopPropagation()}
                      style={{ left: `${leftPx}px`, top: `${topPx}px` }}
                      className="absolute z-[25] inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[#D6D3CC] shadow-[0_8px_24px_rgba(26,26,26,0.14)] whitespace-nowrap"
                    >
                      <div className="inline-flex items-center gap-1 pr-1 border-r border-[#E7E5E0]">
                        {ANNOTATION_COLOR_ORDER.map((c) => {
                          const cm = ANNOTATION_COLORS[c];
                          return (
                            <button
                              key={c}
                              type="button"
                              title={t("pdf.selection.quickHighlight", {
                                color: t(cm.labelKey),
                              })}
                              onClick={() => {
                                const el = selectedReaderElement;
                                setSelectedReaderElementId(null);
                                void onCreateAnnotation?.({
                                  page: meta.pageNumber,
                                  kind: annKind,
                                  rects: el.ptRects,
                                  text: el.text,
                                  color: c,
                                  anchorLabel,
                                });
                              }}
                              style={{ backgroundColor: cm.solid }}
                              className="w-3.5 h-3.5 rounded-full cursor-pointer hover:scale-115 transition-transform"
                            />
                          );
                        })}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          const el = selectedReaderElement;
                          setSelectedReaderElementId(null);
                          setOpenAnnotationId(null);
                          setOpenAnnotationCompose(false);
                          setOpenOverlapIds(null);
                          setDraftAnnotation({
                            page: meta.pageNumber,
                            kind: annKind,
                            rects: el.ptRects,
                            text: el.text || undefined,
                            anchorLabel,
                          });
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] cursor-pointer"
                      >
                        <MessageSquarePlus className="w-3 h-3" />
                        <span>{t("pdf.selection.comment")}</span>
                      </button>

                      {onAskPiWithContext && (
                        <button
                          type="button"
                          onClick={() => {
                            const el = selectedReaderElement;
                            setSelectedReaderElementId(null);
                            onAskPiWithContext({
                              reference: {
                                kind: "element",
                                label: `p.${meta.pageNumber} · ${anchorLabel}`,
                                location: `p.${meta.pageNumber} · ${anchorLabel}`,
                                page: meta.pageNumber,
                                elementId: el.id,
                                text: el.text || el.caption || undefined,
                              },
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[#2B4C7E] hover:bg-[#EEF3F9] text-[11px] font-medium cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>{t("pdf.selection.askPi")}</span>
                        </button>
                      )}
                      {onRegionAction &&
                        readerActions
                          .filter((a) => a.kind === "panel")
                          .map((act) => (
                            <button
                              key={act.id}
                              type="button"
                              onClick={() => {
                                const el = selectedReaderElement;
                                setSelectedReaderElementId(null);
                                onRegionAction({
                                  action: act,
                                  page: meta.pageNumber,
                                  rect: {
                                    x: bbox.xPt,
                                    y: bbox.yPt,
                                    width: bbox.widthPt,
                                    height: bbox.heightPt,
                                  },
                                  imageBase64: "",
                                  label: `p.${meta.pageNumber} · ${anchorLabel}`,
                                  text: el.text || el.caption || undefined,
                                });
                              }}
                              title={tx(act.tooltip || act.label)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[#2B4C7E] hover:bg-[#EEF3F9] text-[11px] font-medium cursor-pointer"
                            >
                              {act.icon === "languages" ? (
                                <Languages className="w-3 h-3" />
                              ) : (
                                <PanelRight className="w-3 h-3" />
                              )}
                              <span>{tx(act.label)}</span>
                            </button>
                          ))}

                      {selectedReaderElement.text && (
                        <button
                          type="button"
                          onClick={() => {
                            const text = selectedReaderElement.text;
                            void navigator.clipboard
                              .writeText(text)
                              .then(() => {
                                setCopiedElement(true);
                                window.setTimeout(
                                  () => setCopiedElement(false),
                                  1200,
                                );
                              })
                              .catch(() => {});
                          }}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[#6B6862] hover:bg-[#F3F1EC] hover:text-[#1A1A1A] text-[11px] cursor-pointer"
                        >
                          {copiedElement ? (
                            <Check className="w-3 h-3 text-[#166534]" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>
                            {copiedElement
                              ? t("pdf.selection.copied")
                              : t("pdf.selection.copy")}
                          </span>
                        </button>
                      )}
                    </div>
                  );
                })()}

              {/* Draft Annotation Popover (Create Mode) */}
              {mode === "reader" &&
                draftAnnotation &&
                draftAnnotation.page === meta.pageNumber && (() => {
                  const minX = Math.min(...draftAnnotation.rects.map((r) => r.x));
                  const minY = Math.min(...draftAnnotation.rects.map((r) => r.y));
                  const maxX = Math.max(
                    ...draftAnnotation.rects.map((r) => r.x + r.width),
                  );
                  const maxY = Math.max(
                    ...draftAnnotation.rects.map((r) => r.y + r.height),
                  );
                  const draftColor = getAnnotationColorStyle("blue");
                  return (
                    <>
                      {draftAnnotation.rects.map((r, idx) => (
                        <div
                          key={`draft-rect-${idx}`}
                          style={{
                            left: `${r.x * zoom}px`,
                            top: `${r.y * zoom}px`,
                            width: `${r.width * zoom}px`,
                            height: `${r.height * zoom}px`,
                            backgroundColor: draftColor.fill,
                            borderColor: draftColor.solid,
                          }}
                          className="pointer-events-none absolute z-[5] rounded-[2px] border border-dashed"
                        />
                      ))}
                      <AnnotationPopover
                        mode="create"
                        draft={draftAnnotation}
                        anchorRectPx={{
                          leftPx: minX * zoom,
                          topPx: minY * zoom,
                          widthPx: Math.max(8, (maxX - minX) * zoom),
                          heightPx: Math.max(8, (maxY - minY) * zoom),
                        }}
                        pageWidthPx={wPx}
                        pageHeightPx={hPx}
                        onSave={async (data) => {
                          await onCreateAnnotation?.({
                            page: data.page,
                            kind: data.kind,
                            rects: data.rects,
                            text: data.text,
                            note: data.note,
                            color: data.color,
                            tag: data.tag,
                            anchorLabel: data.anchorLabel,
                            imageBase64: data.imageBase64,
                          });
                        }}
                        onAskPi={
                          onAskPiWithContext
                            ? (data) => {
                                const img =
                                  data.kind === "region"
                                    ? data.imageBase64 ||
                                      cropRectSnapshot(data.page, {
                                        x: minX,
                                        y: minY,
                                        width: Math.max(8, maxX - minX),
                                        height: Math.max(8, maxY - minY),
                                      })
                                    : undefined;
                                onAskPiWithContext({
                                  reference: {
                                    kind:
                                      data.kind === "region"
                                        ? "region"
                                        : "annotation",
                                    label: data.anchorLabel
                                      ? `p.${data.page} · ${data.anchorLabel}`
                                      : `p.${data.page}`,
                                    location: `p.${data.page}`,
                                    page: data.page,
                                    text: data.text?.trim() || undefined,
                                    note: data.note?.trim() || undefined,
                                    ...(img ? { imageBase64: img } : {}),
                                  },
                                });
                              }
                            : undefined
                        }
                        onClose={() => setDraftAnnotation(null)}
                      />
                    </>
                  );
                })()}

              {/* Active Saved Annotation Thread Popover (View / Edit / Reply / Multi-Annotation Mode) */}
              {mode === "reader" &&
                openAnnotationId &&
                (() => {
                  const openAnn = pageAnns.find((a) => a.id === openAnnotationId);
                  if (!openAnn) return null;
                  const openCluster = clusterByAnnId.get(openAnn.id);
                  const clusterAnns = openCluster
                    ? openCluster.annotations
                    : [openAnn];
                  const clusterIdSet = new Set(clusterAnns.map((a) => a.id));
                  const overlappingAnnotations = (openOverlapIds || [])
                    .map((id) => pageAnns.find((a) => a.id === id))
                    .filter((a): a is PaperAnnotation =>
                      Boolean(a && !clusterIdSet.has(a.id)),
                    );
                  const b = openCluster?.bounds ?? getAnnotationBounds(openAnn);
                  const anchorRectPx = b
                    ? {
                        leftPx: b.x * zoom,
                        topPx: b.y * zoom,
                        widthPx: b.width * zoom,
                        heightPx: b.height * zoom,
                      }
                    : {
                        leftPx: Math.max(8, wPx - 72),
                        topPx: 14,
                        widthPx: 48,
                        heightPx: 22,
                      };
                  return (
                    <AnnotationPopover
                      mode="view"
                      annotations={clusterAnns}
                      activeAnnotationId={openAnn.id}
                      overlappingAnnotations={overlappingAnnotations}
                      initialComposing={openAnnotationCompose}
                      composeNonce={openAnnotationComposeNonce}
                      anchorRectPx={anchorRectPx}
                      pageWidthPx={wPx}
                      pageHeightPx={hPx}
                      annotationActions={annotationActions}
                      onSelectAnnotation={(nextId) => {
                        if (!clusterIdSet.has(nextId)) {
                          setOpenOverlapIds(null);
                        }
                        setOpenAnnotationCompose(false);
                        setOpenAnnotationId(nextId);
                        onSelectAnnotation?.(nextId);
                      }}
                      onHoverAnnotation={(id) => onHoverAnnotation?.(id)}
                      onCreateSibling={
                        onCreateAnnotation
                          ? async (data) => {
                              const created = await onCreateAnnotation({
                                page: data.page,
                                kind: data.kind,
                                rects: data.rects,
                                text: data.text,
                                note: data.note,
                                color: data.color,
                                tag: data.tag,
                                anchorLabel: data.anchorLabel,
                              });
                              if (created && created.id) {
                                setOpenAnnotationId(created.id);
                                onSelectAnnotation?.(created.id);
                              }
                              setOpenAnnotationCompose(false);
                              return created;
                            }
                          : undefined
                      }
                      onUpdate={async (annId, patch) => {
                        await onUpdateAnnotation?.(annId, patch);
                      }}
                      onAddReply={async (annId, body) => {
                        await onAddAnnotationReply?.(annId, body);
                      }}
                      onDeleteReply={
                        onDeleteAnnotationReply
                          ? async (annId, replyId) => {
                              await onDeleteAnnotationReply(annId, replyId);
                            }
                          : undefined
                      }
                      onDelete={
                        onDeleteAnnotation
                          ? async (annId) => {
                              const remaining = clusterAnns.filter(
                                (a) => a.id !== annId,
                              );
                              if (openAnnotationId === annId) {
                                if (remaining.length > 0) {
                                  setOpenAnnotationId(remaining[0].id);
                                  onSelectAnnotation?.(remaining[0].id);
                                } else {
                                  setOpenAnnotationId(null);
                                  setOpenAnnotationCompose(false);
                                  setOpenOverlapIds(null);
                                }
                              }
                              await onDeleteAnnotation(annId);
                            }
                          : undefined
                      }
                      onAskPi={
                        onAskPiWithContext
                          ? (ann) => {
                              const isRegion = ann.kind === "region";
                              const dispatchAsk = (img?: string) => {
                                onAskPiWithContext({
                                  reference: {
                                    kind: isRegion ? "region" : "annotation",
                                    label: ann.anchorLabel
                                      ? `p.${ann.page} · ${ann.anchorLabel}`
                                      : `p.${ann.page}`,
                                    location: `p.${ann.page}`,
                                    page: ann.page,
                                    annotationId: ann.id,
                                    text: ann.text?.trim() || undefined,
                                    note:
                                      hasUserComment(ann) && ann.note
                                        ? ann.note.trim()
                                        : undefined,
                                    ...(isRegion && img ? { imageBase64: img } : {}),
                                  },
                                  ...(isRegion && ann.imageAsset
                                    ? { imageAsset: ann.imageAsset }
                                    : {}),
                                });
                              };
                              if (!isRegion) {
                                dispatchAsk(undefined);
                                return;
                              }
                              const annBounds = getAnnotationBounds(ann);
                              const liveImg = annBounds
                                ? cropRectSnapshot(ann.page, annBounds)
                                : undefined;
                              if (liveImg || !annBounds || ann.imageAsset) {
                                dispatchAsk(liveImg);
                              } else {
                                void captureRegionSnapshotAsync(
                                  ann.page,
                                  annBounds,
                                ).then(dispatchAsk);
                              }
                            }
                          : undefined
                      }
                      onAnnotationAction={(action, annotation) =>
                        onAnnotationAction?.({ action, annotation })
                      }
                      onClose={() => {
                        setOpenAnnotationId(null);
                        setOpenAnnotationCompose(false);
                        setOpenOverlapIds(null);
                      }}
                    />
                  );
                })()}

              {/* Live Drag Selection Box */}
              {isDraftPage && draftBox && (
                <div
                  style={{
                    left: `${Math.min(draftBox.startX, draftBox.endX)}px`,
                    top: `${Math.min(draftBox.startY, draftBox.endY)}px`,
                    width: `${Math.abs(draftBox.endX - draftBox.startX)}px`,
                    height: `${Math.abs(draftBox.endY - draftBox.startY)}px`,
                  }}
                  className={`pointer-events-none absolute rounded-[3px] ${
                    readerTool === "highlight"
                      ? "bg-[#F5C451]/35 border border-[#D49B1A]"
                      : "border-[1.5px] border-dashed border-[#2B4C7E] bg-[#2B4C7E]/[0.06]"
                  }`}
                />
              )}

            </div>
          );
        })}
      </div>

      {/* Minimal Floating Bottom Pill matching Stitch screens (desktop & Stitch 05 mobile) */}
      {pages.length > 0 && (
        <div
          className={`select-none pointer-events-none absolute left-1/2 -translate-x-1/2 z-10 ${
            isMobile
              ? "bottom-2.5 max-w-[calc(100vw-20px)]"
              : "bottom-3.5 w-max max-w-[calc(100%-16px)]"
          }`}
        >
          {isMobile ? (
            <div className="pointer-events-auto inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/95 backdrop-blur-sm border border-[#E7E5E0] shadow-sm text-[11px] font-medium text-[#6B6862] whitespace-nowrap">
              <span className="font-mono-code text-[#1A1A1A]">
                {t("pdf.pageReader", { current: currentPage, total: pages.length })}
              </span>
              <span className="text-[#D6D3CC]">·</span>
              <button
                type="button"
                onClick={() => {
                  applyZoomIntent({ kind: "zoom-reset", source: "programmatic" });
                }}
                className="font-mono-code text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
                title={t("pdf.fitWidth")}
              >
                {Math.round(zoom * 100)}%
              </button>
              <span className="text-[#D6D3CC]">·</span>
              {mode === "preview" ? (
                <span className="text-[#2B4C7E] font-semibold">
                  {t("pdf.synctexLabel")}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    setReaderTool((cur) =>
                      cur === "paragraph" ? "highlight" : "paragraph",
                    )
                  }
                  className="text-[#2B4C7E] font-semibold cursor-pointer active:opacity-75"
                >
                  {readerTool === "highlight"
                    ? t("pdf.tool.highlight")
                    : t("pdf.tool.paragraph")}
                </button>
              )}
            </div>
          ) : (
          <div className="pointer-events-auto inline-flex max-w-full items-center gap-2 px-3 py-1 rounded-full bg-white/95 backdrop-blur border border-[#D6D3CC] shadow-xs text-[11.5px] text-[#1A1A1A] whitespace-nowrap overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const target = Math.min(
                  pages.length,
                  Math.max(1, Number(pageInput) || 1),
                );
                const el = pageBoxRefs.current.get(target);
                if (el) {
                  el.scrollIntoView({ behavior: "smooth", block: "start" });
                  setCurrentPage(target);
                }
              }}
              className="inline-flex items-center gap-1 font-mono-code"
            >
              <input
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ""))}
                aria-label="Page number"
                className="w-8 text-center bg-transparent border-b border-transparent focus:border-[#2B4C7E] outline-none"
              />
              <span className="text-[#6B6862]">/ {pages.length}</span>
            </form>
            <span className="text-[#D6D3CC]">·</span>
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  applyZoomIntent({ kind: "zoom-out", source: "programmatic" })
                }
                className="p-0.5 rounded hover:bg-[#F3F1EC] text-[#6B6862] cursor-pointer"
                title={t("pdf.zoomOut")}
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="font-mono-code w-10 text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() =>
                  applyZoomIntent({ kind: "zoom-in", source: "programmatic" })
                }
                className="p-0.5 rounded hover:bg-[#F3F1EC] text-[#6B6862] cursor-pointer"
                title={t("pdf.zoomIn")}
              >
                <Plus className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() =>
                  applyZoomIntent({ kind: "zoom-reset", source: "programmatic" })
                }
                className="p-0.5 rounded hover:bg-[#F3F1EC] text-[#6B6862] cursor-pointer"
                title={t("pdf.fitWidth")}
              >
                <Maximize2 className="w-3 h-3" />
              </button>
            </div>
            <span className="text-[#D6D3CC]">·</span>

            {mode === "preview" ? (
              <div className="inline-flex items-center gap-1.5">
                <span
                  className="text-[#2B4C7E] font-medium"
                  title={t("pdf.synctexTitle")}
                >
                  {t("pdf.synctexLabel")}
                </span>
                {semanticElements.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setInspectAll((v) => !v)}
                    title={t("pdf.inspectElementsTitle")}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium cursor-pointer transition-colors ${
                      inspectAll
                        ? "bg-[#EEF3F9] text-[#2B4C7E]"
                        : "text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#F3F1EC]"
                    }`}
                  >
                    <Layers className="w-3 h-3" />
                    <span>{t("pdf.inspectElements")}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  title={t("pdf.tool.paragraphTitle")}
                  onClick={() => setReaderTool("paragraph")}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium cursor-pointer ${
                    readerTool === "paragraph"
                      ? "bg-[#EEF3F9] text-[#2B4C7E]"
                      : "text-[#6B6862] hover:text-[#1A1A1A]"
                  }`}
                >
                  <Pilcrow className="w-3 h-3" />
                  {t("pdf.tool.paragraph")}
                </button>
                <button
                  type="button"
                  title={t("pdf.tool.highlightTitle")}
                  onClick={() => setReaderTool("highlight")}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium cursor-pointer ${
                    readerTool === "highlight"
                      ? "bg-[#FEF6E7] text-[#9A5B13]"
                      : "text-[#6B6862] hover:text-[#1A1A1A]"
                  }`}
                >
                  <Highlighter className="w-3 h-3" />
                  {t("pdf.tool.highlight")}
                </button>
                {readerElements.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setInspectAll((v) => !v)}
                    title={t("pdf.inspectElementsTitle")}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium cursor-pointer transition-colors ${
                      inspectAll
                        ? "bg-[#EEF3F9] text-[#2B4C7E]"
                        : "text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#F3F1EC]"
                    }`}
                  >
                    <Layers className="w-3 h-3" />
                    <span>{t("pdf.inspectElements")}</span>
                  </button>
                )}
              </div>
            )}
          </div>
          )}
        </div>
      )}

      {mode === "preview" && contextMenu && (
        <PdfContextMenu
          element={contextMenu.element}
          page={contextMenu.page}
          selectedText={contextMenu.selection?.text}
          x={contextMenu.x}
          y={contextMenu.y}
          actions={previewActions}
          busyActionId={busyPreviewActionId}
          onClose={() => setContextMenu(null)}
          onSelectAction={async (action, inputValue) => {
            const current = contextMenu;
            setContextMenu(null);
            await onPreviewAction?.({
              action,
              element: current.element,
              page: current.page,
              selection: current.selection,
              snapshotDataUrl: current.snapshotDataUrl,
              inputValue,
            });
          }}
        />
      )}

      {pageContextMenu && (
        <PdfPageContextMenu
          target={pageContextMenu.target}
          x={pageContextMenu.x}
          y={pageContextMenu.y}
          readerActions={effectiveActions}
          annotationActions={annotationActions}
          inspectAll={inspectAll}
          hasSemanticElements={
            mode === "preview"
              ? semanticElements.length > 0
              : readerElements.length > 0
          }
          hasInverseSync={Boolean(onInverseSync)}
          canLocateOrRewrite={Boolean(
            onPreviewTextAction &&
              (onInverseSync || effectiveSemanticElements.length > 0),
          )}
          onQuickHighlight={(kind, page, rects, text, color, anchorLabel) => {
            setDraftAnnotation(null);
            setSelectedReaderElementId(null);
            setTextSelectionBar(null);
            window.getSelection()?.removeAllRanges();
            void onCreateAnnotation?.({
              page,
              kind,
              rects,
              text,
              color,
              anchorLabel,
            });
          }}
          onCommentSelectionOrParagraph={(kind, page, rects, text, anchorLabel) => {
            window.getSelection()?.removeAllRanges();
            setOpenAnnotationId(null);
            setOpenAnnotationCompose(false);
            setOpenOverlapIds(null);
            setSelectedReaderElementId(null);
            setTextSelectionBar(null);
            setDraftAnnotation({
              page,
              kind,
              rects,
              text,
              anchorLabel,
            });
          }}
          onOpenAnnotation={(ann) => {
            setDraftAnnotation(null);
            setTextSelectionBar(null);
            setOpenAnnotationCompose(false);
            setOpenOverlapIds(null);
            setOpenAnnotationId(ann.id);
            onSelectAnnotation?.(ann.id);
          }}
          onAddAnnotationOnSameSegment={(ann) => {
            setDraftAnnotation(null);
            setTextSelectionBar(null);
            setSelectedReaderElementId(null);
            setOpenOverlapIds(null);
            setOpenAnnotationId(ann.id);
            setOpenAnnotationCompose(true);
            setOpenAnnotationComposeNonce((n) => n + 1);
            onSelectAnnotation?.(ann.id);
          }}
          onDeleteAnnotation={(ann) => {
            if (openAnnotationId === ann.id) {
              setOpenAnnotationId(null);
              setOpenAnnotationCompose(false);
              setOpenOverlapIds(null);
            }
            void onDeleteAnnotation?.(ann.id);
          }}
          onAskPi={(opts) => {
            window.getSelection()?.removeAllRanges();
            onAskPiWithContext?.(opts);
          }}
          onTriggerReaderAction={(opts) => {
            onRegionAction?.(opts);
          }}
          onTriggerAnnotationAction={(opts) => {
            onAnnotationAction?.(opts);
          }}
          onCopyText={(text) => {
            void navigator.clipboard.writeText(text).catch(() => {});
          }}
          onPreviewTextCommand={(kind, selection, snapshotDataUrl) => {
            window.getSelection()?.removeAllRanges();
            void onPreviewTextAction?.({ kind, selection, snapshotDataUrl });
          }}
          onJumpNearestSource={(page, xPt, yPt) => {
            onInverseSync?.(page, xPt, yPt);
          }}
          onToggleInspect={() => setInspectAll((v) => !v)}
          onZoomChange={(op) => {
            if (op === "in") {
              applyZoomIntent({ kind: "zoom-in", source: "programmatic" });
            } else if (op === "out") {
              applyZoomIntent({ kind: "zoom-out", source: "programmatic" });
            } else {
              applyZoomIntent({ kind: "zoom-reset", source: "programmatic" });
            }
          }}
          onClose={() => setPageContextMenu(null)}
        />
      )}
    </section>
  );
}
