import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Code2,
  Copy,
  Layers,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  Minus,
  Plus,
  Send,
  Sparkles,
  StickyNote,
  Trash2,
  Wand2,
} from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import {
  ANNOTATION_COLOR_ORDER,
  ANNOTATION_COLORS,
  hasUserComment,
} from "../utils/annotationStyles";
import type { ReaderSemanticElement } from "../utils/pdfReaderElements";
import type { PtRect, PdfParagraph } from "../utils/pdfTextLayout";
import type {
  AnnotationColor,
  AnnotationKind,
  PaperAnnotation,
  PdfAskPiPayload,
  PreviewTextSelection,
  ReaderActionContribution,
  ReaderAnnotationActionContribution,
  SemanticElementKind,
} from "../types";

const KIND_BADGE_CLASS: Record<SemanticElementKind, string> = {
  heading: "bg-[#EFECE6] text-[#4D4B46] border-[#DDD8CE]",
  paragraph: "bg-[#EEF3F9] text-[#2B4C7E] border-[#CFDCF0]",
  equation: "bg-[#FEF7EA] text-[#9A5B13] border-[#F3DEC0]",
  figure: "bg-[#ECFDF5] text-[#166534] border-[#C6EFE1]",
  table: "bg-[#F5F3FF] text-[#6B4C9A] border-[#DDD6FE]",
  list: "bg-[#EEF3F9] text-[#2B4C7E] border-[#CFDCF0]",
  abstract: "bg-[#F3F1EC] text-[#2B4C7E] border-[#E2DFD7]",
};

export type PdfPageContextTarget =
  | {
      kind: "reader-selection";
      page: number;
      selection: {
        page: number;
        rects: PtRect[];
        anchorRect: PtRect;
        text: string;
      };
      snapshotDataUrl?: string;
    }
  | {
      kind: "reader-annotation";
      page: number;
      annotation: PaperAnnotation;
      annotations?: PaperAnnotation[];
      snapshotDataUrl?: string;
    }
  | {
      kind: "reader-paragraph";
      page: number;
      paragraph: PdfParagraph;
      snapshotDataUrl?: string;
    }
  | {
      kind: "reader-element";
      page: number;
      element: ReaderSemanticElement;
      snapshotDataUrl?: string;
    }
  | {
      kind: "reader-page";
      page: number;
      xPt: number;
      yPt: number;
      cropRect: PtRect;
      snapshotDataUrl?: string;
    }
  | {
      kind: "preview-page";
      page: number;
      xPt: number;
      yPt: number;
      selection?: PreviewTextSelection;
      snapshotDataUrl?: string;
    };

export interface PdfPageContextMenuProps {
  target: PdfPageContextTarget;
  x: number;
  y: number;
  readerActions?: ReaderActionContribution[];
  annotationActions?: Array<
    ReaderAnnotationActionContribution & { pluginId: string }
  >;
  inspectAll?: boolean;
  hasSemanticElements?: boolean;
  hasInverseSync?: boolean;
  canLocateOrRewrite?: boolean;
  onQuickHighlight?: (
    kind: AnnotationKind,
    page: number,
    rects: PtRect[],
    text: string,
    color: AnnotationColor,
    anchorLabel?: string,
  ) => void;
  onCommentSelectionOrParagraph?: (
    kind: "text" | "paragraph" | "region" | "pin",
    page: number,
    rects: PtRect[],
    text?: string,
    anchorLabel?: string,
  ) => void;
  onOpenAnnotation?: (annotation: PaperAnnotation) => void;
  onAddAnnotationOnSameSegment?: (annotation: PaperAnnotation) => void;
  onDeleteAnnotation?: (annotation: PaperAnnotation) => void;
  onAskPi?: (opts: PdfAskPiPayload) => void;
  onTriggerReaderAction?: (opts: {
    action: ReaderActionContribution;
    page: number;
    rect: PtRect;
    imageBase64: string;
    label: string;
    text?: string;
    inputText?: string;
  }) => void;
  onTriggerAnnotationAction?: (opts: {
    action: ReaderAnnotationActionContribution & { pluginId: string };
    annotation: PaperAnnotation;
  }) => void;
  onCopyText?: (text: string) => void;
  onPreviewTextCommand?: (
    kind: "locate" | "rewrite" | "ask-pi",
    selection: PreviewTextSelection,
    snapshotDataUrl?: string,
  ) => void;
  onJumpNearestSource?: (page: number, xPt: number, yPt: number) => void;
  onToggleInspect?: () => void;
  onZoomChange?: (op: "fit" | "in" | "out") => void;
  onClose: () => void;
}

