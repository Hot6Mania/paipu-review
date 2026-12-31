/**
 * Complete 4P & 3P Riichi Mahjong live game engine emitting standard MJAI events.
 * Powers real-time play against local AI models (Prism, Miai A/B/C/H, PxR) and
 * exports exact MJAI logs for 1-click post-match AI review.
 */

import type { GameMode, MjaiEvent, ReviewSeatMeta } from '../engines/types.ts';
import { parseMjaiJsonlText, type ParsedPaipu } from '../parsers/mjai.ts';

export type MatchLength = 'single' | 'east' | 'south';

export const KIND_TO_STR: readonly string[] = [
  '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m',
  '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p',
  '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s',
  'E', 'S', 'W', 'N', 'P', 'F', 'C',
];

const STR_TO_KIND = new Map<string, number>(KIND_TO_STR.map((s, i) => [s, i]));
const YAOCHU_KINDS = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
const YAOCHU_SET = new Set(YAOCHU_KINDS);
const GREEN_SET = new Set([19, 20, 21, 23, 25, 32]); // 2s 3s 4s 6s 8s F

export function tileKind(tile: string): number {
  if (tile === '5mr' || tile === '0m') return 4;
  if (tile === '5pr' || tile === '0p') return 13;
  if (tile === '5sr' || tile === '0s') return 22;
  return STR_TO_KIND.get(tile) ?? -1;
}

export function isRedTile(tile: string): boolean {
  return tile === '5mr' || tile === '5pr' || tile === '5sr' || tile === '0m' || tile === '0p' || tile === '0s';
}

export function kindToTileStr(kind: number, red = false): string {
  if (red && kind === 4) return '5mr';
  if (red && kind === 13) return '5pr';
  if (red && kind === 22) return '5sr';
  return KIND_TO_STR[kind] ?? '1m';
}

export function doraFromIndicator(indicator: string, mode: GameMode): number {
  const k = tileKind(indicator);
  if (k < 0) return 0;
  if (mode === '3p' && k === 0) return 8; // 1m indicator -> 9m dora in 3P
  if (k < 27) return Math.floor(k / 9) * 9 + ((k % 9) + 1) % 9;
  if (k < 31) return 27 + ((k - 27 + 1) % 4);
  return 31 + ((k - 31 + 1) % 3);
}

export function sortHandTiles(tiles: string[]): string[] {
  return [...tiles].sort((a, b) => {
    const ka = tileKind(a);
    const kb = tileKind(b);
    if (ka !== kb) return ka - kb;
    return Number(isRedTile(b)) - Number(isRedTile(a));
  });
}

function countsOf(tiles: string[]): Uint8Array {
  const c = new Uint8Array(34);
  for (const t of tiles) {
    const k = tileKind(t);
    if (k >= 0) c[k]++;
  }
  return c;
}

/** Convert a dora indicator tile (e.g. 'P' 백) into the actual dora tile (e.g. 'F' 발). */
export function indicatorToDoraTile(indicator: string, mode: GameMode = '4p'): string {
  const k = tileKind(indicator);
  if (k < 0) return indicator;
  if (k < 27) {
    const suit = Math.floor(k / 9);
    const num = k % 9;
    if (mode === '3p' && suit === 0 && num === 0) {
      return KIND_TO_STR[8]; // 1m indicator -> 9m dora in 3P
    }
    return KIND_TO_STR[suit * 9 + ((num + 1) % 9)];
  }
  if (k < 31) {
    return KIND_TO_STR[27 + ((k - 27 + 1) % 4)]; // E->S->W->N->E
  }
  return KIND_TO_STR[31 + ((k - 31 + 1) % 3)]; // P->F->C->P
}

// =========================================================================
// Shanten & Wait Calculation (Standard + Chiitoi + Kokushi)
// =========================================================================

export function calcStandardShanten(counts: Uint8Array, melds: number): number {
  const targetSets = Math.max(0, 4 - melds);
  const c = new Uint8Array(counts);
  let best = 8;

  // Fast recursive search over suits + honors
  let sets = 0;
  let taatsu = 0;
  let hasPair = false;

  const updateBest = () => {
    const usedTaatsu = Math.min(taatsu, targetSets - sets);
    const s = 2 * (targetSets - sets) - usedTaatsu - (hasPair ? 1 : 0);
    if (s < best) best = s;
  };

  // Pre-extract honor sets/pairs (honors cannot form sequences)
  let honorSets = 0;
  let honorPairs = 0;
  for (let k = 27; k < 34; k++) {
    if (c[k] >= 3) {
      honorSets++;
      if (c[k] === 4) {
        // 4th honor can't help without another copy
      }
    } else if (c[k] === 2) {
      honorPairs++;
    }
  }

  function dfs(idx: number) {
    while (idx < 27 && c[idx] === 0) idx++;
    if (idx >= 27) {
      // Combine with honors
      const prevSets = sets;
      const prevTaatsu = taatsu;
      const prevPair = hasPair;
      sets += honorSets;
      if (!hasPair && honorPairs > 0) {
        hasPair = true;
        taatsu += honorPairs - 1;
      } else {
        taatsu += honorPairs;
      }
      updateBest();
      sets = prevSets;
      taatsu = prevTaatsu;
      hasPair = prevPair;
      return;
    }

    // Lower bound prune
    const remMax = targetSets - sets;
    if (2 * remMax - Math.min(taatsu + 4, remMax) - 1 >= best && sets + honorSets < targetSets) {
      // keep searching
    }

    const suitEnd = Math.floor(idx / 9) * 9 + 9;
    // 1. Triplet
    if (c[idx] >= 3) {
      c[idx] -= 3;
      sets++;
      dfs(idx);
      sets--;
      c[idx] += 3;
    }
    // 2. Sequence
    if (idx + 2 < suitEnd && c[idx + 1] > 0 && c[idx + 2] > 0) {
      c[idx]--;
      c[idx + 1]--;
      c[idx + 2]--;
      sets++;
      dfs(idx);
      sets--;
      c[idx]++;
      c[idx + 1]++;
      c[idx + 2]++;
    }
    // 3. Pair (as head or taatsu)
    if (c[idx] >= 2) {
      c[idx] -= 2;
      if (!hasPair) {
        hasPair = true;
        dfs(idx);
        hasPair = false;
      }
      if (sets + taatsu < targetSets) {
        taatsu++;
        dfs(idx);
        taatsu--;
      }
      c[idx] += 2;
    }
    // 4. Ryanmen / Penchan taatsu
    if (idx + 1 < suitEnd && c[idx + 1] > 0 && sets + taatsu < targetSets) {
      c[idx]--;
      c[idx + 1]--;
      taatsu++;
      dfs(idx);
      taatsu--;
      c[idx]++;
      c[idx + 1]++;
    }
    // 5. Kanchan taatsu
    if (idx + 2 < suitEnd && c[idx + 2] > 0 && sets + taatsu < targetSets) {
      c[idx]--;
      c[idx + 2]--;
      taatsu++;
      dfs(idx);
      taatsu--;
      c[idx]++;
      c[idx + 2]++;
    }
    // 6. Skip tile
    const saved = c[idx];
    c[idx] = 0;
    dfs(idx + 1);
    c[idx] = saved;
  }

  dfs(0);
  return best;
}

export function calcChiitoiShanten(counts: Uint8Array): number {
  let pairs = 0;
  let kinds = 0;
  for (let k = 0; k < 34; k++) {
    if (counts[k] >= 1) kinds++;
    if (counts[k] >= 2) pairs++;
  }
  return 6 - pairs + Math.max(0, 7 - kinds);
}

export function calcKokushiShanten(counts: Uint8Array): number {
  let unique = 0;
  let hasPair = false;
  for (const k of YAOCHU_KINDS) {
    if (counts[k] >= 1) unique++;
    if (counts[k] >= 2) hasPair = true;
  }
  return 13 - unique - (hasPair ? 1 : 0);
}

export function calcShanten(counts: Uint8Array, melds: number): number {
  let best = calcStandardShanten(counts, melds);
  if (melds === 0) {
    best = Math.min(best, calcChiitoiShanten(counts), calcKokushiShanten(counts));
  }
  return best;
}

export function getTenpaiWaits(counts13: Uint8Array, melds: number, mode: GameMode): number[] {
  if (calcShanten(counts13, melds) !== 0) return [];
  const waits: number[] = [];
  for (let k = 0; k < 34; k++) {
    if (mode === '3p' && k >= 1 && k <= 7) continue;
    if (counts13[k] >= 4) continue;
    counts13[k]++;
    const sh = calcShanten(counts13, melds);
    counts13[k]--;
    if (sh === -1) waits.push(k);
  }
  return waits;
}

// =========================================================================
// Exact Yaku / Fu / Han / Score Evaluator
// =========================================================================

export interface LiveMeld {
  type: 'chi' | 'pon' | 'daiminkan' | 'ankan' | 'kakan';
  tiles: string[];
  called?: string;
  addedTile?: string;
  consumed?: string[];
  from?: number;
  open: boolean;
}

interface DecompSet {
  kind: 'seq' | 'trip' | 'quad';
  base: number;
  open: boolean;
}

interface HandDecomp {
  pair: number;
  sets: DecompSet[];
}

function decomposeStandard(counts14: Uint8Array, melds: LiveMeld[]): HandDecomp[] {
  const results: HandDecomp[] = [];
  const openSets: DecompSet[] = melds.map((m) => {
    const ks = m.tiles.map(tileKind).sort((a, b) => a - b);
    if (m.type === 'chi') return { kind: 'seq', base: ks[0], open: true };
    if (m.type === 'pon') return { kind: 'trip', base: ks[0], open: true };
    return { kind: 'quad', base: ks[0], open: m.type !== 'ankan' };
  });

  const c = new Uint8Array(counts14);
  const cur: DecompSet[] = [];

  function findSets(start: number, pair: number) {
    let idx = start;
    while (idx < 34 && c[idx] === 0) idx++;
    if (idx >= 34) {
      results.push({ pair, sets: [...openSets, ...cur] });
      return;
    }
    if (c[idx] >= 3) {
      c[idx] -= 3;
      cur.push({ kind: 'trip', base: idx, open: false });
      findSets(idx, pair);
      cur.pop();
      c[idx] += 3;
    }
    if (idx < 27 && idx % 9 <= 6 && c[idx + 1] > 0 && c[idx + 2] > 0) {
      c[idx]--;
      c[idx + 1]--;
      c[idx + 2]--;
      cur.push({ kind: 'seq', base: idx, open: false });
      findSets(idx, pair);
      cur.pop();
      c[idx]++;
      c[idx + 1]++;
      c[idx + 2]++;
    }
  }

  for (let p = 0; p < 34; p++) {
    if (c[p] >= 2) {
      c[p] -= 2;
      findSets(0, p);
      c[p] += 2;
    }
  }
  return results;
}

export interface WinEvalInput {
  hand13: string[];
  winTile: string;
  melds: LiveMeld[];
  mode: GameMode;
  seatWind: number; // 0=E..3=N
  roundWind: number; // 0=E..3=N
  isTsumo: boolean;
  isRiichi: boolean;
  isDoubleRiichi: boolean;
  isIppatsu: boolean;
  isHaitei: boolean;
  isHoutei: boolean;
  isRinshan: boolean;
  isChankan: boolean;
  isFirstTurnWin: boolean;
  doraIndicators: string[];
  uraIndicators: string[];
  kitaCount: number;
}

export interface WinEvalResult {
  valid: boolean;
  han: number;
  fu: number;
  yakuman: number;
  yaku: Array<{ name: string; han: number }>;
  doraCount: number;
  akaCount: number;
  uraCount: number;
  kitaCount: number;
  basePoints: number;
  label: string;
}

function roundUp100(x: number): number {
  return Math.ceil(x / 100) * 100;
}

function computeBasePoints(han: number, fu: number, yakuman: number): { base: number; label: string } {
  if (yakuman > 0) {
    return { base: 8000 * yakuman, label: yakuman >= 2 ? `${yakuman}배 역만` : '역만' };
  }
  if (han >= 13) return { base: 8000, label: '헤아림 역만' };
  if (han >= 11) return { base: 6000, label: '삼배만' };
  if (han >= 8) return { base: 4000, label: '배만' };
  if (han >= 6) return { base: 3000, label: '하네만' };
  if (han >= 5) return { base: 2000, label: '만관' };
  const raw = fu * Math.pow(2, han + 2);
  if (raw >= 2000) return { base: 2000, label: '만관' };
  return { base: raw, label: `${han}판 ${fu}부` };
}

