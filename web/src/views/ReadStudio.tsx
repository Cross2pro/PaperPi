import { useCallback, useEffect, useRef, useState } from "react";
import { Bookmark, FileText, Loader2, MessageSquare, Plus, Upload, X } from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { useLayout } from "../layout/LayoutContext";
import { useNetwork } from "../network/NetworkContext";
import type {
  AnnotationColor,
  ChatContextRef,
  LibraryPaper,
  PaperAnnotation,
  PaperAnnotationPatch,
  PdfAskPiPayload,
  PiLoginRequest,
  PiStatus,
  QueuedPiAsk,
  ReaderActionContribution,
  ReaderAnnotationActionContribution,
  ReaderSidePanelContribution,
  SemanticElement,
  SkillItem,
} from "../types";
import { PdfViewer } from "../components/PdfViewer";
import { PiAgentPanel } from "../components/PiAgentPanel";
import { ReaderCommentsPanel } from "../components/ReaderCommentsPanel";
import {
  SidePanelIframe,
  type SidePanelPaperContext,
} from "../components/SidePanelIframe";
import { SplitHandle, usePaneSize } from "../components/SplitHandle";
import {
  getAnnotationBounds,
  getAnnotationColorStyle,
  hasUserComment,
  sortAnnotations,
} from "../utils/annotationStyles";
import type { PtRect } from "../utils/pdfTextLayout";

async function fetchAnnotationAssetAsDataUrl(
  imageAsset: string,
): Promise<string | undefined> {
  if (!imageAsset) return undefined;
  try {
    const res = await fetch(
      `/api/p/literature-hub/annotation-assets/${encodeURIComponent(imageAsset)}`,
    );
    if (!res.ok) return undefined;
    const blob = await res.blob();
    return await new Promise<string | undefined>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () =>
        resolve(typeof reader.result === "string" ? reader.result : undefined);
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(blob);
    });
  } catch {
    return undefined;
  }
}

interface ReadStudioProps {
  skills: SkillItem[];
  commands: Array<{ pluginId: string; name: string; description: string; usage?: string }>;
  piStatus: PiStatus | null;
  readerActions: ReaderActionContribution[];
  annotationActions?: Array<ReaderAnnotationActionContribution & { pluginId: string }>;
  sidePanels?: Array<ReaderSidePanelContribution & { pluginId: string }>;
  initialPaperId?: string | null;
  mobileLibraryOpenTrigger?: number;
  onActivePaperTitleChange?: (title: string | null) => void;
  onOpenModelsSettings: () => void;
  onOpenLoginModal?: (opts?: PiLoginRequest) => void;
  onRefreshWorkspace: () => Promise<void>;
  onInsertIntoWriteFile?: (opts: {
    file: string;
    snippet: string;
    navigateToWrite?: boolean;
  }) => Promise<void>;
  onNavigateMode?: (opts: {
    mode: string;
    paperId?: string;
    file?: string;
  }) => void;
}

