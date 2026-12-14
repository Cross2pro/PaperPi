/**
 * Shared isomorphic LaTeX semantic block parser & unsaved-edit drift relocator.
 *
 * ZERO relative imports so it can be imported cleanly by both NodeNext backend
 * plugins (`../../sdk/latex-semantics.ts`) and Bundler frontend code
 * (`../../sdk/latex-semantics`).
 */

export type SemanticElementKind =
  | "heading"
  | "paragraph"
  | "equation"
  | "figure"
  | "table"
  | "list"
  | "abstract";

export interface PdfRectPt {
  page: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
}

export interface SemanticFingerprint {
  label?: string;
  firstLineHash: string;
  lastLineHash: string;
}

export interface SemanticElementMeta {
  title?: string;
  envName?: string;
  graphicsPaths?: string[];
  resolvedSvgPath?: string;
  hasTabular?: boolean;
  macroWrapperEndLine?: number;
  hasPrecedingMaketitle?: boolean;
  captionBeforeGraphic?: boolean;
}

export interface LatexSemanticBlock {
  id: string;
  kind: SemanticElementKind;
  file: string;
  startLine: number;
  endLine: number;
  fromOffset: number;
  toOffset: number;
  fingerprint: SemanticFingerprint;
  meta: SemanticElementMeta;
}

export interface SemanticElement extends LatexSemanticBlock {
  rects: PdfRectPt[];
  bboxByPage: Record<number, PdfRectPt>;
  geometrySource:
    | "synctex-box"
    | "synctex-lines"
    | "pdf-ink-refined"
    | "pdf-text"
    | "tex-probe";
  confidence: number;
}

export interface ProbeAnchor {
  file: string;
  startLine: number;
  endLine: number;
  kind?: SemanticElementKind;
  rects: PdfRectPt[];
}

export interface DocumentSemanticMap {
  version: number;
  mainFile: string;
  generatedAt: string;
  elements: SemanticElement[];
  elementsByPage: Record<number, string[]>;
}

export interface PdfTextLatexMatch {
  file: string;
  startLine: number;
  endLine: number;
  fromOffset: number;
  toOffset: number;
  exactMatch: boolean;
}

const FIGURE_ENVS = new Set([
  "figure",
  "figure*",
  "wrapfigure",
  "SCfigure",
  "subfigure",
]);

const TABLE_ENVS = new Set([
  "table",
  "table*",
  "longtable",
  "sidewaystable",
  "wraptable",
  "tabular",
  "tabularx",
  "tabular*",
]);

const EQUATION_ENVS = new Set([
  "equation",
  "equation*",
  "align",
  "align*",
  "alignat",
  "alignat*",
  "gather",
  "gather*",
  "multline",
  "multline*",
  "flalign",
  "flalign*",
  "eqnarray",
  "eqnarray*",
  "displaymath",
]);

const LIST_ENVS = new Set(["itemize", "enumerate", "description"]);

const VERBATIM_ENVS = new Set([
  "comment",
  "verbatim",
  "verbatim*",
  "lstlisting",
  "minted",
]);

const HEADING_RE =
  /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?/;

const NON_PARAGRAPH_DIRECTIVES_RE =
  /^(?:\\(?:input|include|bibliographystyle|bibliography|maketitle|appendix|newpage|clearpage|cleardoublepage|pagebreak|vspace\*?|hspace\*?|medskip|bigskip|smallskip|noindent|par|label|centering|raggedright|raggedleft|tableofcontents|listoffigures|listoftables|captionsetup|hypersetup|pagestyle|thispagestyle|makeatletter|makeatother|onecolumn|hfill|vfill)\b|\\(?:begin|end)\{[^}]+\})\s*(?:(?:\[[^\]]*\])|(?:\{[^{}]*\}))*\s*$/;

const WRAPPER_CANDIDATE_ENVS = new Set([
  "center",
  "minipage",
  "flushleft",
  "flushright",
]);

function isNonParagraphDirectiveLine(trimmed: string): boolean {
  if (!trimmed) return true;
  if (/^[}\])]+$/.test(trimmed)) return true;
  if (NON_PARAGRAPH_DIRECTIVES_RE.test(trimmed)) return true;
  if (/^\\(?:twocolumn|onecolumn)\b/.test(trimmed)) return true;
  if (
    /^\\(?:(?:re)?newcommand|providecommand)\*?(?:\s*\{|\s*\\)/.test(trimmed)
  ) {
    return true;
  }
  if (/^\\(?:[gex]?def|let)\s*\\/.test(trimmed)) return true;
  if (
    /^\\(?:captionsetup|hypersetup|setlength|addtolength|setcounter|addtocounter|vskip|hskip|title|author|date|iccvfinalcopy|cvprfinalcopy|eccvfinalcopy)\b/.test(
      trimmed,
    )
  ) {
    return true;
  }
  return false;
}

interface LineSpan {
  lineNumber: number;
  raw: string;
  clean: string;
  from: number;
  to: number;
}

function stripLineComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "%") {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && line[j] === "\\"; j--) backslashes++;
      if (backslashes % 2 === 0) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function splitLineSpans(content: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let pos = 0;
  let lineNumber = 1;

  while (pos <= content.length) {
    const lfIdx = content.indexOf("\n", pos);
    const hasLf = lfIdx !== -1;
    const rawEnd = hasLf ? lfIdx : content.length;
    const lineEnd =
      rawEnd > pos && content[rawEnd - 1] === "\r" ? rawEnd - 1 : rawEnd;
    const raw = content.slice(pos, lineEnd);
    spans.push({
      lineNumber,
      raw,
      clean: stripLineComment(raw),
      from: pos,
      to: lineEnd,
    });
    if (!hasLf) break;
    pos = lfIdx + 1;
    lineNumber++;
  }

  return spans;
}

function readBalancedGroup(
  text: string,
  startIdx: number,
  openChar: "{" | "[",
  closeChar: "}" | "]",
): { content: string; nextIdx: number } | null {
  let i = startIdx;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] !== openChar) return null;

  let depth = 0;
  let out = "";
  for (; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      out += ch + text[i + 1];
      i++;
      continue;
    }
    if (ch === openChar) {
      if (depth > 0) out += ch;
      depth++;
      continue;
    }
    if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return { content: out, nextIdx: i + 1 };
      }
      out += ch;
      continue;
    }
    out += ch;
  }
  return null;
}

