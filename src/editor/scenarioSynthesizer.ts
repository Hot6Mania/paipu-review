/**
 * Snapshot-to-MJAI Deterministic Event Synthesizer & Reverse Importer
 * + Smart Opponent Hand Builder (Riichi Tenpai / Melded Shanten / Wall Parity).
 */

import { sortMjaiTiles, TILE_ORDER, TILE_ORDER_3P } from '../engines/boardEdit.ts';
import type { GameMode, MjaiEvent } from '../engines/types.ts';
import {
  calcShanten,
  getTenpaiWaits,
  kindToTileStr,
  tileKind,
} from '../play/riichiGame.ts';
import {
  createEmptySeat,
  defaultStartScore,
  nextScenarioId,
  pnumForMode,
  type ScenarioMeld,
  type ScenarioRiverTile,
  type ScenarioSnapshot,
  type ScenarioSynthesizeOptions,
  type ScenarioSynthesizeResult,
  type WindCode,
} from './scenarioTypes.ts';
import { normalizeEditorTile } from './scenarioShorthand.ts';
import {
  baseTileCode,
  expectedConcealedCount,
  isKanMeld,
  validateScenario,
} from './scenarioValidator.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateRandomSeed(): number {
  return (Date.now() ^ (Math.random() * 0x100000000)) >>> 0;
}

function buildFullDeck(mode: GameMode, akaEnabled: boolean): string[] {
  const deck: string[] = [];
  const kinds = mode === '3p'
    ? [0, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33]
    : Array.from({ length: 34 }, (_, i) => i);
  for (const k of kinds) {
    const isRedFive =
      akaEnabled && ((mode === '4p' && k === 4) || k === 13 || k === 22);
    if (isRedFive) {
      deck.push(kindToTileStr(k, true));
      for (let c = 0; c < 3; c++) deck.push(kindToTileStr(k, false));
    } else {
      for (let c = 0; c < 4; c++) deck.push(kindToTileStr(k, false));
    }
  }
  return deck;
}

function consumeFromPool(pool: string[], tile: string): boolean {
  const idx = pool.indexOf(tile);
  if (idx >= 0) {
    pool.splice(idx, 1);
    return true;
  }
  const k = tileKind(tile);
  const j = pool.findIndex((x) => tileKind(x) === k);
  if (j >= 0) {
    pool.splice(j, 1);
    return true;
  }
  return false;
}

function takeKindFromPool(pool: string[], kind: number, rng: () => number): string | null {
  const idxs: number[] = [];
  for (let i = 0; i < pool.length; i++) {
    if (tileKind(pool[i]) === kind) idxs.push(i);
  }
  if (!idxs.length) return null;
  const pick = idxs[Math.floor(rng() * idxs.length)];
  return pool.splice(pick, 1)[0];
}

function poolKindCounts(pool: string[]): Uint8Array {
  const c = new Uint8Array(34);
  for (const t of pool) {
    const k = tileKind(t);
    if (k >= 0) c[k]++;
  }
  return c;
}

function handToCounts(hand: string[]): Uint8Array {
  const c = new Uint8Array(34);
  for (const t of hand) {
    const k = tileKind(t);
    if (k >= 0) c[k]++;
  }
  return c;
}

function shuffleInPlace<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Construct a legal, non-furiten tenpai hand from `pool` for a Riichi opponent.
 * Uses fast randomized constructive search verified by `calcShanten` & `getTenpaiWaits`.
 */
function buildSmartTenpaiHand(
  pool: string[],
  need: number,
  meldsCount: number,
  avoidWaitKinds: Set<number>,
  mode: GameMode,
  rng: () => number,
): string[] | null {
  const availKinds = mode === '3p'
    ? [0, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33]
    : Array.from({ length: 34 }, (_, i) => i);
  const groupsTotal = Math.floor((need - 1) / 3); // 4 for 13 tiles, 3 for 10 tiles, etc.
  const suits = mode === '3p' ? [9, 18] : [0, 9, 18];

  for (let attempt = 0; attempt < 48; attempt++) {
    const counts = poolKindCounts(pool);
    const chosenKinds: number[] = [];

    const takeK = (k: number): boolean => {
      if (counts[k] <= 0) return false;
      counts[k]--;
      chosenKinds.push(k);
      return true;
    };

    const tryChiitoi = need === 13 && attempt % 7 === 6;
    let ok = true;

    if (tryChiitoi) {
      const pairCands = shuffleInPlace(
        availKinds.filter((k) => counts[k] >= 2),
        rng,
      );
      if (pairCands.length < 6) {
        ok = false;
      } else {
        for (let p = 0; p < 6; p++) {
          takeK(pairCands[p]);
          takeK(pairCands[p]);
        }
        const singleCands = shuffleInPlace(
          availKinds.filter((k) => counts[k] >= 1 && !pairCands.slice(0, 6).includes(k) && !avoidWaitKinds.has(k)),
          rng,
        );
        if (!singleCands.length) ok = false;
        else takeK(singleCands[0]);
      }
    } else {
      // Pick (groupsTotal - 1) complete mentsu (70% sequence, 30% triplet)
      for (let g = 0; g < groupsTotal - 1 && ok; g++) {
        let placed = false;
        const preferSeq = rng() < 0.72;
        const trySeq = () => {
          const seqStarts: number[] = [];
          for (const base of suits) {
            for (let off = 0; off <= 6; off++) {
              const s0 = base + off;
              if (counts[s0] >= 1 && counts[s0 + 1] >= 1 && counts[s0 + 2] >= 1) {
                seqStarts.push(s0);
              }
            }
          }
          if (!seqStarts.length) return false;
          const s0 = seqStarts[Math.floor(rng() * seqStarts.length)];
          takeK(s0);
          takeK(s0 + 1);
          takeK(s0 + 2);
          return true;
        };
        const tryTrip = () => {
          const tripCands = availKinds.filter((k) => counts[k] >= 3);
          if (!tripCands.length) return false;
          const k = tripCands[Math.floor(rng() * tripCands.length)];
          takeK(k);
          takeK(k);
          takeK(k);
          return true;
        };
        placed = preferSeq ? trySeq() || tryTrip() : tryTrip() || trySeq();
        if (!placed) ok = false;
      }

      // Pick 1 pair (jantou) + 1 taatsu (2-tile wait) — or 1 pair + 1 single for tanki
      if (ok && groupsTotal >= 1) {
        const pairCands = shuffleInPlace(
          availKinds.filter((k) => counts[k] >= 2),
          rng,
        );
        if (!pairCands.length) {
          ok = false;
        } else {
          const pk = pairCands[0];
          takeK(pk);
          takeK(pk);

          // Build taatsu avoiding furiten waits
          const taatsuOpts: Array<[number, number]> = [];
          for (const base of suits) {
            for (let off = 0; off <= 7; off++) {
              const a = base + off;
              const b = a + 1;
              if (counts[a] >= 1 && counts[b] >= 1) {
                const w1 = off > 0 ? a - 1 : -1;
                const w2 = off < 7 ? b + 1 : -1;
                const furiten = (w1 >= 0 && avoidWaitKinds.has(w1)) || (w2 >= 0 && avoidWaitKinds.has(w2));
                if (!furiten) taatsuOpts.push([a, b]);
              }
            }
            for (let off = 0; off <= 6; off++) {
              const a = base + off;
              const c = a + 2;
              const mid = a + 1;
              if (counts[a] >= 1 && counts[c] >= 1 && !avoidWaitKinds.has(mid)) {
                taatsuOpts.push([a, c]);
              }
            }
          }
          // Shanpon option
          for (const k of availKinds) {
            if (counts[k] >= 2 && !avoidWaitKinds.has(k) && !avoidWaitKinds.has(pk)) {
              taatsuOpts.push([k, k]);
            }
          }
          if (!taatsuOpts.length) {
            ok = false;
          } else {
            const [t1, t2] = taatsuOpts[Math.floor(rng() * taatsuOpts.length)];
            takeK(t1);
            takeK(t2);
          }
        }
      } else if (ok && need === 1) {
        const cands = availKinds.filter((k) => counts[k] >= 1 && !avoidWaitKinds.has(k));
        if (!cands.length) ok = false;
        else takeK(cands[Math.floor(rng() * cands.length)]);
      }
    }

    if (!ok || chosenKinds.length !== need) continue;

    const hCounts = new Uint8Array(34);
    for (const k of chosenKinds) hCounts[k]++;
    if (calcShanten(hCounts, meldsCount) !== 0) continue;
    const waits = getTenpaiWaits(hCounts, meldsCount, mode);
    if (!waits.length) continue;
    if (waits.some((w) => avoidWaitKinds.has(w))) continue;
    // Prefer waits where at least 1 winning tile still remains in `counts`
    if (attempt < 32 && !waits.some((w) => counts[w] > 0)) continue;

    // Commit chosen kinds from actual pool
    const result: string[] = [];
    for (const k of chosenKinds) {
      const tile = takeKindFromPool(pool, k, rng);
      if (tile) result.push(tile);
    }
    if (result.length === need) return sortMjaiTiles(result);
  }
  return null;
}

