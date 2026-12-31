/**
 * Persistent local storage for custom board scenarios ('국면 제작기'):
 *  - Automatic creation + AI review history (`paipu_scenario_history_v2`, up to 80 items)
 *  - Saved presets (`paipu_saved_scenarios_v2`, up to 80 items)
 *  - Live auto-saved draft (`paipu_scenario_draft_v3`)
 *
 * Uses extreme bit-level & columnar `PSC1` (+ `PME4` range-coded MJAI synth) compression
 * and transparently migrates / reads all legacy v1/v2 plain-JSON records.
 */

import type { GameMode } from '../engines/types.ts';
import {
  nextScenarioId,
  type SavedScenarioPreset,
  type ScenarioSnapshot,
} from '../editor/scenarioTypes.ts';
import { formatShorthandTiles } from '../editor/scenarioShorthand.ts';
import {
  decodeScenarioPsc1String,
  encodeScenarioPsc1String,
  isPsc1String,
  scenarioContentHash,
  type ScenarioSavedAiEval,
  type ScenarioSavedAiState,
} from './scenarioCodec.ts';

// New PSC1 compressed storage keys
const PRESET_STORAGE_KEY_V2 = 'paipu_saved_scenarios_v2';
const HISTORY_STORAGE_KEY_V2 = 'paipu_scenario_history_v2';
const DRAFT_STORAGE_KEY_V3 = 'paipu_scenario_draft_v3';

// Legacy plain-JSON storage keys (auto-migrated on first read)
const LEGACY_PRESET_STORAGE_KEY = 'paipu_saved_scenarios_v1';
const LEGACY_HISTORY_STORAGE_KEY = 'paipu_scenario_history_v1';
const LEGACY_DRAFT_STORAGE_KEY = 'paipu_scenario_draft_v2';

export const MAX_SAVED_SCENARIOS = 80;
export const MAX_HISTORY_RECORDS = 80;

export type ScenarioHistoryReason = 'ai' | 'play' | 'photo' | 'import' | 'export' | 'auto';

export interface ScenarioAiSummary {
  modelCount: number;
  models: string[];
  bestAction?: string;
  bestProb?: number;
  evaluatedAt: number;
}

export interface ScenarioHistoryRecord {
  id: string;
  title: string;
  summary: string;
  savedAt: number;
  mode: GameMode;
  reason: ScenarioHistoryReason;
  signature: string;
  snapshot: ScenarioSnapshot;
  aiState?: ScenarioSavedAiState | null;
  aiSummary?: ScenarioAiSummary | null;
  rawBytes?: number;
  compressedBytes?: number;
}

export interface SavedScenarioPresetWithAi extends SavedScenarioPreset {
  aiState?: ScenarioSavedAiState | null;
  aiSummary?: ScenarioAiSummary | null;
}

export interface CompactScenarioHistoryEntry {
  id: string;
  title: string;
  summary: string;
  savedAt: number;
  mode: GameMode;
  reason: ScenarioHistoryReason;
  sig: string;
  aiSummary?: ScenarioAiSummary;
  rawBytes?: number;
  compBytes?: number;
  psc1: string;
}

export interface CompactScenarioPresetEntry {
  id: string;
  title: string;
  summary?: string;
  savedAt: number;
  mode: GameMode;
  aiSummary?: ScenarioAiSummary;
  rawBytes?: number;
  compBytes?: number;
  psc1: string;
}

interface CompactScenarioDraftEntry {
  editMode: 'free' | 'playthrough';
  revealOppHands: boolean;
  savedAt: number;
  activeHistoryId?: string | null;
  psc1: string;
}

export interface ScenarioDraft {
  snapshot: ScenarioSnapshot;
  editMode: 'free' | 'playthrough';
  revealOppHands: boolean;
  savedAt: number;
  aiState?: ScenarioSavedAiState | null;
  activeHistoryId?: string | null;
}

function notifyScenariosChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  }
}

