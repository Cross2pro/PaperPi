declare module "svg-to-pdfkit" {
  import type PDFKit from "pdfkit";

  export interface SVGtoPDFOptions {
    width?: number;
    height?: number;
    preserveAspectRatio?: string;
    useCSS?: boolean;
    fontCallback?: (
      family: string,
      bold: boolean,
      italic: boolean,
      fontOptions: Record<string, unknown>,
    ) => string;
    imageCallback?: (link: string) => unknown;
    colorCallback?: (
      color: unknown,
      raw: string,
    ) => unknown;
    warningCallback?: (text: string) => void;
    assumePt?: boolean;
    precision?: number;
  }

  export default function SVGtoPDF(
    doc: PDFKit.PDFDocument,
    svg: string | SVGElement,
    x?: number,
    y?: number,
    options?: SVGtoPDFOptions,
  ): void;
}
