import type { DiagnosticItem } from "../../sdk/index.ts";

/**
 * Parse raw LaTeX / Tectonic console output + `.log` into structured diagnostics.
 */
export function parseLatexLog(rawLog: string, defaultFile = "main.tex"): DiagnosticItem[] {
  const diagnostics: DiagnosticItem[] = [];
  const seen = new Set<string>();
  const lines = rawLog.split(/\r?\n/);

  let currentFile = defaultFile;
  const fileStack: string[] = [defaultFile];

  const pushUnique = (item: DiagnosticItem) => {
    const key = `${item.severity}:${item.file}:${item.line}:${item.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push(item);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Track TeX open-file stack markers like (./sections/01-intro.tex
    const openMatch = line.match(/\(\.?\/?([^\s()]+?\.(?:tex|sty|cls|bib))/);
    if (openMatch) {
      currentFile = openMatch[1];
      fileStack.push(currentFile);
    }
    if (line.includes(")") && fileStack.length > 1) {
      const opens = (line.match(/\(/g) || []).length;
      const closes = (line.match(/\)/g) || []).length;
      for (let c = 0; c < closes - opens && fileStack.length > 1; c++) {
        fileStack.pop();
      }
      currentFile = fileStack[fileStack.length - 1] || defaultFile;
    }

    // Tectonic CLI error lines: `error: ...` or `error: file.tex:12: message`
    const tectonicColonErr = line.match(/^error:\s*([^:\s]+\.tex):(\d+):\s*(.+)$/i);
    if (tectonicColonErr) {
      pushUnique({
        severity: "error",
        file: tectonicColonErr[1],
        line: Number(tectonicColonErr[2]) || 1,
        message: tectonicColonErr[3].trim(),
      });
      continue;
    }

    const tectonicGenericErr = line.match(/^error:\s*(.+)$/i);
    if (tectonicGenericErr) {
      const msg = tectonicGenericErr[1].trim();
      const pkgMatch = msg.match(/File [`']([^'`]+\.sty)[`'] not found/i);
      pushUnique({
        severity: "error",
        file: currentFile,
        line: 1,
        message: msg,
        missingPackage: pkgMatch?.[1],
      });
      continue;
    }

    // Classic TeX `! ...` errors followed by `l.<num>`
    if (line.startsWith("! ")) {
      const msg = line.slice(2).trim();
      const pkgMatch = msg.match(/File [`']([^'`]+)[`'] not found/i);
      let lineNum = 1;
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
        const lMatch = lines[j].match(/^l\.(\d+)\b/);
        if (lMatch) {
          lineNum = Number(lMatch[1]) || 1;
          break;
        }
      }
      pushUnique({
        severity: "error",
        file: currentFile,
        line: lineNum,
        message: msg,
        missingPackage: pkgMatch?.[1],
      });
      continue;
    }

    // Undefined citation / reference warnings
    const warnMatch = line.match(
      /^(?:LaTeX|Package \S+)\s+Warning:\s*(.+?)(?:\s+on input line\s+(\d+))?\.?\s*$/i,
    );
    if (warnMatch) {
      const msg = warnMatch[1].trim();
      const lineNum = Number(warnMatch[2]) || 1;
      if (
        /undefined|multiply defined|citation|reference/i.test(msg)
      ) {
        pushUnique({
          severity: "warning",
          file: currentFile,
          line: lineNum,
          message: msg,
        });
      }
    }
  }

  return diagnostics;
}