function MenuItemButton({
  icon,
  label,
  danger,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`w-full px-3 py-1.5 text-left flex items-center gap-2 text-[12px] transition-colors cursor-pointer ${
        danger
          ? "text-[#B42318] hover:bg-[#FDECEC]"
          : "text-[#1A1A1A] hover:bg-[#F4F2EC]"
      }`}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}

export function PdfPageContextMenu({
  target,
  x,
  y,
  readerActions = [],
  annotationActions = [],
  inspectAll = false,
  hasSemanticElements = false,
  hasInverseSync = false,
  canLocateOrRewrite = false,
  onQuickHighlight,
  onCommentSelectionOrParagraph,
  onOpenAnnotation,
  onAddAnnotationOnSameSegment,
  onDeleteAnnotation,
  onAskPi,
  onTriggerReaderAction,
  onTriggerAnnotationAction,
  onCopyText,
  onPreviewTextCommand,
  onJumpNearestSource,
  onToggleInspect,
  onZoomChange,
  onClose,
}: PdfPageContextMenuProps) {
  const { t, tx } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: x,
    top: y,
  });
  const [promptAction, setPromptAction] =
    useState<ReaderActionContribution | null>(null);
  const [promptValue, setPromptValue] = useState("");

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
  }, [x, y, target.kind, promptAction?.id]);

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

  let badgeText = t("pdf.ctx.pageTitle", { page: target.page });
  let badgeClass = "bg-[#F3F1EC] text-[#4D4B46] border-[#E2DFD7]";
  let headerTitle = "";

  if (target.kind === "reader-selection") {
    badgeText = t("pdf.selection.selectedText");
    badgeClass = "bg-[#EEF3F9] text-[#2B4C7E] border-[#CFDCF0]";
    headerTitle = target.selection.text;
  } else if (target.kind === "reader-annotation") {
    const group =
      target.annotations && target.annotations.length > 0
        ? target.annotations
        : [target.annotation];
    badgeText =
      group.length > 1
        ? `${t("pdf.ctx.annotationTitle")} · ${group.length}`
        : t("pdf.ctx.annotationTitle");
    badgeClass = "bg-[#FEF6E7] text-[#9A5B13] border-[#F3DEC0]";
    headerTitle = hasUserComment(target.annotation)
      ? target.annotation.note || ""
      : target.annotation.text || t("read.highlightFallback");
  } else if (target.kind === "reader-paragraph") {
    badgeText = t("pdf.ctx.paragraphTitle", {
      index: target.paragraph.index,
    });
    badgeClass = "bg-[#EEF3F9] text-[#2B4C7E] border-[#CFDCF0]";
    headerTitle = target.paragraph.text;
  } else if (target.kind === "reader-element") {
    const el = target.element;
    const kindLabel = t(`pdf.elem.${el.kind}`);
    badgeText =
      el.meta.title &&
      (el.kind === "figure" || el.kind === "table" || el.kind === "equation")
        ? `${kindLabel} · ${el.meta.title}`
        : kindLabel;
    badgeClass = KIND_BADGE_CLASS[el.kind];
    headerTitle = el.text || el.caption || el.meta.title || kindLabel;
  } else if (target.kind === "preview-page" && target.selection) {
    badgeText = t("pdf.selection.selectedText");
    badgeClass = "bg-[#EEF3F9] text-[#2B4C7E] border-[#CFDCF0]";
    headerTitle = target.selection.text;
  }

  const extraReaderActions = readerActions.filter(
    (a) => !(a.id === "ask-pi" && !a.promptTemplate),
  );

  const activeRegion: {
    rect: PtRect;
    imageBase64: string;
    label: string;
    text?: string;
  } | null =
    target.kind === "reader-selection"
      ? {
          rect: target.selection.anchorRect,
          imageBase64: target.snapshotDataUrl || "",
          label: `p.${target.page}`,
          text: target.selection.text,
        }
      : target.kind === "reader-paragraph"
        ? {
            rect: target.paragraph.bbox,
            imageBase64: target.snapshotDataUrl || "",
            label: `p.${target.page} · ¶${target.paragraph.index}`,
            text: target.paragraph.text,
          }
        : target.kind === "reader-element"
          ? (() => {
              const b = target.element.bboxByPage[target.page];
              if (!b) return null;
              return {
                rect: {
                  x: b.xPt,
                  y: b.yPt,
                  width: b.widthPt,
                  height: b.heightPt,
                },
                imageBase64: target.snapshotDataUrl || "",
                label: `p.${target.page} · ${badgeText}`,
                text: target.element.text || target.element.caption || undefined,
              };
            })()
          : target.kind === "reader-page"
            ? {
                rect: target.cropRect,
                imageBase64: target.snapshotDataUrl || "",
                label: t("pdf.regionLabel", { page: target.page }),
              }
            : null;

  const handleReaderAction = (action: ReaderActionContribution) => {
    if (!activeRegion) return;
    if (action.kind === "route" && action.inputPlaceholder) {
      setPromptAction(action);
      setPromptValue("");
      return;
    }
    onClose();
    onTriggerReaderAction?.({
      action,
      page: target.page,
      rect: activeRegion.rect,
      imageBase64: activeRegion.imageBase64,
      label: activeRegion.label,
      text: activeRegion.text,
    });
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={headerTitle || badgeText}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 w-72 rounded-xl border border-[#DFDDD6] bg-[#FFFFFF] shadow-[0_12px_36px_rgba(26,26,26,0.14)] text-[#1A1A1A] select-none overflow-hidden"
    >
      {/* Header */}
      <div className="px-3 py-2 bg-[#F9F8F6] border-b border-[#ECEAE4] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium border shrink-0 ${badgeClass}`}
          >
            {badgeText}
          </span>
          {headerTitle && (
            <span
              className="text-[11.5px] font-medium text-[#1A1A1A] truncate"
              title={headerTitle}
            >
              {headerTitle}
            </span>
          )}
        </div>
        <span className="text-[10.5px] font-mono-code text-[#6B6862] shrink-0">
          p.{target.page}
        </span>
      </div>

      {/* Inline input form for contributed route actions (Quick Note / Team Hub) */}
      {promptAction && activeRegion ? (
        <form
          className="p-2.5 space-y-2 bg-[#FDFCFB]"
          onSubmit={(e) => {
            e.preventDefault();
            onClose();
            onTriggerReaderAction?.({
              action: promptAction,
              page: target.page,
              rect: activeRegion.rect,
              imageBase64: activeRegion.imageBase64,
              label: activeRegion.label,
              text: activeRegion.text,
              inputText: promptValue.trim(),
            });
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
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-[#2B4C7E] text-white hover:bg-[#233E68] cursor-pointer"
            >
              <Send className="w-3 h-3" />
              {t("pdf.actionSave")}
            </button>
          </div>
        </form>
      ) : (
        <div className="py-1 max-h-[360px] overflow-y-auto">
          {/* 1. Read Mode: Selected Text */}
          {target.kind === "reader-selection" && (
            <>
              <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#6B6862]">
                  {t("pdf.ctx.quickHighlight")}
                </span>
                <div className="inline-flex items-center gap-1.5">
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
                          onClose();
                          onQuickHighlight?.(
                            "text",
                            target.selection.page,
                            target.selection.rects,
                            target.selection.text,
                            c,
                          );
                        }}
                        style={{ backgroundColor: cm.solid }}
                        className="w-3.5 h-3.5 rounded-full cursor-pointer hover:scale-115 transition-transform"
                      />
                    );
                  })}
                </div>
              </div>
              <MenuItemButton
                icon={
                  <MessageSquarePlus className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                }
                label={t("pdf.ctx.commentSelection")}
                onClick={() => {
                  onClose();
                  onCommentSelectionOrParagraph?.(
                    "text",
                    target.selection.page,
                    target.selection.rects,
                    target.selection.text,
                  );
                }}
              />
              {onAskPi && (
                <MenuItemButton
                  icon={
                    <Sparkles className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                  }
                  label={t("pdf.ctx.askPiSelection")}
                  onClick={() => {
                    onClose();
                    onAskPi({
                      reference: {
                        kind: "selection",
                        label: `p.${target.selection.page}`,
                        location: `p.${target.selection.page}`,
                        page: target.selection.page,
                        text: target.selection.text,
                      },
                    });
                  }}
                />
              )}
              {extraReaderActions.length > 0 && (
                <>
                  <div className="my-1 border-t border-[#ECEAE4]" />
                  {extraReaderActions.map((act) => (
                    <MenuItemButton
                      key={`${act.pluginId}:${act.id}`}
                      icon={
                        act.kind === "ask-pi" ? (
                          <Sparkles className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                        ) : (
                          <StickyNote className="w-3.5 h-3.5 text-[#7C5A26] shrink-0" />
                        )
                      }
                      label={tx(act.label)}
                      onClick={() => handleReaderAction(act)}
                    />
                  ))}
                </>
              )}
              <div className="my-1 border-t border-[#ECEAE4]" />
              <MenuItemButton
                icon={<Copy className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />}
                label={t("pdf.ctx.copySelection")}
                onClick={() => {
                  onClose();
                  onCopyText?.(target.selection.text);
                }}
              />
            </>
          )}

          {/* 2. Read Mode: Existing Annotation */}
          {target.kind === "reader-annotation" &&
            (() => {
              const group =
                target.annotations && target.annotations.length > 0
                  ? target.annotations
                  : [target.annotation];
              return (
                <>
                  <MenuItemButton
                    icon={
                      <MessageSquare className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                    }
                    label={
                      group.length > 1
                        ? t("pdf.ctx.openAnnotationsCount", { count: group.length })
                        : t("pdf.ctx.openAnnotation")
                    }
                    onClick={() => {
                      onClose();
                      onOpenAnnotation?.(target.annotation);
                    }}
                  />
                  {target.annotation.rects.length > 0 && onQuickHighlight && (
                    <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-[#6B6862]">
                        {t("pdf.ctx.quickHighlight")}
                      </span>
                      <div className="inline-flex items-center gap-1.5">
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
                                onClose();
                                onQuickHighlight(
                                  target.annotation.kind,
                                  target.annotation.page,
                                  target.annotation.rects,
                                  target.annotation.text || "",
                                  c,
                                  target.annotation.anchorLabel,
                                );
                              }}
                              style={{ backgroundColor: cm.solid }}
                              className="w-3.5 h-3.5 rounded-full cursor-pointer hover:scale-115 transition-transform"
                            />
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {onAddAnnotationOnSameSegment && (
                    <MenuItemButton
                      icon={
                        <MessageSquarePlus className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                      }
                      label={t("pdf.ctx.addAnotherComment")}
                      onClick={() => {
                        onClose();
                        onAddAnnotationOnSameSegment(target.annotation);
                      }}
                    />
                  )}
                  {onAskPi && (
                    <MenuItemButton
                      icon={
                        <Sparkles className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                      }
                      label={t("pdf.ann.askPi")}
                      onClick={() => {
                        const ann = target.annotation;
                        onClose();
                        onAskPi({
                          reference: {
                            kind:
                              ann.kind === "region" ? "region" : "annotation",
                            label: ann.anchorLabel
                              ? `p.${ann.page} · ${ann.anchorLabel}`
                              : `p.${ann.page}`,
                            location: `p.${ann.page}`,
                            page: ann.page,
                            annotationId: ann.id,
                            text: ann.text?.trim() || undefined,
                            note: hasUserComment(ann) ? ann.note?.trim() : undefined,
                            ...(ann.kind === "region" && target.snapshotDataUrl
                              ? { imageBase64: target.snapshotDataUrl }
                              : {}),
                          },
                          ...(ann.kind === "region" && ann.imageAsset
                            ? { imageAsset: ann.imageAsset }
                            : {}),
                        });
                      }}
                    />
                  )}
                  {annotationActions.length > 0 && (
                    <>
                      <div className="my-1 border-t border-[#ECEAE4]" />
                      {annotationActions.map((act) => (
                        <MenuItemButton
                          key={`${act.pluginId}:${act.id}`}
                          icon={
                            <StickyNote className="w-3.5 h-3.5 text-[#7C5A26] shrink-0" />
                          }
                          label={tx(act.label)}
                          onClick={() => {
                            onClose();
                            onTriggerAnnotationAction?.({
                              action: act,
                              annotation: target.annotation,
                            });
                          }}
                        />
                      ))}
                    </>
                  )}
                  {(target.annotation.text ||
                    target.annotation.note ||
                    (group.length === 1 && onDeleteAnnotation)) && (
                    <div className="my-1 border-t border-[#ECEAE4]" />
                  )}
                  {(target.annotation.text || target.annotation.note) && (
                    <MenuItemButton
                      icon={
                        <Copy className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
                      }
                      label={t("pdf.selection.copy")}
                      onClick={() => {
                        onClose();
                        onCopyText?.(
                          target.annotation.text || target.annotation.note || "",
                        );
                      }}
                    />
                  )}
                  {group.length === 1 && onDeleteAnnotation && (
                    <MenuItemButton
                      danger
                      icon={
                        <Trash2 className="w-3.5 h-3.5 text-[#B42318] shrink-0" />
                      }
                      label={t("pdf.ctx.deleteAnnotation")}
                      onClick={() => {
                        onClose();
                        onDeleteAnnotation(target.annotation);
                      }}
                    />
                  )}
                </>
              );
            })()}

          {/* 3. Read Mode: Paragraph */}
          {target.kind === "reader-paragraph" && (
            <>
              <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#6B6862]">
                  {t("pdf.ctx.quickHighlight")}
                </span>
                <div className="inline-flex items-center gap-1.5">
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
                          onClose();
                          onQuickHighlight?.(
                            "paragraph",
                            target.page,
                            target.paragraph.lineRects,
                            target.paragraph.text,
                            c,
                            `¶${target.paragraph.index}`,
                          );
                        }}
                        style={{ backgroundColor: cm.solid }}
                        className="w-3.5 h-3.5 rounded-full cursor-pointer hover:scale-115 transition-transform"
                      />
                    );
                  })}
                </div>
              </div>
              <MenuItemButton
                icon={
                  <MessageSquarePlus className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                }
                label={t("pdf.ctx.commentParagraph")}
                onClick={() => {
                  onClose();
                  onCommentSelectionOrParagraph?.(
                    "paragraph",
                    target.page,
                    target.paragraph.lineRects,
                    target.paragraph.text,
                    `¶${target.paragraph.index}`,
                  );
                }}
              />
              {onAskPi && (
                <MenuItemButton
                  icon={
                    <Sparkles className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                  }
                  label={t("pdf.ctx.askPiParagraph")}
                  onClick={() => {
                    onClose();
                    onAskPi({
                      reference: {
                        kind: "element",
                        label: `p.${target.page} · ¶${target.paragraph.index}`,
                        location: `p.${target.page} · ¶${target.paragraph.index}`,
                        page: target.page,
                        text: target.paragraph.text,
                      },
                    });
                  }}
                />
              )}
              {extraReaderActions.length > 0 && (
                <>
                  <div className="my-1 border-t border-[#ECEAE4]" />
                  {extraReaderActions.map((act) => (
                    <MenuItemButton
                      key={`${act.pluginId}:${act.id}`}
                      icon={
                        act.kind === "ask-pi" ? (
                          <Sparkles className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                        ) : (
                          <StickyNote className="w-3.5 h-3.5 text-[#7C5A26] shrink-0" />
                        )
                      }
                      label={tx(act.label)}
                      onClick={() => handleReaderAction(act)}
                    />
                  ))}
                </>
              )}
              <div className="my-1 border-t border-[#ECEAE4]" />
              <MenuItemButton
                icon={<Copy className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />}
                label={t("pdf.ctx.copyParagraph")}
                onClick={() => {
                  onClose();
                  onCopyText?.(target.paragraph.text);
                }}
              />
            </>
          )}

          {/* 3b. Read Mode: Clickable Semantic Element */}
          {target.kind === "reader-element" &&
            (() => {
              const el = target.element;
              const annKind =
                el.kind === "figure" ||
                el.kind === "table" ||
                el.kind === "equation"
                  ? "region"
                  : "paragraph";
              const anchorLabel = el.meta.title || t(`pdf.elem.${el.kind}`);
              return (
                <>
                  <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[#6B6862]">
                      {t("pdf.ctx.quickHighlight")}
                    </span>
                    <div className="inline-flex items-center gap-1.5">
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
                              onClose();
                              onQuickHighlight?.(
                                annKind,
                                target.page,
                                el.ptRects,
                                el.text,
                                c,
                                anchorLabel,
                              );
                            }}
                            style={{ backgroundColor: cm.solid }}
                            className="w-3.5 h-3.5 rounded-full cursor-pointer hover:scale-115 transition-transform"
                          />
                        );
                      })}
                    </div>
                  </div>
                  <MenuItemButton
                    icon={
                      <MessageSquarePlus className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                    }
                    label={t("pdf.selection.comment")}
                    onClick={() => {
                      onClose();
                      onCommentSelectionOrParagraph?.(
                        annKind,
                        target.page,
                        el.ptRects,
                        el.text,
                        anchorLabel,
                      );
                    }}
                  />
                  {onAskPi && (
                    <MenuItemButton
                      icon={
                        <Sparkles className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                      }
                      label={t("pdf.selection.askPi")}
                      onClick={() => {
                        onClose();
                        onAskPi({
                          reference: {
                            kind: "element",
                            label: `p.${target.page} · ${anchorLabel}`,
                            location: `p.${target.page} · ${anchorLabel}`,
                            page: target.page,
                            elementId: el.id,
                            text: el.text || el.caption || undefined,
                          },
                        });
                      }}
                    />
                  )}
                  {extraReaderActions.length > 0 && activeRegion && (
                    <>
                      <div className="my-1 border-t border-[#ECEAE4]" />
                      {extraReaderActions.map((act) => (
                        <MenuItemButton
                          key={`${act.pluginId}:${act.id}`}
                          icon={
                            act.kind === "ask-pi" ? (
                              <Sparkles className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                            ) : (
                              <StickyNote className="w-3.5 h-3.5 text-[#7C5A26] shrink-0" />
                            )
                          }
                          label={tx(act.label)}
                          onClick={() => handleReaderAction(act)}
                        />
                      ))}
                    </>
                  )}
                  {el.text && (
                    <>
                      <div className="my-1 border-t border-[#ECEAE4]" />
                      <MenuItemButton
                        icon={
                          <Copy className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
                        }
                        label={t("pdf.selection.copy")}
                        onClick={() => {
                          onClose();
                          onCopyText?.(el.text);
                        }}
                      />
                    </>
                  )}
                </>
              );
            })()}

          {/* 4. Read Mode: Blank Page / Region */}
          {target.kind === "reader-page" && (
            <>
              <MenuItemButton
                icon={
                  <MessageSquarePlus className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                }
                label={t("pdf.ctx.addPageNote")}
                onClick={() => {
                  onClose();
                  onCommentSelectionOrParagraph?.(
                    "pin",
                    target.page,
                    [
                      {
                        x: Math.max(8, target.xPt - 10),
                        y: Math.max(8, target.yPt - 10),
                        width: 20,
                        height: 20,
                      },
                    ],
                  );
                }}
              />
              {onAskPi && (
                <MenuItemButton
                  icon={
                    <Sparkles className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                  }
                  label={t("pdf.ctx.askPiPage")}
                  onClick={() => {
                    onClose();
                    onAskPi({
                      reference: {
                        kind: "page",
                        label: `p.${target.page}`,
                        location: `p.${target.page}`,
                        page: target.page,
                      },
                    });
                  }}
                />
              )}
              <div className="my-1 border-t border-[#ECEAE4]" />
              {hasSemanticElements && (
                <MenuItemButton
                  icon={
                    <Layers
                      className={`w-3.5 h-3.5 shrink-0 ${
                        inspectAll ? "text-[#2B4C7E]" : "text-[#6B6862]"
                      }`}
                    />
                  }
                  label={t("pdf.ctx.toggleInspect")}
                  onClick={() => {
                    onClose();
                    onToggleInspect?.();
                  }}
                />
              )}
              <div className="my-1 border-t border-[#ECEAE4]" />
              <MenuItemButton
                icon={
                  <Maximize2 className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
                }
                label={t("pdf.ctx.fitWidth")}
                onClick={() => {
                  onClose();
                  onZoomChange?.("fit");
                }}
              />
              <MenuItemButton
                icon={<Plus className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />}
                label={t("pdf.ctx.zoomIn")}
                onClick={() => {
                  onClose();
                  onZoomChange?.("in");
                }}
              />
              <MenuItemButton
                icon={<Minus className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />}
                label={t("pdf.ctx.zoomOut")}
                onClick={() => {
                  onClose();
                  onZoomChange?.("out");
                }}
              />
            </>
          )}

          {/* 5. Write Mode: Page / Non-semantic Area / Standalone Fallback */}
          {target.kind === "preview-page" && (
            <>
              {target.selection && (
                <>
                  {canLocateOrRewrite && (
                    <>
                      <MenuItemButton
                        icon={
                          <Code2 className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
                        }
                        label={t("pdf.selection.locate")}
                        onClick={() => {
                          const sel = target.selection!;
                          onClose();
                          onPreviewTextCommand?.("locate", sel);
                        }}
                      />
                      <MenuItemButton
                        icon={
                          <Wand2 className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                        }
                        label={t("pdf.selection.rewrite")}
                        onClick={() => {
                          const sel = target.selection!;
                          onClose();
                          onPreviewTextCommand?.("rewrite", sel);
                        }}
                      />
                    </>
                  )}
                  <MenuItemButton
                    icon={
                      <Sparkles className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                    }
                    label={t("pdf.selection.askPi")}
                    onClick={() => {
                      const sel = target.selection!;
                      const snap = target.snapshotDataUrl;
                      onClose();
                      onPreviewTextCommand?.("ask-pi", sel, snap);
                    }}
                  />
                  <MenuItemButton
                    icon={
                      <Copy className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
                    }
                    label={t("pdf.selection.copy")}
                    onClick={() => {
                      const txt = target.selection!.text;
                      onClose();
                      onCopyText?.(txt);
                    }}
                  />
                  <div className="my-1 border-t border-[#ECEAE4]" />
                </>
              )}

              {hasInverseSync && (
                <MenuItemButton
                  icon={
                    <Code2 className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
                  }
                  label={t("pdf.ctx.jumpNearestSource")}
                  onClick={() => {
                    onClose();
                    onJumpNearestSource?.(target.page, target.xPt, target.yPt);
                  }}
                />
              )}
              {hasSemanticElements && (
                <MenuItemButton
                  icon={
                    <Layers
                      className={`w-3.5 h-3.5 shrink-0 ${
                        inspectAll ? "text-[#2B4C7E]" : "text-[#6B6862]"
                      }`}
                    />
                  }
                  label={t("pdf.ctx.toggleInspect")}
                  onClick={() => {
                    onClose();
                    onToggleInspect?.();
                  }}
                />
              )}
              {(hasInverseSync || hasSemanticElements) && (
                <div className="my-1 border-t border-[#ECEAE4]" />
              )}
              <MenuItemButton
                icon={
                  <Maximize2 className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />
                }
                label={t("pdf.ctx.fitWidth")}
                onClick={() => {
                  onClose();
                  onZoomChange?.("fit");
                }}
              />
              <MenuItemButton
                icon={<Plus className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />}
                label={t("pdf.ctx.zoomIn")}
                onClick={() => {
                  onClose();
                  onZoomChange?.("in");
                }}
              />
              <MenuItemButton
                icon={<Minus className="w-3.5 h-3.5 text-[#6B6862] shrink-0" />}
                label={t("pdf.ctx.zoomOut")}
                onClick={() => {
                  onClose();
                  onZoomChange?.("out");
                }}
              />
            </>
          )}
        </div>
      )}

      <div className="px-3 py-1 border-t border-[#F0EEE9] bg-[#FAF9F7] text-[10px] text-[#9A968E] truncate">
        {t("pdf.contextShiftHint")}
      </div>
    </div>
  );
}
