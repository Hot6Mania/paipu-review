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

export type DesktopPlatform = 'windows' | 'macos' | 'linux';

export interface DesktopAppInfo {
  versionName: string;
  versionCode: number;
  platform: DesktopPlatform;
  arch?: string;
  nativeEngine: boolean;
  mikiriNativeEngine: boolean;
  storeBuild?: boolean;
  selfUpdateEnabled?: boolean;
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
const DESKTOP_RES_KEY = 'pr_desktop_res_v1';
const DESKTOP_ASPECT_LOCK_KEY = 'pr_desktop_aspect_lock_v1';
const DESKTOP_ASPECT_RATIO_KEY = 'pr_desktop_aspect_ratio_v1';
const DESKTOP_ZOOM_MIN = 0.6;
const DESKTOP_ZOOM_MAX = 1.6;
let currentDesktopZoom = 1.0;
const zoomListeners = new Set<(scale: number) => void>();
let currentDesktopFullscreen = false;
const fullscreenListeners = new Set<(enabled: boolean) => void>();

function applyDesktopFullscreenState(enabled: boolean): void {
  const next = Boolean(enabled);
  currentDesktopFullscreen = next;
  if (typeof document !== 'undefined' && document.documentElement) {
    if (next) document.documentElement.dataset.desktopFullscreen = '1';
    else delete document.documentElement.dataset.desktopFullscreen;
  }
  for (const fn of fullscreenListeners) {
    try {
      fn(next);
    } catch {
      // ignore
    }
  }
}

export function getDesktopFullscreen(): boolean {
  return currentDesktopFullscreen;
}

export function subscribeDesktopFullscreen(fn: (enabled: boolean) => void): () => void {
  fullscreenListeners.add(fn);
  return () => {
    fullscreenListeners.delete(fn);
  };
}

export async function setDesktopFullscreen(enabled: boolean): Promise<boolean> {
  const target = Boolean(enabled);
  if (!isDesktopTauriEnv()) {
    applyDesktopFullscreenState(target);
    return target;
  }
  try {
    const applied = await desktopInvoke<boolean>('desktop_set_fullscreen', { enabled: target });
    applyDesktopFullscreenState(applied);
    return applied;
  } catch {
    return currentDesktopFullscreen;
  }
}

export function toggleDesktopFullscreen(): Promise<boolean> {
  return setDesktopFullscreen(!currentDesktopFullscreen);
}

export type DesktopAspectRatioKey = '16:9' | '16:10' | '4:3' | '21:9' | '1:1';

export interface DesktopResolutionPreset {
  id: string;
  label: string;
  ratio: DesktopAspectRatioKey;
  width: number;
  height: number;
}

export const DESKTOP_ASPECT_RATIOS: Record<DesktopAspectRatioKey, number> = {
  '16:9': 16 / 9,
  '16:10': 16 / 10,
  '4:3': 4 / 3,
  '21:9': 21 / 9,
  '1:1': 1,
};

export const DESKTOP_RESOLUTION_PRESETS: DesktopResolutionPreset[] = [
  { id: '1280x720', label: '1280×720 (HD)', ratio: '16:9', width: 1280, height: 720 },
  { id: '1366x768', label: '1366×768', ratio: '16:9', width: 1366, height: 768 },
  { id: '1600x900', label: '1600×900 (HD+)', ratio: '16:9', width: 1600, height: 900 },
  { id: '1920x1080', label: '1920×1080 (FHD)', ratio: '16:9', width: 1920, height: 1080 },
  { id: '2560x1440', label: '2560×1440 (QHD)', ratio: '16:9', width: 2560, height: 1440 },
  { id: '3840x2160', label: '3840×2160 (4K)', ratio: '16:9', width: 3840, height: 2160 },
  { id: '1280x800', label: '1280×800', ratio: '16:10', width: 1280, height: 800 },
  { id: '1440x900', label: '1440×900', ratio: '16:10', width: 1440, height: 900 },
  { id: '1920x1200', label: '1920×1200 (WUXGA)', ratio: '16:10', width: 1920, height: 1200 },
  { id: '2560x1600', label: '2560×1600', ratio: '16:10', width: 2560, height: 1600 },
  { id: '1024x768', label: '1024×768 (XGA)', ratio: '4:3', width: 1024, height: 768 },
  { id: '1280x960', label: '1280×960', ratio: '4:3', width: 1280, height: 960 },
  { id: '1600x1200', label: '1600×1200 (UXGA)', ratio: '4:3', width: 1600, height: 1200 },
  { id: '2560x1080', label: '2560×1080', ratio: '21:9', width: 2560, height: 1080 },
  { id: '3440x1440', label: '3440×1440', ratio: '21:9', width: 3440, height: 1440 },
  { id: '1080x1080', label: '1080×1080', ratio: '1:1', width: 1080, height: 1080 },
];

export function getDesktopResolutionId(): string {
  try {
    return localStorage.getItem(DESKTOP_RES_KEY) || '';
  } catch {
    return '';
  }
}

export function getDesktopAspectRatioKey(): DesktopAspectRatioKey {
  try {
    const raw = localStorage.getItem(DESKTOP_ASPECT_RATIO_KEY) as DesktopAspectRatioKey | null;
    if (raw && raw in DESKTOP_ASPECT_RATIOS) return raw;
  } catch {
    // ignore
  }
  return '16:9';
}

export function getDesktopAspectLocked(): boolean {
  try {
    return localStorage.getItem(DESKTOP_ASPECT_LOCK_KEY) === '1';
  } catch {
    return false;
  }
}

export async function setDesktopAspectLock(
  locked: boolean,
  ratioKey?: DesktopAspectRatioKey,
): Promise<void> {
  const key = ratioKey ?? getDesktopAspectRatioKey();
  try {
    localStorage.setItem(DESKTOP_ASPECT_RATIO_KEY, key);
    if (locked) localStorage.setItem(DESKTOP_ASPECT_LOCK_KEY, '1');
    else localStorage.removeItem(DESKTOP_ASPECT_LOCK_KEY);
  } catch {
    // ignore
  }
  if (isDesktopTauriEnv()) {
    try {
      await desktopInvoke('desktop_set_aspect_lock', {
        ratio: locked ? DESKTOP_ASPECT_RATIOS[key] : null,
      });
    } catch {
      // ignore
    }
  }
}

export async function setDesktopWindowResolution(
  preset: DesktopResolutionPreset,
): Promise<[number, number] | null> {
  try {
    localStorage.setItem(DESKTOP_RES_KEY, preset.id);
    localStorage.setItem(DESKTOP_ASPECT_RATIO_KEY, preset.ratio);
  } catch {
    // ignore
  }
  if (!isDesktopTauriEnv()) return null;
  try {
    const applied = await desktopInvoke<[number, number]>('desktop_set_window_size', {
      width: preset.width,
      height: preset.height,
    });
    applyDesktopFullscreenState(false);
    if (getDesktopAspectLocked()) {
      await desktopInvoke('desktop_set_aspect_lock', {
        ratio: DESKTOP_ASPECT_RATIOS[preset.ratio],
      });
    }
    return applied;
  } catch {
    return null;
  }
}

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
      if (!ev.ctrlKey && !ev.metaKey) return;
      ev.preventDefault();
      if (getDesktopZoomLocked()) return;
      const dir = ev.deltaY < 0 ? 1 : -1;
      void stepDesktopZoom(dir * 0.05);
    },
    { passive: false },
  );
  window.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'F11' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      void toggleDesktopFullscreen();
      return;
    }
    if (ev.altKey && ev.key === 'Enter' && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
      const tag = (ev.target as HTMLElement | null)?.tagName || '';
      const editable = (ev.target as HTMLElement | null)?.isContentEditable;
      if (!editable && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
        ev.preventDefault();
        void toggleDesktopFullscreen();
        return;
      }
    }
    if ((!ev.ctrlKey && !ev.metaKey) || ev.altKey) return;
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

