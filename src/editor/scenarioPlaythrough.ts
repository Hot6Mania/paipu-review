/**
 * Miai-style Step-by-Step Playthrough Builder ('실전 진행 모드') on top of ScenarioSnapshot.
 * Simulates real mahjong turn progression from Oya, computes currently legal actions
 * (Chi/Pon/Daiminkan on the last discard, Riichi/Tsumogiri/Ankan/Kakan/Kita on active seat),
 * and supports exact double-click rewind to any past discard.
 */

import { sortMjaiTiles } from '../engines/boardEdit.ts';
import { tileKind } from '../play/riichiGame.ts';
import {
  nextScenarioId,
  pnumForMode,
  type ScenarioSnapshot,
  type ScenarioValidationResult,
} from './scenarioTypes.ts';
import {
  baseTileCode,
  computeFuroAvailablePool,
  evictUnpinnedOpponentTile,
  expectedConcealedCount,
  isOpenMeld,
  setSeatRiichiWithStick,
} from './scenarioValidator.ts';

export interface PlaythroughDiscardRef {
  seat: number;
  tileId: string;
  tile: string;
}

export interface PlaythroughState {
  activeSeat: number;
  lastDiscard: PlaythroughDiscardRef | null;
  awaitingPostCallDiscard: boolean;
  discardOrder: PlaythroughDiscardRef[];
}

export interface PlaythroughAvailableActions {
  canRiichi: boolean;
  canKita: boolean;
  ponSeats: Array<{ seat: number; enabled: boolean; reason?: string }>;
  kanSeats: Array<{ seat: number; enabled: boolean; reason?: string }>;
  chiSeat: { seat: number; enabled: boolean; reason?: string } | null;
  canSelfKan: boolean;
}

/**
 * Reconstruct the exact turn order and active seat from an arbitrary ScenarioSnapshot
 * by walking from `oya` through each seat's river (jumping on called tiles).
 */
export function derivePlaythroughState(snap: ScenarioSnapshot): PlaythroughState {
  const pnum = pnumForMode(snap.mode);
  const cursors = new Array(pnum).fill(0);
  const discardOrder: PlaythroughDiscardRef[] = [];
  let actor = snap.oya % pnum;
  let lastDiscard: PlaythroughDiscardRef | null = null;
  let awaitingPostCallDiscard = false;

  const totalDiscards = snap.seats.reduce((acc, st) => acc + st.river.length, 0);
  for (let step = 0; step < totalDiscards + 4; step++) {
    const st = snap.seats[actor];
    const ci = cursors[actor];
    if (!st || ci >= st.river.length) {
      break;
    }
    const rt = st.river[ci];
    cursors[actor] = ci + 1;
    const ref: PlaythroughDiscardRef = { seat: actor, tileId: rt.id, tile: rt.tile };
    discardOrder.push(ref);
    lastDiscard = ref;

    if (rt.calledByMeldId && rt.calledBySeat != null && rt.calledBySeat !== actor) {
      const caller = rt.calledBySeat;
      const meld = snap.seats[caller]?.melds.find((m) => m.id === rt.calledByMeldId);
      actor = caller;
      awaitingPostCallDiscard = Boolean(meld && (meld.type === 'chi' || meld.type === 'pon'));
    } else {
      actor = (actor + 1) % pnum;
      awaitingPostCallDiscard = false;
    }
  }

  return {
    activeSeat: actor,
    lastDiscard,
    awaitingPostCallDiscard,
    discardOrder,
  };
}

/**
 * Compute all legal/interactive actions available right now in Playthrough mode.
 */
