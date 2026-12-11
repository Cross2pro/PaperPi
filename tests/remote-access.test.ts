import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  COOKIE_NAME,
  DEFAULT_CODE_TTL_MINUTES,
  RemoteAuthStore,
} from "../plugins/remote-access/auth-store.ts";
import { encodeQrMatrix, renderQrSvg } from "../plugins/remote-access/qr.ts";
import {
  RemoteGateway,
  isHostProtectedRoute,
  sanitizeNextPath,
} from "../plugins/remote-access/gateway.ts";
import {
  detectCloudflared,
  detectSsh,
  extractLocalhostRunUrl,
  extractPinggyUrl,
  isCloudflareRateLimitError,
  stripAnsi,
} from "../plugins/remote-access/tunnel.ts";
import { ConfigStore } from "../kernel/config.ts";
import { EventBus } from "../kernel/event-bus.ts";
import { WorkspaceService } from "../kernel/workspace.ts";
import { PluginHost } from "../kernel/plugin-host.ts";

const cleanupCallbacks: Array<() => Promise<void> | void> = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanupCallbacks.push(() => fsp.rm(dir, { recursive: true, force: true }));
  return dir;
}

afterEach(async () => {
  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop()!;
    await fn();
  }
});

describe("RemoteAccess: AuthStore", () => {
  it("issues 10-minute default codes and normalizes input case/hyphens", () => {
    let now = 1_700_000_000_000;
    const store = new RemoteAuthStore({ now: () => now });
    const rec = store.issueCode({ label: "Phone" });

    assert.equal(rec.ttlMinutes, DEFAULT_CODE_TTL_MINUTES);
    assert.equal(DEFAULT_CODE_TTL_MINUTES, 10);
    assert.equal(rec.expiresAt - rec.createdAt, 10 * 60_000);
    assert.match(rec.code, /^[23456789A-HJ-NP-Z]{4}-[23456789A-HJ-NP-Z]{4}$/);

    // Lowercase without hyphen + extra whitespace should still validate
    const messyInput = `  ${rec.code.replace("-", "").toLowerCase()}  `;
    const res = store.verifyCodeAndCreateSession({
      code: messyInput,
      ip: "203.0.113.10",
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605.1.15 Safari/604.1",
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.session.deviceLabel, "Safari · iPhone");
      assert.equal(res.session.codeLabel, "Phone");
      const verified = store.verifySessionCookie(`${COOKIE_NAME}=${res.cookieValue}`);
      assert.ok(verified);
      assert.equal(verified.id, res.session.id);

      // Tampered signature must fail
      const tampered = res.cookieValue.slice(0, -4) + "dead";
      assert.equal(store.verifySessionCookie(`${COOKIE_NAME}=${tampered}`), null);
    }
  });

  it("enforces 10-minute expiration, maxUses, revocation, and rate limiting", () => {
    let now = 1_700_000_000_000;
    const store = new RemoteAuthStore({ now: () => now });
    const singleUse = store.issueCode({ maxUses: 1 });

    // First use succeeds
    const r1 = store.verifyCodeAndCreateSession({
      code: singleUse.code,
      ip: "198.51.100.1",
      userAgent: "curl/8.0",
    });
    assert.equal(r1.ok, true);

    // Second use is exhausted
    const r2 = store.verifyCodeAndCreateSession({
      code: singleUse.code,
      ip: "198.51.100.1",
      userAgent: "curl/8.0",
    });
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.equal(r2.errorCode, "CODE_EXHAUSTED");

    // Expiration boundary at exact 10m
    const expiring = store.issueCode();
    now += 10 * 60_000 - 1;
    const beforeExp = store.verifyCodeAndCreateSession({
      code: expiring.code,
      ip: "198.51.100.2",
      userAgent: "",
    });
    assert.equal(beforeExp.ok, true);

    now += 1;
    const atExp = store.verifyCodeAndCreateSession({
      code: expiring.code,
      ip: "198.51.100.2",
      userAgent: "",
    });
    assert.equal(atExp.ok, false);
    if (!atExp.ok) assert.equal(atExp.errorCode, "CODE_EXPIRED");

    // Revocation + callback firing
    const revEvents: string[] = [];
    store.onSessionRevoked((sid) => revEvents.push(sid));
    const revCode = store.issueCode();
    const sRes = store.verifyCodeAndCreateSession({
      code: revCode.code,
      ip: "198.51.100.3",
      userAgent: "Chrome/120.0 Macintosh",
    });
    assert.equal(sRes.ok, true);
    assert.equal(store.revokeCode(revCode.id, { revokeSessions: true }), true);
    if (sRes.ok) {
      assert.deepEqual(revEvents, [sRes.session.id]);
      assert.equal(store.verifySessionCookie(`${COOKIE_NAME}=${sRes.cookieValue}`), null);
    }
    const afterRev = store.verifyCodeAndCreateSession({
      code: revCode.code,
      ip: "198.51.100.3",
      userAgent: "",
    });
    assert.equal(afterRev.ok, false);
    if (!afterRev.ok) assert.equal(afterRev.errorCode, "CODE_REVOKED");

    // Rate limiting: 5 failures trigger 429 on 6th
    const attackerIp = "198.51.100.99";
    for (let i = 0; i < 5; i++) {
      const fail = store.verifyCodeAndCreateSession({
        code: "BAD0-0000",
        ip: attackerIp,
        userAgent: "",
      });
      assert.equal(fail.ok, false);
      if (!fail.ok) assert.equal(fail.status, 401);
    }
    const locked = store.verifyCodeAndCreateSession({
      code: "BAD0-0000",
      ip: attackerIp,
      userAgent: "",
    });
    assert.equal(locked.ok, false);
    if (!locked.ok) {
      assert.equal(locked.status, 429);
      assert.equal(locked.errorCode, "RATE_LIMITED");
      assert.ok((locked.retryAfterSec ?? 0) > 0);
    }

    // Window expires after 5 minutes
    now += 5 * 60_000 + 1;
    const fresh = store.issueCode();
    const unlocked = store.verifyCodeAndCreateSession({
      code: fresh.code,
      ip: attackerIp,
      userAgent: "",
    });
    assert.equal(unlocked.ok, true);

    // revokeAll clears remaining codes and sessions
    const summary = store.revokeAll();
    assert.ok(summary.revokedCodes >= 1);
    assert.ok(summary.revokedSessions >= 1);
    assert.equal(store.getPrimaryActiveCode(), null);
  });
});

