import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createPaperPiApp } from "../kernel/server.ts";
import { diffTextFile, extractLatexSectionMap } from "../plugins/version-hub/diff.ts";
import {
  createSnapshotRecord,
  groupTimelineEntries,
  isValidHash,
  listSnapshots,
  pruneAutoSnapshots,
  readObject,
  writeObject,
} from "../plugins/version-hub/store.ts";
import { buildTarGz } from "../plugins/version-hub/tar.ts";

const tempDirs: string[] = [];
const origStateDir = process.env.PAPERPI_STATE_DIR;
const origAgentDir = process.env.PI_CODING_AGENT_DIR;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  if (origStateDir === undefined) delete process.env.PAPERPI_STATE_DIR;
  else process.env.PAPERPI_STATE_DIR = origStateDir;
  if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = origAgentDir;
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function parseUstarEntries(tarGzBytes: Uint8Array): Array<{ name: string; content: Buffer }> {
  const tarBuf = zlib.gunzipSync(tarGzBytes);
  const entries: Array<{ name: string; content: Buffer }> = [];
  let offset = 0;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    const isZero = header.every((b) => b === 0);
    if (isZero) break;

    const magic = header.subarray(257, 262).toString("utf8");
    assert.equal(magic, "ustar", "Tar entry must carry POSIX ustar magic");

    const nameRaw = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefixRaw = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const fullName = prefixRaw ? `${prefixRaw}/${nameRaw}` : nameRaw;
    const sizeOct = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = Number.parseInt(sizeOct || "0", 8);

    offset += 512;
    const content = Buffer.from(tarBuf.subarray(offset, offset + size));
    entries.push({ name: fullName, content });

    const padded = Math.ceil(size / 512) * 512;
    offset += padded;
  }

  return entries;
}