/**
 * Construct a realistic 0~2 shanten hand for non-riichi melded or mid-game opponents.
 */
function buildSmartRealisticHand(
  pool: string[],
  existing: string[],
  need: number,
  meldsCount: number,
  turnCount: number,
  avoidKinds: Set<number>,
  mode: GameMode,
  rng: () => number,
): string[] {
  const hand = [...existing];
  const remainNeed = need - hand.length;
  if (remainNeed <= 0) return sortMjaiTiles(hand.slice(0, need));

  const targetMentsu =
    meldsCount >= 2
      ? Math.max(0, Math.floor((remainNeed - 1) / 3))
      : meldsCount === 1
        ? Math.min(2, Math.floor(remainNeed / 3))
        : turnCount >= 10
          ? 2
          : turnCount >= 5
            ? 1
            : 0;

  const suits = mode === '3p' ? [9, 18] : [0, 9, 18];

  for (let g = 0; g < targetMentsu && hand.length + 3 <= need; g++) {
    const counts = poolKindCounts(pool);
    const seqs: number[] = [];
    for (const base of suits) {
      for (let off = 0; off <= 6; off++) {
        const s0 = base + off;
        if (counts[s0] >= 1 && counts[s0 + 1] >= 1 && counts[s0 + 2] >= 1) {
          seqs.push(s0);
        }
      }
    }
    if (seqs.length > 0 && rng() < 0.78) {
      const s0 = seqs[Math.floor(rng() * seqs.length)];
      const t0 = takeKindFromPool(pool, s0, rng);
      const t1 = takeKindFromPool(pool, s0 + 1, rng);
      const t2 = takeKindFromPool(pool, s0 + 2, rng);
      if (t0 && t1 && t2) hand.push(t0, t1, t2);
    } else {
      const trips: number[] = [];
      for (let k = 0; k < 34; k++) if (counts[k] >= 3 && !avoidKinds.has(k)) trips.push(k);
      if (trips.length > 0) {
        const k = trips[Math.floor(rng() * trips.length)];
        const t0 = takeKindFromPool(pool, k, rng);
        const t1 = takeKindFromPool(pool, k, rng);
        const t2 = takeKindFromPool(pool, k, rng);
        if (t0 && t1 && t2) hand.push(t0, t1, t2);
      }
    }
  }

  // Add a pair if helpful
  if ((meldsCount >= 1 || turnCount >= 5) && hand.length + 2 <= need) {
    const counts = poolKindCounts(pool);
    const pairs: number[] = [];
    for (let k = 0; k < 34; k++) if (counts[k] >= 2 && !avoidKinds.has(k)) pairs.push(k);
    if (pairs.length > 0) {
      const pk = pairs[Math.floor(rng() * pairs.length)];
      const t0 = takeKindFromPool(pool, pk, rng);
      const t1 = takeKindFromPool(pool, pk, rng);
      if (t0 && t1) hand.push(t0, t1);
    }
  }

  // Fill remaining slots preferring non-discarded tiles
  while (hand.length < need && pool.length > 0) {
    let pickIdx = -1;
    if (avoidKinds.size > 0) {
      const goodIdxs: number[] = [];
      for (let i = 0; i < pool.length; i++) {
        if (!avoidKinds.has(tileKind(pool[i]))) goodIdxs.push(i);
      }
      if (goodIdxs.length > 0) {
        pickIdx = goodIdxs[Math.floor(rng() * goodIdxs.length)];
      }
    }
    if (pickIdx < 0) pickIdx = Math.floor(rng() * pool.length);
    hand.push(pool.splice(pickIdx, 1)[0]);
  }

  return sortMjaiTiles(hand);
}

/**
 * Try to minimally patch `sourceEvents` (the real MJAI prefix imported into the editor)
 * when the river/meld/turn timeline still matches `snap`, preserving 100% of the real
 * haipai & per-turn draw sequence (手順) instead of re-synthesizing from scratch.
 */
