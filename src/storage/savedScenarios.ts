/**
 * Local browser storage for saved custom board scenarios ('내 국면').
 */

import { nextScenarioId, type SavedScenarioPreset, type ScenarioSnapshot } from '../editor/scenarioTypes.ts';

const STORAGE_KEY = 'paipu_saved_scenarios_v1';
const DRAFT_STORAGE_KEY = 'paipu_scenario_draft_v1';
const MAX_SAVED_SCENARIOS = 50;

export interface ScenarioDraft {
  snapshot: ScenarioSnapshot;
  editMode: 'free' | 'playthrough';
  revealOppHands: boolean;
  savedAt: number;
}

export function loadScenarioDraft(): ScenarioDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ScenarioDraft>;
    if (!parsed || !parsed.snapshot || !Array.isArray(parsed.snapshot.seats)) return null;
    return {
      snapshot: parsed.snapshot,
      editMode: parsed.editMode === 'playthrough' ? 'playthrough' : 'free',
      revealOppHands: Boolean(parsed.revealOppHands),
      savedAt: Number(parsed.savedAt || Date.now()),
    };
  } catch {
    return null;
  }
}

export function saveScenarioDraft(draft: ScenarioDraft): void {
  try {
    localStorage.setItem(
      DRAFT_STORAGE_KEY,
      JSON.stringify({
        snapshot: structuredClone(draft.snapshot),
        editMode: draft.editMode,
        revealOppHands: draft.revealOppHands,
        savedAt: draft.savedAt || Date.now(),
      }),
    );
  } catch {
    // ignore quota errors
  }
}

export function clearScenarioDraft(): void {
  try {
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function listSavedScenarios(): SavedScenarioPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is SavedScenarioPreset => Boolean(x && typeof x.id === 'string' && x.snapshot))
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  } catch {
    return [];
  }
}

export function saveScenarioPreset(title: string, snapshot: ScenarioSnapshot, existingId?: string): SavedScenarioPreset {
  const list = listSavedScenarios();
  const cleanTitle = String(title || '').trim() || defaultScenarioTitle(snapshot);
  const item: SavedScenarioPreset = {
    id: existingId || nextScenarioId('preset'),
    title: cleanTitle,
    savedAt: Date.now(),
    mode: snapshot.mode,
    snapshot: structuredClone(snapshot),
  };
  const next = [item, ...list.filter((x) => x.id !== item.id)].slice(0, MAX_SAVED_SCENARIOS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Retry trimming older items if localStorage is tight
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next.slice(0, 15)));
    } catch {
      // ignore
    }
  }
  return item;
}

export function deleteScenarioPreset(id: string): SavedScenarioPreset[] {
  const next = listSavedScenarios().filter((x) => x.id !== id);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function defaultScenarioTitle(snap: ScenarioSnapshot): string {
  const wKo = { E: '동', S: '남', W: '서', N: '북' }[snap.bakaze];
  const h = snap.honba > 0 ? ` ${snap.honba}본장` : '';
  const m = snap.mode === '3p' ? '3마' : '4마';
  return `${m} ${wKo}${snap.kyoku}국${h}`;
}
