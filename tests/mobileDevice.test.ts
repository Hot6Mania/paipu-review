import { afterEach, describe, expect, it } from 'vitest';
import { isMobileDevice } from '../src/native/androidBridge.ts';
import { filterRandomOpponentPool } from '../src/ui/playView.ts';
import type { LiveAiOption } from '../src/play/liveAiPool.ts';
import type { StoredModelMeta } from '../src/engines/types.ts';

function stubEnv(opts: {
  paipuAndroid?: boolean;
  tauri?: boolean;
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  uaMobile?: boolean;
}) {
  const win: Record<string, unknown> = {};
  if (opts.paipuAndroid) win.PaipuAndroid = {};
  if (opts.tauri) win.__TAURI_INTERNALS__ = {};
  (globalThis as unknown as { window?: unknown }).window = win;

  const nav: Record<string, unknown> = {
    userAgent: opts.userAgent ?? '',
    platform: opts.platform ?? '',
    maxTouchPoints: opts.maxTouchPoints ?? 0,
  };
  if (typeof opts.uaMobile === 'boolean') {
    nav.userAgentData = { mobile: opts.uaMobile };
  }
  Object.defineProperty(globalThis, 'navigator', {
    value: nav,
    configurable: true,
    writable: true,
  });
}

const origWindow = (globalThis as unknown as { window?: unknown }).window;
const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

afterEach(() => {
  if (origWindow === undefined) {
    delete (globalThis as unknown as { window?: unknown }).window;
  } else {
    (globalThis as unknown as { window?: unknown }).window = origWindow;
  }
  if (origNavigatorDesc) {
    Object.defineProperty(globalThis, 'navigator', origNavigatorDesc);
  }
});

describe('isMobileDevice', () => {
  it('returns false on touch-capable Windows desktop browsers', () => {
    stubEnv({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
      platform: 'Win32',
      maxTouchPoints: 10,
      uaMobile: false,
    });
    expect(isMobileDevice()).toBe(false);
  });

  it('returns false on Windows Tauri desktop app even with touch support', () => {
    stubEnv({
      tauri: true,
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
      platform: 'Win32',
      maxTouchPoints: 10,
    });
    expect(isMobileDevice()).toBe(false);
  });

  it('returns false on macOS and Linux desktop browsers', () => {
    stubEnv({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 0,
    });
    expect(isMobileDevice()).toBe(false);

    stubEnv({
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
      platform: 'Linux x86_64',
      maxTouchPoints: 5,
      uaMobile: false,
    });
    expect(isMobileDevice()).toBe(false);
  });

  it('returns true on Android native app, Android mobile/tablet web, iPhone, and iPadOS', () => {
    stubEnv({ paipuAndroid: true, userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' });
    expect(isMobileDevice()).toBe(true);

    stubEnv({
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36',
      maxTouchPoints: 5,
      uaMobile: true,
    });
    expect(isMobileDevice()).toBe(true);

    stubEnv({
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; SM-X910) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
      maxTouchPoints: 5,
      uaMobile: false,
    });
    expect(isMobileDevice()).toBe(true);

    stubEnv({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    });
    expect(isMobileDevice()).toBe(true);

    stubEnv({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    });
    expect(isMobileDevice()).toBe(true);
  });

  it('filters Miai out of random AI opponent pool when excludeMiai is enabled and falls back cleanly', () => {
    const mk = (key: string, engine: StoredModelMeta['engine'], modelVersion: string): LiveAiOption => ({
      key,
      model: { id: key, engine, mode: '4p', name: key, version: modelVersion, sizeBytes: 1, createdAt: 0 } as StoredModelMeta,
      label: key,
      shortLabel: key,
      modelVersion,
    });
    const miaiB = mk('miai-b', 'miai', 'miai-4p-2613-B');
    const prismV4 = mk('prism-v4', 'prism', 'epsilon-prism-v4-balance');
    const prismV3 = mk('prism-v3', 'prism', 'epsilon-prism-v760');
    const pxr = mk('pxr', 'pxr', 'pxr-7m-v1.2');

    // Exclude Miai -> prefers modern lightweight Prism v4 & PxR (excludes Miai and legacy Prism v3)
    const noMiai = filterRandomOpponentPool([miaiB, prismV4, prismV3, pxr], '4p', true);
    expect(noMiai.map((o) => o.key)).toEqual(['prism-v4', 'pxr']);

    // Include Miai -> keeps full pool
    const all = filterRandomOpponentPool([miaiB, prismV4, prismV3, pxr], '4p', false);
    expect(all.length).toBe(4);

    // Only legacy Prism + Miai -> still excludes Miai
    const legacyOnly = filterRandomOpponentPool([miaiB, prismV3], '4p', true);
    expect(legacyOnly.map((o) => o.key)).toEqual(['prism-v3']);

    // Only Miai installed -> gracefully falls back so random never crashes
    const miaiOnly = filterRandomOpponentPool([miaiB], '4p', true);
    expect(miaiOnly.map((o) => o.key)).toEqual(['miai-b']);
  });
});
