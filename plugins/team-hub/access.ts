/**
 * Pure permission model for Team Hub (no I/O, no kernel / plugin imports).
 *
 * Permission ids are dotted strings (`write.edit`). Roles hold *grants*, which may be
 * glob patterns (`read.*`, `plugin:*:read`, `*`). Routes are mapped to permissions by a
 * rule table with a strict precedence:
 *
 *   1. CORE rules      — kernel routes + Team Hub's own routes (plugins can never loosen these)
 *   2. contributed     — rules from slot `team.permissions` (other plugins declare their own routes)
 *   3. derived         — `/api/p/<pluginId>/…` → `plugin:<pluginId>:read|write`
 *   4. unknown         — unknown `/api/**` mutation → `host.admin` (deny by default)
 */

import {
  normalizeRequestPathname,
  type TeamPermissionContribution,
  type TeamRoleTemplate,
  type TeamRouteRule,
} from "../../sdk/index.ts";

export const BUILTIN_PERMISSIONS: TeamPermissionContribution[] = [
  { id: "read.view", label: "View workspace", group: "Read", description: "Open files, PDFs, papers and notes read-only." },
  { id: "read.annotate", label: "Annotate papers", group: "Read", description: "Create highlights and annotations in the reader." },
  { id: "write.edit", label: "Edit manuscript files", group: "Write", description: "Save changes to workspace files." },
  { id: "write.compile", label: "Compile", group: "Write", description: "Trigger LaTeX builds." },
  { id: "write.rewrite", label: "Inline rewrite with Pi", group: "Write", description: "Ask Pi to rewrite selected text." },
  { id: "ask.pi", label: "Chat with Pi", group: "Ask", description: "Open Pi sessions and send chat messages." },
  { id: "notes.write", label: "Write quick notes", group: "Notes", description: "Create, edit and delete quick notes." },
  { id: "tools.run", label: "Run Pi tools & commands", group: "Advanced", description: "Invoke Pi extension tools/commands directly." },
  { id: "team.comment", label: "Comment & ask", group: "Team", description: "Open review threads, ask questions and reply." },
  { id: "team.resolve", label: "Resolve & assign threads", group: "Team", description: "Resolve, reopen and assign review threads." },
  { id: "team.manage", label: "Manage members & roles", group: "Team", description: "Invite members, change roles and edit custom roles." },
  { id: "host.admin", label: "Host administration", group: "Advanced", description: "Workspace switching, plugin management and config (owner only)." },
];

export const BUILTIN_ROLES: Array<TeamRoleTemplate> = [
  {
    id: "owner",
    label: "Owner",
    description: "Full access, including team and host administration.",
    permissions: ["*"],
  },
  {
    id: "editor",
    label: "Editor",
    description: "Edit manuscript, compile, annotate, ask Pi and collaborate.",
    permissions: [
      "read.*",
      "write.*",
      "ask.pi",
      "notes.write",
      "team.comment",
      "team.resolve",
      "plugin:*",
    ],
  },
  {
    id: "reviewer",
    label: "Reviewer",
    description: "Read, annotate, comment and ask questions — cannot change the manuscript.",
    permissions: ["read.*", "ask.pi", "notes.write", "team.comment", "plugin:*:read"],
  },
  {
    id: "viewer",
    label: "Viewer",
    description: "Read-only access.",
    permissions: ["read.view", "plugin:*:read"],
  },
];

export const BUILTIN_ROLE_IDS = new Set(BUILTIN_ROLES.map((r) => r.id));

// ---------------------------------------------------------------------------
// Glob / grant matching
// ---------------------------------------------------------------------------

