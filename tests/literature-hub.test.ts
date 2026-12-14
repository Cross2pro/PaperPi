import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cleanArxivId, formatBibtexEntry, makeBibKey } from "../plugins/literature-hub/search.ts";
import {
  addAnnotationReply,
  createPaperAnnotation,
  deleteAnnotationReply,
  deleteLibraryPaper,
  deletePaperAnnotation,
  ensureBibEntryInWorkspace,
  listLibraryPapers,
  listPaperAnnotations,
  updateAnnotationReply,
  updateLibraryPaper,
  updatePaperAnnotation,
  upsertLibraryPaper,
} from "../plugins/literature-hub/store.ts";
import { createPaperPiApp } from "../kernel/server.ts";

const tempDirs: string[] = [];
const origStateDir = process.env.PAPERPI_STATE_DIR;
const origAgentDir = process.env.PI_CODING_AGENT_DIR;

afterEach(async () => {
  if (origStateDir === undefined) delete process.env.PAPERPI_STATE_DIR;
  else process.env.PAPERPI_STATE_DIR = origStateDir;
  if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = origAgentDir;
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Literature Hub store & BibTeX sync", () => {
  it("normalizes arXiv IDs and generates deduplicated BibTeX entries", async () => {
    assert.equal(cleanArxivId("https://arxiv.org/abs/2307.08691"), "2307.08691");
    assert.equal(cleanArxivId("arXiv:1706.03762.pdf"), "1706.03762");

    const key = makeBibKey(["Tri Dao"], "2024", "FlashAttention-2: Faster Attention");
    assert.equal(key, "dao2024flashattention");

    const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-lit-"));
    tempDirs.push(ws);
    const bib = formatBibtexEntry({
      bibtexKey: key,
      title: "FlashAttention-2",
      authors: ["Tri Dao"],
      year: "2024",
      arxivId: "2307.08691",
    });

    const first = await ensureBibEntryInWorkspace(ws, key, bib);
    const second = await ensureBibEntryInWorkspace(ws, key, bib);
    assert.equal(first, true);
    assert.equal(second, false);

    const bibContent = await fsp.readFile(path.join(ws, "references.bib"), "utf8");
    assert.ok(bibContent.includes(`@article{${key},`));
  });

  it("supports status, tags, notes, annotations, and deletion", async () => {
    const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-lit2-"));
    tempDirs.push(ws);
    await fsp.mkdir(path.join(ws, "library"), { recursive: true });
    await fsp.writeFile(path.join(ws, "library", "demo.pdf"), "%PDF-1.4\n", "utf8");

    const saved = await upsertLibraryPaper(ws, {
      id: "demo",
      title: "Demo Paper",
      authors: "Alice Smith",
      year: "2025",
      filename: "demo.pdf",
      bibtexKey: "smith2025demo",
      addedAt: new Date().toISOString(),
    });
    assert.equal(saved.hasPdf, true);
    assert.equal(saved.status, "unread");

    const updated = await updateLibraryPaper(ws, "demo", {
      status: "baseline",
      tags: ["routing", "icml"],
      note: "Strong 3.8x speedup baseline.",
    });
    assert.equal(updated?.status, "baseline");
    assert.deepEqual(updated?.tags, ["routing", "icml"]);

    const ann = await createPaperAnnotation(ws, "demo", {
      page: 2,
      kind: "highlight",
      rects: [{ x: 10, y: 20, width: 100, height: 14 }],
      note: "Key theorem",
    });
    assert.equal((await listPaperAnnotations(ws, "demo")).length, 1);
    assert.equal((await listLibraryPapers(ws))[0].highlightCount, 1);

    assert.equal(await deletePaperAnnotation(ws, "demo", ann.id), true);
    assert.equal(await deleteLibraryPaper(ws, "demo"), true);
    assert.equal(fs.existsSync(path.join(ws, "library", "demo.pdf")), false);
  });

  it("supports paragraph/text/pin annotations, color/tag updates, resolve toggle, and threaded replies", async () => {
    const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-lit-comm-"));
    tempDirs.push(ws);

    const paraAnn = await createPaperAnnotation(ws, "demo", {
      page: 1,
      kind: "paragraph",
      rects: [{ x: 40, y: 80, width: 240, height: 48 }],
      text: "We propose a sparse routing kernel.",
      note: "Check complexity bound in Section 3.",
      color: "blue",
      tag: "question",
      anchorLabel: "¶2",
    });
    assert.equal(paraAnn.kind, "paragraph");
    assert.equal(paraAnn.color, "blue");
    assert.equal(paraAnn.tag, "question");
    assert.equal(paraAnn.anchorLabel, "¶2");
    assert.equal(paraAnn.resolved, false);

    const updated = await updatePaperAnnotation(ws, "demo", paraAnn.id, {
      note: "Verified complexity O(N log N).",
      color: "green",
      tag: "key",
      resolved: true,
    });
    assert.equal(updated?.note, "Verified complexity O(N log N).");
    assert.equal(updated?.color, "green");
    assert.equal(updated?.tag, "key");
    assert.equal(updated?.resolved, true);

    const clearedTag = await updatePaperAnnotation(ws, "demo", paraAnn.id, {
      tag: null,
    });
    assert.equal(clearedTag?.tag, undefined);

    const replied = await addAnnotationReply(
      ws,
      "demo",
      paraAnn.id,
      "Also compare against FlashAttention-2.",
      "Reviewer",
    );
    assert.ok(replied);
    assert.equal(replied.annotation.replies?.length, 1);
    assert.equal(replied.reply.author, "Reviewer");

    const editedReply = await updateAnnotationReply(
      ws,
      "demo",
      paraAnn.id,
      replied.reply.id,
      "Compare against FlashAttention-2 and Ring Attention.",
    );
    assert.equal(
      editedReply?.replies?.[0].body,
      "Compare against FlashAttention-2 and Ring Attention.",
    );

    const afterDelReply = await deleteAnnotationReply(
      ws,
      "demo",
      paraAnn.id,
      replied.reply.id,
    );
    assert.equal(afterDelReply?.replies?.length, 0);
  });

  it("exposes annotation PATCH, reply HTTP routes, and manage_paper_annotations Pi tool", async () => {
    process.env.PAPERPI_STATE_DIR = await fsp.mkdtemp(
      path.join(os.tmpdir(), "paperpi-lit-state-"),
    );
    tempDirs.push(process.env.PAPERPI_STATE_DIR);
    process.env.PI_CODING_AGENT_DIR = await fsp.mkdtemp(
      path.join(os.tmpdir(), "paperpi-lit-agent-"),
    );
    tempDirs.push(process.env.PI_CODING_AGENT_DIR);
    const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-lit-http-"));
    tempDirs.push(ws);
    await fsp.mkdir(path.join(ws, "library"), { recursive: true });
    await fsp.writeFile(path.join(ws, "main.tex"), "\\documentclass{article}\n", "utf8");
    await fsp.writeFile(path.join(ws, "library", "paper1.pdf"), "%PDF-1.4\n", "utf8");

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      let updatedEvents = 0;
      const unsub = kernel.eventBus.on("reader:annotation:updated", () => {
        updatedEvents++;
      });

      const createRes = await kernel.app.request(
        "/api/p/literature-hub/papers/paper1/annotations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            page: 2,
            kind: "text",
            rects: [{ x: 20, y: 30, width: 100, height: 12 }],
            text: "Theorem 1 establishes convergence.",
            note: "Crucial assumption on step size",
            color: "rose",
            tag: "critique",
          }),
        },
      );
      assert.equal(createRes.status, 201);
      const { annotation } = (await createRes.json()) as {
        annotation: { id: string; kind: string; color: string; tag: string };
      };
      assert.equal(annotation.kind, "text");
      assert.equal(annotation.color, "rose");
      assert.equal(annotation.tag, "critique");

      const patchRes = await kernel.app.request(
        `/api/p/literature-hub/papers/paper1/annotations/${annotation.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resolved: true, color: "violet" }),
        },
      );
      assert.equal(patchRes.status, 200);
      const patchedBody = (await patchRes.json()) as {
        annotation: { resolved: boolean; color: string };
      };
      assert.equal(patchedBody.annotation.resolved, true);
      assert.equal(patchedBody.annotation.color, "violet");

      const replyRes = await kernel.app.request(
        `/api/p/literature-hub/papers/paper1/annotations/${annotation.id}/replies`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: "Follow up on Lemma 2." }),
        },
      );
      assert.equal(replyRes.status, 201);
      const replyBody = (await replyRes.json()) as {
        reply: { id: string };
        annotation: { replies: Array<{ id: string; body: string }> };
      };
      assert.equal(replyBody.annotation.replies.length, 1);

      const editReplyRes = await kernel.app.request(
        `/api/p/literature-hub/papers/paper1/annotations/${annotation.id}/replies/${replyBody.reply.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: "Updated follow-up." }),
        },
      );
      assert.equal(editReplyRes.status, 200);
      const editReplyBody = (await editReplyRes.json()) as {
        annotation: { replies: Array<{ body: string }> };
      };
      assert.equal(editReplyBody.annotation.replies[0].body, "Updated follow-up.");

      const delReplyRes = await kernel.app.request(
        `/api/p/literature-hub/papers/paper1/annotations/${annotation.id}/replies/${replyBody.reply.id}`,
        { method: "DELETE" },
      );
      assert.equal(delReplyRes.status, 200);
      assert.ok(updatedEvents >= 4);
      unsub();

      // Test Pi tool manage_paper_annotations
      const toolReplyRes = await kernel.app.request(
        "/api/pi-tools/manage_paper_annotations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "reply",
            paperId: "paper1",
            annotationId: annotation.id,
            replyBody: "Pi confirmed the assumption holds.",
          }),
        },
      );
      assert.equal(toolReplyRes.status, 200);
      const toolBody = (await toolReplyRes.json()) as {
        ok: boolean;
        result: { annotation: { replies: Array<{ author?: string; body: string }> } };
      };
      assert.equal(toolBody.ok, true);
      assert.equal(toolBody.result.annotation.replies[0].author, "Pi");
    } finally {
      await kernel.shutdown();
    }
  });

  it("allows multiple independent annotations on the exact same segment (store & HTTP)", async () => {
    process.env.PAPERPI_STATE_DIR = await fsp.mkdtemp(
      path.join(os.tmpdir(), "paperpi-lit-multi-state-"),
    );
    tempDirs.push(process.env.PAPERPI_STATE_DIR);
    process.env.PI_CODING_AGENT_DIR = await fsp.mkdtemp(
      path.join(os.tmpdir(), "paperpi-lit-multi-agent-"),
    );
    tempDirs.push(process.env.PI_CODING_AGENT_DIR);
    const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-lit-multi-"));
    tempDirs.push(ws);
    await fsp.mkdir(path.join(ws, "library"), { recursive: true });
    await fsp.writeFile(path.join(ws, "main.tex"), "\\documentclass{article}\n", "utf8");
    await fsp.writeFile(path.join(ws, "library", "paper1.pdf"), "%PDF-1.4\n", "utf8");

    const sharedSegment = {
      page: 1,
      kind: "paragraph" as const,
      rects: [{ x: 72, y: 140, width: 240, height: 52 }],
      text: "We introduce a sparse routing layer with linear complexity.",
      anchorLabel: "¶3",
    };

    const s1 = await createPaperAnnotation(ws, "paper1", {
      ...sharedSegment,
      note: "First comment: verify empirical throughput.",
      color: "amber",
      tag: "comment",
    });
    const s2 = await createPaperAnnotation(ws, "paper1", {
      ...sharedSegment,
      note: "Second comment: check edge case when k = 1.",
      color: "blue",
      tag: "question",
    });

    assert.notEqual(s1.id, s2.id);
    const listAfterStore = await listPaperAnnotations(ws, "paper1");
    assert.equal(listAfterStore.length, 2);

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const s3Res = await kernel.app.request(
        "/api/p/literature-hub/papers/paper1/annotations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...sharedSegment,
            note: "Third comment via HTTP: compare with FlashAttention.",
            color: "rose",
            tag: "critique",
          }),
        },
      );
      assert.equal(s3Res.status, 201);
      const { annotation: s3 } = (await s3Res.json()) as {
        annotation: { id: string; note?: string; color?: string };
      };

      const patchS2 = await kernel.app.request(
        `/api/p/literature-hub/papers/paper1/annotations/${s2.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resolved: true }),
        },
      );
      assert.equal(patchS2.status, 200);

      const replyS3 = await kernel.app.request(
        `/api/p/literature-hub/papers/paper1/annotations/${s3.id}/replies`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: "Checked Table 2 baseline." }),
        },
      );
      assert.equal(replyS3.status, 201);

      const delS1 = await kernel.app.request(
        `/api/p/literature-hub/papers/paper1/annotations/${s1.id}`,
        { method: "DELETE" },
      );
      assert.equal(delS1.status, 200);

      const remainingRes = await kernel.app.request(
        "/api/p/literature-hub/papers/paper1/annotations",
      );
      const remainingBody = (await remainingRes.json()) as {
        annotations: Array<{
          id: string;
          resolved?: boolean;
          replies?: Array<{ body: string }>;
          note?: string;
        }>;
      };
      assert.equal(remainingBody.annotations.length, 2);
      const gotS2 = remainingBody.annotations.find((a) => a.id === s2.id)!;
      const gotS3 = remainingBody.annotations.find((a) => a.id === s3.id)!;
      assert.equal(gotS2.resolved, true);
      assert.equal(gotS2.replies?.length, 0);
      assert.equal(gotS3.resolved, false);
      assert.equal(gotS3.replies?.length, 1);
      assert.equal(gotS3.replies?.[0].body, "Checked Table 2 baseline.");
    } finally {
      await kernel.shutdown();
    }
  });
});
