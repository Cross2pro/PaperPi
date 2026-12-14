/**
 * Team Hub persistence — everything lives under `<workspace>/.paperpi/team/`.
 *
 *   team.json        roster, custom roles, enforcement switch
 *   threads.json     review comments + questions (one model, `kind` tells them apart)
 *   activity.jsonl   append-only feed (tail-read)
 *
 * Read paths NEVER create files or directories (read-only open must not pollute the
 * workspace); only mutations create `.paperpi/team/` on demand.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type {
  TeamActivityEntry,
  TeamActor,
  TeamMessage,
  TeamThread,
  TeamThreadAnchor,
  TeamThreadDraft,
  TeamThreadKind,
  TeamThreadStatus,
} from "../../sdk/index.ts";
import type { CustomRoleDef } from "./access.ts";

const TEAM_DIR_REL = ".paperpi/team";
const TEAM_FILE_REL = ".paperpi/team/team.json";
const THREADS_FILE_REL = ".paperpi/team/threads.json";
const ACTIVITY_FILE_REL = ".paperpi/team/activity.jsonl";
const ACTIVITY_MAX_BYTES = 1_000_000;

export interface TeamMember {
  id: string;
  name: string;
  roleId: string;
  disabled?: boolean;
  createdAt: string;
  lastSeenAt?: string;
  /** Remote-access auth code ids issued for this member (best-effort bookkeeping). */
  inviteCodeIds: string[];
}

