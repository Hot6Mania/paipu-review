/**
 * Real-time Mahjong Legality Validator & One-Click Auto-Fix Helpers
 * for Scenario Studio ('국면 제작기').
 */

import { sortMjaiTiles, TILE_ORDER, TILE_ORDER_3P } from '../engines/boardEdit.ts';
import type { GameMode } from '../engines/types.ts';
import { plainTileCode } from '../engines/holoRules.ts';
import { tileKind } from '../play/riichiGame.ts';
import { formatTileCodeZ } from './scenarioShorthand.ts';
import {
  createEmptySeat,
  nextScenarioId,
  pnumForMode,
  seatWindChar,
  type ScenarioMeld,
  type ScenarioSnapshot,
  type ScenarioValidationIssue,
  type ScenarioValidationResult,
} from './scenarioTypes.ts';

const VALID_4P = new Set(TILE_ORDER);
const VALID_3P = new Set(TILE_ORDER_3P);
const RED_TILES_4P = new Set(['5mr', '5pr', '5sr']);
const RED_TILES_3P = new Set(['5pr', '5sr']);

export function baseTileCode(tc: string): string {
  return plainTileCode(tc);
}

export function isKanMeld(m: ScenarioMeld): boolean {
  return m.type === 'daiminkan' || m.type === 'ankan' || m.type === 'kakan';
}

export function isOpenMeld(m: ScenarioMeld): boolean {
  return m.type === 'chi' || m.type === 'pon' || m.type === 'daiminkan' || m.type === 'kakan';
}

export function expectedConcealedCount(meldsCount: number): number {
  return Math.max(1, 13 - meldsCount * 3);
}

/**
 * Count visible physical tiles used across the board.
 * Includes pinned opponent hands (and optionally unpinned opponent hands when requested).
 */
export function computeTileUsage(
  snap: ScenarioSnapshot,
  opts: { includeUnpinnedOpponents?: boolean } = {},
): {
  baseCounts: Record<string, number>;
  redCounts: Record<string, number>;
  remainingByTile: Record<string, number>;
} {
  const pnum = pnumForMode(snap.mode);
  const validList = snap.mode === '3p' ? TILE_ORDER_3P : TILE_ORDER;
  const redSet = snap.mode === '3p' ? RED_TILES_3P : RED_TILES_4P;

  const baseCounts: Record<string, number> = {};
  const redCounts: Record<string, number> = {};
  const addTile = (tc: string | null | undefined) => {
    if (!tc || tc === '?') return;
    const b = baseTileCode(tc);
    baseCounts[b] = (baseCounts[b] ?? 0) + 1;
    if (redSet.has(tc)) {
      redCounts[tc] = (redCounts[tc] ?? 0) + 1;
    }
  };

  for (const d of snap.doraIndicators) addTile(d);

  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    if (!st) continue;
    const includeHand = s === snap.heroSeat || st.handPinned || Boolean(opts.includeUnpinnedOpponents);
    if (includeHand) {
      for (const t of st.hand) addTile(t);
    }
    if (s === snap.heroSeat && snap.turn.kind === 'self_tsumo' && snap.turn.drawnTile) {
      addTile(snap.turn.drawnTile);
    }
    for (const r of st.river) {
      // Called river tiles are already counted inside the caller's meld!
      if (!r.calledByMeldId) addTile(r.tile);
    }
    for (const m of st.melds) {
      for (const t of m.tiles) addTile(t);
    }
    for (let k = 0; k < (st.kitaCount || 0); k++) addTile('N');
  }

  const remainingByTile: Record<string, number> = {};
  for (const tc of validList) {
    const b = baseTileCode(tc);
    const totalBaseRem = Math.max(0, 4 - (baseCounts[b] ?? 0));
    if (redSet.has(tc)) {
      if (!snap.akaEnabled) {
        remainingByTile[tc] = 0;
      } else {
        const redRem = Math.max(0, 1 - (redCounts[tc] ?? 0));
        remainingByTile[tc] = Math.min(redRem, totalBaseRem);
      }
    } else if ((b === '5m' || b === '5p' || b === '5s') && snap.akaEnabled && !(snap.mode === '3p' && b === '5m')) {
      const redKey = `${b}r`;
      const plainUsed = (baseCounts[b] ?? 0) - (redCounts[redKey] ?? 0);
      remainingByTile[tc] = Math.max(0, Math.min(3 - plainUsed, totalBaseRem));
    } else {
      remainingByTile[tc] = totalBaseRem;
    }
  }

  return { baseCounts, redCounts, remainingByTile };
}

/**
 * If an unpinned (auto/imported) opponent hidden hand holds a tile that conflicts
 * with a newly added public tile, evict that single copy from the unpinned opponent hand.
 */
export function evictUnpinnedOpponentTile(snap: ScenarioSnapshot, addedTile: string): boolean {
  const { baseCounts, redCounts } = computeTileUsage(snap, { includeUnpinnedOpponents: true });
  const redSet = snap.mode === '3p' ? RED_TILES_3P : RED_TILES_4P;
  const b = baseTileCode(addedTile);
  const needRedEvict = redSet.has(addedTile) && (redCounts[addedTile] ?? 0) > 1;
  const needBaseEvict = (baseCounts[b] ?? 0) > 4;
  if (!needRedEvict && !needBaseEvict) return false;

  const pnum = pnumForMode(snap.mode);
  for (let s = 0; s < pnum; s++) {
    if (s === snap.heroSeat) continue;
    const st = snap.seats[s];
    if (!st || st.handPinned || !st.hand.length) continue;
    const idx = needRedEvict
      ? st.hand.indexOf(addedTile)
      : st.hand.findIndex((t) => baseTileCode(t) === b);
    if (idx >= 0) {
      st.hand.splice(idx, 1);
      return true;
    }
  }
  return false;
}