export function ReadStudio({
  skills,
  commands,
  piStatus,
  readerActions,
  annotationActions = [],
  sidePanels = [],
  initialPaperId,
  mobileLibraryOpenTrigger = 0,
  onActivePaperTitleChange,
  onOpenModelsSettings,
  onOpenLoginModal,
  onRefreshWorkspace,
  onInsertIntoWriteFile,
  onNavigateMode,
}: ReadStudioProps) {
  const { t, tx } = useI18n();
  const { isMobile } = useLayout();
  const [mobileTab, setMobileTab] = useState<"paper" | "chat">("paper");
  const [mobileLibraryOpen, setMobileLibraryOpen] = useState(false);
  const lastLibraryTriggerRef = useRef<number>(mobileLibraryOpenTrigger);
  const [papers, setPapers] = useState<LibraryPaper[]>([]);
  const [activePaperId, setActivePaperId] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<PaperAnnotation[]>([]);
  const [arxivInput, setArxivInput] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<string>("pi");
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  const [hoveredAnnotationId, setHoveredAnnotationId] = useState<string | null>(null);
  const [currentReaderPage, setCurrentReaderPage] = useState<number>(1);
  const [actionToast, setActionToast] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [scrollToPage, setScrollToPage] = useState<{
    page: number;
    nonce: number;
  } | null>(null);
  const [scrollToAnnotation, setScrollToAnnotation] = useState<{
    annotationId: string;
    page: number;
    yPt?: number;
    nonce: number;
    openPopover?: boolean;
  } | null>(null);
  const activePaperIdRef = useRef<string | null>(null);
  const pdfCaptureRef = useRef<
    ((page: number, rect: PtRect) => Promise<string | undefined>) | null
  >(null);
  const [queuedAsk, setQueuedAsk] = useState<QueuedPiAsk | null>(null);
  const [pendingSelectionForPanel, setPendingSelectionForPanel] = useState<{
    panelId: string;
    nonce: number;
    payload: Record<string, unknown>;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [leftWidth, deltaLeftWidth, resetLeftWidth] = usePaneSize(
    "paperpi.pane.read.left",
    240,
    175,
    420,
  );
  const [piWidth, deltaPiWidth, resetPiWidth] = usePaneSize(
    "paperpi.pane.read.pi",
    375,
    260,
    640,
  );

  useEffect(() => {
    if (
      rightTab !== "pi" &&
      rightTab !== "comments" &&
      !sidePanels.some((p) => p.id === rightTab)
    ) {
      setRightTab("pi");
    }
  }, [rightTab, sidePanels]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = useCallback((ok: boolean, text: string) => {
    setActionToast({ ok, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setActionToast(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  const loadPapers = async (selectId?: string) => {
    try {
      const res = await api.getLibraryPapers();
      const pdfPapers = res.papers.filter((p) => p.hasPdf);
      setPapers(pdfPapers);
      if (selectId) {
        const matched = pdfPapers.find(
          (p) => p.id === selectId || p.filename === selectId || p.relPath === selectId,
        );
        if (matched) setActivePaperId(matched.id);
      } else if (initialPaperId) {
        const matched = pdfPapers.find(
          (p) =>
            p.id === initialPaperId ||
            p.filename === initialPaperId ||
            p.relPath === initialPaperId,
        );
        if (matched) setActivePaperId(matched.id);
        else if (pdfPapers[0]) setActivePaperId(pdfPapers[0].id);
      } else if (!activePaperId && pdfPapers[0]) {
        setActivePaperId(pdfPapers[0].id);
      }
    } catch {
      // library plugin might be disabled
    }
  };

  useEffect(() => {
    void loadPapers(initialPaperId || undefined);
  }, [initialPaperId]);

  useEffect(() => {
    activePaperIdRef.current = activePaperId;
    setActiveAnnotationId(null);
    setHoveredAnnotationId(null);
    setCurrentReaderPage(1);
    setScrollToAnnotation(null);
    if (!activePaperId) {
      setAnnotations([]);
      return;
    }
    void api
      .getAnnotations(activePaperId)
      .then((res) => setAnnotations(res.annotations))
      .catch(() => setAnnotations([]));
  }, [activePaperId]);

  const { subscribeSse } = useNetwork();
  useEffect(() => {
    return subscribeSse((raw) => {
      const msg = raw as {
        type?: string;
        payload?: {
          paperId?: string;
          annotation?: PaperAnnotation;
          annotationId?: string;
        };
      };
      const currentId = activePaperIdRef.current;
      if (!currentId) {
        return;
      }
      if (
        msg.type === "reader:annotations:reloaded" &&
        (!msg.payload?.paperId || msg.payload.paperId === currentId)
      ) {
        void api
          .getAnnotations(currentId)
          .then((res) => setAnnotations(res.annotations))
          .catch(() => {});
        void loadPapers(currentId);
        return;
      }
      if (!msg.payload || msg.payload.paperId !== currentId) {
        return;
      }
      if (msg.type === "reader:annotation:created" && msg.payload.annotation) {
        const created = msg.payload.annotation;
        setAnnotations((prev) =>
          prev.some((a) => a.id === created.id) ? prev : [...prev, created],
        );
        void loadPapers(currentId);
      } else if (msg.type === "reader:annotation:updated" && msg.payload.annotation) {
        const updated = msg.payload.annotation;
        setAnnotations((prev) =>
          prev.map((a) => (a.id === updated.id ? updated : a)),
        );
      } else if (msg.type === "reader:annotation:deleted" && msg.payload.annotationId) {
        const delId = msg.payload.annotationId;
        setAnnotations((prev) => prev.filter((a) => a.id !== delId));
        setActiveAnnotationId((prev) => (prev === delId ? null : prev));
        void loadPapers(currentId);
      }
    });
  }, [subscribeSse]);

  const activePaper = papers.find((p) => p.id === activePaperId) || null;
  const activePanel =
    rightTab !== "pi" && rightTab !== "comments"
      ? sidePanels.find((p) => p.id === rightTab) || null
      : null;

  const handleUpdateAnnotation = useCallback(
    async (annId: string, patch: PaperAnnotationPatch) => {
      if (!activePaper) return;
      try {
        const res = await api.updateAnnotation(activePaper.id, annId, patch);
        setAnnotations((prev) =>
          prev.map((a) => (a.id === res.annotation.id ? res.annotation : a)),
        );
      } catch (err) {
        showToast(
          false,
          t("read.actionFailed", {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
    [activePaper, showToast, t],
  );

  const handleAddAnnotationReply = useCallback(
    async (annId: string, body: string) => {
      if (!activePaper) return;
      try {
        const res = await api.addAnnotationReply(activePaper.id, annId, body);
        setAnnotations((prev) =>
          prev.map((a) => (a.id === res.annotation.id ? res.annotation : a)),
        );
      } catch (err) {
        showToast(
          false,
          t("read.actionFailed", {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
    [activePaper, showToast, t],
  );

  const handleDeleteAnnotationReply = useCallback(
    async (annId: string, replyId: string) => {
      if (!activePaper) return;
      try {
        const res = await api.deleteAnnotationReply(
          activePaper.id,
          annId,
          replyId,
        );
        setAnnotations((prev) =>
          prev.map((a) => (a.id === res.annotation.id ? res.annotation : a)),
        );
      } catch (err) {
        showToast(
          false,
          t("read.actionFailed", {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
    [activePaper, showToast, t],
  );

  const handleDeleteAnnotation = useCallback(
    async (annId: string) => {
      if (!activePaper) return;
      await api.deleteAnnotation(activePaper.id, annId);
      setAnnotations((prev) => prev.filter((a) => a.id !== annId));
      setActiveAnnotationId((prev) => (prev === annId ? null : prev));
      void loadPapers(activePaper.id);
    },
    [activePaper],
  );

  const handleCreatePageComment = useCallback(
    async (opts: {
      page: number;
      note: string;
      color: AnnotationColor;
      tag?: string;
    }) => {
      if (!activePaper) return;
      const res = await api.createAnnotation(activePaper.id, {
        page: opts.page,
        kind: "pin",
        rects: [],
        note: opts.note,
        color: opts.color,
        tag: opts.tag,
      });
      setAnnotations((prev) =>
        prev.some((a) => a.id === res.annotation.id)
          ? prev
          : [...prev, res.annotation],
      );
      setActiveAnnotationId(res.annotation.id);
      void loadPapers(activePaper.id);
    },
    [activePaper],
  );

  const handleAskPiWithContext = useCallback(
    async (opts: PdfAskPiPayload) => {
      setRightTab("pi");
      if (isMobile) setMobileTab("chat");

      const isRegion = opts.reference.kind === "region";
      let imageBase64 = isRegion ? opts.reference.imageBase64 : undefined;
      if (!imageBase64 && isRegion && opts.imageAsset) {
        imageBase64 = await fetchAnnotationAssetAsDataUrl(opts.imageAsset);
      }

      const { imageBase64: _droppedImage, ...baseReference } = opts.reference;
      const ref: ChatContextRef = {
        ...baseReference,
        id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        ...(isRegion && imageBase64 ? { imageBase64 } : {}),
        ...(activePaper
          ? {
              paperId: opts.reference.paperId ?? activePaper.id,
              paperTitle: opts.reference.paperTitle ?? activePaper.title,
              bibtexKey: opts.reference.bibtexKey ?? activePaper.bibtexKey,
            }
          : {}),
      };

      setQueuedAsk({
        nonce: Date.now() + Math.random(),
        prompt: opts.prompt?.trim() ? opts.prompt : undefined,
        references: [ref],
      });
    },
    [activePaper, isMobile],
  );

  const handleAskPiForAnnotation = useCallback(
    async (ann: PaperAnnotation) => {
      const isRegion = ann.kind === "region";
      let imageBase64: string | undefined;
      if (isRegion) {
        const bounds = getAnnotationBounds(ann);
        imageBase64 = bounds
          ? await pdfCaptureRef.current?.(ann.page, bounds)
          : undefined;
        if (!imageBase64 && ann.imageAsset) {
          imageBase64 = await fetchAnnotationAssetAsDataUrl(ann.imageAsset);
        }
      }
      await handleAskPiWithContext({
        reference: {
          kind: isRegion ? "region" : "annotation",
          label: ann.anchorLabel
            ? `p.${ann.page} · ${ann.anchorLabel}`
            : `p.${ann.page}`,
          location: `p.${ann.page}`,
          page: ann.page,
          annotationId: ann.id,
          text: ann.text?.trim() || undefined,
          note: hasUserComment(ann) ? ann.note?.trim() : undefined,
          ...(isRegion && imageBase64 ? { imageBase64 } : {}),
        },
        ...(isRegion && ann.imageAsset ? { imageAsset: ann.imageAsset } : {}),
      });
    },
    [handleAskPiWithContext],
  );

  const dispatchRouteOrPanelAction = async (opts: {
    kind: "route" | "panel";
    route?: string;
    panelId?: string;
    payload: Record<string, unknown>;
  }) => {
    if (opts.kind === "panel" && opts.panelId) {
      setRightTab(opts.panelId);
      if (isMobile) setMobileTab("chat");
      setPendingSelectionForPanel({
        panelId: opts.panelId,
        nonce: Date.now(),
        payload: opts.payload,
      });
      return;
    }
    if (opts.kind === "route" && opts.route) {
      try {
        const res = await api.callPluginRoute<{
          ok?: boolean;
          openPanelId?: string;
        }>(opts.route, "POST", opts.payload);
        if (res?.openPanelId && sidePanels.some((p) => p.id === res.openPanelId)) {
          setRightTab(res.openPanelId);
          if (isMobile) setMobileTab("chat");
        }
        showToast(true, t("read.actionSaved"));
      } catch (err) {
        showToast(
          false,
          t("read.actionFailed", {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  };

  const handleArxivSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = arxivInput.trim();
    if (!raw || importing) return;
    setImporting(true);
    setImportError(null);
    try {
      const res = await api.importArxiv(raw);
      setArxivInput("");
      setPapers(res.papers);
      setActivePaperId(res.paper.id);
      await onRefreshWorkspace();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportError(null);
    try {
      const res = await api.uploadLibraryPdf(file);
      const pdfPapers = res.papers.filter((p) => p.hasPdf);
      setPapers(pdfPapers);
      setActivePaperId(res.paper.id);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
      e.target.value = "";
    }
  };

  const manuscriptPapers = papers.filter((p) => p.source === "manuscript");
  const libraryPapers = papers.filter((p) => p.source !== "manuscript");

  useEffect(() => {
    onActivePaperTitleChange?.(activePaper?.title ?? null);
    return () => {
      onActivePaperTitleChange?.(null);
    };
  }, [activePaper?.title, onActivePaperTitleChange]);

  useEffect(() => {
    if (
      mobileLibraryOpenTrigger > 0 &&
      mobileLibraryOpenTrigger !== lastLibraryTriggerRef.current
    ) {
      lastLibraryTriggerRef.current = mobileLibraryOpenTrigger;
      setMobileLibraryOpen(true);
    }
  }, [mobileLibraryOpenTrigger]);

  const renderPaperButton = (paper: LibraryPaper) => {
    const isActive = paper.id === activePaperId;
    return (
      <button
        key={paper.id}
        type="button"
        onClick={() => {
          setActivePaperId(paper.id);
          if (isMobile) setMobileLibraryOpen(false);
        }}
        className={`w-full text-left px-2.5 py-2 rounded-md transition-colors cursor-pointer ${
          isActive
            ? "bg-white border border-[#E7E5E0] shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
            : "hover:bg-[#E8E5DE]"
        }`}
      >
        <div className="text-[12px] font-medium text-[#1A1A1A] leading-snug line-clamp-2">
          {paper.title}
        </div>
        <div className="mt-1 flex items-center justify-between gap-1 text-[10.5px] text-[#6B6862]">
          <span className="truncate">
            {paper.year || paper.authors}
          </span>
          {paper.highlightCount > 0 && (
            <span className="px-1.5 py-0.2 rounded bg-[#EEF3F9] text-[#2B4C7E] font-medium shrink-0">
              {t("read.notesCount", { count: paper.highlightCount })}
            </span>
          )}
        </div>
      </button>
    );
  };

  const readerPdfUrl =
    activePaper && activePaper.hasPdf !== false
      ? `/api/p/literature-hub/papers/${encodeURIComponent(activePaper.id)}/pdf`
      : null;

  // Manuscript PDFs have LaTeX source in the workspace: prefer source-backed elements
  // (exact kinds and line ranges) over PDF-only inference. The server only returns
  // them when the PDF is byte-identical to the SyncTeX build.
  const [sourceElements, setSourceElements] = useState<SemanticElement[]>([]);
  const manuscriptPdfRel =
    activePaper?.source === "manuscript" && activePaper.hasPdf !== false
      ? activePaper.relPath ?? null
      : null;
  useEffect(() => {
    setSourceElements([]);
    if (!manuscriptPdfRel) return;
    let cancelled = false;
    void api
      .getSyncTexElementsForPdf(manuscriptPdfRel)
      .then((res) => {
        if (!cancelled && res.matched && res.map) {
          setSourceElements(res.map.elements || []);
        }
      })
      .catch(() => {
        /* no source-backed elements: keep PDF-only inference */
      });
    return () => {
      cancelled = true;
    };
  }, [manuscriptPdfRel]);

  const paperContextForPanel: SidePanelPaperContext | null = activePaper
    ? {
        id: activePaper.id,
        title: activePaper.title,
        authors: activePaper.authors,
        year: activePaper.year,
        bibtexKey: activePaper.bibtexKey,
        filename: activePaper.filename,
      }
    : null;

  const handleCreateAnnotation = useCallback(
    async (
      ann: Omit<PaperAnnotation, "id" | "paperId" | "createdAt">,
    ): Promise<PaperAnnotation | undefined> => {
      if (!activePaper) return undefined;
      try {
        const res = await api.createAnnotation(activePaper.id, ann);
        setAnnotations((prev) =>
          prev.some((a) => a.id === res.annotation.id)
            ? prev
            : [...prev, res.annotation],
        );
        setActiveAnnotationId(res.annotation.id);
        void loadPapers(activePaper.id);
        return res.annotation;
      } catch (err) {
        showToast(
          false,
          t("read.actionFailed", {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        throw err;
      }
    },
    [activePaper, showToast, t],
  );

  const handleAnnotationAction = useCallback(
    ({
      action,
      annotation,
    }: {
      action: { kind: "route" | "panel"; route?: string; panelId?: string };
      annotation: PaperAnnotation;
    }) => {
      void (async () => {
        let imageBase64: string | undefined;
        if (action.kind === "panel") {
          if (action.panelId) {
            setRightTab(action.panelId);
            if (isMobile) setMobileTab("chat");
          }
          if (annotation.kind === "region") {
            if (annotation.imageAsset) {
              imageBase64 = await fetchAnnotationAssetAsDataUrl(
                annotation.imageAsset,
              );
            }
            if (!imageBase64) {
              const bounds = getAnnotationBounds(annotation);
              if (bounds) {
                imageBase64 = await pdfCaptureRef.current?.(
                  annotation.page,
                  bounds,
                );
              }
            }
          }
        }
        await dispatchRouteOrPanelAction({
          kind: action.kind,
          route: action.route,
          panelId: action.panelId,
          payload: {
            paperId: activePaper?.id ?? null,
            paperTitle: activePaper?.title ?? "",
            bibtexKey: activePaper?.bibtexKey ?? "",
            annotation,
            ...(imageBase64 ? { imageBase64 } : {}),
          },
        });
      })();
    },
    [activePaper, dispatchRouteOrPanelAction, isMobile],
  );

  const handleRegionAction = useCallback(
    ({
      action,
      page,
      rect,
      imageBase64,
      label,
      text,
      inputText,
    }: {
      action: ReaderActionContribution;
      page: number;
      rect: { x: number; y: number; width: number; height: number };
      imageBase64: string;
      label: string;
      text?: string;
      inputText?: string;
    }) => {
      if (action.kind === "ask-pi") {
        void handleAskPiWithContext({
          prompt: action.promptTemplate || undefined,
          reference: {
            kind: text?.trim() ? "selection" : "page",
            label,
            location: `p.${page}`,
            page,
            text: text?.trim() || undefined,
          },
        });
        return;
      }
      void dispatchRouteOrPanelAction({
        kind: action.kind,
        route: action.route,
        panelId: action.panelId,
        payload: {
          paperId: activePaper?.id ?? null,
          paperTitle: activePaper?.title ?? "",
          bibtexKey: activePaper?.bibtexKey ?? "",
          page,
          rect,
          imageBase64: action.includeImage === false ? "" : imageBase64,
          label,
          text: text ?? "",
          content: inputText ?? "",
        },
      });
    },
    [activePaper, dispatchRouteOrPanelAction, handleAskPiWithContext],
  );

  const handleAskPiWithContextUnified = useCallback(
    (opts: PdfAskPiPayload) => {
      void handleAskPiWithContext(opts);
    },
    [handleAskPiWithContext],
  );

  const handleSelectAnnotation = useCallback(
    (ann: PaperAnnotation, openPopover = true) => {
      setActiveAnnotationId(ann.id);
      if (isMobile) {
        setMobileLibraryOpen(false);
        setMobileTab("paper");
      }
      setScrollToAnnotation({
        annotationId: ann.id,
        page: ann.page,
        yPt: ann.rects[0]?.y,
        nonce: Date.now(),
        openPopover,
      });
    },
    [isMobile],
  );

  const handleJumpPage = useCallback(
    (page: number, targetPaperId?: string) => {
      if (targetPaperId && targetPaperId !== activePaperId) {
        const matched = papers.find((p) => p.id === targetPaperId);
        if (matched) setActivePaperId(matched.id);
      }
      if (isMobile) setMobileTab("paper");
      setScrollToPage({ page, nonce: Date.now() });
    },
    [activePaperId, isMobile, papers],
  );

  const handleInsertIntoFileFromPi = useCallback(
    async (targetFile: string, snippet: string) => {
      const existing = await api.getFile(targetFile).catch(() => ({ content: "" }));
      const next = existing.content.trimEnd()
        ? `${existing.content.trimEnd()}\n\n${snippet}\n`
        : `${snippet}\n`;
      await api.saveFile(targetFile, next);
      await onRefreshWorkspace();
    },
    [onRefreshWorkspace],
  );

  const handleAskPiFromComments = useCallback(
    (ann: PaperAnnotation) => {
      void handleAskPiForAnnotation(ann);
    },
    [handleAskPiForAnnotation],
  );

  const handleNavigateReference = useCallback(
    (ref: ChatContextRef) => {
      if (ref.annotationId) {
        const matched = annotations.find((a) => a.id === ref.annotationId);
        if (matched) {
          handleSelectAnnotation(matched, true);
          return;
        }
      }
      if (typeof ref.page === "number") {
        handleJumpPage(ref.page, ref.paperId);
      }
    },
    [annotations, handleJumpPage, handleSelectAnnotation],
  );

  const piActiveContextLabel = activePaper
    ? `@${(activePaper.filename ?? activePaper.bibtexKey ?? activePaper.id).slice(0, 18)}`
    : undefined;

  if (isMobile) {
    return (
      <div className="flex-1 flex flex-col min-h-0 w-full overflow-hidden bg-[#F9F8F6] relative">
        {/* Stitch 05 Mobile Segmented Control: Paper | Pi Chat */}
        <div className="px-3 py-2 bg-[#F9F8F6] shrink-0">
          <div className="grid grid-cols-2 p-0.5 rounded-lg bg-[#F3F1EC] border border-[#E7E5E0] max-w-sm mx-auto">
            <button
              type="button"
              onClick={() => setMobileTab("paper")}
              className={`py-1.5 text-[12px] rounded-md transition-all cursor-pointer ${
                mobileTab === "paper"
                  ? "bg-white text-[#1A1A1A] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
                  : "text-[#6B6862] font-medium hover:text-[#1A1A1A]"
              }`}
            >
              {t("mobile.tab.paper")}
            </button>
            <button
              type="button"
              onClick={() => setMobileTab("chat")}
              className={`py-1.5 text-[12px] rounded-md transition-all cursor-pointer ${
                mobileTab === "chat"
                  ? "bg-white text-[#1A1A1A] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
                  : "text-[#6B6862] font-medium hover:text-[#1A1A1A]"
              }`}
            >
              {t("mobile.tab.piChat")}
            </button>
          </div>
        </div>

        {/* Toast Feedback matching Stitch 05 */}
        {actionToast && (
          <div
            className={`absolute top-12 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1 rounded-full border text-[11.5px] font-medium shadow-sm ${
              actionToast.ok
                ? "bg-[#ECFDF3] border-[#BBF7D0] text-[#166534]"
                : "bg-[#FDECEC] border-[#F5C2C0] text-[#B42318]"
            }`}
          >
            {actionToast.text}
          </div>
        )}

        {/* Mobile Sub-view 1: Paper PDF Reader */}
        <div
          className={
            mobileTab === "paper"
              ? "relative flex-1 min-h-0 flex flex-col overflow-hidden"
              : "hidden"
          }
        >
          <PdfViewer
            mode="reader"
            pdfUrl={readerPdfUrl}
            sourceElements={sourceElements}
            emptyLabel={t("read.pdfEmpty")}
            annotations={annotations}
            activeAnnotationId={activeAnnotationId}
            hoveredAnnotationId={hoveredAnnotationId}
            scrollToPage={scrollToPage}
            scrollToAnnotation={scrollToAnnotation}
            readerActions={readerActions}
            annotationActions={annotationActions}
            onCurrentPageChange={setCurrentReaderPage}
            onSelectAnnotation={setActiveAnnotationId}
            onHoverAnnotation={setHoveredAnnotationId}
            onCreateAnnotation={handleCreateAnnotation}
            onUpdateAnnotation={handleUpdateAnnotation}
            onAddAnnotationReply={handleAddAnnotationReply}
            onDeleteAnnotationReply={handleDeleteAnnotationReply}
            onDeleteAnnotation={handleDeleteAnnotation}
            onAskPiWithContext={handleAskPiWithContextUnified}
            captureSnapshotRef={pdfCaptureRef}
            onAnnotationAction={handleAnnotationAction}
            onRegionAction={handleRegionAction}
          />
        </div>

        {/* Mobile Sub-view 2: Pi Chat + Comments + Contributed Side Panels */}
        <div
          className={
            mobileTab === "chat"
              ? "flex-1 min-h-0 flex flex-col bg-white overflow-hidden"
              : "hidden"
          }
        >
          <div className="h-9 px-3 border-b border-[#E7E5E0] bg-[#FAF9F7] flex items-center gap-1.5 shrink-0 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => setRightTab("pi")}
              className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                rightTab === "pi"
                  ? "bg-[#2B4C7E] text-white"
                  : "bg-[#F3F1EC] text-[#6B6862] hover:text-[#1A1A1A]"
              }`}
            >
              {t("app.piButton")}
            </button>
            <button
              type="button"
              onClick={() => setRightTab("comments")}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                rightTab === "comments"
                  ? "bg-[#2B4C7E] text-white"
                  : "bg-[#F3F1EC] text-[#6B6862] hover:text-[#1A1A1A]"
              }`}
            >
              <span>{t("read.tab.comments")}</span>
              {annotations.length > 0 && (
                <span className="px-1 rounded-full bg-white/80 text-[#2B4C7E] font-mono-code text-[10px]">
                  {annotations.filter((a) => !a.resolved).length || annotations.length}
                </span>
              )}
            </button>
            {sidePanels.map((panel) => {
              const active = rightTab === panel.id;
              return (
                <button
                  key={`mob-${panel.pluginId}:${panel.id}`}
                  type="button"
                  onClick={() => setRightTab(panel.id)}
                  className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                    active
                      ? "bg-[#2B4C7E] text-white"
                      : "bg-[#F3F1EC] text-[#6B6862] hover:text-[#1A1A1A]"
                  }`}
                >
                  {tx(panel.label)}
                </button>
              );
            })}
          </div>

          <div
            className={
              rightTab === "pi" ? "flex-1 min-h-0 flex flex-col" : "hidden"
            }
          >
            <PiAgentPanel
              mode="read"
              skills={skills}
              commands={commands}
              piStatus={piStatus}
              activeContextLabel={piActiveContextLabel}
              activeContextFiles={["references.bib", "sections/02-related.tex"]}
              activeTexFile="sections/02-related.tex"
              queuedAsk={queuedAsk}
              onQueuedAskConsumed={() => setQueuedAsk(null)}
              onNavigateReference={handleNavigateReference}
              onInsertIntoFile={handleInsertIntoFileFromPi}
              onOpenModelsSettings={onOpenModelsSettings}
              onOpenLoginModal={onOpenLoginModal}
              onWorkspaceMutated={() => {
                void onRefreshWorkspace();
              }}
            />
          </div>

          {rightTab === "comments" && (
            <div className="flex-1 min-h-0 flex flex-col">
              <ReaderCommentsPanel
                paperTitle={activePaper?.title || ""}
                currentPage={currentReaderPage}
                annotations={annotations}
                activeAnnotationId={activeAnnotationId}
                hoveredAnnotationId={hoveredAnnotationId}
                annotationActions={annotationActions}
                onSelectAnnotation={(ann, openPopover) =>
                  handleSelectAnnotation(ann, openPopover ?? true)
                }
                onHoverAnnotation={setHoveredAnnotationId}
                onCreatePageComment={handleCreatePageComment}
                onCreateAnnotation={handleCreateAnnotation}
                onUpdateAnnotation={handleUpdateAnnotation}
                onAddReply={handleAddAnnotationReply}
                onDeleteReply={handleDeleteAnnotationReply}
                onDeleteAnnotation={handleDeleteAnnotation}
                onAskPi={handleAskPiFromComments}
                onAnnotationAction={(action, annotation) =>
                  handleAnnotationAction({ action, annotation })
                }
                onCopiedMarkdown={() => showToast(true, t("read.comments.exportedMd"))}
              />
            </div>
          )}

          {activePanel && (
            <div className="flex-1 min-h-0 flex flex-col">
              <SidePanelIframe
                panel={activePanel}
                paper={paperContextForPanel}
                pendingSelection={pendingSelectionForPanel}
                onJumpPage={handleJumpPage}
                onInsertTex={onInsertIntoWriteFile}
                onNavigateMode={onNavigateMode}
                onRefreshWorkspace={onRefreshWorkspace}
                onOpenModelsSettings={onOpenModelsSettings}
              />
            </div>
          )}
        </div>

        {/* Stitch 05 Slide-Over Library Drawer */}
        {mobileLibraryOpen && (
          <div className="fixed inset-0 z-50 flex">
            <div
              className="absolute inset-0 bg-[#1A1A1A]/25 backdrop-blur-[1px]"
              onClick={() => setMobileLibraryOpen(false)}
            />
            <aside className="relative w-72 max-w-[84vw] h-full bg-[#F3F1EC] shadow-xl flex flex-col justify-between select-none overflow-hidden">
              <div className="flex flex-col min-h-0 flex-1">
                <div className="px-3.5 py-2.5 border-b border-[#E7E5E0] bg-[#F9F8F6] flex items-center justify-between">
                  <span className="text-[13.5px] font-semibold text-[#1A1A1A]">
                    {t("mobile.library")}
                  </span>
                  <button
                    type="button"
                    onClick={() => setMobileLibraryOpen(false)}
                    aria-label={t("mobile.close")}
                    className="p-1 rounded hover:bg-[#EAE7E0] text-[#6B6862] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Add PDF / arXiv ID */}
                <div className="p-2.5 border-b border-[#E7E5E0] space-y-1.5">
                  <form
                    onSubmit={(e) => void handleArxivSubmit(e)}
                    className="flex items-center gap-1.5 bg-white border border-[#E7E5E0] rounded px-2 py-1.5 focus-within:border-[#2B4C7E]"
                  >
                    {importing ? (
                      <Loader2 className="w-3.5 h-3.5 text-[#2B4C7E] animate-spin shrink-0" />
                    ) : (
                      <Plus className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
                    )}
                    <input
                      value={arxivInput}
                      onChange={(e) => setArxivInput(e.target.value)}
                      placeholder={t("read.arxivPlaceholder")}
                      className="w-full text-[11.5px] bg-transparent border-0 outline-none text-[#1A1A1A] placeholder:text-[#9A968E]"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      title={t("read.uploadTitle")}
                      className="text-[#6B6862] hover:text-[#1A1A1A] shrink-0 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="application/pdf,.pdf"
                      onChange={(e) => void handleFileUpload(e)}
                      className="hidden"
                    />
                  </form>
                  {importError && (
                    <div className="text-[11px] text-[#B42318] leading-snug px-0.5">
                      {importError}
                    </div>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-2">
                  {manuscriptPapers.length > 0 && (
                    <div className="space-y-1">
                      <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-[#2B4C7E]">
                        {t("read.manuscriptSection")}
                      </div>
                      {manuscriptPapers.map(renderPaperButton)}
                    </div>
                  )}
                  {libraryPapers.length > 0 && (
                    <div className="space-y-1">
                      {manuscriptPapers.length > 0 && (
                        <div className="px-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-[#6B6862]">
                          {t("read.referenceSection")}
                        </div>
                      )}
                      {libraryPapers.map(renderPaperButton)}
                    </div>
                  )}
                  {papers.length === 0 && (
                    <div className="px-2 py-6 text-center text-[11.5px] text-[#6B6862]">
                      <FileText className="w-5 h-5 mx-auto mb-1.5 opacity-50" />
                      {t("read.emptyBefore")}
                      <span className="font-mono-code">2307.08691</span>
                      {t("read.emptyAfter")}
                    </div>
                  )}
                </div>
              </div>

              {annotations.length > 0 && (
                <div className="border-t border-[#E7E5E0] p-2.5 max-h-44 overflow-y-auto bg-[#F9F8F6]/70">
                  <div className="flex items-center justify-between text-[11px] font-medium text-[#6B6862] mb-1.5">
                    <span className="inline-flex items-center gap-1.5">
                      <Bookmark className="w-3.5 h-3.5" />
                      {t("read.highlightsCount", { count: annotations.length })}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileLibraryOpen(false);
                        setRightTab("comments");
                        setMobileTab("chat");
                      }}
                      className="text-[10.5px] font-medium text-[#2B4C7E] cursor-pointer"
                    >
                      {t("read.comments.viewAll")}
                    </button>
                  </div>
                  <div className="space-y-1">
                    {sortAnnotations(annotations)
                      .slice(0, 6)
                      .map((ann) => {
                        const colorMeta = getAnnotationColorStyle(ann.color);
                        const previewText = hasUserComment(ann)
                          ? ann.note
                          : ann.text || ann.note || t("read.highlightFallback");
                        return (
                          <button
                            key={ann.id}
                            type="button"
                            onClick={() => handleSelectAnnotation(ann, true)}
                            className="w-full px-2 py-1 rounded text-[11px] text-[#1A1A1A] hover:bg-[#E8E5DE] flex items-center gap-1.5 cursor-pointer"
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: colorMeta.solid }}
                            />
                            <span className="truncate flex-1 text-left">
                              {previewText}
                            </span>
                            <span className="font-mono-code text-[10px] text-[#6B6862] shrink-0">
                              p.{ann.page}
                            </span>
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}
            </aside>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 flex min-h-0 w-full overflow-hidden">
      {/* 1. Left Resizable Reference Library Rail (#F3F1EC) */}
      <aside
        style={{ width: `${leftWidth}px` }}
        className="shrink-0 h-full flex flex-col justify-between bg-[#F3F1EC] border-r border-[#E7E5E0] select-none"
      >
        <div className="flex flex-col min-h-0 flex-1">
          {/* + Add PDF / arXiv ID */}
          <div className="p-2.5 border-b border-[#E7E5E0] space-y-1.5">
            <form
              onSubmit={(e) => void handleArxivSubmit(e)}
              className="flex items-center gap-1.5 bg-white border border-[#E7E5E0] rounded px-2 py-1.5 focus-within:border-[#2B4C7E]"
            >
              {importing ? (
                <Loader2 className="w-3.5 h-3.5 text-[#2B4C7E] animate-spin shrink-0" />
              ) : (
                <Plus className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
              )}
              <input
                value={arxivInput}
                onChange={(e) => setArxivInput(e.target.value)}
                placeholder={t("read.arxivPlaceholder")}
                className="w-full text-[11.5px] bg-transparent border-0 outline-none text-[#1A1A1A] placeholder:text-[#9A968E]"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={t("read.uploadTitle")}
                className="text-[#6B6862] hover:text-[#1A1A1A] shrink-0 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => void handleFileUpload(e)}
                className="hidden"
              />
            </form>
            {importError && (
              <div className="text-[11px] text-[#B42318] leading-snug px-0.5">
                {importError}
              </div>
            )}
          </div>

          <div className="px-3 pt-2.5 pb-1 text-[10.5px] font-semibold tracking-wider uppercase text-[#6B6862]">
            {t("read.libraryCount", { count: papers.length })}
          </div>

          <div className="flex-1 overflow-y-auto px-2 py-1 space-y-2">
            {manuscriptPapers.length > 0 && (
              <div className="space-y-1">
                <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-[#2B4C7E]">
                  {t("read.manuscriptSection")}
                </div>
                {manuscriptPapers.map(renderPaperButton)}
              </div>
            )}

            {libraryPapers.length > 0 && (
              <div className="space-y-1">
                {manuscriptPapers.length > 0 && (
                  <div className="px-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-[#6B6862]">
                    {t("read.referenceSection")}
                  </div>
                )}
                {libraryPapers.map(renderPaperButton)}
              </div>
            )}

            {papers.length === 0 && (
              <div className="px-2 py-6 text-center text-[11.5px] text-[#6B6862] leading-relaxed">
                <FileText className="w-5 h-5 mx-auto mb-1.5 opacity-50" />
                {t("read.emptyBefore")}
                <span className="font-mono-code">2307.08691</span>
                {t("read.emptyAfter")}
              </div>
            )}
          </div>
        </div>

        {/* Quiet Bottom Annotations & Comments */}
        <div className="border-t border-[#E7E5E0] p-2.5 max-h-48 overflow-y-auto">
          <div className="flex items-center justify-between gap-1.5 text-[11px] font-medium text-[#6B6862] mb-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <Bookmark className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {t("read.highlightsCount", { count: annotations.length })}
              </span>
            </div>
            {annotations.length > 0 && (
              <button
                type="button"
                onClick={() => setRightTab("comments")}
                className="text-[10.5px] font-medium text-[#2B4C7E] hover:underline shrink-0 cursor-pointer"
              >
                {t("read.comments.viewAll")}
              </button>
            )}
          </div>
          <div className="space-y-1">
            {sortAnnotations(annotations).map((ann) => {
              const colorMeta = getAnnotationColorStyle(ann.color);
              const commented = hasUserComment(ann);
              const replyCount = ann.replies?.length || 0;
              const previewText = commented
                ? ann.note
                : ann.text || ann.note || t("read.highlightFallback");
              const isSelected = ann.id === activeAnnotationId;
              return (
                <div
                  key={ann.id}
                  onMouseEnter={() => setHoveredAnnotationId(ann.id)}
                  onMouseLeave={() => setHoveredAnnotationId(null)}
                  className={`group w-full px-2 py-1 rounded text-[11px] text-[#1A1A1A] flex items-center justify-between gap-1.5 ${
                    isSelected ? "bg-[#EEF3F9]" : "hover:bg-[#E8E5DE]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectAnnotation(ann, true)}
                    className="flex-1 min-w-0 text-left flex items-center justify-between gap-1.5 cursor-pointer"
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: colorMeta.solid }}
                    />
                    <span
                      className={`truncate flex-1 ${
                        ann.resolved ? "line-through text-[#8A867E]" : ""
                      }`}
                    >
                      {previewText}
                    </span>
                    {replyCount > 0 && (
                      <span className="inline-flex items-center gap-0.5 text-[9.5px] font-mono-code text-[#2B4C7E] shrink-0">
                        <MessageSquare className="w-2.5 h-2.5" />
                        {replyCount}
                      </span>
                    )}
                    <span className="font-mono-code text-[10px] text-[#6B6862] shrink-0">
                      p.{ann.page}
                    </span>
                  </button>
                  {annotationActions.length > 0 && (
                    <div className="hidden group-hover:flex items-center gap-1 shrink-0">
                      {annotationActions.map((act) => (
                        <button
                          key={`${act.pluginId}:${act.id}`}
                          type="button"
                          onClick={() =>
                            handleAnnotationAction({ action: act, annotation: ann })
                          }
                          title={tx(act.tooltip || act.label)}
                          className="px-1.5 py-0.5 rounded bg-white border border-[#D6D3CC] text-[10px] font-medium text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer"
                        >
                          {tx(act.label)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </aside>

      <SplitHandle
        direction="horizontal"
        onDelta={deltaLeftWidth}
        onReset={resetLeftWidth}
        title="Drag to resize library sidebar"
      />

      {/* 2. Center PDF Reader */}
      <div className="relative flex-1 min-w-[280px] h-full">
        {actionToast && (
          <div
            className={`absolute top-3 right-4 z-30 px-3 py-1 rounded-full border text-[11.5px] font-medium shadow-xs ${
              actionToast.ok
                ? "bg-[#ECFDF3] border-[#BBF7D0] text-[#166534]"
                : "bg-[#FDECEC] border-[#F5C2C0] text-[#B42318]"
            }`}
          >
            {actionToast.text}
          </div>
        )}
        <PdfViewer
          mode="reader"
          pdfUrl={readerPdfUrl}
          sourceElements={sourceElements}
          emptyLabel={t("read.pdfEmpty")}
          annotations={annotations}
          activeAnnotationId={activeAnnotationId}
          hoveredAnnotationId={hoveredAnnotationId}
          scrollToPage={scrollToPage}
          scrollToAnnotation={scrollToAnnotation}
          readerActions={readerActions}
          annotationActions={annotationActions}
          onCurrentPageChange={setCurrentReaderPage}
          onSelectAnnotation={setActiveAnnotationId}
          onHoverAnnotation={setHoveredAnnotationId}
          onCreateAnnotation={handleCreateAnnotation}
          onUpdateAnnotation={handleUpdateAnnotation}
          onAddAnnotationReply={handleAddAnnotationReply}
          onDeleteAnnotationReply={handleDeleteAnnotationReply}
          onDeleteAnnotation={handleDeleteAnnotation}
          onAskPiWithContext={handleAskPiWithContextUnified}
          captureSnapshotRef={pdfCaptureRef}
          onAnnotationAction={handleAnnotationAction}
          onRegionAction={handleRegionAction}
        />
      </div>

      {/* 3. Right Resizable Pi Agent & Contributed Side Panels */}
      <SplitHandle
        direction="horizontal"
        onDelta={(dx) => deltaPiWidth(-dx)}
        onReset={resetPiWidth}
        title="Drag to resize Pi panel"
      />
      <div
        style={{ width: `${piWidth}px` }}
        className="shrink-0 h-full flex flex-col min-h-0 bg-white border-l border-[#E7E5E0]"
      >
        <div className="h-8 px-2.5 border-b border-[#E7E5E0] bg-[#FAF9F7] flex items-center gap-1 shrink-0 overflow-x-auto">
          <button
            type="button"
            onClick={() => setRightTab("pi")}
            className={`px-2.5 py-1 rounded text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
              rightTab === "pi"
                ? "bg-white border border-[#E7E5E0] text-[#2B4C7E]"
                : "text-[#6B6862] hover:text-[#1A1A1A]"
            }`}
          >
            {t("app.piButton")}
          </button>
          <button
            type="button"
            onClick={() => setRightTab("comments")}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
              rightTab === "comments"
                ? "bg-white border border-[#E7E5E0] text-[#2B4C7E]"
                : "text-[#6B6862] hover:text-[#1A1A1A]"
            }`}
          >
            <span>{t("read.tab.comments")}</span>
            {annotations.length > 0 && (
              <span className="px-1 py-0.1 rounded-full bg-[#EEF3F9] text-[#2B4C7E] font-mono-code text-[10px]">
                {annotations.filter((a) => !a.resolved).length || annotations.length}
              </span>
            )}
          </button>
          {sidePanels.map((panel) => {
            const active = rightTab === panel.id;
            return (
              <button
                key={`${panel.pluginId}:${panel.id}`}
                type="button"
                onClick={() => setRightTab(panel.id)}
                title={panel.description ? tx(panel.description) : tx(panel.label)}
                className={`px-2.5 py-1 rounded text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                  active
                    ? "bg-white border border-[#E7E5E0] text-[#2B4C7E]"
                    : "text-[#6B6862] hover:text-[#1A1A1A]"
                }`}
              >
                {tx(panel.label)}
              </button>
            );
          })}
        </div>

        <div className={rightTab === "pi" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
          <PiAgentPanel
            mode="read"
            skills={skills}
            commands={commands}
            piStatus={piStatus}
            activeContextLabel={piActiveContextLabel}
            activeContextFiles={["references.bib", "sections/02-related.tex"]}
            activeTexFile="sections/02-related.tex"
            queuedAsk={queuedAsk}
            onQueuedAskConsumed={() => setQueuedAsk(null)}
            onNavigateReference={handleNavigateReference}
            onInsertIntoFile={handleInsertIntoFileFromPi}
            onOpenModelsSettings={onOpenModelsSettings}
            onOpenLoginModal={onOpenLoginModal}
            onWorkspaceMutated={() => {
              void onRefreshWorkspace();
            }}
          />
        </div>

        {rightTab === "comments" && (
          <div className="flex-1 min-h-0 flex flex-col">
            <ReaderCommentsPanel
              paperTitle={activePaper?.title || ""}
              currentPage={currentReaderPage}
              annotations={annotations}
              activeAnnotationId={activeAnnotationId}
              hoveredAnnotationId={hoveredAnnotationId}
              annotationActions={annotationActions}
              onSelectAnnotation={(ann, openPopover) =>
                handleSelectAnnotation(ann, openPopover ?? true)
              }
              onHoverAnnotation={setHoveredAnnotationId}
              onCreatePageComment={handleCreatePageComment}
              onCreateAnnotation={handleCreateAnnotation}
              onUpdateAnnotation={handleUpdateAnnotation}
              onAddReply={handleAddAnnotationReply}
              onDeleteReply={handleDeleteAnnotationReply}
              onDeleteAnnotation={handleDeleteAnnotation}
              onAskPi={handleAskPiFromComments}
              onAnnotationAction={(action, annotation) =>
                handleAnnotationAction({ action, annotation })
              }
              onCopiedMarkdown={() => showToast(true, t("read.comments.exportedMd"))}
            />
          </div>
        )}

        {activePanel && (
          <div className="flex-1 min-h-0 flex flex-col">
            <SidePanelIframe
              panel={activePanel}
              paper={paperContextForPanel}
              pendingSelection={pendingSelectionForPanel}
              onJumpPage={handleJumpPage}
              onInsertTex={onInsertIntoWriteFile}
              onNavigateMode={onNavigateMode}
              onRefreshWorkspace={onRefreshWorkspace}
              onOpenModelsSettings={onOpenModelsSettings}
            />
          </div>
        )}
      </div>
    </div>
  );
}
