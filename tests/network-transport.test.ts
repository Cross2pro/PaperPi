import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { serveFileResponse } from "../sdk/index.ts";
import { createPaperPiApp } from "../kernel/server.ts";

describe("Network Transport Primitives & Real-Time Probe", () => {
  it("serveFileResponse supports 200 streaming, ETag/304, HEAD, 206 Range, and 416", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-http-file-"));
    try {
      const samplePath = path.join(tmpDir, "sample.bin");
      const content = "0123456789abcdefghijklmnopqrstuvwxyz";
      await fsp.writeFile(samplePath, content, "utf8");

      const full = await serveFileResponse(samplePath, {
        request: new Request("http://localhost/sample.bin"),
        contentType: "application/octet-stream",
      });
      assert.equal(full.status, 200);
      assert.equal(full.headers.get("accept-ranges"), "bytes");
      const etag = full.headers.get("etag");
      assert.ok(etag && etag.startsWith('W/"'));
      assert.equal(await full.text(), content);

      const notMod = await serveFileResponse(samplePath, {
        request: new Request("http://localhost/sample.bin", {
          headers: { "If-None-Match": etag! },
        }),
        contentType: "application/octet-stream",
      });
      assert.equal(notMod.status, 304);

      const head = await serveFileResponse(samplePath, {
        request: new Request("http://localhost/sample.bin", { method: "HEAD" }),
        contentType: "application/octet-stream",
      });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get("content-length"), String(content.length));
      assert.equal(await head.text(), "");

      const partial = await serveFileResponse(samplePath, {
        request: new Request("http://localhost/sample.bin", {
          headers: { Range: "bytes=4-9" },
        }),
        contentType: "application/octet-stream",
      });
      assert.equal(partial.status, 206);
      assert.equal(
        partial.headers.get("content-range"),
        `bytes 4-9/${content.length}`,
      );
      assert.equal(await partial.text(), "456789");

      const invalid = await serveFileResponse(samplePath, {
        request: new Request("http://localhost/sample.bin", {
          headers: { Range: "bytes=999-1000" },
        }),
        contentType: "application/octet-stream",
      });
      assert.equal(invalid.status, 416);
      assert.equal(
        invalid.headers.get("content-range"),
        `bytes */${content.length}`,
      );
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("kernel serves /api/ping, /api/surface-events.js with ETag/304, br/gzip compression, and Range on /api/raw", async () => {
    const tmpWs = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-net-ws-"));
    const tmpRepo = await fsp.mkdtemp(path.join(os.tmpdir(), "paperpi-net-repo-"));
    await fsp.mkdir(path.join(tmpRepo, "plugins"), { recursive: true });
    const fakePdf = "%PDF-1.4\n" + "A".repeat(4096) + "\n%%EOF\n";
    await fsp.writeFile(path.join(tmpWs, "paper.pdf"), fakePdf, "utf8");

    const kernel = await createPaperPiApp({
      repoRoot: tmpRepo,
      workspaceRoot: tmpWs,
      watch: false,
    });

    try {
      // 1. /api/ping (local & remote header passthrough)
      const pingLocal = await kernel.app.request("/api/ping");
      assert.equal(pingLocal.status, 200);
      const localJson = (await pingLocal.json()) as {
        ok: boolean;
        serverTs: number;
        remote: boolean;
        tunnelProtocol: string | null;
      };
      assert.equal(localJson.ok, true);
      assert.equal(localJson.remote, false);
      assert.equal(localJson.tunnelProtocol, null);
      assert.equal(typeof localJson.serverTs, "number");

      const pingRemote = await kernel.app.request("/api/ping", {
        headers: {
          "x-paperpi-remote": "1",
          "x-paperpi-tunnel-protocol": "http2",
        },
      });
      const remoteJson = (await pingRemote.json()) as {
        remote: boolean;
        tunnelProtocol: string | null;
      };
      assert.equal(remoteJson.remote, true);
      assert.equal(remoteJson.tunnelProtocol, "http2");

      // 2. /api/surface-events.js with ETag + 304 + Brotli compression
      const evScriptRes = await kernel.app.request("/api/surface-events.js", {
        headers: { "Accept-Encoding": "br, gzip" },
      });
      assert.equal(evScriptRes.status, 200);
      const scriptEtag = evScriptRes.headers.get("etag");
      assert.ok(scriptEtag);
      assert.equal(evScriptRes.headers.get("content-encoding"), "br");
      const decompressed = zlib
        .brotliDecompressSync(Buffer.from(await evScriptRes.arrayBuffer()))
        .toString("utf8");
      assert.ok(decompressed.includes("window.PaperPiEvents"));

      const evScript304 = await kernel.app.request("/api/surface-events.js", {
        headers: { "If-None-Match": scriptEtag! },
      });
      assert.equal(evScript304.status, 304);

      // 3. /api/raw Range (206) without compressing application/pdf
      const rawRange = await kernel.app.request("/api/raw?path=paper.pdf", {
        headers: {
          Range: "bytes=0-7",
          "Accept-Encoding": "br, gzip",
        },
      });
      assert.equal(rawRange.status, 206);
      assert.equal(rawRange.headers.get("content-encoding"), null);
      assert.equal(await rawRange.text(), "%PDF-1.4");
    } finally {
      await kernel.shutdown();
      await fsp.rm(tmpWs, { recursive: true, force: true });
      await fsp.rm(tmpRepo, { recursive: true, force: true });
    }
  });
});