export function hasAnyScenarioContent(snap: ScenarioSnapshot): boolean {
  if (!snap || !Array.isArray(snap.seats)) return false;
  if (snap.doraIndicators.length > 0) return true;
  if (snap.turn?.drawnTile) return true;
  return snap.seats.some(
    (st) => st.hand.length > 0 || st.river.length > 0 || st.melds.length > 0 || (st.kitaCount || 0) > 0,
  );
}

export function summarizeScenarioRecord(snap: ScenarioSnapshot): string {
  const hero = snap.seats[snap.heroSeat];
  const handTiles = hero
    ? [...hero.hand, ...(snap.turn.kind === 'self_tsumo' && snap.turn.drawnTile ? [snap.turn.drawnTile] : [])]
    : [];
  const shortHand = handTiles.length ? formatShorthandTiles(handTiles) : '손패 없음';
  const totalDiscards = snap.seats.reduce((acc, st) => acc + st.river.length, 0);
  const totalMelds = snap.seats.reduce((acc, st) => acc + st.melds.length, 0);
  const metaParts: string[] = [];
  if (totalDiscards > 0) metaParts.push(`타패 ${totalDiscards}`);
  if (totalMelds > 0) metaParts.push(`후로 ${totalMelds}`);
  return metaParts.length ? `${shortHand} · ${metaParts.join(' · ')}` : shortHand;
}

export function buildScenarioAiSummary(aiState?: ScenarioSavedAiState | null): ScenarioAiSummary | null {
  if (!aiState || !Array.isArray(aiState.evals) || aiState.evals.length === 0) return null;
  const okEvals = aiState.evals.filter((e) => e.ok && Array.isArray(e.candidates) && e.candidates.length > 0);
  if (!okEvals.length) return null;
  const primary =
    (aiState.evals[aiState.focusModelIdx]?.ok ? aiState.evals[aiState.focusModelIdx] : null) ?? okEvals[0];
  const topCand = primary.candidates[0];
  return {
    modelCount: okEvals.length,
    models: okEvals.map((e) => e.shortLabel || e.modelVersion).slice(0, 8),
    bestAction: topCand?.action || primary.best || undefined,
    bestProb: typeof topCand?.prob === 'number' && Number.isFinite(topCand.prob) ? topCand.prob : undefined,
    evaluatedAt: Number(aiState.evaluatedAt || Date.now()),
  };
}

export function mergeSavedAiStates(
  prev?: ScenarioSavedAiState | null,
  next?: ScenarioSavedAiState | null,
): ScenarioSavedAiState | null {
  const hasPrev = Boolean(prev && Array.isArray(prev.evals) && prev.evals.length > 0);
  const hasNext = Boolean(next && Array.isArray(next.evals) && next.evals.length > 0);
  if (!hasPrev && !hasNext) return null;
  if (!hasNext) return prev!;
  if (!hasPrev) return next!;

  // Merge evals by lowercase modelVersion (newer run replaces older for the same model; other models are kept)
  const mergedMap = new Map<string, ScenarioSavedAiEval>();
  for (const e of prev!.evals) {
    mergedMap.set(String(e.modelVersion || e.modelKey).toLowerCase(), e);
  }
  for (const e of next!.evals) {
    const k = String(e.modelVersion || e.modelKey).toLowerCase();
    const old = mergedMap.get(k);
    // Do not overwrite an existing successful eval with a failed one
    if (old && old.ok && !e.ok) continue;
    mergedMap.set(k, e);
  }
  // Keep newest run's evals in front so focusModelIdx stays intuitive
  const nextKeys = new Set(next!.evals.map((e) => String(e.modelVersion || e.modelKey).toLowerCase()));
  const ordered: ScenarioSavedAiEval[] = [];
  for (const e of next!.evals) {
    const k = String(e.modelVersion || e.modelKey).toLowerCase();
    const picked = mergedMap.get(k);
    if (picked) ordered.push(picked);
  }
  for (const [k, e] of mergedMap.entries()) {
    if (!nextKeys.has(k)) ordered.push(e);
  }
  return {
    evaluatedAt: Math.max(prev!.evaluatedAt || 0, next!.evaluatedAt || 0, Date.now()),
    focusModelIdx: Math.max(0, Math.min(ordered.length - 1, next!.focusModelIdx ?? 0)),
    evals: ordered,
    synth: next!.synth ?? prev!.synth ?? null,
  };
}