export function getAvailablePlaythroughActions(
  snap: ScenarioSnapshot,
  pt: PlaythroughState,
  val: ScenarioValidationResult,
): PlaythroughAvailableActions {
  const pnum = pnumForMode(snap.mode);
  const actSeat = pt.activeSeat;
  const actSt = snap.seats[actSeat];
  const hasOpen = actSt ? actSt.melds.some((m) => isOpenMeld(m)) : false;
  const canRiichi = Boolean(actSt && !actSt.riichi && !hasOpen && !pt.awaitingPostCallDiscard);
  const actSelfPool = actSt ? computeFuroAvailablePool(snap, actSeat, val.remainingByTile) : val.remainingByTile;
  const canKita = Boolean(
    snap.mode === '3p' &&
      actSt &&
      actSt.kitaCount < 4 &&
      (actSelfPool['N'] ?? 0) > 0 &&
      !pt.awaitingPostCallDiscard,
  );

  // Check if any tile still has 4 copies (ankan) or 1 copy matching an existing pon (kakan)
  let canSelfKan = !pt.awaitingPostCallDiscard && val.totalKans < 4;
  if (canSelfKan && actSt) {
    const selfPool = actSelfPool;
    const hasKakan = actSt.melds.some((m) => {
      if (m.type !== 'pon') return false;
      const b = baseTileCode(m.tiles[0]);
      const red = b === '5m' || b === '5p' || b === '5s' ? `${b}r` : '';
      return (selfPool[b] ?? 0) + (red ? selfPool[red] ?? 0 : 0) >= 1;
    });
    const hasAnkan = Object.entries(selfPool).some(([tc, rem]) => {
      if (tc.endsWith('r')) return false;
      const red = tc === '5m' || tc === '5p' || tc === '5s' ? `${tc}r` : '';
      return rem + (red ? selfPool[red] ?? 0 : 0) >= 4;
    });
    canSelfKan = hasKakan || hasAnkan;
  }

  const ld = pt.lastDiscard;
  const ldTileObj = ld ? snap.seats[ld.seat]?.river.find((r) => r.id === ld.tileId) : null;
  const canCallLast = Boolean(ld && ldTileObj && !ldTileObj.calledByMeldId && !pt.awaitingPostCallDiscard);

  const ponSeats: Array<{ seat: number; enabled: boolean; reason?: string }> = [];
  const kanSeats: Array<{ seat: number; enabled: boolean; reason?: string }> = [];
  let chiSeat: { seat: number; enabled: boolean; reason?: string } | null = null;

  for (let s = 0; s < pnum; s++) {
    if (!canCallLast || !ld || s === ld.seat) {
      ponSeats.push({ seat: s, enabled: false, reason: '호출 가능한 직전 타패 없음' });
      kanSeats.push({ seat: s, enabled: false, reason: '호출 가능한 직전 타패 없음' });
      continue;
    }
    const base = baseTileCode(ld.tile);
    const red = base === '5m' || base === '5p' || base === '5s' ? `${base}r` : '';
    const seatPool = computeFuroAvailablePool(snap, s, val.remainingByTile);
    const remTotal = (seatPool[base] ?? 0) + (red ? seatPool[red] ?? 0 : 0);
    const st = snap.seats[s];
    const isRiichi = st.riichi;

    ponSeats.push({
      seat: s,
      enabled: !isRiichi && remTotal >= 2,
      reason: isRiichi ? '리치 중 불가' : remTotal < 2 ? '남은 패 부족' : undefined,
    });
    kanSeats.push({
      seat: s,
      enabled: !isRiichi && remTotal >= 3 && val.totalKans < 4,
      reason: isRiichi ? '리치 중 불가' : val.totalKans >= 4 ? '4깡 제한' : remTotal < 3 ? '남은 패 부족' : undefined,
    });
  }

  if (snap.mode === '4p') {
    const nextSeat = ld ? (ld.seat + 1) % 4 : (actSeat + 1) % 4;
    if (!canCallLast || !ld) {
      chiSeat = { seat: nextSeat, enabled: false, reason: '직전 타패 없음' };
    } else {
      const k = tileKind(ld.tile);
      const isHonor = k >= 27;
      const isRiichi = snap.seats[nextSeat].riichi;
      chiSeat = {
        seat: nextSeat,
        enabled: !isHonor && !isRiichi,
        reason: isHonor ? '자패 치 불가' : isRiichi ? '리치 중 불가' : undefined,
      };
    }
  }

  return { canRiichi, canKita, ponSeats, kanSeats, chiSeat, canSelfKan };
}

/**
 * Remove a discarded tile from hero's hand or drawnTile AND resolve exact tsumogiri/tedashi:
 * - Explicit drawn slot (`fromHeroHandIdx === -1`) -> removes `drawnTile`, `tsumogiri = true`.
 * - Explicit inner hand slot (`fromHeroHandIdx >= 0`) -> removes that inner slot & shifts `drawnTile` into hand,
 *   `tsumogiri = false` (unless already in Riichi), EVEN when `hand[idx]` is the same tile as `drawnTile`.
 * - Keypad input (`fromHeroHandIdx == null`):
 *   - Present in BOTH `drawnTile` and `hand`: honors `wantTsumogiri` (removes drawn if true, inner hand if false).
 *   - Present ONLY in `drawnTile`: removes `drawnTile`, `tsumogiri = true`.
 *   - Present ONLY in `hand`: removes from `hand` & shifts `drawnTile`, `tsumogiri = false` (unless already Riichi).
 *   - Present in neither (e.g. blank/free edit): honors `wantTsumogiri`.
 */
export function resolveHeroDiscardFromHand(
  snap: ScenarioSnapshot,
  tile: string,
  opts: { fromHeroHandIdx?: number | null; wantTsumogiri?: boolean; alreadyRiichi?: boolean } = {},
): boolean {
  const st = snap.seats[snap.heroSeat];
  const alreadyR = Boolean(opts.alreadyRiichi);
  const wantTsumo = Boolean(opts.wantTsumogiri);

  if (opts.fromHeroHandIdx === -1) {
    if (snap.turn.drawnTile === tile) snap.turn.drawnTile = null;
    return true;
  }

  if (opts.fromHeroHandIdx != null && opts.fromHeroHandIdx >= 0 && st.hand[opts.fromHeroHandIdx] === tile) {
    st.hand.splice(opts.fromHeroHandIdx, 1);
    if (snap.turn.drawnTile) {
      st.hand = sortMjaiTiles([...st.hand, snap.turn.drawnTile]);
      snap.turn.drawnTile = null;
    }
    return alreadyR ? true : false;
  }

  const isDrawn = snap.turn.drawnTile === tile;
  const hi = st.hand.indexOf(tile);

  if (isDrawn && hi >= 0) {
    if (alreadyR || wantTsumo) {
      snap.turn.drawnTile = null;
      return true;
    }
    st.hand.splice(hi, 1);
    if (snap.turn.drawnTile) {
      st.hand = sortMjaiTiles([...st.hand, snap.turn.drawnTile]);
      snap.turn.drawnTile = null;
    }
    return false;
  }

  if (isDrawn) {
    snap.turn.drawnTile = null;
    return true;
  }

  if (hi >= 0) {
    st.hand.splice(hi, 1);
    if (snap.turn.drawnTile) {
      st.hand = sortMjaiTiles([...st.hand, snap.turn.drawnTile]);
      snap.turn.drawnTile = null;
    }
    return alreadyR ? true : false;
  }

  return alreadyR ? true : wantTsumo;
}

