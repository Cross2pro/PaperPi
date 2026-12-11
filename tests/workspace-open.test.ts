import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPaperPiApp } from "../kernel/server.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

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

describe("Open Project, Welcome State, Recent History, and Non-Intrusive Real Paper Mode", () => {
  it("boots in Welcome state, tracks/pins/closes recent projects, creates new paper projects, and reads multi-root papers cleanly", async () => {
    const stateDir = await makeTempDir("paperpi-state-open-");
    const agentDir = await makeTempDir("paperpi-agent-open-");
    process.env.PAPERPI_STATE_DIR = stateDir;
    process.env.PI_CODING_AGENT_DIR = agentDir;

    const parentDir = await makeTempDir("paperpi-projects-");
    const paperDir = path.join(parentDir, "real_iccv_paper");
    await fsp.mkdir(paperDir, { recursive: true });

    await fsp.writeFile(
      path.join(paperDir, "main.tex"),
      "\\documentclass{article}\n\\begin{document}\n\\section{Intro}\\label{sec:intro}\nHello \\cite{vaswani2017attention}.\n\\end{document}\n",
      "utf8",
    );
    await fsp.writeFile(
      path.join(paperDir, "supp.tex"),
      "\\documentclass{article}\n\\begin{document}\n\\section{Proofs}\nSupp text.\n\\end{document}\n",
      "utf8",
    );
    await fsp.writeFile(
      path.join(paperDir, "references.bib"),
      "@inproceedings{vaswani2017attention,\n  title={Attention Is All You Need},\n  author={Vaswani, Ashish},\n  year={2017}\n}\n",
      "utf8",
    );
    await fsp.writeFile(
      path.join(paperDir, "main.pdf"),
      "%PDF-1.4\n%fake main pdf\n%%EOF\n",
      "utf8",
    );

    const kernel = await createPaperPiApp({
      repoRoot: path.resolve(import.meta.dirname, ".."),
      watch: false,
    });

    try {
      // 1. Initial boot with no folder open starts in VS Code-style Welcome state
      const initialWsRes = await kernel.app.request("/api/workspace");
      assert.equal(initialWsRes.status, 200);
      const initialWs = (await initialWsRes.json()) as {
        hasWorkspace: boolean;
        workspaceRoot: string | null;
        samplePaperPath: string;
        recentWorkspaces: Array<{ path: string }>;
      };
      assert.equal(initialWs.hasWorkspace, false);
      assert.equal(initialWs.workspaceRoot, null);
      assert.ok(initialWs.samplePaperPath.endsWith("sample-paper"));
      assert.deepEqual(initialWs.recentWorkspaces, []);

      // Browse parent directory
      const browseRes = await kernel.app.request(
        `/api/fs/browse?dir=${encodeURIComponent(parentDir)}`,
      );
      assert.equal(browseRes.status, 200);
      const browseBody = (await browseRes.json()) as {
        entries: Array<{ name: string; hasTex: boolean; hasPdf: boolean }>;
      };
      const entry = browseBody.entries.find((e) => e.name === "real_iccv_paper");
      assert.ok(entry);
      assert.equal(entry.hasTex, true);
      assert.equal(entry.hasPdf, true);

      // Switch workspace
      const switchRes = await kernel.app.request("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: paperDir }),
      });
      assert.equal(switchRes.status, 200);
      const wsMeta = (await switchRes.json()) as {
        hasWorkspace: boolean;
        workspaceRoot: string;
        texEntrypoints: string[];
        activeMainFile: string;
        defaultOpenFile: string;
        rootPdfs: string[];
        recentWorkspaces: Array<{
          path: string;
          pinned?: boolean;
          texCount?: number;
          pdfCount?: number;
        }>;
      };
      assert.equal(wsMeta.hasWorkspace, true);
      assert.equal(wsMeta.workspaceRoot, paperDir);
      assert.deepEqual(wsMeta.texEntrypoints, ["main.tex", "supp.tex"]);
      assert.equal(wsMeta.activeMainFile, "main.tex");
      assert.equal(wsMeta.defaultOpenFile, "main.tex");
      assert.deepEqual(wsMeta.rootPdfs, ["main.pdf"]);
      const rec = wsMeta.recentWorkspaces.find((r) => r.path === paperDir);
      assert.ok(rec);
      assert.ok((rec.texCount ?? 0) >= 2);
      assert.ok((rec.pdfCount ?? 0) >= 1);

      // Single-file outline stays inside main.tex
      const outlineRes = await kernel.app.request(
        "/api/outline?file=main.tex&scope=file",
      );
      assert.equal(outlineRes.status, 200);
      const outlineBody = (await outlineRes.json()) as {
        outline: Array<{ title: string; file: string; line: number }>;
      };
      assert.equal(outlineBody.outline.length, 1);
      assert.equal(outlineBody.outline[0].file, "main.tex");
      assert.equal(outlineBody.outline[0].title, "Intro");

      // Pre-existing main.pdf is served immediately before running Tectonic
      const statusRes = await kernel.app.request("/api/p/tectonic-compiler/status");
      assert.equal(statusRes.status, 200);
      const statusBody = (await statusRes.json()) as {
        pdfReady: boolean;
        pdfSource: string;
      };
      assert.equal(statusBody.pdfReady, true);
      assert.equal(statusBody.pdfSource, "workspace");

      const pdfRes = await kernel.app.request("/api/p/tectonic-compiler/pdf");
      assert.equal(pdfRes.status, 200);
      assert.ok((await pdfRes.text()).startsWith("%PDF-1.4"));

      // Literature Hub lists manuscript main.pdf + bibtex without writing any files
      const papersRes = await kernel.app.request("/api/p/literature-hub/papers");
      assert.equal(papersRes.status, 200);
      const papersBody = (await papersRes.json()) as {
        papers: Array<{ id: string; source?: string; hasPdf: boolean; relPath?: string }>;
      };
      const ms = papersBody.papers.find((p) => p.source === "manuscript");
      assert.ok(ms);
      assert.equal(ms.relPath, "main.pdf");

      const readMsPdf = await kernel.app.request(
        `/api/p/literature-hub/papers/${encodeURIComponent(ms.id)}/pdf`,
      );
      assert.equal(readMsPdf.status, 200);
      assert.ok((await readMsPdf.text()).startsWith("%PDF-1.4"));

      // Zero pollution in paperDir from read-only open/browse/list
      assert.equal(fs.existsSync(path.join(paperDir, ".paperpi")), false);
      assert.equal(fs.existsSync(path.join(paperDir, "library")), false);

      // Pin recent workspace entry
      const pinRes = await kernel.app.request("/api/workspace/recent/pin", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: paperDir, pinned: true }),
      });
      assert.equal(pinRes.status, 200);
      const pinBody = (await pinRes.json()) as {
        recentWorkspaces: Array<{ path: string; pinned?: boolean }>;
      };
      assert.equal(
        pinBody.recentWorkspaces.find((r) => r.path === paperDir)?.pinned,
        true,
      );

      // Close folder -> returns to Welcome state without losing recentWorkspaces
      const closeRes = await kernel.app.request("/api/workspace/close", {
        method: "POST",
      });
      assert.equal(closeRes.status, 200);
      const closedBody = (await closeRes.json()) as {
        hasWorkspace: boolean;
        workspaceRoot: string | null;
        recentWorkspaces: Array<{ path: string }>;
      };
      assert.equal(closedBody.hasWorkspace, false);
      assert.equal(closedBody.workspaceRoot, null);
      assert.ok(closedBody.recentWorkspaces.some((r) => r.path === paperDir));

      // Create a new starter paper project
      const newRes = await kernel.app.request("/api/workspace/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parentDir,
          folderName: "fresh-icml-paper",
          title: "Fresh ICML Paper",
        }),
      });
      assert.equal(newRes.status, 201);
      const createdBody = (await newRes.json()) as {
        hasWorkspace: boolean;
        workspaceRoot: string;
        texEntrypoints: string[];
        recentWorkspaces: Array<{ path: string }>;
      };
      const expectedNewDir = path.join(parentDir, "fresh-icml-paper");
      assert.equal(createdBody.hasWorkspace, true);
      assert.equal(createdBody.workspaceRoot, expectedNewDir);
      assert.ok(fs.existsSync(path.join(expectedNewDir, "main.tex")));
      assert.ok(fs.existsSync(path.join(expectedNewDir, "references.bib")));
      const mainTex = await fsp.readFile(path.join(expectedNewDir, "main.tex"), "utf8");
      assert.ok(mainTex.includes("Fresh ICML Paper"));
      assert.ok(createdBody.recentWorkspaces.some((r) => r.path === expectedNewDir));

      // Remove a recent entry cleanly
      const delRes = await kernel.app.request("/api/workspace/recent", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: paperDir }),
      });
      assert.equal(delRes.status, 200);
      const delBody = (await delRes.json()) as {
        recentWorkspaces: Array<{ path: string }>;
      };
      assert.equal(
        delBody.recentWorkspaces.some((r) => r.path === paperDir),
        false,
      );
      assert.ok(delBody.recentWorkspaces.some((r) => r.path === expectedNewDir));
    } finally {
      await kernel.shutdown();
    }
  });
});