function isValidSnapshotShape(snap: unknown): snap is ScenarioSnapshot {
  if (!snap || typeof snap !== 'object') return false;
  const s = snap as Partial<ScenarioSnapshot>;
  return (
    (s.mode === '3p' || s.mode === '4p') &&
    Array.isArray(s.seats) &&
    s.seats.length >= 3 &&
    s.seats.length <= 4 &&
    Array.isArray(s.doraIndicators) &&
    Boolean(s.turn && typeof s.turn === 'object')
  );
}

function normalizeReason(r: unknown): ScenarioHistoryReason {
  if (r === 'ai' || r === 'play' || r === 'photo' || r === 'import' || r === 'export' || r === 'auto') return r;
  return 'auto';
}

function encodeHistoryToCompact(rec: ScenarioHistoryRecord): CompactScenarioHistoryEntry {
  const { encoded, rawBytes, compressedBytes } = encodeScenarioPsc1String({
    snapshot: rec.snapshot,
    aiState: rec.aiState ?? null,
  });
  const aiSummary = buildScenarioAiSummary(rec.aiState) ?? rec.aiSummary ?? undefined;
  const out: CompactScenarioHistoryEntry = {
    id: rec.id,
    title: rec.title,
    summary: rec.summary || summarizeScenarioRecord(rec.snapshot),
    savedAt: rec.savedAt,
    mode: rec.snapshot.mode,
    reason: rec.reason,
    sig: rec.signature && rec.signature.length <= 32 ? rec.signature : scenarioContentHash(rec.snapshot),
    rawBytes,
    compBytes: compressedBytes,
    psc1: encoded,
  };
  if (aiSummary) out.aiSummary = aiSummary;
  return out;
}

function decodeAnyHistoryEntry(raw: unknown): ScenarioHistoryRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id) return null;

  let snapshot: ScenarioSnapshot | null = null;
  let aiState: ScenarioSavedAiState | null = null;

  if (isPsc1String(obj.psc1)) {
    try {
      const decoded = decodeScenarioPsc1String(obj.psc1);
      snapshot = decoded.snapshot;
      aiState = decoded.aiState ?? null;
    } catch {
      return null;
    }
  } else if (isValidSnapshotShape(obj.snapshot)) {
    // Legacy v1 plain-JSON history record
    snapshot = obj.snapshot;
    if (obj.aiState && typeof obj.aiState === 'object') {
      aiState = obj.aiState as ScenarioSavedAiState;
    }
  } else {
    return null;
  }

  const aiSummary = buildScenarioAiSummary(aiState) ?? (obj.aiSummary as ScenarioAiSummary | undefined) ?? null;
  const rawSig = typeof obj.sig === 'string' && obj.sig.length <= 32 ? obj.sig : '';
  const sig = rawSig || scenarioContentHash(snapshot);

  return {
    id: obj.id,
    title: String(obj.title || '').trim() || defaultScenarioTitle(snapshot),
    summary: String(obj.summary || '').trim() || summarizeScenarioRecord(snapshot),
    savedAt: Number(obj.savedAt || 0) || Date.now(),
    mode: snapshot.mode,
    reason: normalizeReason(obj.reason),
    signature: sig,
    snapshot,
    aiState,
    aiSummary,
    rawBytes: typeof obj.rawBytes === 'number' ? obj.rawBytes : undefined,
    compressedBytes: typeof obj.compBytes === 'number' ? obj.compBytes : undefined,
  };
}