function tryReconcileSourceEvents(
  snap: ScenarioSnapshot,
  sourceEvents: MjaiEvent[],
  finalHands: string[][],
  startScores: number[],
  startKyotaku: number,
  pnum: 3 | 4,
): MjaiEvent[] | null {
  if (!sourceEvents.length || sourceEvents[0]?.type !== 'start_kyoku') return null;

  const events: MjaiEvent[] = [];
  for (const raw of sourceEvents) {
    if (!raw || typeof raw !== 'object') continue;
    const et = String(raw.type || '');
    if (et === 'hora' || et === 'ryukyoku' || et === 'end_kyoku' || et === 'end_game') break;
    events.push(structuredClone(raw));
  }
  if (!events.length || events[0].type !== 'start_kyoku') return null;

  const sk = events[0];
  const srcBakaze = String(sk.bakaze || 'E').toUpperCase();
  const srcKyoku = Math.max(1, Math.min(pnum, Number(sk.kyoku ?? 1)));
  const srcOya = Math.max(0, Math.min(pnum - 1, Number(sk.oya ?? (srcKyoku - 1) % pnum)));
  if (srcBakaze !== snap.bakaze || srcKyoku !== snap.kyoku || srcOya !== snap.oya) return null;

  type TileSrc = { kind: 'start'; seat: number; pos: number } | { kind: 'tsumo'; evIdx: number };
  const seatSources: Array<Array<{ src: TileSrc; tile: string }>> = Array.from({ length: pnum }, () => []);
  const rivers: Array<Array<{ tile: string; riichi: boolean; calledBySeat: number | null; evIdx: number }>> =
    Array.from({ length: pnum }, () => []);
  const melds: Array<Array<{ type: string; tiles: string[] }>> = Array.from({ length: pnum }, () => []);
  const kitaCounts = new Array<number>(pnum).fill(0);
  const doraEventIdxs: number[] = [];

  const tehais = Array.isArray(sk.tehais) ? (sk.tehais as unknown[][]) : [];
  if (tehais.length < pnum) return null;
  sk.tehais = Array.from({ length: pnum }, (_, s) => {
    const h = Array.isArray(tehais[s]) ? tehais[s].map((t) => normalizeEditorTile(String(t))) : [];
    return h;
  });
  for (let s = 0; s < pnum; s++) {
    const h = (sk.tehais as string[][])[s];
    if (h.length !== 13) return null;
    for (let pos = 0; pos < h.length; pos++) {
      seatSources[s].push({ src: { kind: 'start', seat: s, pos }, tile: h[pos] });
    }
  }

  const popSrc = (s: number, tile: string, preferLatest: boolean): boolean => {
    const arr = seatSources[s];
    if (preferLatest) {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i].tile === tile) {
          arr.splice(i, 1);
          return true;
        }
      }
    } else {
      for (let i = 0; i < arr.length; i++) {
        if (arr[i].tile === tile) {
          arr.splice(i, 1);
          return true;
        }
      }
    }
    return false;
  };

  let pendingReachSeat = -1;
  let lastDiscard: { seat: number; idx: number } | null = null;
  let lastActor = srcOya;
  let lastType = 'start_kyoku';
  let lastHeroTsumoEvIdx = -1;

  for (let i = 1; i < events.length; i++) {
    const ev = events[i];
    const et = String(ev.type || '');
    const actor = Number(ev.actor ?? -1);
    if (et === 'tsumo') {
      if (actor < 0 || actor >= pnum) return null;
      const pai = normalizeEditorTile(String(ev.pai ?? ''));
      ev.pai = pai;
      seatSources[actor].push({ src: { kind: 'tsumo', evIdx: i }, tile: pai });
      if (actor === snap.heroSeat) lastHeroTsumoEvIdx = i;
      lastActor = actor;
      lastType = 'tsumo';
    } else if (et === 'reach') {
      if (actor < 0 || actor >= pnum) return null;
      pendingReachSeat = actor;
      lastActor = actor;
      lastType = 'reach';
    } else if (et === 'dahai') {
      if (actor < 0 || actor >= pnum) return null;
      const pai = normalizeEditorTile(String(ev.pai ?? ''));
      ev.pai = pai;
      if (!popSrc(actor, pai, Boolean(ev.tsumogiri))) return null;
      const isR = pendingReachSeat === actor;
      if (isR) pendingReachSeat = -1;
      rivers[actor].push({ tile: pai, riichi: isR, calledBySeat: null, evIdx: i });
      lastDiscard = { seat: actor, idx: rivers[actor].length - 1 };
      lastActor = actor;
      lastType = 'dahai';
    } else if (et === 'chi' || et === 'pon' || et === 'daiminkan') {
      if (actor < 0 || actor >= pnum) return null;
      const pai = normalizeEditorTile(String(ev.pai ?? ''));
      const consumed = (Array.isArray(ev.consumed) ? ev.consumed : []).map((x) => normalizeEditorTile(String(x)));
      ev.pai = pai;
      ev.consumed = consumed;
      for (const c of consumed) {
        if (!popSrc(actor, c, true)) return null;
      }
      if (lastDiscard) {
        rivers[lastDiscard.seat][lastDiscard.idx].calledBySeat = actor;
      }
      melds[actor].push({ type: et, tiles: sortMjaiTiles([pai, ...consumed]) });
      lastDiscard = null;
      lastActor = actor;
      lastType = et;
    } else if (et === 'ankan') {
      if (actor < 0 || actor >= pnum) return null;
      const consumed = (Array.isArray(ev.consumed) ? ev.consumed : []).map((x) => normalizeEditorTile(String(x)));
      ev.consumed = consumed;
      for (const c of consumed) {
        if (!popSrc(actor, c, true)) return null;
      }
      melds[actor].push({ type: 'ankan', tiles: sortMjaiTiles(consumed) });
      lastActor = actor;
      lastType = 'ankan';
    } else if (et === 'kakan') {
      if (actor < 0 || actor >= pnum) return null;
      const pai = normalizeEditorTile(String(ev.pai ?? ''));
      ev.pai = pai;
      if (!popSrc(actor, pai, true)) return null;
      const pm = melds[actor].find((m) => m.type === 'pon' && baseTileCode(m.tiles[0]) === baseTileCode(pai));
      if (!pm) return null;
      pm.type = 'kakan';
      pm.tiles = sortMjaiTiles([...pm.tiles, pai]);
      lastActor = actor;
      lastType = 'kakan';
    } else if (et === 'kita' || et === 'nukidora') {
      if (actor < 0 || actor >= pnum) return null;
      if (!popSrc(actor, 'N', true)) return null;
      ev.type = 'kita';
      ev.pai = 'N';
      kitaCounts[actor] += 1;
      lastActor = actor;
      lastType = 'kita';
    } else if (et === 'dora' && ev.dora_marker) {
      doraEventIdxs.push(i);
    }
  }

  // Verify rivers, melds, kitas, dora count, and turn state still match `snap`
  if (snap.doraIndicators.length !== 1 + doraEventIdxs.length) return null;
  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    if (kitaCounts[s] !== (st.kitaCount || 0)) return null;
    if (rivers[s].length !== st.river.length) return null;
    for (let j = 0; j < rivers[s].length; j++) {
      const a = rivers[s][j];
      const b = st.river[j];
      if (a.tile !== b.tile || a.riichi !== Boolean(b.riichi)) return null;
      if ((a.calledBySeat ?? null) !== (b.calledBySeat ?? null)) return null;
      events[a.evIdx].tsumogiri = Boolean(b.tsumogiri);
    }
    if (melds[s].length !== st.melds.length) return null;
    for (let j = 0; j < melds[s].length; j++) {
      const a = melds[s][j];
      const b = st.melds[j];
      const bt = sortMjaiTiles(b.tiles);
      if (a.type !== b.type || a.tiles.length !== bt.length || a.tiles.some((t, k) => t !== bt[k])) {
        return null;
      }
    }
  }

  if (snap.turn.kind === 'self_tsumo') {
    if (lastType !== 'tsumo' || lastActor !== snap.heroSeat || lastHeroTsumoEvIdx < 0 || !snap.turn.drawnTile) {
      return null;
    }
  } else if (snap.turn.kind === 'self_after_call') {
    if ((lastType !== 'chi' && lastType !== 'pon') || lastActor !== snap.heroSeat) return null;
  } else {
    if (lastType !== 'dahai' || lastActor !== snap.turn.triggerSeat) return null;
  }

  // Patch round header metadata (scores, honba, kyotaku, dora indicators)
  sk.honba = snap.honba;
  sk.kyotaku = startKyotaku;
  sk.scores = [...startScores];
  sk.dora_marker = snap.doraIndicators[0] || '1p';
  for (let di = 0; di < doraEventIdxs.length; di++) {
    events[doraEventIdxs[di]].dora_marker = snap.doraIndicators[di + 1];
  }

  const writeSrc = (src: TileSrc, tile: string) => {
    if (src.kind === 'start') {
      (sk.tehais as string[][])[src.seat][src.pos] = tile;
    } else {
      events[src.evIdx].pai = tile;
    }
  };

  // Minimally patch ONLY changed tiles still present in each seat's final hand
  for (let s = 0; s < pnum; s++) {
    const remainingSrcs = [...seatSources[s]];
    if (s === snap.heroSeat && snap.turn.kind === 'self_tsumo' && snap.turn.drawnTile) {
      const drawnIdx = remainingSrcs.findIndex(
        (x) => x.src.kind === 'tsumo' && x.src.evIdx === lastHeroTsumoEvIdx,
      );
      if (drawnIdx < 0) return null;
      const drawnEntry = remainingSrcs.splice(drawnIdx, 1)[0];
      writeSrc(drawnEntry.src, snap.turn.drawnTile);
    }

    const target = [...finalHands[s]];
    if (remainingSrcs.length !== target.length) return null;

    const unmatchedSrcs: Array<{ src: TileSrc; tile: string }> = [];
    for (const entry of remainingSrcs) {
      const ti = target.indexOf(entry.tile);
      if (ti >= 0) {
        target.splice(ti, 1);
      } else {
        unmatchedSrcs.push(entry);
      }
    }
    if (unmatchedSrcs.length !== target.length) return null;
    for (let k = 0; k < unmatchedSrcs.length; k++) {
      writeSrc(unmatchedSrcs[k].src, target[k]);
    }
    (sk.tehais as string[][])[s] = sortMjaiTiles((sk.tehais as string[][])[s]);
  }

  return events;
}

