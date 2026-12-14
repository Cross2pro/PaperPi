import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  definePaperPiSurface,
  type PluginContext,
  type PluginRouteRequest,
  type RemoteAccessService,
  type RemoteAuthorizePayload,
  type TeamAccessService,
  type TeamActor,
  type TeamAuthorizePayload,
  type TeamDecision,
  type TeamFeedService,
  type TeamPermissionContribution,
  type TeamResolveActorPayload,
  type TeamResource,
  type TeamRoleTemplate,
  type TeamThread,
  type TeamThreadAnchor,
  type TeamThreadDraft,
  type TeamThreadKind,
  type TeamThreadsService,
  type VersionArchiveItem,
  type VersionParticipantChangeSummary,
  type VersionParticipantHandler,
} from "../../sdk/index.ts";
import {
  BUILTIN_ROLE_IDS,
  compileContributedRules,
  grantsCover,
  grantsSubsume,
  mergePermissionCatalog,
  mergeRoleCatalog,
  resolveRoutePermission,
  slugifyRoleId,
  type CustomRoleDef,
} from "./access.ts";
import { TEAM_HUB_ZH_CN } from "./i18n.ts";
import {
  addMessage,
  appendActivity,
  assignThread,
  createTeam,
  createThread,
  deleteThread,
  getThread,
  listActivity,
  listThreads,
  mutateTeam,
  newId,
  readTeam,
  setThreadStatus,
  type TeamConfig,
  type TeamMember,
} from "./store.ts";

const PI_ACTOR: TeamActor = {
  id: "pi",
  name: "Pi",
  kind: "pi",
  roleId: "editor",
  grants: ["team.comment"],
};

const SYSTEM_ACTOR: TeamActor = {
  id: "system",
  name: "PaperPi",
  kind: "system",
  roleId: "owner",
  grants: ["*"],
};

const SESSION_HEADER = "x-paperpi-remote-session";
const INVITE_LABEL_RE = /^team:(m_[a-f0-9]+)$/;
const GUEST_ROLE_NONE = "none";

function textResult(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
    details: value as Record<string, unknown>,
  };
}

function trimStr(v: unknown, max = 4000): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

