import type { MessageKey } from "../i18n/en";
import type {
  AnnotationColor,
  AnnotationTag,
  PaperAnnotation,
} from "../types";
import type { PtRect } from "./pdfTextLayout";

export interface AnnotationColorMeta {
  id: AnnotationColor;
  labelKey: MessageKey;
  fill: string;
  activeFill: string;
  border: string;
  solid: string;
  pillBg: string;
  pillText: string;
}

export const ANNOTATION_COLORS: Record<AnnotationColor, AnnotationColorMeta> = {
  amber: {
    id: "amber",
    labelKey: "pdf.ann.color.amber",
    fill: "rgba(245, 196, 81, 0.30)",
    activeFill: "rgba(245, 196, 81, 0.48)",
    border: "rgba(212, 155, 26, 0.45)",
    solid: "#D49B1A",
    pillBg: "#FEF6E7",
    pillText: "#9A5B13",
  },
  blue: {
    id: "blue",
    labelKey: "pdf.ann.color.blue",
    fill: "rgba(43, 76, 126, 0.18)",
    activeFill: "rgba(43, 76, 126, 0.30)",
    border: "rgba(43, 76, 126, 0.45)",
    solid: "#2B4C7E",
    pillBg: "#EEF3F9",
    pillText: "#2B4C7E",
  },
  green: {
    id: "green",
    labelKey: "pdf.ann.color.green",
    fill: "rgba(22, 163, 74, 0.18)",
    activeFill: "rgba(22, 163, 74, 0.30)",
    border: "rgba(22, 101, 52, 0.40)",
    solid: "#166534",
    pillBg: "#ECFDF3",
    pillText: "#166534",
  },
  rose: {
    id: "rose",
    labelKey: "pdf.ann.color.rose",
    fill: "rgba(225, 29, 72, 0.16)",
    activeFill: "rgba(225, 29, 72, 0.28)",
    border: "rgba(180, 35, 24, 0.40)",
    solid: "#B42318",
    pillBg: "#FDECEC",
    pillText: "#B42318",
  },
  violet: {
    id: "violet",
    labelKey: "pdf.ann.color.violet",
    fill: "rgba(124, 58, 237, 0.16)",
    activeFill: "rgba(124, 58, 237, 0.28)",
    border: "rgba(107, 76, 154, 0.42)",
    solid: "#6B4C9A",
    pillBg: "#F3EFFA",
    pillText: "#6B4C9A",
  },
};

export const ANNOTATION_COLOR_ORDER: AnnotationColor[] = [
  "amber",
  "blue",
  "green",
  "rose",
  "violet",
];

export interface AnnotationTagMeta {
  id: AnnotationTag;
  labelKey: MessageKey;
  bg: string;
  text: string;
  border: string;
}

export const ANNOTATION_TAGS: Record<AnnotationTag, AnnotationTagMeta> = {
  comment: {
    id: "comment",
    labelKey: "pdf.ann.tag.comment",
    bg: "#F3F1EC",
    text: "#4D4B46",
    border: "#DFDCD5",
  },
  question: {
    id: "question",
    labelKey: "pdf.ann.tag.question",
    bg: "#EEF3F9",
    text: "#2B4C7E",
    border: "#D4DFEE",
  },
  key: {
    id: "key",
    labelKey: "pdf.ann.tag.key",
    bg: "#FEF6E7",
    text: "#9A5B13",
    border: "#F3DEC0",
  },
  critique: {
    id: "critique",
    labelKey: "pdf.ann.tag.critique",
    bg: "#FDECEC",
    text: "#B42318",
    border: "#F5C2C0",
  },
  todo: {
    id: "todo",
    labelKey: "pdf.ann.tag.todo",
    bg: "#ECFDF3",
    text: "#166534",
    border: "#BBF7D0",
  },
};

export const ANNOTATION_TAG_ORDER: AnnotationTag[] = [
  "comment",
  "question",
  "key",
  "critique",
  "todo",
];

export function getAnnotationColorStyle(color?: string): AnnotationColorMeta {
  if (color && color in ANNOTATION_COLORS) {
    return ANNOTATION_COLORS[color as AnnotationColor];
  }
  return ANNOTATION_COLORS.amber;
}

export function getAnnotationTagMeta(tag?: string): AnnotationTagMeta | null {
  if (tag && tag in ANNOTATION_TAGS) {
    return ANNOTATION_TAGS[tag as AnnotationTag];
  }
  return null;
}

export function getAnnotationBounds(ann: PaperAnnotation): PtRect | null {
  if (!ann.rects || ann.rects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of ann.rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  if (!Number.isFinite(minX)) return null;
  return {
    x: minX,
    y: minY,
    width: Math.max(4, maxX - minX),
    height: Math.max(4, maxY - minY),
  };
}

export function sortAnnotations(
  annotations: ReadonlyArray<PaperAnnotation>,
): PaperAnnotation[] {
  return [...annotations].sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page;
    const ay = a.rects[0]?.y ?? 0;
    const by = b.rects[0]?.y ?? 0;
    if (Math.abs(ay - by) > 1) return ay - by;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function hasUserComment(ann: PaperAnnotation): boolean {
  const note = (ann.note || "").trim();
  if (!note) return false;
  // Treat legacy auto-generated "Page N highlight" / "第 N 页高亮" as empty if unmodified
  if (
    ann.kind === "highlight" &&
    (/^(?:Page \d+ highlight|第\s*\d+\s*页高亮)$/i.test(note))
  ) {
    return false;
  }
  return true;
}

export function formatAnnotationsMarkdown(
  paperTitle: string,
  annotations: ReadonlyArray<PaperAnnotation>,
): string {
  const sorted = sortAnnotations(annotations);
  const lines: string[] = [`# ${paperTitle || "Paper Notes & Comments"}`, ""];
  for (const ann of sorted) {
    const headerParts = [`p.${ann.page}`];
    if (ann.anchorLabel) headerParts.push(ann.anchorLabel);
    else headerParts.push(ann.kind);
    if (ann.tag) headerParts.push(`#${ann.tag}`);
    if (ann.resolved) headerParts.push("[resolved]");
    lines.push(`## ${headerParts.join(" · ")}`);
    if (ann.text?.trim()) {
      lines.push(
        ann.text
          .trim()
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n"),
      );
      lines.push("");
    }
    if (hasUserComment(ann) && ann.note?.trim()) {
      lines.push(ann.note.trim());
      lines.push("");
    }
    if (ann.replies && ann.replies.length > 0) {
      for (const r of ann.replies) {
        const who = r.author ? `**${r.author}**: ` : "";
        lines.push(`- ${who}${r.body.trim()}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n").trim() + "\n";
}
