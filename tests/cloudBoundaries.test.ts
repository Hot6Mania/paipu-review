import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildSocialLoginUrl, consumeAuthCallback, exchangeAuthCode, fetchCurrentUser, getAuthToken,
  getLastSyncAt, logoutAllCloudDevices, requestLinkProviderUrl, unlinkProvider, syncWithCloud, SyncConflictError,
} from '../src/storage/cloudSync.ts';
import {
  matchesDeletion, parseSyncManifest, sameReviewKey, validatedRecord,
} from '../src/storage/syncValidation.ts';
import { addUserNicknameEntries, getUserDisplayName, getUserNicknameEntries, setUserDisplayName } from '../src/storage/userProfile.ts';
import { normalizeApiBase, setSavedConvertApiUrl } from '../src/parsers/convertClient.ts';
import * as library from '../src/storage/reviewLibrary.ts';

vi.mock('../src/storage/reviewLibrary.ts', () => ({
  loadAllLibraryRecords: vi.fn(async () => []),
  putRawLibraryRecord: vi.fn(),
  deleteRawLibraryRecord: vi.fn(),
}));

const base = 'https://sync.example.test/team';
const api = vi.fn<typeof fetch>();
const storage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
};
function login(token = 'opaque') {
  localStorage.setItem('pr_auth_token', JSON.stringify({ base, token }));
}
function start() {
  return buildSocialLoginUrl('github', 'paipureview://auth');
}
const entry = { id: 'r1', paipu_id: 'g1', model_version: 'miai-b', updated_at: 100, deleted: false, focus_seat: 1 };
const record = {
  id: entry.id, paipu_id: entry.paipu_id, model_version: entry.model_version, focus_seat: 1,
  created_at: 90, seat_names: ['outdated'], summary_rating: 99,
  payload: {
    schema_version: 1, paipu_id: entry.paipu_id, model_version: entry.model_version, mode: '3p',
    seats: ['A', 'B', 'C'].map((nickname, seat_id) => ({ nickname, seat_id })), rounds: [],
  },
};
const settings = (displayName: string, displayNameUpdatedAt: number) => ({
  displayName, displayNameUpdatedAt, statsOnlyMine: true, nicknameEntries: [], primaryModel3p: '',
  primaryModel4p: '', libModelOrder3p: [], libModelOrder4p: [],
});
const manifest = (profile = settings('', 0), reviews: unknown[] = []) =>
  Response.json({ ok: true, state: { updatedAt: 1, settings: profile }, reviews });

