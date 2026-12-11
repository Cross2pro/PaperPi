import { useState } from "react";
import {
  BookOpen,
  Cpu,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  Pin,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { useLayout } from "../layout/LayoutContext";
import type { RecentWorkspaceEntry } from "../types";

interface WelcomeViewProps {
  hasWorkspace: boolean;
  workspaceName: string | null;
  samplePaperPath: string;
  recentWorkspaces: RecentWorkspaceEntry[];
  onOpenModal: () => void;
  onSelectWorkspace: (absPath: string) => Promise<void>;
  onCreateProject: (opts: {
    parentDir?: string;
    folderName: string;
    title?: string;
  }) => Promise<void>;
  onUpdateRecent: (recent: RecentWorkspaceEntry[]) => void;
  onReturnToWorkspace: () => void;
  onOpenModels: () => void;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const mins = Math.floor((Date.now() - ts) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function WelcomeView({
  hasWorkspace,
  workspaceName,
  samplePaperPath,
  recentWorkspaces,
  onOpenModal,
  onSelectWorkspace,
  onCreateProject,
  onUpdateRecent,
  onReturnToWorkspace,
  onOpenModels,
}: WelcomeViewProps) {
  const { t } = useI18n();
  const { isMobile } = useLayout();
  const [creatingNew, setCreatingNew] = useState(false);
  const [parentDir, setParentDir] = useState("~/Documents");
  const [folderName, setFolderName] = useState("");
  const [paperTitle, setPaperTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleNativePick = async () => {
    setError(null);
    try {
      const res = await api.pickFolder();
      if (res.cancelled) return;
      if (res.unsupported) {
        onOpenModal();
        return;
      }
      if (res.path) {
        await onSelectWorkspace(res.path);
      }
    } catch {
      onOpenModal();
    }
  };

  const handleNewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderName.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onCreateProject({
        parentDir: parentDir.trim() === "~/Documents" ? undefined : parentDir.trim(),
        folderName: folderName.trim(),
        title: paperTitle.trim() || undefined,
      });
      setCreatingNew(false);
      setFolderName("");
      setPaperTitle("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={
        isMobile
          ? "flex-1 overflow-y-auto bg-[#F9F8F6] px-4 py-5"
          : "flex-1 overflow-y-auto bg-[#F9F8F6] px-6 py-12"
      }
    >
      <div className={isMobile ? "max-w-lg mx-auto space-y-6" : "max-w-[920px] mx-auto space-y-10"}>
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E7E5E0] pb-5">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="font-serif-paper text-[34px] font-semibold text-[#2B4C7E] leading-none">
                π
              </span>
              <h1 className="font-serif-paper text-[28px] font-semibold tracking-tight text-[#1A1A1A]">
                PaperPi
              </h1>
            </div>
            <p className="text-[13.5px] text-[#6B6862] mt-2">
              {t("welcome.subtitle")}
            </p>
          </div>

          {hasWorkspace && workspaceName && (
            <button
              type="button"
              onClick={onReturnToWorkspace}
              className="px-3.5 py-1.5 rounded border border-[#D4DFEE] bg-[#EEF3F9] hover:bg-[#DCE7F5] text-[12.5px] font-medium text-[#2B4C7E] cursor-pointer shrink-0"
            >
              {t("welcome.returnTo", { name: workspaceName })} →
            </button>
          )}
        </div>

        {error && (
          <div className="px-4 py-2.5 rounded border border-[#F5C2C0] bg-[#FDECEC] text-[12.5px] text-[#B42318]">
            {error}
          </div>
        )}

        {/* Two-column VS Code style Start + Recent layout */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-10">
          {/* Left: Start Actions */}
          <div className="md:col-span-5 space-y-5">
            <div>
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#6B6862] mb-3">
                {t("welcome.start")}
              </h2>

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => void handleNativePick()}
                  className="w-full text-left px-3.5 py-2.5 rounded-lg border border-[#E7E5E0] bg-white hover:border-[#2B4C7E] hover:bg-[#FDFEFE] transition-colors flex items-start gap-3 cursor-pointer group"
                >
                  <FolderOpen className="w-4 h-4 text-[#2B4C7E] mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-[#1A1A1A] group-hover:text-[#2B4C7E]">
                        {t("welcome.openFolder")}
                      </span>
                      <kbd className="text-[10.5px] font-mono-code text-[#8A867E] px-1.5 py-0.5 rounded bg-[#F3F1EC] border border-[#E7E5E0]">
                        ⌘O
                      </kbd>
                    </div>
                    <p className="text-[11.5px] text-[#6B6862] mt-0.5">
                      {t("welcome.openFolderDesc")}
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={onOpenModal}
                  className="w-full text-left px-3.5 py-2.5 rounded-lg border border-[#E7E5E0] bg-white hover:border-[#2B4C7E] hover:bg-[#FDFEFE] transition-colors flex items-start gap-3 cursor-pointer group"
                >
                  <FolderSearch className="w-4 h-4 text-[#2B4C7E] mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-[#1A1A1A] group-hover:text-[#2B4C7E]">
                      {t("welcome.browseFolder")}
                    </div>
                    <p className="text-[11.5px] text-[#6B6862] mt-0.5">
                      {t("welcome.browseFolderDesc")}
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setCreatingNew((v) => !v)}
                  className="w-full text-left px-3.5 py-2.5 rounded-lg border border-[#E7E5E0] bg-white hover:border-[#2B4C7E] hover:bg-[#FDFEFE] transition-colors flex items-start gap-3 cursor-pointer group"
                >
                  <FolderPlus className="w-4 h-4 text-[#2B4C7E] mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-[#1A1A1A] group-hover:text-[#2B4C7E]">
                      {t("welcome.newProject")}
                    </div>
                    <p className="text-[11.5px] text-[#6B6862] mt-0.5">
                      {t("welcome.newProjectDesc")}
                    </p>
                  </div>
                </button>

                {creatingNew && (
                  <form
                    onSubmit={(e) => void handleNewSubmit(e)}
                    className="p-3.5 rounded-lg border border-[#D6D3CC] bg-white space-y-2.5"
                  >
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-[#6B6862]">
                        {t("welcome.parentDirLabel")}
                      </span>
                      <input
                        value={parentDir}
                        onChange={(e) => setParentDir(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded border border-[#D6D3CC] font-mono-code text-[12px] outline-none focus:border-[#2B4C7E]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-[#6B6862]">
                        {t("welcome.folderNameLabel")}
                      </span>
                      <input
                        autoFocus
                        value={folderName}
                        onChange={(e) => setFolderName(e.target.value)}
                        placeholder="iccv-2027-draft"
                        className="w-full px-2.5 py-1.5 rounded border border-[#D6D3CC] font-mono-code text-[12px] outline-none focus:border-[#2B4C7E]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-[#6B6862]">
                        {t("welcome.paperTitleLabel")}
                      </span>
                      <input
                        value={paperTitle}
                        onChange={(e) => setPaperTitle(e.target.value)}
                        placeholder="My Research Paper"
                        className="w-full px-2.5 py-1.5 rounded border border-[#D6D3CC] text-[12px] outline-none focus:border-[#2B4C7E]"
                      />
                    </label>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setCreatingNew(false)}
                        className="px-2.5 py-1 rounded border border-[#E7E5E0] text-[11.5px] text-[#6B6862] hover:bg-[#F3F1EC] cursor-pointer"
                      >
                        {t("welcome.cancel")}
                      </button>
                      <button
                        type="submit"
                        disabled={busy || !folderName.trim()}
                        className="px-3 py-1 rounded bg-[#2B4C7E] text-white text-[11.5px] font-medium hover:bg-[#223D66] cursor-pointer disabled:opacity-50"
                      >
                        {t("welcome.createProject")}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>

            <div className="pt-2 border-t border-[#E7E5E0] space-y-1.5">
              <button
                type="button"
                onClick={() => void onSelectWorkspace(samplePaperPath)}
                className="w-full text-left px-3 py-2 rounded-md hover:bg-[#EFECE6] flex items-start gap-2.5 transition-colors cursor-pointer"
              >
                <BookOpen className="w-4 h-4 text-[#6B6862] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-[#1A1A1A]">
                    {t("welcome.sampleProject")}
                  </div>
                  <div className="text-[11px] text-[#6B6862]">
                    {t("welcome.sampleProjectDesc")}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={onOpenModels}
                className="w-full text-left px-3 py-2 rounded-md hover:bg-[#EFECE6] flex items-start gap-2.5 transition-colors cursor-pointer"
              >
                <Cpu className="w-4 h-4 text-[#6B6862] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-[#1A1A1A]">
                    {t("welcome.piSettings")}
                  </div>
                  <div className="text-[11px] text-[#6B6862]">
                    {t("welcome.piSettingsDesc")}
                  </div>
                </div>
              </button>
            </div>
          </div>

          {/* Right: Recent Projects (VS Code style) */}
          <div className="md:col-span-7">
            <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#6B6862] mb-3">
              {t("welcome.recent")}
            </h2>

            {recentWorkspaces.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#D6D3CC] bg-white/60 px-6 py-12 text-center">
                <Sparkles className="w-5 h-5 text-[#8A867E] mx-auto mb-2" />
                <p className="text-[12.5px] text-[#6B6862]">
                  {t("welcome.recentEmpty")}
                </p>
              </div>
            ) : (
              <div className="bg-white border border-[#E7E5E0] rounded-lg divide-y divide-[#F3F1EC] overflow-hidden">
                {recentWorkspaces.map((item) => (
                  <div
                    key={item.path}
                    className="group px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#FAF9F7] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => void onSelectWorkspace(item.path)}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-semibold text-[#1A1A1A] group-hover:text-[#2B4C7E] truncate">
                          {item.name}
                        </span>
                        {item.texCount !== undefined && item.texCount > 0 && (
                          <span className="px-1.5 py-0.2 rounded bg-[#EEF3F9] text-[#2B4C7E] text-[10px] font-mono-code shrink-0">
                            {item.texCount} .tex
                          </span>
                        )}
                        {item.pdfCount !== undefined && item.pdfCount > 0 && (
                          <span className="px-1.5 py-0.2 rounded bg-[#ECFDF3] text-[#166534] text-[10px] font-mono-code shrink-0">
                            {item.pdfCount} .pdf
                          </span>
                        )}
                      </div>
                      <div className="text-[11.5px] font-mono-code text-[#6B6862] truncate mt-0.5">
                        {item.path}
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[11px] text-[#8A867E] font-mono-code mr-1">
                        {formatRelativeTime(item.lastOpenedAt)}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await api.pinRecentWorkspace(
                            item.path,
                            !item.pinned,
                          );
                          onUpdateRecent(res.recentWorkspaces);
                        }}
                        title={
                          item.pinned
                            ? t("welcome.unpinTitle")
                            : t("welcome.pinTitle")
                        }
                        className={`p-1 rounded cursor-pointer ${
                          item.pinned
                            ? "text-[#2B4C7E] bg-[#EEF3F9]"
                            : "opacity-0 group-hover:opacity-100 text-[#8A867E] hover:text-[#1A1A1A]"
                        }`}
                      >
                        <Pin className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await api.removeRecentWorkspace(item.path);
                          onUpdateRecent(res.recentWorkspaces);
                        }}
                        title={t("welcome.removeRecentTitle")}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded text-[#8A867E] hover:text-[#B42318] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