function unwrapMacro(input: string, macro: string, keepSecondArg = false): string {
  const token = `\\${macro}`;
  let idx = 0;
  let out = "";
  while (idx < input.length) {
    const pos = input.indexOf(token, idx);
    if (pos === -1) {
      out += input.slice(idx);
      break;
    }
    const afterChar = input[pos + token.length];
    if (afterChar && /[a-zA-Z@]/.test(afterChar)) {
      out += input.slice(idx, pos + token.length);
      idx = pos + token.length;
      continue;
    }
    out += input.slice(idx, pos);
    let cursor = pos + token.length;
    const first = readBalancedGroup(input, cursor, "{", "}");
    if (!first) {
      out += token;
      idx = cursor;
      continue;
    }
    cursor = first.nextIdx;
    if (keepSecondArg) {
      const second = readBalancedGroup(input, cursor, "{", "}");
      if (second) {
        out += second.content;
        idx = second.nextIdx;
        continue;
      }
    }
    out += first.content;
    idx = cursor;
  }
  return out;
}

function cleanLatexDisplayText(raw: string): string {
  let s = raw.trim();
  for (let pass = 0; pass < 3; pass++) {
    s = unwrapMacro(s, "texorpdfstring", true);
    for (const m of [
      "textbf",
      "emph",
      "textit",
      "textsc",
      "texttt",
      "textrm",
      "textsf",
      "mathrm",
      "mathbf",
      "mathcal",
      "text",
    ]) {
      s = unwrapMacro(s, m, false);
    }
  }
  s = unwrapMacro(s, "ref", false);
  return s
    .replace(/\\&/g, "&")
    .replace(/\\%/g, "%")
    .replace(/\\_/g, "_")
    .replace(/~/g, " ")
    .replace(/\\\\/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findCommandArgsAll(
  text: string,
  cmdName: string,
  allowOptionalBracket = true,
): string[] {
  const token = `\\${cmdName}`;
  const results: string[] = [];
  let idx = 0;
  while (idx < text.length) {
    const pos = text.indexOf(token, idx);
    if (pos === -1) break;
    const afterChar = text[pos + token.length];
    if (afterChar && /[a-zA-Z@*]/.test(afterChar)) {
      idx = pos + token.length;
      continue;
    }
    let cursor = pos + token.length;
    if (allowOptionalBracket) {
      while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
      if (text[cursor] === "[") {
        const opt = readBalancedGroup(text, cursor, "[", "]");
        if (opt) cursor = opt.nextIdx;
      }
    }
    const arg = readBalancedGroup(text, cursor, "{", "}");
    if (arg) {
      results.push(arg.content.trim());
      idx = arg.nextIdx;
    } else {
      idx = cursor + 1;
    }
  }
  return results;
}

export function normalizeSemanticLine(line: string): string {
  return stripLineComment(line).replace(/\s+/g, " ").trim().slice(0, 120);
}

function makeFingerprint(
  cleanLines: string[],
  label?: string,
): SemanticFingerprint {
  const nonEmpty = cleanLines.map(normalizeSemanticLine).filter(Boolean);
  return {
    ...(label ? { label } : {}),
    firstLineHash: nonEmpty[0] || "",
    lastLineHash: nonEmpty[nonEmpty.length - 1] || "",
  };
}

function envToKind(envName: string): SemanticElementKind | null {
  if (FIGURE_ENVS.has(envName)) return "figure";
  if (TABLE_ENVS.has(envName)) return "table";
  if (EQUATION_ENVS.has(envName)) return "equation";
  if (envName === "abstract") return "abstract";
  if (LIST_ENVS.has(envName)) return "list";
  return null;
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while (pos < text.length) {
    const idx = text.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

function hasUnescapedBracketToken(
  text: string,
  token: "\\[" | "\\]",
  startAt = 0,
): number {
  for (let i = startAt; i < text.length - 1; i++) {
    if (text[i] === "\\" && text[i + 1] === token[1]) {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && text[j] === "\\"; j--) backslashes++;
      if (backslashes % 2 === 0) return i;
    }
  }
  return -1;
}

function findUnescapedDoubleDollar(text: string, startAt = 0): number {
  for (let i = startAt; i < text.length - 1; i++) {
    if (text[i] === "$" && text[i + 1] === "$") {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && text[j] === "\\"; j--) backslashes++;
      if (backslashes % 2 === 0) return i;
    }
  }
  return -1;
}

function findCaptionOfArgs(
  text: string,
): Array<{ target: string; caption: string; index: number }> {
  const token = "\\captionof";
  const results: Array<{ target: string; caption: string; index: number }> = [];
  let idx = 0;
  while (idx < text.length) {
    const pos = text.indexOf(token, idx);
    if (pos === -1) break;
    let cursor = pos + token.length;
    if (text[cursor] === "*") {
      cursor++;
    } else if (text[cursor] && /[a-zA-Z@]/.test(text[cursor])) {
      idx = cursor;
      continue;
    }
    const targetGrp = readBalancedGroup(text, cursor, "{", "}");
    if (!targetGrp) {
      idx = cursor;
      continue;
    }
    cursor = targetGrp.nextIdx;
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
    if (text[cursor] === "[") {
      const opt = readBalancedGroup(text, cursor, "[", "]");
      if (opt) cursor = opt.nextIdx;
    }
    const captionGrp = readBalancedGroup(text, cursor, "{", "}");
    if (captionGrp) {
      results.push({
        target: targetGrp.content.trim().toLowerCase(),
        caption: captionGrp.content.trim(),
        index: pos,
      });
      idx = captionGrp.nextIdx;
    } else {
      idx = cursor;
    }
  }
  return results;
}

function findMatchingEnvEnd(
  spans: LineSpan[],
  startIdx: number,
  endIdx: number,
  envName: string,
): number {
  let depth = 0;
  for (let j = startIdx; j <= endIdx; j++) {
    const clean = spans[j].clean;
    depth += countOccurrences(clean, `\\begin{${envName}}`);
    depth -= countOccurrences(clean, `\\end{${envName}}`);
    if (depth <= 0) return j;
  }
  return -1;
}

function findTwocolumnClosingIdx(
  spans: LineSpan[],
  startIdx: number,
  endIdx: number,
): number {
  const firstClean = spans[startIdx].clean;
  const cmdIdx = firstClean.indexOf("\\twocolumn");
  if (cmdIdx === -1) return -1;

  let bracketDepth = 0;
  let braceDepth = 0;
  let started = false;

  for (let j = startIdx; j <= endIdx; j++) {
    const line = spans[j].clean;
    const startCol = j === startIdx ? cmdIdx + "\\twocolumn".length : 0;
    for (let k = startCol; k < line.length; k++) {
      const ch = line[k];
      if (ch === "\\" && k + 1 < line.length) {
        k++;
        continue;
      }
      if (!started) {
        if (/\s/.test(ch)) continue;
        if (ch !== "[") return -1;
        started = true;
        bracketDepth = 1;
        continue;
      }
      if (ch === "{") {
        braceDepth++;
      } else if (ch === "}") {
        if (braceDepth > 0) braceDepth--;
      } else if (ch === "[" && braceDepth === 0) {
        bracketDepth++;
      } else if (ch === "]" && braceDepth === 0) {
        bracketDepth--;
        if (bracketDepth === 0) return j;
      }
    }
  }
  return -1;
}

function classifyWrapperEnvKind(innerClean: string): SemanticElementKind | null {
  if (/\\begin\{(?:figure|table)\*?\}/.test(innerClean)) return null;
  const captionOfs = findCaptionOfArgs(innerClean);
  const hasFigCaption = captionOfs.some((c) => c.target === "figure");
  const hasTableCaption = captionOfs.some((c) => c.target === "table");
  const hasGraphics = /\\includegraphics(?:\s*\[|\s*\{)/.test(innerClean);
  const hasTikz = /\\begin\{tikzpicture\}/.test(innerClean);
  const hasTabular =
    /\\begin\{tabular[x*]?\}/.test(innerClean) ||
    /\\(?:toprule|midrule|bottomrule)\b/.test(innerClean);

  if (hasFigCaption || hasGraphics || hasTikz) return "figure";
  if (hasTableCaption || hasTabular) return "table";
  return null;
}

function extractEnvMetadata(
  kind: SemanticElementKind,
  envName: string,
  cleanJoined: string,
): { label?: string; meta: SemanticElementMeta } {
  const labels = findCommandArgsAll(cleanJoined, "label", false);
  const label = labels[0];
  const captions = findCommandArgsAll(cleanJoined, "caption", true);
  const captionOfs = findCaptionOfArgs(cleanJoined);
  const rawCaption = captions[0] ?? captionOfs[0]?.caption;
  const title = rawCaption ? cleanLatexDisplayText(rawCaption) : undefined;
  const meta: SemanticElementMeta = {
    envName,
    ...(title ? { title } : {}),
  };

  if (kind === "figure") {
    const paths = findCommandArgsAll(cleanJoined, "includegraphics", true);
    if (paths.length > 0) meta.graphicsPaths = paths;
    const capIdx = cleanJoined.search(/\\caption(?:of)?\*?(?:\s*\[|\s*\{)/);
    const gfxIdx = cleanJoined.search(/\\includegraphics(?:\s*\[|\s*\{)/);
    if (capIdx !== -1 && gfxIdx !== -1 && capIdx < gfxIdx) {
      meta.captionBeforeGraphic = true;
    }
  }
  if (kind === "table") {
    meta.hasTabular =
      /\\begin\{tabular[x*]?\}/.test(cleanJoined) ||
      /\\(?:toprule|midrule|bottomrule)\b/.test(cleanJoined);
  }

  return { label, meta };
}

/**
 * Parse a single LaTeX source file into ordered semantic blocks with exact line
 * bounds, character offsets, metadata, and drift-resistant fingerprints.
 */
export function parseLatexSemanticBlocks(
  content: string,
  file = "main.tex",
): LatexSemanticBlock[] {
  const spans = splitLineSpans(content);
  if (spans.length === 0) return [];

  // Determine document body bounds when \begin{document} is present.
  let startIdx = 0;
  let endIdx = spans.length - 1;

  for (let i = 0; i < spans.length; i++) {
    if (/\\begin\{document\}/.test(spans[i].clean)) {
      startIdx = i + 1;
      break;
    }
  }
  for (let i = startIdx; i < spans.length; i++) {
    if (/\\end\{document\}/.test(spans[i].clean)) {
      endIdx = i - 1;
      break;
    }
  }

  const blocks: LatexSemanticBlock[] = [];
  const kindCounts = new Map<SemanticElementKind, number>();

  let activeWrapper: {
    startIdx: number;
    endIdx: number;
    maketitleIdx: number | null;
  } | null = null;

  const pushBlock = (
    kind: SemanticElementKind,
    sIdx: number,
    eIdx: number,
    meta: SemanticElementMeta = {},
    label?: string,
  ) => {
    const clampedS = Math.max(0, Math.min(sIdx, spans.length - 1));
    const clampedE = Math.max(clampedS, Math.min(eIdx, spans.length - 1));
    const ord = (kindCounts.get(kind) ?? 0) + 1;
    kindCounts.set(kind, ord);
    const sliceClean = spans.slice(clampedS, clampedE + 1).map((s) => s.clean);
    const enrichedMeta: SemanticElementMeta = { ...meta };
    if (
      activeWrapper &&
      clampedS >= activeWrapper.startIdx &&
      clampedE <= activeWrapper.endIdx
    ) {
      enrichedMeta.macroWrapperEndLine = spans[activeWrapper.endIdx].lineNumber;
      if (
        activeWrapper.maketitleIdx !== null &&
        activeWrapper.maketitleIdx < clampedS
      ) {
        enrichedMeta.hasPrecedingMaketitle = true;
      }
    }
    blocks.push({
      id: `${file}#${kind}:${ord}`,
      kind,
      file,
      startLine: spans[clampedS].lineNumber,
      endLine: spans[clampedE].lineNumber,
      fromOffset: spans[clampedS].from,
      toOffset: spans[clampedE].to,
      fingerprint: makeFingerprint(sliceClean, label),
      meta: enrichedMeta,
    });
  };

  let verbatimEnv: string | null = null;
  let activeEnv: {
    envName: string;
    kind: SemanticElementKind;
    depth: number;
    startIdx: number;
  } | null = null;
  let displayMath: {
    mode: "bracket" | "dollar";
    startIdx: number;
  } | null = null;
  let paraStartIdx: number | null = null;
  let paraEndIdx: number | null = null;

  const flushParagraph = () => {
    if (paraStartIdx !== null && paraEndIdx !== null) {
      pushBlock("paragraph", paraStartIdx, paraEndIdx);
    }
    paraStartIdx = null;
    paraEndIdx = null;
  };

  for (let i = startIdx; i <= endIdx; i++) {
    const clean = spans[i].clean;
    const trimmed = clean.trim();

    if (activeWrapper && i > activeWrapper.endIdx) {
      activeWrapper = null;
    }

    // Track \twocolumn[...] optional full-width wrapper spans (e.g. ICCV/CVPR teasers)
    if (!activeWrapper && /^\\twocolumn\s*\[/.test(trimmed)) {
      const closeIdx = findTwocolumnClosingIdx(spans, i, endIdx);
      if (closeIdx >= i) {
        activeWrapper = {
          startIdx: i,
          endIdx: closeIdx,
          maketitleIdx: /\\maketitle\b/.test(clean) ? i : null,
        };
      }
    } else if (
      activeWrapper &&
      activeWrapper.maketitleIdx === null &&
      /\\maketitle\b/.test(clean)
    ) {
      activeWrapper.maketitleIdx = i;
    }

    // 1. Inside verbatim/comment block
    if (verbatimEnv) {
      if (clean.includes(`\\end{${verbatimEnv}}`)) {
        verbatimEnv = null;
      }
      continue;
    }

    // 2. Inside active semantic block environment
    if (activeEnv) {
      const openCount = countOccurrences(clean, `\\begin{${activeEnv.envName}}`);
      const closeCount = countOccurrences(clean, `\\end{${activeEnv.envName}}`);
      activeEnv.depth += openCount - closeCount;
      if (activeEnv.depth <= 0) {
        const joined = spans
          .slice(activeEnv.startIdx, i + 1)
          .map((s) => s.clean)
          .join("\n");
        const { label, meta } = extractEnvMetadata(
          activeEnv.kind,
          activeEnv.envName,
          joined,
        );
        pushBlock(activeEnv.kind, activeEnv.startIdx, i, meta, label);
        activeEnv = null;
      }
      continue;
    }

    // 3. Inside display math delimiter (\[ ... \] or $$ ... $$)
    if (displayMath) {
      const closed =
        displayMath.mode === "bracket"
          ? hasUnescapedBracketToken(clean, "\\]") !== -1
          : findUnescapedDoubleDollar(clean) !== -1;
      if (closed) {
        const joined = spans
          .slice(displayMath.startIdx, i + 1)
          .map((s) => s.clean)
          .join("\n");
        const labels = findCommandArgsAll(joined, "label", false);
        pushBlock(
          "equation",
          displayMath.startIdx,
          i,
          { envName: displayMath.mode === "bracket" ? "\\[...\\]" : "$$...$$" },
          labels[0],
        );
        displayMath = null;
      }
      continue;
    }

    // Blank / comment-only line flushes open paragraph
    if (!trimmed) {
      flushParagraph();
      continue;
    }

    // Check verbatim/comment start
    const verbMatch = trimmed.match(/^\\begin\{([^}]+)\}/);
    if (verbMatch && VERBATIM_ENVS.has(verbMatch[1])) {
      flushParagraph();
      if (!clean.includes(`\\end{${verbMatch[1]}}`)) {
        verbatimEnv = verbMatch[1];
      }
      continue;
    }

    // Check semantic block environment start anywhere on line (typically line start)
    const beginEnvMatch = clean.match(/\\begin\{([^}]+)\}/);
    if (beginEnvMatch) {
      const envName = beginEnvMatch[1];
      let kind = envToKind(envName);
      if (!kind && WRAPPER_CANDIDATE_ENVS.has(envName)) {
        const matchEnd = findMatchingEnvEnd(spans, i, endIdx, envName);
        if (matchEnd >= i) {
          const innerClean = spans
            .slice(i, matchEnd + 1)
            .map((s) => s.clean)
            .join("\n");
          kind = classifyWrapperEnvKind(innerClean);
        }
      }
      if (kind) {
        flushParagraph();
        const openCount = countOccurrences(clean, `\\begin{${envName}}`);
        const closeCount = countOccurrences(clean, `\\end{${envName}}`);
        if (openCount - closeCount <= 0) {
          const { label, meta } = extractEnvMetadata(kind, envName, clean);
          pushBlock(kind, i, i, meta, label);
        } else {
          activeEnv = {
            envName,
            kind,
            depth: openCount - closeCount,
            startIdx: i,
          };
        }
        continue;
      }
    }

    // Check standalone display math \[ ... \] or $$ ... $$
    if (trimmed.startsWith("\\[")) {
      flushParagraph();
      const openPos = hasUnescapedBracketToken(clean, "\\[");
      const closePos =
        openPos !== -1 ? hasUnescapedBracketToken(clean, "\\]", openPos + 2) : -1;
      if (closePos !== -1) {
        const labels = findCommandArgsAll(clean, "label", false);
        pushBlock(
          "equation",
          i,
          i,
          { envName: "\\[...\\]" },
          labels[0],
        );
      } else {
        displayMath = { mode: "bracket", startIdx: i };
      }
      continue;
    }

    if (trimmed.startsWith("$$")) {
      flushParagraph();
      const firstPos = findUnescapedDoubleDollar(clean);
      const secondPos =
        firstPos !== -1 ? findUnescapedDoubleDollar(clean, firstPos + 2) : -1;
      if (secondPos !== -1) {
        const labels = findCommandArgsAll(clean, "label", false);
        pushBlock(
          "equation",
          i,
          i,
          { envName: "$$...$$" },
          labels[0],
        );
      } else {
        displayMath = { mode: "dollar", startIdx: i };
      }
      continue;
    }

    // Check heading commands (\section, \subsection, ..., \paragraph)
    const hm = HEADING_RE.exec(clean);
    if (hm && clean.slice(0, hm.index).trim() === "") {
      flushParagraph();
      const cmdKind = hm[1];
      let cursor = hm.index + hm[0].length;
      let combined = clean;
      let headingEndIdx = i;

      // Support heading arguments spanning multiple lines (up to 4 lines)
      const resolveHeadingArgs = () => {
        let c = cursor;
        while (c < combined.length && /\s/.test(combined[c])) c++;
        if (combined[c] === "[") {
          const opt = readBalancedGroup(combined, c, "[", "]");
          if (opt) c = opt.nextIdx;
        }
        return readBalancedGroup(combined, c, "{", "}");
      };

      let arg = resolveHeadingArgs();
      while (!arg && headingEndIdx < endIdx && headingEndIdx - i < 4) {
        headingEndIdx++;
        combined += `\n${spans[headingEndIdx].clean}`;
        arg = resolveHeadingArgs();
      }

      if (arg) {
        const title = cleanLatexDisplayText(arg.content) || cmdKind;
        let restAfterArg = combined.slice(arg.nextIdx).trim();

        // Check inline \label{...} on same line
        let label: string | undefined;
        const inlineLbl = restAfterArg.match(/^\\label\{([^}]+)\}(.*)$/);
        if (inlineLbl) {
          label = inlineLbl[1].trim();
          restAfterArg = inlineLbl[2].trim();
        }

        // If \paragraph{...} or \subparagraph{...} has body text on the same line, treat it as a paragraph
        if (
          (cmdKind === "paragraph" || cmdKind === "subparagraph") &&
          restAfterArg.length > 0
        ) {
          paraStartIdx = i;
          paraEndIdx = headingEndIdx;
          i = headingEndIdx;
          continue;
        }

        // Consume an immediately following standalone \label{...} line
        if (!label && headingEndIdx + 1 <= endIdx) {
          const nextClean = spans[headingEndIdx + 1].clean.trim();
          const nextLbl = nextClean.match(/^\\label\{([^}]+)\}$/);
          if (nextLbl) {
            label = nextLbl[1].trim();
            headingEndIdx++;
          }
        }

        pushBlock(
          "heading",
          i,
          headingEndIdx,
          { title, envName: cmdKind },
          label,
        );
        i = headingEndIdx;
        continue;
      }
    }

    // Bare teaser figure/table inside \twocolumn[...] without \begin{center}
    if (
      activeWrapper &&
      (/^\\includegraphics(?:\s*\[|\s*\{)/.test(trimmed) ||
        /^\\captionof\*?\s*\{(?:figure|table)\}/.test(trimmed))
    ) {
      flushParagraph();
      let blockEnd = i;
      let braceBal = 0;
      const updateBalance = (txt: string) => {
        for (let k = 0; k < txt.length; k++) {
          const ch = txt[k];
          if (ch === "\\" && k + 1 < txt.length) {
            k++;
            continue;
          }
          if (ch === "{") braceBal++;
          else if (ch === "}" && braceBal > 0) braceBal--;
        }
      };
      updateBalance(clean);
      while (blockEnd + 1 < activeWrapper.endIdx) {
        const nextTrim = spans[blockEnd + 1].clean.trim();
        if (braceBal > 0) {
          blockEnd++;
          updateBalance(spans[blockEnd].clean);
          continue;
        }
        if (
          /^\\(?:includegraphics|captionof|label|captionsetup|centering|vspace\*?)\b/.test(
            nextTrim,
          )
        ) {
          blockEnd++;
          updateBalance(spans[blockEnd].clean);
          continue;
        }
        break;
      }
      const joined = spans
        .slice(i, blockEnd + 1)
        .map((s) => s.clean)
        .join("\n");
      const teaserKind = classifyWrapperEnvKind(joined) || "figure";
      const { label, meta } = extractEnvMetadata(
        teaserKind,
        "twocolumn-teaser",
        joined,
      );
      pushBlock(teaserKind, i, blockEnd, meta, label);
      i = blockEnd;
      continue;
    }

    // Structural directives (like \input, \label alone, \twocolumn, \renewcommand, \captionsetup, closing })
    if (isNonParagraphDirectiveLine(trimmed)) {
      flushParagraph();
      continue;
    }

    // Normal paragraph line
    if (paraStartIdx === null) paraStartIdx = i;
    paraEndIdx = i;
  }

  flushParagraph();

  // Close unclosed env/math defensively at EOF so valid source blocks are still returned
  if (activeEnv) {
    const joined = spans
      .slice(activeEnv.startIdx, endIdx + 1)
      .map((s) => s.clean)
      .join("\n");
    const { label, meta } = extractEnvMetadata(
      activeEnv.kind,
      activeEnv.envName,
      joined,
    );
    pushBlock(activeEnv.kind, activeEnv.startIdx, endIdx, meta, label);
  } else if (displayMath) {
    pushBlock("equation", displayMath.startIdx, endIdx, {
      envName: displayMath.mode === "bracket" ? "\\[...\\]" : "$$...$$",
    });
  }

  return blocks;
}

/**
 * Relocate a semantic block range inside a live (possibly unsaved/edited) editor buffer
 * using label & line-hash fingerprints so double-clicking PDF selects the right code
 * even after unsaved edits above it.
 */
export function relocateSemanticRange(
  liveContent: string,
  target: {
    file: string;
    startLine: number;
    endLine: number;
    kind?: SemanticElementKind;
    fingerprint?: SemanticFingerprint;
  },
): {
  startLine: number;
  endLine: number;
  fromOffset: number;
  toOffset: number;
  drifted: boolean;
} {
  const spans = splitLineSpans(liveContent);
  if (spans.length === 0) {
    return {
      startLine: 1,
      endLine: 1,
      fromOffset: 0,
      toOffset: 0,
      drifted: false,
    };
  }

  const maxLine = spans.length;
  const clampedStart = Math.min(Math.max(1, target.startLine), maxLine);
  const clampedEnd = Math.min(Math.max(clampedStart, target.endLine), maxLine);

  const fp = target.fingerprint;
  if (fp) {
    const sliceClean = spans
      .slice(clampedStart - 1, clampedEnd)
      .map((s) => s.clean);
    const currentFp = makeFingerprint(sliceClean);
    const labelMatched =
      Boolean(fp.label) &&
      sliceClean.join("\n").includes(`\\label{${fp.label}}`);
    const hashMatched =
      (!fp.firstLineHash || currentFp.firstLineHash === fp.firstLineHash) &&
      (!fp.lastLineHash || currentFp.lastLineHash === fp.lastLineHash);

    if (labelMatched || (hashMatched && (fp.firstLineHash || fp.lastLineHash))) {
      return {
        startLine: clampedStart,
        endLine: clampedEnd,
        fromOffset: spans[clampedStart - 1].from,
        toOffset: spans[clampedEnd - 1].to,
        drifted: false,
      };
    }

    // Re-parse live buffer and search for the drifted element
    const liveBlocks = parseLatexSemanticBlocks(liveContent, target.file);
    const byDistance = (a: LatexSemanticBlock, b: LatexSemanticBlock) =>
      Math.abs(a.startLine - target.startLine) -
      Math.abs(b.startLine - target.startLine);

    // 1. Exact label match
    if (fp.label) {
      const labelMatches = liveBlocks.filter(
        (b) =>
          b.fingerprint.label === fp.label &&
          (!target.kind || b.kind === target.kind),
      );
      if (labelMatches.length > 0) {
        const best = labelMatches.sort(byDistance)[0];
        return {
          startLine: best.startLine,
          endLine: best.endLine,
          fromOffset: best.fromOffset,
          toOffset: best.toOffset,
          drifted:
            best.startLine !== target.startLine || best.endLine !== target.endLine,
        };
      }
    }

    // 2. Exact first AND last line hash match
    if (fp.firstLineHash && fp.lastLineHash) {
      const exactMatches = liveBlocks.filter(
        (b) =>
          b.fingerprint.firstLineHash === fp.firstLineHash &&
          b.fingerprint.lastLineHash === fp.lastLineHash,
      );
      if (exactMatches.length > 0) {
        const best = exactMatches.sort(byDistance)[0];
        return {
          startLine: best.startLine,
          endLine: best.endLine,
          fromOffset: best.fromOffset,
          toOffset: best.toOffset,
          drifted:
            best.startLine !== target.startLine || best.endLine !== target.endLine,
        };
      }
    }

    // 3. First OR last line hash match with same kind
    if (fp.firstLineHash || fp.lastLineHash) {
      const partialMatches = liveBlocks.filter(
        (b) =>
          (!target.kind || b.kind === target.kind) &&
          ((fp.firstLineHash && b.fingerprint.firstLineHash === fp.firstLineHash) ||
            (fp.lastLineHash && b.fingerprint.lastLineHash === fp.lastLineHash)),
      );
      if (partialMatches.length > 0) {
        const best = partialMatches.sort(byDistance)[0];
        return {
          startLine: best.startLine,
          endLine: best.endLine,
          fromOffset: best.fromOffset,
          toOffset: best.toOffset,
          drifted:
            best.startLine !== target.startLine || best.endLine !== target.endLine,
        };
      }
    }

    // 4. Nearest block of same kind within +/- 25 lines
    if (target.kind) {
      const nearby = liveBlocks
        .filter(
          (b) =>
            b.kind === target.kind &&
            Math.abs(b.startLine - target.startLine) <= 25,
        )
        .sort(byDistance);
      if (nearby.length > 0) {
        const best = nearby[0];
        return {
          startLine: best.startLine,
          endLine: best.endLine,
          fromOffset: best.fromOffset,
          toOffset: best.toOffset,
          drifted:
            best.startLine !== target.startLine || best.endLine !== target.endLine,
        };
      }
    }
  }

  return {
    startLine: clampedStart,
    endLine: clampedEnd,
    fromOffset: spans[clampedStart - 1].from,
    toOffset: spans[clampedEnd - 1].to,
    drifted: false,
  };
}

const NON_VISIBLE_ARG_COMMANDS = new Set([
  "cite",
  "citep",
  "citet",
  "citeauthor",
  "citeyear",
  "parencite",
  "textcite",
  "autocite",
  "nocite",
  "ref",
  "eqref",
  "autoref",
  "cref",
  "Cref",
  "pageref",
  "label",
  "includegraphics",
  "begin",
  "end",
  "hspace",
  "vspace",
  "bibliographystyle",
  "bibliography",
  "input",
  "include",
  "usepackage",
  "documentclass",
  "urlstyle",
  "captionsetup",
  "hypersetup",
]);

const FIRST_ARG_META_COMMANDS = new Set([
  "textcolor",
  "colorbox",
  "href",
  "hyperref",
  "captionof",
]);

const SECTION_OR_CAPTION_COMMANDS = new Set([
  "title",
  "section",
  "subsection",
  "subsubsection",
  "paragraph",
  "subparagraph",
  "caption",
]);

const ACCENT_CHARS = new Set(["'", "\"", "~", "^", "`", "=", "."]);

const INLINE_STYLE_PREFIX_RE =
  /\\(?:textbf|emph|textit|texttt|textrm|textsf|textsc|underline|uline)\*?$/;

function normalizePdfSearchText(raw: string): string {
  return raw
    .replace(/ﬁ/g, "fi")
    .replace(/ﬂ/g, "fl")
    .replace(/ﬀ/g, "ff")
    .replace(/ﬃ/g, "ffi")
    .replace(/ﬄ/g, "ffl")
    .replace(/([a-zA-Z])-\s+([a-z])/g, "$1$2")
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]/g, "");
}

function isNormalizedChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 97 && code <= 122) || // a-z
    (code >= 65 && code <= 90) || // A-Z
    (code >= 0x3400 && code <= 0x9fff)
  );
}

function buildLatexProjection(
  slice: string,
  baseOffset: number,
): { plain: string; offsets: number[] } {
  const chars: string[] = [];
  const offsets: number[] = [];

  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i];

    // Skip unescaped TeX comments
    if (ch === "%") {
      while (i + 1 < slice.length && slice[i + 1] !== "\n") {
        i++;
      }
      continue;
    }

    if (ch === "\\") {
      const next = slice[i + 1];
      if (!next) break;
      if (ACCENT_CHARS.has(next) || !/[a-zA-Z@]/.test(next)) {
        i += 1;
        continue;
      }

      // Read ASCII command name
      let k = i + 1;
      while (k < slice.length && /[a-zA-Z@]/.test(slice[k])) k++;
      const cmd = slice.slice(i + 1, k);
      if (slice[k] === "*") k++;

      if (NON_VISIBLE_ARG_COMMANDS.has(cmd)) {
        let cursor = k;
        if (cmd === "begin" || cmd === "end") {
          const envGrp = readBalancedGroup(slice, cursor, "{", "}");
          if (envGrp) {
            cursor = envGrp.nextIdx;
            const optArg = readBalancedGroup(slice, cursor, "[", "]");
            if (optArg) cursor = optArg.nextIdx;
            const extraGrp = readBalancedGroup(slice, cursor, "{", "}");
            if (extraGrp) cursor = extraGrp.nextIdx;
          }
        } else {
          const optArg = readBalancedGroup(slice, cursor, "[", "]");
          if (optArg) cursor = optArg.nextIdx;
          const optArg2 = readBalancedGroup(slice, cursor, "[", "]");
          if (optArg2) cursor = optArg2.nextIdx;
          const arg = readBalancedGroup(slice, cursor, "{", "}");
          if (arg) cursor = arg.nextIdx;
        }
        i = cursor - 1;
        continue;
      }

      if (FIRST_ARG_META_COMMANDS.has(cmd)) {
        let cursor = k;
        const optArg = readBalancedGroup(slice, cursor, "[", "]");
        if (optArg) cursor = optArg.nextIdx;
        const firstArg = readBalancedGroup(slice, cursor, "{", "}");
        if (firstArg) cursor = firstArg.nextIdx;
        if (cmd === "captionof") {
          const shortCaption = readBalancedGroup(slice, cursor, "[", "]");
          if (shortCaption) cursor = shortCaption.nextIdx;
        }
        i = cursor - 1;
        continue;
      }

      if (SECTION_OR_CAPTION_COMMANDS.has(cmd)) {
        let cursor = k;
        const optArg = readBalancedGroup(slice, cursor, "[", "]");
        if (optArg) cursor = optArg.nextIdx;
        i = cursor - 1;
        continue;
      }

      i = k - 1;
      continue;
    }

    if (isNormalizedChar(ch)) {
      chars.push(ch.toLowerCase());
      offsets.push(baseOffset + i);
    }
  }

  return { plain: chars.join(""), offsets };
}

