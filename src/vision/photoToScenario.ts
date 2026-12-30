/**
 * Convert Mahjong-YOLO detections into a valid, editable `ScenarioSnapshot`.
 *
 * Supports two workflows:
 *  1. Flat Nanikiru (`평면 나니키루`): hand + optional open melds + dora recognition
 *     with automatic minimal-impact filler rivers (guest winds -> non-dora dragons ->
 *     non-dora terminals) at the chosen turn (1..18순).
 *  2. 3D Offline Table (`입체 나니키루`): foreground hand clustering (isolated from
 *     left-edge opponent melds), right-side hero meld extraction (Chi/Pon/Daiminkan/Ankan
 *     + sideways tile `fromSeat` orientation), outer-perimeter opponent meld extraction,
 *     dynamic `13 - 3k` hand/drawn split, 4-seat river bucketing, 4-copy physical
 *     constraint solving, and non-mahjong/dummy photo detection.
 */

import { sortMjaiTiles, TILE_ORDER, TILE_ORDER_3P } from '../engines/boardEdit.ts';
import {
  createBlankScenario,
  nextScenarioId,
  pnumForMode,
  type MeldType,
  type ScenarioMeld,
  type ScenarioSnapshot,
  type WindCode,
} from '../editor/scenarioTypes.ts';
import { baseTileCode, computeTileUsage, expectedConcealedCount } from '../editor/scenarioValidator.ts';
import type {
  FlatPhotoBuildOptions,
  LowConfidenceSlot,
  PhotoScenarioBuildResult,
  TablePhotoBuildOptions,
  TileDetection,
} from './mahjongYoloTypes.ts';

export const LOW_CONF_THRESHOLD = 0.65;
export const UNKNOWN_RIVER_THRESHOLD = 0.50;

function detBbox(d: TileDetection): { x: number; y: number; w: number; h: number } {
  return { x: d.x, y: d.y, w: d.w, h: d.h };
}

/**
 * Separate isolated face-up dead-wall Dora indicator(s) from central 4-seat rivers.
 * On a real table, the 4 rivers cluster tightly around the center score display, while
 * flipped dora indicator(s) sit isolated (1-2 tiles) out on one of the 4 walls.
 */
