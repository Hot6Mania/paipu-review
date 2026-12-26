/**
 * IndexedDB Local Review Library for completed paipu reviews.
 * Stores full ReviewResultV1 documents plus lightweight index metadata for instant listing.
 */

import type { EngineKind, GameMode, ReviewResultV1 } from '../engines/types.ts';
import { recalibrateReview } from '../engines/summary.ts';
import { inferPaipuShareLink } from '../parsers/mjai.ts';

const DB_NAME = 'paipu-review-library';
const DB_VERSION = 1;
const STORE_REVIEWS = 'reviews';

export interface StoredReviewRecord {
  id: string;
  paipu_id: string;
  source_name: string;
  paipu_url?: string;
  mode: GameMode;
  round_type: number;
  model_version: string;
  engine: EngineKind;
  created_at: number;
  seat_names: string[];
  round_count: number;
  focus_seat?: number;
  summary_rating?: number | null;
  summary_grade?: string | null;
  summary_match_rate?: number | null;
  payload: ReviewResultV1;
}

export type ReviewLibraryItem = Omit<StoredReviewRecord, 'payload'>;

function openLibDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_REVIEWS)) {
        const store = db.createObjectStore(STORE_REVIEWS, { keyPath: 'id' });
        store.createIndex('created_at', 'created_at', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Review library DB open failed'));
  });
}

export async function saveReviewToLibrary(
  payload: ReviewResultV1,
  opts?: { focusSeat?: number; sourceName?: string },
): Promise<StoredReviewRecord> {
  const now = Date.now();
  const focusSeat = opts?.focusSeat ?? 0;
  const seatSummary = payload.seat_summaries?.[focusSeat] ?? payload.seat_summaries?.[0];
  const id = `${payload.paipu_id}__${payload.model_version}__${now}`;
  const paipuUrl =
    payload.paipu_url ||
    inferPaipuShareLink(opts?.sourceName || payload.source_name || payload.paipu_id, focusSeat);
  const rec: StoredReviewRecord = {
    id,
    paipu_id: payload.paipu_id,
    source_name: opts?.sourceName || payload.source_name || payload.paipu_id,
    paipu_url: paipuUrl,
    mode: payload.mode,
    round_type: payload.round_type,
    model_version: payload.model_version,
    engine: payload.engine,
    created_at: now,
    seat_names: (payload.seats || []).map((s, idx) => s.nickname || `Player${idx + 1}`),
    round_count: (payload.rounds || []).length,
    focus_seat: focusSeat,
    summary_rating: seatSummary?.rating ?? null,
    summary_grade: seatSummary?.grade ?? null,
    summary_match_rate: seatSummary?.match_rate ?? null,
    payload: { ...payload, paipu_url: paipuUrl, created_at: now },
  };

  const db = await openLibDb();
  const existing = await new Promise<StoredReviewRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_REVIEWS, 'readonly');
    const req = tx.objectStore(STORE_REVIEWS).getAll();
    req.onsuccess = () => resolve((req.result as StoredReviewRecord[]) ?? []);
    req.onerror = () => reject(req.error);
  });
  const mvLow = payload.model_version.toLowerCase();
  const dupIds = existing
    .filter(
      (r) =>
        r.id !== id &&
        r.paipu_id === payload.paipu_id &&
        String(r.model_version || '').toLowerCase() === mvLow &&
        (r.focus_seat ?? 0) === focusSeat,
    )
    .map((r) => r.id);

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_REVIEWS, 'readwrite');
    const store = tx.objectStore(STORE_REVIEWS);
    for (const oldId of dupIds) store.delete(oldId);
    store.put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Review library save failed'));
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-review-saved', { detail: rec }));
  }
  return rec;
}

export async function putRawLibraryRecord(rec: StoredReviewRecord): Promise<void> {
  const db = await openLibDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_REVIEWS, 'readwrite');
    const req = tx.objectStore(STORE_REVIEWS).put(rec);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Review transaction aborted'));
    req.onerror = () => reject(req.error);
  });
}

export async function deleteRawLibraryRecord(id: string): Promise<void> {
  const db = await openLibDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_REVIEWS, 'readwrite');
    const req = tx.objectStore(STORE_REVIEWS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Review transaction aborted'));
    req.onerror = () => reject(req.error);
  });
}

/**
 * Removes duplicate local IndexedDB entries sharing the same (paipu_id, model_version, focus_seat),
 * keeping the newest record (or preferred id when syncing with cloud).
 */
