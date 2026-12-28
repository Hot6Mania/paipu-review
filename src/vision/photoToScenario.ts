/**
 * Convert Mahjong-YOLO detections into a valid, editable `ScenarioSnapshot`.
 *
 * Supports two workflows:
 *  1. Flat Nanikiru (`평면 나니키루`): hand + dora recognition with automatic
 *     minimal-impact neutral filler rivers (guest winds -> non-dora dragons ->
 *     non-dora terminals) at the chosen turn (1/4/6/9/12순) so AI analysis works
 *     immediately without distorting discard/defense signals.
 *  2. 3D Offline Table (`입체 나니키루`): foreground hand clustering, rightmost
 *     tsumo-gap detection, center-table river/dora extraction, 4-copy physical
 *     constraint solving, and low-confidence slot tagging (<0.65) for quick review.
 */

import { sortMjaiTiles, TILE_ORDER, TILE_ORDER_3P } from '../engines/boardEdit.ts';
import {
  createBlankScenario,
  nextScenarioId,
  pnumForMode,
  type ScenarioSnapshot,
  type WindCode,
} from '../editor/scenarioTypes.ts';
import { baseTileCode, computeTileUsage } from '../editor/scenarioValidator.ts';
import type {
  FlatPhotoBuildOptions,
  LowConfidenceSlot,
  PhotoScenarioBuildResult,
  TablePhotoBuildOptions,
  TileDetection,
} from './mahjongYoloTypes.ts';

export const LOW_CONF_THRESHOLD = 0.65;

const WIND_CODES: readonly WindCode[] = ['E', 'S', 'W', 'N'];
const RED_TILES_4P = new Set(['5mr', '5pr', '5sr']);
const RED_TILES_3P = new Set(['5pr', '5sr']);
const VALID_3P_SET = new Set(TILE_ORDER_3P);

function doraFromIndicator(ind: string): string {
  const b = baseTileCode(ind);
  if (/^[1-9][mps]$/.test(b)) {
    const n = Number(b[0]);
    const suit = b[1];
    return `${n === 9 ? 1 : n + 1}${suit}`;
  }
  const windNext: Record<string, string> = { E: 'S', S: 'W', W: 'N', N: 'E' };
  if (b in windNext) return windNext[b];
  const dragonNext: Record<string, string> = { P: 'F', F: 'C', C: 'P' };
  if (b in dragonNext) return dragonNext[b];
  return b;
}

/**
 * Filter a single tile code for mode validity (3P forbids 2m..8m and 5mr)
 * and 4-copy / 1-red-5 physical limits. Falls back to `altTile` or plain `5x`
 * if the primary prediction violates physical caps.
 */
function resolvePhysicalTile(
  det: TileDetection,
  usedBase: Record<string, number>,
  usedRed: Record<string, number>,
  mode: '4p' | '3p',
  akaEnabled: boolean,
): string | null {
  const redSet = mode === '3p' ? RED_TILES_3P : RED_TILES_4P;
  const isLegalForMode = (tc: string | null | undefined): tc is string => {
    if (!tc) return false;
    if (mode === '3p' && !VALID_3P_SET.has(tc)) return false;
    if (!akaEnabled && redSet.has(tc)) return false;
    return true;
  };
  const canTake = (tc: string): boolean => {
    const b = baseTileCode(tc);
    if ((usedBase[b] ?? 0) >= 4) return false;
    if (redSet.has(tc)) {
      return akaEnabled && (usedRed[tc] ?? 0) < 1;
    }
    if (akaEnabled && (b === '5m' || b === '5p' || b === '5s') && !(mode === '3p' && b === '5m')) {
      const redKey = `${b}r`;
      const plainUsed = (usedBase[b] ?? 0) - (usedRed[redKey] ?? 0);
      if (plainUsed >= 3) return false;
    }
    return true;
  };

  const candidates: string[] = [];
  if (isLegalForMode(det.tile)) candidates.push(det.tile);
  if (det.tile && redSet.has(det.tile)) {
    const plain = baseTileCode(det.tile);
    if (isLegalForMode(plain)) candidates.push(plain);
  }
  if (isLegalForMode(det.altTile)) candidates.push(det.altTile);

  for (const cand of candidates) {
    if (canTake(cand)) {
      const b = baseTileCode(cand);
      usedBase[b] = (usedBase[b] ?? 0) + 1;
      if (redSet.has(cand)) usedRed[cand] = (usedRed[cand] ?? 0) + 1;
      return cand;
    }
  }
  return null;
}

