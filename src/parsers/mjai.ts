/**
 * MJAI JSONL & Tenhou JSON parser/normalizer for paipu-select.onrender.com exports.
 * Supports:
 *  - 4P & 3P MJAI JSONL (`PAIPU_Epsilon.jsonl`, `PAIPU_Epsilon_3P.jsonl`)
 *  - 4P & 3P Tenhou JSON (`PAIPU_yonma.json`, `PAIPU_sanma.json`)
 *  - Completed `ReviewResultV1` JSON (`.review.json`)
 */

import type { GameMode, MjaiEvent, ReviewRound, ReviewSeatMeta } from '../engines/types.ts';
import { convertTenhouJsonToMjai } from './tenhouToMjai.ts';
import { MAX_PAIPU_UPLOAD_BYTES, safeJsonParse, validateEvents } from './sanitize.ts';
import {
  detectPaipuPlatformAndRoom,
  getBuiltinBotForPlatform,
  getBuiltinBotForRoom,
  resolveCustomMiaiBotForPaipu,
  resolveCustomPrismStyleForPaipu,
  type RoomMiaiBot,
} from '../storage/roomReviewPrefs.ts';

export interface ParsedPaipu {
  paipu_id: string;
  source_name: string;
  /** Original or derived shareable paipu URL / log ID (Majsoul, Tenhou, Riichi City, Holo) */
  paipu_url?: string;
  /** Raw source Tenhou JSON (if converted or uploaded as JSON) for 1-click JSON export */
  raw_json?: string;
  /** Table rule label from Tenhou JSON (e.g. '王座の間南喰赤', '玉の間南喰赤') */
  rule_disp?: string;
  /** Table title label from Tenhou JSON `title` (e.g. Riichi City / Holo room name) */
  title_disp?: string;
  /** Whether red fives (akadora) are enabled (false for no-aka rules) */
  aka_flag?: boolean;
  mode: GameMode;
  round_type: number; // 2 = East-only, 3 = South (Hanchan)
  seats: ReviewSeatMeta[];
  events: MjaiEvent[];
  rounds: Omit<ReviewRound, 'decisions'>[];
  /** Seat inferred from paipu URL (e.g. Majsoul `_a...` or Tenhou `tw=`) */
  preferred_seat?: number;
  /** Game timestamp in epoch milliseconds extracted from paipu metadata */
  game_time_ms?: number;
}

const CELESTIAL_RANK_RE = /魂天|혼천|celestial/i;
const SAINT_OR_BELOW_RANK_RE =
  /初心|雀士|雀傑|雀豪|雀聖|초심|작사|작걸|작호|작성|novice|adept|expert|master|saint|初段|二段|三段|四段|五段|六段|七段|八段|九段|十段/i;
const LOWER_ROOM_RE = /銅[の之]間|銀[の之]間|金[の之]間|玉[の之]間|동탁|은탁|금탁|옥탁/i;
const THRONE_ROOM_RE = /王座|왕좌|天上の殿|天外天|천외천|천상의전/i;

/**
 * Recommended Miai style for a paipu & selected seat:
 * - User's configured per-room override -> per-platform override (separate for 4P and 3P)
 * - Built-in fallback:
 *   - 3P: Holo Mahjong Platinum/Radiance -> 'A', all other 3P platforms/rooms -> 'B'
 *   - 4P Tenhou (천봉) -> 'C' (Avoid 4th / 라스 회피)
 *   - 4P Riichi City (마작일번가) / Holo Mahjong (홀로마작) -> 'B' (Balanced / 균형)
 *   - 4P Majsoul Bronze~Jade -> 'C'; Throne Room -> 'B' for Celestial (혼천) / 'C' for Saint and below (작성 이하);
 *     Heavenly Realm -> 'B'
 */