export function evaluateWin(inp: WinEvalInput): WinEvalResult {
  const empty: WinEvalResult = {
    valid: false,
    han: 0,
    fu: 0,
    yakuman: 0,
    yaku: [],
    doraCount: 0,
    akaCount: 0,
    uraCount: 0,
    kitaCount: inp.kitaCount,
    basePoints: 0,
    label: '',
  };

  const allConc = [...inp.hand13, inp.winTile];
  const concCounts = countsOf(allConc);
  const winK = tileKind(inp.winTile);
  if (winK < 0) return empty;
  const isMenzen = inp.melds.every((m) => !m.open);

  // Full tile counts including melds (for dora / flush / yakuman checks)
  const fullTiles = [...allConc];
  for (const m of inp.melds) fullTiles.push(...m.tiles);
  const fullCounts = countsOf(fullTiles);

  // Dora / Aka / Ura count
  let doraCount = 0;
  for (const ind of inp.doraIndicators) {
    const dk = doraFromIndicator(ind, inp.mode);
    doraCount += fullCounts[dk];
    if (inp.mode === '3p' && dk === 30) doraCount += inp.kitaCount; // N dora applies to kita too
  }
  let uraCount = 0;
  if (inp.isRiichi) {
    for (const ind of inp.uraIndicators) {
      const dk = doraFromIndicator(ind, inp.mode);
      uraCount += fullCounts[dk];
      if (inp.mode === '3p' && dk === 30) uraCount += inp.kitaCount;
    }
  }
  const akaCount = fullTiles.filter(isRedTile).length;
  const totalDora = doraCount + uraCount + akaCount + inp.kitaCount;

  // 1. Check Kokushi Musou
  if (inp.melds.length === 0 && calcKokushiShanten(concCounts) === -1) {
    const yaku = [{ name: '국사무쌍', han: 13 }];
    let ym = 1;
    if (inp.isFirstTurnWin) {
      yaku.push({ name: inp.seatWind === 0 ? '천화' : '지화', han: 13 });
      ym++;
    }
    const { base, label } = computeBasePoints(13 * ym, 0, ym);
    return { valid: true, han: 13 * ym, fu: 0, yakuman: ym, yaku, doraCount, akaCount, uraCount, kitaCount: inp.kitaCount, basePoints: base, label };
  }

  // Evaluate candidate decompositions (standard + chiitoi) and pick highest score
  let bestRes = empty;

  const tryCandidate = (yaku: Array<{ name: string; han: number }>, fu: number, yakuman: number) => {
    if (yakuman === 0 && yaku.length === 0) return;
    if (yakuman > 0) {
      const ymYaku = yaku.filter((y) => y.han >= 13);
      const { base, label } = computeBasePoints(13 * yakuman, 0, yakuman);
      if (!bestRes.valid || base > bestRes.basePoints) {
        bestRes = {
          valid: true,
          han: 13 * yakuman,
          fu: 0,
          yakuman,
          yaku: ymYaku,
          doraCount: 0,
          akaCount: 0,
          uraCount: 0,
          kitaCount: 0,
          basePoints: base,
          label,
        };
      }
      return;
    }
    const list = [...yaku];
    if (doraCount > 0) list.push({ name: '도라', han: doraCount });
    if (akaCount > 0) list.push({ name: '적도라', han: akaCount });
    if (uraCount > 0) list.push({ name: '뒷도라', han: uraCount });
    if (inp.kitaCount > 0) list.push({ name: '북빼기', han: inp.kitaCount });
    const han = yaku.reduce((s, y) => s + y.han, 0) + totalDora;
    const { base, label } = computeBasePoints(han, fu, 0);
    if (!bestRes.valid || base > bestRes.basePoints || (base === bestRes.basePoints && han > bestRes.han)) {
      bestRes = {
        valid: true,
        han,
        fu,
        yakuman: 0,
        yaku: list,
        doraCount,
        akaCount,
        uraCount,
        kitaCount: inp.kitaCount,
        basePoints: base,
        label,
      };
    }
  };

  // Shared situational / tile-set yaku
  const addSituational = (yaku: Array<{ name: string; han: number }>): number => {
    let ym = 0;
    if (inp.isFirstTurnWin) {
      yaku.push({ name: inp.seatWind === 0 ? '천화' : '지화', han: 13 });
      ym++;
    }
    if (inp.isDoubleRiichi) yaku.push({ name: '더블 리치', han: 2 });
    else if (inp.isRiichi) yaku.push({ name: '리치', han: 1 });
    if (inp.isIppatsu) yaku.push({ name: '일발', han: 1 });
    if (isMenzen && inp.isTsumo) yaku.push({ name: '멘젠 쯔모', han: 1 });
    if (inp.isHaitei) yaku.push({ name: '해저로월', han: 1 });
    if (inp.isHoutei) yaku.push({ name: '하저로어', han: 1 });
    if (inp.isRinshan) yaku.push({ name: '영상개화', han: 1 });
    if (inp.isChankan) yaku.push({ name: '창깡', han: 1 });
    return ym;
  };

  const hasSuit = [false, false, false];
  let hasHonor = false;
  let allYaochu = true;
  let allSimples = true;
  let allTerminals = true;
  let allGreen = true;
  for (let k = 0; k < 34; k++) {
    if (fullCounts[k] === 0) continue;
    if (k < 27) {
      hasSuit[Math.floor(k / 9)] = true;
      if (k % 9 === 0 || k % 9 === 8) allSimples = false;
      else {
        allYaochu = false;
        allTerminals = false;
      }
    } else {
      hasHonor = true;
      allSimples = false;
      allTerminals = false;
    }
    if (!GREEN_SET.has(k)) allGreen = false;
  }
  const suitCount = Number(hasSuit[0]) + Number(hasSuit[1]) + Number(hasSuit[2]);
  const allHonors = suitCount === 0 && hasHonor;

  // 2. Check Chiitoitsu (7 distinct pairs)
  if (inp.melds.length === 0) {
    let pairs = 0;
    for (let k = 0; k < 34; k++) {
      if (concCounts[k] === 2) pairs++;
    }
    if (pairs === 7) {
      const yaku: Array<{ name: string; han: number }> = [{ name: '치또이츠', han: 2 }];
      let ym = addSituational(yaku);
      if (allHonors) {
        yaku.push({ name: '자일색', han: 13 });
        ym++;
      }
      if (allSimples) yaku.push({ name: '탕야오', han: 1 });
      if (allYaochu && hasHonor && suitCount > 0) yaku.push({ name: '혼노두', han: 2 });
      if (suitCount === 1 && hasHonor) yaku.push({ name: '혼일색', han: 3 });
      if (suitCount === 1 && !hasHonor) yaku.push({ name: '청일색', han: 6 });
      tryCandidate(yaku, 25, ym);
    }
  }

  // 3. Check all standard decompositions
  const decomps = decomposeStandard(concCounts, inp.melds);
  const seatWindK = 27 + inp.seatWind;
  const roundWindK = 27 + inp.roundWind;

  for (const dec of decomps) {
    // Evaluate each possible winning-group interpretation (for fu & pinfu & sanankou)
    const winInterpretations: Array<{ type: 'pair' | 'set'; idx: number }> = [];
    if (dec.pair === winK) winInterpretations.push({ type: 'pair', idx: -1 });
    for (let i = 0; i < dec.sets.length; i++) {
      const s = dec.sets[i];
      if (s.open) continue;
      if (s.kind === 'trip' && s.base === winK) winInterpretations.push({ type: 'set', idx: i });
      if (s.kind === 'seq' && winK >= s.base && winK <= s.base + 2) {
        winInterpretations.push({ type: 'set', idx: i });
      }
    }
    if (!winInterpretations.length) winInterpretations.push({ type: 'pair', idx: -1 });

    for (const interp of winInterpretations) {
      const yaku: Array<{ name: string; han: number }> = [];
      let ym = addSituational(yaku);

      const seqs = dec.sets.filter((s) => s.kind === 'seq');
      const trips = dec.sets.filter((s) => s.kind === 'trip' || s.kind === 'quad');
      const quads = dec.sets.filter((s) => s.kind === 'quad');

      // Closed triplets (on ron completing a triplet, that triplet counts as open!)
      let closedTrips = 0;
      for (let i = 0; i < dec.sets.length; i++) {
        const s = dec.sets[i];
        if (s.kind !== 'trip' && s.kind !== 'quad') continue;
        if (s.open) continue;
        if (!inp.isTsumo && interp.type === 'set' && interp.idx === i) continue;
        closedTrips++;
      }

      // Yakuman checks
      if (closedTrips === 4) {
        yaku.push({ name: '스안커', han: 13 });
        ym++;
      }
      const dragonTrips = trips.filter((s) => s.base >= 31).length;
      if (dragonTrips === 3) {
        yaku.push({ name: '대삼원', han: 13 });
        ym++;
      }
      const windTrips = trips.filter((s) => s.base >= 27 && s.base <= 30).length;
      if (windTrips === 4) {
        yaku.push({ name: '대사희', han: 13 });
        ym++;
      } else if (windTrips === 3 && dec.pair >= 27 && dec.pair <= 30) {
        yaku.push({ name: '소사희', han: 13 });
        ym++;
      }
      if (allHonors) {
        yaku.push({ name: '자일색', han: 13 });
        ym++;
      }
      if (allTerminals) {
        yaku.push({ name: '청노두', han: 13 });
        ym++;
      }
      if (allGreen) {
        yaku.push({ name: '녹일색', han: 13 });
        ym++;
      }
      if (quads.length === 4) {
        yaku.push({ name: '스깡쯔', han: 13 });
        ym++;
      }
      if (isMenzen && suitCount === 1 && !hasHonor) {
        const sb = hasSuit[0] ? 0 : hasSuit[1] ? 9 : 18;
        const need = [3, 1, 1, 1, 1, 1, 1, 1, 3];
        if (need.every((n, i) => concCounts[sb + i] >= n)) {
          yaku.push({ name: '구련보등', han: 13 });
          ym++;
        }
      }

      // Standard Yaku
      const pairIsYakuhai = dec.pair >= 31 || dec.pair === seatWindK || dec.pair === roundWindK;
      const isRyanmenWait =
        interp.type === 'set' &&
        dec.sets[interp.idx].kind === 'seq' &&
        ((winK === dec.sets[interp.idx].base && dec.sets[interp.idx].base % 9 !== 6) ||
          (winK === dec.sets[interp.idx].base + 2 && dec.sets[interp.idx].base % 9 !== 0));

      const isPinfu = isMenzen && seqs.length === 4 && !pairIsYakuhai && isRyanmenWait;
      if (isPinfu) yaku.push({ name: '핑후', han: 1 });
      if (allSimples) yaku.push({ name: '탕야오', han: 1 });

      // Yakuhai
      for (const s of trips) {
        if (s.base === 31) yaku.push({ name: '백', han: 1 });
        if (s.base === 32) yaku.push({ name: '발', han: 1 });
        if (s.base === 33) yaku.push({ name: '중', han: 1 });
        if (s.base === seatWindK) yaku.push({ name: '자풍패', han: 1 });
        if (s.base === roundWindK) yaku.push({ name: '장풍패', han: 1 });
      }

      // Iipeikou / Ryanpeikou
      if (isMenzen && seqs.length >= 2) {
        const seqCounts = new Map<number, number>();
        for (const s of seqs) seqCounts.set(s.base, (seqCounts.get(s.base) ?? 0) + 1);
        let pairsOfSeq = 0;
        for (const cnt of seqCounts.values()) pairsOfSeq += Math.floor(cnt / 2);
        if (pairsOfSeq === 2) yaku.push({ name: '량페코', han: 3 });
        else if (pairsOfSeq === 1) yaku.push({ name: '이페코', han: 1 });
      }

      // Sanshoku Doujun
      if (seqs.length >= 3) {
        const seqSet = new Set(seqs.map((s) => s.base));
        for (let n = 0; n <= 6; n++) {
          if (seqSet.has(n) && seqSet.has(9 + n) && seqSet.has(18 + n)) {
            yaku.push({ name: '삼색동순', han: isMenzen ? 2 : 1 });
            break;
          }
        }
      }

      // Ittsuu
      if (seqs.length >= 3) {
        const seqSet = new Set(seqs.map((s) => s.base));
        for (let s = 0; s < 3; s++) {
          if (seqSet.has(s * 9) && seqSet.has(s * 9 + 3) && seqSet.has(s * 9 + 6)) {
            yaku.push({ name: '일기통관', han: isMenzen ? 2 : 1 });
            break;
          }
        }
      }

      // Toitoi, Sanankou, Sanshoku Doukou, Sankantsu
      if (trips.length === 4) yaku.push({ name: '또이또이', han: 2 });
      if (closedTrips === 3) yaku.push({ name: '산안커', han: 2 });
      if (trips.length >= 3) {
        const tSet = new Set(trips.map((s) => s.base));
        for (let n = 0; n < 9; n++) {
          if (tSet.has(n) && tSet.has(9 + n) && tSet.has(18 + n)) {
            yaku.push({ name: '삼색동각', han: 2 });
            break;
          }
        }
      }
      if (quads.length === 3) yaku.push({ name: '산깡쯔', han: 2 });
      if (dragonTrips === 2 && dec.pair >= 31) yaku.push({ name: '소삼원', han: 2 });

      // Chanta / Junchan / Honroutou
      const setHasYaochu = (s: DecompSet) =>
        s.kind === 'seq' ? s.base % 9 === 0 || s.base % 9 === 6 : YAOCHU_SET.has(s.base);
      const setHasTermOnly = (s: DecompSet) =>
        s.kind === 'seq' ? s.base % 9 === 0 || s.base % 9 === 6 : s.base < 27 && YAOCHU_SET.has(s.base);

      if (allYaochu && hasHonor && suitCount > 0) {
        yaku.push({ name: '혼노두', han: 2 });
      } else if (dec.sets.every(setHasTermOnly) && dec.pair < 27 && YAOCHU_SET.has(dec.pair) && seqs.length > 0) {
        yaku.push({ name: '준찬타', han: isMenzen ? 3 : 2 });
      } else if (dec.sets.every(setHasYaochu) && YAOCHU_SET.has(dec.pair) && seqs.length > 0 && hasHonor) {
        yaku.push({ name: '찬타', han: isMenzen ? 2 : 1 });
      }

      // Honitsu / Chinitsu
      if (suitCount === 1 && hasHonor) yaku.push({ name: '혼일색', han: isMenzen ? 3 : 2 });
      if (suitCount === 1 && !hasHonor) yaku.push({ name: '청일색', han: isMenzen ? 6 : 5 });

      // Fu calculation
      let fu = 20;
      if (isPinfu && inp.isTsumo) {
        fu = 20;
      } else if (isPinfu && !inp.isTsumo) {
        fu = 30;
      } else {
        if (isMenzen && !inp.isTsumo) fu += 10;
        if (inp.isTsumo && !isPinfu) fu += 2;
        if (dec.pair >= 31) fu += 2;
        if (dec.pair === seatWindK) fu += 2;
        if (dec.pair === roundWindK) fu += 2;
        if (interp.type === 'pair') {
          fu += 2; // tanki
        } else if (dec.sets[interp.idx].kind === 'seq' && !isRyanmenWait) {
          fu += 2; // kanchan or penchan
        }
        for (let i = 0; i < dec.sets.length; i++) {
          const s = dec.sets[i];
          if (s.kind === 'seq') continue;
          const isYao = YAOCHU_SET.has(s.base);
          const isOpenSet = s.open || (!inp.isTsumo && interp.type === 'set' && interp.idx === i);
          if (s.kind === 'trip') fu += (isYao ? 4 : 2) * (isOpenSet ? 1 : 2);
          else fu += (isYao ? 16 : 8) * (isOpenSet ? 1 : 2);
        }
        if (!isMenzen && fu === 20) fu = 30;
        fu = Math.ceil(fu / 10) * 10;
      }

      tryCandidate(yaku, fu, ym);
    }
  }

  return bestRes;
}

