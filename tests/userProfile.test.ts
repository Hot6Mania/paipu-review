import { beforeEach, describe, expect, it } from 'vitest';
import {
  addUserNicknameEntries,
  getDefaultStatsModePref,
  getPrimaryReviewModel,
  getQuizStats,
  getUserNicknameEntries,
  getUserNicknames,
  matchesUserNickname,
  recordQuizResult,
  removeUserNicknameEntry,
  resetQuizStreak,
  resolveDefaultStatsMode,
  setDefaultStatsModePref,
  setPrimaryReviewModel,
} from '../src/storage/userProfile.ts';

function makeMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('platform-scoped user nicknames & primary review models', () => {
  beforeEach(() => {
    (globalThis as unknown as { localStorage: Storage }).localStorage = makeMemoryStorage();
  });

  it('registers multiple alts per platform and matches platform-specifically', () => {
    addUserNicknameEntries(['ちぃず鍋', 'SubAccount1'], 'majsoul');
    addUserNicknameEntries(['TenhouMain'], 'tenhou');
    addUserNicknameEntries(['GlobalAlt'], 'all');

    const entries = getUserNicknameEntries();
    const flat = getUserNicknames();
    expect(entries).toHaveLength(4);
    expect(flat).toEqual(['ちぃず鍋', 'SubAccount1', 'TenhouMain', 'GlobalAlt']);

    expect(matchesUserNickname('ちぃず鍋', flat, 'majsoul', entries)).toBe(true);
    expect(matchesUserNickname('SubAccount1', flat, 'majsoul', entries)).toBe(true);
    expect(matchesUserNickname('ちぃず鍋', flat, 'tenhou', entries)).toBe(false);
    expect(matchesUserNickname('TenhouMain', flat, 'tenhou', entries)).toBe(true);
    expect(matchesUserNickname('GlobalAlt', flat, 'riichicity', entries)).toBe(true);
    // Local file with unknown platform matches any registered nickname
    expect(matchesUserNickname('ちぃず鍋', flat, 'local', entries)).toBe(true);

    removeUserNicknameEntry('SubAccount1', 'majsoul');
    expect(getUserNicknameEntries()).toHaveLength(3);
  });

  it('persists separate primary review models for 4P and 3P', () => {
    expect(getPrimaryReviewModel('4p')).toBe('');
    expect(getPrimaryReviewModel('3p')).toBe('');

    setPrimaryReviewModel('4p', 'miai-c');
    setPrimaryReviewModel('3p', 'epsilon-prism-3p-u3-v413');

    expect(getPrimaryReviewModel('4p')).toBe('miai-c');
    expect(getPrimaryReviewModel('3p')).toBe('epsilon-prism-3p-u3-v413');

    setPrimaryReviewModel('4p', '');
    expect(getPrimaryReviewModel('4p')).toBe('');
  });

  it('resolves default analytics mode by latest review (default), most reviewed, or fixed 4p/3p', () => {
    expect(getDefaultStatsModePref()).toBe('recent');
    setDefaultStatsModePref('most');
    expect(getDefaultStatsModePref()).toBe('most');

    const rows = [
      { mode: '4p' as const, createdAt: 1000, paipuId: 'g1' },
      { mode: '4p' as const, createdAt: 2000, paipuId: 'g2' },
      { mode: '3p' as const, createdAt: 3000, paipuId: 'g3' },
    ];
    expect(resolveDefaultStatsMode('recent', rows)).toBe('3p');
    expect(resolveDefaultStatsMode('most', rows)).toBe('4p');
    expect(resolveDefaultStatsMode('4p', rows)).toBe('4p');
    expect(resolveDefaultStatsMode('3p', rows)).toBe('3p');

    const only4p = [{ mode: '4p' as const, createdAt: 1000, paipuId: 'g1' }];
    expect(resolveDefaultStatsMode('3p', only4p)).toBe('4p');
    expect(resolveDefaultStatsMode('recent', [])).toBe('4p');
  });

  it('resets active quiz streak when starting a new quiz session while preserving totals and best streak', () => {
    recordQuizResult(true);
    recordQuizResult(true);
    expect(getQuizStats()).toEqual({ answered: 2, correct: 2, streak: 2, bestStreak: 2 });

    const afterReset = resetQuizStreak();
    expect(afterReset).toEqual({ answered: 2, correct: 2, streak: 0, bestStreak: 2 });

    const firstInNewSession = recordQuizResult(true);
    expect(firstInNewSession.prevStreak).toBe(0);
    expect(firstInNewSession.stats).toEqual({ answered: 3, correct: 3, streak: 1, bestStreak: 2 });
  });
});