export function extractWallDoraCandidates(tableDets: TileDetection[]): {
  doraDets: TileDetection[];
  riverDets: TileDetection[];
} {
  if (tableDets.length <= 2) {
    return {
      doraDets: [...tableDets].sort((a, b) => a.cx - b.cx),
      riverDets: [],
    };
  }

  // Build spatial connected components so a tight river row stays together
  // while an isolated wall-top dora tile stands out clearly.
  const sizes = tableDets.map((d) => Math.max(d.w, d.h));
  const medSize = median(sizes, 0.048);
  const linkRadius = Math.max(medSize * 2.15, 0.085);

  const visited = new Uint8Array(tableDets.length);
  const components: TileDetection[][] = [];
  for (let i = 0; i < tableDets.length; i++) {
    if (visited[i]) continue;
    const comp: TileDetection[] = [];
    const queue = [i];
    visited[i] = 1;
    while (queue.length > 0) {
      const idx = queue.shift()!;
      const cur = tableDets[idx];
      comp.push(cur);
      for (let j = 0; j < tableDets.length; j++) {
        if (visited[j]) continue;
        const other = tableDets[j];
        const dist = Math.hypot(cur.cx - other.cx, cur.cy - other.cy);
        if (dist <= linkRadius) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }
    components.push(comp);
  }

  // Identify the main river cluster(s): components with >= 3 tiles.
  // On very early turns (1-2 discards per seat, no 3-tile cluster yet), only treat a tile
  // as wall-top dora if it sits clearly out on the dead-wall perimeter (far from all other tiles).
  const bigComps = components.filter((c) => c.length >= 3);
  if (bigComps.length === 0) {
    if (tableDets.length < 4) {
      return { doraDets: [], riverDets: tableDets };
    }
    const medX = median(tableDets.map((d) => d.cx), 0.5);
    const medY = median(tableDets.map((d) => d.cy), 0.32);
    const earlyDora: TileDetection[] = [];
    for (const d of tableDets) {
      if (!d.tile || d.score < 0.38) continue;
      const onWallPerimeter = d.cx < 0.24 || d.cx > 0.76 || d.cy < 0.13;
      if (!onWallPerimeter) continue;
      let nearest = Infinity;
      for (const other of tableDets) {
        if (other === d) continue;
        const dist = Math.hypot(d.cx - other.cx, d.cy - other.cy);
        if (dist < nearest) nearest = dist;
      }
      const distMed = Math.hypot(d.cx - medX, d.cy - medY);
      if (nearest >= 0.15 && distMed >= 0.24) {
        earlyDora.push(d);
      }
    }
    const picked = earlyDora.sort((a, b) => b.score - a.score).slice(0, 1);
    const pickedSet = new Set(picked);
    return {
      doraDets: picked,
      riverDets: tableDets.filter((d) => !pickedSet.has(d)),
    };
  }

  const coreTiles = bigComps.flat();
  const coreXs = coreTiles.map((d) => d.cx).sort((a, b) => a - b);
  const coreYs = coreTiles.map((d) => d.cy).sort((a, b) => a - b);
  const coreMinX = coreXs[0];
  const coreMaxX = coreXs[coreXs.length - 1];
  const coreMinY = coreYs[0];
  const coreMaxY = coreYs[coreYs.length - 1];
  const coreCx = median(coreXs, 0.5);
  const coreCy = median(coreYs, 0.35);

  const doraSet = new Set<TileDetection>();
  const isolationThreshold = Math.max(medSize * 2.45, 0.115);

  for (const comp of components) {
    if (comp.length > 2) continue;
    // Measure minimum distance from this small component to any tile in the river core
    let minDistToCore = Infinity;
    for (const d of comp) {
      for (const c of coreTiles) {
        const dist = Math.hypot(d.cx - c.cx, d.cy - c.cy);
        if (dist < minDistToCore) minDistToCore = dist;
      }
    }
    const compCx = comp.reduce((s, d) => s + d.cx, 0) / comp.length;
    const compCy = comp.reduce((s, d) => s + d.cy, 0) / comp.length;
    const outsideCoreBox =
      compCx < coreMinX - medSize * 1.1 ||
      compCx > coreMaxX + medSize * 1.1 ||
      compCy < coreMinY - medSize * 1.1 ||
      compCy > coreMaxY + medSize * 1.1;

    // A wall-top dora indicator is clearly separated from the central river ring
    // and sits outside the river core box (typically on the left/right/top/front dead wall).
    if (minDistToCore >= isolationThreshold && outsideCoreBox) {
      for (const d of comp) {
        if (d.tile && d.score >= 0.34) doraSet.add(d);
      }
    } else if (
      minDistToCore >= isolationThreshold * 1.35 &&
      Math.hypot(compCx - coreCx, compCy - coreCy) >= 0.22
    ) {
      for (const d of comp) {
        if (d.tile && d.score >= 0.38) doraSet.add(d);
      }
    }
  }

  // Cap auto-detected wall dora to at most 2 tiles (preferring highest confidence)
  const doraDets = [...doraSet]
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .sort((a, b) => a.cx - b.cx);
  const keptDora = new Set(doraDets);
  const riverDets = tableDets.filter((d) => !keptDora.has(d));
  return { doraDets, riverDets };
}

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

function median(nums: number[], fallback = 0): number {
  if (!nums.length) return fallback;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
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

function rollbackPhysicalTiles(
  tiles: string[],
  usedBase: Record<string, number>,
  usedRed: Record<string, number>,
  mode: '4p' | '3p',
): void {
  const redSet = mode === '3p' ? RED_TILES_3P : RED_TILES_4P;
  for (const tc of tiles) {
    const b = baseTileCode(tc);
    usedBase[b] = Math.max(0, (usedBase[b] ?? 0) - 1);
    if (redSet.has(tc)) {
      usedRed[tc] = Math.max(0, (usedRed[tc] ?? 0) - 1);
    }
  }
}

interface ParsedMeldCandidate {
  type: MeldType;
  dets: TileDetection[];
  calledIdx: number; // -1 for ankan
  fromSeat?: number;
}

/**
 * Determine which tile index (if any) in a horizontal or vertical meld block
 * is rotated sideways relative to the block's upright tiles.
 */
function findSidewaysIndex(
  dets: TileDetection[],
  orientation: 'horizontal' | 'vertical',
  refAspect?: number,
): number {
  const ratios = dets.map((d) =>
    orientation === 'horizontal'
      ? d.w / Math.max(0.001, d.h)
      : d.h / Math.max(0.001, d.w),
  );
  const baseRatio = refAspect && refAspect > 0 ? refAspect : median(ratios, 1);
  let bestIdx = -1;
  let bestRel = 1.28; // Must be clearly wider/taller than upright tiles (handles portrait/oblique tilt)
  for (let i = 0; i < ratios.length; i++) {
    const rel = ratios[i] / Math.max(0.1, baseRatio);
    if (rel > bestRel) {
      bestRel = rel;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function fromSeatFromSidewaysIdx(
  callerSeat: number,
  pnum: 3 | 4,
  len: number,
  sideIdx: number,
): number {
  const kami = (callerSeat + pnum - 1) % pnum;
  const shimo = (callerSeat + 1) % pnum;
  const toimen = pnum === 4 ? (callerSeat + 2) % 4 : kami;
  if (sideIdx < 0) return kami;
  if (sideIdx === 0) return kami;
  if (sideIdx === len - 1) return shimo;
  return toimen;
}

/**
 * Check if 3 or 4 ordered detections form a legal Riichi Mahjong meld
 * (Pon, Chi, Daiminkan, or Ankan).
 */
export function classifyMeldDetections(
  dets: TileDetection[],
  opts: {
    callerSeat: number;
    mode: '4p' | '3p';
    orientation: 'horizontal' | 'vertical';
    refAspect?: number;
  },
): ParsedMeldCandidate | null {
  const n = dets.length;
  if (n !== 3 && n !== 4) return null;
  const bases = dets.map((d) => (d.tile ? baseTileCode(d.tile) : ''));
  if (bases.some((b) => !b)) return null;
  const pnum = pnumForMode(opts.mode);

  // 4 identical tiles -> Daiminkan (if a sideways tile is present) or Ankan
  if (n === 4 && bases.every((b) => b === bases[0])) {
    const sideIdx = findSidewaysIndex(dets, opts.orientation, opts.refAspect);
    if (sideIdx >= 0) {
      return {
        type: 'daiminkan',
        dets,
        calledIdx: sideIdx,
        fromSeat: fromSeatFromSidewaysIdx(opts.callerSeat, pnum, 4, sideIdx),
      };
    }
    return {
      type: 'ankan',
      dets,
      calledIdx: -1,
    };
  }

  // 3 identical tiles -> Pon
  if (n === 3 && bases[0] === bases[1] && bases[1] === bases[2]) {
    const sideIdx = findSidewaysIndex(dets, opts.orientation, opts.refAspect);
    const calledIdx = sideIdx >= 0 ? sideIdx : 0;
    return {
      type: 'pon',
      dets,
      calledIdx,
      fromSeat: fromSeatFromSidewaysIdx(opts.callerSeat, pnum, 3, sideIdx),
    };
  }

  // 3 sequential same-suit tiles (4P only) -> Chi (always from kami)
  if (n === 3 && opts.mode === '4p' && bases.every((b) => /^[1-9][mps]$/.test(b))) {
    const suit = bases[0][1];
    if (bases.every((b) => b[1] === suit)) {
      const nums = bases.map((b) => Number(b[0])).sort((a, b) => a - b);
      if (nums[1] === nums[0] + 1 && nums[2] === nums[1] + 1) {
        const sideIdx = findSidewaysIndex(dets, opts.orientation, opts.refAspect);
        const calledIdx = sideIdx >= 0 ? sideIdx : 0;
        return {
          type: 'chi',
          dets,
          calledIdx,
          fromSeat: (opts.callerSeat + pnum - 1) % pnum,
        };
      }
    }
  }

  return null;
}

/**
 * Greedily partition an ordered slice of detections (e.g. 3, 4, 6, 7 tiles in a meld zone)
 * into valid 4-tile (Kan) and 3-tile (Pon/Chi) melds.
 */
function parseMeldSequence(
  ordered: TileDetection[],
  opts: {
    callerSeat: number;
    mode: '4p' | '3p';
    orientation: 'horizontal' | 'vertical';
    refAspect?: number;
  },
): ParsedMeldCandidate[] {
  const found: ParsedMeldCandidate[] = [];
  let i = 0;
  while (i + 3 <= ordered.length) {
    // Try 4-tile Kan first
    if (i + 4 <= ordered.length) {
      const kan = classifyMeldDetections(ordered.slice(i, i + 4), opts);
      if (kan) {
        found.push(kan);
        i += 4;
        continue;
      }
    }
    const tri = classifyMeldDetections(ordered.slice(i, i + 3), opts);
    if (tri) {
      found.push(tri);
      i += 3;
      continue;
    }
    i += 1;
  }
  return found;
}

function commitParsedMeld(
  cand: ParsedMeldCandidate,
  usedBase: Record<string, number>,
  usedRed: Record<string, number>,
  mode: '4p' | '3p',
  akaEnabled: boolean,
): ScenarioMeld | null {
  const resolved: string[] = [];
  for (const d of cand.dets) {
    const tc = resolvePhysicalTile(d, usedBase, usedRed, mode, akaEnabled);
    if (!tc) {
      rollbackPhysicalTiles(resolved, usedBase, usedRed, mode);
      return null;
    }
    resolved.push(tc);
  }

  for (const d of cand.dets) {
    d.role = 'meld';
  }

  if (cand.type === 'ankan') {
    return {
      id: nextScenarioId('ml'),
      type: 'ankan',
      tiles: sortMjaiTiles(resolved),
      consumed: sortMjaiTiles(resolved),
    };
  }

  const calledIdx = Math.max(0, Math.min(resolved.length - 1, cand.calledIdx));
  const called = resolved[calledIdx];
  const consumed = resolved.filter((_, idx) => idx !== calledIdx);
  return {
    id: nextScenarioId('ml'),
    type: cand.type,
    tiles: sortMjaiTiles(resolved),
    called,
    consumed: sortMjaiTiles(consumed),
    fromSeat: cand.fromSeat,
  };
}

/**
 * Split a foreground horizontal band into contiguous left-to-right runs whenever
 * there is a clear gap (> 1.95x median step) between adjacent tiles, then separate:
 *  - Main concealed hand cluster
 *  - Optional single rightmost drawnTile
 *  - Right-side hero meld groups (3–4 tile Pon/Chi/Kan separated by a clear gap)
 */
export function separateHeroHandAndMelds(
  bandDets: TileDetection[],
  extraRightDets: TileDetection[],
  opts: { mode: '4p' | '3p'; heroSeat: number },
): {
  concealedBand: TileDetection[];
  heroMeldCandidates: ParsedMeldCandidate[];
  consumedByMeld: Set<TileDetection>;
} {
  const ordered = [...bandDets].sort((a, b) => a.cx - b.cx);
  if (ordered.length < 4) {
    return { concealedBand: ordered, heroMeldCandidates: [], consumedByMeld: new Set() };
  }

  const widths = ordered.map((d) => d.w);
  const heights = ordered.map((d) => d.h);
  const medW = median(widths, 0.055);
  const medH = median(heights, 0.09);
  const rowAspect = median(
    ordered.map((d) => d.w / Math.max(0.001, d.h)),
    0.7,
  );

  // Compute typical adjacent tile step (ignore outlier gaps)
  const rawSteps: number[] = [];
  for (let i = 1; i < ordered.length; i++) {
    const dx = ordered[i].cx - ordered[i - 1].cx;
    if (dx > medW * 0.45 && dx < medW * 2.2) rawSteps.push(dx);
  }
  const medStep = median(rawSteps, medW * 1.05);
  const splitGap = Math.max(medStep * 1.85, medW * 1.75);

  // Split band into contiguous horizontal groups
  const groups: TileDetection[][] = [];
  let cur: TileDetection[] = [ordered[0]];
  for (let i = 1; i < ordered.length; i++) {
    const dx = ordered[i].cx - ordered[i - 1].cx;
    if (dx > splitGap) {
      groups.push(cur);
      cur = [ordered[i]];
    } else {
      cur.push(ordered[i]);
    }
  }
  groups.push(cur);

  // Pick the main concealed hand group (largest group not stuck on extreme left edge x < 0.12)
  let mainIdx = 0;
  let bestMainScore = -1;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const avgX = g.reduce((s, d) => s + d.cx, 0) / g.length;
    const leftEdgePenalty = avgX < 0.12 && g.length <= 4 ? -20 : 0;
    const sc = g.length * 3 + (avgX >= 0.15 && avgX <= 0.8 ? 4 : 0) + leftEdgePenalty;
    if (sc > bestMainScore) {
      bestMainScore = sc;
      mainIdx = i;
    }
  }

  const mainGroup = [...groups[mainIdx]];
  const mainMaxX = Math.max(...mainGroup.map((d) => d.cx));
  const mainAvgY = mainGroup.reduce((s, d) => s + d.cy, 0) / mainGroup.length;
  const heroMeldCandidates: ParsedMeldCandidate[] = [];
  const consumedByMeld = new Set<TileDetection>();

  // Inspect groups to the right of mainGroup (plus any extra lower-right tiles such as 07_fun's 3rd S tile)
  const rightPool: TileDetection[] = [];
  for (let i = mainIdx + 1; i < groups.length; i++) {
    const g = groups[i];
    // A single tile right after mainGroup (gap < 3.4x medStep) is a drawn tile, NOT a meld!
    if (
      i === mainIdx + 1 &&
      g.length === 1 &&
      g[0].cx - mainMaxX <= Math.max(medStep * 3.4, medW * 3.2) &&
      mainGroup.length <= 13
    ) {
      mainGroup.push(g[0]);
      continue;
    }
    rightPool.push(...g);
  }

  // Pull in any extra nearby right-side detections that were slightly below/above the main hand y band
  const existingSet = new Set([...mainGroup, ...rightPool]);
  const rightMinX = rightPool.length
    ? Math.min(...rightPool.map((d) => d.cx)) - medStep * 1.4
    : mainMaxX + medStep * 1.4;
  for (const d of extraRightDets) {
    if (existingSet.has(d)) continue;
    if (
      d.cx >= rightMinX &&
      d.cy >= mainAvgY - medH * 1.1 &&
      d.cy <= mainAvgY + medH * 1.7
    ) {
      rightPool.push(d);
      existingSet.add(d);
    }
  }

  if (rightPool.length >= 3) {
    const rightOrdered = [...rightPool].sort((a, b) => a.cx - b.cx);
    // Sub-group rightPool by horizontal/vertical gaps so separate melds stay clean
    const subGroups: TileDetection[][] = [];
    let sg: TileDetection[] = [rightOrdered[0]];
    for (let i = 1; i < rightOrdered.length; i++) {
      const prev = rightOrdered[i - 1];
      const curr = rightOrdered[i];
      if (curr.cx - prev.cx > splitGap * 1.15 || Math.abs(curr.cy - prev.cy) > medH * 1.2) {
        subGroups.push(sg);
        sg = [curr];
      } else {
        sg.push(curr);
      }
    }
    subGroups.push(sg);

    for (const grp of subGroups) {
      if (heroMeldCandidates.length >= 4) break;
      const melds = parseMeldSequence(grp, {
        callerSeat: opts.heroSeat,
        mode: opts.mode,
        orientation: 'horizontal',
        refAspect: rowAspect,
      });
      for (const m of melds) {
        if (heroMeldCandidates.length >= 4) break;
        heroMeldCandidates.push(m);
        for (const d of m.dets) consumedByMeld.add(d);
      }
    }
  }

  // If no gap-separated melds were found, check if the tail of mainGroup itself has a
  // sideways tile inside a valid 3/4-tile meld (e.g. tightly packed flat photo with open pon/chi!)
  if (heroMeldCandidates.length === 0 && mainGroup.length >= 6) {
    const sideIdx = findSidewaysIndex(mainGroup, 'horizontal', rowAspect);
    if (sideIdx >= mainGroup.length - 4) {
      // Check trailing 4 then trailing 3 tiles
      const trySizes = [4, 3];
      for (const sz of trySizes) {
        if (mainGroup.length - sz < 1) continue;
        const tail = mainGroup.slice(mainGroup.length - sz);
        const cand = classifyMeldDetections(tail, {
          callerSeat: opts.heroSeat,
          mode: opts.mode,
          orientation: 'horizontal',
          refAspect: rowAspect,
        });
        if (cand && cand.type !== 'ankan') {
          heroMeldCandidates.push(cand);
          for (const d of cand.dets) consumedByMeld.add(d);
          mainGroup.splice(mainGroup.length - sz, sz);
          break;
        }
      }
    }
  }

  return {
    concealedBand: mainGroup.filter((d) => !consumedByMeld.has(d)),
    heroMeldCandidates,
    consumedByMeld,
  };
}

/**
 * Extract opponent open melds located on the outer table perimeter edges
 * (left edge = kami, right edge = shimo, top-left edge = toimen in 4P).
 */
function extractOpponentPerimeterMelds(
  tableDets: TileDetection[],
  opts: { mode: '4p' | '3p'; heroSeat: number },
): {
  bySeat: Map<number, ParsedMeldCandidate[]>;
  consumed: Set<TileDetection>;
} {
  const pnum = pnumForMode(opts.mode);
  const shimoSeat = (opts.heroSeat + 1) % pnum;
  const kamiSeat = (opts.heroSeat + pnum - 1) % pnum;
  const toimenSeat = pnum === 4 ? (opts.heroSeat + 2) % 4 : -1;

  const bySeat = new Map<number, ParsedMeldCandidate[]>();
  const consumed = new Set<TileDetection>();
  if (tableDets.length < 3) return { bySeat, consumed };

  const medW = median(tableDets.map((d) => d.w), 0.04);
  const medH = median(tableDets.map((d) => d.h), 0.04);

  const scanVerticalEdge = (seat: number, edgeDets: TileDetection[], sortAsc: boolean) => {
    if (edgeDets.length < 3) return;
    const sorted = [...edgeDets].sort((a, b) => (sortAsc ? a.cy - b.cy : b.cy - a.cy));
    const runs: TileDetection[][] = [];
    let cur: TileDetection[] = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      if (Math.abs(curr.cy - prev.cy) > Math.max(medH * 2.1, 0.07) || Math.abs(curr.cx - prev.cx) > Math.max(medW * 2.0, 0.07)) {
        runs.push(cur);
        cur = [curr];
      } else {
        cur.push(curr);
      }
    }
    runs.push(cur);

    const seatMelds: ParsedMeldCandidate[] = [];
    for (const run of runs) {
      if (run.length < 3 || seatMelds.length >= 4) continue;
      const found = parseMeldSequence(run, {
        callerSeat: seat,
        mode: opts.mode,
        orientation: 'vertical',
      });
      for (const m of found) {
        if (seatMelds.length >= 4) break;
        seatMelds.push(m);
        for (const d of m.dets) consumed.add(d);
      }
    }
    if (seatMelds.length) bySeat.set(seat, seatMelds);
  };

  // Kami (leftmost perimeter: x <= 0.14)
  scanVerticalEdge(
    kamiSeat,
    tableDets.filter((d) => d.cx <= 0.14),
    true,
  );

  // Shimo (rightmost perimeter: x >= 0.86)
  scanVerticalEdge(
    shimoSeat,
    tableDets.filter((d) => !consumed.has(d) && d.cx >= 0.86),
    false,
  );

  // Toimen (top-left perimeter in 4P: y <= 0.14 and x <= 0.45)
  if (toimenSeat >= 0) {
    const topEdge = tableDets
      .filter((d) => !consumed.has(d) && d.cy <= 0.14 && d.cx <= 0.45)
      .sort((a, b) => b.cx - a.cx);
    if (topEdge.length >= 3) {
      const found = parseMeldSequence(topEdge, {
        callerSeat: toimenSeat,
        mode: opts.mode,
        orientation: 'horizontal',
      });
      if (found.length) {
        const capped = found.slice(0, 4);
        bySeat.set(toimenSeat, capped);
        for (const m of capped) {
          for (const d of m.dets) consumed.add(d);
        }
      }
    }
  }

  return { bySeat, consumed };
}

/**
 * Given a left-to-right ordered hand detection sequence and expected concealed count
 * (`13 - 3 * meldsCount`), split into up to `expectedHand` concealed hand tiles +
 * optional `drawnTile`.
 */
export function splitHandAndDrawn(
  handDets: TileDetection[],
  expectedHand = 13,
): { handDets: TileDetection[]; drawnDet: TileDetection | null } {
  const ordered = [...handDets].sort((a, b) => a.cx - b.cx);
  if (ordered.length === 0) return { handDets: [], drawnDet: null };
  if (ordered.length === 1) return { handDets: ordered, drawnDet: null };

  const targetFull = expectedHand + 1;
  const gaps: number[] = [];
  for (let i = 1; i < ordered.length; i++) {
    gaps.push(ordered[i].cx - ordered[i - 1].cx);
  }
  const medGap = median(gaps, 0.05);
  const lastGap = gaps[gaps.length - 1];
  const hasVisibleTsumoGap = lastGap > medGap * 1.32;

  if (ordered.length >= targetFull) {
    const trimmed =
      ordered.length > targetFull
        ? [...ordered]
            .sort((a, b) => b.score - a.score)
            .slice(0, targetFull)
            .sort((a, b) => a.cx - b.cx)
        : ordered;
    return {
      handDets: trimmed.slice(0, expectedHand),
      drawnDet: trimmed[expectedHand],
    };
  }

  if (hasVisibleTsumoGap && ordered.length % 3 === 2) {
    return {
      handDets: ordered.slice(0, -1),
      drawnDet: ordered[ordered.length - 1],
    };
  }

  return { handDets: ordered, drawnDet: null };
}

/**
 * Populate minimal-impact filler rivers (preferring guest winds -> non-dora dragons ->
 * non-dora terminals) for Flat Nanikiru (`평면 나니키루`) so `heroSeat` is on its
 * `self_tsumo` turn at `turnCount`순 (1..18). Preserves any hero melds already detected.
 */
export function buildNeutralFlatRivers(
  snap: ScenarioSnapshot,
  turnCount: number,
): void {
  const pnum = pnumForMode(snap.mode);
  const safeTurn = Math.max(1, Math.min(18, Math.round(turnCount)));
  for (let s = 0; s < pnum; s++) {
    snap.seats[s].river = [];
    if (s !== snap.heroSeat) snap.seats[s].melds = [];
    snap.seats[s].riichi = false;
    snap.seats[s].doubleRiichi = false;
    snap.seats[s].ippatsu = false;
  }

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

      if (doraBaseSet.has(b)) priority += 40;
      if (heroBaseSet.has(b)) priority += 30;
      if (snap.mode === '3p' && b === 'N') priority += 80;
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
  const clampedWind = Math.max(0, Math.min(pnum - 1, opts.heroWindIdx));
  snap.oya = (snap.heroSeat - clampedWind + pnum) % pnum;
  snap.sourceLabel = opts.sourceLabel || '사진 인식 국면';
  return snap;
}

/**
 * Link any open meld's `called` tile to an existing matching uncalled discard on
 * `fromSeat`'s river when present (clean timeline fidelity without forcing fake discards).
 */
function linkOpenMeldsToRivers(snap: ScenarioSnapshot): void {
  const pnum = pnumForMode(snap.mode);
  for (let s = 0; s < pnum; s++) {
    for (const m of snap.seats[s].melds) {
      if (m.type === 'ankan' || !m.called || m.fromSeat == null || m.riverTileId) continue;
      const fromRiver = snap.seats[m.fromSeat]?.river;
      if (!fromRiver) continue;
      const match = fromRiver.find((r) => !r.calledByMeldId && r.tile === m.called);
      if (match) {
        match.calledByMeldId = m.id;
        match.calledBySeat = s;
        m.riverTileId = match.id;
      }
    }
  }
}

/**
 * Build a complete Flat Nanikiru (`평면 나니키루`) scenario from hand + dora detections.
 * Also automatically detects open melds if present at the right side of the hand ROI.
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

  // 1. Dora indicator(s)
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
        topCandidates: det.topCandidates,
        bbox: detBbox(det),
      });
    }
  }
  if (snap.doraIndicators.length === 0) {
    warnings.push('도라표시패가 인식되지 않았습니다. 보드 중앙에서 직접 선택해 주세요.');
  }

  // 2. Separate hero open melds (if present at the right side of hand ROI) + concealed hand + drawn
  const validHand = handDetections.filter((d) => d.tile);
  const { concealedBand, heroMeldCandidates } = separateHeroHandAndMelds(validHand, [], {
    mode: snap.mode,
    heroSeat: snap.heroSeat,
  });

  const heroSeat = snap.seats[snap.heroSeat];
  heroSeat.melds = [];
  for (const cand of heroMeldCandidates) {
    const committed = commitParsedMeld(cand, usedBase, usedRed, snap.mode, akaEnabled);
    if (committed) heroSeat.melds.push(committed);
  }

  const expectedHand = expectedConcealedCount(heroSeat.melds.length);
  const { handDets, drawnDet } = splitHandAndDrawn(concealedBand, expectedHand);

  heroSeat.hand = [];
  const handWithScore: Array<{ det: TileDetection; tile: string; score: number; altTile?: string | null }> = [];
  for (const det of handDets) {
    const resolved = resolvePhysicalTile(det, usedBase, usedRed, snap.mode, akaEnabled);
    if (!resolved) continue;
    det.role = 'hand';
    handWithScore.push({ det, tile: resolved, score: det.score, altTile: det.altTile });
  }
  // Preserve exact left-to-right recognized photo order for 1:1 visual comparison (user can click 정렬 anytime)
  heroSeat.hand = handWithScore.map((x) => x.tile);
  for (let idx = 0; idx < handWithScore.length; idx++) {
    const item = handWithScore[idx];
    if (item.score < LOW_CONF_THRESHOLD) {
      lowConfSlots.push({
        area: 'hand',
        seat: snap.heroSeat,
        index: idx,
        tile: item.tile,
        score: item.score,
        altTile: item.altTile,
        topCandidates: item.det.topCandidates,
        bbox: detBbox(item.det),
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
          topCandidates: drawnDet.topCandidates,
          bbox: detBbox(drawnDet),
        });
      }
    }
  }

  if (heroSeat.hand.length < expectedHand) {
    warnings.push(
      `손패가 ${heroSeat.hand.length}/${expectedHand}장 인식되었습니다. 부족한 패를 사진과 비교해 채워주세요.`,
    );
  }

  // 3. Filler rivers for requested turn (keeps hero melds intact)
  buildNeutralFlatRivers(snap, opts.turnCount);
  // If hero has open melds in flat mode, inject linked called discards on fromSeat rivers so timeline stays valid
  for (const m of heroSeat.melds) {
    if (m.type === 'ankan' || !m.called || m.fromSeat == null) continue;
    const fromRv = snap.seats[m.fromSeat]?.river;
    if (!fromRv) continue;
    const rvId = nextScenarioId('rv');
    fromRv.push({
      id: rvId,
      tile: m.called,
      tsumogiri: false,
      riichi: false,
      calledByMeldId: m.id,
      calledBySeat: snap.heroSeat,
    });
    m.riverTileId = rvId;
  }

  return {
    snapshot: snap,
    detections: [...handDetections, ...doraDetections],
    lowConfSlots,
    handCount: heroSeat.hand.length,
    hasDrawn: Boolean(snap.turn.drawnTile),
    doraCount: snap.doraIndicators.length,
    meldCount: snap.seats.reduce((s, st) => s + st.melds.length, 0),
    riverTileCount: snap.seats.reduce((s, st) => s + st.river.length, 0),
    warnings,
  };
}

/**
 * Build a 3D Offline Table (`입체 나니키루`) scenario from full-table + detail detections,
 * including automatic Hero & Opponent Meld extraction.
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
      meldCount: 0,
      riverTileCount: 0,
      isLikelyNonMahjong: true,
      warnings,
    };
  }

  // 1. Identify foreground horizontal band
  const heights = valid.map((d) => d.h).sort((a, b) => a - b);
  const p70H = heights[Math.floor(heights.length * 0.7)] || 0.08;
  let rawBand: TileDetection[] = [];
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
      rawBand = band;
    }
  }

  // Separate hero's main concealed hand from right-side hero melds (and drop extreme-left kami edge tiles!)
  const rawBandSet = new Set(rawBand);
  const nonBandDets = valid.filter((d) => !rawBandSet.has(d));
  const { concealedBand, heroMeldCandidates, consumedByMeld } = separateHeroHandAndMelds(
    rawBand,
    nonBandDets,
    { mode: snap.mode, heroSeat: snap.heroSeat },
  );

  const heroSeat = snap.seats[snap.heroSeat];
  heroSeat.melds = [];
  for (const cand of heroMeldCandidates) {
    const committed = commitParsedMeld(cand, usedBase, usedRed, snap.mode, akaEnabled);
    if (committed) heroSeat.melds.push(committed);
  }

  const expectedHand = expectedConcealedCount(heroSeat.melds.length);
  const { handDets, drawnDet } = splitHandAndDrawn(concealedBand, expectedHand);
  const handUsedSet = new Set<TileDetection>([...handDets, ...(drawnDet ? [drawnDet] : []), ...consumedByMeld]);

  heroSeat.hand = [];
  const handWithScore: Array<{ det: TileDetection; tile: string; score: number; altTile?: string | null }> = [];
  for (const det of handDets) {
    const resolved = resolvePhysicalTile(det, usedBase, usedRed, snap.mode, akaEnabled);
    if (!resolved) continue;
    det.role = 'hand';
    handWithScore.push({ det, tile: resolved, score: det.score, altTile: det.altTile });
  }
  // Preserve exact left-to-right recognized photo order for 1:1 visual comparison
  heroSeat.hand = handWithScore.map((x) => x.tile);
  for (let idx = 0; idx < handWithScore.length; idx++) {
    const item = handWithScore[idx];
    if (item.score < LOW_CONF_THRESHOLD) {
      lowConfSlots.push({
        area: 'hand',
        seat: snap.heroSeat,
        index: idx,
        tile: item.tile,
        score: item.score,
        altTile: item.altTile,
        topCandidates: item.det.topCandidates,
        bbox: detBbox(item.det),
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
          topCandidates: drawnDet.topCandidates,
          bbox: detBbox(drawnDet),
        });
      }
    }
  }

  // 2. Remaining detections: first extract opponent outer-perimeter melds, then wall-dora & 4-seat rivers
  const remainingAll = detections.filter(
    (d) => !handUsedSet.has(d) && (d.tile ? d.score >= 0.30 : d.score >= 0.34),
  );
  const remainingValid = remainingAll.filter((d) => d.tile && d.score >= 0.34);
  const oppMeldRes = extractOpponentPerimeterMelds(remainingValid, {
    mode: snap.mode,
    heroSeat: snap.heroSeat,
  });
  for (const [seatIdx, cands] of oppMeldRes.bySeat.entries()) {
    for (const cand of cands) {
      const committed = commitParsedMeld(cand, usedBase, usedRed, snap.mode, akaEnabled);
      if (committed) snap.seats[seatIdx].melds.push(committed);
    }
  }

  const handMinY = concealedBand.length ? Math.min(...concealedBand.map((d) => d.y)) : 0.65;
  const tableDets = remainingAll.filter(
    (d) => !oppMeldRes.consumed.has(d) && d.cy < handMinY - 0.015 && d.score >= 0.32,
  );

  if (tableDets.length > 0) {
    const { doraDets, riverDets } = extractWallDoraCandidates(tableDets);

    // Commit wall-top dora indicator(s)
    for (const det of doraDets) {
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
          topCandidates: det.topCandidates,
          bbox: detBbox(det),
        });
      }
    }

    if (riverDets.length > 0) {
      const minX = Math.min(...riverDets.map((d) => d.cx));
      const maxX = Math.max(...riverDets.map((d) => d.cx));
      const minY = Math.min(...riverDets.map((d) => d.cy));
      const maxY = Math.max(...riverDets.map((d) => d.cy));
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      const spanX = Math.max(0.16, maxX - minX);
      const spanY = Math.max(0.11, maxY - minY);

      const canonicalRotForSeat = (seatIdx: number): 0 | 90 | 180 | 270 => {
        if (seatIdx === 0) return 0;
        if (seatIdx === 1) return 90;
        if (seatIdx === 2 && pnum === 4) return 180;
        return 270;
      };

      const buckets: Record<number, TileDetection[]> = { 0: [], 1: [], 2: [], 3: [] };
      for (const det of riverDets) {
        const nx = (det.cx - centerX) / (spanX * 0.5);
        const ny = (det.cy - centerY) / (spanY * 0.5);
        // Use orientation affinity as a gentle tie-breaker near diagonal corners
        const rot = det.detectedRotDeg;
        const margin = Math.abs(Math.abs(ny) - Math.abs(nx));
        let assignedSeat: number;
        if (margin < 0.22 && rot !== undefined) {
          if (rot === 0 && ny > -0.15) assignedSeat = 0;
          else if (rot === 90 && nx > -0.15) assignedSeat = 1;
          else if (rot === 180 && ny < 0.15 && pnum === 4) assignedSeat = 2;
          else if (rot === 270 && nx < 0.15) assignedSeat = pnum === 3 ? 2 : 3;
          else if (Math.abs(ny) >= Math.abs(nx)) assignedSeat = ny >= 0 ? 0 : 2;
          else assignedSeat = nx >= 0 ? 1 : pnum === 3 ? 2 : 3;
        } else if (Math.abs(ny) >= Math.abs(nx)) {
          assignedSeat = ny >= 0 ? 0 : 2;
        } else {
          assignedSeat = nx >= 0 ? 1 : pnum === 3 ? 2 : 3;
        }
        buckets[assignedSeat].push(det);
      }

      const sortRiver = (seatIdx: number, list: TileDetection[]): TileDetection[] => {
        if (seatIdx === 0) {
          return [...list].sort((a, b) => (Math.abs(a.cy - b.cy) > 0.035 ? a.cy - b.cy : a.cx - b.cx));
        }
        if (seatIdx === 1) {
          return [...list].sort((a, b) => (Math.abs(a.cx - b.cx) > 0.04 ? a.cx - b.cx : b.cy - a.cy));
        }
        if (seatIdx === 2 && pnum === 4) {
          return [...list].sort((a, b) => (Math.abs(a.cy - b.cy) > 0.035 ? b.cy - a.cy : b.cx - a.cx));
        }
        return [...list].sort((a, b) => (Math.abs(a.cx - b.cx) > 0.04 ? b.cx - a.cx : a.cy - b.cy));
      };

      const roleForSeat = (s: number): TileDetection['role'] =>
        s === 0 ? 'river_hero' : s === 1 ? 'river_shimo' : s === 2 && pnum === 4 ? 'river_toimen' : 'river_kami';

      for (let s = 0; s < pnum; s++) {
        const sorted = sortRiver(s, buckets[s] ?? []);
        const expectedRot = canonicalRotForSeat(s);
        let riichiAssigned = false;

        for (const det of sorted) {
          const idx = snap.seats[s].river.length;
          // Detect orthogonal sideways tile in opponent/hero river as potential Riichi declaration tile
          const isOrthogonalRot =
            det.detectedRotDeg !== undefined &&
            Math.abs(det.detectedRotDeg - expectedRot) % 180 === 90;
          const aspect = det.w / Math.max(0.001, det.h);
          const sidewaysShape =
            s === 0 || (s === 2 && pnum === 4) ? aspect >= 1.18 : aspect <= 0.85;
          const markRiichi = !riichiAssigned && idx >= 2 && isOrthogonalRot && sidewaysShape;
          if (markRiichi) {
            riichiAssigned = true;
            snap.seats[s].riichi = true;
          }

          // For opponent rivers, place very uncertain/UNKNOWN tiles as explicit `?`
          // so AI synthesis auto-completes them from the remaining wall pool instead of injecting wrong tiles.
          const isOppUncertain =
            s !== snap.heroSeat && (!det.tile || det.isUnknown || det.score < UNKNOWN_RIVER_THRESHOLD);
          if (isOppUncertain) {
            det.role = roleForSeat(s);
            snap.seats[s].river.push({
              id: nextScenarioId('rv'),
              tile: '?',
              unknown: true,
              tsumogiri: false,
              riichi: markRiichi,
            });
            lowConfSlots.push({
              area: 'river',
              seat: s,
              index: idx,
              tile: '?',
              score: det.score,
              altTile: det.tile || det.altTile,
              topCandidates: det.topCandidates,
              bbox: detBbox(det),
              isUnknown: true,
            });
            continue;
          }

          const resolved = resolvePhysicalTile(det, usedBase, usedRed, snap.mode, akaEnabled);
          if (!resolved) continue;
          det.role = roleForSeat(s);
          snap.seats[s].river.push({
            id: nextScenarioId('rv'),
            tile: resolved,
            tsumogiri: false,
            riichi: markRiichi,
          });
          if (det.score < LOW_CONF_THRESHOLD) {
            lowConfSlots.push({
              area: 'river',
              seat: s,
              index: idx,
              tile: resolved,
              score: det.score,
              altTile: det.altTile,
              topCandidates: det.topCandidates,
              bbox: detBbox(det),
            });
          }
        }
      }
    }
  }

  linkOpenMeldsToRivers(snap);

  if (heroSeat.hand.length < expectedHand) {
    warnings.push(
      `손패가 ${heroSeat.hand.length}/${expectedHand}장 인식되었습니다. 사진과 비교해 부족한 패를 보정해 주세요.`,
    );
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
    meldCount: snap.seats.reduce((s, st) => s + st.melds.length, 0),
    riverTileCount: snap.seats.reduce((s, st) => s + st.river.length, 0),
    warnings,
  };
}