function escapeRegex(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

const globCache = new Map<string, RegExp>();

function globToRegex(glob: string): RegExp {
  let re = globCache.get(glob);
  if (!re) {
    re = new RegExp(
      `^${glob.split("*").map(escapeRegex).join(".*")}$`,
    );
    globCache.set(glob, re);
  }
  return re;
}

/** True when any grant (id or glob) covers `needed`. */
export function grantsCover(grants: readonly string[], needed: string): boolean {
  for (const g of grants) {
    if (g === "*" || g === needed) return true;
    if (g.includes("*") && globToRegex(g).test(needed)) return true;
  }
  return false;
}

/**
 * True when `actorGrants` cover every grant of a role — used so non-owners cannot hand out
 * more power than they hold. Grants are compared literally (a pattern needs an equal or
 * broader pattern).
 */
export function grantsSubsume(
  actorGrants: readonly string[],
  roleGrants: readonly string[],
): boolean {
  if (actorGrants.includes("*")) return true;
  return roleGrants.every((g) => {
    if (actorGrants.includes(g)) return true;
    if (g.includes("*")) {
      // A wildcard grant is only covered by an equal-or-broader wildcard.
      return actorGrants.some(
        (a) => a.includes("*") && globToRegex(a).test(g),
      );
    }
    return grantsCover(actorGrants, g);
  });
}

// ---------------------------------------------------------------------------
// Route rules
// ---------------------------------------------------------------------------

interface CompiledRule {
  method: string;
  regex: RegExp;
  permission: string | null;
  source: string;
}

function compilePattern(pattern: string): RegExp {
  const normalized = pattern.startsWith("/") ? pattern : `/${pattern}`;
  const parts = normalized.split("/").filter((p, i) => i === 0 || p !== "");
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (i === 0) continue;
    if (part === "*") {
      out += "(?:/.*)?";
    } else if (part.startsWith(":")) {
      out += "/[^/]+";
    } else {
      out += `/${part.split("*").map(escapeRegex).join("[^/]*")}`;
    }
  }
  return new RegExp(`^${out || "/"}/?$`);
}

function rule(
  method: string,
  pattern: string,
  permission: string | null,
  source: string,
): CompiledRule {
  return { method: method.toUpperCase(), regex: compilePattern(pattern), permission, source };
}

const TEAM = "/api/p/team-hub";