export interface TeamConfig {
  version: 1;
  name: string;
  createdAt: string;
  /** When true, `remote:authorize` rejects requests the visitor's role does not allow. */
  enforce: boolean;
  /** Role for remote visitors who entered with a non-team code; `none` denies everything. */
  guestRole: string;
  guidelines: string;
  members: TeamMember[];
  customRoles: CustomRoleDef[];
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString("hex")}`;
}

// ---------------------------------------------------------------------------
// Serialized read-modify-write (per absolute file path)
// ---------------------------------------------------------------------------

const queues = new Map<string, Promise<unknown>>();

function serialized<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(file) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  queues.set(
    file,
    next.catch(() => undefined),
  );
  return next;
}

async function readJson<T>(abs: string, fallback: T): Promise<T> {
  if (!fs.existsSync(abs)) return fallback;
  try {
    return JSON.parse(await fsp.readFile(abs, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(abs: string, data: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await fsp.rename(tmp, abs);
}

// ---------------------------------------------------------------------------
// Team config
// ---------------------------------------------------------------------------

const teamReadCache = new Map<
  string,
  { mtimeMs: number; size: number; value: TeamConfig }
>();

export async function readTeam(root: string): Promise<TeamConfig | null> {
  if (!root) return null;
  const abs = path.resolve(root, TEAM_FILE_REL);
  let stat: fs.Stats;
  try {
    stat = await fsp.stat(abs);
  } catch {
    teamReadCache.delete(abs);
    return null;
  }
  const cached = teamReadCache.get(abs);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.value;
  }
  let raw: Partial<TeamConfig> | null;
  try {
    raw = JSON.parse(await fsp.readFile(abs, "utf8")) as Partial<TeamConfig>;
  } catch {
    teamReadCache.delete(abs);
    // Fail closed: a corrupt policy file must not silently disable enforcement.
    throw new Error("`.paperpi/team/team.json` is unreadable — fix or delete it.");
  }
  if (!raw || typeof raw !== "object") {
    teamReadCache.delete(abs);
    throw new Error("`.paperpi/team/team.json` is malformed.");
  }
  const parsed: TeamConfig = {
    version: 1,
    name: String(raw.name || "Team"),
    createdAt: raw.createdAt || new Date(0).toISOString(),
    enforce: Boolean(raw.enforce),
    guestRole: raw.guestRole || "viewer",
    guidelines: raw.guidelines || "",
    members: Array.isArray(raw.members) ? raw.members : [],
    customRoles: Array.isArray(raw.customRoles) ? raw.customRoles : [],
  };
  teamReadCache.set(abs, { mtimeMs: stat.mtimeMs, size: stat.size, value: parsed });
  return parsed;
}

export function mutateTeam<T>(
  root: string,
  fn: (team: TeamConfig) => T | Promise<T>,
): Promise<T> {
  const abs = path.resolve(root, TEAM_FILE_REL);
  return serialized(abs, async () => {
    const team = await readTeam(root);
    if (!team) throw new Error("No team exists in this workspace yet.");
    const result = await fn(team);
    await writeJsonAtomic(abs, team);
    return result;
  });
}

export async function createTeam(
  root: string,
  input: { name?: string; enforce?: boolean },
): Promise<TeamConfig> {
  const abs = path.resolve(root, TEAM_FILE_REL);
  return serialized(abs, async () => {
    const existing = await readTeam(root);
    if (existing) return existing;
    const team: TeamConfig = {
      version: 1,
      name: input.name?.trim() || "Research Team",
      createdAt: new Date().toISOString(),
      enforce: input.enforce !== false,
      guestRole: "viewer",
      guidelines: "",
      members: [],
      customRoles: [],
    };
    await writeJsonAtomic(abs, team);
    return team;
  });
}

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------

interface ThreadsFile {
  version: 1;
  threads: TeamThread[];
}

async function readThreadsFile(root: string): Promise<ThreadsFile> {
  const raw = await readJson<Partial<ThreadsFile>>(
    path.resolve(root, THREADS_FILE_REL),
    {},
  );
  return {
    version: 1,
    threads: Array.isArray(raw.threads) ? raw.threads : [],
  };
}

export interface ThreadFilter {
  kind?: TeamThreadKind;
  status?: TeamThreadStatus;
  paperId?: string;
  file?: string;
  assigneeId?: string;
}

function anchorKey(a: TeamThreadAnchor, key: string): unknown {
  return (a as Record<string, unknown>)[key];
}

export async function listThreads(
  root: string,
  filter: ThreadFilter = {},
): Promise<TeamThread[]> {
  if (!root) return [];
  const { threads } = await readThreadsFile(root);
  return threads
    .filter((t) => {
      if (filter.kind && t.kind !== filter.kind) return false;
      if (filter.status && t.status !== filter.status) return false;
      if (filter.assigneeId && t.assigneeId !== filter.assigneeId) return false;
      if (filter.paperId && anchorKey(t.anchor, "paperId") !== filter.paperId) {
        return false;
      }
      if (filter.file && anchorKey(t.anchor, "file") !== filter.file) return false;
      return true;
    })
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export async function getThread(
  root: string,
  id: string,
): Promise<TeamThread | null> {
  if (!root) return null;
  const { threads } = await readThreadsFile(root);
  return threads.find((t) => t.id === id) ?? null;
}

function mutateThreads<T>(
  root: string,
  fn: (file: ThreadsFile) => T | Promise<T>,
): Promise<T> {
  const abs = path.resolve(root, THREADS_FILE_REL);
  return serialized(abs, async () => {
    const file = await readThreadsFile(root);
    const result = await fn(file);
    await writeJsonAtomic(abs, file);
    return result;
  });
}

function makeMessage(
  actor: Pick<TeamActor, "id" | "name" | "kind">,
  body: string,
  kind: TeamMessage["kind"] = "message",
): TeamMessage {
  return {
    id: newId("msg"),
    authorId: actor.id,
    authorName: actor.name,
    authorKind: actor.kind,
    body: body.trim(),
    kind,
    createdAt: new Date().toISOString(),
  };
}

export function deriveTitle(body: string, anchor: TeamThreadAnchor): string {
  const firstLine = body.trim().split(/\r?\n/)[0]?.trim() || "";
  if (firstLine) return firstLine.length > 80 ? `${firstLine.slice(0, 77)}…` : firstLine;
  if (anchor.kind === "file") return `${anchor.file as string}`;
  if (anchor.kind === "paper") return `${(anchor.paperTitle as string) || "Paper"}`;
  return "Untitled thread";
}

export async function createThread(
  root: string,
  draft: TeamThreadDraft,
  actor: Pick<TeamActor, "id" | "name" | "kind">,
): Promise<TeamThread> {
  const body = (draft.body || "").trim();
  if (!body) throw new Error("Thread body is required.");
  const anchor: TeamThreadAnchor = draft.anchor || { kind: "general" };
  const now = new Date().toISOString();
  const thread: TeamThread = {
    id: newId("thr"),
    kind: draft.kind === "question" ? "question" : "review",
    title: draft.title?.trim() || deriveTitle(body, anchor),
    status: "open",
    anchor,
    assigneeId: draft.assigneeId || undefined,
    tags: [...new Set((draft.tags || []).map((t) => t.trim()).filter(Boolean))],
    messages: [makeMessage(actor, body)],
    createdAt: now,
    updatedAt: now,
    meta: draft.meta,
  };
  await mutateThreads(root, (f) => {
    f.threads.push(thread);
  });
  return thread;
}

export async function addMessage(
  root: string,
  id: string,
  actor: Pick<TeamActor, "id" | "name" | "kind">,
  body: string,
  kind: TeamMessage["kind"] = "message",
): Promise<TeamThread | null> {
  if (!body.trim()) throw new Error("Message body is required.");
  return mutateThreads(root, (f) => {
    const t = f.threads.find((x) => x.id === id);
    if (!t) return null;
    t.messages.push(makeMessage(actor, body, kind));
    t.updatedAt = new Date().toISOString();
    // A human reply to an open question flips it to "answered"; reopen on resolved replies.
    if (
      t.kind === "question" &&
      t.status === "open" &&
      kind === "message" &&
      t.messages[0].authorId !== actor.id
    ) {
      t.status = "answered";
    } else if (t.status === "resolved" && kind === "message") {
      t.status = "open";
      t.resolvedAt = undefined;
    }
    return t;
  });
}

export async function setThreadStatus(
  root: string,
  id: string,
  status: TeamThreadStatus,
): Promise<TeamThread | null> {
  return mutateThreads(root, (f) => {
    const t = f.threads.find((x) => x.id === id);
    if (!t) return null;
    t.status = status;
    t.updatedAt = new Date().toISOString();
    t.resolvedAt = status === "resolved" ? t.updatedAt : undefined;
    return t;
  });
}

export async function assignThread(
  root: string,
  id: string,
  assigneeId: string | null,
): Promise<TeamThread | null> {
  return mutateThreads(root, (f) => {
    const t = f.threads.find((x) => x.id === id);
    if (!t) return null;
    t.assigneeId = assigneeId || undefined;
    t.updatedAt = new Date().toISOString();
    return t;
  });
}

export async function deleteThread(root: string, id: string): Promise<boolean> {
  return mutateThreads(root, (f) => {
    const before = f.threads.length;
    f.threads = f.threads.filter((t) => t.id !== id);
    return f.threads.length !== before;
  });
}

export async function replaceAllThreads(
  root: string,
  threads: TeamThread[],
): Promise<void> {
  await mutateThreads(root, (f) => {
    f.threads = threads;
  });
}

// ---------------------------------------------------------------------------
// Activity feed (JSONL, append-only)
// ---------------------------------------------------------------------------

export async function appendActivity(
  root: string,
  entry: Omit<TeamActivityEntry, "id" | "at"> & { at?: string },
): Promise<TeamActivityEntry> {
  const full: TeamActivityEntry = {
    ...entry,
    id: newId("act"),
    at: entry.at || new Date().toISOString(),
  };
  const abs = path.resolve(root, ACTIVITY_FILE_REL);
  await serialized(abs, async () => {
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.appendFile(abs, JSON.stringify(full) + "\n", "utf8");
    try {
      const stat = await fsp.stat(abs);
      if (stat.size > ACTIVITY_MAX_BYTES) {
        // Keep the newest half.
        const lines = (await fsp.readFile(abs, "utf8")).split("\n").filter(Boolean);
        await fsp.writeFile(
          abs,
          lines.slice(Math.floor(lines.length / 2)).join("\n") + "\n",
          "utf8",
        );
      }
    } catch {
      // best-effort compaction
    }
  });
  return full;
}

export async function listActivity(
  root: string,
  opts: { limit?: number; type?: string } = {},
): Promise<TeamActivityEntry[]> {
  if (!root) return [];
  const abs = path.resolve(root, ACTIVITY_FILE_REL);
  if (!fs.existsSync(abs)) return [];
  const limit = Math.min(500, Math.max(1, opts.limit ?? 100));
  const out: TeamActivityEntry[] = [];
  const lines = (await fsp.readFile(abs, "utf8")).split("\n");
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const e = JSON.parse(line) as TeamActivityEntry;
      if (opts.type && !e.type.startsWith(opts.type)) continue;
      out.push(e);
    } catch {
      // skip torn line
    }
  }
  return out;
}

export function teamDirExists(root: string): boolean {
  return Boolean(root) && fs.existsSync(path.resolve(root, TEAM_DIR_REL));
}
