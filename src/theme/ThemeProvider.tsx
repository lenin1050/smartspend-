import React, { createContext, useCallback, useContext, useMemo } from 'react';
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

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider');
  return context;
}
