import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

export type PaperStatus = "unread" | "reading" | "cited" | "baseline";

export type AnnotationKind = "highlight" | "region" | "paragraph" | "text" | "pin";
export type AnnotationColor = "amber" | "blue" | "green" | "rose" | "violet";
export type AnnotationTag = "comment" | "question" | "key" | "critique" | "todo";

export interface AnnotationReply {
  id: string;
  body: string;
  author?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface LibraryPaper {
  id: string;
  title: string;
  authors: string;
  year: string;
  venue?: string;
  filename?: string;
  relPath?: string;
  hasPdf: boolean;
  source?: "manuscript" | "library" | "bibtex";
  arxivId?: string;
  doi?: string;
  bibtexKey?: string;
  citationCount?: number;
  abstract?: string;
  status: PaperStatus;
  tags: string[];
  note: string;
  addedAt: string;
  highlightCount: number;
}

export interface PaperAnnotation {
  id: string;
  paperId: string;
  page: number;
  kind: AnnotationKind;
  rects: Array<{ x: number; y: number; width: number; height: number }>;
  text?: string;
  note?: string;
  color?: string;
  tag?: string;
  anchorLabel?: string;
  imageAsset?: string;
  replies?: AnnotationReply[];
  resolved?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export type CreatePaperAnnotationInput = Omit<
  PaperAnnotation,
  "id" | "paperId" | "createdAt"
> & {
  imageBase64?: string;
};

export type PaperAnnotationPatch = Partial<
  Pick<
    PaperAnnotation,
    "note" | "text" | "color" | "anchorLabel" | "resolved" | "rects"
  >
> & { tag?: string | null };

interface StoredPaperMeta {
  id: string;
  title: string;
  authors: string;
  year: string;
  venue?: string;
  filename?: string;
  arxivId?: string;
  doi?: string;
  bibtexKey?: string;
  citationCount?: number;
  abstract?: string;
  status?: PaperStatus;
  tags?: string[];
  note?: string;
  addedAt: string;
}

const INDEX_REL = ".paperpi/library-index.json";
const ANNOTATIONS_REL = ".paperpi/annotations.json";
const ANNOTATION_ASSETS_DIR_REL = ".paperpi/annotation-assets";

const ANNOTATION_ASSET_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

function decodeImageDataUrl(
  raw: string,
): { bytes: Uint8Array; ext: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/s);
  let ext = "png";
  let b64 = trimmed;
  if (match) {
    const sub = match[1].toLowerCase();
    if (sub === "jpeg" || sub === "jpg") ext = "jpg";
    else if (sub === "webp") ext = "webp";
    else ext = "png";
    b64 = match[2];
  }
  try {
    const buf = Buffer.from(b64, "base64");
    return buf.byteLength > 0 ? { bytes: new Uint8Array(buf), ext } : null;
  } catch {
    return null;
  }
}

async function readJson<T>(
  workspaceRoot: string,
  rel: string,
  fallback: T,
): Promise<T> {
  const abs = path.resolve(workspaceRoot, rel);
  if (!fs.existsSync(abs)) return fallback;
  try {
    return JSON.parse(await fsp.readFile(abs, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(
  workspaceRoot: string,
  rel: string,
  data: unknown,
): Promise<void> {
  const abs = path.resolve(workspaceRoot, rel);
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function parseBibEntries(bibContent: string): Array<{
  key: string;
  title: string;
  author: string;
  year: string;
  venue: string;
}> {
  const entries: Array<{
    key: string;
    title: string;
    author: string;
    year: string;
    venue: string;
  }> = [];

  const blockRegex = /@([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,([\s\S]*?)\n\}/g;
  let m: RegExpExecArray | null;
  while ((m = blockRegex.exec(bibContent)) !== null) {
    const key = m[2].trim();
    const body = m[3];
    const readField = (field: string) => {
      const fm = body.match(
        new RegExp(`\\b${field}\\s*=\\s*(?:\\{([\\s\\S]*?)\\}|"([^"]*)")`, "i"),
      );
      return (fm?.[1] || fm?.[2] || "").replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
    };
    entries.push({
      key,
      title: readField("title") || key,
      author: readField("author") || "Unknown",
      year: readField("year") || "",
      venue: readField("booktitle") || readField("journal") || "",
    });
  }
  return entries;
}

export async function ensureBibEntryInWorkspace(
  workspaceRoot: string,
  bibtexKey: string,
  bibtex: string,
): Promise<boolean> {
  const bibAbs = path.resolve(workspaceRoot, "references.bib");
  let existing = "";
  if (fs.existsSync(bibAbs)) {
    existing = await fsp.readFile(bibAbs, "utf8");
  }
  if (new RegExp(`@\\w+\\{\\s*${bibtexKey}\\s*,`).test(existing)) {
    return false;
  }
  const next = existing.trimEnd()
    ? `${existing.trimEnd()}\n\n${bibtex.trim()}\n`
    : `${bibtex.trim()}\n`;
  await fsp.writeFile(bibAbs, next, "utf8");
  return true;
}

export async function listLibraryPapers(
  workspaceRoot: string,
): Promise<LibraryPaper[]> {
  const libDir = path.resolve(workspaceRoot, "library");

  const stored = await readJson<Record<string, StoredPaperMeta>>(
    workspaceRoot,
    INDEX_REL,
    {},
  );
  const annotations = await readJson<PaperAnnotation[]>(
    workspaceRoot,
    ANNOTATIONS_REL,
    [],
  );

  const counts = new Map<string, number>();
  for (const ann of annotations) {
    counts.set(ann.paperId, (counts.get(ann.paperId) || 0) + 1);
  }

  // Shallow working copy so listing is 100% read-only (no mkdir / file writes on real folders)
  const working: Record<string, StoredPaperMeta & { _source?: "manuscript" | "library" | "bibtex"; _relPath?: string }> = {};
  for (const [k, v] of Object.entries(stored)) {
    working[k] = { ...v };
  }

  // 1. Discover any PDF files in library/ (only if library/ already exists)
  const pdfSet = new Set<string>();
  if (fs.existsSync(libDir)) {
    const dirEntries = await fsp.readdir(libDir, { withFileTypes: true });
    for (const e of dirEntries) {
      if (e.isFile() && /\.pdf$/i.test(e.name)) {
        pdfSet.add(e.name);
      }
    }
  }

  for (const filename of [...pdfSet].sort()) {
    const existing = Object.values(working).find((m) => m.filename === filename);
    if (!existing) {
      const id = filename
        .replace(/\.pdf$/i, "")
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-");
      working[id] = {
        id,
        title: filename.replace(/\.pdf$/i, "").replace(/[-_]+/g, " "),
        authors: "Local PDF",
        year: "",
        filename,
        status: "unread",
        tags: [],
        note: "",
        addedAt: new Date(0).toISOString(),
        _source: "library",
        _relPath: `library/${filename}`,
      };
    }
  }

  // 2. Discover root workspace manuscript PDFs (e.g. main.pdf, supp.pdf in real papers)
  const rootPdfs: string[] = [];
  if (fs.existsSync(workspaceRoot)) {
    const rootEntries = await fsp.readdir(workspaceRoot, { withFileTypes: true });
    for (const e of rootEntries) {
      if (e.isFile() && /\.pdf$/i.test(e.name)) {
        rootPdfs.push(e.name);
      }
    }
  }
  rootPdfs.sort((a, b) => {
    if (a === "main.pdf") return -1;
    if (b === "main.pdf") return 1;
    return a.localeCompare(b);
  });

  // 3. Sync entries from references.bib (or first root .bib) in memory so BibTeX references appear in Literature Hub
  let bibAbs = path.resolve(workspaceRoot, "references.bib");
  if (!fs.existsSync(bibAbs) && fs.existsSync(workspaceRoot)) {
    const firstBib = fs
      .readdirSync(workspaceRoot)
      .find((f) => /\.bib$/i.test(f));
    if (firstBib) bibAbs = path.resolve(workspaceRoot, firstBib);
  }
  if (fs.existsSync(bibAbs)) {
    const bibText = await fsp.readFile(bibAbs, "utf8");
    const bibEntries = parseBibEntries(bibText);
    for (const be of bibEntries) {
      const existing = Object.values(working).find((m) => m.bibtexKey === be.key);
      if (!existing) {
        const id = be.key.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
        if (!working[id]) {
          working[id] = {
            id,
            title: be.title,
            authors: be.author,
            year: be.year,
            venue: be.venue,
            bibtexKey: be.key,
            status: "cited",
            tags: [],
            note: "",
            addedAt: new Date(0).toISOString(),
            _source: "bibtex",
          };
        }
      }
    }
  }

  const list: LibraryPaper[] = Object.values(working).map((meta) => {
    const hasLibPdf = Boolean(meta.filename && pdfSet.has(meta.filename));
    return {
      id: meta.id,
      title: meta.title,
      authors: meta.authors,
      year: meta.year,
      venue: meta.venue,
      filename: meta.filename,
      relPath: meta._relPath || (hasLibPdf && meta.filename ? `library/${meta.filename}` : undefined),
      hasPdf: hasLibPdf,
      source: meta._source || (hasLibPdf ? "library" : "bibtex"),
      arxivId: meta.arxivId,
      doi: meta.doi,
      bibtexKey: meta.bibtexKey,
      citationCount: meta.citationCount,
      abstract: meta.abstract,
      status: meta.status || (hasLibPdf ? "unread" : "cited"),
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      note: meta.note || "",
      addedAt: meta.addedAt,
      highlightCount: counts.get(meta.id) || 0,
    };
  });

  // Add workspace root PDFs (manuscript & supplementary) cleanly at top
  for (const filename of rootPdfs) {
    const slug = filename
      .replace(/\.pdf$/i, "")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-");
    const wsId = `workspace-${slug}`;
    const niceTitle =
      filename === "main.pdf"
        ? "Main Manuscript (main.pdf)"
        : filename === "supp.pdf"
          ? "Supplementary Material (supp.pdf)"
          : filename;
    list.push({
      id: wsId,
      title: niceTitle,
      authors: "Manuscript PDF",
      year: "",
      filename,
      relPath: filename,
      hasPdf: true,
      source: "manuscript",
      status: "reading",
      tags: ["manuscript"],
      note: "",
      addedAt: new Date(0).toISOString(),
      highlightCount: counts.get(wsId) || 0,
    });
  }

  return list.sort((a, b) => {
    const rank = (p: LibraryPaper) =>
      p.source === "manuscript" ? 0 : p.hasPdf ? 1 : 2;
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    if (a.source === "manuscript" && b.source === "manuscript") {
      if (a.filename === "main.pdf") return -1;
      if (b.filename === "main.pdf") return 1;
      return (a.filename || "").localeCompare(b.filename || "");
    }
    return b.addedAt.localeCompare(a.addedAt);
  });
}

export async function upsertLibraryPaper(
  workspaceRoot: string,
  meta: StoredPaperMeta,
): Promise<LibraryPaper> {
  const stored = await readJson<Record<string, StoredPaperMeta>>(
    workspaceRoot,
    INDEX_REL,
    {},
  );
  const existing = stored[meta.id];
  stored[meta.id] = {
    ...existing,
    ...meta,
    tags: meta.tags ?? existing?.tags ?? [],
    note: meta.note ?? existing?.note ?? "",
    status: meta.status ?? existing?.status ?? "unread",
  };
  await writeJson(workspaceRoot, INDEX_REL, stored);
  const all = await listLibraryPapers(workspaceRoot);
  return all.find((p) => p.id === meta.id)!;
}

export async function updateLibraryPaper(
  workspaceRoot: string,
  id: string,
  patch: Partial<Pick<LibraryPaper, "status" | "tags" | "note" | "title">>,
): Promise<LibraryPaper | null> {
  const stored = await readJson<Record<string, StoredPaperMeta>>(
    workspaceRoot,
    INDEX_REL,
    {},
  );
  if (!stored[id]) return null;
  if (patch.status !== undefined) stored[id].status = patch.status;
  if (patch.tags !== undefined) stored[id].tags = patch.tags;
  if (patch.note !== undefined) stored[id].note = patch.note;
  if (patch.title !== undefined && patch.title.trim()) {
    stored[id].title = patch.title.trim();
  }
  await writeJson(workspaceRoot, INDEX_REL, stored);
  const all = await listLibraryPapers(workspaceRoot);
  return all.find((p) => p.id === id) || null;
}

export async function deleteLibraryPaper(
  workspaceRoot: string,
  id: string,
): Promise<boolean> {
  const stored = await readJson<Record<string, StoredPaperMeta>>(
    workspaceRoot,
    INDEX_REL,
    {},
  );
  const entry = stored[id];
  if (!entry) return false;
  if (entry.filename) {
    const pdfAbs = path.resolve(workspaceRoot, "library", entry.filename);
    if (fs.existsSync(pdfAbs)) {
      await fsp.rm(pdfAbs, { force: true });
    }
  }
  delete stored[id];
  await writeJson(workspaceRoot, INDEX_REL, stored);
  return true;
}

export async function listPaperAnnotations(
  workspaceRoot: string,
  paperId: string,
): Promise<PaperAnnotation[]> {
  const all = await readJson<PaperAnnotation[]>(workspaceRoot, ANNOTATIONS_REL, []);
  return all.filter((a) => a.paperId === paperId);
}

const VALID_ANNOTATION_KINDS = new Set<AnnotationKind>([
  "highlight",
  "region",
  "paragraph",
  "text",
  "pin",
]);

function normalizeAnnotationKind(raw: unknown): AnnotationKind {
  return typeof raw === "string" && VALID_ANNOTATION_KINDS.has(raw as AnnotationKind)
    ? (raw as AnnotationKind)
    : "highlight";
}

export async function createPaperAnnotation(
  workspaceRoot: string,
  paperId: string,
  input: CreatePaperAnnotationInput,
): Promise<PaperAnnotation> {
  const all = await readJson<PaperAnnotation[]>(workspaceRoot, ANNOTATIONS_REL, []);
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  let imageAsset =
    input.imageAsset && input.imageAsset.trim()
      ? path.basename(input.imageAsset.trim())
      : undefined;
  if (input.imageBase64) {
    const decoded = decodeImageDataUrl(input.imageBase64);
    if (decoded) {
      const assetName = `${id}.${decoded.ext}`;
      const assetDir = path.resolve(workspaceRoot, ANNOTATION_ASSETS_DIR_REL);
      await fsp.mkdir(assetDir, { recursive: true });
      await fsp.writeFile(path.join(assetDir, assetName), decoded.bytes);
      imageAsset = assetName;
    }
  }

  const ann: PaperAnnotation = {
    id,
    paperId,
    page: Number(input.page || 1),
    kind: normalizeAnnotationKind(input.kind),
    rects: Array.isArray(input.rects) ? input.rects : [],
    text: input.text,
    note: input.note,
    color: input.color || "amber",
    ...(input.tag && input.tag.trim() ? { tag: input.tag.trim() } : {}),
    ...(input.anchorLabel && input.anchorLabel.trim()
      ? { anchorLabel: input.anchorLabel.trim() }
      : {}),
    ...(imageAsset ? { imageAsset } : {}),
    replies: Array.isArray(input.replies) ? input.replies : [],
    resolved: Boolean(input.resolved),
    createdAt: now,
    updatedAt: now,
  };
  all.push(ann);
  await writeJson(workspaceRoot, ANNOTATIONS_REL, all);
  return ann;
}

export async function updatePaperAnnotation(
  workspaceRoot: string,
  paperId: string,
  annId: string,
  patch: PaperAnnotationPatch,
): Promise<PaperAnnotation | null> {
  const all = await readJson<PaperAnnotation[]>(workspaceRoot, ANNOTATIONS_REL, []);
  const idx = all.findIndex((a) => a.paperId === paperId && a.id === annId);
  if (idx === -1) return null;

  const current = all[idx];
  const next: PaperAnnotation = {
    ...current,
    updatedAt: new Date().toISOString(),
  };
  if (patch.note !== undefined) next.note = patch.note;
  if (patch.text !== undefined) next.text = patch.text;
  if (patch.color !== undefined) next.color = patch.color || "amber";
  if (patch.tag !== undefined) {
    if (patch.tag && patch.tag.trim()) next.tag = patch.tag.trim();
    else delete next.tag;
  }
  if (patch.anchorLabel !== undefined) {
    if (patch.anchorLabel && patch.anchorLabel.trim()) {
      next.anchorLabel = patch.anchorLabel.trim();
    } else {
      delete next.anchorLabel;
    }
  }
  if (patch.resolved !== undefined) next.resolved = Boolean(patch.resolved);
  if (patch.rects !== undefined && Array.isArray(patch.rects)) {
    next.rects = patch.rects;
  }

  all[idx] = next;
  await writeJson(workspaceRoot, ANNOTATIONS_REL, all);
  return next;
}

export async function addAnnotationReply(
  workspaceRoot: string,
  paperId: string,
  annId: string,
  body: string,
  author?: string,
): Promise<{ annotation: PaperAnnotation; reply: AnnotationReply } | null> {
  const trimmed = (body || "").trim();
  if (!trimmed) {
    throw new Error("Reply body is required.");
  }
  const all = await readJson<PaperAnnotation[]>(workspaceRoot, ANNOTATIONS_REL, []);
  const idx = all.findIndex((a) => a.paperId === paperId && a.id === annId);
  if (idx === -1) return null;

  const now = new Date().toISOString();
  const reply: AnnotationReply = {
    id: crypto.randomUUID(),
    body: trimmed,
    ...(author && author.trim() ? { author: author.trim() } : {}),
    createdAt: now,
  };
  const current = all[idx];
  const next: PaperAnnotation = {
    ...current,
    replies: [...(Array.isArray(current.replies) ? current.replies : []), reply],
    updatedAt: now,
  };
  all[idx] = next;
  await writeJson(workspaceRoot, ANNOTATIONS_REL, all);
  return { annotation: next, reply };
}

export async function updateAnnotationReply(
  workspaceRoot: string,
  paperId: string,
  annId: string,
  replyId: string,
  body: string,
): Promise<PaperAnnotation | null> {
  const trimmed = (body || "").trim();
  if (!trimmed) {
    throw new Error("Reply body is required.");
  }
  const all = await readJson<PaperAnnotation[]>(workspaceRoot, ANNOTATIONS_REL, []);
  const idx = all.findIndex((a) => a.paperId === paperId && a.id === annId);
  if (idx === -1) return null;

  const current = all[idx];
  const replies = Array.isArray(current.replies) ? [...current.replies] : [];
  const rIdx = replies.findIndex((r) => r.id === replyId);
  if (rIdx === -1) return null;

  const now = new Date().toISOString();
  replies[rIdx] = {
    ...replies[rIdx],
    body: trimmed,
    updatedAt: now,
  };
  const next: PaperAnnotation = {
    ...current,
    replies,
    updatedAt: now,
  };
  all[idx] = next;
  await writeJson(workspaceRoot, ANNOTATIONS_REL, all);
  return next;
}

export async function deleteAnnotationReply(
  workspaceRoot: string,
  paperId: string,
  annId: string,
  replyId: string,
): Promise<PaperAnnotation | null> {
  const all = await readJson<PaperAnnotation[]>(workspaceRoot, ANNOTATIONS_REL, []);
  const idx = all.findIndex((a) => a.paperId === paperId && a.id === annId);
  if (idx === -1) return null;

  const current = all[idx];
  const existing = Array.isArray(current.replies) ? current.replies : [];
  const filtered = existing.filter((r) => r.id !== replyId);
  if (filtered.length === existing.length) return null;

  const next: PaperAnnotation = {
    ...current,
    replies: filtered,
    updatedAt: new Date().toISOString(),
  };
  all[idx] = next;
  await writeJson(workspaceRoot, ANNOTATIONS_REL, all);
  return next;
}

export async function deletePaperAnnotation(
  workspaceRoot: string,
  paperId: string,
  annId: string,
): Promise<boolean> {
  const all = await readJson<PaperAnnotation[]>(workspaceRoot, ANNOTATIONS_REL, []);
  const target = all.find((a) => a.paperId === paperId && a.id === annId);
  if (!target) return false;
  const next = all.filter(
    (a) => !(a.paperId === paperId && a.id === annId),
  );
  await writeJson(workspaceRoot, ANNOTATIONS_REL, next);
  if (target.imageAsset) {
    const safeName = path.basename(target.imageAsset);
    const assetsRoot = path.resolve(workspaceRoot, ANNOTATION_ASSETS_DIR_REL);
    const assetAbs = path.resolve(assetsRoot, safeName);
    if (assetAbs.startsWith(assetsRoot + path.sep) && fs.existsSync(assetAbs)) {
      await fsp.rm(assetAbs, { force: true });
    }
  }
  return true;
}

export async function readAnnotationAsset(
  workspaceRoot: string,
  filename: string,
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  if (!workspaceRoot || !filename) return null;
  const safeName = path.basename(filename);
  if (!safeName || safeName !== filename || safeName.includes("..")) {
    return null;
  }
  const assetsRoot = path.resolve(workspaceRoot, ANNOTATION_ASSETS_DIR_REL);
  const abs = path.resolve(assetsRoot, safeName);
  if (!abs.startsWith(assetsRoot + path.sep) || !fs.existsSync(abs)) {
    return null;
  }
  const ext = path.extname(safeName).toLowerCase();
  const mimeType = ANNOTATION_ASSET_MIME[ext] || "image/png";
  return {
    bytes: new Uint8Array(await fsp.readFile(abs)),
    mimeType,
  };
}

export async function writeAnnotationAsset(
  workspaceRoot: string,
  filename: string,
  bytes: Uint8Array,
): Promise<void> {
  if (!workspaceRoot || !filename) {
    throw new Error("workspaceRoot and filename are required.");
  }
  const safeName = path.basename(filename);
  if (!safeName || safeName !== filename || safeName.includes("..")) {
    throw new Error(`Invalid annotation asset filename: ${filename}`);
  }
  const assetsRoot = path.resolve(workspaceRoot, ANNOTATION_ASSETS_DIR_REL);
  const abs = path.resolve(assetsRoot, safeName);
  if (!abs.startsWith(assetsRoot + path.sep)) {
    throw new Error(`Annotation asset path outside assets directory: ${filename}`);
  }
  await fsp.mkdir(assetsRoot, { recursive: true });
  await fsp.writeFile(abs, bytes);
}

export async function listAllAnnotations(
  workspaceRoot: string,
): Promise<PaperAnnotation[]> {
  if (!workspaceRoot) return [];
  return readJson<PaperAnnotation[]>(workspaceRoot, ANNOTATIONS_REL, []);
}

export async function restorePaperAnnotation(
  workspaceRoot: string,
  annotation: PaperAnnotation,
  opts?: { reopen?: boolean; originLabel?: string },
): Promise<PaperAnnotation> {
  if (!workspaceRoot) {
    throw new Error("No workspace folder is open.");
  }
  const all = await readJson<PaperAnnotation[]>(workspaceRoot, ANNOTATIONS_REL, []);
  const idx = all.findIndex((a) => a.id === annotation.id);

  let nextAnchorLabel = annotation.anchorLabel;
  if (
    opts?.originLabel &&
    annotation.paperId.startsWith("workspace-") &&
    (!nextAnchorLabel || !nextAnchorLabel.includes(opts.originLabel))
  ) {
    nextAnchorLabel = nextAnchorLabel
      ? `${nextAnchorLabel} · ${opts.originLabel}`
      : opts.originLabel;
  }

  const restored: PaperAnnotation = {
    ...annotation,
    rects: Array.isArray(annotation.rects)
      ? annotation.rects.map((r) => ({ ...r }))
      : [],
    replies: Array.isArray(annotation.replies)
      ? annotation.replies.map((r) => ({ ...r }))
      : [],
    resolved: opts?.reopen !== false ? false : Boolean(annotation.resolved),
    ...(nextAnchorLabel ? { anchorLabel: nextAnchorLabel } : {}),
    updatedAt: new Date().toISOString(),
  };

  if (idx === -1) {
    all.push(restored);
  } else {
    all[idx] = restored;
  }
  await writeJson(workspaceRoot, ANNOTATIONS_REL, all);
  return restored;
}

export async function replaceAllAnnotations(
  workspaceRoot: string,
  annotations: PaperAnnotation[],
): Promise<number> {
  if (!workspaceRoot) {
    throw new Error("No workspace folder is open.");
  }
  await writeJson(workspaceRoot, ANNOTATIONS_REL, [...annotations]);
  return annotations.length;
}