// ---------------------------------------------------------------------------
// Level 0: plain Pi extension — works in the `pi` CLI, reads/writes `.paperpi/team/`
// ---------------------------------------------------------------------------
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "list_team_threads",
    label: "List Team Threads",
    description:
      "List team review comments and questions stored in .paperpi/team/ (filter by kind/status/paperId/file).",
    parameters: Type.Object({
      kind: Type.Optional(Type.String({ description: "review | question" })),
      status: Type.Optional(Type.String({ description: "open | answered | resolved" })),
      paperId: Type.Optional(Type.String()),
      file: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const threads = await listThreads(ctx.cwd, {
        kind: params.kind as TeamThreadKind | undefined,
        status: params.status as TeamThread["status"] | undefined,
        paperId: params.paperId,
        file: params.file,
      });
      return textResult({ threads });
    },
  });

  pi.registerTool({
    name: "create_team_thread",
    label: "Create Team Thread",
    description:
      "Open a review comment or question for the team, optionally anchored to a file line or paper page.",
    parameters: Type.Object({
      kind: Type.String({ description: "review | question" }),
      body: Type.String(),
      file: Type.Optional(Type.String()),
      line: Type.Optional(Type.Number()),
      paperId: Type.Optional(Type.String()),
      page: Type.Optional(Type.Number()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const anchor: TeamThreadAnchor = params.file
        ? { kind: "file", file: params.file, startLine: params.line, endLine: params.line }
        : params.paperId
          ? { kind: "paper", paperId: params.paperId, page: params.page }
          : { kind: "general" };
      const thread = await createThread(
        ctx.cwd,
        {
          kind: params.kind === "question" ? "question" : "review",
          body: params.body,
          anchor,
        },
        PI_ACTOR,
      );
      await appendActivity(ctx.cwd, {
        type: "thread.created",
        summary: `Pi opened ${thread.kind}: ${thread.title}`,
        actorId: PI_ACTOR.id,
        actorName: PI_ACTOR.name,
        source: "team-hub",
        meta: { threadId: thread.id },
      });
      return textResult({ thread });
    },
  });

  pi.registerTool({
    name: "reply_team_thread",
    label: "Reply to Team Thread",
    description: "Post a reply to an existing team thread by id.",
    parameters: Type.Object({ threadId: Type.String(), body: Type.String() }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const thread = await addMessage(ctx.cwd, params.threadId, PI_ACTOR, params.body);
      return textResult(thread ? { thread } : { error: "Thread not found" });
    },
  });
}

// ---------------------------------------------------------------------------
// Level 1A: Team Hub — a hub link that listens to writing / reading / asking / remote
// ---------------------------------------------------------------------------
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "team-hub",
    name: "Team Hub",
    version: "0.1.0",
    description:
      "Team collaboration across writing, reading, Q&A and remote access — with roles & permissions and open slots, pipes and services for other plugins.",
    builtin: true,
  },
  // Soft links only: Team Hub keeps working (roster, threads, feed) when any of these is absent.
  enhances: [
    "remote-access",
    "literature-hub",
    "quick-notes",
    "tectonic-compiler",
    "synctex-bridge",
    "citation-guard",
    "version-hub",
  ],
  block: {
    id: "team",
    label: "Team",
    icon: "users",
    description: "Members, roles, review threads, questions & activity",
    defaultPinned: false,
  },

  setup(api, ctx) {
    api.registerView({ dir: path.join(import.meta.dirname, "ui") });
    api.registerUI({ i18n: { "zh-CN": TEAM_HUB_ZH_CN } });

    // ---- Open extension points -------------------------------------------------
    api.defineSlot("team.permissions", {
      description:
        "Declare permissions (and the HTTP routes they guard) — data: TeamPermissionContribution",
    });
    api.defineSlot("team.role-templates", {
      description: "Offer ready-made roles — data: TeamRoleTemplate",
    });
    api.defineSlot("team.panels", {
      description: "Extra tabs inside the Team hub (iframe) — data: TeamPanelContribution",
    });
    api.defineSlot("team.member-actions", {
      description: "Buttons on each member row — data: TeamActionContribution",
    });
    api.defineSlot("team.thread-actions", {
      description: "Buttons on each thread card — data: TeamActionContribution",
    });

    // ---- helpers ---------------------------------------------------------------
    const rootOf = (c: PluginContext = ctx) => c.workspaceRoot;
    const remote = () => ctx.getService<RemoteAccessService>("remote.access");

    const lastSeen = new Map<string, string>();
    const recentAudit = new Map<string, number>();
    const recentFile = new Map<string, number>();

    const declaredPermissions = (c: PluginContext = ctx): TeamPermissionContribution[] =>
      mergePermissionCatalog(
        c
          .getSlotContributions<TeamPermissionContribution>("team.permissions")
          .map((x) => x.data),
      );

    let hasCachedRules = false;
    let cachedRulesSig = "";
    let cachedRules: ReturnType<typeof compileContributedRules> = [];
    const contributedRules = (c: PluginContext = ctx) => {
      const contribs = c.getSlotContributions<TeamPermissionContribution>("team.permissions");
      const sig = contribs
        .map(
          (x) =>
            `${x.pluginId}:${x.data.id}:${(x.data.routes || [])
              .map((r) => `${r.method}:${r.pattern}`)
              .join(",")}`,
        )
        .join("|");
      if (hasCachedRules && sig === cachedRulesSig) return cachedRules;
      hasCachedRules = true;
      cachedRulesSig = sig;
      cachedRules = compileContributedRules(
        contribs.map((x) => ({ pluginId: x.pluginId, permission: x.data })),
      );
      return cachedRules;
    };

    const roleCatalog = (team: TeamConfig | null, c: PluginContext = ctx) =>
      mergeRoleCatalog(
        c
          .getSlotContributions<TeamRoleTemplate>("team.role-templates")
          .map((x) => x.data),
        team?.customRoles ?? [],
        declaredPermissions(c),
      );

    const grantsForRole = (
      roleId: string,
      team: TeamConfig | null,
      c: PluginContext = ctx,
    ): string[] => {
      if (roleId === GUEST_ROLE_NONE) return [];
      return roleCatalog(team, c).find((r) => r.id === roleId)?.permissions ?? [];
    };

    const makeActor = (
      base: Omit<TeamActor, "grants">,
      team: TeamConfig | null,
      c: PluginContext = ctx,
    ): TeamActor => ({ ...base, grants: grantsForRole(base.roleId, team, c) });

    const hostName = (() => {
      try {
        return os.userInfo().username || "Host";
      } catch {
        return "Host";
      }
    })();
    const hostActor = (): TeamActor => ({
      id: "host",
      name: hostName,
      kind: "host",
      roleId: "owner",
      grants: ["*"],
    });

    const resolveActor: TeamAccessService["resolveActor"] = async (input) => {
      const root = rootOf();
      const team = await readTeam(root);
      const sessionId = input.sessionId?.trim() || undefined;
      const headers = input.headers ?? {};

      let actor: TeamActor;
      let session = null as ReturnType<RemoteAccessService["getSession"]>;
      if (!sessionId) {
        actor = hostActor();
      } else {
        session = remote()?.getSession(sessionId) ?? null;
        const memberId = session?.active
          ? INVITE_LABEL_RE.exec(session.codeLabel)?.[1]
          : undefined;
        const member = memberId
          ? team?.members.find((m) => m.id === memberId && !m.disabled)
          : undefined;
        if (member) {
          lastSeen.set(member.id, new Date().toISOString());
          actor = makeActor(
            {
              id: member.id,
              name: member.name,
              kind: "member",
              roleId: member.roleId,
              memberId: member.id,
              sessionId,
            },
            team,
          );
        } else {
          const guestRole = team?.guestRole || "viewer";
          actor = makeActor(
            {
              id: `guest:${sessionId}`,
              name: session?.deviceLabel
                ? `Guest · ${session.deviceLabel}`
                : "Guest",
              kind: "guest",
              roleId: guestRole,
              sessionId,
            },
            team,
          );
        }
      }

      // Identity-provider chain (SSO, API keys, …) may replace the actor.
      const piped = await ctx.runPipe<TeamResolveActorPayload>(
        "team:resolve-actor",
        {
          sessionId,
          session,
          headers,
          actor,
        },
        { failFast: true },
      );
      const out = piped?.actor ?? actor;
      if (!out.grants || out.grants.length === 0) {
        out.grants = grantsForRole(out.roleId, team);
      }
      return out;
    };

    const ADMIN_CORE_PERMISSIONS = new Set(["host.admin", "team.manage"]);

    const check: TeamAccessService["check"] = async (actor, permission, resource) => {
      const base: TeamDecision =
        actor.kind === "host" || grantsCover(actor.grants, permission)
          ? { allow: true, source: actor.kind === "host" ? "host" : "role" }
          : {
              allow: false,
              reason: `Role "${actor.roleId}" does not include "${permission}".`,
              source: "role",
            };
      if (actor.kind === "host") return base; // the machine owner can never be locked out
      const piped = await ctx.runPipe<TeamAuthorizePayload>(
        "team:authorize",
        {
          actor,
          permission,
          resource,
          decision: base,
        },
        { failFast: true },
      );
      const decision = piped?.decision ?? base;
      if (!base.allow && ADMIN_CORE_PERMISSIONS.has(permission) && decision.allow) {
        return {
          allow: false,
          reason:
            base.reason ||
            `Permission "${permission}" cannot be granted by policy overrides.`,
          source: "core-guard",
        };
      }
      return decision;
    };

    const actorFromRequest = (req: PluginRouteRequest): Promise<TeamActor> => {
      const headers: Record<string, string> = {};
      req.rawRequest.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return resolveActor({ sessionId: headers[SESSION_HEADER] || null, headers });
    };

    const forbidden = (permission: string, decision: TeamDecision) => ({
      status: 403,
      body: {
        error: decision.reason || `Missing permission "${permission}".`,
        code: "TEAM_FORBIDDEN",
        permission,
      },
    });

    // ---- activity feed ---------------------------------------------------------
    const feed: TeamFeedService = {
      async record(entry) {
        const root = rootOf();
        if (!root) return null;
        const team = await readTeam(root);
        if (!team) return null; // dormant until a team exists — no stray files
        const piped = await ctx.runPipe<{ entry: typeof entry }>("team:before-activity", {
          entry,
        });
        const finalEntry = piped?.entry;
        if (!finalEntry) return null;
        const saved = await appendActivity(root, {
          ...finalEntry,
          source: finalEntry.source || "team-hub",
        });
        await ctx.emitEvent("team:activity", { entry: saved });
        ctx.pushClientEvent("team:changed", { kind: "activity", entry: saved });
        return saved;
      },
      list: (opts) => listActivity(rootOf(), opts),
    };

    const record = (
      actor: Pick<TeamActor, "id" | "name">,
      type: string,
      summary: string,
      meta?: Record<string, unknown>,
    ) =>
      feed
        .record({ type, summary, actorId: actor.id, actorName: actor.name, meta })
        .catch(() => null);

    // ---- thread service --------------------------------------------------------
    const threadsService: TeamThreadsService = {
      list: (filter) => listThreads(rootOf(), filter),
      get: (id) => getThread(rootOf(), id),
      async create(draft, actor = PI_ACTOR) {
        const root = rootOf();
        if (!root) throw new Error("No workspace folder is open.");
        const piped = await ctx.runPipe<{ draft: TeamThreadDraft; actor: TeamActor }>(
          "team:before-thread",
          { draft, actor },
        );
        const thread = await createThread(root, piped.draft, piped.actor);
        await ctx.emitEvent("team:thread-created", { thread });
        ctx.pushClientEvent("team:changed", { kind: "thread-created", thread });
        await record(
          actor,
          "thread.created",
          `${actor.name} opened ${thread.kind === "question" ? "a question" : "a review thread"}: ${thread.title}`,
          { threadId: thread.id },
        );
        return thread;
      },
      async reply(id, body, actor = PI_ACTOR) {
        const thread = await addMessage(rootOf(), id, actor, body);
        if (thread) {
          await ctx.emitEvent("team:thread-replied", { thread, actorId: actor.id });
          ctx.pushClientEvent("team:changed", { kind: "thread-replied", thread });
          await record(actor, "thread.replied", `${actor.name} replied in: ${thread.title}`, {
            threadId: thread.id,
          });
        }
        return thread;
      },
      async setStatus(id, status, actor = SYSTEM_ACTOR) {
        const thread = await setThreadStatus(rootOf(), id, status);
        if (thread) {
          await ctx.emitEvent("team:thread-status", { thread, status, actorId: actor.id });
          ctx.pushClientEvent("team:changed", { kind: "thread-status", thread });
          await record(actor, `thread.${status}`, `${actor.name} marked "${thread.title}" ${status}`, {
            threadId: thread.id,
          });
        }
        return thread;
      },
    };

    const access: TeamAccessService = {
      isEnforced: () => enforcedCache,
      resolveActor,
      check,
      async can(actor, permission, resource) {
        const resolved =
          typeof actor === "string"
            ? await resolveActor({ sessionId: actor })
            : (actor ?? (await resolveActor({})));
        return (await check(resolved, permission, resource)).allow;
      },
      permissionForRoute: (method, pathname) =>
        resolveRoutePermission(method, pathname, contributedRules()).permission,
      listPermissions: () => declaredPermissions(),
      listRoles: () => roleCatalog(teamCache),
      listMembers: () =>
        (teamCache?.members ?? []).map((m) => ({
          id: m.id,
          name: m.name,
          roleId: m.roleId,
          disabled: Boolean(m.disabled),
        })),
    };

    // Small in-memory mirror so the synchronous service methods stay cheap.
    let teamCache: TeamConfig | null = null;
    let enforcedCache = false;
    const refreshCache = async (strict = false) => {
      try {
        teamCache = await readTeam(rootOf());
      } catch (err) {
        teamCache = null;
        enforcedCache = false;
        if (strict) throw err; // policy path must fail closed
      }
      enforcedCache = Boolean(teamCache?.enforce);
      return teamCache;
    };
    void refreshCache();

    api.provideService("team.access", access);
    api.provideService("team.threads", threadsService);
    api.provideService("team.feed", feed);

    // ---- chain: Remote access → permissions (restrictive-only pipe) -------------
    api.pipe<RemoteAuthorizePayload>("remote:authorize", async (payload) => {
      try {
        const team = await refreshCache(true);
        if (!team?.enforce) return payload;

        const actor = await resolveActor({ sessionId: payload.session.id });
        const { permission } = resolveRoutePermission(
          payload.method,
          payload.pathname,
          contributedRules(),
        );
        const resource: TeamResource = {
          kind: "route",
          method: payload.method,
          pathname: payload.pathname,
        };

        if (permission) {
          const decision = await check(actor, permission, resource);
          if (!decision.allow) {
            payload.denials.push({
              pluginId: "team-hub",
              reason:
                decision.reason ||
                `${actor.name} (${actor.roleId}) is not allowed to do this.`,
              code: "TEAM_FORBIDDEN",
              status: 403,
            });
            await ctx.emitEvent("team:denied", {
              actorId: actor.id,
              permission,
              method: payload.method,
              pathname: payload.pathname,
            });
            await record(
              actor,
              "access.denied",
              `${actor.name} was denied ${payload.method} ${payload.pathname} (needs ${permission})`,
              { permission },
            );
            return payload;
          }
        }

        const mutating = !["GET", "HEAD", "OPTIONS"].includes(payload.method);
        if (mutating && !payload.pathname.startsWith("/api/p/team-hub")) {
          const key = `${actor.id}:${payload.method}:${payload.pathname}`;
          const now = Date.now();
          if (now - (recentAudit.get(key) ?? 0) > 30_000) {
            recentAudit.set(key, now);
            await record(
              actor,
              "remote.write",
              `${actor.name} ${payload.method} ${payload.pathname}`,
              { permission },
            );
          }
        }
      } catch (err) {
        payload.denials.push({
          pluginId: "team-hub",
          reason: `Team policy unavailable: ${err instanceof Error ? err.message : String(err)}`,
          code: "TEAM_POLICY_ERROR",
          status: 503,
        });
      }
      return payload;
    });

    // ---- chain: Writing → feed + audit ----------------------------------------
    api.on("file:saved", async (p) => {
      const now = Date.now();
      if (now - (recentFile.get(p.path) ?? 0) < 60_000) return;
      recentFile.set(p.path, now);
      await feed.record({ type: "file.saved", summary: `Saved ${p.path}`, meta: { path: p.path } });
    });

    api.on("compile:done", async (p) => {
      const errs = p.diagnostics.filter((d) => d.severity === "error").length;
      await feed.record({
        type: "compile.done",
        summary: p.ok
          ? `Compiled OK (${Math.round(p.durationMs)} ms)`
          : `Compile failed (${errs} error${errs === 1 ? "" : "s"})`,
        meta: { ok: p.ok },
      });
    });

    api.pipe<{
      issues: Array<{
        pluginId: string;
        severity: string;
        file: string;
        line: number;
        message: string;
        code?: string;
      }>;
      extraReports?: Record<string, unknown>;
    }>("audit:run", async (payload) => {
      const open = (await listThreads(rootOf(), { status: "open" })).filter(
        (t) => t.anchor.kind === "file",
      );
      for (const t of open) {
        payload.issues.push({
          pluginId: "team-hub",
          severity: t.kind === "question" ? "warning" : "info",
          file: String(t.anchor.file),
          line: Number(t.anchor.startLine || 1),
          message: `[Team ${t.kind}] ${t.title}`,
          code: "team-open-thread",
        });
      }
      if (payload.extraReports) {
        payload.extraReports["team-hub"] = {
          openThreads: open.length,
        };
      }
      return payload;
    });

    // ---- chain: Reading / Preview / Notes slots (dormant when upstream absent) ---
    const capture = (kind: TeamThreadKind) => ({
      id: kind === "question" ? "team-ask" : "team-comment",
      priority: 60,
      data: {
        id: kind === "question" ? "team-ask" : "team-comment",
        label: kind === "question" ? "Ask team" : "Team comment",
        kind: "route",
        route: `/api/p/team-hub/capture/${kind === "question" ? "question" : "comment"}`,
        inputPlaceholder:
          kind === "question" ? "Ask your team about this…" : "Leave a comment for your team…",
        tooltip:
          kind === "question"
            ? "Post this region as a question for your teammates"
            : "Open a review thread on this region",
      },
    });
    for (const kind of ["review", "question"] as const) {
      const c = capture(kind);
      api.contribute("reader.selection-actions", c);
      api.contribute("preview.element-actions", {
        id: c.id,
        priority: 60,
        data: {
          ...c.data,
          group: "workbench",
          elementKinds: "*",
        },
      });
    }
    api.contribute("reader.annotation-actions", {
      id: "share-to-team",
      priority: 60,
      data: {
        id: "share-to-team",
        label: "→ Team",
        kind: "route",
        route: "/api/p/team-hub/from-annotation",
        tooltip: "Share this highlight as a team review thread",
      },
    });
    api.contribute("reader.side-panels", {
      id: "team-threads-panel",
      priority: 60,
      data: {
        id: "team-threads-panel",
        label: "Team",
        icon: "users",
        viewRoute: "/api/p/team-hub/ui/index.html?embedded=reader",
        description: "Team threads for the current paper",
      },
    });
    api.contribute("notes.card-actions", {
      id: "share-note-to-team",
      priority: 60,
      data: {
        id: "share-note-to-team",
        label: "Share to team",
        route: "/api/p/team-hub/from-note",
        tooltip: "Open a team thread from this note",
      },
    });

    api.on("reader:annotation:created", async (p) => {
      const ev = p as { paperId?: string; annotation?: { page?: number } };
      await feed.record({
        type: "reader.annotated",
        summary: `New annotation on paper ${ev.paperId ?? "?"}${ev.annotation?.page ? ` p.${ev.annotation.page}` : ""}`,
        meta: { paperId: ev.paperId },
      });
    });

    api.on("notes:created", async (p) => {
      const ev = p as { note?: { id?: string; content?: string } };
      await feed.record({
        type: "notes.created",
        summary: `New quick note: ${(ev.note?.content || "").slice(0, 60)}`,
        meta: { noteId: ev.note?.id },
      });
    });

    // ---- chain: Remote access → joins ------------------------------------------
    api.on("remote:session-opened", async (p) => {
      const ev = p as { session?: { id: string; codeLabel: string; deviceLabel: string } };
      const memberId = INVITE_LABEL_RE.exec(ev.session?.codeLabel || "")?.[1];
      const team = await readTeam(rootOf()).catch(() => null);
      const member = team?.members.find((m) => m.id === memberId);
      if (member) {
        lastSeen.set(member.id, new Date().toISOString());
        await feed.record({
          type: "member.joined",
          summary: `${member.name} joined remotely (${ev.session?.deviceLabel || "device"})`,
          actorId: member.id,
          actorName: member.name,
        });
      }
    });

    // ---- chain: Asking Pi → shared guidelines ----------------------------------
    api.pipe("chat:before", async (payload) => {
      const team = await readTeam(rootOf()).catch(() => null);
      const g = team?.guidelines?.trim();
      if (g && Array.isArray(payload.systemAddons)) {
        payload.systemAddons.push(`Team guidelines (${team!.name}):\n${g}`);
      }
      return payload;
    });

    // ---- chain: Version history participant ------------------------------------
    api.contribute("version.participants", {
      id: "team-hub",
      priority: 40,
      data: {
        id: "team-hub",
        label: "Team threads",
        description: "Review comments and questions",
        icon: "users",
        serviceId: "version.participant.team-hub",
        defaultRestore: false,
      },
    });
    const participant: VersionParticipantHandler = {
      async capture(vCtx) {
        const threads = await listThreads(vCtx.workspaceRoot);
        if (threads.length === 0) return null;
        const items: VersionArchiveItem[] = threads.map((t) => ({
          id: t.id,
          title: t.title,
          subtitle: `${t.kind} · ${t.status}`,
          body: t.messages[0]?.body,
          status: t.status,
          tags: t.tags,
          timestamp: t.updatedAt,
        }));
        return {
          state: { threads },
          items,
          stats: {
            threadCount: threads.length,
            openCount: threads.filter((t) => t.status !== "resolved").length,
          },
        };
      },
      summarizeDiff(prev, next): VersionParticipantChangeSummary {
        const p = new Map(
          ((prev as { threads?: TeamThread[] } | null)?.threads ?? []).map((t) => [t.id, t]),
        );
        const n = new Map(
          ((next as { threads?: TeamThread[] } | null)?.threads ?? []).map((t) => [t.id, t]),
        );
        let added = 0;
        let removed = 0;
        let modified = 0;
        for (const [id, t] of n) {
          const old = p.get(id);
          if (!old) added++;
          else if (old.status !== t.status || old.messages.length !== t.messages.length)
            modified++;
        }
        for (const id of p.keys()) if (!n.has(id)) removed++;
        return {
          changed: added + removed + modified > 0,
          headline:
            added + removed + modified === 0
              ? "No changes"
              : [
                  added && `${added} new`,
                  modified && `${modified} updated`,
                  removed && `${removed} removed`,
                ]
                  .filter(Boolean)
                  .join(", "),
          added,
          removed,
          modified,
        };
      },
    };
    api.provideService("version.participant.team-hub", participant);

    // =========================================================================
    // HTTP routes — each handler is guarded by the SAME route→permission table the
    // remote gateway uses, so local/remote paths can never drift apart.
    // =========================================================================
    type Handler = (
      req: PluginRouteRequest,
      rctx: PluginContext,
      actor: TeamActor,
    ) => Promise<unknown> | unknown;

    const guarded =
      (handler: Handler) => async (req: PluginRouteRequest, rctx: PluginContext) => {
        const actor = await actorFromRequest(req);
        const needed = resolveRoutePermission(
          req.method,
          `/api/p/team-hub${req.path}`,
          contributedRules(rctx),
        ).permission;
        if (needed) {
          const decision = await check(actor, needed, {
            kind: "route",
            method: req.method,
            pathname: `/api/p/team-hub${req.path}`,
          });
          if (!decision.allow) return forbidden(needed, decision);
        }
        return handler(req, rctx, actor);
      };

    const route = (
      method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
      pattern: string,
      handler: Handler,
    ) => api.registerRoute(method, pattern, guarded(handler));

    const publicMember = (m: TeamMember, c: PluginContext = ctx) => ({
      id: m.id,
      name: m.name,
      roleId: m.roleId,
      disabled: Boolean(m.disabled),
      createdAt: m.createdAt,
      lastSeenAt: lastSeen.get(m.id) ?? m.lastSeenAt,
      activeSessions:
        remote()
          ?.listSessions()
          .filter(
            (s) => s.active && INVITE_LABEL_RE.exec(s.codeLabel)?.[1] === m.id,
          ).length ?? 0,
    });

    const requireTeam = async (root: string) => {
      const team = await readTeam(root);
      if (!team) throw Object.assign(new Error("Create a team first."), { status: 409 });
      return team;
    };

    const asError = (err: unknown) => ({
      status: (err as { status?: number })?.status ?? 400,
      body: { error: err instanceof Error ? err.message : String(err) },
    });

    const noWorkspace = { status: 400, body: { error: "No workspace folder is open." } };

    // --- identity & catalog ---
    route("GET", "/me", async (_req, rctx, actor) => {
      const team = await readTeam(rootOf(rctx));
      const roles = roleCatalog(team, rctx);
      const perms = declaredPermissions(rctx);
      return {
        actor: {
          id: actor.id,
          name: actor.name,
          kind: actor.kind,
          roleId: actor.roleId,
          roleLabel: roles.find((r) => r.id === actor.roleId)?.label ?? actor.roleId,
        },
        grants: actor.grants,
        permissions: perms.filter((p) => grantsCover(actor.grants, p.id)).map((p) => p.id),
        team: team
          ? { exists: true, name: team.name, enforce: team.enforce }
          : { exists: false, name: "", enforce: false },
        remote: { available: Boolean(remote()) },
      };
    });

    route("POST", "/check", async (req, _rctx, actor) => {
      const body = (req.body || {}) as { permission?: string; resource?: TeamResource };
      const permission = trimStr(body.permission, 120);
      if (!permission) return { status: 400, body: { error: "permission is required" } };
      const decision = await check(actor, permission, body.resource);
      return { actorId: actor.id, permission, ...decision };
    });

    route("GET", "/team", async (_req, rctx, actor) => {
      const root = rootOf(rctx);
      const team = await readTeam(root);
      const remoteSvc = remote();
      const remoteStatus = remoteSvc?.getStatus();
      return {
        exists: Boolean(team),
        actorId: actor.id,
        team: team
          ? {
              name: team.name,
              createdAt: team.createdAt,
              enforce: team.enforce,
              guestRole: team.guestRole,
              guidelines: team.guidelines,
              members: team.members.map((m) => publicMember(m, rctx)),
            }
          : null,
        roles: roleCatalog(team, rctx),
        permissions: declaredPermissions(rctx),
        remote: {
          available: Boolean(remoteSvc),
          running: Boolean(remoteStatus?.running),
          baseUrl: remoteStatus?.baseUrl ?? null,
        },
      };
    });

    route("GET", "/permissions", async (_req, rctx) => ({
      permissions: declaredPermissions(rctx),
    }));

    route("GET", "/roles", async (_req, rctx) => ({
      roles: roleCatalog(await readTeam(rootOf(rctx)), rctx),
    }));

    // --- team lifecycle ---
    route("POST", "/team", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      if (!root) return noWorkspace;
      if (await readTeam(root)) {
        return { status: 409, body: { error: "A team already exists in this workspace." } };
      }
      const body = (req.body || {}) as { name?: string; enforce?: boolean };
      const team = await createTeam(root, {
        name: trimStr(body.name, 80),
        enforce: body.enforce,
      });
      await refreshCache();
      await ctx.emitEvent("team:created", { team: { name: team.name, enforce: team.enforce } });
      ctx.pushClientEvent("team:changed", { kind: "team-created" });
      await record(actor, "team.created", `${actor.name} created team "${team.name}"`);
      return { status: 201, body: { ok: true, name: team.name, enforce: team.enforce } };
    });

    route("PUT", "/team", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      const body = (req.body || {}) as {
        name?: string;
        enforce?: boolean;
        guestRole?: string;
        guidelines?: string;
      };
      try {
        const team = await requireTeam(root);
        if (body.enforce !== undefined && Boolean(body.enforce) !== team.enforce) {
          const d = await check(actor, "host.admin");
          if (!d.allow) return forbidden("host.admin", d);
        }
        const roles = roleCatalog(team, rctx);
        if (
          body.guestRole !== undefined &&
          body.guestRole !== GUEST_ROLE_NONE &&
          !roles.some((r) => r.id === body.guestRole)
        ) {
          return { status: 400, body: { error: "Unknown guest role." } };
        }
        if (body.guestRole !== undefined && body.guestRole !== GUEST_ROLE_NONE) {
          const target = roles.find((r) => r.id === body.guestRole)!;
          if (!grantsSubsume(actor.grants, target.permissions)) {
            return { status: 403, body: { error: "You cannot grant more than you hold." } };
          }
        }
        await mutateTeam(root, (t) => {
          if (body.name !== undefined) t.name = trimStr(body.name, 80) || t.name;
          if (body.enforce !== undefined) t.enforce = Boolean(body.enforce);
          if (body.guestRole !== undefined) t.guestRole = body.guestRole;
          if (body.guidelines !== undefined) t.guidelines = trimStr(body.guidelines, 4000);
        });
        await refreshCache();
        ctx.pushClientEvent("team:changed", { kind: "team-updated" });
        await record(actor, "team.updated", `${actor.name} updated team settings`);
        return { ok: true };
      } catch (err) {
        return asError(err);
      }
    });

    // --- members ---
    const roleAssignable = (
      actor: TeamActor,
      roleId: string,
      team: TeamConfig,
      rctx: PluginContext,
    ): string | null => {
      const role = roleCatalog(team, rctx).find((r) => r.id === roleId);
      if (!role) return "Unknown role.";
      if (!grantsSubsume(actor.grants, role.permissions)) {
        return "You cannot grant a role that has more power than you hold.";
      }
      return null;
    };

    route("POST", "/members", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      const body = (req.body || {}) as { name?: string; roleId?: string };
      const name = trimStr(body.name, 60);
      if (!name) return { status: 400, body: { error: "name is required" } };
      try {
        const team = await requireTeam(root);
        const roleId = body.roleId || "reviewer";
        const bad = roleAssignable(actor, roleId, team, rctx);
        if (bad) return { status: 403, body: { error: bad } };
        const member: TeamMember = {
          id: newId("m"),
          name,
          roleId,
          createdAt: new Date().toISOString(),
          inviteCodeIds: [],
        };
        await mutateTeam(root, (t) => {
          t.members.push(member);
        });
        await refreshCache();
        await ctx.emitEvent("team:member-added", { member: publicMember(member, rctx) });
        ctx.pushClientEvent("team:changed", { kind: "member-added" });
        await record(actor, "member.added", `${actor.name} added ${name} as ${roleId}`);
        return { status: 201, body: { ok: true, member: publicMember(member, rctx) } };
      } catch (err) {
        return asError(err);
      }
    });

    route("PATCH", "/members/:id", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      const body = (req.body || {}) as { name?: string; roleId?: string; disabled?: boolean };
      try {
        const team = await requireTeam(root);
        const current = team.members.find((m) => m.id === req.params.id);
        if (!current) return { status: 404, body: { error: "Member not found" } };
        if (body.roleId !== undefined) {
          const bad = roleAssignable(actor, body.roleId, team, rctx);
          if (bad) return { status: 403, body: { error: bad } };
        }
        const currentRole = roleCatalog(team, rctx).find((r) => r.id === current.roleId);
        if (currentRole && !grantsSubsume(actor.grants, currentRole.permissions)) {
          return { status: 403, body: { error: "You cannot modify a member who outranks you." } };
        }
        let revoke: string[] = [];
        const updated = await mutateTeam(root, (t) => {
          const m = t.members.find((x) => x.id === req.params.id)!;
          if (body.name !== undefined) m.name = trimStr(body.name, 60) || m.name;
          if (body.roleId !== undefined) m.roleId = body.roleId;
          if (body.disabled !== undefined) {
            m.disabled = Boolean(body.disabled);
            if (m.disabled) revoke = [...m.inviteCodeIds];
          }
          return { ...m };
        });
        for (const codeId of revoke) {
          remote()?.revokeCode(codeId, { revokeSessions: true });
        }
        await refreshCache();
        await ctx.emitEvent("team:member-updated", { member: publicMember(updated, rctx) });
        ctx.pushClientEvent("team:changed", { kind: "member-updated" });
        await record(actor, "member.updated", `${actor.name} updated ${updated.name}`);
        return { ok: true, member: publicMember(updated, rctx) };
      } catch (err) {
        return asError(err);
      }
    });

    route("DELETE", "/members/:id", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      try {
        const team = await requireTeam(root);
        const current = team.members.find((m) => m.id === req.params.id);
        if (!current) return { status: 404, body: { error: "Member not found" } };
        const currentRole = roleCatalog(team, rctx).find((r) => r.id === current.roleId);
        if (currentRole && !grantsSubsume(actor.grants, currentRole.permissions)) {
          return { status: 403, body: { error: "You cannot remove a member who outranks you." } };
        }
        await mutateTeam(root, (t) => {
          t.members = t.members.filter((m) => m.id !== req.params.id);
        });
        for (const codeId of current.inviteCodeIds) {
          remote()?.revokeCode(codeId, { revokeSessions: true });
        }
        await refreshCache();
        await ctx.emitEvent("team:member-removed", { memberId: current.id });
        ctx.pushClientEvent("team:changed", { kind: "member-removed" });
        await record(actor, "member.removed", `${actor.name} removed ${current.name}`);
        return { ok: true };
      } catch (err) {
        return asError(err);
      }
    });

    route("POST", "/members/:id/invite", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      const body = (req.body || {}) as { ttlMinutes?: number; maxUses?: number };
      const svc = remote();
      if (!svc) {
        return {
          status: 409,
          body: {
            error: "Remote Access plugin is not active — enable it to invite members.",
            code: "REMOTE_UNAVAILABLE",
          },
        };
      }
      try {
        const team = await requireTeam(root);
        const member = team.members.find((m) => m.id === req.params.id);
        if (!member) return { status: 404, body: { error: "Member not found" } };
        if (member.disabled) return { status: 409, body: { error: "Member is disabled." } };
        const issued = svc.issueCode({
          label: `team:${member.id}`,
          ttlMinutes: Number(body.ttlMinutes) > 0 ? Number(body.ttlMinutes) : undefined,
          maxUses: Number(body.maxUses) > 0 ? Number(body.maxUses) : 1,
        });
        await mutateTeam(root, (t) => {
          const m = t.members.find((x) => x.id === member.id)!;
          m.inviteCodeIds = [...m.inviteCodeIds, issued.id].slice(-20);
        });
        await ctx.emitEvent("team:member-invited", { memberId: member.id, codeId: issued.id });
        await record(actor, "member.invited", `${actor.name} invited ${member.name}`);
        return {
          status: 201,
          body: {
            ok: true,
            code: issued.code,
            magicLink: issued.magicLink,
            expiresAt: issued.expiresAt,
            remoteRunning: svc.getStatus().running,
          },
        };
      } catch (err) {
        return asError(err);
      }
    });

    // --- custom roles ---
    const parseRoleBody = (body: Record<string, unknown>) => {
      const permissions = Array.isArray(body.permissions)
        ? [
            ...new Set(
              (body.permissions as unknown[])
                .filter((p): p is string => typeof p === "string")
                .map((p) => p.trim())
                .filter((p) => /^[a-zA-Z0-9_.:*-]{1,100}$/.test(p)),
            ),
          ].slice(0, 200)
        : [];
      return {
        label: trimStr(body.label, 60),
        description: trimStr(body.description, 200) || undefined,
        permissions,
      };
    };

    route("POST", "/roles", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      const body = (req.body || {}) as Record<string, unknown>;
      const parsed = parseRoleBody(body);
      const id = slugifyRoleId(trimStr(body.id, 40) || parsed.label);
      if (!id || !parsed.label) {
        return { status: 400, body: { error: "label is required" } };
      }
      if (id === GUEST_ROLE_NONE) {
        return { status: 400, body: { error: `"${GUEST_ROLE_NONE}" is reserved.` } };
      }
      try {
        const team = await requireTeam(root);
        if (roleCatalog(team, rctx).some((r) => r.id === id)) {
          return { status: 409, body: { error: `Role "${id}" already exists.` } };
        }
        if (!grantsSubsume(actor.grants, parsed.permissions)) {
          return { status: 403, body: { error: "You cannot grant more than you hold." } };
        }
        const role: CustomRoleDef = { id, ...parsed };
        await mutateTeam(root, (t) => {
          t.customRoles.push(role);
        });
        await ctx.emitEvent("team:role-changed", { roleId: id, kind: "created" });
        ctx.pushClientEvent("team:changed", { kind: "role-created" });
        await record(actor, "role.created", `${actor.name} created role ${parsed.label}`);
        return { status: 201, body: { ok: true, role } };
      } catch (err) {
        return asError(err);
      }
    });

    route("PUT", "/roles/:id", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      const parsed = parseRoleBody((req.body || {}) as Record<string, unknown>);
      try {
        const team = await requireTeam(root);
        if (BUILTIN_ROLE_IDS.has(req.params.id)) {
          return { status: 409, body: { error: "Built-in roles cannot be edited." } };
        }
        const existing = team.customRoles.find((r) => r.id === req.params.id);
        if (!existing) return { status: 404, body: { error: "Custom role not found" } };
        if (!grantsSubsume(actor.grants, parsed.permissions)) {
          return { status: 403, body: { error: "You cannot grant more than you hold." } };
        }
        await mutateTeam(root, (t) => {
          const r = t.customRoles.find((x) => x.id === req.params.id)!;
          if (parsed.label) r.label = parsed.label;
          r.description = parsed.description;
          r.permissions = parsed.permissions;
        });
        await ctx.emitEvent("team:role-changed", { roleId: req.params.id, kind: "updated" });
        ctx.pushClientEvent("team:changed", { kind: "role-updated" });
        await record(actor, "role.updated", `${actor.name} updated role ${req.params.id}`);
        return { ok: true };
      } catch (err) {
        return asError(err);
      }
    });

    route("DELETE", "/roles/:id", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      try {
        const team = await requireTeam(root);
        if (BUILTIN_ROLE_IDS.has(req.params.id)) {
          return { status: 409, body: { error: "Built-in roles cannot be deleted." } };
        }
        if (!team.customRoles.some((r) => r.id === req.params.id)) {
          return { status: 404, body: { error: "Custom role not found" } };
        }
        if (
          team.members.some((m) => m.roleId === req.params.id) ||
          team.guestRole === req.params.id
        ) {
          return { status: 409, body: { error: "Role is still assigned — reassign first." } };
        }
        await mutateTeam(root, (t) => {
          t.customRoles = t.customRoles.filter((r) => r.id !== req.params.id);
        });
        await ctx.emitEvent("team:role-changed", { roleId: req.params.id, kind: "deleted" });
        ctx.pushClientEvent("team:changed", { kind: "role-deleted" });
        await record(actor, "role.deleted", `${actor.name} deleted role ${req.params.id}`);
        return { ok: true };
      } catch (err) {
        return asError(err);
      }
    });

    // --- threads (review comments + questions) ---
    route("GET", "/threads", async (req, rctx) => {
      const q = req.query;
      const threads = await listThreads(rootOf(rctx), {
        kind: q.kind === "review" || q.kind === "question" ? q.kind : undefined,
        status:
          q.status === "open" || q.status === "answered" || q.status === "resolved"
            ? q.status
            : undefined,
        paperId: q.paperId || undefined,
        file: q.file || undefined,
        assigneeId: q.assigneeId || undefined,
      });
      return { threads };
    });

    route("GET", "/threads/:id", async (req, rctx) => {
      const t = await getThread(rootOf(rctx), req.params.id);
      return t ? { thread: t } : { status: 404, body: { error: "Thread not found" } };
    });

    route("POST", "/threads", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      if (!root) return noWorkspace;
      const body = (req.body || {}) as Partial<TeamThreadDraft>;
      try {
        await requireTeam(root);
        const thread = await threadsService.create(
          {
            kind: body.kind === "question" ? "question" : "review",
            title: body.title,
            body: trimStr(body.body, 8000),
            anchor: body.anchor,
            assigneeId: body.assigneeId,
            tags: body.tags,
          },
          actor,
        );
        return { status: 201, body: { ok: true, thread } };
      } catch (err) {
        return asError(err);
      }
    });

    route("POST", "/threads/:id/messages", async (req, rctx, actor) => {
      try {
        const body = (req.body || {}) as { body?: string };
        const thread = await threadsService.reply(
          req.params.id,
          trimStr(body.body, 8000),
          actor,
        );
        return thread
          ? { ok: true, thread }
          : { status: 404, body: { error: "Thread not found" } };
      } catch (err) {
        return asError(err);
      }
    });

    route("POST", "/threads/:id/status", async (req, rctx, actor) => {
      const body = (req.body || {}) as { status?: string };
      if (body.status !== "open" && body.status !== "answered" && body.status !== "resolved") {
        return { status: 400, body: { error: "status must be open | answered | resolved" } };
      }
      const thread = await threadsService.setStatus(req.params.id, body.status, actor);
      return thread ? { ok: true, thread } : { status: 404, body: { error: "Thread not found" } };
    });

    route("POST", "/threads/:id/assign", async (req, rctx, actor) => {
      const body = (req.body || {}) as { assigneeId?: string | null };
      const root = rootOf(rctx);
      try {
        const team = await requireTeam(root);
        if (body.assigneeId && !team.members.some((m) => m.id === body.assigneeId)) {
          return { status: 400, body: { error: "Unknown assignee." } };
        }
        const thread = await assignThread(root, req.params.id, body.assigneeId || null);
        if (!thread) return { status: 404, body: { error: "Thread not found" } };
        await ctx.emitEvent("team:thread-assigned", { thread });
        ctx.pushClientEvent("team:changed", { kind: "thread-assigned", thread });
        await record(actor, "thread.assigned", `${actor.name} assigned "${thread.title}"`, {
          threadId: thread.id,
        });
        return { ok: true, thread };
      } catch (err) {
        return asError(err);
      }
    });

    route("DELETE", "/threads/:id", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      const thread = await getThread(root, req.params.id);
      if (!thread) return { status: 404, body: { error: "Thread not found" } };
      const own = thread.messages[0]?.authorId === actor.id;
      if (!own) {
        const d = await check(actor, "team.resolve");
        if (!d.allow) return forbidden("team.resolve", d);
      }
      await deleteThread(root, req.params.id);
      ctx.pushClientEvent("team:changed", { kind: "thread-deleted", id: req.params.id });
      await record(actor, "thread.deleted", `${actor.name} deleted "${thread.title}"`);
      return { ok: true };
    });

    route("POST", "/threads/:id/ai-draft", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      const thread = await getThread(root, req.params.id);
      if (!thread) return { status: 404, body: { error: "Thread not found" } };
      const transcript = thread.messages
        .map((m) => `${m.authorName}${m.kind === "ai-draft" ? " (AI draft)" : ""}: ${m.body}`)
        .join("\n\n");
      const res = await rctx.streamPiCompletion({
        systemPrompt:
          "You help a research team answer review comments and questions about a paper manuscript. " +
          "Reply with a concise, concrete, collegial draft answer. If the answer needs data you don't have, say what is missing.",
        userPrompt: `Thread: ${thread.title}\nAnchor: ${JSON.stringify(thread.anchor)}\n\n${transcript}\n\nDraft a reply.`,
      });
      if (!res.ok || !res.text?.trim()) {
        return {
          status: 502,
          body: {
            error: res.errorMessage || "Pi did not return a draft.",
            code: res.errorCode || "NO_DRAFT",
          },
        };
      }
      const updated = await addMessage(root, thread.id, PI_ACTOR, res.text, "ai-draft");
      ctx.pushClientEvent("team:changed", { kind: "thread-replied", thread: updated });
      await record(actor, "thread.ai-draft", `${actor.name} requested a Pi draft for "${thread.title}"`, {
        threadId: thread.id,
      });
      return { ok: true, thread: updated };
    });

    // --- capture routes (Reader / Preview / Notes slot actions) ---
    const captureFrom = (kind: TeamThreadKind) =>
      guarded(async (req, rctx, actor) => {
        const root = rootOf(rctx);
        if (!root) return noWorkspace;
        const b = (req.body || {}) as {
          paperId?: string | null;
          paperTitle?: string;
          page?: number;
          rect?: { x: number; y: number; width: number; height: number };
          label?: string;
          content?: string;
          file?: string;
          startLine?: number;
          endLine?: number;
          elementKind?: string;
          latexSource?: string;
        };
        const text = trimStr(b.content, 8000);
        if (!text) {
          return {
            status: 400,
            body: { error: "Write a short message for your team first." },
          };
        }
        let anchor: TeamThreadAnchor = { kind: "general" };
        if (b.file) {
          anchor = {
            kind: "file",
            file: String(b.file),
            startLine: b.startLine,
            endLine: b.endLine,
            quote: b.latexSource ? trimStr(b.latexSource, 600) : undefined,
            elementKind: b.elementKind,
          };
        } else if (b.paperId) {
          anchor = {
            kind: "paper",
            paperId: String(b.paperId),
            paperTitle: b.paperTitle,
            page: b.page,
            rect: b.rect,
            quote: b.label ? trimStr(b.label, 400) : undefined,
          };
        }
        try {
          await requireTeam(root);
          const thread = await threadsService.create(
            { kind, body: text, anchor, tags: b.elementKind ? [b.elementKind] : [] },
            actor,
          );
          return { status: 201, body: { ok: true, thread } };
        } catch (err) {
          return asError(err);
        }
      });
    api.registerRoute("POST", "/capture/comment", captureFrom("review"));
    api.registerRoute("POST", "/capture/question", captureFrom("question"));

    route("POST", "/from-annotation", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      if (!root) return noWorkspace;
      const b = (req.body || {}) as {
        paperId?: string | null;
        paperTitle?: string;
        annotation?: {
          id?: string;
          page?: number;
          note?: string;
          text?: string;
          rects?: Array<{ x: number; y: number; width: number; height: number }>;
        };
      };
      if (!b.annotation || !b.paperId) {
        return { status: 400, body: { error: "paperId and annotation are required." } };
      }
      const ann = b.annotation;
      const note = trimStr(ann.note, 4000);
      const quote = trimStr(ann.text, 600);
      try {
        await requireTeam(root);
        const thread = await threadsService.create(
          {
            kind: "review",
            body: note || quote || `Highlight on p.${ann.page ?? 1}`,
            anchor: {
              kind: "paper",
              paperId: String(b.paperId),
              paperTitle: b.paperTitle,
              page: ann.page,
              annotationId: ann.id,
              quote,
              rect: ann.rects?.[0],
            },
          },
          actor,
        );
        return { status: 201, body: { ok: true, thread, message: "Shared with team" } };
      } catch (err) {
        return asError(err);
      }
    });

    route("POST", "/from-note", async (req, rctx, actor) => {
      const root = rootOf(rctx);
      if (!root) return noWorkspace;
      const b = (req.body || {}) as {
        note?: {
          id?: string;
          content?: string;
          source?: { paperId?: string; paperTitle?: string; page?: number };
        };
      };
      const content = trimStr(b.note?.content, 8000);
      if (!b.note?.id || !content) {
        return { status: 400, body: { error: "note.id and note.content are required." } };
      }
      const src = b.note.source;
      const anchor: TeamThreadAnchor = src?.paperId
        ? {
            kind: "paper",
            paperId: src.paperId,
            paperTitle: src.paperTitle,
            page: src.page,
          }
        : { kind: "note", noteId: b.note.id, excerpt: content.slice(0, 200) };
      try {
        await requireTeam(root);
        const thread = await threadsService.create(
          { kind: "review", body: content, anchor, meta: { noteId: b.note.id } },
          actor,
        );
        return { status: 201, body: { ok: true, thread, message: "Shared with team" } };
      } catch (err) {
        return asError(err);
      }
    });

    route("GET", "/activity", async (req, rctx) => ({
      activity: await listActivity(rootOf(rctx), {
        limit: Number(req.query.limit) || 100,
        type: req.query.type || undefined,
      }),
    }));

    api.onDispose(() => {
      lastSeen.clear();
      recentAudit.clear();
      recentFile.clear();
    });
  },
});