export interface TimelineSimResult {
  valid: boolean;
  shortSeat?: number;
  extraSeats?: number[];
  reason?: string;
  normalDraws: number;
  /** True when the river timeline ended right after hero called Chi/Pon (turn should be `self_after_call`) */
  reachedHeroAfterCall?: boolean;
  /** True when the river timeline ended at hero's normal draw turn (turn should be `self_tsumo`) */
  reachedHeroNormalTsumo?: boolean;
}

/**
 * Compute effective available tile counts for a seat declaring a Furo meld:
 * includes remaining unseen wall tiles PLUS tiles already held in `callerSeat`'s hand
 * (and hero's drawnTile) that can move into the meld, PLUS 1 uncalled matching copy in `fromSeat`'s river!
 */
export function computeFuroAvailablePool(
  snap: ScenarioSnapshot,
  callerSeat: number,
  baseRemaining: Record<string, number>,
  opts?: { fromSeat?: number; calledTile?: string },
): Record<string, number> {
  const pool: Record<string, number> = { ...baseRemaining };
  const bump = (tc: string | null | undefined) => {
    if (!tc) return;
    pool[tc] = (pool[tc] ?? 0) + 1;
  };
  const st = snap.seats[callerSeat];
  if (st && (callerSeat === snap.heroSeat || st.handPinned)) {
    for (const t of st.hand) bump(t);
    if (callerSeat === snap.heroSeat && snap.turn.kind === 'self_tsumo' && snap.turn.drawnTile) {
      bump(snap.turn.drawnTile);
    }
  }
  if (opts?.fromSeat != null && opts.calledTile) {
    const fromRv = snap.seats[opts.fromSeat]?.river ?? [];
    const base = baseTileCode(opts.calledTile);
    const hit = [...fromRv].reverse().find((r) => !r.calledByMeldId && baseTileCode(r.tile) === base);
    if (hit) bump(hit.tile);
  }
  return pool;
}

/**
 * Toggle a seat's Riichi state with automatic 1,000-point stick deposit/refund:
 * - Turning Riichi ON (false -> true): deducts 1,000 from `st.score`, adds +1 to `snap.kyotaku`.
 * - Turning Riichi OFF (true -> false): clears `r.riichi` on all river tiles, refunds +1,000 to `st.score`
 *   and decrements `snap.kyotaku` (when `kyotaku > 0`), preserving total table score sum!
 */
export function setSeatRiichiWithStick(snap: ScenarioSnapshot, seat: number, wantRiichi: boolean): boolean {
  const st = snap.seats[seat];
  if (!st || st.riichi === wantRiichi) return false;
  if (wantRiichi) {
    st.riichi = true;
    st.score -= 1000;
    snap.kyotaku += 1;
  } else {
    st.riichi = false;
    for (const r of st.river) r.riichi = false;
    if (snap.kyotaku > 0) {
      snap.kyotaku -= 1;
      st.score += 1000;
    }
  }
  return true;
}

/**
 * Automatically synchronize `snap.turn.kind` between `self_tsumo` and `self_after_call`
 * whenever the board rivers unambiguously land on hero's post-call discard (e.g. North calls East's 1st discard)
 * or back on hero's normal draw turn. Never overrides explicit `opp_discard`.
 */
export function autoSyncHeroTurnKind(snap: ScenarioSnapshot): boolean {
  if (snap.turn.kind === 'opp_discard') return false;
  const sim = simulateRiverTimeline(snap);
  if (sim.valid) return false;
  const hero = snap.seats[snap.heroSeat];
  if (!hero) return false;
  const needBase = expectedConcealedCount(hero.melds.length);

  if (snap.turn.kind === 'self_tsumo' && sim.reachedHeroAfterCall) {
    snap.turn.kind = 'self_after_call';
    if (snap.turn.drawnTile) {
      if (hero.hand.length < needBase + 1) {
        hero.hand = sortMjaiTiles([...hero.hand, snap.turn.drawnTile]);
      }
      snap.turn.drawnTile = null;
    }
    return true;
  }

  if (snap.turn.kind === 'self_after_call' && sim.reachedHeroNormalTsumo) {
    snap.turn.kind = 'self_tsumo';
    if (!snap.turn.drawnTile && hero.hand.length === needBase + 1) {
      snap.turn.drawnTile = hero.hand.pop() ?? null;
    }
    return true;
  }

  return false;
}

/**
 * Simulate turn-by-turn progression from `oya` through every seat's river & linked calls
 * to verify the exact target turn state is reachable in legal mahjong.
 */
