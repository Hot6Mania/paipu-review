/**
 * App theme preference management (`light` | `dark` | `system`).
 */

import { syncNativeAppTheme } from '../native/androidBridge.ts';

export type ThemePref = 'light' | 'dark' | 'system';

const THEME_STORAGE_KEY = 'pr_theme';
let watcherInstalled = false;

export function getThemePref(): ThemePref {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // ignore
  }
  return 'system';
}

export function getSystemTheme(): 'light' | 'dark' {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
  } catch {
    // ignore
  }
  return 'dark';
}

export function resolveEffectiveTheme(pref: ThemePref = getThemePref()): 'light' | 'dark' {
  return pref === 'system' ? getSystemTheme() : pref;
}

export function applyThemePref(pref: ThemePref, persist = true): 'light' | 'dark' {
  const effective = resolveEffectiveTheme(pref);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = effective;
    document.documentElement.dataset.themePref = pref;
    if (document.body) {
      document.body.dataset.theme = effective;
    }
    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content = effective === 'light' ? '#f8fafc' : '#0f172a';
    }
  }
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, pref);
    } catch {
      // ignore
    }
  }
  if (typeof window !== 'undefined') {
    syncNativeAppTheme(effective);
    window.dispatchEvent(new CustomEvent('pr-theme-changed', { detail: { pref, effective } }));
  }
  return effective;
}

export function initSystemThemeWatcher(): void {
  if (watcherInstalled || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return;
  }
  watcherInstalled = true;
  applyThemePref(getThemePref(), false);
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => {
    if (getThemePref() === 'system') {
      applyThemePref('system', false);
    }
  };
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onChange);
  } else if (typeof mq.addListener === 'function') {
    mq.addListener(onChange);
  }
}
