import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type {
  VersionArchiveItem,
  VersionArchivedAsset,
  VersionAssetUpload,
  VersionParticipantCapture,
  VersionParticipantChangeSummary,
  VersionParticipantContext,
  VersionParticipantCurrentStatus,
  VersionParticipantHandler,
  VersionParticipantMeta,
} from "../../sdk/index.ts";
import { sha256Hex } from "./store.ts";

export interface ManuscriptFileEntry {
  size: number;
  isBinary: boolean;
  mimeType: string;
  mtimeMs: number;
  assetKey: string;
  hash?: string;
}

export interface ManuscriptSnapshotState {
  files: Record<string, ManuscriptFileEntry>;
  mainPdfAssetKey?: string;
}

export interface ManuscriptParticipantOptions {
  archivePdfOnTag?: boolean;
  mainFile?: string;
}

export const MANUSCRIPT_PARTICIPANT_META: VersionParticipantMeta = {
  id: "manuscript",
  label: "Manuscript Files",
  description: "LaTeX sources, BibTeX references, style files, and figures/",
  icon: "file-text",
  serviceId: "version.participant.manuscript",
  defaultRestore: true,
  supportsItemRecovery: true,
  supportsMilestoneArtifacts: true,
};

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_MILESTONE_PDF_BYTES = 50 * 1024 * 1024;

const IGNORED_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  ".paperpi",
  "library",
  "__pycache__",
]);

const LATEX_AUX_SUFFIXES = [
  ".aux",
  ".bbl",
  ".blg",
  ".brf",
  ".fdb_latexmk",
  ".fls",
  ".log",
  ".out",
  ".toc",
  ".lof",
  ".lot",
  ".synctex.gz",
  ".nav",
  ".snm",
  ".vrb",
  ".xdv",
  ".bcf",
  ".run.xml",
];

const BINARY_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".pdf",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".zip",
  ".gz",
  ".eps",
  ".ico",
]);

const MIME_MAP: Record<string, string> = {
  ".tex": "text/x-tex",
  ".bib": "text/plain",
  ".sty": "text/plain",
  ".cls": "text/plain",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".csv": "text/csv",
};

function guessMime(relPath: string, isBinary: boolean): string {
  const ext = path.extname(relPath).toLowerCase();
  if (MIME_MAP[ext]) return MIME_MAP[ext];
  return isBinary ? "application/octet-stream" : "text/plain; charset=utf-8";
}

function detectBinary(relPath: string, bytes: Uint8Array): boolean {
  const ext = path.extname(relPath).toLowerCase();
  if (BINARY_EXTS.has(ext)) return true;
  const sampleLen = Math.min(bytes.byteLength, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function shouldSkipManuscriptRelPath(relPath: string): boolean {
  const normalized = relPath.split(path.sep).join("/");
  if (!normalized || normalized.startsWith(".")) return true;
  const parts = normalized.split("/");
  if (parts.some((p) => IGNORED_DIR_NAMES.has(p) || p.startsWith("."))) {
    return true;
  }
  const lower = normalized.toLowerCase();
  if (lower === ".ds_store" || lower.endsWith("/.ds_store")) return true;
  if (LATEX_AUX_SUFFIXES.some((sfx) => lower.endsWith(sfx))) return true;
  // Skip root compiled PDFs (figures/*.pdf vector figures ARE included)
  if (!normalized.includes("/") && lower.endsWith(".pdf")) return true;
  return false;
}

export async function walkManuscriptFiles(workspaceRoot: string): Promise<string[]> {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return [];
  const rootAbs = path.resolve(workspaceRoot);
  const results: string[] = [];

  const walk = async (dirAbs: string) => {
    const entries = await fsp.readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith(".") || IGNORED_DIR_NAMES.has(entry.name)) {
        continue;
      }
      const abs = path.join(dirAbs, entry.name);
      const rel = path.relative(rootAbs, abs).split(path.sep).join("/");
      if (entry.isDirectory()) {
        await walk(abs);
      } else if (entry.isFile() && !shouldSkipManuscriptRelPath(rel)) {
        results.push(rel);
      }
    }
  };

  await walk(rootAbs);
  return results.sort();
}

function resolveInsideWorkspace(workspaceRoot: string, relPath: string): string {
  const cleanRel = relPath.replace(/^\/+/, "");
  const rootAbs = path.resolve(workspaceRoot);
  const abs = path.resolve(rootAbs, cleanRel);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) {
    throw new Error(`Access outside workspace denied: ${relPath}`);
  }
  return abs;
}