describe("RemoteAccess: Pure-TS QR Encoder", () => {
  it("encodes short and long URLs into valid QR v1-v10 matrices and crisp SVG", () => {
    const shortQr = encodeQrMatrix("ABCD-EFGH");
    assert.equal(shortQr.version, 1);
    assert.equal(shortQr.size, 21);
    // Finder top-left corner and separator
    assert.equal(shortQr.modules[0][0], true);
    assert.equal(shortQr.modules[0][6], true);
    assert.equal(shortQr.modules[0][7], false);
    // Dark module
    assert.equal(shortQr.modules[shortQr.size - 8][8], true);

    const longUrl = "https://paperpi-preview-random-subdomain.trycloudflare.com/?code=ABCD-EFGH";
    const longQr = encodeQrMatrix(longUrl);
    assert.ok(longQr.version >= 4 && longQr.version <= 10);
    assert.equal(longQr.size, 21 + 4 * (longQr.version - 1));

    const v8Url = "https://example.com/" + "a".repeat(145);
    const v8Qr = encodeQrMatrix(v8Url);
    assert.ok(v8Qr.version >= 8);

    const svg = renderQrSvg(longUrl, { sizePx: 200 });
    assert.ok(svg.startsWith("<svg "));
    assert.ok(svg.includes('width="200"'));
    assert.ok(svg.includes("<path d=\"M"));
    assert.ok(svg.endsWith("</svg>"));

    assert.throws(() => renderQrSvg("x".repeat(250)), /too long/i);
  });
});

