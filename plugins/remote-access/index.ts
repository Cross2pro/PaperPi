import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  definePaperPiSurface,
  type PluginContext,
  type RemoteAccessService,
  type RemoteAuthorizePayload,
  type RemoteSessionView,
  type StatusPillContribution,
} from "../../sdk/index.ts";
import {
  DEFAULT_CODE_TTL_MINUTES,
  DEFAULT_SESSION_TTL_MINUTES,
  RemoteAuthStore,
  type RemoteSessionPublicView,
  type RemoteSessionRecord,
} from "./auth-store.ts";
import { RemoteGateway } from "./gateway.ts";
import { REMOTE_ACCESS_ZH_CN } from "./i18n.ts";
import { renderQrSvg } from "./qr.ts";
import {
  detectCloudflared,
  extractCloudflareToken,
  isMaskedTokenPlaceholder,
  maskTunnelToken,
  TunnelManager,
  type TunnelBinaryInfo,
  type TunnelProvider,
  type TunnelStatusSnapshot,
} from "./tunnel.ts";

export interface RemoteAccessSettings {
  provider: TunnelProvider;
  codeTtlMinutes: number;
  sessionTtlMinutes: number;
  gatewayPort: number;
  protectHostRoutes: boolean;
  customPublicUrl: string;
  tunnelToken: string;
  upstreamUrl: string;
}

export interface RemoteStartOverrides extends Partial<RemoteAccessSettings> {
  persist?: boolean;
  clearTunnelToken?: boolean;
}

const VALID_PROVIDERS = new Set<TunnelProvider>([
  "cloudflared-named",
  "cloudflared",
]);

function getGlobalStateFilePath(): string {
  const stateDir =
    process.env.PAPERPI_STATE_DIR?.trim() || path.join(os.homedir(), ".paperpi");
  return path.join(path.resolve(stateDir), "remote-access.json");
}

function loadGlobalRemoteSettings(): Record<string, unknown> {
  const filePath = getGlobalStateFilePath();
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function saveGlobalRemoteSettings(settings: RemoteAccessSettings): void {
  const filePath = getGlobalStateFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(settings, null, 2) + "\n", {
    mode: 0o600,
  });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore chmod errors on unsupported filesystems
  }
}

function getDefaultGatewayPort(): number {
  const raw = process.env.PAPERPI_REMOTE_GATEWAY_PORT?.trim();
  if (raw) {
    const num = Number(raw);
    if (Number.isFinite(num) && num >= 1 && num <= 65535) {
      return Math.round(num);
    }
  }
  return 8790;
}

function parseClampedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function normalizeSettings(raw: Record<string, unknown>): RemoteAccessSettings {
  const rawProvider = String(raw.provider || "cloudflared-named") as TunnelProvider;
  const provider: TunnelProvider = VALID_PROVIDERS.has(rawProvider)
    ? rawProvider
    : "cloudflared-named";

  const rawToken =
    typeof raw.tunnelToken === "string" ? raw.tunnelToken.trim() : "";
  const tunnelToken =
    rawToken && !isMaskedTokenPlaceholder(rawToken)
      ? extractCloudflareToken(rawToken)
      : "";

  return {
    provider,
    codeTtlMinutes: parseClampedInt(
      raw.codeTtlMinutes,
      DEFAULT_CODE_TTL_MINUTES,
      1,
      1440,
    ),
    sessionTtlMinutes: parseClampedInt(
      raw.sessionTtlMinutes,
      DEFAULT_SESSION_TTL_MINUTES,
      5,
      10080,
    ),
    gatewayPort:
      raw.gatewayPort === 0 || raw.gatewayPort === "0"
        ? 0
        : parseClampedInt(raw.gatewayPort, getDefaultGatewayPort(), 1, 65535),
    protectHostRoutes:
      raw.protectHostRoutes !== undefined
        ? Boolean(raw.protectHostRoutes)
        : true,
    customPublicUrl:
      typeof raw.customPublicUrl === "string"
        ? raw.customPublicUrl.trim().replace(/\/+$/, "")
        : "",
    tunnelToken,
    upstreamUrl:
      typeof raw.upstreamUrl === "string" ? raw.upstreamUrl.trim() : "",
  };
}

