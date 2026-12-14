import type { ChatContextRef } from "../types.ts";

export function truncateEllipsis(text: string, maxChars = 34): string {
  const collapsed = (text || "").replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function formatContextRefLinkText(
  ref: ChatContextRef,
  fallbackLabels?: {
    boxRegion?: string;
    selection?: string;
    page?: string;
  },
): string {
  const loc = (ref.location || "").trim();
  const label = (ref.label || "").trim();
  const text = (ref.text || "").replace(/\s+/g, " ").trim();
  const note = (ref.note || "").replace(/\s+/g, " ").trim();

  if (text) {
    const snippet = truncateEllipsis(text, 24);
    const prefix = loc || label;
    if (prefix && !text.startsWith(prefix)) {
      return truncateEllipsis(`${prefix}: “${snippet}”`, 40);
    }
    return truncateEllipsis(snippet, 40);
  }

  if (note) {
    const prefix = loc || label;
    if (prefix) {
      return truncateEllipsis(`${prefix} · ${note}`, 40);
    }
    return truncateEllipsis(note, 40);
  }

  if (label && loc && label !== loc && !label.includes(loc)) {
    return truncateEllipsis(`${loc} · ${label}`, 40);
  }

  if (label) {
    return truncateEllipsis(label, 40);
  }

  if (loc) {
    const kindFallback =
      ref.kind === "region"
        ? fallbackLabels?.boxRegion || "Box Region"
        : ref.kind === "selection"
          ? fallbackLabels?.selection || "Selection"
          : fallbackLabels?.page || "Page";
    return truncateEllipsis(`${loc} · ${kindFallback}`, 40);
  }

  return fallbackLabels?.boxRegion || "Reference";
}

export function getContextRefSignature(ref: Omit<ChatContextRef, "id">): string {
  const img = ref.imageBase64 || "";
  const imgSig = img ? `${img.length}:${img.slice(0, 64)}` : "";
  return [
    ref.kind,
    ref.page ?? "",
    ref.file ?? "",
    ref.startLine ?? "",
    ref.endLine ?? "",
    ref.annotationId ?? "",
    (ref.text || "").trim(),
    (ref.note || "").trim(),
    imgSig,
  ].join("|");
}

export function appendContextRef(
  list: ChatContextRef[],
  incoming: Omit<ChatContextRef, "id"> & { id?: string },
): ChatContextRef[] {
  const sig = getContextRefSignature(incoming);
  if (list.some((existing) => getContextRefSignature(existing) === sig)) {
    return list;
  }
  const id =
    incoming.id ||
    `ref-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return [...list, { ...incoming, id }];
}

export const INLINE_REF_TOKEN_RE = /⟦ref:([A-Za-z0-9._:-]+)⟧/g;

export function makeInlineRefToken(id: string): string {
  return `⟦ref:${id}⟧`;
}

export function stripInlineRefTokens(text: string): string {
  return (text || "")
    .replace(new RegExp(INLINE_REF_TOKEN_RE.source, "g"), " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type InlineMessagePart =
  | { type: "text"; text: string }
  | { type: "ref"; refId: string; ref?: ChatContextRef };

export function parseInlineMessageParts(
  text: string,
  references?: ChatContextRef[],
): { parts: InlineMessagePart[]; unreferencedRefs: ChatContextRef[] } {
  const refs = references || [];
  const byId = new Map<string, ChatContextRef>();
  for (const r of refs) {
    byId.set(r.id, r);
  }

  const parts: InlineMessagePart[] = [];
  const seenIds = new Set<string>();
  const raw = text || "";
  const re = new RegExp(INLINE_REF_TOKEN_RE.source, "g");
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: "text", text: raw.slice(lastIndex, match.index) });
    }
    const refId = match[1];
    seenIds.add(refId);
    parts.push({ type: "ref", refId, ref: byId.get(refId) });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < raw.length) {
    parts.push({ type: "text", text: raw.slice(lastIndex) });
  }

  const unreferencedRefs = refs.filter((r) => !seenIds.has(r.id));
  return { parts, unreferencedRefs };
}

export function mergeDraftPrompt(
  currentDraft: string,
  incomingPrompt?: string,
): string {
  const nextPart = (incomingPrompt || "").trim();
  if (!nextPart) return currentDraft;
  const curTrimmed = currentDraft.trim();
  if (!curTrimmed) return nextPart;
  if (curTrimmed.includes(nextPart)) return currentDraft;
  return `${currentDraft.replace(/\s+$/, "")}\n${nextPart}`;
}

export function parseSlashCommandQuery(draftInput: string): string | null {
  const match = draftInput.match(/^\/([^\s]*)$/);
  return match ? match[1].toLowerCase() : null;
}

export function filterSlashCommands<
  T extends { name: string; description: string; badge?: string },
>(items: T[], query: string | null): T[] {
  if (!query) return items;
  const q = query.toLowerCase();
  const matched = items.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      (item.badge && item.badge.toLowerCase().includes(q)),
  );
  return matched.sort((a, b) => {
    const aPrefix = a.name.toLowerCase().startsWith(q) ? 0 : 1;
    const bPrefix = b.name.toLowerCase().startsWith(q) ? 0 : 1;
    if (aPrefix !== bPrefix) return aPrefix - bPrefix;
    return a.name.localeCompare(b.name);
  });
}

export function formatRelativeSessionTime(iso: string, locale?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString(locale || undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  if (sameYear) {
    return d.toLocaleDateString(locale || undefined, {
      month: "short",
      day: "numeric",
    });
  }
  return d.toLocaleDateString(locale || undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}
