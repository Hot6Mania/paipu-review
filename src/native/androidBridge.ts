/**
 * Native Android App Bridge (`window.PaipuAndroid`).
 *
 * Completely no-op on normal desktop/mobile browsers. When running inside the
 * native Android APK (`dev.paipureview.app`):
 *  - Accelerates Prism & PxR reviews via ARM64 native Rust JNI (3~6x faster than WASM)
 *    inside an Android Foreground Service with WakeLock + progress notification.
 *  - Keeps Foreground Service + WakeLock alive during Miai WebGPU/WASM runs.
 *  - Handles Discord / GitHub OAuth via Chrome Custom Tabs + `paipureview://auth` deep-link.
 *  - Checks & installs GitHub Releases APK updates without any app store.
 */

import { sha256Hex } from '../storage/modelVault.ts';
import type { ReviewDecision } from '../engines/types.ts';
import type { StepAnalysisResult } from '../engines/mikiri/worker_protocol.ts';
import type { NativeUpdateReleaseEntry } from './updateNotes.ts';
import {
  desktopInvoke,
  getDesktopAppInfo,
  getDesktopPlatform,
  getDesktopPlatformLabel,
  isDesktopTauriEnv,
  registerDesktopAuthCallback,
  type DesktopPlatform,
} from './desktopBridge.ts';

export type { NativeUpdateReleaseEntry } from './updateNotes.ts';
export { getDesktopPlatform, getDesktopPlatformLabel, type DesktopPlatform };

interface PaipuAndroidBridge {
  getAppInfo(): string;
  openOAuth(authUrl: string): void;
  setPlayFullscreen?(enabled: boolean): void;
  readClipboardText?(): string;
  saveDownloadFile?(filename: string, content: string): string;
  hasOverlayPermission?(): boolean;
  requestOverlayPermission?(): void;
  setFloatingBubbleEnabled?(enabled: boolean): boolean;
  isFloatingBubbleRunning?(): boolean;
  setAppTheme?(theme: string): void;
  updateFloatingBubble?(
    state: string,
    progress: number,
    queueCount: number,
    detail: string,
    doneLabel: string,
  ): void;
  consumePendingAuth?(): string;
  startBackgroundService(title: string, detail: string): void;
  updateBackgroundService(title: string, detail: string, progress: number, max: number): void;
  stopBackgroundService(): void;
  notifyReviewComplete?(title: string, detail: string): void;
  verifyNativeModel?(modelId: string, expectedSize: number, expectedSha256: string): boolean;
  writeModelChunk(modelId: string, base64Chunk: string, append: boolean): boolean;
  deleteNativeModel(modelId: string): void;
  runNativeReview(
    callbackId: string,
    engine: string,
    modelId: string,
    modelJson: string,
    roundsJson: string,
  ): void;
  runNativeMiaiReview?(
    callbackId: string,
    modelId: string,
    bot: string,
    eastOnly: boolean,
    topK: number,
    seatsJson: string,
    roundsJson: string,
  ): void;
  runNativeMiaiWhatIf?(
    callbackId: string,
    modelId: string,
    seat: number,
    eastOnly: boolean,
    bot: string,
    topK: number,
    eventsJson: string,
  ): void;
  checkForUpdate(callbackId: string): void;
  downloadAndInstallUpdate(callbackId: string, apkUrl: string, version: string): void;
  downloadAndApplyOtaUpdate?(callbackId: string, otaUrl: string, version: string): void;
  markWebBootHealthy?(): void;
  getUpdateDownloadState?(): string;
  launchPendingUpdateInstall?(callbackId: string): void;
}

declare global {
  interface Window {
    PaipuAndroid?: PaipuAndroidBridge;
    __paipuNativeResolve?: (cbId: string, jsonStr: string) => void;
    __paipuNativeProgress?: (cbId: string, jsonStr: string) => void;
    __paipuNativeChunk?: (cbId: string, jsonStr: string) => void;
    __paipuOnNativeAuth?: (fragment: string) => void;
    __paipuOnNativeFocus?: () => void;
    __paipuOnAndroidBack?: () => 'handled' | 'root';
    __paipuOnBubblePaipu?: (url: string) => void;
    __paipuOnBubbleClosed?: () => void;
    __paipuNativeUpdateState?: (jsonStr: string) => void;
  }
}

