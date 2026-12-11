import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import type {
  VersionArchiveItem,
  VersionArchivedAsset,
  VersionParticipantCapture,
  VersionParticipantChangeSummary,
  VersionParticipantMeta,
  VersionSnapshotKind,
} from "../../sdk/index.ts";

export const HISTORY_DIR_REL = ".paperpi/history";
const INDEX_FILE_REL = ".paperpi/history/index.json";
const OBJECTS_DIR_REL = ".paperpi/history/objects";
const SNAPSHOTS_DIR_REL = ".paperpi/history/snapshots";

export type SnapshotTrigger =
  | "auto-save"
  | "file-saved"
  | "compile-success"
  | "before-rewrite"
  | "before-delete"
  | "before-resolve"
  | "before-restore"
  | "manual-checkpoint"
  | "manual-tag"
  | "pi-tool";

export interface ArchivedParticipantRecord {
  meta: VersionParticipantMeta;
  stateHash: string;
  items: VersionArchiveItem[];
  assets: VersionArchivedAsset[];
  stats: Record<string, number | string>;
  summary?: VersionParticipantChangeSummary;
}

export interface SnapshotIndexEntry {
  id: string;
  kind: VersionSnapshotKind;
  trigger: SnapshotTrigger | string;
  label: string;
  description?: string;
  tags: string[];
  pinned?: boolean;
  createdAt: string;
  fingerprint: string;
  summaryHeadline: string;
  participantIds: string[];
  itemCounts: Record<string, number>;
  compiled?: boolean;
  hasArchivedPdf?: boolean;
  warnings?: string[];
}

export interface SnapshotManifest extends SnapshotIndexEntry {
  parentId: string | null;
  participants: Record<string, ArchivedParticipantRecord>;
  meta?: Record<string, unknown>;
}

export interface HistoryIndex {
  version: 1;
  snapshots: SnapshotIndexEntry[];
}

export type TimelineDisplayItem =
  | {
      type: "snapshot";
      id: string;
      snapshot: SnapshotIndexEntry;
    }
  | {
      type: "auto-group";
      id: string;
      count: number;
      fromAt: string;
      toAt: string;
      latestId: string;
      entries: SnapshotIndexEntry[];
    };

const SAFETY_TRIGGERS = new Set<string>([
  "before-restore",
  "before-rewrite",
  "before-delete",
  "before-resolve",
]);

const workspaceLocks = new Map<string, Promise<unknown>>();

export async function withWorkspaceLock<T>(
  workspaceRoot: string,
  fn: () => Promise<T>,
): Promise<T> {
  const key = path.resolve(workspaceRoot);
  const prev = workspaceLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate, () => gate);
  workspaceLocks.set(key, chained);

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (workspaceLocks.get(key) === chained) {
      workspaceLocks.delete(key);
    }
  }
}

export function isValidHash(hash: string): boolean {
  return /^[a-f0-9]{64}$/.test(hash);
}

export function isValidSnapshotId(id: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(id) && !id.includes("..");
}

export function sha256Hex(bytes: Uint8Array | string): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

async function atomicWriteFile(absPath: string, data: Uint8Array | string): Promise<void> {
  await fsp.mkdir(path.dirname(absPath), { recursive: true });
  const tmpPath = `${absPath}.${crypto.randomUUID()}.tmp`;
  await fsp.writeFile(tmpPath, data);
  await fsp.rename(tmpPath, absPath);
}

export function hasHistoryInitialized(workspaceRoot: string): boolean {
  if (!workspaceRoot) return false;
  return fs.existsSync(path.resolve(workspaceRoot, HISTORY_DIR_REL));
}

export async function writeObject(
  workspaceRoot: string,
  bytes: Uint8Array,
): Promise<{ hash: string; size: number }> {
  const hash = sha256Hex(bytes);
  const objAbs = path.resolve(
    workspaceRoot,
    OBJECTS_DIR_REL,
    hash.slice(0, 2),
    `${hash}.gz`,
  );
  if (!fs.existsSync(objAbs)) {
    const gz = zlib.gzipSync(bytes);
    await atomicWriteFile(objAbs, gz);
  }
  return { hash, size: bytes.byteLength };
}

