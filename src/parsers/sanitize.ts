/**
 * Security sanitization & size guards for untrusted user-uploaded JSON / JSONL / review files.
 *
 * Defends against:
 *  - Stored XSS via `javascript:` / `data:` / `file:` URLs in `paipu_url` / `holo_paipu_url`
 *  - Prototype pollution (`__proto__`, `constructor`, `prototype` keys)
 *  - Memory DoS via oversized JSON/JSONL uploads or malformed massive arrays
 */

import type { ReviewResultV1 } from '../engines/types.ts';

export const MAX_PAIPU_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_MODEL_UPLOAD_BYTES = 256 * 1024 * 1024; // 256 MB

const POISON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Parses JSON while stripping prototype-polluting keys (`__proto__`, `constructor`, `prototype`).
 */
export function safeJsonParse<T = unknown>(text: string): T {
  return JSON.parse(text, (key, value) => {
    if (POISON_KEYS.has(key)) return undefined;
    return value;
  }) as T;
}

/**
 * Strictly validates that a URL uses `https://` or `http://` and contains no control chars.
 * Rejects `javascript:`, `data:`, `vbscript:`, `file:`, etc.
 */
export function sanitizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

function clampStr(v: unknown, maxLen: number, fallback = ''): string {
  if (typeof v !== 'string') return fallback;
  return v.length > maxLen ? v.slice(0, maxLen) : v;
}

/**
 * Validates and sanitizes an uploaded `.review.json` (`ReviewResultV1`) object before
 * saving to IndexedDB or rendering in the Review Viewer.
 */
export function sanitizeImportedReview(raw: unknown): ReviewResultV1 | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.schema_version !== 1) return null;
  if (!Array.isArray(obj.rounds) || typeof obj.model_version !== 'string') return null;

  const modelVersion = clampStr(obj.model_version.trim(), 80);
  if (!modelVersion) return null;

  if (obj.rounds.length > 64) {
    throw new Error('복기 파일의 국 수(최대 64국)가 허용 범위를 초과했습니다.');
  }

  const mode = obj.mode === '3p' ? '3p' : '4p';
  const maxSeats = mode === '3p' ? 3 : 4;
  const rawSeats = Array.isArray(obj.seats) ? obj.seats.slice(0, maxSeats) : [];
  const seats = rawSeats.map((s, idx) => {
    const so = s && typeof s === 'object' ? (s as Record<string, unknown>) : {};
    const sid = Number.isFinite(Number(so.seat_id)) ? Number(so.seat_id) : idx;
    return {
      seat_id: sid,
      tenhou_seat: Number.isFinite(Number(so.tenhou_seat)) ? Number(so.tenhou_seat) : sid,
      orig_seat: Number.isFinite(Number(so.orig_seat)) ? Number(so.orig_seat) : sid,
      nickname: clampStr(so.nickname, 64, `Player ${idx + 1}`),
      final_score: Number.isFinite(Number(so.final_score)) ? Number(so.final_score) : 0,
      rank: Number.isFinite(Number(so.rank)) ? Number(so.rank) : idx + 1,
      dan: typeof so.dan === 'string' ? clampStr(so.dan, 32) : undefined,
    };
  });

  for (const rnd of obj.rounds) {
    if (!rnd || typeof rnd !== 'object') {
      throw new Error('유효하지 않은 복기 국 데이터입니다.');
    }
    const r = rnd as Record<string, unknown>;
    if (Array.isArray(r.events) && r.events.length > 1200) {
      throw new Error('단일 국 이벤트 수가 허용 한도를 초과했습니다.');
    }
    if (Array.isArray(r.decisions) && r.decisions.length > 600) {
      throw new Error('단일 국 판단 수가 허용 한도를 초과했습니다.');
    }
  }

  const cleanEngine =
    obj.engine === 'miai' || obj.engine === 'pxr' || obj.engine === 'prism'
      ? obj.engine
      : modelVersion.toLowerCase().includes('miai')
        ? 'miai'
        : modelVersion.toLowerCase().startsWith('pxr')
          ? 'pxr'
          : 'prism';

  const cleanMetric: 'ev' | 'prob' =
    obj.metric_type === 'ev' || obj.metric_type === 'prob'
      ? obj.metric_type
      : cleanEngine === 'pxr'
        ? 'prob'
        : 'ev';

  // Explicitly copy only safe ReviewResultV1 fields (strips unknown fields like rogue `holo_paipu_url`)
  const sanitized: ReviewResultV1 = {
    schema_version: 1,
    metric_type: cleanMetric,
    paipu_id: clampStr(obj.paipu_id, 160, `imported_${Date.now()}`),
    mode,
    room_code: Number.isFinite(Number(obj.room_code)) ? Number(obj.room_code) : 0,
    round_type: Number(obj.round_type) === 2 ? 2 : 3,
    start_at: Number.isFinite(Number(obj.start_at)) ? Number(obj.start_at) : 0,
    model_version: modelVersion,
    engine: cleanEngine,
    backend_used: typeof obj.backend_used === 'string' ? clampStr(obj.backend_used, 64) : undefined,
    seats,
    rounds: obj.rounds as ReviewResultV1['rounds'],
    seat_summaries:
      obj.seat_summaries && typeof obj.seat_summaries === 'object' && !Array.isArray(obj.seat_summaries)
        ? (obj.seat_summaries as ReviewResultV1['seat_summaries'])
        : undefined,
    rule_notes: Array.isArray(obj.rule_notes)
      ? (obj.rule_notes.slice(0, 32) as Array<Record<string, unknown>>)
      : undefined,
    source_name: typeof obj.source_name === 'string' ? clampStr(obj.source_name, 200) : undefined,
    paipu_url: sanitizeHttpUrl(obj.paipu_url),
    created_at: Number.isFinite(Number(obj.created_at)) ? Number(obj.created_at) : Date.now(),
    game_time_ms: Number.isFinite(Number(obj.game_time_ms)) ? Number(obj.game_time_ms) : undefined,
  };

  return sanitized;
}
