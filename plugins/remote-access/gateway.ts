import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { normalizeRequestPathname } from "../../sdk/index.ts";
import {
  COOKIE_NAME,
  formatAuthCode,
  RemoteAuthStore,
  type RemoteSessionRecord,
} from "./auth-store.ts";
import {
  detectLangFromAcceptHeader,
  renderAuthGateHtml,
  renderRemoteBlockedHtml,
} from "./auth-page.ts";

const MAX_AUTH_BODY_BYTES = 8 * 1024;

export interface GatewaySettingsSnapshot {
  sessionTtlMinutes: number;
  protectHostRoutes: boolean;
}

export interface RemoteGatewayOptions {
  authStore: RemoteAuthStore;
  host: string;
  port: number;
  fallbackToEphemeral?: boolean;
  resolveUpstream: (reqPathWithQuery: string) => URL;
  getSettings: () => GatewaySettingsSnapshot;
  getTunnelProtocol?: () => string | null;
  onSessionActivity?: () => void;
  /**
   * Open extension point: ask collaborating plugins (via pipe `remote:authorize`) whether an
   * already-authenticated visitor may perform this request. Restrictive-only.
   */
  authorizeRequest?: (info: {
    method: string;
    pathname: string;
    search: string;
    session: RemoteSessionRecord;
  }) => Promise<{ denied: false } | { denied: true; status: number; reason: string; code: string }>;
  onSessionOpened?: (session: RemoteSessionRecord) => void;
}

export function sanitizeNextPath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return "/";
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return "/";
  if (/[\r\n\0\\]/.test(trimmed)) return "/";
  if (
    trimmed === "/__paperpi_auth" ||
    trimmed.startsWith("/__paperpi_auth/") ||
    trimmed.startsWith("/__paperpi_auth?")
  ) {
    return "/";
  }
  return trimmed;
}

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return (
    addr === "127.0.0.1" ||
    addr === "::1" ||
    addr === "::ffff:127.0.0.1"
  );
}

function cleanIp(raw: string): string {
  const s = raw.trim();
  if (s.startsWith("::ffff:")) return s.slice(7);
  return s || "unknown";
}

export function extractClientIp(req: http.IncomingMessage): string {
  const remoteAddr = req.socket.remoteAddress;
  if (isLoopbackAddress(remoteAddr)) {
    const cfIp = req.headers["cf-connecting-ip"];
    if (typeof cfIp === "string" && cfIp.trim()) {
      return cleanIp(cfIp.split(",")[0]);
    }
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      return cleanIp(xff.split(",")[0]);
    }
  }
  return cleanIp(remoteAddr || "unknown");
}

function parseSafeRequestTarget(rawUrl: string):
  | { ok: true; pathname: string; search: string; forwardUrl: string }
  | { ok: false; reason: string } {
  let target = rawUrl || "/";
  if (!target.startsWith("/")) {
    let parsed: URL;
    try {
      parsed = new URL(target, "http://localhost");
    } catch {
      return { ok: false, reason: "Invalid request URL." };
    }
    if (parsed.origin !== "http://localhost") {
      return {
        ok: false,
        reason: "Absolute cross-origin request URLs are not allowed.",
      };
    }
    target = `${parsed.pathname}${parsed.search}`;
  }
  const qIdx = target.indexOf("?");
  const rawPath = qIdx === -1 ? target : target.slice(0, qIdx);
  const rawSearch = qIdx === -1 ? "" : target.slice(qIdx);
  const norm = normalizeRequestPathname(rawPath);
  if (!norm.ok) return norm;

  let canonicalSearch = "";
  if (rawSearch) {
    try {
      canonicalSearch = new URL(`http://localhost${norm.canonicalUrlPath}${rawSearch}`).search;
    } catch {
      return { ok: false, reason: "Invalid query string in request URL." };
    }
  }
  return {
    ok: true,
    pathname: norm.pathname,
    search: canonicalSearch,
    forwardUrl: `${norm.canonicalUrlPath}${canonicalSearch}`,
  };
}

