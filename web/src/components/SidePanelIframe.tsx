import { useCallback, useEffect, useRef } from "react";
import { useI18n } from "../i18n/I18nContext";
import { useTheme } from "../theme/ThemeContext";
import { useZoomManager } from "../zoom/ZoomContext";
import { isValidZoomIntent } from "../zoom/zoomManager";
import type {
  BlockHandoffPayload,
  ReaderSidePanelContribution,
  ReplaceTexRequest,
  SemanticElementKind,
  SemanticFingerprint,
} from "../types";

export interface SidePanelPaperContext {
  id: string;
  title: string;
  authors: string;
  year: string;
  bibtexKey?: string;
  filename?: string;
}

interface SidePanelIframeProps {
  panel: ReaderSidePanelContribution & { pluginId: string };
  paper?: SidePanelPaperContext | null;
  pendingSelection?: {
    panelId: string;
    nonce: number;
    payload: Record<string, unknown>;
  } | null;
  pendingHandoff?: {
    panelId: string;
    payload: BlockHandoffPayload;
  } | null;
  onJumpPage?: (page: number, paperId?: string) => void;
  onInsertTex?: (opts: {
    file: string;
    snippet: string;
    navigateToWrite?: boolean;
  }) => Promise<void>;
  onReplaceTex?: (req: ReplaceTexRequest) => Promise<void>;
  onNavigateMode?: (opts: {
    mode: string;
    paperId?: string;
    file?: string;
  }) => void;
  onRefreshWorkspace: () => Promise<void>;
  onOpenModelsSettings: () => void;
}

export function SidePanelIframe({
  panel,
  paper = null,
  pendingSelection = null,
  pendingHandoff = null,
  onJumpPage,
  onInsertTex,
  onReplaceTex,
  onNavigateMode,
  onRefreshWorkspace,
  onOpenModelsSettings,
}: SidePanelIframeProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const { locale, activePack, tx } = useI18n();
  const { effectiveTheme } = useTheme();
  const zoomManager = useZoomManager();
  const lastSelectionNonce = useRef<number>(0);
  const lastHandoffNonce = useRef<number>(0);
  const panelReadyRef = useRef<boolean>(false);

  const sendLocale = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: "paperpi:locale",
        locale,
        messages: activePack?.messages || {},
        textOverrides: activePack?.textOverrides || {},
        patternOverrides: activePack?.patternOverrides || [],
      },
      window.location.origin,
    );
  }, [locale, activePack]);

  const sendTheme = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: "paperpi:theme",
        theme: effectiveTheme,
      },
      window.location.origin,
    );
  }, [effectiveTheme]);

  const sendReaderContext = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: "paperpi:reader-context",
        paper,
      },
      window.location.origin,
    );
  }, [paper]);

  useEffect(() => {
    panelReadyRef.current = false;
  }, [panel.viewRoute]);

  const sendPendingSelection = useCallback(() => {
    if (
      !panelReadyRef.current ||
      !pendingSelection ||
      pendingSelection.panelId !== panel.id ||
      pendingSelection.nonce === lastSelectionNonce.current
    ) {
      return;
    }
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    lastSelectionNonce.current = pendingSelection.nonce;
    win.postMessage(
      {
        type: "paperpi:reader-selection",
        selection: pendingSelection.payload,
      },
      window.location.origin,
    );
  }, [pendingSelection, panel.id]);

  const sendPendingHandoff = useCallback(() => {
    if (
      !panelReadyRef.current ||
      !pendingHandoff ||
      pendingHandoff.panelId !== panel.id ||
      pendingHandoff.payload.nonce === lastHandoffNonce.current
    ) {
      return;
    }
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    lastHandoffNonce.current = pendingHandoff.payload.nonce;
    win.postMessage(
      {
        type: "paperpi:handoff",
        payload: pendingHandoff.payload,
      },
      window.location.origin,
    );
  }, [pendingHandoff, panel.id]);

  useEffect(() => {
    sendLocale();
  }, [sendLocale, panel.viewRoute]);

  useEffect(() => {
    sendTheme();
  }, [sendTheme, panel.viewRoute]);

  useEffect(() => {
    sendReaderContext();
  }, [sendReaderContext, panel.viewRoute]);

  useEffect(() => {
    sendPendingSelection();
  }, [sendPendingSelection]);

  useEffect(() => {
    sendPendingHandoff();
  }, [sendPendingHandoff]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const win = iframeRef.current?.contentWindow;
      if (!win || e.source !== win) return;
      const data = e.data as {
        type?: string;
        page?: number;
        paperId?: string;
        mode?: string;
        file?: string;
        snippet?: string;
        startLine?: number;
        endLine?: number;
        expectedSnippet?: string;
        newSnippet?: string;
        elementKind?: SemanticElementKind;
        fingerprint?: SemanticFingerprint;
        navigateToWrite?: boolean;
        intent?: unknown;
      } | null;
      if (!data?.type) return;

      if (data.type === "paperpi:zoom-intent" && isValidZoomIntent(data.intent)) {
        zoomManager?.dispatch(
          { ...data.intent, source: "iframe" },
          { originIframe: iframeRef.current },
        );
      } else if (data.type === "paperpi:locale-ready") {
        sendLocale();
      } else if (data.type === "paperpi:theme-ready") {
        sendTheme();
      } else if (data.type === "paperpi:reader-context-ready") {
        panelReadyRef.current = true;
        sendReaderContext();
        sendPendingSelection();
      } else if (data.type === "paperpi:handoff-ready") {
        panelReadyRef.current = true;
        sendPendingHandoff();
      } else if (
        data.type === "paperpi:jump-page" &&
        typeof data.page === "number" &&
        onJumpPage
      ) {
        onJumpPage(data.page, data.paperId);
      } else if (
        data.type === "paperpi:insert-tex" &&
        data.file &&
        typeof data.snippet === "string" &&
        onInsertTex
      ) {
        void onInsertTex({
          file: data.file,
          snippet: data.snippet,
          navigateToWrite: data.navigateToWrite,
        });
      } else if (
        data.type === "paperpi:replace-tex" &&
        data.file &&
        typeof data.startLine === "number" &&
        typeof data.endLine === "number" &&
        typeof data.newSnippet === "string" &&
        onReplaceTex
      ) {
        void onReplaceTex({
          file: data.file,
          startLine: data.startLine,
          endLine: data.endLine,
          expectedSnippet: data.expectedSnippet,
          newSnippet: data.newSnippet,
          elementKind: data.elementKind,
          fingerprint: data.fingerprint,
          navigateToWrite: data.navigateToWrite,
        });
      } else if (data.type === "paperpi:navigate" && data.mode && onNavigateMode) {
        onNavigateMode({
          mode: data.mode,
          paperId: data.paperId,
          file: data.file,
        });
      } else if (data.type === "paperpi:refresh") {
        void onRefreshWorkspace();
      } else if (data.type === "paperpi:open-models") {
        onOpenModelsSettings();
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [
    sendLocale,
    sendTheme,
    sendReaderContext,
    sendPendingSelection,
    sendPendingHandoff,
    onJumpPage,
    onInsertTex,
    onReplaceTex,
    onNavigateMode,
    onRefreshWorkspace,
    onOpenModelsSettings,
    zoomManager,
  ]);

  return (
    <iframe
      ref={iframeRef}
      key={`${panel.pluginId}:${panel.id}`}
      src={panel.viewRoute}
      title={tx(panel.label)}
      onLoad={() => {
        sendLocale();
        sendTheme();
        sendReaderContext();
      }}
      className="w-full h-full border-0 bg-[#F9F8F6]"
    />
  );
}
