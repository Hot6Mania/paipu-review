/**
 * Deterministic `paipu-onnx-v1` feature encoder & action mapper for user-created
 * Riichi Mahjong ONNX models.
 *
 * Security design:
 *  - Pure TypeScript math over MJAI events — ZERO untrusted code execution.
 *  - Exact parity with `paipu-custom-ai-starter/features.py`.
 *
 * Tensor contract (`paipu-onnx-v1`):
 *  - Input `tile_feats`:   float32[1, 16, 34]
 *  - Input `global_feats`: float32[1, 16]
 *  - Input `legal_mask`:   float32[1, 46]
 *  - Output `policy_logits`: float32[1, 46] (required)
 *  - Output `value`:         float32[1, 1]  (optional)
 *  - Output `tenpai`:        float32[1, 3]  (optional)
 *  - Output `deal_in`:       float32[1, 34] (optional)
 */

import type { DecisionContext, GameMode, MjaiEvent, ReviewCandidate } from './types.ts';

export const CUSTOM_ONNX_SCHEMA = 'paipu-onnx-v1';
export const TILE_CHANNELS = 16;
export const NUM_TILES = 34;
export const GLOBAL_FEATURES = 16;
export const NUM_ACTIONS = 46;

export const ACT_AKA_5M = 34;
export const ACT_AKA_5P = 35;
export const ACT_AKA_5S = 36;
export const ACT_REACH = 37;
export const ACT_CHI = 38;
export const ACT_PON = 39;
export const ACT_KAN = 40;
export const ACT_HORA = 41;
export const ACT_RYUKYOKU = 42;
export const ACT_PASS = 43;
export const ACT_KITA = 44;

const TILE_NAMES: readonly string[] = [
  '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m',
  '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p',
  '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s',
  'E', 'S', 'W', 'N', 'P', 'F', 'C',
];

const TILE_TO_IDX = new Map<string, number>();
TILE_NAMES.forEach((t, i) => TILE_TO_IDX.set(t, i));
TILE_TO_IDX.set('5mr', 4);
TILE_TO_IDX.set('0m', 4);
TILE_TO_IDX.set('5pr', 13);
TILE_TO_IDX.set('0p', 13);
TILE_TO_IDX.set('5sr', 22);
TILE_TO_IDX.set('0s', 22);

export function normalizeTileName(raw: string | undefined): string {
  const s = String(raw || '').trim();
  if (s === '0m') return '5mr';
  if (s === '0p') return '5pr';
  if (s === '0s') return '5sr';
  return s;
}

export function tileToIndex(raw: string | undefined): number {
  const norm = normalizeTileName(raw);
  const idx = TILE_TO_IDX.get(norm);
  return idx !== undefined ? idx : -1;
}

export function isRedFive(raw: string | undefined): boolean {
  const s = normalizeTileName(raw);
  return s === '5mr' || s === '5pr' || s === '5sr';
}

export function doraNextIndex(indicatorIdx: number, mode: GameMode): number {
  if (indicatorIdx < 0 || indicatorIdx >= NUM_TILES) return -1;
  if (indicatorIdx < 27) {
    const suitBase = Math.floor(indicatorIdx / 9) * 9;
    const rank = indicatorIdx % 9;
    if (mode === '3p' && suitBase === 0) {
      // 3P manzu only has 1m and 9m: 1m indicator -> 9m dora, 9m indicator -> 1m dora
      return rank === 0 ? 8 : 0;
    }
    return suitBase + ((rank + 1) % 9);
  }
  if (indicatorIdx <= 30) {
    // Winds E(27) -> S(28) -> W(29) -> N(30) -> E(27)
    return 27 + ((indicatorIdx - 27 + 1) % 4);
  }
  // Dragons P(31) -> F(32) -> C(33) -> P(31)
  return 31 + ((indicatorIdx - 31 + 1) % 3);
}

