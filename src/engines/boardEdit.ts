/**
 * Shared 4P & 3P MJAI Board-Edit mutation engine for local What-If ('국면 편집').
 * Ported directly from holo-tracker's holo_tracker/board_edit.py.
 */

import type { MjaiEvent } from './types.ts';

export const TILE_ORDER: readonly string[] = [
  '1m', '2m', '3m', '4m', '5mr', '5m', '6m', '7m', '8m', '9m',
  '1p', '2p', '3p', '4p', '5pr', '5p', '6p', '7p', '8p', '9p',
  '1s', '2s', '3s', '4s', '5sr', '5s', '6s', '7s', '8s', '9s',
  'E', 'S', 'W', 'N', 'P', 'F', 'C',
];
const EXCLUDED_3P = new Set(['2m', '3m', '4m', '5m', '5mr', '6m', '7m', '8m']);
export const TILE_ORDER_3P: readonly string[] = TILE_ORDER.filter((t) => !EXCLUDED_3P.has(t));

const VALID_4P = new Set(TILE_ORDER);
const VALID_3P = new Set(TILE_ORDER_3P);
const TILE_RANK = new Map<string, number>(TILE_ORDER.map((t, i) => [t, i]));
const RED_MAP: Record<string, string> = { '5mr': '5m', '5pr': '5p', '5sr': '5s' };
const RED_BY_SUIT: Record<string, string> = { m: '5mr', p: '5pr', s: '5sr' };
const RED_4P = new Set(['5mr', '5pr', '5sr']);
const NORMAL_5_4P = new Set(['5m', '5p', '5s']);
const RED_3P = new Set(['5pr', '5sr']);
const NORMAL_5_3P = new Set(['5p', '5s']);

export function sortMjaiTiles(tiles: string[]): string[] {
  return [...tiles].sort((a, b) => (TILE_RANK.get(a) ?? 999) - (TILE_RANK.get(b) ?? 999));
}

function baseTile(tc: string): string {
  return RED_MAP[tc] ?? tc;
}

function isSuited(tc: string): boolean {
  const b = baseTile(tc);
  return b.length === 2 && b[0] >= '1' && b[0] <= '9' && 'mps'.includes(b[1]);
}

type TileSrc = { kind: 'start'; seat: number; pos: number } | { kind: 'tsumo'; evIdx: number };

function setSourceTile(prefix: MjaiEvent[], src: TileSrc, newTile: string): void {
  if (src.kind === 'start') {
    (prefix[0].tehais as string[][])[src.seat][src.pos] = newTile;
  } else {
    prefix[src.evIdx].pai = newTile;
  }
}

function getSourceTile(prefix: MjaiEvent[], src: TileSrc): string {
  if (src.kind === 'start') {
    return String((prefix[0].tehais as string[][])[src.seat][src.pos]);
  }
  return String(prefix[src.evIdx].pai ?? '');
}

function detectPnum(startEv: MjaiEvent, explicit?: number): 3 | 4 {
  if (explicit === 3 || explicit === 4) return explicit;
  if (Array.isArray(startEv.scores) && startEv.scores.length === 3) return 3;
  if (Array.isArray(startEv.tehais) && startEv.tehais.length === 3) return 3;
  return 4;
}

export interface BoardSummary {
  hands: string[][];
  drawn: (string | null)[];
  dora: string[];
  rivers: Array<Array<{ tile: string; called: boolean; tsumogiri: boolean }>>;
  melds: Array<
    Array<{ type: string; tiles: string[]; called: string; consumed: string[]; added?: string }>
  >;
  kita: number[];
  scores: number[];
  honba: number;
  kyotaku: number;
}

