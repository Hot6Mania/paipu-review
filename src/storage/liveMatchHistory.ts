/**
 * Persistent IndexedDB store for AI Live Match replays (`paipu-live-matches`),
 * storing full MJAI round streams in extreme bit-level `PME3` binary format.
 */

import type { GameMode, MjaiEvent, ReviewSeatMeta } from '../engines/types.ts';
import { parseMjaiJsonlText, type ParsedPaipu } from '../parsers/mjai.ts';
import type { LiveGameSnapshot, MatchLength } from '../play/riichiGame.ts';
import { decodeLiveReplayBitPacked, encodeLiveReplayBitPacked } from './liveReplayCodec.ts';

const DB_NAME = 'paipu-live-matches';
const DB_VERSION = 2;
const STORE_MATCHES = 'matches';
const STORE_CHECKPOINT = 'checkpoint';
const CHECKPOINT_KEY = 'active';
const MAX_STORED_MATCHES = 80;

export interface LiveMatchCheckpoint {
  key: string;
  match_id: string;
  created_at: number;
  updated_at: number;
  human_seat: number;
  seat_option_keys: Record<number, string>;
  coach_option_key: string | null;
  live_coach_mode?: 'off' | 'after' | 'always';
  coach_judged: number;
  coach_matches: number;
  coach_blunders: number;
  snapshot: LiveGameSnapshot;
  /** Completed rounds stored in extreme bit-level PME3 format */
  completed_pme3: Uint8Array | null;
  completed_count: number;
}

export interface StoredLiveMatchRecord {
  id: string;
  created_at: number;
  updated_at: number;
  mode: GameMode;
  match_length: MatchLength;
  human_seat: number;
  seat_names: string[];
  scores: number[];
  round_count: number;
  finished: boolean;
  /** Bit-level PME3 compressed MJAI round events */
  events_pme3: Uint8Array;
  compressed_bytes: number;
  raw_bytes: number;
}

export type LiveMatchSummary = Omit<StoredLiveMatchRecord, 'events_pme3'>;

function openMatchDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_MATCHES)) {
        const store = db.createObjectStore(STORE_MATCHES, { keyPath: 'id' });
        store.createIndex('updated_at', 'updated_at', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CHECKPOINT)) {
        db.createObjectStore(STORE_CHECKPOINT, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Live match DB open failed'));
  });
}

export async function saveLiveMatchRecord(opts: {
  id: string;
  createdAt: number;
  mode: GameMode;
  matchLength: MatchLength;
  humanSeat: number;
  seatNames: string[];
  scores: number[];
  rounds: MjaiEvent[][];
  finished: boolean;
}): Promise<LiveMatchSummary | null> {
  if (!opts.rounds.length || typeof indexedDB === 'undefined') return null;
  const packed = encodeLiveReplayBitPacked(opts.rounds, opts.mode);
  const rawBytes = new TextEncoder().encode(JSON.stringify(opts.rounds)).length;
  const now = Date.now();
  const rec: StoredLiveMatchRecord = {
    id: opts.id,
    created_at: opts.createdAt,
    updated_at: now,
    mode: opts.mode,
    match_length: opts.matchLength,
    human_seat: opts.humanSeat,
    seat_names: [...opts.seatNames],
    scores: [...opts.scores],
    round_count: opts.rounds.length,
    finished: opts.finished,
    events_pme3: packed,
    compressed_bytes: packed.byteLength,
    raw_bytes: rawBytes,
  };

  const db = await openMatchDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_MATCHES, 'readwrite');
    tx.objectStore(STORE_MATCHES).put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Live match save failed'));
  });

  // Prune oldest records if exceeding MAX_STORED_MATCHES
  const all = await listLiveMatchSummaries();
  if (all.length > MAX_STORED_MATCHES) {
    const toDrop = all.slice(MAX_STORED_MATCHES);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MATCHES, 'readwrite');
      const st = tx.objectStore(STORE_MATCHES);
      for (const item of toDrop) st.delete(item.id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Live match prune failed'));
    });
  }

  const { events_pme3: _drop, ...summary } = rec;
  return summary;
}

export async function listLiveMatchSummaries(): Promise<LiveMatchSummary[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openMatchDb();
  const rows = await new Promise<StoredLiveMatchRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_MATCHES, 'readonly');
    const req = tx.objectStore(STORE_MATCHES).getAll();
    req.onsuccess = () => resolve((req.result as StoredLiveMatchRecord[]) ?? []);
    req.onerror = () => reject(req.error);
  });
  return rows
    .map(({ events_pme3: _drop, ...rest }) => rest)
    .sort((a, b) => b.updated_at - a.updated_at);
}

