const NICKNAMES_KEY = 'pr_user_nicknames';
const QUIZ_STATS_KEY = 'pr_quiz_stats';
const STATS_ONLY_MINE_KEY = 'pr_stats_only_mine';

export function getStatsOnlyMine(): boolean {
  try {
    const raw = localStorage.getItem(STATS_ONLY_MINE_KEY);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
    // Default ON when the user has registered at least one nickname
    return getUserNicknames().length > 0;
  } catch {
    return false;
  }
}

export function setStatsOnlyMine(enabled: boolean): boolean {
  try {
    localStorage.setItem(STATS_ONLY_MINE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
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

export function getUserNicknames(): string[] {
  try {
    const raw = localStorage.getItem(NICKNAMES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((x) => String(x || '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export function saveUserNicknames(list: string[]): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of list) {
    const t = String(raw || '').trim();
    const low = t.toLowerCase();
    if (!t || seen.has(low)) continue;
    seen.add(low);
    clean.push(t);
  }
  try {
    localStorage.setItem(NICKNAMES_KEY, JSON.stringify(clean));
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  }
  return clean;
}

export function addUserNickname(name: string): string[] {
  const cur = getUserNicknames();
  return saveUserNicknames([...cur, name]);
}

export function removeUserNickname(name: string): string[] {
  const low = name.trim().toLowerCase();
  const cur = getUserNicknames();
  return saveUserNicknames(cur.filter((n) => n.toLowerCase() !== low));
}

export function matchesUserNickname(seatName: string, nicknames: string[]): boolean {
  if (!nicknames.length) return false;
  const target = String(seatName || '').trim().toLowerCase();
  if (!target) return false;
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

export function resetQuizStats(): QuizStats {
  const empty: QuizStats = { answered: 0, correct: 0, streak: 0, bestStreak: 0 };
  try {
    localStorage.setItem(QUIZ_STATS_KEY, JSON.stringify(empty));
  } catch {
    // ignore
  }
  return empty;
}
