import { diffLines, diffWordsWithSpace } from "diff";
import type {
  VersionArchiveItem,
  VersionParticipantChangeSummary,
} from "../../sdk/index.ts";

export interface InlineDiffSegment {
  kind: "same" | "add" | "remove";
  text: string;
}

export interface DiffLineItem {
  kind: "context" | "add" | "remove";
  text: string;
  oldLine?: number;
  newLine?: number;
  segments?: InlineDiffSegment[];
}

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  section?: string;
  lines: DiffLineItem[];
}

export interface TextFileDiff {
  path: string;
  status: "added" | "removed" | "modified" | "unchanged";
  addedLines: number;
  removedLines: number;
  affectedSections: string[];
  hunks: DiffHunk[];
}

function stripLatexInlineMarkup(raw: string): string {
  return raw
    .replace(/\\texorpdfstring\{[^}]*\}\{([^}]*)\}/g, "$1")
    .replace(/\\[a-zA-Z]+\*?\{([^}]*)\}/g, "$1")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Maps 1-based line numbers in a LaTeX file to the active section/subsection heading.
 */
export function extractLatexSectionMap(text: string): Map<number, string> {
  const map = new Map<number, string>();
  const lines = text.split(/\r?\n/);
  let currentSection = "";
  const sectionRegex = /^\s*\\(chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{(.+)\}/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(sectionRegex);
    if (m) {
      const cleaned = stripLatexInlineMarkup(m[2]);
      if (cleaned) {
        currentSection = cleaned;
      }
    }
    if (currentSection) {
      map.set(i + 1, currentSection);
    }
  }
  return map;
}

function splitChangeLines(value: string): string[] {
  const raw = value.split(/\r?\n/);
  if (raw.length > 0 && raw[raw.length - 1] === "") {
    raw.pop();
  }
  return raw;
}

function buildWordSegments(
  oldLine: string,
  newLine: string,
): { oldSegs: InlineDiffSegment[]; newSegs: InlineDiffSegment[] } {
  const parts = diffWordsWithSpace(oldLine, newLine);
  const oldSegs: InlineDiffSegment[] = [];
  const newSegs: InlineDiffSegment[] = [];
  for (const p of parts) {
    if (p.added) {
      newSegs.push({ kind: "add", text: p.value });
    } else if (p.removed) {
      oldSegs.push({ kind: "remove", text: p.value });
    } else {
      oldSegs.push({ kind: "same", text: p.value });
      newSegs.push({ kind: "same", text: p.value });
    }
  }
  return { oldSegs, newSegs };
}

