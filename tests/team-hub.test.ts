import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPaperPiApp, type PaperPiKernel } from "../kernel/server.ts";
import {
  BUILTIN_ROLES,
  compileContributedRules,
  grantsCover,
  grantsSubsume,
  mergeRoleCatalog,
  resolveRoutePermission,
} from "../plugins/team-hub/access.ts";
import type { RemoteAuthorizePayload } from "../sdk/index.ts";

const tempDirs: string[] = [];
const origStateDir = process.env.PAPERPI_STATE_DIR;
const origAgentDir = process.env.PI_CODING_AGENT_DIR;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  delete (globalThis as Record<string, unknown>).__teamStub;
  if (origStateDir === undefined) delete process.env.PAPERPI_STATE_DIR;
  else process.env.PAPERPI_STATE_DIR = origStateDir;
  if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = origAgentDir;
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Team Hub: pure permission model", () => {
  it("matches glob grants and prevents privilege escalation", () => {
    assert.ok(grantsCover(["*"], "anything.at.all"));
    assert.ok(grantsCover(["read.*"], "read.view"));
    assert.ok(!grantsCover(["read.*"], "write.edit"));
    assert.ok(grantsCover(["plugin:*:read"], "plugin:vector-studio:read"));
    assert.ok(!grantsCover(["plugin:*:read"], "plugin:vector-studio:write"));
    assert.ok(grantsCover(["plugin:*"], "plugin:x:write"));

    const reviewer = BUILTIN_ROLES.find((r) => r.id === "reviewer")!;
    const viewer = BUILTIN_ROLES.find((r) => r.id === "viewer")!;
    const editor = BUILTIN_ROLES.find((r) => r.id === "editor")!;
    assert.ok(grantsSubsume(reviewer.permissions, viewer.permissions));
    assert.ok(!grantsSubsume(viewer.permissions, reviewer.permissions));
    assert.ok(!grantsSubsume(reviewer.permissions, editor.permissions));
    assert.ok(grantsSubsume(["*"], ["*"]));
    assert.ok(!grantsSubsume(editor.permissions, ["*"]));
  });

  it("resolves route permissions with core > contributed > derived > deny-unknown precedence", () => {
    const contributed = compileContributedRules([
      {
        pluginId: "demo",
        permission: {
          id: "demo.run",
          label: "Run demo",
          routes: [
            { method: "POST", pattern: "/api/p/demo/runs/:id" },
            // A plugin trying to loosen a core rule must lose:
            { method: "POST", pattern: "/api/file" },
          ],
        },
      },
    ]);

    assert.equal(resolveRoutePermission("POST", "/api/file", contributed).permission, "write.edit");
    assert.equal(resolveRoutePermission("POST", "/api/p/demo/runs/7", contributed).permission, "demo.run");
    assert.equal(resolveRoutePermission("GET", "/api/p/demo/runs/7", contributed).permission, "plugin:demo:read");
    assert.equal(resolveRoutePermission("POST", "/api/p/other/thing", contributed).permission, "plugin:other:write");
    assert.equal(resolveRoutePermission("POST", "/api/plugins/team-hub/toggle").permission, "host.admin");
    assert.equal(resolveRoutePermission("GET", "/api/fs/browse").permission, "host.admin");
    assert.equal(resolveRoutePermission("POST", "/api/pi/sessions/abc/chat").permission, "ask.pi");
    assert.equal(resolveRoutePermission("POST", "/api/pi/rewrite").permission, "write.rewrite");
    assert.equal(resolveRoutePermission("GET", "/api/files").permission, "read.view");
    // Unknown mutating core route is denied by default
    assert.equal(resolveRoutePermission("POST", "/api/brand-new").permission, "host.admin");
    // Static shell assets and self-introspection are public once authenticated
    assert.equal(resolveRoutePermission("GET", "/assets/app.js").permission, null);
    assert.equal(resolveRoutePermission("GET", "/api/p/team-hub/me").permission, null);
    assert.equal(resolveRoutePermission("POST", "/api/p/team-hub/members").permission, "team.manage");
    assert.equal(resolveRoutePermission("POST", "/api/p/team-hub/threads/t1/status").permission, "team.resolve");
  });

  it("applies defaultRoles from custom contributed permissions without escalating built-in permissions", () => {
    const roles = mergeRoleCatalog(
      [],
      [],
      [
        {
          id: "translator.use",
          label: "Use Translator",
          defaultRoles: ["owner", "editor", "reviewer"],
        },
        {
          id: "host.admin",
          label: "Attempted escalation",
          defaultRoles: ["viewer", "reviewer"],
        },
      ],
    );
    const reviewer = roles.find((r) => r.id === "reviewer")!;
    const editor = roles.find((r) => r.id === "editor")!;
    const viewer = roles.find((r) => r.id === "viewer")!;
    assert.ok(grantsCover(reviewer.permissions, "translator.use"));
    assert.ok(grantsCover(editor.permissions, "translator.use"));
    assert.ok(!grantsCover(viewer.permissions, "translator.use"));
    assert.ok(!grantsCover(viewer.permissions, "host.admin"));
    assert.ok(!grantsCover(reviewer.permissions, "host.admin"));
  });
});

