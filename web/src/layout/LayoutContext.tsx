import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { MessageKey } from "../i18n/en";
import type { MobileNavItemContribution, SlotContribution } from "../types";

export const MOBILE_BREAKPOINT_PX = 768;

export interface ResolvedMobileNavItem extends MobileNavItemContribution {
  pluginId: string;
  priority: number;
  labelKey?: MessageKey;
}

export interface LayoutContextValue {
  isMobile: boolean;
  viewportWidth: number;
  primaryNav: ResolvedMobileNavItem[];
  moreNav: ResolvedMobileNavItem[];
}

const DEFAULT_PRIMARY_NAV: ResolvedMobileNavItem[] = [
  {
    id: "write",
    label: "Write",
    labelKey: "app.tab.write",
    icon: "edit_note",
    group: "primary",
    targetMode: "write",
    requiresWorkspace: true,
    pluginId: "core",
    priority: 10,
  },
  {
    id: "read",
    label: "Read",
    labelKey: "app.tab.read",
    icon: "menu_book",
    group: "primary",
    targetMode: "read",
    requiresWorkspace: true,
    pluginId: "core",
    priority: 20,
  },
  {
    id: "extensions",
    label: "Extensions",
    labelKey: "app.tab.extensions",
    icon: "extension",
    group: "primary",
    targetMode: "extensions",
    pluginId: "core",
    priority: 30,
  },
];

const DEFAULT_MORE_NAV: ResolvedMobileNavItem[] = [
  {
    id: "models",
    label: "Models",
    labelKey: "hub.nav.models",
    icon: "model_training",
    group: "more",
    targetMode: "extensions",
    targetHubSection: "models",
    pluginId: "core",
    priority: 10,
  },
  {
    id: "workspace",
    label: "Workspace & Git",
    labelKey: "hub.nav.workspace",
    icon: "source",
    group: "more",
    targetMode: "extensions",
    targetHubSection: "workspace",
    pluginId: "core",
    priority: 20,
  },
  {
    id: "library",
    label: "Library",
    labelKey: "mobile.library",
    icon: "library_books",
    group: "more",
    targetMode: "read",
    targetAction: "open-library",
    requiresWorkspace: true,
    pluginId: "core",
    priority: 30,
  },
  {
    id: "settings",
    label: "Settings",
    labelKey: "hub.settings",
    icon: "settings",
    group: "more",
    targetMode: "extensions",
    targetHubSection: "skills",
    pluginId: "core",
    priority: 40,
  },
];

const LayoutContext = createContext<LayoutContextValue>({
  isMobile: false,
  viewportWidth: 1280,
  primaryNav: DEFAULT_PRIMARY_NAV,
  moreNav: DEFAULT_MORE_NAV,
});

const MOBILE_UA_RE =
  /Android|iPhone|iPod|Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i;

function detectIsMobileDevice(
  viewportWidth: number,
  isCoarsePointer: boolean,
): boolean {
  if (viewportWidth <= MOBILE_BREAKPOINT_PX) return true;
  if (typeof navigator === "undefined") return false;

  const uaDataMobile = (
    navigator as Navigator & { userAgentData?: { mobile?: boolean } }
  ).userAgentData?.mobile;
  if (uaDataMobile === true) return true;

  const isPhoneUA = MOBILE_UA_RE.test(navigator.userAgent || "");
  if (isPhoneUA && isCoarsePointer) return true;

  // Compact touch devices (e.g. phones rotated to landscape)
  const shortSide =
    typeof window !== "undefined"
      ? Math.min(window.innerWidth, window.innerHeight)
      : viewportWidth;
  if (isCoarsePointer && shortSide <= 540 && viewportWidth <= 960) {
    return true;
  }

  return false;
}

function mergeMobileNavItems(
  mobileNavSlots?: SlotContribution[],
): {
  primaryNav: ResolvedMobileNavItem[];
  moreNav: ResolvedMobileNavItem[];
} {
  const candidates: ResolvedMobileNavItem[] = [
    ...DEFAULT_PRIMARY_NAV,
    ...DEFAULT_MORE_NAV,
  ];

  for (const contrib of mobileNavSlots || []) {
    const data = contrib.data as Partial<MobileNavItemContribution> | undefined;
    if (
      !data ||
      typeof data.id !== "string" ||
      typeof data.label !== "string" ||
      typeof data.targetMode !== "string"
    ) {
      continue;
    }
    candidates.push({
      id: data.id,
      label: data.label,
      icon: data.icon,
      group: data.group === "more" ? "more" : "primary",
      targetMode: data.targetMode,
      targetHubSection: data.targetHubSection,
      targetAction: data.targetAction,
      requiresWorkspace: data.requiresWorkspace,
      badge: data.badge,
      pluginId: contrib.pluginId,
      priority: contrib.priority,
    });
  }

  candidates.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const byPlugin = a.pluginId.localeCompare(b.pluginId);
    if (byPlugin !== 0) return byPlugin;
    return a.id.localeCompare(b.id);
  });

  const primaryNav: ResolvedMobileNavItem[] = [];
  const moreNav: ResolvedMobileNavItem[] = [];
  const seenPrimary = new Set<string>();
  const seenMore = new Set<string>();

  for (const item of candidates) {
    if (item.group === "more") {
      if (seenMore.has(item.id)) continue;
      seenMore.add(item.id);
      moreNav.push(item);
    } else {
      if (seenPrimary.has(item.id)) continue;
      seenPrimary.add(item.id);
      primaryNav.push(item);
    }
  }

  return { primaryNav, moreNav };
}

export function LayoutProvider({
  mobileNavSlots,
  children,
}: {
  mobileNavSlots?: SlotContribution[];
  children: ReactNode;
}) {
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  const [isCoarsePointer, setIsCoarsePointer] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(pointer: coarse)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setViewportWidth(window.innerWidth);
    onResize();
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);

    const mq = window.matchMedia?.("(pointer: coarse)");
    const onPointerChange = (ev: MediaQueryListEvent) =>
      setIsCoarsePointer(ev.matches);
    if (mq) {
      setIsCoarsePointer(mq.matches);
      mq.addEventListener("change", onPointerChange);
    }

    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
      mq?.removeEventListener("change", onPointerChange);
    };
  }, []);

  const isMobile = useMemo(
    () => detectIsMobileDevice(viewportWidth, isCoarsePointer),
    [viewportWidth, isCoarsePointer],
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (isMobile) {
      root.setAttribute("data-paperpi-layout", "mobile");
    } else {
      root.removeAttribute("data-paperpi-layout");
    }
    return () => {
      root.removeAttribute("data-paperpi-layout");
    };
  }, [isMobile]);

  const { primaryNav, moreNav } = useMemo(
    () => mergeMobileNavItems(mobileNavSlots),
    [mobileNavSlots],
  );

  const value = useMemo<LayoutContextValue>(
    () => ({
      isMobile,
      viewportWidth,
      primaryNav,
      moreNav,
    }),
    [isMobile, viewportWidth, primaryNav, moreNav],
  );

  return (
    <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>
  );
}

export function useLayout(): LayoutContextValue {
  return useContext(LayoutContext);
}
