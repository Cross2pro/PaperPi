import crypto from "node:crypto";

export const DEFAULT_CODE_TTL_MINUTES = 10;
export const DEFAULT_SESSION_TTL_MINUTES = 120;
export const COOKIE_NAME = "__paperpi_remote_session";

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // 32 unambiguous chars
const RATE_LIMIT_MAX_ATTEMPTS = 5;
const RATE_LIMIT_WINDOW_MS = 5 * 60_000;
const PRUNE_GRACE_MS = 2 * 60 * 60_000;

export interface AuthCodeRecord {
  id: string;
  code: string;
  codeHash: Buffer;
  label: string;
  ttlMinutes: number;
  createdAt: number;
  expiresAt: number;
  maxUses: number | null;
  usedCount: number;
  revoked: boolean;
}

export type AuthCodeStatus = "active" | "expired" | "revoked" | "exhausted";

export interface AuthCodePublicView {
  id: string;
  code: string;
  label: string;
  ttlMinutes: number;
  createdAt: number;
  expiresAt: number;
  remainingMs: number;
  maxUses: number | null;
  usedCount: number;
  status: AuthCodeStatus;
}

export interface RemoteSessionRecord {
  id: string;
  tokenHash: string;
  codeId: string;
  codeLabel: string;
  ip: string;
  userAgent: string;
  deviceLabel: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  revoked: boolean;
}

export interface RemoteSessionPublicView {
  id: string;
  codeId: string;
  codeLabel: string;
  ip: string;
  userAgent: string;
  deviceLabel: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  remainingMs: number;
  active: boolean;
  revoked: boolean;
}

export type VerifyCodeErrorCode =
  | "RATE_LIMITED"
  | "CODE_INVALID"
  | "CODE_EXPIRED"
  | "CODE_REVOKED"
  | "CODE_EXHAUSTED";

export type VerifyCodeResult =
  | {
      ok: true;
      status: 200;
      cookieValue: string;
      session: RemoteSessionRecord;
    }
  | {
      ok: false;
      status: 401 | 429;
      errorCode: VerifyCodeErrorCode;
      error: string;
      retryAfterSec?: number;
    };

export function normalizeAuthCode(raw: string): string {
  return raw.replace(/[\s-]+/g, "").toUpperCase();
}

export function formatAuthCode(raw: string): string {
  const norm = normalizeAuthCode(raw);
  if (norm.length <= 4) return norm;
  return `${norm.slice(0, 4)}-${norm.slice(4)}`;
}

