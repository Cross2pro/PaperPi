import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export interface QuickNoteSource {
  kind: "standalone" | "pdf-region" | "pdf-highlight";
  paperId?: string;
  paperTitle?: string;
  bibtexKey?: string;
  page?: number;
  rect?: { x: number; y: number; width: number; height: number };
  annotationId?: string;
  imageAsset?: string;
}

export interface QuickNote {
  id: string;
  content: string;
  tags: string[];
  source: QuickNoteSource;
  meta?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface CreateQuickNoteInput {
  content: string;
  tags?: string[];
  source?: QuickNoteSource;
  imageBase64?: string;
  meta?: Record<string, unknown>;
}

const NOTES_DIR_REL = ".paperpi/notes";
const NOTES_FILE_REL = ".paperpi/notes/notes.json";
const ASSETS_DIR_REL = ".paperpi/notes/assets";

async function readNotesFile(workspaceRoot: string): Promise<QuickNote[]> {
  const abs = path.resolve(workspaceRoot, NOTES_FILE_REL);
  if (!fs.existsSync(abs)) return [];
  try {
    const parsed = JSON.parse(await fsp.readFile(abs, "utf8"));
    return Array.isArray(parsed) ? (parsed as QuickNote[]) : [];
  } catch {
    return [];
  }
}

async function writeNotesFile(
  workspaceRoot: string,
  notes: QuickNote[],
): Promise<void> {
  const abs = path.resolve(workspaceRoot, NOTES_FILE_REL);
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, JSON.stringify(notes, null, 2) + "\n", "utf8");
}

export function normalizeNoteTags(
  explicitTags: string[] | undefined,
  content: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const clean = raw.trim().replace(/^#+/, "");
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  if (Array.isArray(explicitTags)) {
    for (const t of explicitTags) {
      if (typeof t === "string") add(t);
    }
  }

  const hashRegex = /(?:^|\s)#([a-zA-Z0-9_\-:\u4e00-\u9fa5]+)/g;
  let match: RegExpExecArray | null;
  while ((match = hashRegex.exec(content)) !== null) {
    add(match[1]);
  }
  return out;
}

function decodeBase64Png(raw: string): Uint8Array | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const commaIdx = trimmed.indexOf(",");
  const b64 =
    trimmed.startsWith("data:") && commaIdx !== -1
      ? trimmed.slice(commaIdx + 1)
      : trimmed;
  try {
    const buf = Buffer.from(b64, "base64");
    return buf.byteLength > 0 ? new Uint8Array(buf) : null;
  } catch {
    return null;
  }
}

