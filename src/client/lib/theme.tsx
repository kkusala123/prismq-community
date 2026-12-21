import React, { createContext, useContext, useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type UiSkin = 'default' | 'pta';

const STORAGE_KEY = 'ksb_theme';
const SKIN_STORAGE_KEY = 'ksb_ui_skin';

interface ThemeContextValue {
  theme: ThemeMode;
  resolvedTheme: ResolvedTheme;
  isDark: boolean;
  setTheme: (mode: ThemeMode) => void;
  toggleDark: () => void;
  uiSkin: UiSkin;
  isPtaTheme: boolean;
  canUseBetaSkins: boolean;
  setUiSkin: (skin: UiSkin) => void;
  togglePtaTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readStoredTheme(): ThemeMode {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (val === 'light' || val === 'dark' || val === 'system') {
      return val;
    }
  } catch {
    // 忽略隐私模式或禁用存储异常
  }
  return 'system';
}

function readStoredSkin(): UiSkin {
  try {
    const val = localStorage.getItem(SKIN_STORAGE_KEY);
    if (val === 'pta' || val === 'default') {
      return val;
    }
  } catch {
    // ignore
  }
  return 'default';
}

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function applyDocumentTheme(resolved: ResolvedTheme, uiSkin: UiSkin): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const dark = resolved === 'dark';
  const pta = uiSkin === 'pta';
  root.classList.toggle('dark', dark);
  root.classList.toggle('theme-pta', pta);
  root.dataset.skin = uiSkin;
  root.style.colorScheme = dark ? 'dark' : 'light';
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute(
      'content',
      pta ? (dark ? '#0D1117' : '#0052D9') : dark ? '#090D16' : '#2554A8'
    );
  }
}

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const canUseBetaSkins = true;

  const [theme, setThemeState] = useState<ThemeMode>(readStoredTheme);
  const [storedSkin, setStoredSkin] = useState<UiSkin>(readStoredSkin);
  const [systemDark, setSystemDark] = useState<boolean>(getSystemPrefersDark);

  const resolvedTheme: ResolvedTheme =
    theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
  const uiSkin: UiSkin = canUseBetaSkins ? storedSkin : 'default';

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (ev: MediaQueryListEvent) => setSystemDark(ev.matches);
    setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    applyDocumentTheme(resolvedTheme, uiSkin);
  }, [resolvedTheme, uiSkin]);

  const setTheme = (mode: ThemeMode) => {
    setThemeState(mode);
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  };

  const toggleDark = () => {
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  };

  const setUiSkin = (skin: UiSkin) => {
    if (!canUseBetaSkins && skin !== 'default') return;
    setStoredSkin(skin);
    try {
      localStorage.setItem(SKIN_STORAGE_KEY, skin);
    } catch {
      // ignore storage errors
    }
  };

  const togglePtaTheme = () => {
    if (!canUseBetaSkins) return;
    setUiSkin(uiSkin === 'pta' ? 'default' : 'pta');
  };

  return (
    <ThemeContext.Provider
      value={{
        theme,
        resolvedTheme,
        isDark: resolvedTheme === 'dark',
        setTheme,
        toggleDark,
        uiSkin,
        isPtaTheme: uiSkin === 'pta',
        canUseBetaSkins,
        setUiSkin,
        togglePtaTheme,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
};

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}
