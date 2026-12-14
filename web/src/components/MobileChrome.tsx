import { useEffect, useRef } from "react";
import {
  ArrowLeft,
  Blocks,
  BookOpen,
  Cpu,
  FileEdit,
  FileText,
  FolderGit2,
  FolderOpen,
  Globe,
  History,
  Languages,
  Library,
  MoreHorizontal,
  Palette,
  PanelLeftOpen,
  PenTool,
  RefreshCw,
  Settings,
  StickyNote,
} from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import { useLayout, type ResolvedMobileNavItem } from "../layout/LayoutContext";
import { NetworkStatusTag } from "./NetworkStatusTag";
import type {
  PiStatus,
  RuntimeInfo,
  StatusPillContribution,
  WorkspaceBlockContribution,
  WorkspaceMode,
} from "../types";
import type { HubSection } from "../views/ExtensionsHub";

function MobileNavIcon({
  icon,
  className = "w-[18px] h-[18px]",
}: {
  icon?: string;
  className?: string;
}) {
  switch (icon) {
    case "edit_note":
      return <FileEdit className={className} />;
    case "menu_book":
    case "book-open":
      return <BookOpen className={className} />;
    case "extension":
    case "blocks":
      return <Blocks className={className} />;
    case "model_training":
      return <Cpu className={className} />;
    case "source":
      return <FolderGit2 className={className} />;
    case "library_books":
      return <Library className={className} />;
    case "settings":
      return <Settings className={className} />;
    case "pen-tool":
      return <PenTool className={className} />;
    case "palette":
      return <Palette className={className} />;
    case "sticky-note":
      return <StickyNote className={className} />;
    case "globe":
      return <Globe className={className} />;
    case "languages":
      return <Languages className={className} />;
    case "history":
      return <History className={className} />;
    default:
      return <Blocks className={className} />;
  }
}

interface MobileTopBarProps {
  mode: WorkspaceMode;
  hasWorkspace: boolean;
  workspaceName: string | null;
  runtimeInfo?: RuntimeInfo | null;
  activeBlock?: WorkspaceBlockContribution;
  activeReadTitle?: string | null;
  compilerPill?: StatusPillContribution;
  runningPillId: string | null;
  piStatus: PiStatus | null;
  showPiDrawer: boolean;
  onBackToWorkspace: () => void;
  onOpenProjectModal: () => void;
  onToggleLibraryDrawer: () => void;
  onTogglePiDrawer: () => void;
  onOpenModels: () => void;
  onPillClick: (pill: StatusPillContribution) => void;
  onToggleMoreMenu: () => void;
}

