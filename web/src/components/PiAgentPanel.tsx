import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FilePlus2,
  GitBranch,
  Image as ImageIcon,
  Plus,
  Send,
  Slash,
  Square,
  Terminal,
  X,
} from "lucide-react";
import katex from "katex";
import { marked } from "marked";
import { api, consumeSSE } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  PiLoginRequest,
  PiStatus,
  RenderedChatMessage,
  SessionStateSnapshot,
  SkillItem,
} from "../types";

interface PiAgentPanelProps {
  mode: "write" | "read";
  skills: SkillItem[];
  commands: Array<{ pluginId: string; name: string; description: string; usage?: string }>;
  piStatus: PiStatus | null;
  activeContextLabel?: string;
  activeContextFiles?: string[];
  activeTexFile?: string;
  queuedAsk?: {
    nonce: number;
    prompt: string;
    regionImageBase64?: string;
    regionLabel?: string;
    sourceSnippet?: string;
  } | null;
  onInsertIntoFile?: (targetFile: string, snippet: string) => Promise<void>;
  onOpenModelsSettings: () => void;
  onOpenLoginModal?: (opts?: PiLoginRequest) => void;
  onWorkspaceMutated?: () => void;
}

function renderMarkdownWithKatex(raw: string): string {
  // Protect display $$...$$ and inline $...$ blocks before marked parses markdown
  const placeholders: string[] = [];
  const protect = (html: string) => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `@@KATEX_${idx}@@`;
  };

  let text = raw.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => {
    try {
      return protect(
        `<div class="my-2 overflow-x-auto">${katex.renderToString(expr.trim(), {
          displayMode: true,
          throwOnError: false,
        })}</div>`,
      );
    } catch {
      return _m;
    }
  });

  text = text.replace(/(?<!\\)\$([^$\n]+?)\$/g, (_m, expr: string) => {
    try {
      return protect(
        katex.renderToString(expr.trim(), {
          displayMode: false,
          throwOnError: false,
        }),
      );
    } catch {
      return _m;
    }
  });

  let html = marked.parse(text, { breaks: true }) as string;
  html = html.replace(/@@KATEX_(\d+)@@/g, (_m, idxStr: string) => {
    return placeholders[Number(idxStr)] || "";
  });
  return html;
}

function extractCitationOrSnippet(text: string): {
  citeCmd: string | null;
  latexSnippet: string;
} {
  const citeMatch = text.match(/\\cite[a-zA-Z*]*\{[^}]+\}/);
  const codeBlockMatch = text.match(/```(?:latex|tex)?\s*\n([\s\S]*?)```/);
  return {
    citeCmd: citeMatch ? citeMatch[0] : null,
    latexSnippet: codeBlockMatch ? codeBlockMatch[1].trim() : text.trim(),
  };
}

