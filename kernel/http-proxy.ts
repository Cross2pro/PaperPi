import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import * as undici from "undici";

export type ProxySource = "settings" | "env" | "system" | "none";

export interface EffectiveProxyInfo {
  url: string;
  source: ProxySource;
  noProxy: string;
}

export interface SystemProxySnapshot {
  proxyUrl: string;
  exceptions?: string[];
}

export const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 300_000;
const DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS = 2_000;
const BASE_NO_PROXY = ["localhost", "127.0.0.1", "::1", ".local"];

const originalGlobalFetch = globalThis.fetch;
let installedGlobalFetch: typeof globalThis.fetch | undefined;

let lastEffectiveProxy: EffectiveProxyInfo = {
  url: "",
  source: "none",
  noProxy: BASE_NO_PROXY.join(","),
};

const ignoreUndiciDispatcherError = (_error: unknown): void => {};

function withUndiciErrorListener<T>(dispatcher: T): T {
  if (dispatcher instanceof EventEmitter) {
    EventEmitter.prototype.on.call(
      dispatcher,
      "error",
      ignoreUndiciDispatcherError,
    );
  }
  return dispatcher;
}

function createUndiciClient(origin: URL, options: undici.Client.Options) {
  return withUndiciErrorListener(new undici.Client(origin, options));
}

function createUndiciOriginDispatcher(
  origin: URL,
  options: undici.Pool.Options,
) {
  if (options.connections === 1) {
    return createUndiciClient(origin, options);
  }
  return withUndiciErrorListener(
    new undici.Pool(origin, {
      ...options,
      factory: createUndiciClient,
    }),
  );
}

export function normalizeProxyUrl(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;

  try {
    const parsed = new URL(withScheme);
    if (!parsed.hostname) return "";
    const auth =
      parsed.username || parsed.password
        ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ""}@`
        : "";
    return parsed.pathname === "/" && !parsed.search && !parsed.hash
      ? `${parsed.protocol}//${auth}${parsed.host}`
      : parsed.toString();
  } catch {
    return "";
  }
}

export function parseMacScutilProxy(output: string): {
  proxyUrl: string;
  exceptions: string[];
} {
  const fields: Record<string, string> = {};
  const exceptions: string[] = [];
  let inExceptions = false;

  for (const line of output.split(/\r?\n/)) {
    if (inExceptions) {
      if (/^\s*\}/.test(line)) {
        inExceptions = false;
        continue;
      }
      const itemMatch = line.match(/^\s*\d+\s*:\s*(.+?)\s*$/);
      if (itemMatch && itemMatch[1]) {
        exceptions.push(itemMatch[1].trim());
      }
      continue;
    }

    if (/^\s*ExceptionsList\s*:\s*<array>\s*\{/.test(line)) {
      inExceptions = true;
      continue;
    }

    const kvMatch = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/);
    if (kvMatch) {
      fields[kvMatch[1]] = kvMatch[2].trim();
    }
  }

  let rawHost = "";
  let rawPort = "";
  if (fields.HTTPSEnable === "1" && fields.HTTPSProxy) {
    rawHost = fields.HTTPSProxy;
    rawPort = fields.HTTPSPort || "";
  } else if (fields.HTTPEnable === "1" && fields.HTTPProxy) {
    rawHost = fields.HTTPProxy;
    rawPort = fields.HTTPPort || "";
  }

  let proxyUrl = "";
  if (rawHost) {
    const hasPort =
      /^\d+$/.test(rawPort) &&
      Number.parseInt(rawPort, 10) > 0 &&
      !/:\d+$/.test(rawHost);
    proxyUrl = normalizeProxyUrl(hasPort ? `${rawHost}:${rawPort}` : rawHost);
  }

  return { proxyUrl, exceptions };
}

export function detectSystemProxy(): {
  proxyUrl: string;
  exceptions: string[];
} {
  if (
    process.env.PAPERPI_DISABLE_SYSTEM_PROXY === "1" ||
    process.env.PAPERPI_DISABLE_SYSTEM_PROXY === "true"
  ) {
    return { proxyUrl: "", exceptions: [] };
  }

  if (process.platform === "darwin") {
    try {
      const output = execFileSync("scutil", ["--proxy"], {
        encoding: "utf-8",
        timeout: 1500,
      });
      return parseMacScutilProxy(output);
    } catch {
      return { proxyUrl: "", exceptions: [] };
    }
  }

  return { proxyUrl: "", exceptions: [] };
}

function isSafeNoProxyEntry(entry: string): boolean {
  if (!entry) return false;
  // Bare `*` disables proxying completely in undici's EnvHttpProxyAgent.
  if (entry === "*" || entry.startsWith("*:")) return false;
  // Skip CIDR notations and non-leading wildcards like `127.*`, `10.*`, `*zhihu.com`.
  if (entry.includes("/")) return false;
  const withoutLeadingSubdomainWildcard = entry.startsWith("*.")
    ? entry.slice(2)
    : entry;
  if (!withoutLeadingSubdomainWildcard || withoutLeadingSubdomainWildcard.includes("*")) {
    return false;
  }
  return true;
}