function encodePresetToCompact(rec: SavedScenarioPresetWithAi): CompactScenarioPresetEntry {
  const { encoded, rawBytes, compressedBytes } = encodeScenarioPsc1String({
    snapshot: rec.snapshot,
    aiState: rec.aiState ?? null,
  });
  const aiSummary = buildScenarioAiSummary(rec.aiState) ?? rec.aiSummary ?? undefined;
  const out: CompactScenarioPresetEntry = {
    id: rec.id,
    title: rec.title,
    summary: rec.summary || summarizeScenarioRecord(rec.snapshot),
    savedAt: rec.savedAt,
    mode: rec.snapshot.mode,
    rawBytes,
    compBytes: compressedBytes,
    psc1: encoded,
  };
  if (aiSummary) out.aiSummary = aiSummary;
  return out;
}

function decodeAnyPresetEntry(raw: unknown): SavedScenarioPresetWithAi | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id) return null;

  let snapshot: ScenarioSnapshot | null = null;
  let aiState: ScenarioSavedAiState | null = null;

  if (isPsc1String(obj.psc1)) {
    try {
      const decoded = decodeScenarioPsc1String(obj.psc1);
      snapshot = decoded.snapshot;
      aiState = decoded.aiState ?? null;
    } catch {
      return null;
    }
  } else if (isValidSnapshotShape(obj.snapshot)) {
    // Legacy v1 plain-JSON saved preset
    snapshot = obj.snapshot;
    if (obj.aiState && typeof obj.aiState === 'object') {
      aiState = obj.aiState as ScenarioSavedAiState;
    }
  } else {
    return null;
  }

  const aiSummary = buildScenarioAiSummary(aiState) ?? (obj.aiSummary as ScenarioAiSummary | undefined) ?? null;

  return {
    id: obj.id,
    title: String(obj.title || '').trim() || defaultScenarioTitle(snapshot),
    summary: String(obj.summary || '').trim() || summarizeScenarioRecord(snapshot),
    savedAt: Number(obj.savedAt || 0) || Date.now(),
    mode: snapshot.mode,
    snapshot,
    aiState,
    aiSummary,
    rawBytes: typeof obj.rawBytes === 'number' ? obj.rawBytes : undefined,
    compressedBytes: typeof obj.compBytes === 'number' ? obj.compBytes : undefined,
  };
}

function writeCompactArraySafely<T>(key: string, items: T[], maxItems: number): void {
  const trimmed = items.slice(0, maxItems);
  try {
    localStorage.setItem(key, JSON.stringify(trimmed));
    return;
  } catch {
    // Storage tight: progressively drop oldest entries rather than failing
    for (const cap of [40, 20, 10, 5]) {
      if (trimmed.length <= cap) continue;
      try {
        localStorage.setItem(key, JSON.stringify(trimmed.slice(0, cap)));
        return;
      } catch {
        // continue shrinking
      }
    }
  }
}

function readRawCompactHistory(): CompactScenarioHistoryEntry[] {
  let entries: CompactScenarioHistoryEntry[] = [];
  try {
    const rawV2 = localStorage.getItem(HISTORY_STORAGE_KEY_V2);
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object' && isPsc1String((item as Record<string, unknown>).psc1)) {
            entries.push(item as CompactScenarioHistoryEntry);
          } else {
            const dec = decodeAnyHistoryEntry(item);
            if (dec) entries.push(encodeHistoryToCompact(dec));
          }
        }
      }
    }
  } catch {
    entries = [];
  }

  // Transparent one-time migration from legacy plain-JSON v1 history key
  try {
    const rawLegacy = localStorage.getItem(LEGACY_HISTORY_STORAGE_KEY);
    if (rawLegacy) {
      const parsed = JSON.parse(rawLegacy);
      if (Array.isArray(parsed)) {
        const seenIds = new Set(entries.map((e) => e.id));
        const seenSigs = new Set(entries.map((e) => e.sig));
        let migrated = 0;
        for (const item of parsed) {
          const dec = decodeAnyHistoryEntry(item);
          if (!dec) continue;
          if (seenIds.has(dec.id) || seenSigs.has(dec.signature)) continue;
          const comp = encodeHistoryToCompact(dec);
          entries.push(comp);
          seenIds.add(comp.id);
          seenSigs.add(comp.sig);
          migrated++;
        }
        entries.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
        entries = entries.slice(0, MAX_HISTORY_RECORDS);
        if (migrated > 0 || entries.length > 0) {
          writeCompactArraySafely(HISTORY_STORAGE_KEY_V2, entries, MAX_HISTORY_RECORDS);
        }
      }
      localStorage.removeItem(LEGACY_HISTORY_STORAGE_KEY);
    }
  } catch {
    // ignore legacy read errors
  }

  return entries.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