export function simulateRiverTimeline(snap: ScenarioSnapshot): TimelineSimResult {
  const pnum = pnumForMode(snap.mode);
  const cursors = new Array(pnum).fill(0);
  const lens = Array.from({ length: pnum }, (_, s) => snap.seats[s]?.river.length ?? 0);

  // Build meld lookup by id
  const meldById = new Map<string, { seat: number; meld: ScenarioMeld }>();
  for (let s = 0; s < pnum; s++) {
    for (const m of snap.seats[s]?.melds ?? []) {
      meldById.set(m.id, { seat: s, meld: m });
    }
  }

  let actor = snap.oya;
  let afterCall = false;
  let normalDraws = 0;
  const maxSteps = 200;

  const allExhausted = () => cursors.every((c, s) => c >= lens[s]);

  for (let step = 0; step < maxSteps; step++) {
    if (snap.turn.kind === 'self_tsumo' && actor === snap.heroSeat && !afterCall && allExhausted()) {
      normalDraws += 1; // hero's final draw
      return { valid: true, normalDraws };
    }
    if (snap.turn.kind === 'self_after_call' && actor === snap.heroSeat && afterCall && allExhausted()) {
      return { valid: true, normalDraws };
    }
    if (snap.turn.kind === 'self_tsumo' && actor === snap.heroSeat && afterCall && allExhausted()) {
      return {
        valid: false,
        reachedHeroAfterCall: true,
        reason: '후로 직후 차례입니다. 국·점수에서 [후로 직후]로 전환하거나 자동 보정을 누르세요.',
        normalDraws,
      };
    }
    if (snap.turn.kind === 'self_after_call' && actor === snap.heroSeat && !afterCall && allExhausted()) {
      return {
        valid: false,
        reachedHeroNormalTsumo: true,
        reason: '일반 쯔모 차례입니다. 국·점수에서 [내 쯔모]로 전환하거나 자동 보정을 누르세요.',
        normalDraws,
      };
    }

    if (cursors[actor] >= lens[actor]) {
      // River ran out for `actor` before reaching target state
      const extraSeats: number[] = [];
      for (let s = 0; s < pnum; s++) {
        if (cursors[s] < lens[s]) extraSeats.push(s);
      }
      const wActor = seatWindChar(actor, snap.oya, pnum);
      const reason =
        extraSeats.length > 0
          ? `${wActor}가의 버림패가 부족하거나 다른 자리의 버림패 수가 맞지 않습니다.`
          : snap.turn.kind === 'opp_discard'
            ? `대응 대상(${seatWindChar(snap.turn.triggerSeat ?? 0, snap.oya, pnum)}가)의 마지막 버림패에 도달할 수 없습니다.`
            : `${wActor}가의 버림패 1장이 더 필요합니다 (현재 차례가 ${seatWindChar(snap.heroSeat, snap.oya, pnum)}가에 도달하지 않음).`;
      return { valid: false, shortSeat: actor, extraSeats, reason, normalDraws };
    }

    const r = snap.seats[actor].river[cursors[actor]++];
    if (!afterCall) normalDraws += 1;

    // Check if we hit the exact opp_discard target
    if (
      snap.turn.kind === 'opp_discard' &&
      actor === snap.turn.triggerSeat &&
      !r.calledByMeldId &&
      allExhausted()
    ) {
      return { valid: true, normalDraws };
    }

    if (r.calledByMeldId) {
      const linked = meldById.get(r.calledByMeldId);
      if (linked && linked.seat !== actor) {
        actor = linked.seat;
        afterCall = linked.meld.type === 'chi' || linked.meld.type === 'pon';
        continue;
      }
    }

    actor = (actor + 1) % pnum;
    afterCall = false;
  }

  return { valid: false, reason: '버림패 순서 시뮬레이션이 한도를 초과했습니다.', normalDraws };
}

function validateMeldTiles(m: ScenarioMeld, mode: '4p' | '3p', seat: number, pnum: 3 | 4): string | null {
  const validSet = mode === '3p' ? VALID_3P : VALID_4P;
  for (const t of m.tiles) {
    if (!validSet.has(t)) return `후로에 허용되지 않는 패(${formatTileCodeZ(t)})가 있습니다.`;
  }
  if (m.type === 'chi') {
    if (mode === '3p') return '3인 마작에서는 치(Chi)를 할 수 없습니다.';
    if (m.tiles.length !== 3) return '치는 3장이어야 합니다.';
    const kamicha = (seat + pnum - 1) % pnum;
    if (m.fromSeat != null && m.fromSeat !== kamicha) return '치는 상가에게서만 할 수 있습니다.';
    const kinds = m.tiles.map((t) => tileKind(t)).sort((a, b) => a - b);
    const suit0 = Math.floor(kinds[0] / 9);
    if (
      kinds[0] < 0 ||
      kinds[2] >= 27 ||
      Math.floor(kinds[1] / 9) !== suit0 ||
      Math.floor(kinds[2] / 9) !== suit0 ||
      kinds[1] !== kinds[0] + 1 ||
      kinds[2] !== kinds[1] + 1
    ) {
      return '치는 같은 무늬 연속 3장이어야 합니다.';
    }
    return null;
  }
  if (m.type === 'pon') {
    if (m.tiles.length !== 3) return '퐁은 3장이어야 합니다.';
    const k0 = tileKind(m.tiles[0]);
    if (k0 < 0 || m.tiles.some((t) => tileKind(t) !== k0)) return '퐁은 같은 종류 3장이어야 합니다.';
    if (m.fromSeat === seat) return '자신의 패를 퐁할 수 없습니다.';
    return null;
  }
  // daiminkan / ankan / kakan
  if (m.tiles.length !== 4) return '깡은 4장이어야 합니다.';
  const k0 = tileKind(m.tiles[0]);
  if (k0 < 0 || m.tiles.some((t) => tileKind(t) !== k0)) return '깡은 같은 종류 4장이어야 합니다.';
  if ((m.type === 'daiminkan' || m.type === 'kakan') && m.fromSeat === seat) {
    return '명깡 대상은 다른 자리여야 합니다.';
  }
  return null;
}