export function replayBoardSummary(prefix: MjaiEvent[], explicitPnum?: 3 | 4): BoardSummary {
  const start = prefix[0];
  const pnum = detectPnum(start, explicitPnum);
  const hands: string[][] = Array.from({ length: pnum }, (_, s) =>
    Array.isArray(start.tehais?.[s]) ? [...start.tehais![s]] : [],
  );
  const drawn: (string | null)[] = new Array(pnum).fill(null);
  const dora: string[] = start.dora_marker ? [String(start.dora_marker)] : [];
  const rivers: BoardSummary['rivers'] = Array.from({ length: pnum }, () => []);
  const melds: BoardSummary['melds'] = Array.from({ length: pnum }, () => []);
  const kita: number[] = new Array(pnum).fill(0);
  const scores: number[] = Array.from({ length: pnum }, (_, s) =>
    Number(start.scores?.[s] ?? (pnum === 3 ? 35000 : 25000)),
  );
  const honba = Number(start.honba ?? 0);
  let kyotaku = Number(start.kyotaku ?? 0);
  let lastDiscard: [number, number] | null = null;

  for (let i = 1; i < prefix.length; i++) {
    const ev = prefix[i];
    const et = ev?.type;
    if (et === 'tsumo') {
      const a = Number(ev.actor ?? -1);
      const pai = String(ev.pai ?? '');
      if (a >= 0 && a < pnum && pai) {
        hands[a].push(pai);
        drawn[a] = pai;
      }
    } else if (et === 'dahai') {
      const a = Number(ev.actor ?? -1);
      const pai = String(ev.pai ?? '');
      if (a >= 0 && a < pnum && pai) {
        const idx = hands[a].indexOf(pai);
        if (idx >= 0) hands[a].splice(idx, 1);
        drawn[a] = null;
        rivers[a].push({ tile: pai, called: false, tsumogiri: Boolean(ev.tsumogiri) });
        lastDiscard = [a, rivers[a].length - 1];
      }
    } else if (et === 'chi' || et === 'pon' || et === 'daiminkan' || et === 'ankan') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < pnum) {
        const cons = (ev.consumed || []).map(String).filter(Boolean);
        for (const ct of cons) {
          const idx = hands[a].indexOf(ct);
          if (idx >= 0) hands[a].splice(idx, 1);
        }
        const called = et === 'ankan' ? '' : String(ev.pai ?? '');
        if (called && lastDiscard) {
          const [la, lidx] = lastDiscard;
          if (rivers[la]?.[lidx]) rivers[la][lidx].called = true;
        }
        const tiles = et === 'ankan' ? [...cons] : called ? [called, ...cons] : [...cons];
        melds[a].push({ type: et, tiles, called, consumed: cons });
        drawn[a] = null;
        lastDiscard = null;
      }
    } else if (et === 'kakan') {
      const a = Number(ev.actor ?? -1);
      const pai = String(ev.pai ?? '');
      if (a >= 0 && a < pnum && pai) {
        const idx = hands[a].indexOf(pai);
        if (idx >= 0) hands[a].splice(idx, 1);
        const bp = baseTile(pai);
        for (const m of melds[a]) {
          if (m.type === 'pon' && m.tiles[0] && baseTile(m.tiles[0]) === bp) {
            m.type = 'kakan';
            m.added = pai;
            m.tiles.push(pai);
            break;
          }
        }
        drawn[a] = null;
      }
    } else if (et === 'kita' || et === 'nukidora') {
      const a = Number(ev.actor ?? -1);
      const pai = String(ev.pai ?? 'N');
      if (a >= 0 && a < pnum) {
        const idx = hands[a].indexOf(pai);
        if (idx >= 0) hands[a].splice(idx, 1);
        kita[a] += 1;
        drawn[a] = null;
      }
    } else if (et === 'reach_accepted') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < pnum) {
        scores[a] -= 1000;
        kyotaku += 1;
      }
    } else if (et === 'dora' && ev.dora_marker) {
      dora.push(String(ev.dora_marker));
    }
  }

  return { hands, drawn, dora, rivers, melds, kita, scores, honba, kyotaku };
}