// =========================================================================
// Live Match Engine
// =========================================================================

export type LiveActionKind =
  | 'discard'
  | 'riichi'
  | 'tsumo'
  | 'ron'
  | 'chi'
  | 'pon'
  | 'daiminkan'
  | 'ankan'
  | 'kakan'
  | 'kita'
  | 'kyushu'
  | 'pass';

export interface LiveLegalAction {
  kind: LiveActionKind;
  /** Canonical action string matching Prism / Miai / PxR (`'5mr'`, `'riichi:1p'`, `'chi:4m6m'`, `'pon:5pr5p'`, `'skip'`, etc.) */
  actionStr: string;
  tile?: string;
  consumed?: string[];
  tsumogiri?: boolean;
}

export interface RiverTile {
  tile: string;
  tsumogiri: boolean;
  riichi: boolean;
  called: boolean;
}

export interface TenpaiRevealEntry {
  seat: number;
  hand: string[];
  melds: LiveMeld[];
  waits: number[];
  delta: number;
}

export interface RoundSettlement {
  kind: 'hora' | 'ryukyoku';
  reason?: string;
  winners?: Array<{
    seat: number;
    target: number;
    isTsumo: boolean;
    isOya?: boolean;
    winTile: string;
    hand13: string[];
    melds: LiveMeld[];
    eval: WinEvalResult;
    baseHandPoints: number;
    tsumoSplit?: { oyaPay?: number; koPay: number; isOyaAll?: boolean };
    honbaCount: number;
    honbaPoints: number;
    kyotakuCount: number;
    kyotakuPoints: number;
    pointsWon: number;
  }>;
  tenpaiSeats?: number[];
  tenpaiReveals?: TenpaiRevealEntry[];
  deltas: number[];
  uraIndicators: string[];
  oyaRenchan: boolean;
  gameOver: boolean;
}

export interface LiveSeatConfig {
  seat: number;
  name: string;
  isHuman: boolean;
  modelLabel?: string;
  modelVersion?: string;
}

export class RiichiLiveGame {
  readonly mode: GameMode;
  readonly players: 3 | 4;
  readonly matchLength: MatchLength;
  readonly allowWestExtension: boolean;
  readonly seatConfigs: LiveSeatConfig[];

  roundNo = 0; // 0..3 East, 4..7 South, 8..11 West
  honba = 0;
  kyotaku = 0;
  oya = 0;
  scores: number[] = [];

  // Active kyoku state
  wall: string[] = [];
  deadWall: string[] = [];
  dora1DeadIdx = 8;
  doraIndicators: string[] = [];
  uraIndicators: string[] = [];
  hands: string[][] = [];
  drawnTile: Array<string | null> = [];
  rivers: RiverTile[][] = [];
  melds: LiveMeld[][] = [];
  kitaCount: number[] = [];
  riichi: boolean[] = [];
  doubleRiichi: boolean[] = [];
  ippatsu: boolean[] = [];
  firstTurnOk: boolean[] = [];
  furitenTemp: boolean[] = [];
  furitenRiichi: boolean[] = [];
  kuikaeForbidden: number[][] = [];
  rinshan = false;
  totalKans = 0;
  kanOwners = new Set<number>();
  riichiJustDeclared: number | null = null;

  phase: 'own_turn' | 'reaction' | 'round_end' | 'match_end' = 'own_turn';
  currentActor = 0;
  afterCall = false;
  pendingReactionSeats: number[] = [];
  reactionTrigger: { actor: number; tile: string; kind: 'dahai' | 'kakan' | 'kita' } | null = null;
  reactionChoices = new Map<number, LiveLegalAction>();
  lastSettlement: RoundSettlement | null = null;

  roundEvents: MjaiEvent[] = [];
  completedRoundsEvents: MjaiEvent[][] = [];
  /**
   * When round 0 started from an edited/synthesized prefix via `fromReplayPrefix`,
   * records the prefix length so post-match AI review only scores decisions from the
   * Play-On branch point onward (never grading synthetic pre-edit turns).
   */
  initialRoundReviewStartStep = 0;

  constructor(opts: {
    mode: GameMode;
    matchLength: MatchLength;
    allowWestExtension?: boolean;
    seatConfigs: LiveSeatConfig[];
    skipInitialRound?: boolean;
  }) {
    this.mode = opts.mode;
    this.players = opts.mode === '3p' ? 3 : 4;
    this.matchLength = opts.matchLength;
    this.allowWestExtension = opts.allowWestExtension ?? true;
    this.seatConfigs = opts.seatConfigs;
    const startScore = this.mode === '3p' ? 35000 : 25000;
    this.scores = Array.from({ length: this.players }, () => startScore);
    if (!opts.skipInitialRound) {
      this.startRound();
    }
  }

  get bakaze(): string {
    const idx = Math.floor(this.roundNo / this.players);
    return ['E', 'S', 'W', 'N'][Math.min(3, idx)] ?? 'E';
  }

  get kyokuNum(): number {
    return (this.roundNo % this.players) + 1;
  }

  get remainingWall(): number {
    return this.wall.length;
  }

  /** Set of tile kinds (0..33) that are currently dora based on open dora indicators. */
  getDoraKinds(): Set<number> {
    const out = new Set<number>();
    for (const ind of this.doraIndicators) {
      const doraTile = indicatorToDoraTile(ind, this.mode);
      const dk = tileKind(doraTile);
      if (dk >= 0) out.add(dk);
    }
    return out;
  }

  /** Remaining unseen copies of tile kind (0..33) from viewerSeat's perspective. */
  getRemainingTileCount(kind: number, viewerSeat: number): number {
    if (kind < 0 || kind >= 34) return 0;
    let seen = 0;
    for (const t of this.hands[viewerSeat] || []) {
      if (tileKind(t) === kind) seen++;
    }
    for (const rv of this.rivers) {
      for (const r of rv) {
        if (!r.called && tileKind(r.tile) === kind) seen++;
      }
    }
    for (const ms of this.melds) {
      for (const m of ms) {
        for (const t of m.tiles) {
          if (tileKind(t) === kind) seen++;
        }
      }
    }
    for (const d of this.doraIndicators) {
      if (tileKind(d) === kind) seen++;
    }
    if (kind === 30) {
      for (const kc of this.kitaCount) seen += kc;
    }
    return Math.max(0, 4 - seen);
  }

  /**
   * Tile kinds that are 100% genbutsu (safe) against ALL opponents currently in riichi.
   * Returns empty set if no opponent has declared riichi.
   */
  getRiichiGenbutsuKinds(viewerSeat: number): Set<number> {
    const riichiOpps: number[] = [];
    for (let s = 0; s < this.players; s++) {
      if (s !== viewerSeat && this.riichi[s]) riichiOpps.push(s);
    }
    if (riichiOpps.length === 0) return new Set();

    // For each riichi opponent, collect every tile kind discarded by them OR discarded by anyone after their reach event
    let intersection: Set<number> | null = null;
    for (const opp of riichiOpps) {
      const safe = new Set<number>();
      for (const r of this.rivers[opp] || []) {
        const k = tileKind(r.tile);
        if (k >= 0) safe.add(k);
      }
      let afterReach = false;
      for (const ev of this.roundEvents) {
        if (ev.type === 'reach' && Number(ev.actor) === opp) {
          afterReach = true;
          continue;
        }
        if (afterReach && (ev.type === 'dahai' || ev.type === 'kakan') && typeof ev.pai === 'string') {
          const k = tileKind(ev.pai);
          if (k >= 0) safe.add(k);
        }
      }
      if (intersection === null) {
        intersection = safe;
      } else {
        for (const k of Array.from(intersection)) {
          if (!safe.has(k)) intersection.delete(k);
        }
      }
    }
    return intersection ?? new Set();
  }

  seatWind(seat: number): number {
    return (seat + this.players - this.oya) % this.players;
  }

  private buildShuffledWall(): string[] {
    const deck: string[] = [];
    if (this.mode === '4p') {
      for (let k = 0; k < 34; k++) {
        for (let copy = 0; copy < 4; copy++) {
          const isRed = copy === 0 && (k === 4 || k === 13 || k === 22);
          deck.push(kindToTileStr(k, isRed));
        }
      }
    } else {
      for (let k = 0; k < 34; k++) {
        if (k >= 1 && k <= 7) continue; // omit 2m-8m in 3P
        for (let copy = 0; copy < 4; copy++) {
          const isRed = copy === 0 && (k === 13 || k === 22);
          deck.push(kindToTileStr(k, isRed));
        }
      }
    }
    // Crypto-grade Fisher-Yates shuffle
    const rng = new Uint32Array(deck.length);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(rng);
    } else {
      for (let i = 0; i < rng.length; i++) rng[i] = Math.floor(Math.random() * 0xffffffff);
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = rng[i] % (i + 1);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }

  startRound(): void {
    const full = this.buildShuffledWall();
    // Dead wall (always 14 tiles, physical left-to-right order):
    // - 4P: [D5,U5, D4,U4, D3,U3, D2,U2, D1,U1, R4,R3,R2,R1] -> dora1DeadIdx = 8, 4 rinshan on right
    // - 3P: [D3,U3, D2,U2, D1,U1, R8,R7,R6,R5,R4,R3,R2,R1] -> dora1DeadIdx = 4, 8 rinshan on right
    this.deadWall = full.splice(0, 14);
    this.dora1DeadIdx = this.players === 3 ? 4 : 8;
    this.doraIndicators = [this.deadWall[this.dora1DeadIdx]];
    this.uraIndicators = [this.deadWall[this.dora1DeadIdx + 1]];

    this.hands = Array.from({ length: this.players }, () => []);
    for (let s = 0; s < this.players; s++) {
      this.hands[s] = sortHandTiles(full.splice(0, 13));
    }
    this.wall = full;
    this.drawnTile = Array.from({ length: this.players }, () => null);
    this.rivers = Array.from({ length: this.players }, () => []);
    this.melds = Array.from({ length: this.players }, () => []);
    this.kitaCount = Array.from({ length: this.players }, () => 0);
    this.riichi = Array.from({ length: this.players }, () => false);
    this.doubleRiichi = Array.from({ length: this.players }, () => false);
    this.ippatsu = Array.from({ length: this.players }, () => false);
    this.firstTurnOk = Array.from({ length: this.players }, () => true);
    this.furitenTemp = Array.from({ length: this.players }, () => false);
    this.furitenRiichi = Array.from({ length: this.players }, () => false);
    this.kuikaeForbidden = Array.from({ length: this.players }, () => []);
    this.rinshan = false;
    this.totalKans = 0;
    this.kanOwners = new Set();
    this.riichiJustDeclared = null;
    this.pendingReactionSeats = [];
    this.reactionTrigger = null;
    this.reactionChoices.clear();
    this.lastSettlement = null;

    this.roundEvents = [
      {
        type: 'start_kyoku',
        bakaze: this.bakaze,
        dora_marker: this.doraIndicators[0],
        kyoku: this.kyokuNum,
        honba: this.honba,
        kyotaku: this.kyotaku,
        oya: this.oya,
        scores: [...this.scores],
        tehais: this.hands.map((h) => [...h]),
        wall_live: [...this.wall].reverse(),
        wall_dead: [...this.deadWall],
      },
    ];

    this.dealDraw(this.oya, false);
  }

  private dealDraw(seat: number, isRinshan: boolean): void {
    if (this.wall.length === 0) {
      this.finishExhaustiveDraw();
      return;
    }
    let tile: string;
    if (isRinshan) {
      // Maintain exact 14-tile dead wall replenishment per Riichi / Mahjong Soul rules:
      // draw 1 rinshan tile from the VERY LAST tile (deadWall.pop()) and replenish 1 tile
      // from live-wall tail (wall.shift()) onto the LEFT end of deadWall (deadWall.unshift()).
      const tailReplenish = this.wall.shift();
      if (this.deadWall.length > 0) {
        tile = this.deadWall.pop()!;
        if (tailReplenish) {
          this.deadWall.unshift(tailReplenish);
          this.dora1DeadIdx += 1;
        }
      } else {
        tile = tailReplenish ?? this.wall.pop()!;
      }
    } else {
      tile = this.wall.pop()!;
    }
    this.hands[seat].push(tile);
    this.drawnTile[seat] = tile;
    this.currentActor = seat;
    this.afterCall = false;
    this.rinshan = isRinshan;
    this.kuikaeForbidden[seat] = [];
    if (!this.riichi[seat]) this.furitenTemp[seat] = false;
    this.phase = 'own_turn';

    this.roundEvents.push({
      type: 'tsumo',
      actor: seat,
      pai: tile,
    });
  }