describe("RemoteAccess: Gateway Reverse Proxy, Auth & Route Guard", () => {
  it("gates unauthenticated requests, exchanges codes, streams SSE, kills revoked streams, and guards host routes", async () => {
    // 1. Create mock PaperPi upstream HTTP+SSE server
    let sseClientCount = 0;
    const upstreamServer = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/api/events") {
        sseClientCount += 1;
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        });
        res.write('data: {"type":"hello"}\n\n');
        res.on("close", () => {
          sseClientCount -= 1;
        });
        return;
      }
      if (url.pathname === "/api/echo") {
        const chunks: Buffer[] = [];
        for await (const ch of req) chunks.push(ch as Buffer);
        const bodyText = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            host: req.headers.host,
            cookie: req.headers.cookie || null,
            remoteSessionHeader: req.headers["x-paperpi-remote-session"] || null,
            body: bodyText ? JSON.parse(bodyText) : null,
          }),
        );
        return;
      }
      if (url.pathname === "/api/fs/browse") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, entries: [] }));
        return;
      }
      if (url.pathname === "/api/p/remote-access/status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ leaked: true }));
        return;
      }
      if (url.pathname === "/redirect-test") {
        res.writeHead(302, { Location: `http://127.0.0.1:${upstreamPort}/target` });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<html><body>PaperPi OK ${url.pathname}</body></html>`);
    });

    await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", resolve));
    const upstreamPort = (upstreamServer.address() as { port: number }).port;
    cleanupCallbacks.push(
      () =>
        new Promise<void>((resolve) => {
          (upstreamServer as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
          upstreamServer.close(() => resolve());
        }),
    );

    // 2. Start RemoteGateway
    const authStore = new RemoteAuthStore();
    let protectHostRoutes = true;
    const gateway = new RemoteGateway({
      authStore,
      host: "127.0.0.1",
      port: 0,
      resolveUpstream: () => new URL(`http://127.0.0.1:${upstreamPort}`),
      getSettings: () => ({ sessionTtlMinutes: 120, protectHostRoutes }),
    });
    const bound = await gateway.start();
    cleanupCallbacks.push(() => gateway.stop());
    const base = bound.url;

    // Open-redirect protection helper
    assert.equal(sanitizeNextPath("//evil.com"), "/");
    assert.equal(sanitizeNextPath("/\\evil.com"), "/");
    assert.equal(sanitizeNextPath("/__paperpi_auth/login"), "/");
    assert.equal(sanitizeNextPath("/write?file=main.tex"), "/write?file=main.tex");

    // Unauthenticated HTML page redirects to auth gate
    const unauthPage = await fetch(`${base}/write?doc=1`, {
      headers: { Accept: "text/html" },
      redirect: "manual",
    });
    assert.equal(unauthPage.status, 302);
    assert.equal(
      unauthPage.headers.get("location"),
      "/__paperpi_auth/login?next=%2Fwrite%3Fdoc%3D1",
    );

    // Unauthenticated API returns 401 JSON
    const unauthApi = await fetch(`${base}/api/echo`);
    assert.equal(unauthApi.status, 401);
    const unauthJson = (await unauthApi.json()) as { code: string };
    assert.equal(unauthJson.code, "REMOTE_AUTH_REQUIRED");

    // Login page renders warm-paper HTML with open-redirect sanitized
    const loginHtml = await (await fetch(`${base}/__paperpi_auth/login?next=//evil.com`)).text();
    assert.ok(loginHtml.includes("PaperPi Remote"));
    assert.ok(loginHtml.includes('value="/"'));

    // Issue code and test magic-link exchange
    const code1 = authStore.issueCode({ label: "MagicLinkTest" });
    const magicRes = await fetch(
      `${base}/?code=${encodeURIComponent(code1.code)}&view=read`,
      { redirect: "manual" },
    );
    assert.equal(magicRes.status, 302);
    assert.equal(magicRes.headers.get("location"), "/?view=read");
    assert.equal(magicRes.headers.get("referrer-policy"), "no-referrer");
    const setCookie1 = magicRes.headers.get("set-cookie") || "";
    assert.ok(setCookie1.includes(`${COOKIE_NAME}=`));
    assert.ok(setCookie1.includes("HttpOnly"));
    assert.ok(setCookie1.includes("SameSite=Lax"));
    assert.ok(!setCookie1.includes("; Secure")); // plain HTTP

    // HTTPS proxy header triggers Secure cookie flag
    const codeHttps = authStore.issueCode();
    const verifyHttps = await fetch(`${base}/__paperpi_auth/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Forwarded-Proto": "https",
      },
      body: JSON.stringify({ code: codeHttps.code, next: "//evil.com" }),
    });
    assert.equal(verifyHttps.status, 200);
    const verifyBody = (await verifyHttps.json()) as {
      ok: boolean;
      redirectTo: string;
      session: { id: string };
    };
    assert.equal(verifyBody.ok, true);
    assert.equal(verifyBody.redirectTo, "/");
    const cookieHeader = (verifyHttps.headers.get("set-cookie") || "").split(";")[0];
    assert.ok((verifyHttps.headers.get("set-cookie") || "").includes("; Secure"));

    // Authenticated POST proxying: Host rewritten, remote session cookie stripped
    const echoRes = await fetch(`${base}/api/echo`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${cookieHeader}; other_cookie=keepme`,
      },
      body: JSON.stringify({ ping: "pong" }),
    });
    assert.equal(echoRes.status, 200);
    const echoJson = (await echoRes.json()) as {
      ok: boolean;
      host: string;
      cookie: string;
      remoteSessionHeader: string;
      body: { ping: string };
    };
    assert.equal(echoJson.host, `127.0.0.1:${upstreamPort}`);
    assert.equal(echoJson.cookie, "other_cookie=keepme");
    assert.equal(echoJson.remoteSessionHeader, verifyBody.session.id);
    assert.deepEqual(echoJson.body, { ping: "pong" });

    // Upstream redirect Location origin rewrite
    const redirRes = await fetch(`${base}/redirect-test`, {
      headers: { Cookie: cookieHeader },
      redirect: "manual",
    });
    assert.equal(redirRes.status, 302);
    assert.equal(redirRes.headers.get("location"), "/target");

    // Protected routes check
    assert.equal(isHostProtectedRoute("GET", "/api/p/remote-access/status", false).blocked, true);
    const blockedSelfJson = await fetch(`${base}/api/p/remote-access/status`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(blockedSelfJson.status, 403);

    const blockedSelfHtml = await fetch(`${base}/api/p/remote-access/ui/index.html`, {
      headers: { Cookie: cookieHeader, Accept: "text/html" },
    });
    assert.equal(blockedSelfHtml.status, 403);
    assert.ok((await blockedSelfHtml.text()).includes("403 · Host Only"));

    const blockedHostRoute = await fetch(`${base}/api/fs/browse`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(blockedHostRoute.status, 403);

    protectHostRoutes = false;
    const allowedBrowse = await fetch(`${base}/api/fs/browse`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(allowedBrowse.status, 200);
    // remote-access control plane stays blocked even when protectHostRoutes=false
    const stillBlockedSelf = await fetch(`${base}/api/p/remote-access/status`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(stillBlockedSelf.status, 403);

    // Live SSE streaming + immediate termination on session revocation
    const sseRes = await fetch(`${base}/api/events`, {
      headers: { Cookie: cookieHeader, Accept: "text/event-stream" },
    });
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers.get("x-accel-buffering"), "no");
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const firstText = new TextDecoder().decode(firstChunk.value);
    assert.ok(firstText.includes('"hello"'));
    assert.equal(sseClientCount, 1);

    // Revoking session immediately closes the SSE stream
    assert.equal(authStore.revokeSession(verifyBody.session.id), true);
    const nextChunk = await reader.read();
    assert.equal(nextChunk.done, true);

    // Logout revokes magic-link session too
    const magicCookie = setCookie1.split(";")[0];
    const logoutRes = await fetch(`${base}/__paperpi_auth/logout`, {
      method: "POST",
      headers: { Cookie: magicCookie, Accept: "application/json" },
    });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await fetch(`${base}/api/echo`, {
      headers: { Cookie: magicCookie },
    });
    assert.equal(afterLogout.status, 401);
  });
});