export async function listQuickNotes(
  workspaceRoot: string,
  filter?: { paperId?: string; tag?: string; q?: string },
): Promise<QuickNote[]> {
  if (!workspaceRoot) return [];
  let notes = await readNotesFile(workspaceRoot);

  if (filter?.paperId?.trim()) {
    const targetPaper = filter.paperId.trim();
    notes = notes.filter((n) => n.source?.paperId === targetPaper);
  }
  if (filter?.tag?.trim()) {
    const targetTag = filter.tag.trim().toLowerCase();
    notes = notes.filter((n) =>
      (n.tags || []).some((t) => t.toLowerCase() === targetTag),
    );
  }
  if (filter?.q?.trim()) {
    const q = filter.q.trim().toLowerCase();
    notes = notes.filter(
      (n) =>
        n.content.toLowerCase().includes(q) ||
        (n.source?.paperTitle || "").toLowerCase().includes(q) ||
        (n.tags || []).some((t) => t.toLowerCase().includes(q)),
    );
  }

  return [...notes].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createQuickNote(
  workspaceRoot: string,
  input: CreateQuickNoteInput,
): Promise<QuickNote> {
  if (!workspaceRoot) {
    throw new Error("No workspace folder is open.");
  }
  const content = (input.content || "").trim();
  if (!content) {
    throw new Error("Note content is required.");
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const source: QuickNoteSource = input.source
    ? { ...input.source }
    : { kind: "standalone" };

  if (input.imageBase64) {
    const bytes = decodeBase64Png(input.imageBase64);
    if (bytes) {
      const assetName = `${id}.png`;
      const assetDir = path.resolve(workspaceRoot, ASSETS_DIR_REL);
      await fsp.mkdir(assetDir, { recursive: true });
      await fsp.writeFile(path.join(assetDir, assetName), bytes);
      source.imageAsset = assetName;
    }
  }

  const note: QuickNote = {
    id,
    content,
    tags: normalizeNoteTags(input.tags, content),
    source,
    ...(input.meta && Object.keys(input.meta).length > 0
      ? { meta: { ...input.meta } }
      : {}),
    createdAt: now,
    updatedAt: now,
  };

  const all = await readNotesFile(workspaceRoot);
  all.push(note);
  await writeNotesFile(workspaceRoot, all);
  return note;
}

export async function updateQuickNote(
  workspaceRoot: string,
  id: string,
  patch: {
    content?: string;
    tags?: string[];
    meta?: Record<string, unknown>;
  },
): Promise<QuickNote | null> {
  if (!workspaceRoot) return null;
  const all = await readNotesFile(workspaceRoot);
  const idx = all.findIndex((n) => n.id === id);
  if (idx === -1) return null;

  const current = all[idx];
  const nextContent =
    typeof patch.content === "string" && patch.content.trim()
      ? patch.content.trim()
      : current.content;
  const nextTags =
    patch.tags !== undefined
      ? normalizeNoteTags(patch.tags, nextContent)
      : normalizeNoteTags(current.tags, nextContent);
  const nextMeta =
    patch.meta !== undefined
      ? { ...(current.meta || {}), ...patch.meta }
      : current.meta;

  const updated: QuickNote = {
    ...current,
    content: nextContent,
    tags: nextTags,
    ...(nextMeta && Object.keys(nextMeta).length > 0 ? { meta: nextMeta } : {}),
    updatedAt: new Date().toISOString(),
  };

  all[idx] = updated;
  await writeNotesFile(workspaceRoot, all);
  return updated;
}

export async function deleteQuickNote(
  workspaceRoot: string,
  id: string,
): Promise<boolean> {
  if (!workspaceRoot) return false;
  const all = await readNotesFile(workspaceRoot);
  const target = all.find((n) => n.id === id);
  if (!target) return false;

  const next = all.filter((n) => n.id !== id);
  await writeNotesFile(workspaceRoot, next);

  if (target.source?.imageAsset) {
    const safeName = path.basename(target.source.imageAsset);
    const assetAbs = path.resolve(workspaceRoot, ASSETS_DIR_REL, safeName);
    if (fs.existsSync(assetAbs)) {
      await fsp.rm(assetAbs, { force: true });
    }
  }
  return true;
}

export async function readNoteAsset(
  workspaceRoot: string,
  filename: string,
): Promise<Uint8Array | null> {
  if (!workspaceRoot || !filename) return null;
  const safeName = path.basename(filename);
  if (!safeName || safeName !== filename || safeName.includes("..")) {
    return null;
  }
  const assetsRoot = path.resolve(workspaceRoot, ASSETS_DIR_REL);
  const abs = path.resolve(assetsRoot, safeName);
  if (!abs.startsWith(assetsRoot + path.sep) || !fs.existsSync(abs)) {
    return null;
  }
  return new Uint8Array(await fsp.readFile(abs));
}

export async function restoreQuickNote(
  workspaceRoot: string,
  note: QuickNote,
  imageBytes?: Uint8Array | null,
): Promise<QuickNote> {
  if (!workspaceRoot) {
    throw new Error("No workspace folder is open.");
  }
  const nextSource: QuickNoteSource = note.source
    ? { ...note.source }
    : { kind: "standalone" };

  if (imageBytes && imageBytes.byteLength > 0) {
    const safeName = path.basename(nextSource.imageAsset || `${note.id}.png`);
    const assetDir = path.resolve(workspaceRoot, ASSETS_DIR_REL);
    await fsp.mkdir(assetDir, { recursive: true });
    await fsp.writeFile(path.join(assetDir, safeName), imageBytes);
    nextSource.imageAsset = safeName;
  }

  const now = new Date().toISOString();
  const restored: QuickNote = {
    ...note,
    tags: normalizeNoteTags(note.tags, note.content),
    source: nextSource,
    updatedAt: now,
  };

  const all = await readNotesFile(workspaceRoot);
  const idx = all.findIndex((n) => n.id === restored.id);
  if (idx === -1) {
    all.push(restored);
  } else {
    all[idx] = restored;
  }
  await writeNotesFile(workspaceRoot, all);
  return restored;
}

export async function replaceAllQuickNotes(
  workspaceRoot: string,
  notes: QuickNote[],
  assetMap: Map<string, Uint8Array>,
): Promise<number> {
  if (!workspaceRoot) {
    throw new Error("No workspace folder is open.");
  }
  if (assetMap.size > 0) {
    const assetDir = path.resolve(workspaceRoot, ASSETS_DIR_REL);
    await fsp.mkdir(assetDir, { recursive: true });
    for (const [key, bytes] of assetMap.entries()) {
      if (!bytes || bytes.byteLength === 0) continue;
      const safeName = path.basename(key);
      if (!safeName || safeName.includes("..")) continue;
      await fsp.writeFile(path.join(assetDir, safeName), bytes);
    }
  }
  await writeNotesFile(workspaceRoot, [...notes]);
  return notes.length;
}

export const QUICK_NOTES_STORAGE_REL = NOTES_DIR_REL;