  private flipNextDora(): void {
    const idx = this.doraIndicators.length;
    if (idx >= 5) return;
    const doraPos = this.dora1DeadIdx - idx * 2;
    const uraPos = doraPos + 1;
    const ind = doraPos >= 0 ? (this.deadWall[doraPos] ?? this.deadWall[0]) : (this.wall[0] ?? this.deadWall[0]);
    const ura = uraPos >= 0 ? (this.deadWall[uraPos] ?? this.deadWall[1]) : (this.deadWall[0] ?? this.deadWall[1]);
    this.doraIndicators.push(ind);
    this.uraIndicators.push(ura);
    this.roundEvents.push({ type: 'dora', dora_marker: ind });
  }

  /** Mahjong Soul riichi eligibility: closed hand, not after call, score >= 1000, and at least 1 more tsumo left (`wall.length >= players`). */
  canDeclareRiichi(seat: number): boolean {
    if (this.afterCall || this.riichi[seat]) return false;
    if (!this.melds[seat].every((m) => !m.open)) return false;
    if (this.scores[seat] < 1000) return false;
    if (this.wall.length < this.players) return false;
    return true;
  }

  private isFuriten(seat: number): boolean {
    if (this.furitenTemp[seat] || this.furitenRiichi[seat]) return true;
    const c = countsOf(this.hands[seat]);
    const waits = getTenpaiWaits(c, this.melds[seat].length, this.mode);
    if (!waits.length) return false;
    const waitSet = new Set(waits);
    return this.rivers[seat].some((r) => waitSet.has(tileKind(r.tile)));
  }

  private canWinOn(seat: number, tile: string, isTsumo: boolean, isChankan: boolean): WinEvalResult {
    const hand13 = [...this.hands[seat]];
    if (isTsumo) {
      const idx = hand13.lastIndexOf(tile);
      if (idx >= 0) hand13.splice(idx, 1);
    }
    return evaluateWin({
      hand13,
      winTile: tile,
      melds: this.melds[seat],
      mode: this.mode,
      seatWind: this.seatWind(seat),
      roundWind: Math.floor(this.roundNo / this.players) % 4,
      isTsumo,
      isRiichi: this.riichi[seat],
      isDoubleRiichi: this.doubleRiichi[seat],
      isIppatsu: this.ippatsu[seat],
      isHaitei: isTsumo && this.wall.length === 0 && !this.rinshan,
      isHoutei: !isTsumo && this.wall.length === 0 && !isChankan,
      isRinshan: isTsumo && this.rinshan,
      isChankan,
      isFirstTurnWin: isTsumo && this.firstTurnOk[seat],
      doraIndicators: this.doraIndicators,
      uraIndicators: this.uraIndicators,
      kitaCount: this.kitaCount[seat],
    });
  }

  /** Preview waits for each possible discard on the player's own turn (for UI hover hint). */
  getDiscardWaitMap(seat: number): Map<string, number[]> {
    const out = new Map<string, number[]>();
    if (this.phase !== 'own_turn' || this.currentActor !== seat) return out;
    const hand = this.hands[seat];
    const seen = new Set<string>();
    for (const t of hand) {
      if (seen.has(t)) continue;
      seen.add(t);
      const copy = [...hand];
      copy.splice(copy.indexOf(t), 1);
      const waits = getTenpaiWaits(countsOf(copy), this.melds[seat].length, this.mode);
      if (waits.length > 0) out.set(t, waits);
    }
    return out;
  }

  private analyzeHand13Waits(
    seat: number,
    hand13: string[],
    opts?: { discardTile?: string; assumeRiichi?: boolean },
  ): HandWaitAnalysis | null {
    const waits = getTenpaiWaits(countsOf(hand13), this.melds[seat].length, this.mode);
    if (!waits.length) return null;
    const waitSet = new Set(waits);
    const discardK = opts?.discardTile ? tileKind(opts.discardTile) : -1;
    const riverFuriten =
      this.rivers[seat].some((r) => waitSet.has(tileKind(r.tile))) ||
      (discardK >= 0 && waitSet.has(discardK));
    const furiten = Boolean(this.furitenTemp[seat] || this.furitenRiichi[seat] || riverFuriten);

    const effRiichi = this.riichi[seat] || Boolean(opts?.assumeRiichi);
    const roundWind = Math.floor(this.roundNo / this.players) % 4;
    const seatWind = this.seatWind(seat);

    const items: WaitTileInfo[] = waits.map((k) => {
      const tileStr = kindToTileStr(k);
      const rem = this.getRemainingTileCount(k, seat);
      const ronEval = evaluateWin({
        hand13,
        winTile: tileStr,
        melds: this.melds[seat],
        mode: this.mode,
        seatWind,
        roundWind,
        isTsumo: false,
        isRiichi: effRiichi,
        isDoubleRiichi: this.doubleRiichi[seat],
        isIppatsu: false,
        isHaitei: false,
        isHoutei: false,
        isRinshan: false,
        isChankan: false,
        isFirstTurnWin: false,
        doraIndicators: this.doraIndicators,
        uraIndicators: [],
        kitaCount: this.kitaCount[seat],
      });
      const tsumoEval = evaluateWin({
        hand13,
        winTile: tileStr,
        melds: this.melds[seat],
        mode: this.mode,
        seatWind,
        roundWind,
        isTsumo: true,
        isRiichi: effRiichi,
        isDoubleRiichi: this.doubleRiichi[seat],
        isIppatsu: false,
        isHaitei: false,
        isHoutei: false,
        isRinshan: false,
        isChankan: false,
        isFirstTurnWin: false,
        doraIndicators: this.doraIndicators,
        uraIndicators: [],
        kitaCount: this.kitaCount[seat],
      });
      const canRon = ronEval.valid;
      const canTsumo = tsumoEval.valid;
      return {
        kind: k,
        tile: tileStr,
        remaining: rem,
        canRon,
        canTsumo,
        noYaku: !canRon && !canTsumo,
        tsumoOnly: !canRon && canTsumo,
      };
    });

    return {
      waits: items,
      furiten,
      allNoYaku: items.every((w) => w.noYaku),
      anyNoYaku: items.some((w) => w.noYaku),
    };
  }

  /** Rich tenpai wait analysis (remaining count, furiten, no-yaku, tsumo-only) per discard on own turn. */
  getDiscardWaitAnalysis(seat: number, assumeRiichi = false): Map<string, HandWaitAnalysis> {
    const out = new Map<string, HandWaitAnalysis>();
    if (this.phase !== 'own_turn' || this.currentActor !== seat) return out;
    const hand = this.hands[seat];
    const seen = new Set<string>();
    for (const t of hand) {
      if (seen.has(t)) continue;
      seen.add(t);
      const copy = [...hand];
      copy.splice(copy.indexOf(t), 1);
      const analysis = this.analyzeHand13Waits(seat, copy, { discardTile: t, assumeRiichi });
      if (analysis) out.set(t, analysis);
    }
    return out;
  }

  /** Current 13-tile tenpai analysis (when waiting during opponents' turns or after riichi). */
  getCurrentWaitAnalysis(seat: number): HandWaitAnalysis | null {
    const hand = this.hands[seat];
    if (!hand || hand.length % 3 !== 1) return null;
    return this.analyzeHand13Waits(seat, hand);
  }

  getLegalActions(seat: number): LiveLegalAction[] {
    if (this.phase === 'own_turn') {
      if (seat !== this.currentActor) return [];
      return this.legalOwnTurn(seat);
    }
    if (this.phase === 'reaction') {
      if (!this.pendingReactionSeats.includes(seat) || this.reactionChoices.has(seat)) return [];
      return this.legalReaction(seat);
    }
    return [];
  }

  private legalOwnTurn(seat: number): LiveLegalAction[] {
    const actions: LiveLegalAction[] = [];
    const hand = this.hands[seat];
    const drawn = this.afterCall ? null : this.drawnTile[seat];

    // 1. Tsumo
    if (drawn && this.canWinOn(seat, drawn, true, false).valid) {
      actions.push({ kind: 'tsumo', actionStr: 'tsumo', tile: drawn });
    }

    // 2. If in riichi: only tsumogiri discard (+ kita in 3P + wait-preserving ankan)
    if (this.riichi[seat]) {
      if (drawn) {
        actions.push({ kind: 'discard', actionStr: drawn, tile: drawn, tsumogiri: true });
        if (this.mode === '3p' && drawn === 'N' && this.wall.length > 0) {
          actions.push({ kind: 'kita', actionStr: 'kita', tile: 'N' });
        }
        if (this.wall.length > 0 && this.totalKans < 4) {
          const dk = tileKind(drawn);
          const same = hand.filter((t) => tileKind(t) === dk);
          if (same.length === 4) {
            const c13 = countsOf(hand);
            c13[dk]--;
            const wBefore = getTenpaiWaits(c13, this.melds[seat].length, this.mode);
            const c10 = countsOf(hand);
            c10[dk] = 0;
            const wAfter = getTenpaiWaits(c10, this.melds[seat].length + 1, this.mode);
            if (wBefore.length > 0 && wBefore.join(',') === wAfter.join(',')) {
              actions.push({
                kind: 'ankan',
                actionStr: `ankan:${kindToTileStr(dk)}`,
                tile: kindToTileStr(dk),
                consumed: same,
              });
            }
          }
        }
      }
      return actions;
    }

    // 3. Discards (respecting kuikae)
    const forbid = new Set(this.afterCall ? this.kuikaeForbidden[seat] : []);
    const seenDisc = new Set<string>();
    for (let i = 0; i < hand.length; i++) {
      const t = hand[i];
      if (forbid.has(tileKind(t))) continue;
      if (seenDisc.has(t)) continue;
      seenDisc.add(t);
      actions.push({
        kind: 'discard',
        actionStr: t,
        tile: t,
        tsumogiri: drawn !== null && t === drawn,
      });
    }

    // 4. Riichi (menzen, >= 1000, live wall >= players so at least 1 tsumo remains, leaves tenpai)
    if (this.canDeclareRiichi(seat)) {
      const seenR = new Set<string>();
      for (const t of hand) {
        if (seenR.has(t)) continue;
        seenR.add(t);
        const copy = [...hand];
        copy.splice(copy.indexOf(t), 1);
        const waits = getTenpaiWaits(countsOf(copy), this.melds[seat].length, this.mode);
        if (waits.length > 0) {
          actions.push({
            kind: 'riichi',
            actionStr: `riichi:${t}`,
            tile: t,
            tsumogiri: drawn !== null && t === drawn,
          });
        }
      }
    }

    // 5. Kita (3P)
    if (this.mode === '3p' && !this.afterCall && this.wall.length > 0 && hand.includes('N')) {
      actions.push({ kind: 'kita', actionStr: 'kita', tile: 'N' });
    }

    // 6. Ankan & Kakan
    if (!this.afterCall && this.wall.length > 0 && this.totalKans < 4) {
      const c = countsOf(hand);
      for (let k = 0; k < 34; k++) {
        if (c[k] === 4) {
          const cons = hand.filter((t) => tileKind(t) === k);
          actions.push({
            kind: 'ankan',
            actionStr: `ankan:${kindToTileStr(k)}`,
            tile: kindToTileStr(k),
            consumed: cons,
          });
        }
      }
      for (const m of this.melds[seat]) {
        if (m.type === 'pon') {
          const pk = tileKind(m.tiles[0]);
          const found = hand.find((t) => tileKind(t) === pk);
          if (found) {
            actions.push({
              kind: 'kakan',
              actionStr: `kakan:${found}`,
              tile: found,
              consumed: [...m.tiles],
            });
          }
        }
      }
    }

    // 7. Kyushu Kyuhai
    if (!this.afterCall && this.firstTurnOk[seat]) {
      const c = countsOf(hand);
      const yaoTypes = YAOCHU_KINDS.filter((k) => c[k] > 0).length;
      if (yaoTypes >= 9) {
        actions.push({ kind: 'kyushu', actionStr: 'kyushu' });
      }
    }

    // Safety fallback: never return an empty legal list while holding tiles (prevents turn-loop freeze
    // on exotic kuikae / synthetic replay edge cases).
    if (actions.length === 0 && hand.length > 0) {
      const fallbackTile = drawn ?? hand[hand.length - 1];
      actions.push({
        kind: 'discard',
        actionStr: fallbackTile,
        tile: fallbackTile,
        tsumogiri: drawn !== null && fallbackTile === drawn,
      });
    }

    return actions;
  }

