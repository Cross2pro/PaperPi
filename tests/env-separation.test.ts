import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createPaperPiApp } from "../kernel/server.ts";
import { readRuntimeInfo } from "../kernel/runtime-info.ts";
import {
  createReleaseSnapshot,
  getCurrentReleaseId,
  listReleases,
  pinRelease,
  pruneReleases,
} from "../scripts/release-lib.mjs";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  for (const dir of tempDirs) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function withEnv(
  patch: Record<string, string | undefined>,
  fn: () => Promise<void> | void,
): Promise<void> {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(patch)) {
    prev[key] = process.env[key];
    if (patch[key] === undefined) delete process.env[key];
    else process.env[key] = patch[key];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of Object.keys(patch)) {
        if (prev[key] === undefined) delete process.env[key];
        else process.env[key] = prev[key];
      }
    });
}

describe("Dev / Release environment separation", () => {
  it("readRuntimeInfo exposes release.json metadata and dev/release env accurately", async () => {
    const fakeReleaseRoot = await makeTempDir("paperpi-rt-release-");
    const fakeStateDir = await makeTempDir("paperpi-rt-state-");
    await fsp.writeFile(
      path.join(fakeReleaseRoot, "package.json"),
      JSON.stringify({ name: "paperpi", version: "0.2.0" }),
    );
    await fsp.writeFile(
      path.join(fakeReleaseRoot, "release.json"),
      JSON.stringify({
        id: "v0.2.0-20261211-120000-abc1234",
        version: "0.2.0",
        label: "v0.2.0",
        commit: "abc1234",
        branch: "main",
        dirty: false,
        builtAt: "2026-12-11T12:00:00.000Z",
        note: "stable pin",
      }),
    );

    await withEnv(
      {
        PAPERPI_ENV: undefined,
        PORT: "3100",
        PAPERPI_STATE_DIR: fakeStateDir,
        PAPERPI_REMOTE_GATEWAY_PORT: "8790",
        PAPERPI_VITE_PORT: "5173",
      },
      () => {
        const rt = readRuntimeInfo(fakeReleaseRoot);
        assert.equal(rt.env, "release");
        assert.equal(rt.version, "0.2.0");
        assert.equal(rt.releaseId, "v0.2.0-20261211-120000-abc1234");
        assert.equal(rt.label, "v0.2.0");
        assert.equal(rt.commit, "abc1234");
        assert.equal(rt.port, 3100);
        assert.equal(rt.webPort, null);
        assert.equal(rt.gatewayPort, 8790);
        assert.equal(rt.stateDir, path.resolve(fakeStateDir));
        assert.equal(rt.appRoot, path.resolve(fakeReleaseRoot));
      },
    );

    await withEnv(
      {
        PAPERPI_ENV: "dev",
        PORT: "3001",
        PAPERPI_VITE_PORT: "5173",
        PAPERPI_REMOTE_GATEWAY_PORT: "8791",
        PAPERPI_STATE_DIR: fakeStateDir,
      },
      () => {
        const rt = readRuntimeInfo(path.resolve(import.meta.dirname, ".."));
        assert.equal(rt.env, "dev");
        assert.equal(rt.port, 3001);
        assert.equal(rt.webPort, 5173);
        assert.equal(rt.gatewayPort, 8791);
      },
    );
  });

  it("/api/health returns runtime metadata and remote-access respects env gateway port & disables Vite proxy in release mode", async () => {
    const stateDir = await makeTempDir("paperpi-env-state-");
    const agentDir = await makeTempDir("paperpi-env-agent-");

    // Start a dummy TCP server pretending to be a dev Vite server
    const dummyVite = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("vite-dev-server");
    });
    await new Promise<void>((resolve) =>
      dummyVite.listen(0, "127.0.0.1", () => resolve()),
    );
    const viteAddr = dummyVite.address();
    assert.ok(viteAddr && typeof viteAddr !== "string");

    try {
      await withEnv(
        {
          PAPERPI_ENV: "release",
          PAPERPI_DISABLE_VITE_PROXY: "1",
          PAPERPI_STATE_DIR: stateDir,
          PI_CODING_AGENT_DIR: agentDir,
          PAPERPI_REMOTE_GATEWAY_PORT: "8795",
          PAPERPI_VITE_PORT: String(viteAddr.port),
          PORT: "3100",
        },
        async () => {
          const kernel = await createPaperPiApp({ watch: false });
          try {
            const healthRes = await kernel.app.request("/api/health");
            assert.equal(healthRes.status, 200);
            const health = (await healthRes.json()) as {
              ok: boolean;
              runtime: { env: string; port: number; gatewayPort: number; stateDir: string };
            };
            assert.equal(health.ok, true);
            assert.equal(health.runtime.env, "release");
            assert.equal(health.runtime.port, 3100);
            assert.equal(health.runtime.gatewayPort, 8795);
            assert.equal(health.runtime.stateDir, path.resolve(stateDir));

            const statusRes = await kernel.app.request("/api/p/remote-access/status");
            assert.equal(statusRes.status, 200);
            const statusData = (await statusRes.json()) as {
              settings: { gatewayPort: number };
            };
            assert.equal(statusData.settings.gatewayPort, 8795);
          } finally {
            await kernel.shutdown();
          }
        },
      );
    } finally {
      await new Promise<void>((resolve) => dummyVite.close(() => resolve()));
    }
  });

  it("release snapshot creates immutable isolated copy, pins current, rolls back, and prunes safely", async () => {
    const fakeRepo = await makeTempDir("paperpi-fake-repo-");
    const releasesRoot = await makeTempDir("paperpi-releases-root-");

    await fsp.mkdir(path.join(fakeRepo, "kernel"), { recursive: true });
    await fsp.mkdir(path.join(fakeRepo, "plugins", "demo"), { recursive: true });
    await fsp.mkdir(path.join(fakeRepo, "sdk"), { recursive: true });
    await fsp.mkdir(path.join(fakeRepo, "sample-paper", ".paperpi", "build"), {
      recursive: true,
    });
    await fsp.writeFile(
      path.join(fakeRepo, "package.json"),
      JSON.stringify({ name: "paperpi", version: "0.1.0" }),
    );
    await fsp.writeFile(path.join(fakeRepo, "kernel", "server.ts"), "// v1\n");
    await fsp.writeFile(path.join(fakeRepo, "plugins", "demo", "index.ts"), "// p1\n");
    await fsp.writeFile(path.join(fakeRepo, "sdk", "index.ts"), "// sdk1\n");
    await fsp.writeFile(path.join(fakeRepo, "sample-paper", "main.tex"), "hello");
    await fsp.writeFile(
      path.join(fakeRepo, "sample-paper", ".paperpi", "build", "main.pdf"),
      "should-not-copy",
    );

    const buildStub = ({ outDir }: { outDir: string }) => {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, "index.html"), "<html>v-built</html>");
    };

    const r1 = createReleaseSnapshot({
      repoRoot: fakeRepo,
      releasesRoot,
      label: "v0.1.0",
      note: "first release",
      skipChecks: true,
      skipNodeModules: true,
      buildWebFn: buildStub,
      now: new Date("2026-12-11T10:00:00.000Z"),
      log: () => {},
    });

    assert.equal(getCurrentReleaseId(releasesRoot), r1.manifest.id);
    assert.equal(
      fs.readFileSync(path.join(r1.releaseDir, "dist", "web", "index.html"), "utf8"),
      "<html>v-built</html>",
    );
    assert.equal(
      fs.existsSync(path.join(r1.releaseDir, "sample-paper", "main.tex")),
      true,
    );
    assert.equal(
      fs.existsSync(path.join(r1.releaseDir, "sample-paper", ".paperpi")),
      false,
    );

    // Mutate source repo after release 1 — pinned release 1 must remain completely untouched
    await fsp.writeFile(path.join(fakeRepo, "kernel", "server.ts"), "// v2-mutated\n");
    assert.equal(
      fs.readFileSync(path.join(r1.releaseDir, "kernel", "server.ts"), "utf8"),
      "// v1\n",
    );

    const r2 = createReleaseSnapshot({
      repoRoot: fakeRepo,
      releasesRoot,
      label: "v0.1.1",
      skipChecks: true,
      skipNodeModules: true,
      buildWebFn: buildStub,
      now: new Date("2026-12-11T11:00:00.000Z"),
      log: () => {},
    });

    const r3 = createReleaseSnapshot({
      repoRoot: fakeRepo,
      releasesRoot,
      label: "v0.1.2",
      skipChecks: true,
      skipNodeModules: true,
      buildWebFn: buildStub,
      now: new Date("2026-12-11T12:00:00.000Z"),
      log: () => {},
    });

    assert.equal(getCurrentReleaseId(releasesRoot), r3.manifest.id);
    const listed = listReleases(releasesRoot);
    assert.equal(listed.length, 3);
    assert.equal(listed[0].id, r3.manifest.id);
    assert.equal(listed[0].isCurrent, true);

    // Roll back to previous (r2)
    const rolled = pinRelease(releasesRoot, "prev");
    assert.equal(rolled.id, r2.manifest.id);
    assert.equal(getCurrentReleaseId(releasesRoot), r2.manifest.id);

    // Prune keeping only 1 — must keep newest (r3) AND current (r2), removing only r1
    const pruned = pruneReleases(releasesRoot, { keep: 1 });
    assert.deepEqual(pruned.removed, [r1.manifest.id]);
    assert.equal(fs.existsSync(r2.releaseDir), true);
    assert.equal(fs.existsSync(r3.releaseDir), true);
    assert.equal(fs.existsSync(r1.releaseDir), false);
  });
});