/**
 * Given a left-to-right ordered hand detection sequence, detect whether the
 * rightmost tile is physically separated (tsumo gap) or if there are 14 tiles,
 * split into up to 13 concealed hand tiles + optional drawnTile.
 */
export function splitHandAndDrawn(
  handDets: TileDetection[],
): { handDets: TileDetection[]; drawnDet: TileDetection | null } {
  const ordered = [...handDets].sort((a, b) => a.cx - b.cx);
  if (ordered.length === 0) return { handDets: [], drawnDet: null };
  if (ordered.length === 1) return { handDets: ordered, drawnDet: null };

  // Compute median horizontal spacing between adjacent tiles
  const gaps: number[] = [];
  for (let i = 1; i < ordered.length; i++) {
    gaps.push(ordered[i].cx - ordered[i - 1].cx);
  }
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const medGap = sortedGaps[Math.floor(sortedGaps.length / 2)] || 0.05;
  const lastGap = gaps[gaps.length - 1];
  const hasVisibleTsumoGap = lastGap > medGap * 1.32;

  if (ordered.length >= 14) {
    // Keep highest-confidence 14 tiles if noise produced >14 boxes
    const trimmed =
      ordered.length > 14
        ? [...ordered]
            .sort((a, b) => b.score - a.score)
            .slice(0, 14)
            .sort((a, b) => a.cx - b.cx)
        : ordered;
    return {
      handDets: trimmed.slice(0, 13),
      drawnDet: trimmed[13],
    };
  }

  // Fewer than 14 tiles (e.g., 10/11 tiles or 13 tiles with clear gap):
  // If rightmost gap is unmistakably wide and total % 3 === 2 (14, 11, 8, 5, 2), treat rightmost as drawn
  if (hasVisibleTsumoGap && ordered.length % 3 === 2) {
    return {
      handDets: ordered.slice(0, -1),
      drawnDet: ordered[ordered.length - 1],
    };
  }

  return { handDets: ordered, drawnDet: null };
}

/**
 * Populate neutral, minimal-impact filler rivers for Flat Nanikiru (`평면 나니키루`)
 * so that `heroSeat` is on its `self_tsumo` turn at `turnCount`순 (1..15).
 *
 * Priority order for neutral discards (minimizing any artificial tenpai/efficiency bias):
 *   1. Guest winds (객풍패 — neither round wind nor seat wind)
 *   2. Non-dora winds & dragons
 *   3. Non-dora terminals (1/9) not present in hero's hand
 *   4. Remaining non-dora honors / 2,8 tiles / fallback pool
 */