  private legalReaction(seat: number): LiveLegalAction[] {
    const trig = this.reactionTrigger;
    if (!trig || trig.actor === seat) return [];
    const actions: LiveLegalAction[] = [];
    const hand = this.hands[seat];
    const k = tileKind(trig.tile);
    const isChankan = trig.kind === 'kakan' || trig.kind === 'kita';

    // 1. Ron
    if (!this.isFuriten(seat) && this.canWinOn(seat, trig.tile, false, isChankan).valid) {
      actions.push({ kind: 'ron', actionStr: 'ron', tile: trig.tile });
    }

    if (trig.kind === 'dahai' && !this.riichi[seat] && this.wall.length > 0) {
      // 2. Pon & Daiminkan
      const matching = hand.filter((t) => tileKind(t) === k);
      if (matching.length >= 2) {
        const redT = matching.find(isRedTile);
        const blacks = matching.filter((t) => !isRedTile(t));
        if (blacks.length >= 2) {
          actions.push({
            kind: 'pon',
            actionStr: `pon:${blacks[0]}${blacks[1]}`,
            tile: trig.tile,
            consumed: [blacks[0], blacks[1]],
          });
        }
        if (redT && blacks.length >= 1) {
          actions.push({
            kind: 'pon',
            actionStr: `pon:${redT}${blacks[0]}`,
            tile: trig.tile,
            consumed: [redT, blacks[0]],
          });
        }
        if (matching.length >= 3 && this.totalKans < 4) {
          actions.push({
            kind: 'daiminkan',
            actionStr: `kan:${kindToTileStr(k)}`,
            tile: trig.tile,
            consumed: matching.slice(0, 3),
          });
        }
      }

      // 3. Chi (4P kamicha only)
      if (this.mode === '4p' && seat === (trig.actor + 1) % 4 && k < 27) {
        const suitBase = Math.floor(k / 9) * 9;
        const n = k % 9;
        const patterns: Array<[number, number]> = [
          [-2, -1],
          [-1, 1],
          [1, 2],
        ];
        for (const [d1, d2] of patterns) {
          const n1 = n + d1;
          const n2 = n + d2;
          if (n1 < 0 || n1 > 8 || n2 < 0 || n2 > 8) continue;
          const k1 = suitBase + n1;
          const k2 = suitBase + n2;
          const c1 = hand.filter((t) => tileKind(t) === k1);
          const c2 = hand.filter((t) => tileKind(t) === k2);
          if (!c1.length || !c2.length) continue;

          // Kuikae check: must leave at least 1 non-forbidden tile
          const forbid = new Set<number>([k]);
          if (d1 === 1 && d2 === 2 && n + 3 <= 8) forbid.add(suitBase + n + 3);
          if (d1 === -2 && d2 === -1 && n - 3 >= 0) forbid.add(suitBase + n - 3);
          const rem = countsOf(hand);
          rem[k1]--;
          rem[k2]--;
          let hasDiscard = false;
          for (let tk = 0; tk < 34; tk++) {
            if (rem[tk] > 0 && !forbid.has(tk)) {
              hasDiscard = true;
              break;
            }
          }
          if (!hasDiscard) continue;

          const pickVariants = (xs: string[]) => {
            const out: string[] = [];
            const b = xs.find((t) => !isRedTile(t));
            const r = xs.find(isRedTile);
            if (b) out.push(b);
            if (r) out.push(r);
            return out;
          };
          for (const t1 of pickVariants(c1)) {
            for (const t2 of pickVariants(c2)) {
              const pair = sortHandTiles([t1, t2]);
              actions.push({
                kind: 'chi',
                actionStr: `chi:${pair.join('')}`,
                tile: trig.tile,
                consumed: pair,
              });
            }
          }
        }
      }
    }

    if (actions.length > 0) {
      actions.push({ kind: 'pass', actionStr: 'skip' });
    }
    return actions;
  }

  applyOwnAction(seat: number, action: LiveLegalAction): void {
    if (this.phase !== 'own_turn' || seat !== this.currentActor) {
      throw new Error('Not this seat turn');
    }

    if (action.kind === 'tsumo') {
      const tile = action.tile ?? this.drawnTile[seat]!;
      const ev = this.canWinOn(seat, tile, true, false);
      this.finishHora([{ seat, target: seat, tile, eval: ev }]);
      return;
    }

    if (action.kind === 'kyushu') {
      this.finishAbortiveDraw('kyushukyuhai');
      return;
    }

    if (action.kind === 'kita') {
      const idx = this.hands[seat].indexOf('N');
      if (idx >= 0) this.hands[seat].splice(idx, 1);
      this.hands[seat] = sortHandTiles(this.hands[seat]);
      this.kitaCount[seat]++;
      this.drawnTile[seat] = null;
      this.firstTurnOk.fill(false);
      this.ippatsu.fill(false);
      this.roundEvents.push({ type: 'kita', actor: seat, pai: 'N' });
      if (!this.openReactionWindow(seat, 'N', 'kita')) {
        this.dealDraw(seat, true);
      }
      return;
    }

    if (action.kind === 'ankan') {
      const cons = action.consumed ?? [];
      for (const c of cons) {
        const idx = this.hands[seat].indexOf(c);
        if (idx >= 0) this.hands[seat].splice(idx, 1);
      }
      this.hands[seat] = sortHandTiles(this.hands[seat]);
      this.melds[seat].push({ type: 'ankan', tiles: sortHandTiles(cons), consumed: cons, open: false });
      this.drawnTile[seat] = null;
      this.firstTurnOk.fill(false);
      this.ippatsu.fill(false);
      this.totalKans++;
      this.kanOwners.add(seat);
      this.roundEvents.push({ type: 'ankan', actor: seat, consumed: cons });
      this.flipNextDora();
      if (this.totalKans === 4 && this.kanOwners.size >= 2) {
        this.finishAbortiveDraw('suukaikan');
        return;
      }
      this.dealDraw(seat, true);
      return;
    }

    if (action.kind === 'kakan') {
      const tile = action.tile!;
      const idx = this.hands[seat].indexOf(tile);
      if (idx >= 0) this.hands[seat].splice(idx, 1);
      this.hands[seat] = sortHandTiles(this.hands[seat]);
      const m = this.melds[seat].find((x) => x.type === 'pon' && tileKind(x.tiles[0]) === tileKind(tile));
      const prevTiles = m ? [...m.tiles] : [];
      if (m) {
        m.type = 'kakan';
        m.addedTile = tile;
        m.tiles = sortHandTiles([...m.tiles, tile]);
      }
      this.drawnTile[seat] = null;
      this.firstTurnOk.fill(false);
      this.ippatsu.fill(false);
      this.totalKans++;
      this.kanOwners.add(seat);
      this.roundEvents.push({ type: 'kakan', actor: seat, pai: tile, consumed: prevTiles });
      if (!this.openReactionWindow(seat, tile, 'kakan')) {
        this.flipNextDora();
        if (this.totalKans === 4 && this.kanOwners.size >= 2) {
          this.finishAbortiveDraw('suukaikan');
          return;
        }
        this.dealDraw(seat, true);
      }
      return;
    }

    // Discard or Riichi + Discard
    const tile = action.tile!;
    const drawn = this.afterCall ? null : this.drawnTile[seat];
    // Strictly validate riichi eligibility (Mahjong Soul rule: >= players tiles left in wall, >= 1000 pts, menzen, tenpai)
    let isRiichiDecl = action.kind === 'riichi' && this.canDeclareRiichi(seat);
    if (isRiichiDecl) {
      const copy = [...this.hands[seat]];
      const idxCheck = copy.indexOf(tile);
      if (idxCheck >= 0) copy.splice(idxCheck, 1);
      if (getTenpaiWaits(countsOf(copy), this.melds[seat].length, this.mode).length === 0) {
        isRiichiDecl = false;
      }
    }
    if (isRiichiDecl) {
      this.riichi[seat] = true;
      if (this.firstTurnOk[seat]) this.doubleRiichi[seat] = true;
      this.ippatsu[seat] = true;
      this.riichiJustDeclared = seat;
      this.roundEvents.push({ type: 'reach', actor: seat });
    }

    // Strict riichi lock: once declared, only tsumogiri of the drawn tile is legal.
    if (this.riichi[seat] && !isRiichiDecl) {
      if (!drawn || tile !== drawn) return;
      // Passing your own tsumo while in riichi triggers permanent riichi furiten (Mahjong Soul rule)
      if (this.canWinOn(seat, drawn, true, false).valid) {
        this.furitenRiichi[seat] = true;
      }
    }
    const tsumogiri =
      this.riichi[seat] && !isRiichiDecl
        ? true
        : (action.tsumogiri ?? (drawn !== null && drawn === tile));
    const removeIdx = tsumogiri ? this.hands[seat].lastIndexOf(tile) : this.hands[seat].indexOf(tile);
    if (removeIdx >= 0) this.hands[seat].splice(removeIdx, 1);
    this.hands[seat] = sortHandTiles(this.hands[seat]);
    this.drawnTile[seat] = null;
    this.rinshan = false;
    this.kuikaeForbidden[seat] = [];
    this.firstTurnOk[seat] = false;
    if (!this.riichi[seat]) this.furitenTemp[seat] = false;
    if (!isRiichiDecl) this.ippatsu[seat] = false;

    const showRiichiSide =
      isRiichiDecl ||
      (this.riichi[seat] && !this.rivers[seat].some((r) => r.riichi && !r.called));
    this.rivers[seat].push({
      tile,
      tsumogiri,
      riichi: showRiichiSide,
      called: false,
    });
    this.roundEvents.push({
      type: 'dahai',
      actor: seat,
      pai: tile,
      tsumogiri,
    });

    if (!this.openReactionWindow(seat, tile, 'dahai')) {
      this.afterDiscardUnclaimed(seat, tile);
    }
  }

  private openReactionWindow(actor: number, tile: string, kind: 'dahai' | 'kakan' | 'kita'): boolean {
    this.reactionTrigger = { actor, tile, kind };
    this.reactionChoices.clear();
    const responders: number[] = [];
    for (let offset = 1; offset < this.players; offset++) {
      const s = (actor + offset) % this.players;
      const legal = this.legalReaction(s);
      if (legal.length > 0) responders.push(s);
    }
    if (responders.length === 0) {
      this.reactionTrigger = null;
      return false;
    }
    this.pendingReactionSeats = responders;
    this.phase = 'reaction';
    return true;
  }

  submitReaction(seat: number, action: LiveLegalAction): void {
    if (this.phase !== 'reaction' || !this.pendingReactionSeats.includes(seat)) return;
    this.reactionChoices.set(seat, action);
    if (this.reactionChoices.size < this.pendingReactionSeats.length) return;
    this.resolveReactions();
  }

  private resolveReactions(): void {
    const trig = this.reactionTrigger!;
    const isChankan = trig.kind === 'kakan' || trig.kind === 'kita';

    // Update temp/riichi furiten for players who passed a winning tile
    for (const s of this.pendingReactionSeats) {
      const act = this.reactionChoices.get(s);
      if (act?.kind !== 'ron' && this.canWinOn(s, trig.tile, false, isChankan).valid) {
        this.furitenTemp[s] = true;
        if (this.riichi[s]) this.furitenRiichi[s] = true;
      }
    }

    // 1. Ron has top priority (supports multi-ron)
    const rons: Array<{ seat: number; target: number; tile: string; eval: WinEvalResult }> = [];
    for (const s of this.pendingReactionSeats) {
      const act = this.reactionChoices.get(s);
      if (act?.kind === 'ron') {
        rons.push({
          seat: s,
          target: trig.actor,
          tile: trig.tile,
          eval: this.canWinOn(s, trig.tile, false, isChankan),
        });
      }
    }
    if (rons.length > 0) {
      this.finishHora(rons);
      return;
    }

    // Update temp/riichi furiten for ALL waiting players (including no-yaku waiters)
    // even when another player claims the discard with chi/pon/daiminkan or on kakan/kita.
    const trigK = tileKind(trig.tile);
    if (trigK >= 0) {
      for (let s = 0; s < this.players; s++) {
        if (s === trig.actor) continue;
        const waits = getTenpaiWaits(countsOf(this.hands[s]), this.melds[s].length, this.mode);
        if (waits.includes(trigK)) {
          this.furitenTemp[s] = true;
          if (this.riichi[s]) this.furitenRiichi[s] = true;
        }
      }
    }

    // Accept pending riichi stick once discard wasn't ronned
    if (trig.kind === 'dahai') {
      this.acceptPendingRiichi();
    }

    // 2. Pon / Daiminkan
    let callWinner: { seat: number; action: LiveLegalAction } | null = null;
    for (const s of this.pendingReactionSeats) {
      const act = this.reactionChoices.get(s);
      if (act && (act.kind === 'pon' || act.kind === 'daiminkan')) {
        callWinner = { seat: s, action: act };
        break;
      }
    }
    // 3. Chi
    if (!callWinner) {
      for (const s of this.pendingReactionSeats) {
        const act = this.reactionChoices.get(s);
        if (act && act.kind === 'chi') {
          callWinner = { seat: s, action: act };
          break;
        }
      }
    }

    this.pendingReactionSeats = [];
    this.reactionChoices.clear();
    this.reactionTrigger = null;

    if (callWinner) {
      this.executeCall(callWinner.seat, trig.actor, trig.tile, callWinner.action);
      return;
    }

    if (trig.kind === 'kita') {
      this.dealDraw(trig.actor, true);
    } else if (trig.kind === 'kakan') {
      this.flipNextDora();
      if (this.totalKans === 4 && this.kanOwners.size >= 2) {
        this.finishAbortiveDraw('suukaikan');
        return;
      }
      this.dealDraw(trig.actor, true);
    } else {
      this.afterDiscardUnclaimed(trig.actor, trig.tile);
    }
  }

  private acceptPendingRiichi(): void {
    if (this.riichiJustDeclared === null) return;
    const s = this.riichiJustDeclared;
    this.riichiJustDeclared = null;
    this.scores[s] -= 1000;
    this.kyotaku += 1;
    this.roundEvents.push({ type: 'reach_accepted', actor: s });
  }

