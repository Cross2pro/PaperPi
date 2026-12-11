import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react";
import type { ResolvedThemeState, ThemeContribution } from "../types";

export interface ThemeContextValue {
  resolvedThemeState: ResolvedThemeState | null;
  effectiveTheme: ThemeContribution | null;
  previewTheme: ThemeContribution | null;
  setPreviewTheme: (theme: ThemeContribution | null) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  resolvedThemeState: null,
  effectiveTheme: null,
  previewTheme: null,
  setPreviewTheme: () => {},
});

export function applyThemeToDocument(
  theme: ThemeContribution | null,
  appliedKeysRef: MutableRefObject<Set<string>>,
): void {
  const root = document.documentElement;
  for (const key of appliedKeysRef.current) {
    root.style.removeProperty(key);
  }
  appliedKeysRef.current.clear();

  if (!theme) {
    root.removeAttribute("data-paperpi-theme");
    root.removeAttribute("data-theme-type");
    root.removeAttribute("data-pdf-mode");
    root.style.colorScheme = "";
    return;
  }

  root.setAttribute("data-paperpi-theme", "active");
  root.setAttribute("data-theme-type", theme.type);
  root.setAttribute("data-pdf-mode", theme.pdfMode || "paper");
  root.style.colorScheme =
    theme.type === "dark" || theme.type === "hc-dark" ? "dark" : "light";

  const setVar = (key: string, value: string | undefined) => {
    if (!value) return;
    root.style.setProperty(key, value);
    appliedKeysRef.current.add(key);
  };

  for (const [key, val] of Object.entries(theme.cssVars || {})) {
    setVar(key, val);
  }

  if (theme.syntax) {
    setVar("--syntax-keyword", theme.syntax.keyword);
    setVar("--syntax-type", theme.syntax.typeName);
    setVar("--syntax-number", theme.syntax.number);
    setVar("--syntax-comment", theme.syntax.comment);
    setVar("--syntax-bracket", theme.syntax.bracket);
    if (theme.syntax.string) {
      setVar("--syntax-string", theme.syntax.string);
    }
  }
}

export function ThemeProvider({
  resolvedThemeState,
  children,
}: {
  resolvedThemeState: ResolvedThemeState | null;
  children: ReactNode;
}) {
  const [previewTheme, setPreviewTheme] = useState<ThemeContribution | null>(null);
  const [prefersDark, setPrefersDark] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });
  const appliedKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (ev: MediaQueryListEvent) => setPrefersDark(ev.matches);
    setPrefersDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const effectiveTheme = useMemo<ThemeContribution | null>(() => {
    if (previewTheme) return previewTheme;
    if (!resolvedThemeState) return null;
    if (resolvedThemeState.autoDetectColorScheme) {
      return prefersDark
        ? resolvedThemeState.preferredDarkTheme ?? resolvedThemeState.activeTheme
        : resolvedThemeState.preferredLightTheme ?? resolvedThemeState.activeTheme;
    }
    return resolvedThemeState.activeTheme ?? null;
  }, [previewTheme, resolvedThemeState, prefersDark]);

  useEffect(() => {
    applyThemeToDocument(effectiveTheme, appliedKeysRef);
  }, [effectiveTheme]);

  useEffect(() => {
    return () => {
      applyThemeToDocument(null, appliedKeysRef);
    };
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      resolvedThemeState,
      effectiveTheme,
      previewTheme,
      setPreviewTheme,
    }),
    [resolvedThemeState, effectiveTheme, previewTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
