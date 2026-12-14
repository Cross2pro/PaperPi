import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import type { MessageKey } from "../i18n/en";
import type {
  AnnotationColor,
  AnnotationKind,
  PaperAnnotation,
  PaperAnnotationPatch,
  ReaderAnnotationActionContribution,
} from "../types";
import { pickNextAnnotationColor } from "../utils/annotationGroups";
import {
  ANNOTATION_COLOR_ORDER,
  ANNOTATION_COLORS,
  ANNOTATION_TAG_ORDER,
  ANNOTATION_TAGS,
  getAnnotationColorStyle,
  getAnnotationTagMeta,
  hasUserComment,
} from "../utils/annotationStyles";
import type { PtRect } from "../utils/pdfTextLayout";

export interface DraftAnnotationData {
  page: number;
  kind: AnnotationKind;
  rects: PtRect[];
  text?: string;
  anchorLabel?: string;
  imageBase64?: string;
  initialColor?: AnnotationColor;
  initialNote?: string;
}

interface AnchorLayout {
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
}

export interface AnnotationCreatePayload {
  page: number;
  kind: AnnotationKind;
  rects: PtRect[];
  text?: string;
  note?: string;
  color: AnnotationColor;
  tag?: string;
  anchorLabel?: string;
  imageBase64?: string;
}

interface AnnotationPopoverCreateProps {
  mode: "create";
  draft: DraftAnnotationData;
  anchorRectPx: AnchorLayout;
  pageWidthPx: number;
  pageHeightPx: number;
  onSave: (data: AnnotationCreatePayload) => Promise<void> | void;
  onAskPi?: (data: {
    page: number;
    kind: AnnotationKind;
    rects: PtRect[];
    text?: string;
    note?: string;
    imageBase64?: string;
    anchorLabel?: string;
  }) => void;
  onClose: () => void;
}

interface AnnotationPopoverViewProps {
  mode: "view";
  annotations: PaperAnnotation[];
  activeAnnotationId: string;
  overlappingAnnotations?: PaperAnnotation[];
  initialComposing?: boolean;
  composeNonce?: number;
  anchorRectPx: AnchorLayout;
  pageWidthPx: number;
  pageHeightPx: number;
  annotationActions?: Array<ReaderAnnotationActionContribution & { pluginId: string }>;
  onSelectAnnotation: (annId: string) => void;
  onHoverAnnotation?: (annId: string | null) => void;
  onCreateSibling?: (
    data: AnnotationCreatePayload,
  ) => Promise<PaperAnnotation | void> | void;
  onUpdate: (annId: string, patch: PaperAnnotationPatch) => Promise<void> | void;
  onAddReply: (annId: string, body: string) => Promise<void> | void;
  onDeleteReply?: (annId: string, replyId: string) => Promise<void> | void;
  onDelete?: (annId: string) => Promise<void> | void;
  onAskPi?: (annotation: PaperAnnotation) => void;
  onAnnotationAction?: (
    action: ReaderAnnotationActionContribution & { pluginId: string },
    annotation: PaperAnnotation,
  ) => void;
  onClose: () => void;
}

export type AnnotationPopoverProps =
  | AnnotationPopoverCreateProps
  | AnnotationPopoverViewProps;

function kindLabelKey(kind: AnnotationKind): MessageKey {
  switch (kind) {
    case "paragraph":
      return "pdf.ann.kind.paragraph";
    case "text":
      return "pdf.ann.kind.text";
    case "region":
      return "pdf.ann.kind.region";
    case "pin":
      return "pdf.ann.kind.pin";
    case "highlight":
    default:
      return "pdf.ann.kind.highlight";
  }
}