export function actionIndexToLabel(idx: number): string {
  if (idx >= 0 && idx < 34) return `dahai ${TILE_NAMES[idx]}`;
  if (idx === ACT_AKA_5M) return 'dahai 5mr';
  if (idx === ACT_AKA_5P) return 'dahai 5pr';
  if (idx === ACT_AKA_5S) return 'dahai 5sr';
  if (idx === ACT_REACH) return 'reach';
  if (idx === ACT_CHI) return 'chi';
  if (idx === ACT_PON) return 'pon';
  if (idx === ACT_KAN) return 'kan';
  if (idx === ACT_HORA) return 'hora';
  if (idx === ACT_RYUKYOKU) return 'ryukyoku';
  if (idx === ACT_PASS) return 'none';
  if (idx === ACT_KITA) return 'kita';
  return 'none';
}

export function discardTileToActionIndex(raw: string): number {
  const norm = normalizeTileName(raw);
  if (norm === '5mr') return ACT_AKA_5M;
  if (norm === '5pr') return ACT_AKA_5P;
  if (norm === '5sr') return ACT_AKA_5S;
  return tileToIndex(norm);
}

function removeOneTile(hand: string[], tile: string): boolean {
  const norm = normalizeTileName(tile);
  const exact = hand.indexOf(norm);
  if (exact >= 0) {
    hand.splice(exact, 1);
    return true;
  }
  const idx = tileToIndex(norm);
  const fallback = hand.findIndex((t) => tileToIndex(t) === idx);
  if (fallback >= 0) {
    hand.splice(fallback, 1);
    return true;
  }
  return false;
}

export interface CustomDecisionSnapshot {
  stepIdx: number;
  turn: number;
  seat: number;
  category: string;
  actualActionIdx: number;
  actualLabel: string;
  actualTsumogiri?: boolean;
  facingRiichi: boolean;
  isOya: boolean;
  isAllLast: boolean;
  ledToDealIn: boolean;
  triggerEventIdx?: number;
  triggerPai?: string;
  triggerActor?: number;
  tileFeats: Float32Array;
  globalFeats: Float32Array;
  legalMask: Float32Array;
  context: DecisionContext;
}

interface RoundSimState {
  pnum: number;
  mode: GameMode;
  bakaze: string;
  kyoku: number;
  honba: number;
  kyotaku: number;
  oya: number;
  scores: number[];
  doraMarkers: string[];
  hands: string[][];
  drawn: Array<string | null>;
  discards: string[][];
  melds: Array<Array<{ type: string; tiles: string[]; called?: string; consumed?: string[] }>>;
  riichi: boolean[];
  riichiSafe: Array<Set<number>>;
  remaining: number;
  turns: number[];
}

function windToFloat(w: string): number {
  if (w === 'E') return 0;
  if (w === 'S') return 1 / 3;
  if (w === 'W') return 2 / 3;
  return 1;
}