function prepareSettingsPatch(
  rawPatch: Record<string, unknown>,
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};

  if (
    typeof rawPatch.provider === "string" &&
    VALID_PROVIDERS.has(rawPatch.provider as TunnelProvider)
  ) {
    clean.provider = rawPatch.provider;
  }
  if (rawPatch.codeTtlMinutes !== undefined) {
    clean.codeTtlMinutes = parseClampedInt(
      rawPatch.codeTtlMinutes,
      DEFAULT_CODE_TTL_MINUTES,
      1,
      1440,
    );
  }
  if (rawPatch.sessionTtlMinutes !== undefined) {
    clean.sessionTtlMinutes = parseClampedInt(
      rawPatch.sessionTtlMinutes,
      DEFAULT_SESSION_TTL_MINUTES,
      5,
      10080,
    );
  }
  if (rawPatch.gatewayPort !== undefined) {
    clean.gatewayPort =
      rawPatch.gatewayPort === 0 || rawPatch.gatewayPort === "0"
        ? 0
        : parseClampedInt(rawPatch.gatewayPort, getDefaultGatewayPort(), 1, 65535);
  }
  if (rawPatch.protectHostRoutes !== undefined) {
    clean.protectHostRoutes = Boolean(rawPatch.protectHostRoutes);
  }
  if (typeof rawPatch.customPublicUrl === "string") {
    clean.customPublicUrl = rawPatch.customPublicUrl.trim().replace(/\/+$/, "");
  }
  if (typeof rawPatch.upstreamUrl === "string") {
    clean.upstreamUrl = rawPatch.upstreamUrl.trim();
  }

  if (rawPatch.clearTunnelToken === true) {
    clean.tunnelToken = "";
  } else if (typeof rawPatch.tunnelToken === "string") {
    const rawTok = rawPatch.tunnelToken.trim();
    if (rawTok && !isMaskedTokenPlaceholder(rawTok)) {
      const extracted = extractCloudflareToken(rawTok);
      if (extracted) {
        clean.tunnelToken = extracted;
      }
    }
  }

  return clean;
}

function probeTcp(host: string, port: number, timeoutMs = 150): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
  });
}

class RemoteAccessController {
  readonly authStore = new RemoteAuthStore();
  readonly tunnel = new TunnelManager();

  private gateway: RemoteGateway | null = null;
  private ctx: PluginContext | null = null;
  private updatePillFn:
    | ((id: string, patch: Partial<Omit<StatusPillContribution, "id">>) => void)
    | null = null;
  private cloudflaredInfo: TunnelBinaryInfo = detectCloudflared();
  private activeUpstreamLabel = `http://127.0.0.1:${process.env.PORT || 3001}`;
  private pruneTimer: NodeJS.Timeout | null = null;

  attachSurface(
    ctx: PluginContext,
    updatePill: (
      id: string,
      patch: Partial<Omit<StatusPillContribution, "id">>,
    ) => void,
  ): void {
    this.ctx = ctx;
    this.updatePillFn = updatePill;
    this.cloudflaredInfo = detectCloudflared();

    // One-time read-only migration if an older workspace config holds a real token
    const globalRaw = loadGlobalRemoteSettings();
    const wsRaw = ctx.getPluginSettings<Record<string, unknown>>();
    if (
      !globalRaw.tunnelToken &&
      typeof wsRaw.tunnelToken === "string" &&
      wsRaw.tunnelToken.trim() &&
      !isMaskedTokenPlaceholder(wsRaw.tunnelToken)
    ) {
      const migrated = normalizeSettings({ ...wsRaw, ...globalRaw, tunnelToken: wsRaw.tunnelToken });
      saveGlobalRemoteSettings(migrated);
    }

    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
    }
    this.pruneTimer = setInterval(() => {
      this.authStore.pruneExpired();
      this.syncStatusPill();
    }, 15_000);
    this.pruneTimer.unref?.();

    this.unsubRevoked?.();
    this.unsubRevoked = this.authStore.onSessionRevoked((sessionId) => {
      void this.ctx?.emitEvent("remote:session-revoked", { sessionId });
    });