export async function readObject(
  workspaceRoot: string,
  hash: string,
): Promise<Uint8Array | null> {
  if (!workspaceRoot || !isValidHash(hash)) return null;
  const objAbs = path.resolve(
    workspaceRoot,
    OBJECTS_DIR_REL,
    hash.slice(0, 2),
    `${hash}.gz`,
  );
  if (!fs.existsSync(objAbs)) return null;
  try {
    const compressed = await fsp.readFile(objAbs);
    const plain = zlib.gunzipSync(compressed);
    return new Uint8Array(plain);
  } catch {
    return null;
  }
}

export async function writeJsonObject(
  workspaceRoot: string,
  value: unknown,
): Promise<{ hash: string; size: number }> {
  const bytes = Buffer.from(JSON.stringify(value), "utf8");
  return writeObject(workspaceRoot, bytes);
}

export async function readJsonObject<T = unknown>(
  workspaceRoot: string,
  hash: string,
): Promise<T | null> {
  const bytes = await readObject(workspaceRoot, hash);
  if (!bytes) return null;
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8")) as T;
  } catch {
    return null;
  }
}

export async function readIndex(workspaceRoot: string): Promise<HistoryIndex> {
  if (!workspaceRoot) return { version: 1, snapshots: [] };
  const abs = path.resolve(workspaceRoot, INDEX_FILE_REL);
  if (!fs.existsSync(abs)) return { version: 1, snapshots: [] };
  try {
    const parsed = JSON.parse(await fsp.readFile(abs, "utf8")) as Partial<HistoryIndex>;
    return {
      version: 1,
      snapshots: Array.isArray(parsed.snapshots) ? parsed.snapshots : [],
    };
  } catch {
    return { version: 1, snapshots: [] };
  }
}

async function writeIndex(workspaceRoot: string, index: HistoryIndex): Promise<void> {
  const abs = path.resolve(workspaceRoot, INDEX_FILE_REL);
  await atomicWriteFile(abs, JSON.stringify(index, null, 2) + "\n");
}

export async function listSnapshots(
  workspaceRoot: string,
  filter?: { kind?: VersionSnapshotKind | "milestones" | "all"; tag?: string; q?: string },
): Promise<SnapshotIndexEntry[]> {
  const index = await readIndex(workspaceRoot);
  let items = [...index.snapshots];

  if (filter?.kind && filter.kind !== "all") {
    if (filter.kind === "milestones") {
      items = items.filter((s) => s.kind === "tag" || s.tags.length > 0);
    } else {
      items = items.filter((s) => s.kind === filter.kind);
    }
  }

  if (filter?.tag?.trim()) {
    const tagLower = filter.tag.trim().toLowerCase();
    items = items.filter((s) =>
      s.tags.some((t) => t.toLowerCase() === tagLower),
    );
  }

  if (filter?.q?.trim()) {
    const q = filter.q.trim().toLowerCase();
    items = items.filter(
      (s) =>
        s.label.toLowerCase().includes(q) ||
        (s.description || "").toLowerCase().includes(q) ||
        s.summaryHeadline.toLowerCase().includes(q) ||
        s.tags.some((t) => t.toLowerCase().includes(q)) ||
        s.trigger.toLowerCase().includes(q),
    );
  }

  return items;
}

export async function getSnapshot(
  workspaceRoot: string,
  snapshotId: string,
): Promise<SnapshotManifest | null> {
  if (!workspaceRoot || !isValidSnapshotId(snapshotId)) return null;
  const abs = path.resolve(workspaceRoot, SNAPSHOTS_DIR_REL, `${snapshotId}.json`);
  if (!fs.existsSync(abs)) return null;
  try {
    return JSON.parse(await fsp.readFile(abs, "utf8")) as SnapshotManifest;
  } catch {
    return null;
  }
}

export async function getHistoryStatus(workspaceRoot: string) {
  const initialized = hasHistoryInitialized(workspaceRoot);
  const snapshots = initialized ? (await readIndex(workspaceRoot)).snapshots : [];
  const autoCount = snapshots.filter((s) => s.kind === "auto").length;
  const checkpointCount = snapshots.filter((s) => s.kind === "checkpoint").length;
  const tagCount = snapshots.filter(
    (s) => s.kind === "tag" || s.tags.length > 0,
  ).length;
  return {
    initialized,
    totalSnapshots: snapshots.length,
    autoCount,
    checkpointCount,
    tagCount,
    latestSnapshot: snapshots[0] ?? null,
  };
}

