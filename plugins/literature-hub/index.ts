import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  definePaperPiSurface,
  serveFileResponse,
  type VersionArchiveItem,
  type VersionArchivedAsset,
  type VersionAssetUpload,
  type VersionParticipantChangeSummary,
  type VersionParticipantContext,
  type VersionParticipantCurrentStatus,
  type VersionParticipantHandler,
} from "../../sdk/index.ts";
import { LITERATURE_HUB_ZH_CN } from "./i18n.ts";
import {
  cleanArxivId,
  fetchArxivById,
  searchAcademicPapers,
  type SearchPaperResult,
} from "./search.ts";
import {
  addAnnotationReply,
  createPaperAnnotation,
  deleteAnnotationReply,
  deleteLibraryPaper,
  deletePaperAnnotation,
  ensureBibEntryInWorkspace,
  listAllAnnotations,
  listLibraryPapers,
  listPaperAnnotations,
  readAnnotationAsset,
  replaceAllAnnotations,
  restorePaperAnnotation,
  updateAnnotationReply,
  updateLibraryPaper,
  updatePaperAnnotation,
  upsertLibraryPaper,
  writeAnnotationAsset,
  type AnnotationKind,
  type CreatePaperAnnotationInput,
  type PaperAnnotation,
  type PaperAnnotationPatch,
  type PaperStatus,
} from "./store.ts";

async function importPaperIntoWorkspace(
  workspaceRoot: string,
  input: {
    title: string;
    authors: string[];
    year: string;
    venue?: string;
    abstract?: string;
    citationCount?: number;
    arxivId?: string;
    doi?: string;
    pdfUrl?: string;
    bibtexKey: string;
    bibtex: string;
    downloadPdf?: boolean;
  },
) {
  const bibAdded = await ensureBibEntryInWorkspace(
    workspaceRoot,
    input.bibtexKey,
    input.bibtex,
  );

  let filename: string | undefined;
  const shouldDownload = input.downloadPdf !== false && Boolean(input.pdfUrl);
  if (shouldDownload && input.pdfUrl) {
    try {
      const pdfRes = await fetch(input.pdfUrl, {
        signal: AbortSignal.timeout(20000),
      });
      if (pdfRes.ok) {
        const bytes = new Uint8Array(await pdfRes.arrayBuffer());
        // Verify %PDF- header before saving
        if (
          bytes.length > 5 &&
          Buffer.from(bytes.subarray(0, 5)).toString("utf8") === "%PDF-"
        ) {
          const baseSlug = (input.arxivId || input.bibtexKey)
            .replace(/[/\\]/g, "_")
            .replace(/[^a-zA-Z0-9._-]+/g, "-");
          filename = `${baseSlug}.pdf`;
          const libDir = path.resolve(workspaceRoot, "library");
          await fsp.mkdir(libDir, { recursive: true });
          await fsp.writeFile(path.join(libDir, filename), bytes);
        }
      }
    } catch {
      // gracefully fall back to BibTeX-only entry if PDF download fails
    }
  }

  const id = (input.arxivId || input.bibtexKey)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-");

  const paper = await upsertLibraryPaper(workspaceRoot, {
    id,
    title: input.title,
    authors:
      input.authors.slice(0, 3).join(", ") +
      (input.authors.length > 3 ? " et al." : ""),
    year: input.year,
    venue: input.venue,
    filename,
    arxivId: input.arxivId,
    doi: input.doi,
    bibtexKey: input.bibtexKey,
    citationCount: input.citationCount,
    abstract: input.abstract,
    status: filename ? "unread" : "cited",
    addedAt: new Date().toISOString(),
  });

  return { paper, bibAdded, bibtexKey: input.bibtexKey };
}

