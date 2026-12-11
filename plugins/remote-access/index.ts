import net from "node:net";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  definePaperPiSurface,
  type PluginContext,
  type StatusPillContribution,
} from "../../sdk/index.ts";
import {
  DEFAULT_CODE_TTL_MINUTES,
  DEFAULT_SESSION_TTL_MINUTES,
  RemoteAuthStore,
} from "./auth-store.ts";
import { RemoteGateway } from "./gateway.ts";
import { REMOTE_ACCESS_ZH_CN } from "./i18n.ts";
import { renderQrSvg } from "./qr.ts";
import {
  detectCloudflared,
  detectSsh,
  listLanAddresses,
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
  customCommand: string;
  upstreamUrl: string;
}

export interface RemoteStartOverrides extends Partial<RemoteAccessSettings> {
  persist?: boolean;
}

const VALID_PROVIDERS = new Set<TunnelProvider>([
  "auto",
  "cloudflared",
  "localhost-run",
  "pinggy",
  "cloudflared-named",
  "custom-cmd",
  "lan-direct",
]);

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
  const rawProvider = String(raw.provider || "auto") as TunnelProvider;
  const provider: TunnelProvider = VALID_PROVIDERS.has(rawProvider)
    ? rawProvider
    : "auto";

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
        : parseClampedInt(raw.gatewayPort, 8790, 1, 65535),
    protectHostRoutes:
      raw.protectHostRoutes !== undefined
        ? Boolean(raw.protectHostRoutes)
        : true,
    customPublicUrl:
      typeof raw.customPublicUrl === "string" ? raw.customPublicUrl.trim() : "",
    tunnelToken:
      typeof raw.tunnelToken === "string" ? raw.tunnelToken.trim() : "",
    customCommand:
      typeof raw.customCommand === "string" ? raw.customCommand.trim() : "",
    upstreamUrl:
      typeof raw.upstreamUrl === "string" ? raw.upstreamUrl.trim() : "",
  };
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
  private fallbackSettings: Record<string, unknown> = {};
  private cloudflaredInfo: TunnelBinaryInfo = detectCloudflared();
  private sshInfo: TunnelBinaryInfo = detectSsh();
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
    this.sshInfo = detectSsh();

    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
    }
    this.pruneTimer = setInterval(() => {
      this.authStore.pruneExpired();
      this.syncStatusPill();
    }, 15_000);
    this.pruneTimer.unref?.();

    this.syncStatusPill();
  }

  readSettings(): RemoteAccessSettings {
    const raw = this.ctx
      ? this.ctx.getPluginSettings<Record<string, unknown>>()
      : this.fallbackSettings;
    return normalizeSettings(raw);
  }

  async updateSettings(
    patch: Record<string, unknown>,
  ): Promise<RemoteAccessSettings> {
    const sanitizedPatch: Record<string, unknown> = { ...patch };
    if (sanitizedPatch.tunnelToken === "••••") {
      delete sanitizedPatch.tunnelToken;
    }

    if (this.ctx) {
      await this.ctx.setPluginSettings(sanitizedPatch);
    } else {
      this.fallbackSettings = {
        ...this.fallbackSettings,
        ...sanitizedPatch,
      };
    }

    const updated = this.readSettings();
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
        tooltip: "Starting remote gateway and tunnel…",
      };
    }
    if (snap.state === "running") {
      const resolvedProv = snap.activeProvider || snap.provider;
      const base =
        resolvedProv === "lan-direct" ? "Remote · LAN" : "Remote · Public";
      return {
        label: activeSessions > 0 ? `${base} (${activeSessions})` : base,
        tone: "ok",
        tooltip: snap.publicUrl
          ? `Public URL (${resolvedProv}): ${snap.publicUrl}`
          : "Remote access active",
      };
    }
    if (snap.state === "error") {
      return {
        label: "Remote · Error",
        tone: "error",
        tooltip: snap.error || "Remote tunnel error",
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
    if (overrides && overrides.persist !== false) {
      const persistPatch: Record<string, unknown> = {};
      for (const key of [
        "provider",
        "codeTtlMinutes",
        "sessionTtlMinutes",
        "gatewayPort",
        "protectHostRoutes",
        "customPublicUrl",
        "tunnelToken",
        "customCommand",
        "upstreamUrl",
      ] as const) {
        if (overrides[key] !== undefined && !(key === "tunnelToken" && overrides[key] === "••••")) {
          persistPatch[key] = overrides[key];
        }
      }
      if (Object.keys(persistPatch).length > 0) {
        await this.updateSettings(persistPatch);
      }
    }

    const baseSettings = this.readSettings();
    const effective = normalizeSettings({
      ...baseSettings,
      ...(overrides || {}),
    });

    await this.stop({ revokeSessions: false });

    const upstream = await this.resolveUpstreamStrategy(effective.upstreamUrl);
    this.activeUpstreamLabel = upstream.label;

    const host =
      effective.provider === "lan-direct" ? "0.0.0.0" : "127.0.0.1";
    const gateway = new RemoteGateway({
      authStore: this.authStore,
      host,
      port: effective.gatewayPort,
      fallbackToEphemeral: effective.provider !== "lan-direct",
      resolveUpstream: upstream.resolver,
      getSettings: () => {
        const cur = this.readSettings();
        return {
          sessionTtlMinutes:
            overrides?.sessionTtlMinutes ?? cur.sessionTtlMinutes,
          protectHostRoutes:
            overrides?.protectHostRoutes ?? cur.protectHostRoutes,
        };
      },
      onSessionActivity: () => {
        this.pushStatusUpdate();
      },
    });

    const bound = await gateway.start();
    this.gateway = gateway;

    this.updatePillFn?.("remote-status", {
      label: "Remote · Starting…",
      tone: "neutral",
      tooltip: "Starting remote gateway and tunnel…",
    });

    try {
      await this.tunnel.start({
        provider: effective.provider,
        localPort: bound.port,
        customPublicUrl: effective.customPublicUrl,
        tunnelToken: effective.tunnelToken,
        customCommand: effective.customCommand,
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

  async dispose(): Promise<void> {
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
    return snap.publicUrl || snap.lanUrls[0] || gw?.url || null;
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
        ssh: this.sshInfo,
        lanAddresses: listLanAddresses(),
      },
      settings: {
        provider: settings.provider,
        codeTtlMinutes: settings.codeTtlMinutes,
        sessionTtlMinutes: settings.sessionTtlMinutes,
        gatewayPort: settings.gatewayPort,
        protectHostRoutes: settings.protectHostRoutes,
        customPublicUrl: settings.customPublicUrl,
        tunnelToken: settings.tunnelToken ? "••••" : "",
        hasTunnelToken: Boolean(settings.tunnelToken),
        customCommand: settings.customCommand,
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
      "Inspect PaperPi remote gateway status, public tunnel URL, active authorization codes, and visitor sessions.",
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
      "Start the authenticated remote gateway & public tunnel, automatically issuing a temporary authorization code (default 10 minutes).",
    parameters: Type.Object({
      provider: Type.Optional(
        Type.Union([
          Type.Literal("auto"),
          Type.Literal("cloudflared"),
          Type.Literal("localhost-run"),
          Type.Literal("pinggy"),
          Type.Literal("cloudflared-named"),
          Type.Literal("custom-cmd"),
          Type.Literal("lan-direct"),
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
      "Stop the remote tunnel and authenticated gateway, optionally revoking active visitor sessions.",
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
      "Manage public remote access (usage: /remote status | start | stop | code | revoke-all)",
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
    version: "0.1.0",
    description:
      "Expose PaperPi for public or LAN remote access with expiring authorization codes (10 min default) and tunnel management.",
    builtin: true,
  },
  block: {
    id: "remote",
    label: "Remote",
    icon: "globe",
    description:
      "Public tunnel, 10-min authorization codes, QR pairing & live visitor sessions",
    defaultPinned: true,
  },

  setup(api, ctx) {
    const ctrl = getController();
    ctrl.attachSurface(ctx, (id, patch) => api.updateStatusPill(id, patch));

    const cloudflaredInfo = detectCloudflared();
    const sshInfo = detectSsh();

    api.registerView({ dir: path.join(import.meta.dirname, "ui") });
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
          "Configure the authenticated public gateway, default 10-minute authorization code TTL, and tunnel provider.",
        fields: [
          {
            key: "provider",
            label: "Tunnel Provider",
            type: "radio-cards",
            defaultValue: "auto",
            options: [
              {
                value: "auto",
                label: "Auto Public Tunnel (Recommended · Auto-Fallback)",
                badge: "Smart",
                detail:
                  "Tries Cloudflare Quick Tunnel first; automatically falls back to localhost.run or Pinggy.io if Cloudflare returns 429",
              },
              {
                value: "cloudflared",
                label: "Cloudflare Quick Tunnel",
                badge: cloudflaredInfo.detected ? "Detected" : "Not found",
                detail: cloudflaredInfo.detected
                  ? "Zero-config temporary *.trycloudflare.com HTTPS URL"
                  : "Install via `brew install cloudflared`",
                disabled: !cloudflaredInfo.detected,
              },
              {
                value: "localhost-run",
                label: "localhost.run (Built-in SSH · Free HTTPS)",
                badge: sshInfo.detected ? "Detected" : "Not found",
                detail: sshInfo.detected
                  ? "Instant *.lhr.life HTTPS tunnel via built-in OpenSSH (no account needed)"
                  : "Requires OpenSSH (`ssh`) binary",
                disabled: !sshInfo.detected,
              },
              {
                value: "pinggy",
                label: "Pinggy.io (Built-in SSH :443 · Free HTTPS)",
                badge: sshInfo.detected ? "Detected" : "Not found",
                detail: sshInfo.detected
                  ? "60-minute *.pinggy-free.link HTTPS tunnel over port 443 via built-in OpenSSH"
                  : "Requires OpenSSH (`ssh`) binary",
                disabled: !sshInfo.detected,
              },
              {
                value: "cloudflared-named",
                label: "Cloudflare Named Tunnel (Token)",
                badge: "Custom Domain",
                detail:
                  "Connect a persistent Cloudflare Zero Trust tunnel using your Tunnel Token",
              },
              {
                value: "custom-cmd",
                label: "Custom Tunnel Command (frpc / ngrok / ssh)",
                badge: "Flexible",
                detail:
                  "Run any local reverse-tunnel binary with {{port}} and {{url}} placeholders",
              },
              {
                value: "lan-direct",
                label: "LAN / Direct Port (0.0.0.0)",
                badge: "Local Network",
                detail:
                  "Expose authenticated gateway directly on your local Wi-Fi / LAN IP",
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
            defaultValue: "8790",
            description:
              "Local authenticated proxy port before tunnel forwarding (default 8790).",
          },
          {
            key: "customPublicUrl",
            label: "Custom Public URL (Optional)",
            type: "string",
            defaultValue: "",
            description:
              "Used by Named Tunnel, Custom Command, or reverse proxy (e.g. https://paper.example.com).",
          },
          {
            key: "customCommand",
            label: "Custom Tunnel Command",
            type: "string",
            defaultValue: "",
            description:
              "Shell command when provider is Custom Command, e.g. ngrok http {{port}} or frpc -c frpc.toml.",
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
        "Manage public remote access (/remote status | start | stop | code | revoke-all)",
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
            ...updated,
            tunnelToken: updated.tunnelToken ? "••••" : "",
            hasTunnelToken: Boolean(updated.tunnelToken),
          },
          status: ctrl.getStatusPayload(),
        },
      };
    });

    api.registerRoute("GET", "/qr", (req) => {
      const mode = req.query.mode === "url" ? "url" : "magic";
      const codeId = req.query.codeId?.trim();
      const status = ctrl.getStatusPayload();
      const baseUrl = ctrl.getBaseAccessUrl() || "http://127.0.0.1:8790";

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