export function validateScenario(snap: ScenarioSnapshot): ScenarioValidationResult {
  const pnum = pnumForMode(snap.mode);
  const validSet = snap.mode === '3p' ? VALID_3P : VALID_4P;
  const redSet = snap.mode === '3p' ? RED_TILES_3P : RED_TILES_4P;
  const issues: ScenarioValidationIssue[] = [];
  let seq = 1;
  const push = (issue: Omit<ScenarioValidationIssue, 'id'>) => {
    issues.push({ id: `v_${seq++}`, ...issue });
  };

  // 1. Tile counts & 3P / aka validity
  const { baseCounts, redCounts, remainingByTile } = computeTileUsage(snap, {
    includeUnpinnedOpponents: false,
  });

  for (const [b, cnt] of Object.entries(baseCounts)) {
    if (cnt > 4) {
      push({
        severity: 'error',
        code: 'tile_overflow',
        message: `${formatTileCodeZ(b)} 패가 총 ${cnt}장 사용되었습니다 (최대 4장).`,
        focusTab: 'hand',
      });
    }
  }
  for (const [r, cnt] of Object.entries(redCounts)) {
    if (!snap.akaEnabled && cnt > 0) {
      push({
        severity: 'error',
        code: 'aka_overflow',
        message: `적도라 비활성 상태에서 ${formatTileCodeZ(r)}가 사용되었습니다.`,
        focusTab: 'round',
      });
    } else if (cnt > 1) {
      push({
        severity: 'error',
        code: 'aka_overflow',
        message: `적도라 ${formatTileCodeZ(r)}가 ${cnt}장 중복되었습니다 (최대 1장).`,
        focusTab: 'hand',
      });
    }
  }

  // Check invalid 3P tiles
  if (snap.mode === '3p') {
    const checkList = (tiles: string[], tab: 'hand' | 'river' | 'meld' | 'round', seat?: number) => {
      for (const t of tiles) {
        if (!validSet.has(t)) {
          push({
            severity: 'error',
            code: 'invalid_3p_tile',
            message: `3인 마작에서 사용할 수 없는 패(${formatTileCodeZ(t)})가 포함되어 있습니다.`,
            focusTab: tab,
            focusSeat: seat,
          });
          break;
        }
      }
    };
    checkList(snap.doraIndicators, 'round');
    for (let s = 0; s < pnum; s++) {
      const st = snap.seats[s];
      if (!st) continue;
      if (s === snap.heroSeat || st.handPinned) checkList(st.hand, 'hand', s);
      checkList(
        st.river.filter((r) => !r.unknown && r.tile !== '?').map((r) => r.tile),
        'river',
        s,
      );
    }
  }

  // 2. Dora & Kan consistency
  let totalKans = 0;
  let totalKitas = 0;
  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    if (!st) continue;
    totalKitas += st.kitaCount || 0;
    for (const m of st.melds) {
      if (isKanMeld(m)) totalKans += 1;
      const merr = validateMeldTiles(m, snap.mode, s, pnum);
      if (merr) {
        push({
          severity: 'error',
          code: 'meld_invalid',
          message: `${seatWindChar(s, snap.oya, pnum)}가: ${merr}`,
          focusTab: 'meld',
          focusSeat: s,
        });
      }
      if (m.type !== 'ankan') {
        const fs = m.fromSeat;
        const fromRiver = fs != null && snap.seats[fs] ? snap.seats[fs].river : [];
        const linked = m.riverTileId ? fromRiver.find((r) => r.id === m.riverTileId) : null;
        if (fs == null || !linked || linked.calledByMeldId !== m.id) {
          push({
            severity: 'error',
            code: 'meld_link_broken',
            message: `${seatWindChar(s, snap.oya, pnum)}가 후로의 상대 버림패 연결이 끊어졌습니다.`,
            focusTab: 'meld',
            focusSeat: s,
            autoFixable: true,
          });
        }
      }
    }
  }

  if (snap.doraIndicators.length < 1) {
    push({
      severity: 'error',
      code: 'dora_missing',
      message: '도라 표시패를 최소 1장 설정하세요.',
      focusTab: 'round',
    });
  } else if (snap.doraIndicators.length > 1 + totalKans) {
    push({
      severity: 'error',
      code: 'dora_kan_mismatch',
      message: `도라 표시패가 ${snap.doraIndicators.length}장이지만 깡은 ${totalKans}회입니다 (최대 ${1 + totalKans}장).`,
      focusTab: 'round',
    });
  }

  // 3. Hero hand & turn state
  const hero = snap.seats[snap.heroSeat];
  const heroBaseNeed = expectedConcealedCount(hero?.melds.length ?? 0);
  if (snap.turn.kind === 'self_tsumo') {
    if (hero.hand.length !== heroBaseNeed) {
      push({
        severity: 'error',
        code: 'hero_hand_count',
        message: `내 손패가 ${hero.hand.length}장입니다 (${heroBaseNeed}장 + 쯔모패 1장 필요).`,
        focusTab: 'hand',
        focusSeat: snap.heroSeat,
      });
    }
    if (!snap.turn.drawnTile) {
      push({
        severity: 'error',
        code: 'drawn_tile_missing',
        message: '내 쯔모 차례입니다. 쯔모패 1장을 선택하세요.',
        focusTab: 'hand',
        focusSeat: snap.heroSeat,
      });
    }
  } else if (snap.turn.kind === 'self_after_call') {
    if (hero.hand.length !== heroBaseNeed + 1) {
      push({
        severity: 'error',
        code: 'hero_hand_count',
        message: `후로 직후 타패 차례입니다. 내 손패가 ${hero.hand.length}장입니다 (${heroBaseNeed + 1}장 필요).`,
        focusTab: 'hand',
        focusSeat: snap.heroSeat,
      });
    }
  } else {
    // opp_discard
    if (hero.hand.length !== heroBaseNeed) {
      push({
        severity: 'error',
        code: 'hero_hand_count',
        message: `상대 타패 대응 차례입니다. 내 손패가 ${hero.hand.length}장입니다 (${heroBaseNeed}장 필요).`,
        focusTab: 'hand',
        focusSeat: snap.heroSeat,
      });
    }
    const ts = snap.turn.triggerSeat;
    if (ts == null || ts === snap.heroSeat || !snap.seats[ts]?.river.length) {
      push({
        severity: 'error',
        code: 'trigger_discard_missing',
        message: '울기/론 판단할 상대와 그 상대의 버림패가 최소 1장 필요합니다.',
        focusTab: 'hand',
      });
    }
  }

  // 4. Pinned opponent hand counts & Riichi legality
  let riichiCount = 0;
  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    if (!st) continue;
    const need = expectedConcealedCount(st.melds.length);
    if (s !== snap.heroSeat && st.handPinned && st.hand.length > 0 && st.hand.length !== need) {
      push({
        severity: 'error',
        code: 'opp_hand_count',
        message: `${seatWindChar(s, snap.oya, pnum)}가 직접 지정 손패가 ${st.hand.length}장입니다 (${need}장 필요, 비우면 자동 구성).`,
        focusTab: 'round',
        focusSeat: s,
      });
    }
    if (st.riichi) {
      riichiCount += 1;
      if (st.melds.some((m) => isOpenMeld(m))) {
        push({
          severity: 'error',
          code: 'riichi_open_meld',
          message: `${seatWindChar(s, snap.oya, pnum)}가는 오픈 후로가 있어 리치 상태가 될 수 없습니다.`,
          focusTab: 'river',
          focusSeat: s,
        });
      }
      if (!st.river.some((r) => r.riichi)) {
        push({
          severity: 'error',
          code: 'riichi_no_declare_tile',
          message: `${seatWindChar(s, snap.oya, pnum)}가가 리치 상태이지만 리치 선언패가 버림패에 없습니다.`,
          focusTab: 'river',
          focusSeat: s,
          autoFixable: true,
        });
      }
    }
  }

  // Check if kyotaku < accepted riichis (excluding pending riichi on opp_discard)
  const pendingOppRiichi =
    snap.turn.kind === 'opp_discard' &&
    snap.turn.triggerSeat != null &&
    snap.seats[snap.turn.triggerSeat]?.river.at(-1)?.riichi
      ? 1
      : 0;
  const acceptedRiichis = Math.max(0, riichiCount - pendingOppRiichi);
  if (snap.kyotaku < acceptedRiichis) {
    push({
      severity: 'warning',
      code: 'kyotaku_low',
      message: `현재 리치 성립 ${acceptedRiichis}명인데 공탁이 ${snap.kyotaku}개입니다 (자동으로 ${acceptedRiichis}개로 보정해 분석합니다).`,
      focusTab: 'round',
      autoFixable: true,
    });
  }

  // 5. River timeline balance & remaining wall
  const sim = simulateRiverTimeline(snap);
  if (!sim.valid) {
    push({
      severity: 'error',
      code: 'river_turn_mismatch',
      message: sim.reason || '각 자리의 버림패 순차(턴)가 마작 규칙과 맞지 않습니다.',
      focusTab: 'river',
      focusSeat: sim.shortSeat,
      autoFixable: true,
    });
  }

  const initialWall = snap.mode === '3p' ? 55 : 70;
  const remainingWall = initialWall - sim.normalDraws - totalKans - (snap.mode === '3p' ? totalKitas : 0);
  if (remainingWall < 0) {
    push({
      severity: 'error',
      code: 'wall_negative',
      message: `남은 패산이 ${remainingWall}장입니다. 버림패 또는 깡 수를 줄여주세요.`,
      focusTab: 'river',
    });
  }

  const ok = issues.every((x) => x.severity !== 'error');
  return {
    ok,
    issues,
    remainingByTile,
    remainingWall,
    totalKans,
    timelineValid: sim.valid,
    shortSeat: sim.shortSeat,
  };
}

