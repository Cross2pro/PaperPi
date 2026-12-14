export type ZoomIntentKind = "zoom-in" | "zoom-out" | "zoom-reset" | "zoom-scale";

export type ZoomIntentSource =
  | "wheel"
  | "keyboard"
  | "pinch-touch"
  | "gesture"
  | "iframe"
  | "programmatic";

export interface ZoomIntent {
  kind: ZoomIntentKind;
  source: ZoomIntentSource;
  scaleFactor?: number;
  clientX?: number;
  clientY?: number;
  mode?: string;
}

export interface ZoomTakeoverContribution {
  id: string;
  label?: string;
  modes?: string[] | "*";
  selector?: string;
  action: "pdf" | "surface" | "css-scale" | "event" | "block";
  eventName?: string;
  minScale?: number;
  maxScale?: number;
  step?: number;
  acceptKeyboard?: boolean;
  enabled?: boolean;
}

export interface ZoomSlotContributionLike {
  id: string;
  slotId: string;
  pluginId: string;
  priority: number;
  data: Record<string, unknown>;
}

export interface ZoomTakeoverHandler {
  id: string;
  /** Semantic target tag (e.g. "pdf", "image", "surface") addressable by declarative slot rules. */
  target?: string;
  /** Higher priority wins when handlers are in the same specificity tier. Default 0. */
  priority?: number;
  /** Optional workspace mode filter ("*" or omitted = all modes). */
  modes?: string[] | "*";
  /** Optional DOM container element (or lazy getter) for pointer/touch/focus scoping. */
  container?: HTMLElement | null | (() => HTMLElement | null);
  /** Whether this handler accepts keyboard zoom (Cmd/Ctrl +/-/0) when no narrower container owns focus/hover. */
  acceptKeyboard?: boolean;
  /** Whether this handler also catches pointer/pinch zoom anywhere in the active mode when no specific container matched. */
  fallbackInMode?: boolean;
  /** Optional dynamic guard; return false to skip this handler. */
  canHandle?: (intent: ZoomIntent) => boolean;
  /** Handle the zoom intent. Return false to let lower-priority handlers try; true or void consumes it. */
  onZoom: (intent: ZoomIntent) => boolean | void;
}

export interface ZoomDispatchMeta {
  target?: EventTarget | null;
  activeElement?: Element | null;
  pointerX?: number;
  pointerY?: number;
  originIframe?: HTMLIFrameElement | null;
}

export interface RegisteredZoomHandlerInfo {
  id: string;
  priority: number;
  target?: string;
  source: "handler" | "slot";
}

export interface PaperPiZoomGlobalAPI {
  registerHandler: (handler: ZoomTakeoverHandler) => () => void;
  dispatch: (intent: ZoomIntent, meta?: ZoomDispatchMeta) => boolean;
  listHandlers: () => RegisteredZoomHandlerInfo[];
  isPageZoomDisabled: () => boolean;
}

export interface ZoomNextOptions {
  min?: number;
  max?: number;
  step?: number;
  resetZoom?: number;
}