function generateSnapshotId(now: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  const stamp = [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    "T",
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
    pad(now.getUTCSeconds()),
    pad(now.getUTCMilliseconds(), 3),
  ].join("");
  const rand = crypto.randomBytes(3).toString("hex");
  return `snap_${stamp}_${rand}`;
}

export interface CreateSnapshotParticipantInput {
  meta: VersionParticipantMeta;
  capture: VersionParticipantCapture;
  summary?: VersionParticipantChangeSummary;
}

export interface CreateSnapshotRecordInput {
  workspaceRoot: string;
  kind: VersionSnapshotKind;
  trigger: SnapshotTrigger | string;
  label: string;
  description?: string;
  tags?: string[];
  pinned?: boolean;
  compiled?: boolean;
  warnings?: string[];
  meta?: Record<string, unknown>;
  participants: CreateSnapshotParticipantInput[];
  force?: boolean;
}

export async function createSnapshotRecord(
  input: CreateSnapshotRecordInput,
): Promise<{
  skipped: boolean;
  snapshot: SnapshotIndexEntry;
  manifest: SnapshotManifest | null;
}> {
  const { workspaceRoot } = input;
  if (!workspaceRoot) {
    throw new Error("No workspace folder is open.");
  }

  return withWorkspaceLock(workspaceRoot, async () => {
    const index = await readIndex(workspaceRoot);
    const latest = index.snapshots[0] ?? null;

    // Pre-hash state & assets in memory first so duplicate auto-saves perform ZERO disk writes
    const prepared = input.participants.map((p) => {
      const stateBytes = Buffer.from(JSON.stringify(p.capture.state), "utf8");
      const stateHash = sha256Hex(stateBytes);
      const assets = (p.capture.assets || []).map((a) => ({
        key: a.key,
        mimeType: a.mimeType,
        bytes: a.bytes,
        hash: sha256Hex(a.bytes),
        size: a.bytes.byteLength,
      }));
      const assetParts = [...assets]
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((a) => `${a.key}:${a.hash}`);
      return {
        meta: p.meta,
        capture: p.capture,
        summary: p.summary,
        stateBytes,
        stateHash,
        assets,
        fingerprintPart: `${p.meta.id}|${stateHash}|${assetParts.join(",")}`,
      };
    });

    const compositeFingerprint = sha256Hex(
      prepared
        .map((p) => p.fingerprintPart)
        .sort()
        .join("\n"),
    );

    if (
      input.kind === "auto" &&
      !input.force &&
      latest &&
      latest.fingerprint === compositeFingerprint
    ) {
      return {
        skipped: true,
        snapshot: latest,
        manifest: null,
      };
    }

    // Persist objects to CAS store
    const participantRecords: Record<string, ArchivedParticipantRecord> = {};
    const itemCounts: Record<string, number> = {};
    const participantIds: string[] = [];
    const summaryFragments: string[] = [];
    let hasArchivedPdf = false;

    for (const p of prepared) {
      await writeObject(workspaceRoot, p.stateBytes);
      const archivedAssets: VersionArchivedAsset[] = [];
      for (const a of p.assets) {
        await writeObject(workspaceRoot, a.bytes);
        archivedAssets.push({
          key: a.key,
          hash: a.hash,
          mimeType: a.mimeType,
          size: a.size,
        });
        if (a.key === "milestone:compiled.pdf") {
          hasArchivedPdf = true;
        }
      }
      participantRecords[p.meta.id] = {
        meta: p.meta,
        stateHash: p.stateHash,
        items: p.capture.items,
        assets: archivedAssets,
        stats: p.capture.stats || {},
        ...(p.summary ? { summary: p.summary } : {}),
      };
      participantIds.push(p.meta.id);
      itemCounts[p.meta.id] = p.capture.items.length;
      if (p.summary?.changed && p.summary.headline && p.summary.headline !== "No changes") {
        summaryFragments.push(`${p.meta.label}: ${p.summary.headline}`);
      }
    }

    const cleanTags = [
      ...new Set(
        (input.tags || []).map((t) => t.trim()).filter(Boolean),
      ),
    ];
    const now = new Date();
    const id = generateSnapshotId(now);
    const summaryHeadline =
      summaryFragments.length > 0
        ? summaryFragments.join(" · ")
        : input.kind === "tag"
          ? "Milestone tagged"
          : input.kind === "checkpoint"
            ? "Manual checkpoint"
            : "Workspace snapshot";

    const entry: SnapshotIndexEntry = {
      id,
      kind: input.kind,
      trigger: input.trigger,
      label: input.label.trim() || "Snapshot",
      ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      tags: cleanTags,
      ...(input.pinned ? { pinned: true } : {}),
      createdAt: now.toISOString(),
      fingerprint: compositeFingerprint,
      summaryHeadline,
      participantIds,
      itemCounts,
      ...(input.compiled ? { compiled: true } : {}),
      ...(hasArchivedPdf ? { hasArchivedPdf: true } : {}),
      ...(input.warnings && input.warnings.length > 0 ? { warnings: input.warnings } : {}),
    };

    const manifest: SnapshotManifest = {
      ...entry,
      parentId: latest ? latest.id : null,
      participants: participantRecords,
      ...(input.meta ? { meta: input.meta } : {}),
    };

    const snapAbs = path.resolve(workspaceRoot, SNAPSHOTS_DIR_REL, `${id}.json`);
    await atomicWriteFile(snapAbs, JSON.stringify(manifest, null, 2) + "\n");

    const nextIndex: HistoryIndex = {
      version: 1,
      snapshots: [entry, ...index.snapshots],
    };
    await writeIndex(workspaceRoot, nextIndex);

    return {
      skipped: false,
      snapshot: entry,
      manifest,
    };
  });
}

