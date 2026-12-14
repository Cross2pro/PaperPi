/**
 * Text-anchored geometry for semantic elements.
 *
 * SyncTeX coordinates are unreliable in several common situations: content
 * shifted by PGF/TikZ transforms (tcolorbox, enhanced boxes), paragraphs flushed
 * onto the line of the next command, and macro arguments that collapse to one
 * line. The rendered PDF text is ground truth, so this module aligns the visible
 * words of every LaTeX block with the PDF text stream in reading order and
 * derives each block's rectangles from the PDF lines it actually occupies.
 * SyncTeX is kept only as a fallback for blocks that cannot be aligned.
 */
import {
  extractLatexVisibleWords,
  tokenizeVisibleWords,
  type LatexSemanticBlock,
  type PdfRectPt,
} from "../../sdk/latex-semantics.ts";

export interface PdfTextLine {
  page: number;
  /** 0 = full width, 1 = left column, 2 = right column */
  col: 0 | 1 | 2;
  x: number;
  y: number;
  right: number;
  bottom: number;
  fontSize: number;
  baselineY: number;
  text: string;
}

export interface PdfTextPage {
  page: number;
  widthPt: number;
  heightPt: number;
  /** Fragments in reading order. */
  lines: PdfTextLine[];
}

export interface PdfTextStream {
  lines: PdfTextLine[];
  /** line index -> token indices [from, to) in `tokens` */
  lineTokenRange: Array<[number, number]>;
  tokens: string[];
  tokenLine: number[];
  pageSize: Map<number, { widthPt: number; heightPt: number }>;
}

// ---------------------------------------------------------------------------
// PDF side
// ---------------------------------------------------------------------------

const HYPHEN_END_RE = /[A-Za-z]-$/;

function rawWords(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

export function buildPdfTextStream(pages: PdfTextPage[]): PdfTextStream {
  const lines: PdfTextLine[] = [];
  const pageSize = new Map<number, { widthPt: number; heightPt: number }>();
  for (const p of [...pages].sort((a, b) => a.page - b.page)) {
    pageSize.set(p.page, { widthPt: p.widthPt, heightPt: p.heightPt });
    for (const l of p.lines) lines.push(l);
  }

  const words: string[][] = lines.map((l) => rawWords(l.text));
  // Tokens of a word that was hyphenated across a break belong to the line that
  // finishes it, so a block ending on such a word still reaches its last line.
  const carried: string[][] = lines.map(() => []);

  for (let i = 0; i < lines.length; i++) {
    const cur = words[i];
    if (cur.length === 0) continue;
    const last = cur[cur.length - 1];
    if (!HYPHEN_END_RE.test(last)) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
      const nxt = lines[j];
      const base = lines[i];
      if (nxt.page !== base.page || nxt.col !== base.col) break;
      const step = nxt.baselineY - base.baselineY;
      if (step < base.fontSize * 0.7 || step > base.fontSize * 2.6) continue;
      if (words[j].length === 0 || !/^[a-z]/.test(words[j][0])) continue;
      if (nxt.x > base.x + 40) continue;
      carried[j].push(last.slice(0, -1) + words[j][0]);
      cur.pop();
      words[j] = words[j].slice(1);
      break;
    }
  }

  const tokens: string[] = [];
  const tokenLine: number[] = [];
  const lineTokenRange: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    const from = tokens.length;
    for (const t of tokenizeVisibleWords([...carried[i], ...words[i]].join(" "))) {
      tokens.push(t);
      tokenLine.push(i);
    }
    lineTokenRange.push([from, tokens.length]);
  }
  return { lines, lineTokenRange, tokens, tokenLine, pageSize };
}

// ---------------------------------------------------------------------------
// Source side
// ---------------------------------------------------------------------------

const INCLUDE_RE = /\\(?:input|include)\{([^}]+)\}/g;

function normalizeRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

