import PDFDocument from "pdfkit";
import SVGtoPDF from "svg-to-pdfkit";

export interface SvgLayerInfo {
  id: string;
  tag: string;
  label: string;
}

export function parseSvgDimensions(svg: string): {
  widthPt: number;
  heightPt: number;
} {
  const vbMatch = svg.match(
    /viewBox\s*=\s*["']\s*[-0-9.]+\s+[-0-9.]+\s+([0-9.]+)\s+([0-9.]+)\s*["']/i,
  );
  if (vbMatch) {
    const w = Number(vbMatch[1]);
    const h = Number(vbMatch[2]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { widthPt: w, heightPt: h };
    }
  }
  const wMatch = svg.match(/\bwidth\s*=\s*["']([0-9.]+)/i);
  const hMatch = svg.match(/\bheight\s*=\s*["']([0-9.]+)/i);
  const widthPt = wMatch ? Number(wMatch[1]) || 720 : 720;
  const heightPt = hMatch ? Number(hMatch[1]) || 400 : 400;
  return { widthPt, heightPt };
}

/**
 * Render pure-vector SVG string into PDF bytes without rasterization.
 */
export async function svgToVectorPdf(svgString: string): Promise<{
  pdfBytes: Uint8Array;
  widthPt: number;
  heightPt: number;
}> {
  const { widthPt, heightPt } = parseSvgDimensions(svgString);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: [widthPt, heightPt],
        margin: 0,
        compress: true,
      });
      const chunks: Buffer[] = [];
      doc.on("data", (c: Buffer) => chunks.push(c));
      doc.on("end", () => {
        resolve({
          pdfBytes: new Uint8Array(Buffer.concat(chunks)),
          widthPt,
          heightPt,
        });
      });
      doc.on("error", reject);

      SVGtoPDF(doc, svgString, 0, 0, {
        width: widthPt,
        height: heightPt,
        preserveAspectRatio: "xMidYMid meet",
        assumePt: true,
      });
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

export function extractSvgLayers(svgString: string): SvgLayerInfo[] {
  const layers: SvgLayerInfo[] = [];
  const seen = new Set<string>();
  const re = /<(g|rect|circle|ellipse|path|polygon|line|text)\b([^>]*?)\bid\s*=\s*["']([^"']+)["']([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(svgString)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = `${m[2]} ${m[4]}`;
    const id = m[3];
    if (seen.has(id)) continue;
    seen.add(id);
    const lblMatch = attrs.match(/data-label\s*=\s*["']([^"']+)["']/i);
    layers.push({
      id,
      tag,
      label: lblMatch ? lblMatch[1] : id,
    });
  }
  return layers;
}

/**
 * Surgically replace an XML element matching `id="<targetId>"` while keeping surrounding SVG untouched.
 */
export function replaceSvgElementById(
  svgString: string,
  targetId: string,
  replacementMarkup: string,
): { updated: string; replaced: boolean } {
  const escapedId = targetId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const openRe = new RegExp(
    `<([a-zA-Z0-9:-]+)\\b[^>]*\\bid\\s*=\\s*["']${escapedId}["'][^>]*>`,
  );
  const openMatch = openRe.exec(svgString);
  if (!openMatch) {
    return { updated: svgString, replaced: false };
  }

  const tagName = openMatch[1];
  const startIdx = openMatch.index;
  const tagHeader = openMatch[0];

  // Self-closing element e.g. <rect id="..." />
  if (tagHeader.endsWith("/>")) {
    const endIdx = startIdx + tagHeader.length;
    return {
      updated:
        svgString.slice(0, startIdx) +
        replacementMarkup.trim() +
        svgString.slice(endIdx),
      replaced: true,
    };
  }

  // Walk balanced opening/closing tags for `tagName`
  const tokenRe = new RegExp(`<(\\/?)${tagName}\\b([^>]*)>`, "g");
  tokenRe.lastIndex = startIdx + tagHeader.length;
  let depth = 1;
  let endIdx = -1;
  let tok: RegExpExecArray | null;

  while ((tok = tokenRe.exec(svgString)) !== null) {
    const isClose = tok[1] === "/";
    const selfClosing = tok[0].endsWith("/>");
    if (isClose) {
      depth--;
      if (depth === 0) {
        endIdx = tok.index + tok[0].length;
        break;
      }
    } else if (!selfClosing) {
      depth++;
    }
  }

  if (endIdx === -1) {
    return { updated: svgString, replaced: false };
  }

  return {
    updated:
      svgString.slice(0, startIdx) +
      replacementMarkup.trim() +
      svgString.slice(endIdx),
    replaced: true,
  };
}
