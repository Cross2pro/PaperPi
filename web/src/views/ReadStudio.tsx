import { useCallback, useEffect, useRef, useState } from "react";
import { Bookmark, FileText, Loader2, MessageSquare, Plus, Upload } from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { useTheme } from "../theme/ThemeContext";
import type {
  AnnotationColor,
  LibraryPaper,
  PaperAnnotation,
  PaperAnnotationPatch,
  PiLoginRequest,
  PiStatus,
  ReaderActionContribution,
  ReaderAnnotationActionContribution,
  ReaderSidePanelContribution,
  SkillItem,
} from "../types";
import { PdfViewer } from "../components/PdfViewer";
import { PiAgentPanel } from "../components/PiAgentPanel";
import { ReaderCommentsPanel } from "../components/ReaderCommentsPanel";
import { SplitHandle, usePaneSize } from "../components/SplitHandle";
import {
  getAnnotationColorStyle,
  hasUserComment,
  sortAnnotations,
} from "../utils/annotationStyles";

interface ReaderPaperContext {
  id: string;
  title: string;
  authors: string;
  year: string;
  bibtexKey?: string;
  filename?: string;
}

interface ReaderPanelIframeProps {
  panel: ReaderSidePanelContribution & { pluginId: string };
  paper: ReaderPaperContext | null;
  pendingSelection: {
    panelId: string;
    nonce: number;
    payload: Record<string, unknown>;
  } | null;
  onJumpPage: (page: number, paperId?: string) => void;
  onInsertTex?: (opts: {
    file: string;
    snippet: string;
    navigateToWrite?: boolean;
  }) => Promise<void>;
  onNavigateMode?: (opts: {
    mode: string;
    paperId?: string;
    file?: string;
  }) => void;
  onRefreshWorkspace: () => Promise<void>;
  onOpenModelsSettings: () => void;
}

function ReaderPanelIframe({
  panel,
  paper,
  pendingSelection,
  onJumpPage,
  onInsertTex,
  onNavigateMode,
  onRefreshWorkspace,
  onOpenModelsSettings,
}: ReaderPanelIframeProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const { locale, activePack, tx } = useI18n();
  const { effectiveTheme } = useTheme();
  const lastSelectionNonce = useRef<number>(0);

  const sendLocale = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: "paperpi:locale",
        locale,
        messages: activePack?.messages || {},
        textOverrides: activePack?.textOverrides || {},
        patternOverrides: activePack?.patternOverrides || [],
      },
      window.location.origin,
    );
  }, [locale, activePack]);

  const sendTheme = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: "paperpi:theme",
        theme: effectiveTheme,
      },
      window.location.origin,
    );
  }, [effectiveTheme]);

  const sendReaderContext = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: "paperpi:reader-context",
        paper,
      },
      window.location.origin,
    );
  }, [paper]);

  useEffect(() => {
    sendLocale();
  }, [sendLocale, panel.viewRoute]);

  useEffect(() => {
    sendTheme();
  }, [sendTheme, panel.viewRoute]);

  useEffect(() => {
    sendReaderContext();
  }, [sendReaderContext, panel.viewRoute]);

  useEffect(() => {
    if (
      !pendingSelection ||
      pendingSelection.panelId !== panel.id ||
      pendingSelection.nonce === lastSelectionNonce.current
    ) {
      return;
    }
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    lastSelectionNonce.current = pendingSelection.nonce;
    win.postMessage(
      {
        type: "paperpi:reader-selection",
        selection: pendingSelection.payload,
      },
      window.location.origin,
    );
  }, [pendingSelection, panel.id]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const win = iframeRef.current?.contentWindow;
      if (win && e.source !== win) return;
      const data = e.data as {
        type?: string;
        page?: number;
        paperId?: string;
        mode?: string;
        file?: string;
        snippet?: string;
        navigateToWrite?: boolean;
      } | null;
      if (!data?.type) return;

      if (data.type === "paperpi:locale-ready") {
        sendLocale();
      } else if (data.type === "paperpi:theme-ready") {
        sendTheme();
      } else if (data.type === "paperpi:reader-context-ready") {
        sendReaderContext();
      } else if (data.type === "paperpi:jump-page" && typeof data.page === "number") {
        onJumpPage(data.page, data.paperId);
      } else if (
        data.type === "paperpi:insert-tex" &&
        data.file &&
        typeof data.snippet === "string" &&
        onInsertTex
      ) {
        void onInsertTex({
          file: data.file,
          snippet: data.snippet,
          navigateToWrite: data.navigateToWrite,
        });
      } else if (data.type === "paperpi:navigate" && data.mode && onNavigateMode) {
        onNavigateMode({
          mode: data.mode,
          paperId: data.paperId,
          file: data.file,
        });
      } else if (data.type === "paperpi:refresh") {
        void onRefreshWorkspace();
      } else if (data.type === "paperpi:open-models") {
        onOpenModelsSettings();
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [
    sendLocale,
    sendTheme,
    sendReaderContext,
    onJumpPage,
    onInsertTex,
    onNavigateMode,
    onRefreshWorkspace,
    onOpenModelsSettings,
  ]);

  return (
    <iframe
      ref={iframeRef}
      key={`${panel.pluginId}:${panel.id}`}
      src={panel.viewRoute}
      title={tx(panel.label)}
      onLoad={() => {
        sendLocale();
        sendTheme();
        sendReaderContext();
      }}
      className="w-full h-full border-0 bg-[#F9F8F6]"
    />
  );
}