export function buildNeutralFlatRivers(
  snap: ScenarioSnapshot,
  turnCount: number,
): void {
  const pnum = pnumForMode(snap.mode);
  const safeTurn = Math.max(1, Math.min(15, Math.round(turnCount)));
  for (let s = 0; s < pnum; s++) {
    snap.seats[s].river = [];
    snap.seats[s].melds = [];
    snap.seats[s].riichi = false;
    snap.seats[s].doubleRiichi = false;
    snap.seats[s].ippatsu = false;
  }

  // Timeline rule (when no calls):
  // Starting from oya and stepping +1 mod pnum:
  // For hero to be on its `safeTurn`-th draw (after `safeTurn - 1` hero discards):
  //  - Seats BEFORE hero in oya-rotation order have discarded `safeTurn` tiles
  //  - Hero and seats AFTER hero in oya-rotation order have discarded `safeTurn - 1` tiles
  const heroOffset = (snap.heroSeat - snap.oya + pnum) % pnum;
  const targetLen = (seat: number): number => {
    const off = (seat - snap.oya + pnum) % pnum;
    return off < heroOffset ? safeTurn : Math.max(0, safeTurn - 1);
  };

  const totalNeeded = Array.from({ length: pnum }, (_, s) => targetLen(s)).reduce((a, b) => a + b, 0);
  if (totalNeeded === 0) return;

  const { remainingByTile } = computeTileUsage(snap);
  const pool: Record<string, number> = { ...remainingByTile };

  const heroBaseSet = new Set<string>(
    [...snap.seats[snap.heroSeat].hand, snap.turn.drawnTile].filter(Boolean).map((t) => baseTileCode(t!)),
  );
  const doraBaseSet = new Set<string>(snap.doraIndicators.map(doraFromIndicator));
  const redSet = snap.mode === '3p' ? RED_TILES_3P : RED_TILES_4P;
  const validList = (snap.mode === '3p' ? TILE_ORDER_3P : TILE_ORDER).filter((t) => !redSet.has(t));

  const roundWind = snap.bakaze;
  const heroWind = WIND_CODES[heroOffset % 4];
  const guestWinds = WIND_CODES.filter((w) => w !== roundWind && w !== heroWind && !(snap.mode === '3p' && w === 'N'));

  const pickForSeat = (seat: number, stepIdx: number): string | null => {
    const seatWind = WIND_CODES[((seat - snap.oya + pnum) % pnum) % 4];
    const scoreTile = (tc: string): number => {
      const b = baseTileCode(tc);
      let priority = 50;
      if (guestWinds.includes(b as WindCode) && b !== seatWind) priority = 1;
      else if ((b === 'E' || b === 'S' || b === 'W' || b === 'N') && b !== seatWind && b !== roundWind) priority = 5;
      else if (b === 'P' || b === 'F' || b === 'C') priority = 12;
      else if (b === 'E' || b === 'S' || b === 'W' || b === 'N') priority = 16;
      else if (/^[19][mps]$/.test(b)) priority = 24;
      else if (/^[28][mps]$/.test(b)) priority = 36;
      else priority = 55;

      // Avoid dora & tiles in hero's hand whenever possible
      if (doraBaseSet.has(b)) priority += 40;
      if (heroBaseSet.has(b)) priority += 30;
      // In 3p avoid discarding N (would normally be Kita)
      if (snap.mode === '3p' && b === 'N') priority += 80;
      // Mild variety across turns so rivers look natural
      priority += ((seat * 3 + stepIdx * 5 + tc.charCodeAt(0)) % 7) * 0.1;
      return priority;
    };

    let bestTile: string | null = null;
    let bestScore = Infinity;
    for (const tc of validList) {
      if ((pool[tc] ?? 0) <= 0) continue;
      const sc = scoreTile(tc);
      if (sc < bestScore) {
        bestScore = sc;
        bestTile = tc;
      }
    }
    if (bestTile) {
      pool[bestTile] = Math.max(0, (pool[bestTile] ?? 0) - 1);
    }
    return bestTile;
  };

  // Fill round-robin from oya to mimic natural turn order
  for (let turn = 0; turn < safeTurn; turn++) {
    for (let off = 0; off < pnum; off++) {
      const seat = (snap.oya + off) % pnum;
      if (snap.seats[seat].river.length >= targetLen(seat)) continue;
      const tile = pickForSeat(seat, turn);
      if (!tile) continue;
      snap.seats[seat].river.push({
        id: nextScenarioId('rv'),
        tile,
        tsumogiri: turn >= 2 && (turn + seat) % 2 === 1,
        riichi: false,
      });
    }
  }
}

function makeBaseSnapshot(opts: {
  mode: '4p' | '3p';
  roundType: 1 | 2 | 3;
  bakaze: WindCode;
  kyoku: number;
  honba?: number;
  heroWindIdx: number;
  akaEnabled?: boolean;
  sourceLabel?: string;
}): ScenarioSnapshot {
  const snap = createBlankScenario(opts.mode);
  const pnum = pnumForMode(opts.mode);
  snap.roundType = opts.roundType;
  snap.akaEnabled = opts.akaEnabled ?? true;
  snap.bakaze = opts.bakaze;
  snap.kyoku = Math.max(1, Math.min(pnum, opts.kyoku));
  snap.honba = Math.max(0, Math.min(99, Math.trunc(opts.honba ?? 0)));
  snap.heroSeat = 0;
  // heroWindIdx = (heroSeat - oya + pnum) % pnum => oya = (heroSeat - heroWindIdx + pnum) % pnum
  const clampedWind = Math.max(0, Math.min(pnum - 1, opts.heroWindIdx));
  snap.oya = (snap.heroSeat - clampedWind + pnum) % pnum;
  snap.sourceLabel = opts.sourceLabel || '사진 인식 국면';
  return snap;
}

/**
 * Build a complete Flat Nanikiru (`평면 나니키루`) scenario from hand + dora detections.
 */