function findAnchorSpan(
  plain: string,
  head: string,
  tail: string,
  expectedLen: number,
): { start: number; end: number } | null {
  if (!head || !tail) return null;
  const minSpan = Math.max(head.length + tail.length - 1, Math.floor(expectedLen * 0.45));
  const maxSpan = Math.max(Math.ceil(expectedLen * 2.4) + 80, expectedLen + 120);

  const tailPositions: number[] = [];
  let tSearch = 0;
  while (tSearch <= plain.length - tail.length) {
    const tPos = plain.indexOf(tail, tSearch);
    if (tPos === -1) break;
    tailPositions.push(tPos);
    tSearch = tPos + 1;
  }
  if (tailPositions.length === 0) return null;

  let best: { start: number; end: number; diff: number } | null = null;
  let hSearch = 0;
  while (hSearch <= plain.length - head.length) {
    const hPos = plain.indexOf(head, hSearch);
    if (hPos === -1) break;
    for (const tPos of tailPositions) {
      const endPos = tPos + tail.length - 1;
      if (endPos < hPos) continue;
      const span = endPos - hPos + 1;
      if (span < minSpan || span > maxSpan) continue;
      const diff = Math.abs(span - expectedLen);
      if (!best || diff < best.diff) {
        best = { start: hPos, end: endPos, diff };
      }
    }
    hSearch = hPos + 1;
  }
  return best ? { start: best.start, end: best.end } : null;
}

