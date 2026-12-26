/**
 * Windows Desktop Native Bridge (Tauri v2 `window.__TAURI_INTERNALS__`).
 *
 * Zero-cost no-op on browsers and Android APK. When running inside the Windows
 * desktop app (`paipu-review-desktop`), this module:
 *  - Exposes multi-threaded AVX-512/AVX2/NEON Miai + Rust Prism/PxR execution
 *  - Relays `/api/model-proxy?id=...` and `paipu-converter` API calls through Rust
 *    so downloads, paipu conversion, OAuth exchange, and cloud sync work CORS-free
 *  - Forwards Tauri progress/chunk/OAuth deep-link events to the unified native layer
 */

import { getSavedConvertApiUrl } from '../parsers/convertClient.ts';

interface TauriInternals {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  transformCallback<T = unknown>(callback: (response: T) => void, once?: boolean): number;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export interface DesktopAppInfo {
  versionName: string;
  versionCode: number;
  platform: 'windows';
  nativeEngine: boolean;
  mikiriNativeEngine: boolean;
  cpuIsa: string;
  logicalCores: number;
}

let cachedInfo: DesktopAppInfo | null = null;
let initialized = false;
let pendingDesktopAuth = '';
let authListener: ((fragment: string) => void) | null = null;
let pendingDesktopFile: { name: string; content: string } | null = null;
let fileOpenListener: ((payload: { name: string; content: string }) => void) | null = null;

const DESKTOP_ZOOM_KEY = 'pr_desktop_zoom_v1';
const DESKTOP_ZOOM_LOCKED_KEY = 'pr_zoom_locked';
const DESKTOP_ZOOM_MIN = 0.6;
const DESKTOP_ZOOM_MAX = 1.6;
let currentDesktopZoom = 1.0;
const zoomListeners = new Set<(scale: number) => void>();

export function getDesktopZoomLocked(): boolean {
  try {
    return localStorage.getItem(DESKTOP_ZOOM_LOCKED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setDesktopZoomLocked(locked: boolean): void {
  try {
    if (locked) localStorage.setItem(DESKTOP_ZOOM_LOCKED_KEY, '1');
    else localStorage.removeItem(DESKTOP_ZOOM_LOCKED_KEY);
  } catch {
    // ignore
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    if (locked) document.documentElement.dataset.zoomLocked = '1';
    else delete document.documentElement.dataset.zoomLocked;
  }
}

function clampDesktopZoom(raw: number): number {
  if (!Number.isFinite(raw)) return 1.0;
  const clamped = Math.max(DESKTOP_ZOOM_MIN, Math.min(DESKTOP_ZOOM_MAX, raw));
  return Math.round(clamped * 100) / 100;
}

export function getDesktopZoom(): number {
  return currentDesktopZoom;
}

export function subscribeDesktopZoom(fn: (scale: number) => void): () => void {
  zoomListeners.add(fn);
  return () => {
    zoomListeners.delete(fn);
  };
}

export async function setDesktopZoom(scale: number): Promise<number> {
  const next = clampDesktopZoom(scale);
  currentDesktopZoom = next;
  try {
    localStorage.setItem(DESKTOP_ZOOM_KEY, String(next));
  } catch {
    // ignore
  }
  for (const fn of zoomListeners) {
    try {
      fn(next);
    } catch {
      // ignore
    }
  }
  if (isDesktopTauriEnv()) {
    try {
      await desktopInvoke<number>('desktop_set_zoom', { scale: next });
    } catch {
      // ignore
    }
  }
  return next;
}

export function stepDesktopZoom(delta: number): Promise<number> {
  return setDesktopZoom(currentDesktopZoom + delta);
}

function installDesktopZoomShortcuts(): void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  window.addEventListener(
    'wheel',
    (ev: WheelEvent) => {
      if (!ev.ctrlKey) return;
      ev.preventDefault();
      if (getDesktopZoomLocked()) return;
      const dir = ev.deltaY < 0 ? 1 : -1;
      void stepDesktopZoom(dir * 0.05);
    },
    { passive: false },
  );
  window.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (!ev.ctrlKey || ev.altKey) return;
    if (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd') {
      ev.preventDefault();
      if (getDesktopZoomLocked()) return;
      void stepDesktopZoom(0.1);
    } else if (ev.key === '-' || ev.key === '_' || ev.code === 'NumpadSubtract') {
      ev.preventDefault();
      if (getDesktopZoomLocked()) return;
      void stepDesktopZoom(-0.1);
    } else if (ev.key === '0' || ev.code === 'Numpad0') {
      ev.preventDefault();
      if (getDesktopZoomLocked()) return;
      void setDesktopZoom(1.0);
    }
  });
}

export function isDesktopTauriEnv(): boolean {
  return typeof window !== 'undefined' && typeof window.__TAURI_INTERNALS__?.invoke === 'function';
}

export function getDesktopAppInfo(): DesktopAppInfo | null {
  return cachedInfo;
}

export function desktopInvoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktopTauriEnv()) {
    return Promise.reject(new Error('Not running inside desktop native app'));
  }
  return window.__TAURI_INTERNALS__!.invoke<T>(cmd, args);
}