function encodeStateTensors(
  st: RoundSimState,
  seat: number,
  legalMask: Float32Array,
  triggerTile?: string,
): { tileFeats: Float32Array; globalFeats: Float32Array } {
  const tileFeats = new Float32Array(TILE_CHANNELS * NUM_TILES);
  const globalFeats = new Float32Array(GLOBAL_FEATURES);

  const hand = st.hands[seat] || [];
  // Ch 0: hero hand counts / 4; Ch 1: hero red five presence
  for (const t of hand) {
    const idx = tileToIndex(t);
    if (idx >= 0) {
      tileFeats[0 * NUM_TILES + idx] = Math.min(1, tileFeats[0 * NUM_TILES + idx] + 0.25);
      if (isRedFive(t)) tileFeats[1 * NUM_TILES + idx] = 1;
    }
  }

  // Ch 2: dora indicators / 4; Ch 3: actual dora / 4
  for (const dm of st.doraMarkers) {
    const ind = tileToIndex(dm);
    if (ind >= 0) {
      tileFeats[2 * NUM_TILES + ind] = Math.min(1, tileFeats[2 * NUM_TILES + ind] + 0.25);
      const dora = doraNextIndex(ind, st.mode);
      if (dora >= 0) {
        tileFeats[3 * NUM_TILES + dora] = Math.min(1, tileFeats[3 * NUM_TILES + dora] + 0.25);
      }
    }
  }

  // Ch 4..7: discards per relative seat; Ch 8..11: open meld tiles per relative seat
  for (let rel = 0; rel < st.pnum; rel++) {
    const abs = (seat + rel) % st.pnum;
    for (const d of st.discards[abs]) {
      const idx = tileToIndex(d);
      if (idx >= 0) {
        tileFeats[(4 + rel) * NUM_TILES + idx] = Math.min(1, tileFeats[(4 + rel) * NUM_TILES + idx] + 0.25);
      }
    }
    for (const m of st.melds[abs]) {
      for (const t of m.tiles) {
        const idx = tileToIndex(t);
        if (idx >= 0) {
          tileFeats[(8 + rel) * NUM_TILES + idx] = Math.min(1, tileFeats[(8 + rel) * NUM_TILES + idx] + 0.25);
        }
      }
    }
  }

  // Ch 12: legal discard mask (fold red fives into base 34 tile indices)
  for (let t = 0; t < NUM_TILES; t++) {
    if (legalMask[t] > 0.5) tileFeats[12 * NUM_TILES + t] = 1;
  }
  if (legalMask[ACT_AKA_5M] > 0.5) tileFeats[12 * NUM_TILES + 4] = 1;
  if (legalMask[ACT_AKA_5P] > 0.5) tileFeats[12 * NUM_TILES + 13] = 1;
  if (legalMask[ACT_AKA_5S] > 0.5) tileFeats[12 * NUM_TILES + 22] = 1;

  // Ch 13: genbutsu (safe against all active riichi opponents)
  const riichiOpps: number[] = [];
  for (let s = 0; s < st.pnum; s++) {
    if (s !== seat && st.riichi[s]) riichiOpps.push(s);
  }
  if (riichiOpps.length > 0) {
    for (let t = 0; t < NUM_TILES; t++) {
      if (riichiOpps.every((opp) => st.riichiSafe[opp].has(t))) {
        tileFeats[13 * NUM_TILES + t] = 1;
      }
    }
  }

  // Ch 14: last drawn tile one-hot
  if (st.drawn[seat]) {
    const idx = tileToIndex(st.drawn[seat]!);
    if (idx >= 0) tileFeats[14 * NUM_TILES + idx] = 1;
  }

  // Ch 15: trigger tile one-hot (call reaction)
  if (triggerTile) {
    const idx = tileToIndex(triggerTile);
    if (idx >= 0) tileFeats[15 * NUM_TILES + idx] = 1;
  }

  // Global features [16]
  globalFeats[0] = windToFloat(st.bakaze);
  globalFeats[1] = Math.min(1, Math.max(0, (st.kyoku - 1) / Math.max(1, st.pnum)));
  globalFeats[2] = Math.min(1, Math.max(0, st.honba / 8));
  globalFeats[3] = Math.min(1, Math.max(0, st.kyotaku / 4));
  globalFeats[4] = ((seat - st.oya + st.pnum) % st.pnum) / 3;
  globalFeats[5] = Math.min(1, Math.max(0, st.remaining / 70));
  for (let rel = 0; rel < st.pnum; rel++) {
    const abs = (seat + rel) % st.pnum;
    const sc = st.scores[abs] ?? 25000;
    globalFeats[6 + rel] = Math.max(-2, Math.min(2, (sc - 25000) / 25000));
    globalFeats[10 + rel] = st.riichi[abs] ? 1 : 0;
  }
  globalFeats[14] = st.melds[seat].some((m) => m.type !== 'ankan' && m.type !== 'kita') ? 1 : 0;
  globalFeats[15] = st.mode === '3p' ? 1 : 0;

  return { tileFeats, globalFeats };
}