  private afterDiscardUnclaimed(actor: number, tile: string): void {
    this.acceptPendingRiichi();
    // Mahjong Soul 4P abortive draw: Suuchariichi (all 4 players declared riichi without ron)
    if (this.mode === '4p' && this.riichi.every(Boolean)) {
      this.finishAbortiveDraw('suuchariichi');
      return;
    }
    // Mahjong Soul 4P abortive draw: Suufonrenda (first 4 uninterrupted discards are the same wind tile)
    if (
      this.mode === '4p' &&
      this.totalKans === 0 &&
      this.melds.every((m) => m.length === 0) &&
      this.rivers.every((r) => r.length === 1)
    ) {
      const k0 = tileKind(this.rivers[0][0].tile);
      if (k0 >= 27 && k0 <= 30 && this.rivers.every((r) => tileKind(r[0].tile) === k0)) {
        this.finishAbortiveDraw('suufonrenda');
        return;
      }
    }
    // Update furiten for anyone who was waiting on this tile (even if no yaku)
    const k = tileKind(tile);
    for (let s = 0; s < this.players; s++) {
      if (s === actor) continue;
      const waits = getTenpaiWaits(countsOf(this.hands[s]), this.melds[s].length, this.mode);
      if (waits.includes(k)) {
        this.furitenTemp[s] = true;
        if (this.riichi[s]) this.furitenRiichi[s] = true;
      }
    }
    const nextSeat = (actor + 1) % this.players;
    this.dealDraw(nextSeat, false);
  }

  private executeCall(seat: number, from: number, tile: string, action: LiveLegalAction): void {
    this.acceptPendingRiichi();
    const cons = action.consumed ?? [];
    for (const c of cons) {
      const idx = this.hands[seat].indexOf(c);
      if (idx >= 0) this.hands[seat].splice(idx, 1);
    }
    this.hands[seat] = sortHandTiles(this.hands[seat]);
    const lastRiver = this.rivers[from][this.rivers[from].length - 1];
    if (lastRiver) lastRiver.called = true;
    this.firstTurnOk.fill(false);
    this.ippatsu.fill(false);

    const mType = action.kind === 'chi' ? 'chi' : action.kind === 'pon' ? 'pon' : 'daiminkan';
    const allTiles = sortHandTiles([...cons, tile]);
    this.melds[seat].push({
      type: mType,
      tiles: allTiles,
      called: tile,
      consumed: cons,
      from,
      open: true,
    });
    this.roundEvents.push({
      type: mType,
      actor: seat,
      target: from,
      pai: tile,
      consumed: cons,
    });

    if (mType === 'daiminkan') {
      this.totalKans++;
      this.kanOwners.add(seat);
      this.flipNextDora();
      if (this.totalKans === 4 && this.kanOwners.size >= 2) {
        this.finishAbortiveDraw('suukaikan');
        return;
      }
      this.dealDraw(seat, true);
      return;
    }

    // Set kuikae restrictions
    const ck = tileKind(tile);
    const forbid = [ck];
    if (mType === 'chi') {
      const ks = allTiles.map(tileKind).sort((a, b) => a - b);
      const sb = Math.floor(ck / 9) * 9;
      if (ck === ks[0] && ks[2] % 9 < 8) forbid.push(ks[2] + 1);
      else if (ck === ks[2] && ks[0] > sb) forbid.push(ks[0] - 1);
    }
    this.kuikaeForbidden[seat] = forbid;
    this.currentActor = seat;
    this.drawnTile[seat] = null;
    this.afterCall = true;
    this.phase = 'own_turn';
  }

  private finishHora(
    wins: Array<{ seat: number; target: number; tile: string; eval: WinEvalResult }>,
  ): void {
    const deltas = Array.from({ length: this.players }, () => 0);
    const winnerDetails: NonNullable<RoundSettlement['winners']> = [];
    let oyaWon = false;

    for (let wi = 0; wi < wins.length; wi++) {
      const w = wins[wi];
      if (w.seat === this.oya) oyaWon = true;
      const isOya = w.seat === this.oya;
      const isTsumo = w.seat === w.target;
      const base = w.eval.basePoints;
      const honbaUnit = this.mode === '3p' ? 200 : 300;
      // Mahjong Soul rule: every winner in multi-ron receives honba bonus; riichi sticks go only to turn-order first winner
      const honbaBonus = this.honba * honbaUnit;
      const stickCount = wi === 0 ? this.kyotaku : 0;
      const stickBonus = stickCount * 1000;
      let won = 0;
      let baseHandPoints = 0;
      let honbaPoints = 0;
      let tsumoSplit: { oyaPay?: number; koPay: number; isOyaAll?: boolean } | undefined;

      if (isTsumo) {
        const honbaEach = wi === 0 ? this.honba * 100 : 0;
        if (this.mode === '4p') {
          if (isOya) {
            const pureEach = roundUp100(base * 2);
            const each = pureEach + honbaEach;
            baseHandPoints = pureEach * 3;
            honbaPoints = honbaEach * 3;
            tsumoSplit = { koPay: pureEach, isOyaAll: true };
            for (let s = 0; s < 4; s++) {
              if (s !== w.seat) {
                deltas[s] -= each;
                won += each;
              }
            }
          } else {
            const pureOya = roundUp100(base * 2);
            const pureKo = roundUp100(base);
            const oyaPay = pureOya + honbaEach;
            const koPay = pureKo + honbaEach;
            baseHandPoints = pureOya + pureKo * 2;
            honbaPoints = honbaEach * 3;
            tsumoSplit = { oyaPay: pureOya, koPay: pureKo };
            for (let s = 0; s < 4; s++) {
              if (s === w.seat) continue;
              const p = s === this.oya ? oyaPay : koPay;
              deltas[s] -= p;
              won += p;
            }
          }
        } else {
          // 3P tsumo (tsumo-zon standard)
          if (isOya) {
            const pureEach = roundUp100(base * 2);
            const each = pureEach + honbaEach;
            baseHandPoints = pureEach * 2;
            honbaPoints = honbaEach * 2;
            tsumoSplit = { koPay: pureEach, isOyaAll: true };
            for (let s = 0; s < 3; s++) {
              if (s !== w.seat) {
                deltas[s] -= each;
                won += each;
              }
            }
          } else {
            const pureOya = roundUp100(base * 2);
            const pureKo = roundUp100(base);
            const oyaPay = pureOya + honbaEach;
            const koPay = pureKo + honbaEach;
            baseHandPoints = pureOya + pureKo;
            honbaPoints = honbaEach * 2;
            tsumoSplit = { oyaPay: pureOya, koPay: pureKo };
            for (let s = 0; s < 3; s++) {
              if (s === w.seat) continue;
              const p = s === this.oya ? oyaPay : koPay;
              deltas[s] -= p;
              won += p;
            }
          }
        }
        won += stickBonus;
        deltas[w.seat] += won;
      } else {
        baseHandPoints = roundUp100(base * (isOya ? 6 : 4));
        honbaPoints = honbaBonus;
        const pay = baseHandPoints + honbaBonus;
        deltas[w.target] -= pay;
        won = pay + stickBonus;
        deltas[w.seat] += won;
      }

      const hand13 = [...this.hands[w.seat]];
      if (isTsumo) {
        const idx = hand13.lastIndexOf(w.tile);
        if (idx >= 0) hand13.splice(idx, 1);
      }

      winnerDetails.push({
        seat: w.seat,
        target: w.target,
        isTsumo,
        isOya,
        winTile: w.tile,
        hand13: sortHandTiles(hand13),
        melds: this.melds[w.seat].map((m) => ({ ...m, tiles: [...m.tiles] })),
        eval: w.eval,
        baseHandPoints,
        tsumoSplit,
        honbaCount: honbaPoints > 0 ? this.honba : 0,
        honbaPoints,
        kyotakuCount: stickCount,
        kyotakuPoints: stickBonus,
        pointsWon: won,
      });

      this.roundEvents.push({
        type: 'hora',
        actor: w.seat,
        target: w.target,
        pai: w.tile,
        ura_markers: this.riichi[w.seat] ? [...this.uraIndicators] : [],
        deltas: [...deltas],
      });
    }

    for (let s = 0; s < this.players; s++) this.scores[s] += deltas[s];
    this.kyotaku = 0;
    this.roundEvents.push({ type: 'end_kyoku' });
    this.completedRoundsEvents.push([...this.roundEvents]);

    const gameOver = this.checkGameOver(oyaWon, true);
    this.lastSettlement = {
      kind: 'hora',
      winners: winnerDetails,
      deltas,
      uraIndicators: [...this.uraIndicators],
      oyaRenchan: oyaWon,
      gameOver,
    };
    this.phase = gameOver ? 'match_end' : 'round_end';
  }

  private finishExhaustiveDraw(): void {
    const tenpaiSeats: number[] = [];
    const waitsBySeat = new Map<number, number[]>();
    for (let s = 0; s < this.players; s++) {
      const ws = getTenpaiWaits(countsOf(this.hands[s]), this.melds[s].length, this.mode);
      if (ws.length > 0) {
        tenpaiSeats.push(s);
        waitsBySeat.set(s, ws);
      }
    }
    const deltas = Array.from({ length: this.players }, () => 0);
    const pool = this.mode === '3p' ? 2000 : 3000;
    if (tenpaiSeats.length > 0 && tenpaiSeats.length < this.players) {
      const gain = Math.floor(pool / tenpaiSeats.length);
      const loss = Math.floor(pool / (this.players - tenpaiSeats.length));
      for (let s = 0; s < this.players; s++) {
        deltas[s] = tenpaiSeats.includes(s) ? gain : -loss;
      }
    }
    const tenpaiReveals: TenpaiRevealEntry[] = tenpaiSeats.map((s) => ({
      seat: s,
      hand: sortHandTiles([...this.hands[s]]),
      melds: this.melds[s].map((m) => ({
        ...m,
        tiles: [...m.tiles],
        consumed: m.consumed ? [...m.consumed] : undefined,
      })),
      waits: waitsBySeat.get(s) ?? [],
      delta: deltas[s],
    }));
    for (let s = 0; s < this.players; s++) this.scores[s] += deltas[s];
    this.roundEvents.push({ type: 'ryukyoku', reason: 'exhaustive', deltas });
    this.roundEvents.push({ type: 'end_kyoku' });
    this.completedRoundsEvents.push([...this.roundEvents]);

    const oyaTenpai = tenpaiSeats.includes(this.oya);
    const gameOver = this.checkGameOver(oyaTenpai, false);
    this.lastSettlement = {
      kind: 'ryukyoku',
      reason: '유국 (황패)',
      tenpaiSeats,
      tenpaiReveals,
      deltas,
      uraIndicators: [],
      oyaRenchan: oyaTenpai,
      gameOver,
    };
    this.phase = gameOver ? 'match_end' : 'round_end';
  }

  private finishAbortiveDraw(reason: string): void {
    const deltas = Array.from({ length: this.players }, () => 0);
    this.roundEvents.push({ type: 'ryukyoku', reason, deltas });
    this.roundEvents.push({ type: 'end_kyoku' });
    this.completedRoundsEvents.push([...this.roundEvents]);

    const reasonLabelMap: Record<string, string> = {
      kyushukyuhai: '구종구패 유국',
      suukaikan: '사깡유국',
      suufonrenda: '사풍연타 유국',
      suuchariichi: '사가리치 유국',
    };
    const gameOver = this.matchLength === 'single';
    this.lastSettlement = {
      kind: 'ryukyoku',
      reason: reasonLabelMap[reason] ?? '도중 유국',
      tenpaiSeats: [],
      deltas,
      uraIndicators: [],
      oyaRenchan: true,
      gameOver,
    };
    this.phase = gameOver ? 'match_end' : 'round_end';
  }

  private isSeatFirstPlace(seat: number): boolean {
    const sc = this.scores[seat];
    for (let s = 0; s < this.players; s++) {
      if (s === seat) continue;
      if (this.scores[s] > sc) return false;
      // Mahjong Soul seat-order tiebreak: lower initial seat index wins ties
      if (this.scores[s] === sc && s < seat) return false;
    }
    return true;
  }

  private checkGameOver(oyaRenchan: boolean, _isHora: boolean): boolean {
    if (this.matchLength === 'single') return true;
    // Tobi (bust strictly below 0; 0 pts continues in Mahjong Soul)
    if (this.scores.some((sc) => sc < 0)) return true;

    const targetEndRound = this.matchLength === 'east' ? this.players - 1 : 2 * this.players - 1;
    const minTop = this.mode === '3p' ? 40000 : 30000;
    const maxScore = Math.max(...this.scores);

    if (this.roundNo >= targetEndRound) {
      if (!this.allowWestExtension && !oyaRenchan) return true;
      if (!oyaRenchan && maxScore >= minTop) return true;
      // Mahjong Soul Agari-yame & Tenpai-yame: oya is 1st place (>= minTop) at all-last/sudden-death
      if (oyaRenchan && this.isSeatFirstPlace(this.oya) && maxScore >= minTop) {
        return true;
      }
      // Cap sudden death at West round end
      if (this.roundNo >= targetEndRound + this.players && !oyaRenchan) return true;
    }
    return false;
  }

  advanceToNextRound(): void {
    if (this.phase !== 'round_end' || !this.lastSettlement) return;
    if (this.lastSettlement.oyaRenchan) {
      this.honba++;
    } else {
      this.roundNo++;
      this.oya = (this.oya + 1) % this.players;
      this.honba = this.lastSettlement.kind === 'ryukyoku' ? this.honba + 1 : 0;
    }
    this.startRound();
  }

