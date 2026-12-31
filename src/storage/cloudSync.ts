/**
 * Local-First Cloud Account & Bidirectional Sync client (Discord + GitHub OAuth2).
 *
 * Works seamlessly alongside the 100% local IndexedDB/OPFS workflow:
 *  - Logged out: all reviews, bookmarks, nicknames, and settings stay strictly local.
 *  - Logged in: automatically merges & syncs reviews, bookmarks, nicknames, and settings
 *    across PC Web, Mobile Web, and the native Android app via the OCI sync API.
 */

import { isObject, isShortText, readBoundedJson as readCloudJson } from '../parsers/sanitize.ts';
import { readStoredBookmarks, saveStoredBookmarks, type StoredBookmark as BookmarkObj } from './bookmarks.ts';
import { matchesDeletion, parseSyncManifest, sameReviewKey, validatedRecord } from './syncValidation.ts';
import { getSavedConvertApiUrl } from '../parsers/convertClient.ts';
import {
  deleteRawLibraryRecord,
  loadAllLibraryRecords,
  putRawLibraryRecord,
  type StoredReviewRecord,
} from './reviewLibrary.ts';
import {
  dedupeEntries,
  getLibraryModelOrder,
  getPrimaryReviewModel,
  getStatsOnlyMine,
  getUserDisplayName,
  getUserDisplayNameUpdatedAt,
  getUserNicknameEntries,
  getUserNicknames,
  normalizeNicknamePlatform,
  saveUserNicknameEntries,
  setLibraryModelOrder,
  setPrimaryReviewModel,
  setStatsOnlyMine,
  setUserDisplayName,
  type NicknameEntry,
} from './userProfile.ts';
import {
  countCustomRoomReviewPrefs,
  getRoomReviewPrefs,
  getRoomReviewPrefsUpdatedAt,
  sanitizeRoomReviewPrefs,
  saveRoomReviewPrefs,
} from './roomReviewPrefs.ts';
import { exportCompactScenarios, mergeExternalScenarios } from './savedScenarios.ts';

const TOKEN_STORAGE_KEY = 'pr_auth_token';
const LAST_SYNC_KEY = 'pr_last_sync_at';

const EXCLUDED_STATS_KEY = 'pr_excluded_stats_v1';
const RV_PREF_KEYS = [
  'pr_rv_ui_mode',
  'pr_rv_verdict',
  'pr_rv_dealin',
  'pr_rv_danger_pts',
  'pr_rv_tenpai',
  'pr_rv_ev',
  'pr_miai_def',
  'pr_miai_atk',
  'pr_miai_pop_mode',
] as const;
const RV_PREFS_TS_KEY = 'pr_rv_prefs_updated_at';

export interface LinkedIdentity {
  provider: 'discord' | 'github' | string;
  providerUid: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  linkedAt: number;
}

export interface CloudUser {
  id: string;
  provider: 'discord' | 'github' | string;
  username: string;
  displayName: string;
  avatarUrl: string;
  createdAt: number;
  identities?: LinkedIdentity[];
}

export interface AuthProviders {
  discord: boolean;
  github: boolean;
}

export class SyncConflictError extends Error {}

export interface SyncReport {
  uploaded: number;
  downloaded: number;
  deletedLocal: number;
  stateMerged: boolean;
  syncedAt: number;
}

const PENDING_AUTH_KEY = 'pr_pending_auth_v2';
const tokenOk = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._~+/-]{1,4096}={0,2}$/.test(v);
const codeOk = (v: string) => /^[A-Za-z0-9._~+/-]{1,1024}={0,2}$/.test(v);

export function getAuthToken(): string {
  try {
    const raw = localStorage.getItem(TOKEN_STORAGE_KEY);
    const base = getSyncApiBase();
    if (raw) {
      let saved: unknown = null;
      try {
        saved = JSON.parse(raw);
      } catch {
        // Legacy unbound raw string token from earlier build -> purge safely
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        return '';
      }
      if (base && isObject(saved) && saved.base === base && tokenOk(saved.token)) {
        return saved.token;
      }
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      localStorage.removeItem(LAST_SYNC_KEY);
    }
  } catch {
    // No authenticated requests when storage is unavailable.
  }
  return '';
}