function pickSafeFillerTile(snap: ScenarioSnapshot, seat: number): string {
  const { remainingByTile } = computeTileUsage(snap, { includeUnpinnedOpponents: false });
  const preferOrder =
    snap.mode === '3p'
      ? ['1m', '9m', 'W', 'N', 'E', 'S', 'P', 'F', 'C', '1p', '9p', '1s', '9s', ...TILE_ORDER_3P]
      : ['N', 'W', 'S', 'E', 'P', 'F', 'C', '1m', '9m', '1p', '9p', '1s', '9s', ...TILE_ORDER];
  const heroTiles = new Set(snap.seats[snap.heroSeat]?.hand.map(baseTileCode) ?? []);
  // Prefer terminals/honors not in hero hand
  for (const t of preferOrder) {
    if ((remainingByTile[t] ?? 0) > 0 && !heroTiles.has(baseTileCode(t)) && !t.endsWith('r')) {
      return t;
    }
  }
  for (const t of preferOrder) {
    if ((remainingByTile[t] ?? 0) > 0) return t;
  }
  return snap.mode === '3p' ? '1p' : '1m';
}

/**
 * One-click auto-fix for river turn-order mismatch, broken meld links,
 * missing riichi declare tiles, and kyotaku underflow.
 */
export function autoFixScenario(snap: ScenarioSnapshot): { changed: boolean; summary: string[] } {
  const pnum = pnumForMode(snap.mode);
  const summary: string[] = [];
  let changed = false;

  // 1. Fix broken meld links by ensuring called tile exists on fromSeat's river
  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    for (const m of st.melds) {
      if (m.type === 'ankan') continue;
      if (m.fromSeat == null || m.fromSeat === s) {
        m.fromSeat = (s + pnum - 1) % pnum;
        changed = true;
      }
      const fromRiver = snap.seats[m.fromSeat].river;
      const existing = m.riverTileId ? fromRiver.find((r) => r.id === m.riverTileId) : null;
      if (!existing) {
        const rid = nextScenarioId('rv');
        m.riverTileId = rid;
        fromRiver.push({
          id: rid,
          tile: m.called || m.tiles[0],
          tsumogiri: false,
          riichi: false,
          calledByMeldId: m.id,
          calledBySeat: s,
        });
        changed = true;
        summary.push(`${seatWindChar(s, snap.oya, pnum)}가 후로 버림패 연결 복구`);
      } else if (existing.calledByMeldId !== m.id) {
        existing.calledByMeldId = m.id;
        existing.calledBySeat = s;
        changed = true;
      }
    }
  }

  // 2. Fix riichi without declare tile
  let riichiCount = 0;
  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    if (!st.riichi) continue;
    riichiCount += 1;
    if (!st.river.some((r) => r.riichi)) {
      if (st.river.length === 0) {
        const filler = pickSafeFillerTile(snap, s);
        st.river.push({ id: nextScenarioId('rv'), tile: filler, tsumogiri: false, riichi: true });
      } else {
        const lastUncalled = [...st.river].reverse().find((r) => !r.calledByMeldId) ?? st.river[st.river.length - 1];
        lastUncalled.riichi = true;
      }
      changed = true;
      summary.push(`${seatWindChar(s, snap.oya, pnum)}가 리치 선언패 자동 지정`);
    }
    // Lock post-riichi discards to tsumogiri
    const rIdx = st.river.findIndex((r) => r.riichi);
    if (rIdx >= 0) {
      for (let i = rIdx + 1; i < st.river.length; i++) {
        if (!st.river[i].tsumogiri) {
          st.river[i].tsumogiri = true;
          changed = true;
        }
      }
    }
  }

  // 3. Fix kyotaku < accepted riichis
  const pendingOppRiichi =
    snap.turn.kind === 'opp_discard' &&
    snap.turn.triggerSeat != null &&
    snap.seats[snap.turn.triggerSeat]?.river.at(-1)?.riichi
      ? 1
      : 0;
  const minKyotaku = Math.max(0, riichiCount - pendingOppRiichi);
  if (snap.kyotaku < minKyotaku) {
    snap.kyotaku = minKyotaku;
    changed = true;
    summary.push(`공탁 ${minKyotaku}개로 보정`);
  }

  // 3.5 Auto-sync hero turn kind (self_tsumo <-> self_after_call) if rivers end right after hero Chi/Pon
  if (autoSyncHeroTurnKind(snap)) {
    changed = true;
    summary.push(snap.turn.kind === 'self_after_call' ? '후로 직후 차례 자동 전환' : '내 쯔모 차례 자동 전환');
  }

  // 4. Iteratively pad short seat rivers until timeline simulation succeeds (bounded to 12 pads)
  for (let iter = 0; iter < 12; iter++) {
    const sim = simulateRiverTimeline(snap);
    if (sim.valid) break;
    if (sim.shortSeat == null) break;
    const s = sim.shortSeat;
    const st = snap.seats[s];
    const filler = pickSafeFillerTile(snap, s);
    evictUnpinnedOpponentTile(snap, filler);
    const hasRiichi = st.riichi && st.river.some((r) => r.riichi);
    st.river.push({
      id: nextScenarioId('rv'),
      tile: filler,
      tsumogiri: hasRiichi,
      riichi: false,
    });
    changed = true;
    summary.push(`${seatWindChar(s, snap.oya, pnum)}가 버림패 +1장 보정`);
  }

  return { changed, summary };
}

