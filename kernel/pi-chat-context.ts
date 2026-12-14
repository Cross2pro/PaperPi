export type ChatContextRefKind =
  | "selection"
  | "element"
  | "annotation"
  | "region"
  | "page"
  | "latex"
  | "diagnostics";

export interface ChatContextRefInput {
  id: string;
  kind: ChatContextRefKind;
  label: string;
  location?: string;
  text?: string;
  note?: string;
  imageBase64?: string;
  paperId?: string;
  paperTitle?: string;
  bibtexKey?: string;
  page?: number;
  file?: string;
  startLine?: number;
  endLine?: number;
  annotationId?: string;
  elementId?: string;
}

export type StoredChatContextRefMeta = Omit<ChatContextRefInput, "imageBase64"> & {
  imageIndex?: number;
};

export interface StoredUserMessageMeta {
  targetEntryId: string;
  displayText: string;
  references: StoredChatContextRefMeta[];
}

export interface ChatImageAttachment {
  type: "image";
  mimeType: string;
  data: string;
}

const DEFAULT_EMPTY_REF_QUESTION =
  "Please analyze and explain the attached context reference(s).";

export const INLINE_REF_TOKEN_RE = /⟦ref:([A-Za-z0-9._:-]+)⟧/g;

export function formatInlineRefsForDisplay(
  text: string,
  references?: Array<{ id?: string; label?: string; location?: string; text?: string }>,
): string {
  const byId = new Map<string, { label?: string; location?: string; text?: string }>();
  for (const r of references || []) {
    if (r?.id) byId.set(r.id, r);
  }
  return (text || "")
    .replace(new RegExp(INLINE_REF_TOKEN_RE.source, "g"), (_m, id: string) => {
      const ref = byId.get(id);
      if (!ref) return "";
      const raw = (ref.label || ref.location || ref.text || "ref")
        .replace(/\s+/g, " ")
        .trim();
      const short = raw.length > 28 ? `${raw.slice(0, 27)}…` : raw;
      return `[${short}]`;
    })
    .replace(/\s+/g, " ")
    .trim();
}

export function extractBase64Image(
  raw: string,
): { mimeType: string; data: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (match) {
    const data = match[2].trim();
    if (!data) return null;
    return { mimeType: match[1], data };
  }
  return { mimeType: "image/png", data: trimmed };
}