/**
 * Synthesize a 100% legal MJAI event stream (`start_kyoku` ... final trigger event)
 * from a `ScenarioSnapshot` using Source-Event Reconciliation (when imported)
 * or Forward Timeline Walk + Backward Tile Conservation.
 */
export function synthesizeScenarioEvents(
  inputSnap: ScenarioSnapshot,
  opts: ScenarioSynthesizeOptions = {},
): ScenarioSynthesizeResult {
  const val = validateScenario(inputSnap);
  if (!val.ok) {
    throw new Error(val.issues.find((i) => i.severity === 'error')?.message ?? '국면이 마작 규칙에 맞지 않습니다.');
  }

  const pnum = pnumForMode(inputSnap.mode);
  const rng = mulberry32(opts.seed ?? generateRandomSeed());
  const oppMode = opts.opponentHandMode ?? inputSnap.opponentHandMode ?? 'random';

  // Clone snapshot when any river contains `?` unknown tiles so UI retains `?` while synthesis stays 100% legal
  const hasUnknownRiver = inputSnap.seats.some((st) =>
    st.river.some((r) => r.unknown || r.tile === '?'),
  );
  const snap: ScenarioSnapshot = hasUnknownRiver ? structuredClone(inputSnap) : inputSnap;

  // 1. Build remaining physical pool after removing all known public tiles & hero hand
  const pool = shuffleInPlace(buildFullDeck(snap.mode, snap.akaEnabled), rng);
  for (const d of snap.doraIndicators) consumeFromPool(pool, d);
  for (let s = 0; s < pnum; s++) {
    const st = snap.seats[s];
    for (const r of st.river) {
      if (!r.calledByMeldId && !r.unknown && r.tile !== '?') consumeFromPool(pool, r.tile);
    }
    for (const m of st.melds) {
      for (const t of m.tiles) consumeFromPool(pool, t);
    }
    for (let k = 0; k < (st.kitaCount || 0); k++) consumeFromPool(pool, 'N');
  }

  const finalHands: string[][] = Array.from({ length: pnum }, () => []);
  // Hero hand (+ drawnTile if self_tsumo)
  const heroSt = snap.seats[snap.heroSeat];
  finalHands[snap.heroSeat] = [...heroSt.hand];
  for (const t of heroSt.hand) consumeFromPool(pool, t);
  if (snap.turn.kind === 'self_tsumo' && snap.turn.drawnTile) {
    consumeFromPool(pool, snap.turn.drawnTile);
  }

  // Resolve any `?` unknown river tiles from the remaining unseen physical pool
  // (preferring neutral non-red tiles so probability completion stays realistic and 100% legal)
  if (hasUnknownRiver) {
    for (let s = 0; s < pnum; s++) {
      for (const r of snap.seats[s].river) {
        if (!r.unknown && r.tile !== '?') continue;
        if (pool.length === 0) {
          throw new Error('남은 패가 부족해 미확인(?) 버림패를 보완할 수 없습니다.');
        }
        const nonRedIdx = pool.findIndex((t) => !t.endsWith('r'));
        const pickIdx = nonRedIdx >= 0 ? nonRedIdx : 0;
        r.tile = pool.splice(pickIdx, 1)[0];
        r.unknown = false;
      }
    }
  }

  // Consume ONLY explicitly user-pinned opponent hands; all other hidden tiles are randomly shuffled!
  const needsOppFill: number[] = [];
  for (let s = 0; s < pnum; s++) {
    if (s === snap.heroSeat) continue;
    const st = snap.seats[s];
    const need = expectedConcealedCount(st.melds.length);
    if (st.handPinned && st.hand.length === need) {
      const backupPool = [...pool];
      let allFit = true;
      for (const t of st.hand) {
        if (!consumeFromPool(pool, t)) {
          allFit = false;
          break;
        }
      }
      if (allFit) {
        finalHands[s] = sortMjaiTiles(st.hand);
        continue;
      }
      pool.length = 0;
      pool.push(...backupPool);
    }
    if (st.handPinned && st.hand.length > 0 && st.hand.length < need) {
      for (const t of st.hand) {
        if (consumeFromPool(pool, t)) finalHands[s].push(t);
      }
    }
    needsOppFill.push(s);
  }

  // Fill remaining opponents (Riichi opponents FIRST so they get best non-furiten tenpai!)
  needsOppFill.sort((a, b) => Number(snap.seats[b].riichi) - Number(snap.seats[a].riichi));
  for (const s of needsOppFill) {
    const st = snap.seats[s];
    const need = expectedConcealedCount(st.melds.length);
    const riverKinds = new Set(st.river.map((r) => tileKind(r.tile)).filter((k) => k >= 0));

    // Automatically construct a randomized legal non-furiten tenpai hand for any unpinned Riichi opponent
    // (so Riichi opponents are always valid tenpai for Play-On, while every other hidden tile & wall stays randomly shuffled!)
    if (st.riichi && finalHands[s].length === 0) {
      const tenpai = buildSmartTenpaiHand(pool, need, st.melds.length, riverKinds, snap.mode, rng);
      if (tenpai) {
        finalHands[s] = tenpai;
        continue;
      }
    }
    if (oppMode === 'smart') {
      finalHands[s] = buildSmartRealisticHand(
        pool,
        finalHands[s],
        need,
        st.melds.length,
        st.river.length,
        riverKinds,
        snap.mode,
        rng,
      );
    } else {
      while (finalHands[s].length < need && pool.length > 0) {
        finalHands[s].push(pool.pop()!);
      }
      finalHands[s] = sortMjaiTiles(finalHands[s]);
    }
  }

  // 2. Prepare start_kyoku scores & kyotaku by reversing accepted riichis
  const pendingOppRiichiSeat =
    snap.turn.kind === 'opp_discard' &&
    snap.turn.triggerSeat != null &&
    snap.seats[snap.turn.triggerSeat]?.river.at(-1)?.riichi
      ? snap.turn.triggerSeat
      : -1;

  let acceptedRiichiCount = 0;
  const startScores = Array.from({ length: pnum }, (_, s) => {
    const st = snap.seats[s];
    const accepted = st.riichi && s !== pendingOppRiichiSeat;
    if (accepted) acceptedRiichiCount += 1;
    return st.score + (accepted ? 1000 : 0);
  });
  const startKyotaku = Math.max(0, snap.kyotaku - acceptedRiichiCount);

  // 2.5 Fast-path: if this snapshot came from real `sourceEvents` and rivers/melds still match,
  // preserve 100% of the real haipai & draw progression (手順) and minimally patch modified tiles!
  if (opts.sourceEvents && opts.sourceEvents.length > 0 && !hasUnknownRiver) {
    const reconciled = tryReconcileSourceEvents(
      snap,
      opts.sourceEvents,
      finalHands,
      startScores,
      startKyotaku,
      pnum,
    );
    if (reconciled) {
      const stepIdx = reconciled.length;
      if (opts.appendRyukyokuTail) {
        reconciled.push({ type: 'ryukyoku', deltas: new Array(pnum).fill(0) });
        reconciled.push({ type: 'end_kyoku' });
      }
      const deadWallCount = Math.max(0, 14 - snap.doraIndicators.length);
      const remainingWall = Math.max(0, pool.length - deadWallCount);
      return {
        events: reconciled,
        stepIdx,
        remainingWall,
        deadWallCount,
        synthesizedHands: finalHands,
      };
    }
  }

  // 3. Forward Timeline Walk with placeholder tsumos (`'__TSUMO__'`) to be resolved backwards
  interface RawStep {
    ev: MjaiEvent;
    seat: number;
    kind:
      | 'tsumo'
      | 'dahai'
      | 'reach'
      | 'reach_accepted'
      | 'chi'
      | 'pon'
      | 'daiminkan'
      | 'ankan'
      | 'kakan'
      | 'kita'
      | 'dora';
  }
  const steps: RawStep[] = [];
  const cursors = new Array(pnum).fill(0);
  const lens = Array.from({ length: pnum }, (_, s) => snap.seats[s].river.length);

  // Build meld lookup and track pending ankans / kakans / kitas / extra doras
  const meldById = new Map<string, { seat: number; meld: ScenarioMeld }>();
  const pendingAnkans: ScenarioMeld[][] = Array.from({ length: pnum }, () => []);
  const pendingKakans: Array<Array<{ meld: ScenarioMeld; ponEmitted: boolean }>> = Array.from({ length: pnum }, () => []);
  const pendingKitas: number[] = Array.from({ length: pnum }, (_, s) => snap.seats[s].kitaCount || 0);
  const extraDoras = snap.doraIndicators.slice(1);
  let pendingDeferredDora = 0;

  for (let s = 0; s < pnum; s++) {
    for (const m of snap.seats[s].melds) {
      meldById.set(m.id, { seat: s, meld: m });
      if (m.type === 'ankan') pendingAnkans[s].push(m);
      if (m.type === 'kakan') pendingKakans[s].push({ meld: m, ponEmitted: false });
    }
  }

  const flushDeferredDoras = () => {
    while (pendingDeferredDora > 0 && extraDoras.length > 0) {
      pendingDeferredDora--;
      const dm = extraDoras.shift()!;
      steps.push({ ev: { type: 'dora', dora_marker: dm }, seat: -1, kind: 'dora' });
    }
  };

  const emitOwnExtrasIfReady = (seat: number, isBeforeFinalTurn: boolean) => {
    // Emit kitas and ankans/kakans before discarding on pre-riichi turns (flushing before riichi declaration!)
    const curDiscardIdx = isBeforeFinalTurn ? cursors[seat] : Math.max(0, cursors[seat] - 1);
    const remainingDiscards = Math.max(0, lens[seat] - curDiscardIdx);
    const riichiIdx = snap.seats[seat].river.findIndex((r) => r.riichi);
    const seatAlreadyInRiichi = riichiIdx >= 0 && curDiscardIdx > riichiIdx;
    const preRiichiRemaining = riichiIdx >= 0 ? Math.max(0, riichiIdx - curDiscardIdx + 1) : remainingDiscards;
    const shouldFlushNow = preRiichiRemaining <= 1 || isBeforeFinalTurn;

    if (!seatAlreadyInRiichi) {
      while (pendingKitas[seat] > 0 && (shouldFlushNow || pendingKitas[seat] >= preRiichiRemaining)) {
        pendingKitas[seat]--;
        steps.push({ ev: { type: 'kita', actor: seat, pai: 'N' }, seat, kind: 'kita' });
        steps.push({ ev: { type: 'tsumo', actor: seat, pai: '__TSUMO__' }, seat, kind: 'tsumo' });
      }
      while (pendingAnkans[seat].length > 0 && (shouldFlushNow || pendingAnkans[seat].length >= preRiichiRemaining)) {
        const ak = pendingAnkans[seat].shift()!;
        steps.push({ ev: { type: 'ankan', actor: seat, consumed: [...ak.tiles] }, seat, kind: 'ankan' });
        if (extraDoras.length > 0) {
          const dm = extraDoras.shift()!;
          steps.push({ ev: { type: 'dora', dora_marker: dm }, seat: -1, kind: 'dora' });
        }
        steps.push({ ev: { type: 'tsumo', actor: seat, pai: '__TSUMO__' }, seat, kind: 'tsumo' });
      }
      for (const kk of pendingKakans[seat]) {
        if (kk.ponEmitted && shouldFlushNow) {
          kk.ponEmitted = false;
          const added = kk.meld.addedTile || kk.meld.tiles[3];
          const baseConsumed = kk.meld.tiles.filter((_, i) => i < 3);
          steps.push({
            ev: { type: 'kakan', actor: seat, pai: added, consumed: baseConsumed },
            seat,
            kind: 'kakan',
          });
          pendingDeferredDora += 1;
          steps.push({ ev: { type: 'tsumo', actor: seat, pai: '__TSUMO__' }, seat, kind: 'tsumo' });
        }
      }
    }
  };

  let actor = snap.oya;
  let afterCall = false;
  const allExhausted = () => cursors.every((c, s) => c >= lens[s]);

  for (let guard = 0; guard < 240; guard++) {
    if (snap.turn.kind === 'self_tsumo' && actor === snap.heroSeat && !afterCall && allExhausted()) {
      // Hero's final draw (and any remaining hero kitas/ankans/kakans before the final draw)
      if (
        pendingKitas[actor] > 0 ||
        pendingAnkans[actor].length > 0 ||
        pendingKakans[actor].some((x) => x.ponEmitted)
      ) {
        steps.push({ ev: { type: 'tsumo', actor, pai: '__TSUMO__' }, seat: actor, kind: 'tsumo' });
        emitOwnExtrasIfReady(actor, true);
        // Last emitted tsumo becomes hero's actual drawnTile!
        const lastTsumo = steps[steps.length - 1];
        if (lastTsumo && lastTsumo.kind === 'tsumo') {
          lastTsumo.ev.pai = snap.turn.drawnTile || '1m';
        }
      } else {
        steps.push({
          ev: { type: 'tsumo', actor, pai: snap.turn.drawnTile || '1m' },
          seat: actor,
          kind: 'tsumo',
        });
      }
      break;
    }

    if (snap.turn.kind === 'self_after_call' && actor === snap.heroSeat && afterCall && allExhausted()) {
      break;
    }

    if (cursors[actor] >= lens[actor]) {
      throw new Error('버림패 순차 시뮬레이션이 완료되지 못했습니다.');
    }

    const r = snap.seats[actor].river[cursors[actor]++];
    if (!afterCall) {
      steps.push({ ev: { type: 'tsumo', actor, pai: '__TSUMO__' }, seat: actor, kind: 'tsumo' });
      emitOwnExtrasIfReady(actor, false);
    }

    if (r.riichi) {
      steps.push({ ev: { type: 'reach', actor }, seat: actor, kind: 'reach' });
    }
    const effTsumogiri = afterCall ? false : Boolean(r.tsumogiri);
    steps.push({
      ev: { type: 'dahai', actor, pai: r.tile, tsumogiri: effTsumogiri },
      seat: actor,
      kind: 'dahai',
    });
    flushDeferredDoras();

    // Stop right here if this is the target opp_discard reaction point
    if (
      snap.turn.kind === 'opp_discard' &&
      actor === snap.turn.triggerSeat &&
      !r.calledByMeldId &&
      allExhausted()
    ) {
      break;
    }

    if (r.calledByMeldId) {
      const linked = meldById.get(r.calledByMeldId);
      if (linked && linked.seat !== actor) {
        // Riichi stick is accepted even when declaration tile is called (only Ron cancels it)
        if (r.riichi) {
          steps.push({ ev: { type: 'reach_accepted', actor }, seat: actor, kind: 'reach_accepted' });
        }
        const m = linked.meld;
        const caller = linked.seat;
        if (m.type === 'kakan') {
          // Emit initial pon now; kakan will fire on caller's later turn
          const added = m.addedTile || m.tiles[3];
          const called = m.called || m.tiles[0];
          const rest = [...m.tiles];
          const addIdx = rest.lastIndexOf(added);
          if (addIdx >= 0) rest.splice(addIdx, 1);
          const calIdx = rest.indexOf(called);
          if (calIdx >= 0) rest.splice(calIdx, 1);
          steps.push({
            ev: { type: 'pon', actor: caller, target: actor, pai: called, consumed: rest },
            seat: caller,
            kind: 'pon',
          });
          const kkEntry = pendingKakans[caller].find((x) => x.meld.id === m.id);
          if (kkEntry) kkEntry.ponEmitted = true;
          actor = caller;
          afterCall = true;
        } else if (m.type === 'daiminkan') {
          const called = m.called || m.tiles[0];
          const cons = m.consumed.length === 3 ? [...m.consumed] : m.tiles.filter((_, i) => i !== 0);
          steps.push({
            ev: { type: 'daiminkan', actor: caller, target: actor, pai: called, consumed: cons },
            seat: caller,
            kind: 'daiminkan',
          });
          pendingDeferredDora += 1;
          actor = caller;
          afterCall = false; // Next iteration emits rinshan tsumo!
        } else {
          // chi or pon
          const called = m.called || m.tiles[0];
          const cons =
            m.consumed.length === 2
              ? [...m.consumed]
              : (() => {
                  const cp = [...m.tiles];
                  const ci = cp.indexOf(called);
                  if (ci >= 0) cp.splice(ci, 1);
                  return cp;
                })();
          steps.push({
            ev: { type: m.type, actor: caller, target: actor, pai: called, consumed: cons },
            seat: caller,
            kind: m.type,
          });
          actor = caller;
          afterCall = true;
        }
        continue;
      }
    }

    if (r.riichi) {
      steps.push({ ev: { type: 'reach_accepted', actor }, seat: actor, kind: 'reach_accepted' });
    }
    actor = (actor + 1) % pnum;
    afterCall = false;
  }

  // 4. Backward Tile Conservation per seat -> exact 13-tile start_kyoku.tehais & exact tsumo.pai
  const startTehais: string[][] = Array.from({ length: pnum }, () => []);

  for (let s = 0; s < pnum; s++) {
    // Track whether each tile came from the final hand vs was pushed back from a later discard,
    // so earlier tedashi turns draw final-hand tiles first instead of cycling discarded tiles back into mid-game draws.
    const curHand: Array<{ tile: string; fromFinal: boolean }> = finalHands[s].map((tile) => ({
      tile,
      fromFinal: true,
    }));
    // If hero's final event is tsumo(drawnTile), finalHands[heroSeat] already excludes drawnTile!
    const seatStepIdxs: number[] = [];
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].seat === s) seatStepIdxs.push(i);
    }

    let pos = seatStepIdxs.length - 1;
    // Skip the very last hero tsumo since finalHands[heroSeat] is pre-draw 13-3m tiles
    if (
      s === snap.heroSeat &&
      snap.turn.kind === 'self_tsumo' &&
      pos >= 0 &&
      steps[seatStepIdxs[pos]].kind === 'tsumo'
    ) {
      pos--;
    }

    while (pos >= 0) {
      const stIdx = seatStepIdxs[pos];
      const st = steps[stIdx];
      const prevSt = pos > 0 ? steps[seatStepIdxs[pos - 1]] : null;

      if (st.kind === 'dahai') {
        const pai = String(st.ev.pai);
        const isTsumogiri = Boolean(st.ev.tsumogiri);
        // Check if immediately preceded (ignoring reach) by a tsumo
        let tsumoPos = pos - 1;
        if (tsumoPos >= 0 && steps[seatStepIdxs[tsumoPos]].kind === 'reach') {
          tsumoPos--;
        }
        const hasTsumo = tsumoPos >= 0 && steps[seatStepIdxs[tsumoPos]].kind === 'tsumo';

        if (hasTsumo) {
          const tsumoEv = steps[seatStepIdxs[tsumoPos]].ev;
          if (isTsumogiri) {
            tsumoEv.pai = pai;
          } else {
            // Tedashi: prefer drawing a tile from the original final hand (avoiding immediate re-draw of later discards)
            let pickIdx = curHand.findIndex((x) => x.fromFinal && x.tile !== pai);
            if (pickIdx < 0) pickIdx = curHand.findIndex((x) => x.tile !== pai);
            if (pickIdx < 0) pickIdx = 0;
            if (curHand.length > 0) {
              const drawnBack = curHand.splice(pickIdx, 1)[0];
              tsumoEv.pai = drawnBack.tile;
              curHand.push({ tile: pai, fromFinal: false });
            } else {
              tsumoEv.pai = pai;
              st.ev.tsumogiri = true;
            }
          }
          pos = tsumoPos - 1;
          continue;
        } else {
          // Post chi/pon discard (no preceding tsumo)
          curHand.push({ tile: pai, fromFinal: false });
          pos--;
          continue;
        }
      }

      if (st.kind === 'chi' || st.kind === 'pon' || st.kind === 'daiminkan' || st.kind === 'ankan') {
        const cons = (st.ev.consumed as string[]) || [];
        for (const c of cons) curHand.push({ tile: c, fromFinal: true });
        pos--;
        continue;
      }

      if (st.kind === 'kakan') {
        curHand.push({ tile: String(st.ev.pai), fromFinal: true });
        pos--;
        continue;
      }

      if (st.kind === 'kita') {
        curHand.push({ tile: 'N', fromFinal: false });
        pos--;
        continue;
      }

      if (st.kind === 'tsumo') {
        // Unpaired tsumo (e.g., before kita/ankan/kakan)
        if (st.ev.pai === '__TSUMO__') {
          if (curHand.length > 0) {
            let pickIdx = -1;
            for (let ci = curHand.length - 1; ci >= 0; ci--) {
              if (curHand[ci].fromFinal) {
                pickIdx = ci;
                break;
              }
            }
            if (pickIdx < 0) pickIdx = curHand.length - 1;
            st.ev.pai = curHand.splice(pickIdx, 1)[0].tile;
          } else {
            st.ev.pai = '1p';
          }
        }
        pos--;
        continue;
      }

      void prevSt;
      pos--;
    }

    // Pad or trim safety (mathematically always 13!)
    const rawStart = curHand.map((x) => x.tile);
    while (rawStart.length < 13 && pool.length > 0) rawStart.push(pool.pop()!);
    startTehais[s] = sortMjaiTiles(rawStart.slice(0, 13));
  }

  // 5. Assemble final MJAI event array
  const startEv: MjaiEvent = {
    type: 'start_kyoku',
    bakaze: snap.bakaze,
    dora_marker: snap.doraIndicators[0] || '1p',
    kyoku: snap.kyoku,
    honba: snap.honba,
    kyotaku: startKyotaku,
    oya: snap.oya,
    scores: startScores,
    tehais: startTehais,
  };

  const events: MjaiEvent[] = [startEv, ...steps.map((s) => s.ev)];
  const stepIdx = events.length;

  if (opts.appendRyukyokuTail) {
    events.push({ type: 'ryukyoku', deltas: new Array(pnum).fill(0) });
    events.push({ type: 'end_kyoku' });
  }

  const deadWallCount = Math.max(0, 14 - snap.doraIndicators.length);
  const remainingWall = Math.max(0, pool.length - deadWallCount);

  return {
    events,
    stepIdx,
    remainingWall,
    deadWallCount,
    synthesizedHands: finalHands,
  };
}