export function buildNoProxy(
  env: NodeJS.ProcessEnv = process.env,
  extraExceptions: string[] = [],
): string {
  const seen = new Set<string>();
  const out: string[] = [];

  const addEntry = (raw: string) => {
    const trimmed = raw.trim();
    if (!isSafeNoProxyEntry(trimmed)) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };

  for (const base of BASE_NO_PROXY) {
    addEntry(base);
  }

  const envNoProxy = env.NO_PROXY ?? env.no_proxy ?? "";
  for (const token of envNoProxy.split(/[,\s]+/)) {
    addEntry(token);
  }

  for (const token of extraExceptions) {
    addEntry(token);
  }

  return out.join(",");
}

function isHttpOrBareProxy(raw?: string): boolean {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return false;
  if (!trimmed.includes("://")) return true;
  return /^https?:\/\//i.test(trimmed);
}

export function resolveEffectiveProxy(opts?: {
  settingsHttpProxy?: string;
  env?: NodeJS.ProcessEnv;
  systemProxy?: SystemProxySnapshot | null;
}): EffectiveProxyInfo {
  const env = opts?.env ?? process.env;
  const sys =
    opts?.systemProxy !== undefined ? opts.systemProxy : detectSystemProxy();
  const noProxy = buildNoProxy(env, sys?.exceptions ?? []);

  const settingsUrl = normalizeProxyUrl(opts?.settingsHttpProxy);
  if (settingsUrl) {
    return { url: settingsUrl, source: "settings", noProxy };
  }

  const rawEnv =
    env.HTTPS_PROXY ||
    env.https_proxy ||
    env.HTTP_PROXY ||
    env.http_proxy ||
    (isHttpOrBareProxy(env.ALL_PROXY) ? env.ALL_PROXY : "") ||
    (isHttpOrBareProxy(env.all_proxy) ? env.all_proxy : "");
  const envUrl = normalizeProxyUrl(rawEnv);
  if (envUrl) {
    return { url: envUrl, source: "env", noProxy };
  }

  const systemUrl = normalizeProxyUrl(sys?.proxyUrl);
  if (systemUrl) {
    return { url: systemUrl, source: "system", noProxy };
  }

  return { url: "", source: "none", noProxy };
}

export function configurePaperPiHttpProxy(opts?: {
  settingsHttpProxy?: string;
  env?: NodeJS.ProcessEnv;
  systemProxy?: SystemProxySnapshot | null;
  installGlobals?: boolean;
}): EffectiveProxyInfo {
  const env = opts?.env ?? process.env;
  const info = resolveEffectiveProxy(opts);
  lastEffectiveProxy = info;

  let httpProxyOpt: string | undefined;
  let httpsProxyOpt: string | undefined;
  if (info.url) {
    if (info.source === "env") {
      httpProxyOpt =
        normalizeProxyUrl(env.HTTP_PROXY || env.http_proxy) || info.url;
      httpsProxyOpt =
        normalizeProxyUrl(env.HTTPS_PROXY || env.https_proxy) || info.url;
    } else {
      httpProxyOpt = info.url;
      httpsProxyOpt = info.url;
    }
  }

  const agentOptions: undici.EnvHttpProxyAgent.Options = {
    allowH2: false,
    proxyTunnel: true,
    bodyTimeout: DEFAULT_HTTP_IDLE_TIMEOUT_MS,
    headersTimeout: DEFAULT_HTTP_IDLE_TIMEOUT_MS,
    connect: {
      autoSelectFamilyAttemptTimeout:
        DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS,
    },
    clientFactory: createUndiciClient,
    factory: createUndiciOriginDispatcher,
    noProxy: info.noProxy,
    ...(httpProxyOpt ? { httpProxy: httpProxyOpt } : {}),
    ...(httpsProxyOpt ? { httpsProxy: httpsProxyOpt } : {}),
  };

  const dispatcher = withUndiciErrorListener(
    new undici.EnvHttpProxyAgent(agentOptions),
  );
  undici.setGlobalDispatcher(dispatcher);

  if (opts?.installGlobals !== false) {
    const shouldInstallGlobals =
      installedGlobalFetch === undefined
        ? globalThis.fetch === originalGlobalFetch
        : globalThis.fetch === installedGlobalFetch;
    if (shouldInstallGlobals) {
      undici.install?.();
      installedGlobalFetch = globalThis.fetch;
    }
  }

  return { ...info };
}

export function getEffectiveProxyInfo(): EffectiveProxyInfo {
  return { ...lastEffectiveProxy };
}