function readRawCompactPresets(): CompactScenarioPresetEntry[] {
  let entries: CompactScenarioPresetEntry[] = [];
  try {
    const rawV2 = localStorage.getItem(PRESET_STORAGE_KEY_V2);
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object' && isPsc1String((item as Record<string, unknown>).psc1)) {
            entries.push(item as CompactScenarioPresetEntry);
          } else {
            const dec = decodeAnyPresetEntry(item);
            if (dec) entries.push(encodePresetToCompact(dec));
          }
        }
      }
    }
  } catch {
    entries = [];
  }

  // Transparent one-time migration from legacy plain-JSON v1 saved scenarios key
  try {
    const rawLegacy = localStorage.getItem(LEGACY_PRESET_STORAGE_KEY);
    if (rawLegacy) {
      const parsed = JSON.parse(rawLegacy);
      if (Array.isArray(parsed)) {
        const seenIds = new Set(entries.map((e) => e.id));
        let migrated = 0;
        for (const item of parsed) {
          const dec = decodeAnyPresetEntry(item);
          if (!dec || seenIds.has(dec.id)) continue;
          const comp = encodePresetToCompact(dec);
          entries.push(comp);
          seenIds.add(comp.id);
          migrated++;
        }
        entries.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
        entries = entries.slice(0, MAX_SAVED_SCENARIOS);
        if (migrated > 0 || entries.length > 0) {
          writeCompactArraySafely(PRESET_STORAGE_KEY_V2, entries, MAX_SAVED_SCENARIOS);
        }
      }
      localStorage.removeItem(LEGACY_PRESET_STORAGE_KEY);
    }
  } catch {
    // ignore legacy read errors
  }

  return entries.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

