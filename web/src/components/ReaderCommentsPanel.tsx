import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Copy,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Plus,
  RotateCcw,
  Search,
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
  groupAnnotationsBySegment,
  pickNextAnnotationColor,
} from "../utils/annotationGroups";
import {
  ANNOTATION_COLOR_ORDER,
  ANNOTATION_COLORS,
  ANNOTATION_TAG_ORDER,
  ANNOTATION_TAGS,
  formatAnnotationsMarkdown,
  getAnnotationColorStyle,
  getAnnotationTagMeta,
  hasUserComment,
  sortAnnotations,
} from "../utils/annotationStyles";

interface ReaderCommentsPanelProps {
  paperTitle: string;
  currentPage: number;
  annotations: PaperAnnotation[];
  activeAnnotationId: string | null;
  hoveredAnnotationId: string | null;
  annotationActions?: Array<ReaderAnnotationActionContribution & { pluginId: string }>;
  onSelectAnnotation: (ann: PaperAnnotation, openPopover?: boolean) => void;
  onHoverAnnotation: (annId: string | null) => void;
  onCreatePageComment: (opts: {
    page: number;
    note: string;
    color: AnnotationColor;
    tag?: string;
  }) => Promise<void>;
  onCreateAnnotation?: (
    ann: Omit<PaperAnnotation, "id" | "paperId" | "createdAt">,
  ) => Promise<PaperAnnotation | void>;
  onUpdateAnnotation: (annId: string, patch: PaperAnnotationPatch) => Promise<void>;
  onAddReply: (annId: string, body: string) => Promise<void>;
  onDeleteReply: (annId: string, replyId: string) => Promise<void>;
  onDeleteAnnotation: (annId: string) => Promise<void>;
  onAskPi: (ann: PaperAnnotation) => void;
  onAnnotationAction: (
    action: ReaderAnnotationActionContribution & { pluginId: string },
    ann: PaperAnnotation,
  ) => void;
  onCopiedMarkdown: () => void;
}

type StatusFilter = "all" | "open" | "resolved" | "commented";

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