export interface AndroidAppInfo {
  versionName: string;
  versionCode: number;
  platform?: 'android' | 'windows' | 'macos' | 'linux';
  arch?: string;
  nativeEngine: boolean;
  mikiriNativeEngine?: boolean;
  storeBuild?: boolean;
  selfUpdateEnabled?: boolean;
  cpuIsa?: string;
  logicalCores?: number;
}

export interface NativeUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  apkUrl: string;
  updateKind?: 'ota' | 'apk';
  otaUrl?: string;
  releaseNotes: string;
  releases?: NativeUpdateReleaseEntry[];
}

export interface NativeUpdateDownloadState {
  state: 'idle' | 'downloading' | 'applying' | 'ready' | 'error';
  version: string;
  progress: number;
  error: string;
  ready: boolean;
  kind?: 'ota' | 'apk';
}

const updateStateListeners = new Set<(state: NativeUpdateDownloadState) => void>();
const nativeFocusListeners = new Set<() => void>();

function parseUpdateDownloadState(raw: string): NativeUpdateDownloadState | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const st = String(obj.state || 'idle');
    const state: NativeUpdateDownloadState['state'] =
      st === 'downloading' || st === 'applying' || st === 'ready' || st === 'error' ? st : 'idle';
    const rawKind = String(obj.kind || '');
    return {
      state,
      version: String(obj.version || ''),
      progress: Math.max(0, Math.min(100, Number(obj.progress || 0))),
      error: String(obj.error || ''),
      ready: Boolean(obj.ready),
      kind: rawKind === 'ota' ? 'ota' : rawKind === 'apk' ? 'apk' : undefined,
    };
  } catch {
    return null;
  }
}

let nextCbId = 1;
const pendingCbs = new Map<
  string,
  {
    resolve: (v: Record<string, unknown>) => void;
    reject: (e: Error) => void;
    onProgress?: (p: { completed: number; total: number; detail: string }) => void;
    onChunk?: (chunk: Record<string, unknown>) => void;
  }
>();

function ensureNativeGlobals(): void {
  if (typeof window === 'undefined') return;
  if (!window.__paipuNativeResolve) {
    window.__paipuNativeResolve = (cbId: string, jsonStr: string) => {
      const entry = pendingCbs.get(cbId);
      if (!entry) return;
      pendingCbs.delete(cbId);
      try {
        const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
        if (parsed.ok) entry.resolve(parsed);
        else entry.reject(new Error(String(parsed.error || '네이티브 실행 오류')));
      } catch (err) {
        entry.reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
  }
  if (!window.__paipuNativeProgress) {
    window.__paipuNativeProgress = (cbId: string, jsonStr: string) => {
      const entry = pendingCbs.get(cbId);
      if (!entry?.onProgress) return;
      try {
        const p = JSON.parse(jsonStr) as { completed: number; total: number; detail: string };
        entry.onProgress(p);
      } catch {
        // ignore
      }
    };
  }
  if (!window.__paipuNativeChunk) {
    window.__paipuNativeChunk = (cbId: string, jsonStr: string) => {
      const entry = pendingCbs.get(cbId);
      if (!entry?.onChunk) return;
      try {
        const chunk = JSON.parse(jsonStr) as Record<string, unknown>;
        entry.onChunk(chunk);
      } catch {
        // ignore
      }
    };
  }
  if (!window.__paipuNativeUpdateState) {
    window.__paipuNativeUpdateState = (jsonStr: string) => {
      const parsed = parseUpdateDownloadState(jsonStr);
      if (!parsed) return;
      for (const listener of updateStateListeners) {
        try {
          listener(parsed);
        } catch {
          // ignore
        }
      }
    };
  }
}

export function isAndroidNativeApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.PaipuAndroid);
}

