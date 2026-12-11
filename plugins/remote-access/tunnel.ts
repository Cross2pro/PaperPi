import { spawnSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

export type TunnelProvider =
  | "auto"
  | "cloudflared"
  | "localhost-run"
  | "pinggy"
  | "cloudflared-named"
  | "custom-cmd"
  | "lan-direct";

export type TunnelState = "stopped" | "starting" | "running" | "error";

export interface TunnelBinaryInfo {
  detected: boolean;
  path: string | null;
  version: string | null;
}

export interface TunnelStatusSnapshot {
  provider: TunnelProvider;
  activeProvider: TunnelProvider | null;
  state: TunnelState;
  publicUrl: string | null;
  lanUrls: string[];
  localGatewayUrl: string | null;
  error: string | null;
  logs: string[];
  startedAt: number | null;
}

const MAX_LOG_LINES = 80;
const QUICK_TUNNEL_TIMEOUT_MS = 20_000;
const SSH_TUNNEL_TIMEOUT_MS = 20_000;
const NAMED_TUNNEL_GRACE_MS = 3_000;
const CUSTOM_CMD_GRACE_MS = 2_500;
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

export function extractLocalhostRunUrl(line: string): string | null {
  const clean = stripAnsi(line).trim();
  if (!clean) return null;

  if (clean.startsWith("{")) {
    try {
      const parsed = JSON.parse(clean) as {
        data?: { address?: unknown };
      };
      const addr = parsed?.data?.address;
      if (
        typeof addr === "string" &&
        /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(addr.trim())
      ) {
        return `https://${addr.trim()}`;
      }
    } catch {
      // fall back to regex
    }
  }

  const m = /https:\/\/[a-z0-9.-]+\.lhr\.life\b/i.exec(clean);
  return m ? m[0] : null;
}

export function extractPinggyUrl(line: string): string | null {
  const clean = stripAnsi(line).trim();
  if (!clean) return null;
  const m =
    /https:\/\/[a-z0-9-]+\.(?:run\.pinggy-free\.link|free\.pinggy\.(?:net|link|online)|a\.free\.pinggy\.link)\b/i.exec(
      clean,
    );
  return m ? m[0] : null;
}

function detectBinary(
  candidates: string[],
  versionArgs: string[],
): TunnelBinaryInfo {
  let binPath: string | null = null;
  for (const c of candidates) {
    if (c.startsWith("/")) {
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
  const verRes = spawnSync(binPath, versionArgs, {
    encoding: "utf8",
    timeout: 3000,
  });
  const combined = `${verRes.stdout || ""}\n${verRes.stderr || ""}`.trim();
  if (combined) {
    version = combined.split(/\r?\n/)[0].trim() || null;
  }

  return { detected: true, path: binPath, version };
}

export function detectCloudflared(): TunnelBinaryInfo {
  return detectBinary(
    [
      "/opt/homebrew/bin/cloudflared",
      "/usr/local/bin/cloudflared",
      "/usr/bin/cloudflared",
      "cloudflared",
    ],
    ["--version"],
  );
}

export function detectSsh(): TunnelBinaryInfo {
  return detectBinary(
    ["/usr/bin/ssh", "/usr/local/bin/ssh", "ssh"],
    ["-V"],
  );
}

export function listLanAddresses(): string[] {
  const ifaces = os.networkInterfaces();
  const addrs: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      if (!entry.address || entry.address === "127.0.0.1") continue;
      addrs.push(entry.address);
    }
  }
  const rank = (ip: string) => {
    if (ip.startsWith("192.168.")) return 0;
    if (ip.startsWith("10.")) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    return 3;
  };
  return [...new Set(addrs)].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b),
  );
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