  /** Export complete MJAI JSONL of all completed rounds (and optionally the in-progress round). */
  exportMjaiJsonl(includeCurrentRound = false): string {
    const lines: string[] = [];
    const names = this.seatConfigs.map((c) => c.name);
    lines.push(JSON.stringify({ type: 'start_game', names }));
    for (const rnd of this.completedRoundsEvents) {
      for (const ev of rnd) lines.push(JSON.stringify(ev));
    }
    if (
      includeCurrentRound &&
      this.roundEvents.length > 0 &&
      (this.phase === 'own_turn' || this.phase === 'reaction')
    ) {
      for (const ev of this.roundEvents) lines.push(JSON.stringify(ev));
      lines.push(JSON.stringify({ type: 'end_kyoku' }));
    }
    lines.push(JSON.stringify({ type: 'end_game' }));
    return lines.join('\n');
  }

  /** Serialize active round + match state for instant mid-game resume ("이어하기"). */
  toSnapshot(): LiveGameSnapshot {
    return {
      mode: this.mode,
      matchLength: this.matchLength,
      allowWestExtension: this.allowWestExtension,
      seatConfigs: this.seatConfigs.map((c) => ({ ...c })),
      roundNo: this.roundNo,
      honba: this.honba,
      kyotaku: this.kyotaku,
      oya: this.oya,
      scores: [...this.scores],
      wall: [...this.wall],
      deadWall: [...this.deadWall],
      dora1DeadIdx: this.dora1DeadIdx,
      doraIndicators: [...this.doraIndicators],
      uraIndicators: [...this.uraIndicators],
      hands: this.hands.map((h) => [...h]),
      drawnTile: [...this.drawnTile],
      rivers: this.rivers.map((rv) => rv.map((r) => ({ ...r }))),
      melds: this.melds.map((ms) =>
        ms.map((m) => ({
          ...m,
          tiles: [...m.tiles],
          consumed: m.consumed ? [...m.consumed] : undefined,
        })),
      ),
      kitaCount: [...this.kitaCount],
      riichi: [...this.riichi],
      doubleRiichi: [...this.doubleRiichi],
      ippatsu: [...this.ippatsu],
      firstTurnOk: [...this.firstTurnOk],
      furitenTemp: [...this.furitenTemp],
      furitenRiichi: [...this.furitenRiichi],
      kuikaeForbidden: this.kuikaeForbidden.map((a) => [...a]),
      rinshan: this.rinshan,
      totalKans: this.totalKans,
      kanOwners: Array.from(this.kanOwners),
      riichiJustDeclared: this.riichiJustDeclared,
      phase: this.phase,
      currentActor: this.currentActor,
      afterCall: this.afterCall,
      pendingReactionSeats: [...this.pendingReactionSeats],
      reactionTrigger: this.reactionTrigger ? { ...this.reactionTrigger } : null,
      reactionChoices: Array.from(this.reactionChoices.entries()).map(([s, a]) => [
        s,
        { ...a, consumed: a.consumed ? [...a.consumed] : undefined },
      ]),
      lastSettlement: this.lastSettlement ? (JSON.parse(JSON.stringify(this.lastSettlement)) as RoundSettlement) : null,
      roundEvents: this.roundEvents.map((e) => ({ ...e })),
      initialRoundReviewStartStep: this.initialRoundReviewStartStep || undefined,
    };
  }

  /** Reconstruct an exact `RiichiLiveGame` instance from a saved checkpoint snapshot. */
  static fromSnapshot(
    snap: LiveGameSnapshot,
    completedRoundsEvents: MjaiEvent[][] = [],
  ): RiichiLiveGame {
    const g = new RiichiLiveGame({
      mode: snap.mode,
      matchLength: snap.matchLength,
      allowWestExtension: snap.allowWestExtension,
      seatConfigs: snap.seatConfigs.map((c) => ({ ...c })),
      skipInitialRound: true,
    });
    g.roundNo = snap.roundNo;
    g.honba = snap.honba;
    g.kyotaku = snap.kyotaku;
    g.oya = snap.oya;
    g.scores = [...snap.scores];
    g.wall = [...snap.wall];
    g.deadWall = [...snap.deadWall];
    g.dora1DeadIdx = snap.dora1DeadIdx ?? (snap.mode === '3p' ? 4 : 8);
    g.doraIndicators = [...snap.doraIndicators];
    g.uraIndicators = [...snap.uraIndicators];
    g.hands = snap.hands.map((h) => [...h]);
    g.drawnTile = [...snap.drawnTile];
    g.rivers = snap.rivers.map((rv) => rv.map((r) => ({ ...r })));
    g.melds = snap.melds.map((ms) =>
      ms.map((m) => ({
        ...m,
        tiles: [...m.tiles],
        consumed: m.consumed ? [...m.consumed] : undefined,
      })),
    );
    g.kitaCount = [...snap.kitaCount];
    g.riichi = [...snap.riichi];
    g.doubleRiichi = [...snap.doubleRiichi];
    g.ippatsu = [...snap.ippatsu];
    g.firstTurnOk = [...snap.firstTurnOk];
    g.furitenTemp = [...snap.furitenTemp];
    g.furitenRiichi = [...snap.furitenRiichi];
    g.kuikaeForbidden = snap.kuikaeForbidden.map((a) => [...a]);
    g.rinshan = snap.rinshan;
    g.totalKans = snap.totalKans;
    g.kanOwners = new Set(snap.kanOwners);
    g.riichiJustDeclared = snap.riichiJustDeclared;
    g.phase = snap.phase;
    g.currentActor = snap.currentActor;
    g.afterCall = snap.afterCall;
    g.pendingReactionSeats = [...snap.pendingReactionSeats];
    g.reactionTrigger = snap.reactionTrigger ? { ...snap.reactionTrigger } : null;
    g.reactionChoices = new Map(
      snap.reactionChoices.map(([s, a]) => [
        s,
        { ...a, consumed: a.consumed ? [...a.consumed] : undefined },
      ]),
    );
    g.lastSettlement = snap.lastSettlement
      ? (JSON.parse(JSON.stringify(snap.lastSettlement)) as RoundSettlement)
      : null;
    g.roundEvents = snap.roundEvents.map((e) => ({ ...e }));
    g.completedRoundsEvents = completedRoundsEvents.map((r) => r.map((e) => ({ ...e })));
    g.initialRoundReviewStartStep = Number(snap.initialRoundReviewStartStep || 0);
    return g;
  }

