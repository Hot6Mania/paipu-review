/**
 * Local browser storage for saved custom board scenarios ('내 국면').
 */

import { nextScenarioId, type SavedScenarioPreset, type ScenarioSnapshot } from '../editor/scenarioTypes.ts';
import { formatShorthandTiles } from '../editor/scenarioShorthand.ts';

const STORAGE_KEY = 'paipu_saved_scenarios_v1';
const HISTORY_STORAGE_KEY = 'paipu_scenario_history_v1';
const DRAFT_STORAGE_KEY = 'paipu_scenario_draft_v2';
const MAX_SAVED_SCENARIOS = 50;
const MAX_HISTORY_RECORDS = 30;

export type ScenarioHistoryReason = 'ai' | 'play' | 'export' | 'auto';

export interface ScenarioHistoryRecord {
  id: string;
  title: string;
  summary: string;
  savedAt: number;
  mode: '3p' | '4p';
  reason: ScenarioHistoryReason;
  signature: string;
  snapshot: ScenarioSnapshot;
}

export function hasAnyScenarioContent(snap: ScenarioSnapshot): boolean {
  if (snap.doraIndicators.length > 0) return true;
  if (snap.turn.drawnTile) return true;
  return snap.seats.some(
    (st) => st.hand.length > 0 || st.river.length > 0 || st.melds.length > 0 || (st.kitaCount || 0) > 0,
  );
}

function scenarioContentSignature(snap: ScenarioSnapshot): string {
  const hero = snap.seats[snap.heroSeat];
  return JSON.stringify({
    m: snap.mode,
    rt: snap.roundType,
    b: snap.bakaze,
    k: snap.kyoku,
    h: snap.honba,
    ky: snap.kyotaku,
    o: snap.oya,
    hs: snap.heroSeat,
    d: snap.doraIndicators,
    t: snap.turn,
    s: snap.seats.map((st) => ({
      sc: st.score,
      r: st.riichi,
      ki: st.kitaCount,
      hd: st === hero || st.handPinned ? st.hand : [],
      rv: st.river.map((x) => `${x.tile}${x.tsumogiri ? 't' : ''}${x.riichi ? 'r' : ''}`),
      ml: st.melds.map((m) => `${m.type}:${m.tiles.join(',')}:${m.fromSeat ?? ''}`),
    })),
  });
}

export function summarizeScenarioRecord(snap: ScenarioSnapshot): string {
  const hero = snap.seats[snap.heroSeat];
  const handTiles = hero ? [...hero.hand, ...(snap.turn.kind === 'self_tsumo' && snap.turn.drawnTile ? [snap.turn.drawnTile] : [])] : [];
  const shortHand = handTiles.length ? formatShorthandTiles(handTiles) : '손패 없음';
  const totalDiscards = snap.seats.reduce((acc, st) => acc + st.river.length, 0);
  const totalMelds = snap.seats.reduce((acc, st) => acc + st.melds.length, 0);
  const metaParts: string[] = [];
  if (totalDiscards > 0) metaParts.push(`타패 ${totalDiscards}`);
  if (totalMelds > 0) metaParts.push(`후로 ${totalMelds}`);
  return metaParts.length ? `${shortHand} · ${metaParts.join(' · ')}` : shortHand;
}

export function listScenarioHistory(): ScenarioHistoryRecord[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is ScenarioHistoryRecord => Boolean(x && typeof x.id === 'string' && x.snapshot))
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  } catch {
    return [];
  }
}

export function recordScenarioHistory(
  snapshot: ScenarioSnapshot,
  reason: ScenarioHistoryReason = 'auto',
  customTitle?: string,
): ScenarioHistoryRecord | null {
  if (!hasAnyScenarioContent(snapshot)) return null;
  const list = listScenarioHistory();
  const sig = scenarioContentSignature(snapshot);
  const existing = list.find((x) => x.signature === sig);
  const item: ScenarioHistoryRecord = {
    id: existing?.id || nextScenarioId('hist'),
    title: String(customTitle || '').trim() || existing?.title || defaultScenarioTitle(snapshot),
    summary: summarizeScenarioRecord(snapshot),
    savedAt: Date.now(),
    mode: snapshot.mode,
    reason,
    signature: sig,
    snapshot: structuredClone(snapshot),
  };
  const next = [item, ...list.filter((x) => x.id !== item.id && x.signature !== sig)].slice(0, MAX_HISTORY_RECORDS);
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next.slice(0, 10)));
    } catch {
      // ignore
    }
  }
  return item;
}

export function deleteScenarioHistory(id: string): ScenarioHistoryRecord[] {
  const next = listScenarioHistory().filter((x) => x.id !== id);
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function clearScenarioHistory(): void {
  try {
    localStorage.removeItem(HISTORY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function renameScenarioPreset(id: string, newTitle: string): SavedScenarioPreset[] {
  const clean = String(newTitle || '').trim();
  const list = listSavedScenarios();
  if (!clean) return list;
  const next = list.map((x) => (x.id === id ? { ...x, title: clean } : x));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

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