function isCommented(content: string, index: number): boolean {
  const lineStart = content.lastIndexOf("\n", index - 1) + 1;
  for (let i = lineStart; i < index; i++) {
    if (content[i] === "\\") {
      i++;
      continue;
    }
    if (content[i] === "%") return true;
  }
  return false;
}

/** Blocks in true reading order, expanding \input/\include at their call site. */
export function orderBlocksByDocument(
  blocks: LatexSemanticBlock[],
  mainFile: string,
  readFile: (rel: string) => string | null,
): LatexSemanticBlock[] {
  const byFile = new Map<string, LatexSemanticBlock[]>();
  for (const b of blocks) {
    const list = byFile.get(b.file);
    if (list) list.push(b);
    else byFile.set(b.file, [b]);
  }
  for (const list of byFile.values()) {
    list.sort((a, b) => a.fromOffset - b.fromOffset);
  }

  const out: LatexSemanticBlock[] = [];
  const visited = new Set<string>();

  const visit = (file: string) => {
    if (visited.has(file)) return;
    visited.add(file);
    const own = byFile.get(file) ?? [];
    const content = readFile(file);
    const events: Array<{ at: number; block?: LatexSemanticBlock; inc?: string }> =
      own.map((b) => ({ at: b.fromOffset, block: b }));
    if (content) {
      INCLUDE_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = INCLUDE_RE.exec(content)) !== null) {
        if (isCommented(content, m.index)) continue;
        const raw = normalizeRel(m[1].trim());
        events.push({
          at: m.index,
          inc: raw.endsWith(".tex") ? raw : `${raw}.tex`,
        });
      }
    }
    events.sort((a, b) => a.at - b.at);
    for (const ev of events) {
      if (ev.block) out.push(ev.block);
      else if (ev.inc) visit(ev.inc);
    }
  };

  visit(normalizeRel(mainFile));
  // Files that the main file does not include (e.g. only present in SyncTeX inputs).
  for (const file of byFile.keys()) visit(file);
  return out;
}

const TEXT_KINDS = new Set(["heading", "paragraph", "abstract", "list"]);

function sigTokenCount(stream: PdfTextStream, line: number): number {
  const [a, b] = stream.lineTokenRange[line];
  return b - a;
}

function groupKey(l: PdfTextLine): string {
  return `${l.page}:${l.col}`;
}

// ---------------------------------------------------------------------------
// Patience-style monotone alignment on K-grams
// ---------------------------------------------------------------------------

const SEP = "\u0001";

function gramKey(tokens: string[], at: number, k: number): string {
  if (k === 1) return tokens[at];
  let key = tokens[at];
  for (let t = 1; t < k; t++) key += SEP + tokens[at + t];
  return key;
}

function longestIncreasing(pairs: Array<[number, number]>): Array<[number, number]> {
  // pairs sorted by a; find the longest strictly increasing subsequence of b.
  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    const b = pairs[i][1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < b) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const out: Array<[number, number]> = [];
  let cur = tails.length > 0 ? tails[tails.length - 1] : -1;
  while (cur !== -1) {
    out.push(pairs[cur]);
    cur = prev[cur];
  }
  return out.reverse();
}

const MAX_K = 3;

/**
 * Align token sequence A (source) to B (PDF). Returns mapA[i] = index in B or -1.
 * Unique K-grams of both sequences become anchors (longest increasing chain);
 * remaining gaps are resolved recursively with shorter grams.
 */