async function listenTauriEvent<T>(eventName: string, handler: (payload: T) => void): Promise<void> {
  const internals = window.__TAURI_INTERNALS__;
  if (!internals?.invoke || !internals?.transformCallback) return;
  const cbId = internals.transformCallback<{ payload: T }>((ev) => {
    if (ev && 'payload' in ev) {
      handler(ev.payload);
    }
  });
  await internals.invoke('plugin:event|listen', {
    event: eventName,
    target: { kind: 'Any' },
    handler: cbId,
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + step));
    for (let j = 0; j < sub.length; j++) {
      bin += String.fromCharCode(sub[j]);
    }
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function installDesktopFetchProxy(): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const origFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    // 1. Intercept `/api/model-proxy?id=...` and download directly via native Rust
    try {
      const u = new URL(rawUrl, window.location.origin);
      if (u.origin === window.location.origin && u.pathname === '/api/model-proxy') {
        const modelId = (u.searchParams.get('id') || '').trim();
        if (!modelId) {
          return new Response(JSON.stringify({ ok: false, error: 'Missing model id' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const buf = await desktopInvoke<ArrayBuffer>('desktop_download_official_model', { modelId });
        return new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(buf.byteLength),
          },
        });
      }

      // 2. Relay converter/auth/sync API requests through Rust to avoid WebView2 CORS blocks
      const apiBase = getSavedConvertApiUrl();
      if (apiBase && u.href.startsWith(apiBase)) {
        const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
        const hdrs: Record<string, string> = {};
        const srcHeaders = new Headers(
          init?.headers || (input instanceof Request ? input.headers : undefined),
        );
        srcHeaders.forEach((v, k) => {
          hdrs[k] = v;
        });

        let bodyB64: string | null = null;
        if (init?.body !== undefined && init?.body !== null) {
          if (typeof init.body === 'string') {
            bodyB64 = bytesToBase64(new TextEncoder().encode(init.body));
          } else if (init.body instanceof Uint8Array) {
            bodyB64 = bytesToBase64(init.body);
          } else if (init.body instanceof ArrayBuffer) {
            bodyB64 = bytesToBase64(new Uint8Array(init.body));
          } else if (init.body instanceof Blob) {
            bodyB64 = bytesToBase64(new Uint8Array(await init.body.arrayBuffer()));
          }
        }

        const resp = await desktopInvoke<{
          status: number;
          headers: Record<string, string>;
          bodyB64: string;
        }>('desktop_http_fetch', {
          url: u.href,
          method,
          headers: hdrs,
          bodyB64,
        });

        const bytes = base64ToBytes(resp.bodyB64);
        const respHeaders = new Headers();
        for (const [k, v] of Object.entries(resp.headers || {})) {
          try {
            respHeaders.set(k, v);
          } catch {
            // ignore forbidden headers
          }
        }
        return new Response(bytes.buffer as ArrayBuffer, {
          status: resp.status,
          headers: respHeaders,
        });
      }
    } catch (err) {
      // If native model-proxy or API relay explicitly failed, propagate as HTTP error
      if (rawUrl.includes('/api/model-proxy')) {
        return new Response(
          JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
          { status: 502, headers: { 'Content-Type': 'application/json' } },
        );
      }
    }

    return origFetch(input, init);
  };
}