export async function dedupeLocalLibraryRecords(preferredIds?: Set<string>): Promise<number> {
  const db = await openLibDb();
  const rows = await new Promise<StoredReviewRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_REVIEWS, 'readonly');
    const req = tx.objectStore(STORE_REVIEWS).getAll();
    req.onsuccess = () => resolve((req.result as StoredReviewRecord[]) ?? []);
    req.onerror = () => reject(req.error);
  });
  const groups = new Map<string, StoredReviewRecord[]>();
  for (const r of rows) {
    if (!r?.paipu_id || !r?.model_version) continue;
    const key = JSON.stringify([r.paipu_id, String(r.model_version).toLowerCase(), r.focus_seat ?? 0]);
    const arr = groups.get(key);
    if (arr) arr.push(r);
    else groups.set(key, [r]);
  }
  const toDelete: string[] = [];
  for (const list of groups.values()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => {
      const aPref = preferredIds?.has(a.id) ? 1 : 0;
      const bPref = preferredIds?.has(b.id) ? 1 : 0;
      if (aPref !== bPref) return bPref - aPref;
      return (b.created_at || 0) - (a.created_at || 0);
    });
    for (let i = 1; i < list.length; i++) {
      toDelete.push(list[i].id);
    }
  }
  if (!toDelete.length) return 0;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_REVIEWS, 'readwrite');
    const store = tx.objectStore(STORE_REVIEWS);
    for (const id of toDelete) store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Review library dedupe failed'));
  });
  return toDelete.length;
}

function normalizeLoadedRecord(rec: StoredReviewRecord): StoredReviewRecord {
  if (!rec || !rec.payload) return rec;
  recalibrateReview(rec.payload);
  const fs = rec.focus_seat ?? 0;
  const sum = rec.payload.seat_summaries?.[fs] ?? rec.payload.seat_summaries?.[0];
  if (sum) {
    rec.summary_rating = sum.rating ?? null;
    rec.summary_grade = sum.grade ?? null;
    rec.summary_match_rate = sum.match_rate ?? null;
  }
  if (!rec.paipu_url) {
    rec.paipu_url =
      rec.payload.paipu_url ||
      inferPaipuShareLink(rec.source_name || rec.paipu_id, rec.focus_seat);
  }
  return rec;
}

export async function loadAllLibraryRecords(): Promise<StoredReviewRecord[]> {
  await dedupeLocalLibraryRecords().catch(() => {});
  const db = await openLibDb();
  const rows = await new Promise<StoredReviewRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_REVIEWS, 'readonly');
    const req = tx.objectStore(STORE_REVIEWS).getAll();
    req.onsuccess = () => resolve((req.result as StoredReviewRecord[]) ?? []);
    req.onerror = () => reject(req.error);
  });
  return rows.map(normalizeLoadedRecord).sort((a, b) => b.created_at - a.created_at);
}

export async function listLibraryReviews(): Promise<ReviewLibraryItem[]> {
  const rows = await loadAllLibraryRecords();
  return rows.map(({ payload, ...meta }) => ({
    ...meta,
    paipu_url:
      meta.paipu_url ||
      payload?.paipu_url ||
      inferPaipuShareLink(meta.source_name || meta.paipu_id, meta.focus_seat),
  }));
}

export async function loadLibraryReview(id: string): Promise<StoredReviewRecord | undefined> {
  const db = await openLibDb();
  const rec = await new Promise<StoredReviewRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_REVIEWS, 'readonly');
    const req = tx.objectStore(STORE_REVIEWS).get(id);
    req.onsuccess = () => resolve(req.result as StoredReviewRecord | undefined);
    req.onerror = () => reject(req.error);
  });
  return rec ? normalizeLoadedRecord(rec) : undefined;
}

export async function deleteLibraryReview(id: string): Promise<void> {
  const db = await openLibDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_REVIEWS, 'readwrite');
    const req = tx.objectStore(STORE_REVIEWS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Review transaction aborted'));
    req.onerror = () => reject(req.error);
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-review-deleted', { detail: id }));
  }
}

export function exportReviewJsonFile(rec: StoredReviewRecord): void {
  const text = JSON.stringify(rec.payload, null, 2);
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${rec.source_name.replace(/[^a-zA-Z0-9._-]/g, '_')}_${rec.model_version}.review.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
