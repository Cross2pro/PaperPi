import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Code2,
  Copy,
  FunctionSquare,
  Loader2,
  PenTool,
  Send,
  Sparkles,
  StickyNote,
  Table2,
  Wand2,
} from "lucide-react";
import type {
  PreviewElementActionContribution,
  SemanticElement,
  SemanticElementKind,
} from "../types";
import { useI18n } from "../i18n/I18nContext";
import type { MessageKey } from "../i18n/en";

export interface PdfContextMenuProps {
  element: SemanticElement;
  page?: number;
  selectedText?: string;
  x: number;
  y: number;
  actions: PreviewElementActionContribution[];
  busyActionId?: string | null;
  onSelectAction: (
    action: PreviewElementActionContribution,
    inputValue?: string,
  ) => void | Promise<void>;
  onClose: () => void;
}

type ActionGroup = "workbench" | "ai" | "primary" | "source";

const GROUP_ORDER: ActionGroup[] = ["workbench", "ai", "primary", "source"];

const KIND_BADGE_CLASS: Record<SemanticElementKind, string> = {
  heading: "bg-[#EFECE6] text-[#4D4B46] border-[#DDD8CE]",
  paragraph: "bg-[#EEF3F9] text-[#2B4C7E] border-[#CFDCF0]",
  equation: "bg-[#FEF7EA] text-[#9A5B13] border-[#F3DEC0]",
  figure: "bg-[#ECFDF5] text-[#166534] border-[#C6EFE1]",
  table: "bg-[#F5F3FF] text-[#6B4C9A] border-[#DDD6FE]",
  list: "bg-[#EEF3F9] text-[#2B4C7E] border-[#CFDCF0]",
  abstract: "bg-[#F3F1EC] text-[#2B4C7E] border-[#E2DFD7]",
};

function kindLabelKey(kind: SemanticElementKind): MessageKey {
  switch (kind) {
    case "heading":
      return "pdf.elem.heading";
    case "equation":
      return "pdf.elem.equation";
    case "figure":
      return "pdf.elem.figure";
    case "table":
      return "pdf.elem.table";
    case "list":
      return "pdf.elem.list";
    case "abstract":
      return "pdf.elem.abstract";
    default:
      return "pdf.elem.paragraph";
  }
}

function renderActionIcon(
  action: PreviewElementActionContribution,
  isBusy: boolean,
) {
  if (isBusy) {
    return <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2B4C7E] shrink-0" />;
  }
  if (action.id === "send-to-figure-studio" || action.targetBlockId === "figures") {
    return <PenTool className="w-3.5 h-3.5 text-[#0E7C66] shrink-0" />;
  }
  if (action.id === "send-to-data-studio" || action.targetBlockId === "data") {
    return <Table2 className="w-3.5 h-3.5 text-[#9A5B13] shrink-0" />;
  }
  if (action.id === "explain-equation") {
    return <FunctionSquare className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />;
  }
  switch (action.kind) {
    case "ask-pi":
      return <Sparkles className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />;
    case "inline-rewrite":
      return <Wand2 className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />;
    case "select-source":
      return <Code2 className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />;
    case "copy-latex":
      return <Copy className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />;
    case "open-block":
      return <ArrowUpRight className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />;
    case "route":
    default:
      return <StickyNote className="w-3.5 h-3.5 text-[#7C5A26] shrink-0" />;
  }
}

function matchesElementKind(
  action: PreviewElementActionContribution,
  kind: SemanticElementKind,
): boolean {
  if (action.elementKinds === "*") return true;
  if (Array.isArray(action.elementKinds)) {
    return action.elementKinds.includes(kind);
  }
  return false;
}