describe("Version Hub Core Store, Diff, Tar & Retention", () => {
  it("deduplicates content-addressed objects, round-trips gzipped blobs, and rejects invalid hashes", async () => {
    const ws = await makeTempDir("paperpi-vh-cas-");
    const payload = Buffer.from("Hello PaperPi Time Hub!\n", "utf8");

    const first = await writeObject(ws, payload);
    const second = await writeObject(ws, payload);
    assert.equal(first.hash, second.hash);
    assert.equal(isValidHash(first.hash), true);
    assert.equal(isValidHash("../etc/passwd"), false);
    assert.equal(isValidHash("short"), false);

    const readBack = await readObject(ws, first.hash);
    assert.ok(readBack);
    assert.equal(Buffer.from(readBack).toString("utf8"), "Hello PaperPi Time Hub!\n");
    assert.equal(await readObject(ws, "../invalid"), null);
    assert.equal(await readObject(ws, "0".repeat(64)), null);
  });

  it("suppresses duplicate auto-saves without disk writes and folds routine auto-saves while keeping guards standalone", async () => {
    const ws = await makeTempDir("paperpi-vh-fold-");
    const makeParticipant = (text: string) => [
      {
        meta: { id: "manuscript", label: "Manuscript Files" },
        capture: {
          state: { files: { "main.tex": { size: text.length, hash: text } } },
          items: [{ id: "main.tex", title: "main.tex" }],
          assets: [
            {
              key: "file:main.tex",
              mimeType: "text/x-tex",
              bytes: Buffer.from(text, "utf8"),
            },
          ],
        },
      },
    ];

    const r1 = await createSnapshotRecord({
      workspaceRoot: ws,
      kind: "auto",
      trigger: "file-saved",
      label: "Auto 1",
      participants: makeParticipant("v1"),
    });
    assert.equal(r1.skipped, false);

    // Duplicate content auto-save must skip
    const r1Dup = await createSnapshotRecord({
      workspaceRoot: ws,
      kind: "auto",
      trigger: "file-saved",
      label: "Auto 1 dup",
      participants: makeParticipant("v1"),
    });
    assert.equal(r1Dup.skipped, true);
    assert.equal(r1Dup.snapshot.id, r1.snapshot.id);

    // Manual checkpoint with same content is NOT skipped
    const cp = await createSnapshotRecord({
      workspaceRoot: ws,
      kind: "checkpoint",
      trigger: "manual-checkpoint",
      label: "Checkpoint 1",
      participants: makeParticipant("v1"),
    });
    assert.equal(cp.skipped, false);

    // 2 more routine auto-saves + 1 safety guard
    await createSnapshotRecord({
      workspaceRoot: ws,
      kind: "auto",
      trigger: "file-saved",
      label: "Auto 2",
      participants: makeParticipant("v2"),
    });
    await createSnapshotRecord({
      workspaceRoot: ws,
      kind: "auto",
      trigger: "compile-success",
      label: "Auto 3",
      participants: makeParticipant("v3"),
    });
    const guard = await createSnapshotRecord({
      workspaceRoot: ws,
      kind: "auto",
      trigger: "before-delete",
      label: "Before Delete",
      participants: makeParticipant("v4"),
    });

    const listed = await listSnapshots(ws);
    assert.equal(listed.length, 5);

    const groups = groupTimelineEntries(listed);
    // Newest-first: [guard, auto-group(Auto3, Auto2), cp, Auto1]
    assert.equal(groups[0].type, "snapshot");
    if (groups[0].type === "snapshot") {
      assert.equal(groups[0].snapshot.id, guard.snapshot.id);
    }
    assert.equal(groups[1].type, "auto-group");
    if (groups[1].type === "auto-group") {
      assert.equal(groups[1].count, 2);
    }
    assert.equal(groups[2].type, "snapshot");
    assert.equal(groups[3].type, "snapshot");
  });

  it("prunes old auto-saves while never removing checkpoints or tags and garbage-collects unreferenced objects", async () => {
    const ws = await makeTempDir("paperpi-vh-prune-");
    const makeOne = (tagOrKind: "auto" | "checkpoint" | "tag", content: string) =>
      createSnapshotRecord({
        workspaceRoot: ws,
        kind: tagOrKind,
        trigger: tagOrKind === "auto" ? "file-saved" : "manual",
        label: content,
        tags: tagOrKind === "tag" ? ["v1.0"] : [],
        participants: [
          {
            meta: { id: "manuscript", label: "Manuscript Files" },
            capture: {
              state: { text: content },
              items: [{ id: "main.tex", title: "main.tex" }],
              assets: [
                {
                  key: "file:main.tex",
                  mimeType: "text/plain",
                  bytes: Buffer.from(content, "utf8"),
                },
              ],
            },
          },
        ],
      });

    const tagged = await makeOne("tag", "keep-tag-content");
    const cp = await makeOne("checkpoint", "keep-checkpoint-content");
    const oldAuto1 = await makeOne("auto", "ephemeral-auto-1");
    const oldAuto2 = await makeOne("auto", "ephemeral-auto-2");
    const latestAuto = await makeOne("auto", "latest-auto");

    // Backdate oldAuto1 and oldAuto2 into the same day > 7 days ago so one gets pruned
    const indexAbs = path.join(ws, ".paperpi", "history", "index.json");
    const index = JSON.parse(fs.readFileSync(indexAbs, "utf8")) as {
      version: 1;
      snapshots: Array<{ id: string; createdAt: string }>;
    };
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    for (const s of index.snapshots) {
      if (s.id === oldAuto1.snapshot.id || s.id === oldAuto2.snapshot.id) {
        s.createdAt = tenDaysAgo;
      }
    }
    fs.writeFileSync(indexAbs, JSON.stringify(index, null, 2), "utf8");

    const pruneRes = await pruneAutoSnapshots(ws);
    assert.equal(pruneRes.prunedCount, 1);
    assert.ok(pruneRes.deletedObjects >= 1);

    const remaining = await listSnapshots(ws);
    assert.ok(remaining.some((s) => s.id === tagged.snapshot.id));
    assert.ok(remaining.some((s) => s.id === cp.snapshot.id));
    assert.ok(remaining.some((s) => s.id === latestAuto.snapshot.id));

    // Tagged snapshot's object must still be readable after GC
    const tagManifest = JSON.parse(
      fs.readFileSync(
        path.join(ws, ".paperpi", "history", "snapshots", `${tagged.snapshot.id}.json`),
        "utf8",
      ),
    ) as { participants: { manuscript: { assets: Array<{ hash: string }> } } };
    const keptBlob = await readObject(
      ws,
      tagManifest.participants.manuscript.assets[0].hash,
    );
    assert.equal(Buffer.from(keptBlob!).toString("utf8"), "keep-tag-content");
  });

  it("computes section-aware LaTeX word-level inline diffs and builds valid ustar .tar.gz archives", () => {
    const prev = [
      "\\section{Introduction}",
      "Paper writing is iterative.",
      "\\section{Method}",
      "We propose a fast algorithm for graphs.",
      "",
    ].join("\n");
    const next = [
      "\\section{Introduction}",
      "Paper writing is iterative.",
      "\\section{Method}",
      "We propose a sparse routing algorithm for large graphs.",
      "",
    ].join("\n");

    const secMap = extractLatexSectionMap(next);
    assert.equal(secMap.get(4), "Method");

    const diff = diffTextFile("main.tex", prev, next);
    assert.equal(diff.status, "modified");
    assert.deepEqual(diff.affectedSections, ["Method"]);
    assert.equal(diff.addedLines, 1);
    assert.equal(diff.removedLines, 1);
    const addLine = diff.hunks[0].lines.find((l) => l.kind === "add");
    assert.ok(addLine?.segments?.some((s) => s.kind === "add" && s.text.includes("sparse")));

    const longPath =
      "figures/nested/deeply/structured/architecture/diagrams/experiment_overview_diagram_v2.svg";
    const tarGz = buildTarGz([
      { path: "main.tex", bytes: Buffer.from(next, "utf8") },
      { path: longPath, bytes: Buffer.from("<svg/>", "utf8") },
    ]);
    const parsed = parseUstarEntries(tarGz);
    assert.equal(parsed.length, 2);
    assert.ok(parsed.some((e) => e.name === "main.tex" && e.content.toString("utf8") === next));
    assert.ok(parsed.some((e) => e.name === longPath && e.content.toString("utf8") === "<svg/>"));
  });
});