function countUnescapedBraceBalance(segment: string): number {
  let depth = 0;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (ch === "\\" && i + 1 < segment.length) {
      i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
  }
  return depth;
}

function lineNumberAtOffset(spans: LineSpan[], offset: number): number {
  let low = 0;
  let high = spans.length - 1;
  let ans = 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (spans[mid].from <= offset) {
      ans = spans[mid].lineNumber;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return ans;
}

/**
 * Locate user-selected plain PDF text back to exact character offsets and line bounds
 * inside a LaTeX source file (supporting formatting commands, inline math/citations,
 * hyphenated wrapped words, CJK prose, and cross-paragraph selections).
 */
export function locatePdfTextInLatex(
  fileContent: string,
  selectedPdfText: string,
  opts?: {
    file?: string;
    windowStartLine?: number;
    windowEndLine?: number;
  },
): PdfTextLatexMatch | null {
  const normQuery = normalizePdfSearchText(selectedPdfText);
  if (normQuery.length < 2) return null;

  const spans = splitLineSpans(fileContent);
  if (spans.length === 0) return null;

  let winFrom = 0;
  let winTo = fileContent.length;
  if (
    typeof opts?.windowStartLine === "number" &&
    typeof opts?.windowEndLine === "number"
  ) {
    const startIdx = Math.max(0, Math.min(spans.length - 1, opts.windowStartLine - 3));
    const endIdx = Math.max(startIdx, Math.min(spans.length - 1, opts.windowEndLine + 1));
    winFrom = spans[startIdx].from;
    winTo = spans[endIdx].to;
  }

  const slice = fileContent.slice(winFrom, winTo);
  const { plain, offsets } = buildLatexProjection(slice, winFrom);
  if (plain.length < 2) return null;

  let matchStart = -1;
  let matchEnd = -1;

  // Pass 1: exact normalized substring match
  const exactIdx = plain.indexOf(normQuery);
  if (exactIdx !== -1) {
    matchStart = exactIdx;
    matchEnd = exactIdx + normQuery.length - 1;
  }

  // Pass 2: head + tail anchor match (resilient to \cite, \ref, math symbols)
  if (matchStart === -1 && normQuery.length >= 12) {
    const lens = [
      Math.min(20, Math.max(6, Math.floor(normQuery.length * 0.3))),
      Math.min(10, Math.max(5, Math.floor(normQuery.length * 0.2))),
    ];
    for (const aLen of lens) {
      const span = findAnchorSpan(
        plain,
        normQuery.slice(0, aLen),
        normQuery.slice(normQuery.length - aLen),
        normQuery.length,
      );
      if (span) {
        matchStart = span.start;
        matchEnd = span.end;
        break;
      }
    }
  }

  // Pass 3: trimmed inner head/tail fallback when selection edges hit rendered brackets/glyphs
  if (matchStart === -1 && normQuery.length >= 16) {
    const trim = Math.min(4, Math.floor(normQuery.length * 0.15));
    const inner = normQuery.slice(trim, normQuery.length - trim);
    if (inner.length >= 8) {
      const aLen = Math.min(12, Math.max(4, Math.floor(inner.length * 0.35)));
      const span = findAnchorSpan(
        plain,
        inner.slice(0, aLen),
        inner.slice(inner.length - aLen),
        inner.length,
      );
      if (span) {
        matchStart = span.start;
        matchEnd = span.end;
      }
    }
  }

  if (matchStart === -1 || matchEnd < matchStart) return null;

  let fromOffset = offsets[matchStart];
  let toOffset = offsets[matchEnd] + 1;

  // Trailing punctuation captured in PDF selection
  const trimmedSel = selectedPdfText.trimEnd();
  if (trimmedSel.length > 0 && toOffset < fileContent.length) {
    const lastCh = trimmedSel[trimmedSel.length - 1];
    if (/[.,;:?!)\]）。，；：？！）]/.test(lastCh) && fileContent[toOffset] === lastCh) {
      toOffset += 1;
    }
  }

  // Tightly wrapped inline formatting/math delimiters (e.g. \emph{text} or $math$)
  for (let pass = 0; pass < 3; pass++) {
    let expanded = false;
    if (
      fromOffset > 0 &&
      toOffset < fileContent.length &&
      fileContent[fromOffset - 1] === "$" &&
      fileContent[fromOffset - 2] !== "$" &&
      fileContent[toOffset] === "$"
    ) {
      fromOffset -= 1;
      toOffset += 1;
      expanded = true;
    } else if (
      fromOffset > 0 &&
      toOffset < fileContent.length &&
      fileContent[fromOffset - 1] === "{" &&
      fileContent[toOffset] === "}"
    ) {
      const prefixBeforeBrace = fileContent.slice(Math.max(0, fromOffset - 32), fromOffset - 1);
      const m = prefixBeforeBrace.match(INLINE_STYLE_PREFIX_RE);
      if (m) {
        fromOffset = fromOffset - 1 - m[0].length;
        toOffset += 1;
        expanded = true;
      }
    }
    if (!expanded) break;
  }

  // Reconcile unbalanced braces caused by starting/ending mid-command (e.g. "System \textbf{Arch}")
  for (let guard = 0; guard < 3; guard++) {
    const balance = countUnescapedBraceBalance(fileContent.slice(fromOffset, toOffset));
    if (balance > 0 && toOffset < fileContent.length && fileContent[toOffset] === "}") {
      toOffset += 1;
      continue;
    }
    if (balance < 0 && fromOffset > 0 && fileContent[fromOffset - 1] === "{") {
      const prefixBeforeBrace = fileContent.slice(Math.max(0, fromOffset - 32), fromOffset - 1);
      const m = prefixBeforeBrace.match(INLINE_STYLE_PREFIX_RE);
      if (m) {
        fromOffset = fromOffset - 1 - m[0].length;
        continue;
      }
    }
    break;
  }

  const startLine = lineNumberAtOffset(spans, fromOffset);
  const endLine = lineNumberAtOffset(spans, Math.max(fromOffset, toOffset - 1));

  return {
    file: opts?.file || "main.tex",
    startLine,
    endLine,
    fromOffset,
    toOffset,
    exactMatch: true,
  };
}

