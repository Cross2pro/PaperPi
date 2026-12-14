import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileImage,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  ListTree,
  Sparkles,
  X,
} from "lucide-react";
import {
  locatePdfTextInLatex,
  relocateSemanticRange,
} from "../../../sdk/latex-semantics";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { useLayout } from "../layout/LayoutContext";
import { useZoomTakeover } from "../zoom/ZoomContext";
import { computeNextZoom } from "../zoom/zoomManager";
import type {
  BlockHandoffPayload,
  ChatContextRef,
  CompileResult,
  FileTreeNode,
  OutlineItem,
  PiLoginRequest,
  PiStatus,
  PreviewElementActionContribution,
  PreviewTextSelection,
  QueuedPiAsk,
  ReaderSidePanelContribution,
  ReplaceTexRequest,
  SemanticElement,
  SkillItem,
  SourceJumpTarget,
  SyncTexMatch,
} from "../types";
import { parseLatexFileOutline } from "../utils/latexOutline";
import { LatexEditor } from "../components/LatexEditor";
import { PdfViewer } from "../components/PdfViewer";
import { PiAgentPanel } from "../components/PiAgentPanel";
import { SidePanelIframe } from "../components/SidePanelIframe";
import { SplitHandle, usePaneSize } from "../components/SplitHandle";

interface WriteStudioProps {
  workspaceRoot: string;
  texEntrypoints: string[];
  activeMainFile: string;
  defaultOpenFile: string;
  tree: FileTreeNode[];
  outline: OutlineItem[];
  skills: SkillItem[];
  commands: Array<{ pluginId: string; name: string; description: string; usage?: string }>;
  piStatus: PiStatus | null;
  showLeftRail: boolean;
  showPdfPane: boolean;
  showPiDrawer: boolean;
  pdfReady: boolean;
  pdfReloadToken: number;
  lastCompile: CompileResult | null;
  synctexEnabled: boolean;
  requestedFile?: {
    path: string;
    nonce: number;
    jumpTarget?: Omit<SourceJumpTarget, "file" | "nonce">;
  } | null;
  previewElementActions?: PreviewElementActionContribution[];
  sidePanels?: Array<ReaderSidePanelContribution & { pluginId: string }>;
  activeRightTab?: string;
  onActiveRightTabChange?: (tab: string) => void;
  onOpenRightDrawer?: () => void;
  onOpenPiDrawer?: () => void;
  onClosePiDrawer?: () => void;
  onOpenBlockHandoff?: (payload: BlockHandoffPayload) => void;
  onInsertTex?: (opts: {
    file: string;
    snippet: string;
    navigateToWrite?: boolean;
  }) => Promise<void>;
  onReplaceTex?: (req: ReplaceTexRequest) => Promise<void>;
  onSelectMainFile: (mainFile: string) => Promise<void>;
  onOpenReadPdf?: (filename: string) => void;
  onRefreshTree: () => Promise<void>;
  onCompileDone: (res: CompileResult) => void;
  onOpenModelsSettings: () => void;
  onOpenLoginModal?: (opts?: PiLoginRequest) => void;
}

const ARTIFACT_RE =
  /(?:\.(?:aux|bbl|blg|brf|log|out|toc|lof|lot|fls|fdb_latexmk|synctex\.gz|pyc)$|^__pycache__$)/i;
const IMAGE_RE = /\.(?:png|jpe?g|svg|webp|gif)$/i;
const PDF_RE = /\.pdf$/i;