/** Advance all seats by +1 full turn (adds 1 legal filler discard to each seat in turn order). */
export function advanceOneRoundTurn(snap: ScenarioSnapshot): boolean {
  const pnum = pnumForMode(snap.mode);
  const val = validateScenario(snap);
  if (val.remainingWall < pnum) return false;
  for (let off = 0; off < pnum; off++) {
    const s = (snap.heroSeat + off) % pnum;
    const st = snap.seats[s];
    const filler = pickSafeFillerTile(snap, s);
    evictUnpinnedOpponentTile(snap, filler);
    const hasRiichi = st.riichi && st.river.some((r) => r.riichi);
    st.river.push({
      id: nextScenarioId('rv'),
      tile: filler,
      tsumogiri: hasRiichi,
      riichi: false,
    });
  }
  return true;
}

/** Rewind all seats by -1 full turn (removes last uncalled non-riichi-only discard from each seat). */
export function rewindOneRoundTurn(snap: ScenarioSnapshot): boolean {
  const pnum = pnumForMode(snap.mode);
  // Ensure every seat has at least 1 removable trailing tile
  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    const last = st.river[st.river.length - 1];
    if (!last || last.calledByMeldId) return false;
  }
  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    const popped = st.river.pop();
    if (popped?.riichi) {
      if (st.river.length > 0) {
        st.river[st.river.length - 1].riichi = true;
      } else {
        setSeatRiichiWithStick(snap, s, false);
      }
    }
  }
  return true;
}