export function PiAgentPanel({
  mode,
  skills,
  commands,
  piStatus,
  activeContextLabel,
  activeContextFiles,
  activeTexFile = "sections/02-related.tex",
  queuedAsk,
  onInsertIntoFile,
  onOpenModelsSettings,
  onOpenLoginModal,
  onWorkspaceMutated,
}: PiAgentPanelProps) {
  const { t, tx } = useI18n();
  const [session, setSession] = useState<SessionStateSnapshot | null>(null);
  const [selectedSkillId, setSelectedSkillId] = useState<string>("");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [includeContext, setIncludeContext] = useState(true);
  const [draftInput, setDraftInput] = useState("");
  const [pendingRegion, setPendingRegion] = useState<{
    imageBase64?: string;
    label: string;
    sourceSnippet?: string;
  } | null>(null);

  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [activeTools, setActiveTools] = useState<
    Array<{
      id: string;
      name: string;
      args: unknown;
      done: boolean;
      isError?: boolean;
      durationMs?: number;
      result?: string;
    }>
  >([]);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [errorBanner, setErrorBanner] = useState<{ code?: string; message: string } | null>(
    null,
  );
  const [showCommands, setShowCommands] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const handledNonceRef = useRef<number>(0);

  // Initialize default skill + load latest session
  useEffect(() => {
    const preferred =
      skills.find((s) => s.enabled && (s.scope === mode || s.scope === "both")) ||
      skills[0];
    if (preferred && !selectedSkillId) {
      setSelectedSkillId(preferred.id);
    }
  }, [skills, mode, selectedSkillId]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await api.getSessions();
        const firstId = list.sessions[0]?.id;
        const snap = firstId
          ? (await api.getSession(firstId)).session
          : (await api.createSession(t("pi.defaultSessionName"))).session;
        if (alive) setSession(snap);
      } catch {
        // ignore startup load errors
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [session?.messages.length, streamingText, activeTools.length]);

  const activeProviderModels = useMemo(() => {
    if (!piStatus) return [];
    const prov = piStatus.providers.find((p) => p.id === piStatus.activeProvider);
    return prov?.models || [];
  }, [piStatus]);

  const sendMessage = async (
    overridePrompt?: string,
    overrideRegion?: {
      imageBase64?: string;
      label: string;
      sourceSnippet?: string;
    } | null,
  ) => {
    const rawText = (overridePrompt ?? draftInput).trim();
    if (!rawText || !session || streaming) return;

    // Native Pi CLI slash commands (/login, /logout, /model)
    if (rawText === "/login" || rawText.startsWith("/login ")) {
      const query = rawText.slice("/login".length).trim();
      setDraftInput("");
      setShowCommands(false);
      setErrorBanner(null);
      onOpenLoginModal?.({
        mode: "login",
        query: query || undefined,
      });
      return;
    }
    if (rawText === "/logout" || rawText.startsWith("/logout ")) {
      setDraftInput("");
      setShowCommands(false);
      setErrorBanner(null);
      onOpenLoginModal?.({ mode: "logout" });
      return;
    }
    if (rawText === "/model" || rawText.startsWith("/model ")) {
      setDraftInput("");
      setShowCommands(false);
      setErrorBanner(null);
      onOpenModelsSettings();
      return;
    }

    // Slash command shortcut dispatched directly to plugin host
    if (rawText.startsWith("/") && !rawText.startsWith("/skill")) {
      const spaceIdx = rawText.indexOf(" ");
      const cmdName = (spaceIdx === -1 ? rawText : rawText.slice(0, spaceIdx)).slice(1);
      const cmdArgs = spaceIdx === -1 ? "" : rawText.slice(spaceIdx + 1);
      if (commands.some((c) => c.name === cmdName)) {
        setDraftInput("");
        setErrorBanner(null);
        try {
          const res = await api.runCommand(cmdName, cmdArgs);
          setActiveTools([
            {
              id: `cmd-${Date.now()}`,
              name: `/${cmdName}`,
              args: cmdArgs,
              done: true,
              isError: !res.ok,
              result: JSON.stringify(res.result ?? res.error, null, 2),
            },
          ]);
        } catch (err) {
          setErrorBanner({
            message: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }
    }

    const region = overrideRegion !== undefined ? overrideRegion : pendingRegion;
    const messageToSend =
      region?.sourceSnippet && !rawText.includes(region.sourceSnippet)
        ? `${rawText}\n\n\`\`\`tex\n${region.sourceSnippet}\n\`\`\``
        : rawText;
    if (!overridePrompt) setDraftInput("");
    setPendingRegion(null);
    setErrorBanner(null);
    setStreaming(true);
    setStreamingText("");
    setActiveTools([]);

    // Optimistically show user message
    const optimisticUser: RenderedChatMessage = {
      id: `tmp-${Date.now()}`,
      parentId: session.activeLeafId,
      role: "user",
      text: rawText,
      imagePreview: region?.imageBase64,
      timestamp: Date.now(),
    };
    setSession((prev) =>
      prev ? { ...prev, messages: [...prev.messages, optimisticUser] } : prev,
    );

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      await consumeSSE(
        `/api/pi/sessions/${encodeURIComponent(session.id)}/chat`,
        {
          message: messageToSend,
          mode,
          skillId: selectedSkillId || undefined,
          contextFiles: includeContext ? activeContextFiles : undefined,
          regionImageBase64: region?.imageBase64,
          regionLabel: region?.label,
          modelOverride: selectedModel || undefined,
        },
        (ev) => {
          if (ev.type === "delta") {
            setStreamingText(String(ev.text || ""));
          } else if (ev.type === "tool_start") {
            setActiveTools((prev) => [
              ...prev,
              {
                id: String(ev.toolCallId),
                name: String(ev.toolName),
                args: ev.args,
                done: false,
              },
            ]);
          } else if (ev.type === "tool_end") {
            setActiveTools((prev) =>
              prev.map((t) =>
                t.id === String(ev.toolCallId)
                  ? {
                      ...t,
                      done: true,
                      isError: Boolean(ev.isError),
                      durationMs:
                        typeof ev.durationMs === "number" ? ev.durationMs : undefined,
                      result:
                        typeof ev.result === "string"
                          ? ev.result
                          : JSON.stringify(ev.result, null, 2),
                    }
                  : t,
              ),
            );
            onWorkspaceMutated?.();
          } else if (ev.type === "done") {
            if (ev.session) {
              setSession(ev.session as SessionStateSnapshot);
            }
            setStreamingText("");
            setStreaming(false);
          } else if (ev.type === "error") {
            setErrorBanner({
              code: ev.code ? String(ev.code) : undefined,
              message: String(ev.message || t("pi.chatFailed")),
            });
            setStreaming(false);
          }
        },
        ac.signal,
      );
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setErrorBanner({
          message: err instanceof Error ? err.message : String(err),
        });
      }
      setStreaming(false);
    }
  };

  // Triggered when WriteStudio's PDF context menu or ReadStudio's region toolbar asks Pi
  useEffect(() => {
    if (!queuedAsk || queuedAsk.nonce === handledNonceRef.current || !session) return;
    handledNonceRef.current = queuedAsk.nonce;
    const region =
      queuedAsk.regionLabel &&
      (queuedAsk.regionImageBase64 || queuedAsk.sourceSnippet)
        ? {
            imageBase64: queuedAsk.regionImageBase64,
            label: queuedAsk.regionLabel,
            sourceSnippet: queuedAsk.sourceSnippet,
          }
        : null;

    if (queuedAsk.prompt.trim()) {
      void sendMessage(queuedAsk.prompt, region);
    } else if (region) {
      setPendingRegion(region);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [queuedAsk, session]);

  const handleBranch = async () => {
    if (!session) return;
    const parentTarget =
      session.messages.length >= 2
        ? session.messages[session.messages.length - 2].id
        : session.activeLeafId || "root";
    const label = `branch-${session.branches.length + 1}`;
    const res = await api.branchSession(session.id, parentTarget, label);
    setSession(res.session);
  };

  const handleNewSession = async () => {
    const res = await api.createSession(
      t("pi.sessionPrefix", { time: new Date().toLocaleTimeString() }),
    );
    setSession(res.session);
    setActiveTools([]);
    setErrorBanner(null);
  };

  const activeBranch =
    session?.branches.find((b) => b.active) || session?.branches[0];
  const currentSkill = skills.find((s) => s.id === selectedSkillId);

  return (
    <aside className="h-full w-full flex flex-col bg-white border-l border-[#E7E5E0] min-w-0">
      {/* Slim Tree-Branch Header matching Stitch Read Studio */}
      <div className="px-3 py-2 border-b border-[#E7E5E0] flex items-center justify-between gap-2 shrink-0 bg-[#FDFCFB]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F3F1EC] border border-[#E7E5E0] text-[11px] font-mono-code text-[#1A1A1A] max-w-[145px] truncate">
            <GitBranch className="w-3 h-3 text-[#2B4C7E] shrink-0" />
            <select
              value={activeBranch?.leafId || ""}
              onChange={async (e) => {
                if (!session) return;
                const res = await api.switchSessionBranch(session.id, e.target.value);
                setSession(res.session);
              }}
              className="bg-transparent border-0 outline-none text-[11px] font-mono-code truncate cursor-pointer pr-1"
            >
              {(session?.branches || []).map((b) => (
                <option key={b.leafId} value={b.leafId}>
                  {t("pi.branchOption", { label: b.label })}
                </option>
              ))}
            </select>
          </span>

          <select
            value={selectedSkillId}
            onChange={(e) => setSelectedSkillId(e.target.value)}
            title={t("pi.activeSkillTitle")}
            className="px-2 py-0.5 rounded bg-[#EEF3F9] border border-[#D4DFEE] text-[11px] font-medium text-[#2B4C7E] outline-none cursor-pointer max-w-[115px] truncate"
          >
            <option value="">{t("pi.defaultPi")}</option>
            {skills.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void handleBranch()}
            title={t("pi.branchTitle")}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#E7E5E0] hover:bg-[#F3F1EC] text-[11px] font-medium text-[#1A1A1A] cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            {t("pi.branch")}
          </button>
          <button
            type="button"
            onClick={() => void handleNewSession()}
            title={t("pi.newSessionTitle")}
            className="px-1.5 py-0.5 rounded border border-[#E7E5E0] hover:bg-[#F3F1EC] text-[11px] text-[#6B6862] cursor-pointer"
          >
            {t("pi.newSession")}
          </button>
        </div>
      </div>

      {/* Editorial Conversation Stream */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4 select-text"
      >
        {piStatus && !piStatus.ready && (
          <div className="rounded-lg border border-[#E7E5E0] bg-[#FAF9F7] p-3 text-[12px] text-[#6B6862]">
            <div className="font-medium text-[#1A1A1A] mb-1">
              {t("pi.noKeyTitle")}
            </div>
            <p className="leading-relaxed mb-2.5">{t("pi.noKeyBody")}</p>
            <div className="flex flex-wrap items-center gap-2">
              {onOpenLoginModal && (
                <button
                  type="button"
                  onClick={() => onOpenLoginModal({ mode: "login" })}
                  className="px-2.5 py-1 rounded bg-[#2B4C7E] text-white text-[11px] font-medium hover:bg-[#223D66] cursor-pointer"
                >
                  {t("pi.signInAction")}
                </button>
              )}
              <button
                type="button"
                onClick={onOpenModelsSettings}
                className="px-2.5 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11px] font-medium text-[#1A1A1A] cursor-pointer"
              >
                {t("pi.noKeyAction")}
              </button>
            </div>
          </div>
        )}

        {session && session.messages.length === 0 && !streaming && (
          <div className="py-6 text-[12.5px] text-[#6B6862] leading-relaxed space-y-2">
            <div className="font-medium text-[#1A1A1A]">
              <span className="font-serif-paper text-[#2B4C7E] mr-1">π</span>
              {t("pi.copilotTitle")}
            </div>
            <p>
              {mode === "read" ? t("pi.copilotRead") : t("pi.copilotWrite")}
            </p>
            {currentSkill && (
              <div className="text-[11px] text-[#6B6862]">
                {t("pi.activeSkillLabel")}{" "}
                <span className="font-mono-code text-[#1A1A1A]">
                  {currentSkill.filename}
                </span>
              </div>
            )}
          </div>
        )}

        {(session?.messages || []).map((msg) => {
          if (msg.role === "user") {
            return (
              <div key={msg.id} className="space-y-1.5 pb-2 border-b border-[#F0EEE9]">
                <div className="text-[11px] font-medium text-[#6B6862]">
                  {t("pi.role.you")}
                </div>
                {msg.imagePreview && (
                  <div className="rounded border border-[#E7E5E0] bg-[#F9F8F6] p-1.5 inline-block max-w-full">
                    <img
                      src={msg.imagePreview}
                      alt={t("pi.regionAlt")}
                      className="max-h-28 rounded object-contain"
                    />
                  </div>
                )}
                <div className="text-[13px] text-[#1A1A1A] leading-relaxed whitespace-pre-wrap">
                  {msg.text}
                </div>
              </div>
            );
          }

          const { citeCmd, latexSnippet } = extractCitationOrSnippet(msg.text);
          return (
            <div key={msg.id} className="space-y-2 pb-3 border-b border-[#E7E5E0]">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#2B4C7E]">
                <span className="font-serif-paper text-[13px] leading-none">π</span>
                <span>{t("pi.role.pi")}</span>
              </div>

              {msg.toolCalls && msg.toolCalls.length > 0 && (
                <div className="space-y-1">
                  {msg.toolCalls.map((tc) => {
                    const isOpen = Boolean(expandedTools[tc.id]);
                    return (
                      <div
                        key={tc.id}
                        className="rounded border border-[#E7E5E0] bg-[#FAF9F7] text-[11px]"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTools((prev) => ({
                              ...prev,
                              [tc.id]: !prev[tc.id],
                            }))
                          }
                          className="w-full px-2.5 py-1.5 flex items-center gap-1.5 text-left text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
                        >
                          {isOpen ? (
                            <ChevronDown className="w-3 h-3 shrink-0" />
                          ) : (
                            <ChevronRight className="w-3 h-3 shrink-0" />
                          )}
                          <Terminal className="w-3 h-3 shrink-0 text-[#2B4C7E]" />
                          <span className="font-mono-code font-medium text-[#1A1A1A]">
                            {tc.name}
                          </span>
                          <span className="truncate flex-1">
                            {tc.isError
                              ? t("pi.tool.failed")
                              : t("pi.tool.completed")}
                          </span>
                        </button>
                        {isOpen && tc.result && (
                          <pre className="px-2.5 pb-2 pt-1 border-t border-[#E7E5E0] font-mono-code text-[11px] text-[#1A1A1A] overflow-x-auto max-h-40 whitespace-pre-wrap">
                            {tc.result}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div
                className="pi-markdown text-[13px] text-[#1A1A1A] leading-relaxed"
                dangerouslySetInnerHTML={{
                  __html: renderMarkdownWithKatex(msg.text),
                }}
              />

              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                {onInsertIntoFile && (
                  <button
                    type="button"
                    onClick={() => void onInsertIntoFile(activeTexFile, latexSnippet)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11px] font-medium text-[#1A1A1A] cursor-pointer"
                  >
                    <FilePlus2 className="w-3 h-3 text-[#2B4C7E]" />
                    {t("pi.insertInto", { file: activeTexFile })}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const toCopy = citeCmd || latexSnippet;
                    void navigator.clipboard.writeText(toCopy);
                    setCopiedId(msg.id);
                    setTimeout(() => setCopiedId(null), 1500);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11px] font-mono-code text-[#6B6862] cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  {copiedId === msg.id
                    ? t("pi.copied")
                    : citeCmd
                      ? t("pi.copyCite", { citeCmd })
                      : t("pi.copySnippet")}
                </button>
              </div>
            </div>
          );
        })}

        {/* Active streaming turn */}
        {streaming && (
          <div className="space-y-2 pb-2">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#2B4C7E]">
              <span className="font-serif-paper text-[13px] leading-none">π</span>
              <span>{t("pi.thinking")}</span>
            </div>
            {activeTools.map((tc) => (
              <div
                key={tc.id}
                className="rounded border border-[#E7E5E0] bg-[#FAF9F7] px-2.5 py-1.5 flex items-center gap-1.5 text-[11px] text-[#6B6862]"
              >
                <Terminal className="w-3 h-3 text-[#2B4C7E]" />
                <span className="font-mono-code text-[#1A1A1A]">{tc.name}</span>
                <span>
                  {tc.done
                    ? tc.durationMs
                      ? `· ${(tc.durationMs / 1000).toFixed(2)}s`
                      : t("pi.tool.done")
                    : t("pi.tool.running")}
                </span>
              </div>
            ))}
            {streamingText && (
              <div
                className="pi-markdown text-[13px] text-[#1A1A1A] leading-relaxed"
                dangerouslySetInnerHTML={{
                  __html: renderMarkdownWithKatex(streamingText),
                }}
              />
            )}
          </div>
        )}

        {errorBanner && (
          <div className="rounded border border-[#F5C2C0] bg-[#FDECEC] px-3 py-2 text-[12px] text-[#B42318] flex items-center justify-between gap-2">
            <span>{errorBanner.message}</span>
            {errorBanner.code === "NO_API_KEY" && (
              <button
                type="button"
                onClick={onOpenModelsSettings}
                className="underline font-medium shrink-0 cursor-pointer"
              >
                {t("pi.modelsLink")}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Minimalist Bottom Composer matching Stitch Read Studio */}
      <div className="p-2.5 border-t border-[#E7E5E0] bg-white shrink-0">
        {pendingRegion && (
          <div className="mb-2 px-2.5 py-1.5 rounded border border-[#E7E5E0] bg-[#F9F8F6] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {pendingRegion.imageBase64 ? (
                <ImageIcon className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
              ) : (
                <FileCode2 className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
              )}
              <span className="text-[11px] font-medium text-[#1A1A1A] truncate">
                {pendingRegion.label}
              </span>
              {pendingRegion.sourceSnippet && (
                <span className="px-1 py-0.5 rounded bg-[#EEF3F9] border border-[#D4DFEE] text-[9.5px] font-mono-code text-[#2B4C7E] shrink-0">
                  LaTeX
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setPendingRegion(null)}
              className="text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {showCommands && (
          <div className="mb-2 rounded border border-[#E7E5E0] bg-[#FAF9F7] p-1.5 space-y-0.5 max-h-40 overflow-y-auto">
            {onOpenLoginModal && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setShowCommands(false);
                    onOpenLoginModal({ mode: "login" });
                  }}
                  className="w-full px-2 py-1 rounded text-left hover:bg-[#EFECE6] flex items-center justify-between gap-2 text-[11px] cursor-pointer"
                >
                  <span className="font-mono-code text-[#2B4C7E]">/login</span>
                  <span className="text-[#6B6862] truncate">
                    {t("pi.cmdLoginDesc")}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCommands(false);
                    onOpenLoginModal({ mode: "logout" });
                  }}
                  className="w-full px-2 py-1 rounded text-left hover:bg-[#EFECE6] flex items-center justify-between gap-2 text-[11px] cursor-pointer"
                >
                  <span className="font-mono-code text-[#2B4C7E]">/logout</span>
                  <span className="text-[#6B6862] truncate">
                    {t("pi.cmdLogoutDesc")}
                  </span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setShowCommands(false);
                onOpenModelsSettings();
              }}
              className="w-full px-2 py-1 rounded text-left hover:bg-[#EFECE6] flex items-center justify-between gap-2 text-[11px] cursor-pointer"
            >
              <span className="font-mono-code text-[#2B4C7E]">/model</span>
              <span className="text-[#6B6862] truncate">
                {t("pi.cmdModelDesc")}
              </span>
            </button>
            {commands.map((cmd) => (
              <button
                key={cmd.name}
                type="button"
                onClick={() => {
                  setDraftInput(`/${cmd.name} `);
                  setShowCommands(false);
                }}
                className="w-full px-2 py-1 rounded text-left hover:bg-[#EFECE6] flex items-center justify-between gap-2 text-[11px] cursor-pointer"
              >
                <span className="font-mono-code text-[#2B4C7E]">/{cmd.name}</span>
                <span className="text-[#6B6862] truncate">{tx(cmd.description)}</span>
              </button>
            ))}
          </div>
        )}

        <div className="rounded-lg border border-[#D6D3CC] bg-[#FDFCFB] px-2.5 py-2 focus-within:border-[#2B4C7E] transition-colors">
          <textarea
            ref={textareaRef}
            rows={2}
            value={draftInput}
            onChange={(e) => setDraftInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            placeholder={
              mode === "read"
                ? t("pi.placeholder.read")
                : t("pi.placeholder.write")
            }
            className="w-full resize-none bg-transparent border-0 outline-none text-[12.5px] text-[#1A1A1A] placeholder:text-[#9A968E] leading-relaxed"
          />

          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#F0EEE9]">
            <div className="flex items-center gap-1.5 min-w-0">
              {activeContextLabel && (
                <button
                  type="button"
                  onClick={() => setIncludeContext((v) => !v)}
                  className={`px-1.5 py-0.5 rounded text-[11px] font-mono-code border cursor-pointer truncate max-w-[130px] ${
                    includeContext
                      ? "bg-[#EEF3F9] border-[#D4DFEE] text-[#2B4C7E]"
                      : "bg-[#F3F1EC] border-[#E7E5E0] text-[#6B6862]"
                  }`}
                  title={t("pi.toggleContextTitle")}
                >
                  {activeContextLabel}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowCommands((v) => !v)}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] font-mono-code text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#F3F1EC] cursor-pointer"
                title={t("pi.commandsTitle")}
              >
                <Slash className="w-3 h-3" />
                {t("pi.cmdButton")}
              </button>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <select
                value={selectedModel || piStatus?.activeModel || ""}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="text-[11px] text-[#6B6862] bg-transparent border-0 outline-none cursor-pointer max-w-[115px] truncate"
              >
                {activeProviderModels.length > 0 ? (
                  activeProviderModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                    </option>
                  ))
                ) : (
                  <option value={piStatus?.activeModel || ""}>
                    {piStatus?.activeModel || t("pi.configureModel")}
                  </option>
                )}
              </select>

              {streaming ? (
                <button
                  type="button"
                  onClick={() => {
                    abortRef.current?.abort();
                    setStreaming(false);
                  }}
                  className="p-1.5 rounded bg-[#B42318] text-white hover:opacity-90 cursor-pointer"
                  title={t("pi.stop")}
                >
                  <Square className="w-3 h-3 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void sendMessage()}
                  disabled={!draftInput.trim()}
                  className="p-1.5 rounded bg-[#2B4C7E] text-white hover:bg-[#223D66] disabled:opacity-40 cursor-pointer"
                  title={t("pi.send")}
                >
                  <Send className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