// ---------------------------------------------------------------------------
// Visible-word extraction (used to align LaTeX source with PDF text content)
// ---------------------------------------------------------------------------

const MATH_ENV_SKIP = new Set([
  ...EQUATION_ENVS,
  "math",
  "split",
  "cases",
  "array",
  "matrix",
  "pmatrix",
  "bmatrix",
  "vmatrix",
  "Vmatrix",
  "smallmatrix",
  "aligned",
  "gathered",
  "tikzpicture",
  ...VERBATIM_ENVS,
]);

const THEOREM_LIKE_ENV_RE =
  /^(?:theorem|lemma|proposition|corollary|remark|definition|assumption|claim|conjecture|example|proof|observation|fact|property|problem|principle|insight|note)\*?$/i;

/** Commands whose (optional and first mandatory) argument is not typeset as running text. */
const DROP_FIRST_ARG_COMMANDS = new Set([
  ...NON_VISIBLE_ARG_COMMANDS,
  "footnote",
  "footnotetext",
  "footnotemark",
  "thanks",
  "marginpar",
  "url",
  "path",
  "email",
  "verb",
  "phantom",
  "hphantom",
  "vphantom",
  "color",
  "pagecolor",
  "definecolor",
  "setlength",
  "addtolength",
  "setcounter",
  "addtocounter",
  "tcbset",
  "newcommand",
  "renewcommand",
  "providecommand",
  "DeclareMathOperator",
  "caption",
  "captionof",
  "cmidrule",
  "rule",
  "textcolor",
  "colorbox",
  "href",
  "hyperref",
  "mathbb",
  "mathcal",
  "mathbf",
  "mathrm",
  "boldsymbol",
  "mbox",
]);