export function ReaderCommentsPanel({
  paperTitle,
  currentPage,
  annotations,
  activeAnnotationId,
  hoveredAnnotationId,
  annotationActions = [],
  onSelectAnnotation,
  onHoverAnnotation,
  onCreatePageComment,
  onCreateAnnotation,
  onUpdateAnnotation,
  onAddReply,
  onDeleteReply,
  onDeleteAnnotation,
  onAskPi,
  onAnnotationAction,
  onCopiedMarkdown,
}: ReaderCommentsPanelProps) {
  const { t, tx } = useI18n();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [colorFilter, setColorFilter] = useState<AnnotationColor | null>(null);

  const [showNewComposer, setShowNewComposer] = useState(false);
  const [newPageText, setNewPageText] = useState("");
  const [newPageColor, setNewPageColor] = useState<AnnotationColor>("blue");
  const [newPageTag, setNewPageTag] = useState<string>("");
  const [savingNew, setSavingNew] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [replyOpenIds, setReplyOpenIds] = useState<Record<string, boolean>>({});
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const [addingSiblingForId, setAddingSiblingForId] = useState<string | null>(null);
  const [siblingNote, setSiblingNote] = useState("");
  const [siblingColor, setSiblingColor] = useState<AnnotationColor>("blue");
  const [siblingTag, setSiblingTag] = useState<string>("");
  const [savingSibling, setSavingSibling] = useState(false);

  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    if (!activeAnnotationId) return;
    const card = cardRefs.current.get(activeAnnotationId);
    if (card) {
      card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [activeAnnotationId]);

  const sorted = useMemo(() => sortAnnotations(annotations), [annotations]);

  const clusterMetaById = useMemo(() => {
    const map = new Map<
      string,
      { index: number; total: number; siblings: PaperAnnotation[] }
    >();
    const clusters = groupAnnotationsBySegment(annotations);
    for (const cluster of clusters) {
      const total = cluster.annotations.length;
      cluster.annotations.forEach((ann, idx) => {
        map.set(ann.id, {
          index: idx + 1,
          total,
          siblings: cluster.annotations,
        });
      });
    }
    return map;
  }, [annotations]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sorted.filter((ann) => {
      if (statusFilter === "open" && ann.resolved) return false;
      if (statusFilter === "resolved" && !ann.resolved) return false;
      if (
        statusFilter === "commented" &&
        !hasUserComment(ann) &&
        (!ann.replies || ann.replies.length === 0)
      ) {
        return false;
      }
      if (colorFilter && getAnnotationColorStyle(ann.color).id !== colorFilter) {
        return false;
      }
      if (q) {
        const hay = [
          ann.note || "",
          ann.text || "",
          ann.tag || "",
          ann.anchorLabel || "",
          ...(ann.replies || []).map((r) => r.body),
        ]
          .join("\n")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sorted, statusFilter, colorFilter, search]);

  const handleSaveNewPageComment = async () => {
    const trimmed = newPageText.trim();
    if (!trimmed || savingNew) return;
    setSavingNew(true);
    try {
      await onCreatePageComment({
        page: currentPage,
        note: trimmed,
        color: newPageColor,
        tag: newPageTag || undefined,
      });
      setNewPageText("");
      setNewPageTag("");
      setShowNewComposer(false);
    } finally {
      setSavingNew(false);
    }
  };

  const handleSaveSiblingAnnotation = async (ann: PaperAnnotation) => {
    const trimmed = siblingNote.trim();
    if (!trimmed || savingSibling || !onCreateAnnotation) return;
    setSavingSibling(true);
    try {
      await onCreateAnnotation({
        page: ann.page,
        kind: ann.kind,
        rects: ann.rects.map((r) => ({ ...r })),
        text: ann.text,
        anchorLabel: ann.anchorLabel,
        note: trimmed,
        color: siblingColor,
        tag: siblingTag || undefined,
      });
      setSiblingNote("");
      setSiblingTag("");
      setAddingSiblingForId(null);
    } finally {
      setSavingSibling(false);
    }
  };

  const handleCopyMarkdown = async () => {
    const md = formatAnnotationsMarkdown(paperTitle, annotations);
    try {
      await navigator.clipboard.writeText(md);
      onCopiedMarkdown();
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-white">
      {/* Panel Header */}
      <div className="px-3 py-2 border-b border-[#E7E5E0] bg-[#FAF9F7] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <MessageSquare className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
          <span className="text-[12px] font-semibold text-[#1A1A1A] truncate">
            {t("read.comments.title")}
          </span>
          <span className="px-1.5 py-0.2 rounded-full bg-[#EEF3F9] text-[#2B4C7E] font-mono-code text-[10px] font-medium shrink-0">
            {annotations.length}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {annotations.length > 0 && (
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              title={t("read.comments.exportMd")}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[10.5px] font-medium text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              <span>{t("read.comments.exportMd")}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowNewComposer((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10.5px] font-medium cursor-pointer transition-colors ${
              showNewComposer
                ? "bg-[#2B4C7E] text-white"
                : "bg-[#EEF3F9] text-[#2B4C7E] hover:bg-[#DCE7F5]"
            }`}
          >
            <Plus className="w-3 h-3" />
            <span>{t("read.comments.addPageComment")}</span>
          </button>
        </div>
      </div>

      {/* Collapsible Quick Page Comment Composer */}
      {showNewComposer && (
        <div className="p-2.5 border-b border-[#E7E5E0] bg-[#F9F8F6] space-y-2 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {ANNOTATION_COLOR_ORDER.map((c) => {
                const cm = ANNOTATION_COLORS[c];
                const active = newPageColor === c;
                return (
                  <button
                    key={c}
                    type="button"
                    title={t(cm.labelKey)}
                    onClick={() => setNewPageColor(c)}
                    style={{ backgroundColor: cm.solid }}
                    className={`w-3.5 h-3.5 rounded-full cursor-pointer transition-transform ${
                      active
                        ? "ring-2 ring-offset-1 ring-[#2B4C7E] scale-110"
                        : "opacity-75 hover:opacity-100"
                    }`}
                  />
                );
              })}
            </div>
            <span className="font-mono-code text-[10px] text-[#6B6862]">
              p.{currentPage}
            </span>
          </div>

          <div className="flex items-center gap-1 flex-wrap">
            {ANNOTATION_TAG_ORDER.map((tg) => {
              const tm = ANNOTATION_TAGS[tg];
              const active = newPageTag === tg;
              return (
                <button
                  key={tg}
                  type="button"
                  onClick={() => setNewPageTag(active ? "" : tg)}
                  style={
                    active
                      ? {
                          backgroundColor: tm.bg,
                          color: tm.text,
                          borderColor: tm.border,
                        }
                      : undefined
                  }
                  className={`px-1.5 py-0.5 rounded text-[10px] border cursor-pointer ${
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

          <textarea
            autoFocus
            rows={2}
            value={newPageText}
            onChange={(e) => setNewPageText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setShowNewComposer(false);
              } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSaveNewPageComment();
              }
            }}
            placeholder={t("read.comments.pageCommentPlaceholder", {
              page: currentPage,
            })}
            className="w-full px-2.5 py-1.5 rounded-md border border-[#D6D3CC] bg-white text-[12px] text-[#1A1A1A] placeholder:text-[#9A968E] outline-none focus:border-[#2B4C7E] resize-y"
          />

          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setShowNewComposer(false)}
              className="px-2 py-1 rounded text-[11px] text-[#6B6862] hover:bg-[#E8E5DE] cursor-pointer"
            >
              {t("pdf.actionCancel")}
            </button>
            <button
              type="button"
              disabled={savingNew || !newPageText.trim()}
              onClick={() => void handleSaveNewPageComment()}
              className="px-2.5 py-1 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] disabled:opacity-50 cursor-pointer"
            >
              {t("pdf.ann.saveComment")}
            </button>
          </div>
        </div>
      )}

      {/* Search & Filters */}
      <div className="px-2.5 py-2 border-b border-[#E7E5E0] space-y-2 shrink-0 bg-white">
        <div className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-[#E7E5E0] bg-[#FAF9F7] focus-within:border-[#2B4C7E] focus-within:bg-white">
          <Search className="w-3.5 h-3.5 text-[#8A867E] shrink-0" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("read.comments.searchPlaceholder")}
            className="w-full text-[11.5px] bg-transparent border-0 outline-none text-[#1A1A1A] placeholder:text-[#9A968E]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="text-[#8A867E] hover:text-[#1A1A1A] cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="inline-flex items-center gap-1">
            {(
              [
                { id: "all", label: t("read.comments.filterAll") },
                { id: "open", label: t("read.comments.filterOpen") },
                { id: "resolved", label: t("read.comments.filterResolved") },
                { id: "commented", label: t("read.comments.filterCommented") },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setStatusFilter(item.id)}
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium cursor-pointer transition-colors ${
                  statusFilter === item.id
                    ? "bg-[#EEF3F9] text-[#2B4C7E]"
                    : "text-[#6B6862] hover:bg-[#F3F1EC] hover:text-[#1A1A1A]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1">
            {ANNOTATION_COLOR_ORDER.map((c) => {
              const cm = ANNOTATION_COLORS[c];
              const active = colorFilter === c;
              return (
                <button
                  key={c}
                  type="button"
                  title={t(cm.labelKey)}
                  onClick={() => setColorFilter(active ? null : c)}
                  style={{ backgroundColor: cm.solid }}
                  className={`w-3 h-3 rounded-full cursor-pointer transition-transform ${
                    active
                      ? "ring-2 ring-offset-1 ring-[#2B4C7E] scale-115"
                      : "opacity-65 hover:opacity-100"
                  }`}
                />
              );
            })}
          </div>
        </div>
      </div>

      {/* Annotations List */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2 bg-[#F9F8F6]">
        {filtered.length === 0 && (
          <div className="px-3 py-8 text-center text-[11.5px] text-[#6B6862] leading-relaxed bg-white rounded-lg border border-dashed border-[#D6D3CC]">
            {annotations.length === 0
              ? t("read.comments.empty")
              : t("read.comments.emptyFiltered")}
          </div>
        )}

        {filtered.map((ann) => {
          const colorMeta = getAnnotationColorStyle(ann.color);
          const tagMeta = getAnnotationTagMeta(ann.tag);
          const clusterMeta = clusterMetaById.get(ann.id);
          const isActive = ann.id === activeAnnotationId;
          const isHovered = ann.id === hoveredAnnotationId;
          const showNote = hasUserComment(ann);
          const replies = ann.replies || [];
          const isEditing = editingId === ann.id;
          const isAddingSibling = addingSiblingForId === ann.id;
          const replyOpen = Boolean(replyOpenIds[ann.id]) || isActive;
          const replyVal = replyDrafts[ann.id] || "";

          return (
            <div
              key={ann.id}
              ref={(el) => {
                if (el) cardRefs.current.set(ann.id, el);
                else cardRefs.current.delete(ann.id);
              }}
              onMouseEnter={() => onHoverAnnotation(ann.id)}
              onMouseLeave={() => onHoverAnnotation(null)}
              style={{
                borderLeftWidth: "3px",
                borderLeftColor: colorMeta.solid,
              }}
              className={`rounded-lg border transition-all bg-white overflow-hidden ${
                isActive
                  ? "border-[#2B4C7E] ring-1 ring-[#2B4C7E]/25 bg-[#EEF3F9]/25"
                  : isHovered
                    ? "border-[#D6D3CC] shadow-xs"
                    : "border-[#E7E5E0]"
              } ${ann.resolved ? "opacity-75" : ""}`}
            >
              {/* Card Header & Jump Target */}
              <button
                type="button"
                onClick={() => onSelectAnnotation(ann, true)}
                title={t("read.comments.jumpToPage", { page: ann.page })}
                className="w-full px-2.5 pt-2 pb-1 text-left flex items-center justify-between gap-2 cursor-pointer hover:bg-[#FAF9F7]"
              >
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <span
                    style={{
                      backgroundColor: colorMeta.pillBg,
                      color: colorMeta.pillText,
                    }}
                    className="px-1.5 py-0.2 rounded font-mono-code text-[10px] font-medium shrink-0"
                  >
                    p.{ann.page}
                  </span>
                  <span className="text-[10.5px] font-medium text-[#6B6862] shrink-0">
                    {t(kindLabelKey(ann.kind))}
                  </span>
                  {ann.anchorLabel && (
                    <span className="text-[10px] font-mono-code text-[#8A867E] truncate">
                      {ann.anchorLabel}
                    </span>
                  )}
                  {clusterMeta && clusterMeta.total > 1 && (
                    <span
                      title={t("pdf.ann.countBadge", {
                        count: clusterMeta.total,
                      })}
                      className="px-1 py-0.2 rounded bg-[#F3F1EC] text-[#6B6862] font-mono-code text-[9.5px] shrink-0"
                    >
                      {clusterMeta.index}/{clusterMeta.total}
                    </span>
                  )}
                  {tagMeta && (
                    <span
                      style={{
                        backgroundColor: tagMeta.bg,
                        color: tagMeta.text,
                        borderColor: tagMeta.border,
                      }}
                      className="px-1.5 py-0.2 rounded border text-[9.5px] font-medium shrink-0"
                    >
                      {t(tagMeta.labelKey)}
                    </span>
                  )}
                  {ann.resolved && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] text-[#166534] font-medium shrink-0">
                      <CheckCircle2 className="w-3 h-3" />
                      {t("pdf.ann.resolved")}
                    </span>
                  )}
                </div>

                <span className="text-[10px] text-[#8A867E] shrink-0">
                  {formatTimeShort(ann.createdAt)}
                </span>
              </button>

              <div className="px-2.5 pb-2 space-y-2">
                {ann.imageAsset && (
                  <button
                    type="button"
                    onClick={() => onSelectAnnotation(ann, true)}
                    className="w-full rounded border border-[#E7E5E0] bg-[#FAF9F7] p-1 flex justify-center cursor-pointer hover:border-[#2B4C7E]"
                  >
                    <img
                      src={`/api/p/literature-hub/annotation-assets/${encodeURIComponent(ann.imageAsset)}`}
                      alt={t("pdf.ann.regionPreviewAlt")}
                      className="max-h-24 max-w-full rounded object-contain"
                    />
                  </button>
                )}

                {/* Quoted excerpt */}
                {ann.text && (
                  <div
                    onClick={() => onSelectAnnotation(ann, true)}
                    className="px-2 py-1 rounded bg-[#FAF9F7] border-l-2 text-[11px] text-[#6B6862] leading-snug line-clamp-2 cursor-pointer hover:text-[#1A1A1A]"
                    style={{ borderLeftColor: colorMeta.border }}
                  >
                    {ann.text}
                  </div>
                )}

                {/* Comment Body or Inline Editor */}
                {isEditing ? (
                  <div className="space-y-1.5">
                    <textarea
                      autoFocus
                      rows={3}
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setEditingId(null);
                        } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                          e.preventDefault();
                          setBusyId(ann.id);
                          void Promise.resolve(
                            onUpdateAnnotation(ann.id, { note: editText.trim() }),
                          ).finally(() => {
                            setBusyId(null);
                            setEditingId(null);
                          });
                        }
                      }}
                      placeholder={t("pdf.ann.commentPlaceholder")}
                      className="w-full px-2 py-1.5 rounded border border-[#2B4C7E] bg-white text-[12px] text-[#1A1A1A] outline-none resize-y"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="px-2 py-0.5 rounded text-[10.5px] text-[#6B6862] hover:bg-[#F3F1EC] cursor-pointer"
                      >
                        {t("pdf.actionCancel")}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === ann.id}
                        onClick={() => {
                          setBusyId(ann.id);
                          void Promise.resolve(
                            onUpdateAnnotation(ann.id, { note: editText.trim() }),
                          ).finally(() => {
                            setBusyId(null);
                            setEditingId(null);
                          });
                        }}
                        className="px-2 py-0.5 rounded bg-[#2B4C7E] text-white text-[10.5px] font-medium hover:bg-[#223D66] disabled:opacity-50 cursor-pointer"
                      >
                        {t("pdf.actionSave")}
                      </button>
                    </div>
                  </div>
                ) : showNote ? (
                  <div
                    className={`text-[12px] text-[#1A1A1A] leading-relaxed whitespace-pre-wrap break-words ${
                      ann.resolved ? "line-through text-[#6B6862]" : ""
                    }`}
                  >
                    {ann.note}
                  </div>
                ) : null}

                {/* Replies list */}
                {replies.length > 0 && (
                  <div className="pt-1.5 border-t border-[#F0EEE9] space-y-1">
                    {replies.map((reply) => (
                      <div
                        key={reply.id}
                        className="group/r px-2 py-1 rounded bg-[#FAF9F7] border border-[#E7E5E0] text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2 text-[9.5px] text-[#8A867E]">
                          <span className="font-medium text-[#6B6862]">
                            {reply.author || t("pi.role.you")}
                          </span>
                          <div className="flex items-center gap-1">
                            <span>{formatTimeShort(reply.createdAt)}</span>
                            <button
                              type="button"
                              onClick={() => void onDeleteReply(ann.id, reply.id)}
                              title={t("pdf.ann.delete")}
                              className="opacity-0 group-hover/r:opacity-100 text-[#6B6862] hover:text-[#B42318] cursor-pointer"
                            >
                              <Trash2 className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        </div>
                        <div className="text-[#1A1A1A] leading-snug whitespace-pre-wrap break-words mt-0.5">
                          {reply.body}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Inline Reply Input */}
                {replyOpen && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const body = replyVal.trim();
                      if (!body || busyId === ann.id) return;
                      setBusyId(ann.id);
                      void Promise.resolve(onAddReply(ann.id, body))
                        .then(() => {
                          setReplyDrafts((prev) => ({ ...prev, [ann.id]: "" }));
                        })
                        .finally(() => setBusyId(null));
                    }}
                    className="flex items-center gap-1 pt-0.5"
                  >
                    <input
                      value={replyVal}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({
                          ...prev,
                          [ann.id]: e.target.value,
                        }))
                      }
                      placeholder={t("pdf.ann.replyPlaceholder")}
                      className="flex-1 min-w-0 px-2 py-1 rounded border border-[#D6D3CC] bg-white text-[11px] text-[#1A1A1A] placeholder:text-[#9A968E] outline-none focus:border-[#2B4C7E]"
                    />
                    <button
                      type="submit"
                      disabled={busyId === ann.id || !replyVal.trim()}
                      title={t("pdf.ann.replySend")}
                      className="p-1 rounded bg-[#2B4C7E] text-white hover:bg-[#223D66] disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      <Send className="w-3 h-3" />
                    </button>
                  </form>
                )}

                {/* Inline Sibling Annotation Composer */}
                {isAddingSibling && onCreateAnnotation && (
                  <div className="p-2 rounded-md border border-[#2B4C7E] bg-[#FAF9F7] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-semibold text-[#2B4C7E]">
                        {t("pdf.ann.newOnSegment")}
                      </span>
                      <div className="flex items-center gap-1">
                        {ANNOTATION_COLOR_ORDER.map((c) => {
                          const cm = ANNOTATION_COLORS[c];
                          const active = siblingColor === c;
                          return (
                            <button
                              key={c}
                              type="button"
                              title={t(cm.labelKey)}
                              onClick={() => setSiblingColor(c)}
                              style={{ backgroundColor: cm.solid }}
                              className={`w-3 h-3 rounded-full cursor-pointer transition-transform ${
                                active
                                  ? "ring-2 ring-offset-1 ring-[#2B4C7E] scale-110"
                                  : "opacity-75 hover:opacity-100"
                              }`}
                            />
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 flex-wrap">
                      {ANNOTATION_TAG_ORDER.map((tg) => {
                        const tm = ANNOTATION_TAGS[tg];
                        const active = siblingTag === tg;
                        return (
                          <button
                            key={tg}
                            type="button"
                            onClick={() => setSiblingTag(active ? "" : tg)}
                            style={
                              active
                                ? {
                                    backgroundColor: tm.bg,
                                    color: tm.text,
                                    borderColor: tm.border,
                                  }
                                : undefined
                            }
                            className={`px-1.5 py-0.5 rounded text-[9.5px] border cursor-pointer ${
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

                    <textarea
                      autoFocus
                      rows={2}
                      value={siblingNote}
                      onChange={(e) => setSiblingNote(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setAddingSiblingForId(null);
                        } else if (
                          (e.metaKey || e.ctrlKey) &&
                          e.key === "Enter"
                        ) {
                          e.preventDefault();
                          void handleSaveSiblingAnnotation(ann);
                        }
                      }}
                      placeholder={t("pdf.ann.commentPlaceholder")}
                      className="w-full px-2 py-1.5 rounded border border-[#D6D3CC] bg-white text-[11.5px] text-[#1A1A1A] placeholder:text-[#9A968E] outline-none focus:border-[#2B4C7E] resize-y"
                    />

                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setAddingSiblingForId(null)}
                        className="px-2 py-0.5 rounded text-[10.5px] text-[#6B6862] hover:bg-[#E8E5DE] cursor-pointer"
                      >
                        {t("pdf.actionCancel")}
                      </button>
                      <button
                        type="button"
                        disabled={savingSibling || !siblingNote.trim()}
                        onClick={() => void handleSaveSiblingAnnotation(ann)}
                        className="px-2 py-0.5 rounded bg-[#2B4C7E] text-white text-[10.5px] font-medium hover:bg-[#223D66] disabled:opacity-50 cursor-pointer"
                      >
                        {t("pdf.ann.saveComment")}
                      </button>
                    </div>
                  </div>
                )}

                {/* Card Footer Actions */}
                <div className="pt-1 border-t border-[#F0EEE9] flex items-center justify-between gap-1 flex-wrap text-[10.5px]">
                  <div className="flex items-center gap-1 flex-wrap">
                    {onCreateAnnotation && (
                      <button
                        type="button"
                        title={t("pdf.ann.addAnotherTitle")}
                        onClick={() => {
                          if (isAddingSibling) {
                            setAddingSiblingForId(null);
                          } else {
                            const siblings = clusterMeta?.siblings || [ann];
                            setSiblingColor(
                              pickNextAnnotationColor(
                                siblings,
                                ANNOTATION_COLOR_ORDER,
                              ) as AnnotationColor,
                            );
                            setSiblingTag("");
                            setSiblingNote("");
                            setAddingSiblingForId(ann.id);
                          }
                        }}
                        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded cursor-pointer ${
                          isAddingSibling
                            ? "bg-[#2B4C7E] text-white"
                            : "text-[#2B4C7E] hover:bg-[#EEF3F9]"
                        }`}
                      >
                        <MessageSquarePlus className="w-2.5 h-2.5" />
                        <span>{t("pdf.ann.addSameSegment")}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setReplyOpenIds((prev) => ({
                          ...prev,
                          [ann.id]: !replyOpen,
                        }))
                      }
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[#6B6862] hover:bg-[#F3F1EC] hover:text-[#1A1A1A] cursor-pointer"
                    >
                      <MessageSquare className="w-3 h-3" />
                      <span>
                        {replies.length > 0
                          ? t("pdf.ann.repliesCount", { count: replies.length })
                          : t("pdf.ann.replySend")}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setEditText(showNote ? ann.note || "" : "");
                        setEditingId(ann.id);
                      }}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[#6B6862] hover:bg-[#F3F1EC] hover:text-[#1A1A1A] cursor-pointer"
                    >
                      <Pencil className="w-2.5 h-2.5" />
                      <span>{t("pdf.ann.edit")}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateAnnotation(ann.id, {
                          resolved: !ann.resolved,
                        })
                      }
                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded cursor-pointer ${
                        ann.resolved
                          ? "text-[#166534] bg-[#ECFDF3]"
                          : "text-[#6B6862] hover:bg-[#ECFDF3] hover:text-[#166534]"
                      }`}
                    >
                      {ann.resolved ? (
                        <RotateCcw className="w-2.5 h-2.5" />
                      ) : (
                        <CheckCircle2 className="w-2.5 h-2.5" />
                      )}
                      <span>
                        {ann.resolved ? t("pdf.ann.reopen") : t("pdf.ann.resolve")}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onAskPi(ann)}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer"
                    >
                      <Sparkles className="w-2.5 h-2.5" />
                      <span>{t("pdf.ann.askPi")}</span>
                    </button>

                    {annotationActions.map((act) => (
                      <button
                        key={`${act.pluginId}:${act.id}`}
                        type="button"
                        onClick={() => onAnnotationAction(act, ann)}
                        title={tx(act.tooltip || act.label)}
                        className="px-1.5 py-0.5 rounded text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer font-medium"
                      >
                        {tx(act.label)}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    title={t("pdf.ann.delete")}
                    onClick={() => void onDeleteAnnotation(ann.id)}
                    className="p-1 rounded text-[#8A867E] hover:text-[#B42318] hover:bg-[#FDECEC] cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