export async function addTagToSnapshot(
  workspaceRoot: string,
  snapshotId: string,
  tag: string,
  opts?: { label?: string; description?: string },
): Promise<SnapshotIndexEntry | null> {
  const cleanTag = tag.trim();
  if (!cleanTag || !isValidSnapshotId(snapshotId)) return null;

  return withWorkspaceLock(workspaceRoot, async () => {
    const index = await readIndex(workspaceRoot);
    const idx = index.snapshots.findIndex((s) => s.id === snapshotId);
    const manifest = await getSnapshot(workspaceRoot, snapshotId);
    if (idx === -1 || !manifest) return null;

    const nextTags = manifest.tags.includes(cleanTag)
      ? [...manifest.tags]
      : [...manifest.tags, cleanTag];
    const nextKind: VersionSnapshotKind =
      manifest.kind === "auto" ? "tag" : manifest.kind;
    const nextLabel = opts?.label?.trim() || manifest.label;
    const nextDesc =
      opts?.description !== undefined
        ? opts.description.trim() || undefined
        : manifest.description;

    const updatedEntry: SnapshotIndexEntry = {
      ...index.snapshots[idx],
      kind: nextKind,
      tags: nextTags,
      label: nextLabel,
      ...(nextDesc ? { description: nextDesc } : {}),
    };
    if (!nextDesc) delete updatedEntry.description;

    const updatedManifest: SnapshotManifest = {
      ...manifest,
      ...updatedEntry,
    };

    index.snapshots[idx] = updatedEntry;
    await atomicWriteFile(
      path.resolve(workspaceRoot, SNAPSHOTS_DIR_REL, `${snapshotId}.json`),
      JSON.stringify(updatedManifest, null, 2) + "\n",
    );
    await writeIndex(workspaceRoot, index);
    return updatedEntry;
  });
}

export async function removeTagFromSnapshot(
  workspaceRoot: string,
  snapshotId: string,
  tag: string,
): Promise<SnapshotIndexEntry | null> {
  const cleanTag = tag.trim();
  if (!cleanTag || !isValidSnapshotId(snapshotId)) return null;

  return withWorkspaceLock(workspaceRoot, async () => {
    const index = await readIndex(workspaceRoot);
    const idx = index.snapshots.findIndex((s) => s.id === snapshotId);
    const manifest = await getSnapshot(workspaceRoot, snapshotId);
    if (idx === -1 || !manifest) return null;

    const nextTags = manifest.tags.filter((t) => t !== cleanTag);
    const updatedEntry: SnapshotIndexEntry = {
      ...index.snapshots[idx],
      tags: nextTags,
    };
    const updatedManifest: SnapshotManifest = {
      ...manifest,
      ...updatedEntry,
    };

    index.snapshots[idx] = updatedEntry;
    await atomicWriteFile(
      path.resolve(workspaceRoot, SNAPSHOTS_DIR_REL, `${snapshotId}.json`),
      JSON.stringify(updatedManifest, null, 2) + "\n",
    );
    await writeIndex(workspaceRoot, index);
    return updatedEntry;
  });
}