export function WriteStudio({
  workspaceRoot,
  texEntrypoints,
  activeMainFile,
  defaultOpenFile,
  tree,
  outline,
  skills,
  commands,
  piStatus,
  showLeftRail,
  showPdfPane,
  showPiDrawer,
  pdfReady,
  pdfReloadToken,
  lastCompile,
  synctexEnabled,
  requestedFile,
  previewElementActions = [],
  sidePanels = [],
  activeRightTab,
  onActiveRightTabChange,
  onOpenRightDrawer,
  onOpenPiDrawer,
  onClosePiDrawer,
  onOpenBlockHandoff,
  onInsertTex,
  onReplaceTex,
  onSelectMainFile,
  onOpenReadPdf,
  onRefreshTree,
  onCompileDone,
  onOpenModelsSettings,
  onOpenLoginModal,
}: WriteStudioProps) {
  const { t, tx } = useI18n();
  const { isMobile } = useLayout();
  const [mobileSubView, setMobileSubView] = useState<"editor" | "preview">("editor");
  const [mobileFileDrawerOpen, setMobileFileDrawerOpen] = useState(false);
  const [activeFile, setActiveFile] = useState(defaultOpenFile || "main.tex");
  const [activeImage, setActiveImage] = useState<string | null>(null);
  const [imageZoom, setImageZoom] = useState(1);
  const imageContainerRef = useRef<HTMLDivElement | null>(null);
  const [previewPdfOverride, setPreviewPdfOverride] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({
    sections: true,
    figures: false,
  });
  const [showArtifacts, setShowArtifacts] = useState(false);
  const [outlineScope, setOutlineScope] = useState<"file" | "project">("file");
  const [showParagraphs, setShowParagraphs] = useState(true);
  const [cursorLine, setCursorLine] = useState(1);

  const [leftWidth, deltaLeftWidth, resetLeftWidth] = usePaneSize(
    "paperpi.pane.write.left",
    235,
    170,
    460,
  );
  const [outlineHeight, deltaOutlineHeight, resetOutlineHeight] = usePaneSize(
    "paperpi.pane.write.outlineH",
    240,
    110,
    560,
  );
  const [pdfWidth, deltaPdfWidth, resetPdfWidth] = usePaneSize(
    "paperpi.pane.write.pdf",
    520,
    260,
    1080,
  );
  const [piWidth, deltaPiWidth, resetPiWidth] = usePaneSize(
    "paperpi.pane.write.pi",
    360,
    260,
    640,
  );

  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [jumpTo, setJumpTo] = useState<SourceJumpTarget | null>(null);
  const [synctexMatch, setSynctexMatch] = useState<SyncTexMatch | null>(null);
  const [semanticElements, setSemanticElements] = useState<SemanticElement[]>([]);
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  const [queuedPiFix, setQueuedPiFix] = useState<QueuedPiAsk | null>(null);
  const [localRightTab, setLocalRightTab] = useState<string>("pi");
  const rightTab = activeRightTab ?? localRightTab;
  const setRightTab = (next: string) => {
    setLocalRightTab(next);
    onActiveRightTabChange?.(next);
  };
  const activeSidePanel = sidePanels.find((p) => p.id === rightTab) ?? null;
  const effectiveRightTab = activeSidePanel ? activeSidePanel.id : "pi";
  const [pendingPanelHandoff, setPendingPanelHandoff] = useState<{
    panelId: string;
    payload: BlockHandoffPayload;
  } | null>(null);
  const [busyPreviewActionId, setBusyPreviewActionId] = useState<string | null>(
    null,
  );
  const [actionNotice, setActionNotice] = useState<{
    message: string;
    isError?: boolean;
  } | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(true);

  const syncTimerRef = useRef<number | null>(null);
  const openSeqRef = useRef<number>(0);
  const noticeTimerRef = useRef<number | null>(null);
  const jumpNonceRef = useRef<number>(1);
  const nextJumpNonce = () => ++jumpNonceRef.current;
  const dirty = content !== savedContent;

  useEffect(() => {
    setImageZoom(1);
  }, [activeImage]);

  useZoomTakeover({
    id: "write-image-preview",
    target: "image",
    priority: 95,
    modes: ["write"],
    container: () => imageContainerRef.current,
    acceptKeyboard: true,
    enabled: Boolean(activeImage),
    onZoom: (intent) => {
      setImageZoom((cur) =>
        computeNextZoom(cur, intent, {
          min: 0.25,
          max: 4,
          step: 0.15,
          resetZoom: 1,
        }),
      );
      return true;
    },
  });

  const openFile = async (
    relPath: string,
    jumpTarget?: number | Omit<SourceJumpTarget, "file" | "nonce">,
  ) => {
    const seq = ++openSeqRef.current;
    if (PDF_RE.test(relPath)) {
      setPreviewPdfOverride(relPath);
      if (isMobile) setMobileSubView("preview");
      return;
    }
    if (IMAGE_RE.test(relPath)) {
      setActiveImage(relPath);
      return;
    }
    try {
      const data = await api.getFile(relPath);
      if (seq !== openSeqRef.current) return;
      setActiveImage(null);
      setActiveFile(relPath);
      setContent(data.content);
      setSavedContent(data.content);
      if (typeof jumpTarget === "number") {
        setJumpTo({ file: relPath, line: jumpTarget, nonce: nextJumpNonce() });
      } else if (jumpTarget) {
        setJumpTo({ file: relPath, ...jumpTarget, nonce: nextJumpNonce() });
      }
    } catch {
      // ignore unreadable binary or missing file
    }
  };

  useEffect(() => {
    setPreviewPdfOverride(null);
    setActiveImage(null);
    setSynctexMatch(null);
    setSelectedElementId(null);
    setSemanticElements([]);
    if (defaultOpenFile && !requestedFile?.path) {
      void openFile(defaultOpenFile);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceRoot, defaultOpenFile]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // Fetch semantic element map whenever compiled PDF or active main file refreshes
  useEffect(() => {
    if (!workspaceRoot || !synctexEnabled || !pdfReady || previewPdfOverride) {
      setSemanticElements([]);
      setSelectedElementId(null);
      return;
    }
    let cancelled = false;
    void api
      .getSyncTexElements(activeMainFile)
      .then((res) => {
        if (!cancelled) {
          setSemanticElements(res.map.elements || []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSemanticElements([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    workspaceRoot,
    activeMainFile,
    synctexEnabled,
    pdfReady,
    pdfReloadToken,
    previewPdfOverride,
  ]);

  useEffect(() => {
    if (requestedFile?.path) {
      void openFile(requestedFile.path, requestedFile.jumpTarget);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedFile?.path, requestedFile?.nonce]);

  const handleSave = async () => {
    await api.saveFile(activeFile, content);
    setSavedContent(content);
    await onRefreshTree();
  };

  const handleCursorLineChange = (line: number) => {
    setCursorLine(line);
    if (!synctexEnabled || !pdfReady || previewPdfOverride) return;

    // Instant zero-HTTP semantic element match when map is loaded
    if (semanticElements.length > 0) {
      const localMatches = semanticElements
        .filter(
          (el) =>
            el.file === activeFile &&
            el.startLine <= line &&
            el.endLine >= line &&
            el.rects.length > 0,
        )
        .sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine));

      if (localMatches.length > 0) {
        if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
        setSelectedElementId(localMatches[0].id);
        setSynctexMatch(null);
        return;
      }
    }

    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(async () => {
      try {
        const res = await api.synctexForward(activeFile, line, activeMainFile);
        if (res.match) {
          if (res.match.elementId) {
            setSelectedElementId(res.match.elementId);
            setSynctexMatch(null);
          } else {
            setSelectedElementId(null);
            setSynctexMatch(res.match);
          }
        }
      } catch {
        // Ignore if synctex-bridge disabled or not compiled yet
      }
    }, 220);
  };

  const showNotice = (message: string, isError = false) => {
    setActionNotice({ message, isError });
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setActionNotice(null);
    }, 2400);
  };

  const readElementLatexSource = async (
    element: SemanticElement,
  ): Promise<{ text: string; startLine: number; endLine: number }> => {
    const fileText =
      element.file === activeFile
        ? content
        : (await api.getFile(element.file).catch(() => ({ content: "" }))).content;
    if (!fileText) {
      return {
        text: "",
        startLine: element.startLine,
        endLine: element.endLine,
      };
    }
    const relocated = relocateSemanticRange(fileText, {
      file: element.file,
      startLine: element.startLine,
      endLine: element.endLine,
      kind: element.kind,
      fingerprint: element.fingerprint,
    });
    return {
      text: fileText.slice(relocated.fromOffset, relocated.toOffset),
      startLine: relocated.startLine,
      endLine: relocated.endLine,
    };
  };

  const handleActivateElement = async (
    element: SemanticElement,
    openRewrite = false,
  ) => {
    setSelectedElementId(element.id);
    setSynctexMatch(null);
    setActiveImage(null);

    const target: Omit<SourceJumpTarget, "file" | "nonce"> = {
      line: element.startLine,
      startLine: element.startLine,
      endLine: element.endLine,
      fromOffset: element.fromOffset,
      toOffset: element.toOffset,
      select: true,
      openRewrite,
      elementId: element.id,
      elementKind: element.kind,
      fingerprint: element.fingerprint,
    };

    if (element.file !== activeFile) {
      await openFile(element.file, target);
    } else {
      setJumpTo({
        file: element.file,
        ...target,
        nonce: nextJumpNonce(),
      });
    }
  };

  const resolveTextSelectionLatex = async (
    selection: PreviewTextSelection,
  ): Promise<{
    file: string;
    startLine: number;
    endLine: number;
    fromOffset: number;
    toOffset: number;
    exactOffsets: boolean;
    text: string;
    element?: SemanticElement;
  } | null> => {
    const readFileText = async (relPath: string): Promise<string> =>
      relPath === activeFile
        ? content
        : (await api.getFile(relPath).catch(() => ({ content: "" }))).content;

    if (selection.overlappingElements.length > 0) {
      const targetFile = selection.overlappingElements[0].file;
      const sameFileEls = selection.overlappingElements.filter(
        (el) => el.file === targetFile,
      );
      const firstEl = sameFileEls[0];
      const lastEl = sameFileEls[sameFileEls.length - 1];
      const fileText = await readFileText(targetFile);
      if (fileText) {
        const firstReloc = relocateSemanticRange(fileText, {
          file: targetFile,
          startLine: firstEl.startLine,
          endLine: firstEl.endLine,
          kind: firstEl.kind,
          fingerprint: firstEl.fingerprint,
        });
        const lastReloc = relocateSemanticRange(fileText, {
          file: targetFile,
          startLine: lastEl.startLine,
          endLine: lastEl.endLine,
          kind: lastEl.kind,
          fingerprint: lastEl.fingerprint,
        });
        const windowStartLine = Math.min(firstReloc.startLine, lastReloc.startLine);
        const windowEndLine = Math.max(firstReloc.endLine, lastReloc.endLine);

        const match =
          locatePdfTextInLatex(fileText, selection.text, {
            file: targetFile,
            windowStartLine,
            windowEndLine,
          }) ??
          locatePdfTextInLatex(fileText, selection.text, { file: targetFile });

        if (match) {
          return {
            file: targetFile,
            startLine: match.startLine,
            endLine: match.endLine,
            fromOffset: match.fromOffset,
            toOffset: match.toOffset,
            exactOffsets: true,
            text: fileText.slice(match.fromOffset, match.toOffset),
            element: firstEl,
          };
        }

        const spanFrom = Math.min(firstReloc.fromOffset, lastReloc.fromOffset);
        const spanTo = Math.max(firstReloc.toOffset, lastReloc.toOffset);
        return {
          file: targetFile,
          startLine: windowStartLine,
          endLine: windowEndLine,
          fromOffset: spanFrom,
          toOffset: spanTo,
          exactOffsets: false,
          text: fileText.slice(spanFrom, spanTo),
          element: firstEl,
        };
      }
    }

    const activeMatch = locatePdfTextInLatex(content, selection.text, {
      file: activeFile,
    });
    if (activeMatch) {
      return {
        file: activeFile,
        startLine: activeMatch.startLine,
        endLine: activeMatch.endLine,
        fromOffset: activeMatch.fromOffset,
        toOffset: activeMatch.toOffset,
        exactOffsets: true,
        text: content.slice(activeMatch.fromOffset, activeMatch.toOffset),
      };
    }

    if (activeMainFile && activeMainFile !== activeFile) {
      const mainText = await readFileText(activeMainFile);
      const mainMatch = mainText
        ? locatePdfTextInLatex(mainText, selection.text, { file: activeMainFile })
        : null;
      if (mainMatch) {
        return {
          file: activeMainFile,
          startLine: mainMatch.startLine,
          endLine: mainMatch.endLine,
          fromOffset: mainMatch.fromOffset,
          toOffset: mainMatch.toOffset,
          exactOffsets: true,
          text: mainText.slice(mainMatch.fromOffset, mainMatch.toOffset),
        };
      }
    }

    return null;
  };

  const handlePreviewTextAction = async ({
    kind,
    selection,
    snapshotDataUrl,
  }: {
    kind: "locate" | "rewrite" | "ask-pi";
    selection: PreviewTextSelection;
    snapshotDataUrl?: string;
  }) => {
    const resolved = await resolveTextSelectionLatex(selection);

    if (kind === "ask-pi") {
      setRightTab("pi");
      onOpenPiDrawer?.();
      const loc = resolved
        ? `${resolved.file}:L${resolved.startLine}-${resolved.endLine}`
        : `p.${selection.page}`;
      setQueuedPiFix({
        nonce: nextJumpNonce(),
        references: [
          {
            id: `ref-${Date.now()}-${nextJumpNonce()}`,
            kind: "latex",
            label: loc,
            location: loc,
            text: resolved?.text || selection.text,
            page: selection.page,
            file: resolved?.file,
            startLine: resolved?.startLine,
            endLine: resolved?.endLine,
          },
        ],
      });
      return;
    }

    if (!resolved) {
      showNotice(t("pdf.selection.noSourceMatch"), true);
      return;
    }

    if (resolved.element) {
      setSelectedElementId(resolved.element.id);
      setSynctexMatch(null);
    }
    setActiveImage(null);

    const target: Omit<SourceJumpTarget, "file" | "nonce"> = {
      line: resolved.startLine,
      startLine: resolved.startLine,
      endLine: resolved.endLine,
      fromOffset: resolved.fromOffset,
      toOffset: resolved.toOffset,
      select: true,
      exactOffsets: resolved.exactOffsets,
      openRewrite: kind === "rewrite",
      elementId: resolved.element?.id,
      elementKind: resolved.element?.kind,
      fingerprint: resolved.element?.fingerprint,
    };

    if (resolved.file !== activeFile) {
      await openFile(resolved.file, target);
    } else {
      setJumpTo({
        file: resolved.file,
        ...target,
        nonce: nextJumpNonce(),
      });
    }
  };

  const handlePreviewAction = async ({
    action,
    element,
    page,
    selection,
    snapshotDataUrl,
    inputValue,
  }: {
    action: PreviewElementActionContribution;
    element: SemanticElement;
    page?: number;
    selection?: PreviewTextSelection;
    snapshotDataUrl?: string;
    inputValue?: string;
  }) => {
    if (selection) {
      if (action.kind === "select-source") {
        await handlePreviewTextAction({
          kind: "locate",
          selection,
          snapshotDataUrl,
        });
        return;
      }
      if (action.kind === "inline-rewrite") {
        await handlePreviewTextAction({
          kind: "rewrite",
          selection,
          snapshotDataUrl,
        });
        return;
      }
    } else {
      if (action.kind === "select-source") {
        await handleActivateElement(element, false);
        return;
      }
      if (action.kind === "inline-rewrite") {
        await handleActivateElement(element, true);
        return;
      }
    }

    const resolvedSelection = selection
      ? await resolveTextSelectionLatex(selection)
      : null;
    const source = selection
      ? {
          file: resolvedSelection?.file || element.file || activeFile,
          text: resolvedSelection?.text || selection.text,
          startLine: resolvedSelection?.startLine ?? element.startLine ?? 1,
          endLine: resolvedSelection?.endLine ?? element.endLine ?? 1,
        }
      : {
          file: element.file,
          ...(await readElementLatexSource(element)),
        };

    const pageNum = selection?.page ?? page ?? element.rects[0]?.page ?? 1;
    const bboxPt = selection
      ? {
          page: pageNum,
          xPt: selection.anchorRect.x,
          yPt: selection.anchorRect.y,
          widthPt: selection.anchorRect.width,
          heightPt: selection.anchorRect.height,
        }
      : (element.bboxByPage?.[pageNum] ??
        element.rects.find((r) => r.page === pageNum) ??
        element.rects[0]);
    const elementLabel = selection
      ? t("pdf.selection.selectedText")
      : element.meta?.title ||
        element.fingerprint?.label ||
        element.meta?.envName ||
        element.kind;

    if (action.kind === "copy-latex") {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(source.text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = source.text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        showNotice(t("pdf.copiedLatex"));
      } catch (err) {
        showNotice(
          t("pdf.actionFailed", {
            error: err instanceof Error ? err.message : String(err),
          }),
          true,
        );
      }
      return;
    }

    if (action.kind === "ask-pi") {
      const vars: Record<string, string> = {
        kind: element.kind,
        label: elementLabel,
        file: source.file,
        startLine: String(source.startLine),
        endLine: String(source.endLine),
        latex: source.text,
        input: inputValue || "",
      };
      const prompt = (action.promptTemplate || "").replace(
        /\{\{([a-zA-Z0-9_]+)\}\}/g,
        (_m, key: string) => vars[key] ?? "",
      );
      const loc = `${source.file}:L${source.startLine}-${source.endLine}`;
      setRightTab("pi");
      onOpenPiDrawer?.();
      setQueuedPiFix({
        nonce: nextJumpNonce(),
        prompt: prompt.trim() || undefined,
        references: [
          {
            id: `ref-${Date.now()}-${nextJumpNonce()}`,
            kind: "latex",
            label: `${elementLabel} (${loc})`,
            location: loc,
            text: source.text,
            page: pageNum,
            file: source.file,
            startLine: source.startLine,
            endLine: source.endLine,
            elementId: element.id,
          },
        ],
      });
      return;
    }

    if (action.kind === "panel" && action.panelId) {
      setPendingPanelHandoff({
        panelId: action.panelId,
        payload: {
          sourceBlock: "write",
          targetBlockId: action.panelId,
          file: source.file,
          page: pageNum,
          element: {
            ...element,
            file: source.file,
            startLine: source.startLine,
            endLine: source.endLine,
          },
          latexSource: source.text,
          resolvedSvgPath: element.meta?.resolvedSvgPath,
          actionId: action.id,
          nonce: Date.now(),
        },
      });
      setRightTab(action.panelId);
      onOpenRightDrawer?.();
      return;
    }

    if (action.kind === "open-block" && action.targetBlockId) {
      onOpenBlockHandoff?.({
        sourceBlock: "write",
        targetBlockId: action.targetBlockId,
        file: source.file,
        page: pageNum,
        element: {
          ...element,
          file: source.file,
          startLine: source.startLine,
          endLine: source.endLine,
        },
        latexSource: source.text,
        snapshotDataUrl,
        resolvedSvgPath: element.meta?.resolvedSvgPath,
        actionId: action.id,
        nonce: Date.now(),
      });
      return;
    }

    if (action.kind === "route" && action.route) {
      setBusyPreviewActionId(action.id);
      try {
        await api.callPluginRoute(action.route, "POST", {
          paperId: null,
          paperTitle: `${source.file}:L${source.startLine}-${source.endLine}`,
          page: pageNum,
          rect: bboxPt
            ? {
                x: bboxPt.xPt,
                y: bboxPt.yPt,
                width: bboxPt.widthPt,
                height: bboxPt.heightPt,
              }
            : undefined,
          imageBase64: snapshotDataUrl,
          label: elementLabel,
          content: inputValue || "",
          file: source.file,
          startLine: source.startLine,
          endLine: source.endLine,
          elementKind: element.kind,
          latexSource: source.text,
        });
        showNotice(t("pdf.actionDone", { label: tx(action.label) }));
      } catch (err) {
        showNotice(
          t("pdf.actionFailed", {
            error: err instanceof Error ? err.message : String(err),
          }),
          true,
        );
      } finally {
        setBusyPreviewActionId(null);
      }
    }
  };

  const handleInverseSync = async (page: number, xPt: number, yPt: number) => {
    if (!synctexEnabled) return;
    try {
      const res = await api.synctexInverse(page, xPt, yPt, activeMainFile);
      if (res.match) {
        const m = res.match;
        if (m.elementId) {
          setSelectedElementId(m.elementId);
          setSynctexMatch(null);
        }
        const hasRange = Boolean(m.startLine && m.endLine);
        const target: Omit<SourceJumpTarget, "file" | "nonce"> = hasRange
          ? {
              line: m.line,
              startLine: m.startLine,
              endLine: m.endLine,
              fromOffset: m.fromOffset,
              toOffset: m.toOffset,
              select: true,
              elementId: m.elementId,
              elementKind: m.elementKind,
              fingerprint: m.fingerprint,
            }
          : { line: m.line, select: false };

        if (m.file !== activeFile) {
          await openFile(m.file, target);
        } else {
          setJumpTo({
            file: m.file,
            ...target,
            nonce: nextJumpNonce(),
          });
        }
      }
    } catch {
      // Ignore if synctex-bridge disabled
    }
  };

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFileName.trim();
    if (!clean) return;
    await api.createFile(clean, clean.endsWith(".tex") ? "% New section\n" : "");
    setNewFileName("");
    setNewFileOpen(false);
    await onRefreshTree();
    await openFile(clean);
  };

  const singleFileOutline = useMemo(
    () =>
      parseLatexFileOutline(content, activeFile, {
        includeInputs: false,
        includeParagraphs: showParagraphs,
      }),
    [content, activeFile, showParagraphs],
  );

  const visibleOutline = outlineScope === "file" ? singleFileOutline : outline;

  let activeOutlineIdx = -1;
  for (let i = 0; i < visibleOutline.length; i++) {
    const it = visibleOutline[i];
    if (it.file === activeFile && it.line <= cursorLine) {
      activeOutlineIdx = i;
    }
  }

  const renderTreeNodes = (nodes: FileTreeNode[], depth = 0) => {
    return nodes.map((node) => {
      if (node.path === ".paperpi" || node.path === "library") return null;
      if (!showArtifacts && ARTIFACT_RE.test(node.name)) return null;
      if (node.type === "directory") {
        const isOpen = expandedDirs[node.path] ?? false;
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() =>
                setExpandedDirs((prev) => ({
                  ...prev,
                  [node.path]: !isOpen,
                }))
              }
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              className="w-full flex items-center gap-1.5 pr-2 py-1 rounded text-left text-[12px] text-[#1A1A1A] hover:bg-[#E8E5DE] cursor-pointer"
            >
              {isOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
              )}
              {isOpen ? (
                <FolderOpen className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
              ) : (
                <Folder className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
              )}
              <span className="font-mono-code text-[11.5px] font-medium truncate">
                {node.name}/
              </span>
            </button>
            {isOpen && node.children && (
              <div className="space-y-0.5 mt-0.5">
                {renderTreeNodes(node.children, depth + 1)}
              </div>
            )}
          </div>
        );
      }

      const isActive =
        (activeImage && activeImage === node.path) ||
        (!activeImage && activeFile === node.path);
      const isImg = IMAGE_RE.test(node.name);
      return (
        <button
          key={node.path}
          type="button"
          onClick={() => void openFile(node.path)}
          style={{ paddingLeft: `${12 + depth * 12}px` }}
          className={`w-full flex items-center gap-1.5 pr-2 py-1 rounded text-left transition-colors cursor-pointer ${
            isActive
              ? "bg-white border border-[#E7E5E0] text-[#2B4C7E] font-medium"
              : "text-[#6B6862] hover:bg-[#E8E5DE] hover:text-[#1A1A1A]"
          }`}
        >
          {isActive ? (
            <span className="w-1.5 h-1.5 rounded-full bg-[#2B4C7E] shrink-0" />
          ) : isImg ? (
            <FileImage className="w-3 h-3 shrink-0 opacity-75" />
          ) : (
            <FileText className="w-3 h-3 shrink-0 opacity-75" />
          )}
          <span className="font-mono-code text-[11.5px] truncate">
            {node.name}
          </span>
        </button>
      );
    });
  };

  const errorDiagnostics = (lastCompile?.diagnostics || []).filter(
    (d) => d.severity === "error",
  );

  const activeFileBasename =
    activeFile.split("/").pop() || activeFile;

  const effectivePdfUrl = previewPdfOverride
    ? `/api/raw?path=${encodeURIComponent(previewPdfOverride)}`
    : pdfReady
      ? `/api/p/tectonic-compiler/pdf?file=${encodeURIComponent(activeMainFile)}`
      : null;

  const handleFixWithPi = () => {
    if (!lastCompile) return;
    const details = (
      errorDiagnostics.length ? errorDiagnostics : lastCompile.diagnostics
    )
      .map((d) => `- ${d.file}:${d.line}: ${d.message}`)
      .join("\n");
    setQueuedPiFix({
      nonce: nextJumpNonce(),
      prompt: t("write.fixPromptShort"),
      references: [
        {
          id: `ref-diag-${Date.now()}`,
          kind: "diagnostics",
          label: t("pi.ref.diagnostics"),
          text: details,
        },
      ],
    });
    setRightTab("pi");
    onOpenPiDrawer?.();
  };

  const handleNavigateReference = (ref: ChatContextRef) => {
    if (ref.file) {
      if (isMobile) setMobileSubView("editor");
      void openFile(ref.file, {
        line: ref.startLine || 1,
        startLine: ref.startLine,
        endLine: ref.endLine,
        select: Boolean(ref.startLine && ref.endLine),
      });
    }
  };

  const handlePiInsertIntoFile = async (targetFile: string, snippet: string) => {
    const existing = await api.getFile(targetFile).catch(() => ({ content: "" }));
    const next = existing.content.trimEnd()
      ? `${existing.content.trimEnd()}\n\n${snippet}\n`
      : `${snippet}\n`;
    await api.saveFile(targetFile, next);
    await openFile(targetFile);
  };

  const handlePiWorkspaceMutated = () => {
    void onRefreshTree();
    void api.getCompileStatus().then((st) => {
      if (st.lastCompile) onCompileDone(st.lastCompile);
    });
  };

  const handleSelectElement = (el: SemanticElement | null) => {
    setSelectedElementId(el ? el.id : null);
    if (el) setSynctexMatch(null);
  };

  const handleActivateElementWithSwitch = (el: SemanticElement) => {
    void handleActivateElement(el);
    if (isMobile) setMobileSubView("editor");
  };

  const handleInverseSyncWithSwitch = (page: number, xPt: number, yPt: number) => {
    void handleInverseSync(page, xPt, yPt);
    if (isMobile) setMobileSubView("editor");
  };

  if (isMobile) {
    return (
      <div className="flex-1 flex flex-col min-h-0 w-full overflow-hidden bg-[#F9F8F6] relative">
        {/* Stitch 04 Mobile Segmented Control: Editor | PDF Preview */}
        <div className="px-3 pt-2.5 pb-1.5 bg-[#F9F8F6] shrink-0">
          <div className="grid grid-cols-2 p-0.5 rounded-lg bg-[#F3F1EC] border border-[#E7E5E0]">
            <button
              type="button"
              onClick={() => setMobileSubView("editor")}
              className={`py-1.5 text-[12px] rounded-md transition-all cursor-pointer ${
                mobileSubView === "editor"
                  ? "bg-white text-[#1A1A1A] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
                  : "text-[#6B6862] font-medium hover:text-[#1A1A1A]"
              }`}
            >
              {t("mobile.tab.editor")}
            </button>
            <button
              type="button"
              onClick={() => setMobileSubView("preview")}
              className={`py-1.5 text-[12px] rounded-md transition-all cursor-pointer ${
                mobileSubView === "preview"
                  ? "bg-white text-[#1A1A1A] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
                  : "text-[#6B6862] font-medium hover:text-[#1A1A1A]"
              }`}
            >
              {t("mobile.tab.pdfPreview")}
            </button>
          </div>
        </div>

        {/* Mobile Sub-view 1: Editor */}
        {mobileSubView === "editor" && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {activeImage ? (
              <div className="flex-1 min-h-0 flex flex-col px-3 pb-3">
                <div className="py-1.5 flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="font-mono-code text-[#1A1A1A] truncate">
                    {activeImage}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setImageZoom(1)}
                      className="px-1.5 py-0.5 rounded border border-[#E7E5E0] bg-white font-mono-code text-[10.5px] text-[#6B6862] cursor-pointer"
                    >
                      {Math.round(imageZoom * 100)}%
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveImage(null)}
                      className="px-2 py-0.5 rounded border border-[#D6D3CC] bg-white text-[11px] text-[#1A1A1A] cursor-pointer shrink-0"
                    >
                      ← {activeFileBasename}
                    </button>
                  </div>
                </div>
                <div
                  ref={imageContainerRef}
                  className="flex-1 min-h-0 overflow-auto rounded-lg border border-[#E7E5E0] bg-[#EFECE6] p-3 flex items-center justify-center"
                >
                  <img
                    src={`/api/raw?path=${encodeURIComponent(activeImage)}`}
                    alt={activeImage}
                    style={
                      imageZoom !== 1
                        ? {
                            transform: `scale(${imageZoom})`,
                            transformOrigin: "center center",
                          }
                        : undefined
                    }
                    className="max-w-full max-h-full bg-white border border-[#DFDCD5] rounded transition-transform duration-75"
                  />
                </div>
              </div>
            ) : (
              <div className="flex-1 min-h-0">
                <LatexEditor
                  filePath={activeFile}
                  content={content}
                  dirty={dirty}
                  skills={skills}
                  jumpTo={jumpTo}
                  onChange={setContent}
                  onSave={handleSave}
                  onCursorLineChange={handleCursorLineChange}
                  onOpenModelsSettings={onOpenModelsSettings}
                  onOpenFileDrawer={() => setMobileFileDrawerOpen(true)}
                />
              </div>
            )}

            {lastCompile && !lastCompile.ok && showDiagnostics && (
              <div className="mx-3 mb-2.5 rounded-lg border border-[#F5C2C0] bg-[#FDF9F8] px-3 py-2 max-h-36 overflow-y-auto shrink-0">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#B42318]">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {(errorDiagnostics.length || 1) === 1
                        ? t("write.compileFailedOne", {
                            count: errorDiagnostics.length || 1,
                          })
                        : t("write.compileFailedMany", {
                            count: errorDiagnostics.length || 1,
                          })}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleFixWithPi}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#2B4C7E] text-white text-[10.5px] font-medium cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      {t("write.fixWithPi")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDiagnostics(false)}
                      className="text-[10.5px] text-[#6B6862] cursor-pointer"
                    >
                      {t("write.dismiss")}
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  {(errorDiagnostics.length > 0
                    ? errorDiagnostics
                    : lastCompile.diagnostics
                  ).map((d, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => void openFile(d.file, d.line)}
                      className="w-full text-left font-mono-code text-[10.5px] text-[#1A1A1A] hover:underline block cursor-pointer"
                    >
                      <span className="text-[#B42318]">
                        {d.file}:{d.line}
                      </span>{" "}
                      {d.message}
                    </button>
                  ))}
                  {lastCompile.diagnostics.length === 0 && (
                    <pre className="font-mono-code text-[10.5px] text-[#6B6862] whitespace-pre-wrap">
                      {lastCompile.rawLog.slice(-600)}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Mobile Sub-view 2: PDF Preview */}
        {mobileSubView === "preview" && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className="px-3.5 py-1.5 flex items-center justify-between gap-2 text-[11px] text-[#6B6862] shrink-0">
              <span className="font-mono-code truncate">
                {previewPdfOverride || `${activeMainFile.replace(/\.tex$/i, "")}.pdf`}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {previewPdfOverride && (
                  <button
                    type="button"
                    onClick={() => setPreviewPdfOverride(null)}
                    className="text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
                  >
                    ↺ {activeMainFile}
                  </button>
                )}
                {onOpenReadPdf && pdfReady && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenReadPdf(
                        previewPdfOverride ||
                          `${activeMainFile.replace(/\.tex$/i, "")}.pdf`,
                      )
                    }
                    className="inline-flex items-center gap-1 font-medium text-[#2B4C7E] cursor-pointer"
                  >
                    <BookOpen className="w-3 h-3" />
                    {t("write.openInRead")}
                  </button>
                )}
              </div>
            </div>
            <div className="flex-1 min-h-0 relative px-2 pb-2">
              <div className="h-full w-full rounded-lg border border-[#E7E5E0] overflow-hidden relative">
                {actionNotice && (
                  <div
                    className={`absolute top-2.5 left-1/2 -translate-x-1/2 z-30 px-3 py-1 rounded-full border text-[11px] shadow-sm pointer-events-none ${
                      actionNotice.isError
                        ? "bg-[#FEF2F2] border-[#FECACA] text-[#B42318]"
                        : "bg-white border-[#DFDDD6] text-[#1A1A1A]"
                    }`}
                  >
                    {actionNotice.message}
                  </div>
                )}
                <PdfViewer
                  mode="preview"
                  pdfUrl={effectivePdfUrl}
                  reloadToken={pdfReloadToken}
                  emptyLabel={t("write.pdfEmpty")}
                  synctexHighlight={
                    !previewPdfOverride && synctexEnabled ? synctexMatch : null
                  }
                  semanticElements={
                    !previewPdfOverride && synctexEnabled ? semanticElements : []
                  }
                  selectedElementId={
                    !previewPdfOverride && synctexEnabled ? selectedElementId : null
                  }
                  previewActions={
                    !previewPdfOverride && synctexEnabled
                      ? previewElementActions
                      : []
                  }
                  busyPreviewActionId={busyPreviewActionId}
                  onSelectElement={handleSelectElement}
                  onActivateElement={handleActivateElementWithSwitch}
                  onPreviewAction={handlePreviewAction}
                  onPreviewTextAction={handlePreviewTextAction}
                  onInverseSync={
                    previewPdfOverride ? undefined : handleInverseSyncWithSwitch
                  }
                />
              </div>
            </div>
          </div>
        )}

        {/* Mobile Slide-Over File & Outline Drawer */}
        {mobileFileDrawerOpen && (
          <div className="fixed inset-0 z-50 flex">
            <div
              className="absolute inset-0 bg-[#1A1A1A]/25 backdrop-blur-[1px]"
              onClick={() => setMobileFileDrawerOpen(false)}
            />
            <aside className="relative w-72 max-w-[84vw] h-full bg-[#F3F1EC] shadow-xl flex flex-col min-h-0 overflow-hidden select-none">
              <div className="px-3.5 py-2.5 border-b border-[#E7E5E0] flex items-center justify-between gap-2 bg-[#F9F8F6]">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-[#1A1A1A]">
                    {t("write.manuscript")}
                  </div>
                  <div className="text-[10.5px] font-mono-code text-[#6B6862] truncate">
                    {activeMainFile}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setNewFileOpen((v) => !v)}
                    title={t("write.newFileTitle")}
                    className="p-1.5 rounded hover:bg-[#EAE7E0] text-[#6B6862] cursor-pointer"
                  >
                    <FilePlus className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileFileDrawerOpen(false)}
                    aria-label={t("mobile.close")}
                    className="p-1.5 rounded hover:bg-[#EAE7E0] text-[#6B6862] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {newFileOpen && (
                <form
                  onSubmit={(e) => void handleCreateFile(e)}
                  className="p-2.5 border-b border-[#E7E5E0] bg-white"
                >
                  <input
                    autoFocus
                    value={newFileName}
                    onChange={(e) => setNewFileName(e.target.value)}
                    placeholder={t("write.newFilePlaceholder")}
                    className="w-full px-2.5 py-1.5 rounded border border-[#D6D3CC] bg-white font-mono-code text-[11.5px] outline-none focus:border-[#2B4C7E]"
                  />
                </form>
              )}

              <div
                className="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5"
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest("button")) {
                    // Close drawer after tapping a leaf file
                    const btn = (e.target as HTMLElement).closest("button");
                    if (btn && !btn.querySelector("svg.lucide-folder, svg.lucide-folder-open")) {
                      setMobileFileDrawerOpen(false);
                    }
                  }
                }}
              >
                {renderTreeNodes(tree)}
              </div>

              <div className="border-t border-[#E7E5E0] max-h-[38%] flex flex-col min-h-0 bg-[#F9F8F6]/70">
                <div className="px-3 py-1.5 border-b border-[#E7E5E0] flex items-center justify-between text-[11px] font-semibold text-[#6B6862]">
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <ListTree className="w-3.5 h-3.5" />
                    {t("write.outline")}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setOutlineScope((s) => (s === "file" ? "project" : "file"))
                    }
                    className="px-1.5 py-0.5 rounded border border-[#D6D3CC] bg-white text-[10px] text-[#6B6862] cursor-pointer"
                  >
                    {outlineScope === "file"
                      ? t("write.outlineScopeFile")
                      : t("write.outlineScopeProject")}
                  </button>
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto p-1.5 space-y-0.5">
                  {visibleOutline.map((item, idx) => (
                    <button
                      key={`mob-${item.file}:${item.line}:${idx}`}
                      type="button"
                      onClick={() => {
                        setMobileFileDrawerOpen(false);
                        setMobileSubView("editor");
                        if (item.kind === "input" && item.targetFile) {
                          void openFile(item.targetFile);
                          return;
                        }
                        if (item.file === activeFile) {
                          setActiveImage(null);
                          setJumpTo({
                            file: activeFile,
                            line: item.line,
                            nonce: Date.now(),
                          });
                          handleCursorLineChange(item.line);
                        } else {
                          void openFile(item.file, item.line);
                        }
                      }}
                      style={{ paddingLeft: `${8 + Math.min(item.level, 3) * 10}px` }}
                      className="w-full flex items-center justify-between gap-2 pr-2 py-1.5 rounded text-left text-[11.5px] text-[#4D4B46] hover:bg-[#E8E5DE] cursor-pointer"
                    >
                      <span className="truncate">{item.title}</span>
                      <span className="font-mono-code text-[10px] text-[#8A867E] shrink-0">
                        L{item.line}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </aside>
          </div>
        )}

        {/* Mobile Pi Agent Slide-Over Drawer */}
        {(showPiDrawer || queuedPiFix) && (
          <div className="fixed inset-0 z-50 flex flex-col justify-end">
            <div
              className="absolute inset-0 bg-[#1A1A1A]/30 backdrop-blur-[1px]"
              onClick={() => {
                setQueuedPiFix(null);
                onClosePiDrawer?.();
              }}
            />
            <div className="relative w-full h-[84dvh] bg-white rounded-t-2xl shadow-2xl border-t border-[#E7E5E0] flex flex-col overflow-hidden">
              <div className="px-3.5 py-2 border-b border-[#E7E5E0] bg-[#FAF9F7] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto no-scrollbar">
                  {sidePanels.length > 0 ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setRightTab("pi")}
                        className={`px-2 py-0.5 rounded text-[11.5px] font-medium cursor-pointer shrink-0 ${
                          effectiveRightTab === "pi"
                            ? "bg-white border border-[#E7E5E0] text-[#2B4C7E]"
                            : "text-[#6B6862] hover:text-[#1A1A1A]"
                        }`}
                      >
                        {t("app.piButton")}
                      </button>
                      {sidePanels.map((panel) => {
                        const active = effectiveRightTab === panel.id;
                        return (
                          <button
                            key={`mob-w-${panel.pluginId}:${panel.id}`}
                            type="button"
                            onClick={() => setRightTab(panel.id)}
                            className={`px-2 py-0.5 rounded text-[11.5px] font-medium cursor-pointer shrink-0 ${
                              active
                                ? "bg-white border border-[#E7E5E0] text-[#2B4C7E]"
                                : "text-[#6B6862] hover:text-[#1A1A1A]"
                            }`}
                          >
                            {tx(panel.label)}
                          </button>
                        );
                      })}
                    </>
                  ) : (
                    <>
                      <span className="w-2 h-2 rounded-full bg-[#166534] shrink-0" />
                      <span className="text-[12.5px] font-semibold text-[#1A1A1A] truncate">
                        {t("mobile.piAssistant")} · @{activeFileBasename}
                      </span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setQueuedPiFix(null);
                    onClosePiDrawer?.();
                  }}
                  aria-label={t("mobile.close")}
                  className="p-1 rounded hover:bg-[#EAE7E0] text-[#6B6862] cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-h-0 flex flex-col">
                <div
                  className={
                    effectiveRightTab === "pi"
                      ? "flex-1 min-h-0 flex flex-col"
                      : "hidden"
                  }
                >
                  <PiAgentPanel
                    mode="write"
                    workspaceRoot={workspaceRoot}
                    skills={skills}
                    commands={commands}
                    piStatus={piStatus}
                    activeContextLabel={`@${activeFile}`}
                    activeContextFiles={[activeFile, "references.bib"]}
                    activeTexFile={activeFile}
                    queuedAsk={queuedPiFix}
                    onQueuedAskConsumed={() => setQueuedPiFix(null)}
                    onNavigateReference={handleNavigateReference}
                    onInsertIntoFile={handlePiInsertIntoFile}
                    onOpenModelsSettings={onOpenModelsSettings}
                    onOpenLoginModal={onOpenLoginModal}
                    onWorkspaceMutated={handlePiWorkspaceMutated}
                  />
                </div>
                {activeSidePanel && (
                  <div className="flex-1 min-h-0 flex flex-col">
                    <SidePanelIframe
                      panel={activeSidePanel}
                      pendingHandoff={pendingPanelHandoff}
                      onInsertTex={onInsertTex}
                      onReplaceTex={onReplaceTex}
                      onRefreshWorkspace={onRefreshTree}
                      onOpenModelsSettings={onOpenModelsSettings}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 flex min-h-0 w-full overflow-hidden">
      {/* 1. Left Resizable Rail (File Tree + Single-File Live Outline) */}
      {showLeftRail && (
        <>
          <aside
            style={{ width: `${leftWidth}px` }}
            className="shrink-0 h-full flex flex-col bg-[#F3F1EC] border-r border-[#E7E5E0] select-none min-h-0 overflow-hidden"
          >
            {/* Upper: File Tree */}
            <div className="flex-1 min-h-0 overflow-y-auto py-2.5 px-2">
              <div className="px-2 pb-2 mb-2 border-b border-[#E7E5E0] flex items-center justify-between gap-1">
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-semibold text-[#1A1A1A]">
                    {t("write.manuscript")}
                  </div>
                  {texEntrypoints.length > 1 ? (
                    <select
                      value={activeMainFile}
                      onChange={(e) => {
                        setPreviewPdfOverride(null);
                        void onSelectMainFile(e.target.value);
                      }}
                      className="mt-0.5 w-full text-[11px] font-mono-code text-[#2B4C7E] bg-white border border-[#D6D3CC] rounded px-1 py-0.5 outline-none"
                    >
                      {texEntrypoints.map((ep) => (
                        <option key={ep} value={ep}>
                          {ep}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="text-[11px] font-mono-code text-[#6B6862] truncate">
                      {activeMainFile}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowArtifacts((v) => !v)}
                    title={t("write.toggleArtifactsTitle")}
                    className={`p-1 rounded hover:bg-[#E6E3DC] cursor-pointer ${
                      showArtifacts ? "text-[#2B4C7E]" : "text-[#8A867E]"
                    }`}
                  >
                    {showArtifacts ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewFileOpen((v) => !v)}
                    title={t("write.newFileTitle")}
                    className="p-1 rounded hover:bg-[#E6E3DC] text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
                  >
                    <FilePlus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {newFileOpen && (
                <form onSubmit={(e) => void handleCreateFile(e)} className="px-1 mb-2">
                  <input
                    autoFocus
                    value={newFileName}
                    onChange={(e) => setNewFileName(e.target.value)}
                    placeholder={t("write.newFilePlaceholder")}
                    className="w-full px-2 py-1 text-[11.5px] font-mono-code rounded border border-[#D6D3CC] bg-white outline-none focus:border-[#2B4C7E]"
                  />
                </form>
              )}

              <div className="space-y-0.5">{renderTreeNodes(tree)}</div>
            </div>

            <SplitHandle
              direction="vertical"
              onDelta={(dy) => deltaOutlineHeight(-dy)}
              onReset={resetOutlineHeight}
              title="Drag to resize Outline panel"
            />

            {/* Lower: Live Single-File Outline (double-click divider to reset height) */}
            <div
              style={{ height: `${outlineHeight}px` }}
              className="shrink-0 border-t border-[#E7E5E0] flex flex-col min-h-0 bg-[#EFECE6]/55"
            >
              <div className="px-2.5 py-1.5 border-b border-[#E7E5E0]/80 flex items-center justify-between gap-1 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0 text-[10.5px] font-semibold tracking-wider uppercase text-[#6B6862]">
                  <ListTree className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {outlineScope === "file"
                      ? `${t("write.outline")} · ${activeFileBasename}`
                      : `${t("write.outline")} (${visibleOutline.length})`}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowParagraphs((v) => !v)}
                    title="Show/hide \paragraph entries"
                    className={`px-1 py-0.2 rounded text-[10px] font-mono-code border cursor-pointer ${
                      showParagraphs
                        ? "border-[#D4DFEE] bg-[#EEF3F9] text-[#2B4C7E]"
                        : "border-transparent text-[#8A867E] hover:text-[#1A1A1A]"
                    }`}
                  >
                    ¶
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setOutlineScope((s) => (s === "file" ? "project" : "file"))
                    }
                    className="px-1.5 py-0.2 rounded border border-[#D6D3CC] bg-white hover:bg-[#F9F8F6] text-[10px] text-[#6B6862] cursor-pointer"
                  >
                    {outlineScope === "file"
                      ? t("write.outlineScopeFile")
                      : t("write.outlineScopeProject")}
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto px-1.5 py-1.5 space-y-0.5">
                {visibleOutline.map((item, idx) => {
                  const isActiveHeading = idx === activeOutlineIdx;
                  const indent = Math.min(item.level, 4);
                  return (
                    <button
                      key={`${item.file}:${item.line}:${idx}`}
                      type="button"
                      onClick={() => {
                        if (item.kind === "input" && item.targetFile) {
                          void openFile(item.targetFile);
                          return;
                        }
                        if (item.file === activeFile) {
                          setActiveImage(null);
                          setJumpTo({
                            file: activeFile,
                            line: item.line,
                            nonce: Date.now(),
                          });
                          handleCursorLineChange(item.line);
                        } else {
                          void openFile(item.file, item.line);
                        }
                      }}
                      title={`${item.file}:${item.line} — ${item.title}`}
                      style={{ paddingLeft: `${6 + indent * 9}px` }}
                      className={`w-full flex items-center justify-between gap-1.5 pr-1.5 py-1 rounded text-left text-[11.5px] cursor-pointer ${
                        isActiveHeading
                          ? "bg-white border border-[#E7E5E0] text-[#2B4C7E] font-medium"
                          : item.kind === "input"
                            ? "text-[#8A867E] italic hover:bg-[#E8E5DE]"
                            : "text-[#4D4B46] hover:bg-[#E8E5DE] hover:text-[#1A1A1A]"
                      }`}
                    >
                      <span className="truncate">{item.title}</span>
                      <span className="font-mono-code text-[9.5px] text-[#9A968E] shrink-0">
                        L{item.line}
                      </span>
                    </button>
                  );
                })}
                {visibleOutline.length === 0 && (
                  <div className="px-2 py-2 text-[11px] text-[#8A867E]">
                    {t("write.noSections")}
                  </div>
                )}
              </div>
            </div>
          </aside>

          <SplitHandle
            direction="horizontal"
            onDelta={deltaLeftWidth}
            onReset={resetLeftWidth}
            title="Drag to resize left sidebar"
          />
        </>
      )}

      {/* 2. Center LaTeX Editor (or Inline Image Preview) + Diagnostics Strip */}
      <div className="flex-1 min-w-[260px] h-full flex flex-col">
        {activeImage ? (
          <div className="flex-1 min-h-0 flex flex-col bg-[#EFECE6]">
            <div className="h-9 px-3 bg-white border-b border-[#E7E5E0] flex items-center justify-between text-[12px]">
              <span className="font-mono-code text-[#1A1A1A]">{activeImage}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImageZoom(1)}
                  className="px-2 py-0.5 rounded border border-[#E7E5E0] bg-[#FAF9F7] hover:bg-[#F3F1EC] font-mono-code text-[11px] text-[#6B6862] cursor-pointer"
                >
                  {Math.round(imageZoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setActiveImage(null)}
                  className="px-2.5 py-1 rounded border border-[#D6D3CC] bg-white hover:bg-[#F3F1EC] text-[11.5px] text-[#1A1A1A] cursor-pointer"
                >
                  ← {activeFileBasename}
                </button>
              </div>
            </div>
            <div
              ref={imageContainerRef}
              className="flex-1 min-h-0 overflow-auto p-6 flex items-center justify-center"
            >
              <img
                src={`/api/raw?path=${encodeURIComponent(activeImage)}`}
                alt={activeImage}
                style={
                  imageZoom !== 1
                    ? {
                        transform: `scale(${imageZoom})`,
                        transformOrigin: "center center",
                      }
                    : undefined
                }
                className="max-w-full max-h-full bg-white border border-[#DFDCD5] shadow-xs rounded transition-transform duration-75"
              />
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0">
            <LatexEditor
              filePath={activeFile}
              content={content}
              dirty={dirty}
              skills={skills}
              jumpTo={jumpTo}
              onChange={setContent}
              onSave={handleSave}
              onCursorLineChange={handleCursorLineChange}
              onOpenModelsSettings={onOpenModelsSettings}
            />
          </div>
        )}

        {lastCompile && !lastCompile.ok && showDiagnostics && (
          <div className="border-t border-[#E7E5E0] bg-[#FDF9F8] px-4 py-2 max-h-40 overflow-y-auto shrink-0">
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[#B42318]">
                <AlertCircle className="w-3.5 h-3.5" />
                <span>
                  {(errorDiagnostics.length || 1) === 1
                    ? t("write.compileFailedOne", { count: errorDiagnostics.length || 1 })
                    : t("write.compileFailedMany", { count: errorDiagnostics.length || 1 })}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleFixWithPi}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" />
                  {t("write.fixWithPi")}
                </button>
                <button
                  type="button"
                  onClick={() => setShowDiagnostics(false)}
                  className="text-[11px] text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
                >
                  {t("write.dismiss")}
                </button>
              </div>
            </div>
            <div className="space-y-1">
              {(errorDiagnostics.length > 0
                ? errorDiagnostics
                : lastCompile.diagnostics
              ).map((d, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => void openFile(d.file, d.line)}
                  className="w-full text-left font-mono-code text-[11px] text-[#1A1A1A] hover:underline block cursor-pointer"
                >
                  <span className="text-[#B42318]">
                    {d.file}:{d.line}
                  </span>{" "}
                  {d.message}
                </button>
              ))}
              {lastCompile.diagnostics.length === 0 && (
                <pre className="font-mono-code text-[11px] text-[#6B6862] whitespace-pre-wrap">
                  {lastCompile.rawLog.slice(-600)}
                </pre>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 3. Right Resizable Live PDF Preview Pane */}
      {showPdfPane && (
        <>
          <SplitHandle
            direction="horizontal"
            onDelta={(dx) => deltaPdfWidth(-dx)}
            onReset={resetPdfWidth}
            title="Drag to resize PDF preview"
          />
          <div
            style={{ width: `${pdfWidth}px` }}
            className="shrink-0 min-w-[260px] h-full border-l border-[#E7E5E0] flex flex-col min-h-0"
          >
            {(previewPdfOverride || (onOpenReadPdf && pdfReady)) && (
              <div className="h-8 px-3 bg-[#FAF9F7] border-b border-[#E7E5E0] flex items-center justify-between gap-2 text-[11.5px] shrink-0">
                <span className="font-mono-code text-[#6B6862] truncate">
                  {previewPdfOverride || `${activeMainFile.replace(/\.tex$/i, "")}.pdf`}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {previewPdfOverride && (
                    <button
                      type="button"
                      onClick={() => setPreviewPdfOverride(null)}
                      className="text-[11px] text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
                    >
                      ↺ {activeMainFile}
                    </button>
                  )}
                  {onOpenReadPdf && (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenReadPdf(
                          previewPdfOverride ||
                            `${activeMainFile.replace(/\.tex$/i, "")}.pdf`,
                        )
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2B4C7E] hover:underline cursor-pointer"
                    >
                      <BookOpen className="w-3 h-3" />
                      {t("write.openInRead")}
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="flex-1 min-h-0 relative">
              {actionNotice && (
                <div
                  className={`absolute top-3 left-1/2 -translate-x-1/2 z-30 px-3 py-1 rounded-full border text-[11.5px] shadow-sm pointer-events-none ${
                    actionNotice.isError
                      ? "bg-[#FEF2F2] border-[#FECACA] text-[#B42318]"
                      : "bg-[#FFFFFF] border-[#DFDDD6] text-[#1A1A1A]"
                  }`}
                >
                  {actionNotice.message}
                </div>
              )}
              <PdfViewer
                mode="preview"
                pdfUrl={effectivePdfUrl}
                reloadToken={pdfReloadToken}
                emptyLabel={t("write.pdfEmpty")}
                synctexHighlight={!previewPdfOverride && synctexEnabled ? synctexMatch : null}
                semanticElements={!previewPdfOverride && synctexEnabled ? semanticElements : []}
                selectedElementId={!previewPdfOverride && synctexEnabled ? selectedElementId : null}
                previewActions={!previewPdfOverride && synctexEnabled ? previewElementActions : []}
                busyPreviewActionId={busyPreviewActionId}
                onSelectElement={handleSelectElement}
                onActivateElement={handleActivateElementWithSwitch}
                onPreviewAction={handlePreviewAction}
                onPreviewTextAction={handlePreviewTextAction}
                onInverseSync={
                  previewPdfOverride ? undefined : handleInverseSyncWithSwitch
                }
              />
            </div>
          </div>
        </>
      )}

      {/* 4. Toggleable Resizable Right Sidebar (Pi + Side Panels) */}
      {(showPiDrawer || queuedPiFix) && (
        <>
          <SplitHandle
            direction="horizontal"
            onDelta={(dx) => deltaPiWidth(-dx)}
            onReset={resetPiWidth}
            title="Drag to resize Pi drawer"
          />
          <div
            style={{ width: `${piWidth}px` }}
            className="shrink-0 h-full flex flex-col min-h-0 bg-white border-l border-[#E7E5E0]"
          >
            {sidePanels.length > 0 && (
              <div className="h-8 px-2 border-b border-[#E7E5E0] bg-[#FAF9F7] flex items-center justify-between gap-1.5 shrink-0">
                <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
                  <button
                    type="button"
                    onClick={() => setRightTab("pi")}
                    className={`px-2 py-0.5 rounded text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                      effectiveRightTab === "pi"
                        ? "bg-white border border-[#E7E5E0] text-[#2B4C7E]"
                        : "text-[#6B6862] hover:text-[#1A1A1A]"
                    }`}
                  >
                    {t("app.piButton")}
                  </button>
                  {sidePanels.map((panel) => {
                    const active = effectiveRightTab === panel.id;
                    return (
                      <button
                        key={`w-${panel.pluginId}:${panel.id}`}
                        type="button"
                        onClick={() => setRightTab(panel.id)}
                        title={
                          panel.description
                            ? tx(panel.description)
                            : tx(panel.label)
                        }
                        className={`px-2 py-0.5 rounded text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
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
                {onClosePiDrawer && (
                  <button
                    type="button"
                    onClick={onClosePiDrawer}
                    aria-label={t("mobile.close")}
                    className="p-0.5 rounded text-[#8A867E] hover:text-[#1A1A1A] hover:bg-[#EAE7E0] cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
            <div
              className={
                effectiveRightTab === "pi"
                  ? "flex-1 min-h-0 flex flex-col"
                  : "hidden"
              }
            >
              <PiAgentPanel
                mode="write"
                workspaceRoot={workspaceRoot}
                skills={skills}
                commands={commands}
                piStatus={piStatus}
                activeContextLabel={`@${activeFile}`}
                activeContextFiles={[activeFile, "references.bib"]}
                activeTexFile={activeFile}
                queuedAsk={queuedPiFix}
                onQueuedAskConsumed={() => setQueuedPiFix(null)}
                onNavigateReference={handleNavigateReference}
                onInsertIntoFile={handlePiInsertIntoFile}
                onOpenModelsSettings={onOpenModelsSettings}
                onOpenLoginModal={onOpenLoginModal}
                onWorkspaceMutated={handlePiWorkspaceMutated}
              />
            </div>
            {activeSidePanel && (
              <div className="flex-1 min-h-0 flex flex-col">
                <SidePanelIframe
                  panel={activeSidePanel}
                  pendingHandoff={pendingPanelHandoff}
                  onInsertTex={onInsertTex}
                  onReplaceTex={onReplaceTex}
                  onRefreshWorkspace={onRefreshTree}
                  onOpenModelsSettings={onOpenModelsSettings}
                />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