export function syncNativeAppTheme(theme: 'light' | 'dark'): void {
  try {
    window.PaipuAndroid?.setAppTheme?.(theme);
  } catch {
    // ignore
  }
}

export function isDesktopNativeApp(): boolean {
  return isDesktopTauriEnv();
}

export function isNativeApp(): boolean {
  return isAndroidNativeApp() || isDesktopNativeApp();
}

export function isMobileDevice(): boolean {
  if (isAndroidNativeApp()) return true;
  if (isDesktopNativeApp()) return false;
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  if (nav.userAgentData?.mobile === true) return true;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
    return true;
  }
  // iPadOS 13+ desktop-mode Safari reports MacIntel with multi-touch (> 1)
  if (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1) {
    return true;
  }
  return false;
}

export function isSelfUpdateEnabled(): boolean {
  if (!isNativeApp()) return false;
  const info = getAndroidAppInfo();
  if (!info) return true;
  if (info.storeBuild === true || info.selfUpdateEnabled === false) return false;
  return true;
}

export function isNativeEngineAvailable(): boolean {
  if (isDesktopNativeApp()) {
    return Boolean(getDesktopAppInfo()?.nativeEngine ?? true);
  }
  return isAndroidNativeApp() && Boolean(getAndroidAppInfo()?.nativeEngine);
}

export function isNativeMikiriAvailable(): boolean {
  if (isDesktopNativeApp()) {
    return Boolean(getDesktopAppInfo()?.mikiriNativeEngine ?? true);
  }
  if (!isAndroidNativeApp()) return false;
  const bridge = window.PaipuAndroid;
  if (typeof bridge?.runNativeMiaiReview !== 'function') return false;
  return Boolean(getAndroidAppInfo()?.mikiriNativeEngine);
}

export function getAndroidAppInfo(): AndroidAppInfo | null {
  if (isDesktopNativeApp()) {
    return getDesktopAppInfo();
  }
  if (!isAndroidNativeApp()) return null;
  try {
    const info = JSON.parse(window.PaipuAndroid!.getAppInfo()) as AndroidAppInfo;
    return { platform: 'android', ...info };
  } catch {
    return null;
  }
}

export function registerNativeAuthHandler(onFragment: (fragment: string) => void): void {
  if (typeof window === 'undefined') return;
  window.__paipuOnNativeAuth = onFragment;
  if (isDesktopNativeApp()) {
    registerDesktopAuthCallback(onFragment);
    return;
  }
  try {
    const pending = window.PaipuAndroid?.consumePendingAuth?.() || '';
    if (pending.trim()) {
      window.setTimeout(() => onFragment(pending.trim()), 0);
    }
  } catch {
    // ignore
  }
}

export function openNativeOAuthUrl(authUrl: string): boolean {
  if (isDesktopNativeApp()) {
    void desktopInvoke('desktop_open_external_url', { url: authUrl });
    return true;
  }
  if (!isAndroidNativeApp()) return false;
  window.PaipuAndroid!.openOAuth(authUrl);
  return true;
}