    this.syncStatusPill();
  }

  private unsubRevoked: (() => void) | null = null;

  /** Public, cookie-free view handed to collaborating plugins. */
  toSessionView(
    s: RemoteSessionPublicView | RemoteSessionRecord,
  ): RemoteSessionView {
    const now = Date.now();
    return {
      id: s.id,
      codeId: s.codeId,
      codeLabel: s.codeLabel,
      deviceLabel: s.deviceLabel,
      ip: s.ip,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      active: !s.revoked && now < s.expiresAt,
    };
  }

  /** Runs the open `remote:authorize` pipe. Restrictive-only; fails closed on pipe errors. */
  async runAuthorizePipe(info: {
    method: string;
    pathname: string;
    search: string;
    session: RemoteSessionRecord;
  }): Promise<
    | { denied: false }
    | { denied: true; status: number; reason: string; code: string }
  > {
    if (!this.ctx) return { denied: false };
    try {
      const payload = await this.ctx.runPipe<RemoteAuthorizePayload>(
        "remote:authorize",
        {
          method: info.method,
          pathname: info.pathname,
          search: info.search,
          session: this.toSessionView(info.session),
          denials: [],
        },
      );
      const denial = Array.isArray(payload?.denials) ? payload.denials[0] : null;
      if (denial) {
        return {
          denied: true,
          status: denial.status && denial.status >= 400 ? denial.status : 403,
          reason: denial.reason || "Denied by a collaboration policy.",
          code: denial.code || "REMOTE_POLICY_DENIED",
        };
      }
      return { denied: false };
    } catch (err) {
      return {
        denied: true,
        status: 503,
        reason: `Authorization policy failed: ${err instanceof Error ? err.message : String(err)}`,
        code: "REMOTE_POLICY_ERROR",
      };
    }
  }

  buildService(): RemoteAccessService {
    return {
      getStatus: () => ({
        running: this.tunnel.getSnapshot().state === "running",
        baseUrl: this.getBaseAccessUrl(),
      }),
      issueCode: (opts) => {
        const settings = this.readSettings();
        const rec = this.authStore.issueCode({
          ttlMinutes: opts?.ttlMinutes ?? settings.codeTtlMinutes,
          maxUses: opts?.maxUses ?? null,
          label: opts?.label,
        });
        this.pushStatusUpdate();
        const baseUrl = this.getBaseAccessUrl();
        return {
          id: rec.id,
          code: rec.code,
          label: rec.label,
          expiresAt: rec.expiresAt,
          maxUses: rec.maxUses,
          magicLink: baseUrl
            ? `${baseUrl}/?code=${encodeURIComponent(rec.code)}`
            : null,
        };
      },
      revokeCode: (codeId, opts) => {
        const ok = this.authStore.revokeCode(codeId, opts);
        if (ok) this.pushStatusUpdate();
        return ok;
      },
      getSession: (sessionId) => {
        const found = this.authStore
          .listSessions()
          .find((s) => s.id === sessionId);
        return found ? this.toSessionView(found) : null;
      },
      listSessions: () =>
        this.authStore.listSessions().map((s) => this.toSessionView(s)),
      revokeSession: (sessionId) => {
        const ok = this.authStore.revokeSession(sessionId);
        if (ok) this.pushStatusUpdate();
        return ok;
      },
    };
  }

  notifySessionOpened(session: RemoteSessionRecord): void {
    void this.ctx?.emitEvent("remote:session-opened", {
      session: this.toSessionView(session),
    });
  }

  readSettings(): RemoteAccessSettings {
    const globalRaw = loadGlobalRemoteSettings();
    const wsRaw = this.ctx
      ? this.ctx.getPluginSettings<Record<string, unknown>>()
      : {};
    const merged: Record<string, unknown> = {
      ...globalRaw,
      ...wsRaw,
      // Token always prefers global store (~/.paperpi/remote-access.json)
      tunnelToken:
        typeof globalRaw.tunnelToken === "string" && globalRaw.tunnelToken.trim()
          ? globalRaw.tunnelToken
          : wsRaw.tunnelToken,
    };
    return normalizeSettings(merged);
  }

  async updateSettings(
    rawPatch: Record<string, unknown>,
    opts?: { syncWorkspace?: boolean },
  ): Promise<RemoteAccessSettings> {
    const cleanPatch = prepareSettingsPatch(rawPatch);
    const current = this.readSettings();
    const updated = normalizeSettings({
      ...current,
      ...cleanPatch,
    });

    saveGlobalRemoteSettings(updated);

    if (this.ctx && opts?.syncWorkspace !== false) {
      // Sync only non-secret settings to workspace config (never persist tunnelToken into project files)
      const nonSecretSync: Record<string, unknown> = {};
      for (const key of [
        "provider",
        "codeTtlMinutes",
        "sessionTtlMinutes",
        "gatewayPort",
        "protectHostRoutes",
        "customPublicUrl",
      ] as const) {
        if (key in cleanPatch) {
          nonSecretSync[key] = updated[key];
        }
      }
      if (Object.keys(nonSecretSync).length > 0) {
        await this.ctx.setPluginSettings(nonSecretSync);
      }
    }

    this.pushStatusUpdate();
    return updated;
  }

  private buildStatusPillPatch(): Partial<Omit<StatusPillContribution, "id">> {
    const snap = this.tunnel.getSnapshot();
    const activeSessions = this.authStore
      .listSessions()
      .filter((s) => s.active).length;

    if (snap.state === "starting") {
      return {
        label: "Remote · Starting…",
        tone: "neutral",
        tooltip: "Starting Cloudflare tunnel and auth gateway…",
      };
    }
    if (snap.state === "running") {
      return {
        label:
          activeSessions > 0
            ? `Remote · Public (${activeSessions})`
            : "Remote · Public",
        tone: "ok",
        tooltip: snap.publicUrl
          ? `Public URL: ${snap.publicUrl}`
          : "Cloudflare Tunnel active",
      };
    }
    if (snap.state === "error") {
      return {
        label: "Remote · Error",
        tone: "error",
        tooltip: snap.error || "Cloudflare tunnel error",
      };
    }
    return {
      label: "Remote · Off",
      tone: "neutral",
      tooltip: "Public remote access is off (open Remote tab to start)",
    };
  }

  syncStatusPill(): void {
    if (!this.updatePillFn) return;
    this.updatePillFn("remote-status", this.buildStatusPillPatch());
  }

  pushStatusUpdate(): void {
    this.syncStatusPill();
    this.ctx?.pushClientEvent("remote-access:status", this.getStatusPayload());
  }

  private async resolveUpstreamStrategy(
    explicitUpstream: string,
  ): Promise<{ label: string; resolver: (reqPathWithQuery: string) => URL }> {
    const defaultKernelOrigin = `http://127.0.0.1:${process.env.PORT || 3001}`;
    if (explicitUpstream) {
      const fixed = new URL(explicitUpstream);
      return {
        label: fixed.origin,
        resolver: () => fixed,
      };
    }

    const apiUpstream = new URL(defaultKernelOrigin);
    const disableViteProxy =
      process.env.PAPERPI_DISABLE_VITE_PROXY === "1" ||
      process.env.PAPERPI_DISABLE_VITE_PROXY === "true" ||
      process.env.PAPERPI_ENV?.trim().toLowerCase() === "release";

    if (disableViteProxy) {
      return {
        label: apiUpstream.origin,
        resolver: () => apiUpstream,
      };
    }

    const vitePort = Number(process.env.PAPERPI_VITE_PORT || 5173);
    const viteAlive =
      Number.isFinite(vitePort) && vitePort > 0
        ? await probeTcp("127.0.0.1", vitePort, 150)
        : false;

    if (viteAlive) {
      const webUpstream = new URL(`http://127.0.0.1:${vitePort}`);
      return {
        label: `${webUpstream.origin} (Vite) + ${apiUpstream.origin} (API)`,
        resolver: (reqPathWithQuery: string) =>
          reqPathWithQuery.startsWith("/api/") ? apiUpstream : webUpstream,
      };
    }

    return {
      label: apiUpstream.origin,
      resolver: () => apiUpstream,
    };
  }

  async start(overrides?: RemoteStartOverrides) {
    const sanitizedOverrides = overrides
      ? prepareSettingsPatch(overrides as Record<string, unknown>)
      : {};

    if (
      overrides?.persist !== false &&
      Object.keys(sanitizedOverrides).length > 0
    ) {
      await this.updateSettings(sanitizedOverrides);
    }

    const baseSettings = this.readSettings();
    const effective = normalizeSettings({
      ...baseSettings,
      ...sanitizedOverrides,
    });

    await this.stop({ revokeSessions: false });

    const upstream = await this.resolveUpstreamStrategy(effective.upstreamUrl);
    this.activeUpstreamLabel = upstream.label;

    const gateway = new RemoteGateway({
      authStore: this.authStore,
      host: "127.0.0.1",
      port: effective.gatewayPort,
      fallbackToEphemeral: effective.provider === "cloudflared",
      resolveUpstream: upstream.resolver,
      getSettings: () => {
        const cur = this.readSettings();
        return {
          sessionTtlMinutes:
            typeof sanitizedOverrides.sessionTtlMinutes === "number"
              ? sanitizedOverrides.sessionTtlMinutes
              : cur.sessionTtlMinutes,
          protectHostRoutes:
            typeof sanitizedOverrides.protectHostRoutes === "boolean"
              ? sanitizedOverrides.protectHostRoutes
              : cur.protectHostRoutes,
        };
      },
      onSessionActivity: () => {
        this.pushStatusUpdate();
      },
      authorizeRequest: (info) => this.runAuthorizePipe(info),
      onSessionOpened: (session) => this.notifySessionOpened(session),
    });

    const bound = await gateway.start();
    this.gateway = gateway;

    this.updatePillFn?.("remote-status", {
      label: "Remote · Starting…",
      tone: "neutral",
      tooltip: "Starting Cloudflare tunnel and auth gateway…",
    });

    try {
      await this.tunnel.start({
        provider: effective.provider,
        localPort: bound.port,
        customPublicUrl: effective.customPublicUrl,
        tunnelToken: effective.tunnelToken,
        onUpdate: () => {
          this.pushStatusUpdate();
        },
      });
    } catch (err) {
      await gateway.stop();
      if (this.gateway === gateway) {
        this.gateway = null;
      }
      this.pushStatusUpdate();
      throw err;
    }

    if (!this.authStore.getPrimaryActiveCode()) {
      this.authStore.issueCode({
        ttlMinutes: effective.codeTtlMinutes,
        label: "Auto",
      });
    }

    this.pushStatusUpdate();
    return this.getStatusPayload();
  }

  async stop(opts?: { revokeSessions?: boolean }) {
    await this.tunnel.stop();
    if (this.gateway) {
      await this.gateway.stop();
      this.gateway = null;
    }
    if (opts?.revokeSessions) {
      this.authStore.revokeAll();
    }
    this.pushStatusUpdate();
    return this.getStatusPayload();
  }

  detachEvents(): void {
    this.unsubRevoked?.();
    this.unsubRevoked = null;
  }

  async dispose(): Promise<void> {
    this.detachEvents();
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    await this.tunnel.stop();
    if (this.gateway) {
      await this.gateway.stop();
      this.gateway = null;
    }
    this.updatePillFn = null;
    this.ctx = null;
  }

  getBaseAccessUrl(tunnelSnap?: TunnelStatusSnapshot): string | null {
    const snap = tunnelSnap ?? this.tunnel.getSnapshot();
    const gw = this.gateway?.getAddress();
    return snap.publicUrl || gw?.url || null;
  }

  getStatusPayload() {
    this.authStore.pruneExpired();
    const settings = this.readSettings();
    const tunnelSnap = this.tunnel.getSnapshot();
    const gatewayAddr = this.gateway?.getAddress() ?? {
      listening: false,
      host: null,
      port: null,
      url: null,
    };
    const codes = this.authStore.listCodes();
    const primaryCode = this.authStore.getPrimaryActiveCode();
    const sessions = this.authStore.listSessions();
    const activeSessionCount = sessions.filter((s) => s.active).length;
    const baseUrl = this.getBaseAccessUrl(tunnelSnap);
    const magicLink =
      primaryCode && baseUrl
        ? `${baseUrl}/?code=${encodeURIComponent(primaryCode.code)}`
        : null;

    return {
      running: tunnelSnap.state === "running",
      tunnel: tunnelSnap,
      gateway: gatewayAddr,
      upstream: this.activeUpstreamLabel,
      environment: {
        cloudflared: this.cloudflaredInfo,
      },
      settings: {
        provider: settings.provider,
        codeTtlMinutes: settings.codeTtlMinutes,
        sessionTtlMinutes: settings.sessionTtlMinutes,
        gatewayPort: settings.gatewayPort,
        protectHostRoutes: settings.protectHostRoutes,
        customPublicUrl: settings.customPublicUrl,
        maskedTunnelToken: maskTunnelToken(settings.tunnelToken),
        hasTunnelToken: Boolean(settings.tunnelToken),
        upstreamUrl: settings.upstreamUrl,
      },
      codes,
      primaryCode,
      magicLink,
      sessions,
      activeSessionCount,
    };
  }
}