interface InternalHandlerEntry {
  handler: ZoomTakeoverHandler;
  source: "handler" | "slot";
  order: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundZoom(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Normalizes a wheel event with Ctrl/Meta held (trackpad pinch or Ctrl+MouseWheel)
 * into a ZoomIntent. Returns null if the wheel event is ordinary scrolling.
 */
export function normalizeWheelZoom(e: {
  deltaY: number;
  deltaMode?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  clientX?: number;
  clientY?: number;
}): ZoomIntent | null {
  if (!e.ctrlKey && !e.metaKey) return null;
  const dy = e.deltaY;
  if (!Number.isFinite(dy) || dy === 0) return null;

  const deltaMode = e.deltaMode ?? 0;
  const isDiscreteNotch =
    deltaMode !== 0 ||
    (Math.abs(dy) >= 48 && Number.isInteger(dy));

  if (isDiscreteNotch) {
    const zoomingIn = dy < 0;
    return {
      kind: zoomingIn ? "zoom-in" : "zoom-out",
      source: "wheel",
      scaleFactor: zoomingIn ? 1.1 : 1 / 1.1,
      clientX: e.clientX,
      clientY: e.clientY,
    };
  }

  // Smooth trackpad / precision-touchpad pinch
  const clampedDelta = clamp(dy, -40, 40);
  const scaleFactor = Math.exp(-clampedDelta * 0.0085);
  return {
    kind: "zoom-scale",
    source: "wheel",
    scaleFactor,
    clientX: e.clientX,
    clientY: e.clientY,
  };
}

/**
 * Normalizes browser keyboard zoom shortcuts (Cmd/Ctrl + '+', '=', '-', '_', '0')
 * into a ZoomIntent. Returns null for unrelated keys.
 */
export function normalizeKeyZoom(e: {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}): ZoomIntent | null {
  if ((!e.ctrlKey && !e.metaKey) || e.altKey) return null;

  const key = e.key;
  const code = e.code || "";

  if (
    key === "+" ||
    key === "=" ||
    code === "Equal" ||
    code === "NumpadAdd"
  ) {
    return { kind: "zoom-in", source: "keyboard" };
  }
  if (
    key === "-" ||
    key === "_" ||
    code === "Minus" ||
    code === "NumpadSubtract"
  ) {
    return { kind: "zoom-out", source: "keyboard" };
  }
  if (key === "0" || code === "Digit0" || code === "Numpad0") {
    return { kind: "zoom-reset", source: "keyboard" };
  }
  return null;
}

/**
 * Computes the next zoom value given the current zoom and a ZoomIntent.
 */
export function computeNextZoom(
  currentZoom: number,
  intent: ZoomIntent,
  opts?: ZoomNextOptions,
): number {
  const min = opts?.min ?? 0.4;
  const max = opts?.max ?? 3.5;
  const step = opts?.step ?? 0.1;
  const resetZoom = opts?.resetZoom ?? 1;

  if (intent.kind === "zoom-reset") {
    return roundZoom(clamp(resetZoom, min, max));
  }

  if (intent.kind === "zoom-scale") {
    const factor =
      typeof intent.scaleFactor === "number" &&
      Number.isFinite(intent.scaleFactor) &&
      intent.scaleFactor > 0
        ? intent.scaleFactor
        : 1;
    return roundZoom(clamp(currentZoom * factor, min, max));
  }

  if (intent.kind === "zoom-in") {
    return roundZoom(clamp(currentZoom + step, min, max));
  }

  if (intent.kind === "zoom-out") {
    return roundZoom(clamp(currentZoom - step, min, max));
  }

  return roundZoom(clamp(currentZoom, min, max));
}

/**
 * Computes the new scrollLeft / scrollTop so that a specific PDF point `(pointInPageXPt, pointInPageYPt)`
 * remains pinned under `(viewportRelX, viewportRelY)` after zoom changes.
 */
export function computeAnchoredScroll(params: {
  newZoom: number;
  pageOffsetLeft: number;
  pageOffsetTop: number;
  pointInPageXPt: number;
  pointInPageYPt: number;
  viewportRelX: number;
  viewportRelY: number;
}): { scrollLeft: number; scrollTop: number } {
  const scrollLeft = Math.max(
    0,
    params.pageOffsetLeft + params.pointInPageXPt * params.newZoom - params.viewportRelX,
  );
  const scrollTop = Math.max(
    0,
    params.pageOffsetTop + params.pointInPageYPt * params.newZoom - params.viewportRelY,
  );
  return { scrollLeft, scrollTop };
}

function resolveContainer(
  container: ZoomTakeoverHandler["container"],
): HTMLElement | null {
  if (!container) return null;
  return typeof container === "function" ? container() : container;
}

function modeMatches(
  modes: string[] | "*" | undefined,
  activeMode: string,
): boolean {
  if (!modes || modes === "*") return true;
  if (modes.length === 0) return true;
  return modes.some((m) => m === "*" || m === activeMode);
}

function isNodeInside(
  container: HTMLElement | null,
  node: EventTarget | null | undefined,
): boolean {
  if (!container || !node) return false;
  if (typeof Node !== "undefined" && node instanceof Node) {
    return container === node || container.contains(node);
  }
  return container === (node as unknown);
}

function isPointInside(
  container: HTMLElement | null,
  x: number | undefined,
  y: number | undefined,
): boolean {
  if (!container || typeof x !== "number" || typeof y !== "number") return false;
  if (typeof container.getBoundingClientRect !== "function") return false;
  const rect = container.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function compareContainerDepth(
  a: HTMLElement | null,
  b: HTMLElement | null,
): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  if (typeof a.contains === "function" && a.contains(b)) return 1; // b is deeper
  if (typeof b.contains === "function" && b.contains(a)) return -1; // a is deeper
  return 0;
}

function isPointerSource(source: ZoomIntent["source"]): boolean {
  return source === "wheel" || source === "pinch-touch" || source === "gesture";
}

/**
 * Central Zoom Manager that:
 *  1. Disables native browser page zoom globally (wheel+ctrl/meta, keyboard +/-/0,
 *     Safari gesture events, and 2-finger touch pinch).
 *  2. Routes normalized ZoomIntents to registered takeover handlers & plugin
 *     `ui.zoom-takeovers` slot contributions by DOM specificity and priority.
 */
export class ZoomManager {
  private handlers = new Map<string, InternalHandlerEntry>();
  private slotHandlers = new Map<string, InternalHandlerEntry>();
  private cssScaleMap = new WeakMap<HTMLElement, number>();
  private activeMode = "welcome";
  private seq = 0;
  private lastPointerX: number | undefined;
  private lastPointerY: number | undefined;

  setActiveMode(mode: string): void {
    this.activeMode = mode;
  }

  getActiveMode(): string {
    return this.activeMode;
  }

  registerHandler(handler: ZoomTakeoverHandler): () => void {
    const entry: InternalHandlerEntry = {
      handler,
      source: "handler",
      order: ++this.seq,
    };
    this.handlers.set(handler.id, entry);
    return () => {
      const current = this.handlers.get(handler.id);
      if (current === entry) {
        this.handlers.delete(handler.id);
      }
    };
  }

  /**
   * Synchronizes declarative plugin contributions from slot `ui.zoom-takeovers`.
   */
  setSlotContributions(contributions?: ZoomSlotContributionLike[]): void {
    this.slotHandlers.clear();
    if (!contributions || contributions.length === 0) return;

    for (const contrib of contributions) {
      const data = contrib.data as Partial<ZoomTakeoverContribution> | undefined;
      if (!data || data.enabled === false || !data.action) continue;

      const ruleId = `slot:${contrib.pluginId}:${data.id || contrib.id}`;
      // Lower slot priority (e.g. 10) maps to higher zoom handler priority.
      const zoomPriority = 200 - (typeof contrib.priority === "number" ? contrib.priority : 100);

      const getElement = (): HTMLElement | null => {
        if (!data.selector || typeof document === "undefined") return null;
        try {
          return document.querySelector<HTMLElement>(data.selector);
        } catch {
          return null;
        }
      };

      const handler: ZoomTakeoverHandler = {
        id: ruleId,
        target: `slot:${data.action}`,
        priority: zoomPriority,
        modes: data.modes,
        container: data.selector ? getElement : undefined,
        acceptKeyboard: data.acceptKeyboard ?? true,
        fallbackInMode: !data.selector,
        onZoom: (intent) => this.executeSlotRule(data as ZoomTakeoverContribution, getElement(), intent),
      };

      this.slotHandlers.set(ruleId, {
        handler,
        source: "slot",
        order: ++this.seq,
      });
    }
  }

  private executeSlotRule(
    rule: ZoomTakeoverContribution,
    matchedEl: HTMLElement | null,
    intent: ZoomIntent,
  ): boolean {
    if (rule.action === "block") {
      return true;
    }

    if (rule.action === "pdf" || rule.action === "surface") {
      const targetName = rule.action;
      const targetCandidates = [...this.handlers.values()]
        .filter(
          (entry) =>
            entry.handler.target === targetName &&
            modeMatches(entry.handler.modes, this.activeMode) &&
            (entry.handler.canHandle ? entry.handler.canHandle(intent) : true),
        )
        .sort((a, b) => (b.handler.priority ?? 0) - (a.handler.priority ?? 0));

      for (const candidate of targetCandidates) {
        const res = candidate.handler.onZoom(intent);
        if (res !== false) return true;
      }
      return false;
    }

    if (rule.action === "css-scale") {
      if (!matchedEl) return false;
      const current = this.cssScaleMap.get(matchedEl) ?? 1;
      const next = computeNextZoom(current, intent, {
        min: rule.minScale ?? 0.5,
        max: rule.maxScale ?? 3.0,
        step: rule.step ?? 0.1,
        resetZoom: 1,
      });
      this.cssScaleMap.set(matchedEl, next);
      matchedEl.style.transformOrigin = "center center";
      matchedEl.style.transform = next === 1 ? "" : `scale(${next})`;
      matchedEl.setAttribute("data-paperpi-zoom-scale", String(next));
      return true;
    }

    if (rule.action === "event") {
      const eventName = rule.eventName || "paperpi:zoom";
      const target: EventTarget | null =
        matchedEl ?? (typeof window !== "undefined" ? window : null);
      if (!target || typeof CustomEvent === "undefined") return false;
      const ev = new CustomEvent(eventName, {
        detail: intent,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(ev);
      return true;
    }

    return false;
  }

  listHandlers(): RegisteredZoomHandlerInfo[] {
    const all = [...this.handlers.values(), ...this.slotHandlers.values()];
    return all
      .sort((a, b) => (b.handler.priority ?? 0) - (a.handler.priority ?? 0))
      .map((entry) => ({
        id: entry.handler.id,
        priority: entry.handler.priority ?? 0,
        target: entry.handler.target,
        source: entry.source,
      }));
  }

  dispatch(rawIntent: ZoomIntent, meta: ZoomDispatchMeta = {}): boolean {
    const intent: ZoomIntent = {
      ...rawIntent,
      mode: rawIntent.mode ?? this.activeMode,
    };

    const allEntries = [...this.handlers.values(), ...this.slotHandlers.values()];
    const activeEl =
      meta.activeElement !== undefined
        ? meta.activeElement
        : typeof document !== "undefined"
          ? document.activeElement
          : null;
    const pointerX = meta.pointerX ?? intent.clientX ?? this.lastPointerX;
    const pointerY = meta.pointerY ?? intent.clientY ?? this.lastPointerY;

    const pointerBased = isPointerSource(intent.source);

    interface RankedCandidate {
      entry: InternalHandlerEntry;
      tier: number;
      container: HTMLElement | null;
      priority: number;
    }

    const candidates: RankedCandidate[] = [];

    for (const entry of allEntries) {
      const h = entry.handler;
      if (!modeMatches(h.modes, this.activeMode)) continue;
      if (h.canHandle && !h.canHandle(intent)) continue;

      const container = resolveContainer(h.container);

      // Avoid echoing an iframe-originated zoom back into the exact same iframe
      if (
        intent.source === "iframe" &&
        meta.originIframe &&
        container &&
        (container === meta.originIframe || container.contains(meta.originIframe))
      ) {
        continue;
      }

      if (pointerBased) {
        const hitsContainer =
          container !== null &&
          (isNodeInside(container, meta.target) ||
            isPointInside(container, intent.clientX, intent.clientY));

        if (hitsContainer) {
          candidates.push({
            entry,
            tier: 2,
            container,
            priority: h.priority ?? 0,
          });
        } else if (container === null || h.fallbackInMode) {
          candidates.push({
            entry,
            tier: 1,
            container: null,
            priority: h.priority ?? 0,
          });
        }
      } else {
        // Keyboard, iframe-forwarded, or programmatic zoom
        const focusInContainer =
          container !== null &&
          h.acceptKeyboard !== false &&
          isNodeInside(container, activeEl);
        const hoverInContainer =
          container !== null &&
          h.acceptKeyboard !== false &&
          isPointInside(container, pointerX, pointerY);

        if (focusInContainer) {
          candidates.push({
            entry,
            tier: 3,
            container,
            priority: h.priority ?? 0,
          });
        } else if (hoverInContainer) {
          candidates.push({
            entry,
            tier: 2,
            container,
            priority: h.priority ?? 0,
          });
        } else if (h.acceptKeyboard || (container === null && h.acceptKeyboard !== false)) {
          candidates.push({
            entry,
            tier: 1,
            container: null,
            priority: h.priority ?? 0,
          });
        }
      }
    }

    candidates.sort((a, b) => {
      if (b.tier !== a.tier) return b.tier - a.tier;
      if (a.tier >= 2) {
        const depthCmp = compareContainerDepth(a.container, b.container);
        if (depthCmp !== 0) return depthCmp;
      }
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.entry.order - a.entry.order;
    });

    for (const candidate of candidates) {
      const result = candidate.entry.handler.onZoom(intent);
      if (result !== false) {
        return true;
      }
    }
    return false;
  }

  /**
   * Attaches global capture-phase listeners to disable native browser page zoom
   * and dispatch normalized ZoomIntents to registered takeover handlers.
   */
  attachToWindow(win: Window): () => void {
    let lastGestureScale = 1;
    let lastGestureAt = 0;
    let lastTouchPinchDist = 0;
    let touchPinchActive = false;

    const onPointerMove = (e: PointerEvent) => {
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      // Deduplicate against Safari gesturechange if both fire within 80ms
      if (Date.now() - lastGestureAt < 80) return;

      const intent = normalizeWheelZoom(e);
      if (!intent) return;
      this.dispatch(intent, {
        target: e.target,
        pointerX: e.clientX,
        pointerY: e.clientY,
      });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const intent = normalizeKeyZoom(e);
      if (!intent) return;
      e.preventDefault();
      this.dispatch(intent, {
        target: e.target,
        activeElement: win.document.activeElement,
      });
    };

    type SafariGestureEvent = Event & {
      scale?: number;
      clientX?: number;
      clientY?: number;
    };

    const onGestureStart = (raw: Event) => {
      raw.preventDefault();
      const e = raw as SafariGestureEvent;
      lastGestureScale = typeof e.scale === "number" && e.scale > 0 ? e.scale : 1;
      lastGestureAt = Date.now();
    };

    const onGestureChange = (raw: Event) => {
      raw.preventDefault();
      const e = raw as SafariGestureEvent;
      lastGestureAt = Date.now();
      if (touchPinchActive) return;
      const scale = typeof e.scale === "number" && e.scale > 0 ? e.scale : 1;
      const factor = scale / (lastGestureScale || 1);
      lastGestureScale = scale;
      if (!Number.isFinite(factor) || Math.abs(factor - 1) < 0.003) return;
      this.dispatch(
        {
          kind: "zoom-scale",
          source: "gesture",
          scaleFactor: clamp(factor, 0.5, 2),
          clientX: e.clientX,
          clientY: e.clientY,
        },
        {
          target: e.target,
          pointerX: e.clientX,
          pointerY: e.clientY,
        },
      );
    };

    const onGestureEnd = (raw: Event) => {
      raw.preventDefault();
      lastGestureScale = 1;
      lastGestureAt = Date.now();
    };

    const getTouchDistanceAndCenter = (touches: TouchList) => {
      const t0 = touches[0];
      const t1 = touches[1];
      const dx = t1.clientX - t0.clientX;
      const dy = t1.clientY - t0.clientY;
      return {
        dist: Math.hypot(dx, dy),
        clientX: (t0.clientX + t1.clientX) / 2,
        clientY: (t0.clientY + t1.clientY) / 2,
      };
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        touchPinchActive = true;
        lastTouchPinchDist = getTouchDistanceAndCenter(e.touches).dist;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length < 2) return;
      e.preventDefault();
      touchPinchActive = true;
      const { dist, clientX, clientY } = getTouchDistanceAndCenter(e.touches);
      if (lastTouchPinchDist > 0 && dist > 0) {
        const factor = dist / lastTouchPinchDist;
        if (Math.abs(factor - 1) >= 0.004) {
          lastTouchPinchDist = dist;
          this.dispatch(
            {
              kind: "zoom-scale",
              source: "pinch-touch",
              scaleFactor: clamp(factor, 0.5, 2),
              clientX,
              clientY,
            },
            {
              target: e.target,
              pointerX: clientX,
              pointerY: clientY,
            },
          );
        }
      } else {
        lastTouchPinchDist = dist;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        touchPinchActive = false;
        lastTouchPinchDist = 0;
      }
    };

    win.addEventListener("pointermove", onPointerMove, { passive: true });
    win.addEventListener("wheel", onWheel, { passive: false, capture: true });
    win.addEventListener("keydown", onKeyDown, { capture: true });
    win.addEventListener("gesturestart", onGestureStart, { passive: false });
    win.addEventListener("gesturechange", onGestureChange, { passive: false });
    win.addEventListener("gestureend", onGestureEnd, { passive: false });
    win.addEventListener("touchstart", onTouchStart, { passive: true });
    win.addEventListener("touchmove", onTouchMove, { passive: false });
    win.addEventListener("touchend", onTouchEnd, { passive: true });
    win.addEventListener("touchcancel", onTouchEnd, { passive: true });

    const globalApi: PaperPiZoomGlobalAPI = {
      registerHandler: (handler) => this.registerHandler(handler),
      dispatch: (intent, meta) => this.dispatch(intent, meta),
      listHandlers: () => this.listHandlers(),
      isPageZoomDisabled: () => true,
    };
    (win as Window & { PaperPiZoom?: PaperPiZoomGlobalAPI }).PaperPiZoom =
      globalApi;

    return () => {
      win.removeEventListener("pointermove", onPointerMove);
      win.removeEventListener("wheel", onWheel, { capture: true });
      win.removeEventListener("keydown", onKeyDown, { capture: true });
      win.removeEventListener("gesturestart", onGestureStart);
      win.removeEventListener("gesturechange", onGestureChange);
      win.removeEventListener("gestureend", onGestureEnd);
      win.removeEventListener("touchstart", onTouchStart);
      win.removeEventListener("touchmove", onTouchMove);
      win.removeEventListener("touchend", onTouchEnd);
      win.removeEventListener("touchcancel", onTouchEnd);
      const w = win as Window & { PaperPiZoom?: PaperPiZoomGlobalAPI };
      if (w.PaperPiZoom === globalApi) {
        delete w.PaperPiZoom;
      }
    };
  }
}

export function isValidZoomIntent(value: unknown): value is ZoomIntent {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  const validKinds: ZoomIntentKind[] = [
    "zoom-in",
    "zoom-out",
    "zoom-reset",
    "zoom-scale",
  ];
  return (
    typeof obj.kind === "string" &&
    validKinds.includes(obj.kind as ZoomIntentKind)
  );
}