const PREFERRED_3P_FILL = [
  '3p', '4p', '5p', '6p', '7p', '3s', '4s', '5s', '6s', '7s',
  '2p', '8p', '2s', '8s', '1p', '9p', '1s', '9s', '1m', '9m',
  'E', 'S', 'W', 'P', 'F', 'C', 'N',
];

function pickAvailableTile(snap: ScenarioSnapshot, preferList: readonly string[]): string | null {
  const rem = computeTileUsage(snap).remainingByTile;
  for (const tc of preferList) {
    if ((rem[tc] ?? 0) > 0) return tc;
  }
  for (const [tc, cnt] of Object.entries(rem)) {
    if (cnt > 0) return tc;
  }
  return null;
}

/**
 * Non-destructively convert a ScenarioSnapshot between 4P and 3P:
 * - Preserves hero hand, rivers, compatible melds, dora, round, honba/kyotaku, and seat names.
 * - 4P -> 3P: keeps [hero, shimocha, kamicha], drops 2m-8m/5mr/chi, refills dropped hero hand & dora slots
 *   with valid remaining 3P tiles, adjusts scores cleanly to 105,000, and runs `autoFixScenario`.
 * - 3P -> 4P: keeps [hero, shimocha, kamicha], restores/creates the 4th (toimen) seat (using `stashedTarget`
 *   when compatible), clears kita, adjusts scores cleanly to 100,000, and runs `autoFixScenario`.
 */