beforeEach(() => {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
  vi.stubGlobal('fetch', api.mockReset());
  setSavedConvertApiUrl(base);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('API and login lifetime', () => {
  it('normalizes a deployment prefix and allows cleartext only on loopback', () => {
    expect(normalizeApiBase('https://SYNC.example.test:443/team/')).toBe(base);
    expect(normalizeApiBase('http://[::1]:8900')).toBe('http://[::1]:8900');
    expect(() => normalizeApiBase('http://sync.example.test')).toThrow();
    expect(() => normalizeApiBase(base + '?mode=1')).toThrow();
  });

  it('accepts a pending, unique, matching code exactly once', async () => {
    const fragment = '#auth_code=one&auth_provider=github';
    expect(consumeAuthCallback(fragment)).toEqual({});
    expect(start()).toContain(base + '/api/auth/login/github?');
    expect(consumeAuthCallback(fragment + '&auth_code=two')).toEqual({});
    expect(consumeAuthCallback('#auth_code=one&auth_provider=discord')).toEqual({});
    expect(consumeAuthCallback('#auth_linked=github')).toEqual({});
    expect(consumeAuthCallback(fragment)).toMatchObject({ code: 'one', provider: 'github' });
    expect(consumeAuthCallback(fragment)).toEqual({});
    api.mockResolvedValueOnce(Response.json({ ok: true, token: 'new' }));
    await exchangeAuthCode('one');
    expect(api).toHaveBeenCalledWith(base + '/api/auth/exchange', expect.objectContaining({
      redirect: 'error', cache: 'no-store', credentials: 'omit', body: JSON.stringify({ code: 'one' }),
    }));
    expect(getAuthToken()).toBe('new');
    expect(JSON.parse(localStorage.getItem('pr_auth_token') || '{}')).toEqual({ base, token: 'new' });
  });

  it('limits provider links to their own authorization endpoint and checks the returned identity', async () => {
    login();
    const github = 'https://github.com/login/oauth/authorize';
    const discord = 'https://discord.com/oauth2/authorize';
    const ownLinkStart = `${base}/api/auth/link-start/discord?ticket=abc123`;
    const redirect = 'paipureview://auth';
    api.mockResolvedValueOnce(Response.json({ ok: true, url: github }));
    await expect(requestLinkProviderUrl('github', redirect)).resolves.toBe(github);
    expect(consumeAuthCallback('#auth_linked=github')).toMatchObject({ linked: 'github' });
    api.mockResolvedValueOnce(Response.json({ ok: true, url: discord }));
    await expect(requestLinkProviderUrl('github', redirect)).rejects.toThrow();
    api.mockResolvedValueOnce(Response.json({ ok: true, url: discord }));
    await expect(requestLinkProviderUrl('discord', redirect)).resolves.toBe(discord);
    expect(consumeAuthCallback('#auth_linked=discord')).toMatchObject({ linked: 'discord' });
    api.mockResolvedValueOnce(Response.json({ ok: true, url: ownLinkStart }));
    await expect(requestLinkProviderUrl('discord', redirect)).resolves.toBe(ownLinkStart);
    expect(consumeAuthCallback('#auth_linked=discord')).toMatchObject({ linked: 'discord' });
    api.mockResolvedValueOnce(Response.json({ ok: true, user: {
      id: 'u', displayName: 'J', avatarUrl: 'https://images.example.test/user.png',
      identities: [{ provider: 'github', avatarUrl: 'https://avatars.githubusercontent.com/u/1' }],
    } }));
    expect(await unlinkProvider('discord')).toMatchObject({
      avatarUrl: '', identities: [{ avatarUrl: 'https://avatars.githubusercontent.com/u/1' }],
    });
    api.mockResolvedValueOnce(Response.json({ ok: true, user: { id: 'u', identities: {} } }));
    await expect(unlinkProvider('discord')).rejects.toThrow();
  });

  it('preserves pending login marker when an in-flight logout or 401 clears the old session', async () => {
    login('old-token');
    let resolveLogout!: (r: Response) => void;
    api.mockImplementationOnce(() => new Promise<Response>((res) => { resolveLogout = res; }));
    const logoutPromise = logoutAllCloudDevices().catch(() => {});
    // User starts a new Discord login right as old session ends
    buildSocialLoginUrl('discord', 'paipureview://auth');
    resolveLogout(new Response(null, { status: 401 }));
    await logoutPromise;
    expect(getAuthToken()).toBe('');
    expect(consumeAuthCallback('#auth_code=fresh_code&auth_provider=discord')).toMatchObject({
      code: 'fresh_code',
      provider: 'discord',
    });
  });

  it('rejects legacy tokens, expired markers, and server changes', () => {
    localStorage.setItem('pr_auth_token', 'legacy');
    expect(getAuthToken()).toBe('');
    start();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000);
    expect(consumeAuthCallback('#auth_code=one')).toEqual({});
    login();
    start();
    setSavedConvertApiUrl(base + '/other');
    expect(consumeAuthCallback('#auth_code=one')).toEqual({});
    expect(getAuthToken()).toBe('');
    setSavedConvertApiUrl(base);
    expect(getAuthToken()).toBe('');
  });

  it('does not invalidate a replacement session after a delayed 401', async () => {
    login();
    api.mockImplementationOnce(async (_url, init) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer opaque');
      expect(init?.redirect).toBe('error');
      login('next');
      return new Response(null, { status: 401 });
    });
    expect(await fetchCurrentUser()).toBeNull();
    expect(getAuthToken()).toBe('next');
  });

  it.each([200, 204, 401, 500])('checks logout status and response body (%i)', async (status) => {
    login();
    api.mockResolvedValueOnce(new Response(status === 200 ? 'maintenance' : null, { status }));
    if (status === 204) await expect(logoutAllCloudDevices()).resolves.toBeUndefined();
    else await expect(logoutAllCloudDevices()).rejects.toThrow();
    expect(getAuthToken()).toBe('');
  });
});

