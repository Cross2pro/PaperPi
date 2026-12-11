import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Palette, Search, SlidersHorizontal, X } from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { useTheme } from "../theme/ThemeContext";
import type {
  ResolvedThemeState,
  ThemeAppearance,
  ThemeCatalogEntry,
  ThemeContribution,
} from "../types";

interface ThemeQuickPickerProps {
  open: boolean;
  themeState: ResolvedThemeState;
  onClose: () => void;
  onApplied: () => Promise<void>;
  onOpenCustomizeBlock: (blockId: string) => void;
}

type GroupId = "light" | "dark" | "hc" | "custom";

function getAppearanceBadgeLabel(type: ThemeAppearance): string {
  if (type === "dark") return "Dark";
  if (type === "hc-dark") return "HC Dark";
  if (type === "hc-light") return "HC Light";
  return "Light";
}

function getGroupForEntry(entry: ThemeCatalogEntry): GroupId {
  if (entry.custom) return "custom";
  if (entry.type === "hc-dark" || entry.type === "hc-light") return "hc";
  if (entry.type === "dark") return "dark";
  return "light";
}

export function ThemeQuickPicker({
  open,
  themeState,
  onClose,
  onApplied,
  onOpenCustomizeBlock,
}: ThemeQuickPickerProps) {
  const { tx } = useI18n();
  const { setPreviewTheme } = useTheme();
  const [query, setQuery] = useState("");
  const [themesById, setThemesById] = useState<Record<string, ThemeContribution>>({});
  const [activeIndex, setActiveIndex] = useState(0);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const seed: Record<string, ThemeContribution> = {};
    if (themeState.activeTheme) {
      seed[themeState.activeTheme.id] = themeState.activeTheme;
    }
    for (const c of themeState.contributedThemes) {
      seed[c.id] = c;
    }
    setThemesById(seed);

    if (themeState.themesRoute) {
      void api
        .callPluginRoute<{ themes?: ThemeContribution[] }>(
          themeState.themesRoute,
          "GET",
        )
        .then((res) => {
          if (!res?.themes) return;
          const map: Record<string, ThemeContribution> = { ...seed };
          for (const t of res.themes) {
            map[t.id] = t;
          }
          setThemesById(map);
        })
        .catch(() => {
          // ignore fetch errors; fallback to activeTheme / catalog
        });
    }

    const activeIdx = Math.max(
      0,
      themeState.catalog.findIndex((c) => c.id === themeState.activeTheme?.id),
    );
    setActiveIndex(activeIdx);
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 15);
    return () => {
      window.clearTimeout(id);
    };
  }, [open, themeState]);

  const groupedSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = themeState.catalog.filter((entry) => {
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.id.toLowerCase().includes(q) ||
        entry.type.toLowerCase().includes(q) ||
        (entry.description || "").toLowerCase().includes(q)
      );
    });

    const buckets: Record<GroupId, ThemeCatalogEntry[]> = {
      light: [],
      dark: [],
      hc: [],
      custom: [],
    };
    for (const entry of filtered) {
      buckets[getGroupForEntry(entry)].push(entry);
    }

    const defs: Array<{ id: GroupId; label: string; items: ThemeCatalogEntry[] }> = [
      { id: "light", label: "Light Themes", items: buckets.light },
      { id: "dark", label: "Dark Themes", items: buckets.dark },
      { id: "hc", label: "High Contrast", items: buckets.hc },
      { id: "custom", label: "Custom Themes", items: buckets.custom },
    ];
    return defs.filter((s) => s.items.length > 0);
  }, [themeState.catalog, query]);

  const flatItems = useMemo(
    () => groupedSections.flatMap((s) => s.items),
    [groupedSections],
  );

  useEffect(() => {
    setActiveIndex((idx) => {
      if (flatItems.length === 0) return 0;
      return Math.min(Math.max(0, idx), flatItems.length - 1);
    });
  }, [flatItems.length]);

  const previewById = (id: string | undefined) => {
    if (!id) return;
    const full = themesById[id];
    if (full) {
      setPreviewTheme(full);
    }
  };

  const handleClose = () => {
    setPreviewTheme(null);
    onClose();
  };

  const handleApply = async (themeId: string) => {
    if (!themeState.applyRoute || applyingId) {
      handleClose();
      return;
    }
    setApplyingId(themeId);
    try {
      await api.callPluginRoute(themeState.applyRoute, "POST", { themeId });
      setPreviewTheme(null);
      await onApplied();
      onClose();
    } catch {
      setPreviewTheme(null);
      onClose();
    } finally {
      setApplyingId(null);
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPreviewTheme(null);
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose, setPreviewTheme]);

  if (!open) return null;

  let runningFlatIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-14 px-4"
      style={{ backgroundColor: "rgba(0, 0, 0, 0.28)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tx("Select Color Theme")}
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-popover)",
          color: "var(--ink-primary)",
        }}
        className="w-full max-w-[520px] rounded-xl border shadow-2xl overflow-hidden flex flex-col max-h-[75vh]"
      >
        {/* Search Input Header */}
        <div
          style={{
            borderColor: "var(--border-hairline)",
            backgroundColor: "var(--bg-chrome)",
          }}
          className="px-3.5 py-2.5 border-b flex items-center gap-2.5"
        >
          <Search
            style={{ color: "var(--accent)" }}
            className="w-4 h-4 shrink-0"
          />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                if (flatItems.length === 0) return;
                const next = (activeIndex + 1) % flatItems.length;
                setActiveIndex(next);
                previewById(flatItems[next]?.id);
                itemRefs.current[next]?.scrollIntoView({ block: "nearest" });
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (flatItems.length === 0) return;
                const next =
                  (activeIndex - 1 + flatItems.length) % flatItems.length;
                setActiveIndex(next);
                previewById(flatItems[next]?.id);
                itemRefs.current[next]?.scrollIntoView({ block: "nearest" });
              } else if (e.key === "Enter") {
                e.preventDefault();
                const item = flatItems[activeIndex];
                if (item) void handleApply(item.id);
              }
            }}
            placeholder={tx("Select Color Theme (Up/Down to preview, Enter to apply)")}
            style={{ color: "var(--ink-primary)" }}
            className="flex-1 bg-transparent border-0 outline-none text-[13px] placeholder:opacity-60"
          />
          <button
            type="button"
            onClick={handleClose}
            style={{ color: "var(--ink-secondary)" }}
            className="p-1 rounded hover:opacity-80 cursor-pointer"
            title={tx("Close")}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Grouped Theme List */}
        <div className="flex-1 min-h-0 overflow-y-auto py-1.5 px-1.5 space-y-2">
          {flatItems.length === 0 ? (
            <div
              style={{ color: "var(--ink-secondary)" }}
              className="py-8 text-center text-[12.5px]"
            >
              {tx("No matching themes found.")}
            </div>
          ) : (
            groupedSections.map((group) => (
              <div key={group.id} className="space-y-0.5">
                <div
                  style={{ color: "var(--ink-muted)" }}
                  className="px-2.5 pt-1 pb-0.5 text-[10.5px] font-semibold uppercase tracking-wider"
                >
                  {tx(group.label)}
                </div>
                {group.items.map((entry) => {
                  runningFlatIndex += 1;
                  const itemIdx = runningFlatIndex;
                  const isHighlighted = itemIdx === activeIndex;
                  const isCurrent = entry.id === themeState.activeTheme?.id;
                  return (
                    <button
                      key={entry.id}
                      ref={(el) => {
                        itemRefs.current[itemIdx] = el;
                      }}
                      type="button"
                      onMouseEnter={() => {
                        setActiveIndex(itemIdx);
                        previewById(entry.id);
                      }}
                      onClick={() => void handleApply(entry.id)}
                      style={{
                        backgroundColor: isHighlighted
                          ? "var(--accent-soft)"
                          : "transparent",
                        color: isHighlighted
                          ? "var(--accent)"
                          : "var(--ink-primary)",
                      }}
                      className="w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          style={{ borderColor: "var(--border-hairline)" }}
                          className="inline-flex items-center rounded overflow-hidden border shrink-0 shadow-2xs"
                        >
                          {entry.preview.map((hex, sIdx) => (
                            <span
                              key={sIdx}
                              style={{ backgroundColor: hex }}
                              className="w-3 h-4 block"
                            />
                          ))}
                        </span>
                        <span className="text-[12.5px] font-medium truncate">
                          {tx(entry.name)}
                        </span>
                        {isCurrent && (
                          <Check
                            style={{ color: "var(--accent)" }}
                            className="w-3.5 h-3.5 shrink-0"
                          />
                        )}
                      </div>

                      <span
                        style={{
                          backgroundColor: "var(--bg-sidebar)",
                          borderColor: "var(--border-hairline)",
                          color: "var(--ink-secondary)",
                        }}
                        className="text-[10.5px] px-1.5 py-0.5 rounded border shrink-0"
                      >
                        {tx(getAppearanceBadgeLabel(entry.type))}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            borderColor: "var(--border-hairline)",
            backgroundColor: "var(--bg-chrome)",
          }}
          className="px-3.5 py-2 border-t flex items-center justify-between gap-2 text-[11.5px]"
        >
          <span
            style={{ color: "var(--ink-muted)" }}
            className="inline-flex items-center gap-1.5 truncate"
          >
            <Palette className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {themeState.autoDetectColorScheme
                ? tx("Auto OS Light/Dark active")
                : tx("Press Esc to cancel preview")}
            </span>
          </span>

          {themeState.customizeBlockId && (
            <button
              type="button"
              onClick={() => {
                setPreviewTheme(null);
                onOpenCustomizeBlock(themeState.customizeBlockId!);
                onClose();
              }}
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-popover)",
                color: "var(--accent)",
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11.5px] font-medium hover:opacity-90 cursor-pointer shrink-0"
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span>{tx("Customize Colors & Import VS Code Theme…")}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
