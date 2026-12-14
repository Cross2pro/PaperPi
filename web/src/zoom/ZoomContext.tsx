import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import type { SlotContribution, ZoomIntent } from "../types";
import { ZoomManager, type ZoomTakeoverHandler } from "./zoomManager";

const ZoomContext = createContext<ZoomManager | null>(null);

export function ZoomProvider({
  activeMode,
  zoomSlotContributions,
  children,
}: {
  activeMode: string;
  zoomSlotContributions?: SlotContribution[];
  children: ReactNode;
}) {
  const manager = useMemo(() => new ZoomManager(), []);

  useEffect(() => {
    manager.setActiveMode(activeMode);
  }, [manager, activeMode]);

  useEffect(() => {
    manager.setSlotContributions(zoomSlotContributions);
  }, [manager, zoomSlotContributions]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    return manager.attachToWindow(window);
  }, [manager]);

  return (
    <ZoomContext.Provider value={manager}>{children}</ZoomContext.Provider>
  );
}

export function useZoomManager(): ZoomManager | null {
  return useContext(ZoomContext);
}

export interface UseZoomTakeoverOptions {
  id: string;
  target?: string;
  priority?: number;
  modes?: string[] | "*";
  container?: HTMLElement | null | (() => HTMLElement | null);
  acceptKeyboard?: boolean;
  fallbackInMode?: boolean;
  enabled?: boolean;
  canHandle?: (intent: ZoomIntent) => boolean;
  onZoom: (intent: ZoomIntent) => boolean | void;
}

/**
 * Registers a zoom takeover handler with the host ZoomManager.
 * Callback refs are kept fresh without tearing down the registration on every render.
 */
export function useZoomTakeover(opts: UseZoomTakeoverOptions): void {
  const manager = useZoomManager();
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const { id, target, priority, acceptKeyboard, fallbackInMode, enabled = true } =
    opts;
  const modesKey = Array.isArray(opts.modes)
    ? opts.modes.join("|")
    : (opts.modes ?? "*");

  useEffect(() => {
    if (!manager || !enabled) return;

    const handler: ZoomTakeoverHandler = {
      id,
      target,
      priority,
      modes: optsRef.current.modes,
      container: () => {
        const c = optsRef.current.container;
        return typeof c === "function" ? c() : (c ?? null);
      },
      acceptKeyboard,
      fallbackInMode,
      canHandle: (intent) =>
        optsRef.current.canHandle ? optsRef.current.canHandle(intent) : true,
      onZoom: (intent) => optsRef.current.onZoom(intent),
    };

    return manager.registerHandler(handler);
  }, [manager, id, target, priority, modesKey, acceptKeyboard, fallbackInMode, enabled]);
}