/**
 * Lowercased visible words. Latin words need at least 3 letters; every CJK
 * character is its own token. Ligatures and combining accents are folded.
 */
export function tokenizeVisibleWords(text: string): string[] {
  if (!text) return [];
  const folded = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
  const out: string[] = [];
  const re = /[a-z]+|[㐀-鿿]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(folded)) !== null) {
    const w = m[0];
    if (w.charCodeAt(0) >= 0x3400 || w.length >= 3) out.push(w);
  }
  return out;
}

/**
 * Convert a LaTeX source slice to the words a reader sees in the PDF body:
 * math, citations, references, labels, footnotes, captions, comments and
 * environment options are dropped; formatting commands keep their argument.
 */
export function extractLatexVisibleWords(slice: string): string[] {
  let text = "";
  const n = slice.length;
  const skipOptAndGroup = (from: number): number => {
    let cursor = from;
    const opt = readBalancedGroup(slice, cursor, "[", "]");
    if (opt) cursor = opt.nextIdx;
    const grp = readBalancedGroup(slice, cursor, "{", "}");
    if (grp) cursor = grp.nextIdx;
    return cursor;
  };

  for (let i = 0; i < n; i++) {
    const ch = slice[i];

    if (ch === "%") {
      while (i + 1 < n && slice[i + 1] !== "\n") i++;
      continue;
    }

    if (ch === "$") {
      const dbl = slice[i + 1] === "$";
      const close = slice.indexOf(dbl ? "$$" : "$", i + (dbl ? 2 : 1));
      if (close === -1) break;
      i = close + (dbl ? 1 : 0);
      text += " ";
      continue;
    }

    if (ch === "~") {
      text += " ";
      continue;
    }

    if (ch !== "\\") {
      text += ch;
      continue;
    }

    const next = slice[i + 1];
    if (!next) break;

    if (next === "[" || next === "(") {
      const close = slice.indexOf(next === "[" ? "\\]" : "\\)", i + 2);
      if (close === -1) break;
      i = close + 1;
      text += " ";
      continue;
    }
    if (!/[a-zA-Z@]/.test(next)) {
      // \\ \, \; \% \& \_ \' \" ... carry no word characters
      if (next === "\\") {
        const opt = readBalancedGroup(slice, i + 2, "[", "]");
        if (opt) {
          i = opt.nextIdx - 1;
          text += " ";
          continue;
        }
        text += " ";
      } else if (!ACCENT_CHARS.has(next)) {
        text += " ";
      }
      i += 1;
      continue;
    }

    let k = i + 1;
    while (k < n && /[a-zA-Z@]/.test(slice[k])) k++;
    const cmd = slice.slice(i + 1, k);
    if (slice[k] === "*") k++;

    if (cmd === "begin" || cmd === "end") {
      const env = readBalancedGroup(slice, k, "{", "}");
      if (!env) {
        i = k - 1;
        continue;
      }
      const envName = env.content.trim();
      let cursor = env.nextIdx;
      if (cmd === "begin" && MATH_ENV_SKIP.has(envName)) {
        const closeTag = `\\end{${envName}}`;
        const close = slice.indexOf(closeTag, cursor);
        cursor = close === -1 ? n : close + closeTag.length;
        i = cursor - 1;
        text += " ";
        continue;
      }
      if (cmd === "begin") {
        const keepTitle = THEOREM_LIKE_ENV_RE.test(envName);
        const opt = readBalancedGroup(slice, cursor, "[", "]");
        if (opt) {
          cursor = opt.nextIdx;
          if (keepTitle) text += ` ${opt.content} `;
        }
        if (!keepTitle) {
          const extra = readBalancedGroup(slice, cursor, "{", "}");
          if (extra) cursor = extra.nextIdx;
        }
      }
      text += " ";
      i = cursor - 1;
      continue;
    }

    if (cmd === "item") {
      const opt = readBalancedGroup(slice, k, "[", "]");
      text += " ";
      if (opt) {
        text += ` ${opt.content} `;
        k = opt.nextIdx;
      }
      i = k - 1;
      continue;
    }

    if (HEADING_RE.test(`\\${cmd}`) || SECTION_OR_CAPTION_COMMANDS.has(cmd)) {
      if (cmd === "caption") {
        i = skipOptAndGroup(k) - 1;
        text += " ";
        continue;
      }
      const opt = readBalancedGroup(slice, k, "[", "]");
      i = (opt ? opt.nextIdx : k) - 1;
      text += " ";
      continue;
    }

    if (DROP_FIRST_ARG_COMMANDS.has(cmd)) {
      let cursor = skipOptAndGroup(k);
      if (cmd === "href" || cmd === "textcolor" || cmd === "colorbox") {
        // keep the second argument, which is the visible text
        cursor = k;
        const opt = readBalancedGroup(slice, cursor, "[", "]");
        if (opt) cursor = opt.nextIdx;
        const first = readBalancedGroup(slice, cursor, "{", "}");
        if (first) cursor = first.nextIdx;
      }
      i = cursor - 1;
      text += " ";
      continue;
    }

    // Unknown or formatting command: drop the name, keep following text.
    i = k - 1;
    text += " ";
  }

  return tokenizeVisibleWords(text);
}
