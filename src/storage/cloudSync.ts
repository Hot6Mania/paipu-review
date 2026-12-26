/**
 * Local-First Cloud Account & Bidirectional Sync client (Discord + GitHub OAuth2).
 *
 * Works seamlessly alongside the 100% local IndexedDB/OPFS workflow:
 *  - Logged out: all reviews, bookmarks, nicknames, and settings stay strictly local.
 *  - Logged in: automatically merges & syncs reviews, bookmarks, nicknames, and settings
 *    across PC Web, Mobile Web, and the native Android app via the OCI sync API.
 */

import { getSavedConvertApiUrl } from '../parsers/convertClient.ts';
import {
  dedupeLocalLibraryRecords,
  deleteRawLibraryRecord,
  loadAllLibraryRecords,
  putRawLibraryRecord,
  type StoredReviewRecord,
} from './reviewLibrary.ts';
import {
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

const TOKEN_STORAGE_KEY = 'pr_auth_token';
const LAST_SYNC_KEY = 'pr_last_sync_at';
const BOOKMARKS_KEY = 'holo_tracker_local_bookmarks_v1';
const EXCLUDED_STATS_KEY = 'pr_excluded_stats_v1';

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

export interface SyncReport {
  uploaded: number;
  downloaded: number;
  deletedLocal: number;
  stateMerged: boolean;
  syncedAt: number;
}

export function getAuthToken(): string {
  try {
    return (localStorage.getItem(TOKEN_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setAuthToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function getLastSyncAt(): number {
  try {
    return Number(localStorage.getItem(LAST_SYNC_KEY) || '0') || 0;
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

/**
 * Capture `#auth_code=...`, `#auth_token=...`, `#auth_linked=...`, or `#auth_error=...`
 * returned by OAuth callback redirect, immediately scrubbing the URL fragment.
 */
export function captureAuthCallbackFromHash(): {
  code?: string;
  token?: string;
  provider?: string;
  linked?: string;
  error?: string;
} {
  try {
    const raw = window.location.hash.replace(/^#/, '');
    if (
      !raw ||
      (!raw.includes('auth_code=') &&
        !raw.includes('auth_token=') &&
        !raw.includes('auth_error=') &&
        !raw.includes('auth_linked='))
    ) {
      return {};
    }
    const params = new URLSearchParams(raw);
    const code = (params.get('auth_code') || '').trim();
    const token = (params.get('auth_token') || '').trim();
    const provider = (params.get('auth_provider') || '').trim();
    const linked = (params.get('auth_linked') || '').trim();
    const error = (params.get('auth_error') || '').trim();
    if (token) {
      setAuthToken(token);
    }
    // Clean sensitive parameters from browser history immediately
    const cleanUrl = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, '', cleanUrl);
    return {
      code: code || undefined,
      token: token || undefined,
      provider: provider || undefined,
      linked: linked || undefined,
      error: error || undefined,
    };
  } catch {
    return {};
  }
}

/**
 * Exchange a short-lived single-use OAuth `auth_code` for a session Bearer token.
 */
export async function exchangeAuthCode(code: string): Promise<CloudUser | null> {
  const clean = String(code || '').trim();
  if (!clean) return null;
  const base = getSyncApiBase();
  if (!base) throw new Error('동기화 API 서버 주소가 설정되지 않았습니다.');
  const resp = await fetch(`${base}/api/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: clean }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    user?: CloudUser;
    error?: string;
  };
  if (!resp.ok || !data.ok || !data.token) {
    throw new Error(data.error || '인증 코드 교환에 실패했습니다.');
  }
  setAuthToken(data.token);
  return data.user ? sanitizeCloudUser(data.user) : null;
}

const SAFE_AVATAR_HOSTS = new Set([
  'cdn.discordapp.com',
  'media.discordapp.net',
  'avatars.githubusercontent.com',
  'github.com',
]);

function sanitizeClientAvatarUrl(raw: string | undefined): string {
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return '';
    if (!SAFE_AVATAR_HOSTS.has(u.hostname.toLowerCase())) return '';
    return u.toString();
  } catch {
    return '';
  }
}

function sanitizeCloudUser(user: CloudUser): CloudUser {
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
  const headers = new Headers(init.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(`${base}${path}`, { ...init, headers });
}

export async function fetchAuthProviders(): Promise<AuthProviders> {
  const base = getSyncApiBase();
  if (!base) return { discord: false, github: false };
  try {
    const resp = await fetch(`${base}/api/auth/providers`);
    if (!resp.ok) return { discord: false, github: false };
    const data = (await resp.json()) as { discord?: boolean; github?: boolean };
    return { discord: Boolean(data.discord), github: Boolean(data.github) };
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
  return `${base}/api/auth/login/${provider}?redirect=${encodeURIComponent(redirect)}`;
}

export async function requestLinkProviderUrl(
  provider: 'discord' | 'github',
  customRedirect?: string,
): Promise<string> {
  const redirect = customRedirect || `${window.location.origin}${window.location.pathname}`;
  const resp = await apiFetch(`/api/auth/link/${provider}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect }),
  });
  const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; url?: string; error?: string };
  if (!resp.ok || !data.ok || !data.url) {
    throw new Error(data.error || '계정 연결 URL을 생성하지 못했습니다.');
  }
  return data.url;
}

export async function unlinkProvider(provider: 'discord' | 'github'): Promise<CloudUser> {
  const resp = await apiFetch(`/api/auth/link/${provider}`, {
    method: 'DELETE',
  });
  const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; user?: CloudUser; error?: string };
  if (!resp.ok || !data.ok || !data.user) {
    throw new Error(data.error || '연결 해제에 실패했습니다.');
  }
  return data.user;
}

export async function fetchCurrentUser(): Promise<CloudUser | null> {
  if (!getAuthToken() || !getSyncApiBase()) return null;
  try {
    const resp = await apiFetch('/api/auth/me');
    if (resp.status === 401) {
      setAuthToken('');
      return null;
    }
    if (!resp.ok) return null;
    const data = (await resp.json()) as { ok?: boolean; user?: CloudUser };
    return data.ok && data.user ? sanitizeCloudUser(data.user) : null;
  } catch {
    return null;
  }
}

export async function logoutCloudAccount(): Promise<void> {
  try {
    if (getAuthToken() && getSyncApiBase()) {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    }
  } catch {
    // ignore network failure on logout
  } finally {
    setAuthToken('');
  }
}

export async function logoutAllCloudDevices(): Promise<void> {
  try {
    if (getAuthToken() && getSyncApiBase()) {
      await apiFetch('/api/auth/logout-all', { method: 'POST' });
    }
  } finally {
    setAuthToken('');
  }
}

interface BookmarkObj {
  paipu_id?: string;
  round_idx?: number;
  step_idx?: number;
  seat_id?: number;
  scope?: string;
  created_at?: number;
  [k: string]: unknown;
}

function bookmarkKey(bm: BookmarkObj): string {
  return `${bm.scope || 'moment'}:${bm.paipu_id || ''}:${Number(bm.round_idx || 0)}:${Number(bm.step_idx || 0)}:${Number(bm.seat_id || 0)}`;
}

function readLocalBookmarks(): BookmarkObj[] {
  try {
    const raw = localStorage.getItem(BOOKMARKS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalBookmarks(list: BookmarkObj[]): void {
  try {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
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
  } catch {
    // ignore
  }
  return out;
}

function applyMergedSettings(remote: Record<string, unknown>): void {
  try {
    if (typeof remote.statsOnlyMine === 'boolean' && localStorage.getItem('pr_stats_only_mine') === null) {
      setStatsOnlyMine(remote.statsOnlyMine);
    }
    if (typeof remote.displayName === 'string') {
      const remoteTs = Number(remote.displayNameUpdatedAt || 0) || 0;
      const localTs = getUserDisplayNameUpdatedAt();
      if ((remoteTs > localTs && remoteTs > 0) || (remote.displayName.trim() && !getUserDisplayName() && localTs === 0)) {
        setUserDisplayName(remote.displayName, remoteTs || Date.now());
      }
    }
    if (typeof remote.primaryModel4p === 'string' && remote.primaryModel4p && !getPrimaryReviewModel('4p')) {
      setPrimaryReviewModel('4p', remote.primaryModel4p);
    }
    if (typeof remote.primaryModel3p === 'string' && remote.primaryModel3p && !getPrimaryReviewModel('3p')) {
      setPrimaryReviewModel('3p', remote.primaryModel3p);
    }
    if (Array.isArray(remote.libModelOrder4p) && getLibraryModelOrder('4p').length === 0) {
      setLibraryModelOrder('4p', remote.libModelOrder4p.map(String));
    }
    if (Array.isArray(remote.libModelOrder3p) && getLibraryModelOrder('3p').length === 0) {
      setLibraryModelOrder('3p', remote.libModelOrder3p.map(String));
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
  } catch {
    // ignore
  }
}

async function encodeJsonForUpload(obj: unknown): Promise<{ body: BodyInit; headers: Record<string, string> }> {
  const jsonText = JSON.stringify(obj);
  if (jsonText.length >= 1024 && typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      const rawBytes = new TextEncoder().encode(jsonText);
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

export async function pushStateToCloud(): Promise<void> {
  if (!getAuthToken() || !getSyncApiBase()) return;
  const payload = {
    nicknames: getUserNicknames(),
    bookmarks: { list: readLocalBookmarks() },
    settings: readLocalSettings(),
  };
  const encoded = await encodeJsonForUpload(payload);
  await apiFetch('/api/sync/state', {
    method: 'PUT',
    headers: encoded.headers,
    body: encoded.body,
  });
}

export async function pushReviewToCloud(rec: StoredReviewRecord): Promise<void> {
  if (!getAuthToken() || !getSyncApiBase()) return;
  const encoded = await encodeJsonForUpload({ record: rec });
  await apiFetch(`/api/sync/reviews/${encodeURIComponent(rec.id)}`, {
    method: 'PUT',
    headers: encoded.headers,
    body: encoded.body,
  });
}

export async function deleteReviewFromCloud(id: string): Promise<void> {
  if (!getAuthToken() || !getSyncApiBase()) return;
  await apiFetch(`/api/sync/reviews/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

let activeSyncPromise: Promise<SyncReport> | null = null;

/**
 * Full bidirectional sync between local IndexedDB/localStorage and cloud SQLite.
 * Deduplicates concurrent calls cleanly.
 */
export async function syncWithCloud(): Promise<SyncReport> {
  if (activeSyncPromise) return activeSyncPromise;
  activeSyncPromise = doSyncWithCloud().finally(() => {
    activeSyncPromise = null;
  });
  return activeSyncPromise;
}

async function doSyncWithCloud(): Promise<SyncReport> {
  if (!getAuthToken() || !getSyncApiBase()) {
    return { uploaded: 0, downloaded: 0, deletedLocal: 0, stateMerged: false, syncedAt: Date.now() };
  }

  const resp = await apiFetch('/api/sync/state');
  if (resp.status === 401) {
    setAuthToken('');
    throw new Error('로그인 세션이 만료되었습니다. 다시 로그인해 주세요.');
  }
  if (!resp.ok) {
    throw new Error(`클라우드 동기화 조회 실패 (HTTP ${resp.status})`);
  }

  const manifest = (await resp.json()) as {
    ok: boolean;
    state: {
      nicknames?: string[];
      bookmarks?: { list?: BookmarkObj[] } | BookmarkObj[];
      settings?: Record<string, unknown>;
      updatedAt?: number;
    };
    reviews: Array<{
      id: string;
      paipu_id: string;
      model_version: string;
      updated_at: number;
      deleted: boolean;
    }>;
  };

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
  const mergedEntries = saveUserNicknameEntries(mergedEntriesList);

  const localBms = readLocalBookmarks();
  const remoteBmsRaw = manifest.state?.bookmarks;
  const remoteBms: BookmarkObj[] = Array.isArray(remoteBmsRaw)
    ? remoteBmsRaw
    : Array.isArray(remoteBmsRaw?.list)
      ? remoteBmsRaw.list
      : [];
  const bmMap = new Map<string, BookmarkObj>();
  for (const bm of remoteBms) bmMap.set(bookmarkKey(bm), bm);
  for (const bm of localBms) bmMap.set(bookmarkKey(bm), bm);
  const mergedBms = Array.from(bmMap.values());
  writeLocalBookmarks(mergedBms);

  if (manifest.state?.settings && typeof manifest.state.settings === 'object') {
    applyMergedSettings(manifest.state.settings);
  }

  const stateNeedPush =
    mergedEntries.length !== remoteEntries.length ||
    mergedBms.length !== remoteBms.length ||
    !manifest.state?.updatedAt;
  if (stateNeedPush) {
    await pushStateToCloud();
  }

  // 2. Sync review library records
  const remoteActiveIds = new Set(manifest.reviews.filter((r) => !r.deleted).map((r) => r.id));
  await dedupeLocalLibraryRecords(remoteActiveIds);

  const localRecords = await loadAllLibraryRecords();
  const localById = new Map<string, StoredReviewRecord>();
  const localByPaipuModel = new Map<string, StoredReviewRecord[]>();
  const localPaipuModel = new Set<string>();
  for (const rec of localRecords) {
    localById.set(rec.id, rec);
    const pm = `${rec.paipu_id}::${rec.model_version.toLowerCase()}`;
    localPaipuModel.add(pm);
    const arr = localByPaipuModel.get(pm);
    if (arr) arr.push(rec);
    else localByPaipuModel.set(pm, [rec]);
  }

  const remoteById = new Map(manifest.reviews.map((r) => [r.id, r]));
  const remotePaipuModel = new Set(
    manifest.reviews
      .filter((r) => !r.deleted && r.paipu_id && r.model_version)
      .map((r) => `${r.paipu_id}::${r.model_version.toLowerCase()}`),
  );

  let downloaded = 0;
  let deletedLocal = 0;
  let uploaded = 0;

  // Apply remote tombstones & download missing remote reviews
  for (const r of manifest.reviews) {
    const pmKey = `${r.paipu_id}::${String(r.model_version || '').toLowerCase()}`;
    if (r.deleted) {
      if (localById.has(r.id)) {
        await deleteRawLibraryRecord(r.id);
        localById.delete(r.id);
        deletedLocal++;
      }
      // Also clean stale local copies of the same (paipu_id, model_version) created before the tombstone
      if (r.paipu_id && r.model_version && !remotePaipuModel.has(pmKey)) {
        const matches = localByPaipuModel.get(pmKey) || [];
        for (const loc of matches) {
          if (localById.has(loc.id) && (loc.created_at || 0) <= (r.updated_at || 0)) {
            await deleteRawLibraryRecord(loc.id);
            localById.delete(loc.id);
            deletedLocal++;
          }
        }
      }
      continue;
    }
    if (localById.has(r.id) || (r.paipu_id && localPaipuModel.has(pmKey))) {
      continue;
    }
    try {
      const rResp = await apiFetch(`/api/sync/reviews/${encodeURIComponent(r.id)}`);
      if (!rResp.ok) continue;
      const rData = (await rResp.json()) as { ok?: boolean; record?: StoredReviewRecord };
      if (rData.ok && rData.record?.payload) {
        await putRawLibraryRecord(rData.record);
        localById.set(rData.record.id, rData.record);
        localPaipuModel.add(pmKey);
        downloaded++;
      }
    } catch {
      // skip individual corrupted entry
    }
  }

  // Upload local reviews not yet present on cloud
  for (const rec of localRecords) {
    if (!localById.has(rec.id)) continue; // deleted by tombstone above
    const remote = remoteById.get(rec.id);
    if (remote) continue; // already exists or deleted on cloud
    const pmKey = `${rec.paipu_id}::${rec.model_version.toLowerCase()}`;
    if (remotePaipuModel.has(pmKey)) continue;
    try {
      await pushReviewToCloud(rec);
      remotePaipuModel.add(pmKey);
      uploaded++;
    } catch {
      // continue syncing remaining records
    }
  }

  const syncedAt = Date.now();
  setLastSyncAt(syncedAt);
  return {
    uploaded,
    downloaded,
    deletedLocal,
    stateMerged: stateNeedPush || remoteNicks.length > 0 || remoteBms.length > 0,
    syncedAt,
  };
}

let listenersInstalled = false;
let statePushTimer: number | null = null;

/**
 * Installs background listeners so local saves, deletions, nickname edits, and
 * bookmark changes automatically sync to the cloud when logged in.
 */
export function installAutoCloudSyncListeners(onSynced?: () => void): void {
  if (listenersInstalled || typeof window === 'undefined') return;
  listenersInstalled = true;

  const scheduleStatePush = () => {
    if (!getAuthToken() || !getSyncApiBase()) return;
    if (statePushTimer !== null) window.clearTimeout(statePushTimer);
    statePushTimer = window.setTimeout(() => {
      statePushTimer = null;
      void pushStateToCloud()
        .then(() => {
          setLastSyncAt(Date.now());
          onSynced?.();
        })
        .catch(() => {});
    }, 800);
  };

  window.addEventListener('pr-review-saved', (ev) => {
    if (!getAuthToken() || !getSyncApiBase()) return;
    const rec = (ev as CustomEvent<StoredReviewRecord>).detail;
    if (!rec?.id || !rec?.payload) return;
    void pushReviewToCloud(rec)
      .then(() => {
        setLastSyncAt(Date.now());
        onSynced?.();
      })
      .catch(() => {});
  });

  window.addEventListener('pr-review-deleted', (ev) => {
    if (!getAuthToken() || !getSyncApiBase()) return;
    const id = (ev as CustomEvent<string>).detail;
    if (!id) return;
    void deleteReviewFromCloud(id)
      .then(() => {
        setLastSyncAt(Date.now());
        onSynced?.();
      })
      .catch(() => {});
  });

  window.addEventListener('pr-state-changed', scheduleStatePush);
  window.addEventListener('pr-bookmarks-changed', scheduleStatePush);
}
