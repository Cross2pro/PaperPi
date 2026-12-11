import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { definePaperPiSurface } from "../../sdk/index.ts";
import { QUICK_NOTES_ZH_CN } from "./i18n.ts";
import {
  createQuickNote,
  deleteQuickNote,
  listQuickNotes,
  readNoteAsset,
  updateQuickNote,
  type CreateQuickNoteInput,
  type QuickNote,
  type QuickNoteSource,
} from "./store.ts";

interface ReaderLibraryService {
  getPaper?(paperId: string): Promise<{
    id: string;
    title: string;
    bibtexKey?: string;
  } | null>;
}

// Level 0: Standard Pi Extension (works standalone in `pi` CLI)
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "list_quick_notes",
    label: "List Quick Notes",
    description:
      "List independent quick notes stored in .paperpi/notes/ with optional paperId, tag, or search query filter.",
    parameters: Type.Object({
      paperId: Type.Optional(Type.String()),
      tag: Type.Optional(Type.String()),
      query: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const notes = await listQuickNotes(ctx.cwd, {
        paperId: params.paperId,
        tag: params.tag,
        q: params.query,
      });
      return {
        content: [{ type: "text", text: JSON.stringify({ notes }, null, 2) }],
        details: { notes },
      };
    },
  });

  pi.registerTool({
    name: "create_quick_note",
    label: "Create Quick Note",
    description:
      "Create an independent quick note in .paperpi/notes/ (optionally linked to a paperId and page).",
    parameters: Type.Object({
      content: Type.String({ description: "Note markdown/text content" }),
      tags: Type.Optional(Type.Array(Type.String())),
      paperId: Type.Optional(Type.String()),
      paperTitle: Type.Optional(Type.String()),
      page: Type.Optional(Type.Number()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const source: QuickNoteSource = params.paperId
        ? {
            kind: params.page ? "pdf-region" : "standalone",
            paperId: params.paperId,
            paperTitle: params.paperTitle,
            page: params.page,
          }
        : { kind: "standalone" };
      const note = await createQuickNote(ctx.cwd, {
        content: params.content,
        tags: params.tags,
        source,
      });
      return {
        content: [{ type: "text", text: JSON.stringify({ note }, null, 2) }],
        details: { note },
      };
    },
  });

  pi.registerTool({
    name: "search_quick_notes",
    label: "Search Quick Notes",
    description: "Search quick notes by content, tags, or linked paper title.",
    parameters: Type.Object({
      query: Type.String(),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const notes = await listQuickNotes(ctx.cwd, { q: params.query });
      return {
        content: [{ type: "text", text: JSON.stringify({ notes }, null, 2) }],
        details: { notes },
      };
    },
  });

  pi.registerCommand("note", {
    description: "Create a quick note or list recent workspace notes",
    async handler(args, ctx) {
      const trimmed = args.trim();
      if (trimmed) {
        await createQuickNote(ctx.cwd, {
          content: trimmed,
          source: { kind: "standalone" },
        });
      } else {
        await listQuickNotes(ctx.cwd);
      }
    },
  });
}

// Level 1A: Composable Middle Link ("enhances: literature-hub", data-independent + open slots/pipes/services)
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "quick-notes",
    name: "Quick Notes",
    version: "0.1.0",
    description:
      "Independent quick notes that hook into Literature Hub reader slots and expose open card/toolbar slots, pipes, and services for downstream plugins.",
    builtin: true,
  },
  enhances: ["literature-hub", "synctex-bridge"],
  block: {
    id: "notes",
    label: "Notes",
    icon: "sticky-note",
    description: "Standalone & PDF-linked quick notes with open extension slots",
    defaultPinned: true,
  },

  setup(api, ctx) {
    api.registerView({ dir: path.join(import.meta.dirname, "ui") });
    api.contribute("preview.element-actions", {
      id: "save-element-quick-note",
      priority: 50,
      data: {
        id: "save-element-quick-note",
        label: "Save quick note",
        group: "primary",
        elementKinds: "*",
        kind: "route",
        route: "/api/p/quick-notes/capture",
        inputPlaceholder: "Add a quick note (optional)...",
        tooltip: "Capture this PDF element snapshot and source location into Quick Notes",
      },
    });

    api.registerUI({
      i18n: {
        "zh-CN": QUICK_NOTES_ZH_CN,
      },
    });

    // 1. Hook into upstream Reader slots (gracefully dormant when Reader is not open or disabled)
    api.contribute("reader.selection-actions", {
      id: "quick-note-capture",
      priority: 50,
      data: {
        id: "quick-note-capture",
        label: "Quick Note",
        kind: "route",
        route: "/api/p/quick-notes/capture",
        inputPlaceholder: "Jot a quick note for this selection…",
        tooltip: "Save this PDF region as an independent Quick Note",
      },
    });

    api.contribute("reader.annotation-actions", {
      id: "annotation-to-note",
      priority: 50,
      data: {
        id: "annotation-to-note",
        label: "+ Note",
        kind: "route",
        route: "/api/p/quick-notes/from-annotation",
        tooltip: "Copy highlight into Quick Notes",
      },
    });

    api.contribute("reader.side-panels", {
      id: "quick-notes-panel",
      priority: 50,
      data: {
        id: "quick-notes-panel",
        label: "Quick Notes",
        icon: "sticky-note",
        viewRoute: "/api/p/quick-notes/ui/index.html?embedded=reader",
        description: "Quick notes linked to the current paper",
      },
    });

    // 2. Open our own extension points, pipes, and service for Link 3+ plugins
    api.defineSlot("notes.card-actions", {
      description: "Contextual action buttons rendered on each Quick Note card",
    });
    api.defineSlot("notes.toolbar-actions", {
      description: "Extra action buttons rendered in the Quick Notes toolbar",
    });

    const saveNoteWithPipe = async (
      input: CreateQuickNoteInput,
    ): Promise<QuickNote> => {
      if (!ctx.workspaceRoot) {
        throw new Error("No workspace folder is open.");
      }

      const source: QuickNoteSource = input.source
        ? { ...input.source }
        : { kind: "standalone" };

      if (source.paperId && (!source.paperTitle || !source.bibtexKey)) {
        const readerSvc = ctx.getService<ReaderLibraryService>("reader.library");
        if (readerSvc?.getPaper) {
          try {
            const paper = await readerSvc.getPaper(source.paperId);
            if (paper) {
              if (!source.paperTitle) source.paperTitle = paper.title;
              if (!source.bibtexKey && paper.bibtexKey) {
                source.bibtexKey = paper.bibtexKey;
              }
            }
          } catch {
            // soft enrichment fallback
          }
        }
      }

      const draft: CreateQuickNoteInput = {
        content: input.content,
        tags: [...(input.tags || [])],
        source,
        imageBase64: input.imageBase64,
        meta: input.meta ? { ...input.meta } : undefined,
      };

      const piped = await ctx.runPipe<{ draft: CreateQuickNoteInput }>(
        "notes:before-save",
        { draft },
      );

      const note = await createQuickNote(ctx.workspaceRoot, piped.draft);
      await ctx.emitEvent("notes:created", { note });
      ctx.pushClientEvent("notes:changed", { kind: "created", note });
      return note;
    };

    const updateNoteWithEvents = async (
      id: string,
      patch: {
        content?: string;
        tags?: string[];
        meta?: Record<string, unknown>;
      },
    ): Promise<QuickNote | null> => {
      if (!ctx.workspaceRoot) return null;
      const updated = await updateQuickNote(ctx.workspaceRoot, id, patch);
      if (updated) {
        await ctx.emitEvent("notes:updated", { note: updated });
        ctx.pushClientEvent("notes:changed", { kind: "updated", note: updated });
      }
      return updated;
    };

    const deleteNoteWithEvents = async (id: string): Promise<boolean> => {
      if (!ctx.workspaceRoot) return false;
      const ok = await deleteQuickNote(ctx.workspaceRoot, id);
      if (ok) {
        await ctx.emitEvent("notes:deleted", { noteId: id });
        ctx.pushClientEvent("notes:changed", { kind: "deleted", noteId: id });
      }
      return ok;
    };

    api.provideService("notes.store", {
      listNotes: (filter?: { paperId?: string; tag?: string; q?: string }) =>
        ctx.workspaceRoot ? listQuickNotes(ctx.workspaceRoot, filter) : [],
      createNote: saveNoteWithPipe,
      updateNote: updateNoteWithEvents,
      deleteNote: deleteNoteWithEvents,
    });

    // 3. HTTP Routes (/api/p/quick-notes/*)
    api.registerRoute("GET", "/status", async () => {
      const notes = ctx.workspaceRoot
        ? await listQuickNotes(ctx.workspaceRoot)
        : [];
      return {
        hasWorkspace: Boolean(ctx.workspaceRoot),
        readerLinked: ctx.hasService("reader.library"),
        noteCount: notes.length,
        slots: {
          cardActions: ctx.getSlotContributions("notes.card-actions"),
          toolbarActions: ctx.getSlotContributions("notes.toolbar-actions"),
        },
      };
    });

    api.registerRoute("GET", "/notes", async (req) => ({
      notes: ctx.workspaceRoot
        ? await listQuickNotes(ctx.workspaceRoot, {
            paperId: req.query.paperId,
            tag: req.query.tag,
            q: req.query.q,
          })
        : [],
      readerLinked: ctx.hasService("reader.library"),
    }));

    api.registerRoute("POST", "/notes", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as {
        content?: string;
        tags?: string[];
        source?: QuickNoteSource;
        paperId?: string;
        paperTitle?: string;
        bibtexKey?: string;
        page?: number;
        meta?: Record<string, unknown>;
      };
      if (!body.content?.trim()) {
        return { status: 400, body: { error: "content is required." } };
      }
      const source: QuickNoteSource =
        body.source ||
        (body.paperId
          ? {
              kind: body.page ? "pdf-region" : "standalone",
              paperId: body.paperId,
              paperTitle: body.paperTitle,
              bibtexKey: body.bibtexKey,
              page: body.page,
            }
          : { kind: "standalone" });

      const note = await saveNoteWithPipe({
        content: body.content,
        tags: body.tags,
        source,
        meta: body.meta,
      });
      return { status: 201, body: { ok: true, note } };
    });

    api.registerRoute("POST", "/capture", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as {
        paperId?: string | null;
        paperTitle?: string;
        bibtexKey?: string;
        page?: number;
        rect?: { x: number; y: number; width: number; height: number };
        imageBase64?: string;
        label?: string;
        content?: string;
        tags?: string[];
        file?: string;
        startLine?: number;
        endLine?: number;
        elementKind?: string;
        latexSource?: string;
      };
      const loc = body.file
        ? ` (${body.file}${body.startLine ? `:${body.startLine}${body.endLine && body.endLine !== body.startLine ? `-${body.endLine}` : ""}` : ""})`
        : "";
      const baseText =
        body.content?.trim() ||
        body.label?.trim() ||
        (body.page ? `Region note on p.${body.page}` : "PDF region note");
      const withHeader =
        body.content?.trim() && body.label?.trim()
          ? `${body.content.trim()}\n\n— ${body.label.trim()}${loc}`
          : `${baseText}${loc}`;
      const latexPreview = body.latexSource?.trim()
        ? body.latexSource.trim().slice(0, 800)
        : "";
      const noteText = latexPreview
        ? `${withHeader}\n\n\`\`\`tex\n${latexPreview}\n\`\`\``
        : withHeader;
      const derivedTags =
        body.tags && body.tags.length > 0
          ? body.tags
          : body.elementKind
            ? ["write-preview", body.elementKind]
            : undefined;

      const note = await saveNoteWithPipe({
        content: noteText,
        tags: derivedTags,
        source: {
          kind: "pdf-region",
          paperId: body.paperId || undefined,
          paperTitle:
            body.paperTitle ||
            (body.file
              ? `${body.file}${body.startLine ? `:${body.startLine}` : ""}`
              : undefined),
          bibtexKey: body.bibtexKey || undefined,
          page: body.page,
          rect: body.rect,
        },
        imageBase64: body.imageBase64,
      });
      return { status: 201, body: { ok: true, note } };
    });

    api.registerRoute("POST", "/from-annotation", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as {
        paperId?: string | null;
        paperTitle?: string;
        bibtexKey?: string;
        annotation?: {
          id?: string;
          page?: number;
          note?: string;
          text?: string;
          rects?: Array<{ x: number; y: number; width: number; height: number }>;
          replies?: Array<{ body?: string }>;
        };
      };
      const ann = body.annotation;
      if (!ann) {
        return { status: 400, body: { error: "annotation payload is required." } };
      }
      const trimmedNote = ann.note?.trim() || "";
      const trimmedText = ann.text?.trim() || "";
      const replyLines = (ann.replies || [])
        .map((r) => (r.body || "").trim())
        .filter(Boolean)
        .map((r) => `- ${r}`);
      let content: string;
      if (trimmedNote && trimmedText && trimmedNote !== trimmedText) {
        content = `${trimmedNote}\n\n> ${trimmedText.replace(/\n+/g, "\n> ")}`;
      } else {
        content =
          trimmedText || trimmedNote || `Highlight on p.${ann.page || 1}`;
      }
      if (replyLines.length > 0) {
        content = `${content}\n\n${replyLines.join("\n")}`;
      }

      const note = await saveNoteWithPipe({
        content,
        source: {
          kind: "pdf-highlight",
          paperId: body.paperId || undefined,
          paperTitle: body.paperTitle || undefined,
          bibtexKey: body.bibtexKey || undefined,
          page: ann.page,
          rect: ann.rects?.[0],
          annotationId: ann.id,
        },
      });
      return { status: 201, body: { ok: true, note } };
    });

    api.registerRoute("PATCH", "/notes/:id", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const body = (req.body || {}) as {
        content?: string;
        tags?: string[];
        meta?: Record<string, unknown>;
      };
      const updated = await updateNoteWithEvents(req.params.id, body);
      if (!updated) return { status: 404, body: { error: "Note not found" } };
      return { ok: true, note: updated };
    });

    api.registerRoute("DELETE", "/notes/:id", async (req) => {
      if (!ctx.workspaceRoot) {
        return { status: 400, body: { error: "No workspace folder is open." } };
      }
      const ok = await deleteNoteWithEvents(req.params.id);
      if (!ok) return { status: 404, body: { error: "Note not found" } };
      return { ok: true };
    });

    api.registerRoute("GET", "/assets/:filename", async (req) => {
      if (!ctx.workspaceRoot) {
        return Response.json({ error: "No workspace folder is open." }, { status: 404 });
      }
      const bytes = await readNoteAsset(ctx.workspaceRoot, req.params.filename);
      if (!bytes) {
        return Response.json({ error: "Asset not found" }, { status: 404 });
      }
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "no-store",
        },
      });
    });
  },
});