function sha256Buffer(input: string): Buffer {
  return crypto.createHash("sha256").update(input, "utf8").digest();
}

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function generateReadableCode(): string {
  const bytes = crypto.randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += CODE_ALPHABET[bytes[i] & 31];
  }
  return `${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

export function summarizeUserAgent(ua: string): string {
  const s = ua.trim();
  if (!s) return "Unknown Device";

  let os = "Device";
  if (/iPhone/i.test(s)) os = "iPhone";
  else if (/iPad/i.test(s)) os = "iPad";
  else if (/Android/i.test(s)) os = "Android";
  else if (/Macintosh|Mac OS X/i.test(s)) os = "macOS";
  else if (/Windows/i.test(s)) os = "Windows";
  else if (/Linux/i.test(s)) os = "Linux";
  else if (/curl\//i.test(s)) return "curl";

  let browser = "Browser";
  if (/Edg\//i.test(s)) browser = "Edge";
  else if (/OPR\//i.test(s) || /Opera/i.test(s)) browser = "Opera";
  else if (/Chrome\//i.test(s) || /CriOS\//i.test(s)) browser = "Chrome";
  else if (/Firefox\//i.test(s) || /FxiOS\//i.test(s)) browser = "Firefox";
  else if (/Safari\//i.test(s)) browser = "Safari";

  return `${browser} · ${os}`;
}

export function parseCookieHeader(
  cookieHeader: string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export class RemoteAuthStore {
  private readonly nowFn: () => number;
  private readonly hmacSecret: Buffer;
  private readonly codes = new Map<string, AuthCodeRecord>();
  private readonly sessions = new Map<string, RemoteSessionRecord>();
  private readonly tokenHashToSessionId = new Map<string, string>();
  private readonly failedAttemptsByIp = new Map<string, number[]>();
  private readonly revokedListeners = new Set<(sessionId: string) => void>();

  constructor(opts?: { now?: () => number; hmacSecret?: Buffer }) {
    this.nowFn = opts?.now ?? (() => Date.now());
    this.hmacSecret = opts?.hmacSecret ?? crypto.randomBytes(32);
  }

  onSessionRevoked(listener: (sessionId: string) => void): () => void {
    this.revokedListeners.add(listener);
    return () => {
      this.revokedListeners.delete(listener);
    };
  }

  private notifySessionRevoked(sessionId: string): void {
    for (const listener of this.revokedListeners) {
      try {
        listener(sessionId);
      } catch {
        // listener failures should not break revocation
      }
    }
  }

  private signToken(token: string): Buffer {
    return crypto.createHmac("sha256", this.hmacSecret).update(token, "utf8").digest();
  }

  private getCodeStatus(record: AuthCodeRecord, now: number): AuthCodeStatus {
    if (record.revoked) return "revoked";
    if (now >= record.expiresAt) return "expired";
    if (record.maxUses !== null && record.usedCount >= record.maxUses) {
      return "exhausted";
    }
    return "active";
  }

  private toCodePublicView(
    record: AuthCodeRecord,
    now: number,
  ): AuthCodePublicView {
    const status = this.getCodeStatus(record, now);
    return {
      id: record.id,
      code: record.code,
      label: record.label,
      ttlMinutes: record.ttlMinutes,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      remainingMs: status === "active" ? Math.max(0, record.expiresAt - now) : 0,
      maxUses: record.maxUses,
      usedCount: record.usedCount,
      status,
    };
  }

  private toSessionPublicView(
    session: RemoteSessionRecord,
    now: number,
  ): RemoteSessionPublicView {
    const active = !session.revoked && now < session.expiresAt;
    return {
      id: session.id,
      codeId: session.codeId,
      codeLabel: session.codeLabel,
      ip: session.ip,
      userAgent: session.userAgent,
      deviceLabel: session.deviceLabel,
      createdAt: session.createdAt,
      lastSeenAt: session.lastSeenAt,
      expiresAt: session.expiresAt,
      remainingMs: active ? Math.max(0, session.expiresAt - now) : 0,
      active,
      revoked: session.revoked,
    };
  }

  issueCode(opts?: {
    ttlMinutes?: number;
    maxUses?: number | null;
    label?: string;
  }): AuthCodeRecord {
    const now = this.nowFn();
    const rawTtl = Number(opts?.ttlMinutes ?? DEFAULT_CODE_TTL_MINUTES);
    const ttlMinutes = Number.isFinite(rawTtl)
      ? Math.min(1440, Math.max(1, Math.round(rawTtl)))
      : DEFAULT_CODE_TTL_MINUTES;

    let maxUses: number | null = null;
    if (opts?.maxUses !== undefined && opts.maxUses !== null) {
      const parsed = Number(opts.maxUses);
      if (Number.isFinite(parsed) && parsed > 0) {
        maxUses = Math.floor(parsed);
      }
    }

    const code = generateReadableCode();
    const id = crypto.randomBytes(8).toString("hex");
    const record: AuthCodeRecord = {
      id,
      code,
      codeHash: sha256Buffer(normalizeAuthCode(code)),
      label: opts?.label?.trim() || "",
      ttlMinutes,
      createdAt: now,
      expiresAt: now + ttlMinutes * 60_000,
      maxUses,
      usedCount: 0,
      revoked: false,
    };
    this.codes.set(id, record);
    return record;
  }

  listCodes(): AuthCodePublicView[] {
    const now = this.nowFn();
    return [...this.codes.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((rec) => this.toCodePublicView(rec, now));
  }

  getPrimaryActiveCode(): AuthCodePublicView | null {
    const now = this.nowFn();
    const active = [...this.codes.values()]
      .filter((rec) => this.getCodeStatus(rec, now) === "active")
      .sort((a, b) => b.createdAt - a.createdAt);
    return active[0] ? this.toCodePublicView(active[0], now) : null;
  }

  revokeCode(
    codeId: string,
    opts?: { revokeSessions?: boolean },
  ): boolean {
    const record = this.codes.get(codeId);
    if (!record) return false;
    record.revoked = true;
    if (opts?.revokeSessions) {
      for (const session of this.sessions.values()) {
        if (session.codeId === codeId && !session.revoked) {
          session.revoked = true;
          this.notifySessionRevoked(session.id);
        }
      }
    }
    return true;
  }

  private getActiveFailureTimestamps(ip: string, now: number): number[] {
    const list = this.failedAttemptsByIp.get(ip);
    if (!list || list.length === 0) return [];
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    const recent = list.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      this.failedAttemptsByIp.delete(ip);
    } else if (recent.length !== list.length) {
      this.failedAttemptsByIp.set(ip, recent);
    }
    return recent;
  }

  private recordFailure(ip: string, now: number): void {
    const recent = this.getActiveFailureTimestamps(ip, now);
    recent.push(now);
    this.failedAttemptsByIp.set(ip, recent);
  }

  verifyCodeAndCreateSession(input: {
    code: string;
    ip: string;
    userAgent: string;
    sessionTtlMinutes?: number;
  }): VerifyCodeResult {
    const now = this.nowFn();
    const ip = input.ip?.trim() || "unknown";
    const recentFailures = this.getActiveFailureTimestamps(ip, now);

    if (recentFailures.length >= RATE_LIMIT_MAX_ATTEMPTS) {
      const oldest = recentFailures[0];
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000),
      );
      return {
        ok: false,
        status: 429,
        errorCode: "RATE_LIMITED",
        retryAfterSec,
        error: `Too many invalid attempts. Please retry in ${retryAfterSec}s.`,
      };
    }

    const normalized = normalizeAuthCode(input.code || "");
    if (!normalized) {
      this.recordFailure(ip, now);
      return {
        ok: false,
        status: 401,
        errorCode: "CODE_INVALID",
        error: "Authorization code is required.",
      };
    }

    const candidateHash = sha256Buffer(normalized);
    let matched: AuthCodeRecord | null = null;
    for (const record of this.codes.values()) {
      if (
        record.codeHash.length === candidateHash.length &&
        crypto.timingSafeEqual(record.codeHash, candidateHash)
      ) {
        matched = record;
      }
    }

    if (!matched) {
      this.recordFailure(ip, now);
      return {
        ok: false,
        status: 401,
        errorCode: "CODE_INVALID",
        error: "Invalid authorization code.",
      };
    }

    const status = this.getCodeStatus(matched, now);
    if (status === "revoked") {
      this.recordFailure(ip, now);
      return {
        ok: false,
        status: 401,
        errorCode: "CODE_REVOKED",
        error: "This authorization code has been revoked.",
      };
    }
    if (status === "expired") {
      this.recordFailure(ip, now);
      return {
        ok: false,
        status: 401,
        errorCode: "CODE_EXPIRED",
        error: "This authorization code has expired.",
      };
    }
    if (status === "exhausted") {
      this.recordFailure(ip, now);
      return {
        ok: false,
        status: 401,
        errorCode: "CODE_EXHAUSTED",
        error: "This authorization code has reached its usage limit.",
      };
    }

    // Valid code: reset failure counter for IP & issue session
    this.failedAttemptsByIp.delete(ip);
    matched.usedCount += 1;

    const rawSessTtl = Number(
      input.sessionTtlMinutes ?? DEFAULT_SESSION_TTL_MINUTES,
    );
    const sessionTtlMinutes = Number.isFinite(rawSessTtl)
      ? Math.min(10080, Math.max(5, Math.round(rawSessTtl)))
      : DEFAULT_SESSION_TTL_MINUTES;

    const token = crypto.randomBytes(32).toString("base64url");
    const sigHex = this.signToken(token).toString("hex");
    const tokenHash = sha256Hex(token);
    const sessionId = crypto.randomBytes(8).toString("hex");

    const session: RemoteSessionRecord = {
      id: sessionId,
      tokenHash,
      codeId: matched.id,
      codeLabel: matched.label,
      ip,
      userAgent: input.userAgent || "",
      deviceLabel: summarizeUserAgent(input.userAgent || ""),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + sessionTtlMinutes * 60_000,
      revoked: false,
    };

    this.sessions.set(sessionId, session);
    this.tokenHashToSessionId.set(tokenHash, sessionId);

    return {
      ok: true,
      status: 200,
      cookieValue: `${token}.${sigHex}`,
      session,
    };
  }

  verifySessionCookie(
    cookieHeader: string | undefined,
  ): RemoteSessionRecord | null {
    const cookies = parseCookieHeader(cookieHeader);
    const rawVal = cookies[COOKIE_NAME];
    if (!rawVal) return null;

    const dotIdx = rawVal.lastIndexOf(".");
    if (dotIdx <= 0) return null;
    const token = rawVal.slice(0, dotIdx);
    const sigHex = rawVal.slice(dotIdx + 1);
    if (!/^[0-9a-f]{64}$/i.test(sigHex)) return null;

    const expectedSig = this.signToken(token);
    const actualSig = Buffer.from(sigHex, "hex");
    if (
      actualSig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(actualSig, expectedSig)
    ) {
      return null;
    }

    const tokenHash = sha256Hex(token);
    const sessionId = this.tokenHashToSessionId.get(tokenHash);
    if (!sessionId) return null;

    const session = this.sessions.get(sessionId);
    if (!session || session.revoked) return null;

    const now = this.nowFn();
    if (now >= session.expiresAt) return null;

    session.lastSeenAt = now;
    return session;
  }

  listSessions(): RemoteSessionPublicView[] {
    const now = this.nowFn();
    return [...this.sessions.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((s) => this.toSessionPublicView(s, now));
  }

  revokeSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    const wasActive = !session.revoked;
    session.revoked = true;
    if (wasActive) {
      this.notifySessionRevoked(session.id);
    }
    return true;
  }

  revokeSessionByCookie(cookieHeader: string | undefined): boolean {
    const session = this.verifySessionCookie(cookieHeader);
    if (!session) return false;
    return this.revokeSession(session.id);
  }

  revokeAll(): { revokedCodes: number; revokedSessions: number } {
    const now = this.nowFn();
    let revokedCodes = 0;
    for (const rec of this.codes.values()) {
      if (this.getCodeStatus(rec, now) === "active") {
        revokedCodes += 1;
      }
      rec.revoked = true;
    }

    let revokedSessions = 0;
    for (const session of this.sessions.values()) {
      if (!session.revoked && now < session.expiresAt) {
        revokedSessions += 1;
      }
      if (!session.revoked) {
        session.revoked = true;
        this.notifySessionRevoked(session.id);
      }
    }

    return { revokedCodes, revokedSessions };
  }

  pruneExpired(): void {
    const now = this.nowFn();
    for (const [id, rec] of this.codes.entries()) {
      const inactive = rec.revoked || now >= rec.expiresAt;
      if (inactive && now - Math.max(rec.expiresAt, rec.createdAt) > PRUNE_GRACE_MS) {
        this.codes.delete(id);
      }
    }

    for (const [id, sess] of this.sessions.entries()) {
      const inactive = sess.revoked || now >= sess.expiresAt;
      if (
        inactive &&
        now - Math.max(sess.expiresAt, sess.createdAt) > PRUNE_GRACE_MS
      ) {
        this.sessions.delete(id);
        this.tokenHashToSessionId.delete(sess.tokenHash);
      }
    }

    for (const ip of [...this.failedAttemptsByIp.keys()]) {
      this.getActiveFailureTimestamps(ip, now);
    }
  }
}
