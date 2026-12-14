import fs from "node:fs";
import fsp from "node:fs/promises";
import { Readable } from "node:stream";

export type NormalizedPathnameResult =
  | { ok: true; pathname: string; canonicalUrlPath: string }
  | { ok: false; reason: string };

const SAFE_PCHAR_DECODE_RE = /%(?:21|24|26|27|28|29|2A|2B|2C|3A|3B|3D|40)/gi;
const ENCODED_SLASH_OR_NULL_RE = /%(?:2f|5c|00)/i;
const ASCII_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function encodeCanonicalPathSegment(segment: string): string {
  return encodeURIComponent(segment).replace(SAFE_PCHAR_DECODE_RE, (m) =>
    decodeURIComponent(m),
  );
}

/**
 * Decode and normalize a URL pathname while rejecting malformed encodings,
 * backslashes, control chars, encoded slashes/NUL bytes, and `.` / `..` segments.
 * Returns both the decoded normalized `pathname` for routing/ACL checks and a
 * safely re-encoded `canonicalUrlPath` for upstream HTTP forwarding.
 */
export function normalizeRequestPathname(
  rawPathname: string,
): NormalizedPathnameResult {
  const pathOnly = String(rawPathname ?? "").split("?")[0];
  if (!pathOnly || pathOnly === "/") {
    return { ok: true, pathname: "/", canonicalUrlPath: "/" };
  }

  if (
    pathOnly.includes("\\") ||
    ASCII_CONTROL_CHAR_RE.test(pathOnly) ||
    ENCODED_SLASH_OR_NULL_RE.test(pathOnly)
  ) {
    return {
      ok: false,
      reason: "Invalid characters or encoded path separators in request path.",
    };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathOnly);
  } catch {
    return {
      ok: false,
      reason: "Malformed percent-encoding in request path.",
    };
  }

  if (decoded.includes("\\") || ASCII_CONTROL_CHAR_RE.test(decoded)) {
    return {
      ok: false,
      reason: "Invalid control or backslash characters in request path.",
    };
  }

  const rawSegments = decoded.split("/");
  const cleanSegments: string[] = [];
  for (const seg of rawSegments) {
    if (!seg) continue;
    if (seg === "." || seg === "..") {
      return {
        ok: false,
        reason: "Relative dot segments are not allowed in request path.",
      };
    }
    cleanSegments.push(seg);
  }

  if (cleanSegments.length === 0) {
    return { ok: true, pathname: "/", canonicalUrlPath: "/" };
  }

  return {
    ok: true,
    pathname: `/${cleanSegments.join("/")}`,
    canonicalUrlPath: `/${cleanSegments.map(encodeCanonicalPathSegment).join("/")}`,
  };
}

export interface ServeFileOptions {
  request?: Request;
  contentType: string;
  cacheControl?: string;
  extraHeaders?: Record<string, string>;
}

export function createFileEtag(size: number, mtimeMs: number): string {
  return `W/"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
}

export function matchesIfNoneMatch(
  header: string | null | undefined,
  etag: string,
): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const normalize = (tag: string) => tag.trim().replace(/^W\//, "");
  const target = normalize(etag);
  return header.split(",").some((part) => normalize(part) === target);
}

function parseSingleByteRange(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | "invalid" | null {
  if (!rangeHeader.startsWith("bytes=")) return null;
  const spec = rangeHeader.slice(6).trim();
  // Only handle single range cleanly; multi-range falls back to full 200
  if (!spec || spec.includes(",")) return null;
  const dash = spec.indexOf("-");
  if (dash === -1) return "invalid";
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  if (startStr === "") {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return "invalid";
    if (totalSize === 0) return "invalid";
    return {
      start: Math.max(0, totalSize - suffix),
      end: totalSize - 1,
    };
  }

  const start = Number(startStr);
  const end = endStr === "" ? totalSize - 1 : Number(endStr);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return "invalid";
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

function toWebReadable(stream: fs.ReadStream): ReadableStream<Uint8Array> {
  return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
}

/**
 * Stream a local file with ETag/304 conditional validation, HEAD support,
 * and HTTP Range (206 Partial Content) support.
 */
export async function serveFileResponse(
  filePath: string,
  opts: ServeFileOptions,
): Promise<Response> {
  let stat: fs.Stats;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    return new Response(JSON.stringify({ error: "File not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
  if (!stat.isFile()) {
    return new Response(JSON.stringify({ error: "Not a file" }), {
      status: 404,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  const totalSize = stat.size;
  const etag = createFileEtag(totalSize, stat.mtimeMs);
  const cacheControl = opts.cacheControl ?? "private, no-cache";
  const method = opts.request?.method?.toUpperCase() || "GET";

  const baseHeaders: Record<string, string> = {
    "Content-Type": opts.contentType,
    "Accept-Ranges": "bytes",
    ETag: etag,
    "Cache-Control": cacheControl,
    ...(opts.extraHeaders || {}),
  };

  const ifNoneMatch = opts.request?.headers.get("if-none-match");
  const rangeHeader = opts.request?.headers.get("range");
  if (!rangeHeader && matchesIfNoneMatch(ifNoneMatch, etag)) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  if (method === "HEAD") {
    return new Response(null, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Length": String(totalSize),
      },
    });
  }

  if (rangeHeader) {
    const parsed = parseSingleByteRange(rangeHeader, totalSize);
    if (parsed === "invalid") {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes */${totalSize}`,
        },
      });
    }
    if (parsed) {
      const { start, end } = parsed;
      const chunkLen = end - start + 1;
      const stream = fs.createReadStream(filePath, { start, end });
      return new Response(toWebReadable(stream), {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${start}-${end}/${totalSize}`,
          "Content-Length": String(chunkLen),
        },
      });
    }
  }

  const stream = fs.createReadStream(filePath);
  return new Response(toWebReadable(stream), {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(totalSize),
    },
  });
}
