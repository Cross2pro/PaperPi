import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { MiddlewareHandler } from "hono";
import { createFileEtag, matchesIfNoneMatch } from "../sdk/http-file.ts";

const brotliCompressAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);

const MIN_COMPRESS_BYTES = 1024;
const PRECOMPRESS_CACHE_MAX = 64;

const COMPRESSIBLE_MIME_RE =
  /^(?:text\/|application\/(?:json|javascript|ecmascript|xml|xhtml\+xml|wasm)|image\/svg\+xml)/i;

function pickEncoding(acceptEncoding: string | null): "br" | "gzip" | null {
  if (!acceptEncoding) return null;
  if (/\bbr\b/i.test(acceptEncoding)) return "br";
  if (/\bgzip\b/i.test(acceptEncoding)) return "gzip";
  return null;
}

function appendVaryAcceptEncoding(headers: Headers): void {
  const existing = headers.get("vary");
  if (!existing) {
    headers.set("Vary", "Accept-Encoding");
    return;
  }
  if (!/\baccept-encoding\b/i.test(existing)) {
    headers.set("Vary", `${existing}, Accept-Encoding`);
  }
}

async function compressBuffer(
  buf: Buffer,
  encoding: "br" | "gzip",
): Promise<Buffer> {
  if (encoding === "br") {
    return brotliCompressAsync(buf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
    });
  }
  return gzipAsync(buf, { level: 6 });
}

/**
 * Lightweight Hono response compression middleware (Brotli / Gzip).
 * Skips SSE, partial content (206), already-encoded, binary, and tiny payloads.
 */
export function createCompressionMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    await next();

    const method = c.req.method.toUpperCase();
    if (method === "HEAD") return;

    const res = c.res;
    if (!res || !res.body) return;
    if (res.status < 200 || res.status === 204 || res.status === 206 || res.status === 304) {
      return;
    }
    if (res.headers.has("content-encoding")) return;

    const contentType = res.headers.get("content-type") || "";
    if (!contentType || /^text\/event-stream/i.test(contentType)) return;
    if (!COMPRESSIBLE_MIME_RE.test(contentType)) return;

    const encoding = pickEncoding(c.req.header("accept-encoding") ?? null);
    if (!encoding) return;

    const declaredLen = Number(res.headers.get("content-length") || "NaN");
    if (Number.isFinite(declaredLen) && declaredLen < MIN_COMPRESS_BYTES) return;

    const raw = Buffer.from(await res.arrayBuffer());
    if (raw.byteLength < MIN_COMPRESS_BYTES) {
      c.res = new Response(raw, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
      return;
    }

    const compressed = await compressBuffer(raw, encoding);
    const headers = new Headers(res.headers);
    headers.set("Content-Encoding", encoding);
    headers.set("Content-Length", String(compressed.byteLength));
    appendVaryAcceptEncoding(headers);

    c.res = new Response(new Uint8Array(compressed), {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  };
}

/**
 * Serve an in-memory text/JS payload with a stable strong/weak ETag and 304 support.
 */
export function serveTextWithEtag(
  request: Request,
  body: string,
  opts: {
    contentType: string;
    cacheControl?: string;
    etag?: string;
  },
): Response {
  const etag =
    opts.etag ||
    `W/"${crypto.createHash("sha1").update(body).digest("hex").slice(0, 16)}"`;
  const headers: Record<string, string> = {
    "Content-Type": opts.contentType,
    "Cache-Control": opts.cacheControl ?? "private, no-cache",
    ETag: etag,
  };
  if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: 200, headers });
}

interface CachedAsset {
  etag: string;
  raw: Buffer;
  br?: Buffer;
  gzip?: Buffer;
}

/**
 * Serves production `dist/web` files with:
 * - `private, max-age=31536000, immutable` + in-memory br/gzip cache for Vite hashed `/assets/*`
 * - `private, no-cache` + `ETag` / `304` for `index.html` and non-hashed files
 */
export function createStaticAssetHandler(
  distWeb: string,
  mimeMap: Record<string, string>,
) {
  const cache = new Map<string, CachedAsset>();

  const setCache = (key: string, entry: CachedAsset) => {
    if (cache.size >= PRECOMPRESS_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(key, entry);
  };

  return async (reqPath: string, request: Request): Promise<Response> => {
    const reqRel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    let filePath = path.resolve(distWeb, reqRel);
    let isSpaFallback = false;
    if (
      !filePath.startsWith(distWeb) ||
      !fs.existsSync(filePath) ||
      fs.statSync(filePath).isDirectory()
    ) {
      filePath = path.join(distWeb, "index.html");
      isSpaFallback = true;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = mimeMap[ext] || "application/octet-stream";
    const stat = await fsp.stat(filePath);
    const etag = createFileEtag(stat.size, stat.mtimeMs);
    const isImmutableAsset =
      !isSpaFallback &&
      (reqRel.startsWith("assets/") || reqRel.includes("/assets/"));
    const cacheControl = isImmutableAsset
      ? "private, max-age=31536000, immutable"
      : "private, no-cache";

    const baseHeaders: Record<string, string> = {
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
      ETag: etag,
    };

    if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers: baseHeaders });
    }

    if (isImmutableAsset && COMPRESSIBLE_MIME_RE.test(contentType)) {
      let entry = cache.get(filePath);
      if (!entry || entry.etag !== etag) {
        entry = { etag, raw: await fsp.readFile(filePath) };
        setCache(filePath, entry);
      }

      const encoding = pickEncoding(request.headers.get("accept-encoding"));
      if (encoding && entry.raw.byteLength >= MIN_COMPRESS_BYTES) {
        if (encoding === "br") {
          if (!entry.br) entry.br = await compressBuffer(entry.raw, "br");
          return new Response(new Uint8Array(entry.br), {
            status: 200,
            headers: {
              ...baseHeaders,
              "Content-Encoding": "br",
              "Content-Length": String(entry.br.byteLength),
              Vary: "Accept-Encoding",
            },
          });
        }
        if (!entry.gzip) entry.gzip = await compressBuffer(entry.raw, "gzip");
        return new Response(new Uint8Array(entry.gzip), {
          status: 200,
          headers: {
            ...baseHeaders,
            "Content-Encoding": "gzip",
            "Content-Length": String(entry.gzip.byteLength),
            Vary: "Accept-Encoding",
          },
        });
      }

      return new Response(new Uint8Array(entry.raw), {
        status: 200,
        headers: {
          ...baseHeaders,
          "Content-Length": String(entry.raw.byteLength),
        },
      });
    }

    const buf = await fsp.readFile(filePath);
    return new Response(buf, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Length": String(buf.byteLength),
      },
    });
  };
}
