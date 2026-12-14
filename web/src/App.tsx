import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Blocks,
  BookOpen,
  ChevronDown,
  FolderOpen,
  FolderSearch,
  History,
  Home,
  Languages,
  Palette,
  PanelLeft,
  PanelRight,
  PenTool,
  Pin,
  RefreshCw,
  Settings2,
  StickyNote,
  XCircle,
} from "lucide-react";
import { relocateSemanticRange } from "../../sdk/latex-semantics";
import { api } from "./api/client";
import { NetworkStatusTag } from "./components/NetworkStatusTag";
import { useNetwork } from "./network/NetworkContext";
import type {
  BlockHandoffPayload,
  CompileResult,
  FileTreeNode,
  OutlineItem,
  PiLoginRequest,
  PiStatus,
  PluginInfoSnapshot,
  PreviewElementActionContribution,
  PublicConfig,
  ReaderAnnotationActionContribution,
  ReaderSidePanelContribution,
  ReplaceTexRequest,
  RuntimeInfo,
  SkillItem,
  SourceJumpTarget,
  StatusPillContribution,
  UIContributions,
  WorkspaceBlockContribution,
  WorkspaceInfo,
  WorkspaceMode,
} from "./types";
import { MobileBottomNav, MobileTopBar } from "./components/MobileChrome";
import { OpenProjectModal } from "./components/OpenProjectModal";
import { PiLoginModal } from "./components/PiLoginModal";
import { PluginSurfaceFrame } from "./components/PluginSurfaceFrame";
import { ThemeQuickPicker } from "./components/ThemeQuickPicker";
import { I18nContext, createI18n } from "./i18n/I18nContext";
import { LayoutProvider, useLayout } from "./layout/LayoutContext";
import { ThemeProvider } from "./theme/ThemeContext";
import { ZoomProvider } from "./zoom/ZoomContext";
import { WriteStudio } from "./views/WriteStudio";
import { ReadStudio } from "./views/ReadStudio";
import { ExtensionsHub, type HubSection } from "./views/ExtensionsHub";
import { WelcomeView } from "./views/WelcomeView";

function AdaptiveShell({
  desktopHeader,
  mobileTopBar,
  mobileBottomNav,
  children,
}: {
  desktopHeader: ReactNode;
  mobileTopBar: ReactNode;
  mobileBottomNav: ReactNode;
  children: ReactNode;
}) {
  const { isMobile } = useLayout();
  return (
    <div className="h-[100dvh] w-screen flex flex-col overflow-hidden bg-[#F9F8F6] text-[#1A1A1A]">
      {isMobile ? mobileTopBar : desktopHeader}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {children}
      </div>
      {isMobile && mobileBottomNav}
    </div>
  );
}

function BlockIcon({ icon }: { icon?: string }) {
  if (icon === "book-open") return <BookOpen className="w-3.5 h-3.5" />;
  if (icon === "pen-tool") return <PenTool className="w-3.5 h-3.5" />;
  if (icon === "palette") return <Palette className="w-3.5 h-3.5" />;
  if (icon === "sticky-note") return <StickyNote className="w-3.5 h-3.5" />;
  if (icon === "languages") return <Languages className="w-3.5 h-3.5" />;
  if (icon === "history") return <History className="w-3.5 h-3.5" />;
  return <Blocks className="w-3.5 h-3.5" />;
}