export function convertScenarioMode(
  src: ScenarioSnapshot,
  nextMode: GameMode,
  stashedTarget?: ScenarioSnapshot | null,
): ScenarioSnapshot {
  if (src.mode === nextMode) return structuredClone(src);

  const isTo3p = nextMode === '3p';
  const oldPnum = pnumForMode(src.mode);
  const newPnum: 3 | 4 = isTo3p ? 3 : 4;
  const oldHero = src.heroSeat;
  const oldHeroWind = (oldHero - src.oya + oldPnum) % oldPnum;

  const newKyoku = Math.max(1, Math.min(newPnum, src.kyoku));
  const newOya = (newKyoku - 1) % newPnum;
  const newHero = (newOya + Math.min(newPnum - 1, oldHeroWind)) % newPnum;

  // Map kept visual seats: bottom (hero), right (shimocha), left (kamicha)
  const oldShimo = (oldHero + 1) % oldPnum;
  const oldKami = (oldHero + oldPnum - 1) % oldPnum;
  const newShimo = (newHero + 1) % newPnum;
  const newKami = (newHero + newPnum - 1) % newPnum;

  const oldToNew = new Map<number, number>([
    [oldHero, newHero],
    [oldShimo, newShimo],
    [oldKami, newKami],
  ]);

  const validSet = isTo3p ? VALID_3P : VALID_4P;
  const newSeats = Array.from({ length: newPnum }, (_, idx) => createEmptySeat(idx, nextMode));

  for (const [oldIdx, newIdx] of oldToNew.entries()) {
    const orig = structuredClone(src.seats[oldIdx]);
    orig.seat = newIdx;
    if (isTo3p) {
      // Drop chi & melds using 2m-8m/5mr or calling from the dropped toimen seat
      orig.melds = orig.melds
        .filter(
          (m) =>
            m.type !== 'chi' &&
            m.tiles.every((t) => validSet.has(t)) &&
            (m.fromSeat == null || oldToNew.has(m.fromSeat)),
        )
        .map((m) => ({
          ...m,
          fromSeat: m.fromSeat != null ? oldToNew.get(m.fromSeat) : undefined,
        }));
      orig.hand = orig.hand.filter((t) => validSet.has(t));
      orig.river = orig.river.filter((r) => validSet.has(r.tile));
    } else {
      orig.melds = orig.melds.map((m) => ({
        ...m,
        fromSeat: m.fromSeat != null ? oldToNew.get(m.fromSeat) : undefined,
      }));
      orig.kitaCount = 0;
    }
    newSeats[newIdx] = orig;
  }

  // Reconcile river `calledByMeldId` / `calledBySeat` references across kept seats
  const keptMeldOwners = new Map<string, number>();
  for (let s = 0; s < newPnum; s++) {
    for (const m of newSeats[s].melds) keptMeldOwners.set(m.id, s);
  }
  for (let s = 0; s < newPnum; s++) {
    for (const r of newSeats[s].river) {
      if (r.calledByMeldId) {
        const owner = keptMeldOwners.get(r.calledByMeldId);
        if (owner !== undefined) {
          r.calledBySeat = owner;
        } else {
          r.calledByMeldId = null;
          r.calledBySeat = null;
        }
      }
    }
  }

  // When converting 3P -> 4P, initialize the newly added toimen seat (preserving name/score hint from stashed 4P if available)
  if (!isTo3p) {
    const newToimen = (newHero + 2) % 4;
    const stashedToimen =
      stashedTarget && stashedTarget.mode === '4p'
        ? stashedTarget.seats[(stashedTarget.heroSeat + 2) % 4]
        : null;
    if (stashedToimen) {
      newSeats[newToimen].name = stashedToimen.name;
    }
  }

  // Filter dora indicators & turn
  const doraIndicators = src.doraIndicators.filter((t) => validSet.has(t));
  const nextTurn = structuredClone(src.turn);
  if (nextTurn.kind === 'self_tsumo') {
    if (nextTurn.drawnTile && !validSet.has(nextTurn.drawnTile)) {
      nextTurn.drawnTile = null;
    }
  } else if (nextTurn.kind === 'opp_discard') {
    const mapped = nextTurn.triggerSeat != null ? oldToNew.get(nextTurn.triggerSeat) : undefined;
    nextTurn.triggerSeat = mapped ?? newKami;
  }

  // Normalize total scores cleanly (105,000 for 3P, 100,000 for 4P)
  const targetPool = (isTo3p ? 105000 : 100000) - src.kyotaku * 1000;
  if (isTo3p) {
    const allDefault4p = newSeats.every((st) => st.score === 25000);
    if (allDefault4p && src.kyotaku === 0) {
      for (const st of newSeats) st.score = 35000;
    } else {
      const curSum = newSeats.reduce((a, b) => a + b.score, 0);
      const diff = targetPool - curSum;
      if (diff !== 0) {
        const perSeat = Math.trunc(diff / 3 / 100) * 100;
        for (const st of newSeats) st.score += perSeat;
        const remDiff = targetPool - newSeats.reduce((a, b) => a + b.score, 0);
        newSeats[newHero].score += remDiff;
      }
    }
  } else {
    const newToimen = (newHero + 2) % 4;
    const carried = [newHero, newShimo, newKami];
    const allDefault3p = carried.every((idx) => newSeats[idx].score === 35000);
    if (allDefault3p && src.kyotaku === 0) {
      for (const st of newSeats) st.score = 25000;
    } else {
      const curSum = newSeats.reduce((a, b) => a + b.score, 0);
      const diff = targetPool - curSum;
      if (diff !== 0) {
        const perSeat = Math.trunc(diff / 4 / 100) * 100;
        for (const st of newSeats) st.score += perSeat;
        const remDiff = targetPool - newSeats.reduce((a, b) => a + b.score, 0);
        newSeats[newToimen].score += remDiff;
      }
    }
  }

  const next: ScenarioSnapshot = {
    mode: nextMode,
    roundType: src.roundType,
    akaEnabled: src.akaEnabled,
    bakaze: src.bakaze,
    kyoku: newKyoku,
    honba: src.honba,
    kyotaku: src.kyotaku,
    oya: newOya,
    heroSeat: newHero,
    doraIndicators,
    seats: newSeats,
    turn: nextTurn,
    opponentHandMode: 'random',
    sourceLabel: src.sourceLabel,
  };

  // Refill stripped dora & hero hand/drawn slots with valid remaining tiles (only if hero originally had tiles)
  const pref = isTo3p ? PREFERRED_3P_FILL : TILE_ORDER;
  if (next.doraIndicators.length === 0) {
    const pick = pickAvailableTile(next, pref);
    if (pick) next.doraIndicators.push(pick);
  }

  const origHeroHandLen = src.seats[oldHero]?.hand.length ?? 0;
  const heroSt = next.seats[newHero];
  const needBase = expectedConcealedCount(heroSt.melds.length);
  const targetHandLen = Math.min(
    next.turn.kind === 'self_after_call' ? needBase + 1 : needBase,
    origHeroHandLen > 0 ? Math.max(origHeroHandLen, needBase) : 0,
  );
  while (heroSt.hand.length < targetHandLen) {
    const pick = pickAvailableTile(next, pref);
    if (!pick) break;
    heroSt.hand.push(pick);
  }
  heroSt.hand = sortMjaiTiles(heroSt.hand);

  if (next.turn.kind === 'self_tsumo' && !next.turn.drawnTile && src.turn.drawnTile) {
    const pick = pickAvailableTile(next, pref);
    if (pick) next.turn.drawnTile = pick;
  }

  // Ensure legal turn parity, riichi declarations, and river lengths automatically
  autoFixScenario(next);
  return next;
}
