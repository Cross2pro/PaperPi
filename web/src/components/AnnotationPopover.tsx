import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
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
  initialColor?: AnnotationColor;
  initialNote?: string;
}

interface AnchorLayout {
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
}

interface AnnotationPopoverCreateProps {
  mode: "create";
  draft: DraftAnnotationData;
  anchorRectPx: AnchorLayout;
  pageWidthPx: number;
  pageHeightPx: number;
  onSave: (data: {
    page: number;
    kind: AnnotationKind;
    rects: PtRect[];
    text?: string;
    note?: string;
    color: AnnotationColor;
    tag?: string;
    anchorLabel?: string;
  }) => Promise<void> | void;
  onAskPi?: (data: {
    page: number;
    rects: PtRect[];
    text?: string;
    note?: string;
  }) => void;
  onClose: () => void;
}

interface AnnotationPopoverViewProps {
  mode: "view";
  annotation: PaperAnnotation;
  anchorRectPx: AnchorLayout;
  pageWidthPx: number;
  pageHeightPx: number;
  annotationActions?: Array<ReaderAnnotationActionContribution & { pluginId: string }>;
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

export function AnnotationPopover(props: AnnotationPopoverProps) {
  const { t, tx } = useI18n();
  const isCreate = props.mode === "create";
  const width = isCreate ? 320 : 340;

  const [color, setColor] = useState<AnnotationColor>(
    isCreate
      ? props.draft.initialColor || "amber"
      : getAnnotationColorStyle(props.annotation.color).id,
  );
  const [tag, setTag] = useState<string>(
    isCreate ? "" : props.annotation.tag || "",
  );
  const [noteText, setNoteText] = useState<string>(
    isCreate ? props.draft.initialNote || "" : props.annotation.note || "",
  );
  const [editing, setEditing] = useState<boolean>(false);
  const [replyText, setReplyText] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);

  const annId = isCreate ? null : props.annotation.id;
  const annNote = isCreate ? "" : props.annotation.note || "";
  const annColor = isCreate ? "" : props.annotation.color || "amber";
  const annTag = isCreate ? "" : props.annotation.tag || "";