function builtinMiaiBotForPaipu(
  paipu: ParsedPaipu,
  selectedSeat: number | 'all',
): RoomMiaiBot {
  const checkDan = (dan?: string): 'B' | 'C' | null => {
    const s = String(dan || '').trim();
    if (!s) return null;
    if (CELESTIAL_RANK_RE.test(s)) return 'B';
    if (SAINT_OR_BELOW_RANK_RE.test(s)) return 'C';
    return null;
  };
  const checkSelectedDan = (): 'B' | 'C' | null => {
    if (typeof selectedSeat === 'number' && paipu.seats[selectedSeat]) {
      return checkDan(paipu.seats[selectedSeat].dan);
    }
    const dans = paipu.seats.map((s) => checkDan(s.dan)).filter((x): x is 'B' | 'C' => x !== null);
    if (dans.length > 0) {
      return dans.every((d) => d === 'B') ? 'B' : 'C';
    }
    return null;
  };

  const detected = detectPaipuPlatformAndRoom(paipu);
  if (detected.roomKey) {
    // 4P Majsoul Throne Room special rule: Celestial (혼천) -> 'B', Saint and below (작성 이하) -> 'C'
    if (paipu.mode === '4p' && detected.roomKey === 'majsoul:throne') {
      const danRes = checkSelectedDan();
      if (danRes) return danRes;
      return 'B';
    }
    return getBuiltinBotForRoom(detected.roomKey, paipu.mode);
  }
  if (detected.platform) {
    if (paipu.mode === '4p' && detected.platform === 'majsoul') {
      const danRes = checkSelectedDan();
      if (danRes) return danRes;
    }
    return getBuiltinBotForPlatform(detected.platform, paipu.mode);
  }

  if (paipu.mode !== '4p') {
    return 'B';
  }

  const disp = `${String(paipu.rule_disp || '')} ${String(paipu.title_disp || '')}`;
  if (THRONE_ROOM_RE.test(disp)) {
    const danRes = checkSelectedDan();
    if (danRes) return danRes;
    return 'B';
  }
  if (LOWER_ROOM_RE.test(disp)) return 'C';

  const danRes = checkSelectedDan();
  if (danRes) return danRes;

  return 'B';
}

export function recommendedMiaiBotForPaipu(
  paipu: ParsedPaipu | null,
  selectedSeat: number | 'all',
): RoomMiaiBot {
  if (!paipu) return 'B';

  const custom = resolveCustomMiaiBotForPaipu(paipu);
  if (custom) return custom.bot;

  return builtinMiaiBotForPaipu(paipu, selectedSeat);
}

export type PrismV4Style = 'attack' | 'balance' | 'defence';

/**
 * Recommended Epsilon-Prism 4P v4.0 style:
 *  1. User's explicit Prism v4 per-room / per-platform override (Settings -> 게임 · 탁별 기본 AI 설정)
 *  2. Built-in 4P room/rank/platform rules mirroring Miai 4P defaults:
 *     - Miai 'A' -> 'attack', Miai 'C' -> 'defence', Miai 'B' / 'H' -> 'balance'
 */
export function recommendedPrismV4StyleForPaipu(
  paipu: ParsedPaipu | null,
  selectedSeat: number | 'all',
): PrismV4Style {
  if (!paipu || paipu.mode !== '4p') return 'balance';
  const custom = resolveCustomPrismStyleForPaipu(paipu);
  if (custom) {
    if (custom.style === 'A') return 'attack';
    if (custom.style === 'D') return 'defence';
    return 'balance';
  }
  const bot = builtinMiaiBotForPaipu(paipu, selectedSeat);
  if (bot === 'A') return 'attack';
  if (bot === 'C') return 'defence';
  return 'balance';
}

const MAJSOUL_REF_RE =
  /(\d{6}-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:_a?\d+)?(?:_\d+)?)/;
const TENHOU_REF_RE =
  /(\d{10}gm-[0-9a-fA-F]{4}-[0-9a-fA-F]{4,5}-[0-9a-fA-F]{8})/;