function buildDiscardLegalMask(st: RoundSimState, seat: number, actualIdx: number): Float32Array {
  const mask = new Float32Array(NUM_ACTIONS);
  const hand = st.hands[seat] || [];
  if (st.riichi[seat] && st.drawn[seat]) {
    const drawAct = discardTileToActionIndex(st.drawn[seat]!);
    if (drawAct >= 0 && drawAct < NUM_ACTIONS) mask[drawAct] = 1;
  } else {
    for (const t of hand) {
      const a = discardTileToActionIndex(t);
      if (a >= 0 && a < NUM_ACTIONS) mask[a] = 1;
    }
  }
  // Ensure actual move is always legal (covers reach / ankan / kakan / kita / hora / ryukyoku)
  if (actualIdx >= 0 && actualIdx < NUM_ACTIONS) {
    mask[actualIdx] = 1;
  }
  return mask;
}

function buildReactionLegalMask(
  st: RoundSimState,
  seat: number,
  discardedTile: string,
  fromSeat: number,
  actualIdx: number,
): Float32Array {
  const mask = new Float32Array(NUM_ACTIONS);
  mask[ACT_PASS] = 1;
  const tid = tileToIndex(discardedTile);
  if (tid >= 0 && !st.riichi[seat]) {
    const hand = st.hands[seat] || [];
    let sameCount = 0;
    for (const t of hand) {
      if (tileToIndex(t) === tid) sameCount++;
    }
    if (sameCount >= 2) mask[ACT_PON] = 1;
    if (sameCount >= 3) mask[ACT_KAN] = 1;
    // Chi only from kamicha in 4P on number tiles
    if (st.mode === '4p' && (fromSeat + 1) % 4 === seat && tid < 27) {
      const suit = Math.floor(tid / 9);
      const r = tid % 9;
      const has = (rank: number) =>
        rank >= 0 && rank <= 8 && hand.some((t) => tileToIndex(t) === suit * 9 + rank);
      if ((has(r - 2) && has(r - 1)) || (has(r - 1) && has(r + 1)) || (has(r + 1) && has(r + 2))) {
        mask[ACT_CHI] = 1;
      }
    }
  }
  if (actualIdx >= 0 && actualIdx < NUM_ACTIONS) {
    mask[actualIdx] = 1;
  }
  return mask;
}

function snapshotContext(st: RoundSimState, seat: number): DecisionContext {
  const riichiSeats: number[] = [];
  for (let s = 0; s < st.pnum; s++) {
    if (st.riichi[s]) riichiSeats.push(s);
  }
  return {
    hand: [...st.hands[seat]],
    drawn: st.drawn[seat],
    melds: st.melds.map((arr) => arr.map((m) => ({ ...m }))),
    dora: [...st.doraMarkers],
    scores: [...st.scores],
    riichi_seats: riichiSeats,
    remaining: st.remaining,
  };
}

/**
 * Replays an MJAI round and extracts `paipu-onnx-v1` decision snapshots for target seats.
 */