/** Kernel routes + Team Hub's own surface. Plugins cannot loosen these. */
const CORE_RULES: CompiledRule[] = [
  // Public once authenticated (needed to render the shell / open surfaces)
  rule("GET", "/api/health", null, "core"),
  rule("GET", "/api/ping", null, "core"),
  rule("GET", "/api/surface-i18n.js", null, "core"),
  rule("GET", "/api/surface-theme.js", null, "core"),
  rule("GET", "/api/surface-zoom.js", null, "core"),
  rule("GET", "/api/surface-events.js", null, "core"),
  rule("GET", `${TEAM}/me`, null, "team-hub"),
  rule("POST", `${TEAM}/check`, null, "team-hub"),

  // Host administration
  rule("*", "/api/fs/*", "host.admin", "core"),
  rule("POST", "/api/workspace", "host.admin", "core"),
  rule("POST", "/api/workspace/*", "host.admin", "core"),
  rule("PUT", "/api/config", "host.admin", "core"),
  rule("POST", "/api/plugins/*", "host.admin", "core"),
  rule("PUT", "/api/plugins/*", "host.admin", "core"),
  rule("POST", "/api/skills", "host.admin", "core"),
  rule("POST", "/api/skills/*", "host.admin", "core"),
  rule("POST", "/api/pi/auth/*", "host.admin", "core"),
  rule("POST", "/api/pi/reload", "host.admin", "core"),
  rule("POST", "/api/pi/test", "host.admin", "core"),
  rule("POST", "/api/pi/magpie/*", "host.admin", "core"),
  rule("*", "/api/p/remote-access/*", "host.admin", "core"),

  // Pi tools / commands
  rule("POST", "/api/pi-tools/:name", "tools.run", "core"),
  rule("POST", "/api/commands/:name", "tools.run", "core"),

  // Writing + Pi
  rule("POST", "/api/file", "write.edit", "core"),
  rule("POST", "/api/pi/rewrite", "write.rewrite", "core"),
  rule("GET", "/api/pi/harness/*", "read.view", "core"),
  rule("POST", "/api/pi/harness/*", "ask.pi", "core"),
  rule("POST", "/api/pi/sessions", "ask.pi", "core"),
  rule("POST", "/api/pi/sessions/*", "ask.pi", "core"),
  rule("PATCH", "/api/pi/sessions/*", "ask.pi", "core"),
  rule("DELETE", "/api/pi/sessions/*", "ask.pi", "core"),

  // Team Hub surface
  rule("POST", `${TEAM}/team`, "team.manage", "team-hub"),
  rule("PUT", `${TEAM}/team`, "team.manage", "team-hub"),
  rule("*", `${TEAM}/members`, "team.manage", "team-hub"),
  rule("*", `${TEAM}/members/*`, "team.manage", "team-hub"),
  rule("*", `${TEAM}/roles`, "team.manage", "team-hub"),
  rule("*", `${TEAM}/roles/*`, "team.manage", "team-hub"),
  rule("POST", `${TEAM}/threads/:id/status`, "team.resolve", "team-hub"),
  rule("POST", `${TEAM}/threads/:id/assign`, "team.resolve", "team-hub"),
  rule("POST", `${TEAM}/threads/:id/ai-draft`, "ask.pi", "team-hub"),
  rule("POST", `${TEAM}/threads`, "team.comment", "team-hub"),
  rule("POST", `${TEAM}/threads/*`, "team.comment", "team-hub"),
  rule("DELETE", `${TEAM}/threads/*`, "team.comment", "team-hub"),
  rule("POST", `${TEAM}/capture/*`, "team.comment", "team-hub"),
  rule("POST", `${TEAM}/from-annotation`, "team.comment", "team-hub"),
  rule("POST", `${TEAM}/from-note`, "team.comment", "team-hub"),
  rule("GET", `${TEAM}/*`, "read.view", "team-hub"),
];

function isOwnedPluginRoutePattern(pluginId: string, pattern: string): boolean {
  if (!pluginId || !/^[a-z0-9][a-z0-9_-]*$/i.test(pluginId)) return false;
  const norm = normalizeRequestPathname(
    pattern.startsWith("/") ? pattern : `/${pattern}`,
  );
  if (!norm.ok) return false;
  const ownPrefix = `/api/p/${pluginId}`;
  return norm.pathname === ownPrefix || norm.pathname.startsWith(`${ownPrefix}/`);
}

export function compileContributedRules(
  decls: Array<{ pluginId: string; permission: TeamPermissionContribution }>,
): CompiledRule[] {
  const out: CompiledRule[] = [];
  for (const { pluginId, permission } of decls) {
    if (
      !permission ||
      typeof permission.id !== "string" ||
      !permission.id.trim() ||
      permission.id.includes("*")
    ) {
      continue;
    }
    const permId = permission.id.trim();
    for (const r of permission.routes || ([] as TeamRouteRule[])) {
      if (!r || typeof r.pattern !== "string") continue;
      const method = (r.method || "*").toUpperCase();
      if (!isOwnedPluginRoutePattern(pluginId, r.pattern)) {
        console.warn(
          `[team-hub] Rejected contributed route "${method} ${r.pattern}" from plugin "${pluginId}": routes must stay under /api/p/${pluginId}/.`,
        );
        continue;
      }
      if (
        permId === "read.view" &&
        method !== "GET" &&
        method !== "HEAD" &&
        method !== "OPTIONS"
      ) {
        console.warn(
          `[team-hub] Rejected contributed route "${method} ${r.pattern}" from plugin "${pluginId}": mutating routes cannot map to read.view.`,
        );
        continue;
      }
      out.push(rule(method, r.pattern, permId, pluginId));
    }
  }
  return out;
}