export function buildChatTurnPrompt(opts: {
  message: string;
  contextFileSnippets?: string[];
  references?: ChatContextRefInput[];
  legacyRegionLabel?: string;
  legacyRegionImageBase64?: string;
}): {
  promptText: string;
  images: ChatImageAttachment[];
  storedMeta: {
    displayText: string;
    references: StoredChatContextRefMeta[];
  };
} {
  const cleanUserMessage = opts.message.trim();
  const initialRefs: ChatContextRefInput[] =
    opts.references && opts.references.length > 0
      ? opts.references
      : opts.legacyRegionLabel || opts.legacyRegionImageBase64
        ? [
            {
              id: "legacy-region-1",
              kind: "region",
              label: opts.legacyRegionLabel || "Selected Region",
              location: opts.legacyRegionLabel,
              imageBase64: opts.legacyRegionImageBase64,
            },
          ]
        : [];

  // Reorder references according to their first inline appearance in the message
  const tokenOrder: string[] = [];
  const seenTokenIds = new Set<string>();
  const tokenScanRe = new RegExp(INLINE_REF_TOKEN_RE.source, "g");
  let tokenMatch: RegExpExecArray | null;
  while ((tokenMatch = tokenScanRe.exec(cleanUserMessage)) !== null) {
    const id = tokenMatch[1];
    if (!seenTokenIds.has(id)) {
      seenTokenIds.add(id);
      tokenOrder.push(id);
    }
  }

  const refById = new Map(initialRefs.map((r) => [r.id, r]));
  const orderedIdSet = new Set<string>();
  const rawRefs: ChatContextRefInput[] = [];
  for (const id of tokenOrder) {
    const found = refById.get(id);
    if (found && !orderedIdSet.has(id)) {
      orderedIdSet.add(id);
      rawRefs.push(found);
    }
  }
  for (const r of initialRefs) {
    if (!orderedIdSet.has(r.id)) {
      orderedIdSet.add(r.id);
      rawRefs.push(r);
    }
  }

  const images: ChatImageAttachment[] = [];
  const storedRefs: StoredChatContextRefMeta[] = [];
  const refBlocks: string[] = [];

  for (let i = 0; i < rawRefs.length; i++) {
    const ref = rawRefs[i];
    const { imageBase64, ...rest } = ref;
    let imageIndex: number | undefined;
    if (imageBase64) {
      const parsed = extractBase64Image(imageBase64);
      if (parsed) {
        imageIndex = images.length;
        images.push({
          type: "image",
          mimeType: parsed.mimeType,
          data: parsed.data,
        });
      }
    }

    storedRefs.push({
      ...rest,
      ...(imageIndex !== undefined ? { imageIndex } : {}),
    });

    const headerParts = [`[Ref #${i + 1}]`, ref.label || ref.kind];
    if (ref.location && ref.location !== ref.label) {
      headerParts.push(`(${ref.location})`);
    }
    if (ref.paperTitle) {
      const paperMeta = ref.bibtexKey
        ? `${ref.paperTitle} [BibTeX: ${ref.bibtexKey}]`
        : ref.paperTitle;
      headerParts.push(`— Paper: "${paperMeta}"`);
    }

    const lines: string[] = [headerParts.join(" ")];
    if (imageIndex !== undefined) {
      lines.push(
        `Image #${imageIndex + 1} attached (inspect the attached image carefully for formulas, figures, tables, or regions where text extraction may be incomplete).`,
      );
    }
    if (ref.text?.trim()) {
      const lang = ref.kind === "latex" ? "tex" : "";
      lines.push(`\`\`\`${lang}\n${ref.text.trim()}\n\`\`\``);
    }
    if (ref.note?.trim()) {
      lines.push(`Annotation note: ${ref.note.trim()}`);
    }
    refBlocks.push(lines.join("\n"));
  }

  const sections: string[] = [];
  const fileSnippets = (opts.contextFileSnippets || []).filter((s) =>
    Boolean(s && s.trim()),
  );
  if (fileSnippets.length > 0) {
    sections.push(fileSnippets.join("\n\n"));
  }
  if (refBlocks.length > 0) {
    sections.push(`[Attached References]\n${refBlocks.join("\n\n")}`);
  }

  const refIndexById = new Map<string, number>();
  rawRefs.forEach((r, idx) => refIndexById.set(r.id, idx + 1));

  const resolvedQuestionText = cleanUserMessage
    .replace(new RegExp(INLINE_REF_TOKEN_RE.source, "g"), (_m, id: string) => {
      const idx = refIndexById.get(id);
      return idx !== undefined ? `[Ref #${idx}]` : "";
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const hasProse =
    cleanUserMessage
      .replace(new RegExp(INLINE_REF_TOKEN_RE.source, "g"), "")
      .trim().length > 0;

  let promptText = resolvedQuestionText || cleanUserMessage;
  if (sections.length > 0) {
    const questionBody = hasProse
      ? resolvedQuestionText
      : resolvedQuestionText
        ? `${resolvedQuestionText}\n${DEFAULT_EMPTY_REF_QUESTION}`
        : DEFAULT_EMPTY_REF_QUESTION;
    promptText = `${sections.join("\n\n")}\n\n[User Question]\n${questionBody}`;
  }

  return {
    promptText,
    images,
    storedMeta: {
      displayText: cleanUserMessage,
      references: storedRefs,
    },
  };
}

export function extractCleanSessionPreview(rawFirstMessage: string): string {
  const raw = (rawFirstMessage || "").trim();
  if (!raw || raw === "(no messages)") return "";

  const marker = "[User Question]\n";
  const markerIdx = raw.lastIndexOf(marker);
  let candidate = raw;

  if (markerIdx !== -1) {
    const after = raw.slice(markerIdx + marker.length).trim();
    const refOnlyWithDefault = after.endsWith(DEFAULT_EMPTY_REF_QUESTION)
      ? after
          .slice(0, after.length - DEFAULT_EMPTY_REF_QUESTION.length)
          .replace(/\[Ref #\d+\]/g, "")
          .trim() === ""
      : false;
    if (after === DEFAULT_EMPTY_REF_QUESTION || refOnlyWithDefault) {
      const refMatch = raw.match(/\[Ref #1\]\s*(.+)/);
      candidate = refMatch ? refMatch[1].trim() : "";
    } else {
      candidate = after;
    }
  } else {
    candidate = candidate.replace(/^--- Context file:[^\n]*---\n[\s\S]*?\n\n/, "");
    candidate = candidate.replace(/^\[Selected PDF Region:[^\n]*\]\n?/, "");
  }

  candidate = candidate.replace(new RegExp(INLINE_REF_TOKEN_RE.source, "g"), " ");
  const collapsed = candidate.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > 80 ? `${collapsed.slice(0, 79)}…` : collapsed;
}

export function isDefaultSessionName(name?: string): boolean {
  const trimmed = (name || "").trim();
  if (!trimmed) return true;
  return /^(?:PaperPi Session|PaperPi 会话|Session\s+\d|会话\s*\d)/i.test(trimmed);
}

export function deriveAutoSessionName(
  message: string,
  references?: ChatContextRefInput[],
): string {
  const collapsed = formatInlineRefsForDisplay(message, references);
  if (collapsed) {
    return collapsed.length > 42 ? `${collapsed.slice(0, 41)}…` : collapsed;
  }
  const firstRefLabel = (
    references?.[0]?.label ||
    references?.[0]?.location ||
    references?.[0]?.text ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();
  if (firstRefLabel) {
    return firstRefLabel.length > 42
      ? `${firstRefLabel.slice(0, 41)}…`
      : firstRefLabel;
  }
  return "PaperPi Session";
}