export function extractCustomOnnxRoundSnapshots(
  events: MjaiEvent[],
  targetSeats: number[],
  mode: GameMode,
  eastOnly: boolean,
): CustomDecisionSnapshot[] {
  const pnum = mode === '3p' ? 3 : 4;
  const seatSet = new Set(targetSeats);
  const st: RoundSimState = {
    pnum,
    mode,
    bakaze: 'E',
    kyoku: 1,
    honba: 0,
    kyotaku: 0,
    oya: 0,
    scores: Array.from({ length: pnum }, () => (mode === '3p' ? 35000 : 25000)),
    doraMarkers: [],
    hands: Array.from({ length: pnum }, () => []),
    drawn: Array.from({ length: pnum }, () => null),
    discards: Array.from({ length: pnum }, () => []),
    melds: Array.from({ length: pnum }, () => []),
    riichi: Array.from({ length: pnum }, () => false),
    riichiSafe: Array.from({ length: pnum }, () => new Set<number>()),
    remaining: mode === '3p' ? 55 : 70,
    turns: Array.from({ length: pnum }, () => 0),
  };

  const out: CustomDecisionSnapshot[] = [];
  let lastDiscardIdx = -1;
  let lastDiscardSeat = -1;
  let lastDiscardTile = '';

  const isAllLast = () => {
    if (eastOnly) return st.bakaze === 'E' && st.kyoku >= pnum;
    return (st.bakaze === 'S' && st.kyoku >= pnum) || st.bakaze === 'W';
  };

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const t = String(ev.type || '');

    if (t === 'start_kyoku') {
      st.bakaze = String(ev.bakaze || 'E');
      st.kyoku = Number(ev.kyoku || 1);
      st.honba = Number(ev.honba || 0);
      st.kyotaku = Number(ev.kyotaku || 0);
      st.oya = Number(ev.oya || 0) % pnum;
      if (Array.isArray(ev.scores)) {
        st.scores = ev.scores.slice(0, pnum).map((x) => Number(x) || 0);
      }
      st.doraMarkers = ev.dora_marker ? [normalizeTileName(ev.dora_marker)] : [];
      if (Array.isArray(ev.tehais)) {
        for (let s = 0; s < pnum; s++) {
          st.hands[s] = Array.isArray(ev.tehais[s])
            ? ev.tehais[s].map((x) => normalizeTileName(String(x)))
            : [];
        }
      }
      continue;
    }

    if (t === 'dora' && ev.dora_marker) {
      st.doraMarkers.push(normalizeTileName(ev.dora_marker));
      continue;
    }

    if (t === 'tsumo') {
      const actor = Number(ev.actor);
      if (actor >= 0 && actor < pnum && ev.pai) {
        const pai = normalizeTileName(ev.pai);
        st.hands[actor].push(pai);
        st.drawn[actor] = pai;
        st.remaining = Math.max(0, st.remaining - 1);
        st.turns[actor] += 1;
      }
      continue;
    }

    if (t === 'reach') {
      const actor = Number(ev.actor);
      if (actor >= 0 && actor < pnum && seatSet.has(actor)) {
        const mask = buildDiscardLegalMask(st, actor, ACT_REACH);
        const { tileFeats, globalFeats } = encodeStateTensors(st, actor, mask);
        out.push({
          stepIdx: i,
          turn: st.turns[actor],
          seat: actor,
          category: 'riichi',
          actualActionIdx: ACT_REACH,
          actualLabel: 'reach',
          facingRiichi: st.riichi.some((r, s) => r && s !== actor),
          isOya: actor === st.oya,
          isAllLast: isAllLast(),
          ledToDealIn: false,
          tileFeats,
          globalFeats,
          legalMask: mask,
          context: snapshotContext(st, actor),
        });
      }
      continue;
    }

    if (t === 'reach_accepted') {
      const actor = Number(ev.actor);
      if (actor >= 0 && actor < pnum) {
        st.riichi[actor] = true;
        st.kyotaku += 1;
        st.scores[actor] = (st.scores[actor] ?? 25000) - 1000;
        for (const d of st.discards[actor]) {
          const id = tileToIndex(d);
          if (id >= 0) st.riichiSafe[actor].add(id);
        }
      }
      continue;
    }

    if (t === 'dahai') {
      const actor = Number(ev.actor);
      const pai = normalizeTileName(ev.pai);
      if (actor >= 0 && actor < pnum && pai) {
        const actualIdx = discardTileToActionIndex(pai);
        const nextEv = events[i + 1];
        const ledToDealIn = nextEv?.type === 'hora' && Number(nextEv.target) === actor;

        if (seatSet.has(actor) && !st.riichi[actor]) {
          const mask = buildDiscardLegalMask(st, actor, actualIdx);
          const { tileFeats, globalFeats } = encodeStateTensors(st, actor, mask);
          out.push({
            stepIdx: i,
            turn: st.turns[actor],
            seat: actor,
            category: 'dahai',
            actualActionIdx: actualIdx,
            actualLabel: actionIndexToLabel(actualIdx),
            actualTsumogiri: Boolean(ev.tsumogiri),
            facingRiichi: st.riichi.some((r, s) => r && s !== actor),
            isOya: actor === st.oya,
            isAllLast: isAllLast(),
            ledToDealIn,
            tileFeats,
            globalFeats,
            legalMask: mask,
            context: snapshotContext(st, actor),
          });
        }

        removeOneTile(st.hands[actor], pai);
        st.drawn[actor] = null;
        st.discards[actor].push(pai);
        const tid = tileToIndex(pai);
        if (tid >= 0) {
          for (let s = 0; s < pnum; s++) {
            if (st.riichi[s]) st.riichiSafe[s].add(tid);
          }
        }
        lastDiscardIdx = i;
        lastDiscardSeat = actor;
        lastDiscardTile = pai;
      }
      continue;
    }

    if (t === 'chi' || t === 'pon' || t === 'daiminkan') {
      const actor = Number(ev.actor);
      const target = Number(ev.target ?? lastDiscardSeat);
      const pai = normalizeTileName(ev.pai || lastDiscardTile);
      const consumed = Array.isArray(ev.consumed) ? ev.consumed.map((x) => normalizeTileName(String(x))) : [];
      if (actor >= 0 && actor < pnum) {
        const actIdx = t === 'chi' ? ACT_CHI : t === 'pon' ? ACT_PON : ACT_KAN;
        if (seatSet.has(actor) && pai) {
          const mask = buildReactionLegalMask(st, actor, pai, target, actIdx);
          const { tileFeats, globalFeats } = encodeStateTensors(st, actor, mask, pai);
          out.push({
            stepIdx: i,
            turn: st.turns[actor],
            seat: actor,
            category: 'call',
            actualActionIdx: actIdx,
            actualLabel: actionIndexToLabel(actIdx),
            facingRiichi: st.riichi.some((r, s) => r && s !== actor),
            isOya: actor === st.oya,
            isAllLast: isAllLast(),
            ledToDealIn: false,
            triggerEventIdx: lastDiscardIdx >= 0 ? lastDiscardIdx : undefined,
            triggerPai: pai,
            triggerActor: target >= 0 ? target : undefined,
            tileFeats,
            globalFeats,
            legalMask: mask,
            context: snapshotContext(st, actor),
          });
        }
        for (const c of consumed) removeOneTile(st.hands[actor], c);
        st.melds[actor].push({ type: t, tiles: [pai, ...consumed], called: pai, consumed });
        st.drawn[actor] = null;
      }
      continue;
    }

    if (t === 'ankan' || t === 'kakan') {
      const actor = Number(ev.actor);
      const consumed = Array.isArray(ev.consumed) ? ev.consumed.map((x) => normalizeTileName(String(x))) : [];
      const pai = normalizeTileName(ev.pai);
      if (actor >= 0 && actor < pnum) {
        if (t === 'ankan') {
          for (const c of consumed) removeOneTile(st.hands[actor], c);
          st.melds[actor].push({ type: 'ankan', tiles: consumed });
        } else if (pai) {
          removeOneTile(st.hands[actor], pai);
          const m = st.melds[actor].find((x) => x.type === 'pon' && tileToIndex(x.tiles[0]) === tileToIndex(pai));
          if (m) {
            m.type = 'kakan';
            m.tiles.push(pai);
          }
        }
        st.drawn[actor] = null;
      }
      continue;
    }

    if (t === 'kita') {
      const actor = Number(ev.actor);
      if (actor >= 0 && actor < pnum) {
        removeOneTile(st.hands[actor], 'N');
        st.melds[actor].push({ type: 'kita', tiles: ['N'] });
        st.drawn[actor] = null;
      }
      continue;
    }
  }

  return out;
}