export function setNativePlayFullscreen(enabled: boolean): boolean {
  if (!isAndroidNativeApp()) return false;
  try {
    if (typeof window.PaipuAndroid?.setPlayFullscreen === 'function') {
      window.PaipuAndroid.setPlayFullscreen(enabled);
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Read text from Android's native ClipboardManager (bypasses Android WebView's
 * blocked `navigator.clipboard.readText()` permission). Returns `null` when
 * the native bridge method is unavailable so callers can fall back to Web API.
 */
export function readNativeClipboardText(): string | null {
  if (!isAndroidNativeApp()) return null;
  try {
    if (typeof window.PaipuAndroid?.readClipboardText === 'function') {
      return String(window.PaipuAndroid.readClipboardText() || '');
    }
  } catch {
    // ignore
  }
  return null;
}

export function registerNativeFocusHandler(cb: () => void): () => void {
  nativeFocusListeners.add(cb);
  if (typeof window !== 'undefined' && !window.__paipuOnNativeFocus) {
    window.__paipuOnNativeFocus = () => {
      for (const listener of nativeFocusListeners) {
        try {
          listener();
        } catch {
          // ignore
        }
      }
    };
  }
  return () => {
    nativeFocusListeners.delete(cb);
  };
}

export function registerNativeBackHandler(cb: () => 'handled' | 'root'): void {
  if (typeof window === 'undefined') return;
  window.__paipuOnAndroidBack = cb;
}

const FLOATING_BUBBLE_PREF_KEY = 'pr_android_floating_bubble_v1';

export function isFloatingBubbleSupported(): boolean {
  return (
    isAndroidNativeApp() &&
    typeof window.PaipuAndroid?.setFloatingBubbleEnabled === 'function'
  );
}

/** Default OFF (`false`) unless explicitly turned on by the user in Settings. */
export function getFloatingBubblePref(): boolean {
  try {
    return localStorage.getItem(FLOATING_BUBBLE_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

export function setFloatingBubblePref(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(FLOATING_BUBBLE_PREF_KEY, '1');
    else localStorage.removeItem(FLOATING_BUBBLE_PREF_KEY);
  } catch {
    // ignore
  }
}

export function hasNativeOverlayPermission(): boolean {
  if (!isAndroidNativeApp()) return false;
  try {
    return Boolean(window.PaipuAndroid?.hasOverlayPermission?.());
  } catch {
    return false;
  }
}

export function requestNativeOverlayPermission(): void {
  if (!isAndroidNativeApp()) return;
  try {
    window.PaipuAndroid?.requestOverlayPermission?.();
  } catch {
    // ignore
  }
}

export function setNativeFloatingBubbleEnabled(enabled: boolean): boolean {
  if (!isFloatingBubbleSupported()) return false;
  try {
    return Boolean(window.PaipuAndroid?.setFloatingBubbleEnabled?.(enabled));
  } catch {
    return false;
  }
}

export function isNativeFloatingBubbleRunning(): boolean {
  if (!isFloatingBubbleSupported()) return false;
  try {
    return Boolean(window.PaipuAndroid?.isFloatingBubbleRunning?.());
  } catch {
    return false;
  }
}

export function updateNativeFloatingBubble(opts: {
  state: 'idle' | 'converting' | 'reviewing' | 'done' | 'error';
  progress?: number;
  queueCount?: number;
  detail?: string;
  doneLabel?: string;
}): void {
  if (!isFloatingBubbleSupported()) return;
  try {
    window.PaipuAndroid?.updateFloatingBubble?.(
      opts.state,
      Math.max(0, Math.min(100, Math.round(opts.progress ?? 0))),
      Math.max(0, Math.round(opts.queueCount ?? 0)),
      opts.detail ?? '',
      opts.doneLabel ?? '',
    );
  } catch {
    // ignore
  }
}

export function registerNativeBubbleHandlers(handlers: {
  onEnqueue: (url: string) => void;
  onClosedByUser: () => void;
}): void {
  if (typeof window === 'undefined') return;
  window.__paipuOnBubblePaipu = (url: string) => {
    const clean = String(url || '').trim();
    if (!clean) return;
    try {
      handlers.onEnqueue(clean);
    } catch {
      // ignore
    }
  };
  window.__paipuOnBubbleClosed = () => {
    setFloatingBubblePref(false);
    try {
      handlers.onClosedByUser();
    } catch {
      // ignore
    }
  };
}

export function startNativeBackgroundTask(title: string, detail: string): void {
  if (!isAndroidNativeApp()) return;
  try {
    window.PaipuAndroid!.startBackgroundService(title, detail);
  } catch {
    // ignore
  }
}

export function updateNativeBackgroundTask(title: string, detail: string, completed: number, total: number): void {
  if (!isAndroidNativeApp()) return;
  try {
    window.PaipuAndroid!.updateBackgroundService(title, detail, completed, total);
  } catch {
    // ignore
  }
}

export function stopNativeBackgroundTask(): void {
  if (!isAndroidNativeApp()) return;
  try {
    window.PaipuAndroid!.stopBackgroundService();
  } catch {
    // ignore
  }
}

export function notifyNativeReviewComplete(title: string, detail: string): void {
  if (!isAndroidNativeApp()) return;
  try {
    if (typeof window.PaipuAndroid?.notifyReviewComplete === 'function') {
      window.PaipuAndroid.notifyReviewComplete(title, detail);
    } else {
      window.PaipuAndroid?.stopBackgroundService();
    }
  } catch {
    // ignore
  }
}

/**
 * Mirror a model blob into native app local storage (`models/<id>.bin`) in chunks
 * so native Rust/C++ engines can load it directly from disk with zero JS heap duplication.
 */
export async function ensureNativeModelFile(modelId: string, bytes: Uint8Array): Promise<boolean> {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(modelId) || modelId.includes('..') ||
      bytes.byteLength === 0 || bytes.byteLength > 256 * 1024 * 1024) return false;
  if (isDesktopNativeApp()) {
    const expectedSha256 = await sha256Hex(bytes);
    const check = () => desktopInvoke<boolean>('desktop_has_native_model', {
      modelId, expectedSize: bytes.byteLength, expectedSha256,
    });
    if (await check()) return true;

    const CHUNK = 768 * 1024;
    for (let off = 0; off < bytes.byteLength; off += CHUNK) {
      const slice = bytes.subarray(off, Math.min(bytes.byteLength, off + CHUNK));
      let bin = '';
      for (let i = 0; i < slice.length; i++) bin += String.fromCharCode(slice[i]);
      const ok = await desktopInvoke<boolean>('desktop_write_model_chunk', {
        modelId,
        base64Chunk: btoa(bin),
        append: off > 0,
      });
      if (!ok) return false;
    }
    return check();
  }

  if (!isAndroidNativeApp()) return false;
  const bridge = window.PaipuAndroid!;
  if (typeof bridge.verifyNativeModel !== 'function') return false;
  const expected = await sha256Hex(bytes);
  if (bridge.verifyNativeModel(modelId, bytes.byteLength, expected)) return true;

  const CHUNK = 384 * 1024; // 384 KB raw -> 512 KB base64
  for (let off = 0; off < bytes.byteLength; off += CHUNK) {
    const slice = bytes.subarray(off, Math.min(bytes.byteLength, off + CHUNK));
    let bin = '';
    for (let i = 0; i < slice.length; i++) bin += String.fromCharCode(slice[i]);
    const ok = bridge.writeModelChunk(modelId, btoa(bin), off > 0);
    if (!ok) return false;
  }
  return bridge.verifyNativeModel(modelId, bytes.byteLength, expected);
}

export async function runNativeAndroidReview(opts: {
  engine: 'prism' | 'pxr';
  modelId: string;
  modelJson?: Record<string, unknown>;
  weightsBytes: Uint8Array;
  roundsReq: Array<{ events: unknown[]; seats: number[]; east_only: boolean; round_no: number }>;
  onProgress?: (p: { completed: number; total: number; detail: string }) => void;
}): Promise<ReviewDecision[][]> {
  ensureNativeGlobals();
  if (!isNativeApp()) {
    throw new Error('Not running inside native app');
  }
  const synced = await ensureNativeModelFile(opts.modelId, opts.weightsBytes);
  if (!synced) {
    throw new Error('네이티브 저장소에 모델 파일을 준비하지 못했습니다.');
  }
  const cbId = `rev_${nextCbId++}`;

  if (isDesktopNativeApp()) {
    pendingCbs.set(cbId, {
      resolve: () => {},
      reject: () => {},
      onProgress: opts.onProgress,
    });
    try {
      const data = await desktopInvoke<{ ok: boolean; rounds?: ReviewDecision[][] }>(
        'desktop_run_native_review',
        {
          cbId,
          engine: opts.engine,
          modelId: opts.modelId,
          modelJson: JSON.stringify(opts.modelJson ?? {}),
          roundsJson: JSON.stringify(opts.roundsReq),
        },
      );
      return data.rounds || [];
    } finally {
      pendingCbs.delete(cbId);
    }
  }

  return new Promise((resolve, reject) => {
    pendingCbs.set(cbId, {
      resolve: (data) => resolve((data.rounds as ReviewDecision[][]) || []),
      reject,
      onProgress: opts.onProgress,
    });
    window.PaipuAndroid!.runNativeReview(
      cbId,
      opts.engine,
      opts.modelId,
      JSON.stringify(opts.modelJson ?? {}),
      JSON.stringify(opts.roundsReq),
    );
  });
}

export interface NativeMiaiRoundStep {
  ev_idx: number;
  step: StepAnalysisResult;
}

export async function runNativeAndroidMiaiReview(opts: {
  modelId: string;
  modelBytes: Uint8Array;
  bot: string;
  eastOnly: boolean;
  topK?: number;
  seats: number[];
  roundsEvents: unknown[][];
  onChunk: (chunk: { roundIdx: number; seat: number; steps: NativeMiaiRoundStep[] }) => void;
  onProgress?: (p: { completed: number; total: number; detail: string }) => void;
}): Promise<{ threads: number; isa?: string }> {
  ensureNativeGlobals();
  if (!isNativeMikiriAvailable()) {
    throw new Error('Native Mikiri engine is not available');
  }
  const synced = await ensureNativeModelFile(opts.modelId, opts.modelBytes);
  if (!synced) {
    throw new Error('네이티브 저장소에 Miai 모델 파일을 준비하지 못했습니다.');
  }
  const cbId = `miai_${nextCbId++}`;

  if (isDesktopNativeApp()) {
    pendingCbs.set(cbId, {
      resolve: () => {},
      reject: () => {},
      onProgress: opts.onProgress,
      onChunk: (raw) => {
        opts.onChunk({
          roundIdx: Number(raw.roundIdx ?? 0),
          seat: Number(raw.seat ?? 0),
          steps: (raw.steps as NativeMiaiRoundStep[]) || [],
        });
      },
    });
    try {
      const data = await desktopInvoke<{ ok: boolean; threads?: number; isa?: string }>(
        'desktop_run_native_miai_review',
        {
          cbId,
          modelId: opts.modelId,
          bot: opts.bot,
          eastOnly: opts.eastOnly,
          topK: opts.topK ?? 64,
          seats: opts.seats,
          roundsEvents: opts.roundsEvents,
        },
      );
      return { threads: Number(data.threads ?? 1), isa: data.isa };
    } finally {
      pendingCbs.delete(cbId);
    }
  }

  return new Promise((resolve, reject) => {
    pendingCbs.set(cbId, {
      resolve: (data) => resolve({ threads: Number(data.threads ?? 1) }),
      reject,
      onProgress: opts.onProgress,
      onChunk: (raw) => {
        opts.onChunk({
          roundIdx: Number(raw.roundIdx ?? 0),
          seat: Number(raw.seat ?? 0),
          steps: (raw.steps as NativeMiaiRoundStep[]) || [],
        });
      },
    });
    window.PaipuAndroid!.runNativeMiaiReview!(
      cbId,
      opts.modelId,
      opts.bot,
      opts.eastOnly,
      opts.topK ?? 64,
      JSON.stringify(opts.seats),
      JSON.stringify(opts.roundsEvents),
    );
  });
}

export async function runNativeAndroidMiaiWhatIf(opts: {
  modelId: string;
  modelBytes: Uint8Array;
  seat: number;
  eastOnly: boolean;
  bot: string;
  topK?: number;
  events: unknown[];
}): Promise<StepAnalysisResult> {
  ensureNativeGlobals();
  if (!isNativeMikiriAvailable()) {
    throw new Error('Native Mikiri What-If is not available');
  }
  const synced = await ensureNativeModelFile(opts.modelId, opts.modelBytes);
  if (!synced) {
    throw new Error('네이티브 저장소에 Miai 모델 파일을 준비하지 못했습니다.');
  }

  if (isDesktopNativeApp()) {
    return desktopInvoke<StepAnalysisResult>('desktop_run_native_miai_whatif', {
      modelId: opts.modelId,
      seat: opts.seat,
      eastOnly: opts.eastOnly,
      bot: opts.bot,
      topK: opts.topK ?? 64,
      eventsJson: JSON.stringify(opts.events),
    });
  }

  if (typeof window.PaipuAndroid?.runNativeMiaiWhatIf !== 'function') {
    throw new Error('Native Mikiri What-If is not available');
  }
  const cbId = `miai_wi_${nextCbId++}`;
  return new Promise((resolve, reject) => {
    pendingCbs.set(cbId, {
      resolve: (data) => resolve(data.step as StepAnalysisResult),
      reject,
    });
    window.PaipuAndroid!.runNativeMiaiWhatIf!(
      cbId,
      opts.modelId,
      opts.seat,
      opts.eastOnly,
      opts.bot,
      opts.topK ?? 64,
      JSON.stringify(opts.events),
    );
  });
}

function parseReleaseEntries(raw: unknown): NativeUpdateReleaseEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: NativeUpdateReleaseEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const version = String(obj.version || '').trim();
    if (!version) continue;
    out.push({
      version,
      notes: String(obj.notes || ''),
      publishedAt: obj.publishedAt ? String(obj.publishedAt) : undefined,
    });
  }
  return out;
}

export function getNativeUpdateDownloadState(): NativeUpdateDownloadState | null {
  if (!isAndroidNativeApp()) return null;
  try {
    const raw = window.PaipuAndroid?.getUpdateDownloadState?.();
    if (!raw) return null;
    return parseUpdateDownloadState(raw);
  } catch {
    return null;
  }
}

export function subscribeNativeUpdateState(
  listener: (state: NativeUpdateDownloadState) => void,
): () => void {
  ensureNativeGlobals();
  updateStateListeners.add(listener);
  return () => {
    updateStateListeners.delete(listener);
  };
}

export async function launchPendingNativeUpdateInstall(): Promise<boolean> {
  if (!isAndroidNativeApp() || !window.PaipuAndroid?.launchPendingUpdateInstall) return false;
  ensureNativeGlobals();
  const cbId = `inst_${nextCbId++}`;
  try {
    return await new Promise<boolean>((resolve, reject) => {
      pendingCbs.set(cbId, { resolve: (data) => resolve(data.launched === true), reject });
      window.PaipuAndroid!.launchPendingUpdateInstall!(cbId);
    });
  } finally {
    pendingCbs.delete(cbId);
  }
}

export async function checkNativeAndroidUpdate(): Promise<NativeUpdateInfo> {
  ensureNativeGlobals();
  if (isDesktopNativeApp()) {
    const info = await desktopInvoke<NativeUpdateInfo>('desktop_check_update');
    return {
      ...info,
      releases: parseReleaseEntries(info.releases),
    };
  }
  if (!isAndroidNativeApp()) {
    throw new Error('Not running inside native app');
  }
  const cbId = `upd_${nextCbId++}`;
  return new Promise((resolve, reject) => {
    pendingCbs.set(cbId, {
      resolve: (d) =>
        resolve({
          currentVersion: String(d.currentVersion || '1.0.0'),
          latestVersion: String(d.latestVersion || '1.0.0'),
          hasUpdate: Boolean(d.hasUpdate),
          apkUrl: String(d.apkUrl || ''),
          updateKind: d.updateKind === 'ota' ? 'ota' : 'apk',
          otaUrl: String(d.otaUrl || ''),
          releaseNotes: String(d.releaseNotes || ''),
          releases: parseReleaseEntries(d.releases),
        }),
      reject,
    });
    window.PaipuAndroid!.checkForUpdate(cbId);
  });
}

export async function installNativeAndroidUpdate(
  apkUrl: string,
  version: string,
  onProgress?: (pct: number) => void,
): Promise<{ launched: boolean }> {
  ensureNativeGlobals();
  const cbId = `inst_${nextCbId++}`;
  if (isDesktopNativeApp()) {
    pendingCbs.set(cbId, {
      resolve: () => {},
      reject: () => {},
      onProgress: (p) => onProgress?.(p.completed),
    });
    try {
      await desktopInvoke<boolean>('desktop_download_and_install_update', {
        cbId,
        apkUrl,
        version,
      });
    } finally {
      pendingCbs.delete(cbId);
    }
    return { launched: true };
  }
  if (!isAndroidNativeApp()) {
    throw new Error('Not running inside native app');
  }
  return new Promise((resolve, reject) => {
    pendingCbs.set(cbId, {
      resolve: (d) => resolve({ launched: d.launched === true }),
      reject,
      onProgress: (p) => onProgress?.(p.completed),
    });
    window.PaipuAndroid!.downloadAndInstallUpdate(cbId, apkUrl, version);
  });
}

export async function applyNativeOtaUpdate(
  otaUrl: string,
  version: string,
  onProgress?: (pct: number) => void,
): Promise<{ applied: boolean }> {
  ensureNativeGlobals();
  if (!isAndroidNativeApp() || typeof window.PaipuAndroid?.downloadAndApplyOtaUpdate !== 'function') {
    throw new Error('웹 업데이트를 지원하지 않는 환경입니다.');
  }
  const cbId = `inst_${nextCbId++}`;
  return new Promise((resolve, reject) => {
    pendingCbs.set(cbId, {
      resolve: (d) => resolve({ applied: d.applied === true }),
      reject,
      onProgress: (p) => onProgress?.(p.completed),
    });
    window.PaipuAndroid!.downloadAndApplyOtaUpdate!(cbId, otaUrl, version);
  });
}

export function notifyNativeWebBootHealthy(): void {
  if (!isAndroidNativeApp()) return;
  try {
    window.PaipuAndroid?.markWebBootHealthy?.();
  } catch {
    // ignore
  }
}

export interface TextDownloadResult {
  ok: boolean;
  via: 'android' | 'desktop' | 'web';
  location?: string;
  error?: string;
}

/**
 * Cross-platform file download/save helper that works reliably across:
 *  - Android APK WebView (`MediaStore.Downloads` -> `Downloads/paipu-review/<filename>`)
 *  - Windows Tauri Desktop (`desktop_save_download_file` -> Downloads folder)
 *  - Web browsers (DOM-attached `<a download>` + delayed revoke)
 */
export async function saveTextDownloadFile(
  filename: string,
  content: string,
  mime = 'application/x-ndjson;charset=utf-8',
): Promise<TextDownloadResult> {
  const safeName =
    String(filename || 'paipu.jsonl')
      .trim()
      .replace(/[\\/:*?"<>|]/g, '_') || 'paipu.jsonl';

  if (isAndroidNativeApp() && typeof window.PaipuAndroid?.saveDownloadFile === 'function') {
    try {
      const raw = window.PaipuAndroid.saveDownloadFile(safeName, content);
      const parsed = JSON.parse(raw) as { ok?: boolean; location?: string; error?: string };
      if (parsed.ok) {
        return { ok: true, via: 'android', location: parsed.location || safeName };
      }
      return { ok: false, via: 'android', error: parsed.error || '파일 저장에 실패했습니다.' };
    } catch (err) {
      return {
        ok: false,
        via: 'android',
        error: err instanceof Error ? err.message : '파일 저장에 실패했습니다.',
      };
    }
  }

  if (isDesktopNativeApp()) {
    try {
      const savedPath = await desktopInvoke<string>('desktop_save_download_file', {
        filename: safeName,
        content,
      });
      return { ok: true, via: 'desktop', location: savedPath || safeName };
    } catch (err) {
      return {
        ok: false,
        via: 'desktop',
        error: err instanceof Error ? err.message : '파일 저장에 실패했습니다.',
      };
    }
  }

  try {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => {
      try {
        a.remove();
      } catch {
        // ignore
      }
    }, 150);
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }, 10000);
    return { ok: true, via: 'web', location: safeName };
  } catch (err) {
    return {
      ok: false,
      via: 'web',
      error: err instanceof Error ? err.message : '파일 다운로드에 실패했습니다.',
    };
  }
}