export function isHostProtectedRoute(
  method: string,
  pathname: string,
  protectHostRoutes: boolean,
): { blocked: boolean; reason?: string; isRemoteSelf?: boolean } {
  const norm = normalizeRequestPathname(pathname);
  if (!norm.ok) {
    return {
      blocked: true,
      reason: norm.reason,
    };
  }
  const p =
    norm.pathname.length > 1 ? norm.pathname.replace(/\/+$/, "") : norm.pathname;

  if (
    p === "/api/p/remote-access" ||
    p.startsWith("/api/p/remote-access/")
  ) {
    return {
      blocked: true,
      isRemoteSelf: true,
      reason: "Remote access control plane is restricted to host localhost.",
    };
  }

  if (!protectHostRoutes) {
    return { blocked: false };
  }

  const upper = method.toUpperCase();
  if (
    (upper === "POST" && p === "/api/fs/pick-folder") ||
    (upper === "GET" && p === "/api/fs/browse") ||
    (upper === "POST" && p === "/api/workspace") ||
    (upper === "PUT" && p === "/api/config") ||
    (upper === "POST" && p === "/api/plugins/reload") ||
    (upper === "POST" && p === "/api/plugins/scaffold") ||
    (upper === "POST" && p === "/api/plugins/scaffold-sidecar") ||
    (upper === "POST" && p === "/api/pi/magpie/refresh") ||
    (upper === "POST" && /^\/api\/plugins\/[^/]+\/toggle$/.test(p)) ||
    (upper === "PUT" && /^\/api\/plugins\/[^/]+\/settings$/.test(p))
  ) {
    return {
      blocked: true,
      reason:
        "This host-administration route is disabled for remote visitors (protectHostRoutes=true).",
    };
  }

  return { blocked: false };
}

function stripSessionCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  const kept = cookieHeader
    .split(";")
    .map((p) => p.trim())
    .filter((p) => {
      const idx = p.indexOf("=");
      if (idx <= 0) return false;
      const name = p.slice(0, idx).trim();
      return name !== COOKIE_NAME;
    });
  return kept.length > 0 ? kept.join("; ") : undefined;
}

function isRequestHttps(req: http.IncomingMessage): boolean {
  if ((req.socket as { encrypted?: boolean }).encrypted) return true;
  if (isLoopbackAddress(req.socket.remoteAddress)) {
    const xfp = req.headers["x-forwarded-proto"];
    if (typeof xfp === "string" && xfp.split(",")[0].trim().toLowerCase() === "https") {
      return true;
    }
    const cfVisitor = req.headers["cf-visitor"];
    if (typeof cfVisitor === "string" && cfVisitor.includes('"https"')) {
      return true;
    }
  }
  return false;
}