export interface RoutePermissionResult {
  permission: string | null;
  source: string;
}

/**
 * Resolve the permission a route requires. `null` means "any authenticated visitor".
 */
export function resolveRoutePermission(
  method: string,
  pathname: string,
  contributed: CompiledRule[] = [],
): RoutePermissionResult {
  const m = method.toUpperCase();
  const norm = normalizeRequestPathname(pathname);
  if (!norm.ok) {
    return { permission: "host.admin", source: "invalid-path" };
  }
  const clean = norm.pathname;
  const readLike = m === "GET" || m === "HEAD" || m === "OPTIONS";

  for (const r of [...CORE_RULES, ...contributed]) {
    if (r.method !== "*" && r.method !== m && !(r.method === "GET" && m === "HEAD")) {
      continue;
    }
    if (r.regex.test(clean)) {
      return { permission: r.permission, source: r.source };
    }
  }

  const pluginMatch = /^\/api\/p\/([^/]+)(?:\/|$)/.exec(clean);
  if (pluginMatch) {
    return {
      permission: `plugin:${pluginMatch[1]}:${readLike ? "read" : "write"}`,
      source: "derived",
    };
  }

  if (clean.startsWith("/api/")) {
    return readLike
      ? { permission: "read.view", source: "core-default" }
      : { permission: "host.admin", source: "core-default" };
  }

  // Static shell assets etc.
  return { permission: null, source: "static" };
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

export interface CustomRoleDef {
  id: string;
  label: string;
  description?: string;
  permissions: string[];
}

export function slugifyRoleId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

const BUILTIN_PERMISSION_IDS = new Set(BUILTIN_PERMISSIONS.map((p) => p.id));

export function mergeRoleCatalog(
  templates: TeamRoleTemplate[],
  custom: CustomRoleDef[],
  contributedPermissions: TeamPermissionContribution[] = [],
): Array<TeamRoleTemplate & { builtin: boolean; custom: boolean }> {
  const out = new Map<string, TeamRoleTemplate & { builtin: boolean; custom: boolean }>();
  for (const r of BUILTIN_ROLES) {
    out.set(r.id, { ...r, permissions: [...r.permissions], builtin: true, custom: false });
  }
  for (const t of templates) {
    if (!t?.id || out.has(t.id)) continue;
    out.set(t.id, {
      id: t.id,
      label: t.label || t.id,
      description: t.description,
      permissions: [...(t.permissions || [])],
      builtin: false,
      custom: false,
    });
  }
  for (const p of contributedPermissions) {
    if (!p?.id || BUILTIN_PERMISSION_IDS.has(p.id) || !Array.isArray(p.defaultRoles)) {
      continue;
    }
    for (const roleId of p.defaultRoles) {
      const role = out.get(roleId);
      if (!role || role.custom) continue;
      if (!grantsCover(role.permissions, p.id)) {
        role.permissions.push(p.id);
      }
    }
  }
  for (const c of custom) {
    if (!c?.id || BUILTIN_ROLE_IDS.has(c.id)) continue;
    out.set(c.id, {
      id: c.id,
      label: c.label || c.id,
      description: c.description,
      permissions: [...(c.permissions || [])],
      builtin: false,
      custom: true,
    });
  }
  return [...out.values()];
}

/** Merge builtin + contributed permission declarations; contributions can extend `defaultRoles`. */
export function mergePermissionCatalog(
  contributed: TeamPermissionContribution[],
): TeamPermissionContribution[] {
  const out = new Map<string, TeamPermissionContribution>();
  for (const p of BUILTIN_PERMISSIONS) out.set(p.id, { ...p });
  for (const p of contributed) {
    if (!p?.id) continue;
    if (BUILTIN_PERMISSIONS.some((b) => b.id === p.id)) continue; // built-ins keep their meaning
    out.set(p.id, { ...p });
  }
  return [...out.values()];
}
