import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Highlighter,
  Layers,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  Minus,
  Pilcrow,
  Plus,
  Scan,
  Sparkles,
  Wand2,
} from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import { useLayout } from "../layout/LayoutContext";
import {
  extractPagePdfInk,
  findElementsOverlappingRects,
  hitTestPageElements,
  refinePageElementsWithInk,
  type PagePdfInk,
} from "../utils/pdfGeometry";
import {
  extractPageTextLayout,
  extractTextInRect,
  hitTestParagraph,
  mergeClientRectsToPagePt,
  type PageTextLayout,
  type PdfParagraph,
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
import type {
  AnnotationKind,
  PaperAnnotation,
  PaperAnnotationPatch,
  PreviewElementActionContribution,
  PreviewTextSelection,
  ReaderActionContribution,
  ReaderAnnotationActionContribution,
  SemanticElement,
  SyncTexMatch,
} from "../types";
import {
  AnnotationPopover,
  type DraftAnnotationData,
} from "./AnnotationPopover";
import { PdfContextMenu } from "./PdfContextMenu";
import { PdfSemanticOverlay } from "./PdfSemanticOverlay";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfViewerProps {
  mode: "preview" | "reader";
  pdfUrl: string | null;
  reloadToken?: number;
  emptyLabel?: string;
  synctexHighlight?: SyncTexMatch | null;
  semanticElements?: SemanticElement[];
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
    ann: Omit<PaperAnnotation, "id" | "paperId" | "createdAt">,
  ) => Promise<void>;
  onUpdateAnnotation?: (
    annId: string,
    patch: PaperAnnotationPatch,
  ) => Promise<void>;
  onAddAnnotationReply?: (annId: string, body: string) => Promise<void>;
  onDeleteAnnotationReply?: (annId: string, replyId: string) => Promise<void>;
  onDeleteAnnotation?: (annId: string) => Promise<void>;
  onSelectAnnotation?: (annId: string | null) => void;
  onHoverAnnotation?: (annId: string | null) => void;
  onAskPiWithContext?: (opts: {
    prompt: string;
    regionImageBase64?: string;
    regionLabel: string;
  }) => void;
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

interface ActiveRegionCrop {
  page: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
  imageBase64: string;
}

export function PdfViewer({
  mode,
  pdfUrl,
  reloadToken = 0,
  emptyLabel,
  synctexHighlight,
  semanticElements = [],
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
  onCurrentPageChange,
  onPreviewAction,
  onPreviewTextAction,
  onRegionAction,
  onAnnotationAction,
}: PdfViewerProps) {
  const { t, tx } = useI18n();
  const { isMobile } = useLayout();
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<PageMeta[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState(mode === "reader" ? 1.15 : 1.05);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [readerTool, setReaderTool] = useState<"paragraph" | "highlight" | "region">(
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
  const [inkCache, setInkCache] = useState<{
    docKey: string;
    pages: Record<number, PagePdfInk>;
  }>({ docKey: "", pages: {} });
  const [textLayoutCache, setTextLayoutCache] = useState<{
    docKey: string;
    pages: Record<number, PageTextLayout>;
  }>({ docKey: "", pages: {} });
  const [hoveredParagraph, setHoveredParagraph] = useState<{
    page: number;
    paragraph: PdfParagraph;
  } | null>(null);
  const [textSelectionBar, setTextSelectionBar] = useState<{
    page: number;
    rects: PtRect[];
    text: string;
    anchorRect: PtRect;
  } | null>(null);
  const [copiedSelection, setCopiedSelection] = useState(false);
  const [draftAnnotation, setDraftAnnotation] =
    useState<DraftAnnotationData | null>(null);
  const [openAnnotationId, setOpenAnnotationId] = useState<string | null>(null);
  const [flashingAnnotationId, setFlashingAnnotationId] = useState<string | null>(
    null,
  );

  const [draftBox, setDraftBox] = useState<DraftSelection | null>(null);
  const [activeCrop, setActiveCrop] = useState<ActiveRegionCrop | null>(null);
  const [pendingInputAction, setPendingInputAction] =
    useState<ReaderActionContribution | null>(null);
  const [actionInputText, setActionInputText] = useState("");
  const [contextMenu, setContextMenu] = useState<{
    element: SemanticElement;
    page: number;
    selection?: PreviewTextSelection;
    x: number;
    y: number;
    snapshotDataUrl?: string;
  } | null>(null);
  const [previewTextBar, setPreviewTextBar] =
    useState<PreviewTextSelection | null>(null);
  const [copiedPreviewSelection, setCopiedPreviewSelection] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const textLayerRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pageBoxRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const renderedKeysRef = useRef<Map<number, string>>(new Map());
  const textLayerRenderedKeysRef = useRef<Map<number, string>>(new Map());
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
    textLayerRenderedKeysRef.current.clear();
    setHoveredElementId(null);
    setHoveredParagraph(null);
    setTextSelectionBar(null);
    setPreviewTextBar(null);
    setDraftAnnotation(null);
    setOpenAnnotationId(null);
    setFlashingAnnotationId(null);
    setContextMenu(null);
    lastSelectedScrollId.current = "";
  }, [currentDocKey]);

  useEffect(() => {
    setPreviewTextBar(null);
    setContextMenu(null);
  }, [zoom]);

  useEffect(() => {
    onCurrentPageChange?.(currentPage);
  }, [currentPage, onCurrentPageChange]);

  useEffect(() => {
    setDraftBox(null);
    setActiveCrop(null);
    setPendingInputAction(null);
    setTextSelectionBar(null);
    setHoveredParagraph(null);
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
        setOpenAnnotationId(null);
        setActiveCrop(null);
        setPendingInputAction(null);
        return;
      }
      if (isEditable || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "1") setReaderTool("paragraph");
      else if (e.key === "2") setReaderTool("highlight");
      else if (e.key === "3") setReaderTool("region");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode]);

  useEffect(() => {
    if (mode !== "preview") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPreviewTextBar(null);
        setContextMenu(null);
        window.getSelection()?.removeAllRanges();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode]);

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

  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  const computeFitWidthZoom = useCallback(
    (firstPageWidthPt: number): number | null => {
      const el = containerRef.current;
      if (!el || el.clientWidth <= 80 || firstPageWidthPt <= 0) return null;
      const horizontalMargin = isMobile ? 20 : 48;
      const minZoom = isMobile ? 0.42 : 0.5;
      const raw = (el.clientWidth - horizontalMargin) / firstPageWidthPt;
      return Math.min(2.4, Math.max(minZoom, Number(raw.toFixed(2))));
    },
    [isMobile],
  );

  // Re-fit page width smoothly when switching between desktop and mobile layouts
  useEffect(() => {
    if (!pages[0]) return;
    const raf = requestAnimationFrame(() => {
      const fit = computeFitWidthZoom(pages[0].widthPt);
      if (fit !== null) setZoom(fit);
    });
    return () => cancelAnimationFrame(raf);
  }, [isMobile, pages, computeFitWidthZoom]);

  const renderSinglePage = useCallback(
    async (pageNumber: number) => {
      if (!pdfDoc) return;
      const canvas = canvasRefs.current.get(pageNumber);
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const targetKey = `${pdfUrl}:${reloadToken}:${zoom}:${dpr}`;
      const canvasDone = renderedKeysRef.current.get(pageNumber) === targetKey;
      const textLayerEl = textLayerRefs.current.get(pageNumber);
      const textLayerDone =
        !textLayerEl ||
        textLayerRenderedKeysRef.current.get(pageNumber) === targetKey;

      if (canvasDone && textLayerDone) return;

      try {
        const page = await pdfDoc.getPage(pageNumber);
        const vp = page.getViewport({ scale: zoom });

        if (!canvasDone) {
          const prevTask = renderTasksRef.current.get(pageNumber);
          if (prevTask) {
            prevTask.cancel();
            renderTasksRef.current.delete(pageNumber);
          }

          canvas.width = Math.floor(vp.width * dpr);
          canvas.height = Math.floor(vp.height * dpr);
          canvas.style.width = `${Math.floor(vp.width)}px`;
          canvas.style.height = `${Math.floor(vp.height)}px`;

          const renderTask = page.render({
            canvas,
            viewport: vp,
            transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
          });
          renderTasksRef.current.set(pageNumber, renderTask);
          await renderTask.promise;
          renderedKeysRef.current.set(pageNumber, targetKey);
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
          textLayerRenderedKeysRef.current.get(pageNumber) !== targetKey
        ) {
          const prevTl = textLayerTasksRef.current.get(pageNumber);
          if (prevTl) {
            prevTl.cancel();
            textLayerTasksRef.current.delete(pageNumber);
          }
          textLayerEl.replaceChildren();
          textLayerEl.style.setProperty("--scale-factor", String(vp.scale));
          textLayerEl.style.setProperty("--total-scale-factor", String(vp.scale));
          const textLayer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textLayerEl,
            viewport: vp,
          });
          textLayerTasksRef.current.set(pageNumber, textLayer);
          await textLayer.render();
          const endEl = document.createElement("div");
          endEl.className = "endOfContent";
          textLayerEl.appendChild(endEl);
          textLayerRenderedKeysRef.current.set(pageNumber, targetKey);
        }

        if (mode === "preview") {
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
      } catch {
        // cancelled or unmounted
      }
    },
    [pdfDoc, pdfUrl, reloadToken, zoom, mode, currentDocKey],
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
    setActiveCrop(null);
    setPendingInputAction(null);
    setActionInputText("");

    const separator = pdfUrl.includes("?") ? "&" : "?";
    const versionedUrl = `${pdfUrl}${separator}t=${reloadToken}`;

    const task = pdfjsLib.getDocument({ url: versionedUrl });
    task.promise
      .then(async (doc) => {
        if (cancelled) return;
        const metas: PageMeta[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const p = await doc.getPage(i);
          const vp = p.getViewport({ scale: 1 });
          metas.push({
            pageNumber: i,
            widthPt: vp.width,
            heightPt: vp.height,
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
          if (fit !== null) setZoom(fit);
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
  }, [pdfUrl, reloadToken, computeFitWidthZoom]);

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
      for (const tl of textLayerTasksRef.current.values()) tl.cancel();
      textLayerTasksRef.current.clear();
    };
  }, [pdfDoc, pages, zoom, renderSinglePage]);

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
    };
  }, []);

  useEffect(() => {
    if (openAnnotationId && !annotations.some((a) => a.id === openAnnotationId)) {
      setOpenAnnotationId(null);
    }
  }, [annotations, openAnnotationId]);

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

  const hitTestPageAnnotation = useCallback(
    (pageNumber: number, xPt: number, yPt: number, tolerancePt = 2): PaperAnnotation | null => {
      const pageAnns = annotations.filter((a) => a.page === pageNumber);
      let best: { ann: PaperAnnotation; area: number } | null = null;
      for (const ann of pageAnns) {
        const hit = ann.rects.some(
          (r) =>
            xPt >= r.x - tolerancePt &&
            xPt <= r.x + r.width + tolerancePt &&
            yPt >= r.y - tolerancePt &&
            yPt <= r.y + r.height + tolerancePt,
        );
        if (!hit) continue;
        const b = getAnnotationBounds(ann);
        const area = b ? b.width * b.height : Infinity;
        if (!best || area < best.area) {
          best = { ann, area };
        }
      }
      return best ? best.ann : null;
    },
    [annotations],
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

      const cropCanvas = document.createElement("canvas");
      cropCanvas.width = sw;
      cropCanvas.height = sh;
      const cropCtx = cropCanvas.getContext("2d");
      if (!cropCtx) return undefined;
      cropCtx.fillStyle = "#FFFFFF";
      cropCtx.fillRect(0, 0, sw, sh);
      cropCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
      return cropCanvas.toDataURL("image/png");
    },
    [pages],
  );

  const extractPreviewSelection = useCallback(
    (preferredPage?: number): PreviewTextSelection | null => {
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

      const seenIds = new Set<string>();
      const overlappingElements: SemanticElement[] = [];
      for (const entry of touchedPages) {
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
        page: anchorEntry.pageNumber,
        pages: touchedPages.map((p) => p.pageNumber),
        rects: anchorEntry.rects,
        anchorRect,
        text,
        overlappingElements,
      };
    },
    [pages, zoom, effectiveSemanticElements],
  );

  useEffect(() => {
    const handleGlobalMouseUp = () => {
      for (const tl of textLayerRefs.current.values()) {
        tl.classList.remove("selecting");
      }
      if (mode !== "preview") return;
      const down = mouseDownPosRef.current;
      if (!down) return;
      mouseDownPosRef.current = null;
      requestAnimationFrame(() => {
        const selData = extractPreviewSelection(down.page);
        if (selData) {
          setCopiedPreviewSelection(false);
          setPreviewTextBar(selData);
        }
      });
    };
    window.addEventListener("mouseup", handleGlobalMouseUp);
    return () => window.removeEventListener("mouseup", handleGlobalMouseUp);
  }, [mode, extractPreviewSelection]);

  const handleMouseDown = (
    pageNumber: number,
    e: React.MouseEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    if (mode === "preview") {
      const rect = e.currentTarget.getBoundingClientRect();
      mouseDownPosRef.current = {
        page: pageNumber,
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
      setContextMenu(null);
      setPreviewTextBar(null);
      textLayerRefs.current.get(pageNumber)?.classList.add("selecting");
      return;
    }
    if (mode !== "reader") return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    mouseDownPosRef.current = { page: pageNumber, x, y };
    setActiveCrop(null);
    setPendingInputAction(null);
    setActionInputText("");
    setTextSelectionBar(null);

    if (readerTool === "paragraph") {
      const layout =
        textLayoutCache.docKey === currentDocKey
          ? textLayoutCache.pages[pageNumber]
          : undefined;
      if (!layout || layout.paragraphs.length > 0) {
        const tl = textLayerRefs.current.get(pageNumber);
        tl?.classList.add("selecting");
        return;
      }
      // Scanned PDF without extractable text: allow drawing region fallback
    }

    setOpenAnnotationId(null);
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
        if (hoveredParagraph) setHoveredParagraph(null);
        return;
      }
      const layout =
        textLayoutCache.docKey === currentDocKey
          ? textLayoutCache.pages[pageNumber]
          : undefined;
      if (!layout || layout.paragraphs.length === 0) {
        if (hoveredParagraph?.page === pageNumber) setHoveredParagraph(null);
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const xPt = (e.clientX - rect.left) / zoom;
      const yPt = (e.clientY - rect.top) / zoom;
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
      }
      hoverRafRef.current = requestAnimationFrame(() => {
        const para = hitTestParagraph(layout.paragraphs, xPt, yPt);
        setHoveredParagraph((prev) => {
          if (!para) return null;
          if (prev?.page === pageNumber && prev.paragraph.id === para.id) {
            return prev;
          }
          return { page: pageNumber, paragraph: para };
        });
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
    if (mode === "preview") {
      for (const tl of textLayerRefs.current.values()) {
        tl.classList.remove("selecting");
      }
      mouseDownPosRef.current = null;
      if (e.detail >= 2) return;
      const selData = extractPreviewSelection(pageNumber);
      if (selData) {
        setCopiedPreviewSelection(false);
        setPreviewTextBar(selData);
      } else {
        setPreviewTextBar(null);
      }
      return;
    }
    if (mode !== "reader") return;

    const tlEl = textLayerRefs.current.get(pageNumber);
    tlEl?.classList.remove("selecting");

    const downPos = mouseDownPosRef.current;
    mouseDownPosRef.current = null;

    if (!draftBox && readerTool === "paragraph") {
      const sel = window.getSelection();
      const pageEl = pageBoxRefs.current.get(pageNumber);
      const pageMeta = pages.find((p) => p.pageNumber === pageNumber);
      if (
        sel &&
        !sel.isCollapsed &&
        sel.rangeCount > 0 &&
        tlEl &&
        pageEl &&
        pageMeta &&
        (tlEl.contains(sel.anchorNode) || tlEl.contains(sel.focusNode))
      ) {
        const range = sel.getRangeAt(0);
        const rawRects = Array.from(range.getClientRects()).map((r) => ({
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height,
        }));
        const pageRect = pageEl.getBoundingClientRect();
        const rects = mergeClientRectsToPagePt(
          rawRects,
          { left: pageRect.left, top: pageRect.top },
          zoom,
          pageMeta.widthPt,
          pageMeta.heightPt,
        );
        const text = sel.toString().replace(/\s+/g, " ").trim();
        if (rects.length > 0 && text.length > 0) {
          const minX = Math.min(...rects.map((r) => r.x));
          const minY = Math.min(...rects.map((r) => r.y));
          const maxX = Math.max(...rects.map((r) => r.x + r.width));
          const maxY = Math.max(...rects.map((r) => r.y + r.height));
          setDraftAnnotation(null);
          setOpenAnnotationId(null);
          setCopiedSelection(false);
          setTextSelectionBar({
            page: pageNumber,
            rects,
            text,
            anchorRect: {
              x: minX,
              y: minY,
              width: Math.max(8, maxX - minX),
              height: Math.max(8, maxY - minY),
            },
          });
          return;
        }
      }

      // Plain click: hit-test existing annotations on this page
      const pageRect = e.currentTarget.getBoundingClientRect();
      const xPx = e.clientX - pageRect.left;
      const yPx = e.clientY - pageRect.top;
      const moved =
        downPos && downPos.page === pageNumber
          ? Math.hypot(xPx - downPos.x, yPx - downPos.y)
          : 0;
      if (moved < 5) {
        const hitAnn = hitTestPageAnnotation(pageNumber, xPx / zoom, yPx / zoom);
        if (hitAnn) {
          setDraftAnnotation(null);
          setTextSelectionBar(null);
          setOpenAnnotationId(hitAnn.id);
          onSelectAnnotation?.(hitAnn.id);
          return;
        }
        setOpenAnnotationId(null);
        setDraftAnnotation(null);
        setTextSelectionBar(null);
        onSelectAnnotation?.(null);
      }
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
      const hitAnn = hitTestPageAnnotation(box.page, xPt, yPt);
      if (hitAnn) {
        setDraftAnnotation(null);
        setOpenAnnotationId(hitAnn.id);
        onSelectAnnotation?.(hitAnn.id);
      } else {
        setOpenAnnotationId(null);
        setDraftAnnotation(null);
        onSelectAnnotation?.(null);
      }
      return;
    }

    const xPt = left / zoom;
    const yPt = top / zoom;
    const widthPt = width / zoom;
    const heightPt = height / zoom;
    const rectPt: PtRect = { x: xPt, y: yPt, width: widthPt, height: heightPt };

    if (readerTool === "highlight" || readerTool === "paragraph") {
      const layout =
        textLayoutCache.docKey === currentDocKey
          ? textLayoutCache.pages[box.page]
          : undefined;
      const extractedText = extractTextInRect(layout, rectPt);
      const kind: AnnotationKind =
        readerTool === "paragraph"
          ? "region"
          : heightPt < 28
            ? "highlight"
            : "region";
      setOpenAnnotationId(null);
      setDraftAnnotation({
        page: box.page,
        kind,
        rects: [rectPt],
        text: extractedText || undefined,
      });
      return;
    }

    // Crop exact HiDPI region from canvas for multimodal Pi inspection
    const imageBase64 = cropRectSnapshot(box.page, rectPt);
    if (!imageBase64) return;
    setActiveCrop({
      page: box.page,
      xPt,
      yPt,
      widthPt,
      heightPt,
      imageBase64,
    });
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

      const cropCanvas = document.createElement("canvas");
      cropCanvas.width = sw;
      cropCanvas.height = sh;
      const cropCtx = cropCanvas.getContext("2d");
      if (!cropCtx) return undefined;
      cropCtx.fillStyle = "#FFFFFF";
      cropCtx.fillRect(0, 0, sw, sh);
      cropCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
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

  return (
    <section className="relative h-full w-full flex flex-col bg-[#EFECE6] min-w-0 overflow-hidden">
      <div
        ref={containerRef}
        onScroll={() => {
          if (contextMenu) setContextMenu(null);
          handleScroll();
        }}
        className="flex-1 overflow-auto px-6 py-6 flex flex-col items-center gap-5 select-none"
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
          const isSyncPage =
            mode === "preview" && synctexHighlight?.page === meta.pageNumber;
          const isDraftPage = draftBox?.page === meta.pageNumber;
          const isCropPage = activeCrop?.page === meta.pageNumber;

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
                if (mode !== "preview" || e.shiftKey || previewActions.length === 0) {
                  return;
                }
                const activeSel =
                  previewTextBar || extractPreviewSelection(meta.pageNumber);
                if (activeSel) {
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
                  const snapshotDataUrl = cropRectSnapshot(
                    activeSel.page,
                    activeSel.anchorRect,
                  );
                  e.preventDefault();
                  e.stopPropagation();
                  setPreviewTextBar(null);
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
                if (!hit) return;
                const hasAction = previewActions.some(
                  (a) =>
                    a.elementKinds === "*" ||
                    (Array.isArray(a.elementKinds) && a.elementKinds.includes(hit.kind)),
                );
                if (!hasAction) return;
                e.preventDefault();
                e.stopPropagation();
                onSelectElement?.(hit);
                const snapshotDataUrl = cropElementSnapshot(hit, meta.pageNumber);
                setContextMenu({
                  element: hit,
                  page: meta.pageNumber,
                  x: e.clientX,
                  y: e.clientY,
                  snapshotDataUrl,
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
                  setHoveredParagraph((prev) =>
                    prev?.page === meta.pageNumber ? null : prev,
                  );
                }
              }}
              onMouseUp={(e) => void handleMouseUp(meta.pageNumber, e)}
              data-pdf-page=""
              className={`relative bg-white border border-[#DFDCD5] shadow-[0_1px_6px_rgba(26,26,26,0.06)] shrink-0 ${
                mode === "reader"
                  ? readerTool === "paragraph"
                    ? "cursor-default"
                    : "cursor-crosshair"
                  : hoveredElementId
                    ? "cursor-pointer"
                    : "cursor-default"
              }`}
            >
              <canvas
                ref={(el) => {
                  if (el) canvasRefs.current.set(meta.pageNumber, el);
                  else canvasRefs.current.delete(meta.pageNumber);
                }}
                className="block"
              />

              {/* Selectable TextLayer (Both Write Preview & Read Mode) */}
              <div
                ref={(el) => {
                  if (el) textLayerRefs.current.set(meta.pageNumber, el);
                  else textLayerRefs.current.delete(meta.pageNumber);
                }}
                className={`paperpi-text-layer ${
                  mode === "preview" || readerTool === "paragraph"
                    ? "pointer-events-auto"
                    : "pointer-events-none"
                }`}
              />

              {/* Semantic Element Overlay Layer (Write Preview) */}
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

              {/* Hovered Paragraph Outline & Quick Comment Trigger (Read Mode) */}
              {mode === "reader" &&
                readerTool === "paragraph" &&
                hoveredParagraph?.page === meta.pageNumber &&
                !draftAnnotation &&
                !textSelectionBar &&
                !openAnnotationId && (
                  <>
                    <div
                      style={{
                        left: `${Math.max(2, hoveredParagraph.paragraph.bbox.x * zoom - 4)}px`,
                        top: `${Math.max(2, hoveredParagraph.paragraph.bbox.y * zoom - 2)}px`,
                        width: `${Math.min(wPx - 4, hoveredParagraph.paragraph.bbox.width * zoom + 8)}px`,
                        height: `${Math.min(hPx - 4, hoveredParagraph.paragraph.bbox.height * zoom + 4)}px`,
                      }}
                      className="pointer-events-none absolute z-[3] rounded-[4px] border border-dashed border-[#2B4C7E]/45 bg-[#2B4C7E]/[0.03] transition-all duration-100"
                    />
                    <button
                      type="button"
                      onMouseDown={(ev) => ev.stopPropagation()}
                      onMouseUp={(ev) => ev.stopPropagation()}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        window.getSelection()?.removeAllRanges();
                        const para = hoveredParagraph.paragraph;
                        setOpenAnnotationId(null);
                        setTextSelectionBar(null);
                        setDraftAnnotation({
                          page: meta.pageNumber,
                          kind: "paragraph",
                          rects: para.lineRects,
                          text: para.text,
                          anchorLabel: `¶${para.index}`,
                        });
                      }}
                      style={{
                        left: `${Math.min(
                          wPx - 88,
                          Math.max(
                            4,
                            (hoveredParagraph.paragraph.bbox.x +
                              hoveredParagraph.paragraph.bbox.width) *
                              zoom -
                              76,
                          ),
                        )}px`,
                        top: `${Math.max(
                          4,
                          hoveredParagraph.paragraph.bbox.y * zoom - 22,
                        )}px`,
                      }}
                      className="pointer-events-auto absolute z-[14] inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-[#D4DFEE] shadow-xs text-[10.5px] font-medium text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer whitespace-nowrap"
                    >
                      <MessageSquarePlus className="w-3 h-3" />
                      <span>{t("pdf.commentParagraph")}</span>
                    </button>
                  </>
                )}

              {/* Saved Multi-Color Annotations & Comment Pins (Read Mode) */}
              {mode === "reader" &&
                pageAnns.map((ann) => {
                  const colorMeta = getAnnotationColorStyle(ann.color);
                  const isActive =
                    ann.id === activeAnnotationId || ann.id === openAnnotationId;
                  const isHovered = ann.id === hoveredAnnotationId;
                  const isFlashing = ann.id === flashingAnnotationId;
                  const bounds = getAnnotationBounds(ann);
                  const replyCount = ann.replies?.length || 0;
                  const commented = hasUserComment(ann);
                  const showPin =
                    commented || replyCount > 0 || isActive || isHovered || ann.kind === "pin";
                  const pinLeft = bounds
                    ? Math.min(wPx - 56, Math.max(4, (bounds.x + bounds.width) * zoom - 12))
                    : wPx - 56;
                  const pinTop = bounds ? Math.max(4, bounds.y * zoom - 12) : 12;

                  return (
                    <div key={ann.id} className="contents">
                      {ann.rects.map((r, rIdx) => (
                        <div
                          key={`${ann.id}-${rIdx}`}
                          onMouseEnter={() => onHoverAnnotation?.(ann.id)}
                          onMouseLeave={() => onHoverAnnotation?.(null)}
                          onMouseDown={
                            readerTool === "paragraph"
                              ? undefined
                              : (ev) => ev.stopPropagation()
                          }
                          onClick={
                            readerTool === "paragraph"
                              ? undefined
                              : (ev) => {
                                  ev.stopPropagation();
                                  setDraftAnnotation(null);
                                  setTextSelectionBar(null);
                                  setOpenAnnotationId(
                                    openAnnotationId === ann.id ? null : ann.id,
                                  );
                                  onSelectAnnotation?.(ann.id);
                                }
                          }
                          style={{
                            left: `${r.x * zoom}px`,
                            top: `${r.y * zoom}px`,
                            width: `${r.width * zoom}px`,
                            height: `${r.height * zoom}px`,
                            backgroundColor:
                              isActive || isHovered
                                ? colorMeta.activeFill
                                : colorMeta.fill,
                            borderColor: isActive ? "#2B4C7E" : colorMeta.border,
                            opacity: ann.resolved ? 0.48 : 1,
                          }}
                          className={`absolute z-[2] rounded-[2px] border transition-colors ${
                            readerTool === "paragraph"
                              ? "pointer-events-none"
                              : "pointer-events-auto cursor-pointer"
                          } ${isActive ? "ring-1 ring-[#2B4C7E]/50" : ""} ${
                            isFlashing ? "paperpi-ann-flash" : ""
                          }`}
                        />
                      ))}

                      {showPin && (
                        <button
                          type="button"
                          onMouseEnter={() => onHoverAnnotation?.(ann.id)}
                          onMouseLeave={() => onHoverAnnotation?.(null)}
                          onMouseDown={(ev) => ev.stopPropagation()}
                          onMouseUp={(ev) => ev.stopPropagation()}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setDraftAnnotation(null);
                            setTextSelectionBar(null);
                            setOpenAnnotationId(
                              openAnnotationId === ann.id ? null : ann.id,
                            );
                            onSelectAnnotation?.(ann.id);
                          }}
                          title={ann.note || ann.text || t("read.highlightFallback")}
                          style={{
                            left: `${pinLeft}px`,
                            top: `${pinTop}px`,
                            backgroundColor: isActive
                              ? colorMeta.solid
                              : colorMeta.pillBg,
                            color: isActive ? "#FFFFFF" : colorMeta.pillText,
                            borderColor: isActive ? colorMeta.solid : colorMeta.border,
                          }}
                          className={`pointer-events-auto absolute z-[12] inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border shadow-xs text-[10px] font-medium cursor-pointer transition-transform hover:scale-105 ${
                            isFlashing ? "paperpi-ann-flash" : ""
                          }`}
                        >
                          {ann.resolved ? (
                            <CheckCircle2 className="w-2.5 h-2.5" />
                          ) : (
                            <MessageSquare className="w-2.5 h-2.5" />
                          )}
                          {replyCount > 0 && (
                            <span className="font-mono-code text-[9.5px]">
                              {replyCount}
                            </span>
                          )}
                        </button>
                      )}
                    </div>
                  );
                })}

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
                            const img = cropRectSnapshot(
                              selBar.page,
                              selBar.anchorRect,
                            );
                            onAskPiWithContext({
                              prompt: `> ${selBar.text}\n\n${t("pdf.ann.askPiPrompt")}`,
                              regionImageBase64: img,
                              regionLabel: `p.${selBar.page}`,
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[#2B4C7E] hover:bg-[#EEF3F9] text-[11px] font-medium cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>{t("pdf.selection.askPi")}</span>
                        </button>
                      )}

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
                          className="pointer-events-none absolute z-[3] rounded-[2px] border border-dashed"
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
                          });
                        }}
                        onAskPi={
                          onAskPiWithContext
                            ? (data) => {
                                const img = cropRectSnapshot(data.page, {
                                  x: minX,
                                  y: minY,
                                  width: Math.max(8, maxX - minX),
                                  height: Math.max(8, maxY - minY),
                                });
                                const parts: string[] = [];
                                if (data.text) parts.push(`> ${data.text}`);
                                if (data.note) parts.push(data.note);
                                parts.push(t("pdf.ann.askPiPrompt"));
                                onAskPiWithContext({
                                  prompt: parts.join("\n\n"),
                                  regionImageBase64: img,
                                  regionLabel: `p.${data.page}`,
                                });
                              }
                            : undefined
                        }
                        onClose={() => setDraftAnnotation(null)}
                      />
                    </>
                  );
                })()}

              {/* Active Saved Annotation Thread Popover (View / Edit / Reply Mode) */}
              {mode === "reader" &&
                openAnnotationId &&
                (() => {
                  const openAnn = pageAnns.find((a) => a.id === openAnnotationId);
                  if (!openAnn) return null;
                  const b = getAnnotationBounds(openAnn);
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
                      annotation={openAnn}
                      anchorRectPx={anchorRectPx}
                      pageWidthPx={wPx}
                      pageHeightPx={hPx}
                      annotationActions={annotationActions}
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
                              await onDeleteAnnotation(annId);
                            }
                          : undefined
                      }
                      onAskPi={
                        onAskPiWithContext
                          ? (ann) => {
                              const img = b
                                ? cropRectSnapshot(ann.page, b)
                                : undefined;
                              const parts: string[] = [];
                              if (ann.text) parts.push(`> ${ann.text}`);
                              if (hasUserComment(ann) && ann.note) {
                                parts.push(`Note: ${ann.note}`);
                              }
                              parts.push(t("pdf.ann.askPiPrompt"));
                              onAskPiWithContext({
                                prompt: parts.join("\n\n"),
                                regionImageBase64: img,
                                regionLabel: `p.${ann.page}`,
                              });
                            }
                          : undefined
                      }
                      onAnnotationAction={(action, annotation) =>
                        onAnnotationAction?.({ action, annotation })
                      }
                      onClose={() => setOpenAnnotationId(null)}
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

              {/* Completed Region Select + Floating Micro-Toolbar */}
              {isCropPage && activeCrop && (
                <>
                  <div
                    style={{
                      left: `${activeCrop.xPt * zoom}px`,
                      top: `${activeCrop.yPt * zoom}px`,
                      width: `${activeCrop.widthPt * zoom}px`,
                      height: `${activeCrop.heightPt * zoom}px`,
                    }}
                    className="pointer-events-none absolute rounded-[4px] border-[1.5px] border-dashed border-[#2B4C7E] bg-[#2B4C7E]/[0.05]"
                  />

                  <div
                    onMouseDown={(ev) => ev.stopPropagation()}
                    style={{
                      left: `${Math.min(
                        Math.max(8, activeCrop.xPt * zoom),
                        Math.max(8, wPx - (pendingInputAction ? 340 : 360)),
                      )}px`,
                      top: `${Math.min(
                        hPx - (pendingInputAction ? 88 : 44),
                        (activeCrop.yPt + activeCrop.heightPt) * zoom + 8,
                      )}px`,
                    }}
                    className="absolute z-20 rounded-lg bg-white border border-[#D6D3CC] shadow-sm"
                  >
                    {!pendingInputAction ? (
                      <div className="inline-flex items-center gap-1 px-1.5 py-1 whitespace-nowrap">
                        {effectiveActions.map((act) => (
                          <button
                            key={`${act.pluginId}:${act.id}`}
                            type="button"
                            title={act.tooltip ? tx(act.tooltip) : undefined}
                            onClick={() => {
                              if (act.kind === "route" && act.inputPlaceholder) {
                                setPendingInputAction(act);
                                setActionInputText("");
                                return;
                              }
                              onRegionAction?.({
                                action: act,
                                page: activeCrop.page,
                                rect: {
                                  x: activeCrop.xPt,
                                  y: activeCrop.yPt,
                                  width: activeCrop.widthPt,
                                  height: activeCrop.heightPt,
                                },
                                imageBase64: activeCrop.imageBase64,
                                label: t("pdf.regionLabel", { page: activeCrop.page }),
                              });
                              setActiveCrop(null);
                            }}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11.5px] font-medium cursor-pointer ${
                              act.primary
                                ? "bg-[#2B4C7E] text-white hover:bg-[#223D66]"
                                : "text-[#1A1A1A] hover:bg-[#F3F1EC]"
                            }`}
                          >
                            {act.primary && <Sparkles className="w-3 h-3" />}
                            {tx(act.label)}
                          </button>
                        ))}
                        <span className="w-[1px] h-4 bg-[#E7E5E0] mx-0.5" />
                        <button
                          type="button"
                          onClick={() => {
                            const crop = activeCrop;
                            const rectPt: PtRect = {
                              x: crop.xPt,
                              y: crop.yPt,
                              width: crop.widthPt,
                              height: crop.heightPt,
                            };
                            const layout =
                              textLayoutCache.docKey === currentDocKey
                                ? textLayoutCache.pages[crop.page]
                                : undefined;
                            const extractedText = extractTextInRect(layout, rectPt);
                            setActiveCrop(null);
                            setOpenAnnotationId(null);
                            setDraftAnnotation({
                              page: crop.page,
                              kind: "region",
                              rects: [rectPt],
                              text: extractedText || undefined,
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11.5px] font-medium text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer"
                        >
                          <MessageSquarePlus className="w-3 h-3" />
                          <span>{t("pdf.selection.comment")}</span>
                        </button>
                      </div>
                    ) : (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const trimmed = actionInputText.trim();
                          if (!trimmed) return;
                          onRegionAction?.({
                            action: pendingInputAction,
                            page: activeCrop.page,
                            rect: {
                              x: activeCrop.xPt,
                              y: activeCrop.yPt,
                              width: activeCrop.widthPt,
                              height: activeCrop.heightPt,
                            },
                            imageBase64: activeCrop.imageBase64,
                            label: t("pdf.regionLabel", { page: activeCrop.page }),
                            inputText: trimmed,
                          });
                          setPendingInputAction(null);
                          setActionInputText("");
                          setActiveCrop(null);
                        }}
                        className="w-[320px] p-2 space-y-2"
                      >
                        <div className="flex items-center justify-between text-[11px] font-medium text-[#2B4C7E]">
                          <span>{tx(pendingInputAction.label)}</span>
                          <span className="font-mono-code text-[10px] text-[#6B6862]">
                            p.{activeCrop.page}
                          </span>
                        </div>
                        <input
                          autoFocus
                          value={actionInputText}
                          onChange={(e) => setActionInputText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              setPendingInputAction(null);
                              setActionInputText("");
                            }
                          }}
                          placeholder={tx(pendingInputAction.inputPlaceholder || "")}
                          className="w-full px-2.5 py-1.5 rounded border border-[#D6D3CC] bg-white text-[12px] text-[#1A1A1A] outline-none focus:border-[#2B4C7E]"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setPendingInputAction(null);
                              setActionInputText("");
                            }}
                            className="px-2 py-1 rounded border border-[#E7E5E0] bg-white text-[11px] text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
                          >
                            {t("pdf.actionCancel")}
                          </button>
                          <button
                            type="submit"
                            disabled={!actionInputText.trim()}
                            className="px-2.5 py-1 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] disabled:opacity-50 cursor-pointer"
                          >
                            {t("pdf.actionSave")}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {/* Minimal Floating Bottom Pill matching Stitch screens (desktop & Stitch 05 mobile) */}
      {pages.length > 0 && (
        <div
          className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-10 ${
            isMobile ? "bottom-2.5 max-w-[calc(100vw-20px)]" : "bottom-3.5"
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
                  if (pages[0]) {
                    const fit = computeFitWidthZoom(pages[0].widthPt);
                    if (fit !== null) setZoom(fit);
                  }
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
                      cur === "region"
                        ? "paragraph"
                        : cur === "paragraph"
                          ? "highlight"
                          : "region",
                    )
                  }
                  className="text-[#2B4C7E] font-semibold cursor-pointer active:opacity-75"
                >
                  {readerTool === "region"
                    ? t("mobile.regionSelect")
                    : readerTool === "highlight"
                      ? t("pdf.tool.highlight")
                      : t("pdf.tool.paragraph")}
                </button>
              )}
            </div>
          ) : (
          <div className="pointer-events-auto inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/95 backdrop-blur border border-[#D6D3CC] shadow-xs text-[11.5px] text-[#1A1A1A]">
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
                onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))}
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
                onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.1).toFixed(2)))}
                className="p-0.5 rounded hover:bg-[#F3F1EC] text-[#6B6862] cursor-pointer"
                title={t("pdf.zoomIn")}
              >
                <Plus className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (pages[0]) {
                    const fit = computeFitWidthZoom(pages[0].widthPt);
                    if (fit !== null) setZoom(fit);
                  }
                }}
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
                <button
                  type="button"
                  title={t("pdf.tool.regionTitle")}
                  onClick={() => setReaderTool("region")}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium cursor-pointer ${
                    readerTool === "region"
                      ? "bg-[#EEF3F9] text-[#2B4C7E]"
                      : "text-[#6B6862] hover:text-[#1A1A1A]"
                  }`}
                >
                  <Scan className="w-3 h-3" />
                  {t("pdf.tool.region")}
                </button>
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
    </section>
  );
}
