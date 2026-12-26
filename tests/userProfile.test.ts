import { beforeEach, describe, expect, it } from 'vitest';
import {
  addUserNicknameEntries,
  getPrimaryReviewModel,
  getUserNicknameEntries,
  getUserNicknames,
  matchesUserNickname,
  removeUserNicknameEntry,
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
});