export function App() {
  const [mode, setMode] = useState<WorkspaceMode>("welcome");
  const [hubSection, setHubSection] = useState<HubSection>("skills");
  const [showBlocksMenu, setShowBlocksMenu] = useState(false);
  const [showProjectMenu, setShowProjectMenu] = useState(false);
  const [showThemePicker, setShowThemePicker] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [mobileReadTitle, setMobileReadTitle] = useState<string | null>(null);
  const [mobileLibraryTrigger, setMobileLibraryTrigger] = useState(0);
  const projectMenuRef = useRef<HTMLDivElement | null>(null);

  const [workspaceInfo, setWorkspaceInfo] = useState<WorkspaceInfo>({
    hasWorkspace: false,
    workspaceRoot: null,
    workspaceName: null,
    samplePaperPath: "",
    recentWorkspaces: [],
    texEntrypoints: [],
    activeMainFile: "main.tex",
    defaultOpenFile: "main.tex",
    bibFiles: [],
    rootPdfs: [],
  });
  const [openProjectModal, setOpenProjectModal] = useState(false);
  const [loginModal, setLoginModal] = useState<{
    open: boolean;
    mode: "login" | "logout";
    providerId?: string;
    authType?: "oauth" | "api_key";
    query?: string;
  }>({ open: false, mode: "login" });
  const [tree, setTree] = useState<FileTreeNode[]>([]);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [plugins, setPlugins] = useState<PluginInfoSnapshot[]>([]);
  const [commands, setCommands] = useState<
    Array<{ pluginId: string; name: string; description: string; usage?: string }>
  >([]);
  const [ui, setUi] = useState<UIContributions>({
    statusPills: [],
    readerActions: [],
    editorActions: [],
    workspaceBlocks: [],
    settingsSchemas: [],
    localePacks: [],
    localeFragments: [],
    resolvedLocale: null,
    themePacks: [],
    themes: [],
    resolvedTheme: null,
    slots: {},
    slotDefinitions: [],
  });
  const i18n = useMemo(() => createI18n(ui.resolvedLocale), [ui.resolvedLocale]);

  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeInfo | null>(null);

  useEffect(() => {
    document.documentElement.lang = i18n.locale;
    const baseTitle = i18n.t("app.title");
    if (runtimeInfo?.env === "dev") {
      document.title = `[DEV] ${baseTitle}`;
    } else if (runtimeInfo?.env === "release") {
      const tag = runtimeInfo.label || `v${runtimeInfo.version}`;
      document.title = `${baseTitle} (${tag})`;
    } else {
      document.title = baseTitle;
    }
  }, [i18n, runtimeInfo]);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [piStatus, setPiStatus] = useState<PiStatus | null>(null);

  const [showLeftRail, setShowLeftRail] = useState(true);
  const [showPdfPane, setShowPdfPane] = useState(true);
  const [showPiDrawer, setShowPiDrawer] = useState(false);
  const [writeRightTab, setWriteRightTab] = useState<string>("pi");
  const [requestedWriteFile, setRequestedWriteFile] = useState<{
    path: string;
    nonce: number;
    jumpTarget?: Omit<SourceJumpTarget, "file" | "nonce">;
  } | null>(null);
  const [pendingBlockHandoff, setPendingBlockHandoff] =
    useState<BlockHandoffPayload | null>(null);
  const [requestedReadPaperId, setRequestedReadPaperId] = useState<string | null>(
    null,
  );

  const [pdfReady, setPdfReady] = useState(false);
  const [pdfReloadToken, setPdfReloadToken] = useState(1);
  const [lastCompile, setLastCompile] = useState<CompileResult | null>(null);
  const [runningPillId, setRunningPillId] = useState<string | null>(null);

  const refreshTreeAndOutline = useCallback(
    async (mainOverride?: string, hasWs = workspaceInfo.hasWorkspace) => {
      if (!hasWs) {
        setTree([]);
        setOutline([]);
        return;
      }
      const [filesRes, outlineRes] = await Promise.all([
        api.getFiles().catch(() => ({ tree: [] })),
        api
          .getOutline({
            main: mainOverride || workspaceInfo.activeMainFile || "main.tex",
            scope: "project",
          })
          .catch(() => ({ outline: [] })),
      ]);
      setTree(filesRes.tree);
      setOutline(outlineRes.outline);
    },
    [workspaceInfo.activeMainFile, workspaceInfo.hasWorkspace],
  );

  const refreshAll = useCallback(async () => {
    const [healthRes, wsRes, skillsRes, pluginsRes, cfgRes, piRes, compileRes] =
      await Promise.all([
        api.getHealth().catch(() => null),
        api.getWorkspace().catch(() => null),
        api.getSkills().catch(() => ({ skills: [] })),
        api.getPlugins().catch(() => null),
        api.getConfig().catch(() => null),
        api.getPiStatus().catch(() => null),
        api.getCompileStatus().catch(() => null),
      ]);

    if (healthRes?.runtime) {
      setRuntimeInfo(healthRes.runtime);
    }

    if (wsRes) {
      setWorkspaceInfo(wsRes);
      if (!wsRes.hasWorkspace) {
        setMode((cur) => (cur === "extensions" ? "extensions" : "welcome"));
      } else {
        setMode((cur) => (cur === "welcome" ? "write" : cur));
      }
    }
    setSkills(skillsRes.skills);
    if (pluginsRes) {
      setPlugins(pluginsRes.plugins);
      setUi(pluginsRes.ui);
      setCommands(pluginsRes.commands);
    }
    if (cfgRes) setConfig(cfgRes);
    if (piRes) setPiStatus(piRes);
    if (compileRes) {
      setPdfReady(compileRes.pdfReady);
      setLastCompile(compileRes.lastCompile);
    }
    await refreshTreeAndOutline(
      wsRes?.activeMainFile,
      Boolean(wsRes?.hasWorkspace),
    );
  }, [refreshTreeAndOutline]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Global Cmd+O / Ctrl+O shortcut to open project folder modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "o") {
        e.preventDefault();
        setOpenProjectModal(true);
        setShowProjectMenu(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Theme Quick Picker shortcuts (Alt+Shift+T anywhere, or Cmd/Ctrl+K then T outside editor/inputs)
  useEffect(() => {
    if (!ui.resolvedTheme) {
      setShowThemePicker(false);
      return;
    }

    let chordArmed = false;
    let chordTimer: number | null = null;
    const clearChord = () => {
      chordArmed = false;
      if (chordTimer !== null) {
        window.clearTimeout(chordTimer);
        chordTimer = null;
      }
    };

    const isEditableTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      if (target.closest(".cm-editor")) return true;
      const tag = target.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target.isContentEditable
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (e.altKey && e.shiftKey && key === "t") {
        e.preventDefault();
        clearChord();
        setShowThemePicker((v) => !v);
        return;
      }

      if (chordArmed) {
        clearChord();
        if (!e.metaKey && !e.ctrlKey && !e.altKey && key === "t") {
          e.preventDefault();
          setShowThemePicker((v) => !v);
          return;
        }
      }

      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        key === "k" &&
        !isEditableTarget(e.target)
      ) {
        e.preventDefault();
        chordArmed = true;
        chordTimer = window.setTimeout(clearChord, 1200);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearChord();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [ui.resolvedTheme]);

  // Close project dropdown on outside click
  useEffect(() => {
    if (!showProjectMenu) return;
    const onDocClick = (e: MouseEvent) => {
      if (
        projectMenuRef.current &&
        !projectMenuRef.current.contains(e.target as Node)
      ) {
        setShowProjectMenu(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [showProjectMenu]);

  const { subscribeSse } = useNetwork();
  const treeRefreshTimerRef = useRef<number | null>(null);
  const scheduleTreeAndOutlineRefresh = useCallback(() => {
    if (treeRefreshTimerRef.current !== null) {
      window.clearTimeout(treeRefreshTimerRef.current);
    }
    treeRefreshTimerRef.current = window.setTimeout(() => {
      treeRefreshTimerRef.current = null;
      void refreshTreeAndOutline();
    }, 200);
  }, [refreshTreeAndOutline]);

  useEffect(() => {
    return () => {
      if (treeRefreshTimerRef.current !== null) {
        window.clearTimeout(treeRefreshTimerRef.current);
      }
    };
  }, []);

  // Subscribe to kernel SSE live updates (shared single EventSource)
  useEffect(() => {
    return subscribeSse((msg) => {
      if (msg.type === "file:changed" || msg.type === "file:saved") {
        scheduleTreeAndOutlineRefresh();
      } else if (msg.type === "workspace:switched") {
        void refreshAll();
        setPdfReloadToken((n) => n + 1);
      } else if (msg.type === "workspace:closed") {
        setMode("welcome");
        void refreshAll();
      } else if (msg.type === "compile:done") {
        const res = msg.payload as CompileResult;
        setLastCompile(res);
        if (res.ok && res.pdfPath) {
          setPdfReady(true);
          setPdfReloadToken((n) => n + 1);
        }
      } else if (msg.type === "pi:auth-updated") {
        void api.getPiStatus().then(setPiStatus).catch(() => {});
      } else if (msg.type === "plugins:updated") {
        const data = msg.payload as {
          plugins?: PluginInfoSnapshot[];
          ui?: UIContributions;
        };
        if (data.plugins) setPlugins(data.plugins);
        if (data.ui) setUi(data.ui);
        void api.getConfig().then(setConfig).catch(() => {});
        void api.getPiStatus().then(setPiStatus).catch(() => {});
      } else if (msg.type === "ui:pill") {
        const data = msg.payload as {
          pluginId: string;
          pill: StatusPillContribution;
        };
        setUi((prev) => ({
          ...prev,
          statusPills: prev.statusPills.map((p) =>
            p.pluginId === data.pluginId && p.id === data.pill.id
              ? { ...data.pill, pluginId: data.pluginId }
              : p,
          ),
        }));
      }
    });
  }, [subscribeSse, scheduleTreeAndOutlineRefresh, refreshAll]);

  const handleOpenWorkspace = async (absPath: string) => {
    await api.switchWorkspace(absPath);
    setRequestedWriteFile(null);
    setPendingBlockHandoff(null);
    setRequestedReadPaperId(null);
    setMode("write");
    await refreshAll();
    setPdfReloadToken((n) => n + 1);
  };

  const handleCloseWorkspace = async () => {
    await api.closeWorkspace();
    setRequestedWriteFile(null);
    setPendingBlockHandoff(null);
    setRequestedReadPaperId(null);
    setPdfReady(false);
    setLastCompile(null);
    setMode("welcome");
    await refreshAll();
  };

  const handlePillClick = async (pill: StatusPillContribution) => {
    if (pill.clientAction === "open-theme-picker") {
      setShowThemePicker(true);
      return;
    }
    if (pill.clientAction?.startsWith("open-block:")) {
      const blockId = pill.clientAction.slice("open-block:".length);
      if (blockId) setMode(`block:${blockId}` as WorkspaceMode);
      return;
    }
    if (!pill.actionRoute || runningPillId === pill.id) return;
    setRunningPillId(pill.id);
    try {
      const res = await api.callPluginRoute<CompileResult>(
        pill.actionRoute,
        "POST",
        {},
      );
      if (res && typeof res === "object" && "ok" in res && "durationMs" in res) {
        setLastCompile(res);
        if (res.ok && res.pdfPath) {
          setPdfReady(true);
          setPdfReloadToken((n) => n + 1);
        }
      } else {
        await refreshAll();
      }
    } catch {
      // status pill error reflected via SSE
    } finally {
      setRunningPillId(null);
    }
  };

  const synctexPluginActive = plugins.some(
    (p) => p.id === "synctex-bridge" && p.enabled,
  );
  const compilerSettings = config?.pluginSettings?.["tectonic-compiler"] || {};
  const synctexEnabled =
    synctexPluginActive && (compilerSettings.synctex as boolean | undefined) !== false;

  const openModelsSettings = () => {
    setHubSection("models");
    setMode("extensions");
  };

  const openLoginModal = useCallback((opts?: PiLoginRequest) => {
    setLoginModal({
      open: true,
      mode: opts?.mode ?? "login",
      providerId: opts?.providerId,
      authType: opts?.authType,
      query: opts?.query,
    });
  }, []);

  const hasWs = workspaceInfo.hasWorkspace;
  const recentList = workspaceInfo.recentWorkspaces || config?.recentWorkspaces || [];
  const pinnedBlocks = ui.workspaceBlocks.filter((b) => b.pinned);
  const activeBlock: WorkspaceBlockContribution | undefined =
    mode.startsWith("block:")
      ? ui.workspaceBlocks.find((b) => `block:${b.id}` === mode)
      : undefined;

  const readerAnnotationActions = useMemo(
    () =>
      (ui.slots?.["reader.annotation-actions"] || []).map((c) => ({
        ...(c.data as unknown as ReaderAnnotationActionContribution),
        pluginId: c.pluginId,
      })),
    [ui.slots],
  );

  const readerSidePanels = useMemo(
    () =>
      (ui.slots?.["reader.side-panels"] || []).map((c) => ({
        ...(c.data as unknown as ReaderSidePanelContribution),
        pluginId: c.pluginId,
      })),
    [ui.slots],
  );

  const writeSidePanels = useMemo(
    () =>
      (ui.slots?.["write.side-panels"] || []).map((c) => ({
        ...(c.data as unknown as ReaderSidePanelContribution),
        pluginId: c.pluginId,
      })),
    [ui.slots],
  );

  const previewElementActions = useMemo<PreviewElementActionContribution[]>(() => {
    if (!synctexEnabled) return [];
    return (ui.slots?.["preview.element-actions"] || []).map((c) => {
      const data = c.data as unknown as PreviewElementActionContribution;
      return {
        ...data,
        id: data.id || c.id,
        pluginId: c.pluginId,
        priority: c.priority,
      };
    });
  }, [synctexEnabled, ui.slots]);

  const handleOpenBlockHandoff = useCallback(
    (payload: BlockHandoffPayload) => {
      if (!ui.workspaceBlocks.some((b) => b.id === payload.targetBlockId)) {
        return;
      }
      setPendingBlockHandoff(payload);
      setMode(`block:${payload.targetBlockId}` as WorkspaceMode);
    },
    [ui.workspaceBlocks],
  );

  const isPermittedSurfaceWriteTarget = useCallback((file: string): boolean => {
    if (!file || typeof file !== "string") return false;
    const trimmed = file.trim();
    if (!trimmed || trimmed.startsWith("/") || trimmed.includes("\\")) return false;
    const parts = trimmed.split("/").filter(Boolean);
    if (parts.length === 0) return false;
    if (parts.some((seg) => seg === "." || seg === "..")) return false;
    if (
      parts[0] === ".paperpi" ||
      parts[0] === ".pi" ||
      parts[0] === ".git" ||
      parts[0] === ".gemini-task"
    ) {
      return false;
    }
    return /\.(?:tex|ltx|bib|sty|cls|md|txt|bbl|tikz|csv|tsv)$/i.test(trimmed);
  }, []);

  const handleReplaceTexFromSurface = useCallback(
    async (req: ReplaceTexRequest) => {
      if (!isPermittedSurfaceWriteTarget(req.file)) {
        console.warn("[paperpi] Rejected surface replace-tex target:", req.file);
        return;
      }
      const existing = await api.getFile(req.file);
      const relocated = relocateSemanticRange(existing.content, {
        file: req.file,
        startLine: req.startLine,
        endLine: req.endLine,
        kind: req.elementKind,
        fingerprint: req.fingerprint,
      });
      const updated =
        existing.content.slice(0, relocated.fromOffset) +
        req.newSnippet +
        existing.content.slice(relocated.toOffset);
      await api.saveFile(req.file, updated);
      await refreshTreeAndOutline();
      setPendingBlockHandoff(null);
      if (req.navigateToWrite !== false) {
        const lineCount = Math.max(1, req.newSnippet.split("\n").length);
        const endLine = relocated.startLine + lineCount - 1;
        setRequestedWriteFile({
          path: req.file,
          nonce: Date.now(),
          jumpTarget: {
            line: relocated.startLine,
            startLine: relocated.startLine,
            endLine,
            select: true,
            elementKind: req.elementKind,
          },
        });
        setMode("write");
      }
    },
    [isPermittedSurfaceWriteTarget, refreshTreeAndOutline],
  );

  const handleNavigateFromSurface = useCallback(
    ({ mode: nextMode, paperId, file }: { mode: string; paperId?: string; file?: string }) => {
      if (paperId) setRequestedReadPaperId(paperId);
      if (file) setRequestedWriteFile({ path: file, nonce: Date.now() });
      if (nextMode === "write" || nextMode === "read" || nextMode === "extensions") {
        setMode(nextMode);
      } else {
        setMode(`block:${nextMode}` as WorkspaceMode);
      }
    },
    [],
  );

  const handleInsertTexFromSurface = useCallback(
    async ({
      file,
      snippet,
      navigateToWrite,
    }: {
      file: string;
      snippet: string;
      navigateToWrite?: boolean;
    }) => {
      if (!isPermittedSurfaceWriteTarget(file)) {
        console.warn("[paperpi] Rejected surface insert-tex target:", file);
        return;
      }
      const existing = await api.getFile(file).catch(() => ({ content: "" }));
      const next = existing.content.trimEnd()
        ? `${existing.content.trimEnd()}\n\n${snippet}\n`
        : `${snippet}\n`;
      await api.saveFile(file, next);
      await refreshTreeAndOutline();
      if (navigateToWrite) {
        setRequestedWriteFile({ path: file, nonce: Date.now() });
        setMode("write");
      }
    },
    [isPermittedSurfaceWriteTarget, refreshTreeAndOutline],
  );

  const primaryActionPill = useMemo(
    () =>
      ui.statusPills.find((p) => Boolean(p.actionRoute?.endsWith("/compile"))) ??
      ui.statusPills.find((p) => Boolean(p.actionRoute)),
    [ui.statusPills],
  );

  const desktopHeader = (
    <header className="h-10 px-3 border-b border-[#E7E5E0] bg-[#F9F8F6] flex items-center justify-between gap-4 shrink-0 z-20 select-none">
        {/* Left: Brand & VS Code Project Menu */}
        <div className="flex items-center gap-2 min-w-0" ref={projectMenuRef}>
          <button
            type="button"
            onClick={() => setMode("welcome")}
            title={i18n.t("menu.welcomeScreen")}
            className="flex items-center gap-1.5 hover:opacity-80 cursor-pointer"
          >
            <span className="font-serif-paper text-[17px] font-semibold text-[#2B4C7E] leading-none">
              π
            </span>
            <span className="text-[13.5px] font-semibold tracking-tight text-[#1A1A1A]">
              PaperPi
            </span>
          </button>
          {runtimeInfo && (
            <span
              title={
                runtimeInfo.env === "dev"
                  ? `DEV · Web :${runtimeInfo.webPort || 5173} · API :${runtimeInfo.port} · State: ${runtimeInfo.stateDir}`
                  : `RELEASE ${runtimeInfo.releaseId || `v${runtimeInfo.version}`} · Port :${runtimeInfo.port}${runtimeInfo.commit ? ` · ${runtimeInfo.commit}` : ""}${runtimeInfo.builtAt ? ` · ${runtimeInfo.builtAt}` : ""}`
              }
              className={`px-1.5 py-px rounded text-[10px] font-mono-code font-semibold tracking-wide shrink-0 ${
                runtimeInfo.env === "dev"
                  ? "bg-amber-100 text-amber-800 border border-amber-300/80"
                  : "bg-emerald-50 text-emerald-800 border border-emerald-200/90"
              }`}
            >
              {runtimeInfo.env === "dev"
                ? "DEV"
                : runtimeInfo.label || `v${runtimeInfo.version}`}
            </span>
          )}
          <span className="text-[#C4C0B8] text-xs">/</span>

          <div className="relative min-w-0">
            <button
              type="button"
              onClick={() => setShowProjectMenu((v) => !v)}
              title={i18n.t("app.openProjectTitle")}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded hover:bg-[#EAE7E0] text-[12px] font-medium text-[#6B6862] hover:text-[#1A1A1A] min-w-0 transition-colors cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
              <span className="truncate">
                {workspaceInfo.workspaceName || i18n.t("app.noProject")}
              </span>
              <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />
            </button>

            {showProjectMenu && (
              <div className="absolute left-0 top-8 w-72 rounded-lg border border-[#D6D3CC] bg-white shadow-lg py-1.5 z-50 text-[12px]">
                <button
                  type="button"
                  onClick={async () => {
                    setShowProjectMenu(false);
                    try {
                      const res = await api.pickFolder();
                      if (res.cancelled) return;
                      if (res.unsupported || !res.path) {
                        setOpenProjectModal(true);
                        return;
                      }
                      await handleOpenWorkspace(res.path);
                    } catch {
                      setOpenProjectModal(true);
                    }
                  }}
                  className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[#F3F1EC] text-[#1A1A1A] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <FolderOpen className="w-3.5 h-3.5 text-[#2B4C7E]" />
                    {i18n.t("menu.openFolder")}
                  </span>
                  <span className="font-mono-code text-[10.5px] text-[#8A867E]">⌘O</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowProjectMenu(false);
                    setOpenProjectModal(true);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#F3F1EC] text-[#1A1A1A] cursor-pointer"
                >
                  <FolderSearch className="w-3.5 h-3.5 text-[#6B6862]" />
                  <span>{i18n.t("menu.browsePath")}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowProjectMenu(false);
                    setMode("welcome");
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#F3F1EC] text-[#1A1A1A] cursor-pointer"
                >
                  <Home className="w-3.5 h-3.5 text-[#6B6862]" />
                  <span>{i18n.t("menu.welcomeScreen")}</span>
                </button>

                {recentList.length > 0 && (
                  <>
                    <div className="my-1 border-t border-[#E7E5E0]" />
                    <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#8A867E]">
                      {i18n.t("menu.recentHeading")}
                    </div>
                    {recentList.slice(0, 6).map((r) => (
                      <button
                        key={r.path}
                        type="button"
                        onClick={() => {
                          setShowProjectMenu(false);
                          void handleOpenWorkspace(r.path);
                        }}
                        className={`w-full px-3 py-1.5 text-left hover:bg-[#F3F1EC] cursor-pointer ${
                          r.path === workspaceInfo.workspaceRoot
                            ? "bg-[#EEF3F9]/70 text-[#2B4C7E] font-medium"
                            : "text-[#1A1A1A]"
                        }`}
                      >
                        <div className="truncate">{r.name}</div>
                        <div className="text-[10.5px] font-mono-code text-[#8A867E] truncate">
                          {r.path}
                        </div>
                      </button>
                    ))}
                  </>
                )}

                {hasWs && (
                  <>
                    <div className="my-1 border-t border-[#E7E5E0]" />
                    <button
                      type="button"
                      onClick={() => {
                        setShowProjectMenu(false);
                        void handleCloseWorkspace();
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#FDECEC] text-[#B42318] cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>{i18n.t("menu.closeFolder")}</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Center: Mode Tabs */}
        <nav aria-label={i18n.t("app.navAria")} className="flex items-center gap-5 h-full">
          {!hasWs && (
            <button
              type="button"
              onClick={() => setMode("welcome")}
              className={`h-full px-1 flex items-center text-[12.5px] border-b-2 transition-colors cursor-pointer ${
                mode === "welcome"
                  ? "border-[#2B4C7E] text-[#2B4C7E] font-medium"
                  : "border-transparent text-[#6B6862] hover:text-[#1A1A1A]"
              }`}
            >
              {i18n.t("app.tab.welcome")}
            </button>
          )}

          {hasWs &&
            (
              [
                { id: "write", label: i18n.t("app.tab.write") },
                { id: "read", label: i18n.t("app.tab.read") },
              ] as const
            ).map((tab) => {
              const active = mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMode(tab.id)}
                  className={`h-full px-1 flex items-center text-[12.5px] border-b-2 transition-colors cursor-pointer ${
                    active
                      ? "border-[#2B4C7E] text-[#2B4C7E] font-medium"
                      : "border-transparent text-[#6B6862] hover:text-[#1A1A1A]"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}

          {hasWs &&
            pinnedBlocks.map((block) => {
              const blockMode = `block:${block.id}` as WorkspaceMode;
              const active = mode === blockMode;
              return (
                <button
                  key={block.id}
                  type="button"
                  onClick={() => setMode(blockMode)}
                  title={i18n.tx(block.description || block.label)}
                  className={`h-full px-1 flex items-center gap-1.5 text-[12.5px] border-b-2 transition-colors cursor-pointer ${
                    active
                      ? "border-[#2B4C7E] text-[#2B4C7E] font-medium"
                      : "border-transparent text-[#6B6862] hover:text-[#1A1A1A]"
                  }`}
                >
                  <BlockIcon icon={block.icon} />
                  <span>{i18n.tx(block.label)}</span>
                </button>
              );
            })}

          <button
            type="button"
            onClick={() => setMode("extensions")}
            className={`h-full px-1 flex items-center text-[12.5px] border-b-2 transition-colors cursor-pointer ${
              mode === "extensions"
                ? "border-[#2B4C7E] text-[#2B4C7E] font-medium"
                : "border-transparent text-[#6B6862] hover:text-[#1A1A1A]"
            }`}
          >
            {i18n.t("app.tab.extensions")}
          </button>

          {hasWs && ui.workspaceBlocks.length > 0 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowBlocksMenu((v) => !v)}
                title={i18n.t("app.blocks.buttonTitle")}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11px] text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
              >
                <Blocks className="w-3 h-3" />
                <span>{i18n.t("app.blocks.button")}</span>
              </button>

              {showBlocksMenu && (
                <div className="absolute right-0 top-7 w-64 rounded-lg border border-[#D6D3CC] bg-white shadow-md p-2 z-50 space-y-1">
                  <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-[#6B6862]">
                    {i18n.t("app.blocks.menuHeading")}
                  </div>
                  {ui.workspaceBlocks.map((b) => (
                    <div
                      key={b.id}
                      className="flex items-center justify-between gap-2 px-2 py-1.5 rounded hover:bg-[#F9F8F6]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setMode(`block:${b.id}`);
                          setShowBlocksMenu(false);
                        }}
                        className="flex items-center gap-2 text-left text-[12px] text-[#1A1A1A] flex-1 min-w-0 cursor-pointer"
                      >
                        <BlockIcon icon={b.icon} />
                        <span className="truncate font-medium">{i18n.tx(b.label)}</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await api.pinBlock(b.id, !b.pinned);
                          setUi(res.ui);
                        }}
                        title={
                          b.pinned
                            ? i18n.t("app.blocks.unpin")
                            : i18n.t("app.blocks.pin")
                        }
                        className={`p-1 rounded cursor-pointer ${
                          b.pinned
                            ? "text-[#2B4C7E] bg-[#EEF3F9]"
                            : "text-[#8A867E] hover:text-[#1A1A1A]"
                        }`}
                      >
                        <Pin className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </nav>

        {/* Right: Dynamic Plugin Status Pills + Network Status + Pane Toggles + Pi */}
        <div className="flex items-center gap-2 shrink-0">
          {ui.statusPills.map((pill) => {
            if (!hasWs && pill.requiresWorkspace) return null;
            const dotClass =
              pill.tone === "ok"
                ? "bg-emerald-600"
                : pill.tone === "warn"
                  ? "bg-amber-500"
                  : pill.tone === "error"
                    ? "bg-[#B42318]"
                    : "bg-[#8A867E]";
            const isSpinning = runningPillId === pill.id;
            return (
              <button
                key={`${pill.pluginId}:${pill.id}`}
                type="button"
                onClick={() => void handlePillClick(pill)}
                title={i18n.tx(pill.tooltip || pill.label)}
                className="paperpi-topbar-pill"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
                <span>{i18n.tx(pill.label)}</span>
                {pill.actionRoute && (
                  <RefreshCw
                    className={`w-3 h-3 ml-0.5 ${isSpinning ? "animate-spin text-[#2B4C7E]" : ""}`}
                  />
                )}
              </button>
            );
          })}

          <NetworkStatusTag />

          {hasWs && mode === "write" && (
            <>
              <div className="flex items-center gap-0.5 ml-0.5">
                <button
                  type="button"
                  onClick={() => setShowLeftRail((v) => !v)}
                  title={i18n.t("app.toggle.fileRail")}
                  className={`p-1 rounded transition-colors cursor-pointer ${
                    showLeftRail
                      ? "text-[#1A1A1A] bg-[#EAE7E0]/70"
                      : "text-[#6B6862] hover:bg-[#EAE7E0]"
                  }`}
                >
                  <PanelLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowPdfPane((v) => !v)}
                  title={i18n.t("app.toggle.pdfPane")}
                  className={`p-1 rounded transition-colors cursor-pointer ${
                    showPdfPane
                      ? "text-[#1A1A1A] bg-[#EAE7E0]/70"
                      : "text-[#6B6862] hover:bg-[#EAE7E0]"
                  }`}
                >
                  <PanelRight className="w-4 h-4" />
                </button>
              </div>

              {writeSidePanels.map((panel) => {
                const isActive = showPiDrawer && writeRightTab === panel.id;
                return (
                  <button
                    key={`${panel.pluginId}:${panel.id}`}
                    type="button"
                    onClick={() => {
                      if (isActive) {
                        setShowPiDrawer(false);
                      } else {
                        setWriteRightTab(panel.id);
                        setShowPiDrawer(true);
                      }
                    }}
                    title={i18n.tx(panel.description || panel.label)}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] font-medium transition-colors cursor-pointer ${
                      isActive
                        ? "bg-[#2B4C7E] text-white"
                        : "bg-[#F3F1EC] hover:bg-[#EAE7E0] text-[#1A1A1A] border border-[#E7E5E0]"
                    }`}
                  >
                    <BlockIcon icon={panel.icon} />
                    <span>{i18n.tx(panel.label)}</span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  if (showPiDrawer && writeRightTab === "pi") {
                    setShowPiDrawer(false);
                  } else {
                    setWriteRightTab("pi");
                    setShowPiDrawer(true);
                  }
                }}
                className={`px-2.5 py-1 rounded text-[12px] font-medium transition-colors cursor-pointer ${
                  showPiDrawer && writeRightTab === "pi"
                    ? "bg-[#2B4C7E] text-white"
                    : "bg-[#2B4C7E]/90 text-white hover:bg-[#2B4C7E]"
                }`}
              >
                {i18n.t("app.piButton")}
              </button>
            </>
          )}

          {(mode === "read" || mode === "welcome") && (
            <button
              type="button"
              onClick={openModelsSettings}
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white border border-[#E7E5E0] hover:border-[#2B4C7E] text-[11px] font-medium text-[#1A1A1A] cursor-pointer"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  piStatus?.ready ? "bg-emerald-600" : "bg-amber-500"
                }`}
              />
              <span>
                {piStatus?.ready
                  ? i18n.t("app.piStatus.active")
                  : i18n.t("app.piStatus.noKey")}
              </span>
            </button>
          )}

          {mode === "extensions" && (
            <button
              type="button"
              onClick={() => setHubSection("models")}
              title={i18n.t("app.modelsSettingsTitle")}
              className="p-1.5 rounded bg-[#F3F1EC] text-[#2B4C7E] hover:bg-[#E7E5E0] cursor-pointer"
            >
              <Settings2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>
  );

  const mobileTopBar = (
    <MobileTopBar
      mode={mode}
      hasWorkspace={hasWs}
      workspaceName={workspaceInfo.workspaceName}
      runtimeInfo={runtimeInfo}
      activeBlock={activeBlock}
      activeReadTitle={mobileReadTitle}
      compilerPill={primaryActionPill}
      runningPillId={runningPillId}
      piStatus={piStatus}
      showPiDrawer={showPiDrawer}
      onBackToWorkspace={() => setMode(hasWs ? "write" : "welcome")}
      onOpenProjectModal={() => setOpenProjectModal(true)}
      onToggleLibraryDrawer={() => setMobileLibraryTrigger((n) => n + 1)}
      onTogglePiDrawer={() => {
        setWriteRightTab("pi");
        setShowPiDrawer((v) => !v);
      }}
      onOpenModels={openModelsSettings}
      onPillClick={(pill) => void handlePillClick(pill)}
      onToggleMoreMenu={() => setMobileMoreOpen((v) => !v)}
    />
  );

  const mobileBottomNav = (
    <MobileBottomNav
      mode={mode}
      hasWorkspace={hasWs}
      moreOpen={mobileMoreOpen}
      workspaceBlocks={ui.workspaceBlocks}
      statusPills={ui.statusPills}
      runningPillId={runningPillId}
      onSetMoreOpen={setMobileMoreOpen}
      onSelectMode={(nextMode, nextHubSection) => {
        if (nextHubSection) setHubSection(nextHubSection);
        setMode(nextMode);
      }}
      onTriggerNavAction={(action) => {
        if (action === "open-library") {
          setMobileLibraryTrigger((n) => n + 1);
        } else if (action === "open-pi") {
          setWriteRightTab("pi");
          setShowPiDrawer(true);
        }
      }}
      onOpenProjectModal={() => setOpenProjectModal(true)}
      onPillClick={(pill) => void handlePillClick(pill)}
    />
  );

  return (
    <I18nContext.Provider value={i18n}>
    <ThemeProvider resolvedThemeState={ui.resolvedTheme ?? null}>
    <LayoutProvider mobileNavSlots={ui.slots?.["mobile.nav"]}>
    <ZoomProvider
      activeMode={mode}
      zoomSlotContributions={ui.slots?.["ui.zoom-takeovers"]}
    >
    <AdaptiveShell
      desktopHeader={desktopHeader}
      mobileTopBar={mobileTopBar}
      mobileBottomNav={mobileBottomNav}
    >

      {/* Active Mode View */}
      {mode === "welcome" && (
        <WelcomeView
          hasWorkspace={hasWs}
          workspaceName={workspaceInfo.workspaceName}
          samplePaperPath={workspaceInfo.samplePaperPath}
          recentWorkspaces={recentList}
          onOpenModal={() => setOpenProjectModal(true)}
          onSelectWorkspace={handleOpenWorkspace}
          onCreateProject={async (opts) => {
            await api.createProject(opts);
            setMode("write");
            await refreshAll();
            setPdfReloadToken((n) => n + 1);
          }}
          onUpdateRecent={(nextRecent) =>
            setWorkspaceInfo((prev) => ({ ...prev, recentWorkspaces: nextRecent }))
          }
          onReturnToWorkspace={() => setMode("write")}
          onOpenModels={openModelsSettings}
        />
      )}

      {hasWs && mode === "write" && (
        <WriteStudio
          workspaceRoot={workspaceInfo.workspaceRoot || ""}
          texEntrypoints={workspaceInfo.texEntrypoints}
          activeMainFile={workspaceInfo.activeMainFile}
          defaultOpenFile={workspaceInfo.defaultOpenFile}
          tree={tree}
          outline={outline}
          skills={skills}
          commands={commands}
          piStatus={piStatus}
          showLeftRail={showLeftRail}
          showPdfPane={showPdfPane}
          showPiDrawer={showPiDrawer}
          pdfReady={pdfReady}
          pdfReloadToken={pdfReloadToken}
          lastCompile={lastCompile}
          synctexEnabled={synctexEnabled}
          requestedFile={requestedWriteFile}
          previewElementActions={previewElementActions}
          sidePanels={writeSidePanels}
          activeRightTab={writeRightTab}
          onActiveRightTabChange={setWriteRightTab}
          onOpenRightDrawer={() => setShowPiDrawer(true)}
          onOpenPiDrawer={() => {
            setWriteRightTab("pi");
            setShowPiDrawer(true);
          }}
          onClosePiDrawer={() => setShowPiDrawer(false)}
          onOpenBlockHandoff={handleOpenBlockHandoff}
          onInsertTex={handleInsertTexFromSurface}
          onReplaceTex={handleReplaceTexFromSurface}
          onSelectMainFile={async (nextMain) => {
            await api.updatePluginSettings("tectonic-compiler", { mainFile: nextMain });
            setWorkspaceInfo((prev) => ({ ...prev, activeMainFile: nextMain }));
            await refreshAll();
            setPdfReloadToken((n) => n + 1);
          }}
          onOpenReadPdf={(filename) => {
            setRequestedReadPaperId(filename);
            setMode("read");
          }}
          onRefreshTree={() => refreshTreeAndOutline()}
          onCompileDone={(res) => {
            setLastCompile(res);
            if (res.ok && res.pdfPath) {
              setPdfReady(true);
              setPdfReloadToken((n) => n + 1);
            }
          }}
          onOpenModelsSettings={openModelsSettings}
          onOpenLoginModal={openLoginModal}
        />
      )}

      {hasWs && mode === "read" && (
        <ReadStudio
          key={workspaceInfo.workspaceRoot || "read"}
          skills={skills}
          commands={commands}
          piStatus={piStatus}
          readerActions={ui.readerActions}
          annotationActions={readerAnnotationActions}
          sidePanels={readerSidePanels}
          initialPaperId={requestedReadPaperId}
          mobileLibraryOpenTrigger={mobileLibraryTrigger}
          onActivePaperTitleChange={setMobileReadTitle}
          onOpenModelsSettings={openModelsSettings}
          onOpenLoginModal={openLoginModal}
          onRefreshWorkspace={() => refreshTreeAndOutline()}
          onInsertIntoWriteFile={handleInsertTexFromSurface}
          onNavigateMode={handleNavigateFromSurface}
        />
      )}

      {activeBlock && (
        <PluginSurfaceFrame
          key={`${workspaceInfo.workspaceRoot}:${activeBlock.id}`}
          block={activeBlock}
          pendingHandoff={
            pendingBlockHandoff?.targetBlockId === activeBlock.id
              ? pendingBlockHandoff
              : null
          }
          onNavigateMode={handleNavigateFromSurface}
          onInsertTex={handleInsertTexFromSurface}
          onReplaceTex={handleReplaceTexFromSurface}
          onRefreshWorkspace={() => refreshTreeAndOutline()}
          onOpenModelsSettings={openModelsSettings}
        />
      )}

      {mode === "extensions" && (
        <ExtensionsHub
          initialSection={hubSection}
          skills={skills}
          plugins={plugins}
          settingsSchemas={ui.settingsSchemas}
          config={config}
          piStatus={piStatus}
          onRefreshAll={refreshAll}
          onOpenLoginModal={openLoginModal}
          onCompileResult={(res) => {
            setLastCompile(res);
            if (res.ok && res.pdfPath) {
              setPdfReady(true);
              setPdfReloadToken((n) => n + 1);
            }
          }}
        />
      )}

      <OpenProjectModal
        open={openProjectModal}
        currentRoot={workspaceInfo.workspaceRoot}
        recentWorkspaces={recentList}
        onClose={() => setOpenProjectModal(false)}
        onSelectWorkspace={handleOpenWorkspace}
      />

      <PiLoginModal
        open={loginModal.open}
        mode={loginModal.mode}
        initialProviderId={loginModal.providerId}
        initialAuthType={loginModal.authType}
        initialQuery={loginModal.query}
        piStatus={piStatus}
        onClose={() => setLoginModal((prev) => ({ ...prev, open: false }))}
        onAuthChanged={refreshAll}
      />

      {ui.resolvedTheme && (
        <ThemeQuickPicker
          open={showThemePicker}
          themeState={ui.resolvedTheme}
          onClose={() => setShowThemePicker(false)}
          onApplied={refreshAll}
          onOpenCustomizeBlock={(blockId) =>
            setMode(`block:${blockId}` as WorkspaceMode)
          }
        />
      )}
    </AdaptiveShell>
    </ZoomProvider>
    </LayoutProvider>
    </ThemeProvider>
    </I18nContext.Provider>
  );
}
export default App;
