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

import type { ReviewDecision } from '../engines/types.ts';
import type { StepAnalysisResult } from '../engines/mikiri/worker_protocol.ts';

interface PaipuAndroidBridge {
  getAppInfo(): string;
  openOAuth(authUrl: string): void;
  setPlayFullscreen?(enabled: boolean): void;
  consumePendingAuth?(): string;
  startBackgroundService(title: string, detail: string): void;
  updateBackgroundService(title: string, detail: string, progress: number, max: number): void;
  stopBackgroundService(): void;
  notifyReviewComplete?(title: string, detail: string): void;
  hasNativeModel(modelId: string): boolean;
  hasNativeModelWithSize?(modelId: string, expectedSize: number): boolean;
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
}

declare global {
  interface Window {
    PaipuAndroid?: PaipuAndroidBridge;
    __paipuNativeResolve?: (cbId: string, jsonStr: string) => void;
    __paipuNativeProgress?: (cbId: string, jsonStr: string) => void;
    __paipuNativeChunk?: (cbId: string, jsonStr: string) => void;
    __paipuOnNativeAuth?: (fragment: string) => void;
  }
}

export interface AndroidAppInfo {
  versionName: string;
  versionCode: number;
  nativeEngine: boolean;
  mikiriNativeEngine?: boolean;
}

export interface NativeUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  apkUrl: string;
  releaseNotes: string;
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
}

export function isAndroidNativeApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.PaipuAndroid);
}

export function isNativeMikiriAvailable(): boolean {
  if (!isAndroidNativeApp()) return false;
  const bridge = window.PaipuAndroid;
  if (typeof bridge?.runNativeMiaiReview !== 'function') return false;
  return Boolean(getAndroidAppInfo()?.mikiriNativeEngine);
}

export function getAndroidAppInfo(): AndroidAppInfo | null {
  if (!isAndroidNativeApp()) return null;
  try {
    return JSON.parse(window.PaipuAndroid!.getAppInfo()) as AndroidAppInfo;
  } catch {
    return null;
  }
}

export function registerNativeAuthHandler(onFragment: (fragment: string) => void): void {
  if (typeof window === 'undefined') return;
  window.__paipuOnNativeAuth = onFragment;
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
 * Mirror a model blob into Android internal storage (`filesDir/models/<id>.bin`) in 512 KB chunks
 * so native Rust JNI can load it directly from disk with zero JS heap duplication.
 */
export function ensureNativeModelFile(modelId: string, bytes: Uint8Array): boolean {
  if (!isAndroidNativeApp()) return false;
  const bridge = window.PaipuAndroid!;
  if (typeof bridge.hasNativeModelWithSize === 'function') {
    if (bridge.hasNativeModelWithSize(modelId, bytes.byteLength)) return true;
  } else if (bridge.hasNativeModel(modelId)) {
    return true;
  }

  const CHUNK = 384 * 1024; // 384 KB raw -> 512 KB base64
  for (let off = 0; off < bytes.byteLength; off += CHUNK) {
    const slice = bytes.subarray(off, Math.min(bytes.byteLength, off + CHUNK));
    let bin = '';
    for (let i = 0; i < slice.length; i++) bin += String.fromCharCode(slice[i]);
    const ok = bridge.writeModelChunk(modelId, btoa(bin), off > 0);
    if (!ok) return false;
  }
  return true;
}

export function runNativeAndroidReview(opts: {
  engine: 'prism' | 'pxr';
  modelId: string;
  modelJson?: Record<string, unknown>;
  weightsBytes: Uint8Array;
  roundsReq: Array<{ events: unknown[]; seats: number[]; east_only: boolean; round_no: number }>;
  onProgress?: (p: { completed: number; total: number; detail: string }) => void;
}): Promise<ReviewDecision[][]> {
  ensureNativeGlobals();
  if (!isAndroidNativeApp()) {
    return Promise.reject(new Error('Not running inside Android native app'));
  }
  const synced = ensureNativeModelFile(opts.modelId, opts.weightsBytes);
  if (!synced) {
    return Promise.reject(new Error('네이티브 저장소에 모델 파일을 준비하지 못했습니다.'));
  }
  const cbId = `rev_${nextCbId++}`;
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

export function runNativeAndroidMiaiReview(opts: {
  modelId: string;
  modelBytes: Uint8Array;
  bot: string;
  eastOnly: boolean;
  topK?: number;
  seats: number[];
  roundsEvents: unknown[][];
  onChunk: (chunk: { roundIdx: number; seat: number; steps: NativeMiaiRoundStep[] }) => void;
  onProgress?: (p: { completed: number; total: number; detail: string }) => void;
}): Promise<{ threads: number }> {
  ensureNativeGlobals();
  if (!isNativeMikiriAvailable()) {
    return Promise.reject(new Error('Native Mikiri engine is not available'));
  }
  const synced = ensureNativeModelFile(opts.modelId, opts.modelBytes);
  if (!synced) {
    return Promise.reject(new Error('네이티브 저장소에 Miai 모델 파일을 준비하지 못했습니다.'));
  }
  const cbId = `miai_${nextCbId++}`;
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

export function runNativeAndroidMiaiWhatIf(opts: {
  modelId: string;
  modelBytes: Uint8Array;
  seat: number;
  eastOnly: boolean;
  bot: string;
  topK?: number;
  events: unknown[];
}): Promise<StepAnalysisResult> {
  ensureNativeGlobals();
  if (!isNativeMikiriAvailable() || typeof window.PaipuAndroid?.runNativeMiaiWhatIf !== 'function') {
    return Promise.reject(new Error('Native Mikiri What-If is not available'));
  }
  const synced = ensureNativeModelFile(opts.modelId, opts.modelBytes);
  if (!synced) {
    return Promise.reject(new Error('네이티브 저장소에 Miai 모델 파일을 준비하지 못했습니다.'));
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

export function checkNativeAndroidUpdate(): Promise<NativeUpdateInfo> {
  ensureNativeGlobals();
  if (!isAndroidNativeApp()) {
    return Promise.reject(new Error('Not running inside Android native app'));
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
          releaseNotes: String(d.releaseNotes || ''),
        }),
      reject,
    });
    window.PaipuAndroid!.checkForUpdate(cbId);
  });
}

export function installNativeAndroidUpdate(
  apkUrl: string,
  version: string,
  onProgress?: (pct: number) => void,
): Promise<void> {
  ensureNativeGlobals();
  if (!isAndroidNativeApp()) {
    return Promise.reject(new Error('Not running inside Android native app'));
  }
  const cbId = `inst_${nextCbId++}`;
  return new Promise((resolve, reject) => {
    pendingCbs.set(cbId, {
      resolve: () => resolve(),
      reject,
      onProgress: (p) => onProgress?.(p.completed),
    });
    window.PaipuAndroid!.downloadAndInstallUpdate(cbId, apkUrl, version);
  });
}
