import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api, onNetworkMetric } from "../api/client";

export type NetworkLevel =
  | "local"
  | "good"
  | "slow"
  | "poor"
  | "reconnecting"
  | "offline"
  | "auth-expired";

export type SseConnectionState = "connected" | "connecting" | "disconnected";

export interface SseEventPayload {
  type: string;
  payload?: unknown;
}

export interface NetworkContextValue {
  level: NetworkLevel;
  remote: boolean;
  tunnelProtocol: string | null;
  rttMs: number | null;
  sseState: SseConnectionState;
  lastHeartbeatAt: number | null;
  inFlight: number;
  pinging: boolean;
  pingNow: () => Promise<void>;
  reconnectSse: () => void;
  subscribeSse: (listener: (evt: SseEventPayload) => void) => () => void;
}

const NetworkContext = createContext<NetworkContextValue | null>(null);

const HEARTBEAT_TIMEOUT_MS = 35_000;
const BACKOFF_STEPS_MS = [1000, 2000, 4000, 8000, 15_000];

function isLocalHostname(): boolean {
  if (typeof window === "undefined") return true;
  const h = window.location.hostname;
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
}

function deriveLevel(params: {
  online: boolean;
  authExpired: boolean;
  sseState: SseConnectionState;
  consecutiveFailures: number;
  remote: boolean;
  rttMs: number | null;
}): NetworkLevel {
  if (params.authExpired) return "auth-expired";
  if (!params.online || params.consecutiveFailures >= 3) return "offline";
  if (params.sseState !== "connected") return "reconnecting";
  if (params.rttMs !== null) {
    if (params.rttMs > 400) return "poor";
    if (params.rttMs >= 150) return "slow";
  }
  return params.remote ? "good" : "local";
}