const HOLO_UUID_REF_RE =
  /([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:@([0-3]))?/;
const RIICHI_CITY_REF_RE =
  /^([a-zA-Z0-9]{20})(?:@([0-3]))?$/;

export function inferPaipuShareLink(raw?: string | null, seat?: number): string | undefined {
  const s = String(raw || '').trim();
  if (!s) return undefined;
  if (/^https?:\/\//i.test(s)) return s;

  const base = s.replace(/\.(json|jsonl|txt)$/i, '').trim();
  if (!base || base.startsWith('local-')) return undefined;

  const ms = MAJSOUL_REF_RE.exec(base);
  if (ms) {
    return `https://game.mahjongsoul.com/?paipu=${ms[1]}`;
  }

  const th = TENHOU_REF_RE.exec(base);
  if (th) {
    const tw = typeof seat === 'number' && seat >= 0 && seat <= 3 ? `&tw=${seat}` : '';
    return `https://tenhou.net/0/?log=${th[1]}${tw}`;
  }

  const rc = RIICHI_CITY_REF_RE.exec(base);
  if (rc) {
    const suffix = rc[2] ?? (typeof seat === 'number' && seat >= 0 && seat <= 3 ? String(seat) : '');
    return suffix !== '' ? `${rc[1]}@${suffix}` : rc[1];
  }

  const holo = HOLO_UUID_REF_RE.exec(base);
  if (holo) {
    const suffix = holo[2] ?? (typeof seat === 'number' && seat >= 0 && seat <= 3 ? String(seat) : '');
    return suffix !== '' ? `${holo[1].toLowerCase()}@${suffix}` : holo[1].toLowerCase();
  }

  return undefined;
}

const WIND_INDEX: Record<string, number> = { E: 0, S: 1, W: 2, N: 3 };

function fnv1aHex(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function normalizeMjaiTile(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (s === '0m') return '5mr';
  if (s === '0p') return '5pr';
  if (s === '0s') return '5sr';
  return s;
}

export function detectPlayerCountFromEvents(events: MjaiEvent[]): 3 | 4 {
  for (const ev of events) {
    if (ev.type === 'start_kyoku') {
      if (Array.isArray(ev.scores) && ev.scores.length === 3) return 3;
      if (Array.isArray(ev.tehais)) {
        if (ev.tehais.length === 3) return 3;
        // A concealed fourth hand is also normal in four-player POV logs.
        // Keep the padded three-player convention when its unused slot has no activity.
        if (ev.tehais.length === 4 && (
          (ev.scores?.length === 4 && Number.isFinite(ev.scores[3]) && ev.scores[3] !== 0) ||
          events.some((e) => e.actor === 3 || e.oya === 3)
        )) return 4;
        if (
          ev.tehais.length >= 4 &&
          (!Array.isArray(ev.tehais[3]) ||
            ev.tehais[3].length === 0 ||
            ev.tehais[3].every((t) => !t || t === '?' || t === 'back'))
        ) {
          return 3;
        }
      }
      return 4;
    }
    if (ev.type === 'start_game' && Array.isArray(ev.names)) {
      if (ev.names.length === 3) return 3;
    }
  }
  return 4;
}

export function detectRoundTypeFromEvents(events: MjaiEvent[]): number {
  const startGame = events.find((e) => e.type === 'start_game');
  if (startGame && typeof startGame.kyoku_first === 'number' && startGame.kyoku_first >= 4) {
    return 2;
  }
  const kyokus = events.filter((e) => e.type === 'start_kyoku');
  const hasSouthOrWest = kyokus.some((k) => k.bakaze === 'S' || k.bakaze === 'W' || k.bakaze === 'N');
  if (hasSouthOrWest) return 3;
  // Heuristic: if East-only ended at E4/E3 with top >= 30000 and no South rounds
  if (kyokus.length > 0) {
    const last = kyokus[kyokus.length - 1];
    const pnum = detectPlayerCountFromEvents(events);
    if (last.bakaze === 'E' && Number(last.kyoku || 1) >= pnum) {
      // Check if scores suggest East-only game
      const endEv = events.find((e) => e.type === 'end_game');
      if (endEv && Array.isArray(endEv.scores)) {
        const maxScore = Math.max(...endEv.scores.map(Number));
        const minScore = Math.min(...endEv.scores.map(Number));
        if (minScore >= 0 && maxScore >= (pnum === 3 ? 40000 : 30000)) {
          return 2;
        }
      }
    }
  }
  return 3;
}

function buildOutcomeFromRoundEvents(
  roundEvents: MjaiEvent[],
  pnum: number,
): unknown[] {
  const horas = roundEvents.filter((e) => e.type === 'hora');
  if (horas.length > 0) {
    const out: unknown[] = ['和了'];
    for (const h of horas) {
      const deltas = Array.isArray(h.deltas)
        ? h.deltas.slice(0, pnum).map((x) => Number(x || 0))
        : new Array(pnum).fill(0);
      const actor = Number(h.actor ?? 0);
      const target = Number(h.target ?? actor);
      const pao = typeof h.pao === 'number' ? h.pao : actor;
      const detail: unknown[] = [actor, target, pao];
      if (typeof h.score_text === 'string') {
        detail.push(h.score_text);
      }
      out.push(deltas, detail);
    }
    return out;
  }
  const ryu = roundEvents.find((e) => e.type === 'ryukyoku');
  if (ryu) {
    const reasonMap: Record<string, string> = {
      fanpai: '流局',
      exhaustive_draw: '流局',
      nagashimangan: '流し満貫',
      kyushukyuhai: '九種九牌',
      sukaikan: '四槓散了',
      suufon_renda: '四風連打',
      suucha_riichi: '四家立直',
      sanchahou: '三家和了',
    };
    const label = reasonMap[String(ryu.reason || '')] || String(ryu.reason || '流局');
    const deltas = Array.isArray(ryu.deltas)
      ? ryu.deltas.slice(0, pnum).map((x) => Number(x || 0))
      : new Array(pnum).fill(0);
    return [label, deltas];
  }
  return [];
}

export function buildViewerRoundsFromMjai(
  events: MjaiEvent[],
  pnum: 3 | 4,
): Omit<ReviewRound, 'decisions'>[] {
  const rounds: Omit<ReviewRound, 'decisions'>[] = [];
  let curEvents: MjaiEvent[] | null = null;
  let roundIdx = -1;

  for (const rawEv of events) {
    const ev: MjaiEvent = { ...rawEv };
    if (ev.pai !== undefined) ev.pai = normalizeMjaiTile(ev.pai);
    if (ev.dora_marker !== undefined) ev.dora_marker = normalizeMjaiTile(ev.dora_marker);
    if (Array.isArray(ev.consumed)) ev.consumed = ev.consumed.map(normalizeMjaiTile);
    if (Array.isArray(ev.tehais)) {
      ev.tehais = ev.tehais.slice(0, pnum).map((h) => (Array.isArray(h) ? h.map(normalizeMjaiTile) : []));
    }
    if (Array.isArray(ev.scores)) {
      ev.scores = ev.scores.slice(0, pnum).map((x) => Number(x || 0));
    }
    if (Array.isArray(ev.deltas)) {
      ev.deltas = ev.deltas.slice(0, pnum).map((x) => Number(x || 0));
    }
    if (ev.type === 'nukidora') {
      ev.type = 'kita';
      ev.pai = 'N';
    }

    if (ev.type === 'start_kyoku') {
      roundIdx += 1;
      const windIdx = WIND_INDEX[String(ev.bakaze || 'E')] ?? 0;
      const kyokuNum = Math.max(1, Number(ev.kyoku || 1));
      const roundNo = windIdx * 4 + (kyokuNum - 1);
      curEvents = [ev];
      rounds.push({
        round_idx: roundIdx,
        round_no: roundNo,
        honba: Number(ev.honba || 0),
        kyotaku: Number(ev.kyotaku || 0),
        oya: Number(ev.oya ?? ((kyokuNum - 1) % pnum)),
        scores: Array.isArray(ev.scores)
          ? ev.scores.slice(0, pnum)
          : new Array(pnum).fill(pnum === 3 ? 35000 : 25000),
        dora_markers: ev.dora_marker ? [String(ev.dora_marker)] : [],
        outcome: [],
        events: curEvents,
      });
    } else if (curEvents !== null) {
      curEvents.push(ev);
      if (ev.type === 'dora' && ev.dora_marker) {
        rounds[rounds.length - 1].dora_markers.push(String(ev.dora_marker));
      }
      if (ev.type === 'end_kyoku') {
        rounds[rounds.length - 1].outcome = buildOutcomeFromRoundEvents(curEvents, pnum);
        curEvents = null;
      }
    }
  }

  for (const r of rounds) {
    if (!r.outcome.length) {
      r.outcome = buildOutcomeFromRoundEvents(r.events, pnum);
    }
  }
  return rounds;
}

const TENHOU_INLINE_JSON_PREFIX_RE =
  /https?:\/\/(?:[^/\s"'<>]+\.)?tenhou\.net\/[^\s"'<>]*?(?:[#?&])json=/i;

export interface TenhouInlineJsonExtract {
  jsonText: string;
  seat?: number;
  matchedUrl: string;
}

function findBalancedJsonObjectEnd(s: string): number {
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Extracts raw Tenhou JSON text and optional `tw=` view seat from a
 * `tenhou.net/6/#json=...`, `tenhou.net/5/#json=...`, or `?json=...` URL.
 * Supports both percent-encoded (`%7B...%7D`) and unencoded (`{...}`) payloads.
 */
export function extractTenhouInlineJson(raw: string): TenhouInlineJsonExtract | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const m = TENHOU_INLINE_JSON_PREFIX_RE.exec(trimmed);
  if (!m || m.index === undefined) return null;

  const prefix = m[0];
  const after = trimmed.slice(m.index + prefix.length);
  if (!after) return null;

  let jsonText = '';
  let tail = '';
  let matchedUrl = '';

  if (after.startsWith('{')) {
    const endIdx = findBalancedJsonObjectEnd(after);
    if (endIdx < 0) return null;
    jsonText = after.slice(0, endIdx + 1);
    const rawTail = after.slice(endIdx + 1);
    const tailStop = rawTail.search(/[\s"'<>]/);
    tail = tailStop >= 0 ? rawTail.slice(0, tailStop) : rawTail;
    matchedUrl = `${prefix}${jsonText}${tail}`;
  } else {
    const stop = after.search(/[&#\s"'<>]/);
    const rawEncoded = stop >= 0 ? after.slice(0, stop) : after;
    const encoded = rawEncoded.replace(/[),.;]+$/, '');
    const rawTail = stop >= 0 ? after.slice(stop) : '';
    const tailStop = rawTail.search(/[\s"'<>]/);
    tail = tailStop >= 0 ? rawTail.slice(0, tailStop) : rawTail;
    if (!encoded) return null;

    let decoded = '';
    try {
      decoded = decodeURIComponent(encoded);
    } catch {
      try {
        decoded = decodeURIComponent(encoded.replace(/\+/g, '%20'));
      } catch {
        return null;
      }
    }
    const candidate = decoded.trim();
    if (!candidate.startsWith('{') || !candidate.endsWith('}')) return null;
    jsonText = candidate;
    matchedUrl = `${prefix}${encoded}${tail}`;
  }

  let seat: number | undefined;
  const twSearch = `${prefix}&${tail}`;
  const twMatch = /(?:^|[#?&])tw=([0-3])(?:$|[&#\s),.;])/.exec(twSearch);
  if (twMatch) {
    seat = Number(twMatch[1]);
  }

  return { jsonText, seat, matchedUrl };
}

export function isTenhouInlineJsonUrl(raw: string): boolean {
  return TENHOU_INLINE_JSON_PREFIX_RE.test(String(raw || '').trim());
}

export function parseMjaiJsonlText(
  text: string,
  sourceName = 'PAIPU_Epsilon.jsonl',
): ParsedPaipu {
  if (text.length > MAX_PAIPU_UPLOAD_BYTES || new TextEncoder().encode(text).length > MAX_PAIPU_UPLOAD_BYTES) {
    throw new Error('패보 파일 크기가 허용 한도를 초과했습니다.');
  }
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('패보 내용이 비어 있습니다.');
  }

  const inlineTenhou = extractTenhouInlineJson(trimmed);
  if (!inlineTenhou && isTenhouInlineJsonUrl(trimmed)) {
    throw new Error('천봉 JSON 주소가 잘렸거나 형식이 올바르지 않아요.');
  }
  const effectiveText = inlineTenhou ? inlineTenhou.jsonText : trimmed;

  // Detect single JSON object (Tenhou JSON from paipu-select, tenhou.net/5|6/#json=..., or wrapped JSON)
  if (effectiveText.startsWith('{') && !effectiveText.includes('\n{')) {
    try {
      const obj = safeJsonParse<Record<string, unknown>>(effectiveText) as any;
      if (obj && Array.isArray(obj.log)) {
        if (obj.log.length > 64) throw new Error('패보는 최대 64국까지 지원합니다.');
        const converted = convertTenhouJsonToMjai(obj);
        const res = parseMjaiEventArray(converted.events, sourceName, converted.roundType, converted.names);
        const refHint = typeof obj.ref === 'string' && obj.ref ? obj.ref : sourceName;
        res.paipu_url = inferPaipuShareLink(refHint, inlineTenhou?.seat);
        if (
          inlineTenhou?.seat !== undefined &&
          inlineTenhou.seat >= 0 &&
          inlineTenhou.seat < res.seats.length
        ) {
          res.preferred_seat = inlineTenhou.seat;
        }
        if (Array.isArray(obj.dan)) {
          for (let i = 0; i < res.seats.length; i++) {
            const d = obj.dan[i];
            if (typeof d === 'string' && d.trim()) {
              res.seats[i].dan = d.trim();
            }
          }
        }
        if (obj.rule && typeof obj.rule.disp === 'string' && obj.rule.disp.trim()) {
          res.rule_disp = obj.rule.disp.trim();
        }
        if (Array.isArray(obj.title)) {
          const titleParts = obj.title
            .filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((s: string) => s.trim());
          if (titleParts.length > 0) res.title_disp = titleParts.join(' ');
        } else if (typeof obj.title === 'string' && obj.title.trim()) {
          res.title_disp = obj.title.trim();
        }
        if (converted.akaFlag !== undefined) {
          res.aka_flag = converted.akaFlag;
        }
        res.raw_json = effectiveText;
        return res;
      }
      if (inlineTenhou) {
        throw new Error('천봉 JSON 주소에 대국 기록(log)이 없어요.');
      }
    } catch (error) {
      if (inlineTenhou) {
        if (error instanceof SyntaxError) {
          throw new Error('천봉 JSON 주소 형식이 올바르지 않아요.');
        }
        throw error;
      }
      if (!(error instanceof SyntaxError)) throw error;
      // Not a single JSON document; fall through to JSONL parsing
    }
  }

  // Also support JSON array of MJAI events
  if (trimmed.startsWith('[')) {
    const arr = safeJsonParse<unknown>(trimmed);
    if (Array.isArray(arr) && arr.length > 0 && typeof (arr[0] as MjaiEvent)?.type === 'string') {
      if (arr.length > 50_000) {
        throw new Error('패보 이벤트 수가 허용 한도(50,000건)를 초과했습니다.');
      }
      return parseMjaiEventArray(arr as MjaiEvent[], sourceName);
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length > 50_000) {
    throw new Error('패보 줄 수가 허용 한도(50,000줄)를 초과했습니다.');
  }

  const events: MjaiEvent[] = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      const parsed = safeJsonParse<Record<string, unknown>>(lines[i]);
      if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') {
        events.push(parsed as MjaiEvent);
      }
    } catch (err) {
      throw new Error(`JSONL ${i + 1}번째 줄 파싱 오류: ${(err as Error).message}`);
    }
  }

  if (!events.some((e) => e.type === 'start_kyoku')) {
    throw new Error('유효한 MJAI 패보가 아닙니다 (start_kyoku 이벤트를 찾을 수 없습니다).');
  }

  return parseMjaiEventArray(events, sourceName);
}

export function parseMjaiEventArray(
  rawEvents: MjaiEvent[],
  sourceName = 'PAIPU_Epsilon.jsonl',
  explicitRoundType?: number,
  explicitNames?: string[],
): ParsedPaipu {
  if (rawEvents.length > 50_000 || rawEvents.some((e) => !e || typeof e.type !== 'string')) {
    throw new Error('패보 이벤트 형식 또는 수 오류');
  }
  const pnum = detectPlayerCountFromEvents(rawEvents);
  validateEvents(rawEvents, pnum);
  const mode: GameMode = pnum === 3 ? '3p' : '4p';

  const normalizedEvents: MjaiEvent[] = rawEvents.map((raw) => {
    const ev: MjaiEvent = { ...raw };
    if (ev.pai !== undefined) ev.pai = normalizeMjaiTile(ev.pai);
    if (ev.dora_marker !== undefined) ev.dora_marker = normalizeMjaiTile(ev.dora_marker);
    if (Array.isArray(ev.consumed)) ev.consumed = ev.consumed.map(normalizeMjaiTile);
    if (Array.isArray(ev.tehais)) {
      ev.tehais = ev.tehais.slice(0, pnum).map((h) => (Array.isArray(h) ? h.map(normalizeMjaiTile) : []));
    }
    if (Array.isArray(ev.scores)) {
      ev.scores = ev.scores.slice(0, pnum).map((x) => Number(x || 0));
    }
    if (Array.isArray(ev.deltas)) {
      ev.deltas = ev.deltas.slice(0, pnum).map((x) => Number(x || 0));
    }
    if (ev.type === 'nukidora') {
      ev.type = 'kita';
      ev.pai = 'N';
    }
    return ev;
  });

  const startGame = normalizedEvents.find((e) => e.type === 'start_game');
  const akaFlag =
    typeof startGame?.aka_flag === 'boolean' ? startGame.aka_flag : undefined;
  const rawNames = explicitNames ?? (Array.isArray(startGame?.names) ? startGame.names : []);
  const seats: ReviewSeatMeta[] = Array.from({ length: pnum }, (_, i) => ({
    seat_id: i,
    tenhou_seat: i,
    orig_seat: i,
    user_id: `seat-${i}`,
    nickname: String(rawNames[i] || `Player ${i + 1}`),
  }));

  const roundType = explicitRoundType ?? detectRoundTypeFromEvents(normalizedEvents);
  const rounds = buildViewerRoundsFromMjai(normalizedEvents, pnum);
  if (!rounds.length) {
    throw new Error('패보에서 국(kyoku)을 찾을 수 없습니다.');
  }

  const fingerprint = fnv1aHex(
    `${mode}:${rounds.length}:${JSON.stringify(rounds[0].events.slice(0, 6))}`,
  );
  const paipuId = `local-${mode}-${fingerprint}`;

  const rawGameTime = Number(startGame?.game_time_ms ?? startGame?.start_time ?? startGame?.end_time ?? 0);
  const gameTimeMs =
    Number.isFinite(rawGameTime) && rawGameTime > 1e9
      ? rawGameTime > 1e12
        ? rawGameTime
        : rawGameTime * 1000
      : undefined;

  return {
    paipu_id: paipuId,
    source_name: sourceName,
    paipu_url: inferPaipuShareLink(sourceName),
    mode,
    round_type: roundType,
    seats,
    events: normalizedEvents,
    rounds,
    aka_flag: akaFlag,
    game_time_ms: gameTimeMs,
  };
}