describe("RemoteAccess: PluginHost Integration & Zero-Coupling", () => {
  it("loads in PluginHost, serves UI/QR/codes, starts LAN gateway, and disposes cleanly", async () => {
    const fakeWs = await makeTempDir("paperpi-remote-ws-");
    const realRoot = path.resolve(import.meta.dirname, "..");

    // Mock upstream target so plugin start/gateway proxy works E2E
    const mockUpstream = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ upstreamOk: true, path: req.url }));
    });
    await new Promise<void>((resolve) => mockUpstream.listen(0, "127.0.0.1", resolve));
    const mockPort = (mockUpstream.address() as { port: number }).port;
    cleanupCallbacks.push(
      () =>
        new Promise<void>((resolve) => {
          (mockUpstream as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
          mockUpstream.close(() => resolve());
        }),
    );

    const prevStateDir = process.env.PAPERPI_STATE_DIR;
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-state-");
    cleanupCallbacks.push(() => {
      if (prevStateDir === undefined) delete process.env.PAPERPI_STATE_DIR;
      else process.env.PAPERPI_STATE_DIR = prevStateDir;
    });

    const config = new ConfigStore(realRoot, fakeWs);
    const eventBus = new EventBus();
    const workspace = new WorkspaceService(fakeWs, eventBus, () => {});
    const host = new PluginHost({
      repoRoot: realRoot,
      config,
      eventBus,
      workspace,
      pushClientEvent: () => {},
    });
    cleanupCallbacks.push(() => host.disposeAll());

    await host.loadAll();
    const remotePlugin = host.listPlugins().find((p) => p.id === "remote-access");
    assert.ok(remotePlugin, "remote-access plugin should load");
    assert.equal(remotePlugin.enabled, true);
    assert.equal(remotePlugin.kind, "pi-upgraded");
    assert.ok(remotePlugin.tools.some((t) => t.name === "remote_access_start"));
    assert.ok(remotePlugin.tools.some((t) => t.name === "remote_access_issue_code"));

    const ui = host.getUIContributions();
    assert.ok(ui.workspaceBlocks.some((b) => b.id === "remote"));
    assert.ok(
      ui.statusPills.some(
        (p) => p.pluginId === "remote-access" && p.id === "remote-status" && p.label === "Remote · Off",
      ),
    );
    assert.equal(ui.resolvedLocale?.textOverrides?.["Remote"], "远程访问");

    // Verify UI static view & QR endpoint
    const uiRes = await host.dispatchRoute({
      pluginId: "remote-access",
      method: "GET",
      subPath: "/ui/index.html",
      query: {},
      body: undefined,
      rawRequest: new Request("http://localhost/api/p/remote-access/ui/index.html"),
    });
    assert.equal(uiRes.status, 200);
    assert.ok((await uiRes.text()).includes("/api/surface-i18n.js"));

    // Start in lan-direct mode on ephemeral port pointing to mockUpstream
    const startRes = await host.dispatchRoute({
      pluginId: "remote-access",
      method: "POST",
      subPath: "/start",
      query: {},
      body: {
        provider: "lan-direct",
        gatewayPort: 0,
        upstreamUrl: `http://127.0.0.1:${mockPort}`,
        persist: false,
      },
      rawRequest: new Request("http://localhost/api/p/remote-access/start", { method: "POST" }),
    });
    assert.equal(startRes.status, 200);
    const startJson = (await startRes.json()) as {
      running: boolean;
      gateway: { listening: boolean; url: string };
      primaryCode: { id: string; code: string; ttlMinutes: number };
      magicLink: string;
    };
    assert.equal(startJson.running, true);
    assert.equal(startJson.gateway.listening, true);
    assert.equal(startJson.primaryCode.ttlMinutes, 10);
    assert.ok(startJson.magicLink.includes(encodeURIComponent(startJson.primaryCode.code)));

    // QR SVG renders magic link cleanly
    const qrRes = await host.dispatchRoute({
      pluginId: "remote-access",
      method: "GET",
      subPath: "/qr",
      query: { mode: "magic" },
      body: undefined,
      rawRequest: new Request("http://localhost/api/p/remote-access/qr?mode=magic"),
    });
    assert.equal(qrRes.status, 200);
    assert.ok((qrRes.headers.get("content-type") || "").includes("image/svg+xml"));
    assert.ok((await qrRes.text()).includes("<svg "));

    // Visitor authenticates against live gateway using issued code
    const authRes = await fetch(`${startJson.gateway.url}/__paperpi_auth/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ code: startJson.primaryCode.code }),
    });
    assert.equal(authRes.status, 200);
    const visitorCookie = (authRes.headers.get("set-cookie") || "").split(";")[0];

    const proxiedGetWs = await fetch(`${startJson.gateway.url}/api/workspace`, {
      headers: { Cookie: visitorCookie },
    });
    // GET /api/workspace is allowed for remote UI bootstrapping
    assert.equal(proxiedGetWs.status, 200);

    const proxiedPostWs = await fetch(`${startJson.gateway.url}/api/workspace`, {
      method: "POST",
      headers: { Cookie: visitorCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/tmp" }),
    });
    // POST /api/workspace is blocked by protectHostRoutes=true
    assert.equal(proxiedPostWs.status, 403);

    const proxiedFiles = await fetch(`${startJson.gateway.url}/api/files`, {
      headers: { Cookie: visitorCookie },
    });
    assert.equal(proxiedFiles.status, 200);
    const filesJson = (await proxiedFiles.json()) as { upstreamOk: boolean };
    assert.equal(filesJson.upstreamOk, true);

    // Status shows 1 active visitor session; kick it via plugin route
    const statusRes = await host.dispatchRoute({
      pluginId: "remote-access",
      method: "GET",
      subPath: "/status",
      query: {},
      body: undefined,
      rawRequest: new Request("http://localhost/api/p/remote-access/status"),
    });
    const statusJson = (await statusRes.json()) as {
      activeSessionCount: number;
      sessions: Array<{ id: string }>;
    };
    assert.equal(statusJson.activeSessionCount, 1);

    const kickRes = await host.dispatchRoute({
      pluginId: "remote-access",
      method: "DELETE",
      subPath: `/sessions/${statusJson.sessions[0].id}`,
      query: {},
      body: undefined,
      rawRequest: new Request("http://localhost/api/p/remote-access/sessions/x", {
        method: "DELETE",
      }),
    });
    assert.equal(kickRes.status, 200);

    const kickedAccess = await fetch(`${startJson.gateway.url}/api/files`, {
      headers: { Cookie: visitorCookie },
    });
    assert.equal(kickedAccess.status, 401);

    // Disable plugin -> cleanly tears down gateway without throwing
    await host.deactivatePlugin("remote-access");
    await assert.rejects(() => fetch(`${startJson.gateway.url}/__paperpi_auth/session`));

    // Verify cloudflared detector returns well-formed structure
    const cf = detectCloudflared();
    assert.equal(typeof cf.detected, "boolean");

    // Verify zero cross-plugin or kernel imports inside plugins/remote-access
    const pluginFiles = fs
      .readdirSync(path.join(realRoot, "plugins", "remote-access"))
      .filter((f) => /\.(ts|js)$/.test(f));
    for (const file of pluginFiles) {
      const src = fs.readFileSync(
        path.join(realRoot, "plugins", "remote-access", file),
        "utf8",
      );
      assert.ok(!/from\s+["']\.\.\/\.\.\/kernel\//.test(src));
      assert.ok(!/from\s+["']\.\.\/[a-z]/.test(src));
    }
  });

  it("parses localhost.run / Pinggy URLs, detects Cloudflare 429, strips ANSI, and detects ssh", () => {
    assert.equal(stripAnsi("\x1b[7mhello\x1b[0m\r"), "hello");
    assert.equal(
      isCloudflareRateLimitError(
        "quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed",
      ),
      true,
    );
    assert.equal(isCloudflareRateLimitError("tunnel registered successfully"), false);

    // localhost.run CloudEvent JSON + plain URL + ignore admin/docs links
    assert.equal(
      extractLocalhostRunUrl(
        JSON.stringify({
          type: "run.localhost.tunnel.registered",
          data: { address: "0c618ad253d923.app.lhr.life", message: "https://0c618ad253d923.app.lhr.life" },
        }),
      ),
      "https://0c618ad253d923.app.lhr.life",
    );
    assert.equal(
      extractLocalhostRunUrl("tunneled with tls termination, https://abc123.lhr.life"),
      "https://abc123.lhr.life",
    );
    assert.equal(
      extractLocalhostRunUrl("To set up and manage custom domains go to https://admin.localhost.run/"),
      null,
    );
    assert.equal(
      extractLocalhostRunUrl("See https://localhost.run/docs/custom-domains"),
      null,
    );

    // Pinggy URLs + ignore dashboard link
    assert.equal(
      extractPinggyUrl("  https://lcgfi-39-157-81-230.run.pinggy-free.link  "),
      "https://lcgfi-39-157-81-230.run.pinggy-free.link",
    );
    assert.equal(
      extractPinggyUrl("https://wapsv-39-157-81-230.free.pinggy.net"),
      "https://wapsv-39-157-81-230.free.pinggy.net",
    );
    assert.equal(
      extractPinggyUrl("Upgrade to Pinggy Pro: https://dashboard.pinggy.io"),
      null,
    );

    const ssh = detectSsh();
    assert.equal(typeof ssh.detected, "boolean");
    if (ssh.detected) {
      assert.ok(ssh.path);
    }
  });

  it("activates and operates safely when no workspace is open (workspaceRoot = null)", async () => {
    const realRoot = path.resolve(import.meta.dirname, "..");
    const prevStateDir = process.env.PAPERPI_STATE_DIR;
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-null-ws-state-");
    cleanupCallbacks.push(() => {
      if (prevStateDir === undefined) delete process.env.PAPERPI_STATE_DIR;
      else process.env.PAPERPI_STATE_DIR = prevStateDir;
    });

    const config = new ConfigStore(realRoot, null);
    const eventBus = new EventBus();
    const workspace = new WorkspaceService(null, eventBus, () => {});
    const host = new PluginHost({
      repoRoot: realRoot,
      config,
      eventBus,
      workspace,
      pushClientEvent: () => {},
    });
    cleanupCallbacks.push(() => host.disposeAll());

    await host.loadAll();
    const plugin = host.listPlugins().find((p) => p.id === "remote-access");
    assert.ok(plugin);
    assert.equal(plugin.enabled, true);

    const codeRes = await host.dispatchRoute({
      pluginId: "remote-access",
      method: "POST",
      subPath: "/codes",
      query: {},
      body: { label: "NullWS" },
      rawRequest: new Request("http://localhost/api/p/remote-access/codes", {
        method: "POST",
      }),
    });
    assert.equal(codeRes.status, 201);
    const codeJson = (await codeRes.json()) as {
      ok: boolean;
      code: { code: string; ttlMinutes: number };
    };
    assert.equal(codeJson.ok, true);
    assert.equal(codeJson.code.ttlMinutes, 10);
  });
});