export async function loadLiveMatchRecord(id: string): Promise<StoredLiveMatchRecord | null> {
  if (typeof indexedDB === 'undefined') return null;
  const db = await openMatchDb();
  return new Promise<StoredLiveMatchRecord | null>((resolve, reject) => {
    const tx = db.transaction(STORE_MATCHES, 'readonly');
    const req = tx.objectStore(STORE_MATCHES).get(id);
    req.onsuccess = () => resolve((req.result as StoredLiveMatchRecord) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteLiveMatchRecord(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openMatchDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_MATCHES, 'readwrite');
    tx.objectStore(STORE_MATCHES).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function decodeLiveMatchToParsedPaipu(rec: StoredLiveMatchRecord): ParsedPaipu {
  const jsonl = decodeLiveMatchToJsonl(rec);
  const lenLbl = rec.match_length === 'single' ? '1국' : rec.match_length === 'east' ? '동풍' : '반장';
  const sourceName = `AI대국-${rec.mode}-${lenLbl}-${rec.id}.jsonl`;
  const parsed = parseMjaiJsonlText(jsonl, sourceName);
  const seats: ReviewSeatMeta[] = rec.seat_names.map((n, seat) => ({
    seat_id: seat,
    nickname: n,
  }));
  parsed.seats = seats;
  parsed.round_type = rec.match_length === 'single' ? 1 : rec.match_length === 'east' ? 2 : 3;
  return parsed;
}

export function decodeLiveMatchToJsonl(rec: StoredLiveMatchRecord): string {
  const bytes =
    rec.events_pme3 instanceof Uint8Array
      ? rec.events_pme3
      : new Uint8Array(rec.events_pme3 as ArrayBufferLike);
  const { rounds } = decodeLiveReplayBitPacked(bytes);
  const lines: string[] = [JSON.stringify({ type: 'start_game', names: rec.seat_names })];
  for (const r of rounds) {
    for (const ev of r) lines.push(JSON.stringify(ev));
  }
  lines.push(JSON.stringify({ type: 'end_game' }));
  return lines.join('\n') + '\n';
}

export async function saveLiveMatchCheckpoint(opts: {
  matchId: string;
  createdAt: number;
  humanSeat: number;
  seatOptionKeys: Record<number, string>;
  coachOptionKey: string | null;
  liveCoachMode?: 'off' | 'after' | 'always';
  coachJudged: number;
  coachMatches: number;
  coachBlunders: number;
  snapshot: LiveGameSnapshot;
  completedRounds: MjaiEvent[][];
}): Promise<LiveMatchCheckpoint | null> {
  if (typeof indexedDB === 'undefined') return null;
  const completedPme3 =
    opts.completedRounds.length > 0
      ? encodeLiveReplayBitPacked(opts.completedRounds, opts.snapshot.mode)
      : null;
  const rec: LiveMatchCheckpoint = {
    key: CHECKPOINT_KEY,
    match_id: opts.matchId,
    created_at: opts.createdAt,
    updated_at: Date.now(),
    human_seat: opts.humanSeat,
    seat_option_keys: { ...opts.seatOptionKeys },
    coach_option_key: opts.coachOptionKey,
    live_coach_mode: opts.liveCoachMode,
    coach_judged: opts.coachJudged,
    coach_matches: opts.coachMatches,
    coach_blunders: opts.coachBlunders,
    snapshot: opts.snapshot,
    completed_pme3: completedPme3,
    completed_count: opts.completedRounds.length,
  };
  const db = await openMatchDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_CHECKPOINT, 'readwrite');
    tx.objectStore(STORE_CHECKPOINT).put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Checkpoint save failed'));
  });
  return rec;
}

export async function loadLiveMatchCheckpoint(): Promise<LiveMatchCheckpoint | null> {
  if (typeof indexedDB === 'undefined') return null;
  const db = await openMatchDb();
  return new Promise<LiveMatchCheckpoint | null>((resolve, reject) => {
    const tx = db.transaction(STORE_CHECKPOINT, 'readonly');
    const req = tx.objectStore(STORE_CHECKPOINT).get(CHECKPOINT_KEY);
    req.onsuccess = () => resolve((req.result as LiveMatchCheckpoint) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function clearLiveMatchCheckpoint(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openMatchDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_CHECKPOINT, 'readwrite');
    tx.objectStore(STORE_CHECKPOINT).delete(CHECKPOINT_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Checkpoint clear failed'));
  });
}

export function decodeCheckpointCompletedRounds(cp: LiveMatchCheckpoint): MjaiEvent[][] {
  if (!cp.completed_pme3) return [];
  const bytes =
    cp.completed_pme3 instanceof Uint8Array
      ? cp.completed_pme3
      : new Uint8Array(cp.completed_pme3 as ArrayBufferLike);
  return decodeLiveReplayBitPacked(bytes).rounds;
}