export function mutateEventsForBoardEdit(
  events: MjaiEvent[],
  opts: {
    seat: number;
    stepIdx: number;
    edits?: Record<string, unknown>;
    roundType?: number;
    pnum?: 3 | 4;
  },
): { prefix: MjaiEvent[]; triggerIdx: number; before: BoardSummary; after: BoardSummary } {
  if (!events.length || events[0]?.type !== 'start_kyoku') {
    throw new Error('start_kyoku 이벤트가 없습니다.');
  }
  const pnum = detectPnum(events[0], opts.pnum);
  const { seat } = opts;
  if (seat < 0 || seat >= pnum) throw new Error('유효하지 않은 좌석 번호입니다.');

  const validTiles = pnum === 3 ? VALID_3P : VALID_4P;
  const tileOrder = pnum === 3 ? TILE_ORDER_3P : TILE_ORDER;
  const redTiles = pnum === 3 ? RED_3P : RED_4P;
  const normalFives = pnum === 3 ? NORMAL_5_3P : NORMAL_5_4P;

  let endIdx = Math.max(1, Math.min(events.length, Math.trunc(opts.stepIdx)));
  if (
    endIdx >= 2 &&
    events[endIdx - 1]?.type === 'reach' &&
    Number(events[endIdx - 1]?.actor ?? -1) === seat
  ) {
    endIdx -= 1;
  }

  const prefix: MjaiEvent[] = structuredClone(events.slice(0, endIdx));
  if (pnum === 3) {
    if (Array.isArray(prefix[0].scores)) prefix[0].scores = prefix[0].scores.slice(0, 3);
    if (Array.isArray(prefix[0].tehais)) prefix[0].tehais = prefix[0].tehais.slice(0, 3);
  }

  const before = replayBoardSummary(prefix, pnum);
  const ed = (opts.edits ?? {}) as Record<string, unknown>;

  const seatSources: Array<Array<{ src: TileSrc; tile: string }>> = Array.from(
    { length: pnum },
    () => [],
  );
  const doraEvents: Array<{ kind: 'start' | 'dora'; evIdx: number }> = [{ kind: 'start', evIdx: 0 }];
  interface RiverRec {
    evIdx: number;
    actor: number;
    pai: string;
    source: TileSrc | null;
    called: boolean;
  }
  interface MeldRec {
    type: string;
    evIdx: number;
    actor: number;
    calledRec: RiverRec | null;
    consumedSources: (TileSrc | null)[];
    kakanEvIdx: number | null;
    kakanSource: TileSrc | null;
  }
  const riverRecords: RiverRec[][] = Array.from({ length: pnum }, () => []);
  const meldRecords: MeldRec[][] = Array.from({ length: pnum }, () => []);
  const reachAcceptedSeats = new Set<number>();
  let lastDahaiRec: RiverRec | null = null;

  const tehais = (prefix[0].tehais as string[][]) || [];
  for (let s = 0; s < pnum; s++) {
    const rawH = tehais[s] || [];
    for (let ti = 0; ti < rawH.length; ti++) {
      seatSources[s].push({ src: { kind: 'start', seat: s, pos: ti }, tile: String(rawH[ti]) });
    }
  }

  const popSource = (s: number, tile: string, preferLatest = true): TileSrc | null => {
    const arr = seatSources[s];
    if (preferLatest) {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i].tile === tile) return arr.splice(i, 1)[0].src;
      }
    } else {
      for (let i = 0; i < arr.length; i++) {
        if (arr[i].tile === tile) return arr.splice(i, 1)[0].src;
      }
    }
    return null;
  };

  for (let evIdx = 1; evIdx < prefix.length; evIdx++) {
    const ev = prefix[evIdx];
    const et = ev?.type;
    if (et === 'tsumo') {
      const a = Number(ev.actor ?? -1);
      const pai = String(ev.pai ?? '');
      if (a >= 0 && a < pnum && pai) {
        seatSources[a].push({ src: { kind: 'tsumo', evIdx }, tile: pai });
      }
    } else if (et === 'dahai') {
      const a = Number(ev.actor ?? -1);
      const pai = String(ev.pai ?? '');
      if (a >= 0 && a < pnum && pai) {
        const src = popSource(a, pai, Boolean(ev.tsumogiri));
        const rec: RiverRec = { evIdx, actor: a, pai, source: src, called: false };
        riverRecords[a].push(rec);
        lastDahaiRec = rec;
      }
    } else if (et === 'chi' || et === 'pon' || et === 'daiminkan' || et === 'ankan') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < pnum) {
        const cons = (ev.consumed || []).map(String).filter(Boolean);
        const cSrcs = cons.map((ct) => popSource(a, ct, true));
        let calledRec: RiverRec | null = null;
        if (et !== 'ankan' && lastDahaiRec) {
          lastDahaiRec.called = true;
          calledRec = lastDahaiRec;
        }
        meldRecords[a].push({
          type: et,
          evIdx,
          actor: a,
          calledRec,
          consumedSources: cSrcs,
          kakanEvIdx: null,
          kakanSource: null,
        });
        lastDahaiRec = null;
      }
    } else if (et === 'kakan') {
      const a = Number(ev.actor ?? -1);
      const pai = String(ev.pai ?? '');
      if (a >= 0 && a < pnum && pai) {
        const kSrc = popSource(a, pai, true);
        const bp = baseTile(pai);
        for (const mr of meldRecords[a]) {
          const mCons = prefix[mr.evIdx].consumed || [];
          if (mr.type === 'pon' && mCons[0] && baseTile(String(mCons[0])) === bp) {
            mr.type = 'kakan';
            mr.kakanEvIdx = evIdx;
            mr.kakanSource = kSrc;
            break;
          }
        }
      }
    } else if (et === 'kita' || et === 'nukidora') {
      const a = Number(ev.actor ?? -1);
      const pai = String(ev.pai ?? 'N');
      if (a >= 0 && a < pnum) popSource(a, pai, true);
    } else if (et === 'reach_accepted') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < pnum) reachAcceptedSeats.add(a);
    } else if (et === 'dora') {
      doraEvents.push({ kind: 'dora', evIdx });
    }
  }

  const freedTiles: string[] = [];

  // 1. Dora edits
  for (const item of ((ed.dora as Array<Record<string, unknown>>) || [])) {
    const dIdx = Number(item.dora_idx ?? -1);
    const newT = String(item.new_tile ?? '').trim();
    if (!validTiles.has(newT)) throw new Error(`유효하지 않은 도라 표시패입니다: ${newT}`);
    if (dIdx < 0 || dIdx >= doraEvents.length) throw new Error('도라 인덱스가 범위를 벗어났습니다.');
    const de = doraEvents[dIdx];
    const oldT =
      de.kind === 'start' ? String(prefix[0].dora_marker) : String(prefix[de.evIdx].dora_marker);
    if (oldT !== newT) {
      freedTiles.push(oldT);
      if (de.kind === 'start') prefix[0].dora_marker = newT;
      else prefix[de.evIdx].dora_marker = newT;
    }
  }

  // 2. Meld edits
  for (const item of ((ed.melds as Array<Record<string, unknown>>) || [])) {
    const mSeat = Number(item.seat ?? -1);
    const mIdx = Number(item.meld_idx ?? -1);
    let tIdx = Number(item.tile_idx ?? 0);
    const newT = String(item.new_tile ?? '').trim();
    if (!validTiles.has(newT)) throw new Error(`유효하지 않은 후로 패입니다: ${newT}`);
    if (mSeat < 0 || mSeat >= pnum || mIdx < 0 || mIdx >= meldRecords[mSeat].length) {
      throw new Error('후로 인덱스가 범위를 벗어났습니다.');
    }
    const mr = meldRecords[mSeat][mIdx];
    const mEv = prefix[mr.evIdx];
    const origCons = (mEv.consumed || []).map(String);
    const origCalled = mr.type === 'ankan' ? '' : String(mEv.pai ?? '');
    const origKakan = mr.kakanEvIdx !== null ? String(prefix[mr.kakanEvIdx].pai ?? '') : '';

    type Slot = { kind: 'called' | 'consumed' | 'kakan'; ci: number; old: string };
    const slots: Slot[] = [];
    if (mr.type === 'ankan') {
      origCons.forEach((ct, ci) => slots.push({ kind: 'consumed', ci, old: ct }));
    } else {
      slots.push({ kind: 'called', ci: 0, old: origCalled });
      origCons.forEach((ct, ci) => slots.push({ kind: 'consumed', ci, old: ct }));
      if (mr.kakanEvIdx !== null) slots.push({ kind: 'kakan', ci: 0, old: origKakan });
    }
    if (tIdx < 0 || tIdx >= slots.length) tIdx = 0;
    const targetSlot = slots[tIdx];
    if (targetSlot.old === newT) continue;

    const assignSlot = (slot: Slot, val: string) => {
      if (slot.old !== val) freedTiles.push(slot.old);
      if (slot.kind === 'called') {
        mEv.pai = val;
        if (mr.calledRec) {
          prefix[mr.calledRec.evIdx].pai = val;
          if (mr.calledRec.source) setSourceTile(prefix, mr.calledRec.source, val);
        }
      } else if (slot.kind === 'consumed') {
        mEv.consumed![slot.ci] = val;
        const cs = mr.consumedSources[slot.ci];
        if (cs) setSourceTile(prefix, cs, val);
      } else if (slot.kind === 'kakan' && mr.kakanEvIdx !== null) {
        prefix[mr.kakanEvIdx].pai = val;
        if (mr.kakanSource) setSourceTile(prefix, mr.kakanSource, val);
      }
    };

    if (baseTile(targetSlot.old) === baseTile(newT)) {
      assignSlot(targetSlot, newT);
      if (mr.kakanEvIdx !== null) {
        prefix[mr.kakanEvIdx].consumed = [String(mEv.pai), ...(mEv.consumed || [])];
      }
      continue;
    }

    if (mr.type === 'chi') {
      if (!isSuited(newT)) throw new Error('치(순자) 후로에는 자패를 넣을 수 없습니다.');
      const sorted = slots
        .map((s, origI) => ({ num: Number(baseTile(s.old)[0]), origI, s }))
        .sort((a, b) => a.num - b.num);
      const clickedPos = Math.max(0, sorted.findIndex((x) => x.origI === tIdx));
      const nb = baseTile(newT);
      const startN = Math.max(1, Math.min(7, Number(nb[0]) - clickedPos));
      sorted.forEach((entry, pos) => {
        const nVal = startN + pos;
        const val = pos === clickedPos && redTiles.has(newT) && nVal === 5 ? newT : `${nVal}${nb[1]}`;
        assignSlot(entry.s, val);
      });
    } else {
      const nb = baseTile(newT);
      const wantRed = redTiles.has(newT);
      let redUsed = false;
      slots.forEach((slot, idxS) => {
        let val = nb;
        if (idxS === tIdx && wantRed) {
          val = newT;
          redUsed = true;
        } else if (!wantRed && !redUsed && slots.length === 4 && normalFives.has(nb) && idxS === slots.length - 1) {
          val = RED_BY_SUIT[nb[1]];
          redUsed = true;
        }
        assignSlot(slot, val);
      });
      if (mr.kakanEvIdx !== null) {
        prefix[mr.kakanEvIdx].consumed = [String(mEv.pai), ...(mEv.consumed || [])];
      }
    }
  }

  // 3. River edits
  for (const item of ((ed.rivers as Array<Record<string, unknown>>) || [])) {
    const rSeat = Number(item.seat ?? -1);
    const dIdx = Number(item.discard_idx ?? -1);
    const newT = String(item.new_tile ?? '').trim();
    if (!validTiles.has(newT)) throw new Error(`유효하지 않은 버림패입니다: ${newT}`);
    if (rSeat < 0 || rSeat >= pnum || dIdx < 0 || dIdx >= riverRecords[rSeat].length) {
      throw new Error('버림패 인덱스가 범위를 벗어났습니다.');
    }
    const rec = riverRecords[rSeat][dIdx];
    if (rec.called) throw new Error('다른 플레이어가 울어간 버림패는 후로 패에서 수정해 주세요.');
    const oldT = String(prefix[rec.evIdx].pai);
    if (oldT !== newT) {
      freedTiles.push(oldT);
      prefix[rec.evIdx].pai = newT;
      if (rec.source) setSourceTile(prefix, rec.source, newT);
    }
  }

  // 4. POV hand edits
  const povSources = seatSources[seat];
  for (const item of ((ed.hand as Array<Record<string, unknown>>) || [])) {
    const oldT = String(item.old_tile ?? '').trim();
    const newT = String(item.new_tile ?? '').trim();
    if (!validTiles.has(oldT) || !validTiles.has(newT)) {
      throw new Error('유효하지 않은 손패 코드입니다.');
    }
    if (oldT === newT) continue;
    let matchI = -1;
    for (let i = povSources.length - 1; i >= 0; i--) {
      if (getSourceTile(prefix, povSources[i].src) === oldT) {
        matchI = i;
        break;
      }
    }
    if (matchI < 0) throw new Error(`선택한 패(${oldT})가 현재 손패에 없습니다.`);
    setSourceTile(prefix, povSources[matchI].src, newT);
    povSources[matchI].tile = newT;
    freedTiles.push(oldT);
  }

  // 5. Scores / Honba / Kyotaku
  if (Array.isArray(ed.scores) && ed.scores.length === pnum) {
    const newScores: number[] = [];
    for (let s = 0; s < pnum; s++) {
      const val = Math.trunc(Number(ed.scores[s]));
      if (val < -50000 || val > 150000) throw new Error('점수는 -50,000 ~ 150,000 범위여야 합니다.');
      newScores.push(val + (reachAcceptedSeats.has(s) ? 1000 : 0));
    }
    prefix[0].scores = newScores;
  }
  if (ed.honba !== undefined && ed.honba !== null) {
    const hVal = Math.trunc(Number(ed.honba));
    if (hVal < 0 || hVal > 20) throw new Error('본장은 0 ~ 20 범위여야 합니다.');
    prefix[0].honba = hVal;
  }
  if (ed.kyotaku !== undefined && ed.kyotaku !== null) {
    const kVal = Math.trunc(Number(ed.kyotaku));
    if (kVal < 0 || kVal > 20) throw new Error('공탁은 0 ~ 20 범위여야 합니다.');
    prefix[0].kyotaku = Math.max(0, kVal - reachAcceptedSeats.size);
  }

  // 6. Validate visible + POV tile inventory
  let after = replayBoardSummary(prefix, pnum);
  const known: string[] = [...after.dora];
  for (let s = 0; s < pnum; s++) {
    for (const rv of after.rivers[s]) if (!rv.called) known.push(rv.tile);
    for (const m of after.melds[s]) known.push(...m.tiles);
    for (let k = 0; k < after.kita[s]; k++) known.push('N');
  }
  known.push(...after.hands[seat]);

  const baseCounts = new Map<string, number>();
  const exactCounts = new Map<string, number>();
  for (const tc of known) {
    const b = baseTile(tc);
    baseCounts.set(b, (baseCounts.get(b) ?? 0) + 1);
    exactCounts.set(tc, (exactCounts.get(tc) ?? 0) + 1);
  }
  for (const [b, cnt] of baseCounts) {
    if (cnt > 4) throw new Error(`${b} 패가 총 ${cnt}장이 되어 4장 제한을 초과합니다.`);
  }
  for (const rt of redTiles) {
    if ((exactCounts.get(rt) ?? 0) > 1) throw new Error(`적도라 ${rt}가 중복되었습니다 (최대 1장).`);
  }
  for (const nf of normalFives) {
    if ((exactCounts.get(nf) ?? 0) > 3) {
      throw new Error(`일반 ${nf}가 ${exactCounts.get(nf)}장이 되어 3장 제한을 초과합니다.`);
    }
  }

  // 7. Reconcile unseen opponent concealed tiles
  const oppHidden: Array<{ src: TileSrc; tile: string }> = [];
  for (let s = 0; s < pnum; s++) {
    if (s === seat) continue;
    for (const entry of seatSources[s]) {
      oppHidden.push({ src: entry.src, tile: getSourceTile(prefix, entry.src) });
    }
  }
  const totBase = new Map(baseCounts);
  const totExact = new Map(exactCounts);
  for (const h of oppHidden) {
    const b = baseTile(h.tile);
    totBase.set(b, (totBase.get(b) ?? 0) + 1);
    totExact.set(h.tile, (totExact.get(h.tile) ?? 0) + 1);
  }
  const pickRep = (): string | null => {
    for (const cand of [...freedTiles, ...tileOrder]) {
      if (!validTiles.has(cand)) continue;
      const cb = baseTile(cand);
      if ((totBase.get(cb) ?? 0) >= 4) continue;
      if (redTiles.has(cand) && (totExact.get(cand) ?? 0) >= 1) continue;
      if (normalFives.has(cand) && (totExact.get(cand) ?? 0) >= 3) continue;
      return cand;
    }
    return null;
  };
  for (const h of oppHidden) {
    const ob = baseTile(h.tile);
    const overflow =
      (totBase.get(ob) ?? 0) > 4 ||
      (redTiles.has(h.tile) && (totExact.get(h.tile) ?? 0) > 1) ||
      (normalFives.has(h.tile) && (totExact.get(h.tile) ?? 0) > 3);
    if (overflow) {
      const rep = pickRep();
      if (rep) {
        setSourceTile(prefix, h.src, rep);
        totBase.set(ob, (totBase.get(ob) ?? 1) - 1);
        totExact.set(h.tile, (totExact.get(h.tile) ?? 1) - 1);
        const rb = baseTile(rep);
        totBase.set(rb, (totBase.get(rb) ?? 0) + 1);
        totExact.set(rep, (totExact.get(rep) ?? 0) + 1);
      }
    }
  }

  after = replayBoardSummary(prefix, pnum);
  return { prefix, triggerIdx: prefix.length - 1, before, after };
}
