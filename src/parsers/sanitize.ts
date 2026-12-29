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

export async function readBoundedJson(resp: Response, maxBytes = 256 * 1024): Promise<unknown> {
  const reader = resp.body?.getReader();
  if (!reader) throw new Error('응답의 크기나 형식이 올바르지 않습니다.');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let remaining = maxBytes;
  const chunks: string[] = [];
  try {
    if (Number(resp.headers.get('content-length')) > remaining) throw new Error('응답의 크기나 형식이 올바르지 않습니다.');
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      remaining -= value.byteLength;
      if (remaining < 0) throw new Error('응답의 크기나 형식이 올바르지 않습니다.');
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return safeJsonParse(chunks.join(''));
  } catch {
    throw new Error('응답의 크기나 형식이 올바르지 않습니다.');
  } finally {
    await reader.cancel().catch(() => {});
  }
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
    if (u.username || u.password || trimmed.includes('\\')) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

// Copy-only replay references are not hyperlinks. Call sanitizeHttpUrl for href.
export function sanitizeReplayReference(v: unknown): string | undefined {
  if (typeof v === 'string' && /^(?:[a-zA-Z0-9]{20}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:@[0-3])?$/i.test(v)) return v;
  return sanitizeHttpUrl(v);
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function isIndex(v: unknown, end: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < end;
}

export function isShortText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(v);
}

const tile = (s: unknown) => typeof s === 'string' &&
  /^(?:[0-9][mps]|5[mps]r|[ESWNPFC]|\?|back)$/.test(s);
const tiles = (v: unknown, max: number) => Array.isArray(v) && v.length <= max && v.every(tile);
const severities = new Set(['match', 'minor', 'bad', 'major', 'critical']);

export function validateEvents(events: unknown[], seats: number): void {
  if (events.length > 50_000) throw new Error('패보 이벤트 수가 허용 한도(50,000건)를 초과했습니다.');
  let rounds = 0;
  let count = 0;
  for (const ev of events) {
    if (!isObject(ev) || !isShortText(ev.type, 64) || !ev.type) throw new Error('이벤트 형식 오류');
    if (ev.type === 'start_kyoku') {
      if (++rounds > 64) throw new Error('패보의 국 수(최대 64국)가 허용 범위를 초과했습니다.');
      count = 0;
    }
    if (rounds && ++count > 1200) throw new Error('단일 국 이벤트 수가 허용 한도를 초과했습니다.');
    if (['actor', 'target', 'oya'].some((key) => ev[key] != null && !isIndex(ev[key], seats))) {
      throw new Error('좌석 번호가 게임 인원 범위를 벗어났습니다.');
    }
    if (ev.names != null && (!Array.isArray(ev.names) || ev.names.length > 4 ||
        !ev.names.every((v) => isShortText(v, 128)))) throw new Error('플레이어 이름 형식 오류');
    if ((ev.pai != null && !tile(ev.pai)) || (ev.dora_marker != null && !tile(ev.dora_marker)) ||
        (ev.consumed != null && !tiles(ev.consumed, 4)) ||
        (ev.tehai != null && !tiles(ev.tehai, 14)) ||
        (ev.tehais != null && (!Array.isArray(ev.tehais) || ev.tehais.length > 4 ||
          !ev.tehais.every((hand, idx) => tiles(hand, 14) ||
            (hand == null && (idx >= seats || ev.type === 'hora' || ev.type === 'ryukyoku')))))) throw new Error('패 형식 오류');
    const n = ev.type === 'chi' || ev.type === 'pon' ? 2 :
      ev.type === 'daiminkan' ? 3 : ev.type === 'ankan' ? 4 : 0;
    if (n && (!Array.isArray(ev.consumed) || ev.consumed.length !== n)) throw new Error('후로 패 수 오류');
    if (ev.type === 'chi') {
      const group = [ev.pai, ...(ev.consumed as string[])].map(String);
      const nums = group.map((v) => v[0] === '0' ? 5 : Number(v[0])).sort((a, b) => a - b);
      if (seats !== 4 || !group.every((t) => t[1] === group[0][1]) ||
          nums[1] !== nums[0] + 1 || nums[2] !== nums[1] + 1) throw new Error('치 조합 오류');
    }
    for (const row of [ev.scores, ev.deltas]) {
      if (row != null && (!Array.isArray(row) || row.length > 4 ||
          !row.every((v) => Number.isSafeInteger(v) && Math.abs(v) <= 10_000_000))) throw new Error('점수 형식 오류');
    }
  }
}

// Older viewers appended the already-included draw again. Do not mutate saved data on read.
export function normalizeLegacyBookmark<T>(v: T): T {
  if (!isObject(v) || v.scope === 'game' || !isObject(v.snapshot)) return v;
  const snap = v.snapshot;
  const hand = snap.hand;
  if (!Array.isArray(hand) || hand.length < 3 || hand.length > 15 || hand.length % 3 !== 0) return v;
  const last = hand[hand.length - 1];
  if (!tile(last) || last !== hand[hand.length - 2] ||
      !(snap.drawn === last || (snap.drawn === undefined && Object.hasOwn(snap, 'model_version') &&
        Object.keys(snap).every((key) => key === 'hand' || key === 'model_version')))) return v;
  return { ...v, snapshot: { ...snap, hand: hand.slice(0, -1), drawn: last } };
}

export function validBookmark(v: unknown): boolean {
  if (!isObject(v) || !isShortText(v.paipu_id, 160) || !v.paipu_id ||
      !isShortText(v.id, 512) || !v.id || !isShortText(v.title ?? '', 1024) ||
      (v.mode != null && v.mode !== '3p' && v.mode !== '4p')) return false;
  if (v.scope === 'game') return true;
  if ((v.scope != null && v.scope !== 'moment') || !isIndex(v.seat_id, v.mode === '3p' ? 3 : 4) ||
      !isIndex(v.round_idx, 64) || !isIndex(v.step_idx, 1201)) return false;
  const snap = v.snapshot;
  return snap == null || (isObject(snap) && (snap.hand == null || tiles(snap.hand, 14)) &&
    (snap.drawn == null || snap.drawn === '' || tile(snap.drawn)) &&
    (snap.severity == null || (typeof snap.severity === 'string' && severities.has(snap.severity))) &&
    ['actual', 'best', 'model_version'].every((k) => snap[k] == null || isShortText(snap[k], 256)));
}

function finiteFields(row: Record<string, unknown>, fields: string[]): boolean {
  return fields.every((key) => row[key] == null || Number.isFinite(row[key]));
}

function vector(value: unknown, max: number): boolean {
  return value == null || (Array.isArray(value) && value.length <= max && value.every(Number.isFinite));
}

function validDecisionDetails(d: Record<string, unknown>, seats: number): boolean {
  const ctx = d.context;
  if (!isShortText(d.category ?? '', 80) || !finiteFields(d, [
    'best_ev', 'actual_ev', 'ev_loss', 'prob', 'best_prob', 'actual_rank', 'logit_gap',
    'norm_loss', 'pt_loss', 'value_pt', 'temperature', 'shanten', 'deal_in', 'danger_points',
  ]) || !vector(d.tenpai, 4) ||
      (d.trigger_actor != null && !isIndex(d.trigger_actor, seats)) ||
      (d.trigger_event_idx != null && !isIndex(d.trigger_event_idx, 1201)) ||
      (d.trigger_pai && !tile(d.trigger_pai))) return false;
  if (ctx != null && (!isObject(ctx) || (ctx.hand != null && !tiles(ctx.hand, 14)) ||
      (ctx.drawn && !tile(ctx.drawn)) || (ctx.dora != null && !tiles(ctx.dora, 1200)) ||
      (ctx.melds != null && (!Array.isArray(ctx.melds) || ctx.melds.length > 8)) ||
      !vector(ctx.scores, 4) || (ctx.riichi_seats != null && (!Array.isArray(ctx.riichi_seats) ||
        ctx.riichi_seats.length > seats || !ctx.riichi_seats.every((v) => isIndex(v, seats)))) ||
      !finiteFields(ctx, ['remaining']))) return false;
  for (const table of [d.hand_deal_in, d.hand_danger_points]) {
    if (table != null && (!isObject(table) || Object.keys(table).length > 37 ||
        Object.entries(table).some(([key, x]) => !tile(key) || !Number.isFinite(x)))) return false;
  }
  const defense = d.miai_defense;
  if (defense != null && (!isObject(defense) || Object.keys(defense).length > 37 ||
      Object.entries(defense).some(([key, rows]) => !tile(key) || !Array.isArray(rows) ||
        rows.length > 4 || rows.some((row) => !Array.isArray(row) || !vector(row, 6))))) return false;
  return d.candidates == null || (Array.isArray(d.candidates) && d.candidates.length <= 256 &&
    d.candidates.every((c) => isObject(c) && isShortText(c.action, 256) &&
      finiteFields(c, ['ev', 'loss', 'prob', 'deal_in', 'danger_points', 'value_pt', 'logit_gap', 'pt_loss']) &&
      vector(c.outcome, 128) && vector(c.outcome18, 18)));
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

  const modelVersion = obj.model_version.trim();
  if (!modelVersion || !isShortText(modelVersion, 80) ||
      (obj.paipu_id != null && (!isShortText(obj.paipu_id, 160) || !obj.paipu_id.trim() ||
        obj.paipu_id === '.' || obj.paipu_id === '..'))) {
    throw new Error('복기 파일의 모델 버전 또는 패보 ID가 올바르지 않습니다.');
  }

  if (obj.rounds.length > 64) {
    throw new Error('복기 파일의 국 수(최대 64국)가 허용 범위를 초과했습니다.');
  }

  const mode = obj.mode === '3p' ? '3p' : '4p';
  const maxSeats = mode === '3p' ? 3 : 4;
  const rawSeats = Array.isArray(obj.seats) ? obj.seats.slice(0, maxSeats) : [];
  const seats = rawSeats.map((s, idx) => {
    const so = s && typeof s === 'object' ? (s as Record<string, unknown>) : {};
    const sid = isIndex(so.seat_id, maxSeats) ? so.seat_id : idx;
    return {
      seat_id: sid,
      tenhou_seat: isIndex(so.tenhou_seat, maxSeats) ? so.tenhou_seat : sid,
      orig_seat: isIndex(so.orig_seat, maxSeats) ? so.orig_seat : sid,
      nickname: clampStr(so.nickname, 64, `Player ${idx + 1}`),
      final_score: Number.isFinite(Number(so.final_score)) ? Number(so.final_score) : 0,
      rank: Number.isFinite(Number(so.rank)) ? Number(so.rank) : idx + 1,
      dan: typeof so.dan === 'string' ? clampStr(so.dan, 32) : undefined,
    };
  });

  let eventCount = 0;
  for (const r of obj.rounds) {
    if (!isObject(r) || !Array.isArray(r.events) || !Array.isArray(r.decisions) ||
        r.events.length > 1200 || r.decisions.length > 600 ||
        (r.oya != null && !isIndex(r.oya, maxSeats)) ||
        (r.round_idx != null && !isIndex(r.round_idx, 64)) ||
        !finiteFields(r, ['round_no', 'honba', 'kyotaku']) ||
        (r.dora_markers != null && !tiles(r.dora_markers, 1200)) ||
        (r.scores != null && (!Array.isArray(r.scores) || r.scores.length > 4 || !r.scores.every(Number.isSafeInteger)))) {
      throw new Error('유효하지 않은 복기 국 데이터입니다.');
    }
    eventCount += r.events.length;
    if (eventCount > 50_000) throw new Error('패보 이벤트 수 초과');
    validateEvents(r.events, maxSeats);
    for (const d of r.decisions) {
      if (!isObject(d) || !isIndex(d.seat, maxSeats) || !isIndex(d.step_idx, 1201) ||
          !isIndex(d.turn, 1201) || !isShortText(d.actual, 256) || !isShortText(d.best, 256) ||
          (d.severity != null && (typeof d.severity !== 'string' || !severities.has(d.severity))) ||
          !validDecisionDetails(d, maxSeats)) throw new Error('복기 판단 형식 오류');
    }
  }

  const cleanEngine =
    obj.engine === 'miai' || obj.engine === 'pxr' || obj.engine === 'prism' || obj.engine === 'custom'
      ? obj.engine
      : modelVersion.toLowerCase().includes('miai')
        ? 'miai'
        : modelVersion.toLowerCase().startsWith('pxr')
          ? 'pxr'
          : 'prism';

  const cleanMetric: 'ev' | 'prob' =
    obj.metric_type === 'ev' || obj.metric_type === 'prob'
      ? obj.metric_type
      : cleanEngine === 'pxr' || cleanEngine === 'custom'
        ? 'prob'
        : 'ev';

  // Explicitly copy only safe ReviewResultV1 fields (strips unknown fields like rogue `holo_paipu_url`)
  if (obj.seat_summaries != null && (!isObject(obj.seat_summaries) ||
      Object.entries(obj.seat_summaries).some(([key, summary]) =>
        !/^[0-3]$/.test(key) || Number(key) >= maxSeats || !isObject(summary) ||
        (summary.seat_id != null && summary.seat_id !== Number(key)) ||
        Object.entries(summary).some(([field, v]) => v != null &&
          (field === 'nickname' || field === 'grade' ? !isShortText(v, 256) : !Number.isFinite(v)))))) {
    throw new Error('좌석별 요약 형식 오류');
  }
  const sanitized: ReviewResultV1 = {
    schema_version: 1,
    metric_type: cleanMetric,
    paipu_id: clampStr(obj.paipu_id, 160, `imported_${Date.now()}`),
    mode,
    room_code: Number.isFinite(Number(obj.room_code)) ? Number(obj.room_code) : 0,
    round_type: Number(obj.round_type) === 1 ? 1 : Number(obj.round_type) === 2 ? 2 : 3,
    start_at: Number.isFinite(Number(obj.start_at)) ? Number(obj.start_at) : 0,
    model_version: modelVersion,
    engine: cleanEngine,
    backend_used: typeof obj.backend_used === 'string' ? clampStr(obj.backend_used, 64) : undefined,
    seats,
    // Custom rules can expose more indicators. Keep original events and indices intact.
    rounds: (obj.rounds as ReviewResultV1['rounds']).map((r) => ({
      ...r,
      dora_markers: r.dora_markers?.slice(0, 5) ?? [],
      decisions: r.decisions.map((d) => d.context?.dora ? {
        ...d, context: { ...d.context, dora: d.context.dora.slice(0, 5) },
      } : d),
    })),
    seat_summaries:
      obj.seat_summaries && typeof obj.seat_summaries === 'object' && !Array.isArray(obj.seat_summaries)
        ? (obj.seat_summaries as ReviewResultV1['seat_summaries'])
        : undefined,
    rule_notes: Array.isArray(obj.rule_notes)
      ? (obj.rule_notes.slice(0, 32) as Array<Record<string, unknown>>)
      : undefined,
    source_name: typeof obj.source_name === 'string' ? clampStr(obj.source_name, 200) : undefined,
    paipu_url: sanitizeReplayReference(obj.paipu_url),
    rule_disp: typeof obj.rule_disp === 'string' ? clampStr(obj.rule_disp, 128) : undefined,
    title_disp: typeof obj.title_disp === 'string' ? clampStr(obj.title_disp, 128) : undefined,
    created_at: Number.isFinite(Number(obj.created_at)) ? Number(obj.created_at) : Date.now(),
    game_time_ms: Number.isFinite(Number(obj.game_time_ms)) ? Number(obj.game_time_ms) : undefined,
  };

  return sanitized;
}