export function detectFallbackDesktopPlatform(): DesktopPlatform {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    if (/Macintosh|Mac OS X/i.test(ua)) return 'macos';
    if (/Linux/i.test(ua) && !/Android/i.test(ua)) return 'linux';
  }
  return 'windows';
}

export function getDesktopPlatform(): DesktopPlatform {
  const p = cachedInfo?.platform;
  if (p === 'macos' || p === 'linux' || p === 'windows') return p;
  return detectFallbackDesktopPlatform();
}

export function getDesktopPlatformLabel(platform: DesktopPlatform = getDesktopPlatform()): string {
  if (platform === 'macos') return 'macOS App';
  if (platform === 'linux') return 'Linux App';
  return 'Windows App';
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

/**
 * Read plain text directly from the Windows native clipboard (bypasses WebView2's
 * `navigator.clipboard.readText()` focus & permission restrictions when restoring
 * from minimized state). Returns `null` when unavailable so callers can fall back.
 */
export async function readDesktopClipboardText(maxChars?: number): Promise<string | null> {
  if (!isDesktopTauriEnv()) return null;
  try {
    const res = await desktopInvoke<string | null>(
      'desktop_read_clipboard_text',
      maxChars != null ? { maxChars } : {},
    );
    return typeof res === 'string' ? res : null;
  } catch {
    return null;
  }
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

export function matchesApiUrl(u: URL, apiBase: string): boolean {
  if (!apiBase || u.username || u.password || u.hash) return false;
  const base = new URL(apiBase);
  return u.origin === base.origin && u.pathname.startsWith(base.pathname.replace(/\/+$/, '') + '/api/');
}

/**
 * Resolves an anchor/popup href to an external `http://` or `https://` URL that should be
 * opened via the OS default browser in the Windows Tauri desktop shell, or `null` if it
 * should remain inside the WebView (e.g. same-origin routes, `#` hashes, `mailto:`, `javascript:`).
 */
export function resolveDesktopExternalUrl(
  rawHref: string | null | undefined,
  baseHref: string,
): string | null {
  const trimmed = String(rawHref || '').trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  try {
    const target = new URL(trimmed, baseHref);
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return null;
    const base = new URL(baseHref);
    if (target.origin === base.origin) return null;
    return target.href;
  } catch {
    return null;
  }
}

function installDesktopExternalLinkHandler(): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  document.addEventListener('click', (ev: MouseEvent) => {
    if (ev.defaultPrevented || ev.button !== 0) return;
    const target = ev.target as Element | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor) return;
    const rawHref = anchor.getAttribute('href');
    const externalUrl = resolveDesktopExternalUrl(rawHref, window.location.href);
    if (!externalUrl) return;
    if (anchor.target === '_blank' || !rawHref?.startsWith('/')) {
      ev.preventDefault();
      void desktopInvoke('desktop_open_external_url', { url: externalUrl }).catch(() => {});
    }
  });

  if (typeof window.open === 'function') {
    const origOpen = window.open.bind(window);
    window.open = ((url?: string | URL, target?: string, features?: string) => {
      const raw = typeof url === 'string' ? url : url instanceof URL ? url.href : '';
      const externalUrl = resolveDesktopExternalUrl(raw, window.location.href);
      if (externalUrl) {
        void desktopInvoke('desktop_open_external_url', { url: externalUrl }).catch(() => {});
        return null;
      }
      return origOpen(url, target, features);
    }) as typeof window.open;
  }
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

    let nativeRequest = false;
    // 1. Intercept `/api/model-proxy?id=...` and download directly via native Rust
    try {
      const u = new URL(rawUrl, window.location.origin);
      if (u.origin === window.location.origin && u.pathname === '/api/model-proxy') {
        const modelId = u.searchParams.getAll('id').length === 1 ? u.searchParams.get('id') : null;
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
      const health = u.pathname.endsWith('/api/health') && !u.search && !u.hash && !u.username && !u.password &&
        typeof input === 'string' && init?.method === 'GET' && init.credentials === 'omit' && !init.headers && !init.body;
      if (matchesApiUrl(u, apiBase) || health) {
        nativeRequest = true;
        const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
        const hdrs: Record<string, string> = {};
        const srcHeaders = new Headers(
          init?.headers || (input instanceof Request ? input.headers : undefined),
        );
        srcHeaders.forEach((v, k) => {
          hdrs[k] = v;
        });

        const request = new Request(input, init);
        const length = Number(request.headers.get('content-length') || 0);
        const cap = 32 * 1024 * 1024;
        if (length > cap) throw new Error('요청 크기 초과');
        request.signal.throwIfAborted();
        const bytesIn = request.body ? new Uint8Array(await request.arrayBuffer()) : null;
        if (bytesIn && bytesIn.byteLength > cap) throw new Error('요청 크기 초과');
        const bodyB64 = bytesIn ? bytesToBase64(bytesIn) : null;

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

        request.signal.throwIfAborted();
        const noBody = method === 'HEAD' || [204, 205, 304].includes(resp.status);
        const bytes = noBody ? null : base64ToBytes(resp.bodyB64).buffer as ArrayBuffer;
        const respHeaders = new Headers();
        for (const [k, v] of Object.entries(resp.headers || {})) {
          try {
            respHeaders.set(k, v);
          } catch {
            // ignore forbidden headers
          }
        }
        return new Response(bytes, {
          status: resp.status,
          headers: respHeaders,
        });
      }
    } catch (err) {
      if (nativeRequest) throw err; // A native write may already have completed.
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
      platform: detectFallbackDesktopPlatform(),
      nativeEngine: true,
      mikiriNativeEngine: true,
      cpuIsa: 'CPU',
      logicalCores: 4,
    };
  }

  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.desktopApp = '1';
    document.documentElement.dataset.desktopPlatform = getDesktopPlatform();
    if (getDesktopZoomLocked()) {
      document.documentElement.dataset.zoomLocked = '1';
    }
  }
  installDesktopFetchProxy();
  installDesktopExternalLinkHandler();
  installDesktopZoomShortcuts();
  try {
    const saved = Number(localStorage.getItem(DESKTOP_ZOOM_KEY) || '1');
    if (Number.isFinite(saved) && saved >= DESKTOP_ZOOM_MIN && saved <= DESKTOP_ZOOM_MAX) {
      currentDesktopZoom = clampDesktopZoom(saved);
      if (Math.abs(currentDesktopZoom - 1.0) > 0.001) {
        void desktopInvoke<number>('desktop_set_zoom', { scale: currentDesktopZoom }).catch(() => {});
      }
    }
    if (getDesktopAspectLocked()) {
      const rKey = getDesktopAspectRatioKey();
      void desktopInvoke('desktop_set_aspect_lock', {
        ratio: DESKTOP_ASPECT_RATIOS[rKey],
      }).catch(() => {});
    }
  } catch {
    // ignore
  }

  // Event payloads contain no credentials or documents. Rust transfers each item via take().
  const drainAuth = async () => {
    const value = await desktopInvoke<string>('desktop_consume_pending_auth').catch(() => '');
    if (!value) return;
    if (authListener) authListener(value);
    else pendingDesktopAuth = value;
  };
  const drainFile = async () => {
    const item = await desktopInvoke<{ name: string; content: string } | null>(
      'desktop_consume_pending_file',
    ).catch(() => null);
    if (typeof item?.name !== 'string' || typeof item.content !== 'string' || !item.content) return;
    if (fileOpenListener) fileOpenListener(item);
    else pendingDesktopFile = item;
  };
  await listenTauriEvent('paipu-native-auth', () => void drainAuth()).catch(() => {});
  await listenTauriEvent('paipu-native-open-file', () => void drainFile()).catch(() => {});
  await listenTauriEvent('paipu-native-focus', () => {
    window.__paipuOnNativeFocus?.();
  }).catch(() => {});
  await listenTauriEvent<boolean>('paipu-native-fullscreen', (enabled) => {
    applyDesktopFullscreenState(Boolean(enabled));
  }).catch(() => {});
  try {
    const initialFs = await desktopInvoke<boolean>('desktop_get_fullscreen');
    applyDesktopFullscreenState(Boolean(initialFs));
  } catch {
    // ignore
  }
  await Promise.all([drainAuth(), drainFile()]);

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
  } catch {
    // ignore
  }
}