function setAuthToken(token: string): void {
  const base = getSyncApiBase();
  if (token && (!base || !tokenOk(token))) throw new Error('세션 응답을 확인해 주세요.');
  localStorage.removeItem(LAST_SYNC_KEY);
  sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  sessionStorage.removeItem(LAST_SYNC_KEY);
  if (token) localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify({ base, token }));
  else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('pr-session-ended'));
  }
}

export function resetCloudSession(): void {
  setAuthToken('');
}

function beginAuth(base: string, provider: string, action: 'login' | 'link') {
  // This record contains no token. Native cold starts must also see the pending request.
  localStorage.setItem(PENDING_AUTH_KEY, JSON.stringify({ base, provider, action, started: Date.now() }));
}

export function getLastSyncAt(): number {
  try {
    return getAuthToken() ? Number(localStorage.getItem(LAST_SYNC_KEY) || '0') || 0 : 0;
  } catch {
    return 0;
  }
}

function setLastSyncAt(ts: number): void {
  try {
    localStorage.setItem(LAST_SYNC_KEY, String(ts));
  } catch {
    // ignore
  }
}

export function getSyncApiBase(): string {
  return getSavedConvertApiUrl();
}

interface AuthCallback {
  code?: string;
  provider?: string;
  linked?: string;
  error?: string;
}

export function consumeAuthCallback(fragment: string): AuthCallback {
  const raw = fragment.replace(/^#/, '');
  if (raw.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(raw)) return {};
  const p = new URLSearchParams(raw);
  const allowed = ['auth_code', 'auth_linked', 'auth_error', 'auth_provider'];
  for (const [k, v] of p) {
    if (!allowed.includes(k) || p.getAll(k).length !== 1 || !v || !isShortText(v, 1026)) return {};
  }
  if (allowed.slice(0, 3).filter((k) => p.has(k)).length !== 1) return {};
  const code = p.get('auth_code');
  const linked = p.get('auth_linked');
  if (code && !codeOk(code)) return {};
  try {
    const pending: unknown = JSON.parse(localStorage.getItem(PENDING_AUTH_KEY) || 'null');
    if (!isObject(pending) || pending.base !== getSyncApiBase() ||
        typeof pending.started !== 'number' || !Number.isFinite(pending.started) ||
        Date.now() < pending.started || Date.now() - pending.started > 600_000 ||
        (pending.provider !== 'github' && pending.provider !== 'discord') ||
        (p.has('auth_provider') && p.get('auth_provider') !== pending.provider) ||
        (code && pending.action !== 'login') ||
        (linked && (linked !== pending.provider || pending.action !== 'link'))) return {};
    localStorage.removeItem(PENDING_AUTH_KEY);
    if (p.has('auth_error')) return { error: '인증을 완료하지 못했습니다.' };
    return { code: code ?? undefined, provider: pending.provider, linked: linked ?? undefined };
  } catch {
    return {};
  }
}

export function captureAuthCallbackFromHash(): AuthCallback {
  try {
    const raw = window.location.hash.slice(1);
    if (!/(?:^|&)auth_(code|token|error|linked|provider)=/.test(raw)) return {};
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    return consumeAuthCallback(raw);
  } catch {
    return {};
  }
}

/**
 * Exchange a short-lived single-use OAuth `auth_code` for a session Bearer token.
 */
export async function exchangeAuthCode(code: string): Promise<CloudUser | null> {
  const clean = String(code || '').trim();
  if (!codeOk(clean)) throw new Error('인증 코드 형식 오류');
  const base = getSyncApiBase();
  if (!base) throw new Error('동기화 API 서버 주소가 설정되지 않았습니다.');
  const previous = getAuthToken();
  const resp = await fetch(`${base}/api/auth/exchange`, {
    redirect: 'error', cache: 'no-store', credentials: 'omit',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: clean }),
  });
  const data = (await readCloudJson(resp).catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    user?: CloudUser;
    error?: string;
  };
  if (!resp.ok || data?.ok !== true || !tokenOk(data.token) ||
      base !== getSyncApiBase() || previous !== getAuthToken()) {
    throw new Error('인증 코드 교환에 실패했습니다.');
  }
  const user = data.user ? sanitizeCloudUser(data.user) : null;
  setAuthToken(data.token);
  return user;
}

const SAFE_AVATAR_HOSTS = new Set([
  'cdn.discordapp.com',
  'media.discordapp.net',
  'avatars.githubusercontent.com',
  'github.com',
]);

