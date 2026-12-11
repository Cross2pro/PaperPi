export interface CjkTextStats {
  cjkChars: number;
  latinWords: number;
  totalWordsEstimate: number;
  mathExpressions: number;
  citations: number;
  lines: number;
}

export interface TypographyIssue {
  file: string;
  line: number;
  severity: "warning";
  kind: "halfwidth-near-cjk" | "fullwidth-in-math-or-cite";
  message: string;
  snippet: string;
}

export interface TypographyAuditReport {
  ok: boolean;
  issueCount: number;
  issues: TypographyIssue[];
}

const MATH_BLOCK_RE =
  /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\\begin\{(?:equation|align|gather|multline|eqnarray)\*?\}[\s\S]*?\\end\{(?:equation|align|gather|multline|eqnarray)\*?\}|(?<!\\)\$[^$\n]+?\$/g;

const CITE_RE = /\\cite[a-zA-Z*]*\s*(?:\[[^\]]*\]\s*)*\{([^}]+)\}/g;

const NON_PROSE_COMMANDS_RE =
  /\\(?:documentclass|usepackage|begin|end|cite[a-zA-Z*]*|(?:eq|auto|c|C|name|page)?ref\*?|label|input|include|bibliography|bibliographystyle|includegraphics|pagestyle|thispagestyle|url)\s*(?:\[[^\]]*\]\s*)*\{[^}]*\}/g;

export function analyzeCjkLatexStats(tex: string): CjkTextStats {
  const lines = tex.length === 0 ? 0 : tex.split(/\r?\n/).length;
  const noComments = tex.replace(/(?<!\\)%.*$/gm, "");

  const mathMatches = noComments.match(MATH_BLOCK_RE);
  const mathExpressions = mathMatches ? mathMatches.length : 0;

  let citations = 0;
  let citeMatch: RegExpExecArray | null;
  const citeScan = new RegExp(CITE_RE.source, "g");
  while ((citeMatch = citeScan.exec(noComments)) !== null) {
    const keys = citeMatch[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    citations += keys.length;
  }

  const prose = noComments
    .replace(MATH_BLOCK_RE, " ")
    .replace(NON_PROSE_COMMANDS_RE, " ")
    .replace(/\\href\s*\{[^}]*\}/g, " ")
    .replace(/\\[a-zA-Z@]+\*?(?:\s*\[[^\]]*\])*/g, " ")
    .replace(/[{}]/g, " ");

  const cjkMatches = prose.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g);
  const latinMatches = prose.match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g);

  const cjkChars = cjkMatches ? cjkMatches.length : 0;
  const latinWords = latinMatches ? latinMatches.length : 0;

  return {
    cjkChars,
    latinWords,
    totalWordsEstimate: cjkChars + latinWords,
    mathExpressions,
    citations,
    lines,
  };
}

const FULLWIDTH_PUNCT_RE = /[，。；：！？（）【】、]/;
const HALFWIDTH_BEFORE_OR_AFTER_CJK_RE =
  /[\u4e00-\u9fff\u3400-\u4dbf][,;:!?()]|[,;:!?()][\u4e00-\u9fff\u3400-\u4dbf]|[\u4e00-\u9fff\u3400-\u4dbf]\.(?!\.)/;

export function auditZhLatexTypography(
  file: string,
  tex: string,
): TypographyAuditReport {
  const issues: TypographyIssue[] = [];
  const rawLines = tex.split(/\r?\n/);

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    if (/^\s*%/.test(rawLine)) continue;
    const cleanLine = rawLine.replace(/(?<!\\)%.*$/, "");
    if (!cleanLine.trim()) continue;

    let flaggedSyntax = false;
    const inlineMathScan = /(?<!\\)\$[^$\n]+?\$|\\\([^)]*?\\\)/g;
    let m: RegExpExecArray | null;
    while ((m = inlineMathScan.exec(cleanLine)) !== null) {
      if (FULLWIDTH_PUNCT_RE.test(m[0])) {
        issues.push({
          file,
          line: i + 1,
          severity: "warning",
          kind: "fullwidth-in-math-or-cite",
          message: "数学公式或引用命令中混入了全角中文标点",
          snippet: m[0].trim(),
        });
        flaggedSyntax = true;
        break;
      }
    }

    if (!flaggedSyntax) {
      const cmdScan =
        /\\(?:cite[a-zA-Z*]*|(?:eq|auto|c|C|name|page)?ref\*?|label)\s*(?:\[[^\]]*\]\s*)*\{[^}]*\}/g;
      while ((m = cmdScan.exec(cleanLine)) !== null) {
        if (FULLWIDTH_PUNCT_RE.test(m[0])) {
          issues.push({
            file,
            line: i + 1,
            severity: "warning",
            kind: "fullwidth-in-math-or-cite",
            message: "数学公式或引用命令中混入了全角中文标点",
            snippet: m[0].trim(),
          });
          break;
        }
      }
    }

    const proseLine = cleanLine
      .replace(/(?<!\\)\$[^$\n]+?\$/g, " ")
      .replace(/\\\([^)]*?\\\)/g, " ")
      .replace(/\\\[[^\]]*?\\\]/g, " ")
      .replace(NON_PROSE_COMMANDS_RE, " ")
      .replace(/\\href\s*\{[^}]*\}/g, " ")
      .replace(/\\[a-zA-Z@]+\*?(?:\s*\[[^\]]*\])*/g, " ")
      .replace(/[{}]/g, "");

    if (HALFWIDTH_BEFORE_OR_AFTER_CJK_RE.test(proseLine)) {
      issues.push({
        file,
        line: i + 1,
        severity: "warning",
        kind: "halfwidth-near-cjk",
        message: "中文字符旁混用了半角标点，建议改用全角中文标点",
        snippet: rawLine.trim().slice(0, 120),
      });
    }
  }

  return {
    ok: issues.length === 0,
    issueCount: issues.length,
    issues,
  };
}
