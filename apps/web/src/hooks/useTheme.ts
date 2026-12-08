import { useCallback, useEffect, useState } from 'react';

export const THEME_STORAGE_KEY = 'appfuxion-notify.theme';

export const THEMES = ['system', 'light', 'dark'] as const;

export type ThemePreference = (typeof THEMES)[number];

function isThemePreference(value: string | null): value is ThemePreference {
  return value !== null && (THEMES as readonly string[]).includes(value);
}

function readStoredPreference(): ThemePreference {
  if (typeof window === 'undefined') {
    return 'system';
  }
  const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
  return isThemePreference(stored) ? stored : 'system';
}

export function useTheme(): {
  preference: ThemePreference;
  setPreference: (next: ThemePreference) => void;
} {
  const [preference, setPreference] = useState<ThemePreference>(readStoredPreference);

  useEffect(() => {
    const root = document.documentElement;
    if (preference === 'system') {
      root.removeAttribute('data-theme');
    } else {
      root.dataset.theme = preference;
    }
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  }, [preference]);

  const update = useCallback((next: ThemePreference) => setPreference(next), []);

  return { preference, setPreference: update };
}