function killChildProcess(
  child: ChildProcess,
  signal: NodeJS.Signals,
  detached: boolean,
): void {
  if (detached && process.platform !== "win32" && typeof child.pid === "number") {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // fall through to direct kill
    }
  }
  try {
    child.kill(signal);
  } catch {
    // already dead
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TunnelManager {
  private provider: TunnelProvider = "auto";
  private activeProvider: TunnelProvider | null = null;
  private state: TunnelState = "stopped";
  private publicUrl: string | null = null;
  private lanUrls: string[] = [];
  private localGatewayUrl: string | null = null;
  private error: string | null = null;
  private logs: string[] = [];
  private startedAt: number | null = null;
  private child: ChildProcess | null = null;
  private childDetached = false;
  private stopRequested = false;
  private onUpdateCallback: ((snap: TunnelStatusSnapshot) => void) | null = null;
  private exitHandler: (() => void) | null = null;

  getSnapshot(): TunnelStatusSnapshot {
    return {
      provider: this.provider,
      activeProvider: this.activeProvider,
      state: this.state,
      publicUrl: this.publicUrl,
      lanUrls: [...this.lanUrls],
      localGatewayUrl: this.localGatewayUrl,
      error: this.error,
      logs: [...this.logs],
      startedAt: this.startedAt,
    };
  }

  private pushLog(rawLine: string, secret?: string): void {
    const stripped = stripAnsi(rawLine).trim();
    if (!stripped) return;

    let clean = redactSecrets(stripped, secret);
    if (clean.startsWith("{") && clean.includes("run.localhost.tunnel.")) {
      const lhrUrl = extractLocalhostRunUrl(clean);
      clean = lhrUrl
        ? `localhost.run registered: ${lhrUrl}`
        : "localhost.run tunnel event received";
    }

    this.logs.push(clean);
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
        killChildProcess(this.child, "SIGTERM", this.childDetached);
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
    customCommand?: string;
    onUpdate?: (snap: TunnelStatusSnapshot) => void;
  }): Promise<TunnelStatusSnapshot> {
    if (this.child || this.state === "running" || this.state === "starting") {
      await this.stop();
    }

    this.stopRequested = false;
    this.provider = opts.provider;
    this.activeProvider = null;
    this.state = "starting";
    this.publicUrl = null;
    this.error = null;
    this.logs = [];
    this.startedAt = null;
    this.onUpdateCallback = opts.onUpdate || null;
    this.localGatewayUrl = `http://127.0.0.1:${opts.localPort}`;
    this.lanUrls = listLanAddresses().map(
      (ip) => `http://${ip}:${opts.localPort}`,
    );

    if (opts.provider === "auto") {
      return this.startAutoChain(opts);
    }

    if (opts.provider === "cloudflared") {
      return this.startCloudflaredWithRetry(opts);
    }

    return this.startSingleProvider(opts.provider, opts);
  }

  private async startAutoChain(opts: {
    localPort: number;
    customPublicUrl?: string;
    tunnelToken?: string;
    customCommand?: string;
  }): Promise<TunnelStatusSnapshot> {
    const cf = detectCloudflared();
    const ssh = detectSsh();
    const candidates: Array<Exclude<TunnelProvider, "auto">> = [];
    if (cf.detected) candidates.push("cloudflared");
    if (ssh.detected) candidates.push("localhost-run", "pinggy");

    if (candidates.length === 0) {
      this.state = "error";
      this.error =
        "Neither cloudflared nor ssh was found. Install cloudflared/OpenSSH or switch to LAN / Direct Port mode.";
      this.pushLog(this.error);
      this.emitUpdate();
      throw new Error(this.error);
    }

    const errors: string[] = [];
    for (let i = 0; i < candidates.length; i++) {
      if (this.stopRequested) {
        throw new Error("Tunnel startup cancelled.");
      }
      const cand = candidates[i];
      this.pushLog(`Trying tunnel provider: ${cand}…`);
      this.state = "starting";
      this.error = null;
      this.emitUpdate();

      try {
        await this.startSingleProvider(cand, opts);
        this.provider = "auto";
        this.activeProvider = cand;
        this.emitUpdate();
        return this.getSnapshot();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${cand}: ${msg}`);
        if (this.stopRequested) {
          throw err;
        }
        if (i + 1 < candidates.length) {
          this.pushLog(
            `${cand} unavailable (${msg}); falling back to ${candidates[i + 1]}…`,
          );
        }
      }
    }

    this.provider = "auto";
    this.activeProvider = null;
    this.state = "error";
    this.error = `All public tunnel providers failed (${errors.join(" | ")})`;
    this.emitUpdate();
    throw new Error(this.error);
  }

  private async startCloudflaredWithRetry(opts: {
    localPort: number;
    customPublicUrl?: string;
  }): Promise<TunnelStatusSnapshot> {
    try {
      return await this.startSingleProvider("cloudflared", opts);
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
          return await this.startSingleProvider("cloudflared", opts);
        } catch (err2) {
          const msg2 = err2 instanceof Error ? err2.message : String(err2);
          if (isCloudflareRateLimitError(msg2)) {
            this.state = "error";
            this.error =
              "Cloudflare Quick Tunnel rate-limited (HTTP 429: trycloudflare.com Tunnelstore). Switch provider to 'Auto Public Tunnel' or 'localhost.run' / 'Pinggy.io' to bypass immediately.";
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

  private async startSingleProvider(
    targetProvider: Exclude<TunnelProvider, "auto">,
    opts: {
      localPort: number;
      customPublicUrl?: string;
      tunnelToken?: string;
      customCommand?: string;
    },
  ): Promise<TunnelStatusSnapshot> {
    if (targetProvider === "lan-direct") {
      this.activeProvider = "lan-direct";
      this.publicUrl =
        normalizeUrl(opts.customPublicUrl) ||
        this.lanUrls[0] ||
        this.localGatewayUrl;
      this.state = "running";
      this.startedAt = Date.now();
      this.pushLog(`LAN direct mode listening on ${this.publicUrl}`);
      this.emitUpdate();
      return this.getSnapshot();
    }

    if (targetProvider === "cloudflared") {
      const info = detectCloudflared();
      if (!info.detected || !info.path) {
        const msg =
          "cloudflared binary not found. Install via `brew install cloudflared` or switch provider.";
        this.state = "error";
        this.error = msg;
        this.pushLog(msg);
        this.emitUpdate();
        throw new Error(msg);
      }

      const snap = await this.spawnAndAwaitUrl({
        command: info.path,
        args: [
          "tunnel",
          "--no-autoupdate",
          "--url",
          `http://127.0.0.1:${opts.localPort}`,
        ],
        useShell: false,
        timeoutMs: QUICK_TUNNEL_TIMEOUT_MS,
        extractUrl: (line) => {
          const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i.exec(line);
          return m ? m[0] : null;
        },
        activeProvider: "cloudflared",
      });
      return snap;
    }

    if (targetProvider === "localhost-run") {
      const sshInfo = detectSsh();
      if (!sshInfo.detected || !sshInfo.path) {
        const msg = "OpenSSH client (`ssh`) not found for localhost.run tunnel.";
        this.state = "error";
        this.error = msg;
        this.pushLog(msg);
        this.emitUpdate();
        throw new Error(msg);
      }

      return this.spawnAndAwaitUrl({
        command: sshInfo.path,
        args: [
          "-T",
          "-o",
          "StrictHostKeyChecking=no",
          "-o",
          "UserKnownHostsFile=/dev/null",
          "-o",
          "ServerAliveInterval=30",
          "-o",
          "ConnectTimeout=10",
          "-o",
          "ExitOnForwardFailure=yes",
          "-o",
          "BatchMode=yes",
          "-R",
          `80:127.0.0.1:${opts.localPort}`,
          "nokey@localhost.run",
          "--",
          "--output",
          "json",
        ],
        useShell: false,
        timeoutMs: SSH_TUNNEL_TIMEOUT_MS,
        extractUrl: extractLocalhostRunUrl,
        activeProvider: "localhost-run",
      });
    }

    if (targetProvider === "pinggy") {
      const sshInfo = detectSsh();
      if (!sshInfo.detected || !sshInfo.path) {
        const msg = "OpenSSH client (`ssh`) not found for Pinggy.io tunnel.";
        this.state = "error";
        this.error = msg;
        this.pushLog(msg);
        this.emitUpdate();
        throw new Error(msg);
      }

      return this.spawnAndAwaitUrl({
        command: sshInfo.path,
        args: [
          "-T",
          "-p",
          "443",
          "-o",
          "StrictHostKeyChecking=no",
          "-o",
          "UserKnownHostsFile=/dev/null",
          "-o",
          "ServerAliveInterval=30",
          "-o",
          "ConnectTimeout=10",
          "-o",
          "ExitOnForwardFailure=yes",
          "-o",
          "BatchMode=yes",
          "-R",
          `0:127.0.0.1:${opts.localPort}`,
          "a.pinggy.io",
        ],
        useShell: false,
        timeoutMs: SSH_TUNNEL_TIMEOUT_MS,
        extractUrl: extractPinggyUrl,
        activeProvider: "pinggy",
      });
    }

    if (targetProvider === "cloudflared-named") {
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
      const token = opts.tunnelToken?.trim();
      if (!token) {
        const msg = "Named Cloudflare tunnel requires a Tunnel Token.";
        this.state = "error";
        this.error = msg;
        this.pushLog(msg);
        this.emitUpdate();
        throw new Error(msg);
      }

      return this.spawnAndAwaitReady({
        command: info.path,
        args: ["tunnel", "--no-autoupdate", "run", "--token", token],
        useShell: false,
        secret: token,
        graceMs: NAMED_TUNNEL_GRACE_MS,
        readyRegex: /Registered tunnel connection|Connection .* registered/i,
        fallbackUrl: normalizeUrl(opts.customPublicUrl),
        activeProvider: "cloudflared-named",
      });
    }

    // custom-cmd
    const rawCmd = opts.customCommand?.trim();
    if (!rawCmd) {
      const msg = "Custom tunnel command is empty.";
      this.state = "error";
      this.error = msg;
      this.pushLog(msg);
      this.emitUpdate();
      throw new Error(msg);
    }

    const expanded = rawCmd
      .replace(/\{\{port\}\}/g, String(opts.localPort))
      .replace(/\{\{url\}\}/g, `http://127.0.0.1:${opts.localPort}`);

    const shellCmd = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const shellArgs =
      process.platform === "win32" ? ["/c", expanded] : ["-c", expanded];

    return this.spawnAndAwaitReady({
      command: shellCmd,
      args: shellArgs,
      useShell: true,
      graceMs: CUSTOM_CMD_GRACE_MS,
      urlRegex:
        /https:\/\/(?!127\.0\.0\.1\b|localhost\b)[a-z0-9.-]+(?::\d+)?(?:\/[^\s"'<>]*)?/i,
      fallbackUrl: normalizeUrl(opts.customPublicUrl),
      activeProvider: "custom-cmd",
    });
  }

  private spawnAndAwaitUrl(opts: {
    command: string;
    args: string[];
    useShell: boolean;
    timeoutMs: number;
    extractUrl: (line: string) => string | null;
    activeProvider: TunnelProvider;
  }): Promise<TunnelStatusSnapshot> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const detached = opts.useShell && process.platform !== "win32";
      const child = spawn(opts.command, opts.args, {
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
        detached,
      });
      this.child = child;
      this.childDetached = detached;
      this.attachProcessExitCleanup();

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.state = "error";
        this.error = `Tunnel timed out after ${Math.round(opts.timeoutMs / 1000)}s waiting for public URL.`;
        this.pushLog(this.error);
        killChildProcess(child, "SIGTERM", detached);
        this.child = null;
        this.childDetached = false;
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
          this.activeProvider = opts.activeProvider;
          this.state = "running";
          this.startedAt = Date.now();
          this.emitUpdate();
          resolve(this.getSnapshot());
        }
      };

      const makeChunkHandler = (isStderr: boolean) => (chunk: Buffer) => {
        const str = chunk.toString("utf8");
        let buf = (isStderr ? stderrBuf : stdoutBuf) + str;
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
          this.error = `Failed to start tunnel: ${err.message}`;
          this.child = null;
          this.childDetached = false;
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
        this.childDetached = false;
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
    useShell: boolean;
    secret?: string;
    graceMs: number;
    readyRegex?: RegExp;
    urlRegex?: RegExp;
    fallbackUrl: string | null;
    activeProvider: TunnelProvider;
  }): Promise<TunnelStatusSnapshot> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const detached = opts.useShell && process.platform !== "win32";
      const child = spawn(opts.command, opts.args, {
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
        detached,
      });
      this.child = child;
      this.childDetached = detached;
      this.attachProcessExitCleanup();

      const markReady = (capturedUrl: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(graceTimer);
        this.publicUrl = capturedUrl || opts.fallbackUrl;
        this.activeProvider = opts.activeProvider;
        this.state = "running";
        this.startedAt = Date.now();
        this.emitUpdate();
        resolve(this.getSnapshot());
      };

      const graceTimer = setTimeout(() => {
        markReady(this.publicUrl);
      }, opts.graceMs);

      let stdoutBuf = "";
      let stderrBuf = "";
      const processLine = (rawLine: string) => {
        if (!rawLine.trim()) return;
        this.pushLog(rawLine, opts.secret);
        const clean = stripAnsi(rawLine);
        if (opts.urlRegex) {
          const m = opts.urlRegex.exec(clean);
          if (m) {
            markReady(m[0].replace(/\/+$/, ""));
            return;
          }
        }
        if (opts.readyRegex && opts.readyRegex.test(clean)) {
          markReady(opts.fallbackUrl);
        }
      };

      const makeChunkHandler = (isStderr: boolean) => (chunk: Buffer) => {
        const str = chunk.toString("utf8");
        let buf = (isStderr ? stderrBuf : stdoutBuf) + str;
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
          this.error = `Failed to start tunnel: ${err.message}`;
          this.child = null;
          this.childDetached = false;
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
        this.childDetached = false;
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
    const detached = this.childDetached;
    this.child = null;
    this.childDetached = false;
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
          killChildProcess(child, "SIGKILL", detached);
          finish();
        }, 2500);
        killChildProcess(child, "SIGTERM", detached);
      });
    }

    this.state = "stopped";
    this.activeProvider = null;
    this.publicUrl = null;
    this.lanUrls = [];
    this.localGatewayUrl = null;
    this.error = null;
    this.startedAt = null;
    this.emitUpdate();
  }
}