export function PdfContextMenu({
  element,
  page,
  selectedText,
  x,
  y,
  actions,
  busyActionId,
  onSelectAction,
  onClose,
}: PdfContextMenuProps) {
  const { t, tx } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: x,
    top: y,
  });
  const [promptAction, setPromptAction] =
    useState<PreviewElementActionContribution | null>(null);
  const [promptValue, setPromptValue] = useState("");

  const groupedSections = useMemo(() => {
    const eligible = actions
      .filter((a) => matchesElementKind(a, element.kind))
      .sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));

    const byGroup = new Map<ActionGroup, PreviewElementActionContribution[]>();
    for (const g of GROUP_ORDER) {
      byGroup.set(g, []);
    }
    for (const action of eligible) {
      const grp: ActionGroup =
        action.group && GROUP_ORDER.includes(action.group)
          ? action.group
          : action.kind === "open-block"
            ? "workbench"
            : action.kind === "ask-pi" || action.kind === "inline-rewrite"
              ? "ai"
              : action.kind === "select-source" || action.kind === "copy-latex"
                ? "source"
                : "primary";
      byGroup.get(grp)!.push(action);
    }
    return GROUP_ORDER.map((g) => ({
      group: g,
      items: byGroup.get(g) || [],
    })).filter((s) => s.items.length > 0);
  }, [actions, element.kind]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 10;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    setPos({
      left: Math.min(Math.max(pad, x), maxLeft),
      top: Math.min(Math.max(pad, y), maxTop),
    });
  }, [x, y, groupedSections.length, promptAction?.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (promptAction) {
          setPromptAction(null);
          setPromptValue("");
        } else {
          onClose();
        }
      }
    };
    const onPointerOutside = (e: Event) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onBlur = () => onClose();

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerOutside, true);
    window.addEventListener("contextmenu", onPointerOutside, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerOutside, true);
      window.removeEventListener("contextmenu", onPointerOutside, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [onClose, promptAction]);

  if (groupedSections.length === 0) return null;

  const hasSelectedText = Boolean(selectedText && selectedText.trim().length > 0);
  const lineSpan =
    element.endLine && element.endLine !== element.startLine
      ? `L${element.startLine}–${element.endLine}`
      : `L${element.startLine}`;
  const kindLabel = t(kindLabelKey(element.kind));
  const elementDisplayLabel =
    element.meta?.title ||
    element.fingerprint?.label ||
    element.meta?.envName ||
    kindLabel;
  const pageNum = page ?? element.rects[0]?.page ?? 1;
  const badgeText = hasSelectedText ? t("pdf.selection.selectedText") : kindLabel;
  const badgeClass = hasSelectedText
    ? "bg-[#EEF3F9] text-[#2B4C7E] border-[#CFDCF0]"
    : KIND_BADGE_CLASS[element.kind];
  const headerTitle = hasSelectedText
    ? selectedText!.replace(/\s+/g, " ").trim()
    : elementDisplayLabel;
  const headerMeta = element.file ? `p.${pageNum} · ${lineSpan}` : `p.${pageNum}`;

  const handleActionClick = (action: PreviewElementActionContribution) => {
    if (busyActionId) return;
    if (action.kind === "route" && action.inputPlaceholder) {
      setPromptAction(action);
      setPromptValue("");
      return;
    }
    void onSelectAction(action);
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={headerTitle}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 w-72 rounded-xl border border-[#DFDDD6] bg-[#FFFFFF] shadow-[0_12px_36px_rgba(26,26,26,0.14)] text-[#1A1A1A] select-none overflow-hidden"
    >
      {/* Semantic Element / Selected Passage Header */}
      <div className="px-3 py-2 bg-[#F9F8F6] border-b border-[#ECEAE4] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium border shrink-0 ${badgeClass}`}
          >
            {badgeText}
          </span>
          <span
            className="text-[11.5px] font-medium text-[#1A1A1A] truncate"
            title={headerTitle}
          >
            {headerTitle}
          </span>
        </div>
        <span className="text-[10.5px] font-mono-code text-[#6B6862] shrink-0">
          {headerMeta}
        </span>
      </div>

      {/* Inline input prompt for route actions (e.g. Quick Notes) */}
      {promptAction ? (
        <form
          className="p-2.5 space-y-2 bg-[#FDFCFB]"
          onSubmit={(e) => {
            e.preventDefault();
            void onSelectAction(promptAction, promptValue);
          }}
        >
          <div className="text-[11px] font-medium text-[#1A1A1A]">
            {tx(promptAction.label)}
          </div>
          <input
            type="text"
            autoFocus
            value={promptValue}
            onChange={(e) => setPromptValue(e.target.value)}
            placeholder={
              promptAction.inputPlaceholder
                ? tx(promptAction.inputPlaceholder)
                : ""
            }
            className="w-full px-2.5 py-1.5 rounded-md border border-[#D6D3CC] bg-white text-[12px] text-[#1A1A1A] placeholder:text-[#9A968E] focus:outline-none focus:border-[#2B4C7E]"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPromptAction(null);
                setPromptValue("");
              }}
              className="px-2 py-1 rounded text-[11px] text-[#6B6862] hover:bg-[#F3F1EC] cursor-pointer"
            >
              {t("pdf.actionCancel")}
            </button>
            <button
              type="submit"
              disabled={Boolean(busyActionId)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-[#2B4C7E] text-white hover:bg-[#233E68] disabled:opacity-50 cursor-pointer"
            >
              <Send className="w-3 h-3" />
              {t("pdf.actionSave")}
            </button>
          </div>
        </form>
      ) : (
        <div className="py-1 max-h-[340px] overflow-y-auto">
          {groupedSections.map((section, idx) => (
            <div key={section.group}>
              {idx > 0 && <div className="my-1 border-t border-[#ECEAE4]" />}
              {section.items.map((action) => {
                const isBusy = busyActionId === action.id;
                return (
                  <button
                    key={`${action.pluginId}:${action.id}`}
                    type="button"
                    role="menuitem"
                    disabled={Boolean(busyActionId)}
                    onClick={() => handleActionClick(action)}
                    title={action.tooltip ? tx(action.tooltip) : undefined}
                    className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 text-[12px] text-[#1A1A1A] hover:bg-[#F4F2EC] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {renderActionIcon(action, isBusy)}
                      <span className="truncate">{tx(action.label)}</span>
                    </span>
                    {action.badge && (
                      <span className="px-1.5 py-0.5 rounded bg-[#F3F1EC] border border-[#E7E5E0] text-[10px] font-mono-code text-[#6B6862] shrink-0">
                        {tx(action.badge)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {/* Subtle footer hint */}
      <div className="px-3 py-1 border-t border-[#F0EEE9] bg-[#FAF9F7] text-[10px] text-[#9A968E] truncate">
        {t("pdf.contextShiftHint")}
      </div>
    </div>
  );
}