export function buildFlatScenarioFromDetections(
  handDetections: TileDetection[],
  doraDetections: TileDetection[],
  opts: FlatPhotoBuildOptions,
): PhotoScenarioBuildResult {
  const snap = makeBaseSnapshot(opts);
  const akaEnabled = snap.akaEnabled;
  const usedBase: Record<string, number> = {};
  const usedRed: Record<string, number> = {};
  const lowConfSlots: LowConfidenceSlot[] = [];
  const warnings: string[] = [];

  // 1. Dora indicator(s) — pick up to 5 highest-confidence tiles inside dora ROI
  const doraCandidates = doraDetections
    .filter((d) => d.tile)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .sort((a, b) => a.cx - b.cx);

  snap.doraIndicators = [];
  for (const det of doraCandidates) {
    const resolved = resolvePhysicalTile(det, usedBase, usedRed, snap.mode, akaEnabled);
    if (!resolved) continue;
    det.role = 'dora';
    const idx = snap.doraIndicators.length;
    snap.doraIndicators.push(resolved);
    if (det.score < LOW_CONF_THRESHOLD) {
      lowConfSlots.push({
        area: 'dora',
        index: idx,
        tile: resolved,
        score: det.score,
        altTile: det.altTile,
      });
    }
  }
  if (snap.doraIndicators.length === 0) {
    warnings.push('도라표시패가 인식되지 않았습니다. 보드 중앙에서 직접 선택해 주세요.');
  }

  // 2. Hand + Drawn tile — filter to main horizontal band if noise exists inside hand ROI
  const validHand = handDetections.filter((d) => d.tile);
  const { handDets, drawnDet } = splitHandAndDrawn(validHand);

  const heroSeat = snap.seats[snap.heroSeat];
  heroSeat.hand = [];
  const handWithScore: Array<{ tile: string; score: number; altTile?: string | null }> = [];
  for (const det of handDets) {
    const resolved = resolvePhysicalTile(det, usedBase, usedRed, snap.mode, akaEnabled);
    if (!resolved) continue;
    det.role = 'hand';
    handWithScore.push({ tile: resolved, score: det.score, altTile: det.altTile });
  }
  // Keep hand sorted in standard mahjong order while tracking low-confidence indices
  const sortedTiles = sortMjaiTiles(handWithScore.map((x) => x.tile));
  heroSeat.hand = sortedTiles;
  // Map low-confidence items onto sorted indices
  const remainingLow = handWithScore.filter((x) => x.score < LOW_CONF_THRESHOLD);
  const usedIdx = new Set<number>();
  for (const low of remainingLow) {
    const idx = sortedTiles.findIndex((t, i) => t === low.tile && !usedIdx.has(i));
    if (idx >= 0) {
      usedIdx.add(idx);
      lowConfSlots.push({
        area: 'hand',
        seat: snap.heroSeat,
        index: idx,
        tile: low.tile,
        score: low.score,
        altTile: low.altTile,
      });
    }
  }

  snap.turn.kind = 'self_tsumo';
  snap.turn.drawnTile = null;
  if (drawnDet) {
    const resolved = resolvePhysicalTile(drawnDet, usedBase, usedRed, snap.mode, akaEnabled);
    if (resolved) {
      drawnDet.role = 'drawn';
      snap.turn.drawnTile = resolved;
      if (drawnDet.score < LOW_CONF_THRESHOLD) {
        lowConfSlots.push({
          area: 'drawn',
          seat: snap.heroSeat,
          index: 0,
          tile: resolved,
          score: drawnDet.score,
          altTile: drawnDet.altTile,
        });
      }
    }
  }

  if (heroSeat.hand.length < 13) {
    warnings.push(`손패가 ${heroSeat.hand.length}장 인식되었습니다. 부족한 패를 사진 보면서 채워주세요.`);
  }

  // 3. Neutral minimal-impact filler rivers for the requested turn
  buildNeutralFlatRivers(snap, opts.turnCount);

  return {
    snapshot: snap,
    detections: [...handDetections, ...doraDetections],
    lowConfSlots,
    handCount: heroSeat.hand.length,
    hasDrawn: Boolean(snap.turn.drawnTile),
    doraCount: snap.doraIndicators.length,
    riverTileCount: snap.seats.reduce((s, st) => s + st.river.length, 0),
    warnings,
  };
}

/**
 * Build a 3D Offline Table (`입체 나니키루`) scenario from full-table + detail detections.
 */