let sharedController: RemoteAccessController | null = null;

function getController(): RemoteAccessController {
  if (!sharedController) {
    sharedController = new RemoteAccessController();
  }
  return sharedController;
}

// Level 0: Standard Pi Extension (works standalone in `pi` CLI)
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "remote_access_status",
    label: "Remote Access Status",
    description:
      "Inspect PaperPi Cloudflare remote gateway status, public URL, active authorization codes, and visitor sessions.",
    parameters: Type.Object({}),
    async execute() {
      const payload = getController().getStatusPayload();
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    },
  });

  pi.registerTool({
    name: "remote_access_start",
    label: "Start Remote Public Access",
    description:
      "Start the authenticated remote gateway & Cloudflare tunnel, automatically issuing a temporary authorization code (default 10 minutes).",
    parameters: Type.Object({
      provider: Type.Optional(
        Type.Union([
          Type.Literal("cloudflared-named"),
          Type.Literal("cloudflared"),
        ]),
      ),
      codeTtlMinutes: Type.Optional(
        Type.Number({
          description: "Authorization code TTL in minutes (default 10)",
        }),
      ),
      gatewayPort: Type.Optional(Type.Number()),
    }),
    async execute(_id, params) {
      const payload = await getController().start({
        provider: params.provider,
        codeTtlMinutes: params.codeTtlMinutes,
        gatewayPort: params.gatewayPort,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    },
  });

  pi.registerTool({
    name: "remote_access_stop",
    label: "Stop Remote Public Access",
    description:
      "Stop the Cloudflare tunnel and authenticated gateway, optionally revoking active visitor sessions.",
    parameters: Type.Object({
      revokeSessions: Type.Optional(Type.Boolean()),
    }),
    async execute(_id, params) {
      const payload = await getController().stop({
        revokeSessions: Boolean(params.revokeSessions),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: payload,
      };
    },
  });

  pi.registerTool({
    name: "remote_access_issue_code",
    label: "Issue Remote Authorization Code",
    description:
      "Generate a new expiring authorization code (default 10 minutes) for public visitors.",
    parameters: Type.Object({
      ttlMinutes: Type.Optional(
        Type.Number({ description: "Expiration in minutes (default 10)" }),
      ),
      maxUses: Type.Optional(
        Type.Number({
          description: "Optional max redemptions (omit for unlimited within TTL)",
        }),
      ),
      label: Type.Optional(Type.String({ description: "Optional visitor note" })),
    }),
    async execute(_id, params) {
      const ctrl = getController();
      const settings = ctrl.readSettings();
      const rec = ctrl.authStore.issueCode({
        ttlMinutes: params.ttlMinutes ?? settings.codeTtlMinutes,
        maxUses: params.maxUses ?? null,
        label: params.label,
      });
      ctrl.pushStatusUpdate();
      const status = ctrl.getStatusPayload();
      const out = {
        ok: true,
        code: rec.code,
        id: rec.id,
        ttlMinutes: rec.ttlMinutes,
        expiresAt: rec.expiresAt,
        magicLink: status.tunnel.publicUrl
          ? `${status.tunnel.publicUrl}/?code=${encodeURIComponent(rec.code)}`
          : null,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerTool({
    name: "remote_access_revoke",
    label: "Revoke Remote Authorization",
    description:
      "Revoke a specific authorization code, kick a visitor session, or revoke all active access.",
    parameters: Type.Object({
      codeId: Type.Optional(Type.String()),
      sessionId: Type.Optional(Type.String()),
      all: Type.Optional(Type.Boolean()),
    }),
    async execute(_id, params) {
      const ctrl = getController();
      let result: Record<string, unknown>;
      if (params.all) {
        result = { ok: true, ...ctrl.authStore.revokeAll() };
      } else if (params.sessionId) {
        result = {
          ok: ctrl.authStore.revokeSession(params.sessionId),
          sessionId: params.sessionId,
        };
      } else if (params.codeId) {
        result = {
          ok: ctrl.authStore.revokeCode(params.codeId, { revokeSessions: false }),
          codeId: params.codeId,
        };
      } else {
        result = { ok: false, error: "Provide codeId, sessionId, or all=true." };
      }
      ctrl.pushStatusUpdate();
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        details: result,
      };
    },
  });

  pi.registerCommand("remote", {
    description:
      "Manage Cloudflare remote access (usage: /remote status | start | stop | code | revoke-all)",
    async handler(args) {
      const sub = args.trim().toLowerCase();
      const ctrl = getController();
      if (sub === "start") {
        await ctrl.start();
      } else if (sub === "stop") {
        await ctrl.stop();
      } else if (sub === "code") {
        ctrl.authStore.issueCode({ ttlMinutes: ctrl.readSettings().codeTtlMinutes });
        ctrl.pushStatusUpdate();
      } else if (sub === "revoke-all") {
        ctrl.authStore.revokeAll();
        ctrl.pushStatusUpdate();
      } else {
        ctrl.getStatusPayload();
      }
    },
  });
}

// Level 1A: Zero-deletion PaperPi incremental visual LEGO block & control routes
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "remote-access",
    name: "Remote Web Access",
    version: "0.2.0",
    description:
      "Expose PaperPi via Cloudflare Tunnel with expiring authorization codes (10 min default).",
    builtin: true,
  },
  block: {
    id: "remote",
    label: "Remote",
    icon: "globe",
    description:
      "Cloudflare Tunnel, 10-min authorization codes, QR pairing & visitor sessions",
    defaultPinned: true,
  },

  setup(api, ctx) {
    const ctrl = getController();
    ctrl.attachSurface(ctx, (id, patch) => api.updateStatusPill(id, patch));
    api.onSettingsChange(async (patch) => {
      await ctrl.updateSettings(patch, { syncWorkspace: false });
    });

    const cloudflaredInfo = detectCloudflared();

    api.registerView({ dir: path.join(import.meta.dirname, "ui") });

    // Open interface for collaboration plugins (team permissions, SSO, audit bridges, …):
    //   service  `remote.access`       — issue/revoke codes, resolve sessions
    //   pipe     `remote:authorize`    — restrictive-only per-request policy chain
    //   events   `remote:session-opened` / `remote:session-revoked`
    api.provideService<RemoteAccessService>("remote.access", ctrl.buildService());
    api.onDispose(() => {
      ctrl.detachEvents();
    });

    api.registerUI({
      statusPills: [
        {
          id: "remote-status",
          label: "Remote · Off",
          tone: "neutral",
          tooltip: "Public remote access is off (open Remote tab to start)",
        },
      ],
      settingsSchema: {
        title: "Remote Web Access",
        description:
          "Configure Cloudflare Tunnel and the default 10-minute visitor authorization code.",
        fields: [
          {
            key: "provider",
            label: "Cloudflare Tunnel Mode",
            type: "radio-cards",
            defaultValue: "cloudflared-named",
            options: [
              {
                value: "cloudflared-named",
                label: "Cloudflare Named Tunnel (Fixed Domain · Recommended)",
                badge: cloudflaredInfo.detected ? "Detected" : "Not found",
                detail:
                  "Persistent custom domain via your Cloudflare Zero Trust Tunnel Token",
                disabled: !cloudflaredInfo.detected,
              },
              {
                value: "cloudflared",
                label: "Cloudflare Quick Tunnel (Temporary)",
                badge: cloudflaredInfo.detected ? "Detected" : "Not found",
                detail:
                  "Zero-config temporary *.trycloudflare.com HTTPS URL (may be rate-limited)",
                disabled: !cloudflaredInfo.detected,
              },
            ],
          },
          {
            key: "codeTtlMinutes",
            label: "Default Authorization Code TTL",
            type: "select",
            defaultValue: "10",
            description:
              "How long a newly generated visitor authorization code remains valid (default 10 minutes).",
            options: [
              { value: "5", label: "5 minutes" },
              { value: "10", label: "10 minutes (Default)" },
              { value: "15", label: "15 minutes" },
              { value: "30", label: "30 minutes" },
              { value: "60", label: "60 minutes" },
            ],
          },
          {
            key: "sessionTtlMinutes",
            label: "Authorized Session Duration",
            type: "select",
            defaultValue: "120",
            description:
              "Lifetime of the HttpOnly session cookie issued after a visitor enters a valid code.",
            options: [
              { value: "30", label: "30 minutes" },
              { value: "120", label: "2 hours (Default)" },
              { value: "480", label: "8 hours" },
              { value: "1440", label: "24 hours" },
            ],
          },
          {
            key: "gatewayPort",
            label: "Gateway Listen Port",
            type: "string",
            defaultValue: String(getDefaultGatewayPort()),
            description:
              "Local authenticated proxy port routed by Cloudflare Tunnel (default 8790).",
          },
          {
            key: "customPublicUrl",
            label: "Public Domain URL (Named Tunnel)",
            type: "string",
            defaultValue: "",
            description:
              "Your Cloudflare Public Hostname URL (e.g. https://paper.example.com) used for display and QR codes.",
          },
          {
            key: "protectHostRoutes",
            label:
              "Block host-level admin routes from public visitors (workspace switch, config, plugin settings)",
            type: "boolean",
            defaultValue: true,
          },
        ],
        testAction: {
          label: "Issue 10-Min Test Code",
          route: "/api/p/remote-access/codes",
        },
      },
      i18n: {
        "zh-CN": REMOTE_ACCESS_ZH_CN,
      },
    });

    api.registerCommand({
      name: "remote",
      description:
        "Manage Cloudflare remote access (/remote status | start | stop | code | revoke-all)",
      usage: "/remote [status|start|stop|code|revoke-all]",
      async run(args) {
        const sub = args.trim().toLowerCase();
        if (sub === "start") {
          return ctrl.start();
        }
        if (sub === "stop") {
          return ctrl.stop();
        }
        if (sub === "code") {
          const rec = ctrl.authStore.issueCode({
            ttlMinutes: ctrl.readSettings().codeTtlMinutes,
          });
          ctrl.pushStatusUpdate();
          return {
            ok: true,
            code: rec.code,
            ttlMinutes: rec.ttlMinutes,
            expiresAt: rec.expiresAt,
          };
        }
        if (sub === "revoke-all") {
          const out = ctrl.authStore.revokeAll();
          ctrl.pushStatusUpdate();
          return { ok: true, ...out };
        }
        return ctrl.getStatusPayload();
      },
    });

    api.registerRoute("GET", "/status", () => ctrl.getStatusPayload());

    api.registerRoute("POST", "/start", async (req) => {
      try {
        const body = (req.body || {}) as RemoteStartOverrides;
        return await ctrl.start(body);
      } catch (err) {
        return {
          status: 400,
          body: {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            status: ctrl.getStatusPayload(),
          },
        };
      }
    });

    api.registerRoute("POST", "/stop", async (req) => {
      const body = (req.body || {}) as { revokeSessions?: boolean };
      return ctrl.stop({ revokeSessions: Boolean(body.revokeSessions) });
    });

    api.registerRoute("POST", "/codes", (req) => {
      const body = (req.body || {}) as {
        ttlMinutes?: number | string;
        maxUses?: number | string | null;
        label?: string;
      };
      const settings = ctrl.readSettings();
      const ttl =
        body.ttlMinutes !== undefined && body.ttlMinutes !== ""
          ? Number(body.ttlMinutes)
          : settings.codeTtlMinutes;
      const maxUses =
        body.maxUses !== undefined && body.maxUses !== null && body.maxUses !== ""
          ? Number(body.maxUses)
          : null;
      const rec = ctrl.authStore.issueCode({
        ttlMinutes: Number.isFinite(ttl) ? ttl : settings.codeTtlMinutes,
        maxUses: maxUses && Number.isFinite(maxUses) ? maxUses : null,
        label: body.label,
      });
      ctrl.pushStatusUpdate();
      const status = ctrl.getStatusPayload();
      const baseUrl = ctrl.getBaseAccessUrl();
      return {
        status: 201,
        body: {
          ok: true,
          code: status.codes.find((c) => c.id === rec.id) || null,
          magicLink: baseUrl
            ? `${baseUrl}/?code=${encodeURIComponent(rec.code)}`
            : null,
          status,
        },
      };
    });

    api.registerRoute("DELETE", "/codes/:id", (req) => {
      const revokeSessions = req.query.revokeSessions === "true";
      const ok = ctrl.authStore.revokeCode(req.params.id, { revokeSessions });
      if (!ok) {
        return { status: 404, body: { error: "Authorization code not found" } };
      }
      ctrl.pushStatusUpdate();
      return { status: 200, body: { ok: true, status: ctrl.getStatusPayload() } };
    });

    api.registerRoute("DELETE", "/sessions/:id", (req) => {
      const ok = ctrl.authStore.revokeSession(req.params.id);
      if (!ok) {
        return { status: 404, body: { error: "Visitor session not found" } };
      }
      ctrl.pushStatusUpdate();
      return { status: 200, body: { ok: true, status: ctrl.getStatusPayload() } };
    });

    api.registerRoute("POST", "/revoke-all", () => {
      const revoked = ctrl.authStore.revokeAll();
      ctrl.pushStatusUpdate();
      return {
        status: 200,
        body: { ok: true, ...revoked, status: ctrl.getStatusPayload() },
      };
    });

    api.registerRoute("PUT", "/settings", async (req) => {
      const body = (req.body || {}) as Record<string, unknown>;
      const updated = await ctrl.updateSettings(body);
      return {
        status: 200,
        body: {
          ok: true,
          settings: {
            provider: updated.provider,
            codeTtlMinutes: updated.codeTtlMinutes,
            sessionTtlMinutes: updated.sessionTtlMinutes,
            gatewayPort: updated.gatewayPort,
            protectHostRoutes: updated.protectHostRoutes,
            customPublicUrl: updated.customPublicUrl,
            maskedTunnelToken: maskTunnelToken(updated.tunnelToken),
            hasTunnelToken: Boolean(updated.tunnelToken),
            upstreamUrl: updated.upstreamUrl,
          },
          status: ctrl.getStatusPayload(),
        },
      };
    });

    api.registerRoute("GET", "/qr", (req) => {
      const mode = req.query.mode === "url" ? "url" : "magic";
      const codeId = req.query.codeId?.trim();
      const status = ctrl.getStatusPayload();
      const baseUrl =
        ctrl.getBaseAccessUrl() || `http://127.0.0.1:${getDefaultGatewayPort()}`;

      const targetCode = codeId
        ? status.codes.find((c) => c.id === codeId && c.status === "active")
        : status.primaryCode;

      const targetUrl =
        mode === "magic" && targetCode
          ? `${baseUrl}/?code=${encodeURIComponent(targetCode.code)}`
          : `${baseUrl}/`;

      try {
        const svg = renderQrSvg(targetUrl, {
          sizePx: 220,
          fg: "#1A1A1A",
          bg: "#FFFFFF",
        });
        return new Response(svg, {
          status: 200,
          headers: {
            "Content-Type": "image/svg+xml; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 400 },
        );
      }
    });

    api.onDispose(async () => {
      await ctrl.dispose();
      sharedController = null;
    });
  },
});