async function findCompiledPdfForMilestone(
  workspaceRoot: string,
  mainFile?: string,
): Promise<Uint8Array | null> {
  const mainName = (mainFile || "main.tex").trim().replace(/^\/+/, "");
  const baseName = path.basename(mainName, path.extname(mainName)) || "main";
  const candidates = [
    `.paperpi/build/${baseName}.pdf`,
    ".paperpi/build/main.pdf",
    `${baseName}.pdf`,
    "main.pdf",
  ];
  const seen = new Set<string>();
  const tryReadPdf = async (rel: string): Promise<Uint8Array | null> => {
    try {
      const abs = resolveInsideWorkspace(workspaceRoot, rel);
      if (!fs.existsSync(abs)) return null;
      const st = await fsp.stat(abs);
      if (!st.isFile() || st.size <= 0 || st.size > MAX_MILESTONE_PDF_BYTES) {
        return null;
      }
      const bytes = new Uint8Array(await fsp.readFile(abs));
      if (
        bytes.byteLength >= 5 &&
        Buffer.from(bytes.subarray(0, 5)).toString("utf8") === "%PDF-"
      ) {
        return bytes;
      }
    } catch {
      // ignore
    }
    return null;
  };

  for (const rel of candidates) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    const pdf = await tryReadPdf(rel);
    if (pdf) return pdf;
  }

  // Fallback: pick first compiled PDF inside .paperpi/build/ for non-main.tex entrypoints
  const buildDirAbs = path.resolve(workspaceRoot, ".paperpi/build");
  if (fs.existsSync(buildDirAbs)) {
    const entries = await fsp.readdir(buildDirAbs, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isFile() && /\.pdf$/i.test(e.name)) {
        const pdf = await tryReadPdf(`.paperpi/build/${e.name}`);
        if (pdf) return pdf;
      }
    }
  }
  return null;
}

export async function restoreManuscriptFiles(
  workspaceRoot: string,
  state: ManuscriptSnapshotState,
  assets: VersionArchivedAsset[],
  readArchivedAsset: (hash: string) => Promise<Uint8Array | null>,
  opts?: { cleanExtra?: boolean },
): Promise<{ ok: boolean; restoredCount: number; removedExtraCount: number; message: string }> {
  const assetByKey = new Map(assets.map((a) => [a.key, a]));
  const files = state?.files || {};
  let restoredCount = 0;

  for (const [relPath, entry] of Object.entries(files)) {
    if (shouldSkipManuscriptRelPath(relPath)) continue;
    const asset = assetByKey.get(entry.assetKey || `file:${relPath}`);
    if (!asset) continue;
    const bytes = await readArchivedAsset(asset.hash);
    if (!bytes) continue;
    const abs = resolveInsideWorkspace(workspaceRoot, relPath);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, bytes);
    restoredCount++;
  }

  let removedExtraCount = 0;
  if (opts?.cleanExtra) {
    const liveFiles = await walkManuscriptFiles(workspaceRoot);
    for (const rel of liveFiles) {
      if (!Object.prototype.hasOwnProperty.call(files, rel)) {
        const abs = resolveInsideWorkspace(workspaceRoot, rel);
        await fsp.rm(abs, { force: true });
        removedExtraCount++;
      }
    }
  }

  return {
    ok: true,
    restoredCount,
    removedExtraCount,
    message: `Restored ${restoredCount} manuscript file(s)`,
  };
}