export function MobileTopBar({
  mode,
  hasWorkspace,
  workspaceName,
  runtimeInfo,
  activeBlock,
  activeReadTitle,
  compilerPill,
  runningPillId,
  piStatus,
  showPiDrawer,
  onBackToWorkspace,
  onOpenProjectModal,
  onToggleLibraryDrawer,
  onTogglePiDrawer,
  onOpenModels,
  onPillClick,
  onToggleMoreMenu,
}: MobileTopBarProps) {
  const { t, tx } = useI18n();

  // Screen 05: Read Studio Mobile TopAppBar
  if (mode === "read" && hasWorkspace) {
    return (
      <header className="sticky top-0 z-30 w-full h-10 bg-[#F9F8F6]/95 backdrop-blur-sm flex items-center justify-between gap-2 px-3 shadow-[0_1px_2px_rgba(26,26,26,0.04)] shrink-0 select-none">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onToggleLibraryDrawer}
            className="inline-flex items-center gap-1 px-1.5 py-1 rounded text-[12px] font-medium text-[#6B6862] hover:bg-[#EAE7E0] active:opacity-75 transition-all cursor-pointer shrink-0"
          >
            <PanelLeftOpen className="w-4 h-4" />
            <span>{t("mobile.library")}</span>
          </button>
          <span className="text-[#D6D3CC] text-xs shrink-0">|</span>
          <div className="flex items-center gap-1 min-w-0">
            <span className="text-[13px] font-semibold tracking-tight text-[#1A1A1A] shrink-0">
              PaperPi
            </span>
            {activeReadTitle && (
              <>
                <span className="text-[#8A867E] text-xs shrink-0">·</span>
                <span className="text-[12px] font-medium text-[#6B6862] truncate">
                  {activeReadTitle}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <NetworkStatusTag compact />
          <button
            type="button"
            onClick={onOpenModels}
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0 cursor-pointer transition-colors ${
              piStatus?.ready
                ? "bg-[#ECFDF3] text-[#166534] border border-[#BBF7D0]"
                : "bg-[#FEF6E7] text-[#9A5B13] border border-[#F3D9A4]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                piStatus?.ready ? "bg-[#166534]" : "bg-amber-500"
              }`}
            />
            <span>
              {piStatus?.ready
                ? t("app.piStatus.active")
                : t("app.piStatus.noKey")}
            </span>
          </button>
        </div>
      </header>
    );
  }

  // Screen 06: Extensions & Settings Mobile TopAppBar
  if (mode === "extensions" || activeBlock) {
    return (
      <header className="sticky top-0 z-30 w-full h-10 bg-[#F9F8F6]/95 backdrop-blur-sm flex items-center justify-between gap-2 px-3 shadow-[0_1px_2px_rgba(26,26,26,0.04)] shrink-0 select-none">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onBackToWorkspace}
            aria-label={t("mobile.backToWorkspace")}
            className="flex items-center justify-center w-7 h-7 rounded text-[#6B6862] hover:bg-[#EAE7E0] active:opacity-75 transition-all cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-1.5 min-w-0">
            {activeBlock ? (
              <MobileNavIcon
                icon={activeBlock.icon}
                className="w-4 h-4 text-[#2B4C7E] shrink-0"
              />
            ) : (
              <FileText className="w-4 h-4 text-[#2B4C7E] shrink-0" />
            )}
            <h1 className="text-[13.5px] font-semibold tracking-tight text-[#1A1A1A] truncate">
              {activeBlock
                ? `PaperPi · ${tx(activeBlock.label)}`
                : t("mobile.settingsTitle")}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {workspaceName && (
            <button
              type="button"
              onClick={onOpenProjectModal}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F3F1EC] text-[#6B6862] font-mono-code text-[11px] font-medium max-w-[116px] cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#166534] shrink-0" />
              <span className="truncate">{workspaceName}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onToggleMoreMenu}
            aria-label={t("mobile.tab.more")}
            className="flex items-center justify-center w-7 h-7 rounded text-[#6B6862] hover:bg-[#EAE7E0] cursor-pointer"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        </div>
      </header>
    );
  }

  // Screen 04: Write Studio & Welcome Mobile TopAppBar
  const dotClass =
    compilerPill?.tone === "ok"
      ? "bg-[#166534]"
      : compilerPill?.tone === "warn"
        ? "bg-amber-500"
        : compilerPill?.tone === "error"
          ? "bg-[#B42318]"
          : "bg-[#8A867E]";
  const isCompilerRunning = Boolean(
    compilerPill && runningPillId === compilerPill.id,
  );

  return (
    <header className="sticky top-0 z-30 w-full h-10 bg-[#F9F8F6]/95 backdrop-blur-sm flex items-center justify-between gap-2 px-3 shadow-[0_1px_2px_rgba(26,26,26,0.03)] shrink-0 select-none">
      <button
        type="button"
        onClick={onOpenProjectModal}
        title={t("app.openProjectTitle")}
        className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer hover:opacity-85"
      >
        <span className="font-serif-paper text-[17px] font-semibold text-[#2B4C7E] leading-none shrink-0">
          π
        </span>
        <span className="text-[13.5px] font-semibold tracking-tight text-[#1A1A1A] shrink-0">
          PaperPi
        </span>
        {runtimeInfo && (
          <span
            className={`px-1 py-px rounded text-[9.5px] font-mono-code font-semibold uppercase tracking-wide shrink-0 ${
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
        <span className="text-[#6B6862] text-[12px] font-normal truncate">
          · {workspaceName || t("app.noProject")}
        </span>
      </button>

      <div className="flex items-center gap-1.5 shrink-0">
        {hasWorkspace && compilerPill && (
          <button
            type="button"
            onClick={() => onPillClick(compilerPill)}
            title={tx(compilerPill.tooltip || compilerPill.label)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F3F1EC] border border-[#E7E5E0] text-[11px] font-medium text-[#6B6862] max-w-[128px] cursor-pointer active:opacity-80"
          >
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
            <span className="truncate">{tx(compilerPill.label)}</span>
            {isCompilerRunning && (
              <RefreshCw className="w-2.5 h-2.5 animate-spin text-[#2B4C7E] shrink-0" />
            )}
          </button>
        )}

        {hasWorkspace && mode === "write" ? (
          <button
            type="button"
            onClick={onTogglePiDrawer}
            className={`px-2.5 py-0.5 rounded text-[11.5px] font-semibold tracking-tight transition-opacity cursor-pointer ${
              showPiDrawer
                ? "bg-[#223D66] text-white"
                : "bg-[#2B4C7E] text-white active:opacity-75"
            }`}
          >
            {t("app.piButton")}
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenModels}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-[#E7E5E0] text-[11px] font-medium text-[#1A1A1A] cursor-pointer"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                piStatus?.ready ? "bg-[#166534]" : "bg-amber-500"
              }`}
            />
            <span>
              {piStatus?.ready
                ? t("app.piStatus.active")
                : t("app.piStatus.noKey")}
            </span>
          </button>
        )}
      </div>
    </header>
  );
}

interface MobileBottomNavProps {
  mode: WorkspaceMode;
  hasWorkspace: boolean;
  moreOpen: boolean;
  workspaceBlocks: WorkspaceBlockContribution[];
  statusPills: StatusPillContribution[];
  runningPillId: string | null;
  onSetMoreOpen: (open: boolean) => void;
  onSelectMode: (mode: WorkspaceMode, hubSection?: HubSection) => void;
  onTriggerNavAction: (action: NonNullable<ResolvedMobileNavItem["targetAction"]>) => void;
  onOpenProjectModal: () => void;
  onPillClick: (pill: StatusPillContribution) => void;
}

export function MobileBottomNav({
  mode,
  hasWorkspace,
  moreOpen,
  workspaceBlocks,
  statusPills,
  runningPillId,
  onSetMoreOpen,
  onSelectMode,
  onTriggerNavAction,
  onOpenProjectModal,
  onPillClick,
}: MobileBottomNavProps) {
  const { t, tx } = useI18n();
  const { primaryNav, moreNav } = useLayout();
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onSetMoreOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [moreOpen, onSetMoreOpen]);

  const handleNavItemClick = (item: ResolvedMobileNavItem) => {
    onSetMoreOpen(false);
    if (item.requiresWorkspace && !hasWorkspace) {
      onOpenProjectModal();
      return;
    }
    const targetMode = (
      item.targetMode === "write" ||
      item.targetMode === "read" ||
      item.targetMode === "extensions" ||
      item.targetMode === "welcome" ||
      item.targetMode.startsWith("block:")
        ? item.targetMode
        : `block:${item.targetMode}`
    ) as WorkspaceMode;

    onSelectMode(targetMode, item.targetHubSection as HubSection | undefined);
    if (item.targetAction) {
      onTriggerNavAction(item.targetAction);
    }
  };

  const quickPills = statusPills.filter(
    (p) => hasWorkspace || !p.requiresWorkspace,
  );

  return (
    <div ref={menuRef} className="relative shrink-0 z-40">
      {/* Floating More Popover Menu matching Stitch 04/05/06 */}
      {moreOpen && (
        <div className="fixed bottom-[62px] right-3 z-50 w-60 max-h-[70vh] overflow-y-auto bg-white border border-[#E7E5E0] rounded-xl shadow-lg py-1.5">
          {moreNav.map((item) => {
            const disabled = Boolean(item.requiresWorkspace && !hasWorkspace);
            const itemLabel = item.labelKey ? t(item.labelKey) : tx(item.label);
            return (
              <button
                key={`${item.pluginId}:${item.id}`}
                type="button"
                disabled={disabled}
                onClick={() => handleNavItemClick(item)}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-[12.5px] font-medium text-[#1A1A1A] hover:bg-[#F3F1EC] disabled:opacity-45 transition-colors cursor-pointer"
              >
                <MobileNavIcon
                  icon={item.icon}
                  className="w-4 h-4 text-[#6B6862] shrink-0"
                />
                <span className="truncate flex-1">{itemLabel}</span>
                {item.badge && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#EEF3F9] text-[#2B4C7E]">
                    {tx(item.badge)}
                  </span>
                )}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => {
              onSetMoreOpen(false);
              onOpenProjectModal();
            }}
            className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-[12.5px] font-medium text-[#1A1A1A] hover:bg-[#F3F1EC] transition-colors cursor-pointer"
          >
            <FolderOpen className="w-4 h-4 text-[#6B6862] shrink-0" />
            <span className="truncate">{t("menu.openFolder")}</span>
          </button>

          {hasWorkspace && workspaceBlocks.length > 0 && (
            <>
              <div className="my-1 border-t border-[#E7E5E0]" />
              <div className="px-3.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#8A867E]">
                {t("mobile.more.blocksHeading")}
              </div>
              {workspaceBlocks.map((b) => {
                const active = mode === `block:${b.id}`;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      onSetMoreOpen(false);
                      onSelectMode(`block:${b.id}` as WorkspaceMode);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-[12.5px] font-medium transition-colors cursor-pointer ${
                      active
                        ? "bg-[#EEF3F9] text-[#2B4C7E]"
                        : "text-[#1A1A1A] hover:bg-[#F3F1EC]"
                    }`}
                  >
                    <MobileNavIcon
                      icon={b.icon}
                      className={`w-4 h-4 shrink-0 ${
                        active ? "text-[#2B4C7E]" : "text-[#6B6862]"
                      }`}
                    />
                    <span className="truncate">{tx(b.label)}</span>
                  </button>
                );
              })}
            </>
          )}

          {quickPills.length > 0 && (
            <>
              <div className="my-1 border-t border-[#E7E5E0]" />
              <div className="px-3.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#8A867E]">
                {t("mobile.more.quickActions")}
              </div>
              <div className="px-2.5 py-1 flex flex-wrap gap-1.5">
                {quickPills.map((pill) => {
                  const dotClass =
                    pill.tone === "ok"
                      ? "bg-[#166534]"
                      : pill.tone === "warn"
                        ? "bg-amber-500"
                        : pill.tone === "error"
                          ? "bg-[#B42318]"
                          : "bg-[#8A867E]";
                  const spinning = runningPillId === pill.id;
                  return (
                    <button
                      key={`${pill.pluginId}:${pill.id}`}
                      type="button"
                      onClick={() => {
                        onSetMoreOpen(false);
                        onPillClick(pill);
                      }}
                      title={tx(pill.tooltip || pill.label)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F3F1EC] hover:bg-[#EAE7E0] border border-[#E7E5E0] text-[11px] font-medium text-[#1A1A1A] cursor-pointer"
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
                      <span>{tx(pill.label)}</span>
                      {pill.actionRoute && (
                        <RefreshCw
                          className={`w-2.5 h-2.5 ${spinning ? "animate-spin text-[#2B4C7E]" : ""}`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* BottomNavBar matching Stitch 04/05/06 */}
      <nav
        aria-label={t("app.navAria")}
        className="w-full flex justify-around items-center px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] bg-[#F9F8F6]/95 backdrop-blur-sm shadow-[0_-1px_4px_rgba(26,26,26,0.06)] border-t border-[#E7E5E0]/70 select-none"
      >
        {primaryNav.map((item) => {
          const targetMode = (
            item.targetMode === "write" ||
            item.targetMode === "read" ||
            item.targetMode === "extensions" ||
            item.targetMode === "welcome" ||
            item.targetMode.startsWith("block:")
              ? item.targetMode
              : `block:${item.targetMode}`
          ) as WorkspaceMode;
          const active = mode === targetMode;
          const disabled = Boolean(item.requiresWorkspace && !hasWorkspace);
          return (
            <button
              key={`${item.pluginId}:${item.id}`}
              type="button"
              aria-current={active ? "page" : undefined}
              disabled={disabled}
              onClick={() => handleNavItemClick(item)}
              className={`flex flex-col items-center justify-center rounded-lg px-3 py-1 min-w-[64px] active:scale-95 transition-all duration-150 cursor-pointer disabled:opacity-40 ${
                active
                  ? "bg-[#2B4C7E]/10 text-[#2B4C7E]"
                  : "text-[#6B6862] hover:bg-[#F3F1EC] hover:text-[#1A1A1A]"
              }`}
            >
              <MobileNavIcon icon={item.icon} className="w-[19px] h-[19px]" />
              <span className="text-[11px] font-medium mt-0.5 whitespace-nowrap">
                {item.labelKey ? t(item.labelKey) : tx(item.label)}
              </span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => onSetMoreOpen(!moreOpen)}
          className={`flex flex-col items-center justify-center rounded-lg px-3 py-1 min-w-[64px] active:scale-95 transition-all duration-150 cursor-pointer ${
            moreOpen || mode.startsWith("block:")
              ? "bg-[#2B4C7E]/10 text-[#2B4C7E]"
              : "text-[#6B6862] hover:bg-[#F3F1EC] hover:text-[#1A1A1A]"
          }`}
        >
          <MoreHorizontal className="w-[19px] h-[19px]" />
          <span className="text-[11px] font-medium mt-0.5 whitespace-nowrap">
            {t("mobile.tab.more")}
          </span>
        </button>
      </nav>
    </div>
  );
}