export async function updateSnapshotMeta(
  workspaceRoot: string,
  snapshotId: string,
  patch: { label?: string; description?: string; pinned?: boolean },
): Promise<SnapshotIndexEntry | null> {
  if (!isValidSnapshotId(snapshotId)) return null;

  return withWorkspaceLock(workspaceRoot, async () => {
    const index = await readIndex(workspaceRoot);
    const idx = index.snapshots.findIndex((s) => s.id === snapshotId);
    const manifest = await getSnapshot(workspaceRoot, snapshotId);
    if (idx === -1 || !manifest) return null;

    const cur = index.snapshots[idx];
    const updatedEntry: SnapshotIndexEntry = {
      ...cur,
      label: patch.label !== undefined && patch.label.trim() ? patch.label.trim() : cur.label,
      ...(patch.pinned !== undefined ? { pinned: Boolean(patch.pinned) } : {}),
    };
    if (patch.description !== undefined) {
      if (patch.description.trim()) updatedEntry.description = patch.description.trim();
      else delete updatedEntry.description;
    }

    const updatedManifest: SnapshotManifest = {
      ...manifest,
      ...updatedEntry,
    };

    index.snapshots[idx] = updatedEntry;
    await atomicWriteFile(
      path.resolve(workspaceRoot, SNAPSHOTS_DIR_REL, `${snapshotId}.json`),
      JSON.stringify(updatedManifest, null, 2) + "\n",
    );
    await writeIndex(workspaceRoot, index);
    return updatedEntry;
  });
}

function isRoutineFoldableAuto(entry: SnapshotIndexEntry): boolean {
  return (
    entry.kind === "auto" &&
    entry.tags.length === 0 &&
    !entry.pinned &&
    !SAFETY_TRIGGERS.has(entry.trigger)
  );
}

/**
 * Collapses consecutive untagged routine auto-saves into collapsible timeline groups
 * while keeping checkpoints, milestone tags, and safety-guard snapshots standalone.
 */
export function groupTimelineEntries(entries: SnapshotIndexEntry[]): TimelineDisplayItem[] {
  const result: TimelineDisplayItem[] = [];
  let buffer: SnapshotIndexEntry[] = [];

  const flush = () => {
    if (buffer.length === 0) return;
    if (buffer.length === 1) {
      result.push({
        type: "snapshot",
        id: buffer[0].id,
        snapshot: buffer[0],
      });
    } else {
      const newest = buffer[0];
      const oldest = buffer[buffer.length - 1];
      result.push({
        type: "auto-group",
        id: `group:${newest.id}`,
        count: buffer.length,
        fromAt: oldest.createdAt,
        toAt: newest.createdAt,
        latestId: newest.id,
        entries: [...buffer],
      });
    }
    buffer = [];
  };

  for (const entry of entries) {
    if (isRoutineFoldableAuto(entry)) {
      buffer.push(entry);
    } else {
      flush();
      result.push({
        type: "snapshot",
        id: entry.id,
        snapshot: entry,
      });
    }
  }
  flush();
  return result;
}

export async function gcUnreferencedObjects(
  workspaceRoot: string,
): Promise<{ deletedObjects: number; keptObjects: number }> {
  if (!hasHistoryInitialized(workspaceRoot)) {
    return { deletedObjects: 0, keptObjects: 0 };
  }

  const referenced = new Set<string>();
  const snapsDir = path.resolve(workspaceRoot, SNAPSHOTS_DIR_REL);
  if (fs.existsSync(snapsDir)) {
    const files = await fsp.readdir(snapsDir);
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const manifest = JSON.parse(
          await fsp.readFile(path.join(snapsDir, file), "utf8"),
        ) as SnapshotManifest;
        for (const rec of Object.values(manifest.participants || {})) {
          if (isValidHash(rec.stateHash)) referenced.add(rec.stateHash);
          for (const asset of rec.assets || []) {
            if (isValidHash(asset.hash)) referenced.add(asset.hash);
          }
        }
      } catch {
        // skip unreadable manifest
      }
    }
  }

  const objectsRoot = path.resolve(workspaceRoot, OBJECTS_DIR_REL);
  let deletedObjects = 0;
  let keptObjects = 0;

  if (fs.existsSync(objectsRoot)) {
    const prefixes = await fsp.readdir(objectsRoot, { withFileTypes: true });
    for (const prefixDir of prefixes) {
      if (!prefixDir.isDirectory()) continue;
      const prefixAbs = path.join(objectsRoot, prefixDir.name);
      const objs = await fsp.readdir(prefixAbs, { withFileTypes: true });
      for (const obj of objs) {
        if (!obj.isFile() || !obj.name.endsWith(".gz")) continue;
        const hash = obj.name.slice(0, -3);
        if (!referenced.has(hash)) {
          await fsp.rm(path.join(prefixAbs, obj.name), { force: true });
          deletedObjects++;
        } else {
          keptObjects++;
        }
      }
    }
  }

  return { deletedObjects, keptObjects };
}