export function createManuscriptParticipant(
  getOptions?: () => ManuscriptParticipantOptions,
): VersionParticipantHandler {
  return {
    async capture(ctx: VersionParticipantContext): Promise<VersionParticipantCapture | null> {
      if (!ctx.workspaceRoot || !fs.existsSync(ctx.workspaceRoot)) return null;
      const relFiles = await walkManuscriptFiles(ctx.workspaceRoot);
      const files: Record<string, ManuscriptFileEntry> = {};
      const assets: VersionAssetUpload[] = [];
      const items: VersionArchiveItem[] = [];
      let totalBytes = 0;

      for (const rel of relFiles) {
        const abs = resolveInsideWorkspace(ctx.workspaceRoot, rel);
        let st: fs.Stats;
        try {
          st = await fsp.stat(abs);
        } catch {
          continue;
        }
        if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
        const bytes = new Uint8Array(await fsp.readFile(abs));
        const isBinary = detectBinary(rel, bytes);
        const mimeType = guessMime(rel, isBinary);
        const assetKey = `file:${rel}`;
        const hash = sha256Hex(bytes);

        files[rel] = {
          size: bytes.byteLength,
          isBinary,
          mimeType,
          mtimeMs: st.mtimeMs,
          assetKey,
          hash,
        };
        assets.push({ key: assetKey, mimeType, bytes });
        items.push({
          id: rel,
          title: rel,
          subtitle: `${formatBytes(bytes.byteLength)} · ${isBinary ? "binary" : "text"}`,
          assetKey,
          meta: {
            size: bytes.byteLength,
            isBinary,
            mimeType,
            hash,
          },
          timestamp: new Date(st.mtimeMs).toISOString(),
        });
        totalBytes += bytes.byteLength;
      }

      const opts = getOptions?.() || {};
      let mainPdfAssetKey: string | undefined;
      if (ctx.kind === "tag" && opts.archivePdfOnTag !== false) {
        const pdfBytes = await findCompiledPdfForMilestone(
          ctx.workspaceRoot,
          opts.mainFile,
        );
        if (pdfBytes) {
          mainPdfAssetKey = "milestone:compiled.pdf";
          assets.push({
            key: mainPdfAssetKey,
            mimeType: "application/pdf",
            bytes: pdfBytes,
          });
        }
      }

      const state: ManuscriptSnapshotState = {
        files,
        ...(mainPdfAssetKey ? { mainPdfAssetKey } : {}),
      };

      return {
        state,
        items,
        assets,
        stats: {
          fileCount: items.length,
          totalBytes,
          hasMilestonePdf: mainPdfAssetKey ? 1 : 0,
        },
      };
    },

    summarizeDiff(
      prevState: unknown | null,
      nextState: unknown | null,
    ): VersionParticipantChangeSummary {
      const prevFiles = (prevState as ManuscriptSnapshotState | null)?.files || {};
      const nextFiles = (nextState as ManuscriptSnapshotState | null)?.files || {};

      let added = 0;
      let removed = 0;
      let modified = 0;
      const details: NonNullable<VersionParticipantChangeSummary["details"]> = [];

      for (const [rel, nextEntry] of Object.entries(nextFiles)) {
        const prevEntry = prevFiles[rel];
        if (!prevEntry) {
          added++;
          details.push({ itemId: rel, title: rel, change: "added" });
        } else {
          const same =
            prevEntry.hash && nextEntry.hash
              ? prevEntry.hash === nextEntry.hash
              : prevEntry.size === nextEntry.size &&
                prevEntry.mtimeMs === nextEntry.mtimeMs;
          if (!same) {
            modified++;
            details.push({ itemId: rel, title: rel, change: "modified" });
          }
        }
      }

      for (const rel of Object.keys(prevFiles)) {
        if (!nextFiles[rel]) {
          removed++;
          details.push({ itemId: rel, title: rel, change: "removed" });
        }
      }

      const changed = added > 0 || removed > 0 || modified > 0;
      const parts: string[] = [];
      if (added > 0) parts.push(`${added} added`);
      if (removed > 0) parts.push(`${removed} removed`);
      if (modified > 0) parts.push(`${modified} modified`);

      return {
        changed,
        headline: parts.length > 0 ? parts.join(", ") : "No changes",
        added,
        removed,
        modified,
        details,
      };
    },

    async compareWithCurrent(
      archivedItems: VersionArchiveItem[],
      ctx: VersionParticipantContext,
    ): Promise<Record<string, VersionParticipantCurrentStatus>> {
      const statusMap: Record<string, VersionParticipantCurrentStatus> = {};
      if (!ctx.workspaceRoot) return statusMap;

      for (const item of archivedItems) {
        const rel = item.id;
        try {
          const abs = resolveInsideWorkspace(ctx.workspaceRoot, rel);
          if (!fs.existsSync(abs)) {
            statusMap[rel] = { currentStatus: "deleted", label: "Deleted in current" };
            continue;
          }
          const bytes = new Uint8Array(await fsp.readFile(abs));
          const liveHash = sha256Hex(bytes);
          const archivedHash =
            typeof item.meta?.hash === "string" ? item.meta.hash : "";
          if (archivedHash && liveHash !== archivedHash) {
            statusMap[rel] = { currentStatus: "modified", label: "Modified in current" };
          } else {
            statusMap[rel] = { currentStatus: "present", label: "Unchanged" };
          }
        } catch {
          statusMap[rel] = { currentStatus: "deleted", label: "Deleted in current" };
        }
      }
      return statusMap;
    },

    async restoreAll(
      archivedState: unknown,
      archivedAssets: VersionArchivedAsset[],
      ctx: VersionParticipantContext,
    ): Promise<{ ok: boolean; restoredCount?: number; message?: string }> {
      const state = (archivedState || { files: {} }) as ManuscriptSnapshotState;
      const res = await restoreManuscriptFiles(
        ctx.workspaceRoot,
        state,
        archivedAssets,
        ctx.readArchivedAsset,
        { cleanExtra: false },
      );
      return {
        ok: res.ok,
        restoredCount: res.restoredCount,
        message: res.message,
      };
    },

    async recoverItem(
      itemId: string,
      archivedState: unknown,
      archivedAssets: VersionArchivedAsset[],
      ctx: VersionParticipantContext,
    ): Promise<{ ok: boolean; message?: string; recoveredId?: string }> {
      if (shouldSkipManuscriptRelPath(itemId)) {
        return { ok: false, message: `Refused to recover ignored path: ${itemId}` };
      }
      const state = (archivedState || { files: {} }) as ManuscriptSnapshotState;
      const entry = state.files?.[itemId];
      const expectedKey = entry?.assetKey || `file:${itemId}`;
      const asset = archivedAssets.find((a) => a.key === expectedKey);
      if (!asset) {
        return { ok: false, message: `Archived file not found: ${itemId}` };
      }
      const bytes = await ctx.readArchivedAsset(asset.hash);
      if (!bytes) {
        return { ok: false, message: `Missing archived blob for ${itemId}` };
      }
      const abs = resolveInsideWorkspace(ctx.workspaceRoot, itemId);
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, bytes);
      return {
        ok: true,
        message: `Recovered file ${itemId}`,
        recoveredId: itemId,
      };
    },
  };
}
