import {
  extractPageReadingLines,
  type RawPdfTextItem,
} from "../../web/src/utils/pdfTextLayout.ts";
import type { PdfTextPage } from "./text-align.ts";

/**
 * Read the text layer of every page of a PDF (Node, no canvas) and return line
 * fragments in reading order, in the same top-left point space as SyncTeX rects.
 */
export async function extractPdfTextPages(
  pdfBytes: Uint8Array,
): Promise<PdfTextPage[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(pdfBytes),
    verbosity: 0,
    useSystemFonts: false,
    disableFontFace: true,
  });
  const doc = await task.promise;
  const pages: PdfTextPage[] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items = content.items.filter(
        (it): it is (typeof content.items)[number] & RawPdfTextItem =>
          "str" in it,
      ) as RawPdfTextItem[];
      const { lines } = extractPageReadingLines(
        items,
        p,
        vp.width,
        vp.height,
        vp.transform,
      );
      pages.push({
        page: p,
        widthPt: vp.width,
        heightPt: vp.height,
        lines: lines.map((l) => ({
          page: p,
          col: l.column,
          x: l.x,
          y: l.y,
          right: l.right,
          bottom: l.bottom,
          fontSize: l.fontSize,
          baselineY: l.baselineY,
          text: l.text,
        })),
      });
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return pages;
}