describe("Version Hub End-to-End Integration & Cross-Plugin Chain", () => {
  it("stays strictly read-only on fresh workspace open without creating .paperpi/", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-vh-ro-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-vh-ro-agent-");
    const ws = await makeTempDir("paperpi-vh-ro-ws-");
    await fsp.writeFile(path.join(ws, "main.tex"), "\\documentclass{article}\n", "utf8");

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      assert.equal((await kernel.app.request("/api/p/version-hub/status")).status, 200);
      assert.equal((await kernel.app.request("/api/p/version-hub/snapshots")).status, 200);
      assert.equal((await kernel.app.request("/api/slots")).status, 200);
      assert.equal((await kernel.app.request("/api/p/quick-notes/status")).status, 200);
      assert.equal(fs.existsSync(path.join(ws, ".paperpi")), false);
    } finally {
      await kernel.shutdown();
    }
  });

  it("tags milestones, archives compiled PDF, exports clean .tar.gz, runs citation-guard pipe, and hides .paperpi/history from workspace tree", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-vh-tag-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-vh-tag-agent-");
    const ws = await makeTempDir("paperpi-vh-tag-ws-");
    await fsp.mkdir(path.join(ws, "figures"), { recursive: true });
    await fsp.mkdir(path.join(ws, "library"), { recursive: true });
    await fsp.mkdir(path.join(ws, ".paperpi", "build"), { recursive: true });

    await fsp.writeFile(
      path.join(ws, "main.tex"),
      "\\documentclass{article}\n\\begin{document}\nSee \\cite{ghost2099}.\n\\end{document}\n",
      "utf8",
    );
    await fsp.writeFile(path.join(ws, "main.aux"), "aux build junk\n", "utf8");
    await fsp.writeFile(path.join(ws, "figures", "arch.svg"), "<svg></svg>\n", "utf8");
    await fsp.writeFile(path.join(ws, "library", "ref.pdf"), "%PDF-1.4\nref\n", "utf8");
    await fsp.writeFile(
      path.join(ws, ".paperpi", "build", "main.pdf"),
      "%PDF-1.4\n%compiled-milestone\n",
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const tagRes = await kernel.app.request("/api/p/version-hub/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "tag",
          tag: "v1.0-draft",
          label: "First Draft",
        }),
      });
      assert.equal(tagRes.status, 201);
      const tagBody = (await tagRes.json()) as {
        snapshot: { id: string; tags: string[]; hasArchivedPdf?: boolean; warnings?: string[] };
        warnings: string[];
      };
      assert.ok(tagBody.snapshot.tags.includes("v1.0-draft"));
      assert.equal(tagBody.snapshot.hasArchivedPdf, true);
      assert.ok(
        tagBody.warnings.some((w) => w.includes("ghost2099")),
        "citation-guard should inject advisory warning on tag creation",
      );

      // Archived milestone PDF serves cleanly
      const pdfRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${tagBody.snapshot.id}/pdf`,
      );
      assert.equal(pdfRes.status, 200);
      assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
      assert.ok((await pdfRes.text()).includes("%compiled-milestone"));

      // Exported .tar.gz contains clean manuscript sources only
      const tarRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${tagBody.snapshot.id}/export.tar.gz`,
      );
      assert.equal(tarRes.status, 200);
      const tarBytes = new Uint8Array(await tarRes.arrayBuffer());
      const tarEntries = parseUstarEntries(tarBytes);
      const names = tarEntries.map((e) => e.name);
      assert.ok(names.includes("main.tex"));
      assert.ok(names.includes("figures/arch.svg"));
      assert.equal(names.some((n) => n.includes("main.aux")), false);
      assert.equal(names.some((n) => n.includes("library/")), false);
      assert.equal(names.some((n) => n.includes(".paperpi/")), false);

      // .paperpi/history is hidden from WorkspaceService file tree
      const filesRes = await kernel.app.request("/api/files");
      const filesText = await filesRes.text();
      assert.equal(filesText.includes("history"), false);
    } finally {
      await kernel.shutdown();
    }
  });

  it("freezes Quick Notes + PNG screenshots on auto before-delete and recovers a deleted note without touching v2 manuscript", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-vh-qn-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-vh-qn-agent-");
    const ws = await makeTempDir("paperpi-vh-qn-ws-");
    await fsp.mkdir(path.join(ws, "library"), { recursive: true });
    await fsp.writeFile(path.join(ws, "main.tex"), "\\section{Intro}\nv1 text\n", "utf8");
    await fsp.writeFile(path.join(ws, "library", "paper.pdf"), "%PDF-1.4\n", "utf8");

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      const capRes = await kernel.app.request("/api/p/quick-notes/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paperId: "paper",
          page: 4,
          imageBase64: TINY_PNG_DATA_URL,
          content: "Critical ablation derivation",
        }),
      });
      assert.equal(capRes.status, 201);
      const capBody = (await capRes.json()) as {
        note: { id: string; source: { imageAsset?: string } };
      };
      const noteId = capBody.note.id;
      const assetFile = capBody.note.source.imageAsset!;
      assert.ok(fs.existsSync(path.join(ws, ".paperpi", "notes", "assets", assetFile)));

      // Move manuscript forward to v2
      await fsp.writeFile(path.join(ws, "main.tex"), "\\section{Intro}\nv2 manuscript work\n", "utf8");

      // Delete the note WITHOUT creating a manual checkpoint first -> auto before-delete should protect it
      const delRes = await kernel.app.request(
        `/api/p/quick-notes/notes/${encodeURIComponent(noteId)}`,
        { method: "DELETE" },
      );
      assert.equal(delRes.status, 200);
      assert.equal(fs.existsSync(path.join(ws, ".paperpi", "notes", "assets", assetFile)), false);

      const snapsRes = await kernel.app.request("/api/p/version-hub/snapshots");
      const snapsBody = (await snapsRes.json()) as {
        snapshots: Array<{ id: string; trigger: string }>;
      };
      const safetySnap = snapsBody.snapshots.find((s) => s.trigger === "before-delete");
      assert.ok(safetySnap, "Deleting a note must automatically trigger a before-delete safety snapshot");

      const inspectRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${safetySnap.id}`,
      );
      assert.equal(inspectRes.status, 200);
      const inspected = (await inspectRes.json()) as {
        snapshot: {
          participants: {
            "quick-notes": {
              items: Array<{ id: string; assetKey?: string }>;
              assets: Array<{ key: string; hash: string }>;
            };
          };
        };
        statusesByParticipant: {
          "quick-notes": Record<string, { currentStatus: string }>;
        };
      };
      assert.equal(
        inspected.statusesByParticipant["quick-notes"][noteId].currentStatus,
        "deleted",
      );
      const archivedAsset = inspected.snapshot.participants["quick-notes"].assets[0];
      assert.ok(archivedAsset);

      // Archived PNG object still serves 200 even though deleted from .paperpi/notes/assets/
      const objRes = await kernel.app.request(
        `/api/p/version-hub/objects/${archivedAsset.hash}?mime=image/png`,
      );
      assert.equal(objRes.status, 200);
      assert.equal(objRes.headers.get("content-type"), "image/png");

      // Cherry-pick recover ONLY the note (with its PNG)
      const recRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${safetySnap.id}/recover-item`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: "quick-notes",
            itemId: noteId,
          }),
        },
      );
      assert.equal(recRes.status, 200);
      const recBody = (await recRes.json()) as { ok: boolean; recoveredId: string };
      assert.equal(recBody.ok, true);

      // Note & PNG asset restored, while v2 manuscript text remains intact!
      assert.ok(fs.existsSync(path.join(ws, ".paperpi", "notes", "assets", assetFile)));
      const notesAfter = (await (
        await kernel.app.request("/api/p/quick-notes/notes")
      ).json()) as { notes: Array<{ id: string; content: string }> };
      assert.equal(notesAfter.notes.length, 1);
      assert.equal(notesAfter.notes[0].content, "Critical ablation derivation");
      assert.equal(
        await fsp.readFile(path.join(ws, "main.tex"), "utf8"),
        "\\section{Intro}\nv2 manuscript work\n",
      );
    } finally {
      await kernel.shutdown();
    }
  });

  it("archives Literature Hub comments/replies, detects resolved & deleted status, and reopens/recovers with pagination-drift origin hint", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-vh-lit-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-vh-lit-agent-");
    const ws = await makeTempDir("paperpi-vh-lit-ws-");
    await fsp.mkdir(path.join(ws, "library"), { recursive: true });
    await fsp.writeFile(path.join(ws, "main.tex"), "\\section{Method}\nv1\n", "utf8");
    await fsp.writeFile(path.join(ws, "main.pdf"), "%PDF-1.4\n", "utf8");
    await fsp.writeFile(path.join(ws, "library", "sample.pdf"), "%PDF-1.4\n", "utf8");

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      // 1. Create manuscript comment + reply and library comment
      const mAnnRes = await kernel.app.request(
        "/api/p/literature-hub/papers/workspace-main/annotations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            page: 3,
            kind: "paragraph",
            rects: [{ x: 10, y: 20, width: 100, height: 30 }],
            text: "Table 2 shows 94.2% accuracy",
            note: "Clarify variance across 5 seeds",
            anchorLabel: "Section 4 · Method",
          }),
        },
      );
      assert.equal(mAnnRes.status, 201);
      const mAnn = ((await mAnnRes.json()) as { annotation: { id: string } }).annotation;

      await kernel.app.request(
        `/api/p/literature-hub/papers/workspace-main/annotations/${mAnn.id}/replies`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: "Will run 5-seed ablation", author: "Coauthor" }),
        },
      );

      const lAnnRes = await kernel.app.request(
        "/api/p/literature-hub/papers/sample/annotations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            page: 2,
            kind: "highlight",
            rects: [{ x: 15, y: 25, width: 60, height: 12 }],
            note: "Key baseline assumption",
          }),
        },
      );
      const lAnn = ((await lAnnRes.json()) as { annotation: { id: string } }).annotation;

      // 2. Tag v1.0-draft
      const tagRes = await kernel.app.request("/api/p/version-hub/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "tag", tag: "v1.0-draft" }),
      });
      const v1Id = ((await tagRes.json()) as { snapshot: { id: string } }).snapshot.id;

      // 3. In v2: edit main.tex, resolve manuscript comment, delete library comment
      await fsp.writeFile(path.join(ws, "main.tex"), "\\section{Method}\nv2 revised\n", "utf8");
      await kernel.app.request(
        `/api/p/literature-hub/papers/workspace-main/annotations/${mAnn.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resolved: true }),
        },
      );
      await kernel.app.request(
        `/api/p/literature-hub/papers/sample/annotations/${lAnn.id}`,
        { method: "DELETE" },
      );

      // 4. Inspect v1.0-draft -> statuses must show resolved & deleted
      const inspectRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${v1Id}`,
      );
      const inspected = (await inspectRes.json()) as {
        statusesByParticipant: {
          "literature-annotations": Record<string, { currentStatus: string }>;
        };
      };
      assert.equal(
        inspected.statusesByParticipant["literature-annotations"][mAnn.id].currentStatus,
        "resolved",
      );
      assert.equal(
        inspected.statusesByParticipant["literature-annotations"][lAnn.id].currentStatus,
        "deleted",
      );

      // 5. Recover & reopen manuscript comment -> preserves replies + adds pagination drift hint, keeps v2 main.tex
      const recM = await kernel.app.request(
        `/api/p/version-hub/snapshots/${v1Id}/recover-item`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: "literature-annotations",
            itemId: mAnn.id,
          }),
        },
      );
      assert.equal(recM.status, 200);

      const mList = (await (
        await kernel.app.request("/api/p/literature-hub/papers/workspace-main/annotations")
      ).json()) as {
        annotations: Array<{
          id: string;
          resolved?: boolean;
          anchorLabel?: string;
          replies?: Array<{ body: string }>;
        }>;
      };
      const reopened = mList.annotations.find((a) => a.id === mAnn.id)!;
      assert.equal(reopened.resolved, false);
      assert.equal(reopened.replies?.length, 1);
      assert.ok(reopened.anchorLabel?.includes("v1.0-draft"));
      assert.ok(reopened.anchorLabel?.includes("p.3"));
      assert.equal(
        await fsp.readFile(path.join(ws, "main.tex"), "utf8"),
        "\\section{Method}\nv2 revised\n",
      );

      // 6. Recover deleted library comment
      const recL = await kernel.app.request(
        `/api/p/version-hub/snapshots/${v1Id}/recover-item`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: "literature-annotations",
            itemId: lAnn.id,
          }),
        },
      );
      assert.equal(recL.status, 200);
      const lList = (await (
        await kernel.app.request("/api/p/literature-hub/papers/sample/annotations")
      ).json()) as { annotations: Array<{ id: string; note?: string }> };
      assert.equal(lList.annotations.length, 1);
      assert.equal(lList.annotations[0].note, "Key baseline assumption");
    } finally {
      await kernel.shutdown();
    }
  });

  it("performs domain-scoped restore with automatic before-restore safety checkpoint", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-vh-rest-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-vh-rest-agent-");
    const ws = await makeTempDir("paperpi-vh-rest-ws-");
    await fsp.writeFile(path.join(ws, "main.tex"), "v1 manuscript\n", "utf8");

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      await kernel.app.request("/api/p/quick-notes/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "v1 note" }),
      });

      const v1Res = await kernel.app.request("/api/p/version-hub/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "tag", tag: "v1" }),
      });
      const v1Id = ((await v1Res.json()) as { snapshot: { id: string } }).snapshot.id;

      // Advance to v2 with an extra file
      await fsp.writeFile(path.join(ws, "main.tex"), "v2 manuscript\n", "utf8");
      await fsp.writeFile(path.join(ws, "extra-v2.tex"), "extra section\n", "utf8");
      await kernel.app.request("/api/p/quick-notes/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "v2 new note" }),
      });

      // Verify diff_versions vs current before restoring
      const diffRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${v1Id}/diff?against=current`,
      );
      assert.equal(diffRes.status, 200);
      const diffBody = (await diffRes.json()) as {
        participants: { manuscript: { fileDiffs: Array<{ path: string; status: string }> } };
      };
      assert.ok(
        diffBody.participants.manuscript.fileDiffs.some(
          (d) => d.path === "main.tex" && d.status === "modified",
        ),
      );
      assert.ok(
        diffBody.participants.manuscript.fileDiffs.some(
          (d) => d.path === "extra-v2.tex" && d.status === "added",
        ),
      );

      // Restore ONLY manuscript domain with cleanExtra: true -> v2 new note must remain untouched!
      const restoreRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${v1Id}/restore`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            domains: ["manuscript"],
            cleanExtra: true,
            saveSafetyBackup: true,
          }),
        },
      );
      assert.equal(restoreRes.status, 200);
      const restoreBody = (await restoreRes.json()) as {
        ok: boolean;
        safetySnapshotId?: string;
      };
      assert.equal(restoreBody.ok, true);
      assert.ok(restoreBody.safetySnapshotId);

      assert.equal(await fsp.readFile(path.join(ws, "main.tex"), "utf8"), "v1 manuscript\n");
      assert.equal(fs.existsSync(path.join(ws, "extra-v2.tex")), false);
      const notesAfter = (await (
        await kernel.app.request("/api/p/quick-notes/notes")
      ).json()) as { notes: Array<{ content: string }> };
      assert.equal(notesAfter.notes.length, 2);

      // Can undo the restore via the auto before-restore safety snapshot
      const undoRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${restoreBody.safetySnapshotId}/restore`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            domains: ["manuscript"],
            saveSafetyBackup: false,
          }),
        },
      );
      assert.equal(undoRes.status, 200);
      assert.equal(await fsp.readFile(path.join(ws, "main.tex"), "utf8"), "v2 manuscript\n");
    } finally {
      await kernel.shutdown();
    }
  });

  it("supports Link 3 plugins, graceful plugin deactivation, Pi tools, and zh-CN i18n", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-vh-ext-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-vh-ext-agent-");
    const ws = await makeTempDir("paperpi-vh-ext-ws-");
    await fsp.mkdir(path.join(ws, ".paperpi", "plugins"), { recursive: true });
    await fsp.writeFile(path.join(ws, "main.tex"), "\\section{Intro}\nHello\n", "utf8");

    // Link 3 third-party plugin extending version-hub via slot, pipe, and service
    await fsp.writeFile(
      path.join(ws, ".paperpi", "plugins", "review-tracker.ts"),
      `import { definePaperPiSurface } from "paperpi/sdk";