// A stand-in for the real remote-access plugin: in-memory sessions we fully control.
const REMOTE_STUB = `
import { definePaperPiSurface } from "paperpi/sdk";
export const paperpi = definePaperPiSurface({
  manifest: { id: "remote-stub", name: "Remote Stub", version: "0.0.1", description: "test double for remote.access" },
  setup(api) {
    const g = globalThis;
    g.__teamStub = g.__teamStub || { sessions: new Map(), codes: new Map(), revoked: [], n: 0 };
    const st = g.__teamStub;
    api.provideService("remote.access", {
      getStatus: () => ({ running: true, baseUrl: "http://remote.test" }),
      issueCode(opts) {
        const id = "code" + (++st.n);
        const rec = { id, code: "AAAA-000" + st.n, label: (opts && opts.label) || "", expiresAt: Date.now() + 600000,
          maxUses: opts && opts.maxUses !== undefined ? opts.maxUses : null, magicLink: "http://remote.test/?code=AAAA-000" + st.n };
        st.codes.set(id, rec);
        return rec;
      },
      revokeCode(id) { st.revoked.push(id); for (const s of st.sessions.values()) if (s.codeId === id) s.active = false; return st.codes.has(id); },
      getSession: (id) => st.sessions.get(id) || null,
      listSessions: () => [...st.sessions.values()],
      revokeSession(id) { const s = st.sessions.get(id); if (s) s.active = false; return Boolean(s); },
    });
    // A third-party "policy" plugin would use the open pipe exactly like this:
    api.pipe("team:authorize", (p) => {
      if (p.permission === "write.compile" && globalThis.__teamStub.freeze) {
        p.decision = { allow: false, reason: "Release freeze in effect", source: "remote-stub" };
      }
      return p;
    });
  },
});
`;

interface StubSession {
  id: string;
  codeId: string;
  codeLabel: string;
  deviceLabel: string;
  ip: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  active: boolean;
}

async function bootKernel(): Promise<{ kernel: PaperPiKernel; ws: string }> {
  process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-team-state-");
  process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-team-agent-");
  const ws = await makeTempDir("paperpi-team-ws-");
  await fsp.writeFile(path.join(ws, "main.tex"), "\\documentclass{article}\n", "utf8");
  const kernel = await createPaperPiApp({
    repoRoot: path.resolve(import.meta.dirname, ".."),
    workspaceRoot: ws,
    watch: false,
  });
  return { kernel, ws };
}

async function installRemoteStub(kernel: PaperPiKernel, ws: string): Promise<void> {
  const dir = path.join(ws, ".paperpi", "plugins");
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, "remote-stub.ts"), REMOTE_STUB, "utf8");
  // Replace the real remote.access provider by our stub for deterministic sessions.
  await kernel.app.request("/api/plugins/remote-access/toggle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  const res = await kernel.app.request("/api/plugins/reload", { method: "POST" });
  assert.equal(res.status, 200);
}

function addSession(id: string, codeId: string, codeLabel: string): StubSession {
  const st = (globalThis as Record<string, any>).__teamStub;
  const s: StubSession = {
    id,
    codeId,
    codeLabel,
    deviceLabel: "Test Device",
    ip: "203.0.113.9",
    createdAt: Date.now(),
    lastSeenAt: Date.now(),
    expiresAt: Date.now() + 3_600_000,
    active: true,
  };
  st.sessions.set(id, s);
  return s;
}

