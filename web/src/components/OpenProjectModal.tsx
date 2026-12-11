import { useEffect, useState } from "react";
import {
  ArrowUp,
  Check,
  Clock,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { FsBrowseResponse, RecentWorkspaceEntry } from "../types";

interface OpenProjectModalProps {
  open: boolean;
  currentRoot: string | null;
  recentWorkspaces: RecentWorkspaceEntry[];
  onClose: () => void;
  onSelectWorkspace: (absPath: string) => Promise<void>;
}

export function OpenProjectModal({
  open,
  currentRoot,
  recentWorkspaces,
  onClose,
  onSelectWorkspace,
}: OpenProjectModalProps) {
  const { t } = useI18n();
  const [pathInput, setPathInput] = useState(currentRoot || "");
  const [browseData, setBrowseData] = useState<FsBrowseResponse | null>(null);
  const [loadingDir, setLoadingDir] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [pickingFinder, setPickingFinder] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDir = async (dir?: string) => {
    setLoadingDir(true);
    setError(null);
    try {
      const res = await api.browseFs(dir);
      setBrowseData(res);
      setPathInput(res.currentDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDir(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setPathInput(currentRoot || "");
    setError(null);
    void loadDir(currentRoot || undefined);
  }, [open, currentRoot]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const openPath = async (targetPath: string) => {
    const clean = targetPath.trim();
    if (!clean || switching) return;
    setSwitching(true);
    setError(null);
    try {
      await onSelectWorkspace(clean);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitching(false);
    }
  };

  const handleFinderPick = async () => {
    if (pickingFinder || switching) return;
    setPickingFinder(true);
    setError(null);
    try {
      const res = await api.pickFolder();
      if (res.cancelled) return;
      if (res.unsupported) {
        setError(res.error || "Native folder picker is unavailable.");
        return;
      }
      if (res.path) {
        setPathInput(res.path);
        await openPath(res.path);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingFinder(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[740px] bg-[#F9F8F6] border border-[#D6D3CC] rounded-lg shadow-xl overflow-hidden flex flex-col max-h-[84vh]">
        {/* Header */}
        <div className="px-5 py-3.5 bg-white border-b border-[#E7E5E0] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <FolderOpen className="w-4 h-4 text-[#2B4C7E] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold text-[#1A1A1A] leading-tight">
                {t("project.modalTitle")}
              </h2>
              <p className="text-[12px] text-[#6B6862] mt-0.5 truncate">
                {t("project.modalDesc")}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#F3F1EC] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Direct path bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void openPath(pathInput);
          }}
          className="px-5 py-3 bg-[#FAF9F7] border-b border-[#E7E5E0] flex items-center gap-2"
        >
          <input
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            placeholder={t("project.pathPlaceholder")}
            className="flex-1 min-w-0 px-3 py-1.5 rounded border border-[#D6D3CC] bg-white font-mono-code text-[12px] text-[#1A1A1A] outline-none focus:border-[#2B4C7E]"
          />
          <button
            type="button"
            onClick={() => void handleFinderPick()}
            disabled={pickingFinder || switching}
            className="px-3 py-1.5 rounded border border-[#D6D3CC] bg-white hover:bg-[#F3F1EC] text-[12px] font-medium text-[#1A1A1A] cursor-pointer disabled:opacity-50 shrink-0"
          >
            {pickingFinder ? "…" : t("project.finderPick")}
          </button>
          <button
            type="submit"
            disabled={switching || !pathInput.trim()}
            className="px-3.5 py-1.5 rounded bg-[#2B4C7E] hover:bg-[#223D66] text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
          >
            {switching && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {t("project.openPath")}
          </button>
        </form>

        {error && (
          <div className="mx-5 mt-3 px-3 py-2 rounded border border-[#F5C2C0] bg-[#FDECEC] text-[12px] text-[#B42318]">
            {error}
          </div>
        )}

        {/* Body: Recent + Folder Browser */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5">
          {recentWorkspaces.length > 0 && (
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6B6862] mb-2">
                <Clock className="w-3.5 h-3.5" />
                <span>{t("project.recent")}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {recentWorkspaces.map((item) => {
                  const isActive = item.path === currentRoot;
                  return (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => void openPath(item.path)}
                      className={`text-left px-3 py-2 rounded-md border transition-colors cursor-pointer ${
                        isActive
                          ? "bg-[#EEF3F9] border-[#2B4C7E]"
                          : "bg-white border-[#E7E5E0] hover:border-[#C4C0B8]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-semibold text-[#1A1A1A] truncate">
                          {item.name}
                        </span>
                        {isActive && (
                          <span className="inline-flex items-center gap-1 text-[10.5px] text-[#2B4C7E] font-medium shrink-0">
                            <Check className="w-3 h-3" />
                            {t("project.active")}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono-code text-[#6B6862] truncate mt-0.5">
                        {item.path}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Folder Browser */}
          <div className="bg-white border border-[#E7E5E0] rounded-lg overflow-hidden">
            <div className="px-3.5 py-2.5 bg-[#F3F1EC] border-b border-[#E7E5E0] flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6B6862] mr-1">
                  {t("project.browse")}
                </span>
                {browseData?.parentDir && (
                  <button
                    type="button"
                    onClick={() => void loadDir(browseData.parentDir!)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#D6D3CC] bg-white hover:bg-[#FAF9F7] text-[11px] text-[#1A1A1A] cursor-pointer"
                  >
                    <ArrowUp className="w-3 h-3" />
                    {t("project.parentDir")}
                  </button>
                )}
                {(browseData?.quickPaths || []).map((q) => (
                  <button
                    key={q.path}
                    type="button"
                    onClick={() => void loadDir(q.path)}
                    className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                      browseData?.currentDir === q.path
                        ? "border-[#2B4C7E] bg-[#EEF3F9] text-[#2B4C7E] font-medium"
                        : "border-[#D6D3CC] bg-white hover:bg-[#FAF9F7] text-[#6B6862]"
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>

              {browseData && (
                <button
                  type="button"
                  disabled={switching}
                  onClick={() => void openPath(browseData.currentDir)}
                  className="px-2.5 py-1 rounded bg-[#2B4C7E] hover:bg-[#223D66] text-white text-[11.5px] font-medium cursor-pointer shrink-0"
                >
                  {t("project.openCurrent")}
                </button>
              )}
            </div>

            <div className="divide-y divide-[#F3F1EC] max-h-[280px] overflow-y-auto">
              {loadingDir ? (
                <div className="px-4 py-8 text-center text-[12px] text-[#6B6862] inline-flex items-center justify-center w-full gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading…</span>
                </div>
              ) : (browseData?.entries || []).length === 0 ? (
                <div className="px-4 py-8 text-center text-[12px] text-[#8A867E]">
                  {t("project.emptyDir")}
                </div>
              ) : (
                (browseData?.entries || []).map((entry) => (
                  <div
                    key={entry.path}
                    className="px-3.5 py-2 flex items-center justify-between gap-2 hover:bg-[#FAF9F7]"
                  >
                    <button
                      type="button"
                      onClick={() => void loadDir(entry.path)}
                      className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                    >
                      <Folder
                        className={`w-4 h-4 shrink-0 ${
                          entry.hasTex ? "text-[#2B4C7E]" : "text-[#8A867E]"
                        }`}
                      />
                      <span className="text-[12.5px] text-[#1A1A1A] font-medium truncate">
                        {entry.name}
                      </span>
                      {entry.texCount > 0 && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#EEF3F9] text-[#2B4C7E] text-[10.5px] font-mono-code shrink-0">
                          <FileText className="w-2.5 h-2.5" />
                          {entry.texCount} .tex
                        </span>
                      )}
                      {entry.pdfCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-[#ECFDF3] text-[#166534] text-[10.5px] font-mono-code shrink-0">
                          {entry.pdfCount} .pdf
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => void openPath(entry.path)}
                      className="px-2.5 py-1 rounded border border-[#E7E5E0] bg-white hover:border-[#2B4C7E] hover:text-[#2B4C7E] text-[11.5px] text-[#6B6862] cursor-pointer shrink-0"
                    >
                      {t("project.openPath")}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
