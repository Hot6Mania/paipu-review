import { beforeEach, describe, expect, it } from 'vitest';
import { resetAllAppSettings, RESETTABLE_SETTINGS_KEYS } from '../src/storage/settingsReset.ts';

function makeMockStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

describe('resetAllAppSettings', () => {
  beforeEach(() => {
    (globalThis as unknown as { localStorage: ReturnType<typeof makeMockStorage> }).localStorage =
      makeMockStorage();
  });

  it('clears all resettable UI/app settings while preserving user data and language', () => {
    // Seed resettable settings
    for (const k of RESETTABLE_SETTINGS_KEYS) {
      localStorage.setItem(k, 'custom_value');
    }
    localStorage.setItem('pr_theme', 'light');
    localStorage.setItem('pr_ai_colors_v1', JSON.stringify({ prism: '#ff0000' }));
    localStorage.setItem('pr_room_review_prefs_v1', JSON.stringify({ platforms: { majsoul: 'A' } }));

    // Seed preserved user data
    localStorage.setItem('pr_lang', 'en');
    localStorage.setItem('pr_user_nicknames', JSON.stringify(['CheeseNabe']));
    localStorage.setItem('holo_tracker_local_bookmarks_v1', JSON.stringify([{ paipu_id: 'abc' }]));
    localStorage.setItem('pr_cloud_auth_token_v1', JSON.stringify({ base: 'x', token: 'tok' }));
    localStorage.setItem('pr_saved_scenarios_v1', JSON.stringify([{ id: 's1' }]));

    resetAllAppSettings();

    for (const k of RESETTABLE_SETTINGS_KEYS) {
      expect(localStorage.getItem(k), `expected ${k} to be cleared`).toBeNull();
    }
    expect(localStorage.getItem('pr_theme')).toBe('system');
    expect(localStorage.getItem('pr_rv_prefs_updated_at')).not.toBeNull();

    // User data & current UI language must remain intact
    expect(localStorage.getItem('pr_lang')).toBe('en');
    expect(localStorage.getItem('pr_user_nicknames')).toBe(JSON.stringify(['CheeseNabe']));
    expect(localStorage.getItem('holo_tracker_local_bookmarks_v1')).toBe(JSON.stringify([{ paipu_id: 'abc' }]));
    expect(localStorage.getItem('pr_cloud_auth_token_v1')).toBe(JSON.stringify({ base: 'x', token: 'tok' }));
    expect(localStorage.getItem('pr_saved_scenarios_v1')).toBe(JSON.stringify([{ id: 's1' }]));
  });
});
