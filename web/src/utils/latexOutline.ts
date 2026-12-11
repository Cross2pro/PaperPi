export type OutlineItemKind =
  | "part"
  | "chapter"
  | "abstract"
  | "section"
  | "subsection"
  | "subsubsection"
  | "paragraph"
  | "appendix"
  | "input";

export interface SingleFileOutlineItem {
  kind: OutlineItemKind;
  level: 0 | 1 | 2 | 3 | 4;
  title: string;
  rawTitle: string;
  file: string;
  line: number;
  label?: string;
  targetFile?: string;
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

export function cleanLatexHeadingTitle(raw: string): string {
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
  s = s
    .replace(/\\&/g, "&")
    .replace(/\\%/g, "%")
    .replace(/\\_/g, "_")
    .replace(/~/g, " ")
    .replace(/\\\\/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s;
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

const HEADING_RE =
  /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?/;
const INPUT_RE = /\\(input|include)\b/;

export function parseLatexFileOutline(
  content: string,
  file = "main.tex",
  opts?: { includeInputs?: boolean; includeParagraphs?: boolean },
): SingleFileOutlineItem[] {
  const includeInputs = opts?.includeInputs ?? false;
  const includeParagraphs = opts?.includeParagraphs ?? true;
  const lines = content.split(/\r?\n/);
  const items: SingleFileOutlineItem[] = [];
  let inCommentBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (/\\begin\{comment\}/.test(trimmed)) {
      inCommentBlock = true;
      continue;
    }
    if (/\\end\{comment\}/.test(trimmed)) {
      inCommentBlock = false;
      continue;
    }
    if (inCommentBlock) continue;

    const clean = stripLineComment(rawLine);
    if (!clean.trim()) continue;

    if (/\\begin\{abstract\}/.test(clean)) {
      items.push({
        kind: "abstract",
        level: 1,
        title: "Abstract",
        rawTitle: "Abstract",
        file,
        line: i + 1,
      });
    }

    if (/(?:^|\s)\\appendix\b/.test(clean)) {
      items.push({
        kind: "appendix",
        level: 1,
        title: "Appendix",
        rawTitle: "\\appendix",
        file,
        line: i + 1,
      });
    }

    let searchFrom = 0;
    while (searchFrom < clean.length) {
      const slice = clean.slice(searchFrom);
      const m = HEADING_RE.exec(slice);
      if (!m) break;

      const kind = m[1] as OutlineItemKind;
      let cursor = searchFrom + m.index + m[0].length;

      // Optional short title [Short Title]
      while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++;
      let optShort: string | undefined;
      if (clean[cursor] === "[") {
        const opt = readBalancedGroup(clean, cursor, "[", "]");
        if (opt) {
          optShort = opt.content;
          cursor = opt.nextIdx;
        }
      }

      // Main braced argument {Title} (may span to same line)
      const arg = readBalancedGroup(clean, cursor, "{", "}");
      if (!arg) {
        searchFrom = cursor + 1;
        continue;
      }
      cursor = arg.nextIdx;

      if (kind === "paragraph" && !includeParagraphs) {
        searchFrom = cursor;
        continue;
      }

      const rawTitle = arg.content;
      const title =
        cleanLatexHeadingTitle(rawTitle) ||
        (optShort ? cleanLatexHeadingTitle(optShort) : kind);

      let label: string | undefined;
      const restOfLine = clean.slice(cursor);
      const nextLine = lines[i + 1] ? stripLineComment(lines[i + 1]) : "";
      const lblMatch =
        restOfLine.match(/^\s*\\label\{([^}]+)\}/) ||
        nextLine.match(/^\s*\\label\{([^}]+)\}/);
      if (lblMatch) label = lblMatch[1].trim();

      const levelMap: Record<string, 0 | 1 | 2 | 3 | 4> = {
        part: 0,
        chapter: 1,
        section: 1,
        subsection: 2,
        subsubsection: 3,
        paragraph: 4,
      };

      items.push({
        kind,
        level: levelMap[kind] ?? 1,
        title,
        rawTitle,
        file,
        line: i + 1,
        label,
      });

      searchFrom = cursor;
    }

    if (includeInputs) {
      const im = INPUT_RE.exec(clean);
      if (im) {
        const arg = readBalancedGroup(
          clean,
          im.index + im[0].length,
          "{",
          "}",
        );
        if (arg) {
          const target = arg.content.trim();
          const targetFile = target.endsWith(".tex") ? target : `${target}.tex`;
          items.push({
            kind: "input",
            level: 1,
            title: `↳ ${targetFile}`,
            rawTitle: target,
            file,
            line: i + 1,
            targetFile,
          });
        }
      }
    }
  }

  return items;
}
