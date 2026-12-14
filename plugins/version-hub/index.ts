import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  definePaperPiSurface,
  type VersionArchiveItem,
  type VersionArchivedAsset,
  type VersionParticipantCapture,
  type VersionParticipantChangeSummary,
  type VersionParticipantContext,
  type VersionParticipantCurrentStatus,
  type VersionParticipantHandler,
  type VersionParticipantMeta,
  type VersionSnapshotKind,
} from "../../sdk/index.ts";
import {
  diffTextFile,
  summarizeGenericItemsDiff,
  type TextFileDiff,
} from "./diff.ts";
import { VERSION_HUB_ZH_CN } from "./i18n.ts";
import {
  MANUSCRIPT_PARTICIPANT_META,
  createManuscriptParticipant,
  restoreManuscriptFiles,
  shouldSkipManuscriptRelPath,
  type ManuscriptSnapshotState,
} from "./manuscript-participant.ts";
import {
  addTagToSnapshot,
  createSnapshotRecord,
  getHistoryStatus,
  getSnapshot,
  groupTimelineEntries,
  isValidHash,
  listSnapshots,
  pruneAutoSnapshots,
  readJsonObject,
  readObject,
  removeTagFromSnapshot,
  updateSnapshotMeta,
  type ArchivedParticipantRecord,
  type SnapshotIndexEntry,
  type SnapshotManifest,
} from "./store.ts";
import { buildTarGz, type TarEntry } from "./tar.ts";

export interface VersionHubSettings {
  autoSaveEnabled: boolean;
  autoSaveDebounceSec: string;
  saveBeforeRewrite: boolean;
  saveOnCompileSuccess: boolean;
  saveBeforeDelete: boolean;
  archivePdfOnTag: boolean;
}

const DEFAULT_SETTINGS: VersionHubSettings = {
  autoSaveEnabled: true,
  autoSaveDebounceSec: "30",
  saveBeforeRewrite: true,
  saveOnCompileSuccess: true,
  saveBeforeDelete: true,
  archivePdfOnTag: true,
};

export interface VersionHubParticipantDiff {
  meta: VersionParticipantMeta;
  summary: VersionParticipantChangeSummary;
  fileDiffs?: TextFileDiff[];
}

export interface VersionHubDiffResult {
  snapshotId: string;
  against: string;
  baselineSnapshotId: string | null;
  participants: Record<string, VersionHubParticipantDiff>;
}

export interface VersionHubService {
  listSnapshots(filter?: {
    kind?: VersionSnapshotKind | "milestones" | "all";
    tag?: string;
    q?: string;
  }): Promise<SnapshotIndexEntry[]>;
  getSnapshot(snapshotId: string): Promise<SnapshotManifest | null>;
  createSnapshot(opts: {
    kind?: VersionSnapshotKind;
    trigger?: string;
    label?: string;
    description?: string;
    tags?: string[];
    pinned?: boolean;
    compiled?: boolean;
    force?: boolean;
    meta?: Record<string, unknown>;
  }): Promise<{
    skipped: boolean;
    snapshot: SnapshotIndexEntry;
    manifest: SnapshotManifest | null;
    warnings: string[];
  }>;
  tagSnapshot(
    snapshotId: string,
    tag: string,
    opts?: { label?: string; description?: string },
  ): Promise<SnapshotIndexEntry | null>;
  removeTag(snapshotId: string, tag: string): Promise<SnapshotIndexEntry | null>;
  diffSnapshots(
    snapshotId: string,
    against?: string,
  ): Promise<VersionHubDiffResult | null>;
  inspectSnapshot(snapshotId: string): Promise<{
    manifest: SnapshotManifest;
    statusesByParticipant: Record<string, Record<string, VersionParticipantCurrentStatus>>;
    activeParticipants: string[];
  } | null>;
  restoreSnapshot(
    snapshotId: string,
    opts?: {
      domains?: string[];
      cleanExtra?: boolean;
      saveSafetyBackup?: boolean;
    },
  ): Promise<{
    ok: boolean;
    safetySnapshotId?: string;
    results: Record<string, { ok: boolean; restoredCount?: number; message?: string }>;
  }>;
  recoverItem(
    snapshotId: string,
    participantId: string,
    itemId: string,
  ): Promise<{ ok: boolean; message?: string; recoveredId?: string }>;
  listParticipants(): Array<{
    meta: VersionParticipantMeta;
    active: boolean;
  }>;
}

const activeHubByWorkspace = new Map<string, VersionHubService>();

function parseSettings(raw: Record<string, unknown>): VersionHubSettings {
  return {
    autoSaveEnabled:
      raw.autoSaveEnabled === undefined ? true : Boolean(raw.autoSaveEnabled),
    autoSaveDebounceSec:
      typeof raw.autoSaveDebounceSec === "string" && raw.autoSaveDebounceSec
        ? raw.autoSaveDebounceSec
        : DEFAULT_SETTINGS.autoSaveDebounceSec,
    saveBeforeRewrite:
      raw.saveBeforeRewrite === undefined ? true : Boolean(raw.saveBeforeRewrite),
    saveOnCompileSuccess:
      raw.saveOnCompileSuccess === undefined
        ? true
        : Boolean(raw.saveOnCompileSuccess),
    saveBeforeDelete:
      raw.saveBeforeDelete === undefined ? true : Boolean(raw.saveBeforeDelete),
    archivePdfOnTag:
      raw.archivePdfOnTag === undefined ? true : Boolean(raw.archivePdfOnTag),
  };
}