export const NetworkProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );
  const [remote, setRemote] = useState<boolean>(() => !isLocalHostname());
  const [tunnelProtocol, setTunnelProtocol] = useState<string | null>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [sseState, setSseState] = useState<SseConnectionState>("connecting");
  const [lastHeartbeatAt, setLastHeartbeatAt] = useState<number | null>(null);
  const [inFlight, setInFlight] = useState<number>(0);
  const [authExpired, setAuthExpired] = useState<boolean>(false);
  const [consecutiveFailures, setConsecutiveFailures] = useState<number>(0);
  const [pinging, setPinging] = useState<boolean>(false);

  const sseListenersRef = useRef<Set<(evt: SseEventPayload) => void>>(new Set());
  const bridgedFramesRef = useRef<Set<Window>>(new Set());
  const esRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const backoffIdxRef = useRef<number>(0);
  const lastActivityRef = useRef<number>(Date.now());
  const lastHttpSuccessRef = useRef<number>(0);
  const ewmaRef = useRef<number | null>(null);
  const remoteRef = useRef<boolean>(remote);
  remoteRef.current = remote;

  const updateRtt = useCallback((sampleMs: number) => {
    const clamped = Math.max(0, Math.round(sampleMs));
    const prev = ewmaRef.current;
    const next = prev === null ? clamped : Math.round(prev * 0.7 + clamped * 0.3);
    ewmaRef.current = next;
    setRttMs(next);
  }, []);

  const dispatchSseEvent = useCallback((evt: SseEventPayload) => {
    for (const fn of sseListenersRef.current) {
      try {
        fn(evt);
      } catch {
        // ignore listener error
      }
    }
    const origin = window.location.origin;
    for (const frameWin of [...bridgedFramesRef.current]) {
      if (!frameWin || frameWin.closed) {
        bridgedFramesRef.current.delete(frameWin);
        continue;
      }
      try {
        frameWin.postMessage({ type: "paperpi:sse-event", event: evt }, origin);
      } catch {
        bridgedFramesRef.current.delete(frameWin);
      }
    }
  }, []);

  // Bridge postMessage registration from plugin iframes using /api/surface-events.js
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const data = e.data;
      if (!data || typeof data !== "object" || data.type !== "paperpi:events-ready") {
        return;
      }
      const src = e.source as Window | null;
      if (src && src !== window) {
        bridgedFramesRef.current.add(src);
        try {
          src.postMessage({ type: "paperpi:events-ack" }, window.location.origin);
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const connectSse = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (esRef.current) {
      try {
        esRef.current.close();
      } catch {
        // ignore
      }
      esRef.current = null;
    }

    setSseState("connecting");
    const es = new EventSource("/api/events");
    esRef.current = es;

    const markAlive = () => {
      const now = Date.now();
      lastActivityRef.current = now;
      setLastHeartbeatAt(now);
      setSseState("connected");
      backoffIdxRef.current = 0;
    };

    es.onopen = () => {
      markAlive();
    };

    es.addEventListener("heartbeat", () => {
      markAlive();
    });

    es.onmessage = (ev) => {
      markAlive();
      try {
        const parsed = JSON.parse(ev.data) as SseEventPayload;
        if (parsed && typeof parsed.type === "string") {
          dispatchSseEvent(parsed);
        }
      } catch {
        // ignore malformed frame
      }
    };

    es.onerror = () => {
      if (esRef.current !== es) return;
      try {
        es.close();
      } catch {
        // ignore
      }
      esRef.current = null;
      setSseState("disconnected");
      const delay =
        BACKOFF_STEPS_MS[Math.min(backoffIdxRef.current, BACKOFF_STEPS_MS.length - 1)];
      backoffIdxRef.current += 1;
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = null;
        if (typeof navigator === "undefined" || navigator.onLine) {
          connectSse();
        }
      }, delay);
    };
  }, [dispatchSseEvent]);

  const pingNow = useCallback(async () => {
    setPinging(true);
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      const res = await api.ping();
      const elapsed =
        (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
      updateRtt(elapsed);
      setRemote(Boolean(res.remote) || !isLocalHostname());
      setTunnelProtocol(res.tunnelProtocol ?? null);
      setConsecutiveFailures(0);
      setAuthExpired(false);
      lastHttpSuccessRef.current = Date.now();
    } catch {
      setConsecutiveFailures((n) => n + 1);
    } finally {
      setPinging(false);
    }
  }, [updateRtt]);

  // Passive instrumentation from jsonFetch
  useEffect(() => {
    return onNetworkMetric((m) => {
      setInFlight(m.inFlight);
      if (
        m.status === 401 &&
        (m.code === "REMOTE_AUTH_REQUIRED" || m.code === "REMOTE_SESSION_REVOKED")
      ) {
        setAuthExpired(true);
        return;
      }
      if (m.ok) {
        setAuthExpired(false);
        setConsecutiveFailures(0);
        lastHttpSuccessRef.current = Date.now();
      } else if (m.status === 0 || m.status >= 502) {
        setConsecutiveFailures((n) => n + 1);
      }
    });
  }, []);

  // Single SSE connection + half-open heartbeat watchdog
  useEffect(() => {
    connectSse();
    const watchdog = window.setInterval(() => {
      if (document.hidden) return;
      if (
        esRef.current &&
        Date.now() - lastActivityRef.current > HEARTBEAT_TIMEOUT_MS
      ) {
        connectSse();
      }
    }, 10_000);

    return () => {
      window.clearInterval(watchdog);
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
    };
  }, [connectSse]);

  // Adaptive ping + online/offline + visibility handling
  useEffect(() => {
    void pingNow();

    const onOnline = () => {
      setOnline(true);
      setConsecutiveFailures(0);
      void pingNow();
      connectSse();
    };
    const onOffline = () => {
      setOnline(false);
    };
    const onVisibility = () => {
      if (!document.hidden) {
        void pingNow();
        if (
          !esRef.current ||
          Date.now() - lastActivityRef.current > HEARTBEAT_TIMEOUT_MS
        ) {
          connectSse();
        }
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);

    let timer: number | null = null;
    const schedule = () => {
      const interval = remoteRef.current ? 10_000 : 20_000;
      timer = window.setTimeout(() => {
        if (!document.hidden && navigator.onLine) {
          const sinceLast = Date.now() - lastHttpSuccessRef.current;
          if (sinceLast >= 5_000 || ewmaRef.current === null) {
            void pingNow();
          }
        }
        schedule();
      }, interval);
    };
    schedule();

    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [connectSse, pingNow]);

  const subscribeSse = useCallback((listener: (evt: SseEventPayload) => void) => {
    sseListenersRef.current.add(listener);
    return () => {
      sseListenersRef.current.delete(listener);
    };
  }, []);

  const level = deriveLevel({
    online,
    authExpired,
    sseState,
    consecutiveFailures,
    remote,
    rttMs,
  });

  const value = useMemo<NetworkContextValue>(
    () => ({
      level,
      remote,
      tunnelProtocol,
      rttMs,
      sseState,
      lastHeartbeatAt,
      inFlight,
      pinging,
      pingNow,
      reconnectSse: connectSse,
      subscribeSse,
    }),
    [
      level,
      remote,
      tunnelProtocol,
      rttMs,
      sseState,
      lastHeartbeatAt,
      inFlight,
      pinging,
      pingNow,
      connectSse,
      subscribeSse,
    ],
  );

  return (
    <NetworkContext.Provider value={value}>{children}</NetworkContext.Provider>
  );
};

export function useNetwork(): NetworkContextValue {
  const ctx = useContext(NetworkContext);
  if (!ctx) {
    throw new Error("useNetwork must be used inside <NetworkProvider>");
  }
  return ctx;
}
