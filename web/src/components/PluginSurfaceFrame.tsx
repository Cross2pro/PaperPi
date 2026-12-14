import { useCallback, useEffect, useRef } from "react";
import { useI18n } from "../i18n/I18nContext";
import { useTheme } from "../theme/ThemeContext";
import { useZoomManager, useZoomTakeover } from "../zoom/ZoomContext";
import { isValidZoomIntent } from "../zoom/zoomManager";
import type {
  BlockHandoffPayload,
  ReplaceTexRequest,
  SemanticElementKind,
  SemanticFingerprint,
  ThemeContribution,
  WorkspaceBlockContribution,
  ZoomIntent,
} from "../types";

interface PluginSurfaceFrameProps {
  block: WorkspaceBlockContribution;
  pendingHandoff?: BlockHandoffPayload | null;
  onNavigateMode: (opts: { mode: string; paperId?: string; file?: string }) => void;
  onInsertTex: (opts: {
    file: string;
    snippet: string;
    navigateToWrite?: boolean;
  }) => Promise<void>;
  onReplaceTex?: (req: ReplaceTexRequest) => Promise<void>;
  onRefreshWorkspace: () => Promise<void>;
  onOpenModelsSettings: () => void;
}

export function PluginSurfaceFrame({
  block,
  pendingHandoff = null,
  onNavigateMode,
  onInsertTex,
  onReplaceTex,
  onRefreshWorkspace,
  onOpenModelsSettings,
}: PluginSurfaceFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const { locale, activePack, tx } = useI18n();
  const { effectiveTheme, setPreviewTheme } = useTheme();
  const zoomManager = useZoomManager();

  useZoomTakeover({
    id: `surface:${block.id}`,
    target: "surface",
    priority: 85,
    modes: [`block:${block.id}`],
    container: () => iframeRef.current,
    acceptKeyboard: true,
    canHandle: (intent) => intent.source !== "iframe",
    onZoom: (intent: ZoomIntent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win) return false;
      win.postMessage(
        {
          type: "paperpi:zoom-command",
          intent,
        },
        window.location.origin,
      );
      return true;
    },
  });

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

  const sendHandoff = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !pendingHandoff || pendingHandoff.targetBlockId !== block.id) {
      return;
    }
    win.postMessage(
      {
        type: "paperpi:handoff",
        payload: pendingHandoff,
      },
      window.location.origin,
    );
  }, [pendingHandoff, block.id]);

  useEffect(() => {
    sendLocale();
  }, [sendLocale, block.viewRoute]);

  useEffect(() => {
    sendTheme();
  }, [sendTheme, block.viewRoute]);

  useEffect(() => {
    sendHandoff();
  }, [sendHandoff, block.viewRoute]);

  useEffect(() => {
    return () => {
      setPreviewTheme(null);
    };
  }, [setPreviewTheme, block.id]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const win = iframeRef.current?.contentWindow;
      if (!win || e.source !== win) return;
      const data = e.data as {
        type?: string;
        mode?: string;
        paperId?: string;
        file?: string;
        snippet?: string;
        startLine?: number;
        endLine?: number;
        expectedSnippet?: string;
        newSnippet?: string;
        elementKind?: SemanticElementKind;
        fingerprint?: SemanticFingerprint;
        navigateToWrite?: boolean;
        theme?: ThemeContribution | null;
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
      } else if (data.type === "paperpi:handoff-ready") {
        sendHandoff();
      } else if (data.type === "paperpi:theme-preview") {
        setPreviewTheme(data.theme ?? null);
      } else if (data.type === "paperpi:theme-preview-clear") {
        setPreviewTheme(null);
      } else if (data.type === "paperpi:navigate" && data.mode) {
        onNavigateMode({
          mode: data.mode,
          paperId: data.paperId,
          file: data.file,
        });
      } else if (
        data.type === "paperpi:insert-tex" &&
        data.file &&
        typeof data.snippet === "string"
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
        typeof data.newSnippet === "string"
      ) {
        void onReplaceTex?.({
          file: data.file,
          startLine: data.startLine,
          endLine: data.endLine,
          expectedSnippet: data.expectedSnippet,
          newSnippet: data.newSnippet,
          elementKind: data.elementKind,
          fingerprint: data.fingerprint,
          navigateToWrite: data.navigateToWrite,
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
    onNavigateMode,
    onInsertTex,
    onReplaceTex,
    onRefreshWorkspace,
    onOpenModelsSettings,
    sendHandoff,
    sendLocale,
    sendTheme,
    setPreviewTheme,
    zoomManager,
  ]);

  return (
    <div className="flex-1 min-h-0 w-full bg-[#F9F8F6] overflow-hidden">
      <iframe
        ref={iframeRef}
        key={`${block.pluginId}:${block.id}`}
        src={block.viewRoute}
        title={tx(block.label)}
        onLoad={() => {
          sendLocale();
          sendTheme();
          sendHandoff();
        }}
        className="w-full h-full border-0 bg-[#F9F8F6]"
      />
    </div>
  );
}