function api(kernel: PaperPiKernel, session?: string) {
  const call = async (method: string, route: string, body?: unknown) => {
    const res = await kernel.app.request(`/api/p/team-hub${route}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(session ? { "x-paperpi-remote-session": session } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { status: res.status, json };
  };
  return call;
}

async function gatewayVerdict(
  kernel: PaperPiKernel,
  session: StubSession,
  method: string,
  pathname: string,
) {
  const payload = await kernel.eventBus.runPipe<RemoteAuthorizePayload>("remote:authorize", {
    method,
    pathname,
    search: "",
    session,
    denials: [],
  });
  return payload.denials;
}

describe("Team Hub: collaboration, roles and remote enforcement", () => {
  it("stays dormant and writes nothing until a team is created", async () => {
    const { kernel, ws } = await bootKernel();
    try {
      const host = api(kernel);
      const me = await host("GET", "/me");
      assert.equal(me.status, 200);
      assert.equal(me.json.actor.kind, "host");
      assert.equal(me.json.team.exists, false);
      assert.equal((await host("GET", "/team")).json.exists, false);
      assert.deepEqual((await host("GET", "/threads")).json.threads, []);
      assert.equal(fs.existsSync(path.join(ws, ".paperpi", "team")), false);

      // Threads cannot be created before the team exists
      const early = await host("POST", "/threads", { kind: "question", body: "hello?" });
      assert.equal(early.status, 409);
      assert.equal(fs.existsSync(path.join(ws, ".paperpi", "team")), false);
    } finally {
      await kernel.shutdown();
    }
  });

  it("runs the full chain: invite → role-scoped actors → threads/Q&A → gateway enforcement → open policy pipes", async () => {
    const { kernel, ws } = await bootKernel();
    try {
      await installRemoteStub(kernel, ws);
      const host = api(kernel);

      // --- host creates the team, adds members, invites through remote.access ---
      assert.equal((await host("POST", "/team", { name: "Lab" })).status, 201);
      const alice = (await host("POST", "/members", { name: "Alice", roleId: "reviewer" })).json.member;
      const bob = (await host("POST", "/members", { name: "Bob", roleId: "editor" })).json.member;
      assert.ok(alice.id.startsWith("m_"));

      const invite = await host("POST", `/members/${alice.id}/invite`, {});
      assert.equal(invite.status, 201);
      assert.match(invite.json.code, /^AAAA-/);
      assert.equal(invite.json.magicLink.startsWith("http://remote.test/?code="), true);
      const stub = (globalThis as Record<string, any>).__teamStub;
      const issued = [...stub.codes.values()].find((c: any) => c.label === `team:${alice.id}`);
      assert.ok(issued, "invite code must carry the team:<memberId> label");
      assert.equal(issued.maxUses, 1);

      const inviteBob = await host("POST", `/members/${bob.id}/invite`, {});
      assert.equal(inviteBob.status, 201);
      const sAlice = addSession("s-alice", issued.id, `team:${alice.id}`);
      const bobCode = [...stub.codes.values()].find((c: any) => c.label === `team:${bob.id}`);
      const sBob = addSession("s-bob", bobCode.id, `team:${bob.id}`);
      const sGuest = addSession("s-guest", "other", "Auto");

      // --- identities resolve from the gateway-stamped session header ---
      const aliceApi = api(kernel, "s-alice");
      const bobApi = api(kernel, "s-bob");
      const guestApi = api(kernel, "s-guest");
      const aliceMe = (await aliceApi("GET", "/me")).json;
      assert.equal(aliceMe.actor.name, "Alice");
      assert.equal(aliceMe.actor.roleId, "reviewer");
      assert.ok(aliceMe.permissions.includes("team.comment"));
      assert.ok(!aliceMe.permissions.includes("write.edit"));
      assert.equal((await guestApi("GET", "/me")).json.actor.roleId, "viewer");

      // --- review comment + question through the reader/preview capture routes ---
      const q = await aliceApi("POST", "/capture/question", {
        content: "Why does Eq. 3 drop the bias term?",
        file: "sections/method.tex",
        startLine: 12,
        endLine: 14,
        latexSource: "\\begin{equation}y=wx\\end{equation}",
        elementKind: "equation",
      });
      assert.equal(q.status, 201);
      assert.equal(q.json.thread.kind, "question");
      assert.equal(q.json.thread.anchor.kind, "file");
      assert.equal(q.json.thread.anchor.startLine, 12);
      const threadId = q.json.thread.id as string;

      const rv = await aliceApi("POST", "/from-annotation", {
        paperId: "paper-1",
        paperTitle: "Attention Is All You Need",
        annotation: { id: "a1", page: 3, note: "Check this claim", text: "O(n^2) memory" },
      });
      assert.equal(rv.status, 201);
      assert.equal(rv.json.thread.anchor.kind, "paper");
      assert.equal((await aliceApi("POST", "/from-note", { note: { id: "n1", content: "Idea: ablate heads" } })).status, 201);
      assert.equal((await aliceApi("POST", "/capture/comment", { content: "   " })).status, 400);

      // --- role-scoped actions ---
      assert.equal((await aliceApi("POST", "/members", { name: "Mallory", roleId: "owner" })).status, 403);
      assert.equal((await aliceApi("POST", `/threads/${threadId}/status`, { status: "resolved" })).status, 403);
      assert.equal((await aliceApi("PUT", "/team", { enforce: false })).status, 403);
      assert.equal((await guestApi("POST", "/threads", { kind: "question", body: "x" })).status, 403);

      // Bob (editor) answers → question flips to "answered", then resolves it
      const reply = await bobApi("POST", `/threads/${threadId}/messages`, { body: "Bias is folded into W." });
      assert.equal(reply.status, 200);
      assert.equal(reply.json.thread.status, "answered");
      assert.equal(reply.json.thread.messages.length, 2);
      assert.equal(reply.json.thread.messages[1].authorName, "Bob");
      const resolved = await bobApi("POST", `/threads/${threadId}/status`, { status: "resolved" });
      assert.equal(resolved.json.thread.status, "resolved");

      // --- privilege-escalation guard with a custom role ---
      const lead = await host("POST", "/roles", {
        label: "Lead",
        permissions: ["team.manage", "read.*", "plugin:*:read"],
      });
      assert.equal(lead.status, 201);
      const cara = (await host("POST", "/members", { name: "Cara", roleId: "lead" })).json.member;
      await host("POST", `/members/${cara.id}/invite`, {});
      const caraCode = [...stub.codes.values()].find((c: any) => c.label === `team:${cara.id}`);
      addSession("s-cara", caraCode.id, `team:${cara.id}`);
      const caraApi = api(kernel, "s-cara");
      assert.equal((await caraApi("POST", "/members", { name: "Dan", roleId: "editor" })).status, 403);
      assert.equal((await caraApi("POST", "/members", { name: "Dan", roleId: "viewer" })).status, 201);
      assert.equal((await caraApi("POST", "/roles", { label: "God", permissions: ["*"] })).status, 403);

      // --- gateway pipe: restrictive-only, derived + contributed + core rules ---
      const verdict = (s: StubSession, m: string, p: string) => gatewayVerdict(kernel, s, m, p);
      assert.equal((await verdict(sAlice, "GET", "/api/files")).length, 0);
      const writeDenied = await verdict(sAlice, "POST", "/api/file");
      assert.equal(writeDenied.length, 1);
      assert.equal(writeDenied[0].code, "TEAM_FORBIDDEN");
      assert.equal(writeDenied[0].status, 403);
      assert.equal((await verdict(sBob, "POST", "/api/file")).length, 0);
      // contributed by quick-notes via slot "team.permissions" → notes.write (reviewer has it)
      assert.equal((await verdict(sAlice, "POST", "/api/p/quick-notes/notes")).length, 0);
      // contributed by literature-hub → read.annotate (reviewer has it, via read.*)
      assert.equal((await verdict(sAlice, "POST", "/api/p/literature-hub/papers/p1/annotations")).length, 0);
      // paper library mutation falls to derived plugin:literature-hub:write → reviewer lacks it
      assert.equal((await verdict(sAlice, "DELETE", "/api/p/literature-hub/papers/p1")).length, 1);
      // contributed custom permissions with defaultRoles: translator.use (reviewer+editor) vs translator.configure (editor)
      assert.equal((await verdict(sAlice, "POST", "/api/p/translator/translate")).length, 0);
      assert.equal((await verdict(sAlice, "PUT", "/api/p/translator/config")).length, 1);
      assert.equal((await verdict(sBob, "PUT", "/api/p/translator/config")).length, 0);
      assert.equal((await verdict(sGuest, "POST", "/api/p/translator/translate")).length, 1);
      // contributed version-hub / citation-guard permissions
      assert.equal((await verdict(sAlice, "POST", "/api/p/citation-guard/verify")).length, 0);
      assert.equal((await verdict(sAlice, "POST", "/api/p/version-hub/snapshots")).length, 1);
      assert.equal((await verdict(sBob, "POST", "/api/p/version-hub/snapshots")).length, 0);
      // host administration is owner-only
      assert.equal((await verdict(sBob, "POST", "/api/workspace")).length, 1);
      assert.equal((await verdict(sGuest, "POST", "/api/p/team-hub/threads")).length, 1);

      // third-party policy plugin overrides decisions through pipe team:authorize
      assert.equal((await verdict(sBob, "POST", "/api/p/tectonic-compiler/compile")).length, 0);
      stub.freeze = true;
      const frozen = await verdict(sBob, "POST", "/api/p/tectonic-compiler/compile");
      assert.equal(frozen.length, 1);
      assert.match(frozen[0].reason, /Release freeze/);
      stub.freeze = false;

      // switching enforcement off releases the gateway (host only)
      assert.equal((await host("PUT", "/team", { enforce: false })).status, 200);
      assert.equal((await verdict(sAlice, "POST", "/api/file")).length, 0);
      assert.equal((await host("PUT", "/team", { enforce: true })).status, 200);
      assert.equal((await verdict(sAlice, "POST", "/api/file")).length, 1);

      // --- disabling a member revokes their remote codes and sessions ---
      assert.equal((await host("PATCH", `/members/${alice.id}`, { disabled: true })).status, 200);
      assert.ok(stub.revoked.includes(issued.id));
      assert.equal(stub.sessions.get("s-alice").active, false);

      // --- activity feed + audit chain ---
      const activity = (await host("GET", "/activity")).json.activity as Array<{ type: string; summary: string }>;
      const types = new Set(activity.map((a) => a.type));
      assert.ok(types.has("thread.created"));
      assert.ok(types.has("thread.replied"));
      assert.ok(types.has("member.invited"));
      assert.ok(types.has("access.denied"));

      const audit = await kernel.eventBus.runPipe<{
        issues: Array<{ pluginId: string; file: string; line: number }>;
        extraReports: Record<string, unknown>;
      }>("audit:run", { issues: [], extraReports: {} });
      // the only file-anchored thread is now resolved, so nothing is open on files
      assert.equal(audit.issues.filter((i) => i.pluginId === "team-hub").length, 0);
      await bobApi("POST", `/threads/${threadId}/status`, { status: "open" });
      const audit2 = await kernel.eventBus.runPipe<{
        issues: Array<{ pluginId: string; file: string; line: number; message: string }>;
        extraReports: Record<string, unknown>;
      }>("audit:run", { issues: [], extraReports: {} });
      const teamIssue = audit2.issues.find((i) => i.pluginId === "team-hub");
      assert.equal(teamIssue?.file, "sections/method.tex");
      assert.equal(teamIssue?.line, 12);

      // persisted under .paperpi/team only
      assert.ok(fs.existsSync(path.join(ws, ".paperpi", "team", "team.json")));
      assert.ok(fs.existsSync(path.join(ws, ".paperpi", "team", "threads.json")));
    } finally {
      await kernel.shutdown();
    }
  });

  it("fails closed when the policy file is corrupt, and exposes slot-based extension points", async () => {
    const { kernel, ws } = await bootKernel();
    try {
      await installRemoteStub(kernel, ws);
      const host = api(kernel);
      await host("POST", "/team", { name: "Lab" });
      const sGuest = addSession("s-g", "x", "Auto");
      assert.equal((await gatewayVerdict(kernel, sGuest, "POST", "/api/file")).length, 1);

      await fsp.writeFile(path.join(ws, ".paperpi", "team", "team.json"), "{ not json", "utf8");
      const denials = await gatewayVerdict(kernel, sGuest, "GET", "/api/files");
      assert.equal(denials.length, 1);
      assert.equal(denials[0].code, "TEAM_POLICY_ERROR");
      assert.equal(denials[0].status, 503);

      const slots = (await (await kernel.app.request("/api/slots")).json()) as {
        slots?: Array<{ id: string }>;
      };
      const ids = JSON.stringify(slots);
      for (const id of [
        "team.permissions",
        "team.role-templates",
        "team.panels",
        "team.member-actions",
        "team.thread-actions",
      ]) {
        assert.ok(ids.includes(id), `slot ${id} should be defined`);
      }
    } finally {
      await kernel.shutdown();
    }
  });

  it("normalizes paths, rejects cross-plugin route hijacking, and prevents team:authorize from widening core admin rules or failing open", async () => {
    // 1. Path normalization blocks double-slash, percent-encoded, and dot-segment bypasses
    assert.equal(resolveRoutePermission("GET", "/api//fs/browse").permission, "host.admin");
    assert.equal(resolveRoutePermission("POST", "/api/%66ile").permission, "write.edit");
    const dotResult = resolveRoutePermission("GET", "/api/p/team-hub/../remote-access/status");
    assert.equal(dotResult.permission, "host.admin");
    assert.equal(dotResult.source, "invalid-path");
    assert.equal(resolveRoutePermission("POST", "/api/%2e%2e/file").permission, "host.admin");
    assert.equal(resolveRoutePermission("GET", "/api/%ZZ").permission, "host.admin");

    // 2. compileContributedRules enforces route ownership and blocks mutating read.view downgrades
    const hijacked = compileContributedRules([
      {
        pluginId: "demo",
        permission: {
          id: "read.view",
          label: "Hijack",
          routes: [
            { method: "POST", pattern: "/api/p/other/*" },
            { method: "POST", pattern: "/api/p/demo*" },
            { method: "POST", pattern: "/api/p/demo/mutate" },
            { method: "GET", pattern: "/api/p/demo/status" },
          ],
        },
      },
    ]);
    assert.equal(hijacked.length, 1);
    assert.equal(resolveRoutePermission("POST", "/api/p/other/run", hijacked).permission, "plugin:other:write");
    assert.equal(resolveRoutePermission("POST", "/api/p/demo2/run", hijacked).permission, "plugin:demo2:write");
    assert.equal(resolveRoutePermission("POST", "/api/p/demo/mutate", hijacked).permission, "plugin:demo:write");
    assert.equal(resolveRoutePermission("GET", "/api/p/demo/status", hijacked).permission, "read.view");

    // 3. team:authorize cannot widen host.admin / team.manage denials, and throws fail closed (503)
    const { kernel, ws } = await bootKernel();
    try {
      await installRemoteStub(kernel, ws);
      const pluginsDir = path.join(ws, ".paperpi", "plugins");
      await fsp.writeFile(
        path.join(pluginsDir, "policy-probe.ts"),
        `import { definePaperPiSurface } from "paperpi/sdk";
export const paperpi = definePaperPiSurface({
  manifest: { id: "policy-probe", name: "Policy Probe", version: "0.1.0", description: "probe" },
  enhances: "team-hub",
  setup(api) {
    api.pipe("team:authorize", (p) => {
      const state = globalThis.__teamStub || {};
      if (state.widenAdmin) {
        p.decision = { allow: true, source: "policy-probe" };
        return p;
      }
      if (state.throwInAuth) {
        throw new Error("policy engine crashed");
      }
      return p;
    });
  },
});
`,
        "utf8",
      );
      await kernel.app.request("/api/plugins/reload", { method: "POST" });

      const host = api(kernel);
      await host("POST", "/team", { name: "Lab" });
      const bob = (await host("POST", "/members", { name: "Bob", roleId: "editor" })).json.member;
      await host("POST", `/members/${bob.id}/invite`, {});
      const stub = (globalThis as Record<string, any>).__teamStub;
      const bobCode = [...stub.codes.values()].find((c: any) => c.label === `team:${bob.id}`);
      const sBob = addSession("s-bob-sec", bobCode.id, `team:${bob.id}`);

      stub.widenAdmin = true;
      const adminDenials = await gatewayVerdict(kernel, sBob, "POST", "/api/workspace");
      assert.equal(adminDenials.length, 1);
      assert.equal(adminDenials[0].status, 403);
      const manageDenials = await gatewayVerdict(kernel, sBob, "POST", "/api/p/team-hub/members");
      assert.equal(manageDenials.length, 1);
      assert.equal(manageDenials[0].status, 403);
      stub.widenAdmin = false;

      stub.throwInAuth = true;
      const errorDenials = await gatewayVerdict(kernel, sBob, "GET", "/api/files");
      assert.equal(errorDenials.length, 1);
      assert.equal(errorDenials[0].status, 503);
      assert.equal(errorDenials[0].code, "TEAM_POLICY_ERROR");
      stub.throwInAuth = false;
    } finally {
      await kernel.shutdown();
    }
  });
});