function buildSessionCookieHeader(
  value: string,
  maxAgeSec: number,
  secure: boolean,
): string {
  const parts = [
    `${COOKIE_NAME}=${value}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function readBoundedBody(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sendHtml(
  res: http.ServerResponse,
  status: number,
  html: string,
  extraHeaders?: Record<string, string | string[]>,
): void {
  const body = Buffer.from(html, "utf8");
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(body.byteLength),
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "no-referrer",
    ...extraHeaders,
  });
  res.end(body);
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string | string[]>,
): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.byteLength),
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "no-referrer",
    ...extraHeaders,
  });
  res.end(body);
}

function sendRedirect(
  res: http.ServerResponse,
  location: string,
  extraHeaders?: Record<string, string | string[]>,
): void {
  res.writeHead(302, {
    Location: location,
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "no-referrer",
    ...extraHeaders,
  });
  res.end();
}

function listenServer(
  server: http.Server,
  host: string,
  port: number,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected server address type"));
        return;
      }
      resolve(addr.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

export class RemoteGateway {
  private readonly opts: RemoteGatewayOptions;
  private server: http.Server | null = null;
  private boundHost: string | null = null;
  private boundPort: number | null = null;
  private unsubRevoked: (() => void) | null = null;
  private readonly activeResponsesBySession = new Map<string, Set<http.ServerResponse>>();
  private readonly activeSocketsBySession = new Map<string, Set<Duplex>>();
  private readonly upstreamAgent = new http.Agent({
    keepAlive: true,
    maxSockets: 64,
    keepAliveMsecs: 30_000,
  });

  constructor(opts: RemoteGatewayOptions) {
    this.opts = opts;
  }

  getAddress(): { listening: boolean; host: string | null; port: number | null; url: string | null } {
    if (!this.server || !this.boundHost || this.boundPort === null) {
      return { listening: false, host: null, port: null, url: null };
    }
    const displayHost = this.boundHost === "0.0.0.0" ? "127.0.0.1" : this.boundHost;
    return {
      listening: true,
      host: this.boundHost,
      port: this.boundPort,
      url: `http://${displayHost}:${this.boundPort}`,
    };
  }

  private trackResponse(sessionId: string, res: http.ServerResponse): void {
    let set = this.activeResponsesBySession.get(sessionId);
    if (!set) {
      set = new Set();
      this.activeResponsesBySession.set(sessionId, set);
    }
    set.add(res);

    const cleanup = () => {
      const bucket = this.activeResponsesBySession.get(sessionId);
      if (!bucket) return;
      bucket.delete(res);
      if (bucket.size === 0) {
        this.activeResponsesBySession.delete(sessionId);
      }
    };
    res.once("close", cleanup);
    res.once("finish", cleanup);
  }

  private trackSocket(sessionId: string, socket: Duplex): void {
    let set = this.activeSocketsBySession.get(sessionId);
    if (!set) {
      set = new Set();
      this.activeSocketsBySession.set(sessionId, set);
    }
    set.add(socket);

    const cleanup = () => {
      const bucket = this.activeSocketsBySession.get(sessionId);
      if (!bucket) return;
      bucket.delete(socket);
      if (bucket.size === 0) {
        this.activeSocketsBySession.delete(sessionId);
      }
    };
    socket.once("close", cleanup);
  }

  private terminateSessionConnections(sessionId: string): void {
    const resSet = this.activeResponsesBySession.get(sessionId);
    if (resSet) {
      for (const res of [...resSet]) {
        try {
          if (!res.headersSent) {
            sendJson(res, 401, {
              error: "Session revoked",
              code: "REMOTE_SESSION_REVOKED",
            });
          } else {
            res.end();
            res.destroy();
          }
        } catch {
          // ignore
        }
      }
      this.activeResponsesBySession.delete(sessionId);
    }

    const sockSet = this.activeSocketsBySession.get(sessionId);
    if (sockSet) {
      for (const sock of [...sockSet]) {
        try {
          sock.destroy();
        } catch {
          // ignore
        }
      }
      this.activeSocketsBySession.delete(sessionId);
    }
  }

  async start(): Promise<{ host: string; port: number; url: string }> {
    if (this.server && this.boundHost && this.boundPort !== null) {
      const displayHost = this.boundHost === "0.0.0.0" ? "127.0.0.1" : this.boundHost;
      return {
        host: this.boundHost,
        port: this.boundPort,
        url: `http://${displayHost}:${this.boundPort}`,
      };
    }

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    server.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });

    // Ensure idle keep-alive sockets don't hang close, while SSE streams disable socket timeout individually.
    server.keepAliveTimeout = 60_000;

    let actualPort: number;
    try {
      actualPort = await listenServer(server, this.opts.host, this.opts.port);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (
        code === "EADDRINUSE" &&
        this.opts.fallbackToEphemeral &&
        this.opts.port !== 0
      ) {
        actualPort = await listenServer(server, this.opts.host, 0);
      } else {
        throw err;
      }
    }

    this.server = server;
    this.boundHost = this.opts.host;
    this.boundPort = actualPort;
    this.unsubRevoked = this.opts.authStore.onSessionRevoked((sessionId) => {
      this.terminateSessionConnections(sessionId);
    });

    const displayHost = this.boundHost === "0.0.0.0" ? "127.0.0.1" : this.boundHost;
    return {
      host: this.boundHost,
      port: actualPort,
      url: `http://${displayHost}:${actualPort}`,
    };
  }

  async stop(): Promise<void> {
    if (this.unsubRevoked) {
      this.unsubRevoked();
      this.unsubRevoked = null;
    }

    for (const sessionId of [...this.activeResponsesBySession.keys()]) {
      this.terminateSessionConnections(sessionId);
    }
    for (const sessionId of [...this.activeSocketsBySession.keys()]) {
      this.terminateSessionConnections(sessionId);
    }

    this.upstreamAgent.destroy();

    const srv = this.server;
    this.server = null;
    this.boundHost = null;
    this.boundPort = null;

    if (!srv) return;

    await new Promise<void>((resolve) => {
      const srvAny = srv as http.Server & {
        closeIdleConnections?: () => void;
        closeAllConnections?: () => void;
      };
      srv.close(() => resolve());
      srvAny.closeIdleConnections?.();
      srvAny.closeAllConnections?.();
    });
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const rawUrl = req.url || "/";
    const parsed = parseSafeRequestTarget(rawUrl);
    if (!parsed.ok) {
      sendJson(res, 400, { error: parsed.reason, code: "INVALID_PATH" });
      return;
    }
    const url = new URL(`http://localhost${parsed.forwardUrl}`);
    const pathname = parsed.pathname;
    const forwardUrl = parsed.forwardUrl;
    const method = (req.method || "GET").toUpperCase();
    const lang = detectLangFromAcceptHeader(req.headers["accept-language"]);
    const secure = isRequestHttps(req);
    const settings = this.opts.getSettings();

    // 1. Built-in authentication endpoints under /__paperpi_auth/*
    if (pathname.startsWith("/__paperpi_auth")) {
      await this.handleAuthRoute(req, res, url, method, lang, secure, settings);
      return;
    }

    // 2. Magic link exchange at GET /?code=...
    if (
      (method === "GET" || method === "HEAD") &&
      pathname === "/" &&
      url.searchParams.has("code")
    ) {
      const code = url.searchParams.get("code") || "";
      const remainingParams = new URLSearchParams(url.searchParams);
      remainingParams.delete("code");
      const qs = remainingParams.toString();
      const nextPath = sanitizeNextPath(qs ? `/?${qs}` : "/");
      await this.handleCodeExchange(
        req,
        res,
        code,
        nextPath,
        lang,
        secure,
        settings,
        false,
      );
      return;
    }

    // 3. Enforce valid session cookie on every other request
    const session = this.opts.authStore.verifySessionCookie(req.headers.cookie);
    if (!session) {
      const accept = String(req.headers.accept || "");
      const isApiOrNonPage =
        pathname.startsWith("/api/") ||
        accept.includes("application/json") ||
        accept.includes("text/event-stream") ||
        (method !== "GET" && method !== "HEAD");

      if (isApiOrNonPage) {
        sendJson(res, 401, {
          error: "Remote authorization required.",
          code: "REMOTE_AUTH_REQUIRED",
          loginUrl: "/__paperpi_auth/login",
        });
        return;
      }

      const nextPath = sanitizeNextPath(pathname + url.search);
      const loginTarget =
        nextPath === "/"
          ? "/__paperpi_auth/login"
          : `/__paperpi_auth/login?next=${encodeURIComponent(nextPath)}`;
      sendRedirect(res, loginTarget);
      return;
    }

    // 4. Enforce host-route protection for authenticated remote visitors
    const prot = isHostProtectedRoute(
      method,
      pathname,
      settings.protectHostRoutes,
    );
    if (prot.blocked) {
      const accept = String(req.headers.accept || "");
      if (accept.includes("text/html") || pathname.endsWith(".html")) {
        sendHtml(res, 403, renderRemoteBlockedHtml(lang));
        return;
      }
      sendJson(res, 403, {
        error: prot.reason || "Forbidden from remote gateway.",
        code: "REMOTE_FORBIDDEN",
      });
      return;
    }

    // 4b. Ask collaborating plugins (team permissions, ACLs, …) through the open pipe.
    // Fast-path static frontend assets (JS/CSS/fonts/icons) that are already session-authenticated.
    const isStaticAsset =
      (method === "GET" || method === "HEAD") &&
      !pathname.startsWith("/api/") &&
      (pathname.startsWith("/assets/") ||
        /\.(?:js|mjs|css|woff2?|ttf|eot|svg|png|jpe?g|webp|ico|map)$/i.test(pathname));
    if (this.opts.authorizeRequest && !isStaticAsset) {
      const verdict = await this.opts.authorizeRequest({
        method,
        pathname,
        search: url.search,
        session,
      });
      if (verdict.denied) {
        const accept = String(req.headers.accept || "");
        if (accept.includes("text/html") && !pathname.startsWith("/api/")) {
          sendHtml(res, verdict.status, renderRemoteBlockedHtml(lang));
          return;
        }
        sendJson(res, verdict.status, { error: verdict.reason, code: verdict.code });
        return;
      }
    }

    // 5. Proxy authorized request to upstream local PaperPi server
    this.proxyHttpRequest(req, res, session, forwardUrl, secure);
  }

  private async handleAuthRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    method: string,
    lang: "zh" | "en",
    secure: boolean,
    settings: GatewaySettingsSnapshot,
  ): Promise<void> {
    const pathname = url.pathname;

    if (pathname === "/__paperpi_auth/login" && (method === "GET" || method === "HEAD")) {
      const nextPath = sanitizeNextPath(url.searchParams.get("next"));
      const existing = this.opts.authStore.verifySessionCookie(req.headers.cookie);
      if (existing) {
        sendRedirect(res, nextPath);
        return;
      }
      sendHtml(res, 200, renderAuthGateHtml({ nextPath, lang }));
      return;
    }

    if (pathname === "/__paperpi_auth/enter" && (method === "GET" || method === "HEAD")) {
      const code = url.searchParams.get("code") || "";
      const nextPath = sanitizeNextPath(url.searchParams.get("next"));
      await this.handleCodeExchange(
        req,
        res,
        code,
        nextPath,
        lang,
        secure,
        settings,
        false,
      );
      return;
    }

    if (pathname === "/__paperpi_auth/verify" && method === "POST") {
      let rawBody = "";
      try {
        rawBody = await readBoundedBody(req, MAX_AUTH_BODY_BYTES);
      } catch (err) {
        if (err instanceof Error && err.message === "BODY_TOO_LARGE") {
          sendJson(res, 413, { error: "Request body too large" });
          return;
        }
        sendJson(res, 400, { error: "Failed to read request body" });
        return;
      }

      const contentType = String(req.headers["content-type"] || "");
      const accept = String(req.headers.accept || "");
      const wantsJson =
        accept.includes("application/json") ||
        contentType.includes("application/json");

      let code = "";
      let rawNext: string | null = null;
      if (contentType.includes("application/json")) {
        try {
          const parsed = JSON.parse(rawBody || "{}") as {
            code?: unknown;
            next?: unknown;
          };
          code = typeof parsed.code === "string" ? parsed.code : "";
          rawNext = typeof parsed.next === "string" ? parsed.next : null;
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
      } else {
        const params = new URLSearchParams(rawBody);
        code = params.get("code") || "";
        rawNext = params.get("next");
      }

      const nextPath = sanitizeNextPath(rawNext);
      await this.handleCodeExchange(
        req,
        res,
        code,
        nextPath,
        lang,
        secure,
        settings,
        wantsJson,
      );
      return;
    }

    if (pathname === "/__paperpi_auth/logout") {
      this.opts.authStore.revokeSessionByCookie(req.headers.cookie);
      this.opts.onSessionActivity?.();
      const clearCookie = buildSessionCookieHeader("", 0, secure);
      const accept = String(req.headers.accept || "");
      if (method === "POST" || accept.includes("application/json")) {
        sendJson(res, 200, { ok: true }, { "Set-Cookie": clearCookie });
      } else {
        sendRedirect(res, "/__paperpi_auth/login", {
          "Set-Cookie": clearCookie,
        });
      }
      return;
    }

    if (pathname === "/__paperpi_auth/session" && (method === "GET" || method === "HEAD")) {
      const sess = this.opts.authStore.verifySessionCookie(req.headers.cookie);
      sendJson(res, 200, {
        authenticated: Boolean(sess),
        session: sess
          ? {
              id: sess.id,
              deviceLabel: sess.deviceLabel,
              expiresAt: sess.expiresAt,
              remainingMs: Math.max(0, sess.expiresAt - Date.now()),
            }
          : null,
      });
      return;
    }

    sendJson(res, 404, { error: "Auth endpoint not found" });
  }

  private async handleCodeExchange(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    code: string,
    nextPath: string,
    lang: "zh" | "en",
    secure: boolean,
    settings: GatewaySettingsSnapshot,
    wantsJson: boolean,
  ): Promise<void> {
    const ip = extractClientIp(req);
    const userAgent = String(req.headers["user-agent"] || "");
    const result = this.opts.authStore.verifyCodeAndCreateSession({
      code,
      ip,
      userAgent,
      sessionTtlMinutes: settings.sessionTtlMinutes,
    });

    if (!result.ok) {
      const headers: Record<string, string> = {};
      if (result.status === 429 && result.retryAfterSec) {
        headers["Retry-After"] = String(result.retryAfterSec);
      }
      if (wantsJson) {
        sendJson(
          res,
          result.status,
          {
            ok: false,
            errorCode: result.errorCode,
            error: result.error,
            retryAfterSec: result.retryAfterSec,
          },
          headers,
        );
      } else {
        sendHtml(
          res,
          result.status,
          renderAuthGateHtml({
            nextPath,
            errorMessage: result.error,
            retryAfterSec: result.retryAfterSec,
            lang,
            prefillCode:
              result.errorCode === "CODE_INVALID" ? "" : formatAuthCode(code),
          }),
          headers,
        );
      }
      return;
    }

    const maxAgeSec = Math.max(
      60,
      Math.round((result.session.expiresAt - result.session.createdAt) / 1000),
    );
    const cookieHeader = buildSessionCookieHeader(
      result.cookieValue,
      maxAgeSec,
      secure,
    );
    this.opts.onSessionActivity?.();
    this.opts.onSessionOpened?.(result.session);

    if (wantsJson) {
      sendJson(
        res,
        200,
        {
          ok: true,
          redirectTo: nextPath,
          session: {
            id: result.session.id,
            deviceLabel: result.session.deviceLabel,
            expiresAt: result.session.expiresAt,
          },
        },
        { "Set-Cookie": cookieHeader },
      );
    } else {
      sendRedirect(res, nextPath, { "Set-Cookie": cookieHeader });
    }
  }

  private proxyHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    session: RemoteSessionRecord,
    rawUrl: string,
    secure: boolean,
  ): void {
    let upstream: URL;
    try {
      upstream = this.opts.resolveUpstream(rawUrl);
    } catch (err) {
      sendJson(res, 502, {
        error: "Failed to resolve upstream target",
        detail: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    this.trackResponse(session.id, res);

    const outHeaders: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (
        lower === "host" ||
        lower === "connection" ||
        lower === "keep-alive" ||
        lower === "proxy-authenticate" ||
        lower === "proxy-authorization" ||
        lower === "te" ||
        lower === "trailers" ||
        lower === "upgrade" ||
        lower === "cookie"
      ) {
        continue;
      }
      if (lower === "origin" && typeof v === "string") {
        const incomingHost = req.headers.host;
        try {
          const parsedOrigin = new URL(v);
          if (incomingHost && parsedOrigin.host === incomingHost) {
            outHeaders[k] = upstream.origin;
            continue;
          }
        } catch {
          // keep original if unparseable
        }
      }
      outHeaders[k] = v;
    }

    const strippedCookie = stripSessionCookie(req.headers.cookie);
    if (strippedCookie) {
      outHeaders["cookie"] = strippedCookie;
    }

    outHeaders["host"] = upstream.host;
    const clientIp = extractClientIp(req);
    const prevXff = req.headers["x-forwarded-for"];
    outHeaders["x-forwarded-for"] =
      typeof prevXff === "string" && prevXff.trim()
        ? `${prevXff}, ${clientIp}`
        : clientIp;
    outHeaders["x-forwarded-proto"] = secure ? "https" : "http";
    if (req.headers.host) {
      outHeaders["x-forwarded-host"] = req.headers.host;
    }
    outHeaders["x-paperpi-remote"] = "1";
    outHeaders["x-paperpi-remote-session"] = session.id;
    const tunnelProtocol = this.opts.getTunnelProtocol?.();
    if (tunnelProtocol) {
      outHeaders["x-paperpi-tunnel-protocol"] = tunnelProtocol;
    }

    req.socket?.setNoDelay?.(true);
    res.socket?.setNoDelay?.(true);

    const acceptHeader = String(req.headers.accept || "").toLowerCase();
    const isLikelySse =
      acceptHeader.includes("text/event-stream") ||
      rawUrl.startsWith("/api/events");

    const targetPath = `${upstream.pathname === "/" ? "" : upstream.pathname.replace(/\/+$/, "")}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;
    const proxyReq = http.request(
      {
        hostname: upstream.hostname,
        port: upstream.port ? Number(upstream.port) : 80,
        path: targetPath || "/",
        method: req.method || "GET",
        headers: outHeaders,
        agent: isLikelySse ? false : this.upstreamAgent,
      },
      (proxyRes) => {
        const resHeaders: http.OutgoingHttpHeaders = {};
        for (const [k, v] of Object.entries(proxyRes.headers)) {
          if (v === undefined) continue;
          const lower = k.toLowerCase();
          if (
            lower === "connection" ||
            lower === "keep-alive" ||
            lower === "transfer-encoding" ||
            lower === "upgrade"
          ) {
            continue;
          }
          if (lower === "location" && typeof v === "string") {
            if (v.startsWith(upstream.origin)) {
              resHeaders[k] = v.slice(upstream.origin.length) || "/";
              continue;
            }
          }
          resHeaders[k] = v;
        }

        const ctype = String(proxyRes.headers["content-type"] || "");
        const isSse = ctype.toLowerCase().includes("text/event-stream");
        if (isSse) {
          resHeaders["cache-control"] = "no-cache, no-transform";
          resHeaders["x-accel-buffering"] = "no";
          res.socket?.setTimeout(0);
          proxyRes.socket?.setTimeout(0);
        }

        resHeaders["x-robots-tag"] = "noindex, nofollow";
        resHeaders["referrer-policy"] = "no-referrer";

        res.writeHead(proxyRes.statusCode || 502, resHeaders);
        proxyRes.pipe(res);
      },
    );

    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        sendJson(res, 502, {
          error: "Local PaperPi upstream is unreachable.",
          detail: err.message,
        });
      } else {
        res.destroy();
      }
    });

    req.on("aborted", () => {
      proxyReq.destroy();
    });
    res.on("close", () => {
      if (!res.writableEnded) {
        proxyReq.destroy();
      }
    });

    req.pipe(proxyReq);
  }

  private handleUpgrade(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const rawUrl = req.url || "/";
    const parsed = parseSafeRequestTarget(rawUrl);
    if (!parsed.ok) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const pathname = parsed.pathname;
    const search = parsed.search;
    const forwardUrl = parsed.forwardUrl;
    const session = this.opts.authStore.verifySessionCookie(req.headers.cookie);

    if (!session) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    // Only genuine WebSocket handshakes may be tunnelled. Anything else would let a visitor keep a
    // raw pipe open and smuggle further requests past the per-request guards below.
    if (String(req.headers.upgrade || "").toLowerCase() !== "websocket") {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const settings = this.opts.getSettings();
    const prot = isHostProtectedRoute(
      "GET",
      pathname,
      settings.protectHostRoutes,
    );
    if (prot.blocked) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if (this.opts.authorizeRequest) {
      // Pause the client socket while collaborating plugins decide (restrictive-only pipe).
      socket.pause();
      void this.opts
        .authorizeRequest({
          method: "GET",
          pathname,
          search,
          session,
        })
        .then((verdict) => {
          if (verdict.denied) {
            socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
          }
          this.connectUpgrade(req, socket, head, forwardUrl, session);
        })
        .catch(() => {
          socket.destroy();
        });
      return;
    }

    this.connectUpgrade(req, socket, head, forwardUrl, session);
  }

  private connectUpgrade(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
    rawUrl: string,
    session: RemoteSessionRecord,
  ): void {
    let upstream: URL;
    try {
      upstream = this.opts.resolveUpstream(rawUrl);
    } catch {
      socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    this.trackSocket(session.id, socket);

    const upstreamPort = upstream.port ? Number(upstream.port) : 80;
    const upstreamSock = net.connect(upstreamPort, upstream.hostname, () => {
      const headerLines: string[] = [
        `${req.method || "GET"} ${rawUrl} HTTP/${req.httpVersion}`,
      ];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1] ?? "";
        const lower = name.toLowerCase();
        if (lower === "x-paperpi-remote-session") {
          continue; // never trust a client-supplied identity header
        } else if (lower === "host") {
          headerLines.push(`Host: ${upstream.host}`);
        } else if (lower === "cookie") {
          const stripped = stripSessionCookie(value);
          if (stripped) headerLines.push(`Cookie: ${stripped}`);
        } else if (lower === "origin") {
          const incomingHost = req.headers.host;
          try {
            const parsed = new URL(value);
            if (incomingHost && parsed.host === incomingHost) {
              headerLines.push(`Origin: ${upstream.origin}`);
              continue;
            }
          } catch {
            // keep original
          }
          headerLines.push(`${name}: ${value}`);
        } else {
          headerLines.push(`${name}: ${value}`);
        }
      }
      headerLines.push(`x-paperpi-remote-session: ${session.id}`);
      headerLines.push("", "");
      upstreamSock.write(headerLines.join("\r\n"));
    });

    // Tunnel only after upstream agrees to switch protocols. A plain HTTP answer is relayed once and
    // the connection is closed, so pipelined bytes can never bypass the per-request guards.
    upstreamSock.once("data", (first: Buffer) => {
      if (!/^HTTP\/1\.[01] 101[ \r]/.test(first.toString("latin1", 0, 16))) {
        socket.end(first);
        upstreamSock.destroy();
        return;
      }
      socket.write(first);
      if (head && head.length > 0) {
        upstreamSock.write(head);
      }
      socket.pipe(upstreamSock);
      upstreamSock.pipe(socket);
    });

    upstreamSock.on("error", () => {
      socket.destroy();
    });
    socket.on("error", () => {
      upstreamSock.destroy();
    });
    socket.on("close", () => {
      upstreamSock.destroy();
    });
    upstreamSock.on("close", () => {
      socket.destroy();
    });
  }
}
