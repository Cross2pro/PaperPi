import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileCode2,
  FilePlus2,
  GitBranch,
  History,
  Image as ImageIcon,
  Link2,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Send,
  Slash,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import katex from "katex";
import { marked } from "marked";
import { api, consumeSSE } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  ChatContextRef,
  PiLoginRequest,
  PiStatus,
  QueuedPiAsk,
  RenderedChatMessage,
  SessionStateSnapshot,
  SessionSummaryItem,
  SkillItem,
} from "../types";
import {
  filterSlashCommands,
  formatContextRefLinkText,
  formatRelativeSessionTime,
  getContextRefSignature,
  parseInlineMessageParts,
  parseSlashCommandQuery,
} from "../utils/piContextRefs";
import {
  InlineRefComposer,
  type InlineComposerSnapshot,
  type InlineRefComposerHandle,
} from "./InlineRefComposer";

interface PiAgentPanelProps {
  mode: "write" | "read";
  workspaceRoot?: string;
  skills: SkillItem[];
  commands: Array<{
    pluginId: string;
    name: string;
    description: string;
    usage?: string;
  }>;
  piStatus: PiStatus | null;
  activeContextLabel?: string;
  activeContextFiles?: string[];
  activeTexFile?: string;
  queuedAsk?: QueuedPiAsk | null;
  onQueuedAskConsumed?: () => void;
  onNavigateReference?: (ref: ChatContextRef) => void;
  onInsertIntoFile?: (targetFile: string, snippet: string) => Promise<void>;
  onOpenModelsSettings: () => void;
  onOpenLoginModal?: (opts?: PiLoginRequest) => void;
  onWorkspaceMutated?: () => void;
}

