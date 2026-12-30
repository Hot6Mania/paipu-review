import { afterEach, describe, expect, it } from 'vitest';
import { isMobileDevice } from '../src/native/androidBridge.ts';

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
});