/**
 * Reverse-import an MJAI round event stream at any `stepIdx` (e.g. from Review Viewer
 * or Live AI Play) into an editable `ScenarioSnapshot`.
 */
export function importScenarioFromEvents(
  rawEvents: MjaiEvent[],
  opts: {
    mode: GameMode;
    roundType?: 1 | 2 | 3;
    stepIdx?: number;
    heroSeat?: number;
    seatNames?: string[];
    sourceLabel?: string;
  },
): ScenarioSnapshot {
  const pnum = pnumForMode(opts.mode);
  const sk = rawEvents.find((e) => e && e.type === 'start_kyoku');
  if (!sk) {
    throw new Error('start_kyoku 이벤트가 없는 패보입니다.');
  }

  const limit = opts.stepIdx != null ? Math.max(1, Math.min(rawEvents.length, opts.stepIdx)) : rawEvents.length;
  const bakazeRaw = String(sk.bakaze || 'E').toUpperCase();
  const bakaze: WindCode =
    bakazeRaw === 'S' || bakazeRaw === 'W' || bakazeRaw === 'N' ? bakazeRaw : 'E';
  const kyoku = Math.max(1, Math.min(pnum, Number(sk.kyoku ?? 1)));
  const oya = Math.max(0, Math.min(pnum - 1, Number(sk.oya ?? (kyoku - 1) % pnum)));
  const heroSeat = Math.max(0, Math.min(pnum - 1, Number(opts.heroSeat ?? 0)));

  const seats = Array.from({ length: pnum }, (_, s) => {
    const st = createEmptySeat(s, opts.mode);
    st.name = opts.seatNames?.[s] || '';
    st.score = Number(sk.scores?.[s] ?? defaultStartScore(opts.mode));
    const rawH = Array.isArray(sk.tehais?.[s]) ? (sk.tehais![s] as string[]) : [];
    st.hand = rawH.map(normalizeEditorTile).filter((t) => tileKind(t) >= 0);
    st.handPinned = false; // Imported opponent hands remain auto-evictable until user pins them
    return st;
  });

  const doraIndicators: string[] = [normalizeEditorTile(String(sk.dora_marker || '1p'))];
  let honba = Math.max(0, Number(sk.honba ?? 0));
  let kyotaku = Math.max(0, Number(sk.kyotaku ?? 0));

  let pendingReachSeat = -1;
  let lastDiscard: { seat: number; riverTile: ScenarioRiverTile } | null = null;
  let lastActor = oya;
  let lastType = 'start_kyoku';
  let heroDrawn: string | null = null;

  for (let i = 0; i < limit; i++) {
    const ev = rawEvents[i];
    if (!ev || typeof ev !== 'object') continue;
    const et = String(ev.type || '');
    if (et === 'start_kyoku') continue;
    if (et === 'hora' || et === 'ryukyoku' || et === 'end_kyoku' || et === 'end_game') break;

    const actor = Number(ev.actor ?? 0);
    if (et === 'tsumo') {
      const pai = normalizeEditorTile(String(ev.pai ?? ''));
      if (actor >= 0 && actor < pnum && tileKind(pai) >= 0) {
        seats[actor].hand.push(pai);
        if (actor === heroSeat) heroDrawn = pai;
      }
      lastActor = actor;
      lastType = 'tsumo';
    } else if (et === 'reach') {
      pendingReachSeat = actor;
      lastActor = actor;
      lastType = 'reach';
    } else if (et === 'dahai') {
      const pai = normalizeEditorTile(String(ev.pai ?? ''));
      if (actor >= 0 && actor < pnum && pai) {
        const idx = seats[actor].hand.indexOf(pai);
        if (idx >= 0) seats[actor].hand.splice(idx, 1);
        if (actor === heroSeat) heroDrawn = null;
        const isR = pendingReachSeat === actor;
        if (isR) {
          seats[actor].riichi = true;
          seats[actor].ippatsu = true;
          pendingReachSeat = -1;
        } else {
          seats[actor].ippatsu = false;
        }
        const rt: ScenarioRiverTile = {
          id: nextScenarioId('rv'),
          tile: pai,
          tsumogiri: Boolean(ev.tsumogiri),
          riichi: isR,
        };
        seats[actor].river.push(rt);
        lastDiscard = { seat: actor, riverTile: rt };
      }
      lastActor = actor;
      lastType = 'dahai';
    } else if (et === 'reach_accepted') {
      if (actor >= 0 && actor < pnum) {
        seats[actor].riichi = true;
        seats[actor].score -= 1000;
        kyotaku += 1;
      }
    } else if (et === 'chi' || et === 'pon' || et === 'daiminkan') {
      const target = Number(ev.target ?? (actor + pnum - 1) % pnum);
      const pai = normalizeEditorTile(String(ev.pai ?? ''));
      const consumed = (Array.isArray(ev.consumed) ? ev.consumed : [])
        .map((x) => normalizeEditorTile(String(x)))
        .filter((t) => tileKind(t) >= 0);
      for (const c of consumed) {
        const idx = seats[actor].hand.indexOf(c);
        if (idx >= 0) seats[actor].hand.splice(idx, 1);
      }
      const meldId = nextScenarioId('ml');
      let riverTileId: string | undefined;
      if (lastDiscard && lastDiscard.seat === target) {
        lastDiscard.riverTile.calledByMeldId = meldId;
        lastDiscard.riverTile.calledBySeat = actor;
        riverTileId = lastDiscard.riverTile.id;
      }
      seats[actor].melds.push({
        id: meldId,
        type: et,
        tiles: sortMjaiTiles([pai, ...consumed]),
        called: pai,
        consumed,
        fromSeat: target,
        riverTileId,
      });
      for (const s of seats) s.ippatsu = false;
      if (actor === heroSeat) heroDrawn = null;
      lastDiscard = null;
      lastActor = actor;
      lastType = et;
    } else if (et === 'ankan') {
      const consumed = (Array.isArray(ev.consumed) ? ev.consumed : [])
        .map((x) => normalizeEditorTile(String(x)))
        .filter((t) => tileKind(t) >= 0);
      for (const c of consumed) {
        const idx = seats[actor].hand.indexOf(c);
        if (idx >= 0) seats[actor].hand.splice(idx, 1);
      }
      seats[actor].melds.push({
        id: nextScenarioId('ml'),
        type: 'ankan',
        tiles: sortMjaiTiles(consumed),
        consumed,
      });
      for (const s of seats) s.ippatsu = false;
      lastActor = actor;
      lastType = 'ankan';
    } else if (et === 'kakan') {
      const pai = normalizeEditorTile(String(ev.pai ?? ''));
      const idx = seats[actor].hand.indexOf(pai);
      if (idx >= 0) seats[actor].hand.splice(idx, 1);
      const pm = seats[actor].melds.find((m) => m.type === 'pon' && baseTileCode(m.tiles[0]) === baseTileCode(pai));
      if (pm) {
        pm.type = 'kakan';
        pm.addedTile = pai;
        pm.tiles = sortMjaiTiles([...pm.tiles, pai]);
      }
      for (const s of seats) s.ippatsu = false;
      lastActor = actor;
      lastType = 'kakan';
    } else if (et === 'kita' || et === 'nukidora') {
      const idx = seats[actor].hand.indexOf('N');
      if (idx >= 0) seats[actor].hand.splice(idx, 1);
      seats[actor].kitaCount += 1;
      for (const s of seats) s.ippatsu = false;
      lastActor = actor;
      lastType = 'kita';
    } else if (et === 'dora' && ev.dora_marker) {
      const dm = normalizeEditorTile(String(ev.dora_marker));
      if (tileKind(dm) >= 0 && doraIndicators.length < 5) doraIndicators.push(dm);
    }
  }

  // Separate hero drawn tile if last event was hero's tsumo (or reach after tsumo)
  let turnKind: ScenarioSnapshot['turn']['kind'] = 'self_tsumo';
  let drawnTile: string | null = null;
  let triggerSeat: number | null = null;

  if ((lastType === 'tsumo' || lastType === 'reach') && lastActor === heroSeat && heroDrawn) {
    turnKind = 'self_tsumo';
    drawnTile = heroDrawn;
    const di = seats[heroSeat].hand.lastIndexOf(heroDrawn);
    if (di >= 0) seats[heroSeat].hand.splice(di, 1);
  } else if ((lastType === 'chi' || lastType === 'pon') && lastActor === heroSeat) {
    turnKind = 'self_after_call';
  } else if (lastType === 'dahai' && lastActor !== heroSeat) {
    turnKind = 'opp_discard';
    triggerSeat = lastActor;
  } else {
    // Fallback: ensure hero hand matches self_tsumo if it has 14 - 3m tiles
    const need = expectedConcealedCount(seats[heroSeat].melds.length);
    if (seats[heroSeat].hand.length === need + 1) {
      drawnTile = seats[heroSeat].hand.pop() ?? null;
      turnKind = 'self_tsumo';
    } else if (lastDiscard && lastDiscard.seat !== heroSeat) {
      turnKind = 'opp_discard';
      triggerSeat = lastDiscard.seat;
    }
  }

  for (let s = 0; s < pnum; s++) {
    seats[s].hand = sortMjaiTiles(seats[s].hand);
  }

  return {
    mode: opts.mode,
    roundType: opts.roundType ?? 3,
    akaEnabled: true,
    bakaze,
    kyoku,
    honba,
    kyotaku,
    oya,
    doraIndicators,
    heroSeat,
    turn: {
      kind: turnKind,
      drawnTile,
      triggerSeat,
    },
    seats,
    opponentHandMode: 'random',
    sourceLabel: opts.sourceLabel,
  };
}
