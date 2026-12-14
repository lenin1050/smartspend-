import React, { createContext, useCallback, useContext, useEffect, useMemo } from 'react';
import { Platform } from 'react-native';
import type { ThemeMode } from '../types';
import { useAppData } from '../context/AppDataContext';
import { THEME_PALETTES } from './palette';
import type { ThemePalette } from './palette';

interface ThemeContextValue {
  mode: ThemeMode;
  colors: ThemePalette;
  setMode: (mode: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: React.PropsWithChildren): React.JSX.Element {
  const { data, updateData } = useAppData();
  const mode = data.settings.themeMode;
  const setMode = useCallback((themeMode: ThemeMode) => {
    updateData((current) => current.settings.themeMode === themeMode
      ? current
      : { ...current, settings: { ...current.settings, themeMode } });
  }, [updateData]);
  const value = useMemo(
    () => ({ mode, colors: THEME_PALETTES[mode], setMode }),
    [mode, setMode],
  );

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;

    const themeColor = mode === 'dark' ? '#000000' : '#FFFFFF';
    let themeColorMetas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColorMetas.length === 0) {
      const themeColorMeta = document.createElement('meta');
      themeColorMeta.name = 'theme-color';
      document.head.appendChild(themeColorMeta);
    }
    themeColorMetas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
    themeColorMetas.forEach((meta) => {
      meta.content = themeColor;
    });

    const ensureMeta = (name: string, content: string): void => {
      let meta = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
      if (!meta) {
        meta = document.createElement('meta');
        meta.name = name;
        document.head.appendChild(meta);
      }
      meta.content = content;
    };
    ensureMeta('apple-mobile-web-app-capable', 'yes');
    ensureMeta('apple-mobile-web-app-title', 'Trackyo');
    ensureMeta('apple-mobile-web-app-status-bar-style', mode === 'dark' ? 'black-translucent' : 'default');

    let manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!manifestLink) {
      manifestLink = document.createElement('link');
      manifestLink.rel = 'manifest';
      document.head.appendChild(manifestLink);
    }
    manifestLink.href = '/manifest.json';

    let appleIconLink = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    if (!appleIconLink) {
      appleIconLink = document.createElement('link');
      appleIconLink.rel = 'apple-touch-icon';
      document.head.appendChild(appleIconLink);
    }
    appleIconLink.href = '/icons/trackyo-180.png';
  }, [mode]);

  useEffect(() => {
    if (
      Platform.OS !== 'web'
      || process.env.NODE_ENV !== 'production'
      || typeof navigator === 'undefined'
      || !('serviceWorker' in navigator)
    ) return;

    navigator.serviceWorker.register('/service-worker.js').catch((error: unknown) => {
      console.warn('Trackyo offline support could not be enabled.', error);
    });
  }, []);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider');
  return context;
}
