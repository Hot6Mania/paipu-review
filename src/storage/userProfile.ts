import { isShortText } from '../parsers/sanitize.ts';

const NICKNAMES_KEY = 'pr_user_nicknames';
const NICKNAME_ENTRIES_KEY = 'pr_user_nickname_entries_v2';
const DISPLAY_NAME_KEY = 'pr_user_display_name';
const DISPLAY_NAME_TS_KEY = 'pr_user_display_name_ts';
const QUIZ_STATS_KEY = 'pr_quiz_stats';
const STATS_ONLY_MINE_KEY = 'pr_stats_only_mine';
const PRIMARY_MODEL_4P_KEY = 'pr_primary_model_4p';
const PRIMARY_MODEL_3P_KEY = 'pr_primary_model_3p';
const LIB_MODEL_ORDER_4P_KEY = 'pr_lib_model_order_4p';
const LIB_MODEL_ORDER_3P_KEY = 'pr_lib_model_order_3p';
const DEFAULT_STATS_MODE_KEY = 'pr_default_stats_mode';

export type DefaultStatsModePref = 'recent' | 'most' | '4p' | '3p';

export function getDefaultStatsModePref(): DefaultStatsModePref {
  try {
    const raw = (localStorage.getItem(DEFAULT_STATS_MODE_KEY) || '').trim();
    if (raw === 'recent' || raw === 'most' || raw === '4p' || raw === '3p') return raw;
  } catch {
    // ignore
  }
  return 'recent';
}

export function setDefaultStatsModePref(pref: DefaultStatsModePref, strict = false): DefaultStatsModePref {
  try {
    localStorage.setItem(DEFAULT_STATS_MODE_KEY, pref);
  } catch {
    if (strict) throw new Error('기기 설정을 저장하지 못했습니다.');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  }
  return pref;
}

/**
 * Resolve which mode ('4p' | '3p') should open by default in Analytics & Play Style
 * based on user preference (`recent` = most recently reviewed, `most` = most reviews,
 * or pinned `4p` / `3p`), safely falling back when the chosen mode has 0 games.
 */
export function resolveDefaultStatsMode(
  pref: DefaultStatsModePref,
  rows: ReadonlyArray<{ mode: '4p' | '3p'; createdAt?: number; paipuId?: string }>,
): '4p' | '3p' {
  if (!rows.length) return pref === '3p' ? '3p' : '4p';
  const ids4 = new Set<string>();
  const ids3 = new Set<string>();
  let cnt4 = 0;
  let cnt3 = 0;
  let latestMode: '4p' | '3p' = '4p';
  let latestTs = -1;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.mode === '3p') {
      cnt3++;
      if (r.paipuId) ids3.add(r.paipuId);
    } else {
      cnt4++;
      if (r.paipuId) ids4.add(r.paipuId);
    }
    const ts = Number(r.createdAt || 0);
    if (ts > latestTs) {
      latestTs = ts;
      latestMode = r.mode;
    }
  }

  if (cnt4 === 0 && cnt3 > 0) return '3p';
  if (cnt3 === 0 && cnt4 > 0) return '4p';

  if (pref === '4p') return '4p';
  if (pref === '3p') return '3p';
  if (pref === 'most') {
    const g4 = ids4.size || cnt4;
    const g3 = ids3.size || cnt3;
    if (g3 > g4) return '3p';
    if (g4 > g3) return '4p';
    return latestMode;
  }
  return latestMode;
}

