import { createContext, useContext } from "react";
import type { LocalePackContribution } from "../types";
import { EN_MESSAGES, type MessageKey } from "./en";

export interface I18nValue {
  locale: string;
  activePack: LocalePackContribution | null;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
  tx: (raw: string) => string;
}

function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, k: string) => {
    const val = params[k];
    return val !== undefined ? String(val) : `{${k}}`;
  });
}

export function createI18n(
  resolvedLocale?: LocalePackContribution | null,
): I18nValue {
  const activePack = resolvedLocale ?? null;
  const locale = activePack?.locale || "en";
  const textOverrides = activePack?.textOverrides || {};
  const compiledPatterns: Array<{ re: RegExp; replace: string }> = [];

  if (activePack?.patternOverrides) {
    for (const item of activePack.patternOverrides) {
      if (!item?.pattern || typeof item.pattern !== "string" || item.pattern.length > 200) {
        continue;
      }
      try {
        compiledPatterns.push({
          re: new RegExp(item.pattern),
          replace: item.replace,
        });
      } catch {
        // ignore invalid regex contributed by a plugin
      }
    }
  }

  return {
    locale,
    activePack,
    t: (key, params) => {
      const template =
        activePack?.messages?.[key] ?? EN_MESSAGES[key] ?? String(key);
      return interpolate(template, params);
    },
    tx: (raw) => {
      if (!activePack || !raw) return raw;
      if (Object.prototype.hasOwnProperty.call(textOverrides, raw)) {
        return textOverrides[raw];
      }
      for (const { re, replace } of compiledPatterns) {
        if (re.test(raw)) {
          return raw.replace(re, replace);
        }
      }
      return raw;
    },
  };
}

export const I18nContext = createContext<I18nValue>(createI18n(null));

export function useI18n(): I18nValue {
  return useContext(I18nContext);
}