  /**
   * Reconstruct a live playable `RiichiLiveGame` from a review/editor MJAI event prefix
   * (`start_kyoku` ... chosen decision step) so the user can immediately Play On from any position.
   */
  static fromReplayPrefix(opts: {
    mode: GameMode;
    matchLength?: MatchLength;
    allowWestExtension?: boolean;
    seatConfigs: LiveSeatConfig[];
    events: MjaiEvent[];
    humanSeat: number;
    shuffleHiddenOpponents?: boolean;
    /** Raw prefix length before Play-On begins (excluded from post-match AI blunder grading). */
    reviewStartStep?: number;
  }): RiichiLiveGame {
    const normTile = (raw: unknown): string => {
      const s = String(raw ?? '').trim();
      if (s === '0m') return '5mr';
      if (s === '0p') return '5pr';
      if (s === '0s') return '5sr';
      return s;
    };
    const removeTileFrom = (arr: string[], tile: string): void => {
      const i = arr.indexOf(tile);
      if (i >= 0) {
        arr.splice(i, 1);
        return;
      }
      const k = tileKind(tile);
      const j = arr.findIndex((x) => tileKind(x) === k);
      if (j >= 0) arr.splice(j, 1);
    };

    const pnum: 3 | 4 = opts.mode === '3p' ? 3 : 4;
    const g = new RiichiLiveGame({
      mode: opts.mode,
      matchLength: opts.matchLength ?? 'single',
      allowWestExtension: opts.allowWestExtension ?? true,
      seatConfigs: opts.seatConfigs.slice(0, pnum).map((c, idx) => ({ ...c, seat: idx })),
      skipInitialRound: true,
    });

    const sk = opts.events.find((e) => e && e.type === 'start_kyoku');
    if (!sk) {
      g.startRound();
      return g;
    }

    const windIdxMap: Record<string, number> = { E: 0, S: 1, W: 2, N: 3 };
    const bakazeIdx = windIdxMap[String(sk.bakaze || 'E')] ?? 0;
    const kyoku = Math.max(1, Number(sk.kyoku || 1));
    g.roundNo = bakazeIdx * pnum + Math.max(0, kyoku - 1);
    g.honba = Math.max(0, Number(sk.honba || 0));
    g.kyotaku = Math.max(0, Number(sk.kyotaku || 0));
    g.oya = Math.max(0, Math.min(pnum - 1, Number(sk.oya ?? (kyoku - 1) % pnum)));
    const initScores = Array.isArray(sk.scores)
      ? sk.scores.slice(0, pnum).map((n) => Number(n ?? 0))
      : Array.from({ length: pnum }, () => (pnum === 3 ? 35000 : 25000));
    while (initScores.length < pnum) initScores.push(pnum === 3 ? 35000 : 25000);
    g.scores = initScores;

    const initDora = normTile(sk.dora_marker || '1m');
    g.doraIndicators = [initDora];
    g.uraIndicators = [];
    g.hands = Array.from({ length: pnum }, (_, s) => {
      const raw = Array.isArray(sk.tehais) && Array.isArray(sk.tehais[s]) ? (sk.tehais[s] as unknown[]) : [];
      return raw.map(normTile).filter((t) => tileKind(t) >= 0);
    });
    g.drawnTile = Array.from({ length: pnum }, () => null);
    g.rivers = Array.from({ length: pnum }, () => []);
    g.melds = Array.from({ length: pnum }, () => []);
    g.kitaCount = Array.from({ length: pnum }, () => 0);
    g.riichi = Array.from({ length: pnum }, () => false);
    g.doubleRiichi = Array.from({ length: pnum }, () => false);
    g.ippatsu = Array.from({ length: pnum }, () => false);
    g.firstTurnOk = Array.from({ length: pnum }, () => true);
    g.furitenTemp = Array.from({ length: pnum }, () => false);
    g.furitenRiichi = Array.from({ length: pnum }, () => false);
    g.kuikaeForbidden = Array.from({ length: pnum }, () => []);
    g.rinshan = false;
    g.totalKans = 0;
    g.kanOwners = new Set();
    g.riichiJustDeclared = null;
    g.pendingReactionSeats = [];
    g.reactionTrigger = null;
    g.reactionChoices.clear();
    g.lastSettlement = null;

    const normalizedEvents: MjaiEvent[] = [];
    let lastActor = g.oya;
    let lastEventType = 'start_kyoku';
    let lastDahaiTile = '';
    let lastCallTile = '';
    let pendingReachActor: number | null = null;
    let pendingFuritenTrigger: { actor: number; tile: string; kind: 'dahai' | 'kakan' | 'kita' } | null = null;

    const flushPendingFuriten = (): void => {
      if (!pendingFuritenTrigger) return;
      const trig = pendingFuritenTrigger;
      pendingFuritenTrigger = null;
      const k = tileKind(trig.tile);
      if (k < 0) return;
      for (let s = 0; s < pnum; s++) {
        if (s === trig.actor) continue;
        const needLen = 13 - g.melds[s].length * 3;
        if (g.hands[s].length !== needLen) continue;
        const waits = getTenpaiWaits(countsOf(g.hands[s]), g.melds[s].length, g.mode);
        if (waits.includes(k)) {
          g.furitenTemp[s] = true;
          if (g.riichi[s]) g.furitenRiichi[s] = true;
        }
      }
    };

    for (const rawEv of opts.events) {
      if (!rawEv || typeof rawEv !== 'object') continue;
      const et = String(rawEv.type || '');
      if (et === 'hora' || et === 'ryukyoku' || et === 'end_kyoku' || et === 'end_game') break;
      const ev: MjaiEvent = { ...rawEv };
      if (et === 'start_kyoku') {
        ev.dora_marker = initDora;
        ev.tehais = g.hands.map((h) => [...h]);
        ev.scores = [...g.scores];
        normalizedEvents.push(ev);
        continue;
      }
      const actor = Number(ev.actor ?? 0);
      if (et === 'tsumo') {
        flushPendingFuriten();
        const pai = normTile(ev.pai);
        ev.pai = pai;
        if (tileKind(pai) >= 0) {
          g.hands[actor].push(pai);
          g.drawnTile[actor] = pai;
        }
        g.currentActor = actor;
        g.afterCall = false;
        if (!g.riichi[actor]) g.furitenTemp[actor] = false;
        lastActor = actor;
        lastEventType = 'tsumo';
        normalizedEvents.push(ev);
      } else if (et === 'reach') {
        flushPendingFuriten();
        pendingReachActor = actor;
        g.riichiJustDeclared = actor;
        lastActor = actor;
        lastEventType = 'reach';
        normalizedEvents.push(ev);
      } else if (et === 'dahai') {
        flushPendingFuriten();
        const pai = normTile(ev.pai);
        ev.pai = pai;
        removeTileFrom(g.hands[actor], pai);
        g.hands[actor] = sortHandTiles(g.hands[actor]);
        g.drawnTile[actor] = null;
        g.firstTurnOk[actor] = false;
        g.ippatsu[actor] = false;
        const isReachDecl = pendingReachActor === actor;
        // Passing own winning tsumo while already in riichi triggers permanent riichi furiten
        if (g.riichi[actor] && !isReachDecl) {
          const needLen = 13 - g.melds[actor].length * 3;
          const k = tileKind(pai);
          if (k >= 0 && g.hands[actor].length === needLen) {
            const waits = getTenpaiWaits(countsOf(g.hands[actor]), g.melds[actor].length, g.mode);
            if (waits.includes(k)) {
              g.furitenTemp[actor] = true;
              g.furitenRiichi[actor] = true;
            }
          }
        } else if (!g.riichi[actor]) {
          g.furitenTemp[actor] = false;
        }
        g.rivers[actor].push({
          tile: pai,
          tsumogiri: Boolean(ev.tsumogiri),
          riichi: isReachDecl,
          called: false,
        });
        pendingFuritenTrigger = { actor, tile: pai, kind: 'dahai' };
        lastActor = actor;
        lastDahaiTile = pai;
        lastEventType = 'dahai';
        normalizedEvents.push(ev);
      } else if (et === 'reach_accepted') {
        // reach_accepted only fires once nobody ronned the riichi declaration discard
        flushPendingFuriten();
        g.riichi[actor] = true;
        if (g.firstTurnOk[actor]) g.doubleRiichi[actor] = true;
        g.ippatsu[actor] = true;
        g.scores[actor] -= 1000;
        g.kyotaku += 1;
        if (pendingReachActor === actor) pendingReachActor = null;
        if (g.riichiJustDeclared === actor) g.riichiJustDeclared = null;
        normalizedEvents.push(ev);
      } else if (et === 'chi' || et === 'pon' || et === 'daiminkan') {
        flushPendingFuriten();
        const target = Number(ev.target ?? (actor + pnum - 1) % pnum);
        const pai = normTile(ev.pai);
        const consumed = (Array.isArray(ev.consumed) ? ev.consumed : []).map(normTile);
        ev.pai = pai;
        ev.consumed = consumed;
        for (const c of consumed) removeTileFrom(g.hands[actor], c);
        const rv = g.rivers[target];
        if (rv && rv.length > 0) rv[rv.length - 1].called = true;
        g.melds[actor].push({
          type: et,
          tiles: sortHandTiles([pai, ...consumed]),
          called: pai,
          consumed,
          from: target,
          open: true,
        });
        if (et === 'daiminkan') {
          g.totalKans++;
          g.kanOwners.add(actor);
        }
        g.ippatsu.fill(false);
        g.firstTurnOk.fill(false);
        g.currentActor = actor;
        g.afterCall = et !== 'daiminkan';
        g.drawnTile[actor] = null;
        lastActor = actor;
        lastCallTile = pai;
        lastEventType = et;
        normalizedEvents.push(ev);
      } else if (et === 'ankan') {
        flushPendingFuriten();
        const consumed = (Array.isArray(ev.consumed) ? ev.consumed : []).map(normTile);
        ev.consumed = consumed;
        for (const c of consumed) removeTileFrom(g.hands[actor], c);
        g.melds[actor].push({
          type: 'ankan',
          tiles: sortHandTiles(consumed),
          consumed,
          open: false,
        });
        g.totalKans++;
        g.kanOwners.add(actor);
        g.ippatsu.fill(false);
        g.firstTurnOk.fill(false);
        g.rinshan = true;
        lastActor = actor;
        lastEventType = 'ankan';
        normalizedEvents.push(ev);
      } else if (et === 'kakan') {
        flushPendingFuriten();
        const pai = normTile(ev.pai);
        ev.pai = pai;
        removeTileFrom(g.hands[actor], pai);
        const m = g.melds[actor].find((x) => x.type === 'pon' && tileKind(x.tiles[0]) === tileKind(pai));
        if (m) {
          m.type = 'kakan';
          m.addedTile = pai;
          m.tiles = sortHandTiles([...m.tiles, pai]);
        }
        g.totalKans++;
        g.kanOwners.add(actor);
        g.ippatsu.fill(false);
        g.firstTurnOk.fill(false);
        g.rinshan = true;
        pendingFuritenTrigger = { actor, tile: pai, kind: 'kakan' };
        lastActor = actor;
        lastCallTile = pai;
        lastEventType = 'kakan';
        normalizedEvents.push(ev);
      } else if (et === 'kita' || et === 'nukidora') {
        flushPendingFuriten();
        removeTileFrom(g.hands[actor], 'N');
        g.kitaCount[actor] = (g.kitaCount[actor] || 0) + 1;
        g.ippatsu.fill(false);
        g.firstTurnOk.fill(false);
        g.rinshan = true;
        pendingFuritenTrigger = { actor, tile: 'N', kind: 'kita' };
        lastActor = actor;
        lastCallTile = 'N';
        lastEventType = 'kita';
        normalizedEvents.push(ev);
      } else if (et === 'dora') {
        const dm = normTile(ev.dora_marker);
        ev.dora_marker = dm;
        if (tileKind(dm) >= 0 && g.doraIndicators.length < 5) {
          g.doraIndicators.push(dm);
        }
        normalizedEvents.push(ev);
      }
    }

    // When continuing after editing a scenario/paipu, pool ALL non-public tiles
    // (unpinned opponent hands + live wall + dead wall) and shuffle them randomly.
    if (opts.shuffleHiddenOpponents) {
      for (let s = 0; s < pnum; s++) {
        if (s === opts.humanSeat) continue;
        g.hands[s] = [];
        g.drawnTile[s] = null;
        g.furitenTemp[s] = false;
        g.furitenRiichi[s] = false;
      }
    }

    // Build remaining shuffled wall by subtracting all currently placed tiles from a standard deck
    const remainingPool = g.buildShuffledWall();
    const consumeOne = (t: string) => {
      const idx = remainingPool.indexOf(t);
      if (idx >= 0) {
        remainingPool.splice(idx, 1);
        return;
      }
      const k = tileKind(t);
      const j = remainingPool.findIndex((x) => tileKind(x) === k);
      if (j >= 0) remainingPool.splice(j, 1);
    };
    for (let s = 0; s < pnum; s++) {
      for (const t of g.hands[s]) consumeOne(t);
      for (const r of g.rivers[s]) {
        if (!r.called) consumeOne(r.tile);
      }
      for (const m of g.melds[s]) {
        for (const t of m.tiles) consumeOne(t);
      }
      for (let k = 0; k < g.kitaCount[s]; k++) consumeOne('N');
    }
    for (const d of g.doraIndicators) consumeOne(d);

    // Fill any missing opponent concealed tiles (e.g. if source JSONL masked opponent hands with '?')
    for (let s = 0; s < pnum; s++) {
      const needBase = 13 - g.melds[s].length * 3;
      const targetLen =
        lastEventType === 'tsumo' && lastActor === s
          ? needBase + 1
          : (lastEventType === 'chi' || lastEventType === 'pon') && lastActor === s
            ? needBase + 1
            : needBase;
      while (g.hands[s].length < targetLen && remainingPool.length > 0) {
        g.hands[s].push(remainingPool.pop()!);
      }
      if (lastEventType === 'tsumo' && lastActor === s && g.drawnTile[s] && g.hands[s].includes(g.drawnTile[s]!)) {
        const dt = g.drawnTile[s]!;
        const rest = [...g.hands[s]];
        rest.splice(rest.lastIndexOf(dt), 1);
        g.hands[s] = [...sortHandTiles(rest), dt];
      } else {
        g.hands[s] = sortHandTiles(g.hands[s]);
        if (!(lastEventType === 'tsumo' && lastActor === s)) {
          g.drawnTile[s] = null;
        }
      }
    }

    // Partition dead wall (14 total minus already-revealed dora indicators) + live wall
    const deadCount = Math.min(Math.max(0, 14 - g.doraIndicators.length), remainingPool.length);
    g.deadWall = remainingPool.splice(0, deadCount);
    g.dora1DeadIdx = Math.min(Math.max(0, deadCount - 2), pnum === 3 ? 4 : 8);
    g.uraIndicators = g.doraIndicators.map((_, idx) => g.deadWall[idx] ?? g.doraIndicators[idx]);
    g.wall = remainingPool;
    g.roundEvents = normalizedEvents;
    g.initialRoundReviewStartStep =
      typeof opts.reviewStartStep === 'number' && opts.reviewStartStep > 0
        ? Math.min(opts.reviewStartStep, normalizedEvents.length)
        : 0;

    // Determine exact active game phase at the end of the prefix
    if (lastEventType === 'dahai' && lastDahaiTile) {
      // Check if anyone (especially humanSeat) has a legal reaction on this discard
      g.reactionTrigger = { actor: lastActor, tile: lastDahaiTile, kind: 'dahai' };
      g.phase = 'reaction';
      g.reactionChoices.clear();
      const pending: number[] = [];
      for (let s = 0; s < pnum; s++) {
        if (s === lastActor) continue;
        const legal = g.legalReaction(s);
        if (legal.some((a) => a.kind !== 'pass')) {
          pending.push(s);
        }
      }
      if (pending.length > 0) {
        g.pendingReactionSeats = pending;
      } else {
        flushPendingFuriten();
        // Accept pending riichi if any, then deal next draw
        if (g.riichiJustDeclared === lastActor) {
          g.riichi[lastActor] = true;
          if (g.firstTurnOk[lastActor]) g.doubleRiichi[lastActor] = true;
          g.ippatsu[lastActor] = true;
          g.scores[lastActor] -= 1000;
          g.kyotaku += 1;
          g.roundEvents.push({ type: 'reach_accepted', actor: lastActor });
          g.riichiJustDeclared = null;
        }
        g.reactionTrigger = null;
        g.pendingReactionSeats = [];
        g.dealDraw((lastActor + 1) % pnum, false);
      }
    } else if ((lastEventType === 'kakan' || lastEventType === 'kita') && lastCallTile) {
      g.reactionTrigger = { actor: lastActor, tile: lastCallTile, kind: lastEventType };
      g.phase = 'reaction';
      g.reactionChoices.clear();
      const pending: number[] = [];
      for (let s = 0; s < pnum; s++) {
        if (s === lastActor) continue;
        const legal = g.legalReaction(s);
        if (legal.some((a) => a.kind !== 'pass')) {
          pending.push(s);
        }
      }
      if (pending.length > 0) {
        g.pendingReactionSeats = pending;
      } else {
        flushPendingFuriten();
        g.reactionTrigger = null;
        g.pendingReactionSeats = [];
        g.dealDraw(lastActor, true);
      }
    } else if (lastEventType === 'daiminkan' || lastEventType === 'ankan') {
      g.dealDraw(lastActor, true);
    } else if (lastEventType === 'tsumo' || lastEventType === 'chi' || lastEventType === 'pon') {
      g.phase = 'own_turn';
      g.currentActor = lastActor;
    } else if (lastEventType === 'reach') {
      g.phase = 'own_turn';
      g.currentActor = lastActor;
    } else {
      g.dealDraw(g.oya, false);
    }

    return g;
  }

  /** Convert this match directly into a `ParsedPaipu` for 1-click post-match AI review. */
  toParsedPaipu(includeCurrentRound = false): ParsedPaipu {
    const jsonl = this.exportMjaiJsonl(includeCurrentRound);
    const ts = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const sourceName = `live-${this.mode}-${ts}.jsonl`;
    const parsed = parseMjaiJsonlText(jsonl, sourceName);
    const seats: ReviewSeatMeta[] = this.seatConfigs.map((c) => ({
      seat_id: c.seat,
      nickname: c.name,
    }));
    parsed.seats = seats;
    parsed.round_type = this.matchLength === 'single' ? 1 : this.matchLength === 'east' ? 2 : 3;
    if (this.initialRoundReviewStartStep > 0 && parsed.rounds.length > 0) {
      parsed.rounds[0].review_start_step = this.initialRoundReviewStartStep;
    }
    return parsed;
  }
}

export interface WaitTileInfo {
  kind: number;
  tile: string;
  remaining: number;
  canRon: boolean;
  canTsumo: boolean;
  noYaku: boolean;
  tsumoOnly: boolean;
}

export interface HandWaitAnalysis {
  waits: WaitTileInfo[];
  furiten: boolean;
  allNoYaku: boolean;
  anyNoYaku: boolean;
}

export interface LiveGameSnapshot {
  mode: GameMode;
  matchLength: MatchLength;
  allowWestExtension: boolean;
  seatConfigs: LiveSeatConfig[];
  roundNo: number;
  honba: number;
  kyotaku: number;
  oya: number;
  scores: number[];
  wall: string[];
  deadWall: string[];
  dora1DeadIdx?: number;
  doraIndicators: string[];
  uraIndicators: string[];
  hands: string[][];
  drawnTile: Array<string | null>;
  rivers: RiverTile[][];
  melds: LiveMeld[][];
  kitaCount: number[];
  riichi: boolean[];
  doubleRiichi: boolean[];
  ippatsu: boolean[];
  firstTurnOk: boolean[];
  furitenTemp: boolean[];
  furitenRiichi: boolean[];
  kuikaeForbidden: number[][];
  rinshan: boolean;
  totalKans: number;
  kanOwners: number[];
  riichiJustDeclared: number | null;
  phase: 'own_turn' | 'reaction' | 'round_end' | 'match_end';
  currentActor: number;
  afterCall: boolean;
  pendingReactionSeats: number[];
  reactionTrigger: { actor: number; tile: string; kind: 'dahai' | 'kakan' | 'kita' } | null;
  reactionChoices: Array<[number, LiveLegalAction]>;
  lastSettlement: RoundSettlement | null;
  roundEvents: MjaiEvent[];
  initialRoundReviewStartStep?: number;
}