/**
 * Append a discard for the currently active seat in Playthrough mode and advance turn.
 * If discarding on hero's own turn and the tile is in hero's hand/drawnTile, removes it cleanly.
 */
export function stepPlaythroughDiscard(
  snap: ScenarioSnapshot,
  pt: PlaythroughState,
  tile: string,
  opts: { tsumogiri?: boolean; riichi?: boolean; fromHeroHandIdx?: number | null } = {},
): PlaythroughState {
  const pnum = pnumForMode(snap.mode);
  const seat = pt.activeSeat;
  const st = snap.seats[seat];
  const alreadyR = st.riichi && st.river.some((r) => r.riichi);
  const makeRiichi = Boolean(!alreadyR && opts.riichi && !st.melds.some((m) => isOpenMeld(m)));

  if (makeRiichi) setSeatRiichiWithStick(snap, seat, true);

  let resolvedTsumogiri = alreadyR ? true : Boolean(opts.tsumogiri);
  // If hero discards from their own hand/drawnTile, update hero's hand and resolve exact 쯔모기리/테다시
  if (seat === snap.heroSeat) {
    resolvedTsumogiri = resolveHeroDiscardFromHand(snap, tile, {
      fromHeroHandIdx: opts.fromHeroHandIdx,
      wantTsumogiri: opts.tsumogiri,
      alreadyRiichi: alreadyR,
    });
  } else if (st.handPinned) {
    const hi = st.hand.indexOf(tile);
    if (hi >= 0) st.hand.splice(hi, 1);
  }

  const tileId = nextScenarioId('rv');
  st.river.push({
    id: tileId,
    tile,
    tsumogiri: resolvedTsumogiri,
    riichi: makeRiichi,
  });
  evictUnpinnedOpponentTile(snap, tile);

  // Sync turn kind cleanly:
  // - When an opponent just discarded, set `opp_discard` on that discard so the user can IMMEDIATELY
  //   run AI analysis for Chi / Pon / Kan / Ron / Minogashi (skip) on the opponent's turn!
  // - When hero just discarded, keep `self_tsumo` with no triggerSeat.
  const nextPt = derivePlaythroughState(snap);
  if (seat !== snap.heroSeat) {
    snap.turn.kind = 'opp_discard';
    snap.turn.triggerSeat = seat;
    snap.turn.drawnTile = null;
  } else {
    snap.turn.kind = 'self_tsumo';
    snap.turn.triggerSeat = null;
  }
  // Keep hand size legal if hero had melds
  const maxH = expectedConcealedCount(snap.seats[snap.heroSeat].melds.length);
  if (snap.seats[snap.heroSeat].hand.length > maxH) {
    snap.seats[snap.heroSeat].hand = snap.seats[snap.heroSeat].hand.slice(0, maxH);
  }
  void pnum;
  return nextPt;
}

/**
 * Rewind the snapshot cleanly to right BEFORE the specified discard (removing it and
 * every discard/linked meld that occurred after it in turn order).
 */
export function rewindPlaythroughToDiscard(
  snap: ScenarioSnapshot,
  pt: PlaythroughState,
  targetSeat: number,
  tileId: string,
): boolean {
  const cutIdx = pt.discardOrder.findIndex((d) => d.seat === targetSeat && d.tileId === tileId);
  if (cutIdx < 0) return false;

  const pnum = pnumForMode(snap.mode);
  const toRemove = pt.discardOrder.slice(cutIdx);
  const removeIds = new Set(toRemove.map((x) => x.tileId));
  const meldIdsToDrop = new Set<string>();

  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    for (const r of st.river) {
      if (removeIds.has(r.id) && r.calledByMeldId) {
        meldIdsToDrop.add(r.calledByMeldId);
      }
    }
    st.river = st.river.filter((r) => !removeIds.has(r.id));
    // Re-sync riichi flag & refund stick if the riichi declaration discard was removed
    if (st.riichi && !st.river.some((r) => r.riichi)) {
      setSeatRiichiWithStick(snap, s, false);
    }
  }

  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    if (meldIdsToDrop.size > 0) {
      st.melds = st.melds.filter((m) => !meldIdsToDrop.has(m.id));
    }
  }

  return true;
}
