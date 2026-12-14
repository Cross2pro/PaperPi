import { spawnSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";

export type TunnelProvider = "cloudflared-named" | "cloudflared";

export type TunnelProtocol = "auto" | "http2" | "quic";

export type TunnelState = "stopped" | "starting" | "running" | "error";

export interface TunnelBinaryInfo {
  detected: boolean;
  path: string | null;
  version: string | null;
}

export interface TunnelStatusSnapshot {
  provider: TunnelProvider;
  state: TunnelState;
  publicUrl: string | null;
  localGatewayUrl: string | null;
  error: string | null;
  logs: string[];
  startedAt: number | null;
}

const MAX_LOG_LINES = 80;
const QUICK_TUNNEL_TIMEOUT_MS = 20_000;
const NAMED_TUNNEL_GRACE_MS = 3_000;
const CLOUDFLARED_RETRY_DELAY_MS = 1_500;

export function stripAnsi(input: string): string {
  return input
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\r/g, "");
}

export function isCloudflareRateLimitError(text: string): boolean {
  return /\bstatus\s+429\b|Tunnelstore request failed|Too Many Requests/i.test(
    text,
  );
}

export function extractCloudflareToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const tokenFlagMatch = /--token(?:=|\s+)["']?([^\s"']+)["']?/i.exec(trimmed);
  if (tokenFlagMatch?.[1]) {
    return tokenFlagMatch[1].trim();
  }

  const installMatch = /\bservice\s+install\s+["']?([^\s"']+)["']?/i.exec(
    trimmed,
  );
  if (installMatch?.[1]) {
    return installMatch[1].trim();
  }

  return trimmed.replace(/^["']+|["']+$/g, "").replace(/\s+/g, "");
}

export function maskTunnelToken(token: string): string {
  const clean = token.trim();
  if (!clean) return "";
  if (clean.length <= 10) return "••••";
  return `${clean.slice(0, 6)}••••${clean.slice(-4)}`;
}

export function isMaskedTokenPlaceholder(raw: string): boolean {
  return raw.includes("•••");
}

export function detectCloudflared(): TunnelBinaryInfo {
  const envBin = process.env.PAPERPI_CLOUDFLARED_BIN?.trim();
  const candidates = [
    ...(envBin ? [envBin] : []),
    "/opt/homebrew/bin/cloudflared",
    "/usr/local/bin/cloudflared",
    "/usr/bin/cloudflared",
    "cloudflared",
  ];

  let binPath: string | null = null;
  for (const c of candidates) {
    if (c.includes("/") || c.includes("\\")) {
      if (fs.existsSync(c)) {
        binPath = c;
        break;
      }
      continue;
    }
    const lookupCmd = process.platform === "win32" ? "where" : "which";
    const lookup = spawnSync(lookupCmd, [c], {
      encoding: "utf8",
      timeout: 2000,
    });
    if (lookup.status === 0 && lookup.stdout?.trim()) {
      binPath = lookup.stdout.trim().split(/\r?\n/)[0];
      break;
    }
  }

  if (!binPath) {
    return { detected: false, path: null, version: null };
  }

  let version: string | null = null;
  const verRes = spawnSync(binPath, ["--version"], {
    encoding: "utf8",
    timeout: 3000,
  });
  const combined = `${verRes.stdout || ""}\n${verRes.stderr || ""}`.trim();
  if (combined) {
    version = combined.split(/\r?\n/)[0].trim() || null;
  }

  return { detected: true, path: binPath, version };
}

function normalizeUrl(raw: string | undefined): string | null {
  const s = raw?.trim();
  if (!s) return null;
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function redactSecrets(line: string, token?: string): string {
  let out = line.replace(/(--token(?:=|\s+))([^\s"']+)/gi, "$1[REDACTED]");
  if (token && token.length >= 6) {
    out = out.split(token).join("[REDACTED]");
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TunnelManager {
  private provider: TunnelProvider = "cloudflared-named";
  private state: TunnelState = "stopped";
  private publicUrl: string | null = null;
  private localGatewayUrl: string | null = null;
  private error: string | null = null;
  private logs: string[] = [];
  private startedAt: number | null = null;
  private child: ChildProcess | null = null;
  private stopRequested = false;
  private onUpdateCallback: ((snap: TunnelStatusSnapshot) => void) | null = null;
  private exitHandler: (() => void) | null = null;

  getSnapshot(): TunnelStatusSnapshot {
    return {
      provider: this.provider,
      state: this.state,
      publicUrl: this.publicUrl,
      localGatewayUrl: this.localGatewayUrl,
      error: this.error,
      logs: [...this.logs],
      startedAt: this.startedAt,
    };
  }

  private pushLog(rawLine: string, secret?: string): void {
    const stripped = stripAnsi(rawLine).trim();
    if (!stripped) return;
    this.logs.push(redactSecrets(stripped, secret));
    if (this.logs.length > MAX_LOG_LINES) {
      this.logs.splice(0, this.logs.length - MAX_LOG_LINES);
    }
  }

  private emitUpdate(): void {
    this.onUpdateCallback?.(this.getSnapshot());
  }

  private attachProcessExitCleanup(): void {
    this.detachProcessExitCleanup();
    this.exitHandler = () => {
      if (this.child) {
        try {
          this.child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
    };
    process.once("exit", this.exitHandler);
  }

  private detachProcessExitCleanup(): void {
    if (this.exitHandler) {
      process.off("exit", this.exitHandler);
      this.exitHandler = null;
    }
  }

  async start(opts: {
    provider: TunnelProvider;
    localPort: number;
    customPublicUrl?: string;
    tunnelToken?: string;
    protocol?: TunnelProtocol;
    onUpdate?: (snap: TunnelStatusSnapshot) => void;
  }): Promise<TunnelStatusSnapshot> {
    if (this.child || this.state === "running" || this.state === "starting") {
      await this.stop();
    }

    this.stopRequested = false;
    this.provider = opts.provider;
    this.state = "starting";
    this.publicUrl = null;
    this.error = null;
    this.logs = [];
    this.startedAt = null;
    this.onUpdateCallback = opts.onUpdate || null;
    this.localGatewayUrl = `http://127.0.0.1:${opts.localPort}`;

    if (opts.provider === "cloudflared") {
      return this.startQuickTunnelWithRetry(opts);
    }

    return this.startNamedTunnel(opts);
  }

  private async startNamedTunnel(opts: {
    localPort: number;
    customPublicUrl?: string;
    tunnelToken?: string;
    protocol?: TunnelProtocol;
  }): Promise<TunnelStatusSnapshot> {
    const info = detectCloudflared();
    if (!info.detected || !info.path) {
      const msg =
        "cloudflared binary not found. Install via `brew install cloudflared`.";
      this.state = "error";
      this.error = msg;
      this.pushLog(msg);
      this.emitUpdate();
      throw new Error(msg);
    }

    const token = extractCloudflareToken(opts.tunnelToken || "");
    if (!token) {
      const msg = "Cloudflare Named Tunnel requires a valid Tunnel Token.";
      this.state = "error";
      this.error = msg;
      this.pushLog(msg);
      this.emitUpdate();
      throw new Error(msg);
    }

    const args = ["tunnel", "--no-autoupdate"];
    if (opts.protocol && opts.protocol !== "auto") {
      args.push("--protocol", opts.protocol);
    }
    args.push("run", "--token", token);

    return this.spawnAndAwaitReady({
      command: info.path,
      args,
      secret: token,
      graceMs: NAMED_TUNNEL_GRACE_MS,
      readyRegex: /Registered tunnel connection|Connection .* registered/i,
      fallbackUrl: normalizeUrl(opts.customPublicUrl),
    });
  }

  private async startQuickTunnelWithRetry(opts: {
    localPort: number;
    protocol?: TunnelProtocol;
  }): Promise<TunnelStatusSnapshot> {
    try {
      return await this.startQuickTunnelOnce(opts.localPort, opts.protocol);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.stopRequested && isCloudflareRateLimitError(msg)) {
        this.pushLog("Cloudflare returned HTTP 429, retrying once in 1.5s…");
        this.state = "starting";
        this.error = null;
        this.emitUpdate();
        await sleep(CLOUDFLARED_RETRY_DELAY_MS);
        if (this.stopRequested) {
          throw new Error("Tunnel startup cancelled.");
        }
        try {
          return await this.startQuickTunnelOnce(opts.localPort, opts.protocol);
        } catch (err2) {
          const msg2 = err2 instanceof Error ? err2.message : String(err2);
          if (isCloudflareRateLimitError(msg2)) {
            this.state = "error";
            this.error =
              "Cloudflare Quick Tunnel rate-limited (HTTP 429: trycloudflare.com Tunnelstore). Please use Cloudflare Named Tunnel instead.";
            this.pushLog(this.error);
            this.emitUpdate();
            throw new Error(this.error);
          }
          throw err2;
        }
      }
      throw err;
    }
  }

  private startQuickTunnelOnce(
    localPort: number,
    protocol?: TunnelProtocol,
  ): Promise<TunnelStatusSnapshot> {
    const info = detectCloudflared();
    if (!info.detected || !info.path) {
      const msg =
        "cloudflared binary not found. Install via `brew install cloudflared`.";
      this.state = "error";
      this.error = msg;
      this.pushLog(msg);
      this.emitUpdate();
      return Promise.reject(new Error(msg));
    }

    const args = ["tunnel", "--no-autoupdate"];
    if (protocol && protocol !== "auto") {
      args.push("--protocol", protocol);
    }
    args.push("--url", `http://127.0.0.1:${localPort}`);

    return this.spawnAndAwaitUrl({
      command: info.path,
      args,
      timeoutMs: QUICK_TUNNEL_TIMEOUT_MS,
      extractUrl: (line) => {
        const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i.exec(line);
        return m ? m[0] : null;
      },
    });
  }

  private spawnAndAwaitUrl(opts: {
    command: string;
    args: string[];
    timeoutMs: number;
    extractUrl: (line: string) => string | null;
  }): Promise<TunnelStatusSnapshot> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const child = spawn(opts.command, opts.args, {
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
      });
      this.child = child;
      this.attachProcessExitCleanup();

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.state = "error";
        this.error = `Tunnel timed out after ${Math.round(opts.timeoutMs / 1000)}s waiting for public URL.`;
        this.pushLog(this.error);
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        this.child = null;
        this.detachProcessExitCleanup();
        this.emitUpdate();
        reject(new Error(this.error));
      }, opts.timeoutMs);

      let stdoutBuf = "";
      let stderrBuf = "";
      const processLine = (rawLine: string) => {
        if (!rawLine.trim()) return;
        this.pushLog(rawLine);
        const extracted = opts.extractUrl(rawLine);
        if (extracted && !settled) {
          settled = true;
          clearTimeout(timer);
          this.publicUrl = extracted.replace(/\/+$/, "");
          this.state = "running";
          this.startedAt = Date.now();
          this.emitUpdate();
          resolve(this.getSnapshot());
        }
      };

      const makeChunkHandler = (isStderr: boolean) => (chunk: Buffer) => {
        const str = chunk.toString("utf8");
        const buf = (isStderr ? stderrBuf : stdoutBuf) + str;
        const lines = buf.split("\n");
        const tail = lines.pop() ?? "";
        if (isStderr) stderrBuf = tail;
        else stdoutBuf = tail;
        for (const line of lines) {
          processLine(line);
        }
      };

      child.stdout?.on("data", makeChunkHandler(false));
      child.stderr?.on("data", makeChunkHandler(true));

      child.on("error", (err) => {
        this.pushLog(`spawn error: ${err.message}`);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.state = "error";
          this.error = `Failed to start cloudflared: ${err.message}`;
          this.child = null;
          this.detachProcessExitCleanup();
          this.emitUpdate();
          reject(new Error(this.error));
        }
      });

      child.on("exit", (code, signal) => {
        if (stdoutBuf.trim()) processLine(stdoutBuf);
        if (stderrBuf.trim()) processLine(stderrBuf);
        stdoutBuf = "";
        stderrBuf = "";

        this.child = null;
        this.detachProcessExitCleanup();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          const tail = this.logs.slice(-3).join(" | ");
          this.state = this.stopRequested ? "stopped" : "error";
          this.error = this.stopRequested
            ? null
            : `Tunnel exited prematurely (code=${code ?? "null"}, signal=${signal ?? "null"})${tail ? `: ${tail}` : ""}`;
          this.emitUpdate();
          reject(new Error(this.error || "Tunnel stopped during startup"));
          return;
        }
        if (!this.stopRequested && this.state === "running") {
          this.state = "error";
          this.error = `Tunnel process exited unexpectedly (code=${code ?? "null"})`;
          this.emitUpdate();
        }
      });
    });
  }

  private spawnAndAwaitReady(opts: {
    command: string;
    args: string[];
    secret?: string;
    graceMs: number;
    readyRegex: RegExp;
    fallbackUrl: string | null;
  }): Promise<TunnelStatusSnapshot> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const child = spawn(opts.command, opts.args, {
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
      });
      this.child = child;
      this.attachProcessExitCleanup();

      const markReady = () => {
        if (settled) return;
        settled = true;
        clearTimeout(graceTimer);
        this.publicUrl = opts.fallbackUrl;
        this.state = "running";
        this.startedAt = Date.now();
        this.emitUpdate();
        resolve(this.getSnapshot());
      };

      const graceTimer = setTimeout(markReady, opts.graceMs);

      let stdoutBuf = "";
      let stderrBuf = "";
      const processLine = (rawLine: string) => {
        if (!rawLine.trim()) return;
        this.pushLog(rawLine, opts.secret);
        const clean = stripAnsi(rawLine);
        if (opts.readyRegex.test(clean)) {
          markReady();
        }
      };

      const makeChunkHandler = (isStderr: boolean) => (chunk: Buffer) => {
        const str = chunk.toString("utf8");
        const buf = (isStderr ? stderrBuf : stdoutBuf) + str;
        const lines = buf.split("\n");
        const tail = lines.pop() ?? "";
        if (isStderr) stderrBuf = tail;
        else stdoutBuf = tail;
        for (const line of lines) {
          processLine(line);
        }
      };

      child.stdout?.on("data", makeChunkHandler(false));
      child.stderr?.on("data", makeChunkHandler(true));

      child.on("error", (err) => {
        this.pushLog(`spawn error: ${err.message}`, opts.secret);
        if (!settled) {
          settled = true;
          clearTimeout(graceTimer);
          this.state = "error";
          this.error = `Failed to start cloudflared: ${err.message}`;
          this.child = null;
          this.detachProcessExitCleanup();
          this.emitUpdate();
          reject(new Error(this.error));
        }
      });

      child.on("exit", (code, signal) => {
        if (stdoutBuf.trim()) processLine(stdoutBuf);
        if (stderrBuf.trim()) processLine(stderrBuf);
        stdoutBuf = "";
        stderrBuf = "";

        this.child = null;
        this.detachProcessExitCleanup();
        if (!settled) {
          settled = true;
          clearTimeout(graceTimer);
          const tail = this.logs.slice(-3).join(" | ");
          this.state = this.stopRequested ? "stopped" : "error";
          this.error = this.stopRequested
            ? null
            : `Tunnel exited prematurely (code=${code ?? "null"}, signal=${signal ?? "null"})${tail ? `: ${tail}` : ""}`;
          this.emitUpdate();
          reject(new Error(this.error || "Tunnel stopped during startup"));
          return;
        }
        if (!this.stopRequested && this.state === "running") {
          this.state = "error";
          this.error = `Tunnel process exited unexpectedly (code=${code ?? "null"})`;
          this.emitUpdate();
        }
      });
    });
  }

  async stop(): Promise<void> {
    this.stopRequested = true;
    const child = this.child;
    this.child = null;
    this.detachProcessExitCleanup();

    if (child && child.exitCode === null && !child.killed) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(killTimer);
          resolve();
        };
        child.once("exit", finish);
        const killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          finish();
        }, 2500);
        try {
          child.kill("SIGTERM");
        } catch {
          finish();
        }
      });
    }

    this.state = "stopped";
    this.publicUrl = null;
    this.localGatewayUrl = null;
    this.error = null;
    this.startedAt = null;
    this.emitUpdate();
  }
}
