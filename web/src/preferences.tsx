import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, errorText } from "./api";
import { isUiLocale, rememberLocale, type UiLocale } from "./i18n";
import { applyTheme, isTheme, type Theme } from "./theme";

type PreferencePatch = { uiLocale?: UiLocale; theme?: Theme; welcomed?: true };

interface PreferencesValue {
  locale: UiLocale;
  theme: Theme;
  setLocale: (locale: UiLocale) => void;
  toggleTheme: () => void;
  /** undefined while loading; null until the first-run welcome is done. */
  welcomedAt: string | null | undefined;
  markWelcomed: () => void;
  /** A translated message when preferences could not be loaded or saved. */
  notice: string;
  accountKind: string | null;
}

const PreferencesContext = createContext<PreferencesValue | null>(null);

export function PreferencesProvider({ initialTheme, children }: { initialTheme: Theme; children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [notice, setNotice] = useState("");
  const [accountKind, setAccountKind] = useState<string | null>(null);
  const [welcomedAt, setWelcomedAt] = useState<string | null | undefined>(undefined);
  const locale: UiLocale = isUiLocale(i18n.resolvedLanguage) ? i18n.resolvedLanguage : "en";
  // What the writer has already chosen on this page: a slower answer from the
  // server must not undo it.
  const chosen = useRef({ locale: false, theme: false });
  const pending = useRef<PreferencePatch>({});

  const persist = useCallback((patch: PreferencePatch) => {
    api.updatePreferences(patch).then(() => setNotice("")).catch((error) => setNotice(errorText(t, error)));
  }, [t]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => applyTheme(theme), [theme]);

  // Preferences saved on the server win over this device's copy once they
  // arrive, unless the writer has chosen again in the meantime.
  useEffect(() => {
    let active = true;
    api.session()
      .then(({ preferences, user }) => {
        if (!active) return;
        const kind = user?.kind ?? "local-dev";
        setAccountKind(kind);
        if (kind !== "guest" && Object.keys(pending.current).length) persist(pending.current);
        pending.current = {};
        setWelcomedAt(preferences.welcomedAt ?? null);
        if (!preferences.updatedAt) return;
        if (!chosen.current.locale && isUiLocale(preferences.uiLocale) && preferences.uiLocale !== i18n.resolvedLanguage) {
          rememberLocale(preferences.uiLocale);
          void i18n.changeLanguage(preferences.uiLocale);
        }
        if (!chosen.current.theme && isTheme(preferences.theme)) setTheme(preferences.theme);
      })
      .catch((error) => {
        if (!active) return;
        setAccountKind("unknown");
        setNotice(errorText(t, error));
      });
    return () => {
      active = false;
    };
    // Load once on start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = useCallback((patch: PreferencePatch) => {
    if (!accountKind) Object.assign(pending.current, patch);
    else if (accountKind !== "guest") persist(patch);
  }, [accountKind, persist]);

  const value = useMemo<PreferencesValue>(() => ({
    locale,
    theme,
    notice,
    accountKind,
    welcomedAt,
    markWelcomed: () => {
      setWelcomedAt(new Date().toISOString());
      save({ welcomed: true });
    },
    setLocale: (next) => {
      chosen.current.locale = true;
      rememberLocale(next);
      void i18n.changeLanguage(next);
      save({ uiLocale: next });
    },
    toggleTheme: () => {
      const next: Theme = theme === "paper" ? "candle" : "paper";
      chosen.current.theme = true;
      setTheme(next);
      save({ theme: next });
    }
  }), [locale, theme, notice, accountKind, welcomedAt, i18n, save]);

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesValue {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error("usePreferences must be used inside PreferencesProvider");
  return value;
}