interface ReadStudioProps {
  skills: SkillItem[];
  commands: Array<{ pluginId: string; name: string; description: string; usage?: string }>;
  piStatus: PiStatus | null;
  readerActions: ReaderActionContribution[];
  annotationActions?: Array<ReaderAnnotationActionContribution & { pluginId: string }>;
  sidePanels?: Array<ReaderSidePanelContribution & { pluginId: string }>;
  initialPaperId?: string | null;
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
  onOpenModelsSettings,
  onOpenLoginModal,
  onRefreshWorkspace,
  onInsertIntoWriteFile,
  onNavigateMode,
}: ReadStudioProps) {
  const { t, tx } = useI18n();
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
  const [queuedAsk, setQueuedAsk] = useState<{
    nonce: number;
    prompt: string;
    regionImageBase64?: string;
    regionLabel?: string;
  } | null>(null);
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

  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          type?: string;
          payload?: {
            paperId?: string;
            annotation?: PaperAnnotation;
            annotationId?: string;
          };
        };
        const currentId = activePaperIdRef.current;
        if (!currentId || !msg.payload || msg.payload.paperId !== currentId) {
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
      } catch {
        // ignore malformed SSE frames
      }
    };
    return () => es.close();
  }, []);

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
    (opts: { prompt: string; regionImageBase64?: string; regionLabel: string }) => {
      setRightTab("pi");
      const paperInfo = activePaper
        ? `Paper: "${activePaper.title}"${activePaper.bibtexKey ? ` (BibTeX key: ${activePaper.bibtexKey})` : ""}`
        : "";
      const fullPrompt = paperInfo ? `${paperInfo}\n\n${opts.prompt}` : opts.prompt;
      setQueuedAsk({
        nonce: Date.now(),
        prompt: fullPrompt,
        regionImageBase64: opts.regionImageBase64,
        regionLabel: `${opts.regionLabel}${activePaper ? ` · ${activePaper.title.slice(0, 28)}` : ""}`,
      });
    },
    [activePaper],
  );

  const handleAskPiForAnnotation = useCallback(
    (ann: PaperAnnotation) => {
      const parts: string[] = [];
      if (ann.text?.trim()) parts.push(`> ${ann.text.trim()}`);
      if (hasUserComment(ann) && ann.note?.trim()) {
        parts.push(`Note: ${ann.note.trim()}`);
      }
      parts.push(t("pdf.ann.askPiPrompt"));
      handleAskPiWithContext({
        prompt: parts.join("\n\n"),
        regionLabel: `p.${ann.page}`,
      });
    },
    [handleAskPiWithContext, t],
  );

  const dispatchRouteOrPanelAction = async (opts: {
    kind: "route" | "panel";
    route?: string;
    panelId?: string;
    payload: Record<string, unknown>;
  }) => {
    if (opts.kind === "panel" && opts.panelId) {
      setRightTab(opts.panelId);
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

  const renderPaperButton = (paper: LibraryPaper) => {
    const isActive = paper.id === activePaperId;
    return (
      <button
        key={paper.id}
        type="button"
        onClick={() => setActivePaperId(paper.id)}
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
                    onClick={() => {
                      setActiveAnnotationId(ann.id);
                      setScrollToAnnotation({
                        annotationId: ann.id,
                        page: ann.page,
                        yPt: ann.rects[0]?.y,
                        nonce: Date.now(),
                        openPopover: true,
                      });
                    }}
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
                            void dispatchRouteOrPanelAction({
                              kind: act.kind,
                              route: act.route,
                              panelId: act.panelId,
                              payload: {
                                paperId: activePaper?.id ?? null,
                                paperTitle: activePaper?.title ?? "",
                                bibtexKey: activePaper?.bibtexKey ?? "",
                                annotation: ann,
                              },
                            })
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
          pdfUrl={
            activePaper
              ? `/api/p/literature-hub/papers/${encodeURIComponent(activePaper.id)}/pdf`
              : null
          }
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
          onCreateAnnotation={async (ann) => {
            if (!activePaper) return;
            const res = await api.createAnnotation(activePaper.id, ann);
            setAnnotations((prev) =>
              prev.some((a) => a.id === res.annotation.id)
                ? prev
                : [...prev, res.annotation],
            );
            setActiveAnnotationId(res.annotation.id);
            void loadPapers(activePaper.id);
          }}
          onUpdateAnnotation={handleUpdateAnnotation}
          onAddAnnotationReply={handleAddAnnotationReply}
          onDeleteAnnotationReply={handleDeleteAnnotationReply}
          onDeleteAnnotation={handleDeleteAnnotation}
          onAskPiWithContext={handleAskPiWithContext}
          onAnnotationAction={({ action, annotation }) => {
            void dispatchRouteOrPanelAction({
              kind: action.kind,
              route: action.route,
              panelId: action.panelId,
              payload: {
                paperId: activePaper?.id ?? null,
                paperTitle: activePaper?.title ?? "",
                bibtexKey: activePaper?.bibtexKey ?? "",
                annotation,
              },
            });
          }}
          onRegionAction={({ action, page, rect, imageBase64, label, inputText }) => {
            const payload = {
              paperId: activePaper?.id ?? null,
              paperTitle: activePaper?.title ?? "",
              bibtexKey: activePaper?.bibtexKey ?? "",
              page,
              rect,
              imageBase64,
              label,
              content: inputText ?? "",
            };
            if (action.kind === "ask-pi") {
              setRightTab("pi");
              const paperInfo = activePaper
                ? `Paper: "${activePaper.title}"${activePaper.bibtexKey ? ` (BibTeX key: ${activePaper.bibtexKey})` : ""}`
                : "";
              const fullPrompt = action.promptTemplate
                ? `${paperInfo ? paperInfo + "\n" : ""}${action.promptTemplate}`
                : "";
              setQueuedAsk({
                nonce: Date.now(),
                prompt: fullPrompt,
                regionImageBase64: imageBase64,
                regionLabel: `${label}${activePaper ? ` · ${activePaper.title.slice(0, 28)}` : ""}`,
              });
              return;
            }
            void dispatchRouteOrPanelAction({
              kind: action.kind,
              route: action.route,
              panelId: action.panelId,
              payload,
            });
          }}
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
            activeContextLabel={
              activePaper
                ? `@${(activePaper.filename ?? activePaper.bibtexKey ?? activePaper.id).slice(0, 18)}`
                : undefined
            }
            activeContextFiles={["references.bib", "sections/02-related.tex"]}
            activeTexFile="sections/02-related.tex"
            queuedAsk={queuedAsk}
            onInsertIntoFile={async (targetFile, snippet) => {
              const existing = await api
                .getFile(targetFile)
                .catch(() => ({ content: "" }));
              const next = existing.content.trimEnd()
                ? `${existing.content.trimEnd()}\n\n${snippet}\n`
                : `${snippet}\n`;
              await api.saveFile(targetFile, next);
              await onRefreshWorkspace();
            }}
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
              onSelectAnnotation={(ann, openPopover) => {
                setActiveAnnotationId(ann.id);
                setScrollToAnnotation({
                  annotationId: ann.id,
                  page: ann.page,
                  yPt: ann.rects[0]?.y,
                  nonce: Date.now(),
                  openPopover,
                });
              }}
              onHoverAnnotation={setHoveredAnnotationId}
              onCreatePageComment={handleCreatePageComment}
              onUpdateAnnotation={handleUpdateAnnotation}
              onAddReply={handleAddAnnotationReply}
              onDeleteReply={handleDeleteAnnotationReply}
              onDeleteAnnotation={handleDeleteAnnotation}
              onAskPi={handleAskPiForAnnotation}
              onAnnotationAction={(act, ann) => {
                void dispatchRouteOrPanelAction({
                  kind: act.kind,
                  route: act.route,
                  panelId: act.panelId,
                  payload: {
                    paperId: activePaper?.id ?? null,
                    paperTitle: activePaper?.title ?? "",
                    bibtexKey: activePaper?.bibtexKey ?? "",
                    annotation: ann,
                  },
                });
              }}
              onCopiedMarkdown={() => showToast(true, t("read.comments.exportedMd"))}
            />
          </div>
        )}

        {activePanel && (
          <div className="flex-1 min-h-0 flex flex-col">
            <ReaderPanelIframe
              panel={activePanel}
              paper={
                activePaper
                  ? {
                      id: activePaper.id,
                      title: activePaper.title,
                      authors: activePaper.authors,
                      year: activePaper.year,
                      bibtexKey: activePaper.bibtexKey,
                      filename: activePaper.filename,
                    }
                  : null
              }
              pendingSelection={pendingSelectionForPanel}
              onJumpPage={(page, targetPaperId) => {
                if (targetPaperId && targetPaperId !== activePaperId) {
                  const matched = papers.find((p) => p.id === targetPaperId);
                  if (matched) setActivePaperId(matched.id);
                }
                setScrollToPage({ page, nonce: Date.now() });
              }}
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