let recoveredIds = [];
export const paperpi = definePaperPiSurface({
  manifest: { id: "review-tracker", name: "Review Tracker", version: "0.1.0", description: "Link 3 version participant" },
  enhances: "version-hub",
  setup(api, ctx) {
    api.contribute("version.participants", {
      id: "review-tracker",
      priority: 50,
      data: {
        id: "review-tracker",
        label: "Rebuttal Items",
        description: "Reviewer rebuttal checklist",
        serviceId: "version.participant.review-tracker",
        supportsItemRecovery: true,
      },
    });
    api.contribute("version.snapshot-actions", {
      id: "export-rebuttal",
      priority: 10,
      data: { label: "Export Rebuttal", route: "/api/p/review-tracker/export" },
    });
    api.contribute("version.compare-actions", {
      id: "ai-summary",
      priority: 10,
      data: { label: "Summarize Diff", route: "/api/p/review-tracker/summarize" },
    });
    api.pipe("version:before-save", (payload) => {
      if (payload.kind === "tag") {
        payload.description = ((payload.description || "") + " [tracked]").trim();
      }
      return payload;
    });
    api.provideService("version.participant.review-tracker", {
      async capture() {
        return {
          state: { items: [{ id: "r1", text: "Fix baseline plot" }] },
          items: [{ id: "r1", title: "Reviewer #2", body: "Fix baseline plot" }],
        };
      },
      async recoverItem(itemId) {
        recoveredIds.push(itemId);
        return { ok: true, message: "Recovered " + itemId, recoveredId: itemId };
      },
    });
    api.registerRoute("GET", "/service-check", async () => {
      const hub = ctx.getService("version.hub");
      const list = hub ? await hub.listSnapshots() : [];
      return { hasHub: Boolean(hub), count: list.length, recoveredIds };
    });
    api.registerRoute("POST", "/export", () => ({ ok: true, message: "Rebuttal exported" }));
    api.registerRoute("POST", "/summarize", () => ({ ok: true, message: "Summary ready" }));
  },
});
`,
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      // Check UI HTML surface & i18n script tags
      const uiHtmlRes = await kernel.app.request("/api/p/version-hub/ui/index.html");
      assert.equal(uiHtmlRes.status, 200);
      const uiHtml = await uiHtmlRes.text();
      assert.ok(uiHtml.includes("/api/surface-i18n.js"));
      assert.ok(uiHtml.includes("/api/surface-theme.js"));

      // Check zh-CN i18n merged for version-hub
      const ui = kernel.pluginHost.getUIContributions();
      assert.equal(ui.resolvedLocale?.textOverrides?.["History"], "版本历史");
      assert.equal(ui.resolvedLocale?.textOverrides?.["Version History"], "版本时光机");

      // Create a quick note and save checkpoint via Pi tool + tag via Pi tool
      await kernel.app.request("/api/p/quick-notes/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Note before disabling quick-notes" }),
      });

      const cpToolRes = await kernel.app.request("/api/pi-tools/save_checkpoint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "Pre-rebuttal CP" }),
      });
      assert.equal(cpToolRes.status, 200);

      const tagToolRes = await kernel.app.request("/api/pi-tools/tag_version", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tag: "rebuttal-v1", description: "Camera ready" }),
      });
      assert.equal(tagToolRes.status, 200);
      const tagToolBody = (await tagToolRes.json()) as {
        result: { snapshot: { id: string; description?: string; participantIds: string[] } };
      };
      const snapId = tagToolBody.result.snapshot.id;
      assert.ok(tagToolBody.result.snapshot.description?.includes("[tracked]"));
      assert.ok(tagToolBody.result.snapshot.participantIds.includes("review-tracker"));
      assert.ok(tagToolBody.result.snapshot.participantIds.includes("quick-notes"));

      // Test list_versions, diff_versions, GET /file, POST /tag, DELETE /tag/:tag
      const listTool = await kernel.app.request("/api/pi-tools/list_versions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "milestones" }),
      });
      assert.equal(listTool.status, 200);

      const diffTool = await kernel.app.request("/api/pi-tools/diff_versions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshotId: snapId, compareTo: "prev" }),
      });
      assert.equal(diffTool.status, 200);

      const archivedFileRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${snapId}/file?path=main.tex`,
      );
      assert.equal(archivedFileRes.status, 200);
      assert.ok((await archivedFileRes.text()).includes("\\section{Intro}"));

      const addTagRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${snapId}/tag`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tag: "extra-tag" }),
        },
      );
      assert.equal(addTagRes.status, 200);
      assert.ok(
        ((await addTagRes.json()) as { snapshot: { tags: string[] } }).snapshot.tags.includes(
          "extra-tag",
        ),
      );
      const rmTagRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${snapId}/tag/extra-tag`,
        { method: "DELETE" },
      );
      assert.equal(rmTagRes.status, 200);
      assert.equal(
        ((await rmTagRes.json()) as { snapshot: { tags: string[] } }).snapshot.tags.includes(
          "extra-tag",
        ),
        false,
      );

      // Inspect & recover Link 3 item via Pi tools
      const inspTool = await kernel.app.request("/api/pi-tools/inspect_version_items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshotId: snapId, participantId: "review-tracker" }),
      });
      assert.equal(inspTool.status, 200);

      const recTool = await kernel.app.request("/api/pi-tools/recover_version_item", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          snapshotId: snapId,
          participantId: "review-tracker",
          itemId: "r1",
        }),
      });
      assert.equal(recTool.status, 200);

      const svcCheck = (await (
        await kernel.app.request("/api/p/review-tracker/service-check")
      ).json()) as { hasHub: boolean; count: number; recoveredIds: string[] };
      assert.equal(svcCheck.hasHub, true);
      assert.equal(svcCheck.count, 2);
      assert.deepEqual(svcCheck.recoveredIds, ["r1"]);

      // Slots registered cleanly
      const snapDetail = (await (
        await kernel.app.request(`/api/p/version-hub/snapshots/${snapId}`)
      ).json()) as {
        slots: { snapshotActions: Array<{ id: string }>; compareActions: Array<{ id: string }> };
      };
      assert.equal(snapDetail.slots.snapshotActions[0]?.id, "export-rebuttal");
      assert.equal(snapDetail.slots.compareActions[0]?.id, "ai-summary");

      // Disable quick-notes -> version-hub STILL renders archived notes read-only without crashing
      await kernel.app.request("/api/plugins/quick-notes/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      const afterNotesOff = (await (
        await kernel.app.request(`/api/p/version-hub/snapshots/${snapId}`)
      ).json()) as {
        snapshot: { participants: { "quick-notes": { items: Array<{ body?: string }> } } };
        activeParticipants: string[];
      };
      assert.equal(afterNotesOff.activeParticipants.includes("quick-notes"), false);
      assert.equal(
        afterNotesOff.snapshot.participants["quick-notes"].items[0].body,
        "Note before disabling quick-notes",
      );

      // Disable version-hub -> clean teardown, 404 on routes, other plugins unaffected
      await kernel.app.request("/api/plugins/version-hub/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal((await kernel.app.request("/api/p/version-hub/status")).status, 404);
      assert.equal(
        kernel.pluginHost.getUIContributions().resolvedLocale?.textOverrides?.["History"],
        undefined,
      );
    } finally {
      await kernel.shutdown();
    }
  });

  it("archives and recovers box-select annotation PNG assets and resolves mainFile softly from compiler.service", async () => {
    process.env.PAPERPI_STATE_DIR = await makeTempDir("paperpi-vh-asset-state-");
    process.env.PI_CODING_AGENT_DIR = await makeTempDir("paperpi-vh-asset-agent-");
    const ws = await makeTempDir("paperpi-vh-asset-ws-");
    await fsp.mkdir(path.join(ws, ".paperpi", "build"), { recursive: true });
    await fsp.writeFile(path.join(ws, "main.tex"), "\\section{Main}\n", "utf8");
    await fsp.writeFile(path.join(ws, "paper.tex"), "\\section{Paper}\n", "utf8");
    await fsp.writeFile(path.join(ws, ".paperpi", "build", "main.pdf"), "%PDF-1.4\nMAIN_PDF\n", "utf8");
    await fsp.writeFile(path.join(ws, ".paperpi", "build", "paper.pdf"), "%PDF-1.4\nPAPER_PDF\n", "utf8");

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      workspaceRoot: ws,
      watch: false,
    });

    try {
      // Configure tectonic-compiler to use custom mainFile = "paper.tex"
      const setRes = await kernel.app.request("/api/plugins/tectonic-compiler/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mainFile: "paper.tex" }),
      });
      assert.equal(setRes.status, 200);

      // 1. Create region annotation with PNG screenshot asset
      const createAnnRes = await kernel.app.request(
        "/api/p/literature-hub/papers/workspace-paper/annotations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            page: 1,
            kind: "region",
            rects: [{ x: 10, y: 15, width: 80, height: 40 }],
            note: "Figure 1 zoom",
            imageBase64: TINY_PNG_DATA_URL,
          }),
        },
      );
      assert.equal(createAnnRes.status, 201);
      const ann = ((await createAnnRes.json()) as {
        annotation: { id: string; imageAsset?: string };
      }).annotation;
      assert.ok(ann.imageAsset);

      const originalAssetRes = await kernel.app.request(
        `/api/p/literature-hub/annotation-assets/${encodeURIComponent(ann.imageAsset)}`,
      );
      assert.equal(originalAssetRes.status, 200);
      const originalBytes = Buffer.from(await originalAssetRes.arrayBuffer());

      // 2. Tag milestone snapshot -> archives paper.pdf (not main.pdf) & annotation screenshot
      const tagRes = await kernel.app.request("/api/p/version-hub/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "tag", tag: "v-paper-assets" }),
      });
      assert.equal(tagRes.status, 201);
      const snapId = ((await tagRes.json()) as { snapshot: { id: string } }).snapshot.id;

      const snapPdfRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${snapId}/pdf`,
      );
      assert.equal(snapPdfRes.status, 200);
      assert.equal(await snapPdfRes.text(), "%PDF-1.4\nPAPER_PDF\n");

      // 3. Delete annotation (removes live PNG file too)
      const delRes = await kernel.app.request(
        `/api/p/literature-hub/papers/workspace-paper/annotations/${ann.id}`,
        { method: "DELETE" },
      );
      assert.equal(delRes.status, 200);
      assert.equal(
        (
          await kernel.app.request(
            `/api/p/literature-hub/annotation-assets/${encodeURIComponent(ann.imageAsset)}`,
          )
        ).status,
        404,
      );

      // 4. Recover deleted annotation -> restores PNG asset bytes identically
      const recRes = await kernel.app.request(
        `/api/p/version-hub/snapshots/${snapId}/recover-item`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: "literature-annotations",
            itemId: ann.id,
          }),
        },
      );
      assert.equal(recRes.status, 200);

      const recoveredAssetRes = await kernel.app.request(
        `/api/p/literature-hub/annotation-assets/${encodeURIComponent(ann.imageAsset)}`,
      );
      assert.equal(recoveredAssetRes.status, 200);
      const recoveredBytes = Buffer.from(await recoveredAssetRes.arrayBuffer());
      assert.deepEqual(recoveredBytes, originalBytes);
    } finally {
      await kernel.shutdown();
    }
  });
});