function formatTimeShort(iso?: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

interface ColorTagPickerProps {
  selectedColor: AnnotationColor;
  selectedTag: string;
  swatchSizeClass?: string;
  onSelectColor: (c: AnnotationColor) => void;
  onSelectTag: (tg: string) => void;
}

function ColorTagPicker({
  selectedColor,
  selectedTag,
  swatchSizeClass = "w-3.5 h-3.5",
  onSelectColor,
  onSelectTag,
}: ColorTagPickerProps) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-between gap-2 flex-wrap">
      <div className="flex items-center gap-1.5">
        {ANNOTATION_COLOR_ORDER.map((c) => {
          const cm = ANNOTATION_COLORS[c];
          const active = selectedColor === c;
          return (
            <button
              key={c}
              type="button"
              title={t(cm.labelKey)}
              onClick={() => onSelectColor(c)}
              style={{ backgroundColor: cm.solid }}
              className={`${swatchSizeClass} rounded-full cursor-pointer transition-transform ${
                active
                  ? "ring-2 ring-offset-1 ring-[#2B4C7E] scale-110"
                  : "opacity-70 hover:opacity-100"
              }`}
            />
          );
        })}
      </div>

      <div className="flex items-center gap-1 flex-wrap">
        {ANNOTATION_TAG_ORDER.map((tg) => {
          const tm = ANNOTATION_TAGS[tg];
          const active = selectedTag === tg;
          return (
            <button
              key={tg}
              type="button"
              onClick={() => onSelectTag(active ? "" : tg)}
              style={
                active
                  ? {
                      backgroundColor: tm.bg,
                      color: tm.text,
                      borderColor: tm.border,
                    }
                  : undefined
              }
              className={`px-1.5 py-0.5 rounded text-[10px] border transition-colors cursor-pointer ${
                active
                  ? "font-medium"
                  : "border-[#E7E5E0] bg-white text-[#6B6862] hover:bg-[#F3F1EC]"
              }`}
            >
              {t(tm.labelKey)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function AnnotationPopover(props: AnnotationPopoverProps) {
  const { t, tx } = useI18n();
  const isCreate = props.mode === "create";

  const viewAnnotations = isCreate ? [] : props.annotations;
  const activeAnn = isCreate
    ? null
    : viewAnnotations.find((a) => a.id === props.activeAnnotationId) ||
      viewAnnotations[0] ||
      null;

  const [color, setColor] = useState<AnnotationColor>(
    isCreate
      ? props.draft.initialColor || "amber"
      : getAnnotationColorStyle(activeAnn?.color).id,
  );
  const [tag, setTag] = useState<string>(
    isCreate ? "" : activeAnn?.tag || "",
  );
  const [noteText, setNoteText] = useState<string>(
    isCreate ? props.draft.initialNote || "" : activeAnn?.note || "",
  );
  const [editing, setEditing] = useState<boolean>(false);
  const [replyText, setReplyText] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);

  const [composing, setComposing] = useState<boolean>(
    !isCreate && Boolean(props.initialComposing),
  );
  const [newColor, setNewColor] = useState<AnnotationColor>(() =>
    isCreate
      ? "amber"
      : (pickNextAnnotationColor(
          viewAnnotations,
          ANNOTATION_COLOR_ORDER,
        ) as AnnotationColor),
  );
  const [newTag, setNewTag] = useState<string>("");
  const [newNoteText, setNewNoteText] = useState<string>("");

  const annId = activeAnn?.id ?? null;
  const annNote = activeAnn?.note || "";
  const annColor = activeAnn?.color || "amber";
  const annTag = activeAnn?.tag || "";
  const initialComposingProp = isCreate ? false : Boolean(props.initialComposing);
  const composeNonceProp = isCreate ? 0 : props.composeNonce ?? 0;

  const prevClusterIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (isCreate) {
      setColor(props.draft.initialColor || "amber");
      setTag("");
      setNoteText(props.draft.initialNote || "");
      setEditing(false);
      setComposing(false);
    } else {
      setColor(getAnnotationColorStyle(annColor).id);
      setTag(annTag);
      setNoteText(annNote);
      setEditing(false);
      setReplyText("");
    }
  }, [
    isCreate,
    annId,
    annNote,
    annColor,
    annTag,
    isCreate ? props.draft.initialColor : null,
    isCreate ? props.draft.initialNote : null,
  ]);

  useEffect(() => {
    if (isCreate) return;
    const prevIds = prevClusterIdsRef.current;
    const nextIds = new Set(viewAnnotations.map((a) => a.id));
    const sharesAny = viewAnnotations.some((a) => prevIds.has(a.id));
    prevClusterIdsRef.current = nextIds;

    if (initialComposingProp) {
      setComposing(true);
      setNewColor(
        pickNextAnnotationColor(
          viewAnnotations,
          ANNOTATION_COLOR_ORDER,
        ) as AnnotationColor,
      );
      setNewTag("");
      setNewNoteText("");
    } else if (!sharesAny) {
      setComposing(false);
    }
  }, [isCreate, initialComposingProp, composeNonceProp, viewAnnotations]);

  const isMultiOrComposing =
    !isCreate && (viewAnnotations.length > 1 || composing);
  const width = isCreate ? 320 : isMultiOrComposing ? 360 : 340;
  const estHeight = isCreate ? 250 : isMultiOrComposing ? 360 : 290;

  const pos = useMemo(() => {
    const { anchorRectPx, pageWidthPx, pageHeightPx } = props;
    const clampedWidth = Math.min(width, Math.max(220, pageWidthPx - 16));
    const left = Math.min(
      Math.max(8, anchorRectPx.leftPx),
      Math.max(8, pageWidthPx - clampedWidth - 8),
    );
    const belowTop = anchorRectPx.topPx + anchorRectPx.heightPx + 8;
    const fitsBelow = belowTop + estHeight <= pageHeightPx - 8;
    const aboveTop = anchorRectPx.topPx - estHeight - 8;
    const top = fitsBelow
      ? belowTop
      : aboveTop >= 8
        ? aboveTop
        : Math.max(8, Math.min(belowTop, pageHeightPx - estHeight - 8));
    return { left, top, width: clampedWidth };
  }, [props.anchorRectPx, props.pageWidthPx, props.pageHeightPx, width, estHeight]);

  if (props.mode === "create") {
    const { draft, onSave, onAskPi, onClose } = props;
    const colorMeta = getAnnotationColorStyle(color);

    const submitCreate = async (allowEmptyNote: boolean) => {
      if (busy) return;
      const trimmed = noteText.trim();
      if (!allowEmptyNote && !trimmed) return;
      setBusy(true);
      try {
        await onSave({
          page: draft.page,
          kind: draft.kind,
          rects: draft.rects,
          text: draft.text,
          note: trimmed || undefined,
          color,
          tag: tag || undefined,
          anchorLabel: draft.anchorLabel,
          imageBase64: draft.imageBase64,
        });
        onClose();
      } finally {
        setBusy(false);
      }
    };

    return (
      <div
        onMouseDown={(e) => e.stopPropagation()}
        onMouseUp={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          width: `${pos.width}px`,
        }}
        className="absolute z-30 rounded-xl bg-white border border-[#D6D3CC] shadow-[0_12px_32px_rgba(26,26,26,0.14)] text-[#1A1A1A] select-text overflow-hidden"
      >
        <div className="px-3 py-2 bg-[#FAF9F7] border-b border-[#E7E5E0] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: colorMeta.solid }}
            />
            <span className="text-[11px] font-semibold text-[#1A1A1A] truncate">
              {t(kindLabelKey(draft.kind))}
            </span>
            {draft.anchorLabel && (
              <span className="text-[10.5px] font-mono-code text-[#6B6862] truncate">
                {draft.anchorLabel}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="font-mono-code text-[10px] text-[#6B6862]">
              p.{draft.page}
            </span>
            <button
              type="button"
              onClick={onClose}
              className="p-0.5 rounded text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#E8E5DE] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="p-3 space-y-2.5">
          {draft.imageBase64 && (
            <div className="rounded-md border border-[#E7E5E0] bg-[#FAF9F7] p-1.5 flex justify-center">
              <img
                src={draft.imageBase64}
                alt={t("pdf.ann.regionPreviewAlt")}
                className="max-h-28 max-w-full rounded object-contain"
              />
            </div>
          )}

          {draft.text && (
            <div
              className="px-2.5 py-1.5 rounded-md bg-[#FAF9F7] border-l-2 text-[11px] text-[#6B6862] leading-relaxed line-clamp-3"
              style={{ borderLeftColor: colorMeta.solid }}
            >
              {draft.text}
            </div>
          )}

          <ColorTagPicker
            selectedColor={color}
            selectedTag={tag}
            swatchSizeClass="w-4 h-4"
            onSelectColor={setColor}
            onSelectTag={setTag}
          />

          <textarea
            autoFocus
            rows={3}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void submitCreate(false);
              }
            }}
            placeholder={t("pdf.ann.commentPlaceholder")}
            className="w-full px-2.5 py-1.5 rounded-md border border-[#D6D3CC] bg-white text-[12px] text-[#1A1A1A] placeholder:text-[#9A968E] outline-none focus:border-[#2B4C7E] resize-y leading-relaxed"
          />

          <div className="flex items-center justify-between gap-1.5 pt-0.5">
            <div className="flex items-center gap-1">
              {onAskPi && (
                <button
                  type="button"
                  onClick={() => {
                    onAskPi({
                      page: draft.page,
                      kind: draft.kind,
                      rects: draft.rects,
                      text: draft.text,
                      note: noteText.trim() || undefined,
                      imageBase64: draft.imageBase64,
                      anchorLabel: draft.anchorLabel,
                    });
                    onClose();
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E7E5E0] bg-[#FAF9F7] hover:bg-[#EEF3F9] text-[11px] font-medium text-[#2B4C7E] cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" />
                  {t("pdf.ann.askPi")}
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitCreate(true)}
                className="px-2 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11px] text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer disabled:opacity-50"
              >
                {t("pdf.ann.markOnly")}
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onClose}
                className="px-2 py-1 rounded text-[11px] text-[#6B6862] hover:bg-[#F3F1EC] cursor-pointer"
              >
                {t("pdf.actionCancel")}
              </button>
              <button
                type="button"
                disabled={busy || !noteText.trim()}
                onClick={() => void submitCreate(false)}
                className="px-2.5 py-1 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] disabled:opacity-50 cursor-pointer"
              >
                {t("pdf.ann.saveComment")}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!activeAnn) return null;

  // View / Edit / Thread / Multi-Annotation mode
  const {
    annotations,
    overlappingAnnotations = [],
    annotationActions = [],
    onSelectAnnotation,
    onHoverAnnotation,
    onCreateSibling,
    onUpdate,
    onAddReply,
    onDeleteReply,
    onDelete,
    onAskPi,
    onAnnotationAction,
    onClose,
  } = props;

  const isMulti = annotations.length > 1;
  const activeColorMeta = getAnnotationColorStyle(activeAnn.color);
  const sharedText =
    activeAnn.text || annotations.find((a) => a.text)?.text || undefined;
  const sharedAnchorLabel =
    activeAnn.anchorLabel ||
    annotations.find((a) => a.anchorLabel)?.anchorLabel ||
    undefined;

  const distinctColors = (() => {
    const seen = new Set<string>();
    const out: ReturnType<typeof getAnnotationColorStyle>[] = [];
    for (const a of annotations) {
      const cm = getAnnotationColorStyle(a.color);
      if (!seen.has(cm.id)) {
        seen.add(cm.id);
        out.push(cm);
        if (out.length >= 3) break;
      }
    }
    return out;
  })();

  const handleSaveEdit = async (targetId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await onUpdate(targetId, { note: noteText.trim() });
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const handleSendReply = async (targetId: string) => {
    const trimmed = replyText.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onAddReply(targetId, trimmed);
      setReplyText("");
    } finally {
      setBusy(false);
    }
  };

  const submitSibling = async (allowEmptyNote: boolean) => {
    if (busy || !onCreateSibling) return;
    const trimmed = newNoteText.trim();
    if (!allowEmptyNote && !trimmed) return;
    setBusy(true);
    try {
      await onCreateSibling({
        page: activeAnn.page,
        kind: activeAnn.kind,
        rects: activeAnn.rects.map((r) => ({ ...r })),
        text: sharedText,
        note: trimmed || undefined,
        color: newColor,
        tag: newTag || undefined,
        anchorLabel: sharedAnchorLabel,
      });
      setNewNoteText("");
      setNewTag("");
      setComposing(false);
    } finally {
      setBusy(false);
    }
  };

  const renderNoteEditorAndThread = (ann: PaperAnnotation, showInlineTag: boolean) => {
    const cm = getAnnotationColorStyle(ann.color);
    const tm = getAnnotationTagMeta(ann.tag);
    const showNote = hasUserComment(ann);
    const replies = ann.replies || [];

    return (
      <>
        <ColorTagPicker
          selectedColor={cm.id}
          selectedTag={ann.tag || ""}
          onSelectColor={(c) => void onUpdate(ann.id, { color: c })}
          onSelectTag={(nextTag) =>
            void onUpdate(ann.id, { tag: nextTag || null })
          }
        />

        {editing ? (
          <div className="space-y-1.5">
            <textarea
              autoFocus
              rows={3}
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditing(false);
                } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSaveEdit(ann.id);
                }
              }}
              placeholder={t("pdf.ann.commentPlaceholder")}
              className="w-full px-2.5 py-1.5 rounded-md border border-[#2B4C7E] bg-white text-[12px] text-[#1A1A1A] outline-none resize-y leading-relaxed"
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="px-2 py-0.5 rounded text-[11px] text-[#6B6862] hover:bg-[#F3F1EC] cursor-pointer"
              >
                {t("pdf.actionCancel")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveEdit(ann.id)}
                className="px-2.5 py-0.5 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] disabled:opacity-50 cursor-pointer"
              >
                {t("pdf.actionSave")}
              </button>
            </div>
          </div>
        ) : showNote ? (
          <div
            className={`text-[12.5px] text-[#1A1A1A] leading-relaxed whitespace-pre-wrap break-words ${
              ann.resolved ? "line-through text-[#6B6862]" : ""
            }`}
          >
            {showInlineTag && tm && (
              <span
                style={{
                  backgroundColor: tm.bg,
                  color: tm.text,
                  borderColor: tm.border,
                }}
                className="inline-block mr-1.5 px-1.5 py-0.2 rounded border text-[10px] font-medium align-middle"
              >
                {t(tm.labelKey)}
              </span>
            )}
            <span>{ann.note}</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setNoteText("");
              setEditing(true);
            }}
            className="w-full px-2.5 py-1.5 rounded-md border border-dashed border-[#D6D3CC] text-left text-[11.5px] text-[#6B6862] hover:text-[#2B4C7E] hover:border-[#2B4C7E] hover:bg-[#FAF9F7] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            <span>{t("pdf.ann.addComment")}</span>
          </button>
        )}

        {replies.length > 0 && (
          <div className="pt-2 border-t border-[#F0EEE9] space-y-1.5">
            {replies.map((reply) => (
              <div
                key={reply.id}
                className="group/reply px-2.5 py-1.5 rounded-md bg-[#FAF9F7] border border-[#E7E5E0] text-[11.5px]"
              >
                <div className="flex items-center justify-between gap-2 text-[10px] text-[#8A867E] mb-0.5">
                  <span className="font-medium text-[#6B6862]">
                    {reply.author || t("pi.role.you")}
                  </span>
                  <div className="flex items-center gap-1">
                    <span>{formatTimeShort(reply.createdAt)}</span>
                    {onDeleteReply && (
                      <button
                        type="button"
                        onClick={() => void onDeleteReply(ann.id, reply.id)}
                        title={t("pdf.ann.delete")}
                        className="opacity-0 group-hover/reply:opacity-100 p-0.5 rounded text-[#6B6862] hover:text-[#B42318] cursor-pointer"
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="text-[#1A1A1A] leading-relaxed whitespace-pre-wrap break-words">
                  {reply.body}
                </div>
              </div>
            ))}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSendReply(ann.id);
          }}
          className="flex items-center gap-1.5 pt-1"
        >
          <input
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              }
            }}
            placeholder={t("pdf.ann.replyPlaceholder")}
            className="flex-1 min-w-0 px-2.5 py-1 rounded-md border border-[#D6D3CC] bg-white text-[11.5px] text-[#1A1A1A] placeholder:text-[#9A968E] outline-none focus:border-[#2B4C7E]"
          />
          <button
            type="submit"
            disabled={busy || !replyText.trim()}
            title={t("pdf.ann.replySend")}
            className="p-1.5 rounded-md bg-[#2B4C7E] text-white hover:bg-[#223D66] disabled:opacity-40 cursor-pointer shrink-0"
          >
            <Send className="w-3 h-3" />
          </button>
        </form>
      </>
    );
  };

  return (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        width: `${pos.width}px`,
      }}
      className="absolute z-30 rounded-xl bg-white border border-[#D6D3CC] shadow-[0_12px_32px_rgba(26,26,26,0.14)] text-[#1A1A1A] select-text overflow-hidden"
    >
      {/* Header */}
      <div className="px-3 py-2 bg-[#FAF9F7] border-b border-[#E7E5E0] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {isMulti ? (
            <span className="inline-flex items-center -space-x-0.5 shrink-0">
              {distinctColors.map((cm) => (
                <span
                  key={cm.id}
                  className="w-2 h-2 rounded-full ring-1 ring-white"
                  style={{ backgroundColor: cm.solid }}
                />
              ))}
            </span>
          ) : (
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: activeColorMeta.solid }}
            />
          )}
          <span className="text-[11px] font-semibold text-[#1A1A1A] truncate">
            {t(kindLabelKey(activeAnn.kind))}
          </span>
          {sharedAnchorLabel && (
            <span className="text-[10.5px] font-mono-code text-[#6B6862] truncate">
              {sharedAnchorLabel}
            </span>
          )}
          <span className="font-mono-code text-[10px] text-[#6B6862] shrink-0">
            p.{activeAnn.page}
          </span>
          {isMulti ? (
            <span
              title={t("pdf.ann.countBadge", { count: annotations.length })}
              className="px-1.5 py-0.2 rounded-full bg-[#EEF3F9] text-[#2B4C7E] font-mono-code text-[10px] font-medium shrink-0"
            >
              {annotations.length}
            </span>
          ) : (
            activeAnn.resolved &&
            !composing && (
              <span className="px-1.5 py-0.2 rounded-full bg-[#ECFDF3] border border-[#BBF7D0] text-[9.5px] font-medium text-[#166534] shrink-0">
                {t("pdf.ann.resolved")}
              </span>
            )
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onCreateSibling && (
            <button
              type="button"
              title={t("pdf.ann.addAnotherTitle")}
              onClick={() => {
                if (!composing) {
                  setNewColor(
                    pickNextAnnotationColor(
                      annotations,
                      ANNOTATION_COLOR_ORDER,
                    ) as AnnotationColor,
                  );
                  setNewTag("");
                  setNewNoteText("");
                  setComposing(true);
                } else {
                  setComposing(false);
                }
              }}
              className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10.5px] font-medium cursor-pointer transition-colors ${
                composing
                  ? "bg-[#2B4C7E] text-white"
                  : "bg-[#EEF3F9] text-[#2B4C7E] hover:bg-[#DCE7F5]"
              }`}
            >
              <MessageSquarePlus className="w-3 h-3" />
              <span>{t("pdf.ann.addAnother")}</span>
            </button>
          )}

          {!isMulti && !composing && (
            <>
              <button
                type="button"
                title={
                  activeAnn.resolved ? t("pdf.ann.reopen") : t("pdf.ann.resolve")
                }
                onClick={() =>
                  void onUpdate(activeAnn.id, { resolved: !activeAnn.resolved })
                }
                className={`p-1 rounded cursor-pointer ${
                  activeAnn.resolved
                    ? "text-[#166534] bg-[#ECFDF3] hover:bg-[#DCFCE7]"
                    : "text-[#6B6862] hover:text-[#166534] hover:bg-[#ECFDF3]"
                }`}
              >
                {activeAnn.resolved ? (
                  <RotateCcw className="w-3 h-3" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                title={t("pdf.ann.edit")}
                onClick={() => {
                  setNoteText(hasUserComment(activeAnn) ? activeAnn.note || "" : "");
                  setEditing(true);
                }}
                className="p-1 rounded text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#E8E5DE] cursor-pointer"
              >
                <Pencil className="w-3 h-3" />
              </button>
              {onDelete && (
                <button
                  type="button"
                  title={t("pdf.ann.delete")}
                  onClick={() => {
                    void onDelete(activeAnn.id);
                    onClose();
                  }}
                  className="p-1 rounded text-[#6B6862] hover:text-[#B42318] hover:bg-[#FDECEC] cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#E8E5DE] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-3 space-y-2.5 max-h-[400px] overflow-y-auto">
        {activeAnn.imageAsset && (
          <div className="rounded-md border border-[#E7E5E0] bg-[#FAF9F7] p-1.5 flex justify-center">
            <img
              src={`/api/p/literature-hub/annotation-assets/${encodeURIComponent(activeAnn.imageAsset)}`}
              alt={t("pdf.ann.regionPreviewAlt")}
              className="max-h-28 max-w-full rounded object-contain"
            />
          </div>
        )}

        {sharedText && (
          <div
            className="px-2.5 py-1.5 rounded-md bg-[#FAF9F7] border-l-2 text-[11px] text-[#6B6862] leading-relaxed line-clamp-4"
            style={{ borderLeftColor: activeColorMeta.solid }}
          >
            {sharedText}
          </div>
        )}

        {/* Inline Sibling Composer */}
        {composing && onCreateSibling && (
          <div className="rounded-lg border border-[#2B4C7E] bg-[#FAF9F7] p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[#2B4C7E]">
                {t("pdf.ann.newOnSegment")}
              </span>
              <span className="font-mono-code text-[10px] text-[#8A867E]">
                #{annotations.length + 1}
              </span>
            </div>

            <ColorTagPicker
              selectedColor={newColor}
              selectedTag={newTag}
              onSelectColor={setNewColor}
              onSelectTag={setNewTag}
            />

            <textarea
              autoFocus
              rows={3}
              value={newNoteText}
              onChange={(e) => setNewNoteText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setComposing(false);
                } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void submitSibling(false);
                }
              }}
              placeholder={t("pdf.ann.commentPlaceholder")}
              className="w-full px-2.5 py-1.5 rounded-md border border-[#D6D3CC] bg-white text-[12px] text-[#1A1A1A] placeholder:text-[#9A968E] outline-none focus:border-[#2B4C7E] resize-y leading-relaxed"
            />

            <div className="flex items-center justify-between gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitSibling(true)}
                className="px-2 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11px] text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer disabled:opacity-50"
              >
                {t("pdf.ann.markOnly")}
              </button>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setComposing(false)}
                  className="px-2 py-1 rounded text-[11px] text-[#6B6862] hover:bg-[#E8E5DE] cursor-pointer"
                >
                  {t("pdf.actionCancel")}
                </button>
                <button
                  type="button"
                  disabled={busy || !newNoteText.trim()}
                  onClick={() => void submitSibling(false)}
                  className="px-2.5 py-1 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] disabled:opacity-50 cursor-pointer"
                >
                  {t("pdf.ann.saveComment")}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Single vs Multi-annotation list */}
        {!isMulti ? (
          renderNoteEditorAndThread(activeAnn, true)
        ) : (
          <div className="space-y-2">
            {annotations.map((ann, idx) => {
              const cm = getAnnotationColorStyle(ann.color);
              const tm = getAnnotationTagMeta(ann.tag);
              const isCardActive = ann.id === activeAnn.id;
              const showAnnNote = hasUserComment(ann);
              const annReplies = ann.replies || [];
              const showDistinctQuote = Boolean(
                ann.text &&
                  sharedText &&
                  ann.text.trim() !== sharedText.trim(),
              );

              return (
                <div
                  key={ann.id}
                  onMouseEnter={() => onHoverAnnotation?.(ann.id)}
                  onMouseLeave={() => onHoverAnnotation?.(null)}
                  style={{
                    borderLeftWidth: "3px",
                    borderLeftColor: cm.solid,
                  }}
                  className={`rounded-lg border transition-colors bg-white overflow-hidden ${
                    isCardActive
                      ? "border-[#2B4C7E] ring-1 ring-[#2B4C7E]/25"
                      : "border-[#E7E5E0] hover:border-[#D6D3CC]"
                  } ${ann.resolved ? "opacity-75" : ""}`}
                >
                  {!isCardActive ? (
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectAnnotation(ann.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onSelectAnnotation(ann.id);
                        }
                      }}
                      className="p-2 cursor-pointer hover:bg-[#FAF9F7] space-y-1 group/card outline-none"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                          <span
                            style={{
                              backgroundColor: cm.pillBg,
                              color: cm.pillText,
                            }}
                            className="px-1.5 py-0.2 rounded font-mono-code text-[10px] font-semibold shrink-0"
                          >
                            #{idx + 1}
                          </span>
                          {tm && (
                            <span
                              style={{
                                backgroundColor: tm.bg,
                                color: tm.text,
                                borderColor: tm.border,
                              }}
                              className="px-1.5 py-0.2 rounded border text-[9.5px] font-medium shrink-0"
                            >
                              {t(tm.labelKey)}
                            </span>
                          )}
                          {ann.resolved && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] text-[#166534] font-medium shrink-0">
                              <CheckCircle2 className="w-2.5 h-2.5" />
                              {t("pdf.ann.resolved")}
                            </span>
                          )}
                          {annReplies.length > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-mono-code text-[#2B4C7E] shrink-0">
                              <MessageSquare className="w-2.5 h-2.5" />
                              {annReplies.length}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <span className="text-[10px] text-[#8A867E]">
                            {formatTimeShort(ann.createdAt)}
                          </span>
                          <button
                            type="button"
                            title={
                              ann.resolved ? t("pdf.ann.reopen") : t("pdf.ann.resolve")
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              void onUpdate(ann.id, { resolved: !ann.resolved });
                            }}
                            className="opacity-0 group-hover/card:opacity-100 p-0.5 rounded text-[#6B6862] hover:text-[#166534] hover:bg-[#ECFDF3] cursor-pointer"
                          >
                            {ann.resolved ? (
                              <RotateCcw className="w-2.5 h-2.5" />
                            ) : (
                              <CheckCircle2 className="w-2.5 h-2.5" />
                            )}
                          </button>
                          {onDelete && (
                            <button
                              type="button"
                              title={t("pdf.ann.delete")}
                              onClick={(e) => {
                                e.stopPropagation();
                                void onDelete(ann.id);
                              }}
                              className="opacity-0 group-hover/card:opacity-100 p-0.5 rounded text-[#6B6862] hover:text-[#B42318] hover:bg-[#FDECEC] cursor-pointer"
                            >
                              <Trash2 className="w-2.5 h-2.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {showDistinctQuote && (
                        <div className="text-[10.5px] text-[#8A867E] truncate">
                          “{ann.text}”
                        </div>
                      )}

                      {showAnnNote ? (
                        <div
                          className={`text-[12px] text-[#1A1A1A] leading-snug line-clamp-3 whitespace-pre-wrap break-words ${
                            ann.resolved ? "line-through text-[#6B6862]" : ""
                          }`}
                        >
                          {ann.note}
                        </div>
                      ) : (
                        <div className="text-[11px] italic text-[#8A867E]">
                          {t("pdf.ann.noCommentLabel")}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="px-2.5 py-1.5 bg-[#FAF9F7] border-b border-[#E7E5E0] flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            style={{
                              backgroundColor: cm.pillBg,
                              color: cm.pillText,
                            }}
                            className="px-1.5 py-0.2 rounded font-mono-code text-[10px] font-semibold shrink-0"
                          >
                            #{idx + 1}
                          </span>
                          {ann.resolved && (
                            <span className="px-1.5 py-0.2 rounded-full bg-[#ECFDF3] border border-[#BBF7D0] text-[9.5px] font-medium text-[#166534] shrink-0">
                              {t("pdf.ann.resolved")}
                            </span>
                          )}
                          <span className="text-[10px] text-[#8A867E]">
                            {formatTimeShort(ann.createdAt)}
                          </span>
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            title={
                              ann.resolved ? t("pdf.ann.reopen") : t("pdf.ann.resolve")
                            }
                            onClick={() =>
                              void onUpdate(ann.id, { resolved: !ann.resolved })
                            }
                            className={`p-1 rounded cursor-pointer ${
                              ann.resolved
                                ? "text-[#166534] bg-[#ECFDF3]"
                                : "text-[#6B6862] hover:text-[#166534] hover:bg-[#ECFDF3]"
                            }`}
                          >
                            {ann.resolved ? (
                              <RotateCcw className="w-3 h-3" />
                            ) : (
                              <CheckCircle2 className="w-3 h-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            title={t("pdf.ann.edit")}
                            onClick={() => {
                              setNoteText(showAnnNote ? ann.note || "" : "");
                              setEditing(true);
                            }}
                            className="p-1 rounded text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#E8E5DE] cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          {onDelete && (
                            <button
                              type="button"
                              title={t("pdf.ann.delete")}
                              onClick={() => void onDelete(ann.id)}
                              className="p-1 rounded text-[#6B6862] hover:text-[#B42318] hover:bg-[#FDECEC] cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="p-2.5 space-y-2">
                        {showDistinctQuote && (
                          <div className="px-2 py-1 rounded bg-[#FAF9F7] text-[10.5px] text-[#6B6862] line-clamp-2">
                            {ann.text}
                          </div>
                        )}

                        {renderNoteEditorAndThread(ann, false)}

                        {(onAskPi || annotationActions.length > 0) && (
                          <div className="pt-1.5 border-t border-[#F0EEE9] flex items-center gap-1 flex-wrap">
                            {onAskPi && (
                              <button
                                type="button"
                                onClick={() => {
                                  onAskPi(ann);
                                  onClose();
                                }}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#D6D3CC] text-[10.5px] font-medium text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer"
                              >
                                <Sparkles className="w-3 h-3" />
                                {t("pdf.ann.askPi")}
                              </button>
                            )}
                            {annotationActions.map((act) => (
                              <button
                                key={`${act.pluginId}:${act.id}`}
                                type="button"
                                onClick={() => onAnnotationAction?.(act, ann)}
                                title={tx(act.tooltip || act.label)}
                                className="px-2 py-0.5 rounded bg-white border border-[#D6D3CC] text-[10.5px] font-medium text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer"
                              >
                                {tx(act.label)}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Overlapping different-segment annotations at the same click point */}
      {overlappingAnnotations.length > 0 && (
        <div className="px-3 py-1.5 bg-[#FAF9F7] border-t border-[#E7E5E0] flex items-center gap-1.5 flex-wrap text-[10.5px]">
          <span className="text-[#8A867E] shrink-0">
            {t("pdf.ann.overlappingAtPoint")}
          </span>
          {overlappingAnnotations.map((other) => {
            const oColor = getAnnotationColorStyle(other.color);
            return (
              <button
                key={other.id}
                type="button"
                onClick={() => onSelectAnnotation(other.id)}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-[#D6D3CC] hover:border-[#2B4C7E] text-[#1A1A1A] cursor-pointer"
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: oColor.solid }}
                />
                <span>{t(kindLabelKey(other.kind))}</span>
                {other.anchorLabel && (
                  <span className="font-mono-code text-[10px] text-[#6B6862]">
                    {other.anchorLabel}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Outer footer actions (Single-annotation mode) */}
      {!isMulti && (onAskPi || annotationActions.length > 0) && (
        <div className="px-3 py-1.5 bg-[#FAF9F7] border-t border-[#E7E5E0] flex items-center justify-between gap-1.5 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap">
            {onAskPi && (
              <button
                type="button"
                onClick={() => {
                  onAskPi(activeAnn);
                  onClose();
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#D6D3CC] text-[10.5px] font-medium text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                {t("pdf.ann.askPi")}
              </button>
            )}
            {annotationActions.map((act) => (
              <button
                key={`${act.pluginId}:${act.id}`}
                type="button"
                onClick={() => onAnnotationAction?.(act, activeAnn)}
                title={tx(act.tooltip || act.label)}
                className="px-2 py-0.5 rounded bg-white border border-[#D6D3CC] text-[10.5px] font-medium text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer"
              >
                {tx(act.label)}
              </button>
            ))}
          </div>
          <span className="text-[10px] text-[#8A867E]">
            {formatTimeShort(activeAnn.createdAt)}
          </span>
        </div>
      )}
    </div>
  );
}