/**
 * Encodes a What-If prefix (or live AI decision point) into a single `paipu-onnx-v1` input snapshot.
 */
export function encodeCustomOnnxWhatIfPrefix(
  prefix: MjaiEvent[],
  seat: number,
  mode: GameMode,
): {
  tileFeats: Float32Array;
  globalFeats: Float32Array;
  legalMask: Float32Array;
  context: DecisionContext;
} {
  const pnum = mode === '3p' ? 3 : 4;
  const st: RoundSimState = {
    pnum,
    mode,
    bakaze: 'E',
    kyoku: 1,
    honba: 0,
    kyotaku: 0,
    oya: 0,
    scores: Array.from({ length: pnum }, () => (mode === '3p' ? 35000 : 25000)),
    doraMarkers: [],
    hands: Array.from({ length: pnum }, () => []),
    drawn: Array.from({ length: pnum }, () => null),
    discards: Array.from({ length: pnum }, () => []),
    melds: Array.from({ length: pnum }, () => []),
    riichi: Array.from({ length: pnum }, () => false),
    riichiSafe: Array.from({ length: pnum }, () => new Set<number>()),
    remaining: mode === '3p' ? 55 : 70,
    turns: Array.from({ length: pnum }, () => 0),
  };

  let triggerTile: string | undefined;
  let triggerSeat = -1;

  for (const ev of prefix) {
    const t = String(ev.type || '');
    if (t === 'start_kyoku') {
      st.bakaze = String(ev.bakaze || 'E');
      st.kyoku = Number(ev.kyoku || 1);
      st.honba = Number(ev.honba || 0);
      st.kyotaku = Number(ev.kyotaku || 0);
      st.oya = Number(ev.oya || 0) % pnum;
      if (Array.isArray(ev.scores)) st.scores = ev.scores.slice(0, pnum).map((x) => Number(x) || 0);
      st.doraMarkers = ev.dora_marker ? [normalizeTileName(ev.dora_marker)] : [];
      if (Array.isArray(ev.tehais)) {
        for (let s = 0; s < pnum; s++) {
          st.hands[s] = Array.isArray(ev.tehais[s]) ? ev.tehais[s].map((x) => normalizeTileName(String(x))) : [];
        }
      }
    } else if (t === 'dora' && ev.dora_marker) {
      st.doraMarkers.push(normalizeTileName(ev.dora_marker));
    } else if (t === 'tsumo' && ev.pai) {
      const a = Number(ev.actor);
      if (a >= 0 && a < pnum) {
        const pai = normalizeTileName(ev.pai);
        st.hands[a].push(pai);
        st.drawn[a] = pai;
        st.remaining = Math.max(0, st.remaining - 1);
        triggerTile = undefined;
      }
    } else if (t === 'dahai' && ev.pai) {
      const a = Number(ev.actor);
      const pai = normalizeTileName(ev.pai);
      if (a >= 0 && a < pnum) {
        removeOneTile(st.hands[a], pai);
        st.drawn[a] = null;
        st.discards[a].push(pai);
        const tid = tileToIndex(pai);
        if (tid >= 0) {
          for (let s = 0; s < pnum; s++) if (st.riichi[s]) st.riichiSafe[s].add(tid);
        }
        triggerTile = a !== seat ? pai : undefined;
        triggerSeat = a;
      }
    } else if (t === 'reach_accepted') {
      const a = Number(ev.actor);
      if (a >= 0 && a < pnum) {
        st.riichi[a] = true;
        st.kyotaku += 1;
        st.scores[a] = (st.scores[a] ?? 25000) - 1000;
        for (const d of st.discards[a]) {
          const id = tileToIndex(d);
          if (id >= 0) st.riichiSafe[a].add(id);
        }
      }
    } else if (t === 'chi' || t === 'pon' || t === 'daiminkan') {
      const a = Number(ev.actor);
      const consumed = Array.isArray(ev.consumed) ? ev.consumed.map((x) => normalizeTileName(String(x))) : [];
      const pai = normalizeTileName(ev.pai);
      if (a >= 0 && a < pnum) {
        for (const c of consumed) removeOneTile(st.hands[a], c);
        st.melds[a].push({ type: t, tiles: [pai, ...consumed], called: pai, consumed });
        st.drawn[a] = null;
        triggerTile = undefined;
      }
    } else if (t === 'ankan') {
      const a = Number(ev.actor);
      const consumed = Array.isArray(ev.consumed) ? ev.consumed.map((x) => normalizeTileName(String(x))) : [];
      if (a >= 0 && a < pnum) {
        for (const c of consumed) removeOneTile(st.hands[a], c);
        st.melds[a].push({ type: 'ankan', tiles: consumed });
        st.drawn[a] = null;
      }
    } else if (t === 'kakan' && ev.pai) {
      const a = Number(ev.actor);
      const pai = normalizeTileName(ev.pai);
      if (a >= 0 && a < pnum) {
        removeOneTile(st.hands[a], pai);
        const m = st.melds[a].find((x) => x.type === 'pon' && tileToIndex(x.tiles[0]) === tileToIndex(pai));
        if (m) {
          m.type = 'kakan';
          m.tiles.push(pai);
        }
        st.drawn[a] = null;
      }
    } else if (t === 'kita') {
      const a = Number(ev.actor);
      if (a >= 0 && a < pnum) {
        removeOneTile(st.hands[a], 'N');
        st.melds[a].push({ type: 'kita', tiles: ['N'] });
        st.drawn[a] = null;
      }
    }
  }

  const legalMask =
    triggerTile && triggerSeat !== seat && st.drawn[seat] === null
      ? buildReactionLegalMask(st, seat, triggerTile, triggerSeat, -1)
      : buildDiscardLegalMask(st, seat, -1);

  const { tileFeats, globalFeats } = encodeStateTensors(st, seat, legalMask, triggerTile);
  return {
    tileFeats,
    globalFeats,
    legalMask,
    context: snapshotContext(st, seat),
  };
}