function createCoreHub(deps: {
  getWorkspaceRoot: () => string;
  getSettings: () => VersionHubSettings;
  getParticipants: () => Array<{
    meta: VersionParticipantMeta;
    handler: VersionParticipantHandler | null;
  }>;
  runBeforeSavePipe?: (payload: {
    workspaceRoot: string;
    kind: VersionSnapshotKind;
    trigger: string;
    label: string;
    description?: string;
    tagName?: string;
    tags: string[];
    warnings: string[];
    cancel?: boolean;
    cancelReason?: string;
  }) => Promise<{
    label: string;
    description?: string;
    tags: string[];
    warnings: string[];
    cancel?: boolean;
    cancelReason?: string;
  }>;
  runAfterSavePipe?: (payload: {
    snapshot: SnapshotIndexEntry;
    manifest: SnapshotManifest | null;
  }) => Promise<void>;
  emitSaved?: (snapshot: SnapshotIndexEntry) => Promise<void>;
  emitRestored?: (snapshotId: string, domains: string[]) => Promise<void>;
  emitRecovered?: (
    snapshotId: string,
    participantId: string,
    itemId: string,
  ) => Promise<void>;
  withSuppressAutoSave?: <T>(fn: () => Promise<T>) => Promise<T>;
}): VersionHubService {
  const serializeCapture = (() => {
    let chain = Promise.resolve();
    return <T>(fn: () => Promise<T>): Promise<T> => {
      const next = chain.then(fn, fn);
      chain = next.then(
        () => {},
        () => {},
      );
      return next;
    };
  })();

  const buildParticipantCtx = (
    workspaceRoot: string,
    snapshotId: string,
    kind: VersionSnapshotKind,
    tagName?: string,
    label?: string,
  ): VersionParticipantContext => ({
    workspaceRoot,
    snapshotId,
    kind,
    tagName,
    label,
    readArchivedAsset: (hash: string) => readObject(workspaceRoot, hash),
  });

  const listParticipantsMeta = () =>
    deps.getParticipants().map((p) => ({
      meta: p.meta,
      active: Boolean(p.handler),
    }));

  const readManuscriptFileBytes = async (
    workspaceRoot: string,
    state: ManuscriptSnapshotState | null,
    assets: VersionArchivedAsset[],
    relPath: string,
  ): Promise<Uint8Array | null> => {
    const entry = state?.files?.[relPath];
    const key = entry?.assetKey || `file:${relPath}`;
    const asset = assets.find((a) => a.key === key);
    if (!asset) return null;
    return readObject(workspaceRoot, asset.hash);
  };

  const buildManuscriptFileDiffs = async (opts: {
    workspaceRoot: string;
    leftState: ManuscriptSnapshotState | null;
    leftAssets: VersionArchivedAsset[];
    leftInlineAssets?: Map<string, Uint8Array>;
    rightState: ManuscriptSnapshotState | null;
    rightAssets: VersionArchivedAsset[];
    rightInlineAssets?: Map<string, Uint8Array>;
  }): Promise<TextFileDiff[]> => {
    const leftFiles = opts.leftState?.files || {};
    const rightFiles = opts.rightState?.files || {};
    const allPaths = [
      ...new Set([...Object.keys(leftFiles), ...Object.keys(rightFiles)]),
    ].sort();

    const diffs: TextFileDiff[] = [];
    for (const relPath of allPaths) {
      const leftEntry = leftFiles[relPath];
      const rightEntry = rightFiles[relPath];

      if (leftEntry && rightEntry) {
        const same =
          leftEntry.hash && rightEntry.hash
            ? leftEntry.hash === rightEntry.hash
            : false;
        if (same) continue;
      }

      if (leftEntry?.isBinary || rightEntry?.isBinary) {
        const status: TextFileDiff["status"] = !leftEntry
          ? "added"
          : !rightEntry
            ? "removed"
            : "modified";
        diffs.push({
          path: relPath,
          status,
          addedLines: 0,
          removedLines: 0,
          affectedSections: [],
          hunks: [],
        });
        continue;
      }

      let leftText: string | null = null;
      if (leftEntry) {
        const bytes =
          opts.leftInlineAssets?.get(leftEntry.assetKey) ||
          (await readManuscriptFileBytes(
            opts.workspaceRoot,
            opts.leftState,
            opts.leftAssets,
            relPath,
          ));
        leftText = bytes ? Buffer.from(bytes).toString("utf8") : "";
      }

      let rightText: string | null = null;
      if (rightEntry) {
        const bytes =
          opts.rightInlineAssets?.get(rightEntry.assetKey) ||
          (await readManuscriptFileBytes(
            opts.workspaceRoot,
            opts.rightState,
            opts.rightAssets,
            relPath,
          ));
        rightText = bytes ? Buffer.from(bytes).toString("utf8") : "";
      }

      const d = diffTextFile(relPath, leftText, rightText);
      if (d.status !== "unchanged") {
        diffs.push(d);
      }
    }
    return diffs;
  };

  const service: VersionHubService = {
    listParticipants: listParticipantsMeta,

    async listSnapshots(filter) {
      const ws = deps.getWorkspaceRoot();
      if (!ws) return [];
      return listSnapshots(ws, filter);
    },

    async getSnapshot(snapshotId) {
      const ws = deps.getWorkspaceRoot();
      if (!ws) return null;
      return getSnapshot(ws, snapshotId);
    },

    async createSnapshot(opts) {
      const ws = deps.getWorkspaceRoot();
      if (!ws) {
        throw new Error("No workspace folder is open.");
      }
      return serializeCapture(async () => {
        const kind: VersionSnapshotKind = opts.kind || "checkpoint";
        const trigger =
          opts.trigger ||
          (kind === "tag"
            ? "manual-tag"
            : kind === "checkpoint"
              ? "manual-checkpoint"
              : "auto-save");
        let tags = [...new Set((opts.tags || []).map((t) => t.trim()).filter(Boolean))];
        let label =
          opts.label?.trim() ||
          (tags.length > 0
            ? tags[0]
            : kind === "checkpoint"
              ? "Checkpoint"
              : "Auto-save");
        let description = opts.description;
        const warnings: string[] = [];

        if (deps.runBeforeSavePipe) {
          const piped = await deps.runBeforeSavePipe({
            workspaceRoot: ws,
            kind,
            trigger,
            label,
            description,
            tagName: tags[0],
            tags: [...tags],
            warnings,
          });
          if (piped.cancel) {
            throw new Error(
              piped.cancelReason || "Snapshot creation cancelled by pipeline.",
            );
          }
          label = piped.label;
          description = piped.description;
          tags = piped.tags;
        }

        const existingIndex = await listSnapshots(ws);
        const prevEntry = existingIndex[0] ?? null;
        const prevManifest = prevEntry ? await getSnapshot(ws, prevEntry.id) : null;

        const pCtx = buildParticipantCtx(ws, "pending", kind, tags[0], label);
        const participantsInput: Array<{
          meta: VersionParticipantMeta;
          capture: VersionParticipantCapture;
          summary?: VersionParticipantChangeSummary;
        }> = [];

        for (const p of deps.getParticipants()) {
          if (!p.handler) continue;
          const capture = await p.handler.capture(pCtx);
          if (!capture) continue;

          const prevRec = prevManifest?.participants?.[p.meta.id];
          const prevState = prevRec
            ? await readJsonObject(ws, prevRec.stateHash)
            : null;
          const prevItems = prevRec?.items || [];

          const summary = p.handler.summarizeDiff
            ? p.handler.summarizeDiff(prevState, capture.state, prevItems, capture.items)
            : summarizeGenericItemsDiff(prevItems, capture.items);

          participantsInput.push({
            meta: p.meta,
            capture,
            summary,
          });
        }

        const result = await createSnapshotRecord({
          workspaceRoot: ws,
          kind,
          trigger,
          label,
          description,
          tags,
          pinned: opts.pinned,
          compiled: opts.compiled,
          warnings,
          meta: opts.meta,
          participants: participantsInput,
          force: opts.force,
        });

        if (!result.skipped) {
          if (kind === "auto" && existingIndex.length >= 80) {
            await pruneAutoSnapshots(ws).catch(() => {});
          }
          await deps.emitSaved?.(result.snapshot);
          await deps.runAfterSavePipe?.({
            snapshot: result.snapshot,
            manifest: result.manifest,
          });
        }

        return {
          ...result,
          warnings,
        };
      });
    },

    async tagSnapshot(snapshotId, tag, opts) {
      const ws = deps.getWorkspaceRoot();
      if (!ws) return null;
      const updated = await addTagToSnapshot(ws, snapshotId, tag, opts);
      if (updated) {
        await deps.emitSaved?.(updated);
      }
      return updated;
    },

    async removeTag(snapshotId, tag) {
      const ws = deps.getWorkspaceRoot();
      if (!ws) return null;
      const updated = await removeTagFromSnapshot(ws, snapshotId, tag);
      if (updated) {
        await deps.emitSaved?.(updated);
      }
      return updated;
    },

    async inspectSnapshot(snapshotId) {
      const ws = deps.getWorkspaceRoot();
      if (!ws) return null;
      const manifest = await getSnapshot(ws, snapshotId);
      if (!manifest) return null;

      const participantsById = new Map(
        deps.getParticipants().map((p) => [p.meta.id, p]),
      );
      const vCtx = buildParticipantCtx(
        ws,
        manifest.id,
        manifest.kind,
        manifest.tags[0],
        manifest.label,
      );

      const statusesByParticipant: Record<
        string,
        Record<string, VersionParticipantCurrentStatus>
      > = {};
      const activeParticipants: string[] = [];

      for (const [pid, rec] of Object.entries(manifest.participants || {})) {
        const active = participantsById.get(pid);
        if (active?.handler) {
          activeParticipants.push(pid);
        }
        if (active?.handler?.compareWithCurrent) {
          statusesByParticipant[pid] = await active.handler.compareWithCurrent(
            rec.items,
            vCtx,
          );
        } else {
          const fallback: Record<string, VersionParticipantCurrentStatus> = {};
          for (const item of rec.items) {
            fallback[item.id] = { currentStatus: "present", label: "Archived" };
          }
          statusesByParticipant[pid] = fallback;
        }
      }

      return {
        manifest,
        statusesByParticipant,
        activeParticipants,
      };
    },

    async diffSnapshots(snapshotId, against = "prev") {
      const ws = deps.getWorkspaceRoot();
      if (!ws) return null;
      const manifestA = await getSnapshot(ws, snapshotId);
      if (!manifestA) return null;

      const participantsById = new Map(
        deps.getParticipants().map((p) => [p.meta.id, p]),
      );

      // Mode 1: Compare snapshot A against live current workspace (read-only!)
      if (against === "current") {
        const liveCtx = buildParticipantCtx(ws, "current", "auto", undefined, "Current");
        const liveCaptures = new Map<string, VersionParticipantCapture>();
        const liveMeta = new Map<string, VersionParticipantMeta>();

        for (const p of deps.getParticipants()) {
          if (!p.handler) continue;
          liveMeta.set(p.meta.id, p.meta);
          const cap = await p.handler.capture(liveCtx);
          if (cap) liveCaptures.set(p.meta.id, cap);
        }

        const allIds = [
          ...new Set([
            ...Object.keys(manifestA.participants || {}),
            ...liveCaptures.keys(),
          ]),
        ];
        const participantsDiff: Record<string, VersionHubParticipantDiff> = {};

        for (const pid of allIds) {
          const recA = manifestA.participants?.[pid];
          const capB = liveCaptures.get(pid);
          const meta =
            recA?.meta ||
            liveMeta.get(pid) || {
              id: pid,
              label: pid,
            };
          const leftState = recA ? await readJsonObject(ws, recA.stateHash) : null;
          const leftItems = recA?.items || [];
          const rightState = capB ? capB.state : null;
          const rightItems = capB ? capB.items : [];
          const handler = participantsById.get(pid)?.handler;

          const summary = handler?.summarizeDiff
            ? handler.summarizeDiff(leftState, rightState, leftItems, rightItems)
            : summarizeGenericItemsDiff(leftItems, rightItems);

          let fileDiffs: TextFileDiff[] | undefined;
          if (pid === "manuscript") {
            const rightInline = new Map<string, Uint8Array>();
            for (const a of capB?.assets || []) {
              rightInline.set(a.key, a.bytes);
            }
            fileDiffs = await buildManuscriptFileDiffs({
              workspaceRoot: ws,
              leftState: leftState as ManuscriptSnapshotState | null,
              leftAssets: recA?.assets || [],
              rightState: rightState as ManuscriptSnapshotState | null,
              rightAssets: [],
              rightInlineAssets: rightInline,
            });
          }

          participantsDiff[pid] = {
            meta,
            summary,
            ...(fileDiffs ? { fileDiffs } : {}),
          };
        }

        return {
          snapshotId,
          against: "current",
          baselineSnapshotId: null,
          participants: participantsDiff,
        };
      }

      // Mode 2: Compare prev -> target (when against === "prev") or snapshotA -> snapshotB
      let leftManifest: SnapshotManifest | null;
      let rightManifest: SnapshotManifest;
      let baselineSnapshotId: string | null = null;

      if (against === "prev") {
        rightManifest = manifestA;
        leftManifest = manifestA.parentId
          ? await getSnapshot(ws, manifestA.parentId)
          : null;
        baselineSnapshotId = leftManifest?.id ?? null;
      } else {
        const target = await getSnapshot(ws, against);
        if (!target) return null;
        leftManifest = manifestA;
        rightManifest = target;
        baselineSnapshotId = manifestA.id;
      }

      const allIds = [
        ...new Set([
          ...Object.keys(leftManifest?.participants || {}),
          ...Object.keys(rightManifest.participants || {}),
        ]),
      ];
      const participantsDiff: Record<string, VersionHubParticipantDiff> = {};

      for (const pid of allIds) {
        const recL = leftManifest?.participants?.[pid];
        const recR = rightManifest.participants?.[pid];
        const meta = recR?.meta || recL?.meta || { id: pid, label: pid };
        const leftState = recL ? await readJsonObject(ws, recL.stateHash) : null;
        const rightState = recR ? await readJsonObject(ws, recR.stateHash) : null;
        const leftItems = recL?.items || [];
        const rightItems = recR?.items || [];
        const handler = participantsById.get(pid)?.handler;

        const summary = handler?.summarizeDiff
          ? handler.summarizeDiff(leftState, rightState, leftItems, rightItems)
          : summarizeGenericItemsDiff(leftItems, rightItems);

        let fileDiffs: TextFileDiff[] | undefined;
        if (pid === "manuscript") {
          fileDiffs = await buildManuscriptFileDiffs({
            workspaceRoot: ws,
            leftState: leftState as ManuscriptSnapshotState | null,
            leftAssets: recL?.assets || [],
            rightState: rightState as ManuscriptSnapshotState | null,
            rightAssets: recR?.assets || [],
          });
        }

        participantsDiff[pid] = {
          meta,
          summary,
          ...(fileDiffs ? { fileDiffs } : {}),
        };
      }

      return {
        snapshotId,
        against,
        baselineSnapshotId,
        participants: participantsDiff,
      };
    },

    async restoreSnapshot(snapshotId, opts) {
      const ws = deps.getWorkspaceRoot();
      if (!ws) {
        throw new Error("No workspace folder is open.");
      }
      const manifest = await getSnapshot(ws, snapshotId);
      if (!manifest) {
        throw new Error(`Snapshot not found: ${snapshotId}`);
      }

      const selectedDomains =
        opts?.domains && opts.domains.length > 0
          ? opts.domains
          : ["manuscript"];

      const runRestore = async () => {
        let safetySnapshotId: string | undefined;
        if (opts?.saveSafetyBackup !== false) {
          const targetDesc = manifest.tags[0] || manifest.label || manifest.id;
          const backup = await service.createSnapshot({
            kind: "auto",
            trigger: "before-restore",
            label: `Before restoring ${targetDesc}`,
            force: true,
          });
          safetySnapshotId = backup.snapshot.id;
        }

        const participantsById = new Map(
          deps.getParticipants().map((p) => [p.meta.id, p]),
        );
        const vCtx = buildParticipantCtx(
          ws,
          manifest.id,
          manifest.kind,
          manifest.tags[0],
          manifest.label,
        );

        const results: Record<
          string,
          { ok: boolean; restoredCount?: number; message?: string }
        > = {};

        for (const domainId of selectedDomains) {
          const rec = manifest.participants?.[domainId];
          if (!rec) {
            results[domainId] = {
              ok: false,
              message: `Domain "${domainId}" was not archived in snapshot ${snapshotId}`,
            };
            continue;
          }

          const archivedState = await readJsonObject(ws, rec.stateHash);
          if (domainId === "manuscript" && opts?.cleanExtra) {
            const res = await restoreManuscriptFiles(
              ws,
              (archivedState || { files: {} }) as ManuscriptSnapshotState,
              rec.assets,
              (hash) => readObject(ws, hash),
              { cleanExtra: true },
            );
            results[domainId] = res;
            continue;
          }

          const active = participantsById.get(domainId);
          if (!active?.handler?.restoreAll) {
            results[domainId] = {
              ok: false,
              message: `Participant "${domainId}" is not active or does not support full restore`,
            };
            continue;
          }
          results[domainId] = await active.handler.restoreAll(
            archivedState,
            rec.assets,
            vCtx,
          );
        }

        await deps.emitRestored?.(snapshotId, selectedDomains);
        return {
          ok: Object.values(results).some((r) => r.ok),
          safetySnapshotId,
          results,
        };
      };

      return deps.withSuppressAutoSave
        ? deps.withSuppressAutoSave(runRestore)
        : runRestore();
    },

    async recoverItem(snapshotId, participantId, itemId) {
      const ws = deps.getWorkspaceRoot();
      if (!ws) {
        return { ok: false, message: "No workspace folder is open." };
      }
      const manifest = await getSnapshot(ws, snapshotId);
      if (!manifest) {
        return { ok: false, message: `Snapshot not found: ${snapshotId}` };
      }
      const rec = manifest.participants?.[participantId];
      if (!rec) {
        return {
          ok: false,
          message: `Domain "${participantId}" was not archived in snapshot ${snapshotId}`,
        };
      }
      const active = deps
        .getParticipants()
        .find((p) => p.meta.id === participantId);
      if (!active?.handler?.recoverItem) {
        return {
          ok: false,
          message: `Participant "${participantId}" is disabled or does not support single-item recovery`,
        };
      }

      const archivedState = await readJsonObject(ws, rec.stateHash);
      const vCtx = buildParticipantCtx(
        ws,
        manifest.id,
        manifest.kind,
        manifest.tags[0],
        manifest.label,
      );

      const runRecover = async () => {
        const res = await active.handler!.recoverItem!(
          itemId,
          archivedState,
          rec.assets,
          vCtx,
        );
        if (res.ok) {
          await deps.emitRecovered?.(snapshotId, participantId, itemId);
        }
        return res;
      };

      return deps.withSuppressAutoSave
        ? deps.withSuppressAutoSave(runRecover)
        : runRecover();
    },
  };

  return service;
}