export function alignTokenSequences(A: string[], B: string[]): Int32Array {
  const map = new Int32Array(A.length).fill(-1);

  const run = (
    aLo: number,
    aHi: number,
    bLo: number,
    bHi: number,
    k: number,
    depth: number,
  ) => {
    if (aHi - aLo < 1 || bHi - bLo < 1 || depth > 64) return;
    if (aHi - aLo < k || bHi - bLo < k) {
      if (k > 1) run(aLo, aHi, bLo, bHi, k - 1, depth + 1);
      return;
    }

    const posA = new Map<string, number>();
    for (let i = aLo; i + k <= aHi; i++) {
      const key = gramKey(A, i, k);
      posA.set(key, posA.has(key) ? -1 : i);
    }
    const posB = new Map<string, number>();
    for (let j = bLo; j + k <= bHi; j++) {
      const key = gramKey(B, j, k);
      posB.set(key, posB.has(key) ? -1 : j);
    }

    const pairs: Array<[number, number]> = [];
    for (const [key, i] of posA) {
      if (i < 0) continue;
      const j = posB.get(key);
      if (j === undefined || j < 0) continue;
      // Single words only anchor when distinctive enough.
      if (k === 1 && key.length < 5 && key.charCodeAt(0) < 0x3400) continue;
      pairs.push([i, j]);
    }
    pairs.sort((x, y) => x[0] - y[0]);

    const chain = longestIncreasing(pairs);
    if (chain.length === 0) {
      if (k > 1) run(aLo, aHi, bLo, bHi, k - 1, depth + 1);
      return;
    }

    let lastA = aLo - 1;
    let lastB = bLo - 1;
    const matched: Array<[number, number]> = [];
    for (const [i, j] of chain) {
      for (let t = 0; t < k; t++) {
        const ai = i + t;
        const bj = j + t;
        if (ai <= lastA || bj <= lastB) continue;
        map[ai] = bj;
        lastA = ai;
        lastB = bj;
        matched.push([ai, bj]);
      }
    }

    // Recurse into the gaps between matched tokens (restarting at full K).
    let prevA = aLo - 1;
    let prevB = bLo - 1;
    for (const [ai, bj] of matched) {
      if (ai - prevA > 1 && bj - prevB > 1) {
        run(prevA + 1, ai, prevB + 1, bj, MAX_K, depth + 1);
      }
      prevA = ai;
      prevB = bj;
    }
    if (aHi - prevA > 1 && bHi - prevB > 1) {
      run(prevA + 1, aHi, prevB + 1, bHi, MAX_K, depth + 1);
    }
  };

  run(0, A.length, 0, B.length, MAX_K, 0);
  return map;
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

export interface TextAlignedGeometry {
  rects: PdfRectPt[];
  /** fraction of the block's visible words found in the PDF (0..1) */
  coverage: number;
  matched: number;
  source: "text" | "gap";
}

function unionLines(lines: PdfTextLine[]): PdfRectPt | null {
  if (lines.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const l of lines) {
    x0 = Math.min(x0, l.x);
    y0 = Math.min(y0, l.y);
    x1 = Math.max(x1, l.right);
    y1 = Math.max(y1, l.bottom);
  }
  return {
    page: lines[0].page,
    xPt: x0,
    yPt: y0,
    widthPt: Math.max(4, x1 - x0),
    heightPt: Math.max(8, y1 - y0),
  };
}

export interface AlignOptions {
  mainFile: string;
  readFile: (rel: string) => string | null;
  stream: PdfTextStream;
  /** Approximate rectangles per block id (e.g. from SyncTeX), used only to break ties. */
  hints?: Map<string, PdfRectPt[]>;
}

/**
 * Align every text block of the document to the PDF text stream and derive
 * rectangles from the PDF lines. Equation blocks take the PDF lines between
 * their aligned neighbours. Blocks that cannot be aligned are absent from the
 * result so the caller can keep its SyncTeX geometry for them.
 */
export function alignBlocksToPdfText(
  blocks: LatexSemanticBlock[],
  opts: AlignOptions,
): Map<string, TextAlignedGeometry> {
  const { stream } = opts;
  const result = new Map<string, TextAlignedGeometry>();
  if (stream.tokens.length < 8) return result;

  const ordered = orderBlocksByDocument(blocks, opts.mainFile, opts.readFile);

  // --- Source token stream (text blocks only, document order) ---
  const fileCache = new Map<string, string | null>();
  const read = (f: string) => {
    if (!fileCache.has(f)) fileCache.set(f, opts.readFile(f));
    return fileCache.get(f) ?? null;
  };

  const A: string[] = [];
  const tokenBlock: number[] = [];
  const textBlocks: LatexSemanticBlock[] = [];
  const blockStart: number[] = [];
  const blockCount: number[] = [];
  const textIndexOf = new Map<string, number>();
  for (const b of ordered) {
    if (!TEXT_KINDS.has(b.kind)) continue;
    const content = read(b.file);
    if (!content) continue;
    const words = extractLatexVisibleWords(content.slice(b.fromOffset, b.toOffset));
    if (words.length === 0) continue;
    const idx = textBlocks.length;
    textIndexOf.set(b.id, idx);
    textBlocks.push(b);
    blockStart.push(A.length);
    blockCount.push(words.length);
    for (const w of words) {
      A.push(w);
      tokenBlock.push(idx);
    }
  }
  if (A.length < 8) return result;

  const mapA = alignTokenSequences(A, stream.tokens);

  // token in B -> owning text block (-1 if none), after outlier trimming below
  const ownerOfB = new Int32Array(stream.tokens.length).fill(-1);
  const matchedLinesOf: Array<number[] | null> = [];
  const unmatchedHead: number[] = [];
  const unmatchedTail: number[] = [];
  const matchedTotal: number[] = [];

  for (let idx = 0; idx < textBlocks.length; idx++) {
    const start = blockStart[idx];
    const count = blockCount[idx];
    let pairs: Array<[number, number]> = [];
    for (let t = 0; t < count; t++) {
      const j = mapA[start + t];
      if (j >= 0) pairs.push([t, j]);
    }
    // Drop outlying anchors at both ends (coincidental single-word matches).
    const farApart = (p: [number, number], q: [number, number]) =>
      Math.abs(q[1] - p[1]) > Math.max(60, 6 * Math.abs(q[0] - p[0]) + 30);
    while (pairs.length >= 3 && farApart(pairs[0], pairs[1])) pairs = pairs.slice(1);
    while (
      pairs.length >= 3 &&
      farApart(pairs[pairs.length - 2], pairs[pairs.length - 1])
    ) {
      pairs = pairs.slice(0, -1);
    }
    const coverage = pairs.length / count;
    const accepted =
      pairs.length > 0 &&
      (count >= 6 ? pairs.length >= 3 && coverage >= 0.2 : coverage >= 0.5);
    if (!accepted) {
      matchedLinesOf.push(null);
      unmatchedHead.push(0);
      unmatchedTail.push(0);
      matchedTotal.push(0);
      continue;
    }
    const lineSet = new Set<number>();
    for (const [, j] of pairs) {
      ownerOfB[j] = idx;
      lineSet.add(stream.tokenLine[j]);
    }
    matchedLinesOf.push([...lineSet].sort((a, b) => a - b));
    unmatchedHead.push(pairs[0][0]);
    unmatchedTail.push(count - 1 - pairs[pairs.length - 1][0]);
    matchedTotal.push(pairs.length);
  }

  const ownersOfLine = (line: number): Set<number> => {
    const owners = new Set<number>();
    const [a, b] = stream.lineTokenRange[line];
    for (let j = a; j < b; j++) if (ownerOfB[j] >= 0) owners.add(ownerOfB[j]);
    return owners;
  };

  const isFurniture = (l: PdfTextLine): boolean => {
    const size = stream.pageSize.get(l.page);
    if (!size) return false;
    const nearEdge = l.y < size.heightPt * 0.08 || l.bottom > size.heightPt * 0.92;
    if (!nearEdge) return false;
    const cx = (l.x + l.right) / 2;
    return (
      /^\d{1,3}$|^[ivxlc]+$/i.test(l.text.trim()) &&
      Math.abs(cx - size.widthPt / 2) < 60
    );
  };

  const alignedFirst: number[] = textBlocks.map(() => -1);
  const alignedLast: number[] = textBlocks.map(() => -1);

  // Matched lines of every aligned block, in stream order, used to bound extensions.
  const alignedIdxs: number[] = [];
  for (let idx = 0; idx < textBlocks.length; idx++) {
    if (matchedLinesOf[idx]) alignedIdxs.push(idx);
  }

  for (let n = 0; n < alignedIdxs.length; n++) {
    const idx = alignedIdxs[n];
    const matchedLines = matchedLinesOf[idx]!;
    const prevLimit =
      n > 0 ? matchedLinesOf[alignedIdxs[n - 1]]!.at(-1)! : -1;
    const nextLimit =
      n + 1 < alignedIdxs.length
        ? matchedLinesOf[alignedIdxs[n + 1]]![0]
        : stream.lines.length;

    const core = new Set<number>(matchedLines);

    // Extend over unmatched leading/trailing words (math-heavy first/last lines).
    const extend = (from: number, dir: 1 | -1, budget: number) => {
      let edge = from;
      let remaining = budget;
      for (let li = from + dir; li >= 0 && li < stream.lines.length; li += dir) {
        if (dir === -1 ? li <= prevLimit : li >= nextLimit) break;
        const base = stream.lines[edge];
        const cand = stream.lines[li];
        if (cand.page !== base.page || cand.col !== base.col) break;
        const gap = dir === 1 ? cand.y - base.bottom : base.y - cand.bottom;
        if (gap > base.fontSize * 1.1) break;
        // Prose continues flush with the block's left margin; display material is inset.
        let leftRef = Infinity;
        for (const c of core) {
          const cl = stream.lines[c];
          if (cl.page === base.page && cl.col === base.col) leftRef = Math.min(leftRef, cl.x);
        }
        if (cand.x > leftRef + 14) break;
        const owners = ownersOfLine(li);
        if (owners.size > 0 && !(owners.size === 1 && owners.has(idx))) break;
        const sig = sigTokenCount(stream, li);
        if (sig > remaining) break;
        remaining -= sig;
        core.add(li);
        edge = li;
      }
    };
    if (unmatchedHead[idx] > 0) extend(matchedLines[0], -1, unmatchedHead[idx] + 2);
    if (unmatchedTail[idx] > 0) extend(matchedLines.at(-1)!, 1, unmatchedTail[idx] + 2);

    // Per (page, column) group: cluster core lines by vertical continuity, then pull in
    // unclaimed fragments (sub/superscripts, inline math) lying inside each cluster.
    const byGroup = new Map<string, number[]>();
    for (const li of core) {
      const key = groupKey(stream.lines[li]);
      const arr = byGroup.get(key);
      if (arr) arr.push(li);
      else byGroup.set(key, [li]);
    }
    const rects: PdfRectPt[] = [];
    for (const lis of byGroup.values()) {
      lis.sort((a, b) => a - b);
      const clusters: number[][] = [];
      for (const li of lis) {
        const cur = clusters[clusters.length - 1];
        const l = stream.lines[li];
        if (cur) {
          const last = stream.lines[cur[cur.length - 1]];
          const clusterBottom = Math.max(...cur.map((c) => stream.lines[c].bottom));
          if (l.y - clusterBottom <= Math.max(2.2 * l.fontSize, 18) && l.page === last.page) {
            cur.push(li);
            continue;
          }
        }
        clusters.push([li]);
      }
      for (const cl of clusters) {
        const members = cl.map((c) => stream.lines[c]);
        const first = members[0];
        const top = Math.min(...members.map((m) => m.y));
        const bottom = Math.max(...members.map((m) => m.bottom));
        const left = Math.min(...members.map((m) => m.x)) - 24;
        const right = Math.max(...members.map((m) => m.right)) + 24;
        const lo = Math.min(...cl) - 8;
        const hi = Math.max(...cl) + 8;
        const included = [...members];
        for (let li = Math.max(0, lo); li <= Math.min(stream.lines.length - 1, hi); li++) {
          if (core.has(li)) continue;
          const cand = stream.lines[li];
          if (cand.page !== first.page || cand.col !== first.col) continue;
          if (cand.x < left || cand.right > right) continue;
          // Sub/superscripts and inline math sit inside the line band; display
          // material below or above it has its centre outside.
          const centre = (cand.y + cand.bottom) / 2;
          if (centre < top - 0.05 * first.fontSize || centre > bottom + 0.05 * first.fontSize) {
            continue;
          }
          const owners = ownersOfLine(li);
          if (owners.size > 0) continue;
          if (isFurniture(cand)) continue;
          included.push(cand);
        }
        const r = unionLines(included);
        if (r) rects.push(r);
      }
    }
    if (rects.length === 0) continue;
    rects.sort((a, b) => a.page - b.page || a.xPt - b.xPt || a.yPt - b.yPt);

    alignedFirst[idx] = Math.min(...core);
    alignedLast[idx] = Math.max(...core);
    result.set(textBlocks[idx].id, {
      rects,
      coverage: matchedTotal[idx] / blockCount[idx],
      matched: matchedTotal[idx],
      source: "text",
    });
  }

  // --- Equations: PDF lines between their aligned neighbouring text blocks ---
  const claimed = new Uint8Array(stream.lines.length);
  for (let li = 0; li < stream.lines.length; li++) {
    if (ownersOfLine(li).size > 0) claimed[li] = 1;
  }

  // Fragments inside the band of an aligned text block (e.g. superscripts that sort
  // ahead of the block's first line) must not be taken over by an equation.
  const textRects: PdfRectPt[] = [...result.values()].flatMap((g) => g.rects);
  const insideTextRect = (l: PdfTextLine): boolean => {
    const cy = (l.y + l.bottom) / 2;
    const cx = (l.x + l.right) / 2;
    return textRects.some(
      (r) =>
        r.page === l.page &&
        cy >= r.yPt &&
        cy <= r.yPt + r.heightPt &&
        cx >= r.xPt &&
        cx <= r.xPt + r.widthPt,
    );
  };

  const eqByPrev = new Map<number, LatexSemanticBlock[]>();
  let lastText = -1;
  for (const b of ordered) {
    const ti = textIndexOf.get(b.id);
    if (ti !== undefined) {
      lastText = ti;
      continue;
    }
    if (b.kind !== "equation") continue;
    const arr = eqByPrev.get(lastText);
    if (arr) arr.push(b);
    else eqByPrev.set(lastText, [b]);
  }

  for (const [prevIdx, eqs] of eqByPrev) {
    const nextIdx = prevIdx + 1;
    if (prevIdx < 0 || nextIdx >= textBlocks.length) continue;
    if (alignedLast[prevIdx] < 0 || alignedFirst[nextIdx] < 0) continue;

    const gapFrom = alignedLast[prevIdx] + 1;
    const gapTo = alignedFirst[nextIdx] - 1;
    if (gapTo < gapFrom) continue;

    const gapLines: number[] = [];
    for (let li = gapFrom; li <= gapTo; li++) {
      if (claimed[li]) continue;
      const l = stream.lines[li];
      if (isFurniture(l)) continue;
      if (insideTextRect(l)) continue;
      if (sigTokenCount(stream, li) >= 4) continue; // prose: float caption, footnote
      gapLines.push(li);
    }
    if (gapLines.length === 0) continue;

    // Cluster by column group and vertical continuity.
    let clusters: PdfTextLine[][] = [];
    let cur: PdfTextLine[] = [];
    for (const li of gapLines) {
      const l = stream.lines[li];
      const prev = cur[cur.length - 1];
      if (
        prev &&
        (prev.page !== l.page ||
          prev.col !== l.col ||
          l.y - Math.max(...cur.map((c) => c.bottom)) > Math.max(14, l.fontSize * 1.6))
      ) {
        clusters.push(cur);
        cur = [];
      }
      cur.push(l);
    }
    if (cur.length > 0) clusters.push(cur);

    const sameGroup = (a: PdfTextLine[], b: PdfTextLine[]) =>
      a[0].page === b[0].page && a[0].col === b[0].col;

    if (clusters.length > eqs.length) {
      // Merge closest neighbours until the counts match.
      while (clusters.length > eqs.length) {
        let bestAt = -1;
        let bestGap = Infinity;
        for (let i = 0; i + 1 < clusters.length; i++) {
          if (!sameGroup(clusters[i], clusters[i + 1])) continue;
          const gap =
            clusters[i + 1][0].y - Math.max(...clusters[i].map((c) => c.bottom));
          if (gap < bestGap) {
            bestGap = gap;
            bestAt = i;
          }
        }
        if (bestAt < 0) break;
        clusters.splice(bestAt, 2, [...clusters[bestAt], ...clusters[bestAt + 1]]);
      }
    }
    if (clusters.length > eqs.length && eqs.length === 1 && opts.hints) {
      // Different column groups remain: take the cluster nearest to the SyncTeX hint.
      const hint = opts.hints.get(eqs[0].id)?.[0];
      if (hint) {
        const hy = hint.yPt + hint.heightPt / 2;
        const scored = clusters
          .filter((c) => c[0].page === hint.page)
          .map((c) => {
            const r = unionLines(c)!;
            return { c, d: Math.abs(r.yPt + r.heightPt / 2 - hy) };
          })
          .sort((a, b) => a.d - b.d);
        if (scored.length > 0 && scored[0].d <= 60) clusters = [scored[0].c];
      }
    }
    if (clusters.length !== eqs.length) continue;

    // Widen to the text column of the surrounding paragraphs when they share it.
    const refRects = [prevIdx, nextIdx].flatMap(
      (i) => result.get(textBlocks[i].id)?.rects ?? [],
    );
    eqs.forEach((eq, i) => {
      const r = unionLines(clusters[i]);
      if (!r) return;
      const refs = refRects.filter(
        (q) =>
          q.page === r.page &&
          q.xPt <= r.xPt + 4 &&
          q.xPt + q.widthPt >= r.xPt + r.widthPt - 4 &&
          q.yPt + q.heightPt <= r.yPt + r.heightPt + 120 &&
          q.yPt >= r.yPt - 400,
      );
      if (refs.length > 0) {
        const x0 = Math.min(...refs.map((q) => q.xPt));
        const x1 = Math.max(...refs.map((q) => q.xPt + q.widthPt));
        r.xPt = x0;
        r.widthPt = x1 - x0;
      }
      result.set(eq.id, { rects: [r], coverage: 1, matched: 0, source: "gap" });
    });
  }

  // Headings are single lines whose rendered text is narrower than the column.
  // Give them the width of the neighbouring body text so hover and hit areas
  // match the column the way box-based geometry did.
  for (let idx = 0; idx < textBlocks.length; idx++) {
    const b = textBlocks[idx];
    if (b.kind !== "heading") continue;
    const geo = result.get(b.id);
    if (!geo) continue;
    for (const r of geo.rects) {
      const neighbours = [idx + 1, idx - 1, idx + 2]
        .filter((i) => i >= 0 && i < textBlocks.length && textBlocks[i].kind !== "heading")
        .flatMap((i) => result.get(textBlocks[i].id)?.rects ?? [])
        .filter(
          (q) =>
            q.page === r.page &&
            q.xPt <= r.xPt + 20 &&
            q.xPt + q.widthPt >= r.xPt + 4 &&
            Math.abs(q.yPt - r.yPt) < 700,
        );
      if (neighbours.length === 0) continue;
      const near = neighbours.sort(
        (a, c) => Math.abs(a.yPt - r.yPt) - Math.abs(c.yPt - r.yPt),
      )[0];
      const x0 = Math.min(r.xPt, near.xPt);
      const x1 = Math.max(r.xPt + r.widthPt, near.xPt + near.widthPt);
      r.xPt = x0;
      r.widthPt = x1 - x0;
    }
  }

  return result;
}