// Level 0: Standard Pi Extension (works standalone in `pi` CLI)
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "search_literature",
    label: "Search Academic Literature",
    description:
      "Search academic papers across Semantic Scholar, arXiv, and Crossref by topic or keywords.",
    parameters: Type.Object({
      query: Type.String({ description: "Search query or paper title" }),
      source: Type.Optional(
        Type.Union([
          Type.Literal("auto"),
          Type.Literal("arxiv"),
          Type.Literal("semantic-scholar"),
          Type.Literal("crossref"),
        ]),
      ),
      limit: Type.Optional(Type.Number()),
    }),
    async execute(_id, params) {
      const out = await searchAcademicPapers(
        params.query,
        params.source || "auto",
        params.limit || 8,
      );
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerTool({
    name: "fetch_arxiv_bib",
    label: "Fetch arXiv BibTeX",
    description:
      "Fetch paper metadata from arXiv by ID or URL and append its BibTeX entry to references.bib.",
    parameters: Type.Object({
      arxivId: Type.String({
        description: "arXiv ID (e.g. 2307.08691) or arxiv.org URL",
      }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const meta = await fetchArxivById(params.arxivId);
      const addedToBib = await ensureBibEntryInWorkspace(
        ctx.cwd,
        meta.bibtexKey,
        meta.bibtex,
      );
      const out = {
        arxivId: meta.arxivId,
        title: meta.title,
        bibtexKey: meta.bibtexKey,
        addedToBib,
        bibtex: meta.bibtex,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerTool({
    name: "manage_library_entry",
    label: "Manage Reference Library Entry",
    description:
      "List local library papers or update a paper's status, tags, or reading notes.",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("list"), Type.Literal("update")]),
      paperId: Type.Optional(Type.String()),
      status: Type.Optional(
        Type.Union([
          Type.Literal("unread"),
          Type.Literal("reading"),
          Type.Literal("cited"),
          Type.Literal("baseline"),
        ]),
      ),
      tags: Type.Optional(Type.Array(Type.String())),
      note: Type.Optional(Type.String()),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (params.action === "list") {
        const papers = await listLibraryPapers(ctx.cwd);
        return {
          content: [{ type: "text", text: JSON.stringify({ papers }, null, 2) }],
          details: { papers },
        };
      }
      if (!params.paperId) {
        throw new Error("paperId is required when action is 'update'.");
      }
      const updated = await updateLibraryPaper(ctx.cwd, params.paperId, {
        status: params.status,
        tags: params.tags,
        note: params.note,
      });
      return {
        content: [{ type: "text", text: JSON.stringify({ paper: updated }, null, 2) }],
        details: { paper: updated },
      };
    },
  });

  pi.registerTool({
    name: "insert_into_draft",
    label: "Insert Into LaTeX Draft",
    description:
      "Append or insert a LaTeX snippet or citation paragraph into a target .tex file in the manuscript.",
    parameters: Type.Object({
      file: Type.String({
        description: "Target .tex file path (e.g. sections/02-related.tex)",
      }),
      snippet: Type.String({ description: "LaTeX text to insert" }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const abs = path.resolve(ctx.cwd, params.file.replace(/^\/+/, ""));
      if (!abs.startsWith(path.resolve(ctx.cwd))) {
        throw new Error("Access outside workspace denied");
      }
      let current = "";
      if (fs.existsSync(abs)) {
        current = await fsp.readFile(abs, "utf8");
      }
      const next = current.trimEnd()
        ? `${current.trimEnd()}\n\n${params.snippet.trim()}\n`
        : `${params.snippet.trim()}\n`;
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, next, "utf8");
      const out = { ok: true, file: params.file, insertedChars: params.snippet.length };
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        details: out,
      };
    },
  });

  pi.registerTool({
    name: "manage_paper_annotations",
    label: "Manage Paper Annotations & Comments",
    description:
      "List, create, update, reply to, or delete PDF paragraph/text/region annotations and comments for a paper.",
    parameters: Type.Object({
      action: Type.Union([
        Type.Literal("list"),
        Type.Literal("create"),
        Type.Literal("update"),
        Type.Literal("reply"),
        Type.Literal("delete"),
      ]),
      paperId: Type.String({ description: "Library or manuscript paper ID" }),
      annotationId: Type.Optional(Type.String()),
      page: Type.Optional(Type.Number()),
      kind: Type.Optional(
        Type.Union([
          Type.Literal("highlight"),
          Type.Literal("region"),
          Type.Literal("paragraph"),
          Type.Literal("text"),
          Type.Literal("pin"),
        ]),
      ),
      note: Type.Optional(Type.String()),
      text: Type.Optional(Type.String()),
      color: Type.Optional(Type.String()),
      tag: Type.Optional(Type.String()),
      resolved: Type.Optional(Type.Boolean()),
      replyBody: Type.Optional(Type.String()),
      rects: Type.Optional(
        Type.Array(
          Type.Object({
            x: Type.Number(),
            y: Type.Number(),
            width: Type.Number(),
            height: Type.Number(),
          }),
        ),
      ),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (params.action === "list") {
        const annotations = await listPaperAnnotations(ctx.cwd, params.paperId);
        return {
          content: [{ type: "text", text: JSON.stringify({ annotations }, null, 2) }],
          details: { annotations },
        };
      }
      if (params.action === "create") {
        const annotation = await createPaperAnnotation(ctx.cwd, params.paperId, {
          page: params.page || 1,
          kind: (params.kind || "pin") as AnnotationKind,
          rects: params.rects || [],
          text: params.text,
          note: params.note,
          color: params.color,
          tag: params.tag,
          resolved: params.resolved,
        });
        return {
          content: [{ type: "text", text: JSON.stringify({ annotation }, null, 2) }],
          details: { annotation },
        };
      }
      if (!params.annotationId) {
        throw new Error(
          "annotationId is required for update, reply, and delete actions.",
        );
      }
      if (params.action === "update") {
        const annotation = await updatePaperAnnotation(
          ctx.cwd,
          params.paperId,
          params.annotationId,
          {
            note: params.note,
            text: params.text,
            color: params.color,
            tag: params.tag,
            resolved: params.resolved,
            rects: params.rects,
          },
        );
        if (!annotation) throw new Error("Annotation not found.");
        return {
          content: [{ type: "text", text: JSON.stringify({ annotation }, null, 2) }],
          details: { annotation },
        };
      }
      if (params.action === "reply") {
        const result = await addAnnotationReply(
          ctx.cwd,
          params.paperId,
          params.annotationId,
          params.replyBody || "",
          "Pi",
        );
        if (!result) throw new Error("Annotation not found.");
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: result,
        };
      }
      const ok = await deletePaperAnnotation(
        ctx.cwd,
        params.paperId,
        params.annotationId,
      );
      return {
        content: [{ type: "text", text: JSON.stringify({ ok }, null, 2) }],
        details: { ok },
      };
    },
  });

  pi.registerCommand("lit", {
    description: "Search literature or list workspace library papers",
    async handler(args, ctx) {
      if (args.trim()) {
        await searchAcademicPapers(args.trim(), "auto", 5);
      } else {
        await listLibraryPapers(ctx.cwd);
      }
    },
  });
}

// Level 1A: Zero-deletion PaperPi incremental visual LEGO block & Reader bridge
export const paperpi = definePaperPiSurface({
  manifest: {
    id: "literature-hub",
    name: "Literature Hub",
    version: "0.2.0",
    description:
      "Multi-source academic search (arXiv / Semantic Scholar / Crossref), structured library notes, BibTeX sync & PDF reader bridge.",
    builtin: true,
  },
  block: {
    id: "literature",
    label: "Literature",
    icon: "book-open",
    description: "Search online papers, manage reading notes & tags, sync BibTeX",
    defaultPinned: true,
  },

  setup(api, ctx) {
    api.registerView({ dir: path.join(import.meta.dirname, "ui") });

    // Open Reader extension points for downstream links (including our own actions via dogfooding)
    api.defineSlot("reader.selection-actions", {
      description: "Floating action buttons shown after selecting a PDF region in Read Studio.",
    });
    api.defineSlot("reader.annotation-actions", {
      description: "Contextual actions attached to saved highlights/annotations in Read Studio.",
    });
    api.defineSlot("reader.side-panels", {
      description: "Optional side panels mounted alongside Pi in Read Studio.",
    });

    // Permission declaration for Team Hub (dormant when it is absent): annotating is a lighter
    // privilege than importing/deleting papers, so reviewers can highlight without managing the library.
    const annotationRoutes = ["POST", "PATCH", "DELETE"].flatMap((method) => [
      { method, pattern: "/api/p/literature-hub/papers/:id/annotations" },
      { method, pattern: "/api/p/literature-hub/papers/:id/annotations/*" },
    ]);
    api.contribute("team.permissions", {
      id: "reader-annotate",
      priority: 50,
      data: {
        id: "read.annotate",
        label: "Annotate papers",
        group: "Read",
        routes: annotationRoutes,
      },
    });

    const builtinReaderActions = [
      {
        priority: 10,
        data: {
          id: "ask-pi",
          label: "Ask Pi",
          primary: true,
          kind: "ask-pi",
          promptTemplate: "",
        },
      },
      {
        priority: 20,
        data: {
          id: "explain-math",
          label: "Explain Math",
          kind: "ask-pi",
          promptTemplate:
            "Explain the mathematical derivation, assumptions, and intuition of this selected equation or region.",
        },
      },
      {
        priority: 30,
        data: {
          id: "extract-latex",
          label: "Extract LaTeX",
          kind: "ask-pi",
          promptTemplate:
            "Convert the equations and text in this selected region into clean, ready-to-paste LaTeX code.",
        },
      },
      {
        priority: 40,
        data: {
          id: "cite-in-draft",
          label: "Cite in Draft",
          kind: "ask-pi",
          promptTemplate:
            "Add this paper's BibTeX entry to references.bib if missing and draft a concise citation sentence I can insert into my manuscript.",
        },
      },
    ];
    for (const item of builtinReaderActions) {
      api.contribute("reader.selection-actions", {
        id: item.data.id,
        priority: item.priority,
        data: item.data,
      });
    }

    const createAnnotationWithHooks = async (
      paperId: string,
      draft: CreatePaperAnnotationInput,
    ): Promise<PaperAnnotation> => {
      if (!ctx.workspaceRoot) {
        throw new Error("No workspace folder is open.");
      }
      const piped = await ctx.runPipe("reader:annotation:before-create", {
        paperId,
        draft,
      });
      const annotation = await createPaperAnnotation(
        ctx.workspaceRoot,
        paperId,
        piped.draft,
      );
      await ctx.emitEvent("reader:annotation:created", { paperId, annotation });
      ctx.pushClientEvent("reader:annotation:created", { paperId, annotation });
      return annotation;
    };

    const deleteAnnotationWithHooks = async (
      paperId: string,
      annId: string,
    ): Promise<boolean> => {
      if (!ctx.workspaceRoot) return false;
      await ctx.emitEvent("reader:annotation:before-delete", {
        paperId,
        annotationId: annId,
      });
      const ok = await deletePaperAnnotation(ctx.workspaceRoot, paperId, annId);
      if (ok) {
        await ctx.emitEvent("reader:annotation:deleted", {
          paperId,
          annotationId: annId,
        });
        ctx.pushClientEvent("reader:annotation:deleted", {
          paperId,
          annotationId: annId,
        });
      }
      return ok;
    };

    const updateAnnotationWithHooks = async (
      paperId: string,
      annId: string,
      patch: PaperAnnotationPatch,
    ): Promise<PaperAnnotation | null> => {
      if (!ctx.workspaceRoot) {
        throw new Error("No workspace folder is open.");
      }
      const piped = await ctx.runPipe("reader:annotation:before-update", {
        paperId,
        annId,
        patch,
      });
      const updated = await updatePaperAnnotation(
        ctx.workspaceRoot,
        paperId,
        annId,
        piped.patch,
      );
      if (updated) {
        await ctx.emitEvent("reader:annotation:updated", {
          paperId,
          annotation: updated,
        });
        ctx.pushClientEvent("reader:annotation:updated", {
          paperId,
          annotation: updated,
        });
      }
      return updated;
    };

    const addReplyWithHooks = async (
      paperId: string,
      annId: string,
      body: string,
      author?: string,
    ) => {
      if (!ctx.workspaceRoot) {
        throw new Error("No workspace folder is open.");
      }
      const res = await addAnnotationReply(
        ctx.workspaceRoot,
        paperId,
        annId,
        body,
        author,
      );
      if (res) {
        await ctx.emitEvent("reader:annotation:updated", {
          paperId,
          annotation: res.annotation,
        });
        ctx.pushClientEvent("reader:annotation:updated", {
          paperId,
          annotation: res.annotation,
        });
      }
      return res;
    };

    const updateReplyWithHooks = async (
      paperId: string,
      annId: string,
      replyId: string,
      body: string,
    ) => {
      if (!ctx.workspaceRoot) {
        throw new Error("No workspace folder is open.");
      }
      const updated = await updateAnnotationReply(
        ctx.workspaceRoot,
        paperId,
        annId,
        replyId,
        body,
      );
      if (updated) {
        await ctx.emitEvent("reader:annotation:updated", {
          paperId,
          annotation: updated,
        });
        ctx.pushClientEvent("reader:annotation:updated", {
          paperId,
          annotation: updated,
        });
      }
      return updated;
    };

    const deleteReplyWithHooks = async (
      paperId: string,
      annId: string,
      replyId: string,
    ) => {
      if (!ctx.workspaceRoot) return null;
      const updated = await deleteAnnotationReply(
        ctx.workspaceRoot,
        paperId,
        annId,
        replyId,
      );
      if (updated) {
        await ctx.emitEvent("reader:annotation:updated", {
          paperId,
          annotation: updated,
        });
        ctx.pushClientEvent("reader:annotation:updated", {
          paperId,
          annotation: updated,
        });
      }
      return updated;
    };

    api.provideService("reader.library", {
      listPapers: async () =>
        ctx.workspaceRoot ? listLibraryPapers(ctx.workspaceRoot) : [],
      getPaper: async (paperId: string) => {
        if (!ctx.workspaceRoot) return null;
        const papers = await listLibraryPapers(ctx.workspaceRoot);
        return papers.find((p) => p.id === paperId) ?? null;
      },
      listAnnotations: async (paperId: string) =>
        ctx.workspaceRoot ? listPaperAnnotations(ctx.workspaceRoot, paperId) : [],
      createAnnotation: createAnnotationWithHooks,
      updateAnnotation: updateAnnotationWithHooks,
      deleteAnnotation: deleteAnnotationWithHooks,
      addAnnotationReply: addReplyWithHooks,
      deleteAnnotationReply: deleteReplyWithHooks,
    });

    // Version History participant (soft-hooked into version-hub via slot + named service)
    api.contribute("version.participants", {
      id: "literature-annotations",
      priority: 20,
      data: {
        id: "literature-annotations",
        label: "Comments & Annotations",
        description: "PDF highlights, comments, replies, and resolved states",
        icon: "message-square",
        serviceId: "version.participant.literature-annotations",
        defaultRestore: false,
        supportsItemRecovery: true,
      },
    });

    const annotationsParticipant: VersionParticipantHandler = {
      async capture(vCtx: VersionParticipantContext) {
        if (!vCtx.workspaceRoot) return null;
        const [annotations, papers] = await Promise.all([
          listAllAnnotations(vCtx.workspaceRoot),
          listLibraryPapers(vCtx.workspaceRoot),
        ]);
        const paperMap = new Map(papers.map((p) => [p.id, p]));
        const paperTitles: Record<string, string> = {};
        for (const p of papers) {
          paperTitles[p.id] = p.title;
        }

        const items: VersionArchiveItem[] = [];
        const assets: VersionAssetUpload[] = [];
        const seenAssets = new Set<string>();

        for (const ann of annotations) {
          const paperTitle = paperMap.get(ann.paperId)?.title || ann.paperId;
          const replyLines = (ann.replies || []).map(
            (r) => `${r.author ? `${r.author}: ` : ""}${r.body}`,
          );
          const bodyParts = [
            ann.note?.trim() || "",
            ann.text?.trim() ? `> ${ann.text.trim()}` : "",
            ...replyLines.map((line) => `- ${line}`),
          ].filter(Boolean);
          const status = ann.resolved ? "resolved" : "open";
          const subtitleParts = [
            ann.kind,
            `p.${ann.page}`,
            ann.anchorLabel || "",
            ann.resolved ? "resolved" : "",
          ].filter(Boolean);

          let assetKey: string | undefined;
          if (ann.imageAsset) {
            const safeName = path.basename(ann.imageAsset);
            const asset = await readAnnotationAsset(vCtx.workspaceRoot, safeName);
            if (asset && asset.bytes.byteLength > 0) {
              assetKey = `annotation-assets/${safeName}`;
              if (!seenAssets.has(assetKey)) {
                seenAssets.add(assetKey);
                assets.push({
                  key: assetKey,
                  mimeType: asset.mimeType,
                  bytes: asset.bytes,
                });
              }
            }
          }

          items.push({
            id: ann.id,
            title: `${paperTitle} · p.${ann.page}`,
            subtitle: subtitleParts.join(" · "),
            body: bodyParts.join("\n\n") || `(${ann.kind})`,
            status,
            tags: [
              ...(ann.tag ? [ann.tag] : []),
              ann.paperId.startsWith("workspace-") ? "manuscript" : "library",
            ],
            ...(assetKey ? { assetKey } : {}),
            meta: {
              paperId: ann.paperId,
              paperTitle,
              page: ann.page,
              kind: ann.kind,
              text: ann.text,
              note: ann.note,
              anchorLabel: ann.anchorLabel,
              ...(ann.imageAsset ? { imageAsset: ann.imageAsset } : {}),
              replies: ann.replies || [],
              resolved: Boolean(ann.resolved),
              isManuscript: ann.paperId.startsWith("workspace-"),
            },
            timestamp: ann.updatedAt || ann.createdAt,
          });
        }

        const resolvedCount = annotations.filter((a) => Boolean(a.resolved)).length;
        return {
          state: { annotations, paperTitles },
          items,
          assets,
          stats: {
            annotationCount: annotations.length,
            openCount: annotations.length - resolvedCount,
            resolvedCount,
            assetCount: assets.length,
          },
        };
      },

      summarizeDiff(
        prevState: unknown | null,
        nextState: unknown | null,
      ): VersionParticipantChangeSummary {
        const prevAnns =
          (prevState as { annotations?: PaperAnnotation[] } | null)
            ?.annotations || [];
        const nextAnns =
          (nextState as { annotations?: PaperAnnotation[] } | null)
            ?.annotations || [];
        const prevMap = new Map(prevAnns.map((a) => [a.id, a]));
        const nextMap = new Map(nextAnns.map((a) => [a.id, a]));

        let added = 0;
        let removed = 0;
        let modified = 0;
        let resolvedCount = 0;
        let reopenedCount = 0;
        const details: NonNullable<VersionParticipantChangeSummary["details"]> = [];

        for (const a of nextAnns) {
          const prev = prevMap.get(a.id);
          const label = a.note?.trim() || a.text?.trim() || `p.${a.page} annotation`;
          if (!prev) {
            added++;
            details.push({
              itemId: a.id,
              title: label.slice(0, 60),
              change: "added",
            });
          } else if (!prev.resolved && a.resolved) {
            modified++;
            resolvedCount++;
            details.push({
              itemId: a.id,
              title: label.slice(0, 60),
              change: "resolved",
            });
          } else if (prev.resolved && !a.resolved) {
            modified++;
            reopenedCount++;
            details.push({
              itemId: a.id,
              title: label.slice(0, 60),
              change: "reopened",
            });
          } else if (
            (prev.note || "") !== (a.note || "") ||
            (prev.text || "") !== (a.text || "") ||
            JSON.stringify(prev.replies || []) !== JSON.stringify(a.replies || [])
          ) {
            modified++;
            details.push({
              itemId: a.id,
              title: label.slice(0, 60),
              change: "modified",
            });
          }
        }

        for (const p of prevAnns) {
          if (!nextMap.has(p.id)) {
            removed++;
            const label = p.note?.trim() || p.text?.trim() || `p.${p.page} annotation`;
            details.push({
              itemId: p.id,
              title: label.slice(0, 60),
              change: "removed",
            });
          }
        }

        const changed = added > 0 || removed > 0 || modified > 0;
        const parts: string[] = [];
        if (added > 0) parts.push(`${added} added`);
        if (removed > 0) parts.push(`${removed} removed`);
        if (resolvedCount > 0) parts.push(`${resolvedCount} resolved`);
        if (reopenedCount > 0) parts.push(`${reopenedCount} reopened`);
        const otherModified = modified - resolvedCount - reopenedCount;
        if (otherModified > 0) parts.push(`${otherModified} modified`);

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
        vCtx: VersionParticipantContext,
      ): Promise<Record<string, VersionParticipantCurrentStatus>> {
        const live = vCtx.workspaceRoot
          ? await listAllAnnotations(vCtx.workspaceRoot)
          : [];
        const liveMap = new Map(live.map((a) => [a.id, a]));
        const out: Record<string, VersionParticipantCurrentStatus> = {};

        for (const item of archivedItems) {
          const cur = liveMap.get(item.id);
          if (!cur) {
            out[item.id] = {
              currentStatus: "deleted",
              label: "Deleted in current",
            };
            continue;
          }
          const wasResolved = Boolean(item.meta?.resolved);
          if (!wasResolved && cur.resolved) {
            out[item.id] = {
              currentStatus: "resolved",
              label: "Resolved in current",
            };
            continue;
          }
          const archivedNote = typeof item.meta?.note === "string" ? item.meta.note : "";
          const archivedText = typeof item.meta?.text === "string" ? item.meta.text : "";
          const archivedReplies = Array.isArray(item.meta?.replies)
            ? item.meta.replies
            : [];
          if (
            (cur.note || "") !== archivedNote ||
            (cur.text || "") !== archivedText ||
            Boolean(cur.resolved) !== wasResolved ||
            JSON.stringify(cur.replies || []) !== JSON.stringify(archivedReplies)
          ) {
            out[item.id] = {
              currentStatus: "modified",
              label: "Modified in current",
            };
          } else {
            out[item.id] = {
              currentStatus: "present",
              label: "Present in current",
            };
          }
        }
        return out;
      },

      async recoverItem(
        itemId: string,
        archivedState: unknown,
        archivedAssets: VersionArchivedAsset[],
        vCtx: VersionParticipantContext,
      ) {
        const annotations =
          (archivedState as { annotations?: PaperAnnotation[] } | null)
            ?.annotations || [];
        const target = annotations.find((a) => a.id === itemId);
        if (!target) {
          return {
            ok: false,
            message: `Archived annotation not found: ${itemId}`,
          };
        }

        if (target.imageAsset) {
          const safeName = path.basename(target.imageAsset);
          const archivedAsset = archivedAssets.find(
            (a) => a.key === `annotation-assets/${safeName}`,
          );
          if (archivedAsset) {
            const bytes = await vCtx.readArchivedAsset(archivedAsset.hash);
            if (bytes) {
              await writeAnnotationAsset(vCtx.workspaceRoot, safeName, bytes);
            }
          }
        }

        const existingLive = await listAllAnnotations(vCtx.workspaceRoot);
        const existed = existingLive.some((a) => a.id === target.id);
        const versionTag = vCtx.tagName || vCtx.label || vCtx.snapshotId;
        const originLabel = target.paperId.startsWith("workspace-")
          ? `From ${versionTag} · p.${target.page}`
          : undefined;

        const restored = await restorePaperAnnotation(
          vCtx.workspaceRoot,
          target,
          { reopen: true, originLabel },
        );

        await ctx.emitEvent(
          existed ? "reader:annotation:updated" : "reader:annotation:created",
          {
            paperId: restored.paperId,
            annotation: restored,
          },
        );
        ctx.pushClientEvent(
          existed ? "reader:annotation:updated" : "reader:annotation:created",
          {
            paperId: restored.paperId,
            annotation: restored,
          },
        );
        ctx.pushClientEvent("reader:annotations:reloaded", {
          paperId: restored.paperId,
        });

        return {
          ok: true,
          message: existed
            ? "Reopened comment in current workspace"
            : "Recovered comment to current workspace",
          recoveredId: restored.id,
        };
      },

      async restoreAll(
        archivedState: unknown,
        archivedAssets: VersionArchivedAsset[],
        vCtx: VersionParticipantContext,
      ) {
        const annotations =
          (archivedState as { annotations?: PaperAnnotation[] } | null)
            ?.annotations || [];
        const assetByKey = new Map(archivedAssets.map((a) => [a.key, a]));
        for (const ann of annotations) {
          if (!ann.imageAsset) continue;
          const safeName = path.basename(ann.imageAsset);
          const archivedAsset = assetByKey.get(`annotation-assets/${safeName}`);
          if (!archivedAsset) continue;
          const bytes = await vCtx.readArchivedAsset(archivedAsset.hash);
          if (bytes) {
            await writeAnnotationAsset(vCtx.workspaceRoot, safeName, bytes);
          }
        }
        const restoredCount = await replaceAllAnnotations(
          vCtx.workspaceRoot,
          annotations,
        );
        ctx.pushClientEvent("reader:annotations:reloaded", {});
        return {
          ok: true,
          restoredCount,
          message: `Restored ${restoredCount} annotation(s)`,
        };
      },
    };

    api.provideService(
      "version.participant.literature-annotations",
      annotationsParticipant,
    );

    api.registerUI({
      i18n: {
        "zh-CN": LITERATURE_HUB_ZH_CN,
      },
    });

    api.registerRoute("GET", "/search", async (req) => {
      const q = (req.query.q || "").trim();
      if (!q) return { results: [], errors: [] };
      const source = (req.query.source || "auto") as
        | "auto"
        | "arxiv"
        | "semantic-scholar"
        | "crossref";
      const limit = Number(req.query.limit || 8);
      return searchAcademicPapers(q, source, limit);
    });

    api.registerRoute("GET", "/papers", async () => ({
      papers: ctx.workspaceRoot ? await listLibraryPapers(ctx.workspaceRoot) : [],
    }));

    api.registerRoute("POST", "/upload", async (req) => {
      const formData = await req.rawRequest.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return { status: 400, body: { error: "Multipart field `file` is required." } };
      }
      const safeName =
        path.basename(file.name).replace(/[^a-zA-Z0-9._-]+/g, "-") ||
        `paper-${Date.now()}.pdf`;
      const finalName = safeName.toLowerCase().endsWith(".pdf")
        ? safeName
        : `${safeName}.pdf`;
      const bytes = new Uint8Array(await file.arrayBuffer());
      await ctx.writeBinary(`library/${finalName}`, bytes);

      const id = finalName
        .replace(/\.pdf$/i, "")
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-");
      const titleField = formData.get("title");
      const paper = await upsertLibraryPaper(ctx.workspaceRoot, {
        id,
        title:
          typeof titleField === "string" && titleField.trim()
            ? titleField.trim()
            : finalName.replace(/\.pdf$/i, ""),
        authors: "Uploaded PDF",
        year: String(new Date().getFullYear()),
        filename: finalName,
        status: "unread",
        addedAt: new Date().toISOString(),
      });

      return {
        status: 201,
        body: { paper, papers: await listLibraryPapers(ctx.workspaceRoot) },
      };
    });

    api.registerRoute("POST", "/arxiv", async (req) => {
      const body = (req.body || {}) as { arxivId?: string };
      if (!body.arxivId?.trim()) {
        return { status: 400, body: { error: "arxivId is required." } };
      }
      const meta = await fetchArxivById(cleanArxivId(body.arxivId));
      const imported = await importPaperIntoWorkspace(ctx.workspaceRoot, {
        ...meta,
        downloadPdf: true,
      });
      return {
        status: 201,
        body: {
          ...imported,
          papers: await listLibraryPapers(ctx.workspaceRoot),
        },
      };
    });

    api.registerRoute("POST", "/import", async (req) => {
      const body = (req.body || {}) as Partial<SearchPaperResult> & {
        downloadPdf?: boolean;
      };
      if (!body.title || !body.bibtexKey || !body.bibtex) {
        return {
          status: 400,
          body: { error: "title, bibtexKey, and bibtex are required." },
        };
      }
      const imported = await importPaperIntoWorkspace(ctx.workspaceRoot, {
        title: body.title,
        authors: body.authors || ["Unknown"],
        year: body.year || String(new Date().getFullYear()),
        venue: body.venue,
        abstract: body.abstract,
        citationCount: body.citationCount,
        arxivId: body.arxivId,
        doi: body.doi,
        pdfUrl: body.pdfUrl,
        bibtexKey: body.bibtexKey,
        bibtex: body.bibtex,
        downloadPdf: body.downloadPdf,
      });
      return {
        status: 201,
        body: {
          ...imported,
          papers: await listLibraryPapers(ctx.workspaceRoot),
        },
      };
    });

    api.registerRoute("PATCH", "/papers/:id", async (req) => {
      const body = (req.body || {}) as {
        status?: PaperStatus;
        tags?: string[];
        note?: string;
        title?: string;
      };
      const updated = await updateLibraryPaper(
        ctx.workspaceRoot,
        req.params.id,
        body,
      );
      if (!updated) return { status: 404, body: { error: "Paper not found" } };
      return {
        paper: updated,
        papers: await listLibraryPapers(ctx.workspaceRoot),
      };
    });

    api.registerRoute("DELETE", "/papers/:id", async (req) => {
      const ok = await deleteLibraryPaper(ctx.workspaceRoot, req.params.id);
      if (!ok) return { status: 404, body: { error: "Paper not found" } };
      return {
        ok: true,
        papers: await listLibraryPapers(ctx.workspaceRoot),
      };
    });

    api.registerRoute("GET", "/papers/:id/pdf", async (req) => {
      const papers = await listLibraryPapers(ctx.workspaceRoot);
      const target = papers.find((p) => p.id === req.params.id);
      if (!target || !target.relPath) {
        return Response.json({ error: "PDF not found for this paper" }, { status: 404 });
      }
      const pdfAbs = ctx.resolveWorkspacePath(target.relPath);
      return serveFileResponse(pdfAbs, {
        request: req.rawRequest,
        contentType: "application/pdf",
        cacheControl: "private, max-age=3600, must-revalidate",
      });
    });

    api.registerRoute("GET", "/papers/:id/annotations", async (req) => ({
      annotations: await listPaperAnnotations(ctx.workspaceRoot, req.params.id),
    }));

    api.registerRoute("POST", "/papers/:id/annotations", async (req) => {
      const body = (req.body || {}) as CreatePaperAnnotationInput;
      const annotation = await createAnnotationWithHooks(req.params.id, body);
      return { status: 201, body: { annotation } };
    });

    api.registerRoute("GET", "/annotation-assets/:filename", async (req) => {
      const asset = await readAnnotationAsset(
        ctx.workspaceRoot,
        req.params.filename,
      );
      if (!asset) {
        return Response.json({ error: "Asset not found" }, { status: 404 });
      }
      return new Response(Buffer.from(asset.bytes), {
        status: 200,
        headers: {
          "Content-Type": asset.mimeType,
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      });
    });

    api.registerRoute("PATCH", "/papers/:id/annotations/:annId", async (req) => {
      const body = (req.body || {}) as PaperAnnotationPatch;
      const annotation = await updateAnnotationWithHooks(
        req.params.id,
        req.params.annId,
        body,
      );
      if (!annotation) {
        return { status: 404, body: { error: "Annotation not found" } };
      }
      return { annotation };
    });

    api.registerRoute(
      "POST",
      "/papers/:id/annotations/:annId/replies",
      async (req) => {
        const body = (req.body || {}) as { body?: string; author?: string };
        if (!body.body?.trim()) {
          return { status: 400, body: { error: "Reply body is required." } };
        }
        const res = await addReplyWithHooks(
          req.params.id,
          req.params.annId,
          body.body,
          body.author,
        );
        if (!res) {
          return { status: 404, body: { error: "Annotation not found" } };
        }
        return { status: 201, body: res };
      },
    );

    api.registerRoute(
      "PATCH",
      "/papers/:id/annotations/:annId/replies/:replyId",
      async (req) => {
        const body = (req.body || {}) as { body?: string };
        if (!body.body?.trim()) {
          return { status: 400, body: { error: "Reply body is required." } };
        }
        const annotation = await updateReplyWithHooks(
          req.params.id,
          req.params.annId,
          req.params.replyId,
          body.body,
        );
        if (!annotation) {
          return {
            status: 404,
            body: { error: "Annotation or reply not found" },
          };
        }
        return { annotation };
      },
    );

    api.registerRoute(
      "DELETE",
      "/papers/:id/annotations/:annId/replies/:replyId",
      async (req) => {
        const annotation = await deleteReplyWithHooks(
          req.params.id,
          req.params.annId,
          req.params.replyId,
        );
        if (!annotation) {
          return {
            status: 404,
            body: { error: "Annotation or reply not found" },
          };
        }
        return { ok: true, annotation };
      },
    );

    api.registerRoute("DELETE", "/papers/:id/annotations/:annId", async (req) => {
      const ok = await deleteAnnotationWithHooks(
        req.params.id,
        req.params.annId,
      );
      return { ok };
    });
  },
});