function getHubForPiTool(cwd: string): VersionHubService {
  const resolved = path.resolve(cwd);
  const existing = activeHubByWorkspace.get(resolved);
  if (existing) return existing;

  const manuscriptHandler = createManuscriptParticipant();
  return createCoreHub({
    getWorkspaceRoot: () => resolved,
    getSettings: () => ({ ...DEFAULT_SETTINGS }),
    getParticipants: () => [
      { meta: MANUSCRIPT_PARTICIPANT_META, handler: manuscriptHandler },
    ],
  });
}

// Level 0: Standard Pi Extension (works standalone in `pi` CLI and inside PaperPi)
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "list_versions",
    label: "List Version Snapshots",
    description:
      "List version history snapshots (auto-saves, checkpoints, and milestone tags) for the workspace.",
    parameters: Type.Object({
      kind: Type.Optional(
        Type.Union([
          Type.Literal("all"),
          Type.Literal("milestones"),
          Type.Literal("auto"),
          Type.Literal("checkpoint"),
          Type.Literal("tag"),
        ]),
      ),
      tag: Type.Optional(Type.String()),
      query: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const hub = getHubForPiTool(ctx.cwd);
      const snapshots = await hub.listSnapshots({
        kind: params.kind || "all",
        tag: params.tag,
        q: params.query,
      });
      const status = await getHistoryStatus(ctx.cwd);
      const out = { status, snapshots };
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerTool({
    name: "save_checkpoint",
    label: "Save Version Checkpoint",
    description:
      "Save a manual version checkpoint capturing manuscript files and all active plugins (notes, comments, etc.).",
    parameters: Type.Object({
      label: Type.String({ description: "Short human-readable checkpoint label" }),
      description: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const hub = getHubForPiTool(ctx.cwd);
      const out = await hub.createSnapshot({
        kind: "checkpoint",
        trigger: "pi-tool",
        label: params.label,
        description: params.description,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerTool({
    name: "tag_version",
    label: "Tag Version Milestone",
    description:
      "Create a milestone tag snapshot or attach a tag (e.g. v1.0, submission) to an existing snapshot.",
    parameters: Type.Object({
      tag: Type.String({ description: "Tag name (e.g. v1.0, advisor-review)" }),
      snapshotId: Type.Optional(
        Type.String({ description: "Optional existing snapshot ID to tag" }),
      ),
      label: Type.Optional(Type.String()),
      description: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const hub = getHubForPiTool(ctx.cwd);
      if (params.snapshotId) {
        const snapshot = await hub.tagSnapshot(params.snapshotId, params.tag, {
          label: params.label,
          description: params.description,
        });
        if (!snapshot) {
          throw new Error(`Snapshot not found: ${params.snapshotId}`);
        }
        return {
          content: [
            { type: "text", text: JSON.stringify({ snapshot }, null, 2) },
          ],
          details: { snapshot },
        };
      }
      const out = await hub.createSnapshot({
        kind: "tag",
        trigger: "pi-tool",
        label: params.label || params.tag,
        description: params.description,
        tags: [params.tag],
      });
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerTool({
    name: "diff_versions",
    label: "Compare Versions",
    description:
      "Compare a snapshot against its previous snapshot, against the current workspace ('current'), or against another snapshot ID.",
    parameters: Type.Object({
      snapshotId: Type.String(),
      compareTo: Type.Optional(
        Type.String({
          description: "'prev', 'current', or another snapshotId (default 'prev')",
        }),
      ),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const hub = getHubForPiTool(ctx.cwd);
      const diff = await hub.diffSnapshots(
        params.snapshotId,
        params.compareTo || "prev",
      );
      if (!diff) {
        throw new Error(`Snapshot not found: ${params.snapshotId}`);
      }
      return {
        content: [{ type: "text", text: JSON.stringify(diff, null, 2) }],
        details: diff,
      };
    },
  });

  pi.registerTool({
    name: "inspect_version_items",
    label: "Inspect Archived Items",
    description:
      "Inspect archived items (manuscript files, quick notes, comments/annotations, etc.) in a snapshot along with their current workspace status.",
    parameters: Type.Object({
      snapshotId: Type.String(),
      participantId: Type.Optional(
        Type.String({
          description:
            "Optional domain ID (e.g. manuscript, quick-notes, literature-annotations)",
        }),
      ),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const hub = getHubForPiTool(ctx.cwd);
      const inspected = await hub.inspectSnapshot(params.snapshotId);
      if (!inspected) {
        throw new Error(`Snapshot not found: ${params.snapshotId}`);
      }
      const participants = params.participantId
        ? {
            [params.participantId]:
              inspected.manifest.participants[params.participantId] || null,
          }
        : inspected.manifest.participants;
      const out = {
        snapshot: {
          id: inspected.manifest.id,
          kind: inspected.manifest.kind,
          label: inspected.manifest.label,
          tags: inspected.manifest.tags,
          createdAt: inspected.manifest.createdAt,
        },
        participants,
        statusesByParticipant: inspected.statusesByParticipant,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerTool({
    name: "recover_version_item",
    label: "Recover Single Item From Version",
    description:
      "Recover a single archived file, quick note (with screenshot), or comment/annotation from a past version without overwriting current manuscript work.",
    parameters: Type.Object({
      snapshotId: Type.String(),
      participantId: Type.String(),
      itemId: Type.String(),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const hub = getHubForPiTool(ctx.cwd);
      const out = await hub.recoverItem(
        params.snapshotId,
        params.participantId,
        params.itemId,
      );
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerCommand("checkpoint", {
    description: "Save a manual version checkpoint",
    async handler(args, ctx) {
      const hub = getHubForPiTool(ctx.cwd);
      await hub.createSnapshot({
        kind: "checkpoint",
        trigger: "manual-checkpoint",
        label: args.trim() || "Manual Checkpoint",
      });
    },
  });

  pi.registerCommand("tag", {
    description: "Tag the current workspace state as a milestone version",
    async handler(args, ctx) {
      const tag = args.trim() || `tag-${Date.now()}`;
      const hub = getHubForPiTool(ctx.cwd);
      await hub.createSnapshot({
        kind: "tag",
        trigger: "manual-tag",
        label: tag,
        tags: [tag],
      });
    },
  });
}

// Level 1A: Composable Version Hub ("Time Hub" — upward aggregator + downward extension hub)
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "version-hub",
    name: "Version History",
    version: "0.1.0",
    description:
      "Zero-Git timeline with auto-save, checkpoints, milestone tags, and cross-plugin archive recovery.",
    builtin: true,
  },
  enhances: [
    "tectonic-compiler",
    "quick-notes",
    "literature-hub",
  ],
  block: {
    id: "history",
    label: "History",
    icon: "history",
    description: "Timeline, checkpoints, tags & cross-plugin archive recovery",
    defaultPinned: true,
  },

  setup(api, ctx) {
    api.registerView({ dir: path.join(import.meta.dirname, "ui") });

    // Open extension points for upstream participants & Link 3+ extensions
    api.defineSlot("version.participants", {
      description:
        "Plugins participating in workspace version snapshots & recovery",
    });
    api.defineSlot("version.snapshot-actions", {
      description:
        "Contextual action buttons rendered in the Version History inspector header",
    });
    api.defineSlot("version.compare-actions", {
      description:
        "Contextual action buttons rendered in the Version History diff toolbar",
    });

    // Dogfooding: Manuscript files themselves join via the exact same participant protocol
    let settings = parseSettings(ctx.getPluginSettings());

    const resolveMainFileSetting = () => {
      const compiler = ctx.getService<{
        getSettings?: () => { mainFile?: string };
      }>("compiler.service");
      const configured = compiler?.getSettings?.()?.mainFile?.trim();
      return configured || "main.tex";
    };

    const manuscriptHandler = createManuscriptParticipant(() => ({
      archivePdfOnTag: settings.archivePdfOnTag,
      mainFile: resolveMainFileSetting(),
    }));

    api.contribute("version.participants", {
      id: "manuscript",
      priority: 10,
      data: MANUSCRIPT_PARTICIPANT_META,
    });
    api.provideService("version.participant.manuscript", manuscriptHandler);

    // Reverse-hook into existing ecosystem toolbars (non-invasive soft hooks)
    api.contribute("notes.toolbar-actions", {
      id: "notes-version-history",
      priority: 90,
      data: {
        label: "Note History",
        kind: "navigate",
        mode: "history",
        tooltip: "Browse and recover archived or deleted notes in Version History",
      },
    });

    api.contribute("team.permissions", {
      id: "version-snapshot",
      priority: 50,
      data: {
        id: "version.snapshot",
        label: "Create & tag version snapshots",
        group: "History",
        defaultRoles: ["owner", "editor"],
        routes: [
          { method: "POST", pattern: "/api/p/version-hub/snapshots" },
          { method: "POST", pattern: "/api/p/version-hub/quick-checkpoint" },
          { method: "PATCH", pattern: "/api/p/version-hub/snapshots/:id" },
          { method: "POST", pattern: "/api/p/version-hub/snapshots/:id/tag" },
          { method: "DELETE", pattern: "/api/p/version-hub/snapshots/:id/tag/:tag" },
        ],
      },
    });

    api.contribute("team.permissions", {
      id: "version-restore",
      priority: 51,
      data: {
        id: "version.restore",
        label: "Restore or prune version history",
        group: "History",
        defaultRoles: ["owner", "editor"],
        routes: [
          { method: "POST", pattern: "/api/p/version-hub/snapshots/:id/restore" },
          { method: "POST", pattern: "/api/p/version-hub/snapshots/:id/recover-item" },
          { method: "POST", pattern: "/api/p/version-hub/prune" },
        ],
      },
    });

    api.registerUI({
      settingsSchema: {
        title: "Version History Settings",
        description:
          "Zero-Git local snapshots with automatic safety points before AI rewrites, deletions, and restores.",
        fields: [
          {
            key: "autoSaveEnabled",
            label: "Enable automatic background snapshots",
            type: "boolean",
            defaultValue: true,
          },
          {
            key: "autoSaveDebounceSec",
            label: "Auto-save debounce delay",
            type: "select",
            defaultValue: "30",
            options: [
              { value: "15", label: "15 seconds" },
              { value: "30", label: "30 seconds (Recommended)" },
              { value: "60", label: "60 seconds" },
              { value: "120", label: "120 seconds" },
            ],
          },
          {
            key: "saveBeforeRewrite",
            label: "Auto-save safety snapshot before AI rewrite",
            type: "boolean",
            defaultValue: true,
          },
          {
            key: "saveOnCompileSuccess",
            label: "Auto-save snapshot on successful compilation",
            type: "boolean",
            defaultValue: true,
          },
          {
            key: "saveBeforeDelete",
            label:
              "Auto-save safety snapshot before deleting notes or resolving comments",
            type: "boolean",
            defaultValue: true,
          },
          {
            key: "archivePdfOnTag",
            label: "Archive compiled PDF when tagging a milestone",
            type: "boolean",
            defaultValue: true,
          },
        ],
        testAction: {
          label: "Save Quick Checkpoint",
          route: "/api/p/version-hub/quick-checkpoint",
        },
      },
      i18n: {
        "zh-CN": VERSION_HUB_ZH_CN,
      },
    });

    api.onSettingsChange((_patch, full) => {
      settings = parseSettings(full);
    });

    let suppressAutoSaveCount = 0;
    let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;

    const withSuppressAutoSave = async <T>(fn: () => Promise<T>): Promise<T> => {
      suppressAutoSaveCount++;
      try {
        return await fn();
      } finally {
        suppressAutoSaveCount = Math.max(0, suppressAutoSaveCount - 1);
      }
    };

    const getParticipantsFromHost = () => {
      const slotItems =
        ctx.getSlotContributions<VersionParticipantMeta>("version.participants");
      const seen = new Set<string>();
      const out: Array<{
        meta: VersionParticipantMeta;
        handler: VersionParticipantHandler | null;
      }> = [];
      for (const item of slotItems) {
        const meta = item.data;
        if (!meta?.id || seen.has(meta.id)) continue;
        seen.add(meta.id);
        const svcId =
          meta.serviceId || `version.participant.${meta.id}`;
        const handler = ctx.getService<VersionParticipantHandler>(svcId);
        out.push({ meta, handler });
      }
      return out;
    };

    const hubService = createCoreHub({
      getWorkspaceRoot: () => ctx.workspaceRoot,
      getSettings: () => settings,
      getParticipants: getParticipantsFromHost,
      runBeforeSavePipe: (payload) =>
        ctx.runPipe("version:before-save", payload),
      runAfterSavePipe: async (payload) => {
        await ctx.runPipe("version:after-save", payload);
      },
      emitSaved: async (snapshot) => {
        await ctx.emitEvent("version:saved", { snapshot });
        ctx.pushClientEvent("version:changed", { kind: "saved", snapshot });
      },
      emitRestored: async (snapshotId, domains) => {
        await ctx.emitEvent("version:restored", { snapshotId, domains });
        ctx.pushClientEvent("version:changed", {
          kind: "restored",
          snapshotId,
          domains,
        });
        if (domains.includes("manuscript")) {
          ctx.pushClientEvent("file:changed", { path: "main.tex", kind: "change" });
        }
      },
      emitRecovered: async (snapshotId, participantId, itemId) => {
        await ctx.emitEvent("version:item-recovered", {
          snapshotId,
          participantId,
          itemId,
        });
        ctx.pushClientEvent("version:changed", {
          kind: "recovered-item",
          snapshotId,
          participantId,
          itemId,
        });
        if (participantId === "manuscript") {
          ctx.pushClientEvent("file:changed", { path: itemId, kind: "change" });
        }
      },
      withSuppressAutoSave,
    });

    api.provideService("version.hub", hubService);

    const registeredRoot = ctx.workspaceRoot
      ? path.resolve(ctx.workspaceRoot)
      : "";
    if (registeredRoot) {
      activeHubByWorkspace.set(registeredRoot, hubService);
    }

    const clearDebounce = () => {
      if (autoSaveTimer) {
        clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
      }
    };

    api.onDispose(() => {
      clearDebounce();
      if (registeredRoot && activeHubByWorkspace.get(registeredRoot) === hubService) {
        activeHubByWorkspace.delete(registeredRoot);
      }
    });

    api.on("workspace:switched", () => {
      clearDebounce();
    });

    const isWritableWorkspace = () =>
      Boolean(ctx.workspaceRoot && fs.existsSync(ctx.workspaceRoot));

    // Automatic background snapshots (strictly ignored when workspace is read-only / untouched)
    api.on("file:saved", (payload) => {
      if (!settings.autoSaveEnabled || suppressAutoSaveCount > 0) return;
      if (!isWritableWorkspace()) return;
      const rel = (payload?.path || "").replace(/\\/g, "/");
      if (!rel || shouldSkipManuscriptRelPath(rel)) return;

      clearDebounce();
      const delaySec = Math.min(
        300,
        Math.max(1, Number(settings.autoSaveDebounceSec) || 30),
      );
      autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        if (!settings.autoSaveEnabled || suppressAutoSaveCount > 0) return;
        if (!isWritableWorkspace()) return;
        void hubService
          .createSnapshot({
            kind: "auto",
            trigger: "file-saved",
            label: `Auto-save (${path.basename(rel)})`,
          })
          .catch(() => {});
      }, delaySec * 1000);
    });

    api.on("compile:done", async (payload) => {
      if (!settings.saveOnCompileSuccess || suppressAutoSaveCount > 0) return;
      if (!payload?.ok || !isWritableWorkspace()) return;
      try {
        await hubService.createSnapshot({
          kind: "auto",
          trigger: "compile-success",
          label: `Compiled (${payload.engine})`,
          compiled: true,
        });
      } catch {
        // non-fatal
      }
    });

    api.pipe("rewrite:before", async (payload) => {
      if (!settings.saveBeforeRewrite || suppressAutoSaveCount > 0) {
        return payload;
      }
      if (!isWritableWorkspace()) return payload;
      try {
        await hubService.createSnapshot({
          kind: "auto",
          trigger: "before-rewrite",
          label: `Before AI Rewrite (${path.basename(payload.file || "draft")})`,
        });
      } catch {
        // non-fatal
      }
      return payload;
    });

    api.on("notes:before-delete", async () => {
      if (!settings.saveBeforeDelete || suppressAutoSaveCount > 0) return;
      if (!isWritableWorkspace()) return;
      try {
        await hubService.createSnapshot({
          kind: "auto",
          trigger: "before-delete",
          label: "Before deleting note",
        });
      } catch {
        // non-fatal
      }
    });

    api.on("reader:annotation:before-delete", async () => {
      if (!settings.saveBeforeDelete || suppressAutoSaveCount > 0) return;
      if (!isWritableWorkspace()) return;
      try {
        await hubService.createSnapshot({
          kind: "auto",
          trigger: "before-delete",
          label: "Before deleting comment",
        });
      } catch {
        // non-fatal
      }
    });

    api.pipe<{
      paperId?: string;
      annId?: string;
      patch?: { resolved?: boolean };
    }>("reader:annotation:before-update", async (payload) => {
      if (
        !settings.saveBeforeDelete ||
        suppressAutoSaveCount > 0 ||
        payload?.patch?.resolved !== true ||
        !isWritableWorkspace()
      ) {
        return payload;
      }
      try {
        await hubService.createSnapshot({
          kind: "auto",
          trigger: "before-resolve",
          label: "Before resolving comment",
        });
      } catch {
        // non-fatal
      }
      return payload;
    });

    // HTTP Routes (/api/p/version-hub/*)
    api.registerRoute("GET", "/status", async () => {
      const status = ctx.workspaceRoot
        ? await getHistoryStatus(ctx.workspaceRoot)
        : {
            initialized: false,
            totalSnapshots: 0,
            autoCount: 0,
            checkpointCount: 0,
            tagCount: 0,
            latestSnapshot: null,
          };
      return {
        hasWorkspace: Boolean(ctx.workspaceRoot),
        ...status,
        settings,
        participants: hubService.listParticipants(),
        slots: {
          snapshotActions: ctx.getSlotContributions("version.snapshot-actions"),
          compareActions: ctx.getSlotContributions("version.compare-actions"),
        },
      };
    });

    api.registerRoute("GET", "/snapshots", async (req) => {
      if (!ctx.workspaceRoot) {
        return {
          snapshots: [],
          groups: [],
          participants: hubService.listParticipants(),
          total: 0,
        };
      }
      const kind = (req.query.kind || "all") as
        | VersionSnapshotKind
        | "milestones"
        | "all";
      const snapshots = await hubService.listSnapshots({
        kind,
        tag: req.query.tag,
        q: req.query.q,
      });
      return {
        snapshots,
        groups: groupTimelineEntries(snapshots),
        participants: hubService.listParticipants(),
        total: snapshots.length,
      };
    });

    api.registerRoute("POST", "/snapshots", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as {
        kind?: VersionSnapshotKind;
        trigger?: string;
        label?: string;
        description?: string;
        tags?: string[];
        tag?: string;
        pinned?: boolean;
        force?: boolean;
      };
      const kind: VersionSnapshotKind = body.kind || "checkpoint";
      const tags = [
        ...(Array.isArray(body.tags) ? body.tags : []),
        ...(body.tag ? [body.tag] : []),
      ];
      if (kind === "tag" && tags.length === 0 && body.label?.trim()) {
        tags.push(body.label.trim());
      }
      try {
        const res = await hubService.createSnapshot({
          kind,
          trigger: body.trigger,
          label: body.label,
          description: body.description,
          tags,
          pinned: body.pinned,
          force: body.force,
        });
        return {
          status: res.skipped ? 200 : 201,
          body: { ok: true, ...res },
        };
      } catch (err) {
        return {
          status: 400,
          body: { error: err instanceof Error ? err.message : String(err) },
        };
      }
    });

    api.registerRoute("POST", "/quick-checkpoint", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as { label?: string; description?: string };
      const res = await hubService.createSnapshot({
        kind: "checkpoint",
        trigger: "manual-checkpoint",
        label: body.label?.trim() || "Checkpoint",
        description: body.description,
      });
      return {
        status: 201,
        body: {
          ok: true,
          message: `Saved checkpoint: ${res.snapshot.label}`,
          ...res,
        },
      };
    });

    api.registerRoute("GET", "/snapshots/:id", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const inspected = await hubService.inspectSnapshot(req.params.id);
      if (!inspected) {
        return { status: 404, body: { error: "Snapshot not found" } };
      }
      return {
        snapshot: inspected.manifest,
        statusesByParticipant: inspected.statusesByParticipant,
        activeParticipants: inspected.activeParticipants,
        slots: {
          snapshotActions: ctx.getSlotContributions("version.snapshot-actions"),
          compareActions: ctx.getSlotContributions("version.compare-actions"),
        },
      };
    });

    api.registerRoute("GET", "/snapshots/:id/diff", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const against = req.query.against || req.query.compareTo || "prev";
      const diff = await hubService.diffSnapshots(req.params.id, against);
      if (!diff) {
        return { status: 404, body: { error: "Snapshot not found" } };
      }
      return diff;
    });

    api.registerRoute("PATCH", "/snapshots/:id", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as {
        label?: string;
        description?: string;
        pinned?: boolean;
      };
      const updated = await updateSnapshotMeta(
        ctx.workspaceRoot,
        req.params.id,
        body,
      );
      if (!updated) return { status: 404, body: { error: "Snapshot not found" } };
      ctx.pushClientEvent("version:changed", { kind: "updated", snapshot: updated });
      return { ok: true, snapshot: updated };
    });

    api.registerRoute("POST", "/snapshots/:id/tag", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as {
        tag?: string;
        label?: string;
        description?: string;
      };
      if (!body.tag?.trim()) {
        return { status: 400, body: { error: "tag is required." } };
      }
      const updated = await hubService.tagSnapshot(
        req.params.id,
        body.tag.trim(),
        { label: body.label, description: body.description },
      );
      if (!updated) return { status: 404, body: { error: "Snapshot not found" } };
      return { ok: true, snapshot: updated };
    });

    api.registerRoute("DELETE", "/snapshots/:id/tag/:tag", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const updated = await hubService.removeTag(
        req.params.id,
        decodeURIComponent(req.params.tag),
      );
      if (!updated) return { status: 404, body: { error: "Snapshot not found" } };
      return { ok: true, snapshot: updated };
    });

    api.registerRoute("POST", "/snapshots/:id/restore", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as {
        domains?: string[];
        cleanExtra?: boolean;
        saveSafetyBackup?: boolean;
      };
      try {
        const res = await hubService.restoreSnapshot(req.params.id, body);
        return res;
      } catch (err) {
        return {
          status: 404,
          body: { error: err instanceof Error ? err.message : String(err) },
        };
      }
    });

    api.registerRoute("POST", "/snapshots/:id/recover-item", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as {
        participantId?: string;
        itemId?: string;
      };
      if (!body.participantId || !body.itemId) {
        return {
          status: 400,
          body: { error: "participantId and itemId are required." },
        };
      }
      const res = await hubService.recoverItem(
        req.params.id,
        body.participantId,
        body.itemId,
      );
      if (!res.ok) {
        return { status: 404, body: res };
      }
      return res;
    });

    api.registerRoute("GET", "/snapshots/:id/file", async (req) => {
      if (!ctx.workspaceRoot) {
        return Response.json({ error: "No workspace folder is open." }, { status: 404 });
      }
      const relPath = req.query.path;
      if (!relPath) {
        return Response.json({ error: "path query parameter is required" }, { status: 400 });
      }
      const manifest = await getSnapshot(ctx.workspaceRoot, req.params.id);
      const rec = manifest?.participants?.manuscript;
      if (!rec) {
        return Response.json({ error: "Snapshot not found" }, { status: 404 });
      }
      const asset = rec.assets.find((a) => a.key === `file:${relPath}`);
      if (!asset) {
        return Response.json({ error: "Archived file not found" }, { status: 404 });
      }
      const bytes = await readObject(ctx.workspaceRoot, asset.hash);
      if (!bytes) {
        return Response.json({ error: "Archived blob missing" }, { status: 404 });
      }
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          "Content-Type": asset.mimeType || "application/octet-stream",
          "Cache-Control": "no-store",
        },
      });
    });

    api.registerRoute("GET", "/snapshots/:id/pdf", async (req) => {
      if (!ctx.workspaceRoot) {
        return Response.json({ error: "No workspace folder is open." }, { status: 404 });
      }
      const manifest = await getSnapshot(ctx.workspaceRoot, req.params.id);
      const rec = manifest?.participants?.manuscript;
      const pdfAsset = rec?.assets.find((a) => a.key === "milestone:compiled.pdf");
      if (!pdfAsset) {
        return Response.json(
          { error: "No compiled PDF archived in this snapshot" },
          { status: 404 },
        );
      }
      const bytes = await readObject(ctx.workspaceRoot, pdfAsset.hash);
      if (!bytes) {
        return Response.json({ error: "Archived PDF blob missing" }, { status: 404 });
      }
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Cache-Control": "no-store",
        },
      });
    });

    api.registerRoute("GET", "/snapshots/:id/export.tar.gz", async (req) => {
      if (!ctx.workspaceRoot) {
        return Response.json({ error: "No workspace folder is open." }, { status: 404 });
      }
      const manifest = await getSnapshot(ctx.workspaceRoot, req.params.id);
      const rec = manifest?.participants?.manuscript;
      if (!manifest || !rec) {
        return Response.json({ error: "Snapshot manuscript not found" }, { status: 404 });
      }
      const entries: TarEntry[] = [];
      for (const asset of rec.assets) {
        if (!asset.key.startsWith("file:")) continue;
        const relPath = asset.key.slice("file:".length);
        const bytes = await readObject(ctx.workspaceRoot, asset.hash);
        if (!bytes) continue;
        entries.push({
          path: relPath,
          bytes,
          mtimeMs: Date.parse(manifest.createdAt) || Date.now(),
        });
      }
      const tarGz = buildTarGz(entries);
      const slug = (manifest.tags[0] || manifest.id).replace(/[^a-zA-Z0-9._-]+/g, "-");
      return new Response(Buffer.from(tarGz), {
        status: 200,
        headers: {
          "Content-Type": "application/gzip",
          "Content-Disposition": `attachment; filename="manuscript-${slug}.tar.gz"`,
          "Cache-Control": "no-store",
        },
      });
    });

    api.registerRoute("GET", "/objects/:hash", async (req) => {
      if (!ctx.workspaceRoot) {
        return Response.json({ error: "No workspace folder is open." }, { status: 404 });
      }
      const hash = req.params.hash;
      if (!isValidHash(hash)) {
        return Response.json({ error: "Invalid object hash" }, { status: 400 });
      }
      const bytes = await readObject(ctx.workspaceRoot, hash);
      if (!bytes) {
        return Response.json({ error: "Object not found" }, { status: 404 });
      }
      const mime = req.query.mime || "application/octet-stream";
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          "Content-Type": mime,
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      });
    });

    api.registerRoute("POST", "/prune", async () => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const out = await pruneAutoSnapshots(ctx.workspaceRoot);
      ctx.pushClientEvent("version:changed", { kind: "pruned", ...out });
      return { ok: true, ...out };
    });
  },
});
