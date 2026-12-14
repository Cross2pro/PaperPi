import React, { useEffect, useRef, useState } from "react";
import { Globe, RefreshCw, WifiOff } from "lucide-react";
import { useNetwork, type NetworkLevel } from "../network/NetworkContext";
import { useI18n } from "../i18n/I18nContext";

interface NetworkStatusTagProps {
  compact?: boolean;
}

const DOT_CLASS: Record<NetworkLevel, string> = {
  local: "bg-emerald-600",
  good: "bg-emerald-600",
  slow: "bg-amber-500",
  poor: "bg-orange-600",
  reconnecting: "bg-amber-500 animate-pulse",
  offline: "bg-red-600",
  "auth-expired": "bg-red-600",
};

const TONE_CLASS: Record<NetworkLevel, string> = {
  local: "",
  good: "text-[var(--ink-primary)]",
  slow: "text-[var(--status-warn-fg)]",
  poor: "text-[var(--status-error-fg)]",
  reconnecting: "text-[var(--status-warn-fg)]",
  offline: "text-[var(--status-error-fg)]",
  "auth-expired": "text-[var(--status-error-fg)]",
};

export const NetworkStatusTag: React.FC<NetworkStatusTagProps> = ({
  compact = false,
}) => {
  const { t } = useI18n();
  const net = useNetwork();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const rttText = net.rttMs !== null ? `${net.rttMs}ms` : "—";

  const label = (() => {
    switch (net.level) {
      case "local":
        return compact ? rttText : t("net.tag.local", { rtt: rttText });
      case "good":
        return compact ? rttText : t("net.tag.remote", { rtt: rttText });
      case "slow":
        return compact ? rttText : t("net.tag.slow", { rtt: rttText });
      case "poor":
        return compact ? rttText : t("net.tag.poor", { rtt: rttText });
      case "reconnecting":
        return compact ? "…" : t("net.tag.reconnecting");
      case "auth-expired":
        return compact ? t("net.tag.authShort") : t("net.tag.authExpired");
      case "offline":
      default:
        return compact ? t("net.tag.offlineShort") : t("net.tag.offline");
    }
  })();

  const sseLabel =
    net.sseState === "connected"
      ? t("net.sse.connected")
      : net.sseState === "connecting"
        ? t("net.sse.connecting")
        : t("net.sse.disconnected");

  const linkLabel = net.remote
    ? net.tunnelProtocol && net.tunnelProtocol !== "auto"
      ? t("net.link.remoteProto", { proto: net.tunnelProtocol.toUpperCase() })
      : t("net.link.remote")
    : t("net.link.local");

  return (
    <div ref={wrapRef} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={t("net.title")}
        className={`paperpi-topbar-pill ${compact ? "paperpi-topbar-pill--compact" : ""} ${TONE_CLASS[net.level]}`}
      >
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT_CLASS[net.level]}`} />
        {!compact && net.remote && net.level !== "offline" && (
          <Globe className="w-3 h-3 opacity-70 shrink-0" />
        )}
        {!compact && net.level === "offline" && (
          <WifiOff className="w-3 h-3 opacity-80 shrink-0" />
        )}
        <span className="tabular-nums whitespace-nowrap">{label}</span>
      </button>

      {open && (
        <div className="paperpi-popover absolute right-0 top-full mt-1.5 w-60 p-3 z-50 text-[12px]">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[var(--border-hairline)]">
            <span className="font-semibold text-[11.5px] text-[var(--ink-primary)]">
              {t("net.title")}
            </span>
            <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
              {rttText}
            </span>
          </div>

          <div className="space-y-1.5 text-[11.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--ink-muted)]">{t("net.field.link")}</span>
              <span className="font-medium text-[var(--ink-primary)] truncate">
                {linkLabel}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--ink-muted)]">{t("net.field.sse")}</span>
              <span className="font-medium text-[var(--ink-primary)]">{sseLabel}</span>
            </div>
            {net.inFlight > 0 && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--ink-muted)]">{t("net.field.inFlight")}</span>
                <span className="tabular-nums font-medium text-[var(--ink-primary)]">
                  {net.inFlight}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 pt-2.5 mt-2.5 border-t border-[var(--border-hairline)]">
            {net.level === "auth-expired" ? (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="flex-1 h-7 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] text-[11.5px] font-medium hover:opacity-95 cursor-pointer"
              >
                {t("net.action.reauth")}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={net.pinging}
                  onClick={() => void net.pingNow()}
                  className="flex-1 h-7 px-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] hover:bg-[var(--bg-hover)] text-[var(--ink-primary)] text-[11.5px] font-medium inline-flex items-center justify-center gap-1 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${net.pinging ? "animate-spin" : ""}`} />
                  {t("net.action.ping")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    net.reconnectSse();
                    void net.pingNow();
                  }}
                  className="flex-1 h-7 px-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-sidebar)] hover:bg-[var(--bg-hover)] text-[var(--ink-primary)] text-[11.5px] font-medium cursor-pointer"
                >
                  {t("net.action.reconnect")}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