function sanitizeClientAvatarUrl(raw: string | undefined): string {
  if (!isShortText(raw, 2048) || !raw) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    if (!SAFE_AVATAR_HOSTS.has(u.hostname.toLowerCase())) return '';
    return u.toString();
  } catch {
    return '';
  }
}

function sanitizeCloudUser(user: CloudUser): CloudUser {
  if (!isObject(user) || !isShortText(user.id, 256) || !user.id ||
      !isShortText(user.username ?? '', 256) || !isShortText(user.displayName ?? '', 256) ||
      (user.identities != null && (!Array.isArray(user.identities) || user.identities.length > 16 ||
        user.identities.some((x) => !isObject(x) || !isShortText(x.username ?? '', 256) ||
          !isShortText(x.displayName ?? '', 256) || !isShortText(x.provider, 64))))) {
    throw new Error('사용자 응답 형식 오류');
  }
  return {
    ...user,
    avatarUrl: sanitizeClientAvatarUrl(user.avatarUrl),
    identities: Array.isArray(user.identities)
      ? user.identities.map((id) => ({ ...id, avatarUrl: sanitizeClientAvatarUrl(id.avatarUrl) }))
      : user.identities,
  };
}

async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const base = getSyncApiBase();
  if (!base) {
    throw new Error('동기화 API 서버 주소가 설정되지 않았습니다.');
  }
  const token = getAuthToken();
  if (!token) throw new Error('로그인 세션이 필요합니다.');
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const resp = await fetch(`${base}${path}`, {
    ...init, headers, redirect: 'error', credentials: 'omit', cache: 'no-store',
  });
  if (base !== getSyncApiBase() || token !== getAuthToken()) {
    await resp.body?.cancel().catch(() => {});
    throw new Error('동기화 세션이 변경되었습니다.');
  }
  if (resp.status === 401) {
    setAuthToken('');
    throw new Error('로그인 세션이 만료되었습니다. 다시 로그인해 주세요.');
  }
  return resp;
}

async function writeApi(path: string, init: RequestInit): Promise<void> {
  const check = sessionGuard();
  const resp = await apiFetch(path, init);
  if (!resp.ok) throw new Error(`클라우드 저장 실패 (HTTP ${resp.status})`);
  if (resp.status !== 204 && resp.status !== 205) {
    const body = await readCloudJson(resp);
    if (!isObject(body) || body.ok !== true) throw new Error('서버에서 요청을 완료하지 못했습니다.');
  }
  check();
}

export async function fetchAuthProviders(): Promise<AuthProviders> {
  const base = getSyncApiBase();
  if (!base) return { discord: false, github: false };
  try {
    const resp = await fetch(`${base}/api/auth/providers`, { redirect: 'error', credentials: 'omit', cache: 'no-store' });
    if (!resp.ok) return { discord: false, github: false };
    const data = (await readCloudJson(resp)) as { discord?: boolean; github?: boolean };
    return { discord: data?.discord === true, github: data?.github === true };
  } catch {
    return { discord: false, github: false };
  }
}

export function buildSocialLoginUrl(provider: 'discord' | 'github', customRedirect?: string): string {
  const base = getSyncApiBase();
  if (!base) {
    throw new Error('동기화 API 서버 주소가 설정되지 않았습니다.');
  }
  const redirect = customRedirect || `${window.location.origin}${window.location.pathname}`;
  beginAuth(base, provider, 'login');
  return `${base}/api/auth/login/${provider}?redirect=${encodeURIComponent(redirect)}`;
}