interface SlashCommandItem {
  id: string;
  name: string;
  description: string;
  badge?: string;
  kind: "builtin" | "plugin" | "skill";
  run: () => void | Promise<void>;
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
  workspaceRoot,
  skills,
  commands,
  piStatus,
  activeContextLabel,
  activeContextFiles,
  activeTexFile = "sections/02-related.tex",
  queuedAsk,
  onQueuedAskConsumed,
  onNavigateReference,
  onInsertIntoFile,
  onOpenModelsSettings,
  onOpenLoginModal,
  onWorkspaceMutated,
}: PiAgentPanelProps) {
  const { t, tx, locale } = useI18n();
  const [session, setSession] = useState<SessionStateSnapshot | null>(null);
  const [selectedSkillId, setSelectedSkillId] = useState<string>("");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [includeContext, setIncludeContext] = useState(true);
  const [draftSnapshot, setDraftSnapshot] = useState<InlineComposerSnapshot>({
    text: "",
    refIdsInOrder: [],
  });
  const [pendingRefs, setPendingRefs] = useState<ChatContextRef[]>([]);
  const pendingRefsRef = useRef<ChatContextRef[]>([]);
  pendingRefsRef.current = pendingRefs;
  const [expandedRefKey, setExpandedRefKey] = useState<string | null>(null);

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
  const [errorBanner, setErrorBanner] = useState<{
    code?: string;
    message: string;
  } | null>(null);

  // Slash command palette state
  const [manualCommandsOpen, setManualCommandsOpen] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [selectedCmdIndex, setSelectedCmdIndex] = useState(0);

  // History viewer state
  const [showHistory, setShowHistory] = useState(false);
  const [sessionsList, setSessionsList] = useState<SessionSummaryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historySearch, setHistorySearch] = useState("");
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(
    null,
  );
  const [renameDraft, setRenameDraft] = useState("");

  const [copiedId, setCopiedId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<InlineRefComposerHandle | null>(null);
  const cmdItemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const handledNonceRef = useRef<number>(0);

  const refreshSessionsList = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await api.getSessions();
      setSessionsList(res.sessions);
      return res.sessions;
    } catch {
      return [];
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  // Initialize default skill
  useEffect(() => {
    const preferred =
      skills.find((s) => s.enabled && (s.scope === mode || s.scope === "both")) ||
      skills[0];
    if (preferred && !selectedSkillId) {
      setSelectedSkillId(preferred.id);
    }
  }, [skills, mode, selectedSkillId]);

  // Load latest session & sessions list on mount / workspace change
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await api.getSessions();
        if (!alive) return;
        setSessionsList(list.sessions);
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
  }, [workspaceRoot]);

  useEffect(() => {
    if (showHistory) {
      void refreshSessionsList();
    }
  }, [showHistory, refreshSessionsList]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [session?.messages.length, streamingText, activeTools.length]);

  const activeProviderModels = useMemo(() => {
    if (!piStatus) return [];
    const prov = piStatus.providers.find((p) => p.id === piStatus.activeProvider);
    return prov?.models || [];
  }, [piStatus]);

  const handleBranch = useCallback(async () => {
    if (!session) return;
    const parentTarget =
      session.messages.length >= 2
        ? session.messages[session.messages.length - 2].id
        : session.activeLeafId || "root";
    const label = `branch-${session.branches.length + 1}`;
    const res = await api.branchSession(session.id, parentTarget, label);
    setSession(res.session);
  }, [session]);

  const handleNewSession = useCallback(async () => {
    const res = await api.createSession(
      t("pi.sessionPrefix", { time: new Date().toLocaleTimeString() }),
    );
    setSession(res.session);
    setActiveTools([]);
    setErrorBanner(null);
    setShowHistory(false);
    setExpandedRefKey(null);
    void refreshSessionsList();
  }, [refreshSessionsList, t]);

  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      if (streaming) return;
      try {
        const res = await api.getSession(sessionId);
        setSession(res.session);
        setActiveTools([]);
        setErrorBanner(null);
        setExpandedRefKey(null);
        setShowHistory(false);
      } catch (err) {
        setErrorBanner({
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [streaming],
  );

  const handleCommitRename = useCallback(
    async (sessionId: string) => {
      const nextName = renameDraft.trim();
      setRenamingSessionId(null);
      if (!nextName || sessionId === "draft-session") return;
      try {
        const res = await api.renameSession(sessionId, nextName);
        if (session?.id === sessionId) {
          setSession(res.session);
        }
        await refreshSessionsList();
      } catch (err) {
        setErrorBanner({
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [refreshSessionsList, renameDraft, session?.id],
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      if (streaming) return;
      try {
        await api.deleteSession(sessionId);
        const list = await refreshSessionsList();
        if (session?.id === sessionId) {
          const nextId = list.find((s) => s.id !== sessionId)?.id;
          if (nextId) {
            const nextSnap = await api.getSession(nextId);
            setSession(nextSnap.session);
          } else {
            const created = await api.createSession(t("pi.defaultSessionName"));
            setSession(created.session);
          }
          setActiveTools([]);
          setErrorBanner(null);
        }
      } catch (err) {
        setErrorBanner({
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [refreshSessionsList, session?.id, streaming, t],
  );

  const runPluginSlashCommand = useCallback(
    async (cmdName: string, cmdArgs: string) => {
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
    },
    [],
  );

  const closeCommandPopup = useCallback(() => {
    setManualCommandsOpen(false);
    setSlashDismissed(true);
  }, []);

  const allSlashCommands = useMemo<SlashCommandItem[]>(() => {
    const items: SlashCommandItem[] = [];
    if (onOpenLoginModal) {
      items.push({
        id: "builtin:login",
        name: "login",
        description: t("pi.cmdLoginDesc"),
        badge: t("pi.cmdBuiltinBadge"),
        kind: "builtin",
        run: () => {
          editorRef.current?.setPlainText("");
          closeCommandPopup();
          onOpenLoginModal({ mode: "login" });
        },
      });
      items.push({
        id: "builtin:logout",
        name: "logout",
        description: t("pi.cmdLogoutDesc"),
        badge: t("pi.cmdBuiltinBadge"),
        kind: "builtin",
        run: () => {
          editorRef.current?.setPlainText("");
          closeCommandPopup();
          onOpenLoginModal({ mode: "logout" });
        },
      });
    }
    items.push(
      {
        id: "builtin:model",
        name: "model",
        description: t("pi.cmdModelDesc"),
        badge: t("pi.cmdBuiltinBadge"),
        kind: "builtin",
        run: () => {
          editorRef.current?.setPlainText("");
          closeCommandPopup();
          onOpenModelsSettings();
        },
      },
      {
        id: "builtin:new",
        name: "new",
        description: t("pi.cmdNewDesc"),
        badge: t("pi.cmdBuiltinBadge"),
        kind: "builtin",
        run: async () => {
          editorRef.current?.setPlainText("");
          closeCommandPopup();
          await handleNewSession();
        },
      },
      {
        id: "builtin:history",
        name: "history",
        description: t("pi.cmdHistoryDesc"),
        badge: t("pi.cmdBuiltinBadge"),
        kind: "builtin",
        run: () => {
          editorRef.current?.setPlainText("");
          closeCommandPopup();
          setShowHistory(true);
        },
      },
      {
        id: "builtin:branch",
        name: "branch",
        description: t("pi.cmdBranchDesc"),
        badge: t("pi.cmdBuiltinBadge"),
        kind: "builtin",
        run: async () => {
          editorRef.current?.setPlainText("");
          closeCommandPopup();
          await handleBranch();
        },
      },
    );

    for (const cmd of commands) {
      items.push({
        id: `plugin:${cmd.pluginId}:${cmd.name}`,
        name: cmd.name,
        description: tx(cmd.description),
        badge: cmd.pluginId,
        kind: "plugin",
        run: () => {
          editorRef.current?.setPlainText(`/${cmd.name} `);
          closeCommandPopup();
        },
      });
    }

    for (const skill of skills) {
      items.push({
        id: `skill:${skill.id}`,
        name: `skill:${skill.id}`,
        description: skill.description || skill.name,
        badge: t("pi.cmdSkillBadge"),
        kind: "skill",
        run: () => {
          setSelectedSkillId(skill.id);
          editorRef.current?.setPlainText("");
          closeCommandPopup();
        },
      });
    }

    return items;
  }, [
    closeCommandPopup,
    commands,
    handleBranch,
    handleNewSession,
    onOpenLoginModal,
    onOpenModelsSettings,
    skills,
    t,
    tx,
  ]);

  const slashQuery =
    draftSnapshot.refIdsInOrder.length === 0
      ? parseSlashCommandQuery(draftSnapshot.text)
      : null;
  const commandPopupOpen =
    manualCommandsOpen || (slashQuery !== null && !slashDismissed);

  const filteredSlashCommands = useMemo(() => {
    const activeQuery =
      manualCommandsOpen && slashQuery === null ? null : slashQuery;
    return filterSlashCommands(allSlashCommands, activeQuery);
  }, [allSlashCommands, manualCommandsOpen, slashQuery]);

  useEffect(() => {
    if (selectedCmdIndex >= filteredSlashCommands.length) {
      setSelectedCmdIndex(0);
    }
  }, [filteredSlashCommands.length, selectedCmdIndex]);

  useEffect(() => {
    if (!commandPopupOpen) return;
    const itemEl = cmdItemRefs.current.get(selectedCmdIndex);
    itemEl?.scrollIntoView({ block: "nearest" });
  }, [commandPopupOpen, selectedCmdIndex]);

  useEffect(() => {
    if (!commandPopupOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!composerRef.current?.contains(e.target as Node)) {
        closeCommandPopup();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [commandPopupOpen, closeCommandPopup]);

  const sendMessage = async () => {
    const snap = editorRef.current?.getSnapshot() || draftSnapshot;
    const byId = new Map(pendingRefsRef.current.map((r) => [r.id, r]));
    const refsToSend = snap.refIdsInOrder
      .map((id) => byId.get(id))
      .filter((r): r is ChatContextRef => Boolean(r));
    const rawText = snap.text.trim();
    if ((!rawText && refsToSend.length === 0) || !session || streaming) return;

    // Built-in slash commands (only when message has no inline refs)
    if (refsToSend.length === 0) {
      if (rawText === "/login" || rawText.startsWith("/login ")) {
        const query = rawText.slice("/login".length).trim();
        editorRef.current?.clear();
        closeCommandPopup();
        setErrorBanner(null);
        onOpenLoginModal?.({
          mode: "login",
          query: query || undefined,
        });
        return;
      }
      if (rawText === "/logout" || rawText.startsWith("/logout ")) {
        editorRef.current?.clear();
        closeCommandPopup();
        setErrorBanner(null);
        onOpenLoginModal?.({ mode: "logout" });
        return;
      }
      if (rawText === "/model" || rawText.startsWith("/model ")) {
        editorRef.current?.clear();
        closeCommandPopup();
        setErrorBanner(null);
        onOpenModelsSettings();
        return;
      }
      if (rawText === "/new") {
        editorRef.current?.clear();
        closeCommandPopup();
        await handleNewSession();
        return;
      }
      if (rawText === "/history") {
        editorRef.current?.clear();
        closeCommandPopup();
        setShowHistory(true);
        return;
      }
      if (rawText === "/branch") {
        editorRef.current?.clear();
        closeCommandPopup();
        await handleBranch();
        return;
      }
      if (rawText.startsWith("/skill:")) {
        const rest = rawText.slice("/skill:".length).trim();
        const spaceIdx = rest.indexOf(" ");
        const skillId = spaceIdx === -1 ? rest : rest.slice(0, spaceIdx);
        const remainder = spaceIdx === -1 ? "" : rest.slice(spaceIdx + 1).trim();
        const matched = skills.find((s) => s.id === skillId);
        if (matched) {
          setSelectedSkillId(matched.id);
          editorRef.current?.setPlainText(remainder);
          closeCommandPopup();
          if (!remainder) return;
        }
      }

      // Plugin slash commands dispatched directly to plugin host
      if (rawText.startsWith("/") && !rawText.startsWith("/skill")) {
        const spaceIdx = rawText.indexOf(" ");
        const cmdName = (
          spaceIdx === -1 ? rawText : rawText.slice(0, spaceIdx)
        ).slice(1);
        const cmdArgs = spaceIdx === -1 ? "" : rawText.slice(spaceIdx + 1);
        if (commands.some((c) => c.name === cmdName)) {
          editorRef.current?.clear();
          closeCommandPopup();
          await runPluginSlashCommand(cmdName, cmdArgs);
          return;
        }
      }
    }

    editorRef.current?.clear();
    setPendingRefs([]);
    setExpandedRefKey(null);
    setManualCommandsOpen(false);
    setSlashDismissed(false);
    setErrorBanner(null);
    setStreaming(true);
    setStreamingText("");
    setActiveTools([]);

    const imagesPreview = refsToSend
      .map((r) => r.imageBase64)
      .filter((img): img is string => Boolean(img));

    // Optimistically show user message with hyperlink references
    const optimisticUser: RenderedChatMessage = {
      id: `tmp-${Date.now()}`,
      parentId: session.activeLeafId,
      role: "user",
      text: rawText,
      imagePreview: imagesPreview[0],
      images: imagesPreview.length > 0 ? imagesPreview : undefined,
      references: refsToSend.length > 0 ? refsToSend : undefined,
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
          message: rawText,
          mode,
          skillId: selectedSkillId || undefined,
          contextFiles: includeContext ? activeContextFiles : undefined,
          references: refsToSend.length > 0 ? refsToSend : undefined,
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
              prev.map((tItem) =>
                tItem.id === String(ev.toolCallId)
                  ? {
                      ...tItem,
                      done: true,
                      isError: Boolean(ev.isError),
                      durationMs:
                        typeof ev.durationMs === "number"
                          ? ev.durationMs
                          : undefined,
                      result:
                        typeof ev.result === "string"
                          ? ev.result
                          : JSON.stringify(ev.result, null, 2),
                    }
                  : tItem,
              ),
            );
            onWorkspaceMutated?.();
          } else if (ev.type === "done") {
            if (ev.session) {
              setSession(ev.session as SessionStateSnapshot);
            }
            setStreamingText("");
            setStreaming(false);
            void refreshSessionsList();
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

  // Stage queuedAsk inline at the caret inside composer without auto-sending
  useEffect(() => {
    if (!queuedAsk || queuedAsk.nonce === handledNonceRef.current) return;
    handledNonceRef.current = queuedAsk.nonce;

    const incomingRefs: ChatContextRef[] = [];
    if (queuedAsk.references && queuedAsk.references.length > 0) {
      incomingRefs.push(...queuedAsk.references);
    } else if (
      queuedAsk.regionLabel ||
      queuedAsk.regionImageBase64 ||
      queuedAsk.sourceSnippet
    ) {
      const isRegion = !queuedAsk.sourceSnippet;
      incomingRefs.push({
        id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: isRegion ? "region" : "latex",
        label: queuedAsk.regionLabel || t("pi.ref.boxRegion"),
        location: queuedAsk.regionLabel,
        text: queuedAsk.sourceSnippet,
        imageBase64: isRegion ? queuedAsk.regionImageBase64 : undefined,
      });
    }

    const activeIds = new Set(
      editorRef.current?.getSnapshot().refIdsInOrder || [],
    );
    const nextPending = pendingRefsRef.current.filter((r) => activeIds.has(r.id));
    const toInsert: ChatContextRef[] = [];

    for (const incoming of incomingRefs) {
      const sanitized: ChatContextRef =
        incoming.kind === "region"
          ? incoming
          : { ...incoming, imageBase64: undefined };
      const sig = getContextRefSignature(sanitized);
      const duplicate = nextPending.find(
        (existing) => getContextRefSignature(existing) === sig,
      );
      if (duplicate) {
        toInsert.push(duplicate);
      } else {
        const refItem: ChatContextRef = {
          ...sanitized,
          id:
            sanitized.id ||
            `ref-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        };
        nextPending.push(refItem);
        toInsert.push(refItem);
      }
    }

    if (toInsert.length > 0) {
      setPendingRefs(nextPending);
      for (const r of toInsert) {
        editorRef.current?.insertRefAtCaret(r);
      }
    }

    if (queuedAsk.prompt?.trim()) {
      editorRef.current?.appendPromptText(queuedAsk.prompt);
    } else if (toInsert.length === 0) {
      editorRef.current?.focusEnd();
    }

    setShowHistory(false);
    onQueuedAskConsumed?.();
  }, [queuedAsk, onQueuedAskConsumed, t]);

  const activeBranch =
    session?.branches.find((b) => b.active) || session?.branches[0];
  const currentSkill = skills.find((s) => s.id === selectedSkillId);

  const filteredSessions = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return sessionsList;
    return sessionsList.filter(
      (s) =>
        s.name.toLowerCase().includes(q) || s.preview.toLowerCase().includes(q),
    );
  }, [sessionsList, historySearch]);

  const fallbackRefLabels = useMemo(
    () => ({
      boxRegion: t("pi.ref.boxRegion"),
      selection: t("pi.ref.selection"),
      page: t("pi.ref.page"),
    }),
    [t],
  );

  const activePendingRefs = useMemo(() => {
    const idSet = new Set(draftSnapshot.refIdsInOrder);
    return pendingRefs.filter((r) => idSet.has(r.id));
  }, [draftSnapshot.refIdsInOrder, pendingRefs]);

  const formatComposerRefLabel = useCallback(
    (ref: ChatContextRef) => formatContextRefLinkText(ref, fallbackRefLabels),
    [fallbackRefLabels],
  );

  const renderInlineRefButton = (ref: ChatContextRef, msgId: string) => {
    const chipKey = `msg:${msgId}:${ref.id}`;
    const isExpanded = expandedRefKey === chipKey;
    const linkLabel = formatContextRefLinkText(ref, fallbackRefLabels);
    return (
      <button
        type="button"
        onClick={() =>
          setExpandedRefKey((cur) => (cur === chipKey ? null : chipKey))
        }
        title={ref.text || ref.label}
        className={`inline-flex items-center gap-1 align-baseline mx-0.5 px-1.5 py-[1px] rounded border text-[11.5px] font-medium underline decoration-[#2B4C7E]/45 hover:decoration-[#2B4C7E] underline-offset-2 max-w-[205px] leading-tight cursor-pointer transition-colors ${
          isExpanded
            ? "bg-[#E1EBF7] border-[#2B4C7E] text-[#1D3557]"
            : "bg-[#EEF3F9] hover:bg-[#E1EBF7] border-[#D4DFEE] text-[#2B4C7E]"
        }`}
      >
        {ref.imageBase64 ? (
          <img
            src={ref.imageBase64}
            alt=""
            className="h-3.5 w-auto max-w-[26px] rounded-[2px] border border-[#C6D5EA] object-cover shrink-0 bg-white"
          />
        ) : ref.kind === "latex" ? (
          <FileCode2 className="w-3 h-3 shrink-0 text-[#2B4C7E]" />
        ) : (
          <Link2 className="w-3 h-3 shrink-0 text-[#2B4C7E]" />
        )}
        <span className="truncate">{linkLabel}</span>
      </button>
    );
  };

  const renderExpandedRefCard = (
    expandedRef: ChatContextRef,
    cardKey: string,
    removable = false,
  ) => (
    <div className="rounded-md border border-[#D4DFEE] bg-[#FAF9F7] p-2 space-y-1.5 text-[11.5px]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-medium text-[#1A1A1A] truncate">
            {expandedRef.label}
          </span>
          {expandedRef.location &&
            expandedRef.location !== expandedRef.label && (
              <span className="font-mono-code text-[10px] text-[#6B6862] shrink-0">
                {expandedRef.location}
              </span>
            )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {onNavigateReference &&
            (expandedRef.page !== undefined ||
              expandedRef.file ||
              expandedRef.annotationId) && (
              <button
                type="button"
                onClick={() => onNavigateReference(expandedRef)}
                title={t("pi.ref.jumpToSource")}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white border border-[#D4DFEE] text-[10px] font-medium text-[#2B4C7E] hover:bg-[#EEF3F9] cursor-pointer"
              >
                <ExternalLink className="w-2.5 h-2.5" />
                <span>{t("pi.ref.jumpToSource")}</span>
              </button>
            )}
          {removable && (
            <button
              type="button"
              onClick={() => {
                editorRef.current?.removeRef(expandedRef.id);
                setPendingRefs((prev) =>
                  prev.filter((item) => item.id !== expandedRef.id),
                );
                if (expandedRefKey === cardKey) {
                  setExpandedRefKey(null);
                }
              }}
              title={t("pi.ref.remove")}
              className="px-1.5 py-0.5 rounded bg-white border border-[#E7E5E0] text-[10px] text-[#B42318] hover:bg-[#FDECEC] cursor-pointer"
            >
              {t("pi.ref.remove")}
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpandedRefKey(null)}
            className="p-0.5 rounded text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>

      {expandedRef.imageBase64 && (
        <div className="rounded border border-[#E7E5E0] bg-white p-1 flex items-center justify-center">
          <img
            src={expandedRef.imageBase64}
            alt={expandedRef.label || t("pi.regionAlt")}
            className="max-h-44 max-w-full rounded object-contain"
          />
        </div>
      )}

      {expandedRef.text && (
        <pre
          className={`rounded border border-[#E7E5E0] bg-white px-2 py-1.5 max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-[11px] text-[#1A1A1A] leading-relaxed ${
            expandedRef.kind === "latex" || expandedRef.kind === "diagnostics"
              ? "font-mono-code"
              : "font-sans"
          }`}
        >
          {expandedRef.text}
        </pre>
      )}

      {expandedRef.note && (
        <div className="px-2 py-1 rounded border-l-2 border-[#2B4C7E] bg-white text-[11px] text-[#6B6862]">
          <span className="font-medium text-[#1A1A1A] mr-1">
            {t("pi.ref.noteLabel")}:
          </span>
          <span>{expandedRef.note}</span>
        </div>
      )}
    </div>
  );

  return (
    <aside className="h-full w-full flex flex-col bg-white border-l border-[#E7E5E0] min-w-0">
      {/* Slim Tree-Branch Header matching Stitch Read Studio */}
      <div className="px-3 py-2 border-b border-[#E7E5E0] flex items-center justify-between gap-2 shrink-0 bg-[#FDFCFB]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F3F1EC] border border-[#E7E5E0] text-[11px] font-mono-code text-[#1A1A1A] max-w-[130px] truncate">
            <GitBranch className="w-3 h-3 text-[#2B4C7E] shrink-0" />
            <select
              value={activeBranch?.leafId || ""}
              onChange={async (e) => {
                if (!session) return;
                const res = await api.switchSessionBranch(
                  session.id,
                  e.target.value,
                );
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
            className="px-2 py-0.5 rounded bg-[#EEF3F9] border border-[#D4DFEE] text-[11px] font-medium text-[#2B4C7E] outline-none cursor-pointer max-w-[105px] truncate"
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
            onClick={() => setShowHistory((v) => !v)}
            title={t("pi.historyTitle")}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-medium cursor-pointer ${
              showHistory
                ? "bg-[#EEF3F9] border-[#2B4C7E] text-[#2B4C7E]"
                : "border-[#E7E5E0] hover:bg-[#F3F1EC] text-[#6B6862] hover:text-[#1A1A1A]"
            }`}
          >
            <History className="w-3 h-3" />
            <span>{t("pi.history")}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleBranch()}
            title={t("pi.branchTitle")}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#E7E5E0] hover:bg-[#F3F1EC] text-[11px] font-medium text-[#1A1A1A] cursor-pointer"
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

      {/* History Drawer OR Conversation Stream */}
      {showHistory ? (
        <div className="flex-1 min-h-0 flex flex-col bg-[#FAF9F7]">
          <div className="px-3 py-2 border-b border-[#E7E5E0] bg-white flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <History className="w-3.5 h-3.5 text-[#2B4C7E] shrink-0" />
              <span className="text-[12px] font-semibold text-[#1A1A1A] truncate">
                {t("pi.history")}
              </span>
              <span className="px-1.5 py-0.2 rounded-full bg-[#EEF3F9] text-[#2B4C7E] font-mono-code text-[10px]">
                {sessionsList.length}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => void handleNewSession()}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EEF3F9] text-[#2B4C7E] hover:bg-[#DCE7F5] text-[11px] font-medium cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>{t("pi.newSession")}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowHistory(false)}
                className="p-1 rounded text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#F3F1EC] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="px-2.5 py-2 border-b border-[#E7E5E0] bg-white shrink-0">
            <div className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-[#E7E5E0] bg-[#FAF9F7] focus-within:border-[#2B4C7E] focus-within:bg-white">
              <Search className="w-3.5 h-3.5 text-[#8A867E] shrink-0" />
              <input
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder={t("pi.historySearchPlaceholder")}
                className="w-full text-[11.5px] bg-transparent border-0 outline-none text-[#1A1A1A] placeholder:text-[#9A968E]"
              />
              {historySearch && (
                <button
                  type="button"
                  onClick={() => setHistorySearch("")}
                  className="text-[#8A867E] hover:text-[#1A1A1A] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
            {historyLoading && sessionsList.length === 0 ? (
              <div className="py-8 text-center text-[11.5px] text-[#6B6862]">
                …
              </div>
            ) : filteredSessions.length === 0 ? (
              <div className="px-3 py-8 text-center text-[11.5px] text-[#6B6862] rounded-lg border border-dashed border-[#D6D3CC] bg-white">
                {sessionsList.length === 0
                  ? t("pi.historyEmpty")
                  : t("pi.historyNoMatch")}
              </div>
            ) : (
              filteredSessions.map((item) => {
                const isActive = item.id === session?.id;
                const isRenaming = renamingSessionId === item.id;
                return (
                  <div
                    key={item.id}
                    className={`group rounded-lg border bg-white p-2.5 transition-colors ${
                      isActive
                        ? "border-[#2B4C7E] ring-1 ring-[#2B4C7E]/20 bg-[#EEF3F9]/20"
                        : "border-[#E7E5E0] hover:border-[#D6D3CC]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      {isRenaming ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleCommitRename(item.id);
                          }}
                          className="flex-1 flex items-center gap-1 min-w-0"
                        >
                          <input
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                e.preventDefault();
                                setRenamingSessionId(null);
                              }
                            }}
                            placeholder={t("pi.historyRenamePlaceholder")}
                            className="flex-1 min-w-0 px-1.5 py-0.5 rounded border border-[#2B4C7E] bg-white text-[12px] text-[#1A1A1A] outline-none"
                          />
                          <button
                            type="submit"
                            className="p-1 rounded bg-[#2B4C7E] text-white cursor-pointer shrink-0"
                          >
                            <Check className="w-3 h-3" />
                          </button>
                        </form>
                      ) : (
                        <button
                          type="button"
                          disabled={streaming}
                          onClick={() => void handleSelectSession(item.id)}
                          className="flex-1 min-w-0 text-left cursor-pointer disabled:opacity-60"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <MessageSquare className="w-3 h-3 text-[#2B4C7E] shrink-0" />
                            <span className="text-[12px] font-medium text-[#1A1A1A] truncate">
                              {item.name}
                            </span>
                            {isActive && (
                              <span className="px-1.5 py-0.2 rounded-full bg-[#EEF3F9] text-[#2B4C7E] text-[9.5px] font-medium shrink-0">
                                {t("pi.historyActive")}
                              </span>
                            )}
                          </div>
                          {item.preview && (
                            <p className="mt-1 text-[11px] text-[#6B6862] line-clamp-2 leading-snug">
                              {item.preview}
                            </p>
                          )}
                          <div className="mt-1.5 flex items-center gap-2 text-[10px] text-[#8A867E] font-mono-code">
                            <span>
                              {formatRelativeSessionTime(item.modified, locale)}
                            </span>
                            <span>·</span>
                            <span>
                              {t("pi.historyMessagesCount", {
                                count: item.messageCount,
                              })}
                            </span>
                          </div>
                        </button>
                      )}

                      {!isRenaming && item.id !== "draft-session" && (
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                          <button
                            type="button"
                            title={t("pi.historyRename")}
                            onClick={(e) => {
                              e.stopPropagation();
                              setRenamingSessionId(item.id);
                              setRenameDraft(item.name);
                            }}
                            className="p-1 rounded text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#F3F1EC] cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={streaming}
                            title={t("pi.historyDelete")}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteSession(item.id);
                            }}
                            className="p-1 rounded text-[#6B6862] hover:text-[#B42318] hover:bg-[#FDECEC] cursor-pointer disabled:opacity-40"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        /* Editorial Conversation Stream */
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
              const msgRefs = msg.references || [];
              const { parts, unreferencedRefs } = parseInlineMessageParts(
                msg.text,
                msgRefs,
              );
              const legacyImages =
                msgRefs.length === 0
                  ? msg.images && msg.images.length > 0
                    ? msg.images
                    : msg.imagePreview
                      ? [msg.imagePreview]
                      : []
                  : [];
              const expandedRef = expandedRefKey?.startsWith(`msg:${msg.id}:`)
                ? msgRefs.find(
                    (r) => `msg:${msg.id}:${r.id}` === expandedRefKey,
                  )
                : undefined;

              return (
                <div
                  key={msg.id}
                  className="space-y-1.5 pb-2 border-b border-[#F0EEE9]"
                >
                  <div className="text-[11px] font-medium text-[#6B6862]">
                    {t("pi.role.you")}
                  </div>

                  {unreferencedRefs.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      {unreferencedRefs.map((ref) => (
                        <span key={ref.id} className="inline">
                          {renderInlineRefButton(ref, msg.id)}
                        </span>
                      ))}
                    </div>
                  )}

                  {legacyImages.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {legacyImages.map((imgSrc, imgIdx) => (
                        <div
                          key={`${msg.id}-img-${imgIdx}`}
                          className="rounded border border-[#E7E5E0] bg-[#F9F8F6] p-1.5 inline-block max-w-full"
                        >
                          <img
                            src={imgSrc}
                            alt={t("pi.regionAlt")}
                            className="max-h-28 rounded object-contain"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {parts.length > 0 && (
                    <div className="text-[13px] text-[#1A1A1A] leading-relaxed whitespace-pre-wrap break-words">
                      {parts.map((part, pIdx) => {
                        if (part.type === "text") {
                          return <span key={`t-${pIdx}`}>{part.text}</span>;
                        }
                        if (part.ref) {
                          return (
                            <span key={`r-${pIdx}-${part.refId}`} className="inline">
                              {renderInlineRefButton(part.ref, msg.id)}
                            </span>
                          );
                        }
                        return null;
                      })}
                    </div>
                  )}

                  {expandedRef && expandedRefKey && (
                    <div className="pt-0.5">
                      {renderExpandedRefCard(expandedRef, expandedRefKey, false)}
                    </div>
                  )}
                </div>
              );
            }

            const { citeCmd, latexSnippet } = extractCitationOrSnippet(msg.text);
            return (
              <div
                key={msg.id}
                className="space-y-2 pb-3 border-b border-[#E7E5E0]"
              >
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#2B4C7E]">
                  <span className="font-serif-paper text-[13px] leading-none">
                    π
                  </span>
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
                      onClick={() =>
                        void onInsertIntoFile(activeTexFile, latexSnippet)
                      }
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
                <span className="font-serif-paper text-[13px] leading-none">
                  π
                </span>
                <span>{t("pi.thinking")}</span>
              </div>
              {activeTools.map((tc) => (
                <div
                  key={tc.id}
                  className="rounded border border-[#E7E5E0] bg-[#FAF9F7] px-2.5 py-1.5 flex items-center gap-1.5 text-[11px] text-[#6B6862]"
                >
                  <Terminal className="w-3 h-3 text-[#2B4C7E]" />
                  <span className="font-mono-code text-[#1A1A1A]">
                    {tc.name}
                  </span>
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
      )}

      {/* Minimalist Bottom Composer matching Stitch Read Studio */}
      <div
        ref={composerRef}
        className="relative p-2.5 border-t border-[#E7E5E0] bg-white shrink-0"
      >
        {commandPopupOpen && (
          <div className="absolute bottom-full left-2.5 right-2.5 mb-1.5 z-30 rounded-lg border border-[#D6D3CC] bg-white shadow-[0_8px_24px_rgba(26,26,26,0.12)] overflow-hidden">
            <div className="max-h-52 overflow-y-auto p-1 space-y-0.5">
              {filteredSlashCommands.length === 0 ? (
                <div className="px-2.5 py-2 text-[11px] text-[#8A867E]">
                  {t("pi.cmdNoMatches")}
                </div>
              ) : (
                filteredSlashCommands.map((cmd, idx) => {
                  const selected = idx === selectedCmdIndex;
                  return (
                    <button
                      key={cmd.id}
                      ref={(el) => {
                        if (el) cmdItemRefs.current.set(idx, el);
                        else cmdItemRefs.current.delete(idx);
                      }}
                      type="button"
                      onMouseEnter={() => setSelectedCmdIndex(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        void cmd.run();
                      }}
                      className={`w-full px-2 py-1.5 rounded text-left flex items-center justify-between gap-2 text-[11px] cursor-pointer ${
                        selected ? "bg-[#EEF3F9]" : "hover:bg-[#FAF9F7]"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono-code font-medium text-[#2B4C7E] shrink-0">
                          /{cmd.name}
                        </span>
                        <span className="text-[#6B6862] truncate">
                          {cmd.description}
                        </span>
                      </div>
                      {cmd.badge && (
                        <span className="px-1.5 py-0.2 rounded bg-[#F3F1EC] border border-[#E7E5E0] text-[9.5px] font-mono-code text-[#6B6862] shrink-0">
                          {cmd.badge}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
            <div className="px-2.5 py-1 border-t border-[#F0EEE9] bg-[#FAF9F7] text-[10px] text-[#8A867E] flex items-center justify-between">
              <span>{t("pi.cmdNavHint")}</span>
            </div>
          </div>
        )}

        {expandedRefKey?.startsWith("composer:") &&
          (() => {
            const targetId = expandedRefKey.slice("composer:".length);
            if (!draftSnapshot.refIdsInOrder.includes(targetId)) return null;
            const found = pendingRefs.find((r) => r.id === targetId);
            if (!found) return null;
            return (
              <div className="mb-2">
                {renderExpandedRefCard(found, expandedRefKey, true)}
              </div>
            );
          })()}

        <div className="rounded-lg border border-[#D6D3CC] bg-[#FDFCFB] px-2.5 py-2 focus-within:border-[#2B4C7E] transition-colors">
          <InlineRefComposer
            ref={editorRef}
            disabled={streaming}
            placeholder={
              mode === "read"
                ? t("pi.placeholder.read")
                : t("pi.placeholder.write")
            }
            formatRefLabel={formatComposerRefLabel}
            onChange={(nextSnap) => {
              setDraftSnapshot(nextSnap);
              const q =
                nextSnap.refIdsInOrder.length === 0
                  ? parseSlashCommandQuery(nextSnap.text)
                  : null;
              if (q !== null) {
                setSlashDismissed(false);
                setSelectedCmdIndex(0);
              }
            }}
            onKeyDown={(e) => {
              if (!commandPopupOpen) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                if (filteredSlashCommands.length > 0) {
                  setSelectedCmdIndex(
                    (i) => (i + 1) % filteredSlashCommands.length,
                  );
                }
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                if (filteredSlashCommands.length > 0) {
                  setSelectedCmdIndex(
                    (i) =>
                      (i - 1 + filteredSlashCommands.length) %
                      filteredSlashCommands.length,
                  );
                }
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                closeCommandPopup();
                return;
              }
              if (
                (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) &&
                filteredSlashCommands.length > 0
              ) {
                e.preventDefault();
                const chosen = filteredSlashCommands[selectedCmdIndex];
                if (chosen) {
                  void chosen.run();
                }
              }
            }}
            onSubmit={() => void sendMessage()}
            onClickRef={(refId) => {
              const chipKey = `composer:${refId}`;
              setExpandedRefKey((cur) => (cur === chipKey ? null : chipKey));
            }}
            onRemoveRef={(refId) => {
              setPendingRefs((prev) =>
                prev.filter((item) => item.id !== refId),
              );
              if (expandedRefKey === `composer:${refId}`) {
                setExpandedRefKey(null);
              }
            }}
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
                onClick={() => {
                  if (commandPopupOpen) {
                    closeCommandPopup();
                  } else {
                    setManualCommandsOpen(true);
                    setSlashDismissed(false);
                    setSelectedCmdIndex(0);
                  }
                }}
                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] font-mono-code cursor-pointer ${
                  commandPopupOpen
                    ? "bg-[#EEF3F9] text-[#2B4C7E]"
                    : "text-[#6B6862] hover:text-[#1A1A1A] hover:bg-[#F3F1EC]"
                }`}
                title={t("pi.commandsTitle")}
              >
                <Slash className="w-3 h-3" />
                {t("pi.cmdButton")}
              </button>
              {draftSnapshot.refIdsInOrder.length > 0 && (
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#EEF3F9] text-[10.5px] font-mono-code text-[#2B4C7E] shrink-0">
                  {activePendingRefs.some((r) => r.imageBase64) && (
                    <ImageIcon className="w-2.5 h-2.5" />
                  )}
                  <span>
                    {t("pi.ref.countBadge", {
                      count: draftSnapshot.refIdsInOrder.length,
                    })}
                  </span>
                </span>
              )}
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
                  disabled={
                    !draftSnapshot.text.trim() &&
                    draftSnapshot.refIdsInOrder.length === 0
                  }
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