export function listScenarioHistory(): ScenarioHistoryRecord[] {
  const compact = readRawCompactHistory();
  const out: ScenarioHistoryRecord[] = [];
  for (const entry of compact) {
    const dec = decodeAnyHistoryEntry(entry);
    if (dec) out.push(dec);
  }
  return out.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

export function recordScenarioHistory(
  snapshot: ScenarioSnapshot,
  reason: ScenarioHistoryReason = 'auto',
  customTitle?: string,
  opts?: {
    aiState?: ScenarioSavedAiState | null;
    sessionHistoryId?: string | null;
    skipNotify?: boolean;
  },
): ScenarioHistoryRecord | null {
  if (!hasAnyScenarioContent(snapshot)) return null;
  const list = listScenarioHistory();
  const sig = scenarioContentHash(snapshot);

  const bySig = list.find((x) => x.signature === sig);
  const bySession =
    !bySig && opts?.sessionHistoryId ? list.find((x) => x.id === opts.sessionHistoryId) : undefined;
  // Reuse the active session record only if it does NOT already hold an AI review for a different board
  const canUpdateSessionInPlace = Boolean(bySession && !(bySession.aiState && bySession.aiState.evals.length > 0));
  const target = bySig ?? (canUpdateSessionInPlace ? bySession : undefined);

  const mergedAiState = bySig
    ? mergeSavedAiStates(bySig.aiState, opts?.aiState)
    : opts?.aiState ?? null;
  const hasAiNow = Boolean(mergedAiState && mergedAiState.evals.length > 0);

  let effectiveReason: ScenarioHistoryReason = reason;
  if (hasAiNow && reason !== 'play') {
    effectiveReason = 'ai';
  } else if (target && reason === 'auto' && target.reason !== 'auto') {
    effectiveReason = target.reason;
  }

  const titleCandidate =
    String(customTitle || '').trim() ||
    (bySig?.title && bySig.title !== defaultScenarioTitle(bySig.snapshot) ? bySig.title : '') ||
    String(snapshot.sourceLabel || '').trim() ||
    defaultScenarioTitle(snapshot);

  const item: ScenarioHistoryRecord = {
    id: target?.id || nextScenarioId('hist'),
    title: titleCandidate,
    summary: summarizeScenarioRecord(snapshot),
    savedAt: Date.now(),
    mode: snapshot.mode,
    reason: effectiveReason,
    signature: sig,
    snapshot: structuredClone(snapshot),
    aiState: mergedAiState,
    aiSummary: buildScenarioAiSummary(mergedAiState),
  };

  const compactItem = encodeHistoryToCompact(item);
  item.rawBytes = compactItem.rawBytes;
  item.compressedBytes = compactItem.compBytes;

  const existingCompact = readRawCompactHistory().filter(
    (x) => x.id !== item.id && x.sig !== sig,
  );
  const nextCompact = [compactItem, ...existingCompact].slice(0, MAX_HISTORY_RECORDS);
  writeCompactArraySafely(HISTORY_STORAGE_KEY_V2, nextCompact, MAX_HISTORY_RECORDS);

  if (!opts?.skipNotify) notifyScenariosChanged();
  return item;
}

export function deleteScenarioHistory(id: string): ScenarioHistoryRecord[] {
  const nextCompact = readRawCompactHistory().filter((x) => x.id !== id);
  writeCompactArraySafely(HISTORY_STORAGE_KEY_V2, nextCompact, MAX_HISTORY_RECORDS);
  notifyScenariosChanged();
  return listScenarioHistory();
}

export function clearScenarioHistory(): void {
  try {
    localStorage.removeItem(HISTORY_STORAGE_KEY_V2);
    localStorage.removeItem(LEGACY_HISTORY_STORAGE_KEY);
  } catch {
    // ignore
  }
  notifyScenariosChanged();
}

export function renameScenarioPreset(id: string, newTitle: string): SavedScenarioPresetWithAi[] {
  const clean = String(newTitle || '').trim();
  const compact = readRawCompactPresets();
  if (!clean) return listSavedScenarios();
  const next = compact.map((x) => (x.id === id ? { ...x, title: clean } : x));
  writeCompactArraySafely(PRESET_STORAGE_KEY_V2, next, MAX_SAVED_SCENARIOS);
  notifyScenariosChanged();
  return listSavedScenarios();
}

export function loadScenarioDraft(): ScenarioDraft | null {
  try {
    const rawV3 = localStorage.getItem(DRAFT_STORAGE_KEY_V3);
    if (rawV3) {
      const parsed = JSON.parse(rawV3) as Partial<CompactScenarioDraftEntry>;
      if (parsed && isPsc1String(parsed.psc1)) {
        const { snapshot, aiState } = decodeScenarioPsc1String(parsed.psc1);
        return {
          snapshot,
          editMode: parsed.editMode === 'playthrough' ? 'playthrough' : 'free',
          revealOppHands: Boolean(parsed.revealOppHands),
          savedAt: Number(parsed.savedAt || Date.now()),
          aiState: aiState ?? null,
          activeHistoryId: typeof parsed.activeHistoryId === 'string' ? parsed.activeHistoryId : null,
        };
      }
    }
  } catch {
    // fall through to legacy draft
  }

  // Transparent migration from legacy plain-JSON v2 draft key
  try {
    const rawLegacy = localStorage.getItem(LEGACY_DRAFT_STORAGE_KEY);
    if (!rawLegacy) return null;
    const parsed = JSON.parse(rawLegacy) as Partial<ScenarioDraft>;
    if (!parsed || !isValidSnapshotShape(parsed.snapshot)) return null;
    const draft: ScenarioDraft = {
      snapshot: parsed.snapshot,
      editMode: parsed.editMode === 'playthrough' ? 'playthrough' : 'free',
      revealOppHands: Boolean(parsed.revealOppHands),
      savedAt: Number(parsed.savedAt || Date.now()),
      aiState: parsed.aiState ?? null,
      activeHistoryId: null,
    };
    saveScenarioDraft(draft);
    localStorage.removeItem(LEGACY_DRAFT_STORAGE_KEY);
    return draft;
  } catch {
    return null;
  }
}

export function saveScenarioDraft(draft: ScenarioDraft): void {
  try {
    const { encoded } = encodeScenarioPsc1String({
      snapshot: draft.snapshot,
      aiState: draft.aiState ?? null,
    });
    const compact: CompactScenarioDraftEntry = {
      editMode: draft.editMode,
      revealOppHands: draft.revealOppHands,
      savedAt: draft.savedAt || Date.now(),
      activeHistoryId: draft.activeHistoryId ?? null,
      psc1: encoded,
    };
    localStorage.setItem(DRAFT_STORAGE_KEY_V3, JSON.stringify(compact));
    localStorage.removeItem(LEGACY_DRAFT_STORAGE_KEY);
  } catch {
    // ignore quota errors
  }
}

export function clearScenarioDraft(): void {
  try {
    localStorage.removeItem(DRAFT_STORAGE_KEY_V3);
    localStorage.removeItem(LEGACY_DRAFT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function listSavedScenarios(): SavedScenarioPresetWithAi[] {
  const compact = readRawCompactPresets();
  const out: SavedScenarioPresetWithAi[] = [];
  for (const entry of compact) {
    const dec = decodeAnyPresetEntry(entry);
    if (dec) out.push(dec);
  }
  return out.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

export function saveScenarioPreset(
  title: string,
  snapshot: ScenarioSnapshot,
  existingId?: string,
  aiState?: ScenarioSavedAiState | null,
): SavedScenarioPresetWithAi {
  const cleanTitle = String(title || '').trim() || defaultScenarioTitle(snapshot);
  const item: SavedScenarioPresetWithAi = {
    id: existingId || nextScenarioId('preset'),
    title: cleanTitle,
    summary: summarizeScenarioRecord(snapshot),
    savedAt: Date.now(),
    mode: snapshot.mode,
    snapshot: structuredClone(snapshot),
    aiState: aiState ?? null,
    aiSummary: buildScenarioAiSummary(aiState),
  };
  const compactItem = encodePresetToCompact(item);
  item.rawBytes = compactItem.rawBytes;
  item.compressedBytes = compactItem.compBytes;

  const existing = readRawCompactPresets().filter((x) => x.id !== item.id);
  const next = [compactItem, ...existing].slice(0, MAX_SAVED_SCENARIOS);
  writeCompactArraySafely(PRESET_STORAGE_KEY_V2, next, MAX_SAVED_SCENARIOS);
  notifyScenariosChanged();
  return item;
}

export function deleteScenarioPreset(id: string): SavedScenarioPresetWithAi[] {
  const next = readRawCompactPresets().filter((x) => x.id !== id);
  writeCompactArraySafely(PRESET_STORAGE_KEY_V2, next, MAX_SAVED_SCENARIOS);
  notifyScenariosChanged();
  return listSavedScenarios();
}

export function defaultScenarioTitle(snap: ScenarioSnapshot): string {
  const wKo = { E: '동', S: '남', W: '서', N: '북' }[snap.bakaze];
  const h = snap.honba > 0 ? ` ${snap.honba}본장` : '';
  const m = snap.mode === '3p' ? '3마' : '4마';
  return `${m} ${wKo}${snap.kyoku}국${h}`;
}

/**
 * Export compact `PSC1` arrays for cloud sync (`PRS1` user_state) and local backup files.
 */
export function exportCompactScenarios(): {
  history: CompactScenarioHistoryEntry[];
  saved: CompactScenarioPresetEntry[];
} {
  return {
    history: readRawCompactHistory(),
    saved: readRawCompactPresets(),
  };
}

/**
 * Merge external scenario history & presets (supports both `PSC1` compressed entries
 * and legacy plain-JSON entries) without losing AI evaluation results from either side.
 */
export function mergeExternalScenarios(
  incoming: { history?: unknown[]; saved?: unknown[] },
  skipNotify = true,
): { historyMerged: number; savedMerged: number } {
  let historyMerged = 0;
  let savedMerged = 0;

  if (Array.isArray(incoming.history) && incoming.history.length > 0) {
    const localList = listScenarioHistory();
    const bySig = new Map<string, ScenarioHistoryRecord>();
    const byId = new Map<string, ScenarioHistoryRecord>();
    for (const rec of localList) {
      bySig.set(rec.signature, rec);
      byId.set(rec.id, rec);
    }

    for (const raw of incoming.history.slice(0, MAX_HISTORY_RECORDS * 2)) {
      const inc = decodeAnyHistoryEntry(raw);
      if (!inc) continue;
      const existing = byId.get(inc.id) ?? bySig.get(inc.signature);
      if (!existing) {
        byId.set(inc.id, inc);
        bySig.set(inc.signature, inc);
        historyMerged++;
      } else {
        const mergedAi = mergeSavedAiStates(existing.aiState, inc.aiState);
        const prevEvalCnt = existing.aiState?.evals?.length ?? 0;
        const nextEvalCnt = mergedAi?.evals?.length ?? 0;
        const newer = inc.savedAt > existing.savedAt;
        if (newer || nextEvalCnt > prevEvalCnt) {
          const updated: ScenarioHistoryRecord = {
            ...existing,
            title: newer ? inc.title : existing.title,
            savedAt: Math.max(existing.savedAt, inc.savedAt),
            reason: nextEvalCnt > 0 && existing.reason !== 'play' ? 'ai' : newer ? inc.reason : existing.reason,
            aiState: mergedAi,
            aiSummary: buildScenarioAiSummary(mergedAi),
          };
          byId.set(existing.id, updated);
          bySig.set(existing.signature, updated);
          historyMerged++;
        }
      }
    }

    if (historyMerged > 0) {
      const mergedCompact = Array.from(byId.values())
        .sort((a, b) => b.savedAt - a.savedAt)
        .slice(0, MAX_HISTORY_RECORDS)
        .map(encodeHistoryToCompact);
      writeCompactArraySafely(HISTORY_STORAGE_KEY_V2, mergedCompact, MAX_HISTORY_RECORDS);
    }
  }

  if (Array.isArray(incoming.saved) && incoming.saved.length > 0) {
    const localSaved = listSavedScenarios();
    const byId = new Map<string, SavedScenarioPresetWithAi>(localSaved.map((p) => [p.id, p]));
    for (const raw of incoming.saved.slice(0, MAX_SAVED_SCENARIOS * 2)) {
      const inc = decodeAnyPresetEntry(raw);
      if (!inc) continue;
      const existing = byId.get(inc.id);
      if (!existing) {
        byId.set(inc.id, inc);
        savedMerged++;
      } else {
        const mergedAi = mergeSavedAiStates(existing.aiState, inc.aiState);
        const prevEvalCnt = existing.aiState?.evals?.length ?? 0;
        const nextEvalCnt = mergedAi?.evals?.length ?? 0;
        if (inc.savedAt > existing.savedAt || nextEvalCnt > prevEvalCnt) {
          byId.set(inc.id, {
            ...existing,
            title: inc.savedAt > existing.savedAt ? inc.title : existing.title,
            savedAt: Math.max(existing.savedAt, inc.savedAt),
            aiState: mergedAi,
            aiSummary: buildScenarioAiSummary(mergedAi),
          });
          savedMerged++;
        }
      }
    }

    if (savedMerged > 0) {
      const mergedCompact = Array.from(byId.values())
        .sort((a, b) => b.savedAt - a.savedAt)
        .slice(0, MAX_SAVED_SCENARIOS)
        .map(encodePresetToCompact);
      writeCompactArraySafely(PRESET_STORAGE_KEY_V2, mergedCompact, MAX_SAVED_SCENARIOS);
    }
  }

  if (!skipNotify && (historyMerged > 0 || savedMerged > 0)) {
    notifyScenariosChanged();
  }
  return { historyMerged, savedMerged };
}