  useEffect(() => {
    if (isCreate) {
      setColor(props.draft.initialColor || "amber");
      setTag("");
      setNoteText(props.draft.initialNote || "");
      setEditing(false);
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

  const pos = useMemo(() => {
    const { anchorRectPx, pageWidthPx, pageHeightPx } = props;
    const estHeight = isCreate ? 250 : 290;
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
  }, [props, isCreate, width]);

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
          {draft.text && (
            <div
              className="px-2.5 py-1.5 rounded-md bg-[#FAF9F7] border-l-2 text-[11px] text-[#6B6862] leading-relaxed line-clamp-3"
              style={{ borderLeftColor: colorMeta.solid }}
            >
              {draft.text}
            </div>
          )}

          {/* Color swatches & optional category tags */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              {ANNOTATION_COLOR_ORDER.map((c) => {
                const cm = ANNOTATION_COLORS[c];
                const active = color === c;
                return (
                  <button
                    key={c}
                    type="button"
                    title={t(cm.labelKey)}
                    onClick={() => setColor(c)}
                    style={{ backgroundColor: cm.solid }}
                    className={`w-4 h-4 rounded-full cursor-pointer transition-transform ${
                      active
                        ? "ring-2 ring-offset-1 ring-[#2B4C7E] scale-110"
                        : "opacity-75 hover:opacity-100"
                    }`}
                  />
                );
              })}
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              {ANNOTATION_TAG_ORDER.map((tg) => {
                const tm = ANNOTATION_TAGS[tg];
                const active = tag === tg;
                return (
                  <button
                    key={tg}
                    type="button"
                    onClick={() => setTag(active ? "" : tg)}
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

          <textarea
            autoFocus
            rows={3}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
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
                      rects: draft.rects,
                      text: draft.text,
                      note: noteText.trim() || undefined,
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

  // View / Edit / Thread mode
  const {
    annotation,
    annotationActions = [],
    onUpdate,
    onAddReply,
    onDeleteReply,
    onDelete,
    onAskPi,
    onAnnotationAction,
    onClose,
  } = props;

  const colorMeta = getAnnotationColorStyle(annotation.color);
  const tagMeta = getAnnotationTagMeta(annotation.tag);
  const showNote = hasUserComment(annotation);
  const replies = annotation.replies || [];

  const handleSaveEdit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onUpdate(annotation.id, { note: noteText.trim() });
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const handleSendReply = async () => {
    const trimmed = replyText.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onAddReply(annotation.id, trimmed);
      setReplyText("");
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
      {/* Header */}
      <div className="px-3 py-2 bg-[#FAF9F7] border-b border-[#E7E5E0] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{ backgroundColor: colorMeta.solid }}
          />
          <span className="text-[11px] font-semibold text-[#1A1A1A] truncate">
            {t(kindLabelKey(annotation.kind))}
          </span>
          {annotation.anchorLabel && (
            <span className="text-[10.5px] font-mono-code text-[#6B6862] truncate">
              {annotation.anchorLabel}
            </span>
          )}
          <span className="font-mono-code text-[10px] text-[#6B6862] shrink-0">
            p.{annotation.page}
          </span>
          {annotation.resolved && (
            <span className="px-1.5 py-0.2 rounded-full bg-[#ECFDF3] border border-[#BBF7D0] text-[9.5px] font-medium text-[#166534] shrink-0">
              {t("pdf.ann.resolved")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            title={
              annotation.resolved ? t("pdf.ann.reopen") : t("pdf.ann.resolve")
            }
            onClick={() =>
              void onUpdate(annotation.id, { resolved: !annotation.resolved })
            }
            className={`p-1 rounded cursor-pointer ${
              annotation.resolved
                ? "text-[#166534] bg-[#ECFDF3] hover:bg-[#DCFCE7]"
                : "text-[#6B6862] hover:text-[#166534] hover:bg-[#ECFDF3]"
            }`}
          >
            {annotation.resolved ? (
              <RotateCcw className="w-3 h-3" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            title={t("pdf.ann.edit")}
            onClick={() => {
              setNoteText(showNote ? annotation.note || "" : "");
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
                void onDelete(annotation.id);
                onClose();
              }}
              className="p-1 rounded text-[#6B6862] hover:text-[#B42318] hover:bg-[#FDECEC] cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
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

      <div className="p-3 space-y-2.5 max-h-[340px] overflow-y-auto">
        {/* Color & Tag switchers */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            {ANNOTATION_COLOR_ORDER.map((c) => {
              const cm = ANNOTATION_COLORS[c];
              const active = colorMeta.id === c;
              return (
                <button
                  key={c}
                  type="button"
                  title={t(cm.labelKey)}
                  onClick={() => void onUpdate(annotation.id, { color: c })}
                  style={{ backgroundColor: cm.solid }}
                  className={`w-3.5 h-3.5 rounded-full cursor-pointer transition-transform ${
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
              const active = annotation.tag === tg;
              return (
                <button
                  key={tg}
                  type="button"
                  onClick={() =>
                    void onUpdate(annotation.id, { tag: active ? null : tg })
                  }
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

        {/* Quoted passage */}
        {annotation.text && (
          <div
            className="px-2.5 py-1.5 rounded-md bg-[#FAF9F7] border-l-2 text-[11px] text-[#6B6862] leading-relaxed line-clamp-4"
            style={{ borderLeftColor: colorMeta.solid }}
          >
            {annotation.text}
          </div>
        )}

        {/* Primary comment body or inline editor */}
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
                  setEditing(false);
                } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSaveEdit();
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
                onClick={() => void handleSaveEdit()}
                className="px-2.5 py-0.5 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] disabled:opacity-50 cursor-pointer"
              >
                {t("pdf.actionSave")}
              </button>
            </div>
          </div>
        ) : showNote ? (
          <div className="text-[12.5px] text-[#1A1A1A] leading-relaxed whitespace-pre-wrap break-words">
            {tagMeta && (
              <span
                style={{
                  backgroundColor: tagMeta.bg,
                  color: tagMeta.text,
                  borderColor: tagMeta.border,
                }}
                className="inline-block mr-1.5 px-1.5 py-0.2 rounded border text-[10px] font-medium align-middle"
              >
                {t(tagMeta.labelKey)}
              </span>
            )}
            <span>{annotation.note}</span>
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

        {/* Replies thread */}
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
                        onClick={() =>
                          void onDeleteReply(annotation.id, reply.id)
                        }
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

        {/* Quick Reply Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSendReply();
          }}
          className="flex items-center gap-1.5 pt-1"
        >
          <input
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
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
      </div>

      {/* Footer actions */}
      {(onAskPi || annotationActions.length > 0) && (
        <div className="px-3 py-1.5 bg-[#FAF9F7] border-t border-[#E7E5E0] flex items-center justify-between gap-1.5 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap">
            {onAskPi && (
              <button
                type="button"
                onClick={() => {
                  onAskPi(annotation);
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
                onClick={() => onAnnotationAction?.(act, annotation)}
                title={tx(act.tooltip || act.label)}
                className="px-2 py-0.5 rounded bg-white border border-[#D6D3CC] text-[10.5px] font-medium text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer"
              >
                {tx(act.label)}
              </button>
            ))}
          </div>
          <span className="text-[10px] text-[#8A867E]">
            {formatTimeShort(annotation.createdAt)}
          </span>
        </div>
      )}
    </div>
  );
}
