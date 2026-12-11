import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogOut,
  Search,
  ShieldCheck,
  Sparkles,
  UserCheck,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  PiLoginEvent,
  PiLoginPromptPayload,
  PiStatus,
  ProviderSummary,
} from "../types";

interface PiLoginModalProps {
  open: boolean;
  mode: "login" | "logout";
  initialProviderId?: string;
  initialAuthType?: "oauth" | "api_key";
  initialQuery?: string;
  piStatus: PiStatus | null;
  onClose: () => void;
  onAuthChanged: () => Promise<void>;
}

type ModalView = "select-provider" | "select-method" | "flow" | "logout";
type ProviderFilter = "all" | "oauth" | "api_key";

function toSafeWebUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function PiLoginModal({
  open,
  mode,
  initialProviderId,
  initialAuthType,
  initialQuery,
  piStatus,
  onClose,
  onAuthChanged,
}: PiLoginModalProps) {
  const { t } = useI18n();
  const [view, setView] = useState<ModalView>("select-provider");
  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<ProviderFilter>("all");
  const [methodProvider, setMethodProvider] = useState<ProviderSummary | null>(
    null,
  );

  // Live login flow state
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [flowTitle, setFlowTitle] = useState("");
  const [flowProviderId, setFlowProviderId] = useState("");
  const [flowAuthType, setFlowAuthType] = useState<"oauth" | "api_key">("oauth");
  const [starting, setStarting] = useState(false);
  const [flowError, setFlowError] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<{
    url: string;
    instructions?: string;
  } | null>(null);
  const [deviceCode, setDeviceCode] = useState<Extract<
    PiLoginEvent,
    { type: "device_code" }
  > | null>(null);
  const [infoItems, setInfoItems] = useState<
    Array<{ message: string; links?: ReadonlyArray<{ url: string; label?: string }> }>
  >([]);
  const [progressMessages, setProgressMessages] = useState<string[]>([]);
  const [activePrompt, setActivePrompt] = useState<PiLoginPromptPayload | null>(
    null,
  );
  const [promptInput, setPromptInput] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [submittingPrompt, setSubmittingPrompt] = useState(false);
  const [doneEvent, setDoneEvent] = useState<Extract<
    PiLoginEvent,
    { type: "done" }
  > | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Logout state
  const [loggingOutId, setLoggingOutId] = useState<string | null>(null);
  const [logoutToast, setLogoutToast] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const seenSeqRef = useRef<Set<number>>(new Set());
  const sessionIdRef = useRef<string | null>(null);
  const doneRef = useRef<boolean>(false);
  const openRef = useRef<boolean>(open);
  const onAuthChangedRef = useRef(onAuthChanged);
  const onCloseRef = useRef(onClose);
  const piStatusRef = useRef(piStatus);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    onAuthChangedRef.current = onAuthChanged;
  }, [onAuthChanged]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    piStatusRef.current = piStatus;
  }, [piStatus]);

  const closeEventSource = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  const resetFlowState = useCallback(() => {
    closeEventSource();
    seenSeqRef.current = new Set();
    sessionIdRef.current = null;
    doneRef.current = false;
    setSessionId(null);
    setFlowTitle("");
    setFlowError(null);
    setAuthUrl(null);
    setDeviceCode(null);
    setInfoItems([]);
    setProgressMessages([]);
    setActivePrompt(null);
    setPromptInput("");
    setShowSecret(false);
    setSubmittingPrompt(false);
    setDoneEvent(null);
  }, [closeEventSource]);

  const applyLoginEvent = useCallback(
    (ev: PiLoginEvent) => {
      if (seenSeqRef.current.has(ev.seq)) return;
      seenSeqRef.current.add(ev.seq);

      if (ev.type === "started") {
        setFlowTitle(ev.title);
      } else if (ev.type === "auth_url") {
        setAuthUrl({ url: ev.url, instructions: ev.instructions });
      } else if (ev.type === "device_code") {
        setDeviceCode(ev);
      } else if (ev.type === "info") {
        setInfoItems((prev) => [
          ...prev,
          { message: ev.message, links: ev.links },
        ]);
      } else if (ev.type === "progress") {
        setProgressMessages((prev) => [...prev, ev.message]);
      } else if (ev.type === "prompt") {
        setActivePrompt(ev.prompt);
        setPromptInput("");
        setShowSecret(false);
        setSubmittingPrompt(false);
      } else if (
        ev.type === "prompt_answered" ||
        ev.type === "prompt_dismissed"
      ) {
        setActivePrompt((cur) => (cur?.promptId === ev.promptId ? null : cur));
        setSubmittingPrompt(false);
      } else if (ev.type === "done") {
        doneRef.current = true;
        setDoneEvent(ev);
        setActivePrompt(null);
        setSubmittingPrompt(false);
        closeEventSource();
        if (ev.ok) {
          void onAuthChangedRef.current();
        }
      }
    },
    [closeEventSource],
  );

  const startFlow = useCallback(
    async (providerId: string, authType: "oauth" | "api_key") => {
      resetFlowState();
      setView("flow");
      setFlowProviderId(providerId);
      setFlowAuthType(authType);
      setStarting(true);

      try {
        const snap = await api.startPiLogin({ providerId, authType });
        if (!openRef.current) {
          if (!snap.done) {
            void api.cancelPiLogin(snap.sessionId).catch(() => {});
          }
          return;
        }
        sessionIdRef.current = snap.sessionId;
        setSessionId(snap.sessionId);
        setFlowTitle(snap.title);
        setStarting(false);

        for (const ev of snap.events) {
          applyLoginEvent(ev);
        }

        if (!snap.done) {
          const es = new EventSource(
            `/api/pi/auth/login/${encodeURIComponent(snap.sessionId)}/events`,
          );
          eventSourceRef.current = es;
          es.onmessage = (msg) => {
            try {
              const ev = JSON.parse(msg.data) as PiLoginEvent;
              applyLoginEvent(ev);
            } catch {
              // ignore malformed SSE frame
            }
          };
          es.onerror = () => {
            if (doneRef.current) {
              closeEventSource();
              return;
            }
            if (es.readyState === EventSource.CLOSED) {
              void api
                .getPiLoginSession(snap.sessionId)
                .then((latest) => {
                  for (const ev of latest.events) applyLoginEvent(ev);
                })
                .catch(() => {});
            }
          };
        }
      } catch (err) {
        setStarting(false);
        setFlowError(err instanceof Error ? err.message : String(err));
      }
    },
    [applyLoginEvent, closeEventSource, resetFlowState],
  );

  const handleClose = useCallback(() => {
    const activeSid = sessionIdRef.current;
    if (activeSid && !doneRef.current) {
      void api.cancelPiLogin(activeSid).catch(() => {});
    }
    resetFlowState();
    onCloseRef.current();
  }, [resetFlowState]);

  useEffect(() => {
    if (!open) {
      closeEventSource();
      return;
    }

    resetFlowState();
    setLogoutToast(null);
    setFilter("all");
    setMethodProvider(null);

    if (!piStatusRef.current) {
      void onAuthChangedRef.current();
    }

    if (mode === "logout") {
      setView("logout");
      return;
    }

    const allWithAuth = (piStatusRef.current?.providers || []).filter(
      (p) => p.authMethods?.oauth || p.authMethods?.apiKey,
    );

    if (initialProviderId && initialAuthType) {
      void startFlow(initialProviderId, initialAuthType);
      return;
    }

    if (initialProviderId) {
      const target = allWithAuth.find((p) => p.id === initialProviderId);
      if (target) {
        if (target.authMethods.oauth && target.authMethods.apiKey) {
          setMethodProvider(target);
          setView("select-method");
          return;
        }
        if (target.authMethods.oauth) {
          void startFlow(target.id, "oauth");
          return;
        }
        if (target.authMethods.apiKey) {
          void startFlow(target.id, "api_key");
          return;
        }
      }
    }

    const q = (initialQuery || "").trim().toLowerCase();
    if (q) {
      const exact = allWithAuth.find((p) => p.id.toLowerCase() === q);
      const matches = exact
        ? [exact]
        : allWithAuth.filter(
            (p) =>
              p.id.toLowerCase().includes(q) ||
              p.name.toLowerCase().includes(q) ||
              (p.authMethods.oauth?.name || "").toLowerCase().includes(q),
          );
      if (matches.length === 1) {
        const match = matches[0];
        if (match.authMethods.oauth && match.authMethods.apiKey) {
          setMethodProvider(match);
          setView("select-method");
          return;
        }
        if (match.authMethods.oauth) {
          void startFlow(match.id, "oauth");
          return;
        }
        if (match.authMethods.apiKey) {
          void startFlow(match.id, "api_key");
          return;
        }
      }
      setSearchQuery(initialQuery!.trim());
    } else {
      setSearchQuery("");
    }

    setView("select-provider");
  }, [
    open,
    mode,
    initialProviderId,
    initialAuthType,
    initialQuery,
    // Intentionally not keying on piStatus so auth updates inside modal don't reset flow
    closeEventSource,
    resetFlowState,
    startFlow,
  ]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, handleClose]);

  const selectableProviders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (piStatus?.providers || []).filter((p) => {
      const hasOAuth = Boolean(p.authMethods?.oauth);
      const hasApi = Boolean(p.authMethods?.apiKey);
      if (!hasOAuth && !hasApi) return false;
      if (filter === "oauth" && !hasOAuth) return false;
      if (filter === "api_key" && !hasApi) return false;
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        (p.authMethods.oauth?.name || "").toLowerCase().includes(q) ||
        (p.authMethods.apiKey?.name || "").toLowerCase().includes(q)
      );
    });
  }, [piStatus?.providers, searchQuery, filter]);

  const backendOutdated = Boolean(
    piStatus &&
      piStatus.providers.length > 0 &&
      piStatus.providers.every((p) => !p.authMethods),
  );

  if (!open) return null;

  const copyText = (key: string, value: string) => {
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const submitPromptValue = async (value: string) => {
    if (!sessionId || !activePrompt || submittingPrompt) return;
    setSubmittingPrompt(true);
    setFlowError(null);
    try {
      await api.submitPiLoginPrompt(sessionId, activePrompt.promptId, value);
    } catch (err) {
      setSubmittingPrompt(false);
      setFlowError(err instanceof Error ? err.message : String(err));
    }
  };

  const safeAuthUrl = toSafeWebUrl(authUrl?.url);
  const safeDeviceUri = toSafeWebUrl(deviceCode?.verificationUri);
  const latestProgress =
    progressMessages.length > 0
      ? progressMessages[progressMessages.length - 1]
      : null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="w-full max-w-[660px] bg-[#F9F8F6] border border-[#D6D3CC] rounded-lg shadow-xl overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="px-5 py-3.5 bg-white border-b border-[#E7E5E0] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {mode === "logout" ? (
              <LogOut className="w-4 h-4 text-[#B42318] shrink-0" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-[#2B4C7E] shrink-0" />
            )}
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold text-[#1A1A1A] leading-tight truncate">
                {view === "flow" && flowTitle
                  ? flowTitle
                  : mode === "logout"
                    ? t("auth.modal.logoutTitle")
                    : t("auth.modal.loginTitle")}
              </h2>
              <p className="text-[11.5px] text-[#6B6862] mt-0.5 truncate">
                {t("auth.modal.subtitle", {
                  dir: piStatus?.agentDir || "~/.pi/agent",
                })}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#F3F1EC] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* 1. Provider Picker */}
          {view === "select-provider" && (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-[#8A867E] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    autoFocus
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t("auth.modal.searchPlaceholder")}
                    className="w-full pl-8 pr-3 py-1.5 rounded border border-[#D6D3CC] bg-white text-[12.5px] text-[#1A1A1A] outline-none focus:border-[#2B4C7E]"
                  />
                </div>
                <div className="inline-flex rounded border border-[#E7E5E0] bg-white p-0.5 shrink-0">
                  {(
                    [
                      { id: "all", label: t("auth.modal.filterAll") },
                      { id: "oauth", label: t("auth.modal.filterOAuth") },
                      { id: "api_key", label: t("auth.modal.filterApiKey") },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilter(tab.id)}
                      className={`px-2.5 py-1 rounded text-[11.5px] font-medium cursor-pointer transition-colors ${
                        filter === tab.id
                          ? "bg-[#2B4C7E] text-white"
                          : "text-[#6B6862] hover:text-[#1A1A1A]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {selectableProviders.length === 0 ? (
                backendOutdated ? (
                  <div className="rounded-lg border border-[#F3D9A4] bg-[#FEF6E7] px-5 py-5 text-[12.5px] text-[#9A5B13] leading-relaxed">
                    {t("auth.modal.backendOutdated")}
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-[#D6D3CC] bg-white px-5 py-8 text-center text-[12.5px] text-[#6B6862]">
                    {t("auth.modal.noProviders")}
                  </div>
                )
              ) : (
                <div className="bg-white border border-[#E7E5E0] rounded-lg divide-y divide-[#F3F1EC] overflow-hidden max-h-[52vh] overflow-y-auto">
                  {selectableProviders.map((p) => (
                    <div
                      key={p.id}
                      className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#FAF9F7]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[13px] font-semibold text-[#1A1A1A]">
                            {p.name}
                          </span>
                          <span className="font-mono-code text-[11px] text-[#8A867E]">
                            {p.id}
                          </span>
                          {p.configured && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#ECFDF3] border border-[#BBF7D0] text-[10.5px] font-medium text-[#166534]">
                              <Check className="w-2.5 h-2.5" />
                              {p.authLabel ||
                                p.authSource ||
                                t("auth.modal.badgeConfigured")}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 mt-0.5 text-[11px] text-[#6B6862]">
                          {p.authMethods.oauth && (
                            <span>
                              {p.authMethods.oauth.loginLabel ||
                                p.authMethods.oauth.name}
                            </span>
                          )}
                          {p.authMethods.oauth && p.authMethods.apiKey && (
                            <span>·</span>
                          )}
                          {p.authMethods.apiKey && (
                            <span>{p.authMethods.apiKey.name}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {p.authMethods.oauth && (
                          <button
                            type="button"
                            onClick={() => void startFlow(p.id, "oauth")}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#D4DFEE] bg-[#EEF3F9] hover:bg-[#DCE7F5] text-[11.5px] font-medium text-[#2B4C7E] cursor-pointer"
                          >
                            <UserCheck className="w-3 h-3" />
                            {t("auth.modal.actionSignIn")}
                          </button>
                        )}
                        {p.authMethods.apiKey && (
                          <button
                            type="button"
                            onClick={() => void startFlow(p.id, "api_key")}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11.5px] font-medium text-[#1A1A1A] cursor-pointer"
                          >
                            <KeyRound className="w-3 h-3 text-[#6B6862]" />
                            {t("auth.modal.actionApiKey")}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 2. Choose OAuth vs API Key when uniquely matched */}
          {view === "select-method" && methodProvider && (
            <div className="space-y-3">
              <div className="text-[13px] font-medium text-[#1A1A1A]">
                {t("auth.modal.chooseMethodTitle", {
                  provider: methodProvider.name,
                })}
              </div>
              <div className="grid grid-cols-1 gap-2.5">
                {methodProvider.authMethods.oauth && (
                  <button
                    type="button"
                    onClick={() => void startFlow(methodProvider.id, "oauth")}
                    className="p-4 rounded-lg border border-[#D4DFEE] bg-white hover:border-[#2B4C7E] hover:bg-[#FDFEFE] text-left cursor-pointer transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 text-[13px] font-semibold text-[#2B4C7E]">
                        <UserCheck className="w-4 h-4" />
                        {methodProvider.authMethods.oauth.loginLabel ||
                          t("auth.modal.chooseOAuthTitle")}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded bg-[#EEF3F9] text-[#2B4C7E]">
                        {methodProvider.authMethods.oauth.isSubscription
                          ? t("auth.modal.badgeSubscription")
                          : t("auth.modal.badgeOAuth")}
                      </span>
                    </div>
                    <p className="text-[12px] text-[#6B6862] mt-1">
                      {methodProvider.authMethods.oauth.name}
                    </p>
                  </button>
                )}

                {methodProvider.authMethods.apiKey && (
                  <button
                    type="button"
                    onClick={() => void startFlow(methodProvider.id, "api_key")}
                    className="p-4 rounded-lg border border-[#E7E5E0] bg-white hover:border-[#2B4C7E] hover:bg-[#FDFEFE] text-left cursor-pointer transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 text-[13px] font-semibold text-[#1A1A1A]">
                        <KeyRound className="w-4 h-4 text-[#6B6862]" />
                        {t("auth.modal.chooseApiKeyTitle")}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded bg-[#F3F1EC] text-[#6B6862]">
                        {t("auth.modal.badgeApiKey")}
                      </span>
                    </div>
                    <p className="text-[12px] text-[#6B6862] mt-1">
                      {methodProvider.authMethods.apiKey.name}
                    </p>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setView("select-provider")}
                className="inline-flex items-center gap-1.5 text-[12px] text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                {t("auth.modal.backToProviders")}
              </button>
            </div>
          )}

          {/* 3. Live Auth Flow (SSE driven) */}
          {view === "flow" && (
            <div className="space-y-3.5">
              {starting && (
                <div className="flex items-center gap-2 text-[12.5px] text-[#6B6862] py-4">
                  <Loader2 className="w-4 h-4 animate-spin text-[#2B4C7E]" />
                  <span>{t("auth.modal.starting")}</span>
                </div>
              )}

              {flowError && (
                <div className="rounded border border-[#F5C2C0] bg-[#FDECEC] px-3.5 py-2.5 text-[12.5px] text-[#B42318]">
                  {flowError}
                </div>
              )}

              {/* OAuth Browser Auth URL */}
              {authUrl && (
                <div className="rounded-lg border border-[#D4DFEE] bg-white p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {safeAuthUrl && (
                      <a
                        href={safeAuthUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-[#2B4C7E] hover:bg-[#223D66] text-white text-[12.5px] font-medium"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        {t("auth.modal.openSignInPage")}
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => copyText("authUrl", authUrl.url)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#E7E5E0] bg-[#FAF9F7] hover:bg-[#F3F1EC] text-[11.5px] text-[#1A1A1A] cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      {copiedKey === "authUrl"
                        ? t("auth.modal.copied")
                        : t("auth.modal.copyUrl")}
                    </button>
                  </div>
                  <div className="px-2.5 py-1.5 rounded bg-[#FAF9F7] border border-[#E7E5E0] font-mono-code text-[11px] text-[#6B6862] break-all select-all">
                    {authUrl.url}
                  </div>
                  {authUrl.instructions && (
                    <p className="text-[12px] text-[#6B6862] leading-relaxed">
                      {authUrl.instructions}
                    </p>
                  )}
                </div>
              )}

              {/* OAuth Device Code Card */}
              {deviceCode && (
                <div className="rounded-lg border border-[#D4DFEE] bg-white p-4 space-y-3">
                  <div className="text-[11.5px] font-medium text-[#6B6862]">
                    {t("auth.modal.deviceCodeLabel")}
                  </div>
                  <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-md bg-[#FAF9F7] border border-[#E7E5E0]">
                    <span className="font-mono-code text-[22px] font-semibold tracking-[0.18em] text-[#1A1A1A] select-all">
                      {deviceCode.userCode}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText("deviceCode", deviceCode.userCode)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11.5px] text-[#1A1A1A] cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      {copiedKey === "deviceCode"
                        ? t("auth.modal.copied")
                        : t("auth.modal.copyCode")}
                    </button>
                  </div>

                  {safeDeviceUri && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(deviceCode.userCode);
                          setCopiedKey("deviceCode");
                          window.open(
                            safeDeviceUri,
                            "_blank",
                            "noopener,noreferrer",
                          );
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-[#2B4C7E] hover:bg-[#223D66] text-white text-[12.5px] font-medium cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        {t("auth.modal.copyCodeAndOpen")}
                      </button>
                      <span className="font-mono-code text-[11px] text-[#6B6862] break-all">
                        {deviceCode.verificationUri}
                      </span>
                    </div>
                  )}

                  {!doneEvent && (
                    <div className="flex items-center gap-2 text-[12px] text-[#6B6862]">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2B4C7E]" />
                      <span>{t("auth.modal.waitingBrowser")}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Provider Info Callouts */}
              {infoItems.map((info, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-[#E7E5E0] bg-white px-3.5 py-2.5 text-[12px] text-[#1A1A1A] space-y-1.5"
                >
                  <p className="leading-relaxed">{info.message}</p>
                  {info.links && info.links.length > 0 && (
                    <div className="flex flex-wrap gap-3">
                      {info.links.map((lnk, lIdx) => {
                        const safe = toSafeWebUrl(lnk.url);
                        if (!safe) return null;
                        return (
                          <a
                            key={lIdx}
                            href={safe}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[#2B4C7E] hover:underline font-medium"
                          >
                            <ExternalLink className="w-3 h-3" />
                            {lnk.label || safe}
                          </a>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}

              {/* Active Prompt (select / text / secret / manual_code) */}
              {activePrompt && !doneEvent && (
                <div className="rounded-lg border border-[#E7E5E0] bg-white p-4 space-y-3">
                  <div className="text-[12.5px] font-medium text-[#1A1A1A]">
                    {activePrompt.promptType === "manual_code"
                      ? t("auth.modal.manualCodeHint")
                      : activePrompt.message}
                  </div>
                  {activePrompt.promptType === "manual_code" && (
                    <p className="text-[11.5px] text-[#6B6862]">
                      {activePrompt.message}
                    </p>
                  )}

                  {activePrompt.promptType === "select" &&
                  activePrompt.options ? (
                    <div className="space-y-2">
                      {activePrompt.options.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={submittingPrompt}
                          onClick={() => void submitPromptValue(opt.id)}
                          className="w-full text-left px-3.5 py-2.5 rounded-md border border-[#E7E5E0] bg-[#FAF9F7] hover:border-[#2B4C7E] hover:bg-[#EEF3F9]/50 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <div className="text-[12.5px] font-medium text-[#1A1A1A]">
                            {opt.label}
                          </div>
                          {opt.description && (
                            <div className="text-[11.5px] text-[#6B6862] mt-0.5">
                              {opt.description}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void submitPromptValue(promptInput);
                      }}
                      className="flex items-center gap-2"
                    >
                      <div className="relative flex-1">
                        <input
                          autoFocus
                          type={
                            activePrompt.promptType === "secret" && !showSecret
                              ? "password"
                              : "text"
                          }
                          value={promptInput}
                          onChange={(e) => setPromptInput(e.target.value)}
                          placeholder={activePrompt.placeholder || ""}
                          className="w-full px-3 py-1.5 pr-9 rounded border border-[#D6D3CC] bg-white font-mono-code text-[12.5px] outline-none focus:border-[#2B4C7E]"
                        />
                        {activePrompt.promptType === "secret" && (
                          <button
                            type="button"
                            onClick={() => setShowSecret((v) => !v)}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8A867E] hover:text-[#1A1A1A] cursor-pointer"
                          >
                            {showSecret ? (
                              <EyeOff className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                      <button
                        type="submit"
                        disabled={
                          submittingPrompt ||
                          (activePrompt.promptType !== "text" &&
                            !promptInput.trim())
                        }
                        className="px-3.5 py-1.5 rounded bg-[#2B4C7E] hover:bg-[#223D66] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50 shrink-0"
                      >
                        {submittingPrompt
                          ? t("auth.modal.submitting")
                          : t("auth.modal.submit")}
                      </button>
                    </form>
                  )}
                </div>
              )}

              {/* Live Progress Indicator */}
              {latestProgress && !doneEvent && (
                <div className="flex items-center gap-2 text-[12px] text-[#6B6862] px-1">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2B4C7E]" />
                  <span>{latestProgress}</span>
                </div>
              )}

              {/* Done Result */}
              {doneEvent && (
                <div
                  className={`rounded-lg border p-4 space-y-2.5 ${
                    doneEvent.ok
                      ? "border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]"
                      : "border-[#F5C2C0] bg-[#FDECEC] text-[#B42318]"
                  }`}
                >
                  <div className="flex items-start gap-2 font-medium text-[13px]">
                    {doneEvent.ok ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <span>{doneEvent.message}</span>
                  </div>

                  {doneEvent.selectedProvider && doneEvent.selectedModel && (
                    <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-white/80 border border-[#BBF7D0] font-mono-code text-[11.5px] text-[#166534]">
                      <Sparkles className="w-3 h-3" />
                      {t("auth.modal.activeModelBadge", {
                        provider: doneEvent.selectedProvider,
                        model: doneEvent.selectedModel,
                      })}
                    </div>
                  )}

                  {doneEvent.authPath && doneEvent.ok && (
                    <div className="text-[11px] font-mono-code opacity-85">
                      {t("auth.modal.savedTo", { path: doneEvent.authPath })}
                    </div>
                  )}

                  {doneEvent.warning && (
                    <div className="rounded border border-[#F3D9A4] bg-[#FEF6E7] px-2.5 py-1.5 text-[11.5px] text-[#9A5B13]">
                      {doneEvent.warning}
                    </div>
                  )}

                  {!doneEvent.ok &&
                    /fetch failed|ECONNREFUSED|ETIMEDOUT|timeout|network/i.test(
                      doneEvent.message,
                    ) && (
                      <div className="rounded border border-[#F3D9A4] bg-[#FEF6E7] px-2.5 py-1.5 text-[11.5px] text-[#9A5B13]">
                        {t("auth.modal.networkProxyHint", {
                          proxy: piStatus?.effectiveProxy?.url
                            ? `${piStatus.effectiveProxy.url} (${
                                piStatus.effectiveProxy.source === "settings"
                                  ? t("hub.models.proxySource.settings")
                                  : piStatus.effectiveProxy.source === "env"
                                    ? t("hub.models.proxySource.env")
                                    : t("hub.models.proxySource.system")
                              })`
                            : t("hub.models.proxyDirect"),
                        })}
                      </div>
                    )}
                </div>
              )}
            </div>
          )}

          {/* 4. Logout View */}
          {view === "logout" && (
            <div className="space-y-3">
              {logoutToast && (
                <div
                  className={`rounded border px-3.5 py-2.5 text-[12px] ${
                    logoutToast.ok
                      ? "border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]"
                      : "border-[#F5C2C0] bg-[#FDECEC] text-[#B42318]"
                  }`}
                >
                  {logoutToast.message}
                </div>
              )}

              {!piStatus?.storedCredentials?.length ? (
                <div className="rounded-lg border border-dashed border-[#D6D3CC] bg-white px-5 py-8 text-center text-[12.5px] text-[#6B6862]">
                  {t("auth.modal.logoutEmpty")}
                </div>
              ) : (
                <div className="bg-white border border-[#E7E5E0] rounded-lg divide-y divide-[#F3F1EC] overflow-hidden">
                  {piStatus.storedCredentials.map((cred) => (
                    <div
                      key={cred.providerId}
                      className="px-4 py-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-semibold text-[#1A1A1A]">
                            {cred.name}
                          </span>
                          <span className="font-mono-code text-[11px] text-[#8A867E]">
                            {cred.providerId}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#6B6862] mt-0.5">
                          {cred.type === "oauth"
                            ? t("auth.modal.storedOAuth")
                            : t("auth.modal.storedApiKey")}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={loggingOutId === cred.providerId}
                        onClick={async () => {
                          setLoggingOutId(cred.providerId);
                          setLogoutToast(null);
                          try {
                            const res = await api.logoutPiProvider(
                              cred.providerId,
                            );
                            await onAuthChanged();
                            setLogoutToast({ ok: true, message: res.message });
                          } catch (err) {
                            setLogoutToast({
                              ok: false,
                              message:
                                err instanceof Error
                                  ? err.message
                                  : String(err),
                            });
                          } finally {
                            setLoggingOutId(null);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#F5C2C0] bg-[#FDECEC] hover:bg-[#FAD9D8] text-[12px] font-medium text-[#B42318] cursor-pointer disabled:opacity-50"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        {loggingOutId === cred.providerId
                          ? t("auth.modal.loggingOut")
                          : t("auth.modal.logoutButton")}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-white border-t border-[#E7E5E0] flex items-center justify-between gap-3">
          {view === "flow" && !doneEvent ? (
            <>
              <span className="text-[11px] font-mono-code text-[#8A867E]">
                {flowProviderId} · {flowAuthType}
              </span>
              <button
                type="button"
                onClick={handleClose}
                className="px-3 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] text-[#6B6862] cursor-pointer"
              >
                {t("auth.modal.cancelLogin")}
              </button>
            </>
          ) : view === "flow" && doneEvent ? (
            <>
              <button
                type="button"
                onClick={() => setView("select-provider")}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] text-[#6B6862] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                {t("auth.modal.backToProviders")}
              </button>
              <div className="flex items-center gap-2">
                {!doneEvent.ok && (
                  <button
                    type="button"
                    onClick={() => void startFlow(flowProviderId, flowAuthType)}
                    className="px-3 py-1.5 rounded border border-[#D4DFEE] bg-[#EEF3F9] hover:bg-[#DCE7F5] text-[12px] font-medium text-[#2B4C7E] cursor-pointer"
                  >
                    {t("auth.modal.tryAgain")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-3.5 py-1.5 rounded bg-[#2B4C7E] hover:bg-[#223D66] text-white text-[12px] font-medium cursor-pointer"
                >
                  {t("auth.modal.doneButton")}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="min-w-0 flex items-center gap-2 text-[11px] font-mono-code text-[#8A867E]">
                <span className="truncate">
                  {piStatus?.agentDir || "~/.pi/agent"}
                </span>
                {piStatus?.effectiveProxy?.url && (
                  <span className="shrink-0 px-1.5 py-0.5 rounded bg-[#F3F1EC] border border-[#E7E5E0] text-[#5C5852]">
                    Proxy: {piStatus.effectiveProxy.url}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={handleClose}
                className="px-3 py-1.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[12px] text-[#1A1A1A] cursor-pointer shrink-0"
              >
                {t("auth.modal.doneButton")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