export function buildTableScenarioFromDetections(
  detections: TileDetection[],
  opts: TablePhotoBuildOptions,
): PhotoScenarioBuildResult {
  const snap = makeBaseSnapshot(opts);
  const pnum = pnumForMode(snap.mode);
  const akaEnabled = snap.akaEnabled;
  const usedBase: Record<string, number> = {};
  const usedRed: Record<string, number> = {};
  const lowConfSlots: LowConfidenceSlot[] = [];
  const warnings: string[] = [];

  const valid = detections.filter((d) => d.tile);
  const highConfValid = valid.filter((d) => d.score >= LOW_CONF_THRESHOLD);
  if (valid.length < 4 || highConfValid.length < 2) {
    warnings.push(
      '마작 국면(손패) 사진이 아니거나 패가 너무 작아 인식되지 않았습니다. 평면 나니키루에서 영역을 직접 지정하거나 다른 사진을 사용해 주세요.',
    );
    return {
      snapshot: snap,
      detections,
      lowConfSlots,
      handCount: 0,
      hasDrawn: false,
      doraCount: 0,
      riverTileCount: 0,
      isLikelyNonMahjong: true,
      warnings,
    };
  }

  // 1. Identify the foreground hand row:
  //    Find the horizontal band with the strongest combination of tile count, width span,
  //    larger apparent tile height, and lower vertical position.
  const heights = valid.map((d) => d.h).sort((a, b) => a - b);
  const p70H = heights[Math.floor(heights.length * 0.7)] || 0.08;
  let handCluster: TileDetection[] = [];
  let bestScore = -1;

  for (const anchor of valid) {
    const tol = Math.max(anchor.h * 0.54, p70H * 0.52, 0.032);
    const band = valid.filter((d) => Math.abs(d.cy - anchor.cy) <= tol);
    if (band.length < 3) continue;
    const xs = band.map((d) => d.cx);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const avgY = band.reduce((s, d) => s + d.cy, 0) / band.length;
    const avgH = band.reduce((s, d) => s + d.h, 0) / band.length;
    const score =
      Math.min(15, band.length) * 2.2 +
      spanX * 10.0 +
      avgH * 36.0 +
      (avgY >= 0.45 ? avgY * 6.5 : avgY * 1.5);
    if (score > bestScore) {
      bestScore = score;
      handCluster = band;
    }
  }

  const handSet = new Set(handCluster);
  const { handDets, drawnDet } = splitHandAndDrawn(handCluster);

  const heroSeat = snap.seats[snap.heroSeat];
  heroSeat.hand = [];
  const handWithScore: Array<{ tile: string; score: number; altTile?: string | null }> = [];
  for (const det of handDets) {
    const resolved = resolvePhysicalTile(det, usedBase, usedRed, snap.mode, akaEnabled);
    if (!resolved) continue;
    det.role = 'hand';
    handWithScore.push({ tile: resolved, score: det.score, altTile: det.altTile });
  }
  const sortedTiles = sortMjaiTiles(handWithScore.map((x) => x.tile));
  heroSeat.hand = sortedTiles;
  const remainingLow = handWithScore.filter((x) => x.score < LOW_CONF_THRESHOLD);
  const usedIdx = new Set<number>();
  for (const low of remainingLow) {
    const idx = sortedTiles.findIndex((t, i) => t === low.tile && !usedIdx.has(i));
    if (idx >= 0) {
      usedIdx.add(idx);
      lowConfSlots.push({
        area: 'hand',
        seat: snap.heroSeat,
        index: idx,
        tile: low.tile,
        score: low.score,
        altTile: low.altTile,
      });
    }
  }

  snap.turn.kind = 'self_tsumo';
  snap.turn.drawnTile = null;
  if (drawnDet) {
    const resolved = resolvePhysicalTile(drawnDet, usedBase, usedRed, snap.mode, akaEnabled);
    if (resolved) {
      drawnDet.role = 'drawn';
      snap.turn.drawnTile = resolved;
      if (drawnDet.score < LOW_CONF_THRESHOLD) {
        lowConfSlots.push({
          area: 'drawn',
          seat: snap.heroSeat,
          index: 0,
          tile: resolved,
          score: drawnDet.score,
          altTile: drawnDet.altTile,
        });
      }
    }
  }

  // 2. Partition remaining table tiles above the hand band into seat rivers + potential dora
  const handMinY = handCluster.length ? Math.min(...handCluster.map((d) => d.y)) : 0.65;
  const tableDets = valid.filter((d) => !handSet.has(d) && d.cy < handMinY - 0.015 && d.score >= 0.36);

  if (tableDets.length > 0) {
    // Compute table center from bounding box of detected table tiles
    const minX = Math.min(...tableDets.map((d) => d.cx));
    const maxX = Math.max(...tableDets.map((d) => d.cx));
    const minY = Math.min(...tableDets.map((d) => d.cy));
    const maxY = Math.max(...tableDets.map((d) => d.cy));
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const spanX = Math.max(0.18, maxX - minX);
    const spanY = Math.max(0.12, maxY - minY);

    // If there are only 1-2 isolated tiles above the hand (like a flat photo opened in 3D mode),
    // treat them as dora indicator(s) rather than rivers!
    if (tableDets.length <= 2) {
      for (const det of [...tableDets].sort((a, b) => a.cx - b.cx)) {
        const resolved = resolvePhysicalTile(det, usedBase, usedRed, snap.mode, akaEnabled);
        if (!resolved) continue;
        det.role = 'dora';
        snap.doraIndicators.push(resolved);
      }
    } else {
      // Bucket detections into 4 compass quadrants around the table center
      const buckets: Record<number, TileDetection[]> = { 0: [], 1: [], 2: [], 3: [] };
      for (const det of tableDets) {
        const nx = (det.cx - centerX) / (spanX * 0.5);
        const ny = (det.cy - centerY) / (spanY * 0.5);
        if (Math.abs(ny) >= Math.abs(nx)) {
          if (ny >= 0) {
            buckets[0].push(det); // hero (bottom)
          } else {
            buckets[pnum === 3 ? 2 : 2].push(det); // toimen (top)
          }
        } else {
          if (nx >= 0) {
            buckets[1].push(det); // shimo (right)
          } else {
            buckets[pnum === 3 ? 2 : 3].push(det); // kami (left)
          }
        }
      }

      // Sort each river in natural discard order
      const sortRiver = (seatIdx: number, list: TileDetection[]): TileDetection[] => {
        if (seatIdx === 0) {
          // Hero: top-to-bottom rows, left-to-right within row
          return [...list].sort((a, b) => (Math.abs(a.cy - b.cy) > 0.035 ? a.cy - b.cy : a.cx - b.cx));
        }
        if (seatIdx === 1) {
          // Shimo (right): left-to-right columns, bottom-to-top within column
          return [...list].sort((a, b) => (Math.abs(a.cx - b.cx) > 0.04 ? a.cx - b.cx : b.cy - a.cy));
        }
        if (seatIdx === 2 && pnum === 4) {
          // Toimen (top): bottom-to-top rows, right-to-left within row
          return [...list].sort((a, b) => (Math.abs(a.cy - b.cy) > 0.035 ? b.cy - a.cy : b.cx - a.cx));
        }
        // Kami (left): right-to-left columns, top-to-bottom within column
        return [...list].sort((a, b) => (Math.abs(a.cx - b.cx) > 0.04 ? b.cx - a.cx : a.cy - b.cy));
      };

      const roleForSeat = (s: number): TileDetection['role'] =>
        s === 0 ? 'river_hero' : s === 1 ? 'river_shimo' : s === 2 && pnum === 4 ? 'river_toimen' : 'river_kami';

      for (let s = 0; s < pnum; s++) {
        const sorted = sortRiver(s, buckets[s] ?? []);
        for (const det of sorted) {
          const resolved = resolvePhysicalTile(det, usedBase, usedRed, snap.mode, akaEnabled);
          if (!resolved) continue;
          det.role = roleForSeat(s);
          const idx = snap.seats[s].river.length;
          snap.seats[s].river.push({
            id: nextScenarioId('rv'),
            tile: resolved,
            tsumogiri: false,
            riichi: false,
          });
          if (det.score < LOW_CONF_THRESHOLD) {
            lowConfSlots.push({
              area: 'river',
              seat: s,
              index: idx,
              tile: resolved,
              score: det.score,
              altTile: det.altTile,
            });
          }
        }
      }
    }
  }

  if (heroSeat.hand.length < 13) {
    warnings.push(`손패가 ${heroSeat.hand.length}장 인식되었습니다. 사진과 비교해 부족한 패를 보정해 주세요.`);
  }
  if (snap.doraIndicators.length === 0) {
    warnings.push('도라표시패는 사진과 비교해 중앙 패널에서 1장 이상 지정해 주세요.');
  }

  return {
    snapshot: snap,
    detections,
    lowConfSlots,
    handCount: heroSeat.hand.length,
    hasDrawn: Boolean(snap.turn.drawnTile),
    doraCount: snap.doraIndicators.length,
    riverTileCount: snap.seats.reduce((s, st) => s + st.river.length, 0),
    warnings,
  };
}