export function registerDesktopAuthCallback(fn: (fragment: string) => void): void {
  authListener = fn;
  if (pendingDesktopAuth.trim()) {
    const p = pendingDesktopAuth.trim();
    pendingDesktopAuth = '';
    window.setTimeout(() => fn(p), 0);
  }
}

export function registerDesktopFileOpenCallback(
  fn: (payload: { name: string; content: string }) => void,
): void {
  fileOpenListener = fn;
  if (pendingDesktopFile) {
    const f = pendingDesktopFile;
    pendingDesktopFile = null;
    window.setTimeout(() => fn(f), 0);
  }
}

export async function initDesktopBridge(): Promise<void> {
  if (initialized || !isDesktopTauriEnv()) return;
  initialized = true;

  try {
    cachedInfo = await desktopInvoke<DesktopAppInfo>('desktop_get_app_info');
  } catch {
    cachedInfo = {
      versionName: '1.0.0',
      versionCode: 0,
      platform: 'windows',
      nativeEngine: true,
      mikiriNativeEngine: true,
      cpuIsa: 'CPU',
      logicalCores: 4,
    };
  }

  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.desktopApp = '1';
    if (getDesktopZoomLocked()) {
      document.documentElement.dataset.zoomLocked = '1';
    }
  }
  installDesktopFetchProxy();
  installDesktopZoomShortcuts();
  try {
    const saved = Number(localStorage.getItem(DESKTOP_ZOOM_KEY) || '1');
    if (Number.isFinite(saved) && saved >= DESKTOP_ZOOM_MIN && saved <= DESKTOP_ZOOM_MAX) {
      currentDesktopZoom = clampDesktopZoom(saved);
      if (Math.abs(currentDesktopZoom - 1.0) > 0.001) {
        void desktopInvoke<number>('desktop_set_zoom', { scale: currentDesktopZoom }).catch(() => {});
      }
    }
  } catch {
    // ignore
  }

  try {
    const pending = await desktopInvoke<string>('desktop_consume_pending_auth');
    if (pending && pending.trim()) {
      pendingDesktopAuth = pending.trim();
    }
  } catch {
    // ignore
  }

  try {
    const pendingFile = await desktopInvoke<{ name?: string; content?: string } | null>(
      'desktop_consume_pending_file',
    );
    if (pendingFile?.content) {
      pendingDesktopFile = {
        name: String(pendingFile.name || 'opened_paipu.jsonl'),
        content: String(pendingFile.content),
      };
    }
  } catch {
    // ignore
  }

  try {
    await listenTauriEvent<{ cbId: string; completed: number; total: number; detail: string }>(
      'paipu-native-progress',
      (ev) => {
        if (window.__paipuNativeProgress) {
          window.__paipuNativeProgress(ev.cbId, JSON.stringify(ev));
        }
      },
    );
    await listenTauriEvent<{ cbId: string; roundIdx: number; seat: number; steps: unknown[] }>(
      'paipu-native-chunk',
      (ev) => {
        if (window.__paipuNativeChunk) {
          window.__paipuNativeChunk(ev.cbId, JSON.stringify(ev));
        }
      },
    );
    await listenTauriEvent<string>('paipu-native-auth', (payload) => {
      if (!payload || !payload.trim()) return;
      if (authListener) {
        authListener(payload.trim());
      } else {
        pendingDesktopAuth = payload.trim();
      }
    });
    await listenTauriEvent<{ name?: string; content?: string }>('paipu-native-open-file', (payload) => {
      if (!payload?.content) return;
      const item = {
        name: String(payload.name || 'opened_paipu.jsonl'),
        content: String(payload.content),
      };
      if (fileOpenListener) {
        fileOpenListener(item);
      } else {
        pendingDesktopFile = item;
      }
    });
  } catch {
    // ignore
  }
}