describe('manifest, data integrity and completion', () => {
  it('rejects duplicate ids, mixed record metadata and invalid seat indices', () => {
    expect(() => parseSyncManifest({ ok: true, reviews: [entry, entry] })).toThrow();
    expect(() => parseSyncManifest({ ok: true, reviews: [], state: { nicknames: ['n'.repeat(129)] } })).toThrow();
    for (const bad of [{ id: 'r2' }, { payload: { ...record.payload, paipu_id: 'other' } }, { focus_seat: 3 }]) {
      expect(() => validatedRecord({ ok: true, record: { ...record, ...bad } }, entry)).toThrow();
    }
    const clean = validatedRecord({ ok: true, record }, entry);
    expect(clean.seat_names).toEqual(['A', 'B', 'C']);
    expect(clean.summary_rating).toBeNull();
    expect(sameReviewKey(clean)).not.toEqual(sameReviewKey({ ...clean, focus_seat: 2 }));
    const deletion = { ...entry, deleted: true };
    expect(matchesDeletion(clean, deletion)).toBe(true);
    for (const variation of [{ id: 'r2' }, { focus_seat: 2 }, { updated_at: 89 }, { model_version: 'other' }]) {
      expect(matchesDeletion(clean, { ...deletion, ...variation })).toBe(false);
    }
  });

  it('preserves the last sync time and all records when a deletion conflicts', async () => {
    login();
    localStorage.setItem('pr_last_sync_at', '42');
    const local = validatedRecord({ ok: true, record }, entry);
    for (const change of [{ updated_at: 89 }, { focus_seat: 2 }]) {
      vi.mocked(library.loadAllLibraryRecords).mockResolvedValueOnce([local]);
      api.mockResolvedValueOnce(manifest(settings('', 0), [{ ...entry, deleted: true, ...change }]));
      await expect(syncWithCloud()).rejects.toBeInstanceOf(SyncConflictError);
      expect(library.deleteRawLibraryRecord).not.toHaveBeenCalled();
      expect(getLastSyncAt()).toBe(42);
    }
    vi.mocked(library.loadAllLibraryRecords).mockResolvedValueOnce([local]);
    api.mockResolvedValueOnce(manifest(settings('', 0), [{ ...entry, deleted: true }]));
    expect((await syncWithCloud()).deletedLocal).toBe(1);
    expect(library.deleteRawLibraryRecord).toHaveBeenCalledWith(entry.id);
  });

  it('sends a newer local preference once even when list counts are unchanged', async () => {
    login();
    setUserDisplayName('New', 20);
    api.mockResolvedValueOnce(manifest(settings('Old', 10)))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(manifest(settings('New', 20)));
    await syncWithCloud();
    expect(api.mock.calls[1][1]?.method).toBe('PUT');
    expect(JSON.parse(String(api.mock.calls[1][1]?.body)).settings.displayName).toBe('New');
    await syncWithCloud();
    expect(api).toHaveBeenCalledTimes(3);
    expect(getLastSyncAt()).toBeGreaterThan(0);
  });

  it('refreshes the UI for a remote preference alone without echoing a write', async () => {
    login();
    api.mockResolvedValueOnce(manifest(settings('Remote', 10)));
    expect((await syncWithCloud()).stateMerged).toBe(true);
    expect(getUserDisplayName()).toBe('Remote');
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('checks new and merged nickname lists before persisting changes', async () => {
    login();
    expect(() => addUserNicknameEntries(['n'.repeat(129)])).toThrow();
    addUserNicknameEntries(Array.from({ length: 512 }, (_, i) => `n${i}`));
    expect(() => addUserNicknameEntries(['more'])).toThrow();
    api.mockResolvedValueOnce(Response.json({ ok: true, reviews: [], state: { nicknames: ['remote'] } }));
    await expect(syncWithCloud()).rejects.toThrow();
    expect(getUserNicknameEntries()).toHaveLength(512);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('does not push stale settings back when local persistence fails', async () => {
    login();
    const set = localStorage.setItem;
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'pr_user_display_name') throw new Error('quota');
      set(key, value);
    });
    api.mockResolvedValueOnce(manifest(settings('New', 20)));
    await expect(syncWithCloud()).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(1);
    expect(getLastSyncAt()).toBe(0);
  });

  it('keeps the last successful time after a rejected write or storage failure', async () => {
    await expect(syncWithCloud()).rejects.toThrow();
    login();
    localStorage.setItem('pr_last_sync_at', '42');
    api.mockResolvedValueOnce(Response.json({ ok: true, reviews: [] }))
      .mockResolvedValueOnce(Response.json({ ok: false }));
    await expect(syncWithCloud()).rejects.toThrow();
    expect(getLastSyncAt()).toBe(42);
    api.mockResolvedValueOnce(manifest(settings('', 0), [entry]))
      .mockResolvedValueOnce(Response.json({ ok: true, record }));
    vi.mocked(library.putRawLibraryRecord).mockRejectedValueOnce(new Error('quota'));
    await expect(syncWithCloud()).rejects.toThrow('quota');
    expect(getLastSyncAt()).toBe(42);
    expect(library.deleteRawLibraryRecord).not.toHaveBeenCalled();
  });
});