export function getUserDisplayName(): string {
  try {
    return (localStorage.getItem(DISPLAY_NAME_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function getUserDisplayNameUpdatedAt(): number {
  try {
    return Number(localStorage.getItem(DISPLAY_NAME_TS_KEY) || '0') || 0;
  } catch {
    return 0;
  }
}

export function setUserDisplayName(name: string, updatedAt = Date.now(), strict = false): string {
  const clean = String(name || '').trim().slice(0, 32);
  try {
    if (clean) localStorage.setItem(DISPLAY_NAME_KEY, clean);
    else localStorage.removeItem(DISPLAY_NAME_KEY);
    localStorage.setItem(DISPLAY_NAME_TS_KEY, String(updatedAt));
  } catch {
    if (strict) throw new Error('기기 설정을 저장하지 못했습니다.');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  }
  return clean;
}

/** Resolve effective display name for UI & Live AI Match: custom display name -> first registered nickname -> cloud account name -> '나'. */
export function resolveEffectivePlayerName(cloudDisplayName?: string): string {
  const custom = getUserDisplayName();
  if (custom) return custom;
  const nicks = getUserNicknameEntries();
  if (nicks.length > 0 && nicks[0].name) return nicks[0].name;
  const cloud = String(cloudDisplayName || '').trim();
  if (cloud) return cloud;
  return '나';
}

export function getPrimaryReviewModel(mode: '4p' | '3p'): string {
  try {
    return (localStorage.getItem(mode === '3p' ? PRIMARY_MODEL_3P_KEY : PRIMARY_MODEL_4P_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setPrimaryReviewModel(mode: '4p' | '3p', modelVersion: string, strict = false): string {
  const clean = String(modelVersion || '').trim();
  const key = mode === '3p' ? PRIMARY_MODEL_3P_KEY : PRIMARY_MODEL_4P_KEY;
  try {
    if (clean) localStorage.setItem(key, clean);
    else localStorage.removeItem(key);
  } catch {
    if (strict) throw new Error('기기 설정을 저장하지 못했습니다.');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  }
  return clean;
}

export function getLibraryModelOrder(mode: '4p' | '3p'): string[] {
  const key = mode === '3p' ? LIB_MODEL_ORDER_3P_KEY : LIB_MODEL_ORDER_4P_KEY;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const x of parsed) {
      const s = String(x || '').trim();
      const low = s.toLowerCase();
      if (!s || seen.has(low)) continue;
      seen.add(low);
      out.push(s);
    }
    return out;
  } catch {
    return [];
  }
}

export function setLibraryModelOrder(mode: '4p' | '3p', order: string[], strict = false): string[] {
  const key = mode === '3p' ? LIB_MODEL_ORDER_3P_KEY : LIB_MODEL_ORDER_4P_KEY;
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const x of order) {
    const s = String(x || '').trim();
    const low = s.toLowerCase();
    if (!s || seen.has(low)) continue;
    seen.add(low);
    clean.push(s);
  }
  try {
    if (clean.length) localStorage.setItem(key, JSON.stringify(clean));
    else localStorage.removeItem(key);
  } catch {
    if (strict) throw new Error('기기 설정을 저장하지 못했습니다.');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  }
  return clean;
}

export type NicknamePlatform = 'majsoul' | 'tenhou' | 'riichicity' | 'holojong' | 'all';

export const NICKNAME_PLATFORMS: readonly NicknamePlatform[] = [
  'majsoul',
  'tenhou',
  'riichicity',
  'holojong',
  'all',
];

export const NICKNAME_PLATFORM_LABELS: Record<NicknamePlatform, string> = {
  majsoul: '작혼',
  tenhou: '천봉',
  riichicity: '마작일번가',
  holojong: '홀로라이브 마작',
  all: '전체 공통',
};

export interface NicknameEntry {
  name: string;
  platform: NicknamePlatform;
}

export function normalizeNicknamePlatform(raw: unknown): NicknamePlatform {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'majsoul' || s === 'tenhou' || s === 'riichicity' || s === 'holojong' || s === 'all') {
    return s;
  }
  return 'all';
}

export function getStatsOnlyMine(): boolean {
  try {
    const raw = localStorage.getItem(STATS_ONLY_MINE_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function setStatsOnlyMine(enabled: boolean, strict = false): boolean {
  try {
    localStorage.setItem(STATS_ONLY_MINE_KEY, enabled ? '1' : '0');
  } catch {
    if (strict) throw new Error('기기 설정을 저장하지 못했습니다.');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  }
  return enabled;
}

export interface QuizStats {
  answered: number;
  correct: number;
  streak: number;
  bestStreak: number;
}

export function dedupeEntries(rawList: NicknameEntry[]): NicknameEntry[] {
  const seen = new Set<string>();
  const clean: NicknameEntry[] = [];
  for (const item of rawList) {
    const name = String(item?.name || '').trim();
    if (!name) continue;
    const platform = normalizeNicknamePlatform(item?.platform);
    const key = `${platform}::${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push({ name, platform });
  }
  return clean;
}

function flatNamesFromEntries(entries: NicknameEntry[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    const low = e.name.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(e.name);
  }
  return out;
}

export function getUserNicknameEntries(): NicknameEntry[] {
  try {
    const rawV2 = localStorage.getItem(NICKNAME_ENTRIES_KEY);
    if (rawV2 !== null) {
      const parsed = JSON.parse(rawV2);
      if (Array.isArray(parsed)) {
        return dedupeEntries(
          parsed.map((x) =>
            typeof x === 'string'
              ? { name: x, platform: 'all' as NicknamePlatform }
              : { name: String(x?.name || ''), platform: normalizeNicknamePlatform(x?.platform) },
          ),
        );
      }
    }
    // Auto-migrate legacy flat nicknames as platform='all'
    const rawV1 = localStorage.getItem(NICKNAMES_KEY);
    if (!rawV1) return [];
    const parsedV1 = JSON.parse(rawV1);
    if (!Array.isArray(parsedV1)) return [];
    return dedupeEntries(
      parsedV1.map((x) => ({ name: String(x || ''), platform: 'all' as NicknamePlatform })),
    );
  } catch {
    return [];
  }
}

export function saveUserNicknameEntries(entries: NicknameEntry[], strict = false): NicknameEntry[] {
  const clean = dedupeEntries(entries);
  const flat = flatNamesFromEntries(clean);
  try {
    localStorage.setItem(NICKNAME_ENTRIES_KEY, JSON.stringify(clean));
    localStorage.setItem(NICKNAMES_KEY, JSON.stringify(flat));
  } catch {
    if (strict) throw new Error('기기 설정을 저장하지 못했습니다.');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  }
  return clean;
}

export function addUserNicknameEntry(
  name: string,
  platform: NicknamePlatform = 'all',
): NicknameEntry[] {
  return addUserNicknameEntries([name], platform);
}

export function addUserNicknameEntries(
  names: string[],
  platform: NicknamePlatform = 'all',
): NicknameEntry[] {
  const cur = getUserNicknameEntries();
  const normPlat = normalizeNicknamePlatform(platform);
  const extras = names.map((name) => ({ name, platform: normPlat }));
  const merged = dedupeEntries([...cur, ...extras]);
  if (merged.length > 512 || merged.some((item) => !isShortText(item.name, 128))) {
    throw new Error('닉네임은 각각 128자 이내로 최대 512개까지 등록할 수 있습니다.');
  }
  return saveUserNicknameEntries(merged, true);
}

export function removeUserNicknameEntry(
  name: string,
  platform?: NicknamePlatform,
): NicknameEntry[] {
  const low = name.trim().toLowerCase();
  const cur = getUserNicknameEntries();
  return saveUserNicknameEntries(
    cur.filter((e) => {
      if (e.name.toLowerCase() !== low) return true;
      if (platform && e.platform !== platform) return true;
      return false;
    }),
  );
}

export function getUserNicknames(): string[] {
  return flatNamesFromEntries(getUserNicknameEntries());
}

export function saveUserNicknames(list: string[]): string[] {
  const existing = getUserNicknameEntries();
  const wanted = new Map<string, string>();
  for (const raw of list) {
    const t = String(raw || '').trim();
    const low = t.toLowerCase();
    if (!t || wanted.has(low)) continue;
    wanted.set(low, t);
  }
  // Preserve platform tags for existing entries still in wanted
  const next: NicknameEntry[] = [];
  const covered = new Set<string>();
  for (const e of existing) {
    const low = e.name.toLowerCase();
    if (wanted.has(low)) {
      next.push(e);
      covered.add(low);
    }
  }
  for (const [low, name] of wanted.entries()) {
    if (!covered.has(low)) {
      next.push({ name, platform: 'all' });
    }
  }
  const saved = saveUserNicknameEntries(next);
  return flatNamesFromEntries(saved);
}

export function addUserNickname(name: string, platform: NicknamePlatform = 'all'): string[] {
  const saved = addUserNicknameEntry(name, platform);
  return flatNamesFromEntries(saved);
}

export function removeUserNickname(name: string, platform?: NicknamePlatform): string[] {
  const saved = removeUserNicknameEntry(name, platform);
  return flatNamesFromEntries(saved);
}

export function matchesUserNickname(
  seatName: string,
  nicknames: string[],
  platform?: string,
  entries?: NicknameEntry[],
): boolean {
  const target = String(seatName || '').trim().toLowerCase();
  if (!target) return false;

  const normPlatform =
    platform && platform !== 'local' && platform !== 'all'
      ? normalizeNicknamePlatform(platform)
      : undefined;

  if (entries && entries.length > 0) {
    return entries.some(
      (e) =>
        e.name.trim().toLowerCase() === target &&
        (!normPlatform || e.platform === 'all' || e.platform === normPlatform),
    );
  }

  if (!nicknames.length) return false;

  if (normPlatform) {
    const stored = getUserNicknameEntries();
    if (stored.length > 0) {
      const storedNames = new Set(stored.map((e) => e.name.toLowerCase()));
      if (storedNames.has(target)) {
        return stored.some(
          (e) =>
            e.name.toLowerCase() === target &&
            (e.platform === 'all' || e.platform === normPlatform),
        );
      }
    }
  }

  return nicknames.some((n) => n.trim().toLowerCase() === target);
}

export function getQuizStats(): QuizStats {
  try {
    const raw = localStorage.getItem(QUIZ_STATS_KEY);
    if (!raw) return { answered: 0, correct: 0, streak: 0, bestStreak: 0 };
    const p = JSON.parse(raw) as Partial<QuizStats>;
    return {
      answered: Math.max(0, Number(p.answered || 0)),
      correct: Math.max(0, Number(p.correct || 0)),
      streak: Math.max(0, Number(p.streak || 0)),
      bestStreak: Math.max(0, Number(p.bestStreak || 0)),
    };
  } catch {
    return { answered: 0, correct: 0, streak: 0, bestStreak: 0 };
  }
}

export function recordQuizResult(isCorrect: boolean): { stats: QuizStats; prevStreak: number } {
  const cur = getQuizStats();
  const prevStreak = cur.streak;
  const nextStreak = isCorrect ? cur.streak + 1 : 0;
  const next: QuizStats = {
    answered: cur.answered + 1,
    correct: cur.correct + (isCorrect ? 1 : 0),
    streak: nextStreak,
    bestStreak: Math.max(cur.bestStreak, nextStreak),
  };
  try {
    localStorage.setItem(QUIZ_STATS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return { stats: next, prevStreak };
}

export function resetQuizStreak(): QuizStats {
  const cur = getQuizStats();
  const next: QuizStats = { ...cur, streak: 0 };
  try {
    localStorage.setItem(QUIZ_STATS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function resetQuizStats(): QuizStats {
  const empty: QuizStats = { answered: 0, correct: 0, streak: 0, bestStreak: 0 };
  try {
    localStorage.setItem(QUIZ_STATS_KEY, JSON.stringify(empty));
  } catch {
    // ignore
  }
  return empty;
}