/**
 * Converts raw `policy_logits` (with strict NaN/Inf sanitization) + `legal_mask`
 * into sorted `ReviewCandidate[]` entries.
 */
export function logitsToCandidates(
  rawLogits: Float32Array | number[],
  legalMask: Float32Array,
  temperature = 1.0,
  dealIn?: Float32Array | number[] | null,
): { candidates: ReviewCandidate[]; bestActionIdx: number } {
  const temp = Number.isFinite(temperature) && temperature > 0.05 && temperature <= 10 ? temperature : 1.0;
  const legalIndices: number[] = [];
  let maxLogit = -Infinity;

  for (let i = 0; i < NUM_ACTIONS; i++) {
    if (legalMask[i] > 0.5) {
      const raw = Number(rawLogits[i] ?? 0);
      const val = Number.isFinite(raw) ? Math.max(-50, Math.min(50, raw)) / temp : 0;
      legalIndices.push(i);
      if (val > maxLogit) maxLogit = val;
    }
  }

  if (legalIndices.length === 0) {
    return { candidates: [], bestActionIdx: ACT_PASS };
  }

  const exps: number[] = [];
  let sumExp = 0;
  const scaled: number[] = [];
  for (const idx of legalIndices) {
    const raw = Number(rawLogits[idx] ?? 0);
    const val = Number.isFinite(raw) ? Math.max(-50, Math.min(50, raw)) / temp : 0;
    scaled.push(val);
    const e = Math.exp(val - maxLogit);
    exps.push(e);
    sumExp += e;
  }

  const entries = legalIndices.map((actionIdx, j) => {
    const prob = sumExp > 0 ? exps[j] / sumExp : 1 / legalIndices.length;
    const logitGap = Math.max(0, maxLogit - scaled[j]);
    let tileDealIn: number | undefined;
    if (dealIn && dealIn.length >= NUM_TILES) {
      const tIdx =
        actionIdx < 34
          ? actionIdx
          : actionIdx === ACT_AKA_5M
            ? 4
            : actionIdx === ACT_AKA_5P
              ? 13
              : actionIdx === ACT_AKA_5S
                ? 22
                : -1;
      if (tIdx >= 0) {
        const dVal = Number(dealIn[tIdx]);
        if (Number.isFinite(dVal)) {
          tileDealIn = Math.max(0, Math.min(1, dVal));
        }
      }
    }
    return {
      actionIdx,
      candidate: {
        action: actionIndexToLabel(actionIdx),
        ev: 0,
        loss: 0,
        prob,
        logit_gap: logitGap,
        ...(tileDealIn !== undefined ? { deal_in: tileDealIn } : {}),
      } satisfies ReviewCandidate,
    };
  });

  entries.sort((a, b) => b.candidate.prob - a.candidate.prob);
  return {
    candidates: entries.map((e) => e.candidate),
    bestActionIdx: entries[0].actionIdx,
  };
}
