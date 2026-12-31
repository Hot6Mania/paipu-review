import {
  isIndex, isObject, isShortText, normalizeLegacyBookmark, sanitizeReplayReference, sanitizeImportedReview, validBookmark,
} from '../parsers/sanitize.ts';
import type { StoredReviewRecord } from './reviewLibrary.ts';

export interface SyncEntry {
  id: string;
  paipu_id: string;
  model_version: string;
  updated_at: number;
  deleted: boolean;
  focus_seat?: number;
}

const invalid = (): never => { throw new Error('클라우드 데이터 형식이 올바르지 않습니다.'); };
const time = (n: unknown): n is number => isIndex(n, 8_640_000_000_000_001);
const labels = (v: unknown, count: number, len: number) =>
  Array.isArray(v) && v.length <= count && v.every((x) => isShortText(x, len));

function validCompactScenarioList(v: unknown, maxItems: number): boolean {
  if (!Array.isArray(v) || v.length > maxItems) return false;
  return v.every(
    (item) =>
      isObject(item) &&
      isShortText(item.id, 160) &&
      Boolean(item.id) &&
      isShortText(item.title ?? '', 256) &&
      time(item.savedAt ?? 0) &&
      (item.mode === '3p' || item.mode === '4p') &&
      typeof item.psc1 === 'string' &&
      item.psc1.startsWith('PSC1:') &&
      item.psc1.length <= 131_072,
  );
}

export function parseSyncManifest(value: unknown) {
  if (!isObject(value) || value.ok !== true || !Array.isArray(value.reviews) ||
      value.reviews.length > 50_000) return invalid();
  const ids = new Set<string>();
  const reviews: SyncEntry[] = value.reviews.map((row: unknown) => {
    if (!isObject(row) || !isShortText(row.id, 512) || !row.id || row.id === '.' || row.id === '..' || ids.has(row.id) ||
        !isShortText(row.paipu_id, 160) || !isShortText(row.model_version, 80) ||
        !time(row.updated_at) || ![true, false, 0, 1].includes(row.deleted as boolean | number) ||
        (row.focus_seat != null && !isIndex(row.focus_seat, 4))) return invalid();
    const deleted = row.deleted === true || row.deleted === 1;
    if (!deleted && (!row.paipu_id || !row.model_version)) return invalid();
    ids.add(row.id);
    return { id: row.id, paipu_id: row.paipu_id, model_version: row.model_version,
      updated_at: row.updated_at, deleted, focus_seat: row.focus_seat == null ? undefined : row.focus_seat };
  });
  const state = value.state ?? {};
  if (!isObject(state) || (state.updatedAt != null && !time(state.updatedAt)) ||
      !labels(state.nicknames ?? [], 512, 128)) return invalid();
  const settings = state.settings ?? {};
  if (!isObject(settings) || ['statsOnlyMine','langLocked'].some((k) =>
    settings[k] != null && typeof settings[k] !== 'boolean')) return invalid();
  for (const key of ['libModelOrder4p', 'libModelOrder3p', 'savedTargets3p', 'savedTargets4p']) {
    if (settings[key] != null && !labels(settings[key], 512, 256)) return invalid();
  }
  if ((settings.excludedStats != null && !labels(settings.excludedStats, 50_000, 512)) ||
      !isShortText(settings.displayName ?? '', 128) ||
      !isShortText(settings.primaryModel3p ?? '', 256) || !isShortText(settings.primaryModel4p ?? '', 256) ||
      !time(settings.displayNameUpdatedAt ?? 0) ||
      (settings.lang != null && (typeof settings.lang !== 'string' || !['ko', 'en', 'ja', 'zh-tw'].includes(settings.lang)))) return invalid();
  const entries = settings.nicknameEntries ?? [];
  if (!Array.isArray(entries) || entries.length > 512 || !entries.every((e) =>
    isObject(e) && isShortText(e.name, 128) && isShortText(e.platform ?? '', 64))) return invalid();
  if (settings.scenarioData != null) {
    if (!isObject(settings.scenarioData)) return invalid();
    const sd = settings.scenarioData;
    if (sd.history != null && !validCompactScenarioList(sd.history, 120)) return invalid();
    if (sd.saved != null && !validCompactScenarioList(sd.saved, 120)) return invalid();
  }
  const raw = isObject(state.bookmarks) ? state.bookmarks.list ?? [] : state.bookmarks ?? [];
  if (!Array.isArray(raw) || raw.length > 10_000) return invalid();
  const bookmarks = raw.map(normalizeLegacyBookmark);
  if (!bookmarks.every(validBookmark)) return invalid();
  return { reviews, state: { nicknames: (state.nicknames ?? []) as string[], settings,
    bookmarks: { list: bookmarks }, updatedAt: state.updatedAt } };
}

export function validatedRecord(value: unknown, entry: SyncEntry): StoredReviewRecord {
  if (!isObject(value) || value.ok !== true || !isObject(value.record)) return invalid();
  const r = value.record;
  if (r.id !== entry.id || r.paipu_id !== entry.paipu_id || r.model_version !== entry.model_version ||
      !time(r.created_at) || !isShortText(r.source_name ?? '', 512)) return invalid();
  const payload = sanitizeImportedReview(r.payload);
  const seat = r.focus_seat ?? 0;
  if (!payload || payload.paipu_id !== entry.paipu_id || payload.model_version !== entry.model_version ||
      !isIndex(seat, payload.mode === '3p' ? 3 : 4) ||
      (entry.focus_seat !== undefined && entry.focus_seat !== seat)) return invalid();
  const summary = payload.seat_summaries?.[seat];
  return {
    id: entry.id, paipu_id: payload.paipu_id, source_name: String(r.source_name || payload.source_name || ''),
    paipu_url: sanitizeReplayReference(r.paipu_url) ?? payload.paipu_url, mode: payload.mode,
    round_type: payload.round_type, model_version: payload.model_version, engine: payload.engine,
    created_at: r.created_at, focus_seat: seat, seat_names: payload.seats.map((s) => s.nickname),
    round_count: payload.rounds.length, summary_rating: summary?.rating ?? null,
    summary_grade: summary?.grade ?? null, summary_match_rate: summary?.match_rate ?? null, payload,
  };
}

export function sameReviewKey(row: { paipu_id: string; model_version: string; focus_seat?: number }) {
  return JSON.stringify([row.paipu_id, row.model_version.toLowerCase(), row.focus_seat ?? 0]);
}

export function matchesDeletion(row: StoredReviewRecord, entry: SyncEntry): boolean {
  return entry.deleted && entry.id === row.id && row.created_at <= entry.updated_at &&
    (!entry.paipu_id || entry.paipu_id === row.paipu_id) &&
    (!entry.model_version || entry.model_version === row.model_version) &&
    (entry.focus_seat == null || entry.focus_seat === (row.focus_seat ?? 0));
}