export function diffTextFile(
  filePath: string,
  prevText: string | null,
  nextText: string | null,
  contextLines = 3,
): TextFileDiff {
  const prevMissing = prevText === null;
  const nextMissing = nextText === null;
  const prevStr = prevText ?? "";
  const nextStr = nextText ?? "";

  if (!prevMissing && !nextMissing && prevStr === nextStr) {
    return {
      path: filePath,
      status: "unchanged",
      addedLines: 0,
      removedLines: 0,
      affectedSections: [],
      hunks: [],
    };
  }

  if (prevMissing && nextMissing) {
    return {
      path: filePath,
      status: "unchanged",
      addedLines: 0,
      removedLines: 0,
      affectedSections: [],
      hunks: [],
    };
  }

  const status: TextFileDiff["status"] = prevMissing
    ? "added"
    : nextMissing
      ? "removed"
      : "modified";

  const isTex = /\.tex$/i.test(filePath);
  const prevSections = isTex ? extractLatexSectionMap(prevStr) : new Map<number, string>();
  const nextSections = isTex ? extractLatexSectionMap(nextStr) : new Map<number, string>();

  const rawParts = diffLines(prevStr, nextStr);
  const allLines: DiffLineItem[] = [];
  let oldLine = 1;
  let newLine = 1;
  let addedLines = 0;
  let removedLines = 0;

  for (const part of rawParts) {
    const lines = splitChangeLines(part.value);
    for (const line of lines) {
      if (part.added) {
        addedLines++;
        allLines.push({ kind: "add", text: line, newLine: newLine++ });
      } else if (part.removed) {
        removedLines++;
        allLines.push({ kind: "remove", text: line, oldLine: oldLine++ });
      } else {
        allLines.push({
          kind: "context",
          text: line,
          oldLine: oldLine++,
          newLine: newLine++,
        });
      }
    }
  }

  // Attach word-level inline segments to adjacent remove+add line pairs
  let idx = 0;
  while (idx < allLines.length) {
    if (allLines[idx].kind !== "remove") {
      idx++;
      continue;
    }
    const remStart = idx;
    while (idx < allLines.length && allLines[idx].kind === "remove") idx++;
    const addStart = idx;
    while (idx < allLines.length && allLines[idx].kind === "add") idx++;
    const remCount = addStart - remStart;
    const addCount = idx - addStart;
    const pairCount = Math.min(remCount, addCount);
    if (pairCount > 0 && pairCount <= 25) {
      for (let k = 0; k < pairCount; k++) {
        const { oldSegs, newSegs } = buildWordSegments(
          allLines[remStart + k].text,
          allLines[addStart + k].text,
        );
        allLines[remStart + k].segments = oldSegs;
        allLines[addStart + k].segments = newSegs;
      }
    }
  }

  const changedIndices: number[] = [];
  const affectedSectionsSet = new Set<string>();
  for (let i = 0; i < allLines.length; i++) {
    const item = allLines[i];
    if (item.kind !== "context") {
      changedIndices.push(i);
      const sec =
        (item.newLine !== undefined ? nextSections.get(item.newLine) : undefined) ||
        (item.oldLine !== undefined ? prevSections.get(item.oldLine) : undefined);
      if (sec) affectedSectionsSet.add(sec);
    }
  }

  // Merge changed ranges with surrounding context into hunks
  const ranges: Array<{ start: number; end: number }> = [];
  for (const ci of changedIndices) {
    const s = Math.max(0, ci - contextLines);
    const e = Math.min(allLines.length - 1, ci + contextLines);
    if (ranges.length > 0 && s <= ranges[ranges.length - 1].end + 1) {
      ranges[ranges.length - 1].end = Math.max(ranges[ranges.length - 1].end, e);
    } else {
      ranges.push({ start: s, end: e });
    }
  }

  const hunks: DiffHunk[] = ranges.map((r) => {
    const slice = allLines.slice(r.start, r.end + 1);
    const firstOld = slice.find((l) => l.oldLine !== undefined)?.oldLine ?? 1;
    const firstNew = slice.find((l) => l.newLine !== undefined)?.newLine ?? 1;
    let hunkSection: string | undefined;
    for (const l of slice) {
      if (l.kind !== "context") {
        hunkSection =
          (l.newLine !== undefined ? nextSections.get(l.newLine) : undefined) ||
          (l.oldLine !== undefined ? prevSections.get(l.oldLine) : undefined);
        if (hunkSection) break;
      }
    }
    return {
      oldStart: firstOld,
      newStart: firstNew,
      ...(hunkSection ? { section: hunkSection } : {}),
      lines: slice,
    };
  });

  return {
    path: filePath,
    status,
    addedLines,
    removedLines,
    affectedSections: [...affectedSectionsSet],
    hunks,
  };
}

function itemFingerprint(item: VersionArchiveItem): string {
  return JSON.stringify({
    title: item.title,
    subtitle: item.subtitle ?? "",
    body: item.body ?? "",
    status: item.status ?? "",
    tags: item.tags ?? [],
    assetKey: item.assetKey ?? "",
  });
}

export function summarizeGenericItemsDiff(
  prevItems: VersionArchiveItem[],
  nextItems: VersionArchiveItem[],
): VersionParticipantChangeSummary {
  const prevById = new Map(prevItems.map((i) => [i.id, i]));
  const nextById = new Map(nextItems.map((i) => [i.id, i]));

  let added = 0;
  let removed = 0;
  let modified = 0;
  const details: NonNullable<VersionParticipantChangeSummary["details"]> = [];

  for (const next of nextItems) {
    const prev = prevById.get(next.id);
    if (!prev) {
      added++;
      details.push({ itemId: next.id, title: next.title, change: "added" });
    } else if (itemFingerprint(prev) !== itemFingerprint(next)) {
      modified++;
      details.push({ itemId: next.id, title: next.title, change: "modified" });
    }
  }

  for (const prev of prevItems) {
    if (!nextById.has(prev.id)) {
      removed++;
      details.push({ itemId: prev.id, title: prev.title, change: "removed" });
    }
  }

  const changed = added > 0 || removed > 0 || modified > 0;
  const parts: string[] = [];
  if (added > 0) parts.push(`${added} added`);
  if (removed > 0) parts.push(`${removed} removed`);
  if (modified > 0) parts.push(`${modified} modified`);

  return {
    changed,
    headline: parts.length > 0 ? parts.join(", ") : "No changes",
    added,
    removed,
    modified,
    details,
  };
}
