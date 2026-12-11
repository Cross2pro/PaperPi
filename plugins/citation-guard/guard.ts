export interface RewriteSafetyReport {
  ok: boolean;
  originalCitations: string[];
  rewrittenCitations: string[];
  missingCitations: string[];
  addedCitations: string[];
  originalRefs: string[];
  missingRefs: string[];
  originalLabels: string[];
  missingLabels: string[];
  originalEquationsCount: number;
  rewrittenEquationsCount: number;
  equationsPreserved: boolean;
  summary: string;
}

export interface WorkspaceCitationAudit {
  ok: boolean;
  citedKeys: string[];
  bibKeys: string[];
  missingInBib: Array<{ key: string; file: string; line: number }>;
  unusedInBib: string[];
}

function extractCommandKeys(text: string, regex: RegExp): string[] {
  const keys = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const raw = m[1];
    for (const part of raw.split(",")) {
      const k = part.trim();
      if (k) keys.add(k);
    }
  }
  return [...keys].sort();
}

export function extractCitations(text: string): string[] {
  return extractCommandKeys(
    text,
    /\\cite[a-zA-Z*]*\s*(?:\[[^\]]*\]\s*)*\{([^}]+)\}/g,
  );
}

export function extractRefs(text: string): string[] {
  return extractCommandKeys(
    text,
    /\\(?:eq|auto|c|C|name|page)?ref\*?\s*\{([^}]+)\}/g,
  );
}

export function extractLabels(text: string): string[] {
  return extractCommandKeys(text, /\\label\s*\{([^}]+)\}/g);
}

export function countMathExpressions(text: string): number {
  const masked = text
    .replace(/\$\$[\s\S]*?\$\$/g, " __MATH__ ")
    .replace(/\\\[[\s\S]*?\\\]/g, " __MATH__ ")
    .replace(/\\\([\s\S]*?\\\)/g, " __MATH__ ")
    .replace(
      /\\begin\{(?:equation|align|gather|multline)\*?\}[\s\S]*?\\end\{(?:equation|align|gather|multline)\*?\}/g,
      " __MATH__ ",
    )
    .replace(/(?<!\\)\$[^$\n]+?\$/g, " __MATH__ ");
  const matches = masked.match(/__MATH__/g);
  return matches ? matches.length : 0;
}

export function checkRewriteSafety(
  original: string,
  rewritten: string,
): RewriteSafetyReport {
  const originalCitations = extractCitations(original);
  const rewrittenCitations = extractCitations(rewritten);
  const rewrittenCiteSet = new Set(rewrittenCitations);
  const origCiteSet = new Set(originalCitations);

  const missingCitations = originalCitations.filter((c) => !rewrittenCiteSet.has(c));
  const addedCitations = rewrittenCitations.filter((c) => !origCiteSet.has(c));

  const originalRefs = extractRefs(original);
  const rewrittenRefSet = new Set(extractRefs(rewritten));
  const missingRefs = originalRefs.filter((r) => !rewrittenRefSet.has(r));

  const originalLabels = extractLabels(original);
  const rewrittenLabelSet = new Set(extractLabels(rewritten));
  const missingLabels = originalLabels.filter((l) => !rewrittenLabelSet.has(l));

  const originalEquationsCount = countMathExpressions(original);
  const rewrittenEquationsCount = countMathExpressions(rewritten);
  const equationsPreserved = rewrittenEquationsCount >= originalEquationsCount;

  const ok =
    missingCitations.length === 0 &&
    missingRefs.length === 0 &&
    missingLabels.length === 0 &&
    equationsPreserved;

  const parts: string[] = [];
  if (missingCitations.length > 0) {
    parts.push(`Missing \\cite: ${missingCitations.join(", ")}`);
  } else if (originalCitations.length > 0) {
    parts.push(`${originalCitations.length} \\cite preserved`);
  }

  if (missingRefs.length > 0) {
    parts.push(`Missing \\ref: ${missingRefs.join(", ")}`);
  }
  if (missingLabels.length > 0) {
    parts.push(`Missing \\label: ${missingLabels.join(", ")}`);
  }

  if (!equationsPreserved) {
    parts.push(
      `Math mismatch (${rewrittenEquationsCount}/${originalEquationsCount})`,
    );
  } else if (originalEquationsCount > 0) {
    parts.push(
      `${originalEquationsCount} ${originalEquationsCount === 1 ? "equation" : "equations"} preserved`,
    );
  }

  const summary =
    parts.length > 0
      ? ok
        ? `✓ ${parts.join(" & ")}`
        : `⚠ ${parts.join(" · ")}`
      : "✓ Safe LaTeX rewrite";

  return {
    ok,
    originalCitations,
    rewrittenCitations,
    missingCitations,
    addedCitations,
    originalRefs,
    missingRefs,
    originalLabels,
    missingLabels,
    originalEquationsCount,
    rewrittenEquationsCount,
    equationsPreserved,
    summary,
  };
}

export function extractBibKeys(bibContent: string): string[] {
  const keys = new Set<string>();
  const re = /@[a-zA-Z]+\s*\{\s*([^,\s]+)\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bibContent)) !== null) {
    if (m[1]) keys.add(m[1].trim());
  }
  return [...keys].sort();
}

export function auditWorkspaceCitations(
  texFiles: Array<{ file: string; content: string }>,
  bibContent: string,
): WorkspaceCitationAudit {
  const bibKeys = extractBibKeys(bibContent);
  const bibSet = new Set(bibKeys);
  const citedSet = new Set<string>();
  const missingInBib: Array<{ key: string; file: string; line: number }> = [];
  const missingSeen = new Set<string>();

  for (const { file, content } of texFiles) {
    const lines = content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const lineText = lines[idx];
      if (lineText.trimStart().startsWith("%")) continue;
      const lineCites = extractCitations(lineText);
      for (const key of lineCites) {
        citedSet.add(key);
        if (!bibSet.has(key)) {
          const uniq = `${file}:${idx + 1}:${key}`;
          if (!missingSeen.has(uniq)) {
            missingSeen.add(uniq);
            missingInBib.push({ key, file, line: idx + 1 });
          }
        }
      }
    }
  }

  const citedKeys = [...citedSet].sort();
  const unusedInBib = bibKeys.filter((k) => !citedSet.has(k));

  return {
    ok: missingInBib.length === 0,
    citedKeys,
    bibKeys,
    missingInBib,
    unusedInBib,
  };
}