export async function requestLinkProviderUrl(
  provider: 'discord' | 'github',
  customRedirect?: string,
): Promise<string> {
  const redirect = customRedirect || `${window.location.origin}${window.location.pathname}`;
  const base = getSyncApiBase();
  const check = sessionGuard();
  const resp = await apiFetch(`/api/auth/link/${provider}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect }),
  });
  const data = (await readCloudJson(resp).catch(() => ({}))) as { ok?: boolean; url?: string; error?: string };
  if (!resp.ok || data?.ok !== true || !isShortText(data.url, 4096) || !data.url || base !== getSyncApiBase()) {
    throw new Error('계정 연결 URL을 생성하지 못했습니다.');
  }
  check();
  const u = new URL(data.url);
  const external = provider === 'github'
    ? u.origin === 'https://github.com' && u.pathname === '/login/oauth/authorize'
    : u.origin === 'https://discord.com' && ['/oauth2/authorize', '/api/oauth2/authorize'].includes(u.pathname);
  const own =
    u.origin + u.pathname === `${base}/api/auth/login/${provider}` ||
    u.origin + u.pathname === `${base}/api/auth/link-start/${provider}`;
  if (u.username || u.password || u.hash || (!external && !own)) throw new Error('허용되지 않은 인증 주소입니다.');
  beginAuth(base, provider, 'link');
  return u.href;
}

export async function unlinkProvider(provider: 'discord' | 'github'): Promise<CloudUser> {
  const check = sessionGuard();
  const resp = await apiFetch(`/api/auth/link/${provider}`, {
    method: 'DELETE',
  });
  const data = (await readCloudJson(resp).catch(() => ({}))) as { ok?: boolean; user?: CloudUser; error?: string };
  if (!resp.ok || data?.ok !== true || !data.user) {
    throw new Error('연결 해제에 실패했습니다.');
  }
  check();
  return sanitizeCloudUser(data.user);
}

export async function fetchCurrentUser(): Promise<CloudUser | null> {
  if (!getAuthToken() || !getSyncApiBase()) return null;
  try {
    const check = sessionGuard();
    const resp = await apiFetch('/api/auth/me');
    if (!resp.ok) return null;
    const data = (await readCloudJson(resp)) as { ok?: boolean; user?: CloudUser };
    check();
    return data.ok === true && data.user ? sanitizeCloudUser(data.user) : null;
  } catch {
    return null;
  }
}

async function logout(path: string): Promise<void> {
  const token = getAuthToken();
  try {
    if (!token) throw new Error('로그인 세션이 없습니다.');
    await writeApi(path, { method: 'POST' });
  } finally {
    if (getAuthToken() === token) setAuthToken('');
  }
}

export async function logoutCloudAccount(): Promise<void> {
  await logout('/api/auth/logout').catch(() => {});
}

export async function logoutAllCloudDevices(): Promise<void> {
  await logout('/api/auth/logout-all');
}

export async function deleteCloudAccount(): Promise<void> {
  const token = getAuthToken();
  if (!token) throw new Error('로그인 세션이 없습니다.');
  await writeApi('/api/auth/account', { method: 'DELETE' });
  if (getAuthToken() === token) {
    setAuthToken('');
  }
}

function bookmarkKey(bm: BookmarkObj): string {
  return JSON.stringify([bm.scope || 'moment', bm.paipu_id, bm.round_idx ?? 0, bm.step_idx ?? 0, bm.seat_id ?? 0]);
}

function readLocalSettings(): Record<string, unknown> {
  const out: Record<string, unknown> = {
    statsOnlyMine: getStatsOnlyMine(),
    displayName: getUserDisplayName(),
    displayNameUpdatedAt: getUserDisplayNameUpdatedAt(),
    nicknameEntries: getUserNicknameEntries(),
    primaryModel4p: getPrimaryReviewModel('4p'),
    primaryModel3p: getPrimaryReviewModel('3p'),
    libModelOrder4p: getLibraryModelOrder('4p'),
    libModelOrder3p: getLibraryModelOrder('3p'),
  };
  try {
    const t4 = localStorage.getItem('pr_saved_targets_4p');
    if (t4) out.savedTargets4p = JSON.parse(t4);
    const t3 = localStorage.getItem('pr_saved_targets_3p');
    if (t3) out.savedTargets3p = JSON.parse(t3);
    const ex = localStorage.getItem(EXCLUDED_STATS_KEY);
    if (ex) out.excludedStats = JSON.parse(ex);
    const savedLang = localStorage.getItem('pr_lang');
    if (savedLang) out.lang = savedLang;
    const savedLangLocked = localStorage.getItem('pr_lang_locked');
    if (savedLangLocked !== null) out.langLocked = savedLangLocked === '1';
    const rvPrefs: Record<string, string> = {};
    for (const k of RV_PREF_KEYS) {
      const v = localStorage.getItem(k);
      if (v !== null) rvPrefs[k] = v;
    }
    if (Object.keys(rvPrefs).length > 0) {
      out.rvPrefs = rvPrefs;
      out.rvPrefsUpdatedAt = Number(localStorage.getItem(RV_PREFS_TS_KEY) || '0') || 0;
    }
    const roomPrefs = getRoomReviewPrefs();
    const roomPrefsTs = getRoomReviewPrefsUpdatedAt();
    if (countCustomRoomReviewPrefs(roomPrefs) > 0 || roomPrefsTs > 0) {
      out.roomReviewPrefs = roomPrefs;
      out.roomReviewPrefsUpdatedAt = roomPrefsTs;
    }
    const sc = exportCompactScenarios();
    if (sc.history.length > 0 || sc.saved.length > 0) {
      out.scenarioData = sc;
    }
  } catch {
    throw new Error('기기 설정을 읽지 못했습니다.');
  }
  return out;
}

function applyMergedSettings(remote: Record<string, unknown>): void {
  try {
    if (typeof remote.statsOnlyMine === 'boolean' && localStorage.getItem('pr_stats_only_mine') === null) {
      setStatsOnlyMine(remote.statsOnlyMine, true);
    }
    if (typeof remote.displayName === 'string') {
      const remoteTs = Number(remote.displayNameUpdatedAt || 0) || 0;
      const localTs = getUserDisplayNameUpdatedAt();
      if ((remoteTs > localTs && remoteTs > 0) || (remote.displayName.trim() && !getUserDisplayName() && localTs === 0)) {
        setUserDisplayName(remote.displayName, remoteTs || Date.now(), true);
      }
    }
    if (typeof remote.primaryModel4p === 'string' && remote.primaryModel4p && !getPrimaryReviewModel('4p')) {
      setPrimaryReviewModel('4p', remote.primaryModel4p, true);
    }
    if (typeof remote.primaryModel3p === 'string' && remote.primaryModel3p && !getPrimaryReviewModel('3p')) {
      setPrimaryReviewModel('3p', remote.primaryModel3p, true);
    }
    if (Array.isArray(remote.libModelOrder4p) && getLibraryModelOrder('4p').length === 0) {
      setLibraryModelOrder('4p', remote.libModelOrder4p.map(String), true);
    }
    if (Array.isArray(remote.libModelOrder3p) && getLibraryModelOrder('3p').length === 0) {
      setLibraryModelOrder('3p', remote.libModelOrder3p.map(String), true);
    }
    if (Array.isArray(remote.savedTargets4p) && !localStorage.getItem('pr_saved_targets_4p')) {
      localStorage.setItem('pr_saved_targets_4p', JSON.stringify(remote.savedTargets4p));
    }
    if (Array.isArray(remote.savedTargets3p) && !localStorage.getItem('pr_saved_targets_3p')) {
      localStorage.setItem('pr_saved_targets_3p', JSON.stringify(remote.savedTargets3p));
    }
    if (Array.isArray(remote.excludedStats)) {
      const curRaw = localStorage.getItem(EXCLUDED_STATS_KEY);
      const curArr: string[] = curRaw ? JSON.parse(curRaw) : [];
      const union = Array.from(new Set([...curArr.map(String), ...remote.excludedStats.map(String)]));
      localStorage.setItem(EXCLUDED_STATS_KEY, JSON.stringify(union));
    }
    if (typeof remote.lang === 'string' && !localStorage.getItem('pr_lang')) {
      localStorage.setItem('pr_lang', remote.lang);
    }
    if (typeof remote.langLocked === 'boolean' && localStorage.getItem('pr_lang_locked') === null) {
      if (remote.langLocked) localStorage.setItem('pr_lang_locked', '1');
    }
    if (remote.rvPrefs && typeof remote.rvPrefs === 'object') {
      const rPrefs = remote.rvPrefs as Record<string, unknown>;
      const remoteTs = Number(remote.rvPrefsUpdatedAt || 0) || 0;
      const localTs = Number(localStorage.getItem(RV_PREFS_TS_KEY) || '0') || 0;
      const allowed = new Set<string>(RV_PREF_KEYS);
      let appliedAny = false;
      for (const [k, rawV] of Object.entries(rPrefs)) {
        if (!allowed.has(k) || typeof rawV !== 'string') continue;
        const curV = localStorage.getItem(k);
        if (curV === null || (remoteTs > localTs && remoteTs > 0)) {
          localStorage.setItem(k, rawV);
          appliedAny = true;
        }
      }
      if (appliedAny && remoteTs > localTs) {
        localStorage.setItem(RV_PREFS_TS_KEY, String(remoteTs));
      }
    }
    if (remote.roomReviewPrefs && typeof remote.roomReviewPrefs === 'object') {
      const remoteTs = Number(remote.roomReviewPrefsUpdatedAt || 0) || 0;
      const localTs = getRoomReviewPrefsUpdatedAt();
      const localCount = countCustomRoomReviewPrefs(getRoomReviewPrefs());
      const cleanRemote = sanitizeRoomReviewPrefs(remote.roomReviewPrefs);
      if (
        (remoteTs > localTs && remoteTs > 0) ||
        (countCustomRoomReviewPrefs(cleanRemote) > 0 && localCount === 0 && localTs === 0)
      ) {
        saveRoomReviewPrefs(cleanRemote, remoteTs || Date.now(), true);
      }
    }
    if (remote.scenarioData && isObject(remote.scenarioData)) {
      const sd = remote.scenarioData as { history?: unknown[]; saved?: unknown[] };
      mergeExternalScenarios({ history: sd.history, saved: sd.saved }, true);
    }
  } catch {
    throw new Error('기기 설정을 병합하지 못했습니다.');
  }
}

async function encodeJsonForUpload(obj: unknown, maxBytes = 32 * 1024 * 1024): Promise<{ body: BodyInit; headers: Record<string, string> }> {
  const jsonText = JSON.stringify(obj);
  const rawBytes = new TextEncoder().encode(jsonText);
  if (rawBytes.length > maxBytes) throw new Error('동기화 요청 크기 초과');
  if (jsonText.length >= 1024 && typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      const writeP = writer.write(rawBytes).then(() => writer.close());
      const compressedBuf = await new Response(cs.readable).arrayBuffer();
      await writeP;
      return {
        body: compressedBuf,
        headers: {
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
        },
      };
    } catch {
      // fall back to uncompressed JSON
    }
  }
  return {
    body: jsonText,
    headers: { 'Content-Type': 'application/json' },
  };
}

function sessionGuard() {
  const base = getSyncApiBase();
  const token = getAuthToken();
  return () => {
    if (!token || base !== getSyncApiBase() || token !== getAuthToken()) {
      throw new Error('로그인 세션이 변경되어 동기화를 중단했습니다.');
    }
  };
}

export async function pushStateToCloud(): Promise<void> {
  if (!getAuthToken() || !getSyncApiBase()) return;
  const check = sessionGuard();
  const payload = {
    nicknames: getUserNicknames(),
    bookmarks: { list: readStoredBookmarks() },
    settings: readLocalSettings(),
  };
  parseSyncManifest({ ok: true, reviews: [], state: payload });
  const encoded = await encodeJsonForUpload(payload, 8 * 1024 * 1024);
  check();
  await writeApi('/api/sync/state', {
    method: 'PUT',
    headers: encoded.headers,
    body: encoded.body,
  });
}

export async function pushReviewToCloud(rec: StoredReviewRecord): Promise<void> {
  if (!getAuthToken() || !getSyncApiBase()) return;
  const check = sessionGuard();
  const entry = parseSyncManifest({ ok: true, reviews: [{
    id: rec.id, paipu_id: rec.paipu_id, model_version: rec.model_version,
    updated_at: rec.created_at, deleted: false, focus_seat: rec.focus_seat,
  }] }).reviews[0];
  const record = validatedRecord({ ok: true, record: rec }, entry);
  const encoded = await encodeJsonForUpload({ record });
  check();
  await writeApi(`/api/sync/reviews/${encodeURIComponent(rec.id)}`, {
    method: 'PUT',
    headers: encoded.headers,
    body: encoded.body,
  });
}

export async function deleteReviewFromCloud(id: string): Promise<void> {
  if (!getAuthToken() || !getSyncApiBase()) return;
  await writeApi(`/api/sync/reviews/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

let activeSync: { base: string; token: string; promise: Promise<SyncReport> } | null = null;
let mergingState = false;

/**
 * Full bidirectional sync between local IndexedDB/localStorage and cloud SQLite.
 * Deduplicates concurrent calls cleanly.
 */
export async function syncWithCloud(): Promise<SyncReport> {
  const base = getSyncApiBase();
  const token = getAuthToken();
  if (!base || !token) throw new Error('로그인 세션이 필요합니다.');
  if (activeSync?.base === base && activeSync.token === token) return activeSync.promise;
  const promise = doSyncWithCloud().finally(() => {
    if (activeSync?.promise === promise) activeSync = null;
  });
  activeSync = { base, token, promise };
  return promise;
}

// Object key order is irrelevant. Preserve array order for model priority and bookmarks.
function comparable(v: unknown): string {
  return JSON.stringify(v, (_key, x) => isObject(x)
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x);
}

async function doSyncWithCloud(): Promise<SyncReport> {
  const check = sessionGuard();
  const resp = await apiFetch('/api/sync/state');
  if (!resp.ok) throw new Error(`클라우드 동기화 조회 실패 (HTTP ${resp.status})`);
  const manifest = parseSyncManifest(await readCloudJson(resp, 8 * 1024 * 1024));
  check();
  const localBms = readStoredBookmarks();
  const before = readLocalSettings();

  // 1. Merge platform-scoped nicknames, bookmarks, and settings
  const localEntries = getUserNicknameEntries();
  const remoteEntriesRaw = Array.isArray(manifest.state?.settings?.nicknameEntries)
    ? (manifest.state!.settings!.nicknameEntries as Array<{ name?: unknown; platform?: unknown }>)
    : [];
  const remoteEntries: NicknameEntry[] = remoteEntriesRaw
    .map((e) => ({
      name: String(e?.name || '').trim(),
      platform: normalizeNicknamePlatform(e?.platform),
    }))
    .filter((e) => e.name.length > 0);
  const remoteNicks = Array.isArray(manifest.state?.nicknames)
    ? manifest.state.nicknames.map((x) => String(x || '').trim()).filter(Boolean)
    : [];

  const mergedEntriesList: NicknameEntry[] = [...localEntries, ...remoteEntries];
  const coveredNames = new Set(mergedEntriesList.map((e) => e.name.toLowerCase()));
  for (const rn of remoteNicks) {
    if (!coveredNames.has(rn.toLowerCase())) {
      mergedEntriesList.push({ name: rn, platform: 'all' });
      coveredNames.add(rn.toLowerCase());
    }
  }
  const remoteBms: BookmarkObj[] = manifest.state.bookmarks.list;
  const bmMap = new Map<string, BookmarkObj>();
  for (const bm of remoteBms) bmMap.set(bookmarkKey(bm), bm);
  for (const bm of localBms) bmMap.set(bookmarkKey(bm), bm);
  const mergedBms = Array.from(bmMap.values());
  const mergedEntries = dedupeEntries(mergedEntriesList);
  // Validate the union before any write, even if both inputs passed independently.
  const remote = manifest.state.settings;
  const mergedSettings: Record<string, unknown> = { ...before, nicknameEntries: mergedEntries };
  if (Array.isArray(remote.excludedStats)) {
    const excluded = before.excludedStats ?? [];
    if (!Array.isArray(excluded)) throw new Error('통계 제외 설정 형식 오류');
    mergedSettings.excludedStats = [...new Set([...excluded, ...remote.excludedStats])];
  }
  parseSyncManifest({ ok: true, reviews: [], state: { settings: mergedSettings, bookmarks: mergedBms } });
  mergingState = true;
  try {
    saveStoredBookmarks(mergedBms, 'sync');
    saveUserNicknameEntries(mergedEntries, true);
    applyMergedSettings(remote);
  } finally {
    mergingState = false;
  }
  const after = readLocalSettings();
  if (comparable(after.nicknameEntries) !== comparable(mergedEntries)) {
    throw new Error('닉네임을 저장하지 못했습니다.');
  }
  const stateMerged = comparable(before) !== comparable(after) || comparable(localBms) !== comparable(mergedBms);
  const stateNeedPush = !manifest.state.updatedAt || comparable(mergedBms) !== comparable(remoteBms) ||
    comparable(getUserNicknames()) !== comparable(remoteNicks) ||
    Object.entries(after).some(([key, value]) => comparable(value) !== comparable(remote[key]));
  if (stateNeedPush) await pushStateToCloud();

  // Remote ids never choose which local duplicate survives.
  check();
  const active = manifest.reviews.filter((r) => !r.deleted);
  const localRecords = await loadAllLibraryRecords();
  check();
  const localById = new Map(localRecords.map((r) => [r.id, r]));
  const remoteById = new Map(manifest.reviews.map((r) => [r.id, r]));
  // A stale or mismatched tombstone must neither erase the local record nor mark it as synced.
  for (const entry of manifest.reviews) {
    const local = localById.get(entry.id);
    if (local && entry.deleted && !matchesDeletion(local, entry)) {
      throw new SyncConflictError('클라우드 삭제 정보와 기기의 복기 정보가 다릅니다. 기기의 복기는 유지했습니다.');
    }
  }
  const remoteKeys = new Set<string>();
  let downloaded = 0;
  let deletedLocal = 0;
  let uploaded = 0;
  for (const entry of manifest.reviews) {
    check();
    const local = localById.get(entry.id);
    if (local && matchesDeletion(local, entry)) {
      await deleteRawLibraryRecord(entry.id);
      localById.delete(entry.id);
      deletedLocal++;
    }
  }
  const localKeys = new Set([...localById.values()].map(sameReviewKey));
  for (const entry of active) {
    check();
    const local = localById.get(entry.id);
    if (local) {
      if (local.paipu_id !== entry.paipu_id || local.model_version !== entry.model_version ||
          (entry.focus_seat != null && entry.focus_seat !== (local.focus_seat ?? 0))) {
        throw new Error('기록 ID와 원격 메타데이터가 일치하지 않습니다.');
      }
      remoteKeys.add(sameReviewKey(local));
      continue;
    }
    const response = await apiFetch(`/api/sync/reviews/${encodeURIComponent(entry.id)}`);
    if (!response.ok) throw new Error(`복기 다운로드 실패 (HTTP ${response.status})`);
    const record = validatedRecord(await readCloudJson(response, 32 * 1024 * 1024), entry);
    check();
    const key = sameReviewKey(record);
    remoteKeys.add(key);
    if (localKeys.has(key)) continue;
    await putRawLibraryRecord(record);
    localKeys.add(key);
    downloaded++;
  }

  for (const rec of localById.values()) {
    check();
    const key = sameReviewKey(rec);
    if (remoteById.has(rec.id) || remoteKeys.has(key)) continue;
    await pushReviewToCloud(rec);
    check();
    remoteKeys.add(key);
    uploaded++;
  }
  check();
  const syncedAt = Date.now();
  setLastSyncAt(syncedAt);
  return {
    uploaded,
    downloaded,
    deletedLocal,
    stateMerged,
    syncedAt,
  };
}

let listenersInstalled = false;
let statePushTimer: number | null = null;

/**
 * Installs background listeners so local saves, deletions, nickname edits, and
 * bookmark changes automatically sync to the cloud when logged in.
 */
export function installAutoCloudSyncListeners(
  onSynced?: () => void,
  onFailure?: (operation: 'profile' | 'save' | 'delete') => void,
): void {
  if (listenersInstalled || typeof window === 'undefined') return;
  listenersInstalled = true;

  const scheduleStatePush = () => {
    if (mergingState || !getAuthToken() || !getSyncApiBase()) return;
    if (statePushTimer !== null) window.clearTimeout(statePushTimer);
    const token = getAuthToken();
    statePushTimer = window.setTimeout(() => {
      statePushTimer = null;
      if (token !== getAuthToken()) return;
      void pushStateToCloud()
        .then(() => {
          onSynced?.();
        })
        .catch(() => onFailure?.('profile'));
    }, 800);
  };

  window.addEventListener('pr-review-saved', (ev) => {
    if (!getAuthToken() || !getSyncApiBase()) return;
    const rec = (ev as CustomEvent<StoredReviewRecord>).detail;
    if (!rec?.id || !rec?.payload) return;
    void pushReviewToCloud(rec)
      .then(() => {
        onSynced?.();
      })
      .catch(() => onFailure?.('save'));
  });

  window.addEventListener('pr-review-deleted', (ev) => {
    if (!getAuthToken() || !getSyncApiBase()) return;
    const id = (ev as CustomEvent<string>).detail;
    if (!id) return;
    void deleteReviewFromCloud(id)
      .then(() => {
        onSynced?.();
      })
      .catch(() => onFailure?.('delete'));
  });

  window.addEventListener('pr-state-changed', scheduleStatePush);
  window.addEventListener('pr-bookmarks-changed', scheduleStatePush);
}