export async function pruneAutoSnapshots(
  workspaceRoot: string,
  opts?: {
    nowMs?: number;
    recentLimit?: number;
    maxAuto?: number;
  },
): Promise<{ prunedCount: number; deletedObjects: number; keptSnapshots: number }> {
  if (!hasHistoryInitialized(workspaceRoot)) {
    return { prunedCount: 0, deletedObjects: 0, keptSnapshots: 0 };
  }

  return withWorkspaceLock(workspaceRoot, async () => {
    const index = await readIndex(workspaceRoot);
    if (index.snapshots.length === 0) {
      return { prunedCount: 0, deletedObjects: 0, keptSnapshots: 0 };
    }

    const nowMs = opts?.nowMs ?? Date.now();
    const recentLimit = opts?.recentLimit ?? 60;
    const maxAuto = opts?.maxAuto ?? 200;
    const oneDayMs = 24 * 60 * 60 * 1000;
    const sevenDaysMs = 7 * oneDayMs;

    const keepIds = new Set<string>();
    const hourBuckets = new Set<string>();
    const dayBuckets = new Set<string>();
    let recentAutoKept = 0;
    let totalAutoKept = 0;

    // Index is newest-first
    for (let i = 0; i < index.snapshots.length; i++) {
      const s = index.snapshots[i];
      const isProtected =
        s.kind !== "auto" || s.tags.length > 0 || Boolean(s.pinned);

      if (isProtected || i === 0) {
        keepIds.add(s.id);
        if (!isProtected) {
          recentAutoKept++;
          totalAutoKept++;
        }
        continue;
      }

      if (totalAutoKept >= maxAuto) {
        continue;
      }

      const ts = Date.parse(s.createdAt);
      const ageMs = Number.isFinite(ts) ? Math.max(0, nowMs - ts) : 0;

      if (ageMs <= oneDayMs && recentAutoKept < recentLimit) {
        keepIds.add(s.id);
        recentAutoKept++;
        totalAutoKept++;
      } else if (ageMs <= sevenDaysMs) {
        const hourKey = Number.isFinite(ts)
          ? String(Math.floor(ts / (60 * 60 * 1000)))
          : s.id;
        if (!hourBuckets.has(hourKey)) {
          hourBuckets.add(hourKey);
          keepIds.add(s.id);
          totalAutoKept++;
        }
      } else {
        const dayKey = Number.isFinite(ts)
          ? String(Math.floor(ts / oneDayMs))
          : s.id;
        if (!dayBuckets.has(dayKey)) {
          dayBuckets.add(dayKey);
          keepIds.add(s.id);
          totalAutoKept++;
        }
      }
    }

    const pruned = index.snapshots.filter((s) => !keepIds.has(s.id));
    if (pruned.length === 0) {
      return {
        prunedCount: 0,
        deletedObjects: 0,
        keptSnapshots: index.snapshots.length,
      };
    }

    for (const entry of pruned) {
      const snapAbs = path.resolve(
        workspaceRoot,
        SNAPSHOTS_DIR_REL,
        `${entry.id}.json`,
      );
      await fsp.rm(snapAbs, { force: true });
    }

    const nextSnapshots = index.snapshots.filter((s) => keepIds.has(s.id));
    await writeIndex(workspaceRoot, { version: 1, snapshots: nextSnapshots });

    const gc = await gcUnreferencedObjects(workspaceRoot);
    return {
      prunedCount: pruned.length,
      deletedObjects: gc.deletedObjects,
      keptSnapshots: nextSnapshots.length,
    };
  });
}
